/**
 * @file 要求ごとに、テナントの解決・利用者の確認・ロールの確認を行うミドルウェア。
 *
 * ここで確定したテナントを、以降のすべてのデータアクセスに持ち回る（不変則 I-2）。
 * 利用者を確認できない要求は、誰でもないものとして 401 を返す。
 *
 * @see 仕様書 第8.5節 マルチテナントの分離方式
 * @see 仕様書 第20.7節 認証の実装方針
 */

import { randomUUID } from 'node:crypto';
import type { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import type { RequestContext, Tenant, User } from '@m2office/shared';
import { appFunctionFor, demoBlocked, isDemoTenantId, proxyAllowed, DEMO_RESTRICTED_MESSAGE, type Logger, type ProxyScope } from '@m2office/core';
import type { AppFunctionId } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import { clearSessionCookie, readSession, SESSION_COOKIE, sessionIdOf } from '../auth/session.js';
import { demoProviders, isDemoHost } from '../demo.js';

/** 認証の結果。どの手段で本人を確認したか。 */
export type AuthInfo =
  | { method: 'session'; sessionId: string; csrfToken: string }
  | { method: 'dev-header' }
  /** 運営のサポートの代理アクセス（閲覧だけ。仕様書 第23.6.1節）。 */
  | { method: 'proxy'; sessionId: string; csrfToken: string; grantId: string; scope: ProxyScope; expiresAt: string; operatorId: string; operatorLabel: string }
  /** 外部のアプリの鍵（仕様書 第13.4.1節）。`fn` はこの要求の機能。 */
  | { method: 'app'; appId: string; appName: string; fn: AppFunctionId }
  /** ローカルの形の機械の管理者（「機械」の口だけ。仕様書 第8.6.3節）。 */
  | { method: 'machine-admin' };

/** 外部のアプリの鍵（`Authorization: Bearer m2oa_…`）を取り出す。無ければ `null`。 */
export function appKeyOf(c: Context): string | null {
  const m = /^Bearer\s+(m2oa_\S+)$/i.exec(c.req.header('authorization') ?? '');
  return m ? m[1]! : null;
}

/** 外部のアプリに返す、理由を分けない答え（鍵が違う・止めた・会社が止まっている・会社が合わない）。 */
const APP_NOT_FOUND = { error: 'not found' };

/** 代理アクセスの閲覧のログイン状態の Cookie（顧客の `m2o_session` と分ける）。 */
export const PROXY_COOKIE = 'm2o_proxy';

/** API 全体で共有する要求ごとの変数。 */
export interface AppEnv {
  Variables: {
    tenant: Tenant;
    ctx: RequestContext;
    auth: AuthInfo;
    /** 要求ごとの ID。応答の `X-Request-Id` と同じ（開発規約 第7.4節）。 */
    requestId: string;
    /** 要求 ID を固定したロガー。 */
    log: Logger;
  };
}

/**
 * ホスト名からテナントを解決する。
 *
 * `a.lvh.me:3101` の `a` をサブドメインとして扱う。
 * 開発と外部からの確認のため、`X-Tenant` ヘッダーでの指定も受け付ける。
 *
 * @remarks
 * テナント境界: ここで確定した `tenantId` を、以降のすべてのデータ
 * アクセスに持ち回る（不変則 I-2）。解決できない要求は処理しない。
 *
 * @see 仕様書 第8.5節 マルチテナントの分離方式
 */
export function resolveTenant(deps: AppDeps) {
  return async (c: Context<AppEnv>, next: Next) => {
    const host = c.req.header('host') ?? '';
    // 体験版の入口（第23.3.2節）。会社はサブドメインではなく、ゲストのログイン状態から決める
    if (isDemoHost(host, deps.demo.subdomain)) return resolveDemoTenant(deps, c, next);
    // ローカルの形（第8.6節）では、アドレスにかかわらず入っている 1 社に決める
    if (deps.ai.deployment() === 'onsite' && !deps.onsiteTenant) {
      return c.json({ error: 'ローカルの形の会社が設定されていません（M2O_ONSITE_TENANT）' }, 500);
    }
    const explicit = deps.auth.devHeaders ? c.req.header('x-tenant') : undefined;
    const subdomain = deps.onsiteTenant ?? explicit ?? extractSubdomain(host);

    if (!subdomain) {
      return c.json({ error: 'テナントを特定できません。サブドメインを指定してください。' }, 400);
    }
    const tenant = await deps.repo.findTenantBySubdomain(subdomain);
    // 外部のアプリには、会社が無い・止まっている（停止・緊急停止・解約）を、鍵が違うときと同じ 404 で返す（第13.4.1節）
    if (appKeyOf(c) && (!tenant || !isOperational(tenant))) return c.json(APP_NOT_FOUND, 404);
    if (!tenant) {
      return c.json({ error: `テナントが見つかりません: ${subdomain}` }, 404);
    }
    // 緊急停止はログインを含めてすべて止める。理由は返さない（仕様書 第23.8.6節）
    if (tenant.status === 'locked') {
      return c.json({ error: 'この会社のご利用は、現在停止しています。管理者にお問い合わせください' }, 403);
    }
    // 解約済みは、ログインと、データの書き出し・解約の取りやめだけを受け付ける（第23.3.3節）。画面は `cancelled` を見てその画面を出す
    if (tenant.status === 'cancelled' && !allowedWhileCancelled(c.req.path)) {
      return c.json({ error: 'この会社は解約済みです', cancelled: true }, 403);
    }
    // 通常の停止は閲覧のみ。業務の依頼・承認・設定の変更は受け付けない（第23.8.6節）
    if (tenant.status === 'suspended' && !allowedWhileSuspended(c.req.method, c.req.path)) {
      return c.json({ error: SUSPENDED_MESSAGE, suspended: true }, 403);
    }
    c.set('tenant', tenant);
    await next();
  };
}

/**
 * 体験版の入口で、ゲストのログイン状態から体験用の会社を決める（第23.3.2節「分け方」）。
 *
 * @remarks
 * テナント境界: 会社は、Cookie のハッシュが指すログイン状態の会社で、体験が使える状態（期限の前・終えていない・見本のデータが入った）のときだけ決まる。
 * 決まらなければログインを求める。Google のログイン・開発用ログインは、この入口では受けない
 */
async function resolveDemoTenant(deps: AppDeps, c: Context<AppEnv>, next: Next) {
  const path = c.req.path;
  if (path === '/v1/auth/providers') return c.json(demoProviders());
  if (/^\/v1\/auth\/(google|dev-login|exchange|proxy)/.test(path)) return c.json({ error: '見つかりません' }, 404);
  const token = getCookie(c, SESSION_COOKIE);
  const tenantId = token ? await deps.demo.store.sessionTenant(sessionIdOf(token)).catch(() => null) : null;
  const tenant = tenantId && isDemoTenantId(tenantId) ? await deps.repo.findTenantById(tenantId) : null;
  if (!tenant || !isOperational(tenant)) {
    if (path === '/v1/auth/logout') {
      clearSessionCookie(c);
      return c.json({ ok: true });
    }
    return c.json({ error: 'ログインが必要です', login: true }, 401);
  }
  c.set('tenant', tenant);
  await next();
}

/**
 * 体験用の会社で止める操作を断る（第23.3.2節「ゲストのロール」）。利用者を確かめた後に掛ける。
 *
 * @remarks 利用者の招待・会社の接続の情報・500 MB を超えるファイルは、データベースの仕掛けでも断る（ここを通らない経路も止まる）
 */
export function demoRestrictions() {
  return async (c: Context<AppEnv>, next: Next) => {
    const tenant = c.get('ctx')?.tenant;
    if (tenant && isDemoTenantId(tenant.id) && demoBlocked(c.req.method, c.req.path)) {
      return c.json({ error: c.req.path.startsWith('/v1/admin/connections') || c.req.path.startsWith('/v1/me/') ? DEMO_RESTRICTED_MESSAGE.connection : DEMO_RESTRICTED_MESSAGE.feature, demo: true }, 403);
    }
    await next();
  };
}

/** 通常の停止の間に、閲覧以外の操作を断るときの文。 */
export const SUSPENDED_MESSAGE = 'この会社のご利用は停止中のため、閲覧だけができます。業務の依頼・承認・設定の変更は、再開のあとに行ってください';

/**
 * 通常の停止（`suspended`）の間に受け付ける書き込み。閲覧（`GET` など）は別にすべて受け付ける。
 *
 * @remarks 仕様書 第23.8.6節「通常の停止で受け付ける書き込み」の表と一致させる。
 */
const WRITES_WHILE_SUSPENDED: { method: string; path: RegExp }[] = [
  // ログインとログアウト。閲覧にはログインが要る
  { method: 'POST', path: /^\/v1\/auth\/(dev-login|logout)$/ },
  // お知らせの既読。業務のデータを変えない
  { method: 'POST', path: /^\/v1\/notifications\/[^/]+\/read$/ },
  // 解約。停止中の会社も、データを受け取って離れられるようにする（第23.3.3節）
  { method: 'POST', path: /^\/v1\/closing\/cancel$/ },
  // ログイン中の端末のログアウト。乗っ取りへの備え（R-13）
  { method: 'DELETE', path: /^\/v1\/me\/sessions\/[^/]+$/ },
  // サイネージの画面の生きている知らせ。停止中も画面は流れを流し続ける（第31.9.1節）
  { method: 'POST', path: /^\/v1\/signage-play\/heartbeat$/ },
  { method: 'POST', path: /^\/v1\/signage-play\/interrupts\/[^/]+\/ended$/ },
];

/**
 * 解約済みの会社で、この要求を受け付けるか。ログインと、解約の口（書き出し・取りやめ）だけを通す。
 *
 * @see 仕様書 第23.3.3節
 */
export function allowedWhileCancelled(path: string): boolean {
  return /^\/v1\/closing(\/|$)/.test(path) || /^\/v1\/auth\/(providers|google\/start|exchange|dev-login|logout)$/.test(path);
}

/**
 * 通常の停止の間に、この要求を受け付けるか。
 *
 * @param method HTTP メソッド
 * @param path 要求のパス（`/v1/...`）
 * @returns 閲覧か、停止中でも受け付ける書き込みなら `true`
 *
 * @remarks
 * `GET` でも状態を変える入口（Google のログインの開始）は、閲覧とみなさず断る。
 * Google からの戻り（`/v1/oauth/...`）はテナントの判定より前に受けるため、その経路で別に状態を確かめる。
 */
export function allowedWhileSuspended(method: string, path: string): boolean {
  if (SAFE_METHODS.has(method)) return path !== '/v1/auth/google/start';
  return WRITES_WHILE_SUSPENDED.some((w) => w.method === method && w.path.test(path));
}

/**
 * テナントが業務を受け付ける状態か（試用・稼働中）。
 *
 * @remarks 停止中・緊急停止・解約済みでは、Google との接続のような書き込みを行わない。
 */
export function isOperational(tenant: Pick<Tenant, 'status'>): boolean {
  return tenant.status === 'trial' || tenant.status === 'active';
}

/** 状態を変えない HTTP メソッド。CSRF の確認を要しない。 */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** 止めた人の端末の呼び出しを残した時刻（同じ端末は 1 時間に 1 回だけ残す）。 */
const sessionDenied = new Map<string, number>();

/** この端末の呼び出しを、いま残してよいか（1 時間に 1 回）。 */
function sessionDeniedOnce(sessionId: string, now = Date.now()): boolean {
  const last = sessionDenied.get(sessionId);
  if (last !== undefined && now - last < 3_600_000) return false;
  if (sessionDenied.size > 5000) sessionDenied.clear();
  sessionDenied.set(sessionId, now);
  return true;
}

/**
 * 利用者を確認する。確認できなければ 401 を返す。
 *
 * @remarks
 * 確認の順序は次のとおり。
 * 1. ログイン状態の Cookie。テナントが一致しなければ拒否する
 * 2. `X-User` ヘッダー。**開発用**であり、`AUTH_DEV_HEADERS=true` のときだけ受け付ける
 *
 * Cookie で確認した要求のうち、状態を変えるものは `X-CSRF-Token` の一致を求める
 * （仕様書 第20.7節「CSRF」）。
 *
 * 以前は利用者の指定が無いと管理者として扱っていたが、これは取りやめた。
 * 指定が無ければ、誰でもなく、ログインを求める。
 */
export function authenticate(deps: AppDeps) {
  return async (c: Context<AppEnv>, next: Next) => {
    const tenant = c.get('tenant');

    // 外部のアプリ（第13.4.1節）。鍵の会社と呼んだ名前の会社が合い、この要求が承認した機能の道のときだけ通す
    const appKey = appKeyOf(c);
    if (appKey) {
      const hit = await deps.apps.authenticate(appKey);
      if (!hit || hit.tenantId !== tenant.id) return c.json(APP_NOT_FOUND, 404);
      const fn = appFunctionFor(c.req.method, c.req.path);
      if (!fn || !hit.functions.includes(fn)) return c.json({ error: 'このアプリには許していない機能です' }, 403);
      if (!deps.apps.allowHit(hit.appId)) return c.json({ error: 'too many requests' }, 429, { 'Retry-After': '60' });
      void deps.apps.recordCall(tenant.id, hit.appId);
      // 管理者のロールは持たせない。記録した人は `app:<アプリ>`（第13.4.1節「実行主体」）
      c.set('ctx', { tenant, user: { id: `app:${hit.appId}`, tenantId: tenant.id, email: '', displayName: hit.name, roles: [], status: 'active' } });
      c.set('auth', { method: 'app', appId: hit.appId, appName: hit.name, fn });
      c.header('Cache-Control', 'no-store');
      return next();
    }

    // 運営のサポートの代理アクセス（閲覧だけ。第23.6.1節）。決めた見るだけの道だけを通し、閲覧のたびに会社の監査ログに残す
    const proxyToken = getCookie(c, PROXY_COOKIE);
    const proxy = proxyToken ? await deps.proxy.findSession(tenant.id, proxyToken) : null;
    if (proxy) {
      const g = proxy.grant;
      // 業務の結果まで許されたときは、許した管理者として見る（その人が依頼した実行の中身だけが見える）。管理者ページだけなら仮の利用者
      const approver = g.scope === 'runs' && g.decidedBy ? await deps.repo.findUserById(tenant.id, g.decidedBy) : null;
      if (g.scope === 'runs' && (!approver || approver.status !== 'active')) {
        return c.json({ error: '代理アクセスを許した管理者が見つかりません', login: true }, 401);
      }
      const user: User = approver ?? { id: `proxy:${g.id}`, tenantId: tenant.id, email: '', displayName: '運営のサポート', roles: ['admin'], status: 'active' };
      if (!proxyAllowed(g.scope, c.req.method, c.req.path)) {
        return c.json({ error: '代理アクセスでは、ここは見られません（見るだけです）', proxy: true }, 403);
      }
      if (!SAFE_METHODS.has(c.req.method) && c.req.header('x-csrf-token') !== proxy.csrfToken) {
        return c.json({ error: '画面を再読み込みしてから、もう一度お試しください' }, 403);
      }
      c.set('ctx', { tenant, user });
      c.set('auth', {
        method: 'proxy', sessionId: proxy.sessionId, csrfToken: proxy.csrfToken, grantId: g.id, scope: g.scope,
        expiresAt: g.expiresAt ?? '', operatorId: g.operatorId, operatorLabel: g.operatorLabel,
      });
      if (SAFE_METHODS.has(c.req.method)) {
        await deps.repo.appendAudit({
          id: randomUUID(), tenantId: tenant.id, actorType: 'system', actorId: `ops:${g.operatorId}`, action: 'proxy.view',
          targetType: 'path', targetId: c.req.path.slice(0, 200), detail: { grant: g.id, scope: g.scope, operator: g.operatorLabel },
          occurredAt: new Date().toISOString(),
        }).catch(() => undefined);
      }
      return next();
    }

    const session = await readSession(c, deps.repo, tenant.id);
    if (session) {
      if (session.tenantId !== tenant.id) {
        return c.json({ error: 'ログインが必要です', login: true }, 401);
      }
      const user = await deps.repo.findUserById(tenant.id, session.userId);
      if (!user || user.status !== 'active') {
        // 止めた人の端末に残っていたログインでの呼び出しを残す（不正の兆しの見張り。第16.8.4節）。同じ端末は 1 時間に 1 回まで
        if (user && sessionDeniedOnce(session.id)) {
          void deps.repo.appendAudit({
            id: randomUUID(), tenantId: tenant.id, actorType: 'system', actorId: 'session-check', action: 'auth.session.denied',
            targetType: 'user', targetId: user.id, detail: {}, occurredAt: new Date().toISOString(),
          }).catch(() => undefined);
        }
        return c.json({ error: 'この利用者は現在ご利用いただけません', login: true }, 401);
      }
      if (!SAFE_METHODS.has(c.req.method) && c.req.header('x-csrf-token') !== session.csrfToken) {
        return c.json({ error: '画面を再読み込みしてから、もう一度お試しください' }, 403);
      }
      await deps.repo.touchSession(tenant.id, session.id, new Date());
      c.set('ctx', { tenant, user });
      c.set('auth', { method: 'session', sessionId: session.id, csrfToken: session.csrfToken });
      return next();
    }

    const email = deps.auth.devHeaders ? c.req.header('x-user') : undefined;
    if (email) {
      const user = await deps.repo.findUserByEmail(tenant.id, email);
      if (!user || user.status !== 'active') {
        return c.json({ error: `利用者が見つかりません: ${email}` }, 401);
      }
      c.set('ctx', { tenant, user });
      c.set('auth', { method: 'dev-header' });
      return next();
    }

    return c.json({ error: 'ログインが必要です', login: true }, 401);
  };
}

/**
 * 指定したロールのいずれかを持つ利用者だけを通す。
 *
 * @param roles 通すロール
 */
export function requireRole(...roles: string[]) {
  return async (c: Context<AppEnv>, next: Next) => {
    const { user } = c.get('ctx');
    if (!user.roles.some((r) => roles.includes(r))) {
      return c.json({ error: 'この操作を行う権限がありません' }, 403);
    }
    await next();
  };
}

/**
 * `a.lvh.me` や `a.m2office.net` から会社のサブドメインを取り出す。
 *
 * @param baseDomain 会社のサブドメインの親（`BASE_DOMAIN`。既定は開発の `lvh.me`）。開発の `a.localhost` も受ける
 * @returns **`<サブドメイン>.<親>` の形のときだけ**サブドメイン。`a.attacker.example` のような外のホストは `null`
 *   （先頭のラベルだけで決めると、外のホストからも会社を名乗れる。2026-10-12 の点検で見つけた）
 */
export function extractSubdomain(host: string, baseDomain: string = process.env['BASE_DOMAIN'] ?? 'lvh.me'): string | null {
  const name = (host.split(':')[0] ?? '').toLowerCase();
  const base = baseDomain.toLowerCase().replace(/^\.+|\.+$/g, '');
  const parent = [base, 'localhost'].find((p) => p && name.endsWith(`.${p}`));
  if (!parent) return null;
  const sub = name.slice(0, -(parent.length + 1));
  if (!sub || sub.includes('.') || RESERVED.has(sub)) return null;
  return sub;
}

/**
 * 運営が使う名前は払い出さない（仕様書 第20.4.3節）。
 *
 * @remarks `ops` は運営の画面、`signup` は申し込みの口が使う（第23.8.2節・第23.3.1節、Q-60）。顧客のサブドメインとして通さない。
 */
const RESERVED = new Set([
  'www', 'api', 'app', 'admin', 'ops', 'signup', 'mail', 'docs', 'status', 'help', 'localhost',
]);
