/**
 * @file 宣言で作る拡張機能を使った日と、片付けたものの置き場（仕様書 第50.19.6節、移行 217）。
 *
 * 使った日は拡張機能ごとに 1 日 1 行だけ残す（日付だけ。誰が・何をしたか・記録の中身は残さない）。
 * 片付けたものは左のメニューから外すだけで、使えば戻す（行を消す）。
 * PostgreSQL と、自動テスト用のメモリの 2 つ。どの操作も会社（テナント）で絞る（不変則 I-2）。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';
import { isoOf } from './store.js';

/** 拡張機能ごとの使い方のまとめ。 */
export interface ExtensionUse {
  extensionId: string;
  /** 最後に使った日（日本時間の `YYYY-MM-DD`）。 */
  lastDay: string;
  /** 使った週（月曜から日曜）の数。3 つ以上で定着とみなす（第50.19.6節）。 */
  weeks: number;
  /** 直近 30 日に使った日の数（測るもの「使われ続けたか」。第50.19.3節）。 */
  days30: number;
}

export interface ExtensionUsageStore {
  /**
   * 使った日を残し、片付けていれば戻す。
   *
   * @returns 片付けていたものを戻したら `true`
   */
  touch(tenantId: string, extensionId: string, day: string): Promise<boolean>;
  /** 拡張機能ごとの使い方（使ったことのあるものだけ）。`today` は日本時間の日付。 */
  summary(tenantId: string, today: string): Promise<ExtensionUse[]>;
  /** 片付けたもの（拡張機能の ID と片付けた時刻）。 */
  tidied(tenantId: string): Promise<Map<string, string>>;
  /**
   * 片付ける（左のメニューから外す）。
   *
   * @returns 新しく片付けたら `true`（もう片付けていれば `false`）
   */
  tidy(tenantId: string, extensionId: string, at: string): Promise<boolean>;
  /**
   * 戻す（片付けを取り消す）。
   *
   * @returns 片付けていたものを戻したら `true`
   */
  restore(tenantId: string, extensionId: string): Promise<boolean>;
  /** 古い使った日を消す（400 日）。`before` は日本時間の日付。 */
  purge(tenantId: string, before: string): Promise<number>;
}

/** 日本時間の日付（`YYYY-MM-DD`）。 */
export function extensionUseDay(at: Date): string {
  return new Date(at.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

/** その日を含む週の月曜（`YYYY-MM-DD`）。 */
export function mondayOf(day: string): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** 日付に日数を足す（`YYYY-MM-DD`）。 */
function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 使った日の並びから、まとめを作る。 */
export function summarizeUse(extensionId: string, days: string[], today: string): ExtensionUse {
  const sorted = [...new Set(days)].sort();
  const from = addDays(today, -29);
  return {
    extensionId, lastDay: sorted.at(-1) ?? '', weeks: new Set(sorted.map(mondayOf)).size, days30: sorted.filter((d) => d >= from && d <= today).length,
  };
}

export class PostgresExtensionUsageStore implements ExtensionUsageStore {
  private readonly pool: pg.Pool;
  /** この処理の中で、もう書いた使った日（同じ日に何度も書かない）。 */
  private readonly written = new Set<string>();

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'extension-usage' });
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

  async touch(tenantId: string, extensionId: string, day: string): Promise<boolean> {
    const key = `${tenantId}\u0000${extensionId}\u0000${day}`;
    if (this.written.has(key)) return false;
    const restored = await this.tx(tenantId, async (c) => {
      await c.query(`insert into extension_use_days (tenant_id, extension_id, day) values ($1, $2, $3::date) on conflict do nothing`, [tenantId, extensionId, day]);
      return ((await c.query(`delete from extension_tidied where tenant_id = $1 and extension_id = $2`, [tenantId, extensionId])).rowCount ?? 0) > 0;
    });
    // 片付けはワーカーが別の処理で行うので、覚えておくのは同じ日のうちだけにし、増えすぎたら忘れる
    if (this.written.size > 10_000) this.written.clear();
    this.written.add(key);
    return restored;
  }

  async summary(tenantId: string, today: string): Promise<ExtensionUse[]> {
    return this.tx(tenantId, async (c) => {
      // 日付は文字にして読む（時差で日付がずれないように）
      const res = await c.query<{ extension_id: string; day: string }>(
        `select extension_id, to_char(day, 'YYYY-MM-DD') as day from extension_use_days where tenant_id = $1 order by extension_id, day`, [tenantId]);
      const by = new Map<string, string[]>();
      for (const r of res.rows) by.set(r.extension_id, [...(by.get(r.extension_id) ?? []), r.day]);
      return [...by].map(([id, days]) => summarizeUse(id, days, today));
    });
  }

  async tidied(tenantId: string): Promise<Map<string, string>> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query<{ extension_id: string; tidied_at: Date | string }>(`select extension_id, tidied_at from extension_tidied where tenant_id = $1`, [tenantId]);
      return new Map(res.rows.map((r) => [r.extension_id, isoOf(r.tidied_at)]));
    });
  }

  async tidy(tenantId: string, extensionId: string, at: string): Promise<boolean> {
    this.forget(tenantId, extensionId);
    return this.tx(tenantId, async (c) => ((await c.query(
      `insert into extension_tidied (tenant_id, extension_id, tidied_at) values ($1, $2, $3) on conflict do nothing`, [tenantId, extensionId, at])).rowCount ?? 0) > 0);
  }

  async restore(tenantId: string, extensionId: string): Promise<boolean> {
    // 削除・作り直しでも呼ばれる。入れ直したものを同じ日に片付けて使ったとき、書かずに済ませないように忘れる
    this.forget(tenantId, extensionId);
    return this.tx(tenantId, async (c) => ((await c.query(`delete from extension_tidied where tenant_id = $1 and extension_id = $2`, [tenantId, extensionId])).rowCount ?? 0) > 0);
  }

  /** その拡張機能について、書いたと覚えている日を忘れる（次に使えば、使った日を書き、片付けの印を外す）。 */
  private forget(tenantId: string, extensionId: string): void {
    const prefix = `${tenantId}\u0000${extensionId}\u0000`;
    for (const k of this.written) if (k.startsWith(prefix)) this.written.delete(k);
  }

  async purge(tenantId: string, before: string): Promise<number> {
    return this.tx(tenantId, async (c) => (await c.query(`delete from extension_use_days where tenant_id = $1 and day < $2::date`, [tenantId, before])).rowCount ?? 0);
  }
}

/** 自動テスト用のメモリの置き場。 */
export class MemoryExtensionUsageStore implements ExtensionUsageStore {
  readonly days: { tenantId: string; extensionId: string; day: string }[] = [];
  readonly tidiedRows: { tenantId: string; extensionId: string; at: string }[] = [];

  async touch(tenantId: string, extensionId: string, day: string): Promise<boolean> {
    if (!this.days.some((d) => d.tenantId === tenantId && d.extensionId === extensionId && d.day === day)) this.days.push({ tenantId, extensionId, day });
    return this.restore(tenantId, extensionId);
  }

  async summary(tenantId: string, today: string): Promise<ExtensionUse[]> {
    const by = new Map<string, string[]>();
    for (const d of this.days.filter((x) => x.tenantId === tenantId)) by.set(d.extensionId, [...(by.get(d.extensionId) ?? []), d.day]);
    return [...by].map(([id, days]) => summarizeUse(id, days, today));
  }

  async tidied(tenantId: string): Promise<Map<string, string>> {
    return new Map(this.tidiedRows.filter((r) => r.tenantId === tenantId).map((r) => [r.extensionId, r.at]));
  }

  async tidy(tenantId: string, extensionId: string, at: string): Promise<boolean> {
    if (this.tidiedRows.some((r) => r.tenantId === tenantId && r.extensionId === extensionId)) return false;
    this.tidiedRows.push({ tenantId, extensionId, at });
    return true;
  }

  async restore(tenantId: string, extensionId: string): Promise<boolean> {
    const i = this.tidiedRows.findIndex((r) => r.tenantId === tenantId && r.extensionId === extensionId);
    if (i < 0) return false;
    this.tidiedRows.splice(i, 1);
    return true;
  }

  async purge(tenantId: string, before: string): Promise<number> {
    let n = 0;
    for (let i = this.days.length - 1; i >= 0; i--) if (this.days[i]!.tenantId === tenantId && this.days[i]!.day < before) { this.days.splice(i, 1); n++; }
    return n;
  }
}
