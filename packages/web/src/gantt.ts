/**
 * @file ガントチャートの並べ方（仕様書 第62.10節）。日付の幅・行の順・棒の位置を決める。描くのは `Projects.tsx`。
 *
 * 日付の計算（つながり・遅れ）はサーバーのプログラムが済ませている。ここは受け取った日付を、横の位置に直すだけにする。
 */

/** 並べる作業 1 つ。 */
export interface GanttItem {
  id: string;
  kind: 'task' | 'milestone';
  parentId: string | null;
  sort: number;
  startOn: string | null;
  dueOn: string | null;
  forecastOn: string | null;
}

/** 行 1 つ。位置は日の数（左端の日を 0 とする）。 */
export interface GanttRow<T extends GanttItem> {
  item: T;
  depth: 0 | 1;
  /** 計画の棒（日付が無ければ `null`）。 */
  start: number | null;
  end: number | null;
  /** 終わる見込みが期日より遅いとき、はみ出す分の終わり。 */
  lateEnd: number | null;
}

/** 並べた結果。 */
export interface GanttLayout<T extends GanttItem> {
  from: string;
  days: number;
  rows: GanttRow<T>[];
  /** 今日・プロジェクトの期日の位置（範囲の外なら `null`）。 */
  today: number | null;
  due: number | null;
}

/** 長すぎる計画で描く日の上限（2 年）。 */
const MAX_DAYS = 730;

const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const shift = (d: string, n: number) => new Date(ms(d) + n * 86_400_000).toISOString().slice(0, 10);
/** 日付を n 日ずらす（ガントの棒を動かしたとき）。 */
export const shiftDay = (d: string, n: number) => shift(d, n);
/** a から b までの日の数。 */
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / 86_400_000);

/**
 * 作業を、親の下に小さな作業が続く順に並べ、横の位置を決める。
 *
 * @param projectDue プロジェクトの期日（範囲に入れる）
 * @param today 今日（範囲に入れる）
 */
export function ganttLayout<T extends GanttItem>(items: T[], projectDue: string | null, today: string): GanttLayout<T> {
  const dates = [today, projectDue, ...items.flatMap((t) => [t.startOn, t.dueOn, t.forecastOn])].filter((d): d is string => !!d).sort();
  const from = shift(dates[0]!, -1);
  const last = shift(dates.at(-1)!, 2);
  const days = Math.min(Math.max(daysBetween(from, last) + 1, 14), MAX_DAYS);
  const pos = (d: string | null) => (d ? Math.min(Math.max(daysBetween(from, d), 0), days) : null);
  const bySort = (a: T, b: T) => a.sort - b.sort;
  const top = items.filter((t) => !t.parentId || !items.some((p) => p.id === t.parentId)).sort(bySort);
  const ordered: { item: T; depth: 0 | 1 }[] = [];
  for (const t of top) {
    ordered.push({ item: t, depth: 0 });
    for (const c of items.filter((x) => x.parentId === t.id).sort(bySort)) ordered.push({ item: c, depth: 1 });
  }
  const rows = ordered.map(({ item, depth }) => {
    const start = pos(item.startOn ?? item.dueOn);
    const end = item.dueOn ? pos(item.dueOn)! + 1 : start === null ? null : start + 1;
    const late = item.forecastOn && item.dueOn && item.forecastOn > item.dueOn ? pos(item.forecastOn)! + 1 : null;
    return { item, depth, start, end, lateEnd: late };
  });
  const inRange = (d: string | null) => (d && d >= from && daysBetween(from, d) < days ? daysBetween(from, d) : null);
  return { from, days, rows, today: inRange(today), due: inRange(projectDue) };
}

/** ガントの縮め方。 */
export type GanttZoom = 'day' | 'week' | 'month';

/** 1 日の幅（px）。日は日付を読める幅、週は数か月、月は 1 年を見渡せる幅にする。 */
export function ganttDayWidth(zoom: GanttZoom): number {
  return zoom === 'day' ? 22 : zoom === 'week' ? 9 : 3;
}

/** 範囲の長さに合う、はじめの縮め方。 */
export function ganttZoomFor(days: number): GanttZoom {
  return days > 120 ? 'month' : days > 45 ? 'week' : 'day';
}

/** 範囲の日付（左から）。 */
export function ganttDays(from: string, days: number): string[] {
  return Array.from({ length: days }, (_, i) => shift(from, i));
}
