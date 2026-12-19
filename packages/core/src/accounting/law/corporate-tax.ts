/**
 * @file 法令の表: 法人の税額の見込みに使う率（仕様書 第58.18.4節）。資本金 1 億円以下の普通法人（第58.3節の対象）だけ。
 *
 * 2026-12-19 に公式の資料の原文から取り込んだ。**年度の始まりの日で選び、表の無い年度では見込みを出さない**（推測で前の率を使わない）。
 * - 法人税・地方法人税・防衛特別法人税: 国税庁「法人税のあらましと申告の手引」（2026 年版）・タックスアンサー No.5759
 * - 法人住民税: 地方税法 51 条・52 条・312 条・314 条の 4、法人事業税: 同 72 条の 24 の 7（e-Gov の原文）
 * - 特別法人事業税: 特別法人事業税及び特別法人事業譲与税に関する法律 7 条（同）
 * 税率 15％の特例は 2027-03-31 までに始まる年度まで。延長が決まったら、行を足す。
 */

/** 年度の始まりの日ごとの率（% と円）。 */
export interface CorporateTaxRates {
  /** この日から、この日までに始まる年度 */
  from: string;
  until: string;
  /** 所得の年 800 万円までと、超えた分 */
  low: number;
  high: number;
  lowLimit: number;
  /** 地方法人税（法人税額に対して） */
  local: number;
  /** 防衛特別法人税（法人税額から基礎控除を引いた額に対して）。かからない年度は `null` */
  defense: { rate: number; deduction: number } | null;
  /** 交際費のうち、損金になる年の上限（定額控除限度額） */
  entertainmentLimit: number;
  /** 法人事業税（所得の年 400 万円まで・800 万円まで・超えた分。標準税率） */
  business: [number, number, number];
  /** 特別法人事業税（標準税率で計算した事業税に対して） */
  specialBusiness: number;
  /** 法人税割（都道府県と市町村の標準税率） */
  inhabitants: { prefecture: number; city: number };
}

/** 率の表。 */
export const CORPORATE_TAX_RATES: CorporateTaxRates[] = [
  {
    from: '2025-04-01', until: '2026-03-31', low: 15, high: 23.2, lowLimit: 8_000_000, local: 10.3, defense: null, entertainmentLimit: 8_000_000,
    business: [3.5, 5.3, 7], specialBusiness: 37, inhabitants: { prefecture: 1, city: 6 },
  },
  {
    from: '2026-04-01', until: '2027-03-31', low: 15, high: 23.2, lowLimit: 8_000_000, local: 10.3, defense: { rate: 4, deduction: 5_000_000 }, entertainmentLimit: 8_000_000,
    business: [3.5, 5.3, 7], specialBusiness: 37, inhabitants: { prefecture: 1, city: 6 },
  },
];

/** 均等割の標準の年額（都道府県＋市町村）。資本金等の額と、市町村の中の従業者の数で決まる。対象は資本金等 1 億円まで。 */
export function perCapitaLevy(capital: number, employees: number): { prefecture: number; city: number } | null {
  if (capital <= 10_000_000) return { prefecture: 20_000, city: employees > 50 ? 120_000 : 50_000 };
  if (capital <= 100_000_000) return { prefecture: 50_000, city: employees > 50 ? 150_000 : 130_000 };
  return null;
}
