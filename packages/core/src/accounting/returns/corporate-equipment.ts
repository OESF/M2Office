/**
 * @file 設備の特例の別表（仕様書 第58.31.19節、ADR-0239）。税額控除の別表六(十五)（中小企業投資促進税制）・別表六(二十三)（経営強化税制）と、特別償却の付表・適用額明細書の行。
 *
 * 欄の番号は、国税庁の様式（2026 年 4 月 1 日以後に終わる年度）と同じ。計算は `../equipment.ts` だけが行う。
 */

import { BK_INCENTIVE_PLANS, type BkAsset, type BkAssetIncentive, type BkEquipmentCredit, type BkIncentiveLaw, type BkIncentivePlan, type BkReturnSheet } from '@m2office/shared';
import { creditRate, incentiveBySum, incentiveSum, type EquipmentInput } from '../equipment.js';

/** 様式に書く、特例の名前・条文・区分番号。 */
export const INCENTIVE_LAW: Record<BkIncentiveLaw, { name: string; article: string; branch: string; credit: string }> = {
  invest: { name: '中小企業者等が機械等を取得した場合', article: '42', branch: '6', credit: '中小企業投資促進税制' },
  strengthen: { name: '中小企業者等が特定経営力向上設備等を取得した場合', article: '42', branch: '12の4', credit: '経営強化税制' },
};
/** 42 条の 6 の 1 項の号（資産の種類）と、特別償却の区分番号。 */
const INVEST_ITEMS: Partial<Record<BkAsset['kind'], { item: string; code: string }>> = { machinery: { item: '1', code: '00031' }, equipment: { item: '2', code: '00690' }, software: { item: '3', code: '00034' }, vehicle: { item: '4', code: '00037' } };
/** 経営強化法施行規則 16 条 2 項の号と、特別償却・税額控除の区分番号。 */
const PLAN_ITEMS: Record<BkIncentivePlan, { item: string; code: string; credit: string }> = { productivity: { item: '1', code: '00712', credit: '00720' }, profit: { item: '2', code: '00714', credit: '00721' }, merger: { item: '3', code: '00716', credit: '00722' } };

type Favored = BkAsset & { incentive: BkAssetIncentive };

/** 特別償却の付表の 1 列。 */
export interface SpecialLine {
  asset: Favored;
  /** 別表十六に書いた普通償却限度額と、特別償却限度額 */
  ordinary: number;
  limit: number;
  /** 合計で下限に届いたときの、その合計 */
  sum: number | null;
}

/** 付表の 1 列を作る。 */
export const specialLine = (asset: Favored, ordinary: number, limit: number, all: BkAsset[]): SpecialLine => ({ asset, ordinary, limit, sum: incentiveBySum(asset) ? incentiveSum(all, asset) : null });

/** 条文の号（付表の該当条項・適用額明細書）。 */
export const lawItem = (a: Favored): string => (a.incentive.law === 'invest' ? INVEST_ITEMS[a.kind]!.item : '1');
/** 経営力向上設備等の区分の号（別表六(二十三)の 1 の括弧）。 */
export const planItem = (a: Favored): string => PLAN_ITEMS[a.incentive.plan ?? 'productivity'].item;
/** 区分の名前（付表の 15）。 */
export const planName = (a: Favored): string => (a.incentive.plan ? BK_INCENTIVE_PLANS[a.incentive.plan].split('（')[0]! : '');
/** 付表の 17。業種などの条件は、台帳の「条件を確かめた」で確かめている。 */
export const specialNote = (a: Favored): string => (a.incentive.law === 'invest' ? '対象外の法人に非該当' : [a.incentive.plan === 'productivity' ? '工業会等の証明書の発行を受けた' : `確認番号${a.incentive.number}`, '対象外の事業年度に非該当'].join('、'));

/** 適用額明細書の、特別償却の行（区分番号ごとに、特別償却限度額を合計する）。 */
export function specialCodes(lines: SpecialLine[]): { code: string; label: string; amount: number }[] {
  const out = new Map<string, { code: string; label: string; amount: number }>();
  for (const x of lines) {
    const { law, plan } = x.asset.incentive;
    const code = law === 'invest' ? INVEST_ITEMS[x.asset.kind]!.code : PLAN_ITEMS[plan ?? 'productivity'].code;
    const label = law === 'invest' ? `中小企業投資促進税制の特別償却（第 42 条の 6 第 1 項第 ${INVEST_ITEMS[x.asset.kind]!.item} 号）` : '経営強化税制の特別償却（第 42 条の 12 の 4 第 1 項）';
    const cur = out.get(code);
    out.set(code, { code, label, amount: (cur?.amount ?? 0) + x.limit });
  }
  return [...out.values()];
}

/** 経営強化税制の控除を、設備の区分ごとに分ける（引いた額 × その区分の限度額 ÷ 全部の限度額。端数は終わりの区分に入れる）。 */
export function creditCodes(i: EquipmentInput, c: BkEquipmentCredit): { code: string; amount: number }[] {
  const groups = new Map<string, number>();
  for (const a of i.assets.filter((x) => x.incentive.law === 'strengthen')) { const code = PLAN_ITEMS[a.incentive.plan ?? 'productivity'].credit; groups.set(code, (groups.get(code) ?? 0) + a.cost); }
  let left = c.strengthen.used;
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([code, cost], n, all) => {
    const amount = n === all.length - 1 ? left : Number((BigInt(c.strengthen.used) * BigInt(cost)) / BigInt(c.strengthen.total));
    left -= amount;
    return { code, amount };
  }).filter((x) => x.amount > 0);
}

/** 1 つの欄を書く口（`corporate.ts` の様式の 1 枚）。 */
interface Sheet { rows: BkReturnSheet['rows']; put(no: string, label: string, n: number, how: string, text?: string): number }

/** その特例の別表を付けるか（この年度の資産か、前の年度からの額がある）。 */
export const hasPart = (c: BkEquipmentCredit, law: BkIncentiveLaw): boolean => c[law].limit > 0 || c[law].carried > 0;

/** 税額控除の別表（六(十五)・六(二十三)）を作る。 */
export function equipmentSheets(page: (id: string, title: string) => Sheet, i: EquipmentInput, c: BkEquipmentCredit, gross: number): void {
  const assetRows = (p: Sheet, law: BkIncentiveLaw, no: string) => { for (const a of i.assets.filter((x) => x.incentive.law === law)) p.rows.push({ no, label: a.name, a: null, b: null, c: a.cost, how: `${a.incentive.use}・${a.serviceOn} から使用` }); };
  if (hasPart(c, 'invest')) {
    const x = c.invest;
    const p = page('6-15', '別表六(十五)　中小企業者等が機械等を取得した場合の特別控除');
    assetRows(p, 'invest', '9');
    p.put('10', '取得価額の合計額', x.total, '9 の合計');
    p.put('11', '税額控除限度額', x.limit, '10 × 7%');
    p.put('12', '調整前法人税額', gross, '別表一の 2');
    p.put('13', '当期税額基準額', c.cap, '12 × 20%');
    p.put('14', '当期税額控除可能額', x.used, '11 と 13 の少ないほう');
    p.put('16', '当期税額控除額', x.used, '14 と同じ');
    p.put('17', '差引当期税額基準額残額', c.cap - x.used - c.strengthen.used, '13 − 14 − 別表六(二十三)の 18');
    p.put('18', '繰越税額控除限度超過額', x.carried, '前の年度に引き切れなかった額');
    p.put('19', '同上のうち当期繰越税額控除可能額', x.carriedUsed, '17 と 18 の少ないほう');
    p.put('21', '当期繰越税額控除額', x.carriedUsed, '19 と同じ');
    p.put('22', '法人税額の特別控除額', x.used + x.carriedUsed, '16 ＋ 21');
    p.put('25', '翌期繰越額', x.next, '11 − 14（1 年だけ繰り越せる）');
  }
  if (hasPart(c, 'strengthen')) {
    const x = c.strengthen;
    const p = page('6-23', '別表六(二十三)　特定経営力向上設備等を取得した場合の特別控除');
    assetRows(p, 'strengthen', '10');
    p.put('11', '取得価額の合計額', x.total, '10 の合計');
    p.put('12', '同上のうち建物及びその附属設備に係る額', 0, '経営規模拡大設備の建物の分。無い');
    p.put('13', '11 のうち建物及びその附属設備以外の資産に係る額', x.total, '11 − 12');
    p.put('14', '同上のうち特定中小企業者等に係る額', creditRate('strengthen', i.capital) === 10 ? x.total : 0, '資本金 3,000 万円以下の会社は、13 と同じ');
    p.put('15', '税額控除限度額', x.limit, `13 × ${x.rate}%`);
    p.put('16', '調整前法人税額', gross, '別表一の 2');
    p.put('17', '当期税額基準額', c.cap - c.invest.used, '16 × 20% − 別表六(十五)の 14');
    p.put('18', '当期税額控除可能額', x.used, '15 と 17 の少ないほう');
    p.put('20', '当期税額控除額', x.used, '18 と同じ');
    p.put('21', '差引当期税額基準額残額', c.cap - c.invest.used - x.used - c.invest.carriedUsed, '17 − 18 − 別表六(十五)の 19');
    p.put('22', '繰越税額控除限度超過額', x.carried, '前の年度に引き切れなかった額');
    p.put('23', '同上のうち当期繰越税額控除可能額', x.carriedUsed, '21 と 22 の少ないほう');
    p.put('25', '当期繰越税額控除額', x.carriedUsed, '23 と同じ');
    p.put('26', '法人税額の特別控除額', x.used + x.carriedUsed, '20 ＋ 25');
    p.put('29', '翌期繰越額', x.next, '15 − 18（1 年だけ繰り越せる）');
  }
}
