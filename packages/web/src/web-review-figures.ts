/**
 * @file Webの分析の図のための計算（仕様書 第34.22節）。どこから来たかの束ね方・縦の目盛り・折れ線の切れ目を、画面から分けて確かめられるようにしたもの。
 */

import type { WebReviewEvent } from '@m2office/shared';

/** どこから来たかの束。色は束ごとに決めておき、順位や月が変わっても同じ色にする。 */
export type SourceGroup = 'search' | 'direct' | 'sns' | 'referral' | 'maps' | 'ads' | 'other';

/** 束の並び（図の左から）と呼び方。隣り合う色が見分けられる順にしてある。 */
export const SOURCE_GROUPS: readonly { id: SourceGroup; label: string }[] = [
  { id: 'search', label: '検索' }, { id: 'direct', label: '直接' }, { id: 'sns', label: 'SNS' }, { id: 'referral', label: 'ほかのサイト' },
  { id: 'maps', label: '地図' }, { id: 'ads', label: '広告' }, { id: 'other', label: 'そのほか' },
];

/** アナリティクスの分け方の名前から、束を決める。 */
function groupOf(label: string): SourceGroup {
  if (label.includes('広告')) return 'ads';
  if (label.startsWith('直接')) return 'direct';
  return SOURCE_GROUPS.find((g) => g.label === label)?.id ?? 'other';
}

/** どこから来たかを束ね、割合を付ける（無い束は出さない）。 */
export function groupSources(sources: { label: string; sessions: number }[]): { id: SourceGroup; label: string; sessions: number; share: number }[] {
  const total = sources.reduce((n, s) => n + s.sessions, 0);
  if (total <= 0) return [];
  return SOURCE_GROUPS.flatMap((g) => {
    const sessions = sources.filter((s) => groupOf(s.label) === g.id).reduce((n, s) => n + s.sessions, 0);
    return sessions > 0 ? [{ ...g, sessions, share: sessions / total }] : [];
  });
}

/** 割合の書き方。1% に満たなければ「1% 未満」とし、0% と書かない。 */
export const shareText = (share: number) => (share < 0.01 ? '1% 未満' : `${Math.round(share * 100)}%`);

/** 縦の目盛りの上（いちばん大きい値が収まる、切りのよい偶数。半分の目盛りも整数になる）。 */
export function trendTop(max: number): number {
  if (max <= 2) return 2;
  const mag = 10 ** Math.floor(Math.log10(max));
  return [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].map((m) => Math.round(m * mag)).find((v) => v >= max && v % 2 === 0) ?? 10 * mag;
}

/** 折れ線を、数字の無い月で切り分ける（無い月をまたいで結ばない）。 */
export function lineSegments(values: (number | null)[]): { i: number; v: number }[][] {
  const out: { i: number; v: number }[][] = [];
  let open: { i: number; v: number }[] | null = null;
  values.forEach((v, i) => {
    if (v === null) { open = null; return; }
    if (!open) { open = []; out.push(open); }
    open.push({ i, v });
  });
  return out;
}

/** サイトにしたことを、月ごとにまとめる（`2026-08` → その月のもの）。 */
export function eventsByMonth(events: WebReviewEvent[]): Map<string, WebReviewEvent[]> {
  const out = new Map<string, WebReviewEvent[]>();
  for (const e of events) out.set(e.date.slice(0, 7), [...(out.get(e.date.slice(0, 7)) ?? []), e]);
  return out;
}
