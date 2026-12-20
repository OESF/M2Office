/**
 * @file 法人事業概況説明書（仕様書 第58.19.3.1節、ADR-0184）を、帳簿と会社の答えから作る。**推論に計算させない。**
 *
 * 帳簿から分かる欄（主要科目・月別の表など）は自分で埋め、ほかは会社の答えをそのまま書く。書き方は、国税庁の「法人事業概況説明書の記載要領」
 * （2024 年 3 月から後に終わる年度の版）に従う。額は千円未満を切り捨て、無くなる額は空けておく。
 */

import {
  BK_OVERVIEW_FIELDS, bkOverviewField, bkShiftMonth, bkNamed, bkActsAs,
  type BkAccount, type BkCorpOverview, type BkDetailRow, type BkDetailSheet, type BkEntry, type BkOverviewField, type BkOverviewId, type BkOverviewView, type BkReturnSheet,
} from '@m2office/shared';
import { bookLines, trialBalance } from '../calc.js';
import { consumptionFromBooks, taxableSales } from './books.js';
import { obj, str } from './common.js';
import { accountKinds, partyId, type DetailSource } from './corporate-details.js';

const sum = <T>(l: readonly T[], f: (x: T) => number): number => l.reduce((n, x) => n + f(x), 0);
/** 千円にする（千円未満は切り捨て。`-0` にしない）。 */
const thousand = (n: number): number => Math.trunc(n / 1000) + 0;
/** 銀行・信用金庫・信用組合か（記載要領の「個人借入金」は、このほかからの借入の合計）。 */
const BANK = /銀行|信用金庫|信金|信用組合|信組/;
/** M2Office が作る帳簿。 */
const LEDGERS = ['総勘定元帳', '仕訳帳', '試算表', '固定資産台帳', '現金預金出納帳'];

/** 主要科目（千円）。名前は、様式の欄に対応する。 */
export type OverviewAmounts = Record<string, number>;
/** 月別の表の 1 行。額は千円、`tax` だけ円。 */
export interface OverviewMonth { month: string; sales1: number; sales2: number; buy1: number; buy2: number; outsource: number; people: number; tax: number; any: number; staff: number }
/** 作った概況説明書。 */
export interface OverviewResult {
  view: BkOverviewView;
  /** 答えと、帳簿から分かった値を重ねたもの。「はい・いいえ」は、どれも `1` か `2` */
  values: Partial<Record<BkOverviewId, string>>;
  amounts: OverviewAmounts;
  heads: { sales1: string; sales2: string; buy1: string; buy2: string; any: string };
  months: OverviewMonth[];
  total: Omit<OverviewMonth, 'month' | 'staff'>;
  previous: Omit<OverviewMonth, 'month' | 'staff'> | null;
  /** 備え付けている帳簿の名前 */
  ledgers: string[];
}

/** 概況説明書を作る。 */
export function corporateOverview(s: DetailSource & { months: number; payrollLinked: boolean; dividendPaid: number }, sheets: BkDetailSheet[]): OverviewResult {
  const { b, entries, answers: a } = s;
  const { accounts } = b.books;
  const { from, to } = b.view;
  const { settings } = b.ledger;
  const k = accountKinds(accounts);
  const trial = new Map(trialBalance(b.ledger, b.began, to, true).rows.map((r) => [r.accountId, r]));
  const closing = (l: BkAccount[]) => sum(l, (x) => trial.get(x.id)?.closing ?? 0);
  const year = (l: BkAccount[]) => sum(l, (x) => { const r = trial.get(x.id); return r ? r.closing - r.opening : 0; });
  const pick = (f: (x: BkAccount) => boolean) => accounts.filter(f);
  const sec = (...names: BkAccount['section'][]) => pick((x) => names.includes(x.section));
  const rows = (id: string): BkDetailRow[] => sheets.find((x) => x.id === id)?.rows ?? [];

  // ---- 主要科目 ----
  const [sales, cogs, sga] = [year(sec('sales')), year(sec('cogs')), year(sec('sga'))];
  const operating = sales - cogs - sga;
  const [special, loss] = [year(sec('special-income')), year(sec('special-loss'))];
  const pretax = operating + year(sec('other-income')) - year(sec('other-expense')) + special - loss;
  const cogsOf = (re: RegExp, not = /^$/) => pick((x) => x.section === 'cogs' && bkNamed(x, re) && !bkNamed(x, not));
  const sgaOf = (re: RegExp) => pick((x) => x.section === 'sga' && bkNamed(x, re));
  const fixed = (re: RegExp) => closing(pick((x) => x.section === 'fixed-asset' && bkNamed(x, re)));
  const [assets, debts] = [closing(sec('current-asset', 'fixed-asset')), closing(sec('current-liability', 'fixed-liability'))];
  const materials = cogsOf(/仕入|材料|燃料/, /棚卸|期首|期末/);
  const outsource = pick((x) => (x.section === 'cogs' || x.section === 'sga') && bkNamed(x, /外注/));
  const lenders = rows('borrowings');
  const personal = sum(lenders.filter((x) => x.party && !BANK.test(x.party)), (x) => Number(x.cells['amount'] ?? 0));
  const side = sum(['sideRate1', 'sideRate2', 'sideRate3'] as const, (f) => Number(a.overview.values[f] ?? 0));
  const boss = partyId(s.filer.representative);
  const ofBoss = (id: string, cell = 'amount') => (boss ? sum(rows(id).filter((x) => partyId(x.party) === boss), (x) => Number(x.cells[cell] ?? 0)) : 0);
  const president = rows('officers')[0];
  const raw: Record<string, number> = {
    sales, side: side > 0 ? (sales * side) / 100 : 0, cogs, open: Math.abs(year(cogsOf(/期首/))), materials: year(materials), labor: year(k.wages), outsource: year(pick((x) => x.section === 'cogs' && bkNamed(x, /外注/))), close: Math.abs(year(cogsOf(/期末/))), cogsDep: year(cogsOf(/減価償却/)), cogsRent: year(cogsOf(/地代|家賃|賃借/)),
    gross: sales - cogs, officerPay: year(k.officerPay), salary: year(k.salaries), entertainment: year(sgaOf(/交際/)), dep: year(sgaOf(/減価償却/)), rent: year(sgaOf(/地代|家賃|賃借/)), operating, special, loss, pretax,
    assets, cash: closing(pick((x) => s.cash.has(x.id))), notesIn: closing(k.notesIn), trade: closing(k.trade), stock: closing(k.stock), loans: closing(k.loans), building: fixed(/建物/), machine: fixed(/機械/), vehicle: fixed(/車両|車輛|船舶/), land: closing(k.land),
    debts, notesOut: closing(k.notesOut), payable: closing(pick((x) => bkActsAs(x, 'payable') || (x.section === 'current-liability' && bkNamed(x, /買掛|工事未払/)))), personal, otherLoans: closing(k.borrowings) - personal, net: assets - debts,
    toBossPay: president ? sum(['employee', 'fixed', 'notified', 'performance', 'other'], (c) => Number(president.cells[c] ?? 0)) : 0, toBossLoan: ofBoss('loans'), toBossSuspense: ofBoss('suspense'), toBossRent: ofBoss('rents'), toBossInterest: ofBoss('borrowings', 'interest'), fromBossLoan: ofBoss('borrowings'), fromBossReceived: ofBoss('received'),
  };
  const amounts = Object.fromEntries(Object.entries(raw).map(([key, n]) => [key, thousand(n)])) as Record<string, number>;
  // 切り捨てで、資産の合計と、負債と純資産の計が 1 千円ずれないようにする（記載要領は一致を求めている）
  amounts['net'] = amounts['assets']! - amounts['debts']!;

  // ---- 月別の表 ----
  const top = (l: BkAccount[]) => l.map((x) => ({ x, n: year([x]) })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n).map((x) => x.x);
  const [sales1, sales2] = top(sec('sales'));
  const [buy1, buy2] = top(materials);
  const payroll = [...k.officerPay, ...k.salaries, ...k.wages];
  const [any] = top(pick((x) => x.section === 'sga' && !payroll.includes(x) && !outsource.includes(x)));
  const tables = (first: string, last: string) => {
    const amount = new Map<string, number>();
    const taxes = new Map<string, number>();
    for (const e of entries) {
      const month = e.date.slice(0, 7);
      if (month < first || month > last || e.source === 'opening') continue;
      for (const l of bookLines(e.lines, settings, accounts)) {
        const x = accounts.find((y) => y.id === l.accountId);
        if (!x) continue;
        const credit = x.section === 'sales';
        const key = `${month}|${x.id}`;
        amount.set(key, (amount.get(key) ?? 0) + ((l.side === 'credit') === credit ? l.amount : -l.amount));
      }
      // 給与の仕訳で預かった所得税（年末調整で返した分は引かれている）
      if (e.source === 'payroll') for (const l of e.lines) if (l.ref.startsWith('withheld:tax:')) taxes.set(month, (taxes.get(month) ?? 0) + (l.side === 'credit' ? l.amount : -l.amount));
    }
    const of = (month: string, l: (BkAccount | undefined)[]) => sum(l, (x) => (x ? amount.get(`${month}|${x.id}`) ?? 0 : 0));
    const list: OverviewMonth[] = [];
    for (let m = first; m <= last; m = bkShiftMonth(m, 1)) {
      const told = m >= from ? a.overview.months[m] : undefined;
      list.push({ month: m, sales1: of(m, [sales1]), sales2: of(m, [sales2]), buy1: of(m, [buy1]), buy2: of(m, [buy2]), outsource: of(m, outsource), people: of(m, payroll), tax: taxes.get(m) ?? told?.tax ?? 0, any: of(m, [any]), staff: s.staff.get(m) ?? told?.staff ?? 0 });
    }
    const KEYS = ['sales1', 'sales2', 'buy1', 'buy2', 'outsource', 'people', 'any'] as const;
    const cut = <T extends Omit<OverviewMonth, 'month' | 'staff'>>(x: T): T => ({ ...x, ...Object.fromEntries(KEYS.map((key) => [key, thousand(x[key])])) });
    const total = cut(Object.fromEntries([...KEYS, 'tax' as const].map((key) => [key, sum(list, (x) => x[key])])) as unknown as Omit<OverviewMonth, 'month' | 'staff'>);
    return { list: list.map(cut), total, taxes };
  };
  const now = tables(b.began, to);
  const before = b.books.start <= bkShiftMonth(from, -12) ? tables(bkShiftMonth(from, -12), bkShiftMonth(from, -1)) : null;

  // ---- 帳簿と設定から分かること ----
  const split = cashSales(b.entries, accounts, s.cash);
  const taxed = settings.taxpayer === 'taxable'
    ? taxableSales(consumptionFromBooks({ from, to, months: s.months, entries: b.entries, accounts, settings: b.books.settings, answers: b.view.answers, baseSales: null })) : 0;
  const priorSales = before ? sum(entries.filter((e) => e.date.slice(0, 7) >= bkShiftMonth(from, -12) && e.date.slice(0, 7) < from && e.source !== 'opening'), (e) => salesOf(e, accounts, settings)) : null;
  const autos: Partial<Record<BkOverviewId, string>> = {
    summary: draftSummary({ sales, operating, pretax, prior: priorSales, stock: raw['stock']! }),
    business: a.business, officers: String(rows('officers').filter((x) => x.cells['full'] === '1').length || ''),
    ...(payroll.length > 0 && year(payroll) > 0 ? { taxSalary: '1' } : {}), ...(feesHeld(entries, from, to) ? { taxFees: '1' } : {}), ...(s.dividendPaid > 0 ? { taxDividend: '1' } : {}), ...(s.payrollLinked ? { usePayroll: '1' } : {}),
    cashKeeper: s.filer.representative, bankKeeper: s.filer.representative, ...(s.filer.representative ? { cashRelation: '1', bankRelation: '1' } : {}),
  };
  for (const [key, v] of Object.entries(autos)) if (!v) delete autos[key as BkOverviewId];
  const values = Object.fromEntries((Object.keys(BK_OVERVIEW_FIELDS) as BkOverviewId[]).flatMap((id): [string, string][] => {
    const v = a.overview.values[id] ?? autos[id] ?? '';
    return bkOverviewField(id).kind === 'yes' ? [[id, v === '1' ? '1' : '2']] : v ? [[id, v]] : [];
  })) as Partial<Record<BkOverviewId, string>>;
  const good = values.excellent === '1' ? '〇' : '';
  const name = (x: BkAccount | undefined) => x?.name.slice(0, 8) ?? '';
  const result: OverviewResult = {
    view: { sheets: [], autos, months: now.list.map((x) => ({ month: x.month, tax: now.taxes.get(x.month) ?? null, staff: s.staff.get(x.month) ?? null })) }, values,
    amounts: { ...amounts, taxed: thousand(taxed), ...(split === null ? {} : { cashRate: split, creditRate: 100 - split }) },
    heads: { sales1: name(sales1), sales2: name(sales2), buy1: name(buy1), buy2: name(buy2), any: name(any) }, months: now.list, total: now.total, previous: before?.total ?? null,
    ledgers: [...LEDGERS.map((x) => x + good), ...(values.ledgers ?? '').split(/[、,，]/).map((x) => x.trim().slice(0, 40)).filter(Boolean)].slice(0, 14),
  };
  result.view.sheets = overviewSheets(result).slice(0, 2);
  return result;
}

/** 仕訳の、売上の額。 */
const salesOf = (e: BkEntry, accounts: BkAccount[], settings: Parameters<typeof bookLines>[1]): number => sum(bookLines(e.lines, settings, accounts), (l) => (accounts.find((x) => x.id === l.accountId)?.section === 'sales' ? (l.side === 'credit' ? l.amount : -l.amount) : 0));

/** 売上のうち、その場で現金か預金に入った割合（%）。売上が無ければ `null`。 */
function cashSales(entries: BkEntry[], accounts: BkAccount[], cash: ReadonlySet<string>): number | null {
  const isSales = new Set(accounts.filter((x) => x.section === 'sales').map((x) => x.id));
  let [all, now] = [0, 0];
  for (const e of entries) {
    const sold = sum(e.lines.filter((l) => l.side === 'credit' && isSales.has(l.accountId)), (l) => l.amount);
    if (sold === 0) continue;
    all += sold;
    now += Math.min(sold, sum(e.lines.filter((l) => l.side === 'debit' && cash.has(l.accountId)), (l) => l.amount));
  }
  return all > 0 ? Math.round((now / all) * 1000) / 10 : null;
}

/** 給与のほかに、源泉所得税を預かった仕訳があるか（個人への報酬）。 */
const feesHeld = (entries: BkEntry[], from: string, to: string): boolean => entries.some((e) => e.source !== 'payroll' && e.date.slice(0, 7) >= from && e.date.slice(0, 7) <= to && /源泉/.test(e.memo) && e.lines.some((l) => l.side === 'credit' && l.accountId === 'withheld'));

/** 営業成績の概要の下書き。帳簿の数字だけを並べ、わけは書かない（わけは会社が足す）。 */
function draftSummary(i: { sales: number; operating: number; pretax: number; prior: number | null; stock: number }): string {
  const man = (n: number) => `${Math.trunc(Math.abs(n) / 1000).toLocaleString('ja-JP')} 千円`;
  const rate = i.prior && i.prior > 0 ? Math.round(((i.sales - i.prior) / i.prior) * 1000) / 10 : null;
  return [`売上高は ${man(i.sales)}${rate === null ? '' : rate === 0 ? 'で、前の年度と同じ水準' : `で、前の年度より ${Math.abs(rate)}% ${rate > 0 ? '増えた' : '減った'}`}。`, `営業${i.operating < 0 ? '損失' : '利益'}は ${man(i.operating)}、税引前の${i.pretax < 0 ? '損失' : '利益'}は ${man(i.pretax)}。`].join('');
}

// ---- 会社の答えを受け取る ---------------------------------------------------------------------------

/** 欄の答えを、読める形だけ受け取る。 */
function overviewValue(f: BkOverviewField, v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (f.kind === 'yes') return v === true || String(v) === '1' ? '1' : '2';
  if (f.kind === 'pick') return Object.hasOwn(f.options ?? {}, String(v)) ? String(v) : '';
  if (f.kind === 'time') return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : '';
  if (f.kind === 'text' || f.kind === 'long') return str(v, f.max ?? 20);
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return '';
  if (f.kind === 'percent') return n <= 100 ? String(Math.round(n * 10) / 10) : '';
  return Number.isInteger(n) && n < (f.kind === 'yen' ? 1e12 : 10 ** (f.max ?? 6)) ? String(n) : '';
}

/** 概況説明書の答えを重ねる。 */
export function mergeOverview(cur: BkCorpOverview, patch: unknown): BkCorpOverview {
  const p = obj(patch);
  const next = structuredClone(cur);
  const values = obj(p['values']);
  for (const id of Object.keys(BK_OVERVIEW_FIELDS) as BkOverviewId[]) {
    if (!Object.hasOwn(values, id)) continue;
    const v = overviewValue(bkOverviewField(id), values[id]);
    if (v) next.values[id] = v; else delete next.values[id];
  }
  for (const [m, x] of Object.entries(obj(p['months'])).slice(0, 12)) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) continue;
    const one = (v: unknown, max: number) => { const n = Number(v); return v !== null && v !== '' && Number.isInteger(n) && n >= 0 && n <= max ? n : undefined; };
    const [tax, staff] = [one(obj(x)['tax'], 1e12), one(obj(x)['staff'], 999_999)];
    if (tax === undefined && staff === undefined) delete next.months[m]; else next.months[m] = { ...(tax === undefined ? {} : { tax }), ...(staff === undefined ? {} : { staff }) };
  }
  if (Object.hasOwn(p, 'checked')) next.checked = p['checked'] === true;
  return next;
}

/** 次の年度に引き継ぐ答え。その年度だけの欄と、確かめたことは落とす。 */
export const carryOverview = (o: BkCorpOverview): BkCorpOverview => ({ values: Object.fromEntries(Object.entries(o.values).filter(([id]) => Object.hasOwn(BK_OVERVIEW_FIELDS, id) && !bkOverviewField(id as BkOverviewId).yearly)), months: {}, checked: false });

// ---- 控え（PDF）に並べる形 -------------------------------------------------------------------------

/** 主要科目の欄の名前（様式の順）。 */
export const OVERVIEW_LABELS: Record<string, string> = {
  sales: '売上（収入）高', side: '　うち兼業の売上', cogs: '売上（収入）原価', open: '　期首棚卸高', materials: '　原材料費（仕入高）', labor: '　労務費', outsource: '　外注費', close: '　期末棚卸高', cogsDep: '　減価償却費', cogsRent: '　地代家賃（原価）', gross: '売上（収入）総利益', officerPay: '　役員報酬', salary: '　従業員給料', entertainment: '　交際費', dep: '　減価償却費（販管費）', rent: '　地代家賃（販管費）', operating: '営業損益', special: '特別利益', loss: '特別損失', pretax: '税引前当期損益',
  assets: '資産の部合計', cash: '　現金預金', notesIn: '　受取手形', trade: '　売掛金', stock: '　棚卸資産', loans: '　貸付金', building: '　建物', machine: '　機械装置', vehicle: '　車両・船舶', land: '　土地', debts: '負債の部合計', notesOut: '　支払手形', payable: '　買掛金', personal: '　個人借入金', otherLoans: '　その他借入金', net: '純資産の部合計',
  toBossPay: '代表者への報酬', toBossLoan: '代表者への貸付金', toBossSuspense: '代表者への仮払金', toBossRent: '代表者への賃借料', toBossInterest: '代表者への支払利息', fromBossLoan: '代表者からの借入金', fromBossReceived: '代表者からの仮受金', taxed: '当期の課税売上高',
};

/** 概況説明書を、申告書の欄と同じ表の形にする。 */
export function overviewSheets(o: OverviewResult): BkReturnSheet[] {
  const title = '法人事業概況説明書';
  const row = (no: string, label: string, cells: (string | number | null)[]) => ({ no, label, a: null, b: null, c: null, how: '', cells });
  const money = Object.entries(OVERVIEW_LABELS).filter(([id]) => o.amounts[id]).map(([id, label]) => row('', label, [o.amounts[id]!]));
  const shown = (id: BkOverviewId): string => { const f = bkOverviewField(id); const v = o.values[id] ?? ''; return f.kind === 'yes' ? (v === '1' ? 'はい' : 'いいえ') : f.kind === 'pick' ? f.options?.[v] ?? '' : v; };
  const told = (Object.keys(BK_OVERVIEW_FIELDS) as BkOverviewId[]).filter((id) => shown(id)).map((id) => row('', `${bkOverviewField(id).group === 'advisor' ? '税理士: ' : ''}${bkOverviewField(id).label}`, [shown(id)]));
  const h = o.heads;
  const heads = [h.sales1 || '売上', h.sales2, h.buy1 || '仕入', h.buy2, '外注費', '人件費', '源泉徴収税額', h.any, '人数'];
  // 科目の無い列は出さない。源泉徴収税額と人数は、分からない月と 0 の月を、申告のファイルと同じく空きにする
  const month = (label: string, x: Omit<OverviewMonth, 'month' | 'staff'> & { staff?: number }) => row('', label, [x.sales1, x.sales2, x.buy1, x.buy2, x.outsource, x.people, x.tax || null, x.any, x.staff || null].filter((_, k) => heads[k]));
  return [
    { id: 'O:1', title: `${title} 主要科目（千円）`, split: false, cols: ['額'], rows: money },
    { id: 'O:2', title: `${title} 月別の売上高等（千円。源泉徴収税額は円）`, split: false, cols: heads.filter(Boolean), rows: [...o.months.map((x) => month(x.month, x)), month('計', o.total), ...(o.previous ? [month('前の年度', o.previous)] : [])] },
    { id: 'O:3', title: `${title} 会社の答え`, split: false, cols: ['中身'], rows: told },
  ];
}
