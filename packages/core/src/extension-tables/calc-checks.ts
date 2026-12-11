/**
 * @file 閉じた箱の計算の見本を通した結果の置き場（仕様書 第50.19.8節、移行 218、Q-396・Q-412）。
 *
 * 計算はサーバーでは動かさない（不変則 I-7）。使う人のブラウザーが囲いの中で見本を通し、その結果を受け取って残す。
 * 版ごと・計算ごとに、中身の指紋が同じ間は最初の結果だけを残し、書き直さない。
 * PostgreSQL と、自動テスト用のメモリの 2 つ。どの操作も会社（テナント）で絞る（不変則 I-2）。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';
import { isoOf } from './store.js';

/** 合わなかった見本 1 つ。 */
export interface CalcCheckFailure {
  /** 見本の番号（1 から）。 */
  example: number;
  /** 期待した答え。 */
  expect: Record<string, unknown>;
  /** 受け取った答え（止まったときは無い）。 */
  got?: Record<string, unknown> | null;
  /** 止まった・答えの形が違ったなどの理由。 */
  error?: string;
}

/** 見本を通した結果。 */
export interface CalcCheck {
  extensionId: string;
  version: string;
  calcKey: string;
  hash: string;
  passed: boolean;
  failures: CalcCheckFailure[];
  checkedBy: string;
  checkedAt: string;
  /** 合わなかったので AI が自動で直したか（Q-412）。 */
  autoRevised: boolean;
}

/** 合わなかった見本の、残す数の上限。 */
const FAILURES_MAX = 20;

export interface ExtCalcCheckStore {
  /**
   * 結果を残す。同じ中身（指紋）の結果がもうあれば書き直さない。
   *
   * @returns 新しく残したら `true`
   */
  record(tenantId: string, check: Omit<CalcCheck, 'autoRevised' | 'checkedAt'> & { checkedAt?: string }): Promise<boolean>;
  /** その拡張機能の結果（新しい順）。 */
  list(tenantId: string, extensionId: string): Promise<CalcCheck[]>;
  /** AI が自動で直したことを残す。 */
  markAutoRevised(tenantId: string, extensionId: string, calcKey: string, hash: string): Promise<void>;
}

/**
 * 最後に通ってから、合わずに AI が自動で直した回数（Q-412。2 回まで）。
 *
 * @param checks その計算の結果（新しい順）
 */
export function autoRevisionsSincePass(checks: CalcCheck[]): number {
  let n = 0;
  for (const c of checks) {
    if (c.passed) break;
    if (c.autoRevised) n++;
  }
  return n;
}

const trimFailures = (f: CalcCheckFailure[]) => f.slice(0, FAILURES_MAX);

export class PostgresExtCalcCheckStore implements ExtCalcCheckStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'extension-calc-checks' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /** 会社を決めた取引の中で `fn` を行う（行単位の制限を効かせる）。 */
  private async tx<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const out = await fn(client);
      await client.query('commit');
      return out;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async record(tenantId: string, check: Omit<CalcCheck, 'autoRevised' | 'checkedAt'> & { checkedAt?: string }): Promise<boolean> {
    return this.tx(tenantId, async (c) => ((await c.query(
      `insert into extension_calc_checks (tenant_id, extension_id, version, calc_key, hash, passed, failures, checked_by, checked_at)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, coalesce($9::timestamptz, now())) on conflict do nothing`,
      [tenantId, check.extensionId, check.version, check.calcKey, check.hash, check.passed, JSON.stringify(trimFailures(check.failures)), check.checkedBy, check.checkedAt ?? null],
    )).rowCount ?? 0) > 0);
  }

  async list(tenantId: string, extensionId: string): Promise<CalcCheck[]> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query<{ extension_id: string; version: string; calc_key: string; hash: string; passed: boolean; failures: CalcCheckFailure[]; checked_by: string; checked_at: Date | string; auto_revised: boolean }>(
        `select extension_id, version, calc_key, hash, passed, failures, checked_by, checked_at, auto_revised
           from extension_calc_checks where tenant_id = $1 and extension_id = $2 order by checked_at desc`, [tenantId, extensionId]);
      return res.rows.map((r) => ({
        extensionId: r.extension_id, version: r.version, calcKey: r.calc_key, hash: r.hash, passed: r.passed, failures: r.failures ?? [],
        checkedBy: r.checked_by, checkedAt: isoOf(r.checked_at), autoRevised: r.auto_revised,
      }));
    });
  }

  async markAutoRevised(tenantId: string, extensionId: string, calcKey: string, hash: string): Promise<void> {
    await this.tx(tenantId, (c) => c.query(
      `update extension_calc_checks set auto_revised = true where tenant_id = $1 and extension_id = $2 and calc_key = $3 and hash = $4`, [tenantId, extensionId, calcKey, hash]));
  }
}

/** 自動テスト用のメモリの置き場。 */
export class MemoryExtCalcCheckStore implements ExtCalcCheckStore {
  private readonly rows: (CalcCheck & { tenantId: string })[] = [];

  async record(tenantId: string, check: Omit<CalcCheck, 'autoRevised' | 'checkedAt'> & { checkedAt?: string }): Promise<boolean> {
    if (this.rows.some((r) => r.tenantId === tenantId && r.extensionId === check.extensionId && r.calcKey === check.calcKey && r.hash === check.hash)) return false;
    this.rows.push({ ...check, failures: trimFailures(check.failures), tenantId, checkedAt: check.checkedAt ?? new Date().toISOString(), autoRevised: false });
    return true;
  }

  async list(tenantId: string, extensionId: string): Promise<CalcCheck[]> {
    return this.rows.filter((r) => r.tenantId === tenantId && r.extensionId === extensionId)
      .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))
      .map(({ tenantId: _t, ...r }) => ({ ...r }));
  }

  async markAutoRevised(tenantId: string, extensionId: string, calcKey: string, hash: string): Promise<void> {
    for (const r of this.rows) if (r.tenantId === tenantId && r.extensionId === extensionId && r.calcKey === calcKey && r.hash === hash) r.autoRevised = true;
  }
}
