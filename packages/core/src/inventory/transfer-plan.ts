/**
 * @file 拠点の間の移動の案（仕様書 第29.25.3節、ADR-0241）。足りない倉庫へ、余っている倉庫から何をいくつ移せばよいかを出す。
 *
 * 推論を使わない決まった計算にする（同じ記録からは同じ答えを出す）。拠点は場所の 1 段目（倉庫）。
 * 使う速さは会社の全体の見張りと同じ数え方（`usePace`）で、倉庫ごとの出庫から出す。
 * 1 日ずつ使用期限の近いロットから使う見立てをして、**移した後に渡した側が足りなくならないこと**と、
 * **受け取った側で新しく捨てる分が出ないこと**を、案の 1 つごとに確かめる。
 */

import type { InventoryItemView, InventorySettings } from '@m2office/shared';
import { COVER_DAYS, daysBetween, HORIZON_DAYS, usePace, type ForecastCalendar, type ItemSpecial, type UsePace } from './forecast.js';

/** この日数もたない倉庫を、足りないとみなす。 */
export const TRANSFER_SHORT_DAYS = 7;
/** 使用のうち、倉庫のはっきりしない分がこの割合を超える品目は、移動の案を出さない。 */
export const TRANSFER_UNSURE_MAX = 0.2;

/** 倉庫に残っているロット 1 つ。 */
export interface TransferStock {
  locationId: string;
  warehouse: string;
  lotId: string | null;
  lot: string | null;
  expiresOn: string | null;
  qty: number;
  /** 開封品か（数には入れるが、移さない）。 */
  opened: boolean;
}

/** 案の中の、動かすロット。 */
export interface TransferPart {
  locationId: string;
  lotId: string | null;
  lot: string | null;
  expiresOn: string | null;
  qty: number;
}

/** 移動の案の 1 行（品目 1 つ）。 */
export interface TransferLine {
  itemId: string;
  name: string;
  unit: string;
  packUnit: string;
  packSize: number | null;
  /** 移す数（使う単位）。 */
  qty: number;
  /** 理由（1 行）。 */
  reason: string;
  parts: TransferPart[];
}

/** 渡す倉庫と受け取る倉庫の組ごとの案。 */
export interface TransferGroup {
  from: string;
  to: string;
  lines: TransferLine[];
}

/** 品目 1 つの案を出すための材料。 */
export interface TransferItemInput {
  item: InventoryItemView;
  /** 使っている倉庫の名前。 */
  warehouses: string[];
  /** 倉庫ごとの、過去 4 週の使用（`unsure` は倉庫のはっきりしない分）。 */
  usage: { warehouse: string; used: number; unsure: number }[];
  stock: TransferStock[];
  /** 入荷日数（品目 → 仕入先 → 会社の既定）。 */
  leadDays: number;
  /** その倉庫の組を「移さない」にしているか。 */
  skipped: (from: string, to: string) => boolean;
  settings: InventorySettings;
  today: string;
  calendar?: ForecastCalendar;
  /** 会社の行事と休業の効き方（第29.25.4節）。効かない品目には渡さない。 */
  special?: ItemSpecial;
}

/** 計算の途中のロット。`life` は明日から使える日数（期限が無ければ無限）。 */
interface Lot extends TransferStock { life: number }

const EPS = 1e-6;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const sum = (lots: Lot[]) => round3(lots.reduce((a, l) => a + l.qty, 0));

/** 使用期限の近いロットから使っていく見立て。`unmet` は `days` 日のうちに足りない数、`waste` は期限までに使い切れない数。 */
function simulate(lots: Lot[], pace: UsePace, days: number): { unmet: number; waste: Map<Lot, number>; wasted: number } {
  const order = lots.filter((l) => l.qty > 0 && l.life > 0).sort((a, b) => a.life - b.life);
  const rest = order.map((l) => l.qty);
  let unmet = 0;
  for (let k = 0; k < days; k++) {
    let need = pace.on(k);
    for (let i = 0; i < order.length && need > EPS; i++) {
      if (order[i]!.life <= k || rest[i]! <= 0) continue;
      const take = Math.min(rest[i]!, need);
      rest[i]! -= take;
      need -= take;
    }
    unmet += Math.max(0, need);
  }
  const waste = new Map<Lot, number>();
  let wasted = 0;
  order.forEach((l, i) => {
    if (l.life > days || rest[i]! <= EPS) return;
    waste.set(l, rest[i]!);
    wasted += rest[i]!;
  });
  return { unmet, waste, wasted };
}

/** 条件を満たすいちばん大きい整数（大きいほど満たしにくい条件）。1 も満たさなければ 0。 */
function largest(max: number, ok: (n: number) => boolean): number {
  let lo = 0;
  let hi = Math.floor(max + EPS);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ok(mid)) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/**
 * 品目 1 つの移動の案を出す。
 *
 * @returns 渡す倉庫と受け取る倉庫の組ごとの 1 行。案が無ければ空
 * @remarks 数は整数にする。使用のうち倉庫のはっきりしない分が 2 割を超える品目は、案を出さない
 */
export function planTransfers(input: TransferItemInput): { from: string; to: string; line: TransferLine }[] {
  const { item, warehouses, today } = input;
  const used = input.usage.reduce((a, u) => a + u.used, 0);
  const unsure = input.usage.reduce((a, u) => a + u.unsure, 0);
  if (item.status !== 'active' || warehouses.length < 2 || used <= 0 || unsure > used * TRANSFER_UNSURE_MAX + EPS) return [];
  const lots = new Map<string, Lot[]>(warehouses.map((w) => [w, []]));
  for (const s of input.stock) lots.get(s.warehouse)?.push({ ...s, life: s.expiresOn ? daysBetween(today, s.expiresOn) : Infinity });
  const pace = new Map(warehouses.map((w) => [w, usePace(item, input.usage.find((u) => u.warehouse === w)?.used ?? 0, input.settings, input.calendar, input.special)]));
  const keepDays = input.leadDays + COVER_DAYS;
  const usable = (w: string) => sum(lots.get(w)!.filter((l) => l.life > 0));
  /** 渡せる数。入荷日数＋14 日に使う分と、会社の取り置きの全部を残す。 */
  const spare = (w: string) => usable(w) - Math.max(0, item.reserved) - pace.get(w)!.within(keepDays);
  const out = new Map<string, { from: string; to: string; parts: TransferPart[]; reasons: string[] }>();

  /** `from` から `to` へ 1 つのロットを `n` だけ移した後の姿で、どちらも前より悪くならないか。 */
  const harmless = (from: string, to: string, lot: Lot, n: number): boolean => {
    const a = lots.get(from)!;
    const b = lots.get(to)!;
    const after = a.map((l) => (l === lot ? { ...l, qty: l.qty - n } : l));
    return simulate(after, pace.get(from)!, keepDays).unmet <= simulate(a, pace.get(from)!, keepDays).unmet + EPS
      && simulate([...b, { ...lot, warehouse: to, qty: n }], pace.get(to)!, HORIZON_DAYS).wasted <= simulate(b, pace.get(to)!, HORIZON_DAYS).wasted + EPS;
  };
  const move = (from: string, to: string, lot: Lot, n: number, reason: string) => {
    lot.qty = round3(lot.qty - n);
    lots.get(to)!.push({ ...lot, warehouse: to, qty: n });
    const key = JSON.stringify([from, to]);
    const g = out.get(key) ?? { from, to, parts: [], reasons: [] };
    const same = g.parts.find((p) => p.locationId === lot.locationId && p.lotId === lot.lotId);
    if (same) same.qty = round3(same.qty + n);
    else g.parts.push({ locationId: lot.locationId, lotId: lot.lotId, lot: lot.lot, expiresOn: lot.expiresOn, qty: n });
    if (!g.reasons.includes(reason)) g.reasons.push(reason);
    out.set(key, g);
  };
  /** 同じ品目を行ったり来たりさせない。 */
  const allowed = (from: string, to: string) => from !== to && !input.skipped(from, to) && !out.has(JSON.stringify([to, from]));
  const movable = (w: string) => [...lots.get(w)!].filter((l) => !l.opened && l.life > 0 && l.qty >= 1).sort((a, b) => a.life - b.life);

  // 1. 7 日もたない倉庫へ、14 日分まで。足りない倉庫の多い順に見る
  const short = warehouses.map((w) => ({ w, unmet: simulate(lots.get(w)!, pace.get(w)!, TRANSFER_SHORT_DAYS).unmet })).filter((x) => x.unmet > EPS)
    .sort((a, b) => b.unmet - a.unmet);
  for (const { w: to } of short) {
    const daily = pace.get(to)!.dailyUse;
    const have = usable(to);
    let days = 0;
    while (days < TRANSFER_SHORT_DAYS && simulate(lots.get(to)!, pace.get(to)!, days + 1).unmet <= EPS) days++;
    const need = Math.ceil(simulate(lots.get(to)!, pace.get(to)!, COVER_DAYS).unmet - EPS);
    const pack = input.settings.features.units && item.packSize && item.packSize >= 1 ? item.packSize : 1;
    let left = Math.ceil(need / pack) * pack;
    const reason = have <= 0 ? `${to}に残りがない（1 日 ${daily} ${item.unit}）` : `${to}はあと ${days} 日分（1 日 ${daily} ${item.unit}）`;
    for (const from of warehouses.filter((w) => allowed(w, to)).sort((a, b) => spare(b) - spare(a))) {
      for (const lot of movable(from)) {
        if (left < 1) break;
        const n = largest(Math.min(lot.qty, left, spare(from)), (x) => harmless(from, to, lot, x));
        if (n < 1) continue;
        move(from, to, lot, n, reason);
        left -= n;
      }
    }
  }

  // 2. いまの倉庫では期限までに使い切れず、ほかの倉庫なら使い切れるロット
  for (const from of warehouses) {
    for (const lot of movable(from).filter((l) => l.life <= HORIZON_DAYS)) {
      for (const to of warehouses.filter((w) => allowed(from, w) && pace.get(w)!.dailyUse > 0).sort((a, b) => pace.get(b)!.dailyUse - pace.get(a)!.dailyUse)) {
        const over = simulate(lots.get(from)!, pace.get(from)!, HORIZON_DAYS).waste.get(lot) ?? 0;
        const n = largest(Math.min(over, lot.qty, usable(from) - Math.max(0, item.reserved)), (x) => harmless(from, to, lot, x));
        if (n >= 1) move(from, to, lot, n, `${from}では ${shortDate(lot.expiresOn!)} の期限までに使い切れない`);
      }
    }
  }
  return [...out.values()].map((g) => ({
    from: g.from, to: g.to,
    line: {
      itemId: item.id, name: item.name, unit: item.unit, packUnit: item.packUnit, packSize: item.packSize,
      qty: round3(g.parts.reduce((a, p) => a + p.qty, 0)), reason: g.reasons.slice(0, 2).join('・'), parts: g.parts,
    },
  }));
}

/** 日付の短い言い方（例: 7/10）。 */
function shortDate(day: string): string {
  return `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
}

/** 品目ごとの案を、渡す倉庫と受け取る倉庫の組にまとめる（行き先の順、品名の順）。 */
export function groupTransfers(rows: { from: string; to: string; line: TransferLine }[]): TransferGroup[] {
  const groups = new Map<string, TransferGroup>();
  for (const r of rows) {
    const key = JSON.stringify([r.to, r.from]);
    const g = groups.get(key) ?? { from: r.from, to: r.to, lines: [] };
    g.lines.push(r.line);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => a.to.localeCompare(b.to, 'ja') || a.from.localeCompare(b.from, 'ja'))
    .map((g) => ({ ...g, lines: [...g.lines].sort((a, b) => a.name.localeCompare(b.name, 'ja')) }));
}
