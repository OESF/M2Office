/**
 * @file AI のための Google のつなぎの、準備・切り替え・許可の役（仕様書 第14.3.6.3節・第14.3.6.4節・第14.3.6.9節）。
 *
 * 会社の AI 用のクライアントと利用者の許可を預かり、準備がそろったかを確かめ、管理者の操作で切り替える。
 * 組み立て（{@link buildGoogleAgent}）は API とワーカーで同じものを使う。
 */

import { randomUUID } from 'node:crypto';
import { GoogleTokenSource, type GoogleGrantSource } from '../../connectors/google/http.js';
import { GoogleMcpConnector } from '../../connectors/google/mcp.js';
import type { ConnectorPrincipal, WorkspaceConnector } from '../../connectors/types.js';
import { ConnectorUnavailableError } from '../../connectors/types.js';
import type { Deployment } from '../../llm/policy.js';
import type { Logger } from '../../log/logger.js';
import type { Repository } from '../../repository/types.js';
import type { SecretBox } from '../../secrets/box.js';
import { MAILBOX_AGENT_KIND, type MailboxAgent } from '../../inquiries/mailbox.js';
import { McpMailbox } from '../../inquiries/mailbox-mcp.js';
import { GOOGLE_OAUTH_ENDPOINTS, revokeGoogleToken, type GoogleOAuthEndpoints } from '../oauth.js';
import { usageDayOf, type GoogleUsageProduct, type GoogleUsageStore } from '../usage.js';
import { GoogleMcpClient } from './client.js';
import { GoogleQuestionError } from './errors.js';
import { GoogleMcpUsageMeter } from './meter.js';
import { GOOGLE_AGENT_SCOPES, GOOGLE_MCP_COMPLETE, GOOGLE_MCP_PRODUCTS, GOOGLE_MCP_PRODUCT_LIST, INQUIRY_MAILBOX_USER, pacificDayOf, type GoogleMcpProduct } from './products.js';
import { GooglePatrol, mailPace, type PatrolPace } from './patrol.js';
import { GoogleQuestions } from './questions.js';
import { GoogleAgentRoutes } from './routing.js';
import { PostgresGoogleAgentStore, type GoogleAgentChecks, type GoogleAgentGrant, type GoogleAgentLink, type GoogleAgentState, type GoogleAgentStore } from './store.js';

/** 試すために、作りかけの切り替えを開けているか（環境変数 `GOOGLE_AGENT_MCP=preview`）。 */
export function googleAgentPreview(env: Record<string, string | undefined>): boolean {
  return env['GOOGLE_AGENT_MCP']?.trim() === 'preview';
}

/** AI のための許可の出どころ（トークンの取り直しに使う）。 */
export function googleAgentGrants(store: GoogleAgentStore, repo: Repository): GoogleGrantSource {
  return {
    grant: async (p) => {
      if (p.userId !== INQUIRY_MAILBOX_USER) return store.grant(p.tenantId, p.userId);
      const enc = (await repo.getTenantCredential(p.tenantId, MAILBOX_AGENT_KIND))?.secretEnc;
      return enc ? { refreshTokenEnc: enc } : null;
    },
    client: (tenantId) => repo.getTenantCredential(tenantId, 'google_oauth_agent'),
    messages: {
      notConnected: 'AI のための Google の許可がありません。個人設定の「Google 連携」で許可してください',
      revoked: 'AI のための Google の許可が取り消されたか、期限が切れています。個人設定の「Google 連携」で許可し直してください',
      noClient: '会社の、AI のための Google の接続の設定がありません。管理者に伝えてください',
    },
  };
}

/** 管理者の画面に出す状態。秘密の値は入れない。 */
export interface GoogleAgentStatus {
  /** 切り替えの準備を出してよいか。ローカルの形と、作りかけの版では `false`。 */
  available: boolean;
  state: GoogleAgentState;
  /** 期限の日（`YYYY-MM-DD`）と、もう迎えたか。 */
  deadline: string;
  pastDeadline: boolean;
  /** AI 用のクライアント。登録が無ければ `null`。 */
  client: { clientId: string; updatedAt: string } | null;
  checks: { product: GoogleMcpProduct; label: string; service: string; ok: boolean | null; reason: string | null }[];
  checkedAt: string | null;
  switchedAt: string | null;
  /** AI のための許可をした利用者の ID。 */
  granted: string[];
  /** きょう（太平洋時間）の量と、1 日の上限。 */
  usage: { product: GoogleMcpProduct; label: string; units: number }[];
  dailyLimit: number;
  /** 社外の人からのメールを、Google の確かめなしで読めたか。`null` は、まだ試していないか、試せるメールが無かった。 */
  externalMail: boolean | null;
  /** Google とつないでいる、利用中の人の数。 */
  connected: number;
  /** 切り替えると、メールの整理がどの間隔になるか（人数から決まる）。 */
  mailPace: PatrolPace;
  /** 今のつなぎで呼んでいる回数（きのうまでの 7 日の、1 日の平均）。記録が無ければ空。 */
  restAverage: { label: string; calls: number }[];
  /** ローカルの形で要る、Google の社内の例外の届け出。クラウドの形では `null`。 */
  exception: { filedAt: string | null; filedBy: string | null } | null;
}

/** 期限の前に知らせる日（残りの日数）。`0` は期限の日を迎えたとき。 */
const DEADLINE_STAGES = [0, 1, 7, 14, 30] as const;

/** 今のつなぎの回数の製品の名前。MCP に移るものだけを見せる。 */
const REST_LABELS: Partial<Record<GoogleUsageProduct, string>> = {
  gmail: 'Gmail', calendar: 'カレンダー', drive: 'ドライブ', docs: 'ドキュメント', sheets: 'スプレッドシート', slides: 'スライド', tasks: 'ToDo', chat: 'Chat', people: '社内の名簿',
};

/** 知らせに書く日付（`2027 年 2 月 1 日`）。 */
function dayText(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${y} 年 ${m} 月 ${d} 日`;
}

/** 切り替えられない理由を伝える例外。文は画面にそのまま出す。 */
export class GoogleAgentSwitchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoogleAgentSwitchError';
  }
}

/** {@link GoogleAgentService} の依存。 */
export interface GoogleAgentServiceDeps {
  repo: Repository;
  box: SecretBox;
  store: GoogleAgentStore;
  routes: GoogleAgentRoutes;
  client: Pick<GoogleMcpClient, 'probe' | 'call'>;
  meter: Pick<GoogleMcpUsageMeter, 'limits'>;
  deployment: Deployment;
  /** 作りかけの切り替えを開けるか。 */
  preview: boolean;
  logger?: Logger;
  now?: () => number;
  /** Google の側の許可の取り消し。試しで差し替える。 */
  revoke?: (refreshToken: string) => Promise<unknown>;
  /** 今のつなぎ（REST）で呼んだ回数。見積もりに使う。 */
  restUsage?: Pick<GoogleUsageStore, 'list'>;
}

export class GoogleAgentService {
  constructor(private readonly deps: GoogleAgentServiceDeps) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  /** 切り替えの準備をしてよいか（仕様書 第14.3.6.10節: すべての道具を移し終えるまでは開けない）。 */
  available(): boolean {
    return this.deps.deployment === 'cloud' && (GOOGLE_MCP_COMPLETE || this.deps.preview);
  }

  private async linkOf(tenantId: string): Promise<GoogleAgentLink> {
    return await this.deps.store.link(tenantId) ?? { tenantId, state: 'rest', checks: {}, checkedAt: null, switchedBy: null, switchedAt: null, externalMail: null };
  }

  /** Google とつないでいる、利用中の人の ID。 */
  private async connectedPeople(tenantId: string): Promise<string[]> {
    const [conns, users] = await Promise.all([this.deps.repo.listGoogleConnections(tenantId), this.deps.repo.listUsers(tenantId)]);
    const active = new Set(users.filter((u) => u.status === 'active').map((u) => u.id));
    return conns.map((c) => c.userId).filter((id) => active.has(id));
  }

  /** 今のつなぎの回数の、1 日の平均（きのうまでの 7 日。途中のきょうは入れない）。 */
  private async restAverage(tenantId: string): Promise<{ label: string; calls: number }[]> {
    const today = usageDayOf(this.now());
    const rows = await this.deps.restUsage?.list(tenantId, usageDayOf(this.now() - 7 * 86_400_000)).catch(() => []) ?? [];
    const past = rows.filter((r) => r.day < today);
    const days = new Set(past.map((r) => r.day)).size;
    return (Object.entries(REST_LABELS) as [GoogleUsageProduct, string][])
      .map(([product, label]) => ({ label, calls: days ? Math.round(past.filter((r) => r.product === product).reduce((n, r) => n + r.calls, 0) / days) : 0 }))
      .filter((r) => r.calls > 0);
  }

  /** 会社の状態。 */
  async status(tenantId: string): Promise<GoogleAgentStatus> {
    const { store, repo, routes } = this.deps;
    const day = pacificDayOf(this.now());
    const onsite = this.deps.deployment === 'onsite';
    const [link, cred, grants, deadline, pastDeadline, usage, limits, people, restAverage, filed] = await Promise.all([
      this.linkOf(tenantId), repo.getTenantCredential(tenantId, 'google_oauth_agent'), store.grants(tenantId), routes.deadline(), routes.pastDeadline(), store.usage(tenantId, day), this.deps.meter.limits(),
      this.connectedPeople(tenantId), this.restAverage(tenantId), onsite ? store.exceptionFiled(tenantId) : null,
    ]);
    const clientId = typeof cred?.meta['clientId'] === 'string' ? cred.meta['clientId'] : '';
    return {
      available: this.available(), state: link.state, deadline, pastDeadline,
      client: cred?.secretEnc && clientId ? { clientId, updatedAt: cred.updatedAt } : null,
      checks: GOOGLE_MCP_PRODUCT_LIST.map((product) => ({
        product, label: GOOGLE_MCP_PRODUCTS[product].label, service: GOOGLE_MCP_PRODUCTS[product].service,
        ok: link.checks[product]?.ok ?? null, reason: link.checks[product]?.reason ?? null,
      })),
      checkedAt: link.checkedAt, switchedAt: link.switchedAt, granted: grants.map((g) => g.userId),
      usage: GOOGLE_MCP_PRODUCT_LIST.map((product) => ({ product, label: GOOGLE_MCP_PRODUCTS[product].label, units: usage.find((u) => u.day === day && u.product === product)?.units ?? 0 })),
      dailyLimit: limits.daily, externalMail: link.externalMail ?? null, connected: people.length, mailPace: mailPace(people.length, limits), restAverage,
      exception: onsite ? { filedAt: filed?.at ?? null, filedBy: filed?.by ?? null } : null,
    };
  }

  /** AI 用のクライアント（ID と、復号したシークレット）。未登録なら `null`。 */
  async clientOf(tenantId: string): Promise<{ clientId: string; clientSecret: string } | null> {
    const cred = await this.deps.repo.getTenantCredential(tenantId, 'google_oauth_agent');
    const clientId = typeof cred?.meta['clientId'] === 'string' ? cred.meta['clientId'] : '';
    return cred?.secretEnc && clientId ? { clientId, clientSecret: this.deps.box.decrypt(cred.secretEnc) } : null;
  }

  /**
   * AI 用のクライアントを預かる。組が正しいかは、呼ぶ側が先に Google で確かめる。
   *
   * @returns クライアント ID を替えたために消した許可の数
   * @throws {GoogleAgentSwitchError} 今のクライアントと同じ ID を登録しようとしたとき（別のクライアントが要る）
   */
  async saveClient(tenantId: string, by: string, clientId: string, clientSecret: string): Promise<number> {
    const { repo, box } = this.deps;
    const rest = await repo.getTenantCredential(tenantId, 'google_oauth');
    if (rest?.meta['clientId'] === clientId) {
      throw new GoogleAgentSwitchError('今の接続と同じクライアントです。「AI で動くエージェント」の印を付けたクライアントを、もう 1 つ作って登録してください');
    }
    const before = (await repo.getTenantCredential(tenantId, 'google_oauth_agent'))?.meta['clientId'];
    const removed = before && before !== clientId ? await this.reset(tenantId) : 0;
    await repo.saveTenantCredential({
      tenantId, kind: 'google_oauth_agent', secretEnc: box.encrypt(clientSecret), meta: { clientId }, updatedBy: by, updatedAt: new Date(this.now()).toISOString(),
    });
    return removed;
  }

  /** AI 用のクライアントを消す。全員の許可を取り消し、状態を `rest` に戻す。 */
  async removeClient(tenantId: string): Promise<{ removed: boolean; users: number }> {
    if (!await this.deps.repo.getTenantCredential(tenantId, 'google_oauth_agent')) return { removed: false, users: 0 };
    const users = await this.reset(tenantId);
    await this.deps.repo.deleteTenantCredential(tenantId, 'google_oauth_agent');
    return { removed: true, users };
  }

  /** 全員の許可を取り消し、確かめの結果を捨てる。 */
  private async reset(tenantId: string): Promise<number> {
    const { store } = this.deps;
    const link = await store.link(tenantId);
    if (link) await store.saveLink({ ...link, state: 'rest', checks: {}, checkedAt: null, externalMail: null });
    const grants = await store.grants(tenantId);
    for (const g of grants) await this.disconnect(tenantId, g.userId);
    await this.disconnectMailbox(tenantId);
    return grants.length;
  }

  /** 窓口のアカウントの、AI のための許可を預かる。アカウントが合っているかは、呼ぶ側が先に確かめる。 */
  async saveMailboxGrant(tenantId: string, by: string, email: string, refreshToken: string): Promise<void> {
    await this.deps.repo.saveTenantCredential({
      tenantId, kind: MAILBOX_AGENT_KIND, secretEnc: this.deps.box.encrypt(refreshToken), meta: { email: email.toLowerCase() }, updatedBy: by, updatedAt: new Date(this.now()).toISOString(),
    });
  }

  /** 窓口のアカウントの、AI のための許可（トークンは返さない）。無ければ `null`。 */
  async mailboxGrant(tenantId: string): Promise<{ email: string; connectedAt: string } | null> {
    const cred = await this.deps.repo.getTenantCredential(tenantId, MAILBOX_AGENT_KIND);
    return cred?.secretEnc ? { email: typeof cred.meta['email'] === 'string' ? cred.meta['email'] : '', connectedAt: cred.updatedAt } : null;
  }

  /** 窓口のアカウントの、AI のための許可を、Google の側でも取り消して消す。無ければ `false`。 */
  async disconnectMailbox(tenantId: string): Promise<boolean> {
    const cred = await this.deps.repo.getTenantCredential(tenantId, MAILBOX_AGENT_KIND);
    if (!cred) return false;
    await this.deps.repo.deleteTenantCredential(tenantId, MAILBOX_AGENT_KIND);
    try {
      if (cred.secretEnc) await (this.deps.revoke ?? revokeGoogleToken)(this.deps.box.decrypt(cred.secretEnc));
    } catch (err) {
      this.deps.logger?.warn('窓口のアカウントの AI のための許可を、Google の側で取り消せませんでした', { tenantId, err: err instanceof Error ? err.name : 'unknown' });
    }
    return true;
  }

  /** 利用者の許可を預かる。 */
  async saveGrant(g: { tenantId: string; userId: string; refreshToken: string; googleEmail: string | null; scopes: string[] }): Promise<void> {
    const at = new Date(this.now()).toISOString();
    await this.deps.store.saveGrant({
      tenantId: g.tenantId, userId: g.userId, refreshTokenEnc: this.deps.box.encrypt(g.refreshToken), googleEmail: g.googleEmail, scopes: g.scopes, connectedAt: at, checkedAt: at,
    });
  }

  /** 本人の許可（トークンは返さない）。 */
  async grantOf(tenantId: string, userId: string): Promise<(Omit<GoogleAgentGrant, 'refreshTokenEnc'> & { missing: string[] }) | null> {
    const g = await this.deps.store.grant(tenantId, userId);
    if (!g) return null;
    const { refreshTokenEnc: _enc, ...rest } = g;
    return { ...rest, missing: GOOGLE_AGENT_SCOPES.filter((s) => !g.scopes.includes(s)) };
  }

  /**
   * 利用者の AI のための許可を、Google の側でも取り消して消す（切断・退会・利用の停止・クライアントの変更）。
   *
   * @returns 消したら `true`。Google の側の取り消しに失敗しても、M2Office からは消す
   */
  async disconnect(tenantId: string, userId: string): Promise<boolean> {
    const gone = await this.deps.store.deleteGrant(tenantId, userId);
    if (!gone) return false;
    try {
      await (this.deps.revoke ?? revokeGoogleToken)(this.deps.box.decrypt(gone.refreshTokenEnc));
    } catch (err) {
      this.deps.logger?.warn('AI のための Google の許可を、Google の側で取り消せませんでした', { tenantId, userId, err: err instanceof Error ? err.name : 'unknown' });
    }
    return true;
  }

  /** Google の側で許可が外されていたときの後始末。同じ許可のままのときだけ消し、本人に 1 度だけ知らせる。 */
  async lostGrant(p: ConnectorPrincipal, refreshTokenEnc: string): Promise<void> {
    if (p.userId === INQUIRY_MAILBOX_USER) return this.lostMailbox(p.tenantId, refreshTokenEnc);
    if (!await this.deps.store.deleteGrant(p.tenantId, p.userId, refreshTokenEnc)) return;
    const at = new Date(this.now()).toISOString();
    await this.deps.repo.createNotification({
      id: randomUUID(), tenantId: p.tenantId, userId: p.userId, kind: 'failure', title: 'AI のための Google の許可が切れました',
      body: 'Google の側で許可が外されたか、期限が切れました。個人設定の「Google 連携」で許可し直してください。', runId: null, readAt: null, createdAt: at,
    });
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId: p.tenantId, actorType: 'system', actorId: 'google-agent', action: 'connection.google_agent.lost',
      targetType: 'user', targetId: p.userId, detail: {}, occurredAt: at,
    });
  }

  /** 窓口のアカウントの許可が外されていたときの後始末。窓口に届いたメールを見落とすので、管理者に知らせる。 */
  private async lostMailbox(tenantId: string, refreshTokenEnc: string): Promise<void> {
    const { repo } = this.deps;
    if ((await repo.getTenantCredential(tenantId, MAILBOX_AGENT_KIND))?.secretEnc !== refreshTokenEnc) return;
    await repo.deleteTenantCredential(tenantId, MAILBOX_AGENT_KIND);
    const at = new Date(this.now()).toISOString();
    for (const u of await repo.listUsers(tenantId)) {
      if (u.status !== 'active' || !u.roles.includes('admin')) continue;
      await repo.createNotification({
        id: randomUUID(), tenantId, userId: u.id, kind: 'failure', title: '問い合わせの窓口のメールを読めなくなりました',
        body: '窓口のアカウントの、AI のための Google の許可が外されたか、期限が切れました。管理者ページの「接続」の「窓口のメール」で許可し直してください。', runId: null, readAt: null, createdAt: at,
      });
    }
    await repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'system', actorId: 'google-agent', action: 'connection.google_agent.lost',
      targetType: 'connection', targetId: MAILBOX_AGENT_KIND, detail: {}, occurredAt: at,
    });
  }

  /**
   * 準備がそろったかを、押した管理者の許可で確かめる（仕様書 第14.3.6.4節）。
   *
   * @returns 確かめたあとの状態と、社外の人からのメールを確かめなしで読めるか（`null` は、試せるメールが無かった）
   * @remarks メールは読めるかだけを見て、中身は残さない。すべてそろえば `rest` から `ready` にする。`mcp` の会社の状態は変えない
   */
  async check(tenantId: string, userId: string): Promise<{ status: GoogleAgentStatus; externalMail: boolean | null }> {
    if (!this.available()) throw new GoogleAgentSwitchError('この切り替えは、まだ使えません');
    if (!await this.clientOf(tenantId)) throw new GoogleAgentSwitchError('先に、AI のための OAuth クライアントを登録してください');
    const grant = await this.deps.store.grant(tenantId, userId);
    if (!grant) throw new GoogleAgentSwitchError('先に、あなたの Google で AI のための許可をしてください（個人設定の「Google 連携」）');
    const p: ConnectorPrincipal = { tenantId, userId };
    const checks: GoogleAgentChecks = {};
    await Promise.all(GOOGLE_MCP_PRODUCT_LIST.map(async (product) => {
      const lacking = GOOGLE_MCP_PRODUCTS[product].scopes.filter((s) => !grant.scopes.includes(s));
      try {
        const { missing } = await this.deps.client.probe(p, product);
        const reason = missing.length > 0 ? `使う道具が見つかりません（${missing.join('、')}）` : lacking.length > 0 ? '許可が足りません。AI のための許可をし直してください' : null;
        checks[product] = reason ? { ok: false, reason } : { ok: true };
      } catch (err) {
        checks[product] = { ok: false, reason: err instanceof ConnectorUnavailableError ? err.message : '確かめられませんでした' };
      }
    }));
    const link = await this.linkOf(tenantId);
    const all = GOOGLE_MCP_PRODUCT_LIST.every((x) => checks[x]?.ok);
    const externalMail = checks.gmail?.ok ? await this.externalMail(p, grant.googleEmail) : null;
    await this.deps.store.saveLink({
      ...link, externalMail, checks, checkedAt: new Date(this.now()).toISOString(), state: link.state === 'mcp' ? 'mcp' : all ? 'ready' : 'rest',
    });
    if (all) await this.askPeople(tenantId);
    return { status: await this.status(tenantId), externalMail };
  }

  /**
   * AI のための許可がまだの人に、許可を頼む（仕様書 第14.3.6.4節の 4）。準備がそろったときと、期限が近いときに呼ぶ。
   *
   * @returns 頼んだ人数
   * @remarks 続けて頼まない（7 日あける）。管理者が声をかけて回らなくてよいようにする
   */
  private async askPeople(tenantId: string): Promise<number> {
    const { store, repo } = this.deps;
    const done = new Set((await store.grants(tenantId)).map((g) => g.userId));
    const waiting = (await this.connectedPeople(tenantId)).filter((id) => !done.has(id));
    if (waiting.length === 0 || !await store.markPeopleAsked(tenantId, usageDayOf(this.now()))) return 0;
    const deadline = dayText(await this.deps.routes.deadline());
    for (const userId of waiting) {
      await repo.createNotification({
        id: randomUUID(), tenantId, userId, kind: 'failure', title: 'AI のための Google の許可をお願いします',
        body: `Google の決まりが変わり、秘書や業務がメールや予定を扱うには、もう 1 つ許可が要るようになりました。個人設定の「Google 連携」で「AI に許可する」を押してください。${deadline} からは、許可が無いと使えません。`,
        runId: null, readAt: null, createdAt: new Date(this.now()).toISOString(),
      });
    }
    return waiting.length;
  }

  /**
   * 期限の前に知らせる（仕様書 第14.3.6.3節）。ワーカーが 1 日に 1 度ほど呼ぶ。
   *
   * @returns 知らせた残りの日数。知らせなければ `null`
   * @remarks
   * - クラウドの形: 準備がそろっていない会社は管理者に、そろった会社は許可がまだの人に知らせる
   * - ローカルの形: 社内の例外の届け出の記録が無ければ、管理者に知らせる
   * - 止まっていた後に動き出しても、過ぎた段をまとめて出さず、いまの段だけを出す
   */
  async noticeDeadline(tenantId: string): Promise<number | null> {
    const { store, repo, routes } = this.deps;
    const onsite = this.deps.deployment === 'onsite';
    if (!onsite && !this.available()) return null;
    if (!(await repo.getTenantCredential(tenantId, 'google_oauth'))?.secretEnc) return null;
    const deadline = await routes.deadline();
    const left = Math.round((Date.parse(deadline) - Date.parse(usageDayOf(this.now()))) / 86_400_000);
    const stage = DEADLINE_STAGES.find((s) => left <= s);
    if (stage === undefined) return null;
    if (onsite && await store.exceptionFiled(tenantId)) return null;
    const ready = !onsite && await routes.state(tenantId) !== 'rest';
    if (ready) return stage <= 7 && await this.askPeople(tenantId) > 0 ? stage : null;
    if (!await store.markDeadlineNoticed(tenantId, deadline, stage)) return null;
    const when = stage === 0 ? '' : `あと ${left} 日です。`;
    const [title, body] = onsite
      ? ['Google への届け出が要ります', `${when}${dayText(deadline)} から、Google の決まりが変わります。M2Office を社内だけで使っていることを、Google に届け出てください。管理者ページの「接続」の「Google Workspace」から進めます。`]
      : stage === 0
        ? ['AI が Google のデータを使えなくなりました', '準備がそろっていないため、秘書と業務は、メール・予定・ドライブを読み書きできません。管理者ページの「接続」の「Google Workspace」にある「AI のための接続」で準備してください。']
        : ['AI のための Google の接続の準備が要ります', `${when}${dayText(deadline)} までに準備しないと、秘書と業務がメール・予定・ドライブを読み書きできなくなります。管理者ページの「接続」の「Google Workspace」にある「AI のための接続」で準備してください。`];
    for (const u of await repo.listUsers(tenantId)) {
      if (u.status !== 'active' || !u.roles.includes('admin')) continue;
      await repo.createNotification({ id: randomUUID(), tenantId, userId: u.id, kind: 'failure', title, body, runId: null, readAt: null, createdAt: new Date(this.now()).toISOString() });
    }
    return stage;
  }

  /**
   * 社内の例外を Google に届け出たことを記録する（ローカルの形だけ。仕様書 第14.3.5.8節 Q-445）。
   *
   * @remarks 届け出そのものは、特権管理者が Google Cloud の画面で行う。M2Office からは確かめられないので、記録だけを持つ
   */
  async fileException(tenantId: string, userId: string, filed: boolean): Promise<GoogleAgentStatus> {
    if (this.deps.deployment !== 'onsite') throw new GoogleAgentSwitchError('この届け出は、社内で動かしている M2Office だけのものです');
    await this.deps.store.saveExceptionFiled(tenantId, filed ? { at: new Date(this.now()).toISOString(), by: userId } : null);
    return this.status(tenantId);
  }

  /** 社外の人から届いたメールを、確かめなしで読めるか。 */
  private async externalMail(p: ConnectorPrincipal, email: string | null): Promise<boolean | null> {
    const domain = email?.split('@')[1];
    if (!domain) return null;
    try {
      const res = await this.deps.client.call(p, 'gmail', 'search_threads', { query: `in:inbox -from:${domain}`, pageSize: 1, view: 'THREAD_VIEW_IDS_ONLY' });
      const id = ((res['threads'] ?? []) as { id?: string }[])[0]?.id;
      if (!id) return null;
      await this.deps.client.call(p, 'gmail', 'get_thread', { threadId: id, messageFormat: 'MINIMAL' });
      return true;
    } catch (err) {
      return err instanceof GoogleQuestionError ? false : null;
    }
  }

  /**
   * つなぎを切り替える（仕様書 第14.3.6.3節）。
   *
   * @param to `mcp` は準備がそろっているときだけ。`rest` は期限の日までだけ（準備は残るので、状態は `ready` になる）
   * @throws {GoogleAgentSwitchError} 切り替えられないとき
   */
  async switchTo(tenantId: string, userId: string, to: 'mcp' | 'rest'): Promise<GoogleAgentStatus> {
    const link = await this.linkOf(tenantId);
    if (to === 'mcp') {
      if (!this.available()) throw new GoogleAgentSwitchError('この切り替えは、まだ使えません');
      if (link.state === 'rest') throw new GoogleAgentSwitchError('準備がそろっていません。「準備を確かめる」で、足りないものを確かめてください');
    } else {
      if (await this.deps.routes.pastDeadline()) throw new GoogleAgentSwitchError('Google の期限の日を過ぎたため、元のつなぎには戻せません');
      if (link.state !== 'mcp') return this.status(tenantId);
    }
    await this.deps.store.saveLink({ ...link, state: to === 'mcp' ? 'mcp' : 'ready', switchedBy: userId, switchedAt: new Date(this.now()).toISOString() });
    return this.status(tenantId);
  }
}

/** {@link buildGoogleAgent} が組み立てたもの。 */
export interface GoogleAgent {
  store: GoogleAgentStore;
  routes: GoogleAgentRoutes;
  meter: GoogleMcpUsageMeter;
  /** 見回りの加減（MCP の会社だけに効く）。 */
  patrol: GooglePatrol;
  questions: GoogleQuestions;
  service: GoogleAgentService;
  /** MCP 版の接続口。`buildConnector` が REST 版と振り分ける。 */
  connector: WorkspaceConnector;
  /** 問い合わせの窓口のアカウントの口（`openMailbox` に渡す）。 */
  mailbox: MailboxAgent;
}

/** AI のための Google のつなぎを組み立てる。API とワーカーで同じものを使う。 */
export function buildGoogleAgent(deps: {
  repo: Repository; box: SecretBox; databaseUrl: string; deployment: Deployment; preview: boolean; logger?: Logger;
  store?: GoogleAgentStore; endpoints?: GoogleOAuthEndpoints; restUsage?: Pick<GoogleUsageStore, 'list'>;
}): GoogleAgent {
  const { repo, box, deployment, logger } = deps;
  const store = deps.store ?? new PostgresGoogleAgentStore(deps.databaseUrl);
  const routes = new GoogleAgentRoutes({ store, deployment });
  const meter = new GoogleMcpUsageMeter(store, logger ? { logger } : {});
  const tokens = new GoogleTokenSource(repo, box, deps.endpoints ?? GOOGLE_OAUTH_ENDPOINTS, undefined,
    (p, enc) => service.lostGrant(p, enc), googleAgentGrants(store, repo));
  const client = new GoogleMcpClient({ tokens, meter });
  const service: GoogleAgentService = new GoogleAgentService({ repo, box, store, routes, client, meter, deployment, preview: deps.preview, ...(logger ? { logger } : {}), ...(deps.restUsage ? { restUsage: deps.restUsage } : {}) });
  return {
    store, routes, meter, service, questions: new GoogleQuestions({ store, box }),
    patrol: new GooglePatrol({ routes, store, meter, repo, ...(logger ? { logger } : {}) }),
    connector: new GoogleMcpConnector(client, async (tenantId) => (await repo.findTenantById(tenantId))?.workspaceDomain ?? null),
    mailbox: { route: (tenantId) => routes.of(tenantId), open: (tenantId, address) => new McpMailbox(client, tenantId, address) },
  };
}
