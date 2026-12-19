/**
 * @file 法人の税額の見込みと、損金にならない額（仕様書 第58.18.3節・第58.18.4節）。**推論に計算させない。**
 *
 * 申告書の額ではなく、決算で計上するための見込みである。率は法令の表（`law/corporate-tax.ts`）から年度の始まりの日で引き、無い年度では出さない。
 * 端数の切り捨て（課税標準は千円未満、税額は百円未満）は、申告書の記載の決まりに合わせる。
 */

import type { BkClosingAnswers, BkTaxEstimate, BkTaxLine } from '@m2office/shared';
import { CORPORATE_TAX_RATES, perCapitaLevy, type CorporateTaxRates } from './law/corporate-tax.js';

const down = (n: number, unit: number): number => Math.floor(Math.max(0, n) / unit) * unit;
/** 額 × 率（%）。率は小数 3 位まで。 */
const pct = (n: number, rate: number): number => Math.floor((n * Math.round(rate * 1000)) / 100_000);

/** 年度の始まりの日の率。表が無ければ `null`。 */
export const corporateRates = (startDay: string): CorporateTaxRates | null => CORPORATE_TAX_RATES.find((r) => r.from <= startDay && startDay <= r.until) ?? null;

/**
 * 役員の報酬のうち、損金にならない額の候補（No.5211）。
 *
 * 年度の初めの 3 か月までの改定は、その前と後がそれぞれ同じ額ならよい。それより後に変わっていれば、後の期間のいちばん低い月を超える額を候補にする。
 */
export function officerExcess(months: { month: string; amount: number }[]): number {
  const list = months.map((m) => m.amount);
  // 改定のあった月を、初めの 4 か月の支給の中から 1 つまで認める（3 か月を過ぎた日の前の改定は、4 か月目の支給から変わる）
  const splits = [0, 1, 2, 3].filter((n) => n < list.length);
  const over = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((n, x) => n + x - Math.min(...xs), 0));
  return Math.min(...(splits.length > 0 ? splits : [0]).map((n) => over(list.slice(0, n)) + over(list.slice(n))));
}

/** 交際費のうち、損金にならない額（No.5265。資本金 1 億円以下の定額の上限）。 */
export function entertainmentOver(total: number, smallDining: number, startDay: string, months: number): { limit: number; over: number } | null {
  const r = corporateRates(startDay);
  if (!r) return null;
  const limit = Math.floor((r.entertainmentLimit * months) / 12);
  return { limit, over: Math.max(0, total - Math.min(total, smallDining) - limit) };
}

/** 税額の見込みの材料。 */
export interface EstimateInput {
  /** 年度の始まりの日と、年度の月数 */
  startDay: string;
  months: number;
  pretax: number;
  officerExcess: number;
  entertainmentOver: number;
  answers: Pick<BkClosingAnswers, 'fines' | 'businessTaxPaid' | 'carriedLoss' | 'capital' | 'employees' | 'local'>;
}

/** 法人税・地方法人税・防衛特別法人税・事業税・特別法人事業税・住民税の見込みを出す。 */
export function estimateTax(i: EstimateInput): BkTaxEstimate {
  const { answers: a } = i;
  const adjustments = [
    { label: '役員の報酬のうち損金にならない額', amount: i.officerExcess }, { label: '交際費の上限を超えた額', amount: i.entertainmentOver }, { label: '罰金・延滞税など', amount: a.fines },
    { label: 'この年度に納めた事業税', amount: -a.businessTaxPaid },
  ].filter((x) => x.amount !== 0);
  const before = i.pretax + adjustments.reduce((n, x) => n + x.amount, 0);
  const used = Math.min(a.carriedLoss, Math.max(0, before));
  if (used > 0) adjustments.push({ label: '繰り越した欠損金', amount: -used });
  const income = down(before - used, 1000);
  const base = { pretax: i.pretax, adjustments, income, lines: [] as BkTaxLine[], total: 0, notes: [] as string[] };
  const stop = (text: string): BkTaxEstimate => ({ ...base, stop: text });
  const r = corporateRates(i.startDay);
  if (!r) return stop(`${i.startDay.slice(0, 4)} 年 ${Number(i.startDay.slice(5, 7))} 月に始まる年度の税率の表が、まだ M2Office にありません。更新を待ってください`);
  if (a.capital === null || a.employees === null) return stop('資本金等の額と、従業員の数を入れてください');
  if (a.capital > 100_000_000) return stop('資本金が 1 億円を超える会社は、計算のしかたが違うため、見込みを出せません');
  if ((income * 12) / i.months > 1_000_000_000) return stop('所得が年 10 億円を超える会社は、計算のしかたが違うため、見込みを出せません');

  const part = (yen: number) => Math.floor((yen * i.months) / 12);
  const lines: BkTaxLine[] = [];
  const add = (label: string, b: number, rate: number, amount: number) => { if (amount > 0 || label === '均等割') lines.push({ label, base: b, rate: rate ? `${rate}%` : '', amount }); return amount; };

  const low = Math.min(income, down(part(r.lowLimit), 1000));
  const corporate = pct(low, r.low) + pct(income - low, r.high);
  add(`法人税（年 ${r.lowLimit / 10_000} 万円まで）`, low, r.low, pct(low, r.low));
  add('法人税（それを超えた分）', income - low, r.high, pct(income - low, r.high));
  const corporateDue = down(corporate, 100);
  const taxBase = down(corporate, 1000);
  const local = add('地方法人税', taxBase, r.local, down(pct(taxBase, r.local), 100));
  const defenseBase = r.defense ? down(corporate - part(r.defense.deduction), 1000) : 0;
  const defense = r.defense ? add('防衛特別法人税', defenseBase, r.defense.rate, down(pct(defenseBase, r.defense.rate), 100)) : 0;

  const [first, second] = [down(part(4_000_000), 1000), down(part(8_000_000), 1000)];
  const tiers = [Math.min(income, first), Math.max(0, Math.min(income, second) - first), Math.max(0, income - second)] as const;
  const names = ['年 400 万円まで', '年 400 万円を超え 800 万円まで', '年 800 万円を超えた分'];
  const business = (rates: readonly number[]) => tiers.map((t, n) => down(pct(t, rates[n]!), 100));
  const standard = business(r.business);
  const actual = business(a.local.business ?? r.business);
  tiers.forEach((t, n) => add(`事業税（${names[n]}）`, t, (a.local.business ?? r.business)[n]!, actual[n]!));
  const standardTotal = standard.reduce((n, x) => n + x, 0);
  const special = add('特別法人事業税', standardTotal, r.specialBusiness, down(pct(standardTotal, r.specialBusiness), 100));

  const both = r.inhabitants.prefecture + r.inhabitants.city;
  const inhabitants = a.local.inhabitants === null
    ? add('法人税割（都道府県）', taxBase, r.inhabitants.prefecture, down(pct(taxBase, r.inhabitants.prefecture), 100)) + add('法人税割（市区町村）', taxBase, r.inhabitants.city, down(pct(taxBase, r.inhabitants.city), 100))
    : add('法人税割', taxBase, a.local.inhabitants, down(pct(taxBase, a.local.inhabitants), 100));
  const levy = a.local.perCapita ?? perCapitaLevy(a.capital, a.employees)!;
  const perCapita = add('均等割', 0, 0, down(part(levy), 100));

  const total = corporateDue + local + defense + actual.reduce((n, x) => n + x, 0) + special + inhabitants + perCapita;
  const notes = [
    '寄附金の限度・税額控除・特別償却・留保金課税・受取配当は、入っていません',
    ...(a.local.business === null || a.local.inhabitants === null || a.local.perCapita === null ? [`地方税は標準の率（法人税割は合わせて ${both}%）と均等割です。会社の所在地の率が違えば、直してください`] : []),
    '繰り越した欠損金を使えるのは、赤字の年度に青色申告をして、その後も毎年申告を出している会社だけです',
    ...(before < 0 ? [`所得は ${Math.abs(before).toLocaleString('ja-JP')} 円の赤字です。青色申告なら、次の年度から 10 年、欠損金として繰り越せます`] : []),
  ];
  return { ...base, lines, total, stop: '', notes };
}
