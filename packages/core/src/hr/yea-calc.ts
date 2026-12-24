/**
 * @file 年末調整の計算（仕様書 第30.15.1節）。決まったプログラムで年税額と過不足を出し、計算の順に根拠を残す（H-1・H-4）。
 *
 * 手順は国税庁「令和8年分 年末調整のしかた」による: 給与所得控除後の給与等の金額 → 所得金額調整控除 → 所得控除 →
 * 課税給与所得金額（1,000 円未満切り捨て）→ 算出所得税額（速算表）→ 住宅借入金等特別控除 → 年調年税額（× 102.1%。100 円未満切り捨て）→ 過不足。
 * 人に関する控除（配偶者・扶養・保険料・基礎など）は、個人事業主の確定申告と同じ `personal-deductions.ts` で計算する。副作用を持たない。
 */

import type { HrEmployee, YeaDeclaration, YeaResult } from '@m2office/shared';
import type { Law } from './law/lookup.js';
import { employmentIncome, familyOf, kindOf, personalDeductions } from './personal-deductions.js';

/** 1 人分の年末調整の入力。 */
export interface YeaInput {
  law: Law;
  year: number;
  employee: HrEmployee;
  declaration: YeaDeclaration;
  /** この会社が支払った課税の給与と賞与の額。 */
  payHere: number;
  /** この会社が給与から差し引いた社会保険料等。 */
  socialHere: number;
  /** この会社が源泉徴収した所得税。 */
  withheldHere: number;
}

const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;

/**
 * 1 人分の年末調整を計算する。
 *
 * @returns 結果と注意。その年の表が無い・対象外の額なら理由
 */
export function calcYea(input: YeaInput): { result: YeaResult; warnings: string[] } | { error: string } {
  const r = input.law.yeaRules(input.year);
  if (!r) return { error: `${input.year} 年分の年末調整の表が未登録です` };
  const d = input.declaration;
  const year = input.year;
  const warnings: string[] = [];
  const basis: [string, string][] = [];
  const prev = d.previousJob ?? { pay: 0, social: 0, tax: 0 };
  const pay = input.payHere + prev.pay;
  if (pay > r.payLimit) return { error: `給与が ${yen(r.payLimit)} を超えるため、年末調整の対象外です` };
  basis.push(['支払金額', `${yen(pay)}${prev.pay ? `（前の勤め先 ${yen(prev.pay)} を含む）` : ''}`]);

  const family = familyOf(r, year, d);
  const { under23, specialDisabled } = family;

  // 給与所得控除後の給与等の金額と所得金額調整控除
  const employment = employmentIncome(r, pay);
  const ia = r.incomeAdjustment;
  const incomeAdjustment = pay > ia.payOver && (under23 || specialDisabled) ? Math.min(ia.max, Math.ceil((Math.min(pay, ia.payCap) - ia.payOver) * ia.rate)) : 0;
  const afterDeduction = Math.max(0, employment - incomeAdjustment);
  basis.push(['給与所得控除後の給与等の金額', `${yen(employment)}${incomeAdjustment ? `・所得金額調整控除 ${yen(incomeAdjustment)} を引いて ${yen(afterDeduction)}` : ''}`]);
  const selfIncome = afterDeduction + d.self.otherIncome;

  const { deductions, counts, warnings: refused } = personalDeductions(r, year, d, family, { selfIncome, social: input.socialHere + prev.social + d.insurance.social, small: d.insurance.smallBusiness });
  warnings.push(...refused);
  const deductionTotal = Object.values(deductions).reduce((a, b) => a + b, 0);
  basis.push(['所得控除の合計', `${yen(deductionTotal)}（社会保険料等 ${yen(deductions.social + deductions.smallBusiness)}・生命保険料 ${yen(deductions.life)}・地震保険料 ${yen(deductions.earthquake)}・配偶者 ${yen(deductions.spouse + deductions.spouseSpecial)}・扶養 ${yen(deductions.dependents)}・特定親族 ${yen(deductions.specificRelative)}・障害者等 ${yen(deductions.disability + deductions.widow + deductions.student)}・基礎 ${yen(deductions.basic)}）`]);

  // 課税給与所得金額と税額
  const taxable = Math.max(0, Math.floor((afterDeduction - deductionTotal) / 1000) * 1000);
  if (taxable > r.taxableLimit) return { error: `課税給与所得金額が ${yen(r.taxableLimit)} を超えるため、年末調整の対象外です` };
  const band = r.rates.find((b) => taxable <= b.max) ?? r.rates.at(-1)!;
  const calculatedTax = Math.max(0, Math.round(taxable * band.rate - band.deduction));
  const housingCredit = Math.min(d.housingCredit, calculatedTax);
  const annualTax = Math.floor(((calculatedTax - housingCredit) * r.surtax) / 100) * 100;
  const withheld = input.withheldHere + prev.tax;
  basis.push(['課税給与所得金額', `${yen(taxable)}（1,000 円未満切り捨て）`]);
  basis.push(['算出所得税額', `${yen(calculatedTax)}（${yen(taxable)} × ${Math.round(band.rate * 100)}% − ${yen(band.deduction)}）`]);
  if (d.housingCredit) basis.push(['住宅借入金等特別控除', `${yen(housingCredit)}${housingCredit < d.housingCredit ? `（控除しきれない ${yen(d.housingCredit - housingCredit)} は源泉徴収票の控除可能額）` : ''}`]);
  basis.push(['年調年税額', `${yen(annualTax)}（× ${r.surtax}。100 円未満切り捨て）`]);
  basis.push(['源泉徴収した額', `${yen(withheld)}${prev.tax ? `（前の勤め先 ${yen(prev.tax)} を含む）` : ''}`]);
  const difference = withheld - annualTax;
  basis.push(['過不足', difference >= 0 ? `還付 ${yen(difference)}` : `不足 ${yen(-difference)}`]);
  basis.push(['表', r.version]);

  return {
    result: {
      year, pay, payHere: input.payHere, payPrevious: prev.pay, afterDeduction, incomeAdjustment, deductions, deductionTotal, taxable, calculatedTax,
      housingCredit, annualTax, withheld, difference, counts, basis,
    },
    warnings,
  };
}

/**
 * 申告の不備（決まったプログラムで示す）。止めはしない。
 *
 * @param payHere その年にこの会社が払った給与（年の途中なら、ここまでの額）
 */
export function declarationProblems(law: Law, year: number, employee: HrEmployee, d: YeaDeclaration, payHere: number): string[] {
  const r = law.yeaRules(year);
  if (!r) return [`${year} 年分の年末調整の表が未登録です`];
  const out: string[] = [];
  const selfIncome = employmentIncome(r, payHere + (d.previousJob?.pay ?? 0)) + d.self.otherIncome;
  const spMax = r.spouse.special.at(-1)?.max ?? 0;
  if (d.spouse && d.spouse.incomeEstimate > spMax) out.push(`配偶者の所得の見積もりが ${yen(spMax)} を超えるため、配偶者控除・配偶者特別控除は受けられません`);
  if (d.spouse && selfIncome > (r.spouse.selfBands.at(-1) ?? 0)) out.push('本人の合計所得金額の見積もりが 1,000 万円を超えるため、配偶者控除・配偶者特別控除は受けられません');
  for (const p of d.dependents) {
    if (!p.birthDate) out.push(`${p.name}さんの生年月日が無いため、年齢で決まる控除を判定できません`);
    else if (kindOf(r, year, p) === 'none') out.push(`${p.name}さんの所得の見積もりが ${yen(r.dependents.incomeMax)} を超えるため、扶養控除の対象になりません`);
  }
  if (employee.hiredOn && employee.hiredOn > `${year}-01-01` && employee.hiredOn <= `${year}-12-31` && !d.previousJob) {
    out.push('今年の途中で入社しています。前の勤め先から給与をもらっていれば、その源泉徴収票の額を入れてください');
  }
  if (d.self.widow !== 'none' && selfIncome > r.singleParentIncomeMax) out.push('寡婦・ひとり親は合計所得金額 500 万円以下が要件です');
  if (d.self.workingStudent && selfIncome > r.workingStudentIncomeMax) out.push(`勤労学生は合計所得金額 ${yen(r.workingStudentIncomeMax)} 以下が要件です`);
  return out;
}
