/**
 * @file PostgreSQL による永続化層の実装。
 *
 * 問い合わせごとにトランザクションを張って `app.tenant_id` を設定し、
 * データベースの行レベルセキュリティでテナントを分離する。
 *
 * @see 仕様書 第8.5.5節 RLS 実装上の注意
 */

import pg from 'pg';
import { createPool } from './pool.js';
import type {
  Approval, Artifact, AuditEvent, Brief, Job, JobOrigin, Notification, Run, RunStep, Schedule, Session,
  StoredFile, Tenant, TenantSettings, User, UserGroup, GroupChatSpace, UserSettings,
  CrewGuide,
} from '@m2office/shared';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, STANDARD_SYNONYMS, normalizeTextSize } from '@m2office/shared';
import type { AgentEvent, AskedRun, Plan, PlanStep, DecidedApproval, AuditQuery, CompartmentAssignment, Conversation, ConversationDigest, MemoryCandidate, Promotion, CredentialKind, GoogleConnection, UserPhoto, TenantCredential, TenantConnection, ConnectionSecret, UserConnection, DisabledConnectorTool, InstalledExtension, PrivateExtension, KnowledgeEmbedItem, KnowledgeEmbedStatus, KnowledgeItem, KnowledgeSearchOptions, KnowledgeSearchResult, KnowledgeSectionView, KnowledgeStatus, KnowledgeVersion, Memory, MemoryEmbedItem, CaseNote, LiveRecording, QuoteRecord, ScheduleRequest, Repository, RunFilter, RunStatRow, UserProfile } from './types.js';
import { SPLIT_VERSION, citationOf, splitKnowledge } from '../knowledge/sections.js';
import { FUSION_DEPTH, SEARCH_CANDIDATES, SEMANTIC_THRESHOLD, asksOldVersion, bigrams, expandTerms, extractTerms, fuseRankings, limitSections, normalizeForSearch, orderSections, rankSections, rewritesOf } from '../knowledge/search.js';
import { createHash } from 'node:crypto';
import { TOOL_GAP_KEEP_DAYS, type ToolGap } from '../tools/gaps.js';

/** 日本時間の今日（`YYYY-MM-DD`）。社内規程の施行日で版を切り替えるのに使う（第11.11.2節）。 */
const jstToday = (now = new Date()) => new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
/** 改定前の規程を探すときに見る古い版の数（第11.11.2節）。 */
const OLD_VERSION_SCAN = 30;
/** 知識の一覧の列（別名 `k`）。日付の列は文字にして返す（`date` を `Date` にしない）。 */
const KNOWLEDGE_COLUMNS = `k.id, k.tenant_id as "tenantId", k.kind, k.title, k.body, k.source, k.compartment,
  k.updated_at as "updatedAt", k.version, k.origin_run_id as "originRunId", k.google_derived as "googleDerived",
  k.category, k.status, k.status_at as "statusAt", k.status_reason as "statusReason", k.effective_from::text as "effectiveFrom",
  k.last_used_at as "lastUsedAt", k.merged_into as "mergedInto", k.confirmations, k.group_id as "groupId"`;
/** 版の一覧の列（別名 `v` と、その知識 `k`）。 */
const VERSION_COLUMNS = `v.item_id as "itemId", v.version, v.effective_from::text as "effectiveFrom", v.title, v.source,
  v.compartment, v.saved_by as "savedBy", v.saved_at as "savedAt", (v.version = k.version) as current,
  (v.version > k.version) as pending, char_length(v.body)::int as chars, v.hr_check as "hrCheck"`;

/** 実行の列（別名 `r` の表から、`Run` の形で取り出す）。 */
const RUN_COLUMNS = `r.id, r.job_id as "jobId", r.tenant_id as "tenantId", r.status, r.cursor,
  r.started_at as "startedAt", r.ended_at as "endedAt", r.tokens_used as "tokensUsed", r.cost_jpy as "costJpy",
  r.saved_minutes as "savedMinutes", r.failure_reason as "failureReason"`;

/** `LIKE` の特別な文字を、文字そのものとして扱うように逃がす。 */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * PostgreSQL が返す値を、型定義どおりの JavaScript の値に揃える。
 *
 * @remarks
 * 既定では `numeric` は文字列、`timestamptz` は `Date` で返る。
 * 型定義（`@m2office/shared`）は数値と ISO 文字列を宣言しているため、
 * ここで合わせておかないと、加算が文字列連結になるなどの不整合が起きる。
 */
function configureTypeParsers(): void {
  const NUMERIC = 1700;
  const TIMESTAMPTZ = 1184;
  const TIMESTAMP = 1114;
  pg.types.setTypeParser(NUMERIC, (v) => Number(v));
  pg.types.setTypeParser(TIMESTAMPTZ, (v) => new Date(v).toISOString());
  pg.types.setTypeParser(TIMESTAMP, (v) => new Date(v).toISOString());
}
configureTypeParsers();

/**
 * PostgreSQL による永続化。
 *
 * @remarks
 * テナント境界: すべての問い合わせに `tenant_id` の条件を含めたうえで、
 * 問い合わせごとのトランザクションで `app.tenant_id` を設定し、
 * データベースの行レベルセキュリティでも二重に絞る（仕様書 第8.5.5節）。
 */
export class PostgresRepository implements Repository {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 10, name: 'repository' });
  }

  /** 接続を閉じる。プロセス終了時に呼ぶ。 */
  async close(): Promise<void> {
    await this.pool.end();
  }

  /**
   * テナントの範囲で問い合わせる。
   *
   * @param tenantId 対象のテナント。`null` はテナント台帳（`tenants`）の参照に限る
   * @param text SQL
   * @param params パラメーター
   *
   * @remarks
   * テナント境界: 1 件ごとにトランザクションを張り、その中だけで
   * `app.tenant_id` を設定する（`set_config(..., true)`）。データベースの
   * 行レベルセキュリティがこの値で行を絞るため、SQL の条件を書き漏らしても
   * 他社の行は返らない（仕様書 第8.5.5節）。
   *
   * セッション変数（`set` のみ）にしないのは、接続プールで接続が使い回されたときに
   * 前のテナントの値が残るためである。`null` のときは何も設定しないので、
   * テナントのデータは 1 行も見えない（閉じた側に倒れる）。
   */
  private async q<T extends pg.QueryResultRow>(
    tenantId: string | null,
    text: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    if (tenantId === null) {
      const res = await this.pool.query<T>(text, params as never[]);
      return res.rows;
    }
    return this.inTenant(tenantId, async (client) => {
      const res = await client.query<T>(text, params as never[]);
      return res.rows;
    });
  }

  /** テナントを設定したトランザクションの中で処理する。 */
  private async inTenant<R>(tenantId: string, fn: (client: pg.PoolClient) => Promise<R>): Promise<R> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async findTenantBySubdomain(subdomain: string): Promise<Tenant | null> {
    // 体験用の会社（第23.3.2節）は名前からは決まらない。ゲストのログイン状態からだけ決まる
    const rows = await this.q<Tenant>(null,
      `select id, subdomain, name, workspace_domain as "workspaceDomain", status
         from tenants where subdomain = $1 and kind = 'customer'`,
      [subdomain],
    );
    return rows[0] ?? null;
  }

  async findTenantById(tenantId: string): Promise<Tenant | null> {
    const rows = await this.q<Tenant>(null,
      `select id, subdomain, name, workspace_domain as "workspaceDomain", status
         from tenants where id = $1`,
      [tenantId],
    );
    return rows[0] ?? null;
  }

  async findUserByEmail(tenantId: string, email: string): Promise<User | null> {
    const rows = await this.q<User>(tenantId, 
      `select id, tenant_id as "tenantId", email, display_name as "displayName",
              roles, status
         from users where tenant_id = $1 and email = $2`,
      [tenantId, email],
    );
    return rows[0] ?? null;
  }

  async findUserById(tenantId: string, userId: string): Promise<User | null> {
    const rows = await this.q<User>(tenantId, 
      `select id, tenant_id as "tenantId", email, display_name as "displayName",
              roles, status
         from users where tenant_id = $1 and id = $2`,
      [tenantId, userId],
    );
    return rows[0] ?? null;
  }

  async listUsers(tenantId: string): Promise<User[]> {
    return this.q<User>(tenantId, 
      `select id, tenant_id as "tenantId", email, display_name as "displayName",
              roles, status
         from users where tenant_id = $1 order by email`,
      [tenantId],
    );
  }

  async createJob(job: Job): Promise<void> {
    await this.q(job.tenantId, 
      `insert into jobs (id, tenant_id, agent_id, agent_version, requested_by,
                         origin, input, created_at, plan_step_id, agent_name, started_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [job.id, job.tenantId, job.agentId, job.agentVersion, job.requestedBy,
       job.origin, JSON.stringify(job.input), job.createdAt, job.planStepId ?? null, job.agentName ?? null, job.startedBy ?? null],
    );
  }

  async getJob(tenantId: string, jobId: string): Promise<Job | null> {
    const rows = await this.q<Job>(tenantId, 
      `select id, tenant_id as "tenantId", agent_id as "agentId",
              agent_version as "agentVersion", requested_by as "requestedBy",
              origin, input, created_at as "createdAt", plan_step_id as "planStepId", agent_name as "agentName", started_by as "startedBy"
         from jobs where tenant_id = $1 and id = $2`,
      [tenantId, jobId],
    );
    return rows[0] ?? null;
  }

  async createRun(run: Run): Promise<void> {
    await this.q(run.tenantId, 
      `insert into runs (id, job_id, tenant_id, status, cursor, started_at,
                         ended_at, tokens_used, cost_jpy, saved_minutes, failure_reason)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [run.id, run.jobId, run.tenantId, run.status, run.cursor, run.startedAt,
       run.endedAt, run.tokensUsed, run.costJpy, run.savedMinutes ?? 0, run.failureReason],
    );
  }

  async getRun(tenantId: string, runId: string): Promise<Run | null> {
    const rows = await this.q<Run>(tenantId, 
      `select id, job_id as "jobId", tenant_id as "tenantId", status, cursor,
              started_at as "startedAt", ended_at as "endedAt",
              tokens_used as "tokensUsed", cost_jpy as "costJpy",
              saved_minutes as "savedMinutes",
              failure_reason as "failureReason"
         from runs where tenant_id = $1 and id = $2`,
      [tenantId, runId],
    );
    return rows[0] ?? null;
  }

  async updateRun(run: Run): Promise<void> {
    await this.q(run.tenantId, 
      `update runs set status=$3, cursor=$4, ended_at=$5, tokens_used=$6,
                       cost_jpy=$7, failure_reason=$8, saved_minutes=$9
         where tenant_id=$1 and id=$2`,
      [run.tenantId, run.id, run.status, run.cursor, run.endedAt,
       run.tokensUsed, run.costJpy, run.failureReason, run.savedMinutes ?? 0],
    );
  }

  async listRuns(tenantId: string, limit: number): Promise<Run[]> {
    return this.q<Run>(tenantId, 
      `select id, job_id as "jobId", tenant_id as "tenantId", status, cursor,
              started_at as "startedAt", ended_at as "endedAt",
              tokens_used as "tokensUsed", cost_jpy as "costJpy",
              saved_minutes as "savedMinutes",
              failure_reason as "failureReason"
         from runs where tenant_id = $1 order by started_at desc limit $2`,
      [tenantId, limit],
    );
  }

  /** 実行の絞り込みの条件（`$1` は会社）。一覧と件数で同じものを使う。 */
  private runWhere(o: RunFilter): { sql: string; params: unknown[] } {
    const params: unknown[] = [];
    const sql: string[] = [];
    const add = (cond: string, v: unknown) => { params.push(v); sql.push(`and ${cond.replace('?', `$${params.length + 1}`)}`); };
    if (o.requestedBy !== undefined) add('j.requested_by = ?', o.requestedBy);
    if (o.agentId !== undefined) add('j.agent_id = ?', o.agentId);
    if (o.origin !== undefined) add('j.origin = ?', o.origin);
    if (o.status !== undefined) add('r.status = ?', o.status);
    if (o.since !== undefined) add('r.started_at >= ?::timestamptz', o.since);
    if (o.requestedBy !== undefined && !o.removed) sql.push('and r.owner_removed_at is null');
    return { sql: sql.join(' '), params };
  }

  async countRuns(tenantId: string, opts: RunFilter): Promise<number> {
    const w = this.runWhere(opts);
    const rows = await this.q<{ n: string }>(tenantId,
      `select count(*) as n from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id where r.tenant_id = $1 ${w.sql}`,
      [tenantId, ...w.params]);
    return Number(rows[0]?.n ?? 0);
  }

  async runFacets(tenantId: string, since: string): Promise<{ agents: { id: string; name: string | null }[]; userIds: string[]; origins: JobOrigin[] }> {
    const rows = await this.q<{ agentId: string; name: string | null; userId: string; origin: JobOrigin }>(tenantId,
      `select j.agent_id as "agentId", max(j.agent_name) as name, j.requested_by as "userId", j.origin
         from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where r.tenant_id = $1 and r.started_at >= $2 group by j.agent_id, j.requested_by, j.origin`, [tenantId, since]);
    const agents = new Map<string, string | null>();
    for (const r of rows) agents.set(r.agentId, agents.get(r.agentId) ?? r.name);
    return { agents: [...agents].map(([id, name]) => ({ id, name })), userIds: [...new Set(rows.map((r) => r.userId))], origins: [...new Set(rows.map((r) => r.origin))] };
  }

  async listRunsWithJobs(
    tenantId: string,
    opts: RunFilter & { limit: number; before?: string; offset?: number; kept?: boolean },
  ): Promise<{ run: Run; job: Job }[]> {
    const w = this.runWhere(opts);
    const n = w.params.length + 1;
    const rows = await this.q<{ run: Run; job: Job }>(tenantId, 
      `select json_build_object(
                'id', r.id, 'jobId', r.job_id, 'tenantId', r.tenant_id, 'status', r.status,
                'cursor', r.cursor, 'startedAt', r.started_at, 'endedAt', r.ended_at,
                'tokensUsed', r.tokens_used, 'costJpy', r.cost_jpy::float8,
                'savedMinutes', r.saved_minutes::float8,
                'failureReason', r.failure_reason) as run,
              json_build_object(
                'id', j.id, 'tenantId', j.tenant_id, 'agentId', j.agent_id,
                'agentVersion', j.agent_version, 'requestedBy', j.requested_by,
                'origin', j.origin, 'input', j.input, 'createdAt', j.created_at,
                'planStepId', j.plan_step_id, 'agentName', j.agent_name) as job
         from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where r.tenant_id = $1 ${w.sql} and ($${n + 1}::timestamptz is null or r.started_at < $${n + 1})
          and (not $${n + 2}::boolean or r.contents_purged_at is null)
        order by r.started_at desc, r.id desc limit $${n + 3} offset $${n + 4}`,
      [tenantId, ...w.params, opts.before ?? null, opts.kept === true, opts.limit, Math.max(0, Math.floor(opts.offset ?? 0))],
    );
    // json_build_object は時刻を ISO 形式の文字列で返すが、タイムゾーン表記を揃える
    return rows.map(({ run, job }) => ({
      run: { ...run, startedAt: iso(run.startedAt)!, endedAt: iso(run.endedAt) },
      job: { ...job, createdAt: iso(job.createdAt)! },
    }));
  }

  async usageByAgent(
    tenantId: string,
  ): Promise<{ agentId: string; runs: number; tokens: number; costJpy: number }[]> {
    return this.q(tenantId, 
      `select j.agent_id as "agentId", count(*)::int as runs,
              coalesce(sum(r.tokens_used), 0)::int as tokens,
              coalesce(sum(r.cost_jpy), 0)::float8 as "costJpy"
         from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where r.tenant_id = $1
        group by j.agent_id order by runs desc`,
      [tenantId],
    );
  }

  /**
   * 実行待ちのジョブを 1 件だけ確保する。
   *
   * @remarks
   * `for update skip locked` により、ワーカーを複数動かしても
   * 同じ実行を二重に処理しない（仕様書 第17章 二重実行防止）。
   */
  async claimNextRun(perTenant: number, freshMs: number): Promise<Run | null> {
    // テナントを横断して待ち行列を見るのはこの関数だけであり、
    // データベース側の関数（security definer）に閉じ込めている
    const rows = await this.q<Run>(
      null,
      `select id, job_id as "jobId", tenant_id as "tenantId", status, cursor,
              started_at as "startedAt", ended_at as "endedAt",
              tokens_used as "tokensUsed", cost_jpy as "costJpy",
              saved_minutes as "savedMinutes",
              failure_reason as "failureReason"
         from m2o_claim_next_run($1::int, make_interval(secs => $2::float8))`,
      [perTenant, freshMs / 1000],
    );
    return rows[0] ?? null;
  }

  async touchRun(tenantId: string, runId: string): Promise<void> {
    await this.q(tenantId, `update runs set heartbeat_at = now() where id = $1 and status = 'running'`, [runId]);
  }

  /**
   * 止まった実行を戻す。
   *
   * @remarks テナントを横断して探すので、データベース側の関数（security definer）に閉じ込めている（{@link claimNextRun} と同じ）
   */
  async recoverStaleRuns(before: Date, max: number): Promise<{ id: string; tenantId: string; resumed: boolean }[]> {
    return this.q<{ id: string; tenantId: string; resumed: boolean }>(
      null,
      `select id, tenant_id as "tenantId", resumed from m2o_recover_stale_runs($1, $2)`,
      [before.toISOString(), max],
    );
  }

  async appendRunStep(tenantId: string, step: RunStep): Promise<void> {
    await this.q(tenantId, 
      `insert into run_steps (id, run_id, seq, step_id, kind, status, input,
                              output, started_at, ended_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [step.id, step.runId, step.seq, step.stepId, step.kind, step.status,
       JSON.stringify(step.input ?? null), JSON.stringify(step.output ?? null),
       step.startedAt, step.endedAt],
    );
  }

  async updateRunStep(tenantId: string, step: RunStep): Promise<void> {
    await this.q(tenantId, 
      `update run_steps set status=$2, output=$3, ended_at=$4 where id=$1`,
      [step.id, step.status, JSON.stringify(step.output ?? null), step.endedAt],
    );
  }

  async listRunSteps(tenantId: string, runId: string): Promise<RunStep[]> {
    return this.q<RunStep>(tenantId, 
      `select s.id, s.run_id as "runId", s.seq, s.step_id as "stepId", s.kind,
              s.status, s.input, s.output, s.started_at as "startedAt",
              s.ended_at as "endedAt"
         from run_steps s join runs r on r.id = s.run_id
        where r.tenant_id = $1 and s.run_id = $2 order by s.seq, s.started_at, s.id`,
      [tenantId, runId],
    );
  }

  async getRunStepById(tenantId: string, runStepId: string): Promise<RunStep | null> {
    const rows = await this.q<RunStep>(tenantId, 
      `select s.id, s.run_id as "runId", s.seq, s.step_id as "stepId", s.kind,
              s.status, s.input, s.output, s.started_at as "startedAt",
              s.ended_at as "endedAt"
         from run_steps s join runs r on r.id = s.run_id
        where r.tenant_id = $1 and s.id = $2`,
      [tenantId, runStepId],
    );
    return rows[0] ?? null;
  }

  async createApproval(a: Approval): Promise<void> {
    await this.q(a.tenantId, 
      `insert into approvals (id, run_step_id, tenant_id, approver_role, approver_user_id,
                              present, decision, decided_by, comment, decided_at, created_at, compartment)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [a.id, a.runStepId, a.tenantId, a.approverRole, a.approverUserId, a.present, a.decision,
       a.decidedBy, a.comment, a.decidedAt, a.createdAt, a.compartment ?? ''],
    );
  }

  async getApproval(tenantId: string, id: string): Promise<Approval | null> {
    const rows = await this.q<Approval>(tenantId, 
      `select id, run_step_id as "runStepId", tenant_id as "tenantId",
              approver_role as "approverRole",
              approver_user_id as "approverUserId", present, decision,
              decided_by as "decidedBy", comment, decided_at as "decidedAt",
              created_at as "createdAt", compartment
         from approvals where tenant_id = $1 and id = $2`,
      [tenantId, id],
    );
    return rows[0] ?? null;
  }

  async listPendingApprovals(tenantId: string): Promise<Approval[]> {
    return this.q<Approval>(tenantId, 
      `select id, run_step_id as "runStepId", tenant_id as "tenantId",
              approver_role as "approverRole",
              approver_user_id as "approverUserId", present, decision,
              decided_by as "decidedBy", comment, decided_at as "decidedAt",
              created_at as "createdAt", compartment
         from approvals
        where tenant_id = $1 and decision is null order by created_at`,
      [tenantId],
    );
  }

  async countDecidedApprovals(tenantId: string, userId: string): Promise<number> {
    const rows = await this.q<{ n: number }>(tenantId,
      `select count(*)::int as n from approvals a
        where a.tenant_id = $1 and a.decided_by = $2 and a.decision in ('approved', 'rejected')`,
      [tenantId, userId]);
    return rows[0]?.n ?? 0;
  }

  async listDecidedApprovals(tenantId: string, userId: string, limit: number, offset = 0): Promise<DecidedApproval[]> {
    return this.q<DecidedApproval>(tenantId,
      `select a.id, a.run_step_id as "runStepId", a.tenant_id as "tenantId",
              a.approver_role as "approverRole", a.approver_user_id as "approverUserId", a.present,
              a.decision, a.decided_by as "decidedBy", a.comment, a.decided_at as "decidedAt",
              a.created_at as "createdAt", a.compartment,
              s.run_id as "runId", j.agent_id as "agentId", j.agent_version as "agentVersion", j.requested_by as "requestedBy",
              j.agent_name as "agentName"
         from approvals a
         join run_steps s on s.id = a.run_step_id
         join runs r on r.id = s.run_id and r.tenant_id = a.tenant_id
         join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where a.tenant_id = $1 and a.decided_by = $2 and a.decision in ('approved', 'rejected')
        order by a.decided_at desc, a.id desc
        limit $3 offset $4`,
      [tenantId, userId, limit, Math.max(0, Math.floor(offset))]);
  }

  async listRunApprovals(tenantId: string, runId: string): Promise<Approval[]> {
    return this.q<Approval>(tenantId,
      `select a.id, a.run_step_id as "runStepId", a.tenant_id as "tenantId",
              a.approver_role as "approverRole", a.approver_user_id as "approverUserId", a.present,
              a.decision, a.decided_by as "decidedBy", a.comment, a.decided_at as "decidedAt",
              a.created_at as "createdAt", a.compartment
         from approvals a join run_steps s on s.id = a.run_step_id
        where a.tenant_id = $1 and s.run_id = $2`,
      [tenantId, runId]);
  }

  async listApprovalsForFileInput(tenantId: string, fileId: string, ownerUserId: string): Promise<Approval[]> {
    // 依頼の入力（JSON）の値にファイルの ID がそのまま入っているものを探す。**ファイルを上げた本人が依頼したものだけ**
    // （入力は依頼する人が書けるため、他人のファイルの ID を書いた依頼で、そのファイルを開けないようにする。2026-10-12 の点検）
    return this.q<Approval>(tenantId,
      `select a.id, a.run_step_id as "runStepId", a.tenant_id as "tenantId",
              a.approver_role as "approverRole", a.approver_user_id as "approverUserId", a.present,
              a.decision, a.decided_by as "decidedBy", a.comment, a.decided_at as "decidedAt",
              a.created_at as "createdAt", a.compartment
         from approvals a
         join run_steps s on s.id = a.run_step_id
         join runs r on r.id = s.run_id and r.tenant_id = a.tenant_id
         join jobs j on j.id = r.job_id and j.tenant_id = a.tenant_id
        where a.tenant_id = $1
          and j.requested_by = $3
          and exists (select 1 from jsonb_each_text(j.input) e where e.value = $2)`,
      [tenantId, fileId, ownerUserId]);
  }

  async listApprovalsWithoutCompartment(tenantId: string, after: string, limit: number): Promise<{ id: string; agentId: string; agentVersion: number }[]> {
    return this.q<{ id: string; agentId: string; agentVersion: number }>(tenantId,
      `select a.id, j.agent_id as "agentId", j.agent_version as "agentVersion"
         from approvals a
         join run_steps s on s.id = a.run_step_id
         join runs r on r.id = s.run_id and r.tenant_id = a.tenant_id
         join jobs j on j.id = r.job_id and j.tenant_id = a.tenant_id
        where a.tenant_id = $1 and a.compartment is null and a.id > $2
        order by a.id limit $3`,
      [tenantId, after, limit]);
  }

  async setApprovalCompartment(tenantId: string, id: string, compartment: string): Promise<void> {
    await this.q(tenantId, `update approvals set compartment = $3 where tenant_id = $1 and id = $2 and compartment is null`, [tenantId, id, compartment]);
  }

  async listStaleApprovals(tenantId: string, createdBefore: string): Promise<Approval[]> {
    return this.q<Approval>(tenantId,
      `select id, run_step_id as "runStepId", tenant_id as "tenantId",
              approver_role as "approverRole", approver_user_id as "approverUserId", present, decision,
              decided_by as "decidedBy", comment, decided_at as "decidedAt", created_at as "createdAt", compartment
         from approvals
        where tenant_id = $1 and decision is null and created_at < $2 order by created_at`,
      [tenantId, createdBefore]);
  }

  async listTenantIds(opts: { closed?: boolean } = {}): Promise<string[]> {
    const rows = await this.q<{ id: string }>(null, `select id from tenants ${opts.closed ? '' : "where status <> 'cancelled'"} order by id`);
    return rows.map((r) => r.id);
  }

  async listRunsForRetention(tenantId: string, endedBefore: string, limit: number): Promise<Run[]> {
    return this.q<Run>(tenantId,
      `select ${RUN_COLUMNS} from runs r
        where r.tenant_id = $1 and r.status in ('completed', 'failed', 'cancelled', 'expired')
          and r.ended_at is not null and r.ended_at < $2 and r.google_data_checked_at is null
        order by r.ended_at limit $3`,
      [tenantId, endedBefore, limit]);
  }

  async listUserRunsForPurge(tenantId: string, userId: string): Promise<Run[]> {
    return this.q<Run>(tenantId,
      `select ${RUN_COLUMNS} from runs r
         join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where r.tenant_id = $1 and j.requested_by = $2
          and r.status in ('completed', 'failed', 'cancelled', 'expired')
          and r.google_data_redacted_at is null`,
      [tenantId, userId]);
  }

  async markRunRetention(
    tenantId: string, runId: string, steps: RunStep[] | null, redactedPresent: string, at: string,
  ): Promise<void> {
    await this.inTenant(tenantId, async (client) => {
      if (steps) {
        for (const s of steps) {
          await client.query(
            `update run_steps set input = $3, output = $4
              where id = $2 and run_id in (select id from runs where tenant_id = $1)`,
            [tenantId, s.id, s.input === null ? null : JSON.stringify(s.input), s.output === null ? null : JSON.stringify(s.output)]);
        }
        await client.query(
          `update approvals set present = $3
            where tenant_id = $1 and run_step_id in (select id from run_steps where run_id = $2)`,
          [tenantId, runId, redactedPresent]);
        // その実行の通知の本文も消す（ブリーフの通知は、予定やメールから作った文を本文に持つ。仕様書 第14.3.2節）
        await client.query(
          `update notifications set body = $3 where tenant_id = $1 and run_id = $2`,
          [tenantId, runId, redactedPresent]);
      }
      await client.query(
        `update runs set google_data_checked_at = $3,
                         google_data_redacted_at = case when $4 then $3::timestamptz else google_data_redacted_at end
          where tenant_id = $1 and id = $2`,
        [tenantId, runId, at, steps !== null]);
    });
  }

  async updateApproval(a: Approval): Promise<boolean> {
    // 判断を書くときは、まだ判断していない行だけを書き換える（承認と却下を同時に押したとき、後の判断で上書きしない）
    const rows = await this.q<{ id: string }>(a.tenantId,
      `update approvals set decision=$3, decided_by=$4, comment=$5, decided_at=$6
         where tenant_id=$1 and id=$2 and ($3::text is null or decision is null) returning id`,
      [a.tenantId, a.id, a.decision, a.decidedBy, a.comment, a.decidedAt],
    );
    return rows.length > 0;
  }

  async createArtifact(a: Artifact): Promise<void> {
    await this.q(a.tenantId, 
      `insert into artifacts (id, run_id, tenant_id, kind, title, body, file_id, slide_deck_id, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [a.id, a.runId, a.tenantId, a.kind, a.title, a.body, a.fileId ?? null, a.slideDeckId ?? null, a.createdAt],
    );
  }

  async listArtifacts(tenantId: string, runId: string): Promise<Artifact[]> {
    return this.q<Artifact>(tenantId, 
      `select id, run_id as "runId", tenant_id as "tenantId", kind, title, body,
              file_id as "fileId", slide_deck_id as "slideDeckId", created_at as "createdAt"
         from artifacts where tenant_id = $1 and run_id = $2 order by created_at`,
      [tenantId, runId],
    );
  }

  /**
   * 組織知識を検索する（仕様書 第11.7.3節）。
   *
   * @remarks
   * 権限区画: 区画外の利用者には区画内の節を返さない。
   * 「権限がない」ではなく、候補にも出さない（仕様書 第16.3.5節）。
   *
   * データベースでは、質問の言葉の 2 文字の組を 1 つでも含む節を候補として絞るだけにし、
   * 並べ方は `rankSections` で決める。pg_bigm の索引を足しても結果は変わらない（ADR-0008）。
   */
  async searchKnowledge(
    tenantId: string,
    query: string,
    compartmentOrList: string | readonly string[] | null,
    extraSynonyms: readonly (readonly string[])[] = [],
    opts: KnowledgeSearchOptions = {},
  ): Promise<KnowledgeSearchResult> {
    // 入っている区画がいくつあっても、そのすべてと区画の無い知識から探す（2 つ目以降の区画が探されていなかった。2026-10-12 の点検）
    const compartment: string[] = compartmentOrList === null ? [] : typeof compartmentOrList === 'string' ? [compartmentOrList] : [...compartmentOrList];
    const terms = extractTerms(query);
    if (terms.length === 0) return { hits: [], rewrites: [] };
    // 施行日を迎えた規程の版に切り替えてから探す（夜中の処理を待たない。第11.11.2節）
    await this.applyDueVersions(tenantId);
    await this.resplitStaleKnowledge(tenantId);
    // 言い換え（標準・以前に登録した組・秘書が考えたもの）を足す（第11.7.7節・第11.7.7.0節）
    const { knowledge } = await this.getTenantSettings(tenantId);
    const concepts = expandTerms(terms, [
      ...(knowledge.standardSynonyms ? STANDARD_SYNONYMS : []), ...knowledge.synonyms, ...extraSynonyms,
    ]);
    const patterns = [...new Set(concepts.flatMap((c) => c.alternatives.flatMap(bigrams)))].map((g) => `%${escapeLike(g)}%`);
    const rows = await this.q<{
      id: string; ordinal: number; title: string; heading: string; path: string[]; body: string; source: string;
      compartment: string | null; updatedAt: string; category: 'rule' | 'minutes' | 'learned'; confirmations: number;
    }>(tenantId,
      `select s.item_id as id, s.ordinal, k.title, s.heading, s.path, s.body, k.source, s.compartment,
              k.updated_at as "updatedAt", k.category, k.confirmations
         from knowledge_sections s
         join knowledge_items k on k.id = s.item_id and k.tenant_id = s.tenant_id
        where s.tenant_id = $1
          and k.status = 'active'
          and ($5::text[] is null or k.category = any($5::text[]))
          and (s.compartment is null or s.compartment = any($3::text[]))
          and (k.group_id is null or k.group_id = any($6::text[]))
          and s.search_text like any($2)
        order by (select count(*) from unnest($2::text[]) p where s.search_text like p) desc,
                 k.updated_at desc
        limit $4`,
      [tenantId, patterns, compartment, SEARCH_CANDIDATES, opts.categories ?? null, opts.groups ?? []],
    );
    const ordered = orderSections(concepts, rows);
    // 意味での検索（第11.7.6節）。埋め込んだ節があり、質問を埋め込めたときだけ、言葉の検索と順位の融合で合わせる
    const meaning = opts.embed ? await this.searchByMeaning(tenantId, query, compartment, opts) : null;
    const ranked = meaning
      ? limitSections(fuseRankings(ordered.slice(0, FUSION_DEPTH), meaning, (x) => `${x.id}#${x.ordinal}`))
      : limitSections(ordered).map((r) => ({ ...r, matchedBy: undefined }));
    const hits: KnowledgeSearchResult['hits'] = ranked.map((r) => ({
      id: r.id, title: r.title, heading: r.heading, path: r.path, citation: citationOf(r.title, r),
      body: r.body, source: r.source, compartment: r.compartment, score: Math.round(r.score * 100) / 100, category: r.category,
      ...(r.matchedBy ? { matchedBy: r.matchedBy } : {}),
    }));
    // 改定前の規程を尋ねられたら、古い版からも探し、版と施行日を添える（第11.11.2節）
    if (asksOldVersion(query) && (!opts.categories || opts.categories.includes('rule'))) {
      hits.push(...await this.searchOldVersions(tenantId, concepts, patterns, compartment));
    }
    if (opts.touch !== false && hits.length > 0) {
      await this.touchKnowledge(tenantId, [...new Set(hits.filter((h) => !h.oldVersion).map((h) => h.id))], new Date().toISOString()).catch(() => undefined);
    }
    return { hits, rewrites: rewritesOf(concepts, ranked.filter((r) => r.matchedBy !== 'meaning')) };
  }

  /** データベースに埋め込みの列があるか（pgvector があるときだけ作る。移行 109）。一度だけ確かめる。取引の中では、借りている接続を渡す（もう 1 つ借りない）。 */
  private vectorReady: Promise<boolean> | null = null;
  private hasVectors(db: pg.Pool | pg.PoolClient = this.pool): Promise<boolean> {
    this.vectorReady ??= db.query<{ ok: boolean }>(
      `select exists (select 1 from information_schema.columns where table_name = 'knowledge_sections' and column_name = 'embedding') as ok`,
    ).then((r) => !!r.rows[0]?.ok).catch(() => { this.vectorReady = null; return false; });
    return this.vectorReady;
  }

  /**
   * 意味での検索（第11.7.6.2節）。会社と区画で絞ってから、その会社の節をすべて比べる（近似の索引は使わない）。
   *
   * @returns 類似度がしきい値以上の上位 20 節（類似度の高い順）。使えないとき（列が無い・埋め込んだ節が無い・質問を埋め込めない）は `null`
   */
  private async searchByMeaning(
    tenantId: string, query: string, compartment: string[], opts: KnowledgeSearchOptions,
  ) {
    if (!opts.embed || !(await this.hasVectors())) return null;
    const any = await this.q<{ n: number }>(tenantId,
      `select count(*)::int as n from knowledge_sections where tenant_id = $1 and embedding is not null`, [tenantId]);
    if (!any[0]?.n) return null;
    const q = await opts.embed(query).catch(() => null);
    if (!q) return null;
    const rows = await this.q<{
      id: string; ordinal: number; title: string; heading: string; path: string[]; body: string; source: string;
      compartment: string | null; updatedAt: string; category: 'rule' | 'minutes' | 'learned'; confirmations: number; similarity: number;
    }>(tenantId,
      `select s.item_id as id, s.ordinal, k.title, s.heading, s.path, s.body, k.source, s.compartment,
              k.updated_at as "updatedAt", k.category, k.confirmations, 1 - (s.embedding <=> $2::vector) as similarity
         from knowledge_sections s
         join knowledge_items k on k.id = s.item_id and k.tenant_id = s.tenant_id
        where s.tenant_id = $1
          and k.status = 'active'
          and ($5::text[] is null or k.category = any($5::text[]))
          and (s.compartment is null or s.compartment = any($3::text[]))
          and (k.group_id is null or k.group_id = any($7::text[]))
          and s.embedding is not null and s.embedding_model = $4
        order by s.embedding <=> $2::vector
        limit $6`,
      [tenantId, `[${q.vector.join(',')}]`, compartment, q.model, opts.categories ?? null, FUSION_DEPTH, opts.groups ?? []]);
    return rows.filter((r) => r.similarity >= SEMANTIC_THRESHOLD).map((r) => ({ ...r, score: Math.round(r.similarity * 100) / 100 }));
  }

  async knowledgeEmbedPending(tenantId: string, limit: number): Promise<KnowledgeEmbedItem[]> {
    if (!(await this.hasVectors())) return [];
    const rows = await this.q<{ itemId: string; ordinal: number; title: string; path: string[]; heading: string; body: string }>(tenantId,
      `select s.item_id as "itemId", s.ordinal, k.title, s.path, s.heading, s.body
         from knowledge_sections s join knowledge_items k on k.id = s.item_id and k.tenant_id = s.tenant_id
        where s.tenant_id = $1 and k.status = 'active' and s.embedded_at is null and s.embed_attempts < 5
          and (s.embed_after is null or s.embed_after <= now())
        order by k.updated_at desc, s.ordinal limit $2`,
      [tenantId, limit]);
    return rows.map((r) => ({ itemId: r.itemId, ordinal: r.ordinal, title: citationOf(r.title, r), body: r.body }));
  }

  async saveKnowledgeEmbeddings(tenantId: string, rows: { itemId: string; ordinal: number; vector: number[] }[], model: string): Promise<void> {
    if (rows.length === 0 || !(await this.hasVectors())) return;
    await this.q(tenantId,
      `update knowledge_sections s set embedding = t.v::vector, embedding_model = $2, embedded_at = now(), embed_after = null
         from jsonb_to_recordset($3::jsonb) as t(item_id text, ordinal int, v text)
        where s.tenant_id = $1 and s.item_id = t.item_id and s.ordinal = t.ordinal`,
      [tenantId, model, JSON.stringify(rows.map((r) => ({ item_id: r.itemId, ordinal: r.ordinal, v: `[${r.vector.join(',')}]` })))]);
  }

  async failKnowledgeEmbeddings(tenantId: string, keys: { itemId: string; ordinal: number }[], retryAt: string): Promise<void> {
    if (keys.length === 0) return;
    await this.q(tenantId,
      `update knowledge_sections s set embed_attempts = s.embed_attempts + 1, embed_after = $2
         from jsonb_to_recordset($3::jsonb) as t(item_id text, ordinal int)
        where s.tenant_id = $1 and s.item_id = t.item_id and s.ordinal = t.ordinal`,
      [tenantId, retryAt, JSON.stringify(keys.map((k) => ({ item_id: k.itemId, ordinal: k.ordinal })))]);
  }

  async resetKnowledgeEmbeddings(tenantId: string, model: string, limit: number): Promise<number> {
    if (!(await this.hasVectors())) return 0;
    const rows = await this.q<{ n: number }>(tenantId,
      `with x as (
         update knowledge_sections set embedding = null, embedding_model = null, embedded_at = null, embed_attempts = 0, embed_after = null
          where tenant_id = $1 and (item_id, ordinal) in (
            select item_id, ordinal from knowledge_sections
             where tenant_id = $1 and embedded_at is not null and embedding_model is distinct from $2 limit $3)
         returning 1)
       select count(*)::int as n from x`,
      [tenantId, model, limit]);
    return rows[0]?.n ?? 0;
  }

  async knowledgeEmbedStatus(tenantId: string): Promise<KnowledgeEmbedStatus> {
    const available = await this.hasVectors();
    const rows = await this.q<{ total: number; ready: number }>(tenantId,
      `select count(*)::int as total, count(s.embedded_at)::int as ready
         from knowledge_sections s join knowledge_items k on k.id = s.item_id and k.tenant_id = s.tenant_id
        where s.tenant_id = $1 and k.status = 'active'`, [tenantId]);
    return { available, total: rows[0]?.total ?? 0, ready: available ? rows[0]?.ready ?? 0 : 0 };
  }

  /** 社内規程の古い版の節から探す（改定前を尋ねられたとき）。古い版は節に分けて持たないため、ここで分ける。 */
  private async searchOldVersions(
    tenantId: string, concepts: ReturnType<typeof expandTerms>, patterns: string[], compartment: string[],
  ): Promise<KnowledgeSearchResult['hits']> {
    const versions = await this.q<{
      id: string; version: number; effectiveFrom: string; title: string; body: string; source: string; compartment: string | null; savedAt: string;
    }>(tenantId,
      `select v.item_id as id, v.version, v.effective_from::text as "effectiveFrom", v.title, v.body, v.source, v.compartment,
              v.saved_at as "savedAt"
         from knowledge_item_versions v
         join knowledge_items k on k.id = v.item_id and k.tenant_id = v.tenant_id
        where v.tenant_id = $1 and k.status = 'active' and k.category = 'rule' and v.version < k.version
          and (v.compartment is null or v.compartment = any($2::text[]))
          and v.body like any($3)
        order by v.saved_at desc limit $4`,
      [tenantId, compartment, patterns, OLD_VERSION_SCAN]);
    const candidates = versions.flatMap((v) => splitKnowledge(v.body).map((x) => ({
      id: v.id, title: v.title, heading: x.heading, path: x.path, body: x.body, source: v.source, compartment: v.compartment,
      updatedAt: v.savedAt, category: 'rule' as const, oldVersion: { version: v.version, effectiveFrom: v.effectiveFrom },
    })));
    return rankSections(concepts, candidates).slice(0, 3).map((r) => ({
      id: r.id, title: r.title, heading: r.heading, path: r.path,
      citation: `${citationOf(r.title, r)}（第 ${r.oldVersion.version} 版・${r.oldVersion.effectiveFrom} 施行）`,
      body: r.body, source: r.source, compartment: r.compartment, score: Math.round(r.score * 100) / 100, category: 'rule' as const,
      oldVersion: r.oldVersion,
    }));
  }

  /**
   * 施行日を迎えた社内規程の版を、施行している版に写して節に分け直す（第11.11.2節）。
   * 検索と一覧の前に呼ぶ。同じ規程に施行日を迎えた版がいくつもあれば、いちばん新しい版にする。
   */
  private async applyDueVersions(tenantId: string): Promise<void> {
    const due = await this.q<{ id: string; version: number; effectiveFrom: string; title: string; body: string; source: string; compartment: string | null }>(tenantId,
      `select distinct on (v.item_id) v.item_id as id, v.version, v.effective_from::text as "effectiveFrom", v.title, v.body, v.source, v.compartment
         from knowledge_item_versions v
         join knowledge_items k on k.id = v.item_id and k.tenant_id = v.tenant_id
        where v.tenant_id = $1 and k.status = 'active' and v.version > k.version and v.effective_from <= $2::date
        order by v.item_id, v.version desc`,
      [tenantId, jstToday()]);
    for (const v of due) {
      await this.inTenant(tenantId, async (client) => {
        await client.query(
          `update knowledge_items set title = $3, body = $4, source = $5, compartment = $6, version = $7,
                  effective_from = $8::date, updated_at = now()
            where tenant_id = $1 and id = $2 and version < $7`,
          [tenantId, v.id, v.title, v.body, v.source, v.compartment, v.version, v.effectiveFrom]);
        await this.writeSections(client, tenantId, v);
      });
    }
  }

  /**
   * 古い分け方で分けた（または、まだ分けていない）知識を分け直す（第11.7.5節）。
   *
   * @remarks 何人かが同時に探すと、同じ知識を同時に分け直すことがある。行に鍵をかけて順に行い、待つ間にほかで済んだものは飛ばす
   */
  private async resplitStaleKnowledge(tenantId: string): Promise<void> {
    const stale = await this.q<{ id: string }>(tenantId,
      `select id from knowledge_items where tenant_id = $1 and split_version < $2 order by id`, [tenantId, SPLIT_VERSION]);
    for (const { id } of stale) {
      await this.inTenant(tenantId, async (client) => {
        const { rows: [k] } = await client.query<{ id: string; title: string; body: string; compartment: string | null }>(
          `select id, title, body, compartment from knowledge_items
            where tenant_id = $1 and id = $2 and split_version < $3 for update`, [tenantId, id, SPLIT_VERSION]);
        if (k) await this.writeSections(client, tenantId, k);
      });
    }
  }

  /** 1 件の知識の節を作り直す。呼び出し側のトランザクションの中で使う。 */
  private async writeSections(
    client: pg.PoolClient, tenantId: string,
    k: { id: string; title: string; body: string; compartment: string | null },
  ): Promise<void> {
    const sections = splitKnowledge(k.body);
    // 本文（題名と見出しの経路を含む）が変わらない節は、前の埋め込みを使い回す（第11.7.6.1節「作り直しを減らす」）
    const vectors = await this.hasVectors(client);
    const kept = vectors ? (await client.query<{ h: string; e: string; m: string; at: string }>(
      `select body_hash as h, embedding::text as e, embedding_model as m, embedded_at as at from knowledge_sections
        where tenant_id = $1 and item_id = $2 and embedding is not null and body_hash is not null`, [tenantId, k.id])).rows : [];
    await client.query(`delete from knowledge_sections where tenant_id = $1 and item_id = $2`, [tenantId, k.id]);
    if (sections.length > 0) {
      await client.query(
        `insert into knowledge_sections (tenant_id, item_id, ordinal, heading, path, body, search_text, compartment, body_hash)
         select $1, $2, t.ordinal, t.heading, array(select jsonb_array_elements_text(t.path)),
                t.body, t.search_text, $3, t.body_hash
           from jsonb_to_recordset($4::jsonb)
             as t(ordinal int, heading text, path jsonb, body text, search_text text, body_hash text)`,
        [tenantId, k.id, k.compartment, JSON.stringify(sections.map((x) => ({
          ...x, search_text: normalizeForSearch([...x.path, x.heading, x.body].join('\n')),
          body_hash: createHash('sha256').update(`${citationOf(k.title, x)}\n${x.body}`).digest('hex'),
        })))],
      );
      if (kept.length > 0) {
        await client.query(
          `update knowledge_sections s set embedding = t.e::vector, embedding_model = t.m, embedded_at = t.at
             from jsonb_to_recordset($3::jsonb) as t(h text, e text, m text, at timestamptz)
            where s.tenant_id = $1 and s.item_id = $2 and s.body_hash = t.h`,
          [tenantId, k.id, JSON.stringify(kept)]);
      }
    }
    await client.query(`update knowledge_items set split_version = $3 where tenant_id = $1 and id = $2`,
      [tenantId, k.id, SPLIT_VERSION]);
  }

  async appendAudit(e: AuditEvent): Promise<void> {
    await this.q(e.tenantId, 
      `insert into audit_events (id, tenant_id, actor_type, actor_id, action,
                                 target_type, target_id, detail, occurred_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [e.id, e.tenantId, e.actorType, e.actorId, e.action, e.targetType,
       e.targetId, JSON.stringify(e.detail), e.occurredAt],
    );
  }

  async searchAudit(tenantId: string, q: AuditQuery): Promise<AuditEvent[]> {
    return this.q<AuditEvent>(tenantId,
      `select a.id, a.tenant_id as "tenantId", a.actor_type as "actorType",
              a.actor_id as "actorId", a.action, a.target_type as "targetType",
              a.target_id as "targetId", a.detail, a.occurred_at as "occurredAt"
         from audit_events a
        where a.tenant_id = $1
          and ($2::timestamptz is null or a.occurred_at >= $2)
          and ($3::timestamptz is null or a.occurred_at < $3)
          and ($4::text is null or a.actor_id = $4 or (a.detail->>'runId') in (
                select r.id from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
                 where r.tenant_id = $1 and j.requested_by = $4))
          and ($5::text[] is null or a.action like any($5))
        order by a.occurred_at desc, a.id desc
        limit $6 offset $7`,
      [tenantId, q.from ?? null, q.to ?? null, q.userId ?? null,
        q.actions && q.actions.length > 0 ? q.actions.map((x) => `${x.replace(/[\\%_]/g, '\\$&')}%`) : null,
        q.limit, q.offset ?? 0]);
  }

  async listAudit(tenantId: string, limit: number): Promise<AuditEvent[]> {
    return this.q<AuditEvent>(tenantId, 
      `select id, tenant_id as "tenantId", actor_type as "actorType",
              actor_id as "actorId", action, target_type as "targetType",
              target_id as "targetId", detail, occurred_at as "occurredAt"
         from audit_events where tenant_id = $1
        order by occurred_at desc limit $2`,
      [tenantId, limit],
    );
  }

  async createNotification(n: Notification): Promise<void> {
    await this.q(n.tenantId, 
      `insert into notifications (id, tenant_id, user_id, kind, title, body, run_id,
                                  read_at, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [n.id, n.tenantId, n.userId, n.kind, n.title, n.body, n.runId, n.readAt, n.createdAt],
    );
  }

  async listNotifications(tenantId: string, userId: string, limit: number, offset = 0): Promise<Notification[]> {
    return this.q<Notification>(tenantId, 
      `select id, tenant_id as "tenantId", user_id as "userId", kind, title, body,
              run_id as "runId", read_at as "readAt", created_at as "createdAt",
              delivered_at as "deliveredAt"
         from notifications where tenant_id = $1 and user_id = $2
        order by created_at desc, id desc limit $3 offset $4`,
      [tenantId, userId, limit, Math.max(0, Math.floor(offset))],
    );
  }

  async countNotifications(tenantId: string, userId: string): Promise<{ total: number; unread: number }> {
    const rows = await this.q<{ total: string; unread: string }>(tenantId,
      `select count(*) as total, count(*) filter (where read_at is null) as unread
         from notifications where tenant_id = $1 and user_id = $2`,
      [tenantId, userId],
    );
    return { total: Number(rows[0]?.total ?? 0), unread: Number(rows[0]?.unread ?? 0) };
  }

  async saveBrief(tenantId: string, userId: string, b: Brief): Promise<void> {
    await this.q(tenantId,
      `insert into briefs (run_id, tenant_id, user_id, agent_id, title, body, created_at) values ($2, $1, $3, $4, $5, $6, $7)
       on conflict (run_id) do update set title = excluded.title, body = excluded.body`,
      [tenantId, b.runId, userId, b.agentId, b.title, b.body ?? '', b.createdAt]);
  }

  async listBriefs(tenantId: string, userId: string, agentId: string, opts: { before?: string; limit: number }): Promise<Brief[]> {
    return this.q<Brief>(tenantId,
      `select run_id as "runId", agent_id as "agentId", title, created_at as "createdAt"
         from briefs where tenant_id = $1 and user_id = $2 and agent_id = $3 and ($4::timestamptz is null or created_at < $4)
        order by created_at desc limit $5`,
      [tenantId, userId, agentId, opts.before ?? null, opts.limit]);
  }

  async getBrief(tenantId: string, userId: string, runId: string): Promise<Brief | null> {
    const rows = await this.q<Brief>(tenantId,
      `select run_id as "runId", agent_id as "agentId", title, body, created_at as "createdAt"
         from briefs where tenant_id = $1 and user_id = $2 and run_id = $3`,
      [tenantId, userId, runId]);
    return rows[0] ?? null;
  }

  async deleteBrief(tenantId: string, userId: string, runId: string): Promise<boolean> {
    const rows = await this.q<{ run_id: string }>(tenantId,
      `delete from briefs where tenant_id = $1 and user_id = $2 and run_id = $3 returning run_id`, [tenantId, userId, runId]);
    return rows.length > 0;
  }

  async deleteUserBriefs(tenantId: string, userId: string): Promise<number> {
    const rows = await this.q<{ run_id: string }>(tenantId,
      `delete from briefs where tenant_id = $1 and user_id = $2 returning run_id`, [tenantId, userId]);
    return rows.length;
  }

  async listUndeliveredNotifications(tenantId: string, limit: number): Promise<Notification[]> {
    return this.q<Notification>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", kind, title, body,
              run_id as "runId", read_at as "readAt", created_at as "createdAt",
              delivered_at as "deliveredAt", delivery_note as "deliveryNote"
         from notifications where tenant_id = $1 and delivered_at is null
        order by created_at limit $2`,
      [tenantId, limit],
    );
  }

  async markNotificationDelivered(
    tenantId: string, id: string, deliveredAt: string | null, note: string,
  ): Promise<void> {
    await this.q(tenantId,
      `update notifications set delivered_at = $3, delivery_note = $4
        where tenant_id = $1 and id = $2`,
      [tenantId, id, deliveredAt, note],
    );
  }

  async deleteNotifications(tenantId: string, userId: string, ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from notifications where tenant_id = $1 and user_id = $2 and id = any($3::text[]) returning id`,
      [tenantId, userId, ids],
    );
    return rows.length;
  }

  async markNotificationRead(tenantId: string, userId: string, id: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId, 
      `update notifications set read_at = coalesce(read_at, now())
        where tenant_id = $1 and user_id = $2 and id = $3 returning id`,
      [tenantId, userId, id],
    );
    return rows.length > 0;
  }

  async createSchedule(s: Schedule): Promise<void> {
    await this.q(s.tenantId, 
      `insert into schedules (id, tenant_id, user_id, agent_id, agent_version, input, rule,
                              timezone, enabled, next_run_at, last_run_at, created_by, created_at, trigger)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [s.id, s.tenantId, s.userId, s.agentId, s.agentVersion, JSON.stringify(s.input),
       JSON.stringify(s.rule), s.timezone, s.enabled, s.nextRunAt, s.lastRunAt,
       s.createdBy, s.createdAt, s.trigger ? JSON.stringify(s.trigger) : null],
    );
  }

  async listSchedules(tenantId: string, userId: string | null): Promise<Schedule[]> {
    return this.q<Schedule>(tenantId, 
      `select ${SCHEDULE_COLUMNS} from schedules
        where tenant_id = $1 and ($2::text is null or user_id = $2)
        order by created_at`,
      [tenantId, userId],
    );
  }

  async getSchedule(tenantId: string, id: string): Promise<Schedule | null> {
    const rows = await this.q<Schedule>(tenantId, 
      `select ${SCHEDULE_COLUMNS} from schedules where tenant_id = $1 and id = $2`,
      [tenantId, id],
    );
    return rows[0] ?? null;
  }

  async updateSchedule(s: Schedule): Promise<void> {
    await this.q(s.tenantId, 
      `update schedules set input=$3, rule=$4, timezone=$5, enabled=$6, next_run_at=$7,
                            last_run_at=$8, agent_version=$9,
                            trigger = case when $10::boolean then $11::jsonb else trigger end
         where tenant_id=$1 and id=$2`,
      [s.tenantId, s.id, JSON.stringify(s.input), JSON.stringify(s.rule), s.timezone,
       s.enabled, s.nextRunAt, s.lastRunAt, s.agentVersion,
       // 由来を渡さない呼び出し（人が時刻を変えたなど）では、由来をそのまま残す
       s.trigger !== undefined, s.trigger ? JSON.stringify(s.trigger) : null],
    );
  }

  async deleteSchedule(tenantId: string, id: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from schedules where tenant_id = $1 and id = $2 returning id`,
      [tenantId, id],
    );
    return rows.length > 0;
  }

  async claimDueSchedule(
    now: Date,
    computeNext: (s: Schedule) => string,
  ): Promise<Schedule | null> {
    // 候補の一覧だけはテナントを横断して取る（security definer の関数）。
    // 確保と更新は、そのテナントの範囲のトランザクションで行う
    const candidates = await this.q<{ id: string; tenant_id: string }>(
      null, `select id, tenant_id from m2o_due_schedules($1, 20)`, [now.toISOString()],
    );
    for (const c of candidates) {
      const claimed = await this.inTenant(c.tenant_id, async (client) => {
        const res = await client.query<Schedule>(
          `select ${SCHEDULE_COLUMNS} from schedules
            where id = $1 and enabled and next_run_at <= $2
            for update skip locked`,
          [c.id, now.toISOString()],
        );
        const due = res.rows[0];
        if (!due) return null;
        await client.query(
          `update schedules set next_run_at = $2, last_run_at = $3 where id = $1`,
          [due.id, computeNext(due), now.toISOString()],
        );
        return due;
      });
      if (claimed) return claimed;
    }
    return null;
  }

  async createSession(s: Session): Promise<void> {
    await this.q(s.tenantId, 
      `insert into sessions (id, tenant_id, user_id, csrf_token, provider, user_agent,
                             created_at, last_seen_at, expires_at, revoked_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [s.id, s.tenantId, s.userId, s.csrfToken, s.provider, s.userAgent, s.createdAt,
       s.lastSeenAt, s.expiresAt, s.revokedAt],
    );
  }

  async findActiveSession(tenantId: string, id: string, now: Date): Promise<Session | null> {
    const rows = await this.q<Session>(tenantId, 
      `select id, tenant_id as "tenantId", user_id as "userId", csrf_token as "csrfToken",
              provider, user_agent as "userAgent", created_at as "createdAt",
              last_seen_at as "lastSeenAt", expires_at as "expiresAt",
              revoked_at as "revokedAt"
         from sessions where id = $1 and revoked_at is null and expires_at > $2`,
      [id, now.toISOString()],
    );
    return rows[0] ?? null;
  }

  async touchSession(tenantId: string, id: string, now: Date): Promise<void> {
    await this.q(tenantId, `update sessions set last_seen_at = $2 where id = $1`, [id, now.toISOString()]);
  }

  async revokeSession(tenantId: string, id: string, now: Date): Promise<void> {
    await this.q(tenantId, 
      `update sessions set revoked_at = coalesce(revoked_at, $2) where id = $1`,
      [id, now.toISOString()],
    );
  }

  async getTenantSettings(tenantId: string): Promise<TenantSettings> {
    const rows = await this.q<{
      company: TenantSettings['company'] | null; writing_style: TenantSettings['writingStyle'] | null;
      automation: TenantSettings['automation'] | null; agents: TenantSettings['agents'] | null;
      effect: TenantSettings['effect'] | null; onboarding: TenantSettings['onboarding'] | null;
      access: TenantSettings['access'] | null; slides: TenantSettings['slides'] | null;
      knowledge: TenantSettings['knowledge'] | null; privacy: TenantSettings['privacy'] | null;
      dashboard: TenantSettings['dashboard'] | null; invoice: TenantSettings['invoice'] | null;
      cards: TenantSettings['cards'] | null; inventory: Partial<TenantSettings['inventory']> | null;
      hr: Partial<TenantSettings['hr']> | null; signage: Partial<TenantSettings['signage']> | null;
      ai_policy: Partial<TenantSettings['aiPolicy']> | null; web_columns: Partial<TenantSettings['webColumns']> | null;
      inquiries: Partial<TenantSettings['inquiries']> | null;
      competitors: Partial<TenantSettings['competitors']> | null;
      announcements: Partial<TenantSettings['announcements']> | null;
      web_review: Partial<TenantSettings['webReview']> | null;
      contracts: Partial<TenantSettings['contracts']> | null;
      sales_docs: Partial<TenantSettings['salesDocs']> | null;
      reservations: Partial<TenantSettings['reservations']> | null;
      subsidies: Partial<TenantSettings['subsidies']> | null;
      decisions: Partial<TenantSettings['decisions']> | null;
      members: Partial<TenantSettings['members']> | null;
      print_designs: Partial<TenantSettings['printDesigns']> | null;
      media_studio: Partial<TenantSettings['mediaStudio']> | null;
      library: Partial<TenantSettings['library']> | null;
      site_updates: Partial<TenantSettings['siteUpdates']> | null;
      reception: Partial<TenantSettings['reception']> | null;
      expenses: Partial<TenantSettings['expenses']> | null;
      accounting: Partial<TenantSettings['accounting']> | null;
      crm: Partial<TenantSettings['crm']> | null;
      projects: Partial<TenantSettings['projects']> | null;
      ai_limits: Partial<TenantSettings['aiLimits']> | null;
      extension_settings: TenantSettings['extensionSettings'] | null;
    }>(tenantId, `select company, writing_style, automation, agents, effect, onboarding, access, slides, knowledge, privacy, dashboard, invoice, cards, inventory, hr, signage, ai_policy, web_columns, inquiries, competitors, announcements, web_review, contracts, sales_docs, reservations, subsidies, decisions, members, print_designs, media_studio, library, site_updates, reception, expenses, accounting, crm, projects, ai_limits, extension_settings
                    from tenant_settings where tenant_id = $1`,
      [tenantId]);
    const r = rows[0];
    const d = DEFAULT_TENANT_SETTINGS;
    return {
      // 事業の形態は会社の情報に 1 か所で持つ（第61.3節）。前に人事・給与の設定にだけ入れた会社は、その値を使う
      company: { ...d.company, ...(r?.company ?? {}), businessForm: r?.company?.businessForm ?? r?.hr?.office?.form ?? d.company.businessForm },
      writingStyle: { ...d.writingStyle, ...(r?.writing_style ?? {}) },
      automation: r?.automation ?? d.automation,
      agents: { ...d.agents, ...(r?.agents ?? {}) },
      effect: { minutesPerRun: { ...(r?.effect?.minutesPerRun ?? {}) }, works: { ...(r?.effect?.works ?? {}) } },
      onboarding: { ...d.onboarding, ...(r?.onboarding ?? {}) },
      access: { scopes: { ...(r?.access?.scopes ?? {}) } },
      // 会社の既定（デザイン・文書のテンプレート）も読み戻す（第 0.445.0 版まで既定のデザインを読み落としていた）
      slides: {
        templates: [...(r?.slides?.templates ?? [])],
        defaultDesign: r?.slides?.defaultDesign ?? null, defaultDocTemplate: r?.slides?.defaultDocTemplate ?? null,
        defaultSheetTemplate: r?.slides?.defaultSheetTemplate ?? null,
      },
      knowledge: {
        standardSynonyms: r?.knowledge?.standardSynonyms ?? d.knowledge.standardSynonyms,
        synonyms: [...(r?.knowledge?.synonyms ?? [])],
      },
      privacy: { ...d.privacy, ...(r?.privacy ?? {}) },
      dashboard: { ...d.dashboard, ...(r?.dashboard ?? {}) },
      invoice: { ...d.invoice, ...(r?.invoice ?? {}), quote: { ...d.invoice.quote, ...(r?.invoice?.quote ?? {}), labels: { ...d.invoice.quote.labels, ...(r?.invoice?.quote?.labels ?? {}) } } },
      cards: { ...d.cards, ...(r?.cards ?? {}) },
      inventory: { ...d.inventory, ...(r?.inventory ?? {}), features: { ...d.inventory.features, ...(r?.inventory?.features ?? {}) } },
      hr: {
        ...d.hr, ...(r?.hr ?? {}),
        // 事業の形態は会社の情報の写し（第61.3節）
        office: { ...d.hr.office, ...(r?.hr?.office ?? {}), form: r?.company?.businessForm ?? r?.hr?.office?.form ?? d.company.businessForm },
        health: { ...d.hr.health, ...(r?.hr?.health ?? {}) },
        pay: { ...d.hr.pay, ...(r?.hr?.pay ?? {}) },
        work: { ...d.hr.work, ...(r?.hr?.work ?? {}) },
        agreement: { ...d.hr.agreement, ...(r?.hr?.agreement ?? {}) },
        leave: { ...d.hr.leave, ...(r?.hr?.leave ?? {}) },
        payroll: {
          ...d.hr.payroll, ...(r?.hr?.payroll ?? {}),
          premiums: { ...d.hr.payroll.premiums, ...(r?.hr?.payroll?.premiums ?? {}) },
          kumiai: { ...d.hr.payroll.kumiai, ...(r?.hr?.payroll?.kumiai ?? {}) },
        },
        transfer: { ...d.hr.transfer, ...(r?.hr?.transfer ?? {}) },
        duties: { ...d.hr.duties, ...(r?.hr?.duties ?? {}) },
        notice: { ...d.hr.notice, ...(r?.hr?.notice ?? {}) },
        insurance: { ...d.hr.insurance, ...(r?.hr?.insurance ?? {}) },
        labor: { ...d.hr.labor, ...(r?.hr?.labor ?? {}) },
        shift: { ...d.hr.shift, ...(r?.hr?.shift ?? {}) },
        annual: { ...d.hr.annual, ...(r?.hr?.annual ?? {}) },
        flex: { ...d.hr.flex, ...(r?.hr?.flex ?? {}) },
        terminal: { ...d.hr.terminal, ...(r?.hr?.terminal ?? {}) },
      },
      signage: { ...d.signage, ...(r?.signage ?? {}) },
      aiPolicy: { ...d.aiPolicy, ...(r?.ai_policy ?? {}) },
      webColumns: { ...d.webColumns, ...(r?.web_columns ?? {}) },
      inquiries: { ...d.inquiries, ...(r?.inquiries ?? {}) },
      competitors: { ...d.competitors, ...(r?.competitors ?? {}) },
      announcements: { ...d.announcements, ...(r?.announcements ?? {}) },
      webReview: { ...d.webReview, ...(r?.web_review ?? {}) },
      contracts: { ...d.contracts, ...(r?.contracts ?? {}) },
      salesDocs: { ...d.salesDocs, ...(r?.sales_docs ?? {}) },
      reservations: { ...d.reservations, ...(r?.reservations ?? {}) },
      subsidies: { ...d.subsidies, ...(r?.subsidies ?? {}) },
      decisions: { ...d.decisions, ...(r?.decisions ?? {}) },
      members: { ...d.members, ...(r?.members ?? {}) },
      printDesigns: { ...d.printDesigns, ...(r?.print_designs ?? {}) },
      mediaStudio: { ...d.mediaStudio, ...(r?.media_studio ?? {}) },
      library: { ...d.library, ...(r?.library ?? {}) },
      siteUpdates: { ...d.siteUpdates, ...(r?.site_updates ?? {}) },
      expenses: { ...d.expenses, ...(r?.expenses ?? {}) },
      accounting: { ...d.accounting, ...(r?.accounting ?? {}) },
      crm: { ...d.crm, ...(r?.crm ?? {}) },
      projects: { ...d.projects, ...(r?.projects ?? {}) },
      reception: { ...d.reception, ...(r?.reception ?? {}), guidance: { ...d.reception.guidance, ...(r?.reception?.guidance ?? {}) } },
      aiLimits: { ...d.aiLimits, ...(r?.ai_limits ?? {}) },
      extensionSettings: r?.extension_settings ?? {},
    };
  }

  async saveTenantSettings<K extends keyof TenantSettings>(
    tenantId: string, section: K, value: TenantSettings[K], updatedBy: string,
  ): Promise<void> {
    const column = ({
      company: 'company', writingStyle: 'writing_style', automation: 'automation', agents: 'agents',
      effect: 'effect', onboarding: 'onboarding', access: 'access', slides: 'slides', knowledge: 'knowledge', privacy: 'privacy',
      dashboard: 'dashboard', invoice: 'invoice', cards: 'cards', inventory: 'inventory', hr: 'hr', signage: 'signage',
      aiPolicy: 'ai_policy', webColumns: 'web_columns', inquiries: 'inquiries', competitors: 'competitors', announcements: 'announcements', webReview: 'web_review', contracts: 'contracts', salesDocs: 'sales_docs', reservations: 'reservations', subsidies: 'subsidies', decisions: 'decisions', members: 'members', printDesigns: 'print_designs', mediaStudio: 'media_studio', library: 'library', siteUpdates: 'site_updates', reception: 'reception', expenses: 'expenses', accounting: 'accounting', crm: 'crm', projects: 'projects', aiLimits: 'ai_limits', extensionSettings: 'extension_settings',
    } as const)[section];
    // 列名は上の固定の対応表からのみ取る。利用者の入力を SQL に埋め込まない
    await this.q(tenantId,
      `insert into tenant_settings (tenant_id, ${column}, updated_by, updated_at)
       values ($1, $2, $3, now())
       on conflict (tenant_id) do update
         set ${column} = excluded.${column}, updated_by = excluded.updated_by, updated_at = now()`,
      [tenantId, JSON.stringify(value), updatedBy]);
  }

  async createUser(u: User): Promise<void> {
    await this.q(u.tenantId,
      `insert into users (id, tenant_id, email, display_name, roles, status)
       values ($1,$2,$3,$4,$5,$6)`,
      [u.id, u.tenantId, u.email, u.displayName, u.roles, u.status]);
  }

  async updateUser(u: User): Promise<void> {
    await this.q(u.tenantId,
      // 止めた日時を持つ（止めてから 30 日で自分だけの名刺を削除するため。第27.7節、Q-94）。戻したら空にする
      `update users set display_name = $3, roles = $4, status = $5,
              disabled_at = case when $5 = 'disabled' then coalesce(disabled_at, now()) else null end,
              -- 記憶などを消した印（第11.14.1節）。戻してからまた止めたら、もう一度 30 日を数える
              personal_purged_at = case when $5 = 'disabled' then personal_purged_at else null end
        where tenant_id = $1 and id = $2`,
      [u.tenantId, u.id, u.displayName, u.roles, u.status]);
  }

  async listKnowledge(tenantId: string, opts: { all?: boolean; groups?: readonly string[] | 'all' } = {}): Promise<KnowledgeItem[]> {
    await this.applyDueVersions(tenantId);
    return this.q<KnowledgeItem>(tenantId,
      `select ${KNOWLEDGE_COLUMNS},
              (select count(*)::int from knowledge_sections s
                where s.tenant_id = k.tenant_id and s.item_id = k.id) as "sectionCount",
              (select json_build_object('version', v.version, 'effectiveFrom', v.effective_from::text)
                 from knowledge_item_versions v
                where v.tenant_id = k.tenant_id and v.item_id = k.id and v.version > k.version
                order by v.version desc limit 1) as pending
         from knowledge_items k where k.tenant_id = $1 and ($2 or k.status = 'active')
          and (k.group_id is null or $3 or k.group_id = any($4::text[])) order by k.updated_at desc`,
      [tenantId, !!opts.all, opts.groups === 'all', Array.isArray(opts.groups) ? opts.groups : []]);
  }

  async setKnowledgeGroup(tenantId: string, id: string, groupId: string | null): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `update knowledge_items set group_id = $3 where tenant_id = $1 and id = $2 and category = 'learned' returning id`, [tenantId, id, groupId]);
    return rows.length > 0;
  }

  async saveKnowledge(k: KnowledgeItem): Promise<void> {
    // 種類は登録の経路で決める（第11.11.1節）。最初の登録のときだけ書く
    const category = k.category ?? (k.kind === 'promoted' ? 'learned' : k.originRunId ? 'minutes' : 'rule');
    await this.inTenant(k.tenantId, async (client) => {
      const res = await client.query(
        `insert into knowledge_items
           (id, tenant_id, kind, title, body, source, compartment, updated_at, origin_run_id, google_derived, category, last_used_at, group_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$8,$12)
         on conflict (id) do update set kind = excluded.kind, title = excluded.title,
           body = excluded.body, source = excluded.source, compartment = excluded.compartment,
           updated_at = excluded.updated_at, version = knowledge_items.version + 1
         where knowledge_items.tenant_id = excluded.tenant_id`,
        // 由来（origin_run_id・google_derived）と見せるグループは最初の登録のときだけ書く。上書きの対象に入れない（第9.5.2節・第11.14.3節）
        [k.id, k.tenantId, k.kind, k.title, k.body, k.source, k.compartment, k.updatedAt,
          k.originRunId ?? null, k.googleDerived ?? false, category, category === 'learned' ? k.groupId ?? null : null]);
      // 他社の同じ ID には書かない（上の where で更新されない）。その場合は節も作らない
      if (res.rowCount === 0) return;
      await this.writeSections(client, k.tenantId, k);
    });
  }

  async listKnowledgeSections(tenantId: string, itemId: string): Promise<KnowledgeSectionView[] | null> {
    const found = await this.q<{ id: string }>(tenantId,
      `select id from knowledge_items where tenant_id = $1 and id = $2`, [tenantId, itemId]);
    if (found.length === 0) return null;
    await this.resplitStaleKnowledge(tenantId);
    return this.q<KnowledgeSectionView>(tenantId,
      `select heading, path, char_length(body) as chars from knowledge_sections
        where tenant_id = $1 and item_id = $2 order by ordinal`, [tenantId, itemId]);
  }

  async saveRuleVersion(k: KnowledgeItem & { effectiveFrom: string }, savedBy: string, today: string): Promise<{ version: number; applied: boolean } | null> {
    return this.inTenant(k.tenantId, async (client) => {
      const found = await client.query<{ version: number }>(
        `select version from knowledge_items where tenant_id = $1 and id = $2 for update`, [k.tenantId, k.id]);
      if (found.rowCount === 0) {
        // 新しい規程。施行日にかかわらず、すぐに探せるようにする（前の版が無いため）
        const res = await client.query(
          `insert into knowledge_items (id, tenant_id, kind, title, body, source, compartment, updated_at, category, effective_from, last_used_at)
           values ($1,$2,$3,$4,$5,$6,$7,now(),'rule',$8::date,now()) on conflict (id) do nothing`,
          [k.id, k.tenantId, k.kind, k.title, k.body, k.source, k.compartment, k.effectiveFrom]);
        // ほかの会社の同じ ID（行レベルセキュリティで見えない）には書かない
        if (res.rowCount === 0) return null;
        await client.query(
          `insert into knowledge_item_versions (tenant_id, item_id, version, effective_from, title, body, source, compartment, saved_by)
           values ($1,$2,1,$3::date,$4,$5,$6,$7,$8)`,
          [k.tenantId, k.id, k.effectiveFrom, k.title, k.body, k.source, k.compartment, savedBy]);
        await this.writeSections(client, k.tenantId, k);
        return { version: 1, applied: true };
      }
      const max = await client.query<{ v: number }>(
        `select coalesce(max(version), 0)::int as v from knowledge_item_versions where tenant_id = $1 and item_id = $2`, [k.tenantId, k.id]);
      const version = Math.max(max.rows[0]!.v, found.rows[0]!.version) + 1;
      await client.query(
        `insert into knowledge_item_versions (tenant_id, item_id, version, effective_from, title, body, source, compartment, saved_by)
         values ($1,$2,$3,$4::date,$5,$6,$7,$8,$9)`,
        [k.tenantId, k.id, version, k.effectiveFrom, k.title, k.body, k.source, k.compartment, savedBy]);
      if (k.effectiveFrom > today) return { version, applied: false };
      await client.query(
        `update knowledge_items set title = $3, body = $4, source = $5, compartment = $6, version = $7, effective_from = $8::date,
                updated_at = now() where tenant_id = $1 and id = $2`,
        [k.tenantId, k.id, k.title, k.body, k.source, k.compartment, version, k.effectiveFrom]);
      await this.writeSections(client, k.tenantId, k);
      return { version, applied: true };
    });
  }

  async listKnowledgeVersions(tenantId: string, itemId: string): Promise<KnowledgeVersion[] | null> {
    const found = await this.q<{ id: string }>(tenantId, `select id from knowledge_items where tenant_id = $1 and id = $2`, [tenantId, itemId]);
    if (found.length === 0) return null;
    return this.q<KnowledgeVersion>(tenantId,
      `select ${VERSION_COLUMNS}, '' as body from knowledge_item_versions v
         join knowledge_items k on k.id = v.item_id and k.tenant_id = v.tenant_id
        where v.tenant_id = $1 and v.item_id = $2 order by v.version desc`, [tenantId, itemId]);
  }

  async getKnowledgeVersion(tenantId: string, itemId: string, version: number): Promise<KnowledgeVersion | null> {
    const rows = await this.q<KnowledgeVersion>(tenantId,
      `select ${VERSION_COLUMNS}, v.body from knowledge_item_versions v
         join knowledge_items k on k.id = v.item_id and k.tenant_id = v.tenant_id
        where v.tenant_id = $1 and v.item_id = $2 and v.version = $3`, [tenantId, itemId, version]);
    return rows[0] ?? null;
  }

  async setKnowledgeStatus(tenantId: string, id: string, status: KnowledgeStatus, reason: string | null, mergedInto: string | null, at: string): Promise<boolean> {
    // 戻したものは、使った日を戻した日にする（戻した直後に「使われない」でしまわないように）
    const rows = await this.q<{ id: string }>(tenantId,
      `update knowledge_items set status = $3, status_at = $6, status_reason = $4, merged_into = $5,
              last_used_at = case when $3 = 'active' then $6::timestamptz else last_used_at end
        where tenant_id = $1 and id = $2 and status <> $3 returning id`,
      [tenantId, id, status, reason, mergedInto, at]);
    return rows.length > 0;
  }

  async touchKnowledge(tenantId: string, ids: string[], at: string): Promise<void> {
    if (ids.length === 0) return;
    await this.q(tenantId, `update knowledge_items set last_used_at = $3 where tenant_id = $1 and id = any($2::text[])`, [tenantId, ids, at]);
  }

  async purgeKnowledge(tenantId: string, now: Date): Promise<{ items: number; versions: number }> {
    const year = new Date(now.getTime() - 365 * 86_400_000).toISOString();
    const seven = new Date(now.getTime() - 7 * 365 * 86_400_000).toISOString();
    const items = await this.q<{ id: string }>(tenantId,
      `delete from knowledge_items where tenant_id = $1 and (
          (category = 'learned' and status = 'archived' and status_at < $2)
       or (category = 'minutes' and status = 'retired' and status_at < $2)
       or (category = 'rule' and status = 'retired' and status_at < $3)) returning id`, [tenantId, year, seven]);
    // 古い版は、次の版が施行されてから 7 年で消す（施行している版と施行日が先の版は消さない）
    const versions = await this.q<{ version: number }>(tenantId,
      `delete from knowledge_item_versions v using knowledge_items k
        where v.tenant_id = $1 and k.tenant_id = v.tenant_id and k.id = v.item_id and v.version < k.version
          and (select min(n.effective_from) from knowledge_item_versions n
                where n.tenant_id = v.tenant_id and n.item_id = v.item_id and n.version > v.version) < $2::date
        returning v.version`, [tenantId, seven.slice(0, 10)]);
    return { items: items.length, versions: versions.length };
  }

  async setRuleHrCheck(tenantId: string, itemId: string, version: number, check: unknown): Promise<void> {
    await this.q(tenantId,
      `update knowledge_item_versions set hr_check = $4::jsonb, hr_check_dismissed_at = null
        where tenant_id = $1 and item_id = $2 and version = $3`, [tenantId, itemId, version, JSON.stringify(check)]);
  }

  async listRuleHrChecks(tenantId: string): Promise<KnowledgeVersion[]> {
    return this.q<KnowledgeVersion>(tenantId,
      `select ${VERSION_COLUMNS}, '' as body from knowledge_item_versions v
         join knowledge_items k on k.id = v.item_id and k.tenant_id = v.tenant_id
        where v.tenant_id = $1 and k.status = 'active' and v.hr_check is not null and v.hr_check_dismissed_at is null
        order by v.saved_at desc limit 10`, [tenantId]);
  }

  async dismissRuleHrCheck(tenantId: string, itemId: string, version: number, at: string): Promise<boolean> {
    const rows = await this.q<{ version: number }>(tenantId,
      `update knowledge_item_versions set hr_check_dismissed_at = $4
        where tenant_id = $1 and item_id = $2 and version = $3 and hr_check is not null returning version`, [tenantId, itemId, version, at]);
    return rows.length > 0;
  }

  async deleteKnowledge(tenantId: string, id: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from knowledge_items where tenant_id = $1 and id = $2 returning id`, [tenantId, id]);
    return rows.length > 0;
  }

  async listCompartments(tenantId: string) {
    return this.q<{ id: string; name: string; description: string | null }>(tenantId,
      `select id, name, description from compartments where tenant_id = $1 and enabled order by name`,
      [tenantId]);
  }

  async appendConversation(c: Conversation): Promise<void> {
    await this.q(c.tenantId,
      `insert into conversations
         (id, tenant_id, user_id, message, reply, layer, agent_id, run_id, search_text, created_at, channel, mentions, google)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13)`,
      [c.id, c.tenantId, c.userId, c.message, c.reply, c.layer, c.agentId, c.runId,
        normalizeForSearch(`${c.message} ${c.reply}`), c.createdAt, c.channel ?? null, JSON.stringify(c.mentions ?? []), c.google ?? null]);
  }

  async listConversations(
    tenantId: string, userId: string, opts: { query?: string; limit: number; offset?: number },
  ): Promise<Conversation[]> {
    const query = (opts.query ?? '').trim();
    const like = `%${escapeLike(normalizeForSearch(query))}%`;
    return this.q<Conversation>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", message, reply, layer,
              agent_id as "agentId", run_id as "runId", created_at as "createdAt", mentions, google
         from conversations
        where tenant_id = $1 and user_id = $2 and ($3 = '' or search_text like $4 escape '\\')
        order by created_at desc, id desc limit $5 offset $6`,
      [tenantId, userId, query, like, opts.limit, Math.max(0, Math.floor(opts.offset ?? 0))]);
  }

  async countConversations(tenantId: string, userId: string, query = ''): Promise<number> {
    const q = query.trim();
    const like = `%${escapeLike(normalizeForSearch(q))}%`;
    const rows = await this.q<{ n: string }>(tenantId,
      `select count(*) as n from conversations
        where tenant_id = $1 and user_id = $2 and ($3 = '' or search_text like $4 escape '\\')`,
      [tenantId, userId, q, like]);
    return Number(rows[0]?.n ?? 0);
  }

  async deleteConversation(tenantId: string, userId: string, id: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from conversations where tenant_id = $1 and user_id = $2 and id = $3 returning id`,
      [tenantId, userId, id]);
    return rows.length > 0;
  }

  async clearConversations(tenantId: string, userId: string, since?: string): Promise<number> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from conversations
        where tenant_id = $1 and user_id = $2 and ($3::timestamptz is null or created_at >= $3)
        returning id`,
      [tenantId, userId, since ?? null]);
    return rows.length;
  }

  async linkConversationRun(
    tenantId: string, userId: string, runId: string, since: string,
  ): Promise<void> {
    await this.q(tenantId,
      `update conversations set run_id = $3
        where id = (select id from conversations
                     where tenant_id = $1 and user_id = $2 and run_id is null and created_at >= $4
                     order by created_at desc limit 1)`,
      [tenantId, userId, runId, since]);
  }

  async deleteConversationsBefore(tenantId: string, before: string): Promise<number> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from conversations where tenant_id = $1 and created_at < $2 returning id`,
      [tenantId, before]);
    return rows.length;
  }

  async listConversationsOfDay(
    tenantId: string, userId: string, day: { from: string; to: string },
  ): Promise<Conversation[]> {
    return this.q<Conversation>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", message, reply, layer,
              agent_id as "agentId", run_id as "runId", created_at as "createdAt", mentions, google
         from conversations
        where tenant_id = $1 and user_id = $2 and created_at >= $3 and created_at < $4
        order by created_at`,
      [tenantId, userId, day.from, day.to]);
  }

  async listConversationDays(tenantId: string, userId: string, since: string): Promise<string[]> {
    const rows = await this.q<{ day: string }>(tenantId,
      `select distinct to_char(created_at at time zone 'Asia/Tokyo', 'YYYY-MM-DD') as day
         from conversations
        where tenant_id = $1 and user_id = $2 and created_at >= $3
        order by day desc`,
      [tenantId, userId, since]);
    return rows.map((r) => r.day);
  }

  async listConversationsBetween(
    tenantId: string, userId: string, from: string, to: string, chars: number,
  ): Promise<Conversation[]> {
    return this.q<Conversation>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", left(message, $5) as message, left(reply, $5) as reply, layer,
              agent_id as "agentId", run_id as "runId", created_at as "createdAt", mentions, google
         from conversations
        where tenant_id = $1 and user_id = $2 and created_at >= $3 and created_at < $4
        order by created_at`,
      [tenantId, userId, from, to, chars]);
  }

  async getConversation(tenantId: string, id: string): Promise<Conversation | null> {
    const rows = await this.q<Conversation>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", message, reply, layer,
              agent_id as "agentId", run_id as "runId", created_at as "createdAt"
         from conversations where tenant_id = $1 and id = $2`,
      [tenantId, id]);
    return rows[0] ?? null;
  }

  async claimAgentEvent(): Promise<{ id: string; tenantId: string } | null> {
    // テナントを横断してイベントを見るのはこの関数だけであり、データベース側の関数（security definer）に閉じ込めている
    const rows = await this.q<{ id: string; tenantId: string }>(null,
      `select id, tenant_id as "tenantId" from m2o_claim_agent_event()`);
    return rows[0] ?? null;
  }

  async getAgentEvent(tenantId: string, id: string): Promise<AgentEvent | null> {
    const rows = await this.q<AgentEvent>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", kind, run_id as "runId",
              conversation_id as "conversationId", plan_id as "planId", status, created_at as "createdAt", attempts,
              processed_at as "processedAt", last_error as "lastError"
         from agent_events where tenant_id = $1 and id = $2`,
      [tenantId, id]);
    return rows[0] ?? null;
  }

  async finishAgentEvent(tenantId: string, id: string, error: string | null): Promise<void> {
    await this.q(tenantId,
      error === null
        ? `update agent_events set processed_at = now(), last_error = null where tenant_id = $1 and id = $2`
        : `update agent_events set last_error = $3 where tenant_id = $1 and id = $2`,
      error === null ? [tenantId, id] : [tenantId, id, error.slice(0, 500)]);
  }

  async createPlan(p: Plan): Promise<void> {
    await this.q(p.tenantId,
      `insert into plans (id, tenant_id, user_id, request, context, status, question, report_run_id, note,
                          created_at, updated_at, finished_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [p.id, p.tenantId, p.userId, p.request, p.context, p.status, p.question, p.reportRunId, p.note,
       p.createdAt, p.updatedAt, p.finishedAt]);
  }

  async getPlan(tenantId: string, id: string): Promise<Plan | null> {
    const rows = await this.q<Plan>(tenantId, `select ${PLAN_COLUMNS} from plans where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ?? null;
  }

  async listActivePlans(tenantId: string, userId: string): Promise<Plan[]> {
    return this.q<Plan>(tenantId,
      `select ${PLAN_COLUMNS} from plans
        where tenant_id = $1 and user_id = $2 and status in ('planning', 'running', 'waiting_input')
        order by created_at desc limit 20`,
      [tenantId, userId]);
  }

  async updatePlan(p: Plan): Promise<void> {
    await this.q(p.tenantId,
      `update plans set context = $3, status = $4, question = $5, report_run_id = $6, note = $7,
                        updated_at = $8, finished_at = $9
        where tenant_id = $1 and id = $2 and status <> 'cancelled'`,
      [p.tenantId, p.id, p.context, p.status, p.question, p.reportRunId, p.note, p.updatedAt, p.finishedAt]);
  }

  async createPlanSteps(steps: PlanStep[]): Promise<void> {
    for (const s of steps) {
      await this.q(s.tenantId,
        `insert into plan_steps (id, tenant_id, plan_id, seq, agent_id, purpose, depends_on, status, run_id,
                                 attempts, asked, answer, note, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [s.id, s.tenantId, s.planId, s.seq, s.agentId, s.purpose, s.dependsOn, s.status, s.runId,
         s.attempts, s.asked, s.answer, s.note, s.updatedAt]);
    }
  }

  async listPlanSteps(tenantId: string, planId: string): Promise<PlanStep[]> {
    return this.q<PlanStep>(tenantId,
      `select ${PLAN_STEP_COLUMNS} from plan_steps where tenant_id = $1 and plan_id = $2 order by seq`, [tenantId, planId]);
  }

  async getPlanStep(tenantId: string, id: string): Promise<PlanStep | null> {
    const rows = await this.q<PlanStep>(tenantId,
      `select ${PLAN_STEP_COLUMNS} from plan_steps where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ?? null;
  }

  async updatePlanStep(s: PlanStep): Promise<void> {
    await this.q(s.tenantId,
      `update plan_steps set status = $3, run_id = $4, attempts = $5, asked = $6, answer = $7, note = $8, updated_at = $9
        where tenant_id = $1 and id = $2 and status <> 'cancelled'`,
      [s.tenantId, s.id, s.status, s.runId, s.attempts, s.asked, s.answer, s.note, s.updatedAt]);
  }

  async purgeAgentEvents(tenantId: string, before: string): Promise<number> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from agent_events where tenant_id = $1 and processed_at is not null and processed_at < $2 returning id`,
      [tenantId, before]);
    return rows.length;
  }

  async listConversationUserIds(tenantId: string, day: { from: string; to: string }): Promise<string[]> {
    const rows = await this.q<{ userId: string }>(tenantId,
      `select distinct user_id as "userId" from conversations
        where tenant_id = $1 and created_at >= $2 and created_at < $3`,
      [tenantId, day.from, day.to]);
    return rows.map((r) => r.userId);
  }

  async saveConversationDigest(d: ConversationDigest): Promise<void> {
    await this.q(d.tenantId,
      `insert into conversation_digests (tenant_id, user_id, day, summary, compartment, created_at)
       values ($1,$2,$3,$4,$5,$6)
       on conflict (tenant_id, user_id, day)
         do update set summary = excluded.summary, compartment = excluded.compartment,
                       embedded_at = null, embed_attempts = 0, embed_after = null`,
      [d.tenantId, d.userId, d.day, d.summary, d.compartment, d.createdAt]);
  }

  async listConversationDigests(
    tenantId: string, userId: string, limit: number,
  ): Promise<ConversationDigest[]> {
    return this.q<ConversationDigest>(tenantId,
      `select tenant_id as "tenantId", user_id as "userId", day, summary, compartment,
              created_at as "createdAt"
         from conversation_digests where tenant_id = $1 and user_id = $2
        order by day desc limit $3`,
      [tenantId, userId, limit]);
  }

  async listMemoryCandidates(
    tenantId: string, userId: string, status: 'pending' | 'dismissed',
  ): Promise<MemoryCandidate[]> {
    return this.q<MemoryCandidate>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", text, status,
              source_day as "sourceDay", created_at as "createdAt"
         from memory_candidates where tenant_id = $1 and user_id = $2 and status = $3
        order by created_at desc`,
      [tenantId, userId, status]);
  }

  async createMemoryCandidate(c: MemoryCandidate): Promise<void> {
    await this.q(c.tenantId,
      `insert into memory_candidates (id, tenant_id, user_id, text, status, source_day, created_at)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [c.id, c.tenantId, c.userId, c.text, c.status, c.sourceDay, c.createdAt]);
  }

  async updateMemoryCandidate(
    tenantId: string, userId: string, id: string, status: 'dismissed',
  ): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `update memory_candidates set status = $4
        where tenant_id = $1 and user_id = $2 and id = $3 returning id`,
      [tenantId, userId, id, status]);
    return rows.length > 0;
  }

  async deleteMemoryCandidate(
    tenantId: string, userId: string, id: string,
  ): Promise<MemoryCandidate | null> {
    const rows = await this.q<MemoryCandidate>(tenantId,
      `delete from memory_candidates where tenant_id = $1 and user_id = $2 and id = $3
        returning id, tenant_id as "tenantId", user_id as "userId", text, status,
                  source_day as "sourceDay", created_at as "createdAt"`,
      [tenantId, userId, id]);
    return rows[0] ?? null;
  }

  async createPromotion(p: Promotion): Promise<void> {
    await this.q(p.tenantId,
      `insert into promotions (id, tenant_id, user_id, memory_id, text, status, knowledge_id,
                               decided_by, comment, created_at, decided_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [p.id, p.tenantId, p.userId, p.memoryId, p.text, p.status, p.knowledgeId,
        p.decidedBy, p.comment, p.createdAt, p.decidedAt]);
  }

  async listPromotions(
    tenantId: string, opts: { status?: Promotion['status']; userId?: string },
  ): Promise<Promotion[]> {
    return this.q<Promotion>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", memory_id as "memoryId", text, status,
              knowledge_id as "knowledgeId", decided_by as "decidedBy", comment,
              created_at as "createdAt", decided_at as "decidedAt"
         from promotions
        where tenant_id = $1
          and ($2::text is null or status = $2)
          and ($3::text is null or user_id = $3)
        order by created_at desc`,
      [tenantId, opts.status ?? null, opts.userId ?? null]);
  }

  async getPromotion(tenantId: string, id: string): Promise<Promotion | null> {
    const rows = await this.q<Promotion>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", memory_id as "memoryId", text, status,
              knowledge_id as "knowledgeId", decided_by as "decidedBy", comment,
              created_at as "createdAt", decided_at as "decidedAt"
         from promotions where tenant_id = $1 and id = $2`,
      [tenantId, id]);
    return rows[0] ?? null;
  }

  async updatePromotion(p: Promotion): Promise<void> {
    await this.q(p.tenantId,
      `update promotions set status = $3, knowledge_id = $4, decided_by = $5, comment = $6, decided_at = $7
        where tenant_id = $1 and id = $2`,
      [p.tenantId, p.id, p.status, p.knowledgeId, p.decidedBy, p.comment, p.decidedAt]);
  }

  async listMemories(tenantId: string, userId: string): Promise<Memory[]> {
    return this.q<Memory>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", text, source, kind, agent_id as "agentId",
              created_at as "createdAt", last_used_at as "lastUsedAt"
         from memories where tenant_id = $1 and user_id = $2 and status = 'active' and kind <> 'routing' order by created_at desc`,
      [tenantId, userId]);
  }

  async listRoutingMemories(tenantId: string, userId: string, limit: number | null = 200): Promise<Memory[]> {
    // limit が null なら上限なし（Postgres の limit null はすべて）
    return this.q<Memory>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", text, source, kind, agent_id as "agentId",
              created_at as "createdAt", last_used_at as "lastUsedAt"
         from memories where tenant_id = $1 and user_id = $2 and status = 'active' and kind = 'routing' order by created_at desc limit $3`,
      [tenantId, userId, limit]);
  }

  async addToolGaps(tenantId: string, gaps: readonly ToolGap[]): Promise<void> {
    if (gaps.length === 0) return;
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
    for (const g of gaps) {
      await this.q(tenantId,
        `insert into tool_gaps (tenant_id, day, kind, tool, count) values ($1, $2, $3, $4, 1)
         on conflict (tenant_id, day, kind, tool) do update set count = tool_gaps.count + 1`,
        [tenantId, day, g.kind, g.tool]);
    }
    await this.q(tenantId, `delete from tool_gaps where tenant_id = $1 and day < ($2::date - $3::int)`, [tenantId, day, TOOL_GAP_KEEP_DAYS]);
  }

  async addLearningCount(tenantId: string, userId: string, week: string, kind: string, n: number): Promise<void> {
    await this.q(tenantId,
      `insert into learning_weeks (tenant_id, user_id, week, kind, count) values ($1, $2, $3, $4, $5)
       on conflict (tenant_id, user_id, week, kind) do update set count = learning_weeks.count + excluded.count`,
      [tenantId, userId, week, kind, n]);
  }

  async learningCounts(tenantId: string, userId: string, since: string): Promise<{ week: string; kind: string; count: number }[]> {
    const rows = await this.q<{ week: string | Date; kind: string; count: number }>(tenantId,
      `select week, kind, count from learning_weeks where tenant_id = $1 and user_id = $2 and week >= $3 order by week desc`,
      [tenantId, userId, since]);
    return rows.map((r) => ({
      week: typeof r.week === 'string' ? r.week.slice(0, 10) : new Date(r.week.getTime() - r.week.getTimezoneOffset() * 60_000).toISOString().slice(0, 10),
      kind: r.kind, count: Number(r.count),
    }));
  }

  async noteReroute(tenantId: string, userId: string, phraseKey: string, phrase: string, agentId: string, at: string): Promise<number> {
    const [r] = await this.q<{ hits: number }>(tenantId,
      `insert into secretary_reroutes (tenant_id, user_id, phrase_key, phrase, agent_id, hits, last_at) values ($1, $2, $3, $4, $5, 1, $6)
       on conflict (tenant_id, user_id, phrase_key, agent_id) do update set hits = secretary_reroutes.hits + 1, phrase = excluded.phrase, last_at = excluded.last_at
       returning hits`,
      [tenantId, userId, phraseKey, phrase.slice(0, 200), agentId, at]);
    return Number(r?.hits ?? 1);
  }

  async clearReroute(tenantId: string, userId: string, phraseKey: string, agentId: string): Promise<void> {
    await this.q(tenantId, `delete from secretary_reroutes where tenant_id = $1 and user_id = $2 and phrase_key = $3 and agent_id = $4`, [tenantId, userId, phraseKey, agentId]);
  }

  async listArchivedMemories(tenantId: string, userId: string): Promise<Memory[]> {
    return this.q<Memory>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", text, source, kind, created_at as "createdAt",
              last_used_at as "lastUsedAt", archived_at as "archivedAt", archive_reason as "archiveReason"
         from memories where tenant_id = $1 and user_id = $2 and status = 'archived' order by archived_at desc`,
      [tenantId, userId]);
  }

  async setMemoryStatus(tenantId: string, userId: string, id: string, status: 'active' | 'archived', reason: string | null, mergedInto: string | null, at: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `update memories set status = $4, archive_reason = $5, merged_into = $6,
              archived_at = case when $4 = 'archived' then $7::timestamptz else null end,
              last_used_at = case when $4 = 'active' then $7::timestamptz else last_used_at end
        where tenant_id = $1 and user_id = $2 and id = $3 and status <> $4 returning id`,
      [tenantId, userId, id, status, reason, mergedInto, at]);
    return rows.length > 0;
  }

  async touchMemories(tenantId: string, userId: string, ids: string[], at: string): Promise<void> {
    if (ids.length === 0) return;
    await this.q(tenantId, `update memories set last_used_at = $4 where tenant_id = $1 and user_id = $2 and id = any($3::text[])`,
      [tenantId, userId, ids, at]);
  }

  async listMemoryOwners(tenantId: string): Promise<string[]> {
    return (await this.q<{ userId: string }>(tenantId,
      `select distinct user_id as "userId" from memories where tenant_id = $1 and status = 'active'`, [tenantId])).map((r) => r.userId);
  }

  async purgeArchivedMemories(tenantId: string, before: string): Promise<number> {
    return (await this.q<{ id: string }>(tenantId,
      `delete from memories where tenant_id = $1 and status = 'archived' and archived_at < $2 returning id`, [tenantId, before])).length;
  }

  async createMemory(m: Memory): Promise<void> {
    await this.q(m.tenantId,
      `insert into memories (id, tenant_id, user_id, text, source, kind, agent_id, created_at, last_used_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
      [m.id, m.tenantId, m.userId, m.text, m.source, m.kind ?? 'fact', m.agentId ?? null, m.createdAt]);
  }

  async deleteMemory(tenantId: string, userId: string, id: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from memories where tenant_id = $1 and user_id = $2 and id = $3 returning id`,
      [tenantId, userId, id]);
    // 本人が消した記憶を、本人の像に残さない（次の見回りで作り直す。第11.13.1節）
    if (rows.length > 0) await this.markUserProfileStale(tenantId, userId);
    return rows.length > 0;
  }

  async updateMemory(tenantId: string, userId: string, id: string, text: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `update memories set text = $4, source = 'secretary', embedded_at = null, embed_attempts = 0, embed_after = null
        where tenant_id = $1 and user_id = $2 and id = $3 returning id`,
      [tenantId, userId, id, text]);
    if (rows.length > 0) await this.markUserProfileStale(tenantId, userId);
    return rows.length > 0;
  }

  async clearMemories(tenantId: string, userId: string): Promise<number> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from memories where tenant_id = $1 and user_id = $2 returning id`,
      [tenantId, userId]);
    // 記憶をすべて消したら、本人の像と案件ノートも消す（第11.13.1節・第11.13.5節）
    await this.deleteUserProfile(tenantId, userId);
    await this.q(tenantId, `delete from case_notes where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    await this.q(tenantId, `delete from case_note_runs where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    return rows.length;
  }

  /** 記憶と要約に埋め込みの列があるか（pgvector があるときだけ作る。移行 136）。一度だけ確かめる。 */
  private memoryVectorReady: Promise<boolean> | null = null;
  private hasMemoryVectors(): Promise<boolean> {
    this.memoryVectorReady ??= this.pool.query<{ ok: boolean }>(
      `select exists (select 1 from information_schema.columns where table_name = 'memories' and column_name = 'embedding') as ok`,
    ).then((r) => !!r.rows[0]?.ok).catch(() => { this.memoryVectorReady = null; return false; });
    return this.memoryVectorReady;
  }

  async memoryEmbedPending(tenantId: string, limit: number): Promise<MemoryEmbedItem[]> {
    if (!(await this.hasMemoryVectors())) return [];
    const memories = await this.q<MemoryEmbedItem>(tenantId,
      `select 'memory' as kind, id, user_id as "userId", text from memories
        where tenant_id = $1 and status = 'active' and embedded_at is null and embed_attempts < 5
          and (embed_after is null or embed_after <= now())
        order by created_at desc limit $2`, [tenantId, limit]);
    if (memories.length >= limit) return memories;
    const digests = await this.q<MemoryEmbedItem>(tenantId,
      `select 'digest' as kind, day as id, user_id as "userId", summary as text from conversation_digests
        where tenant_id = $1 and compartment is null and embedded_at is null and embed_attempts < 5
          and (embed_after is null or embed_after <= now())
        order by day desc limit $2`, [tenantId, limit - memories.length]);
    return [...memories, ...digests];
  }

  async saveMemoryEmbeddings(tenantId: string, rows: (Pick<MemoryEmbedItem, 'kind' | 'id' | 'userId'> & { vector: number[] })[], model: string): Promise<void> {
    if (rows.length === 0 || !(await this.hasMemoryVectors())) return;
    const pack = (kind: 'memory' | 'digest') => JSON.stringify(rows.filter((r) => r.kind === kind).map((r) => ({ id: r.id, user_id: r.userId, v: `[${r.vector.join(',')}]` })));
    await this.q(tenantId,
      `update memories m set embedding = t.v::vector, embedding_model = $2, embedded_at = now(), embed_after = null
         from jsonb_to_recordset($3::jsonb) as t(id text, user_id text, v text)
        where m.tenant_id = $1 and m.id = t.id and m.user_id = t.user_id`, [tenantId, model, pack('memory')]);
    await this.q(tenantId,
      `update conversation_digests d set embedding = t.v::vector, embedding_model = $2, embedded_at = now(), embed_after = null
         from jsonb_to_recordset($3::jsonb) as t(id text, user_id text, v text)
        where d.tenant_id = $1 and d.day = t.id and d.user_id = t.user_id`, [tenantId, model, pack('digest')]);
  }

  async failMemoryEmbeddings(tenantId: string, keys: Pick<MemoryEmbedItem, 'kind' | 'id' | 'userId'>[], retryAt: string): Promise<void> {
    if (keys.length === 0) return;
    const pack = (kind: 'memory' | 'digest') => JSON.stringify(keys.filter((k) => k.kind === kind).map((k) => ({ id: k.id, user_id: k.userId })));
    await this.q(tenantId,
      `update memories m set embed_attempts = m.embed_attempts + 1, embed_after = $2
         from jsonb_to_recordset($3::jsonb) as t(id text, user_id text) where m.tenant_id = $1 and m.id = t.id and m.user_id = t.user_id`,
      [tenantId, retryAt, pack('memory')]);
    await this.q(tenantId,
      `update conversation_digests d set embed_attempts = d.embed_attempts + 1, embed_after = $2
         from jsonb_to_recordset($3::jsonb) as t(id text, user_id text) where d.tenant_id = $1 and d.day = t.id and d.user_id = t.user_id`,
      [tenantId, retryAt, pack('digest')]);
  }

  async resetMemoryEmbeddings(tenantId: string, model: string, limit: number): Promise<number> {
    if (!(await this.hasMemoryVectors())) return 0;
    const m = await this.q<{ id: string }>(tenantId,
      `update memories set embedded_at = null, embedding_model = null, embed_attempts = 0, embed_after = null
        where tenant_id = $1 and id in (select id from memories where tenant_id = $1 and embedded_at is not null and embedding_model is distinct from $2 limit $3)
        returning id`, [tenantId, model, limit]);
    const d = await this.q<{ day: string }>(tenantId,
      `update conversation_digests set embedded_at = null, embedding_model = null, embed_attempts = 0, embed_after = null
        where tenant_id = $1 and (user_id, day) in (select user_id, day from conversation_digests where tenant_id = $1 and embedded_at is not null and embedding_model is distinct from $2 limit $3)
        returning day`, [tenantId, model, limit]);
    return m.length + d.length;
  }

  async searchMemoriesByMeaning(tenantId: string, userId: string, vector: number[], model: string, limit: number): Promise<{ id: string; similarity: number }[] | null> {
    if (!(await this.hasMemoryVectors())) return null;
    return this.q<{ id: string; similarity: number }>(tenantId,
      `select id, 1 - (embedding <=> $3::vector) as similarity from memories
        where tenant_id = $1 and user_id = $2 and status = 'active' and embedded_at is not null and embedding_model = $4
        order by embedding <=> $3::vector limit $5`, [tenantId, userId, `[${vector.join(',')}]`, model, limit]);
  }

  async searchDigestsByMeaning(tenantId: string, userId: string, vector: number[], model: string, limit: number): Promise<{ day: string; similarity: number }[] | null> {
    if (!(await this.hasMemoryVectors())) return null;
    return this.q<{ day: string; similarity: number }>(tenantId,
      `select day, 1 - (embedding <=> $3::vector) as similarity from conversation_digests
        where tenant_id = $1 and user_id = $2 and compartment is null and embedded_at is not null and embedding_model = $4
        order by embedding <=> $3::vector limit $5`, [tenantId, userId, `[${vector.join(',')}]`, model, limit]);
  }

  async confirmKnowledge(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `update knowledge_items set confirmations = confirmations + 1 where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async listCaseNotes(tenantId: string, userId: string, opts: { status?: 'open' | 'closed' | 'all'; limit?: number; offset?: number } = {}): Promise<CaseNote[]> {
    const status = opts.status ?? 'open';
    return this.q<CaseNote>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", title, state, next_step as "nextStep", due_on::text as "dueOn",
              status, last_day::text as "lastDay", mail_category_id as "mailCategoryId", mail_only as "mailOnly",
              created_at as "createdAt", updated_at as "updatedAt"
         from case_notes where tenant_id = $1 and user_id = $2 and ($3 = 'all' or status = $3)
        order by last_day desc, updated_at desc, id desc limit $4 offset $5`, [tenantId, userId, status, opts.limit ?? 200, Math.max(0, Math.floor(opts.offset ?? 0))]);
  }

  async countCaseNotes(tenantId: string, userId: string, status: 'open' | 'closed' | 'all' = 'open'): Promise<number> {
    const rows = await this.q<{ n: string }>(tenantId,
      `select count(*) as n from case_notes where tenant_id = $1 and user_id = $2 and ($3 = 'all' or status = $3)`,
      [tenantId, userId, status]);
    return Number(rows[0]?.n ?? 0);
  }

  async saveCaseNote(n: CaseNote): Promise<void> {
    await this.q(n.tenantId,
      `insert into case_notes (id, tenant_id, user_id, title, state, next_step, due_on, status, last_day, closed_at, created_at, updated_at, mail_category_id, mail_only)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9, case when $8 = 'closed' then $11::timestamptz else null end, $10, $11, $12, $13)
       on conflict (id) do update set title = excluded.title, state = excluded.state, next_step = excluded.next_step, due_on = excluded.due_on,
         status = excluded.status, last_day = excluded.last_day, updated_at = excluded.updated_at,
         mail_category_id = excluded.mail_category_id, mail_only = excluded.mail_only,
         closed_at = case when excluded.status = 'closed' then coalesce(case_notes.closed_at, excluded.updated_at) else null end
       where case_notes.tenant_id = excluded.tenant_id and case_notes.user_id = excluded.user_id`,
      [n.id, n.tenantId, n.userId, n.title, n.state, n.nextStep, n.dueOn, n.status, n.lastDay, n.createdAt, n.updatedAt, n.mailCategoryId ?? null, n.mailOnly ?? false]);
  }

  async deleteCaseNote(tenantId: string, userId: string, id: string): Promise<boolean> {
    return (await this.q<{ id: string }>(tenantId, `delete from case_notes where tenant_id = $1 and user_id = $2 and id = $3 returning id`, [tenantId, userId, id])).length > 0;
  }

  async closeIdleCaseNotes(tenantId: string, userId: string, before: string, at: string): Promise<number> {
    return (await this.q<{ id: string }>(tenantId,
      `update case_notes set status = 'closed', closed_at = $4, updated_at = $4
        where tenant_id = $1 and user_id = $2 and status = 'open' and last_day < $3::date returning id`, [tenantId, userId, before, at])).length;
  }

  async purgeClosedCaseNotes(tenantId: string, before: string): Promise<number> {
    return (await this.q<{ id: string }>(tenantId, `delete from case_notes where tenant_id = $1 and status = 'closed' and closed_at < $2 returning id`, [tenantId, before])).length;
  }

  async getCaseNoteRun(tenantId: string, userId: string): Promise<string | null> {
    const rows = await this.q<{ ranAt: Date | string }>(tenantId, `select ran_at as "ranAt" from case_note_runs where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    return rows[0] ? new Date(rows[0].ranAt).toISOString() : null;
  }

  async setCaseNoteRun(tenantId: string, userId: string, at: string): Promise<void> {
    await this.q(tenantId,
      `insert into case_note_runs (tenant_id, user_id, ran_at) values ($1,$2,$3) on conflict (tenant_id, user_id) do update set ran_at = excluded.ran_at`,
      [tenantId, userId, at]);
  }

  async getUserProfile(tenantId: string, userId: string): Promise<UserProfile | null> {
    const rows = await this.q<UserProfile>(tenantId,
      `select tenant_id as "tenantId", user_id as "userId", body, memory_count as "memoryCount", stale, used_mail as "usedMail", updated_at as "updatedAt"
         from user_profiles where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    const r = rows[0];
    return r ? { ...r, updatedAt: new Date(r.updatedAt).toISOString() } : null;
  }

  async saveUserProfile(p: UserProfile): Promise<void> {
    await this.q(p.tenantId,
      `insert into user_profiles (tenant_id, user_id, body, memory_count, stale, updated_at, used_mail) values ($1,$2,$3,$4,false,$5,$6)
       on conflict (tenant_id, user_id) do update set body = excluded.body, memory_count = excluded.memory_count, stale = false, updated_at = excluded.updated_at,
         used_mail = excluded.used_mail`,
      [p.tenantId, p.userId, p.body, p.memoryCount, p.updatedAt, p.usedMail ?? false]);
  }

  async markUserProfileStale(tenantId: string, userId: string): Promise<void> {
    await this.q(tenantId, `update user_profiles set stale = true where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
  }

  async deleteUserProfile(tenantId: string, userId: string): Promise<void> {
    await this.q(tenantId, `delete from user_profiles where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
  }

  async getUserSettings(tenantId: string, userId: string): Promise<UserSettings> {
    const rows = await this.q<Partial<Record<keyof UserSettings, unknown>>>(tenantId,
      `select profile, secretary, notifications, memory, menu, brief, onboarding, launcher, display from user_settings
        where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    const r = rows[0] ?? {};
    const d = DEFAULT_USER_SETTINGS;
    const n = (r.notifications ?? {}) as Partial<UserSettings['notifications']>;
    return {
      profile: { ...d.profile, ...(r.profile ?? {}) },
      secretary: { ...d.secretary, ...(r.secretary ?? {}) },
      notifications: {
        kinds: { ...d.notifications.kinds, ...(n.kinds ?? {}) },
        // 決めていない人（移行 197 の前に保存した空も含む）は既定の時間帯。`null` は「時間で控えない」（第10.16.5節）
        quietHours: n.quietHours === undefined ? { ...d.notifications.quietHours! } : n.quietHours,
        quietDaysOff: n.quietDaysOff ?? d.notifications.quietDaysOff,
        chatOff: Array.isArray(n.chatOff) ? n.chatOff.filter((k): k is string => typeof k === 'string') : [],
        channels: { ...d.notifications.channels, ...(n.channels ?? {}) },
      },
      memory: { ...d.memory, ...(r.memory ?? {}) },
      // アプリの一覧（移行 085。仕様書 第6.1.1.2節）
      launcher: { ...d.launcher, ...(r.launcher ?? {}) },
      menu: { ...d.menu, ...(r.menu ?? {}) },
      // 朝のブリーフの中身（移行 037。仕様書 第9.5.5.1.1節）
      brief: { ...d.brief, ...(r.brief ?? {}) },
      onboarding: { ...d.onboarding, ...(r.onboarding ?? {}) },
      // 文字の大きさ（移行 181。仕様書 第6.1節）。3 段の頃の値は近い段に読み替え、知らない値は既定に戻す
      display: { textSize: normalizeTextSize((r.display as { textSize?: unknown } | null)?.textSize) ?? d.display.textSize },
    };
  }

  async listSecretarySettings(tenantId: string): Promise<Map<string, UserSettings['secretary']>> {
    const rows = await this.q<{ userId: string; secretary: Partial<UserSettings['secretary']> | null }>(tenantId,
      `select user_id as "userId", secretary from user_settings where tenant_id = $1`, [tenantId]);
    return new Map(rows.map((r) => [r.userId, { ...DEFAULT_USER_SETTINGS.secretary, ...(r.secretary ?? {}) }]));
  }

  async saveUserSettings<K extends keyof UserSettings>(
    tenantId: string, userId: string, section: K, value: UserSettings[K],
  ): Promise<void> {
    const column = ({
      profile: 'profile', secretary: 'secretary', notifications: 'notifications', memory: 'memory',
      menu: 'menu', brief: 'brief', onboarding: 'onboarding', launcher: 'launcher', display: 'display',
    } as const)[section];
    await this.q(tenantId,
      `insert into user_settings (tenant_id, user_id, ${column}, updated_at)
       values ($1, $2, $3, now())
       on conflict (tenant_id, user_id) do update set ${column} = excluded.${column}, updated_at = now()`,
      [tenantId, userId, JSON.stringify(value)]);
  }

  async listSessions(tenantId: string, userId: string, now: Date): Promise<Session[]> {
    return this.q<Session>(tenantId,
      `select id, tenant_id as "tenantId", user_id as "userId", csrf_token as "csrfToken",
              provider, user_agent as "userAgent", created_at as "createdAt",
              last_seen_at as "lastSeenAt", expires_at as "expiresAt", revoked_at as "revokedAt"
         from sessions
        where tenant_id = $1 and user_id = $2 and revoked_at is null and expires_at > $3
        order by last_seen_at desc`,
      [tenantId, userId, now.toISOString()]);
  }

  async usageForUser(tenantId: string, userId: string, since: string) {
    const rows = await this.q<{ runs: number; costJpy: number }>(tenantId,
      `select count(*)::int as runs, coalesce(sum(r.cost_jpy), 0)::float8 as "costJpy"
         from runs r join jobs j on j.id = r.job_id
        where r.tenant_id = $1 and j.requested_by = $2 and r.started_at >= $3`,
      [tenantId, userId, since]);
    return rows[0] ?? { runs: 0, costJpy: 0 };
  }

  async listUserCompartments(tenantId: string, userId: string): Promise<string[]> {
    const rows = await this.q<{ name: string }>(tenantId,
      `select c.name from compartments c
        where c.tenant_id = $1 and c.enabled
          and (exists (select 1 from compartment_members m where m.compartment_id = c.id and m.user_id = $2)
            or exists (select 1 from compartment_groups g
                         join user_group_members gm on gm.group_id = g.group_id and gm.tenant_id = g.tenant_id
                        where g.compartment_id = c.id and g.tenant_id = $1 and gm.user_id = $2))
        order by c.name`,
      [tenantId, userId]);
    return rows.map((r) => r.name);
  }

  async createFile(f: StoredFile): Promise<void> {
    await this.q(f.tenantId,
      `insert into files (id, tenant_id, owner_user_id, name, kind, mime, size, sha256, origin,
                          run_id, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [f.id, f.tenantId, f.ownerUserId, f.name, f.kind, f.mime, f.size, f.sha256, f.origin,
       f.runId, f.createdAt]);
  }

  async getFile(tenantId: string, id: string): Promise<StoredFile | null> {
    const rows = await this.q<StoredFile>(tenantId,
      `select id, tenant_id as "tenantId", owner_user_id as "ownerUserId", name, kind, mime, size,
              sha256, origin, run_id as "runId", created_at as "createdAt"
         from files where tenant_id = $1 and id = $2`,
      [tenantId, id]);
    return rows[0] ?? null;
  }

  async replaceFileMeta(tenantId: string, id: string, m: Pick<StoredFile, 'name' | 'kind' | 'mime' | 'size' | 'sha256'>): Promise<void> {
    await this.q(tenantId,
      `update files set name = $3, kind = $4, mime = $5, size = $6, sha256 = $7 where tenant_id = $1 and id = $2`,
      [tenantId, id, m.name, m.kind, m.mime, m.size, m.sha256]);
  }

  async listStaleRecordings(tenantId: string, before: string): Promise<{ id: string; size: number }[]> {
    // 文字にしないまま残っている録音（第9.4.5節）。どの依頼の入力にも無く古いもの、
    // または入力にした依頼の実行がすべて終わったもの（失敗・取り消しで文字にならなかった）
    return this.q<{ id: string; size: number }>(tenantId,
      `select f.id, f.size from files f
        where f.tenant_id = $1 and f.kind in ('mp3', 'm4a', 'wav')
          and (
            (f.created_at < $2 and not exists (
              select 1 from jobs j, jsonb_each_text(j.input) e where j.tenant_id = f.tenant_id and e.value = f.id))
            or (exists (
              select 1 from jobs j, jsonb_each_text(j.input) e where j.tenant_id = f.tenant_id and e.value = f.id)
              and not exists (
                select 1 from jobs j join runs r on r.job_id = j.id and r.tenant_id = j.tenant_id, jsonb_each_text(j.input) e
                 where j.tenant_id = f.tenant_id and e.value = f.id
                   and r.status not in ('completed', 'failed', 'cancelled', 'expired')))
          )`,
      [tenantId, before]);
  }

  async deleteFile(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `delete from files where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async listRunsToPurge(tenantId: string, agentId: string, before: string, limit: number): Promise<{ runId: string; jobId: string; input: Record<string, unknown> }[]> {
    return this.q<{ runId: string; jobId: string; input: Record<string, unknown> }>(tenantId,
      `select r.id as "runId", j.id as "jobId", j.input from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where r.tenant_id = $1 and j.agent_id = $2 and r.started_at < $3 and r.contents_purged_at is null
        order by r.started_at limit $4`,
      [tenantId, agentId, before, limit]);
  }

  async listAskedRuns(tenantId: string, agentId: string, userId?: string): Promise<AskedRun[]> {
    const rows = await this.q<AskedRun>(tenantId,
      `select r.id as "runId", j.id as "jobId", j.requested_by as "requestedBy", coalesce(j.input->>'question', '') as question, r.status, r.started_at as "startedAt"
         from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where r.tenant_id = $1 and j.agent_id = $2 and ($3::text is null or j.requested_by = $3) and r.contents_purged_at is null
        order by r.started_at desc limit 20000`,
      [tenantId, agentId, userId ?? null]);
    return rows.map((r) => ({ ...r, startedAt: iso(r.startedAt)! }));
  }

  async purgeRunContents(tenantId: string, runId: string, jobId: string, at: string): Promise<string[]> {
    const removed = '{"removed":"保持期間を過ぎたため消しました"}';
    return this.inTenant(tenantId, async (client) => {
      const files = await client.query<{ id: string }>(`select id from files where tenant_id = $1 and run_id = $2`, [tenantId, runId]);
      await client.query(`update run_steps set input = null, output = $3::jsonb where run_id = $2 and run_id in (select id from runs where tenant_id = $1)`, [tenantId, runId, removed]);
      await client.query(`update approvals set present = '（保持期間を過ぎたため消しました）' where tenant_id = $1 and run_step_id in (select id from run_steps where run_id = $2)`, [tenantId, runId]);
      await client.query(`update notifications set body = '（保持期間を過ぎたため消しました）' where tenant_id = $1 and run_id = $2`, [tenantId, runId]);
      await client.query(`delete from artifacts where tenant_id = $1 and run_id = $2`, [tenantId, runId]);
      await client.query(`delete from files where tenant_id = $1 and run_id = $2`, [tenantId, runId]);
      await client.query(`update jobs set input = '{}'::jsonb where tenant_id = $1 and id = $2`, [tenantId, jobId]);
      await client.query(`update runs set contents_purged_at = $3 where tenant_id = $1 and id = $2`, [tenantId, runId, at]);
      return files.rows.map((f) => f.id);
    });
  }

  async removeRun(tenantId: string, userId: string, runId: string, at: string): Promise<string[]> {
    const removed = JSON.stringify({ removed: '本人が削除しました' });
    return this.inTenant(tenantId, async (client) => {
      const mine = await client.query(
        `update runs r set owner_removed_at = $4, contents_purged_at = coalesce(r.contents_purged_at, $4)
          where r.tenant_id = $1 and r.id = $3 and r.status in ('completed', 'failed', 'cancelled', 'expired') and r.owner_removed_at is null
            and exists (select 1 from jobs j where j.id = r.job_id and j.tenant_id = r.tenant_id and j.requested_by = $2)`, [tenantId, userId, runId, at]);
      if (!mine.rowCount) return [];
      await client.query(`update run_steps set input = null, output = $3::jsonb where run_id = $2 and run_id in (select id from runs where tenant_id = $1)`, [tenantId, runId, removed]);
      await client.query(`update notifications set body = '（削除しました）' where tenant_id = $1 and run_id = $2`, [tenantId, runId]);
      await client.query(`delete from artifacts where tenant_id = $1 and run_id = $2`, [tenantId, runId]);
      await client.query(`delete from briefs where tenant_id = $1 and run_id = $2`, [tenantId, runId]);
      // ほかの所で使っているファイル（書類・見積・発注・ナレッジ・コラムの写真・配信に添えたもの・別の依頼に渡したもの）は残す
      const files = await client.query<{ id: string }>(
        `delete from files f where f.tenant_id = $1 and f.run_id = $2
            and not exists (select 1 from quotes x where x.tenant_id = $1 and x.file_id = f.id)
            and not exists (select 1 from sales_documents x where x.tenant_id = $1 and x.file_id = f.id)
            and not exists (select 1 from inventory_orders x where x.tenant_id = $1 and x.file_id = f.id)
            and not exists (select 1 from library_items x where x.tenant_id = $1 and x.file_id = f.id)
            and not exists (select 1 from web_column_photos x where x.tenant_id = $1 and x.file_id = f.id)
            and not exists (select 1 from bulk_mails x where x.tenant_id = $1 and x.run_id = $2)
            and not exists (select 1 from deliveries x where x.tenant_id = $1 and x.run_id = $2)
            and not exists (select 1 from announcements x where x.tenant_id = $1 and x.run_id = $2)
            and not exists (select 1 from jobs j, jsonb_each_text(j.input) e where j.tenant_id = $1 and e.value = f.id and j.id <> (select job_id from runs where id = $2))
          returning f.id`, [tenantId, runId]);
      return files.rows.map((f) => f.id);
    });
  }

  async clearRemovedInputs(tenantId: string, before: string): Promise<number> {
    const rows = await this.q<{ id: string }>(tenantId,
      `update jobs j set input = '{}'::jsonb from runs r
        where j.tenant_id = $1 and r.tenant_id = $1 and r.job_id = j.id and r.owner_removed_at < $2 and j.input <> '{}'::jsonb returning j.id`, [tenantId, before]);
    return rows.length;
  }

  async listRunsToCompact(tenantId: string, before: string, limit: number): Promise<string[]> {
    const rows = await this.q<{ id: string }>(tenantId,
      `select id from runs where tenant_id = $1 and started_at < $2 and records_purged_at is null
          and status in ('completed', 'failed', 'cancelled', 'expired') order by started_at limit $3`, [tenantId, before, limit]);
    return rows.map((r) => r.id);
  }

  async compactRun(tenantId: string, runId: string, kept: RunStep[], removed: string[], at: string): Promise<void> {
    await this.inTenant(tenantId, async (client) => {
      const own = 'run_id = $2 and run_id in (select id from runs where tenant_id = $1)';
      for (const s of kept) await client.query(`update run_steps set input = null, output = $4 where ${own} and id = $3`, [tenantId, runId, s.id, s.output === null ? null : JSON.stringify(s.output)]);
      if (removed.length) await client.query(`delete from run_steps where ${own} and id = any($3::text[])`, [tenantId, runId, removed]);
      await client.query(`update runs set records_purged_at = $3 where tenant_id = $1 and id = $2`, [tenantId, runId, at]);
    });
  }

  async createScheduleRequest(r: ScheduleRequest): Promise<void> {
    await this.q(r.tenantId,
      `insert into schedule_requests (id, tenant_id, requested_by, run_id, title, duration_min, internal_attendees, external_attendees, candidates, thread_id, sent_at, status, chosen_index, reply_note, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [r.id, r.tenantId, r.requestedBy, r.runId, r.title, r.durationMin, r.internalAttendees, r.externalAttendees, JSON.stringify(r.candidates), r.threadId, r.sentAt, r.status, r.chosenIndex, r.replyNote, r.expiresAt]);
  }

  private scheduleSelect = `select id, tenant_id as "tenantId", requested_by as "requestedBy", run_id as "runId", title, duration_min as "durationMin",
      internal_attendees as "internalAttendees", external_attendees as "externalAttendees", candidates, thread_id as "threadId", sent_at as "sentAt",
      status, chosen_index as "chosenIndex", reply_note as "replyNote", expires_at as "expiresAt" from schedule_requests`;

  private toScheduleRequest(r: ScheduleRequest & { sentAt: string | Date; expiresAt: string | Date }): ScheduleRequest {
    return { ...r, sentAt: new Date(r.sentAt).toISOString(), expiresAt: new Date(r.expiresAt).toISOString() };
  }

  async getScheduleRequest(tenantId: string, id: string): Promise<ScheduleRequest | null> {
    const rows = await this.q<ScheduleRequest>(tenantId, `${this.scheduleSelect} where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? this.toScheduleRequest(rows[0]) : null;
  }

  async listWaitingScheduleRequests(tenantId: string): Promise<ScheduleRequest[]> {
    const rows = await this.q<ScheduleRequest>(tenantId, `${this.scheduleSelect} where tenant_id = $1 and status = 'waiting' order by sent_at`, [tenantId]);
    return rows.map((r) => this.toScheduleRequest(r));
  }

  async updateScheduleRequest(tenantId: string, id: string, patch: Partial<Pick<ScheduleRequest, 'status' | 'chosenIndex' | 'replyNote' | 'candidates'>>): Promise<void> {
    await this.q(tenantId,
      `update schedule_requests set status = coalesce($3, status), chosen_index = case when $4::boolean then $5 else chosen_index end,
              reply_note = case when $6::boolean then $7 else reply_note end, candidates = coalesce($8::jsonb, candidates), updated_at = now()
        where tenant_id = $1 and id = $2`,
      [tenantId, id, patch.status ?? null, 'chosenIndex' in patch, patch.chosenIndex ?? null, 'replyNote' in patch, patch.replyNote ?? null,
       patch.candidates ? JSON.stringify(patch.candidates) : null]);
  }

  async createQuote(q: QuoteRecord): Promise<void> {
    await this.q(q.tenantId,
      `insert into quotes (id, tenant_id, number, requested_by, run_id, to_name, items, subtotal, tax, total, valid_until, file_id, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [q.id, q.tenantId, q.number, q.requestedBy, q.runId, q.toName, JSON.stringify(q.items), q.subtotal, q.tax, q.total, q.validUntil, q.fileId, q.createdAt]);
  }

  async countQuotesOn(tenantId: string, day: string): Promise<number> {
    const rows = await this.q<{ n: number }>(tenantId,
      `select count(*)::int as n from quotes where tenant_id = $1 and number like $2`, [tenantId, `Q-${day}-%`]);
    return rows[0]?.n ?? 0;
  }

  async listQuotes(tenantId: string, q: { to?: string; limit?: number } = {}): Promise<QuoteRecord[]> {
    const rows = await this.q<QuoteRecord & { createdAt: string | Date; validUntil: string | Date | null; subtotal: string | number; tax: string | number; total: string | number }>(tenantId,
      `select id, tenant_id as "tenantId", number, requested_by as "requestedBy", run_id as "runId", to_name as "toName", items,
              subtotal, tax, total, valid_until as "validUntil", file_id as "fileId", created_at as "createdAt"
         from quotes where tenant_id = $1 and ($2 = '' or to_name ilike '%' || $2 || '%')
        order by created_at desc limit $3`,
      [tenantId, q.to ?? '', Math.min(Math.max(q.limit ?? 50, 1), 200)]);
    const day = (v: string | Date | null) => (v === null ? null : typeof v === 'string' ? v.slice(0, 10) : new Date(v.getTime() - v.getTimezoneOffset() * 60_000).toISOString().slice(0, 10));
    return rows.map((r) => ({ ...r, subtotal: Number(r.subtotal), tax: Number(r.tax), total: Number(r.total), validUntil: day(r.validUntil), createdAt: new Date(r.createdAt).toISOString() }));
  }

  async getChatDmSpace(tenantId: string, userId: string): Promise<string | null> {
    const rows = await this.q<{ space: string }>(tenantId, `select space from chat_dm_spaces where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    return rows[0]?.space ?? null;
  }

  async setChatDmSpace(tenantId: string, userId: string, space: string | null): Promise<void> {
    if (space === null) {
      await this.q(tenantId, `delete from chat_dm_spaces where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
      return;
    }
    await this.q(tenantId,
      `insert into chat_dm_spaces (tenant_id, user_id, space, updated_at) values ($1, $2, $3, now())
       on conflict (tenant_id, user_id) do update set space = excluded.space, updated_at = now()`,
      [tenantId, userId, space]);
  }

  private liveRecordingSelect = `select r.id, r.tenant_id as "tenantId", r.user_id as "userId", r.created_at as "createdAt", r.updated_at as "updatedAt",
              count(p.seq)::int as parts, coalesce(sum(p.size), 0)::bigint as bytes, coalesce(max(p.seq) + 1, 0)::int as "nextSeq"
         from live_recordings r left join live_recording_parts p on p.recording_id = r.id and p.tenant_id = r.tenant_id`;

  private toLiveRecording(r: LiveRecording & { createdAt: string | Date; updatedAt: string | Date; bytes: number | string }): LiveRecording {
    return { ...r, createdAt: new Date(r.createdAt).toISOString(), updatedAt: new Date(r.updatedAt).toISOString(), bytes: Number(r.bytes) };
  }

  async getLiveRecording(tenantId: string, userId: string): Promise<LiveRecording | null> {
    const rows = await this.q<LiveRecording>(tenantId,
      `${this.liveRecordingSelect} where r.tenant_id = $1 and r.user_id = $2 group by r.id`, [tenantId, userId]);
    return rows[0] ? this.toLiveRecording(rows[0]) : null;
  }

  async createLiveRecording(rec: { id: string; tenantId: string; userId: string; createdAt: string }): Promise<boolean> {
    const rows = await this.q<{ id: string }>(rec.tenantId,
      `insert into live_recordings (id, tenant_id, user_id, created_at, updated_at) values ($1, $2, $3, $4, $4)
       on conflict (tenant_id, user_id) do nothing returning id`,
      [rec.id, rec.tenantId, rec.userId, rec.createdAt]);
    return rows.length > 0;
  }

  async putLiveRecordingPart(tenantId: string, recordingId: string, seq: number, size: number, at: string): Promise<void> {
    await this.q(tenantId,
      `insert into live_recording_parts (recording_id, tenant_id, seq, size) values ($2, $1, $3, $4)
       on conflict (recording_id, seq) do update set size = excluded.size`,
      [tenantId, recordingId, seq, size]);
    await this.q(tenantId, `update live_recordings set updated_at = $3 where tenant_id = $1 and id = $2`, [tenantId, recordingId, at]);
  }

  async listLiveRecordingParts(tenantId: string, recordingId: string): Promise<{ seq: number; size: number }[]> {
    return this.q<{ seq: number; size: number }>(tenantId,
      `select seq, size from live_recording_parts where tenant_id = $1 and recording_id = $2 order by seq`, [tenantId, recordingId]);
  }

  async deleteLiveRecording(tenantId: string, recordingId: string): Promise<void> {
    await this.q(tenantId, `delete from live_recordings where tenant_id = $1 and id = $2`, [tenantId, recordingId]);
  }

  async listStaleLiveRecordings(tenantId: string, before: string): Promise<LiveRecording[]> {
    const rows = await this.q<LiveRecording>(tenantId,
      `${this.liveRecordingSelect} where r.tenant_id = $1 and r.updated_at < $2 group by r.id`, [tenantId, before]);
    return rows.map((r) => this.toLiveRecording(r));
  }

  async listActiveSessions(
    tenantId: string,
  ): Promise<{ userId: string; lastSeenAt: string; userAgent: string | null }[]> {
    return this.q<{ userId: string; lastSeenAt: string; userAgent: string | null }>(tenantId,
      `select distinct on (user_id)
              user_id as "userId", last_seen_at as "lastSeenAt", user_agent as "userAgent"
         from sessions
        where tenant_id = $1 and revoked_at is null and expires_at > now()
        order by user_id, last_seen_at desc`,
      [tenantId]);
  }

  async countActiveUsers(tenantId: string, since: Date): Promise<number> {
    const rows = await this.q<{ n: number }>(tenantId,
      `select count(distinct user_id)::int as n from sessions
        where tenant_id = $1 and revoked_at is null and expires_at > now() and last_seen_at >= $2`,
      [tenantId, since.toISOString()]);
    return rows[0]?.n ?? 0;
  }

  async listLiveRuns(tenantId: string, failedSince: string): Promise<{ run: Run; job: Job }[]> {
    const rows = await this.q<{ run: Run; job: Job }>(tenantId,
      `select json_build_object(
                'id', r.id, 'jobId', r.job_id, 'tenantId', r.tenant_id, 'status', r.status,
                'cursor', r.cursor, 'startedAt', r.started_at, 'endedAt', r.ended_at,
                'tokensUsed', r.tokens_used, 'costJpy', r.cost_jpy::float8,
                'savedMinutes', r.saved_minutes::float8, 'failureReason', r.failure_reason) as run,
              json_build_object(
                'id', j.id, 'tenantId', j.tenant_id, 'agentId', j.agent_id,
                'agentVersion', j.agent_version, 'requestedBy', j.requested_by,
                'origin', j.origin, 'input', '{}'::jsonb, 'createdAt', j.created_at, 'agentName', j.agent_name) as job
         from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where r.tenant_id = $1
          and (r.status in ('queued', 'running', 'awaiting_approval')
               or (r.status = 'failed' and r.started_at >= $2 and r.failure_dismissed_at is null))
        order by r.started_at desc limit 50`,
      [tenantId, failedSince]);
    return rows.map(({ run, job }) => ({
      run: { ...run, startedAt: iso(run.startedAt)!, endedAt: iso(run.endedAt) },
      job: { ...job, createdAt: iso(job.createdAt)! },
    }));
  }

  async dismissFailedRuns(tenantId: string, runIds: string[] | null, failedSince: string, userId: string): Promise<number> {
    if (runIds && !runIds.length) return 0;
    const rows = await this.q<{ id: string }>(tenantId,
      `update runs set failure_dismissed_at = now(), failure_dismissed_by = $3
        where tenant_id = $1 and status = 'failed' and failure_dismissed_at is null and started_at >= $2
          and ($4::text[] is null or id = any($4::text[]))
        returning id`,
      [tenantId, failedSince, userId, runIds]);
    return rows.length;
  }

  async runStats(tenantId: string, since: string): Promise<RunStatRow[]> {
    // 日本時間の日付と時刻で束ねる。画面の「今日」「時間帯」と一致させるため
    return this.q<RunStatRow>(tenantId,
      `select to_char(r.started_at at time zone 'Asia/Tokyo', 'YYYY-MM-DD') as day,
              extract(hour from r.started_at at time zone 'Asia/Tokyo')::int as hour,
              j.agent_id as "agentId", r.status,
              count(*)::int as runs,
              coalesce(sum(r.cost_jpy), 0)::float8 as "costJpy",
              coalesce(sum(r.tokens_used), 0)::int as tokens,
              coalesce(sum(r.saved_minutes), 0)::float8 as "savedMinutes",
              coalesce(sum(extract(epoch from (r.ended_at - r.started_at)))
                filter (where r.ended_at is not null), 0)::float8 as "durationSec"
         from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where r.tenant_id = $1 and r.started_at >= $2
        group by 1, 2, 3, 4`,
      [tenantId, since]);
  }

  async countAuditActions(tenantId: string, since: string, actions: string[]) {
    return this.q<{ action: string; targetId: string; n: number }>(tenantId,
      `select action, target_id as "targetId", count(*)::int as n from audit_events
        where tenant_id = $1 and occurred_at >= $2 and action = any($3)
        group by 1, 2`,
      [tenantId, since, actions]);
  }

  async listAuditSince(tenantId: string, actions: string[], limit: number): Promise<AuditEvent[]> {
    return this.q<AuditEvent>(tenantId,
      `select id, tenant_id as "tenantId", actor_type as "actorType", actor_id as "actorId", action,
              target_type as "targetType", target_id as "targetId", detail, occurred_at as "occurredAt"
         from audit_events where tenant_id = $1 and action = any($2)
        order by occurred_at desc limit $3`,
      [tenantId, actions, limit]);
  }

  async listAuditForTargets(tenantId: string, targetIds: string[], since: string, limit: number): Promise<AuditEvent[]> {
    if (!targetIds.length) return [];
    return this.q<AuditEvent>(tenantId,
      `select id, tenant_id as "tenantId", actor_type as "actorType", actor_id as "actorId", action,
              target_type as "targetType", target_id as "targetId", detail, occurred_at as "occurredAt"
         from audit_events where tenant_id = $1 and target_id = any($2) and occurred_at > $3
        order by occurred_at limit $4`,
      [tenantId, targetIds, since, limit]);
  }

  async countKnowledge(tenantId: string): Promise<number> {
    const rows = await this.q<{ n: number }>(tenantId,
      `select count(*)::int as n from knowledge_items where tenant_id = $1 and status = 'active'`, [tenantId]);
    return rows[0]?.n ?? 0;
  }

  async listInstalledExtensions(tenantId: string): Promise<InstalledExtension[]> {
    return this.q<InstalledExtension>(tenantId,
      `select tenant_id as "tenantId", extension_id as "extensionId", version,
              consented_permissions as "consentedPermissions", installed_by as "installedBy",
              installed_at as "installedAt", enabled, display_name as "displayName", icon_name as "iconName", guide
         from tenant_extensions where tenant_id = $1 order by installed_at`,
      [tenantId]);
  }

  async claimLookupDelivery(tenantId: string, runId: string): Promise<boolean> {
    // 記録できた側だけが伝える。二度伝えないための取り合いである
    const rows = await this.q<{ run_id: string }>(tenantId,
      `insert into lookup_deliveries (tenant_id, run_id) values ($1, $2)
       on conflict (tenant_id, run_id) do nothing
       returning run_id`,
      [tenantId, runId]);
    return rows.length > 0;
  }

  async getUserPhoto(tenantId: string, userId: string): Promise<UserPhoto | null> {
    // 本人が入れた画像を先に、無ければ Google の写真（第6.5.1.2節）
    const rows = await this.q<{ mime: UserPhoto['mime']; bytes: Buffer; fetchedAt: Date; source: UserPhoto['source'] }>(tenantId,
      `select mime, bytes, uploaded_at as "fetchedAt", 'upload' as source from user_uploaded_photos where tenant_id = $1 and user_id = $2
       union all
       select mime, bytes, fetched_at as "fetchedAt", 'google' as source from user_photos where tenant_id = $1 and user_id = $2`,
      [tenantId, userId]);
    const r = rows.find((x) => x.source === 'upload') ?? rows[0];
    return r ? { tenantId, userId, mime: r.mime, bytes: new Uint8Array(r.bytes), fetchedAt: new Date(r.fetchedAt).toISOString(), source: r.source } : null;
  }

  async listUserPhotoStamps(tenantId: string): Promise<Map<string, string>> {
    const rows = await this.q<{ userId: string; fetchedAt: Date; upload: boolean }>(tenantId,
      `select user_id as "userId", fetched_at as "fetchedAt", false as upload from user_photos where tenant_id = $1
       union all
       select user_id, uploaded_at, true from user_uploaded_photos where tenant_id = $1`, [tenantId]);
    // 本人が入れた画像があれば、その時刻を使う（入れ直したら画面が読み直す）
    const stamps = new Map<string, string>();
    for (const r of [...rows.filter((x) => !x.upload), ...rows.filter((x) => x.upload)]) stamps.set(r.userId, new Date(r.fetchedAt).toISOString());
    return stamps;
  }

  async saveUploadedUserPhoto(photo: Omit<UserPhoto, 'source'>): Promise<void> {
    // 1 人 1 枚。上書きして、古いものを残さない（第6.5.1.2節）
    await this.q(photo.tenantId,
      `insert into user_uploaded_photos (tenant_id, user_id, mime, bytes, uploaded_at) values ($1, $2, $3, $4, $5)
       on conflict (tenant_id, user_id) do update
         set mime = excluded.mime, bytes = excluded.bytes, uploaded_at = excluded.uploaded_at`,
      [photo.tenantId, photo.userId, photo.mime, Buffer.from(photo.bytes), photo.fetchedAt]);
  }

  async deleteUploadedUserPhoto(tenantId: string, userId: string): Promise<boolean> {
    const rows = await this.q<{ userId: string }>(tenantId,
      `delete from user_uploaded_photos where tenant_id = $1 and user_id = $2 returning user_id as "userId"`, [tenantId, userId]);
    return rows.length > 0;
  }

  async saveUserPhoto(photo: Omit<UserPhoto, 'source'>): Promise<void> {
    // 1 人 1 枚。上書きして、古い写真を残さない
    await this.q(photo.tenantId,
      `insert into user_photos (tenant_id, user_id, mime, bytes, fetched_at) values ($1, $2, $3, $4, $5)
       on conflict (tenant_id, user_id) do update
         set mime = excluded.mime, bytes = excluded.bytes, fetched_at = excluded.fetched_at`,
      [photo.tenantId, photo.userId, photo.mime, Buffer.from(photo.bytes), photo.fetchedAt]);
  }

  async listToldLookups(tenantId: string, runIds: string[]): Promise<string[]> {
    if (runIds.length === 0) return [];
    const rows = await this.q<{ runId: string }>(tenantId,
      `select run_id as "runId" from lookup_deliveries
        where tenant_id = $1 and run_id = any($2)`,
      [tenantId, runIds]);
    return rows.map((r) => r.runId);
  }

  async findActiveJobByInput(
    tenantId: string, userId: string, agentId: string, key: string, value: string,
  ): Promise<string | null> {
    const rows = await this.q<{ id: string }>(tenantId,
      `select r.id
         from runs r join jobs j on j.id = r.job_id and j.tenant_id = r.tenant_id
        where r.tenant_id = $1 and j.requested_by = $2 and j.agent_id = $3
          and j.input ->> $4 = $5
          and r.status in ('queued', 'running')
        order by r.started_at desc limit 1`,
      [tenantId, userId, agentId, key, value]);
    return rows[0]?.id ?? null;
  }

  async deleteLooseUploadsBefore(tenantId: string, before: string): Promise<string[]> {
    // どの依頼の入力にも現れないものだけを消す。1 つのファイルは複数の実行で使われうる。
    // **秘書のアバターに使っている画像も消さない**（仕様書 第10.10.5節）。依頼の入力には現れないが、
    // 秘書に渡しただけのファイルではない。替えて使わなくなれば、次の見回りで消える
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from files f
        where f.tenant_id = $1 and f.origin = 'upload' and f.run_id is null and f.created_at < $2
          and not exists (
            select 1 from jobs j, jsonb_each_text(j.input) e
             where j.tenant_id = f.tenant_id and e.value = f.id)
          and not exists (
            select 1 from user_settings s
             where s.tenant_id = f.tenant_id and s.secretary->>'avatar' = 'file:' || f.id)
          -- 会社のロゴと帳票のロゴに使っている画像も消さない（仕様書 第6.6.1節・第15.2.2節）
          and not exists (
            select 1 from tenant_settings t
             where t.tenant_id = f.tenant_id
               and (t.company->>'logoFileId' = f.id or t.invoice->>'logoFileId' = f.id
                 -- 受付係に使っている会社の絵（第56.31.2節）
                 or t.reception->>'imageFileId' = f.id))
        returning f.id`,
      [tenantId, before]);
    return rows.map((r) => r.id);
  }

  async listDisabledConnectorTools(tenantId: string): Promise<DisabledConnectorTool[]> {
    return this.q<DisabledConnectorTool>(tenantId,
      `select connector_id as "connectorId", tool_name as "toolName",
              disabled_by as "disabledBy", disabled_at as "disabledAt"
         from disabled_connector_tools where tenant_id = $1 order by connector_id, tool_name`,
      [tenantId]);
  }

  async listConnections(tenantId: string): Promise<TenantConnection[]> {
    const rows = await this.q<TenantConnection & { profile: TenantConnection['profile'] | null }>(tenantId,
      `select tenant_id as "tenantId", id, name, description, transport, url, auth, tools, origin,
              coalesce(send_policy, 'block') as "sendPolicy", profile,
              created_by as "createdBy", created_at as "createdAt", updated_at as "updatedAt"
         from tenant_connections where tenant_id = $1 order by id`,
      [tenantId]);
    // 説明の無い接続は profile を持たない形にする（第47.7節）
    return rows.map(({ profile, ...rest }) => (profile ? { ...rest, profile } : rest));
  }

  async saveConnection(c: TenantConnection): Promise<void> {
    await this.q(c.tenantId,
      `insert into tenant_connections (tenant_id, id, name, description, transport, url, auth, tools, origin, created_by, created_at, updated_at, send_policy, profile)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       on conflict (tenant_id, id) do update set
         name = excluded.name, description = excluded.description, transport = excluded.transport, url = excluded.url,
         auth = excluded.auth, tools = excluded.tools, origin = excluded.origin, updated_at = excluded.updated_at,
         send_policy = excluded.send_policy, profile = excluded.profile`,
      [c.tenantId, c.id, c.name, c.description, c.transport, c.url, JSON.stringify(c.auth), JSON.stringify(c.tools),
        c.origin, c.createdBy, c.createdAt, c.updatedAt, c.sendPolicy ?? 'block', c.profile ? JSON.stringify(c.profile) : null]);
  }

  async deleteConnection(tenantId: string, id: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      'delete from tenant_connections where tenant_id = $1 and id = $2 returning id', [tenantId, id]);
    return rows.length > 0;
  }

  async getConnectionSecret(tenantId: string, connectionId: string): Promise<ConnectionSecret | null> {
    const rows = await this.q<ConnectionSecret>(tenantId,
      `select tenant_id as "tenantId", connection_id as "connectionId", client_id as "clientId",
              client_secret_enc as "clientSecretEnc", api_key_enc as "apiKeyEnc", auto_registered as "autoRegistered",
              updated_by as "updatedBy", updated_at as "updatedAt"
         from connection_secrets where tenant_id = $1 and connection_id = $2`, [tenantId, connectionId]);
    return rows[0] ?? null;
  }

  async saveConnectionSecret(s: ConnectionSecret): Promise<void> {
    await this.q(s.tenantId,
      `insert into connection_secrets (tenant_id, connection_id, client_id, client_secret_enc, api_key_enc, auto_registered, updated_by, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (tenant_id, connection_id) do update set
         client_id = excluded.client_id, client_secret_enc = excluded.client_secret_enc, api_key_enc = excluded.api_key_enc,
         auto_registered = excluded.auto_registered, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      [s.tenantId, s.connectionId, s.clientId, s.clientSecretEnc, s.apiKeyEnc, s.autoRegistered ?? false, s.updatedBy, s.updatedAt]);
  }

  async getUserConnection(tenantId: string, userId: string, connectionId: string): Promise<UserConnection | null> {
    const rows = await this.q<UserConnection>(tenantId,
      `select ${USER_CONNECTION_COLUMNS} from user_connections where tenant_id = $1 and user_id = $2 and connection_id = $3`,
      [tenantId, userId, connectionId]);
    return rows[0] ?? null;
  }

  async listUserConnections(tenantId: string, filter: { userId?: string; connectionId?: string } = {}): Promise<UserConnection[]> {
    return this.q<UserConnection>(tenantId,
      `select ${USER_CONNECTION_COLUMNS} from user_connections
        where tenant_id = $1 and ($2::text is null or user_id = $2) and ($3::text is null or connection_id = $3)
        order by connected_at`,
      [tenantId, filter.userId ?? null, filter.connectionId ?? null]);
  }

  async saveUserConnection(c: UserConnection): Promise<void> {
    await this.q(c.tenantId,
      `insert into user_connections (tenant_id, user_id, connection_id, access_token_enc, refresh_token_enc, expires_at,
                                     scopes, account_label, client_id, connected_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (tenant_id, user_id, connection_id) do update set
         access_token_enc = excluded.access_token_enc, refresh_token_enc = excluded.refresh_token_enc,
         expires_at = excluded.expires_at, scopes = excluded.scopes, account_label = excluded.account_label,
         client_id = excluded.client_id, connected_at = excluded.connected_at, updated_at = excluded.updated_at`,
      [c.tenantId, c.userId, c.connectionId, c.accessTokenEnc, c.refreshTokenEnc, c.expiresAt, c.scopes,
        c.accountLabel, c.clientId, c.connectedAt, c.updatedAt]);
  }

  async deleteUserConnection(tenantId: string, userId: string, connectionId: string): Promise<boolean> {
    const rows = await this.q<{ user_id: string }>(tenantId,
      `delete from user_connections where tenant_id = $1 and user_id = $2 and connection_id = $3 returning user_id`,
      [tenantId, userId, connectionId]);
    return rows.length > 0;
  }

  async deleteUserConnectionsFor(tenantId: string, connectionId: string): Promise<number> {
    const rows = await this.q<{ user_id: string }>(tenantId,
      `delete from user_connections where tenant_id = $1 and connection_id = $2 returning user_id`, [tenantId, connectionId]);
    return rows.length;
  }

  async setConnectorToolEnabled(
    tenantId: string, connectorId: string, toolName: string, enabled: boolean, by: string,
  ): Promise<void> {
    // 止めたものだけを残す。有効に戻すことは、行を消すことである
    if (enabled) {
      await this.q(tenantId,
        `delete from disabled_connector_tools
          where tenant_id = $1 and connector_id = $2 and tool_name = $3`,
        [tenantId, connectorId, toolName]);
      return;
    }
    await this.q(tenantId,
      `insert into disabled_connector_tools (tenant_id, connector_id, tool_name, disabled_by)
       values ($1,$2,$3,$4)
       on conflict (tenant_id, connector_id, tool_name) do nothing`,
      [tenantId, connectorId, toolName, by]);
  }

  async installExtension(r: InstalledExtension): Promise<void> {
    await this.q(r.tenantId,
      `insert into tenant_extensions (tenant_id, extension_id, version, consented_permissions, installed_by, installed_at, enabled)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (tenant_id, extension_id) do update
         set version = excluded.version, consented_permissions = excluded.consented_permissions,
             installed_by = excluded.installed_by, installed_at = excluded.installed_at, enabled = excluded.enabled`,
      [r.tenantId, r.extensionId, r.version, JSON.stringify(r.consentedPermissions), r.installedBy, r.installedAt, r.enabled]);
  }

  async uninstallExtension(tenantId: string, extensionId: string): Promise<boolean> {
    const rows = await this.q<{ extension_id: string }>(tenantId,
      `delete from tenant_extensions where tenant_id = $1 and extension_id = $2 returning extension_id`,
      [tenantId, extensionId]);
    return rows.length > 0;
  }

  async getTenantCredential(tenantId: string, kind: CredentialKind): Promise<TenantCredential | null> {
    const rows = await this.q<TenantCredential>(tenantId,
      `select tenant_id as "tenantId", kind, secret_enc as "secretEnc", meta, updated_by as "updatedBy", updated_at as "updatedAt"
         from tenant_credentials where tenant_id = $1 and kind = $2`, [tenantId, kind]);
    return rows[0] ?? null;
  }

  async saveTenantCredential(c: TenantCredential): Promise<void> {
    await this.q(c.tenantId,
      `insert into tenant_credentials (tenant_id, kind, secret_enc, meta, updated_by, updated_at)
       values ($1,$2,$3,$4,$5,$6)
       on conflict (tenant_id, kind) do update
         set secret_enc = excluded.secret_enc, meta = excluded.meta, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      [c.tenantId, c.kind, c.secretEnc, JSON.stringify(c.meta), c.updatedBy, c.updatedAt]);
  }

  async deleteTenantCredential(tenantId: string, kind: CredentialKind): Promise<boolean> {
    const rows = await this.q<{ kind: string }>(tenantId,
      `delete from tenant_credentials where tenant_id = $1 and kind = $2 returning kind`, [tenantId, kind]);
    return rows.length > 0;
  }

  async getGoogleConnection(tenantId: string, userId: string): Promise<GoogleConnection | null> {
    const rows = await this.q<GoogleConnection>(tenantId,
      `select ${GOOGLE_CONNECTION_COLUMNS} from user_google_connections where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    return rows[0] ?? null;
  }

  async listGoogleConnections(tenantId: string): Promise<GoogleConnection[]> {
    return this.q<GoogleConnection>(tenantId,
      `select ${GOOGLE_CONNECTION_COLUMNS} from user_google_connections where tenant_id = $1 order by connected_at`, [tenantId]);
  }

  async saveGoogleConnection(c: GoogleConnection): Promise<void> {
    await this.q(c.tenantId,
      `insert into user_google_connections (tenant_id, user_id, refresh_token_enc, google_email, scopes, connected_at, checked_at)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (tenant_id, user_id) do update
         set refresh_token_enc = excluded.refresh_token_enc, google_email = excluded.google_email,
             scopes = excluded.scopes, connected_at = excluded.connected_at, checked_at = excluded.checked_at`,
      [c.tenantId, c.userId, c.refreshTokenEnc, c.googleEmail, c.scopes, c.connectedAt, c.checkedAt]);
  }

  async deleteGoogleConnection(tenantId: string, userId: string): Promise<boolean> {
    const rows = await this.q<{ user_id: string }>(tenantId,
      `delete from user_google_connections where tenant_id = $1 and user_id = $2 returning user_id`, [tenantId, userId]);
    return rows.length > 0;
  }

  async deleteGoogleConnectionIf(tenantId: string, userId: string, refreshTokenEnc: string): Promise<boolean> {
    const rows = await this.q<{ user_id: string }>(tenantId,
      `delete from user_google_connections where tenant_id = $1 and user_id = $2 and refresh_token_enc = $3 returning user_id`,
      [tenantId, userId, refreshTokenEnc]);
    return rows.length > 0;
  }

  async listCompartmentAssignments(tenantId: string): Promise<CompartmentAssignment[]> {
    const rows = await this.q<Omit<CompartmentAssignment, 'groups' | 'users'> & { groups: string[] | null; users: string[] | null }>(tenantId,
      `select c.id, c.name, c.description, c.enabled,
              (select array_agg(g.group_id order by g.group_id) from compartment_groups g
                where g.compartment_id = c.id and g.tenant_id = c.tenant_id) as groups,
              (select array_agg(m.user_id order by m.user_id) from compartment_members m
                where m.compartment_id = c.id) as users
         from compartments c where c.tenant_id = $1 order by c.name`,
      [tenantId]);
    return rows.map((r) => ({ ...r, groups: r.groups ?? [], users: r.users ?? [] }));
  }

  async createCompartment(c: { id: string; tenantId: string; name: string; description: string }): Promise<void> {
    await this.q(c.tenantId,
      `insert into compartments (id, tenant_id, name, description) values ($1,$2,$3,$4)`,
      [c.id, c.tenantId, c.name, c.description]);
  }

  async setCompartmentEnabled(tenantId: string, compartmentId: string, enabled: boolean): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `update compartments set enabled = $3 where tenant_id = $1 and id = $2 returning id`,
      [tenantId, compartmentId, enabled]);
    return rows.length > 0;
  }

  async deleteCompartment(tenantId: string, compartmentId: string): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `delete from compartments where tenant_id = $1 and id = $2 returning id`,
      [tenantId, compartmentId]);
    return rows.length > 0;
  }

  async countKnowledgeInCompartment(tenantId: string, compartment: string): Promise<number> {
    const rows = await this.q<{ n: number }>(tenantId,
      // 廃止した・しまった知識は数えない（区画を消すと、それらは誰の検索にも出ない。第11.11節）
      `select count(*)::int as n from knowledge_items where tenant_id = $1 and compartment = $2 and status = 'active'`,
      [tenantId, compartment]);
    return rows[0]?.n ?? 0;
  }

  async setCompartmentAssignment(
    tenantId: string, compartmentId: string, a: { groups: string[]; users: string[] }, assignedBy: string,
  ): Promise<void> {
    // 区画がこの会社のものかを先に確かめる。compartment_members は親の表を通じて RLS がかかる
    const own = await this.q<{ id: string }>(tenantId,
      `select id from compartments where tenant_id = $1 and id = $2`, [tenantId, compartmentId]);
    if (own.length === 0) return;
    await this.q(tenantId, `delete from compartment_groups where tenant_id = $1 and compartment_id = $2`, [tenantId, compartmentId]);
    await this.q(tenantId, `delete from compartment_members where compartment_id = $1`, [compartmentId]);
    if (a.groups.length > 0) {
      await this.q(tenantId,
        `insert into compartment_groups (tenant_id, compartment_id, group_id, assigned_by)
         select $1, $2, g.id, $4 from user_groups g where g.tenant_id = $1 and g.id = any($3::text[])`,
        [tenantId, compartmentId, a.groups, assignedBy]);
    }
    if (a.users.length > 0) {
      await this.q(tenantId,
        `insert into compartment_members (compartment_id, user_id, assigned_by)
         select $2, u.id, $4 from users u where u.tenant_id = $1 and u.id = any($3::text[])`,
        [tenantId, compartmentId, a.users, assignedBy]);
    }
  }

  async listGroups(tenantId: string): Promise<UserGroup[]> {
    const rows = await this.q<Omit<UserGroup, 'memberIds'> & { memberIds: string[] | null }>(tenantId,
      `select g.id, g.tenant_id as "tenantId", g.name, g.description, g.chat_space as "chatSpace",
              array_remove(array_agg(m.user_id order by m.user_id), null) as "memberIds"
         from user_groups g left join user_group_members m on m.group_id = g.id and m.tenant_id = g.tenant_id
        where g.tenant_id = $1
        group by g.id order by g.name`,
      [tenantId]);
    return rows.map((r) => ({ ...r, memberIds: r.memberIds ?? [] }));
  }

  async saveGroup(g: Omit<UserGroup, 'memberIds'>): Promise<void> {
    await this.q(g.tenantId,
      `insert into user_groups (id, tenant_id, name, description) values ($1,$2,$3,$4)
       on conflict (id) do update set name = excluded.name, description = excluded.description
       where user_groups.tenant_id = excluded.tenant_id`,
      [g.id, g.tenantId, g.name, g.description]);
  }

  async setGroupChatSpace(tenantId: string, groupId: string, link: GroupChatSpace | null): Promise<void> {
    await this.q(tenantId, `update user_groups set chat_space = $3 where tenant_id = $1 and id = $2`, [tenantId, groupId, link ? JSON.stringify(link) : null]);
  }

  async deleteGroup(tenantId: string, groupId: string): Promise<boolean> {
    return this.inTenant(tenantId, async (client) => {
      const res = await client.query(`delete from user_groups where tenant_id = $1 and id = $2`, [tenantId, groupId]);
      if (!res.rowCount) return false;
      // チーム記憶は、会社の全員に開かずにしまう（1 年は戻せる。第11.14.3節）
      await client.query(
        `update knowledge_items set status = 'archived', status_at = now(), status_reason = 'group' where tenant_id = $1 and group_id = $2 and status = 'active'`,
        [tenantId, groupId]);
      return true;
    });
  }

  async setGroupMembers(tenantId: string, groupId: string, userIds: string[]): Promise<void> {
    // 所属を丸ごと置き換える。同じテナントの利用者だけを入れる（RLS と users の絞り込みの両方で守る）
    await this.q(tenantId, `delete from user_group_members where tenant_id = $1 and group_id = $2`, [tenantId, groupId]);
    if (userIds.length === 0) return;
    await this.q(tenantId,
      `insert into user_group_members (tenant_id, group_id, user_id)
       select $1, $2, u.id from users u where u.tenant_id = $1 and u.id = any($3::text[])`,
      [tenantId, groupId, userIds]);
  }

  async listUserGroupIds(tenantId: string, userId: string): Promise<string[]> {
    const rows = await this.q<{ group_id: string }>(tenantId,
      `select group_id from user_group_members where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    return rows.map((r) => r.group_id);
  }

  async setExtensionEnabled(tenantId: string, extensionId: string, enabled: boolean): Promise<boolean> {
    const rows = await this.q<{ extension_id: string }>(tenantId,
      `update tenant_extensions set enabled = $3 where tenant_id = $1 and extension_id = $2 returning extension_id`,
      [tenantId, extensionId, enabled]);
    return rows.length > 0;
  }

  async setExtensionDisplayName(tenantId: string, extensionId: string, name: string | null): Promise<boolean> {
    const rows = await this.q<{ extension_id: string }>(tenantId,
      `update tenant_extensions set display_name = $3 where tenant_id = $1 and extension_id = $2 returning extension_id`,
      [tenantId, extensionId, name]);
    return rows.length > 0;
  }

  async setExtensionIconName(tenantId: string, extensionId: string, icon: string | null): Promise<boolean> {
    const rows = await this.q<{ extension_id: string }>(tenantId,
      `update tenant_extensions set icon_name = $3 where tenant_id = $1 and extension_id = $2 returning extension_id`,
      [tenantId, extensionId, icon]);
    return rows.length > 0;
  }

  async patchExtensionGuide(tenantId: string, extensionId: string, patch: CrewGuide): Promise<boolean> {
    const rows = await this.q<{ extension_id: string }>(tenantId,
      `update tenant_extensions set guide = coalesce(guide, '{}'::jsonb) || $3::jsonb where tenant_id = $1 and extension_id = $2 returning extension_id`,
      [tenantId, extensionId, JSON.stringify(patch)]);
    return rows.length > 0;
  }

  async listPrivateExtensions(tenantId: string): Promise<PrivateExtension[]> {
    return this.q<PrivateExtension>(tenantId,
      `select tenant_id as "tenantId", extension_id as "extensionId", version, files,
              size_bytes as "sizeBytes", imported_by as "importedBy", imported_at as "importedAt", source
         from tenant_extension_packages where tenant_id = $1 order by imported_at`,
      [tenantId]);
  }

  async savePrivateExtension(r: PrivateExtension): Promise<void> {
    await this.q(r.tenantId,
      `insert into tenant_extension_packages (tenant_id, extension_id, version, files, size_bytes, imported_by, imported_at, source)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (tenant_id, extension_id) do update
         set version = excluded.version, files = excluded.files, size_bytes = excluded.size_bytes,
             imported_by = excluded.imported_by, imported_at = excluded.imported_at,
             -- 出どころは、書かなければ前のまま（AI が直した版でも、コミュニティから来たことを残す。第54.7.2節）
             source = case when $9 then tenant_extension_packages.source else excluded.source end`,
      [r.tenantId, r.extensionId, r.version, JSON.stringify(r.files), r.sizeBytes, r.importedBy, r.importedAt,
        r.source ? JSON.stringify(r.source) : null, r.source === undefined]);
  }

  async deletePrivateExtension(tenantId: string, extensionId: string): Promise<boolean> {
    const rows = await this.q<{ extension_id: string }>(tenantId,
      `delete from tenant_extension_packages where tenant_id = $1 and extension_id = $2 returning extension_id`,
      [tenantId, extensionId]);
    return rows.length > 0;
  }
}

function iso(v: string | null): string | null {
  return v ? new Date(v).toISOString() : null;
}

/** 利用者ごとの接続の認可の列（仕様書 第12.11.6.3節）。 */
const USER_CONNECTION_COLUMNS = `tenant_id as "tenantId", user_id as "userId", connection_id as "connectionId",
  access_token_enc as "accessTokenEnc", refresh_token_enc as "refreshTokenEnc", expires_at as "expiresAt",
  scopes, account_label as "accountLabel", client_id as "clientId", connected_at as "connectedAt", updated_at as "updatedAt"`;

const GOOGLE_CONNECTION_COLUMNS = `tenant_id as "tenantId", user_id as "userId", refresh_token_enc as "refreshTokenEnc",
  google_email as "googleEmail", scopes, connected_at as "connectedAt", checked_at as "checkedAt"`;

/** 段取りの列（仕様書 第10.14節）。 */
const PLAN_COLUMNS = `id, tenant_id as "tenantId", user_id as "userId", request, context, status, question,
  report_run_id as "reportRunId", note, created_at as "createdAt", updated_at as "updatedAt", finished_at as "finishedAt"`;

/** 段取りの段の列。 */
const PLAN_STEP_COLUMNS = `id, tenant_id as "tenantId", plan_id as "planId", seq, agent_id as "agentId", purpose,
  depends_on as "dependsOn", status, run_id as "runId", attempts, asked, answer, note, updated_at as "updatedAt"`;

const SCHEDULE_COLUMNS = `id, tenant_id as "tenantId", user_id as "userId", agent_id as "agentId",
  agent_version as "agentVersion", input, rule, timezone, enabled, next_run_at as "nextRunAt",
  last_run_at as "lastRunAt", created_by as "createdBy", created_at as "createdAt", trigger`;
