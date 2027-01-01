/**
 * @file 寄附を、所得から引くか、税額から引くかの計算（仕様書 第61.22.2節、ADR-0240）。政党・認定 NPO 法人・公益社団法人など。副作用を持たない。
 *
 * 引き方は種類ごとに全部そろえる決まりなので、選べる組み合わせをすべて計算し、納める税金がいちばん少ないものを選ぶ。人には聞かない（変えたいと言われれば変える）。
 */

import type { BkIncomeCredit, BkIncomeGift, BkIncomeGiftWay } from '@m2office/shared';
import type { IncomeTaxRules } from '../law/income-tax-2026.js';

/** 税額から引く額の計算。明細書の ① から ⑫（認定 NPO 法人は ⑬）の順。 */
export interface CreditLines {
  /** ① その種類の寄附・② ほかの寄附・⑤ 所得の 40% */
  own: number;
  other: number;
  limit: number;
  /** ⑥ ⑤ − ②・⑦ ① と ⑥ の少ない方・⑧ 2,000 円 − ②・⑨ 率を掛けた額 */
  room: number;
  usable: number;
  floor: number;
  before: number;
  /** ⑩ 所得税の額・⑪ その 25%・（認定 NPO 法人だけ）公益社団法人などの分を引いた残り */
  tax: number;
  quarter: number;
  rest: number;
  /** 控除額 */
  amount: number;
}

/** 引き方 1 通り。 */
export type GiftWays = Record<BkIncomeCredit, 'deduct' | 'credit'>;

const KINDS = ['public', 'npo', 'party'] as const;
const sum = (l: readonly number[]) => l.reduce((n, x) => n + x, 0);
const floor100 = (n: number) => Math.floor(n / 100) * 100;

/** その種類の寄附の合計。`null` は、所得から引くほかにない寄附。 */
export const giftTotal = (gifts: readonly BkIncomeGift[], credit: BkIncomeCredit | null): number => sum(gifts.filter((g) => g.credit === credit).map((g) => g.amount));

/** 選べる引き方の組み合わせ。初めは、全部を所得から引く形。 */
export function giftChoices(gifts: readonly BkIncomeGift[], ways: Record<BkIncomeCredit, BkIncomeGiftWay>): GiftWays[] {
  let out: GiftWays[] = [{ party: 'deduct', npo: 'deduct', public: 'deduct' }];
  for (const k of KINDS) {
    if (giftTotal(gifts, k) === 0) continue;
    const use = ways[k] === 'auto' ? ['deduct', 'credit'] as const : [ways[k]];
    out = use.flatMap((w) => out.map((o) => ({ ...o, [k]: w })));
  }
  return out;
}

/** 所得から引く寄附の合計。 */
export const deductedGifts = (gifts: readonly BkIncomeGift[], ways: GiftWays): number => sum(gifts.filter((g) => !g.credit || ways[g.credit] === 'deduct').map((g) => g.amount));

/**
 * 税額から引く額を、公益社団法人など → 認定 NPO 法人 → 政党の順に計算する（先の種類の寄附が、後の種類の 40% の限度と 2,000 円を使う）。
 *
 * @param income 総所得金額等（繰り越した赤字を引いた後）
 * @param tax 第一表 ㉜
 */
export function giftCredits(law: IncomeTaxRules, gifts: readonly BkIncomeGift[], ways: GiftWays, income: number, tax: number): Partial<Record<BkIncomeCredit, CreditLines>> {
  const out: Partial<Record<BkIncomeCredit, CreditLines>> = {};
  let other = deductedGifts(gifts, ways);
  const limit = Math.floor(Math.max(0, income) * law.donation.rate);
  const quarter = floor100((tax * law.donation.credit.taxPercent) / 100);
  for (const k of KINDS) {
    const own = giftTotal(gifts, k);
    if (own === 0 || ways[k] !== 'credit') continue;
    const room = Math.max(0, limit - other);
    const usable = Math.min(own, room);
    const floor = Math.max(0, law.donation.floor - other);
    const before = floor100((Math.max(0, usable - floor) * law.donation.credit[k]) / 100);
    const rest = k === 'npo' ? Math.max(0, quarter - (out.public?.amount ?? 0)) : quarter;
    out[k] = { own, other, limit, room, usable, floor, before, tax, quarter, rest, amount: Math.min(before, rest) };
    other += own;
  }
  return out;
}
