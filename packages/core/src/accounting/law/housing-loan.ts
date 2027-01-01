/**
 * @file 法令の表: 住宅ローン控除（租税特別措置法 第41条。仕様書 第61.22.2節）。住み始めた年・家の種類・買い方ごとの、借入金の限度・率・年数・所得の上限。
 *
 * 国税庁「令和 8 年分 住宅借入金等特別控除額の計算明細書」と、その書き方から 2027-01-01 に取り込んだ。2 年目からの控除だけを入れる。
 * 2017 年より前に住み始めた家は、令和 8 年分で 10 年を過ぎている。10%の家の 11 年目から 13 年目の計算（建物の代金の 2%÷3 と比べる）が要るのは、令和 11 年分から。
 */

import type { BkHousingDeal, BkHousingType, BkIncomeHousing } from '@m2office/shared';

/** 控除の計算の 1 行（計算明細書の二面の 1 行）。上から見て、初めに当てはまるものを使う。 */
export interface HousingRow {
  /** 二面の番号と、控除額を書く欄（e-Tax のタグ） */
  no: number;
  box: string;
  /** 住み始めた日 */
  from: string;
  to: string;
  types: readonly BkHousingType[];
  deals: readonly BkHousingDeal[];
  /** 契約の時期と 10% の消費税で決まる特例（特別特例取得）だけ */
  special?: true;
  /** 代金に 8% か 10% の消費税がかかった家だけ */
  taxed?: true;
  /** 若い夫婦か子育ての世帯（特例対象個人）だけ */
  young?: true;
  /** 率（千分率）・借入金の限度・控除を受けられる年数 */
  perMille: number;
  limit: number;
  years: number;
  /** 受けられる合計所得の上限 */
  income: number;
}

/** 床面積が 50 平方メートル未満の家の、合計所得の上限。 */
export const HOUSING_SMALL = { area: 50, min: 40, income: 10_000_000 } as const;

const NEW = ['build', 'new', 'resale'] as const;
const USED = ['used'] as const;
const ALL = [...NEW, ...USED] as const;
const TYPES = ['certified', 'zeh', 'energy', 'other'] as const;
const OLD = { from: '2017-01-01', to: '2021-12-31', perMille: 10, years: 10, income: 30_000_000 } as const;
const [SPECIAL, FIRST, SECOND, USED_YEARS] = [
  { from: '2022-01-01', to: '2022-12-31', special: true, perMille: 10, years: 13, income: 30_000_000 }, { from: '2022-01-01', to: '2023-12-31', deals: NEW, perMille: 7, years: 13, income: 20_000_000 },
  { from: '2024-01-01', to: '2025-12-31', deals: NEW, perMille: 7, years: 13, income: 20_000_000 }, { from: '2022-01-01', to: '2025-12-31', deals: USED, perMille: 7, years: 10, income: 20_000_000 },
] as const;

/** 2017 年から 2025 年までに住み始めた家の、控除の行。 */
export const HOUSING_ROWS: readonly HousingRow[] = [
  { ...OLD, no: 1, box: 'HAS00090', types: ['certified'], deals: ['build', 'new'], taxed: true, limit: 50_000_000 },
  { ...OLD, no: 1, box: 'HAS00110', types: ['certified'], deals: ['build', 'new'], limit: 30_000_000 },
  { ...OLD, no: 5, box: 'HAQ00300', types: TYPES, deals: ALL, taxed: true, limit: 40_000_000 },
  { ...OLD, no: 5, box: 'HAQ00320', types: TYPES, deals: ALL, limit: 20_000_000 },
  { ...SPECIAL, no: 2, box: 'HAS00130', types: ['certified'], deals: ['build', 'new'], limit: 50_000_000 },
  { ...SPECIAL, no: 6, box: 'HAQ00340', types: TYPES, deals: ALL, limit: 40_000_000 },
  { ...FIRST, no: 1, box: 'HAS00190', types: ['certified'], limit: 50_000_000 },
  { ...FIRST, no: 3, box: 'HAS10060', types: ['zeh'], limit: 45_000_000 },
  { ...FIRST, no: 4, box: 'HAS20100', types: ['energy'], limit: 40_000_000 },
  { ...FIRST, no: 5, box: 'HAQ00360', types: ['other'], limit: 30_000_000 },
  { ...SECOND, no: 1, box: 'HAS00150', types: ['certified'], young: true, limit: 50_000_000 },
  { ...SECOND, no: 1, box: 'HAS00136', types: ['certified'], limit: 45_000_000 },
  { ...SECOND, no: 3, box: 'HAS10020', types: ['zeh'], young: true, limit: 45_000_000 },
  { ...SECOND, no: 3, box: 'HAS10006', types: ['zeh'], limit: 35_000_000 },
  { ...SECOND, no: 4, box: 'HAS20020', types: ['energy'], young: true, limit: 40_000_000 },
  { ...SECOND, no: 4, box: 'HAS20006', types: ['energy'], limit: 30_000_000 },
  // 2023 年までに建築確認を受けたか、2024 年 6 月までに建った家だけ（1 年目の申告で確かめられている）
  { ...SECOND, no: 5, box: 'HAQ00346', types: ['other'], limit: 20_000_000, years: 10 },
  { ...USED_YEARS, no: 1, box: 'HAS00170', types: ['certified'], limit: 30_000_000 },
  { ...USED_YEARS, no: 3, box: 'HAS10040', types: ['zeh'], limit: 30_000_000 },
  { ...USED_YEARS, no: 4, box: 'HAS20040', types: ['energy'], limit: 30_000_000 },
  { ...USED_YEARS, no: 5, box: 'HAQ00380', types: ['other'], limit: 20_000_000 },
];

/** 特別特例取得か: 10% の消費税で、決まった時期に契約した家（2021・2022 年に住み始めたとき）。 */
export function housingSpecial(h: Pick<BkIncomeHousing, 'deal' | 'tax' | 'contractedOn'>): boolean {
  const [from, to] = h.deal === 'build' ? ['2020-10-01', '2021-09-30'] : ['2020-12-01', '2021-11-30'];
  return h.tax === 'ten' && !!h.contractedOn && h.contractedOn >= from && h.contractedOn <= to;
}

/** その家に当てはまる行。答えが足りないか、対象の外なら `null`。 */
export function housingRow(h: BkIncomeHousing): HousingRow | null {
  const { movedIn, type, deal } = h;
  if (!movedIn || !type || !deal) return null;
  return HOUSING_ROWS.find((r) => movedIn >= r.from && movedIn <= r.to && r.types.includes(type) && r.deals.includes(deal) && (!r.special || housingSpecial(h)) && (!r.taxed || h.tax === 'ten' || h.tax === 'eight') && (!r.young || h.young)) ?? null;
}

const AFTER_ERA = '2019-05-01';

/** 申告書の第二表「特例適用条文等」に書く、住み始めた日と、家と買い方の印。年末調整で済んでいて日だけが分かるときは、日だけを書く。 */
export function housingClause(h: BkIncomeHousing | { movedIn: string }): string {
  const [y, m, d] = (h.movedIn ?? '').split('-').map(Number) as [number, number, number];
  if (!y) return '';
  const on = `${h.movedIn! >= AFTER_ERA ? `令和${y === 2019 ? '元' : y - 2018}` : `平成${y - 1988}`}年${m}月${d}日居住開始`;
  if (!('house' in h)) return on;
  const moved = h.movedIn!;
  const row = housingRow(h);
  const head = row?.box.startsWith('HAS') ? '（認）' : '';
  return `${head}${on}${housingMark(h, moved)}`;
}

/** 住み始めた日の後ろに付ける印。2022 年までに住み始めた、消費税のかかった家だけに付く。 */
function housingMark(h: BkIncomeHousing, moved: string): string {
  const small = h.house.area >= HOUSING_SMALL.min && h.house.area < HOUSING_SMALL.area;
  if (moved > '2022-12-31') return '';
  if (moved >= '2021-01-01' && housingSpecial(h)) return small ? '（特特特）' : '（特特）';
  if (moved > '2021-12-31') return '';
  if (h.tax === 'ten' && moved >= '2019-10-01' && (moved <= '2020-12-31' || h.delayed)) return '（特特）';
  return h.tax === 'ten' || h.tax === 'eight' ? '（特）' : '';
}
