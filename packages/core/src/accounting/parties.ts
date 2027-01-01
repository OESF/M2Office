/**
 * @file 会計の「相手ごと」の計算（仕様書 第58.31.7節〜第58.31.9節、ADR-0238）。
 * 相手の名前をそろえる・遅れている入金を選ぶ・毎月の仕訳を見つける・相手（口座・借入）ごとの内訳を作る。**額と日はここだけで計算し、AI には渡さない。**
 */

import {
  BK_LIMITS, BK_PARTY_LIMITS, bkFiscalYear, bkIsBalance, bkIsDebit, bkMonthEnd, bkShiftMonth, type BkAccount, type BkBankAccount, type BkBreakdown, type BkEntry, type BkLateItem, type BkLateParty, type BkLateState,
  type BkLine, type BkLoan, type BkOpeningPart, type BkPartRow, type BkPartyName, type BkRepeat,
} from '@m2office/shared';
import { bookLines, trialBalance, type Books } from './calc.js';
import { matchLoan, type CashInput } from './cash.js';
import { addDays } from './deadlines.js';
import { purchaseTax, type Draft, type OpenItem } from './posting.js';
import { nextOpenDay } from './returns/books.js';
import { partyKey, sameParty } from './statement.js';

const sum = (l: number[]): number => l.reduce((n, x) => n + x, 0);
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const signed = (l: Pick<BkLine, 'side' | 'amount'>): number => (l.side === 'debit' ? l.amount : -l.amount);

// ---- 相手の名前（第58.31.7節） ---------------------------------------------------------------------

/** 名前を、まとめた先の相手にする。読めない名前（空や記号だけ）は `null`。 */
export type Namer = (raw: string) => { key: string; name: string } | null;

/**
 * 名前のゆれを 1 つにまとめる。人が直したものがいちばん強く、次に顧客の台帳、次に帳簿が覚えている明細の名前。
 *
 * @param i.aliases 相手の名前と、ほかの呼び方の組（前につないだ明細の名前・顧客の台帳の読み）。1 つの呼び方に相手が 2 つあれば使わない
 */
export function partyNamer(i: { manual: BkPartyName[]; customers: { name: string }[]; aliases: { party: string; other: string }[] }): Namer {
  const manual = new Map(i.manual.map((m) => [m.key, m.to]));
  const known = new Map<string, string>();
  for (const c of i.customers) { const k = partyKey(c.name); if (k && !known.has(k)) known.set(k, c.name); }
  const from = new Map<string, Map<string, string>>();
  for (const a of i.aliases) {
    const [p, o] = [partyKey(a.party), partyKey(a.other)];
    if (p && o.length >= 3 && p !== o) from.set(o, (from.get(o) ?? new Map<string, string>()).set(p, known.get(p) ?? a.party));
  }
  const auto = (raw: string): { key: string; name: string } | null => {
    const key = partyKey(raw);
    if (!key) return null;
    if (known.has(key)) return { key, name: known.get(key)! };
    const hits = from.get(key);
    if (hits?.size === 1) { const [k, name] = [...hits][0]!; return { key: k, name }; }
    return { key, name: raw.trim().slice(0, 120) };
  };
  const byHand = (key: string): { key: string; name: string } | null => { const to = manual.get(key); const k = to ? partyKey(to) : ''; return to && k ? { key: k, name: to } : null; };
  return (raw) => {
    const own = byHand(partyKey(raw));
    if (own) return own;
    const a = auto(raw);
    return a && (byHand(a.key) ?? a);
  };
}

// ---- 遅れている入金（第58.31.9節） -----------------------------------------------------------------

/** 遅れの一覧の材料。 */
export interface LateInput {
  asOf: string | null;
  today: string;
  open: OpenItem[];
  invoices: CashInput['invoices'];
  /** 相手（鍵）ごとの、いつもの遅れ（`usualLags`） */
  lags: ReadonlyMap<string, number>;
  namer: Namer;
  /** まだつないでいない入金（仮受金に入れてあるもの） */
  incoming: { id: string; on: string; amount: number; name: string }[];
  mails: Readonly<Record<string, { on: string; subject: string }[]>>;
}

const ORDER: BkLateState[] = ['late', 'check', 'usual', 'unseen'];

/**
 * 期限を過ぎた請求書を、相手ごとに並べる。明細の入っている日より後のことは、遅れと言わない（`unseen`）。
 *
 * @remarks 期限が休みの日なら、次に銀行の開く日までは遅れに数えない（振り込めないため）
 */
export function lateParties(i: LateInput): { parties: BkLateParty[]; noDue: number } {
  const docs = new Map(i.invoices.map((d) => [`invoice:${d.id}`, d]));
  const groups = new Map<string, { party: string; raw: Set<string>; items: BkLateItem[] }>();
  let noDue = 0;
  for (const o of i.open) {
    const d = docs.get(o.ref);
    if (!d || o.amount <= 0) continue;
    if (!d.dueOn) { noDue += 1; continue; }
    if (nextOpenDay(d.dueOn) >= i.today) continue;
    const who = i.namer(d.party) ?? { key: d.party, name: d.party };
    const g = groups.get(who.key) ?? { party: who.name, raw: new Set<string>(), items: [] };
    g.raw.add(d.party);
    g.items.push({ ref: o.ref, number: d.number, issuedOn: d.issuedOn, dueOn: d.dueOn, amount: o.amount, days: i.asOf && i.asOf > nextOpenDay(d.dueOn) ? daysBetween(d.dueOn, i.asOf) : null });
    groups.set(who.key, g);
  }
  const parties = [...groups].map(([key, g]): BkLateParty => {
    const usuals = [...g.raw].flatMap((r) => i.lags.get(partyKey(r)) ?? []);
    const usual = usuals.length > 0 ? Math.max(...usuals) : null;
    const days = g.items.reduce<number | null>((n, x) => (x.days === null ? n : Math.max(n ?? 0, x.days)), null);
    const unlinked = i.incoming.filter((x) => { const n = i.namer(x.name); return n?.key === key || [...g.raw].some((r) => sameParty(r, x.name)); }).map(({ id, on, amount }) => ({ id, on, amount }));
    const state: BkLateState = unlinked.length > 0 ? 'check' : days === null ? 'unseen' : days > (usual ?? 0) ? 'late' : 'usual';
    return { key, party: g.party, state, total: sum(g.items.map((x) => x.amount)), days, usual, items: g.items.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.number.localeCompare(b.number)), unlinked, mails: i.mails[key] ?? [] };
  });
  return { parties: parties.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || (b.days ?? 0) - (a.days ?? 0) || b.total - a.total), noDue };
}

/** 知らせる請求書か。いつもの遅れを過ぎたもの。いつもの遅れが分からなければ、期限の 7 日後。 */
export const isLateToTell = (p: Pick<BkLateParty, 'state' | 'usual'>, x: Pick<BkLateItem, 'days'>): boolean =>
  p.state === 'late' && x.days !== null && (p.usual === null ? x.days >= BK_PARTY_LIMITS.lateDays : x.days > p.usual);

// ---- 毎月の仕訳（第58.31.8節） ---------------------------------------------------------------------

/** 同じ仕訳かを比べる形（相手・科目・額・消費税の種類と税率）。 */
export const repeatShape = (party: string, lines: BkLine[]): string =>
  JSON.stringify([partyKey(party), ...lines.map((l) => `${l.side}|${l.accountId}|${l.amount}|${l.tax.kind}|${l.tax.rate}`).sort()]);

/**
 * 手で入れた仕訳から、3 か月続けて同じものを見つける。
 *
 * @param entries 手で入れた仕訳（取り消したものと決算の仕訳を除く）
 * @param today 今日。今月か先月まで続いているものだけを見る
 * @param skip 明細から入るもの（口座の科目を使う仕訳）。二重になるので、毎月の仕訳にしない
 * @param known もうある毎月の仕訳（やめたものも含む。人がやめたものを、また始めない）
 */
export function findRepeats(entries: BkEntry[], today: string, skip: ReadonlySet<string>, known: BkRepeat[]): Pick<BkRepeat, 'party' | 'memo' | 'lines' | 'day' | 'from'>[] {
  const had = new Set(known.map((r) => repeatShape(r.party, r.lines)));
  const groups = new Map<string, Map<string, BkEntry>>();
  for (const e of entries) {
    if (e.source !== 'manual' || e.adjusting || e.voidedAt || e.lines.some((l) => skip.has(l.accountId) || l.ref)) continue;
    const k = repeatShape(e.party || e.memo, e.lines);
    if (had.has(repeatShape(e.party, e.lines))) continue;
    groups.set(k, (groups.get(k) ?? new Map<string, BkEntry>()).set(e.date.slice(0, 7), e));
  }
  const now = today.slice(0, 7);
  return [...groups.values()].flatMap((months) => {
    const last = [now, bkShiftMonth(now, -1)].find((m) => Array.from({ length: BK_PARTY_LIMITS.repeatMonths }, (_, n) => bkShiftMonth(m, -n)).every((x) => months.has(x)));
    if (!last) return [];
    const e = months.get(last)!;
    // 月の終わりに入れていたものは、どの月でも終わりの日にする
    const day = [...months].every(([m, x]) => x.date === bkMonthEnd(m)) ? 31 : Number(e.date.slice(8));
    return [{ party: e.party, memo: e.memo, lines: e.lines, day, from: bkShiftMonth(last, 1) }];
  });
}

/** その月の日付（月に無い日は末日）。 */
export const repeatDate = (r: Pick<BkRepeat, 'day'>, month: string): string => { const end = bkMonthEnd(month); return r.day >= Number(end.slice(8)) ? end : `${month}-${String(r.day).padStart(2, '0')}`; };

/** 毎月の仕訳の、もとの印。同じ月に 2 度入らないようにする。 */
export const repeatSourceId = (id: string, month: string): string => `${id}:${month}`;

/** 始めの月から数えた月の数（両端を含む）。 */
const span = (from: string, to: string): number => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5)) + 1;

/**
 * その月の分の仕訳の下書き。全体の額があれば、割り切れない分を終わりの月に寄せる。控除の割合は、その日の決まりに合わせる。
 *
 * @returns その月に入れるものが無ければ `null`
 */
export function repeatDraft(r: BkRepeat, month: string): Draft | null {
  if (r.stoppedAt || month < r.from || (r.to && month > r.to)) return null;
  const date = repeatDate(r, month);
  const each = sum(r.lines.filter((l) => l.side === 'debit').map((l) => l.amount));
  const last = r.total !== null && r.to === month ? r.total - each * (span(r.from, month) - 1) : each;
  if (last <= 0) return null;
  const lines = r.lines.map((l): BkLine => ({
    // 全体の額を決めたものは 2 行だけで、どちらも同じ額
    ...l, amount: last === each ? l.amount : last, taxAmount: last === each ? l.taxAmount : 0,
    tax: l.tax.kind === 'purchase' && l.tax.deduct > 0 && l.tax.deduct < 100 ? purchaseTax(date, l.tax.rate, l.tax.verified ? false : null) : l.tax,
  }));
  return { date, party: r.party, memo: r.memo, source: 'repeat', sourceId: repeatSourceId(r.id, month), decided: 'rule', reason: r.found ? '3 か月続けて同じ仕訳が入っていたため' : '毎月入れると決めた仕訳', lines };
}

// ---- 相手ごとの内訳（第58.31.7節） -----------------------------------------------------------------

/** 内訳の材料。 */
export interface BreakdownInput {
  books: Books;
  from: string;
  to: string;
  /** 取り消していない仕訳（始めの残高を除く）。古い順 */
  entries: BkEntry[];
  namer: Namer;
  /** 消し込みの印 → もとの書類の相手（始める前の請求書の分も） */
  refParty: ReadonlyMap<string, string>;
  parts: BkOpeningPart[];
  loans: BkLoan[];
  /** 帳簿の始めの日 */
  startDay: string;
}

type Moves = { name: string; opening: number; debit: number; credit: number; aliases: Map<string, string> };
const EMPTY = { opening: 0, debit: 0, credit: 0, closing: 0 };

/** 借入の契約の呼び方。同じ先から 2 つ以上借りていれば、借りた月を添える。 */
export function loanNames(loans: BkLoan[]): Map<string, string> {
  return new Map(loans.map((l) => {
    const twins = loans.filter((x) => partyKey(x.lender) === partyKey(l.lender));
    if (twins.length < 2) return [l.id, l.lender];
    const when = l.borrowedOn ? `${l.borrowedOn.slice(0, 7)} 借入` : `${l.amount.toLocaleString('ja-JP')} 円`;
    return [l.id, `${l.lender}（${when}${twins.some((x) => x !== l && x.borrowedOn?.slice(0, 7) === l.borrowedOn?.slice(0, 7)) ? `・${l.amount.toLocaleString('ja-JP')} 円` : ''}）`];
  }));
}

/** 仕訳の行が、どの借入の契約のものか。分からなければ `null`。 */
function loanOf(e: BkEntry, l: BkLine, loans: BkLoan[]): BkLoan | null {
  if (loans.length === 1 && (!e.party || sameParty(e.party, loans[0]!.lender))) return loans[0]!;
  const mine = loans.filter((x) => sameParty(x.lender, e.party || e.memo));
  if (mine.length === 1) return mine[0]!;
  const among = mine.length > 0 ? mine : loans;
  if (l.side === 'credit') { const made = among.filter((x) => x.amount === l.amount); return made.length === 1 ? made[0]! : null; }
  // 返済は、予定表の日と元金で見分ける
  const rows = among.flatMap((loan) => loan.rows.filter((r) => r.principal === l.amount).map((r) => ({ loan, paid: r.principal + r.interest })));
  const hits = [...new Set(rows.flatMap((x) => { const m = matchLoan({ date: e.date, amount: -x.paid, description: e.memo }, [x.loan]); return m?.kind === 'matched' ? [x.loan] : []; }))];
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * 1 つの科目の、相手（借入金は契約）ごとの内訳。**合計は試算表のその科目と必ず同じ**で、分からない分は `rest` に出す。
 */
export function accountBreakdown(i: BreakdownInput, account: BkAccount): BkBreakdown {
  const sign = bkIsDebit(account.section) ? 1 : -1;
  const row = trialBalance(i.books, i.from, i.to, true).rows.find((r) => r.accountId === account.id);
  const total = row ? { opening: row.opening, debit: row.debit, credit: row.credit, closing: row.closing } : { ...EMPTY };
  const loans = i.loans.filter((l) => l.accountId === account.id);
  const names = loanNames(loans);
  // 費用と収益は、年度の始めから数える（前の年度の分は、残りに入らない）
  const since = bkIsBalance(account.section) ? '' : bkFiscalYear(i.from, i.books.settings.fiscalStartMonth).from;
  const rows = new Map<string, Moves>();
  const at = (key: string, name: string): Moves => { const r = rows.get(key) ?? { name, opening: 0, debit: 0, credit: 0, aliases: new Map<string, string>() }; rows.set(key, r); return r; };

  const parts = i.parts.filter((p) => p.accountId === account.id);
  for (const p of parts) { const n = i.namer(p.name) ?? { key: p.name, name: p.name }; at(loans.find((l) => names.get(l.id) === p.name)?.id ?? n.key, n.name).opening += p.amount; }
  // 借入は、予定表があれば、帳簿を始めた日の残りが分かる
  if (parts.length === 0) for (const l of loans) if (!l.borrowedOn || l.borrowedOn < i.startDay) { const left = sum(l.rows.filter((r) => r.on >= i.startDay).map((r) => r.principal)); if (left > 0) at(l.id, names.get(l.id)!).opening += left; }

  for (const e of i.entries) {
    const month = e.date.slice(0, 7);
    if (e.source === 'opening' || e.voidedAt || month > i.to || month < since) continue;
    for (const l of bookLines(e.lines, i.books.settings, i.books.accounts)) {
      if (l.accountId !== account.id) continue;
      const loan = loans.length > 0 ? loanOf(e, l.line, loans) : null;
      const raw = (l.line.ref && i.refParty.get(l.line.ref)) || e.party;
      const who = loan ? { key: loan.id, name: names.get(loan.id)! } : i.namer(raw);
      if (!who) continue;
      const r = at(who.key, who.name);
      if (!loan && raw.trim() !== who.name) r.aliases.set(partyKey(raw), raw.trim());
      if (month < i.from) r.opening += sign * signed(l);
      else if (l.side === 'debit') r.debit += l.amount; else r.credit += l.amount;
    }
  }
  const list = [...rows].map(([key, r]): BkPartRow => ({ key, name: r.name, opening: r.opening, debit: r.debit, credit: r.credit, closing: r.opening + sign * (r.debit - r.credit), aliases: [...r.aliases.values()].slice(0, 20) }))
    .filter((r) => r.opening !== 0 || r.debit !== 0 || r.credit !== 0).sort(byWeight);
  const left = { opening: total.opening - sum(list.map((r) => r.opening)), debit: total.debit - sum(list.map((r) => r.debit)), credit: total.credit - sum(list.map((r) => r.credit)), closing: total.closing - sum(list.map((r) => r.closing)) };
  const rest = left.opening || left.debit || left.credit || left.closing ? { key: '', name: '相手なし', ...left, aliases: [] } : null;
  return { from: i.from, to: i.to, name: account.name, by: loans.length > 0 ? 'loan' : 'party', rows: list, rest, total };
}

const byWeight = (a: BkPartRow, b: BkPartRow): number => Math.abs(b.closing) - Math.abs(a.closing) || b.debit + b.credit - a.debit - a.credit || a.name.localeCompare(b.name, 'ja');

/** 預金の、口座ごとの内訳。 */
export function bankBreakdown(books: Books, banks: BkBankAccount[], from: string, to: string): BkBreakdown {
  const trial = new Map(trialBalance(books, from, to, true).rows.map((r) => [r.accountId, r]));
  const rows = banks.filter((b) => b.kind === 'bank').flatMap((b): BkPartRow[] => { const r = trial.get(b.accountId); return r ? [{ key: b.id, name: b.name, opening: r.opening, debit: r.debit, credit: r.credit, closing: r.closing, aliases: [] }] : []; });
  const of = (k: 'opening' | 'debit' | 'credit' | 'closing') => sum(rows.map((r) => r[k]));
  return { from, to, name: '預金', by: 'bank', rows, rest: null, total: { opening: of('opening'), debit: of('debit'), credit: of('credit'), closing: of('closing') } };
}

// ---- 会計ソフトに渡す「補助科目」（第58.31.7節） ---------------------------------------------------

/** 行に書く科目と補助科目の名前。 */
export type SubNames = (e: BkEntry, l: BkLine) => { account: string; sub: string };

/**
 * 補助科目の名前を決める。口座の科目は「普通預金」と口座の名前に分け、売掛金・買掛金・未払金は相手、借入金は契約の名前を入れる。
 *
 * @param partyAccounts 相手の名前を入れる科目（売掛金・買掛金・未払金）
 */
export function subNames(i: { accounts: BkAccount[]; banks: BkBankAccount[]; loans: BkLoan[]; partyAccounts: ReadonlySet<string>; namer: Namer; refParty: ReadonlyMap<string, string> }): SubNames {
  const accounts = new Map(i.accounts.map((a) => [a.id, a.name]));
  const banks = new Map(i.banks.map((b) => [b.accountId, b]));
  const names = loanNames(i.loans);
  return (e, l) => {
    const name = accounts.get(l.accountId) ?? '';
    const bank = banks.get(l.accountId);
    if (bank) {
      // 人が科目の名前を直していれば、その名前のまま渡す
      const base = bank.kind === 'card' ? '未払金' : '普通預金';
      return { account: name === `${base}（${bank.name}）` ? base : name, sub: bank.name };
    }
    const loans = i.loans.filter((x) => x.accountId === l.accountId);
    if (loans.length > 0) { const loan = loanOf(e, l, loans); return { account: name, sub: loan ? names.get(loan.id)! : '' }; }
    return { account: name, sub: i.partyAccounts.has(l.accountId) ? i.namer((l.ref && i.refParty.get(l.ref)) || e.party)?.name ?? '' : '' };
  };
}

/** 始めの残高の内訳を確かめる。科目の残高より多ければ、わけを返す。 */
export function openingPartsProblem(parts: BkOpeningPart[], opening: ReadonlyMap<string, number>, accounts: BkAccount[]): string {
  for (const id of new Set(parts.map((p) => p.accountId))) {
    const a = accounts.find((x) => x.id === id);
    if (!a) return '科目を選んでください';
    const [whole, got] = [opening.get(id) ?? 0, sum(parts.filter((p) => p.accountId === id).map((p) => p.amount))];
    if (whole >= 0 ? got > whole : got < whole) return `「${a.name}」の内訳の合計 ${got.toLocaleString('ja-JP')} 円が、始めの残高 ${whole.toLocaleString('ja-JP')} 円より多くなっています`;
  }
  return parts.length > BK_PARTY_LIMITS.openingParts ? `内訳は ${BK_PARTY_LIMITS.openingParts.toLocaleString('ja-JP')} 件までです` : parts.some((p) => Math.abs(p.amount) > BK_LIMITS.amountMax) ? '額が大きすぎます' : '';
}
