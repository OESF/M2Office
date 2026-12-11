/**
 * @file 書き出しの置き場（仕様書 第52.6節・第52.12節）。書き出したファイルと報告の組み合わせ・前回の選び方・既定の置き場のフォルダを持つ。
 *
 * PostgreSQL と、自動テスト用のメモリの 2 つ。どれも本人のもので、会社（テナント）と本人の両方で絞る（不変則 I-2。移行 221）。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';
import type { ExportDestinationKind, ExportFormat } from '@m2office/shared';

/** 書き出した 1 回（作り直しで同じファイルを入れ替えるときは、同じ行を書き換える）。 */
export interface ReportExportRecord {
  id: string;
  tenantId: string;
  userId: string;
  sourceKind: string;
  sourceId: string;
  /** 報告の一部（無ければ空）。 */
  part: string;
  format: ExportFormat;
  /** 置いたフォルダ（ダウンロードは `download`）。 */
  folderId: string;
  folderName: string;
  fileId: string;
  fileName: string;
  url: string | null;
  /** 社外に届く置き場に置いたか。 */
  external: boolean;
  createdAt: string;
  /** M2Office が最後に中身を書いた日時（人が手を入れたかを見分ける。第52.6節）。 */
  writtenAt: string;
}

/** 前回の選び方（第52.4節）。 */
export interface ReportExportPrefs {
  format: ExportFormat;
  destination: ExportDestinationKind;
  folderId: string | null;
  folderName: string;
}

/** 同じ報告・同じ形・同じ置き場を探す条件。 */
export interface ReportExportKey {
  sourceKind: string;
  sourceId: string;
  part: string;
  format: ExportFormat;
  folderId: string;
}

/**
 * 書き出しの置き場。
 *
 * @remarks どの操作も会社と本人で絞る（不変則 I-2）
 */
export interface ReportExportStore {
  /** 同じ報告・同じ形・同じ置き場に前に書き出したもの（いちばん新しいもの）。 */
  latest(tenantId: string, userId: string, key: ReportExportKey): Promise<ReportExportRecord | null>;
  /** この報告を前に書き出したもの（新しい順）。 */
  previous(tenantId: string, userId: string, sourceKind: string, sourceId: string, limit: number): Promise<ReportExportRecord[]>;
  /** 残す（同じ ID なら書き換える）。 */
  save(r: ReportExportRecord): Promise<void>;
  prefs(tenantId: string, userId: string, sourceKind: string): Promise<ReportExportPrefs | null>;
  savePrefs(tenantId: string, userId: string, sourceKind: string, p: ReportExportPrefs): Promise<void>;
  /** 既定の置き場のフォルダ（`root` か報告の種類の名前）。 */
  folder(tenantId: string, userId: string, key: string): Promise<string | null>;
  saveFolder(tenantId: string, userId: string, key: string, folderId: string): Promise<void>;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

interface Row {
  id: string; tenant_id: string; user_id: string; source_kind: string; source_id: string; part: string; format: ExportFormat;
  folder_id: string; folder_name: string; file_id: string; file_name: string; url: string | null; external: boolean; created_at: unknown; written_at: unknown;
}

const toRecord = (r: Row): ReportExportRecord => ({
  id: r.id, tenantId: r.tenant_id, userId: r.user_id, sourceKind: r.source_kind, sourceId: r.source_id, part: r.part, format: r.format,
  folderId: r.folder_id, folderName: r.folder_name, fileId: r.file_id, fileName: r.file_name, url: r.url, external: r.external,
  createdAt: iso(r.created_at), writtenAt: iso(r.written_at),
});

/** PostgreSQL の置き場（移行 221）。 */
export class PostgresReportExportStore implements ReportExportStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'report-exports' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<T[]> {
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

  async latest(tenantId: string, userId: string, k: ReportExportKey): Promise<ReportExportRecord | null> {
    const rows = await this.q<Row>(tenantId,
      `select * from report_exports where tenant_id = $1 and user_id = $2 and source_kind = $3 and source_id = $4 and part = $5 and format = $6 and folder_id = $7
       order by written_at desc limit 1`, [tenantId, userId, k.sourceKind, k.sourceId, k.part, k.format, k.folderId]);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async previous(tenantId: string, userId: string, sourceKind: string, sourceId: string, limit: number): Promise<ReportExportRecord[]> {
    const rows = await this.q<Row>(tenantId,
      `select * from report_exports where tenant_id = $1 and user_id = $2 and source_kind = $3 and source_id = $4 and folder_id <> 'download'
       order by written_at desc limit $5`, [tenantId, userId, sourceKind, sourceId, limit]);
    return rows.map(toRecord);
  }

  async save(r: ReportExportRecord): Promise<void> {
    await this.q(r.tenantId,
      `insert into report_exports (id, tenant_id, user_id, source_kind, source_id, part, format, folder_id, folder_name, file_id, file_name, url, external, created_at, written_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       on conflict (id) do update set file_id = excluded.file_id, file_name = excluded.file_name, url = excluded.url, external = excluded.external,
         folder_name = excluded.folder_name, written_at = excluded.written_at`,
      [r.id, r.tenantId, r.userId, r.sourceKind, r.sourceId, r.part, r.format, r.folderId, r.folderName, r.fileId, r.fileName, r.url, r.external, r.createdAt, r.writtenAt]);
  }

  async prefs(tenantId: string, userId: string, sourceKind: string): Promise<ReportExportPrefs | null> {
    const rows = await this.q<{ format: ExportFormat; destination: ExportDestinationKind; folder_id: string | null; folder_name: string }>(tenantId,
      'select format, destination, folder_id, folder_name from report_export_prefs where tenant_id = $1 and user_id = $2 and source_kind = $3',
      [tenantId, userId, sourceKind]);
    const r = rows[0];
    return r ? { format: r.format, destination: r.destination, folderId: r.folder_id, folderName: r.folder_name } : null;
  }

  async savePrefs(tenantId: string, userId: string, sourceKind: string, p: ReportExportPrefs): Promise<void> {
    await this.q(tenantId,
      `insert into report_export_prefs (tenant_id, user_id, source_kind, format, destination, folder_id, folder_name, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, now())
       on conflict (tenant_id, user_id, source_kind) do update set format = excluded.format, destination = excluded.destination,
         folder_id = excluded.folder_id, folder_name = excluded.folder_name, updated_at = now()`,
      [tenantId, userId, sourceKind, p.format, p.destination, p.folderId, p.folderName]);
  }

  async folder(tenantId: string, userId: string, key: string): Promise<string | null> {
    const rows = await this.q<{ folder_id: string }>(tenantId,
      'select folder_id from report_export_folders where tenant_id = $1 and user_id = $2 and key = $3', [tenantId, userId, key]);
    return rows[0]?.folder_id ?? null;
  }

  async saveFolder(tenantId: string, userId: string, key: string, folderId: string): Promise<void> {
    await this.q(tenantId,
      `insert into report_export_folders (tenant_id, user_id, key, folder_id, updated_at) values ($1, $2, $3, $4, now())
       on conflict (tenant_id, user_id, key) do update set folder_id = excluded.folder_id, updated_at = now()`, [tenantId, userId, key, folderId]);
  }
}

/** メモリの置き場（自動テスト用）。 */
export class InMemoryReportExportStore implements ReportExportStore {
  readonly records: ReportExportRecord[] = [];
  private readonly prefMap = new Map<string, ReportExportPrefs>();
  private readonly folders = new Map<string, string>();

  async latest(tenantId: string, userId: string, k: ReportExportKey): Promise<ReportExportRecord | null> {
    return this.records.filter((r) => r.tenantId === tenantId && r.userId === userId && r.sourceKind === k.sourceKind && r.sourceId === k.sourceId
      && r.part === k.part && r.format === k.format && r.folderId === k.folderId).sort((a, b) => b.writtenAt.localeCompare(a.writtenAt))[0] ?? null;
  }

  async previous(tenantId: string, userId: string, sourceKind: string, sourceId: string, limit: number): Promise<ReportExportRecord[]> {
    return this.records.filter((r) => r.tenantId === tenantId && r.userId === userId && r.sourceKind === sourceKind && r.sourceId === sourceId && r.folderId !== 'download')
      .sort((a, b) => b.writtenAt.localeCompare(a.writtenAt)).slice(0, limit);
  }

  async save(r: ReportExportRecord): Promise<void> {
    const i = this.records.findIndex((x) => x.id === r.id);
    if (i >= 0) this.records[i] = { ...r };
    else this.records.push({ ...r });
  }

  async prefs(tenantId: string, userId: string, sourceKind: string): Promise<ReportExportPrefs | null> {
    return this.prefMap.get(`${tenantId}\u0000${userId}\u0000${sourceKind}`) ?? null;
  }

  async savePrefs(tenantId: string, userId: string, sourceKind: string, p: ReportExportPrefs): Promise<void> {
    this.prefMap.set(`${tenantId}\u0000${userId}\u0000${sourceKind}`, { ...p });
  }

  async folder(tenantId: string, userId: string, key: string): Promise<string | null> {
    return this.folders.get(`${tenantId}\u0000${userId}\u0000${key}`) ?? null;
  }

  async saveFolder(tenantId: string, userId: string, key: string, folderId: string): Promise<void> {
    this.folders.set(`${tenantId}\u0000${userId}\u0000${key}`, folderId);
  }
}
