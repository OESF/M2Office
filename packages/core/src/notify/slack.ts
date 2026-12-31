/**
 * @file 受付の知らせを、会社の Slack のアプリから本人への個別メッセージとして送る口（仕様書 第56.31.1節）。
 *
 * 会社の管理者が預けたボットの鍵 1 つで、社員のメールアドレスから Slack の利用者を引き、個別メッセージを開いて送る。
 * 送るのは種類・題名・画面へのリンクだけで、Slack からは何も受け取らない。見本の会社では、外に何も送らない見本の口を使う。
 *
 * 題名には来訪者の名乗り（外から来た文字）が入る。Slack の呼び出しやリンクとして働かない形に直してから送る（不変則 I-6）。
 */

import { randomUUID } from 'node:crypto';
import type { DataSource } from '../connectors/types.js';
import type { Repository } from '../repository/types.js';
import type { SecretBox } from '../secrets/box.js';
import type { NotificationEnvelope } from './sender.js';

/** 会社の Slack の鍵の種類（会社の接続）。 */
export const SLACK_KIND = 'slack' as const;

/** ボットの鍵の形。利用者の鍵（`xoxp-`）と、期限で替わる鍵（`xoxe.`）は受け取らない。 */
export const SLACK_BOT_TOKEN = /^xoxb-[A-Za-z0-9-]{10,300}$/;

/** 要る権限（Slack のアプリの「Bot Token Scopes」）。 */
export const SLACK_SCOPES = ['chat:write', 'im:write', 'users:read', 'users:read.email'] as const;

const TIMEOUT_MS = 10_000;

/** 鍵が使えないことを表す Slack の答え（つなぎ直すまで直らない）。 */
const DEAD_KEY: Record<string, string> = {
  invalid_auth: '鍵が Slack に認められません',
  not_authed: '鍵が Slack に認められません',
  account_inactive: 'Slack のアプリが取り消されています',
  token_revoked: '鍵が取り消されています',
  token_expired: '鍵の期限が切れています',
  missing_scope: '鍵の権限が足りません',
  org_login_required: 'Slack の側でワークスペースの移行が行われています',
};

/**
 * Slack に送れない。
 *
 * @remarks `kind` は、試し直せば届くかもしれない（`retry`）・鍵が使えず管理者の手が要る（`key`）・その人には送れない（`person`）
 */
export class SlackUnavailableError extends Error {
  constructor(readonly kind: 'retry' | 'key' | 'person', message: string) {
    super(message);
  }
}

/** つないだ Slack のワークスペース。 */
export interface SlackWorkspace {
  team: string;
  botName: string;
}

/** Slack の口。 */
export interface SlackClient {
  /** 鍵が使えるかと、権限が足りるかを確かめる。使えなければ {@link SlackUnavailableError}。 */
  check(): Promise<SlackWorkspace>;
  /** メールアドレスの人の、個別メッセージの場所。Slack に居なければ `null`。 */
  directMessage(email: string): Promise<string | null>;
  /** 場所に送る。 */
  post(channel: string, text: string): Promise<void>;
}

/** Slack の書き方で働く記号を、文字として出る形に直す（公式の決まりの 3 つだけ）。 */
export function slackEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 送る文（種類・題名・画面へのリンク）。 */
export function slackNotificationText(e: Pick<NotificationEnvelope, 'kindLabel' | 'title' | 'link'>): string {
  return `【${slackEscape(e.kindLabel)}】${slackEscape(e.title.replace(/\s+/g, ' ').slice(0, 500))}\n<${slackEscape(e.link)}|画面で開く>`;
}

/** Slack の Web API で話す口。 */
export class SlackApiClient implements SlackClient {
  constructor(private readonly token: string, private readonly base = 'https://slack.com/api') {}

  private async call(method: string, args: Record<string, string>): Promise<{ json: Record<string, unknown>; scopes: string[] | null }> {
    const res = await fetch(`${this.base}/${method}`, {
      method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
      body: new URLSearchParams(args),
    }).catch(() => null);
    if (!res) throw new SlackUnavailableError('retry', 'Slack に届きませんでした');
    if (res.status === 429) throw new SlackUnavailableError('retry', 'Slack が混み合っています');
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!json || res.status >= 500) throw new SlackUnavailableError('retry', `Slack が答えませんでした（${res.status}）`);
    const scopes = res.headers.get('x-oauth-scopes');
    if (json['ok'] === true) return { json, scopes: scopes === null ? null : scopes.split(',').map((s) => s.trim()).filter(Boolean) };
    const code = typeof json['error'] === 'string' ? json['error'].slice(0, 80) : 'unknown';
    if (Object.hasOwn(DEAD_KEY, code)) {
      const needed = code === 'missing_scope' && typeof json['needed'] === 'string' ? `（${json['needed'].slice(0, 100)}）` : '';
      throw new SlackUnavailableError('key', `${DEAD_KEY[code]!}${needed}`);
    }
    if (['ratelimited', 'internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'].includes(code)) throw new SlackUnavailableError('retry', `Slack が答えませんでした（${code}）`);
    throw new SlackUnavailableError('person', code);
  }

  async check(): Promise<SlackWorkspace> {
    const { json, scopes } = await this.call('auth.test', {});
    // 権限は応答の見出しに並ぶ。見出しが無ければ、足りないことは送るときに分かる
    const missing = scopes ? SLACK_SCOPES.filter((s) => !scopes.includes(s)) : [];
    if (missing.length) throw new SlackUnavailableError('key', `鍵の権限が足りません（${missing.join('・')}）。Slack のアプリの「Bot Token Scopes」に足し、アプリをインストールし直してください`);
    return { team: String(json['team'] ?? ''), botName: String(json['user'] ?? '') };
  }

  async directMessage(email: string): Promise<string | null> {
    let user: string;
    try {
      const { json } = await this.call('users.lookupByEmail', { email });
      user = String((json['user'] as { id?: unknown } | undefined)?.id ?? '');
    } catch (err) {
      if (err instanceof SlackUnavailableError && err.kind === 'person' && err.message === 'users_not_found') return null;
      throw err;
    }
    if (!/^[UW][A-Z0-9]{2,30}$/.test(user)) return null;
    const { json } = await this.call('conversations.open', { users: user });
    const channel = String((json['channel'] as { id?: unknown } | undefined)?.id ?? '');
    return /^D[A-Z0-9]{2,30}$/.test(channel) ? channel : null;
  }

  async post(channel: string, text: string): Promise<void> {
    await this.call('chat.postMessage', { channel, text, unfurl_links: 'false', unfurl_media: 'false' });
  }
}

/** 見本の口。実際には送らず、送った内容を控える（開発の見本の会社）。 */
export class MockSlackClient implements SlackClient {
  /** 送ったことにした控え。 */
  readonly outbox: { channel: string; text: string }[] = [];

  async check(): Promise<SlackWorkspace> {
    return { team: '見本のワークスペース', botName: 'm2office' };
  }

  async directMessage(email: string): Promise<string | null> {
    return `D-${email}`;
  }

  async post(channel: string, text: string): Promise<void> {
    this.outbox.push({ channel, text });
  }
}

/** 画面に出す、Slack のつなぎの様子。 */
export interface SlackStatus {
  connected: boolean;
  team: string;
  botName: string;
  connectedAt: string | null;
  /** 鍵が使えなくなったわけ。使えていれば `null` */
  problem: string | null;
}

export interface SlackDeps {
  repo: Repository;
  box: SecretBox;
  /** その会社のつなぎの出どころ（見本の会社では外に送らない）。 */
  sourceFor(tenantId: string): DataSource;
  /** 口の作り方（テスト用）。 */
  clientFor?(token: string): SlackClient;
}

const MOCK = new MockSlackClient();
const text = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * 会社の Slack とのつなぎと、受付の知らせの送り口。
 *
 * @remarks テナント境界: 鍵は会社の ID で引く（不変則 I-2）。鍵は暗号にして持ち、画面・記録・エラーの文に出さない
 */
export class SlackReceptionNotifier {
  /** 人ごとの個別メッセージの場所（会社の鍵が替わったら捨てる）。 */
  private readonly places = new Map<string, { secretEnc: string; channel: string }>();

  constructor(private readonly deps: SlackDeps) {}

  /** その会社の口。つないでいなければ `null`。 */
  private async open(tenantId: string): Promise<{ client: SlackClient; secretEnc: string; problem: string | null } | null> {
    const cred = await this.deps.repo.getTenantCredential(tenantId, SLACK_KIND);
    if (!cred?.secretEnc) return null;
    return { client: this.clientOf(tenantId, this.deps.box.decrypt(cred.secretEnc)), secretEnc: cred.secretEnc, problem: text(cred.meta['problem']) || null };
  }

  private clientOf(tenantId: string, token: string): SlackClient {
    if (this.deps.sourceFor(tenantId) === 'mock') return MOCK;
    return this.deps.clientFor?.(token) ?? new SlackApiClient(token);
  }

  /** つなぎの様子（鍵は返さない）。 */
  async status(tenantId: string): Promise<SlackStatus> {
    const cred = await this.deps.repo.getTenantCredential(tenantId, SLACK_KIND);
    if (!cred?.secretEnc) return { connected: false, team: '', botName: '', connectedAt: null, problem: null };
    return { connected: true, team: text(cred.meta['team']), botName: text(cred.meta['botName']), connectedAt: text(cred.meta['connectedAt']) || cred.updatedAt, problem: text(cred.meta['problem']) || null };
  }

  /**
   * 鍵を確かめてから預ける（管理者だけ。呼ぶ側が確かめる）。
   *
   * @returns つないだ様子。使えない鍵なら理由（管理者に見せる文）
   */
  async connect(who: { tenantId: string; userId: string }, token: string): Promise<{ status: SlackStatus } | { error: string }> {
    const key = token.trim();
    if (!SLACK_BOT_TOKEN.test(key)) return { error: 'Slack のアプリの「Bot User OAuth Token」（xoxb- で始まる鍵）を入れてください' };
    let ws: SlackWorkspace;
    try {
      ws = await this.clientOf(who.tenantId, key).check();
    } catch (err) {
      return { error: err instanceof SlackUnavailableError ? err.message : 'Slack につなげませんでした' };
    }
    const now = new Date().toISOString();
    await this.deps.repo.saveTenantCredential({
      tenantId: who.tenantId, kind: SLACK_KIND, secretEnc: this.deps.box.encrypt(key),
      meta: { team: ws.team.slice(0, 100), botName: ws.botName.slice(0, 100), connectedAt: now }, updatedBy: who.userId, updatedAt: now,
    });
    return { status: await this.status(who.tenantId) };
  }

  /** 切断する（鍵を消す）。 */
  async disconnect(tenantId: string): Promise<boolean> {
    return this.deps.repo.deleteTenantCredential(tenantId, SLACK_KIND);
  }

  /**
   * 本人への個別メッセージとして送る。
   *
   * @returns `sent`（送った）・`off`（会社がつないでいない）・`nobody`（その人が Slack に見つからない）
   * @throws {@link SlackUnavailableError} 送れない（`kind` で、試し直すかが分かる）
   *
   * @remarks 危険度: write（社内の本人に届くだけで、社外へは出ない）。鍵が使えなければ、つなぎに印を付けて管理者に 1 度だけ知らせる
   */
  async send(e: NotificationEnvelope): Promise<'sent' | 'off' | 'nobody'> {
    const slack = await this.open(e.tenantId);
    if (!slack) return 'off';
    try {
      const done = await this.deliver(slack, e);
      if (done && slack.problem) await this.markProblem(e.tenantId, slack.secretEnc, null);
      return done ? 'sent' : 'nobody';
    } catch (err) {
      if (err instanceof SlackUnavailableError && err.kind === 'key' && !slack.problem) await this.markProblem(e.tenantId, slack.secretEnc, err.message);
      throw err;
    }
  }

  private async deliver(slack: { client: SlackClient; secretEnc: string }, e: NotificationEnvelope): Promise<boolean> {
    const at = `${e.tenantId}\u0000${e.userId}\u0000${e.email.toLowerCase()}`;
    const known = this.places.get(at);
    const body = slackNotificationText(e);
    if (known?.secretEnc === slack.secretEnc) {
      try {
        await slack.client.post(known.channel, body);
        return true;
      } catch (err) {
        // 覚えた場所に送れない（Slack の利用者が替わったなど）。引き直す
        if (!(err instanceof SlackUnavailableError) || err.kind !== 'person') throw err;
        this.places.delete(at);
      }
    }
    const channel = await slack.client.directMessage(e.email);
    if (!channel) return false;
    await slack.client.post(channel, body);
    this.places.set(at, { secretEnc: slack.secretEnc, channel });
    return true;
  }

  /** 鍵が使えないわけを、つなぎに残す（直れば消す）。残すときは管理者に知らせる。 */
  private async markProblem(tenantId: string, secretEnc: string, problem: string | null): Promise<void> {
    const { repo } = this.deps;
    const cred = await repo.getTenantCredential(tenantId, SLACK_KIND);
    // 送っている間につなぎ直していれば、新しい鍵に古いわけを付けない
    if (!cred || cred.secretEnc !== secretEnc) return;
    const { problem: _old, ...meta } = cred.meta;
    await repo.saveTenantCredential({ ...cred, meta: problem ? { ...meta, problem } : meta });
    if (!problem) return;
    for (const a of (await repo.listUsers(tenantId)).filter((u) => u.status === 'active' && u.roles.includes('admin'))) {
      await repo.createNotification({
        id: randomUUID(), tenantId, userId: a.id, kind: 'service', title: '受付の知らせを Slack に送れません',
        body: `${problem}。管理者ページ「接続 › Slack への知らせ」で、つなぎ直してください。画面のお知らせと Google Chat には、これまでどおり届きます。`,
        runId: null, readAt: null, createdAt: new Date().toISOString(),
      }).catch(() => undefined);
    }
  }
}
