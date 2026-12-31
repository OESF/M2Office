/**
 * @file API サーバーの起動口。ルートと認証・テナント解決の順序を組み立てる。
 *
 * 画面が使う API と外部公開 API は同じものであり、画面専用の抜け道を作らない。
 * テナントの解決はすべての要求に、利用者の確認はログイン以外のすべてに掛ける。
 *
 * @see 仕様書 第13.1節 公開の方針（A-1・A-2）
 */

import { driveFilesFor } from './drive-files.js';
import { serve } from '@hono/node-server';
import { readFileSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { defaultGeminiModels, isDemoTenantId, seedBriefTopics, warnHotSwapModels, withAiUsage, appPath, writeRuntimeBeat, RUNTIME_BEAT_INTERVAL_MS } from '@m2office/core';
import { buildDeps, companyView, fileStorageDir } from './context.js';
import { authenticate, demoRestrictions, resolveTenant, type AppEnv } from './middleware/tenant.js';
import { demoLoginRoute, demoSignupRoute, demoTermsRoute, demoView } from './demo.js';
import { attachVoiceRelay } from './voice/relay.js';
import { attachReceptionRelay } from './voice/reception-relay.js';
import { onUnexpectedError, requestLogger } from './middleware/logging.js';
import { agentsRoute } from './routes/agents.js';
import { jobsRoute } from './routes/jobs.js';
import { briefsRoute } from './routes/briefs.js';
import { mailRoute } from './routes/mail.js';
import { runsRoute } from './routes/runs.js';
import { approvalsRoute } from './routes/approvals.js';
import { secretaryRoute } from './routes/secretary.js';
import { ensureMorningBrief, ensureWeeklyBrief } from './secretary/morning.js';
import { authRoute } from './routes/auth.js';
import { machineAdminRoute } from './routes/machine-admin.js';
import { securityTxtRoute } from './routes/security-txt.js';
import { notificationsRoute } from './routes/notifications.js';
import { schedulesRoute } from './routes/schedules.js';
import { cardsRoute } from './routes/cards.js';
import { inventoryRoute } from './routes/inventory.js';
import { appFunctionsRoute } from './routes/app-functions.js';
import { adminAppsRoute } from './routes/admin-apps.js';
import { columnsRoute } from './routes/columns.js';
import { inquiriesRoute } from './routes/inquiries.js';
import { competitorsRoute } from './routes/competitors.js';
import { announcementsRoute } from './routes/announcements.js';
import { siteUpdatesRoute } from './routes/site-updates.js';
import { companyDesignRoute } from './routes/company-design.js';
import { contractsRoute } from './routes/contracts.js';
import { salesDocsRoute } from './routes/sales-docs.js';
import { quotesRoute } from './routes/quotes.js';
import { tlsAskRoute } from './routes/tls-ask.js';
import { listenHost } from './listen.js';
import { reservationsRoute } from './routes/reservations.js';
import { subsidiesRoute } from './routes/subsidies.js';
import { decisionsRoute } from './routes/decisions.js';
import { membersRoute } from './routes/members.js';
import { memberCardRoute } from './routes/member-card.js';
import { printDesignsRoute } from './routes/print-designs.js';
import { mediaStudioRoute } from './routes/media-studio.js';
import { libraryRoute } from './routes/library.js';
import { receptionRoute, receptionInviteRoute } from './routes/reception.js';
import { expensesRoute } from './routes/expenses.js';
import { accountingRoute } from './routes/accounting.js';
import { crmRoute } from './routes/crm.js';
import { projectsRoute } from './routes/projects.js';
import { companyRulesRoute } from './routes/company-rules.js';
import { expenseEntryRoute } from './routes/expense-entry.js';
import { receptionKioskRoute } from './routes/reception-kiosk.js';
import { webReviewRoute } from './routes/web-review.js';
import { inventoryHooksRoute } from './routes/inventory-hooks.js';
import { signageRoute } from './routes/signage.js';
import { signagePlayRoute } from './routes/signage-play.js';
import { hrTerminalRoute } from './routes/hr-terminal.js';
import { lineHooksRoute } from './routes/line-hooks.js';
import { chatHooksRoute, CHAT_HOOK_PATH } from './routes/chat-hooks.js';
import { ChatSecretaryBridge, GoogleChatReplySender, MockChatReplySender } from './chat/bridge.js';
import { ChatPubSubPoller } from './chat/pubsub.js';
import { unsubscribeRoute } from './routes/unsubscribe.js';
import { columnsPublicRoute } from './routes/columns-public.js';
import { inventoryPublicRoute } from './routes/inventory-public.js';
import { formsPublicRoute } from './routes/forms-public.js';
import { surveyPublicRoute } from './routes/survey-public.js';
import { siteChatPublicRoute } from './routes/site-chat-public.js';
import { siteChatAdminRoute } from './routes/site-chat-admin.js';
import { callHooksRoute } from './routes/call-hooks.js';
import { slideImagesPublicRoute } from './routes/slide-images.js';
import { slideDecksRoute } from './routes/slide-decks.js';
import { slideThemesRoute } from './routes/slide-themes.js';
import { noticesRoute } from './routes/notices.js';
import { memosRoute } from './routes/memos.js';
import { exportsRoute } from './routes/exports.js';
import { extensionAppsRoute } from './routes/extension-apps.js';
import { adminRoute } from './routes/admin.js';
import { mcpConnectionsRoute } from './routes/mcp-connections.js';
import { meRoute } from './routes/me.js';
import { closingRoute } from './routes/closing.js';
import { filesRoute } from './routes/files.js';
import { dashboardRoute } from './routes/dashboard.js';
import { effectRoute } from './routes/effect.js';
import { helpRoute } from './routes/help.js';
import { onboardingRoute } from './routes/onboarding.js';
import { extensionsRoute } from './routes/extensions.js';
import { accessRoute, compartmentsRoute, groupsRoute } from './routes/access.js';
import { connectionsRoute, myGoogleRoute, oauthCallbackRoute, returnTo } from './routes/connections.js';
import { googleAgentAdminRoute, myGoogleAgentRoute } from './routes/google-agent.js';
import { myConnectionsRoute } from './routes/connection-auth.js';
import { myCanvaRoute } from './routes/canva.js';
import { debugRoute } from './routes/debug.js';
import { supportAccessRoute } from './routes/support-access.js';
import { hrRoute } from './routes/hr.js';
import { hrSelfRoute } from './routes/hr-self.js';
import { hrPhotosRoute } from './routes/hr-photos.js';

/**
 * API サーバー。
 *
 * @remarks
 * 画面が使う API と外部公開 API は同じものである（仕様書 第13.1節 A-1・A-2）。
 * 画面専用の抜け道を作らない。SPA 構成により、これは構造として保たれる。
 */
const deps = buildDeps();

/**
 * 会社の画面の入口（Chat に返すリンクに使う）。`APP_BASE_URL` の `{tenant}` をサブドメインに置き換える（ワーカーと同じ）。
 */
const tenantAppUrl = (subdomain: string): string =>
  (process.env['APP_BASE_URL'] ?? `http://{tenant}.${process.env['BASE_DOMAIN'] ?? 'lvh.me'}:${process.env['WEB_PORT'] ?? 3100}`).replace('{tenant}', subdomain);

/**
 * サーバーの版（ルートの `package.json`。仕様書 第6.1.1.1節）。起動のときに 1 度だけ読む。
 *
 * @remarks 画面は自分の版と比べ、違えば再読み込みを促す（開いたままのタブが古い版のまま残るため）。
 */
const SERVER_VERSION: string | null = (() => {
  try {
    return (JSON.parse(readFileSync(appPath('package.json'), 'utf-8')) as { version: string }).version;
  } catch {
    return null;
  }
})();
const app = new Hono<AppEnv>();

/**
 * 別オリジンからの呼び出しを許す相手。
 *
 * @remarks
 * 画面は開発サーバーの転送を通すため、通常は同一オリジンであり CORS は使わない。
 * ここで許すのはテナントのサブドメインだけである。
 * 任意のオリジンを許すと、Cookie を伴う要求を他のサイトから送られてしまう。
 */
// 正規表現の特別な文字をすべてエスケープする（`.` だけでは足りない。CodeQL の js/incomplete-sanitization）
const baseDomain = (process.env['BASE_DOMAIN'] ?? 'lvh.me').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const allowedOrigin = new RegExp(`^https?://[a-z0-9-]+\\.(${baseDomain}|localhost)(:\\d+)?$`);
app.use('*', requestLogger(deps.log));
app.onError(onUnexpectedError(deps.log));
app.use('*', cors({
  origin: (origin) => (allowedOrigin.test(origin) ? origin : null),
  credentials: true,
  allowHeaders: ['content-type', 'x-csrf-token', 'x-tenant', 'x-user', 'x-request-id'],
  exposeHeaders: ['x-request-id'],
}));

// 画面全体の安全のための見出し（2026-10-12 の点検）。種類を推測させない・参照元を外へ渡しすぎない・ほかのサイトの枠の中で開かせない
// （承認のボタンを透明な枠で押させる攻撃を防ぐ）。会社の Web サイトに埋め込む公開のページ（在庫・コラム）は、枠の中で開けるよう除く。
// 道ごとに付けた見出し（ファイルの CSP など）は上書きしない
app.use('*', async (c, next) => {
  await next();
  if (!c.res.headers.has('x-content-type-options')) c.header('X-Content-Type-Options', 'nosniff');
  if (!c.res.headers.has('referrer-policy')) c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!c.req.path.startsWith('/v1/public/') && !c.res.headers.has('x-frame-options')) c.header('X-Frame-Options', 'SAMEORIGIN');
});

app.get('/health', (c) => c.json({ ok: true, service: 'api' }));
// 証明書を取ってよいかを Caddy に答える口（第20.4.6節。機械の中からだけ）
app.route('/internal/tls-allowed', tlsAskRoute(deps.repo));

// テナントの解決はすべてに、利用者の確認はログイン以外のすべてに掛ける
// Google からの戻りは、テナントの判定とログインより前に受ける（state で照合する。仕様書 第14.3.3節）
app.route('/v1/oauth', oauthCallbackRoute(deps));
// 予約の受け口（第29.13.1節）。予約のシステムがログインの無いまま呼ぶ。URL の鍵から会社を引くため、会社の判定より前に置く
app.route('/v1/hooks/inventory', inventoryHooksRoute(deps));
// 外からの呼び出し（第54.5.6節）。外のシステムの Webhook がログインの無いまま呼ぶ。URL の鍵から会社を引くため、会社の判定より前に置く
app.route('/v1/hooks/calls', callHooksRoute(deps));
// 在庫の Web への公開（第29.12.1節）。会社の Web サイトに貼られ、ログインの無い人が読む。URL の鍵から会社を引くため、会社の判定より前に置く
app.route('/v1/public/inventory', inventoryPublicRoute(deps));
// コラムの貼るだけのページ（第32.18.4節）。在庫の公開と同じく、会社の判定とログインより前に置く
app.route('/v1/public/columns', columnsPublicRoute(deps));
// 拡張機能の Web のフォーム（第54.5.5節）。会社のサイトに貼られ、ログインの無い人が開いて送る。在庫の公開と同じく、会社の判定とログインより前に置く
app.route('/v1/public/forms', formsPublicRoute(deps));
// 満足度の答えのページ（第60.19.5節）。お客様がメールのリンクからログイン無しで開く。URL の鍵から会社を引くため、会社の判定より前に置く
app.route('/v1/public/survey', surveyPublicRoute(deps));
// サイトのチャット（第51.8節）。会社のサイトに貼られ、ログインの無いお客様が質問する。Web のフォームと同じく、会社の判定とログインより前に置く
app.route('/v1/public/site-chat', siteChatPublicRoute(deps));
// スライドの画像の使い捨ての道（第9.4.2節「段 2」）。Google スライドが画像を貼るときに 1 度だけ読む
app.route('/v1/public/slide-images', slideImagesPublicRoute(deps));
// LINE 公式アカウントの受け口（仕様書 第33.19節）。会社の判定とログインより前に置く
app.route('/v1/hooks/line', lineHooksRoute(deps));
// 会社の Chat アプリの受け口（仕様書 第10.16.3節、ADR-0138）。Google Chat がログインの無いまま呼ぶ。会社の判定とログインより前に置く
const chatMockReplies = new MockChatReplySender();
const chatGoogleReplies = new GoogleChatReplySender({ repo: deps.repo, box: deps.box });
const chatBridge = new ChatSecretaryBridge({
  repo: deps.repo, secretary: deps.secretary, store: deps.chatInbox, log: deps.log, debug: deps.debug, chatEntrance: deps.chatEntrance,
  senderFor: (tenantId) => (deps.connector.sourceFor(tenantId) === 'mock' ? chatMockReplies : chatGoogleReplies),
  appUrl: async (tenantId) => tenantAppUrl((await deps.repo.findTenantById(tenantId))?.subdomain ?? ''),
  agentNames: async (tenantId) => { const view = await deps.tenantView(tenantId); return (agentId) => view.agents.find((a) => a.id === agentId)?.name; },
});
app.route(CHAT_HOOK_PATH, chatHooksRoute(deps, chatBridge));
// まとめてのメールの配信の停止（第27.9.1節）。受け取った人がログインなしに開く。URL の鍵から会社を決めるため、会社の判定より前に置く
app.route('/v1/unsubscribe', unsubscribeRoute(deps));
// ローカルの形の機械の管理者（第8.6.3節）。会社の判定より前に置く（データベースが止まっても機械の様子を見られるように）
app.route('/v1/machine-admin', machineAdminRoute(deps));
// 脆弱性の報告の窓口（RFC 9116。第16.11.3節 G-11）。会社の判定より前に受ける
app.route('/v1/security.txt', securityTxtRoute());
// 体験版のゲストのログイン（第23.3.2節）。会社はゲストの ID から決まるため、会社の判定より前に置く
app.route('/v1/demo-login', demoLoginRoute(deps));
// 体験版を自分で申し込む口（第23.3.2節「自分で申し込む」）。体験用の会社はここで作るため、会社の判定より前に置く
app.route('/v1/demo-signup', demoSignupRoute(deps));
app.use('/v1/*', async (c, next) => (c.req.path.startsWith('/v1/machine-admin/') ? next() : resolveTenant(deps)(c, next)));
app.route('/v1/auth', authRoute(deps));
// サイネージの再生のページ（第31.9.1節）。ログインを使わず、画面の鍵で名乗る。会社はアドレスで決まるため、会社の判定の後・ログインの確かめより前に置く
app.route('/v1/signage-play', signagePlayRoute(deps, SERVER_VERSION));
// 共有の端末の打刻の画面（第30.6.3節）。ログインを使わず、端末の鍵で名乗る（サイネージの再生と同じ）
app.route('/v1/hr-terminal', hrTerminalRoute(deps));
// 会員証のページと LINE の入口（第40.5節）。お客様がログインなしに開く。会社はアドレスで決まり、会員は鍵つきの URL で決まる
app.route('/v1/member-card', memberCardRoute(deps));
// 受付の QR のアドレスを来訪者がスマホで開いたページ（第56.6節）。ログインなし。会社はアドレスで決まり、予定は鍵つきの URL で決まる
app.route('/v1/reception-invite', receptionInviteRoute(deps));
// 受付の端末（第56.4節）。ログインを使わず、端末の鍵で名乗る（サイネージの再生と同じ）
app.route('/v1/reception-kiosk', receptionKioskRoute(deps));
// アカウントの無い人が、自分のスマホで経費を入れるページ（第57.3.1節）。ログインなし。本人は、登録の QR で受け取った鍵（クッキー）で名乗る
app.route('/v1/expense-entry', expenseEntryRoute(deps));
app.use('/v1/*', async (c, next) =>
  c.req.path.startsWith('/v1/auth/') || c.req.path.startsWith('/v1/signage-play/') || c.req.path.startsWith('/v1/member-card/') || c.req.path.startsWith('/v1/hr-terminal/') || c.req.path.startsWith('/v1/reception-invite/') || c.req.path.startsWith('/v1/reception-kiosk/') || c.req.path === '/v1/expense-entry' || c.req.path.startsWith('/v1/expense-entry/')
    ? next() : authenticate(deps)(c, next));
// 体験用の会社で止める操作（第23.3.2節「ゲストのロール」）
app.use('/v1/*', demoRestrictions());
// AI の利用の持ち主と用途（仕様書 第6.6.2節）。この要求の中で呼ぶ AI を、本人と口の名前で記録し、本人の上限で確かめる
app.use('/v1/*', async (c, next) => {
  const user = c.get('ctx')?.user;
  if (!user) return next();
  const seg = c.req.path.split('/')[2] || 'other';
  return withAiUsage({ userId: user.id, purpose: seg === 'secretary' ? 'secretary' : `api:${seg}` }, () => next());
});
// デバッグモード（仕様書 第20.4.1節「デバッグモード」）: 本人の呼び出しが失敗したら、パス・番号・理由を記録に残す
if (deps.debug) {
  app.use('/v1/*', async (c, next) => {
    await next();
    const ctx = c.get('ctx');
    if (c.res.status < 400 || !ctx?.user || c.req.path.startsWith('/v1/debug')) return;
    const body = await c.res.clone().text().catch(() => '');
    deps.debug?.add(ctx.tenant.id, ctx.user.id, 'error', `${c.req.method} ${c.req.path} → ${c.res.status}`, { status: c.res.status, body: body.slice(0, 2000) });
  });
}

app.get('/v1/me', async (c) => {
  const ctx = c.get('ctx');
  const auth = c.get('auth');
  // 運営のサポートの代理アクセス（第23.6.1節）。管理者ページだけを出し、本人のための準備（ブリーフの用意など）は行わない
  if (auth.method === 'proxy') {
    return c.json({
      tenant: { ...ctx.tenant, ...(await companyView(deps, ctx.tenant)) },
      user: { ...ctx.user, displayName: `運営のサポート（${auth.operatorLabel}）` },
      photo: null, photoSource: null, serverVersion: SERVER_VERSION, deployment: deps.ai.deployment(), auth: { method: 'proxy' }, csrfToken: auth.csrfToken,
      workspaceSource: deps.connector.sourceFor(ctx.tenant.id), debug: false,
      proxy: { scope: auth.scope, expiresAt: auth.expiresAt, operator: auth.operatorLabel },
    });
  }
  // 本人のアバター（第6.5.1.1節・第6.5.1.2節）。本人が入れた画像を先に、無ければ Google の写真。入れ直すと URL が変わり、画面が新しい写真を読む
  const photo = await deps.repo.getUserPhoto(ctx.tenant.id, ctx.user.id);
  // Google の写真が無ければ、人事の台帳の顔写真を使う（第30.5.4節）
  const hrPhoto = photo ? null : await deps.hr.service.photoOfUser(ctx.tenant.id, ctx.user.id);
  // 朝のブリーフの定時実行を、まだなら秘書が用意する（仕様書 第9.5.5.1節）。応答は待たせない
  // 週次ブリーフの定時実行も、まだなら秘書が用意する（仕様書 第9.5.5節、ADR-0048）。朝のブリーフの後に（同じ設定を書き換えるため）
  void ensureMorningBrief(deps, ctx.tenant.id, ctx.user.id)
    .catch((err) => deps.log.warn('朝のブリーフを用意できませんでした', { err }))
    .then(() => ensureWeeklyBrief(deps, ctx.tenant.id, ctx.user.id))
    .catch((err) => deps.log.warn('週次ブリーフを用意できませんでした', { err }));
  // 朝のブリーフの関心の分野を、まだなら秘書が役職などから選ぶ（第9.5.5.1.1節、ADR-0047）。応答は待たせない
  void deps.ai.llmFor(ctx.tenant.id)
    .then((llm) => seedBriefTopics(deps.repo, llm, ctx.tenant.id, ctx.user.id))
    .catch((err) => deps.log.warn('朝のブリーフの関心の分野を選べませんでした', { err }));
  const expenses = await deps.expenses.access(ctx.tenant.id, ctx.user.id);
  return c.json({
    // 画面に出す会社名は、会社情報の正式な会社名（仕様書 第6.6.1節）。入っていなければ申し込みのときの名前
    tenant: {
      ...ctx.tenant, ...(await companyView(deps, ctx.tenant)),
      // 停止の予告（止める予定の日時。画面の上の帯に出す。第23.8.6節）
      suspendAt: await deps.opsSide.suspendAt(ctx.tenant.id).catch(() => null),
    },
    user: ctx.user,
    photo: photo ? `/v1/me/photo?v=${encodeURIComponent(photo.fetchedAt)}`
      : hrPhoto ? `/v1/hr-photos/${encodeURIComponent(hrPhoto.employeeId)}?v=${encodeURIComponent(hrPhoto.photoAt)}` : null,
    // いま出しているアバターの出どころ（個人設定で「削除」を出すか決める。第6.5.1.2節）
    photoSource: photo ? photo.source : hrPhoto ? 'hr' : null,
    // サーバーの版。画面の版と違えば、画面が再読み込みを促す（第6.1.1.1節）
    serverVersion: SERVER_VERSION,
    // 配備の形（ローカルの形なら、管理者ページに「機械」を出す。第8.6.7節）
    deployment: deps.ai.deployment(),
    auth: { method: auth.method },
    csrfToken: auth.method === 'session' ? auth.csrfToken : null,
    // 値の出どころは会社ごと（ADR-0022）
    workspaceSource: deps.connector.sourceFor(ctx.tenant.id),
    // 名刺管理を使えるか（会社の入り切りと利用範囲。仕様書 第27.2節）。使えなければ左ペインに「名刺」を出さない
    cards: !!(await deps.cards.access(ctx.tenant.id, ctx.user.id)),
    // 在庫管理を使えるか（会社の入り切りと利用範囲。仕様書 第29.2節）。使えなければ左ペインに「在庫管理」を出さない
    inventory: !!(await deps.inventory.access(ctx.tenant.id, ctx.user.id)),
    // サイネージを使えるか（会社の入り切りと利用範囲。仕様書 第31.2節）。使えなければ左ペインに「サイネージ」を出さない
    signage: !!(await deps.signage.access(ctx.tenant.id, ctx.user.id)),
    // Web のコラムを使えるか（会社の入り切りと利用範囲。仕様書 第32.18.1節）。使えなければ左ペインに「コラムの作成」を出さない
    webColumns: !!(await deps.columns.access(ctx.tenant.id, ctx.user.id)),
    // 問い合わせの記録を使えるか（会社の入り切りと利用範囲。仕様書 第33.17節）。使えなければ左ペインに「問い合わせの記録」を出さない
    inquiries: !!(await deps.inquiries.access(ctx.tenant.id, ctx.user.id)),
    // 競合の分析を使えるか（会社の入り切りと利用範囲。仕様書 第36.18節）。使えなければ左ペインに「競合の分析」を出さない
    competitors: !!(await deps.competitors.access(ctx.tenant.id, ctx.user.id)),
    // お知らせの作成を使えるか（会社の入り切りと利用範囲。仕様書 第35.17節）
    announcements: !!(await deps.announcements.access(ctx.tenant.id, ctx.user.id)),
    // Webの分析を使えるか（会社の入り切りと利用範囲。仕様書 第34.18節）
    webReview: !!(await deps.webReview.access(ctx.tenant.id, ctx.user.id)),
    // 契約の管理を使えるか（会社の入り切りと利用範囲。仕様書 第38章）
    contracts: !!(await deps.contracts.access(ctx.tenant.id, ctx.user.id)),
    // 販売の書類と受注を使えるか（会社の入り切りと利用範囲。仕様書 第42章）
    salesDocs: !!(await deps.salesDocs.access(ctx.tenant.id, ctx.user.id)),
    // 予約を使えるか（会社の入り切りと利用範囲。仕様書 第37章）
    reservations: !!(await deps.reservations.access(ctx.tenant.id, ctx.user.id)),
    // 補助金・助成金の案内を使えるか（会社の入り切りと利用範囲。仕様書 第39章）
    subsidies: !!(await deps.subsidies.access(ctx.tenant.id, ctx.user.id)),
    // 意思決定支援を使えるか（会社の入り切りと利用範囲。仕様書 第43章）
    decisions: !!(await deps.decisions.access(ctx.tenant.id, ctx.user.id)),
    // 会員とポイントを使えるか（会社の入り切りと利用範囲。仕様書 第40章）
    members: !!(await deps.members.access(ctx.tenant.id, ctx.user.id)),
    // 販促物の作成を使えるか（会社の入り切りと利用範囲。仕様書 第41章）
    printDesigns: !!(await deps.printDesigns.access(ctx.tenant.id, ctx.user.id)),
    mediaStudio: !!(await deps.mediaStudio.access(ctx.tenant.id, ctx.user.id)),
    library: !!(await deps.library.access(ctx.tenant.id, ctx.user.id)),
    // サイトの更新を使えるか（会社の入り切りと利用範囲。仕様書 第45章）
    siteUpdates: !!(await deps.siteUpdates.access(ctx.tenant.id, ctx.user.id)),
    // AI の受付を使えるか（会社の入り切りと利用範囲。仕様書 第56章）
    reception: !!(await deps.reception.access(ctx.tenant.id, ctx.user.id)),
    // 経費の精算を使えるか（会社の入り切りと利用範囲。仕様書 第57章）
    expenses: !!expenses,
    // 経費の担当か（制度の変更の知らせを受け取る人。第59.12.7節）
    expenseOfficer: !!expenses?.officerUserIds.includes(ctx.user.id),
    // 会計でできること（経理の担当・見るだけの人・担当を決める管理者・給与をつなぐ人事の担当。仕様書 第58.13節）
    accounting: await deps.accounting.roles({ tenantId: ctx.tenant.id, userId: ctx.user.id }),
    // お客様との関係を使えるか（会社の入り切りと利用範囲。仕様書 第60章）
    crm: !!(await deps.crm.access(ctx.tenant.id, ctx.user.id)),
    // プロジェクト管理を使えるか（会社の入り切りと利用範囲。仕様書 第62章）
    projects: !!(await deps.projects.access(ctx.tenant.id, ctx.user.id)),
    // 秘書に Google ドライブのファイルを渡せるか（会社のファイル選びの API キーと本人の Google の接続。第10.10.8節）
    driveFiles: await driveFilesFor(deps).available({ tenantId: ctx.tenant.id, userId: ctx.user.id }).catch(() => false),
    // 人事・給与の担当者の画面を使えるか（会社の入り切りと人事区画。仕様書 第30.2節）
    hr: !!(await deps.hr.access(ctx.tenant.id, ctx.user.id)),
    // 本人の「給与・勤怠」を使えるか（台帳に結び付いているか。同じメールアドレスなら自動で結び付く。第30.25節）
    hrSelf: !!(await deps.hr.attendance.selfEmployee(ctx.tenant.id, ctx.user.id)),
    // デバッグモードか（仕様書 第20.4.1節「デバッグモード」）。画面の上の帯に「Debug mode」を出し、記録を見る入口を出す
    debug: !!deps.debug,
    // 体験版の様子（期限・規約への同意・AI の上限。第23.3.2節）。体験用の会社でなければ null
    demo: await demoView(deps, ctx.tenant.id),
    // 管理者のセットアップウィザードを出すか（第6.10.3節、ADR-0130）。会社として終えるまで、管理者のログインのたびに出す。体験版には出さない
    setupWizard: ctx.user.roles.includes('admin') && !isDemoTenantId(ctx.tenant.id)
      && !(await deps.repo.getTenantSettings(ctx.tenant.id)).onboarding.wizardDoneAt,
    // 文字の大きさ（個人設定の「表示」。仕様書 第6.1節、ADR-0122）。画面は読み込んですぐに当てる
    display: (await deps.repo.getUserSettings(ctx.tenant.id, ctx.user.id)).display,
  });
});
app.route('/v1/me/google', myGoogleRoute(deps));
app.route('/v1/me/google-agent', myGoogleAgentRoute(deps));
// 本人の「給与・勤怠」（人事・給与の段 2。仕様書 第30.25節）。/v1/me より先に置く
app.route('/v1/me/hr', hrSelfRoute(deps));
// 認証の要る会社の接続（Slack など）の、本人の接続と取り消し（仕様書 第6.5.9節・第12.11.6.3節）
app.route('/v1/me/connections', myConnectionsRoute(deps, returnTo));
app.route('/v1/me/canva', myCanvaRoute(deps, returnTo));
// 体験版の利用規約への同意（第23.3.2節「最初のログイン」）
app.route('/v1/me/demo', demoTermsRoute(deps));
app.route('/v1/me', meRoute(deps));
// 外部のアプリの機能の道（第13.4.1節・第13.4.2節）。画面の道より先に置く（業務の依頼・お知らせ・予約・在庫などは、同じ道をアプリの鍵でも呼ぶ。
// アプリの鍵でなければ画面の道へ回す）
app.route('/v1', appFunctionsRoute(deps));
app.route('/v1/agents', agentsRoute(deps));
app.route('/v1/slide-decks', slideDecksRoute(deps));
app.route('/v1/slide-themes', slideThemesRoute(deps));
app.route('/v1/jobs', jobsRoute(deps));
app.route('/v1/briefs', briefsRoute(deps));
// メールの画面（第9.5.1.1節）。本人だけ
app.route('/v1/mail', mailRoute(deps));
app.route('/v1/runs', runsRoute(deps));
app.route('/v1/approvals', approvalsRoute(deps));
app.route('/v1/secretary', secretaryRoute(deps));
app.route('/v1/notifications', notificationsRoute(deps));
app.route('/v1/schedules', schedulesRoute(deps));
app.route('/v1/cards', cardsRoute(deps));
app.route('/v1/inventory', inventoryRoute(deps));
app.route('/v1/columns', columnsRoute(deps));
app.route('/v1/inquiries', inquiriesRoute(deps));
app.route('/v1/competitors', competitorsRoute(deps));
app.route('/v1/announcements', announcementsRoute(deps));
app.route('/v1/site-updates', siteUpdatesRoute(deps));
app.route('/v1/contracts', contractsRoute(deps));
app.route('/v1/sales', salesDocsRoute(deps));
app.route('/v1/quotes', quotesRoute(deps));
// まだ対応していない制度の変更（仕様書 第59.7.1節）。公の制度のことなので、会社のだれにでも返す
app.get('/v1/law-gaps', async (c) => c.json({ rows: await deps.lawBulletins.gaps(c.get('ctx').tenant.id) }));
// 消費税の税率の表（読むだけ。直すのは運営のマスター管理画面。仕様書 第15.1.1.1節）
app.get('/v1/tax-rates', async (c) => c.json({ rows: await deps.taxRates() }));
app.route('/v1/reservations', reservationsRoute(deps));
app.route('/v1/subsidies', subsidiesRoute(deps));
app.route('/v1/decisions', decisionsRoute(deps));
app.route('/v1/members', membersRoute(deps));
app.route('/v1/print-designs', printDesignsRoute(deps));
app.route('/v1/media', mediaStudioRoute(deps));
app.route('/v1/library', libraryRoute(deps));
app.route('/v1/reception', receptionRoute(deps));
app.route('/v1/expenses', expensesRoute(deps));
app.route('/v1/accounting', accountingRoute(deps));
app.route('/v1/crm', crmRoute(deps));
app.route('/v1/projects', projectsRoute(deps));
app.route('/v1/company-rules', companyRulesRoute(deps));
app.route('/v1/web-review', webReviewRoute(deps));
app.route('/v1/signage', signageRoute(deps));
app.route('/v1/hr', hrRoute(deps));
// 従業員の顔写真（社内の全員が見られる。第30.5.4節）
app.route('/v1/hr-photos', hrPhotosRoute(deps));
app.route('/v1/notices', noticesRoute(deps));
app.route('/v1/memos', memosRoute(deps));
app.route('/v1/exports', exportsRoute(deps));
app.route('/v1/extension-apps', extensionAppsRoute(deps));
// 会社の見た目（第46章。管理者だけ）
app.route('/v1/admin/company-design', companyDesignRoute(deps));
// サイトのチャットの管理（第51.10節。管理者だけ）
app.route('/v1/admin/site-chat', siteChatAdminRoute(deps));
app.route('/v1/admin/dashboard', dashboardRoute(deps));
// 効果の欄と効果のレポート（第6.7.13節。管理者だけ）
app.route('/v1/admin/effect', effectRoute(deps));
app.route('/v1/admin/extensions', extensionsRoute(deps));
app.route('/v1/admin/groups', groupsRoute(deps));
app.route('/v1/admin/access', accessRoute(deps));
app.route('/v1/admin/compartments', compartmentsRoute(deps));
app.route('/v1/admin/connections/mcp', mcpConnectionsRoute(deps));
app.route('/v1/admin/connections/google-agent', googleAgentAdminRoute(deps));
app.route('/v1/admin/connections', connectionsRoute(deps));
app.route('/v1/admin/support', supportAccessRoute(deps));
app.route('/v1/admin/apps', adminAppsRoute(deps));
app.route('/v1/admin', adminRoute(deps));
app.route('/v1/files', filesRoute(deps));
// 会社の解約とデータの書き出し（第23.3.3節）
app.route('/v1/closing', closingRoute(deps));
app.route('/v1/help', helpRoute(deps));
app.route('/v1/debug', debugRoute(deps));
app.route('/v1/onboarding', onboardingRoute(deps));

const port = Number(process.env['API_PORT'] ?? 3101);
const hostname = listenHost();
const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  const models = defaultGeminiModels();
  deps.log.info('待ち受けを開始しました', {
    host: hostname,
    port: info.port,
    connector: process.env['CONNECTOR_MODE'] ?? 'mock',
    mockTenants: process.env['CONNECTOR_MOCK_TENANTS'] || undefined,
    llm: deps.llm.name,
    // どのモデルで動いているかを、起動のときに残す（費用の追跡に要る。仕様書 第20.2.2節）
    models: `fast=${models.fast} standard=${models.standard} advanced=${models.advanced}`,
    devLogin: deps.auth.devLogin,
    devHeaders: deps.auth.devHeaders,
  });
  warnHotSwapModels(models, deps.log);
  if (deps.auth.devLogin || deps.auth.devHeaders) {
    deps.log.warn('開発用ログインが有効です（本番では起動を拒否します）');
  }
});

// 動いている環境（第8.6.7.1節）。起動のときと 5 分ごとに、この API の版・Node.js の版・機械の様子を置く（失敗しても止めない）。
// 同じ値を機械の資源の推移の標本としても置く（第23.8.7節「機械の資源の図」。ディスクはファイルの置き場のもの）
const apiVersion = (() => { try { return (JSON.parse(readFileSync(appPath('package.json'), 'utf8')) as { version?: string }).version ?? null; } catch { return null; } })();
const beat = () => void writeRuntimeBeat(deps.runtime.store, 'api', apiVersion, deps.runtime.startedAt, fileStorageDir()).catch((err) => deps.log.warn('動いている環境の知らせを置けませんでした', { err }));
beat();
setInterval(beat, RUNTIME_BEAT_INTERVAL_MS).unref();

// Chat で頼まれて後ろへ回した依頼の結果を返す（20 秒ごと）。ローカル・自社運用は Pub/Sub から出来事を取りに行く（5 秒ごと。仕様書 第10.16.3節）
setInterval(() => void chatBridge.sweep().catch((err) => deps.log.warn('Chat への結果の返しに失敗しました', { err })), 20_000).unref();
const chatPubSub = new ChatPubSubPoller({ repo: deps.repo, box: deps.box, bridge: chatBridge, log: deps.log, isMock: (tenantId) => deps.connector.sourceFor(tenantId) === 'mock' });
setInterval(() => void chatPubSub.sweep().catch((err) => deps.log.warn('Pub/Sub の見回りに失敗しました', { err })), 5_000).unref();

// 音声の対話の中継（仕様書 第10.5.5節）。WebSocket は Hono の外側で受ける
attachVoiceRelay(deps, server as unknown as HttpServer);
// 声の受付の中継（第56.11節）。端末の鍵で名乗る
attachReceptionRelay(deps, server as unknown as HttpServer);
