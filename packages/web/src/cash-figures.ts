/**
 * @file 「お金の予定」の線の図の、目盛りと点の置き場所（仕様書 第58.31.12節）。画面の部品を使わない計算だけを置き、テストで確かめる。
 */

import type { BkCashView } from '@m2office/shared';

type Point = BkCashView['points'][number];

/** 図の縦の範囲と目盛り。0 円は必ず入れる（足りるかどうかを見る図なので）。 */
export function cashScale(points: Point[], line: number | null): { min: number; max: number; ticks: number[] } {
  const low = Math.min(0, ...points.map((p) => p.low));
  const high = Math.max(1, line ?? 0, ...points.map((p) => p.high));
  const rough = (high - low) / 4;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * unit).find((n) => n >= rough)!;
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  return { min, max, ticks: Array.from({ length: Math.round((max - min) / step) + 1 }, (_, n) => min + n * step) };
}

/** 月の初めの位置（横の目盛り）。初めの月は、左の端に置く。 */
export function monthStarts(points: Point[]): { month: string; at: number }[] {
  return points.flatMap((p, n) => (n === 0 || p.on.endsWith('-01') ? [{ month: p.on.slice(0, 7), at: n }] : []));
}

/** 短い額（図の目盛り）。1 万円に満たない端数は出さない。 */
export const shortYen = (n: number): string => (n === 0 ? '0' : Math.abs(n) >= 100_000_000 ? `${Math.round(n / 1_000_000) / 100} 億` : Math.abs(n) >= 10_000 ? `${Math.round(n / 10_000).toLocaleString('ja-JP')} 万` : n.toLocaleString('ja-JP'));
