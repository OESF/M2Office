/**
 * @file Google の API を、利用者本人の許可で呼ぶための共通部分（仕様書 第14.3.4節）。
 *
 * アクセス トークンの取り直しと、Google の失敗を「断るときの言葉」に直す処理をここに集める。
 * Gmail とカレンダーの実装は、ここだけを通って Google を呼ぶ。
 */

import type { Repository, TenantCredential } from '../../repository/types.js';
import type { SecretBox } from '../../secrets/box.js';
import {
  GOOGLE_OAUTH_ENDPOINTS, GoogleOAuthError, refreshGoogleAccessToken, type GoogleOAuthEndpoints,
} from '../../google/oauth.js';
import { ConnectorUnavailableError, type ConnectorPrincipal } from '../types.js';
import { recordHealth } from '../../health/recorder.js';
import { noteApiDisabled, noteApiOk } from '../../google/api-gaps.js';
import { countGoogleCall } from '../../google/usage.js';

/** 接続先の健全性の記録に使う、サービスの呼び名（ドキュメント・スプレッドシート・スライドはドライブにまとめる。仕様書 第6.7.6節）。 */
const HEALTH_TARGET: Record<GoogleApiName, string> = {
  Gmail: 'google:gmail', カレンダー: 'google:calendar', ToDo: 'google:tasks', Chat: 'google:chat',
  ドライブ: 'google:drive', ドキュメント: 'google:drive', スプレッドシート: 'google:drive', スライド: 'google:drive',
  連絡先: 'google:contacts', Meet: 'google:meet',
};

/**
 * 呼んだ URL から、Google Cloud の API の名前（`gmail.googleapis.com` など）を決める（仕様書 第6.6.2節「足りない API を知らせる」）。
 * 分からなければ `null`。テストの呼び先（Google でない）も `null`。
 */
export function googleServiceOf(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.hostname === 'www.googleapis.com') {
    if (/^\/(upload\/)?drive\//.test(u.pathname)) return 'drive.googleapis.com';
    if (u.pathname.startsWith('/calendar/')) return 'calendar-json.googleapis.com';
    return null;
  }
  return /^[a-z]+\.googleapis\.com$/.test(u.hostname) ? u.hostname : null;
}

/**
 * 失敗を健全性の種類に直す（仕様書 第6.7.6節）。
 *
 * @returns 種類。本人の事情による断り（未接続・取り消し・許可の不足）と準備中は `null`（接続先の不調に数えない）
 */
function healthKindOf(err: unknown): string | null {
  if (err instanceof ConnectorUnavailableError) {
    if (err.kind === 'not-connected' || err.kind === 'revoked' || err.kind === 'insufficient-scope' || err.kind === 'not-implemented') return null;
    if (err.kind === 'unreachable') return /混み合/.test(err.message) ? 'busy' : 'unreachable';
    return 'setup';
  }
  return 'error';
}

/** 呼び先。テストでは手元の偽の Google に向ける。 */
export interface GoogleApiEndpoints {
  gmail: string;
  calendar: string;
  tasks: string;
  chat: string;
  /** Drive API（ファイルの一覧・取り出し・共有）。 */
  drive: string;
  /** Drive API の取り込み口（ファイルの中身を送る）。 */
  driveUpload: string;
  /** Docs API（文書への追記）。 */
  docs: string;
  /** Sheets API（表の作成・読み取り・行の追加）。 */
  sheets: string;
  /** Slides API（プレゼンテーションの作成と組み立て）。 */
  slides: string;
  /**
   * スプレッドシートの印刷の書き出し口（`…/{ID}/export?format=pdf&…`。向き・幅・枠線を選べる。仕様書 第52.3.1節）。
   * 省略時は本物の口（`https://docs.google.com/spreadsheets/d`）。
   */
  sheetsPrint?: string;
  /** People API（本人の Google の連絡先。仕様書 第27.15節）。省略時は本物の口。 */
  people?: string;
  /** Meet REST API（会議の記録と文字起こし。仕様書 第14.3.4節「Meet」）。省略時は本物の口。 */
  meet?: string;
  oauth: GoogleOAuthEndpoints;
}

export const GOOGLE_API_ENDPOINTS: GoogleApiEndpoints = {
  gmail: 'https://gmail.googleapis.com/gmail/v1',
  calendar: 'https://www.googleapis.com/calendar/v3',
  tasks: 'https://tasks.googleapis.com/tasks/v1',
  chat: 'https://chat.googleapis.com/v1',
  drive: 'https://www.googleapis.com/drive/v3',
  driveUpload: 'https://www.googleapis.com/upload/drive/v3',
  docs: 'https://docs.googleapis.com/v1',
  sheets: 'https://sheets.googleapis.com/v4',
  slides: 'https://slides.googleapis.com/v1',
  people: 'https://people.googleapis.com/v1',
  meet: 'https://meet.googleapis.com/v2',
  oauth: GOOGLE_OAUTH_ENDPOINTS,
};

/** アクセス トークンを、期限のこれだけ前に取り直す（ミリ秒）。 */
const REFRESH_MARGIN_MS = 60_000;

/** 1 回の呼び出しの待ち時間の上限（ミリ秒）。 */
const TIMEOUT_MS = 20_000;

/**
 * 許可とクライアントの出どころ。省略時は、本人の Google 連携（REST）のもの。
 * AI のための許可（MCP。仕様書 第14.3.6.4節）は、別の表と別のクライアントから引く。
 */
export interface GoogleGrantSource {
  grant(p: ConnectorPrincipal): Promise<{ refreshTokenEnc: string } | null>;
  client(tenantId: string): Promise<TenantCredential | null>;
  /** 許可が無いとき・切れたときに見せる文。 */
  messages: { notConnected: string; revoked: string; noClient: string };
}

/** 本人の Google 連携（REST）の出どころ。 */
function restGrants(repo: Repository): GoogleGrantSource {
  return {
    grant: (p) => repo.getGoogleConnection(p.tenantId, p.userId),
    client: (tenantId) => repo.getTenantCredential(tenantId, 'google_oauth'),
    messages: {
      notConnected: 'Google と接続していません。個人設定の「Google 連携」で接続してください',
      revoked: 'Google の許可が取り消されたか、期限が切れています。個人設定の「Google 連携」で接続し直してください',
      noClient: '会社の Google 接続の設定がありません。管理者に伝えてください',
    },
  };
}

/** 呼び先の API の、利用者に見せる名前。 */
export type GoogleApiName = 'Gmail' | 'カレンダー' | 'ToDo' | 'Chat' | 'ドライブ' | 'ドキュメント' | 'スプレッドシート' | 'スライド' | '連絡先' | 'Meet';

/**
 * 利用者ごとのアクセス トークンを配る（仕様書 第14.3.4節「誰の権限で呼ぶか」）。
 *
 * @remarks
 * **トークンはプロセスのメモリにだけ持つ。** データベースにもログにも書かない。
 * 期限の 1 分前まで使い回し、それを過ぎたら保存したリフレッシュ トークンから取り直す。
 * 取り直しは、依頼した本人の接続と、会社の OAuth クライアントで行う。ほかの人のもので代えない（不変則 I-9）。
 */
export class GoogleTokenSource {
  private readonly cache = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    repo: Repository,
    private readonly box: SecretBox,
    private readonly endpoints: GoogleOAuthEndpoints = GOOGLE_OAUTH_ENDPOINTS,
    private readonly now: () => number = () => Date.now(),
    /**
     * 取り直しで許可が無いと分かったとき（`invalid_grant`）に呼ぶ。後始末（接続を消し、業務を止め、知らせる）を行う口（仕様書 第6.5.2.1節 経路 2・3）。
     * 渡すのは本人と、取り直しに使ったリフレッシュ トークン（暗号化したもの）。失敗しても呼び出し元の断りは変えない
     */
    private readonly onRevoked?: (p: ConnectorPrincipal, refreshTokenEnc: string) => Promise<void>,
    /** 許可とクライアントの出どころ。省略時は本人の Google 連携。 */
    private readonly grants: GoogleGrantSource = restGrants(repo),
  ) {}

  /**
   * 本人のアクセス トークンを返す。
   *
   * @throws {ConnectorUnavailableError} 接続していない・許可が取り消された・会社のクライアントが無いか誤り・届かない
   */
  async token(p: ConnectorPrincipal): Promise<string> {
    const key = `${p.tenantId}:${p.userId}`;
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt - REFRESH_MARGIN_MS > this.now()) return hit.token;

    const [conn, cred] = await Promise.all([
      this.grants.grant(p),
      this.grants.client(p.tenantId),
    ]);
    if (!conn) {
      throw new ConnectorUnavailableError('not-connected', this.grants.messages.notConnected);
    }
    const clientId = typeof cred?.meta['clientId'] === 'string' ? cred.meta['clientId'] : '';
    if (!cred?.secretEnc || !clientId) {
      throw new ConnectorUnavailableError('no-client', this.grants.messages.noClient);
    }
    try {
      const r = await refreshGoogleAccessToken({
        clientId, clientSecret: this.box.decrypt(cred.secretEnc), refreshToken: this.box.decrypt(conn.refreshTokenEnc),
      }, this.endpoints);
      this.cache.set(key, { token: r.accessToken, expiresAt: this.now() + r.expiresIn * 1000 });
      return r.accessToken;
    } catch (err) {
      if (err instanceof GoogleOAuthError && err.detail === 'invalid_grant') {
        // Google の側で許可が外された（本人の取り消し・Workspace の管理者・アカウントの停止）。後始末を行ってから断る
        this.cache.delete(key);
        await this.onRevoked?.(p, conn.refreshTokenEnc).catch(() => undefined);
        throw new ConnectorUnavailableError('revoked', this.grants.messages.revoked);
      }
      if (err instanceof GoogleOAuthError && err.detail === 'invalid_client') {
        throw new ConnectorUnavailableError('client-error', '会社の Google 接続の設定に誤りがあります。管理者に伝えてください');
      }
      throw new ConnectorUnavailableError('unreachable', 'Google に届きませんでした。しばらくしてからもう一度お試しください');
    }
  }

  /** 使えなくなったトークンを捨てる（Google が 401 を返したとき）。 */
  forget(p: ConnectorPrincipal): void {
    this.cache.delete(`${p.tenantId}:${p.userId}`);
  }
}

/**
 * Google の API を 1 回呼ぶ。
 *
 * @param api 利用者に見せる API の名前（断りの文に使う）
 * @param init.missingOn400 `400 INVALID_ARGUMENT` も「見つからない」とみなす。**送る中身が決まっていて、
 *   不正になりうるのが ID だけの呼び出し**に限って使う（ToDo の完了。ID の形が違うと Google は 404 でなく 400 を返す）
 * @returns 応答の JSON。`404`・`410` なら `null`（呼び出し側が「見つからない」として扱う）
 * @throws {ConnectorUnavailableError} 許可が無い・API が無効・届かない
 *
 * @remarks
 * - `401` はトークンを捨てて **1 回だけ**取り直す（取り消された直後などに期限前でも失効するため）
 * - `429`・`5xx` は 1 秒待って **1 回だけ**やり直す
 * - **断りの文に、応答の中身を入れない**（メールの件名などが混ざりうるため）。Google の理由の短い符号だけを見る
 */
export async function callGoogle(
  tokens: GoogleTokenSource, p: ConnectorPrincipal, api: GoogleApiName,
  url: string, init: GoogleRequestInit = {},
): Promise<Record<string, any> | null> {
  const res = await requestGoogle(tokens, p, api, url, init);
  if (!res) return null;
  if (res.status === 204) return {};
  return (await res.json().catch(() => ({}))) as Record<string, any>;
}

/** Google への要求の中身。 */
export interface GoogleRequestInit {
  method?: string;
  /** JSON で送る中身。 */
  body?: unknown;
  /** JSON でない中身（ファイルの取り込みの multipart など）。`body` と一緒には使わない。 */
  raw?: { contentType: string; data: string | Uint8Array };
  /** 足して送るヘッダー（分けて送る口の始まりなど）。 */
  headers?: Record<string, string>;
  /** 待つ時間（ミリ秒）。大きいファイルを送るときだけ長くする。 */
  timeoutMs?: number;
  missingOn400?: boolean;
  /**
   * 断られたときに、Google の理由の文も添える。中身（メールの件名など）を含まない、設定を確かめる呼び出しだけに使う
   * （Chat の個別メッセージの場所の用意など。原因が会社の Google Cloud の設定にあるとき、文が無いと確かめられない）。
   */
  explain?: boolean;
}

/**
 * 分けて送る口の始まりを呼び、送り先（`Location` ヘッダー）を返す（ドライブの大きいファイル。第44.5節）。
 *
 * @returns 送り先の URL。`404`・`410` なら `null`
 * @throws {ConnectorUnavailableError} 許可が無い・API が無効・届かない（{@link callGoogle} と同じ）
 */
export async function callGoogleLocation(
  tokens: GoogleTokenSource, p: ConnectorPrincipal, api: GoogleApiName, url: string, init: GoogleRequestInit,
): Promise<string | null> {
  const res = await requestGoogle(tokens, p, api, url, init);
  if (!res) return null;
  await res.body?.cancel().catch(() => undefined);
  return res.headers.get('location');
}

/**
 * Google からファイルの中身を受け取る（ドライブの取り出し・書き出し）。
 *
 * @param maxBytes これを超える中身は受け取らない
 * @returns 中身。`404`・`410` なら `null`。大きすぎれば `{ tooLarge: true }`
 * @throws {ConnectorUnavailableError} 許可が無い・API が無効・届かない（{@link callGoogle} と同じ）
 */
export async function downloadGoogle(
  tokens: GoogleTokenSource, p: ConnectorPrincipal, api: GoogleApiName, url: string, maxBytes: number,
): Promise<{ bytes: Uint8Array } | { tooLarge: true } | null> {
  const res = await requestGoogle(tokens, p, api, url, {});
  if (!res) return null;
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    return { tooLarge: true };
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  return bytes.byteLength > maxBytes ? { tooLarge: true } : { bytes };
}

/**
 * ドライブのファイルの口に `supportsAllDrives=true` を付ける（共有ドライブのフォルダに置く・読むため。仕様書 第52.4節）。
 *
 * マイドライブのファイルにも付けてよい（Google の決まり）。書き出しの口（`/export`）は受け付けないので付けない。
 *
 * @param url 呼ぶ URL
 * @returns 付けた URL（ドライブのファイルの口でなければそのまま）
 */
export function withAllDrives(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  if (!/\/drive\/v3\/files/.test(u.pathname) || /\/export$/.test(u.pathname) || u.searchParams.has('supportsAllDrives')) return url;
  // 元の書き方（エスケープ）を変えないよう、文字のまま後ろに足す
  return `${url}${url.includes('?') ? '&' : '?'}supportsAllDrives=true`;
}

/**
 * Google へ 1 回要求し、成功した応答をそのまま返す（中身はまだ読まない）。
 *
 * @returns 成功した応答。`404`・`410`（と `missingOn400` の `400`）なら `null`
 */
async function requestGoogle(
  tokens: GoogleTokenSource, p: ConnectorPrincipal, api: GoogleApiName, rawUrl: string, init: GoogleRequestInit,
): Promise<Response | null> {
  const url = withAllDrives(rawUrl);
  // 接続先の健全性に、成否と時間だけを残す（仕様書 第6.7.6節。中身と誰の呼び出しかは残さない）
  const started = Date.now();
  try {
    const res = await requestGoogleOnce(tokens, p, api, url, init);
    recordHealth(p.tenantId, HEALTH_TARGET[api], true, Date.now() - started);
    // 足りないと覚えていた API なら、有効になったので消す（第6.6.2節「足りない API を知らせる」）
    const service = googleServiceOf(url);
    if (service) noteApiOk(p.tenantId, service);
    return res;
  } catch (err) {
    const kind = healthKindOf(err);
    if (kind) recordHealth(p.tenantId, HEALTH_TARGET[api], false, Date.now() - started, kind);
    // API が有効になっていないと断られたら、会社ごとに覚えて管理者ページに出す
    const service = err instanceof ConnectorUnavailableError ? (err as ConnectorUnavailableError & { service?: string }).service : undefined;
    if (service) noteApiDisabled(p.tenantId, service);
    throw err;
  }
}

/** Google の API を 1 回呼ぶ（401・429・5xx・届かないときの 1 回の呼び直しを含む）。 */
async function requestGoogleOnce(
  tokens: GoogleTokenSource, p: ConnectorPrincipal, api: GoogleApiName, url: string, init: GoogleRequestInit,
): Promise<Response | null> {
  for (let attempt = 1; ; attempt++) {
    const token = await tokens.token(p);
    // Google の量の上限は要求の 1 回ずつに数えられるので、呼び直しも数える（第14.3.5.5節）
    countGoogleCall(p.tenantId, url);
    let res: Response;
    try {
      res = await fetch(url, {
        method: init.method ?? 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(init.raw ? { 'content-type': init.raw.contentType } : {}),
          ...(init.headers ?? {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        ...(init.raw ? { body: typeof init.raw.data === 'string' ? init.raw.data : Buffer.from(init.raw.data) } : {}),
        signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
      });
    } catch {
      if (attempt === 1) continue;
      throw new ConnectorUnavailableError('unreachable', `${api}（Google）に届きませんでした。しばらくしてからもう一度お試しください`);
    }
    if (res.ok) return res;

    const body = (await res.json().catch(() => ({}))) as { error?: { status?: string; message?: string; errors?: { reason?: string }[]; details?: { reason?: string; metadata?: { service?: string } }[] } };
    // Chat は、会社の Google Cloud で Chat アプリを設定していないと 404 を返す（2026-09-25 に確認）。
    // 「見つからない」と取り違えず、会社の準備が要ることとして断る。文を見るのはここだけで、利用者には出さない
    if (res.status === 404 && /Chat app not found/i.test(body.error?.message ?? '')) {
      throw new ConnectorUnavailableError('api-disabled', '会社の Google Cloud で Chat アプリが設定されていません。管理者に伝えてください');
    }
    if (res.status === 404 || res.status === 410) return null;

    const reasons = [
      body.error?.status, ...(body.error?.errors ?? []).map((e) => e.reason), ...(body.error?.details ?? []).map((d) => d.reason),
    ].filter((x): x is string => typeof x === 'string');

    if (res.status === 400 && init.missingOn400 && reasons.some((r) => /INVALID_ARGUMENT|invalid/i.test(r))) return null;
    if (res.status === 401 && attempt === 1) { tokens.forget(p); continue; }
    if (res.status === 401) {
      throw new ConnectorUnavailableError('revoked', 'Google の許可が取り消されたか、期限が切れています。個人設定の「Google 連携」で接続し直してください');
    }
    const scopeShort = res.status === 403 && reasons.some((r) => /SCOPE_INSUFFICIENT|insufficientPermissions/i.test(r));
    // 本人が許可を足して接続し直した直後は、使い回しているトークンが足す前のもの。捨てて 1 回だけ取り直す（2026-11-12 に本物で確認）
    if (scopeShort && attempt === 1) { tokens.forget(p); continue; }
    if (scopeShort) {
      throw new ConnectorUnavailableError('insufficient-scope', `この操作に要る Google の許可（${api}）がありません。個人設定の「Google 連携」で接続し直して、許可を追加してください`);
    }
    if (res.status === 403 && reasons.some((r) => /SERVICE_DISABLED|accessNotConfigured/i.test(r))) {
      const err = new ConnectorUnavailableError('api-disabled', `会社の Google Cloud で ${api} の API が有効になっていません。管理者に伝えてください`);
      // どの API か（Google の応答にあればそれ、無ければ呼んだ先から）。管理者ページの「有効になっていない API」に使う
      const named = (body.error?.details ?? []).map((d) => d.metadata?.service).find((x): x is string => typeof x === 'string' && /^[a-z-]+\.googleapis\.com$/.test(x));
      const service = named ?? googleServiceOf(url);
      if (service) Object.assign(err, { service });
      throw err;
    }
    if ((res.status === 429 || res.status >= 500) && attempt === 1) {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      throw new ConnectorUnavailableError('unreachable', `${api}（Google）が混み合っています。しばらくしてからもう一度お試しください`);
    }
    // それ以外（400 など）は、こちらの組み立ての誤り。理由の符号だけを添える
    const why = init.explain && typeof body.error?.message === 'string' ? `。Google の答え: ${body.error.message.replace(/\s+/g, ' ').slice(0, 300)}` : '';
    throw new Error(`${api}（Google）が要求を受け付けませんでした（HTTP ${res.status}${reasons[0] ? `・${reasons[0]}` : ''}）${why}`);
  }
}
