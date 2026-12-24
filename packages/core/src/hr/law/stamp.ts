/**
 * @file 法令の表の中身の指紋（仕様書 第59.12.5節）。計算したときの表と、いまの表が同じ中身かを見るために使う。
 */

import { createHash } from 'node:crypto';
import type { PayRun } from '@m2office/shared';
import type { LawBook, LawMeta } from './types.js';

/** 値の指紋（鍵の並びによらない）。 */
export function lawValueHash(v: unknown): string {
  const stable = (x: unknown): unknown => (Array.isArray(x) ? x.map(stable) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, y]) => [k, stable(y)])) : x);
  return createHash('sha256').update(JSON.stringify(stable(v))).digest('hex');
}

const stamps = new WeakMap<object, string>();

/** 表の中身の指紋（版の名前・出典・確認日を除く）。同じ表なら 2 度計算しない。 */
export function lawStamp(t: LawMeta): string {
  const old = stamps.get(t);
  if (old) return old;
  const { version: _v, source: _s, checkedOn: _c, review: _r, ...rest } = t;
  const stamp = lawValueHash(rest);
  stamps.set(t, stamp);
  return stamp;
}

/** 表の効き始め（YYYY-MM-DD。年ごとの表は 1 月 1 日）。日付を持たない表は空。 */
export function lawStart(t: object): string {
  const x = t as { year?: number; effectiveFrom?: string };
  const from = x.effectiveFrom ?? (x.year ? `${x.year}-01-01` : '');
  return from.length === 7 ? `${from}-01` : from;
}

/** 同じ種類の、次の表の効き始め（無ければ空）。 */
function nextStart(book: LawBook, version: string): string {
  const list = Object.values(book).find((l) => (l as LawMeta[]).some((t) => t.version === version)) as LawMeta[] | undefined;
  const own = list?.find((t) => t.version === version);
  return (own && list!.map(lawStart).filter((d) => d > lawStart(own)).sort()[0]) || '';
}

/** 給与の回に残す、計算に使った表の記録。 */
export function lawUsed(book: LawBook, t: LawMeta): PayRun['law'][string] {
  return { version: t.version, source: t.source, reviewed: t.review.status === 'verified', stamp: lawStamp(t), next: nextStart(book, t.version) };
}

/**
 * 計算に使った表のうち、いまは使えないものを返す。いまの表に無い・中身が変わった・計算したあとで、支払日までに効く次の表が入った、のどれか。
 *
 * @param used 回が記録している表（指紋を記録する前の回は、版の名前だけで見る）
 * @param payDate 支払日（YYYY-MM-DD）
 * @returns その版の名前。すべてそのまま使えれば `null`
 * @remarks 次の表を実際に使うかは、計算し直して決める（保険料は前の月の分を引くことがあり、支払日だけでは決まらないため）
 */
export function changedLaw(book: LawBook, used: PayRun['law'], payDate: string): string | null {
  const now = new Map(Object.values(book).flatMap((list) => (list as LawMeta[]).map((t) => [t.version, t] as const)));
  for (const u of Object.values(used)) {
    const t = now.get(u.version);
    if (!t || (u.stamp && lawStamp(t) !== u.stamp)) return u.version;
    const next = u.next === undefined ? '' : nextStart(book, u.version);
    if (next && next !== u.next && next <= payDate) return u.version;
  }
  return null;
}
