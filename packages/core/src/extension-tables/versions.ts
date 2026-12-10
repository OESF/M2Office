/**
 * @file 自社専用の拡張機能の版の置き場（仕様書 第50.9節）。直すたびに版を残し、前の版に戻せるようにする。
 *
 * どの操作も会社で絞る（不変則 I-2。会社の境界は行単位の制限でも効く。移行 215）。
 * 同じ版の番号を保存し直したときは、新しい中身で置き換える。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';
import { isoOf } from './store.js';

/** 残した版 1 つ。 */
export interface ExtensionVersion {
  tenantId: string;
  extensionId: string;
  version: string;
  /** パッケージの中のパス → 中身（Base64）。 */
  files: Record<string, string>;
  sizeBytes: number;
  /** 何を変えたか（AI が作った・直した・取り込んだ）。 */
  note: string;
  savedBy: string;
  savedAt: string;
}

export interface ExtensionVersionStore {
  save(v: ExtensionVersion): Promise<void>;
  /** 新しい順。中身は含めない。 */
  list(tenantId: string, extensionId: string): Promise<Omit<ExtensionVersion, 'files'>[]>;
  get(tenantId: string, extensionId: string, version: string): Promise<ExtensionVersion | null>;
  /**
   * その会社で、覚え書きが `prefix` で始まる版の覚え書き（新しい順に `limit` 件。拡張機能をまたぐ）。
   *
   * @remarks 作り方の学び（第50.19.5節）に使う。「直した: 〇〇」の頼みを、次に作るときに推論へ見せる
   */
  recentNotes(tenantId: string, prefix: string, limit: number): Promise<{ extensionId: string; note: string; savedAt: string }[]>;
}

type Row = { tenant_id: string; extension_id: string; version: string; files: Record<string, string>; size_bytes: number; note: string; saved_by: string; saved_at: Date | string };

export class PostgresExtensionVersionStore implements ExtensionVersionStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 1, name: 'extension-versions' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[]): Promise<T[]> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const res = await client.query<T>(text, params as never[]);
      await client.query('commit');
      return res.rows;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async save(v: ExtensionVersion): Promise<void> {
    await this.q(v.tenantId,
      `insert into tenant_extension_versions (tenant_id, extension_id, version, files, size_bytes, note, saved_by, saved_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (tenant_id, extension_id, version) do update set files = excluded.files, size_bytes = excluded.size_bytes,
         note = excluded.note, saved_by = excluded.saved_by, saved_at = excluded.saved_at`,
      [v.tenantId, v.extensionId, v.version, v.files, v.sizeBytes, v.note, v.savedBy, v.savedAt]);
  }

  async list(tenantId: string, extensionId: string): Promise<Omit<ExtensionVersion, 'files'>[]> {
    const rows = await this.q<Row>(tenantId,
      `select tenant_id, extension_id, version, size_bytes, note, saved_by, saved_at from tenant_extension_versions
       where tenant_id = $1 and extension_id = $2 order by saved_at desc`, [tenantId, extensionId]);
    return rows.map((r) => ({ tenantId: r.tenant_id, extensionId: r.extension_id, version: r.version, sizeBytes: r.size_bytes, note: r.note, savedBy: r.saved_by, savedAt: isoOf(r.saved_at) }));
  }

  async get(tenantId: string, extensionId: string, version: string): Promise<ExtensionVersion | null> {
    const rows = await this.q<Row>(tenantId,
      `select * from tenant_extension_versions where tenant_id = $1 and extension_id = $2 and version = $3`, [tenantId, extensionId, version]);
    const r = rows[0];
    return r ? { tenantId: r.tenant_id, extensionId: r.extension_id, version: r.version, files: r.files, sizeBytes: r.size_bytes, note: r.note, savedBy: r.saved_by, savedAt: isoOf(r.saved_at) } : null;
  }

  async recentNotes(tenantId: string, prefix: string, limit: number): Promise<{ extensionId: string; note: string; savedAt: string }[]> {
    const rows = await this.q<Row>(tenantId,
      `select extension_id, note, saved_at from tenant_extension_versions
       where tenant_id = $1 and starts_with(note, $2) order by saved_at desc limit $3`, [tenantId, prefix, limit]);
    return rows.map((r) => ({ extensionId: r.extension_id, note: r.note, savedAt: isoOf(r.saved_at) }));
  }
}

/** 自動テスト用のメモリの置き場。 */
export class MemoryExtensionVersionStore implements ExtensionVersionStore {
  readonly versions: ExtensionVersion[] = [];

  async save(v: ExtensionVersion): Promise<void> {
    const i = this.versions.findIndex((x) => x.tenantId === v.tenantId && x.extensionId === v.extensionId && x.version === v.version);
    if (i >= 0) this.versions[i] = structuredClone(v); else this.versions.push(structuredClone(v));
  }

  async list(tenantId: string, extensionId: string): Promise<Omit<ExtensionVersion, 'files'>[]> {
    return this.versions.filter((v) => v.tenantId === tenantId && v.extensionId === extensionId)
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt)).map(({ files: _files, ...rest }) => rest);
  }

  async get(tenantId: string, extensionId: string, version: string): Promise<ExtensionVersion | null> {
    const v = this.versions.find((x) => x.tenantId === tenantId && x.extensionId === extensionId && x.version === version);
    return v ? structuredClone(v) : null;
  }

  async recentNotes(tenantId: string, prefix: string, limit: number): Promise<{ extensionId: string; note: string; savedAt: string }[]> {
    return this.versions.filter((v) => v.tenantId === tenantId && v.note.startsWith(prefix))
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt)).slice(0, limit)
      .map((v) => ({ extensionId: v.extensionId, note: v.note, savedAt: v.savedAt }));
  }
}
