/**
 * @file 画像と動画の作成の置き場（仕様書 第64.16節）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * 作ったもの（`media_works`）・版（`media_versions`）・部品（`media_parts`。描いた絵と渡された写真）を持つ。画像の中身はファイルの置き場に置く。
 */

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { ColumnImageStyle, MediaSent, MediaSide, MediaVersion, MediaVideo, MediaWork } from '@m2office/shared';
import { createPool } from '../repository/pool.js';

/** 置き場のもの（作った人の名前は持たない）。 */
export type StoredWork = Omit<MediaWork, 'createdByName'>;

/** 動画を作るのに使う部品。画面には返さない。 */
export interface MediaFilm {
  /** 絵の作風 */
  style: ColumnImageStyle;
  /** 医療・健康の内容か */
  health: boolean;
  /** 渡された写真の部品（順に使う） */
  photos: string[];
  /** 向きごと・場面ごとの、本格版の映像の部品（台本の場面と同じ並び。無ければ空文字） */
  clips: Partial<Record<MediaSide, string[]>>;
  /** 絵と AI の動画の形。向きを後から足しても変えず、同じものを使い回す（第64.6節） */
  shape: MediaSide | 'square';
  /** コラムやお知らせから渡された材料（無ければ空）。後の直しでも、ここにある数字は使ってよい */
  material: string;
}

/** 置き場の版。`parts` は向きごとに使った部品、`scene` は描いた情景（描き直すときに使う）、`film` は動画の部品（画像なら `null`）。 */
export type StoredMediaVersion = MediaVersion & { parts: Partial<Record<MediaSide, string>>; scene: string; film: MediaFilm | null };

/** 作っている動画の版を書き換えるもの。 */
export interface MediaVideoPatch {
  sides?: MediaVersion['sides'];
  video?: Partial<MediaVideo>;
  film?: MediaFilm;
  notes?: string[];
  costJpy?: number;
  art?: MediaVersion['art'];
}

/** 新しい版。 */
export type NewMediaVersion = Omit<StoredMediaVersion, 'no' | 'createdAt'>;

/** 部品の種類。描いた絵・渡された写真・読み上げの音・作る人のパソコンで描いた映像・AI の動画。 */
export type MediaPartKind = 'image' | 'photo' | 'speech' | 'clip' | 'movie';

/** 部品 1 つ。`ok` が false なら、描けなかったか、確かめで使わなかった回。 */
export interface MediaPart {
  id: string;
  kind: MediaPartKind;
  /** 同じ頼みの絵と読み上げを見分ける印 */
  promptKey: string;
  mime: string;
  ok: boolean;
  /** AI の動画の長さ（秒。月の上限を数えるため）。ほかの部品は 0 */
  seconds?: number;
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
  /**
   * 作るのを待っている動画の版を 1 つ受け持つ（作っている途中で止まったままのものは、`staleBefore` より前なら受け持ち直す）。
   *
   * @returns 受け持った版と、受け持った回数。無ければ `null`
   */
  claimVideo(tenantId: string, staleBefore: string): Promise<{ version: StoredMediaVersion; tries: number } | null>;
  /**
   * 動画の版の中身を書き換える。作っている間は、受け持っている印も新しくする。
   *
   * @returns 版がまだあるか（作っている途中で削除されたら false）
   */
  setVideo(tenantId: string, versionId: string, patch: MediaVideoPatch): Promise<boolean>;
  addPart(tenantId: string, p: MediaPart): Promise<void>;
  getPart(tenantId: string, id: string): Promise<MediaPart | null>;
  /** 同じ頼みで作った、使える部品。`any` なら、確かめで使わなかった回も返す（同じものに 2 度費用をかけないため）。 */
  findPart(tenantId: string, promptKey: string, kind?: MediaPartKind, any?: boolean): Promise<MediaPart | null>;
  /** 使った日時を、いまにする。 */
  touchPart(tenantId: string, id: string): Promise<void>;
  /** `since` から後に絵を描いた回数（使わなかった回も数える。月の上限）。 */
  drawnSince(tenantId: string, since: string): Promise<number>;
  /** `since` から後に作った AI の動画の秒数（使わなかった回も数える。月の上限）。 */
  videoSecondsSince(tenantId: string, since: string): Promise<number>;
  /** `before` より後に使っていない部品を消し、消した ID を返す。 */
  purgeParts(tenantId: string, before: string): Promise<string[]>;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v ?? '')).toISOString());

interface WorkRow {
  id: string; kind: MediaWork['kind']; title: string; request: string; current_version_id: string; sent: MediaSent[] | null; created_by: string; created_at: unknown; updated_at: unknown;
}
type Body = Pick<MediaVersion, 'text' | 'look' | 'color' | 'art' | 'style' | 'sides' | 'notes'> & { video?: MediaVideo | null; film?: MediaFilm | null };
interface VersionRow {
  id: string; work_id: string; no: number; body: Body; parts: StoredMediaVersion['parts'] | null; scene: string; instruction: string; cost_jpy: string | number; created_by: string; created_at: unknown;
  state: MediaVideo['state']; tries: number;
}
interface PartRow { id: string; kind: MediaPartKind; prompt_key: string; mime: string; ok: boolean; seconds: number }

const toWork = (r: WorkRow): StoredWork => ({
  id: r.id, kind: r.kind, title: r.title, request: r.request, currentVersionId: r.current_version_id, sent: r.sent ?? [],
  createdBy: r.created_by, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
});
const toVersion = (r: VersionRow): StoredMediaVersion => ({
  id: r.id, workId: r.work_id, no: r.no, ...r.body, video: r.body.video ? { ...r.body.video, state: r.state } : null, film: r.body.film ?? null, parts: r.parts ?? {}, scene: r.scene, instruction: r.instruction, costJpy: Number(r.cost_jpy),
  createdBy: r.created_by, createdAt: iso(r.created_at),
});
const toPart = (r: PartRow): MediaPart => ({ id: r.id, kind: r.kind, promptKey: r.prompt_key, mime: r.mime, ok: r.ok, ...(r.seconds ? { seconds: r.seconds } : {}) });
const bodyOf = (v: NewMediaVersion): Body => ({ text: v.text, look: v.look, color: v.color, art: v.art, style: v.style, sides: v.sides, notes: v.notes, ...(v.video ? { video: v.video, film: v.film } : {}) });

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
    await q(`insert into media_versions (id, tenant_id, work_id, no, body, parts, scene, instruction, cost_jpy, created_by, state)
      values ($1, $2, $3, (select coalesce(max(no), 0) + 1 from media_versions where tenant_id = $2 and work_id = $3), $4, $5, $6, $7, $8, $9, $10)`,
    [v.id, tenantId, v.workId, JSON.stringify(bodyOf(v)), JSON.stringify(v.parts), v.scene, v.instruction, v.costJpy, v.createdBy, v.video?.state ?? 'ready']);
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

  async claimVideo(tenantId: string, staleBefore: string): Promise<{ version: StoredMediaVersion; tries: number } | null> {
    const rows = await this.q<VersionRow>(tenantId, `update media_versions set state = 'making', claimed_at = now(), tries = tries + 1 where tenant_id = $1 and id = (
        select id from media_versions where tenant_id = $1 and (state = 'waiting' or (state = 'making' and claimed_at < $2)) order by created_at limit 1 for update skip locked)
      returning *`, [tenantId, staleBefore]);
    return rows[0] ? { version: toVersion(rows[0]), tries: rows[0].tries } : null;
  }

  async setVideo(tenantId: string, versionId: string, p: MediaVideoPatch): Promise<boolean> {
    const { state, ...video } = p.video ?? {};
    const rest = { ...(p.sides ? { sides: p.sides } : {}), ...(p.film ? { film: p.film } : {}), ...(p.notes ? { notes: p.notes } : {}), ...(p.art ? { art: p.art } : {}) };
    const rows = await this.q<{ id: string }>(tenantId, `update media_versions set body = body || jsonb_build_object('video', (body -> 'video') || $3::jsonb) || $4::jsonb,
        state = coalesce($5, state), cost_jpy = coalesce($6, cost_jpy), claimed_at = now()
      where tenant_id = $1 and id = $2 returning id`, [tenantId, versionId, JSON.stringify(video), JSON.stringify(rest), state ?? null, p.costJpy ?? null]);
    return rows.length > 0;
  }

  async addPart(tenantId: string, p: MediaPart): Promise<void> {
    await this.q(tenantId, `insert into media_parts (id, tenant_id, kind, prompt_key, mime, ok, seconds) values ($1, $2, $3, $4, $5, $6, $7)`, [p.id, tenantId, p.kind, p.promptKey, p.mime, p.ok, p.seconds ?? 0]);
  }

  async getPart(tenantId: string, id: string): Promise<MediaPart | null> {
    const rows = await this.q<PartRow>(tenantId, `select * from media_parts where tenant_id = $1 and id = $2 and ok`, [tenantId, id]);
    return rows[0] ? toPart(rows[0]) : null;
  }

  async findPart(tenantId: string, promptKey: string, kind: MediaPartKind = 'image', any = false): Promise<MediaPart | null> {
    const rows = await this.q<PartRow>(tenantId, `select * from media_parts where tenant_id = $1 and kind = $3 and prompt_key = $2 and (ok or $4) order by ok desc, created_at desc limit 1`, [tenantId, promptKey, kind, any]);
    return rows[0] ? toPart(rows[0]) : null;
  }

  async touchPart(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `update media_parts set last_used_at = now() where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async drawnSince(tenantId: string, since: string): Promise<number> {
    const rows = await this.q<{ n: string }>(tenantId, `select count(*) as n from media_parts where tenant_id = $1 and kind = 'image' and created_at >= $2`, [tenantId, since]);
    return Number(rows[0]?.n ?? 0);
  }

  async videoSecondsSince(tenantId: string, since: string): Promise<number> {
    const rows = await this.q<{ n: string }>(tenantId, `select coalesce(sum(seconds), 0) as n from media_parts where tenant_id = $1 and kind = 'movie' and created_at >= $2`, [tenantId, since]);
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
  private readonly claims = new Map<string, { at: string; tries: number }>();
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

  async claimVideo(tenantId: string, staleBefore: string): Promise<{ version: StoredMediaVersion; tries: number } | null> {
    const v = [...this.versionRows.values()].find((x) => x.tenantId === tenantId && x.video && (x.video.state === 'waiting' || (x.video.state === 'making' && (this.claims.get(x.id)?.at ?? '') < staleBefore)));
    if (!v) return null;
    v.video = { ...v.video!, state: 'making' };
    const tries = (this.claims.get(v.id)?.tries ?? 0) + 1;
    this.claims.set(v.id, { at: this.now().toISOString(), tries });
    const { tenantId: _t, ...version } = v;
    return { version: structuredClone(version), tries };
  }

  async setVideo(tenantId: string, versionId: string, p: MediaVideoPatch): Promise<boolean> {
    const v = this.versionRows.get(versionId);
    if (v?.tenantId !== tenantId || !v.video) return false;
    const { video, ...rest } = p;
    this.versionRows.set(versionId, structuredClone({ ...v, ...Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== undefined)), video: { ...v.video, ...video } }));
    const c = this.claims.get(versionId);
    if (c) c.at = this.now().toISOString();
    return true;
  }

  async addPart(tenantId: string, p: MediaPart): Promise<void> {
    const at = this.now().toISOString();
    this.parts.set(p.id, { ...p, tenantId, createdAt: at, lastUsedAt: at });
  }

  private part(tenantId: string, hit: (p: MediaPart) => boolean, any = false): MediaPart | null {
    const all = [...this.parts.values()].reverse().filter((x) => x.tenantId === tenantId && hit(x));
    const p = all.find((x) => x.ok) ?? (any ? all[0] : undefined);
    return p ? { id: p.id, kind: p.kind, promptKey: p.promptKey, mime: p.mime, ok: p.ok, ...(p.seconds ? { seconds: p.seconds } : {}) } : null;
  }

  async getPart(tenantId: string, id: string): Promise<MediaPart | null> {
    return this.part(tenantId, (p) => p.id === id);
  }

  async findPart(tenantId: string, promptKey: string, kind: MediaPartKind = 'image', any = false): Promise<MediaPart | null> {
    return this.part(tenantId, (p) => p.kind === kind && p.promptKey === promptKey, any);
  }

  async touchPart(tenantId: string, id: string): Promise<void> {
    const p = this.parts.get(id);
    if (p?.tenantId === tenantId) p.lastUsedAt = this.now().toISOString();
  }

  async drawnSince(tenantId: string, since: string): Promise<number> {
    return [...this.parts.values()].filter((p) => p.tenantId === tenantId && p.kind === 'image' && p.createdAt >= since).length;
  }

  async videoSecondsSince(tenantId: string, since: string): Promise<number> {
    return [...this.parts.values()].filter((p) => p.tenantId === tenantId && p.kind === 'movie' && p.createdAt >= since).reduce((n, p) => n + (p.seconds ?? 0), 0);
  }

  async purgeParts(tenantId: string, before: string): Promise<string[]> {
    const old = [...this.parts.values()].filter((p) => p.tenantId === tenantId && p.lastUsedAt < before).map((p) => p.id);
    for (const id of old) this.parts.delete(id);
    return old;
  }
}

/** 新しい ID。 */
export const mediaId = (kind: 'work' | 'version' | 'part') => `${{ work: 'mdw', version: 'mdv', part: 'mdp' }[kind]}-${randomUUID()}`;
