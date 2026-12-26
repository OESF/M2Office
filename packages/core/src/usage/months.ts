/**
 * @file AI の利用の月ごとの比べ方（仕様書 第6.6.2節「月ごとの比較」）。
 *
 * 利用状況の画面が出す、月ごとの合計・1 か月の内訳・前の月からの増減を決める。
 * **今月は途中なので、前の月の同じ日の同じ時刻までと比べる。** 1 か月分の合計と比べると、いつも減って見えるため。
 */

import type { AiUsageTotals } from './ai-usage.js';

/** 画面に並べる月の数。記録は 13 か月ほど残るので、いちばん古い月も前の月と比べられる。 */
export const AI_USAGE_MONTHS = 12;

/** 日本の時刻とのずれ（ミリ秒）。 */
const JST = 9 * 3_600_000;

/** ひと月の合計。 */
export interface AiUsageMonth {
  /** 日本の月（`YYYY-MM`）。 */
  month: string;
  costJpy: number;
  calls: number;
}

/** 比べる相手の、前の月の範囲。 */
export interface AiUsagePrevRange {
  month: string;
  from: Date;
  until: Date;
  /** 月の途中までを比べるとき、その日。1 か月分なら `null`。 */
  untilDay: number | null;
  /** 記録が月の途中から始まるとき、その日。月の初めからあれば `null`。 */
  fromDay: number | null;
}

/** 比べる 1 行（用途か人）。 */
export interface AiUsageCompared {
  costJpy: number;
  calls: number;
  /** 前の月の額。比べる月が無ければ `null`。 */
  prevJpy: number | null;
}

/** 1 か月の内訳と、前の月との比較。 */
export interface AiUsageMonthView extends AiUsageMonth {
  /** 今月（`YYYY-MM`）。 */
  current: string;
  /** 選べる月（古い順。記録が始まった月から今月まで、12 か月まで）。 */
  months: AiUsageMonth[];
  prev: (AiUsageMonth & { untilDay: number | null; fromDay: number | null }) | null;
  byPurpose: (AiUsageCompared & { purpose: string })[];
  byUser: (AiUsageCompared & { userId: string | null })[];
}

/** 月を前後にずらす（`shiftMonth('2026-01', -1)` は `2025-12`）。 */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** 日本の時刻での、その月の初め。 */
export function monthStart(month: string): Date {
  return new Date(Date.parse(`${month}-01T00:00:00Z`) - JST);
}

const jstDay = (d: Date) => new Date(d.getTime() + JST).getUTCDate();

/**
 * 記録のある月だけの合計を、選べる月の並びにする（使わなかった月は 0 で埋める）。今月は、使っていなくても必ず入れる。
 *
 * @param rows 記録のある月
 * @param current 今月
 */
export function fillMonths(rows: AiUsageMonth[], current: string): AiUsageMonth[] {
  const oldest = shiftMonth(current, 1 - AI_USAGE_MONTHS);
  const by = new Map(rows.map((r) => [r.month, r]));
  const first = rows.map((r) => r.month).filter((m) => m >= oldest && m <= current).sort()[0] ?? current;
  const out: AiUsageMonth[] = [];
  for (let m = first; m <= current; m = shiftMonth(m, 1)) {
    const r = by.get(m);
    out.push({ month: m, costJpy: r?.costJpy ?? 0, calls: r?.calls ?? 0 });
  }
  return out;
}

/**
 * 比べる前の月の範囲を決める。
 *
 * @param month 見る月
 * @param now いま（見る月が今月なら、前の月も同じだけ進んだところまでにする）
 * @param firstAt いちばん古い記録の時刻
 * @returns 前の月に記録が無ければ `null`（0 円だったとは言えないため）
 */
export function previousRange(month: string, now: Date, firstAt: Date | null): AiUsagePrevRange | null {
  const prev = shiftMonth(month, -1);
  const from = monthStart(prev);
  const start = monthStart(month);
  const inProgress = now < monthStart(shiftMonth(month, 1));
  // 前の月のほうが短いとき（3 月 31 日と 2 月）は、前の月の終わりまで
  const until = inProgress ? new Date(Math.min(start.getTime(), from.getTime() + (now.getTime() - start.getTime()))) : start;
  if (!firstAt || firstAt >= until) return null;
  return {
    month: prev, from, until,
    untilDay: until < start ? jstDay(until) : null,
    fromDay: firstAt > from && jstDay(firstAt) > 1 ? jstDay(firstAt) : null,
  };
}

/**
 * 見る月と前の月の内訳を合わせる。**前の月にだけあったものも、0 円として残す**（使わなくなったことが分かるように）。
 *
 * @param keyOf 同じものを見分ける値
 * @param prev 前の月の内訳。比べる月が無ければ `null`
 * @returns 額の多い順（同じなら前の月の多い順）
 */
export function withPrevious<T extends { costJpy: number; calls: number }>(now: T[], prev: T[] | null, keyOf: (x: T) => string | null): (T & AiUsageCompared)[] {
  const before = new Map((prev ?? []).map((p) => [keyOf(p), p]));
  const rows = now.map((x) => ({ ...x, prevJpy: prev ? before.get(keyOf(x))?.costJpy ?? 0 : null }));
  const seen = new Set(now.map(keyOf));
  for (const p of prev ?? []) if (!seen.has(keyOf(p))) rows.push({ ...p, costJpy: 0, calls: 0, prevJpy: p.costJpy });
  return rows.sort((a, b) => b.costJpy - a.costJpy || (b.prevJpy ?? 0) - (a.prevJpy ?? 0));
}

/** 内訳を合わせて、画面に出す形にする。 */
export function monthView(x: { month: string; current: string; months: AiUsageMonth[]; totals: AiUsageTotals; range: AiUsagePrevRange | null; prevTotals: AiUsageTotals | null }): AiUsageMonthView {
  const { range: r, prevTotals: p } = x;
  return {
    month: x.month, current: x.current, months: x.months, costJpy: x.totals.costJpy, calls: x.totals.calls,
    prev: r && p ? { month: r.month, costJpy: p.costJpy, calls: p.calls, untilDay: r.untilDay, fromDay: r.fromDay } : null,
    byPurpose: withPrevious(x.totals.byPurpose, p?.byPurpose ?? null, (v) => v.purpose),
    byUser: withPrevious(x.totals.byUser, p?.byUser ?? null, (v) => v.userId),
  };
}
