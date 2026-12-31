/**
 * @file 接続の設定の API。Gemini（自社の鍵・モデル・接続の確認）と Google Workspace（会社の OAuth クライアント・
 * 利用者ごとの接続）。
 *
 * AI Radio の「システム接続設定」と OAuth の流れを引き継ぐ（ADR-0007）。秘密の値は暗号化して保存し、API では返さない。
 * 許可の状況は、保存の有無ではなく Google に実際に許可された範囲を問い合わせて示す。
 *
 * @see 仕様書 第14.3.3節 接続の設定
 * @see 仕様書 第6.5.2節 Google 連携
 */

import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import {
  buildGoogleAuthUrl, checkGeminiLive, checkGeminiText, checkGoogleClient, createPkce, exchangeGoogleCode, exchangeGoogleLoginCode, geminiKeyProblem,
  fetchGooglePhoto, googleGrantedScopes, googleScopeLabel, googleUserInfo, isGoogleClientError, refreshGoogleAccessToken,
  revokeGoogleToken, toolGoogleScopes, buildDataRecipients,
  GoogleOAuthError, MAILBOX_SCOPES, GOOGLE_CONTACTS_SCOPE, CHAT_DM_SETUP_SCOPE, parseServiceAccountKey, checkChatAppKey, chatHookHash, PUBSUB_SUBSCRIPTION,
  GOOGLE_LOGIN_KIND, GOOGLE_LOGIN_SCOPES, googleLoginConnection,
  type GeminiModels, type GeminiSettingsMeta, type GoogleClientVerdict,
} from '@m2office/core';
import { agentDisplayName, WEB_REVIEW_SCOPES, googleApiLabel, googleProjectNumber } from '@m2office/shared';
import { randomBytes } from 'node:crypto';
import { tenantOrigin } from '../tenant-origin.js';
import { CHAT_HOOK_PATH } from './chat-hooks.js';
import type { AppDeps } from '../context.js';
import { isOperational, requireRole, type AppEnv } from '../middleware/tenant.js';
import { registerConnectionCallback } from './connection-auth.js';
import { registerCanvaCallback } from './canva.js';
import { finishGoogleAgentConsent, finishMailboxAgentConsent } from './google-agent.js';

const MODEL_KEYS: (keyof GeminiModels)[] = ['fast', 'standard', 'advanced', 'research', 'live'];

async function audit(deps: AppDeps, tenantId: string, userId: string, action: string, targetId: string, detail: Record<string, unknown> = {}) {
  await deps.repo.appendAudit({
    id: randomUUID(), tenantId, actorType: 'user', actorId: userId, action, targetType: 'connection', targetId,
    detail, occurredAt: new Date().toISOString(),
  });
}

/**
 * 使う人だけに、使うときに求める Google の権限（短い名前）。業務の権限の一覧（{@link requiredGoogleScopes}）には入れない。
 * Google の連絡先（`contacts`。仕様書 第27.15節、ADR-0084）と、Chat の控えの個別メッセージの場所を作る許可（`chat.spaces.create`。第6.5.5.2.1節、ADR-0102）。
 */
export const ON_DEMAND_GOOGLE_SCOPES: readonly string[] = [GOOGLE_CONTACTS_SCOPE, CHAT_DM_SETUP_SCOPE];

/**
 * その会社で使える業務が求める Google の権限（短い名前）。無効にした業務は除く（仕様書 第14.3.2節 規定 2）。
 */
export async function requiredGoogleScopes(deps: AppDeps, tenantId: string): Promise<{ scope: string; level: string }[]> {
  const [view, settings] = await Promise.all([deps.tenantView(tenantId), deps.repo.getTenantSettings(tenantId)]);
  const out = new Map<string, string>();
  for (const agent of view.agents.filter((a) => !settings.agents.disabled.includes(a.id))) {
    for (const tool of view.registry.allowed(agent.tools)) for (const g of toolGoogleScopes(tool)) out.set(g.scope, g.level);
  }
  return [...out.entries()].map(([scope, level]) => ({ scope, level })).sort((a, b) => a.scope.localeCompare(b.scope));
}

/** 会社の OAuth クライアント（ID と、復号したシークレット）。未登録なら `null`。 */
export async function googleClient(deps: AppDeps, tenantId: string): Promise<{ clientId: string; clientSecret: string } | null> {
  const cred = await deps.repo.getTenantCredential(tenantId, 'google_oauth');
  const clientId = typeof cred?.meta['clientId'] === 'string' ? cred.meta['clientId'] : '';
  if (!cred?.secretEnc || !clientId) return null;
  return { clientId, clientSecret: deps.box.decrypt(cred.secretEnc) };
}

/**
 * 本人の Google のプロフィール写真を取り込む（仕様書 第6.5.1.1節）。
 *
 * @param googleEmail 写真の持ち主の Google アカウント。**M2Office の利用者と同じときだけ取り込む**
 *   （Google 連携で別のアカウントを選んだ場合に、別人の顔を出さないため）
 * @param picture Google の利用者情報の `picture`。無ければ何もしない
 *
 * @remarks
 * **待たずに呼ぶ。** 取り込みはログインや接続の応答のあとで進む。写真のためにログインを遅らせない。
 * 取れなければ何もしない（前の写真のまま）。写真の URL はログに残さない。
 */
export function importGooglePhoto(
  deps: AppDeps, tenantId: string, user: { id: string; email: string },
  googleEmail: string | null, picture: string | null,
): void {
  if (!picture || !googleEmail || googleEmail.toLowerCase() !== user.email.toLowerCase()) return;
  void (async () => {
    const photo = await fetchGooglePhoto(picture);
    if (!photo) {
      deps.log.info('Google のプロフィール写真を取り込めませんでした（前の写真のまま）', { tenantId, userId: user.id });
      return;
    }
    await deps.repo.saveUserPhoto({ tenantId, userId: user.id, ...photo, fetchedAt: new Date().toISOString() });
  })().catch((err: unknown) => {
    deps.log.warn('Google のプロフィール写真を保存できませんでした', { tenantId, userId: user.id, err: err instanceof Error ? err.message : String(err) });
  });
}

/**
 * クライアントの確かめの結果を、管理者に見せる文にする（仕様書 第14.3.3節「登録の確認」）。
 *
 * @param saved 保存したあとの文か（確かめの画面では `false`）
 */
export function clientVerdictText(verdict: GoogleClientVerdict, detail: string | null, saved: boolean): string {
  switch (verdict) {
    case 'ok':
      return saved ? '保存しました。Google で確かめ、クライアント ID とシークレットの組が正しいことを確認しました'
        : 'Google で確かめました。クライアント ID とシークレットの組は正しいです';
    case 'bad-secret':
      return 'クライアント シークレットが、このクライアント ID のものではありません。Google Cloud Console でこのクライアントを開き、'
        + 'シークレットを確かめて貼り直してください（シークレットは作ったときにしか全体が表示されません。分からなければ「シークレットを追加」で作れます）';
    case 'no-client':
      return 'このクライアント ID は Google に見つかりません。別のプロジェクトの ID か、削除したクライアントでないかを確かめてください';
    case 'unreachable':
      return saved ? '保存しましたが、Google に届かなかったため、正しいかどうかは確かめられていません。あとで「Google で確かめる」を押してください'
        : 'Google に届かなかったため、確かめられませんでした。しばらくしてからもう一度お試しください';
    case 'unexpected':
      return `${saved ? '保存しましたが、' : ''}Google から想定と違う返事がありました（${detail ?? '内容なし'}）。正しいかどうかは確かめられていません`;
  }
}

/** 保存を断る判定か。**誤りと分かったものだけ**を断る。確かめられなかったものは断らない。 */
export function rejects(verdict: GoogleClientVerdict): boolean {
  return verdict === 'bad-secret' || verdict === 'no-client';
}

/** 管理者向けの接続の設定。`/v1/admin/connections` に置く。 */
export function connectionsRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  app.use('*', requireRole('admin'));

  /** 設定の一覧。秘密の値は返さず、登録済みかどうかと日時だけを返す。 */
  app.get('/', async (c) => {
    const { tenant } = c.get('ctx');
    const [gemini, google, required, users, conns, resolved, chatApp] = await Promise.all([
      deps.repo.getTenantCredential(tenant.id, 'gemini'), deps.repo.getTenantCredential(tenant.id, 'google_oauth'),
      requiredGoogleScopes(deps, tenant.id), deps.repo.listUsers(tenant.id), deps.repo.listGoogleConnections(tenant.id),
      deps.ai.geminiFor(tenant.id), deps.repo.getTenantCredential(tenant.id, 'google_chat_app'),
    ]);
    const gmeta = (gemini?.meta ?? {}) as GeminiSettingsMeta;
    const platformAllowed = await deps.ai.platformAllowedFor(tenant.id);
    const need = required.map((r) => r.scope);
    const settings = await deps.repo.getTenantSettings(tenant.id);
    return c.json({
      // 配備の形と会社の AI の方針（仕様書 第8.6節・第16.3.7.1節）。ローカルの方針はローカルの形でだけ選べる
      ai: {
        deployment: deps.ai.deployment(),
        policy: settings.aiPolicy.mode,
        effective: await deps.ai.policyFor(tenant.id),
        localConfigured: deps.ai.localLlm().name === 'local',
      },
      gemini: {
        // 運営の鍵を使えない会社（クラウドの形では体験版のほかすべて。第23.4.5節、ADR-0151）は、自社の鍵だけ
        mode: platformAllowed ? gmeta.mode ?? 'platform' : 'byok',
        platformAllowed,
        keyRegistered: !!gemini?.secretEnc,
        updatedAt: gemini?.updatedAt ?? null,
        models: gmeta.models ?? {},
        defaults: deps.ai.defaults(),
        // 実際に使っている鍵の出どころ（tenant: 自社の鍵、platform: 運営の鍵、none: 鍵が無くスタブで動作）
        effective: resolved.source,
        platformKeyAvailable: deps.ai.hasPlatformKey(),
      },
      google: {
        clientId: typeof google?.meta['clientId'] === 'string' ? google.meta['clientId'] : '',
        secretRegistered: !!google?.secretEnc,
        // ドライブの写真を選ぶ画面の API キーを登録したか（第41.19.2節）
        pickerKeyRegistered: typeof google?.meta['pickerApiKey'] === 'string',
        // 有効になっていない Google の API と、Google Cloud のプロジェクトの番号（有効にする画面を開くため。第6.6.2節）
        apiGaps: (await deps.apiGaps.list(tenant.id).catch(() => [])).map((g) => ({ ...g, label: googleApiLabel(g.service) })),
        projectNumber: googleProjectNumber(typeof google?.meta['clientId'] === 'string' ? google.meta['clientId'] : ''),
        // 通知の控えを送る会社の Chat アプリの鍵（第6.5.5.2.1節）。秘密の値は返さず、サービスアカウントの名前だけ
        chatApp: {
          registered: !!chatApp?.secretEnc, clientEmail: typeof chatApp?.meta['clientEmail'] === 'string' ? chatApp.meta['clientEmail'] : '', updatedAt: chatApp?.updatedAt ?? null,
          // Chat で秘書に頼む受け口（第10.16.3節）。URL は作ったときに 1 度だけ返す。Pub/Sub の購読は名前を返す
          hook: await deps.chatInbox.hasHook(tenant.id).catch(() => false),
          subscription: typeof chatApp?.meta['subscription'] === 'string' ? chatApp.meta['subscription'] : '',
        },
        updatedAt: google?.updatedAt ?? null,
        redirectUri: deps.oauth.redirectUri,
        requiredScopes: required.map((r) => ({ ...r, label: googleScopeLabel(r.scope) })),
        workspaceSource: deps.connector.sourceFor(tenant.id),
        users: users.filter((u) => u.status === 'active').map((u) => {
          const conn = conns.find((x) => x.userId === u.id);
          return {
            userId: u.id, name: u.displayName, email: u.email, connected: !!conn,
            googleEmail: conn?.googleEmail ?? null, connectedAt: conn?.connectedAt ?? null,
            missing: conn ? need.filter((s) => !conn.scopes.includes(s)).map(googleScopeLabel) : [],
          };
        }),
      },
    });
  });

  /**
   * データの渡し先（委託先）の一覧（仕様書 第16.11.3節 G-3、第16.5節）。会社がいま使っているものと、使えば渡すものを返す。
   *
   * @remarks 何も変えない。インフラ事業者は配備の設定（`HOSTING_PROVIDER`・`HOSTING_LOCATION`）から出し、無ければ「設定していない」と返す
   */
  app.get('/recipients', async (c) => {
    const { tenant } = c.get('ctx');
    const kinds = ['google_oauth', 'google_chat_app', 'line', 'inquiry_mailbox', 'wordpress', 'places', 'web_review', 'slack'] as const;
    const [settings, resolved, policy, view, creds, siteChat] = await Promise.all([
      deps.repo.getTenantSettings(tenant.id), deps.ai.geminiFor(tenant.id), deps.ai.policyFor(tenant.id), deps.tenantView(tenant.id),
      Promise.all(kinds.map(async (k) => ((await deps.repo.getTenantCredential(tenant.id, k)) ? k : null))),
      // サイトのチャットが稼働中か（第51.6節）。読めなければ動いていないとみなす
      deps.siteChat.state(tenant.id).then((s) => s.status === 'live', () => false),
    ]);
    const env = (k: string) => process.env[k]?.trim() || null;
    const items = buildDataRecipients({
      deployment: deps.ai.deployment() === 'onsite' ? 'onsite' : 'cloud',
      hosting: { provider: env('HOSTING_PROVIDER'), location: env('HOSTING_LOCATION') },
      ai: { policy, geminiSource: resolved.source, localConfigured: deps.ai.localLlm().name === 'local' },
      credentials: new Set(creds.filter((k): k is NonNullable<typeof k> => !!k)),
      extensions: {
        webReview: settings.webReview.enabled, printDesigns: settings.printDesigns.enabled, library: settings.library.enabled, competitors: settings.competitors.enabled,
        columns: settings.webColumns.enabled, inquiries: settings.inquiries.enabled, siteUpdates: settings.siteUpdates.enabled, expenses: settings.expenses.enabled, accounting: settings.accounting.enabled, crm: settings.crm.enabled, projects: settings.projects.enabled,
      },
      canvaAvailable: !!deps.canva,
      connectors: view.connections.map((x) => ({ id: x.id, name: x.name, url: x.url })),
      // 場所の項目を持つ拡張機能（地図の絵と住所の変換。第50.19.9節）
      maps: {
        used: view.entries.some((e) => e.active && (e.pkg.tables ?? []).some((t) => t.fields.some((x) => x.type === 'location'))),
        geocoder: !!env('GEOCODER_URL'),
      },
      siteChat,
      receptionVoice: settings.reception.enabled && settings.reception.dailyVoiceLimit > 0,
      receptionBadge: settings.hr.enabled && settings.hr.terminal.badgeAllowed,
      estat: settings.decisions.enabled && settings.decisions.publicData && !!env('ESTAT_APP_ID'),
    });
    return c.json({ items });
  });

  /**
   * 会社の AI の方針を変える（仕様書 第16.3.7.1節、ADR-0059）。本文 `{ mode }`（`cloud`・`local-first`・`local-only`）。
   *
   * @remarks ローカルを既定・ローカルだけは、ローカルの形（第8.6節）でだけ選べる。クラウドの形では 400
   */
  app.put('/ai-policy', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ mode?: unknown }>().catch(() => ({} as { mode?: unknown }));
    if (body.mode !== 'cloud' && body.mode !== 'local-first' && body.mode !== 'local-only') {
      return c.json({ error: 'mode は cloud・local-first・local-only のどれかです' }, 400);
    }
    if (body.mode !== 'cloud' && deps.ai.deployment() !== 'onsite') {
      return c.json({ error: 'ローカル AI の方針は、ローカルの形（会社の中の 1 台に入れた M2Office）でだけ選べます' }, 400);
    }
    await deps.repo.saveTenantSettings(tenant.id, 'aiPolicy', { mode: body.mode }, user.id);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'settings.update',
      targetType: 'settings', targetId: 'aiPolicy', detail: { mode: body.mode }, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true, mode: body.mode });
  });

  /** ローカル AI に届くかを確かめる（第16.3.7.1節）。届けば使えるモデルの名前を返す。何も変えない。 */
  app.post('/local-llm/test', async (c) => {
    const llm = deps.ai.localLlm() as { name: string; check?: () => Promise<{ ok: boolean; models?: string[]; error?: string }> };
    if (llm.name !== 'local' || !llm.check) return c.json({ ok: false, error: 'ローカル AI が設定されていません（LOCAL_LLM_URL・LOCAL_LLM_MODEL）' });
    return c.json(await llm.check());
  });

  /**
   * Gemini の設定を保存する。本文 `{ mode, apiKey?, models? }`。
   *
   * @remarks `apiKey` を渡したときだけ鍵を上書きする（空なら既存の鍵のまま）。鍵は暗号化して保存し、返さない。
   */
  app.put('/gemini', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ mode?: string; apiKey?: string; models?: Record<string, unknown> }>().catch(() => ({} as { mode?: string; apiKey?: string; models?: Record<string, unknown> }));
    const mode = body.mode === 'byok' ? 'byok' : 'platform';
    // AI の費用は会社の負担。運営の鍵を使えるのは体験版と運営が作った会社（請求しない）だけ（第23.4.5節）
    if (mode === 'platform' && !(await deps.ai.platformAllowedFor(tenant.id))) {
      return c.json({ error: 'この会社は自社の Gemini の鍵で動きます。API キーを入れてください' }, 400);
    }
    const current = await deps.repo.getTenantCredential(tenant.id, 'gemini');
    const apiKey = (body.apiKey ?? '').trim();
    // ここで見るのは貼り間違いだけ。鍵が使えるかどうかは「接続を確認する」（/gemini/test）で実際に呼んで確かめる
    const problem = apiKey ? geminiKeyProblem(apiKey) : null;
    if (problem) return c.json({ error: problem }, 400);
    const secretEnc = apiKey ? deps.box.encrypt(apiKey) : current?.secretEnc ?? null;
    if (mode === 'byok' && !secretEnc) return c.json({ error: '自社の鍵を使うには、API キーを登録してください' }, 400);
    const models: Partial<GeminiModels> = {};
    for (const k of MODEL_KEYS) {
      const v = body.models?.[k];
      if (typeof v === 'string' && v.trim()) {
        if (!/^[a-z0-9.\-]+$/.test(v.trim())) return c.json({ error: `モデル名の形式が違います: ${v}` }, 400);
        models[k] = v.trim();
      }
    }
    await deps.repo.saveTenantCredential({
      tenantId: tenant.id, kind: 'gemini', secretEnc, meta: { mode, models }, updatedBy: user.id, updatedAt: new Date().toISOString(),
    });
    // 値は記録しない
    await audit(deps, tenant.id, user.id, 'connection.gemini.update', 'gemini', { mode, keyChanged: !!apiKey, models });
    return c.json({ ok: true });
  });

  /** Gemini の鍵を消す。消すと運営の設定に戻る。 */
  app.delete('/gemini/key', async (c) => {
    const { tenant, user } = c.get('ctx');
    const current = await deps.repo.getTenantCredential(tenant.id, 'gemini');
    if (!current?.secretEnc) return c.json({ error: '鍵は登録されていません' }, 404);
    await deps.repo.saveTenantCredential({
      ...current, secretEnc: null, meta: { ...current.meta, mode: 'platform' }, updatedBy: user.id, updatedAt: new Date().toISOString(),
    });
    await audit(deps, tenant.id, user.id, 'connection.gemini.delete_key', 'gemini');
    return c.json({ ok: true });
  });

  /** Gemini への接続を試す。本文 `{ kind: 'text' | 'live' }`。会社が使う鍵とモデルで試す。 */
  app.post('/gemini/test', async (c) => {
    const { tenant } = c.get('ctx');
    const body = await c.req.json<{ kind?: string }>().catch(() => ({} as { kind?: string }));
    const g = await deps.ai.geminiFor(tenant.id);
    if (!g.apiKey) return c.json({ ok: false, ms: 0, error: '使える鍵がありません。自社の鍵を登録するか、運営の設定を待ってください' });
    const result = body.kind === 'live' ? await checkGeminiLive(g.apiKey, g.models.live) : await checkGeminiText(g.apiKey, g.models.standard);
    return c.json({ ...result, source: g.source, model: body.kind === 'live' ? g.models.live : g.models.standard });
  });

  /**
   * 会社の OAuth クライアントを登録する。本文 `{ clientId, clientSecret? }`。
   *
   * @remarks シークレットは渡したときだけ上書きする。暗号化して保存し、返さない。
   */
  app.put('/google', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ clientId?: string; clientSecret?: string }>().catch(() => ({} as { clientId?: string; clientSecret?: string }));
    const clientId = (body.clientId ?? '').trim();
    if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      return c.json({ error: 'クライアント ID の形式が違います（…apps.googleusercontent.com で終わる値です）' }, 400);
    }
    const current = await deps.repo.getTenantCredential(tenant.id, 'google_oauth');
    const secret = (body.clientSecret ?? '').trim();
    const secretEnc = secret ? deps.box.encrypt(secret) : current?.secretEnc ?? null;
    if (!secretEnc) return c.json({ error: 'クライアント シークレットを登録してください' }, 400);

    // 保存する前に、組になっているかを Google に確かめる（仕様書 第14.3.3節「登録の確認」）。
    // 誤りなら保存しない。正しいシークレットを誤った値で上書きすると、接続済みの全員がトークンを取り直せなくなる
    const check = await checkGoogleClient({
      clientId, clientSecret: secret || deps.box.decrypt(secretEnc), redirectUri: deps.oauth.redirectUri,
    });
    if (rejects(check.verdict)) {
      await audit(deps, tenant.id, user.id, 'connection.google.update_rejected', 'google_oauth', { clientId, verdict: check.verdict });
      return c.json({ error: clientVerdictText(check.verdict, check.detail, false), verdict: check.verdict }, 400);
    }

    await deps.repo.saveTenantCredential({
      // Picker の API キー（第41.19.2節）は残す
      tenantId: tenant.id, kind: 'google_oauth', secretEnc, meta: { ...(current?.meta ?? {}), clientId }, updatedBy: user.id, updatedAt: new Date().toISOString(),
    });
    // クライアント ID を替えると、これまでの接続（トークン）は使えない。全員について後始末する。シークレットだけなら影響しない
    const previousId = (current?.meta as { clientId?: string } | undefined)?.clientId;
    const cleanup = previousId && previousId !== clientId ? await disconnectEveryone(deps, tenant.id, 'client-removed') : { users: 0, stoppedRuns: 0 };
    await audit(deps, tenant.id, user.id, 'connection.google.update', 'google_oauth', {
      clientId, secretChanged: !!secret, verdict: check.verdict, ...cleanup,
    });
    return c.json({ ok: true, verdict: check.verdict, message: clientVerdictText(check.verdict, check.detail, true), ...cleanup });
  });

  /**
   * ドライブの写真を選ぶ画面（Google Picker）の API キーを登録する（仕様書 第41.19.2節）。空なら消す。
   *
   * @remarks ブラウザー用の鍵（参照元を M2Office の画面に限ったもの）なので秘密の値ではないが、画面には登録済みかどうかだけを返す
   */
  /** 「有効にした」（足りない API の行を消す。まだ有効でなければ、次に断られたときにまた出る。第6.6.2節） */
  app.delete('/google/api-gaps/:service', async (c) => {
    const service = c.req.param('service');
    if (!/^[a-z-]+\.googleapis\.com$/.test(service)) return c.json({ error: 'API の名前が違います' }, 400);
    await deps.apiGaps.clear(c.get('ctx').tenant.id, service);
    return c.json({ ok: true });
  });

  app.put('/google/picker', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ apiKey?: unknown }>().catch(() => ({} as { apiKey?: unknown }));
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (apiKey && !/^AIza[0-9A-Za-z_-]{35}$/.test(apiKey)) return c.json({ error: 'API キーの形式が違います（AIza で始まる 39 字の値です）' }, 400);
    const current = await deps.repo.getTenantCredential(tenant.id, 'google_oauth');
    if (!current) return c.json({ error: '先に OAuth クライアントを登録してください' }, 400);
    const { pickerApiKey: _old, ...rest } = current.meta as Record<string, unknown>;
    await deps.repo.saveTenantCredential({ ...current, meta: { ...rest, ...(apiKey ? { pickerApiKey: apiKey } : {}) }, updatedBy: user.id, updatedAt: new Date().toISOString() });
    await audit(deps, tenant.id, user.id, apiKey ? 'connection.google.picker' : 'connection.google.picker_delete', 'google_oauth', {});
    return c.json({ ok: true });
  });

  /**
   * 通知の控えを送る会社の Chat アプリの鍵（サービスアカウントの JSON）を登録する（仕様書 第6.5.5.2.1節、ADR-0102）。本文 `{ key }`。
   *
   * @remarks 保存する前に、Chat アプリとして認証できるかを Google で確かめる。認証できなければ保存しない。鍵は暗号化して預かり、画面には返さない
   */
  app.put('/google/chat-app', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ key?: unknown }>().catch(() => ({} as { key?: unknown }));
    const text = typeof body.key === 'string' ? body.key.trim() : '';
    if (!text || text.length > 20_000) return c.json({ error: 'サービスアカウントの鍵（JSON）を貼ってください' }, 400);
    const key = parseServiceAccountKey(text);
    if ('error' in key) return c.json({ error: key.error }, 400);
    const problem = await checkChatAppKey(key);
    if (problem) {
      await audit(deps, tenant.id, user.id, 'connection.google.chat_app_rejected', 'google_chat_app', { clientEmail: key.clientEmail });
      return c.json({ error: problem }, 400);
    }
    // 鍵を登録し直しても、Pub/Sub の購読（第10.16.3節）はそのまま残す
    const before = await deps.repo.getTenantCredential(tenant.id, 'google_chat_app');
    const subscription = typeof before?.meta['subscription'] === 'string' ? before.meta['subscription'] : '';
    await deps.repo.saveTenantCredential({
      tenantId: tenant.id, kind: 'google_chat_app', secretEnc: deps.box.encrypt(text), meta: { clientEmail: key.clientEmail, projectId: key.projectId, ...(subscription ? { subscription } : {}) },
      updatedBy: user.id, updatedAt: new Date().toISOString(),
    });
    await audit(deps, tenant.id, user.id, 'connection.google.chat_app', 'google_chat_app', { clientEmail: key.clientEmail, projectId: key.projectId });
    return c.json({ ok: true, clientEmail: key.clientEmail });
  });

  // ---- Google Workspace のログインの記録（不正の兆しの見張りの段 3。仕様書 第16.8.6節、ADR-0092） ----

  /** 担当の許可の状態（担当・接続した日時・読めているか）。トークンは返さない。使えない会社は `state: 'na'`。 */
  app.get('/google/login-audit', async (c) => {
    const { tenant } = c.get('ctx');
    const [conn, users, read] = await Promise.all([
      googleLoginConnection(deps.repo, tenant.id), deps.repo.listUsers(tenant.id), deps.security.googleStatus(tenant.id).catch(() => null),
    ]);
    return c.json({
      state: conn.state, email: conn.email, connectedAt: conn.connectedAt,
      assignee: conn.assigneeId ? users.find((u) => u.id === conn.assigneeId)?.displayName ?? null : null,
      read,
    });
  });

  /**
   * 担当の許可をつなぐ。Google の認可の画面の URL を返す（アカウントを選ばせ、ログインの記録の読み取りだけを求める。前に許した権限は引き継がない）。
   * 開発の見本の会社では、認可を経ずに見本の口をつなぐ。
   *
   * @remarks 許可できるのは Google Workspace の特権管理者か、レポートを見る権限を持つ Google の管理者だけ（Google の側で確かめる）。
   * つないだ M2Office の管理者が担当になり、替えると前の担当の許可では読まない
   */
  app.post('/google/login-audit/connect', async (c) => {
    const { tenant, user } = c.get('ctx');
    // 戻る画面。セットアップウィザード（`/setup`）から始めたときはそこへ、ほかは管理者ページへ（第6.10.3節 段 3.1）
    const body = await c.req.json<{ back?: unknown }>().catch(() => ({} as { back?: unknown }));
    const back = body.back === '/setup' ? '/setup' : '/admin/connectors/google';
    const conn = await googleLoginConnection(deps.repo, tenant.id);
    if (conn.state === 'na') return c.json({ error: 'Google Workspace の会社のドメインでログインしている会社だけが使えます' }, 409);
    if (deps.connector.sourceFor(tenant.id) === 'mock') {
      await deps.repo.saveTenantCredential({
        tenantId: tenant.id, kind: GOOGLE_LOGIN_KIND, secretEnc: null, meta: { email: user.email.toLowerCase(), mock: true }, updatedBy: user.id, updatedAt: new Date().toISOString(),
      });
      await audit(deps, tenant.id, user.id, 'connection.google.login_audit', GOOGLE_LOGIN_KIND, { email: user.email.toLowerCase() });
      return c.json({ connected: true });
    }
    const client = await googleClient(deps, tenant.id);
    if (!client) return c.json({ error: '先に OAuth クライアントを登録してください' }, 409);
    const { verifier, challenge } = createPkce();
    const state = deps.oauth.states.issue({
      tenantId: tenant.id, userId: user.id, codeVerifier: verifier, returnTo: returnTo(c, back), purpose: 'google-login-audit',
    });
    const url = buildGoogleAuthUrl({
      clientId: client.clientId, redirectUri: deps.oauth.redirectUri, scopes: GOOGLE_LOGIN_SCOPES, state, codeChallenge: challenge, selectAccount: true, onlyTheseScopes: true,
    });
    return c.json({ url });
  });

  /** 担当の許可を外す（切断）。Google の許可も取り消し、ログインの記録を読まなくなる（見つけた兆しは消さない）。 */
  app.delete('/google/login-audit', async (c) => {
    const { tenant, user } = c.get('ctx');
    const cred = await deps.repo.getTenantCredential(tenant.id, GOOGLE_LOGIN_KIND);
    if (!cred) return c.json({ ok: true });
    if (cred.secretEnc) await revokeGoogleToken(deps.box.decrypt(cred.secretEnc)).catch(() => false);
    await deps.repo.deleteTenantCredential(tenant.id, GOOGLE_LOGIN_KIND);
    await audit(deps, tenant.id, user.id, 'connection.google.login_audit_delete', GOOGLE_LOGIN_KIND, { email: typeof cred.meta['email'] === 'string' ? cred.meta['email'] : '' });
    return c.json({ ok: true });
  });

  /**
   * Chat で秘書に頼む受け口の URL を作る（仕様書 第10.16.3節「会社の準備」）。作り直すと、前の URL は使えなくなる。
   *
   * @remarks URL は返すこのときだけ見せる（M2Office は鍵のハッシュだけを持つ）。会社の Chat アプリの設定の「HTTP エンドポイント URL」に貼る
   */
  app.post('/google/chat-app/hook', async (c) => {
    const { tenant, user } = c.get('ctx');
    const key = randomBytes(24).toString('base64url');
    await deps.chatInbox.setHook(tenant.id, chatHookHash(key));
    await audit(deps, tenant.id, user.id, 'connection.google.chat_hook', 'google_chat_app', {});
    return c.json({ ok: true, url: `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}${CHAT_HOOK_PATH}/${key}` });
  });

  /** Chat で秘書に頼む受け口の URL を消す（Chat に届いた発言を受けなくなる）。 */
  app.delete('/google/chat-app/hook', async (c) => {
    const { tenant, user } = c.get('ctx');
    await deps.chatInbox.deleteHook(tenant.id);
    await audit(deps, tenant.id, user.id, 'connection.google.chat_hook_delete', 'google_chat_app', {});
    return c.json({ ok: true });
  });

  /**
   * Chat の出来事を取りに行く Cloud Pub/Sub の購読を登録する（ローカル・自社運用。第10.16.3節「受け口」）。本文 `{ subscription }`。空なら外す。
   *
   * @remarks 会社の Chat アプリの鍵（サービスアカウント）で読む。サービスアカウントに購読の「Pub/Sub サブスクライバー」の役割が要る
   */
  app.put('/google/chat-app/subscription', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ subscription?: unknown }>().catch(() => ({} as { subscription?: unknown }));
    const subscription = typeof body.subscription === 'string' ? body.subscription.trim() : '';
    if (subscription && !PUBSUB_SUBSCRIPTION.test(subscription)) return c.json({ error: '購読の名前は projects/プロジェクト/subscriptions/購読 の形で入れてください' }, 400);
    const current = await deps.repo.getTenantCredential(tenant.id, 'google_chat_app');
    if (!current?.secretEnc) return c.json({ error: '先に Chat アプリの鍵を登録してください' }, 400);
    const { subscription: _old, ...rest } = current.meta as Record<string, unknown>;
    await deps.repo.saveTenantCredential({ ...current, meta: { ...rest, ...(subscription ? { subscription } : {}) }, updatedBy: user.id, updatedAt: new Date().toISOString() });
    await audit(deps, tenant.id, user.id, subscription ? 'connection.google.chat_subscription' : 'connection.google.chat_subscription_delete', 'google_chat_app', subscription ? { subscription } : {});
    return c.json({ ok: true });
  });

  /** 会社の Chat アプリの鍵を消す（通知の控えは送れなくなる。画面内のお知らせはそのまま）。 */
  app.delete('/google/chat-app', async (c) => {
    const { tenant, user } = c.get('ctx');
    const removed = await deps.repo.deleteTenantCredential(tenant.id, 'google_chat_app');
    if (removed) await audit(deps, tenant.id, user.id, 'connection.google.chat_app_delete', 'google_chat_app', {});
    return c.json({ ok: true });
  });

  // ---- 受付の知らせを送る Slack（仕様書 第56.31.1節） ----

  /** つなぎの様子（ワークスペースの名前と、鍵が使えなくなったわけ）。鍵は返さない。 */
  app.get('/slack', async (c) => c.json(await deps.slack.status(c.get('ctx').tenant.id)));

  /** 会社の Slack のアプリの鍵（ボットの鍵）を預ける。本文 `{ token }`。鍵と権限を Slack に確かめてから、暗号にして預かる。 */
  app.put('/slack', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ token?: unknown }>().catch(() => ({} as { token?: unknown }));
    const r = await deps.slack.connect({ tenantId: tenant.id, userId: user.id }, typeof body.token === 'string' ? body.token : '');
    if ('error' in r) {
      await audit(deps, tenant.id, user.id, 'connection.slack_rejected', 'slack', {});
      return c.json({ error: r.error }, 400);
    }
    await audit(deps, tenant.id, user.id, 'connection.slack', 'slack', { team: r.status.team });
    return c.json(r.status);
  });

  /** 切断する（鍵を消す）。受付の知らせは、画面と Google Chat にはこれまでどおり届く。 */
  app.delete('/slack', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (await deps.slack.disconnect(tenant.id)) await audit(deps, tenant.id, user.id, 'connection.slack_delete', 'slack', {});
    return c.json({ ok: true });
  });

  /** 押した管理者にだけ、1 通送って確かめる。 */
  app.post('/slack/test', async (c) => {
    const { tenant, user } = c.get('ctx');
    const link = `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}/reception`;
    try {
      const r = await deps.slack.send({ tenantId: tenant.id, userId: user.id, email: user.email, kindLabel: '受付', title: '受付の知らせは、ここに届きます（試しに送りました）', link });
      if (r === 'off') return c.json({ error: 'Slack につないでいません' }, 400);
      if (r === 'nobody') return c.json({ error: 'あなたのメールアドレスの人が、この Slack に見つかりません' }, 400);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '送れませんでした' }, 502);
    }
    await audit(deps, tenant.id, user.id, 'connection.slack_test', 'slack', {});
    return c.json({ ok: true });
  });

  /**
   * 登録済みのクライアントを Google に確かめる（仕様書 第14.3.3節「登録の確認」）。保存し直さずに試せる。
   *
   * @remarks 変えるものは無い。判定と、管理者に見せる文だけを返す。
   */
  app.post('/google/test', async (c) => {
    const { tenant } = c.get('ctx');
    const client = await googleClient(deps, tenant.id);
    if (!client) return c.json({ error: 'OAuth クライアントが登録されていません' }, 404);
    const check = await checkGoogleClient({ ...client, redirectUri: deps.oauth.redirectUri });
    return c.json({ verdict: check.verdict, ok: check.verdict === 'ok', message: clientVerdictText(check.verdict, check.detail, false) });
  });

  /**
   * OAuth クライアントを削除する（またはクライアント ID を替える）と影響するもの。削除の前の確認に使う（仕様書 第6.5.2.1節）。
   */
  app.get('/google/impact', async (c) => {
    const { tenant } = c.get('ctx');
    const conns = await deps.repo.listGoogleConnections(tenant.id);
    let runs = 0;
    for (const conn of conns) runs += (await deps.revocation.impact(tenant.id, conn.userId)).runs.length;
    return c.json({ users: conns.length, runs });
  });

  /** 会社の OAuth クライアントの登録を消す。接続している全員の許可が使えなくなるため、全員について後始末する。 */
  app.delete('/google', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!(await deps.repo.deleteTenantCredential(tenant.id, 'google_oauth'))) return c.json({ error: '登録されていません' }, 404);
    const cleanup = await disconnectEveryone(deps, tenant.id, 'client-removed');
    await audit(deps, tenant.id, user.id, 'connection.google.delete', 'google_oauth', cleanup);
    return c.json({ ok: true, ...cleanup });
  });

  return app;
}

/**
 * 会社の全員の Google の接続を消し、後始末をする（OAuth クライアントの削除・クライアント ID の変更。仕様書 第6.5.2.1節）。
 *
 * @remarks トークンを Google 側でも取り消してから消す。取り消しに失敗しても、M2Office からは消す。
 */
async function disconnectEveryone(deps: AppDeps, tenantId: string, cause: 'client-removed') {
  const now = new Date();
  let stoppedRuns = 0;
  const conns = await deps.repo.listGoogleConnections(tenantId);
  for (const conn of conns) {
    await revokeGoogleToken(deps.box.decrypt(conn.refreshTokenEnc)).catch(() => false);
    await deps.repo.deleteGoogleConnection(tenantId, conn.userId);
    // AI のための許可も、いっしょに取り消す（第14.3.6.9節）
    await deps.googleAgent.service.disconnect(tenantId, conn.userId);
    stoppedRuns += (await deps.revocation.stopUserRuns(tenantId, conn.userId, cause, now)).length;
    await deps.retention.purgeUser(tenantId, conn.userId, now);
    // 資料の目録も消す（第44.9節）。ドライブのファイルは本人のものなので消さない
    await deps.library.service.purgeOwner(tenantId, conn.userId);
  }
  return { users: conns.length, stoppedRuns };
}

/** 本人の Google 連携。`/v1/me/google` に置く（仕様書 第6.5.2節）。 */
export function myGoogleRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  /** 本人の接続の状況。業務が求める許可ごとに、許可済みかどうかを業務の言葉で返す。トークンは返さない。 */
  app.get('/', async (c) => {
    const { tenant, user } = c.get('ctx');
    const [client, conn, required] = await Promise.all([
      deps.repo.getTenantCredential(tenant.id, 'google_oauth'), deps.repo.getGoogleConnection(tenant.id, user.id),
      requiredGoogleScopes(deps, tenant.id),
    ]);
    return c.json({
      available: !!client?.secretEnc,
      connected: !!conn,
      googleEmail: conn?.googleEmail ?? null,
      connectedAt: conn?.connectedAt ?? null,
      checkedAt: conn?.checkedAt ?? null,
      scopes: [
        ...required.map((r) => ({ scope: r.scope, label: googleScopeLabel(r.scope), granted: !!conn?.scopes.includes(r.scope) })),
        // 使う人だけに求めた権限は、許可したときだけ並べる（第27.15節）
        ...ON_DEMAND_GOOGLE_SCOPES.filter((s) => conn?.scopes.includes(s)).map((s) => ({ scope: s, label: googleScopeLabel(s), granted: true })),
      ],
      needsReconnect: !!conn && required.some((r) => !conn.scopes.includes(r.scope)),
    });
  });

  /**
   * 取り消すと止まる業務と、飛ばす定時実行の数。取り消す前の確認に使う（仕様書 第6.5.2.1節）。
   */
  app.get('/impact', async (c) => {
    const { tenant, user } = c.get('ctx');
    const { allAgents } = await deps.tenantView(tenant.id);
    const impact = await deps.revocation.impact(tenant.id, user.id);
    return c.json({
      runs: impact.runs.map((r) => ({ ...r, agentName: agentDisplayName(allAgents.find((a) => a.id === r.agentId)?.name, r.agentId) })),
      schedules: impact.schedules,
    });
  });

  /**
   * 接続を始める。Google の同意の画面の URL を返す（画面はそこへ移る）。
   *
   * @remarks
   * `extra` に、使う人だけに使うときに求める権限（{@link ON_DEMAND_GOOGLE_SCOPES}。Google の連絡先の `contacts`。仕様書 第27.15節）を足せる。
   * すでに許可した権限は `include_granted_scopes` で残るため、足した権限だけを求め直すことになる（ほかの人の再同意は要らない）。
   * `back` は戻る画面（名刺の画面と、個人設定の通知。Chat の控えの許可を足すとき。セットアップウィザードの `/setup`）
   */
  app.post('/connect', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ extra?: unknown; back?: unknown }>().catch(() => ({} as { extra?: unknown; back?: unknown }));
    const extra = (Array.isArray(body.extra) ? body.extra : []).filter((x): x is string => typeof x === 'string' && ON_DEMAND_GOOGLE_SCOPES.includes(x));
    const back = typeof body.back === 'string' && /^\/cards(\/[A-Za-z0-9_-]+)?$|^\/settings\/notifications$|^\/setup$/.test(body.back) ? body.back : '';
    const client = await googleClient(deps, tenant.id);
    if (!client) return c.json({ error: '会社の管理者が、まだ Google との接続を設定していません' }, 409);
    const required = await requiredGoogleScopes(deps, tenant.id);
    const { verifier, challenge } = createPkce();
    const state = deps.oauth.states.issue({
      tenantId: tenant.id, userId: user.id, codeVerifier: verifier, returnTo: returnTo(c, back),
    });
    const url = buildGoogleAuthUrl({
      clientId: client.clientId, redirectUri: deps.oauth.redirectUri, scopes: [...new Set([...required.map((r) => r.scope), ...extra])],
      state, codeChallenge: challenge, loginHint: user.email,
    });
    return c.json({ url });
  });

  /** 許可の状況を Google に問い合わせ直す（AI Radio の「更新」と同じ）。 */
  app.post('/check', async (c) => {
    const { tenant, user } = c.get('ctx');
    const [client, conn] = await Promise.all([googleClient(deps, tenant.id), deps.repo.getGoogleConnection(tenant.id, user.id)]);
    if (!client || !conn) return c.json({ error: 'Google と接続していません' }, 404);
    try {
      const { accessToken } = await refreshGoogleAccessToken({ ...client, refreshToken: deps.box.decrypt(conn.refreshTokenEnc) });
      const [scopes, info] = await Promise.all([googleGrantedScopes(accessToken), googleUserInfo(accessToken)]);
      await deps.repo.saveGoogleConnection({ ...conn, scopes, checkedAt: new Date().toISOString() });
      // その許可で写真を受け取れれば、取り込み直す（第6.5.1.1節）
      importGooglePhoto(deps, tenant.id, user, info.email, info.picture);
      return c.json({ ok: true, scopes });
    } catch (err) {
      // 取り消された・失効した場合もここに来る。再接続を促す
      return c.json({ ok: false, error: err instanceof GoogleOAuthError ? `Google で確かめられませんでした（${err.message}）。接続し直してください` : '確かめられませんでした' });
    }
  });

  /** 接続を取り消す。Google 側の許可も取り消し、保存したトークンを消す。 */
  app.delete('/', async (c) => {
    const { tenant, user } = c.get('ctx');
    const conn = await deps.repo.getGoogleConnection(tenant.id, user.id);
    if (!conn) return c.json({ error: 'Google と接続していません' }, 404);
    const revoked = await revokeGoogleToken(deps.box.decrypt(conn.refreshTokenEnc));
    await deps.repo.deleteGoogleConnection(tenant.id, user.id);
    // AI のための許可も、いっしょに取り消す（第14.3.6.9節）
    await deps.googleAgent.service.disconnect(tenant.id, user.id);
    // Google を使う動いている途中の業務を止め（仕様書 第6.5.2.1節）、終わった実行から Google 由来の中身を消す（第14.3.2節）
    const now = new Date();
    const stoppedRuns = (await deps.revocation.stopUserRuns(tenant.id, user.id, 'disconnect', now)).length;
    const purgedRuns = await deps.retention.purgeUser(tenant.id, user.id, now);
    // 資料の目録も消す（第44.9節）。ドライブのファイルは本人のものなので消さない
    await deps.library.service.purgeOwner(tenant.id, user.id);
    await audit(deps, tenant.id, user.id, 'connection.google.disconnect', user.id, { revokedAtGoogle: revoked, stoppedRuns, purgedRuns });
    return c.json({ ok: true, revokedAtGoogle: revoked, stoppedRuns, purgedRuns });
  });

  return app;
}

/**
 * Google からの戻り。`/v1/oauth` に置き、テナントの判定とログインより前に受ける（ログインの Cookie が無いため）。
 *
 * @remarks `state` を照合してテナントと利用者を引く。照合できなければ何もしない（仕様書 第14.3.3節）。
 */
export function oauthCallbackRoute(deps: AppDeps) {
  const app = new Hono();
  // 認証の要る会社の接続からの戻り（仕様書 第12.11.6.3節）
  registerConnectionCallback(app, deps);
  // 本人の Canva の接続からの戻り（仕様書 第41.19.3節）
  registerCanvaCallback(app, deps);
  app.get('/google/callback', async (c) => {
    const state = c.req.query('state') ?? '';
    const pending = deps.oauth.states.take(state);
    // 会社の接続（第12.11.6節）の要求の state では受けない（取り違えを防ぐ）
    if (!pending || pending.connectionId || pending.purpose === 'canva') return c.text('この接続の要求は無効か、期限が切れています。M2Office の画面からもう一度「Google と接続する」を押してください。', 400);
    const back = (result: string) => c.redirect(`${pending.returnTo}${pending.returnTo.includes('?') ? '&' : '?'}${pending.purpose === 'inquiry-mailbox' || pending.purpose === 'inquiry-mailbox-agent' ? 'mailbox' : pending.purpose === 'web-review' ? 'webreview' : pending.purpose === 'google-login-audit' ? 'loginaudit' : pending.purpose === 'google-agent' ? 'googleagent' : 'google'}=${result}`);
    if (c.req.query('error')) return back('cancelled');
    // 問い合わせの窓口のアカウント（仕様書 第33.18節）。本人の接続ではなく、会社の接続として預ける
    if (pending.purpose === 'inquiry-mailbox') {
      const code = c.req.query('code');
      if (!code) return back('failed');
      const tenant = await deps.repo.findTenantById(pending.tenantId);
      if (!tenant || !isOperational(tenant)) return back('failed');
      try {
        const client = await googleClient(deps, pending.tenantId);
        if (!client) return back('client');
        const tokens = await exchangeGoogleCode({ ...client, code, redirectUri: deps.oauth.redirectUri, codeVerifier: pending.codeVerifier });
        const [scopes, info] = await Promise.all([googleGrantedScopes(tokens.accessToken).catch(() => tokens.scopes), googleUserInfo(tokens.accessToken)]);
        // 読む・送るの両方が許されていなければ預けない（一部だけ拒まれたとき）
        if (!MAILBOX_SCOPES.every((s) => scopes.includes(s)) || !info.email) {
          await revokeGoogleToken(tokens.refreshToken).catch(() => false);
          return back('scopes');
        }
        const err = await deps.inquiries.service.connectMailbox({ tenantId: pending.tenantId, userId: pending.userId }, { email: info.email, refreshToken: tokens.refreshToken });
        if (err) {
          await revokeGoogleToken(tokens.refreshToken).catch(() => false);
          return back(err.code === 'user' ? 'user' : 'domain');
        }
        return back('connected');
      } catch (err) {
        deps.log.warn('問い合わせの窓口のアカウントをつなげませんでした', { tenantId: pending.tenantId, err: err instanceof Error ? err.message : String(err) });
        return back(isGoogleClientError(err) ? 'client' : 'failed');
      }
    }
    // 窓口のアカウントの、AI のための許可（仕様書 第14.3.6.7節）
    if (pending.purpose === 'inquiry-mailbox-agent') {
      const code = c.req.query('code');
      const tenant = await deps.repo.findTenantById(pending.tenantId);
      return back(code && tenant && isOperational(tenant) ? await finishMailboxAgentConsent(deps, pending, code) : 'failed');
    }
    // Webの分析の担当の許可（仕様書 第34.18節）。本人の接続ではなく、会社の接続として預ける
    if (pending.purpose === 'web-review') {
      const code = c.req.query('code');
      if (!code) return back('failed');
      const tenant = await deps.repo.findTenantById(pending.tenantId);
      if (!tenant || !isOperational(tenant)) return back('failed');
      try {
        const client = await googleClient(deps, pending.tenantId);
        if (!client) return back('client');
        const tokens = await exchangeGoogleCode({ ...client, code, redirectUri: deps.oauth.redirectUri, codeVerifier: pending.codeVerifier });
        const [scopes, info] = await Promise.all([googleGrantedScopes(tokens.accessToken).catch(() => tokens.scopes), googleUserInfo(tokens.accessToken)]);
        // 読み取りの 2 つがそろわなければ預けない（一部だけ拒まれたとき）
        if (!WEB_REVIEW_SCOPES.every((s) => scopes.includes(s)) || !info.email) {
          await revokeGoogleToken(tokens.refreshToken).catch(() => false);
          return back('scopes');
        }
        await deps.webReview.service.connect({ tenantId: pending.tenantId, userId: pending.userId }, { email: info.email, refreshToken: tokens.refreshToken });
        return back('connected');
      } catch (err) {
        deps.log.warn('Webの分析の許可をつなげませんでした', { tenantId: pending.tenantId, err: err instanceof Error ? err.message : String(err) });
        return back(isGoogleClientError(err) ? 'client' : 'failed');
      }
    }
    // Google Workspace のログインの記録の担当の許可（不正の兆しの見張りの段 3。仕様書 第16.8.6節）。本人の接続ではなく、会社の接続として預ける
    if (pending.purpose === 'google-login-audit') {
      const code = c.req.query('code');
      if (!code) return back('failed');
      const tenant = await deps.repo.findTenantById(pending.tenantId);
      if (!tenant || !isOperational(tenant)) return back('failed');
      try {
        const client = await googleClient(deps, pending.tenantId);
        if (!client) return back('client');
        const tokens = await exchangeGoogleCode({ ...client, code, redirectUri: deps.oauth.redirectUri, codeVerifier: pending.codeVerifier });
        const [scopes, info] = await Promise.all([googleGrantedScopes(tokens.accessToken).catch(() => tokens.scopes), googleUserInfo(tokens.accessToken)]);
        // 読み取りの許可が無ければ預けない。会社の Google Workspace のドメインのアカウントでなければ預けない
        if (!GOOGLE_LOGIN_SCOPES.every((s) => scopes.includes(s)) || !info.email) {
          await revokeGoogleToken(tokens.refreshToken).catch(() => false);
          return back('scopes');
        }
        const email = info.email.toLowerCase();
        if (!tenant.workspaceDomain || email.split('@')[1] !== tenant.workspaceDomain.trim().toLowerCase()) {
          await revokeGoogleToken(tokens.refreshToken).catch(() => false);
          return back('domain');
        }
        await deps.repo.saveTenantCredential({
          tenantId: pending.tenantId, kind: GOOGLE_LOGIN_KIND, secretEnc: deps.box.encrypt(tokens.refreshToken), meta: { email },
          updatedBy: pending.userId, updatedAt: new Date().toISOString(),
        });
        await audit(deps, pending.tenantId, pending.userId, 'connection.google.login_audit', GOOGLE_LOGIN_KIND, { email });
        return back('connected');
      } catch (err) {
        deps.log.warn('Google のログインの記録の許可をつなげませんでした', { tenantId: pending.tenantId, err: err instanceof Error ? err.message : String(err) });
        return back(isGoogleClientError(err) ? 'client' : 'failed');
      }
    }
    const code = c.req.query('code');
    if (!code) return back('failed');
    // 要求のあとに停止された会社では接続を保存しない。停止中は Google との接続を受け付けない（仕様書 第23.8.6節）
    const tenant = await deps.repo.findTenantById(pending.tenantId);
    if (!tenant || !isOperational(tenant)) return back('failed');
    // AI のための本人の許可（仕様書 第14.3.6.4節）。今の接続とは別の表に預ける
    if (pending.purpose === 'google-agent') return back(await finishGoogleAgentConsent(deps, pending, code));
    try {
      const client = await googleClient(deps, pending.tenantId);
      if (!client) return back('failed');
      const tokens = await exchangeGoogleCode({ ...client, code, redirectUri: deps.oauth.redirectUri, codeVerifier: pending.codeVerifier });
      const [scopes, info] = await Promise.all([
        googleGrantedScopes(tokens.accessToken).catch(() => tokens.scopes), googleUserInfo(tokens.accessToken),
      ]);
      const email = info.email;
      const now = new Date().toISOString();
      await deps.repo.saveGoogleConnection({
        tenantId: pending.tenantId, userId: pending.userId, refreshTokenEnc: deps.box.encrypt(tokens.refreshToken),
        googleEmail: email, scopes, connectedAt: now, checkedAt: now,
      });
      await audit(deps, pending.tenantId, pending.userId, 'connection.google.connect', pending.userId, { googleEmail: email, scopes });
      const who = await deps.repo.findUserById(pending.tenantId, pending.userId);
      if (who) importGooglePhoto(deps, pending.tenantId, who, email, info.picture);
      return back('connected');
    } catch (err) {
      deps.log.warn('Google との接続に失敗しました', { tenantId: pending.tenantId, err: err instanceof Error ? err.message : String(err) });
      // 会社のクライアントの誤りは、もう一度押しても直らない。管理者に伝えるよう知らせる（第14.3.3節）
      return back(isGoogleClientError(err) ? 'client' : 'failed');
    }
  });

  /**
   * ログインの戻りを受ける（仕様書 第16.1.2節）。
   *
   * @remarks
   * **運営のホストで受ける。** Google は HTTPS を要求する（例外は `localhost`）ため、
   * テナントごとのホストをリダイレクト先にできない。
   *
   * ここでは Cookie を張らない。`Domain` を付けない Cookie は、
   * このホストでしか効かないためである。代わりに 1 回限りの引換券を渡す。
   */
  app.get('/google/login-callback', async (c) => {
    const pending = deps.loginStates.take(c.req.query('state') ?? '');
    if (!pending) return c.text('ログインの要求が無効か、期限が切れています。もう一度お試しください。', 400);
    // 失敗しても、どこまで合っていたかは示さない（登録の有無を外から測らせない）
    const back = (result: string) =>
      c.redirect(`${pending.returnTo}${pending.returnTo.includes('?') ? '&' : '?'}login=${result}`);
    if (c.req.query('error')) return back('cancelled');
    const code = c.req.query('code');
    const login = deps.auth.login;
    if (!code || !login) return back('failed');

    try {
      const tenant = await deps.repo.findTenantById(pending.tenantId);
      // 停止中・緊急停止の会社にはログインさせない（第23.8.6節）。解約済みの会社は、データを書き出すためにログインできる（第23.3.3節）
      if (!tenant || (!isOperational(tenant) && tenant.status !== 'cancelled')) return back('failed');
      const { accessToken } = await exchangeGoogleLoginCode({
        clientId: login.clientId, clientSecret: login.clientSecret,
        code, redirectUri: login.redirectUri, codeVerifier: pending.codeVerifier,
      });
      const { email, picture, emailVerified } = await googleUserInfo(accessToken);
      if (!email) return back('failed');
      // Google が確かめていないメールアドレスでは入れない（そのドメインのアドレスで作っただけのアカウントで、利用者を名乗らせない）
      if (emailVerified === false) return back('denied');
      const address = email.toLowerCase();

      // 同じアドレスの拒否が続いて締め出している間は、ログインを受けない（第16.8.3節、Q-219）。締め出しの間の試みも拒否として数える
      if (await deps.security.loginLocked(tenant.id, address)) {
        await audit(deps, tenant.id, 'system', 'auth.login.denied', address, { reason: '締め出している間', kind: 'locked' });
        return back('denied');
      }
      // ドメインが会社のものであり、かつその会社の利用者として登録されていること（第16.1.2節）
      const domain = email.split('@')[1];
      const user = tenant.workspaceDomain && domain === tenant.workspaceDomain
        ? await deps.repo.findUserByEmail(tenant.id, email)
        : null;
      if (!user || user.status !== 'active') {
        // 理由を分けて残す（止めたアカウントの試みを見つけるため。第16.8.4節）。画面への答えは分けない
        const kind = domain !== tenant.workspaceDomain ? 'domain' : user ? 'disabled' : 'unregistered';
        await audit(deps, tenant.id, 'system', 'auth.login.denied', address, {
          reason: kind === 'domain' ? 'ドメインが違う' : kind === 'disabled' ? '止めたアカウント' : '登録されていない利用者', kind,
        });
        await deps.security.afterDenial(tenant.id, address).catch(() => false);
        return back('denied');
      }
      const ticket = deps.handoffs.issue({ tenantId: tenant.id, userId: user.id, ...(pending.browser ? { browser: pending.browser } : {}) });
      // ログインのたびに、Google のプロフィール写真を取り込み直す（第6.5.1.1節。待たない）
      importGooglePhoto(deps, tenant.id, user, email, picture);
      return c.redirect(`${pending.returnTo}?ticket=${encodeURIComponent(ticket)}`);
    } catch (err) {
      deps.log.warn('ログインに失敗しました', {
        tenantId: pending.tenantId, err: err instanceof Error ? err.message : String(err),
      });
      return back('failed');
    }
  });
  return app;
}

/** 接続のあとに戻す画面。要求を送った画面のオリジン（テナントのサブドメイン）と、個人設定を開く印。 */
export function returnTo(c: Context<AppEnv>, path = ''): string {
  const origin = c.req.header('origin') ?? (() => {
    const ref = c.req.header('referer');
    try { return ref ? new URL(ref).origin : ''; } catch { return ''; }
  })();
  // 正規表現の特別な文字をすべてエスケープする（`.` だけでは足りない）
  const baseDomain = (process.env['BASE_DOMAIN'] ?? 'lvh.me').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ok = new RegExp(`^https?://([a-z0-9-]+\\.(${baseDomain}|localhost)|localhost)(:\\d+)?$`).test(origin);
  const tenantQuery = c.req.header('x-tenant') ? `?tenant=${encodeURIComponent(c.req.header('x-tenant')!)}` : '';
  return ok ? `${origin}${path || '/'}${tenantQuery}` : `${path || '/'}${tenantQuery}`;
}
