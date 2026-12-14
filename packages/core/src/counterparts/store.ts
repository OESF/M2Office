/**
 * @file 知っている相手の置き場（仕様書 第53.5節。移行 226）。記憶だけの置き場と PostgreSQL の置き場。
 */

import type pg from 'pg';
import { createPool } from '../repository/pool.js';
import type { Counterpart, CounterpartStore } from './counterparts.js';

/** 記憶だけの置き場（自動テスト・見本）。 */
export class MemoryCounterpartStore implements CounterpartStore {
  readonly rows: (Counterpart & { tenantId: string })[] = [];

  async list(tenantId: string): Promise<Counterpart[]> {
    return this.rows.filter((r) => r.tenantId === tenantId).map(({ tenantId: _t, ...c }) => ({ ...c, sources: [...c.sources] }));
  }

  async find(tenantId: string, address: string, domain: string): Promise<Counterpart[]> {
    return (await this.list(tenantId)).filter((c) => (c.match === 'address' && c.value === address) || (c.match === 'domain' && c.value === domain));
  }

  async save(tenantId: string, put: readonly Counterpart[], remove: readonly Pick<Counterpart, 'match' | 'value'>[]): Promise<void> {
    for (const c of [...put, ...remove]) {
      const i = this.rows.findIndex((r) => r.tenantId === tenantId && r.match === c.match && r.value === c.value);
      if (i >= 0) this.rows.splice(i, 1);
    }
    for (const c of put) this.rows.push({ tenantId, ...c, sources: [...c.sources] });
  }
}

interface Row {
  match: Counterpart['match']; value: string; name: string; company: string; relation: Counterpart['relation'];
  sources: Counterpart['sources']; status: Counterpart['status']; corrected_by: string | null; updated_at: Date | string;
}

// 日時は、置き場の共通の読み方（ISO の文字）でも Date でも受ける（ワーカーでは文字で届き、集め直しが止まっていた）
const toCounterpart = (r: Row): Counterpart => ({
  match: r.match, value: r.value, name: r.name, company: r.company, relation: r.relation, sources: r.sources ?? [],
  status: r.status, correctedBy: r.corrected_by, updatedAt: new Date(r.updated_at).toISOString(),
});

/** PostgreSQL の置き場（移行 226）。会社ごとの行レベルセキュリティで絞る（不変則 I-2）。 */
export class PostgresCounterpartStore implements CounterpartStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'counterparts' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async tx<T>(tenantId: string, f: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const out = await f(client);
      await client.query('commit');
      return out;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async list(tenantId: string): Promise<Counterpart[]> {
    return this.tx(tenantId, async (c) => (await c.query<Row>(`select * from counterparts where tenant_id = $1`, [tenantId])).rows.map(toCounterpart));
  }

  async find(tenantId: string, address: string, domain: string): Promise<Counterpart[]> {
    return this.tx(tenantId, async (c) => (await c.query<Row>(
      `select * from counterparts where tenant_id = $1 and ((match = 'address' and value = $2) or (match = 'domain' and value = $3))
        order by case match when 'address' then 0 else 1 end`, [tenantId, address, domain])).rows.map(toCounterpart));
  }

  async save(tenantId: string, put: readonly Counterpart[], remove: readonly Pick<Counterpart, 'match' | 'value'>[]): Promise<void> {
    await this.tx(tenantId, async (c) => {
      for (const r of remove) await c.query(`delete from counterparts where tenant_id = $1 and match = $2 and value = $3`, [tenantId, r.match, r.value]);
      for (const p of put) {
        await c.query(
          `insert into counterparts (tenant_id, match, value, name, company, relation, sources, status, corrected_by, updated_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           on conflict (tenant_id, match, value) do update set name = excluded.name, company = excluded.company, relation = excluded.relation,
             sources = excluded.sources, status = excluded.status, corrected_by = excluded.corrected_by, updated_at = excluded.updated_at`,
          [tenantId, p.match, p.value, p.name, p.company, p.relation, p.sources, p.status, p.correctedBy, p.updatedAt]);
      }
    });
  }
}
