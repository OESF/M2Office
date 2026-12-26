/**
 * @file 利用状況の、前の月からの増減の数え方と表し方（仕様書 第6.6.2節「月ごとの比較」）。
 */

import type { AiUsageView } from './api.js';

/** 円の表し方。 */
export const yen = (v: number) => `${Math.round(v).toLocaleString('ja-JP')} 円`;

/** 増減の表し方（`+20 円`・`−8 円`・`±0 円`）。画面の円の数どうしの差にし、並べた 2 つの数と食い違わないようにする。 */
export function diffOf(now: number, prev: number): number {
  return Math.round(now) - Math.round(prev);
}

/** 増減の文字。 */
export function diffText(d: number): string {
  return `${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d).toLocaleString('ja-JP')} 円`;
}

/** 前の月からの割合（`+20%`）。前の月が 0 円なら割れないので `null`。 */
export function diffRate(now: number, prev: number): string | null {
  const p = Math.round(prev);
  if (p <= 0) return null;
  const r = Math.round((diffOf(now, prev) / p) * 100);
  return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r).toLocaleString('ja-JP')}%`;
}

/** 月の呼び名（`12 月`。今の年でなければ `2025 年 12 月`）。 */
export function monthName(month: string, current: string): string {
  const [y, m] = month.split('-');
  return y === current.slice(0, 4) ? `${Number(m)} 月` : `${y} 年 ${Number(m)} 月`;
}

/** 比べた前の月の呼び名（`11 月 26 日まで`・`10 月 7 日から`）。 */
export function prevName(prev: NonNullable<AiUsageView['prev']>, current: string): string {
  const name = monthName(prev.month, current);
  if (prev.fromDay && prev.untilDay) return `${name} ${prev.fromDay}〜${prev.untilDay} 日`;
  if (prev.fromDay) return `${name} ${prev.fromDay} 日から`;
  return prev.untilDay ? `${name} ${prev.untilDay} 日まで` : name;
}

/**
 * 増えた用途と減った用途を、動きの大きいものから `each` 件ずつ選ぶ。増えた順に並べ、減ったものを後ろに置く。
 */
export function topChanges(rows: AiUsageView['byPurpose'], each = 4): { purpose: string; label: string; diff: number }[] {
  const all = rows.filter((r) => r.prevJpy !== null).map((r) => ({ purpose: r.purpose, label: r.label, diff: diffOf(r.costJpy, r.prevJpy!) }));
  const up = all.filter((r) => r.diff > 0).sort((a, b) => b.diff - a.diff).slice(0, each);
  const down = all.filter((r) => r.diff < 0).sort((a, b) => a.diff - b.diff).slice(0, each);
  return [...up, ...down.reverse()];
}
