/**
 * @file 満足度の調べの置き場（仕様書 第60.19.5節・第60.19.7節）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * 1 回に承認するまとまり（1 週間分）と、その中の 1 通ずつを持つ。答えも 1 通の行に入れる（答え直しは上書き）。
 * 送る前の 1 通は「送っている」に変えられた 1 度だけ送る（{@link CrmSurveyStore.claim}）。途中で止まっても、同じ人に 2 通送らないため。
 * まとめたお客様は、読むときに先をたどる（`accountId` は書き換えない）。
 */

import pg from 'pg';
import type { CrmSurveyScore, CrmSurveyTrigger } from '@m2office/shared';
import { createPool } from '../repository/pool.js';

/** 1 回に承認するまとまり。 */
export interface StoredSurveyBatch {
  id: string;
  /** `mark` は、その週に選び終えた印（送る相手がいない週も、翌日にもう一度選ばないため）。 */
  kind: 'ask' | 'mark';
  /** 承認する人（印では空）。 */
  userId: string;
  /** 窓口のアカウントから送るか（いいえなら、承認する人の Gmail）。 */
  fromMailbox: boolean;
  status: 'draft' | 'sending' | 'done';
  runId: string | null;
  createdAt: string;
}

/** 満足度の 1 通の状態。 */
export type SurveyState = 'draft' | 'removed' | 'sending' | 'sent' | 'skipped' | 'failed';

/** 満足度の 1 通。 */
export interface StoredSurvey {
  id: string;
  batchId: string;
  accountId: string;
  contactId: string | null;
  trigger: CrmSurveyTrigger;
  triggerId: string;
  name: string;
  company: string;
  /** 送り先（小文字）。 */
  email: string;
  subject: string;
  lead: string;
  question: string;
  state: SurveyState;
  /** 送らなかった・送れなかった理由。 */
  reason: string;
  sentAt: string | null;
  score: CrmSurveyScore | null;
  comment: string;
  answeredAt: string | null;
  /** AI が一言を読んだ日時。 */
  readAt: string | null;
  createdAt: string;
}

/** 新しく入れる 1 通。 */
export type NewSurvey = Omit<StoredSurvey, 'batchId' | 'state' | 'reason' | 'sentAt' | 'score' | 'comment' | 'answeredAt' | 'readAt' | 'createdAt'>;
/** 1 通の直し。 */
export type SurveyPatch = Partial<Pick<StoredSurvey, 'state' | 'reason' | 'sentAt' | 'score' | 'comment' | 'answeredAt' | 'readAt'>>;

/** 満足度の調べの置き場。 */
export interface CrmSurveyStore {
  /** まとまりと、その中の 1 通ずつを入れる。同じきっかけで同じ人に聞くものがあれば、その 1 通は入れない。 @returns 入れた数 */
  createBatch(tenantId: string, batch: Pick<StoredSurveyBatch, 'id' | 'kind' | 'userId' | 'fromMailbox' | 'createdAt'>, rows: NewSurvey[]): Promise<number>;
  getBatch(tenantId: string, id: string): Promise<StoredSurveyBatch | null>;
  /** その実行で承認するまとまり（承認の画面に、送る相手を出すため）。 */
  batchOfRun(tenantId: string, runId: string): Promise<StoredSurveyBatch | null>;
  updateBatch(tenantId: string, id: string, patch: Partial<Pick<StoredSurveyBatch, 'status' | 'runId'>>): Promise<void>;
  /** まとまりを、中の 1 通ごと消す（承認へ進められなかったとき）。 */
  removeBatch(tenantId: string, id: string): Promise<void>;
  /** 最後に選び終えた日時（{@link StoredSurveyBatch.kind} が `mark`）。 */
  lastMark(tenantId: string): Promise<string | null>;
  /** まとまりの中の 1 通ずつ（入れた順）。 */
  ofBatch(tenantId: string, batchId: string): Promise<StoredSurvey[]>;
  get(tenantId: string, id: string): Promise<StoredSurvey | null>;
  /** 会社の 1 通ずつのすべて（新しい順）。 */
  list(tenantId: string): Promise<StoredSurvey[]>;
  update(tenantId: string, id: string, patch: SurveyPatch): Promise<void>;
  /** 送らない・やはり送るを変える（まだ送り始めていないものだけ）。 @returns 変えたか */
  setRemoved(tenantId: string, batchId: string, id: string, removed: boolean): Promise<boolean>;
  /** 送ると決めた 1 通を「送っている」にする。 @returns 自分が変えられたか（`false` なら、もう送ったか外した） */
  claim(tenantId: string, id: string): Promise<boolean>;
  remove(tenantId: string, ids: string[]): Promise<void>;
  close?(): Promise<void>;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- 行の形は列と 1 対 1 で、下の変換だけが読む */
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ''));
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));
const toBatch = (r: any): StoredSurveyBatch => ({
  id: r.id, kind: r.kind, userId: r.user_id, fromMailbox: r.from_mailbox, status: r.status, runId: r.run_id ?? null, createdAt: iso(r.created_at),
});
const toSurvey = (r: any): StoredSurvey => ({
  id: r.id, batchId: r.batch_id, accountId: r.account_id, contactId: r.contact_id ?? null, trigger: r.trigger, triggerId: r.trigger_id, name: r.name, company: r.company, email: r.email,
  subject: r.subject, lead: r.lead, question: r.question, state: r.state, reason: r.reason, sentAt: isoOrNull(r.sent_at), score: r.score ?? null, comment: r.comment,
  answeredAt: isoOrNull(r.answered_at), readAt: isoOrNull(r.read_at), createdAt: iso(r.created_at),
});
/* eslint-enable @typescript-eslint/no-explicit-any */

/** 直せる項目と列の対応（利用者の入力を列名に使わない）。 */
const COLUMNS: Record<keyof SurveyPatch, string> = { state: 'state', reason: 'reason', sentAt: 'sent_at', score: 'score', comment: 'comment', answeredAt: 'answered_at', readAt: 'read_at' };

/** PostgreSQL の置き場。どの問い合わせも会社の ID で絞る（行単位の分離と二重に守る）。 */
export class PostgresCrmSurveyStore implements CrmSurveyStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'crm-survey' });
  }

  /** つなぎを閉じる（テストの後片付け）。 */
  async close(): Promise<void> { await this.pool.end(); }

  private async tx<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const r = await fn(c);
      await c.query('commit');
      return r;
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  private q(tenantId: string, text: string, params: unknown[]): Promise<pg.QueryResult> {
    return this.tx(tenantId, (c) => c.query(text, params));
  }

  async createBatch(tenantId: string, b: Pick<StoredSurveyBatch, 'id' | 'kind' | 'userId' | 'fromMailbox' | 'createdAt'>, rows: NewSurvey[]): Promise<number> {
    return this.tx(tenantId, async (c) => {
      // 印は最後の 1 つだけを残す
      if (b.kind === 'mark') await c.query(`delete from crm_survey_batches where tenant_id = $1 and kind = 'mark'`, [tenantId]);
      await c.query('insert into crm_survey_batches (id, tenant_id, kind, user_id, from_mailbox, created_at) values ($1, $2, $3, $4, $5, $6)', [b.id, tenantId, b.kind, b.userId, b.fromMailbox, b.createdAt]);
      let n = 0;
      for (const s of rows) {
        // 1 通ずつ作った時刻をずらし、並びを保つ
        const r = await c.query(
          `insert into crm_surveys (id, tenant_id, batch_id, account_id, contact_id, trigger, trigger_id, name, company, email, subject, lead, question, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) on conflict (tenant_id, trigger, trigger_id, email) do nothing`,
          [s.id, tenantId, b.id, s.accountId, s.contactId, s.trigger, s.triggerId, s.name, s.company, s.email, s.subject, s.lead, s.question, new Date(Date.parse(b.createdAt) + n).toISOString()]);
        n += r.rowCount ?? 0;
      }
      return n;
    });
  }

  async getBatch(tenantId: string, id: string): Promise<StoredSurveyBatch | null> {
    const r = (await this.q(tenantId, `select * from crm_survey_batches where tenant_id = $1 and id = $2 and kind = 'ask'`, [tenantId, id])).rows[0];
    return r ? toBatch(r) : null;
  }

  async batchOfRun(tenantId: string, runId: string): Promise<StoredSurveyBatch | null> {
    const r = (await this.q(tenantId, `select * from crm_survey_batches where tenant_id = $1 and run_id = $2 and kind = 'ask'`, [tenantId, runId])).rows[0];
    return r ? toBatch(r) : null;
  }

  async updateBatch(tenantId: string, id: string, p: Partial<Pick<StoredSurveyBatch, 'status' | 'runId'>>): Promise<void> {
    await this.q(tenantId, 'update crm_survey_batches set status = coalesce($3, status), run_id = coalesce($4, run_id) where tenant_id = $1 and id = $2', [tenantId, id, p.status ?? null, p.runId ?? null]);
  }

  async removeBatch(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, 'delete from crm_survey_batches where tenant_id = $1 and id = $2', [tenantId, id]);
  }

  async lastMark(tenantId: string): Promise<string | null> {
    return isoOrNull((await this.q(tenantId, `select max(created_at) as at from crm_survey_batches where tenant_id = $1 and kind = 'mark'`, [tenantId])).rows[0]?.at);
  }

  async ofBatch(tenantId: string, batchId: string): Promise<StoredSurvey[]> {
    return (await this.q(tenantId, 'select * from crm_surveys where tenant_id = $1 and batch_id = $2 order by created_at, id', [tenantId, batchId])).rows.map(toSurvey);
  }

  async get(tenantId: string, id: string): Promise<StoredSurvey | null> {
    const r = (await this.q(tenantId, 'select * from crm_surveys where tenant_id = $1 and id = $2', [tenantId, id])).rows[0];
    return r ? toSurvey(r) : null;
  }

  async list(tenantId: string): Promise<StoredSurvey[]> {
    return (await this.q(tenantId, 'select * from crm_surveys where tenant_id = $1 order by created_at desc, id', [tenantId])).rows.map(toSurvey);
  }

  async update(tenantId: string, id: string, patch: SurveyPatch): Promise<void> {
    const params: unknown[] = [tenantId, id];
    const sets = (Object.entries(patch) as [keyof SurveyPatch, unknown][]).filter(([k, v]) => v !== undefined && COLUMNS[k]).map(([k, v]) => { params.push(v); return `${COLUMNS[k]} = $${params.length}`; });
    if (sets.length) await this.q(tenantId, `update crm_surveys set ${sets.join(', ')} where tenant_id = $1 and id = $2`, params);
  }

  async setRemoved(tenantId: string, batchId: string, id: string, removed: boolean): Promise<boolean> {
    const r = await this.q(tenantId, `update crm_surveys s set state = $4 from crm_survey_batches b
      where s.tenant_id = $1 and s.batch_id = $2 and s.id = $3 and s.state in ('draft', 'removed') and b.id = s.batch_id and b.status = 'draft'`, [tenantId, batchId, id, removed ? 'removed' : 'draft']);
    return (r.rowCount ?? 0) > 0;
  }

  async claim(tenantId: string, id: string): Promise<boolean> {
    return ((await this.q(tenantId, `update crm_surveys set state = 'sending' where tenant_id = $1 and id = $2 and state = 'draft'`, [tenantId, id])).rowCount ?? 0) > 0;
  }

  async remove(tenantId: string, ids: string[]): Promise<void> {
    if (ids.length) await this.q(tenantId, 'delete from crm_surveys where tenant_id = $1 and id = any($2::text[])', [tenantId, ids]);
  }
}

/** テスト用のメモリの置き場。 */
export class MemoryCrmSurveyStore implements CrmSurveyStore {
  readonly batches: (StoredSurveyBatch & { tenantId: string })[] = [];
  readonly rows: (StoredSurvey & { tenantId: string })[] = [];

  private one(tenantId: string, id: string) { return this.rows.find((r) => r.tenantId === tenantId && r.id === id); }
  private strip<T extends { tenantId: string }>({ tenantId: _t, ...r }: T): Omit<T, 'tenantId'> { return structuredClone(r); }
  private drop<T>(list: T[], hit: (x: T) => boolean) { for (let i = list.length - 1; i >= 0; i--) if (hit(list[i]!)) list.splice(i, 1); }

  async createBatch(tenantId: string, b: Pick<StoredSurveyBatch, 'id' | 'kind' | 'userId' | 'fromMailbox' | 'createdAt'>, rows: NewSurvey[]): Promise<number> {
    if (b.kind === 'mark') this.drop(this.batches, (x) => x.tenantId === tenantId && x.kind === 'mark');
    this.batches.push({ ...b, tenantId, status: 'draft', runId: null });
    let n = 0;
    for (const s of rows) {
      if (this.rows.some((x) => x.tenantId === tenantId && x.trigger === s.trigger && x.triggerId === s.triggerId && x.email === s.email)) continue;
      this.rows.push({ ...structuredClone(s), tenantId, batchId: b.id, state: 'draft', reason: '', sentAt: null, score: null, comment: '', answeredAt: null, readAt: null, createdAt: new Date(Date.parse(b.createdAt) + n).toISOString() });
      n += 1;
    }
    return n;
  }

  async getBatch(tenantId: string, id: string): Promise<StoredSurveyBatch | null> {
    const b = this.batches.find((x) => x.tenantId === tenantId && x.id === id && x.kind === 'ask');
    return b ? this.strip(b) : null;
  }

  async batchOfRun(tenantId: string, runId: string): Promise<StoredSurveyBatch | null> {
    const b = this.batches.find((x) => x.tenantId === tenantId && x.runId === runId && x.kind === 'ask');
    return b ? this.strip(b) : null;
  }

  async updateBatch(tenantId: string, id: string, p: Partial<Pick<StoredSurveyBatch, 'status' | 'runId'>>): Promise<void> {
    const b = this.batches.find((x) => x.tenantId === tenantId && x.id === id);
    if (b) Object.assign(b, p);
  }

  async removeBatch(tenantId: string, id: string): Promise<void> {
    this.drop(this.batches, (b) => b.tenantId === tenantId && b.id === id);
    this.drop(this.rows, (r) => r.tenantId === tenantId && r.batchId === id);
  }

  async lastMark(tenantId: string): Promise<string | null> {
    return this.batches.find((b) => b.tenantId === tenantId && b.kind === 'mark')?.createdAt ?? null;
  }

  async ofBatch(tenantId: string, batchId: string): Promise<StoredSurvey[]> {
    return this.rows.filter((r) => r.tenantId === tenantId && r.batchId === batchId).map((r) => this.strip(r));
  }

  async get(tenantId: string, id: string): Promise<StoredSurvey | null> {
    const r = this.one(tenantId, id);
    return r ? this.strip(r) : null;
  }

  async list(tenantId: string): Promise<StoredSurvey[]> {
    return this.rows.filter((r) => r.tenantId === tenantId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((r) => this.strip(r));
  }

  async update(tenantId: string, id: string, patch: SurveyPatch): Promise<void> {
    const r = this.one(tenantId, id);
    if (r) Object.assign(r, structuredClone(patch));
  }

  async setRemoved(tenantId: string, batchId: string, id: string, removed: boolean): Promise<boolean> {
    const r = this.one(tenantId, id);
    if (!r || r.batchId !== batchId || (r.state !== 'draft' && r.state !== 'removed') || this.batches.find((b) => b.id === batchId)?.status !== 'draft') return false;
    r.state = removed ? 'removed' : 'draft';
    return true;
  }

  async claim(tenantId: string, id: string): Promise<boolean> {
    const r = this.one(tenantId, id);
    if (r?.state !== 'draft') return false;
    r.state = 'sending';
    return true;
  }

  async remove(tenantId: string, ids: string[]): Promise<void> {
    this.drop(this.rows, (r) => r.tenantId === tenantId && ids.includes(r.id));
  }
}
