/**
 * @file 受付の置き場（仕様書 第56.5節・第56.6節・第56.13節）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * 来訪の予定と来訪の記録を会社ごとに持つ。QR の印と受付の番号は暗号にしたもの（`tokenEnc`・`codeEnc`）だけを持ち、
 * 印を探すときは印のハッシュ（`tokenHash`）で引く。暗号にすること・ほどくことは処理（`service.ts`）が行う。
 * 見せる範囲（相手の本人と受付の担当）は、この置き場ではなく処理で絞る。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';
import type { ReceptionCheckin, ReceptionOutcome, ReceptionPurpose, ReceptionResponse, ReceptionTranscriptLine, ReceptionVisit, ReceptionVisitSource } from '@m2office/shared';

/** 置き場に持つ来訪の予定（受付の番号の代わりに、暗号にした印と番号を持つ）。 */
export interface StoredVisit extends Omit<ReceptionVisit, 'code'> {
  tokenHash: string;
  tokenEnc: string;
  codeEnc: string;
}

/** 直せる予定の項目。 */
export type VisitPatch = Partial<Pick<StoredVisit,
  'startAt' | 'visitorCompany' | 'visitorName' | 'visitorReading' | 'visitorEmail' | 'partySize' | 'hostUserIds' | 'instruction' | 'note' | 'status' | 'arrivedAt'>>;

/** 直せる記録の項目。 */
export type CheckinPatch = Partial<Pick<ReceptionCheckin,
  'outcome' | 'response' | 'notifiedUserIds' | 'escalatedAt' | 'summary' | 'hostUserIds' | 'transcript' | 'leftAt'>>;

/** 記録の探し方。 */
export interface CheckinQuery {
  from?: string;
  to?: string;
  /** 会社・名前・用件の言葉 */
  q?: string;
  /** その人が相手か、知らせた人の記録だけ */
  userId?: string;
  /** まだ帰っていない人だけ（配達・お断り・途中で終わったものを除く。第56.30.3節） */
  inside?: boolean;
  limit?: number;
  offset?: number;
}

/** 受付の置き場。 */
export interface ReceptionStore {
  createVisit(tenantId: string, v: StoredVisit): Promise<void>;
  getVisit(tenantId: string, id: string): Promise<StoredVisit | null>;
  /** 何件かの予定（無いものは返さない）。 */
  visitsByIds(tenantId: string, ids: string[]): Promise<StoredVisit[]>;
  visitByTokenHash(tenantId: string, tokenHash: string): Promise<StoredVisit | null>;
  /** 期間の予定（時刻の順）。`userId` を渡すと、その人が相手の予定だけ。 */
  listVisits(tenantId: string, range: { from: string; to: string }, userId?: string): Promise<StoredVisit[]>;
  updateVisit(tenantId: string, id: string, patch: VisitPatch): Promise<void>;
  deleteVisit(tenantId: string, id: string): Promise<void>;
  /** カレンダーの予定の予定。相手 1 人と予定の ID で 1 つ。あれば、まだ来ていなければ時刻と名前を直す。作ったら true。 */
  upsertCalendarVisit(tenantId: string, v: StoredVisit): Promise<boolean>;
  /** カレンダーから来た、まだ来ていない予定のうち、`keep` に無いものを消す（予定が消えた・変わった）。消した数。 */
  pruneCalendarVisits(tenantId: string, hostUserId: string, range: { from: string; to: string }, keep: string[]): Promise<number>;

  createCheckin(tenantId: string, c: ReceptionCheckin): Promise<void>;
  getCheckin(tenantId: string, id: string): Promise<ReceptionCheckin | null>;
  updateCheckin(tenantId: string, id: string, patch: CheckinPatch): Promise<void>;
  /** 新しい順。 */
  listCheckins(tenantId: string, q: CheckinQuery): Promise<ReceptionCheckin[]>;
  countCheckins(tenantId: string, q: CheckinQuery): Promise<number>;
  /** 日本時間の月ごとの来訪の数と人数（「途中で終わった」を除く。記録の無い月は返さない。第56.30.2節）。 */
  monthlyCheckins(tenantId: string, q: { from: string; userId?: string }): Promise<{ month: string; count: number; people: number }[]>;
  /** 返事を待っている記録（古い順）。 */
  openCheckins(tenantId: string): Promise<ReceptionCheckin[]>;
  /** 予定ごとの、いちばん新しい記録。 */
  checkinsForVisits(tenantId: string, visitIds: string[]): Promise<ReceptionCheckin[]>;
  /** `before` より前の記録と予定を消す。消した数。 */
  purge(tenantId: string, before: string): Promise<number>;
  /** `before` より前に来た記録の、聞き取った文と受付係の言葉を消す（Q-513）。消した数。 */
  clearTranscripts(tenantId: string, before: string): Promise<number>;
}

interface VisitRow {
  id: string; start_at: Date | string; visitor_company: string; visitor_name: string; visitor_reading: string; visitor_email: string; party_size: number;
  host_user_ids: string[]; instruction: string; source: ReceptionVisitSource; calendar_event_id: string | null; note: string;
  token_hash: string; token_enc: string; code_enc: string; status: ReceptionVisit['status']; arrived_at: Date | string | null;
  created_by: string; created_at: Date | string;
}

interface CheckinRow {
  id: string; visit_id: string | null; arrived_at: Date | string; visitor_company: string; visitor_name: string; party_size: number;
  host_user_ids: string[]; purpose: ReceptionPurpose; summary: string; via: 'kiosk' | 'staff'; outcome: ReceptionOutcome;
  response: ReceptionResponse | null; notified_user_ids: string[]; escalated_at: Date | string | null; created_by: string | null;
  device_id: string | null; transcript: ReceptionTranscriptLine[] | null; left_at: Date | string | null;
}

/**
 * 日時の列を ISO の文字にする。リポジトリが同じプロセスで日時を文字で受け取る設定を全体に入れるため、Date と文字の両方を受ける。
 */
function iso(d: Date | string): string;
function iso(d: Date | string | null): string | null;
function iso(d: Date | string | null): string | null {
  if (d === null || d === undefined) return null;
  return typeof d === 'string' ? new Date(d).toISOString() : d.toISOString();
}

function toVisit(r: VisitRow): StoredVisit {
  return {
    id: r.id, startAt: iso(r.start_at), visitorCompany: r.visitor_company, visitorName: r.visitor_name, visitorReading: r.visitor_reading,
    visitorEmail: r.visitor_email, partySize: r.party_size, hostUserIds: r.host_user_ids, instruction: r.instruction, source: r.source, calendarEventId: r.calendar_event_id,
    note: r.note, tokenHash: r.token_hash, tokenEnc: r.token_enc, codeEnc: r.code_enc, status: r.status, arrivedAt: iso(r.arrived_at),
    createdBy: r.created_by, createdAt: iso(r.created_at),
  };
}

function toCheckin(r: CheckinRow): ReceptionCheckin {
  return {
    id: r.id, visitId: r.visit_id, arrivedAt: iso(r.arrived_at), visitorCompany: r.visitor_company, visitorName: r.visitor_name,
    partySize: r.party_size, hostUserIds: r.host_user_ids, purpose: r.purpose, summary: r.summary, via: r.via, outcome: r.outcome,
    response: r.response, notifiedUserIds: r.notified_user_ids, escalatedAt: iso(r.escalated_at), createdBy: r.created_by,
    deviceId: r.device_id ?? null, transcript: r.transcript ?? null, leftAt: iso(r.left_at),
  };
}

/** 予定の列と値の対応（直すとき）。 */
const VISIT_COLUMNS: Record<keyof VisitPatch, string> = {
  startAt: 'start_at', visitorCompany: 'visitor_company', visitorName: 'visitor_name', visitorReading: 'visitor_reading', visitorEmail: 'visitor_email', partySize: 'party_size',
  hostUserIds: 'host_user_ids', instruction: 'instruction', note: 'note', status: 'status', arrivedAt: 'arrived_at',
};

/** 記録の列と値の対応（直すとき）。 */
const CHECKIN_COLUMNS: Record<keyof CheckinPatch, string> = {
  outcome: 'outcome', response: 'response', notifiedUserIds: 'notified_user_ids', escalatedAt: 'escalated_at', summary: 'summary', hostUserIds: 'host_user_ids', transcript: 'transcript', leftAt: 'left_at',
};

/** 記録の探し方を、条件の文と値にする（`$1` は会社）。 */
function checkinWhere(q: CheckinQuery, params: unknown[]): string {
  const where = ['tenant_id = $1'];
  if (q.from) { params.push(q.from); where.push(`arrived_at >= $${params.length}`); }
  if (q.to) { params.push(q.to); where.push(`arrived_at < $${params.length}`); }
  if (q.userId) { params.push(q.userId); where.push(`($${params.length} = any(host_user_ids) or $${params.length} = any(notified_user_ids))`); }
  if (q.inside) where.push(`left_at is null and purpose <> 'delivery' and outcome not in ('declined', 'abandoned')`);
  if (q.q) {
    params.push(`%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    where.push(`(visitor_company ilike $${params.length} or visitor_name ilike $${params.length} or summary ilike $${params.length})`);
  }
  return where.join(' and ');
}

/**
 * PostgreSQL の受付の置き場。
 *
 * @remarks テナント境界: 問い合わせのたびに会社を `app.tenant_id` に入れ、行単位の制限で絞る（不変則 I-2）
 */
export class PostgresReceptionStore implements ReceptionStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 4, name: 'reception' });
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<T[]> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const r = await c.query<T>(text, params);
      await c.query('commit');
      return r.rows;
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  async createVisit(tenantId: string, v: StoredVisit): Promise<void> {
    await this.q(tenantId,
      `insert into reception_visits (id, tenant_id, start_at, visitor_company, visitor_name, visitor_reading, visitor_email, party_size, host_user_ids, instruction,
         source, calendar_event_id, note, token_hash, token_enc, code_enc, status, arrived_at, created_by, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
      [v.id, tenantId, v.startAt, v.visitorCompany, v.visitorName, v.visitorReading, v.visitorEmail, v.partySize, v.hostUserIds, v.instruction,
        v.source, v.calendarEventId, v.note, v.tokenHash, v.tokenEnc, v.codeEnc, v.status, v.arrivedAt, v.createdBy, v.createdAt]);
  }

  async getVisit(tenantId: string, id: string): Promise<StoredVisit | null> {
    const rows = await this.q<VisitRow>(tenantId, `select * from reception_visits where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toVisit(rows[0]) : null;
  }

  async visitsByIds(tenantId: string, ids: string[]): Promise<StoredVisit[]> {
    if (ids.length === 0) return [];
    return (await this.q<VisitRow>(tenantId, `select * from reception_visits where tenant_id = $1 and id = any($2::text[])`, [tenantId, ids])).map(toVisit);
  }

  async visitByTokenHash(tenantId: string, tokenHash: string): Promise<StoredVisit | null> {
    const rows = await this.q<VisitRow>(tenantId, `select * from reception_visits where tenant_id = $1 and token_hash = $2`, [tenantId, tokenHash]);
    return rows[0] ? toVisit(rows[0]) : null;
  }

  async listVisits(tenantId: string, range: { from: string; to: string }, userId?: string): Promise<StoredVisit[]> {
    const params: unknown[] = [tenantId, range.from, range.to];
    let extra = '';
    if (userId) { params.push(userId); extra = ` and $4 = any(host_user_ids)`; }
    const rows = await this.q<VisitRow>(tenantId,
      `select * from reception_visits where tenant_id = $1 and start_at >= $2 and start_at < $3${extra} order by start_at, created_at`, params);
    return rows.map(toVisit);
  }

  async updateVisit(tenantId: string, id: string, patch: VisitPatch): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [tenantId, id];
    for (const [k, v] of Object.entries(patch) as [keyof VisitPatch, unknown][]) {
      if (v === undefined) continue;
      params.push(v);
      sets.push(`${VISIT_COLUMNS[k]} = $${params.length}`);
    }
    if (sets.length === 0) return;
    await this.q(tenantId, `update reception_visits set ${sets.join(', ')}, updated_at = now() where tenant_id = $1 and id = $2`, params);
  }

  async deleteVisit(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `delete from reception_visits where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async upsertCalendarVisit(tenantId: string, v: StoredVisit): Promise<boolean> {
    const rows = await this.q<{ inserted: boolean }>(tenantId,
      `insert into reception_visits (id, tenant_id, start_at, visitor_company, visitor_name, visitor_reading, visitor_email, party_size, host_user_ids, instruction,
         source, calendar_event_id, note, token_hash, token_enc, code_enc, status, created_by, created_at)
       values ($1, $2, $3, $4, $5, $6, $16, $7, $8, '', 'calendar', $9, $10, $11, $12, $13, 'expected', $14, $15)
       on conflict (tenant_id, calendar_event_id, (host_user_ids[1])) where calendar_event_id is not null
       do update set start_at = excluded.start_at, note = excluded.note,
         visitor_company = case when reception_visits.visitor_company = '' then excluded.visitor_company else reception_visits.visitor_company end,
         visitor_name = case when reception_visits.visitor_name = '' then excluded.visitor_name else reception_visits.visitor_name end,
         visitor_reading = case when reception_visits.visitor_reading = '' then excluded.visitor_reading else reception_visits.visitor_reading end,
         visitor_email = case when reception_visits.visitor_email = '' then excluded.visitor_email else reception_visits.visitor_email end,
         updated_at = now()
         where reception_visits.status = 'expected' and reception_visits.source = 'calendar'
       returning (xmax = 0) as inserted`,
      [v.id, tenantId, v.startAt, v.visitorCompany, v.visitorName, v.visitorReading, v.partySize, v.hostUserIds, v.calendarEventId, v.note,
        v.tokenHash, v.tokenEnc, v.codeEnc, v.createdBy, v.createdAt, v.visitorEmail]);
    return rows[0]?.inserted === true;
  }

  async pruneCalendarVisits(tenantId: string, hostUserId: string, range: { from: string; to: string }, keep: string[]): Promise<number> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from reception_visits where tenant_id = $1 and source = 'calendar' and status = 'expected' and host_user_ids[1] = $2
         and start_at >= $3 and start_at < $4 and not (calendar_event_id = any($5::text[])) returning id`,
      [tenantId, hostUserId, range.from, range.to, keep]);
    return rows.length;
  }

  async createCheckin(tenantId: string, c: ReceptionCheckin): Promise<void> {
    await this.q(tenantId,
      `insert into reception_checkins (id, tenant_id, visit_id, arrived_at, visitor_company, visitor_name, party_size, host_user_ids, purpose, summary,
         via, outcome, response, notified_user_ids, escalated_at, created_by, device_id, transcript, left_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
      [c.id, tenantId, c.visitId, c.arrivedAt, c.visitorCompany, c.visitorName, c.partySize, c.hostUserIds, c.purpose, c.summary,
        c.via, c.outcome, c.response ? JSON.stringify(c.response) : null, c.notifiedUserIds, c.escalatedAt, c.createdBy,
        c.deviceId, c.transcript ? JSON.stringify(c.transcript) : null, c.leftAt]);
  }

  async getCheckin(tenantId: string, id: string): Promise<ReceptionCheckin | null> {
    const rows = await this.q<CheckinRow>(tenantId, `select * from reception_checkins where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toCheckin(rows[0]) : null;
  }

  async updateCheckin(tenantId: string, id: string, patch: CheckinPatch): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [tenantId, id];
    for (const [k, v] of Object.entries(patch) as [keyof CheckinPatch, unknown][]) {
      if (v === undefined) continue;
      params.push((k === 'response' || k === 'transcript') && v ? JSON.stringify(v) : v);
      sets.push(`${CHECKIN_COLUMNS[k]} = $${params.length}`);
    }
    if (sets.length === 0) return;
    await this.q(tenantId, `update reception_checkins set ${sets.join(', ')}, updated_at = now() where tenant_id = $1 and id = $2`, params);
  }

  async listCheckins(tenantId: string, q: CheckinQuery): Promise<ReceptionCheckin[]> {
    const params: unknown[] = [tenantId];
    const where = checkinWhere(q, params);
    params.push(Math.min(q.limit ?? 50, 500), q.offset ?? 0);
    const rows = await this.q<CheckinRow>(tenantId,
      `select * from reception_checkins where ${where} order by arrived_at desc, id limit $${params.length - 1} offset $${params.length}`, params);
    return rows.map(toCheckin);
  }

  async countCheckins(tenantId: string, q: CheckinQuery): Promise<number> {
    const params: unknown[] = [tenantId];
    const rows = await this.q<{ n: string }>(tenantId, `select count(*) as n from reception_checkins where ${checkinWhere(q, params)}`, params);
    return Number(rows[0]?.n ?? 0);
  }

  async monthlyCheckins(tenantId: string, q: { from: string; userId?: string }): Promise<{ month: string; count: number; people: number }[]> {
    const params: unknown[] = [tenantId];
    const rows = await this.q<{ month: string; n: string; people: string }>(tenantId,
      `select to_char(arrived_at at time zone 'Asia/Tokyo', 'YYYY-MM') as month, count(*) as n, sum(party_size) as people
         from reception_checkins where ${checkinWhere(q, params)} and outcome <> 'abandoned' group by 1 order by 1`, params);
    return rows.map((r) => ({ month: r.month, count: Number(r.n), people: Number(r.people) }));
  }

  async openCheckins(tenantId: string): Promise<ReceptionCheckin[]> {
    const rows = await this.q<CheckinRow>(tenantId,
      `select * from reception_checkins where tenant_id = $1 and outcome = 'pending' order by arrived_at limit 200`, [tenantId]);
    return rows.map(toCheckin);
  }

  async checkinsForVisits(tenantId: string, visitIds: string[]): Promise<ReceptionCheckin[]> {
    if (visitIds.length === 0) return [];
    const rows = await this.q<CheckinRow>(tenantId,
      `select distinct on (visit_id) * from reception_checkins where tenant_id = $1 and visit_id = any($2::text[]) order by visit_id, arrived_at desc`,
      [tenantId, visitIds]);
    return rows.map(toCheckin);
  }

  /** 接続を閉じる（テスト用）。 */
  async close(): Promise<void> {
    await this.pool.end();
  }

  async purge(tenantId: string, before: string): Promise<number> {
    const a = await this.q<{ id: string }>(tenantId, `delete from reception_checkins where tenant_id = $1 and arrived_at < $2 returning id`, [tenantId, before]);
    const b = await this.q<{ id: string }>(tenantId, `delete from reception_visits where tenant_id = $1 and start_at < $2 returning id`, [tenantId, before]);
    return a.length + b.length;
  }

  async clearTranscripts(tenantId: string, before: string): Promise<number> {
    const rows = await this.q<{ id: string }>(tenantId,
      `update reception_checkins set transcript = null where tenant_id = $1 and arrived_at < $2 and transcript is not null returning id`, [tenantId, before]);
    return rows.length;
  }
}

/** テスト用のメモリの置き場。 */
export class MemoryReceptionStore implements ReceptionStore {
  readonly visits = new Map<string, StoredVisit & { tenantId: string }>();
  readonly checkins = new Map<string, ReceptionCheckin & { tenantId: string }>();

  private visitsOf(tenantId: string) {
    return [...this.visits.values()].filter((v) => v.tenantId === tenantId);
  }

  private checkinsOf(tenantId: string) {
    return [...this.checkins.values()].filter((c) => c.tenantId === tenantId);
  }

  private static strip<T extends { tenantId: string }>(x: T): Omit<T, 'tenantId'> {
    const { tenantId: _t, ...rest } = x;
    return rest;
  }

  async createVisit(tenantId: string, v: StoredVisit): Promise<void> {
    if (this.visitsOf(tenantId).some((x) => x.tokenHash === v.tokenHash)) throw new Error('印が重なりました');
    this.visits.set(v.id, { ...structuredClone(v), tenantId });
  }

  async getVisit(tenantId: string, id: string): Promise<StoredVisit | null> {
    const v = this.visits.get(id);
    return v && v.tenantId === tenantId ? MemoryReceptionStore.strip(structuredClone(v)) : null;
  }

  async visitsByIds(tenantId: string, ids: string[]): Promise<StoredVisit[]> {
    return this.visitsOf(tenantId).filter((v) => ids.includes(v.id)).map((v) => MemoryReceptionStore.strip(structuredClone(v)));
  }

  async visitByTokenHash(tenantId: string, tokenHash: string): Promise<StoredVisit | null> {
    const v = this.visitsOf(tenantId).find((x) => x.tokenHash === tokenHash);
    return v ? MemoryReceptionStore.strip(structuredClone(v)) : null;
  }

  async listVisits(tenantId: string, range: { from: string; to: string }, userId?: string): Promise<StoredVisit[]> {
    return this.visitsOf(tenantId)
      .filter((v) => v.startAt >= range.from && v.startAt < range.to && (!userId || v.hostUserIds.includes(userId)))
      .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.createdAt.localeCompare(b.createdAt))
      .map((v) => MemoryReceptionStore.strip(structuredClone(v)));
  }

  async updateVisit(tenantId: string, id: string, patch: VisitPatch): Promise<void> {
    const v = this.visits.get(id);
    if (!v || v.tenantId !== tenantId) return;
    for (const [k, val] of Object.entries(patch)) if (val !== undefined) (v as unknown as Record<string, unknown>)[k] = structuredClone(val);
  }

  async deleteVisit(tenantId: string, id: string): Promise<void> {
    const v = this.visits.get(id);
    if (v && v.tenantId === tenantId) this.visits.delete(id);
  }

  async upsertCalendarVisit(tenantId: string, v: StoredVisit): Promise<boolean> {
    const hit = this.visitsOf(tenantId).find((x) => x.calendarEventId === v.calendarEventId && x.hostUserIds[0] === v.hostUserIds[0]);
    if (!hit) {
      await this.createVisit(tenantId, { ...v, source: 'calendar', status: 'expected', instruction: '' });
      return true;
    }
    if (hit.status === 'expected' && hit.source === 'calendar') {
      hit.startAt = v.startAt;
      hit.note = v.note;
      if (!hit.visitorCompany) hit.visitorCompany = v.visitorCompany;
      if (!hit.visitorName) hit.visitorName = v.visitorName;
      if (!hit.visitorReading) hit.visitorReading = v.visitorReading;
      if (!hit.visitorEmail) hit.visitorEmail = v.visitorEmail;
    }
    return false;
  }

  async pruneCalendarVisits(tenantId: string, hostUserId: string, range: { from: string; to: string }, keep: string[]): Promise<number> {
    let n = 0;
    for (const v of this.visitsOf(tenantId)) {
      if (v.source !== 'calendar' || v.status !== 'expected' || v.hostUserIds[0] !== hostUserId) continue;
      if (v.startAt < range.from || v.startAt >= range.to || keep.includes(v.calendarEventId ?? '')) continue;
      this.visits.delete(v.id);
      n++;
    }
    return n;
  }

  async createCheckin(tenantId: string, c: ReceptionCheckin): Promise<void> {
    this.checkins.set(c.id, { ...structuredClone(c), tenantId });
  }

  async getCheckin(tenantId: string, id: string): Promise<ReceptionCheckin | null> {
    const c = this.checkins.get(id);
    return c && c.tenantId === tenantId ? MemoryReceptionStore.strip(structuredClone(c)) : null;
  }

  async updateCheckin(tenantId: string, id: string, patch: CheckinPatch): Promise<void> {
    const c = this.checkins.get(id);
    if (!c || c.tenantId !== tenantId) return;
    for (const [k, val] of Object.entries(patch)) if (val !== undefined) (c as unknown as Record<string, unknown>)[k] = structuredClone(val);
  }

  private match(tenantId: string, q: CheckinQuery) {
    const word = q.q?.toLowerCase();
    return this.checkinsOf(tenantId).filter((c) =>
      (!q.from || c.arrivedAt >= q.from) && (!q.to || c.arrivedAt < q.to)
      && (!q.userId || c.hostUserIds.includes(q.userId) || c.notifiedUserIds.includes(q.userId))
      && (!q.inside || (!c.leftAt && c.purpose !== 'delivery' && c.outcome !== 'declined' && c.outcome !== 'abandoned'))
      && (!word || [c.visitorCompany, c.visitorName, c.summary].some((s) => s.toLowerCase().includes(word))));
  }

  async listCheckins(tenantId: string, q: CheckinQuery): Promise<ReceptionCheckin[]> {
    const offset = q.offset ?? 0;
    return this.match(tenantId, q).sort((a, b) => b.arrivedAt.localeCompare(a.arrivedAt) || a.id.localeCompare(b.id))
      .slice(offset, offset + Math.min(q.limit ?? 50, 500)).map((c) => MemoryReceptionStore.strip(structuredClone(c)));
  }

  async countCheckins(tenantId: string, q: CheckinQuery): Promise<number> {
    return this.match(tenantId, q).length;
  }

  async monthlyCheckins(tenantId: string, q: { from: string; userId?: string }): Promise<{ month: string; count: number; people: number }[]> {
    const out = new Map<string, { month: string; count: number; people: number }>();
    for (const c of this.match(tenantId, q)) {
      if (c.outcome === 'abandoned') continue;
      const month = new Date(Date.parse(c.arrivedAt) + 9 * 3_600_000).toISOString().slice(0, 7);
      const m = out.get(month) ?? { month, count: 0, people: 0 };
      out.set(month, { month, count: m.count + 1, people: m.people + c.partySize });
    }
    return [...out.values()].sort((a, b) => a.month.localeCompare(b.month));
  }

  async openCheckins(tenantId: string): Promise<ReceptionCheckin[]> {
    return this.checkinsOf(tenantId).filter((c) => c.outcome === 'pending').sort((a, b) => a.arrivedAt.localeCompare(b.arrivedAt))
      .map((c) => MemoryReceptionStore.strip(structuredClone(c)));
  }

  async checkinsForVisits(tenantId: string, visitIds: string[]): Promise<ReceptionCheckin[]> {
    const out = new Map<string, ReceptionCheckin>();
    for (const c of this.checkinsOf(tenantId).sort((a, b) => a.arrivedAt.localeCompare(b.arrivedAt))) {
      if (c.visitId && visitIds.includes(c.visitId)) out.set(c.visitId, MemoryReceptionStore.strip(structuredClone(c)));
    }
    return [...out.values()];
  }

  async purge(tenantId: string, before: string): Promise<number> {
    let n = 0;
    for (const c of this.checkinsOf(tenantId)) if (c.arrivedAt < before) { this.checkins.delete(c.id); n++; }
    for (const v of this.visitsOf(tenantId)) if (v.startAt < before) { this.visits.delete(v.id); n++; }
    return n;
  }

  async clearTranscripts(tenantId: string, before: string): Promise<number> {
    let n = 0;
    for (const c of this.checkinsOf(tenantId)) if (c.arrivedAt < before && c.transcript) { c.transcript = null; n++; }
    return n;
  }
}
