/**
 * @file 個人事業主の「年度の見込み」の計算（仕様書 第61.22.6節、ADR-0240）。年の終わりの利益から、所得税・住民税・個人事業税・国民健康保険料と、納めた後の手元のお金を出す。**推論に計算させない。**
 *
 * - 年の終わりまでの利益と消費税は、法人の見込みと同じ部品（`outlook.ts`）が作る。ここは、その先を個人の決まりで計算する
 * - もとは決算書。**決算書の所得に、これからの月の分の差だけを足す。** だから、すべての月を締めて決算を入れた年は、確定申告の税額と 1 円まで同じになる
 * - 国民健康保険の率が分からない・業種が決まっていないときは、推測せず `null` を返す
 */

import {
  DEFAULT_INCOME_ANSWERS,
  type BkFamilyDeclared, type BkIncomeAnswers, type BkIncomeBooks, type BkIncomeLoss, type BkInsuranceNotice, type BkOwnerTotals, type BkPropertyStatement, type BkRange, type BkSoleAnswers, type BkSoleStatementView, type BkTradeId,
} from '@m2office/shared';
import { ageAtLeast } from '../hr/personal-deductions.js';
import type { IncomeTaxRules } from './law/income-tax-2026.js';
import type { Projection, Scene } from './outlook.js';
import { businessTax, insuranceBase, insuranceOf, residentTax, type ResidentTax } from './owner-taxes.js';
import { calcIncomeTax, type IncomeTaxResult } from './returns/income-tax.js';
import { blueDeductions, whiteFamilyDeduction } from './sole-statement.js';

const sum = (l: readonly number[]) => l.reduce((n, x) => n + x, 0);

/** 見込みのもと。 */
export interface OwnerInput {
  year: number;
  law: IncomeTaxRules;
  p: Projection;
  statement: BkSoleStatementView;
  /** 決算書から取った、申告書のもとになる額 */
  books: Omit<BkIncomeBooks, 'withheld' | 'workers'>;
  family: readonly BkFamilyDeclared[];
  answers: BkIncomeAnswers;
  losses: readonly BkIncomeLoss[];
  /** 帳簿にある、報酬から引かれた源泉所得税 */
  withheld: number;
  trade: BkTradeId | null;
  insuredShare: number;
  /** この年に事業をする月の数 */
  months: number;
  notice: BkInsuranceNotice | null;
  insuranceYearly: number | null;
  /** 通知書のもとになった年の、事業主の総所得金額等。分からなければ `null` */
  noticeAfter: number | null;
  /** 1 か月の生活費 */
  living: number;
  /** これから納める、前の年の分の税と保険料の合計 */
  before: number;
  /** 予定納税と消費税の中間の納税で、もう帳簿のお金から出ている額 */
  advance: number;
  /** 消費税を納める会社か */
  taxable: boolean;
}

/** 見込みの条件の組。比べる手は、この額を動かして計算し直す。 */
export interface OwnerScene {
  scene: Scene;
  /** 足す掛金（小規模企業共済・iDeCo）・社会保険料・ふるさと納税 */
  small: number;
  social: number;
  gift: number;
  /** 帳簿に入らない、手元のお金の増減 */
  cash: number;
  /** 青色申告特別控除の条件（決算書への答えを上書きする） */
  blue: Pick<BkSoleAnswers, 'etax' | 'goodBooks'> | null;
  /** 家族への給与: 今年の合計と、いま配偶者控除などの対象か */
  family: { pay: number; counted: boolean } | null;
}

/** 条件の組から計算した結果。 */
export interface OwnerOutcome {
  /** 青色申告特別控除（白色は専従者控除）の前の、事業と不動産の利益 */
  profit: number;
  /** そのうち、不動産の利益。貸していなければ `null` */
  rent: number | null;
  income: number;
  resident: number;
  business: number | null;
  consumption: number | null;
  insurance: number | null;
  /** 給与を受け取る家族の、所得税と住民税 */
  kin: number;
  cash: number | null;
  tax: IncomeTaxResult;
  residentTax: ResidentTax;
}

/** 決算書の、控除を引く前の事業の所得。事業が無ければ `null`。 */
export function businessBefore(s: BkSoleStatementView): number | null {
  if (!s.business) return null;
  return s.pages[0]?.fields.find((x) => x.no === (s.filing === 'blue' ? '㊸' : '⑲'))?.amount ?? 0;
}

/** 何も足さない条件の組。 */
export const plainOwner = (p: Projection): OwnerScene => ({ scene: p.scene, small: 0, social: 0, gift: 0, cash: 0, blue: null, family: null });

/** 事業と不動産の所得を、申告書のもとになる形にする（決算書と同じ引き方）。 */
export function booksAt(i: OwnerInput, business: number | null, property: number | null, pr: BkPropertyStatement | null, blue: OwnerScene['blue']): OwnerInput['books'] {
  const isBlue = i.statement.filing === 'blue';
  const d = isBlue ? blueDeductions(i.year, { business, property, scale: !!pr?.scale.business }, blue ?? i.statement.answers) : null;
  const white = isBlue ? 0 : business !== null ? whiteFamilyDeduction(business, i.family).amount : pr?.scale.business ? whiteFamilyDeduction(property ?? 0, i.family).amount : 0;
  const own = business === null ? 0 : business - (d ? d.business : white);
  const rent = property === null || !pr ? null : property - (d ? d.property : business === null ? white : 0);
  const declared = rent === null ? 0 : rent < 0 ? Math.min(0, rent + pr!.landInterest) : rent;
  return {
    ...i.books, income: own, family: isBlue ? i.books.family : white, blueDeduction: d ? d.business + d.property : 0,
    ...(rent === null ? {} : { property: { sales: pr!.revenue, income: declared, deduction: d?.property ?? 0, special: declared === rent ? 0 : rent, only: pr!.only } }),
  };
}

/** 給与を受け取る家族の、所得税と住民税（基礎控除だけで計算する）。 */
function kinTax(law: IncomeTaxRules, pay: number): { income: number; resident: number; after: number } {
  const answers: BkIncomeAnswers = { ...structuredClone(DEFAULT_INCOME_ANSWERS), slips: [{ kind: 'salary', payer: '', address: '', pay, tax: 0, social: 0, life: 0, earthquake: 0, housing: 0, housingOn: null }] };
  const r = calcIncomeTax({ law, answers, business: { sales: 0, income: 0, family: 0, blueDeduction: 0 }, withheld: 0 });
  return { income: r.boxes['46'] ?? 0, resident: residentTax(law, answers, r).total, after: r.after };
}

/**
 * 条件の組を計算する。
 *
 * @param d 幅（-1 は低め、0 はふつう、1 は高め）
 */
export function ownerOutcome(i: OwnerInput, s: OwnerScene, d: -1 | 0 | 1 = 0): OwnerOutcome {
  const { p, statement, law } = i;
  const shifted: Scene = { ...s.scene, pretax: s.scene.pretax + d * p.spread.pretax, cash: s.scene.cash + d * p.spread.pretax, received: s.scene.received + d * p.spread.consumption };
  const o = p.evaluate(shifted);

  // ---- 利益を、事業と不動産に分ける ----
  const pr = statement.property;
  const before = businessBefore(statement);
  // 決算書には、締めていない月の仕訳も入っている。見込みとの差だけを足す
  const more = o.pretax - (before ?? 0) - (pr?.before ?? 0);
  // 不動産の収支は毎月ほぼ同じなので、いままでの平均を残りの月に当てる
  const closed = p.closed.length;
  const rentMore = !pr ? 0 : before === null ? more : closed > 0 ? Math.round((pr.before / closed) * p.left.length) : 0;
  const property = pr ? pr.before + rentMore : null;
  const business = before === null ? null : before + more - rentMore;
  const books = booksAt(i, business, property, pr, s.blue);

  // ---- 所得税 ----
  const answers: BkIncomeAnswers = {
    ...i.answers,
    ...(s.small > 0 ? { small: [...i.answers.small, { kind: 'mutual' as const, amount: s.small }] } : {}), ...(s.social > 0 ? { social: [...i.answers.social, { label: '国民年金', amount: s.social }] } : {}),
    ...(s.gift > 0 ? { gifts: [...i.answers.gifts, { to: '', kind: 'furusato' as const, amount: s.gift, on: `${i.year}-12-01`, address: '', credit: null }] } : {}), ...(s.family?.counted ? { spouse: null } : {}),
  };
  const now = i.books.sales + (pr?.revenue ?? 0);
  const rest = Math.max(0, p.sales - now);
  const withheld = i.withheld + (now > 0 ? Math.round((i.withheld * rest) / now) : 0);
  const tax = calcIncomeTax({ law, answers, business: books, withheld, losses: i.losses, blue: statement.filing === 'blue' });
  const income = tax.boxes['46'] ?? 0;
  const resident = residentTax(law, answers, tax);
  const kin = s.family ? kinTax(law, s.family.pay) : null;

  // ---- 個人事業税・国民健康保険 ----
  const trade = businessTax({
    business: business ?? 0, property: pr?.scale.business ? property! : 0, trade: i.trade, insuredShare: i.insuredShare, losses: statement.filing === 'blue' ? sum(i.losses.filter((l) => l.year >= i.year - 3 && l.year < i.year).map((l) => l.amount)) : 0, months: i.months,
  });
  const own = insuranceBase(tax.after);
  const caring = !i.answers.birthDate || (ageAtLeast(i.answers.birthDate, i.year, 40) && !ageAtLeast(i.answers.birthDate, i.year, 65));
  const insurance = i.insuranceYearly ?? (i.notice && Object.keys(i.notice.parts).length > 0
    ? insuranceOf(i.notice, (id, x) => (id === 'care' && !caring ? x.base : i.noticeAfter === null ? own : x.base + own - insuranceBase(i.noticeAfter)) + (kin ? insuranceBase(kin.after) : 0)).total : null);

  // ---- 手元のお金 ----
  const kinSum = kin ? kin.income + kin.resident : 0;
  const unknown = trade === null || (i.taxable && o.consumption === null);
  const cash = unknown ? null : shifted.cash + s.cash + (s.family ? s.family.pay - kinSum : 0) - i.living * p.left.length - i.before + i.advance - (income - i.withheld) - (o.consumption ?? 0) - resident.total - trade - (insurance ?? 0);
  return { profit: (business ?? 0) + (property ?? 0), rent: property, income, resident: resident.total, business: trade, consumption: i.taxable ? o.consumption : 0, insurance, kin: kinSum, cash, tax, residentTax: resident };
}

/** 条件の組を、低め・ふつう・高めの 3 通りで計算する。 */
export function ownerTotals(i: OwnerInput, s: OwnerScene): { totals: BkOwnerTotals; outcome: OwnerOutcome } {
  const all = ([-1, 0, 1] as const).map((d) => ownerOutcome(i, s, d)) as [OwnerOutcome, OwnerOutcome, OwnerOutcome];
  const range = (f: (o: OwnerOutcome) => number | null): BkRange | null => { const v = all.map(f); return v.some((x) => x === null) ? null : { low: v[0]!, mid: v[1]!, high: v[2]! }; };
  return {
    outcome: all[1],
    totals: { profit: range((o) => o.profit)!, income: range((o) => o.income + o.kin)!, resident: range((o) => o.resident)!, business: range((o) => o.business), consumption: range((o) => o.consumption), insurance: range((o) => o.insurance), cash: range((o) => o.cash) },
  };
}
