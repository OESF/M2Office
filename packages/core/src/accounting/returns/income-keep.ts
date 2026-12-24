/**
 * @file 確定申告の答えを残す期間と、過ぎたものを消す見回り（仕様書 第61.13節、ADR-0208）。
 *
 * 消せるのはデータベースの関数 `m2o_purge_income`（移行 283）だけで、期間もデータベースの時計で決める。
 * ここの {@link incomeKeptUntil} は、画面の年の一覧と、消す前の知らせに使う（関数と同じ日になることを、テストで見比べる）。
 */

import { randomUUID } from 'node:crypto';
import type { Repository } from '../../repository/types.js';
import { INCOME_KEEP } from '../law/deadlines.js';
import { monthsLater } from '../sole-deadlines.js';
import type { AccountingStore } from '../store.js';

/** その年の答えを残す、最後の日。遅れて出した年は、出した日から数えたほうが遅ければ、そちら。 */
export function incomeKeptUntil(year: number, filedOn: string | null): string {
  const base = `${year + 1 + INCOME_KEEP.years}-${INCOME_KEEP.lastOn}`;
  const late = filedOn ? monthsLater(filedOn, INCOME_KEEP.years * 12) : '';
  return late > base ? late : base;
}

/**
 * 全社を見回り、残す期間を過ぎた確定申告の答えを消す（ワーカーが呼ぶ）。会計を切っている会社も見る。
 *
 * @returns 消した答えの数（事業主ごと・年ごとに 1）
 * @remarks テナント境界: 会社ごとに、その会社の行だけを消す（不変則 I-2）。1 社の失敗で、ほかの会社を止めない。監査ログ `accounting.income.expire` に残すのは年だけ
 */
export async function purgeIncomeReturns(repo: Pick<Repository, 'listTenantIds' | 'appendAudit'>, store: Pick<AccountingStore, 'purgeIncome'>, onError: (tenantId: string, err: unknown) => void, now: Date = new Date()): Promise<number> {
  let purged = 0;
  for (const tenantId of await repo.listTenantIds()) {
    try {
      const years = await store.purgeIncome(tenantId);
      if (years.length === 0) continue;
      purged += years.length;
      await repo.appendAudit({
        id: randomUUID(), tenantId, actorType: 'system', actorId: 'income-retention', action: 'accounting.income.expire', targetType: 'tenant', targetId: tenantId,
        detail: { years: [...new Set(years)].sort((a, b) => a - b) }, occurredAt: now.toISOString(),
      });
    } catch (err) { onError(tenantId, err); }
  }
  return purged;
}
