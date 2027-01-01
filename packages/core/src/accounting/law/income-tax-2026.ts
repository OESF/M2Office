/**
 * @file 法令の表: 令和 8 年分の所得税の確定申告（仕様書 第61.11節）。
 *
 * 国税庁「令和 8 年分 所得税及び復興特別所得税の確定申告の手引き」から 2026-12-24 に取り込んだ。
 * 基礎控除・配偶者・扶養・障害者・保険料の控除と給与所得の表は、年末調整の表（`hr/law/yea-2026.ts`）と同じ法令なので、写さずにそのまま使う。
 * 手引きの記入例（事業・不動産・配当・給与・年金・一時の所得がある人）の申告書を、1 円まで同じに作れることを自動のテストで確かめている。
 */

import { YEA_R8 } from '../../hr/law/yea-2026.js';
import type { LawMeta, YeaRules } from '../../hr/law/types.js';

/** その年分の所得税の決まり。 */
export interface IncomeTaxRules extends LawMeta {
  year: number;
  /** 給与所得の表と、人に関する控除（年末調整と同じ） */
  personal: YeaRules;
  /** 公的年金等の所得。`minus` は、年金以外の合計所得が 1,000 万円以下・2,000 万円以下・それより上の 3 つ */
  pension: { otherBands: [number, number]; under65: PensionBand[]; over65: PensionBand[] };
  /** 給与と年金の両方がある人の、所得金額調整控除 */
  bothAdjustment: number;
  medical: { rate: number; floor: number; max: number };
  selfMedication: { floor: number; max: number };
  /** 寄附金控除。`credit` は、税額から引くときの率（%）と、所得税の額の何% までか */
  donation: { rate: number; floor: number; credit: { party: number; npo: number; public: number; taxPercent: number } };
  /** 速算表（課税される所得金額が `max` 以下。`null` は最後） */
  rates: { max: number | null; percent: number; deduction: number }[];
  /** 復興特別所得税（千分率） */
  surtaxPerMille: number;
  /** この額を超える所得は、別の計算（極めて高い所得の人の決まり）が要る */
  incomeLimit: number;
  /** 受付の初めの日・期限・振替納税の日・延納の期限 */
  opensOn: string;
  dueOn: string;
  transferOn: string;
}

/** 公的年金等の所得の 1 段（収入が `max` 以下なら、収入 × percent% − minus）。 */
export interface PensionBand { max: number | null; percent: number; minus: [number, number, number] }

const three = (n: number): [number, number, number] => [n, n - 100_000, n - 200_000];
const UPPER: PensionBand[] = [
  { max: 4_099_999, percent: 75, minus: three(275_000) }, { max: 7_699_999, percent: 85, minus: three(685_000) }, { max: 9_999_999, percent: 95, minus: three(1_455_000) }, { max: null, percent: 100, minus: three(1_955_000) },
];

/** 令和 8 年分。 */
export const INCOME_TAX_R8: IncomeTaxRules = {
  year: 2026,
  version: '所得税の確定申告 令和8年分',
  source: 'https://www.nta.go.jp/taxes/shiraberu/shinkoku/tebiki/2026/pdf/001.pdf',
  checkedOn: '2026-12-24',
  review: { status: 'verified', on: '2026-12-24', how: '国税庁の手引きの表と算式。記入例の第一表と 1 円まで同じ' },
  personal: YEA_R8,
  pension: { otherBands: [10_000_000, 20_000_000], under65: [{ max: 1_299_999, percent: 100, minus: three(600_000) }, ...UPPER], over65: [{ max: 3_299_999, percent: 100, minus: three(1_100_000) }, ...UPPER] },
  bothAdjustment: 100_000,
  medical: { rate: 0.05, floor: 100_000, max: 2_000_000 },
  selfMedication: { floor: 12_000, max: 88_000 },
  donation: { rate: 0.4, floor: 2_000, credit: { party: 30, npo: 40, public: 40, taxPercent: 25 } },
  rates: [
    { max: 1_949_000, percent: 5, deduction: 0 }, { max: 3_299_000, percent: 10, deduction: 97_500 }, { max: 6_949_000, percent: 20, deduction: 427_500 }, { max: 8_999_000, percent: 23, deduction: 636_000 },
    { max: 17_999_000, percent: 33, deduction: 1_536_000 }, { max: 39_999_000, percent: 40, deduction: 2_796_000 }, { max: null, percent: 45, deduction: 4_796_000 },
  ],
  surtaxPerMille: 21,
  incomeLimit: 330_000_000,
  opensOn: '2027-02-16',
  dueOn: '2027-03-15',
  transferOn: '2027-04-23',
};

/** 入っている年分の決まり。制度の見張り（第59章）が、次の年分が要る時期を知るのにも使う。 */
export const INCOME_TAX_TABLES: IncomeTaxRules[] = [INCOME_TAX_R8];

/** その年分の決まり。まだ無い年は `null`（前の年の表で計算しない）。 */
export const incomeTaxRules = (year: number): IncomeTaxRules | null => INCOME_TAX_TABLES.find((r) => r.year === year) ?? null;
