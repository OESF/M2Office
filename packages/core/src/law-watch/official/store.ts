/**
 * @file 画面から入れる給与の表の置き場（仕様書 第59.12.5節、ADR-0198・ADR-0200）。運営の表（`ops.law_tables`・`ops.law_files`）だけを使う。
 *
 * マスター管理のサーバーが、運営の専用のロールの接続で使う。会社の側は、使っている表だけを関数 `m2o_law_tables` で読む（`OpsAppSide.lawTables`）。
 */

import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { LawTableEntry } from '@m2office/shared';
import type { EnteredLawTable } from '../../hr/law/live.js';
import type { BuiltLawTable, LawTableValue } from './build.js';

/** 操作した運営者。 */
export interface LawTableActor { id: string; name: string }

/** 置き場の口。 */
export interface LawTableStore {
  /** 案と、入れた表と、1 年以内に取り下げた表（新しい順）。 */
  entries(): Promise<LawTableEntry[]>;
  entry(id: string): Promise<LawTableEntry | null>;
  /** 表の中身。無ければ `null`。 */
  value(id: string): Promise<LawTableValue | null>;
  /** 案を書く。入れた表（確かめ待ちを含む）があれば書かない。 */
  saveDraft(b: BuiltLawTable, at: Date): Promise<boolean>;
  /** 要らなくなった案（本体の表に入った版など）を消す。 @param keep 残す案（`表:効き始め`） */
  pruneDrafts(keep: string[]): Promise<void>;
  /**
   * 案を入れる。見比べたときの案（指紋が同じもの）だけを入れる。
   *
   * @param second もう 1 人の確かめを待つか
   * @returns 入れられたか（案が作り直されていれば `false`）
   */
  enter(id: string, valueHash: string, by: LawTableActor, how: string, second: boolean): Promise<boolean>;
  /** もう 1 人が確かめて、効かせる。 @param single 運営管理者が 1 人だけになったので、入れた本人でもよいか */
  confirm(id: string, by: LawTableActor, single: boolean): Promise<boolean>;
  /** 確かめ待ちを、案に戻す。 */
  sendBack(id: string): Promise<boolean>;
  /** 入れた表を取り下げる。 */
  withdraw(id: string, by: LawTableActor, note: string): Promise<boolean>;
  /** 計算に使っている表。 */
  active(): Promise<EnteredLawTable[]>;
  /** その版の表で確定した給与のある会社の数。 */
  usage(version: string): Promise<number>;
  /** その会社の人事区画の人に知らせる。 @returns 知らせた人の数 */
  notice(version: string, title: string, body: string): Promise<number>;
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/* eslint-disable @typescript-eslint/no-explicit-any */
const toEntry = (r: any): LawTableEntry => ({
  id: r.id, table: r.table_id, effectiveOn: r.effective_on, version: r.version, state: r.state, valueHash: r.value_hash, source: r.source, files: r.files, checks: r.checks,
  changed: r.diff.changed ?? { count: 0, of: 0 }, diff: r.diff.rows ?? [], eyes: r.eyes, error: r.error, builtAt: iso(r.built_at)!, enteredId: r.entered_id, enteredBy: r.entered_by, enteredAt: iso(r.entered_at),
  confirmedBy: r.confirmed_by, confirmedAt: iso(r.confirmed_at), withdrawnBy: r.withdrawn_by, withdrawnAt: iso(r.withdrawn_at), note: r.note,
});
/** 会社の側と運営の側の両方が、`m2o_law_tables` の行を読む。 */
export const toEnteredLawTable = (r: any): EnteredLawTable => ({ table: r.table_id, effectiveOn: r.effective_on, version: r.version, value: r.value, source: r.source, checkedOn: r.checked_on, how: r.how });

/** 中身（`value`）を除いた列。日付は文字のまま読む。 */
const COLUMNS = `id, table_id, effective_on::text, version, state, value_hash, source, files, checks, diff, eyes, error, built_at, entered_id, entered_by, entered_at, confirmed_by, confirmed_at, withdrawn_by, withdrawn_at, note`;

/** PostgreSQL の置き場。 */
export class PostgresLawTableStore implements LawTableStore {
  /** @param pool 運営の専用のロール（`m2office_ops`）の接続 */
  constructor(private readonly pool: Pick<pg.Pool, 'query'>) {}

  async entries(): Promise<LawTableEntry[]> {
    const { rows } = await this.pool.query(`select ${COLUMNS} from ops.law_tables where state <> 'withdrawn' or withdrawn_at > now() - interval '1 year' order by effective_on desc, table_id, built_at desc limit 200`);
    return rows.map(toEntry);
  }

  async entry(id: string): Promise<LawTableEntry | null> {
    const { rows } = await this.pool.query(`select ${COLUMNS} from ops.law_tables where id = $1`, [id]);
    return rows[0] ? toEntry(rows[0]) : null;
  }

  async value(id: string): Promise<LawTableValue | null> {
    return ((await this.pool.query('select value from ops.law_tables where id = $1', [id])).rows[0]?.value ?? null) as LawTableValue | null;
  }

  async saveDraft(b: BuiltLawTable, at: Date): Promise<boolean> {
    for (const f of b.files) await this.pool.query('insert into ops.law_files (sha256, url, bytes) values ($1, $2, $3) on conflict (sha256) do nothing', [f.sha256, f.url, Buffer.from(f.bytes)]);
    const { rowCount } = await this.pool.query(
      `insert into ops.law_tables (id, table_id, effective_on, version, value, value_hash, source, files, checks, diff, eyes, error, built_at)
       values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13)
       on conflict (table_id, effective_on) where state <> 'withdrawn' do update set version = excluded.version, value = excluded.value, value_hash = excluded.value_hash, source = excluded.source,
         files = excluded.files, checks = excluded.checks, diff = excluded.diff, eyes = excluded.eyes, error = excluded.error, built_at = excluded.built_at
       where law_tables.state = 'draft'`,
      [randomUUID(), b.table, b.effectiveOn, b.version, b.value === null ? null : JSON.stringify(b.value), b.valueHash, b.source, JSON.stringify(b.files.map(({ bytes: _bytes, ...f }) => f)),
        JSON.stringify(b.checks), JSON.stringify({ changed: b.changed, rows: b.diff }), JSON.stringify(b.eyes), b.error, at.toISOString()],
    );
    return (rowCount ?? 0) > 0;
  }

  async pruneDrafts(keep: string[]): Promise<void> {
    await this.pool.query(`delete from ops.law_tables where state = 'draft' and not (table_id || ':' || effective_on::text = any($1::text[]))`, [keep]);
  }

  async enter(id: string, valueHash: string, by: LawTableActor, how: string, second: boolean): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update ops.law_tables set state = $2, entered_id = $3, entered_by = $4, entered_at = now(), how = $5 where id = $1 and state = 'draft' and value is not null and value_hash = $6`,
      [id, second ? 'waiting' : 'active', by.id, by.name, how, valueHash]);
    return (rowCount ?? 0) > 0;
  }

  async confirm(id: string, by: LawTableActor, single: boolean): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update ops.law_tables set state = 'active', confirmed_by = $3, confirmed_at = now() where id = $1 and state = 'waiting' and (entered_id <> $2 or $4::boolean)`, [id, by.id, by.name, single]);
    return (rowCount ?? 0) > 0;
  }

  async sendBack(id: string): Promise<boolean> {
    return ((await this.pool.query(`update ops.law_tables set state = 'draft', entered_id = '', entered_by = '', entered_at = null, how = '' where id = $1 and state = 'waiting'`, [id])).rowCount ?? 0) > 0;
  }

  async withdraw(id: string, by: LawTableActor, note: string): Promise<boolean> {
    return ((await this.pool.query(`update ops.law_tables set state = 'withdrawn', withdrawn_by = $2, withdrawn_at = now(), note = $3 where id = $1 and state = 'active'`, [id, by.name, note])).rowCount ?? 0) > 0;
  }

  async active(): Promise<EnteredLawTable[]> {
    return (await this.pool.query('select * from m2o_law_tables()')).rows.map(toEnteredLawTable);
  }

  async usage(version: string): Promise<number> {
    return Number((await this.pool.query('select ops.law_table_usage($1) as n', [version])).rows[0]?.n ?? 0);
  }

  async notice(version: string, title: string, body: string): Promise<number> {
    return Number((await this.pool.query('select ops.law_table_notice($1, $2, $3) as n', [version, title, body])).rows[0]?.n ?? 0);
  }
}

type MemoryRow = LawTableEntry & { value: LawTableValue | null; how: string };

/** 自動テストの置き場。 */
export class MemoryLawTableStore implements LawTableStore {
  readonly rows: MemoryRow[] = [];
  readonly notices: { version: string; title: string; body: string }[] = [];
  /** その版で確定した給与のある会社の数。 */
  readonly used = new Map<string, number>();

  private find(id: string, state: LawTableEntry['state']) { return this.rows.find((r) => r.id === id && r.state === state); }
  async entries() { return this.rows.map(({ value: _v, how: _h, ...r }) => structuredClone(r)); }
  async entry(id: string) { return (await this.entries()).find((r) => r.id === id) ?? null; }
  async value(id: string) { return this.rows.find((r) => r.id === id)?.value ?? null; }
  async saveDraft(b: BuiltLawTable, at: Date) {
    const old = this.rows.find((r) => r.table === b.table && r.effectiveOn === b.effectiveOn && r.state !== 'withdrawn');
    if (old && old.state !== 'draft') return false;
    const row: MemoryRow = {
      ...b, id: old?.id ?? randomUUID(), state: 'draft', files: b.files.map(({ bytes: _bytes, ...f }) => f), builtAt: at.toISOString(),
      enteredBy: '', enteredAt: null, confirmedBy: '', confirmedAt: null, withdrawnBy: '', withdrawnAt: null, note: '', enteredId: '', how: '',
    };
    if (old) Object.assign(old, row); else this.rows.push(row);
    return true;
  }
  async pruneDrafts(keep: string[]) {
    for (let i = this.rows.length - 1; i >= 0; i -= 1) if (this.rows[i]!.state === 'draft' && !keep.includes(`${this.rows[i]!.table}:${this.rows[i]!.effectiveOn}`)) this.rows.splice(i, 1);
  }
  async enter(id: string, valueHash: string, by: LawTableActor, how: string, second: boolean) {
    const r = this.find(id, 'draft');
    if (!r?.value || r.valueHash !== valueHash) return false;
    Object.assign(r, { state: second ? 'waiting' : 'active', enteredId: by.id, enteredBy: by.name, enteredAt: new Date().toISOString(), how });
    return true;
  }
  async confirm(id: string, by: LawTableActor, single: boolean) {
    const r = this.find(id, 'waiting');
    if (!r || (r.enteredId === by.id && !single)) return false;
    Object.assign(r, { state: 'active', confirmedBy: by.name, confirmedAt: new Date().toISOString() });
    return true;
  }
  async sendBack(id: string) {
    const r = this.find(id, 'waiting');
    if (r) Object.assign(r, { state: 'draft', enteredId: '', enteredBy: '', enteredAt: null, how: '' });
    return !!r;
  }
  async withdraw(id: string, by: LawTableActor, note: string) {
    const r = this.find(id, 'active');
    if (r) Object.assign(r, { state: 'withdrawn', withdrawnBy: by.name, withdrawnAt: new Date().toISOString(), note });
    return !!r;
  }
  async active() {
    return this.rows.filter((r) => r.state === 'active').map((r): EnteredLawTable => ({ table: r.table, effectiveOn: r.effectiveOn, version: r.version, value: structuredClone(r.value), source: r.source, checkedOn: (r.confirmedAt ?? r.enteredAt)!.slice(0, 10), how: r.how }));
  }
  async usage(version: string) { return this.used.get(version) ?? 0; }
  async notice(version: string, title: string, body: string) { this.notices.push({ version, title, body }); return this.used.get(version) ?? 0; }
}
