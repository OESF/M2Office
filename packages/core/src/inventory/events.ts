/**
 * @file 会社の行事と休業を、在庫の見込みに入れる計算（仕様書 第29.25.4節、ADR-0241）。
 *
 * 推論を使わない決まった計算にする。行事の日だけを別の倍率で数え、休業の日は 0 と数える。
 * 「ふだんの速さ」は、行事と休業の日を除いた新しい 28 日の使用から出す。除いた分だけ前の日へさかのぼるので、行事の無い品目では過去 4 週の平均と同じになる。
 * 実際の倍率は「行事の日の使用 ÷ ふだんの使用なら、その日に使うはずの数」。見込みを出すときと同じ数え方で割るので、前の倍率を次の行事にそのまま使える。
 */

import type { InventoryItem } from '@m2office/shared';
import { HORIZON_DAYS, periodLabel, USAGE_DAYS, WEEKDAY_WEEKS, type EventMark, type ItemSpecial } from './forecast.js';
import type { EventItemRecord, EventRecord, InventoryStore, UsageFilter } from './store.js';

/** ふだんの日を探して、さかのぼる上限（日）。 */
export const EVENT_LOOKBACK_DAYS = WEEKDAY_WEEKS * 7;
/** ふだんの日がこれより少ない品目は、行事を分けて数えない（長い行事の途中など。ふだんの速さが分からないため）。 */
export const NORMAL_MIN_DAYS = 7;
/** 実際の倍率の上限（ふだんほとんど使わない品目で、桁の違う数を出さないため）。 */
export const ACTUAL_FACTOR_MAX = 30;
/** 行事の間とふだんの 4 週の使用を足して、これより少ない品目は、実際の倍率を出さない（1 つ出ただけで大きな倍率にしないため）。 */
export const ACTUAL_MIN_QTY = 5;
/** 前の行事を探して、さかのぼる上限（日）。去年の同じ時期の行事を含む。 */
export const EVENT_KEEP_DAYS = 800;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** 日付（YYYY-MM-DD）に日数を足す。 */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** 日本時間のその日の始まり（ISO 8601）。 */
const startOf = (day: string) => new Date(Date.parse(`${day}T00:00:00+09:00`)).toISOString();

/** 期間の中の日。 */
export function daysOf(e: Pick<EventRecord, 'startDate' | 'endDate'>): string[] {
  const out: string[] = [];
  for (let d = e.startDate; d <= e.endDate && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** 見込みに効く行事か（中止と、物の出方に関わらないお知らせを除く）。 */
export const isLive = (e: Pick<EventRecord, 'status' | 'kind'>): boolean => e.status === 'active' && e.kind !== 'none';

/** 行事に関わる品目の見立て。関わらない品目と、人が「関係ない」と言った品目は `undefined`。 */
export function eventItem(e: EventRecord, itemId: string): EventItemRecord | undefined {
  return e.items.find((i) => i.itemId === itemId && !i.excluded && i.factor !== null);
}

/** 発注の数に入れる倍率か。初めての行事で推論が選んだだけの品目（`guess`）は、知らせるだけで数に入れない（Q-781）。 */
export const isCounted = (i: Pick<EventItemRecord, 'basis'>): boolean => i.basis !== 'guess';

/** 初めての行事で、多く出るかもしれないと知らせるだけの品目の ID。 */
export const maybeItems = (e: EventRecord): string[] => e.items.filter((i) => !i.excluded && i.factor !== null && !isCounted(i)).map((i) => i.itemId);

/** 倍率の根拠の言い方（「去年の実績」「前回（10/5〜7）の実績」「初めての行事の見立て。発注の数には入れていない」「聞いた倍率」）。 */
export function basisLabel(e: Pick<EventRecord, 'startDate' | 'sameAs'>, basis: EventItemRecord['basis'], events: EventRecord[]): string {
  if (basis === 'told') return '聞いた倍率';
  const prev = basis === 'past' ? events.find((x) => x.id === e.sameAs) : undefined;
  if (basis === 'guess') return '初めての行事の見立て。発注の数には入れていない';
  if (!prev) return '前回の実績';
  const gap = (Date.parse(`${e.startDate}T00:00:00Z`) - Date.parse(`${prev.startDate}T00:00:00Z`)) / 86_400_000;
  return gap >= 300 && gap <= 430 ? '去年の実績' : `前回（${periodLabel(prev.startDate, prev.endDate)}）の実績`;
}

/** 倍率の言い方（小数第 1 位まで）。 */
export const factorText = (n: number): string => `${Math.round(n * 10) / 10} 倍`;

/** 数えない日の組ごとに、品目をまとめる（同じ組の品目は、1 度の問い合わせで合計できる）。 */
function groupBy(itemIds: string[], skipOf: (itemId: string) => Set<string>): { skip: Set<string>; itemIds: string[] }[] {
  const groups = new Map<string, { skip: Set<string>; itemIds: string[] }>();
  for (const id of itemIds) {
    const skip = skipOf(id);
    const key = [...skip].sort().join(',');
    const g = groups.get(key) ?? { skip, itemIds: [] };
    g.itemIds.push(id);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/**
 * 行事と休業の日（過去の使用から外す日）。休業はすべての品目、行事はそれに関わる品目だけ。
 *
 * 数に入れない見立ての品目は、行事が終わって実際の倍率を出すまで外さない（行事の途中で増えた分を、見込みから落とさないため）。
 * @param from 見る期間の始め（この日から）
 * @param to 見る期間の終わり（この日まで）
 */
export function skipDaysOf(events: EventRecord[], from: string, to: string): (itemId: string) => Set<string> {
  const near = events.filter((e) => isLive(e) && e.startDate <= to && e.endDate >= from);
  const closed = near.filter((e) => e.kind === 'closure').flatMap(daysOf).filter((d) => d >= from && d <= to);
  const days = near.filter((e) => e.kind === 'event').map((e) => ({ e, days: daysOf(e).filter((d) => d >= from && d <= to) }));
  return (itemId) => new Set([...closed, ...days.filter(({ e }) => { const i = eventItem(e, itemId); return i && (isCounted(i) || e.measuredAt !== null); }).flatMap((x) => x.days)]);
}

/** ふだんの速さを出すための日。 */
export interface NormalWindow {
  /** 見る期間の始め（YYYY-MM-DD）。 */
  since: string;
  /** そのうちの、ふだんの日の数（28 日まで）と、営業日の数。 */
  days: number;
  openDays: number;
  /** 見る期間の中で、数えない日（`day` を含む）。 */
  skipDays: string[];
}

/**
 * `day` の前の日から、行事と休業を除いて 28 日を集める。
 *
 * @param isOpen 会社の営業日か（営業する曜日と祝日）
 * @returns ふだんの日が少なすぎれば `null`
 */
export function normalWindow(day: string, skip: Set<string>, isOpen: (day: string) => boolean): NormalWindow | null {
  const out: NormalWindow = { since: day, days: 0, openDays: 0, skipDays: skip.has(day) ? [day] : [] };
  const skipped: string[] = [];
  for (let k = 1; k <= EVENT_LOOKBACK_DAYS && out.days < USAGE_DAYS; k++) {
    const d = addDays(day, -k);
    if (skip.has(d)) { skipped.push(d); continue; }
    out.days++;
    if (isOpen(d)) out.openDays++;
    out.since = d;
  }
  if (out.days < NORMAL_MIN_DAYS) return null;
  out.skipDays.push(...skipped.filter((d) => d > out.since));
  return out;
}

/** 品目のふだんの使用。 */
export interface NormalUse extends NormalWindow { used: number }

/**
 * 品目ごとの、ふだんの使用を数える。
 *
 * @param day この日より前の、ふだんの 28 日を見る
 * @param until 使用を数える終わり（ISO 8601。この時刻の前まで）
 * @returns ふだんの日が少なすぎる品目は入らない
 */
export async function normalUse(
  store: InventoryStore, tenantId: string, itemIds: string[], skipOf: (itemId: string) => Set<string>, day: string, until: string, isOpen: (day: string) => boolean,
): Promise<Map<string, NormalUse>> {
  const out = new Map<string, NormalUse>();
  await Promise.all(groupBy(itemIds, skipOf).map(async (g) => {
    const w = normalWindow(day, g.skip, isOpen);
    if (!w) return;
    const used = await store.usageByItem(tenantId, startOf(w.since), until, { skipDays: w.skipDays, itemIds: g.itemIds });
    for (const id of g.itemIds) out.set(id, { ...w, used: used.get(id) ?? 0 });
  }));
  return out;
}

/**
 * 期間の使用を、行事と休業の日を除いて、4 週あたりにそろえる（去年の伸びと、前の 4 週との比べ）。
 *
 * @param from 期間の始め（YYYY-MM-DD）。ここから 28 日
 * @returns ふだんの日が少なすぎる品目は入らない
 */
export async function normalUseIn(store: InventoryStore, tenantId: string, itemIds: string[], events: EventRecord[], from: string): Promise<Map<string, number>> {
  const to = addDays(from, USAGE_DAYS - 1);
  const out = new Map<string, number>();
  await Promise.all(groupBy(itemIds, skipDaysOf(events, from, to)).map(async (g) => {
    const days = USAGE_DAYS - g.skip.size;
    if (days < NORMAL_MIN_DAYS) return;
    const used = await store.usageByItem(tenantId, startOf(from), startOf(addDays(to, 1)), { skipDays: [...g.skip], itemIds: g.itemIds });
    for (const id of g.itemIds) out.set(id, ((used.get(id) ?? 0) / days) * USAGE_DAYS);
  }));
  return out;
}

/** 品目ごとの曜日の使用を、行事と休業の日を除いて数える（第29.14.3節の重みの材料）。 */
export async function normalWeekdays(
  store: InventoryStore, tenantId: string, itemIds: string[], events: EventRecord[], today: string,
): Promise<{ rows: Awaited<ReturnType<InventoryStore['weekdayUsage']>>; countsOf: (itemId: string) => number[] }> {
  const from = addDays(today, -EVENT_LOOKBACK_DAYS);
  const counts = new Map<string, number[]>();
  const rows = (await Promise.all(groupBy(itemIds, skipDaysOf(events, from, today)).map(async (g) => {
    // 曜日ごとの、数えた日の数。除いた日のある曜日が、少なく見えないようにする
    const n = Array.from({ length: 7 }, () => 0);
    for (let d = from; d < today; d = addDays(d, 1)) if (!g.skip.has(d)) n[new Date(`${d}T00:00:00Z`).getUTCDay()]!++;
    for (const id of g.itemIds) counts.set(id, n);
    const filter: UsageFilter = { skipDays: [...g.skip], itemIds: g.itemIds };
    return store.weekdayUsage(tenantId, startOf(from), filter);
  }))).flat();
  return { rows, countsOf: (itemId) => counts.get(itemId) ?? Array.from({ length: 7 }, () => WEEKDAY_WEEKS) };
}

/** 品目 1 つの、行事と休業の効き方を組み立てる材料。 */
export interface EventOutlook {
  events: EventRecord[];
  today: string;
  isOpen: (day: string) => boolean;
  /** 品目のふだんの使用（外す日のある品目だけ）。 */
  normal: Map<string, NormalUse>;
}

/**
 * 品目 1 つの、先の日ごとの倍率と、ふだんの日の数を出す。
 *
 * @returns 行事も休業も効かない品目は `undefined`（いままでの計算のまま）
 */
export function specialOf(o: EventOutlook, itemId: string): ItemSpecial | undefined {
  const last = addDays(o.today, HORIZON_DAYS);
  const ahead = o.events.filter((e) => isLive(e) && e.endDate > o.today && e.startDate <= last);
  const normal = o.normal.get(itemId);
  const skipped = skipDaysOf(o.events, addDays(o.today, -EVENT_LOOKBACK_DAYS), o.today)(itemId);
  // 外す日があるのに、ふだんの日が足りない品目は、行事を分けずに、いままでどおり過去 4 週で数える
  const usable = skipped.size === 0 || !!normal;
  const times: (number | null)[] = Array.from({ length: HORIZON_DAYS }, () => null);
  const marks: EventMark[] = [];
  const k = (d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${o.today}T00:00:00Z`)) / 86_400_000) - 1;
  for (const e of ahead.filter((x) => x.kind === 'event')) {
    const item = eventItem(e, itemId);
    if (!item) continue;
    if (!isCounted(item)) {
      marks.push({
        id: e.id, name: e.name, startDate: e.startDate, endDate: e.endDate, factor: 1, from: k(e.startDate), to: k(e.endDate), hint: true,
        text: `${e.name}（${periodLabel(e.startDate, e.endDate)}）で多く出るかもしれない（初めての行事なので、この数には入れていない）`,
      });
      continue;
    }
    if (!usable) continue;
    // 行事が重なる日は、大きいほうの倍率（掛け合わせない）
    for (const d of daysOf(e)) { const i = k(d); if (i >= 0 && i < HORIZON_DAYS) times[i] = Math.max(times[i] ?? 0, item.factor!); }
    marks.push({
      id: e.id, name: e.name, startDate: e.startDate, endDate: e.endDate, factor: item.factor!, from: k(e.startDate), to: k(e.endDate),
      text: `${e.name} ${periodLabel(e.startDate, e.endDate)} は ${factorText(item.factor!)}（${basisLabel(e, item.basis, o.events)}）`,
    });
  }
  for (const e of ahead.filter((x) => x.kind === 'closure')) {
    for (const d of daysOf(e)) { const i = k(d); if (i >= 0 && i < HORIZON_DAYS) times[i] = 0; }
    marks.push({ id: e.id, name: '休業', startDate: e.startDate, endDate: e.endDate, factor: 0, from: k(e.startDate), to: k(e.endDate), text: `${periodLabel(e.startDate, e.endDate)} は休業` });
  }
  if (marks.length === 0 && !normal) return undefined;
  marks.sort((a, b) => a.startDate.localeCompare(b.startDate));
  return { ...(normal ? { days: normal.days, openDays: normal.openDays } : {}), times, marks };
}

/**
 * 終わった行事の、品目ごとの実際の倍率を記録から計算する。
 *
 * @param event 終わった行事
 * @param events ふだんの使用から外す、ほかの行事と休業
 * @returns 行事の前の 4 週より前から使っていた品目だけ（使い始めたばかりの品目は、ふだんの速さが小さく出るため）
 * @remarks 推論を使わない。曜日の波のある品目は、行事の日の曜日の量で割る
 */
export async function measureEvent(
  store: InventoryStore, tenantId: string, event: Pick<EventRecord, 'id' | 'startDate' | 'endDate'>, events: EventRecord[],
  items: Pick<InventoryItem, 'id' | 'forecast'>[], isOpen: (day: string) => boolean,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const start = event.startDate;
  const closed = new Set(events.filter((e) => isLive(e) && e.kind === 'closure').flatMap(daysOf));
  const days = daysOf(event).filter((d) => !closed.has(d));
  const ids = items.map((i) => i.id);
  if (days.length === 0 || ids.length === 0) return out;
  const skip = skipDaysOf(events, addDays(start, -EVENT_LOOKBACK_DAYS), start);
  const [during, normal] = await Promise.all([
    store.usageByItem(tenantId, startOf(start), startOf(addDays(event.endDate, 1)), { skipDays: [...closed].filter((d) => d >= start && d <= event.endDate), itemIds: ids }),
    normalUse(store, tenantId, ids, skip, start, startOf(start), isOpen),
  ]);
  const earliest = [...normal.values()].map((n) => n.since).sort()[0];
  if (!earliest) return out;
  const before = await store.usageByItem(tenantId, startOf(addDays(earliest, -EVENT_LOOKBACK_DAYS)), startOf(earliest), { itemIds: ids });
  for (const i of items) {
    const n = normal.get(i.id);
    if (!n || n.used <= 0 || n.used + (during.get(i.id) ?? 0) < ACTUAL_MIN_QTY || !(before.get(i.id)! > 0)) continue;
    const weights = i.forecast?.weekdays?.length === 7 ? i.forecast.weekdays : null;
    const expected = weights
      ? days.reduce((a, d) => a + (n.used / Math.max(1, n.openDays)) * (isOpen(d) ? weights[new Date(`${d}T00:00:00Z`).getUTCDay()]! : 1), 0)
      : (n.used / n.days) * days.length;
    if (expected > 0) out.set(i.id, Math.min(ACTUAL_FACTOR_MAX, round2((during.get(i.id) ?? 0) / expected)));
  }
  return out;
}
