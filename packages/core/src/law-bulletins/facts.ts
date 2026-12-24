/**
 * @file 知らせに添える「この会社では」を数える（仕様書 第59.12.7節）。その会社の中の数だけを使い、AI は使わない。外にも出さない。
 *
 * 使っていない機能のものと、0 のものは添えない。人事・給与の数は、見てよい人にだけ渡すよう、呼ぶ側が分ける（{@link LAW_FACTS} の `hr`）。
 */

import { LAW_FACTS, type LawFact } from '@m2office/shared';
import type { HrStore } from '../hr/store.js';
import type { PayrollStore } from '../hr/payroll-store.js';
import type { InventoryStore } from '../inventory/store.js';
import type { Repository } from '../repository/types.js';

/** 数えるための読み口。 */
export interface LawFactSources {
  repo: Pick<Repository, 'getTenantSettings'>;
  inventory: Pick<InventoryStore, 'listItems'>;
  hr: Pick<HrStore, 'listEmployees'>;
  payroll: Pick<PayrollStore, 'listProfiles' | 'listStandardPay'>;
}

/**
 * 会社の中で数える口を作る。
 *
 * @returns 数えたものの文。使っていない機能のものと 0 のものは `null`
 */
export function lawFactsFrom(src: LawFactSources) {
  return async (tenantId: string, fact: LawFact): Promise<string | null> => {
    const s = await src.repo.getTenantSettings(tenantId);
    if (fact === 'food-items' || fact === 'standard-items') {
      if (!s.inventory.enabled) return null;
      const category = fact === 'food-items' ? 'food' : 'standard';
      const n = (await src.inventory.listItems(tenantId)).filter((i) => i.kind === 'sale' && i.taxCategory === category).length;
      return n ? `在庫に、${category === 'food' ? '飲食料品（軽減税率）' : '標準の税率'}の販売品が ${n} 件あります。` : null;
    }
    if (fact === 'consumption-tax') {
      const a = s.accounting;
      if (!a.enabled || !a.taxpayer) return null;
      return a.taxpayer === 'exempt' ? '会計では、消費税を納めない会社として設定しています。' : `会計では、消費税を納める会社${a.taxRule === 'simple' ? '（簡易課税）' : ''}として設定しています。`;
    }
    if (!s.hr.enabled) return null;
    const working = new Set((await src.hr.listEmployees(tenantId)).filter((e) => e.status === 'active').map((e) => e.id));
    if (fact === 'employees') return working.size ? `働いている人は ${working.size} 人です。` : null;
    if (fact === 'payroll-people') {
      const n = (await src.payroll.listProfiles(tenantId)).filter((p) => working.has(p.employeeId)).length;
      return n ? `給与の対象は ${n} 人です。` : null;
    }
    const n = new Set((await src.payroll.listStandardPay(tenantId)).map((p) => p.employeeId).filter((id) => working.has(id))).size;
    return n ? `社会保険に入っている人は ${n} 人です。` : null;
  };
}

/** 人事・給与の数か（人事区画の人にだけ見せる）。 */
export const isHrFact = (f: LawFact): boolean => LAW_FACTS[f].hr;
