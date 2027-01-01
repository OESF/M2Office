/**
 * @file 個人事業会計の「不動産」の窓口（仕様書 第61.22.5節、ADR-0240）。物件と借りている人を残す、仕訳を不動産と事業に見分ける、物件ごとの収支と家賃の確かめを出す。
 *
 * - **使えるのは経理の担当だけ。** 個人事業の会社だけ
 * - 仕訳の見分けは自動で行い、人には、分からなかったものだけを聞く。人が決めたものは変えない
 * - 印は仕訳の行とは別に持つので、締めた月の仕訳にも付けられる。締めた月で付いている印と、締めた月の仕訳の行は変えない
 */

import { randomUUID } from 'node:crypto';
import {
  BK_NO_TAX, BK_RENTAL_ACCOUNTS, BK_RENTAL_ALL, BK_RENTAL_BY, BK_RENTAL_LIMITS, bkFiscalYear, bkIsBalance, bkShiftMonth,
  type BkAccount, type BkEntry, type BkLease, type BkLine, type BkPropertyStatement, type BkRental, type BkRentalMark, type BkRentalResult, type BkRentalRule, type BkRentCheck, type BkSoleAnswers, type BkTaxDefault,
} from '@m2office/shared';
import type { LlmProvider } from '../llm/provider.js';
import { aiAvailable } from '../llm/unconfigured.js';
import { accountOf } from './calc.js';
import type { ClosingBooks, ClosingDeps } from './closing-service.js';
import { taxedLine, taxFor } from './posting.js';
import { askRentals, ASK_RENTALS, readLease, type LeaseReading, type RentalQuestion } from './rentals-ai.js';
import { asksRental, canMarkRental, guessRental, isDepositHeld, isRentalOnly, isRentalSales, knownTarget, pastKey, readRental, rentLines } from './rentals.js';
import { obj, str } from './returns/common.js';
import type { AccountingSole } from './sole.js';
import { partyKey, sameParty } from './statement.js';
import type { AccountingStore } from './store.js';

type Fail = { error: string };
type Who = { tenantId: string; userId: string };
type Mark = Omit<BkRentalMark, 'updatedAt'>;

/** `AccountingService` から借りる処理。 */
export interface RentalsDeps {
  store: AccountingStore;
  sole: AccountingSole;
  /** 経理の担当で、個人事業の会社なら帳簿の様子 */
  open: (who: Who) => Promise<ClosingBooks | Fail>;
  llmFor: (tenantId: string) => Promise<LlmProvider>;
  /** 会社の事情（職業など） */
  notes: (c: ClosingBooks) => Promise<string[]>;
  record: ClosingDeps['record'];
  /** 仕訳の記録に残す */
  noted: (who: Who, action: 'rental_mark' | 'update', entryId: string, detail: Record<string, unknown>) => Promise<void>;
  log: { warn: (message: string, detail?: Record<string, unknown>) => void };
}

/** 画面と秘書に見せる、決まっていない仕訳。 */
export interface LooseEntry { id: string; date: string; party: string; memo: string; account: string; amount: number }

/** 「不動産」の画面の中身。 */
export interface RentalsView {
  year: number;
  rentals: BkRental[];
  /** 物件に付けられる資産（台帳の建物・土地など） */
  assets: { id: string; name: string }[];
  rules: (BkRentalRule & { text: string })[];
  results: BkRentalResult[];
  gaps: BkRentCheck[];
  loose: LooseEntry[];
  property: Omit<BkPropertyStatement, 'pages'> | null;
  answers: Pick<BkSoleAnswers, 'rentalScale' | 'rentalOnly'>;
}

/** 名前の書き方をそろえる（空白と全角・半角）。 */
const flatName = (s: string): string => s.normalize('NFKC').replace(/\s/g, '');
/** 部屋の番号の書き方をそろえる（「101号室」と「101」）。 */
const roomKey = (s: string): string => flatName(s).replace(/号室?$/, '').toLowerCase();
/** 所在地を比べる形（空白・ハイフン・丁目や番地の書き方の違いを問わない）。 */
const placeKey = (s: string): string => s.normalize('NFKC').replace(/[\s　]/g, '').replace(/丁目|番地の?|番|号|[‐‑–—―−ー-]/g, '-').replace(/-{1,9}/g, '-').replace(/^-|-$/g, '');

/**
 * 「不動産」の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）
 */
export class AccountingRentals {
  constructor(private readonly deps: RentalsDeps) {}

  private targetText(rentals: readonly BkRental[], target: string | null, pct = 100, leaseId = ''): string {
    if (target === null) return 'まだ決まっていません';
    if (target === '') return '事業の分';
    const r = rentals.find((x) => x.id === target);
    const l = r?.leases.find((x) => x.id === leaseId);
    return `${r?.name ?? '不動産の共通'}${l?.tenant ? `（${l.tenant}）` : ''}${pct < 100 ? ` ${pct}%` : ''}`;
  }

  // ---- 見る ----------------------------------------------------------------------------------------

  /** 物件の一覧と、その年の収支・家賃の確かめ・決まっていない仕訳。 */
  async view(who: Who, year?: unknown): Promise<Fail | { rentals: RentalsView }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const { store } = this.deps;
    const [rentals, rules, assets] = await Promise.all([store.listRentals(c.tenantId), store.listRentalRules(c.tenantId), store.listAssets(c.tenantId)]);
    const asked = typeof year === 'number' || (typeof year === 'string' && /^\d{4}$/.test(year)) ? Number(year) : null;
    let y = asked ?? Number(c.open.slice(0, 4));
    let made = rentals.length === 0 ? null : await this.deps.sole.forRentals(c, y);
    // 年を選んでいなければ、決まっていない仕訳の残っている前の年を先に見せる（確定申告の前に決めるもの）
    if (asked === null && made && made.loose.length === 0 && c.start < `${y}-01`) {
      const last = await this.deps.sole.forRentals(c, y - 1);
      if (last.loose.length > 0) { made = last; y -= 1; }
    }
    const byId = new Map(c.accounts.map((a) => [a.id, a]));
    const loose = (made?.loose ?? []).map((e): LooseEntry => {
      const l = e.lines.find((x) => { const a = byId.get(x.accountId); return a && !bkIsBalance(a.section); }) ?? e.lines[0]!;
      return { id: e.id, date: e.date, party: e.party, memo: e.memo, account: byId.get(l.accountId)?.name ?? '', amount: l.amount };
    });
    const { pages: _pages, ...property } = made?.property ?? { pages: [] };
    return {
      rentals: {
        year: made?.year ?? y, rentals, assets: assets.filter((a) => !a.disposal).map(({ id, name }) => ({ id, name })), rules: rules.map((r) => ({ ...r, text: this.targetText(rentals, r.target, r.pct, r.leaseId) })),
        results: made?.results ?? [], gaps: made?.gaps ?? [], loose, property: made?.property ? property as Omit<BkPropertyStatement, 'pages'> : null, answers: made?.answers ?? { rentalScale: 'auto', rentalOnly: 'auto' },
      },
    };
  }

  /** 仕訳 1 つの、不動産か事業か（画面の仕訳の中身に添える）。物件が無ければ `null`。 */
  async ofEntry(c: ClosingBooks, e: BkEntry): Promise<{ options: { id: string; name: string; leases: { id: string; name: string }[] }[]; target: string | null; leaseId: string; pct: number; by: string; text: string; why: string } | null> {
    if (c.form !== 'sole') return null;
    const rentals = await this.deps.store.listRentals(c.tenantId);
    const byId = new Map(c.accounts.map((a) => [a.id, a]));
    if (rentals.length === 0 || !canMarkRental(e, byId)) return null;
    const m = (await this.deps.store.listRentalMarks(c.tenantId, { entryId: e.id }))[0];
    const target = m?.target ?? (isRentalOnly(e, byId) ? BK_RENTAL_ALL : asksRental(e, byId) ? null : '');
    return {
      options: [...(isRentalOnly(e, byId) ? [] : [{ id: '', name: '事業の分', leases: [] }]), ...rentals.filter((r) => r.active || r.id === target).map((r) => ({ id: r.id, name: r.name, leases: r.leases.map((l) => ({ id: l.id, name: [l.room, l.tenant].filter(Boolean).join(' ') || '契約' })) })), { id: BK_RENTAL_ALL, name: '不動産の共通', leases: [] }],
      target, leaseId: m?.leaseId ?? '', pct: m?.pct ?? 100, by: m && m.target !== null ? BK_RENTAL_BY[m.by] : '', text: this.targetText(rentals, target, m?.pct, m?.leaseId), why: m?.why ?? '',
    };
  }

  // ---- 物件 ----------------------------------------------------------------------------------------

  /** 家賃の科目が無ければ足す。会社が同じ名前の科目を持っていれば、それを使う。 */
  private async ensureAccounts(c: ClosingBooks): Promise<ClosingBooks> {
    const has = (id: string) => c.accounts.some((a) => a.id === id || a.kin === id);
    const sort = Math.max(0, ...c.accounts.map((a) => a.sort));
    const add: BkAccount[] = BK_RENTAL_ACCOUNTS.filter((a) => !has(a.id)).map((a, n) => { const own = c.accounts.find((x) => x.name === a.name && x.section === a.section); return own ? { ...own, kin: a.id, active: true } : { ...a, active: true, sort: sort + n + 1 }; });
    if (add.length === 0) return c;
    await this.deps.store.saveAccounts(c.tenantId, add);
    return { ...c, accounts: await this.deps.store.listAccounts(c.tenantId) };
  }

  /**
   * 物件を足すか直す。契約・貸している建物の資産・ローンの内訳もここで残す。足すと、前からの仕訳も見分け直す。
   *
   * @param input `id` が無ければ足す。書いていない欄は、いまのまま
   * @returns `marked` は、新しく見分けた仕訳の数
   */
  async save(who: Who, input: unknown): Promise<Fail | { rental: BkRental; marked: number }> {
    const first = await this.deps.open(who);
    if ('error' in first) return first;
    const { store } = this.deps;
    const [all, assets] = await Promise.all([store.listRentals(first.tenantId), store.listAssets(first.tenantId)]);
    const p = obj(input);
    const cur = p['id'] ? all.find((r) => r.id === p['id']) : undefined;
    if (p['id'] && !cur) return { error: '物件が見つかりません' };
    if (!cur && all.length >= BK_RENTAL_LIMITS.rentals) return { error: `物件は ${BK_RENTAL_LIMITS.rentals} 件までです` };
    const r = readRental(p, cur, new Set(assets.map((a) => a.id)), Math.max(0, ...all.map((x) => x.sort)) + 1);
    if (typeof r === 'string') return { error: r };
    const taken = all.find((x) => x.id !== r.id && x.assetIds.some((id) => r.assetIds.includes(id)));
    if (taken) return { error: `選んだ資産は、もう「${taken.name}」に付いています` };
    const c = await this.ensureAccounts(first);
    await store.saveRental(c.tenantId, r, who.userId);
    // 物件が変われば、分からなかったものを、もう 1 度見分ける。物件や借りている人の顔ぶれが変わったときは、まだ締めていない月の、推論の見分けもやり直す
    await store.deleteRentalMarks(c.tenantId, { undecided: true });
    const face = (x: BkRental | undefined) => JSON.stringify(x ? [x.kind, x.name, x.address, x.active, x.leases.map((l) => [l.room, l.tenant]).sort()] : null);
    const again = face(cur) !== face(r);
    if (again) await store.deleteRentalMarks(c.tenantId, { entryIds: (await store.listRentalMarks(c.tenantId, { from: `${c.open}-01` })).filter((m) => m.by === 'ai').map((m) => m.entryId) });
    await this.deps.record(who, 'rental', { id: r.id, name: r.name, active: r.active, leases: r.leases.length });
    return { rental: r, marked: await this.apply(c, again) };
  }

  /** 物件を削除する。仕訳に使っていれば、前の年の数字が変わらないように「貸すのをやめた」にして残す。 */
  async remove(who: Who, id: string): Promise<Fail | { ok: true; kept: boolean }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const { store } = this.deps;
    const r = (await store.listRentals(c.tenantId)).find((x) => x.id === id);
    if (!r) return { error: '物件が見つかりません' };
    for (const x of (await store.listRentalRules(c.tenantId)).filter((y) => y.target === id)) await store.deleteRentalRule(c.tenantId, x.key);
    const kept = (await store.listRentalMarks(c.tenantId)).some((m) => m.target === id);
    if (kept) await store.saveRental(c.tenantId, { ...r, active: false }, who.userId); else await store.deleteRental(c.tenantId, id);
    await this.deps.record(who, 'rental', { id, name: r.name, active: false });
    return { ok: true, kept };
  }

  /**
   * 賃貸借契約書の写真か PDF から、物件と借りている人を足す。同じ所在地の物件があれば、その物件に足す。
   *
   * @returns `asks` は、書類から読めず、聞くこと
   */
  async readContract(who: Who, file: { bytes: Uint8Array; mimeType: string }): Promise<Fail | { rental: BkRental; lease: BkLease; added: boolean; asks: string[]; marked: number }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    let x: LeaseReading | null;
    try { x = await readLease(await this.deps.llmFor(c.tenantId), file.bytes, file.mimeType); } catch (err) {
      this.deps.log.warn('賃貸借契約書を読み取れませんでした', { tenantId: c.tenantId, err });
      return { error: '契約書を読み取れませんでした。しばらくしてから、もう一度試してください' };
    }
    if (!x) return { error: '賃貸借契約書として読めませんでした。物件の画面で入れてください' };
    const all = await this.deps.store.listRentals(c.tenantId);
    const { address, name } = x;
    const same = all.filter((r) => (address && r.address && placeKey(r.address) === placeKey(address)) || (name && r.name.normalize('NFKC') === name.normalize('NFKC')));
    const cur = same.length === 1 ? same[0] : undefined;
    const kind = cur?.kind ?? x.kind;
    if (!kind) return { error: '何を貸す契約か（貸家・アパート・駐車場など）を読めませんでした。物件の画面で入れてください' };
    const old = cur?.leases.find((l) => x.tenant && sameParty(l.tenant, x.tenant) && (!x.room || !l.room || roomKey(l.room) === roomKey(x.room)));
    const rents = [...(old?.rents ?? []).filter((r) => !x.from || r.from < x.from), ...(x.rent === null ? [] : [{ from: x.from ?? old?.from ?? '1900-01', amount: x.rent }])];
    const lease = {
      id: old?.id ?? randomUUID(), tenant: x.tenant || old?.tenant || '', room: x.room || old?.room || '', use: x.use ?? old?.use ?? undefined, area: x.area ?? old?.area ?? null, from: x.from ?? old?.from ?? null, to: x.to ?? null,
      rents: rents.length > 0 ? rents : old?.rents ?? [], keyMoney: x.keyMoney ?? old?.keyMoney ?? 0, deposit: x.deposit ?? old?.deposit ?? 0,
    };
    const r = await this.save(who, { ...(cur ? { id: cur.id } : { kind, name: name || address, address }), leases: [...(cur?.leases ?? []).filter((l) => l.id !== old?.id), lease], ...(cur && !cur.address && address ? { address } : {}) });
    if ('error' in r) return r;
    const saved = r.rental.leases.find((l) => l.id === lease.id)!;
    const asks = [
      ...(r.rental.address ? [] : ['物件の所在地']), ...(saved.tenant ? [] : ['借りている人の名前']), ...(saved.rents.length > 0 ? [] : ['月の家賃']), ...(saved.from ? [] : ['契約の始まりの月']),
      ...(x.deposit === null && !old ? ['敷金があれば、その額'] : []), ...(!cur && kind !== 'house' ? ['貸せる部屋か区画の数（空いている分も入れて）'] : []),
    ];
    return { rental: r.rental, lease: saved, added: !old, asks, marked: r.marked };
  }

  /** 物件の数と、どちらの分か分からなかった仕訳の数（画面のタブに出す）。 */
  async count(who: Who): Promise<{ count: number; loose: number }> {
    const rentals = await this.deps.store.listRentals(who.tenantId);
    const some = rentals.length > 0 && (await this.deps.store.listRentalMarks(who.tenantId)).some((m) => m.target === null);
    // 不動産だけの人には聞かないので、画面に並ぶものと同じ数にする（決まっていない印があるときだけ計算する）
    const v = some ? await this.view(who) : null;
    return { count: rentals.length, loose: v && !('error' in v) ? v.rentals.loose.length : 0 };
  }

  /** 物件の一覧と、固定資産の台帳の中身を使わない軽い一覧（秘書が名前から選ぶ）。 */
  async list(who: Who): Promise<Fail | { rentals: BkRental[] }> {
    const c = await this.deps.open(who);
    return 'error' in c ? c : { rentals: await this.deps.store.listRentals(c.tenantId) };
  }

  /**
   * 借りている人を足す・家賃を変える・出た月を入れる（秘書から）。
   *
   * @param input `month` は、借り始めた月・新しい家賃の始まりの月・住んでいた最後の月（`YYYY-MM`）。`rent` は月に受け取る額（共益費を含む）
   */
  async tenant(who: Who, rentalId: string, input: { change: 'add' | 'rent' | 'leave'; tenant: string; month: string; rent?: number; room?: string; use?: string; deposit?: number; keyMoney?: number }): Promise<Fail | { rental: BkRental; lease: BkLease; marked: number }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const r = (await this.deps.store.listRentals(c.tenantId)).find((x) => x.id === rentalId);
    if (!r) return { error: '物件が見つかりません' };
    if (!/^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(input.month)) return { error: 'いつからか（いつまでか）の月を聞いてください' };
    const room = str(input.room, BK_RENTAL_LIMITS.roomChars);
    // 「山田さん」のように姓だけでも分かるようにする。何人もいれば、下で聞き直す
    const words = flatName(input.tenant).replace(/(さん|様|氏)$/, '');
    const called = (l: BkLease) => !!words && !!l.tenant && (sameParty(l.tenant, input.tenant) || flatName(l.tenant).startsWith(words));
    const hits = r.leases.filter((l) => (called(l) && (!room || !l.room || roomKey(l.room) === roomKey(room))) || (!words && room && roomKey(l.room) === roomKey(room) && (!l.to || l.to >= input.month)));
    let leases: BkLease[];
    let id: string;
    if (input.change === 'add') {
      if (!input.tenant) return { error: '借りている人の名前を聞いてください' };
      if (input.rent === undefined) return { error: '月の家賃を聞いてください' };
      if (hits.some((l) => sameParty(l.tenant, input.tenant) && roomKey(l.room) === roomKey(room) && !l.to)) return { error: `「${input.tenant}」は、もう「${r.name}」にあります。家賃を変えるなら change: rent です` };
      id = randomUUID();
      const lease = { id, tenant: input.tenant, room, use: input.use, area: null, from: input.month, to: null, rents: [{ from: input.month, amount: input.rent }], keyMoney: input.keyMoney ?? 0, deposit: input.deposit ?? 0 };
      leases = [...r.leases, lease as unknown as BkLease];
    } else {
      const l = hits.length === 1 ? hits[0]! : hits.length === 0 && r.leases.length === 1 && !input.tenant && !room ? r.leases[0]! : null;
      if (!l) return { error: `${hits.length > 1 ? 'どの契約かが、1 つに決まりません' : '借りている人が見つかりません'}。いま借りている人: ${r.leases.map((x) => [x.room, x.tenant].filter(Boolean).join(' ')).filter(Boolean).slice(0, 30).join('、') || 'なし'}` };
      if (input.change === 'rent' && input.rent === undefined) return { error: '新しい月の家賃を聞いてください' };
      id = l.id;
      leases = r.leases.map((x) => (x !== l ? x : input.change === 'leave' ? { ...x, to: input.month } : { ...x, to: x.to && x.to < input.month ? null : x.to, rents: [...x.rents.filter((y) => y.from < input.month), { from: input.month, amount: input.rent! }] }));
    }
    const done = await this.save(who, { id: r.id, leases, ...(input.change === 'add' ? { count: Math.max(r.count, r.kind === 'house' ? r.count : new Set(leases.filter((l) => !l.to).map((l) => l.room || l.id)).size) } : {}) });
    return 'error' in done ? done : { rental: done.rental, lease: done.rental.leases.find((l) => l.id === id)!, marked: done.marked };
  }

  // ---- 仕訳を見分ける ------------------------------------------------------------------------------

  /**
   * 仕訳 1 つが、どの物件の分か、事業の分かを決める。**締めた月の仕訳にも付けられる。** 額・科目・日付は変えない。
   *
   * @param input `target` は空なら事業、物件の ID、`all` は不動産の共通。`pct` は不動産の分の割合（既定 100）。`remember` が `false` でなければ、次から同じ相手に使う
   * @returns `more` は、同じ相手のほかの仕訳に付けた数
   */
  async mark(who: Who, entryId: string, input: { target?: unknown; leaseId?: unknown; pct?: unknown; remember?: unknown }): Promise<Fail | { text: string; more: number }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const { store } = this.deps;
    const [e, rentals] = await Promise.all([store.getEntry(c.tenantId, entryId), store.listRentals(c.tenantId)]);
    const byId = new Map(c.accounts.map((a) => [a.id, a]));
    if (!e || e.voidedAt) return { error: '仕訳が見つかりません' };
    if (rentals.length === 0) return { error: '先に、貸している物件を入れてください' };
    if (!canMarkRental(e, byId)) return { error: '売上か費用の行のある仕訳だけに付けられます' };
    const rule = this.readTarget(rentals, input);
    if ('error' in rule) return rule;
    if (rule.target === '' && isRentalOnly(e, byId)) return { error: '家賃の科目の仕訳は、いつも不動産の分です。事業の売上なら、先に科目を直してください' };
    const before = (await store.listRentalMarks(c.tenantId, { entryId }))[0];
    await store.saveRentalMarks(c.tenantId, [{ entryId, by: 'user', ...rule, why: '', updatedBy: who.userId }]);
    await this.deps.noted(who, 'rental_mark', entryId, { before: before ? { by: before.by, target: before.target, pct: before.pct } : null, after: rule });
    const text = this.targetText(rentals, rule.target, rule.pct, rule.leaseId);
    const key = partyKey(e.party);
    if (input.remember === false || key.length < 2) { await this.apply(c); return { text, more: 0 }; }
    return { text, more: await this.learn(who, c, { key, name: e.party, ...rule }) };
  }

  private readTarget(rentals: readonly BkRental[], input: { target?: unknown; leaseId?: unknown; pct?: unknown }): Fail | { target: string; leaseId: string; pct: number } {
    const target = typeof input.target === 'string' ? input.target : null;
    if (target === null || !knownTarget(target, rentals)) return { error: '物件か、事業の分かを選び直してください' };
    const pct = input.pct === undefined || input.pct === null ? 100 : input.pct;
    if (typeof pct !== 'number' || !Number.isInteger(pct) || pct < 1 || pct > 100) return { error: '不動産の分の割合は、1 から 100 の整数です' };
    const leaseId = rentals.find((r) => r.id === target)?.leases.find((l) => l.id === input.leaseId)?.id ?? '';
    return { target, leaseId, pct: target === '' ? 100 : pct };
  }

  private async learn(who: Who, c: ClosingBooks, rule: BkRentalRule): Promise<number> {
    const { store } = this.deps;
    if ((await store.listRentalRules(c.tenantId)).filter((r) => r.key !== rule.key).length >= BK_RENTAL_LIMITS.rules) return 0;
    await store.saveRentalRule(c.tenantId, rule, who.userId);
    return this.apply(c);
  }

  /**
   * 相手ごとに決める（「ハマ電力の電気代はアパートの分」。秘書から）。次からも同じにする。
   *
   * @param input `party` は相手の名前、`target` は物件の ID・空（事業）・`all`
   */
  async assign(who: Who, input: { party?: unknown; target?: unknown; pct?: unknown }): Promise<Fail | { error: string; candidates: string[] } | { party: string; text: string; marked: number }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const rentals = await this.deps.store.listRentals(c.tenantId);
    if (rentals.length === 0) return { error: '先に、貸している物件を入れてください' };
    const rule = this.readTarget(rentals, input);
    if ('error' in rule) return rule;
    const party = str(input.party, 80);
    if (!party) return { error: '相手の名前を言ってください' };
    const byId = new Map(c.accounts.map((a) => [a.id, a]));
    const entries = (await this.deps.store.listEntries(c.tenantId, { from: `${bkShiftMonth(c.open, -13)}-01` })).filter((e) => canMarkRental(e, byId));
    const hit = entries.find((e) => partyKey(e.party) === partyKey(party)) ?? entries.find((e) => e.party && sameParty(e.party, party));
    if (!hit) return { error: `「${party}」という相手の仕訳が見つかりません`, candidates: [...new Set(entries.map((e) => e.party).filter(Boolean))].slice(0, 30) };
    const key = partyKey(hit.party);
    if (key.length < 2) return { error: '相手の名前が短すぎて覚えられません。帳簿の画面で、仕訳ごとに決めてください' };
    const marked = await this.learn(who, c, { key, name: hit.party, ...rule });
    await this.deps.record(who, 'rental_rule', { id: key, name: hit.party });
    return { party: hit.party, text: this.targetText(rentals, rule.target, rule.pct), marked };
  }

  /** 相手の覚えを削除する。付けた印は残る。 */
  async forget(who: Who, key: string): Promise<Fail | { ok: true }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    if (!(await this.deps.store.deleteRentalRule(c.tenantId, key))) return { error: '覚えが見つかりません' };
    await this.deps.record(who, 'rental_rule', { id: key });
    return { ok: true };
  }

  /**
   * 仕訳を見分けて、印を付ける（取り込みのたびに呼ぶ）。前の年度の始めからの仕訳が対象。
   *
   * 1. 借りている人からの入金を家賃の科目に直し、契約の額に合わせて家賃・礼金・敷金に分ける（人がまだ見ていない、締めていない月の仕訳だけ）
   * 2. 相手の覚え・借りている人の名前・前に決まったものから決める。残りは推論に聞き、分からなければ、分からないと残して人に見せる
   * 3. 物件の使い道から、家賃の消費税の区分を直す
   *
   * @param again 物件や借りている人の顔ぶれが変わったので、推論の前の答えを手がかりにしない
   *
   * @returns 新しく付けた数（分からなかったものを除く）
   */
  async apply(c: ClosingBooks, again = false): Promise<number> {
    const { store } = this.deps;
    if (c.form !== 'sole') return 0;
    const rentals = await store.listRentals(c.tenantId);
    if (rentals.length === 0) return 0;
    const byId = new Map(c.accounts.map((a) => [a.id, a]));
    const past = bkShiftMonth(bkFiscalYear(c.open, c.fiscalStartMonth).from, -12);
    const from = `${past < c.start ? c.start : past}-01`;
    const [list, marks, rules] = await Promise.all([store.listEntries(c.tenantId, { from, asc: true }), store.listRentalMarks(c.tenantId, { from }), store.listRentalRules(c.tenantId)]);
    const entries = await Promise.all(list.map((e) => this.asRent(c, e, rentals, byId)));
    const had = new Map(marks.map((m) => [m.entryId, m]));
    const clues = { rentals, accounts: byId, rules: new Map(rules.map((r) => [r.key, r])), past: new Map<string, BkRentalMark>() };
    for (const e of entries) { const m = had.get(e.id); const key = m && m.target !== null && !(again && m.by === 'ai') ? pastKey(e, byId) : ''; if (key && (m!.by === 'user' || !clues.past.has(key) || clues.past.get(key)!.by !== 'user')) clues.past.set(key, m!); }
    const put = new Map<string, Mark>();
    const ask = new Map<string, BkEntry[]>();
    for (const e of entries) {
      const cur = had.get(e.id);
      if (!asksRental(e, byId)) {
        // 科目の決まっていない入金は、借りている人からのものかだけを 1 度尋ねる
        if (!cur && this.mayBeRent(c, e, byId)) ask.set(e.id, [e]);
        continue;
      }
      if (cur?.by === 'user' || (cur && cur.target !== null && e.date.slice(0, 7) < c.open)) continue;
      const g = guessRental(e, clues);
      if (g) {
        if (!cur || cur.by !== g.by || cur.target !== g.target || cur.leaseId !== g.leaseId || cur.pct !== g.pct) put.set(e.id, { entryId: e.id, ...g, updatedBy: 'system' });
      } else if (!cur || (cur.by === 'tenant' && cur.target === null)) { const key = pastKey(e, byId) || e.id; ask.set(key, [...(ask.get(key) ?? []), e]); }
    }
    for (const m of await this.ask(c, ask, rentals, marks, entries)) put.set(m.entryId, m);
    await store.saveRentalMarks(c.tenantId, [...put.values()]);
    for (const e of entries) {
      const m = put.get(e.id) ?? had.get(e.id);
      const tenant = m?.leaseId ? rentals.find((r) => r.id === m.target)?.leases.find((l) => l.id === m.leaseId)?.tenant : undefined;
      await this.fixLines(c, tenant && this.mayBeRent(c, e, byId) ? await this.toRent(c, e, tenant, byId) : e, m, rentals, byId);
    }
    return [...put.values()].filter((m) => m.target !== null && !had.get(m.entryId)?.target).length;
  }

  /** 推論に聞く。使えないときは何も残さず、次の取り込みで聞き直す。 */
  private async ask(c: ClosingBooks, groups: ReadonlyMap<string, BkEntry[]>, rentals: BkRental[], marks: readonly BkRentalMark[], entries: readonly BkEntry[]): Promise<Mark[]> {
    if (groups.size === 0) return [];
    const llm = await this.deps.llmFor(c.tenantId).catch(() => null);
    if (!llm || !aiAvailable(llm)) return [];
    const byId = new Map(c.accounts.map((a) => [a.id, a]));
    const known = new Map(entries.map((e) => [e.id, e]));
    const examples = [...new Set(marks.filter((m) => m.by === 'user' && m.target !== null && known.get(m.entryId)?.party).map((m) => `${known.get(m.entryId)!.party} → ${this.targetText(rentals, m.target)}`))];
    const active = rentals.filter((r) => r.active);
    const rows = [...groups].map(([key, list]): RentalQuestion => {
      const e = list.at(-1)!;
      const l = e.lines.find((x) => { const a = byId.get(x.accountId); return !!a && (!bkIsBalance(a.section) || isDepositHeld(a)); }) ?? e.lines.find((x) => x.side === 'credit')!;
      return { key, party: e.party, memo: e.memo, account: byId.get(l.accountId)!.name, income: l.side === 'credit', amount: l.amount, count: list.length, date: e.date };
    });
    const notes = await this.deps.notes(c).catch(() => []);
    const out: Mark[] = [];
    for (let i = 0; i < rows.length; i += ASK_RENTALS) {
      const part = rows.slice(i, i + ASK_RENTALS);
      try {
        const got = await askRentals(llm, part, active.length > 0 ? active : rentals, { notes, examples });
        for (const r of part) {
          const g = got.get(r.key) ?? { target: null, leaseId: '', why: '' };
          for (const e of groups.get(r.key)!) {
            // 科目の決まっていない入金で、借りている人でもなければ、「確かめた」とだけ残す（科目が決まったら、もう一度見分ける）
            const open = !asksRental(e, byId) && !g.leaseId;
            out.push({ entryId: e.id, by: open ? 'tenant' : 'ai', target: open || (g.target === '' && isRentalOnly(e, byId)) ? null : g.target, leaseId: g.leaseId, pct: 100, why: open ? '' : g.why, updatedBy: 'system' });
          }
        }
      } catch (err) { this.deps.log.warn('不動産の分かどうかを AI に尋ねられませんでした', { tenantId: c.tenantId, err }); }
    }
    return out;
  }

  private editable(c: ClosingBooks, e: BkEntry): boolean { return !e.voidedAt && !e.reviewedAt && e.decided !== 'user' && e.date.slice(0, 7) >= c.open && e.lines.every((l) => !l.ref); }

  /** 借りている人からの入金かもしれない、家賃の科目になっていない仕訳か（人が決めた科目は変えない）。 */
  private mayBeRent(c: ClosingBooks, e: BkEntry, byId: ReadonlyMap<string, BkAccount>): boolean {
    if (e.source !== 'bank' || (e.decided !== 'ai' && e.decided !== 'unknown') || !this.editable(c, e) || e.lines.length !== 2) return false;
    const a = byId.get(e.lines.find((x) => x.side === 'credit')?.accountId ?? '');
    return !!a && !isRentalSales(a) && !isDepositHeld(a) && !c.banks.some((b) => b.accountId === a.id);
  }

  /** 借りている人からの入金を、家賃の科目にする。 */
  private async toRent(c: ClosingBooks, e: BkEntry, tenant: string, byId: ReadonlyMap<string, BkAccount>): Promise<BkEntry> {
    const id = [...byId.values()].find((x) => (x.kin ?? x.id) === 'rental-income')?.id;
    if (!id) return e;
    const l = e.lines.find((x) => x.side === 'credit')!;
    const next: BkEntry = { ...e, party: e.party || tenant, decided: 'rule', reason: '貸している物件の、借りている人からの入金', lines: e.lines.flatMap((x) => (x === l ? this.line(c, byId, id, l.amount, 'exempt', e.date) : [x])) };
    await this.change(c, e, next);
    return next;
  }

  /** 名前が字のとおり同じ、借りている人からの入金を、家賃の科目にする。 */
  private async asRent(c: ClosingBooks, e: BkEntry, rentals: readonly BkRental[], byId: ReadonlyMap<string, BkAccount>): Promise<BkEntry> {
    if (!this.mayBeRent(c, e, byId)) return e;
    const hit = rentals.flatMap((r) => r.leases).find((x) => x.tenant && [e.party, e.memo].some((t) => t && sameParty(x.tenant, t)));
    return hit ? this.toRent(c, e, hit.tenant, byId) : e;
  }

  private line(c: ClosingBooks, byId: ReadonlyMap<string, BkAccount>, id: string, amount: number, tax: BkTaxDefault, date: string): BkLine[] {
    return taxedLine('credit', id, amount, c.settings.taxpayer === 'exempt' ? BK_NO_TAX : taxFor(byId.get(id)!, tax, date, c.table, null));
  }

  private async change(c: ClosingBooks, was: BkEntry, next: BkEntry): Promise<void> {
    await this.deps.store.updateEntry(c.tenantId, next);
    await this.deps.noted({ tenantId: c.tenantId, userId: 'system' }, 'update', next.id, { reason: next.reason, before: was.lines, after: next.lines });
  }

  /** 家賃の入金を、契約の額に合わせて分け、物件の使い道から消費税の区分を直す。 */
  private async fixLines(c: ClosingBooks, e: BkEntry, m: Pick<BkRentalMark, 'target' | 'leaseId'> | undefined, rentals: readonly BkRental[], byId: ReadonlyMap<string, BkAccount>): Promise<void> {
    const r = m?.target ? rentals.find((x) => x.id === m.target) : undefined;
    if (!r || !this.editable(c, e)) return;
    const lines = rentLines(e, r, r.leases.find((l) => l.id === m!.leaseId), byId, (id, amount, tax) => this.line(c, byId, id, amount, tax, e.date));
    if (lines) await this.change(c, e, { ...e, lines });
  }

  /** 書き出しに入れる、物件・印・覚え。 */
  async forExport(tenantId: string): Promise<{ rentals: BkRental[]; rentalMarks: BkRentalMark[]; rentalRules: BkRentalRule[] }> {
    const { store } = this.deps;
    const [rentals, rentalMarks, rentalRules] = await Promise.all([store.listRentals(tenantId), store.listRentalMarks(tenantId), store.listRentalRules(tenantId)]);
    return { rentals, rentalMarks, rentalRules };
  }
}
