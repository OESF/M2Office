/**
 * @file マスター管理画面の API（仕様書 第23.8.15節、ADR-0078）。顧客向けの API とは別のプロセスで動く（Q-212）。
 *
 * 名前が `ops.` で始まる要求だけを受ける（Google からの戻りだけは、開発で `localhost` に戻るため例外にする）。
 * 運営者のログインは Google だけ（Q-211。段 1）。Cookie は `ops.` のホストだけに張り、顧客のサブドメインには渡らない。
 * データベースは運営の専用のロールで、顧客の表には届かない（移行 111）。
 */

import { Hono, type Context, type Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { runtimeEnvironment, sampleDays, capacityView, queueNow, inferenceText, localLlmFromEnv, deploymentFromEnv,
  buildGoogleLoginUrl, createPkce, exchangeGoogleLoginCode, googleUserInfo, checkNewTenant, operatorCan, opsDomainAllowed, opsSharedDomain, OPERATOR_ROLES,
  tenantErrorText, welcomeText, tenantsCsv, statusNoticeText, SUSPEND_REASONS, LOCK_REASONS, OpsRuleError,
  OPS_PASSKEY_MAX, parseLogFilter, logExportZip, SYSTEM_LOG_PAGE, SYSTEM_LOG_EXPORT_MAX, SYSTEM_LOG_KEEP_DAYS, appPath, loadOpsManual, searchOpsManual, readOpsManualImage,
  helpPdfDir, helpPdfHeaders, readHelpPdf, OPS_BOOKS,
  checkGeminiText, defaultGeminiModels, geminiKeyProblem, jstMonth, readCloudBackupRun, readRestorePoints, cloudBackupView, readEdgeStatus, edgeStatusView, opsHealth, type CheckResult, type SecretBox,
  checkNewDemo, demoSubdomain, demoWelcomeText, hashMachinePassword, newGuestLoginId, newGuestPassword, DEMO_COMPANY_NAME, DEMO_EXTEND_MAX_DAYS, DEMO_MAX_DAYS,
  type SystemLogLine, packExtension, ToolRegistry, BUILTIN_TOOLS, checkCrewSubmission, crewFlagLines,
  lastLawSlot, type LawBulletinStore, type LawWatch, type LawWatchStore,
  type Logger, type Operator, type OperatorRole, type OpsAction, type OpsSession, type OpsStore,
  bulletinBlocked, bulletinOurs, bulletinSource, cleanBulletin, isUrgent, lawAhead, lawInstruction, lawIssueUrl, partsCiting, partsCitingArticles,
  lawTableSource, nextId, type LawTableValue, changeCode, lawGapOf,
} from '@m2office/core';
import { TAX_CATEGORY_LABELS, TAX_RATE_TABLE, bulletinUnverified, checkLawTaxRows, checkTaxTable, lawEntryReady, type LawGap, type LawTableEntry, type TaxCategory, type TaxRateEntry } from '@m2office/shared';
import { appPackage, gapState, lawSituation, type LawEntryDeps } from './law-watch.js';
import { ChallengeStore, fromB64, realWebAuthn, toB64, type WebAuthnFns } from './passkey.js';
import { HandoffStore } from '../auth/handoff.js';
import { OAuthStateStore } from '../auth/oauth-state.js';

/** 運営のログイン状態の Cookie（顧客の `m2o_session` と分ける）。 */
export const OPS_COOKIE = 'm2o_ops_session';

/** 運営の API の設定。 */
export interface OpsConfig {
  /** 運営の OAuth クライアント（顧客のログインと同じもの）と、運営の戻り先。 */
  login: { clientId: string; clientSecret: string; redirectUri: string } | null;
  /**
   * 運営者に許す Google のドメイン（運営主体と提携会社の Google Workspace・Cloud Identity。第23.8.9節「提携会社の運営者」）。
   * 空なら制限しない（開発だけ）。
   */
  googleDomains: string[];
  /** 開発用ログイン（運営者を選ぶ）。本番では起動を拒否する。 */
  devLogin: boolean;
  cookieSecure: boolean;
  sessionTtlHours: number;
}

/** 運営の API が使うもの。 */
export interface OpsDeps {
  store: OpsStore;
  config: OpsConfig;
  log: Logger;
  /** パスキーの手続き（省略すると本物。テストで差し替える）。 */
  webauthn?: WebAuthnFns;
  /**
   * 運営の AI の設定に要るもの（第23.8.14節「マスター管理画面の設定を広げる」）。無ければ AI の設定の口は 503 を返す。
   * 暗号の箱はアプリと同じ鍵（`M2OFFICE_SECRET_KEY`）。`env` は配備の設定の運営の鍵と上限の既定（画面に無いときに使われるもの）
   */
  platformAi?: {
    box: Pick<SecretBox, 'encrypt' | 'decrypt'>;
    env: { key: string | null; tenantCapJpy: number | null };
    /** 鍵で Gemini に試しに問い合わせる（省略すると本物）。 */
    check?: (apiKey: string) => Promise<CheckResult>;
  };
  /** 体験版の入口の名前（第23.3.2節）。省けば `DEMO_SUBDOMAIN`。`null` なら体験を出せない */
  demoSubdomain?: string | null;
  /** 社外の控えの結果のファイル（第20.4.6節「控え」）。省けば「稼働状況」に社外の控えを出さない */
  cloudBackupFile?: string | null;
  /** 更新の前の戻す点のファイル（`update.sh` が書く。第23.8.7節「控えの様子」）。省けば戻す点を出さない */
  restorePointsFile?: string | null;
  /** 入口の守りと VPN の様子のファイル（`m2office-edge-status` が書く。第23.8.7節「ネットワークの様子」）。省けば「ネットワーク」の表を出さない */
  edgeStatusFile?: string | null;
  /** 制度の見張り（第59章）。省けば見張りの口は 503 を返す */
  lawWatch?: { watch: LawWatch; store: LawWatchStore; hand?: LawEntryDeps; bulletins?: LawBulletinStore; scheduled: boolean };
}

type OpsEnv = { Variables: { operator: Operator; session: OpsSession } };

/** 名前が `ops.` で始まるか（`ops.lvh.me:3100`・`ops.<本番のドメイン>`）。 */
export function isOpsHost(host: string | undefined): boolean {
  return !!host && host.split(':')[0]!.split('.')[0] === 'ops' && host.split(':')[0]!.split('.').length >= 2;
}

/**
 * 運営の画面の元（オリジン）から、会社のログインの URL を作る（`ops.` を会社のサブドメインに置き換える）。
 *
 * @example opsOrigin `https://ops.lvh.me:3100` と `acme` → `https://acme.lvh.me:3100/`
 */
export function tenantLoginUrl(opsOrigin: string, subdomain: string): string {
  const u = new URL(opsOrigin);
  u.hostname = u.hostname.replace(/^ops\./, `${subdomain}.`);
  u.pathname = '/';
  return u.toString();
}

/** 運営者マニュアルの置き場（第23.8.16節）。既定はリポジトリ直下（本番の組み立てでは実行の場所）の `docs/ops-manual`。 */
function opsManualDir(): string {
  return process.env['OPS_MANUAL_DIR'] ?? appPath('docs', 'ops-manual');
}

/** 要求の元（画面のオリジン）。 */
function originOf(c: Context): string {
  const o = c.req.header('origin');
  // Origin は、要求の Host と同じ運営のホストのときだけ使う（ops.evil.example のような外のホストを戻り先にさせない）
  try {
    if (o && new URL(o).host === c.req.header('host') && isOpsHost(new URL(o).host)) return new URL(o).origin;
  } catch { /* 読めない Origin は使わない */ }
  const host = c.req.header('host') ?? '';
  const proto = c.req.header('x-forwarded-proto') ?? 'https';
  return `${proto}://${host}`;
}

/**
 * 稼働状況の読み出し（`GET /v1/ops/server` と、警戒のときの知らせの見回りで同じものを使う）。
 *
 * @param deps 運営の置き場と、VPS の上の結果のファイル
 * @returns `runtime` 動いている環境、`server` 稼働状況とバックアップ・セキュリティの様子と全体の状態
 */
export function opsServerReader(deps: Pick<OpsDeps, 'store' | 'cloudBackupFile' | 'restorePointsFile' | 'edgeStatusFile'>) {
  const { store } = deps;
  /** 動いている環境を作る（`/v1/ops/runtime` と全体の状態で使う）。 */
  const runtime = async () => {
    const [{ beats, postgres }, database] = await Promise.all([
      store.runtimeBeats().catch(() => ({ beats: [], postgres: null })), store.databaseUsage().catch(() => null),
    ]);
    return runtimeEnvironment(beats, postgres, {
      deployment: deploymentFromEnv(process.env) === 'onsite' ? 'onsite' : 'cloud', debug: process.env['M2O_DEBUG'] === 'true',
      inference: inferenceText(localLlmFromEnv(process.env), 'cloud'), database,
    });
  };
  const server = async () => {
    const { start } = jstMonth(new Date());
    const [status, last, archive, points, edgeRaw, env, tenants, platformAi, capacity] = await Promise.all([
      store.serverStatus(),
      deps.cloudBackupFile ? readCloudBackupRun(deps.cloudBackupFile) : Promise.resolve(null),
      deps.cloudBackupFile ? store.walArchiveStatus() : Promise.resolve(null),
      deps.restorePointsFile ? readRestorePoints(deps.restorePointsFile) : Promise.resolve([]),
      deps.edgeStatusFile ? readEdgeStatus(deps.edgeStatusFile) : Promise.resolve(null),
      // 全体の状態の材料。読めなければ null にし、その区分を「読めませんでした」にする（推測しない）
      runtime().catch(() => null),
      store.tenantOverview().catch(() => null),
      Promise.all([store.platformAiSettings(), store.platformAiTotal(start)]).then(([s, used]) => ({ usedJpy: Math.round(used), capJpy: s.platformCapJpy, balanceEmptyAt: s.balanceEmptyAt })).catch(() => null),
      // 余力の判断の材料（第23.8.7節「業務の待ちと余力」）。読めなければ判断を出さない
      store.capacityWeek().catch(() => null),
    ]);
    // 社外の控え（第20.4.6節「控え」・第23.8.7節「控えの様子」）。毎晩の控えの結果、変更の記録を送った様子、更新の前の戻す点。
    // 入口の守りと VPN（第23.8.7節「ネットワークの様子」）。root の仕組みが書いた数を読むだけ
    const backup = deps.cloudBackupFile ? cloudBackupView(last, archive, Date.now(), points) : null;
    const edge = deps.edgeStatusFile ? edgeStatusView(edgeRaw) : null;
    return {
      status,
      backup,
      edge,
      // バックアップとセキュリティは、入れる形（置き場を決めてある）のときだけ区分に出す
      health: opsHealth({ status, runtime: env, capacity, tenants, platformAi, ...(backup ? { backup } : {}), ...(edge ? { edge } : {}) }),
    };
  };
  return { runtime, server };
}

/**
 * マスター管理画面の API を組み立てる。
 *
 * @remarks 運営者の操作はすべて運営の操作の記録に残す。会社に影響する操作は、データベースの関数がその会社の監査ログにも残す
 */
export function opsApp(deps: OpsDeps): Hono<OpsEnv> {
  const { store, config, log } = deps;
  const app = new Hono<OpsEnv>();
  const states = new OAuthStateStore();
  const handoffs = new HandoffStore();

  app.use('*', async (c, next) => {
    const started = Date.now();
    await next();
    const op = c.get('operator');
    const fields = { method: c.req.method, path: c.req.path, status: c.res.status, ms: Date.now() - started, operatorId: op?.id };
    if (c.req.path === '/health') log.debug('要求', fields); else if (c.res.status >= 500) log.error('要求', fields); else log.info('要求', fields);
  });
  app.onError((err, c) => {
    log.error('運営の API で例外が発生しました', { err: err instanceof Error ? err.message : String(err), path: c.req.path });
    return c.json({ error: '処理できませんでした' }, 500);
  });

  app.get('/health', (c) => c.json({ ok: true, service: 'ops' }));

  // 名前が ops. で始まる要求だけを受ける。Google からの戻りは、開発では localhost に戻るため例外にする（state で照合する）
  app.use('/v1/ops/*', async (c, next) => {
    if (c.req.path === '/v1/ops/auth/callback' || isOpsHost(c.req.header('host'))) return next();
    return c.json({ error: '見つかりません' }, 404);
  });

  // ---- ログイン（Google だけ。Q-211） ----
  app.get('/v1/ops/auth/providers', async (c) => c.json({
    google: { enabled: !!config.login },
    dev: config.devLogin
      ? { enabled: true, operators: (await store.listOperators()).filter((o) => o.status === 'active').map((o) => ({ email: o.email, displayName: o.displayName, role: o.role })) }
      : { enabled: false, operators: [] },
  }));

  /** ログイン状態を作り、Cookie を張る。 */
  const signIn = async (c: Context<OpsEnv>, op: Operator, provider: string) => {
    // 開発用ログイン（本番では起動を拒否する）だけはパスキーを求めない。Google のあとは、ログインのたびにパスキーで確かめる
    const { token, session } = await store.createSession(op.id, provider, c.req.header('user-agent') ?? null, config.sessionTtlHours, provider === 'dev');
    setCookie(c, OPS_COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure: config.cookieSecure, path: '/', maxAge: config.sessionTtlHours * 3600 });
    await store.audit(op.id, 'ops.login', 'operator', op.id, { provider });
    return c.json({ ok: true, csrfToken: session.csrfToken });
  };

  app.post('/v1/ops/auth/dev-login', async (c) => {
    if (!config.devLogin) return c.json({ error: '開発用ログインは無効です' }, 404);
    const { email } = await c.req.json<{ email?: string }>().catch(() => ({ email: undefined }));
    const op = email ? await store.findOperatorByEmail(email) : null;
    if (!op || op.status !== 'active') return c.json({ error: '登録されていない運営者です' }, 403);
    return signIn(c, op, 'dev');
  });

  app.get('/v1/ops/auth/google/start', (c) => {
    if (!config.login) return c.json({ error: 'Google のログインの設定がありません' }, 503);
    const { verifier, challenge } = createPkce();
    const state = states.issue({ tenantId: 'ops', userId: '', codeVerifier: verifier, returnTo: originOf(c) });
    return c.json({
      url: buildGoogleLoginUrl({
        clientId: config.login.clientId, redirectUri: config.login.redirectUri, state, codeChallenge: challenge,
        // Google の画面で絞れるのは 1 つのドメインだけ。複数のときは絞らず、ログインの後にドメインで確かめる
        ...(config.googleDomains.length === 1 ? { hostedDomain: config.googleDomains[0]! } : {}),
      }),
    });
  });

  app.get('/v1/ops/auth/callback', async (c) => {
    const pending = states.take(c.req.query('state') ?? '');
    if (!pending || pending.tenantId !== 'ops') return c.text('ログインの要求が無効か、期限が切れています。もう一度お試しください。', 400);
    // 失敗しても、どこまで合っていたかは示さない（登録の有無を外から測らせない）
    const back = (result: string) => c.redirect(`${pending.returnTo}/?login=${result}`);
    const code = c.req.query('code');
    if (c.req.query('error') || !code || !config.login) return back('failed');
    try {
      const { accessToken } = await exchangeGoogleLoginCode({ ...config.login, code, codeVerifier: pending.codeVerifier });
      const { email, emailVerified } = await googleUserInfo(accessToken);
      const op = email && emailVerified !== false && opsDomainAllowed(email, config.googleDomains) ? await store.findOperatorByEmail(email) : null;
      if (!op || op.status !== 'active') {
        log.warn('運営の画面へのログインを断りました', { reason: op ? '無効にした運営者' : '登録されていない' });
        return back('denied');
      }
      return c.redirect(`${pending.returnTo}/?ticket=${encodeURIComponent(handoffs.issue({ tenantId: 'ops', userId: op.id }))}`);
    } catch (err) {
      log.warn('運営の画面へのログインに失敗しました', { err: err instanceof Error ? err.message : String(err) });
      return back('failed');
    }
  });

  /** 引換券を、`ops.` のホストでのログイン状態に換える（Cookie はこの口でだけ張る）。 */
  app.post('/v1/ops/auth/exchange', async (c) => {
    const { ticket } = await c.req.json<{ ticket?: string }>().catch(() => ({ ticket: undefined }));
    const hit = ticket ? handoffs.take(ticket) : null;
    const op = hit && hit.tenantId === 'ops' ? await store.findOperator(hit.userId) : null;
    if (!op || op.status !== 'active') return c.json({ error: 'ログインをやり直してください' }, 401);
    return signIn(c, op, 'google');
  });

  // ---- ここから先はログインが要る ----
  app.use('/v1/ops/*', async (c, next: Next) => {
    if (c.req.path.startsWith('/v1/ops/auth/') && c.req.path !== '/v1/ops/auth/logout') return next();
    const token = getCookie(c, OPS_COOKIE);
    const hit = token ? await store.findSession(token) : null;
    if (!hit) return c.json({ error: 'ログインしてください', needsLogin: true }, 401);
    // 書き換える要求は、画面が持つ CSRF の値と照らす
    if (c.req.method !== 'GET' && c.req.header('x-csrf-token') !== hit.session.csrfToken) {
      return c.json({ error: '画面を再読み込みしてから、もう一度お試しください' }, 403);
    }
    c.set('operator', hit.operator);
    c.set('session', hit.session);
    // パスキーで確かめるまでは、本人とパスキーの操作とログアウトしかできない（第23.8.15節）
    if (!hit.session.verified && c.req.path !== '/v1/ops/me' && c.req.path !== '/v1/ops/auth/logout' && !c.req.path.startsWith('/v1/ops/passkey/')) {
      return c.json({ error: 'パスキーで確かめてください', needsPasskey: true }, 401);
    }
    return next();
  });

  /** そのロールでできない操作なら 403。 */
  const can = (c: Context<OpsEnv>, action: OpsAction) => operatorCan(c.get('operator').role, action);
  const denied = (c: Context<OpsEnv>) => c.json({ error: 'この操作を行う権限がありません' }, 403);

  app.post('/v1/ops/auth/logout', async (c) => {
    await store.revokeSession(c.get('session').id);
    await store.audit(c.get('operator').id, 'ops.logout', 'operator', c.get('operator').id);
    deleteCookie(c, OPS_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.get('/v1/ops/me', (c) => {
    const op = c.get('operator');
    return c.json({
      operator: op, csrfToken: c.get('session').csrfToken,
      // パスキーで確かめたか。確かめていなければ、登録済みなら確かめ、まだなら登録の合言葉で登録する
      verified: c.get('session').verified, passkeyCount: op.passkeyCount ?? 0,
      can: Object.fromEntries((['tenant.create', 'tenant.status', 'tenant.suspend', 'tenant.lock', 'operator.manage', 'settings.manage', 'evidence.create', 'evidence.delete', 'demo.manage', 'template.manage'] as OpsAction[]).map((a) => [a, operatorCan(op.role, a)])),
    });
  });

  // ---- 運営者のパスキー（第23.8.15節）。確かめる前でも使える道 ----
  const webauthn = deps.webauthn ?? realWebAuthn;
  const challenges = new ChallengeStore();
  /** パスキーの相手の名前（ops. のホスト名）と、画面の元。 */
  const rp = (c: Context<OpsEnv>) => ({ rpID: (c.req.header('host') ?? '').split(':')[0]!, origin: originOf(c) });

  /** 登録の問いかけ。確かめる前は、まだパスキーが無く、登録の合言葉が合うときだけ。確かめたあとは予備を足す。 */
  app.post('/v1/ops/passkey/register-options', async (c) => {
    const op = c.get('operator');
    const session = c.get('session');
    const { code } = await c.req.json<{ code?: string }>().catch(() => ({ code: undefined }));
    const keys = await store.listPasskeys(op.id);
    if (!session.verified) {
      if (keys.length > 0) return c.json({ error: '登録済みのパスキーで確かめてください' }, 409);
      if (!code || !(await store.checkEnrollCode(op.id, code, false))) return c.json({ error: '登録の合言葉が違うか、期限が切れています。運営管理者に出し直してもらってください' }, 403);
    }
    if (keys.length >= OPS_PASSKEY_MAX) return c.json({ error: `パスキーは ${OPS_PASSKEY_MAX} つまでです` }, 409);
    const { rpID } = rp(c);
    const options = await webauthn.registrationOptions({
      rpName: 'M2Office マスター管理', rpID, userName: op.email, userDisplayName: op.displayName,
      userID: new TextEncoder().encode(op.id), attestationType: 'none',
      excludeCredentials: keys.map((k) => ({ id: k.id, transports: k.transports as never })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });
    challenges.put(session.id, 'register', options.challenge);
    return c.json({ options });
  });

  app.post('/v1/ops/passkey/register', async (c) => {
    const op = c.get('operator');
    const session = c.get('session');
    const b = await c.req.json<{ response?: unknown; name?: string; code?: string }>().catch(() => ({} as Record<string, unknown>));
    const challenge = challenges.take(session.id, 'register');
    if (!challenge || !b.response) return c.json({ error: '登録をやり直してください' }, 400);
    const { rpID, origin } = rp(c);
    let result;
    try {
      result = await webauthn.verifyRegistration({ response: b.response as never, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    } catch (err) {
      log.warn('運営者のパスキーの登録を確かめられませんでした', { err: err instanceof Error ? err.message : String(err) });
      return c.json({ error: 'パスキーを登録できませんでした' }, 400);
    }
    if (!result.verified) return c.json({ error: 'パスキーを登録できませんでした' }, 400);
    // 確かめる前の登録は、ここで登録の合言葉を使い切る（合わなければ登録しない）
    if (!session.verified && !(typeof b.code === 'string' && (await store.checkEnrollCode(op.id, b.code, true)))) {
      return c.json({ error: '登録の合言葉が違うか、期限が切れています' }, 403);
    }
    const cred = result.registrationInfo.credential;
    await store.addPasskey(op.id, {
      id: cred.id, publicKey: toB64(cred.publicKey), counter: cred.counter, transports: (cred.transports ?? []) as string[],
      name: typeof b.name === 'string' && b.name.trim() ? b.name.trim() : 'パスキー',
    });
    await store.markSessionVerified(session.id);
    await store.audit(op.id, 'passkey.add', 'operator', op.id, { name: b.name ?? '' });
    return c.json({ ok: true });
  });

  /** 確かめの問いかけ（ログインのたび）。 */
  app.post('/v1/ops/passkey/options', async (c) => {
    const op = c.get('operator');
    const keys = await store.listPasskeys(op.id);
    if (keys.length === 0) return c.json({ error: 'パスキーが登録されていません' }, 409);
    const options = await webauthn.authenticationOptions({
      rpID: rp(c).rpID, userVerification: 'required',
      allowCredentials: keys.map((k) => ({ id: k.id, transports: k.transports as never })),
    });
    challenges.put(c.get('session').id, 'verify', options.challenge);
    return c.json({ options });
  });

  app.post('/v1/ops/passkey/verify', async (c) => {
    const op = c.get('operator');
    const session = c.get('session');
    const { response } = await c.req.json<{ response?: { id?: string } }>().catch(() => ({ response: undefined }));
    const challenge = challenges.take(session.id, 'verify');
    const key = response?.id ? (await store.listPasskeys(op.id)).find((k) => k.id === response.id) : undefined;
    if (!challenge || !key) return c.json({ error: '確かめをやり直してください' }, 400);
    const { rpID, origin } = rp(c);
    let result;
    try {
      result = await webauthn.verifyAuthentication({
        response: response as never, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: key.id, publicKey: fromB64(key.publicKey), counter: key.counter, transports: key.transports as never },
      });
    } catch (err) {
      log.warn('運営者のパスキーを確かめられませんでした', { err: err instanceof Error ? err.message : String(err) });
      return c.json({ error: 'パスキーで確かめられませんでした' }, 401);
    }
    if (!result.verified) return c.json({ error: 'パスキーで確かめられませんでした' }, 401);
    await store.touchPasskey(key.id, result.authenticationInfo.newCounter);
    await store.markSessionVerified(session.id);
    await store.audit(op.id, 'passkey.verify', 'operator', op.id, { name: key.name });
    return c.json({ ok: true });
  });

  /** 自分のパスキー（確かめたあと）。 */
  app.get('/v1/ops/me/passkeys', async (c) => c.json({
    passkeys: (await store.listPasskeys(c.get('operator').id)).map((k) => ({ id: k.id, name: k.name, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt })),
  }));

  app.delete('/v1/ops/me/passkeys/:id', async (c) => {
    const op = c.get('operator');
    if ((await store.listPasskeys(op.id)).length <= 1) return c.json({ error: '最後のパスキーは削除できません（先に予備を足してください）' }, 409);
    if (!(await store.deletePasskey(op.id, c.req.param('id')))) return c.json({ error: '見つかりません' }, 404);
    await store.audit(op.id, 'passkey.delete', 'operator', op.id);
    return c.json({ ok: true });
  });

  // ---- 会社 ----
  app.get('/v1/ops/tenants', async (c) => c.json({ tenants: await store.tenantOverview() }));

  // 秘書の学びの週ごとの数（ベータテスト。本人が共有を頼んだ人だけ。数だけで、名前・中身は返さない。第11.13.7節）
  app.get('/v1/ops/learning', async (c) => c.json({ rows: await store.learningShared() }));

  // 道具の足りなさ（仕様書 第54.4.8節「磨き方」）。種類と道具ごとの回数と会社の数だけで、会社の名前は返さない
  app.get('/v1/ops/tool-gaps', async (c) => c.json({ rows: await store.toolGaps() }));

  // ---- 公開を申し込まれたクルー（仕様書 第54.7.3節・第50.19.10節、Q-416・Q-417・Q-498）。クラウド版だけ ----
  // 受け付け（出した会社は出さない）と、クルーの利用動向（数だけ）。確かめ待ちのものには、形の確かめとインジェクションの印を添える
  const crewTools = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) crewTools.register(t);
  const communityRepo = (process.env['M2O_COMMUNITY_CATALOG'] ?? '').replace(/\/+$/, '');
  app.get('/v1/ops/templates', async (c) => {
    const [items, stats] = await Promise.all([store.listExtensionTemplates(), store.extensionStats()]);
    const checked = await Promise.all(items.map(async (t) => {
      if (t.kind !== 'submit' || t.state !== 'pending') return t;
      const got = await store.extensionTemplateFiles(t.id);
      if (!got) return t;
      const files = new Map(Object.entries(got.files).map(([k, v]) => [k, new Uint8Array(Buffer.from(v, 'base64'))]));
      const r = checkCrewSubmission(files, crewTools, { ...(communityRepo ? { allowUrl: (u: string) => u === communityRepo || u.startsWith(`${communityRepo}/`) } : {}) });
      return { ...t, problems: r.problems, flags: crewFlagLines(r.flags), crewId: r.pkg?.manifest.id ?? null };
    }));
    return c.json({ items: checked, stats });
  });

  // 届いたクルーをファイル（.m2ext。中身は ZIP）で受け取る。コミュニティなら `npm run crews:add` で置き、公式のひな形なら extensions/templates/ に置く
  app.get('/v1/ops/templates/:id/download', async (c) => {
    const t = await store.extensionTemplateFiles(c.req.param('id'));
    if (!t || t.kind !== 'submit') return c.json({ error: '見つかりません' }, 404);
    const files = new Map(Object.entries(t.files).map(([k, v]) => [k, new Uint8Array(Buffer.from(v, 'base64'))]));
    const { data } = await packExtension(files);
    await store.audit(c.get('operator').id, 'template.download', 'template', c.req.param('id'), { name: t.name });
    return new Response(data as unknown as ArrayBuffer, {
      headers: {
        'content-type': 'application/zip', 'cache-control': 'no-store',
        'content-disposition': `attachment; filename="${(t.publishedName ?? t.name).replace(/[^a-z0-9-]/g, '') || 'crew'}.m2ext"`,
      },
    });
  });

  // 受ける・断る（運営管理者だけ。断るときは理由が要る。出した会社の管理者に知らせる）。
  // 出したものを受けるときは置き場（community・template）と、置く名前（省けば届いた名前）を決める。取り下げの頼みは、受けると下げる
  app.post('/v1/ops/templates/:id/decide', async (c) => {
    if (!can(c, 'template.manage')) return denied(c);
    const b = await c.req.json<{ decision?: unknown; reason?: unknown; destination?: unknown; name?: unknown }>().catch(() => ({} as Record<string, unknown>));
    if (b.decision !== 'accepted' && b.decision !== 'rejected') return c.json({ error: 'decision に accepted か rejected を指定してください' }, 400);
    const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 2000) : '';
    const destination = b.destination === 'community' || b.destination === 'template' ? b.destination : null;
    const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().toLowerCase() : null;
    try {
      await store.decideExtensionTemplate(c.req.param('id'), b.decision, reason, c.get('operator').id, destination, name);
    } catch (err) {
      if (err instanceof OpsRuleError) {
        const text = err.code === 'reason_required' ? '断る理由を書いてください' : err.code === 'already_decided' ? 'すでに決めています'
          : err.code === 'destination_required' ? 'コミュニティに載せるか、公式のひな形にするかを選んでください'
            : err.code === 'invalid_name' ? '名前は英小文字・数字・ハイフンで書いてください' : '見つかりません';
        return c.json({ error: text }, err.code === 'not_found' ? 404 : err.code === 'destination_required' || err.code === 'invalid_name' ? 400 : 409);
      }
      throw err;
    }
    await store.audit(c.get('operator').id, `template.${b.decision === 'accepted' ? 'accept' : 'reject'}`, 'template', c.req.param('id'), {
      ...(reason ? { reason } : {}), ...(destination ? { destination } : {}), ...(name ? { name } : {}),
    });
    return c.json({ ok: true });
  });

  // CSV の書き出し（運営の操作の記録に残す）
  app.get('/v1/ops/tenants.csv', async (c) => {
    const rows = await store.tenantOverview();
    await store.audit(c.get('operator').id, 'tenants.export', 'tenant', '*', { count: rows.length });
    c.header('content-type', 'text/csv; charset=utf-8');
    c.header('content-disposition', `attachment; filename="m2office-tenants-${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body(tenantsCsv(rows));
  });

  // 会社の詳細（開いたことを運営の操作の記録に残す。利用者の名前を出すのはここだけ）
  app.get('/v1/ops/tenants/:id', async (c) => {
    const detail = await store.tenantDetail(c.req.param('id'));
    if (!detail) return c.json({ error: '会社が見つかりません' }, 404);
    await store.audit(c.get('operator').id, 'tenant.view', 'tenant', detail.tenant.id);
    return c.json({ detail, opsHistory: await store.listAuditFor(detail.tenant.id) });
  });

  // ---- 利用の停止と再開（第23.8.6節。段 2） ----
  /** 決めた理由の種類の表示名。 */
  const reasonLabel = (kind: string, code: string) =>
    (kind === 'lock' ? (LOCK_REASONS as Record<string, string>)[code] : (SUSPEND_REASONS as Record<string, string>)[code]) ?? 'そのほか';
  /** 状態の操作の失敗を返す。 */
  const ruleError = (c: Context<OpsEnv>, err: unknown) => {
    if (err instanceof OpsRuleError) return c.json({ error: tenantErrorText(err.code) }, err.code === 'not_found' ? 404 : 409);
    throw err;
  };

  // solo: 見ている運営者が、承認できるただ 1 人の運営者か（自分の申請を理由を書いて承認・確認できる。ADR-0116）
  app.get('/v1/ops/status-requests', async (c) => c.json({
    requests: await store.listStatusRequests(c.req.query('tenant') || undefined),
    solo: await store.soloOperator(c.get('operator').id),
  }));

  // 申請する。緊急停止はすぐに止め、運営者が会社へ渡す案内の文を返す
  app.post('/v1/ops/tenants/:id/requests', async (c) => {
    const b = await c.req.json<{ kind?: string; reasonCode?: string; reason?: string }>().catch(() => ({} as Record<string, string | undefined>));
    const kind = b.kind;
    if (kind !== 'suspend' && kind !== 'lock' && kind !== 'resume') return c.json({ error: tenantErrorText('kind_invalid') }, 400);
    if (!can(c, kind === 'lock' ? 'tenant.lock' : 'tenant.suspend')) return denied(c);
    const codes = kind === 'lock' ? LOCK_REASONS : kind === 'suspend' ? SUSPEND_REASONS : { resolved: '解消した' };
    const reasonCode = b.reasonCode && b.reasonCode in codes ? b.reasonCode : null;
    if (!reasonCode) return c.json({ error: '理由の種類を選んでください' }, 400);
    const reason = (b.reason ?? '').trim().slice(0, 1000);
    const op = c.get('operator');
    try {
      const id = await store.requestStatus(c.req.param('id'), kind, reasonCode, reason, op.id);
      await store.audit(op.id, `tenant.${kind}_request`, 'tenant', c.req.param('id'), { request: id, reasonCode });
      const req = (await store.listStatusRequests(c.req.param('id'))).find((r) => r.id === id);
      return c.json({
        id,
        notice: kind === 'lock' ? statusNoticeText('lock', { name: req?.tenantName ?? '', reasonLabel: reasonLabel(kind, reasonCode) }) : null,
      }, 201);
    } catch (err) { return ruleError(c, err); }
  });

  // 承認するか、しない。通常の停止の承認と再開のあとに、運営者が会社へ渡す案内の文を返す
  app.post('/v1/ops/status-requests/:id/decide', async (c) => {
    if (!can(c, 'tenant.suspend')) return denied(c);
    const { approve, soloNote } = await c.req.json<{ approve?: boolean; soloNote?: string }>().catch(() => ({ approve: undefined, soloNote: undefined }));
    if (typeof approve !== 'boolean') return c.json({ error: '承認するかどうかを選んでください' }, 400);
    const op = c.get('operator');
    try {
      const state = await store.decideStatus(c.req.param('id'), approve, op.id, typeof soloNote === 'string' ? soloNote : undefined);
      const req = (await store.listStatusRequests()).find((r) => r.id === c.req.param('id'));
      await store.audit(op.id, approve ? 'tenant.status_approve' : 'tenant.status_reject', 'tenant', req?.tenantId ?? '',
        { request: c.req.param('id'), state, ...(req?.decidedSoloNote ? { solo: true } : {}) });
      const notice = !req || !approve ? null
        : req.kind === 'suspend' ? statusNoticeText('suspend_scheduled', { name: req.tenantName ?? '', effectiveAt: req.effectiveAt, reasonLabel: reasonLabel(req.kind, req.reasonCode) })
          : req.kind === 'resume' ? statusNoticeText('resume', { name: req.tenantName ?? '', reasonLabel: '' }) : null;
      return c.json({ state, notice });
    } catch (err) { return ruleError(c, err); }
  });

  app.post('/v1/ops/status-requests/:id/withdraw', async (c) => {
    if (!can(c, 'tenant.suspend')) return denied(c);
    const op = c.get('operator');
    try {
      await store.withdrawStatus(c.req.param('id'), op.id);
      await store.audit(op.id, 'tenant.status_withdraw', 'status-request', c.req.param('id'));
      return c.json({ ok: true });
    } catch (err) { return ruleError(c, err); }
  });

  // 緊急停止の事後の確認（申請した人とは別の運営管理者かサポート。ほかにいなければ本人が理由を書いて。ADR-0116）
  app.post('/v1/ops/status-requests/:id/confirm', async (c) => {
    if (!can(c, 'tenant.suspend')) return denied(c);
    const { soloNote } = await c.req.json<{ soloNote?: string }>().catch(() => ({ soloNote: undefined }));
    const op = c.get('operator');
    try {
      await store.confirmLock(c.req.param('id'), op.id, typeof soloNote === 'string' ? soloNote : undefined);
      await store.audit(op.id, 'tenant.lock_confirm', 'status-request', c.req.param('id'), typeof soloNote === 'string' && soloNote.trim() ? { solo: true } : undefined);
      return c.json({ ok: true });
    } catch (err) { return ruleError(c, err); }
  });

  // ---- 代理アクセス（第23.6.1節）。申請は運営管理者とサポート。入れるのは申請した運営者だけ ----
  app.get('/v1/ops/proxy', async (c) => c.json({ grants: await store.listProxy(c.req.query('tenant') || undefined) }));

  app.post('/v1/ops/tenants/:id/proxy', async (c) => {
    if (!can(c, 'tenant.suspend')) return denied(c);
    const b = await c.req.json<{ scope?: string; reason?: string }>().catch(() => ({} as Record<string, string | undefined>));
    if (b.scope !== 'admin' && b.scope !== 'runs') return c.json({ error: '範囲を選んでください' }, 400);
    const op = c.get('operator');
    try {
      const id = await store.requestProxy(c.req.param('id'), b.scope, (b.reason ?? '').trim().slice(0, 1000), op.id, op.email);
      await store.audit(op.id, 'proxy.request', 'tenant', c.req.param('id'), { grant: id, scope: b.scope });
      return c.json({ id }, 201);
    } catch (err) { return ruleError(c, err); }
  });

  // 会社の画面を開く URL（1 回だけの 2 分の引換券つき）
  app.post('/v1/ops/proxy/:id/open', async (c) => {
    if (!can(c, 'tenant.suspend')) return denied(c);
    const op = c.get('operator');
    try {
      const { ticket, subdomain } = await store.proxyTicket(c.req.param('id'), op.id);
      await store.audit(op.id, 'proxy.open', 'proxy', c.req.param('id'));
      return c.json({ url: `${tenantLoginUrl(originOf(c), subdomain)}?proxy=${encodeURIComponent(ticket)}` });
    } catch (err) { return ruleError(c, err); }
  });

  app.post('/v1/ops/proxy/:id/end', async (c) => {
    if (!can(c, 'tenant.suspend')) return denied(c);
    const op = c.get('operator');
    try {
      await store.endProxy(c.req.param('id'), op.id);
      await store.audit(op.id, 'proxy.end', 'proxy', c.req.param('id'));
      return c.json({ ok: true });
    } catch (err) { return ruleError(c, err); }
  });

  const reader = opsServerReader(deps);
  const opsRuntime = reader.runtime;

  // サーバー全体の稼働状況（第23.8.7節のうち段 1 の分）と、全体の状態（第23.8.7節「全体の状態」）
  app.get('/v1/ops/server', async (c) => c.json(await reader.server()));
  /**
   * 全体の状態だけ（第23.8.7節「警戒のときの知らせ」の画面の帯。どの画面も 5 分ごとに読む）。
   *
   * @remarks 読むだけ。数と種類だけを返す
   */
  app.get('/v1/ops/health', async (c) => c.json({ health: (await reader.server()).health }));
  /**
   * 動いている環境（第8.6.7.1節）。クラウドの形では、OS・メモリー・CPU・Node.js の版は運営の機械の情報なので、運営の画面だけに出す（2026-10-22 に三浦さんが決めた）。
   *
   * @remarks 外へは見に行かない。秘密の値・業務の中身・個人の情報は返さない
   */
  app.get('/v1/ops/runtime', async (c) => c.json(await opsRuntime()));

  /**
   * 運営者のヘルプ（第23.8.16節）。運営者マニュアル（`docs/ops-manual/`）の章の一覧。`?q=` で題と本文を絞り込む。
   *
   * @remarks 読むだけ。マニュアルは要求のたびに読む（小さいので、直したらすぐ出る）
   */
  app.get('/v1/ops/help', (c) => c.json({ chapters: searchOpsManual(loadOpsManual(opsManualDir()), c.req.query('q') ?? ''), books: OPS_BOOKS }));
  /**
   * ヘルプの「PDF で読む」（第23.8.16節）。運営者マニュアルとサーバー管理者マニュアルだけを返す。
   *
   * @remarks 読むだけ。どのロールでも読める（画面の章と同じ中身のため）。同じ置き場にある会社の画面の本は返さない
   */
  app.get('/v1/ops/help/pdf/:name', (c) => {
    const book = OPS_BOOKS.find((b) => b.name === c.req.param('name'));
    const pdf = book ? readHelpPdf(helpPdfDir(), book.name) : null;
    return pdf ? c.body(new Uint8Array(pdf), 200, helpPdfHeaders(book!.title)) : c.json({ error: '見つかりません' }, 404);
  });
  /**
   * 運営者マニュアルの図（第23.8.16節「図」）。`images/` の中の SVG だけを返す。
   *
   * @remarks 読むだけ。画面は `<img>` で出すので SVG の中のスクリプトは動かないが、開かれたときに備えて、配るときにもスクリプトと外の読み込みを止める
   */
  app.get('/v1/ops/help/images/:name', (c) => {
    const svg = readOpsManualImage(opsManualDir(), c.req.param('name'));
    if (svg === null) return c.json({ error: '見つかりません' }, 404);
    return c.body(svg, 200, {
      'content-type': 'image/svg+xml; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300',
    });
  });
  /** 運営者のヘルプの 1 章（本文は Markdown）。 */
  app.get('/v1/ops/help/:id', (c) => {
    const chapter = loadOpsManual(opsManualDir()).find((x) => x.id === c.req.param('id'));
    return chapter ? c.json({ chapter }) : c.json({ error: '見つかりません' }, 404);
  });

  /**
   * 機械の資源の推移（第23.8.7節「機械の資源の図」）。`?days=1`（既定。5 分ごと）か `?days=7`（30 分ごと）。
   *
   * 業務の待ちの推移と余力の判断（`queue`。第23.8.7節「業務の待ちと余力」）も返す。
   *
   * @remarks 使っている割合（%）と通信の速さ・直近 24 時間の通信量の合計（`net`。第23.8.7節「ネットワークの様子」）・業務の待ちの数だけを返す。秘密の値・業務の中身・個人の情報は返さない
   */
  app.get('/v1/ops/runtime/samples', async (c) => {
    const days = sampleDays(c.req.query('days'));
    const [samples, net, points, week] = await Promise.all([store.runtimeSamples(days), store.runtimeNetTotal(), store.runQueuePoints(days), store.capacityWeek()]);
    return c.json({ samples, net, queue: { points, now: queueNow(week), capacity: capacityView(week, { onsite: false }) } });
  });

  // 障害・計画停止の知らせ（第16.11.3節 G-9）。運営者なら誰でも出せる（急ぐため）。対象の会社の管理者に知らせ、会社の監査ログに残す
  app.get('/v1/ops/incidents', async (c) => c.json({ incidents: await store.listIncidents(Number(c.req.query('limit') ?? 100)) }));
  app.post('/v1/ops/incidents', async (c) => {
    if (!can(c, 'incident.manage')) return denied(c);
    const b = await c.req.json<{ title?: string; impact?: string; body?: string; tenants?: unknown; startedAt?: string }>().catch(() => ({} as Record<string, unknown>));
    if (b.impact !== 'down' && b.impact !== 'degraded' && b.impact !== 'maintenance') return c.json({ error: '影響の種類を選んでください' }, 400);
    const tenants = Array.isArray(b.tenants) ? (b.tenants as unknown[]).filter((x): x is string => typeof x === 'string') : null;
    const startedAt = typeof b.startedAt === 'string' && !Number.isNaN(Date.parse(b.startedAt)) ? new Date(b.startedAt).toISOString() : null;
    const op = c.get('operator');
    try {
      const r = await store.openIncident({ title: String(b.title ?? '').trim(), impact: b.impact, body: String(b.body ?? '').trim(), tenants, startedAt }, op.id, op.email);
      await store.audit(op.id, 'incident.open', 'incident', r.id, { impact: b.impact, tenants: tenants?.length ?? 'all', notified: r.notified });
      return c.json(r, 201);
    } catch (err) { return ruleError(c, err); }
  });
  app.post('/v1/ops/incidents/:id/update', async (c) => {
    if (!can(c, 'incident.manage')) return denied(c);
    const b = await c.req.json<{ body?: string }>().catch(() => ({} as { body?: string }));
    const op = c.get('operator');
    try {
      const n = await store.updateIncident(c.req.param('id'), String(b.body ?? '').trim(), op.id);
      await store.audit(op.id, 'incident.update', 'incident', c.req.param('id'), { notified: n });
      return c.json({ notified: n });
    } catch (err) { return ruleError(c, err); }
  });
  app.post('/v1/ops/incidents/:id/close', async (c) => {
    if (!can(c, 'incident.manage')) return denied(c);
    const b = await c.req.json<{ body?: string; endedAt?: string }>().catch(() => ({} as { body?: string; endedAt?: string }));
    const endedAt = typeof b.endedAt === 'string' && !Number.isNaN(Date.parse(b.endedAt)) ? new Date(b.endedAt).toISOString() : null;
    const op = c.get('operator');
    try {
      const n = await store.closeIncident(c.req.param('id'), endedAt, String(b.body ?? '').trim(), op.id);
      await store.audit(op.id, 'incident.close', 'incident', c.req.param('id'), { notified: n });
      return c.json({ notified: n });
    } catch (err) { return ruleError(c, err); }
  });

  // 消費税の税率の表（法令の表の 1 つ。第15.1.1.1節・第23.8.13節）。運営が直していなければ同梱の表を出す
  const taxRows = async () => {
    const rows = await store.listTaxRates();
    if (rows.length > 0) return { rows, bundled: false };
    return {
      bundled: true,
      rows: TAX_RATE_TABLE.map((e, i) => ({ ...e, id: `b-${i}`, sourceUrl: '', checkedOn: null, updatedBy: '', updatedAt: '' })),
    };
  };
  app.get('/v1/ops/tax-rates', async (c) => c.json({ ...(await taxRows()), drafts: await store.salesDraftCount().catch(() => 0) }));
  /**
   * 税率の表を保存する（行をまとめて置き換える）。直した行と足した行には出典の URL と確認した日が要る。
   * 予定を確定にした行があれば、販売の書類と受注を使う会社の管理者に知らせる。
   */
  app.put('/v1/ops/tax-rates', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const b = await c.req.json<{ rows?: unknown }>().catch(() => ({} as { rows?: unknown }));
    const r = await saveTaxTable(b.rows, c.get('operator').id);
    return 'error' in r ? c.json(r, 400) : c.json({ ...(await taxRows()), notified: r.notified });
  });
  /** 税率の表を確かめて保存し、確定した行を会社の管理者に知らせる（画面の保存と、見張りの「表に入れる」の両方が使う）。 */
  const saveTaxTable = async (input: unknown, by: string): Promise<{ error: string } | { notified: number }> => {
    if (!Array.isArray(input) || input.length === 0 || input.length > 50) return { error: '税率の行を渡してください' };
    const DAY = /^\d{4}-\d{2}-\d{2}$/;
    const rows = input.map((x, i) => {
      const o = (x ?? {}) as Record<string, unknown>;
      const t = (k: string, max: number) => (typeof o[k] === 'string' ? (o[k] as string).trim().slice(0, max) : '');
      const to = t('to', 10);
      return {
        id: /^[A-Za-z0-9_-]{1,40}$/.test(t('id', 40)) ? t('id', 40) : `t-${Date.now().toString(36)}-${i}`,
        category: t('category', 20) as TaxCategory, rate: Number(o['rate']), from: t('from', 10), ...(to ? { to } : {}), planned: o['planned'] === true,
        ...(t('note', 200) ? { note: t('note', 200) } : {}), sourceUrl: t('sourceUrl', 500), checkedOn: DAY.test(t('checkedOn', 10)) ? t('checkedOn', 10) : null,
      };
    });
    const problem = checkTaxTable(rows as TaxRateEntry[]);
    if (problem) return { error: problem };
    // 前の表（運営の表が無ければ同梱の表）と比べ、直した行と足した行には出典と確認した日を求める
    const before = (await taxRows()).rows;
    const key = (r: TaxRateEntry) => `${r.category}|${r.rate}|${r.from}|${r.to ?? ''}|${!!r.planned}`;
    const changed = rows.filter((r) => { const p = before.find((x) => x.id === r.id); return !p || key(p) !== key(r as TaxRateEntry); });
    const noSource = changed.find((r) => !/^https:\/\//.test(r.sourceUrl) || !r.checkedOn);
    if (noSource) return { error: `${TAX_CATEGORY_LABELS[noSource.category]}（${noSource.from}〜）の出典の URL（https://）と確認した日を入れてください` };
    await store.saveTaxRates(rows, by);
    const confirmed = rows.filter((r) => !r.planned && before.some((p) => p.id === r.id && p.planned));
    const withdrawn = before.filter((p) => p.planned && !rows.some((r) => r.id === p.id));
    await store.audit(by, 'law.tax_rates', 'law', 'tax_rates', {
      changed: changed.map((r) => ({ category: r.category, rate: r.rate, from: r.from, to: r.to ?? null, planned: r.planned, source: r.sourceUrl })),
      confirmed: confirmed.length, withdrawn: withdrawn.length,
    });
    let notified = 0;
    for (const r of confirmed) {
      const span = `${Number(r.from.slice(0, 4))} 年 ${Number(r.from.slice(5, 7))} 月 ${Number(r.from.slice(8, 10))} 日${r.to ? `から ${Number(r.to.slice(0, 4))} 年 ${Number(r.to.slice(5, 7))} 月 ${Number(r.to.slice(8, 10))} 日まで` : 'から'}`;
      const what = r.category === 'food' ? '食料品' : TAX_CATEGORY_LABELS[r.category];
      notified += await store.taxRateNotice(`${what}の消費税率が ${r.rate}% に確定しました`, `${span}、${what}の消費税率は ${r.rate}% になります。その日より後の書類は、新しい税率で作ります（発行した書類は変わりません）。`).catch(() => 0);
    }
    return { notified };
  };

  // 制度の見張り（第59章）。見るのは運営者なら誰でも。動かす・処理するのは運営管理者
  const jstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const noWatch = (c: Context<OpsEnv>) => c.json({ error: '制度の見張りは使えません' }, 503);
  app.get('/v1/ops/law-watch', async (c) => {
    const w = deps.lawWatch;
    if (!w) return noWatch(c);
    const table = (await taxRows()).rows;
    const today = jstToday();
    const [changes, now, lastRun, gapRows] = await Promise.all([w.store.changes(), lawSituation(w.watch, w.store, store, today, w.hand, w.bulletins), w.store.lastRun(), w.store.gapRows()]);
    const gaps = new Map(gapRows.map((r) => [changeCode(r.dedupeKey), lawGapOf(r)]));
    const [admins, me] = [w.hand ? await store.activeAdminCount() : 0, c.get('operator')];
    const { repository } = appPackage();
    const { sources, tables, next, entries, conflicts, bulletins } = now;
    const told = new Set(bulletins.filter((b) => b.state === 'draft' || b.state === 'sent').map((b) => b.changeId));
    return c.json({
      changes: changes.map((x) => {
        const parts = x.triage?.readAll && x.triage.articles.length ? partsCitingArticles(x.triage.articles) : partsCiting(x);
        const waits = x.status === 'open' || x.status === 'dev';
        const entry = entries.find((e) => e.state !== 'withdrawn' && nextId(e.table, e.effectiveOn) === x.sourceId);
        const failed = !entry ? '' : entry.error || entry.checks.filter((k) => k.state === 'ng').map((k) => `${k.label}（${k.detail}）`).join('・');
        return {
          ...x, taxCheck: checkLawTaxRows(x.taxRows, table), ruleParts: parts, urgent: waits && isUrgent(x, today),
          // 会社に知らせる文を作れるか（まだ無く、決まった変更だけ）
          tellable: !!w.bulletins && !told.has(x.id) && !bulletinBlocked(x),
          // 会社の画面に出ているか（第59.7.1節）
          gap: gapState(gaps.get(x.code), today),
          dev: waits ? { text: lawInstruction(x, { table: x.sourceId.startsWith('next:'), parts, failed }), issueUrl: lawIssueUrl(repository, x) } : null,
        };
      }),
      sources, tables, next, ahead: lawAhead(now), lastRun, conflicts,
      // 「M2Office では」は、いまの様子で見せる（知らせるときに、もう一度作って付ける）
      bulletins: bulletins.map((b) => { const x = changes.find((y) => y.id === b.changeId); return b.state === 'draft' && x ? { ...b, ours: bulletinOurs(x, table, today) } : b; }),
      // もう 1 人の確かめは、入れた人とは別の運営管理者がする（1 人だけなら本人でよい）
      entries: entries.map((e) => ({ ...e, ready: lawEntryReady(e), changeSource: nextId(e.table, e.effectiveOn), confirmable: e.state === 'waiting' && (e.enteredId !== me.id || admins < 2) })),
      scheduled: w.scheduled, running: !!lastRun && !lastRun.finishedAt && Date.now() - Date.parse(lastRun.startedAt) < 2 * 3_600_000, lastSlot: lastLawSlot(new Date()).toISOString(),
    });
  });
  app.post('/v1/ops/law-watch/run', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const w = deps.lawWatch;
    if (!w) return noWatch(c);
    const op = c.get('operator');
    if (!(await w.watch.start(op.id))) return c.json({ error: 'いま見回っています。終わるまでお待ちください（変更が多いときは 30 分ほどかかります）' }, 409);
    await store.audit(op.id, 'law.watch_run', 'law', 'watch');
    return c.json({ ok: true }, 202);
  });
  /** 見つけた変更を処理する。`dev` 開発に回す・`done` 対応した（数と作りの変更、開発に回したものは、わけが要る）・`ignored` 関係なし（わけが要る）・`open` 戻す。 */
  app.post('/v1/ops/law-watch/changes/:id/status', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const w = deps.lawWatch;
    if (!w) return noWatch(c);
    const b = await c.req.json<{ status?: unknown; note?: unknown }>().catch(() => ({} as { status?: unknown; note?: unknown }));
    const status = (['dev', 'done', 'ignored', 'open'] as const).find((s) => s === b.status);
    if (!status) return c.json({ error: '状態を選んでください' }, 400);
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 300) : '';
    if (status === 'ignored' && !note) return c.json({ error: '関係なしとしたわけを書いてください' }, 400);
    const change = await w.store.change(c.req.param('id'));
    if (!change) return c.json({ error: '見つかりません' }, 404);
    // 印だけで催促が止まり、直っていないことを忘れるのを防ぐ（第59.12.1節）
    if (status === 'done' && !note && (change.status === 'dev' || change.kind === 'numbers' || change.kind === 'build')) return c.json({ error: '何で対応したかを書いてください（直した版が入れば、自動で「対応した」になります）' }, 400);
    const op = c.get('operator');
    if (!(await w.store.setStatus(c.req.param('id'), status, note, op.displayName || op.email))) return c.json({ error: '見つかりません' }, 404);
    await store.audit(op.id, 'law.watch_change', 'law', c.req.param('id'), { status, note });
    return c.json({ ok: true });
  });
  /** AI が関わらないと見立て、プログラムも片付けてよいとしたものを、まとめて片付ける（第59.12.2節）。 */
  app.post('/v1/ops/law-watch/sweep', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const w = deps.lawWatch;
    if (!w) return noWatch(c);
    const b = await c.req.json<{ ids?: unknown }>().catch(() => ({} as { ids?: unknown }));
    const ids = new Set(Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string') : []);
    const op = c.get('operator');
    // 画面に出ていたものだけを片付ける（開いてから増えたものを、見ないまま片付けないため）
    const rows = (await w.store.waiting()).filter((x) => x.status === 'open' && x.triage?.clear && ids.has(x.id));
    for (const x of rows) await w.store.setStatus(x.id, 'auto', x.triage!.why, `AI（${op.displayName || op.email} が確認）`);
    await store.audit(op.id, 'law.watch_sweep', 'law', 'watch', { count: rows.length, codes: rows.map((x) => x.code) });
    return c.json({ count: rows.length });
  });
  /**
   * 消費税の税率の案を、税率の表に入れる。公式のページと見比べた印（`checked`）が要る。
   * 公布されていないもの（案・成立）と段階の分からないものは「予定」で入れる（計算には使わない）。
   */
  app.post('/v1/ops/law-watch/changes/:id/reflect', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const w = deps.lawWatch;
    if (!w) return noWatch(c);
    const b = await c.req.json<{ checked?: unknown }>().catch(() => ({} as { checked?: unknown }));
    if (b.checked !== true) return c.json({ error: '公式のページを開いて、数と日付を見比べてください' }, 400);
    const change = await w.store.change(c.req.param('id'));
    if (!change) return c.json({ error: '見つかりません' }, 404);
    const before = (await taxRows()).rows;
    const checks = checkLawTaxRows(change.taxRows, before).filter((x) => x.state !== 'done');
    if (checks.length === 0) return c.json({ error: '表に入れる行がありません（もう入っています）' }, 400);
    const planned = change.stage === 'plan' || change.stage === 'passed' || change.stage === null;
    const source = { sourceUrl: change.url, checkedOn: jstToday() };
    const same = (r: TaxRateEntry) => checks.find((x) => x.row.category === r.category && x.row.rate === r.rate && x.row.from === r.from && (x.row.to ?? '') === (r.to ?? ''));
    const rows = [
      ...before.map((r) => (same(r) ? { ...r, planned, ...source } : r)),
      ...checks.filter((x) => x.state === 'new').map((x, i) => ({ id: `w-${Date.now().toString(36)}-${i}`, ...x.row, planned, ...source })),
    ];
    const op = c.get('operator');
    const r = await saveTaxTable(rows, op.id);
    if ('error' in r) return c.json(r, 400);
    // 予定で入れたものは、確定するまで未処理のまま残す
    if (!planned) await w.store.setStatus(change.id, 'done', '税率の表に入れた', op.displayName || op.email);
    await store.audit(op.id, 'law.watch_reflect', 'law', change.id, { rows: checks.map((x) => x.row), planned, source: change.url });
    return c.json({ ok: true, planned, notified: r.notified });
  });

  // 画面から入れる給与の表（第59.12.5節）。全社の給与の計算に効くので、見比べた印を画面だけに任せず、ここでも確かめる
  const hand = (c: Context<OpsEnv>) => (can(c, 'settings.manage') ? deps.lawWatch?.hand ?? null : null);
  const noHand = (c: Context<OpsEnv>) => (can(c, 'settings.manage') ? noWatch(c) : denied(c));
  /** 見比べた印がそろっているか。そろわなければ、その理由。 */
  const unseen = (e: LawTableEntry, b: { checked?: unknown; eyes?: unknown }): string | null => {
    if (b.checked !== true) return '公式のページを開いて、数と日付を見比べてください';
    const seen = new Set(Array.isArray(b.eyes) ? b.eyes : []);
    const left = e.eyes.filter((x) => !seen.has(x.id)).length;
    return left ? `まだ見比べていない数が ${left} 個あります` : null;
  };
  /** 入れ替わった表を計算に効かせ、変更を「対応した」にする。 */
  const applied = async () => { await deps.lawWatch!.hand!.live.refresh(); await deps.lawWatch!.watch.settle(); };
  const entryBody = (c: Context<OpsEnv>) => c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  /** 画面で見ていた文の日時。日時として読めなければ、どの文にも当たらない値にする。 */
  const seenAt = (b: Record<string, unknown>) => { const t = Date.parse(String(b['updatedAt'] ?? '')); return new Date(Number.isNaN(t) ? 0 : t).toISOString(); };
  const STALE = '見比べている間に、案が作り直されたか、ほかの人が操作しました。読み直して、もう一度見比べてください';
  /**
   * 案を表に入れる。運営管理者が 2 人以上いれば、もう 1 人が確かめるまで計算に使わない。
   *
   * @remarks 危険度: 全社の給与の計算に効く。確定した給与は変わらない（不変則 H-6）
   */
  app.post('/v1/ops/law-watch/tables/:id/enter', async (c) => {
    const h = hand(c);
    if (!h) return noHand(c);
    const [e, b] = [await h.entries.entry(c.req.param('id')), await entryBody(c)];
    if (!e || e.state !== 'draft') return c.json({ error: e ? STALE : '見つかりません' }, e ? 409 : 404);
    if (!lawEntryReady(e)) return c.json({ error: '確かめが通っていないので、入れられません。開発に回してください' }, 400);
    const problem = unseen(e, b);
    if (problem) return c.json({ error: problem }, 400);
    const op = c.get('operator');
    const second = (await store.activeAdminCount()) >= 2;
    const how = `公式のファイル（${e.files.map((f) => f.name).join('・') || e.source}）を読み取り、${e.checks.filter((k) => k.state === 'ok').map((k) => k.label).join('・')}を確かめ、運営管理者が公式のページと見比べた`;
    if (!(await h.entries.enter(e.id, String(b['hash'] ?? ''), { id: op.id, name: op.displayName || op.email }, how, second))) return c.json({ error: STALE }, 409);
    await store.audit(op.id, 'law.table_enter', 'law', e.id, { version: e.version, effectiveOn: e.effectiveOn, hash: e.valueHash, files: e.files.map((f) => f.sha256), eyes: e.eyes.length, second });
    if (!second) await applied();
    return c.json({ ok: true, waiting: second });
  });
  /** もう 1 人の運営管理者が確かめて、計算に使い始める。 */
  app.post('/v1/ops/law-watch/tables/:id/confirm', async (c) => {
    const h = hand(c);
    if (!h) return noHand(c);
    const [e, b] = [await h.entries.entry(c.req.param('id')), await entryBody(c)];
    if (!e || e.state !== 'waiting') return c.json({ error: e ? STALE : '見つかりません' }, e ? 409 : 404);
    const problem = unseen(e, b);
    if (problem) return c.json({ error: problem }, 400);
    const op = c.get('operator');
    if (!(await h.entries.confirm(e.id, { id: op.id, name: op.displayName || op.email }, (await store.activeAdminCount()) < 2))) return c.json({ error: '入れた人とは別の運営管理者が確かめてください' }, 409);
    await store.audit(op.id, 'law.table_confirm', 'law', e.id, { version: e.version, hash: e.valueHash });
    await applied();
    return c.json({ ok: true });
  });
  /** 確かめ待ちの表を、案に戻す。 */
  app.post('/v1/ops/law-watch/tables/:id/send-back', async (c) => {
    const h = hand(c);
    if (!h) return noHand(c);
    if (!(await h.entries.sendBack(c.req.param('id')))) return c.json({ error: STALE }, 409);
    await store.audit(c.get('operator').id, 'law.table_send_back', 'law', c.req.param('id'));
    return c.json({ ok: true });
  });
  /** 取り下げる前に、その表で確定した給与のある会社の数を見る。 */
  app.get('/v1/ops/law-watch/tables/:id/usage', async (c) => {
    const h = hand(c);
    if (!h) return noHand(c);
    const e = await h.entries.entry(c.req.param('id'));
    return e ? c.json({ companies: await h.entries.usage(e.version) }) : c.json({ error: '見つかりません' }, 404);
  });
  /**
   * 入れた表を取り下げる。その表で確定した給与のある会社には、人事の担当の人へ知らせる（確定した給与は変えない）。
   *
   * @remarks 危険度: 全社の給与の計算に効く。本体に同じ値の表がもう入っていれば、計算は変わらないので知らせない
   */
  app.post('/v1/ops/law-watch/tables/:id/withdraw', async (c) => {
    const h = hand(c);
    if (!h) return noHand(c);
    const note = String((await entryBody(c))['note'] ?? '').trim().slice(0, 300);
    if (!note) return c.json({ error: '取り下げるわけを書いてください' }, 400);
    const e = await h.entries.entry(c.req.param('id'));
    if (!e) return c.json({ error: '見つかりません' }, 404);
    await h.live.refresh();
    const own = h.live.overlaps.find((x) => x.table === e.table && x.effectiveOn === e.effectiveOn);
    const companies = await h.entries.usage(e.version);
    const op = c.get('operator');
    if (!(await h.entries.withdraw(e.id, { id: op.id, name: op.displayName || op.email }, note))) return c.json({ error: STALE }, 409);
    await h.live.refresh();
    const notified = companies > 0 && !own?.same ? await h.entries.notice(e.version, `「${e.version}」に誤りがありました`,
      'この表で確定した給与があります。確定した給与はそのままです。正しい表が入ったら知らせるので、給与の画面で訂正の回を作って差額を直してください。') : 0;
    await store.audit(op.id, 'law.table_withdraw', 'law', e.id, { version: e.version, note, companies, notified });
    // 正しい表を入れ直せるよう、変更を「確かめるもの」に戻す（案は次の見回りで作り直す）
    if (!own) for (const x of await deps.lawWatch!.store.changes(1_000)) if (x.sourceId === nextId(e.table, e.effectiveOn) && x.status === 'done') await deps.lawWatch!.store.setStatus(x.id, 'open', '', '');
    return c.json({ ok: true, companies, notified });
  });
  /** 本体に足すファイルとして書き出す（ローカル・自社運用へは、次のリリースで届ける）。 */
  app.get('/v1/ops/law-watch/tables/:id/export', async (c) => {
    const h = hand(c);
    if (!h) return noHand(c);
    const e = await h.entries.entry(c.req.param('id'));
    const a = e?.state === 'active' ? (await h.entries.active()).find((x) => x.table === e.table && x.effectiveOn === e.effectiveOn) : null;
    return e && a ? c.json(lawTableSource(e, a.value as LawTableValue, a.how, a.checkedOn)) : c.json({ error: '計算に使っている表だけを書き出せます' }, 404);
  });

  // 会社に知らせる文（第59.12.7節）。会社に届くのは、運営管理者が公式のページと見比べて「知らせる」を押したものだけ
  const tell = (c: Context<OpsEnv>) => (can(c, 'settings.manage') ? deps.lawWatch?.bulletins ?? null : null);
  const MOVED = '見ている間に、文が直されたか、ほかの人が操作しました。読み直して、もう一度見比べてください';
  /** 変更 1 つから、文を下書きする（見回りが作らないもの。運営の鍵で AI を使う）。 */
  app.post('/v1/ops/law-watch/changes/:id/bulletin', async (c) => {
    if (!tell(c)) return noHand(c);
    const r = await deps.lawWatch!.watch.draftFor(c.req.param('id'));
    if ('error' in r) return c.json(r, 400);
    await store.audit(c.get('operator').id, 'law.bulletin_draft', 'law', r.id, { change: c.req.param('id') });
    return c.json(r);
  });
  /** 案を直す。日付と数を、元の文ともう一度突き合わせる。 */
  app.put('/v1/ops/law-watch/bulletins/:id', async (c) => {
    const t = tell(c);
    if (!t) return noHand(c);
    const [id, b] = [c.req.param('id'), await entryBody(c)];
    const text = cleanBulletin(b);
    if ('error' in text) return c.json(text, 400);
    if (!(await t.edit(id, seenAt(b), text, bulletinUnverified(await t.material(id), text)))) return c.json({ error: MOVED }, 409);
    await store.audit(c.get('operator').id, 'law.bulletin_edit', 'law', id);
    return c.json({ ok: true });
  });
  /**
   * 会社に知らせる。
   *
   * @remarks 危険度: 全社に効く。運営管理者が、公式のページと見比べた印（`checked`）を付けたものだけ。文に会社のデータは入らない
   */
  app.post('/v1/ops/law-watch/bulletins/:id/send', async (c) => {
    const t = tell(c);
    if (!t) return noHand(c);
    const [id, b] = [c.req.param('id'), await entryBody(c)];
    if (b['checked'] !== true) return c.json({ error: '公式のページを開いて、文と日付を見比べてください' }, 400);
    const row = await t.get(id);
    if (!row || row.state !== 'draft') return c.json({ error: row ? MOVED : '見つかりません' }, row ? 409 : 404);
    const change = await deps.lawWatch!.store.change(row.changeId);
    // 下書きの後に、段階が分かり直していることがある
    const blocked = change ? bulletinBlocked(change) : '';
    if (blocked) return c.json({ error: blocked }, 400);
    const op = c.get('operator');
    const ours = change ? bulletinOurs(change, (await taxRows()).rows, jstToday()) : '';
    if (!(await t.send(id, seenAt(b), op.displayName || op.email, ours))) return c.json({ error: MOVED }, 409);
    await store.audit(op.id, 'law.bulletin_send', 'law', id, { title: row.title, change: row.changeId, unverified: row.unverified });
    return c.json({ ok: true });
  });
  /** 案を、知らせないことにする。戻すこともできる。 */
  for (const [path, action] of [['dismiss', 'law.bulletin_dismiss'], ['reopen', 'law.bulletin_reopen']] as const) {
    app.post(`/v1/ops/law-watch/bulletins/:id/${path}`, async (c) => {
      const t = tell(c);
      if (!t) return noHand(c);
      const [id, op] = [c.req.param('id')!, c.get('operator')];
      if (!(await (path === 'dismiss' ? t.dismiss(id, op.displayName || op.email) : t.reopen(id)))) return c.json({ error: MOVED }, 409);
      await store.audit(op.id, action, 'law', id);
      return c.json({ ok: true });
    });
  }
  /** 知らせたものを取り下げる。もう届いた会社には、会社の側のプログラムが取り消しを知らせる。 */
  app.post('/v1/ops/law-watch/bulletins/:id/withdraw', async (c) => {
    const t = tell(c);
    if (!t) return noHand(c);
    const note = String((await entryBody(c))['note'] ?? '').trim().slice(0, 300);
    if (!note) return c.json({ error: '取り下げるわけを書いてください（会社に届きます）' }, 400);
    const op = c.get('operator');
    if (!(await t.withdraw(c.req.param('id'), op.displayName || op.email, note))) return c.json({ error: MOVED }, 409);
    await store.audit(op.id, 'law.bulletin_withdraw', 'law', c.req.param('id'), { note });
    return c.json({ ok: true });
  });
  /** 知らせた文を、本体に入れるファイルとして書き出す（ローカル・自社運用へは、次のリリースで届ける）。 */
  app.get('/v1/ops/law-watch/bulletins/export', async (c) => {
    const t = tell(c);
    if (!t) return noHand(c);
    // 施行日が先のものも入れる（ローカルの形では、その日から画面に出す）
    const gaps = (await deps.lawWatch!.store.gapRows()).map(lawGapOf).filter((g): g is LawGap => !('hidden' in g));
    return c.json(bulletinSource(await t.posts(), gaps));
  });

  // 運営の AI の設定（第23.8.14節「マスター管理画面の設定を広げる」）。鍵は書くだけで返さない。試して通らなければ保存しない
  const aiDeps = deps.platformAi;
  const checkKey = (apiKey: string) => (aiDeps?.check ?? ((k: string) => checkGeminiText(k, defaultGeminiModels().standard)))(apiKey);
  app.get('/v1/ops/settings/ai', async (c) => {
    if (!aiDeps) return c.json({ error: 'AI の設定は使えません（暗号の鍵の設定がありません）' }, 503);
    const { month, start } = jstMonth(new Date());
    const [s, used] = await Promise.all([store.platformAiSettings(), store.platformAiTotal(start).catch(() => 0)]);
    return c.json({
      key: { source: s.keySet ? 'screen' : aiDeps.env.key ? 'env' : 'none', tail: s.keySet ? s.keyTail : aiDeps.env.key ? aiDeps.env.key.slice(-4) : null, setAt: s.keySetAt, setBy: s.keySetBy,
        // 配備の設定の鍵は試さずに入るので、つながった鍵などの貼り間違いをここで見せる
        problem: !s.keySet && aiDeps.env.key ? geminiKeyProblem(aiDeps.env.key) : null },
      tenantCapJpy: s.tenantCapJpy, platformCapJpy: s.platformCapJpy, envTenantCapJpy: aiDeps.env.tenantCapJpy,
      month: { month, usedJpy: Math.round(used) }, balanceEmptyAt: s.balanceEmptyAt,
    });
  });
  app.put('/v1/ops/settings/ai/key', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    if (!aiDeps) return c.json({ error: 'AI の設定は使えません（暗号の鍵の設定がありません）' }, 503);
    const b = await c.req.json<{ apiKey?: string }>().catch(() => ({} as { apiKey?: string }));
    const apiKey = (b.apiKey ?? '').trim();
    const problem = geminiKeyProblem(apiKey);
    if (problem) return c.json({ error: problem }, 400);
    const r = await checkKey(apiKey);
    const op = c.get('operator');
    if (!r.ok) {
      await store.audit(op.id, 'settings.ai_key_rejected', 'settings', 'ai', { tail: apiKey.slice(-4) });
      return c.json({ error: `入れた鍵（末尾 ${apiKey.slice(-4)}）は保存していません。${r.error}` }, 400);
    }
    await store.setPlatformAiKey(aiDeps.box.encrypt(apiKey), apiKey.slice(-4), op.id);
    await store.markPlatformBalance(false);
    await store.audit(op.id, 'settings.ai_key', 'settings', 'ai', { tail: apiKey.slice(-4) });
    return c.json({ ok: true, ms: r.ms });
  });
  app.delete('/v1/ops/settings/ai/key', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    if (!aiDeps) return c.json({ error: 'AI の設定は使えません（暗号の鍵の設定がありません）' }, 503);
    await store.setPlatformAiKey(null, null, c.get('operator').id);
    await store.audit(c.get('operator').id, 'settings.ai_key_delete', 'settings', 'ai');
    return c.json({ ok: true });
  });
  // いま効いている運営の鍵（画面の鍵、無ければ配備の設定の鍵）で試す。運営者なら誰でも
  app.post('/v1/ops/settings/ai/test', async (c) => {
    if (!aiDeps) return c.json({ error: 'AI の設定は使えません（暗号の鍵の設定がありません）' }, 503);
    const enc = await store.platformAiKeyEnc();
    let key = aiDeps.env.key;
    if (enc) {
      try { key = aiDeps.box.decrypt(enc); } catch { return c.json({ ok: false, ms: 0, error: '画面で入れた鍵を復号できませんでした（暗号の鍵が違います）' }); }
    }
    if (!key) return c.json({ ok: false, ms: 0, error: '運営の鍵が入っていません' });
    const problem = geminiKeyProblem(key);
    const r = problem ? { ok: false as const, ms: 0, error: problem } : await checkKey(key);
    if (r.ok) await store.markPlatformBalance(false);
    await store.audit(c.get('operator').id, 'settings.ai_test', 'settings', 'ai', { ok: r.ok });
    return c.json({ ...r, source: enc ? 'screen' : 'env', tail: key.slice(-4) });
  });
  app.put('/v1/ops/settings/ai/limits', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    if (!aiDeps) return c.json({ error: 'AI の設定は使えません（暗号の鍵の設定がありません）' }, 503);
    const b = await c.req.json<{ tenantCapJpy?: unknown; platformCapJpy?: unknown }>().catch(() => ({} as Record<string, unknown>));
    const yen = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
    const tenantCap = yen(b.tenantCapJpy);
    const platformCap = yen(b.platformCapJpy);
    for (const v of [tenantCap, platformCap]) {
      if (v !== null && (!Number.isInteger(v) || v <= 0 || v > 100_000_000)) return c.json({ error: '上限は 1 円以上の整数で入れてください（決めないなら空）' }, 400);
    }
    await store.setPlatformAiCaps(tenantCap, platformCap, c.get('operator').id);
    await store.audit(c.get('operator').id, 'settings.ai_limits', 'settings', 'ai', { tenantCapJpy: tenantCap, platformCapJpy: platformCap });
    return c.json({ ok: true, tenantCapJpy: tenantCap, platformCapJpy: platformCap });
  });

  // ---- AI の Google の接続を切り替える期限の日（第14.3.6.3節）。Google が日付を変えたら、本体を直さずに動かす ----
  app.get('/v1/ops/settings/google-deadline', async (c) => c.json({ deadline: await store.googleMcpDeadline() }));
  app.put('/v1/ops/settings/google-deadline', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const b = await c.req.json<{ deadline?: unknown }>().catch(() => ({} as { deadline?: unknown }));
    const day = typeof b.deadline === 'string' ? b.deadline : '';
    const at = new Date(`${day}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) return c.json({ error: '日付が正しくありません' }, 400);
    await store.setGoogleMcpDeadline(day, c.get('operator').id);
    await store.audit(c.get('operator').id, 'settings.google_deadline', 'settings', 'google', { deadline: day });
    return c.json({ deadline: day });
  });

  /** 各社の準備の様子。Google をつないでいる会社だけ。 */
  app.get('/v1/ops/google-agents', async (c) => c.json({ tenants: await store.googleAgentStates() }));

  // ---- MCP の 1 日の上限と、人の頼みごとに残す分（第14.3.6.8節）。見回りの間隔は、この数と人数から決まる ----
  app.get('/v1/ops/settings/google-limits', async (c) => c.json(await store.googleMcpLimits()));
  app.put('/v1/ops/settings/google-limits', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const b = await c.req.json<{ daily?: unknown; reserve?: unknown }>().catch(() => ({} as { daily?: unknown; reserve?: unknown }));
    const { daily, reserve } = b;
    if (!Number.isInteger(daily) || !Number.isInteger(reserve) || (daily as number) < 100 || (daily as number) > 100_000_000) return c.json({ error: '1 日の上限は、100 から 1 億までの整数で入れてください' }, 400);
    if ((reserve as number) < 0 || (reserve as number) >= (daily as number)) return c.json({ error: '残す分は、1 日の上限より小さくしてください' }, 400);
    const v = { daily: daily as number, reserve: reserve as number };
    await store.setGoogleMcpLimits(v, c.get('operator').id);
    await store.audit(c.get('operator').id, 'settings.google_limits', 'settings', 'google', v);
    return c.json(v);
  });

  // ---- 体験版（第23.3.2節「マスター管理画面」）。体験用の会社の中身は見ない ----
  const demoSub = deps.demoSubdomain !== undefined ? deps.demoSubdomain : demoSubdomain(process.env);
  const demoUrl = (c: Context<OpsEnv>) => (demoSub ? tenantLoginUrl(originOf(c), demoSub) : null);
  app.get('/v1/ops/demos', async (c) => c.json({
    demos: await store.listDemos(), defaults: await store.demoDefaults(), url: demoUrl(c), extendMaxDays: DEMO_EXTEND_MAX_DAYS, maxDays: DEMO_MAX_DAYS,
    signupUrl: demoSub ? `${tenantLoginUrl(originOf(c), demoSub).replace(/\/$/, '')}/start` : null, aiMonthJpy: await store.demoAiMonthTotal(),
  }));
  app.post('/v1/ops/demos', async (c) => {
    if (!can(c, 'demo.manage')) return denied(c);
    const url = demoUrl(c);
    if (!url) return c.json({ error: '体験版の入口が設定されていません（DEMO_SUBDOMAIN）' }, 409);
    const checked = checkNewDemo(await c.req.json<Record<string, unknown>>().catch(() => ({})), await store.demoDefaults());
    if (!checked.ok) return c.json({ error: checked.error }, 400);
    const v = checked.value;
    const op = c.get('operator');
    const password = newGuestPassword();
    const passwordHash = hashMachinePassword(password);
    // ゲスト ID がたまたま重なったら、引き直す
    for (let i = 0; i < 3; i++) {
      const loginId = newGuestLoginId();
      try {
        const d = await store.createDemo({ loginId, passwordHash, company: v.company, contact: v.contact, email: v.email, days: v.days, aiCapJpy: v.aiCapJpy, companyName: DEMO_COMPANY_NAME }, op.id);
        if (v.scene !== 'mid') await store.setDemoScene(d.id, v.scene);
        await store.audit(op.id, 'demo.create', 'demo', d.id, { loginId, days: v.days, aiCapJpy: v.aiCapJpy, scene: v.scene });
        return c.json({
          id: d.id, loginId, password, url, expiresAt: d.expiresAt,
          welcome: demoWelcomeText({ company: v.company, contact: v.contact, url, loginId, password, expiresAt: d.expiresAt }),
        }, 201);
      } catch (err) {
        if (err instanceof OpsRuleError && err.code === 'login_taken') continue;
        if (err instanceof OpsRuleError) return c.json({ error: tenantErrorText(err.code) }, 400);
        throw err;
      }
    }
    return c.json({ error: tenantErrorText('login_taken') }, 409);
  });
  app.post('/v1/ops/demos/:id/extend', async (c) => {
    if (!can(c, 'demo.manage')) return denied(c);
    const { days } = await c.req.json<{ days?: unknown }>().catch(() => ({ days: undefined }));
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > DEMO_EXTEND_MAX_DAYS) return c.json({ error: `延ばす日数は 1〜${DEMO_EXTEND_MAX_DAYS} 日で入れてください` }, 400);
    try {
      const expiresAt = await store.extendDemo(c.req.param('id'), n, c.get('operator').id);
      await store.audit(c.get('operator').id, 'demo.extend', 'demo', c.req.param('id'), { days: n, expiresAt });
      return c.json({ expiresAt });
    } catch (err) {
      if (err instanceof OpsRuleError) return c.json({ error: tenantErrorText(err.code) }, err.code === 'not_found' ? 404 : 400);
      throw err;
    }
  });
  app.post('/v1/ops/demos/:id/password', async (c) => {
    if (!can(c, 'demo.manage')) return denied(c);
    const password = newGuestPassword();
    try {
      await store.resetDemoPassword(c.req.param('id'), hashMachinePassword(password), c.get('operator').id);
      await store.audit(c.get('operator').id, 'demo.password', 'demo', c.req.param('id'));
      return c.json({ password });
    } catch (err) {
      if (err instanceof OpsRuleError) return c.json({ error: tenantErrorText(err.code) }, err.code === 'not_found' ? 404 : 400);
      throw err;
    }
  });
  app.post('/v1/ops/demos/:id/end', async (c) => {
    if (!can(c, 'demo.manage')) return denied(c);
    try {
      const tenantId = await store.endDemo(c.req.param('id'), c.get('operator').id);
      await store.audit(c.get('operator').id, 'demo.end', 'demo', c.req.param('id'), { tenantId });
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof OpsRuleError) return c.json({ error: tenantErrorText(err.code) }, err.code === 'not_found' ? 404 : 400);
      throw err;
    }
  });
  // 体験版の既定と、自分で申し込む体験の設定（第23.3.2節「既定」「設定」）。自分で申し込む体験の項目は省けば今のまま
  app.put('/v1/ops/settings/demo', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const cur = await store.demoDefaults();
    const days = Number(b['days']);
    const aiCapJpy = Number(b['aiCapJpy']);
    const selfSignup = typeof b['selfSignup'] === 'boolean' ? b['selfSignup'] : cur.selfSignup;
    const dailyLimit = b['dailyLimit'] === undefined ? cur.dailyLimit : Number(b['dailyLimit']);
    const monthlyAiCapJpy = b['monthlyAiCapJpy'] === undefined ? cur.monthlyAiCapJpy : Number(b['monthlyAiCapJpy']);
    if (!Number.isInteger(days) || days < 1 || days > DEMO_MAX_DAYS) return c.json({ error: `日数は 1〜${DEMO_MAX_DAYS} 日で入れてください` }, 400);
    if (!Number.isInteger(aiCapJpy) || aiCapJpy < 1 || aiCapJpy > 100_000) return c.json({ error: 'AI の上限は 1〜100,000 円で入れてください' }, 400);
    if (!Number.isInteger(dailyLimit) || dailyLimit < 0 || dailyLimit > 1000) return c.json({ error: '1 日の数は 0〜1,000 件で入れてください' }, 400);
    if (!Number.isInteger(monthlyAiCapJpy) || monthlyAiCapJpy < 0 || monthlyAiCapJpy > 10_000_000) return c.json({ error: '体験版全体の月の上限は 0〜10,000,000 円で入れてください' }, 400);
    await store.setDemoDefaults(days, aiCapJpy, c.get('operator').id);
    await store.setDemoSignup(selfSignup, dailyLimit, monthlyAiCapJpy, c.get('operator').id);
    await store.audit(c.get('operator').id, 'settings.demo', 'settings', 'demo', { days, aiCapJpy, selfSignup, dailyLimit, monthlyAiCapJpy });
    return c.json({ days, aiCapJpy, selfSignup, dailyLimit, monthlyAiCapJpy });
  });

  // ---- 申し込みの設定（第23.3.1節。第 0.630.0 版で「料金と請求」から改めた。ADR-0157） ----
  app.get('/v1/ops/signup', async (c) => c.json({ settings: await store.signupSettings() }));

  app.put('/v1/ops/signup', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const maxTenants = Number(b['maxTenants']);
    if (!Number.isInteger(maxTenants) || maxTenants < 0 || maxTenants > 100_000) return c.json({ error: '受け付ける会社の数は 0 以上の整数で入れてください（0 は上限なし）' }, 400);
    // 利用規約の本文（第23.3.1節）。本文を変えたら版も変える（同意した版と本文が食い違わないように）
    const termsText = typeof b['termsText'] === 'string' ? (b['termsText'] as string).replace(/\r\n/g, '\n').trim() : '';
    if (termsText.length > 100_000) return c.json({ error: '利用規約の本文は 10 万字までにしてください' }, 400);
    const before = await store.signupSettings();
    const termsVersion = typeof b['termsVersion'] === 'string' ? (b['termsVersion'] as string).trim().slice(0, 40) : '';
    if (before.termsText && termsText !== before.termsText && termsVersion === before.termsVersion) {
      return c.json({ error: '利用規約の本文を変えたときは、版も変えてください（同意した人が、どの本文に同意したかを分かるように）' }, 400);
    }
    const settings = { signupOpen: b['signupOpen'] === true, maxTenants, termsVersion, termsText };
    await store.saveSignupSettings(settings, c.get('operator').id);
    await store.audit(c.get('operator').id, 'signup.settings', 'settings', 'signup', {
      signupOpen: settings.signupOpen, maxTenants, termsVersion, termsChanged: termsText !== before.termsText, termsChars: termsText.length,
    });
    return c.json({ settings: await store.signupSettings() });
  });

  // 運営主体の設定（第23.8.14節）
  app.get('/v1/ops/settings/operator', async (c) => c.json({ profile: await store.operatorProfile() }));
  app.put('/v1/ops/settings/operator', async (c) => {
    if (!can(c, 'settings.manage')) return denied(c);
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const s = (k: string, max: number) => (typeof b[k] === 'string' ? (b[k] as string).trim().slice(0, max) : '');
    // 郵便番号は全角の数字とハイフンも受け、123-4567 の形にそろえる
    const postal = s('postalCode', 20).replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/[－ー‐−]/g, '-');
    const pm = /^(\d{3})-?(\d{4})$/.exec(postal);
    if (postal && !pm) return c.json({ error: '郵便番号は 123-4567 の形で入れてください' }, 400);
    const profile = { nameJa: s('nameJa', 200), nameEn: s('nameEn', 200), postalCode: pm ? `${pm[1]}-${pm[2]}` : '', address: s('address', 300), web: s('web', 300), contact: s('contact', 300) };
    if (profile.web && !/^https:\/\//.test(profile.web)) return c.json({ error: 'Web は https:// で始めてください' }, 400);
    await store.setOperatorProfile(profile, c.get('operator').id);
    await store.audit(c.get('operator').id, 'settings.operator', 'settings', 'operator', profile);
    return c.json({ profile });
  });

  app.post('/v1/ops/tenants', async (c) => {
    if (!can(c, 'tenant.create')) return denied(c);
    const checked = checkNewTenant(await c.req.json().catch(() => ({})));
    if (!checked.ok) return c.json({ error: checked.error }, 400);
    const op = c.get('operator');
    // 運営者のドメインだけは、ほかの会社と重ねて作れる（試しや見せる用の会社。第23.8.15節）
    const sharedDomain = opsSharedDomain(checked.value.domain, config.googleDomains);
    try {
      const id = await store.createTenant(checked.value, op.id, { sharedDomain });
      const v = checked.value;
      await store.audit(op.id, 'tenant.create', 'tenant', id, { subdomain: v.subdomain, domain: v.domain, admin: v.admin, status: v.status, ...(sharedDomain ? { sharedDomain } : {}) });
      const loginUrl = tenantLoginUrl(originOf(c), v.subdomain);
      return c.json({ id, loginUrl, welcome: welcomeText({ name: v.name, loginUrl, admin: v.admin, domain: v.domain }) }, 201);
    } catch (err) {
      if (err instanceof OpsRuleError) return c.json({ error: tenantErrorText(err.code) }, 409);
      throw err;
    }
  });

  app.put('/v1/ops/tenants/:id/status', async (c) => {
    if (!can(c, 'tenant.status')) return denied(c);
    const { status } = await c.req.json<{ status?: string }>().catch(() => ({ status: undefined }));
    if (status !== 'trial' && status !== 'active') return c.json({ error: tenantErrorText('status_invalid') }, 400);
    const op = c.get('operator');
    try {
      const from = await store.setTenantStatus(c.req.param('id'), status, op.id);
      if (from !== status) await store.audit(op.id, 'tenant.status', 'tenant', c.req.param('id'), { from, to: status });
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof OpsRuleError) return c.json({ error: tenantErrorText(err.code) }, err.code === 'not_found' ? 404 : 409);
      throw err;
    }
  });

  // ---- 運営者と操作履歴 ----
  app.get('/v1/ops/operators', async (c) => c.json({ operators: await store.listOperators() }));

  app.post('/v1/ops/operators', async (c) => {
    if (!can(c, 'operator.manage')) return denied(c);
    const b = await c.req.json<{ email?: string; displayName?: string; role?: string }>().catch(() => ({} as Record<string, string | undefined>));
    const email = (b.email ?? '').trim().toLowerCase();
    const role = b.role as OperatorRole;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.json({ error: 'メールアドレスを入れてください' }, 400);
    if (!opsDomainAllowed(email, config.googleDomains)) return c.json({ error: `運営者は ${config.googleDomains.join('・')} のアカウントにしてください` }, 400);
    if (!OPERATOR_ROLES.includes(role)) return c.json({ error: 'ロールを選んでください' }, 400);
    const op = c.get('operator');
    const added = await store.addOperator({ email, displayName: (b.displayName ?? '').trim() || email.split('@')[0]!, role, by: op.id });
    if (!added) return c.json({ error: 'すでに登録されています' }, 409);
    await store.audit(op.id, 'operator.add', 'operator', added.id, { email, role });
    return c.json({ operator: added }, 201);
  });

  app.put('/v1/ops/operators/:id', async (c) => {
    if (!can(c, 'operator.manage')) return denied(c);
    const b = await c.req.json<{ role?: string; status?: string }>().catch(() => ({} as Record<string, string | undefined>));
    const role = b.role !== undefined ? b.role as OperatorRole : undefined;
    const status = b.status !== undefined ? b.status as Operator['status'] : undefined;
    if (role !== undefined && !OPERATOR_ROLES.includes(role)) return c.json({ error: 'ロールが違います' }, 400);
    if (status !== undefined && status !== 'active' && status !== 'disabled') return c.json({ error: '状態が違います' }, 400);
    const target = await store.findOperator(c.req.param('id'));
    if (!target) return c.json({ error: '見つかりません' }, 404);
    // 運営管理者がいなくならないようにする（最後の 1 人のロールを下げる・無効にすることはできない）
    const losesAdmin = target.role === 'admin' && target.status === 'active' && ((role && role !== 'admin') || status === 'disabled');
    if (losesAdmin && (await store.activeAdminCount()) <= 1) return c.json({ error: '運営管理者が 1 人もいなくなるため、変えられません' }, 409);
    const updated = await store.updateOperator(target.id, { ...(role ? { role } : {}), ...(status ? { status } : {}) });
    await store.audit(c.get('operator').id, 'operator.update', 'operator', target.id, { ...(role ? { role } : {}), ...(status ? { status } : {}) });
    return c.json({ operator: updated });
  });

  // なくしたときの戻し方（第23.8.15節）: 別の運営管理者が、その人のパスキーを削除し、新しい登録の合言葉を出す
  app.post('/v1/ops/operators/:id/enroll-code', async (c) => {
    if (!can(c, 'operator.manage')) return denied(c);
    const target = await store.findOperator(c.req.param('id'));
    if (!target) return c.json({ error: '見つかりません' }, 404);
    const issued = await store.issueEnrollCode(target.id, c.get('operator').id);
    await store.audit(c.get('operator').id, 'operator.enroll_code', 'operator', target.id);
    return c.json(issued);
  });

  app.delete('/v1/ops/operators/:id/passkeys', async (c) => {
    if (!can(c, 'operator.manage')) return denied(c);
    if (c.req.param('id') === c.get('operator').id) return c.json({ error: '自分のパスキーは、別の運営管理者に削除してもらってください' }, 409);
    const target = await store.findOperator(c.req.param('id'));
    if (!target) return c.json({ error: '見つかりません' }, 404);
    await store.resetPasskeys(target.id);
    await store.audit(c.get('operator').id, 'operator.reset_passkeys', 'operator', target.id);
    return c.json({ ok: true });
  });

  app.get('/v1/ops/audit', async (c) => c.json({ entries: await store.listAudit(Number(c.req.query('limit') ?? 200)) }));

  // ---- システムログと証拠保全（第16.10.4節・第16.10.5節） ----
  /** 会社の絞り方（`tenant` が `system` なら会社に属さない仕組みの分、空ならすべて）。 */
  const logScope = (c: Context<OpsEnv>) => {
    const t = (c.req.query('tenant') ?? '').trim();
    return { tenantId: t && t !== 'system' ? t : null, system: t === 'system' };
  };
  const logDetail = (f: ReturnType<typeof parseLogFilter>) => ({ from: f.from, to: f.to, levels: f.levels, service: f.service, q: f.q ? '（言葉あり）' : null, requestId: f.requestId, runId: f.runId });

  // 見る（新しい順に 200 件。会社で絞ったら、その会社の詳細の履歴に残る。Q-237）
  app.get('/v1/ops/logs', async (c) => {
    const { tenantId, system } = logScope(c);
    const f = parseLogFilter(c.req.query(), { limit: SYSTEM_LOG_PAGE, maxDays: SYSTEM_LOG_KEEP_DAYS });
    const items = await store.readSystemLogs(tenantId, system, f);
    if (!f.before) await store.audit(c.get('operator').id, 'log.view', tenantId ? 'tenant' : 'system', tenantId ?? (system ? 'system' : '*'), logDetail(f));
    const last = items[items.length - 1];
    return c.json({ items, next: items.length === SYSTEM_LOG_PAGE && last ? { before: last.at, beforeId: last.id } : null, range: { from: f.from, to: f.to } });
  });

  // 範囲の日ごとの改ざんの確かめ（7 日まで）
  app.get('/v1/ops/logs/digests', async (c) => {
    const f = parseLogFilter(c.req.query(), { limit: 1, maxDays: 7 });
    return c.json({ items: await store.systemLogDigests(f.from.slice(0, 10), f.to.slice(0, 10)) });
  });

  // ダウンロード（全社は 1 日、会社で絞れば 28 日まで。100 万行まで）
  app.get('/v1/ops/logs/export', async (c) => {
    const op = c.get('operator');
    const { tenantId, system } = logScope(c);
    const format = c.req.query('format') === 'csv' ? 'csv' : 'jsonl';
    const f = parseLogFilter(c.req.query(), { limit: 100_000, maxDays: tenantId || system ? SYSTEM_LOG_KEEP_DAYS : 1 });
    const lines: SystemLogLine[] = [];
    for (let before = f.before; lines.length < SYSTEM_LOG_EXPORT_MAX;) {
      const page = await store.readSystemLogs(tenantId, system, { ...f, before, limit: Math.min(100_000, SYSTEM_LOG_EXPORT_MAX - lines.length) });
      lines.push(...page);
      if (page.length < 100_000) break;
      before = { at: page[page.length - 1]!.at, id: page[page.length - 1]!.id };
    }
    lines.reverse();
    const digests = await store.systemLogDigests(f.from.slice(0, 10), f.to.slice(0, 10)).catch(() => []);
    const zip = await logExportZip(lines, format, { kind: 'system-logs', scope: tenantId ? 'tenant' : system ? 'system' : 'all', tenantId, by: op.id, filter: logDetail(f) }, digests);
    await store.audit(op.id, 'log.download', tenantId ? 'tenant' : 'system', tenantId ?? (system ? 'system' : '*'), { ...logDetail(f), lines: lines.length, format });
    c.header('content-type', 'application/zip');
    c.header('content-disposition', `attachment; filename="m2office-system-logs-${tenantId ?? (system ? 'system' : 'all')}-${f.from.slice(0, 10)}.zip"`);
    return c.body(zip as unknown as ArrayBuffer);
  });

  // 証拠保全の一覧
  app.get('/v1/ops/evidence', async (c) => c.json({ items: await store.listEvidence() }));

  // 証拠保全を頼む（本文 tenantId（無ければ全体）・reason・days（1〜28））。ワーカーが組み立てる
  app.post('/v1/ops/evidence', async (c) => {
    const op = c.get('operator');
    if (!can(c, 'evidence.create')) return c.json({ error: 'この操作はできません' }, 403);
    const b = await c.req.json<{ tenantId?: unknown; reason?: unknown; days?: unknown }>().catch(() => ({} as { tenantId?: unknown; reason?: unknown; days?: unknown }));
    const reason = String(b.reason ?? '').trim();
    if (!reason || reason.length > 300) return c.json({ error: '理由を 1〜300 字で書いてください' }, 400);
    const days = b.days === undefined ? SYSTEM_LOG_KEEP_DAYS : Number(b.days);
    if (!(days >= 1 && days <= SYSTEM_LOG_KEEP_DAYS)) return c.json({ error: `保全する期間は 1〜${SYSTEM_LOG_KEEP_DAYS} 日にしてください` }, 400);
    const tenantId = typeof b.tenantId === 'string' && b.tenantId.trim() ? b.tenantId.trim() : null;
    if (tenantId && !(await store.tenantDetail(tenantId))) return c.json({ error: '会社が見つかりません' }, 404);
    const id = `ev-${crypto.randomUUID()}`;
    const to = new Date();
    await store.requestEvidence(id, tenantId, reason, new Date(to.getTime() - days * 86_400_000).toISOString(), to.toISOString(), op.id);
    await store.audit(op.id, 'evidence.create', tenantId ? 'tenant' : 'system', tenantId ?? '*', { evidenceId: id, days });
    return c.json({ id }, 202);
  });

  // 保全した ZIP をダウンロードする（8 MB ずつ流す）
  app.get('/v1/ops/evidence/:id/download', async (c) => {
    const op = c.get('operator');
    const id = c.req.param('id');
    const p = (await store.listEvidence()).find((x) => x.id === id);
    if (!p || p.status !== 'ready') return c.json({ error: '保全したものが見つかりません' }, 404);
    await store.audit(op.id, 'evidence.download', p.tenantId ? 'tenant' : 'system', p.tenantId ?? '*', { evidenceId: id, size: p.size, sha256: p.sha256 });
    let seq = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(ctrl) {
        const chunk = await store.evidenceChunk(id, seq++);
        if (chunk) ctrl.enqueue(chunk); else ctrl.close();
      },
    });
    c.header('content-type', 'application/zip');
    c.header('content-disposition', `attachment; filename="m2office-evidence-${p.createdAt.slice(0, 10)}-${id.slice(3, 11)}.zip"`);
    if (p.size) c.header('content-length', String(p.size));
    return c.body(stream);
  });

  // 1 年を過ぎた保全を消す（運営管理者だけ。本文 reason）
  app.delete('/v1/ops/evidence/:id', async (c) => {
    const op = c.get('operator');
    if (!can(c, 'evidence.delete')) return c.json({ error: 'この操作はできません' }, 403);
    const id = c.req.param('id');
    const b = await c.req.json<{ reason?: unknown }>().catch(() => ({} as { reason?: unknown }));
    const reason = String(b.reason ?? '').trim();
    if (!reason || reason.length > 300) return c.json({ error: '消す理由を 1〜300 字で書いてください' }, 400);
    const p = (await store.listEvidence()).find((x) => x.id === id);
    if (!p || p.status === 'deleted') return c.json({ error: '保全したものが見つかりません' }, 404);
    if (Date.parse(p.createdAt) > Date.now() - 365 * 86_400_000) return c.json({ error: '保全してから 1 年は消せません' }, 409);
    if (!(await store.deleteEvidence(id, op.id, reason))) return c.json({ error: '消せませんでした' }, 409);
    await store.audit(op.id, 'evidence.delete', p.tenantId ? 'tenant' : 'system', p.tenantId ?? '*', { evidenceId: id });
    return c.json({ ok: true });
  });

  return app;
}
