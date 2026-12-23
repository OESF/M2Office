/**
 * @file AI のための Google のつなぎ（MCP）の API（仕様書 第14.3.6節、ADR-0199）。
 *
 * 管理者: AI 用のクライアントの登録・準備の確かめ・切り替え。本人: AI のための許可と、Google の確かめへの答え。
 * 作りかけの間は、環境変数 `GOOGLE_AGENT_MCP=preview` のときだけ登録と許可を受け付ける。ローカルの形では受け付けない。
 *
 * @see 仕様書 第14.3.6.4節 会社の準備
 * @see 仕様書 第14.3.6.6節 Google の問いと承認
 */

import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import {
  ApprovalForbiddenError, GOOGLE_AGENT_SCOPES, GOOGLE_MCP_PRODUCTS, GoogleAgentSwitchError, GoogleAnswerError, buildGoogleAuthUrl, checkGoogleClient, createPkce, exchangeGoogleCode,
  googleGrantedScopes, googleScopeLabel, googleUserInfo, isGoogleClientError, revokeGoogleToken,
} from '@m2office/core';
import type { OAuthPending } from '../auth/oauth-state.js';
import type { AppDeps } from '../context.js';
import { requireRole, type AppEnv } from '../middleware/tenant.js';
import { clientVerdictText, rejects, returnTo } from './connections.js';

async function audit(deps: AppDeps, tenantId: string, userId: string, action: string, detail: Record<string, unknown> = {}) {
  await deps.repo.appendAudit({
    id: randomUUID(), tenantId, actorType: 'user', actorId: userId, action, targetType: 'connection', targetId: 'google_oauth_agent', detail, occurredAt: new Date().toISOString(),
  });
}

/** まだ使えない会社で返す文。 */
const NOT_YET = 'この切り替えは、まだ使えません';

/** 管理者の API。`/v1/admin/connections/google-agent` に置く。 */
export function googleAgentAdminRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  app.use('*', requireRole('admin'));
  const service = deps.googleAgent.service;

  /** 状態・準備の結果・きょうの回数・切り替えたときの見積もり。秘密の値は返さない。 */
  app.get('/', async (c) => c.json(await service.status(c.get('ctx').tenant.id)));

  /** Google の社内の例外を届け出た記録（ローカルの形だけ）。本文 `{ filed }`。届け出そのものは Google の画面で行う。 */
  app.put('/exception', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ filed?: unknown }>().catch(() => ({} as { filed?: unknown }));
    if (typeof body.filed !== 'boolean') return c.json({ error: 'filed を指定してください' }, 400);
    try {
      const status = await service.fileException(tenant.id, user.id, body.filed);
      await audit(deps, tenant.id, user.id, 'connection.google_agent.exception', { filed: body.filed });
      return c.json(status);
    } catch (err) {
      return refused(c, err);
    }
  });

  /**
   * AI 用の OAuth クライアントを登録する。本文 `{ clientId, clientSecret }`。
   *
   * @remarks 組が正しいかを Google に確かめてから預かる。クライアント ID を替えると、全員の AI のための許可は使えなくなるので取り消す
   */
  app.put('/client', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!service.available()) return c.json({ error: NOT_YET }, 409);
    const body = await c.req.json<{ clientId?: unknown; clientSecret?: unknown }>().catch(() => ({} as { clientId?: unknown; clientSecret?: unknown }));
    const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
    const clientSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
    if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      return c.json({ error: 'クライアント ID の形式が違います（…apps.googleusercontent.com で終わる値です）' }, 400);
    }
    if (!clientSecret) return c.json({ error: 'クライアント シークレットを入れてください' }, 400);
    const check = await checkGoogleClient({ clientId, clientSecret, redirectUri: deps.oauth.redirectUri });
    if (rejects(check.verdict)) return c.json({ error: clientVerdictText(check.verdict, check.detail, false), verdict: check.verdict }, 400);
    try {
      const users = await service.saveClient(tenant.id, user.id, clientId, clientSecret);
      await audit(deps, tenant.id, user.id, 'connection.google_agent.update', { clientId, verdict: check.verdict, users });
      return c.json({ ok: true, verdict: check.verdict, message: clientVerdictText(check.verdict, check.detail, true), users });
    } catch (err) {
      return refused(c, err);
    }
  });

  /** AI 用のクライアントを消す。全員の AI のための許可を取り消し、元のつなぎに戻る。 */
  app.delete('/client', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await service.removeClient(tenant.id);
    if (!r.removed) return c.json({ error: '登録されていません' }, 404);
    await audit(deps, tenant.id, user.id, 'connection.google_agent.delete', { users: r.users });
    return c.json({ ok: true, users: r.users });
  });

  /** 問い合わせの窓口のアカウントの、AI のための許可の状況（第14.3.6.7節）。`needed` は、窓口をつないでいて、まだ許可していないとき。 */
  app.get('/mailbox', async (c) => {
    const { tenant } = c.get('ctx');
    const [client, cred, grant] = await Promise.all([service.clientOf(tenant.id), deps.repo.getTenantCredential(tenant.id, 'inquiry_mailbox'), service.mailboxGrant(tenant.id)]);
    const available = service.available() && !!client && !!cred && cred.meta['mock'] !== true;
    const connected = !!grant && grant.email === cred?.meta['email'];
    return c.json({ available, connected, connectedAt: connected ? grant.connectedAt : null });
  });

  /** 窓口のアカウントの、AI のための許可を始める。Google の同意の画面の URL を返す。 */
  app.post('/mailbox/connect', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!service.available()) return c.json({ error: NOT_YET }, 409);
    const [client, cred] = await Promise.all([service.clientOf(tenant.id), deps.repo.getTenantCredential(tenant.id, 'inquiry_mailbox')]);
    if (!client) return c.json({ error: '先に、「Google Workspace」で AI のためのクライアントを登録してください' }, 409);
    const email = typeof cred?.meta['email'] === 'string' ? cred.meta['email'] : '';
    if (!email) return c.json({ error: '先に、窓口のアカウントを接続してください' }, 409);
    const { verifier, challenge } = createPkce();
    const back = returnTo(c).replace(/\/(\?|$)/, '/admin/connectors/mailbox$1');
    const state = deps.oauth.states.issue({ tenantId: tenant.id, userId: user.id, codeVerifier: verifier, returnTo: back, purpose: 'inquiry-mailbox-agent' });
    return c.json({
      url: buildGoogleAuthUrl({
        clientId: client.clientId, redirectUri: deps.oauth.redirectUri, scopes: MAILBOX_AGENT_SCOPES, state, codeChallenge: challenge, loginHint: email, selectAccount: true, onlyTheseScopes: true,
      }),
    });
  });

  /** 準備がそろったかを、押した管理者の許可で確かめる。 */
  app.post('/check', async (c) => {
    const { tenant, user } = c.get('ctx');
    try {
      const r = await service.check(tenant.id, user.id);
      await audit(deps, tenant.id, user.id, 'connection.google_agent.check', { state: r.status.state, failed: r.status.checks.filter((x) => !x.ok).map((x) => x.product) });
      return c.json(r);
    } catch (err) {
      return refused(c, err);
    }
  });

  /** つなぎを切り替える。本文 `{ to: 'mcp' | 'rest' }`。 */
  app.post('/switch', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ to?: unknown }>().catch(() => ({} as { to?: unknown }));
    if (body.to !== 'mcp' && body.to !== 'rest') return c.json({ error: 'to は mcp か rest を指定してください' }, 400);
    try {
      const status = await service.switchTo(tenant.id, user.id, body.to);
      await audit(deps, tenant.id, user.id, 'connection.google_agent.switch', { to: body.to });
      return c.json(status);
    } catch (err) {
      return refused(c, err);
    }
  });

  return app;
}

/** 本人の API。`/v1/me/google-agent` に置く。 */
export function myGoogleAgentRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const service = deps.googleAgent.service;

  /** AI のための許可の状況。トークンは返さない。 */
  app.get('/', async (c) => {
    const { tenant, user } = c.get('ctx');
    const [client, grant] = await Promise.all([service.clientOf(tenant.id), service.grantOf(tenant.id, user.id)]);
    return c.json({
      available: service.available() && !!client, connected: !!grant, googleEmail: grant?.googleEmail ?? null, connectedAt: grant?.connectedAt ?? null,
      missing: (grant?.missing ?? []).map(googleScopeLabel),
    });
  });

  /** AI のための許可を始める。Google の同意の画面の URL を返す。 */
  app.post('/connect', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!service.available()) return c.json({ error: NOT_YET }, 409);
    const client = await service.clientOf(tenant.id);
    if (!client) return c.json({ error: '会社の管理者が、まだ AI のための Google の接続を設定していません' }, 409);
    const { verifier, challenge } = createPkce();
    const state = deps.oauth.states.issue({ tenantId: tenant.id, userId: user.id, codeVerifier: verifier, returnTo: returnTo(c), purpose: 'google-agent' });
    return c.json({
      url: buildGoogleAuthUrl({
        clientId: client.clientId, redirectUri: deps.oauth.redirectUri, scopes: [...GOOGLE_AGENT_SCOPES], state, codeChallenge: challenge, loginHint: user.email,
        // 今の接続の許可を、AI のための許可に引き継がせない
        onlyTheseScopes: true,
      }),
    });
  });

  /** AI のための許可を取り消す。 */
  app.delete('/', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!await service.disconnect(tenant.id, user.id)) return c.json({ error: 'AI のための許可はありません' }, 404);
    await audit(deps, tenant.id, user.id, 'connection.google_agent.disconnect');
    return c.json({ ok: true });
  });

  /**
   * Google の確かめに答える。本文 `{ approvalId, choice }`。
   *
   * @remarks **答えの入口はここだけ。** 画面のボタンから、その Google アカウントの本人が押したものだけを受ける（仕様書 第14.3.6.6節）
   */
  app.post('/answer', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ approvalId?: unknown; choice?: unknown }>().catch(() => ({} as { approvalId?: unknown; choice?: unknown }));
    if (typeof body.approvalId !== 'string' || typeof body.choice !== 'string') return c.json({ error: 'approvalId と choice を指定してください' }, 400);
    try {
      return c.json(await deps.engine.answerGoogleQuestion(tenant.id, body.approvalId, user.id, body.choice));
    } catch (err) {
      if (err instanceof ApprovalForbiddenError) return c.json({ error: 'この確かめに答えられるのは、その Google アカウントの本人だけです' }, 403);
      if (err instanceof GoogleAnswerError) return c.json({ error: err.message }, 409);
      throw err;
    }
  });

  return app;
}

/**
 * Google からの戻り（AI のための許可）。本人の M2Office のメールと同じ Google アカウントだけを受ける。
 *
 * @returns 戻る画面に付ける結果の言葉
 */
export async function finishGoogleAgentConsent(deps: AppDeps, pending: OAuthPending, code: string): Promise<'connected' | 'client' | 'failed' | 'account'> {
  const { tenantId, userId } = pending;
  const service = deps.googleAgent.service;
  try {
    const client = service.available() ? await service.clientOf(tenantId) : null;
    if (!client) return 'client';
    const tokens = await exchangeGoogleCode({ ...client, code, redirectUri: deps.oauth.redirectUri, codeVerifier: pending.codeVerifier });
    const [scopes, info, user] = await Promise.all([
      googleGrantedScopes(tokens.accessToken).catch(() => tokens.scopes), googleUserInfo(tokens.accessToken), deps.repo.findUserById(tenantId, userId),
    ]);
    // 今の接続と違うアカウントだと、人が見ているものと AI が見るものが食い違う
    const rest = await deps.repo.getGoogleConnection(tenantId, userId);
    const expected = (rest?.googleEmail ?? user?.email ?? '').toLowerCase();
    if (!info.email || user?.status !== 'active' || info.email.toLowerCase() !== expected) {
      await revokeGoogleToken(tokens.refreshToken).catch(() => false);
      return 'account';
    }
    await service.saveGrant({ tenantId, userId, refreshToken: tokens.refreshToken, googleEmail: info.email, scopes });
    await audit(deps, tenantId, userId, 'connection.google_agent.connect', { scopes });
    return 'connected';
  } catch (err) {
    deps.log.warn('AI のための Google の許可を受け取れませんでした', { tenantId, err: err instanceof Error ? err.message : String(err) });
    return isGoogleClientError(err) ? 'client' : 'failed';
  }
}

/** 窓口のアカウントに、AI のために求める範囲。 */
export const MAILBOX_AGENT_SCOPES = [...GOOGLE_MCP_PRODUCTS.gmail.scopes];

/**
 * Google からの戻り（窓口のアカウントの、AI のための許可）。いま窓口にしているアカウントだけを受ける。
 *
 * @returns 戻る画面に付ける結果の言葉（`?mailbox=`）
 */
export async function finishMailboxAgentConsent(deps: AppDeps, pending: OAuthPending, code: string): Promise<'agent' | 'client' | 'failed' | 'scopes' | 'account'> {
  const { tenantId, userId } = pending;
  const service = deps.googleAgent.service;
  try {
    const client = service.available() ? await service.clientOf(tenantId) : null;
    if (!client) return 'client';
    const tokens = await exchangeGoogleCode({ ...client, code, redirectUri: deps.oauth.redirectUri, codeVerifier: pending.codeVerifier });
    const [scopes, info, cred] = await Promise.all([
      googleGrantedScopes(tokens.accessToken).catch(() => tokens.scopes), googleUserInfo(tokens.accessToken), deps.repo.getTenantCredential(tenantId, 'inquiry_mailbox'),
    ]);
    const reason = !info.email || info.email.toLowerCase() !== cred?.meta['email'] ? 'account' : MAILBOX_AGENT_SCOPES.every((s) => scopes.includes(s)) ? null : 'scopes';
    if (reason) {
      await revokeGoogleToken(tokens.refreshToken).catch(() => false);
      return reason;
    }
    await service.saveMailboxGrant(tenantId, userId, info.email!, tokens.refreshToken);
    await audit(deps, tenantId, userId, 'connection.google_agent.mailbox_connect', { scopes });
    return 'agent';
  } catch (err) {
    deps.log.warn('窓口のアカウントの AI のための許可を受け取れませんでした', { tenantId, err: err instanceof Error ? err.message : String(err) });
    return isGoogleClientError(err) ? 'client' : 'failed';
  }
}

function refused(c: Context<AppEnv>, err: unknown) {
  if (err instanceof GoogleAgentSwitchError) return c.json({ error: err.message }, 409);
  throw err;
}
