/**
 * @file 在庫管理の記録から、年度の終わりの在庫の額を出す（仕様書 第58.18.2節）。
 *
 * いまの数から、年度の後の入出庫を戻して数を求め、品目の仕入価格（最後に仕入れた値段。法定の評価の方法である最終仕入原価法に当たる）を掛ける。
 * **目安を出すだけで、棚卸の額は会社が決める。** 品目ごとの仕入価格は返さない（見られるのは在庫管理の管理者だけ。第29.6.2節）。
 */

import type { AccountingSettings } from '@m2office/shared';
import type { InventoryStore } from '../inventory/store.js';
import type { Repository } from '../repository/types.js';

const PAGE = 2000;

/** 会計に渡す口を作る。在庫管理を使っていない会社では `null` を返す。 */
export function stockValueFrom(store: Pick<InventoryStore, 'listItems' | 'listStock' | 'listMoves'>, repo: Pick<Repository, 'getTenantSettings'>) {
  return async (tenantId: string, day: string): Promise<{ value: number; missing: number } | null> => {
    const s = await repo.getTenantSettings(tenantId);
    if (!s.inventory.enabled) return null;
    const items = (await store.listItems(tenantId, { includeStopped: true })).filter((i) => i.kind === 'sale' || i.kind === 'material');
    if (items.length === 0) return null;
    const qty = new Map<string, number>();
    for (const r of await store.listStock(tenantId)) qty.set(r.itemId, (qty.get(r.itemId) ?? 0) + r.qty);
    // 日本時間の、その日の終わりより後の入出庫を戻す。移動は、会社の全体の数が変わらない
    const since = new Date(Date.parse(`${day}T00:00:00+09:00`) + 86_400_000).toISOString();
    const seen = new Set<string>();
    for (let until: string | undefined; ;) {
      const page = await store.listMoves(tenantId, { since, until, limit: PAGE });
      const fresh = page.filter((m) => !seen.has(m.id));
      for (const m of fresh) { seen.add(m.id); if (m.kind !== 'transfer') qty.set(m.itemId, (qty.get(m.itemId) ?? 0) - m.delta); }
      if (page.length < PAGE || fresh.length === 0) break;
      // 同じ時刻の記録を落とさないよう、最後の記録の 1 ミリ秒後から先をもう一度読む
      until = new Date(Date.parse(page.at(-1)!.createdAt) + 1).toISOString();
    }
    return sumStock(items.map((i) => ({ qty: qty.get(i.id) ?? 0, price: i.purchasePrice ?? null, included: i.purchaseTaxIncluded ?? false, rate: i.taxRate })), s.accounting);
  };
}

/** 数と値段から額を出す。会社の記帳（税抜か税込）に合わせる。 */
export function sumStock(rows: { qty: number; price: number | null; included: boolean; rate: number }[], s: Pick<AccountingSettings, 'taxpayer' | 'taxMethod'>): { value: number; missing: number } {
  const excluded = s.taxpayer !== 'exempt' && s.taxMethod === 'excluded';
  let value = 0;
  let missing = 0;
  for (const r of rows) {
    if (r.qty <= 0) continue;
    if (r.price === null) { missing += 1; continue; }
    value += r.qty * (excluded === !r.included ? r.price : excluded ? r.price / (1 + r.rate / 100) : r.price * (1 + r.rate / 100));
  }
  return { value: Math.round(value), missing };
}
