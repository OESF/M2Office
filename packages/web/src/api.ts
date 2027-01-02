/**
 * @file 画面から API を呼ぶ唯一の入口。Cookie と CSRF トークンを扱い、ログイン切れを画面に知らせる。
 *
 * 画面は API を経由する以外にデータへ到達する手段を持たない（A-2）。
 *
 * @see 仕様書 第13.1節 公開の方針
 * @see 仕様書 第20.7節 認証の実装方針
 */

import type { CompanyDesignView, LawGap, MailOverview, OnsiteLawWatchView, MailThreadDetail, SiteEditView, SlideDesign,
  BkAccount, BkAccountFile, BkAccountItem, BkAccountPlan, BkListRow, BkAdvice, BkAsset, BkAssetGuess, BkCompanyView, BkAssetOption, BkBankAccount, BkBankRow, BkCashTried, BkCashView, BkPlan, BkLoanView, BkLoanReading, BkCheck, BkClosingAnswers, BkClosingKind, BkClosingView, BkCorpAnswers, BkCorpFormat, BkCorpView, BkIncomeAnswers, BkIncomeClosed, BkIncomeFormat, BkIncomeRead, BkPriorRead, BkPriorUndo, BkIncomeView, BkCtAnswers, BkDeadlineView, BkOutlookDeals, BkOutlookView, BkOwnerOutlookView, BkPlanDraft, BkFiler, BkReturnFormat, BkReturnView, BkEntry, BkExportFormat, BkMonthResult, BkNote, BkPeriod, BkRule, BkLateView, BkRepeatView, BkBudgetSums, BkBudgetView, BkBankView, BkMoveView, BkStoryPart, BkBreakdown, BkPartyName, BkOpeningPart, BkShare, BkSlipDraft, BkStatements, BkSection, BkTaxRecord, BkTrial, BkUnit, BkUnitResult, BkUnitRule, BkLease, BkPropertyStatement, BkRental, BkRentalResult, BkRentalRule, BkRentCheck, BkUnitShare, BkVoucher, BkWhatIf, BkWhatIfResult, AccountingSettings, BkSampleMark,
} from '@m2office/shared';
import type { SiteChatAiField, SiteChatConfig, SiteChatQa, SiteChatState } from '@m2office/shared';
import type { ReceptionCheckinView, ReceptionDevice, ReceptionDeviceRole, ReceptionPurpose, ReceptionResponseKind, ReceptionLanguage, ReceptionSettings, ReceptionSummary, ReceptionVisitView } from '@m2office/shared';
import type { ExpenseCategory, ExpenseFareResult, ExpenseItem, ExpenseOutsidePerson, ExpensePass, ExpensePerson, ExpenseRulesView, ExpensesSettings } from '@m2office/shared';
import type { CrmAccount, CrmAudience, CrmAccountStatus, CrmDeal, CrmEvent, CrmForecastView, CrmImport, CrmOutreachEffect, CrmOutreachSource, CrmReview, CrmSurveyRecipient, CrmFollowup, CrmLinkKind, CrmLostReason, CrmManualEventKind, CrmRecordConsent, CrmExpiredAccount, CrmPerson, CrmPersonErased, CrmPersonRecord, CrmRelation, CrmStageSet } from '@m2office/shared';
import type { BkSoleAnswers, BkSoleChecks, BkSoleStatementView } from '@m2office/shared';
import type { Project, ProjectAlert, ProjectCalendarChoice, ProjectEvent, ProjectForEmployee, ProjectImpact, ProjectLink, ProjectLinkedInfo, ProjectMember, ProjectPartner, ProjectStatus, ProjectTask, ProjectTaskRef, ProjectTaskStatus, ProjectVisibility } from '@m2office/shared';
import type { AnyCompanyRuleKind, CompanyRuleAnswer, CompanyRuleDocKind, CompanyRuleDraftView, CompanyRuleReading, CompanyRulesOverview, RuleTermsCheck, WorkRulesForm } from '@m2office/shared';
import type { ExportExternalView, ExportOptionsView, ExportRequest, ExportResultView, ExportSourceKind } from '@m2office/shared';
import type { RuntimeEnvironment, RuntimeNetTotal, RuntimeSampleDays, RuntimeSamplePoint, RunQueueReport, NodeSecurityNotice, DeliveryView, DataRecipient, InventoryItemEvent, InventoryMarketCheck, InventoryUsageRow, InventoryWeeklyUsage, CardCorners, CardEnglish, LibraryFacets, LibraryItem, LibraryGraph, LibraryItemPage, LibraryItemView, LibraryMailState, LibraryProgress, LibraryShareScope, MediaKind, MediaScreen, MediaScriptPatch, MediaSeconds, MediaSide, MediaSolidWork, MediaText, MediaVersion, MediaWork, MediaWorkDetail, PrintDesign, PrintDesignDetailView, PrintKind, PrintSize, PrintState,
  Approval, Artifact, Brief, InventoryOrder, Notification, Run, RunStep, Schedule, ScheduleRule, Tenant,
  TenantSettings, User, UserSettings, CardFields, Contact, ContactChange, ContactScope,
  InventoryItem, InventoryItemKind, InventoryItemView, InventoryLocation, InventoryMove, InventoryMoveKind, InventoryOutPurpose, InventorySettings, InventoryStockRow, InventoryTaxReview,
  HrEmployee, HrEmployeeView, HrSettings, HrTask, HrTerms,
  AttClose, AttDay, AttPeriod, AttPunchKind, AttTotals, LeaveBalance, LeaveGrant, LeaveTake,
  HrFamilyMember, HrPayrollProfile, HrStandardPay, PayRun, PaySlip, PayCheck, HrNoticeSettings, HrDeadline, PayAdjustment, BonusPlan,
  YeaDeclaration, YeaDeclarationView, YeaResult, SocialDetermination, SocialEvent, InsuranceEligibility, LaborInsuranceData, LaborInsuranceView, ShiftView, ShiftBoard, HrShiftSettings, HrShift, HrAnnualSettings, HrFlexSettings, HrTerminalSettings,
  InventoryCount, InventoryCountRow, InventoryCountScope, InventoryCountView, InventorySupplier,
  InventoryBooking, InventoryBookingMapping, InventoryBookingSource, InventoryPublication, InventoryPublicationScope, InventoryPublicSnapshot,
  InventoryCatalogScope, InventorySaleUnmatched, ExternalApp, AppFunctionId, AppFunctionInfo, AppSettings, AppSettingOptions, AppBindingView,
  SignageAsset, SignageAssetSet, SignageBand, SignageEntry, SignageScreen, SignageSettings, SignageTextPlace, SignageTransition, SignageInterruptInput, SignageInterruptView, SignagePhrase, SignageSound,
  ColumnWordPress, WebColumn, WebColumnSettings, WebColumnVersion, WebColumnTheme, ColumnPlanSlot, ColumnSignageSet, ColumnImageStyle, ColumnNarrationVoice, ColumnBgmTrack,
  Inquiry, InquiryDetail, InquiryParty, InquiryTask, InquiryReply, InquiryMailSkipped, InquiryMonthStats, InquirySettings, InquiryFaqTopic,
  CompetitorOverview, CompetitorFact, CompetitorReport, CompetitorSettings,
  Announcement, AnnouncementDetail, AnnouncementPreview, AnnouncementRecipient, AnnouncementRecipientsRefined, AnnouncementSettings, AnnouncementTexts,
  Contract, ContractSettings, SalesDocsSettings, SalesDocument, SalesOrder, SalesSuggestions, TaxRateEntry, ReservableItem, ReservableKind, Reservation, ReservationRule, ReservationSeries, ReservationSeriesChange, ReservationSeriesChanged, GoogleRoomState, RoomUse, FoundRoom, Subsidy, SubsidyContact, SubsidyProfile, SubsidyStatus, Member, MemberPoint, MemberRank, MemberReward, MemberSettings, MemberAudience, MemberMessage,
  WebReviewApis, WebReviewCandidates, WebReviewEvent, WebReviewReport, WebReviewReportBrief, WebReviewSettings, WebReviewStatus, WebReviewFinding, WebReviewFindingStatus, WebPageMetrics,
  EffectFigures, EffectPeriod, EffectReport, EffectReportBrief, SlideDeckFormat, SlideDeckKind, SlideDeckSharing, SlideDeckSummary, SlideThemeSummary,
  DecisionChoice, DecisionDetail, DecisionMaterial, DecisionPerson, DecisionStreamEvent, DecisionSummary, TextSize,
} from '@m2office/shared';
import { debugMode, recordCall } from './debug.js';
import type { HealthViewRow } from './health-panel.js';

/**
 * API の呼び出し口。
 *
 * @remarks
 * 画面は API を経由する以外にデータへ到達する手段を持たない
 * （仕様書 第13.1節 A-2）。ここが唯一の入口である。
 *
 * 認証は Google アカウントに一本化する（第16.1節）。ログイン状態は
 * HttpOnly の Cookie で持ち、画面の JavaScript からは読めない（第20.7節）。
 * 状態を変える要求には、`/v1/me` で受け取った CSRF トークンを添える。
 */
const params = new URLSearchParams(location.search);
/**
 * 開発用のテナント指定。
 *
 * @remarks
 * 本来はサブドメインでテナントを解決する（仕様書 第8.5.1節）。
 * `lvh.me` が使えない環境のために、`?tenant=a` での指定も受け付ける。
 * 本番では用いない。
 */
const devTenant = params.get('tenant');

/** CSRF トークン。ログイン直後と `/v1/me` の応答で更新する。 */
let csrfToken: string | null = null;

/** ログインが切れたときに呼ぶ。画面はログイン画面へ戻す。 */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

/**
 * 数秒ごとに読み直す口。デバッグモードの記録では、うまくいった読み出しを残さない（直近 100 件が埋まって、見たいものが流れるため）。
 */
const POLLED = /^\/(notifications|approvals|jobs|agents|secretary\/lookups|mail\/count)(\?|$)|^\/secretary\/lookups\/claim$/;

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const started = performance.now();
  // デバッグモードでは、呼び出しと応答を画面の記録に残す（仕様書 第20.4.1節「デバッグモード」）。記録の読み出しそのものは残さない
  const traced = debugMode() && !path.startsWith('/debug/');
  const note = (status: number, response?: string) => recordCall({
    method: init?.method ?? 'GET', path, status, ms: Math.round(performance.now() - started),
    request: typeof init?.body === 'string' ? init.body : init?.body ? '（ファイルなど）' : undefined, response,
  });
  let res: Response;
  try {
    res = await fetch(`/v1${path}`, {
      ...init,
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        ...(devTenant ? { 'x-tenant': devTenant } : {}),
        ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    if (traced) note(0, String(err));
    throw err;
  }
  if (traced) {
    const text = await res.clone().text().catch(() => undefined);
    const quiet = res.ok && POLLED.test(path) && (!init?.method || init.method === 'GET' || text === '{"items":[]}');
    if (!quiet) note(res.status, text);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
    if (res.status === 401 && body.login) onUnauthorized?.();
    throw new ApiError(
      body.error ?? `エラー (${res.status})`, res.status, !!body.login,
      body.requestId ?? res.headers.get('x-request-id'),
      Array.isArray(body.problems) ? body.problems : [],
      body && typeof body === 'object' ? body : {},
    );
  }
  return res.json() as Promise<T>;
}

/**
 * ファイルの中身を読む（画像・vCard など）。ログインと、開発で選んだ会社をそのまま使う。
 *
 * @returns 中身。読めなければ `null`
 */
async function fetchBlob(path: string): Promise<Blob | null> {
  const res = await fetch(`/v1${path}`, {
    credentials: 'same-origin', headers: devTenant ? { 'x-tenant': devTenant } : {},
  });
  return res.ok ? res.blob() : null;
}

/** 規程から作った設定の案の 1 項目（仕様書 第30.8.2節）。 */
/** 作った書類と、示すこと（販売の書類と受注。仕様書 第42章）。 */
/** 「効果の推計」の 1 業務（仕様書 第6.7.12節）。 */
/** Webの分析の設定の画面に出すもの（第34.18節・第34.22節）。 */
export interface WebReviewSetupView { candidates: WebReviewCandidates | null; error: string | null; status: WebReviewStatus; apis: WebReviewApis }

/** 画像と動画の作成の、今月使った量・上限・費用の目安（円。動画は 1 秒ぶん）。 */
export interface MediaUsage {
  used: number;
  limit: number;
  imageJpy: number;
  videoUsed: number;
  videoLimit: number;
  videoJpy: number;
}

export interface EffectCatalogItem {
  id: string; name: string;
  /** 仕事の分野（「メール」など） */
  area: string;
  effect: {
    work: string; before: number | null; after: number | null;
    official: { before: number; after: number } | null; customized: boolean; within: string;
  };
}

/** 会社の設定の画面に出す業務。 */
export interface SettingsCatalogItem extends EffectCatalogItem { description: string; usesWriteInternal: boolean }

export interface SalesCreated {
  doc: SalesDocument;
  warnings: string[];
  notes: string[];
}

/** 書類 1 通の詳しい中身（版とつながり）。 */
export interface SalesDocDetail {
  doc: SalesDocument;
  /** まだ確定していない税率の変更の知らせ（運営の税率の表から。第15.1.1.1節） */
  taxNotes: string[];
  versions: SalesDocument[];
  order: SalesOrder | null;
  deliveries: SalesDocument[];
  invoice: SalesDocument | null;
  receipts: SalesDocument[];
  /** 見積書: この見積書に対する受注 */
  orders: SalesOrder[];
  /** 見積書: 前の版からの違い */
  diff: string[];
}

export interface HrProposalField {
  key: string;
  label: string;
  current: string;
  proposed: string;
  value: unknown;
  quote: string;
  problem?: string;
}

/** 年末調整の本人の画面（仕様書 第30.15.1節）。 */
export interface YeaSelfView {
  declaration: YeaDeclarationView;
  /** 年末調整の対象か（対象でなければ理由）。 */
  target: boolean;
  reason: string | null;
  /** 本人が直せるか（担当者が確かめた後は直せない）。 */
  canEdit: boolean;
  /** 確定した年末調整の結果（同意のある人だけ）。 */
  result: YeaResult | null;
  /** 申告の不備の指摘。 */
  problems: string[];
}

/** 控除証明書の読み取りの結果。 */
export type CertificateReading =
  | { status: 'insurance'; items: { kind: keyof YeaDeclaration['insurance']; amount: number; company: string }[] }
  | { status: 'previous-job'; pay: number; social: number; tax: number; company: string }
  | { status: 'unreadable'; reason: string };

/** 本人の明細の一覧の 1 つ。 */
export interface MySlipSummary {
  id: string;
  payMonth: string;
  payDate: string;
  kind: string;
  gross: number;
  deductions: number;
  net: number;
}

/**
 * ローカルの形の「機械」の口（仕様書 第8.6.7節）。会社の管理者は `/admin/machine`、機械の管理者（第8.6.3節）は `/machine-admin/machine` で同じ形。
 *
 * @param base 口の先頭（`/v1` の後ろ）
 */
function machineFns(base: string) {
  return {
    /** 機械の様子。 */
    machine: () => call<MachineView>(base),
    /** 動いている環境（仕様書 第8.6.7.1節）。 */
    runtime: () => call<RuntimeEnvironment>(`${base}/runtime`),
    /** 機械の資源の推移と直近 24 時間の通信量（仕様書 第23.8.7節「機械の資源の図」「ネットワークの様子」）。 */
    runtimeSamples: (days: RuntimeSampleDays) => call<{ samples: RuntimeSamplePoint[]; net: RuntimeNetTotal; queue: RunQueueReport }>(`${base}/runtime/samples?days=${days}`),
    /** 機械のシステムログ（仕様書 第16.10.4節）。 */
    systemLogs: (q: SystemLogQuery) => call<SystemLogPage>(`${base}/logs?${logQuery(q)}`),
    systemLogDigests: (q: SystemLogQuery) => call<{ items: SystemLogDigestView[] }>(`${base}/logs/digests?${logQuery(q)}`),
    systemLogExport: (q: SystemLogQuery, format: 'jsonl' | 'csv') => getAndSave(`${base}/logs/export?${logQuery(q)}&format=${format}`, 'system-logs.zip'),
    systemLogFiles: () => call<{ items: { name: string; size: number; updatedAt: string }[]; configured: boolean }>(`${base}/logs/files`),
    systemLogFile: (name: string) => getAndSave(`${base}/logs/files/${encodeURIComponent(name)}`, name),
    /** 証拠保全（第16.10.5節）。 */
    evidence: () => call<{ items: EvidenceView[] }>(`${base}/evidence`),
    createEvidence: (reason: string, days: number) => call<{ id: string }>(`${base}/evidence`, { method: 'POST', body: JSON.stringify({ reason, days }) }),
    downloadEvidence: (id: string) => getAndSave(`${base}/evidence/${encodeURIComponent(id)}/download`, 'evidence.zip'),
    deleteEvidence: (id: string, reason: string) => call<{ ok: true }>(`${base}/evidence/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ reason }) }),
    /** 今すぐ控えを取る（ワーカーが次の見回りで取る）。 */
    machineBackup: () => call<{ ok: true }>(`${base}/backup`, { method: 'POST', body: '{}' }),
    /** 遠隔の保守を開ける（`hours` 時間）か、閉じる（`null`）。 */
    /** 運営への稼働の知らせを入れる・切る。 */
    /** 夜の自動の更新を止める（延ばす。`days`）か、止めるのをやめる（`null`）。 */
    /** 制度の見回りの様子と、入り切り（仕様書 第59.13節）。 */
    machineLawWatch: () => call<OnsiteLawWatchView>(`${base}/law-watch`),
    setMachineLawWatch: (on: boolean) => call<{ on: boolean }>(`${base}/law-watch`, { method: 'PUT', body: JSON.stringify({ on }) }),
    machineUpdateHold: (days: number | null) => call<{ heldUntil: string | null }>(`${base}/update-hold`, { method: 'PUT', body: JSON.stringify({ days }) }),
  };
}

/** 「機械」の口の形（会社の管理者と機械の管理者で同じ）。 */
export type MachineApi = ReturnType<typeof machineFns>;

/** 機械の管理者のログイン状態（仕様書 第8.6.3節）。 */
export interface MachineAdminSession {
  id: string;
  expiresAt: string;
  csrfToken: string;
}

/** 障害・計画停止 1 つ（仕様書 第16.11.3節 G-9）。 */
export interface ServiceIncidentView {
  id: string;
  title: string;
  impact: 'down' | 'degraded' | 'maintenance';
  body: string;
  updates: { at: string; body: string; ended: boolean }[];
  startedAt: string;
  endedAt: string | null;
}

/** 月ごとの稼働の報告と、いま続いている障害。 */
export interface ServiceReportView {
  /** 新しい月から 12 か月まで（会社を作った月まで）。 */
  reports: { month: string; minutes: number; downMinutes: number; uptime: number | null; maintenanceMinutes: number; incidents: ServiceIncidentView[] }[];
  open: ServiceIncidentView[];
}

/** 途中の録音（仕様書 第9.4.5.1節）。`seconds` は録れている長さ、`nextSeq` は次に送る欠片の番号。 */
/** いま行われている会議の予定（第9.4.5.2節）。参加者は本人を除くアドレス。 */
export interface OngoingMeetingView {
  title: string;
  start: string;
  end: string;
  attendees: string[];
}

export interface LiveRecordingView {
  id: string;
  createdAt: string;
  seconds: number;
  nextSeq: number;
}

/** 宣言で作る拡張機能の表の道。 */
const extBase = (ext: string, table: string) => `/extension-apps/${encodeURIComponent(ext)}/tables/${encodeURIComponent(table)}`;

/** ファイルを送る（multipart。既定は POST）。失敗なら ApiError（`problems` つき）。 */
async function postForm<T>(path: string, form: FormData, method: 'POST' | 'PUT' = 'POST'): Promise<T> {
  const res = await fetch(`/v1${path}`, {
    method, credentials: 'same-origin', body: form,
    headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
  });
  const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
  if (!res.ok) throw new ApiError(body.error ?? `エラー (${res.status})`, res.status, false, null, Array.isArray(body.problems) ? body.problems : []);
  return body as T;
}

/** ファイルの中身そのものを本文にして送る（サイネージの素材。仕様書 第31.6.1節）。失敗なら ApiError。 */
async function sendRaw<T>(method: 'POST' | 'PUT', path: string, body: Blob, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(`/v1${path}`, {
    method, credentials: 'same-origin', body,
    headers: { 'content-type': body.type || 'application/octet-stream', ...headers, ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
  });
  const b = await res.json().catch(() => ({ error: '通信に失敗しました' }));
  if (!res.ok) throw new ApiError(b.error ?? `エラー (${res.status})`, res.status);
  return b as T;
}

/** POST で作ったファイルを受け取る（振込データ）。失敗なら ApiError（`problems` つき）。 */
async function postBlob(path: string, body?: unknown): Promise<{ blob: Blob; headers: Headers }> {
  const res = await fetch(`/v1${path}`, {
    method: 'POST', credentials: 'same-origin', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
  });
  if (!res.ok) {
    const failure = await res.json().catch(() => ({ error: '通信に失敗しました' }));
    const problems = Array.isArray(failure.problems) ? failure.problems.map((p: unknown) => (typeof p === 'string' ? p : `${(p as { where: string }).where}: ${(p as { text: string }).text}`)) : [];
    throw new ApiError(failure.error ?? `エラー (${res.status})`, res.status, false, null, problems);
  }
  return { blob: await res.blob(), headers: res.headers };
}

/** GET で作ったファイルを受け取って保存させる（システムログ・証拠保全のダウンロード）。失敗なら ApiError。 */
async function getAndSave(path: string, fallbackName: string): Promise<void> {
  await getAndSaveWith(path, fallbackName);
}

/** {@link getAndSave} と同じ。応答の見出しも返す。 */
async function getAndSaveWith(path: string, fallbackName: string): Promise<Headers> {
  const res = await fetch(`/v1${path}`, { credentials: 'same-origin', headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}) } });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
    throw new ApiError(body.error ?? `エラー (${res.status})`, res.status);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const utf8 = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1];
  const name = utf8 ? decodeURIComponent(utf8) : /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackName;
  saveBlob(await res.blob(), name);
  return res.headers;
}

/** 読んだ中身を、名前を付けて保存させる。 */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 宣言で作る拡張機能の表の項目（仕様書 第50.4.1節）。 */
export interface ExtField {
  key: string;
  name: string;
  type: 'text' | 'longtext' | 'number' | 'date' | 'datetime' | 'choice' | 'bool' | 'person' | 'file' | 'barcode' | 'ref' | 'formula' | 'location';
  /** 計算の項目の答えの形（第50.19.7節）。 */
  result?: 'number' | 'text' | 'date' | 'bool';
  required?: boolean;
  unique?: boolean;
  default?: unknown;
  search?: boolean;
  choices?: string[];
  multiple?: boolean;
  decimals?: number;
  unit?: string;
  table?: string;
  /** 閉じた箱の計算の結び付け（入力の画面の「計算して入れる」。仕様書 第50.19.8節）。 */
  calc?: { name: string; inputs: Record<string, string>; output: string };
}

/** 閉じた箱の計算（仕様書 第50.19.8節）。計算の本体は囲いの文書だけが持つ。 */
export interface ExtCalc {
  key: string;
  name: string;
  description: string;
  inputs: { key: string; name: string; type: 'number' | 'text' | 'choice'; required?: boolean; min?: number; max?: number; decimals?: number; unit?: string; choices?: string[] }[];
  outputs: { key: string; name: string; type: 'number' | 'text'; decimals?: number; unit?: string }[];
  /** 答えに添える前提。 */
  note: string;
  examples: { input: Record<string, unknown>; expect: Record<string, unknown>; tolerance?: Record<string, number>; source?: string }[];
  /** 計算・宣言・使う基準のデータの指紋。 */
  hash: string;
  /** 見本の無いもの（unverified）・いまの中身で見本を通していない（checking）・通った（passed）・合わなかった（failed）。 */
  state: 'unverified' | 'checking' | 'passed' | 'failed';
  failures?: ExtCalcFailure[];
}

/** 合わなかった見本 1 つ。 */
export interface ExtCalcFailure {
  example: number;
  expect: Record<string, unknown>;
  got?: Record<string, unknown> | null;
  error?: string;
}

/** 宣言で作る拡張機能の表と、その画面（仕様書 第50.5節）。 */
export interface ExtTable {
  key: string;
  name: string;
  scope: 'shared' | 'mine' | 'people';
  fields: ExtField[];
  /** `title` は記録の見出しに使う項目の鍵。 */
  screen: { table: string; title: string | null; fields: string[]; list: { columns: string[]; filters: string[]; sums: string[]; sort?: { field: string; dir?: 'asc' | 'desc' } }; views: ExtViews };
  /** スマホのページ（第50.5.1節）。バーコードの項目が無い表は `null`。 */
  mobile: ExtMobile | null;
  /** 帳票（仕様書 第50.19.9節）。出さない表は `null`。ラベルはバーコードの項目のある表だけ。 */
  print: { title: string; fields: string[]; labels: { barcode: string; fields: string[] } | null } | null;
}

/** 場所の項目の値（仕様書 第50.19.9節）。位置の細かさ: block 番地・town 町丁目・city 市区町村・manual 手で置いた・here いまの場所。 */
export interface ExtLocation {
  address: string | null;
  lat: number | null;
  lng: number | null;
  precision: 'block' | 'town' | 'city' | 'manual' | 'here' | null;
}

/** 地図に並べる記録（見出しと位置だけ）。 */
export interface ExtPlaces {
  places: { id: string; title: string; lat: number; lng: number; precision: ExtLocation['precision'] }[];
  total: number;
  /** 位置の無い記録の数。 */
  missing: number;
  /** 500 件を超えて並べなかった。 */
  over: boolean;
  problems: string[];
}

/** 表の予定表・かんばん・グラフ（仕様書 第50.19.7節）。出さないものは `null`。 */
export interface ExtViews {
  calendar: { date: string; end?: string } | null;
  board: { field: string } | null;
  chart: { group: string; by: 'day' | 'month'; sum?: string; kind: 'bar' | 'line' } | null;
  /** 地図（仕様書 第50.19.9節）。 */
  map: { field: string } | null;
}

/** 項目の値ごとの件数と合計（仕様書 第50.19.7節）。 */
export interface ExtGroups {
  groups: { value: string | boolean | null; count: number; sum?: number }[];
  total: number;
  rest: { count: number; sum?: number } | null;
  labels: Record<string, string>;
  problems: string[];
}

/** 宣言で作る拡張機能のスマホのページ（仕様書 第50.5.1節）。 */
export interface ExtMobile {
  barcode: string[];
  /** 読んだ記録に出す項目。 */
  fields: string[];
  actions: { name: string; kind: 'update' | 'create' | 'update-related'; table: string }[];
  /** ボタンを宣言していないときに出す「〇〇を足す」の相手。 */
  related: { table: string; field: string }[];
}

/** 読んだ値で見つかった記録と、使えるボタン。 */
export interface ExtScanHit {
  record: ExtRecordView;
  actions: { index: number; name: string; needs: string[] }[];
  related: { table: string; records: ExtRecordView[] }[];
}

/** 表を持つ拡張機能（左の「業務」の並びに出す）。 */
export interface ExtApp {
  id: string;
  name: string;
  description: string;
  /** 左のメニューの絵の名前（クルーが選んだもの）。 */
  iconName?: string | null;
  origin: string;
  /** 使っていないので左のメニューから外している（使えば戻る。仕様書 第50.19.6節）。 */
  tidied?: boolean;
  /** 題名の「？」で説明を出す業務（仕様書 第6.10.5.2節）。 */
  agentId?: string | null;
  publisher?: string;
  /** 版（見本を通した結果を残すときに添える）。 */
  version: string;
  tables: ExtTable[];
  /** 閉じた箱の計算（仕様書 第50.19.8節）。 */
  calcs: ExtCalc[];
  /** 箱に入れた HTML の画面（仕様書 第54.6.1節）。HTML は囲いの文書だけが持つ。 */
  views?: ExtHtmlView[];
}

/** 箱に入れた HTML の画面（仕様書 第54.6.1節）。 */
/** 拡張機能の会社ごとの設定の項目 1 つ（仕様書 第54.7.1節）。 */
export interface ExtSettingItem {
  key: string;
  name: string;
  type: 'person' | 'group' | 'email' | 'folder' | 'choice' | 'text' | 'number';
  required: boolean;
  options?: string[];
  hint?: string;
  /** 整えた値（人・グループは ID、フォルダはフォルダの ID）。空なら `null`。 */
  value: string | number | null;
  /** 人が読める値。 */
  text: string | null;
}

/** 拡張機能の会社ごとの設定と、人・グループの候補。 */
export interface ExtCompanySettings {
  items: ExtSettingItem[];
  /** 必須なのに空の項目の名前。入るまで拡張機能は動かない。 */
  missing: string[];
  choices: { people: { id: string; name: string; email: string }[]; groups: { id: string; name: string }[] };
}

export interface ExtHtmlView {
  key: string;
  name: string;
  /** 宣言と HTML の指紋（古い囲いを使わないように）。 */
  hash: string;
  tables: string[];
  actions: { key: string; name: string; table: string; op: 'create' | 'update' | 'delete' }[];
}

/** 表の記録 1 件。人・参照・ファイルの名前は `labels`（ID → 名前）。 */
export interface ExtRecordView {
  id: string;
  title: string;
  values: Record<string, unknown>;
  labels: Record<string, string>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/** 作った拡張機能（その人が直せるもの）。 */
export interface OwnExtension {
  id: string;
  name: string;
  version: string;
  scope: 'me' | 'all' | 'some';
  tables: string[];
  path: string;
  /** 使っていないので左のメニューから外している（仕様書 第50.19.6節）。 */
  tidied?: boolean;
  versions: { version: string; note: string; savedAt: string }[];
}

/** API が返した業務上のエラー。画面では平易な文言として表示する。 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly needsLogin = false,
    /** 要求の ID。問い合わせのときにログと突き合わせる（開発規約 第7.4節）。 */
    readonly requestId: string | null = null,
    /** 検証で見つかった問題の一覧（拡張機能の取り込みなど）。 */
    readonly problems: string[] = [],
    /** 応答の中身（予約が重なったときの空いている時間など。仕様書 第37.13節）。 */
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** 取り込んだ拡張機能。 */
export interface ImportedExtension { ok: true; item: ExtensionView | null; notices?: string[] }

/** 取り込み直すと消えるもの（仕様書 第12.10.2.1節）。 */
export interface ImportLoss { files: string[]; edits: { note: string; at: string }[]; removed: string[] }

/** 消えるものがあるので取り込まなかったという答えなら、その中身を返す。 */
export function importLossOf(e: unknown): ImportLoss | null {
  const loss = e instanceof ApiError && e.status === 409 ? e.body['loss'] as Partial<ImportLoss> | undefined : undefined;
  return loss ? { files: loss.files ?? [], edits: loss.edits ?? [], removed: loss.removed ?? [] } : null;
}

/** 会計への書き出しを受け取る。ファイルの名前と、渡す前に確かめてほしいことも返す。 */
async function fetchExport(path: string, input: object, fallback: string): Promise<{ name: string; notes: string[]; blob: Blob }> {
  const res = await fetch(path, {
    method: 'POST', credentials: 'same-origin', body: JSON.stringify(input),
    headers: { 'content-type': 'application/json', ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
  });
  if (!res.ok) throw new ApiError((await res.json().catch(() => ({}))).error ?? '書き出せませんでした', res.status, false, res.headers.get('x-request-id'));
  const named = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get('content-disposition') ?? '')?.[1];
  const name = named ? decodeURIComponent(named) : fallback;
  return { name, blob: await res.blob(), notes: decodeURIComponent(res.headers.get('x-export-notes') ?? '').split('\n').filter(Boolean) };
}
/** 書き出したファイルを、そのまま保存する。 */
async function saveExport(path: string, input: object, fallback: string): Promise<{ name: string; notes: string[] }> {
  const { blob, name, notes } = await fetchExport(path, input, fallback);
  saveBlob(blob, name);
  return { name, notes };
}

/** 帳簿の画面の初めに読むもの（第58章）。 */
export interface AccountingOverview {
  roles: { officer: boolean; viewer: boolean; admin: boolean; hr: boolean };
  /** 会社の事業の形態（会計か、個人事業会計か。第61.3節） */
  form?: 'corporation' | 'sole';
  settings: AccountingSettings;
  /** 確定申告のタブを出すか（個人事業。第61.13節） */
  income: boolean;
  /** 貸している物件の数と、不動産の分か決まっていない仕訳の数（個人事業の、経理の担当だけ。第61.22.5節） */
  rentals: { count: number; loose: number } | null;
  /** 見本の帳簿の印（第58.29節）。本物の帳簿では `null` */
  sample: BkSampleMark | null;
  fiscalStartMonth: number;
  ready: boolean;
  /** 使っている部門（第58.31.6節）。無ければ、部門の欄を出さない */
  units: { id: string; name: string }[];
  hasOpening: boolean;
  /** 次に締める月 */
  open: string | null;
  periods: BkPeriod[];
  accounts: BkAccount[];
  banks: (BkBankAccount & { from: string | null; to: string | null; balance: number | null })[];
  toReview: number;
  loose: number;
  syncedAt: string | null;
  syncError: string;
  officers: { id: string; name: string }[];
  users: { id: string; name: string }[];
  aiReady: boolean;
}

/** 「不動産」の画面の中身（第61.22.5節）。額はサーバーが計算したもの。 */
export interface AccountingRentalsView {
  year: number;
  rentals: BkRental[];
  /** 物件に付けられる、固定資産の台帳の資産 */
  assets: { id: string; name: string }[];
  rules: (BkRentalRule & { text: string })[];
  results: BkRentalResult[];
  gaps: BkRentCheck[];
  loose: { id: string; date: string; party: string; memo: string; account: string; amount: number }[];
  property: Omit<BkPropertyStatement, 'pages'> | null;
  answers: Pick<BkSoleAnswers, 'rentalScale' | 'rentalOnly'>;
}

/** 仕訳 1 つと、直すときに使うもの（第58.6節）。 */
export interface AccountingEntryDetail {
  entry: BkEntry;
  rows: BkBankRow[];
  voucher: BkVoucher | null;
  events: { label: string; by: string; at: string }[];
  /** 部門（使っていないか、売上と費用の行が無ければ `null`） */
  units: { units: { id: string; name: string }[]; mark: { shares: BkUnitShare[]; rows: string[] | null } | null; text: string; by: string; rule: boolean } | null;
  /** 不動産の分か、事業の分か（貸している物件が無いか、売上と費用の行が無ければ `null`） */
  rental: { options: { id: string; name: string; leases: { id: string; name: string }[] }[]; target: string | null; leaseId: string; pct: number; by: string; text: string; why: string } | null;
  /** つなげる相手（請求書・書類・立替え・給与） */
  open: { ref: string; accountId: string; amount: number; party: string; date: string }[];
  /** 同じ支払いかもしれない明細の仕訳 */
  near: BkEntry[];
  editable: boolean;
}

/**
 * エラーを画面に出す文にする。要求の ID があれば問い合わせ番号として添える。
 *
 * @remarks 利用者が管理者へ問い合わせるときに、この番号で何が起きたかを調べられる（仕様書 第6.10.4節）。
 */
export function describeError(err: unknown, fallback = 'うまくいきませんでした'): string {
  if (err instanceof ApiError) {
    return err.requestId ? `${err.message}（問い合わせ番号: ${err.requestId.slice(0, 8)}）` : err.message;
  }
  return err instanceof Error ? err.message : fallback;
}

/** ヘルプの記事の一覧の 1 件。 */
/** 読めるマニュアル（仕様書 第6.10.7.3節）。`under` は 2 冊目を置く業務の区分、`pdf` は「PDF で読む」があるか。 */
export interface HelpManualMeta { id: string; title: string; under?: string; pdf?: boolean }

export interface HelpArticleMeta {
  id: string; title: string; audience: string; category: string; related: string[]; source: 'official' | 'agent' | 'manual';
  /** 業務の区分（その業務のマニュアルの名前）。ヘルプの木で同じ業務の下にまとめる（仕様書 第6.10.7.3節）。 */
  business?: string;
  /** どのマニュアルの章か（マニュアルの名前）。業務の 2 冊目では `business` と違う。 */
  manual?: string;
  /** 木の中の小分け（管理者向けの「はじめに」「設定」「記録」）。 */
  group?: string;
  /** マニュアルの中の順（0 がはじめに）。 */
  order?: number;
  /** 記事の下に出す API の定義の名前（開発者向けの記事。仕様書 第6.10.7.4節）。 */
  api?: string;
}

/** ヘルプを出す所（仕様書 第6.10.7節）。 */
export type HelpScope = 'workspace' | 'admin';

/** 業務の説明（仕様書 第6.10.5節）。 */
export interface AgentHelpView {
  agentId: string; name: string; summary: string;
  inputs: { key: string; title: string; required: boolean }[];
  flow: string[];
  approvals: { step: string; who: string }[];
  can: string[];
  /** つないだ外部のサービスの名前。 */
  services: string[];
  examples: { title: string; input: Record<string, unknown> }[];
  notes: string[];
  faq: { q: string; a: string }[];
  /** 書き手が書いた利用者向けの説明（スキルの HELP.md。仕様書 第12.12.4節）。 */
  body?: string;
  /** AI がクルーの中身から書いた使い方（仕様書 第6.10.5.2節）。 */
  aiBody?: string;
  /** 会社の補足（管理者が書いた社内向けの説明。第6.10.7節） */
  companyNote?: string | null;
  /** くわしい使い方の記事の ID。あれば「ヘルプセンターで開く」で、業務の記事の代わりに開く */
  guide?: string | null;
}

/** 管理者の初期設定チェックリストの 1 項目。 */
export interface ChecklistItem {
  id: string; label: string; done: boolean; go: string | null; help: string; note?: string | null; important?: boolean;
}

export interface Me {
  /** 管理者のセットアップウィザードを出すか（第6.10.3節、ADR-0130）。会社として終えるまで真。 */
  setupWizard?: boolean;
  /** 会社。`name` は正式な会社名、`shortName` は略称、`logo` は会社のロゴの URL（仕様書 第6.6.1節）。 */
  tenant: Tenant & { shortName?: string; logo?: string | null; suspendAt?: string | null };
  user: User;
  auth: { method: 'session' | 'dev-header' | 'proxy' };
  /** 運営のサポートの代理アクセスで見ているとき（見るだけ。仕様書 第23.6.1節）。範囲・期限・運営者。 */
  proxy?: { scope: 'admin' | 'runs'; expiresAt: string; operator: string };
  csrfToken: string | null;
  /** 予定やメールの出どころ。`mock` の間は画面にダミーであることを示す。 */
  workspaceSource: 'mock' | 'google';
  /** 本人のアバターの URL（入れた画像か Google のプロフィール写真。仕様書 第6.5.1.1節・第6.5.1.2節）。まだ無ければ `null`。 */
  photo: string | null;
  /** いま出しているアバターの出どころ（入れた画像・Google の写真・人事の台帳の顔写真。第6.5.1.2節）。 */
  photoSource?: 'upload' | 'google' | 'hr' | null;
  /** サーバーの版（仕様書 第6.1.1.1節）。読めなければ `null`。 */
  serverVersion: string | null;
  /** 配備の形（ローカルの形なら管理者ページに「機械」を出す。仕様書 第8.6.7節）。 */
  deployment?: 'cloud' | 'onsite';
  /** 名刺管理を使えるか（会社の入り切りと利用範囲。仕様書 第27.2節）。 */
  cards?: boolean;
  /** 在庫管理を使えるか（会社の入り切りと利用範囲。仕様書 第29.2節）。 */
  inventory?: boolean;
  /** 人事・給与の担当者の画面を使えるか（会社の入り切りと人事区画。仕様書 第30.2節）。 */
  hr?: boolean;
  /** サイネージを使えるか（会社の入り切りと利用範囲。仕様書 第31.2節）。 */
  signage?: boolean;
  /** Web のコラムを使えるか（会社の入り切りと利用範囲。仕様書 第32.18.1節）。 */
  webColumns?: boolean;
  /** 問い合わせの記録を使えるか（会社の入り切りと利用範囲。仕様書 第33.17節）。 */
  inquiries?: boolean;
  /** 競合の分析を使えるか（会社の入り切りと利用範囲。仕様書 第36.18節）。 */
  competitors?: boolean;
  /** お知らせの作成を使えるか（会社の入り切りと利用範囲。仕様書 第35.17節）。 */
  announcements?: boolean;
  /** Webの分析を使えるか（会社の入り切りと利用範囲。仕様書 第34.18節）。 */
  webReview?: boolean;
  /** 契約の管理を使えるか（会社の入り切りと利用範囲。仕様書 第38章）。 */
  contracts?: boolean;
  /** 販売の書類と受注を使えるか（仕様書 第42章）。 */
  salesDocs?: boolean;
  /** 予約を使えるか（会社の入り切りと利用範囲。仕様書 第37章）。 */
  reservations?: boolean;
  /** 補助金・助成金の案内を使えるか（会社の入り切りと利用範囲。仕様書 第39章）。 */
  subsidies?: boolean;
  /** 意思決定支援を使えるか（会社の入り切りと利用範囲。仕様書 第43章）。 */
  decisions?: boolean;
  /** 会員とポイントを使えるか（会社の入り切りと利用範囲。仕様書 第40章）。 */
  members?: boolean;
  /** 販促物の作成を使えるか（会社の入り切りと利用範囲。仕様書 第41章）。 */
  printDesigns?: boolean;
  /** 画像と動画の作成を使えるか（会社の入り切りと利用範囲。仕様書 第64章）。 */
  mediaStudio?: boolean;
  library?: boolean;
  /** サイトの更新を使えるか（第45章）。 */
  siteUpdates?: boolean;
  /** AI の受付を使えるか（会社の入り切りと利用範囲。第56章）。 */
  reception?: boolean;
  /** 経費の精算を使えるか（会社の入り切りと利用範囲。第57章）。 */
  expenses?: boolean;
  /** 経費の担当か（制度の変更の知らせを受け取る人。第59.12.7節）。 */
  expenseOfficer?: boolean;
  /** お客様との関係を使えるか（会社の入り切りと利用範囲。第60章）。 */
  crm?: boolean;
  /** プロジェクト管理を使えるか（会社の入り切りと利用範囲。第62章）。 */
  projects?: boolean;
  /** 会計でできること（経理の担当・見るだけ・担当を決める管理者・給与をつなぐ人事の担当。第58.13節）。どれも無ければ `null`。 */
  accounting?: { officer: boolean; viewer: boolean; admin: boolean; hr: boolean; form?: 'corporation' | 'sole' } | null;
  /** 秘書に Google ドライブのファイルを渡せるか（第10.10.8節）。 */
  driveFiles?: boolean;
  /** 本人の「給与・勤怠」を使えるか（台帳に結び付いているか。仕様書 第30.25節）。 */
  hrSelf?: boolean;
  /** デバッグモードか（`M2O_DEBUG=true`。仕様書 第20.4.1節「デバッグモード」）。 */
  debug?: boolean;
  /** 文字の大きさ（個人設定の「表示」。仕様書 第6.1節）。代理アクセスでは無い。 */
  display?: { textSize: TextSize };
  /** 体験版の様子（体験用の会社だけ。仕様書 第23.3.2節）。 */
  demo?: DemoTrialView | null;
}

/** 1 日の打刻を直すときの入力（日本時間の HH:MM）。 */
export interface DayFixInput {
  in: string;
  out: string | null;
  breaks: { start: string; end: string }[];
}

/** 期間の従業員ごとの勤怠の行（担当者の画面）。 */
export interface AttSummaryRow {
  employeeId: string;
  name: string;
  totals: AttTotals;
  issues: number;
  alerts: string[];
}

/** 本人の「給与・勤怠」。 */
export interface MyHrView {
  employee: { id: string; name: string; hiredOn: string | null };
  state: { state: 'off' | 'working' | 'break'; since: string | null };
  period: AttPeriod;
  days: AttDay[];
  totals: AttTotals;
  today: string;
  leave: Omit<LeaveBalance, 'grants'> & { grants: LeaveBalance['grants']; takes: LeaveTake[] };
  halfDay: boolean;
  closed: boolean;
  /** 共有の端末で、名前と番号で打刻できる会社か（仕様書 第30.6.3節）。 */
  pinAllowed?: boolean;
  /** 受付の端末で社員証を見せて打刻できる会社なら、自分の社員証があるかと番号が要るか（仕様書 第30.6.4節）。 */
  badge?: { issued: boolean; pin: boolean; callName?: string; defaultCallName?: string } | null;
}

/** 1 年単位の変形労働時間制・フレックスタイム制・共有の端末の会社の決まりと、登録した端末（仕様書 第30.6.3節）。 */
export interface WorkSystemsView {
  annual: HrAnnualSettings;
  flex: HrFlexSettings;
  terminal: HrTerminalSettings;
  terminals: { id: string; name: string; lastSeenAt: string | null; registeredAt: string }[];
}

/** 従業員の取り込みの結果（仕様書 第30.5節）。 */
/** サイトのチャットの管理の画面に出すもの（仕様書 第51.10節）。 */
export interface SiteChatAdminView {
  state: SiteChatState;
  /** 始めるのに足りないもの（無ければ空）。 */
  missing: string[];
  /** 今週と先週の数（試しを除く。週は月曜から）。 */
  week: { thisWeek: SiteChatPeriodStats; lastWeek: SiteChatPeriodStats };
  /** 会社情報の基本の情報（チャットに使うものを選ぶ）。 */
  facts: { name: string; address: string; phone: string; website: string; businessDays: number[]; holidaysClosed: boolean };
  qa: SiteChatQa[];
  versions: { version: number; savedAt: string; savedBy: string }[];
  /** 色を決めていないときのボタンの色（会社の見た目から作る）。 */
  companyPrimary: string;
  /** 会社のロゴ（見本のボタンに出す）。PNG・JPEG のロゴが無ければ `null`。 */
  companyLogo: string | null;
}

/** サイトのチャットの期間の数（第51.13.1節「週の数」）。 */
export interface SiteChatPeriodStats { conversations: number; questions: number; answered: number; resolved: number; unresolved: number }

/** サイトのチャットの履歴の 1 行（会話 1 つ）。`inquiryId` は、この会話から作った問い合わせ。 */
export interface SiteChatHistoryItem {
  id: string; pagePath: string; trial: boolean; startedAt: string; lastAt: string; inquiryId: string | null;
  turns: number; firstQuestion: string; unanswered: number; resolved: number; unresolved: number;
}

/** サイトのチャットの履歴（第51.7.2節）。 */
export interface SiteChatHistoryView {
  started: boolean;
  status: SiteChatState['status'];
  items: SiteChatHistoryItem[];
  next: string | null;
}

/** サイトのチャットの会話 1 つ（伏せた形）。 */
export interface SiteChatConversationView {
  conversation: { id: string; pagePath: string; termsVersion: number; trial: boolean; startedAt: string; lastAt: string; inquiryId: string | null };
  turns: { id: string; seq: number; question: string; answer: string; links: SiteChatShownLinkView[]; answered: boolean; resolved: boolean | null; masked: boolean; qaQuestions: string[]; createdAt: string }[];
}

/** サイトのチャットの答え（見本・試し）に添える案内。 */
export interface SiteChatShownLinkView { label: string; url: string }

/** 始める前の見本の答え。 */
export interface SiteChatSampleView { question: string; text: string; links: SiteChatShownLinkView[]; answered: boolean }
/** 会社のサイトから下書きした案内の文（仕様書 第51.13.1節）。`saved` が false なら、前の文のまま。 */
export interface SiteChatGuideDraftView { draft: string; sources: string[]; current: string; saved: boolean; read: number; failed: number }

/** 試しの質問の結果。 */
export type SiteChatTrialResult =
  | { kind: 'answer'; turnId: string; text: string; links: SiteChatShownLinkView[]; answered: boolean; remaining: number; conversationId?: string }
  | { kind: 'busy' | 'closed' | 'ended'; text: string; links: SiteChatShownLinkView[]; conversationId?: string };

/** よくある QA の取り込みの結果。 */
export interface SiteChatQaImportView { added: number; updated: number; skipped: { row: number; reason: string }[]; headers: { question: string; answer: string } }

export interface HrImportResult {
  created: number;
  updated: number;
  skipped: { row: number; reason: string }[];
  mapping: { header: string; field: string | null }[];
}

/** デバッグモードのサーバーの記録の 1 件（仕様書 第20.4.1節「デバッグモード」）。 */
export interface DebugEvent {
  id: string;
  at: string;
  kind: 'voice' | 'secretary' | 'error';
  title: string;
  detail?: unknown;
}

/** 在庫の一覧（仕様書 第29.6節）。 */
export interface InventoryList {
  items: InventoryItemView[];
  locations: InventoryLocation[];
  settings: Pick<InventorySettings, 'features' | 'lowDefault'>;
  /** 見ている人が管理者か（品目の止め・場所の削除）。 */
  admin: boolean;
  /** 入荷日数より早く無くなりそうな品目（一覧の絞り込み。第29.6.1節）。 */
  runningOut: string[];
  /** 会社の端数の扱い（販売品の在庫額。第29.6.1節）。 */
  taxRounding: 'floor' | 'round' | 'ceil';
  /** 今日の出庫（使用）の記録の数（在庫のサマリー）。 */
  todayOut: number;
  /** 税率が変わる日の前後に、税込の販売価格を見直す品目（仕様書 第15.1.1.2節）。無ければ `null`。 */
  taxReview: InventoryTaxReview | null;
  /** JAN から商品名を引くのに Yahoo!ショッピングを使うか（使うなら画面の下にクレジットを出す。第29.11.3節）。 */
  yahooCredit?: boolean;
}

/** 品目 1 件の詳しい姿。 */
export interface InventoryDetail {
  item: InventoryItemView;
  stock: InventoryStockRow[];
  moves: InventoryMove[];
  /** 直近 12 週の週ごとの使用（第29.14.1節）。 */
  weekly: InventoryWeeklyUsage[];
  /** 関わる会社の行事の、見立てと実際（新しい順。第29.25.4節）。 */
  events?: InventoryItemEvent[];
  /** 減り具合と次の 4 週の見込み。 */
  usage: InventoryUsageRow | null;
}

/** 入出庫を記録するときに送る値。 */
export interface InventoryMoveRequest {
  kind: InventoryMoveKind;
  itemId: string;
  qty: number;
  unit?: 'unit' | 'pack';
  locationId?: string;
  /** 棚を開いていないときの、最後に開いた棚の倉庫（第29.25.3節）。 */
  warehouse?: string;
  toLocationId?: string;
  lot?: string;
  /** バーコードから読んだロットか（出庫。第29.25.2節）。 */
  lotScanned?: boolean;
  expiresOn?: string;
  reason?: string;
  /** 出庫の用途（第29.9.1節）。省けば品目の既定。 */
  purpose?: InventoryOutPurpose;
}

/** 拠点の間の移動の案（第29.25.3節）。渡す倉庫と受け取る倉庫の組ごと。 */
export interface InventoryTransferGroup {
  from: string;
  to: string;
  lines: { itemId: string; name: string; unit: string; packUnit: string; packSize: number | null; qty: number; reason: string }[];
}

/** 移動の案の全部。`at` は案を出した時刻（記録するときに返すと、二重に記録しない）。 */
export interface InventoryTransferPlan {
  groups: InventoryTransferGroup[];
  skips: { from: string; to: string }[];
  at: string;
}

/** バーコードを読んで品目を登録した結果（第29.11.2節）。 */
export type InventoryRegisterResult =
  | { kind: 'known'; item: InventoryItemView }
  | { kind: 'location'; location: InventoryLocation }
  | { kind: 'notFound'; code: string }
  | { kind: 'similar'; code: string; name: string; category: string; maker: string; similar: InventoryItemView[] }
  | { kind: 'proposal'; code: string; name: string; category: string; maker: string }
  | { kind: 'created'; item: InventoryItemView; maker: string; warning?: string };

/** 登録で「決定」したときに渡す値（第29.11.2節）。 */
export interface InventoryRegisterCreate {
  name: string;
  category?: string;
  /** メーカー（JAN で見つかったもの。第29.6.4節）。 */
  maker?: string;
  kind: InventoryItemKind;
  unit: string;
  price?: number;
  /** いまの数（入庫として記録する）。 */
  qty?: number;
  locationId?: string;
  /** 同じ名前の品目があっても別の品目として作る。 */
  force?: boolean;
}

/** 入出庫の記録の結果。 */
/** 先に使うはずで残っているロット（第29.25.2節）。 */
export interface InventoryNearerLot { locationId: string; lotId: string; lot: string; expiresOn: string | null; opened: boolean; qty: number }

export interface InventoryMoveResult {
  ok: true;
  moves: InventoryMove[];
  item: InventoryItemView;
  warnings: string[];
  nearer?: InventoryNearerLot;
}

/** 見張りの結果の 1 行（仕様書 第29.14節）。 */
export interface InventoryForecastRow {
  itemId: string;
  name: string;
  unit: string;
  packUnit: string;
  packSize: number | null;
  available: number;
  dailyUse: number;
  daysLeft: number | null;
  leadDays: number;
  low: boolean;
  runningOut: boolean;
  expiring: { lot: string | null; expiresOn: string; qty: number; days: number; /** 後から期限の来るロットが先に使われている（第29.25.2節） */ newerFirst?: boolean }[];
  proposal: {
    qty: number; packs: number | null; supplierId: string | null; supplierName: string | null;
    method: InventorySupplier['method'] | null; contact: string | null; reason: string;
  } | null;
  /** 入荷待ちの数といちばん早い届く予定の日（第29.14.4節）。 */
  onOrder?: number;
  onOrderDue?: string | null;
  /** もうすぐ始まる行事の終わりまでに足りなくなるなら、その行事（第29.25.4節）。 */
  eventShort?: string;
}

/** 在庫の Web への公開のまとまり 1 つ（管理者向け。仕様書 第29.12.1節・第29.12.2節）。 */
/** 外部のアプリに渡る商品の一覧の 1 品目（見本。仕様書 第29.20.1節）。 */
export interface InventorySalesItemView {
  id: string; name: string; publicName: string | null; code: string | null; barcodes: string[]; category: string | null; unit: string;
  status: 'in_stock' | 'low' | 'out';
  available?: number;
  price?: { amount: number; taxIncluded: boolean } | null;
  employeePrice?: number | null;
}

export interface InventoryPublicationView {
  publication: InventoryPublication;
  /** 承認した品目のうち、いま止めている品目の数（出ていない）。 */
  stoppedInScope: number;
  /** 貼るための URL（埋め込みのページと公開のデータ）。承認する前は `null`。 */
  urls: { page: string; data: string } | null;
}

/** 納品書から入庫した結果（仕様書 第29.9節）。 */
export interface InventorySlipResult {
  read: { ok: true; supplier: string; date: string } | { ok: false; reason: string };
  /** 入庫にした行。仕入価格を直した行は `purchasePrice`（利用範囲の管理者にだけ返る。第29.6.2節）。 */
  recorded: { line: InventorySlipLine; itemId: string; itemName: string; text: string; purchasePrice?: number; purchaseTaxIncluded?: boolean }[];
  unmatched: { line: InventorySlipLine; reason: string; candidates: { id: string; name: string }[] }[];
  fileId?: string;
}

/** 納品書の 1 行。 */
export interface InventorySlipLine {
  name: string; sku: string; code: string; qty: number | null; unit: string; lot: string; expiresOn: string;
}

/** 発注を始めた結果。メールの仕入先なら業務の実行、それ以外は連絡先と伝える内容。 */
export type InventoryOrderResult =
  | { method: 'mail'; runId: string; supplier: string; orderId: string; number: string; fileId: string | null; note?: string }
  | { method: 'web' | 'phone'; contact: string; supplier: string; text: string; orderId: string; number: string; fileId: string | null; note?: string; revised?: boolean };

/** 品目の取り込みの結果。 */
export interface InventoryImportResult {
  created: number;
  updated: number;
  stocked: number;
  skipped: { row: number; reason: string }[];
  mapping: { header: string; field: string | null }[];
}

/** 名刺の一覧の 1 行（仕様書 第27.8節）。 */
export interface CardSummary {
  id: string; scope: ContactScope; ownerUserId: string; name: string; nameKana: string; company: string;
  department: string; title: string; emails: string[]; status: 'active' | 'trash'; trashedAt: string | null;
  cardId: string | null; frontFileId: string | null; frontRotation: number; frontKind: string | null;
  /** 名刺の四隅（画面が切り出しに使う。仕様書 第27.5節）。 */
  frontCorners: CardCorners | null;
  lastReceivedOn: string | null; cardCount: number;
}

/** まとめてのメールの宛先 1 人。 */
export interface BulkMailRecipient { contactId: string | null; name: string; company: string; email: string }

/** まとめてのメールの見本と、送る前の確かめ（仕様書 第27.9.1節）。 */
export interface BulkMailPreview {
  id: string;
  status: 'draft' | 'awaiting' | 'sending' | 'done' | 'cancelled';
  subject: string; body: string;
  advertising: boolean | null;
  recipients: BulkMailRecipient[];
  excluded: (BulkMailRecipient & { reason: string })[];
  sample: { to: string; subject: string; body: string } | null;
  problems: string[];
  progress: { total: number; sent: number; failed: number; skipped: number; pending: number };
}

/** 名刺の一覧。 */
export interface CardList {
  items: CardSummary[];
  /** 読み取り中のまとまりの進み具合（何枚中何枚）。無ければ `null`。 */
  progress: { total: number; finished: number } | null;
  /** 本人が取り込んで、読み取り中か読み取れなかった名刺。 */
  unresolved: { id: string; status: 'pending' | 'reading' | 'failed'; failureReason: string | null; frontFileId: string | null; createdAt: string }[];
  /** 読み取り中か読み取れなかった名刺のすべての数（50 件ずつのページを数える。仕様書 第6.8節 原則 u14）。 */
  unresolvedTotal: number;
  defaultScope: ContactScope;
  hasMore: boolean;
  /** 同じ絞り込みでのすべての数と、1 ページの件数（仕様書 第6.8節 原則 u14）。 */
  total: number;
  pageSize: number;
}

/** 名刺の受け付けの結果。 */
export interface CardAccept { batchId: string; queued: number; rejected: { name: string; reason: string }[] }

/** 表からの名刺の取り込みの結果（仕様書 第27.4節）。 */
export interface CardTableImport {
  created: number; merged: number;
  skipped: { row: number; reason: string }[];
  mapping: { header: string; field: string | null }[];
}

/** 名刺の詳細（仕様書 第27.8節）。 */
export interface CardDetail {
  contact: Contact;
  ownerName: string | null;
  updatedByName: string | null;
  cards: {
    id: string; receivedOn: string; receivedBy: string | null; mine: boolean; hasFront: boolean; hasBack: boolean;
    frontRotation: number; backRotation: number; note: string | null;
    frontCorners: CardCorners | null; backCorners: CardCorners | null;
    /** 裏から読んだ文（第27.5.1節）。 */
    backText?: string;
  }[];
  history: { receivedOn: string; company: string; department: string; title: string }[];
  /** メールの署名から新しくした記録（仕様書 第27.6.1節）。 */
  changes: Pick<ContactChange, 'id' | 'occurredAt' | 'fields'>[];
  /** 自分がこの人に送ったまとめてのメール（仕様書 第27.9.1節）。 */
  bulkMails: { bulkMailId: string; subject: string; sentAt: string }[];
  canManage: boolean;
  /** 本人の Google の連絡先に入れたか（仕様書 第27.15節）。`gone` は Google の側で消されていたもの。 */
  google: { pushedAt: string; gone: boolean } | null;
}

/** 本人の Google の連絡先へのつなぎの状態（仕様書 第27.15節）。 */
export interface CardsGoogle {
  connected: boolean;
  granted: boolean;
  auto: boolean;
}

/** Google の連絡先に入れた結果。 */
export interface CardsGooglePush {
  added: number;
  updated: number;
  failed: { contactId: string; reason: string }[];
}

/** 会った日の本人の予定。 */
export type CardMeetings =
  | { available: true; days: { date: string; events: { title: string; start: string; end: string; allDay: boolean }[] }[] }
  | { available: false; reason: string };

export interface LoginProviders {
  tenant: { name: string; subdomain: string };
  google: { enabled: boolean; reason?: string };
  dev: { enabled: boolean; users: { email: string; displayName: string; roles: string[] }[] };
  /** ローカルの形で機械の管理者を作った機械か（ログイン画面に「機械の管理」を出す。仕様書 第8.6.3節）。 */
  machineAdmin?: boolean;
  /** 体験版の入口か（ゲスト ID とパスワードの欄を出す。仕様書 第23.3.2節）。 */
  demo?: boolean;
  /** 体験版の利用規約（自分で申し込むときに同意を求める。第23.3.2節「自分で申し込む」）。 */
  demoTerms?: string[];
}

/** 体験版のロボットよけの問題（ALTCHA と同じ形。第23.3.2節「ロボットよけ」）。 */
export interface DemoChallenge {
  algorithm: 'SHA-256';
  challenge: string;
  salt: string;
  maxnumber: number;
  signature: string;
}

/** 自分で申し込んだ体験（ゲスト ID とパスワードは、このときだけ届く）。 */
export interface DemoSignupResult {
  loginId: string;
  password: string;
  expiresAt: string;
}

/** 体験版の様子（`/v1/me` の `demo`。仕様書 第23.3.2節）。 */
export interface DemoTrialView {
  expiresAt: string;
  termsAcceptedAt: string | null;
  aiCapJpy: number;
  /** 最初のログインで同意を求める規約。 */
  terms: string[];
}

export type ScheduleView = Schedule & { label: string };

/** ダッシュボードの「いま」（仕様書 第6.7.3節）。 */
/** 人の状態の 1 人分（仕様書 第6.7.4.1節）。 */
export interface PresenceView {
  userId: string;
  name: string;
  state: 'approval' | 'activity' | 'running' | 'voice' | 'talking' | 'idle' | 'offline';
  detail: string;
  agentName: string | null;
  route: string | null;
  device: string | null;
  /** 本人だけの状態（仕様書 第6.7.4.4節）。 */
  self: { state: 'approval' | 'voice' | 'talking' | 'idle' | 'offline'; detail: string };
  /** その人に付く秘書の状態。`busy` なら秘書が動いている（アバターを輪で囲む）。 */
  secretary: {
    state: 'activity' | 'running' | 'awaiting' | 'queued' | 'voice' | 'talking' | 'idle';
    detail: string; busy: boolean;
  };
}

/**
 * ダッシュボードの人の状態の 1 組（本人と秘書。仕様書 第6.7.4.4節）。個人名で表示する会社にだけ返る。
 *
 * @remarks `photo` と `secretary.avatar` は画面が読む URL。`photo` は無ければ `null`（人の形のアイコンを出す）
 */
export interface PresencePairView extends PresenceView {
  photo: string | null;
  secretary: PresenceView['secretary'] & { name: string; avatar: string };
}

/** 承認待ち 1 件。どの業務かを添える（仕様書 第6.2.4節）。定義が見つからなければ `null`。 */
/** 承認の依頼 1 件。`runId` は秘書の会話の中に、頼んだ業務の承認を出すのに使う（仕様書 第47.5節）。 */
export type ApprovalView = Approval & {
  agentName: string | null; runId?: string | null;
  /** 頼んだ人の名前。自分の依頼なら `null`、見つからなければ空（仕様書 第6.2.4.1節）。 */
  requestedBy?: string | null;
  /** 却下の理由を書くと、それに沿って直して続ける業務（1 本の会話の業務。仕様書 第48.4節）。 */
  resumable?: boolean;
  /** 一連の流れの中の承認（秘書に頼んで起こした業務で、本人が判断する、12 時間の内のもの）。承認トレイには出さず、秘書のキャンバスで判断する（仕様書 第47.5節） */
  inFlow?: boolean;
  /** Google の確かめ（仕様書 第14.3.6.6節）。あれば、承認ではなく Google の選べる答えを出す。本人のものにだけ付く */
  googleQuestion?: { title: string; message: string; choices: { value: string; label: string }[]; expiresAt: string };
  /** 満足度を聞くメールの承認なら、送る相手を外すためのまとまりの ID（仕様書 第60.19.5節）。 */
  surveyBatchId?: string | null;
};

export interface DashboardLive {
  generatedAt: string;
  counts: {
    activeUsers: number; running: number; awaitingApproval: number; failedToday: number;
    todayRuns: number; todayCostJpy: number; todaySavedMinutes: number;
    /** 今日終わった業務に、M2Office で人がかけた時間（分。推計。第6.7.13節） */
    todayWithMinutes: number;
  };
  /** 業務エージェントごとの受け持ち（仕様書 第6.7.4.2節）。使える業務はすべて入る。 */
  agents: {
    agentId: string; name: string;
    /** 同梱の絵の番号（1〜50。仕様書 第6.7.4.3節）。 */
    face: number;
    /** まとまり（拡張機能か業務の分野。仕様書 第6.7.4.2.1節）。古い API では無い。 */
    group?: { id: string; name: string };
    running: number; awaiting: number; queued: number;
    todayRuns: number; todayFailed: number;
  }[];
  /** いま動いている業務だけ。失敗は `failures` へ回す（第6.7.5.1節）。 */
  flows: {
    runId: string; agentName: string; status: string; requester: string; origin: string; startedAt: string;
    steps: { label: string; state: 'done' | 'current' | 'waiting' | 'failed' | 'todo' }[];
    waitingFor: { who: string; since: string; kind: 'approval' | 'confirm' } | null;
  }[];
  /** 今日（日本時間の 0 時以降）に失敗した業務。日が変わると消える（第6.7.5.1節）。 */
  failures: { runId: string; agentName: string; requester: string; at: string; reason: string }[];
  /** 人の状態。会社の設定が「人数と業務だけ」なら `null`（第6.7.4.1節）。 */
  people: PresencePairView[] | null;
  /** 人数と業務だけの見せ方。個人名で表示する会社では `null`。 */
  peopleSummary: { counts: { state: string; label: string; n: number }[]; agents: string[] } | null;
  backlog: { approvalId: string; agentName: string; what: string; requester: string; approver: string; since: string }[];
  events: { at: string; kind: 'start' | 'done' | 'fail' | 'wait'; text: string }[];
  /** 接続先（仕様書 第6.7.6節）。古い API では無い。 */
  connections?: ConnectionHealth[];
  /** 不正の兆しの見張りの様子（仕様書 第6.7.4.2.2節）。古い API と読めなかったときは無い。 */
  security?: SecurityWatchStatus | null;
  /** Node.js の更新が要るか（ローカルの形だけ。仕様書 第8.6.7.1節）。古い API と要らないときは無い。 */
  nodeWarn?: { expired: boolean; end: string | null; version: string } | null;
  /** セキュリティの修正がある部分（ローカルの形だけ。第8.6.7.1節）。 */
  nodeSecurity?: NodeSecurityNotice | null;
  /** ワーカー（業務を動かす裏の仕組み）が止まっている（第8.6.7.1節「ワーカーが止まったら」）。 */
  workerDown?: boolean;
}

/** 不正の兆しの見張りの様子（仕様書 第16.8節）。数と時刻だけ。 */
export interface SecurityWatchStatus {
  state: 'watching' | 'stale' | 'never';
  lastScanAt: string | null;
  signals24h: number;
  high24h: number;
  last: { label: string; at: string; severity: 'high' | 'medium' } | null;
  /** Google のログインの記録（段 3。第16.8.6節）。使えない会社は `null`。古い API では無い。 */
  google?: 'connected' | 'disconnected' | 'error' | null;
}

/** Google のログインの記録の担当の許可（不正の兆しの見張りの段 3。仕様書 第16.8.6節）。 */
export interface GoogleLoginAuditStatus {
  /** 使えない会社（Google Workspace の会社のドメインでない）・未接続・接続中。 */
  state: 'na' | 'disconnected' | 'connected';
  email: string | null;
  assignee: string | null;
  connectedAt: string | null;
  /** 読めているか（読めていなければ `error`）。 */
  read: 'connected' | 'disconnected' | 'error' | null;
}

/** 接続先 1 つの状態（仕様書 第6.7.6節）。直近 15 分の呼び出しの成否と時間から決める。 */
export interface ConnectionHealth {
  target: string;
  group: 'ai' | 'google' | 'mcp';
  name: string;
  /** 正常・遅延・失敗・未接続。 */
  state: 'ok' | 'slow' | 'fail' | 'off';
  /** 直近 2 分に呼び出しがあったか。 */
  active: boolean;
  calls: number;
  fails: number;
  avgMs: number | null;
  /** 最後の失敗の種類の言葉（「混雑」など）。 */
  lastError: string | null;
  /** 今日（日本時間）この会社が Google を呼んだ回数（Google だけ。仕様書 第14.3.5.5節）。 */
  today?: number;
}

/** OAuth クライアントを Google で確かめた結果（仕様書 第14.3.3節「登録の確認」）。 */
export type GoogleClientVerdict = 'ok' | 'bad-secret' | 'no-client' | 'unreachable' | 'unexpected';

/** ダッシュボードの「集計」（仕様書 第6.7.8節）。 */
export interface DashboardStats {
  days: number;
  totals: {
    runs: number; completed: number; failed: number; successRate: number | null;
    avgDurationSec: number | null; savedMinutes: number; costJpy: number; tokens: number;
  };
  daily: { day: string; runs: number; completed: number; failed: number; costJpy: number; savedMinutes: number }[];
  hourly: number[];
  byAgent: {
    agentId: string; name: string; enabled: boolean; runs: number; completed: number;
    successRate: number | null; avgDurationSec: number | null; savedMinutes: number; costJpy: number; tokens: number;
  }[];
  secretary: { direct: number; route: number; chat: number };
  backlog: { pending: number; oldestSince: string | null };
  knowledge: { items: number; searches: number };
  health: { workspace: string; llm: string };
}

export interface KnowledgeItemView {
  id: string; kind: string; title: string; body: string; source: string;
  compartment: string | null; updatedAt: string;
  /** 版と、分けた節の数（一覧でだけ返る）。 */
  version?: number; sectionCount?: number;
  /** 業務から登録した場合、登録した実行の ID。Google から読んだデータで作ったか（仕様書 第9.5.2節）。 */
  originRunId?: string | null; googleDerived?: boolean;
  /** 種類（社内規程・議事録・秘書が学んだこと）と状態（使う・廃止・しまった）。仕様書 第11.11節。 */
  category?: 'rule' | 'minutes' | 'learned';
  status?: 'active' | 'retired' | 'archived';
  statusAt?: string | null;
  /** しまった理由（merged・stale・unused・conflict）。 */
  statusReason?: string | null;
  /** 施行している版の施行日（社内規程）と、施行日が先の版。 */
  effectiveFrom?: string | null;
  pending?: { version: number; effectiveFrom: string } | null;
  /** 答えの根拠に最後に使った日。 */
  lastUsedAt?: string | null;
  /** 確かめた人の数（秘書が学んだこと。仕様書 第11.13.6節）。 */
  confirmations?: number;
  /** チーム記憶（仕様書 第11.14.3節）なら、見せるグループと、その名前（グループが消えていれば `null`）。 */
  groupId?: string | null;
  groupName?: string | null;
}

/** 社内規程の 1 つの版（仕様書 第11.11.2節）。 */
export interface KnowledgeVersionView {
  itemId: string; version: number; effectiveFrom: string; title: string; body: string; source: string;
  savedAt: string; current: boolean; pending: boolean; chars: number;
}

/** 最後に秘書が学んだことを整理した日と数（仕様書 第11.11.4節）。 */
export interface ConsolidationView {
  at: string;
  detail: { merged?: number; stale?: number; unused?: number; conflict?: number; ai?: boolean };
}

/** 知識の節（分け方の確認用。仕様書 第11.7.2節）。 */
export interface KnowledgeSectionView {
  heading: string; path: string[]; chars: number;
}

/** 昇華の提案（仕様書 第11.3.1節）。 */
export interface PromotionView {
  id: string; text: string; status: 'proposed' | 'pending' | 'approved' | 'rejected' | 'withdrawn';
  comment: string | null; createdAt: string; decidedAt: string | null;
  /** チームの人だけに見せているとき、そのグループの名前（仕様書 第11.14.3節）。 */
  team?: string | null;
}

/** 会話ログの 1 往復（仕様書 第11.9.4.1節）。 */
export interface ConversationView {
  id: string; message: string; reply: string; layer: 'direct' | 'light' | 'full';
  agentId: string | null; runId: string | null; createdAt: string;
  /** このやり取りで話に出たもの（見つけたメール・資料・頼んだ業務など。仕様書 第10.7.4.1節）。会話と一緒に消える。 */
  mentions?: { kind: string; title: string; id?: string; url?: string }[];
}

/** 個人記憶の 1 件（仕様書 第11.5.1節）。 */
export interface MemoryView {
  id: string; text: string; source: string; createdAt: string;
  /** 種類（`preference` は仕事のやり方の好み、`routing` は取り次ぎの好み。仕様書 第11.13.2節・第11.13.7節）。 */
  kind?: 'fact' | 'preference' | 'routing';
  /** どの業務の好みか（業務の名前。無ければ業務を決めない好み）。 */
  agentName?: string | null;
  /** しまった日と理由（しまったものの一覧でだけ。仕様書 第11.11.4節）。 */
  archivedAt?: string | null; archiveReason?: string | null;
}

/** 運営のサポートからの閲覧の申請（仕様書 第23.6.1節）。 */
export interface SupportGrant {
  id: string; operatorLabel: string; scope: 'admin' | 'runs'; reason: string;
  state: 'requested' | 'approved' | 'denied' | 'revoked' | 'ended' | 'withdrawn' | 'expired';
  requestedAt: string; decidedAt: string | null; hours: number | null; expiresAt: string | null; endedAt: string | null; views: number;
}

export interface AdminRun {
  id: string; status: string; startedAt: string; endedAt: string | null;
  tokensUsed: number; costJpy: number; agentId: string; agentName: string; origin: string;
  requestedBy: string;
}

/** 実行の一覧の絞り込み（仕様書 第6.6.8.2節）。無いものは「すべて」。 */
export interface AdminRunFilter { origin?: string; status?: string; agent?: string; user?: string }

/** 絞り込みの選択肢。1 年の間に実際にあるものと、定時実行の登録にあるもの。 */
export interface AdminRunChoices { origins: string[]; agents: { id: string; name: string }[]; people: { id: string; name: string }[] }

/**
 * 管理者の「実行の一覧」に出す定時実行の登録の 1 行（仕様書 第6.6.8.2節）。
 *
 * @remarks **業務の入力は入らない。** `blockedReason` は次の回に動かない理由（起動役と同じ判定）
 */
export interface AdminSchedule {
  id: string; userId: string; userName: string; agentId: string; agentName: string;
  label: string; timezone: string; nextRunAt: string | null; lastRunAt: string | null;
  state: 'active' | 'paused' | 'blocked'; blockedReason: string | null;
}

/**
 * 実行 1 件の**状態だけ**（仕様書 第6.6.8節）。管理者の一覧で、その場に開くために使う。
 *
 * @remarks **中身は入らない。** 段の入力と出力、成果物、業務の入力は返らない。
 */
export interface AdminRunStatus {
  id: string; status: string; startedAt: string; endedAt: string | null;
  failureReason: string | null;
  tokensUsed: number; costJpy: number; savedMinutes: number; origin: string | null;
  steps: {
    seq: number; label: string; kind: string; status: string; startedAt: string; endedAt: string | null;
    /** この段で呼んだ道具の記録（言い方・成否・見える状態を変えたか・行えなかった理由。指したものは含まない。仕様書 第49.7節） */
    calls?: { label: string; ok: boolean; changes: boolean; reason?: string }[];
  }[];
}

export interface AgentSummary {
  id: string;
  version: number;
  name: string;
  category: string;
  description: string;
  inputs: { required?: string[]; properties?: Record<string, JsonSchemaField> };
  hasApproval: boolean;
  stepCount: number;
  /** 拡張機能の業務エージェントなら、その拡張機能と提供者。公式なら `null`。 */
  extension: { id: string; name: string; publisher: string; icon?: string | null } | null;
  /** メニューに出すか（スキルの user-invocable。仕様書 第12.12.2節）。`false` なら秘書が取り次いだときだけ使う。 */
  menu?: boolean;
  /** 定時実行に登録できるか（仕様書 第6.1.7節）。 */
  schedulable?: boolean;
  /** 使う前に本人が接続しておく会社の接続（仕様書 第12.11.6.3節）。無ければ空。 */
  needsConnection?: { id: string; name: string }[];
}

/** 導入できる拡張機能（仕様書 第12.9.3節）。 */
/** 拡張機能 1 つ分の表示（仕様書 第12.10.5節）。 */
/** 公式のひな形（仕様書 第50.19.10節）。 */
/** コミュニティの配布元の目録の 1 件（仕様書 第54.7.2節）。運営は載せる前に読むが、動きは保証しない（第54.7.3節）。 */
export interface CommunityExtensionView {
  id: string;
  name: string;
  description: string;
  author: string;
  license: string;
  version: string;
  /** アイコンの名前（目録に書かれたもの。第54.8.3節）。無ければ `null`。 */
  iconName: string | null;
  /** 導入まで済んだ版。導入していなければ `null`。 */
  installed: string | null;
  /** 取り込んだが、まだ導入していない（「未導入」に並んでいる）。 */
  pending: boolean;
  /** 取り込んだクルーの ID（「導入済み」「未導入」の行）。取り込んでいなければ `null`。 */
  extensionId: string | null;
  /** 目録に新しい版がある。 */
  newer: boolean;
}

export interface ExtensionTemplateView {
  id: string; name: string; description: string; version: string; tables: string[];
  /** 線のアイコンの名前（仕様書 第54.8.3節） */
  iconName?: string | null;
}

/** コミュニティに公開する形の下書き（管理者が承認の前に見る。仕様書 第54.7.3節・第50.19.10節）。 */
export interface TemplateShareDraftView {
  id: string; extensionId: string; name: string; title: string; summary: string;
  /** AI が除いたもの・直したもの */
  removed: string[]; changed: string[];
  /** AI の点検で気になったこと（運営にも届く） */
  review: string[];
  /** ファイルから取り込んだ自社のクルーを、管理者が「自分たちで書いたもの」と確かめて出すものか */
  ownWork: boolean;
  /** 作った人を入れなかったときに載せる名前 */
  defaultAuthor: string;
  files: string[];
  skill: string; help: string;
  tables: { path: string; text: string }[];
}

export interface ExtensionView {
  id: string; name: string; version: string; description: string;
  publisher: { name: string; verified?: boolean };
  icon: string | null;
  /** 線のアイコンの名前（`icon.png` が無いときに出す。仕様書 第54.8.3節） */
  iconName?: string | null;
  readme: string | null;
  counts: { agents: number; connectors: number; tools: number };
  agents: { id: string; name: string; summary: string }[];
  /** メールの窓口（仕様書 第54.5.2節・第54.5.3節）。`external` は社外の人のメールも受け、受け取りの連絡を自動で返すもの。 */
  mailWindows?: { name: string; address: string; external: boolean }[];
  /** 会社の決まり（仕様書 第63.19.6節）。 */
  companyRules?: { title: string; reason: string }[];
  connectors: {
    id: string; name: string; description: string; url: string; auth: string; authText: string;
    tools: { name: string; description: string; risk: string; riskText: string; enabled: boolean }[];
  }[];
  permissions: {
    maxRisk: string; maxRiskText: string;
    tools: { name: string; does: string; risk: string | null }[];
  };
  /** 説明が足りないので AI が書いた使い方（仕様書 第6.10.5.2節）。`hidden` は管理者が出さないことにしたもの。 */
  aiGuide?: { text: string; hidden: boolean };
  /** 公式の配布元か、ファイルから取り込んだもの（自社専用）か、中核に組み込んだ内蔵の拡張（仕様書 第12.13節）か。 */
  origin: 'official' | 'private' | 'builtin';
  originText: string;
  installed: { version: string; installedAt: string } | null;
  enabled: boolean;
  /** 権限が増えた版。有効にする前に再同意が要る。 */
  needsReconsent: boolean;
  /** 要るもの（内蔵の業務と会社の接続）のうち、この会社に無いもの（仕様書 第54.4.6節）。あれば入れられず、入れた後なら使えない。 */
  unmet?: string[];
  active: boolean;
  /** 利用できる人（第16.7節）。 */
  scope: ScopeValue;
  /** 公式のスキルかひな形の写しなら、元の名前・写したときの版・いまの元の版（仕様書 第50.19.5節・第50.19.10節）。 */
  copiedFrom?: { id: string; name: string; version: string; latest: string | null; kind?: 'official' | 'template' };
  /** 会社の呼び名があるときの、クルーのファイルの名前（呼び名は `name`。仕様書 第54.8.2節）。 */
  originalName?: string | null;
  /** 名前を変えられる（入れたクルー。仕様書 第54.8.2節）。 */
  renamable?: boolean;
  /** 画面で直せる（自社のクルー。コミュニティのものは除く。仕様書 第54.8.2節）。 */
  editable?: boolean;
  /** この会社で AI が作ったもの（ひな形として出せる。仕様書 第50.19.10節）。 */
  built?: boolean;
  /** 使っていないので左のメニューから外している（仕様書 第50.19.6節）。 */
  tidied?: boolean;
  /** 会社ごとの設定の項目を持つ（仕様書 第54.7.1節）。中身は `admin.extensionCompanySettings` で読む。 */
  hasSettings?: boolean;
  /** コミュニティの配布元から入れたもの（仕様書 第54.7.2節）。運営は載せる前に読むが、動きは保証しない。 */
  community?: { id: string; version: string; author: string; license: string; commit: string };
  /** 名刺管理の会社の設定（取り込んだ名刺の既定の範囲。仕様書 第27.7節）。名刺管理のときだけある。 */
  cards?: { defaultScope: ContactScope; mailSignature: boolean; bulkMailAdminApproval: boolean; optOuts: number };
  /** サイトの更新の会社の設定（管理者の承認も加えるか。仕様書 第45.6節）。サイトの更新のときだけある。 */
  siteUpdates?: { enabled: boolean; adminApproval: boolean };
  /** 在庫管理の会社の設定（機能の入り切りと既定の目安。仕様書 第29.4.1節）。在庫管理のときだけある。 */
  inventory?: InventorySettings;
  /** 人事・給与の会社の設定（仕様書 第30.8.1節）。人事・給与のときだけある。 */
  hr?: HrSettings;
  /** サイネージの会社の設定（仕様書 第31.4節）。サイネージのときだけある。 */
  signage?: SignageSettings;
  /** Web のコラムの会社の設定（仕様書 第32.18.1節）。Web のコラムのときだけある。パスワードは含まない。 */
  webColumns?: WebColumnSettings;
  /** 今月、カバーの AI の挿絵を描いた枚数と上限（第32.18.2節）。Web のコラムのときだけある。 */
  columnAiUsage?: { used: number; limit: number };
  /** 問い合わせの記録の設定（窓口のアカウント。第33.18節）。問い合わせの記録のときだけある。 */
  inquiries?: InquirySettings;
  /** 競合の分析の設定（地図の鍵を預けたか。第36.18節）。競合の分析のときだけある。 */
  competitors?: CompetitorSettings;
  /** お知らせの作成の設定（Web の出し方・カテゴリー。第35.4節）。お知らせの作成のときだけある。 */
  announcements?: AnnouncementSettings;
  /** Webの分析の設定（担当の許可・選んだプロパティとサイト。第34.18節）。Webの分析のときだけある。 */
  webReview?: WebReviewSettings;
  /** 契約の管理の設定（契約書の置き場。第38.7節）。契約の管理のときだけある。 */
  contracts?: ContractSettings;
  /** 販売の書類と受注（メールに届いた注文書を受注に入れるか。第42.13.1節） */
  salesDocs?: SalesDocsSettings;
  /** 顧客管理: 営業の責任者（空なら会社の管理者。第60.18.8節）。 */
  crm?: { managers: string[]; survey: boolean };
  /** 意思決定支援: 公開の統計とページを使うか（第43.20.9節） */
  decisions?: { publicData: boolean };
  /** 画像と動画の作成: 月に描ける絵の数（第64.10節）。 */
  mediaStudio?: { monthlyImages: number; monthlyVideoSeconds: number };
  /** 補助金・助成金の案内の設定（会社の関心と業種。第39.3節）。補助金・助成金の案内のときだけある。 */
  subsidies?: { interest: string; industry: string; profile: SubsidyProfile | null };
  /** 会員とポイントの設定（第40.4節）。会員とポイントのときだけある。 */
  members?: MemberSettings;
}

/** 問い合わせを残した結果（仕様書 第33.17節）。どの続きか決まらなければ `ambiguous` と候補。 */
export type InquiryRecorded =
  | { kind: 'created' | 'appended'; inquiry: Inquiry; task: InquiryTask | null; closedTask: InquiryTask | null; sensitive: boolean; contactCreated: boolean }
  | { ambiguous: true; candidates: Inquiry[] };

/** Web のコラム 1 つと版（仕様書 第32.18.1節）。 */
export interface ColumnDetail {
  column: WebColumn;
  /** 版（新しい順）。 */
  versions: WebColumnVersion[];
  wordpress: ColumnWordPress | null;
  /** 公開されたコラムの数字（この 28 日。Webの分析を使える人にだけある。第34.19節）。 */
  webMetrics?: WebPageMetrics | null;
  /** 公開の URL（WordPress で公開された URL か、貼るだけのページの記事の URL。SNS の告知文に足す。第32.18.4節）。 */
  publicUrl?: string | null;
}

/** サイネージの管理の画面の中身（仕様書 第31.9.4節）。 */
export interface SignageOverview {
  screens: SignageScreen[];
  /** 背景色（決めていなければ、会社の見た目の色） */
  color: string;
  usage: { bytes: number; limit: number };
  maxScreens: number;
  settings: SignageSettings;
  admin: boolean;
  /** Google スライドを選べるか（会社のファイル選びの設定と、本人の Google の接続） */
  slides: boolean;
}

/** PDF か Google スライドを入れた・差し替えた結果（第31.19.3節）。 */
export interface SignageSetDone { set: SignageAssetSet; assetIds: string[]; left: number; videos?: number[] }

/** サイネージの素材（どの画面の流れに入っているかつき）。 */
export type SignageAssetView = SignageAsset & { screens: string[] };

/** 管理者ページ「接続」の設定（仕様書 第14.3.3節）。秘密の値は含まない。 */
export interface ConnectionSettings {
  /** 配備の形と会社の AI の方針（仕様書 第8.6節・第16.3.7.1節）。 */
  ai: {
    deployment: 'cloud' | 'onsite';
    policy: 'cloud' | 'local-first' | 'local-only';
    effective: 'cloud' | 'local-first' | 'local-only';
    /** ローカル AI の口が設定されているか。 */
    localConfigured: boolean;
  };
  gemini: {
    mode: 'platform' | 'byok'; keyRegistered: boolean; updatedAt: string | null;
    models: Record<string, string>; defaults: Record<string, string>;
    effective: 'tenant' | 'platform' | 'none'; platformKeyAvailable: boolean;
    /** 運営の鍵を使える会社か（体験版と運営が作った会社だけ。第23.4.5節）。偽なら「契約の形態」を出さず、自社の鍵だけ。 */
    platformAllowed: boolean;
  };
  google: {
    clientId: string; secretRegistered: boolean; pickerKeyRegistered?: boolean; updatedAt: string | null; redirectUri: string;
    /** 有効になっていない Google の API（第6.6.2節「足りない API を知らせる」）。 */
    apiGaps?: { service: string; label: string; firstSeenAt: string; lastSeenAt: string }[];
    /** Google Cloud のプロジェクトの番号（クライアント ID の頭）。 */
    projectNumber?: string | null;
    /** 通知の控えを送る会社の Chat アプリの鍵（第6.5.5.2.1節）。 */
    /** 会社の Chat アプリ（通知の控えと、Chat で秘書に頼む受け口。第6.5.5.2.1節・第10.16.3節）。 */
    chatApp?: { registered: boolean; clientEmail: string; updatedAt: string | null; hook?: boolean; subscription?: string };
    requiredScopes: { scope: string; level: string; label: string }[];
    workspaceSource: string;
    users: { userId: string; name: string; email: string; connected: boolean; googleEmail: string | null; connectedAt: string | null; missing: string[] }[];
  };
}

/** 本人の Google 連携（仕様書 第6.5.2節）。 */
/** AI のための Google のつなぎの、会社の状態（仕様書 第14.3.6節）。 */
export interface GoogleAgentStatusView {
  available: boolean; state: 'rest' | 'ready' | 'mcp'; deadline: string; pastDeadline: boolean;
  client: { clientId: string; updatedAt: string } | null;
  checks: { product: string; label: string; service: string; ok: boolean | null; reason: string | null }[];
  checkedAt: string | null; switchedAt: string | null; granted: string[];
  usage: { product: string; label: string; units: number }[]; dailyLimit: number;
  externalMail: boolean | null; connected: number; mailPace: { minutes: number; daytime: boolean }; restAverage: { label: string; calls: number }[];
  /** ローカルの形で要る、Google の社内の例外の届け出。クラウドの形では `null`。 */
  exception: { filedAt: string | null; filedBy: string | null } | null;
}

/** AI のための、本人の Google の許可。 */
export interface MyGoogleAgentView { available: boolean; connected: boolean; googleEmail: string | null; connectedAt: string | null; missing: string[] }

export interface MyGoogle {
  available: boolean; connected: boolean; googleEmail: string | null; connectedAt: string | null; checkedAt: string | null;
  scopes: { scope: string; label: string; granted: boolean }[]; needsReconnect: boolean;
}

/** 利用範囲（仕様書 第16.7節）。`'all'` は全員。 */
export type ScopeValue = 'all' | { groups: string[]; users: string[] };

/** 利用範囲の画面の選択肢。 */
export interface AccessOptions {
  scopes: Record<string, { groups: string[]; users: string[] }>;
  targets: { id: string; name: string; kind: 'agent' | 'extension' | 'site' }[];
  groups: { id: string; name: string; memberCount: number }[];
  users: { id: string; displayName: string; email: string }[];
}

/** グループ（仕様書 第16.7.2節）。 */
export interface GroupView {
  id: string; name: string; description: string; memberIds: string[];
  /** 合う Chat のスペース（秘書が見つけて覚えたもの。第16.7.12.1節） */
  chatSpace?: { space: string; name: string; by: 'name' | 'members' | 'told'; at: string } | null;
  /** 割り当てられている権限区画と業務（第16.7.5節）。所属を変える前に影響を示す。 */
  usedBy?: { compartments: string[]; agents: string[] };
}

/** 権限区画と、その割当（第16.3節・第16.7.5節）。 */
export interface CompartmentView {
  id: string; name: string; description: string | null; enabled: boolean; groups: string[]; users: string[];
}

/** コネクタの接続の確認の結果。 */
export type ConnectorCheck =
  | { ok: true; tools: { name: string; provided: boolean }[] }
  | { ok: false; error: string };

export interface JsonSchemaField {
  type: string;
  title?: string;
  format?: string;
  /**
   * 入力の例（JSON Schema の `examples`）。**1 つ目を入力欄に薄く置く**（仕様書 第6.10.4.1節）。
   * 説明の文を足すより、例のほうが短く確実に伝わる。
   */
  examples?: string[];
  /** 選ぶ値（JSON Schema の `enum`）。あれば選ぶ欄にする。形 `switch` では [切った値, 入れた値] の 2 つ。 */
  enum?: string[];
  /** 何も選んでいないときの値（JSON Schema の `default`）。形 `switch` の初めの位置に使う。 */
  default?: string;
}

export interface RunDetail {
  run: Run;
  job: { agentId: string; input: Record<string, unknown>; requestedBy: string } | null;
  /** 段。API が表示名（仕様書 第9.2.4節）を足して返す。 */
  steps: (RunStep & { label: string })[];
  artifacts: Artifact[];
  /** 誰がいつ判断したか（仕様書 第6.2.5節）。自動で通過した承認は判断した人が無い。 */
  decisions?: { runStepId: string; decision: string; decidedBy: string | null; decidedAt: string | null; comment: string | null }[];
  /** 業務の段の並び（動いている間の進み具合に使う。仕様書 第6.2.2.2節）。 */
  /** 段の並び。`activityLabel` は動いている間に出す言葉（無ければ `label`）。 */
  plan?: { stepId: string; label: string; kind: 'agent' | 'approval'; activityLabel?: string }[];
  /** 待ち行列に入ったままで、ワーカーが止まっている（第8.6.7.1節「ワーカーが止まったら」）。 */
  worker?: 'down';
}

/** 自分が判断した承認 1 件（仕様書 第6.2.5節）。 */
export interface DecidedApprovalView {
  id: string;
  runId: string;
  agentName: string;
  decision: 'approved' | 'rejected';
  decidedAt: string;
  comment: string | null;
  /** 判断したときの承認の画面（何を承認したか）。 */
  present: string;
  /** 依頼した人。自分の依頼なら `null`。 */
  requestedBy: string | null;
  /** 承認のあとに実際に行ったことと結果。 */
  done: { text: string; link: string | null; error: string | null }[];
}

/** 後ろへ回した調べもの 1 件（仕様書 第10.11節）。 */
/** 最初の画面で秘書が話しかける一言（仕様書 第6.1.5節）。 */
export interface SecretaryHome {
  /** 今日の様子（1〜3 文）。材料が無い・作れなかったら `null`。 */
  message: string | null;
  /** 次の頼みの候補（3 つまで）。押すと秘書に頼む。 */
  suggestions: string[];
  /** 会話の例から 1 つ（「たとえば「…」と頼めます」）。無ければ `null`。 */
  example: string | null;
}

export interface Lookup {
  runId: string;
  request: string;
  /** 秘書が頼んだ業務の名前。調べものなら `null`（仕様書 第10.9.6節）。 */
  agentName: string | null;
  /** 業務の ID（朝のブリーフは `morning-brief`）。 */
  agentId: string;
  /** 秘書が先回りして起こしたもの（仕様書 第10.12節）。 */
  proactive: boolean;
  status: string;
  /** 終わったか（完了・失敗・中止・期限切れ）。 */
  done: boolean;
  /** 何をしているか。終わっていれば `null`。見込みの時間は出さない（第10.11.5節）。 */
  progress: string | null;
  /** いまの動きを始めた時刻（経過した時間を数える。第10.11.6節）。承認待ち・分からないときは `null`。 */
  since: string | null;
  /** 答え。終わるまでは `null`。 */
  text: string | null;
  failureReason: string | null;
  /** 終わった時刻。まだ終わっていなければ `null`。 */
  endedAt: string | null;
  /** 結果を伝えたか（仕様書 第10.11.7節）。 */
  told: boolean;
}

export interface SecretaryReply {
  layer: 'direct' | 'light' | 'full';
  text: string;
  /** 根拠。`kind: 'source'` は社内の知識の出典、`cited` は答えで根拠にした出典（仕様書 第6.2節「出典の見せ方」）。 */
  evidence: { label: string; value: string; kind?: 'source'; cited?: boolean }[];
  suggestedAgent?: { id: string; version: number; name: string };
  /** 使い方の質問に答えたとき、材料にしたヘルプの記事。 */
  helpArticles?: { id: string; title: string }[];
  /** 渡したファイルを受け取ったとき、その名前（仕様書 第10.10節）。 */
  file?: { name: string; note: string | null };
  /**
   * 後ろへ回した調べもの（仕様書 第10.11節）。
   *
   * @remarks **これがあるときは、まだ結果が出ていない。** 結果として扱わないこと。
   */
  lookup?: { runId: string; request: string };
  /** 秘書が文字の大きさを変えたとき、変えた後の値（仕様書 第6.1節・第10.9.2節）。画面はすぐに当てる。 */
  display?: { textSize: TextSize };
  /** 残した会話の ID（答えを書き出すときに渡す。仕様書 第52.8節）。残さなかったときは無い。 */
  conversationId?: string;
  tokensUsed: number;
  elapsedMs: number;
}

/**
 * ファイルを取り出して保存させる。
 *
 * @remarks
 * リンクで直接開かず、API と同じ経路（Cookie・テナントの指定）で取り出してから保存させる。
 * 名前を渡さなければ、保存してあるファイルの名前（応答の `content-disposition`）を使う。
 */
async function download(fileId: string, name?: string): Promise<void> {
  const res = await fetch(`/v1/files/${fileId}/content`, {
    credentials: 'same-origin',
    headers: devTenant ? { 'x-tenant': devTenant } : {},
  });
  if (!res.ok) throw new ApiError('ファイルを取り出せませんでした', res.status);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name ?? decodeURIComponent(/filename\*=UTF-8''([^;]+)/i.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'file');
  a.click();
  URL.revokeObjectURL(url);
}

/** 書き出しの結果（ドライブに置いた・手元に保存した・社外に届く置き場なので確かめを待つ）。 */
export type ExportOutcome =
  | { kind: 'done'; result: ExportResultView }
  | { kind: 'saved'; name: string }
  | { kind: 'external'; external: ExportExternalView };

/**
 * 報告を書き出す（仕様書 第52章）。ダウンロードならファイルを保存させる。社外に届く置き場なら 409 と、社外の誰が見られるかを受け取る。
 *
 * @param save パソコンのフォルダに書く関数（第52.4.1節）。書いた名前を返す。無ければブラウザーのダウンロードにする
 * @remarks 本文は送らない（API が報告から作る）。失敗は `ApiError` で投げる
 */
async function exportReport(req: ExportRequest, save?: (filename: string, blob: Blob) => Promise<string>): Promise<ExportOutcome> {
  const res = await fetch('/v1/exports', {
    method: 'POST', credentials: 'same-origin', body: JSON.stringify(req),
    headers: {
      'content-type': 'application/json',
      ...(devTenant ? { 'x-tenant': devTenant } : {}),
      ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
    },
  });
  const type = res.headers.get('content-type') ?? '';
  if (res.ok && !type.includes('application/json')) {
    const cd = res.headers.get('content-disposition') ?? '';
    const m = /filename\*=UTF-8''([^;]+)/.exec(cd);
    const name = m ? decodeURIComponent(m[1]!) : 'report';
    if (save) return { kind: 'saved', name: await save(name, await res.blob()) };
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    return { kind: 'saved', name };
  }
  const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
  if (res.status === 409 && body.external) return { kind: 'external', external: body.external as ExportExternalView };
  if (!res.ok) {
    if (res.status === 401 && body.login) onUnauthorized?.();
    throw new ApiError(body.error ?? `エラー (${res.status})`, res.status, !!body.login, body.requestId ?? res.headers.get('x-request-id'));
  }
  return { kind: 'done', result: body as ExportResultView };
}

/**
 * 監査ログを CSV で保存する（仕様書 第6.6.8.1節）。画面の絞り込みをそのまま渡す。
 */
async function downloadAuditCsv(q: AuditFilter): Promise<void> {
  const res = await fetch(`/v1/admin/audit-events/export?${auditParams(q)}`, {
    credentials: 'same-origin',
    headers: devTenant ? { 'x-tenant': devTenant } : {},
  });
  if (!res.ok) throw new ApiError('監査ログを出力できませんでした', res.status);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = `監査ログ-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/** 監査ログの絞り込み（仕様書 第6.6.8.1節）。日付は `YYYY-MM-DD`（日本時間の一日）。 */
export interface AuditFilter { from?: string; to?: string; user?: string; category?: string; offset?: number }

function auditParams(q: AuditFilter): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
  return p.toString();
}

/** 監査ログの 1 行（誰が・何をしたか・何に対して。記録の名前と値も並べる）。 */
export interface AuditRowView {
  id: string;
  occurredAt: string;
  who: string;
  what: string;
  target: string;
  category: string;
  action: string;
  actor: string;
  targetRaw: string;
  detail: Record<string, unknown>;
}

/** 会社の接続（仕様書 第12.11.0節）を指す道。 */
const mcpPath = (id: string) => `/admin/connections/mcp/${encodeURIComponent(id)}`;

/** 画面で直すクルーのファイル（仕様書 第54.8.2節）。文でないファイルは `text: null`。 */
export interface CrewFilesView {
  extensionId: string;
  name: string;
  version: string;
  files: { path: string; text: string | null; size: number }[];
}

/** 会社の接続 1 つ（仕様書 第12.11.0節、ADR-0037）。 */
/** 受付の知らせを送る Slack のつなぎの様子（仕様書 第56.31.1節）。 */
export interface SlackConnection {
  connected: boolean;
  team: string;
  botName: string;
  connectedAt: string | null;
  /** 鍵が使えなくなったわけ。使えていれば `null` */
  problem: string | null;
}

export interface McpConnectionView {
  id: string;
  name: string;
  description: string;
  url: string;
  auth: string;
  origin: string;
  originText: string;
  tools: {
    name: string; description: string; risk: string; riskText: string; enabled: boolean;
    /** 役割（読む・準備・見直し・確定・戻す。仕様書 第47.4.1節）と、管理者が見たか。 */
    role?: string; roleText?: string; roleReviewed?: boolean;
  }[];
  /**
   * 接続の説明（秘書の振り分けの候補に出すもの）と、役割を管理者が見たか（仕様書 第47.7節）。
   * `agentId` は、その接続の道具を使う汎用の業務（使えるとき）
   */
  profile: { summary: string; site: boolean; siteName?: string | null; siteUrl?: string | null; reviewedAt: string | null; unreviewed: number; agentId: string | null } | null;
  /** その接続のツールを使う業務。 */
  usedBy: { id: string; name: string }[];
  /** 認証の状態（仕様書 第12.11.6節）。秘密の値は返らない。 */
  authState: McpAuthState;
  /** ローカルの方針のときに、この接続（社外）に送ってよいもの（仕様書 第16.3.7.1節）。 */
  sendPolicy: 'block' | 'deidentified';
}

/** 会社の接続の認証の状態。 */
export type McpAuthState =
  | { type: 'none'; text: string; ready: true }
  | { type: 'api_key'; text: string; ready: boolean; keySet: boolean; header: string; scheme?: 'bearer' | 'basic' }
  | {
    type: 'oauth'; text: string; ready: boolean;
    /** クライアント ID（秘密ではない）。シークレットは登録したかだけ。自動で登録したものは空。 */
    clientId: string; secretSet: boolean;
    /** 相手がアプリの自動登録に対応しているか・M2Office が自動で登録したか（仕様書 第12.11.6.2節、Q-99）。 */
    autoRegister: boolean; autoRegistered: boolean;
    /** 相手のサービスのアプリに登録する戻り先の URL。 */
    redirectUri: string;
    /** 求める権限（相手のアプリに足す）。 */
    scopes: string[];
    connectedUsers: number;
    preset: { id: string; name: string; setup: string[]; source: string; checkedAt: string } | null;
  };

/** よく使うサービスの登録の型（仕様書 第12.11.6.7節）。 */
export interface ConnectionPresetView { id: string; name: string; description: string; url: string }

/** 個人設定「サービスとの接続」の 1 つ（仕様書 第6.5.9節）。 */
export interface MyConnectionView {
  id: string;
  name: string;
  description: string;
  /** 会社の設定が済んでいて、接続できるか。 */
  available: boolean;
  connected: boolean;
  /** 許可したアカウントの表示名。 */
  account: string;
  connectedAt: string | null;
  /** 会社がツールを足して権限が増えた。接続し直しを促す。 */
  needsReconnect: boolean;
  usedBy: { id: string; name: string }[];
}

/** 画面に出すメモ 1 件（仕様書 第10.17節）。時刻の言い方（「13:00」「明日 9:00」）を添える。 */
export interface MemoView {
  id: string;
  text: string;
  kind: 'todo' | 'note';
  state: 'open' | 'done' | 'cancelled';
  source: string;
  createdAt: string;
  closedAt: string | null;
  remindAt: string | null;
  remindText: string | null;
  dueAt: string | null;
  dueText: string | null;
  overdue: boolean;
}

/** 本人のメモの一覧（仕様書 第10.17.7節）。 */
export interface MemoListView {
  overdue: MemoView[];
  today: MemoView[];
  upcoming: MemoView[];
  untimed: MemoView[];
  /** 知らせる時刻の日が過ぎた、期限の無いメモ。 */
  past: MemoView[];
  closed: MemoView[];
  /** 録る押し釦を出すか（録音を文字にできない会社では出さない）。 */
  canRecord: boolean;
}

/** 会社の解約と書き出しの様子（仕様書 第23.3.3節）。 */
export interface ClosingView {
  tenantName: string;
  userName: string;
  admin: boolean;
  /** 解約の後に書き出せる日数。 */
  days: number;
  canCancel: boolean;
  canUncancel: boolean;
  closing: { cancelledAt: string; purgeAt: string; by: string | null; reason?: string } | null;
  parts: { id: string; label: string; mine: boolean; people: string[] }[];
  /** いま書き出せないわけ。書き出せるなら `null`。 */
  busy: string | null;
}

export const api = {
  download,
  /** データの書き出しと解約（仕様書 第23.3.3節）。書き出しの中身は、ブラウザが `/v1/closing/export` から直接保存する。 */
  closing: {
    get: () => call<ClosingView & { csrfToken: string | null }>('/closing').then((v) => { csrfToken = v.csrfToken; return v; }),
    cancel: (name: string, reason: string) => call<{ purgeAt: string }>('/closing/cancel', { method: 'POST', body: JSON.stringify({ name, reason }) }),
    uncancel: () => call<{ status: string }>('/closing/uncancel', { method: 'POST', body: '{}' }),
  },
  /** デバッグモードのサーバーの記録（仕様書 第20.4.1節「デバッグモード」）。 */
  debug: {
    events: (after?: string) => call<{ events: DebugEvent[] }>(`/debug/events${after ? `?after=${encodeURIComponent(after)}` : ''}`),
    clear: () => call<{ ok: true }>('/debug/events', { method: 'DELETE' }),
  },
  help: {
    list: (scope: HelpScope = 'workspace') => call<{ items: HelpArticleMeta[]; manuals: HelpManualMeta[] }>(`/help/articles?scope=${scope}`),
    get: (id: string) => call<HelpArticleMeta & { body: string; companyNote: { text: string; updatedAt: string } | null; canEditNote: boolean }>(`/help/articles/${encodeURIComponent(id)}`),
    /** 会社の補足を書く・直す（空なら消す。管理者だけ。第6.10.7節）。 */
    saveNote: (id: string, text: string) => call<{ ok: true; companyNote: { text: string } | null }>(`/help/notes/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ text }) }),
    search: (q: string, scope: HelpScope = 'workspace') => call<{ items: { id: string; title: string; category: string; excerpt: string }[] }>(
      `/help/search?q=${encodeURIComponent(q)}&scope=${scope}`),
    agent: (agentId: string) => call<AgentHelpView>(`/help/agents/${encodeURIComponent(agentId)}`),
    /** 記事が役に立ったか（ヘルプセンターの記事か、秘書の答え。第6.10.10節）。 */
    rate: (articleId: string, source: 'article' | 'secretary', helpful: boolean) =>
      call<{ ok: true }>('/help/feedback', { method: 'POST', body: JSON.stringify({ articleId, source, helpful }) }),
    /** 答えられなかった質問から、会社の補足の案（管理者だけ。第6.10.10節）。 */
    suggestNote: (question: string) => call<{ articleId: string | null; title: string | null; note: string; reason: string; existing: string | null }>(
      '/help/feedback/suggest', { method: 'POST', body: JSON.stringify({ question }) }),
    /** 片付いた質問を「ヘルプの見直し」から外す（管理者だけ）。 */
    dismissMiss: (question: string) => call<{ removed: number }>('/help/feedback/dismiss', { method: 'POST', body: JSON.stringify({ question }) }),
    /** ヘルプの見直し（管理者だけ）。見つからなかった質問と、記事ごとの件数。 */
    feedback: () => call<{
      misses: { question: string; count: number; lastAt: string }[]; missDays: number;
      ratings: { articleId: string; title: string; helpful: number; notHelpful: number }[];
    }>('/help/feedback'),
  },
  onboarding: {
    tour: () => call<{ completedAt: string | null }>('/onboarding/tour'),
    finishTour: () => call('/onboarding/tour', { method: 'POST', body: JSON.stringify({}) }),
    resetTour: () => call('/onboarding/tour', { method: 'POST', body: JSON.stringify({ reset: true }) }),
    checklist: () => call<{ items: ChecklistItem[]; done: boolean }>('/onboarding/checklist'),
    notified: () => call('/onboarding/checklist/notified', { method: 'POST', body: JSON.stringify({}) }),
    /** セットアップウィザードの様子（仕様書 第6.10.3節、ADR-0130）。段ごとの済みはチェックリストと同じ。 */
    wizard: () => call<{ items: ChecklistItem[]; wizardDone: boolean; extensionsReviewed: boolean; deployment: 'cloud' | 'onsite' }>('/onboarding/wizard'),
    /** ウィザードの「拡張機能」の段を保存した記録（入り切りは `admin.setExtensionEnabled` で行う）。 */
    wizardExtensions: () => call<{ ok: true }>('/onboarding/wizard/extensions', { method: 'POST', body: JSON.stringify({}) }),
    /** セットアップウィザードを終えた（会社に 1 回だけ記録する）。 */
    wizardDone: () => call<{ ok: true }>('/onboarding/wizard/done', { method: 'POST', body: JSON.stringify({}) }),
  },
  me: async () => {
    const me = await call<Me>('/me');
    csrfToken = me.csrfToken;
    return me;
  },
  providers: () => call<LoginProviders>('/auth/providers'),
  /** Google の同意画面の URL を得る（仕様書 第16.1.2節）。 */
  googleLoginUrl: () => call<{ url: string }>('/auth/google/start'),
  /**
   * 引換券を、このホストでのログイン状態に換える（仕様書 第16.1.2節）。
   *
   * @remarks 券は 1 回しか使えない。失敗したらログインをやり直す。
   */
  exchangeTicket: async (ticket: string) => {
    await call('/auth/exchange', { method: 'POST', body: JSON.stringify({ ticket }) });
  },
  /** 運営の画面が出した引換券で、代理アクセス（閲覧だけ）に入る（仕様書 第23.6.1節）。 */
  proxyExchange: async (ticket: string) => {
    const res = await call<{ csrfToken: string }>('/auth/proxy-exchange', { method: 'POST', body: JSON.stringify({ ticket }) });
    csrfToken = res.csrfToken;
  },
  devLogin: async (email: string) => {
    const res = await call<{ csrfToken: string }>('/auth/dev-login', {
      method: 'POST', body: JSON.stringify({ email }),
    });
    csrfToken = res.csrfToken;
  },
  /** 体験版のゲストのログイン（仕様書 第23.3.2節）。 */
  demoLogin: async (loginId: string, password: string) => {
    const res = await call<{ csrfToken: string }>('/demo-login', { method: 'POST', body: JSON.stringify({ loginId, password }) });
    csrfToken = res.csrfToken;
  },
  /** 体験版のロボットよけの問題をもらう。 */
  demoChallenge: () => call<DemoChallenge>('/demo-signup/challenge'),
  /** 体験版を自分で申し込む（その場でログインした状態になる）。 */
  demoSignup: async (b: { email: string; agree: boolean; challenge: DemoChallenge & { number: number } }) => {
    const res = await call<DemoSignupResult & { csrfToken: string | null }>('/demo-signup', { method: 'POST', body: JSON.stringify(b) });
    csrfToken = res.csrfToken;
    return { loginId: res.loginId, password: res.password, expiresAt: res.expiresAt } as DemoSignupResult;
  },
  /** 体験版の利用規約に同意する。 */
  acceptDemoTerms: () => call<{ ok: true }>('/me/demo/terms', { method: 'POST' }),
  logout: async () => {
    await call('/auth/logout', { method: 'POST' });
    csrfToken = null;
  },
  /** お知らせ（新しい順に 1 ページ。`offset` で古いページ。`total`・`unread` はすべての数。仕様書 第6.5.5節）。 */
  notifications: (offset = 0) => call<{ items: Notification[]; unread: number; total: number; offset: number; pageSize: number }>(`/notifications${offset > 0 ? `?offset=${offset}` : ''}`),
  mySettings: () => call<UserSettings>('/me/settings'),
  saveMySettings: <K extends keyof UserSettings>(section: K, value: UserSettings[K]) =>
    call(`/me/settings/${section}`, { method: 'PUT', body: JSON.stringify(value) }),
  /**
   * 声を試す（仕様書 第10.5.8節）。画面に入っている秘書の設定（保存の前でもよい）で、秘書に名乗らせる。
   * 声は PCM を base64 にしたもの。鳴らしたら捨てる。
   */
  voiceTest: (secretary: UserSettings['secretary']) =>
    call<{ text: string; audio: string; sampleRate: number; notes: string[] }>('/me/voice-test', { method: 'POST', body: JSON.stringify(secretary) }),
  /** 自分の記憶から、秘書が会社の知識にしたものの履歴（仕様書 第6.5.4節）。 */
  myPromotions: () => call<{ items: PromotionView[] }>('/me/promotions'),
  /**
   * ファイルを上げる（帳票のロゴなど）。
   *
   * @remarks 受け付ける形式と大きさはサーバーが確かめる（仕様書 第9.4.1節）。
   */
  /** ファイルの名前などを引く（本人が上げたもの・判断のために見られるものだけ）。 */
  fileMeta: (id: string) => call<{ id: string; name: string; kind: string; size: number }>(`/files/${encodeURIComponent(id)}`),
  /** 秘書に渡すドライブのファイルを選ぶ画面の材料（第10.10.8節）。見本の会社は見本のドライブの一覧。 */
  driveFilePicker: () => call<{ kind: 'google'; apiKey: string; appId: string; accessToken: string } | { kind: 'mock'; items: { id: string; name: string }[] }>('/files/drive-picker'),
  /** 本人がドライブで選んだファイルを受け取る（手元から渡したファイルと同じ置き場に入る）。 */
  fileFromDrive: (fileId: string) => call<{ id: string; name: string }>('/files/from-drive', { method: 'POST', body: JSON.stringify({ fileId }) }),
  /**
   * ローカルの形の機械の管理者（仕様書 第8.6.3節）。ID・合言葉・確認コードで入り、「機械」の口だけを使う。業務の口には入れない。
   */
  machineAdmin: {
    ...machineFns('/machine-admin/machine'),
    /** ログイン。成功したら CSRF の印を持つ。 */
    login: async (id: string, password: string, code: string) => {
      const s = await call<MachineAdminSession>('/machine-admin/login', { method: 'POST', body: JSON.stringify({ id, password, code }) });
      csrfToken = s.csrfToken;
      return s;
    },
    /** いまのログイン状態。ログインしていなければ ApiError（`needsLogin`）。 */
    me: async () => {
      const s = await call<MachineAdminSession>('/machine-admin/me');
      csrfToken = s.csrfToken;
      return s;
    },
    logout: async () => {
      await call<{ ok: true }>('/machine-admin/logout', { method: 'POST', body: '{}' });
      csrfToken = null;
    },
  },
  /** 秘書のメモ（仕様書 第10.17節）。本人のメモだけを扱う。 */
  /** 画面の報告の書き出し（仕様書 第52章）。 */
  exports: {
    options: (kind: ExportSourceKind, id: string) => call<ExportOptionsView>(`/exports/options?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`),
    run: exportReport,
    picker: () => call<{ kind: 'google'; apiKey: string; appId: string; accessToken: string } | { kind: 'mock'; items: { id: string; name: string }[] }>('/exports/picker'),
  },
  memos: {
    /** 本人のメモ（期限を過ぎたもの・今日・近いうち・時刻の無いもの・最近済んだもの）と、録れるか。 */
    list: () => call<MemoListView>('/memos'),
    /** 打ったメモを残す（秘書が時刻を読み取る）。 */
    add: (text: string) => call<{ memo: MemoView }>('/memos', { method: 'POST', body: JSON.stringify({ text }) }),
    /** 声のメモ（16 kHz・モノラル・16 ビットの PCM）を文字にして残す。録音は残らない。 */
    addAudio: (pcm: Blob) => sendRaw<{ memo: MemoView; heard: string }>('POST', '/memos/audio', pcm),
    /** 済み・やめる・戻す・あとで（`minutes` 分後。省けば 30 分後）。 */
    act: (id: string, action: 'done' | 'cancel' | 'reopen' | 'snooze', minutes?: number) =>
      call<{ memo: MemoView }>(`/memos/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(minutes ? { minutes } : {}) }),
  },
  /** その場で録る録音（仕様書 第9.4.5.1節）。途中の録音は本人だけが扱う。 */
  recordings: {
    /** 本人の途中の録音。無ければ `null`。 */
    current: () => call<{ recording: LiveRecordingView | null }>('/files/recordings/current'),
    /** 録り始める。途中の録音があれば、それを返す（`resumed: true`）。録音を受け取れない会社では断られる（422）。 */
    start: () => call<{ recording: LiveRecordingView; resumed: boolean }>('/files/recordings', { method: 'POST', body: '{}' }),
    /** 欠片（16 kHz・モノラル・16 ビットの PCM）を送る。同じ番号は置き換わる。 */
    putPart: (id: string, seq: number, pcm: Blob) => sendRaw<{ recording: LiveRecordingView }>('PUT', `/files/recordings/${encodeURIComponent(id)}/parts/${seq}`, pcm),
    /** 止めて 1 つの WAV のファイルにする。 */
    finish: (id: string, meta: { meeting?: boolean } = {}) =>
      call<{ id: string; name: string }>(`/files/recordings/${encodeURIComponent(id)}/finish`, { method: 'POST', body: JSON.stringify(meta) }),
    /** いま行われている会議の予定（第9.4.5.2節）。無い・読めないときは `null`。 */
    meeting: () => call<{ meeting: OngoingMeetingView | null }>('/files/recordings/meeting'),
    /** 途中の録音を消す。 */
    discard: (id: string) => call<{ ok: true }>(`/files/recordings/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  uploadFile: async (file: File, onProgress?: (sent: number) => void): Promise<{ id: string; name: string }> => {
    const form = new FormData();
    form.append('file', file);
    // 録音のような大きなファイルは、送った割合を出す（第9.4.5節）。fetch は送る進み具合を返さないため XHR で送る
    if (onProgress) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/v1/files');
        xhr.withCredentials = true;
        if (devTenant) xhr.setRequestHeader('x-tenant', devTenant);
        if (csrfToken) xhr.setRequestHeader('x-csrf-token', csrfToken);
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
        xhr.onload = () => {
          let body: { error?: string; id?: string; name?: string } = {};
          try { body = JSON.parse(xhr.responseText) as typeof body; } catch { body = { error: '通信に失敗しました' }; }
          if (xhr.status >= 200 && xhr.status < 300) resolve(body as { id: string; name: string });
          else reject(new ApiError(body.error ?? `エラー (${xhr.status})`, xhr.status, false));
        };
        xhr.onerror = () => reject(new ApiError('通信に失敗しました', 0, false));
        xhr.send(form);
      });
    }
    const res = await fetch('/v1/files', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        ...(devTenant ? { 'x-tenant': devTenant } : {}),
        ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
      },
      body: form,
    });
    const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
    if (!res.ok) throw new ApiError(body.error ?? `エラー (${res.status})`, res.status, false);
    return body as { id: string; name: string };
  },
  /** 名刺管理（内蔵の拡張。仕様書 第27章）。 */
  cards: {
    /** 一覧と検索。本人の読み取り中・読み取れなかった名刺と、進み具合も返る（第27.8節）。 */
    list: (q: { q?: string; scope?: 'all' | ContactScope; trash?: boolean; from?: string; to?: string; offset?: number; unresolvedOffset?: number } = {}) => {
      const p = new URLSearchParams();
      if (q.q) p.set('q', q.q);
      if (q.scope && q.scope !== 'all') p.set('scope', q.scope);
      if (q.trash) p.set('trash', '1');
      // 交換した日の範囲（まとめてのメールの宛先を探す。第27.9.1節）
      if (q.from) p.set('from', q.from);
      if (q.to) p.set('to', q.to);
      // ページ（100 件ずつ。第6.8節 原則 u14）
      if (q.offset) p.set('offset', String(q.offset));
      // 読み取れなかった名刺のページ（50 件ずつ）
      if (q.unresolvedOffset) p.set('unresolvedOffset', String(q.unresolvedOffset));
      return call<CardList>(`/cards?${p.toString()}`);
    },
    /** まとめてのメール（仕様書 第27.9.1節）。下書きは作った本人だけが見られる。 */
    bulk: {
      create: (d: { contactIds: string[]; subject: string; body: string }) =>
        call<{ id: string }>('/cards/bulk-mails', { method: 'POST', body: JSON.stringify(d) }),
      get: (id: string) => call<BulkMailPreview>(`/cards/bulk-mails/${encodeURIComponent(id)}`),
      update: (id: string, d: { contactIds?: string[]; subject?: string; body?: string }) =>
        call<{ ok: true }>(`/cards/bulk-mails/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(d) }),
      remove: (id: string) => call<{ ok: true }>(`/cards/bulk-mails/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      /** 承認へ進める（業務「まとめてのメール」を始め、本人の承認を待つ）。 */
      submit: (id: string) => call<{ runId: string }>(`/cards/bulk-mails/${encodeURIComponent(id)}/submit`, { method: 'POST', body: JSON.stringify({}) }),
    },
    /**
     * 名刺のファイルを渡す（第27.4節）。読み取りは後ろで進むため、受け付けだけを待つ。
     *
     * @param backOf ファイルごとに、組にする表のファイルの番号（撮るときの「裏も撮る」）。表なら `null`
     */
    upload: async (files: File[], opts: { scope?: ContactScope; backOf?: (number | null)[] } = {}): Promise<CardAccept> => {
      const form = new FormData();
      for (const f of files) form.append('file', f);
      if (opts.backOf) form.append('backOf', JSON.stringify(opts.backOf));
      if (opts.scope) form.append('scope', opts.scope);
      const res = await fetch('/v1/cards', {
        method: 'POST', credentials: 'same-origin', body: form,
        headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
      });
      const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
      if (!res.ok && !(body as CardAccept).rejected) throw new ApiError(body.error ?? `エラー (${res.status})`, res.status, false);
      return body as CardAccept;
    },
    /** 表（CSV・Excel）から名刺を取り込む（仕様書 第27.4節）。1 行を 1 枚として、その場で登録する。 */
    importTable: (file: File, scope?: ContactScope) => {
      const form = new FormData();
      form.append('file', file);
      if (scope) form.append('scope', scope);
      return postForm<CardTableImport>('/cards/import', form);
    },
    /** 会社で共有の名刺を CSV・Excel で書き出す（管理者だけ。仕様書 第27.10節）。 */
    exportTable: async (format: 'csv' | 'xlsx') => {
      const blob = await fetchBlob(`/cards/export?format=${format}`);
      if (!blob) throw new ApiError('書き出せませんでした', 404);
      saveBlob(blob, `business-cards-${new Date().toISOString().slice(0, 10)}.${format}`);
    },
    get: (id: string) => call<CardDetail>(`/cards/${encodeURIComponent(id)}`),
    /** 項目とメモをその場で直す。 */
    /** 後から裏を足す（連絡先の最新の名刺の裏にして読み取る。第27.5.1節）。 */
    addBack: (id: string, file: File) => {
      const form = new FormData();
      form.append('file', file);
      return postForm<{ ok: true }>(`/cards/${encodeURIComponent(id)}/back`, form);
    },
    /** 名刺の裏を外す（組を間違えたとき）。 */
    detachBack: (cardId: string) => call<{ ok: true }>(`/cards/card/${encodeURIComponent(cardId)}/detach-back`, { method: 'POST', body: '{}' }),
    /** 表の見つからなかった裏の名刺を、選んだ連絡先の名刺の裏にする。 */
    attachBack: (cardId: string, contactId: string) => call<{ ok: true }>(`/cards/card/${encodeURIComponent(cardId)}/attach`, { method: 'POST', body: JSON.stringify({ contactId }) }),
    update: (id: string, patch: Partial<CardFields> & { note?: string; english?: Partial<CardEnglish> }) =>
      call<{ ok: true }>(`/cards/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    setScope: (id: string, scope: ContactScope) =>
      call<{ ok: true }>(`/cards/${encodeURIComponent(id)}/scope`, { method: 'PUT', body: JSON.stringify({ scope }) }),
    /** メールの署名から新しくした記録を戻す（仕様書 第27.6.1節）。 */
    revertChange: (id: string, changeId: string) =>
      call<{ ok: true }>(`/cards/${encodeURIComponent(id)}/changes/${encodeURIComponent(changeId)}/revert`, { method: 'POST' }),
    split: (id: string, cardId: string) =>
      call<{ contactId: string }>(`/cards/${encodeURIComponent(id)}/split`, { method: 'POST', body: JSON.stringify({ cardId }) }),
    trash: (id: string) => call<{ ok: true }>(`/cards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    restore: (id: string) => call<{ ok: true }>(`/cards/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
    purge: (id: string) => call<{ ok: true }>(`/cards/${encodeURIComponent(id)}/purge`, { method: 'DELETE' }),
    /** 受け取った日を直す（受け取った本人だけ。第27.3節）。 */
    setReceivedOn: (cardId: string, receivedOn: string) =>
      call<{ ok: true }>(`/cards/card/${encodeURIComponent(cardId)}/received`, { method: 'PUT', body: JSON.stringify({ receivedOn }) }),
    dismiss: (cardId: string) => call<{ ok: true }>(`/cards/card/${encodeURIComponent(cardId)}`, { method: 'DELETE' }),
    /** 名刺交換のお礼のメールの件名と本文（第27.8節）。送らない。 */
    mailDraft: (id: string) => call<{ to: string; subject: string; body: string }>(`/cards/${encodeURIComponent(id)}/mail-draft`, { method: 'POST' }),
    /** 会った日の本人の予定（保存しない。第27.8節）。 */
    meetings: (id: string) => call<CardMeetings>(`/cards/${encodeURIComponent(id)}/meetings`),
    /**
     * 名刺の画像を読む。画面では `URL.createObjectURL` で出す（ログインと会社の指定をそのまま使うため）。
     *
     * @returns 画像。見られなければ `null`
     */
    image: (cardId: string, side: 'front' | 'back') => fetchBlob(`/cards/card/${encodeURIComponent(cardId)}/${side}`),
    /** 本人の Google の連絡先へのつなぎの状態（第27.15節）。名刺管理を使えなければ 403。 */
    google: () => call<CardsGoogle>('/cards/google'),
    /** 自分が取り込んだ名刺を自動で Google の連絡先に入れるか。 */
    setGoogleAuto: (auto: boolean) => call<{ ok: true }>('/cards/google', { method: 'PUT', body: JSON.stringify({ auto }) }),
    /** 名刺を Google の連絡先に入れる。許可が無ければ 409（`body.needsConsent`）。 */
    pushGoogle: (contactIds: string[]) => call<CardsGooglePush>('/cards/google/push', { method: 'POST', body: JSON.stringify({ contactIds }) }),
    /** Google の連絡先から外す（M2Office の名刺は消さない）。 */
    removeGoogle: (id: string) => call<{ ok: true }>(`/cards/${encodeURIComponent(id)}/google`, { method: 'DELETE' }),
    /** vCard を保存する（1 件）。 */
    downloadVCard: async (id: string, name: string) => {
      const blob = await fetchBlob(`/cards/${encodeURIComponent(id)}/vcard`);
      if (!blob) throw new ApiError('書き出せませんでした', 404);
      saveBlob(blob, `${name || 'contact'}.vcf`);
    },
  },
  /** 在庫管理（内蔵の拡張。仕様書 第29章）。 */
  /** 問い合わせの記録（内蔵の拡張。仕様書 第33章）。 */
  inquiries: {
    /** サイトのチャットの履歴（第51.7.2節）。`started` はチャットを一度でも始めたか。 */
    chat: (filter: 'all' | 'unanswered' | 'unresolved' = 'all', before: string | null = null) => {
      const p = new URLSearchParams({ filter });
      if (before) p.set('before', before);
      return call<SiteChatHistoryView>(`/inquiries/chat?${p}`);
    },
    /** サイトのチャットの会話 1 つ（伏せた形）。 */
    chatConversation: (id: string) => call<SiteChatConversationView>(`/inquiries/chat/${encodeURIComponent(id)}`),
    /** サイトのチャットの会話を問い合わせとして残す（第51.13.1節）。同じ会話は 1 件だけ（2 度目は前の問い合わせ）。 */
    chatToInquiry: (id: string) => call<{ inquiryId: string; created: boolean }>(`/inquiries/chat/${encodeURIComponent(id)}/inquiry`, { method: 'POST' }),
    /** 一覧と、絞り込みの選択肢（分類と担当。第33.21節）。`assignee` は `me` か利用者の ID。 */
    list: (q: { status?: 'open' | 'all'; q?: string; contactId?: string; channel?: string; category?: string; assignee?: string; offset?: number } = {}) => {
      const p = new URLSearchParams();
      if (q.status) p.set('status', q.status);
      if (q.q) p.set('q', q.q);
      if (q.contactId) p.set('contactId', q.contactId);
      if (q.channel) p.set('channel', q.channel);
      if (q.category) p.set('category', q.category);
      if (q.assignee) p.set('assignee', q.assignee);
      // ページ（50 件ずつ。仕様書 第6.8節 原則 u14）
      if (q.offset) p.set('offset', String(q.offset));
      return call<{ items: Inquiry[]; total: number; facets: { categories: string[]; assignees: { id: string; name: string }[] } }>(`/inquiries${p.size ? `?${p}` : ''}`);
    },
    /** 本人から求められたときにまとめて削除する、同じ人の問い合わせと連絡先の数（管理者だけ）。 */
    person: (id: string) => call<{ inquiries: Inquiry[]; contacts: number }>(`/inquiries/${encodeURIComponent(id)}/person`),
    /** 同じ人の問い合わせと、問い合わせから作った連絡先をまとめて削除する（管理者だけ）。 */
    erasePerson: (id: string) => call<{ inquiries: number; contacts: number; keptContacts: number }>(`/inquiries/${encodeURIComponent(id)}/person`, { method: 'DELETE' }),
    /** 1 行の欄に書いた文から残す。続きなら同じ問い合わせに足す。どの続きか決まらなければ候補が返る。 */
    record: (text: string) => call<InquiryRecorded>('/inquiries', { method: 'POST', body: JSON.stringify({ text }) }),
    get: (id: string) => call<InquiryDetail>(`/inquiries/${encodeURIComponent(id)}`),
    /** 1 件の画面から続きを足す。 */
    append: (id: string, text: string) => call<InquiryRecorded>(`/inquiries/${encodeURIComponent(id)}/events`, { method: 'POST', body: JSON.stringify({ text }) }),
    update: (id: string, patch: Partial<{ from: Partial<InquiryParty>; channel: string; category: string; summary: string; source: string; temperature: string; status: string }>) =>
      call<{ ok: true }>(`/inquiries/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    addTask: (id: string, task: { what: string; due: string | null }) =>
      call<{ ok: true }>(`/inquiries/${encodeURIComponent(id)}/tasks`, { method: 'POST', body: JSON.stringify(task) }),
    updateTask: (taskId: string, patch: Partial<{ what: string; due: string | null; done: boolean }>) =>
      call<{ ok: true }>(`/inquiries/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    remove: (id: string) => call<{ ok: true }>(`/inquiries/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 会話の履歴 1 つを、別の問い合わせに分ける。 */
    split: (eventId: string) => call<{ id: string }>(`/inquiries/events/${encodeURIComponent(eventId)}/split`, { method: 'POST', body: '{}' }),
    /** 窓口のアカウントの新しいメールを今すぐ読む（30 秒に 1 回まで）。 */
    checkMail: () => call<{ created: number; appended: number; skipped: number; sent: number; throttled?: boolean }>('/inquiries/mail/check', { method: 'POST', body: '{}' }),
    /** 窓口のアカウントのメールのうち、問い合わせでないと見分けたもの。 */
    skipped: (offset = 0) => call<{ items: InquiryMailSkipped[]; total: number }>(`/inquiries/mail/skipped${offset > 0 ? `?offset=${offset}` : ''}`),
    /** 問い合わせでないとしたメールを、問い合わせにする。 */
    promote: (messageId: string) => call<{ id: string }>(`/inquiries/mail/${encodeURIComponent(messageId)}/promote`, { method: 'POST', body: '{}' }),
    /** 会話の履歴のメールの中身（窓口のアカウントから読む）。 */
    mail: (eventId: string) => call<{ from: string; to: string[]; subject: string; date: string; body: string }>(`/inquiries/events/${encodeURIComponent(eventId)}/mail`),
    /** 返事の下書きを書いてもらう（下書きがあれば書き直す）。 */
    draftReply: (id: string, instruction = '') => call<{ reply: InquiryReply }>(`/inquiries/${encodeURIComponent(id)}/replies`, { method: 'POST', body: JSON.stringify({ instruction }) }),
    updateReply: (replyId: string, patch: Partial<{ to: string; subject: string; body: string }>) =>
      call<{ ok: true }>(`/inquiries/replies/${encodeURIComponent(replyId)}`, { method: 'PUT', body: JSON.stringify(patch) }),
    deleteReply: (replyId: string) => call<{ ok: true }>(`/inquiries/replies/${encodeURIComponent(replyId)}`, { method: 'DELETE' }),
    /** 返事を承認へ進める（承認の後に窓口のアカウントから送る）。 */
    submitReply: (replyId: string) => call<{ runId: string }>(`/inquiries/replies/${encodeURIComponent(replyId)}/submit`, { method: 'POST', body: '{}' }),
    /** よくある質問の話題（誰が聞いたかは返さない）。 */
    faq: () => call<{ topics: InquiryFaqTopic[] }>('/inquiries/faq'),
    /** 月の振り返り（無ければ先月）。 */
    review: (month?: string) => call<{ stats: InquiryMonthStats; text: string }>(`/inquiries/review${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  },
  /** Webの分析（内蔵の拡張。仕様書 第34章）。 */
  webReview: {
    /** 状態（始める前の手伝い）といちばん新しい便りと、便りの一覧。 */
    overview: () => call<{ status: WebReviewStatus; latest: WebReviewReport | null; events: WebReviewEvent[]; reports: WebReviewReportBrief[]; admin: boolean; findings: WebReviewFinding[]; checkedAt: string | null; checkRequested: boolean; agency: { email: string; name: string } | null }>('/web-review'),
    /** 依頼文を制作会社に送る業務を始める（承認の後に送る。第34.21節）。 */
    sendRequest: (findingId: string, to?: string) => call<{ runId: string }>(`/web-review/findings/${encodeURIComponent(findingId)}/send`, { method: 'POST', body: JSON.stringify(to ? { to } : {}) }),
    report: (month: string) => call<{ report: WebReviewReport; events: WebReviewEvent[] }>(`/web-review/reports/${encodeURIComponent(month)}`),
    /** 直すべき所の状態を変える（見た・済んだ・見送り。第34.19節）。 */
    setFinding: (id: string, status: WebReviewFindingStatus) =>
      call<{ ok: true }>(`/web-review/findings/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
    /** 今すぐチェック（管理者。ワーカーが次の見回りで探す）。 */
    check: () => call<{ ok: true }>('/web-review/check', { method: 'POST', body: '{}' }),
  },
  /** お知らせの作成（内蔵の拡張。仕様書 第35章）。 */
  /** 契約の管理（内蔵の拡張。仕様書 第38章）。 */
  contracts: {
    /** 一覧（期限の近い順）の `offset` から 1 ページ分と、すべての数（第6.8節 原則 u14）、契約書の置き場をつないでいるか。 */
    list: (q: { status?: string; kind?: string; owner?: string; q?: string; offset?: number } = {}) => {
      const p = new URLSearchParams(Object.entries(q).filter(([, v]) => !!v).map(([k, v]) => [k, String(v)]));
      return call<{ items: Contract[]; total: number; storage: { folderName: string } | null }>(`/contracts${p.size ? `?${p}` : ''}`);
    },
    get: (id: string) => call<{ contract: Contract }>(`/contracts/${encodeURIComponent(id)}`),
    /** 手で入れる。 */
    create: (input: Record<string, unknown>) => call<{ contract: Contract }>('/contracts', { method: 'POST', body: JSON.stringify(input) }),
    /** 契約書（上げたファイルか、契約書チェックの実行）から入れる。 */
    importFrom: (src: { fileId: string } | { runId: string }) =>
      call<{ contract: Contract; linkedTo: string | null; fileNote: string | null }>('/contracts/import', { method: 'POST', body: JSON.stringify(src) }),
    update: (id: string, patch: Record<string, unknown>) => call<{ contract: Contract }>(`/contracts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    remove: (id: string) => call<{ ok: true }>(`/contracts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 契約書を開く URL（M2Office がドライブから読んで返す）。 */
    fileUrl: (id: string) => `/v1/contracts/${encodeURIComponent(id)}/file`,
    /** 名刺管理の会社と同じ相手の契約（第38.18節）。 */
    byCompany: (name: string) => call<{ items: Contract[] }>(`/contracts/by-company?${new URLSearchParams({ name })}`),
    /** 契約書チェックで見直す（ドライブの契約書でチェックを始める）。 */
    review: (id: string) => call<{ runId: string }>(`/contracts/${encodeURIComponent(id)}/review`, { method: 'POST', body: '{}' }),
  },
  /** 販売の書類と受注（内蔵の拡張。仕様書 第42章）。 */
  sales: {
    /** 受注の `offset` から 1 ページ分と、同じ絞り込みでのすべての数（第6.8節 原則 u14）。 */
    orders: (q: { status?: string; q?: string; from?: string; to?: string; offset?: number } = {}) => {
      const p = new URLSearchParams(Object.entries(q).filter(([, v]) => !!v).map(([k, v]) => [k, String(v)]));
      return call<{ items: SalesOrder[]; total: number }>(`/sales/orders${p.size ? `?${p}` : ''}`);
    },
    order: (id: string) => call<{ order: SalesOrder; documents: SalesDocument[] }>(`/sales/orders/${encodeURIComponent(id)}`),
    /** 注文書（上げたファイル）か見積書から受注にする。同じ注文があれば `duplicate: true`。 */
    importOrder: (src: { fileId: string } | { quoteNumber: string }) =>
      call<{ order: SalesOrder; duplicate: boolean; linked?: boolean }>('/sales/orders/import', { method: 'POST', body: JSON.stringify(src) }),
    /** 手で入れる（電話などで受けた注文）。同じ注文があれば `duplicate: true`。 */
    recordOrder: (input: Record<string, unknown>) =>
      call<{ order: SalesOrder; duplicate: boolean }>('/sales/orders', { method: 'POST', body: JSON.stringify(input) }),
    /** 手で入れるときの候補（取引先と、その取引先の前の品目）。 */
    suggestions: (party = '') => call<SalesSuggestions>(`/sales/suggestions${party ? `?${new URLSearchParams({ party })}` : ''}`),
    updateOrder: (id: string, patch: Record<string, unknown>) =>
      call<{ order: SalesOrder; documents: SalesDocument[] }>(`/sales/orders/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    cancelOrder: (id: string, reason: string) =>
      call<{ order: SalesOrder; documents: SalesDocument[] }>(`/sales/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),
    removeOrder: (id: string) => call<{ ok: true }>(`/sales/orders/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 取り込んだ元の注文書を開く URL。 */
    orderFileUrl: (id: string) => `/v1/sales/orders/${encodeURIComponent(id)}/file`,
    /** 受注から注文請書を作る（第42.13.5節）。 */
    acknowledge: (orderId: string) => call<SalesCreated>(`/sales/orders/${encodeURIComponent(orderId)}/acknowledgement`, { method: 'POST', body: '{}' }),
    /** 受注につなぐ見積書を直す（外すなら `null`。第42.14.4節）。 */
    relinkQuote: (orderId: string, quoteId: string | null) =>
      call<{ order: SalesOrder; documents: SalesDocument[] }>(`/sales/orders/${encodeURIComponent(orderId)}/quote`, { method: 'PATCH', body: JSON.stringify({ quoteId }) }),
    /** 受注の品目の在庫のつながりを直す（外すなら `itemId: null`。第42.13.4節）。 */
    relinkStock: (orderId: string, index: number, itemId: string | null) =>
      call<{ order: SalesOrder; documents: SalesDocument[] }>(`/sales/orders/${encodeURIComponent(orderId)}/stock`, { method: 'PATCH', body: JSON.stringify({ index, itemId }) }),
    /** つなげる在庫の品目（在庫管理を使える人だけ。使えなければ空）。 */
    stockItems: () => call<{ items: { id: string; name: string; sku: string; unit: string; available: number }[] }>('/sales/stock-items'),
    /** 受注の残りの数で納品書を作る。 */
    deliver: (orderId: string) => call<SalesCreated>(`/sales/orders/${encodeURIComponent(orderId)}/delivery`, { method: 'POST', body: '{}' }),
    /** 書類の `offset` から 1 ページ分と、同じ絞り込みでのすべての数（第6.8節 原則 u14）。 */
    documents: (q: { kind?: string; status?: string; party?: string; from?: string; to?: string; min?: string; max?: string; unbilled?: string; offset?: number } = {}) => {
      const p = new URLSearchParams(Object.entries(q).filter(([, v]) => !!v).map(([k, v]) => [k, String(v)]));
      return call<{ items: SalesDocument[]; total: number }>(`/sales/documents${p.size ? `?${p}` : ''}`);
    },
    document: (id: string) => call<SalesDocDetail>(`/sales/documents/${encodeURIComponent(id)}`),
    /** 納品書をまとめて請求書の下書きを作る。 */
    invoice: (deliveryIds: string[]) => call<SalesCreated>('/sales/documents/invoice', { method: 'POST', body: JSON.stringify({ deliveryIds }) }),
    /** 下書きを発行する（本人が押す）。 */
    issue: (id: string) => call<{ doc: SalesDocument }>(`/sales/documents/${encodeURIComponent(id)}/issue`, { method: 'POST', body: '{}' }),
    cancel: (id: string, reason: string) => call<SalesDocDetail>(`/sales/documents/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),
    remove: (id: string) => call<{ ok: true }>(`/sales/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 消費税の税率の表（読むだけ。直すのは運営のマスター管理画面。第15.1.1.1節）。 */
    taxRates: () => call<{ rows: TaxRateEntry[] }>('/tax-rates'),
    /** PDF を開く URL。 */
    pdfUrl: (id: string, download = false) => `/v1/sales/documents/${encodeURIComponent(id)}/pdf${download ? '?download=1' : ''}`,
  },
  /** 見積書（仕様書 第42.14節）。作る・再見積は業務「見積書の作成」に頼む。 */
  quotes: {
    /** 作った見積書（新しい版だけ）の `offset` から 1 ページ分と、すべての数（第6.8節 原則 u14）。`orders` は受注にできるか（販売の書類と受注を使えるか）。 */
    list: (q: { party?: string; state?: string; offset?: number } = {}) => {
      const p = new URLSearchParams(Object.entries(q).filter(([, v]) => !!v).map(([k, v]) => [k, String(v)]));
      return call<{ items: SalesDocument[]; total: number; orders: boolean }>(`/quotes${p.size ? `?${p}` : ''}`);
    },
    get: (id: string) => call<SalesDocDetail>(`/quotes/${encodeURIComponent(id)}`),
    lost: (id: string, reason: string) => call<SalesDocDetail>(`/quotes/${encodeURIComponent(id)}/lost`, { method: 'POST', body: JSON.stringify({ reason }) }),
    cancel: (id: string, reason: string) => call<SalesDocDetail>(`/quotes/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),
    /** 受注にする（同じ見積書からの受注があれば `duplicate: true`）。 */
    toOrder: (id: string) => call<{ order: SalesOrder; duplicate: boolean }>(`/quotes/${encodeURIComponent(id)}/order`, { method: 'POST', body: '{}' }),
    pdfUrl: (id: string, download = false) => `/v1/quotes/${encodeURIComponent(id)}/pdf${download ? '?download=1' : ''}`,
  },
  /** 宣言で作る拡張機能の表と記録（仕様書 第50章）。 */
  extensionApps: {
    list: () => call<{ apps: ExtApp[] }>('/extension-apps'),
    own: () => call<{ extensions: OwnExtension[] }>('/extension-apps/own'),
    people: () => call<{ items: { id: string; name: string }[] }>('/extension-apps/people'),
    share: (ext: string, to: 'all' | 'me') => call<{ ok: true; scope: 'all' | 'me' }>(`/extension-apps/${encodeURIComponent(ext)}/share`, { method: 'POST', body: JSON.stringify({ to }) }),
    /** 閉じた箱の計算の囲いの文書の道（`<iframe sandbox="allow-scripts">` の src）。 */
    calcFrameUrl: (ext: string, calc: string) => `/v1/extension-apps/${encodeURIComponent(ext)}/calcs/${encodeURIComponent(calc)}/frame`,
    /** 箱に入れた画面の囲いの文書の道（`<iframe sandbox="allow-scripts">` の src。仕様書 第54.6.1節）。 */
    viewFrameUrl: (ext: string, view: string) => `/v1/extension-apps/${encodeURIComponent(ext)}/views/${encodeURIComponent(view)}/frame`,
    /** 箱に入れた画面に渡す記録（宣言した表の、見てよいものだけ）。 */
    viewData: (ext: string, view: string) => call<{ hash: string; tables: Record<string, unknown> }>(`/extension-apps/${encodeURIComponent(ext)}/views/${encodeURIComponent(view)}/data`),
    /** 箱に入れた画面から頼まれた操作を行う。 */
    viewAction: (ext: string, view: string, action: string, body: { values: Record<string, unknown>; recordId: string | null }) =>
      call<{ ok: true; recordId: string }>(`/extension-apps/${encodeURIComponent(ext)}/views/${encodeURIComponent(view)}/actions/${encodeURIComponent(action)}`, { method: 'POST', body: JSON.stringify(body) }),
    /** 見本を通した結果を残す（仕様書 第50.19.8節）。 */
    calcCheck: (ext: string, calc: string, body: { version: string; hash: string; passed: boolean; failures: ExtCalcFailure[] }) =>
      call<{ recorded: boolean; revising?: boolean }>(`/extension-apps/${encodeURIComponent(ext)}/calcs/${encodeURIComponent(calc)}/checks`, { method: 'POST', body: JSON.stringify(body) }),
    rollback: (ext: string, version: string) => call<{ ok: true; version: string; summary: string; changes: string[] }>(`/extension-apps/${encodeURIComponent(ext)}/rollback`, { method: 'POST', body: JSON.stringify({ version }) }),
    /** 画面で直すために、自社のクルーのいまの版のファイルを読む（仕様書 第54.8.2節）。 */
    files: (ext: string) => call<CrewFilesView>(`/extension-apps/${encodeURIComponent(ext)}/files`),
    /** 確かめだけ（入れない）。消える表・項目と、値のある記録の件数を返す。 */
    checkFiles: (ext: string, base: string, files: Record<string, string>, remove: string[]) =>
      call<{ ok: true; check: true; version: string; removed: string[]; changedFiles: string[]; addedFiles: string[]; removedFiles: string[] }>(`/extension-apps/${encodeURIComponent(ext)}/files`, { method: 'PUT', body: JSON.stringify({ base, files, remove, check: true }) }),
    /** 直した・足したファイルと消すファイルを、新しい版として入れる。開いたときの版と違えば 409。 */
    saveFiles: (ext: string, base: string, files: Record<string, string>, remove: string[]) =>
      call<{ ok: true; version: string; summary: string; changes: string[]; pending: string[] }>(`/extension-apps/${encodeURIComponent(ext)}/files`, { method: 'PUT', body: JSON.stringify({ base, files, remove }) }),
    records: (ext: string, table: string, q: { q?: string; filters?: Record<string, unknown>; sort?: string; dir?: 'asc' | 'desc'; offset?: number; limit?: number; sums?: string[]; deleted?: boolean }) => {
      const p = new URLSearchParams();
      if (q.q) p.set('q', q.q);
      if (q.filters && Object.keys(q.filters).length > 0) p.set('filters', JSON.stringify(q.filters));
      if (q.sort) { p.set('sort', q.sort); p.set('dir', q.dir ?? 'asc'); }
      if (q.offset) p.set('offset', String(q.offset));
      if (q.limit) p.set('limit', String(q.limit));
      if (q.sums?.length) p.set('sums', q.sums.join(','));
      if (q.deleted) p.set('deleted', '1');
      return call<{ records: ExtRecordView[]; total: number; sums: Record<string, number>; problems: string[] }>(`${extBase(ext, table)}/records${p.size ? `?${p}` : ''}`);
    },
    groups: (ext: string, table: string, q: { group: string; by?: 'day' | 'month'; sum?: string; q?: string; filters?: Record<string, unknown> }) => {
      const p = new URLSearchParams({ group: q.group });
      if (q.by) p.set('by', q.by);
      if (q.sum) p.set('sum', q.sum);
      if (q.q) p.set('q', q.q);
      if (q.filters && Object.keys(q.filters).length > 0) p.set('filters', JSON.stringify(q.filters));
      return call<ExtGroups>(`${extBase(ext, table)}/groups?${p}`);
    },
    get: (ext: string, table: string, id: string) => call<{ record: ExtRecordView; referencedBy: { table: string; records: ExtRecordView[] }[] }>(`${extBase(ext, table)}/records/${encodeURIComponent(id)}`),
    create: (ext: string, table: string, values: Record<string, unknown>) => call<{ record: ExtRecordView; notes?: string[] }>(`${extBase(ext, table)}/records`, { method: 'POST', body: JSON.stringify({ values }) }),
    update: (ext: string, table: string, id: string, values: Record<string, unknown>) => call<{ record: ExtRecordView; notes?: string[] }>(`${extBase(ext, table)}/records/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ values }) }),
    remove: (ext: string, table: string, id: string) => call<{ deleted: true }>(`${extBase(ext, table)}/records/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    restore: (ext: string, table: string, id: string) => call<{ restored: true }>(`${extBase(ext, table)}/records/${encodeURIComponent(id)}/restore`, { method: 'POST', body: '{}' }),
    history: (ext: string, table: string, id: string) => call<{ changes: { at: string; by: string; byName: string; action: 'create' | 'update' | 'delete' | 'restore'; before: Record<string, unknown> | null; after: Record<string, unknown> | null }[] }>(`${extBase(ext, table)}/records/${encodeURIComponent(id)}/history`),
    importFile: (ext: string, table: string, file: File) => {
      const form = new FormData();
      form.set('file', file);
      return postForm<{ created: number; skipped: { row: number; problems: string[] }[]; skippedCount: number; columns: { header: string; field: string | null }[] }>(`${extBase(ext, table)}/import`, form);
    },
    exportFile: (ext: string, table: string, format: 'csv' | 'xlsx') => getAndSave(`${extBase(ext, table)}/export?format=${format}`, `${table}.${format}`),
    /** 地図に並べる、位置のある記録（仕様書 第50.19.9節）。検索と絞り込みは一覧と同じ。 */
    places: (ext: string, table: string, q: { field?: string; q?: string; filters?: Record<string, unknown> }) => {
      const p = new URLSearchParams();
      if (q.field) p.set('field', q.field);
      if (q.q) p.set('q', q.q);
      if (q.filters && Object.keys(q.filters).length > 0) p.set('filters', JSON.stringify(q.filters));
      return call<ExtPlaces>(`${extBase(ext, table)}/places${p.size ? `?${p}` : ''}`);
    },
    /**
     * 帳票の PDF を保存させる（記録の票・一覧・ラベル。仕様書 第50.19.9節）。
     *
     * @returns 書体に無いので「〓」に置き換えた字（無ければ空）
     */
    printFile: async (ext: string, table: string, what: { id: string } | { kind: 'list' | 'labels'; q?: string; filters?: Record<string, unknown>; sort?: string; dir?: 'asc' | 'desc' }): Promise<string> => {
      let path: string;
      if ('id' in what) path = `${extBase(ext, table)}/records/${encodeURIComponent(what.id)}/print.pdf`;
      else {
        const p = new URLSearchParams({ kind: what.kind });
        if (what.q) p.set('q', what.q);
        if (what.filters && Object.keys(what.filters).length > 0) p.set('filters', JSON.stringify(what.filters));
        if (what.sort) { p.set('sort', what.sort); p.set('dir', what.dir ?? 'asc'); }
        path = `${extBase(ext, table)}/print.pdf?${p}`;
      }
      const res = await fetch(`/v1${path}`, { credentials: 'same-origin', headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}) } });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
        throw new ApiError(body.error ?? `エラー (${res.status})`, res.status);
      }
      const star = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1];
      let name = `${table}.pdf`;
      try { if (star) name = decodeURIComponent(star); } catch { /* 名前が読めなければ表の鍵にする */ }
      saveBlob(await res.blob(), name);
      try { return decodeURIComponent(res.headers.get('x-m2o-replaced-characters') ?? ''); } catch { return ''; }
    },
    /** スマホのページを開く QR（画像の URL。`URL.createObjectURL`）。作れなければ `null`。 */
    mobileQrUrl: async (ext: string): Promise<string | null> => {
      const blob = await fetchBlob(`/extension-apps/${encodeURIComponent(ext)}/mobile-qr.svg`);
      return blob ? URL.createObjectURL(blob) : null;
    },
    /** スマホのページ: 読んだ値で記録を引く（第50.5.1節）。 */
    scan: (ext: string, table: string, code: string) => call<{ hits: ExtScanHit[] }>(`${extBase(ext, table)}/scan?${new URLSearchParams({ code })}`),
    /** スマホのページ: ボタンを押す。`values` はその場で尋ねた項目。 */
    act: (ext: string, table: string, id: string, index: number, values: Record<string, unknown>) =>
      call<{ table: string; record: ExtRecordView }>(`${extBase(ext, table)}/records/${encodeURIComponent(id)}/actions/${index}`, { method: 'POST', body: JSON.stringify({ values }) }),
  },
  /** 会員とポイント（内蔵の拡張。仕様書 第40章）。 */
  members: {
    list: (q = '') => call<{
      items: Member[]; settings: { visitPoints: number; yenPerPoint: number; expiryDays: number; line: boolean };
      rank: { silver: number | null; gold: number | null; auto: boolean; at: string | null }; admin: boolean;
    }>(`/members${q ? `?${new URLSearchParams({ q })}` : ''}`),
    get: (id: string) => call<{ member: Member; points: MemberPoint[]; candidates: Member[]; cardUrl: string | null }>(`/members/${encodeURIComponent(id)}`),
    /** 店頭で会員を作る。 */
    create: (input: { nickname: string; phone?: string; birthday?: string }) => call<{ member: Member; cardUrl: string }>('/members', { method: 'POST', body: JSON.stringify(input) }),
    update: (id: string, input: { nickname?: string; phone?: string; birthday?: string }) => call<{ ok: true }>(`/members/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    remove: (id: string) => call<{ ok: true }>(`/members/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 店員が読んだ会員証（QR の URL か鍵）から会員と使える特典。 */
    byCard: (code: string) => call<{ member: Member; rewards: (MemberReward & { enough: boolean })[] }>(`/members/card?${new URLSearchParams({ code })}`),
    /** 問い合わせの連絡先と同じ人の会員。 */
    lookup: (q: { phone?: string; inquiryId?: string }) => call<{ member: Member | null }>(`/members/lookup?${new URLSearchParams(Object.entries(q).filter(([, v]) => !!v) as [string, string][])}`),
    visit: (id: string) => call<{ member: Member; points: number }>(`/members/${encodeURIComponent(id)}/visit`, { method: 'POST', body: '{}' }),
    purchase: (id: string, amount: number) => call<{ member: Member; points: number }>(`/members/${encodeURIComponent(id)}/purchase`, { method: 'POST', body: JSON.stringify({ amount }) }),
    useReward: (id: string, rewardId: string) => call<{ member: Member; points: number }>(`/members/${encodeURIComponent(id)}/reward`, { method: 'POST', body: JSON.stringify({ rewardId }) }),
    adjust: (id: string, points: number, note: string) => call<{ member: Member; points: number }>(`/members/${encodeURIComponent(id)}/adjust`, { method: 'POST', body: JSON.stringify({ points, note }) }),
    merge: (id: string, into: string) => call<{ ok: true }>(`/members/${encodeURIComponent(id)}/merge`, { method: 'POST', body: JSON.stringify({ into }) }),
    undo: (pointId: string) => call<{ ok: true }>(`/members/points/${encodeURIComponent(pointId)}/undo`, { method: 'POST', body: '{}' }),
    rewards: () => call<{ items: MemberReward[] }>('/members/rewards'),
    createReward: (input: { name: string; points: number; birthdayOnly?: boolean; minRank?: MemberRank }) => call<{ reward: MemberReward }>('/members/rewards', { method: 'POST', body: JSON.stringify(input) }),
    updateReward: (id: string, patch: Record<string, unknown>) => call<{ ok: true }>(`/members/rewards/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    /** 会員への LINE の知らせの `offset` から 1 ページ分とすべての数（第6.8節 原則 u14）、宛先ごとの LINE でつながっている会員の数（第40.18節）。 */
    messages: (offset = 0) => call<{ items: MemberMessage[]; total: number; counts: Record<MemberAudience, number> }>(`/members/messages${offset > 0 ? `?offset=${offset}` : ''}`),
    /** 知らせを用意して承認へ進める（管理者だけ。送るのは承認の後）。 */
    prepareMessage: (input: { audience: MemberAudience; text: string }) => call<{ message: MemberMessage }>('/members/messages', { method: 'POST', body: JSON.stringify(input) }),
    qrUrl: (id: string) => `/v1/members/${encodeURIComponent(id)}/qr.svg`,
    cardPdfUrl: (id: string) => `/v1/members/${encodeURIComponent(id)}/card.pdf`,
    /** 来店のポイント・購入の率・有効期限・LINE の会員証を直す（管理者だけ）。 */
    saveSettings: (input: Partial<MemberSettings>) => call<{ ok: true }>('/admin/extensions/members/settings', { method: 'PUT', body: JSON.stringify(input) }),
  },
  /** サイトの更新（内蔵の拡張。仕様書 第45章）。直し案は秘書に頼んで作る。 */
  siteUpdates: {
    /** 直しの記録（新しい順）の `offset` から 1 ページ分と、すべての数（第6.8節 原則 u14）。 */
    list: (offset = 0) => call<{ items: SiteEditView[]; total: number }>(`/site-updates${offset > 0 ? `?offset=${offset}` : ''}`),
    /** 直しが入れる画像の URL（小さな見本。第45.18.2節）。 */
    imageUrl: (id: string, fileId: string) => `/v1/site-updates/${encodeURIComponent(id)}/images/${encodeURIComponent(fileId)}`,
    /** つないでいるサイト（名前・URL・直すときに使う利用者・直せるか）。 */
    site: () => call<{
      connected: boolean; siteUrl: string | null; name: string | null; description: string | null;
      account: { kind: 'user' | 'company'; username: string; displayName: string | null; roles: string[] } | null;
      missing: string[] | null; problem: string | null; types: { name: string; restBase: string }[];
    }>('/site-updates/site'),
    /** MCP でつないだサイト（仕様書 第47.3節）。`ready` は秘書から使えるか（管理者が役割を見たか）。 */
    mcpSites: () => call<{ items: { id: string; name: string; url: string | null; summary: string; ready: boolean }[]; rest?: boolean }>('/site-updates/mcp-sites'),
    /** 本人の WordPress の接続（第45.16節）。使えない会社・人には 403。 */
    wordpressUser: () => call<WordPressUserView>('/site-updates/wordpress-user'),
    /** 本人の WordPress の利用者をつなぐ。会社のサイトで確かめてから預ける。 */
    connectWordPressUser: (username: string, password: string) =>
      call<WordPressUserView>('/site-updates/wordpress-user', { method: 'PUT', body: JSON.stringify({ username, password }) }),
    /** 本人の WordPress の接続を外す。 */
    disconnectWordPressUser: () => call<{ ok: true }>('/site-updates/wordpress-user', { method: 'DELETE' }),
    /** 元に戻す案を作り、承認へ進める。 */
    revert: (id: string) => call<{ runId: string; edit: SiteEditView }>(`/site-updates/${encodeURIComponent(id)}/revert`, { method: 'POST', body: '{}' }),
  },
  /** 補助金・助成金の案内（内蔵の拡張。仕様書 第39章）。 */
  subsidies: {
    /**
     * 候補を `view`（候補・過ぎたもの・見送ったもの）で分けた `offset` から 1 ページ分とすべての数（第6.8節 原則 u14）と、
     * 調べるのに使った会社のこと・関心・最後に調べた日時・調べているか・相談先の地域の窓口。
     */
    list: (view: 'active' | 'past' | 'skipped' = 'active', offset = 0) => call<{
      items: Subsidy[]; total: number; today: string; profile: SubsidyProfile | null; interest: string; industry: string;
      searchedAt: string | null; searching: boolean; contacts: SubsidyContact[]; admin: boolean;
    }>(`/subsidies?view=${view}${offset > 0 ? `&offset=${offset}` : ''}`),
    /** いま調べる（後ろで調べる。1 日 1 回まで）。 */
    search: () => call<{ ok: true }>('/subsidies/search', { method: 'POST', body: '{}' }),
    mark: (id: string, status: SubsidyStatus) => call<{ ok: true }>(`/subsidies/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
    /** 会社の関心と業種を直す（管理者だけ）。 */
    saveSettings: (input: { interest?: string; industry?: string }) =>
      call<{ ok: true }>('/admin/extensions/subsidies/settings', { method: 'PUT', body: JSON.stringify(input) }),
  },
  /** 意思決定支援（内蔵の拡張。仕様書 第43章）。 */
  decisions: {
    /** 自分の相談と、共有された相談。`offset` から 1 ページ分と、すべての数（第6.8節 原則 u14）。 */
    list: (offset = 0) => call<{ items: DecisionSummary[]; total: number }>(`/decisions${offset > 0 ? `?offset=${offset}` : ''}`),
    /** 相談を始める（討論はワーカーが進める）。添付は先に `uploadFile` で上げた ID。 */
    start: (input: { topic: string; turns?: number; crossCheck?: boolean; fileIds?: string[]; books?: boolean; sales?: boolean; fromId?: string }) =>
      call<{ id: string }>('/decisions', { method: 'POST', body: JSON.stringify(input) }),
    /** 相談の中身（全文・主張・優勢の推移・材料）。 */
    get: (id: string) => call<DecisionDetail>(`/decisions/${encodeURIComponent(id)}`),
    /** 共有の相手に選べる人。 */
    people: (id: string) => call<{ items: DecisionPerson[] }>(`/decisions/people?id=${encodeURIComponent(id)}`),
    /** 帳簿の数字を使えるか（第58.25.4節）。 */
    books: () => call<{ available: boolean; sales: boolean }>('/decisions/books'),
    interject: (id: string, text: string) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}/interject`, { method: 'POST', body: JSON.stringify({ text }) }),
    stop: (id: string) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}/stop`, { method: 'POST', body: '{}' }),
    continue: (id: string, turns: number) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}/continue`, { method: 'POST', body: JSON.stringify({ turns }) }),
    dig: (id: string, issue: string, turns: number) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}/dig`, { method: 'POST', body: JSON.stringify({ issue, turns }) }),
    addMaterial: (id: string, fileId: string) => call<{ material: DecisionMaterial }>(`/decisions/${encodeURIComponent(id)}/materials`, { method: 'POST', body: JSON.stringify({ fileId }) }),
    share: (id: string, userIds: string[]) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}/shares`, { method: 'PUT', body: JSON.stringify({ userIds }) }),
    /** 決めたことを記録する（第43.20.4節）。 */
    decide: (id: string, input: { choice: DecisionChoice; note: string; until?: string }) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}/decide`, { method: 'POST', body: JSON.stringify(input) }),
    /** 確かめることを、言葉で直す。 */
    fixChecks: (id: string, text: string) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}/checks`, { method: 'POST', body: JSON.stringify({ text }) }),
    answerCheck: (id: string, checkId: string, text: string) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}/checks/${encodeURIComponent(checkId)}/answer`, { method: 'POST', body: JSON.stringify({ text }) }),
    setLookOn: (id: string, on: string) => call<{ ok: true; on: string }>(`/decisions/${encodeURIComponent(id)}/look-on`, { method: 'PUT', body: JSON.stringify({ on }) }),
    stopLookback: (id: string) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}/look-on`, { method: 'DELETE' }),
    /** 決めたことから、プロジェクトの計画の案を作る。 */
    makeProject: (id: string) => call<{ ok: true; projectId: string }>(`/decisions/${encodeURIComponent(id)}/project`, { method: 'POST', body: '{}' }),
    trash: (id: string) => call<{ ok: true }>(`/decisions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /**
     * 討論の差分を受け取り続ける（SSE。仕様書 第43.11.2節）。
     *
     * @param since これより後の差分から受け取る（つなぎ直すときは、最後に受け取った番号）
     * @param onEvent 差分が届くたびに呼ぶ
     * @param onEnd 経路が切れたときに呼ぶ（呼び出し側が、最後の番号からつなぎ直す）
     * @returns 受け取りをやめる関数
     * @remarks `EventSource` ではなく `fetch` の読み取りで受ける（開発用のテナント指定のヘッダーを付けるため。ADR-0013）
     */
    stream: (id: string, since: number, onEvent: (ev: DecisionStreamEvent) => void, onEnd: (e: unknown) => void): (() => void) => {
      const controller = new AbortController();
      void (async () => {
        try {
          const res = await fetch(`/v1/decisions/${encodeURIComponent(id)}/stream?since=${since}`, {
            credentials: 'same-origin', headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}) }, signal: controller.signal,
          });
          if (!res.ok || !res.body) throw new Error(`受け取れませんでした (${res.status})`);
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split('\n\n');
            buffer = chunks.pop() ?? '';
            for (const chunk of chunks) {
              const data = chunk.split('\n').find((l) => l.startsWith('data: '));
              if (data && chunk.includes('event: change')) onEvent(JSON.parse(data.slice('data: '.length)) as DecisionStreamEvent);
            }
          }
          throw new Error('接続が終了しました');
        } catch (e) {
          if (!controller.signal.aborted) onEnd(e);
        }
      })();
      return () => controller.abort();
    },
  },
  /** 販促物の作成（内蔵の拡張。仕様書 第41章）。 */
  /** メール（仕様書 第9.5.1.1節）。本人だけ。 */
  mail: {
    overview: () => call<MailOverview>('/mail'),
    count: () => call<{ reply: number }>('/mail/count'),
    /** 覚えていること（メールの学び。第9.5.1.1.2節）。 */
    lessons: () => call<{ items: { id: string; text: string; source: 'told' | 'behavior'; at: string }[] }>('/mail/lessons'),
    deleteLesson: (id: string) => call<{ ok: true }>(`/mail/lessons/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    thread: (id: string) => call<MailThreadDetail>(`/mail/threads/${encodeURIComponent(id)}`),
    saveDraft: (id: string, draft: string) => call<{ ok: true }>(`/mail/threads/${encodeURIComponent(id)}/draft`, { method: 'PUT', body: JSON.stringify({ draft }) }),
    redraft: (id: string, instruction?: string) => call<{ draft: string }>(`/mail/threads/${encodeURIComponent(id)}/redraft`, { method: 'POST', body: JSON.stringify(instruction ? { instruction } : {}) }),
    done: (id: string) => call<{ ok: true }>(`/mail/threads/${encodeURIComponent(id)}/done`, { method: 'POST', body: '{}' }),
    /** 本人が確かめた宛先・CC・本文で送る（業務「メールの返事を送る」を始める）。 */
    send: (id: string, m: { to: string[]; cc: string[]; body: string }) => call<{ runId: string }>(`/mail/threads/${encodeURIComponent(id)}/send`, { method: 'POST', body: JSON.stringify(m) }),
    gmailDraft: (id: string) => call<{ draftId: string; url: string }>(`/mail/threads/${encodeURIComponent(id)}/gmail-draft`, { method: 'POST', body: '{}' }),
  },
  /** プロジェクト管理（仕様書 第62章）。計画の案と書く欄の読み取りは AI、日付と遅れはプログラムが計算する。 */
  /** 会社の決まりづくり（仕様書 第63章）。`read`・`readFile` のほかは管理者だけ。 */
  companyRules: {
    overview: () => call<CompanyRulesOverview>('/company-rules'),
    settings: (p: { headcount?: number; notNeeded?: boolean; closeNearTen?: boolean; overtime?: boolean; agreement36?: boolean }) => call<CompanyRulesOverview>('/company-rules/settings', { method: 'PUT', body: JSON.stringify(p) }),
    /** 見直すとよいことを「このままにする」（1 年の見直しでは「変わっていない」）。 */
    keepReview: (key: string) => call<CompanyRulesOverview>('/company-rules/reviews/keep', { method: 'POST', body: JSON.stringify({ key }) }),
    /** 始める。作りかけがあれば続き、決めたものがあれば直しになる。 */
    start: (kind: AnyCompanyRuleKind) => call<CompanyRuleDraftView>('/company-rules', { method: 'POST', body: JSON.stringify({ kind }) }),
    answer: (id: string, questionId: string, answer: CompanyRuleAnswer) => call<CompanyRuleDraftView>(`/company-rules/${encodeURIComponent(id)}/answers`, { method: 'POST', body: JSON.stringify({ questionId, answer }) }),
    /** 自由に書いた答え（AI が読む）。 */
    answerText: (id: string, text: string) => call<CompanyRuleDraftView>(`/company-rules/${encodeURIComponent(id)}/answers`, { method: 'POST', body: JSON.stringify({ text }) }),
    askAgain: (id: string, questionId: string) => call<CompanyRuleDraftView>(`/company-rules/${encodeURIComponent(id)}/answers/${encodeURIComponent(questionId)}`, { method: 'DELETE' }),
    /** 人事・給与の設定で分かっている答えを確かめて入れる。選ばなかった問いは、続けて聞く。 */
    preset: (id: string, accept: string[]) => call<CompanyRuleDraftView>(`/company-rules/${encodeURIComponent(id)}/preset`, { method: 'POST', body: JSON.stringify({ accept }) }),
    form: (id: string, form: WorkRulesForm) => call<CompanyRuleDraftView>(`/company-rules/${encodeURIComponent(id)}/form`, { method: 'PUT', body: JSON.stringify({ form }) }),
    hearing: (id: string, p: { on: string; name: string }) => call<CompanyRuleDraftView>(`/company-rules/${encodeURIComponent(id)}/hearing`, { method: 'PUT', body: JSON.stringify(p) }),
    change: (id: string, p: { who: string; why: string }) => call<CompanyRuleDraftView>(`/company-rules/${encodeURIComponent(id)}/change`, { method: 'PUT', body: JSON.stringify(p) }),
    filed: (id: string, filed: boolean) => call<{ ok: true }>(`/company-rules/${encodeURIComponent(id)}/filed`, { method: 'PUT', body: JSON.stringify({ filed }) }),
    revise: (id: string, text: string) => call<{ draft: CompanyRuleDraftView; changed: string[] }>(`/company-rules/${encodeURIComponent(id)}/revise`, { method: 'POST', body: JSON.stringify({ text }) }),
    removeAddition: (id: string, additionId: string) => call<CompanyRuleDraftView>(`/company-rules/${encodeURIComponent(id)}/additions/${encodeURIComponent(additionId)}`, { method: 'DELETE' }),
    decide: (id: string, effectiveFrom: string) => call<{ knowledgeId: string; version: number; applied: boolean; effects: string[] }>(`/company-rules/${encodeURIComponent(id)}/decide`, { method: 'POST', body: JSON.stringify({ effectiveFrom }) }),
    drop: (id: string) => call<{ ok: true }>(`/company-rules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    notify: (id: string, message: string, mail: boolean) => call<{ users: number; mailRunId: string | null }>(`/company-rules/${encodeURIComponent(id)}/notify`, { method: 'POST', body: JSON.stringify({ message, mail }) }),
    file: (id: string, doc: CompanyRuleDocKind, format: 'pdf' | 'docx') => getAndSave(`/company-rules/${encodeURIComponent(id)}/file?doc=${doc}&format=${format}`, `会社の決まり.${format}`),
    /** 決めた決まりを読む（従業員も）。 */
    read: (knowledgeId: string) => call<CompanyRuleReading>(`/company-rules/read/${encodeURIComponent(knowledgeId)}`),
    readFile: (knowledgeId: string, doc: CompanyRuleDocKind, format: 'pdf' | 'docx') => getAndSave(`/company-rules/read/${encodeURIComponent(knowledgeId)}/file?doc=${doc}&format=${format}`, `会社の決まり.${format}`),
  },
  projects: {
    /** 担当の候補。 */
    overview: () => call<{ users: { id: string; name: string }[] }>('/projects'),
    list: (closed = false) => call<{ items: ProjectListView[] }>(`/projects/list${closed ? '?closed=1' : ''}`),
    mine: () => call<{ items: MyProjectTaskView[]; calendar: ProjectCalendarChoice }>('/projects/mine'),
    /** 自分の作業の期日と節目を、自分のカレンダーに入れるか（第62.18.6節）。 */
    setCalendar: (choice: 'yes' | 'no') => call<{ created: number; updated: number; removed: number }>('/projects/calendar', { method: 'PUT', body: JSON.stringify({ choice }) }),
    get: (id: string) => call<ProjectDetailView>(`/projects/${encodeURIComponent(id)}`),
    /** ゴールから計画の案を作る（足りなければ聞くことを返す）。 */
    plan: (p: { request: string; answers?: string; visibility?: ProjectVisibility }) => call<ProjectPlanResult>('/projects', { method: 'POST', body: JSON.stringify(p) }),
    /** 空のプロジェクトを手で作る。 */
    create: (p: { name: string; purpose?: string; doneWhen?: string[]; dueOn?: string | null; visibility?: ProjectVisibility; memberIds?: string[] }) =>
      call<{ status: 'created'; projectId: string }>('/projects', { method: 'POST', body: JSON.stringify(p) }),
    update: (id: string, patch: { name?: string; purpose?: string; doneWhen?: string[]; dueOn?: string | null; priorities?: string; visibility?: ProjectVisibility; status?: ProjectStatus; ownerId?: string; meetingKeys?: string[]; weeklyOff?: boolean; chatSpace?: string }) =>
      call<{ ok: true }>(`/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    remove: (id: string) => call<{ ok: true }>(`/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    addMember: (id: string, userId: string, note = '') => call<{ ok: true }>(`/projects/${encodeURIComponent(id)}/members`, { method: 'POST', body: JSON.stringify({ userId, note }) }),
    removeMember: (id: string, userId: string) => call<{ ok: true }>(`/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
    addTask: (id: string, t: { title: string; kind?: 'task' | 'milestone'; assigneeId?: string; partnerId?: string; startOn?: string | null; dueOn?: string | null; estimateDays?: number; parentId?: string | null; after?: string[] }) =>
      call<{ id: string }>(`/projects/${encodeURIComponent(id)}/tasks`, { method: 'POST', body: JSON.stringify(t) }),
    updateTask: (taskId: string, patch: { title?: string; assigneeId?: string; partnerId?: string; startOn?: string | null; dueOn?: string | null; estimateDays?: number; status?: ProjectTaskStatus; blockedReason?: string }) =>
      call<{ ok: true; conflicts?: string[] }>(`/projects/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    removeTask: (taskId: string) => call<{ ok: true }>(`/projects/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' }),
    /** 作業に、M2Office の画面のもの（販売の書類・契約・資料など）か Google のファイルを結ぶ。 */
    addRef: (taskId: string, url: string, title = '') =>
      call<{ ok: true; ref: { id: string; title: string } }>(`/projects/tasks/${encodeURIComponent(taskId)}/refs`, { method: 'POST', body: JSON.stringify({ url, title }) }),
    removeRef: (id: string, refId: string) => call<{ ok: true }>(`/projects/${encodeURIComponent(id)}/refs/${encodeURIComponent(refId)}`, { method: 'DELETE' }),
    link: (id: string, fromId: string, toId: string) => call<{ ok: true }>(`/projects/${encodeURIComponent(id)}/links`, { method: 'POST', body: JSON.stringify({ fromId, toId }) }),
    unlink: (id: string, fromId: string, toId: string) => call<{ ok: true }>(`/projects/${encodeURIComponent(id)}/links?from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(toId)}`, { method: 'DELETE' }),
    /** 書く欄。打った一言を AI が作業の状態・残り・待っている理由・担当・期日に振り分ける（プロジェクトを決めなければ、自分の作業から）。 */
    write: (text: string, id?: string) => call<ProjectReportView>(id ? `/projects/${encodeURIComponent(id)}/write` : '/projects/write', { method: 'POST', body: JSON.stringify({ text }) }),
    /** 協力者を足す（人事の台帳と会社の名刺に当たれば結ぶ。第62.19.1節）。 */
    addPartner: (id: string, p: { name: string; company?: string; email?: string; contactId?: string }) =>
      call<{ partner: ProjectPartner; created: boolean; linked: 'hr' | 'card' | null }>(`/projects/${encodeURIComponent(id)}/partners`, { method: 'POST', body: JSON.stringify(p) }),
    updatePartner: (partnerId: string, p: { name?: string; company?: string; email?: string; contactId?: string }) =>
      call<{ ok: true }>(`/projects/partners/${encodeURIComponent(partnerId)}`, { method: 'PATCH', body: JSON.stringify(p) }),
    removePartner: (partnerId: string) => call<{ ok: true }>(`/projects/partners/${encodeURIComponent(partnerId)}`, { method: 'DELETE' }),
    /** 協力者への問い合わせのメールを下書きする（送るのは承認の後。第62.19.2節）。 */
    askPartner: (id: string, partnerId: string) => call<{ ok: true }>(`/projects/${encodeURIComponent(id)}/partners/${encodeURIComponent(partnerId)}/ask`, { method: 'POST', body: '{}' }),
    /** ほかの道具の表（CSV・Excel）を取り込む（第62.19.4節）。`projectId` があればそこに足す。 */
    importTable: (file: File, projectId?: string) => {
      const form = new FormData();
      form.append('file', file);
      if (projectId) form.append('projectId', projectId);
      return postForm<ProjectImportView>('/projects/import', form);
    },
    /** 作業の表を CSV で保存する（第62.19.5節）。 */
    saveCsv: (id: string, name: string) => getAndSave(`/projects/${encodeURIComponent(id)}/export.csv`, `${name}.csv`),
  },
  /** お客様との関係（仕様書 第60章）。記録は AI が付け、人が直すのは名前・状態・担当・商談・同じ会社か別の会社かだけ。 */
  crm: {
    /** メールと予定を使うかの答え・段階の並び・担当の候補。 */
    overview: () => call<{ me: string; consent: CrmRecordConsent; stages: CrmStageSet; users: { id: string; name: string }[]; expired: number }>('/crm'),
    accounts: (q: { q?: string; status?: CrmAccountStatus | ''; owner?: string; offset?: number } = {}) => {
      const p = new URLSearchParams();
      if (q.q) p.set('q', q.q);
      if (q.status) p.set('status', q.status);
      if (q.owner) p.set('owner', q.owner);
      if (q.offset) p.set('offset', String(q.offset));
      return call<{ accounts: CrmAccountRow[]; total: number }>(`/crm/accounts?${p.toString()}`);
    },
    account: (id: string) => call<CrmAccountDetailView>(`/crm/accounts/${encodeURIComponent(id)}`),
    /** お客様に結んだ人・選んだ人の記録・まとめた Word・削除（会社の管理者だけ。第60.18.10節）。 */
    people: (id: string) => call<{ people: CrmPerson[] }>(`/crm/accounts/${encodeURIComponent(id)}/people`),
    person: (id: string, of: string) => call<CrmPersonRecord>(`/crm/accounts/${encodeURIComponent(id)}/person?of=${encodeURIComponent(of)}`),
    personFile: async (id: string, of: string, keys: string[]) => {
      const { blob, headers } = await postBlob(`/crm/accounts/${encodeURIComponent(id)}/person/file`, { of, keys });
      const name = /filename\*=UTF-8''([^;]+)/.exec(headers.get('content-disposition') ?? '')?.[1];
      saveBlob(blob, name ? decodeURIComponent(name) : '記録.docx');
    },
    erasePerson: (id: string, of: string, keys: string[]) => call<CrmPersonErased>(`/crm/accounts/${encodeURIComponent(id)}/person/erase`, { method: 'POST', body: JSON.stringify({ of, keys }) }),
    /** 取引なしで 5 年たったお客様（会社の管理者だけ。第60.18.10節）。 */
    expired: () => call<{ accounts: CrmExpiredAccount[] }>('/crm/expired'),
    eraseExpired: (ids: string[]) => call<{ accounts: number; failed: number }>('/crm/expired/erase', { method: 'POST', body: JSON.stringify({ ids }) }),
    /** 見せる人を選ぶときに読むもの（選べるグループと、元の業務では見える記録の数。第60.18.2節）。 */
    audience: (id: string) => call<CrmAudienceChoices>(`/crm/accounts/${encodeURIComponent(id)}/audience`),
    /** 見せる人を決める（`null` なら会社で共有）。 */
    setAudience: (id: string, audience: CrmAudience | null) =>
      call<{ names: string[]; included: boolean; moved: number }>(`/crm/accounts/${encodeURIComponent(id)}/audience`, { method: 'PUT', body: JSON.stringify({ audience }) }),
    updateAccount: (id: string, patch: { name?: string; status?: CrmAccountStatus; ownerId?: string }) => call<{ ok: true }>(`/crm/accounts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    merge: (id: string, intoId: string) => call<{ ok: true }>(`/crm/accounts/${encodeURIComponent(id)}/merge`, { method: 'POST', body: JSON.stringify({ intoId }) }),
    separate: (id: string) => call<{ ok: true }>(`/crm/accounts/${encodeURIComponent(id)}/separate`, { method: 'POST', body: '{}' }),
    addFollowup: (id: string, f: { title: string; dueOn: string }) => call<{ id: string }>(`/crm/accounts/${encodeURIComponent(id)}/followups`, { method: 'POST', body: JSON.stringify(f) }),
    /** お客様を手で足す（同じ名前のお客様がいれば、それを返す）。 */
    addAccount: (a: { name: string; kind: 'company' | 'person' }) => call<{ id: string; existed: boolean }>('/crm/accounts', { method: 'POST', body: JSON.stringify(a) }),
    /** 「書く」欄。打った一言を AI が出来事・商談・次にやることに振り分ける。 */
    write: (id: string, text: string) => call<{ done: string[]; read: boolean }>(`/crm/accounts/${encodeURIComponent(id)}/write`, { method: 'POST', body: JSON.stringify({ text }) }),
    addEvent: (id: string, e: { kind: CrmManualEventKind; on: string; summary: string }) => call<{ ok: true }>(`/crm/accounts/${encodeURIComponent(id)}/events`, { method: 'POST', body: JSON.stringify(e) }),
    addDeal: (id: string, d: { title: string; amount: number | null; expectedOn: string | null; probability: number | null }) => call<{ id: string }>(`/crm/accounts/${encodeURIComponent(id)}/deals`, { method: 'POST', body: JSON.stringify(d) }),
    deals: (open?: boolean) => call<{ deals: CrmDeal[]; stages: CrmStageSet; /** 見られない商談を除いた合計か */ partial: boolean; owners: CrmOwnerTotal[]; projects: Record<string, ProjectLinkedInfo> }>(`/crm/deals${open === undefined ? '' : `?open=${open}`}`),
    /** 売上の見込みと、数えた商談（第60.18.3節）。 */
    forecast: () => call<CrmForecastView>('/crm/forecast'),
    /** 案内の効果（まとめてのメールとお知らせ。第60.19.4節）。`id` を渡せば 1 つだけ。 */
    outreach: (source: CrmOutreachSource, id?: string) => call<{ outreaches: CrmOutreachEffect[] }>(`/crm/outreach?source=${source}${id ? `&id=${encodeURIComponent(id)}` : ''}`),
    /** 営業の振り返りのある月（新しい順。第60.18.4節）。 */
    reviews: () => call<{ months: string[] }>('/crm/reviews'),
    review: (month: string) => call<{ review: CrmReview; title: string; body: string }>(`/crm/reviews/${encodeURIComponent(month)}`),
    updateDeal: (id: string, patch: { title?: string; stage?: string; amount?: number | null; expectedOn?: string | null; probability?: number; nextStep?: string; outcome?: 'won' | 'lost'; lostReason?: CrmLostReason; note?: string; ownerId?: string }) =>
      call<{ ok: true }>(`/crm/deals/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    followups: (q: { all?: boolean; done?: boolean } = {}) => call<{ followups: CrmFollowup[] }>(`/crm/followups?${q.all ? 'all=1&' : ''}${q.done ? 'done=1' : ''}`),
    finish: (id: string, drop = false) => call<{ ok: true }>(`/crm/followups/${encodeURIComponent(id)}/done`, { method: 'POST', body: JSON.stringify({ drop }) }),
    /** フォローの担当を替える（`ownerId` を省けば自分。第60.18.8節）。 */
    assign: (id: string, ownerId?: string) => call<{ ok: true }>(`/crm/followups/${encodeURIComponent(id)}/owner`, { method: 'POST', body: JSON.stringify(ownerId ? { ownerId } : {}) }),
    /** お客様に結んだ議事録を読む（第60.18.6節）。 */
    minutes: (eventId: string) => call<{ title: string; body: string }>(`/crm/events/${encodeURIComponent(eventId)}/minutes`),
    /** フォローのメールを書く（業務「フォローのメール」を始める。送るのは承認の後）。 */
    mail: (id: string) => call<{ runId: string }>(`/crm/followups/${encodeURIComponent(id)}/mail`, { method: 'POST', body: '{}' }),
    setConsent: (choice: 'yes' | 'no', forget = false) => call<{ choice: 'yes' | 'no'; removed: number }>('/crm/consent', { method: 'PUT', body: JSON.stringify({ choice, forget }) }),
    /** 承認を待つ、満足度を聞くメールの送る相手（承認する本人だけ。第60.19.5節）。 */
    surveyRecipients: (id: string) => call<{ items: CrmSurveyRecipient[] }>(`/crm/surveys/${encodeURIComponent(id)}`),
    removeSurveyRecipient: (id: string, recipientId: string, removed: boolean) =>
      call<{ ok: true }>(`/crm/surveys/${encodeURIComponent(id)}/recipients/${encodeURIComponent(recipientId)}`, { method: 'PUT', body: JSON.stringify({ removed }) }),
    /** ほかの CRM からの取り込み（会社の管理者だけ。後ろで進む。第60.19.2節）。`lines` は結果の文。 */
    imports: () => call<{ items: (CrmImport & { lines: string[] })[] }>('/crm/imports'),
    startImport: (files: File[]) => {
      const form = new FormData();
      for (const f of files) form.append('file', f);
      return postForm<{ id: string }>('/crm/imports', form);
    },
    undoImport: (id: string) => call<{ ok: true }>(`/crm/imports/${encodeURIComponent(id)}/undo`, { method: 'POST', body: '{}' }),
    /** お客様の記録を書き出して保存する。見られないため除いたお客様の数を返す（第60.19.3節）。 */
    exportTables: async (format: 'csv' | 'xlsx') => Number((await getAndSaveWith(`/crm/export?format=${format}`, format === 'csv' ? 'お客様の記録.zip' : 'お客様の記録.xlsx')).get('x-m2o-left-out') ?? 0),
    sync: () => call<{ accounts: number; events: number; deals: number }>('/crm/sync', { method: 'POST', body: '{}' }),
  },
  /** 経費の精算（仕様書 第57章）。 */
  expenses: {
    /** 費目・経費の担当か・代わりに入れられる人。設定と利用者の一覧は、担当と管理者だけに返る。 */
    overview: () => call<{
      officer: boolean; admin: boolean; me: string; people: ExpensePerson[] | null; categories: ExpenseCategory[]; carRate: number; scan: boolean; closing: string; passes: ExpensePass[];
      settings?: ExpensesSettings; scanAvailable?: boolean; rules?: ExpenseRulesView | null; payroll?: string | null; officers?: { id: string; name: string }[]; users?: { id: string; name: string }[];
    }>('/expenses'),
    items: (offset = 0) => call<{ items: ExpenseItem[]; total: number }>(`/expenses/items?offset=${offset}`),
    add: (input: Record<string, unknown>) => call<{ item: ExpenseItem }>('/expenses/items', { method: 'POST', body: JSON.stringify(input) }),
    update: (id: string, input: Record<string, unknown>) => call<{ item: ExpenseItem }>(`/expenses/items/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    remove: (id: string) => call<{ removed: 'deleted' | 'withdrawn' }>(`/expenses/items/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    history: (id: string) => call<{ events: { action: string; by: string; at: string }[] }>(`/expenses/items/${encodeURIComponent(id)}/history`),
    submit: (ids: string[], matched: boolean) => call<{ submitted: number; left: { id: string; reason: string }[]; paper?: { id: string; discard: boolean; reason: string }[] }>('/expenses/submit', { method: 'POST', body: JSON.stringify({ ids, matched }) }),
    /** 領収書の中身をそのまま送る。`itemId` を省くと 1 枚が 1 件の下書きになる。 */
    receipt: (file: Blob, o: { itemId?: string; person?: ExpensePerson } = {}) => {
      const q = new URLSearchParams({ ...(o.itemId ? { item: o.itemId } : {}), ...(o.person ? { personKind: o.person.kind, personId: o.person.id } : {}) });
      return call<{ item: ExpenseItem; message: string }>(`/expenses/receipts?${q}`, { method: 'POST', body: file, headers: { 'content-type': file.type || 'application/octet-stream' } });
    },
    fare: (q: { mode: 'transit' | 'car'; from: string; to: string; via: string; date: string; fresh?: boolean }) => call<ExpenseFareResult>('/expenses/fare', { method: 'POST', body: JSON.stringify(q) }),
    savePasses: (passes: ExpensePass[]) => call<{ passes: ExpensePass[]; message: string }>('/expenses/passes', { method: 'PUT', body: JSON.stringify({ passes }) }),
    refreshRules: () => call<ExpenseRulesView>('/expenses/rules/refresh', { method: 'POST', body: '{}' }),
    outside: () => call<{ people: ExpenseOutsidePerson[] }>('/expenses/outside'),
    allow: (id: string) => call<{ name: string; qr: string }>(`/expenses/outside/${encodeURIComponent(id)}/allow`, { method: 'POST', body: '{}' }),
    revoke: (id: string) => call<{ count: number }>(`/expenses/outside/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    review: (q: Record<string, string>) => call<{ items: ExpenseItem[]; total: number; payroll: { label: string; ids: string[] } | null }>(`/expenses/review?${new URLSearchParams(q)}`),
    confirm: (ids: string[]) => call<{ confirmed: number; skipped: string }>('/expenses/review/confirm', { method: 'POST', body: JSON.stringify({ ids }) }),
    unconfirm: (ids: string[]) => call<{ count: number }>('/expenses/review/unconfirm', { method: 'POST', body: JSON.stringify({ ids }) }),
    paid: (ids: string[]) => call<{ count: number }>('/expenses/review/paid', { method: 'POST', body: JSON.stringify({ ids }) }),
    giveBack: (ids: string[], reason: string) => call<{ count: number }>('/expenses/review/return', { method: 'POST', body: JSON.stringify({ ids, reason }) }),
    /** 会計への書き出し。保存したファイルの名前と、渡す前に確かめてほしいことを返す。 */
    exportFile: (input: { format: string; from: string; to: string; again: boolean }) => saveExport('/v1/expenses/export', input, '経費'),
    saveSettings: (input: Record<string, unknown>) => call<{ settings: ExpensesSettings }>('/expenses/settings', { method: 'PUT', body: JSON.stringify(input) }),
  },
  /** 会計（仕様書 第58章）。 */
  accounting: {
    overview: () => call<AccountingOverview>('/accounting'),
    /** 事業主の税の見込み（第61.22.6節）と、所得税の質問（第61.22.7節。残らない）。見られるのは事業主本人と、本人が許した人だけ。 */
    incomeOutlook: (year?: number) => call<{ outlook: BkOwnerOutlookView } | { closed: BkIncomeClosed }>(`/accounting/income/outlook${year ? `?year=${year}` : ''}`),
    saveIncomeOutlook: (year: number, answers: object) => call<{ outlook: BkOwnerOutlookView }>('/accounting/income/outlook', { method: 'PUT', body: JSON.stringify({ year, answers }) }),
    /** 法人にしたときの比べ（第61.22.8節）。前提は saveIncomeOutlook の company に残す */
    incomeCompany: (year: number) => call<{ company: BkCompanyView; prefectures: string[] } | { closed: BkIncomeClosed }>(`/accounting/income/outlook/company?year=${year}`),
    readInsuranceNotice: (year: number, file: File) => sendRaw<{ outlook: BkOwnerOutlookView; check: string[] }>('POST', `/accounting/income/outlook/insurance?year=${year}`, file),
    incomeQuestion: (question: string, told: { label: string; text: string }[]) => call<{ tax: BkTaxRecord }>('/accounting/income/question', { method: 'POST', body: JSON.stringify({ question, told }) }),
    /** 個人事業主の所得税の確定申告（第61.11節）。見られるのは事業主本人と、本人が許した人だけ。 */
    income: (year?: string) => call<{ return: BkIncomeView } | { closed: BkIncomeClosed }>(`/accounting/income${year ? `?year=${year}` : ''}`),
    answerIncome: (year: number, answers: Partial<BkIncomeAnswers>) => call<{ return: BkIncomeView }>('/accounting/income', { method: 'PUT', body: JSON.stringify({ year, answers }) }),
    /** 源泉徴収票・支払調書・控除証明書の写真か PDF を 1 つ読み、答えに入れる。 */
    readIncomeProof: (year: number, file: File) => sendRaw<{ return: BkIncomeView; read: BkIncomeRead }>('POST', `/accounting/income/proofs?year=${year}`, file),
    /** 前の年の申告書と決算書（e-Tax のデータ・PDF・写真）を 1 つ読み、空いている答えと帳簿に入れる。 */
    readPriorReturn: (year: number, file: File) => sendRaw<{ return: BkIncomeView; read: BkPriorRead }>('POST', `/accounting/income/prior?year=${year}`, file),
    undoPriorReturn: (year: number, undo: BkPriorUndo) => call<{ return: BkIncomeView; kept: string[] }>(`/accounting/income/prior/undo?year=${year}`, { method: 'POST', body: JSON.stringify(undo) }),
    /** 前の年の決算書だけを、帳簿に入れる（経理の担当）。 */
    readPriorBooks: (file: File) => sendRaw<{ read: BkPriorRead }>('POST', '/accounting/prior', file),
    undoPriorBooks: (undo: BkPriorUndo) => call<{ kept: string[] }>('/accounting/prior/undo', { method: 'POST', body: JSON.stringify(undo) }),
    saveIncomeFiler: (input: Partial<BkFiler>) => call<{ filer: BkFiler }>('/accounting/income/filer', { method: 'PUT', body: JSON.stringify(input) }),
    setIncomeOwner: (userId: string) => call<{ ok: true }>('/accounting/income/owner', { method: 'PUT', body: JSON.stringify({ userId }) }),
    allowIncome: (userIds: string[]) => call<{ ok: true }>('/accounting/income/allowed', { method: 'PUT', body: JSON.stringify({ userIds }) }),
    fileIncome: (year: number, on: string | null) => call<{ return: BkIncomeView }>('/accounting/income/filed', { method: 'PUT', body: JSON.stringify({ year, on }) }),
    incomeFile: (year: number, format: BkIncomeFormat) => saveExport('/v1/accounting/income/file', { year, format }, '確定申告'),
    /** e-Tax に読み込むデータを、保存せずに受け取る（個人の申告。マイナンバーを画面で書き込んでから保存する。ADR-0204）。 */
    incomeData: (year: number) => fetchExport('/v1/accounting/income/file', { year, format: 'xtx' }, '確定申告.xtx'),
    /** 個人事業の消費税の、e-Tax に読み込むデータ（保存せずに受け取る）。 */
    returnData: (year: string) => fetchExport('/v1/accounting/return/file', { year, format: 'xtx' }, '消費税.xtx'),
    /** 家事按分（個人事業。第61.7節）。 */
    shares: () => call<{ shares: (BkShare & { accountName: string })[] }>('/accounting/shares'),
    saveShare: (input: Record<string, unknown>) => call<{ share: BkShare }>('/accounting/shares', { method: 'PUT', body: JSON.stringify(input) }),
    deleteShare: (id: string) => call<{ ok: true }>(`/accounting/shares/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 個人事業の確かめと決算書（第61.7〜61.10節）。 */
    soleChecks: (year?: number) => call<{ checks: BkSoleChecks }>(`/accounting/sole/checks${year ? `?year=${year}` : ''}`),
    soleStatement: (year?: number) => call<{ statement: BkSoleStatementView }>(`/accounting/sole/statement${year ? `?year=${year}` : ''}`),
    answerSole: (year: number, answers: Partial<BkSoleAnswers>) => call<{ statement: BkSoleStatementView }>('/accounting/sole/statement', { method: 'PUT', body: JSON.stringify({ year, answers }) }),
    soleFile: (year: number, format: 'csv' | 'pdf' = 'csv') => saveExport('/v1/accounting/sole/statement/file', { year, format }, '決算書'),
    saveSettings: (input: Record<string, unknown>) => call<{ settings: AccountingSettings }>('/accounting/settings', { method: 'PUT', body: JSON.stringify(input) }),
    setPayroll: (linked: boolean, confirmed = false) => call<{ linked?: boolean; confirm?: string }>('/accounting/payroll', { method: 'PUT', body: JSON.stringify({ linked, confirmed }) }),
    sync: () => call<{ added: number; message: string }>('/accounting/sync', { method: 'POST', body: '{}' }),
    saveAccount: (input: Record<string, unknown>) => call<{ accounts: BkAccount[] }>('/accounting/accounts', { method: 'PUT', body: JSON.stringify(input) }),
    readAccounts: (file: Blob) => call<{ file: BkAccountFile }>('/accounting/accounts/read', { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } }),
    planAccounts: (rows: BkListRow[], moved: string[] | null) => call<{ plan: BkAccountPlan }>('/accounting/accounts/plan', { method: 'POST', body: JSON.stringify({ rows, moved }) }),
    accountsUndoable: () => call<{ at: string | null }>('/accounting/accounts/import'),
    importAccounts: (items: BkAccountItem[], off: string[]) => call<{ changed: number; added: number }>('/accounting/accounts/import', { method: 'PUT', body: JSON.stringify({ items, off }) }),
    undoAccounts: () => call<{ kept: string[] }>('/accounting/accounts/import', { method: 'DELETE' }),
    late: () => call<{ late: BkLateView }>('/accounting/late'),
    /** 入金をたずねるメールを書く業務を始める（送るのは承認の後）。 */
    lateMail: (key: string) => call<{ runId: string }>('/accounting/late/mail', { method: 'POST', body: JSON.stringify({ key }) }),
    units: () => call<{ units: BkUnit[]; rules: (BkUnitRule & { text: string })[]; departments: string[] }>('/accounting/units'),
    addUnit: (name: string) => call<{ unit: BkUnit; marked: number }>('/accounting/units', { method: 'POST', body: JSON.stringify({ name }) }),
    saveUnit: ({ id, ...input }: Partial<BkUnit> & { id: string }) => call<{ unit: BkUnit; marked: number }>(`/accounting/units/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }),
    stopUnit: (id: string) => call<{ ok: true }>(`/accounting/units/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    forgetUnit: (key: string) => call<{ ok: true }>(`/accounting/unit-rules?key=${encodeURIComponent(key)}`, { method: 'DELETE' }),
    unitResult: (from: string, to: string) => call<{ result: BkUnitResult | null }>(`/accounting/unit-result?from=${from}&to=${to}`),
    unitLoose: (from: string, to: string) => call<{ entries: BkEntry[] }>(`/accounting/unit-loose?from=${from}&to=${to}`),
    /** 仕訳 1 つに部門を付ける（締めた月でもよい）。 */
    markUnit: (id: string, input: { shares?: BkUnitShare[]; rows?: string[]; remember?: boolean }) => call<{ text: string; more: number }>(`/accounting/entries/${encodeURIComponent(id)}/unit`, { method: 'PUT', body: JSON.stringify(input) }),
    rentals: (year?: number) => call<{ rentals: AccountingRentalsView }>(`/accounting/rentals${year ? `?year=${year}` : ''}`),
    saveRental: ({ id, ...input }: Partial<BkRental>) => call<{ rental: BkRental; marked: number }>(`/accounting/rentals${id ? `/${encodeURIComponent(id)}` : ''}`, { method: id ? 'PUT' : 'POST', body: JSON.stringify(input) }),
    deleteRental: (id: string) => call<{ ok: true; kept: boolean }>(`/accounting/rentals/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    readLease: (file: File) => call<{ rental: BkRental; lease: BkLease; added: boolean; asks: string[]; marked: number }>('/accounting/rentals/contract', { method: 'POST', body: file, headers: { 'content-type': file.type || 'application/octet-stream' } }),
    forgetRental: (key: string) => call<{ ok: true }>(`/accounting/rental-rules?key=${encodeURIComponent(key)}`, { method: 'DELETE' }),
    /** 仕訳が、どの物件の分か、事業の分か（`target` は空で事業、`all` で不動産の共通） */
    markRental: (id: string, input: { target: string; leaseId?: string; pct?: number; remember?: boolean }) => call<{ text: string; more: number }>(`/accounting/entries/${encodeURIComponent(id)}/rental`, { method: 'PUT', body: JSON.stringify(input) }),
    setPayrollUnits: (units: boolean) => call<{ linked: boolean }>('/accounting/payroll', { method: 'PUT', body: JSON.stringify({ units }) }),
    budget: (year?: string, version?: number) => call<{ budget: BkBudgetView }>(`/accounting/budget?${new URLSearchParams({ ...(year ? { year } : {}), ...(version === undefined ? {} : { version: String(version) }) })}`),
    draftBudget: (year: string) => call<{ budget: BkBudgetView }>('/accounting/budget/draft', { method: 'POST', body: JSON.stringify({ year }) }),
    dropBudget: (year: string) => call<{ budget: BkBudgetView }>(`/accounting/budget/draft?year=${year}`, { method: 'DELETE' }),
    /** 予算を言葉で直す。直しは下書きに入る。 */
    sayBudget: (year: string, text: string) => call<{ view: BkBudgetView; done: string[]; before: BkBudgetSums; after: BkBudgetSums }>('/accounting/budget/say', { method: 'POST', body: JSON.stringify({ year, text }) }),
    undoBudget: (year: string, id: string) => call<{ budget: BkBudgetView }>(`/accounting/budget/changes/${encodeURIComponent(id)}?year=${year}`, { method: 'DELETE' }),
    decideBudget: (year: string) => call<{ budget: BkBudgetView }>('/accounting/budget/decide', { method: 'POST', body: JSON.stringify({ year }) }),
    bankDocs: () => call<{ bank: BkBankView }>('/accounting/bank-docs'),
    saveBankDocs: (input: Record<BkStoryPart, string>) => call<{ bank: BkBankView }>('/accounting/bank-docs', { method: 'PUT', body: JSON.stringify(input) }),
    draftBankDocs: (request: string) => call<{ bank: BkBankView; dropped: number }>('/accounting/bank-docs/draft', { method: 'POST', body: JSON.stringify({ request }) }),
    bankFile: (format: 'pdf' | 'xlsx') => saveExport('/v1/accounting/bank-docs/file', { format }, '銀行に出す資料'),
    moves: () => call<{ moves: BkMoveView[]; choices: string[] }>('/accounting/moves'),
    chooseMove: (title: string, start: string) => call<{ move: BkMoveView }>('/accounting/moves', { method: 'POST', body: JSON.stringify({ title, start }) }),
    dropMove: (id: string) => call<{ title: string }>(`/accounting/moves/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    repeats: () => call<{ repeats: BkRepeatView[] }>('/accounting/repeats'),
    addRepeat: (input: Record<string, unknown>) => call<{ repeat: BkRepeatView }>('/accounting/repeats', { method: 'POST', body: JSON.stringify(input) }),
    stopRepeat: (id: string) => call<{ ok: true }>(`/accounting/repeats/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 科目の内訳（`account` は科目の ID か `banks`）。 */
    breakdown: (account: string, from: string, to: string) => call<{ breakdown: BkBreakdown }>(`/accounting/breakdown?account=${encodeURIComponent(account)}&from=${from}&to=${to}`),
    partyNames: () => call<{ names: BkPartyName[] }>('/accounting/party-names'),
    mergeParty: (from: string, to: string) => call<{ name: BkPartyName }>('/accounting/party-names', { method: 'PUT', body: JSON.stringify({ from, to }) }),
    unmergeParty: (key: string) => call<{ ok: true }>(`/accounting/party-names?key=${encodeURIComponent(key)}`, { method: 'DELETE' }),
    openingParts: () => call<{ parts: BkOpeningPart[]; accounts: { id: string; name: string; amount: number }[] }>('/accounting/opening-parts'),
    saveOpeningParts: (parts: BkOpeningPart[]) => call<{ ok: true }>('/accounting/opening-parts', { method: 'PUT', body: JSON.stringify({ parts }) }),
    readOpeningParts: (file: Blob) => call<{ parts: BkOpeningPart[]; skipped: string[] }>('/accounting/opening-parts/read', { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } }),
    rules: () => call<{ rules: BkRule[] }>('/accounting/rules'),
    deleteRule: (id: string) => call<{ ok: boolean }>(`/accounting/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    opening: () => call<{ date: string; rows: { accountId: string; amount: number }[] }>('/accounting/opening'),
    saveOpening: (rows: Record<string, unknown>[]) => call<{ ok: true }>('/accounting/opening', { method: 'PUT', body: JSON.stringify({ rows }) }),
    readOpening: (file: Blob) => call<{ rows: { accountId: string | null; name: string; section: BkSection; amount: number }[]; gap: number }>('/accounting/opening/read', { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } }),
    saveBank: (input: Record<string, unknown>) => call<{ bank: BkBankAccount }>('/accounting/banks', { method: 'PUT', body: JSON.stringify(input) }),
    statement: (id: string, file: File) => call<{ added: number; same: number; from: string; to: string; posted: number; message: string }>(`/accounting/banks/${encodeURIComponent(id)}/statement?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } }),
    entries: (q: Record<string, string>) => call<{ entries: BkEntry[]; total: number }>(`/accounting/entries?${new URLSearchParams(q)}`),
    entry: (id: string) => call<AccountingEntryDetail>(`/accounting/entries/${encodeURIComponent(id)}`),
    addEntry: (input: Record<string, unknown>) => call<{ entry: BkEntry }>('/accounting/entries', { method: 'POST', body: JSON.stringify(input) }),
    draftSlip: (text: string) => call<{ draft: BkSlipDraft }>('/accounting/entries/draft', { method: 'POST', body: JSON.stringify({ text }) }),
    updateEntry: (id: string, input: Record<string, unknown>) => call<{ entry: BkEntry }>(`/accounting/entries/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    voidEntry: (id: string) => call<{ ok: true }>(`/accounting/entries/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    review: (ids: string[]) => call<{ count: number }>('/accounting/entries/review', { method: 'POST', body: JSON.stringify({ ids }) }),
    vouchers: () => call<{ vouchers: BkVoucher[] }>('/accounting/vouchers'),
    addVoucher: (file: File) => call<{ voucher: BkVoucher; entry: BkEntry | null; message: string }>(`/accounting/vouchers?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { 'content-type': file.type || 'application/octet-stream' } }),
    fillVoucher: (id: string, input: Record<string, unknown>) => call<{ entry: BkEntry | null; message: string }>(`/accounting/vouchers/${encodeURIComponent(id)}/entry`, { method: 'POST', body: JSON.stringify(input) }),
    attach: (voucherId: string, entryId: string) => call<{ entry: BkEntry }>(`/accounting/vouchers/${encodeURIComponent(voucherId)}/attach`, { method: 'POST', body: JSON.stringify({ entryId }) }),
    checks: (month?: string) => call<{ month: string; checks: BkCheck[]; canClose: boolean; why: string }>(`/accounting/checks${month ? `?month=${month}` : ''}`),
    close: (month: string) => call<{ month: string; next: string }>('/accounting/close', { method: 'POST', body: JSON.stringify({ month }) }),
    reopen: (month: string, reason: string) => call<{ month: string }>('/accounting/reopen', { method: 'POST', body: JSON.stringify({ month, reason }) }),
    lock: (month: string, matched: boolean) => call<{ from: string; to: string }>('/accounting/lock', { method: 'POST', body: JSON.stringify({ month, matched }) }),
    /** 決算（第58.18節）。年度は終わりの月で指す。 */
    outlook: (year?: string) => call<{ outlook: BkOutlookView; deals?: BkOutlookDeals }>(`/accounting/outlook${year ? `?year=${year}` : ''}`),
    saveOutlook: (year: string, answers: object) => call<{ outlook: BkOutlookView }>('/accounting/outlook', { method: 'PUT', body: JSON.stringify({ year, answers }) }),
    deadlines: () => call<{ deadlines: BkDeadlineView }>('/accounting/deadlines'),
    markDeadline: (key: string, action: 'done' | 'skip' | 'undo' | 'meeting' | 'prior' | 'kept', more: { on?: string | null; value?: number | null } = {}) => call<{ deadlines: BkDeadlineView }>('/accounting/deadlines', { method: 'PUT', body: JSON.stringify({ key, action, ...more }) }),
    unwatchDeadline: (key: string) => call<{ left: boolean }>('/accounting/deadlines/unwatch', { method: 'POST', body: JSON.stringify({ key }) }),
    cash: (months?: number) => call<{ cash: BkCashView }>(`/accounting/cash${months ? `?months=${months}` : ''}`),
    tryCash: (input: { text: string }, months?: number) => call<{ result: BkCashTried }>(`/accounting/cash/try${months ? `?months=${months}` : ''}`, { method: 'POST', body: JSON.stringify(input) }),
    addCashPlan: (plan: BkPlanDraft) => call<{ plan: BkPlan }>('/accounting/cash/plans', { method: 'POST', body: JSON.stringify(plan) }),
    deleteCashPlan: (id: string) => call<{ ok: true }>(`/accounting/cash/plans/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    setCashLine: (amount: number | null) => call<{ line: number | null }>('/accounting/cash/line', { method: 'PUT', body: JSON.stringify({ amount }) }),
    addLoan: (file: File) => call<{ loan: BkLoanView | null; reading: BkLoanReading; replaced: boolean }>(`/accounting/loans?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { 'content-type': file.type || 'application/octet-stream' } }),
    deleteLoan: (id: string) => call<{ ok: true }>(`/accounting/loans/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    draftPlans: (text: string) => call<{ plans: BkPlanDraft[] }>('/accounting/outlook/draft', { method: 'POST', body: JSON.stringify({ text }) }),
    closing: (year?: string) => call<{ closing: BkClosingView }>(`/accounting/closing${year ? `?year=${year}` : ''}`),
    answerClosing: (year: string, answers: Partial<BkClosingAnswers>) => call<{ closing: BkClosingView }>('/accounting/closing', { method: 'PUT', body: JSON.stringify({ year, answers }) }),
    actClosing: (year: string, kind: BkClosingKind, action: 'post' | 'none' | 'confirm' | 'undo') => call<{ closing: BkClosingView }>('/accounting/closing', { method: 'POST', body: JSON.stringify({ year, kind, action }) }),
    /** 申告（第58.19節）。年度は終わりの月で指す。 */
    taxReturn: (year?: string) => call<{ return: BkReturnView }>(`/accounting/return${year ? `?year=${year}` : ''}`),
    answerReturn: (year: string, answers: Partial<BkCtAnswers>) => call<{ return: BkReturnView }>('/accounting/return', { method: 'PUT', body: JSON.stringify({ year, answers }) }),
    saveFiler: (input: Partial<BkFiler>) => call<{ filer: BkFiler }>('/accounting/filer', { method: 'PUT', body: JSON.stringify(input) }),
    fileReturn: (year: string, on: string | null) => call<{ return: BkReturnView }>('/accounting/return/filed', { method: 'POST', body: JSON.stringify({ year, on }) }),
    returnFile: (year: string, format: BkReturnFormat) => saveExport('/v1/accounting/return/file', { year, format }, '申告'),
    /** 法人税の申告（第58.19.3節）。 */
    corporateReturn: (year?: string) => call<{ return: BkCorpView }>(`/accounting/return/corporate${year ? `?year=${year}` : ''}`),
    /** `detail` は内訳明細書の 1 つの表、`overview` は概況説明書の、直したところだけ */
    answerCorporate: (year: string, answers: Partial<Omit<BkCorpAnswers, 'details' | 'overview'>> & { detail?: object; overview?: object }) => call<{ return: BkCorpView }>('/accounting/return/corporate', { method: 'PUT', body: JSON.stringify({ year, answers }) }),
    fileCorporate: (year: string, on: string | null) => call<{ return: BkCorpView }>('/accounting/return/corporate/filed', { method: 'POST', body: JSON.stringify({ year, on }) }),
    corporateFile: (year: string, format: BkCorpFormat) => saveExport('/v1/accounting/return/corporate/file', { year, format }, '申告'),
    saveAsset: (input: Record<string, unknown>) => call<{ asset: BkAsset }>('/accounting/assets', { method: 'PUT', body: JSON.stringify(input) }),
    removeAsset: (id: string) => call<{ ok: true }>(`/accounting/assets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    assetOptions: (year: string, asset: Record<string, unknown>) => call<{ options: BkAssetOption[]; asset: BkAsset; problem: string }>('/accounting/assets/options', { method: 'POST', body: JSON.stringify({ year, asset }) }),
    guessAsset: (input: Record<string, unknown>) => call<{ guess: BkAssetGuess }>('/accounting/assets/kind', { method: 'POST', body: JSON.stringify(input) }),
    results: (month?: string) => call<{ from: string; to: string; start: string; results: BkMonthResult[] }>(`/accounting/results${month ? `?month=${month}` : ''}`),
    trial: (from: string, to: string) => call<{ trial: BkTrial; closed: boolean }>(`/accounting/trial?from=${from}&to=${to}`),
    statements: (from: string, to: string) => call<{ statements: BkStatements }>(`/accounting/statements?from=${from}&to=${to}`),
    ledger: (account: string, from: string, to: string) => call<{ account: BkAccount; opening: number; rows: { id: string; no: number; date: string; party: string; memo: string; other: string; debit: number; credit: number; balance: number }[] }>(`/accounting/ledger?${new URLSearchParams({ account, from, to })}`),
    advice: (fresh = false) => call<{ advice: BkAdvice }>(`/accounting/advice${fresh ? '?fresh=1' : ''}`),
    consult: (input: { question: string; entryId?: string } | { id: string; answers: Record<string, string> } | { id: string; wrong: string[] }) => call<{ advice: BkAdvice } | { tax: BkTaxRecord }>('/accounting/consult', { method: 'POST', body: JSON.stringify(input) }),
    taxAnswers: () => call<{ answers: BkTaxRecord[] }>('/accounting/tax'),
    whatIf: (input: { question?: string; params?: BkWhatIf }) => call<{ params: BkWhatIf; conditions: string; result: BkWhatIfResult; text: string; month: string; closed: boolean }>('/accounting/what-if', { method: 'POST', body: JSON.stringify(input) }),
    notes: () => call<{ notes: BkNote[] }>('/accounting/notes'),
    addNote: (text: string) => call<{ note: BkNote }>('/accounting/notes', { method: 'POST', body: JSON.stringify({ text }) }),
    deleteNote: (id: string) => call<{ ok: boolean }>(`/accounting/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    exportFile: (input: { format: BkExportFormat; from: string; to: string }) => saveExport('/v1/accounting/export', input, '帳簿'),
  },
  /** AI の受付（仕様書 第56章）。 */
  reception: {
    /** 本人が受付の担当か・設定（担当だけ）・選べる社内の人・代わりの人。 */
    overview: () => call<{ desk: boolean; settings: ReceptionSettings | null; farewell: boolean; people: { id: string; name: string }[]; fallback: { id: string; name: string }[]; me: string }>('/reception'),
    /** 期間の来訪の予定（既定は今日）。 */
    visits: (from?: string, to?: string) => call<{ visits: ReceptionVisitView[] }>(`/reception/visits${from && to ? `?${new URLSearchParams({ from, to })}` : ''}`),
    addVisit: (input: Record<string, unknown>) => call<{ visit: ReceptionVisitView }>('/reception/visits', { method: 'POST', body: JSON.stringify(input) }),
    updateVisit: (id: string, input: Record<string, unknown>) =>
      call<{ visit: ReceptionVisitView }>(`/reception/visits/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    removeVisit: (id: string) => call<{ ok: true }>(`/reception/visits/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** QR のアドレスと受付の番号。 */
    invite: (id: string) => call<{ visit: ReceptionVisitView; url: string; code: string }>(`/reception/visits/${encodeURIComponent(id)}/invite`),
    /** QR の画像（SVG）。 */
    qr: (id: string) => fetchBlob(`/reception/visits/${encodeURIComponent(id)}/qr.svg`),
    /** 来たことを知らせる（予定なら `visitId`、約束の無い来訪なら来訪者と会いたい人）。 */
    checkIn: (input: { visitId?: string; visitorCompany?: string; visitorName?: string; partySize?: number; hostUserIds?: string[]; purpose?: ReceptionPurpose; summary?: string }) =>
      call<{ checkin: ReceptionCheckinView; notified: string[] }>('/reception/checkins', { method: 'POST', body: JSON.stringify(input) }),
    checkins: (q: Record<string, string> = {}) => call<{ checkins: ReceptionCheckinView[]; total: number }>(`/reception/checkins?${new URLSearchParams(q)}`),
    checkin: (id: string) => call<{ checkin: ReceptionCheckinView; farewell: boolean }>(`/reception/checkins/${encodeURIComponent(id)}`),
    /** 来訪の記録を CSV で保存する（絞り込みは一覧と同じ。第56.30.1節）。 */
    exportCheckins: (q: Record<string, string>) => getAndSave(`/reception/checkins/export.csv?${new URLSearchParams(q)}`, '来訪の記録.csv'),
    /** 来訪の数の振り返り（第56.30.2節）。 */
    summary: (month?: string) => call<{ summary: ReceptionSummary }>(`/reception/summary${month ? `?month=${month}` : ''}`),
    /** お客様が帰った時刻を残す・取り消す（第56.30.3節）。 */
    setLeft: (id: string, left: boolean) =>
      call<{ checkin: ReceptionCheckinView }>(`/reception/checkins/${encodeURIComponent(id)}/left`, { method: 'PUT', body: JSON.stringify({ left }) }),
    /** 受付に貼る掲示の PDF（第56.30.6節）。 */
    notice: () => getAndSave('/reception/notice.pdf', '受付の掲示.pdf'),
    respond: (id: string, input: { kind: ReceptionResponseKind; minutes?: number; note?: string }) =>
      call<{ checkin: ReceptionCheckinView }>(`/reception/checkins/${encodeURIComponent(id)}/respond`, { method: 'POST', body: JSON.stringify(input) }),
    saveSettings: (input: {
      fallbackUserIds?: string[]; guidance?: Partial<ReceptionSettings['guidance']>; retentionDays?: number;
      voice?: string; speakingStyle?: string; dailyVoiceLimit?: number; persona?: string; language?: ReceptionLanguage; farewell?: boolean;
    }) => call<{ settings: ReceptionSettings }>('/reception/settings', { method: 'PUT', body: JSON.stringify(input) }),
    /** 受付の端末（第56.4節。管理者と受付の担当）。 */
    devices: () => call<{ devices: ReceptionDevice[]; badgeAllowed: boolean }>('/reception/devices'),
    /** 端末の役割（来客・出退勤・両方。仕様書 第56.27節）。 */
    setDeviceRole: (id: string, role: ReceptionDeviceRole) =>
      call<{ device: ReceptionDevice }>(`/reception/devices/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ role }) }),
    /** 会社が用意した絵を受付係にする（第56.31.2節）。絵の権利と、写っている人の同意を確かめてから呼ぶ。 */
    setImage: (image: Blob) => sendRaw<{ settings: ReceptionSettings }>('PUT', '/reception/image?confirmed=1', image),
    removeImage: () => call<{ settings: ReceptionSettings }>('/reception/image', { method: 'DELETE' }),
    /** 会社の絵の URL（`fileId` は、替えたときに読み直させるため）。 */
    imageUrl: (fileId: string) => `/v1/reception/image?v=${encodeURIComponent(fileId)}`,
    /** 受付係の声を試す（第56.10節）。画面に入っている声・話し方・人物で、迎えの言葉を話させる（保存はしない）。 */
    voiceTest: (input: { voice: string; speakingStyle: string; persona: string }) =>
      call<{ text: string; audio: string; sampleRate: number; notes: string[] }>('/reception/voice-test', { method: 'POST', body: JSON.stringify(input) }),
    kioskQr: () => fetchBlob('/reception/devices/kiosk-qr.svg'),
    addDevice: (code: string, name: string) => call<{ device: ReceptionDevice }>('/reception/devices', { method: 'POST', body: JSON.stringify({ code, name }) }),
    renameDevice: (id: string, name: string) =>
      call<{ device: ReceptionDevice }>(`/reception/devices/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
    removeDevice: (id: string) => call<{ ok: true }>(`/reception/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** QR のアドレスをスマホで開いたページ（ログインなし）。 */
    invitePage: (token: string) => call<{ startAt: string; visitorLabel: string; companyName: string }>(`/reception-invite/${encodeURIComponent(token)}`),
  },
  /** 資料（仕様書 第44章）。 */
  library: {
    list: (q: Record<string, string> = {}) => {
      const p = new URLSearchParams(q);
      return call<{ items: (LibraryItemView & { why: string[] })[]; total: number; facets: LibraryFacets; progress: LibraryProgress; google: boolean; picker: boolean }>(`/library${p.size ? `?${p}` : ''}`);
    },
    get: (id: string) => call<LibraryItemPage>(`/library/${encodeURIComponent(id)}`),
    /** 社内で共有する・自分だけに戻す（第44.8節）。機微なものは 409（`held`）。 */
    share: (id: string, body: { scope: LibraryShareScope; groupIds?: string[]; again?: boolean }) =>
      call<{ item: LibraryItem; scope: LibraryShareScope; people: number }>(`/library/${encodeURIComponent(id)}/share`, { method: 'PUT', body: JSON.stringify(body) }),
    knowledge: (id: string) => call<{ knowledgeId: string; already: boolean }>(`/library/${encodeURIComponent(id)}/knowledge`, { method: 'POST', body: '{}' }),
    groups: () => call<{ groups: { id: string; name: string; members: number }[] }>('/library/groups').then((r) => r.groups),
    /** つながりの画面（第44.17.2節）。言葉は絞り込まず、当たる資料を `matched` で返す。 */
    graph: (f: Record<string, string>) => {
      const p = new URLSearchParams(f);
      return call<LibraryGraph>(`/library/graph${p.size ? `?${p}` : ''}`);
    },
    /** ローカルグラフ（その資料のまわり 2 歩先まで）。 */
    localGraph: (id: string) => call<LibraryGraph>(`/library/${encodeURIComponent(id)}/graph`),
    /** ファイルを 1 つ入れる。`folder` は元のフォルダの名前。 */
    upload: (file: File, folder: string) => {
      const form = new FormData();
      form.append('file', file);
      form.append('folder', folder);
      return postForm<{ item: LibraryItem; duplicate: boolean }>('/library/items', form);
    },
    /** 渡したハッシュのうち、もう資料にあるもの。 */
    check: (hashes: string[]) => call<{ existing: string[] }>('/library/check', { method: 'POST', body: JSON.stringify({ hashes }) }).then((r) => r.existing),
    estimate: (count: number) => call<{ count: number; jpy: number | null; confirmOver: number }>(`/library/estimate?count=${count}`),
    drivePicker: () => call<{ kind: 'google'; apiKey: string; appId: string; accessToken: string } | { kind: 'mock'; items: { id: string; name: string }[] }>('/library/drive-picker'),
    fromDrive: (fileId: string) => call<{ item: LibraryItem; duplicate: boolean }>('/library/from-drive', { method: 'POST', body: JSON.stringify({ fileId }) }),
    update: (id: string, patch: Record<string, unknown>) => call<LibraryItem>(`/library/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    reread: (id: string) => call<LibraryItem>(`/library/${encodeURIComponent(id)}/reread`, { method: 'POST', body: '{}' }),
    /** 「開く」で実際の資料を開いた（確かめた記録。第44.16.1節）。失敗しても画面は止めない。 */
    opened: (id: string) => call<{ recorded: boolean }>(`/library/${encodeURIComponent(id)}/opened`, { method: 'POST', body: '{}' }).catch(() => null),
    remove: (id: string) => call<{ ok: true; trashed: boolean }>(`/library/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** メールの添付の取り込み（第44.4節）。 */
    mail: {
      get: () => call<LibraryMailState & { gmail: boolean }>('/library/mail'),
      set: (enabled: boolean) => call<LibraryMailState & { gmail: boolean }>('/library/mail', { method: 'PUT', body: JSON.stringify({ enabled }) }),
      estimate: (which: 'start' | 'extend') => call<{ messages: number | null; threads: number | null; costJpy: number | null; confirm: boolean }>(`/library/mail/estimate?which=${which}`),
      extend: () => call<LibraryMailState & { gmail: boolean }>('/library/mail/extend', { method: 'POST', body: '{}' }),
      /** 費用の目安を確かめて、やり取りの過去の分を入れ始める（仕様書 第44.18.5節）。 */
      startThreads: () => call<LibraryMailState & { gmail: boolean }>('/library/mail/threads/start', { method: 'POST', body: '{}' }),
    },
  },
  /** 画像と動画の作成（仕様書 第64章）。 */
  media: {
    /** 一覧（新しく直した順）の 1 ページと、今月描いた絵の数・上限・1 枚の費用の目安。 */
    list: (offset = 0) => call<{ items: (MediaWork & { version: MediaVersion | null })[]; total: number; usage: MediaUsage; noVideo: string | null }>(`/media${offset ? `?offset=${offset}` : ''}`),
    /** 1 つと版、送れる画面（サイネージを使えなければ null）。 */
    get: (id: string) => call<MediaWorkDetail & { screens: MediaScreen[] | null; usage: MediaUsage; tracks: { id: string; name: string }[]; admin: boolean }>(`/media/${encodeURIComponent(id)}`),
    create: (input: { request?: string; from?: { kind: 'column' | 'announcement'; id: string }; sides?: MediaSide[]; photoFileIds?: string[]; kind?: MediaKind; seconds?: MediaSeconds }) => call<MediaWorkDetail>('/media', { method: 'POST', body: JSON.stringify(input) }),
    /** 会話で直す（新しい版になる）。 */
    revise: (id: string, instruction: string, photoFileId?: string) => call<MediaWorkDetail>(`/media/${encodeURIComponent(id)}/revise`, { method: 'POST', body: JSON.stringify({ instruction, ...(photoFileId ? { photoFileId } : {}) }) }),
    /** 字をその場で直す（新しい版になる）。 */
    editText: (id: string, text: MediaText) => call<MediaWorkDetail>(`/media/${encodeURIComponent(id)}/text`, { method: 'PATCH', body: JSON.stringify(text) }),
    /** 動画の台本をその場で直す（新しい版になり、後ろで描き直す）。書かなかった場面は消える。 */
    editScript: (id: string, patch: MediaScriptPatch) => call<MediaWorkDetail>(`/media/${encodeURIComponent(id)}/script`, { method: 'PATCH', body: JSON.stringify(patch) }),
    /** 立体の文字の本格版を描くのに要るもの。 */
    solid: (id: string, versionId: string) => call<{ works: MediaSolidWork[] }>(`/media/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/solid`),
    /** 描いた 1 場面を渡す（MP4）。 */
    sendSolid: (id: string, versionId: string, side: MediaSide, index: number, mp4: Uint8Array) => call<{ partId: string }>(`/media/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/solid/${side}/${index}`, { method: 'POST', body: mp4 as unknown as BodyInit, headers: { 'content-type': 'video/mp4' } }),
    /** 渡した場面で、本格版を組み直す（新しい版になる）。 */
    polish: (id: string, versionId: string, clips: Partial<Record<MediaSide, Record<string, string>>>) => call<MediaWorkDetail>(`/media/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/polish`, { method: 'POST', body: JSON.stringify({ clips }) }),
    restore: (id: string, versionId: string) => call<MediaWorkDetail>(`/media/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({ versionId }) }),
    rename: (id: string, title: string) => call<{ ok: true }>(`/media/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
    /** サイネージに送る（`screenIds` が空なら、素材に登録するだけ）。 */
    send: (id: string, input: { screenIds: string[]; replace: boolean }) => call<{ screens: string[]; problems: string[]; later?: boolean }>(`/media/${encodeURIComponent(id)}/signage`, { method: 'POST', body: JSON.stringify(input) }),
    remove: (id: string) => call<{ ok: true }>(`/media/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    imageUrl: (id: string, versionId: string, side: MediaSide, opts: { small?: boolean } = {}) => `/v1/media/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/${side}${opts.small ? '?small=1' : ''}`,
  },
  printDesigns: {
    /** 一覧（新しく直した順。掲示の状態つき）の `offset` から 1 ページ分と、絞ったすべての数・状態ごとの数（第6.8節 原則 u14）、今日と、本人が管理者か。 */
    list: (q: { state?: PrintState; offset?: number } = {}) => {
      const p = new URLSearchParams(Object.entries(q).filter(([, v]) => !!v).map(([k, v]) => [k, String(v)]));
      return call<{ items: (PrintDesign & { state: PrintState })[]; total: number; counts: Record<PrintState, number>; today: string; admin: boolean; drive: boolean }>(`/print-designs${p.size ? `?${p}` : ''}`);
    },
    /** 「ドライブから」の選ぶ画面の材料（第41.19.2節）。 */
    drivePicker: () => call<{ kind: 'google'; apiKey: string; appId: string; accessToken: string } | { kind: 'mock'; items: { id: string; name: string }[] }>('/print-designs/drive-picker'),
    get: (id: string) => call<PrintDesignDetailView>(`/print-designs/${encodeURIComponent(id)}`),
    /** 作る（3 案）。写真は先に `uploadFile` で上げた ID。 */
    create: (input: { request: string; kind?: PrintKind; size?: PrintSize; photoFileId?: string; driveFileId?: string }) =>
      call<PrintDesignDetailView>('/print-designs', { method: 'POST', body: JSON.stringify(input) }),
    /** 案を選ぶ・前の版に戻す。 */
    choose: (id: string, versionId: string) => call<{ ok: true }>(`/print-designs/${encodeURIComponent(id)}/choose`, { method: 'POST', body: JSON.stringify({ versionId }) }),
    /** 会話で直す（新しい版にする）。 */
    revise: (id: string, instruction: string, photo?: { photoFileId?: string; driveFileId?: string }) =>
      call<PrintDesignDetailView>(`/print-designs/${encodeURIComponent(id)}/revise`, { method: 'POST', body: JSON.stringify({ instruction, ...(photo ?? {}) }) }),
    /** 文面をその場で直す（新しい版にする）。 */
    editCopy: (id: string, patch: Record<string, unknown>) => call<PrintDesignDetailView>(`/print-designs/${encodeURIComponent(id)}/copy`, { method: 'PATCH', body: JSON.stringify(patch) }),
    /** 題名・掲示の期間・置き場所を直す。 */
    setPost: (id: string, input: { title?: string; postFrom?: string | null; postTo?: string | null; place?: string }) =>
      call<{ ok: true }>(`/print-designs/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    markRemoved: (id: string) => call<{ ok: true }>(`/print-designs/${encodeURIComponent(id)}/removed`, { method: 'POST', body: '{}' }),
    remake: (id: string, instruction: string) => call<PrintDesignDetailView>(`/print-designs/${encodeURIComponent(id)}/remake`, { method: 'POST', body: JSON.stringify({ instruction }) }),
    remove: (id: string) => call<{ ok: true }>(`/print-designs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** サイネージに流す（掲示の始まりより前なら、始まりから流す。第41.18節）。 */
    toSignage: (id: string) => call<{ state: 'on' | 'waiting'; screens: string[] }>(`/print-designs/${encodeURIComponent(id)}/signage`, { method: 'POST', body: '{}' }),
    stopSignage: (id: string) => call<{ ok: true }>(`/print-designs/${encodeURIComponent(id)}/signage`, { method: 'DELETE' }),
    /** Canva で仕上げる（編集の画面の URL を返す。第41.19.3節）。 */
    openInCanva: (id: string) => call<{ editUrl: string }>(`/print-designs/${encodeURIComponent(id)}/canva`, { method: 'POST', body: '{}' }),
    /** Canva から戻す（新しい版にする）。 */
    pullFromCanva: (id: string) => call<PrintDesignDetailView>(`/print-designs/${encodeURIComponent(id)}/canva/pull`, { method: 'POST', body: '{}' }),
    /** お知らせの作成の下書きにする（出すのはお知らせの作成の承認の後）。 */
    toAnnouncement: (id: string) => call<{ announcementId: string }>(`/print-designs/${encodeURIComponent(id)}/announcement`, { method: 'POST', body: '{}' }),
    /** 一覧の小さな画像の URL（`v` は直した日時。変われば読み直す）。 */
    thumbUrl: (id: string, v: string) => `/v1/print-designs/${encodeURIComponent(id)}/thumb?${new URLSearchParams({ v })}`,
    /** 書き出しの URL（`preview` は小さな画像、`png` は印刷の解像度、`pdf` は実寸、`bleed` は入稿用）。 */
    fileUrl: (id: string, versionId: string, kind: 'preview' | 'png' | 'pdf' | 'bleed', opts: { page?: number; download?: boolean } = {}) =>
      `/v1/print-designs/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/${kind}${opts.page || opts.download ? `?${new URLSearchParams({ ...(opts.page ? { page: String(opts.page) } : {}), ...(opts.download ? { download: '1' } : {}) })}` : ''}`,
    /**
     * 書き出して保存する（PDF・入稿用の PDF・PNG。仕様書 第41.6節）。
     *
     * @remarks 素のリンクでのダウンロードは、開発の自己署名の証明書や会社を見分ける見出しが要る環境で、ブラウザのダウンロードが
     * 「ネットワークエラー」で落ちる。ほかの書き出しと同じく、画面の中で読んでから名前を付けて保存させる
     */
    download: async (id: string, versionId: string, kind: 'png' | 'pdf' | 'bleed') => {
      const path = `/print-designs/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/${kind}${kind === 'png' ? '?download=1' : ''}`;
      const res = await fetch(`/v1${path}`, { credentials: 'same-origin', headers: devTenant ? { 'x-tenant': devTenant } : {} });
      if (!res.ok) {
        const b = await res.json().catch(() => ({} as { error?: string }));
        throw new ApiError(b.error ?? `書き出せませんでした（${res.status}）`, res.status);
      }
      const named = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get('content-disposition') ?? '')?.[1];
      saveBlob(await res.blob(), named ? decodeURIComponent(named) : `print-design.${kind === 'png' ? 'png' : 'pdf'}`);
    },
  },
  /** 会議室・社用車・備品の予約（内蔵の拡張。仕様書 第37章）。 */
  reservations: {
    /** 期間の予約と予約できるもの（15 日まで）。 */
    list: (from: string, to: string) =>
      call<{ items: ReservableItem[]; reservations: Reservation[]; me: string; admin: boolean }>(`/reservations?${new URLSearchParams({ from, to })}`),
    mine: () => call<{ reservations: Reservation[] }>('/reservations/mine'),
    /** つないだ Google の会議室で、直接取ってある時間。`changed` なら本人の予約が変わったので読み直す（第37.19.3節）。 */
    googleUses: (from: string, to: string) =>
      call<{ state: GoogleRoomState; uses: RoomUse[]; unseen: string[]; changed: boolean }>(`/reservations/google-uses?${new URLSearchParams({ from, to })}`),
    /** つなぐ候補の会議室（管理者だけ）。 */
    googleRooms: () => call<{ state: GoogleRoomState; rooms: FoundRoom[] }>('/reservations/google-rooms'),
    /** 予約する。重なれば 409（`ApiError.body.conflict` に空いている時間とほかのもの）。 */
    book: (input: { itemId: string; startAt: string; endAt: string; purpose: string }) =>
      call<{ reservation: Reservation; calendar: 'added' | 'not-connected' | 'failed' }>('/reservations', { method: 'POST', body: JSON.stringify(input) }),
    change: (id: string, input: { itemId?: string; startAt?: string; endAt?: string; purpose?: string }) =>
      call<{ reservation: Reservation; calendar: 'added' | 'not-connected' | 'failed' }>(`/reservations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    cancel: (id: string) => call<{ ok: true }>(`/reservations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 繰り返しの予約を作る（90 日先までの回。重なった日は飛ばす。第37.18節）。 */
    createSeries: (input: { itemId: string; rule: ReservationRule; startsOn: string; startTime: string; endTime: string; endsOn: string | null; purpose: string }) =>
      call<{ series: ReservationSeries; item: ReservableItem; booked: number; skipped: string[]; waiting: number }>('/reservations/series', { method: 'POST', body: JSON.stringify(input) }),
    series: (id: string) => call<{ series: ReservationSeries & { ruleText: string; itemName: string; userName: string } }>(`/reservations/series/${encodeURIComponent(id)}`),
    /** 繰り返しの、これからの回をまとめて変える（`from` の回から後。第37.19.2節）。 */
    changeSeries: (id: string, input: ReservationSeriesChange) =>
      call<ReservationSeriesChanged>(`/reservations/series/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    /** 繰り返しを止める（これからの回をまとめて取り消す）。 */
    stopSeries: (id: string) => call<{ ok: true }>(`/reservations/series/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    finish: (id: string) => call<{ ok: true }>(`/reservations/${encodeURIComponent(id)}/finish`, { method: 'POST', body: '{}' }),
    items: () => call<{ items: ReservableItem[]; admin: boolean }>('/reservations/items'),
    /** 予約できるものを足す（管理者だけ。種類を言わなければ名前から決める）。 */
    addItem: (input: { name: string; kind?: ReservableKind; capacity?: number | null; location?: string; googleRoom?: string }) =>
      call<{ item: ReservableItem }>('/reservations/items', { method: 'POST', body: JSON.stringify(input) }),
    updateItem: (id: string, patch: Record<string, unknown>) =>
      call<{ ok: true }>(`/reservations/items/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    reorder: (ids: string[]) => call<{ ok: true }>('/reservations/items/order', { method: 'PUT', body: JSON.stringify({ ids }) }),
  },
  announcements: {
    /** 一覧（新しい順）の `offset` から 1 ページ分と、すべての数（第6.8節 原則 u14）。 */
    list: (offset = 0) => call<{ items: Announcement[]; total: number }>(`/announcements${offset > 0 ? `?offset=${offset}` : ''}`),
    /** 1 行の欄に書いた頼みから下書きを作る。 */
    draft: (text: string) => call<{ announcement: Announcement }>('/announcements', { method: 'POST', body: JSON.stringify({ text }) }),
    get: (id: string) => call<AnnouncementDetail>(`/announcements/${encodeURIComponent(id)}`),
    update: (id: string, patch: Partial<{ title: string; body: string; startDate: string | null; endDate: string | null; publishAt: string | null; channels: string[]; texts: AnnouncementTexts; mailContactIds: string[] }>) =>
      call<{ ok: true }>(`/announcements/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    remove: (id: string) => call<{ ok: true }>(`/announcements/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    preview: (id: string) => call<AnnouncementPreview>(`/announcements/${encodeURIComponent(id)}/preview`),
    /** 承認へ進める（管理者か承認者が承認すると出る）。 */
    submit: (id: string) => call<{ runId: string }>(`/announcements/${encodeURIComponent(id)}/submit`, { method: 'POST', body: '{}' }),
    cancel: (id: string) => call<{ ok: true }>(`/announcements/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' }),
    /** メールの宛先（名刺管理の連絡先）。 */
    recipients: (id: string) => call<{ recipients: AnnouncementRecipient[] }>(`/announcements/${encodeURIComponent(id)}/recipients`),
    /** メールの宛先を言葉で絞り直す（保存はしない。第35.19節）。`current` は画面のいまの宛先。 */
    refineRecipients: (id: string, request: string, current: string[]) =>
      call<AnnouncementRecipientsRefined>(`/announcements/${encodeURIComponent(id)}/recipients/refine`, { method: 'POST', body: JSON.stringify({ request, current }) }),
    /** WordPress が無い会社が写して使う文。 */
    copy: (id: string) => call<{ html: string; text: string }>(`/announcements/${encodeURIComponent(id)}/copy`),
    lineStatus: () => call<{ line: { followers: number | null; limit: number | null; used: number; remaining: number | null } | null }>('/announcements/line/status'),
    /** サイネージの画面の 1 枚の見本。`texts` を渡すと、保存する前の文で組む（直している間の見本）。 */
    screenUrl: (id: string, v: string, texts?: Partial<Record<'headline' | 'period' | 'detail' | 'note' | 'color', string>>) =>
      `/v1/announcements/${encodeURIComponent(id)}/screen.png?${new URLSearchParams({ v, ...Object.fromEntries(Object.entries(texts ?? {}).filter(([, x]) => typeof x === 'string')) }).toString()}`,
  },
  /** 競合の分析（内蔵の拡張。仕様書 第36章）。 */
  competitors: {
    overview: () => call<CompetitorOverview>('/competitors'),
    /** 作業の進み具合だけ（地図を引かない。作業の間の読み直しに使う）。 */
    progress: () => call<Pick<CompetitorOverview, 'job' | 'lastJob'>>('/competitors/progress'),
    /** 競合を探す作業を受け付ける（`radiusKm`・`nationwide`・`auto` で商圏を変える）。 */
    discover: (area: { radiusKm?: number; nationwide?: boolean; auto?: boolean }) =>
      call<{ jobId: string; already: boolean }>('/competitors/discover', { method: 'POST', body: JSON.stringify(area) }),
    /** 今すぐ見回る作業を受け付ける。 */
    check: () => call<{ jobId: string; already: boolean }>('/competitors/check', { method: 'POST', body: '{}' }),
    /** URL か店の名前で競合を入れる。 */
    add: (text: string) => call<{ id: string; jobId: string }>('/competitors', { method: 'POST', body: JSON.stringify({ text }) }),
    remove: (id: string) => call<{ ok: true }>(`/competitors/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 1 社（`self` なら自社）の事実。 */
    facts: (id: string) => call<{ facts: CompetitorFact[] }>(`/competitors/${encodeURIComponent(id)}/facts`),
    /** レポート（新しい順）の `offset` から 1 ページ分と、すべての数（第6.8節 原則 u14）。 */
    reports: (offset = 0) => call<{ reports: CompetitorReport[]; total: number }>(`/competitors/reports/list${offset > 0 ? `?offset=${offset}` : ''}`),
    /** いまある事実から、その場のレポートを作る。 */
    makeReport: () => call<{ report: CompetitorReport }>('/competitors/reports', { method: 'POST', body: '{}' }),
  },
  /** Web のコラム（内蔵の拡張。仕様書 第32章）。 */
  columns: {
    /** コラムの `offset` から 1 ページ分とすべての数（第6.8節 原則 u14）、入れ先・テーマ案・予定表・貼るだけのページ。 */
    list: (offset = 0) => call<{ columns: WebColumn[]; total: number; wordpress: ColumnWordPress | null; themes: WebColumnTheme[]; plan: ColumnPlanSlot[]; pageUrl: string | null }>(`/columns${offset > 0 ? `?offset=${offset}` : ''}`),
    /** テーマ案を作る（第32.18.4節）。 */
    makeThemes: () => call<{ added: WebColumnTheme[] }>('/columns/themes', { method: 'POST', body: '{}' }),
    /** テーマ案から書き始める（書き直しの案なら書き直す）。 */
    writeTheme: (id: string) => call<{ columnId: string }>(`/columns/themes/${encodeURIComponent(id)}/write`, { method: 'POST', body: '{}' }),
    dismissTheme: (id: string) => call<{ ok: true }>(`/columns/themes/${encodeURIComponent(id)}/dismiss`, { method: 'POST', body: '{}' }),
    /** 公開の日時（予約）を入れる・外す（下書きのときだけ）。 */
    setPublishAt: (id: string, publishAt: string | null) => call<{ ok: true }>(`/columns/${encodeURIComponent(id)}/publish-at`, { method: 'PUT', body: JSON.stringify({ publishAt }) }),
    /** 取り下げる（管理者と承認者）。 */
    withdraw: (id: string) => call<{ ok: true }>(`/columns/${encodeURIComponent(id)}/withdraw`, { method: 'POST', body: '{}' }),
    /** 書き始める。書き上げは裏で進む。 */
    create: (theme: string, memo: string) => call<{ id: string }>('/columns', { method: 'POST', body: JSON.stringify({ theme, memo }) }),
    get: (id: string) => call<ColumnDetail>(`/columns/${encodeURIComponent(id)}`),
    /** 直して保存する（新しい版になる）。 */
    save: (id: string, patch: { title?: string; body?: string; description?: string; sns?: { short?: string; long?: string } }) =>
      call<{ ok: true }>(`/columns/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(patch) }),
    rewrite: (id: string, instruction: string) =>
      call<{ ok: true }>(`/columns/${encodeURIComponent(id)}/rewrite`, { method: 'POST', body: JSON.stringify({ instruction }) }),
    retry: (id: string) => call<{ ok: true }>(`/columns/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
    applySuggestion: (id: string, index: number) => call<{ ok: true }>(`/columns/${encodeURIComponent(id)}/suggestions/${index}`, { method: 'POST' }),
    restore: (id: string, version: number) => call<{ ok: true }>(`/columns/${encodeURIComponent(id)}/versions/${version}/restore`, { method: 'POST' }),
    exported: (id: string) => call<{ title: string; markdown: string; html: string; description: string }>(`/columns/${encodeURIComponent(id)}/export`),
    submit: (id: string) => call<{ runId: string }>(`/columns/${encodeURIComponent(id)}/submit`, { method: 'POST' }),
    remove: (id: string) => call<{ ok: true }>(`/columns/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** カバー画像の URL（`<img>` に使う。版を変えると URL が変わる）。 */
    coverUrl: (id: string, fileId: string) => `/v1/columns/${encodeURIComponent(id)}/cover?v=${encodeURIComponent(fileId)}`,
    /** カバーを作り直す（新しい版になる）。 */
    recover: (id: string, req: { kind?: 'template' | 'ai' | 'photo'; hint?: string; style?: ColumnImageStyle } = {}) =>
      call<{ ok: true }>(`/columns/${encodeURIComponent(id)}/cover`, { method: 'POST', body: JSON.stringify(req) }),
    /** 前に作ったカバーに戻す（新しい版になる。本文はいまのまま）。 */
    useCover: (id: string, fileId: string) => call<{ ok: true }>(`/columns/${encodeURIComponent(id)}/cover/restore`, { method: 'POST', body: JSON.stringify({ fileId }) }),
    /** 前の版のカバー画像の URL。 */
    coverUrlOf: (id: string, version: number) => `/v1/columns/${encodeURIComponent(id)}/cover?version=${version}`,
    /** サイネージ用の組と、作れるか（仕様書 第32.18.6節）。 */
    signage: (id: string) => call<{ usable: boolean; reason: string | null; sets: ColumnSignageSet[]; narrated: { usable: boolean; reason: string | null; bgm: { id: string; label: string }[] } }>(`/columns/${encodeURIComponent(id)}/signage`),
    /** サイネージ用を作り始める（ワーカーが後ろで作る）。 */
    /** サイネージ用を作り始める（`narrated` はナレーション付きスライド。声と BGM を選ぶ。第32.18.6節 段 3）。 */
    makeSignage: (id: string, kind: 'slides' | 'video' | 'narrated' = 'slides', opts: { seconds?: 8 | 15; style?: ColumnImageStyle; voice?: ColumnNarrationVoice; bgm?: string } = {}) =>
      call<{ id: string }>(`/columns/${encodeURIComponent(id)}/signage`, { method: 'POST', body: JSON.stringify({ kind, ...opts }) }),
    /** サイネージ用の組を素材に登録する（承認は挟まない）。 */
    /** サイネージ用の組を削除する（素材に登録したものはサイネージに残る）。 */
    removeSignage: (setId: string) => call<{ ok: true }>(`/columns/signage/${encodeURIComponent(setId)}`, { method: 'DELETE' }),
    registerSignage: (setId: string) => call<{ assets: number }>(`/columns/signage/${encodeURIComponent(setId)}/register`, { method: 'POST', body: '{}' }),
    signageFileUrl: (setId: string, fileId: string) => `/v1/columns/signage/${encodeURIComponent(setId)}/files/${encodeURIComponent(fileId)}`,
    /** 写真を入れ、そのコラムのカバーにする（会社の写真の置き場にも入る）。 */
    addPhoto: (id: string, file: File) => call<{ ok: true }>(`/columns/${encodeURIComponent(id)}/photos`, {
      method: 'POST', body: file, headers: { 'content-type': file.type, 'x-file-name': encodeURIComponent(file.name) },
    }),
    /** カバー画像を保存する。 */
    downloadCover: async (id: string, title: string) => {
      const blob = await fetchBlob(`/columns/${encodeURIComponent(id)}/cover?download=1`);
      if (!blob) throw new ApiError('書き出せませんでした', 404);
      saveBlob(blob, `${title.slice(0, 40) || 'column-cover'}.png`);
    },
  },
  /** 会社の見た目（仕様書 第46章。管理者だけ）。 */
  companyDesign: {
    get: () => call<{ current: CompanyDesignView | null; history: CompanyDesignView[] }>('/admin/company-design'),
    /** 見本の画像の URL（`compare` を渡すと並べる）。 */
    previewUrl: (version?: number, compare?: number) => `/v1/admin/company-design/preview.png?${version ? `version=${version}&` : ''}${compare ? `compare=${compare}&` : ''}`,
    generate: (request = '') => call<{ design: CompanyDesignView; notes: string[] }>('/admin/company-design/generate', { method: 'POST', body: JSON.stringify({ request }) }),
    importText: (text: string, name: string, request = '') => call<{ design: CompanyDesignView; notes: string[] }>('/admin/company-design/import', { method: 'POST', body: JSON.stringify({ text, name, request }) }),
    importUrl: (url: string, request = '') => call<{ design: CompanyDesignView; notes: string[] }>('/admin/company-design/import', { method: 'POST', body: JSON.stringify({ url, request }) }),
    edit: (request: string) => call<{ design: CompanyDesignView; notes: string[] }>('/admin/company-design/edit', { method: 'POST', body: JSON.stringify({ request }) }),
    restore: (version?: number) => call<{ design: CompanyDesignView; notes: string[] }>('/admin/company-design/restore', { method: 'POST', body: JSON.stringify(version ? { version } : {}) }),
    siteCss: () => call<{ theme: string | null; kind: 'classic' | 'block' | 'unknown'; tuned: boolean; css: string; steps: string[]; notes: string[] }>('/admin/company-design/site-css'),
    /** DESIGN.md を保存する。 */
    download: async () => {
      const blob = await fetchBlob('/admin/company-design/export');
      if (!blob) throw new ApiError('書き出せませんでした', 404);
      saveBlob(blob, 'DESIGN.md');
    },
  },
  /** サイトのチャット（仕様書 第51章。管理者だけ）。 */
  siteChat: {
    get: () => call<SiteChatAdminView>('/admin/site-chat'),
    /** 設定を直す（直す欄だけ。`ai` は AI が書いた欄）。 */
    save: (config: Partial<SiteChatConfig>, ai: SiteChatAiField[] = []) =>
      call<{ state: SiteChatState }>('/admin/site-chat/config', { method: 'PUT', body: JSON.stringify({ config, ai }) }),
    check: (field: SiteChatAiField) => call<{ state: SiteChatState }>('/admin/site-chat/check', { method: 'POST', body: JSON.stringify({ field }) }),
    rollback: (version: number) => call<{ state: SiteChatState }>('/admin/site-chat/rollback', { method: 'POST', body: JSON.stringify({ version }) }),
    draft: () => call<{ state: SiteChatState }>('/admin/site-chat/draft', { method: 'POST' }),
    /** 会社のサイトから案内の文を下書きする（前が空なら入れる。あれば前と後を返す）。 */
    draftGuide: () => call<SiteChatGuideDraftView>('/admin/site-chat/draft-guide', { method: 'POST' }),
    samples: () => call<{ samples: SiteChatSampleView[] }>('/admin/site-chat/samples', { method: 'POST' }),
    trial: (question: string, conversationId: string | null) =>
      call<SiteChatTrialResult>('/admin/site-chat/trial', { method: 'POST', body: JSON.stringify({ question, conversationId }) }),
    start: () => call<{ state: SiteChatState; resumed: boolean }>('/admin/site-chat/start', { method: 'POST' }),
    stop: () => call<{ state: SiteChatState }>('/admin/site-chat/stop', { method: 'POST' }),
    renewKey: () => call<{ state: SiteChatState }>('/admin/site-chat/renew-key', { method: 'POST' }),
    /** 見た目の見本のページの URL（保存する前の色を試せる）。 */
    previewUrl: (primary: string | null, radius: number | null) =>
      `/v1/admin/site-chat/preview?primary=${encodeURIComponent(primary ?? '')}&radius=${radius ?? ''}`,
    addQa: (question: string, answer: string) => call<{ qa: SiteChatQa }>('/admin/site-chat/qa', { method: 'POST', body: JSON.stringify({ question, answer }) }),
    updateQa: (id: string, patch: { question?: string; answer?: string }) =>
      call<{ qa: SiteChatQa }>(`/admin/site-chat/qa/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(patch) }),
    checkQa: (id: string) => call<{ qa: SiteChatQa }>(`/admin/site-chat/qa/${encodeURIComponent(id)}/check`, { method: 'POST' }),
    removeQa: (id: string) => call<{ ok: true }>(`/admin/site-chat/qa/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** CSV・Excel からよくある QA を取り込む。列の見出しは AI が読む（仕様書 第51.3.3節）。 */
    importQa: async (file: File): Promise<{ result: SiteChatQaImportView }> => {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/v1/admin/site-chat/qa/import', {
        method: 'POST', credentials: 'same-origin', body: form,
        headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
      });
      const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
      if (!res.ok) throw new ApiError(body.error ?? `エラー (${res.status})`, res.status, false);
      return body as { result: SiteChatQaImportView };
    },
  },
  /** サイネージ（仕様書 第31章）。 */
  signage: {
    overview: () => call<SignageOverview>('/signage'),
    updateScreen: (id: string, patch: { name?: string; orientation?: 'landscape' | 'portrait'; rotation?: number; volume?: number; transition?: SignageTransition; kenBurns?: boolean }) =>
      call<{ screen: SignageScreen }>(`/signage/screens/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    /** 画面の流れと版（`band` が無ければいつもの流れ）と、時間帯の一覧（第31.6.6節）。 */
    flow: (id: string, band: string | null = null) =>
      call<{ version: number; entries: SignageEntry[]; bands: SignageBand[]; band: string | null }>(`/signage/screens/${encodeURIComponent(id)}/entries${band ? `?band=${encodeURIComponent(band)}` : ''}`),
    /** 流れを並びごと置き換える（読んだ版を送る。ほかの人が先に直していれば 409）。 */
    saveFlow: (id: string, version: number, entries: SignageEntry[], band: string | null = null) =>
      call<{ version: number }>(`/signage/screens/${encodeURIComponent(id)}/entries${band ? `?band=${encodeURIComponent(band)}` : ''}`, { method: 'PUT', body: JSON.stringify({ version, entries }) }),
    /** 時間帯を足す・直す・削除する（画面ごとに 3 つまで。重なれば 409。第31.6.6節）。 */
    addBand: (screenId: string, band: Omit<SignageBand, 'id'>) =>
      call<{ band: SignageBand }>(`/signage/screens/${encodeURIComponent(screenId)}/bands`, { method: 'POST', body: JSON.stringify(band) }),
    updateBand: (bandId: string, patch: Partial<Omit<SignageBand, 'id'>>) =>
      call<{ band: SignageBand }>(`/signage/bands/${encodeURIComponent(bandId)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    deleteBand: (bandId: string) => call<{ ok: true }>(`/signage/bands/${encodeURIComponent(bandId)}`, { method: 'DELETE' }),
    assets: () => call<{ assets: SignageAssetView[]; sets: SignageAssetSet[] }>('/signage/assets'),
    /** 素材を足す（画面で縮めた画像か MP4 そのもの）。同じ中身なら前の素材が返る。`page` は PDF のページ（あとでまとめる）。 */
    upload: (file: Blob, name: string, size?: { width: number; height: number }, page = false) =>
      sendRaw<{ asset: SignageAsset; existing: boolean }>('POST', '/signage/assets', file, {
        'x-file-name': encodeURIComponent(name), ...(size ? { 'x-width': String(size.width), 'x-height': String(size.height) } : {}), ...(page ? { 'x-page': '1' } : {}),
      }),
    setThumbnail: (id: string, jpeg: Blob) => sendRaw<{ ok: true }>('PUT', `/signage/assets/${encodeURIComponent(id)}/thumbnail`, jpeg),
    renameAsset: (id: string, name: string) => call<{ asset: SignageAsset }>(`/signage/assets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
    /** 素材を消す（流れに入っていても外す）。外した画面の名前が返る。 */
    deleteAsset: (id: string) => call<{ screens: string[] }>(`/signage/assets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** PDF のページの画像をまとめる・差し替える。Google スライドを入れる・読み直す（第31.19.3節）。 */
    createSet: (name: string, assetIds: string[]) => call<SignageSetDone>('/signage/sets', { method: 'POST', body: JSON.stringify({ name, assetIds }) }),
    replaceSet: (id: string, assetIds: string[]) => call<SignageSetDone>(`/signage/sets/${encodeURIComponent(id)}/pages`, { method: 'PUT', body: JSON.stringify({ assetIds }) }),
    renameSet: (id: string, name: string) => call<{ ok: true }>(`/signage/sets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
    deleteSet: (id: string) => call<{ ok: true }>(`/signage/sets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    slidesPicker: () => call<{ kind: 'google'; apiKey: string; appId: string; accessToken: string } | { kind: 'mock'; items: { id: string; name: string }[] }>('/signage/slides-picker'),
    addSlides: (fileId: string) => call<SignageSetDone>('/signage/sets/slides', { method: 'POST', body: JSON.stringify({ fileId }) }),
    rereadSlides: (setId: string) => call<SignageSetDone>(`/signage/sets/${encodeURIComponent(setId)}/reread`, { method: 'POST', body: '{}' }),
    /** 縮小画像（無ければ `null`）。 */
    thumbnail: (id: string) => fetchBlob(`/signage/assets/${encodeURIComponent(id)}/thumbnail`),
    /** 素材の中身（HTML の見本に使う。無ければ `null`）。 */
    content: (id: string) => fetchBlob(`/signage/assets/${encodeURIComponent(id)}/content`),
    /** 素材の中身の URL（動画を一覧で再生して確かめる。`Range` に応じるので、全部を読み込まずに再生できる）。 */
    contentUrl: (id: string) => `/v1/signage/assets/${encodeURIComponent(id)}/content`,
    /** 割り込みの素材にする・外す、その音（`null` なら会社の既定）。 */
    setAssetInterrupt: (id: string, patch: { isInterrupt?: boolean; jingle?: string | null; textPlace?: SignageTextPlace; isCallBack?: boolean }) =>
      call<{ asset: SignageAsset }>(`/signage/assets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    /** 割り込みを出す（仕様書 第31.7.2節）。まとめた画面は `merged`。 */
    sendInterrupt: (input: SignageInterruptInput) =>
      call<{ id: string; screens: string[]; merged: string[] }>('/signage/interrupts', { method: 'POST', body: JSON.stringify(input) }),
    /** 最近 24 時間の割り込み。 */
    interrupts: () => call<{ interrupts: SignageInterruptView[] }>('/signage/interrupts'),
    clearInterrupt: (id: string) => call<{ cleared: number }>(`/signage/interrupts/${encodeURIComponent(id)}/clear`, { method: 'POST', body: '{}' }),
    /** すべて消す（画面を選べる）。 */
    clearAll: (screens?: string[]) => call<{ cleared: number }>('/signage/clear', { method: 'POST', body: JSON.stringify(screens ? { screens } : {}) }),
    /** よく出す案内と、割り込みの素材の回数。 */
    phrases: () => call<{ phrases: SignagePhrase[]; assets: { assetId: string; count: number }[] }>('/signage/phrases'),
    hidePhrase: (id: string) => call<{ ok: true }>(`/signage/phrases/${encodeURIComponent(id)}/hide`, { method: 'POST', body: '{}' }),
    /** 会社のジングルの音。 */
    sounds: () => call<{ sounds: SignageSound[] }>('/signage/sounds'),
    /** スタッフのページを開く QR。 */
    mobileQr: () => fetchBlob('/signage/mobile-qr.svg'),
  },
  inventory: {
    list: (q: { q?: string; stopped?: boolean } = {}) => {
      const p = new URLSearchParams();
      if (q.q) p.set('q', q.q);
      if (q.stopped) p.set('stopped', '1');
      return call<InventoryList>(`/inventory?${p.toString()}`);
    },
    get: (id: string) => call<InventoryDetail>(`/inventory/items/${encodeURIComponent(id)}`),
    /** 販売品の相場（第29.24節）。 */
    /** 「終売ではない」として終売の見込みを外す（管理者だけ。第29.24.1節）。 */
    dismissDiscontinued: (id: string) => call<{ ok: true }>(`/inventory/items/${encodeURIComponent(id)}/discontinued/dismiss`, { method: 'POST' }),
    market: (kind: 'sale' | 'purchase' = 'sale') => call<{ available: boolean; reason?: string; checks: InventoryMarketCheck[]; running: boolean }>(`/inventory/market${kind === 'purchase' ? '?kind=purchase' : ''}`),
    /** 相場を調べる。1 品目なら結果を待ち、ほかは待たずに始める。 */
    checkMarket: (itemIds?: string[], kind: 'sale' | 'purchase' = 'sale') => call<{ check?: InventoryMarketCheck; started?: number }>('/inventory/market/check', { method: 'POST', body: JSON.stringify({ ...(itemIds ? { itemIds } : {}), kind }) }),
    /** 品目の相場の結果の履歴（12 か月）。 */
    itemMarket: (id: string) => call<{ checks: InventoryMarketCheck[] }>(`/inventory/items/${encodeURIComponent(id)}/market`),
    /** 品目ごとの減り具合と次の 4 週の見込み（第29.14.1節）。 */
    usage: () => call<{ rows: InventoryUsageRow[] }>('/inventory/usage'),
    /**
     * 品目を作る。はじめの数があれば入庫として記録する。
     *
     * @returns 単位の欄の数をはじめの数として読んだときは、そのことを `note` で返す
     */
    create: (item: Partial<InventoryItem> & { initialQty?: number | null }) =>
      call<{ item: InventoryItemView; note: string | null }>('/inventory/items', { method: 'POST', body: JSON.stringify(item) }),
    update: (id: string, item: Partial<InventoryItem>) =>
      call<{ item: InventoryItem }>(`/inventory/items/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(item) }),
    /** 品目を止める・使うに戻す（管理者）。 */
    setStatus: (id: string, status: 'active' | 'stopped') =>
      call<{ ok: true }>(`/inventory/items/${encodeURIComponent(id)}/status`, { method: 'PUT', body: JSON.stringify({ status }) }),
    /** 品目を削除する（管理者。第29.6.3節）。在庫が 0 で、取り置き・入荷待ちの発注が無いときだけ。 */
    remove: (id: string) => call<{ ok: true; name: string; purged: boolean }>(`/inventory/items/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 削除した直後の品目を元に戻す（削除した本人が 1 時間のうち）。戻せなかったバーコードを返す。 */
    restore: (id: string) => call<{ ok: true; codesTaken: string[] }>(`/inventory/items/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
    removeCode: (id: string, code: string) =>
      call<{ ok: true }>(`/inventory/items/${encodeURIComponent(id)}/codes/${encodeURIComponent(code)}`, { method: 'DELETE' }),
    /**
     * 品目の画像を入れる（入れ直すと置き換える。第29.6.4節）。画像と一覧の縮小は、先に `itemImageBlobs` で縮めておく。
     */
    setPhoto: (id: string, image: Blob, thumb: Blob) => {
      const form = new FormData();
      form.append('image', image, 'image.jpg');
      form.append('thumb', thumb, 'thumb.jpg');
      return postForm<{ item: InventoryItem }>(`/inventory/items/${encodeURIComponent(id)}/photo`, form, 'PUT');
    },
    /** 品目の画像を外す。 */
    removePhoto: (id: string) => call<{ item: InventoryItem }>(`/inventory/items/${encodeURIComponent(id)}/photo`, { method: 'DELETE' }),
    /** 品目の画像の URL（`<img>` に入れる）。画像を入れ直すと `photoFileId` が変わり、URL も変わる。`s` なら一覧の縮小。 */
    photoUrl: (item: { id: string; photoFileId: string | null }, size?: 's') =>
      item.photoFileId ? `/v1/inventory/items/${encodeURIComponent(item.id)}/photo?v=${encodeURIComponent(item.photoFileId)}${size === 's' ? '&size=s' : ''}` : null,
    /** 読んだバーコード・QR から品目か棚を引く（仕様書 第29.11節）。 */
    lookup: (code: string) => call<{
      parsed: { code: string; gtin: string | null; expiresOn: string | null; lot: string | null; kind: 'gs1' | 'ean' | 'other' };
      item: InventoryItem | null; location: InventoryLocation | null;
    }>(`/inventory/lookup?code=${encodeURIComponent(code)}`),
    /** バーコードを読んで調べる（スマホの登録。第29.11.2節）。知らなければ JAN で商品名を調べて案を返す（作らない）。 */
    register: (code: string, opts: { name?: string; force?: boolean } = {}) => call<InventoryRegisterResult>('/inventory/register', { method: 'POST', body: JSON.stringify({ code, ...opts }) }),
    /** 「決定」で品目を作る。 */
    registerCreate: (code: string, input: InventoryRegisterCreate) => call<InventoryRegisterResult>('/inventory/register', { method: 'POST', body: JSON.stringify({ code, ...input, create: true }) }),
    /** 登録した直後の品目を取り消す（入れた数を戻して削除する。作った本人が 1 時間のうち）。 */
    registerUndo: (itemId: string) => call<{ ok: true }>(`/inventory/register/${encodeURIComponent(itemId)}/undo`, { method: 'POST' }),
    addLocation: (warehouse: string, shelf: string) =>
      call<{ location: InventoryLocation }>('/inventory/locations', { method: 'POST', body: JSON.stringify({ warehouse, shelf }) }),
    removeLocation: (id: string) => call<{ ok: true }>(`/inventory/locations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    move: (m: InventoryMoveRequest) => call<InventoryMoveResult>('/inventory/moves', { method: 'POST', body: JSON.stringify(m) }),
    undo: (moveId: string) => call<InventoryMoveResult>(`/inventory/moves/${encodeURIComponent(moveId)}/undo`, { method: 'POST' }),
    /** 使わずに 1 つ開ける（開封後の期限のある品目。第29.8.1節）。省けば使う順で先の未開封のロットから。 */
    openPack: (itemId: string, opts: { locationId?: string; lot?: string } = {}) =>
      call<InventoryMoveResult>(`/inventory/items/${encodeURIComponent(itemId)}/open`, { method: 'POST', body: JSON.stringify(opts) }),
    /** 開封品の期限を直す（ISO の日時。元のロットの使用期限より後にはできない）。 */
    setOpenedExpiry: (lotId: string, expiresAt: string) =>
      call<{ ok: true; item: InventoryItemView }>(`/inventory/lots/${encodeURIComponent(lotId)}/expiry`, { method: 'PUT', body: JSON.stringify({ expiresAt }) }),
    /** CSV・Excel から品目を取り込む。列の見出しは AI が読む（仕様書 第29.6節）。 */
    importFile: async (file: File): Promise<InventoryImportResult> => {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/v1/inventory/import', {
        method: 'POST', credentials: 'same-origin', body: form,
        headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
      });
      const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
      if (!res.ok) throw new ApiError(body.error ?? `エラー (${res.status})`, res.status, false);
      return body as InventoryImportResult;
    },
    /**
     * スマホ用のページを開く QR（仕様書 第29.11.1節）。画面では `<img>` に出す。
     *
     * @returns 画像の URL（`URL.createObjectURL`）。作れなければ `null`
     */
    mobileQrUrl: async (): Promise<string | null> => {
      const blob = await fetchBlob('/inventory/mobile-qr.svg');
      return blob ? URL.createObjectURL(blob) : null;
    },
    /** 棚のラベル（QR）の PDF を保存する（仕様書 第29.7節）。`ids` を省けばすべての場所。 */
    downloadLabels: async (ids?: string[]) => {
      const blob = await fetchBlob(`/inventory/locations/labels.pdf${ids?.length ? `?ids=${ids.map(encodeURIComponent).join(',')}` : ''}`);
      if (!blob) throw new ApiError('ラベルを作れませんでした', 404);
      saveBlob(blob, '棚のラベル.pdf');
    },
    /** 予約との引き当て（仕様書 第29.13節）。今日から先の予約と、日を過ぎた取り置き・品目の分からない予約。 */
    bookings: () => call<{ bookings: InventoryBooking[]; overdue: InventoryBooking[]; unmapped: InventoryBooking[] }>('/inventory/bookings'),
    /** 画面で取り置く。 */
    hold: (b: { itemId: string; qty: number; startsAt: string; externalId?: string; menu?: string }) =>
      call<{ booking: InventoryBooking }>('/inventory/bookings', { method: 'POST', body: JSON.stringify(b) }),
    /** 予約で使った（取り置きを使用の記録にする）。 */
    useBooking: (id: string) => call<{ booking: InventoryBooking }>(`/inventory/bookings/${encodeURIComponent(id)}/use`, { method: 'POST' }),
    /** 予約の取り置きを取り消す。 */
    cancelBooking: (id: string) => call<{ booking: InventoryBooking }>(`/inventory/bookings/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
    /** メニューで使う品目を覚えさせる（`items` が空なら在庫を使わない）。 */
    teachMenu: (menu: string, items: { itemId: string; qty: number }[]) =>
      call<{ ok: true; applied: number }>('/inventory/menus', { method: 'POST', body: JSON.stringify({ menu, items }) }),
    /** Web への公開のまとまりの一覧（管理者。仕様書 第29.12.2節）。 */
    publications: () => call<{ items: InventoryPublicationView[]; max: number }>('/inventory/publications'),
    /** まとまりを足す（名前を省けば「公開 N」）。 */
    createPublication: (name?: string) =>
      call<InventoryPublicationView>('/inventory/publications', { method: 'POST', body: JSON.stringify(name ? { name } : {}) }),
    /** まとまりの名前を変える。 */
    renamePublication: (id: string, name: string) =>
      call<InventoryPublicationView>(`/inventory/publications/${encodeURIComponent(id)}/name`, { method: 'PUT', body: JSON.stringify({ name }) }),
    /** 承認する前の見本（公開されるとおりの中身）。 */
    previewPublication: (scope: InventoryPublicationScope) =>
      call<{ snapshot: InventoryPublicSnapshot }>('/inventory/publications/preview', { method: 'POST', body: JSON.stringify(scope) }),
    /** この内容で公開する（押した管理者が承認者。中身を変えたとき・止めたあとの再開も同じ）。 */
    approvePublication: (id: string, scope: InventoryPublicationScope) =>
      call<InventoryPublicationView>(`/inventory/publications/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(scope) }),
    /** まとまりの公開を止める。 */
    stopPublication: (id: string) => call<InventoryPublicationView>(`/inventory/publications/${encodeURIComponent(id)}/stop`, { method: 'POST' }),
    /** まとまりを削除する（止めてあるものだけ）。 */
    deletePublication: (id: string) => call<{ ok: true }>(`/inventory/publications/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 照らせなかった販売の行の `offset` から 1 ページ分と、すべての数（第6.8節 原則 u14）。 */
    salesUnmatched: (offset = 0) => call<{ items: InventorySaleUnmatched[]; total: number }>(`/inventory/sales-unmatched${offset > 0 ? `?offset=${offset}` : ''}`),
    /** 照らせなかった行に品目を選び、記録する。 */
    resolveSalesUnmatched: (id: string, itemId: string) =>
      call<{ ok: true }>(`/inventory/sales-unmatched/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify({ itemId }) }),
    /** JAN から商品名を引く（Gemini の Google 検索。仕様書 第29.6節）。見つからなければ `found: false`。 */
    jan: (code: string) => call<{ found: boolean; name?: string; maker?: string; category?: string }>(`/inventory/jan/${encodeURIComponent(code)}`),
    /** 仕入先（仕様書 第29.4.1節）。 */
    suppliers: () => call<{ suppliers: InventorySupplier[] }>('/inventory/suppliers'),
    /** 仕入先を足す（`id` があれば直す）。 */
    saveSupplier: (s: Partial<InventorySupplier>) =>
      call<{ supplier: InventorySupplier }>('/inventory/suppliers', { method: 'POST', body: JSON.stringify(s) }),
    /** 見張りの結果（無くなる見込み・残りわずか・使用期限・発注の案。急ぐ順。第29.14節）。 */
    forecast: () => call<{ rows: InventoryForecastRow[] }>('/inventory/forecast'),
    /** 拠点の間の移動の案（第29.25.3節）。倉庫が 1 つの会社ではいつも空。 */
    transfers: () => call<InventoryTransferPlan>('/inventory/transfers'),
    /** 案のとおりに「移した」と記録する。答えの `moveId` を `undo` に渡すと、その日のうちは組ごと戻せる。 */
    recordTransfer: (input: { from: string; to: string; lines: { itemId: string; qty: number }[]; since: string }) =>
      call<{ ok: true; moveId: string }>('/inventory/transfers', { method: 'POST', body: JSON.stringify(input) }),
    /** 倉庫の組を「この間では移さない」にする（`skip` が false なら戻す）。 */
    skipTransfer: (from: string, to: string, skip: boolean) => call<{ ok: true }>('/inventory/transfers/skip', { method: 'PUT', body: JSON.stringify({ from, to, skip }) }),
    /** 発注を始める。メールの仕入先なら「発注の下書き」を起こす（送るのは承認のあと）。 */
    order: (supplierId: string, lines: { itemId: string; qty: number }[]) =>
      call<InventoryOrderResult>('/inventory/orders', { method: 'POST', body: JSON.stringify({ supplierId, lines }) }),
    /** 発注の記録（`open` なら閉じていないものだけ。第29.14.4節）の `offset` から 1 ページ分と、同じ絞り込みでのすべての数（第6.8節 原則 u14）。 */
    orders: (open = true, offset = 0) => {
      const p = new URLSearchParams();
      if (open) p.set('open', '1');
      if (offset > 0) p.set('offset', String(offset));
      // `pending` はページに関係なく、すべての発注待ち（出し直しの判定に使う）
      return call<{ orders: InventoryOrder[]; total: number; pending: { id: string; number: string; supplierId: string | null }[] }>(`/inventory/orders${p.size ? `?${p}` : ''}`);
    },
    /** Web・電話の発注を「発注した」にする。 */
    markOrdered: (id: string) => call<{ order: InventoryOrder }>(`/inventory/orders/${encodeURIComponent(id)}/ordered`, { method: 'POST' }),
    /** 発注を取り消す（社内の記録だけ）。 */
    cancelOrder: (id: string) => call<{ order: InventoryOrder }>(`/inventory/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
    /** 発注書の PDF を開く URL（第29.14.5節）。 */
    orderSheetUrl: (id: string) => `/v1/inventory/orders/${encodeURIComponent(id)}/sheet`,
    /** 納品書の写真か PDF を渡して入庫する（仕様書 第29.9節）。読めなかったときも結果を返す。 */
    slip: async (file: File, locationId?: string): Promise<InventorySlipResult> => {
      const form = new FormData();
      form.append('file', file);
      if (locationId) form.append('locationId', locationId);
      const res = await fetch('/v1/inventory/slips', {
        method: 'POST', credentials: 'same-origin', body: form,
        headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
      });
      const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
      if (!res.ok && !(body as InventorySlipResult).read) throw new ApiError(body.error ?? `エラー (${res.status})`, res.status, false);
      return body as InventorySlipResult;
    },
    /** 棚卸し（仕様書 第29.10節）。 */
    counts: {
      /** 開いている棚卸し（無ければ `open: null`）と、最近の棚卸し。 */
      current: () => call<{ open: InventoryCountView | null; recent: InventoryCount[] }>('/inventory/counts'),
      /** 始める。開いていれば、それを続ける。 */
      start: (scope: InventoryCountScope, value?: string) =>
        call<{ view: InventoryCountView; created: boolean }>('/inventory/counts', { method: 'POST', body: JSON.stringify({ scope, value }) }),
      get: (id: string) => call<InventoryCountView>(`/inventory/counts/${encodeURIComponent(id)}`),
      /** 数える。読むたびに 1 つ足す（`add`）か、数え直して置き換える（`set`）。 */
      count: (id: string, line: { itemId: string; qty?: number; mode?: 'add' | 'set'; unit?: 'unit' | 'pack'; locationId?: string; lot?: string; expiresOn?: string }) =>
        call<{ row: InventoryCountRow }>(`/inventory/counts/${encodeURIComponent(id)}/lines`, { method: 'POST', body: JSON.stringify(line) }),
      /** 差の大きい品目の、考えられる理由（秘書の推測）。 */
      explain: (id: string) => call<{ text: string | null }>(`/inventory/counts/${encodeURIComponent(id)}/explain`, { method: 'POST' }),
      close: (id: string) => call<{ adjusted: number; uncounted: number }>(`/inventory/counts/${encodeURIComponent(id)}/close`, { method: 'POST' }),
      cancel: (id: string) => call<{ ok: true }>(`/inventory/counts/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
      exportFile: async (id: string) => {
        const blob = await fetchBlob(`/inventory/counts/${encodeURIComponent(id)}/export`);
        if (!blob) throw new ApiError('書き出せませんでした', 404);
        saveBlob(blob, `棚卸し-${new Date().toISOString().slice(0, 10)}.csv`);
      },
    },
    /** 品目と数を書き出す。 */
    exportFile: async (format: 'csv' | 'xlsx') => {
      const blob = await fetchBlob(`/inventory/export?format=${format}`);
      if (!blob) throw new ApiError('書き出せませんでした', 403);
      saveBlob(blob, `在庫-${new Date().toISOString().slice(0, 10)}.${format}`);
    },
  },
  /** 人事・給与の担当者（人事区画。仕様書 第30章）。 */
  hr: {
    /** 就業規則を下回る労働条件（第63.19.3節）。比べる就業規則が無ければ `null`。 */
    ruleTerms: () => call<{ check: RuleTermsCheck | null }>('/hr/rule-terms'),
    keepRuleTerms: (key: string) => call<{ check: RuleTermsCheck | null }>('/hr/rule-terms/keep', { method: 'POST', body: JSON.stringify({ key }) }),
    list: () => call<{ employees: HrEmployeeView[]; tasks: HrTask[]; settings: HrSettings }>('/hr/employees'),
    /** `projects` は協力者として担当しているプロジェクトの作業（見られるものだけ。第62.19.1節）。 */
    get: (id: string) => call<{ employee: HrEmployee; terms: HrTerms[]; tasks: HrTask[]; projects?: ProjectForEmployee[] }>(`/hr/employees/${encodeURIComponent(id)}`),
    create: (input: Partial<HrEmployee> & { terms?: Partial<HrTerms> }) =>
      call<{ employee: HrEmployee; tasks: number }>('/hr/employees', { method: 'POST', body: JSON.stringify(input) }),
    update: (id: string, input: Partial<HrEmployee>) =>
      call<{ employee: HrEmployee }>(`/hr/employees/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }),
    addTerms: (id: string, input: Partial<HrTerms>) =>
      call<{ terms: HrTerms }>(`/hr/employees/${encodeURIComponent(id)}/terms`, { method: 'POST', body: JSON.stringify(input) }),
    /** 労働条件通知書の中身と足りない事項（仕様書 第30.5.3節）。 */
    termsNotice: (id: string) => call<{ notice: { items: { label: string; value: string; missing: boolean }[]; missing: string[]; notes: string[] }; texts: HrNoticeSettings }>(`/hr/employees/${encodeURIComponent(id)}/terms-notice`),
    /** 労働条件通知書の PDF を保存させる。書いた会社の定めは次からの既定になる。 */
    termsNoticePdf: async (id: string, notice: HrNoticeSettings, name: string) => {
      const res = await fetch(`/v1/hr/employees/${encodeURIComponent(id)}/terms-notice`, {
        method: 'POST', credentials: 'same-origin', body: JSON.stringify({ notice }),
        headers: { 'content-type': 'application/json', ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
      });
      if (!res.ok) throw new ApiError((await res.json().catch(() => ({})) as { error?: string }).error ?? `エラー (${res.status})`, res.status);
      saveBlob(await res.blob(), `労働条件通知書-${name}.pdf`);
    },
    /** 労務の期限（仕様書 第30.19.1節）。 */
    calendar: (days = 90) => call<{ items: HrDeadline[] }>(`/hr/calendar?days=${days}`),
    /** 顔写真を入れる（縮めた JPEG。第30.5.4節）。 */
    setPhoto: (id: string, photo: Blob) => {
      const form = new FormData();
      form.append('file', photo, 'photo.jpg');
      return postForm<{ photoAt: string }>(`/hr/employees/${encodeURIComponent(id)}/photo`, form, 'PUT');
    },
    /** 顔写真を外す。 */
    deletePhoto: (id: string) => call<{ ok: true }>(`/hr/employees/${encodeURIComponent(id)}/photo`, { method: 'DELETE' }),
    /** 社員証の QR での打刻（仕様書 第30.6.4節）。会社が許しているか・番号も求めるか・発行した人。 */
    badges: () => call<{ allowed: boolean; pin: boolean; badges: { employeeId: string; issuedAt: string }[] }>('/hr/badges'),
    /** 社員証を発行する（作り直すと前の社員証は使えなくなる）。 */
    issueBadge: (id: string) => call<{ issuedAt: string }>(`/hr/employees/${encodeURIComponent(id)}/badge`, { method: 'POST' }),
    revokeBadge: (id: string) => call<{ ok: true }>(`/hr/employees/${encodeURIComponent(id)}/badge`, { method: 'DELETE' }),
    /** 在籍していて社員証の無い人に、まとめて発行する。 */
    issueMissingBadges: () => call<{ issued: number }>('/hr/badges/issue-missing', { method: 'POST' }),
    /** 社員証のカードの PDF をダウンロードする（A4 に 10 枚。`ids` が無ければ社員証のある全員）。 */
    badgeCards: async (ids: string[] = []) => {
      const blob = await fetchBlob(`/hr/badges/cards.pdf${ids.length ? `?ids=${ids.map(encodeURIComponent).join(',')}` : ''}`);
      if (!blob) throw new ApiError('社員証のカードを作れませんでした', 404);
      saveBlob(blob, '社員証.pdf');
    },
    /** 社員証の後に入れる 4 桁の番号を、本人の前で決める。 */
    setEmployeePin: (id: string, pin: string) => call<{ ok: true }>(`/hr/employees/${encodeURIComponent(id)}/pin`, { method: 'PUT', body: JSON.stringify({ pin }) }),
    /** まとめて取り込むときの 1 枚。ファイル名か写真の中の名札で人に当てる（当てられなければ ApiError）。 */
    importPhoto: (name: string, photo: Blob) => {
      const form = new FormData();
      form.append('file', photo, name);
      return postForm<{ employeeId: string; name: string; by: 'file-name' | 'name-tag' }>('/hr/photos/import', form);
    },
    leave: (id: string, leftOn: string, reason: string) =>
      call<{ employee: HrEmployee; tasks: number }>(`/hr/employees/${encodeURIComponent(id)}/leave`, { method: 'POST', body: JSON.stringify({ leftOn, reason }) }),
    setTaskDone: (id: string, done: boolean) =>
      call<{ task: HrTask }>(`/hr/tasks/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ done }) }),
    /** 退職した人の M2Office の利用を、続けるか止めるかを選ぶ（仕様書 第11.14.1節）。 */
    keepLogin: (id: string, keep: boolean) =>
      call<{ task: HrTask }>(`/hr/tasks/${encodeURIComponent(id)}/keep-login`, { method: 'PUT', body: JSON.stringify({ keep }) }),
    /** CSV・Excel から従業員を取り込む。列の見出しは AI が読む（仕様書 第30.5節）。 */
    importFile: async (file: File): Promise<HrImportResult> => {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/v1/hr/import', {
        method: 'POST', credentials: 'same-origin', body: form,
        headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) },
      });
      const body = await res.json().catch(() => ({ error: '通信に失敗しました' }));
      if (!res.ok) throw new ApiError(body.error ?? `エラー (${res.status})`, res.status, false);
      return body as HrImportResult;
    },
    /** 期間の勤怠の一覧（`month`: 締め日の月）。 */
    attendance: (month?: string) => call<{ period: AttPeriod; rows: AttSummaryRow[]; close: AttClose | null }>(`/hr/attendance${month ? `?month=${month}` : ''}`),
    attendanceOf: (employeeId: string, month?: string) =>
      call<{ employee: { id: string; name: string }; period: AttPeriod; days: AttDay[]; totals: AttTotals }>(`/hr/attendance/${encodeURIComponent(employeeId)}${month ? `?month=${month}` : ''}`),
    fixDay: (employeeId: string, date: string, fix: DayFixInput) =>
      call<{ day: AttDay }>(`/hr/attendance/${encodeURIComponent(employeeId)}/days/${date}`, { method: 'PUT', body: JSON.stringify(fix) }),
    closeAttendance: (month: string) => call<{ close: AttClose }>('/hr/attendance/close', { method: 'POST', body: JSON.stringify({ month }) }),
    reopenAttendance: (closeId: string) => call<{ ok: true }>(`/hr/attendance/closes/${encodeURIComponent(closeId)}/reopen`, { method: 'POST' }),
    attendanceBook: async (month: string) => {
      const blob = await fetchBlob(`/hr/attendance/book?month=${month}&format=xlsx`);
      if (!blob) throw new ApiError('書き出せませんでした', 403);
      saveBlob(blob, `出勤簿-${month}.xlsx`);
    },
    leaveOverview: () => call<{ rows: { employeeId: string; name: string; balance: LeaveBalance; lowAttendance: number | null; takes: LeaveTake[] }[] }>('/hr/leave'),
    /** 担当者が有給の取得を記録する（締めた期間も入れられる）。 */
    takeLeave: (employeeId: string, date: string, days: number) =>
      call<{ remaining: number }>(`/hr/leave/${encodeURIComponent(employeeId)}/takes`, { method: 'POST', body: JSON.stringify({ date, days }) }),
    /** 担当者が有給の取得を取り消す。 */
    cancelTake: (id: string) => call<{ ok: true }>(`/hr/leave/takes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    addGrant: (employeeId: string, grantedOn: string, days: number, note: string) =>
      call<{ grant: LeaveGrant }>(`/hr/leave/${encodeURIComponent(employeeId)}/grants`, { method: 'POST', body: JSON.stringify({ grantedOn, days, note }) }),
    leaveRegister: async () => {
      const blob = await fetchBlob('/hr/leave/register?format=xlsx');
      if (!blob) throw new ApiError('書き出せませんでした', 403);
      saveBlob(blob, `年次有給休暇管理簿-${new Date().toISOString().slice(0, 10)}.xlsx`);
    },
    users: () => call<{ users: { id: string; name: string; email: string }[] }>('/hr/users'),
    /** 給与（段 3。仕様書 第30.10.1節）。 */
    payroll: {
      employee: (id: string) => call<{ profile: HrPayrollProfile; standardPays: HrStandardPay[]; family: HrFamilyMember[] }>(`/hr/payroll/employees/${encodeURIComponent(id)}`),
      saveProfile: (id: string, patch: Partial<HrPayrollProfile>) =>
        call<{ profile: HrPayrollProfile }>(`/hr/payroll/employees/${encodeURIComponent(id)}/profile`, { method: 'PUT', body: JSON.stringify(patch) }),
      addStandardPay: (id: string, fromMonth: string, pay: number) =>
        call<{ standardPay: HrStandardPay; grade: number }>(`/hr/payroll/employees/${encodeURIComponent(id)}/standard-pay`, { method: 'POST', body: JSON.stringify({ fromMonth, pay }) }),
      addFamily: (id: string, m: Partial<HrFamilyMember>) =>
        call<{ member: HrFamilyMember }>(`/hr/payroll/employees/${encodeURIComponent(id)}/family`, { method: 'POST', body: JSON.stringify(m) }),
      removeFamily: (id: string, memberId: string) =>
        call<{ ok: true }>(`/hr/payroll/employees/${encodeURIComponent(id)}/family/${encodeURIComponent(memberId)}`, { method: 'DELETE' }),
      runs: (month?: string) => call<{ runs: PayRun[]; schedule: { payDate: string; period: { start: string; end: string; label: string } } | null }>(`/hr/payroll/runs${month ? `?month=${month}` : ''}`),
      calculate: (month: string) => call<{ run: PayRun; slips: PaySlip[] }>('/hr/payroll/runs', { method: 'POST', body: JSON.stringify({ month }) }),
      run: (id: string) => call<{ run: PayRun; slips: PaySlip[]; blockers: PayCheck[]; canConfirm: boolean; adjustments: PayAdjustment[] }>(`/hr/payroll/runs/${encodeURIComponent(id)}`),
      /** 調整の行（仕様書 第30.10.4節）。 */
      addAdjustment: (a: Partial<PayAdjustment>) => call<{ adjustment: PayAdjustment }>('/hr/payroll/adjustments', { method: 'POST', body: JSON.stringify(a) }),
      removeAdjustment: (id: string, kind: 'monthly' | 'bonus', month: string) =>
        call<{ ok: true }>(`/hr/payroll/adjustments/${encodeURIComponent(id)}?kind=${kind}&month=${month}`, { method: 'DELETE' }),
      /** 賞与（仕様書 第30.11.1節）。 */
      bonus: (month: string) => call<{ plan: BonusPlan & { saved: boolean }; employees: { id: string; name: string }[] }>(`/hr/payroll/bonus?month=${month}`),
      saveBonus: (plan: Partial<BonusPlan>) => call<{ plan: BonusPlan }>('/hr/payroll/bonus', { method: 'PUT', body: JSON.stringify(plan) }),
      calculateBonus: (month: string) => call<{ run: PayRun; slips: PaySlip[] }>('/hr/payroll/bonus/calculate', { method: 'POST', body: JSON.stringify({ month }) }),
      bonusReport: async (id: string, date: string) => {
        const blob = await fetchBlob(`/hr/payroll/runs/${encodeURIComponent(id)}/bonus-report?format=xlsx`);
        if (!blob) throw new ApiError('賞与支払届の下書きを出せませんでした', 400);
        saveBlob(blob, `賞与支払届（下書き）-${date}.xlsx`);
      },
      /** 年末調整（仕様書 第30.15.1節）。 */
      yea: (year: number) => call<{ rows: { employeeId: string; name: string; target: boolean; reason: string | null; submittedAt: string | null; checkedAt: string | null; problems: string[] }[]; runs: PayRun[]; decemberConfirmed: boolean }>(`/hr/yea?year=${year}`),
      yeaRequest: (year: number) => call<{ sent: number }>('/hr/yea/request', { method: 'POST', body: JSON.stringify({ year }) }),
      yeaCalculate: (year: number, payDate: string) => call<{ run: PayRun; slips: PaySlip[] }>('/hr/yea/calculate', { method: 'POST', body: JSON.stringify({ year, payDate }) }),
      yeaDeclaration: (employeeId: string, year: number) => call<{ declaration: YeaDeclarationView }>(`/hr/yea/${encodeURIComponent(employeeId)}?year=${year}`),
      yeaSave: (employeeId: string, year: number, data: YeaDeclaration) => call<{ declaration: YeaDeclarationView }>(`/hr/yea/${encodeURIComponent(employeeId)}`, { method: 'PUT', body: JSON.stringify({ year, data }) }),
      yeaCheck: (employeeId: string, year: number, checked: boolean) => call<{ ok: true }>(`/hr/yea/${encodeURIComponent(employeeId)}/check`, { method: 'POST', body: JSON.stringify({ year, checked }) }),
      yeaWithholding: async (employeeId: string, year: number, name: string) => {
        const blob = await fetchBlob(`/hr/yea/${encodeURIComponent(employeeId)}/withholding.pdf?year=${year}`);
        if (!blob) throw new ApiError('源泉徴収票を出せませんでした', 404);
        saveBlob(blob, `源泉徴収票-${year}-${name}.pdf`);
      },
      yeaReport: async (year: number) => {
        const blob = await fetchBlob(`/hr/yea/report?year=${year}&format=xlsx`);
        if (!blob) throw new ApiError('書き出せませんでした', 403);
        saveBlob(blob, `源泉徴収票・給与支払報告書（下書き）-${year}.xlsx`);
      },
      /** 社会保険（仕様書 第30.12.1節）。 */
      social: (year: number) => call<{
        year: number; regular: SocialDetermination[]; changes: SocialDetermination[]; events: SocialEvent[]; eligibility: InsuranceEligibility[];
        specificOffice: { value: boolean; auto: boolean; insured: number; size: number }; rules: { version: string; reviewed: boolean } | null;
      }>(`/hr/social?year=${year}`),
      /** 届出の下書き（表計算）を作って保存させる。標準報酬月額に入れた人数を返す。 */
      socialReport: async (kind: 'regular' | 'change' | 'acquire' | 'lose' | 'age70', name: string, year?: number): Promise<number> => {
        const path = kind === 'regular' ? `/hr/social/regular/report?year=${year}` : kind === 'change' ? '/hr/social/change/report' : `/hr/social/events/${kind}/report`;
        const { blob, headers } = await postBlob(path);
        saveBlob(blob, `${name}（下書き）.xlsx`);
        return Number(headers.get('x-applied') ?? 0);
      },
      /** シフト（仕様書 第30.6.2節）。`month` は締め日の月（省略すれば次の期間）。 */
      shifts: (month?: string) => call<ShiftView>(`/hr/shifts${month ? `?month=${month}` : ''}`),
      shiftSettings: (patch: Partial<HrShiftSettings>) => call<HrShiftSettings>('/hr/shifts/settings', { method: 'PUT', body: JSON.stringify(patch) }),
      shiftGenerate: (month: string) => call<ShiftView>('/hr/shifts/generate', { method: 'POST', body: JSON.stringify({ month }) }),
      shiftCell: (month: string, employeeId: string, date: string, patternId: string | null) =>
        call<ShiftView>('/hr/shifts/cell', { method: 'PUT', body: JSON.stringify({ month, employeeId, date, patternId }) }),
      shiftPublish: (month: string) => call<ShiftView>('/hr/shifts/publish', { method: 'POST', body: JSON.stringify({ month }) }),
      /** 日ごとのシフト（時間の帯。仕様書 第30.6.2節）。`span` は day・week・period。 */
      shiftBoard: (date: string, span: 'day' | 'week' | 'period' = 'day') => call<ShiftBoard>(`/hr/shifts/board?date=${date}&span=${span}`),
      /** 張り出し用の PDF をダウンロードする（A4 横・1 日 1 枚）。 */
      shiftBoardPdf: async (date: string, span: 'day' | 'week' | 'period') => {
        const blob = await fetchBlob(`/hr/shifts/board/pdf?date=${date}&span=${span}`);
        if (!blob) throw new ApiError('シフト表の PDF を作れませんでした', 404);
        saveBlob(blob, `シフト表-${date}${span === 'day' ? '' : span === 'week' ? '-週' : '-期間'}.pdf`);
      },
      /** 1 年単位の変形労働時間制・フレックスタイム制・共有の端末（仕様書 第30.6.3節）。 */
      workSystems: () => call<WorkSystemsView>('/hr/work-systems'),
      saveWorkSystems: (patch: { annual?: Partial<HrAnnualSettings>; flex?: Partial<HrFlexSettings>; terminal?: Partial<HrTerminalSettings> }) =>
        call<Pick<WorkSystemsView, 'annual' | 'flex' | 'terminal'>>('/hr/work-systems', { method: 'PUT', body: JSON.stringify(patch) }),
      claimTerminal: (code: string, name: string) => call<{ terminal: WorkSystemsView['terminals'][number] }>('/hr/terminals', { method: 'POST', body: JSON.stringify({ code, name }) }),
      removeTerminal: (id: string) => call<{ ok: true }>(`/hr/terminals/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      /** 労働保険の年度更新（仕様書 第30.13.1節）。 */
      labor: (year: number) => call<LaborInsuranceView>(`/hr/labor-insurance?year=${year}`),
      laborSave: (year: number, patch: Partial<LaborInsuranceData>) => call<LaborInsuranceView>('/hr/labor-insurance', { method: 'PUT', body: JSON.stringify({ year, ...patch }) }),
      laborReport: async (year: number) => {
        const { blob } = await postBlob(`/hr/labor-insurance/report?year=${year}`);
        saveBlob(blob, `労働保険の年度更新（下書き）-${year}.xlsx`);
      },
      /** 確定した月の給与の訂正の回を作る。 */
      correction: (id: string, payDate: string) => call<{ run: PayRun; slips: PaySlip[] }>(`/hr/payroll/runs/${encodeURIComponent(id)}/correction`, { method: 'POST', body: JSON.stringify({ payDate }) }),
      /** 確定する（管理者。お金の確定。仕様書 第30.10.3節）。 */
      confirm: (id: string) => call<{ run: PayRun; published: number; pdf: string[] }>(`/hr/payroll/runs/${encodeURIComponent(id)}/confirm`, { method: 'POST' }),
      requestConfirm: (id: string) => call<{ sent: number }>(`/hr/payroll/runs/${encodeURIComponent(id)}/request`, { method: 'POST' }),
      /** 振込データ（全銀協の形式）を作って保存させる。入らなかった人を返す。 */
      transfer: async (id: string, month: string): Promise<{ count: number; excluded: string[] }> => {
        const { blob, headers } = await postBlob(`/hr/payroll/runs/${encodeURIComponent(id)}/transfer`);
        saveBlob(blob, `振込データ-${month}.txt`);
        const ex = decodeURIComponent(headers.get('x-transfer-excluded') ?? '');
        return { count: Number(headers.get('x-transfer-count') ?? 0), excluded: ex ? ex.split('、') : [] };
      },
      slipPdf: async (slipId: string, name: string) => {
        const blob = await fetchBlob(`/hr/payroll/slips/${encodeURIComponent(slipId)}/pdf`);
        if (!blob) throw new ApiError('明細の PDF を出せませんでした', 404);
        saveBlob(blob, name);
      },
      ledger: async (year: number, format: 'csv' | 'xlsx') => {
        const blob = await fetchBlob(`/hr/payroll/ledger?year=${year}&format=${format}`);
        if (!blob) throw new ApiError('書き出せませんでした', 403);
        saveBlob(blob, `賃金台帳-${year}.${format}`);
      },
      readNotice: (file: File) => {
        const form = new FormData();
        form.append('file', file);
        return postForm<{ applied: { employeeId: string; name: string; fiscalYear: number; june: number; monthly: number }[]; skipped: { name: string; reason: string }[] }>('/hr/payroll/resident-tax/read', form);
      },
      trial: (month: string, file: File) => {
        const form = new FormData();
        form.append('month', month);
        form.append('file', file);
        return postForm<{ run: PayRun; slips: PaySlip[] }>('/hr/payroll/trials', form);
      },
    },
    /** 労働者名簿を書き出す。 */
    roster: async (format: 'csv' | 'xlsx') => {
      const blob = await fetchBlob(`/hr/roster?format=${format}`);
      if (!blob) throw new ApiError('書き出せませんでした', 403);
      saveBlob(blob, `労働者名簿-${new Date().toISOString().slice(0, 10)}.${format}`);
    },
    /** 帳簿をまとめて ZIP で書き出す（管理者。解約のときに渡す。仕様書 第30.17節）。ファイルの数を返す。 */
    books: async (): Promise<number> => {
      const { blob, headers } = await postBlob('/hr/books/export');
      saveBlob(blob, `人事・給与の帳簿-${new Date().toISOString().slice(0, 10)}.zip`);
      return Number(headers.get('x-books-files') ?? 0);
    },
  },
  /** 本人の「給与・勤怠」（人事・給与の段 2。仕様書 第30.25節）。 */
  myHr: {
    get: (month?: string) => call<MyHrView>(`/me/hr${month ? `?month=${month}` : ''}`),
    punch: (kind: AttPunchKind, source: 'screen' | 'mobile' = 'screen') => call<{ punch: { at: string } }>('/me/hr/punch', { method: 'POST', body: JSON.stringify({ kind, source }) }),
    /** 共有の端末の QR を読んで打刻する（仕様書 第30.6.3節）。QR の期限が切れていれば 410。 */
    terminalPunch: (kind: AttPunchKind, terminal: string) => call<{ punch: { at: string }; terminal: { name: string } }>('/me/hr/punch', { method: 'POST', body: JSON.stringify({ kind, terminal }) }),
    /** 読んだ QR の端末の名前と、今の打刻の状態。 */
    terminal: (t: string) => call<{ terminal: { name: string }; state: MyHrView['state'] }>(`/me/hr/terminal?t=${encodeURIComponent(t)}`),
    /** 共有の端末で、名前と番号で打刻するときの番号を決める（4 桁）。 */
    setPin: (pin: string) => call<{ ok: true }>('/me/hr/pin', { method: 'PUT', body: JSON.stringify({ pin }) }),
    /** 受付係に呼ばれる名前（呼び名・愛称）を決める（仕様書 第30.6.4節）。空なら名字に「さん」。 */
    setCallName: (callName: string) => call<{ callName: string }>('/me/hr/call-name', { method: 'PUT', body: JSON.stringify({ callName }) }),
    /** 自分の社員証の QR（SVG）。発行されていなければ null。 */
    badgeQr: () => fetchBlob('/me/hr/badge.svg'),
    fixDay: (date: string, fix: DayFixInput) => call<{ day: AttDay }>(`/me/hr/days/${date}`, { method: 'PUT', body: JSON.stringify(fix) }),
    leave: (date: string, days: number) => call<{ remaining: number }>('/me/hr/leave', { method: 'POST', body: JSON.stringify({ date, days }) }),
    cancelLeave: (id: string) => call<{ ok: true }>(`/me/hr/leave/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 自分のシフトと休みの希望（仕様書 第30.6.2節）。 */
    shifts: () => call<{ periods: { period: { start: string; end: string; label: string }; published: boolean; shifts: HrShift[]; requests: string[]; canRequest: boolean }[]; patterns: HrShiftSettings['patterns'] }>('/me/hr/shifts'),
    shiftRequest: (date: string, on: boolean) => call<{ ok: true }>('/me/hr/shift-requests', { method: 'PUT', body: JSON.stringify({ date, on }) }),
    /** 給与明細（段 4。画面で受け取るには本人の同意が要る）。 */
    payslips: () => call<{ consentAt: string | null; slips: MySlipSummary[] }>('/me/hr/payslips'),
    payslip: (id: string) => call<{ slip: PaySlip & { run: { payMonth: string; payDate: string; periodStart: string; periodEnd: string } }; diff: string | null; previousNet: number | null }>(`/me/hr/payslips/${encodeURIComponent(id)}`),
    payslipPdf: async (id: string, month: string) => {
      const blob = await fetchBlob(`/me/hr/payslips/${encodeURIComponent(id)}/pdf`);
      if (!blob) throw new ApiError('明細の PDF を出せませんでした', 404);
      saveBlob(blob, `給与明細-${month}.pdf`);
    },
    consent: (consent: boolean) => call<{ consentAt: string | null }>('/me/hr/payslip-consent', { method: 'PUT', body: JSON.stringify({ consent }) }),
    /** 年末調整の申告（仕様書 第30.15.1節）。 */
    yea: (year: number) => call<YeaSelfView>(`/me/hr/yea?year=${year}`),
    saveYea: (year: number, data: YeaDeclaration, submit: boolean) => call<{ declaration: YeaDeclarationView }>('/me/hr/yea', { method: 'PUT', body: JSON.stringify({ year, data, submit }) }),
    readCertificate: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return postForm<CertificateReading>('/me/hr/yea/certificate', form);
    },
    withholdingPdf: async (year: number) => {
      const blob = await fetchBlob(`/me/hr/yea/withholding.pdf?year=${year}`);
      if (!blob) throw new ApiError('源泉徴収票を出せませんでした', 404);
      saveBlob(blob, `源泉徴収票-${year}.pdf`);
    },
  },
  /** 会話の要約（仕様書 第11.9.6節）。 */
  myConversationDigests: () => call<{ items: { day: string; summary: string }[] }>('/me/conversation-digests'),
  /** 会話ログ（仕様書 第11.9.4.1節）。本人のやり取りだけが返る。 */
  myConversations: (query = '', offset = 0) => {
    const p = new URLSearchParams();
    if (query) p.set('q', query);
    if (offset > 0) p.set('offset', String(offset));
    return call<{ items: ConversationView[]; total: number }>(`/me/conversations${p.size ? `?${p}` : ''}`);
  },
  deleteConversation: (id: string) => call(`/me/conversations/${id}`, { method: 'DELETE' }),
  clearConversations: () => call<{ removed: number }>('/me/conversations', { method: 'DELETE' }),
  /** 記憶とデータ（仕様書 第6.5.4節）。本人の記憶だけが返る。 */
  myMemories: () => call<{ items: MemoryView[] }>('/me/memories'),
  /** 秘書の成長（本人の像と数。仕様書 第11.13.3節）。 */
  /** 進んでいる案件ノート（仕様書 第11.13.5節）。 */
  myCases: (offset = 0) => call<{ total: number; items: { id: string; title: string; state: string; nextStep: string; dueOn: string | null; lastDay: string; mailCategory: { id: string; name: string } | null }[] }>(`/me/cases${offset > 0 ? `?offset=${offset}` : ''}`),
  deleteCase: (id: string) => call<{ ok: true }>(`/me/cases/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  myGrowth: () => call<{
    profile: { body: string; updatedAt: string } | null; memories: number; preferences: number; learnedThisWeek: number; promoted: number;
    /** 秘書への直しの数（今週・先週・頼んだ 100 件あたり。第11.13.7節）。 */
    corrections: { thisWeek: number; lastWeek: number | null; per100: number | null } | null;
  }>('/me/growth'),
  deleteMemory: (id: string) => call(`/me/memories/${id}`, { method: 'DELETE' }),
  updateMemory: (id: string, text: string) =>
    call(`/me/memories/${id}`, { method: 'PATCH', body: JSON.stringify({ text }) }),
  clearMemories: () => call<{ removed: number }>('/me/memories', { method: 'DELETE' }),
  /** 整理でしまった記憶と、戻す（仕様書 第11.11.4節）。 */
  myArchivedMemories: () => call<{ items: MemoryView[] }>('/me/memories/archived'),
  restoreMemory: (id: string) => call(`/me/memories/${id}/restore`, { method: 'POST' }),
  saveDisplayName: (displayName: string) =>
    call('/me/profile', { method: 'PATCH', body: JSON.stringify({ displayName }) }),
  mySessions: () => call<{ items: {
    id: string; provider: string; userAgent: string | null; createdAt: string; lastSeenAt: string; current: boolean;
  }[] }>('/me/sessions'),
  revokeSession: (id: string) => call(`/me/sessions/${id}`, { method: 'DELETE' }),
  myGoogle: () => call<MyGoogle>('/me/google'),
  /** AI のための Google の許可と、Google の確かめへの答え（仕様書 第14.3.6節）。 */
  myGoogleAgent: () => call<MyGoogleAgentView>('/me/google-agent'),
  connectGoogleAgent: () => call<{ url: string }>('/me/google-agent/connect', { method: 'POST', body: '{}' }),
  disconnectGoogleAgent: () => call<{ ok: true }>('/me/google-agent', { method: 'DELETE' }),
  answerGoogle: (approvalId: string, choice: string) =>
    call<{ runId: string; denied: boolean }>('/me/google-agent/answer', { method: 'POST', body: JSON.stringify({ approvalId, choice }) }),
  /**
   * Google と接続する（同意の画面の URL を返す）。`extra` は使う人だけに求める権限（`contacts`。仕様書 第27.15節）、
   * `back` は戻る画面（`/cards` か `/cards/<ID>`）。
   */
  /** Chat の控えを届けられるかの様子（第6.5.5.2.1節）。 */
  chatCopyStatus: () => call<{ appReady: boolean; dmReady: boolean }>('/me/notifications/chat'),
  /** 本人と会社の Chat アプリの個別メッセージの場所を用意する。Google の許可が足りなければ `needsScope`。 */
  chatCopySetup: () => call<{ ok: true } | { needsScope: string }>('/me/notifications/chat/setup', { method: 'POST', body: '{}' }),
  connectGoogle: (opts: { extra?: string[]; back?: string } = {}) =>
    call<{ url: string }>('/me/google/connect', { method: 'POST', body: JSON.stringify(opts) }),
  checkGoogle: () => call<{ ok: boolean; error?: string }>('/me/google/check', { method: 'POST' }),
  disconnectGoogle: () => call<{ ok: true; revokedAtGoogle: boolean; stoppedRuns: number; purgedRuns: number }>('/me/google', { method: 'DELETE' }),
  /** 取り消すと止まる業務と、飛ばす定時実行の数（仕様書 第6.5.2.1節）。 */
  googleImpact: () => call<{ runs: { runId: string; agentName: string; status: string }[]; schedules: number }>('/me/google/impact'),
  /** 本人のアバターを入れる（縮めた JPEG。仕様書 第6.5.1.2節）。 */
  setMyPhoto: (photo: Blob) => {
    const form = new FormData();
    form.append('file', photo, 'avatar.jpg');
    return postForm<{ photo: string }>('/me/photo', form, 'PUT');
  },
  /** 本人が入れたアバターを削除する（Google の写真に戻る）。 */
  deleteMyPhoto: () => call<{ ok: true }>('/me/photo', { method: 'DELETE' }),
  myUsage: () => call<{
    seat: string; thisMonth: { runs: number; costJpy: number }; availableAgents: number;
    /** 今月の本人の AI の利用（円・概算）と 1 人の上限（第6.6.2節）。 */
    ai?: { usedJpy: number; limitJpy: number | null } | null;
    compartments: string[]; groups: string[]; plan: null;
    /** 画面に出す区画の名前（説明があれば説明。第6.5.7節）。 */
    compartmentLabels?: string[];
  }>('/me/usage'),
  readNotification: (id: string) => call(`/notifications/${id}/read`, { method: 'POST' }),
  /** お知らせを消す（本人の分だけ。仕様書 第6.5.5節）。 */
  deleteNotification: (id: string) => call<{ ok: true }>(`/notifications/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteNotifications: (ids: string[]) => call<{ deleted: number }>('/notifications/delete', { method: 'POST', body: JSON.stringify({ ids }) }),
  schedules: () => call<{ items: ScheduleView[] }>('/schedules'),
  createSchedule: (agentId: string, rule: ScheduleRule, input: Record<string, unknown> = {}) =>
    call<ScheduleView>('/schedules', { method: 'POST', body: JSON.stringify({ agentId, rule, input }) }),
  updateSchedule: (id: string, patch: { enabled?: boolean; rule?: ScheduleRule; input?: Record<string, unknown> }) =>
    call<ScheduleView>(`/schedules/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteSchedule: (id: string) => call(`/schedules/${id}`, { method: 'DELETE' }),
  triggerSchedule: (id: string) => call(`/schedules/${id}/trigger`, { method: 'POST' }),
  admin: {
    usage: () => call<{
      items: { agentId: string; name: string; runs: number; costJpy: number; tokens: number }[];
      total: { runs: number; costJpy: number }; note: string | null;
    }>('/admin/usage'),
    // ローカルの形の「機械」（仕様書 第8.6.7節）。機械の管理者の画面も同じ形の口を使う（api.machineAdmin）
    ...machineFns('/admin/machine'),
    /** サポートの閲覧の申請（仕様書 第23.6.1節）。 */
    supportAccess: () => call<{ items: SupportGrant[] }>('/admin/support'),
    approveSupport: (id: string, hours: number) => call<{ item: SupportGrant }>(`/admin/support/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify({ hours }) }),
    denySupport: (id: string) => call<{ item: SupportGrant }>(`/admin/support/${encodeURIComponent(id)}/deny`, { method: 'POST', body: '{}' }),
    revokeSupport: (id: string) => call<{ item: SupportGrant }>(`/admin/support/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: '{}' }),
    /** AI の利用と上限（仕様書 第6.6.2節）。月ごとの合計と、1 か月（省くと今月）の用途ごと・人ごと。費用は概算。 */
    aiUsage: (month?: string) => call<AiUsageView>(`/admin/ai-usage${month ? `?month=${month}` : ''}`),
    /** 秘書が答えられなかった問い（仕様書 第11.13.6節）。誰が聞いたかは無い。 */
    knowledgeGaps: () => call<{ items: { question: string; count: number; lastAt: string; answered: { knowledgeId: string; title: string } | null }[]; keepDays: number }>('/admin/knowledge/gaps'),
    dismissKnowledgeGap: (question: string) => call<{ ok: true }>('/admin/knowledge/gaps/dismiss', { method: 'POST', body: JSON.stringify({ question }) }),
    /** 効果の欄の数字（仕様書 第6.7.13節）。推計の削減時間とすべての AI の費用。人ごとの数字は無い。 */
    effect: (period: EffectPeriod) => call<{ figures: EffectFigures }>(`/admin/effect?period=${period}`),
    effectReports: () => call<{ reports: EffectReportBrief[] }>('/admin/effect/reports'),
    /** 効果のレポート（数字と文、コピーする Markdown）。 */
    effectReport: (id: string) => call<{ report: EffectReport; markdown: string }>(`/admin/effect/reports/${encodeURIComponent(id)}`),
    /** 今月（ここまで）か先月のレポートを作る（同じ月は置き換える）。 */
    createEffectReport: (month: 'this' | 'last') => call<{ report: EffectReport }>('/admin/effect/reports', { method: 'POST', body: JSON.stringify({ month }) }),
    /** Google ドキュメントに書き出す（本人の Google の接続）。 */
    /** 実行の一覧の `offset` から 1 ページ分と、すべての数（第6.8節 原則 u14）。 */
    /** 実行の一覧（1 年まで）。起動経路・状態・業務・人で絞れる（仕様書 第6.6.8.2節）。 */
    runs: (filter: AdminRunFilter = {}, offset = 0) => {
      const q = new URLSearchParams(Object.entries({ ...filter, ...(offset > 0 ? { offset: String(offset) } : {}) }).filter(([, v]) => v) as [string, string][]).toString();
      return call<{ items: AdminRun[]; total: number; choices: AdminRunChoices }>(`/admin/runs${q ? `?${q}` : ''}`);
    },
    /** 会社の全員の定時実行（仕様書 第6.6.8.2節）。見るだけ。 */
    schedules: () => call<{ items: AdminSchedule[] }>('/admin/schedules'),
    /** 実行 1 件の状態だけ（仕様書 第6.6.8節）。**中身は返らない。** */
    runStatus: (id: string) => call<AdminRunStatus>(`/admin/runs/${id}`),
    users: () => call<{ items: User[] }>('/admin/users'),
    /** 監査ログ（仕様書 第6.6.8.1節）。期間・人・操作の種類で絞る。 */
    audit: (q: AuditFilter = {}) => call<{
      items: AuditRowView[]; hasMore: boolean; people: { id: string; name: string }[]; categories: { id: string; label: string }[];
    }>(`/admin/audit-events?${auditParams(q)}`),
    downloadAudit: downloadAuditCsv,
    connections: () => call<ConnectionSettings>('/admin/connections'),
    /** 外部のアプリの一覧と、この会社で選べる機能（仕様書 第13.4.1節）。鍵は返らない。 */
    apps: () => call<{ items: ExternalApp[]; max: number; functions: AppFunctionInfo[]; options: AppSettingOptions }>('/admin/apps'),
    /** 外部のアプリを登録する。鍵はこの答えでだけ返る。 */
    createApp: (name: string) => call<{ app: ExternalApp; key: string }>('/admin/apps', { method: 'POST', body: JSON.stringify({ name }) }),
    /** 外部のアプリの名前を変える（承認し直さない）。 */
    renameApp: (id: string, name: string) => call<ExternalApp>(`/admin/apps/${encodeURIComponent(id)}/name`, { method: 'PUT', body: JSON.stringify({ name }) }),
    /** この内容で許す（機能と機能ごとの設定を承認する）。 */
    approveApp: (id: string, functions: AppFunctionId[], settings: AppSettings) =>
      call<ExternalApp>(`/admin/apps/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ functions, settings }) }),
    /** そのアプリから届いた配信の依頼（宛先は出さない）の `offset` から 1 ページ分と、すべての数（第6.8節 原則 u14）。 */
    appDeliveries: (id: string, offset = 0) =>
      call<{ items: DeliveryView[]; total: number }>(`/admin/apps/${encodeURIComponent(id)}/deliveries${offset > 0 ? `?offset=${offset}` : ''}`),
    /** 鍵を出し直す（前の鍵はすぐ使えなくなる）。 */
    rekeyApp: (id: string) => call<{ app: ExternalApp; key: string }>(`/admin/apps/${encodeURIComponent(id)}/rekey`, { method: 'POST' }),
    /** 外部のアプリを止める・動かす。 */
    setAppStatus: (id: string, on: boolean) => call<ExternalApp>(`/admin/apps/${encodeURIComponent(id)}/${on ? 'resume' : 'stop'}`, { method: 'POST' }),
    /** 外部のアプリを削除する（止めてあるものだけ）。 */
    deleteApp: (id: string) => call<{ ok: true }>(`/admin/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 機能「商品の一覧を読む」の見本（アプリに渡るとおりの一覧）。 */
    previewCatalog: (scope: InventoryCatalogScope) =>
      call<{ items: InventorySalesItemView[] }>('/admin/apps/preview/inventory-catalog', { method: 'POST', body: JSON.stringify(scope) }),
    saveGemini: (v: { mode: 'platform' | 'byok'; apiKey?: string; models?: Record<string, string> }) =>
      call('/admin/connections/gemini', { method: 'PUT', body: JSON.stringify(v) }),
    deleteGeminiKey: () => call('/admin/connections/gemini/key', { method: 'DELETE' }),
    /** 会社の AI の方針（仕様書 第16.3.7.1節）。ローカルの方針はローカルの形でだけ選べる。 */
    saveAiPolicy: (mode: 'cloud' | 'local-first' | 'local-only') =>
      call<{ ok: true }>('/admin/connections/ai-policy', { method: 'PUT', body: JSON.stringify({ mode }) }),
    /** ローカル AI に届くかを確かめる。 */
    testLocalLlm: () => call<{ ok: boolean; models?: string[]; error?: string }>('/admin/connections/local-llm/test', { method: 'POST', body: JSON.stringify({}) }),
    testGemini: (kind: 'text' | 'live') =>
      call<{ ok: boolean; ms: number; error?: string; source: string; model: string }>('/admin/connections/gemini/test', { method: 'POST', body: JSON.stringify({ kind }) }),
    /**
     * 会社の OAuth クライアントを保存する。保存の前に Google で組を確かめ、誤りなら保存せずに断る（仕様書 第14.3.3節）。
     *
     * @returns 判定と、保存のボタンの横に出す文
     */
    /** ドライブの写真を選ぶ画面（Google Picker）の API キー。空なら消す（仕様書 第41.19.2節）。 */
    saveGooglePickerKey: (apiKey: string) => call<{ ok: true }>('/admin/connections/google/picker', { method: 'PUT', body: JSON.stringify({ apiKey }) }),
    /** 「有効にした」（足りない API の行を消す。第6.6.2節）。 */
    clearGoogleApiGap: (service: string) => call<{ ok: true }>(`/admin/connections/google/api-gaps/${encodeURIComponent(service)}`, { method: 'DELETE' }),
    /** 通知の控えを送る会社の Chat アプリの鍵（サービスアカウントの JSON）を登録する・消す（第6.5.5.2.1節）。 */
    saveChatAppKey: (key: string) => call<{ ok: true; clientEmail: string }>('/admin/connections/google/chat-app', { method: 'PUT', body: JSON.stringify({ key }) }),
    deleteChatAppKey: () => call<{ ok: true }>('/admin/connections/google/chat-app', { method: 'DELETE' }),
    /** Chat で秘書に頼む受け口の URL を作る（作り直すと前の URL は使えない。URL はこのときだけ返る。第10.16.3節）。 */
    createChatHook: () => call<{ ok: true; url: string }>('/admin/connections/google/chat-app/hook', { method: 'POST' }),
    deleteChatHook: () => call<{ ok: true }>('/admin/connections/google/chat-app/hook', { method: 'DELETE' }),
    /** Chat の出来事を取りに行く Cloud Pub/Sub の購読（ローカル・自社運用。空で外す）。 */
    saveChatSubscription: (subscription: string) => call<{ ok: true }>('/admin/connections/google/chat-app/subscription', { method: 'PUT', body: JSON.stringify({ subscription }) }),
    /** Google のログインの記録の担当の許可の状態（不正の兆しの見張りの段 3）。 */
    googleLoginAudit: () => call<GoogleLoginAuditStatus>('/admin/connections/google/login-audit'),
    /** 担当の許可をつなぐ（Google の認可の画面の URL。見本の会社ではすぐつなぐ）。 */
    connectGoogleLoginAudit: (back?: '/setup') => call<{ url?: string; connected?: true }>('/admin/connections/google/login-audit/connect', { method: 'POST', ...(back ? { body: JSON.stringify({ back }) } : {}) }),
    /** 担当の許可を切断する（Google の許可も取り消す）。 */
    disconnectGoogleLoginAudit: () => call<{ ok: true }>('/admin/connections/google/login-audit', { method: 'DELETE' }),
    saveGoogleClient: (v: { clientId: string; clientSecret?: string }) =>
      call<{ ok: true; verdict: GoogleClientVerdict; message: string; users: number; stoppedRuns: number }>(
        '/admin/connections/google', { method: 'PUT', body: JSON.stringify(v) },
      ),
    /** 登録済みの OAuth クライアントを Google で確かめる。何も変えない（仕様書 第14.3.3節）。 */
    testGoogleClient: () =>
      call<{ ok: boolean; verdict: GoogleClientVerdict; message: string }>('/admin/connections/google/test', { method: 'POST' }),
    /** AI のための Google のつなぎの準備と切り替え（仕様書 第14.3.6節）。 */
    googleAgent: () => call<GoogleAgentStatusView>('/admin/connections/google-agent'),
    saveGoogleAgentClient: (v: { clientId: string; clientSecret: string }) =>
      call<{ ok: true; verdict: GoogleClientVerdict; message: string; users: number }>('/admin/connections/google-agent/client', { method: 'PUT', body: JSON.stringify(v) }),
    deleteGoogleAgentClient: () => call<{ ok: true; users: number }>('/admin/connections/google-agent/client', { method: 'DELETE' }),
    /** 問い合わせの窓口のアカウントの、AI のための許可（仕様書 第14.3.6.7節）。 */
    mailboxAgent: () => call<{ available: boolean; connected: boolean; connectedAt: string | null }>('/admin/connections/google-agent/mailbox'),
    connectMailboxAgent: () => call<{ url: string }>('/admin/connections/google-agent/mailbox/connect', { method: 'POST', body: '{}' }),
    checkGoogleAgent: () => call<{ status: GoogleAgentStatusView; externalMail: boolean | null }>('/admin/connections/google-agent/check', { method: 'POST' }),
    /** Google の社内の例外を届け出た記録（ローカルの形だけ。仕様書 第14.3.5.8節）。 */
    fileGoogleException: (filed: boolean) => call<GoogleAgentStatusView>('/admin/connections/google-agent/exception', { method: 'PUT', body: JSON.stringify({ filed }) }),
    switchGoogleAgent: (to: 'mcp' | 'rest') => call<GoogleAgentStatusView>('/admin/connections/google-agent/switch', { method: 'POST', body: JSON.stringify({ to }) }),
    deleteGoogleClient: () => call<{ ok: true; users: number; stoppedRuns: number }>('/admin/connections/google', { method: 'DELETE' }),
    /** OAuth クライアントを削除する（クライアント ID を替える）と影響する人数と業務の数（仕様書 第6.5.2.1節）。 */
    googleClientImpact: () => call<{ users: number; runs: number }>('/admin/connections/google/impact'),
    googlePermissions: () => call<{ items: { scope: string; level: string; tools: string[]; agents: string[] }[] }>('/admin/google-permissions'),
    settings: () => call<TenantSettings & {
      catalog: SettingsCatalogItem[];
    }>('/admin/settings'),
    dashboardLive: () => call<DashboardLive>('/admin/dashboard/live'),
    /** 接続先の状態（仕様書 第6.7.6節）。管理者ページの「接続」で使う。 */
    connectionHealth: () => call<{ items: ConnectionHealth[] }>('/admin/dashboard/connections'),
    /**
     * 今日、失敗した業務を確認したものとして、囲みから外す（仕様書 第6.7.5.1節）。実行の記録は残る。
     *
     * @param runIds 外す実行。省くと今日の失敗をすべて外す
     */
    dismissFailures: (runIds?: string[]) =>
      call<{ dismissed: number }>('/admin/dashboard/failures/dismiss', { method: 'POST', body: JSON.stringify(runIds ? { runIds } : {}) }),
    /**
     * ダッシュボードの状態を受け取り続ける（SSE。仕様書 第6.7.9節）。
     *
     * @param onData 変化が届くたびに呼ぶ
     * @param onError 経路が切れたときに呼ぶ。呼び出し側が取り直しへ切り替える
     * @returns 受け取りをやめる関数
     *
     * @remarks
     * `EventSource` ではなく `fetch` の読み取りで受ける。`EventSource` は
     * 認証のヘッダー（開発用のテナント指定）を付けられないため（ADR-0013）。
     */
    dashboardStream: (onData: (live: DashboardLive) => void, onError: (e: unknown) => void): (() => void) => {
      const controller = new AbortController();
      void (async () => {
        try {
          const res = await fetch('/v1/admin/dashboard/stream', {
            credentials: 'same-origin',
            headers: { ...(devTenant ? { 'x-tenant': devTenant } : {}) },
            signal: controller.signal,
          });
          if (!res.ok || !res.body) throw new Error(`受け取れませんでした (${res.status})`);
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            // 1 件は空行で区切られる
            const chunks = buffer.split('\n\n');
            buffer = chunks.pop() ?? '';
            for (const chunk of chunks) {
              const data = chunk.split('\n').find((l) => l.startsWith('data: '));
              if (data) onData(JSON.parse(data.slice('data: '.length)) as DashboardLive);
            }
          }
          throw new Error('接続が終了しました');
        } catch (e) {
          if (!controller.signal.aborted) onError(e);
        }
      })();
      return () => controller.abort();
    },
    dashboardStats: (days: 1 | 7 | 30) => call<DashboardStats>(`/admin/dashboard/stats?days=${days}`),
    saveSettings: <K extends keyof TenantSettings>(section: K, value: TenantSettings[K]) =>
      call(`/admin/settings/${section}`, { method: 'PUT', body: JSON.stringify(value) }),
    /** 月ごとの稼働の報告（仕様書 第16.11.3節 G-9）。 */
    serviceReport: () => call<ServiceReportView>('/admin/service-report'),
    /** データの渡し先（委託先）の一覧（仕様書 第16.11.3節 G-3）。 */
    dataRecipients: () => call<{ items: DataRecipient[] }>('/admin/connections/recipients'),
    /** 印影（社印）を登録する（仕様書 第15.2.3節）。 */
    saveSeal: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return postForm<{ ok: true }>('/admin/settings/invoice/seal', form, 'PUT');
    },
    /** 印影を外す。 */
    removeSeal: () => call<{ ok: true }>('/admin/settings/invoice/seal', { method: 'DELETE' }),
    /** 印影の見本（管理者だけ）。無ければ `null`。 */
    sealImage: () => fetchBlob('/admin/settings/invoice/seal'),
    /** 見積書の見本から、型と文言を寄せる（第15.2.3節）。 */
    quoteFromSample: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return postForm<{ quote: TenantSettings['invoice']['quote'] }>('/admin/settings/invoice/quote-sample', form);
    },
    inviteUser: (email: string, displayName: string, roles: string[]) =>
      call<User>('/admin/users', { method: 'POST', body: JSON.stringify({ email, displayName, roles }) }),
    /** 利用者を直す。止めたときは、止めた業務の数と、30 日後に削除される自分だけの名刺の数を返す（仕様書 第27.7節）。 */
    updateUser: (id: string, patch: { displayName?: string; roles?: string[]; status?: string }) =>
      call<User & { stoppedRuns?: number; personalCards?: number }>(`/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    /** その人のメールの署名から名刺を新しくした値を戻し、記録を削除する（Google のデータの削除の求め。仕様書 第27.6.1節、Q-152）。 */
    forgetMailSignatures: (id: string) =>
      call<{ ok: true; count: number }>(`/admin/users/${id}/forget-mail-signatures`, { method: 'POST' }),
    /** 規程のファイル（PDF か Word）から社内規程を登録する（セットアップウィザードの段 5）。ファイルは先に `uploadFile` で上げる。 */
    knowledgeFromFile: (fileId: string) =>
      call<{ id: string; title: string; sections: number }>('/admin/knowledge/from-file', { method: 'POST', body: JSON.stringify({ fileId }) }),
    knowledge: () => call<{
      items: KnowledgeItemView[]; compartments: { id: string; name: string; description: string | null }[];
      consolidated: ConsolidationView | null;
      /** 意味での検索の準備（埋め込みを作り終えた節の数。仕様書 第11.7.6.1節）。使えないデータベースでは `null`。 */
      semantic: { ready: number; total: number } | null;
    }>('/admin/knowledge'),
    /** 会社の知識を ZIP でダウンロードする（仕様書 第11.14.2節）。 */
    exportKnowledge: async () => {
      const blob = await fetchBlob('/admin/knowledge/export');
      if (!blob) throw new ApiError('書き出せませんでした', 502);
      saveBlob(blob, `knowledge-${new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)}.zip`);
    },
    /** 登録・直す。社内規程は版を残し、施行日（`effectiveFrom`）が先なら施行日まで前の版で答える（仕様書 第11.11.2節）。 */
    saveKnowledge: (id: string | 'new', item: { title: string; body: string; source: string; compartment: string | null; effectiveFrom?: string | null }) =>
      call<{ id: string; sections: KnowledgeSectionView[]; version?: number; applied?: boolean }>(`/admin/knowledge/${id}`, { method: 'PUT', body: JSON.stringify(item) }),
    knowledgeSections: (id: string) =>
      call<{ sections: KnowledgeSectionView[] }>(`/admin/knowledge/${id}/sections`),
    knowledgeVersions: (id: string) => call<{ versions: KnowledgeVersionView[] }>(`/admin/knowledge/${id}/versions`),
    knowledgeVersion: (id: string, version: number) => call<{ version: KnowledgeVersionView }>(`/admin/knowledge/${id}/versions/${version}`),
    /** 社内規程・議事録を廃止する（消さない。1 年は戻せる）。 */
    retireKnowledge: (id: string) => call(`/admin/knowledge/${id}/retire`, { method: 'POST' }),
    /** 廃止した・しまったものを戻す。グループの消えたチーム記憶は、`toCompany` のときだけ会社の知識として戻る（仕様書 第11.14.3節）。 */
    restoreKnowledge: (id: string, toCompany = false) => call(`/admin/knowledge/${id}/restore`, { method: 'POST', ...(toCompany ? { body: JSON.stringify({ toCompany }) } : {}) }),
    /** 秘書が学んだことを消す（社内規程と議事録は消せない）。 */
    deleteKnowledge: (id: string) => call(`/admin/knowledge/${id}`, { method: 'DELETE' }),
    extensions: () => call<{ items: ExtensionView[]; canShareTemplates?: boolean }>('/admin/extensions'),
    /** 公式のひな形（仕様書 第50.19.10節）。「配布元から追加」に並べる。 */
    /** コミュニティの配布元の目録（仕様書 第54.7.2節）。`enabled` が偽なら、この M2Office では使っていない。 */
    communityExtensions: () => call<{ enabled: boolean; url?: string | null; items: CommunityExtensionView[]; error?: string }>('/admin/extensions/community'),
    /** コミュニティの拡張機能を取り込む（新しい版への更新も同じ）。導入は同意の画面で行う。 */
    importCommunityExtension: (id: string, replace = false) =>
      call<ImportedExtension>(`/admin/extensions/community/${encodeURIComponent(id)}/import`, { method: 'POST', body: JSON.stringify({ replace }) }),
    extensionTemplates: () => call<{ templates: ExtensionTemplateView[] }>('/admin/extensions/templates'),
    /** ひな形を直さずに写して入れる。 */
    copyExtensionTemplate: (id: string) =>
      call<{ ok: true; extensionId: string; name: string; path: string | null; pending: string[] }>(`/admin/extensions/templates/${encodeURIComponent(id)}/copy`, { method: 'POST', body: '{}' }),
    /** GitHub の公開のスキルのフォルダから取り込む（仕様書 第50.19.10節 M4-2）。 */
    importExtensionUrl: (url: string, replace = false) =>
      call<ImportedExtension>('/admin/extensions/import-url', { method: 'POST', body: JSON.stringify({ url, replace }) }),
    /** コミュニティに公開する形を作る（まだ送らない。クラウド版だけ）。`ownWork` はファイルから取り込んだ自社のクルーを「自分たちで書いた」と確かめたとき。 */
    prepareTemplateShare: (id: string, ownWork = false) =>
      call<{ ok: true; draftId: string }>(`/admin/extensions/${encodeURIComponent(id)}/share-template`, { method: 'POST', body: JSON.stringify({ ownWork }) }),
    /** 出す形の下書き（承認の前に見る）。 */
    templateShareDraft: (draftId: string) => call<TemplateShareDraftView>(`/admin/extensions/share-drafts/${encodeURIComponent(draftId)}`),
    /** 管理者の承認として、出す形を運営へ出す。`author` は作った人として載せる名前（空なら既定の名前）。 */
    submitTemplateShare: (draftId: string, author = '') =>
      call<{ ok: true; submission: string; title: string; author: string }>(`/admin/extensions/share-drafts/${encodeURIComponent(draftId)}/submit`, { method: 'POST', body: JSON.stringify({ approve: true, author }) }),
    /** 出す形の下書きを取りやめる。 */
    cancelTemplateShare: (draftId: string) => call(`/admin/extensions/share-drafts/${encodeURIComponent(draftId)}`, { method: 'DELETE' }),
    installExtension: (id: string, scope: ScopeValue = 'all') =>
      call(`/admin/extensions/${encodeURIComponent(id)}/install`, { method: 'POST', body: JSON.stringify({ consent: true, scope }) }),
    /** グループに合う Chat のスペースと、メンバーの違いを確かめる（第16.7.12.1節）。 */
    groupChatSpace: (id: string) => call<{ found: true; space: string; notes: string[] } | { found: false; reason: string }>(`/admin/groups/${encodeURIComponent(id)}/chat-space`),
    groups: () => call<{ items: GroupView[] }>('/admin/groups'),
    createGroup: (name: string, description = '') =>
      call<GroupView>('/admin/groups', { method: 'POST', body: JSON.stringify({ name, description }) }),
    updateGroup: (id: string, patch: { name?: string; description?: string }) =>
      call<GroupView>(`/admin/groups/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    setGroupMembers: (id: string, userIds: string[]) =>
      call<GroupView>(`/admin/groups/${encodeURIComponent(id)}/members`, { method: 'PUT', body: JSON.stringify({ userIds }) }),
    deleteGroup: (id: string) =>
      call<{ ok: true; emptied: string[] }>(`/admin/groups/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    access: () => call<AccessOptions>('/admin/access'),
    compartments: () => call<{ items: CompartmentView[] }>('/admin/compartments'),
    createCompartment: (name: string, description: string) =>
      call<CompartmentView>('/admin/compartments', { method: 'POST', body: JSON.stringify({ name, description }) }),
    /** 区画を使う・使わない（仕様書 第16.3.6.1節）。無効の間は誰も区画に入れない。 */
    setCompartmentEnabled: (id: string, enabled: boolean) =>
      call(`/admin/compartments/${id}/enabled`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
    /** 区画を消す。知識や業務が残っていれば断られる。 */
    deleteCompartment: (id: string) => call(`/admin/compartments/${id}`, { method: 'DELETE' }),
    setCompartmentAssignment: (id: string, a: { groups: string[]; users: string[] }) =>
      call<CompartmentView>(`/admin/compartments/${encodeURIComponent(id)}/assignment`, { method: 'PUT', body: JSON.stringify(a) }),
    setScope: (target: string, scope: ScopeValue) =>
      call(`/admin/access/${encodeURIComponent(target)}`, { method: 'PUT', body: JSON.stringify({ scope }) }),
    uninstallExtension: (id: string) => call(`/admin/extensions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** `.m2ext` を取り込む。本文はファイルのバイト列そのもの。消えるものがあれば 409（`importLossOf`）。`replace` で置き換える。 */
    importExtension: (file: Blob, replace = false) =>
      call<ImportedExtension>(`/admin/extensions/import${replace ? '?replace=1' : ''}`, {
        method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' },
      }),
    /** 名刺管理の、取り込んだ名刺の既定の範囲（仕様書 第27.7節）。 */
    setCardsDefaultScope: (defaultScope: ContactScope) =>
      call<{ ok: true }>('/admin/extensions/business-cards/settings', { method: 'PUT', body: JSON.stringify({ defaultScope }) }),
    /** メールの署名から名刺を新しくするかの入り切り（仕様書 第27.6.1節）。 */
    setCardsMailSignature: (mailSignature: boolean) =>
      call<{ ok: true }>('/admin/extensions/business-cards/settings', { method: 'PUT', body: JSON.stringify({ mailSignature }) }),
    /** まとめてのメールで、本人の承認のあとに管理者の承認を加えるか（仕様書 第27.9.1節）。 */
    /** 一人ひとりの WordPress の接続をしている人（第45.16節）。パスワードは返さない。 */
    siteUpdatesWordPressUsers: () => call<{ items: { userId: string; name: string; username: string; displayName: string; roles: string[]; connectedAt: string }[] }>('/admin/extensions/site-updates/wordpress-users'),
    /** サイトの直しで、本人の承認のあとに管理者の承認も加えるか（第45.6節）。 */
    setSiteUpdatesAdminApproval: (adminApproval: boolean) =>
      call<{ ok: true }>('/admin/extensions/site-updates/settings', { method: 'PUT', body: JSON.stringify({ adminApproval }) }),
    setCardsBulkMailAdminApproval: (bulkMailAdminApproval: boolean) =>
      call<{ ok: true }>('/admin/extensions/business-cards/settings', { method: 'PUT', body: JSON.stringify({ bulkMailAdminApproval }) }),
    /** 配信を停止したアドレスの一覧（新しい順。`q` はアドレスの一部。仕様書 第27.9.1節）。 */
    cardsOptOuts: (q = '') =>
      call<{ items: { email: string; source: 'url' | 'reply' | 'import'; createdAt: string }[] }>(`/admin/extensions/business-cards/opt-outs?q=${encodeURIComponent(q)}`),
    /** 配信の停止を外す（本人から求められたとき）。 */
    removeCardsOptOut: (email: string) =>
      call<{ ok: true }>('/admin/extensions/business-cards/opt-outs/remove', { method: 'POST', body: JSON.stringify({ email }) }),
    /** 在庫管理の予約の受け口（仕様書 第29.13.1節）。 */
    bookingSources: () => call<{ sources: InventoryBookingSource[] }>('/admin/extensions/inventory/booking-sources'),
    /** 予約の受け口を作る。URL（鍵を含む）はこの応答で一度だけ返る。 */
    createBookingSource: (name: string) =>
      call<{ source: InventoryBookingSource; url: string }>('/admin/extensions/inventory/booking-sources', { method: 'POST', body: JSON.stringify({ name }) }),
    setBookingSourceStatus: (id: string, status: 'active' | 'stopped') =>
      call<{ ok: true }>(`/admin/extensions/inventory/booking-sources/${encodeURIComponent(id)}/status`, { method: 'PUT', body: JSON.stringify({ status }) }),
    /** 予約の受け口を削除する（届いた予約と取り置きは残す。第29.13.1節）。 */
    deleteBookingSource: (id: string) =>
      call<{ ok: true; name: string }>(`/admin/extensions/inventory/booking-sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 削除した直後の予約の受け口を、同じ URL のまま元に戻す（削除した本人が 1 時間のうち）。 */
    restoreBookingSource: (id: string) =>
      call<{ ok: true }>(`/admin/extensions/inventory/booking-sources/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
    /** 受け口の型を直す（`null` なら次の通知から AI が推測し直す）。 */
    setBookingSourceMapping: (id: string, mapping: InventoryBookingMapping | null) =>
      call<{ ok: true }>(`/admin/extensions/inventory/booking-sources/${encodeURIComponent(id)}/mapping`, { method: 'PUT', body: JSON.stringify({ mapping }) }),
    /** 在庫管理の、機能の入り切りと既定の目安（仕様書 第29.4.1節）。送った項目だけを変える。 */
    setInventorySettings: (patch: Partial<InventorySettings>) =>
      call<{ ok: true; inventory: InventorySettings }>('/admin/extensions/inventory/settings', { method: 'PUT', body: JSON.stringify(patch) }),
    /** 人事・給与の会社の設定（仕様書 第30.8.1節）。送った項目だけを変える。 */
    /** 就業規則・賃金規程から、人事・給与の設定の案を作る（仕様書 第30.8.2節）。保存はしない。 */
    hrProposal: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return postForm<{ fields: HrProposalField[] }>('/admin/extensions/hr/proposal', form);
    },
    /** 知識に登録した社内規程から、人事・給与の設定の案を作る（仕様書 第30.8.2節）。 */
    hrProposalFromRule: (knowledgeId: string) =>
      call<{ fields: HrProposalField[] }>('/admin/extensions/hr/proposal', { method: 'POST', body: JSON.stringify({ knowledgeId }) }),
    /** 社内規程の登録・改定で見つかった、今の設定と食い違う項目（仕様書 第11.11.2節）。 */
    hrRuleChecks: () => call<{ checks: { itemId: string; version: number; title: string; effectiveFrom: string; fields: HrProposalField[] }[] }>('/admin/extensions/hr/rule-checks'),
    dismissHrRuleCheck: (itemId: string, version: number) => call(`/admin/extensions/hr/rule-checks/${itemId}/${version}/dismiss`, { method: 'POST' }),
    /** 手当の扱い（雇用条件の手当の名前と、割増の基礎・所得税の対象。設定が無ければ名前から決めたもの）。 */
    hrAllowances: () => call<{ items: { name: string; premiumBase: boolean; taxable: boolean; set: boolean }[] }>('/admin/extensions/hr/allowances'),
    /** 労災保険率表の事業の種類（会社の設定で選ぶ）。 */
    hrLaborIndustries: () => call<{ industries: { code: string; category: string; name: string; rate: number }[] }>('/admin/extensions/hr/labor-industries'),
    setHrSettings: (patch: Partial<HrSettings>) =>
      call<{ ok: true; hr: HrSettings }>('/admin/extensions/hr/settings', { method: 'PUT', body: JSON.stringify(patch) }),
    /** Web のコラムの会社の設定（仕様書 第32.18.1節）。送った項目だけを変える。 */
    /** 問い合わせの窓口のアカウントをつなぐ（Google の認可の URL。見本の会社ではすぐつながる）。 */
    connectInquiryMailbox: () => call<{ url?: string; connected?: boolean }>('/admin/extensions/inquiries/mailbox/connect', { method: 'POST', body: '{}' }),
    disconnectInquiryMailbox: () => call<{ ok: true }>('/admin/extensions/inquiries/mailbox', { method: 'DELETE' }),
    /** Webの分析の担当の許可をつなぐ（Google の認可の URL。見本の会社ではすぐつながる。第34.18節）。 */
    connectWebReview: () => call<{ url?: string; connected?: boolean }>('/admin/extensions/web-review/connect', { method: 'POST', body: '{}' }),
    disconnectWebReview: () => call<{ ok: true }>('/admin/extensions/web-review/connection', { method: 'DELETE' }),
    /** 担当が見られるプロパティとサイトと、いまの状態と、有効になっていない API。 */
    webReviewCandidates: () => call<WebReviewSetupView>('/admin/extensions/web-review/candidates'),
    /** API を有効にした後の確かめ直し（まだ選んでいないプロパティとサイトを選び直す。第34.22節）。 */
    recheckWebReview: () => call<WebReviewSetupView>('/admin/extensions/web-review/recheck', { method: 'POST', body: '{}' }),
    /** 制作会社の宛先（依頼文を承認の後に送る。第34.21節）。 */
    setWebReviewAgency: (email: string | null, name = '') => call<{ ok: true }>('/admin/extensions/web-review/agency', { method: 'PUT', body: JSON.stringify({ email, name }) }),
    selectWebReview: (p: { propertyId?: string | null; siteUrl?: string | null }) =>
      call<{ ok: true; status: WebReviewStatus }>('/admin/extensions/web-review/selection', { method: 'PUT', body: JSON.stringify(p) }),
    /** LINE 公式アカウントをつなぐ（受け口の URL が返る。1 度だけ）。 */
    connectInquiryLine: (secret: string, token: string) =>
      call<{ ok: true; webhookUrl: string }>('/admin/extensions/inquiries/line', { method: 'PUT', body: JSON.stringify({ secret, token }) }),
    disconnectInquiryLine: () => call<{ ok: true }>('/admin/extensions/inquiries/line', { method: 'DELETE' }),
    /** 受付の知らせを送る Slack（仕様書 第56.31.1節）。鍵は返らない。 */
    slack: () => call<SlackConnection>('/admin/connections/slack'),
    connectSlack: (token: string) => call<SlackConnection>('/admin/connections/slack', { method: 'PUT', body: JSON.stringify({ token }) }),
    disconnectSlack: () => call<{ ok: true }>('/admin/connections/slack', { method: 'DELETE' }),
    /** 自分にだけ、試しに 1 通送る。 */
    testSlack: () => call<{ ok: true }>('/admin/connections/slack/test', { method: 'POST', body: '{}' }),
    /** 競合の分析の地図の鍵（Google Cloud の API キー）を預ける。Places API を使えるかを確かめてから預ける。 */
    setCompetitorMapKey: (key: string) => call<{ ok: true }>('/admin/extensions/competitors/map-key', { method: 'PUT', body: JSON.stringify({ key }) }),
    removeCompetitorMapKey: () => call<{ ok: true }>('/admin/extensions/competitors/map-key', { method: 'DELETE' }),
    /** お知らせの作成の設定（Web の出し方・カテゴリー。第35.4節）。 */
    /** 契約の管理の、契約書の置き場をつなぐ・つなぎ直す（第38.7節）。 */
    /** 拡張機能の会社ごとの設定の項目と値・人とグループの候補（仕様書 第54.7.1節）。 */
    extensionCompanySettings: (id: string) => call<ExtCompanySettings>(`/admin/extensions/${encodeURIComponent(id)}/company-settings`),
    /** 拡張機能の会社ごとの設定を入れる。空の文字はその項目を消す。1 つでも合わなければ何も入れない。 */
    setExtensionCompanySettings: (id: string, values: Record<string, string | number>) =>
      call<{ items: ExtSettingItem[]; missing: string[] }>(`/admin/extensions/${encodeURIComponent(id)}/company-settings`, { method: 'PUT', body: JSON.stringify({ values }) }),
    connectContractStorage: () => call<{ ok: true; folderName: string }>('/admin/extensions/contracts/storage', { method: 'PUT', body: '{}' }),
    /** 販売の書類と受注の、メールに届いた注文書を受注に入れるか（第42.13.1節）。 */
    /** 営業の責任者を決める（空なら会社の管理者が受け持つ。第60.18.8節）。 */
    setCrmManagers: (managers: string[]) => call<{ ok: true }>('/admin/extensions/crm/settings', { method: 'PUT', body: JSON.stringify({ managers }) }),
    /** 意思決定支援で、公開の統計とページを使うか（仕様書 第43.20.9節）。 */
    /** 画像と動画の作成で、月に描ける絵の数を変える（仕様書 第64.10節）。 */
    setMediaLimits: (limits: { monthlyImages?: number; monthlyVideoSeconds?: number }) => call<{ ok: true }>('/admin/extensions/media-studio/settings', { method: 'PUT', body: JSON.stringify(limits) }),
    setDecisionPublicData: (publicData: boolean) => call<{ ok: true }>('/admin/extensions/decisions/settings', { method: 'PUT', body: JSON.stringify({ publicData }) }),
    /** お客様に満足度を聞くか（第60.19.5節）。 */
    setCrmSurvey: (survey: boolean) => call<{ ok: true }>('/admin/extensions/crm/settings', { method: 'PUT', body: JSON.stringify({ survey }) }),
    setSalesDocsMailIntake: (mailIntake: boolean) => call<{ ok: true }>('/admin/extensions/sales-docs/settings', { method: 'PUT', body: JSON.stringify({ mailIntake }) }),
    /** お知らせを入れられる WordPress の記事の種類と、いまの入れ先（第45.20節）。 */
    announcementWebTypes: () => call<{ types: { restBase: string; name: string; news: boolean }[]; current: string; auto: boolean }>('/admin/extensions/announcements/web-types'),
    /** 会社がつないでいるサイト（`rest` か `mcp:<接続の ID>`。仕様書 第47.3節）。 */
    contentSites: () => call<{ sites: { key: string; name: string }[] }>('/admin/extensions/sites'),
    setAnnouncementSettings: (patch: Partial<{ webPublish: 'publish' | 'draft'; webCategory: string; webPostType: string; screens: string[] | null }>) =>
      call<{ ok: true }>('/admin/extensions/announcements/settings', { method: 'PUT', body: JSON.stringify(patch) }),
    /** お知らせを流す画面の選び先（サイネージの画面。`selected` が `null` ならすべて）。 */
    announcementScreens: () => call<{ screens: { id: string; name: string }[]; selected: string[] | null }>('/admin/extensions/announcements/screens'),
    /** 競合の分析で自動で覚える数（1〜20）を変える。 */
    setCompetitorAutoMax: (autoMax: number) => call<{ ok: true }>('/admin/extensions/competitors/settings', { method: 'PUT', body: JSON.stringify({ autoMax }) }),
    /** 競合の分析の定期の見回りの間隔（毎月・毎週・しない）を変える。 */
    setCompetitorWatch: (watch: 'monthly' | 'weekly' | 'off') => call<{ ok: true }>('/admin/extensions/competitors/settings', { method: 'PUT', body: JSON.stringify({ watch }) }),
    /** 競合の見回りの結果を、管理者のほかに届ける人（第36.22節）。 */
    setCompetitorNotifyUsers: (notifyUsers: string[]) => call<{ ok: true }>('/admin/extensions/competitors/settings', { method: 'PUT', body: JSON.stringify({ notifyUsers }) }),
    /** コラムの貼るだけのページを入れる・止める（第32.18.4節）。 */
    enableColumnPage: () => call<{ ok: true; urls: { page: string; data: string; rss: string } }>('/admin/extensions/web-columns/page', { method: 'POST', body: '{}' }),
    disableColumnPage: () => call<{ ok: true }>('/admin/extensions/web-columns/page', { method: 'DELETE' }),
    /** コラムを入れられる WordPress の記事の種類と、いまの入れ先（第45.20節）。 */
    columnWebTypes: () => call<{ types: { restBase: string; name: string; column: boolean }[]; current: string; auto: boolean }>('/admin/extensions/web-columns/web-types'),
    setWebColumnSettings: (patch: Partial<Omit<WebColumnSettings, 'enabled' | 'wordpress'>>) =>
      call<{ ok: true; webColumns: WebColumnSettings }>('/admin/extensions/web-columns/settings', { method: 'PUT', body: JSON.stringify(patch) }),
    /** WordPress の入れ先とアプリケーションパスワードを預ける。つながるかを確かめてから預ける。 */
    saveWordPress: (input: { siteUrl: string; username: string; password: string }) =>
      call<{ ok: true; wordpress: ColumnWordPress }>('/admin/extensions/web-columns/wordpress', { method: 'PUT', body: JSON.stringify(input) }),
    removeWordPress: () => call<{ ok: true }>('/admin/extensions/web-columns/wordpress', { method: 'DELETE' }),
    /** サイネージの会社の設定（画像の秒数・背景色。仕様書 第31.4節）。送った項目だけを変える。 */
    setSignageSettings: (patch: Partial<Omit<SignageSettings, 'enabled'>>) =>
      call<{ ok: true; signage: SignageSettings }>('/admin/extensions/signage/settings', { method: 'PUT', body: JSON.stringify(patch) }),
    /** 番号でサイネージの画面を登録する（管理者だけ。仕様書 第31.5.1節）。 */
    claimSignageScreen: (code: string) =>
      call<{ screen: SignageScreen; restored: boolean }>('/admin/extensions/signage/pairings/claim', { method: 'POST', body: JSON.stringify({ code }) }),
    /** 会社のジングルの音を入れる（MP3・WAV。画面で調べた長さ）。 */
    addSignageSound: (file: Blob, name: string, durationMs: number) =>
      sendRaw<{ sound: SignageSound }>('POST', '/admin/extensions/signage/sounds', file, { 'x-sound-name': encodeURIComponent(name), 'x-duration-ms': String(Math.round(durationMs)) }),
    /** 会社のジングルの音の中身（再生のボタンで確かめる）。 */
    signageSoundFile: (id: string) => fetchBlob(`/admin/extensions/signage/sounds/${encodeURIComponent(id)}`),
    deleteSignageSound: (id: string) => call<{ ok: true; resetDefault: boolean }>(`/admin/extensions/signage/sounds/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** 会社の曲（ナレーション付きスライドの BGM。第32.18.6節 段 3）。 */
    columnBgm: () => call<{ tracks: ColumnBgmTrack[] }>('/admin/extensions/web-columns/bgm'),
    /** 会社の曲を入れる（MP3・WAV。画面で調べた長さ）。 */
    addColumnBgm: (file: Blob, name: string, durationMs: number) =>
      sendRaw<{ track: ColumnBgmTrack }>('POST', '/admin/extensions/web-columns/bgm', file, { 'x-track-name': encodeURIComponent(name), 'x-duration-ms': String(Math.round(durationMs)) }),
    deleteColumnBgm: (id: string) => call<{ ok: true }>(`/admin/extensions/web-columns/bgm/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** サイネージの画面を外す（管理者だけ。確認を挟まない）。 */
    removeSignageScreen: (id: string) => call<{ ok: true }>(`/admin/extensions/signage/screens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** スイッチを変える。切る前に確かめることがある拡張機能（持ち出していない帳簿など）では、確かめてからもう一度送る。 */
    setExtensionEnabled: async (id: string, enabled: boolean) => {
      const send = (confirmed: boolean) => call(`/admin/extensions/${encodeURIComponent(id)}/enabled`, { method: 'PUT', body: JSON.stringify({ enabled, ...(confirmed ? { confirmed } : {}) }) });
      try { return await send(false); } catch (e) {
        if (!(e instanceof ApiError) || e.body['confirm'] !== true) throw e;
        if (!confirm(`${e.message}\n\nこのまま切りますか？`)) throw new Error('切るのをやめました');
        return send(true);
      }
    },
    /** 入れたクルーの名前を会社の呼び名に変える（空で元の名前に戻す。仕様書 第54.8.2節）。 */
    /** AI が書いた使い方を、出さない・また出す（仕様書 第6.10.5.2節）。 */
    hideCrewGuide: (id: string, hidden: boolean) =>
      call<{ ok: true }>(`/admin/extensions/${encodeURIComponent(id)}/guide`, { method: 'PUT', body: JSON.stringify({ hidden }) }),
    renameExtension: (id: string, name: string) =>
      call<{ ok: true; name: string; originalName: string; previous: string }>(`/admin/extensions/${encodeURIComponent(id)}/name`, { method: 'PUT', body: JSON.stringify({ name }) }),
    /** 会社の接続（コネクタ。仕様書 第12.11.0節）。 */
    mcpConnections: () => call<{ items: McpConnectionView[]; risks: { value: string; text: string }[]; roles?: { value: string; text: string }[]; presets: ConnectionPresetView[]; localPolicy: boolean }>('/admin/connections/mcp'),
    /**
     * 接続を登録する。認証の要らない接続は、MCP サーバにツールの一覧を問い合わせる。
     * `preset` を渡すと型（Slack など）から登録する（仕様書 第12.11.6.7節）。
     */
    addMcpConnection: (v: { url?: string; name?: string; id?: string; preset?: string; auth?: 'none' | 'oauth' | 'api_key' | 'basic'; header?: string }) =>
      call<{ ok: true; id: string; tools: number; auth: string }>('/admin/connections/mcp', { method: 'POST', body: JSON.stringify(v) }),
    /** 認証情報を登録する（仕様書 第12.11.6.2節）。値は暗号化され、返らない。 */
    setMcpCredentials: (id: string, v: { clientId?: string; clientSecret?: string; apiKey?: string; username?: string; password?: string }) =>
      call<{ ok: true; reset?: number; tools?: number; warning?: string }>(`${mcpPath(id)}/credentials`, { method: 'PUT', body: JSON.stringify(v) }),
    /** ツールごとの危険度などを変える。 */
    updateMcpConnection: (id: string, v: { tools?: { name: string; risk?: string; role?: string }[]; name?: string; sendPolicy?: 'block' | 'deidentified'; summary?: string }) =>
      call(mcpPath(id), { method: 'PUT', body: JSON.stringify(v) }),
    /** 推論が決めたツールの役割を、管理者が見て「この役割で使う」とする（仕様書 第47.4.1節）。 */
    reviewMcpRoles: (id: string) => call<{ ok: true; agentId: string }>(`${mcpPath(id)}/roles/review`, { method: 'POST' }),
    /** その接続を自分のアカウントで許可している人（仕様書 第47.3節）。 */
    mcpConnectionUsers: (id: string) => call<{ items: { userId: string; name: string; account: string | null; connectedAt: string }[] }>(`${mcpPath(id)}/users`),
    refreshMcpConnection: (id: string) =>
      call<{ ok: true; added: string[]; removed: string[] }>(`${mcpPath(id)}/refresh`, { method: 'POST' }),
    checkMcpConnection: (id: string) => call<ConnectorCheck>(`${mcpPath(id)}/check`, { method: 'POST' }),
    /** 接続を消すと使えなくなる業務。 */
    mcpConnectionImpact: (id: string) => call<{ agents: { id: string; name: string }[]; connectedUsers: number }>(`${mcpPath(id)}/impact`),
    deleteMcpConnection: (id: string) => call(mcpPath(id), { method: 'DELETE' }),
    /** ツールを止めると使えなくなる業務（仕様書 第6.6.3.1節）。止める前に示す。 */
    mcpToolImpact: (id: string, tool: string) =>
      call<{ tool: string; agents: { id: string; name: string }[]; schedules: number }>(`${mcpPath(id)}/tools/${encodeURIComponent(tool)}/impact`),
    /** 接続のツールを 1 つ、有効または無効にする（仕様書 第6.6.3.1節）。 */
    setMcpToolEnabled: (id: string, tool: string, enabled: boolean) =>
      call(`${mcpPath(id)}/tools/${encodeURIComponent(tool)}/enabled`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
  },
  agents: () => call<{ agents: AgentSummary[] }>('/agents'),
  /** スライドの作成で選べる会社のテンプレートと、会社の既定（第9.4.2節「組み込みのデザイン」）。組み込みのデザインは画面が持つ。 */
  slideDesigns: () => call<{ templates: { name: string; description: string }[]; company: SlideDesign | null; defaultChoice: string }>('/agents/slide-designs'),
  /** 作ったスライドの一覧（本人のものと会社で共有されたもの。仕様書 第9.4.2節「作ったスライドの扱い」）。 */
  slideDecks: (kind: SlideDeckKind = 'slides', page: { mineOffset?: number; sharedOffset?: number; recordings?: boolean } = {}) =>
    call<{ mine: SlideDeckSummary[]; shared: SlideDeckSummary[]; mineTotal: number; sharedTotal: number }>(
      `/slide-decks?kind=${kind}${page.recordings ? '&recordings=1' : ''}${page.mineOffset ? `&mineOffset=${page.mineOffset}` : ''}${page.sharedOffset ? `&sharedOffset=${page.sharedOffset}` : ''}`),
  /** 作ったスライド 1 件。 */
  slideDeck: (id: string) => call<SlideDeckSummary>(`/slide-decks/${encodeURIComponent(id)}`),
  /** 共有の範囲を切り替える（作った人だけ）。 */
  shareSlideDeck: (id: string, sharing: SlideDeckSharing) =>
    call<SlideDeckSummary>(`/slide-decks/${encodeURIComponent(id)}/share`, { method: 'POST', body: JSON.stringify({ sharing }) }),
  /** 削除する（ファイルはドライブのごみ箱へ。作った人だけ）。 */
  deleteSlideDeck: (id: string) => call<{ ok: true }>(`/slide-decks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /**
   * PowerPoint・Word・PDF の形で受け取り、そのまま保存する（新しいタブを開かない。仕様書 第9.4.2節「PowerPoint の取り出し」・第9.5.5.2節）。
   *
   * @returns 保存したら `null`。M2Office が受け取れないもの（ほかの人のもの・大きすぎるもの）は Google の書き出しの道と理由
   */
  downloadSlideDeck: async (id: string, format: SlideDeckFormat): Promise<{ fallback: string; reason: string } | null> => {
    const res = await fetch(`/v1/slide-decks/${encodeURIComponent(id)}/export?format=${format}`, { credentials: 'same-origin', headers: devTenant ? { 'x-tenant': devTenant } : {} });
    if (res.status === 409) return (await res.json()) as { fallback: string; reason: string };
    if (!res.ok) {
      const b = await res.json().catch(() => ({} as { error?: string }));
      throw new ApiError(b.error ?? `取り出せませんでした（${res.status}）`, res.status);
    }
    const named = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get('content-disposition') ?? '')?.[1];
    saveBlob(await res.blob(), named ? decodeURIComponent(named) : `file.${format}`);
    return null;
  },
  /** Google スライドのテーマ（本人のものと会社のもの。仕様書 第9.4.2節「Google スライドのテーマを使う」）。 */
  slideThemes: (kind: SlideDeckKind = 'slides') => call<{ items: SlideThemeSummary[] }>(`/slide-themes?kind=${kind}`),
  /** 本人が選んだプレゼンテーションをテーマにする（`company` は管理者だけ）。 */
  addSlideTheme: (fileId: string, company = false, kind: SlideDeckKind = 'slides') =>
    call<SlideThemeSummary>('/slide-themes', { method: 'POST', body: JSON.stringify({ fileId, company, kind }) }),
  deleteSlideTheme: (id: string) => call<{ ok: true }>(`/slide-themes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** 本人がテーマのファイルを開けるか（会社のテーマを初めて使うときは、選ぶ画面で選んでもらう）。 */
  slideThemeAccess: (id: string) => call<{ ok: true } | { ok: false; fileId: string }>(`/slide-themes/${encodeURIComponent(id)}/access`),
  /** テーマを選ぶ画面の材料。 */
  slideThemePicker: (kind: SlideDeckKind = 'slides') => call<{ kind: 'google'; apiKey: string; appId: string; accessToken: string } | { kind: 'mock'; items: { id: string; name: string }[] }>(`/slide-themes/picker?kind=${kind}`),
  /** 文書のテンプレートの会社の既定（`theme:<ID>` か「標準」。第9.5.5.2節「文書のテンプレート」）。 */
  docTemplateDefault: () => call<{ defaultChoice: string }>('/agents/doc-templates'),
  /** 表のテンプレートの会社の既定（第9.5.5.2節「表の作成の扱いとテンプレート」）。 */
  sheetTemplateDefault: () => call<{ defaultChoice: string }>('/agents/sheet-templates'),
  /** テーマの見本の縮小の絵（`URL.createObjectURL`）。無ければ `null`。 */
  slideThemeThumbnail: async (id: string): Promise<string | null> => {
    const res = await fetch(`/v1/slide-themes/${encodeURIComponent(id)}/thumbnail`, { credentials: 'same-origin', headers: devTenant ? { 'x-tenant': devTenant } : {} }).catch(() => null);
    return res?.ok ? URL.createObjectURL(await res.blob()) : null;
  },
  /** 個人設定「サービスとの接続」（仕様書 第6.5.9節）。 */
  myConnections: () => call<{ items: MyConnectionView[] }>('/me/connections'),
  /** 本人が使えるサイトと既定のサイト（仕様書 第47.6節）。 */
  mySites: () => call<{ sites: { key: string; name: string }[]; site: string | null }>('/me/sites'),
  /** 既定のサイトを選ぶ（`null` で選ばない）。 */
  setMySite: (site: string | null) => call<{ site: string | null }>('/me/sites', { method: 'PUT', body: JSON.stringify({ site }) }),
  /** 結び付いている外部のアプリ（個人設定の「サービスとの接続」。仕様書 第11.12節）。 */
  myAppLinks: () => call<{ items: AppBindingView[] }>('/me/app-links'),
  /** 外部のアプリとの結び付きを削除する。 */
  deleteMyAppLink: (id: string) => call<{ ok: true }>(`/me/app-links/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** 本人の Canva の接続（仕様書 第41.19.3節）。運営が設定していなければ `configured` が偽。 */
  myCanva: () => call<{ configured: boolean; connected: boolean; connectedAt: string | null }>('/me/canva'),
  connectCanva: () => call<{ url: string }>('/me/canva/connect', { method: 'POST', body: '{}' }),
  disconnectCanva: () => call<{ ok: true }>('/me/canva', { method: 'DELETE' }),
  /** 相手のサービスの許可の画面の URL を受け取る（画面を移す）。 */
  connectConnection: (id: string) => call<{ url: string }>(`/me/connections/${encodeURIComponent(id)}/connect`, { method: 'POST' }),
  /** 取り消すと止まるもの。 */
  connectionImpact: (id: string) =>
    call<{ runs: number; agents: { id: string; name: string }[]; schedules: number }>(`/me/connections/${encodeURIComponent(id)}/impact`),
  disconnectConnection: (id: string) =>
    call<{ ok: true; stopped: number }>(`/me/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createJob: (agentId: string, input: Record<string, unknown>, origin = 'menu') =>
    call<{ jobId: string; runId: string }>('/jobs', {
      method: 'POST',
      body: JSON.stringify({ agentId, input, origin }),
    }),
  /** 本人の実行（新しい順に 50 件。`offset` で古いページ。`total` はすべての数。仕様書 第6.8節 原則 u14）。 */
  jobs: (offset = 0) => call<{ items: { run: Run; job: { agentId: string } | null }[]; total: number }>(`/jobs${offset > 0 ? `?offset=${offset}` : ''}`),
  /** 本人のある業務の、中身の残っている実行（新しい順。`before` で続き。社内ナレッジ Q&A のこれまでの質問。第9.5.4節）。 */
  jobsOf: (agentId: string, o: { limit?: number; before?: string } = {}) =>
    call<{ items: { run: Run; job: { agentId: string; input: Record<string, unknown>; createdAt: string } | null }[] }>(
      `/jobs?${new URLSearchParams({ agentId, kept: '1', limit: String(o.limit ?? 20), ...(o.before ? { before: o.before } : {}) })}`,
    ),
  /** 朝のブリーフ・週次ブリーフ（仕様書 第9.5.5.1.2節）。見られるのは本人だけ。 */
  briefs: {
    /** 新しい順に 30 件（本文は省く）と、いままとめている実行。`before` で続きを読む。 */
    list: (agentId: string, before?: string) => call<{ items: Brief[]; more: boolean; running: { runId: string; status: string; startedAt: string } | null }>(
      `/briefs?agent=${encodeURIComponent(agentId)}${before ? `&before=${encodeURIComponent(before)}` : ''}`),
    get: (runId: string) => call<{ brief: Brief }>(`/briefs/${encodeURIComponent(runId)}`),
    remove: (runId: string) => call<{ ok: true }>(`/briefs/${encodeURIComponent(runId)}`, { method: 'DELETE' }),
  },
  run: (id: string) => call<RunDetail>(`/runs/${id}`),
  /** 実行を途中で止める（仕様書 第9.3.1節）。止められるのは依頼した本人だけ。 */
  cancelRun: (id: string) =>
    call<{ ok: true; leftoverLinks: string[] }>(`/runs/${id}/cancel`, { method: 'POST' }),
  /** 実行履歴から削除する（仕様書 第6.2.4.2節）。元に戻せない。終わったものを、依頼した本人だけ。 */
  removeRun: (id: string) => call<{ ok: true }>(`/runs/${id}`, { method: 'DELETE' }),
  /** 承認待ち。どの業務か、だれの依頼かを添える（仕様書 第6.2.4節・第6.2.4.1節）。 */
  approvals: () => call<{ items: ApprovalView[] }>('/approvals'),
  /** 本人が判断したもの（新しい順に 50 件ずつ。`total` はすべての数。仕様書 第6.8節 原則 u14）。 */
  decidedApprovals: (offset = 0) => call<{ items: DecidedApprovalView[]; total: number }>(`/approvals/decided${offset > 0 ? `?offset=${offset}` : ''}`),
  /** 承認か却下を伝える。`comment` は却下の理由（書かなければ付けない。仕様書 第6.2.4.1節）。 */
  decide: (id: string, decision: 'approved' | 'rejected', comment?: string) =>
    call<{ runId: string }>(`/approvals/${id}`, {
      method: 'POST',
      body: JSON.stringify({ decision, comment: comment ?? null }),
    }),
  /** 後ろへ回した調べものの状態（仕様書 第10.11.6節）。画面が定期的に読む。 */
  lookups: () => call<{ items: Lookup[] }>('/secretary/lookups'),
  /**
   * まだ伝えていない調べものを受け取る（仕様書 第10.11.7節「持ち越し」）。
   *
   * **読むだけではない。** 返ってきたものは「伝えた」として記録される。
   * 受け取ったら必ず画面に出すこと。
   */
  claimLookups: () => call<{ items: Lookup[] }>('/secretary/lookups/claim', { method: 'POST' }),
  /** 最初の画面で秘書が話しかける一言（仕様書 第6.1.5節）。 */
  secretaryHome: () => call<SecretaryHome>('/secretary/home'),
  /** 施行日を過ぎても M2Office が対応していない制度の変更（第59.7.1節）。会社が使っている機能の分だけ。 */
  lawGaps: () => call<{ rows: LawGap[] }>('/law-gaps'),
  /**
   * 秘書に聞く。手元のファイルを 5 つまで添えられる（仕様書 第10.10節）。
   * 開いている画面と 1 件（{@link setSecretaryScreen}）を添える（第10.7.4.3節。種類と ID だけ）。
   */
  ask: (message: string, fileIds: string[] = []) =>
    call<SecretaryReply>('/secretary', {
      method: 'POST',
      body: JSON.stringify({ message, ...(fileIds.length ? { fileIds } : {}), ...(secretaryScreen ? { screen: { ...secretaryScreen, ...(!secretaryScreen.item && secretaryFocus ? { item: secretaryFocus } : {}) } } : {}) }),
    }),
};

/** 秘書に添える、開いている画面と 1 件（仕様書 第10.7.4.3節）。中身は送らず、種類と ID だけ。 */
export interface SecretaryScreen {
  /** 画面の種類（`library`・`mail` など）。 */
  view: string;
  /** 画面の名前。 */
  label?: string;
  /** 開いている 1 件。 */
  item?: { kind: string; id: string };
}

let secretaryScreen: SecretaryScreen | null = null;

let secretaryFocus: SecretaryScreen['item'] | null = null;

/** 一覧を絞って見ているもの（メールのカテゴリーなど）を覚える。1 件を開いていないときに、秘書に添える（第10.7.4.3節）。画面を離れたら `null` にする。 */
export function setSecretaryFocus(item: SecretaryScreen['item'] | null): void {
  secretaryFocus = item;
}

/** 開いている画面を覚える。画面が変わるたびに呼ぶ。秘書に頼むときに添える（第10.7.4.3節）。 */
export function setSecretaryScreen(screen: SecretaryScreen | null): void {
  secretaryScreen = screen;
}

/** 利用状況の 1 か月の合計。 */
export interface AiUsageMonthTotal { month: string; costJpy: number; calls: number }

/** AI の利用と上限（管理者ページの利用状況。仕様書 第6.6.2節）。 */
export interface AiUsageView {
  /** 見ている月と今月（`YYYY-MM`）。 */
  month: string;
  current: string;
  /** 選べる月（古い順。12 か月まで）。 */
  months: AiUsageMonthTotal[];
  /** 比べる前の月。`untilDay` はその日までの分、`fromDay` は記録がその日から。記録が無ければ `null`。 */
  prev: (AiUsageMonthTotal & { untilDay: number | null; fromDay: number | null }) | null;
  /** 記録の仕組みが動いているか。 */
  recorded: boolean;
  settings: { monthlyJpy: number | null; perUserShare: number };
  /** 推論の鍵の出どころ（`tenant` は自社の鍵）。 */
  source: 'tenant' | 'platform' | 'none';
  /** 運営が決めた上限（運営一括の会社が上げられる上限）。 */
  platformCap: number | null;
  /** 実際に効く会社の月の上限。上限なしは `null`。 */
  monthlyJpy: number | null;
  userLimitJpy: number | null;
  usedJpy: number;
  calls: number;
  byPurpose: { purpose: string; label: string; costJpy: number; calls: number; prevJpy: number | null }[];
  byUser: { userId: string | null; name: string; costJpy: number; calls: number; prevJpy: number | null; over: boolean }[];
}

/** ローカルの形の「機械」の様子（仕様書 第8.6.7節）。 */
export interface MachineView {
  version: string;
  checkedAt: string;
  database: { ok: boolean; ms: number | null; error: string | null };
  worker: { ok: boolean; lastSeen: string | null; version: string | null };
  entrance: { host: string | null; certExpires: string | null; certDaysLeft: number | null; error: string | null };
  localAi: { configured: boolean; ok: boolean; models: string[]; error: string | null };
  disk: { data: { free: number; total: number } | null; backup: { free: number; total: number } | null };
  backup: {
    configured: boolean;
    status: {
      last: { name: string; at: string; ok: boolean; dbBytes: number; error: string | null } | null;
      lastOk: string | null;
      restoreTest: { at: string; ok: boolean; name: string; tables: number; error: string | null } | null;
    } | null;
    /** 別の置き場の控え（NAS か社外。仕様書 第8.6.5節）。会社が選んだときだけ。 */
    offsite: {
      configured: boolean;
      status: {
        last: { name: string; at: string; ok: boolean; snapshot: string | null; bytesAdded: number; error: string | null } | null;
        lastOkSnapshot: string | null;
        check: { at: string; ok: boolean; error: string | null } | null;
      } | null;
    };
  };
  /** 更新（仕様書 第8.6.4節）。機械の上の update.sh が書いた結果と、止めている期限。 */
  update: {
    settings: { auto: boolean; signed: boolean; hour: number } | null;
    last: { at: string; from: string; to: string; result: 'updated' | 'rolled-back' | 'failed' | 'none'; error?: string } | null;
    heldUntil: string | null;
    /** 1 桁目が上がった版が出ているなら、その版。自動では入れない。 */
    nextMajor: string | null;
  };
  /** 全体の状態（仕様書 第23.8.7節「全体の状態」の「ローカルの形の判断の決まり」）。 */
  health: HealthViewRow;
}


/** システムログの絞り方（仕様書 第16.10.4節）。 */
export interface SystemLogQuery {
  from: string;
  to: string;
  levels?: string[];
  service?: string;
  q?: string;
  requestId?: string;
  runId?: string;
  /** クラウドの形の運営だけ: 会社（`system` なら会社に属さない分）。 */
  tenant?: string;
  before?: string;
  beforeId?: string;
}

/** システムログの 1 行。 */
export interface SystemLogLineView {
  id: string;
  at: string;
  level: string;
  service: string;
  msg: string;
  tenantId: string | null;
  userId: string | null;
  requestId: string | null;
  runId: string | null;
  fields: Record<string, unknown>;
}

/** システムログの 1 回分。 */
export interface SystemLogPage {
  items: SystemLogLineView[];
  next: { before: string; beforeId: string } | null;
  range: { from: string; to: string };
}

/** 日ごとの改ざんの確かめ。 */
export interface SystemLogDigestView {
  day: string;
  rows: number;
  sha256: string;
  chain: string;
  nowRows?: number;
  intact?: boolean;
}

/** 証拠保全の 1 つ。 */
export interface EvidenceView {
  id: string;
  scope: 'machine' | 'tenant' | 'all';
  tenantId: string | null;
  reason: string;
  createdKind: 'user' | 'operator' | 'system';
  createdBy: string;
  rangeFrom: string;
  rangeTo: string;
  status: 'pending' | 'building' | 'ready' | 'failed' | 'deleted';
  size: number | null;
  sha256: string | null;
  failure: string | null;
  createdAt: string;
  readyAt: string | null;
  deletedAt: string | null;
}

/** 絞り方を問い合わせの文字にする。 */
export function logQuery(q: SystemLogQuery): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
    p.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  return p.toString();
}

/** 本人の WordPress の接続（個人設定。仕様書 第45.16節）。パスワードは持たない。 */
export interface WordPressUserView {
  connected: boolean;
  siteUrl: string | null;
  username: string | null;
  displayName: string | null;
  roles: string[];
  connectedAt: string | null;
  /** サイトの更新に足りない権限（つないだときだけ返る）。 */
  missing: string[];
}

/** お客様の一覧の 1 行。 */
export type CrmAccountRow = CrmAccount & { ownerName: string; openDeals: number; openAmount: number; nextFollowup: { title: string; dueOn: string } | null; /** 管理者に、名前と見せる人だけを見せる行か */ restricted: boolean };

/** 見せる人を選ぶときに読むもの。 */
export interface CrmAudienceChoices { groups: { id: string; name: string; memberCount: number }[]; elsewhere: { label: string; count: number }[] }

/** お客様 1 件の詳しい中身。 */
/** プロジェクトの一覧の 1 件（第62.10節）。 */
export interface ProjectListView {
  project: Project;
  ownerName: string;
  role: 'owner' | 'member' | null;
  progress: number;
  tasks: number;
  impact: ProjectImpact | null;
  nextMilestone: { title: string; dueOn: string | null } | null;
  forecastEnd: string | null;
}

/** プロジェクト 1 件の中身（第62.10節）。 */
export interface ProjectDetailView {
  project: Project;
  ownerName: string;
  role: 'owner' | 'member' | null;
  canEdit: boolean;
  members: (ProjectMember & { name: string })[];
  tasks: (ProjectTask & { assigneeName: string; critical: boolean; forecastOn: string | null })[];
  links: ProjectLink[];
  events: (ProjectEvent & { userName: string })[];
  alerts: (ProjectAlert & { taskTitle: string })[];
  /** 作業に結んだもの（第62.6節）。 */
  refs: ProjectTaskRef[];
  progress: number;
  forecastEnd: string | null;
  shortBy: number;
  /** 協力者（社外の人と、アカウントの無い社内の人。第62.19.1節）。 */
  partners: ProjectPartnerView[];
}

/** 画面に出す協力者 1 人。 */
export interface ProjectPartnerView extends ProjectPartner {
  /** 呼び方（「山田さん（見本工務店）」） */
  label: string;
  /** 窓口の名前（空なら責任者） */
  contactName: string;
  openTasks: number;
  lastMailAt: string | null;
}

/** 表の取り込みの結果（第62.19.4節）。 */
export interface ProjectImportView {
  ok: true; projectId: string; name: string; created: boolean; tasks: number; milestones: number;
  skipped: { row: number; reason: string }[];
  unknownPeople: string[];
  duplicates: number;
  by: 'ai' | 'header';
}

/** 自分の作業 1 つ（第62.10節）。 */
export interface MyProjectTaskView {
  task: ProjectTask;
  projectId: string;
  projectName: string;
  group: 'late' | 'today' | 'week' | 'waiting' | 'later';
  waitingNames: string[];
  impact: ProjectImpact | null;
}

/** ゴールから計画の案を作った結果。 */
export type ProjectPlanResult =
  | { status: 'questions'; questions: string[] }
  | { status: 'created'; projectId: string; name: string; tasks: number; milestones: number; dueOn: string | null; finish: string | null; shortBy: number; critical: string[]; unknownPeople: string[]; doneWhen: string[] };

/** 書く欄の結果。 */
export interface ProjectReportView {
  done: string[];
  candidates: { id: string; title: string; project: string }[];
  read: boolean;
  refused: string[];
  /** 休む・抜けると書いたときの、その間の作業と引き継ぎの扱い。 */
  handover?: string[];
}

export interface CrmAccountDetailView {
  account: CrmAccount & { ownerName: string };
  links: { kind: CrmLinkKind; refId: string; label: string }[];
  events: (CrmEvent & { label: string; userName: string })[];
  deals: CrmDeal[];
  followups: CrmFollowup[];
  /** ほかのお客様との関係（見せないお客様との関係は入らない。第60.18.7節）。 */
  relations: CrmRelation[];
  /** このお客様にまとめたお客様（「別の会社」で戻せる）。 */
  merged: { id: string; name: string }[];
  /** 見せる人の名前（会社で共有なら空）と、見せる人を決められるか。 */
  audience: { names: string[]; canDecide: boolean };
  /** 管理者が、見せる人に入っていないお客様を開いた（中身は空）。 */
  restricted: boolean;
  /** 商談に結んだプロジェクトの進み具合（商談の ID → 進み具合。見られるものだけ。第62.18.8節）。 */
  projects?: Record<string, ProjectLinkedInfo>;
}

/** 担当ごとの数（活動の量は含めない）。 */
export interface CrmOwnerTotal { ownerId: string; ownerName: string; open: number; openAmount: number; won90: number; wonAmount90: number }
