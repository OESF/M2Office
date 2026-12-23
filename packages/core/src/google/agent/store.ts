/**
 * @file AI が動かす Google の読み書き（MCP）の置き場（仕様書 第14.3.6.9節、移行 275）。
 *
 * 会社の状態・利用者の AI のための許可・答えを待っている問い・MCP の回数を持つ。
 * 今の Google の接続（REST）の表とは分け、`rest` のままの会社では読むだけで何も変えない。
 */

import type pg from 'pg';
import { createPool } from '../../repository/pool.js';
import type { GoogleMcpProduct } from './products.js';
import type { GoogleQuestionChoice } from './errors.js';

/** 会社の状態（仕様書 第14.3.6.3節）。 */
export type GoogleAgentState = 'rest' | 'ready' | 'mcp';

/** 準備の確かめの結果。製品ごとに、道具の一覧を呼べたか。 */
export type GoogleAgentChecks = Partial<Record<GoogleMcpProduct, { ok: boolean; reason?: string }>>;

/** 会社の、AI が動かす Google のつなぎの記録。 */
export interface GoogleAgentLink {
  tenantId: string;
  state: GoogleAgentState;
  checks: GoogleAgentChecks;
  checkedAt: string | null;
  switchedBy: string | null;
  switchedAt: string | null;
  /** 社外の人からのメールを、Google の確かめなしで読めたか。`null` は、まだ試していないか、試せるメールが無かった。 */
  externalMail?: boolean | null;
}

/** 利用者の、AI のための許可。`refreshTokenEnc` は暗号化したもの。 */
export interface GoogleAgentGrant {
  tenantId: string;
  userId: string;
  refreshTokenEnc: string;
  googleEmail: string | null;
  scopes: string[];
  connectedAt: string;
  checkedAt: string;
}

/** 答えを待っている問い。`stateEnc` は、続きのしるしと済ませた書き込みを暗号化したもの。 */
export interface StoredGoogleQuestion {
  id: string;
  tenantId: string;
  /** 答えられる人（その Google アカウントの本人）。 */
  userId: string;
  runId: string;
  approvalId: string;
  callKey: string;
  product: GoogleMcpProduct;
  tool: string;
  title: string;
  message: string;
  choices: GoogleQuestionChoice[];
  stateEnc: string;
  choice: string | null;
  createdAt: string;
  expiresAt: string;
}

/** 1 日・1 製品ぶんの量（道具の重みを掛けた数）。 */
export interface GoogleMcpUsageRow {
  /** 太平洋時間の日（`YYYY-MM-DD`）。 */
  day: string;
  product: GoogleMcpProduct;
  units: number;
}

/** 1 日の上限と、人の頼みごとに残す分（重みを掛けた数。製品ごと）。 */
export interface GoogleMcpLimits {
  daily: number;
  reserve: number;
}

/**
 * 置き場の口。
 *
 * @remarks どの操作も会社で絞る（不変則 I-2）
 */
export interface GoogleAgentStore {
  /** 会社の状態。記録が無ければ `null`（`rest` とみなす）。 */
  link(tenantId: string): Promise<GoogleAgentLink | null>;
  saveLink(link: GoogleAgentLink): Promise<void>;
  /** 期限の日（`YYYY-MM-DD`。日本時間のその日の 0 時から）。 */
  deadline(): Promise<string>;
  /** 1 日の上限と、人の頼みごとに残す分（運営の設定）。 */
  limits(): Promise<GoogleMcpLimits>;

  /** 見回りがメールを読めないことを控える。本人・会社のそれぞれで、初めてなら `true`（知らせるのは 1 度だけ）。 */
  markReadBlocked(tenantId: string, userId: string, at: string): Promise<{ user: boolean; company: boolean }>;
  /** また読めるようになった。本人と会社の控えを消す。 */
  clearReadBlocked(tenantId: string, userId: string): Promise<void>;
  /** 上限に近いことを知らせた日を控える。前に知らせてから 7 日たっていなければ `false`。 */
  markUsageNoticed(tenantId: string, day: string): Promise<boolean>;
  /** 期限の前に知らせた段（残りの日数）を控える。同じ期限の日で、その段かそれより後の段をもう知らせていれば `false`。 */
  markDeadlineNoticed(tenantId: string, deadline: string, stage: number): Promise<boolean>;
  /** 利用者に、AI のための許可を頼んだ日を控える。前に頼んでから 7 日たっていなければ `false`。 */
  markPeopleAsked(tenantId: string, day: string): Promise<boolean>;
  /** ローカルの形で、Google の社内の例外を届け出た記録。まだなら `null`。 */
  exceptionFiled(tenantId: string): Promise<{ at: string; by: string } | null>;
  /** 届け出た記録を書く。`null` なら取り消す。 */
  saveExceptionFiled(tenantId: string, filed: { at: string; by: string } | null): Promise<void>;

  grant(tenantId: string, userId: string): Promise<GoogleAgentGrant | null>;
  grants(tenantId: string): Promise<GoogleAgentGrant[]>;
  saveGrant(grant: GoogleAgentGrant): Promise<void>;
  /** 消して、消したものを返す。`refreshTokenEnc` を渡せば、いまもそのままのときだけ消す。 */
  deleteGrant(tenantId: string, userId: string, refreshTokenEnc?: string): Promise<GoogleAgentGrant | null>;

  saveQuestion(q: StoredGoogleQuestion): Promise<void>;
  questionOfApproval(tenantId: string, approvalId: string): Promise<StoredGoogleQuestion | null>;
  questionOfCall(tenantId: string, runId: string, callKey: string): Promise<StoredGoogleQuestion | null>;
  /** 本人の、まだ答えていない問い。 */
  openQuestions(tenantId: string, userId: string): Promise<StoredGoogleQuestion[]>;
  /** 答えを書く。すでに答えていれば `false`（後の答えで上書きしない）。 */
  answerQuestion(tenantId: string, id: string, choice: string): Promise<boolean>;
  deleteQuestion(tenantId: string, id: string): Promise<void>;
  /** 期限の過ぎた、まだ答えていない問い。 */
  expiredQuestions(tenantId: string, now: string): Promise<StoredGoogleQuestion[]>;
  /** 動き終わった実行に残った問いを消す。 */
  pruneQuestions(tenantId: string): Promise<number>;

  addUsage(tenantId: string, row: GoogleMcpUsageRow): Promise<void>;
  usage(tenantId: string, sinceDay: string): Promise<GoogleMcpUsageRow[]>;
  pruneUsage(tenantId: string, beforeDay: string): Promise<number>;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

/** PostgreSQL の置き場。問い合わせごとにトランザクションを張り、行単位の制限を効かせる。 */
export class PostgresGoogleAgentStore implements GoogleAgentStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 3, name: 'google-agent' });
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

  async link(tenantId: string): Promise<GoogleAgentLink | null> {
    const [r] = await this.q(tenantId, `select * from google_agent_links where tenant_id = $1`, [tenantId]);
    return r ? {
      tenantId, state: r['state'], checks: r['checks'] ?? {}, checkedAt: iso(r['checked_at']), switchedBy: r['switched_by'], switchedAt: iso(r['switched_at']),
      externalMail: r['external_mail'] ?? null,
    } : null;
  }

  async saveLink(l: GoogleAgentLink): Promise<void> {
    await this.q(l.tenantId,
      `insert into google_agent_links (tenant_id, state, checks, checked_at, switched_by, switched_at, external_mail, updated_at) values ($1, $2, $3, $4, $5, $6, $7, now())
       on conflict (tenant_id) do update set state = excluded.state, checks = excluded.checks, checked_at = excluded.checked_at,
         switched_by = excluded.switched_by, switched_at = excluded.switched_at, external_mail = excluded.external_mail, updated_at = now()`,
      [l.tenantId, l.state, JSON.stringify(l.checks), l.checkedAt, l.switchedBy, l.switchedAt, l.externalMail ?? null]);
  }

  async deadline(): Promise<string> {
    const { rows } = await this.pool.query<{ day: string | null }>('select m2o_google_mcp_deadline() as day');
    const day = rows[0]?.day;
    if (!day) throw new Error('期限の日を読めませんでした');
    return day;
  }

  async limits(): Promise<GoogleMcpLimits> {
    const { rows } = await this.pool.query<{ daily_limit: number; reserve: number }>('select daily_limit, reserve from m2o_google_mcp_limits()');
    if (!rows[0]) throw new Error('1 日の上限を読めませんでした');
    return { daily: rows[0].daily_limit, reserve: rows[0].reserve };
  }

  async markReadBlocked(tenantId: string, userId: string, at: string): Promise<{ user: boolean; company: boolean }> {
    const user = await this.q(tenantId, `update google_agent_grants set read_blocked_at = $3 where tenant_id = $1 and user_id = $2 and read_blocked_at is null returning user_id`, [tenantId, userId, at]);
    const company = await this.q(tenantId, `update google_agent_links set read_blocked_at = $2 where tenant_id = $1 and read_blocked_at is null returning tenant_id`, [tenantId, at]);
    return { user: user.length > 0, company: company.length > 0 };
  }

  async clearReadBlocked(tenantId: string, userId: string): Promise<void> {
    await this.q(tenantId, `update google_agent_grants set read_blocked_at = null where tenant_id = $1 and user_id = $2 and read_blocked_at is not null`, [tenantId, userId]);
    await this.q(tenantId, `update google_agent_links set read_blocked_at = null where tenant_id = $1 and read_blocked_at is not null`, [tenantId]);
  }

  async markUsageNoticed(tenantId: string, day: string): Promise<boolean> {
    return (await this.q(tenantId,
      `update google_agent_links set usage_noticed_on = $2::date where tenant_id = $1 and (usage_noticed_on is null or usage_noticed_on <= $2::date - 7) returning tenant_id`, [tenantId, day])).length > 0;
  }

  async markDeadlineNoticed(tenantId: string, deadline: string, stage: number): Promise<boolean> {
    // まだ何も準備していない会社には行が無いので、作ってから控える
    return (await this.q(tenantId,
      `insert into google_agent_links (tenant_id, deadline_noticed) values ($1, $2::text || ':' || $3::int)
       on conflict (tenant_id) do update set deadline_noticed = excluded.deadline_noticed
         where google_agent_links.deadline_noticed is null or split_part(google_agent_links.deadline_noticed, ':', 1) <> $2::text
            or split_part(google_agent_links.deadline_noticed, ':', 2)::int > $3::int
       returning tenant_id`, [tenantId, deadline, stage])).length > 0;
  }

  async markPeopleAsked(tenantId: string, day: string): Promise<boolean> {
    return (await this.q(tenantId,
      `update google_agent_links set people_asked_on = $2::date where tenant_id = $1 and (people_asked_on is null or people_asked_on <= $2::date - 7) returning tenant_id`, [tenantId, day])).length > 0;
  }

  async exceptionFiled(tenantId: string): Promise<{ at: string; by: string } | null> {
    const [r] = await this.q(tenantId, `select exception_filed_at, exception_filed_by from google_agent_links where tenant_id = $1 and exception_filed_at is not null`, [tenantId]);
    return r ? { at: iso(r['exception_filed_at'])!, by: r['exception_filed_by'] ?? '' } : null;
  }

  async saveExceptionFiled(tenantId: string, filed: { at: string; by: string } | null): Promise<void> {
    await this.q(tenantId,
      `insert into google_agent_links (tenant_id, exception_filed_at, exception_filed_by) values ($1, $2, $3)
       on conflict (tenant_id) do update set exception_filed_at = excluded.exception_filed_at, exception_filed_by = excluded.exception_filed_by`,
      [tenantId, filed?.at ?? null, filed?.by ?? null]);
  }

  private grantOf(r: pg.QueryResultRow): GoogleAgentGrant {
    return {
      tenantId: r['tenant_id'], userId: r['user_id'], refreshTokenEnc: r['refresh_token_enc'], googleEmail: r['google_email'], scopes: r['scopes'],
      connectedAt: iso(r['connected_at'])!, checkedAt: iso(r['checked_at'])!,
    };
  }

  async grant(tenantId: string, userId: string): Promise<GoogleAgentGrant | null> {
    const [r] = await this.q(tenantId, `select * from google_agent_grants where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    return r ? this.grantOf(r) : null;
  }

  async grants(tenantId: string): Promise<GoogleAgentGrant[]> {
    return (await this.q(tenantId, `select * from google_agent_grants where tenant_id = $1 order by user_id`, [tenantId])).map((r) => this.grantOf(r));
  }

  async saveGrant(g: GoogleAgentGrant): Promise<void> {
    await this.q(g.tenantId,
      `insert into google_agent_grants (tenant_id, user_id, refresh_token_enc, google_email, scopes, connected_at, checked_at) values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (tenant_id, user_id) do update set refresh_token_enc = excluded.refresh_token_enc, google_email = excluded.google_email,
         scopes = excluded.scopes, connected_at = excluded.connected_at, checked_at = excluded.checked_at`,
      [g.tenantId, g.userId, g.refreshTokenEnc, g.googleEmail, g.scopes, g.connectedAt, g.checkedAt]);
  }

  async deleteGrant(tenantId: string, userId: string, refreshTokenEnc?: string): Promise<GoogleAgentGrant | null> {
    const [r] = await this.q(tenantId,
      `delete from google_agent_grants where tenant_id = $1 and user_id = $2 and ($3::text is null or refresh_token_enc = $3) returning *`,
      [tenantId, userId, refreshTokenEnc ?? null]);
    return r ? this.grantOf(r) : null;
  }

  private questionOf(r: pg.QueryResultRow): StoredGoogleQuestion {
    return {
      id: r['id'], tenantId: r['tenant_id'], userId: r['user_id'], runId: r['run_id'], approvalId: r['approval_id'], callKey: r['call_key'],
      product: r['product'], tool: r['tool'], title: r['title'], message: r['message'], choices: r['choices'], stateEnc: r['state_enc'], choice: r['choice'],
      createdAt: iso(r['created_at'])!, expiresAt: iso(r['expires_at'])!,
    };
  }

  async saveQuestion(q: StoredGoogleQuestion): Promise<void> {
    await this.q(q.tenantId,
      `insert into google_agent_questions (id, tenant_id, user_id, run_id, approval_id, call_key, product, tool, title, message, choices, state_enc, choice, created_at, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [q.id, q.tenantId, q.userId, q.runId, q.approvalId, q.callKey, q.product, q.tool, q.title, q.message, JSON.stringify(q.choices), q.stateEnc, q.choice, q.createdAt, q.expiresAt]);
  }

  async questionOfApproval(tenantId: string, approvalId: string): Promise<StoredGoogleQuestion | null> {
    const [r] = await this.q(tenantId, `select * from google_agent_questions where tenant_id = $1 and approval_id = $2`, [tenantId, approvalId]);
    return r ? this.questionOf(r) : null;
  }

  async questionOfCall(tenantId: string, runId: string, callKey: string): Promise<StoredGoogleQuestion | null> {
    const [r] = await this.q(tenantId,
      `select * from google_agent_questions where tenant_id = $1 and run_id = $2 and call_key = $3 order by created_at desc limit 1`, [tenantId, runId, callKey]);
    return r ? this.questionOf(r) : null;
  }

  async openQuestions(tenantId: string, userId: string): Promise<StoredGoogleQuestion[]> {
    return (await this.q(tenantId, `select * from google_agent_questions where tenant_id = $1 and user_id = $2 and choice is null order by created_at`, [tenantId, userId]))
      .map((r) => this.questionOf(r));
  }

  async answerQuestion(tenantId: string, id: string, choice: string): Promise<boolean> {
    return (await this.q(tenantId, `update google_agent_questions set choice = $3 where tenant_id = $1 and id = $2 and choice is null returning id`, [tenantId, id, choice])).length > 0;
  }

  async deleteQuestion(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `delete from google_agent_questions where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async expiredQuestions(tenantId: string, now: string): Promise<StoredGoogleQuestion[]> {
    return (await this.q(tenantId, `select * from google_agent_questions where tenant_id = $1 and choice is null and expires_at <= $2`, [tenantId, now]))
      .map((r) => this.questionOf(r));
  }

  async pruneQuestions(tenantId: string): Promise<number> {
    return (await this.q(tenantId,
      `delete from google_agent_questions q where q.tenant_id = $1
         and not exists (select 1 from runs r where r.id = q.run_id and r.tenant_id = $1 and r.status in ('queued', 'running', 'awaiting_approval')) returning id`, [tenantId])).length;
  }

  async addUsage(tenantId: string, r: GoogleMcpUsageRow): Promise<void> {
    await this.q(tenantId,
      `insert into google_mcp_usage (tenant_id, day, product, units) values ($1, $2, $3, $4)
       on conflict (tenant_id, day, product) do update set units = google_mcp_usage.units + excluded.units`, [tenantId, r.day, r.product, r.units]);
  }

  async usage(tenantId: string, sinceDay: string): Promise<GoogleMcpUsageRow[]> {
    const rows = await this.q<{ day: string; product: GoogleMcpProduct; units: string }>(tenantId,
      `select to_char(day, 'YYYY-MM-DD') as day, product, units::text as units from google_mcp_usage where tenant_id = $1 and day >= $2 order by day, product`, [tenantId, sinceDay]);
    return rows.map((r) => ({ day: r.day, product: r.product, units: Number(r.units) }));
  }

  async pruneUsage(tenantId: string, beforeDay: string): Promise<number> {
    return (await this.q(tenantId, `delete from google_mcp_usage where tenant_id = $1 and day < $2 returning day`, [tenantId, beforeDay])).length;
  }
}

/** メモリの置き場（自動テスト用）。 */
export class InMemoryGoogleAgentStore implements GoogleAgentStore {
  readonly links = new Map<string, GoogleAgentLink>();
  readonly grantRows = new Map<string, GoogleAgentGrant>();
  readonly questions = new Map<string, StoredGoogleQuestion>();
  readonly usageRows = new Map<string, GoogleMcpUsageRow & { tenantId: string }>();
  deadlineDay = '2027-02-01';
  limitRow: GoogleMcpLimits = { daily: 5000, reserve: 1000 };
  readonly blockedRows = new Set<string>();
  readonly noticedOn = new Map<string, string>();
  readonly deadlineNoticed = new Map<string, { deadline: string; stage: number }>();
  readonly askedOn = new Map<string, string>();
  readonly filed = new Map<string, { at: string; by: string }>();
  /** 動いている実行か。{@link pruneQuestions} が使う。 */
  isLive: (runId: string) => boolean = () => true;

  async link(tenantId: string) { return this.links.get(tenantId) ?? null; }
  async saveLink(l: GoogleAgentLink) { this.links.set(l.tenantId, { ...l }); }
  async deadline() { return this.deadlineDay; }
  async limits() { return this.limitRow; }
  async markReadBlocked(tenantId: string, userId: string) {
    const first = (k: string) => !this.blockedRows.has(k) && !!this.blockedRows.add(k);
    return { user: first(`${tenantId}:${userId}`), company: first(tenantId) };
  }
  async clearReadBlocked(tenantId: string, userId: string) { this.blockedRows.delete(tenantId); this.blockedRows.delete(`${tenantId}:${userId}`); }
  async markUsageNoticed(tenantId: string, day: string) {
    const last = this.noticedOn.get(tenantId);
    if (last && Date.parse(day) - Date.parse(last) < 7 * 86_400_000) return false;
    this.noticedOn.set(tenantId, day);
    return true;
  }
  async markDeadlineNoticed(tenantId: string, deadline: string, stage: number) {
    const last = this.deadlineNoticed.get(tenantId);
    if (last && last.deadline === deadline && last.stage <= stage) return false;
    this.deadlineNoticed.set(tenantId, { deadline, stage });
    return true;
  }
  async markPeopleAsked(tenantId: string, day: string) {
    const last = this.askedOn.get(tenantId);
    if (last && Date.parse(day) - Date.parse(last) < 7 * 86_400_000) return false;
    this.askedOn.set(tenantId, day);
    return true;
  }
  async exceptionFiled(tenantId: string) { return this.filed.get(tenantId) ?? null; }
  async saveExceptionFiled(tenantId: string, filed: { at: string; by: string } | null) {
    if (filed) this.filed.set(tenantId, filed); else this.filed.delete(tenantId);
  }

  async grant(tenantId: string, userId: string) { return this.grantRows.get(`${tenantId}:${userId}`) ?? null; }
  async grants(tenantId: string) { return [...this.grantRows.values()].filter((g) => g.tenantId === tenantId); }
  async saveGrant(g: GoogleAgentGrant) { this.grantRows.set(`${g.tenantId}:${g.userId}`, { ...g }); }
  async deleteGrant(tenantId: string, userId: string, refreshTokenEnc?: string) {
    const hit = this.grantRows.get(`${tenantId}:${userId}`);
    if (!hit || (refreshTokenEnc !== undefined && hit.refreshTokenEnc !== refreshTokenEnc)) return null;
    this.grantRows.delete(`${tenantId}:${userId}`);
    return hit;
  }

  private own(tenantId: string) { return [...this.questions.values()].filter((q) => q.tenantId === tenantId); }
  async saveQuestion(q: StoredGoogleQuestion) { this.questions.set(q.id, { ...q }); }
  async questionOfApproval(tenantId: string, approvalId: string) { return this.own(tenantId).find((q) => q.approvalId === approvalId) ?? null; }
  async questionOfCall(tenantId: string, runId: string, callKey: string) {
    return this.own(tenantId).filter((q) => q.runId === runId && q.callKey === callKey).at(-1) ?? null;
  }
  async openQuestions(tenantId: string, userId: string) { return this.own(tenantId).filter((q) => q.userId === userId && !q.choice); }
  async answerQuestion(tenantId: string, id: string, choice: string) {
    const q = this.own(tenantId).find((x) => x.id === id);
    if (!q || q.choice) return false;
    this.questions.set(id, { ...q, choice });
    return true;
  }
  async deleteQuestion(tenantId: string, id: string) { if (this.questions.get(id)?.tenantId === tenantId) this.questions.delete(id); }
  async expiredQuestions(tenantId: string, now: string) { return this.own(tenantId).filter((q) => !q.choice && q.expiresAt <= now); }
  async pruneQuestions(tenantId: string) {
    const gone = this.own(tenantId).filter((q) => !this.isLive(q.runId));
    for (const q of gone) this.questions.delete(q.id);
    return gone.length;
  }

  async addUsage(tenantId: string, r: GoogleMcpUsageRow) {
    const key = `${tenantId}:${r.day}:${r.product}`;
    this.usageRows.set(key, { ...r, tenantId, units: (this.usageRows.get(key)?.units ?? 0) + r.units });
  }
  async usage(tenantId: string, sinceDay: string) {
    return [...this.usageRows.values()].filter((r) => r.tenantId === tenantId && r.day >= sinceDay).map(({ tenantId: _t, ...r }) => r);
  }
  async pruneUsage(tenantId: string, beforeDay: string) {
    const gone = [...this.usageRows].filter(([, r]) => r.tenantId === tenantId && r.day < beforeDay);
    for (const [k] of gone) this.usageRows.delete(k);
    return gone.length;
  }
}
