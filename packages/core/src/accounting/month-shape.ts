/**
 * @file いつもの月の見積もり（仕様書 第58.21.2節・第58.31.3節）。締めた月の帳簿から、これからの月の売上・売上と一緒に動く費用・固定の費用・賞与・借入の返済を出す。
 *
 * 年度の見込み（`outlook.ts`）と資金繰り表（`cash.ts`）が、同じ関数を使う。別々に計算すると、2 つの画面の数字が食い違うため。**推論に計算させない。**
 */

import { bkActsAs, bkIsBalance, bkIsDebit, bkNamed, bkShiftMonth, type BkAccount } from '@m2office/shared';
import { costShape, monthsBetween, resultByAccount, type Books } from './calc.js';

const sum = (l: number[]): number => l.reduce((n, x) => n + x, 0);
const ONE_OFF = 100_000;

/** 直近の月のふつうの額。1 か月だけ飛び抜けて大きい額は、一度だけの支払いとみなして除く。 */
export function usual(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s[Math.floor((s.length - 1) / 2)]!;
  const max = s.at(-1)!;
  return Math.round(xs.length >= 3 && max - mid >= ONE_OFF && max > mid * 2 ? mid : sum(xs) / xs.length);
}

export const isSalesAccount = (a: BkAccount): boolean => a.section === 'sales';
export const isDepreciation = (a: BkAccount): boolean => bkNamed(a, /減価償却/);
export const isBonusAccount = (a: BkAccount): boolean => bkActsAs(a, 'bonus');
export const isCostAccount = (a: BkAccount): boolean => a.section === 'cogs' || a.section === 'sga';
export const isVariableAccount = (a: BkAccount): boolean => isCostAccount(a) && a.variable;
/** 毎月かかる費用（営業外の費用と収益を含む）。減価償却と賞与は入れない。 */
export const isFixedAccount = (a: BkAccount): boolean => (isCostAccount(a) && !a.variable && !isDepreciation(a) && !isBonusAccount(a)) || a.section === 'other-expense' || a.section === 'other-income';
/** 借入金の科目（役員からの借入を含む）。 */
export const isLoanAccount = (a: BkAccount): boolean => bkNamed(a, /借入/) && a.section.endsWith('liability');

/** いつもの月の見積もり。額は、会社の記帳のしかた（税抜か税込か）のまま。 */
export interface MonthShape {
  /** 締めた月・そのうちこの年度の月・前の年度の同じ月の帳簿がある月 */
  known: string[];
  closed: string[];
  pairs: string[];
  last12: string[];
  last3: string[];
  /** 平均を取る月 */
  base: string[];
  /** 前の年度の同じ月から見積もるか（そうでなければ平均） */
  seasonal: boolean;
  /** 今年の伸び。前の年度と比べられなければ 1 */
  growth: number;
  /** 前の年度の同じ月の売上の合計（伸びのもと） */
  before: number;
  average: number;
  salesOf: (m: string) => number;
  amount: (m: string, f: (a: BkAccount) => boolean) => number;
  /** その月の売上の見積もり */
  expected: (m: string) => number;
  /** 売上に対する、一緒に動く費用の割合 */
  variableRate: number;
  /** 毎月の費用（マイナス）と営業外の収益（プラス）。科目ごと */
  fixedRows: { a: BkAccount; n: number }[];
  /** 前の年度の同じ月の賞与 */
  bonusOf: (m: string) => number;
  /** 給与に対する、会社が払う社会保険料の割合。分からなければ 0 */
  welfareRate: number;
  /** 借入の元金の、毎月の返済（科目ごと） */
  repaid: { accountId: string; amount: number }[];
  /** 同じものの、会社の合計 */
  repaidAll: number;
  /** 売上の月ごとのぶれと、固定の費用の月ごとのぶれ */
  ratio: number;
  drift: number;
  /** 幅を決めるのに比べた月の数 */
  compared: number;
}

/**
 * いつもの月を見積もる。
 *
 * @param o.start 帳簿を付け始めた月
 * @param o.closedTo 締めた最後の月
 * @param o.year 見積もる年度の月の並び
 * @returns 締めた月が無ければ `null`
 */
export function shapeMonths(books: Books, o: { start: string; closedTo: string; year: string[] }): MonthShape | null {
  const { accounts, totals } = books;
  const last = o.year.at(-1)!;
  const closed = o.year.filter((m) => m <= o.closedTo);
  const left = o.year.filter((m) => m > o.closedTo);
  const known = monthsBetween(o.start, o.closedTo < last ? o.closedTo : last);
  if (known.length === 0) return null;
  const cache = new Map<string, Map<string, number>>();
  const of = (m: string) => { const r = cache.get(m) ?? resultByAccount(books, m, m); cache.set(m, r); return r; };
  const amount = (m: string, f: (a: BkAccount) => boolean) => sum(accounts.filter(f).map((a) => of(m).get(a.id) ?? 0));
  const signed = (a: BkAccount) => (bkIsDebit(a.section) ? -1 : 1);
  const salesOf = (m: string) => amount(m, isSalesAccount);

  const last12 = known.slice(-12);
  const last3 = known.slice(-3);
  const pairs = closed.filter((m) => bkShiftMonth(m, -12) >= o.start);
  const before = sum(pairs.map((m) => salesOf(bkShiftMonth(m, -12))));
  const growth = pairs.length >= 3 && before > 0 ? sum(pairs.map(salesOf)) / before : 1;
  const base = closed.length >= 3 ? closed : last12;
  const average = sum(base.map(salesOf)) / base.length;
  const seasonal = left.length > 0 && left.every((m) => bkShiftMonth(m, -12) >= o.start);
  const expected = (m: string) => {
    if (m <= last) return seasonal ? salesOf(bkShiftMonth(m, -12)) * growth : average;
    // 次の年度の月は、この年度の締めた同じ月と同じとみる（伸びをもう一度は掛けない）
    return known.includes(bkShiftMonth(m, -12)) ? salesOf(bkShiftMonth(m, -12)) : seasonal && bkShiftMonth(m, -24) >= o.start ? salesOf(bkShiftMonth(m, -24)) * growth : average;
  };
  const salesSum = sum(base.map(salesOf));
  const fixedRows = accounts.filter(isFixedAccount).map((a) => ({ a, n: signed(a) * usual(last3.map((m) => of(m).get(a.id) ?? 0)) }));

  const compare = seasonal && pairs.length >= 3 ? pairs : last12;
  const gaps = compare.map((m) => { const e = seasonal && pairs.length >= 3 ? salesOf(bkShiftMonth(m, -12)) * growth : average; return e > 0 ? salesOf(m) / e - 1 : 0; });
  const fixedOf = (m: string) => sum(accounts.filter(isFixedAccount).map((a) => signed(a) * (of(m).get(a.id) ?? 0)));
  const costs = last12.map(fixedOf).sort((x, y) => x - y);
  const middle = costs[Math.floor((costs.length - 1) / 2)]!;
  const paidBack = (m: string, id: string) => sum(totals.filter((t) => t.month === m && t.accountId === id && t.side === 'debit').map((t) => t.amount));
  return {
    known, closed, pairs, last12, last3, base, seasonal, growth, before, average, salesOf, amount, expected, fixedRows,
    variableRate: salesSum > 0 ? sum(base.map((m) => amount(m, isVariableAccount))) / salesSum : 0,
    bonusOf: (m) => { const p = bkShiftMonth(m, -12); return p >= o.start ? amount(p, isBonusAccount) : 0; },
    welfareRate: costShape(books, last12[0]!, last12.at(-1)!).welfareRate ?? 0,
    repaid: accounts.filter(isLoanAccount).map((a) => ({ accountId: a.id, amount: usual(last3.map((m) => paidBack(m, a.id))) })).filter((x) => x.amount > 0),
    repaidAll: usual(last3.map((m) => sum(accounts.filter(isLoanAccount).map((a) => paidBack(m, a.id))))),
    ratio: Math.min(0.5, Math.sqrt(sum(gaps.map((x) => x * x)) / Math.max(1, gaps.length - 1))),
    drift: costs.map((x) => Math.abs(x - middle)).sort((x, y) => x - y)[Math.floor((costs.length - 1) / 2)]! * 1.5,
    compared: compare.length,
  };
}

/** 損益の科目か（法人税などを除く）。 */
export const isResultAccount = (a: BkAccount): boolean => !bkIsBalance(a.section) && a.section !== 'corporate-tax';
