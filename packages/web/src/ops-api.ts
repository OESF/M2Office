/**
 * @file マスター管理画面（仕様書 第23.8.15節）が呼ぶ運営の API（`/v1/ops`）。顧客の API（`api.ts`）とは別の口と別のログイン状態を使う。
 */

import type { LawArea, LawBulletin, LawBulletinText, LawNextTable, LawRun, LawSourceState, LawTableEntry, LawTableState, LawTaxRowCheck, LawWatchChange, RuntimeEnvironment, RuntimeNetTotal, RuntimeSampleDays, RuntimeSamplePoint, RunQueueReport } from '@m2office/shared';
import { logQuery, type EvidenceView, type SystemLogDigestView, type SystemLogPage, type SystemLogQuery } from './api.js';
import type { HealthViewRow } from './health-panel.js';

/** 運営の API の失敗。 */
export class OpsApiError extends Error {
  constructor(message: string, readonly status: number, readonly needsLogin = false) {
    super(message);
    this.name = 'OpsApiError';
  }
}

let csrf: string | null = null;

/** ログインが切れた（またはパスキーの確かめが要る）と分かったときに呼ぶもの。マスター管理画面の入口が登録する。 */
let onSignedOut: (() => void) | null = null;

/**
 * ログインが切れたときの扱いを登録する（仕様書 第23.8.15節「ログイン」）。運営の画面は 1 分ごとに読み直すので、
 * ログインが切れたまま開いておくと、断られる問い合わせが続く。入口がこれを受けてログインかパスキーの画面に戻し、読み直しを止める。
 *
 * @param handler 呼ぶもの。外すときは `null`
 */
export function setOpsSignedOutHandler(handler: (() => void) | null): void { onSignedOut = handler; }

/** 運営の API を呼ぶ。書き換える要求には CSRF の値を付ける。 */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/v1/ops${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(csrf ? { 'x-csrf-token': csrf } : {}), ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) {
    // ログインの状態を確かめる口（`/me`）の失敗は、入口が自分で扱う
    if (res.status === 401 && (body['needsLogin'] === true || body['needsPasskey'] === true) && path !== '/me') onSignedOut?.();
    throw new OpsApiError(typeof body['error'] === 'string' ? body['error'] : '通信に失敗しました', res.status, body['needsLogin'] === true);
  }
  return body as T;
}

const send = (method: string, body?: unknown): RequestInit => ({ method, body: JSON.stringify(body ?? {}) });

export type OperatorRole = 'admin' | 'support' | 'monitor';

/** 申し込みの設定（第23.3.1節。第 0.630.0 版で「料金の設定」から改めた）。 */
export interface OpsSignupSettingsView {
  signupOpen: boolean;
  /** 受け付ける会社の数の上限（0 は上限なし）。 */
  maxTenants: number;
  termsVersion: string;
  /** 利用規約（クラウド版）の本文（Markdown。申し込みのページのダイアログで見せる。第23.3.1節）。 */
  termsText: string;
  /** いま数えている会社の数（読むときだけ入る）。 */
  count?: number;
}

export interface OperatorView {
  id: string;
  email: string;
  displayName: string;
  role: OperatorRole;
  status: 'active' | 'disabled';
  createdAt: string;
  lastLoginAt: string | null;
  passkeyCount?: number;
}

/** 公開を申し込まれたクルーの受け付けの 1 件（仕様書 第54.7.3節・第50.19.10節 会社が出す）。出した会社は持たない。 */
export interface OpsTemplateSubmission {
  id: string; name: string; title: string; summary: string;
  /** submit（出したもの）・withdraw（取り下げの頼み。summary に理由） */
  kind: 'submit' | 'withdraw';
  removed: string[]; changed: string[]; files: string[];
  /** 作った人として載せる名前（空なら既定の名前）と、会社の側の AI の点検で気になったこと */
  author: string | null; review: string[];
  submittedAt: string; state: 'pending' | 'accepted' | 'rejected'; reason: string | null; decidedBy: string | null; decidedAt: string | null;
  destination: 'community' | 'template' | null; publishedName: string | null;
  /** 確かめ待ちのものだけ: 載せられない問題・インジェクションの印・クルーの ID */
  problems?: string[]; flags?: string[]; crewId?: string | null;
}

/** クルーの利用動向（仕様書 第50.19.10節、Q-417）。 */
export interface OpsExtensionStats {
  templates: { templateId: string; copiedTenants: number; maturedTenants: number; retainedTenants: number; tidied: number }[];
  built: number; fromTemplate: number; settled: number; tenants: number;
}

export interface OpsMe {
  operator: OperatorView;
  csrfToken: string;
  /** パスキーで確かめたか（第23.8.15節）。確かめるまでは、ほかの操作ができない。 */
  verified: boolean;
  passkeyCount: number;
  can: Record<'tenant.create' | 'tenant.status' | 'tenant.suspend' | 'tenant.lock' | 'operator.manage' | 'settings.manage' | 'evidence.create' | 'evidence.delete' | 'demo.manage' | 'template.manage', boolean>;
}

export interface TenantRow {
  id: string;
  subdomain: string;
  name: string;
  workspaceDomain: string | null;
  status: 'trial' | 'active' | 'suspended' | 'locked' | 'cancelled';
  createdAt: string;
  usersActive: number;
  usersInvited: number;
  users30d: number;
  lastUsedAt: string | null;
  runsToday: number;
  runs30d: number;
  runsFailed30d: number;
  conversations30d: number;
  aiCostMonth: number;
  filesBytes: number;
  extensions: number;
  googleConnections: number;
  /** 解約済みの会社の、データを消す日時と、管理者が解約したか（第23.3.3節）。 */
  purgeAt?: string | null;
  closedByAdmin?: boolean;
  /** この 24 時間の不正の兆しの数と、そのうち重いもの（中身と人は返さない）。古い API では無い。 */
  securitySignals24h?: number;
  securityHigh24h?: number;
}

export interface OpsAuditRow {
  id: string;
  operatorEmail: string | null;
  operatorId: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown>;
  occurredAt: string;
}

export interface TenantDetailView {
  tenant: { id: string; subdomain: string; name: string; workspaceDomain: string | null; status: TenantRow['status']; createdAt: string };
  seats: { displayName: string; roles: string[]; status: string; email: string | null; lastUsedAt: string | null }[];
  months: { month: string; runs: number; failed: number; conversations: number; aiCost: number; usersMax: number }[];
  currentMonth: { month: string; runs: number; failed: number; conversations: number; aiCost: number };
  health: {
    runs30d: number; failed30d: number; approvalsPending: number; approvalsOldest: string | null; googleConnections: number;
    targets: { target: string; ok: number; fail: number; avgMs: number | null; lastError: string | null }[];
    failedAgents: { agentId: string; count: number }[];
  };
  history: { action: string; actorId: string; detail: Record<string, unknown>; occurredAt: string }[];
}

/** 障害・計画停止（第16.11.3節 G-9）。 */
export interface IncidentRow {
  id: string;
  title: string;
  impact: 'down' | 'degraded' | 'maintenance';
  /** 対象の会社。`null` ならすべての会社。 */
  tenantIds: string[] | null;
  body: string;
  updates: { at: string; body: string; ended: boolean }[];
  startedAt: string;
  endedAt: string | null;
  createdLabel: string;
}

export interface ServerStatusView {
  queue: { queued: number; oldestQueuedAt: string | null; running: number; awaitingApproval: number };
  runs: { hour: number; hourFailed: number; today: number; todayFailed: number };
  workers: { id: string; at: string; version: string | null }[];
  schedulesLate: number;
  targets: { group: string; ok: number; fail: number; avgMs: number | null }[];
  database: { bytes: number; connections: number };
  filesBytes: number;
  ai: { today: number; month: number; lastMonthSamePeriod: number };
}

/** セキュリティの推移の 1 区切り（`at` は区切りの始まり。読めなかった材料は `null`）。 */
export interface EdgeTrendPointRow {
  at: string;
  alerts: number | null;
  waf: number | null;
  geoIn: number | null;
  geoOut: number | null;
}

/** 入口の守りと VPN の様子（仕様書 第23.8.7節「ネットワークの様子」）。読めなかった部分は `null`。 */
export interface EdgeStatusViewRow {
  /** 集める仕組みを入れてあるか（結果のファイルがあるか）。 */
  configured: boolean;
  last: {
    at: string;
    crowdsec: { local: number | null; shared: number | null; alerts24h: number | null; alerts7d?: number } | null;
    /** `in24h`・`out24h` は直近 24 時間に止めた数（第 0.510.0 版より前の結果には無い）。 */
    geo: { countries: string; inBlocked: number | null; outBlocked: number | null; in24h?: number | null; out24h?: number | null; listAt: string | null } | null;
    waf: { engine: string | null; hits24h: number | null; hits7d?: number | null } | null;
    certs: { count: number; nearest: string | null } | null;
    /** 推移（第23.8.7節「セキュリティの推移」。前の版の集める仕組みの結果には無い）。 */
    trend?: { hours: EdgeTrendPointRow[]; days: EdgeTrendPointRow[] };
    errors: string[];
  } | null;
  /** 最後に集めたのが 15 分より前。 */
  stale: boolean;
  /** 証明書のいちばん近い期限が 30 日を切った。 */
  certSoon: boolean;
  /** VPN の端末ごとの、網の中のアドレスと最後の接続。 */
  peers: { address: string; lastHandshake: string | null; connected: boolean }[];
  /** セキュリティの状態（第23.8.7節「セキュリティの状態」）。入れていなければ `null`。 */
  level: 'normal' | 'caution' | 'alert' | null;
  /** 当てはまった理由（警戒の理由が先）。 */
  reasons: string[];
  /** 理由ごとの状態とすること（`reasons` と同じ順）。 */
  findings: { level: 'caution' | 'alert'; text: string; action: string }[];
  /** 直近 24 時間に来たもの（多い順に 5 つまで）。国は ISO の 2 文字（分からなければ空）。 */
  top: { kinds: { label: string; count: number }[]; countries: { key: string; count: number }[]; waf: { label: string; count: number }[] };
}

/** 社外の控えの様子（仕様書 第20.4.6節「控え」）。 */
export interface CloudBackupViewRow {
  /** 入れてあるか（結果のファイルか、変更の記録を送る設定がある）。 */
  configured: boolean;
  last: {
    at: string; ok: boolean;
    database: { ok: boolean; error: string | null };
    files: { ok: boolean; error: string | null; snapshot: string | null };
    check: { at: string; ok: boolean; error: string | null } | null;
    /** 置き場にあるもの（第 0.504.0 版より前の結果には無い）。 */
    inventory?: {
      location: { kind: 'gcs'; bucket: string; project: string | null } | null;
      database: { count: number; oldest: string | null; newest: string | null; bytes: number } | null;
      files: { count: number; oldest: string | null; newest: string | null; bytes: number | null } | null;
    } | null;
  } | null;
  /** 最後の結果が 26 時間より古い。 */
  stale: boolean;
  archive: { enabled: boolean; lastArchivedAt: string | null; lastFailedAt: string | null; failedCount: number } | null;
  /** いま変更の記録を送れていない。 */
  archiveFailing: boolean;
  /** データベースを戻せる範囲。 */
  recoverable: { from: string | null; to: string | null };
  /** 更新の前の戻す点（新しい順）。`restorable` は戻せる範囲の中にあるか。 */
  restorePoints: { name: string; at: string; lsn: string | null; restorable: boolean }[];
  /** 次の毎晩の控えの予定。 */
  nextRunAt: string;
}

/** 会社 1 つの、AI の Google の接続の準備の様子（仕様書 第14.3.6.3節）。 */
export interface OpsGoogleAgentState {
  tenantId: string; name: string; state: 'rest' | 'ready' | 'mcp'; client: boolean; connected: number; granted: number;
  checkedAt: string | null; externalMail: boolean | null; busiest: number;
}

/** 運営の AI の設定（鍵の値は持たない）。 */
export interface OpsAiSettingsView {
  /** いま効いている鍵: 画面で入れたもの・配備の設定のもの・無し。`tail` は末尾 4 文字。`problem` は貼り間違いの言葉（無ければ null）。 */
  key: { source: 'screen' | 'env' | 'none'; tail: string | null; setAt: string | null; setBy: string | null; problem: string | null };
  /** 会社ごとの上限の既定（円）。画面で決めていなければ `null`（配備の設定の `envTenantCapJpy` が効く）。 */
  tenantCapJpy: number | null;
  /** 運営の鍵の全体の月の上限（円）。 */
  platformCapJpy: number | null;
  envTenantCapJpy: number | null;
  /** 運営の鍵での全社の今月の推定費用。 */
  month: { month: string; usedJpy: number };
  /** 運営の鍵の残高がなくなった時刻（なくなっていなければ `null`）。 */
  balanceEmptyAt: string | null;
}

export interface OperatorProfileView { nameJa: string; nameEn: string; postalCode: string; address: string; web: string; contact: string }

/** 画面から入れる給与の表 1 つ（仕様書 第59.12.5節）。 */
export type LawEntryView = LawTableEntry & {
  /** 案のうち、入れられるもの。 */
  ready: boolean;
  /** この表の変更の `sourceId`。 */
  changeSource: string;
  /** いまの人が、もう 1 人として確かめられるか。 */
  confirmable: boolean;
};

/** 制度の見張りの様子（仕様書 第59章）。 */
export interface LawWatchView {
  changes: (LawWatchChange & {
    taxCheck: LawTaxRowCheck[];
    /** この法令を挙げている、会社の決まりの部品（第63.19.1節）。 */
    ruleParts: { id: string; label: string }[];
    /** 施行日か境の日が近いか、過ぎている。 */
    urgent: boolean;
    /** 会社に知らせる文を、これから作れるか（第59.12.7節）。 */
    tellable: boolean;
    /** 会社の画面に出ているか（第59.7.1節）。対応待ちでなければ `null`。 */
    gap: { state: 'shown' | 'later' | 'ended' | 'hidden'; from: string; areas: LawArea[]; why: string } | null;
    /** 開発に渡す指示文と、GitHub の Issue を書く画面（第59.12.3節）。処理したものは `null`。 */
    dev: { text: string; issueUrl: string | null } | null;
  })[];
  sources: LawSourceState[];
  tables: LawTableState[];
  /** 毎年変わる表の、次の版の様子。 */
  next: LawNextTable[];
  /** これから 3 か月で変わるもの。 */
  ahead: { on: string; label: string }[];
  /** 画面から入れる給与の表（第59.12.5節）。 */
  entries: LawEntryView[];
  /** 本体の表と値が違う、画面から入れた表の呼び方。 */
  conflicts: string[];
  /** 会社に知らせる文（第59.12.7節）。 */
  bulletins: LawBulletin[];
  lastRun: LawRun | null;
  /** 定時の見回りが動くか（開発では止めてある）。 */
  scheduled: boolean;
  running: boolean;
}

/** 運営の税率の表の 1 行（仕様書 第15.1.1.1節）。 */
export interface TaxRateRow {
  id: string;
  category: 'standard' | 'food' | 'news' | 'exempt';
  rate: number;
  from: string;
  to?: string;
  planned?: boolean;
  note?: string;
  sourceUrl: string;
  checkedOn: string | null;
  updatedBy: string;
  updatedAt: string;
}

/** 停止・緊急停止・再開の申請（第23.8.6節）。 */
export interface StatusRequestRow {
  id: string;
  tenantId: string;
  tenantName: string | null;
  kind: 'suspend' | 'lock' | 'resume';
  reasonCode: string;
  reason: string;
  state: 'pending' | 'scheduled' | 'done' | 'rejected' | 'withdrawn';
  fromStatus: string | null;
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  effectiveAt: string | null;
  doneAt: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  /** 申請した本人が 1 人で承認したときの理由（ADR-0116）。 */
  decidedSoloNote: string | null;
  /** 発動した本人が 1 人で確かめたときの理由。 */
  confirmedSoloNote: string | null;
}

/** 代理アクセスの申請（第23.6.1節）。 */
export interface ProxyGrantRow {
  id: string; tenantId: string; tenantName: string; operatorId: string; operatorLabel: string; scope: 'admin' | 'runs'; reason: string;
  state: 'requested' | 'approved' | 'denied' | 'revoked' | 'ended' | 'withdrawn' | 'expired';
  requestedAt: string; decidedAt: string | null; hours: number | null; expiresAt: string | null; endedAt: string | null; views: number;
}

/** 体験（第23.3.2節）。相手の情報と数だけ。 */
export interface DemoRow {
  id: string; loginId: string; tenantId: string; company: string; contact: string; email: string;
  aiCapJpy: number; aiUsedJpy: number; filesBytes: number; createdBy: string; createdAt: string; expiresAt: string;
  endedAt: string | null; deletedAt: string | null; contactPurgedAt: string | null; termsAcceptedAt: string | null;
  loginCount: number; lastLoginAt: string | null; lockedUntil: string | null;
  state: 'active' | 'expired' | 'ended';
  /** 提供者（運営者・申し込み画面）。 */
  origin: 'ops' | 'self';
}

/** 体験版の既定と、自分で申し込む体験の設定。 */
export interface DemoDefaults {
  days: number; aiCapJpy: number;
  selfSignup: boolean; dailyLimit: number; monthlyAiCapJpy: number;
}

/** 体験の一覧の答え。`url` は入口（決めていなければ `null`）。 */
export interface DemoList {
  demos: DemoRow[];
  defaults: DemoDefaults;
  url: string | null;
  /** 自分で申し込む画面（紹介のページのボタンの行き先）。 */
  signupUrl: string | null;
  /** 体験版全体の今月の AI の利用（円）。 */
  aiMonthJpy: number;
  extendMaxDays: number;
  maxDays: number;
}

/** 会社一覧の CSV の書き出しの URL（ログイン状態の Cookie で開く）。 */
export const TENANTS_CSV_URL = '/v1/ops/tenants.csv';

export const opsApi = {
  providers: () => call<{ google: { enabled: boolean }; dev: { enabled: boolean; operators: { email: string; displayName: string; role: OperatorRole }[] } }>('/auth/providers'),
  googleLoginUrl: () => call<{ url: string }>('/auth/google/start'),
  devLogin: async (email: string) => { csrf = (await call<{ csrfToken: string }>('/auth/dev-login', send('POST', { email }))).csrfToken; },
  exchange: async (ticket: string) => { csrf = (await call<{ csrfToken: string }>('/auth/exchange', send('POST', { ticket }))).csrfToken; },
  me: async () => { const me = await call<OpsMe>('/me'); csrf = me.csrfToken; return me; },
  // 運営者のパスキー（第23.8.15節）。options は @simplewebauthn/browser にそのまま渡す
  passkeyRegisterOptions: (code?: string) => call<{ options: unknown }>('/passkey/register-options', send('POST', { code })),
  passkeyRegister: (response: unknown, name: string, code?: string) => call<{ ok: true }>('/passkey/register', send('POST', { response, name, code })),
  passkeyOptions: () => call<{ options: unknown }>('/passkey/options', send('POST')),
  passkeyVerify: (response: unknown) => call<{ ok: true }>('/passkey/verify', send('POST', { response })),
  myPasskeys: () => call<{ passkeys: { id: string; name: string; createdAt: string; lastUsedAt: string | null }[] }>('/me/passkeys'),
  deleteMyPasskey: (id: string) => call<{ ok: true }>(`/me/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  issueEnrollCode: (operatorId: string) => call<{ code: string; expiresAt: string }>(`/operators/${encodeURIComponent(operatorId)}/enroll-code`, send('POST')),
  resetPasskeys: (operatorId: string) => call<{ ok: true }>(`/operators/${encodeURIComponent(operatorId)}/passkeys`, { method: 'DELETE' }),
  logout: () => call<{ ok: true }>('/auth/logout', send('POST')),
  tenants: () => call<{ tenants: TenantRow[] }>('/tenants'),
  /** 秘書の学びの週ごとの数（ベータテスト。本人が共有を頼んだ人だけ。種類ごとの直しと、頼んだ数 `requests`）。 */
  learning: () => call<{ rows: { tenantId: string; person: string; week: string; kind: string; count: number }[] }>('/learning'),
  /** 道具の足りなさ（仕様書 第54.4.8節。直近 90 日の、種類と道具ごとの回数と会社の数。会社の名前は出さない）。 */
  toolGaps: () => call<{ rows: { kind: string; tool: string; count: number; tenants: number; lastDay: string }[] }>('/tool-gaps'),
  /** 公開を申し込まれたクルーの受け付けと、クルーの利用動向（仕様書 第54.7.3節・第50.19.10節。数だけで、出した会社は出さない）。 */
  templates: () => call<{ items: OpsTemplateSubmission[]; stats: OpsExtensionStats }>('/templates'),
  /** 公開を申し込まれたクルーを受ける・断る（運営管理者だけ。断るときは理由が要る。受けるときは置き場と名前）。 */
  decideTemplate: (id: string, decision: 'accepted' | 'rejected', reason: string, destination: 'community' | 'template' | null = null, name = '') =>
    call<{ ok: true }>(`/templates/${encodeURIComponent(id)}/decide`, send('POST', { decision, reason, destination, name })),
  createTenant: (b: { subdomain: string; name: string; domain: string; admin: string; status: 'trial' | 'active' }) =>
    call<{ id: string; loginUrl: string; welcome: string }>('/tenants', send('POST', b)),
  setTenantStatus: (id: string, status: 'trial' | 'active') => call<{ ok: true }>(`/tenants/${encodeURIComponent(id)}/status`, send('PUT', { status })),
  tenantDetail: (id: string) => call<{ detail: TenantDetailView; opsHistory: OpsAuditRow[] }>(`/tenants/${encodeURIComponent(id)}`),
  /** 稼働状況。`health` は全体の状態（第23.8.7節「全体の状態」）。 */
  server: () => call<{ status: ServerStatusView; backup: CloudBackupViewRow | null; edge: EdgeStatusViewRow | null; health: HealthViewRow }>('/server'),
  /** 全体の状態だけ（第23.8.7節「警戒のときの知らせ」の画面の帯）。 */
  health: () => call<{ health: HealthViewRow }>('/health'),
  /** 動いている環境（仕様書 第8.6.7.1節。クラウドの形では運営だけが見る）。 */
  runtime: () => call<RuntimeEnvironment>('/runtime'),
  /** 運営者のヘルプの章の一覧と、「PDF で読む」の本（仕様書 第23.8.16節）。`q` で題と本文を絞り込む。 */
  help: (q = '') => call<{ chapters: { id: string; title: string }[]; books: { name: string; title: string }[] }>(`/help${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
  /** 運営者のヘルプの 1 章（本文は Markdown）。 */
  helpChapter: (id: string) => call<{ chapter: { id: string; title: string; body: string } }>(`/help/${encodeURIComponent(id)}`),
  /** 機械の資源の推移と直近 24 時間の通信量（仕様書 第23.8.7節「機械の資源の図」「ネットワークの様子」）。 */
  runtimeSamples: (days: RuntimeSampleDays) => call<{ samples: RuntimeSamplePoint[]; net: RuntimeNetTotal; queue: RunQueueReport }>(`/runtime/samples?days=${days}`),
  /** 障害・計画停止の知らせ（仕様書 第16.11.3節 G-9）。 */
  incidents: () => call<{ incidents: IncidentRow[] }>('/incidents'),
  openIncident: (b: { title: string; impact: IncidentRow['impact']; body: string; tenants: string[] | null; startedAt: string | null }) =>
    call<{ id: string; notified: number }>('/incidents', send('POST', b)),
  updateIncident: (id: string, body: string) => call<{ notified: number }>(`/incidents/${encodeURIComponent(id)}/update`, send('POST', { body })),
  closeIncident: (id: string, body: string, endedAt: string | null) => call<{ notified: number }>(`/incidents/${encodeURIComponent(id)}/close`, send('POST', { body, endedAt })),
  /** 消費税の税率の表（法令の表の 1 つ。第15.1.1.1節）。`bundled` は運営がまだ直していないこと。`drafts` は全社の書類の下書きの数。 */
  taxRates: () => call<{ rows: TaxRateRow[]; bundled: boolean; drafts: number }>('/tax-rates'),
  saveTaxRates: (rows: Partial<TaxRateRow>[]) => call<{ rows: TaxRateRow[]; bundled: boolean; notified: number }>('/tax-rates', send('PUT', { rows })),
  /** 制度の見張り（仕様書 第59章）。 */
  lawWatch: () => call<LawWatchView>('/law-watch'),
  runLawWatch: () => call<{ ok: true }>('/law-watch/run', send('POST', {})),
  setLawChange: (id: string, status: LawWatchChange['status'], note = '') => call<{ ok: true }>(`/law-watch/changes/${encodeURIComponent(id)}/status`, send('POST', { status, note })),
  /** AI が関わらないと見立てたものを、まとめて片付ける。 */
  sweepLawChanges: (ids: string[]) => call<{ count: number }>('/law-watch/sweep', send('POST', { ids })),
  /** 税率の案を表に入れる。`checked` は公式のページと見比べた印。 */
  reflectLawChange: (id: string) => call<{ ok: true; planned: boolean; notified: number }>(`/law-watch/changes/${encodeURIComponent(id)}/reflect`, send('POST', { checked: true })),
  /** 給与の表の案を入れる。`hash` は見比べた案の指紋、`eyes` は見比べた数の番号。 */
  enterLawTable: (id: string, hash: string, eyes: string[]) => call<{ ok: true; waiting: boolean }>(`/law-watch/tables/${encodeURIComponent(id)}/enter`, send('POST', { checked: true, hash, eyes })),
  /** もう 1 人として確かめる。 */
  confirmLawTable: (id: string, eyes: string[]) => call<{ ok: true }>(`/law-watch/tables/${encodeURIComponent(id)}/confirm`, send('POST', { checked: true, eyes })),
  sendBackLawTable: (id: string) => call<{ ok: true }>(`/law-watch/tables/${encodeURIComponent(id)}/send-back`, send('POST', {})),
  /** その表で確定した給与のある会社の数。 */
  lawTableUsage: (id: string) => call<{ companies: number }>(`/law-watch/tables/${encodeURIComponent(id)}/usage`),
  withdrawLawTable: (id: string, note: string) => call<{ ok: true; companies: number; notified: number }>(`/law-watch/tables/${encodeURIComponent(id)}/withdraw`, send('POST', { note })),
  /** 本体に足すファイルの名前と中身。 */
  exportLawTable: (id: string) => call<{ name: string; text: string }>(`/law-watch/tables/${encodeURIComponent(id)}/export`),
  /** 変更 1 つから、会社に知らせる文を AI が下書きする（第59.12.7節）。 */
  draftLawBulletin: (changeId: string) => call<{ id: string }>(`/law-watch/changes/${encodeURIComponent(changeId)}/bulletin`, send('POST', {})),
  /** 案を直す。`updatedAt` は、見ていた文の日時（その後に変わっていれば断られる）。 */
  saveLawBulletin: (id: string, updatedAt: string, t: LawBulletinText) => call<{ ok: true }>(`/law-watch/bulletins/${encodeURIComponent(id)}`, send('PUT', { ...t, updatedAt })),
  /** 会社に知らせる。`checked` は公式のページと見比べた印。 */
  sendLawBulletin: (id: string, updatedAt: string) => call<{ ok: true }>(`/law-watch/bulletins/${encodeURIComponent(id)}/send`, send('POST', { checked: true, updatedAt })),
  dismissLawBulletin: (id: string) => call<{ ok: true }>(`/law-watch/bulletins/${encodeURIComponent(id)}/dismiss`, send('POST', {})),
  reopenLawBulletin: (id: string) => call<{ ok: true }>(`/law-watch/bulletins/${encodeURIComponent(id)}/reopen`, send('POST', {})),
  withdrawLawBulletin: (id: string, note: string) => call<{ ok: true }>(`/law-watch/bulletins/${encodeURIComponent(id)}/withdraw`, send('POST', { note })),
  /** 知らせた文を、本体に入れるファイルとして書き出す。 */
  exportLawBulletins: () => call<{ name: string; text: string }>('/law-watch/bulletins/export'),
  /** 運営の AI の設定（仕様書 第23.8.14節「マスター管理画面の設定を広げる」）。鍵の値は返らない。 */
  aiSettings: () => call<OpsAiSettingsView>('/settings/ai'),
  setAiKey: (apiKey: string) => call<{ ok: true; ms: number }>('/settings/ai/key', send('PUT', { apiKey })),
  deleteAiKey: () => call<{ ok: true }>('/settings/ai/key', send('DELETE')),
  testAiKey: () => call<{ ok: boolean; ms: number; error?: string; source?: 'screen' | 'env'; tail?: string }>('/settings/ai/test', send('POST', {})),
  /** AI の Google の接続を切り替える期限の日（第14.3.6.3節）。 */
  googleDeadline: () => call<{ deadline: string }>('/settings/google-deadline'),
  googleLimits: () => call<{ daily: number; reserve: number }>('/settings/google-limits'),
  /** 各社の準備の様子（第14.3.6.3節）。 */
  googleAgents: () => call<{ tenants: OpsGoogleAgentState[] }>('/google-agents'),
  setGoogleLimits: (v: { daily: number; reserve: number }) => call<{ daily: number; reserve: number }>('/settings/google-limits', send('PUT', v)),
  setGoogleDeadline: (deadline: string) => call<{ deadline: string }>('/settings/google-deadline', send('PUT', { deadline })),
  setAiLimits: (b: { tenantCapJpy: number | null; platformCapJpy: number | null }) => call<{ ok: true }>('/settings/ai/limits', send('PUT', b)),
  /** 体験版（仕様書 第23.3.2節）。パスワードは出したときに 1 度だけ返る。 */
  demos: () => call<DemoList>('/demos'),
  createDemo: (b: { company: string; contact: string; email: string; days: number; aiCapJpy: number; scene: string }) =>
    call<{ id: string; loginId: string; password: string; url: string; expiresAt: string; welcome: string }>('/demos', send('POST', b)),
  extendDemo: (id: string, days: number) => call<{ expiresAt: string }>(`/demos/${encodeURIComponent(id)}/extend`, send('POST', { days })),
  resetDemoPassword: (id: string) => call<{ password: string }>(`/demos/${encodeURIComponent(id)}/password`, send('POST')),
  endDemo: (id: string) => call<{ ok: true }>(`/demos/${encodeURIComponent(id)}/end`, send('POST')),
  setDemoDefaults: (b: DemoDefaults) => call<DemoDefaults>('/settings/demo', send('PUT', b)),
  signup: () => call<{ settings: OpsSignupSettingsView }>('/signup'),
  setSignup: (b: OpsSignupSettingsView) => call<{ settings: OpsSignupSettingsView }>('/signup', send('PUT', b)),
  operatorProfile: () => call<{ profile: OperatorProfileView }>('/settings/operator'),
  setOperatorProfile: (p: OperatorProfileView) => call<{ profile: OperatorProfileView }>('/settings/operator', send('PUT', p)),
  statusRequests: (tenantId?: string) => call<{ requests: StatusRequestRow[]; solo: boolean }>(`/status-requests${tenantId ? `?tenant=${encodeURIComponent(tenantId)}` : ''}`),
  requestStatus: (tenantId: string, b: { kind: StatusRequestRow['kind']; reasonCode: string; reason: string }) =>
    call<{ id: string; notice: string | null }>(`/tenants/${encodeURIComponent(tenantId)}/requests`, send('POST', b)),
  decideStatus: (id: string, approve: boolean, soloNote?: string) => call<{ state: string; notice: string | null }>(`/status-requests/${encodeURIComponent(id)}/decide`, send('POST', { approve, soloNote })),
  withdrawStatus: (id: string) => call<{ ok: true }>(`/status-requests/${encodeURIComponent(id)}/withdraw`, send('POST')),
  confirmLock: (id: string, soloNote?: string) => call<{ ok: true }>(`/status-requests/${encodeURIComponent(id)}/confirm`, send('POST', { soloNote })),
  proxyGrants: (tenantId?: string) => call<{ grants: ProxyGrantRow[] }>(`/proxy${tenantId ? `?tenant=${encodeURIComponent(tenantId)}` : ''}`),
  requestProxy: (tenantId: string, scope: 'admin' | 'runs', reason: string) => call<{ id: string }>(`/tenants/${encodeURIComponent(tenantId)}/proxy`, send('POST', { scope, reason })),
  openProxy: (id: string) => call<{ url: string }>(`/proxy/${encodeURIComponent(id)}/open`, send('POST')),
  endProxy: (id: string) => call<{ ok: true }>(`/proxy/${encodeURIComponent(id)}/end`, send('POST')),
  operators: () => call<{ operators: OperatorView[] }>('/operators'),
  addOperator: (b: { email: string; displayName: string; role: OperatorRole }) => call<{ operator: OperatorView }>('/operators', send('POST', b)),
  updateOperator: (id: string, b: { role?: OperatorRole; status?: 'active' | 'disabled' }) => call<{ operator: OperatorView }>(`/operators/${encodeURIComponent(id)}`, send('PUT', b)),
  audit: () => call<{ entries: OpsAuditRow[] }>('/audit'),
  /** すべての会社のシステムログ（仕様書 第16.10.4節）。 */
  logs: (q: SystemLogQuery) => call<SystemLogPage>(`/logs?${logQuery(q)}`),
  logDigests: (q: SystemLogQuery) => call<{ items: SystemLogDigestView[] }>(`/logs/digests?${logQuery(q)}`),
  /** ダウンロードの URL（運営のログイン状態の Cookie で開く）。 */
  logExportUrl: (q: SystemLogQuery, format: 'jsonl' | 'csv') => `/v1/ops/logs/export?${logQuery(q)}&format=${format}`,
  /** 証拠保全（第16.10.5節）。 */
  evidence: () => call<{ items: EvidenceView[] }>('/evidence'),
  createEvidence: (tenantId: string | null, reason: string, days: number) => call<{ id: string }>('/evidence', send('POST', { tenantId, reason, days })),
  evidenceUrl: (id: string) => `/v1/ops/evidence/${encodeURIComponent(id)}/download`,
  deleteEvidence: (id: string, reason: string) => call<{ ok: true }>(`/evidence/${encodeURIComponent(id)}`, send('DELETE', { reason })),
};
