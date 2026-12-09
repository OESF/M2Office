/**
 * @file 秘書のメモの置き場（仕様書 第10.17節、ADR-0155）。PostgreSQL と、自動テスト用のメモリの 2 つ。
 *
 * メモは本人だけのもの。どの操作も会社（テナント）と本人の両方で絞る（不変則 I-2。会社の境界は行単位の制限でも効く。移行 214）。
 * 知らせを送った印は、印が付いていなかったときだけ付け、付けられたかを返す（同じ知らせを 2 度送らない。第10.17.3節）。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';
import type { MemoKind, MemoSource, MemoState, SecretaryMemo } from '@m2office/shared';

/** 知らせの段。知らせる時刻・期限の前・期限。 */
export type MemoStage = 'remind' | 'nudge' | 'due';

/** 直せる項目。 */
export interface MemoPatch {
  text?: string;
  kind?: MemoKind;
  remindAt?: string | null;
  dueAt?: string | null;
  nudgeAt?: string | null;
  state?: MemoState;
  /** 知らせる時刻を変えたときは、送った印を消して、もう一度知らせられるようにする。 */
  resetReminded?: boolean;
  /** 期限を変えたときは、期限の前と期限の印を消す。 */
  resetDue?: boolean;
}

/** 探す条件。 */
export interface MemoQuery {
  /** 状態。省けば全部。 */
  states?: MemoState[];
  /** この時刻より後に済んだ・やめたものだけ（済んだものを含めるとき）。 */
  closedSince?: string;
  limit?: number;
}

/**
 * メモの置き場。
 *
 * @remarks どの操作も会社と本人で絞る（不変則 I-2）。見回り（`listDue`）だけは本人をまたぐが、会社では絞る
 */
export interface MemoStore {
  create(m: SecretaryMemo): Promise<void>;
  get(tenantId: string, userId: string, id: string): Promise<SecretaryMemo | null>;
  /** 本人のメモ。作った日時の新しい順。 */
  list(tenantId: string, userId: string, q?: MemoQuery): Promise<SecretaryMemo[]>;
  /** 直す。本人のメモでなければ `null`。 */
  update(tenantId: string, userId: string, id: string, patch: MemoPatch, at: string): Promise<SecretaryMemo | null>;
  /** 残っているメモのうち、まだ送っていない知らせの時刻が `at` までに来たもの（会社の全員の分。見回りが使う）。 */
  listDue(tenantId: string, at: string): Promise<SecretaryMemo[]>;
  /** 送った印を付ける。初めてなら `true`。 */
  markSent(tenantId: string, id: string, stage: MemoStage, at: string): Promise<boolean>;
  /** 済んだ・やめた日時が `before` より前のメモを消す（Q-400）。消した数。 */
  purge(tenantId: string, before: string): Promise<number>;
}

/** 時刻の列を ISO 8601 にする。 */
function time(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
}

interface MemoRow {
  id: string; tenant_id: string; user_id: string; body: string; kind: MemoKind; remind_at: unknown; due_at: unknown; nudge_at: unknown;
  state: MemoState; source: MemoSource; created_at: unknown; updated_at: unknown; closed_at: unknown;
  reminded_at: unknown; nudged_at: unknown; due_asked_at: unknown;
}

function toMemo(r: MemoRow): SecretaryMemo {
  return {
    id: r.id, tenantId: r.tenant_id, userId: r.user_id, text: r.body, kind: r.kind,
    remindAt: time(r.remind_at), dueAt: time(r.due_at), nudgeAt: time(r.nudge_at), state: r.state, source: r.source,
    createdAt: time(r.created_at) ?? '', updatedAt: time(r.updated_at) ?? '', closedAt: time(r.closed_at),
    remindedAt: time(r.reminded_at), nudgedAt: time(r.nudged_at), dueAskedAt: time(r.due_asked_at),
  };
}

/** 段ごとの、送った印の列。 */
const STAGE_COLUMN: Record<MemoStage, 'reminded_at' | 'nudged_at' | 'due_asked_at'> = {
  remind: 'reminded_at', nudge: 'nudged_at', due: 'due_asked_at',
};

/**
 * PostgreSQL のメモの置き場。
 *
 * @remarks 問い合わせごとにトランザクションを張り、`app.tenant_id` を設定する（行単位の制限。移行 214）
 */
export class PostgresMemoStore implements MemoStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'memos' });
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

  async create(m: SecretaryMemo): Promise<void> {
    await this.q(m.tenantId,
      `insert into secretary_memos (id, tenant_id, user_id, body, kind, remind_at, due_at, nudge_at, state, source, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
      [m.id, m.tenantId, m.userId, m.text, m.kind, m.remindAt, m.dueAt, m.nudgeAt, m.state, m.source, m.createdAt]);
  }

  async get(tenantId: string, userId: string, id: string): Promise<SecretaryMemo | null> {
    const rows = await this.q<MemoRow>(tenantId, `select * from secretary_memos where tenant_id = $1 and user_id = $2 and id = $3`, [tenantId, userId, id]);
    return rows[0] ? toMemo(rows[0]) : null;
  }

  async list(tenantId: string, userId: string, q: MemoQuery = {}): Promise<SecretaryMemo[]> {
    const states = q.states ?? ['open', 'done', 'cancelled'];
    const rows = await this.q<MemoRow>(tenantId,
      `select * from secretary_memos
        where tenant_id = $1 and user_id = $2 and state = any($3::text[])
          and (state = 'open' or $4::timestamptz is null or closed_at >= $4::timestamptz)
        order by created_at desc limit $5`,
      [tenantId, userId, states, q.closedSince ?? null, Math.min(q.limit ?? 200, 500)]);
    return rows.map(toMemo);
  }

  async update(tenantId: string, userId: string, id: string, patch: MemoPatch, at: string): Promise<SecretaryMemo | null> {
    const sets: string[] = ['updated_at = $4'];
    const params: unknown[] = [tenantId, userId, id, at];
    const put = (col: string, v: unknown) => {
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    };
    if (patch.text !== undefined) put('body', patch.text);
    if (patch.kind !== undefined) put('kind', patch.kind);
    if (patch.remindAt !== undefined) put('remind_at', patch.remindAt);
    if (patch.dueAt !== undefined) put('due_at', patch.dueAt);
    if (patch.nudgeAt !== undefined) put('nudge_at', patch.nudgeAt);
    if (patch.state !== undefined) {
      put('state', patch.state);
      sets.push(patch.state === 'open' ? 'closed_at = null' : 'closed_at = $4');
    }
    if (patch.resetReminded) sets.push('reminded_at = null');
    if (patch.resetDue) sets.push('nudged_at = null', 'due_asked_at = null');
    const rows = await this.q<MemoRow>(tenantId,
      `update secretary_memos set ${sets.join(', ')} where tenant_id = $1 and user_id = $2 and id = $3 returning *`, params);
    return rows[0] ? toMemo(rows[0]) : null;
  }

  async listDue(tenantId: string, at: string): Promise<SecretaryMemo[]> {
    const rows = await this.q<MemoRow>(tenantId,
      `select * from secretary_memos
        where tenant_id = $1 and state = 'open'
          and ((remind_at <= $2 and reminded_at is null) or (nudge_at <= $2 and nudged_at is null) or (due_at <= $2 and due_asked_at is null))
        order by coalesce(remind_at, nudge_at, due_at) limit 500`,
      [tenantId, at]);
    return rows.map(toMemo);
  }

  async markSent(tenantId: string, id: string, stage: MemoStage, at: string): Promise<boolean> {
    const col = STAGE_COLUMN[stage];
    const rows = await this.q<{ id: string }>(tenantId,
      `update secretary_memos set ${col} = $3 where tenant_id = $1 and id = $2 and ${col} is null returning id`, [tenantId, id, at]);
    return rows.length > 0;
  }

  async purge(tenantId: string, before: string): Promise<number> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from secretary_memos where tenant_id = $1 and state <> 'open' and closed_at < $2 returning id`, [tenantId, before]);
    return rows.length;
  }
}

/**
 * メモリのメモの置き場。自動テストに使う。
 */
export class MemoryMemoStore implements MemoStore {
  readonly rows: SecretaryMemo[] = [];

  async create(m: SecretaryMemo): Promise<void> {
    this.rows.push({ ...m });
  }

  async get(tenantId: string, userId: string, id: string): Promise<SecretaryMemo | null> {
    const m = this.rows.find((r) => r.tenantId === tenantId && r.userId === userId && r.id === id);
    return m ? { ...m } : null;
  }

  async list(tenantId: string, userId: string, q: MemoQuery = {}): Promise<SecretaryMemo[]> {
    const states = q.states ?? ['open', 'done', 'cancelled'];
    return this.rows
      .filter((r) => r.tenantId === tenantId && r.userId === userId && states.includes(r.state))
      .filter((r) => r.state === 'open' || !q.closedSince || (r.closedAt ?? '') >= q.closedSince)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.min(q.limit ?? 200, 500))
      .map((r) => ({ ...r }));
  }

  async update(tenantId: string, userId: string, id: string, patch: MemoPatch, at: string): Promise<SecretaryMemo | null> {
    const m = this.rows.find((r) => r.tenantId === tenantId && r.userId === userId && r.id === id);
    if (!m) return null;
    if (patch.text !== undefined) m.text = patch.text;
    if (patch.kind !== undefined) m.kind = patch.kind;
    if (patch.remindAt !== undefined) m.remindAt = patch.remindAt;
    if (patch.dueAt !== undefined) m.dueAt = patch.dueAt;
    if (patch.nudgeAt !== undefined) m.nudgeAt = patch.nudgeAt;
    if (patch.state !== undefined) {
      m.state = patch.state;
      m.closedAt = patch.state === 'open' ? null : at;
    }
    if (patch.resetReminded) m.remindedAt = null;
    if (patch.resetDue) {
      m.nudgedAt = null;
      m.dueAskedAt = null;
    }
    m.updatedAt = at;
    return { ...m };
  }

  async listDue(tenantId: string, at: string): Promise<SecretaryMemo[]> {
    const due = (t: string | null, sent: string | null) => !!t && t <= at && !sent;
    return this.rows
      .filter((r) => r.tenantId === tenantId && r.state === 'open')
      .filter((r) => due(r.remindAt, r.remindedAt) || due(r.nudgeAt, r.nudgedAt) || due(r.dueAt, r.dueAskedAt))
      .map((r) => ({ ...r }));
  }

  async markSent(tenantId: string, id: string, stage: MemoStage, at: string): Promise<boolean> {
    const m = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!m) return false;
    const key = stage === 'remind' ? 'remindedAt' : stage === 'nudge' ? 'nudgedAt' : 'dueAskedAt';
    if (m[key]) return false;
    m[key] = at;
    return true;
  }

  async purge(tenantId: string, before: string): Promise<number> {
    let n = 0;
    for (let i = this.rows.length - 1; i >= 0; i--) {
      const r = this.rows[i]!;
      if (r.tenantId === tenantId && r.state !== 'open' && r.closedAt && r.closedAt < before) {
        this.rows.splice(i, 1);
        n++;
      }
    }
    return n;
  }
}
