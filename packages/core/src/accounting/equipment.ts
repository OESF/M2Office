/**
 * @file 設備の特例（仕様書 第58.31.19節、ADR-0239）。中小企業投資促進税制（租税特別措置法 42 条の 6）と、中小企業経営強化税制（同 42 条の 12 の 4）の、
 * 特別償却と税額控除を計算する。**推論に計算させない。**
 *
 * 特例は固定資産の台帳の 1 件ごとに選ぶ。決算の償却費・税額の見込み・申告書が、この 1 つの計算を使う。
 * 建物（経営規模拡大設備）・船舶・圧縮記帳・設備の貸し付けは、扱わない。
 */

import { BK_INCENTIVE_PLANS, type BkAsset, type BkAssetIncentive, type BkAssetKind, type BkEquipmentCredit, type BkIncentiveLaw } from '@m2office/shared';
import { EQUIPMENT } from './law/measures.js';

const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;
const dayText = (d: string): string => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
const man = (n: number): string => `${n / 10_000} 万円`;
/** この日から後に買った工具と器具備品は、1 台の下限が 40 万円（それより前は 30 万円）。 */
const TOOL_CHANGE = '2026-04-01';
const toolFloor = (acquiredOn: string): number => (acquiredOn >= TOOL_CHANGE ? 400_000 : 300_000);

/** 特例ごとの、使える資産の種類と下限（1 台の額。`sum` は合計で届いてもよいもの）。トラックに額の下限は無い。 */
const RULES: Record<BkIncentiveLaw, Partial<Record<BkAssetKind, { one: (acquiredOn: string) => number; /** 合計で見るときの、1 台の下限 */ sum?: (acquiredOn: string) => number }>>> = {
  invest: { machinery: { one: () => 1_600_000 }, equipment: { one: () => 1_200_000, sum: toolFloor }, software: { one: () => 700_000, sum: () => 0 }, vehicle: { one: () => 0 } },
  strengthen: { machinery: { one: () => 1_600_000 }, equipment: { one: toolFloor }, 'building-fixture': { one: () => 600_000 }, software: { one: () => 700_000 } },
};

/** 画面の入力から特例を読む。法律か使い方が無ければ、使わない。 */
export function readIncentive(v: unknown): BkAssetIncentive | null {
  const o = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const { law, way } = o;
  if ((law !== 'invest' && law !== 'strengthen') || (way !== 'special' && way !== 'credit')) return null;
  const text = (k: string, max: number) => (typeof o[k] === 'string' ? (o[k] as string).replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const day = (k: string) => { const s = text(k, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? s : null; };
  const plan = law === 'strengthen' && Object.hasOwn(BK_INCENTIVE_PLANS, String(o['plan'])) ? o['plan'] as BkAssetIncentive['plan'] : null;
  const confirmed = plan !== null && plan !== 'productivity';
  return { law, way, plan, use: text('use', 30), certifiedOn: law === 'strengthen' ? day('certifiedOn') : null, confirmedOn: confirmed ? day('confirmedOn') : null, number: confirmed ? text('number', 30) : '', checked: o['checked'] === true };
}

/** その年度に使い始めて、特例を選んだ資産。 */
export const incentiveAssets = <T extends BkAsset>(assets: T[], from: string, to: string): (T & { incentive: BkAssetIncentive })[] =>
  assets.filter((a): a is T & { incentive: BkAssetIncentive } => !!a.incentive && a.serviceOn >= from && a.serviceOn <= to);

/** 1 つの資産だけで分かる、特例を使えないわけ。使えるなら空。 */
export function incentiveProblem(a: Pick<BkAsset, 'incentive' | 'kind' | 'method' | 'usedMonths' | 'acquiredOn' | 'serviceOn'>): string {
  const i = a.incentive;
  if (!i) return '';
  const name = i.law === 'invest' ? '中小企業投資促進税制' : '経営強化税制';
  if (!RULES[i.law][a.kind]) return `${name}は、この種類の資産には使えません`;
  if (a.method !== 'straight' && a.method !== 'declining') return '設備の特例は、減価償却をする資産（定額法か定率法）だけで使えます';
  if (a.usedMonths) return '設備の特例は、新品だけで使えます';
  const until = EQUIPMENT[i.law].until;
  if (a.acquiredOn > until || a.serviceOn > until) return `${name}を使えるのは、${dayText(until)}までに買って使い始めた資産です`;
  return '';
}

/** まだ答えていないこと（申告書を作る前に要る）。 */
export function incentiveGaps(a: BkAsset & { incentive: BkAssetIncentive }, yearEnd: string): string[] {
  const i = a.incentive;
  const out: string[] = [];
  if (!i.use) out.push('何に使う設備か');
  if (i.law === 'strengthen') {
    if (!i.plan) out.push('設備の区分');
    if (!i.certifiedOn) out.push('計画の認定の日');
    else if (i.certifiedOn > yearEnd) out.push('この年度のうちの、計画の認定の日');
    if (i.plan && i.plan !== 'productivity') { if (!i.confirmedOn) out.push('経済産業大臣の確認の日'); if (!i.number) out.push('確認の番号'); }
  }
  if (!i.checked) out.push('条件の確かめ');
  return out;
}

/** 年度の資産をまとめて見た、特例を使えないわけ（額の下限と、資本金）。 */
export function incentiveStop(assets: BkAsset[], capital: number): string {
  for (const a of assets) {
    const i = a.incentive!;
    const rule = RULES[i.law][a.kind]!;
    const one = rule.one(a.acquiredOn);
    if (a.cost < one) {
      const floor = rule.sum?.(a.acquiredOn);
      if (floor === undefined) return `「${a.name}」は、設備の特例の下限（1 つ ${man(one)}）に届きません`;
      const total = incentiveSum(assets, a);
      if (a.cost < floor) return `「${a.name}」は、設備の特例の下限（1 つ ${man(floor)}）に届きません`;
      if (total < one) return `「${a.name}」は、設備の特例の下限（1 つか合計で ${man(one)}。いまの合計は ${yen(total)}）に届きません`;
    }
    if (i.law === 'invest' && i.way === 'credit' && capital > EQUIPMENT.invest.creditCapital) return `資本金が ${man(EQUIPMENT.invest.creditCapital)}を超える会社は、中小企業投資促進税制の税額控除を使えません。「${a.name}」は特別償却を選んでください`;
  }
  for (const law of ['invest', 'strengthen'] as const) if (assets.filter((a) => a.incentive!.law === law && a.incentive!.way === 'credit').length > 5) return '税額控除を使う資産が、申告書の 1 枚に入る 5 件を超えています';
  return '';
}

/** 合計で下限を見るときの、同じ種類の資産の合計（下限に届かないものは数えない）。 */
export function incentiveSum(assets: BkAsset[], a: BkAsset): number {
  const sum = RULES[a.incentive!.law][a.kind]!.sum;
  return sum ? assets.filter((x) => x.incentive?.law === a.incentive!.law && x.kind === a.kind && x.cost >= sum(x.acquiredOn)).reduce((n, x) => n + x.cost, 0) : a.cost;
}

/** その資産は、合計で下限に届いたか（付表の 14 に合計を書く）。 */
export const incentiveBySum = (a: BkAsset): boolean => a.cost < RULES[a.incentive!.law][a.kind]!.one(a.acquiredOn);

/**
 * 特別償却の限度額。使い始めた年度だけ。
 *
 * @param ordinary ふつうの償却の限度額（経営強化税制は、取得価額からこれを引いた残りの全部）
 */
export const specialDepreciation = (a: Pick<BkAsset, 'incentive' | 'cost'>, ordinary: number): number =>
  (a.incentive?.way !== 'special' ? 0 : a.incentive.law === 'invest' ? Math.floor((a.cost * EQUIPMENT.invest.special) / 100) : Math.max(0, a.cost - ordinary));

/** 税額控除の材料。 */
export interface EquipmentInput {
  /** 税額控除を選んだ、この年度に使い始めた資産 */
  assets: (BkAsset & { incentive: BkAssetIncentive })[];
  capital: number;
  /** 前の年度に引き切れなかった額（1 年だけ繰り越せる） */
  carried: Record<BkIncentiveLaw, number>;
}

/** 控除の対象がある材料を作る。何も無ければ `null`。 */
export function equipmentInput(assets: BkAsset[], carried: EquipmentInput['carried'], capital: number, from: string, to: string): EquipmentInput | null {
  const list = incentiveAssets(assets, from, to).filter((a) => a.incentive.way === 'credit');
  return list.length > 0 || carried.invest > 0 || carried.strengthen > 0 ? { assets: list, capital, carried } : null;
}

/** 税額控除の率（%）。 */
export const creditRate = (law: BkIncentiveLaw, capital: number): number => (law === 'invest' ? EQUIPMENT.invest.credit : capital > EQUIPMENT.strengthen.creditCapital ? EQUIPMENT.strengthen.creditLarge : EQUIPMENT.strengthen.credit);

/**
 * 税額控除を計算する。2 つの特例を合わせて、法人税額の 20% まで。この年度の分を先に引き、残りで前の年度の分を引く（別表六(十五)の 17、別表六(二十三)の 17・21）。
 *
 * @param corporate 控除の前の法人税額（別表一の 2）
 */
export function equipmentCredit(i: EquipmentInput, corporate: number): BkEquipmentCredit {
  const cap = Math.floor((corporate * EQUIPMENT.cap) / 100);
  const of = (law: BkIncentiveLaw) => { const total = i.assets.filter((a) => a.incentive.law === law).reduce((n, a) => n + a.cost, 0); return { total, rate: creditRate(law, i.capital), limit: Math.floor((total * creditRate(law, i.capital)) / 100), carried: i.carried[law] }; };
  const [invest, strengthen] = [of('invest'), of('strengthen')];
  const a = Math.min(invest.limit, cap);
  const b = Math.min(strengthen.limit, cap - a);
  const c = Math.min(invest.carried, cap - a - b);
  const d = Math.min(strengthen.carried, cap - a - b - c);
  return { cap, invest: { ...invest, used: a, carriedUsed: c, next: invest.limit - a }, strengthen: { ...strengthen, used: b, carriedUsed: d, next: strengthen.limit - b }, total: a + b + c + d };
}
