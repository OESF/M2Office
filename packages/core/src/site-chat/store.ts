/**
 * @file サイトのチャットの置き場（仕様書 第51.3節・第51.7節。移行 236）。
 *
 * 設定と状態・設定の前の版・よくある QA・会話の履歴を持つ。会話は個人の情報を伏せた形だけを持ち、誰かは持たない。
 * 公開の口はログインの無い人が鍵で開くので、鍵から会社を引くのだけは、鍵で 1 行だけ返す関数（`m2o_site_chat_by_key`）を使う。
 */

import type pg from 'pg';
import type { SiteChatConfig, SiteChatQa, SiteChatState, SiteChatVersion } from '@m2office/shared';
import { createPool } from '../repository/pool.js';

/** 鍵から引いた会社のチャット（発信元の印を作る秘密つき）。 */
export interface SiteChatKeyed extends SiteChatState {
  /** 発信元の印を作る会社ごとの秘密。 */
  ipSecret: string;
}

/** 会話 1 つ。 */
export interface SiteChatConversation {
  id: string;
  tenantId: string;
  /** 開いたページの URL のパス（問い合わせの文字列は持たない）。 */
  pagePath: string;
  termsVersion: number;
  consentedAt: string;
  /** 管理者が試したもの（数に入れない）。 */
  trial: boolean;
  startedAt: string;
  lastAt: string;
  /** この会話から作った問い合わせ（第51.13.1節）。作っていなければ null。 */
  inquiryId: string | null;
}

/** 期間の数（試しを除く。第51.13.1節「週の数」）。 */
export interface SiteChatPeriodStats {
  /** 質問のあった会話の数。 */
  conversations: number;
  /** 質問の数。 */
  questions: number;
  /** 答えられた質問の数。 */
  answered: number;
  /** 「解決した」を押した数。 */
  resolved: number;
  /** 「解決しない」を押した数。 */
  unresolved: number;
}

/** 往復 1 つ（伏せた形）。 */
export interface SiteChatTurn {
  id: string;
  tenantId: string;
  conversationId: string;
  seq: number;
  question: string;
  answer: string;
  qaIds: string[];
  links: { label: string; url: string }[];
  answered: boolean;
  /** 「解決した」（真）・「解決しない」（偽）・押していない（null）。 */
  resolved: boolean | null;
  /** 個人の情報を伏せたか。 */
  masked: boolean;
  trial: boolean;
  createdAt: string;
}

/** 履歴の一覧の絞り込み（第51.7.2節）。`unanswered` は答えられなかった往復のある会話、`unresolved` は「解決しない」のある会話。 */
export type SiteChatHistoryFilter = 'all' | 'unanswered' | 'unresolved';

/** 履歴の一覧の 1 行（会話 1 つ）。 */
export interface SiteChatConversationSummary extends SiteChatConversation {
  /** 往復の数。 */
  turns: number;
  /** 最初の質問（伏せた形）。 */
  firstQuestion: string;
  /** 答えられなかった往復の数。 */
  unanswered: number;
  /** 「解決した」の数。 */
  resolved: number;
  /** 「解決しない」の数。 */
  unresolved: number;
}

/** サイトのチャットの置き場。 */
export interface SiteChatStore {
  get(tenantId: string): Promise<SiteChatKeyed | null>;
  /** 鍵から引く（会社の境界を越える。ログインの無い人が使う）。 */
  byPublicKey(publicKey: string): Promise<SiteChatKeyed | null>;
  save(state: SiteChatKeyed): Promise<void>;
  addVersion(tenantId: string, v: SiteChatVersion): Promise<void>;
  versions(tenantId: string, limit: number): Promise<SiteChatVersion[]>;
  version(tenantId: string, version: number): Promise<SiteChatVersion | null>;
  listQa(tenantId: string): Promise<SiteChatQa[]>;
  saveQa(tenantId: string, qa: SiteChatQa): Promise<void>;
  removeQa(tenantId: string, id: string): Promise<boolean>;
  openConversation(c: SiteChatConversation): Promise<void>;
  conversation(tenantId: string, id: string): Promise<SiteChatConversation | null>;
  /** 往復を足し、会話の最後のやり取りの日時を進める。 */
  addTurn(t: SiteChatTurn): Promise<void>;
  turns(tenantId: string, conversationId: string): Promise<SiteChatTurn[]>;
  /** 「解決した」「解決しない」を残す。往復が無ければ偽。 */
  setResolved(tenantId: string, conversationId: string, turnId: string, resolved: boolean): Promise<boolean>;
  /** その日時からの往復の数（試しを除く）。 */
  countTurnsSince(tenantId: string, since: string): Promise<number>;
  /** 期間（`since` 以上 `until` 未満）の数（試しを除く）。 */
  stats(tenantId: string, since: string, until: string): Promise<SiteChatPeriodStats>;
  /**
   * 会話に、作った問い合わせを結ぶ。まだ結んでいないときだけ結ぶ（同じ会話は 1 件の問い合わせにしかしない）。
   *
   * @returns 結んだか（すでに結んであれば偽）
   */
  linkInquiry(tenantId: string, conversationId: string, inquiryId: string): Promise<boolean>;
  /** 管理者が消した AI の案の話題を覚える（同じ話題を 90 日は案にしない。第51.13.1節）。 */
  dismiss(tenantId: string, topic: string, at: string): Promise<void>;
  /** その日時より後に消した話題。 */
  dismissed(tenantId: string, since: string): Promise<string[]>;
  /**
   * 履歴の一覧（最後のやり取りの新しい順）。`before` より前（最後のやり取り）だけを返す。
   * 絞り込むときは試しを除く。往復の無い会話（規約に同意しただけ）は出さない。
   */
  listConversations(tenantId: string, opts: { filter: SiteChatHistoryFilter; before?: string; limit: number }): Promise<SiteChatConversationSummary[]>;
  /** 期間の往復（試しを除く。古い順。`limit` 件まで）。 */
  turnsBetween(tenantId: string, since: string, until: string, limit: number): Promise<SiteChatTurn[]>;
  /** 最後のやり取りがその日時より前の会話と、その日時より前の版（いまの版を除く）を消す。消した会話の数。 */
  purge(tenantId: string, before: string, currentVersion: number): Promise<number>;
  /** その日時より前に消した話題を忘れる。 */
  purgeDismissed(tenantId: string, before: string): Promise<void>;
  close(): Promise<void>;
}

const copy = <T>(v: T): T => structuredClone(v);

/** 記憶だけの置き場（自動テスト・見本）。 */
export class MemorySiteChatStore implements SiteChatStore {
  readonly states = new Map<string, SiteChatKeyed>();
  readonly history: (SiteChatVersion & { tenantId: string })[] = [];
  readonly qa: (SiteChatQa & { tenantId: string })[] = [];
  readonly conversations: SiteChatConversation[] = [];
  readonly turnRows: SiteChatTurn[] = [];

  async get(tenantId: string): Promise<SiteChatKeyed | null> {
    const s = this.states.get(tenantId);
    return s ? copy(s) : null;
  }

  async byPublicKey(publicKey: string): Promise<SiteChatKeyed | null> {
    for (const s of this.states.values()) if (s.publicKey === publicKey) return copy(s);
    return null;
  }

  async save(state: SiteChatKeyed): Promise<void> {
    this.states.set(state.tenantId, copy(state));
  }

  async addVersion(tenantId: string, v: SiteChatVersion): Promise<void> {
    this.history.push({ ...copy(v), tenantId });
  }

  async versions(tenantId: string, limit: number): Promise<SiteChatVersion[]> {
    return this.history.filter((v) => v.tenantId === tenantId).sort((a, b) => b.version - a.version).slice(0, limit).map(({ tenantId: _t, ...v }) => copy(v));
  }

  async version(tenantId: string, version: number): Promise<SiteChatVersion | null> {
    const v = this.history.find((x) => x.tenantId === tenantId && x.version === version);
    if (!v) return null;
    const { tenantId: _t, ...rest } = v;
    return copy(rest);
  }

  async listQa(tenantId: string): Promise<SiteChatQa[]> {
    return this.qa.filter((q) => q.tenantId === tenantId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(({ tenantId: _t, ...q }) => copy(q));
  }

  async saveQa(tenantId: string, qa: SiteChatQa): Promise<void> {
    const i = this.qa.findIndex((q) => q.tenantId === tenantId && q.id === qa.id);
    if (i >= 0) this.qa[i] = { ...copy(qa), tenantId };
    else this.qa.push({ ...copy(qa), tenantId });
  }

  async removeQa(tenantId: string, id: string): Promise<boolean> {
    const i = this.qa.findIndex((q) => q.tenantId === tenantId && q.id === id);
    if (i < 0) return false;
    this.qa.splice(i, 1);
    return true;
  }

  async openConversation(c: SiteChatConversation): Promise<void> {
    this.conversations.push(copy(c));
  }

  async conversation(tenantId: string, id: string): Promise<SiteChatConversation | null> {
    const c = this.conversations.find((x) => x.tenantId === tenantId && x.id === id);
    return c ? copy(c) : null;
  }

  async addTurn(t: SiteChatTurn): Promise<void> {
    this.turnRows.push(copy(t));
    const c = this.conversations.find((x) => x.tenantId === t.tenantId && x.id === t.conversationId);
    if (c) c.lastAt = t.createdAt;
  }

  async turns(tenantId: string, conversationId: string): Promise<SiteChatTurn[]> {
    return this.turnRows.filter((t) => t.tenantId === tenantId && t.conversationId === conversationId).sort((a, b) => a.seq - b.seq).map(copy);
  }

  async setResolved(tenantId: string, conversationId: string, turnId: string, resolved: boolean): Promise<boolean> {
    const t = this.turnRows.find((x) => x.tenantId === tenantId && x.conversationId === conversationId && x.id === turnId);
    if (!t) return false;
    t.resolved = resolved;
    return true;
  }

  async countTurnsSince(tenantId: string, since: string): Promise<number> {
    return this.turnRows.filter((t) => t.tenantId === tenantId && !t.trial && t.createdAt >= since).length;
  }

  async stats(tenantId: string, since: string, until: string): Promise<SiteChatPeriodStats> {
    const rows = this.turnRows.filter((t) => t.tenantId === tenantId && !t.trial && t.createdAt >= since && t.createdAt < until);
    return {
      conversations: new Set(rows.map((t) => t.conversationId)).size, questions: rows.length, answered: rows.filter((t) => t.answered).length,
      resolved: rows.filter((t) => t.resolved === true).length, unresolved: rows.filter((t) => t.resolved === false).length,
    };
  }

  async linkInquiry(tenantId: string, conversationId: string, inquiryId: string): Promise<boolean> {
    const c = this.conversations.find((x) => x.tenantId === tenantId && x.id === conversationId);
    if (!c || c.inquiryId) return false;
    c.inquiryId = inquiryId;
    return true;
  }

  readonly dismissedRows: { tenantId: string; topic: string; at: string }[] = [];

  async dismiss(tenantId: string, topic: string, at: string): Promise<void> {
    const i = this.dismissedRows.findIndex((d) => d.tenantId === tenantId && d.topic === topic);
    if (i >= 0) this.dismissedRows.splice(i, 1);
    this.dismissedRows.push({ tenantId, topic, at });
  }

  async dismissed(tenantId: string, since: string): Promise<string[]> {
    return this.dismissedRows.filter((d) => d.tenantId === tenantId && d.at > since).map((d) => d.topic);
  }

  async listConversations(tenantId: string, opts: { filter: SiteChatHistoryFilter; before?: string; limit: number }): Promise<SiteChatConversationSummary[]> {
    const out: SiteChatConversationSummary[] = [];
    const list = this.conversations.filter((c) => c.tenantId === tenantId && (!opts.before || c.lastAt < opts.before)).sort((a, b) => b.lastAt.localeCompare(a.lastAt) || b.id.localeCompare(a.id));
    for (const c of list) {
      const ts = this.turnRows.filter((t) => t.tenantId === tenantId && t.conversationId === c.id).sort((a, b) => a.seq - b.seq);
      if (!ts.length) continue;
      const s: SiteChatConversationSummary = {
        ...copy(c), turns: ts.length, firstQuestion: ts[0]!.question, unanswered: ts.filter((t) => !t.answered).length,
        resolved: ts.filter((t) => t.resolved === true).length, unresolved: ts.filter((t) => t.resolved === false).length,
      };
      if (opts.filter !== 'all' && (c.trial || (opts.filter === 'unanswered' ? s.unanswered === 0 : s.unresolved === 0))) continue;
      out.push(s);
      if (out.length >= opts.limit) break;
    }
    return out;
  }

  async turnsBetween(tenantId: string, since: string, until: string, limit: number): Promise<SiteChatTurn[]> {
    return this.turnRows.filter((t) => t.tenantId === tenantId && !t.trial && t.createdAt >= since && t.createdAt < until)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, limit).map(copy);
  }

  async purge(tenantId: string, before: string, currentVersion: number): Promise<number> {
    const gone = new Set(this.conversations.filter((c) => c.tenantId === tenantId && c.lastAt < before).map((c) => c.id));
    this.conversations.splice(0, this.conversations.length, ...this.conversations.filter((c) => !gone.has(c.id)));
    this.turnRows.splice(0, this.turnRows.length, ...this.turnRows.filter((t) => !gone.has(t.conversationId)));
    this.history.splice(0, this.history.length, ...this.history.filter((v) => !(v.tenantId === tenantId && v.savedAt < before && v.version !== currentVersion)));
    return gone.size;
  }

  async purgeDismissed(tenantId: string, before: string): Promise<void> {
    this.dismissedRows.splice(0, this.dismissedRows.length, ...this.dismissedRows.filter((d) => !(d.tenantId === tenantId && d.at < before)));
  }

  async close(): Promise<void> {}
}

interface StateRow {
  tenant_id: string; status: SiteChatState['status']; version: number; config: SiteChatConfig; public_key: string | null; ip_secret: string;
  started_by: string | null; started_at: Date | string | null; updated_at: Date | string;
}

interface QaRow { id: string; question: string; answer: string; origin: SiteChatQa['origin']; checked: boolean; asked: number | null; created_at: Date | string; updated_at: Date | string }

interface ConversationRow {
  id: string; tenant_id: string; page_path: string; terms_version: number; consented_at: Date | string; trial: boolean; started_at: Date | string; last_at: Date | string;
  inquiry_id: string | null;
}

interface TurnRow {
  id: string; tenant_id: string; conversation_id: string; seq: number; question: string; answer: string; qa_ids: string[]; links: { label: string; url: string }[];
  answered: boolean; resolved: boolean | null; masked: boolean; trial: boolean; created_at: Date | string;
}

const iso = (v: Date | string) => new Date(v).toISOString();

/** PostgreSQL の置き場（`site_chat_*`。移行 236）。 */
export class PostgresSiteChatStore implements SiteChatStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 3, name: 'site-chat' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<{ rows: T[]; count: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const r = await client.query<T>(text, params as never[]);
      await client.query('commit');
      return { rows: r.rows, count: r.rowCount ?? 0 };
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private static state(r: StateRow): SiteChatKeyed {
    return {
      tenantId: r.tenant_id, status: r.status, version: r.version, config: r.config, publicKey: r.public_key, ipSecret: r.ip_secret,
      startedBy: r.started_by, startedAt: r.started_at ? iso(r.started_at) : null, updatedAt: iso(r.updated_at),
    };
  }

  async get(tenantId: string): Promise<SiteChatKeyed | null> {
    const { rows } = await this.q<StateRow>(tenantId, `select * from site_chat_settings where tenant_id = $1`, [tenantId]);
    return rows[0] ? PostgresSiteChatStore.state(rows[0]) : null;
  }

  async byPublicKey(publicKey: string): Promise<SiteChatKeyed | null> {
    // 会社の判定より前に呼ぶ。鍵で 1 行だけ返す関数を使う（移行 236）
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query<StateRow>('select * from m2o_site_chat_by_key($1)', [publicKey]);
      return rows[0] ? PostgresSiteChatStore.state(rows[0]) : null;
    } finally {
      client.release();
    }
  }

  async save(s: SiteChatKeyed): Promise<void> {
    await this.q(s.tenantId,
      `insert into site_chat_settings (tenant_id, status, version, config, public_key, ip_secret, started_by, started_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (tenant_id) do update set status = excluded.status, version = excluded.version, config = excluded.config, public_key = excluded.public_key,
         ip_secret = excluded.ip_secret, started_by = excluded.started_by, started_at = excluded.started_at, updated_at = excluded.updated_at`,
      [s.tenantId, s.status, s.version, JSON.stringify(s.config), s.publicKey, s.ipSecret, s.startedBy, s.startedAt, s.updatedAt]);
  }

  async addVersion(tenantId: string, v: SiteChatVersion): Promise<void> {
    await this.q(tenantId,
      `insert into site_chat_versions (tenant_id, version, config, saved_by, saved_at) values ($1, $2, $3, $4, $5) on conflict (tenant_id, version) do nothing`,
      [tenantId, v.version, JSON.stringify(v.config), v.savedBy, v.savedAt]);
  }

  async versions(tenantId: string, limit: number): Promise<SiteChatVersion[]> {
    const { rows } = await this.q<{ version: number; config: SiteChatConfig; saved_by: string; saved_at: Date | string }>(tenantId,
      `select version, config, saved_by, saved_at from site_chat_versions where tenant_id = $1 order by version desc limit $2`, [tenantId, limit]);
    return rows.map((r) => ({ version: r.version, config: r.config, savedBy: r.saved_by, savedAt: iso(r.saved_at) }));
  }

  async version(tenantId: string, version: number): Promise<SiteChatVersion | null> {
    const { rows } = await this.q<{ version: number; config: SiteChatConfig; saved_by: string; saved_at: Date | string }>(tenantId,
      `select version, config, saved_by, saved_at from site_chat_versions where tenant_id = $1 and version = $2`, [tenantId, version]);
    const r = rows[0];
    return r ? { version: r.version, config: r.config, savedBy: r.saved_by, savedAt: iso(r.saved_at) } : null;
  }

  async listQa(tenantId: string): Promise<SiteChatQa[]> {
    const { rows } = await this.q<QaRow>(tenantId, `select * from site_chat_qa where tenant_id = $1 order by created_at, id`, [tenantId]);
    return rows.map((r) => ({
      id: r.id, question: r.question, answer: r.answer, origin: r.origin, checked: r.checked, asked: r.asked ?? null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    }));
  }

  async saveQa(tenantId: string, qa: SiteChatQa): Promise<void> {
    await this.q(tenantId,
      `insert into site_chat_qa (id, tenant_id, question, answer, origin, checked, asked, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (id) do update set question = excluded.question, answer = excluded.answer, origin = excluded.origin, checked = excluded.checked,
         asked = excluded.asked, updated_at = excluded.updated_at
       where site_chat_qa.tenant_id = excluded.tenant_id`,
      [qa.id, tenantId, qa.question, qa.answer, qa.origin, qa.checked, qa.asked ?? null, qa.createdAt, qa.updatedAt]);
  }

  async removeQa(tenantId: string, id: string): Promise<boolean> {
    const { count } = await this.q(tenantId, `delete from site_chat_qa where tenant_id = $1 and id = $2`, [tenantId, id]);
    return count > 0;
  }

  async openConversation(c: SiteChatConversation): Promise<void> {
    await this.q(c.tenantId,
      `insert into site_chat_conversations (id, tenant_id, page_path, terms_version, consented_at, trial, started_at, last_at) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [c.id, c.tenantId, c.pagePath, c.termsVersion, c.consentedAt, c.trial, c.startedAt, c.lastAt]);
  }

  async conversation(tenantId: string, id: string): Promise<SiteChatConversation | null> {
    const { rows } = await this.q<ConversationRow>(tenantId, `select * from site_chat_conversations where tenant_id = $1 and id = $2`, [tenantId, id]);
    const r = rows[0];
    return r ? {
      id: r.id, tenantId: r.tenant_id, pagePath: r.page_path, termsVersion: r.terms_version, consentedAt: iso(r.consented_at), trial: r.trial,
      startedAt: iso(r.started_at), lastAt: iso(r.last_at), inquiryId: r.inquiry_id ?? null,
    } : null;
  }

  async addTurn(t: SiteChatTurn): Promise<void> {
    await this.q(t.tenantId,
      `with ins as (
         insert into site_chat_turns (id, tenant_id, conversation_id, seq, question, answer, qa_ids, links, answered, resolved, masked, trial, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning conversation_id, created_at)
       update site_chat_conversations set last_at = (select created_at from ins) where tenant_id = $2 and id = (select conversation_id from ins)`,
      [t.id, t.tenantId, t.conversationId, t.seq, t.question, t.answer, t.qaIds, JSON.stringify(t.links), t.answered, t.resolved, t.masked, t.trial, t.createdAt]);
  }

  private static turn(r: TurnRow): SiteChatTurn {
    return {
      id: r.id, tenantId: r.tenant_id, conversationId: r.conversation_id, seq: r.seq, question: r.question, answer: r.answer, qaIds: r.qa_ids, links: r.links,
      answered: r.answered, resolved: r.resolved, masked: r.masked, trial: r.trial, createdAt: iso(r.created_at),
    };
  }

  async turns(tenantId: string, conversationId: string): Promise<SiteChatTurn[]> {
    const { rows } = await this.q<TurnRow>(tenantId, `select * from site_chat_turns where tenant_id = $1 and conversation_id = $2 order by seq`, [tenantId, conversationId]);
    return rows.map(PostgresSiteChatStore.turn);
  }

  async listConversations(tenantId: string, opts: { filter: SiteChatHistoryFilter; before?: string; limit: number }): Promise<SiteChatConversationSummary[]> {
    const having = opts.filter === 'unanswered' ? 'and not c.trial and count(*) filter (where not t.answered) > 0'
      : opts.filter === 'unresolved' ? 'and not c.trial and count(*) filter (where t.resolved = false) > 0' : '';
    const { rows } = await this.q<ConversationRow & { turns: string; first_question: string; unanswered: string; resolved: string; unresolved: string }>(tenantId,
      `select c.*, count(*) as turns, (array_agg(t.question order by t.seq))[1] as first_question,
              count(*) filter (where not t.answered) as unanswered, count(*) filter (where t.resolved = true) as resolved,
              count(*) filter (where t.resolved = false) as unresolved
         from site_chat_conversations c join site_chat_turns t on t.tenant_id = c.tenant_id and t.conversation_id = c.id
        where c.tenant_id = $1 and ($2::timestamptz is null or c.last_at < $2)
        group by c.id having true ${having}
        order by c.last_at desc, c.id desc limit $3`,
      [tenantId, opts.before ?? null, opts.limit]);
    return rows.map((r) => ({
      id: r.id, tenantId: r.tenant_id, pagePath: r.page_path, termsVersion: r.terms_version, consentedAt: iso(r.consented_at), trial: r.trial,
      startedAt: iso(r.started_at), lastAt: iso(r.last_at), inquiryId: r.inquiry_id ?? null, turns: Number(r.turns), firstQuestion: r.first_question,
      unanswered: Number(r.unanswered), resolved: Number(r.resolved), unresolved: Number(r.unresolved),
    }));
  }

  async turnsBetween(tenantId: string, since: string, until: string, limit: number): Promise<SiteChatTurn[]> {
    const { rows } = await this.q<TurnRow>(tenantId,
      `select * from site_chat_turns where tenant_id = $1 and not trial and created_at >= $2 and created_at < $3 order by created_at limit $4`, [tenantId, since, until, limit]);
    return rows.map(PostgresSiteChatStore.turn);
  }

  async setResolved(tenantId: string, conversationId: string, turnId: string, resolved: boolean): Promise<boolean> {
    const { count } = await this.q(tenantId, `update site_chat_turns set resolved = $4 where tenant_id = $1 and conversation_id = $2 and id = $3`, [tenantId, conversationId, turnId, resolved]);
    return count > 0;
  }

  async countTurnsSince(tenantId: string, since: string): Promise<number> {
    const { rows } = await this.q<{ n: string }>(tenantId, `select count(*) as n from site_chat_turns where tenant_id = $1 and not trial and created_at >= $2`, [tenantId, since]);
    return Number(rows[0]?.n ?? 0);
  }

  async stats(tenantId: string, since: string, until: string): Promise<SiteChatPeriodStats> {
    const { rows } = await this.q<{ conversations: string; questions: string; answered: string; resolved: string; unresolved: string }>(tenantId,
      `select count(distinct conversation_id) as conversations, count(*) as questions, count(*) filter (where answered) as answered,
              count(*) filter (where resolved = true) as resolved, count(*) filter (where resolved = false) as unresolved
         from site_chat_turns where tenant_id = $1 and not trial and created_at >= $2 and created_at < $3`, [tenantId, since, until]);
    const r = rows[0];
    return {
      conversations: Number(r?.conversations ?? 0), questions: Number(r?.questions ?? 0), answered: Number(r?.answered ?? 0),
      resolved: Number(r?.resolved ?? 0), unresolved: Number(r?.unresolved ?? 0),
    };
  }

  async dismiss(tenantId: string, topic: string, at: string): Promise<void> {
    await this.q(tenantId,
      `insert into site_chat_dismissed (tenant_id, topic, dismissed_at) values ($1, $2, $3) on conflict (tenant_id, topic) do update set dismissed_at = excluded.dismissed_at`,
      [tenantId, topic.slice(0, 500), at]);
  }

  async dismissed(tenantId: string, since: string): Promise<string[]> {
    const { rows } = await this.q<{ topic: string }>(tenantId,
      `select topic from site_chat_dismissed where tenant_id = $1 and dismissed_at > $2 order by dismissed_at desc limit 200`, [tenantId, since]);
    return rows.map((r) => r.topic);
  }

  async purgeDismissed(tenantId: string, before: string): Promise<void> {
    await this.q(tenantId, `delete from site_chat_dismissed where tenant_id = $1 and dismissed_at < $2`, [tenantId, before]);
  }

  async linkInquiry(tenantId: string, conversationId: string, inquiryId: string): Promise<boolean> {
    const { count } = await this.q(tenantId,
      `update site_chat_conversations set inquiry_id = $3 where tenant_id = $1 and id = $2 and inquiry_id is null`, [tenantId, conversationId, inquiryId]);
    return count > 0;
  }

  async purge(tenantId: string, before: string, currentVersion: number): Promise<number> {
    const { count } = await this.q(tenantId, `delete from site_chat_conversations where tenant_id = $1 and last_at < $2`, [tenantId, before]);
    await this.q(tenantId, `delete from site_chat_versions where tenant_id = $1 and saved_at < $2 and version <> $3`, [tenantId, before, currentVersion]);
    return count;
  }
}
