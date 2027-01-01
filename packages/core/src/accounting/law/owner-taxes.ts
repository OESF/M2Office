/**
 * @file 法令の表: 個人事業主の、所得税のほかにかかるもの（仕様書 第61.22.6節・第61.22.9節、ADR-0240）。住民税・個人事業税・国民年金・国民健康保険の上限・小規模企業共済・iDeCo・ふるさと納税。
 *
 * 2027-01-01 に公式の文（地方税法の e-Gov の原文、国税庁・日本年金機構・厚生労働省・中小機構・iDeCo の公式の案内）で確かめた。
 * 「年度の見込み」だけに使う。申告書と通知書の額は、市区町村と都道府県が決める。
 */

import { YEA_R8 } from '../../hr/law/yea-2026.js';
import type { LawMeta, YeaRules } from '../../hr/law/types.js';
import { INCOME_TAX_R8, INCOME_TAX_TABLES, type IncomeTaxRules } from './income-tax-2026.js';

const LOCAL_TAX = 'https://laws.e-gov.go.jp/law/325AC0000000226';

/**
 * 見込みに使う、その年分の所得税の決まり。
 *
 * 申告書に使う表（{@link INCOME_TAX_TABLES}）がある年は、それをそのまま使う。令和 9 年分は、手引きが出る前でも、もう決まっている違いだけを直して使う
 * （基礎控除は令和 8 年分と同じ〈No.1199〉・ひとり親控除は 38 万円・復興特別所得税と防衛特別所得税を合わせて 2.1%）。その先の年は `null`。
 */
export function outlookTaxRules(year: number): IncomeTaxRules | null {
  const own = INCOME_TAX_TABLES.find((r) => r.year === year);
  if (own || year !== 2027) return own ?? null;
  return { ...INCOME_TAX_R8, year, version: '所得税の見込み 令和9年分', checkedOn: '2027-01-01', personal: { ...YEA_R8, year, singleParent: 380_000 }, dueOn: '2028-03-15', opensOn: '2028-02-16', transferOn: '' };
}

/** 住民税の決まり。 */
export interface ResidentTaxRules extends LawMeta {
  /** 人に関する控除（年末調整の表と同じ形。給与所得の表は使わない） */
  personal: YeaRules;
  /** 所得割の率（%）。市区町村と都道府県。指定都市は 8 と 2 に変わるが、合計は同じ */
  rate: { city: number; prefecture: number };
  /** 均等割と森林環境税の合計。上乗せのある所もある */
  flat: number;
  /** 調整控除: 所得税との控除の差と、課税される所得の境目。ひとり親の母は 5 万円だが、父母のどちらかは聞かないので、少ない方（父の 1 万円）にする */
  gap: {
    line: number; least: number; incomeMax: number; basic: number; disability: number; special: number; specialCohabiting: number; widow: number; singleParent: number; student: number;
    spouse: [number, number, number]; spouseElderly: [number, number, number]; general: number; specific: number; elderly: number; elderlyCohabiting: number;
  };
  /** 寄附: 所得のうち対象になる割合（%）・自己負担・ふるさと納税の特例分の上限（所得割の %） と、2027 年からの寄附の上限の額 */
  donation: { incomePercent: number; floor: number; specialPercent: number; specialMax: number; specialMaxFrom: number };
  /** 住宅ローン控除の、所得税から引ききれない分: 課税される所得の % と上限。`high` は 2014〜2021 年に、消費税 8% か 10% の家に住み始めた人 */
  housing: { percent: number; max: number; high: { percent: number; max: number } };
  /** 所得割がかからない所得: 人数 × each ＋ base（家族がいれば ＋ family） */
  free: { each: number; base: number; family: number };
  /** 均等割もかからない所得（1 級地の額）と、障害者・寡婦・ひとり親にかからない合計所得 */
  freeFlat: { each: number; base: number; family: number };
  freePerson: number;
}

const T: [number, number, number] = [330_000, 220_000, 110_000];

/** 令和 9 年度（令和 8 年の所得）からの住民税。 */
export const RESIDENT_TAX: ResidentTaxRules = {
  version: '住民税 令和9年度', source: LOCAL_TAX, checkedOn: '2027-01-01', review: { status: 'verified', on: '2027-01-01', how: '地方税法 24 条の 5・35 条・38 条・314 条の 2〜7・附則 3 条の 3・5 条の 4〜6 の原文' },
  personal: {
    ...YEA_R8,
    version: '住民税の控除 令和9年度', source: LOCAL_TAX, checkedOn: '2027-01-01',
    basic: [{ max: 24_000_000, amount: 430_000 }, { max: 24_500_000, amount: 290_000 }, { max: 25_000_000, amount: 150_000 }, { max: null, amount: 0 }],
    spouse: {
      selfBands: [9_000_000, 9_500_000, 10_000_000], incomeMax: 620_000, general: T, elderly: [380_000, 260_000, 130_000],
      special: [
        { min: 620_000, max: 1_000_000, amounts: T }, { min: 1_000_000, max: 1_050_000, amounts: [310_000, 210_000, 110_000] }, { min: 1_050_000, max: 1_100_000, amounts: [260_000, 180_000, 90_000] },
        { min: 1_100_000, max: 1_150_000, amounts: [210_000, 140_000, 70_000] }, { min: 1_150_000, max: 1_200_000, amounts: [160_000, 110_000, 60_000] }, { min: 1_200_000, max: 1_250_000, amounts: [110_000, 80_000, 40_000] },
        { min: 1_250_000, max: 1_300_000, amounts: [60_000, 40_000, 20_000] }, { min: 1_300_000, max: 1_330_000, amounts: [30_000, 20_000, 10_000] },
      ],
    },
    dependents: { incomeMax: 620_000, general: 330_000, specific: 450_000, elderly: 380_000, elderlyCohabiting: 450_000 },
    specificRelative: [
      { min: 620_000, max: 950_000, amount: 450_000 }, { min: 950_000, max: 1_000_000, amount: 410_000 }, { min: 1_000_000, max: 1_050_000, amount: 310_000 }, { min: 1_050_000, max: 1_100_000, amount: 210_000 },
      { min: 1_100_000, max: 1_150_000, amount: 110_000 }, { min: 1_150_000, max: 1_200_000, amount: 60_000 }, { min: 1_200_000, max: 1_230_000, amount: 30_000 },
    ],
    disability: { general: 260_000, special: 300_000, specialCohabiting: 530_000 },
    widow: 260_000, singleParent: 300_000, workingStudent: 260_000,
    // 新しい制度は 12,000 円・32,000 円・56,000 円、旧い制度は 15,000 円・40,000 円・70,000 円が境目。23 歳未満の子がいる人の上乗せは、住民税には無い
    life: {
      formulaI: [[12_000, 1, 0], [32_000, 0.5, 6_000], [56_000, 0.25, 14_000], [null, 0, 28_000]], formulaII: [[12_000, 1, 0], [32_000, 0.5, 6_000], [56_000, 0.25, 14_000], [null, 0, 28_000]],
      formulaIII: [[15_000, 1, 0], [40_000, 0.5, 7_500], [70_000, 0.25, 17_500], [null, 0, 35_000]], generalMax: 28_000, generalMaxSpecial: 28_000, pensionMax: 28_000, totalMax: 70_000,
    },
    // 地震保険料は払った額の半分が控除になるので、計算に渡す前に半分にする
    earthquake: { max: 25_000, oldLongTerm: [[5_000, 1, 0], [15_000, 0.5, 2_500], [null, 0, 10_000]] },
  },
  rate: { city: 6, prefecture: 4 }, flat: 5_000,
  gap: {
    line: 2_000_000, least: 50_000, incomeMax: 25_000_000, basic: 50_000, disability: 10_000, special: 100_000, specialCohabiting: 220_000, widow: 10_000, singleParent: 10_000, student: 10_000,
    spouse: [50_000, 40_000, 20_000], spouseElderly: [100_000, 60_000, 30_000], general: 50_000, specific: 180_000, elderly: 100_000, elderlyCohabiting: 130_000,
  },
  donation: { incomePercent: 30, floor: 2_000, specialPercent: 20, specialMax: 1_930_000, specialMaxFrom: 2027 },
  housing: { percent: 5, max: 97_500, high: { percent: 7, max: 136_500 } },
  free: { each: 350_000, base: 100_000, family: 320_000 }, freeFlat: { each: 350_000, base: 100_000, family: 210_000 }, freePerson: 1_350_000,
};

/** 住民税の納期（市区町村の条例で少し違う。地方税法 320 条の月）と、事業税の納期（東京都）。日は月の終わり。 */
export const OWNER_PAY_MONTHS = { resident: [6, 8, 10, 13], business: [8, 11], /** 通知書の納期を読めないときの国保 */ insurance: [6, 7, 8, 9, 10, 11, 12, 13, 14, 15], checkedOn: '2027-01-01' } as const;

/** 個人事業税の業種（地方税法 72 条の 2）。率は %。どれにも当たらない仕事には、かからない。 */
export const BUSINESS_TAX = { deduction: 2_900_000, source: LOCAL_TAX, checkedOn: '2027-01-01' } as const;

/** 国民年金の保険料（月）。年度は 4 月から。付加保険料は月 400 円で、納めた月ごとに、年 200 円の年金が増える。 */
export const PENSION = {
  monthly: [{ from: '2025-04', amount: 17_510 }, { from: '2026-04', amount: 17_920 }, { from: '2027-04', amount: 18_290 }], extra: 400, /** 付加保険料 1 か月分で増える、年金の年額 */ extraBack: 200, ageFrom: 20, ageTo: 60,
  source: 'https://www.nenkin.go.jp/service/kokunen/hokenryo/hokenryo.html', checkedOn: '2027-01-01', review: { status: 'unverified' },
} as const;

/** 国民健康保険の、1 世帯の上限（国の決まり。市区町村がこれより低くすることもあるので、通知書に書いてあればそちらを使う）。 */
export const INSURANCE_CAPS = { medical: 670_000, support: 260_000, care: 170_000, child: 30_000, /** 所得から引く額 */ basic: 430_000, source: 'https://www.mhlw.go.jp/content/12401000/001768124.pdf', checkedOn: '2027-01-01' } as const;

/** 小規模企業共済。従業員の数の上限は、商業とサービス業（宿泊・娯楽を除く）では 5 人。 */
export const MUTUAL = { monthMin: 1_000, monthMax: 70_000, step: 500, employees: 20, employeesTrade: 5, /** 自分の都合でやめたとき、払った額より多く戻る月の数と、戻らない月の数 */ full: 240, none: 12, source: 'https://www.smrj.go.jp/kyosai/skyosai/features/index.html', checkedOn: '2027-01-01' } as const;

/** iDeCo（国民年金の第 1 号の人）。国民年金基金・付加保険料と合わせた、1 か月の上限。 */
export const IDECO = { monthMin: 5_000, monthMax: 75_000, step: 1_000, ageOut: 60, source: 'https://www.ideco-koushiki.jp/start/index.html', checkedOn: '2027-01-01' } as const;
