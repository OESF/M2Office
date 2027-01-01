/**
 * @file 法令の表: 会社を作るときにかかるお金（仕様書 第61.22.8節）。**2027-01-01 に公式の原文と見比べた。**
 *
 * - 設立の登記の登録免許税: 国税庁 タックスアンサー No.7191
 * - 定款の認証の手数料: 公証人手数料令 35 条（e-Gov の原文）。合同会社は認証が要らない
 * - 子ども・子育て拠出金: こども家庭庁の子ども・子育て支援特別会計のページ（令和 8 年度 0.36%。会社だけが納める。厚生年金の標準報酬月額に掛ける）
 */

import type { BkCompanyForm } from '@m2office/shared';

/** 会社だけが納める、子ども・子育て拠出金の率（%）。厚生年金の標準報酬月額に掛ける。毎年 4 月に見直される。 */
export const CHILD_LEVY = {
  version: '令和8年度', effectiveFrom: '2026-04', percent: 0.36,
  source: 'https://www.cfa.go.jp/policies/budget/tokubetsukaikei/kodomokosodate-r08', checkedOn: '2027-01-01', review: { status: 'unverified' },
} as const;

/** 会社を作るお金の決まり。 */
export const COMPANY_SETUP = {
  registration: { percent: 0.7, least: { kk: 150_000, gk: 60_000 } },
  /** 定款の認証（株式会社だけ）。1 人で作り、取締役会を置かない会社は、資本金 100 万円未満なら `solo` */
  articles: { solo: 15_000, steps: [[1_000_000, 30_000], [3_000_000, 40_000]] as const, top: 50_000 },
  /** 健康保険の扶養に入れる、家族の年収の線 */
  dependentIncome: 1_300_000,
  /** 資本金がこの額以上なら、作った年から消費税を納める */
  consumptionCapital: 10_000_000,
  source: 'https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7191.htm', checkedOn: '2027-01-01',
} as const;

/** 会社を作るときに 1 度だけかかる、登録免許税と定款の認証の手数料（電子定款で、印紙は要らないものとする）。 */
export function setupCost(form: BkCompanyForm, capital: number): number {
  const { registration: r, articles: a } = COMPANY_SETUP;
  // 登録免許税は 100 円未満を切り捨てる
  const tax = Math.max(r.least[form], Math.floor((capital * r.percent) / 100 / 100) * 100);
  if (form === 'gk') return tax;
  return tax + (capital < a.steps[0][0] ? a.solo : a.steps.find(([under]) => capital < under)?.[1] ?? a.top);
}
