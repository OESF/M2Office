/**
 * @file 開封すると期限が変わる品（仕様書 第29.8.1節）の、画面での出し方。パソコンの在庫管理の画面とスマホのページで共通に使う。
 *
 * 数は使う単位で出し、内訳を添える（「7 回（開封済み 2 回・未開封 1 バイアル）」）。開封品の期限は時刻まで出す。
 */

import type { InventoryItem, InventoryItemView } from '@m2office/shared';

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * 使える数の内訳（開封済みと未開封）。開封後の期限の無い品目と、開封品が無い品目は `null`。
 *
 * @example openedBreakdown(item) // => '開封済み 2 回・未開封 1 バイアル'
 */
export function openedBreakdown(item: Pick<InventoryItemView, 'openLifeHours' | 'opened' | 'available' | 'unit' | 'packUnit' | 'packSize'>): string | null {
  if (!item.openLifeHours || !item.opened) return null;
  const sealed = round(Math.max(0, item.available - item.opened));
  const sealedText = item.packUnit && item.packSize ? `${round(sealed / item.packSize)} ${item.packUnit}` : `${sealed} ${item.unit}`;
  return `開封済み ${round(item.opened)} ${item.unit}・未開封 ${sealedText}`;
}

/** 開けられるか（開封後の期限があり、ロットと使用期限を使う会社）。 */
export const canOpen = (item: Pick<InventoryItem, 'openLifeHours' | 'status'>, lotsOn: boolean): boolean =>
  lotsOn && !!item.openLifeHours && item.status === 'active';

/** 開封品の期限を短く出す（「12/10 15:00 まで」）。 */
export function openedUntil(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const md = d.toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' });
  const hm = d.toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });
  return `${md} ${hm} まで`;
}

/** 期限が切れているか（時刻で見る）。 */
export const openedExpired = (iso: string | null | undefined): boolean => !!iso && Date.parse(iso) <= Date.now();

/** ISO の日時を、日時の入力欄（`datetime-local`。日本時間）の値にする。 */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 16);
}

/** 日時の入力欄（日本時間）の値を ISO の日時にする。読めなければ `null`。 */
export function fromLocalInput(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  const t = Date.parse(`${v}:00+09:00`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** 開封後の期限の入力（数と単位）を時間にする。空なら `null`。 */
export function lifeHoursOf(value: string, unit: 'day' | 'hour'): number | null {
  if (value.trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(unit === 'day' ? n * 24 : n);
}

/** 時間を、開封後の期限の入力（数と単位）にする。24 の倍数なら日。 */
export function lifeDraftOf(hours: number | null | undefined): { value: string; unit: 'day' | 'hour' } {
  if (!hours) return { value: '', unit: 'day' };
  return hours % 24 === 0 ? { value: String(hours / 24), unit: 'day' } : { value: String(hours), unit: 'hour' };
}
