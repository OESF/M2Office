/**
 * @file API プロセスが共有する依存（永続化・LLM・接続口・ファイル・エンジン・秘書）を組み立てる。
 *
 * LLM の提供者と業務システムへの接続口は設定で切り替える。
 * 鍵や OAuth クライアントが無い開発環境では、スタブとダミー接続で動く。
 *
 * @see 仕様書 第20.2節 LLM 抽象化層
 * @see ADR-0003 外部接続の手前に接続口を設ける
 */

import { createHash } from 'node:crypto';
import {
  assertDatabaseConfigured, PlatformAiSource, PostgresPlatformAiSettingsReader, envTenantCapJpy, InventoryMarketService, PostgresMarketStore, competitorPriceFacts, type CompetitorPriceFact,
  HelpFeedback, PostgresHelpFeedbackStore, PostgresHelpNoteStore, noteText, type HelpNoteStore,
  withoutIncomeAgent, PostgresRepository, ToolRegistry, BUILTIN_TOOLS, GoogleDataRetention, GoogleRevocation, agentUsesGoogle,
  MailEntrance, PostgresMailEntranceStore, scheduleChecks, CounterpartService, PostgresCounterpartStore, ChatEntrance, PostgresChatEntranceStore, FormEntrance, PostgresFormEntranceStore, SiteChatService, PostgresSiteChatStore, type SiteChatForInquiry, siteChatReaderFrom, CallEntrance, PostgresCallEntranceStore, ExtensionSettings, CommunityCatalog,
  RunEngine, Secretary, OFFICIAL_AGENTS, buildConnector, LocalFileStore,
  ClosingService, PostgresClosingStore, SlackReceptionNotifier, type ReadyMade, createLoggerFromEnv, HelpCatalog, BufferedHealthSink, PostgresHealthStore, installHealthSink, BufferedGoogleUsageSink, PostgresGoogleUsageStore, installGoogleUsageSink, type GoogleUsageStore, installPoolLogger, keepAliveOnTransientErrors, workerDown, PostgresApiGapStore, installApiGapSink, createPool, OpsAppSide, ProxyAccessStore, type HealthStore, parseArticle, parseManual, ExtensionHub, HttpMcpClient, loadExtensions, loadTemplates, PostgresTemplateShareStore,
  TenantAiResolver, platformAi, platformKeyAllowed, secretBoxFromEnv, enqueueJob, LOOKUP_AGENT_ID, businessDayChecker, deploymentFromEnv, localLlmFromEnv, buildGoogleAgent, googleAgentPreview, type GoogleAgent,
  defaultGeminiModels, ConnectionCredentials, type ConnectionAuthProvider,
  PostgresChatInboxStore, type ChatInboxStore,
  CardService, PostgresContactStore, cardsAccess, type ContactStore, GoogleContactsService, TerminalService, PostgresTerminalStore, BadgeService, PostgresBadgeStore, BulkMailService, PostgresBulkMailStore, NoticeService, PostgresNoticeStore, MemoService, PostgresMemoStore, ExtTableService, PostgresExtRecordStore, type ExtRecordStore, PostgresExtensionVersionStore, type ExtensionVersionStore, ExtensionBuilder, ExtRuleRunner, PostgresRuleFiringStore, PostgresExtensionUsageStore, type ExtensionUsageStore, PostgresExtCalcCheckStore, type ExtCalcCheckStore, geocoderFromUrl,
  LawBulletinService, LawGaps, PostgresLawNoticeStore, PostgresLawBulletinStore, PostgresLawWatchStore, type LawBulletinStore, type LawWatchStore, lawFactsFrom, officialPageReader, InventoryService, InventoryEvents, InventoryWatch, InventoryBookings, InventoryPublisher, InventorySales, PostgresSalesStore, ExternalApps, PostgresAppStore, AppLinks, AppKnowledgeSearch, SecurityWatch, PostgresSecurityStore, googleLoginAccessFrom, PostgresRuntimeBeatStore, DeliveryService, PostgresDeliveryStore, DELIVERY_SEND, PostgresSlideImageHost, PostgresSlideDeckStore, SlideDeckService, PostgresSlideThemeStore, SlideThemeService, openMailbox, JanLookupService, PostgresInventoryStore, inventoryAccess, ColumnService, PostgresColumnStore, InquiryService, PostgresInquiryStore, inquiriesAccess, contactBookFrom, CompetitorService, PostgresCompetitorStore, competitorsAccess, crawlerUserAgent, isLocalPolicy, AnnouncementService, PostgresAnnouncementStore, announcementsAccess, ContractService, PostgresContractStore, contractsAccess, SalesDocService, PostgresSalesDocStore, salesDocsAccess, salesInventoryFrom, CONTRACT_REVIEW_AGENT_ID, ReservationService, PostgresReservationStore, reservationsAccess, SubsidyService, PostgresSubsidyStore, MockResearchProvider, subsidiesAccess, DecisionService, PostgresDecisionStore, decisionNumbersFrom, decisionProjectsFrom, decisionPublicDataFrom, decisionsAccess, MemberService, PostgresMemberStore, membersAccess, PrintDesignService, PostgresPrintDesignStore, printDesignsAccess, MediaStudioService, PostgresMediaStudioStore, mediaStudioAccess, signageForMedia, withAiUsage, MailService, MailFiling, MailWatch, PostgresMailStore, LibraryService, LibraryMailWatch, LibraryKeeper, PostgresLibraryStore, libraryAccess, libraryReaderFor, libraryContactOf, CanvaService, HttpCanvaApi, MockCanvaApi, PostgresCanvaConnectionStore, MEMBER_LINE_SEND, LineApiVerifier, MockLineVerifier, JGrantsApi, MockJGrants, signageForAnnouncements, ANNOUNCEMENT_PUBLISH, WEB_COLUMN_PLACE, announcementMailFrom, SiteUpdateService, CompanyDesignService, PostgresCompanyDesignStore, PostgresSiteEditStore, PostgresWordPressUserStore, siteUpdatesAccess, SITE_UPDATE_APPLY, WebReviewService, PostgresWebReviewStore, webReviewAccess, WEB_REVIEW_REQUEST, EffectService, PostgresEffectStore, KnowledgeGaps, PostgresKnowledgeGapStore, PostgresSystemLogStore, SystemLogSink, attachLogSink, webReviewColumnsFrom, webReviewEventsFrom, inquiryCountsFrom, competitorLinksFrom, ColumnPlanner, columnMaterialsFrom, HttpPageFetcher, webColumnsAccess, ColumnSignageService, PostgresColumnSignageStore, signageForColumns, HrService, PostgresHrStore, hrAccess, SignageService, SignageInterrupts, SignageSets, PostgresSignageStore, signageAccess, applyStockChanges, AttendanceService, PostgresAttendanceStore, PayrollService, PostgresPayrollStore, LiveLawBook, LaborCalendar, YearEndService, PostgresYeaStore, SocialInsuranceService, PostgresSocialStore, LaborInsuranceService, PostgresLaborStore, ShiftService, PostgresShiftStore, HrBooksExport,
  type SecretBox, type GeminiModels,
  PostgresDemoStore, demoSubdomain, isDemoTenantId, seedDemoCompany, BUILTIN_EXTENSIONS, type DemoStore,
  type FileStore, type TenantExtensions, type HelpArticle, type ManualMeta, type LlmProvider, type Logger, type Repository, type WorkspaceConnector, aiUsageMeterFromEnv, setEnqueueAiGuard, appPath,
  siteHandOff, userSites, outputSiteOf, siteChildFinished,
  ExpenseService, PostgresExpenseStore, CrmService, PostgresCrmSurveyStore, type InquiryCustomerContext, PostgresCrmStore, PostgresGoogleCopies, crmSourcesFrom, crmContactsPortFrom, crmPersonPortFrom, decisionSales, ProjectService, PostgresProjectStore, COMPANY_RULES_MAIL, ruleHrFactsFrom, ruleHrDiffsFrom, ruleTermsFrom, ruleExpenseDriftsFrom, extensionRulesFrom, overtimeUntilFrom, CompanyRuleService, PostgresCompanyRuleStore, PROJECTS_PARTNER_ASK, projectSourceOf, projectDecisionsFrom, projectStaffFrom, projectCardsFrom, expensePeopleFrom, expensePayrollFrom, AccountingService, PostgresAccountingStore, buildSampleBooks, stockValueFrom,
  ReceptionService, PostgresReceptionStore, receptionCardOf, receptionAddressOf, receptionPlacesOf, ReceptionDevices, PostgresDeviceStore, ReceptionKiosk, JmaWeather, OverseasWeather, receptionMoment,
} from '@m2office/core';
import {
  ReportExportService, PostgresReportExportStore, exportSources, exportCatalog, plainTableContent, exportRows, serviceReport, monthRange,
  type ExportSourceDeps, type ExportViewer, type ExportCandidate, answerOfSteps,
} from '@m2office/core';
import type { ExportSourceKind } from '@m2office/shared';
/** 会社の画面の入口（書き出したファイルに入れる M2Office へのリンク。`APP_BASE_URL` の `{tenant}` をサブドメインに。ワーカーと同じ）。 */
const tenantAppUrl = (subdomain: string): string =>
  (process.env['APP_BASE_URL'] ?? `http://{tenant}.${process.env['BASE_DOMAIN'] ?? 'lvh.me'}:${process.env['WEB_PORT'] ?? 3100}`).replace('{tenant}', subdomain);
import { ACCOUNTING_EXTENSION_ID, receptionistOf, VOICE_CHOICES, COLUMN_NARRATION_TTS_MODEL } from '@m2office/shared';
import { canRunAgent, canUseAgent, siteScopeTarget, RISK_ORDER, type RiskLevel, type AgentDefinition, type ContactScope, type HrSettings, type InventorySettings, type SignageSettings, type WebColumnSettings, type InquirySettings, type CompetitorSettings, type AnnouncementSettings, type WebReviewSettings, type ContractSettings, type SalesDocsSettings, type TaxRateEntry, type ReservationSettings, type SubsidySettings, type DecisionSettings, type MemberSettings, type PrintDesignSettings, type MediaStudioSettings, type LibrarySettings, type SiteUpdatesSettings, fileInputKey } from '@m2office/shared';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadApiDocs } from './api-docs-page.js';
import { loadAuthConfig, type AuthConfig } from './auth/config.js';
import { OAuthStateStore } from './auth/oauth-state.js';
import { HandoffStore } from './auth/handoff.js';
import { DebugLog, debugEnabled } from './debug/log.js';
import { QUIET_TRACES, traceTitle } from './debug/trace.js';
import { printDriveFor } from './print-drive.js';
import { installExtensionPackage, setBuiltinEnabled } from './extension-switch.js';

/** API プロセス全体で共有する依存。 */
export interface AppDeps {
  repo: Repository;
  /** 運営主体の設定を読む口（第23.8.14節。内蔵の拡張の提供者の表記）。 */
  opsSide: OpsAppSide;
  /** ローカルの形の、制度の見回りの記録（仕様書 第59.13節）。クラウドの形では使えない */
  onsiteLaw: { store: LawWatchStore; bulletins: LawBulletinStore };
  /** 制度の変更の知らせと、まだ対応していない変更（仕様書 第59.7.1節・第59.12.7節） */
  lawBulletins: LawBulletinService;
  /** 消費税の税率の表（運営がマスター管理画面で直したもの。無ければ同梱の表。仕様書 第15.1.1.1節）。会社は読むだけ */
  taxRates(): Promise<TaxRateEntry[]>;
  /** 代理アクセスの申請と閲覧のログイン状態（第23.6.1節）。 */
  proxy: ProxyAccessStore;
  llm: LlmProvider;
  connector: WorkspaceConnector;
  files: FileStore;
  registry: ToolRegistry;
  engine: RunEngine;
  secretary: Secretary;
  auth: AuthConfig;
  /** アプリログ（開発規約 第7章）。 */
  log: Logger;
  /** 接続先の健全性の置き場（仕様書 第6.7.6節）。ダッシュボードの「接続先」が読む。 */
  health: HealthStore;
  /** Google の API を呼んだ回数（仕様書 第14.3.5.5節）。 */
  googleUsage: GoogleUsageStore;
  /** AI のための Google のつなぎ（MCP）の準備・切り替え・問い（第14.3.6節）。 */
  googleAgent: GoogleAgent;
  /** デバッグモードの記録（仕様書 第20.4.1節「デバッグモード」）。`M2O_DEBUG=true` のときだけある。 */
  debug: DebugLog | null;
  /** ヘルプの記事（仕様書 第6.10節）。業務のマニュアルの章を含む。 */
  help: HelpCatalog;
  /** ヘルプで読める業務のマニュアル（名前・木の区分の名前・どの内蔵の拡張のものか。第6.10.7.3節）。 */
  helpManuals: HelpManual[];
  /** 外部のアプリ（仕様書 第13.4.1節）。鍵・機能・承認・回数の上限・書き込みの通知の番号。 */
  apps: ExternalApps;
  /** 外部のアプリの機能「アカウントを結び付ける」（第11.12節）。結び付いた本人として行う機能は、ここで本人を引く。 */
  appLinks: AppLinks;
  /** 外部のアプリの機能「ナレッジを検索する」（第11.12節）。 */
  appKnowledge: AppKnowledgeSearch;
  /** 不正の兆しの見張り（第16.8節）。ログインの締め出しと、秘書の見張りの受け口に使う（見回りはワーカー）。 */
  security: SecurityWatch;
  /** 外部のアプリからの配信の依頼（第13.4.4節）。 */
  deliveries: DeliveryService;
  /** スライドの画像の使い捨ての置き場（仕様書 第9.4.2節「段 2」）。公開の道が読む。 */
  slideImages: PostgresSlideImageHost;
  /** 作ったスライド（仕様書 第9.4.2節「作ったスライドの扱い」）。一覧・共有の切り替え・削除と、実行のツールが使う。 */
  slideDecks: SlideDeckService;
  /** Google スライドのテーマ（仕様書 第9.4.2節「Google スライドのテーマを使う」）。 */
  slideThemes: SlideThemeService;
  /** 有効になっていない Google の API（仕様書 第6.6.2節「足りない API を知らせる」）。管理者ページの「状態」が読む。 */
  apiGaps: PostgresApiGapStore;
  /** 動いている環境（第8.6.7.1節）。API とワーカーが置く知らせの置き場と、この API の起動の時刻。 */
  runtime: { store: PostgresRuntimeBeatStore; startedAt: Date };
  /**
   * ワーカーが止まっているか（知らせが 3 分途絶えた。第8.6.7.1節「ワーカーが止まったら」）。30 秒だけ覚えておく。
   * 読めなければ `false`（推測で止まっているとは言わない）
   */
  workerDown(): Promise<boolean>;
  /** 開発者向けのヘルプで見せる API の定義（`docs/api/<名前>.openapi.yaml`。名前 → 題と中身。第6.10.7.4節）。 */
  apiDocs: Map<string, { title: string; text: string }>;
  /** ヘルプを育てる（見つからなかった質問と、役に立ったか。仕様書 第6.10.10節） */
  helpFeedback: HelpFeedback;
  /** 秘書が答えられなかった問い（第11.13.6節）。誰が聞いたかは持たない。見るのは管理者だけ。 */
  knowledgeGaps: KnowledgeGaps;
  /** ヘルプの会社の補足（仕様書 第6.10.7節） */
  helpNotes: HelpNoteStore;
  /** Google から取得したデータの保持（仕様書 第14.3.2節）。連携の解除のときに中身を消す。 */
  retention: GoogleDataRetention;
  /** Google の許可がなくなったとき（取り消し・OAuth クライアントの削除・利用者の停止）の後始末（仕様書 第6.5.2.1節）。 */
  revocation: GoogleRevocation;
  /** 拡張機能（公式の配布元と、会社が取り込んだもの）。会社ごとの見え方は {@link tenantView} で引く。 */
  hub: ExtensionHub;
  /** 会社から見た拡張機能・業務エージェント・ツールの全体（仕様書 第12.10節）。 */
  tenantView(tenantId: string): Promise<TenantExtensions>;
  /**
   * その会社で使える業務エージェント（公式と、導入済み・有効な拡張機能）。
   * 管理者が業務と承認の画面で無効にしたもの（第6.6.5節）は含む。
   *
   * @param userId 指定すると、その人の利用範囲（第16.7節）の中のものだけに絞る。管理者ページの一覧では省く
   */
  agentsFor(tenantId: string, userId?: string): Promise<AgentDefinition[]>;
  /**
   * その人がその業務を使えるか（導入済み・有効、かつ利用範囲の中。第16.7.4節）。
   * 範囲の外の業務は、起動の API で「見つからない」として扱う。
   */
  canUse(tenantId: string, userId: string, agentId: string): Promise<boolean>;
  /** その会社で業務エージェントを使えるか。 */
  isAvailable(tenantId: string, agentId: string): Promise<boolean>;
  /** 秘密の値の暗号化（仕様書 第14.3.3節「保存」）。 */
  box: SecretBox;
  /** 会社ごとの AI（Gemini・ローカル AI と、会社の AI の方針。仕様書 第16.3.7.1節）。 */
  ai: TenantAiResolver;
  /** システムログと証拠保全の置き場（仕様書 第16.10節）。 */
  systemLogs: PostgresSystemLogStore;
  /**
   * ローカルの形（仕様書 第8.6節）で入っている 1 社のサブドメイン（`M2O_ONSITE_TENANT`）。クラウドの形では `null`。
   *
   * @remarks ローカルの形では、アドレスにかかわらずこの会社に決める
   */
  onsiteTenant: string | null;
  /**
   * OAuth の戻り先の URI と、使い捨ての state の置き場。
   * `redirectUri` は Google、`connectionRedirectUri` は認証の要る会社の接続（仕様書 第12.11.6.2節）の戻り先
   */
  oauth: { redirectUri: string; connectionRedirectUri: string; states: OAuthStateStore };
  /** 本人の Canva の接続（仕様書 第41.19.3節）。運営が設定していなければ `null`。 */
  canva: CanvaService | null;
  /** 認証の要る会社の接続の認可（仕様書 第12.11.6.4節）。接続の確認とツールの取り直しで使う。 */
  connections: ConnectionCredentials;
  /** ログインの `state`（仕様書 第16.1.2節）。業務の連携のものとは別に持つ。 */
  loginStates: OAuthStateStore;
  /** ログインの引換券（仕様書 第16.1.2節）。運営のホストから会社のホストへ渡す。 */
  handoffs: HandoffStore;
  /**
   * 名刺管理（内蔵の拡張。仕様書 第27章）。
   *
   * @remarks `access` は、会社が名刺管理を使っていて利用者が利用範囲の中なら、取り込んだ名刺の既定の範囲を返す（使えなければ `null`）
   */
  cards: {
    service: CardService; store: ContactStore; access(tenantId: string, userId: string): Promise<{ defaultScope: ContactScope } | null>;
    /** まとめてのメール（第27.9.1節）。 */
    bulk: BulkMailService;
    /** 本人の Google の連絡先へのつなぎ（第27.15節）。 */
    google: GoogleContactsService;
  };
  /** 社内のお知らせ（仕様書 第10.15節）。画面の API・秘書・朝のブリーフが同じものを使う。 */
  notices: NoticeService;
  /** 秘書のメモ（仕様書 第10.17節）。画面の API・秘書・ツールが同じものを使う。 */
  memos: MemoService;
  /** 宣言で作る拡張機能の表（仕様書 第50.4節）。画面と表の道具が同じ処理を使う。 */
  extensionTables: ExtTableService;
  /** 表の記録の置き場（拡張機能を削除・戻したときの印に使う。Q-394）。 */
  extensionRecords: ExtRecordStore;
  /** 自社専用の拡張機能の版（直すたびに残す。第50.9節）。 */
  extensionVersions: ExtensionVersionStore;
  /** 拡張機能を作る・直す・戻す・全員に出す（第50.8節）。 */
  extensionBuilder: ExtensionBuilder;
  /** 拡張機能を使った日と、片付けたもの（第50.19.6節）。 */
  extensionUsage: ExtensionUsageStore;
  /** 閉じた箱の計算の見本を通した結果（第50.19.8節）。 */
  extensionCalcChecks: ExtCalcCheckStore;
  /** Chat で秘書に頼む受け口の置き場（受け口の鍵・受け取った発言・後ろへ回した依頼の返す先。仕様書 第10.16.3節）。 */
  chatInbox: ChatInboxStore;
  /** 受付の知らせを送る、会社の Slack とのつなぎ（仕様書 第56.31.1節）。 */
  slack: SlackReceptionNotifier;
  /** Chat の窓口（第54.5.4節）。結びつけたスペースでの言及を窓口の業務へ渡す。 */
  chatEntrance: ChatEntrance;
  /** Web のフォームの入口（第54.5.5節）。公開のページで受け、拡張機能の業務を始める。 */
  formEntrance: FormEntrance;
  /** サイトのチャット（第51章）。会社のサイトのお客様の質問に、承認した情報だけで答える。 */
  siteChat: SiteChatService;
  /** 外からの呼び出しの入口（第54.5.6節）。入口ごとの URL で受け、拡張機能の業務を始める。 */
  callEntrance: CallEntrance;
  /** 拡張機能の会社ごとの設定（第54.7.1節）。管理者ページの画面と秘書の道具で入れ、業務に渡す。 */
  extensionSettings: ExtensionSettings;
  /** コミュニティの配布元（第54.7.2節）。`M2O_COMMUNITY_CATALOG` が空なら使わない。 */
  communityCatalog: CommunityCatalog;
  /**
   * 在庫管理（内蔵の拡張。仕様書 第29章）。
   *
   * @remarks `access` は、会社が在庫管理を使っていて利用者が利用範囲の中なら、会社の在庫管理の設定を返す（使えなければ `null`）
   */
  inventory: {
    service: InventoryService;
    /** 予約との引き当て（第29.13節）。 */
    bookings: InventoryBookings;
    /** Web への公開（第29.12節）。 */
    publisher: InventoryPublisher;
    /** 外部のアプリの在庫の機能（商品の一覧・販売の通知。第29.20.1節）と、照らせなかった販売。 */
    sales: InventorySales;
    /** JAN から商品名を引く（第29.6節、Q-111）。 */
    jan: JanLookupService;
    /** 販売品の相場と競合の比較（第29.24節）。 */
    market: InventoryMarketService;
    /** 会社の行事（第29.25.4節）。 */
    events: InventoryEvents;
    access(tenantId: string, userId: string): Promise<InventorySettings | null>;
  };
  /**
   * サイネージ（内蔵の拡張。仕様書 第31章）。
   *
   * @remarks `access` は、会社がサイネージを使っていて利用者が利用範囲の中なら、会社のサイネージの設定を返す（使えなければ `null`）
   */
  signage: {
    service: SignageService;
    /** 割り込み・よく出す案内・呼び出しの受け口・会社のジングルの音（段 2。第31.7節・第31.8節）。 */
    interrupts: SignageInterrupts;
    /** PDF と Google スライドのまとまり（第31.19.3節）。 */
    sets: SignageSets;
    access(tenantId: string, userId: string): Promise<SignageSettings | null>;
  };
  /**
   * Web のコラム（内蔵の拡張。仕様書 第32章）。
   *
   * @remarks `access` は、会社が Web のコラムを使っていて利用者が利用範囲の中なら、会社の設定を返す（使えなければ `null`）
   */
  columns: {
    service: ColumnService;
    access(tenantId: string, userId: string): Promise<WebColumnSettings | null>;
    /** テーマ案・予定表・予約・貼るだけのページ（段 2。第32.18.4節） */
    planner?: ColumnPlanner;
    /** サイネージ用の画像（第32.18.6節） */
    signage?: ColumnSignageService;
  };
  /**
   * 問い合わせの記録（内蔵の拡張。仕様書 第33章）。
   *
   * @remarks `access` は、会社が問い合わせの記録を使っていて利用者が利用範囲の中なら、会社の設定を返す（使えなければ `null`）
   */
  inquiries: {
    service: InquiryService;
    access(tenantId: string, userId: string): Promise<InquirySettings | null>;
  };
  /**
   * 競合の分析（内蔵の拡張。仕様書 第36章）。探す・読むはワーカーが行い、API は受け付けと画面の読み出しをする。
   *
   * @remarks `access` は、会社が競合の分析を使っていて利用者が利用範囲の中なら、会社の設定を返す（使えなければ `null`）
   */
  competitors: {
    service: CompetitorService;
    access(tenantId: string, userId: string): Promise<CompetitorSettings | null>;
  };
  /**
   * お知らせの作成（内蔵の拡張。仕様書 第35章）。出すのは承認の後だけ（付属の業務「お知らせを出す」）。
   *
   * @remarks `access` は、会社がお知らせの作成を使っていて利用者が利用範囲の中なら、会社の設定を返す（使えなければ `null`）
   */
  announcements: {
    service: AnnouncementService;
    access(tenantId: string, userId: string): Promise<AnnouncementSettings | null>;
  };
  /** 会社の見た目（仕様書 第46章）。管理者ページの会社情報が使う。 */
  companyDesign: CompanyDesignService;
  /**
   * サイトの更新（内蔵の拡張。仕様書 第45章）。サイトに入れるのは承認の後だけ（付属の業務「サイトに入れる」）。
   *
   * @remarks `access` は、会社がサイトの更新を使っていて利用者が利用範囲の中なら、会社の設定を返す（使えなければ `null`）
   */
  siteUpdates: {
    service: SiteUpdateService;
    access(tenantId: string, userId: string): Promise<SiteUpdatesSettings | null>;
  };
  /** 契約の管理（内蔵の拡張。仕様書 第38章）。台帳と期限の見張り。契約書は会社の Google ドライブに置く。 */
  contracts: {
    service: ContractService;
    access(tenantId: string, userId: string): Promise<ContractSettings | null>;
  };
  /** 販売の書類と受注（内蔵の拡張。仕様書 第42章）。書類（注文書・納品書・請求書・領収書）と受注。 */
  salesDocs: {
    service: SalesDocService;
    access(tenantId: string, userId: string): Promise<SalesDocsSettings | null>;
  };
  /**
   * AI の受付（内蔵の拡張。仕様書 第56章）。来訪の予定と記録、担当者への知らせと返事。
   * 代わりの人への知らせ・カレンダーの予定から作る候補・古い記録の片付けはワーカーが行う。
   */
  reception: ReceptionService;
  /** 経費の精算（内蔵の拡張。仕様書 第57章）。経費・領収書・運賃の調べ・確かめと確定・会計への書き出し・アカウントの無い人のスマホの登録。 */
  expenses: ExpenseService;
  /** 会計（内蔵の拡張。仕様書 第58章）。明細と記録の取り込み・仕訳・月の締め・経営の相談・帳簿の書き出し。 */
  accounting: AccountingService;
  /** お客様との関係（内蔵の拡張。仕様書 第60章）。束ねる・出来事・商談・フォロー・AI のまとめ。記録の元は読むだけで書き換えない。 */
  crm: CrmService;
  /** プロジェクト管理（内蔵の拡張。仕様書 第62章）。ゴールから計画の案・進み具合・遅れの見回り。日付と遅れはプログラムが計算する。 */
  projects: ProjectService;
  /** 会社の決まりづくり（仕様書 第63章）。下書きは管理者だけが扱い、決めたときにだけ社内規程に入れる。 */
  companyRules: CompanyRuleService;
  /** 受付の端末（登録・鍵・生きている知らせ。第56.4節）と、端末からの受付（QR・番号・タッチの呼び出し・声の受付係の道具。第56.7節）。 */
  receptionKiosk: { devices: ReceptionDevices; kiosk: ReceptionKiosk };
  /** 会議室・社用車・備品の予約（内蔵の拡張。仕様書 第37章）。予約した人の Google カレンダーにも予定を入れる。 */
  reservations: {
    service: ReservationService;
    access(tenantId: string, userId: string): Promise<ReservationSettings | null>;
  };
  /** 補助金・助成金の案内（内蔵の拡張。仕様書 第39章）。月の調べものと締め切りの知らせはワーカーが行う。 */
  subsidies: {
    service: SubsidyService;
    access(tenantId: string, userId: string): Promise<SubsidySettings | null>;
  };
  /** 意思決定支援（内蔵の拡張。仕様書 第43章）。討論はワーカーが進め、API は画面へ差分を流す。 */
  decisions: {
    service: DecisionService;
    access(tenantId: string, userId: string): Promise<DecisionSettings | null>;
  };
  /** 会員とポイント（内蔵の拡張。仕様書 第40章）。ポイントの失効はワーカーが行う。 */
  members: {
    service: MemberService;
    access(tenantId: string, userId: string): Promise<MemberSettings | null>;
  };
  /**
   * 資料（内蔵の拡張。仕様書 第44章）。目録だけを持ち、本体は本人の Google ドライブ。
   * `mail` はメールの添付の取り込み（段 2。第44.4節）、`keeper` は OKF の書き出しと古い版の知らせ（段 3・段 4。第44.8節・第44.16節）。
   */
  library: {
    service: LibraryService;
    mail: LibraryMailWatch;
    keeper: LibraryKeeper;
    access(tenantId: string, userId: string): Promise<LibrarySettings | null>;
  };
  /** メールの画面（仕様書 第9.5.1.1節）。見回りは本物の会社はワーカー、見本の会社はこのプロセスで行う。 */
  mail: { service: MailService; watch: MailWatch };
  /** 販促物の作成（内蔵の拡張。仕様書 第41章）。字は M2Office が組み、画像は生成 AI（文字の無い画像）か渡した写真。 */
  printDesigns: {
    service: PrintDesignService;
    access(tenantId: string, userId: string): Promise<PrintDesignSettings | null>;
  };
  /** 画像と動画の作成（内蔵の拡張。仕様書 第64章）。字は M2Office が組み、絵は生成 AI（文字の無い絵）か渡した写真。 */
  mediaStudio: {
    service: MediaStudioService;
    access(tenantId: string, userId: string): Promise<MediaStudioSettings | null>;
  };
  /**
   * Webの分析（内蔵の拡張。仕様書 第34章）。担当の許可で読み、月の便りはワーカーが作る。API は画面と設定の読み書きをする。
   *
   * @remarks `access` は、会社が Webの分析を使っていて利用者が利用範囲の中なら、会社の設定を返す（使えなければ `null`）
   */
  webReview: {
    service: WebReviewService;
    access(tenantId: string, userId: string): Promise<WebReviewSettings | null>;
  };
  /** 効果の欄と効果のレポート（仕様書 第6.7.13節）。見るのは管理者だけ。毎月の分はワーカーが作る。 */
  effect: EffectService;
  /**
   * 画面の報告の書き出し（仕様書 第52章）。画面の「書き出す」と、秘書の付属の業務「報告の書き出し」が使う。
   *
   * @remarks 書き出せるのは、その報告を画面で見られる人だけ（`sources` が確かめる）
   */
  reportExports: { service: ReportExportService; catalog: (who: ExportViewer, kind?: ExportSourceKind) => Promise<ExportCandidate[]> };
  /** 人事・給与（内蔵の拡張。仕様書 第30章）。使えるのは会社で入れていて人事区画に入っている人だけ。 */
  hr: {
    service: HrService;
    /** 勤怠と有給（段 2。第30.6.1節・第30.7.1節）。 */
    attendance: AttendanceService;
    /** 給与の計算（段 3。第30.10.1節）。 */
    payroll: PayrollService;
    /** 労務カレンダー（第30.19.1節）。 */
    calendar: LaborCalendar;
    /** 年末調整（第30.15.1節）。 */
    yea: YearEndService;
    /** 社会保険の定時決定・随時改定・資格・加入の判定（第30.12.1節）。 */
    social: SocialInsuranceService;
    /** 労働保険の年度更新（第30.13.1節）。 */
    labor: LaborInsuranceService;
    /** シフト（第30.6.2節）。 */
    shifts: ShiftService;
    /** 共有の端末での打刻（第30.6.3節）。 */
    terminals: TerminalService;
    /** 社員証の QR での打刻（受付の端末。第30.6.4節・第56.27節）。 */
    badges: BadgeService;
    /** 帳簿をまとめて書き出す（解約のときに渡す。第30.17節・ADR-0054）。 */
    books: HrBooksExport;
    access(tenantId: string, userId: string): Promise<HrSettings | null>;
  };
  /** 会社の解約・データの書き出し・取りやめ（仕様書 第23.3.3節）。 */
  closing: ClosingService;
  /**
   * 体験版（仕様書 第23.3.2節、ADR-0115）。`subdomain` は入口の名前（`DEMO_SUBDOMAIN`）で、無ければ体験版を使わない。
   * `seed` は体験用の会社に見本の会社のデータを入れる（最初のログインのときに 1 度だけ）
   */
  demo: {
    store: DemoStore; subdomain: string | null; seed(tenantId: string, userId: string): Promise<{ failed: string[] }>;
    /** 自分で申し込むときのロボットよけの問題に付ける署名の鍵（第23.3.2節「ロボットよけ」）。 */
    challengeSecret: string;
  };
}

/** 経費の精算ができた年。書き出しで、領収書を年ごとに分けるときの始まり。 */
const EXPENSES_SINCE = 2026;

/**
 * 設定から依存を組み立てる。
 *
 * @remarks
 * LLM の提供者と業務システムへの接続口は、設定で切り替える（仕様書 第20.2節、第24.2節）。
 * 鍵や OAuth クライアントが未設定でも全体の流れを確認できるよう、
 * 既定ではスタブとダミー接続を使う。
 */
export function buildDeps(): AppDeps {
  // 本番でデータベースの接続先が無ければ、開発の既定につながず起動を止める
  assertDatabaseConfigured();
  const log = createLoggerFromEnv('api');
  // データベースの接続が切れたときの警告の書き先。置き場を作る前に置く
  installPoolLogger(log.child({ component: 'db' }));
  // データベースが一時的に止まっても、API ごと終わらないようにする（第8.6.7.1節「止まらないように」）
  keepAliveOnTransientErrors(log.child({ component: 'process' }));
  // システムログをデータベースにも書く（仕様書 第16.10.1節）
  const systemLogs = new PostgresSystemLogStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  attachLogSink(new SystemLogSink(systemLogs.query).start().accept);
  const repo = new PostgresRepository(
    process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office',
  );
  // 秘密の値の箱。接続口（google）がリフレッシュ トークンを戻すのにも使う
  const { box, devKey } = secretBoxFromEnv();
  // 接続先の健全性（仕様書 第6.7.6節）。呼び出しの成否と時間を手元に貯め、30 秒ごとに置き場へ流す
  const health = new PostgresHealthStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const healthSink = new BufferedHealthSink(health);
  installHealthSink(healthSink);
  setInterval(() => { void healthSink.flush(); }, 30_000).unref();
  // Google の API を呼んだ回数（仕様書 第14.3.5.5節）。会社ごと・製品ごと・日ごとに足し込む
  const googleUsage = new PostgresGoogleUsageStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const googleUsageSink = new BufferedGoogleUsageSink(googleUsage);
  installGoogleUsageSink(googleUsageSink);
  setInterval(() => { void googleUsageSink.flush(); }, 30_000).unref();
  // 動いている環境の知らせの置き場と、ワーカーが止まっているかの答え（30 秒覚える。第8.6.7.1節）
  const runtimeStore = new PostgresRuntimeBeatStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  let workerCheck = { at: 0, down: false };
  // 有効になっていない Google の API（仕様書 第6.6.2節「足りない API を知らせる」）。断られたら覚え、管理者に知らせる
  const apiGaps = new PostgresApiGapStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { repo, logger: log });
  installApiGapSink(apiGaps);
  // Google の側で許可が外されたときの後始末（仕様書 第6.5.2.1節 経路 2・3）。後始末の役は下で組み立ててから結び付ける
  let onGrantLost: ((tenantId: string, userId: string, refreshTokenEnc: string) => Promise<unknown>) | null = null;
  // AI が動かす Google の読み書きを、会社ごとに MCP へ切り替えるつなぎ（仕様書 第14.3.6節、ADR-0199）。切り替えていない会社は REST のまま
  const googleAgent = buildGoogleAgent({
    repo, box, databaseUrl: process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', deployment: deploymentFromEnv(process.env), preview: googleAgentPreview(process.env), logger: log, restUsage: googleUsage,
  });
  const connector = buildConnector(process.env['CONNECTOR_MODE'] ?? 'mock', {
    agent: googleAgent,
    repo, box, mockTenants: (process.env['CONNECTOR_MOCK_TENANTS'] ?? '').split(','),
    production: process.env['NODE_ENV'] === 'production',
    // 体験用の会社の Google の部分は、本番でも見本で動かす（第23.3.2節）
    alwaysMock: isDemoTenantId,
    onRevoked: async (p, enc) => { await onGrantLost?.(p.tenantId, p.userId, enc); },
  });
  // 見本の会社は外のサイトを読まない。体験用の会社は、Google の部分は見本でも外のサイトは読む（三浦さんが決めた。第23.3.2節「外部への接続」）
  const noOutside = (tenantId: string) => connector.sourceFor(tenantId) === 'mock' && !isDemoTenantId(tenantId);
  const registry = new ToolRegistry();
  for (const tool of BUILTIN_TOOLS) registry.register(tool);

  // 認証の要る会社の接続の認可（仕様書 第12.11.6.4節）。ツールを呼ぶときに依頼した本人の認可を付ける
  const connections = new ConnectionCredentials({ repo, box });
  const hub = buildHub(repo, registry, log, connections);
  // 別のモデルへ退避したことはアプリのログに残す（仕様書 第20.2.5節）
  // 運営の鍵と運営の上限は、マスター管理画面の設定を 1 分ごとに読み直す（第23.8.14節）。画面に無ければ配備の設定
  const platformBase = buildAi(hub, log);
  const platformSource = new PlatformAiSource({
    reader: new PostgresPlatformAiSettingsReader(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    box, base: platformBase, envTenantCapJpy: envTenantCapJpy(process.env), models: defaultGeminiModels(), logger: log,
  }).start();
  const platform = { ...platformBase, llm: platformSource.llm, research: platformSource.research };
  const llm = platform.llm;
  const tenantView = (tenantId: string) => hub.forTenant(tenantId);
  /** その人の利用範囲の判定を作る。会社の設定と、その人の所属するグループを読む。 */
  // 利用範囲（第16.7節）と権限区画（第16.3.6節）の両方を見る
  const scopeOf = async (tenantId: string, userId: string) => {
    const [settings, groups, compartments] = await Promise.all([
      repo.getTenantSettings(tenantId), repo.listUserGroupIds(tenantId, userId), repo.listUserCompartments(tenantId, userId),
    ]);
    return (def: AgentDefinition) => canRunAgent(settings.access, def, userId, groups, compartments);
  };
  const agentsFor = async (tenantId: string, userId?: string) => {
    const { agents } = await tenantView(tenantId);
    if (!userId) return agents;
    const allowed = await scopeOf(tenantId, userId);
    return withoutIncomeAgent(agents.filter(allowed), () => accounting.income.tab({ tenantId, userId }));
  };
  const canUse = async (tenantId: string, userId: string, agentId: string) => {
    const def = (await tenantView(tenantId)).agents.find((a) => a.id === agentId);
    return !!def && (await scopeOf(tenantId, userId))(def) && (await withoutIncomeAgent([def], () => accounting.income.tab({ tenantId, userId }))).length > 0;
  };
  const isAvailable = async (tenantId: string, agentId: string) => (await tenantView(tenantId)).isAvailable(agentId);

  const files = new LocalFileStore(fileStorageDir());
  // Google のデータを扱うツールは、内蔵のツールのうち権限（google）を宣言しているもの（第9.4.4節）
  // メールの画面の一覧（第9.5.1.1節）。片付いてから 7 日で消し、連携の解除ではすぐ消す
  const mailStore = new PostgresMailStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  // お客様の記録（第60章）。本人のメールと予定から付けた出来事は、Google を切断しても残す（第60.5.2節）
  const crmStore = new PostgresCrmStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const retentionRef = new GoogleDataRetention({ repo, isGoogleTool: (name) => !!registry.get(name)?.google, logger: log, mailStore, copies: new PostgresGoogleCopies(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office') });
  const research = platform.research;
  if (devKey) log.warn('M2OFFICE_SECRET_KEY が未設定のため、開発用の固定の鍵で秘密の値を暗号化しています（本番では起動しません）');
  // AI の利用の記録と上限（仕様書 第6.6.2節、ADR-0079）
  // 体験版（第23.3.2節）。ゲストの表は運営のスキーマにあり、決めた関数だけを呼ぶ
  const demoStore = new PostgresDemoStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const aiMeter = aiUsageMeterFromEnv({
    repo, connectionString: process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', env: process.env,
    onError: (err) => log.warn('AI の利用を記録できませんでした', { err }),
    platform: platformSource,
    // 体験版の期間を通した上限（第23.3.2節「AI」）
    trial: async (tenantId) => {
      if (!isDemoTenantId(tenantId)) return null;
      const t = await demoStore.trial(tenantId);
      return t ? { capJpy: t.aiCapJpy, since: new Date(t.startedAt) } : null;
    },
  });
  setEnqueueAiGuard((tenantId, userId) => aiMeter.assert(tenantId, userId));
  const ai = new TenantAiResolver({
    // 運営の鍵はクラウドの形では体験版だけ（第23.4.5節、ADR-0151）
    platformAllowed: async (tenantId) => platformKeyAllowed(deploymentFromEnv(process.env), tenantId),
    repo, box, fallbackLlm: llm, fallbackResearch: research, meter: aiMeter,
    platformKey: platform.platformKey, platformKeyOf: () => platformSource.key(), testMode: platform.testMode,
    defaults: defaultGeminiModels(),
    baseUrl: platform.baseUrl,
    logger: log,
    // 配備の形とローカル AI（仕様書 第8.6節・第16.3.7.1節、ADR-0059）
    deployment: deploymentFromEnv(process.env), local: localLlmFromEnv(process.env),
  });
  // 名刺管理（内蔵の拡張。仕様書 第27章）。自分だけの名刺は持ち主でも絞るため、置き場は利用者を設定して問い合わせる
  const contactStore = new PostgresContactStore(
    process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office',
  );
  const bulkMailStore = new PostgresBulkMailStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const cards = {
    store: contactStore,
    service: new CardService({ store: contactStore, repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log }),
    access: cardsAccess(repo),
    bulk: new BulkMailService({
      store: bulkMailStore,
      repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
      // お知らせの作成のメールは窓口のアカウントから送る（第35.6.3節）
      mailbox: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox },
      // 続いている取引のあるお客様（第27.9.1節）。顧客管理は後で作るので、呼ばれたときに引く
      continuing: (tenantId, ids) => crm.continuingContacts(tenantId, ids),
    }),
    // 本人の Google の連絡先へのつなぎ（第27.15節）
    google: new GoogleContactsService({ store: contactStore, connector, repo, logger: log }),
  };
  // 社内のお知らせ（仕様書 第10.15節）
  const notices = new NoticeService({
    store: new PostgresNoticeStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo,
    // グループ宛てのお知らせを合う Chat のスペースにも投稿する（第10.15.1節、ADR-0080）
    chat: { connector, repo },
  });
  // 秘書のメモ（仕様書 第10.17節）。知らせと催促はワーカーが行う
  const memos = new MemoService({
    store: new PostgresMemoStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo,
  });
  // 宣言で作る拡張機能の表（仕様書 第50章、ADR-0154）。会社ごとに分けた共通の置き場 1 つ
  const extensionRecords = new PostgresExtRecordStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  // 使った日と片付けたもの（第50.19.6節）。人が表を読み書きした日を残し、使えば片付けを戻す
  const extensionUsage = new PostgresExtensionUsageStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const extensionCalcChecks = new PostgresExtCalcCheckStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const extensionTables = new ExtTableService({
    store: extensionRecords, repo, usage: extensionUsage,
    // 住所から位置を引く道具（会社の外に送らない。無ければ住所だけを残す。仕様書 第50.19.9節）
    ...(geocoderFromUrl(process.env['GEOCODER_URL']) ? { geocoder: geocoderFromUrl(process.env['GEOCODER_URL'])! } : {}),
  });
  const extensionVersions = new PostgresExtensionVersionStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  // 拡張機能を作る（第50.8節）。業務「拡張機能を作る」が使う。コミュニティに公開する形の下書きと受け付けへの口（第54.7.3節・第50.19.10節。クラウド版だけ）
  const extensionBuilder = new ExtensionBuilder({
    hub, repo, records: extensionRecords, versions: extensionVersions, usage: extensionUsage, deployment: deploymentFromEnv(process.env),
    shares: new PostgresTemplateShareStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  });
  // 拡張機能の決まり（第50.6節）。画面から書いた記録で、変わったときの決まりを動かす（日付・時刻の決まりはワーカーが動かす）
  new ExtRuleRunner({
    service: extensionTables, firings: new PostgresRuleFiringStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), hub, repo, logger: log,
    start: async (p) => (await enqueueJob(repo, { ...p, origin: 'rule', actor: { type: 'system', id: 'extension-rule' } })).runId,
  }).attach();
  // 消費税の税率の表（運営がマスター管理画面で直したもの。第15.1.1.1節。在庫・販売の書類・経費が同じ表を見る）
  const lawPool = createPool(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { max: 1, name: 'tax' });
  const taxSide = new OpsAppSide(lawPool);
  // 給与の法令の表。本体の表に、運営がマスター管理画面から入れた表を足す（第59.12.5節）
  const lawLive = new LiveLawBook(() => taxSide.lawTables());
  lawLive.start((err) => log.warn('運営が入れた給与の表を読めませんでした（前の表のまま使います）', { err }));
  // 在庫管理（内蔵の拡張。仕様書 第29章）。在庫は会社で共有する
  // 数が変わったら見張りが見直す（第29.14節）。見張りは処理を使うため、後から結び付ける
  let inventoryWatch: InventoryWatch | null = null;
  // 在庫が変わったら Web への公開を作り直す（第29.12.1節）。公開は処理を使うため、後から結び付ける
  let inventoryPublisher: InventoryPublisher | null = null;
  const inventoryStore = new PostgresInventoryStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', () => taxSide.taxRates());
  const inventoryService = new InventoryService({
    store: inventoryStore,
    repo, llm: (tenantId) => ai.llmFor(tenantId),
    onChanged: async (tenantId, itemIds) => inventoryWatch?.afterMoves(tenantId, itemIds),
    onPublicChange: (tenantId) => inventoryPublisher?.changed(tenantId),
    files,
  });
  inventoryPublisher = new InventoryPublisher({ store: inventoryService.store, service: inventoryService, repo, logger: log });
  // 予約との引き当て（第29.13節）
  const inventoryBookings = new InventoryBookings({
    store: inventoryService.store, service: inventoryService, repo, llm: (tenantId) => ai.llmFor(tenantId),
  });
  // 外部のアプリ（第13.4.1節）と、その在庫の機能（販売管理とのつなぎ。第29.20.1節）
  const apps = new ExternalApps({
    store: new PostgresAppStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo,
    activeItemIds: async (tenantId) => (await inventoryService.store.listItems(tenantId)).map((i) => i.id),
    warehouses: async (tenantId) => [...new Set((await inventoryService.locations(tenantId)).map((l) => l.warehouse))],
    // 機能ごとの設定の候補（第13.4.2節）。予約できるものは止めていないもの、業務は無効にしていないメニューの業務
    reservableItems: async (tenantId) => (await reservations.service.items({ tenantId, userId: 'system' }))
      .filter((i) => i.status === 'active').map((i) => ({ id: i.id, name: i.name })),
    agents: async (tenantId) => {
      const [view, settings] = await Promise.all([tenantView(tenantId), repo.getTenantSettings(tenantId)]);
      return view.agents.filter((d) => !settings.agents.disabled.includes(d.id) && d.menu !== false).map((d) => ({
        id: d.id, name: d.name,
        risk: view.registry.allowed(d.tools).reduce<RiskLevel>((max, t) => (RISK_ORDER[t.risk] > RISK_ORDER[max] ? t.risk : max), 'read'),
      }));
    },
    // サイネージの機能で使ってよい画面の候補（第13.4.3節。サイネージは下で作る。呼ばれるのは作った後）
    signageScreens: async (tenantId) => (await signageService.deps.store.listScreens(tenantId)).map((s) => ({ id: s.id, name: s.name })),
    // 配信を頼む機能の差出人の候補（窓口のアカウントの送信元。第33.24節）
    mailboxSendAs: async (tenantId) => { const mb = await openMailbox({ repo, box, sourceFor: (t) => connector.sourceFor(t) }, tenantId, 'person'); return mb ? mb.sendAs() : []; },
  });
  // スライドの画像の使い捨ての置き場（第9.4.2節「段 2」）。クラウドの形で、Google が画像を読みに来る
  const slideImages = new PostgresSlideImageHost(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  // 作ったスライド（第9.4.2節「作ったスライドの扱い」）
  const slideDecks = new SlideDeckService({
    store: new PostgresSlideDeckStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, connector,
  });
  // Google スライドのテーマ（第9.4.2節「Google スライドのテーマを使う」）
  const slideThemes = new SlideThemeService({
    store: new PostgresSlideThemeStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), connector,
  });
  // 外部のアプリからの配信の依頼（第13.4.4節）。受けた依頼の承認の業務を始め、結果と停止を渡す（送るのと受信を読むのはワーカー）
  const deliveries = new DeliveryService({
    store: new PostgresDeliveryStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, box,
    apps: { get: (tenantId, appId) => apps.get(tenantId, appId) },
    mailbox: (tenantId) => openMailbox({ repo, box, sourceFor: (t) => connector.sourceFor(t) }, tenantId, 'person'),
    startApproval: async (tenantId, deliveryId, requestedBy) => (await enqueueJob(repo, {
      tenantId, requestedBy, def: DELIVERY_SEND, input: { deliveryId }, origin: 'api', actor: { type: 'system', id: 'deliveries' },
    })).runId,
    logger: log,
  });
  const appLinks = new AppLinks({ store: apps.store, repo });
  const appKnowledge = new AppKnowledgeSearch({ repo, llmFor: (tenantId) => ai.llmFor(tenantId) });
  // 不正の兆しの見張り（第16.8節）。見回りはワーカーが行い、API はログインの締め出しと秘書の受け口に使う
  const security = new SecurityWatch({
    repo, store: new PostgresSecurityStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day),
    // 段 3: Google Workspace のログインの記録（担当の管理者の許可で読む。第16.8.6節）。API はダッシュボードの状態に使う
    google: googleLoginAccessFrom({ repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) }),
  });
  const inventorySales = new InventorySales({
    store: new PostgresSalesStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), service: inventoryService, repo, apps,
  });
  inventoryWatch = new InventoryWatch({ repo, service: inventoryService, bookings: inventoryBookings, sales: inventorySales, logger: log });
  // JAN から商品名を Gemini の Google 検索で引く（第29.6節）。「ローカルだけ」の会社では調べものが断られ、空のまま作る
  // JAN から商品名を引く（第29.6節・第29.11.3節）。Yahoo!ショッピングの Client ID があれば先にそちらで引く
  const inventoryJan = new JanLookupService({
    research: (tenantId) => ai.researchFor(tenantId), llm: (tenantId) => ai.llmFor(tenantId), logger: log,
    // 会社が管理者ページで入れた Client ID → 運営の環境変数の順（第29.11.3節）
    yahooAppId: async (tenantId) => (await repo.getTenantSettings(tenantId)).inventory.yahooClientId || process.env['YAHOO_CLIENT_ID'] || undefined,
  });
  // 販売品の相場と競合の比較（第29.24節）。競合の分析の置き場は後で作るため、後から結び付ける
  let competitorFactsOf: ((tenantId: string) => Promise<CompetitorPriceFact[]>) | null = null;
  const inventoryMarket = new InventoryMarketService({
    inventory: inventoryService, repo, store: new PostgresMarketStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    research: (tenantId) => ai.researchFor(tenantId), llm: (tenantId) => ai.llmFor(tenantId),
    competitorFacts: async (tenantId) => (competitorFactsOf ? competitorFactsOf(tenantId) : []),
  });
  // 会社の行事（第29.25.4節）。秘書に話した行事を入れて直す。お知らせから入れるのはワーカー
  const inventoryEvents = new InventoryEvents({ service: inventoryService, repo, llm: (tenantId) => ai.llmFor(tenantId), logger: log });
  const inventory = { service: inventoryService, bookings: inventoryBookings, publisher: inventoryPublisher, sales: inventorySales, jan: inventoryJan, market: inventoryMarket, events: inventoryEvents, access: inventoryAccess(repo) };
  // サイネージ（第31章）。秘書が割り込みを出すため、秘書より先に作る。画面と素材は会社で共有する
  // 背景色を決めていないときは会社の見た目の主の色（第46.5節）。会社の見た目はこの後で作るので、呼ばれたときに引く
  const signageService = new SignageService({
    store: new PostgresSignageStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, files, llmFor: (tenantId) => ai.llmFor(tenantId),
    design: (tenantId) => designFor(tenantId),
  });
  const signage = { service: signageService, interrupts: new SignageInterrupts({ service: signageService, repo }), sets: new SignageSets({ service: signageService, slides: connector.slides }), access: signageAccess(repo) };
  // 在庫の公開を作り直したときの品切れ・入荷を、サイネージの案内にする（第31.6.7節。会社が入れたときだけ）
  inventoryPublisher.onStockChange(async (tenantId, changes, current) => { await applyStockChanges(signageService, tenantId, changes, current); });
  // 人事・給与（第30章）。秘書が本人の打刻と有給に答え、朝のブリーフが労務の期限を読むため、業務と秘書より先に作る
  const hrService = new HrService({
    store: new PostgresHrStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, llm: (tenantId) => ai.llmFor(tenantId),
  });
  const shiftStore = new PostgresShiftStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const attendance = new AttendanceService({
    store: new PostgresAttendanceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    hrStore: hrService.deps.store, repo, shiftStore,
  });
  const payrollStore = new PostgresPayrollStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  // 労務カレンダー（第30.19.1節）
  const laborStore = new PostgresLaborStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  // 就業規則の届出は会社の決まりづくりから引く（この後で作るので、呼ばれたときに引く）
  const laborCalendar = new LaborCalendar({
    hrStore: hrService.deps.store, payrollStore, attendance, repo, law: lawLive.book, laborStore, filings: (tenantId, today) => companyRules.filings(tenantId, today),
  });
  // Web のコラム（内蔵の拡張。仕様書 第32章）。コラムは会社で共有する
  // Webの分析への参照（コラムの作成が書き方の傾向を読む。Webの分析はこの後で作る）
  const webReviewRef: { service?: WebReviewService } = {};
  // 会社の見た目（仕様書 第46章）。管理者ページの会社情報と、画面から作るカバー・販促物が使う
  const companyDesign = new CompanyDesignService({
    store: new PostgresCompanyDesignStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, outside: (tenantId) => !noOutside(tenantId),
  });
  const designFor = (tenantId: string) => companyDesign.ensure(tenantId);
  /** ログインの無い人が開くページ（Web のフォーム・満足度の答え）の色と字体。 */
  const formLookOf = async (tenantId: string) => {
    const t = (await companyDesign.current(tenantId))?.tokens;
    return t ? { primary: t.colors.primary, text: t.colors.text, background: t.colors.background, font: t.typography.bodyJa } : null;
  };
  const columns = {
    service: new ColumnService({
      design: designFor,
      store: new PostgresColumnStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), files,
      repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), researchFor: (tenantId) => ai.researchFor(tenantId), logger: log,
      // MCP でつないだサイトに入れるときは、そのサイトの業務に頼む（仕様書 第47.6節）
      handOffToSite: siteHandOff(repo, async (tenantId) => (await tenantView(tenantId)).agents),
      // 入れるサイトは本人ごと（使えるサイトが 1 つならそれ、2 つ以上なら既定のサイト。仕様書 第47.6節）
      siteOf: (tenantId, userId) => outputSiteOf({ repo, tenantView }, tenantId, userId),
      // 似すぎの確かめで出典のページを読む口（見本の会社では読まない。第32.18.4節）
      pagesFor: (tenantId) => (noOutside(tenantId) ? null : new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 1_000)),
      // 読まれたコラムの書き方の傾向（Webの分析。第32.18.5節）。Webの分析は後で作るので、呼ぶときに引く
      tendencyFor: (tenantId) => webReviewRef.service?.columnTendency(tenantId) ?? Promise.resolve(null),
      // 承認へ進める（付属の業務「コラムを WordPress に入れる」を始める。画面の「承認へ進む」と道具 columns.submit）
      submitter: async (tenantId, userId, input) => {
        const def = (await tenantView(tenantId)).resolve(WEB_COLUMN_PLACE.id, WEB_COLUMN_PLACE.version);
        if (!def) throw new Error('コラムを WordPress に入れる業務が見つかりません');
        return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
      },
    }),
    access: webColumnsAccess(repo),
  } as AppDeps['columns'];
  // 問い合わせの記録（内蔵の拡張。仕様書 第33章）。問い合わせは会社で共有し、名刺管理が使えれば連絡先とつなぐ
  // お知らせの置き場（休業の期間を、問い合わせの記録と定時実行も読む。第35.7節）
  const announcementStore = new PostgresAnnouncementStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  // 知っている相手（第53.5節）。集め直しはワーカーが行う。ここでは秘書が直す・見る・窓口が差出人を引くのに使う
  const counterparts = new CounterpartService({
    store: new PostgresCounterpartStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, sources: {},
  });
  // メールの窓口の入口（第54.5.2節・第54.5.3節）。窓口のアドレスに届いたメールで、拡張機能の業務を始める。社内の人への結果の返しはワーカーが行う
  const mailEntrance = new MailEntrance({
    store: new PostgresMailEntranceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries, checks: scheduleChecks({ repo, hub, connector }),
    openBox: (tenantId, by) => openMailbox({ repo, box, sourceFor: (t) => connector.sourceFor(t), agent: googleAgent.mailbox }, tenantId, by),
    appUrl: async (tenantId) => tenantAppUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''), counterparts, logger: log,
  });
  // Chat の窓口（第54.5.4節）。結びつけたスペースでアプリに言及した頼みを、秘書を通さずに窓口の業務へ渡す
  const chatEntrance = new ChatEntrance({
    store: new PostgresChatEntranceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries, checks: scheduleChecks({ repo, hub, connector }), logger: log,
  });
  const inquiryStore = new PostgresInquiryStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const inquiries = {
    service: new InquiryService({
      store: inquiryStore,
      repo, llmFor: (tenantId) => ai.llmFor(tenantId), contacts: contactBookFrom(contactStore, cardsAccess(repo)), logger: log,
      // 窓口のアカウント（第33.18節）。見本の会社では見本の箱
      mailbox: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox },
      // LINE 公式アカウント（第33.19節）。見本の会社では見本の口
      line: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) },
      // 休業中に届いた問い合わせに「〇日から順にお返事します」の下書きを用意する（第35.7節）
      closureOn: (tenantId, day) => announcementStore.closureOn(tenantId, day),
      // 外部のアプリからの配信の停止の返信と送れなかった知らせは、問い合わせにしない（第13.4.4節）
      skipMail: (tenantId, m, address) => deliveries.mailKind(tenantId, m, address), patrol: googleAgent.patrol,
      // 利用者の受信トレイに届いた問い合わせのメールを、本人が開く（第9.5.1.1.4節 ①）
      inboxMail: connector.mail, entrance: mailEntrance,
      // よくある質問の材料に、サイトのチャットの質問を足す（第51.13.1節。下で作るサイトのチャットを、呼ばれたときに使う）
      chatQuestions: async (tenantId: string, since: string): Promise<string[]> => (await siteChat.questions(tenantId, new Date(since), new Date())).questions.map((q: { question: string }) => q.question),
      // 返事の下書きに、顧客管理の記録を渡す（書く人が見られるお客様だけ。第60.18.5節。下で作る顧客管理を、呼ばれたときに使う）
      customerContext: (who, inquiryId, from): Promise<InquiryCustomerContext | null> => crm.replyContext(who, inquiryId, from),
    }),
    access: inquiriesAccess(repo),
  };
  // サイトのチャット（第51章）。見た目は会社の見た目（第46章）を使う
  // 会社のサイトを読む口（案内の文の下書き。第51.13.1節）。本物の口と robots.txt の覚えはプロセスで 1 つ。見本の会社は外に出ない見本の口
  const siteChat: SiteChatService = new SiteChatService({
    store: new PostgresSiteChatStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, llm: (tenantId) => ai.llmFor(tenantId), design: async (tenantId) => (await companyDesign.current(tenantId))?.tokens ?? null, logger: log,
    // ボタンのアイコンに使う会社のロゴ（PNG・JPEG だけ。画面の左上のロゴと同じもの。第51.8.1節）
    logo: async (tenantId) => {
      const id = (await repo.getTenantSettings(tenantId)).company.logoFileId;
      const meta = id ? await repo.getFile(tenantId, id) : null;
      if (!id || !meta || (meta.kind !== 'png' && meta.kind !== 'jpeg')) return null;
      return { fileId: id, type: meta.kind === 'png' ? 'image/png' : 'image/jpeg', read: async () => (await files.get(tenantId, id)) ?? null };
    },
    // 履歴の会話を問い合わせとして残す（第51.13.1節）。押せる人（問い合わせの記録の利用範囲）は口の側で確かめる
    toInquiry: (tenantId: string, userId: string, chat: SiteChatForInquiry): Promise<{ id: string } | { error: string }> => inquiries.service.recordChat({ tenantId, userId }, chat),
    siteReader: siteChatReaderFrom({
      userAgent: crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), isMock: (tenantId) => connector.sourceFor(tenantId) === 'mock',
    }),
  });
  // 外からの呼び出しの入口（第54.5.6節）。外のシステムの Webhook で、入れた人の権限で拡張機能の業務を始める
  const callEntrance = new CallEntrance({
    store: new PostgresCallEntranceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries, checks: scheduleChecks({ repo, hub, connector }),
    appUrl: async (tenantId) => tenantAppUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''), logger: log,
  });
  // 拡張機能の会社ごとの設定（第54.7.1節）
  const extensionSettings = new ExtensionSettings({ repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries });
  // コミュニティの配布元（第54.7.2節）。目録の場所は配備ごとの設定で、製品の既定値には書かない
  const communityCatalog = new CommunityCatalog({ source: process.env['M2O_COMMUNITY_CATALOG'] });
  // Web のフォームの入口（第54.5.5節）。公開のページで受けたものを、宣言で残すと決めたものは問い合わせの記録に残し、入れた人の権限で業務を始める
  const formEntrance = new FormEntrance({
    store: new PostgresFormEntranceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries, checks: scheduleChecks({ repo, hub, connector }),
    appUrl: async (tenantId) => tenantAppUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''),
    // 問い合わせの記録を切った会社では残さない（業務には渡す）
    inquiries: {
      intakeFromApp: async (tenantId, actor, owner, input) => {
        if (!(await repo.getTenantSettings(tenantId)).inquiries.enabled) throw new Error('問い合わせの記録を切っています');
        return inquiries.service.intakeFromApp(tenantId, actor, owner, input);
      },
    },
    counterparts,
    look: formLookOf,
    logger: log,
  });
  // 競合の分析（内蔵の拡張。仕様書 第36章）。地図は会社の Gemini の鍵で Places API を呼ぶ。見本の会社では見本の地図とサイト
  const competitors = {
    service: new CompetitorService({
      store: new PostgresCompetitorStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
      repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), placesKeyFor: async (tenantId) => (await ai.geminiFor(tenantId)).apiKey,
      sourceFor: (tenantId) => (noOutside(tenantId) ? 'mock' : 'google'), externalAllowed: async (tenantId) => !isLocalPolicy(await ai.policyFor(tenantId)),
      userAgent: crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), logger: log,
      // 問い合わせの「どこで知ったか」（競合の名前が出た件数だけをレポートに添える。第36.20節）
      inquirySources: async (tenantId, since) => ((await repo.getTenantSettings(tenantId)).inquiries.enabled
        ? (await inquiries.service.store.list(tenantId, { status: 'all', since, limit: 500 })).map((i) => i.source) : []),
      // 商談に出てきた競合と、ぶつかっている商談（第60.18.9節）。顧客管理は後で作るので、呼ばれたときに引く
      deals: { rivals: (t) => crm.rivalNames(t), link: (t, name, id) => crm.linkRival(t, name, id), with: (t, ids) => crm.competitorDeals(t, ids) },
    }),
    access: competitorsAccess(repo),
  };  competitorFactsOf = competitorPriceFacts(competitors.service.store, repo);

  // お知らせの作成（内蔵の拡張。仕様書 第35章）。Web はコラムの作成の WordPress、LINE は問い合わせの記録の接続、サイネージの画面はサイネージを使う
  const announcements = {
    service: new AnnouncementService({
      design: designFor,
      store: announcementStore,
      repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
      // MCP でつないだサイトに入れるときは、そのサイトの業務に頼む（仕様書 第47.6節）
      handOffToSite: siteHandOff(repo, async (tenantId) => (await tenantView(tenantId)).agents),
      // 入れるサイトは本人ごと（使えるサイトが 1 つならそれ、2 つ以上なら既定のサイト。仕様書 第47.6節）
      siteOf: (tenantId, userId) => outputSiteOf({ repo, tenantView }, tenantId, userId),
      // メール（名刺管理のまとめてのメール。段 2。第35.18節）
      mail: announcementMailFrom({
        bulk: cards.bulk, contacts: contactStore, cardsAccess: cardsAccess(repo), mailbox: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox },
        inquiries: async (tenantId) => ((await repo.getTenantSettings(tenantId)).inquiries.enabled ? inquiries.service.store : null),
      }),
      line: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) },
      signage: signageForAnnouncements(signageService),
      // 承認へ進める（付属の業務「お知らせを出す」を始める）
      submitter: async (tenantId, userId, announcementId) => {
        const def = (await tenantView(tenantId)).resolve(ANNOUNCEMENT_PUBLISH.id, ANNOUNCEMENT_PUBLISH.version);
        if (!def) throw new Error('お知らせを出す業務が見つかりません');
        return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input: { announcementId }, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
      },
      runStatus: async (tenantId, runId) => (await repo.getRun(tenantId, runId))?.status ?? null,
    }),
    access: announcementsAccess(repo),
  };
  // サイトの更新（内蔵の拡張。仕様書 第45章）。WordPress は「接続 › 更新サイト」のもの（コラムの作成・お知らせの作成と同じ）
  const siteEditStore = new PostgresSiteEditStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const siteUpdates = {
    service: new SiteUpdateService({
      design: designFor,
      store: siteEditStore,
      users: new PostgresWordPressUserStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
      repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
      // 画面の小さな見本を出すため（画像を用意して入れるのはワーカー。第45.18.2節）
      files,
      // 承認へ進める（付属の業務「サイトに入れる」を始める）
      submitter: async (tenantId, userId, editId) => {
        const def = (await tenantView(tenantId)).resolve(SITE_UPDATE_APPLY.id, SITE_UPDATE_APPLY.version);
        if (!def) throw new Error('サイトに入れる業務が見つかりません');
        return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input: { editId }, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
      },
      runStatus: async (tenantId, runId) => (await repo.getRun(tenantId, runId))?.status ?? null,
    }),
    access: siteUpdatesAccess(repo),
  };
  // 契約の管理（内蔵の拡張。仕様書 第38章）。契約書は置き場をつないだ管理者の Google ドライブ（drive.file）に置く
  const contracts = {
    service: new ContractService({
      store: new PostgresContractStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
      repo, files, drive: connector.drive, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
      ocrFor: async (tenantId) => {
        const llm = await ai.llmFor(tenantId).catch(() => null);
        return llm?.readImage ? async (r) => (await llm.readImage!(r)).text : undefined;
      },
      // 契約書チェックの実行の契約書（依頼した本人の実行だけ。第38.5節 ①）
      reviewFile: async (tenantId, userId, runId) => {
        const run = await repo.getRun(tenantId, runId);
        const job = run ? await repo.getJob(tenantId, run.jobId) : null;
        if (!job || job.requestedBy !== userId || job.agentId !== CONTRACT_REVIEW_AGENT_ID) return null;
        const def = (await tenantView(tenantId)).resolve(job.agentId, job.agentVersion);
        const key = def ? fileInputKey(def) : null;
        const v = key ? job.input[key] : null;
        return typeof v === 'string' && v ? v : null;
      },
      // 契約書チェックの答えの文。読んだ側を見分け、依頼者や第三者の契約書を台帳に入れない（第28.16.4節）
      reviewAnswer: async (tenantId, runId) => answerOfSteps(await repo.listRunSteps(tenantId, runId)) || null,
      latestReview: async (tenantId, userId) => {
        const rows = await repo.listRunsWithJobs(tenantId, { limit: 50, requestedBy: userId });
        return rows.find((r) => r.job.agentId === CONTRACT_REVIEW_AGENT_ID && r.run.status === 'completed')?.run.id ?? null;
      },
      // 更新の前に契約書チェックで見直す（第38.18節）。本人が使える契約書チェックだけを起こす
      reviewStarter: async (tenantId, userId, fileId) => {
        const def = (await agentsFor(tenantId, userId)).find((a) => a.id === CONTRACT_REVIEW_AGENT_ID);
        const key = def ? fileInputKey(def) : null;
        if (!def || !key) return null;
        return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input: { [key]: fileId }, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
      },
    }),
    access: contractsAccess(repo),
  };
  // 販売の書類と受注（内蔵の拡張。仕様書 第42章）。金額は決まった計算。発行は本人の判断（画面の「発行」か、業務の承認の後）
  const salesDocs = {
    service: new SalesDocService({
      store: new PostgresSalesDocStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
      repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, taxTable: () => taxSide.taxRates(),
      // 受注の引き当てと納品書の出庫（第42.13.4節）
      inventory: salesInventoryFrom(inventoryService, inventoryAccess(repo)),
      ocrFor: async (tenantId) => {
        const llm = await ai.llmFor(tenantId).catch(() => null);
        return llm?.readImage ? async (r) => (await llm.readImage!(r)).text : undefined;
      },
    }),
    access: salesDocsAccess(repo),
  };
  // 会議室・社用車・備品の予約（内蔵の拡張。仕様書 第37章）。予定は予約した人のカレンダーにいまの権限で入れる
  const reservationStore = new PostgresReservationStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const reservations = {
    service: new ReservationService({
      store: reservationStore,
      repo, calendar: connector.calendar, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
    }),
    access: reservationsAccess(repo),
  };
  // AI の受付（内蔵の拡張。仕様書 第56章）。QR の印と受付の番号は暗号にして持つ（第56.6節）
  const receptionStore = new PostgresReceptionStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const reception = new ReceptionService({
    store: receptionStore,
    repo, box, calendar: connector.calendar, cardOf: receptionCardOf(contactStore, cardsAccess(repo)),
    placesOf: receptionPlacesOf(repo, reservationStore),
    originOf: async (tenantId) => tenantAppUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''), logger: log,
  });
  // 経費の精算（内蔵の拡張。仕様書 第57章）。人事の台帳からは名前と結び付けだけを引く（第57.10節）。見本の会社では Web の調べものを使わない
  const expenses = new ExpenseService({
    store: new PostgresExpenseStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    // 紙の原本を捨てられるスキャナ保存はクラウド版だけ（第57.9.1節、Q-536）
    scanAvailable: deploymentFromEnv(process.env) === 'cloud',
    isBusinessDay: businessDayChecker({ repo, closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day) }),
    taxTable: () => taxSide.taxRates(),
    repo, files, people: expensePeopleFrom(hrService.deps.store, repo), payroll: expensePayrollFrom(payrollStore, repo), llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
    researchFor: async (tenantId) => (noOutside(tenantId) ? null : ai.researchFor(tenantId)),
  });
  // 会計（内蔵の拡張。仕様書 第58章）。請求書・経費・給与の記録は、読むだけで書き換えない
  const nationalTaxPages = new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 1_000);
  const accountingBooks = new PostgresAccountingStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const accounting = new AccountingService({
    store: accountingBooks,
    repo, files, expenses: expenses.deps.store, payroll: payrollStore, employees: hrService.deps.store, sales: salesDocs.service.deps.store,
    llmFor: (tenantId) => ai.llmFor(tenantId), taxTable: () => taxSide.taxRates(), lawBook: lawLive.book, stockValue: stockValueFrom(inventoryStore, repo), logger: log,
    // 明細のカナの名前から相手を見つけるための、お客様の読み（第58.31.9節）。顧客管理を使っている会社だけ
    customers: async (tenantId) => ((await repo.getTenantSettings(tenantId)).crm.enabled ? (await crmStore.allAccounts(tenantId)).map(({ name, kana }) => ({ name, kana })) : []),
    // 税の質問の根拠（第58.22.4節）。国税庁のページだけを読む。見本の会社では外に読みに行かない
    taxPagesFor: (tenantId) => (noOutside(tenantId) ? null : nationalTaxPages),
  });
  // 制度の変更の知らせ（仕様書 第59.12.7節）。届けるのはワーカーで、ここは秘書が詳しく答えるために使う。読むのは、知らせに付いた公式のページだけ
  const lawPage = officialPageReader(new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 1_000));
  const lawBulletins = new LawBulletinService({
    repo, store: new PostgresLawNoticeStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), posts: () => taxSide.lawBulletins(), selfMade: deploymentFromEnv(process.env) === 'onsite',
  // まだ対応していない制度の変更（第59.7.1節）。使う機能の画面に出す
    gaps: new LawGaps({ rows: () => taxSide.lawGaps(), book: lawLive.book, taxRates: () => taxSide.taxRates(), cloud: deploymentFromEnv(process.env) === 'cloud', logger: log }),
    facts: lawFactsFrom({ repo, inventory: inventoryStore, hr: hrService.deps.store, payroll: payrollStore }), logger: log,
    page: (tenantId) => (noOutside(tenantId) ? null : lawPage),
  });
  // お客様との関係（内蔵の拡張。仕様書 第60章）。名刺・販売の書類・問い合わせ・契約・来訪は読むだけで書き換えない
  const crm: CrmService = new CrmService({
    closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day),
    competitors: (tenantId) => competitors.service.names(tenantId),
    store: crmStore,
    pagesFor: (tenantId) => (noOutside(tenantId) ? null : new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 1_000)),
    // 本人の求めで名刺と問い合わせを読み、削除する口（第60.18.10節）
    // ほかの CRM からの取り込みと書き出し（第60.19.2節・第60.19.3節）。取り込みの中身はワーカーが読む
    files, contacts: crmContactsPortFrom({ repo, contacts: contactStore, bulkMail: bulkMailStore, inquiries: inquiries.service.store }),
    // 満足度の調べ（第60.19.5節）。答えを受けるのと、承認の後に送るのはこちら。週に 1 回選ぶのと、一言を読むのはワーカー
    survey: {
      store: new PostgresCrmSurveyStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), box, mail: connector.mail,
      mailbox: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox },
      appUrl: async (tenantId) => tenantAppUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''), look: formLookOf,
    },
    people: crmPersonPortFrom({ contacts: contactStore, cards: cards.service, inquiries: inquiries.service.store, salesDocs: salesDocs.service.deps.store, repo }),
    repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, mail: mailStore, calendar: connector.calendar, patrol: googleAgent.patrol,
    sources: crmSourcesFrom({
      contacts: contactStore, salesDocs: salesDocs.service.deps.store, inquiries: inquiries.service.store, contracts: contracts.service.deps.store,
      reception: receptionStore, knowledge: repo, optedOut: (tenantId, emails) => bulkMailStore.optedOut(tenantId, emails),
    }),
  });
  // プロジェクト管理（内蔵の拡張。仕様書 第62章）
  const projects: ProjectService = new ProjectService({
    store: new PostgresProjectStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
    // メンバーの予定の埋まり具合と本人のカレンダー（第62.18.5節・第62.18.6節）、受注からの計画（第62.18.8節）、意思決定支援への相談（第62.18.9節）
    calendar: connector.calendar,
    sourceOf: projectSourceOf({ crm, sales: salesDocs }),
    // 意思決定支援は後で作るので、呼ばれたときに引く
    decisions: {
      start: (who, topic) => projectDecisionsFrom(decisions.service, decisions.access).start(who, topic),
      outcome: (who, id) => projectDecisionsFrom(decisions.service, decisions.access).outcome(who, id),
    },
    // 協力者（第62.19節）。人事の台帳（名前とメールアドレスと退職日だけ）と会社の名刺に結び、秘書の頼みで問い合わせの業務を始める（送るのは承認の後）
    staff: projectStaffFrom(hrService.deps.store, repo),
    cards: projectCardsFrom(contactStore, cardsAccess(repo)),
    partnerAsker: async (tenantId, contactId, input) => {
      const def = (await tenantView(tenantId)).resolve(PROJECTS_PARTNER_ASK.id, PROJECTS_PARTNER_ASK.version);
      if (!def) throw new Error('協力者に問い合わせる業務が見つかりません');
      return (await enqueueJob(repo, { tenantId, requestedBy: contactId, def, input, origin: 'menu', actor: { type: 'user', id: contactId } })).runId;
    },
  });
  // 会社の決まりづくり（仕様書 第63章）。人数は人事の台帳から数だけを読み、アカウントの無い人へのメールは承認の後に送る業務を始める
  const companyRules = new CompanyRuleService({
    store: new PostgresCompanyRuleStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
    people: (tenantId) => projectStaffFrom(hrService.deps.store, repo).list(tenantId),
    expensesOn: async (tenantId) => (await repo.getTenantSettings(tenantId)).expenses.enabled,
    hr: ruleHrFactsFrom(hrService.deps.store, repo), hrDiffs: ruleHrDiffsFrom(repo), overtimeUntil: overtimeUntilFrom(attendance.deps.store),
    terms: ruleTermsFrom(hrService.deps.store, repo), expenseDrifts: ruleExpenseDriftsFrom(expenses.deps.store, repo), extensionRules: extensionRulesFrom(hub),
    // 決めた決まりと、人事・給与の設定の食い違いを裏で探す（第11.11.2節・第30.8.2節）。就業規則は、答えから作った案をそのまま使う（第63.18.9節）
    onDecided: (tenantId, itemId, version, text, raw) => {
      if (raw) {
        void (async () => {
          if ((await repo.getTenantSettings(tenantId)).hr.enabled && (await hrService.ruleDiffs(tenantId, raw)).length) await repo.setRuleHrCheck(tenantId, itemId, version, { raw });
        })().catch(() => undefined);
        return;
      }
      void hrService.checkRule(tenantId, text, (raw) => repo.setRuleHrCheck(tenantId, itemId, version, { raw })).catch(() => undefined);
    },
    mailer: async (tenantId, userId, input) => {
      const def = (await tenantView(tenantId)).resolve(COMPANY_RULES_MAIL.id, COMPANY_RULES_MAIL.version);
      if (!def) throw new Error('会社の決まりをメールで知らせる業務が見つかりません');
      return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
    },
  });
  const receptionDevices = new ReceptionDevices({
    store: new PostgresDeviceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, reception,
  });
  // 受付係の一声に使うその時の様子（第56.28節）。天気は気象庁の公開の予報（見本の会社では外に読みに行かない）
  const jma = new JmaWeather();
  const receptionMomentOf = async (tenantId: string) => {
    const company = (await repo.getTenantSettings(tenantId)).company;
    const weather = noOutside(tenantId) ? null : await jma.today(company.address ?? '');
    return receptionMoment(new Date(), weather, company);
  };
  const receptionKiosk = {
    devices: receptionDevices,
    kiosk: new ReceptionKiosk({
      reception, devices: receptionDevices, store: receptionStore, repo, momentOf: receptionMomentOf,
      // 受付係が持つ会社の情報（第56.29節）。社外向けに承認した案内だけで、社内の知識は渡さない
      addressOf: receptionAddressOf(contactStore, cardsAccess(repo)), approvedOf: (tenantId) => siteChat.approvedForReception(tenantId),
    }),
  };
  // 補助金・助成金の案内（内蔵の拡張。仕様書 第39章）。国は jGrants の公開の API、自治体と助成金は Web の調べもの。見本の会社では外に読みに行かない
  const jgrants = new JGrantsApi();
  const mockJGrants = new MockJGrants();
  const subsidies = {
    service: new SubsidyService({
      store: new PostgresSubsidyStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
      repo, logger: log, llmFor: (tenantId) => ai.llmFor(tenantId), 
      // 見本の会社では Web の調べものも使わない（外に読みに行かない）
      researchFor: async (tenantId) => (noOutside(tenantId) ? new MockResearchProvider() : ai.researchFor(tenantId)),
      sourceFor: (tenantId) => (noOutside(tenantId) ? mockJGrants : jgrants),
      // 人事・給与を使っていれば、在籍している従業員の数（幅にして使う。名前などは渡さない）
      employeesOf: async (tenantId) => {
        if (!(await repo.getTenantSettings(tenantId)).hr.enabled) return null;
        const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
        return (await hrService.deps.store.listEmployees(tenantId)).filter((e) => e.category !== 'owner' && (!e.leftOn || e.leftOn >= today)).length;
      },
    }),
    access: subsidiesAccess(repo),
  };
  // 意思決定支援（内蔵の拡張。仕様書 第43章）。推論は会社の AI の方針に従う（ローカルの方針ならローカル AI）
  const memberStore = new PostgresMemberStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const decisions: { service: DecisionService; access: ReturnType<typeof decisionsAccess> } = {
    service: new DecisionService({
      store: new PostgresDecisionStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
      repo, files, logger: log, llmFor: (tenantId) => ai.llmFor(tenantId), books: accounting.decisionBooks, sales: decisionSales(crm, repo),
      // 決めたことの振り返りで読む数字と、「プロジェクトにする」（第43.20節）
      numbers: decisionNumbersFrom(repo, () => ({ accounting, orders: salesDocs.service.deps.store, crm, inquiries: inquiryStore, inventory: inventoryStore, members: memberStore, web: webReviewStore, projects })),
      projects: decisionProjectsFrom(() => projects, (tenantId, userId) => projects.access(tenantId, userId)),
      publicData: decisionPublicDataFrom({ appId: process.env['ESTAT_APP_ID'], userAgent: crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), isMock: noOutside }),
    }),
    access: decisionsAccess(repo),
  };
  // 会員とポイント（内蔵の拡張。仕様書 第40章）。LINE の会員証は LIFF の ID トークンを LINE で確かめる（見本の会社では見本）
  const lineVerifier = new LineApiVerifier();
  const mockLineVerifier = new MockLineVerifier();
  const members = {
    service: new MemberService({
      store: memberStore,
      repo, logger: log, lineFor: (tenantId) => (connector.sourceFor(tenantId) === 'mock' ? mockLineVerifier : lineVerifier),
      // 会員への LINE の知らせ（第40.18節）。会社の LINE 公式アカウントで、承認の後に送る
      line: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) },
      submitter: async (tenantId, userId, messageId) => {
        const def = (await tenantView(tenantId)).resolve(MEMBER_LINE_SEND.id, MEMBER_LINE_SEND.version);
        if (!def) throw new Error('会員に LINE で知らせる業務が見つかりません');
        return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input: { messageId }, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
      },
      runStatus: async (tenantId, runId) => (await repo.getRun(tenantId, runId))?.status ?? null,
      // サイネージに特典を流す（第40.19節）
      signage: signageService,
    }),
    access: membersAccess(repo),
  };
  // 販促物の作成（内蔵の拡張。仕様書 第41章）。画像はファイルの置き場（print-<版>-…）に置く。
  // サイネージに流す・お知らせの下書きにする・在庫の品目から値札（第41.18節）
  // Canva（第41.19.3節）。運営が公開のつなぎを登録して入れた鍵か、開発の見本（CANVA_MOCK=true）のときだけ
  const canvaRedirect = process.env['CANVA_OAUTH_REDIRECT_URI']
    ?? new URL('/v1/oauth/canva/callback', process.env['GOOGLE_OAUTH_REDIRECT_URI'] ?? 'http://localhost:3100/v1/oauth/google/callback').toString();
  const canvaApi = process.env['CANVA_MOCK'] === 'true' ? new MockCanvaApi()
    : process.env['CANVA_CLIENT_ID'] && process.env['CANVA_CLIENT_SECRET']
      ? new HttpCanvaApi({ clientId: process.env['CANVA_CLIENT_ID'], clientSecret: process.env['CANVA_CLIENT_SECRET'] }) : null;
  const canva = canvaApi ? new CanvaService({
    api: canvaApi, box, redirectUri: canvaRedirect,
    store: new PostgresCanvaConnectionStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  }) : null;
  const printAnnouncementsAccess = announcementsAccess(repo);
  const printInventoryAccess = inventoryAccess(repo);
  const printDesigns = {
    service: new PrintDesignService({
      design: designFor,
      store: new PostgresPrintDesignStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
      repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
      signage: signageForAnnouncements(signageService),
      announcements: {
        access: async (tenantId, userId) => !!(await printAnnouncementsAccess(tenantId, userId)),
        draft: async (who, request) => {
          const r = await announcements.service.draft(who, request);
          return 'error' in r ? r : { id: r.announcement.id };
        },
      },
      inventory: {
        access: async (tenantId, userId) => !!(await printInventoryAccess(tenantId, userId)),
        items: (tenantId) => inventoryService.store.listItems(tenantId),
      },
      // ドライブの写真（第41.19.2節）
      drive: printDriveFor({ repo, box, connector }),
      ...(canva ? { canva } : {}),
      // 会員の特典のポップ（第41.19.1節）
      members: {
        access: async (tenantId, userId) => !!(await members.access(tenantId, userId)),
        rewards: (tenantId) => members.service.rewards({ tenantId, userId: 'system' }),
      },
    }),
    access: printDesignsAccess(repo),
  };
  // コラムのサイネージの置き場。会社の曲は、画像と動画の作成の動画でも使う
  const columnSignageStore = new PostgresColumnSignageStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  // 画像と動画の作成（内蔵の拡張。仕様書 第64章）。AI の絵は、会社の外部の AI の方針に従う
  const mediaStudioStore = new PostgresMediaStudioStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const mediaStudio = {
    service: new MediaStudioService({
      design: designFor, store: mediaStudioStore,
      repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, signage: signageForMedia(signageService, signageAccess(repo)),
      video: { tracks: columnSignageStore, otherVideos: columnSignageStore, ...(process.env['MODEL_TTS']?.trim() ? { ttsModel: process.env['MODEL_TTS'].trim() } : {}) },
    }),
    access: mediaStudioAccess(repo),
  };
  // 資料（内蔵の拡張。仕様書 第44章）。本体は本人の Google ドライブ（drive.file）。読むのはワーカー。会社の鍵の AI だけで読む（第44.11節）
  const libraryStore = new PostgresLibraryStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const libraryService = new LibraryService({
      store: libraryStore,
      repo, files, drive: connector.drive, logger: log,
      ...libraryReaderFor(ai),
      contactOf: libraryContactOf(contactStore, cardsAccess(repo)),
      deckFile: async (tenantId, deckId) => (await slideDecks.store.get(tenantId, deckId))?.presentationId ?? null,
      compartmentOf: async (tenantId, agentId, version) => (await tenantView(tenantId)).resolve(agentId, version)?.compartment ?? null,
      // メールのやり取りの資料の中身を、聞かれたときに Gmail から読む（第44.18.2節）
      mail: connector.mail,
    });
  const library = {
    service: libraryService,
    // メールの添付の取り込み（段 2。第44.4節）。本物の会社はワーカーが見回り、ここでは入り切りと様子だけを扱う
    mail: new LibraryMailWatch({ service: libraryService, store: libraryStore, mail: connector.mail, repo, access: libraryAccess(repo), logger: log, patrol: googleAgent.patrol }),
    keeper: new LibraryKeeper({ service: libraryService, store: libraryStore, drive: connector.drive, repo, access: libraryAccess(repo), logger: log, patrol: googleAgent.patrol }),
    access: libraryAccess(repo),
  };
  // 見本の接続口はプロセスごとのメモリーにあるので、見本の会社の資料はこのプロセスで置いて読む（本物の会社はワーカーが読む。第44.11節）
  let libraryMockBusy = false;
  setInterval(() => {
    if (libraryMockBusy) return;
    libraryMockBusy = true;
    void withAiUsage({ purpose: 'worker:library' }, async () => {
      const tenants: string[] = [];
      for (const id of await repo.listTenantIds()) {
        if (connector.sourceFor(id) === 'mock' && (await repo.getTenantSettings(id)).library.enabled) tenants.push(id);
      }
      await library.mail.tick(tenants);
      await library.keeper.tick(tenants);
      return library.service.tick(tenants);
    }).catch((err: unknown) => log.warn('見本の会社の資料の整理に失敗しました', { err })).finally(() => { libraryMockBusy = false; });
  }, Number(process.env['LIBRARY_POLL_MS'] ?? 5_000)).unref();
  // メールの画面（第9.5.1.1節）。見本の会社の受信箱はこのプロセスのメモリーにあるので、見本の会社はここで見回る
  const mailWatch = new MailWatch({
    patrol: googleAgent.patrol,
    // 本人が頼んだ宛先に届いたものを、会社の問い合わせに残す（第9.5.1.1.4節 ①）
    filing: new MailFiling({ repo, store: mailStore, mail: connector.mail, inquiries: inquiries.service }),
    store: mailStore, repo, mail: connector.mail, llmFor: (tenantId) => ai.llmFor(tenantId), isMock: (tenantId) => connector.sourceFor(tenantId) === 'mock', logger: log,
  });
  const mail = { watch: mailWatch, service: new MailService({ store: mailStore, repo, mail: connector.mail, watch: mailWatch, llmFor: (tenantId) => ai.llmFor(tenantId) }) };
  let mailMockBusy = false;
  setInterval(() => {
    if (mailMockBusy) return;
    mailMockBusy = true;
    void withAiUsage({ purpose: 'worker:mail' }, async () => {
      const tenants = (await repo.listTenantIds()).filter((id) => connector.sourceFor(id) === 'mock');
      return mail.watch.tick(tenants);
    }).catch((err: unknown) => log.warn('見本の会社のメールの見回りに失敗しました', { err })).finally(() => { mailMockBusy = false; });
  }, Number(process.env['MAIL_POLL_MS'] ?? 60_000)).unref();
  // Webの分析（内蔵の拡張。仕様書 第34章）。担当の許可（アナリティクスと Search Console の読み取りだけ）で読む
  const webReviewStore = new PostgresWebReviewStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const webReview = {
    service: new WebReviewService({
      store: webReviewStore,
      repo, data: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox }, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
      // 公開されたコラムの数字を読む（段 2。第34.19節）
      columns: webReviewColumnsFrom({ store: columns.service.store, repo, box }),
      // 問い合わせの件数と競合の動きの数（段 3・第36.21節。件数と数だけ）
      inquiries: inquiryCountsFrom({ store: inquiries.service.store, repo }),
      competitors: competitorLinksFrom({ store: competitors.service.store, repo }),
      closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day),
      // 移り変わりの図に付ける、サイトにしたことの印（第34.22節）
      events: webReviewEventsFrom({ columns: columns.service.store, announcements: announcementStore, siteEdits: siteEditStore }),
      // 依頼文を送る業務を始める（承認の後に送る。第34.21節）
      submitter: async (tenantId, userId, input) => {
        const def = (await tenantView(tenantId)).resolve(WEB_REVIEW_REQUEST.id, WEB_REVIEW_REQUEST.version);
        if (!def) throw new Error('Web の依頼文を送る業務が見つかりません');
        return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
      },
    }),
    access: webReviewAccess(repo),
  };
  webReviewRef.service = webReview.service;
  // 効果の欄と効果のレポート（第6.7.13節）。数字はプログラムが計算し、AI は文だけを書く
  const effect = new EffectService({
    store: new PostgresEffectStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
    agentsFor: async (tenantId) => { const v = await tenantView(tenantId); return { usable: v.agents, all: v.allAgents }; },
  });
  // コラムのテーマ案・予定表・予約・貼るだけのページ（第32.18.4節）。材料はほかの拡張から（使っていなければ空）
  // サイネージ用の画像・動画（第32.18.6節）。作るのはワーカー。画面からは作り始めと、素材への登録を行う（承認は挟まない）
  columns.signage = new ColumnSignageService({
    store: columnSignageStore, otherVideos: mediaStudioStore,
    columns: columns.service.store, repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
    signage: signageForColumns(signageService),
    ...(process.env['MODEL_TTS']?.trim() ? { ttsModel: process.env['MODEL_TTS'].trim() } : {}),
  });
  columns.planner = new ColumnPlanner({
    service: columns.service, store: columns.service.store, repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
    researchFor: (tenantId) => ai.researchFor(tenantId),
    materials: columnMaterialsFrom({ repo, webReview: webReview.service, competitorStore: competitors.service.store, inquiries: inquiries.service }),
  });
  // 画面の報告の書き出し（第52章）。秘書の答えは秘書を作ってから引く。稼働の報告は運営の知らせから計算する
  const opsSide = new OpsAppSide(createPool(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { max: 1, name: 'ops' }));
  let answerOf: NonNullable<ExportSourceDeps['secretaryAnswer']> = async () => null;
  const exportSourceDeps: ExportSourceDeps = {
    repo, effect, competitors, subsidies, decisions, webReview, contracts, inquiries, reservations, crm,
    projects: { service: projects, access: (tenantId, userId) => projects.access(tenantId, userId) },
    secretaryAnswer: (tenantId, userId, id) => answerOf(tenantId, userId, id),
    serviceReport: async (tenantId, month) => {
      const { from, to } = monthRange(month);
      return serviceReport(month, await opsSide.serviceIncidents(tenantId, from, to), new Date());
    },
    serviceReports: (tenantId) => opsSide.serviceReports(tenantId),
    extensionTable: async (who, id) => {
      // ID は「拡張機能の ID/表の鍵」。画面の表の書き出しと同じく、利用範囲の中の人だけ（第50章）
      const [extId = '', tableKey = ''] = id.split('/');
      const [view, settings, groups] = await Promise.all([tenantView(who.tenantId), repo.getTenantSettings(who.tenantId), repo.listUserGroupIds(who.tenantId, who.userId)]);
      const entry = view.entries.find((e) => e.active && e.pkg.manifest.id === extId && canUseAgent(settings.access, `${extId}:tables`, who.userId, groups));
      const tables = entry?.pkg.tables ?? [];
      const table = tables.find((t) => t.key === tableKey);
      if (!entry || !table) return null;
      const ref = {
        extensionId: entry.pkg.manifest.id, extensionName: entry.pkg.manifest.name, table, tables,
        ...(entry.pkg.rules?.length ? { rules: entry.pkg.rules } : {}), ...(entry.pkg.data?.length ? { data: entry.pkg.data } : {}),
      };
      const [header = [], ...rows] = await exportRows(extensionTables, who.tenantId, { userId: who.userId, admin: who.roles.includes('admin') }, ref);
      return plainTableContent(`${entry.pkg.manifest.name}「${table.name}」`, entry.pkg.manifest.name, `/x/${encodeURIComponent(extId)}`, header.map(String), rows);
    },
    cards: async (who) => {
      const { columns, rows } = await cards.service.exportTable({ tenantId: who.tenantId, userId: who.userId }, 'xlsx');
      return plainTableContent('名刺', '名刺の管理', '/cards', columns, rows as (string | number | boolean | null)[][]);
    },
  };
  const reportExports = {
    service: new ReportExportService({
      repo, connector, resolve: exportSources(exportSourceDeps),
      store: new PostgresReportExportStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
      appOrigin: async (tenantId: string) => tenantAppUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''),
      canPickFolder: async (who: ExportViewer) => {
        if (connector.sourceFor(who.tenantId) === 'mock') return false;
        const cred = await repo.getTenantCredential(who.tenantId, 'google_oauth');
        return typeof cred?.meta['pickerApiKey'] === 'string' && !!cred.meta['pickerApiKey'];
      },
      // 会社の見た目の主の色で、書き出す報告に色を付ける（第52.3.1節）
      design: async (tenantId: string) => (await companyDesign.current(tenantId))?.tokens.colors ?? null,
    }),
    catalog: exportCatalog(exportSourceDeps),
  };
  const engine = new RunEngine({
    googleQuestions: googleAgent.questions,
    weather: jma, overseasWeather: new OverseasWeather({ version: appVersion(), contactUrl: process.env['CRAWLER_CONTACT_URL'] }),
    reportExport: reportExports,
    repo, llm, registry, connector, files, logger: log, research, cards, notices, memos, extensionTables, extensionBuilder, mailEntrance, chatEntrance, formEntrance, callEntrance, extensionSettings, communityCatalog, counterparts, inventory, columns, inquiries, competitors, announcements, webReview, contracts, salesDocs, subsidies, decisions, members, printDesigns, mediaStudio, library, reservations, siteUpdates, companyDesign, siteChat, reception: { service: reception }, expenses: { service: expenses }, crm: { service: crm }, projects: { service: projects }, companyRules: { service: companyRules }, lawBulletins: { service: lawBulletins },
    mail: { store: mailStore, freshen: (o) => mailWatch.freshen(o) },
    deliveries: { service: deliveries }, slideDecks, slideThemes,
    taxTable: () => taxSide.taxRates(),
    closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day),
    hr: { calendar: laborCalendar, access: hrAccess(repo) },
    llmFor: (tenantId) => ai.llmFor(tenantId), researchFor: (tenantId) => ai.researchFor(tenantId),
    // 業務ごとの AI（ローカル・外部）と、社外の接続に送ってよいか（第16.3.7.1節）
    llmForRun: (tenantId, def, registry, previous) => ai.llmForRun(tenantId, def, registry, previous),
    connectionBlocked: (tenantId, connectionId) => ai.connectionBlocked(tenantId, connectionId),
    resolveDefinition: async (id, version, tenantId) => (await tenantView(tenantId)).resolve(id, version),
    registryFor: async (tenantId) => (await tenantView(tenantId)).registry,
    fillMissingArgs: (tenantId, toolNames) => hub.fillMissingArgs(tenantId, toolNames),
    definitionOrigin: async (tenantId, agentId) => (await tenantView(tenantId)).entryOf(agentId)?.origin ?? null,
    isAvailable,
    // 止めた実行に後から書き込まれた中身も消す（仕様書 第6.5.2.1節）
    onCancelled: async (run) => { await retentionRef.purgeRun(run, 'disconnect', new Date()); },
    // 業務から業務へ頼んだとき（コラム・お知らせ → MCP のサイト）、子の結果を親に返す（仕様書 第48.8節）
    onFinished: (run, outcome, reason) => siteChildFinished(repo, run, outcome, reason, { columns: columns.service, announcements: announcements.service }),
  });
  // デバッグモード（仕様書 第20.4.1節「デバッグモード」）。本番で有効にすると起動を断る
  const debug = debugEnabled() ? new DebugLog() : null;
  // 給与（第30.10節）。秘書が本人の明細に答えるため、秘書より先に作る。照らし合わせ前の表での確定はデバッグモードだけ（ADR-0053）
  // 社会保険（第30.12.1節）。月の給与の点検に随時改定と加入の判定の知らせを足す
  const social = new SocialInsuranceService({
    store: new PostgresSocialStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    payrollStore, hrStore: hrService.deps.store, repo, law: lawLive.book,
  });
  const labor = new LaborInsuranceService({ store: laborStore, payrollStore, hrStore: hrService.deps.store, repo, law: lawLive.book });
  const yea = new YearEndService({
    store: new PostgresYeaStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    payrollStore, hrStore: hrService.deps.store, repo, law: lawLive.book, llm: (tenantId) => ai.llmFor(tenantId), allowUnverified: debug !== null,
  });
  const payroll = new PayrollService({
    store: payrollStore,
    hrStore: hrService.deps.store, attendance, repo, law: lawLive.book, llm: (tenantId) => ai.llmFor(tenantId), allowUnverified: debug !== null,
    socialHints: (tenantId) => social.hints(tenantId),
    expenses: (tenantId) => expenses.duePayroll(tenantId),
  });
  const manuals = loadManuals(manualDir(), log);
  const apiDocs = loadApiDocs(apiDocsDir(), log);
  const help = new HelpCatalog([...loadHelpArticles(helpDir(), log), ...manuals.articles], OFFICIAL_AGENTS, registry);
  const helpFeedback = new HelpFeedback(new PostgresHelpFeedbackStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'));
  const helpNotes = new PostgresHelpNoteStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const knowledgeGaps = new KnowledgeGaps({ store: new PostgresKnowledgeGapStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, logger: log });
  const secretary: Secretary = new Secretary({
    // メールの画面（第9.5.1.1節）。メールの確認と返事待ちは一覧から答え、見回りの頼みを受ける
    mail: mail.service,
    // 不正の兆しの見張り（第16.8.3節）。管理者の「セキュリティの知らせは？」などに答える
    security: { watch: security, repo },
    aiShareChanged: (tenantId) => aiMeter.forget(tenantId),
    // 会社の決まりより後に変わった法律を、答えに添える（第63.19.1節）
    ruleLawNotes: (tenantId, ids) => companyRules.lawNotes(tenantId, ids),
    // 勤怠と有給・本人の給与明細（第30.20節）
    attendance, payroll,
    // 人事の担当者の依頼（第30.20.1節）
    hrStaff: { service: hrService, payroll, calendar: laborCalendar, access: hrAccess(repo) },
    // 会議室・社用車・備品の予約（第37.7節）。本人が話した回にだけ、予約する・空きに答える・変える・取り消す
    reservations: { ...reservations, llmFor: (t: string) => ai.llmFor(t) },
    // サイネージ（第31.11.1節・第31.11.2節）。本人が話した回にだけ、割り込みを出す・消す・流れと時間帯と設定を変える
    signage: {
      ...signage,
      // 秘書に渡された画像（本人のファイルだけ）を、流れに足す素材にする
      file: async (tenantId: string, userId: string, fileId: string) => {
        const f = await repo.getFile(tenantId, fileId);
        if (!f || f.ownerUserId !== userId) return null;
        const bytes = await files.get(tenantId, fileId);
        return bytes ? { name: f.name, bytes } : null;
      },
    },
    // アプリの一覧に入れる公式サイトを、実際に開けるか確かめる（社内のアドレスは開かない。見本の会社では外を読まない。第6.1.1.2節）
    launcherReachable: async (tenantId, url) => {
      if (noOutside(tenantId)) return false;
      const page = await new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 0).get(url, 'html').catch(() => null);
      return !!page && page.status < 400;
    },
    repo, llm, connector, agents: OFFICIAL_AGENTS, help, agentsFor, llmFor: (t) => ai.llmFor(t), notices, memos,
    // ヘルプに見当たらなかった使い方の質問を残す（名前は残さない。第6.10.10節）
    helpMiss: (tenantId, question) => helpFeedback.miss(tenantId, question),
    // 会社の知識に当たる箇所が無く分からないと答えた問い（第11.13.6節）
    knowledgeGap: (tenantId, question, source) => knowledgeGaps.record(tenantId, question, source),
    // 使い方の答えに、会社の補足を添える（第6.10.7節）
    helpNote: async (tenantId, articleId) => (await helpNotes.get(tenantId, articleId))?.text ?? null,
    // 管理者が秘書に頼んで、会社の補足を書く・消す（秘書の側で管理者かを確かめる。第6.10.7節）
    helpNoteSet: async (tenantId, userId, articleId, text) => {
      await helpNotes.set(tenantId, articleId, noteText(text), userId);
      await repo.appendAudit({
        id: crypto.randomUUID(), tenantId, actorType: 'user', actorId: userId, action: text ? 'help.note.set' : 'help.note.remove',
        targetType: 'help', targetId: articleId, detail: { chars: noteText(text).length, via: 'secretary' }, occurredAt: new Date().toISOString(),
      });
    },
    // デバッグモードでは、振り分けの経過を記録に残す（仕様書 第20.4.1節「デバッグモード」）
    ...(debug ? { onTrace: (tenantId: string, userId: string, action: string, target: string, detail?: Record<string, unknown>) => {
      if (!QUIET_TRACES.has(action)) debug.add(tenantId, userId, 'secretary', traceTitle(action, target, detail), { action, target, ...detail });
    } } : {}),
    // 在庫の問いは推論に選ばせず、その場で答える（仕様書 第29.15節）
    inventory,
    // 渡されたファイルの名前だけを引く。中身は読まない（後ろへ回すため。仕様書 第10.11.3節）
    fileName: async (tenantId, userId, fileId) => {
      const f = await repo.getFile(tenantId, fileId);
      // 本人のファイルでなければ、存在も示さない（第9.4.1節）
      return f && f.ownerUserId === userId ? f.name : null;
    },
    // 本人が同じ業務に前に渡したファイル（「前の版と比べて」。仕様書 第28.13節）。本人の実行だけを見る
    previousFile: async (tenantId, userId, agentId) => {
      const rows = await repo.listRunsWithJobs(tenantId, { limit: 50, requestedBy: userId });
      const view = await tenantView(tenantId);
      for (const r of rows) {
        if (r.job.agentId !== agentId || r.job.requestedBy !== userId) continue;
        const def = view.resolve(r.job.agentId, r.job.agentVersion);
        const key = def ? fileInputKey(def) : null;
        const v = key ? r.job.input[key] : null;
        if (typeof v !== 'string' || !v) continue;
        const f = await repo.getFile(tenantId, v);
        if (f && f.ownerUserId === userId) return v;
      }
      return null;
    },
    // 時間のかかる依頼を、読むだけの業務として後ろへ回す（仕様書 第10.11.4節）
    startLookup: async (tenantId, userId, request, fileIds, context) => {
      // いくつものファイルは、1 つ目を書類の欄に、残りを「ほかに渡された書類」に入れる（仕様書 第10.10.7節）
      const files = Array.isArray(fileIds) ? fileIds : fileIds ? [fileIds] : [];
      const [fileId, ...more] = files;
      const view = await tenantView(tenantId);
      const def = view.resolve(LOOKUP_AGENT_ID, 1);
      if (!def || !view.isAvailable(LOOKUP_AGENT_ID)) return null;
      // 同じ依頼が動いている間は、新しく起こさない（第10.11.4節）
      const same = await repo.findActiveJobByInput(tenantId, userId, LOOKUP_AGENT_ID, 'request', request);
      if (same) return { runId: same, already: true };
      const { runId } = await enqueueJob(repo, {
        tenantId, requestedBy: userId, def,
        input: { request, ...(fileId ? { fileId } : {}), ...(more.length ? { moreFileIds: more.join(',') } : {}), ...(context ? { context } : {}) },
        origin: 'secretary', actor: { type: 'user', id: userId },
      });
      return { runId, already: false };
    },
    // 業務に頼んで実行する（仕様書 第10.9.6節、ADR-0033）。本人として起こし、承認ゲートはそのまま効く
    startAgent: async (tenantId, userId, agent, input) => {
      const view = await tenantView(tenantId);
      const def = view.resolve(agent.id, agent.version);
      if (!def || !view.isAvailable(agent.id)) return null;
      const request = typeof input['request'] === 'string' ? input['request'] : null;
      const same = request ? await repo.findActiveJobByInput(tenantId, userId, agent.id, 'request', request) : null;
      if (same) return { runId: same, already: true };
      const { runId } = await enqueueJob(repo, {
        tenantId, requestedBy: userId, def, input, origin: 'secretary', actor: { type: 'user', id: userId },
      });
      return { runId, already: false };
    },
    // 会社がつないでいるサイト（仕様書 第47.6節）。秘書がサイトの更新の対象のサイトを決めるのに使う
    sites: async (tenantId, userId) => userSites({ repo, tenantView }, tenantId, userId),
    // 承認を待っている業務への、言葉での取りやめと直し（仕様書 第47.5節）。本人が判断する承認（approver: requester）だけ
    approvals: {
      pending: async (tenantId, userId) => {
        const mine = (await repo.listPendingApprovals(tenantId)).filter((a) => a.approverUserId === userId)
          .sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, 5);
        const out = [];
        for (const a of mine) {
          const step = await repo.getRunStepById(tenantId, a.runStepId);
          const run = step ? await repo.getRun(tenantId, step.runId) : null;
          const job = run ? await repo.getJob(tenantId, run.jobId) : null;
          if (!run || !job || job.requestedBy !== userId) continue;
          out.push({
            approvalId: a.id, runId: run.id, agentId: job.agentId, agentVersion: job.agentVersion, agentName: job.agentName ?? job.agentId,
            input: job.input, summary: a.present.split('\n').find((l) => l.trim()) ?? '', createdAt: a.createdAt,
            ...((step?.input as { conversation?: boolean } | null)?.conversation ? { conversation: true } : {}),
          });
        }
        return out;
      },
      reject: async (tenantId, userId, approvalId, comment) => {
        const me = await repo.findUserById(tenantId, userId);
        await engine.decideApproval(tenantId, approvalId, 'rejected', { id: userId, roles: me?.roles ?? [] }, comment || null);
      },
    },
  });
  answerOf = (tenantId, userId, id) => secretary.answer(tenantId, userId, id);
  // Google のデータを扱うツールは、内蔵のツールのうち権限（google）を宣言しているもの（第9.4.4節）
  const retention = retentionRef;
  // 許可がなくなったときの後始末（仕様書 第6.5.2.1節）
  const revocation = new GoogleRevocation({
    repo, logger: log,
    usesGoogle: async (tenantId, agentId, version) => {
      const view = await tenantView(tenantId);
      const def = view.resolve(agentId, version);
      return !!def && agentUsesGoogle(def, view.registry);
    },
    purgeUser: (tenantId, userId, now) => retention.purgeUser(tenantId, userId, now),
  });
  onGrantLost = (tenantId, userId, enc) => revocation.lostGrant(tenantId, userId, enc, new Date());
  const googleRedirect = process.env['GOOGLE_OAUTH_REDIRECT_URI'] ?? 'http://localhost:3100/v1/oauth/google/callback';
  // 共有の端末での打刻（第30.6.3節）。QR の署名の鍵は、秘密の値の鍵から目的ごとに分けて作る（開発では固定の鍵）
  const hrTerminals = new TerminalService({
    store: new PostgresTerminalStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo,
    secret: createHash('sha256').update(`hr-terminal-qr|${process.env['M2OFFICE_SECRET_KEY'] ?? 'development-only'}`).digest('hex'),
    alertStaff: (tenantId, title, body) => attendance.alertStaff(tenantId, title, body),
  });
  // 社員証の QR での打刻（第30.6.4節）。受付係の声は、受付で選んだ声で作って持つ（Q-525）。会社の AI で作れなければ声なし
  const hrBadges = new BadgeService({
    store: new PostgresBadgeStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    repo, hrStore: hrService.deps.store, attendance, punches: attendance.deps.store, terminals: hrTerminals, box,
    // 作れるかは会社の AI（鍵と AI の方針）で決まる（llmFor が確かめる）
    voiceOf: async (tenantId) => {
      const r = (await repo.getTenantSettings(tenantId)).reception;
      return VOICE_CHOICES.some((v) => v.name === r.voice) ? r.voice : receptionistOf(r.persona).voice;
    },
    speak: (tenantId, voice, text) => withAiUsage({ userId: null, purpose: 'reception' }, async () => {
      const llm = await ai.llmFor(tenantId);
      if (!llm.generateSpeech) return null;
      const out = await llm.generateSpeech({ model: process.env['MODEL_TTS']?.trim() || COLUMN_NARRATION_TTS_MODEL, text, voice });
      return out && out.durationMs > 0 ? out.wav : null;
    }),
    // その日の一声（第56.28節）。推論に渡すのはその時の様子だけで、名前は渡さない
    momentOf: receptionMomentOf,
    write: (tenantId, system, user, schema) => withAiUsage({ userId: null, purpose: 'reception' }, async () => {
      const llm = await ai.llmFor(tenantId);
      const res = await llm.complete({
        tier: 'fast', responseSchema: { name: 'reception_greetings', schema },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      });
      return res.text;
    }),
    photoOf: (tenantId, employeeId) => hrService.photo(tenantId, employeeId),
  });
  const hrBooksExport = new HrBooksExport({ service: hrService, attendance, payroll, yea, social: social.deps.store, labor, repo });
  // 会社の解約とデータの書き出し（第23.3.3節）。書き出しは長く続くので、接続の置き場を分ける
  const closingPool = createPool(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { max: 3, name: 'closing' });
  const closing = new ClosingService({
    store: new PostgresClosingStore(closingPool), pool: closingPool, repo, files, log: log.child({ component: 'closing' }),
    bookOfficers: (t) => accounting.officers(t), expenseOfficers: (t) => expenses.officers(t),
    sharedTables: async (t) => (await hub.forTenant(t)).entries.flatMap((e) => (e.pkg.tables ?? []).filter((x) => x.scope !== 'mine').map((x) => `${e.pkg.manifest.id}:${x.key}`)),
    readyMade: (tenantId, userId) => [
      { part: 'hr', name: '法定の帳簿.zip', make: async () => { const b = await hrBooksExport.build(tenantId, userId); return b.summary.rows > 0 ? b.bytes : null; } },
      { part: 'books', name: '電子帳簿.zip', make: async () => { const b = await accounting.exportFile({ tenantId, userId }, { format: 'archive' }); return 'bytes' in b ? b.bytes : null; } },
      // 領収書の画像と記録は、1 年ずつに分ける（1 つの ZIP に入る大きさに上限があるため）
      ...Array.from({ length: new Date().getFullYear() - EXPENSES_SINCE + 1 }, (_, i) => EXPENSES_SINCE + i).map((y): ReadyMade => ({
        part: 'expenses', name: `領収書と記録_${y}年.zip`,
        make: async () => {
          const b = await expenses.exportFile({ tenantId, userId }, { format: 'archive', from: `${y}-01-01`, to: `${y}-12-31` });
          if ('bytes' in b) return b.bytes;
          if (/ありません$/.test(b.error)) return null;
          throw new Error(b.error);
        },
      })),
    ],
  });

  return {
    proxy: new ProxyAccessStore(createPool(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { max: 2, name: 'proxy' })),
    opsSide,
    reportExports,
    deliveries,
    slideImages, slideDecks, slideThemes, apiGaps,
    runtime: { store: runtimeStore, startedAt: new Date() },
    workerDown: async () => {
      if (Date.now() - workerCheck.at < 30_000) return workerCheck.down;
      const down = await runtimeStore.read().then((beats) => workerDown(beats)).catch(() => false);
      workerCheck = { at: Date.now(), down };
      return down;
    },
    repo, llm, connector, files, registry, engine, secretary, auth: loadAuthConfig(), log, health, googleUsage, googleAgent, debug, help, helpManuals: manuals.list, apiDocs, apps, appLinks, appKnowledge, security, helpFeedback, knowledgeGaps, systemLogs, helpNotes, retention, revocation,
    hub, tenantView, agentsFor, canUse, isAvailable, box, ai, connections,
    onsiteTenant: ai.deployment() === 'onsite' ? (process.env['M2O_ONSITE_TENANT']?.trim() || null) : null,
    demo: {
      store: demoStore,
      // ローカルの形では体験版を使わない（クラウドの形の入口だけ）
      subdomain: ai.deployment() === 'onsite' ? null : demoSubdomain(process.env),
      challengeSecret: createHash('sha256').update(`demo-challenge|${process.env['M2OFFICE_SECRET_KEY'] ?? 'development-only'}`).digest('hex'),
      seed: (tenantId, userId) => seedDemoCompany({
        settings: (t) => repo.getTenantSettings(t),
        saveSettings: (t: string, section: 'company' | 'onboarding', value: never, by: string) => repo.saveTenantSettings(t, section, value, by),
        // 拡張機能は、管理者がスイッチを入れたとき・導入したときと同じ道で入れる（第23.3.2節）
        enableBuiltin: (t, by, section) => {
          const id = BUILTIN_EXTENSIONS.find((b) => b.section === section)!.pkg.manifest.id;
          return setBuiltinEnabled({ repo, contracts, signage }, t, by, id, section, true);
        },
        officialPackages: () => hub.officialPackages(),
        installOfficial: async (t, by, pkg) => { await installExtensionPackage(repo, t, by, pkg, 'official'); },
        saveRule: async (t, by, r) => {
          const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
          await repo.saveRuleVersion({
            id: `k-${createHash('sha256').update(`${t}:${r.title}`).digest('hex').slice(0, 24)}`, tenantId: t, kind: 'rule', title: r.title, body: r.body,
            source: r.title, compartment: null, updatedAt: new Date().toISOString(), effectiveFrom: today,
          }, by, today);
        },
        // 1 年より前に決めたことにする（「見直すとよいこと」を 1 つ見せるため。第63.19.7節）
        makeCompanyRule: async (t, by, rule) => {
          const at = new Date(Date.now() - rule.daysAgo * 86_400_000);
          const { onDecided: _later, ...ruleDeps } = companyRules.deps;
          const past = new CompanyRuleService({ ...ruleDeps, now: () => at });
          const by1 = { tenantId: t, userId: by };
          const d = await past.start(by1, rule.kind);
          for (const [q, a] of Object.entries(rule.answers)) {
            const r = await past.answer(by1, d.id, q, a);
            if ('error' in r) throw new Error(r.error);
          }
          const r = await past.decide(by1, d.id, new Date(at.getTime() + 9 * 3_600_000).toISOString().slice(0, 10));
          if ('error' in r) throw new Error(r.error);
        },
        importCards: async (t, by, rows) => { await cards.service.importTable({ tenantId: t, userId: by }, rows, 'company'); },
        createItem: async (t, by, i) => {
          const r = await inventoryService.createItem(t, by, {
            name: i.name, sku: i.sku, category: i.category, unit: i.unit, price: i.price, purchasePrice: i.purchasePrice, lowThreshold: i.low,
          }, i.qty);
          if ('error' in r) throw new Error(String(r.error));
        },
        createQuote: async (t, by, q) => {
          const who = { tenantId: t, userId: by };
          const r = await salesDocs.service.createQuote(who, { to: q.to, items: q.items }, null);
          if ('error' in r) throw new Error(r.error);
          if (q.order) {
            const o = await salesDocs.service.orderFromQuote(who, r.doc.id);
            if ('error' in o) throw new Error(String(o.error));
          }
        },
        // 会計は見本の帳簿と一緒に入れる（第58.29節）。日付は体験を始めた日に合わせる
        addBooks: async (t, by) => {
          const s = await repo.getTenantSettings(t);
          const mark = { scene: await demoStore.booksScene(t), date: new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10), by };
          const made = await buildSampleBooks({ scene: mark.scene, today: mark.date, userId: by });
          await accountingBooks.insertSample(t, made.books, { version: made.version, ...mark }, { accounting: s.accounting, fiscalYearStartMonth: s.company.fiscalYearStartMonth });
          await repo.saveTenantSettings(t, 'company', { ...s.company, fiscalYearStartMonth: made.fiscalYearStartMonth }, by);
          await setBuiltinEnabled({ repo, contracts, signage }, t, by, ACCOUNTING_EXTENSION_ID, 'accounting', true);
          await repo.saveTenantSettings(t, 'accounting', made.accounting, by);
        },
      }, tenantId, userId),
    },
    oauth: {
      // Google は http の戻り先を localhost にしか認めないため、開発では localhost の画面の転送を通す（ADR-0007）
      redirectUri: googleRedirect,
      // 会社の接続の戻り先。無ければ Google の戻り先と同じホストに置く（Slack は https の戻り先だけを認める）
      connectionRedirectUri: process.env['CONNECTION_OAUTH_REDIRECT_URI']
        ?? new URL('/v1/oauth/connection/callback', googleRedirect).toString(),
      states: new OAuthStateStore(),
    },
    canva,
    loginStates: new OAuthStateStore(),
    handoffs: new HandoffStore(),
    cards,
    notices,
    memos,
    extensionTables,
    extensionRecords,
    extensionVersions,
    extensionBuilder,
    extensionUsage,
    extensionCalcChecks,
    chatEntrance,
    formEntrance,
    siteChat,
    callEntrance,
    extensionSettings,
    communityCatalog,
    chatInbox: new PostgresChatInboxStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
    slack: new SlackReceptionNotifier({ repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) }),
    inventory,
    columns,
    inquiries,
    competitors,
    announcements,
    siteUpdates,
    lawBulletins,
    onsiteLaw: { store: new PostgresLawWatchStore(lawPool), bulletins: new PostgresLawBulletinStore(lawPool) },
    companyDesign,
    contracts,
    salesDocs,
    taxRates: () => taxSide.taxRates(),
    reservations,
    reception,
    receptionKiosk,
    expenses,
    accounting,
    crm,
    projects,
    companyRules,
    subsidies,
    decisions,
    members,
    printDesigns,
    mediaStudio,
    library,
    mail,
    webReview,
    effect,
    closing,
    // サイネージ（第31章）
    signage,
    // 人事・給与（第30章）。台帳は人事区画の人だけが扱い、勤怠と有給は本人も扱う
    hr: {
      badges: hrBadges,
      service: hrService, attendance, access: hrAccess(repo),
      payroll, calendar: laborCalendar,
      social,
      shifts: new ShiftService({ store: shiftStore, hrStore: hrService.deps.store, repo }),
      terminals: hrTerminals,
      labor, yea,
      books: hrBooksExport,
    },
  };
}

/**
 * 公式の配布元の拡張機能を読み込み、会社ごとの見え方をまとめる部品を作る（仕様書 第12.9.2節、第12.10節）。
 *
 * @remarks
 * 検証を通らない拡張機能は使わず、理由を記録する。起動は止めない。
 * 会社がファイルから取り込んだ拡張機能は、要求のたびにデータベースから読む（再起動は要らない）。
 */
export function buildHub(repo: Repository, registry: ToolRegistry, log: Logger, connectionAuth?: ConnectionAuthProvider): ExtensionHub {
  const dir = process.env['EXTENSIONS_DIR'] ?? appPath('extensions');
  const { packages, errors } = loadExtensions(dir, registry, OFFICIAL_AGENTS.map((a) => a.id));
  for (const e of errors) log.warn('拡張機能を読み込めませんでした', { dir: e.dir, problems: e.problems });
  // 公式のひな形（`extensions/templates/`。第50.19.10節）。AI が作るときに写して直す出発点
  const templates = loadTemplates(dir, registry);
  for (const e of templates.errors) log.warn('ひな形を読み込めませんでした', { dir: e.dir, problems: e.problems });
  for (const p of packages) {
    log.info('拡張機能を読み込みました', {
      extensionId: p.manifest.id, version: p.manifest.version, agents: p.agents.map((a) => a.id),
      connectors: p.connectors.map((c) => c.id),
    });
  }
  return new ExtensionHub({
    repo, registry, official: OFFICIAL_AGENTS, packages, templates: templates.packages, mcp: new HttpMcpClient(), logger: log,
    ...(connectionAuth ? { connectionAuth } : {}),
  });
}

/** 公式のヘルプの記事と図（`images/`）の置き場。既定はリポジトリ直下の `docs/help`。 */
export function helpDir(): string {
  return process.env['HELP_DIR'] ?? appPath('docs', 'help');
}

/**
 * 公式のヘルプの記事を読み込む。
 *
 * @remarks
 * 読めない記事があっても起動は止めず、記録して飛ばす。ヘルプの誤りで業務を止めないため。
 * 記事の形式の誤りは `npm test` で検出する。
 */
export function loadHelpArticles(dir: string, log: Logger): HelpArticle[] {
  const articles: HelpArticle[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md');
  } catch (err) {
    log.warn('ヘルプの記事を読み込めませんでした', { dir, err });
    return articles;
  }
  for (const f of files) {
    try {
      articles.push(parseArticle(readFileSync(join(dir, f), 'utf8')));
    } catch (err) {
      log.warn('ヘルプの記事の形式が不正です', { file: f, err });
    }
  }
  log.info('ヘルプの記事を読み込みました', { count: articles.length });
  return articles;
}

/** API の定義の置き場。既定はリポジトリ直下の `docs/api`。 */
function apiDocsDir(): string {
  return process.env['API_DOCS_DIR'] ?? appPath('docs', 'api');
}

/** 読み込んだ業務のマニュアル。 */
export type HelpManual = ManualMeta & { id: string };

function manualDir(): string {
  return process.env['MANUAL_DIR'] ?? appPath('docs', 'manual');
}

/**
 * 業務のマニュアル（`docs/manual/<名前>/`）を読み、章ごとのヘルプの記事にする（仕様書 第6.10.7.3節）。
 *
 * @remarks
 * `manual.json`（名前と内蔵の拡張の ID）の無いフォルダーは読まない。読めないマニュアルがあっても起動は止めず、記録して飛ばす。
 */
export function loadManuals(dir: string, log: Logger): { list: HelpManual[]; articles: HelpArticle[] } {
  const list: HelpManual[] = [];
  const articles: HelpArticle[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch (err) {
    log.warn('業務のマニュアルを読み込めませんでした', { dir, err });
    return { list, articles };
  }
  for (const id of names) {
    try {
      const meta = JSON.parse(readFileSync(join(dir, id, 'manual.json'), 'utf8')) as ManualMeta;
      if (!meta.title || !meta.extension) throw new Error('manual.json に title と extension が要ります');
      const files = readdirSync(join(dir, id)).filter((f) => f.endsWith('.md')).map((name) => ({ name, text: readFileSync(join(dir, id, name), 'utf8') }));
      articles.push(...parseManual(id, meta, files));
      list.push({ id, title: meta.title, extension: meta.extension, ...(meta.under ? { under: meta.under } : {}), ...(meta.pdf ? { pdf: meta.pdf } : {}) });
    } catch (err) {
      log.warn('業務のマニュアルを読めませんでした', { manual: id, err });
    }
  }
  log.info('業務のマニュアルを読み込みました', { manuals: list.length, chapters: articles.length });
  return { list, articles };
}

/**
 * ファイルの置き場（開発用のローカルディレクトリ）。
 *
 * @remarks 既定はリポジトリ直下の `.data/files`。本番はオブジェクトストレージに差し替える。
 */
export function fileStorageDir(): string {
  return process.env['FILE_STORAGE_DIR'] ?? appPath('.data', 'files');
}

/**
 * 運営の設定から、会社の鍵が無いときの推論と調べものを決める（仕様書 第20.2節・第20.2.4節）。
 *
 * @remarks
 * 運営の鍵があれば Gemini。`LLM_PROVIDER=stub` は自動テスト専用のスタブ（見本の応答を再生する）。
 * どちらでもなければ「設定されていない」になり、秘書も業務も動かさない（ADR-0030）。ワーカーと同じ判定。
 */
export function buildAi(hub?: ExtensionHub, logger?: Pick<Logger, 'warn'>) {
  return platformAi(process.env, (agentId) => hub?.officialAgents().find((a) => a.id === agentId)?.evals, logger);
}

/**
 * 画面に出す会社名（仕様書 第6.6.1節）。会社情報の正式な会社名、入っていなければ申し込みのときの名前。
 *
 * @remarks 上の帯・ログイン画面・眺める画面で同じ名前を出すため、ここで 1 つに決める
 */
export async function companyName(deps: Pick<AppDeps, 'repo'>, tenant: { id: string; name: string }): Promise<string> {
  return (await companyView(deps, tenant)).name;
}

/**
 * 画面に渡す会社の見え方（仕様書 第6.6.1節）: 会社名・略称・ロゴの URL。
 *
 * @returns 略称が無ければ会社名、ロゴが無ければ `null`
 */
export async function companyView(
  deps: Pick<AppDeps, 'repo'>, tenant: { id: string; name: string },
): Promise<{ name: string; shortName: string; logo: string | null }> {
  const company = (await deps.repo.getTenantSettings(tenant.id).catch(() => null))?.company;
  const name = company?.legalName?.trim() || tenant.name;
  return {
    name,
    shortName: company?.shortName?.trim() || name,
    logo: company?.logoFileId ? `/v1/me/company-logo?v=${encodeURIComponent(company.logoFileId)}` : null,
  };
}

/** サービス本体の版（ルートの package.json。競合の分析が読むときの名乗りに入れる）。 */
function appVersion(): string {
  try {
    return (JSON.parse(readFileSync(appPath('package.json'), 'utf8')) as { version?: string }).version ?? '0';
  } catch {
    return '0';
  }
}

// 会社がつないでいるサイトと、本人が使えるサイト（仕様書 第47.3節・第47.6節）。ワーカーも使うので core に置く
export { siteOptions, userSites } from '@m2office/core';
