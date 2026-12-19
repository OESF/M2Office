/**
 * @file 確定した経費を給与で返すときの、給与との境（仕様書 第57.8.0節）。
 *
 * 給与は計算のたびに、確定した経費を人ごとの合計で引く（写しを持たない）。給与の確定と、経費を精算済みにすることは、
 * {@link settleExpensesInRun} を給与の確定と同じデータベースの処理の中で呼んで、まとめて行う。片方だけが進むと、二重に払うか払い漏れるため。
 */

import type pg from 'pg';
import type { HrSettings } from '@m2office/shared';
import { periodOf } from '../hr/attendance.js';
import { carryMonth, shiftMonth } from '../hr/payroll.js';
import { dayOfMonth } from '../hr/procedures.js';
import type { PayrollStore } from '../hr/payroll-store.js';
import type { Repository } from '../repository/types.js';

/** 給与で返す 1 人分。区間や支払先は渡さない。 */
export interface ExpenseDue {
  employeeId: string;
  /** 合計（円）。マイナスもある */
  amount: number;
  ids: string[];
}

/** 次に払う月の給与。 */
export interface NextPayroll {
  payMonth: string;
  payDate: string;
  /** 賃金の計算の期間の初日。これより前に辞めた人は、次の給与の対象にならない */
  start: string;
}

/** 経費が給与の予定を引く口。 */
export interface ExpensePayrollPort {
  /** 次に払う月の給与。給与を M2Office で確定していない会社では `null`。 */
  next(tenantId: string): Promise<NextPayroll | null>;
}

/** 給与を使っているとみなす、最後に確定した支給月からの月数。 */
const IN_USE_MONTHS = 3;

/** 支給月の支払日と、賃金の計算の期間。 */
export function paySchedule(pay: HrSettings['pay'], payMonth: string): { payDate: string; period: ReturnType<typeof periodOf> } {
  const [y, m] = payMonth.split('-').map(Number) as [number, number];
  return { payDate: dayOfMonth(y, m - 1, pay.payDay), period: periodOf(pay.payMonth === 'next' ? shiftMonth(payMonth, -1) : payMonth, pay.closingDay) };
}

/** 給与の置き場から {@link ExpensePayrollPort} を作る。渡すのは支給月と日付だけで、額は渡さない。 */
export function expensePayrollFrom(store: Pick<PayrollStore, 'listRuns'>, repo: Pick<Repository, 'getTenantSettings'>, now: () => Date = () => new Date()): ExpensePayrollPort {
  return {
    async next(tenantId) {
      const { hr } = await repo.getTenantSettings(tenantId);
      if (!hr.enabled) return null;
      const done = (await store.listRuns(tenantId)).filter((r) => r.kind === 'monthly' && (r.status === 'confirmed' || r.status === 'paid')).map((r) => r.payMonth).sort();
      const last = done.at(-1);
      const month = new Date(now().getTime() + 9 * 3_600_000).toISOString().slice(0, 7);
      if (!last || last < shiftMonth(month, -IN_USE_MONTHS)) return null;
      const payMonth = carryMonth(last, new Set(done));
      const s = paySchedule(hr.pay, payMonth);
      return { payMonth, payDate: s.payDate, start: s.period.start };
    },
  };
}

/**
 * 給与の回で返す経費を精算済みにする。**給与の確定と同じ処理（トランザクション）の中で呼ぶ。**
 *
 * @param due 明細ごとの、返す経費と額
 * @returns すべて確定のままで、額も明細と合えば true。違えば false（呼ぶ側は処理を取り消す）
 */
export async function settleExpensesInRun(c: Pick<pg.ClientBase, 'query'>, tenantId: string, run: { id: string; payMonth: string }, by: string, due: { ids: string[]; amount: number }[]): Promise<boolean> {
  for (const d of due) {
    const ids = [...new Set(d.ids)];
    const rows = (await c.query<{ amount: number }>(
      `update exp_items set status = 'paid', paid_at = now(), updated_at = now(), pay_run_id = $3, pay_month = $4
       where tenant_id = $1 and id = any($2) and status = 'confirmed' returning amount`, [tenantId, ids, run.id, run.payMonth])).rows;
    if (rows.length !== ids.length || rows.reduce((n, r) => n + r.amount, 0) !== d.amount) return false;
    await c.query(`insert into exp_events (tenant_id, item_id, action, actor_kind, actor_id, detail) select $1, unnest($2::text[]), 'payroll', 'user', $3, $4::jsonb`,
      [tenantId, ids, by, JSON.stringify({ payMonth: run.payMonth })]);
  }
  return true;
}
