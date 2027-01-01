/**
 * @file スマホで最後に開いた棚の倉庫を、その機械に覚えておく（仕様書 第29.25.3節）。
 *
 * 棚を選ばずに出庫したとき、どの倉庫で使ったかが分かるようにする。覚えるのは倉庫の名前だけで、会社ごとに分ける。
 */

const keyOf = (tenantId: string) => `m2o-inventory-warehouse:${tenantId}`;

/** 覚えている倉庫の名前。無ければ（覚えられない設定でも）`null`。 */
export function lastWarehouse(tenantId: string): string | null {
  try {
    return localStorage.getItem(keyOf(tenantId));
  } catch {
    return null;
  }
}

/** 棚を開いたときに、その倉庫を覚える。 */
export function rememberWarehouse(tenantId: string, warehouse: string): void {
  try {
    localStorage.setItem(keyOf(tenantId), warehouse);
  } catch {
    // 覚えられない設定なら、毎回サーバーの決まり（その人が前に選んだ倉庫）に任せる
  }
}
