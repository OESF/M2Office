/**
 * @file 会社に制度の変更を届けた記録の置き場（仕様書 第59.8節の `law_notices`、移行 280）。会社ごとに、行単位の制限で絞る（不変則 I-2）。
 *
 * 運営の側からは読めない。どの会社に届いたかを、運営に見せないため（第59.12.7節）。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';

/** 届けた記録 1 つ。 */
export interface LawNoticeRecord {
  bulletinId: string;
  toldAt: string;
  /** 45 日前に、もう 1 度知らせた日時。 */
  remindedAt: string | null;
  /** 取り下げを知らせた日時。 */
  correctedAt: string | null;
}

/** 置き場の口。 */
export interface LawNoticeStore {
  list(tenantId: string): Promise<LawNoticeRecord[]>;
  /** 足すか、書き換える。 */
  save(tenantId: string, r: LawNoticeRecord): Promise<void>;
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** PostgreSQL の置き場。問い合わせごとにトランザクションを張り、`app.tenant_id` を設定する。 */
export class PostgresLawNoticeStore implements LawNoticeStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 1, name: 'law-notices' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async q(tenantId: string, text: string, params: unknown[]): Promise<Record<string, unknown>[]> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const { rows } = await client.query(text, params);
      await client.query('commit');
      return rows;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async list(tenantId: string): Promise<LawNoticeRecord[]> {
    const rows = await this.q(tenantId, 'select bulletin_id, told_at, reminded_at, corrected_at from law_notices where tenant_id = $1', [tenantId]);
    return rows.map((r) => ({ bulletinId: String(r['bulletin_id']), toldAt: iso(r['told_at'])!, remindedAt: iso(r['reminded_at']), correctedAt: iso(r['corrected_at']) }));
  }

  async save(tenantId: string, r: LawNoticeRecord): Promise<void> {
    await this.q(tenantId,
      `insert into law_notices (tenant_id, bulletin_id, told_at, reminded_at, corrected_at) values ($1, $2, $3, $4, $5)
       on conflict (tenant_id, bulletin_id) do update set reminded_at = excluded.reminded_at, corrected_at = excluded.corrected_at`,
      [tenantId, r.bulletinId, r.toldAt, r.remindedAt, r.correctedAt]);
  }
}

/** 自動テストの置き場。 */
export class MemoryLawNoticeStore implements LawNoticeStore {
  readonly rows = new Map<string, LawNoticeRecord>();
  async list(tenantId: string) { return [...this.rows].filter(([k]) => k.startsWith(`${tenantId} `)).map(([, r]) => structuredClone(r)); }
  async save(tenantId: string, r: LawNoticeRecord) { this.rows.set(`${tenantId} ${r.bulletinId}`, structuredClone(r)); }
}
