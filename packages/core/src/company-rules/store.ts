/**
 * @file 会社の決まりづくりの置き場（仕様書 第63.13節）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * 下書き・知らせた記録・開いた日・見直しの記録を持つ。決めた決まりの本文は持たない（社内規程に置く。第11.11.2節）。
 */

import pg from 'pg';
import type { AnyCompanyRuleKind, CompanyRuleDraft, CompanyRuleNotice, CompanyRuleReviewRecord, CompanyRuleStatus } from '@m2office/shared';
import { createPool } from '../repository/pool.js';

/** 開いた記録。 */
export interface CompanyRuleRead {
  knowledgeId: string;
  version: number;
  userId: string;
  openedAt: string;
}

/** 会社の決まりづくりの置き場。どの操作も会社で絞る（不変則 I-2）。 */
export interface CompanyRuleStore {
  /** 下書き（新しい順）。 */
  drafts(tenantId: string, statuses: CompanyRuleStatus[]): Promise<CompanyRuleDraft[]>;
  draft(tenantId: string, id: string): Promise<CompanyRuleDraft | null>;
  /** 作りかけの下書き（決まりごとに 1 つ）。 */
  open(tenantId: string, kind: AnyCompanyRuleKind): Promise<CompanyRuleDraft | null>;
  /** 下書きを作る。同じ決まりの作りかけがあれば作らずに `false`。 */
  create(d: CompanyRuleDraft): Promise<boolean>;
  /** 下書きを保存する。 */
  save(d: CompanyRuleDraft): Promise<void>;
  addNotice(n: CompanyRuleNotice): Promise<void>;
  /** メールで知らせた人を、知らせた記録に足す。 */
  addMailed(tenantId: string, noticeId: string, employeeIds: string[]): Promise<void>;
  notice(tenantId: string, id: string): Promise<CompanyRuleNotice | null>;
  notices(tenantId: string): Promise<CompanyRuleNotice[]>;
  /** 開いた日を記録する（最初の 1 回だけ残す）。 */
  markRead(tenantId: string, r: CompanyRuleRead): Promise<void>;
  reads(tenantId: string): Promise<CompanyRuleRead[]>;
  /** 見直すとよいことの記録（中身は持たない。第63.19.7節）。 */
  reviews(tenantId: string): Promise<CompanyRuleReviewRecord[]>;
  /** 見直しの記録を足すか、書き換える。 */
  saveReview(r: CompanyRuleReviewRecord): Promise<void>;
}

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

interface DraftRow {
  id: string; tenant_id: string; kind: AnyCompanyRuleKind; status: CompanyRuleStatus; answers: CompanyRuleDraft['answers']; additions: CompanyRuleDraft['additions'];
  terms: CompanyRuleDraft['terms']; docs: CompanyRuleDraft['docs']; parts: CompanyRuleDraft['parts']; knowledge_id: string | null; knowledge_version: number | null;
  effective_from: string | null; created_by: string; created_at: unknown; updated_at: unknown; decided_by: string | null; decided_at: unknown;
  extra: CompanyRuleDraft['extra'];
}

const toDraft = (r: DraftRow): CompanyRuleDraft => ({
  id: r.id, tenantId: r.tenant_id, kind: r.kind, status: r.status, answers: r.answers, additions: r.additions, terms: r.terms, docs: r.docs, parts: r.parts,
  knowledgeId: r.knowledge_id, knowledgeVersion: r.knowledge_version, effectiveFrom: r.effective_from, createdBy: r.created_by,
  createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '', decidedBy: r.decided_by, decidedAt: iso(r.decided_at), extra: r.extra ?? {},
});

const toNotice = (r: Record<string, unknown>): CompanyRuleNotice => ({
  id: String(r['id']), tenantId: String(r['tenant_id']), knowledgeId: String(r['knowledge_id']), version: Number(r['version']), notifiedBy: String(r['notified_by']),
  notifiedAt: iso(r['notified_at']) ?? '', userIds: r['user_ids'] as string[], employeeIds: r['employee_ids'] as string[],
});

const COLUMNS = `id, tenant_id, kind, status, answers, additions, terms, docs, parts, knowledge_id, knowledge_version,
  to_char(effective_from, 'YYYY-MM-DD') as effective_from, created_by, created_at, updated_at, decided_by, decided_at, extra`;

/** PostgreSQL の置き場。問い合わせごとにトランザクションを張り、`app.tenant_id` を設定する（行単位の制限。移行 270〜273）。 */
export class PostgresCompanyRuleStore implements CompanyRuleStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'company-rules' });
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

  async drafts(tenantId: string, statuses: CompanyRuleStatus[]): Promise<CompanyRuleDraft[]> {
    return (await this.q<DraftRow>(tenantId,
      `select ${COLUMNS} from company_rule_drafts where tenant_id = $1 and status = any($2::text[]) order by updated_at desc limit 200`, [tenantId, statuses])).map(toDraft);
  }

  async draft(tenantId: string, id: string): Promise<CompanyRuleDraft | null> {
    const rows = await this.q<DraftRow>(tenantId, `select ${COLUMNS} from company_rule_drafts where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toDraft(rows[0]) : null;
  }

  async open(tenantId: string, kind: AnyCompanyRuleKind): Promise<CompanyRuleDraft | null> {
    const rows = await this.q<DraftRow>(tenantId,
      `select ${COLUMNS} from company_rule_drafts where tenant_id = $1 and kind = $2 and status in ('asking', 'draft')`, [tenantId, kind]);
    return rows[0] ? toDraft(rows[0]) : null;
  }

  async create(d: CompanyRuleDraft): Promise<boolean> {
    const rows = await this.q<{ id: string }>(d.tenantId,
      `insert into company_rule_drafts (id, tenant_id, kind, status, answers, additions, terms, docs, parts, knowledge_id, created_by, created_at, updated_at, extra)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict (tenant_id, kind) where status in ('asking', 'draft') do nothing returning id`,
      [d.id, d.tenantId, d.kind, d.status, JSON.stringify(d.answers), JSON.stringify(d.additions), JSON.stringify(d.terms), JSON.stringify(d.docs),
        JSON.stringify(d.parts), d.knowledgeId, d.createdBy, d.createdAt, d.updatedAt, JSON.stringify(d.extra)]);
    return rows.length > 0;
  }

  async save(d: CompanyRuleDraft): Promise<void> {
    await this.q(d.tenantId,
      `update company_rule_drafts set status = $3, answers = $4, additions = $5, terms = $6, docs = $7, parts = $8, knowledge_id = $9, knowledge_version = $10,
         effective_from = $11, updated_at = $12, decided_by = $13, decided_at = $14, extra = $15 where tenant_id = $1 and id = $2`,
      [d.tenantId, d.id, d.status, JSON.stringify(d.answers), JSON.stringify(d.additions), JSON.stringify(d.terms), JSON.stringify(d.docs), JSON.stringify(d.parts),
        d.knowledgeId, d.knowledgeVersion, d.effectiveFrom, d.updatedAt, d.decidedBy, d.decidedAt, JSON.stringify(d.extra)]);
  }

  async addNotice(n: CompanyRuleNotice): Promise<void> {
    await this.q(n.tenantId,
      `insert into company_rule_notices (id, tenant_id, knowledge_id, version, notified_by, notified_at, user_ids, employee_ids) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [n.id, n.tenantId, n.knowledgeId, n.version, n.notifiedBy, n.notifiedAt, n.userIds, n.employeeIds]);
  }

  async addMailed(tenantId: string, noticeId: string, employeeIds: string[]): Promise<void> {
    await this.q(tenantId,
      `update company_rule_notices set employee_ids = array(select distinct unnest(employee_ids || $3::text[])) where tenant_id = $1 and id = $2`,
      [tenantId, noticeId, employeeIds]);
  }

  async notice(tenantId: string, id: string): Promise<CompanyRuleNotice | null> {
    const rows = await this.q(tenantId, `select * from company_rule_notices where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toNotice(rows[0]) : null;
  }

  async notices(tenantId: string): Promise<CompanyRuleNotice[]> {
    return (await this.q(tenantId, `select * from company_rule_notices where tenant_id = $1 order by notified_at desc limit 200`, [tenantId])).map(toNotice);
  }

  async markRead(tenantId: string, r: CompanyRuleRead): Promise<void> {
    await this.q(tenantId,
      `insert into company_rule_reads (tenant_id, knowledge_id, version, user_id, opened_at) values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [tenantId, r.knowledgeId, r.version, r.userId, r.openedAt]);
  }

  async reads(tenantId: string): Promise<CompanyRuleRead[]> {
    return (await this.q(tenantId, `select knowledge_id, version, user_id, opened_at from company_rule_reads where tenant_id = $1`, [tenantId]))
      .map((r) => ({ knowledgeId: String(r['knowledge_id']), version: Number(r['version']), userId: String(r['user_id']), openedAt: iso(r['opened_at']) ?? '' }));
  }

  async reviews(tenantId: string): Promise<CompanyRuleReviewRecord[]> {
    return (await this.q(tenantId, `select * from company_rule_reviews where tenant_id = $1 order by found_at desc limit 500`, [tenantId])).map((r) => ({
      tenantId, key: String(r['key']), kind: r['kind'] as CompanyRuleReviewRecord['kind'], status: r['status'] as CompanyRuleReviewRecord['status'], foundAt: iso(r['found_at']) ?? '',
      notifiedAt: iso(r['notified_at']), remindedAt: iso(r['reminded_at']), closedBy: r['closed_by'] as string | null, closedAt: iso(r['closed_at']),
    }));
  }

  async saveReview(r: CompanyRuleReviewRecord): Promise<void> {
    await this.q(r.tenantId,
      `insert into company_rule_reviews (tenant_id, key, kind, status, found_at, notified_at, reminded_at, closed_by, closed_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (tenant_id, key) do update set status = excluded.status, notified_at = excluded.notified_at, reminded_at = excluded.reminded_at, closed_by = excluded.closed_by, closed_at = excluded.closed_at`,
      [r.tenantId, r.key, r.kind, r.status, r.foundAt, r.notifiedAt, r.remindedAt, r.closedBy, r.closedAt]);
  }
}

/** テスト用のメモリの置き場。 */
export class MemoryCompanyRuleStore implements CompanyRuleStore {
  private items: CompanyRuleDraft[] = [];
  private sent: CompanyRuleNotice[] = [];
  private opened: (CompanyRuleRead & { tenantId: string })[] = [];
  private found: CompanyRuleReviewRecord[] = [];
  private readonly copy = <T>(v: T): T => structuredClone(v);

  async drafts(tenantId: string, statuses: CompanyRuleStatus[]) {
    return this.copy(this.items.filter((d) => d.tenantId === tenantId && statuses.includes(d.status)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  }

  async draft(tenantId: string, id: string) {
    return this.copy(this.items.find((d) => d.tenantId === tenantId && d.id === id) ?? null);
  }

  async open(tenantId: string, kind: AnyCompanyRuleKind) {
    return this.copy(this.items.find((d) => d.tenantId === tenantId && d.kind === kind && ['asking', 'draft'].includes(d.status)) ?? null);
  }

  async create(d: CompanyRuleDraft) {
    if (await this.open(d.tenantId, d.kind)) return false;
    this.items.push(this.copy(d));
    return true;
  }

  async save(d: CompanyRuleDraft) {
    this.items = this.items.map((x) => (x.tenantId === d.tenantId && x.id === d.id ? this.copy(d) : x));
  }

  async addNotice(n: CompanyRuleNotice) {
    this.sent.unshift(this.copy(n));
  }

  async addMailed(tenantId: string, noticeId: string, employeeIds: string[]) {
    const n = this.sent.find((x) => x.tenantId === tenantId && x.id === noticeId);
    if (n) n.employeeIds = [...new Set([...n.employeeIds, ...employeeIds])];
  }

  async notice(tenantId: string, id: string) {
    return this.copy(this.sent.find((n) => n.tenantId === tenantId && n.id === id) ?? null);
  }

  async notices(tenantId: string) {
    return this.copy(this.sent.filter((n) => n.tenantId === tenantId));
  }

  async markRead(tenantId: string, r: CompanyRuleRead) {
    if (!this.opened.some((x) => x.tenantId === tenantId && x.knowledgeId === r.knowledgeId && x.version === r.version && x.userId === r.userId)) this.opened.push({ ...r, tenantId });
  }

  async reads(tenantId: string) {
    return this.opened.filter((r) => r.tenantId === tenantId).map(({ tenantId: _t, ...r }) => r);
  }

  async reviews(tenantId: string) {
    return this.copy(this.found.filter((r) => r.tenantId === tenantId));
  }

  async saveReview(r: CompanyRuleReviewRecord) {
    this.found = [...this.found.filter((x) => !(x.tenantId === r.tenantId && x.key === r.key)), this.copy(r)];
  }
}
