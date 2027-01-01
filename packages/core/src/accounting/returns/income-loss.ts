/**
 * @file 青色申告の赤字を、次の 3 年に繰り越す計算と、前の年に戻したときの目安（仕様書 第61.22.3節、ADR-0240）。申告書の第四表の欄の値を作る。副作用を持たない。
 *
 * 扱うのは、事業の赤字（損益通算の後に残る純損失）だけ。山林・譲渡・災害の赤字は、答えの「当てはまるもの」で先に止める。
 * 欄の値は、第四表の番号（`67`・`81`・`82`・`93`）と、年ごとの 3 つの列で持つ。`loss3` は 3 年前・`loss2` は 2 年前・`loss1` は前の年。
 */

import type { BkIncomeFiled, BkIncomeLoss } from '@m2office/shared';
import type { IncomeTaxRules } from '../law/income-tax-2026.js';

/** 赤字を繰り越せる年数。 */
export const LOSS_YEARS = 3;

/** 赤字の計算の結果。 */
export interface LossResult {
  /** 前の年から繰り越した赤字を、いくら引いたか（古い年から） */
  used: number;
  /** 次の年に繰り越す額（古い年から）。今年の赤字もここに入る */
  next: BkIncomeLoss[];
  /** 第四表を出す年か（今年が赤字か、前の年からの赤字を引くと所得が残らない年） */
  sheet: boolean;
  /** 第四表と、年ごとの列の値 */
  boxes: Record<string, number>;
}

/**
 * 赤字を引き、次の年に残す額を出す。
 *
 * @param total 損益通算の後の所得の合計（マイナスは赤字）
 * @param blue 今年が青色申告か（白色の年の赤字は繰り越せない。前の青色の年の赤字は、白色の年の所得からも引ける）
 */
export function carryLoss(total: number, list: readonly BkIncomeLoss[], year: number, blue: boolean): LossResult {
  let rest = Math.max(0, total);
  const boxes: Record<string, number> = {};
  const next: BkIncomeLoss[] = [];
  let [used, all] = [0, 0];
  for (const ago of [3, 2, 1]) {
    const before = list.filter((l) => l.year === year - ago).reduce((n, l) => n + l.amount, 0);
    if (before <= 0) continue;
    const use = Math.min(before, rest);
    rest -= use; used += use; all += before;
    boxes[`loss${ago}`] = before;
    if (use > 0) boxes[`used${ago}`] = use;
    if (ago < LOSS_YEARS && before > use) { boxes[`next${ago}`] = before - use; next.push({ year: year - ago, amount: before - use }); }
  }
  if (total < 0 && blue) { boxes['next0'] = -total; next.push({ year, amount: -total }); }
  return { used, next, sheet: total < 0 || all > Math.max(0, total), boxes };
}

/** 出した申告書の控えから、次の年に引き継ぐ赤字を読む。 */
export function lossesAfter(filed: BkIncomeFiled, year: number): BkIncomeLoss[] {
  return [2, 1, 0].map((ago) => ({ year: year - ago, amount: filed.boxes[`next${ago}`] ?? 0 })).filter((l) => l.amount > 0);
}

const taxOf = (law: IncomeTaxRules, taxable: number): number => { const b = law.rates.find((x) => x.max === null || taxable <= x.max)!; return Math.max(0, Math.round((taxable * b.percent) / 100) - b.deduction); };

/**
 * 今年の赤字を前の年に戻したとき（繰戻し）に、戻る所得税の目安。前の年も青色申告で、税金を納めていたときだけ。
 *
 * @param law 前の年分の決まり
 * @param boxes 前の年に出した申告書の欄の値
 * @returns 戻る額（復興特別所得税は戻らない）。計算できなければ 0
 */
export function carryBack(law: IncomeTaxRules, boxes: Record<string, number>, loss: number): number {
  const taxable = boxes['31'] ?? 0;
  if (!(boxes['59']! > 0) || taxable === 0) return 0;
  const less = Math.floor(Math.max(0, taxable - loss) / 1000) * 1000;
  return Math.min(boxes['44'] ?? 0, taxOf(law, taxable) - taxOf(law, less));
}

/** 繰戻しの目安と、どちらが得かの伝え方。 */
export const backText = (amount: number, day: string): string =>
  `赤字を前の年に戻して、前の年の所得税から約 ${amount.toLocaleString('ja-JP')} 円を返してもらう方法もあります。次の年のもうけが前の年と同じくらいなら、減る税金はほぼ同じで、戻す方が早く手元に入ります。次の年のもうけが大きく増えそうなら、繰り越す方が得です。戻した赤字は、所得税では繰り越せません。請求書は M2Office では作れないので、${day}までに、国税庁の様式で申告書と一緒に出してください`;
