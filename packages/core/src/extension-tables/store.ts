/**
 * @file 宣言で作る拡張機能の表の記録の置き場（仕様書 第50.4.3節、ADR-0154）。PostgreSQL と、自動テスト用のメモリの 2 つ。
 *
 * 拡張機能ごとに表を作らず、会社ごとに分けた共通の置き場 1 つに置く。どの操作も会社（テナント）・拡張機能・表の鍵で絞る
 * （不変則 I-2。会社の境界は行単位の制限でも効く。移行 215）。見える範囲（自分だけ・人の項目の人）は、呼ぶ側が条件で渡す。
 * 足す・直す・消す・戻すは、同じ取引の中で変えた記録に追記する。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';

/** 1 件の記録。 */
export interface ExtRecord {
  id: string;
  tenantId: string;
  extensionId: string;
  table: string;
  /** 項目の鍵 → 値。 */
  data: Record<string, unknown>;
  /** 人の項目に入っている人。 */
  people: string[];
  searchText: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  deletedBy: string | null;
}

/** 変えた記録 1 件。 */
export interface ExtRecordChange {
  recordId: string;
  action: 'create' | 'update' | 'delete' | 'restore';
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  by: string;
  at: string;
}

/** 見える範囲の条件（第50.4.2節）。 */
export type RecordVisibility =
  | { kind: 'all' }
  | { kind: 'own'; userId: string }
  | { kind: 'people'; userId: string };

/** 探す条件。項目の鍵は宣言で確かめたものだけを渡す。 */
export interface RecordQuery {
  visibility: RecordVisibility;
  /** 探すときに使う項目の文字に含まれる言葉（小文字にして比べる）。 */
  text?: string;
  /** 値が等しい（`contains` は複数を選べる選択肢）。 */
  equals?: { key: string; value: string | boolean; contains?: boolean }[];
  /** 日付・日時・数の範囲（両端を含む）。 */
  ranges?: { key: string; from?: string | number; to?: string | number; numeric?: boolean }[];
  sort?: { key: string; dir: 'asc' | 'desc'; numeric?: boolean };
  limit: number;
  offset?: number;
  /** 合計を出す数の項目。 */
  sums?: string[];
  /** 削除の印の付いたものだけを探す（戻すとき）。 */
  deleted?: boolean;
  /** 並べ替えを書かないときに、古い順にする（決まりが古い記録から扱う。第50.6.3節）。 */
  oldestFirst?: boolean;
}

/** まとめる条件（グラフ・かんばんの件数。第50.19.7節）。 */
export interface RecordGroupQuery extends Omit<RecordQuery, 'limit' | 'offset' | 'sort' | 'sums' | 'oldestFirst'> {
  /** まとめる項目。`by` は日付・日時のまとめ方（日時は日本時間の日・月にする）。 */
  group: { key: string; by?: 'day' | 'month' | null; datetime?: boolean };
  /** 合計する数の項目。 */
  sum?: string;
  /** まとまりの数の上限（多いものから）。 */
  max: number;
}

/** まとめた結果。`value` は項目の値（日付は `YYYY-MM-DD` か `YYYY-MM`）。値の無いものは `null`。 */
export interface RecordGroups {
  groups: { value: string | boolean | null; count: number; sum?: number }[];
  /** 当たった記録の全部の数。 */
  total: number;
  /** 上限を超えて出さなかったまとまりの件数と合計（「そのほか」）。 */
  rest: { count: number; sum?: number } | null;
}

/** 探した結果。 */
export interface RecordPage {
  records: ExtRecord[];
  total: number;
  sums: Record<string, number>;
}

export interface ExtRecordStore {
  create(r: ExtRecord): Promise<void>;
  get(tenantId: string, extensionId: string, table: string, id: string): Promise<ExtRecord | null>;
  search(tenantId: string, extensionId: string, table: string, q: RecordQuery): Promise<RecordPage>;
  /** 項目の値ごとに件数（と合計）をまとめる（第50.19.7節）。 */
  group(tenantId: string, extensionId: string, table: string, q: RecordGroupQuery): Promise<RecordGroups>;
  /** 値を書き換える。削除の印の付いたものは書き換えない。 */
  update(tenantId: string, extensionId: string, table: string, id: string, patch: Pick<ExtRecord, 'data' | 'people' | 'searchText'>, by: string, at: string): Promise<ExtRecord | null>;
  /** 削除の印を付ける（`deleted: true`）か外す（`false`）。 */
  setDeleted(tenantId: string, extensionId: string, table: string, id: string, deleted: boolean, by: string, at: string): Promise<ExtRecord | null>;
  history(tenantId: string, extensionId: string, table: string, id: string): Promise<ExtRecordChange[]>;
  /** 削除の印の無い記録の数。表を省けば拡張機能、拡張機能も省けば会社の全体。 */
  count(tenantId: string, extensionId?: string, table?: string): Promise<number>;
  /** その値を持つ記録が、ほかにあるか（重ならない項目）。 */
  exists(tenantId: string, extensionId: string, table: string, key: string, value: string, exceptId?: string): Promise<boolean>;
  /** その記録を参照している記録（参照の項目ごと。見える範囲で絞る）。 */
  referencing(tenantId: string, extensionId: string, refs: { table: string; key: string }[], id: string, limit: number): Promise<ExtRecord[]>;
  /** 拡張機能を削除した・戻した印（Q-394）。 */
  markRemoved(tenantId: string, extensionId: string, removed: boolean, by: string): Promise<void>;
  /** 版を上げて消した項目の印（第50.9節）。`removed: false` で外す。表ごと外したときは項目の鍵を `*` にする。 */
  markFieldRemoved(tenantId: string, extensionId: string, table: string, key: string, removed: boolean): Promise<void>;
  /**
   * 30 日を過ぎたものを消す。削除の印の付いた記録・削除した拡張機能の記録・消した項目の値。
   *
   * @returns 消した記録の数
   */
  purge(tenantId: string, before: string): Promise<number>;
}

type Row = {
  id: string; tenant_id: string; extension_id: string; table_key: string; data: Record<string, unknown>; people: string[]; search_text: string;
  created_by: string; updated_by: string; created_at: Date | string; updated_at: Date | string; deleted_at: Date | string | null; deleted_by: string | null;
};

/** 時刻の列を ISO 8601 にする（接続の設定によって Date でも文字でも返るため、どちらも受ける）。 */
export const isoOf = (v: Date | string): string => (v instanceof Date ? v : new Date(v)).toISOString();

const toRecord = (r: Row): ExtRecord => ({
  id: r.id, tenantId: r.tenant_id, extensionId: r.extension_id, table: r.table_key, data: r.data ?? {}, people: r.people ?? [],
  searchText: r.search_text, createdBy: r.created_by, updatedBy: r.updated_by,
  createdAt: isoOf(r.created_at), updatedAt: isoOf(r.updated_at),
  deletedAt: r.deleted_at ? isoOf(r.deleted_at) : null, deletedBy: r.deleted_by,
});

export class PostgresExtRecordStore implements ExtRecordStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 3, name: 'extension-records' });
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

  private change(c: pg.PoolClient, r: ExtRecord, action: ExtRecordChange['action'], before: Record<string, unknown> | null, after: Record<string, unknown> | null, by: string, at: string) {
    return c.query(
      `insert into extension_record_changes (tenant_id, record_id, extension_id, table_key, action, before, after, changed_by, changed_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [r.tenantId, r.id, r.extensionId, r.table, action, before, after, by, at]);
  }

  async create(r: ExtRecord): Promise<void> {
    await this.tx(r.tenantId, async (c) => {
      await c.query(
        `insert into extension_records (id, tenant_id, extension_id, table_key, data, people, search_text, created_by, updated_by, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $9)`,
        [r.id, r.tenantId, r.extensionId, r.table, r.data, r.people, r.searchText, r.createdBy, r.createdAt]);
      await this.change(c, r, 'create', null, r.data, r.createdBy, r.createdAt);
    });
  }

  async get(tenantId: string, extensionId: string, table: string, id: string): Promise<ExtRecord | null> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query<Row>(`select * from extension_records where tenant_id = $1 and extension_id = $2 and table_key = $3 and id = $4`, [tenantId, extensionId, table, id]);
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    });
  }

  /** 探す条件を SQL の where にする。 */
  private whereOf(tenantId: string, extensionId: string, table: string, q: Omit<RecordQuery, 'limit'>): { params: unknown[]; w: string } {
    const params: unknown[] = [tenantId, extensionId, table];
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const where = ['tenant_id = $1', 'extension_id = $2', 'table_key = $3', q.deleted ? 'deleted_at is not null' : 'deleted_at is null'];
    if (q.visibility.kind === 'own') where.push(`created_by = ${p(q.visibility.userId)}`);
    if (q.visibility.kind === 'people') { const u = p(q.visibility.userId); where.push(`(created_by = ${u} or ${u} = any(people))`); }
    if (q.text?.trim()) where.push(`search_text like ${p(`%${likeEscape(q.text.trim().toLowerCase())}%`)}`);
    for (const e of q.equals ?? []) {
      if (e.contains) where.push(`data -> ${p(e.key)} ? ${p(String(e.value))}`);
      else if (typeof e.value === 'boolean') where.push(`(data -> ${p(e.key)})::text = ${p(String(e.value))}`);
      else where.push(`data ->> ${p(e.key)} = ${p(e.value)}`);
    }
    for (const r of q.ranges ?? []) {
      const col = r.numeric ? `(data ->> ${p(r.key)})::numeric` : `data ->> ${p(r.key)}`;
      if (r.from !== undefined) where.push(`${col} >= ${p(r.from)}`);
      if (r.to !== undefined) where.push(`${col} <= ${p(r.to)}`);
    }
    return { params, w: where.join(' and ') };
  }

  async group(tenantId: string, extensionId: string, table: string, q: RecordGroupQuery): Promise<RecordGroups> {
    const { params, w } = this.whereOf(tenantId, extensionId, table, q);
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const k = p(q.group.key);
    const len = q.group.by === 'day' ? 10 : q.group.by === 'month' ? 7 : null;
    // 日時は日本時間の日付にしてからまとめる（第50.4.1節）
    const raw = q.group.datetime && len
      ? `to_char((data ->> ${k})::timestamptz at time zone 'Asia/Tokyo', 'YYYY-MM-DD')`
      : `data ->> ${k}`;
    const expr = len ? `left(${raw}, ${len})` : raw;
    const sumCol = q.sum ? (() => { const x = p(q.sum); return `, coalesce(sum(case when jsonb_typeof(data -> ${x}) = 'number' then (data ->> ${x})::numeric end), 0)::text as s`; })() : '';
    return this.tx(tenantId, async (c) => {
      const res = await c.query<{ v: string | null; n: string; s?: string; t: string | null }>(
        `select ${expr} as v, count(*)::text as n${sumCol}, max(jsonb_typeof(data -> ${k})) as t from extension_records where ${w} group by 1 order by count(*) desc, 1 asc nulls last`, params);
      const all = res.rows.map((x) => ({
        value: x.v === null ? null : x.t === 'boolean' && !len ? x.v === 'true' : x.v,
        count: Number(x.n), ...(q.sum ? { sum: Number(x.s ?? 0) } : {}),
      }));
      return splitGroups(all, q.max, !!q.sum);
    });
  }

  async search(tenantId: string, extensionId: string, table: string, q: RecordQuery): Promise<RecordPage> {
    const { params, w } = this.whereOf(tenantId, extensionId, table, q);
    return this.tx(tenantId, async (c) => {
      // 合計の項目の引数は数えるほうの問い合わせにだけ渡す（使わない引数があると型が決まらず断られる）
      const headParams = [...params];
      const hp = (v: unknown) => { headParams.push(v); return `$${headParams.length}`; };
      const sumCols = (q.sums ?? []).map((k, i) => { const x = hp(k); return `coalesce(sum(case when jsonb_typeof(data -> ${x}) = 'number' then (data ->> ${x})::numeric end), 0)::text as s${i}`; });
      const head = await c.query<Record<string, string>>(`select count(*)::text as __n${sumCols.length ? `, ${sumCols.join(', ')}` : ''} from extension_records where ${w}`, headParams);
      const sums = Object.fromEntries((q.sums ?? []).map((k, i) => [k, Number(head.rows[0]?.[`s${i}`] ?? 0)]));
      const sortParams = [...params];
      const sp = (v: unknown) => { sortParams.push(v); return `$${sortParams.length}`; };
      const order = q.sort
        ? `${q.sort.numeric ? `(data ->> ${sp(q.sort.key)})::numeric` : `data ->> ${sp(q.sort.key)}`} ${q.sort.dir === 'desc' ? 'desc' : 'asc'} nulls last, created_at desc`
        : q.oldestFirst ? 'created_at asc' : 'created_at desc';
      const rows = await c.query<Row>(`select * from extension_records where ${w} order by ${order} limit ${sp(q.limit)} offset ${sp(q.offset ?? 0)}`, sortParams);
      return { records: rows.rows.map(toRecord), total: Number(head.rows[0]?.['__n'] ?? 0), sums };
    });
  }

  async update(tenantId: string, extensionId: string, table: string, id: string, patch: Pick<ExtRecord, 'data' | 'people' | 'searchText'>, by: string, at: string): Promise<ExtRecord | null> {
    return this.tx(tenantId, async (c) => {
      const before = await c.query<Row>(`select * from extension_records where tenant_id = $1 and extension_id = $2 and table_key = $3 and id = $4 and deleted_at is null for update`, [tenantId, extensionId, table, id]);
      if (!before.rows[0]) return null;
      const res = await c.query<Row>(
        `update extension_records set data = $5, people = $6, search_text = $7, updated_by = $8, updated_at = $9
         where tenant_id = $1 and extension_id = $2 and table_key = $3 and id = $4 returning *`,
        [tenantId, extensionId, table, id, patch.data, patch.people, patch.searchText, by, at]);
      const r = toRecord(res.rows[0]!);
      await this.change(c, r, 'update', before.rows[0].data, r.data, by, at);
      return r;
    });
  }

  async setDeleted(tenantId: string, extensionId: string, table: string, id: string, deleted: boolean, by: string, at: string): Promise<ExtRecord | null> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query<Row>(
        `update extension_records set deleted_at = ${deleted ? '$5::timestamptz' : 'null'}, deleted_by = ${deleted ? '$6' : 'null'}, updated_by = $6, updated_at = $5
         where tenant_id = $1 and extension_id = $2 and table_key = $3 and id = $4 and deleted_at is ${deleted ? '' : 'not '}null returning *`,
        [tenantId, extensionId, table, id, at, by]);
      if (!res.rows[0]) return null;
      const r = toRecord(res.rows[0]);
      await this.change(c, r, deleted ? 'delete' : 'restore', deleted ? r.data : null, deleted ? null : r.data, by, at);
      return r;
    });
  }

  async history(tenantId: string, extensionId: string, table: string, id: string): Promise<ExtRecordChange[]> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query<{ record_id: string; action: ExtRecordChange['action']; before: Record<string, unknown> | null; after: Record<string, unknown> | null; changed_by: string; changed_at: Date | string }>(
        `select record_id, action, before, after, changed_by, changed_at from extension_record_changes
         where tenant_id = $1 and extension_id = $2 and table_key = $3 and record_id = $4 order by changed_at, id`, [tenantId, extensionId, table, id]);
      return res.rows.map((r) => ({ recordId: r.record_id, action: r.action, before: r.before, after: r.after, by: r.changed_by, at: isoOf(r.changed_at) }));
    });
  }

  async count(tenantId: string, extensionId?: string, table?: string): Promise<number> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query<{ n: string }>(
        `select count(*)::text as n from extension_records where tenant_id = $1 and deleted_at is null
           and ($2::text is null or extension_id = $2) and ($3::text is null or table_key = $3)`, [tenantId, extensionId ?? null, table ?? null]);
      return Number(res.rows[0]?.n ?? 0);
    });
  }

  async exists(tenantId: string, extensionId: string, table: string, key: string, value: string, exceptId?: string): Promise<boolean> {
    return this.tx(tenantId, async (c) => {
      const res = await c.query(
        `select 1 from extension_records where tenant_id = $1 and extension_id = $2 and table_key = $3 and deleted_at is null
           and data ->> $4 = $5 and ($6::text is null or id <> $6) limit 1`, [tenantId, extensionId, table, key, value, exceptId ?? null]);
      return (res.rowCount ?? 0) > 0;
    });
  }

  async referencing(tenantId: string, extensionId: string, refs: { table: string; key: string }[], id: string, limit: number): Promise<ExtRecord[]> {
    if (refs.length === 0) return [];
    return this.tx(tenantId, async (c) => {
      const params: unknown[] = [tenantId, extensionId, id];
      const ors = refs.map((r) => { params.push(r.table, r.key); return `(table_key = $${params.length - 1} and data ->> $${params.length} = $3)`; });
      params.push(limit);
      const res = await c.query<Row>(`select * from extension_records where tenant_id = $1 and extension_id = $2 and deleted_at is null and (${ors.join(' or ')})
        order by created_at desc limit $${params.length}`, params);
      return res.rows.map(toRecord);
    });
  }

  async markRemoved(tenantId: string, extensionId: string, removed: boolean, by: string): Promise<void> {
    await this.tx(tenantId, (c) => (removed
      ? c.query(`insert into extension_removals (tenant_id, extension_id, removed_by) values ($1, $2, $3) on conflict (tenant_id, extension_id) do nothing`, [tenantId, extensionId, by])
      : c.query(`delete from extension_removals where tenant_id = $1 and extension_id = $2`, [tenantId, extensionId])));
  }

  async markFieldRemoved(tenantId: string, extensionId: string, table: string, key: string, removed: boolean): Promise<void> {
    await this.tx(tenantId, (c) => (removed
      ? c.query(`insert into extension_field_removals (tenant_id, extension_id, table_key, field_key) values ($1, $2, $3, $4) on conflict do nothing`, [tenantId, extensionId, table, key])
      : c.query(`delete from extension_field_removals where tenant_id = $1 and extension_id = $2 and table_key = $3 and field_key = $4`, [tenantId, extensionId, table, key])));
  }

  async purge(tenantId: string, before: string): Promise<number> {
    return this.tx(tenantId, async (c) => {
      const gone = await c.query<{ extension_id: string }>(`delete from extension_removals where tenant_id = $1 and removed_at < $2 returning extension_id`, [tenantId, before]);
      const exts = gone.rows.map((r) => r.extension_id);
      let n = 0;
      if (exts.length > 0) {
        await c.query(`delete from extension_record_changes where tenant_id = $1 and extension_id = any($2)`, [tenantId, exts]);
        n += (await c.query(`delete from extension_records where tenant_id = $1 and extension_id = any($2)`, [tenantId, exts])).rowCount ?? 0;
        await c.query(`delete from extension_field_removals where tenant_id = $1 and extension_id = any($2)`, [tenantId, exts]);
      }
      const old = await c.query<{ id: string }>(`delete from extension_records where tenant_id = $1 and deleted_at < $2 returning id`, [tenantId, before]);
      if (old.rows.length > 0) await c.query(`delete from extension_record_changes where tenant_id = $1 and record_id = any($2)`, [tenantId, old.rows.map((r) => r.id)]);
      n += old.rows.length;
      const fields = await c.query<{ extension_id: string; table_key: string; field_key: string }>(
        `delete from extension_field_removals where tenant_id = $1 and removed_at < $2 returning extension_id, table_key, field_key`, [tenantId, before]);
      for (const f of fields.rows) {
        // 「*」は表ごと外したもの（第50.9節「表を消す」）
        if (f.field_key === '*') {
          n += (await c.query(`delete from extension_records where tenant_id = $1 and extension_id = $2 and table_key = $3`, [tenantId, f.extension_id, f.table_key])).rowCount ?? 0;
          await c.query(`delete from extension_record_changes where tenant_id = $1 and extension_id = $2 and table_key = $3`, [tenantId, f.extension_id, f.table_key]);
        } else {
          await c.query(`update extension_records set data = data - $4 where tenant_id = $1 and extension_id = $2 and table_key = $3 and data ? $4`, [tenantId, f.extension_id, f.table_key, f.field_key]);
        }
      }
      return n;
    });
  }
}

/** `like` の特別な文字を外す。 */
function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** 自動テスト用のメモリの置き場。PostgreSQL の置き場と同じ振る舞いをする。 */
export class MemoryExtRecordStore implements ExtRecordStore {
  readonly records: ExtRecord[] = [];
  readonly changes: (ExtRecordChange & { tenantId: string; extensionId: string; table: string })[] = [];
  readonly removals = new Map<string, string>();
  readonly fieldRemovals = new Map<string, string>();

  private find(tenantId: string, extensionId: string, table: string, id: string) {
    return this.records.find((r) => r.tenantId === tenantId && r.extensionId === extensionId && r.table === table && r.id === id);
  }

  private log(r: ExtRecord, action: ExtRecordChange['action'], before: Record<string, unknown> | null, after: Record<string, unknown> | null, by: string, at: string) {
    this.changes.push({ tenantId: r.tenantId, extensionId: r.extensionId, table: r.table, recordId: r.id, action, before, after, by, at });
  }

  async create(r: ExtRecord): Promise<void> {
    this.records.push(structuredClone(r));
    this.log(r, 'create', null, r.data, r.createdBy, r.createdAt);
  }

  async get(tenantId: string, extensionId: string, table: string, id: string): Promise<ExtRecord | null> {
    const r = this.find(tenantId, extensionId, table, id);
    return r ? structuredClone(r) : null;
  }

  async group(tenantId: string, extensionId: string, table: string, q: RecordGroupQuery): Promise<RecordGroups> {
    const rows = this.filtered(tenantId, extensionId, table, q);
    const keyOf = (r: ExtRecord): string | boolean | null => {
      const v = r.data[q.group.key];
      if (v === null || v === undefined || v === '') return null;
      if (typeof v === 'boolean') return v;
      const len = q.group.by === 'day' ? 10 : q.group.by === 'month' ? 7 : null;
      if (!len) return String(v);
      const d = q.group.datetime ? new Date(Date.parse(String(v)) + 9 * 3_600_000).toISOString() : String(v);
      return d.slice(0, len);
    };
    const m = new Map<string | boolean | null, { count: number; sum: number }>();
    for (const r of rows) {
      const k = keyOf(r);
      const g = m.get(k) ?? { count: 0, sum: 0 };
      g.count++;
      if (q.sum && typeof r.data[q.sum] === 'number') g.sum += r.data[q.sum] as number;
      m.set(k, g);
    }
    const all = [...m].map(([value, g]) => ({ value, count: g.count, ...(q.sum ? { sum: g.sum } : {}) }))
      .sort((a, b) => b.count - a.count || (a.value === null ? 1 : b.value === null ? -1 : String(a.value).localeCompare(String(b.value))));
    return splitGroups(all, q.max, !!q.sum);
  }

  /** 探す条件に当たる記録（並べ替えの前）。 */
  private filtered(tenantId: string, extensionId: string, table: string, q: Omit<RecordQuery, 'limit'>): ExtRecord[] {
    const v = q.visibility;
    let rows = this.records.filter((r) => r.tenantId === tenantId && r.extensionId === extensionId && r.table === table && (q.deleted ? r.deletedAt !== null : r.deletedAt === null));
    if (v.kind === 'own') rows = rows.filter((r) => r.createdBy === v.userId);
    if (v.kind === 'people') rows = rows.filter((r) => r.createdBy === v.userId || r.people.includes(v.userId));
    if (q.text?.trim()) rows = rows.filter((r) => r.searchText.includes(q.text!.trim().toLowerCase()));
    for (const e of q.equals ?? []) {
      rows = rows.filter((r) => (e.contains ? Array.isArray(r.data[e.key]) && (r.data[e.key] as unknown[]).includes(e.value) : typeof e.value === 'boolean' ? r.data[e.key] === e.value : String(r.data[e.key] ?? '') === e.value));
    }
    for (const g of q.ranges ?? []) {
      const val = (r: ExtRecord) => (g.numeric ? Number(r.data[g.key]) : String(r.data[g.key] ?? ''));
      rows = rows.filter((r) => r.data[g.key] !== null && r.data[g.key] !== undefined && (g.from === undefined || val(r) >= g.from) && (g.to === undefined || val(r) <= g.to));
    }
    return rows;
  }

  async search(tenantId: string, extensionId: string, table: string, q: RecordQuery): Promise<RecordPage> {
    const rows = this.filtered(tenantId, extensionId, table, q);
    const sums = Object.fromEntries((q.sums ?? []).map((k) => [k, rows.reduce((n, r) => n + (typeof r.data[k] === 'number' ? (r.data[k] as number) : 0), 0)]));
    const sorted = [...rows].sort((a, b) => (q.oldestFirst ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt)));
    if (q.sort) {
      const s = q.sort;
      const key = (r: ExtRecord) => r.data[s.key];
      sorted.sort((a, b) => {
        const x = key(a); const y = key(b);
        if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
        if (y === null || y === undefined) return -1;
        const c = s.numeric ? Number(x) - Number(y) : String(x).localeCompare(String(y));
        return s.dir === 'desc' ? -c : c;
      });
    }
    const off = q.offset ?? 0;
    return { records: sorted.slice(off, off + q.limit).map((r) => structuredClone(r)), total: rows.length, sums };
  }

  async update(tenantId: string, extensionId: string, table: string, id: string, patch: Pick<ExtRecord, 'data' | 'people' | 'searchText'>, by: string, at: string): Promise<ExtRecord | null> {
    const r = this.find(tenantId, extensionId, table, id);
    if (!r || r.deletedAt) return null;
    const before = r.data;
    Object.assign(r, { data: structuredClone(patch.data), people: [...patch.people], searchText: patch.searchText, updatedBy: by, updatedAt: at });
    this.log(r, 'update', before, r.data, by, at);
    return structuredClone(r);
  }

  async setDeleted(tenantId: string, extensionId: string, table: string, id: string, deleted: boolean, by: string, at: string): Promise<ExtRecord | null> {
    const r = this.find(tenantId, extensionId, table, id);
    if (!r || (r.deletedAt !== null) === deleted) return null;
    Object.assign(r, { deletedAt: deleted ? at : null, deletedBy: deleted ? by : null, updatedBy: by, updatedAt: at });
    this.log(r, deleted ? 'delete' : 'restore', deleted ? r.data : null, deleted ? null : r.data, by, at);
    return structuredClone(r);
  }

  async history(tenantId: string, extensionId: string, table: string, id: string): Promise<ExtRecordChange[]> {
    return this.changes.filter((c) => c.tenantId === tenantId && c.extensionId === extensionId && c.table === table && c.recordId === id)
      .map(({ recordId, action, before, after, by, at }) => ({ recordId, action, before, after, by, at }));
  }

  async count(tenantId: string, extensionId?: string, table?: string): Promise<number> {
    return this.records.filter((r) => r.tenantId === tenantId && !r.deletedAt && (!extensionId || r.extensionId === extensionId) && (!table || r.table === table)).length;
  }

  async exists(tenantId: string, extensionId: string, table: string, key: string, value: string, exceptId?: string): Promise<boolean> {
    return this.records.some((r) => r.tenantId === tenantId && r.extensionId === extensionId && r.table === table && !r.deletedAt && r.id !== exceptId && String(r.data[key] ?? '') === value);
  }

  async referencing(tenantId: string, extensionId: string, refs: { table: string; key: string }[], id: string, limit: number): Promise<ExtRecord[]> {
    return this.records.filter((r) => r.tenantId === tenantId && r.extensionId === extensionId && !r.deletedAt && refs.some((x) => x.table === r.table && r.data[x.key] === id))
      .slice(0, limit).map((r) => structuredClone(r));
  }

  async markRemoved(tenantId: string, extensionId: string, removed: boolean): Promise<void> {
    const k = `${tenantId}\u0000${extensionId}`;
    if (removed) { if (!this.removals.has(k)) this.removals.set(k, new Date().toISOString()); } else this.removals.delete(k);
  }

  async markFieldRemoved(tenantId: string, extensionId: string, table: string, key: string, removed: boolean): Promise<void> {
    const k = [tenantId, extensionId, table, key].join('\u0000');
    if (removed) { if (!this.fieldRemovals.has(k)) this.fieldRemovals.set(k, new Date().toISOString()); } else this.fieldRemovals.delete(k);
  }

  async purge(tenantId: string, before: string): Promise<number> {
    let n = 0;
    for (const [k, at] of [...this.removals]) {
      const [t, ext] = k.split('\u0000');
      if (t !== tenantId || at >= before) continue;
      this.removals.delete(k);
      for (let i = this.records.length - 1; i >= 0; i--) if (this.records[i]!.tenantId === t && this.records[i]!.extensionId === ext) { this.records.splice(i, 1); n++; }
    }
    for (let i = this.records.length - 1; i >= 0; i--) {
      const r = this.records[i]!;
      if (r.tenantId === tenantId && r.deletedAt && r.deletedAt < before) { this.records.splice(i, 1); n++; }
    }
    for (const [k, at] of [...this.fieldRemovals]) {
      const [t, ext, table, key] = k.split('\u0000');
      if (t !== tenantId || at >= before) continue;
      this.fieldRemovals.delete(k);
      if (key === '*') {
        for (let i = this.records.length - 1; i >= 0; i--) if (this.records[i]!.tenantId === t && this.records[i]!.extensionId === ext && this.records[i]!.table === table) { this.records.splice(i, 1); n++; }
        continue;
      }
      for (const r of this.records) if (r.tenantId === t && r.extensionId === ext && r.table === table) delete r.data[key!];
    }
    return n;
  }
}

/** まとまりを上限で切り、残りを「そのほか」にまとめる。 */
function splitGroups(all: RecordGroups['groups'], max: number, withSum: boolean): RecordGroups {
  const total = all.reduce((n, g) => n + g.count, 0);
  if (all.length <= max) return { groups: all, total, rest: null };
  const rest = all.slice(max);
  return {
    groups: all.slice(0, max), total,
    rest: { count: rest.reduce((n, g) => n + g.count, 0), ...(withSum ? { sum: rest.reduce((n, g) => n + (g.sum ?? 0), 0) } : {}) },
  };
}
