/**
 * @file スマホで続けて読んだロットの数え方（仕様書 第29.25.2節）。
 *
 * 同じ品目でもロットの違う物を続けて読むことがある。1 つのロットにまとめると、手に取った物と帳簿がずれるので、ロットごとに数える。
 */

/** 読んだロットと、その数。ロットの無いバーコード・名前で選んだときは `lot` が無い。 */
export interface ReadLot {
  lot?: string;
  expiresOn?: string;
  qty: number;
}

/** 合計の数。 */
export const totalOf = (lots: ReadLot[]): number => Math.round(lots.reduce((n, l) => n + l.qty, 0) * 1000) / 1000;

/** もう 1 つ読んだ。同じロットなら 1 つ足し、違うロットなら行を足す。 */
export function addRead(lots: ReadLot[], read: { lot?: string; expiresOn?: string }): ReadLot[] {
  const at = lots.findIndex((l) => (l.lot ?? '') === (read.lot ?? ''));
  if (at >= 0) return lots.map((l, i) => (i === at ? { ...l, qty: l.qty + 1 } : l));
  return [...lots, { ...(read.lot ? { lot: read.lot } : {}), ...(read.expiresOn ? { expiresOn: read.expiresOn } : {}), qty: 1 }];
}

/** 合計を打ち直した。増減は、最後に読んだロットから当てる（足りなければ、その前のロットへ）。 */
export function setTotal(lots: ReadLot[], total: number): ReadLot[] {
  let diff = total - totalOf(lots);
  const out = lots.map((l) => ({ ...l }));
  for (let i = out.length - 1; i >= 0 && diff !== 0; i--) {
    const next = i === 0 ? out[i]!.qty + diff : Math.max(0, out[i]!.qty + diff);
    diff -= next - out[i]!.qty;
    out[i]!.qty = Math.round(next * 1000) / 1000;
  }
  return out.filter((l, i) => l.qty > 0 || i === 0);
}

/** 記録する順（使用期限の近いロットから）。先に近いほうを減らし、「残っています」と誤って伝えないようにする。 */
export const recordOrder = (lots: ReadLot[]): ReadLot[] =>
  lots.filter((l) => l.qty > 0).sort((a, b) => (a.expiresOn ?? '9999').localeCompare(b.expiresOn ?? '9999'));
