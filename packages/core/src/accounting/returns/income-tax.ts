/**
 * @file 所得税の確定申告の計算（仕様書 第61.11節）。国税庁の手引きの順に、第一表の欄の値を作る。副作用を持たず、推論も使わない。
 *
 * - 欄は様式の番号のまま持つ（`1`〜`66` と、収入の `ア`〜`サ`）。画面・控え・e-Tax のデータは、どれもこの値から作る
 * - 画面から入れられない所得と控除（不動産・配当・一時・雑損・税額控除）も、`extras` で受け取れる。公式の記入例と 1 円まで合わせるため
 */

import { BK_INCOME_LIFE, BK_INCOME_QUAKE, bkMedicalTotals, bkPolicyTotals, type BkIncomeAnswers, type BkIncomeRelative, type YeaPerson, type YeaResult } from '@m2office/shared';
import { ageAtLeast, employmentIncome, familyOf, personalDeductions, type DeductionFacts, type RelativeKind } from '../../hr/personal-deductions.js';
import type { IncomeTaxRules } from '../law/income-tax-2026.js';

/** 様式の欄の値。値が無い欄は入れない。 */
export type IncomeBoxes = Record<string, number>;

/** 計算のもと。 */
export interface IncomeTaxInput {
  law: IncomeTaxRules;
  answers: BkIncomeAnswers;
  /** 事業の収入（㋐）・所得（①）・専従者給与（控除）の合計・青色申告特別控除 */
  business: { sales: number; income: number; family: number; blueDeduction: number };
  /** 報酬から引かれた源泉所得税の合計 */
  withheld: number;
  /** 画面からは入れられない欄（記入例での照らし合わせに使う） */
  extras?: IncomeBoxes;
}

/** 計算の結果。 */
export interface IncomeTaxResult {
  boxes: IncomeBoxes;
  /** 欄ごとの、計算のわけ */
  how: Record<string, string>;
  counts: YeaResult['counts'];
  /** 配偶者の合計所得（見積もり） */
  spouseIncome: number;
  /** 配偶者が、同一生計配偶者か（所得が扶養と同じ限度まで） */
  spouseSame: boolean;
  /** 勤労学生控除を受けられるか */
  student: boolean;
  /** 家族の答えと同じ並びの、親族の区分と、特定親族特別控除の額 */
  relatives: { kind: RelativeKind; amount: number }[];
  /** 給与から引いた所得金額調整控除（申告書の「区分」。1 は子ども・特別障害者など、2 は給与と年金の両方、3 は両方とも、0 は無し） */
  adjusted: 0 | 1 | 2 | 3;
  warnings: string[];
}

const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const sum = (l: readonly number[]) => l.reduce((n, x) => n + x, 0);

/** 公的年金等の所得（`other` は、年金以外の合計所得金額）。 */
export function pensionIncome(law: IncomeTaxRules, pay: number, over65: boolean, other: number): number {
  const band = law.pension[over65 ? 'over65' : 'under65'].find((b) => b.max === null || pay <= b.max)!;
  const tier = other <= law.pension.otherBands[0] ? 0 : other <= law.pension.otherBands[1] ? 1 : 2;
  return Math.max(0, Math.floor((pay * band.percent) / 100) - band.minus[tier]);
}

/** 家族の合計所得。給与と年金の年収から計算する（両方あれば、所得金額調整控除も引く）。 */
export function relativeIncome(law: IncomeTaxRules, p: Pick<BkIncomeRelative, 'pay' | 'pension' | 'other' | 'birthDate'>): number {
  const salary = employmentIncome(law.personal, p.pay ?? 0);
  const pension = pensionIncome(law, p.pension, ageAtLeast(p.birthDate, law.year, 65), salary + p.other);
  return Math.max(0, salary + pension - bothAdjustment(law, salary, pension) + p.other);
}

/** 給与と年金の両方がある人の、所得金額調整控除。 */
function bothAdjustment(law: IncomeTaxRules, salary: number, pension: number): number {
  const cap = law.bothAdjustment;
  return salary > 0 && pension > 0 ? Math.max(0, Math.min(salary, cap) + Math.min(pension, cap) - cap) : 0;
}

/** 家族の答えを、控除の計算の形にする。 */
function toPerson(law: IncomeTaxRules, p: BkIncomeRelative): YeaPerson {
  return { name: p.name, relation: p.relation, birthDate: p.birthDate, incomeEstimate: relativeIncome(law, p), disability: p.disability === 'special' && p.cohabiting ? 'special-cohabiting' : p.disability, cohabiting: p.cohabiting };
}

/** 課税される所得金額から、税額を出す（速算表）。 */
export function incomeTaxOf(law: IncomeTaxRules, taxable: number): { tax: number; percent: number; deduction: number } {
  const b = law.rates.find((x) => x.max === null || taxable <= x.max)!;
  return { tax: Math.max(0, Math.round((taxable * b.percent) / 100) - b.deduction), percent: b.percent, deduction: b.deduction };
}

/** 確定申告の計算をする。 */
export function calcIncomeTax(i: IncomeTaxInput): IncomeTaxResult {
  const { law, answers: a, business } = i;
  const r = law.personal;
  const x = i.extras ?? {};
  const boxes: IncomeBoxes = { ...x };
  const how: Record<string, string> = {};
  const put = (no: string, n: number, why = '') => { boxes[no] = n; if (why) how[no] = why; };
  const slips = (kind: 'salary' | 'pension') => a.slips.filter((s) => s.kind === kind);
  const [salary, pension] = [slips('salary'), slips('pension')];
  const [pay, received] = [sum(salary.map((s) => s.pay)), sum(pension.map((s) => s.pay))];

  // ---- 収入と所得 ----
  put('ア', business.sales, '決算書の収入');
  put('1', business.income, '決算書の所得金額');
  if (pay > 0) put('オ', pay, '源泉徴収票の支払金額の合計');
  if (received > 0) put('カ', received, '源泉徴収票の支払金額の合計');

  const [L, Q] = [bkPolicyTotals(BK_INCOME_LIFE, a.life), bkPolicyTotals(BK_INCOME_QUAKE, a.earthquake)];
  const facts: DeductionFacts = {
    self: { otherIncome: 0, disability: a.disability, widow: a.widow, workingStudent: a.student },
    spouse: a.spouse ? toPerson(law, a.spouse) : null, dependents: a.relatives.map((p) => toPerson(law, p)),
    insurance: {
      lifeNewGeneral: L.newGeneral, lifeOldGeneral: L.oldGeneral, lifeNewCare: L.care, lifeNewPension: L.newPension, lifeOldPension: L.oldPension,
      earthquake: Q.quake, oldLongTerm: Q.oldLong, social: 0, smallBusiness: 0,
    },
  };
  const family = familyOf(r, law.year, facts);
  const gross = employmentIncome(r, pay);
  const ia = r.incomeAdjustment;
  const first = pay > ia.payOver && (family.under23 || family.specialDisabled) ? Math.min(ia.max, Math.ceil((Math.min(pay, ia.payCap) - ia.payOver) * ia.rate)) : 0;
  const others = sum(['2', '3', '4', '5', '8', '9', '11'].map((k) => x[k] ?? 0));
  const annuity = pensionIncome(law, received, ageAtLeast(a.birthDate, law.year, 65), business.income + others + gross - first);
  const second = bothAdjustment(law, gross, annuity);
  if (pay > 0) put('6', Math.max(0, gross - first - second), `給与の年収 ${yen(pay)}から、給与所得控除${first + second > 0 ? `と所得金額調整控除 ${yen(first + second)}` : ''}を引いた額`);
  if (received > 0) put('7', annuity, `年金の年額 ${yen(received)}から、公的年金等控除を引いた額`);
  put('10', annuity + (x['8'] ?? 0) + (x['9'] ?? 0), '⑦から⑨までの計');
  const total = sum(['1', '2', '3', '4', '5', '6', '10', '11'].map((k) => boxes[k] ?? 0));
  put('12', total, '①から⑥までの計 ＋ ⑩ ＋ ⑪');

  // ---- 所得から差し引かれる額 ----
  const social = sum(a.social.map((l) => l.amount ?? 0)) + sum(a.slips.map((s) => s.social));
  const small = sum(a.small.map((l) => l.amount ?? 0));
  const { deductions: d, counts, warnings } = personalDeductions(r, law.year, facts, family, { selfIncome: total, social, small });
  const [slipLife, slipQuake] = [sum(a.slips.map((s) => s.life)), sum(a.slips.map((s) => s.earthquake))];
  // 年末調整で引かれた控除は、証明書を入れていなければ、源泉徴収票の控除額をそのまま使う
  const life = sum(Object.values(L)) > 0 ? d.life : slipLife;
  const earthquake = Q.quake + Q.oldLong > 0 ? d.earthquake : slipQuake;
  if (slipLife > 0 && life !== slipLife) warnings.push('生命保険料は、入れた保険料から計算しました。源泉徴収票の内訳にある保険料も、足して入れてください');
  if (slipQuake > 0 && earthquake !== slipQuake) warnings.push('地震保険料は、入れた保険料から計算しました。源泉徴収票の分も、足して入れてください');
  put('13', social, '払った額の合計');
  put('14', small, '払った額の合計');
  put('15', life, life === slipLife && slipLife > 0 ? '源泉徴収票の控除額' : '保険の種類ごとの控除額の合計（12 万円まで）');
  put('16', earthquake, earthquake === slipQuake && slipQuake > 0 ? '源泉徴収票の控除額' : '5 万円まで');
  put('17', d.widow);
  put('19', d.student + d.disability);
  put('21', d.spouse + d.spouseSpecial, d.spouseSpecial > 0 ? '配偶者特別控除' : d.spouse > 0 ? '配偶者控除' : '');
  put('23', d.dependents);
  put('24', d.specificRelative);
  put('25', d.basic, `合計所得 ${yen(total)}のときの額`);
  put('26', sum(['13', '14', '15', '16', '17', '19', '21', '23', '24', '25'].map((k) => boxes[k]!)));
  const bills = bkMedicalTotals(a.medical);
  const net = Math.max(0, bills.paid - bills.covered);
  const floor = Math.min(law.medical.floor, Math.floor(Math.max(0, total) * law.medical.rate));
  const medical = a.medical.kind === 'medical' ? Math.min(law.medical.max, Math.max(0, net - floor)) : a.medical.kind === 'self' ? Math.min(law.selfMedication.max, Math.max(0, net - law.selfMedication.floor)) : 0;
  put('28', medical, a.medical.kind === 'medical' ? `${yen(net)} − ${yen(floor)}` : a.medical.kind === 'self' ? `${yen(net)} − ${yen(law.selfMedication.floor)}（8 万 8 千円まで）` : '');
  const gifts = sum(a.gifts.map((g) => g.amount));
  const donated = Math.min(gifts, Math.floor(Math.max(0, total) * law.donation.rate));
  put('29', Math.max(0, donated - law.donation.floor), gifts > 0 ? `${yen(donated)} − ${yen(law.donation.floor)}` : '');
  put('30', boxes['26']! + (x['27'] ?? 0) + boxes['28']! + boxes['29']!, '㉖ ＋ ㉗ ＋ ㉘ ＋ ㉙');

  // ---- 税金 ----
  const taxable = Math.max(0, Math.floor((total - boxes['30']!) / 1000) * 1000);
  put('31', taxable, '⑫ − ㉚（1,000 円未満は切り捨て）');
  const t = incomeTaxOf(law, taxable);
  put('32', t.tax, `㉛ × ${t.percent}%${t.deduction > 0 ? ` − ${yen(t.deduction)}` : ''}`);
  put('42', Math.max(0, t.tax - sum(['33', '34', '35', '36', '39'].map((k) => x[k] ?? 0))), '㉜から、税額から引く控除を引いた額');
  put('44', Math.max(0, boxes['42']! - (x['43'] ?? 0)), '㊷ − ㊸');
  put('45', Math.floor((boxes['44']! * law.surtaxPerMille) / 1000), '㊹ × 2.1%');
  put('46', boxes['44']! + boxes['45']!, '㊹ ＋ ㊺');
  const withheld = i.withheld + sum(a.slips.map((s) => s.tax));
  put('49', withheld, '報酬から引かれた分と、源泉徴収票の分の合計');
  const due = boxes['46']! - (x['47'] ?? 0) - (x['48'] ?? 0) - withheld;
  put('50', due > 0 ? Math.floor(due / 100) * 100 : due, '㊻ − ㊾（プラスなら 100 円未満は切り捨て）');
  if (a.prepaid > 0) put('51', a.prepaid, '第 1 期と第 2 期の合計');
  const last = boxes['50']! - a.prepaid;
  put(last > 0 ? '52' : '53', Math.abs(last), '㊿から、予定納税の額を引いた額');

  // ---- その他 ----
  if (received > 0) put('56', total - annuity, '⑫ − ⑦');
  const spouseIncome = facts.spouse?.incomeEstimate ?? 0;
  if (d.spouseSpecial > 0) put('57', spouseIncome);
  if (business.family > 0) put('58', business.family, '決算書の額');
  if (business.blueDeduction > 0) put('59', business.blueDeduction, '決算書の額');
  if (pension.length > 0 && sum(pension.map((s) => s.tax)) > 0) put('60', sum(pension.map((s) => s.tax)));
  const relatives = family.deps.map(({ p, kind }) => ({ kind, amount: kind === 'specific-relative' ? r.specificRelative.find((x) => p.incomeEstimate > x.min && p.incomeEstimate <= x.max)?.amount ?? 0 : 0 }));
  const adjusted = ((first > 0 ? 1 : 0) + (second > 0 ? 2 : 0)) as IncomeTaxResult['adjusted'];
  return { boxes, how, counts, spouseIncome, spouseSame: family.spouseSame, student: d.student > 0, relatives, adjusted, warnings };
}
