/**
 * @file 宣言で作る拡張機能の決まりが動いた記録の置き場（仕様書 第50.6.3節「二度動かさない」「記録」、移行 216）。
 *
 * 同じ決まり・同じ記録・同じ回では 1 度だけ動かすため、動く前に印を書く（書けなければ、もう動いた）。
 * PostgreSQL と、自動テスト用のメモリの 2 つ。どの操作も会社（テナント）で絞る（不変則 I-2）。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';
import { isoOf } from './store.js';

/** 動いた記録 1 件。 */
export interface RuleFiring {
  extensionId: string;
  ruleKey: string;
  /** きっかけの記録（時刻の決まりは空）。 */
  recordId: string;
  occurrence: string;
  firedAt: string;
  result: 'running' | 'ok' | 'partial' | 'failed' | 'skipped';
  detail: Record<string, unknown>;
}

export interface RuleFiringStore {
  /**
   * 動く前に印を書く。
   *
   * @returns 書けたら `true`。同じ決まり・記録・回の印がすでにあれば `false`（動かさない）
   */
  claim(tenantId: string, extensionId: string, ruleKey: string, recordId: string, occurrence: string, at: string): Promise<boolean>;
  /** 結果を書き足す。 */
  finish(tenantId: string, extensionId: string, ruleKey: string, recordId: string, occurrence: string, result: RuleFiring['result'], detail: Record<string, unknown>): Promise<void>;
  /** 記録ごとの、動いた決まり（新しい順。記録の画面に出す）。 */
  forRecord(tenantId: string, extensionId: string, recordId: string, limit: number): Promise<RuleFiring[]>;
  /** 古い記録を消す（90 日）。 */
  purge(tenantId: string, before: string): Promise<number>;
  /** 拡張機能ごとの、決まりが最後に動いた時刻（失敗の知らせの印は除く。片付けるかの判断に使う。第50.19.6節）。 */
  lastFired(tenantId: string): Promise<Map<string, string>>;
}

type Row = { extension_id: string; rule_key: string; record_id: string; occurrence: string; fired_at: Date | string; result: RuleFiring['result']; detail: Record<string, unknown> };

const toFiring = (r: Row): RuleFiring => ({
  extensionId: r.extension_id, ruleKey: r.rule_key, recordId: r.record_id, occurrence: r.occurrence,
  firedAt: isoOf(r.fired_at), result: r.result, detail: r.detail ?? {},
});

export class PostgresRuleFiringStore implements RuleFiringStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'extension-rule-firings' });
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

  async claim(tenantId: string, extensionId: string, ruleKey: string, recordId: string, occurrence: string, at: string): Promise<boolean> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query(
        `insert into extension_rule_firings (tenant_id, extension_id, rule_key, record_id, occurrence, fired_at)
         values ($1, $2, $3, $4, $5, $6) on conflict do nothing`, [tenantId, extensionId, ruleKey, recordId, occurrence, at]);
      return (res.rowCount ?? 0) > 0;
    });
  }

  async finish(tenantId: string, extensionId: string, ruleKey: string, recordId: string, occurrence: string, result: RuleFiring['result'], detail: Record<string, unknown>): Promise<void> {
    await this.tx(tenantId, (c) => c.query(
      `update extension_rule_firings set result = $6, detail = $7
        where tenant_id = $1 and extension_id = $2 and rule_key = $3 and record_id = $4 and occurrence = $5`,
      [tenantId, extensionId, ruleKey, recordId, occurrence, result, detail]));
  }

  async forRecord(tenantId: string, extensionId: string, recordId: string, limit: number): Promise<RuleFiring[]> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query<Row>(
        `select * from extension_rule_firings where tenant_id = $1 and extension_id = $2 and record_id = $3
          order by fired_at desc limit $4`, [tenantId, extensionId, recordId, limit]);
      return res.rows.map(toFiring);
    });
  }

  async purge(tenantId: string, before: string): Promise<number> {
    return this.tx(tenantId, async (c) => (await c.query(`delete from extension_rule_firings where tenant_id = $1 and fired_at < $2`, [tenantId, before])).rowCount ?? 0);
  }

  async lastFired(tenantId: string): Promise<Map<string, string>> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query<{ extension_id: string; at: Date | string }>(
        `select extension_id, max(fired_at) as at from extension_rule_firings where tenant_id = $1 and record_id <> '!failure' group by extension_id`, [tenantId]);
      return new Map(res.rows.map((r) => [r.extension_id, isoOf(r.at)]));
    });
  }
}

/** 自動テスト用のメモリの置き場。 */
export class MemoryRuleFiringStore implements RuleFiringStore {
  readonly rows: (RuleFiring & { tenantId: string })[] = [];

  private find(tenantId: string, extensionId: string, ruleKey: string, recordId: string, occurrence: string) {
    return this.rows.find((r) => r.tenantId === tenantId && r.extensionId === extensionId && r.ruleKey === ruleKey && r.recordId === recordId && r.occurrence === occurrence);
  }

  async claim(tenantId: string, extensionId: string, ruleKey: string, recordId: string, occurrence: string, at: string): Promise<boolean> {
    if (this.find(tenantId, extensionId, ruleKey, recordId, occurrence)) return false;
    this.rows.push({ tenantId, extensionId, ruleKey, recordId, occurrence, firedAt: at, result: 'running', detail: {} });
    return true;
  }

  async finish(tenantId: string, extensionId: string, ruleKey: string, recordId: string, occurrence: string, result: RuleFiring['result'], detail: Record<string, unknown>): Promise<void> {
    const r = this.find(tenantId, extensionId, ruleKey, recordId, occurrence);
    if (r) Object.assign(r, { result, detail });
  }

  async forRecord(tenantId: string, extensionId: string, recordId: string, limit: number): Promise<RuleFiring[]> {
    return this.rows.filter((r) => r.tenantId === tenantId && r.extensionId === extensionId && r.recordId === recordId)
      .sort((a, b) => b.firedAt.localeCompare(a.firedAt)).slice(0, limit).map(({ tenantId: _t, ...r }) => r);
  }

  async purge(tenantId: string, before: string): Promise<number> {
    let n = 0;
    for (let i = this.rows.length - 1; i >= 0; i--) if (this.rows[i]!.tenantId === tenantId && this.rows[i]!.firedAt < before) { this.rows.splice(i, 1); n++; }
    return n;
  }

  async lastFired(tenantId: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const r of this.rows) {
      if (r.tenantId !== tenantId || r.recordId === '!failure') continue;
      if ((out.get(r.extensionId) ?? '') < r.firedAt) out.set(r.extensionId, r.firedAt);
    }
    return out;
  }
}
