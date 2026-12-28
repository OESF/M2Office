/**
 * @file 会社に知らせる文の置き場（仕様書 第59.12.7節、移行 280）。運営の表（`ops.law_bulletins`）だけを使う。
 *
 * 会社の側は、知らせた文だけを関数 `m2o_law_bulletins` で読む（`OpsAppSide.lawBulletins`）。どの会社に届いたかは、ここからは分からない。
 */

import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { LawBulletin, LawBulletinPost, LawBulletinText } from '@m2office/shared';
import { BROKEN_CHAR } from '../competitors/fetcher.js';

/** 足す下書き。 */
export type NewLawBulletin = LawBulletinText & { changeId: string; source: LawBulletin['source']; material: string; unverified: string[] };

/** 置き場の口。 */
export interface LawBulletinStore {
  /** 案と、1 年以内に知らせた・やめた・取り下げたもの（新しい順）。 */
  list(): Promise<LawBulletin[]>;
  get(id: string): Promise<LawBulletin | null>;
  /** 突き合わせに使う元の文。 */
  material(id: string): Promise<string>;
  /** 下書きを足す。同じ変更の案か、知らせたものがあれば足さずに `null`。 */
  add(b: NewLawBulletin): Promise<string | null>;
  /** 案を直す。 @param seen 画面で見ていた文の `updatedAt`。その後に変わっていれば直さない */
  edit(id: string, seen: string, t: LawBulletinText, unverified: string[]): Promise<boolean>;
  /** 知らせる。見ていた文のまま変わっていないときだけ。 */
  send(id: string, seen: string, by: string, ours: string): Promise<boolean>;
  /** 案を、知らせないことにする。 */
  dismiss(id: string, by: string): Promise<boolean>;
  /** 知らせないことにした案を戻す。同じ変更に、ほかの案があれば戻さない。 */
  reopen(id: string): Promise<boolean>;
  /** 知らせたものを取り下げる。 */
  withdraw(id: string, by: string, note: string): Promise<boolean>;
  /** 出典の文字化けした題名を、正しく読めた題名に直す。文は変えないので、直した日時は進めない。 */
  retitle(url: string, title: string): Promise<void>;
  /** 会社に届くもの（知らせたものと、取り下げたもの）。 */
  posts(): Promise<LawBulletinPost[]>;
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/* eslint-disable @typescript-eslint/no-explicit-any */
const toBulletin = (r: any): LawBulletin => ({
  id: r.id, changeId: r.change_id, state: r.state, title: r.title, what: r.what, todo: r.todo, from: r.from_on, to: r.to_on, boundaryOn: r.boundary_on, areas: r.areas, facts: r.facts, ours: r.ours,
  source: { title: r.source_title, url: r.source_url, quote: r.quote, checkedOn: r.checked_on }, unverified: r.unverified, draftedAt: iso(r.drafted_at)!, updatedAt: iso(r.updated_at)!,
  sentBy: r.sent_by, sentAt: iso(r.sent_at), closedBy: r.closed_by, closedAt: iso(r.closed_at), note: r.note,
});
/** 会社の側と運営の側の両方が、`m2o_law_bulletins` の行を読む。 */
export const toBulletinPost = (r: any): LawBulletinPost => ({
  id: r.id, title: r.title, what: r.what, todo: r.todo, from: r.from_on, to: r.to_on, boundaryOn: r.boundary_on, areas: r.areas, facts: r.facts, ours: r.ours,
  source: { title: r.source_title, url: r.source_url, quote: r.quote, checkedOn: r.checked_on }, sentAt: iso(r.sent_at)!, withdrawn: r.withdrawn ?? null,
});

const COLUMNS = `id, change_id, state, title, what, todo, from_on::text, to_on::text, boundary_on::text, areas, facts, ours, source_title, source_url, quote, checked_on::text, unverified,
  drafted_at, updated_at, sent_by, sent_at, closed_by, closed_at, note`;
/** 日時はミリ秒までで比べる（画面へはミリ秒までを渡すため）。 */
const SAME = `date_trunc('milliseconds', updated_at) = $2::timestamptz`;

/** PostgreSQL の置き場。 */
export class PostgresLawBulletinStore implements LawBulletinStore {
  /** @param pool 運営の専用のロール（`m2office_ops`）の接続 */
  constructor(private readonly pool: Pick<pg.Pool, 'query'>) {}

  private async changed(text: string, params: unknown[]): Promise<boolean> {
    return ((await this.pool.query(text, params)).rowCount ?? 0) > 0;
  }

  async list(): Promise<LawBulletin[]> {
    const { rows } = await this.pool.query(`select ${COLUMNS} from ops.law_bulletins where state = 'draft' or coalesce(closed_at, sent_at) > now() - interval '1 year' order by coalesce(sent_at, drafted_at) desc, id limit 500`);
    return rows.map(toBulletin);
  }

  async get(id: string): Promise<LawBulletin | null> {
    const { rows } = await this.pool.query(`select ${COLUMNS} from ops.law_bulletins where id = $1`, [id]);
    return rows[0] ? toBulletin(rows[0]) : null;
  }

  async material(id: string): Promise<string> {
    return (await this.pool.query('select material from ops.law_bulletins where id = $1', [id])).rows[0]?.material ?? '';
  }

  async add(b: NewLawBulletin): Promise<string | null> {
    const { rows } = await this.pool.query(
      `insert into ops.law_bulletins (id, change_id, title, what, todo, from_on, to_on, boundary_on, areas, facts, source_title, source_url, quote, checked_on, material, unverified)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) on conflict (change_id) where state in ('draft', 'sent') do nothing returning id`,
      [randomUUID(), b.changeId, b.title, b.what, b.todo, b.from, b.to, b.boundaryOn, b.areas, b.facts, b.source.title, b.source.url, b.source.quote, b.source.checkedOn, b.material, b.unverified]);
    return rows[0]?.id ?? null;
  }

  edit(id: string, seen: string, t: LawBulletinText, unverified: string[]) {
    return this.changed(
      `update ops.law_bulletins set title = $3, what = $4, todo = $5, from_on = $6, to_on = $7, boundary_on = $8, areas = $9, facts = $10, unverified = $11, updated_at = now() where id = $1 and state = 'draft' and ${SAME}`,
      [id, seen, t.title, t.what, t.todo, t.from, t.to, t.boundaryOn, t.areas, t.facts, unverified]);
  }

  send(id: string, seen: string, by: string, ours: string) {
    return this.changed(`update ops.law_bulletins set state = 'sent', sent_by = $3, sent_at = now(), ours = $4 where id = $1 and state = 'draft' and ${SAME}`, [id, seen, by, ours]);
  }

  dismiss(id: string, by: string) {
    return this.changed(`update ops.law_bulletins set state = 'dismissed', closed_by = $2, closed_at = now() where id = $1 and state = 'draft'`, [id, by]);
  }

  reopen(id: string) {
    return this.changed(
      `update ops.law_bulletins b set state = 'draft', closed_by = '', closed_at = null, updated_at = now() where id = $1 and state = 'dismissed'
         and not exists (select 1 from ops.law_bulletins x where x.change_id = b.change_id and x.state in ('draft', 'sent'))`, [id]);
  }

  withdraw(id: string, by: string, note: string) {
    return this.changed(`update ops.law_bulletins set state = 'withdrawn', closed_by = $2, closed_at = now(), note = $3 where id = $1 and state = 'sent'`, [id, by, note]);
  }

  async retitle(url: string, title: string): Promise<void> {
    await this.pool.query('update ops.law_bulletins set source_title = $2 where source_url = $1 and strpos(source_title, $3) > 0', [url, title, BROKEN_CHAR]);
  }

  async posts(): Promise<LawBulletinPost[]> {
    return (await this.pool.query('select * from m2o_law_bulletins()')).rows.map(toBulletinPost);
  }
}

/** 自動テストの置き場。 */
export class MemoryLawBulletinStore implements LawBulletinStore {
  readonly rows: (LawBulletin & { material: string })[] = [];
  private tick = Date.parse('2026-12-24T00:00:00Z');

  private stamp() { this.tick += 1; return new Date(this.tick).toISOString(); }
  private find(id: string, state: LawBulletin['state']) { return this.rows.find((r) => r.id === id && r.state === state); }
  async list() { return this.rows.map(({ material: _m, ...r }) => structuredClone(r)).reverse(); }
  async get(id: string) { return (await this.list()).find((r) => r.id === id) ?? null; }
  async material(id: string) { return this.rows.find((r) => r.id === id)?.material ?? ''; }
  async add(b: NewLawBulletin) {
    if (this.rows.some((r) => r.changeId === b.changeId && (r.state === 'draft' || r.state === 'sent'))) return null;
    const at = this.stamp();
    const row = { ...structuredClone(b), id: `lb-${this.rows.length + 1}`, state: 'draft' as const, ours: '', draftedAt: at, updatedAt: at, sentBy: '', sentAt: null, closedBy: '', closedAt: null, note: '' };
    this.rows.push(row);
    return row.id;
  }
  async edit(id: string, seen: string, t: LawBulletinText, unverified: string[]) {
    const r = this.find(id, 'draft');
    if (!r || r.updatedAt !== seen) return false;
    Object.assign(r, structuredClone(t), { unverified, updatedAt: this.stamp() });
    return true;
  }
  async send(id: string, seen: string, by: string, ours: string) {
    const r = this.find(id, 'draft');
    if (!r || r.updatedAt !== seen) return false;
    Object.assign(r, { state: 'sent', sentBy: by, sentAt: this.stamp(), ours });
    return true;
  }
  async dismiss(id: string, by: string) {
    const r = this.find(id, 'draft');
    if (r) Object.assign(r, { state: 'dismissed', closedBy: by, closedAt: this.stamp() });
    return !!r;
  }
  async reopen(id: string) {
    const r = this.find(id, 'dismissed');
    if (!r || this.rows.some((x) => x.changeId === r.changeId && (x.state === 'draft' || x.state === 'sent'))) return false;
    Object.assign(r, { state: 'draft', closedBy: '', closedAt: null, updatedAt: this.stamp() });
    return true;
  }
  async withdraw(id: string, by: string, note: string) {
    const r = this.find(id, 'sent');
    if (r) Object.assign(r, { state: 'withdrawn', closedBy: by, closedAt: this.stamp(), note });
    return !!r;
  }
  async retitle(url: string, title: string) {
    for (const r of this.rows) if (r.source.url === url && r.source.title.includes(BROKEN_CHAR)) r.source.title = title;
  }
  async posts() {
    return this.rows.filter((r) => r.state === 'sent' || r.state === 'withdrawn').map((r): LawBulletinPost => structuredClone({
      id: r.id, title: r.title, what: r.what, todo: r.todo, from: r.from, to: r.to, boundaryOn: r.boundaryOn, areas: r.areas, facts: r.facts, ours: r.ours, source: r.source, sentAt: r.sentAt!, withdrawn: r.state === 'withdrawn' ? r.note : null,
    }));
  }
}
