/**
 * @file 固定資産の別表（仕様書 第58.19.3節）。別表十六(一)（定額法）・(二)（定率法）・(七)（少額の特例）・(八)（一括償却資産）を、固定資産の台帳から作る。
 *
 * 帳簿の償却費は、決算が限度額どおりに計算している（第58.18.1節）。だから、償却の超過は出ない。12 か月に満たない年度だけ、率の端数の分の不足が出ることがある。
 */

import { bkFiscalYear, bkShiftMonth, BK_DEP_LABELS, type BkAsset, type BkAssetKind, type BkAssetYear, type BkReturnSheet } from '@m2office/shared';
import { assetRevised, assetYear, SPECIAL_YEAR_LIMIT } from '../assets.js';
import { incentiveAssets, specialDepreciation } from '../equipment.js';
import { DEPRECIATION_RATES } from '../law/depreciation-rates.js';
import { specialLine, type SpecialLine } from './corporate-equipment.js';

/** 別表十六(一)・(二)の 1 列。欄の番号は様式と同じ。 */
export interface AssetLine {
  type: string;
  name: string;
  acquiredOn: string;
  serviceOn: string;
  life: number;
  cost: number;
  /** 期末の帳簿の額・この年度の償却費 */
  book: number;
  amount: number;
  /** 償却率（12 か月に満たない年度は、月割りした率）と、法定の率 */
  rate: string;
  fullRate: string;
  /** 算出償却額（定額法の 27）・調整前償却額（定率法の 26） */
  calc: number;
  /** 月割りする前の率での調整前償却額（保証額と比べる） */
  calcFull: number;
  guarantee: string;
  guaranteed: number;
  revised: number | null;
  revisedRate: string;
  revisedCalc: number | null;
  /** 償却限度額と、償却の不足 */
  limit: number;
  short: number;
  /** 特別償却（第58.31.19節）。使わなければ `null` */
  special: SpecialLine | null;
}

/** 別表十六(八)の 1 列（使い始めた年度ごと）。 */
export interface PoolLine { from: string; to: string; total: number; months: number; limit: number; booked: number; short: number; current: boolean }

/** 別表十六のまとまり。 */
export interface AssetForms {
  sheets: BkReturnSheet[];
  boxes: Record<string, number>;
  straight: AssetLine[];
  declining: AssetLine[];
  small: number;
  smalls: { type: string; name: string; serviceOn: string; cost: number }[];
  pools: PoolLine[];
  /** 特別償却の付表の列 */
  specials: SpecialLine[];
  /** 作れないわけ */
  stop: string;
}

/** 別表に書く資産の種類（耐用年数の表の言い方）。 */
export const ASSET_TYPES: Record<BkAssetKind, string> = { building: '建物', 'building-fixture': '建物附属設備', structure: '構築物', machinery: '機械及び装置', vehicle: '車両及び運搬具', equipment: '工具器具及び備品', software: 'ソフトウエア', land: '土地' };

const SCALE = 100_000;
const scaled = (r: number) => BigInt(Math.round(r * SCALE));
const mul = (n: number, r: number, a = 1, b = 1): number => Number((BigInt(n) * scaled(r) * BigInt(a)) / (BigInt(SCALE) * BigInt(b)));
/** 12 か月に満たない年度の率（率 × 月 ÷ 12。小数 3 位未満は切り上げ）。 */
const shortRate = (r: number, months: number): number => (months === 12 ? r : Math.ceil((Math.round(r * SCALE) * months) / 12 / 100) / 1000);
const text = (r: number): string => r.toFixed(5).replace(/0{1,2}$/, '');

/**
 * 固定資産の台帳から、別表十六を作る。
 *
 * @param to 年度の終わりの月
 * @param months 年度の月の数（設立した年度は 12 に満たない）
 */
export function assetForms(assets: BkAsset[], to: string, startMonth: number, months: number): AssetForms {
  const from = bkShiftMonth(to, 1 - months);
  const out: AssetForms = { sheets: [], boxes: {}, straight: [], declining: [], small: 0, smalls: [], pools: [], specials: [], stop: '' };
  const favored = incentiveAssets(assets, `${from}-01`, `${to}-31`);
  const pools = new Map<string, PoolLine>();
  for (const a of assets) {
    const y: BkAssetYear = assetYear(a, to, startMonth);
    // 年度の中で手放した資産と、償却の終わった資産は書かない
    if (y.removed > 0 || (a.disposal && a.disposal.on.slice(0, 7) <= to && a.method !== 'lump3') || y.amount === 0) continue;
    if (a.method === 'manual') return { ...out, stop: `「${a.name}」の償却の方法が「${BK_DEP_LABELS.manual}」なので、別表十六を作れません` };
    const head = { type: ASSET_TYPES[a.kind], name: a.name, serviceOn: a.serviceOn };
    if (a.method === 'special') { out.smalls.push({ ...head, cost: a.cost }); continue; }
    if (a.method === 'lump3') {
      const year = bkFiscalYear(a.serviceOn.slice(0, 7), startMonth);
      const line = pools.get(year.to) ?? { from: year.from, to: year.to, total: 0, months, limit: 0, booked: 0, short: 0, current: year.to === to };
      line.total += a.cost;
      line.booked += y.amount;
      pools.set(year.to, line);
      continue;
    }
    if (a.method !== 'straight' && a.method !== 'declining') continue;
    const r = DEPRECIATION_RATES.get(a.lifeYears!)!;
    const [rate, revisedRate, guarantee] = a.method === 'straight' ? [r[1], 0, 0] : a.acquiredOn >= '2012-04-01' ? [r[5], r[6], r[7]] : [r[2], r[3], r[4]];
    const base = a.method === 'straight' ? a.cost : y.opening + y.added;
    const short = shortRate(rate, months);
    const calc = mul(base, short, y.months, months);
    const revised = a.method === 'declining' ? assetRevised(a, to, startMonth) : null;
    const revisedShort = shortRate(revisedRate, months);
    const revisedCalc = revised === null ? null : mul(revised, revisedShort, y.months, months);
    const keep = a.kind === 'software' ? 0 : 1;
    // 形のある資産は 1 円を残すので、限度額も帳簿の額から 1 円を引いた額まで
    const limit = Math.min(revisedCalc ?? calc, y.opening + y.added - keep);
    const mine = favored.find((x) => x.id === a.id && x.incentive.way === 'special');
    const special = mine ? specialLine(mine, limit, specialDepreciation(a, limit), favored) : null;
    if (special) out.specials.push(special);
    const line: AssetLine = {
      ...head, acquiredOn: a.acquiredOn, life: a.lifeYears!, cost: a.cost, book: y.closing, amount: y.amount, rate: text(short), fullRate: text(rate), calc, calcFull: mul(base, rate, y.months, months),
      guarantee: guarantee ? guarantee.toFixed(5) : '', guaranteed: mul(a.cost, guarantee), revised, revisedRate: revisedRate ? text(revisedShort) : '', revisedCalc, limit, short: limit + (special?.limit ?? 0) - y.amount, special,
    };
    if (line.short < 0) return { ...out, stop: `「${a.name}」の償却費が、限度額より多くなっています。決算の「固定資産と減価償却」を確かめてください` };
    out[a.method].push(line);
  }
  out.small = out.smalls.reduce((n, x) => n + x.cost, 0);
  if (months < 12 && out.small > (SPECIAL_YEAR_LIMIT * months) / 12) return { ...out, stop: `設立した年度の少額の特例は、${((SPECIAL_YEAR_LIMIT * months) / 12).toLocaleString('ja-JP')} 円までです。決算の「固定資産と減価償却」で、超えた分の処理を替えてください` };
  if (months < 12 && pools.size > 0) return { ...out, stop: '設立した年度に「3 年で均等」の資産があると、まだ申告書を作れません。決算の「固定資産と減価償却」で、ほかの処理を選んでください' };
  out.pools = [...pools.values()].sort((a, b) => a.to.localeCompare(b.to)).map((p) => { const limit = Math.max(Math.floor((p.total * p.months) / 36), p.booked); return { ...p, limit, short: limit - p.booked }; });

  const cols = ['取得価額', '期末の価額', '償却費', '限度額'];
  for (const [id, title, list] of [['16-1', '別表十六(一)　定額法', out.straight], ['16-2', '別表十六(二)　定率法', out.declining]] as const) {
    if (list.length > 0) out.sheets.push({ id, title, split: false, cols, rows: list.map((x) => ({ no: '', label: x.name, a: null, b: null, c: null, how: `${x.type}・${x.life} 年・償却率 ${x.revised === null ? x.rate : `${x.revisedRate}（改定）`}${x.special ? `・特別償却 ${x.special.limit.toLocaleString('ja-JP')} 円を含む` : ''}`, cells: [x.cost, x.book, x.amount, x.limit + (x.special?.limit ?? 0)] })) });
  }
  if (out.smalls.length > 0) {
    out.boxes['16-7:8'] = out.small;
    out.sheets.push({ id: '16-7', title: '別表十六(七)　少額減価償却資産の特例', split: false, rows: [...out.smalls.map((x) => ({ no: '7', label: x.name, a: null, b: null, c: x.cost, how: `${x.type}・${x.serviceOn} から使用` })), { no: '8', label: '取得価額の合計額', a: null, b: null, c: out.small, how: '7 の計' }] });
  }
  if (out.pools.length > 0) out.sheets.push({ id: '16-8', title: '別表十六(八)　一括償却資産', split: false, cols: ['取得価額の合計', '限度額', '償却費'], rows: out.pools.map((p) => ({ no: '', label: `${p.from} から ${p.to} に使い始めた分`, a: null, b: null, c: null, how: `取得価額の合計 × ${p.months}/36`, cells: [p.total, p.limit, p.booked] })) });
  return out;
}
