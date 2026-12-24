/**
 * @file 人に関する所得控除の計算（年末調整と、個人事業主の確定申告で同じもの。仕様書 第30.15.1節・第61.11節）。
 *
 * 配偶者・扶養・特定親族・障害者・寡婦とひとり親・勤労学生・基礎・生命保険料・地震保険料と、給与所得控除後の金額。
 * 年齢は 12 月 31 日で判定する（年齢に達するのは誕生日の前の日）。控除額と要件は法令の表（その年の版）から引く。副作用を持たない。
 */

import type { YeaDeclaration, YeaPerson, YeaResult } from '@m2office/shared';
import type { StepFormula, YeaRules } from './law/types.js';

const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;

/** 段階の式を当てる（1 円未満は切り上げ）。 */
export function stepFormula(f: StepFormula, amount: number): number {
  if (amount <= 0) return 0;
  for (const [max, rate, add] of f) {
    if (max === null) return add;
    if (amount <= max) return Math.ceil(amount * rate + add);
  }
  return 0;
}

/** 給与所得控除後の給与等の金額（所得金額調整控除の前）。 */
export function employmentIncome(r: YeaRules, pay: number): number {
  if (pay < r.employment.zeroBelow) return 0;
  if (pay < r.employment.linearBelow) return pay - r.employment.linearMinus;
  const row = r.employmentTable.find(([min, max]) => pay >= min && pay < max);
  if (row) return row[2];
  const band = r.employment.over.find((b) => pay >= b.min && (b.max === null || pay < b.max));
  return band ? Math.floor(pay * band.rate - band.minus) : 0;
}

/** 生年月日の境目（その年の 12 月 31 日に何歳以上か。年齢に達するのは誕生日の前の日）。 */
const bornOnOrBefore = (year: number, age: number) => `${year - age + 1}-01-01`;
/** 12 月 31 日に `age` 歳以上か。 */
export const ageAtLeast = (birth: string | null, year: number, age: number) => !!birth && birth <= bornOnOrBefore(year, age);

/** 親族の区分（扶養控除・特定親族・年少）。 */
export type RelativeKind = 'under16' | 'general' | 'specific' | 'elderly' | 'elderly-cohabiting' | 'specific-relative' | 'none';

/** 親族の区分を、年齢と所得の見積もりから決める。 */
export function kindOf(r: YeaRules, year: number, p: YeaPerson): RelativeKind {
  const b = p.birthDate;
  if (p.incomeEstimate <= r.dependents.incomeMax) {
    if (!ageAtLeast(b, year, 16)) return b ? 'under16' : 'general';
    if (ageAtLeast(b, year, 70)) return p.cohabiting && /父|母|祖/.test(p.relation) ? 'elderly-cohabiting' : 'elderly';
    if (ageAtLeast(b, year, 19) && !ageAtLeast(b, year, 23)) return 'specific';
    return 'general';
  }
  const max = r.specificRelative.at(-1)?.max ?? 0;
  if (p.incomeEstimate <= max && ageAtLeast(b, year, 19) && !ageAtLeast(b, year, 23)) return 'specific-relative';
  return 'none';
}

/** 控除の計算に使う、本人と家族と保険料。 */
export type DeductionFacts = Pick<YeaDeclaration, 'self' | 'spouse' | 'dependents' | 'insurance'>;

/** 家族の区分と、所得金額調整控除・生命保険料控除の特例の判定。 */
export interface FamilyFacts {
  deps: { p: YeaPerson; kind: RelativeKind }[];
  /** 23 歳未満の扶養親族（16 歳未満を含む）がいる */
  under23: boolean;
  /** 同一生計配偶者がいる */
  spouseSame: boolean;
  /** 本人・同一生計配偶者・扶養親族のだれかが特別障害者 */
  specialDisabled: boolean;
}

/** 家族の区分を決める。 */
export function familyOf(r: YeaRules, year: number, d: DeductionFacts): FamilyFacts {
  const deps = d.dependents.map((p) => ({ p, kind: kindOf(r, year, p) }));
  const dependentsOnly = deps.filter((x) => x.kind !== 'none' && x.kind !== 'specific-relative');
  const special = (p: YeaPerson) => p.disability === 'special' || p.disability === 'special-cohabiting';
  const spouseSame = !!d.spouse && d.spouse.incomeEstimate <= r.spouse.incomeMax;
  return {
    deps, spouseSame, under23: dependentsOnly.some((x) => x.p.birthDate && !ageAtLeast(x.p.birthDate, year, 23)),
    specialDisabled: d.self.disability === 'special' || dependentsOnly.some((x) => special(x.p)) || (spouseSame && special(d.spouse!)),
  };
}

/**
 * 人に関する所得控除を計算する。
 *
 * @param o.selfIncome 本人の合計所得金額
 * @param o.social 社会保険料等の合計（会社が給与から引いた分も足したもの）
 * @returns 控除の内訳・人数・控除しなかったわけ
 */
export function personalDeductions(r: YeaRules, year: number, d: DeductionFacts, family: FamilyFacts, o: { selfIncome: number; social: number; small: number }): { deductions: YeaResult['deductions']; counts: YeaResult['counts']; warnings: string[] } {
  const { selfIncome } = o;
  const { under23 } = family;
  const warnings: string[] = [];

  // 保険料
  const L = r.life;
  const ins = d.insurance;
  const fNew = stepFormula(under23 ? L.formulaII : L.formulaI, ins.lifeNewGeneral);
  const fOld = stepFormula(L.formulaIII, ins.lifeOldGeneral);
  const general = Math.max(fNew, fOld, Math.min(fNew + fOld, under23 ? L.generalMaxSpecial : L.generalMax));
  const care = stepFormula(L.formulaI, ins.lifeNewCare);
  const pNew = stepFormula(L.formulaI, ins.lifeNewPension);
  const pOld = stepFormula(L.formulaIII, ins.lifeOldPension);
  const pension = Math.max(pNew, pOld, Math.min(pNew + pOld, L.pensionMax));
  const life = Math.min(L.totalMax, general + care + pension);
  const earthquake = Math.min(r.earthquake.max, Math.min(ins.earthquake, r.earthquake.max) + stepFormula(r.earthquake.oldLongTerm, ins.oldLongTerm));

  // 配偶者控除・配偶者特別控除（本人の合計所得金額の段ごと）
  const col = r.spouse.selfBands.findIndex((b) => selfIncome <= b);
  let spouseDeduction = 0;
  let spouseSpecial = 0;
  let spouseKind: YeaResult['counts']['spouse'] = 'none';
  if (d.spouse && col >= 0) {
    const s = d.spouse;
    if (s.incomeEstimate <= r.spouse.incomeMax) {
      const elderly = ageAtLeast(s.birthDate, year, 70);
      spouseDeduction = (elderly ? r.spouse.elderly : r.spouse.general)[col] ?? 0;
      spouseKind = elderly ? 'elderly' : 'general';
    } else {
      const band = r.spouse.special.find((b) => s.incomeEstimate > b.min && s.incomeEstimate <= b.max);
      spouseSpecial = band?.amounts[col] ?? 0;
      if (spouseSpecial) spouseKind = 'special';
    }
  } else if (d.spouse) {
    warnings.push('本人の合計所得金額が 1,000 万円を超えるため、配偶者控除・配偶者特別控除は受けられません');
  }

  // 扶養控除・特定親族特別控除・障害者控除
  const counts: YeaResult['counts'] = { spouse: spouseKind, specific: 0, elderly: 0, elderlyCohabiting: 0, general: 0, under16: 0, disabilityGeneral: 0, disabilitySpecial: 0, disabilitySpecialCohabiting: 0, specificRelative: 0 };
  let dependents = 0;
  let specificRelative = 0;
  let disability = 0;
  const addDisability = (p: YeaPerson) => {
    if (p.disability === 'general') { disability += r.disability.general; counts.disabilityGeneral++; }
    if (p.disability === 'special') { disability += r.disability.special; counts.disabilitySpecial++; }
    if (p.disability === 'special-cohabiting') { disability += r.disability.specialCohabiting; counts.disabilitySpecial++; counts.disabilitySpecialCohabiting++; }
  };
  for (const { p, kind } of family.deps) {
    if (kind === 'none') continue;
    if (kind === 'specific-relative') {
      specificRelative += r.specificRelative.find((b) => p.incomeEstimate > b.min && p.incomeEstimate <= b.max)?.amount ?? 0;
      counts.specificRelative++;
      continue;
    }
    if (kind === 'under16') counts.under16++;
    if (kind === 'general') { dependents += r.dependents.general; counts.general++; }
    if (kind === 'specific') { dependents += r.dependents.specific; counts.specific++; }
    if (kind === 'elderly') { dependents += r.dependents.elderly; counts.elderly++; }
    if (kind === 'elderly-cohabiting') { dependents += r.dependents.elderlyCohabiting; counts.elderly++; counts.elderlyCohabiting++; }
    addDisability(p);
  }
  if (family.spouseSame) addDisability(d.spouse!);

  // 本人の障害者・寡婦・ひとり親・勤労学生
  if (d.self.disability === 'general') disability += r.disability.general;
  if (d.self.disability === 'special') disability += r.disability.special;
  let widow = 0;
  if (d.self.widow !== 'none') {
    if (selfIncome <= r.singleParentIncomeMax) widow = d.self.widow === 'widow' ? r.widow : r.singleParent;
    else warnings.push('寡婦・ひとり親は合計所得金額 500 万円以下が要件のため、控除しません');
  }
  let student = 0;
  if (d.self.workingStudent) {
    if (selfIncome <= r.workingStudentIncomeMax) student = r.workingStudent;
    else warnings.push(`勤労学生は合計所得金額 ${yen(r.workingStudentIncomeMax)} 以下が要件のため、控除しません`);
  }

  const basic = r.basic.find((b) => b.max === null || selfIncome <= b.max)?.amount ?? 0;
  const deductions = { social: o.social, smallBusiness: o.small, life, earthquake, spouse: spouseDeduction, spouseSpecial, dependents, specificRelative, basic, disability, widow, student };
  return { deductions, counts, warnings };
}
