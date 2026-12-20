/**
 * @file 賃上げの税額控除の計算（仕様書 第58.21.3節・第58.21.6節、ADR-0185）。租税特別措置法 42 条の 12 の 5 の 2 項（中小企業者等）と 3 項（繰り越し）。**推論に計算させない。**
 *
 * 見込み・決算の税額・申告書（別表六(二十四)）が、この 1 つの計算を使う。端数は切り捨て、増えた割合は小数 3 位まで（様式の決まり）。
 * 教育訓練費の上乗せ（2026-03-31 までに始まる年度だけ）と、前の年度が 6 か月に満たない会社の計算は、入れていない。
 */

import { bkActsAs, bkNamed, type BkAccount, type BkCorpWages, type BkWageCredit, type BkWageYear } from '@m2office/shared';
import { WAGE_CREDIT } from './law/measures.js';

/** 控除の材料。 */
export interface WageInput {
  /** 年度の始まりと終わりの日・月の数 */
  from: string;
  to: string;
  months: number;
  /** 設立した年度か（この控除を使えない） */
  founded: boolean;
  use: boolean;
  now: WageParts;
  before: WageParts & { months: number };
  certified: boolean;
  carried: BkCorpWages['carried'];
}

/** 1 年度分の給与。`total` は、役員と役員の家族の分を除いた額。 */
export interface WageParts { total: number; filled: number; kept: number }

/** 帳簿から分かる、従業員の給料と賞与（会社の合計）。`beforeMonths` は前の年度の月の数で、前の年度の帳簿がそろっていなければ 0。 */
export interface WageBooks { now: number; before: number; beforeMonths: number }

/** 会社の答えと帳簿の額から、1 年度分の給与を決める。 */
const wageParts = (y: BkWageYear, books: number): WageParts => ({ total: Math.max(0, (y.total ?? books) - y.relatives), filled: y.filled, kept: Math.min(y.kept, y.filled) });

/** 答えと帳簿から、控除の材料を作る。 */
export const wageInput = (a: BkCorpWages, books: WageBooks, y: Pick<WageInput, 'from' | 'to' | 'months' | 'founded'>): WageInput => ({
  ...y, use: a.use, now: wageParts(a.now, books.now), before: { ...wageParts(a.before, books.before), months: a.beforeMonths ?? (books.beforeMonths || 12) }, certified: a.certified, carried: a.carried,
});

/** 従業員の給料・賞与と、売上原価の賃金の科目（役員の報酬と退職金を除く）。 */
export const isWage = (a: BkAccount): boolean => (a.section === 'sga' && (bkActsAs(a, 'salary') || bkActsAs(a, 'bonus') || bkNamed(a, /給料|給与|賞与|雑給|手当/)) && !bkNamed(a, /役員|退職/))
  || (a.section === 'cogs' && bkNamed(a, /賃金|労務費|給料|給与|賞与|雑給/) && !bkNamed(a, /退職|福利/));

/** 年度の始まりの、`n` 年前。 */
const yearsBefore = (day: string, n: number): string => `${Number(day.slice(0, 4)) - n}${day.slice(4)}`;

/** まだ使える、前の年度までの引き切れなかった額（古い順）。 */
export const usableWages = (carried: BkCorpWages['carried'], from: string): BkCorpWages['carried'] =>
  carried.filter((x) => x.amount > 0 && x.from < from && x.from >= yearsBefore(from, WAGE_CREDIT.carryYears)).sort((a, b) => a.from.localeCompare(b.from));

/** 前の年度の額を、この年度の月の数にそろえる。 */
const scaled = (n: number, i: WageInput): number => (i.before.months === i.months ? n : Math.floor((n * i.months) / i.before.months));

/** 控除の対象かを見る。空なら計算できる。 */
export function wageStop(i: WageInput): string {
  if (i.from < WAGE_CREDIT.from || i.from > WAGE_CREDIT.until) return 'この年度の賃上げの控除の決まりが、まだ M2Office にありません';
  if (i.founded) return '設立した年度は使えません';
  if (i.before.total - i.before.filled + i.before.kept <= 0) return '前の年度に従業員の給与が無いため、使えません';
  if (i.before.months < 6 || i.before.months > 12) return '前の年度が 6 か月に満たない会社の計算には、まだ対応していません';
  return '';
}

/**
 * 控除の額を計算する。
 *
 * @param corporate 控除の前の法人税額（別表一の 2）
 */
export function wageCredit(i: WageInput, corporate: number): BkWageCredit {
  const stop = wageStop(i);
  const cap = Math.floor((corporate * WAGE_CREDIT.cap) / 100);
  const pay = i.now.total - i.now.filled + i.now.kept;
  const base = stop ? 0 : scaled(i.before.total - i.before.filled + i.before.kept, i);
  const up = Math.max(0, pay - base);
  const ratio = base > 0 ? Math.floor((up * 1000) / base) / 1000 : 0;
  const rate = stop || !i.use || ratio * 100 < WAGE_CREDIT.low.at ? 0 : WAGE_CREDIT.low.rate + (ratio * 100 >= WAGE_CREDIT.high.at ? WAGE_CREDIT.high.rate : 0) + (i.certified ? WAGE_CREDIT.certified : 0);
  // 増えた額は、雇用を守る助成金を引いたほうの増えた額を超えられない（調整雇用者給与等支給増加額）
  const strict = stop ? 0 : Math.max(0, i.now.total - i.now.filled - scaled(i.before.total - i.before.filled, i));
  const limit = Math.floor((Math.min(up, strict) * rate) / 100);
  const used = Math.min(limit, cap);
  // 繰り越した分を使えるのは、給与が前の年度より増えた年度だけ
  const rows = usableWages(i.carried, i.from);
  let left = !stop && up > 0 ? cap - used : 0;
  const carriedUsed = Math.min(left, rows.reduce((n, x) => n + x.amount, 0));
  const last = yearsBefore(i.from, WAGE_CREDIT.carryYears - 1);
  const next = rows.flatMap((x) => { const take = Math.min(left, x.amount); left -= take; return x.from >= last && x.amount > take ? [{ from: x.from, to: x.to, amount: x.amount - take }] : []; });
  if (limit > used) next.push({ from: i.from, to: i.to, amount: limit - used });
  return { pay, base, up, ratio, rate, limit, cap, used, carriedUsed, total: used + carriedUsed, next, stop };
}

/** 次の率に届くまでの、給与の額。もう届いていれば `null`。 */
export function wageGap(i: WageInput): { at: number; more: number } | null {
  if (wageStop(i)) return null;
  const pay = i.now.total - i.now.filled + i.now.kept;
  const base = scaled(i.before.total - i.before.filled + i.before.kept, i);
  for (const { at } of [WAGE_CREDIT.low, WAGE_CREDIT.high]) {
    const need = Math.ceil((base * (1000 + at * 10)) / 1000);
    if (pay < need) return { at, more: need - pay };
  }
  return null;
}
