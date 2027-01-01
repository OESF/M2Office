/**
 * @file 決算の処理（仕様書 第58.18節、ADR-0181）。9 つの項目の様子・会社の答え・固定資産の台帳・決算の仕訳を入れること。
 *
 * - 見られる・行えるのは経理の担当だけ。仕訳を入れるのは、人が画面で「入れる」を押したときだけ（お金の確定）。秘書と業務のツールには出さない
 * - 額は `assets.ts`・`closing.ts`・`tax-estimate.ts` の決まった計算だけが作る。AI は資産の種類を選ぶだけ
 * - 入れた仕訳はもとの記録の印（`年度:項目`）で引き当て、いまの計算と違っていれば「数字が変わりました」と示す
 */

import { randomUUID } from 'node:crypto';
import {
  BK_ASSET_KIND_LABELS, BK_BAD_DEBT_LABELS, BK_CLOSING_KINDS, BK_SOLE_CLOSING_KINDS, bkSoleOf, BK_CLOSING_LABELS, BK_CLOSING_LIMITS, BK_DEP_LABELS, BK_LIMITS, DEFAULT_BK_ACCOUNTS, DEFAULT_CLOSING_ANSWERS, bkFiscalYear, bkMonthEnd, bkShiftMonth, bkTaxRuleAt, bkNamed, bkIs,
  type AccountingSettings, type BkAccount, type BkAsset, type BkBankAccount, type BkAssetGuess, type BkAssetKind, type BkAssetOption, type BkBadDebtWay, type BkClosingAnswers, type BkClosingKind, type BkClosingStep, type BkClosingView, type BkDepMethod,
  type BkEntry, type BkForm, type BkInterim, type BkPeriod, type TaxRateEntry,
} from '@m2office/shared';
import type { LlmProvider } from '../llm/provider.js';
import { aiAvailable } from '../llm/unconfigured.js';
import type { Logger } from '../log/logger.js';
import { askAssetKind } from './ai.js';
import { SPECIAL_YEAR_LIMIT, assetOptions, assetProblem, assetYear, statutoryMethod, usedLife } from './assets.js';
import { accountOf, bookLines, isExcluded, trialBalance, type Books } from './calc.js';
import { CLOSING_ACCOUNTS, accrualDrafts, assetDrafts, badDebtDrafts, consumptionDrafts, corporateDrafts, costOf, inventoryDrafts, prepaidDrafts } from './closing.js';
import { equipmentInput, incentiveAssets, incentiveStop, readIncentive, type EquipmentInput } from './equipment.js';
import { USEFUL_LIVES } from './law/useful-life.js';
import { consumptionFromBooks, consumptionResult } from './returns/books.js';
import { corpAnswers, donationsOf, estimateMore, wagesOf, type CorpAnswered } from './returns/corporate-books.js';
import type { Draft, OpenItem } from './posting.js';
import { AccountingRefused, type AccountingStore } from './store.js';
import { isWage, type WageBooks } from './wage-credit.js';
import { entertainmentOver, estimateTax, officerExcess, type EstimateInput } from './tax-estimate.js';

type Who = { tenantId: string; userId: string };
type Fail = { error: string };

/** 帳簿の様子（`AccountingService` が読んで渡す）。 */
export interface ClosingBooks {
  tenantId: string;
  /** 会社の正式な名前 */
  companyName: string;
  settings: AccountingSettings;
  fiscalStartMonth: number;
  accounts: BkAccount[];
  periods: BkPeriod[];
  banks: BkBankAccount[];
  start: string;
  /** 次に締める月 */
  open: string;
  table: TaxRateEntry[];
  /** 事業の形態（第61.3節）。無ければ法人 */
  form?: BkForm;
}

/** `AccountingService` から借りる処理。 */
export interface ClosingDeps {
  store: AccountingStore;
  /** 経理の担当なら帳簿の様子、そうでなければ断りの言葉 */
  open: (who: Who) => Promise<ClosingBooks | Fail>;
  books: (c: ClosingBooks, to: string) => Promise<Books>;
  record: (who: Who, action: string, detail: Record<string, unknown>) => Promise<void>;
  llmFor: (tenantId: string) => Promise<LlmProvider>;
  /** 在庫管理の、その日の終わりの数と仕入れの値段から出した額。使っていなければ `null` */
  stockValue?: (tenantId: string, until: string) => Promise<{ value: number; missing: number } | null>;
  now: () => Date;
  log: Logger;
}

const JST = 9 * 3_600_000;
const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const isMonth = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const yenOf = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== '' && Number.isSafeInteger(n) && n >= 0 && n <= BK_LIMITS.amountMax ? n : null; };
const rateOf = (v: unknown, max: number): number | null => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 1000) / 1000 : null; };
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, 500).map(obj) : []);
const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
const SIMPLE_RATES = [90, 80, 70, 60, 50, 40];
/** 期間のある費用が入りやすい科目。 */
const PERIOD_ACCOUNTS = ['insurance', 'rent', 'lease', 'fee', 'membership', 'communication', 'advertising', 'misc', 'repair'];
const GOODS = ['supplies', 'repair', 'misc', 'books', 'advertising', 'training', 'fee', 'benefits'];

/** 台帳に載せる科目か（敷金・貸付・有価証券などは、償却しない）。 */
const depreciable = (a: BkAccount): boolean => a.section === 'fixed-asset' && !bkNamed(a, /敷金|保証金|貸付|出資|株|証券|保険/);

/** 答えを確かめて、持っている答えに重ねる。知らない欄と、読めない値は使わない。 */
export function mergeAnswers(cur: BkClosingAnswers, patch: Record<string, unknown>, accounts: BkAccount[]): BkClosingAnswers {
  const next = structuredClone(cur);
  const has = (k: keyof BkClosingAnswers) => Object.hasOwn(patch, k);
  const account = (v: unknown) => accounts.find((a) => a.id === v)?.id ?? null;
  const interim = (v: unknown): BkInterim | null => { const x = obj(v); const amount = yenOf(x['amount']); const id = account(x['accountId']); const local = yenOf(x['local']); return amount && id ? { amount, accountId: id, ...(local !== null ? { local: Math.min(local, amount) } : {}) } : null; };
  for (const k of ['inventory', 'officerExcess', 'capital', 'employees'] as const) if (has(k)) next[k] = yenOf(patch[k]);
  for (const k of ['smallDining', 'fines', 'businessTaxPaid', 'carriedLoss'] as const) if (has(k)) next[k] = yenOf(patch[k]) ?? 0;
  if (has('founded')) next.founded = patch['founded'] === true;
  if (has('simpleRate')) next.simpleRate = SIMPLE_RATES.find((r) => r === Number(patch['simpleRate'])) ?? null;
  if (has('simpleKinds')) next.simpleKinds = Object.fromEntries(Object.entries(obj(patch['simpleKinds'])).filter(([k, v]) => account(k) && Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 6).map(([k, v]) => [k, Number(v)]));
  if (has('interimConsumption')) next.interimConsumption = interim(patch['interimConsumption']);
  if (has('interimCorporate')) next.interimCorporate = interim(patch['interimCorporate']);
  if (has('accruals')) next.accruals = list(patch['accruals']).flatMap((x) => { const id = account(x['accountId']); const amount = yenOf(x['amount']); return id && amount && str(x['entryId'], 80) ? [{ entryId: str(x['entryId'], 80), accountId: id, amount }] : []; });
  if (has('prepaids')) {
    next.prepaids = list(patch['prepaids']).flatMap((x) => {
      const id = account(x['accountId']);
      return id && str(x['entryId'], 80) && isMonth(x['from']) && isMonth(x['to']) && x['from'] <= x['to'] && x['to'] <= bkShiftMonth(x['from'], 599) ? [{ entryId: str(x['entryId'], 80), accountId: id, from: x['from'], to: x['to'] }] : [];
    });
  }
  if (has('badDebts')) next.badDebts = list(patch['badDebts']).flatMap((x) => (str(x['ref'], 120) && Object.hasOwn(BK_BAD_DEBT_LABELS, String(x['way'])) ? [{ ref: str(x['ref'], 120), way: x['way'] as BkBadDebtWay }] : []));
  if (has('local')) {
    const l = obj(patch['local']);
    const b = Array.isArray(l['business']) ? l['business'].slice(0, 3).map((v) => rateOf(v, 20)) : [];
    next.local = { business: b.length === 3 && b.every((v): v is number => v !== null) ? [b[0]!, b[1]!, b[2]!] : null, inhabitants: rateOf(l['inhabitants'], 20), perCapita: yenOf(l['perCapita']) };
  }
  if (has('notAssets')) next.notAssets = [...new Set((Array.isArray(patch['notAssets']) ? patch['notAssets'] : []).map((v) => str(v, 80)).filter(Boolean))].slice(0, 2000);
  return next;
}

/** 法人税などの科目の、年度の中の動き（申告書の納税充当金の計算に使う。第58.19.3節）。 */
export interface CorporateLedger {
  /** 未払法人税等の、始めの残り・納付で減った額・足した額 */
  reserve: { open: number; paid: number; added: number };
  /** 「法人税、住民税及び事業税」のうち、決算の計上と中間の納付のほか（前の年度の税金・引かれた所得税・延滞税など） */
  other: number;
  /** 中間の納付が、いま「法人税、住民税及び事業税」に入っている額 */
  interim: number;
  /** 前の年度の税金を、未払ではなく、納めたときの費用にした会社か */
  paidAsCost: boolean;
  /** 未収入金の始めの残り（戻る税金が入っているはず） */
  receivable: number;
}

/** 作った決算の中身（画面に出すものと、入れる仕訳の案）。 */
export interface ClosingBuilt { view: BkClosingView; drafts: Map<BkClosingKind, Draft[]>; posted: BkEntry[]; books: ClosingBooks; /** 年度の仕訳（始めの残高を除く） */ entries: BkEntry[]; /** 年度の月の数 */ months: number; /** 帳簿の合計（決算書を作るもと）と、年度の中で帳簿のある始めの月 */ ledger: Books; began: string; /** 法人税などの科目の動き */ corporate: CorporateLedger; /** 「申告」の法人税の答え */ answered: CorpAnswered; /** 従業員の給料と賞与（この年度と前の年度） */ wages: WageBooks; /** 設備の税額控除の材料。無ければ `null` */ equipment: EquipmentInput | null; /** 税額の見込みの材料 */ estimate: EstimateInput }

/**
 * 決算の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。権限は、どの口も初めに `open` で確かめる
 */
export class AccountingClosing {
  constructor(private readonly deps: ClosingDeps) {}

  private today(): string { return new Date(this.deps.now().getTime() + JST).toISOString().slice(0, 10); }

  /** 選べる年度（終わりの月。新しい順）と、初めに開く年度（閉じていない、終わった年度のうち古いもの）。 */
  private years(c: ClosingBooks): { all: string[]; first: string } {
    const now = this.today().slice(0, 7);
    const all: string[] = [];
    for (let y = bkFiscalYear(c.start, c.fiscalStartMonth); y.from <= now && all.length < 60; y = bkFiscalYear(bkShiftMonth(y.to, 1), c.fiscalStartMonth)) all.push(y.to);
    const locked = new Set(c.periods.filter((p) => p.status === 'locked').map((p) => p.month));
    return { first: all.find((to) => to < now && !locked.has(to)) ?? all.at(-1) ?? bkFiscalYear(c.start, c.fiscalStartMonth).to, all: all.reverse() };
  }

  private async answersOf(tenantId: string, to: string): Promise<BkClosingAnswers> {
    const saved = await this.deps.store.getClosing(tenantId, to);
    if (saved) return { ...structuredClone(DEFAULT_CLOSING_ANSWERS), ...saved };
    // 資本金・従業員の数・地方税の率・みなし仕入率は、前の年度の答えから始める
    const prev = await this.deps.store.getClosing(tenantId, bkShiftMonth(to, -12));
    return { ...structuredClone(DEFAULT_CLOSING_ANSWERS), ...(prev ? { capital: prev.capital ?? null, employees: prev.employees ?? null, local: prev.local ?? DEFAULT_CLOSING_ANSWERS.local, simpleRate: prev.simpleRate ?? null, simpleKinds: prev.simpleKinds ?? {} } : {}) };
  }

  /** 決算に使う科目が会社の一覧に無ければ、標準の一覧から足す（同じ名前の科目があれば足さない）。 */
  private async ensureAccounts(c: ClosingBooks): Promise<ClosingBooks> {
    const missing = DEFAULT_BK_ACCOUNTS.filter((a) => (CLOSING_ACCOUNTS as readonly string[]).includes(a.id) && !c.accounts.some((x) => x.id === a.id || x.name === a.name));
    if (missing.length === 0) return c;
    await this.deps.store.saveAccounts(c.tenantId, missing);
    return { ...c, accounts: await this.deps.store.listAccounts(c.tenantId) };
  }

  /** 標準の科目の ID を、会社の一覧の科目に読み替える（会社が同じ名前で足していたとき）。 */
  private toCompany(c: ClosingBooks, drafts: Draft[]): Draft[] {
    const own = new Set(c.accounts.map((a) => a.id));
    const map = new Map(DEFAULT_BK_ACCOUNTS.filter((a) => !own.has(a.id)).flatMap((a) => { const x = c.accounts.find((y) => y.name === a.name); return x ? [[a.id, x.id] as const] : []; }));
    return map.size === 0 ? drafts : drafts.map((d) => ({ ...d, lines: d.lines.map((l) => ({ ...l, accountId: map.get(l.accountId) ?? l.accountId })) }));
  }

  /** 年度の決算の中身を作る（申告の処理からも使う。権限は、呼ぶ側が先に確かめる）。 */
  async build(first: ClosingBooks, yearTo: unknown): Promise<ClosingBuilt> {
    const { store } = this.deps;
    const own = await this.ensureAccounts(first);
    const y = this.years(own);
    const to = isMonth(yearTo) && y.all.includes(yearTo) ? yearTo : y.first;
    const from = bkShiftMonth(to, -11);
    // 消費税の計算のしかたは、届け出ると年度で変わる
    const c: ClosingBooks = { ...own, settings: { ...own.settings, taxRule: bkTaxRuleAt(own.settings, from) } };
    const began = from < c.start ? c.start : from;
    const s = c.settings;
    const next = bkShiftMonth(to, 1);
    const [answers, books, entries, posted, registered, openItems, stock, planned] = await Promise.all([
      this.answersOf(c.tenantId, to), this.deps.books(c, to), store.listEntries(c.tenantId, { from: `${began}-01`, to: bkMonthEnd(bkShiftMonth(to, 2)), asc: true }),
      store.listEntries(c.tenantId, { source: 'closing', asc: true }).then((l) => l.filter((e) => e.sourceId.startsWith(`${to}:`))), store.listAssets(c.tenantId), store.openItems(c.tenantId),
      this.deps.stockValue?.(c.tenantId, bkMonthEnd(to)).catch(() => null) ?? null, store.getOutlook(c.tenantId, to),
    ]);
    const byId = new Map(entries.map((e) => [e.id, e]));
    const accountById = new Map(c.accounts.map((a) => [a.id, a]));
    const inYear = entries.filter((e) => e.date <= bkMonthEnd(to) && e.source !== 'opening');
    const trial = trialBalance(books, began, to, true);
    const closingOf = (id: string) => trial.rows.find((r) => r.accountId === id)?.closing ?? 0;
    // 帳簿に載る額で数える（税抜の会社では、消費税の分が仮払・仮受の行になる）
    const net = (lines: BkEntry['lines']) => {
      const m = new Map<string, number>();
      for (const l of bookLines(lines, s, c.accounts)) m.set(l.accountId, (m.get(l.accountId) ?? 0) + (l.side === 'debit' ? l.amount : -l.amount));
      return m;
    };
    const of = (kind: BkClosingKind) => posted.filter((e) => e.sourceId.slice(to.length + 1).split(':')[0] === kind);
    /** その項目の決算の仕訳を除いた、資産の科目の残り。 */
    const without = (id: string, kind: BkClosingKind) => closingOf(id) - of(kind).filter((e) => e.adjusting).reduce((n, e) => n + (net(e.lines).get(id) ?? 0), 0);
    const std = (id: string) => c.accounts.find((a) => a.id === id)?.id ?? c.accounts.find((a) => a.name === DEFAULT_BK_ACCOUNTS.find((x) => x.id === id)?.name)?.id ?? id;
    const partial = c.start > from;
    const months = partial && answers.founded ? (Number(to.slice(0, 4)) - Number(c.start.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(c.start.slice(5)) + 1 : 12;
    const locked = c.periods.some((p) => p.month === to && p.status === 'locked');
    const drafts = new Map<BkClosingKind, Draft[]>();
    const stops = new Map<BkClosingKind, string>();
    const notes = new Map<BkClosingKind, string[]>();

    // ---- 固定資産 ----
    const assets = registered.filter((a) => a.acquiredOn <= bkMonthEnd(to) && (!a.openingMonth || a.openingMonth <= to)).map((a) => ({ ...a, year: assetYear(a, to, c.fiscalStartMonth) }))
      .filter((a) => a.year.opening > 0 || a.year.added > 0 || a.year.closing > 0 || (a.disposal && a.disposal.on.slice(0, 7) >= from && a.disposal.on.slice(0, 7) <= to));
    const bad = assets.map((a) => [a.name, assetProblem(a)] as const).find(([, p]) => p);
    const sole = c.form === 'sole';
    // 個人事業では、資産の事業でない分の償却費を事業主貸にする（第61.10節）
    const [draw, loan] = [c.accounts.find((a) => a.role === 'owner-draw')?.id, c.accounts.find((a) => a.role === 'owner-loan')?.id];
    const made = assetDrafts(to, assets.map((a) => ({ a, y: a.year })), byId, s, c.table, sole && draw && loan ? { draw, loan } : null);
    drafts.set('assets', made.drafts);
    if (bad || made.stop) stops.set('assets', bad ? `「${bad[0]}」: ${bad[1]}` : made.stop);
    // 設備の特例（第58.31.19節）。資本金を入れる前は、3,000 万円以下とみなして見る
    const favored = sole ? [] : incentiveAssets(assets, `${from}-01`, bkMonthEnd(to));
    const soon = favored.find((a) => a.disposal && a.disposal.on <= bkMonthEnd(to));
    const noGo = soon ? `「${soon.name}」は、使い始めた年度のうちに手放しています。この形の設備の特例には、まだ対応していません。台帳で特例を外してください` : bad ? '' : incentiveStop(favored, answers.capital ?? 0);
    if (noGo) stops.set('assets', noGo);
    const taken = new Set([...registered.map((a) => a.entryId).filter((x): x is string => !!x), ...answers.notAssets]);
    const candidates = inYear.filter((e) => !taken.has(e.id) && e.source !== 'closing').flatMap((e) => e.lines.filter((l) => {
      const a = accountById.get(l.accountId);
      if (l.side !== 'debit' || !a) return false;
      return depreciable(a) || (GOODS.includes(a.id) && costOf(l, s) >= BK_CLOSING_LIMITS.asset);
    }).slice(0, 1).map((l) => ({ entryId: e.id, no: e.no, accountId: l.accountId, date: e.date, party: e.party, memo: e.memo, cost: costOf(l, s) }))).slice(0, BK_CLOSING_LIMITS.rowsMax);
    const assetGaps = [...new Set([...assets.map((a) => a.accountId), ...c.accounts.filter((a) => depreciable(a) && !bkNamed(a, /土地/)).map((a) => a.id)])].map((accountId) => ({
      accountId, books: without(accountId, 'assets'),
      register: assets.filter((a) => a.accountId === accountId).reduce((n, a) => n + a.year.opening + (a.bookedAccountId && a.bookedAccountId !== accountId ? 0 : a.year.added), 0),
    })).filter((x) => x.books !== x.register);
    const specialUsed = assets.filter((a) => a.method === 'special' && a.serviceOn.slice(0, 7) >= from && a.serviceOn.slice(0, 7) <= to).reduce((n, a) => n + a.cost, 0);
    // 少額の特例は青色申告だけ（白色申告の個人事業では使えない。No.2100）
    const specialCap = sole && bkSoleOf(s).filing === 'white' ? 0 : Math.floor((SPECIAL_YEAR_LIMIT * months) / 12);
    if (specialUsed > specialCap) stops.set('assets', `少額の特例は、この年度の合計で ${yen(specialCap)}までです（いま ${yen(specialUsed)}）。どれかの方法を変えてください`);

    // ---- 棚卸 ----
    const before = without(std('inventory'), 'inventory');
    if (answers.inventory === null) stops.set('inventory', '年度の終わりの在庫の額を入れてください');
    else if (before < 0) stops.set('inventory', `「商品」の残りがマイナス（${yen(before)}）です。仕訳を直してください`);
    else drafts.set('inventory', inventoryDrafts(to, before, answers.inventory));

    // ---- 未払と前払 ----
    const seen = new Map<string, Set<string>>();
    for (const e of inYear) if (e.party) for (const l of e.lines) if (l.side === 'debit') { const k = `${l.accountId}|${e.party}`; seen.set(k, (seen.get(k) ?? new Set()).add(e.date.slice(0, 7))); }
    const isCost = (id: string) => { const a = accountById.get(id); return !!a && (a.section === 'cogs' || a.section === 'sga' || a.section === 'other-expense') && !a.role?.match(/salary|bonus|officer-pay|welfare/); };
    const accrualRows = entries.filter((e) => e.date > bkMonthEnd(to) && e.source !== 'closing' && e.source !== 'opening' && e.source !== 'payroll').flatMap((e) => e.lines.filter((l) => l.side === 'debit' && isCost(l.accountId))
      .map((l) => ({ entryId: e.id, accountId: l.accountId, date: e.date, party: e.party, memo: e.memo, amount: l.amount, likely: e.date.startsWith(next) && (seen.get(`${l.accountId}|${e.party}`)?.size ?? 0) >= 3 })))
      .sort((a, b) => Number(b.likely) - Number(a.likely) || b.amount - a.amount).slice(0, BK_CLOSING_LIMITS.rowsMax);
    drafts.set('accruals', accrualDrafts(to, answers.accruals, byId, c.accounts, c.open));
    // 毎月払っている相手の分は、次の月の分かもしれない年度の最後の月だけを出す
    const monthly = (id: string, party: string) => (seen.get(`${id}|${party}`)?.size ?? 0) >= 3;
    const booked = new Set(registered.map((a) => a.entryId));
    const prepaidRows = inYear.filter((e) => !booked.has(e.id) && (e.source !== 'closing' || e.sourceId.includes(':prepaids:'))).flatMap((e) => e.lines.filter((l) => l.side === 'debit' && PERIOD_ACCOUNTS.includes(l.accountId)
      && (e.source === 'closing' || (monthly(l.accountId, e.party) ? e.date.startsWith(to) && l.amount >= BK_LIMITS.large / 10 : l.amount >= BK_LIMITS.large || /年間|年払|一括|ヶ月分|か月分|年分/.test(e.memo))))
      .map((l) => ({ entryId: e.id, accountId: l.accountId, date: e.date, party: e.party, memo: e.memo, amount: l.amount }))).sort((a, b) => b.amount - a.amount).slice(0, BK_CLOSING_LIMITS.rowsMax);
    drafts.set('prepaids', prepaidDrafts(to, answers.prepaids, byId, c.open));

    // ---- 回収できない売掛金（もう落とした分も、選び直せるように戻して数える） ----
    const receivableId = accountOf(c.accounts, 'receivable');
    const items = new Map<string, OpenItem>(openItems.filter((o) => o.accountId === receivableId && o.amount > 0).map((o) => [o.ref, { ...o }]));
    for (const l of of('bad-debts').flatMap((e) => e.lines)) {
      if (l.accountId !== receivableId || !l.ref) continue;
      const o = items.get(l.ref);
      if (o) o.amount += l.amount; else items.set(l.ref, { ref: l.ref, accountId: receivableId, amount: l.amount, party: '', date: `${from}-01` });
    }
    const limit = bkShiftMonth(to, -BK_CLOSING_LIMITS.oldMonths);
    const refs = [...items.values()].filter((o) => o.date.slice(0, 7) <= limit || answers.badDebts.some((x) => x.ref === o.ref));
    const invoices = refs.length > 0 ? await store.listEntries(c.tenantId, { source: 'invoice', to: bkMonthEnd(to) }) : [];
    const sourceOf = (ref: string) => invoices.filter((e) => e.sourceId.split('#')[0] === ref.replace(/^invoice:/, ''));
    const receivables = refs.map((o) => {
      const e = sourceOf(o.ref)[0];
      const date = e?.date ?? o.date;
      return { ref: o.ref, party: e?.party || o.party, date, amount: o.amount, months: (Number(to.slice(0, 4)) - Number(date.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(date.slice(5, 7)) };
    }).sort((a, b) => a.date.localeCompare(b.date));
    drafts.set('bad-debts', badDebtDrafts(to, answers.badDebts, [...items.values()], (ref) => sourceOf(ref).flatMap((e) => e.lines.filter((l) => l.side === 'credit')), c.accounts));

    // ---- 役員の報酬と交際費（仕訳は無い。税額の見込みに使う） ----
    const pay = accountOf(c.accounts, 'officer-pay');
    const perMonth = new Map<string, number>();
    for (const t of books.totals) if (t.accountId === pay && !t.adjusting && t.month >= began && t.month <= to) perMonth.set(t.month, (perMonth.get(t.month) ?? 0) + (t.side === 'debit' ? t.amount : -t.amount));
    const payMonths = Array.from({ length: months }, (_, i) => bkShiftMonth(to, i + 1 - months)).filter((m) => m >= began).map((month) => ({ month, amount: perMonth.get(month) ?? 0 }));
    const officer = { months: payMonths, excess: officerExcess(payMonths) };
    const dining = c.accounts.filter((a) => bkIs(a, 'entertainment') || bkNamed(a, /交際|接待/)).reduce((n, a) => n + closingOf(a.id), 0);
    const ent = entertainmentOver(dining, answers.smallDining, `${months < 12 ? c.start : from}-01`, months);
    const entertainment = { total: dining, limit: ent?.limit ?? 0, over: ent?.over ?? 0 };
    if (!ent) stops.set('entertainment', 'この年度の上限の表が、まだ M2Office にありません。更新を待ってください');

    // ---- 消費税 ----
    const taxRows = books.totals.filter((t) => t.month >= began && t.month <= to);
    const sign = (side: 'debit' | 'credit') => (side === 'credit' ? 1 : -1);
    const excluded = isExcluded(s);
    // 仮受は負債なので、決算の仕訳を除くときの符号が資産と逆になる
    const receivedId = accountOf(c.accounts, 'tax-received');
    const received = excluded ? closingOf(receivedId) + of('consumption').reduce((n, e) => n + (net(e.lines).get(receivedId) ?? 0), 0) : taxRows.reduce((n, t) => n + sign(t.side) * t.taxReceived, 0);
    const paid = excluded ? without(accountOf(c.accounts, 'tax-paid'), 'consumption') : taxRows.reduce((n, t) => n - sign(t.side) * t.taxPaid, 0);
    // 計上する額は、申告書と同じ計算で出す（第58.19.1節）
    const ct = consumptionFromBooks({ from: months < 12 ? c.start : from, to, months, entries: inYear, accounts: c.accounts, settings: s, answers, baseSales: null });
    const result = s.taxpayer === 'taxable' && s.taxRule ? consumptionResult(ct) : null;
    // 簡易課税では、食料品 1% の分は全額が控除されるので、みなし仕入率を掛ける前に除く（第58.30.4節）
    const food = taxRows.reduce((n, t) => n + sign(t.side) * t.low.received1, 0);
    const raw = s.taxRule === 'simple' ? Math.floor(((received - food) * (100 - (answers.simpleRate ?? 0))) / 100) : received - paid;
    const due = result?.year ?? (raw > 0 ? Math.floor(raw / 100) * 100 : raw);
    const mid = partial && !answers.founded ? `${monthText(c.start)}から付け始めたため、それより前の分が入っていません。前の帳簿と合わせて計算し、伝票で入れてください。この月に設立した会社なら、「この月に設立した」を選んでください` : '';
    const noConsumption = s.taxpayer === null ? '「設定」で、消費税の課税か免税かを選んでください'
      : s.taxpayer === 'exempt' ? '' : s.taxRule === null ? '「設定」で、消費税の計算（原則か簡易か）を選んでください'
        : mid || ct.stop || (!result && s.taxRule === 'simple' ? ct.form : '');
    if (noConsumption) stops.set('consumption', noConsumption);
    else if (s.taxpayer === 'taxable') drafts.set('consumption', consumptionDrafts(to, { received, paid, due, interim: answers.interimConsumption }, s, c.accounts));
    notes.set('consumption', s.taxpayer === 'exempt' ? [sole ? '免税なので、計上するものはありません' : '免税の会社なので、計上するものはありません'] : [result ? '「申告」の画面の申告書と、同じ計算です。2 割などの特例は入っていません' : '申告書の様式がまだ無い期間なので、預かった消費税と払った消費税の差です。申告書の計算とは、ずれることがあります', ...ct.notes]);

    // ---- 法人税など ----
    const pretax = trial.rows.reduce((n, r) => n + (r.section === 'sales' || r.section === 'other-income' || r.section === 'special-income' ? r.closing - r.opening : r.section === 'cogs' || r.section === 'sga' || r.section === 'other-expense' || r.section === 'special-loss' ? r.opening - r.closing : 0), 0);
    const payable = std('corporate-tax-payable');
    const side = (kind: 'debit' | 'credit') => inYear.flatMap((e) => e.lines).filter((l) => l.accountId === payable && l.side === kind).reduce((n, l) => n + l.amount, 0);
    const taxCost = new Set(c.accounts.filter((a) => a.section === 'corporate-tax').map((a) => a.id));
    const interimIn = answers.interimCorporate && taxCost.has(answers.interimCorporate.accountId) ? answers.interimCorporate.amount : 0;
    const openOf = (id: string) => trial.rows.find((r) => r.accountId === id)?.opening ?? 0;
    const reserve = { open: openOf(payable), paid: side('debit'), added: side('credit') };
    const corp = await corpAnswers(store, c.tenantId, to, partial && answers.founded, this.today() > bkMonthEnd(to));
    // 寄附の一覧に答えるまでは、「寄附金」の科目の仕訳を使う
    if (corp.answers.donations.length === 0) corp.answers.donations = donationsOf(c.accounts, inYear);
    const unpaid = corp.answers.opening ? Object.values(corp.answers.opening.unpaid).reduce((n, x) => n + x, 0) : 0;
    const corporate: CorporateLedger = {
      reserve, interim: interimIn, receivable: openOf(std('other-receivable')), paidAsCost: unpaid > 0 && reserve.open === 0 && reserve.paid === 0,
      other: [...taxCost].reduce((n, id) => n + without(id, 'corporate'), 0) - interimIn,
    };
    // 賃上げの控除に使う、会社の合計の給与。前の年度の帳簿が途中からなら、設立した会社のときだけ月の数が分かる
    const [prevFrom, prevTo] = [bkShiftMonth(from, -12), bkShiftMonth(to, -12)];
    const payIds = new Set(c.accounts.filter(isWage).map((a) => a.id));
    const payOf = (a: string, z: string) => { const rows = trialBalance(books, a, z, true).rows; return rows.filter((r) => payIds.has(r.accountId)).reduce((n, r) => n + r.closing - r.opening, 0); };
    const prevMonths = c.start <= prevFrom ? 12 : c.start > prevTo || !(await store.getClosing(c.tenantId, prevTo))?.founded ? 0 : (Number(prevTo.slice(0, 4)) - Number(c.start.slice(0, 4))) * 12 + Number(prevTo.slice(5)) - Number(c.start.slice(5)) + 1;
    const wages: WageBooks = { now: payOf(began, to), before: prevMonths > 0 ? payOf(c.start > prevFrom ? c.start : prevFrom, prevTo) : 0, beforeMonths: prevMonths };
    const startDay = `${months < 12 ? c.start : from}-01`;
    // 「申告」に答えがあれば、申告書と同じ所得で見込む
    const equipment = sole || noGo || bad ? null : equipmentInput(assets, corp.answers.equipment, answers.capital ?? 0, `${from}-01`, bkMonthEnd(to));
    const more = corp.saved || corp.carried || corp.answers.wages.use || equipment ? estimateMore(corp.answers, corporate, startDay, months, ['capital', 'capital-surplus'].reduce((n, id) => n + closingOf(std(id)), 0), wagesOf(corp.answers, { wages, months }, partial && answers.founded ? corp.answers.foundedOn ?? startDay : startDay, to, partial && answers.founded), equipment) : undefined;
    const estimate: EstimateInput = { startDay, months, pretax, officerExcess: answers.officerExcess ?? officer.excess, entertainmentOver: entertainment.over, answers, ...(more ? { more } : {}) };
    const tax = estimateTax(estimate);
    if (mid && !tax.stop) tax.stop = mid;
    if (tax.stop) stops.set('corporate', tax.stop); else drafts.set('corporate', corporateDrafts(to, tax.levies, answers.interimCorporate, corp.saved ? corp.answers.interim : null));
    notes.set('corporate', [more ? '「申告」の画面の申告書と、同じ所得で計算しています' : '申告の額ではなく、見込みです。「申告」の「法人税」に答えると、申告書と同じ額になります']);

    const steps = (sole ? BK_SOLE_CLOSING_KINDS : BK_CLOSING_KINDS).map((kind): BkClosingStep => {
      const want = this.toCompany(c, drafts.get(kind) ?? []);
      drafts.set(kind, want);
      const have = of(kind);
      const same = want.length === have.length && want.every((d) => { const e = have.find((x) => x.sourceId === d.sourceId); return !!e && sameLines(d.lines, e.lines); });
      const free = kind === 'officer' || kind === 'entertainment';
      const state: BkClosingStep['state'] = have.length > 0 ? (same && !stops.get(kind) ? 'posted' : 'stale') : answers.skipped.includes(kind) ? 'none' : free && answers.confirmed.includes(kind) ? 'confirmed' : 'todo';
      return {
        kind, state, stop: stops.get(kind) ?? '', notes: notes.get(kind) ?? [], entryIds: have.map((e) => e.id),
        lines: [...net(want.filter((d) => d.adjusting).flatMap((d) => d.lines))].filter(([, n]) => n !== 0).map(([accountId, n]) => ({ side: n > 0 ? 'debit' as const : 'credit' as const, accountId, amount: Math.abs(n) })).sort((x, z) => (x.side === z.side ? 0 : x.side === 'debit' ? -1 : 1)),
      };
    });
    // 法人税は、ほかの項目がすべて終わってからの数字で計算する
    const left = steps.filter((x) => x.kind !== 'corporate' && (x.state === 'todo' || x.state === 'stale'));
    if (left.length > 0 && !sole) steps.at(-1)!.notes.push(`先に ${left.map((x) => `「${BK_CLOSING_LABELS[x.kind]}」`).join('')}を終えてください（税引前の利益が変わります）`);

    const view: BkClosingView = {
      from, to, years: y.all, locked, partial, why: locked ? 'この年度は閉じてあります' : to >= c.open ? `${monthText(c.open)}から ${monthText(to)}までを締めると、決算の仕訳を入れられます` : '', steps, answers, assets, assetGaps, candidates,
      specialLeft: Math.max(0, specialCap - specialUsed), inventory: { before, stock }, accrualRows, prepaidRows, receivables, officer, entertainment, consumption: { received, paid, due }, tax, lives: USEFUL_LIVES, chosen: planned?.answers.chosen ?? [],
    };
    return { view, drafts, posted, books: c, entries: inYear, months, ledger: books, began, corporate, answered: corp, wages, equipment, estimate };
  }

  /** 決算の画面に出すもの（経理の担当だけ）。 */
  async view(who: Who, yearTo?: string): Promise<Fail | { closing: BkClosingView }> {
    const c = await this.deps.open(who);
    return 'error' in c ? c : { closing: (await this.build(c, yearTo)).view };
  }

  /** 会社の答えを残す。仕訳は入れない。 */
  async answer(who: Who, yearTo: unknown, patch: unknown): Promise<Fail | { closing: BkClosingView }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const b = await this.build(c, yearTo);
    if (yearTo !== b.view.to) return { error: '年度を選んでください' };
    if (b.view.locked) return { error: b.view.why };
    await this.deps.store.saveClosing(who.tenantId, b.view.to, mergeAnswers(b.view.answers, obj(patch), b.books.accounts), who.userId);
    await this.deps.record(who, 'closing', { year: b.view.to, ...obj(patch) });
    return { closing: (await this.build(c, yearTo)).view };
  }

  /**
   * 項目を進める（**お金の確定。人が画面で押したときだけ呼ぶ**）。
   *
   * @param action `post` は仕訳を入れる（前に入れたものは取り消して入れ直す）、`none` は該当なし、`confirm` は仕訳の無い項目を確かめた、`undo` は元に戻す
   */
  async act(who: Who, yearTo: unknown, kind: unknown, action: unknown): Promise<Fail | { closing: BkClosingView }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const b = await this.build(c, yearTo);
    const step = b.view.steps.find((x) => x.kind === kind);
    if (yearTo !== b.view.to || !step) return { error: '年度と項目を選んでください' };
    if (b.view.why) return { error: b.view.why };
    const { store } = this.deps;
    const at = this.deps.now().toISOString();
    const mine = b.posted.filter((e) => step.entryIds.includes(e.id));
    const free = step.kind === 'officer' || step.kind === 'entertainment';
    const want = b.drafts.get(step.kind) ?? [];
    if (action === 'post') {
      if (free) return { error: 'この項目には、入れる仕訳がありません' };
      if (step.stop) return { error: step.stop };
      if (want.length === 0 && mine.length === 0) return { error: '入れる仕訳がありません。当てはまるものが無ければ「該当なし」を押してください' };
    } else if (action === 'confirm') {
      if (!free) return { error: 'この項目は、仕訳を入れるか「該当なし」を選んでください' };
    } else if (action !== 'none' && action !== 'undo') return { error: '操作を選んでください' };
    try {
      // 戻しの仕訳は翌年度の月にあり、その月を締めていると取り消せない。先に試して、途中で止まらないようにする
      for (const e of [...mine].sort((x, z) => Number(x.adjusting) - Number(z.adjusting))) await store.voidEntry(who.tenantId, e.id, at);
      if (action === 'post') for (const d of want) if (!(await store.addEntry(who.tenantId, d, who.userId))) return { error: '入れられませんでした。もう一度試してください' };
    } catch (err) {
      if (err instanceof AccountingRefused) return { error: `${err.message}。翌年度の月を締めているときは、開け直してから、もう一度押してください` };
      throw err;
    }
    const off = (l: BkClosingKind[]) => l.filter((x) => x !== step.kind);
    const a = b.view.answers;
    await store.saveClosing(who.tenantId, b.view.to, { ...a, skipped: action === 'none' ? [...off(a.skipped), step.kind] : off(a.skipped), confirmed: action === 'confirm' ? [...off(a.confirmed), step.kind] : off(a.confirmed) }, who.userId);
    await this.deps.record(who, 'closing', { year: b.view.to, kind: step.kind, action });
    return { closing: (await this.build(c, yearTo)).view };
  }

  /** 年度を閉じる前に残っている項目の名前。 */
  async left(c: ClosingBooks, to: string): Promise<string[]> {
    return (await this.build(c, to)).view.steps.filter((x) => x.state === 'todo' || x.state === 'stale').map((x) => BK_CLOSING_LABELS[x.kind]);
  }

  // ---- 固定資産の台帳 -------------------------------------------------------------------------------

  /** 画面の入力から資産を作る。`error` があれば使えない。 */
  private readAsset(c: ClosingBooks, cur: BkAsset | undefined, i: Record<string, unknown>): Fail | { asset: BkAsset } {
    const kind = (Object.hasOwn(BK_ASSET_KIND_LABELS, String(i['kind'])) ? i['kind'] : cur?.kind) as BkAssetKind | undefined;
    if (!kind) return { error: '資産の種類を選んでください' };
    const name = str(i['name'], 80) || cur?.name || '';
    if (!name) return { error: '資産の名前を入れてください' };
    const acquiredOn = isDay(i['acquiredOn']) ? i['acquiredOn'] : cur?.acquiredOn;
    if (!acquiredOn) return { error: '買った日を入れてください' };
    const cost = yenOf(i['cost']) ?? cur?.cost ?? 0;
    if (cost <= 0) return { error: '取得価額を入れてください' };
    const method = (Object.hasOwn(BK_DEP_LABELS, String(i['method'])) ? i['method'] : cur?.method ?? statutoryMethod(kind, c.form === 'sole')) as BkDepMethod;
    const pctIn = i['businessPct'];
    const pct = pctIn === undefined ? cur?.businessPct ?? null : pctIn === null || pctIn === '' ? null : Number(pctIn);
    if (pct !== null && (!Number.isInteger(pct) || pct < 0 || pct > 100)) return { error: '事業に使う割合は、0 から 100 の整数（%）で入れてください' };
    const code = i['lifeCode'] === undefined ? cur?.lifeCode ?? '' : str(i['lifeCode'], 40);
    const life = USEFUL_LIVES.find((x) => x.code === code);
    const legalYears = life?.years ?? (i['legalYears'] === undefined ? cur?.legalYears ?? null : yenOf(i['legalYears']));
    const usedMonths = i['usedMonths'] === undefined ? cur?.usedMonths ?? null : (Math.min(yenOf(i['usedMonths']) ?? 0, 1200) || null);
    // ソフトウェアのような形の無い資産には、中古の簡便法を使えない（No.5404）
    if (usedMonths && kind === 'software') return { error: 'ソフトウェアには、中古の年数の計算を使えません' };
    const need = method === 'straight' || method === 'declining';
    const own = cur?.accountId ?? kind;
    const accountId = c.accounts.find((a) => a.id === i['accountId'] && a.section === 'fixed-asset')?.id ?? c.accounts.find((a) => a.id === (i['kind'] && i['kind'] !== cur?.kind ? kind : own))?.id ?? c.accounts.find((a) => a.name === BK_ASSET_KIND_LABELS[kind].split('（')[0])?.id;
    if (!accountId) return { error: '資産の科目を選んでください' };
    const openingMonth = i['openingMonth'] === undefined ? cur?.openingMonth ?? null : isMonth(i['openingMonth']) ? bkFiscalYear(i['openingMonth'], c.fiscalStartMonth).from : null;
    const openingBook = openingMonth ? (i['openingBook'] === undefined ? cur?.openingBook ?? null : yenOf(i['openingBook'])) : null;
    if (openingMonth && (openingBook === null || openingBook > cost)) return { error: '引き継いだ帳簿の価額は、取得価額より小さい額で入れてください' };
    if (openingMonth && acquiredOn.slice(0, 7) >= openingMonth) return { error: '引き継いだ年度より前に買った資産だけ、帳簿の価額を入れてください' };
    if (!openingMonth && acquiredOn < `${c.start}-01`) return { error: `帳簿を付け始めた ${monthText(c.start)}より前に買った資産は、引き継いだ帳簿の価額も入れてください` };
    const manual = i['manual'] === undefined ? cur?.manual ?? {} : Object.fromEntries(Object.entries(obj(i['manual'])).filter(([k, v]) => isMonth(k) && yenOf(v) !== null).map(([k, v]) => [k, yenOf(v)!]).slice(0, 60));
    const d = obj(i['disposal']);
    const disposal: BkAsset['disposal'] = i['disposal'] === undefined ? cur?.disposal ?? null
      : isDay(d['on']) && d['on'] >= acquiredOn ? { on: d['on'], kind: d['kind'] === 'sale' ? 'sale' : 'scrap', amount: d['kind'] === 'sale' ? yenOf(d['amount']) ?? 0 : 0, accountId: c.accounts.find((a) => a.id === d['accountId'])?.id ?? null } : null;
    const incentive = c.form === 'sole' ? null : i['incentive'] === undefined ? cur?.incentive ?? null : readIncentive(i['incentive']);
    const at = this.deps.now().toISOString();
    const asset: BkAsset = {
      id: cur?.id ?? randomUUID(), name, kind, accountId, entryId: cur ? cur.entryId : str(i['entryId'], 80) || null, bookedAccountId: cur ? cur.bookedAccountId : null, acquiredOn, serviceOn: isDay(i['serviceOn']) ? i['serviceOn'] : cur?.serviceOn ?? acquiredOn,
      cost, method, legalYears: need ? legalYears : null, lifeYears: need && legalYears ? (usedMonths ? usedLife(legalYears, usedMonths) : legalYears) : null, lifeCode: need && life ? code : '', usedMonths: need ? usedMonths : null,
      openingMonth, openingBook, manual: method === 'manual' ? manual : {}, disposal, note: i['note'] === undefined ? cur?.note ?? '' : str(i['note'], 300),
      businessPct: c.form === 'sole' && pct !== null && pct < 100 ? pct : null, incentive, createdAt: cur?.createdAt ?? at, updatedAt: at,
    };
    return { asset };
  }

  /** 選べる処理と、その年度に費用になる額（台帳には入れない）。 */
  async preview(who: Who, yearTo: unknown, input: unknown): Promise<Fail | { options: BkAssetOption[]; asset: BkAsset; problem: string }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const b = await this.build(c, yearTo);
    const i = obj(input);
    const cur = (await this.deps.store.listAssets(who.tenantId)).find((a) => a.id === i['id']);
    const r = this.readAsset(b.books, cur, i);
    if ('error' in r) return r;
    const room = b.view.specialLeft + (cur?.method === 'special' ? cur.cost : 0);
    return { asset: r.asset, options: assetOptions(r.asset, b.view.to, c.fiscalStartMonth, room, c.form === 'sole'), problem: assetProblem(r.asset) };
  }

  /** 台帳に入れる・直す。閉じた年度に使っていた資産は、手放した日と覚えだけを直せる。 */
  async saveAsset(who: Who, input: unknown): Promise<Fail | { asset: BkAsset }> {
    const first = await this.deps.open(who);
    if ('error' in first) return first;
    const c = await this.ensureAccounts(first);
    const { store } = this.deps;
    const i = obj(input);
    const all = await store.listAssets(who.tenantId);
    const cur = all.find((a) => a.id === i['id']);
    if (!cur && i['id']) return { error: '資産が見つかりません' };
    if (!cur && all.length >= BK_CLOSING_LIMITS.assetsMax) return { error: `台帳は ${BK_CLOSING_LIMITS.assetsMax} 件までです` };
    const r = this.readAsset(c, cur, i);
    if ('error' in r) return r;
    const { asset } = r;
    const problem = assetProblem(asset);
    if (problem) return { error: problem };
    const lockedTo = c.periods.filter((p) => p.status === 'locked').at(-1)?.month ?? '';
    const since = (a: BkAsset) => a.openingMonth ?? a.acquiredOn.slice(0, 7);
    if (cur && since(cur) <= lockedTo) {
      const fixed = (a: BkAsset) => JSON.stringify([a.kind, a.acquiredOn, a.serviceOn, a.cost, a.method, a.lifeYears, a.openingMonth, a.openingBook, a.accountId, a.incentive ? `${a.incentive.law}:${a.incentive.way}` : null, Object.entries(a.manual).filter(([k]) => k <= lockedTo)]);
      if (fixed(cur) !== fixed(asset) || (cur.disposal && cur.disposal.on.slice(0, 7) <= lockedTo && JSON.stringify(cur.disposal) !== JSON.stringify(asset.disposal))) return { error: '閉じた年度で償却した資産は、手放した日・名前・覚えだけを直せます' };
    } else if (since(asset) <= lockedTo) return { error: `閉じた年度（${monthText(lockedTo)}まで）より前に買った資産は、次の年度の始めの帳簿の価額で引き継いでください` };
    if (asset.disposal && asset.disposal.on.slice(0, 7) <= lockedTo && !(cur?.disposal)) return { error: '手放した日は、閉じた年度より後にしてください' };
    if (!cur && asset.entryId) {
      // 帳簿から拾った買い物は、もとの行の科目と額を引き継ぐ（1 つの行を 2 つ以上の資産に分けてもよいが、合計は超えない）
      const e = await store.getEntry(who.tenantId, asset.entryId);
      const l = e && !e.voidedAt ? e.lines.find((x) => x.side === 'debit' && x.accountId === i['bookedAccountId']) : undefined;
      if (!l) return { error: '買ったときの仕訳が見つかりません' };
      const used = all.filter((a) => a.entryId === asset.entryId && a.bookedAccountId === l.accountId).reduce((n, a) => n + a.cost, 0);
      if (used + asset.cost > costOf(l, c.settings)) return { error: `この買い物の額（${yen(costOf(l, c.settings))}）を超えています` };
      asset.bookedAccountId = l.accountId;
      // 固定資産の科目に入っていたものは、その科目のままにする
      if (c.accounts.find((a) => a.id === l.accountId)?.section === 'fixed-asset') asset.accountId = l.accountId;
    }
    if (asset.method === 'expense' && asset.cost >= 100_000) return { error: '全額をその年度の費用にできるのは、10 万円未満の資産です' };
    if (asset.method === 'lump3' && asset.cost >= 200_000) return { error: '3 年で均等にできるのは、20 万円未満の資産です' };
    await store.saveAsset(who.tenantId, asset, who.userId);
    await this.deps.record(who, 'asset', { id: asset.id, name: asset.name, before: cur ?? null });
    return { asset };
  }

  /** 台帳から外す（閉じた年度に償却した資産は外せない）。 */
  async removeAsset(who: Who, id: string): Promise<Fail | { ok: true }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const cur = (await this.deps.store.listAssets(who.tenantId)).find((a) => a.id === id);
    if (!cur) return { error: '資産が見つかりません' };
    if ((cur.openingMonth ?? cur.acquiredOn.slice(0, 7)) <= (c.periods.filter((p) => p.status === 'locked').at(-1)?.month ?? '')) return { error: '閉じた年度で償却した資産は、台帳から外せません。捨てたか売ったなら、その日を入れてください' };
    await this.deps.store.deleteAsset(who.tenantId, id);
    await this.deps.record(who, 'asset', { id, name: cur.name, removed: cur });
    return { ok: true };
  }

  /** 仕訳の言葉と、使い道から、資産の種類を AI に選ばせる。分からなければ種類だけを返す。 */
  async guess(who: Who, input: unknown): Promise<Fail | { guess: BkAssetGuess }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const i = obj(input);
    const e = str(i['entryId'], 80) ? await this.deps.store.getEntry(who.tenantId, str(i['entryId'], 80)) : null;
    const words = [e?.party, e?.memo, str(i['text'], 200)].filter(Boolean).join(' ');
    if (!words) return { error: '何を買ったかを書いてください' };
    try {
      const llm = await this.deps.llmFor(who.tenantId);
      if (!aiAvailable(llm)) return { error: 'AI につながっていません。種類を選んでください' };
      return { guess: await askAssetKind(llm, words, USEFUL_LIVES) };
    } catch (err) {
      this.deps.log.warn('資産の種類を選べませんでした', { tenantId: who.tenantId, err });
      return { error: '種類を選べませんでした。一覧から選んでください' };
    }
  }
}

/** 科目・側・消費税・印ごとの額が同じか。 */
function sameLines(a: BkEntry['lines'], b: BkEntry['lines']): boolean {
  const key = (list: BkEntry['lines']) => JSON.stringify(list.map((l) => [l.side, l.accountId, l.amount, l.tax.kind, l.tax.rate, l.taxAmount, l.ref].join('|')).sort());
  return key(a) === key(b);
}
