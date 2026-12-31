/**
 * @file 画像と動画の作成の置き場（仕様書 第64.16節）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * 作ったもの（`media_works`）・版（`media_versions`）・部品（`media_parts`。描いた絵と渡された写真）を持つ。画像の中身はファイルの置き場に置く。
 */

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { MediaSent, MediaSide, MediaVersion, MediaWork } from '@m2office/shared';
import { createPool } from '../repository/pool.js';

/** 置き場のもの（作った人の名前は持たない）。 */
export type StoredWork = Omit<MediaWork, 'createdByName'>;

/** 置き場の版。`parts` は向きごとに使った部品、`scene` は描いた情景（描き直すときに使う）。 */
export type StoredMediaVersion = MediaVersion & { parts: Partial<Record<MediaSide, string>>; scene: string };

/** 新しい版。 */
export type NewMediaVersion = Omit<StoredMediaVersion, 'no' | 'createdAt'>;

/** 部品 1 つ。`ok` が false なら、描けなかったか、確かめで使わなかった回。 */
export interface MediaPart {
  id: string;
  kind: 'image' | 'photo';
  /** 同じ頼みの絵を見分ける印 */
  promptKey: string;
  mime: string;
  ok: boolean;
}

/** 画像と動画の作成の置き場。 */
export interface MediaStudioStore {
  /** 新しく直した順の 1 ページと、すべての数。 */
  page(tenantId: string, limit: number, offset: number): Promise<{ items: StoredWork[]; total: number }>;
  get(tenantId: string, id: string): Promise<StoredWork | null>;
  /** 作ったものと最初の版を、まとめて入れる。 */
  create(tenantId: string, w: Pick<StoredWork, 'id' | 'kind' | 'title' | 'request' | 'createdBy'>, v: NewMediaVersion): Promise<void>;
  update(tenantId: string, id: string, patch: Partial<Pick<StoredWork, 'title' | 'currentVersionId' | 'sent'>>): Promise<void>;
  delete(tenantId: string, id: string): Promise<void>;
  /** 版（新しい順）。 */
  versions(tenantId: string, workId: string): Promise<StoredMediaVersion[]>;
  /** 版を ID でまとめて読む（一覧の、いまの版）。 */
  versionsById(tenantId: string, ids: string[]): Promise<StoredMediaVersion[]>;
  /** 版を足して、いまの版にする（番号は続きの番号）。 */
  addVersion(tenantId: string, v: NewMediaVersion): Promise<void>;
  /** 版に向きを足したときに書き直す。 */
  setSides(tenantId: string, versionId: string, v: Pick<StoredMediaVersion, 'sides' | 'parts' | 'costJpy' | 'notes'>): Promise<void>;
  deleteVersion(tenantId: string, id: string): Promise<void>;
  addPart(tenantId: string, p: MediaPart): Promise<void>;
  getPart(tenantId: string, id: string): Promise<MediaPart | null>;
  /** 同じ頼みで描いた、使える絵。 */
  findPart(tenantId: string, promptKey: string): Promise<MediaPart | null>;
  /** 使った日時を、いまにする。 */
  touchPart(tenantId: string, id: string): Promise<void>;
  /** `since` から後に絵を描いた回数（使わなかった回も数える。月の上限）。 */
  drawnSince(tenantId: string, since: string): Promise<number>;
  /** `before` より後に使っていない部品を消し、消した ID を返す。 */
  purgeParts(tenantId: string, before: string): Promise<string[]>;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v ?? '')).toISOString());

interface WorkRow {
  id: string; kind: 'image'; title: string; request: string; current_version_id: string; sent: MediaSent[] | null; created_by: string; created_at: unknown; updated_at: unknown;
}
type Body = Pick<MediaVersion, 'text' | 'look' | 'color' | 'art' | 'style' | 'sides' | 'notes'>;
interface VersionRow {
  id: string; work_id: string; no: number; body: Body; parts: StoredMediaVersion['parts'] | null; scene: string; instruction: string; cost_jpy: string | number; created_by: string; created_at: unknown;
}
interface PartRow { id: string; kind: 'image' | 'photo'; prompt_key: string; mime: string; ok: boolean }

const toWork = (r: WorkRow): StoredWork => ({
  id: r.id, kind: r.kind, title: r.title, request: r.request, currentVersionId: r.current_version_id, sent: r.sent ?? [],
  createdBy: r.created_by, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
});
const toVersion = (r: VersionRow): StoredMediaVersion => ({
  id: r.id, workId: r.work_id, no: r.no, ...r.body, parts: r.parts ?? {}, scene: r.scene, instruction: r.instruction, costJpy: Number(r.cost_jpy),
  createdBy: r.created_by, createdAt: iso(r.created_at),
});
const toPart = (r: PartRow): MediaPart => ({ id: r.id, kind: r.kind, promptKey: r.prompt_key, mime: r.mime, ok: r.ok });
const bodyOf = (v: NewMediaVersion): Body => ({ text: v.text, look: v.look, color: v.color, art: v.art, style: v.style, sides: v.sides, notes: v.notes });

/** PostgreSQL の置き場。会社ごとに `app.tenant_id` を入れて行単位の制限を効かせる。 */
export class PostgresMediaStudioStore implements MediaStudioStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 4, name: 'media-studio' });
  }

  private async tx<T>(tenantId: string, fn: (q: <R extends pg.QueryResultRow>(text: string, params: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const out = await fn(async <R extends pg.QueryResultRow>(text: string, params: unknown[]) => (await c.query<R>(text, params)).rows);
      await c.query('commit');
      return out;
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  private q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[]): Promise<T[]> {
    return this.tx(tenantId, (q) => q<T>(text, params));
  }

  async page(tenantId: string, limit: number, offset: number): Promise<{ items: StoredWork[]; total: number }> {
    return this.tx(tenantId, async (q) => {
      const items = await q<WorkRow>(`select * from media_works where tenant_id = $1 order by updated_at desc, id desc limit $2 offset $3`, [tenantId, limit, offset]);
      const n = await q<{ n: string }>(`select count(*) as n from media_works where tenant_id = $1`, [tenantId]);
      return { items: items.map(toWork), total: Number(n[0]?.n ?? 0) };
    });
  }

  async get(tenantId: string, id: string): Promise<StoredWork | null> {
    const rows = await this.q<WorkRow>(tenantId, `select * from media_works where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toWork(rows[0]) : null;
  }

  async create(tenantId: string, w: Pick<StoredWork, 'id' | 'kind' | 'title' | 'request' | 'createdBy'>, v: NewMediaVersion): Promise<void> {
    await this.tx(tenantId, async (q) => {
      await q(`insert into media_works (id, tenant_id, kind, title, request, current_version_id, created_by) values ($1, $2, $3, $4, $5, $6, $7)`,
        [w.id, tenantId, w.kind, w.title, w.request, v.id, w.createdBy]);
      await this.insertVersion(q, tenantId, v);
    });
  }

  private async insertVersion(q: (text: string, params: unknown[]) => Promise<unknown>, tenantId: string, v: NewMediaVersion): Promise<void> {
    await q(`insert into media_versions (id, tenant_id, work_id, no, body, parts, scene, instruction, cost_jpy, created_by)
      values ($1, $2, $3, (select coalesce(max(no), 0) + 1 from media_versions where tenant_id = $2 and work_id = $3), $4, $5, $6, $7, $8, $9)`,
    [v.id, tenantId, v.workId, JSON.stringify(bodyOf(v)), JSON.stringify(v.parts), v.scene, v.instruction, v.costJpy, v.createdBy]);
  }

  async update(tenantId: string, id: string, patch: Partial<Pick<StoredWork, 'title' | 'currentVersionId' | 'sent'>>): Promise<void> {
    await this.q(tenantId, `update media_works set title = coalesce($3, title), current_version_id = coalesce($4, current_version_id), sent = coalesce($5::jsonb, sent), updated_at = now()
      where tenant_id = $1 and id = $2`, [tenantId, id, patch.title ?? null, patch.currentVersionId ?? null, patch.sent ? JSON.stringify(patch.sent) : null]);
  }

  async delete(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `delete from media_works where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async versions(tenantId: string, workId: string): Promise<StoredMediaVersion[]> {
    return (await this.q<VersionRow>(tenantId, `select * from media_versions where tenant_id = $1 and work_id = $2 order by no desc`, [tenantId, workId])).map(toVersion);
  }

  async versionsById(tenantId: string, ids: string[]): Promise<StoredMediaVersion[]> {
    return (await this.q<VersionRow>(tenantId, `select * from media_versions where tenant_id = $1 and id = any($2)`, [tenantId, ids])).map(toVersion);
  }

  async addVersion(tenantId: string, v: NewMediaVersion): Promise<void> {
    await this.tx(tenantId, async (q) => {
      // 同時に直しても番号が重ならないよう、親の行を先に押さえる
      await q(`update media_works set current_version_id = $3, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, v.workId, v.id]);
      await this.insertVersion(q, tenantId, v);
    });
  }

  async setSides(tenantId: string, versionId: string, v: Pick<StoredMediaVersion, 'sides' | 'parts' | 'costJpy' | 'notes'>): Promise<void> {
    await this.q(tenantId, `update media_versions set body = body || $3::jsonb, parts = $4::jsonb, cost_jpy = $5 where tenant_id = $1 and id = $2`,
      [tenantId, versionId, JSON.stringify({ sides: v.sides, notes: v.notes }), JSON.stringify(v.parts), v.costJpy]);
  }

  async deleteVersion(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `delete from media_versions where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async addPart(tenantId: string, p: MediaPart): Promise<void> {
    await this.q(tenantId, `insert into media_parts (id, tenant_id, kind, prompt_key, mime, ok) values ($1, $2, $3, $4, $5, $6)`, [p.id, tenantId, p.kind, p.promptKey, p.mime, p.ok]);
  }

  async getPart(tenantId: string, id: string): Promise<MediaPart | null> {
    const rows = await this.q<PartRow>(tenantId, `select * from media_parts where tenant_id = $1 and id = $2 and ok`, [tenantId, id]);
    return rows[0] ? toPart(rows[0]) : null;
  }

  async findPart(tenantId: string, promptKey: string): Promise<MediaPart | null> {
    const rows = await this.q<PartRow>(tenantId, `select * from media_parts where tenant_id = $1 and kind = 'image' and prompt_key = $2 and ok order by created_at desc limit 1`, [tenantId, promptKey]);
    return rows[0] ? toPart(rows[0]) : null;
  }

  async touchPart(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `update media_parts set last_used_at = now() where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async drawnSince(tenantId: string, since: string): Promise<number> {
    const rows = await this.q<{ n: string }>(tenantId, `select count(*) as n from media_parts where tenant_id = $1 and kind = 'image' and created_at >= $2`, [tenantId, since]);
    return Number(rows[0]?.n ?? 0);
  }

  async purgeParts(tenantId: string, before: string): Promise<string[]> {
    return (await this.q<{ id: string }>(tenantId, `delete from media_parts where tenant_id = $1 and last_used_at < $2 returning id`, [tenantId, before])).map((r) => r.id);
  }
}

/** テスト用のメモリの置き場。 */
export class MemoryMediaStudioStore implements MediaStudioStore {
  readonly works = new Map<string, StoredWork & { tenantId: string }>();
  readonly versionRows = new Map<string, StoredMediaVersion & { tenantId: string }>();
  readonly parts = new Map<string, MediaPart & { tenantId: string; createdAt: string; lastUsedAt: string }>();
  private clock = 0;
  now: () => Date = () => new Date(Date.now() + this.clock++);

  async page(tenantId: string, limit: number, offset: number): Promise<{ items: StoredWork[]; total: number }> {
    const all = [...this.works.values()].filter((w) => w.tenantId === tenantId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
    return { items: all.slice(offset, offset + limit).map(({ tenantId: _t, ...w }) => structuredClone(w)), total: all.length };
  }

  async get(tenantId: string, id: string): Promise<StoredWork | null> {
    const w = this.works.get(id);
    if (!w || w.tenantId !== tenantId) return null;
    const { tenantId: _t, ...rest } = w;
    return structuredClone(rest);
  }

  async create(tenantId: string, w: Pick<StoredWork, 'id' | 'kind' | 'title' | 'request' | 'createdBy'>, v: NewMediaVersion): Promise<void> {
    const at = this.now().toISOString();
    this.works.set(w.id, { ...w, tenantId, currentVersionId: v.id, sent: [], createdAt: at, updatedAt: at });
    this.put(tenantId, v);
  }

  private put(tenantId: string, v: NewMediaVersion): void {
    const no = Math.max(0, ...[...this.versionRows.values()].filter((x) => x.workId === v.workId).map((x) => x.no)) + 1;
    this.versionRows.set(v.id, structuredClone({ ...v, no, tenantId, createdAt: this.now().toISOString() }));
  }

  async update(tenantId: string, id: string, patch: Partial<Pick<StoredWork, 'title' | 'currentVersionId' | 'sent'>>): Promise<void> {
    const w = this.works.get(id);
    if (w?.tenantId === tenantId) this.works.set(id, { ...w, ...Object.fromEntries(Object.entries(patch).filter(([, x]) => x !== undefined)), updatedAt: this.now().toISOString() });
  }

  async delete(tenantId: string, id: string): Promise<void> {
    if (this.works.get(id)?.tenantId !== tenantId) return;
    this.works.delete(id);
    for (const [k, v] of this.versionRows) if (v.workId === id) this.versionRows.delete(k);
  }

  async versions(tenantId: string, workId: string): Promise<StoredMediaVersion[]> {
    return [...this.versionRows.values()].filter((v) => v.tenantId === tenantId && v.workId === workId).sort((a, b) => b.no - a.no).map(({ tenantId: _t, ...v }) => structuredClone(v));
  }

  async versionsById(tenantId: string, ids: string[]): Promise<StoredMediaVersion[]> {
    return ids.map((id) => this.versionRows.get(id)).filter((v) => v?.tenantId === tenantId).map((v) => { const { tenantId: _t, ...rest } = v!; return structuredClone(rest); });
  }

  async addVersion(tenantId: string, v: NewMediaVersion): Promise<void> {
    this.put(tenantId, v);
    await this.update(tenantId, v.workId, { currentVersionId: v.id });
  }

  async setSides(tenantId: string, versionId: string, p: Pick<StoredMediaVersion, 'sides' | 'parts' | 'costJpy' | 'notes'>): Promise<void> {
    const v = this.versionRows.get(versionId);
    if (v?.tenantId === tenantId) this.versionRows.set(versionId, structuredClone({ ...v, ...p }));
  }

  async deleteVersion(tenantId: string, id: string): Promise<void> {
    if (this.versionRows.get(id)?.tenantId === tenantId) this.versionRows.delete(id);
  }

  async addPart(tenantId: string, p: MediaPart): Promise<void> {
    const at = this.now().toISOString();
    this.parts.set(p.id, { ...p, tenantId, createdAt: at, lastUsedAt: at });
  }

  private part(tenantId: string, hit: (p: MediaPart) => boolean): MediaPart | null {
    const p = [...this.parts.values()].reverse().find((x) => x.tenantId === tenantId && x.ok && hit(x));
    return p ? { id: p.id, kind: p.kind, promptKey: p.promptKey, mime: p.mime, ok: p.ok } : null;
  }

  async getPart(tenantId: string, id: string): Promise<MediaPart | null> {
    return this.part(tenantId, (p) => p.id === id);
  }

  async findPart(tenantId: string, promptKey: string): Promise<MediaPart | null> {
    return this.part(tenantId, (p) => p.kind === 'image' && p.promptKey === promptKey);
  }

  async touchPart(tenantId: string, id: string): Promise<void> {
    const p = this.parts.get(id);
    if (p?.tenantId === tenantId) p.lastUsedAt = this.now().toISOString();
  }

  async drawnSince(tenantId: string, since: string): Promise<number> {
    return [...this.parts.values()].filter((p) => p.tenantId === tenantId && p.kind === 'image' && p.createdAt >= since).length;
  }

  async purgeParts(tenantId: string, before: string): Promise<string[]> {
    const old = [...this.parts.values()].filter((p) => p.tenantId === tenantId && p.lastUsedAt < before).map((p) => p.id);
    for (const id of old) this.parts.delete(id);
    return old;
  }
}

/** 新しい ID。 */
export const mediaId = (kind: 'work' | 'version' | 'part') => `${{ work: 'mdw', version: 'mdv', part: 'mdp' }[kind]}-${randomUUID()}`;
