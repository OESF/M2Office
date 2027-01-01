/**
 * @file 会計の「相手ごと」の窓口（仕様書 第58.31.7節〜第58.31.9節、ADR-0238）。
 * 遅れている入金の一覧と知らせ・たずねるメールの材料と記録・毎月の仕訳・相手ごとの内訳と名前のまとめ・始めの残高の内訳。
 *
 * 使えるのは**経理の担当だけ**（取引先の名前と額が出るため。元帳と同じ扱い）。
 * **相手に連絡することは、ここではしない。** メールを送るのは、人が宛先と文を承認した後の業務だけ（迂回してはならない境界 2）。
 */

import { randomUUID } from 'node:crypto';
import {
  BK_LIMITS, BK_PARTY_LIMITS, bkIsBalance, bkIsDebit, bkMonthEnd, bkShiftMonth, type BkAccount, type BkBreakdown, type BkEntry, type BkLateParty, type BkLateView, type BkLine, type BkOpeningPart,
  type BkPartyName, type BkRepeat, type BkRepeatView, type BkTaxDefault,
} from '@m2office/shared';
import { readSheet } from '../files/sheet.js';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import { accountOf, type Books } from './calc.js';
import { statementAsOf, usualLags, type CashInput } from './cash.js';
import type { ClosingBooks, ClosingDeps } from './closing-service.js';
import { addDays } from './deadlines.js';
import { isLoanAccount } from './month-shape.js';
import {
  accountBreakdown, bankBreakdown, findRepeats, isLateToTell, lateParties, openingPartsProblem, partyNamer, repeatDraft, repeatShape, repeatSourceId, subNames, type BreakdownInput, type Namer, type SubNames,
} from './parties.js';
import { taxFor, taxedLine } from './posting.js';
import { str, obj } from './returns/common.js';
import { detectParts, readParts } from './opening-parts.js';
import { partyKey, sameParty } from './statement.js';
import type { AccountingStore } from './store.js';

type Fail = { error: string };
type Who = { tenantId: string; userId: string };
/** 帳簿の様子のうち、ここで使うもの。 */
export type PartyBooks = ClosingBooks & { startDay: string; taxable: boolean };

/** `AccountingService` から借りる処理。 */
export interface PartiesDeps {
  store: AccountingStore;
  /** 経理の担当だけ */
  officerOpen: (who: Who) => Promise<PartyBooks | Fail>;
  books: (c: PartyBooks, to: string) => Promise<Books>;
  /** 会社の記録（消し込みの残り・請求書） */
  records: (c: PartyBooks) => Promise<Pick<CashInput, 'open' | 'invoices'>>;
  customers: (c: PartyBooks) => Promise<{ name: string; kana: string }[]>;
  /** 相手の名前と、ほかの呼び方の組 */
  aliases: (c: PartyBooks) => Promise<{ party: string; other: string }[]>;
  /** 請求書の宛先のメールアドレス（新しい順） */
  addresses: (tenantId: string) => Promise<{ party: string; person: string; email: string }[]>;
  record: ClosingDeps['record'];
  llmFor: (tenantId: string) => Promise<LlmProvider>;
  now: () => Date;
  log: Logger;
}

/** 遅れを知らせた請求書と、送ったメールの記録（`bk_cash_plans` の `late`）。 */
interface LateSaved { told: string[]; mails: Record<string, { on: string; subject: string }[]> }

/** たずねるメールの材料。 */
export interface LateMailContext {
  party: string;
  key: string;
  total: number;
  items: BkLateParty['items'];
  recipients: { name: string; email: string }[];
  /** 前に送ったたずねるメール */
  sent: { on: string; subject: string }[];
  asOf: string | null;
}

const JST = 9 * 3_600_000;
/** 明細がこれより古ければ、遅れを知らせない（もう入っているかもしれないため） */
const FRESH_DAYS = 45;
const isMonth = (s: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;
const dayText = (d: string): string => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
const monthText = (m: string): string => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
/** メールアドレスの形か（`@` が 1 つで、空白が無く、後ろに点がある）。 */
export const isMailAddress = (v: string): boolean => { const [name, host, ...more] = v.split('@'); return v.length <= 254 && more.length === 0 && !!name && !!host && !/\s/.test(v) && host.includes('.') && !host.startsWith('.') && !host.endsWith('.'); };

/**
 * 「相手ごと」の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。画面と秘書の口は、初めに経理の担当かを確かめる
 */
export class AccountingParties {
  /** 遅れを確かめた日（会社ごと）。1 日に 1 度だけ計算する */
  private readonly checked = new Map<string, string>();

  constructor(private readonly deps: PartiesDeps) {}

  private today(): string { return new Date(this.deps.now().getTime() + JST).toISOString().slice(0, 10); }

  private async namer(c: PartyBooks): Promise<Namer> {
    const [manual, customers, aliases] = await Promise.all([this.deps.store.listPartyNames(c.tenantId), this.deps.customers(c), this.deps.aliases(c)]);
    return partyNamer({ manual, customers, aliases });
  }

  // ---- 遅れている入金 ------------------------------------------------------------------------------

  private async late(c: PartyBooks): Promise<BkLateView> {
    const { store } = this.deps;
    const today = this.today();
    const suspense = accountOf(c.accounts, 'suspense-received');
    const [records, entries, rows, saved, namer] = await Promise.all([
      this.deps.records(c), store.listEntries(c.tenantId, { from: `${bkShiftMonth(today.slice(0, 7), -13)}-01`, to: today, asc: true }), store.listBankRows(c.tenantId, { from: addDays(today, -400) }), this.saved(c.tenantId), this.namer(c),
    ]);
    const last = new Map<string, string>();
    for (const r of rows) if (r.date > (last.get(r.bankAccountId) ?? '')) last.set(r.bankAccountId, r.date);
    const asOf = statementAsOf(c.banks.filter((b) => b.kind === 'bank').map((b) => ({ last: last.get(b.id) ?? null })), today);
    const incoming = entries.flatMap((e) => {
      const l = e.source === 'bank' ? e.lines.find((x) => x.side === 'credit' && x.accountId === suspense && !x.ref) : undefined;
      return l ? [{ id: e.id, on: e.date, amount: l.amount, name: e.party || e.memo }] : [];
    });
    const { parties, noDue } = lateParties({ asOf, today, open: records.open, invoices: records.invoices, lags: usualLags(entries, records.invoices), namer, incoming, mails: saved.mails });
    return { today, asOf, parties, noDue, total: parties.filter((p) => p.state === 'late').reduce((n, p) => n + p.total, 0) };
  }

  private async saved(tenantId: string): Promise<LateSaved> { return { told: [], mails: {}, ...obj((await this.deps.store.listCash(tenantId)).get('late')) }; }

  /** 知らせと記録を書き換える。ほかの処理が先に書いていれば、読み直してやり直す。 */
  private async change(tenantId: string, fn: (cur: LateSaved) => LateSaved | null): Promise<boolean> {
    for (let n = 0; n < 5; n += 1) {
      const raw = (await this.deps.store.listCash(tenantId)).get('late') ?? null;
      const next = fn({ told: [], mails: {}, ...obj(raw) });
      if (!next) return false;
      if (await this.deps.store.swapCash(tenantId, 'late', raw, next)) return true;
    }
    throw new Error('遅れの記録を書き換えられませんでした');
  }

  /** 遅れている入金の一覧。 */
  async lateView(who: Who): Promise<Fail | { late: BkLateView }> {
    const c = await this.deps.officerOpen(who);
    return 'error' in c ? c : { late: await this.late(c) };
  }

  /**
   * いつもの遅れを過ぎた請求書の知らせ（ワーカー。請求書ごとに 1 回だけ）。明細の入っている日までのことだけを言う。
   *
   * @returns 知らせるものが無ければ `null`
   */
  async lateNotice(c: PartyBooks): Promise<{ title: string; body: string } | null> {
    if (this.checked.get(c.tenantId) === this.today()) return null;
    const v = await this.late(c);
    this.checked.set(c.tenantId, v.today);
    if (!v.asOf || v.asOf < addDays(v.today, -FRESH_DAYS)) return null;
    let fresh: BkLateParty[] = [];
    const late = new Set(v.parties.flatMap((p) => p.items.map((x) => x.ref)));
    const told = await this.change(c.tenantId, (cur) => {
      const had = new Set(cur.told);
      fresh = v.parties.map((p) => ({ ...p, items: p.items.filter((x) => isLateToTell(p, x) && !had.has(x.ref)) })).filter((p) => p.items.length > 0);
      // もう入金のあった請求書の印は片付ける
      return fresh.length > 0 ? { ...cur, told: [...cur.told.filter((r) => late.has(r)), ...fresh.flatMap((p) => p.items.map((x) => x.ref))] } : null;
    });
    if (!told) return null;
    const amount = (p: BkLateParty) => p.items.reduce((n, x) => n + x.amount, 0);
    const text = (p: BkLateParty) => `- **${p.party}** ${yen(amount(p))}（${p.items.length === 1 ? `期限は ${dayText(p.items[0]!.dueOn)}` : `${p.items.length} 件、いちばん古い期限は ${dayText(p.items[0]!.dueOn)}`}${p.usual === null ? '' : p.usual === 0 ? '。いつもは期限までに入ります' : `。いつもは ${p.usual} 日ほど遅れて入ります`}）`;
    return {
      title: fresh.length === 1 ? `${fresh[0]!.party}からの入金 ${yen(amount(fresh[0]!))}が遅れています` : `${fresh.length} 社からの入金が遅れています`,
      body: [fresh.slice(0, 20).map(text).join('\n'), `${dayText(v.asOf)}までの明細で確かめました。`, '[遅れている入金を開く](/accounting/advice)'].join('\n\n'),
    };
  }

  /**
   * たずねるメールの材料（遅れている請求書と、宛先の候補）。
   *
   * @param party 相手の名前か、一覧の鍵
   * @param to 頼んだ人が言った宛先。請求書に宛先が無いときに使う
   * @returns 遅れが確かめられた相手だけ。まだ確かめられない相手・つないでいない入金のある相手・宛先の分からない相手には書かない
   */
  async mailContext(who: Who, party: string, to: string[] = []): Promise<Fail | { mail: LateMailContext } | { error: string; candidates: string[] }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const v = await this.late(c);
    if (!party.trim()) return { error: 'どの相手にたずねるかを、相手の名前で教えてください', candidates: v.parties.slice(0, 10).map((p) => p.party) };
    const key = partyKey(party);
    const exact = v.parties.filter((p) => p.key === party || p.key === key);
    const hits = exact.length > 0 ? exact : v.parties.filter((p) => key.length > 0 && sameParty(p.party, party));
    if (hits.length !== 1) return { error: hits.length > 1 ? 'どの相手か、1 つに決まりません' : `「${party.slice(0, 80)}」の、期限を過ぎた請求書は見つかりません`, candidates: (hits.length > 1 ? hits : v.parties).slice(0, 10).map((p) => p.party) };
    const p = hits[0]!;
    if (p.state === 'check') return { error: `${p.party}からの入金 ${yen(p.unlinked.reduce((n, x) => n + x.amount, 0))}が、まだ請求書につながっていません。先に「確認待ち」で確かめてください` };
    const items = p.items.filter((x) => x.days !== null);
    if (items.length === 0) return { error: `${p.party}の入金は、まだ確かめられません。期限より後の明細を入れてから頼んでください` };
    const seen = new Set<string>();
    const namer = await this.namer(c);
    const recipients = (await this.deps.addresses(who.tenantId)).filter((a) => namer(a.party)?.key === p.key && isMailAddress(a.email) && !seen.has(a.email.toLowerCase()) && !!seen.add(a.email.toLowerCase())).slice(0, 10).map((a) => ({ name: a.person, email: a.email }));
    if (recipients.length === 0 && !to.some((a) => isMailAddress(a.trim()))) return { error: `${p.party}のメールアドレスが、請求書にありません。送り先のアドレスを添えて、秘書に頼んでください` };
    return { mail: { party: p.party, key: p.key, total: items.reduce((n, x) => n + x.amount, 0), items, recipients, sent: p.mails, asOf: v.asOf } };
  }

  /**
   * たずねるメールの下書きを確かめる。**額が請求書と違うものと、読めない宛先は通さない**（額は AI に作らせない。第58.2節）。
   *
   * @returns `unknown` は請求書に書いていない宛先（承認の前に人へ見せる）
   */
  async checkMail(who: Who, m: { key: string; to: string[]; subject: string; body: string }): Promise<Fail | { unknown: string[] }> {
    const r = await this.mailContext(who, m.key, m.to);
    if ('error' in r) return { error: r.error };
    const to = m.to.map((a) => a.trim()).filter(Boolean);
    if (to.length === 0 || to.length > BK_PARTY_LIMITS.mails || !to.every(isMailAddress)) return { error: '宛先のメールアドレスが要ります' };
    if (!m.subject || m.subject.length > BK_PARTY_LIMITS.subjectChars) return { error: `件名は ${BK_PARTY_LIMITS.subjectChars} 字までで書いてください` };
    if (!m.body || m.body.length > BK_PARTY_LIMITS.mailChars) return { error: `本文は ${BK_PARTY_LIMITS.mailChars.toLocaleString('ja-JP')} 字までで書いてください` };
    const known = new Set([r.mail.total, ...r.mail.items.map((x) => x.amount)]);
    const wrong = [...`${m.subject}\n${m.body}`.normalize('NFKC').matchAll(/(?:[¥￥] ?(\d[\d,]{0,20}))|(\d[\d,]{0,20}) ?円/g)].map((x) => Number((x[1] ?? x[2])!.replaceAll(',', ''))).find((n) => !known.has(n));
    if (wrong !== undefined) return { error: `本文の ${yen(wrong)}は、請求書の額と違います。請求書ごとの額か、合計 ${yen(r.mail.total)}を書いてください` };
    const listed = new Set(r.mail.recipients.map((a) => a.email.toLowerCase()));
    return { unknown: to.filter((a) => !listed.has(a.toLowerCase())) };
  }

  /** たずねるメールを送ったことを残す（承認の後、送ったあとに呼ぶ）。 */
  async mailSent(who: Who, party: string, subject: string): Promise<Fail | { ok: true }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const key = (await this.late(c)).parties.find((p) => p.key === party || p.key === partyKey(party))?.key ?? partyKey(party);
    if (!key) return { error: '相手が見つかりません' };
    const mail = { on: this.today(), subject: str(subject, BK_PARTY_LIMITS.subjectChars) };
    await this.change(c.tenantId, (cur) => ({ ...cur, mails: { ...cur.mails, [key]: [mail, ...(cur.mails[key] ?? [])].slice(0, BK_PARTY_LIMITS.mails) } }));
    await this.deps.record(who, 'late_mail', { count: 1 });
    return { ok: true };
  }

  // ---- 毎月の仕訳 ----------------------------------------------------------------------------------

  private viewOf(c: PartyBooks, r: BkRepeat, last: string | null): BkRepeatView {
    const names = new Map(c.accounts.map((a) => [a.id, a.name]));
    const side = (s: BkLine['side']) => [...new Set(r.lines.filter((l) => l.side === s).map((l) => names.get(l.accountId) ?? ''))].join('・');
    const { id, party, memo, day, from, to, total, found, createdAt } = r;
    return { id, party, memo, day, from, to, total, found, createdAt, debit: side('debit'), credit: side('credit'), amount: r.lines.filter((l) => l.side === 'debit').reduce((n, l) => n + l.amount, 0), last };
  }

  /** 毎月の仕訳の一覧（続いているものだけ）。 */
  async repeats(who: Who): Promise<Fail | { repeats: BkRepeatView[] }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const now = this.today().slice(0, 7);
    const list = (await this.deps.store.listRepeats(c.tenantId)).filter((r) => !r.stoppedAt && (!r.to || r.to >= now));
    const last = new Map<string, string>();
    if (list.length > 0) for (const e of await this.deps.store.listEntries(c.tenantId, { source: 'repeat', asc: true })) { const [id, month] = e.sourceId.split(':'); last.set(id!, month!); }
    return { repeats: list.map((r) => this.viewOf(c, r, last.get(r.id) ?? null)) };
  }

  /**
   * 毎月の仕訳を足す（経理の担当だけ）。全体の額と終わりの月があれば、月ごとの額はここで割る。
   *
   * @param input `debit`・`credit`（科目の ID）、`amount`（月の額）か `total`（全体の額）、`from`・`to`（月）、`day`
   * @remarks 危険度: write-internal（開いている月から、毎月仕訳を入れる）。口座の科目は使えない（明細から入るものと二重になるため）
   */
  async addRepeat(who: Who, input: Record<string, unknown>): Promise<Fail | { repeat: BkRepeatView }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const pick = (v: unknown) => c.accounts.find((a) => a.id === v && a.active);
    const [debit, credit] = [pick(input['debit']), pick(input['credit'])];
    if (!debit || !credit) return { error: '科目を選んでください' };
    if (debit.id === credit.id) return { error: '左と右に、別の科目を選んでください' };
    if (c.banks.some((b) => b.accountId === debit.id || b.accountId === credit.id)) return { error: '口座の出入りは、明細から入ります。毎月の仕訳にすると二重になるため、入れられません' };
    const from = str(input['from'], 7) || this.today().slice(0, 7);
    const to = str(input['to'], 7) || null;
    if (!isMonth(from) || (to !== null && !isMonth(to))) return { error: '月を正しく入れてください' };
    if (from < c.open) return { error: `${monthText(from)}は締めてあります。${monthText(c.open)}から後の月にしてください` };
    if (from > bkShiftMonth(this.today().slice(0, 7), 12)) return { error: '始まりの月は、1 年先までにしてください' };
    const months = to === null ? null : (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5)) + 1;
    if (months !== null && (months < 1 || months > BK_PARTY_LIMITS.repeatSpan)) return { error: `終わりの月は、始まりの月から ${BK_PARTY_LIMITS.repeatSpan / 12} 年のうちにしてください` };
    const num = (v: unknown) => (v === undefined || v === null || v === '' || v === 0 ? null : Number(v));
    const [monthly, total] = [num(input['amount']), num(input['total'])];
    for (const n of [monthly, total]) if (n !== null && (!Number.isSafeInteger(n) || n <= 0 || n > BK_LIMITS.amountMax)) return { error: '額は 1 円以上の整数で入れてください' };
    if (monthly === null && total === null) return { error: '毎月の額か、全体の額を入れてください' };
    if (total !== null && months === null) return { error: '全体の額を分けるには、終わりの月が要ります' };
    const amount = monthly ?? Math.floor(total! / months!);
    if (amount <= 0) return { error: '月ごとの額が 1 円より少なくなります' };
    // 割り切れない分は終わりの月に入れる。言われた月の額と全体の額が大きく合わなければ、聞き直す
    if (total !== null && (total - amount * (months! - 1) <= 0 || Math.abs(total - amount * months!) >= amount)) return { error: `毎月 ${yen(amount)}を ${months} か月では、全体の ${yen(total)}になりません。額か月の数を確かめてください` };
    const day = input['day'] === undefined || input['day'] === null || input['day'] === '' ? 31 : Number(input['day']);
    if (!Number.isInteger(day) || day < 1 || day > 31) return { error: '日は 1 から 31 で入れてください' };
    // 前払いを費用にするときは、払ったときに消費税を見ているので付けない
    const plain = bkIsBalance(debit.section) === bkIsBalance(credit.section) || [debit, credit].some((a) => bkIsBalance(a.section) && bkIsDebit(a.section) && !a.role && a.id !== 'other-receivable');
    const tax = (a: BkAccount): BkTaxDefault => (c.taxable && !plain && !bkIsBalance(a.section) ? a.tax : 'none');
    const on = `${from}-01`;
    const lines = [...taxedLine('debit', debit.id, amount, taxFor(debit, tax(debit), on, c.table, null)), ...taxedLine('credit', credit.id, amount, taxFor(credit, tax(credit), on, c.table, null))];
    const party = str(input['party'], BK_LIMITS.partyChars);
    const cur = (await this.deps.store.listRepeats(c.tenantId)).filter((r) => !r.stoppedAt);
    if (cur.length >= BK_PARTY_LIMITS.repeats) return { error: `毎月の仕訳は ${BK_PARTY_LIMITS.repeats} までです` };
    if (cur.some((r) => repeatShape(r.party, r.lines) === repeatShape(party, lines) && (!r.to || r.to >= from) && (!to || r.from <= to))) return { error: '同じ毎月の仕訳が、もうあります' };
    const r: BkRepeat = { id: randomUUID(), party, memo: str(input['memo'], BK_LIMITS.memoChars), lines, day, from, to, total, found: false, stoppedAt: null, createdBy: who.userId, createdAt: this.deps.now().toISOString() };
    await this.deps.store.addRepeat(c.tenantId, r);
    await this.deps.record(who, 'repeat_add', { id: r.id });
    await this.applyRepeats(c);
    return { repeat: this.viewOf(c, r, null) };
  }

  /** 毎月の仕訳をやめる（入れた仕訳は残る）。 */
  async stopRepeat(who: Who, id: string): Promise<Fail | { ok: true }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    if (!(await this.deps.store.stopRepeat(c.tenantId, id, this.deps.now().toISOString()))) return { error: '毎月の仕訳が見つかりません' };
    await this.deps.record(who, 'repeat_stop', { id });
    return { ok: true };
  }

  /**
   * 毎月の仕訳を、開いている月に入れる。人がその月に同じものを手で入れていれば入れず、人が取り消したものは入れ直さない。
   *
   * @returns 入れた数
   */
  async applyRepeats(c: PartyBooks): Promise<number> {
    const { store } = this.deps;
    const list = (await store.listRepeats(c.tenantId)).filter((r) => !r.stoppedAt && (!r.to || r.to >= c.open));
    if (list.length === 0) return 0;
    const today = this.today();
    const entries = await store.listEntries(c.tenantId, { from: `${c.open}-01`, to: today, withVoided: true });
    const had = new Set(entries.filter((e) => e.source === 'repeat').map((e) => e.sourceId));
    const byHand = new Set(entries.filter((e) => e.source === 'manual' && !e.voidedAt).map((e) => `${e.date.slice(0, 7)} ${repeatShape(e.party, e.lines)}`));
    const active = new Set(c.accounts.filter((a) => a.active).map((a) => a.id));
    let added = 0;
    for (const r of list) {
      for (let m = r.from > c.open ? r.from : c.open; m <= today.slice(0, 7); m = bkShiftMonth(m, 1)) {
        const d = repeatDraft(r, m);
        if (!d || d.date > today || had.has(repeatSourceId(r.id, m)) || byHand.has(`${m} ${repeatShape(d.party, d.lines)}`) || d.lines.some((l) => !active.has(l.accountId))) continue;
        if (await store.addEntry(c.tenantId, d, 'system')) added += 1;
      }
    }
    return added;
  }

  /**
   * 手で入れた仕訳から、毎月の仕訳を見つけて始める（ワーカー）。
   *
   * @returns 担当への知らせ。見つからなければ `null`
   */
  async findNew(c: PartyBooks): Promise<{ title: string; body: string } | null> {
    const { store } = this.deps;
    const today = this.today();
    const entries = await store.listEntries(c.tenantId, { source: 'manual', from: `${bkShiftMonth(today.slice(0, 7), -BK_PARTY_LIMITS.repeatMonths)}-01`, to: today, asc: true });
    if (entries.length < BK_PARTY_LIMITS.repeatMonths) return null;
    const known = await store.listRepeats(c.tenantId);
    const room = BK_PARTY_LIMITS.repeats - known.filter((r) => !r.stoppedAt).length;
    const found = findRepeats(entries, today, new Set(c.banks.map((b) => b.accountId)), known).slice(0, Math.max(0, room));
    if (found.length === 0) return null;
    const made: BkRepeat[] = found.map((f) => ({ ...f, id: randomUUID(), to: null, total: null, found: true, stoppedAt: null, createdBy: 'system', createdAt: this.deps.now().toISOString() }));
    for (const r of made) await store.addRepeat(c.tenantId, r);
    const text = (r: BkRepeat) => { const v = this.viewOf(c, r, null); return `- ${[r.party, r.memo].filter(Boolean).join(' ') || v.debit}: ${v.debit} ／ ${v.credit} ${yen(v.amount)}`; };
    return {
      title: made.length === 1 ? '毎月同じ仕訳を、次の月から自動で入れます' : `毎月同じ仕訳 ${made.length} 件を、次の月から自動で入れます`,
      body: `3 か月続けて同じ仕訳が入っていました。\n\n${made.map(text).join('\n')}\n\nやめるときは「伝票を入れる」の「毎月の仕訳」で「やめる」を押すか、秘書に言ってください。[毎月の仕訳を開く](/accounting/slip)`,
    };
  }

  // ---- 相手ごとの内訳 ------------------------------------------------------------------------------

  private async breakdownInput(c: PartyBooks, from: string, to: string): Promise<BreakdownInput> {
    const { store } = this.deps;
    const [books, entries, namer, records, parts, loans] = await Promise.all([this.deps.books(c, to), store.listEntries(c.tenantId, { to: bkMonthEnd(to), asc: true }), this.namer(c), this.deps.records(c), store.listOpeningParts(c.tenantId), store.listLoans(c.tenantId)]);
    return { books, from, to, entries, namer, refParty: refParties(entries, records.invoices), parts, loans, startDay: c.startDay };
  }

  /**
   * 1 つの科目の内訳。預金は口座ごと、借入金は契約ごと、ほかは相手ごと。
   *
   * @param accountId 科目の ID。`banks` なら預金を口座ごとに
   */
  async breakdown(who: Who, accountId: string, from: string, to: string): Promise<Fail | { breakdown: BkBreakdown }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    if (!isMonth(from) || !isMonth(to) || from > to) return { error: '期間を正しく選んでください' };
    const first = from < c.start ? c.start : from;
    if (first > to) return { error: `帳簿を付け始めた ${monthText(c.start)}から後の期間を選んでください` };
    if (accountId === 'banks') return { breakdown: bankBreakdown(await this.deps.books(c, to), c.banks, first, to) };
    const account = c.accounts.find((a) => a.id === accountId);
    if (!account || !canBreak(account)) return { error: 'この科目の内訳は出せません' };
    return { breakdown: accountBreakdown(await this.breakdownInput(c, first, to), account) };
  }

  /** 帳簿の書き出しに添えるもの（内訳の表と、補助科目の名前）。権限は呼ぶ側が確かめる。 */
  async forExport(c: PartyBooks, from: string, to: string): Promise<{ breakdowns: BkBreakdown[]; subs: SubNames }> {
    const i = await this.breakdownInput(c, from, to);
    const party = (['receivable', 'payable', 'accrued'] as const).map((r) => accountOf(c.accounts, r));
    const shown = c.accounts.filter((a) => party.includes(a.id) || i.loans.some((l) => l.accountId === a.id) || (canBreak(a) && !bkIsBalance(a.section)));
    const banks = bankBreakdown(i.books, c.banks, from, to);
    return {
      breakdowns: [...(banks.rows.length > 0 ? [banks] : []), ...shown.map((a) => accountBreakdown(i, a)).filter((b) => b.rows.length > 0 || b.rest)],
      subs: subNames({ accounts: c.accounts, banks: c.banks, loans: i.loans, partyAccounts: new Set(party), namer: i.namer, refParty: i.refParty }),
    };
  }

  /** 人が直した名前のまとめ。 */
  async names(who: Who): Promise<Fail | { names: BkPartyName[] }> {
    const c = await this.deps.officerOpen(who);
    return 'error' in c ? c : { names: await this.deps.store.listPartyNames(c.tenantId) };
  }

  /**
   * 名前を、ほかの相手にまとめる（`to` に自分の名前を入れれば、自動のまとめから分ける）。仕訳の相手の欄は変えない。
   */
  async mergeName(who: Who, input: Record<string, unknown>): Promise<Fail | { name: BkPartyName }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const [from, to] = [str(input['from'], 120), str(input['to'], 120)];
    const key = partyKey(from);
    if (!key || !partyKey(to)) return { error: '相手の名前を入れてください' };
    const cur = await this.deps.store.listPartyNames(c.tenantId);
    if (!cur.some((n) => n.key === key) && cur.length >= BK_PARTY_LIMITS.names) return { error: `名前のまとめは ${BK_PARTY_LIMITS.names.toLocaleString('ja-JP')} までです` };
    const name: BkPartyName = { key, from, to };
    await this.deps.store.savePartyName(c.tenantId, name, who.userId);
    // この名前へまとめてあったものも、新しいまとめ先へ移す（まとめを 2 段にしない）
    if (partyKey(to) !== key) for (const n of cur.filter((x) => x.key !== key && partyKey(x.to) === key)) await this.deps.store.savePartyName(c.tenantId, { ...n, to }, who.userId);
    await this.deps.record(who, 'party_name', { count: 1 });
    return { name };
  }

  /** 人が直した名前のまとめを取り消す。 */
  async unmergeName(who: Who, key: string): Promise<Fail | { ok: true }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    if (!(await this.deps.store.deletePartyName(c.tenantId, key))) return { error: '名前のまとめが見つかりません' };
    await this.deps.record(who, 'party_name', { count: 0 });
    return { ok: true };
  }

  // ---- 始めの残高の内訳 ----------------------------------------------------------------------------

  private async openingAmounts(c: PartyBooks): Promise<Map<string, number>> {
    const e = (await this.deps.store.listEntries(c.tenantId, { source: 'opening' }))[0];
    const byId = new Map(c.accounts.map((a) => [a.id, a]));
    const out = new Map<string, number>();
    for (const l of e?.lines ?? []) out.set(l.accountId, (out.get(l.accountId) ?? 0) + (l.side === 'debit' ? l.amount : -l.amount) * (bkIsDebit(byId.get(l.accountId)?.section ?? 'equity') ? 1 : -1));
    return out;
  }

  /** 始めの残高の内訳と、内訳を付けられる科目。 */
  async openingParts(who: Who): Promise<Fail | { parts: BkOpeningPart[]; accounts: { id: string; name: string; amount: number }[] }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const amounts = await this.openingAmounts(c);
    return { parts: await this.deps.store.listOpeningParts(c.tenantId), accounts: c.accounts.filter((a) => amounts.get(a.id) && canBreak(a) && !c.banks.some((b) => b.accountId === a.id)).map((a) => ({ id: a.id, name: a.name, amount: amounts.get(a.id)! })) };
  }

  /** 始めの残高の内訳を入れる（丸ごと入れ替える）。帳簿の残高は変わらない。 */
  async saveOpeningParts(who: Who, input: unknown): Promise<Fail | { ok: true }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    if (!Array.isArray(input) || input.length > BK_PARTY_LIMITS.openingParts) return { error: '内訳を入れてください' };
    const sums = new Map<string, BkOpeningPart>();
    for (const x of input.map(obj)) {
      const [accountId, name, amount] = [str(x['accountId'], 60), str(x['name'], 120), Number(x['amount'])];
      if (!Number.isSafeInteger(amount)) return { error: '額は円の整数で入れてください' };
      if (amount === 0) continue;
      if (!name) return { error: '相手の名前を入れてください' };
      const k = `${accountId}|${name}`;
      sums.set(k, { accountId, name, amount: (sums.get(k)?.amount ?? 0) + amount });
    }
    const parts = [...sums.values()].filter((p) => p.amount !== 0);
    const problem = openingPartsProblem(parts, await this.openingAmounts(c), c.accounts);
    if (problem) return { error: problem };
    await this.deps.store.saveOpeningParts(c.tenantId, parts);
    await this.deps.record(who, 'opening_parts', { count: parts.length });
    return { ok: true };
  }

  /** ほかの会計ソフトの「補助科目の残高」の表（CSV か Excel）を読む。まだ入れない。 */
  async readOpeningParts(who: Who, file: { bytes: Uint8Array; kind: 'csv' | 'xlsx' }): Promise<Fail | { parts: BkOpeningPart[]; skipped: string[] }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const sheet = await readSheet(file.bytes, file.kind, { maxRows: BK_LIMITS.rowsPerFile }).catch(() => null);
    const layout = sheet && detectParts(sheet.rows);
    if (!sheet || !layout) return { error: '補助科目の残高を読み取れませんでした。会計ソフトから書き出した、科目・補助科目・残高の並ぶ表（補助残高一覧表など）を選んでください' };
    const r = readParts(sheet.rows, layout, c.accounts, new Set(c.banks.map((b) => b.accountId)));
    return r.parts.length > 0 || r.skipped.length > 0 ? r : { error: '残高のある補助科目がありませんでした' };
  }
}

/** 内訳を出せる科目。資本と、消費税の仮の科目には、相手が無い。 */
function canBreak(a: BkAccount): boolean {
  return isLoanAccount(a) || (a.section !== 'equity' && !['tax-paid', 'tax-received', 'cash', 'owner-draw', 'owner-loan', 'suspense-paid', 'suspense-received'].includes(a.role ?? ''));
}

/** 消し込みの印 → もとの書類の相手。 */
function refParties(entries: BkEntry[], invoices: CashInput['invoices']): Map<string, string> {
  const map = new Map(invoices.map((d) => [`invoice:${d.id}`, d.party]));
  for (const e of entries) for (const l of e.lines) if (l.ref && e.party && !map.has(l.ref) && !l.ref.startsWith('transfer:')) map.set(l.ref, e.party);
  return map;
}
