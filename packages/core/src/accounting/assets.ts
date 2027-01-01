/**
 * @file 固定資産の減価償却（仕様書 第58.18.1節）。耐用年数・償却の方法・年度ごとの償却費・10 万円〜40 万円の資産の処理の比べ。
 *
 * **額はここだけが作る**（推論に計算させない）。1 円未満は切り捨て、形のある資産は 1 円を残す。
 * 国税庁の計算例（No.2106・No.5404・No.5410）と 1 円まで同じになることを、単体テストで確かめる。
 */

import { BK_DEP_LABELS, bkFiscalYear, bkShiftMonth, type BkAsset, type BkAssetKind, type BkAssetOption, type BkAssetYear, type BkDepMethod } from '@m2office/shared';
import { incentiveProblem, specialDepreciation } from './equipment.js';
import { DEPRECIATION_RATES } from './law/depreciation-rates.js';

/** 額 × 分子 ÷ 分母の、1 円未満の切り捨て。大きな額でも桁あふれしないよう、BigInt で計算する。 */
const mulDiv = (n: number, num: number, den: number): number => Number((BigInt(n) * BigInt(num)) / BigInt(den));
/** 小数の率を、10 万倍の整数にする（率は小数 5 位まで）。 */
const SCALE = 100_000;
const scaled = (rate: number): number => Math.round(rate * SCALE);

const monthOf = (day: string): string => day.slice(0, 7);
const monthsIn = (from: string, to: string): number => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5)) + 1;
/** 形の無い資産（1 円を残さない）。 */
const intangible = (k: BkAssetKind): boolean => k === 'software';

/**
 * 法定の償却方法（届出が無いとき）。法人は建物などが定額法、ほかは定率法（No.5409）。個人事業はすべて定額法（No.2100）。
 *
 * @param sole 個人事業か（第61.10節）
 */
export const statutoryMethod = (kind: BkAssetKind, sole = false): BkDepMethod =>
  (kind === 'land' ? 'none' : sole || kind === 'building' || kind === 'building-fixture' || kind === 'structure' || kind === 'software' ? 'straight' : 'declining');

/**
 * 中古の資産の耐用年数（簡便法。No.5404）。
 *
 * @param years 法定の耐用年数
 * @param usedMonths 買ったときまでに経過した月数
 */
export function usedLife(years: number, usedMonths: number): number {
  const legal = years * 12;
  // 全部を過ぎたものは法定の 20%、一部なら残り + 過ぎた分の 20%。1 年未満は切り捨て、2 年が下限
  const left = usedMonths >= legal ? legal * 2 : (legal - usedMonths) * 10 + usedMonths * 2;
  return Math.max(2, Math.floor(left / 120));
}

/** 計算を始められないわけ。計算できるなら空。 */
export function assetProblem(a: Pick<BkAsset, 'method' | 'lifeYears' | 'acquiredOn' | 'serviceOn' | 'cost' | 'kind' | 'incentive' | 'usedMonths'>): string {
  if (a.serviceOn < a.acquiredOn) return '使い始めた日は、買った日より後にしてください';
  if (a.method === 'straight' || a.method === 'declining') {
    if (a.kind === 'land') return '土地は償却しません';
    if (a.acquiredOn < '2007-04-01') return '2007 年 3 月までに買ったものは、償却の方法を「手で入れる」にして、年度ごとの償却費を入れてください';
    if (!a.lifeYears || !DEPRECIATION_RATES.has(a.lifeYears)) return '耐用年数を選んでください（2〜100 年）';
  }
  if (a.method === 'declining' && (a.kind === 'building' || a.kind === 'software')) return 'この種類は、定率法を使えません';
  if (a.method === 'declining' && (a.kind === 'building-fixture' || a.kind === 'structure') && a.acquiredOn >= '2016-04-01') return '2016 年 4 月から後に買った建物附属設備と構築物は、定率法を使えません';
  return incentiveProblem(a);
}

/** 年度の償却の進み具合（次の年度に引き継ぐもの）。 */
interface Progress { book: number; /** 改定取得価額（定率法で保証額を下回った年度の始めの価額） */ revised: number | null }

/** 1 つの年度の償却費。 */
function oneYear(a: BkAsset, p: Progress, months: number, yearTo: string): { amount: number; revised: number | null; how: string } {
  const keep = intangible(a.kind) ? 0 : 1;
  const cap = (n: number) => Math.max(0, Math.min(n, p.book - keep));
  const proration = months === 12 ? '' : ` × ${months}/12 か月`;
  if (a.method === 'manual') return { amount: Math.max(0, Math.min(a.manual[yearTo] ?? 0, p.book)), revised: null, how: '手で入れた額' };
  if (a.method === 'none' || !a.lifeYears) return { amount: 0, revised: null, how: '償却しない' };
  const r = DEPRECIATION_RATES.get(a.lifeYears)!;
  if (a.method === 'straight') return { amount: cap(mulDiv(a.cost, scaled(r[1]) * months, SCALE * 12)), revised: null, how: `取得価額 × ${r[1]}${proration}` };
  const [rate, revisedRate, guarantee] = a.acquiredOn >= '2012-04-01' ? [r[5], r[6], r[7]] : [r[2], r[3], r[4]];
  if (p.revised === null) {
    const full = mulDiv(p.book, scaled(rate), SCALE);
    // 保証額と比べるのは、月割りする前の 1 年分
    if (full >= mulDiv(a.cost, scaled(guarantee), SCALE) || revisedRate === 0) return { amount: cap(mulDiv(p.book, scaled(rate) * months, SCALE * 12)), revised: null, how: `始めの価額 × ${rate}${proration}` };
  }
  const base = p.revised ?? p.book;
  return { amount: cap(mulDiv(base, scaled(revisedRate) * months, SCALE * 12)), revised: base, how: `改定取得価額 × ${revisedRate}${proration}` };
}

/** 使い始めた年度に足す、特別償却（第58.31.19節）。形のある資産は 1 円を残す。 */
const extraOf = (a: BkAsset, book: number, ordinary: number): number => Math.max(0, Math.min(specialDepreciation(a, ordinary), book - (intangible(a.kind) ? 0 : 1) - ordinary));

/**
 * その年度の償却を計算する。年度の始まりから 1 年度ずつ進めて求めるので、前の年度の計算と必ずつながる。
 *
 * @param a 資産（{@link assetProblem} が空であること）
 * @param to 年度の終わりの月
 * @param startMonth 会社の年度の始まりの月
 */
export const assetYear = (a: BkAsset, to: string, startMonth: number): BkAssetYear => walk(a, to, startMonth).year;

/** その年度の償却に使った改定取得価額（別表十六(二)の 29）。改定償却率を使っていなければ `null`。 */
export const assetRevised = (a: BkAsset, to: string, startMonth: number): number | null => walk(a, to, startMonth).revised;

function walk(a: BkAsset, to: string, startMonth: number): { year: BkAssetYear; revised: number | null } {
  const from = bkShiftMonth(to, -11);
  const none = (how: string) => ({ year: { opening: 0, added: 0, amount: 0, removed: 0, closing: 0, months: 0, how }, revised: null });
  const service = monthOf(a.serviceOn);
  const off = a.disposal ? monthOf(a.disposal.on) : null;
  const bought = monthOf(a.acquiredOn);
  if (bought > to) return none('まだ買っていない');
  let p: Progress = { book: a.cost, revised: null };
  let year = bkFiscalYear(bought, startMonth);
  if (a.openingMonth && a.openingBook !== null) {
    year = bkFiscalYear(a.openingMonth, startMonth);
    p = { book: a.openingBook, revised: a.method === 'declining' ? revisedBefore(a, year.from, startMonth) : null };
  }
  for (; year.to <= to; year = bkFiscalYear(bkShiftMonth(year.to, 1), startMonth)) {
    const gone = off !== null && off < year.from;
    const added = !a.openingMonth && bought >= year.from && bought <= year.to ? a.cost : 0;
    if (gone) { if (year.to === to) return none('手放した'); continue; }
    const first = service > year.from ? service : year.from;
    const last = off !== null && off < year.to ? off : year.to;
    const months = Math.max(0, monthsIn(first, last));
    let y: { amount: number; revised: number | null; how: string };
    if (service > year.to) y = { amount: 0, revised: p.revised, how: 'まだ使い始めていない' };
    else if (a.method === 'lump3') {
      // 一括償却資産は、使い始めた月にも、途中で手放したことにもかかわらず、3 年で均等（No.5403）
      const n = monthsIn(bkFiscalYear(service, startMonth).from, year.to) / 12;
      y = { amount: n >= 3 ? p.book : Math.min(p.book, mulDiv(a.cost, 12, 36)), revised: null, how: '取得価額 × 12/36' };
    } else if (a.method === 'special' || a.method === 'expense') y = { amount: p.book, revised: null, how: BK_DEP_LABELS[a.method] };
    else y = oneYear(a, p, months, year.to);
    const special = a.incentive && service >= year.from && service <= year.to ? extraOf(a, p.book, y.amount) : 0;
    if (special > 0) y = { ...y, amount: y.amount + special, how: `${y.how} ＋ 特別償却 ${special.toLocaleString('ja-JP')} 円` };
    const removed = off !== null && off >= year.from && off <= year.to && a.method !== 'lump3' ? p.book - y.amount : 0;
    const closing = p.book - y.amount - removed;
    if (year.to === to) return { year: { opening: added > 0 ? 0 : p.book, added, amount: y.amount, ...(special > 0 ? { special } : {}), removed, closing, months: a.method === 'lump3' ? 12 : months, how: y.how }, revised: y.revised };
    p = { book: closing, revised: y.revised };
    if (closing === 0 && a.method !== 'manual') { if (year.to < to) return none('償却が終わった'); }
  }
  return { year: { ...none(from).year, opening: p.book, closing: p.book, how: '' }, revised: null };
}

/** 引き継いだ資産が、その年度より前に改定償却率へ替わっていれば、そのときの価額（買ったときからの計算で求める）。 */
function revisedBefore(a: BkAsset, from: string, startMonth: number): number | null {
  const fresh: BkAsset = { ...a, openingMonth: null, openingBook: null, disposal: null };
  let p: Progress = { book: a.cost, revised: null };
  for (let y = bkFiscalYear(monthOf(a.acquiredOn), startMonth); y.from < from; y = bkFiscalYear(bkShiftMonth(y.to, 1), startMonth)) {
    const service = monthOf(a.serviceOn);
    if (service > y.to) continue;
    const r = oneYear(fresh, p, Math.max(0, monthsIn(service > y.from ? service : y.from, y.to)), y.to);
    p = { book: p.book - r.amount - (service >= y.from ? extraOf(a, p.book, r.amount) : 0), revised: r.revised };
  }
  return p.revised;
}

/** 少額の特例の上限（取得した日で変わる。No.5408）。使えない日なら 0。 */
export const specialLimit = (acquiredOn: string): number => (acquiredOn < '2006-04-01' || acquiredOn > '2029-03-31' ? 0 : acquiredOn >= '2026-04-01' ? 400_000 : 300_000);
/** 少額の特例の、1 年度の合計の上限。 */
export const SPECIAL_YEAR_LIMIT = 3_000_000;

/**
 * 選べる処理を、その年度に費用になる額と一緒に並べる。初めに並ぶものを、画面の初めの選択にする。
 *
 * @param specialLeft 少額の特例の、この年度の残りの枠
 */
export function assetOptions(a: BkAsset, to: string, startMonth: number, specialLeft: number, sole = false): BkAssetOption[] {
  const who = sole ? '人' : '会社';
  const out: BkAssetOption[] = [];
  const at = (method: BkDepMethod, note: string) => {
    const x = { ...a, method };
    if (assetProblem(x) === '') out.push({ method, label: BK_DEP_LABELS[method], thisYear: assetYear(x, to, startMonth).amount, note });
  };
  if (a.kind !== 'land') {
    if (a.cost < 100_000) at('expense', '償却資産税がかからない');
    if (a.cost >= 100_000 && a.cost < specialLimit(a.acquiredOn) && a.cost <= specialLeft) at('special', `${sole ? '青色申告の人だけ（決算書の摘要に「措法28の2」）' : '青色申告・従業員 400 人以下の会社だけ'}。年 300 万円まで（残り ${specialLeft.toLocaleString('ja-JP')} 円）。償却資産税の対象になる`);
    if (a.cost < 200_000) at('lump3', '3 年で費用にする。償却資産税がかからない');
  }
  const usual = statutoryMethod(a.kind, sole);
  at(usual, usual === 'none' ? '土地は償却しない' : `届出をしていない${who}の、ふつうの方法`);
  if (usual === 'declining') at('straight', '定額法の届出をした会社だけ');
  // 個人事業の定率法は、建物など定額法と決まったもの以外で、届け出た人だけ（No.2100）
  else if (sole && statutoryMethod(a.kind) === 'declining') at('declining', '定率法の届出をした人だけ');
  return out;
}
