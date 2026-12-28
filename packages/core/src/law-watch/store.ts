/**
 * @file 制度の見張りの置き場（仕様書 第59.8節）。運営の表（`ops.law_*`）だけを使い、会社のデータには触れない。
 *
 * マスター管理のサーバーが、運営の専用のロールの接続で使う。自動テストは {@link MemoryLawWatchStore}。
 */

import type pg from 'pg';
import type { LawRun, LawTriage, LawWatchChange } from '@m2office/shared';
import { BROKEN_CHAR } from '../competitors/fetcher.js';
import { toLawGapRow, type LawGapRow } from '../law-bulletins/gaps.js';
import { changeCode } from './handled.js';

/** 見る先 1 つの記録。 */
export interface LawSourceRecord {
  id: string;
  lastRunAt: string | null;
  lastOkAt: string | null;
  fails: number;
  error: string;
  /** 前に見た行の印。 */
  seen: string[];
  pending: { text: string; url: string | null }[];
  note: string;
}

/** 足す変更（番号・状態・日時は置き場が付ける）。 */
export type NewLawChange = Omit<LawWatchChange, 'code' | 'triage' | 'tellNote' | 'status' | 'statusNote' | 'handledBy' | 'handledAt' | 'createdAt' | 'also'> & { dedupeKey: string };

/** 読み直しで替えるところ。 */
export type LawChangeText = Pick<LawWatchChange, 'kind' | 'what' | 'quote' | 'stage' | 'from' | 'to' | 'boundary' | 'audience' | 'areas' | 'taxRows' | 'unverified'>;

/** 見回りの終わりに書く数。 */
export type LawRunResult = Pick<LawRun, 'read' | 'failed' | 'found' | 'skipped' | 'costJpy'> & { tokens: number };

/** 置き場の口。 */
export interface LawWatchStore {
  sources(): Promise<LawSourceRecord[]>;
  saveSource(r: LawSourceRecord): Promise<void>;
  /** 変更を足す。同じ印のものがあれば足さず、その番号を返す。 */
  addChange(c: NewLawChange): Promise<{ id: string; added: boolean }>;
  /** 同じ変更を伝えるほかのページを書き足す。 */
  addAlso(id: string, page: { title: string; url: string }): Promise<void>;
  /** 見つけた変更（新しい順）。`all` でなければ、未処理と 1 年以内に処理したもの。 */
  changes(limit?: number): Promise<LawWatchChange[]>;
  change(id: string): Promise<LawWatchChange | null>;
  /** 状態を変える。 @returns 変えられたか（無ければ `false`） */
  setStatus(id: string, status: LawWatchChange['status'], note: string, by: string): Promise<boolean>;
  /** 「確かめる」「対応待ち」のもの（直した版が入ったかを見る）。 */
  waiting(): Promise<(LawWatchChange & { dedupeKey: string })[]>;
  /** 対応待ちの変更と、会社に知らせた文（会社の画面に出るかを見る。第59.7.1節）。 */
  gapRows(): Promise<LawGapRow[]>;
  /** AI の見立てを書く。 */
  saveTriage(id: string, t: LawTriage): Promise<void>;
  /** 会社に知らせる文を作れなかったわけを書く（空なら消す）。 */
  saveTellNote(id: string, note: string): Promise<void>;
  /** 読み直した中身に替える。見立てと、文を作れなかったわけは消す（読み直した文でやり直すため）。番号と状態は変えない。 */
  rewriteChange(id: string, c: LawChangeText): Promise<void>;
  /** 文字化けした題名を、正しく読めた題名に直す（「ほかのページ」の題名も）。化けていない題名には触れない。 */
  retitle(url: string, title: string): Promise<void>;
  /** 月のまとめを送ったか。 */
  digestSent(month: string): Promise<boolean>;
  saveDigest(month: string, body: string): Promise<void>;
  /** 見回りを始める。ほかの見回りが動いていれば `null`。 */
  startRun(trigger: LawRun['trigger'], by: string, now: Date): Promise<string | null>;
  finishRun(id: string, r: LawRunResult): Promise<void>;
  lastRun(trigger?: LawRun['trigger']): Promise<LawRun | null>;
  /** 見回りの外で使った AI の費用を、最後の見回りに足す（運営の鍵の今月の上限に数えるため）。 */
  addCost(tokens: number, costJpy: number): Promise<void>;
  /** まだ知らせていない変更を取り出し、知らせた印を付ける。 */
  markNotified(ids: string[]): Promise<void>;
  unnotified(): Promise<LawWatchChange[]>;
}

/** 動いたままの見回りを、止まったものとみなすまでの時間（途中でサーバーが再起動したとき）。 */
const RUN_STALE_MS = 2 * 3_600_000;

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/* eslint-disable @typescript-eslint/no-explicit-any */
const toChange = (r: any): LawWatchChange => ({
  id: r.id, code: changeCode(r.dedupe_key), sourceId: r.source_id, kind: r.kind, title: r.title, what: r.what, quote: r.quote, url: r.url, publishedOn: r.published_on, stage: r.stage,
  from: r.from_on, to: r.to_on, boundary: r.boundary, audience: r.audience, areas: r.areas, taxRows: r.tax_rows, unverified: r.unverified, also: r.also, triage: r.triage ?? null, tellNote: r.tell_note,
  status: r.status, statusNote: r.status_note, handledBy: r.handled_by, handledAt: iso(r.handled_at), createdAt: iso(r.created_at)!,
});
const toRun = (r: any): LawRun => ({
  id: r.id, trigger: r.trigger, startedAt: iso(r.started_at)!, finishedAt: iso(r.finished_at), read: r.read_count, failed: r.failed, found: r.found, skipped: r.skipped, costJpy: Number(r.cost_jpy),
});

/** 日付は文字のまま読む（時差で 1 日ずれないように）。 */
const CHANGE_COLUMNS = `id, dedupe_key, source_id, kind, title, what, quote, url, published_on::text, stage, from_on::text, to_on::text, boundary, audience, areas, tax_rows, unverified, also, triage, tell_note,
  status, status_note, handled_by, handled_at, created_at`;

/** PostgreSQL の置き場。 */
export class PostgresLawWatchStore implements LawWatchStore {
  /** @param pool 運営の専用のロール（`m2office_ops`）の接続 */
  constructor(private readonly pool: Pick<pg.Pool, 'query'>) {}

  async sources(): Promise<LawSourceRecord[]> {
    const { rows } = await this.pool.query('select * from ops.law_sources');
    return rows.map((r) => ({ id: r.id, lastRunAt: iso(r.last_run_at), lastOkAt: iso(r.last_ok_at), fails: r.fails, error: r.error, seen: r.seen, pending: r.pending, note: r.note }));
  }

  async saveSource(r: LawSourceRecord): Promise<void> {
    await this.pool.query(
      `insert into ops.law_sources (id, last_run_at, last_ok_at, fails, error, seen, pending, note) values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)
       on conflict (id) do update set last_run_at = excluded.last_run_at, last_ok_at = excluded.last_ok_at, fails = excluded.fails, error = excluded.error,
         seen = excluded.seen, pending = excluded.pending, note = excluded.note`,
      [r.id, r.lastRunAt, r.lastOkAt, r.fails, r.error, JSON.stringify(r.seen), JSON.stringify(r.pending), r.note],
    );
  }

  async addChange(c: NewLawChange): Promise<{ id: string; added: boolean }> {
    const { rows } = await this.pool.query(
      `insert into ops.law_changes (id, dedupe_key, source_id, kind, title, what, quote, url, published_on, stage, from_on, to_on, boundary, audience, areas, tax_rows, unverified)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17) on conflict (dedupe_key) do nothing returning id`,
      [c.id, c.dedupeKey, c.sourceId, c.kind, c.title, c.what, c.quote, c.url, c.publishedOn, c.stage, c.from, c.to, c.boundary, c.audience, c.areas, JSON.stringify(c.taxRows), c.unverified],
    );
    if (rows[0]) return { id: rows[0].id, added: true };
    const { rows: old } = await this.pool.query('select id from ops.law_changes where dedupe_key = $1', [c.dedupeKey]);
    return { id: old[0]?.id ?? c.id, added: false };
  }

  async addAlso(id: string, page: { title: string; url: string }): Promise<void> {
    await this.pool.query(
      `update ops.law_changes set also = also || jsonb_build_array(jsonb_build_object('title', $2::text, 'url', $3::text))
        where id = $1 and jsonb_array_length(also) < 20 and url <> $3 and not exists (select 1 from jsonb_array_elements(also) a where a->>'url' = $3 and a->>'title' = $2)`,
      [id, page.title, page.url],
    );
  }

  async changes(limit = 200): Promise<LawWatchChange[]> {
    const { rows } = await this.pool.query(
      `select ${CHANGE_COLUMNS} from ops.law_changes where status in ('open', 'dev') or handled_at > now() - interval '1 year' order by (status in ('open', 'dev')) desc, created_at desc, id limit $1`, [limit]);
    return rows.map(toChange);
  }

  async change(id: string): Promise<LawWatchChange | null> {
    const { rows } = await this.pool.query(`select ${CHANGE_COLUMNS} from ops.law_changes where id = $1`, [id]);
    return rows[0] ? toChange(rows[0]) : null;
  }

  async setStatus(id: string, status: LawWatchChange['status'], note: string, by: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `update ops.law_changes set status = $2, status_note = $3, handled_by = $4, handled_at = case when $2 = 'open' then null else now() end where id = $1`, [id, status, note, status === 'open' ? '' : by]);
    return (rowCount ?? 0) > 0;
  }

  async waiting() {
    const { rows } = await this.pool.query(`select ${CHANGE_COLUMNS} from ops.law_changes where status in ('open', 'dev') order by created_at desc, id limit 1000`);
    return rows.map((r) => ({ ...toChange(r), dedupeKey: r.dedupe_key as string }));
  }

  async gapRows(): Promise<LawGapRow[]> {
    return (await this.pool.query('select * from m2o_law_gaps()')).rows.map(toLawGapRow);
  }

  async saveTriage(id: string, t: LawTriage): Promise<void> {
    await this.pool.query('update ops.law_changes set triage = $2::jsonb where id = $1', [id, JSON.stringify(t)]);
  }

  async saveTellNote(id: string, note: string): Promise<void> {
    await this.pool.query('update ops.law_changes set tell_note = $2 where id = $1', [id, note.slice(0, 300)]);
  }

  async rewriteChange(id: string, c: LawChangeText): Promise<void> {
    await this.pool.query(
      `update ops.law_changes set kind = $2, what = $3, quote = $4, stage = $5, from_on = $6, to_on = $7, boundary = $8, audience = $9, areas = $10, tax_rows = $11::jsonb, unverified = $12, triage = null, tell_note = '' where id = $1`,
      [id, c.kind, c.what, c.quote, c.stage, c.from, c.to, c.boundary, c.audience, c.areas, JSON.stringify(c.taxRows), c.unverified]);
  }

  async retitle(url: string, title: string): Promise<void> {
    await this.pool.query('update ops.law_changes set title = $2 where url = $1 and strpos(title, $3) > 0', [url, title, BROKEN_CHAR]);
    await this.pool.query(
      `update ops.law_changes set also = (select jsonb_agg(case when a->>'url' = $1 and strpos(a->>'title', $3) > 0 then a || jsonb_build_object('title', $2::text) else a end order by n) from jsonb_array_elements(also) with ordinality as x(a, n))
        where exists (select 1 from jsonb_array_elements(also) a where a->>'url' = $1 and strpos(a->>'title', $3) > 0)`, [url, title, BROKEN_CHAR]);
  }

  async digestSent(month: string): Promise<boolean> {
    return (await this.pool.query('select 1 from ops.law_digests where month = $1', [month])).rows.length > 0;
  }

  async saveDigest(month: string, body: string): Promise<void> {
    await this.pool.query('insert into ops.law_digests (month, body) values ($1, $2) on conflict (month) do nothing', [month, body]);
  }

  async startRun(trigger: LawRun['trigger'], by: string, now: Date): Promise<string | null> {
    const id = `lr-${now.getTime().toString(36)}`;
    const { rows } = await this.pool.query(
      `insert into ops.law_runs (id, trigger, started_by, started_at) select $1, $2, $3, $4::timestamptz
        where not exists (select 1 from ops.law_runs where finished_at is null and started_at > $5::timestamptz) on conflict (id) do nothing returning id`,
      [id, trigger, by, now.toISOString(), new Date(now.getTime() - RUN_STALE_MS).toISOString()],
    );
    return rows[0]?.id ?? null;
  }

  async finishRun(id: string, r: LawRunResult): Promise<void> {
    await this.pool.query(
      'update ops.law_runs set finished_at = now(), read_count = $2, failed = $3, found = $4, skipped = $5::jsonb, tokens = $6, cost_jpy = $7 where id = $1',
      [id, r.read, r.failed, r.found, JSON.stringify(r.skipped), r.tokens, r.costJpy],
    );
  }

  async lastRun(trigger?: LawRun['trigger']): Promise<LawRun | null> {
    const { rows } = await this.pool.query('select * from ops.law_runs where $1::text is null or trigger = $1 order by started_at desc limit 1', [trigger ?? null]);
    return rows[0] ? toRun(rows[0]) : null;
  }

  async addCost(tokens: number, costJpy: number): Promise<void> {
    await this.pool.query('update ops.law_runs set tokens = tokens + $1, cost_jpy = cost_jpy + $2 where id = (select id from ops.law_runs order by started_at desc limit 1)', [tokens, Math.round(costJpy * 10_000) / 10_000]);
  }

  async unnotified(): Promise<LawWatchChange[]> {
    const { rows } = await this.pool.query(`select ${CHANGE_COLUMNS} from ops.law_changes where notified_at is null and status = 'open' order by created_at, id limit 1000`);
    return rows.map(toChange);
  }

  async markNotified(ids: string[]): Promise<void> {
    if (ids.length) await this.pool.query('update ops.law_changes set notified_at = now() where id = any($1::text[])', [ids]);
  }
}

/** 自動テストの置き場。 */
export class MemoryLawWatchStore implements LawWatchStore {
  readonly records = new Map<string, LawSourceRecord>();
  readonly rows: (LawWatchChange & { dedupeKey: string; notified: boolean })[] = [];
  readonly runs: LawRun[] = [];
  readonly digests = new Map<string, string>();

  async sources() { return [...this.records.values()]; }
  async saveSource(r: LawSourceRecord) { this.records.set(r.id, structuredClone(r)); }
  async addChange(c: NewLawChange) {
    const old = this.rows.find((r) => r.dedupeKey === c.dedupeKey);
    if (old) return { id: old.id, added: false };
    this.rows.push({ ...c, code: changeCode(c.dedupeKey), triage: null, tellNote: '', also: [], status: 'open', statusNote: '', handledBy: '', handledAt: null, createdAt: new Date().toISOString(), notified: false });
    return { id: c.id, added: true };
  }
  async addAlso(id: string, page: { title: string; url: string }) {
    const r = this.rows.find((x) => x.id === id);
    if (r && r.url !== page.url && !r.also.some((a) => a.url === page.url && a.title === page.title)) r.also.push(page);
  }
  async changes(limit = 200) { return [...this.rows].reverse().slice(0, limit); }
  async change(id: string) { return this.rows.find((r) => r.id === id) ?? null; }
  async setStatus(id: string, status: LawWatchChange['status'], note: string, by: string) {
    const r = this.rows.find((x) => x.id === id);
    if (!r) return false;
    Object.assign(r, { status, statusNote: note, handledBy: status === 'open' ? '' : by, handledAt: status === 'open' ? null : new Date().toISOString() });
    return true;
  }
  async waiting() { return [...this.rows].reverse().filter((r) => r.status === 'open' || r.status === 'dev'); }
  /** 会社に知らせた文（自動テストで入れる）。 */
  readonly told = new Map<string, LawGapRow['told']>();
  async gapRows() {
    return this.rows.filter((r) => r.status === 'dev').map((r): LawGapRow => structuredClone({
      dedupeKey: r.dedupeKey, kind: r.kind, stage: r.stage, title: r.title, what: r.what, from: r.from, to: r.to, areas: r.areas.length ? r.areas : r.triage?.areas ?? [], url: r.url, unverified: r.unverified, told: this.told.get(r.id) ?? null, retracted: false,
    }));
  }
  async saveTriage(id: string, t: LawTriage) { const r = this.rows.find((x) => x.id === id); if (r) r.triage = structuredClone(t); }
  async saveTellNote(id: string, note: string) { const r = this.rows.find((x) => x.id === id); if (r) r.tellNote = note; }
  async rewriteChange(id: string, c: LawChangeText) { const r = this.rows.find((x) => x.id === id); if (r) Object.assign(r, structuredClone(c), { triage: null, tellNote: '' }); }
  async retitle(url: string, title: string) {
    for (const r of this.rows) for (const x of [r, ...r.also]) if (x.url === url && x.title.includes(BROKEN_CHAR)) x.title = title;
  }
  async digestSent(month: string) { return this.digests.has(month); }
  async saveDigest(month: string, body: string) { this.digests.set(month, body); }
  async startRun(trigger: LawRun['trigger'], _by: string, now: Date) {
    if (this.runs.some((r) => !r.finishedAt && now.getTime() - Date.parse(r.startedAt) < RUN_STALE_MS)) return null;
    const id = `lr-${this.runs.length + 1}`;
    this.runs.push({ id, trigger, startedAt: now.toISOString(), finishedAt: null, read: 0, failed: 0, found: 0, skipped: [], costJpy: 0 });
    return id;
  }
  async finishRun(id: string, r: LawRunResult) {
    const run = this.runs.find((x) => x.id === id)!;
    Object.assign(run, { read: r.read, failed: r.failed, found: r.found, skipped: r.skipped, costJpy: r.costJpy, finishedAt: run.startedAt });
  }
  async lastRun(trigger?: LawRun['trigger']) { return [...this.runs].reverse().find((r) => !trigger || r.trigger === trigger) ?? null; }
  async addCost(_tokens: number, costJpy: number) { const r = this.runs.at(-1); if (r) r.costJpy += costJpy; }
  async unnotified() { return this.rows.filter((r) => !r.notified && r.status === 'open'); }
  async markNotified(ids: string[]) { for (const r of this.rows) if (ids.includes(r.id)) r.notified = true; }
}

