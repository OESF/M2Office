/**
 * @file ジョブ実行ワーカーの起動口。待ち行列の実行を進め、定時実行を見回る常駐プロセス。
 *
 * 承認による中断と再開は数分から数十分にまたがるため、常駐プロセスとして動かす。
 * 承認待ちで中断した実行は状態を永続化してワーカーの担当を離れ、承認後は
 * **別のワーカーが文脈を読み直して**続きを実行する。
 *
 * @see 仕様書 第20.6節 配備上の制約
 * @see 仕様書 第24.3.2節 通すべき一本の流れ（段階 5 と 7）
 */

import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { ReportExportService, PostgresReportExportStore, exportSources, exportCatalog, type ExportSourceDeps } from '@m2office/core';
import {
  fillApprovalCompartments, discardStaleRecordings, discardStaleLiveRecordings, PostgresSystemLogStore, SystemLogSink, attachLogSink, EvidenceBuilder, SYSTEM_LOG_KEEP_DAYS,
  assertDatabaseConfigured, buildGoogleAgent, googleAgentPreview, pacificDayOf,
  PostgresRepository, ToolRegistry, BUILTIN_TOOLS,
  HrService, LeftPeople, PostgresPersonalDataStore,
  LawBulletinService, LawGaps, PostgresLawNoticeStore, LawWatch, lawTableStates, onsiteLawAi, runOnsiteLawWatch, PostgresLawBulletinStore, PostgresLawWatchStore, lawFactsFrom, officialPageReader, RunEngine, JmaWeather, OverseasWeather, Scheduler, scheduleChecks, syncExtensionTriggers, ExpenseService, PostgresExpenseStore, expensePeopleFrom, CrmService, PostgresCrmStore, PostgresCrmSurveyStore, CRM_FOLLOWUP_MAIL, CRM_SURVEY, PostgresGoogleCopies, crmContactsPortFrom, crmOutreachPortFrom, crmSourcesFrom, decisionSales, ProjectService, PostgresProjectStore, PROJECTS_WEEKLY_CHAT, ruleHrFactsFrom, ruleHrDiffsFrom, ruleTermsFrom, ruleExpenseDriftsFrom, extensionRulesFrom, overtimeUntilFrom, CompanyRuleService, PostgresCompanyRuleStore, PROJECTS_PARTNER_ASK, projectSourceOf, projectDecisionsFrom, projectStaffFrom, projectCardsFrom, AccountingService, PostgresAccountingStore, ReceptionService, PostgresReceptionStore, ReceptionDevices, PostgresDeviceStore, receptionCardOf, receptionPlacesOf, MailEntrance, PostgresMailEntranceStore, ChatEntrance, PostgresChatEntranceStore, FormEntrance, PostgresFormEntranceStore, SiteChatService, PostgresSiteChatStore, siteChatReaderFrom, CallEntrance, PostgresCallEntranceStore, ExtensionSettings, CommunityCatalog, reviewWithdrawn, CounterpartService, PostgresCounterpartStore, counterpartSourcesFrom, siteHandOff, outputSiteOf, siteChildFinished, CardService, PostgresContactStore, GoogleContactsService, KnowledgeEmbedder, MemoryEmbedder, cardsAccess, SignatureWatcher, BulkMailService, PostgresBulkMailStore, InventoryService, InventoryEvents, InventoryWatch, InventoryBookings, InventoryPublisher, InventorySales, PostgresSalesStore, ExternalApps, PostgresAppStore, PostgresInventoryStore, inventoryAccess, ColumnService, PostgresColumnStore, webColumnsAccess, InquiryService, PostgresInquiryStore, InquiryWatch, inquiriesAccess, contactBookFrom, CompetitorService, PostgresCompetitorStore, CompetitorWatch, competitorsAccess, crawlerUserAgent, isLocalPolicy, AnnouncementService, PostgresAnnouncementStore, announcementsAccess, ContractService, SalesDocService, PostgresSalesDocStore, salesDocsAccess, SalesDocWatch, salesInventoryFrom, PostgresContractStore, contractsAccess, CONTRACT_REVIEW_AGENT_ID, ReservationService, PostgresReservationStore, reservationsAccess, SubsidyService, PostgresSubsidyStore, MockResearchProvider, JGrantsApi, MockJGrants, subsidiesAccess, DecisionService, PostgresDecisionStore, decisionNumbersFrom, decisionProjectsFrom, decisionPublicDataFrom, DecisionRunner, decisionsAccess, MemberService, PostgresMemberStore, membersAccess, PrintDesignService, MediaStudioService, PostgresMediaStudioStore, mediaStudioAccess, signageForMedia, signageAccess, PostgresPrintDesignStore, printDesignsAccess, LibraryService, LibraryMailWatch, LibraryKeeper, PostgresLibraryStore, MailFiling, MailWatch, PostgresMailStore, libraryAccess, libraryReaderFor, libraryContactOf, MEMBER_LINE_SEND, signageForAnnouncements, ANNOUNCEMENT_PUBLISH, WEB_COLUMN_PLACE, SiteUpdateService, CompanyDesignService, PostgresCompanyDesignStore, PostgresSiteEditStore, PostgresWordPressUserStore, siteUpdatesAccess, SITE_UPDATE_APPLY, businessDayChecker, announcementMailFrom, WebReviewService, PostgresWebReviewStore, webReviewAccess, EffectService, PostgresEffectStore, webReviewColumnsFrom, inquiryCountsFrom, competitorLinksFrom, ColumnPlanner, columnMaterialsFrom, HttpPageFetcher, ColumnSignageService, PostgresColumnSignageStore, signageForColumns, SignageService, SignageInterrupts, PostgresSignageStore, applyStockChanges, sweepStockNotices, AttendanceService, PostgresAttendanceStore, PostgresHrStore, PostgresPayrollStore, PostgresLaborStore, PostgresShiftStore, LaborCalendar, hrAccess, LiveLawBook, NoticeService, PostgresNoticeStore, MemoService, PostgresMemoStore, ExtTableService, PostgresExtRecordStore, PostgresExtensionVersionStore, ExtensionBuilder, CrewGuideWriter, ExtRuleRunner, PostgresRuleFiringStore, PostgresExtensionUsageStore, ExtensionLifecycle, buildConnector, LocalFileStore, createLoggerFromEnv, ExtensionHub, HttpMcpClient, GoogleDataRetention, GoogleRevocation, agentUsesGoogle, BufferedHealthSink, PostgresHealthStore, installHealthSink, BufferedGoogleUsageSink, PostgresGoogleUsageStore, installGoogleUsageSink, GOOGLE_USAGE_KEEP_DAYS, usageDayOf, installPoolLogger, PostgresApiGapStore, installApiGapSink, geocoderFromUrl,
  NotificationDelivery, MockNotificationSender, RoutingNotificationSender, GoogleChatAppSender, SlackReceptionNotifier, ScheduleReplyWatcher, SCHEDULING_CONFIRM_AGENT_ID, purgeRecruitingRuns, tidyQaHistory, tidyRunRecords, purgeIncomeRuns, purgeIncomeReturns, runDemandForecasts, ConversationRotation, MemoryLearning, SecretaryConductor, PlanRunner, enqueueJob,
  loadExtensions, loadTemplates, OFFICIAL_AGENTS, TenantAiResolver, platformAi, platformKeyAllowed, PlatformAiSource, PostgresPlatformAiSettingsReader, envTenantCapJpy, secretBoxFromEnv, deploymentFromEnv, localLlmFromEnv,
  InventoryMarketService, PostgresMarketStore, competitorPriceFacts, runMarketWatch,
  defaultGeminiModels, warnHotSwapModels, ProactiveWatcher, ConnectionCredentials, Consolidator, ProfileBuilder, CaseNoteBuilder, KnowledgeGaps, PostgresKnowledgeGapStore, aiUsageMeterFromEnv, enterAiUsage, withAiUsage, setEnqueueAiGuard, AutoMinutes, MINUTES_AGENT_ID, appPath, backupConfigFromEnv, machineDir, readBackupStatus, takeUnnotifiedNextMajor, takeUnnotifiedUpdateFailure, machineStatus, machineConfigFromEnv, machineHealth, HealthAlerter, HEALTH_ALERT_INTERVAL_MS, runtimeEnvironment, inferenceText, restoreTest, runBackup, takeBackupRequest, writeWorkerBeat, OpsAppSide, createPool, offsiteConfigFromEnv, readOffsiteStatus, runOffsite, checkOffsite,
  SecurityWatch, PostgresSecurityStore, googleLoginAccessFrom, DeliveryService, PostgresDeliveryStore, PostgresSlideImageHost, isPublicImageBase, PostgresSlideDeckStore, SlideDeckService, PostgresSlideThemeStore, SlideThemeService, openMailbox, PostgresRuntimeBeatStore, writeRuntimeBeat, WORKER_BEAT_INTERVAL_MS, keepAliveOnTransientErrors,
  PostgresDemoStore, isDemoTenantId, SignupIdleStore, idleWatchTick, PostgresClosingStore, purgeClosedTenants, answerOfSteps,
} from '@m2office/core';
import { canRunAgent, fileInputKey, type Run } from '@m2office/shared';
import { patrolLoop } from './patrol.js';
import { laneCount, RUN_LANES, RUN_LANES_PER_TENANT, RunLanes } from './run-lanes.js';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

// 本番でデータベースの接続先が無ければ、開発の既定につながず起動を止める
assertDatabaseConfigured();
const log = createLoggerFromEnv('worker');
// データベースの接続が切れたときの警告の書き先。置き場を作る前に置く
installPoolLogger(log.child({ component: 'db' }));
// データベースが一時的に止まっても、ワーカーごと終わらないようにする（2026-10-25 にデータベースが立て直しに入った後、ワーカーだけが止まったままになった）
keepAliveOnTransientErrors(log.child({ component: 'process' }));

const repo = new PostgresRepository(
  process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office',
);
// システムログをデータベースにも書く（仕様書 第16.10.1節）。入れ替え・日ごとの改ざんの確かめ・証拠保全もこの置き場で行う
const systemLogs = new PostgresSystemLogStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
attachLogSink(new SystemLogSink(systemLogs.query).start().accept);
const registry = new ToolRegistry();
for (const tool of BUILTIN_TOOLS) registry.register(tool);
// 秘密の値の箱。接続口（google）がリフレッシュ トークンを戻すのにも使う
const { box } = secretBoxFromEnv();
// 接続先の健全性（仕様書 第6.7.6節）。ワーカーで動く業務の推論・Google・会社の接続の成否と時間を、30 秒ごとに置き場へ流す
const healthSink = new BufferedHealthSink(new PostgresHealthStore(
  process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office',
));
installHealthSink(healthSink);
setInterval(() => { void healthSink.flush(); }, 30_000).unref();
// Google の API を呼んだ回数（仕様書 第14.3.5.5節）。会社ごと・製品ごと・日ごとに、30 秒ごとに置き場へ流す
const googleUsage = new PostgresGoogleUsageStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const googleUsageSink = new BufferedGoogleUsageSink(googleUsage);
installGoogleUsageSink(googleUsageSink);
setInterval(() => { void googleUsageSink.flush(); }, 30_000).unref();
// 有効になっていない Google の API（仕様書 第6.6.2節「足りない API を知らせる」）。業務が断られたら覚え、管理者に知らせる
installApiGapSink(new PostgresApiGapStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { repo }));
// Google の側で許可が外されたときの後始末（仕様書 第6.5.2.1節 経路 2・3）。後始末の役は下で組み立ててから結び付ける
let onGrantLost: ((tenantId: string, userId: string, refreshTokenEnc: string) => Promise<unknown>) | null = null;
// AI が動かす Google の読み書きを、会社ごとに MCP へ切り替えるつなぎ（仕様書 第14.3.6節、ADR-0199）。切り替えていない会社は REST のまま
const googleAgent = buildGoogleAgent({
  repo, box, databaseUrl: process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', deployment: deploymentFromEnv(process.env), preview: googleAgentPreview(process.env), logger: log,
});
const connector = buildConnector(process.env['CONNECTOR_MODE'] ?? 'mock', {
  agent: googleAgent,
  repo, box, mockTenants: (process.env['CONNECTOR_MOCK_TENANTS'] ?? '').split(','),
  production: process.env['NODE_ENV'] === 'production',
  // 体験用の会社の Google の部分は、本番でも見本で動かす（第23.3.2節）
  alwaysMock: isDemoTenantId,
  onRevoked: async (p, enc) => { await onGrantLost?.(p.tenantId, p.userId, enc); },
});
// 見本の会社は外のサイトを読まない。体験用の会社は、Google の部分は見本でも外のサイトは読む（第23.3.2節「外部への接続」）
const noOutside = (tenantId: string) => connector.sourceFor(tenantId) === 'mock' && !isDemoTenantId(tenantId);
// 体験版（第23.3.2節）。期限の来た体験の会社を消す
const demoStore = new PostgresDemoStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');

// API と同じ置き場を使う。既定はリポジトリ直下の .data/files
const files = new LocalFileStore(
  process.env['FILE_STORAGE_DIR'] ?? appPath('.data', 'files'),
);
// API と同じく拡張機能を読み込む（仕様書 第12.9.2節）。検証を通らないものは使わない
const extensions = loadExtensions(
  process.env['EXTENSIONS_DIR'] ?? appPath('extensions'),
  registry, OFFICIAL_AGENTS.map((a) => a.id),
);
for (const e of extensions.errors) log.warn('拡張機能を読み込めませんでした', { dir: e.dir, problems: e.problems });
// 公式のひな形（第50.19.10節）。先回りで作るときも、AI が写して直す出発点にする
const templates = loadTemplates(process.env['EXTENSIONS_DIR'] ?? appPath('extensions'), registry);
for (const e of templates.errors) log.warn('ひな形を読み込めませんでした', { dir: e.dir, problems: e.problems });
// 会社ごとの見え方（公式の配布元と、会社がファイルから取り込んだもの。仕様書 第12.10節）。
// コネクタのツールは、このワーカーから MCP サーバを呼ぶ（第12.11.3節）
// 認証の要る接続は、依頼した本人の認可（会社の鍵なら会社の鍵）を付けて呼ぶ（第12.11.6.4節）
const hub = new ExtensionHub({
  repo, registry, official: OFFICIAL_AGENTS, packages: extensions.packages, templates: templates.packages, mcp: new HttpMcpClient(), logger: log,
  connectionAuth: new ConnectionCredentials({ repo, box }),
});
const resolveDefinition = async (id: string, version: number, tenantId: string) =>
  (await hub.forTenant(tenantId)).resolve(id, version);
const isAvailable = async (tenantId: string, agentId: string) => (await hub.forTenant(tenantId)).isAvailable(agentId);

// 会社の鍵が無いときの推論と Web の調査（第20.2.4節）。運営の鍵があれば Gemini、無ければ「設定されていない」。
// スタブは自動テスト専用（LLM_PROVIDER=stub）。API と同じ判定
// 別のモデルへ退避したことはアプリのログに残す（仕様書 第20.2.5節）
const platformBase = platformAi(process.env, (agentId) => hub.officialAgents().find((a) => a.id === agentId)?.evals, log);
// 運営の鍵と運営の上限は、マスター管理画面の設定を 1 分ごとに読み直す（第23.8.14節）。画面に無ければ配備の設定
const platformSource = new PlatformAiSource({
  reader: new PostgresPlatformAiSettingsReader(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  box, base: platformBase, envTenantCapJpy: envTenantCapJpy(process.env), models: defaultGeminiModels(), logger: log,
}).start();
const platform = { ...platformBase, llm: platformSource.llm, research: platformSource.research };
const llm = platform.llm;
const research = platform.research;
// 会社ごとの Gemini（会社が自社の鍵を登録していればその鍵。仕様書 第14.3.3節）
// 役割ごとのモデル。既定は安いほうから選ぶ（仕様書 第20.2.2節）。API と同じ
const models = defaultGeminiModels();
warnHotSwapModels(models, log);
// AI の利用の記録と上限（仕様書 第6.6.2節、ADR-0079）。ワーカーの処理は利用者なし・用途「worker」で残す（名前のある処理は内側で決める）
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
enterAiUsage({ purpose: 'worker' });
// 長く使われない会社の片付け（第23.3節。第 0.630.0 版で料金の見回りから改めた）
// 解約した会社の、90 日の後の削除（第23.3.3節）
const closingStore = new PostgresClosingStore(createPool(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { max: 1, name: 'closing' }));
const signupIdleStore = new SignupIdleStore(createPool(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { max: 1, name: 'signup-idle' }));
const ai = new TenantAiResolver({
  // 運営の鍵はクラウドの形では体験版だけ（第23.4.5節、ADR-0151）
  platformAllowed: async (tenantId) => platformKeyAllowed(deploymentFromEnv(process.env), tenantId),
  repo, box, fallbackLlm: llm, fallbackResearch: research, meter: aiMeter,
  platformKey: platform.platformKey, platformKeyOf: () => platformSource.key(), testMode: platform.testMode,
  defaults: models,
  baseUrl: platform.baseUrl,
  logger: log,
  // 配備の形とローカル AI（仕様書 第8.6節・第16.3.7.1節、ADR-0059）
  deployment: deploymentFromEnv(process.env), local: localLlmFromEnv(process.env),
});
// Google から取得したデータの保持（仕様書 第14.3.2節）。Google のツールは、内蔵のツールのうち権限を宣言しているもの
// メールの画面の一覧（第9.5.1.1節）。片付いてから 7 日で消し、連携の解除ではすぐ消す
const mailStore = new PostgresMailStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
// お客様の記録（第60章）。本人のメールと予定から付けた出来事は、Google を切断しても残す（第60.5.2節）
const crmStore = new PostgresCrmStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const retention = new GoogleDataRetention({ repo, isGoogleTool: (name) => !!registry.get(name)?.google, logger: log, mailStore, copies: new PostgresGoogleCopies(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office') });
// 許可がなくなったときの後始末（仕様書 第6.5.2.1節）。ワーカーで動く業務が取り直しに失敗したときも、API と同じ後始末を行う
const revocation = new GoogleRevocation({
  repo, logger: log,
  usesGoogle: async (tenantId, agentId, version) => {
    const view = await hub.forTenant(tenantId);
    const def = view.resolve(agentId, version);
    return !!def && agentUsesGoogle(def, view.registry);
  },
  purgeUser: (tenantId, userId, now) => retention.purgeUser(tenantId, userId, now),
});
onGrantLost = (tenantId, userId, enc) => revocation.lostGrant(tenantId, userId, enc, new Date());
// 名刺管理（内蔵の拡張。仕様書 第27章）。名刺のツール（第27.9節）と、後ろでの読み取り（第27.4節）が同じ置き場を使う
const contactStore = new PostgresContactStore(
  process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office',
);
const cards = new CardService({ store: contactStore, repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log });
// まとめてのメール（仕様書 第27.9.1節、ADR-0058）。承認されたものを 1 人に 1 通ずつ送る
const bulkMailStore = new PostgresBulkMailStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const bulkMail = new BulkMailService({
  store: bulkMailStore,
  repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  // お知らせの作成のメールは窓口のアカウントから送る（第35.6.3節）
  mailbox: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox },
  // 続いている取引のあるお客様（第27.9.1節）。顧客管理は後で作るので、呼ばれたときに引く
  continuing: (tenantId, ids) => crm.continuingContacts(tenantId, ids),
});
// メールの署名から異動・昇進・電話の変更を見つけて名刺に反映する見張り（仕様書 第27.6.1節、ADR-0057）。
// 同じ見回りで、まとめてのメールへの「配信停止」の返信も見つける（第27.9.1節）
const signatures = new SignatureWatcher({
  repo, store: contactStore, connector, llmFor: (tenantId) => ai.llmFor(tenantId), access: cardsAccess(repo), logger: log,
  optOutFromReplies: (who, mails) => bulkMail.optOutFromReplies(who, mails),
  patrol: googleAgent.patrol,
});
// 知識の節の埋め込みを後から作る（意味での検索。仕様書 第11.7.6.1節）
const knowledgeEmbedder = new KnowledgeEmbedder({ repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log });
// 本人の記憶と会話の要約の埋め込み（秘書の成長の段 2。仕様書 第11.13.4節）。知識の埋め込みと同じ間隔で、会社ごとに 32 件ずつ
const memoryEmbedder = new MemoryEmbedder({ repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log });
// 名刺を本人の Google の連絡先に入れる（仕様書 第27.15節、ADR-0084）。直された名刺を写し、自動で入れる名刺を入れる
const googleContacts = new GoogleContactsService({ store: contactStore, connector, repo, logger: log });
// 社内のお知らせ（仕様書 第10.15節）。朝のブリーフが本人宛てのものを読む
const notices = new NoticeService({
  store: new PostgresNoticeStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo,
});
// 秘書のメモ（仕様書 第10.17節）。1 分ごとに知らせと催促を行い、1 日 1 回、90 日を過ぎた済んだメモを消す（Q-400）
// 営業日の確かめ（businessDay）は、お知らせの置き場ができてから結び付ける
const memoStore = new PostgresMemoStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
let memoBusinessDay: ((tenantId: string, day: string) => Promise<boolean>) | undefined;
const memos = new MemoService({ store: memoStore, repo, businessDay: (tenantId, day) => (memoBusinessDay ? memoBusinessDay(tenantId, day) : Promise.resolve(true)) });
// 宣言で作る拡張機能の表（仕様書 第50章）。業務の表の道具が使い、1 日 1 回、30 日を過ぎた削除したものを消す（Q-394）
const extensionRecords = new PostgresExtRecordStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
// 使った日と片付けたもの（第50.19.6節）。業務の表の道具が使った日も残す
const extensionUsage = new PostgresExtensionUsageStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const extensionTables = new ExtTableService({
  store: extensionRecords, repo, usage: extensionUsage,
  // 住所から位置を引く道具（会社の外に送らない。無ければ住所だけを残す。仕様書 第50.19.9節）
  ...(geocoderFromUrl(process.env['GEOCODER_URL']) ? { geocoder: geocoderFromUrl(process.env['GEOCODER_URL'])! } : {}),
});
// 拡張機能を作る（第50.8節）。業務「拡張機能を作る」が使う
const extensionVersions = new PostgresExtensionVersionStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const extensionBuilder = new ExtensionBuilder({ hub, repo, records: extensionRecords, versions: extensionVersions, usage: extensionUsage });
// 拡張機能の決まり（第50.6節）。業務が書いた記録で変わったときの決まりを動かし、1 分ごとに日付・時刻の決まりを見回る。動いた記録は 90 日で消す
const extensionFirings = new PostgresRuleFiringStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const extensionRules = new ExtRuleRunner({
  service: extensionTables, firings: extensionFirings, hub, repo, logger: log,
  businessDay: (tenantId, day) => (memoBusinessDay ? memoBusinessDay(tenantId, day) : Promise.resolve(true)),
  start: async (p) => (await enqueueJob(repo, { ...p, origin: 'rule', actor: { type: 'system', id: 'extension-rule' } })).runId,
}).attach();
// 使い捨てと定着（第50.19.6節）。1 時間ごとに、その場限りで 30 日使っていないものを片付け、週 1 回（月曜の 7 時から）先回りして用意する
const extensionLifecycle = new ExtensionLifecycle({
  hub, repo, usage: extensionUsage, firings: extensionFirings, versions: extensionVersions, builder: extensionBuilder, llmFor: (tenantId) => ai.llmFor(tenantId),
});
// 説明の足りないクルーに、AI が使い方を書く（第6.10.5.2節）。取り込んですぐ使う人のために、短い間隔で見回る
const crewGuides = new CrewGuideWriter({ hub, repo });
const CREW_GUIDE_INTERVAL_MS = 2 * 60_000;
let lastCrewGuide = 0;
const EXTENSION_LIFECYCLE_INTERVAL_MS = Number(process.env['EXTENSION_LIFECYCLE_INTERVAL_MS'] ?? 3_600_000);
let lastExtensionLifecycle = 0;
// 消費税の税率の表（運営がマスター管理画面で直したもの。第15.1.1.1節）。ローカルの形でも、その機械の表を読む
const taxSide = new OpsAppSide(createPool(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { max: 1, name: 'tax' }));
// 給与の法令の表。本体の表に、運営がマスター管理画面から入れた表を足す（第59.12.5節）
const lawLive = new LiveLawBook(() => taxSide.lawTables());
lawLive.start((err) => log.warn('運営が入れた給与の表を読めませんでした（前の表のまま使います）', { err }));
const taxTable = () => taxSide.taxRates();
// 在庫管理（内蔵の拡張。仕様書 第29章）。秘書から頼まれた入出庫の記録（第29.15節）が使う
let inventoryWatch: InventoryWatch | null = null;
// 秘書から頼まれた記録のあとも、Web への公開を作り直す（第29.12.1節）
let inventoryPublisher: InventoryPublisher | null = null;
const inventory = new InventoryService({
  store: new PostgresInventoryStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', () => taxSide.taxRates()),
  repo, llm: (tenantId) => ai.llmFor(tenantId),
  // 秘書から頼まれた記録のあとも、見張りが見直す（第29.14節）
  onChanged: async (tenantId, itemIds) => inventoryWatch?.afterMoves(tenantId, itemIds),
  onPublicChange: (tenantId) => inventoryPublisher?.changed(tenantId),
  files,
});
inventoryPublisher = new InventoryPublisher({ store: inventory.store, service: inventory, repo, logger: log });
// 予約との引き当て（第29.13節）。秘書から頼まれた取り置きと、毎朝の見直しが使う
const inventoryBookings = new InventoryBookings({ store: inventory.store, service: inventory, repo, llm: (tenantId) => ai.llmFor(tenantId) });
// 販売管理とのつなぎ（第29.20.1節）。毎朝の見直しで、品目を照らせなかった販売を知らせる
const inventorySales = new InventorySales({
  store: new PostgresSalesStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), service: inventory, repo,
  apps: new ExternalApps({ store: new PostgresAppStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo }),
});
inventoryWatch = new InventoryWatch({ repo, service: inventory, bookings: inventoryBookings, sales: inventorySales, logger: log });
/**
 * 会社の画面のアドレス。通知の控えに載せるリンク（仕様書 第6.5.5.2節）と、スライドの画像の使い捨ての URL（第9.4.2節「段 2」）に使う。
 *
 * @remarks `APP_BASE_URL` の `{tenant}` をサブドメインに置き換える。開発では `http://{tenant}.lvh.me:3100`
 */
const appUrl = (subdomain: string): string =>
  (process.env['APP_BASE_URL'] ?? `http://{tenant}.${process.env['BASE_DOMAIN'] ?? 'lvh.me'}:${process.env['WEB_PORT'] ?? 3100}`)
    .replace('{tenant}', subdomain);
// スライドの画像の使い捨ての置き場（第9.4.2節「段 2」）。公開の道は API が受ける
const slideImageHost = new PostgresSlideImageHost(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
// 外部のアプリからの配信の依頼（第13.4.4節）。承認された配信を窓口のアカウントから 1 人に 1 通ずつ送り、停止の返信と送れなかった知らせを読む
const deliveryApps = new ExternalApps({
  store: new PostgresAppStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo,
});
const deliveries = new DeliveryService({
  store: new PostgresDeliveryStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, box,
  apps: { get: (tenantId, appId) => deliveryApps.get(tenantId, appId) },
  mailbox: (tenantId) => openMailbox({ repo, box, sourceFor: (t) => connector.sourceFor(t) }, tenantId, 'person'),
  logger: log,
});
// 人事・給与の勤怠と有給（第30.7.1節）。毎朝、付与の日が来た分を作り、有給の取得義務を知らせる
const payrollStore = new PostgresPayrollStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const hrStore = new PostgresHrStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const attendance = new AttendanceService({
  store: new PostgresAttendanceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  hrStore,
  repo,
  shiftStore: new PostgresShiftStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
});
// 労務カレンダー（第30.19.1節）。毎朝、期限の 14 日前と 3 日前に人事区画の人へ知らせ、朝のブリーフが読む
const laborCalendar = new LaborCalendar({
  hrStore, attendance, repo, law: lawLive.book, filings: (tenantId, today) => companyRules.filings(tenantId, today),
  payrollStore,
  laborStore: new PostgresLaborStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
});
// サイネージ（第31章）。つながらない画面を知らせ、切れた登録の番号などを消す
// 背景色を決めていないときは会社の見た目の主の色（第46.5節）。会社の見た目はこの後で作るので、呼ばれたときに引く
const signage = new SignageService({
  store: new PostgresSignageStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, files,
  design: (tenantId) => designFor(tenantId),
});
// 在庫の公開を作り直したときの品切れ・入荷を、サイネージの案内にする（第31.6.7節。会社が入れたときだけ）
inventoryPublisher.onStockChange(async (tenantId, changes, current) => { await applyStockChanges(signage, tenantId, changes, current); });
// 割り込みの文を出し終えて 24 時間で消し、行を 90 日で消す（第31.13節）
const signageInterrupts = new SignageInterrupts({ service: signage, repo });
// 会社の見た目（仕様書 第46章）。コラムのカバー・販促物・アイキャッチの色の元。無ければ初めて要るときに AI が作る
const companyDesign = new CompanyDesignService({
  store: new PostgresCompanyDesignStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, outside: (tenantId) => !noOutside(tenantId),
});
const designFor = (tenantId: string) => companyDesign.ensure(tenantId);
// Web のコラム（内蔵の拡張。仕様書 第32章）。秘書から頼まれた下書きと、承認の後に WordPress に入れるのが使う
const columns: ColumnService = new ColumnService({
  design: designFor,
  store: new PostgresColumnStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), files,
  repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), researchFor: (tenantId) => ai.researchFor(tenantId), logger: log,
  // MCP でつないだサイトに入れるときは、そのサイトの業務に頼む（仕様書 第47.6節）
  handOffToSite: siteHandOff(repo, async (tenantId) => (await hub.forTenant(tenantId)).agents),
  // 入れるサイトは本人ごと（仕様書 第47.6節）
  siteOf: (tenantId, userId) => outputSiteOf({ repo, tenantView: (t) => hub.forTenant(t) }, tenantId, userId),
  // 似すぎの確かめで出典のページを読む口（見本の会社では読まない。第32.18.4節）
  pagesFor: (tenantId) => (noOutside(tenantId) ? null : new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 1_000)),
  // 読まれたコラムの書き方の傾向（Webの分析。第32.18.5節）。Webの分析は後で作るので、呼ぶときに引く
  tendencyFor: (tenantId: string): Promise<string | null> => webReview.columnTendency(tenantId),
  // 承認へ進める（付属の業務「コラムを WordPress に入れる」を始める。道具 columns.submit。第54.4.5節）
  submitter: async (tenantId: string, userId: string, input: { columnId: string; coverFileId?: string }): Promise<string> => {
    const def = await resolveDefinition(WEB_COLUMN_PLACE.id, WEB_COLUMN_PLACE.version, tenantId);
    if (!def) throw new Error('コラムを WordPress に入れる業務が見つかりません');
    return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
  },
});
// 問い合わせの記録（内蔵の拡張。仕様書 第33章）。秘書から頼まれた記録と、期限の知らせ・原文の片付けが使う
// お知らせの置き場（休業の期間を、問い合わせの記録と定時実行も読む。第35.7節）
const announcementStore = new PostgresAnnouncementStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
// 会社の行事と休業（第29.25.4節）。承認したお知らせから入れ、終わった行事の実際の倍率を記録から計算する
const inventoryEvents = new InventoryEvents({ service: inventory, repo, llm: (tenantId) => ai.llmFor(tenantId), announcements: announcementStore, logger: log });
// メモの催促も、会社の営業日でない日には送らない人へ送らない（第10.17.3節・第10.16.5節）
memoBusinessDay = businessDayChecker({ repo, closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day) });
// 不正の兆しの見張り（第16.8節）。監査ログとログイン中の端末を読み、管理者に知らせる
const securityStore = new PostgresSecurityStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
// 動いている環境（第8.6.7.1節）の知らせの置き場と、ワーカーの起動の時刻
const runtimeBeats = new PostgresRuntimeBeatStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const WORKER_STARTED_AT = new Date();
// 起動のときと 1 分ごとに、ワーカーの版・Node.js の版・機械の様子を置く。業務の処理とは別の時計で置くので、長い業務の間も途切れない。
// 知らせが 3 分途絶えたら、画面は「ワーカーが止まっています」と出す（第8.6.7.1節「ワーカーが止まったら」）
const workerBeat = () => void writeRuntimeBeat(runtimeBeats, 'worker', appVersion(), WORKER_STARTED_AT).catch((err) => log.warn('動いている環境の知らせを置けませんでした', { err }));
workerBeat();
setInterval(workerBeat, WORKER_BEAT_INTERVAL_MS).unref();
const security = new SecurityWatch({
  repo, store: securityStore,
  closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day),
  // 段 3: Google Workspace のログインの記録を、担当の管理者の許可で読む（第16.8.6節）
  google: googleLoginAccessFrom({ repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) }),
});
// 証拠保全の組み立て（第16.10.5節）。ローカルの形は機械のログのファイル（M2O_LOG_DIR）も入れる
const evidence = new EvidenceBuilder({
  store: systemLogs, repo, security: securityStore, logger: log,
  machineLogDir: deploymentFromEnv(process.env) === 'onsite' ? process.env['M2O_LOG_DIR']?.trim() || null : null,
});
// 販売の書類と受注（第42章）。業務から書類を作り・発行し（承認の後）、注文書を受注にする
const salesDocs = new SalesDocService({
  store: new PostgresSalesDocStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, taxTable,
  // 受注の引き当てと納品書の出庫（第42.13.4節）
  inventory: salesInventoryFrom(inventory, inventoryAccess(repo)),
  ocrFor: async (tenantId) => {
    const llm = await ai.llmFor(tenantId).catch(() => null);
    return llm?.readImage ? async (r) => (await llm.readImage!(r)).text : undefined;
  },
});
// 契約の管理（第38章）。解約の申し出の期限と終わりを見張り、自動更新の契約を次の期間に進める。秘書から台帳に入れる・引く・直す
const contracts = new ContractService({
  store: new PostgresContractStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, files, drive: connector.drive, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  ocrFor: async (tenantId) => {
    const llm = await ai.llmFor(tenantId).catch(() => null);
    return llm?.readImage ? async (r) => (await llm.readImage!(r)).text : undefined;
  },
  // 契約書チェックの答えの文。読んだ側を見分け、依頼者や第三者の契約書を台帳に入れない（第28.16.4節）
  reviewAnswer: async (tenantId, runId) => answerOfSteps(await repo.listRunSteps(tenantId, runId)) || null,
  latestReview: async (tenantId, userId) => {
    const rows = await repo.listRunsWithJobs(tenantId, { limit: 50, requestedBy: userId });
    return rows.find((r) => r.job.agentId === CONTRACT_REVIEW_AGENT_ID && r.run.status === 'completed')?.run.id ?? null;
  },
  reviewFile: async (tenantId, userId, runId) => {
    const run = await repo.getRun(tenantId, runId);
    const job = run ? await repo.getJob(tenantId, run.jobId) : null;
    if (!job || job.requestedBy !== userId || job.agentId !== CONTRACT_REVIEW_AGENT_ID) return null;
    const def = await resolveDefinition(job.agentId, job.agentVersion, tenantId);
    const key = def ? fileInputKey(def) : null;
    const v = key ? job.input[key] : null;
    return typeof v === 'string' && v ? v : null;
  },
});
// 予約（第37章）。終わって 1 年を過ぎた予約を消すのと、つないだ Google の会議室の見直し（第37.19.3節）
const reservationStore = new PostgresReservationStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const reservations = new ReservationService({ store: reservationStore, repo, calendar: connector.calendar, logger: log, patrol: googleAgent.patrol });
// AI の受付（第56章）。返事の無い受付の見回り（2 分で代わりの人・5 分で応答なし）、カレンダーの予定から来訪の予定の候補を作る、古い記録の片付け
const receptionStore = new PostgresReceptionStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const reception = new ReceptionService({
  store: receptionStore,
  repo, box, calendar: connector.calendar, cardOf: receptionCardOf(contactStore, cardsAccess(repo)),
  placesOf: receptionPlacesOf(repo, reservationStore), originOf: async (tenantId) => appUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''), logger: log,
});
// 経費の精算（第57章）。秘書から入れる経費と、残す期間を過ぎた経費と領収書の片付け
const expenses = new ExpenseService({
  store: new PostgresExpenseStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  // 紙の原本を捨てられるスキャナ保存はクラウド版だけ（第57.9.1節、Q-536）
  scanAvailable: deploymentFromEnv(process.env) === 'cloud',
  isBusinessDay: businessDayChecker({ repo, closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day) }),
  taxTable,
  repo, files, people: expensePeopleFrom(hrStore, repo), llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  researchFor: async (tenantId) => (noOutside(tenantId) ? null : ai.researchFor(tenantId)),
});
// 会計（第58章）。秘書からの調べもの・1 時間ごとの取り込み・締めの知らせ・締めた月の読み
// 税の質問の根拠（第58.22.4節）。国税庁のページだけを読む。見本の会社では外に読みに行かない
const nationalTaxPages = new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 1_000);
const accounting = new AccountingService({
  store: new PostgresAccountingStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, files, expenses: expenses.deps.store, payroll: payrollStore, employees: hrStore, sales: salesDocs.deps.store, llmFor: (tenantId) => ai.llmFor(tenantId), taxTable, lawBook: lawLive.book, logger: log,
  // 明細のカナの名前から相手を見つけるための、お客様の読み（第58.31.9節）。顧客管理を使っている会社だけ
  customers: async (tenantId) => ((await repo.getTenantSettings(tenantId)).crm.enabled ? (await crmStore.allAccounts(tenantId)).map(({ name, kana }) => ({ name, kana })) : []),
  taxPagesFor: (tenantId) => (noOutside(tenantId) ? null : nationalTaxPages),
});
// 受付の端末（第56.4節）。つながらない端末の知らせと、古い登録の番号・印の片付け
const receptionDevices = new ReceptionDevices({
  store: new PostgresDeviceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, reception,
});
// 補助金・助成金の案内（第39章）。月の調べもの（毎月 1 日の 8 時を過ぎたら）と、「気になる」にした制度の締め切りの知らせ
const jgrants = new JGrantsApi();
const mockJGrants = new MockJGrants();
const subsidies = new SubsidyService({
  store: new PostgresSubsidyStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, logger: log, llmFor: (tenantId) => ai.llmFor(tenantId), 
  // 見本の会社では Web の調べものも使わない（外に読みに行かない）
  researchFor: async (tenantId) => (noOutside(tenantId) ? new MockResearchProvider() : ai.researchFor(tenantId)),
  sourceFor: (tenantId) => (noOutside(tenantId) ? mockJGrants : jgrants),
  employeesOf: async (tenantId) => {
    if (!(await repo.getTenantSettings(tenantId)).hr.enabled) return null;
    const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    return (await hrStore.listEmployees(tenantId)).filter((e) => e.category !== 'owner' && (!e.leftOn || e.leftOn >= today)).length;
  },
});
// 意思決定支援（第43章）。相談を受け持って討論を進める（裏で進め、見回りを待たせない）。推論は会社の AI の方針に従う
const decisions: DecisionService = new DecisionService({
  store: new PostgresDecisionStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, files, logger: log, llmFor: (tenantId) => ai.llmFor(tenantId), books: accounting.decisionBooks,
  // 営業の数字（第60.18.9節）。顧客管理は後で作るので、呼ばれたときに引く
  sales: { canView: (who) => decisionSales(crm, repo).canView(who), viewers: (tenantId) => decisionSales(crm, repo).viewers(tenantId), materials: (who) => decisionSales(crm, repo).materials(who) },
  // 決めたことの振り返りで読む数字と、「プロジェクトにする」（第43.20節）。後で作る部品は、呼ばれたときに引く
  numbers: decisionNumbersFrom(repo, () => ({ accounting, orders: salesDocs.deps.store, crm, inquiries: inquiryStore, inventory: inventory.store, members: members.deps.store, web: webReviewStore, projects })),
  projects: decisionProjectsFrom(() => projects, (tenantId, userId) => projects.access(tenantId, userId)),
  // 国の統計と、お題に書かれた公開のページ（第43.20.9節）
  publicData: decisionPublicDataFrom({ appId: process.env['ESTAT_APP_ID'], userAgent: crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), isMock: noOutside }),
});
const decisionRunner = new DecisionRunner(decisions, repo, { maxConcurrent: Number(process.env['DECISIONS_MAX_CONCURRENT'] ?? 3), logger: log });
// 資料（第44章）。ワーカーはドライブに置くことと、読んで整理することを裏で行う（見回りを待たせない）。会社の鍵の AI だけで読む（第44.11節）
const libraryDecks = new PostgresSlideDeckStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const libraryStore = new PostgresLibraryStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const library = new LibraryService({
  store: libraryStore,
  repo, files, drive: connector.drive, logger: log,
  ...libraryReaderFor(ai),
  contactOf: libraryContactOf(contactStore, cardsAccess(repo)),
  deckFile: async (tenantId, deckId) => (await libraryDecks.get(tenantId, deckId))?.presentationId ?? null,
  compartmentOf: async (tenantId, agentId, version) => (await hub.forTenant(tenantId)).resolve(agentId, version)?.compartment ?? null,
  // メールのやり取りの資料の中身を、聞かれたときに Gmail から読む（第44.18.2節）
  mail: connector.mail,
});
// 資料のメールの取り込み（段 2・段 6。第44.4節・第44.18節）。本人が入れた人の受信箱だけを見る。添付は推論を使わず（読むのは上の見回り）、
// やり取りは軽いモデルが 1 スレッドに 1 回読んで、載せるかを決めて要約する
const libraryMail = new LibraryMailWatch({ service: library, store: libraryStore, mail: connector.mail, repo, access: libraryAccess(repo), logger: log, patrol: googleAgent.patrol });
// 資料の OKF の書き出しと古い版の知らせ（段 3・段 4。第44.8節・第44.16節）。推論は使わない
const libraryKeeper = new LibraryKeeper({ service: library, store: libraryStore, drive: connector.drive, repo, access: libraryAccess(repo), logger: log, patrol: googleAgent.patrol });
/** コラムのサイネージの置き場。会社の曲は、画像と動画の作成の動画でも使う。 */
const columnSignageStore = new PostgresColumnSignageStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
// 画像と動画の作成（第64章）。ワーカーは秘書の業務からの頼みと、動画を描くこと、使わなくなった部品の片付けを扱う
const mediaStudioStore = new PostgresMediaStudioStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const mediaStudio = new MediaStudioService({
  design: designFor, store: mediaStudioStore,
  repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, signage: signageForMedia(signage, signageAccess(repo)),
  // 会社の曲は、コラムのナレーション付きスライドと同じ置き場から選ぶ（第64.9節）
  video: { tracks: columnSignageStore, otherVideos: columnSignageStore, ...(process.env['MODEL_TTS']?.trim() ? { ttsModel: process.env['MODEL_TTS'].trim() } : {}) },
});
// 販促物の作成（第41章）。ワーカーは掲示の期間の見張り（サイネージに流す・外すを含む）と、秘書の業務からの頼みを扱う
const printDesigns = new PrintDesignService({
  design: designFor,
  store: new PostgresPrintDesignStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  signage: signageForAnnouncements(signage),
  // お知らせの作成は後で作るので、呼ばれたときに引く（第41.18節）
  announcements: {
    access: async (tenantId, userId) => !!(await announcementsAccess(repo)(tenantId, userId)),
    draft: async (who, request) => {
      const r = await announcements.draft(who, request);
      return 'error' in r ? r : { id: r.announcement.id };
    },
  },
  inventory: {
    access: async (tenantId, userId) => !!(await inventoryAccess(repo)(tenantId, userId)),
    items: (tenantId) => inventory.store.listItems(tenantId),
  },
  // 会員の特典のポップ（第41.19.1節。会員とポイントは後で作るので、呼ばれたときに引く）
  members: {
    access: async (tenantId, userId) => !!(await membersAccess(repo)(tenantId, userId)),
    rewards: (tenantId) => members.rewards({ tenantId, userId: 'system' }),
  },
});
// 会員とポイント（第40章）。ワーカーは有効期限の失効（1 日に 1 回）と、秘書の業務からの頼みを扱う
const members = new MemberService({
  store: new PostgresMemberStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, logger: log,
  // 失効の前の知らせを用意して承認へ進め、承認の後に LINE で送る（第40.18節）
  line: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) },
  submitter: async (tenantId, userId, messageId) => {
    const def = await resolveDefinition(MEMBER_LINE_SEND.id, MEMBER_LINE_SEND.version, tenantId);
    if (!def) throw new Error('会員に LINE で知らせる業務が見つかりません');
    return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input: { messageId }, origin: 'menu', actor: { type: 'system', id: 'member-watch' } })).runId;
  },
  // 特典の期間が変わったら、サイネージの 1 枚を作り直す（第40.19節）
  signage,
});
// 知っている相手（第53.5節、Q-440）。名刺・販売の書類・返事をした問い合わせ・契約から 1 日 1 回集める
const inquiryStore = new PostgresInquiryStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const counterparts = new CounterpartService({
  store: new PostgresCounterpartStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo,
  sources: counterpartSourcesFrom({ contacts: contactStore, salesDocs: salesDocs.deps.store, inquiries: inquiryStore, contracts: contracts.deps.store }),
});
// お客様との関係（第60章）。記録の元から束ねる・本人が許したメールと予定・フォロー・AI のまとめ。記録の元は読むだけ
const crm: CrmService = new CrmService({
  closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day),
  // 商談に出てきた競合を、競合の分析の一覧に結ぶ（第60.18.9節）
  competitors: (tenantId) => competitors.names(tenantId),
  store: crmStore,
  // 配った案内（まとめてのメールとお知らせ）の効果を数えるために読む口（第60.19.4節）
  outreach: crmOutreachPortFrom({
    repo, bulkMail: bulkMailStore, announcements: announcementStore, inquiries: inquiryStore, mail: connector.mail, sourceFor: (tenantId) => connector.sourceFor(tenantId), patrol: googleAgent.patrol,
    line: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) },
    web: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox },
  }),
  // 満足度の調べ（第60.19.5節）。週に 1 回選んで承認に回す・一言を読む・低い答えへの返事を下書きさせる。送るのは承認の後
  survey: {
    store: new PostgresCrmSurveyStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), box, mail: connector.mail,
    mailbox: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox },
    appUrl: async (tenantId) => appUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''),
    submitBatch: async (tenantId, userId, batchId) => {
      const def = await resolveDefinition(CRM_SURVEY.id, CRM_SURVEY.version, tenantId);
      if (!def) throw new Error('満足度を聞く業務が見つかりません');
      return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input: { batchId }, origin: 'menu', actor: { type: 'system', id: 'crm-survey' } })).runId;
    },
    submitReply: async (tenantId, userId, followupId) => {
      const def = await resolveDefinition(CRM_FOLLOWUP_MAIL.id, CRM_FOLLOWUP_MAIL.version, tenantId);
      if (!def) throw new Error('フォローのメールの業務が見つかりません');
      return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input: { followupId }, origin: 'menu', actor: { type: 'system', id: 'crm-survey' } })).runId;
    },
  },
  // ほかの CRM からの取り込み（第60.19.2節）
  files, contacts: crmContactsPortFrom({ repo, contacts: contactStore, bulkMail: bulkMailStore, inquiries: inquiryStore }),
  pagesFor: (tenantId) => (noOutside(tenantId) ? null : new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 1_000)), repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, mail: mailStore, calendar: connector.calendar, patrol: googleAgent.patrol,
  sources: crmSourcesFrom({
    contacts: contactStore, salesDocs: salesDocs.deps.store, inquiries: inquiryStore, contracts: contracts.deps.store, reception: receptionStore, knowledge: repo,
    optedOut: (tenantId, emails) => bulkMailStore.optedOut(tenantId, emails),
  }),
});
// プロジェクト管理（第62章）。遅れの見回り・担当への聞き取り・責任者への知らせ。日付と遅れはプログラムが計算する
const projects: ProjectService = new ProjectService({
  store: new PostgresProjectStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  // 週の報告を Chat のスペースにも流す（責任者の頼みとして始め、投稿は責任者の承認の後。第62.18.2節）
  chatSubmitter: async (tenantId, ownerId, projectId) => {
    const def = await resolveDefinition(PROJECTS_WEEKLY_CHAT.id, PROJECTS_WEEKLY_CHAT.version, tenantId);
    if (!def) throw new Error('週の報告を Chat に流す業務が見つかりません');
    return (await enqueueJob(repo, { tenantId, requestedBy: ownerId, def, input: { projectId }, origin: 'menu', actor: { type: 'system', id: 'project-weekly' } })).runId;
  },
  // 本人のカレンダーへの作業の期日と節目（「入れる」と答えた人だけ。第62.18.6節）と、意思決定支援の結論の記録（第62.18.9節）
  calendar: connector.calendar,
  sourceOf: projectSourceOf({ crm, sales: { service: salesDocs, access: salesDocsAccess(repo) } }),
  decisions: projectDecisionsFrom(decisions, decisionsAccess(repo)),
  // 協力者（第62.19節）。人事の台帳（名前とメールアドレスと退職日だけ）と会社の名刺に結び、問い合わせは窓口の頼みとして始め（送るのは承認の後）、
  // 送ったスレッドの返事だけを窓口のメールボックスから読む
  staff: projectStaffFrom(hrStore, repo),
  cards: projectCardsFrom(contactStore, cardsAccess(repo)),
  partnerAsker: async (tenantId, contactId, input) => {
    const def = await resolveDefinition(PROJECTS_PARTNER_ASK.id, PROJECTS_PARTNER_ASK.version, tenantId);
    if (!def) throw new Error('協力者に問い合わせる業務が見つかりません');
    return (await enqueueJob(repo, { tenantId, requestedBy: contactId, def, input, origin: 'menu', actor: { type: 'system', id: 'project-partner' } })).runId;
  },
  mail: connector.mail,
});
// メールの窓口の入口（第54.5.2節・第54.5.3節）。社内の人の頼みで業務を始めて結果を本人に返し、社外の人には受け取りの連絡を返して業務を始める
const mailEntrance = new MailEntrance({
  store: new PostgresMailEntranceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries, checks: scheduleChecks({ repo, hub, connector }),
  openBox: (tenantId, by) => openMailbox({ repo, box, sourceFor: (t) => connector.sourceFor(t), agent: googleAgent.mailbox }, tenantId, by),
  appUrl: async (tenantId) => appUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''), counterparts, logger: log,
});
// Chat の窓口（第54.5.4節）。業務の中の結びつけ・外す道具と、結びつけていない窓口の知らせに使う（受けるのは API の Chat の受け口）
const chatEntrance = new ChatEntrance({
  store: new PostgresChatEntranceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries, checks: scheduleChecks({ repo, hub, connector }), logger: log,
});
// Web のフォーム（第54.5.5節）。業務の中の公開・止める道具と、公開していないフォームの知らせ・記録の掃除に使う（受けるのは API の公開のページ）
const formEntrance = new FormEntrance({
  store: new PostgresFormEntranceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries, checks: scheduleChecks({ repo, hub, connector }),
  appUrl: async (tenantId) => appUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''), logger: log,
});
// サイトのチャット（第51章）。ワーカーは 1 年を過ぎた会話と前の版を消し、週に 1 回履歴から QA の案を作る（答えるのは API の公開の口）。
// 承認の後の秘書の道具（案内の文をサイトから下書きする）もここで動くので、API と同じサイトを読む口を渡す（第51.13.1節）
const siteChat = new SiteChatService({
  store: new PostgresSiteChatStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, llm: (tenantId) => ai.llmFor(tenantId), logger: log,
  siteReader: siteChatReaderFrom({
    userAgent: crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), isMock: (tenantId) => connector.sourceFor(tenantId) === 'mock',
  }),
});
// 拡張機能の会社ごとの設定（第54.7.1節）。業務に値を渡し、設定の道具に使う。必須が空の拡張機能を管理者に知らせる
const extensionSettings = new ExtensionSettings({ repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries });
// コミュニティの配布元（第54.7.2節）。秘書が探す道具と、目録から下げたものを切るのに使う
const communityCatalog = new CommunityCatalog({ source: process.env['M2O_COMMUNITY_CATALOG'] });
// 外からの呼び出し（第54.5.6節）。業務の中の URL を作る・止める道具と、URL を作っていない入口の知らせ・記録の掃除に使う（受けるのは API）
const callEntrance = new CallEntrance({
  store: new PostgresCallEntranceStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, entries: async (tenantId) => (await hub.forTenant(tenantId)).entries, checks: scheduleChecks({ repo, hub, connector }),
  appUrl: async (tenantId) => appUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''), logger: log,
});
const inquiries = new InquiryService({
  store: inquiryStore, repo, llmFor: (tenantId) => ai.llmFor(tenantId), contacts: contactBookFrom(contactStore, cardsAccess(repo)), logger: log,
  // 窓口のアカウント（第33.18節）。見本の会社では見本の箱
  mailbox: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox },
  // LINE 公式アカウント（第33.19節）。承認の後に返事を送るのに使う
  line: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) },
  // 休業中に届いた問い合わせに「〇日から順にお返事します」の下書きを用意する（第35.7節）
  closureOn: (tenantId, day) => announcementStore.closureOn(tenantId, day),
  // 外部のアプリからの配信の停止の返信と送れなかった知らせは、問い合わせにしない（第13.4.4節）
  skipMail: (tenantId, m, address) => deliveries.mailKind(tenantId, m, address), patrol: googleAgent.patrol,
  // 利用者の受信トレイに届いた問い合わせのメールを、本人が開く（第9.5.1.1.4節 ①）
  inboxMail: connector.mail, entrance: mailEntrance,
  // よくある質問の材料に、サイトのチャットの質問を足す（第51.13.1節）
  chatQuestions: async (tenantId, since) => (await siteChat.questions(tenantId, new Date(since), new Date())).questions.map((q) => q.question),
  // 返事の下書きに、顧客管理の記録を渡す（書く人が見られるお客様だけ。第60.18.5節）
  customerContext: (who, inquiryId, from) => crm.replyContext(who, inquiryId, from),
});
const inquiryWatch = new InquiryWatch({ store: inquiryStore, repo, logger: log });
// 競合の分析（内蔵の拡張。仕様書 第36章）。受け付けた探す・読む作業を 1 つずつ行う（相手のサイトは間を空けて 1 本ずつ読む）
const competitorStore = new PostgresCompetitorStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const competitors: CompetitorService = new CompetitorService({
  store: competitorStore, repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), placesKeyFor: async (tenantId) => (await ai.geminiFor(tenantId)).apiKey,
  sourceFor: (tenantId) => (noOutside(tenantId) ? 'mock' : 'google'), externalAllowed: async (tenantId) => !isLocalPolicy(await ai.policyFor(tenantId)),
  userAgent: crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), logger: log,
  // 問い合わせの「どこで知ったか」（競合の名前が出た件数だけをレポートに添える。第36.20節）
  inquirySources: async (tenantId, since) => ((await repo.getTenantSettings(tenantId)).inquiries.enabled
    ? (await inquiryStore.list(tenantId, { status: 'all', since, limit: 500 })).map((i) => i.source) : []),
  // 商談に出てきた競合を候補にし、動いた競合とぶつかっている商談の担当に知らせる（第60.18.9節）
  deals: { rivals: (t) => crm.rivalNames(t), link: (t, name, id) => crm.linkRival(t, name, id), with: (t, ids) => crm.competitorDeals(t, ids) },
});
// 販売品の相場と競合の比較の月の見回り（第29.24節）。競合の分析のサイトの事実も出典に使う
const inventoryMarket = new InventoryMarketService({
  inventory, repo, store: new PostgresMarketStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  research: (tenantId) => ai.researchFor(tenantId), llm: (tenantId) => ai.llmFor(tenantId), competitorFacts: competitorPriceFacts(competitorStore, repo),
});

const competitorWatch = new CompetitorWatch({ service: competitors, store: competitorStore, repo, logger: log });
// Webの分析（内蔵の拡張。仕様書 第34章）。毎月 3 日の 8 時（日本時間）を過ぎたら、先月の便りを 1 回だけ作る
const webReviewStore = new PostgresWebReviewStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
const webReview: WebReviewService = new WebReviewService({
  store: webReviewStore,
  repo, data: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox }, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  // 公開されたコラムの数字を読む（段 2。第34.19節）
  columns: webReviewColumnsFrom({ store: columns.store, repo, box }),
  // 問い合わせの件数と競合の動きの数（段 3・第36.21節。件数と数だけ）
  inquiries: inquiryCountsFrom({ store: inquiryStore, repo }),
  competitors: competitorLinksFrom({ store: competitorStore, repo }),
  closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day),
});
// 効果のレポート（仕様書 第6.7.13節）。毎月 1 日の 7 時（日本時間）を過ぎたら、先月の分を 1 回だけ作って管理者に知らせる
const effect = new EffectService({
  store: new PostgresEffectStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  agentsFor: async (tenantId) => { const v = await hub.forTenant(tenantId); return { usable: v.agents, all: v.allAgents }; },
});
// お知らせの作成（内蔵の拡張。仕様書 第35章）。承認の後に出し、予約の時刻と期間の後を見回る
const announcements = new AnnouncementService({
  design: designFor,
  store: announcementStore,
  repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  // MCP でつないだサイトに入れるときは、そのサイトの業務に頼む（仕様書 第47.6節）
  handOffToSite: siteHandOff(repo, async (tenantId) => (await hub.forTenant(tenantId)).agents),
  // 入れるサイトは本人ごと（仕様書 第47.6節）
  siteOf: (tenantId, userId) => outputSiteOf({ repo, tenantView: (t) => hub.forTenant(t) }, tenantId, userId),
  line: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) },
  signage: signageForAnnouncements(signage),
  // メール（名刺管理のまとめてのメール。段 2。第35.18節）
  mail: announcementMailFrom({
    bulk: bulkMail, contacts: contactStore, cardsAccess: cardsAccess(repo), mailbox: { repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId), agent: googleAgent.mailbox },
    inquiries: async (tenantId) => ((await repo.getTenantSettings(tenantId)).inquiries.enabled ? inquiryStore : null),
  }),
  submitter: async (tenantId, userId, announcementId) => {
    const def = await resolveDefinition(ANNOUNCEMENT_PUBLISH.id, ANNOUNCEMENT_PUBLISH.version, tenantId);
    if (!def) throw new Error('お知らせを出す業務が見つかりません');
    return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input: { announcementId }, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
  },
});
// サイトの更新（内蔵の拡張。仕様書 第45章）。直し案を作って承認へ進め、承認の後に WordPress に入れる
const siteUpdates = new SiteUpdateService({
  design: designFor,
  store: new PostgresSiteEditStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  users: new PostgresWordPressUserStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, box, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  // 画像（第45.18.2節）: 渡した画像と用意した画像はファイルに持ち、資料の画像を探し、挿絵はコラムのカバーと同じ月の上限に数える
  files,
  library: { findImages: (who, q) => library.findImages(who, q), imageBytes: (who, id) => library.imageBytes(who, id) },
  aiUsage: (tenantId) => columns.aiUsage(tenantId),
  submitter: async (tenantId, userId, editId) => {
    const def = await resolveDefinition(SITE_UPDATE_APPLY.id, SITE_UPDATE_APPLY.version, tenantId);
    if (!def) throw new Error('サイトに入れる業務が見つかりません');
    return (await enqueueJob(repo, { tenantId, requestedBy: userId, def, input: { editId }, origin: 'menu', actor: { type: 'user', id: userId } })).runId;
  },
  runStatus: async (tenantId, runId) => (await repo.getRun(tenantId, runId))?.status ?? null,
});
// 退職した人の利用を退職日の翌日に止め、止めてから 30 日で本人の記憶を消す（第11.14.1節、ADR-0237）
const leftPeople = new LeftPeople({
  repo, logger: log,
  stopRuns: (tenantId, userId, now) => revocation.stopUserRuns(tenantId, userId, 'user-suspended', now),
  purgeGoogle: (tenantId, userId, now) => retention.purgeUser(tenantId, userId, now),
  disconnectAgent: (tenantId, userId) => googleAgent.service.disconnect(tenantId, userId),
  purgeLibrary: (tenantId, userId) => library.purgeOwner(tenantId, userId),
  removeWordPress: (tenantId, userId) => siteUpdates.removeWordPressUser(tenantId, userId),
  hr: new HrService({ store: hrStore, repo }),
  store: new PostgresPersonalDataStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
});
// コラムのテーマ案・予定表と先回り・予約から入れる（第32.18.4節）。材料はほかの拡張から（使っていなければ空）
const columnPlanner = new ColumnPlanner({
  service: columns, store: columns.store, repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  // テーマ案のニュースと制度の変更（第32.18.7節）
  researchFor: (tenantId) => ai.researchFor(tenantId),
  materials: columnMaterialsFrom({ repo, webReview, competitorStore, inquiries }),
});
// サイネージ用の画像を後ろで作り、期間の過ぎた組を外す（第32.18.6節）
const columnSignage = new ColumnSignageService({
  store: columnSignageStore, otherVideos: mediaStudioStore,
  columns: columns.store, repo, files, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  signage: signageForColumns(signage),
  ...(process.env['MODEL_TTS']?.trim() ? { ttsModel: process.env['MODEL_TTS'].trim() } : {}),
});
// 画面の報告の書き出し（仕様書 第52章）。秘書の付属の業務「報告の書き出し」が使う（画面からの書き出しは API が行う）
const reportExportSources: ExportSourceDeps = {
  repo, effect,
  competitors: { service: competitors, access: competitorsAccess(repo) },
  subsidies: { service: subsidies, access: subsidiesAccess(repo) },
  decisions: { service: decisions, access: decisionsAccess(repo) },
  webReview: { service: webReview, access: webReviewAccess(repo) },
  contracts: { service: contracts, access: contractsAccess(repo) },
  inquiries: { service: inquiries, access: inquiriesAccess(repo) },
  reservations: { service: reservations, access: reservationsAccess(repo) },
  projects: { service: projects, access: (tenantId, userId) => projects.access(tenantId, userId) },
  crm,
};
const reportExports = new ReportExportService({
  repo, connector, resolve: exportSources(reportExportSources),
  store: new PostgresReportExportStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  appOrigin: async (tenantId) => appUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''),
  // 会社の見た目の主の色で、書き出す報告に色を付ける（第52.3.1節）
  design: async (tenantId) => (await companyDesign.current(tenantId))?.tokens.colors ?? null,
});
// 会社の決まりづくり（仕様書 第63章）。秘書の業務が下書きを進め、アカウントの無い従業員へのメールを承認の後に送る
// 制度の変更の知らせ（仕様書 第59.12.7節）。運営者が知らせた文から、会社に関わるものを届ける。どの会社に届いたかは運営に返さない
const lawPage = officialPageReader(new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 1_000));
const lawBulletins = new LawBulletinService({
  repo, store: new PostgresLawNoticeStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), posts: () => taxSide.lawBulletins(), selfMade: deploymentFromEnv(process.env) === 'onsite',
  // まだ対応していない制度の変更（第59.7.1節）。使う機能の画面に出す
  gaps: new LawGaps({ rows: () => taxSide.lawGaps(), book: lawLive.book, taxRates: () => taxSide.taxRates(), cloud: deploymentFromEnv(process.env) === 'cloud', logger: log }),
  facts: lawFactsFrom({ repo, inventory: inventory.store, hr: hrStore, payroll: payrollStore }), logger: log, skip: isDemoTenantId,
  page: (tenantId) => (noOutside(tenantId) ? null : lawPage),
});
const companyRules = new CompanyRuleService({
  store: new PostgresCompanyRuleStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'),
  repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
  people: (tenantId) => projectStaffFrom(hrStore, repo).list(tenantId), hr: ruleHrFactsFrom(hrStore, repo), hrDiffs: ruleHrDiffsFrom(repo), overtimeUntil: overtimeUntilFrom(attendance.deps.store),
  terms: ruleTermsFrom(hrStore, repo), expenseDrifts: ruleExpenseDriftsFrom(expenses.deps.store, repo), extensionRules: extensionRulesFrom(hub),
  expensesOn: async (tenantId) => (await repo.getTenantSettings(tenantId)).expenses.enabled,
});
const engine = new RunEngine({
  // ブリーフの天気（気象庁の公開の予報。渡すのは区域の番号だけ。第9.5.5.1.3節）
  weather: new JmaWeather(), overseasWeather: new OverseasWeather({ version: appVersion(), contactUrl: process.env['CRAWLER_CONTACT_URL'] }),
  repo, llm, registry, connector, files, resolveDefinition, isAvailable, googleQuestions: googleAgent.questions,
  definitionOrigin: async (tenantId: string, agentId: string) => (await hub.forTenant(tenantId)).entryOf(agentId)?.origin ?? null,
  logger: log, research, notices, memos, extensionTables, extensionBuilder, mailEntrance, chatEntrance, formEntrance, callEntrance, extensionSettings, communityCatalog, counterparts,
  // お知らせで出した休業の期間（予定の候補で休業日を避ける。第35.7節）
  closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day),
  cards: { store: contactStore, service: cards, access: cardsAccess(repo), bulk: bulkMail, google: googleContacts },
  inventory: { service: inventory, bookings: inventoryBookings, market: inventoryMarket, events: inventoryEvents, access: inventoryAccess(repo) },
  hr: { calendar: laborCalendar, access: hrAccess(repo) },
  columns: { service: columns, access: webColumnsAccess(repo), planner: columnPlanner, signage: columnSignage },
  inquiries: { service: inquiries, access: inquiriesAccess(repo) },
  competitors: { service: competitors, access: competitorsAccess(repo) },
  announcements: { service: announcements, access: announcementsAccess(repo) },
  siteUpdates: { service: siteUpdates, access: siteUpdatesAccess(repo) },
  reception: { service: reception },
  expenses: { service: expenses },
  accounting: { service: accounting },
  crm: { service: crm },
  projects: { service: projects },
  companyRules: { service: companyRules },
  lawBulletins: { service: lawBulletins },
  companyDesign,
  siteChat,
  reportExport: { service: reportExports, catalog: exportCatalog(reportExportSources) },
  webReview: { service: webReview, access: webReviewAccess(repo) },
  contracts: { service: contracts, access: contractsAccess(repo) },
  salesDocs: { service: salesDocs, access: salesDocsAccess(repo) },
  taxTable,
  subsidies: { service: subsidies, access: subsidiesAccess(repo) },
  decisions: { service: decisions, access: decisionsAccess(repo) },
  library: { service: library, access: libraryAccess(repo) },
  mail: { store: mailStore, freshen: (o) => mailWatch.freshen(o) },
  members: { service: members, access: membersAccess(repo) },
  printDesigns: { service: printDesigns, access: printDesignsAccess(repo) },
  mediaStudio: { service: mediaStudio, access: mediaStudioAccess(repo) },
  // 日程調整で会議と一緒に会議室を取る（第37.18節）
  reservations: { service: reservations, access: reservationsAccess(repo) },
  // 外部のアプリからの配信（第13.4.4節）。承認の後の「送る」の段が使う
  deliveries: { service: deliveries },
  // 作ったスライドを覚え、直す・共有する（第9.4.2節「作ったスライドの扱い」）
  slideDecks: new SlideDeckService({
    store: new PostgresSlideDeckStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, connector,
  }),
  // Google スライドのテーマ（第9.4.2節「Google スライドのテーマを使う」）
  slideThemes: new SlideThemeService({
    store: new PostgresSlideThemeStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), connector,
  }),
  // スライドの画像を使い捨ての URL で Google に渡す（クラウドの形で、会社のアドレスが Google から読めるときだけ。
  // ローカルの形と開発（lvh.me など）は、本人のドライブで一時的に共有する。第9.4.2節「段 2」）
  ...(deploymentFromEnv(process.env) === 'cloud' && isPublicImageBase(appUrl('tenant')) ? {
    publishSlideImage: async (tenantId: string, bytes: Uint8Array, mimeType: string) =>
      slideImageHost.publish(tenantId, appUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''), bytes, mimeType),
  } : {}),
  llmFor: (tenantId) => ai.llmFor(tenantId), researchFor: (tenantId) => ai.researchFor(tenantId),
  // 業務ごとの AI（ローカル・外部）と、社外の接続に送ってよいか（第16.3.7.1節）
  llmForRun: (tenantId, def, registry, previous) => ai.llmForRun(tenantId, def, registry, previous),
  // まだ始まっていない実行は、AI の利用の上限に当たっていれば始めない（第6.6.2節）
  aiGuard: async (tenantId, userId) => (await aiMeter.check(tenantId, userId)).blocked?.message ?? null,
  connectionBlocked: (tenantId, connectionId) => ai.connectionBlocked(tenantId, connectionId),
  registryFor: async (tenantId) => (await hub.forTenant(tenantId)).registry,
  fillMissingArgs: (tenantId, toolNames) => hub.fillMissingArgs(tenantId, toolNames),
  // 止めた実行に後から書き込まれた中身も消す（仕様書 第6.5.2.1節）
  onCancelled: async (run) => { await retention.purgeRun(run, 'disconnect', new Date()); },
  // 業務から業務へ頼んだとき（コラム・お知らせ → MCP のサイト）、子の結果を親に返す（仕様書 第48.8節）
  onFinished: (run, outcome, reason) => siteChildFinished(repo, run, outcome, reason, { columns, announcements }),
});
// 動かない理由の判定は、管理者の「実行の一覧」の定時実行の登録と同じもの（仕様書 第6.6.8.2節）。
// 本物の Google の接続口の会社で接続の無い人・止めたツール・未接続のサービス（Slack など）の定時実行は飛ばす
// 「会社の営業日」の定時実行（朝のブリーフの既定）は、営業しない曜日・祝日・お知らせで出した休業の期間には動かさない（第 0.243.0 版）
const scheduler = new Scheduler({
  ...scheduleChecks({ repo, hub, connector }), logger: log,
  businessDay: businessDayChecker({ repo, closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day) }),
});

// 秘書の先回り（会議の直前の準備・前日の移動の知らせ。仕様書 第10.12節）。本人が使える業務だけを使う（利用範囲。第16.7節）
const proactive = new ProactiveWatcher({
  repo, connector, logger: log, patrol: googleAgent.patrol,
  agentsFor: async (tenantId, userId) => {
    const view = await hub.forTenant(tenantId);
    const [settings, groups, compartments] = await Promise.all([
      repo.getTenantSettings(tenantId), repo.listUserGroupIds(tenantId, userId), repo.listUserCompartments(tenantId, userId),
    ]);
    return view.agents.filter((def) => canRunAgent(settings.access, def, userId, groups, compartments));
  },
});

// 通知の控えの送信口（第6.5.5.2.1節）。見本の接続口を使う会社（開発）は見本、ほかは会社の Chat アプリ
const notifier = new NotificationDelivery({
  repo, logger: log,
  sender: new RoutingNotificationSender((tenantId) => connector.sourceFor(tenantId) === 'mock', new MockNotificationSender(log), new GoogleChatAppSender({ repo, box })),
  // 受付の知らせだけは、会社がつないでいれば Slack の本人にも送る（第56.31.1節）
  slack: new SlackReceptionNotifier({ repo, box, sourceFor: (tenantId) => connector.sourceFor(tenantId) }),
  linkFor: (tenant) => appUrl(tenant.subdomain),
  // 会社の営業日でない日は、休みの日に送らない人へ送らない（仕様書 第10.16.5節）
  businessDay: businessDayChecker({ repo, closedOn: (tenantId, day) => announcementStore.closedOn(tenantId, day) }),
});

// 会話ログ（逐語）の入れ替え。4 週を過ぎたものを消す（仕様書 第11.9.6節）
// ファイルの実体も消す（仕様書 第10.10.5節）
const conversations = new ConversationRotation({ repo, files, logger: log });
// 対話からの学習。前日の会話から、その日の要約と記憶の候補を作る（仕様書 第11.5.2節）
const learning = new MemoryLearning({ repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log });
// 秘書の受け手（指揮者）。業務と秘書のイベントを受け、その場で学ぶ（仕様書 第10.13節、ADR-0039）
// 秘書の分身（段取り役）。段取りを立て、本人として業務を起こし、返事を集めて報告する（仕様書 第10.14節、ADR-0040）
const planAgentsFor = async (tenantId: string, userId: string) => {
  const view = await hub.forTenant(tenantId);
  const [settings, groups, compartments] = await Promise.all([
    repo.getTenantSettings(tenantId), repo.listUserGroupIds(tenantId, userId), repo.listUserCompartments(tenantId, userId),
  ]);
  // 本人が使える業務だけ（利用範囲・無効にした業務・権限区画。不変則 I-9）
  return view.agents.filter((def) => !settings.agents.disabled.includes(def.id) && canRunAgent(settings.access, def, userId, groups, compartments));
};
// 会議が終わったら、主催した人の議事録を作り始める（仕様書 第9.5.2.1節、ADR-0081）。本人が使える議事録の業務があるときだけ
const autoMinutes = new AutoMinutes({
  repo, connector,
  agentFor: async (tenantId, userId) => (await planAgentsFor(tenantId, userId)).find((d) => d.id === MINUTES_AGENT_ID) ?? null,
  patrol: googleAgent.patrol,
});
// 社外との日程調整の返事の見張り（第9.5.3.1節）。返事で候補が選ばれたら、本人の依頼として招待の業務を始める
const scheduleReplies = new ScheduleReplyWatcher({
  repo, connector, patrol: googleAgent.patrol, llmFor: (tenantId) => ai.llmFor(tenantId).catch(() => null),
  agentFor: async (tenantId, userId) => (await planAgentsFor(tenantId, userId)).find((d) => d.id === SCHEDULING_CONFIRM_AGENT_ID) ?? null,
});
const plans = new PlanRunner({
  repo, logger: log, llmFor: (tenantId) => ai.llmFor(tenantId), agentsFor: planAgentsFor,
  enqueue: async (tenantId, userId, def, input, planStepId) => {
    const view = await hub.forTenant(tenantId);
    if (!view.isAvailable(def.id)) return null;
    const { runId } = await enqueueJob(repo, {
      tenantId, requestedBy: userId, def, input, origin: 'secretary',
      actor: { type: 'system', id: 'secretary-plan' }, ...(planStepId ? { planStepId } : {}),
      // 段取りの段は、本人が秘書に頼んだ流れの一部（承認は流れの中で判断する。仕様書 第47.5節）
      startedBy: 'user',
    });
    return runId;
  },
});
// 秘書が答えられなかった問い（第11.13.6節）。週 1 回（月曜の 8 時を過ぎてから）探し直して管理者に知らせる
const knowledgeGaps = new KnowledgeGaps({ store: new PostgresKnowledgeGapStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office'), repo, logger: log });
const conductor = new SecretaryConductor({
  repo, learning, plans, logger: log,
  // 社内ナレッジ Q&A が答えられなかった問い（第11.13.6節）
  knowledgeGap: (tenantId, question, source) => knowledgeGaps.record(tenantId, question, source),
  // 新しい答えが出たら、同じ質問の前の答えを消す（第9.5.4節、ADR-0219）
  tidyQa: (tenantId, userId) => tidyQaHistory(repo, files, tenantId, { userId }),
  // 業務の名前と権限区画を引く（本人が直接使った業務からも学ぶ。ADR-0038）
  agentsFor: async (tenantId) => (await hub.forTenant(tenantId)).allAgents,
});
/** 処理済みのイベントを残す日数。 */
const AGENT_EVENT_KEEP_DAYS = 7;

/** メールの署名を見る見回りの間隔（第27.6.1節。1 時間ごと）。 */
const SIGNATURE_INTERVAL_MS = Number(process.env['SIGNATURE_INTERVAL_MS'] ?? 3_600_000);
let lastSignatureCheck = 0;
// 直された名刺を Google の連絡先に写す見回りの間隔（第27.15節）。既定は 10 分
const GOOGLE_CONTACTS_INTERVAL_MS = Number(process.env['GOOGLE_CONTACTS_INTERVAL_MS'] ?? 600_000);
let lastGoogleContactsSync = 0;
// 知識の節の埋め込みを作る見回りの間隔（第11.7.6.1節）。既定は 30 秒（1 回に 32 節まで）
const KNOWLEDGE_EMBED_INTERVAL_MS = Number(process.env['KNOWLEDGE_EMBED_INTERVAL_MS'] ?? 30_000);
let lastKnowledgeEmbed = 0;
/** 期限を過ぎた名刺（ごみ箱に 30 日・読み取れなかったもの 4 週）を消す見回りの間隔。 */
const CARD_PURGE_INTERVAL_MS = Number(process.env['CARD_PURGE_INTERVAL_MS'] ?? 3_600_000);
let lastCardPurge = 0;
/** 退職した人の利用を止め、30 日後に本人の記憶を消す見回りの間隔（第11.14.1節。毎時）。 */
const LEFT_PEOPLE_INTERVAL_MS = Number(process.env['LEFT_PEOPLE_INTERVAL_MS'] ?? 3_600_000);
let lastLeftPeople = 0;
/** 期限の来た体験版の会社を消す見回りの間隔（第23.3.2節「期限」。毎時。期限から 24 時間以内に消す）。 */
const DEMO_PURGE_INTERVAL_MS = 3_600_000;
/** 解約から 90 日を過ぎた会社を消す見回りの間隔（第23.3.3節。毎日）。 */
const CLOSING_PURGE_INTERVAL_MS = 86_400_000;
let lastDemoPurge = 0;
let lastClosingPurge = 0;
/** 不正の兆しの見回りの間隔（第16.8.3節。重さ高は見つけたらすぐ知らせるため 5 分ごと）。 */
const SECURITY_INTERVAL_MS = Number(process.env['SECURITY_INTERVAL_MS'] ?? 5 * 60_000);
let lastSecurityCheck = 0;
/** 不正の兆しの、前の日の数のまとめを送った日（日本時間）。 */
let securityDigestOn = '';
/** 在庫の毎朝の見直しを始める時刻（日本時間の時。仕様書 第29.14節）。朝のブリーフ（7:30）より前に知らせる。 */
const INVENTORY_WATCH_HOUR = Number(process.env['INVENTORY_WATCH_HOUR'] ?? 7);
/** 在庫の毎朝の見直しを済ませた日（日本時間）。1 日 1 回にする。 */
let inventoryWatchedOn = '';
/** Web への公開を作り直した日本時間の日付（日付が変わったら、使用期限を過ぎた数を外すために作り直す。第29.12.1節）。 */
let publicationRefreshedOn = '';
/** 有給の毎朝の見回りをした日（在庫と同じ時刻を過ぎたら 1 日 1 回）。 */
let leaveWatchedOn = '';

const POLL_INTERVAL_MS = 1000;
/** 定時実行の見回り間隔。分単位の指定に対して十分に短くする。 */
const SCHEDULE_INTERVAL_MS = Number(process.env['SCHEDULE_INTERVAL_MS'] ?? 15_000);
/** 通知の控えの見回り間隔。通知しない時間帯が明けたときの遅れを、この間隔に収める。 */
const NOTIFY_INTERVAL_MS = Number(process.env['NOTIFY_INTERVAL_MS'] ?? 10_000);
/** 秘書の先回りの見回り間隔（仕様書 第10.12節）。会議の準備を起こす窓（40 分）より短くする。 */
const PROACTIVE_INTERVAL_MS = Number(process.env['PROACTIVE_INTERVAL_MS'] ?? 600_000);
/** 会話ログの入れ替えの間隔。1 日 1 回で足りる（開発では確かめやすいよう短くできる）。 */
const CONVERSATION_INTERVAL_MS = Number(process.env['CONVERSATION_INTERVAL_MS'] ?? 24 * 3_600_000);
/** 保持期間の見回り間隔。本番は 10 分、開発は確かめやすいよう 15 秒。 */
const RETENTION_INTERVAL_MS = Number(
  process.env['RETENTION_INTERVAL_MS'] ?? (process.env['NODE_ENV'] === 'production' ? 600_000 : 15_000),
);
/** 進めている実行に生きている印を付ける間隔（仕様書 第9.3節）。 */
const RUN_HEARTBEAT_MS = 30_000;
/** 印がこれより古い `running` の実行は、ワーカーが途中で止まったものとみなす。 */
const RUN_STALE_MS = 180_000;
/** 止まった実行を見回る間隔。 */
const RUN_RECOVERY_INTERVAL_MS = 60_000;
/** 止まった実行をやり直す回数の上限。超えたら失敗にする（同じ段で毎回落ちる実行を回し続けない）。 */
const RUN_RECOVERIES = 2;
let running = true;
let lastScheduleCheck = 0;
let lastRunRecoveryCheck = 0;
/** システムログの入れ替えと日ごとの値を見る間隔（ミリ秒。第16.10.2節）。 */
const SYSTEM_LOG_CARE_MS = 10 * 60_000;
let lastSystemLogCare = 0;
/** 証拠保全を待っているか見る間隔（ミリ秒）。 */
const EVIDENCE_CHECK_MS = 30_000;
let lastEvidenceCheck = 0;
let evidenceBusy = false;
/** 残った録音を消す見回りの間隔（ミリ秒。第9.4.5節）。 */
const RECORDING_SWEEP_MS = 10 * 60_000;
let lastRecordingSweep = 0;
/** 権限区画を持つ前の承認を埋めたか（起動のあと一度だけ行う）。 */
let approvalCompartmentsFilled = false;
let lastRetentionCheck = 0;
let lastNotifyCheck = 0;
let lastConversationCheck = 0;
let lastProactiveCheck = 0;
/** サイネージの見回りの間隔（つながらない画面の知らせ。第31.5.1節）。 */
const SIGNAGE_INTERVAL_MS = Number(process.env['SIGNAGE_INTERVAL_MS'] ?? 60_000);
// 外部のアプリからの配信（第13.4.4節）。送る・結果を返すのは 5 秒ごと、窓口のアカウントの停止の返信と送れなかった知らせを読むのは 5 分ごと
const DELIVERY_INTERVAL_MS = Number(process.env['DELIVERY_INTERVAL_MS'] ?? 5_000);
const DELIVERY_MAIL_INTERVAL_MS = Number(process.env['DELIVERY_MAIL_INTERVAL_MS'] ?? 5 * 60_000);
let lastDeliveryCheck = 0;
let lastDeliveryMailCheck = 0;
let lastSignageCheck = 0;
/** 問い合わせの見張りの間隔（期限の知らせ・手つかずの知らせ・原文の片付け。第33.7節）。 */
const INQUIRY_INTERVAL_MS = Number(process.env['INQUIRY_INTERVAL_MS'] ?? 900_000);
let lastInquiryCheck = 0;
/** 問い合わせの窓口のアカウントのメールを読む間隔（第33.18節）。 */
const INQUIRY_MAIL_INTERVAL_MS = Number(process.env['INQUIRY_MAIL_INTERVAL_MS'] ?? 300_000);
let lastInquiryMailCheck = 0;
/** 競合の分析の作業を見る間隔（第36.18節）。 */
const COMPETITOR_INTERVAL_MS = Number(process.env['COMPETITOR_INTERVAL_MS'] ?? 10_000);
let lastCompetitorCheck = 0;
/** お知らせの予約と期間の後を見回る間隔（第35.17節）。 */
const ANNOUNCEMENT_INTERVAL_MS = Number(process.env['ANNOUNCEMENT_INTERVAL_MS'] ?? 60_000);
let lastAnnouncementCheck = 0;
/** 契約の期限を見張る間隔（第38.6節。既定は 1 時間。知らせは期限ごとに 1 回だけ）。 */
const CONTRACT_INTERVAL_MS = Number(process.env['CONTRACT_INTERVAL_MS'] ?? 3_600_000);
let lastContractCheck = 0;
// 販売の書類と受注の見回り（第42.13節）。メールは 15 分ごと、朝の見回りは 5 分ごとに確かめて 7 時を過ぎたら日に 1 回
const SALES_MAIL_INTERVAL_MS = Number(process.env['SALES_MAIL_INTERVAL_MS'] ?? 15 * 60_000);
const SALES_MORNING_INTERVAL_MS = 5 * 60_000;
let lastSalesMail = 0;
let lastSalesMorning = 0;
// メールの見回り（第9.5.1.1節）。15 分ごとに 1 人ずつ新しいメールを見る（見本の会社は API のプロセスが見る）
const MAIL_POLL_MS = Number(process.env['MAIL_POLL_MS'] ?? 60_000);
let lastMailPoll = 0;
let mailBusy = false;
const mailWatch = new MailWatch({
  patrol: googleAgent.patrol,
  // 本人が頼んだ宛先に届いたものを、会社の問い合わせに残す（第9.5.1.1.4節 ①）
  filing: new MailFiling({ repo, store: mailStore, mail: connector.mail, inquiries }),
  store: mailStore, repo, mail: connector.mail, llmFor: (tenantId) => ai.llmFor(tenantId), isMock: (tenantId) => connector.sourceFor(tenantId) === 'mock', logger: log,
});
const salesWatch = new SalesDocWatch({
  service: salesDocs, store: salesDocs.deps.store, repo, mail: connector.mail, patrol: googleAgent.patrol, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log,
});
/** 終わって 1 年を過ぎた予約を消す間隔（第37.11節。1 日に 1 回で足りる）。 */
const RESERVATION_PURGE_INTERVAL_MS = 86_400_000;
let lastReservationPurge = 0;
/** つないだ Google の会議室の、返事を待っている予約を見る間隔。1 時間に 1 度は、これからの予約をすべて見直す（仕様書 第37.19.3節）。 */
const ROOM_FOLLOW_INTERVAL_MS = 600_000;
const ROOM_FOLLOW_ALL_MS = 3_600_000;
let lastRoomFollow = 0;
let lastRoomFollowAll = 0;
/** 補助金・助成金の月の調べものと締め切りの知らせを見る間隔（第39.7節。既定は 1 時間）。 */
const SUBSIDY_INTERVAL_MS = Number(process.env['SUBSIDY_INTERVAL_MS'] ?? 3_600_000);
let lastSubsidyCheck = 0;
/** 資料を裏で置いて読む間隔（第44.11節）。 */
const LIBRARY_POLL_MS = Number(process.env['LIBRARY_POLL_MS'] ?? 20_000);
let lastLibraryPoll = 0;
let libraryBusy = false;
/** ほかの CRM からの取り込みを見る間隔（第60.19.2節）。 */
const CRM_IMPORT_POLL_MS = Number(process.env['CRM_IMPORT_POLL_MS'] ?? 5_000);
let lastCrmImportPoll = 0;
let crmImportBusy = false;
/** 作るのを待っている動画を見る間隔（第64.13節）。 */
const MEDIA_VIDEO_POLL_MS = Number(process.env['MEDIA_VIDEO_POLL_MS'] ?? 5_000);
let lastMediaVideoPoll = 0;
let mediaVideoBusy = false;
/** 資料のメールの添付を見る間隔（第44.4節。新しいメールは 15 分ごと、過去のメールはこの間隔で少しずつ進める）。 */
const LIBRARY_MAIL_POLL_MS = Number(process.env['LIBRARY_MAIL_POLL_MS'] ?? 60_000);
let lastLibraryMailPoll = 0;
let libraryMailBusy = false;
/** 意思決定支援の、動かす必要のある相談を見る間隔（第43.11.2節。始めてすぐ動き出すように短くする）。 */
const DECISION_POLL_MS = Number(process.env['DECISIONS_POLL_MS'] ?? 2000);
let lastDecisionPoll = 0;
/** ゴミ箱に入れて 30 日を過ぎた相談を消す間隔（第43.9節。1 日に 1 回で足りる）。 */
const DECISION_PURGE_INTERVAL_MS = 86_400_000;
let lastDecisionPurge = 0;
/** 決めたことの見張りと振り返りの間隔。 */
const DECISION_PATROL_INTERVAL_MS = Number(process.env['DECISIONS_PATROL_MS'] ?? 3_600_000);
let lastDecisionPatrol = 0;
let decisionPatrol: Promise<void> | null = null;
/** サイトの直しの、90 日を過ぎた直す前と後の本文を消す間隔（第45.8節。1 日に 1 回で足りる）。 */
const SITE_EDIT_PURGE_INTERVAL_MS = 86_400_000;
let lastSiteEditPurge = 0;
/** 承認待ちのサイトのコメントの見回り（1 時間ごと。第45.18.3節）。 */
const SITE_COMMENT_WATCH_MS = 3_600_000;
let lastSiteCommentWatch = 0;
/** 返事の無い受付の見回り（第56.9節。2 分で代わりの人に知らせるので、短い間隔で見る）。 */
const RECEPTION_SWEEP_INTERVAL_MS = Number(process.env['RECEPTION_SWEEP_INTERVAL_MS'] ?? 20_000);
let lastReceptionSweep = 0;
/** カレンダーの予定から来訪の予定の候補を作る間隔（第56.5節）。 */
const RECEPTION_CALENDAR_INTERVAL_MS = Number(process.env['RECEPTION_CALENDAR_INTERVAL_MS'] ?? 600_000);
let lastReceptionCalendar = 0;
/** 記録を残す日数を過ぎた来訪の記録と予定を消す間隔（第56.12節。1 日に 1 回で足りる）。 */
const RECEPTION_PURGE_INTERVAL_MS = 86_400_000;
let lastReceptionPurge = 0;
/** 残す期間を過ぎた経費と領収書を消す間隔（1 日。第57.9節）。 */
const EXPENSE_PURGE_INTERVAL_MS = 86_400_000;
let lastExpensePurge = 0;
/** 帳簿に記録を取り込み、締めの知らせを見る間隔（1 時間。第58.5節・第58.8節）。 */
const ACCOUNTING_INTERVAL_MS = 3_600_000;
let lastAccounting = 0;
/** お客様の記録を束ね直し、許した人のメールと予定を読む間隔（30 分。第60.5節）。 */
const CRM_SYNC_INTERVAL_MS = Number(process.env['CRM_SYNC_INTERVAL_MS'] ?? 1_800_000);
let lastCrmSync = 0;
/** お客様のフォローを作って知らせ、AI のまとめを書いた日（日本時間の 8 時を過ぎたら 1 日に 1 回。第60.7節）。 */
let lastCrmDay = '';
/** プロジェクトの遅れを見回った枠（日本時間の 8 時と 13 時を過ぎたら、それぞれ 1 日に 1 回。第62.7節）。会社の営業日かは処理が見る。 */
let lastProjectSlot = '';
/** プロジェクトの見回りを確かめる間隔（10 分）。 */
const PROJECT_CHECK_MS = 600_000;
let lastProjectCheck = 0;
/** 締め日が近い、出していない経費の知らせを見る間隔（送るのは締め日ごとに 1 回）。 */
const EXPENSE_REMIND_INTERVAL_MS = 3_600_000;
let lastExpenseRemind = 0;
/** 受付の端末の見回り（第56.4節。5 分つながらなければ知らせるので、1 分ごとに見る）。 */
const RECEPTION_DEVICE_INTERVAL_MS = 60_000;
let lastReceptionDevices = 0;
/** 会員のポイントの失効と週の見立てを見る間隔（第40.6節・第40.18節。見立ては月曜の 8 時を過ぎたら週に 1 回）。 */
const MEMBER_EXPIRY_INTERVAL_MS = 3_600_000;
let lastMemberExpiry = 0;
let lastPrintCheck = 0;
// Webの分析（第34.18節・第34.19節）。既定は 1 分ごとに、月の便り（3 日の 8 時を過ぎ、先月の便りがまだ無いか）と、
// 直すべき所の見回りの番（週に 1 回・今すぐチェック）を見る
const WEB_REVIEW_INTERVAL_MS = Number(process.env['WEB_REVIEW_INTERVAL_MS'] ?? 60_000);
let lastWebReviewCheck = 0;
/** 効果のレポートの見回り（第6.7.13節）。月に 1 回作るだけなので 10 分ごとで足りる。 */
const EFFECT_INTERVAL_MS = Number(process.env['EFFECT_INTERVAL_MS'] ?? 600_000);
let lastEffectCheck = 0;
/** 会社の決まりの見直しの見回り（第63.19節）。会社ごとに 1 日 1 回だけ見るので、10 分ごとで足りる。 */
const COMPANY_RULE_REVIEW_INTERVAL_MS = Number(process.env['COMPANY_RULE_REVIEW_INTERVAL_MS'] ?? 600_000);
let lastCompanyRuleReview = 0;
/** 制度の変更を会社に知らせる見回りの間隔（第59.12.7節）。 */
const LAW_NOTICE_INTERVAL_MS = Number(process.env['LAW_NOTICE_INTERVAL_MS'] ?? 600_000);
let lastLawNotice = 0;
// コラムの作成（第32.18.4節）。既定は 1 分ごとに、予約の日時・飛ばす回・週に 1 回のテーマ案・7 日前の先回りを見る
const COLUMN_PLAN_INTERVAL_MS = Number(process.env['COLUMN_PLAN_INTERVAL_MS'] ?? 60_000);
let lastColumnPlanCheck = 0;
/** コラムのサイネージ用の画像を見る間隔（ミリ秒。頼まれたものを早く作るため短くする）。 */
const COLUMN_SIGNAGE_INTERVAL_MS = Number(process.env['COLUMN_SIGNAGE_INTERVAL_MS'] ?? 10_000);
let lastColumnSignageCheck = 0;
// 秘書が学んだことの週 1 回の整理と、残す期間の片付け（仕様書 第11.11.4節）。1 時間ごとに「日曜の深夜で、前の整理から 6 日より経ったか」を見る
const CONSOLIDATE_INTERVAL_MS = Number(process.env['CONSOLIDATE_INTERVAL_MS'] ?? 3_600_000);
let lastConsolidateCheck = 0;
const consolidator = new Consolidator({ repo, llm: (tenantId) => ai.llmFor(tenantId) });
// 本人の像（仕様書 第11.13.1節、ADR-0095）。10 分ごとに、まだ無い人・作り直す印のある人・7 日を過ぎて新しく覚えたことのある人の像を作る
const PROFILE_INTERVAL_MS = Number(process.env['PROFILE_INTERVAL_MS'] ?? 600_000);
let lastProfileCheck = 0;
// 案件ノート（第11.13.5節）。10 分ごとに見て、本人ごとに 1 日 1 回（4 時を過ぎてから）書き足す
const cases = new CaseNoteBuilder({
  repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, mail: { store: mailStore },
  agentName: async (tenantId, agentId) => (await hub.forTenant(tenantId)).allAgents.find((a) => a.id === agentId)?.name ?? agentId,
});
const profiles = new ProfileBuilder({
  repo, llmFor: (tenantId) => ai.llmFor(tenantId), logger: log, mail: { store: mailStore },
  agentName: async (tenantId, agentId) => (await hub.forTenant(tenantId)).allAgents.find((a) => a.id === agentId)?.name ?? agentId,
});

/** 同時に動かす数の上限（全体と 1 社。仕様書 第9.3節「同時に動かす数」）。 */
const RUN_LANES_MAX = laneCount(process.env['RUN_LANES'], RUN_LANES);
const RUN_LANES_TENANT_MAX = laneCount(process.env['RUN_LANES_PER_TENANT'], RUN_LANES_PER_TENANT);
/** 業務の実行を同時に進めるところ。 */
const lanes = new RunLanes({
  max: RUN_LANES_MAX,
  claim: () => repo.claimNextRun(RUN_LANES_TENANT_MAX, RUN_STALE_MS),
  work: advanceRun, log,
});
// 1 分ごとに、業務の待ちを数えて置く。どれだけ待たされたかと、待ちのわけ（全体の上限か 1 社の上限か）を後から確かめ、余力を判断する（第23.8.7節「業務の待ちと余力」）
setInterval(() => void runtimeBeats.sampleQueue(RUN_LANES_MAX, RUN_LANES_TENANT_MAX, RUN_STALE_MS).catch((err) => log.warn('業務の待ちを記録できませんでした', { err })), WORKER_BEAT_INTERVAL_MS).unref();

/** 取り出した実行を、終わるか承認待ちになるまで進める。 */
async function advanceRun(run: Run): Promise<void> {
  const runLog = log.child({ runId: run.id, tenantId: run.tenantId });
  const startedAt = Date.now();
  runLog.info('実行を開始', { cursor: run.cursor });
  // 進めている間は生きている印を付け続ける。印が止まれば、見回りが止まった実行として拾う
  const beat = setInterval(() => {
    repo.touchRun(run.tenantId, run.id).catch((err) => runLog.warn('実行の印を付けられませんでした', { err }));
  }, RUN_HEARTBEAT_MS);
  const result = await engine.advance(run).finally(() => clearInterval(beat));
  const ms = Date.now() - startedAt;
  switch (result.outcome) {
    case 'completed':
      runLog.info('実行が完了', { ms });
      break;
    case 'awaiting_approval':
      runLog.info('承認待ちで中断', { approvalId: result.approvalId, ms });
      break;
    case 'failed':
      // 失敗の詳細はエンジンが warn で記録している
      runLog.info('実行を終了（失敗）', { ms });
      break;
    case 'cancelled':
      runLog.info('実行を終了（途中で止められた）', { ms, reason: result.reason });
      break;
  }
}

process.on('SIGINT', () => { running = false; });
process.on('SIGTERM', () => { running = false; });

log.info('待ち行列の監視を開始しました', {
  connector: process.env['CONNECTOR_MODE'] ?? 'mock', mockTenants: process.env['CONNECTOR_MOCK_TENANTS'] || undefined,
  scheduleIntervalMs: SCHEDULE_INTERVAL_MS,
});

/** AI の利用の見張りの間隔（1 時間。知らせは 1 日 1 回だけ）。 */
const AI_USAGE_INTERVAL_MS = 3_600_000;
/** AI の利用の記録を残す日数（13 か月）。 */
const AI_USAGE_KEEP_DAYS = 400;
let lastAiUsageCheck = 0;
/** お知らせの締切の前の知らせを見る間隔（15 分）。 */
const NOTICE_REMIND_INTERVAL_MS = 15 * 60_000;
let lastNoticeRemind = 0;
/** 秘書のメモの知らせと催促を見る間隔（1 分。第10.17.3節）。 */
const MEMO_TICK_INTERVAL_MS = Number(process.env['MEMO_TICK_INTERVAL_MS'] ?? 60_000);
let lastMemoTick = 0;
/** 済んだメモを消す間隔（1 日。Q-400）。 */
const MEMO_PURGE_INTERVAL_MS = 24 * 3_600_000;
/** 拡張機能の表の削除したものを残す日数（第50.4.3節、Q-394）。 */
const EXTENSION_KEEP_DAYS = 30;
/** 拡張機能の決まりが動いた記録を残す日数（第50.6.3節）。 */
const EXTENSION_FIRING_KEEP_DAYS = 90;
let lastMemoPurge = 0;
/** 控えの設定（ローカルの形で M2O_BACKUP_DIR があるときだけ。第8.6.5節）。 */
const onsite = deploymentFromEnv(process.env) === 'onsite';
const backupCfg = onsite ? backupConfigFromEnv(process.env) : null;
// 別の置き場の控え（会社が選んだときだけ。restic で暗号化して NAS か S3 互換の置き場へ。第8.6.5節）。送るのに時間がかかるため、見回りを止めずに裏で行う
const offsiteCfg = backupCfg ? offsiteConfigFromEnv(process.env, machineDir(process.env)) : null;
let offsiteRunning = false;

/** 社内の控えの 1 回分を社外へ送り、月が変わって初めての回の後に置き場が壊れていないかを確かめる（裏で行う）。 */
function startOffsite(backupDir: string, name: string): void {
  if (!offsiteCfg || offsiteRunning) return;
  offsiteRunning = true;
  void (async () => {
    try {
      const before = await readOffsiteStatus(backupDir);
      const rec = await runOffsite(backupDir, name, offsiteCfg);
      log.info(rec.ok ? '別の置き場のバックアップを送りました' : '別の置き場のバックアップを送れませんでした', { name, snapshot: rec.snapshot, bytesAdded: rec.bytesAdded, error: rec.error });
      if (!rec.ok) await notifyMachine('別の置き場のバックアップを送れませんでした', `${rec.error ?? ''}。管理者ページの「サーバー」で確かめてください。`);
      const month = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 7);
      if (rec.ok && (!before.check || month(before.check.at) !== month(rec.at))) {
        const c = await checkOffsite(backupDir, offsiteCfg);
        log.info(c.ok ? '別の置き場のバックアップが壊れていないことを確かめました' : '別の置き場のバックアップの確かめに失敗しました', { error: c.error });
        if (!c.ok) await notifyMachine('別の置き場のバックアップの確かめに失敗しました', `${c.error ?? ''}。管理者ページの「サーバー」で確かめ、導入した技術者に伝えてください。`);
      }
    } catch (err) {
      log.warn('別の置き場のバックアップで例外が発生しました', { err });
    } finally {
      offsiteRunning = false;
    }
  })();
}
let lastUpdateCheck = 0;
let lastBackupCheck = 0;
// マスター管理画面のための、ワーカーの知らせと毎晩の数の記録（クラウドの形だけ。仕様書 第23.8.15節）
const opsSide = onsite ? null : new OpsAppSide(createPool(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { max: 1, name: 'ops' }));
const workerBeatId = `${hostname()}-${process.pid}`;
let lastOpsBeat = 0;
/** 長く使われない会社の見回りの間隔（1 時間。第23.3節）。 */
const IDLE_WATCH_INTERVAL_MS = 3_600_000;
let lastIdleWatch = 0;
let lastDailyRecorded = '';

/** 機械の知らせを、会社の管理者に届ける（ローカルの形は 1 社。第8.6.7節）。 */
async function notifyMachine(title: string, body: string): Promise<void> {
  for (const tenantId of await repo.listTenantIds()) {
    for (const u of (await repo.listUsers(tenantId)).filter((x) => x.status === 'active' && x.roles.includes('admin'))) {
      await repo.createNotification({ id: randomUUID(), tenantId, userId: u.id, kind: 'machine', title, body, runId: null, readAt: null, createdAt: new Date().toISOString() });
    }
  }
}

// 警戒のときの知らせ（ローカルの形。第23.8.7節「警戒のときの知らせ」）。「サーバー」の画面と同じ判断（machineHealth）を 5 分ごとに行い、
// 警戒になった・増えた・続いている（6 時間ごと）・回復したときに、会社の管理者の「お知らせ」へ届ける
const machineAlerter = onsite ? new HealthAlerter((t) => notifyMachine(t.title, t.body), '管理者ページの「サーバー」') : null;
let lastMachineAlert = 0;

// 制度の見回り（ローカルの形だけ。第59.13節、ADR-0210）。「サーバー」の画面で入れた会社だけで動き、会社の AI で読む。
// 長くかかるので、ほかの見回りを止めずに裏で行う
/** 見回りの時刻かを見る間隔（15 分）。 */
const ONSITE_LAW_INTERVAL_MS = 15 * 60_000;
let lastOnsiteLaw = 0;
let onsiteLawRunning = false;
const onsiteLaw = onsite ? (() => {
  const pool = createPool(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office', { max: 1, name: 'law-watch' });
  const [store, bulletins] = [new PostgresLawWatchStore(pool), new PostgresLawBulletinStore(pool)];
  const watch = new LawWatch({
    store, bulletins, book: lawLive.book, tables: async (today) => lawTableStates(lawLive.book, await taxSide.taxRates(), today), logger: log.child({ component: 'law-watch' }),
    fetcher: new HttpPageFetcher(crawlerUserAgent(appVersion(), process.env['CRAWLER_CONTACT_URL']), 2_000),
    ai: () => onsiteLawAi(async () => {
      const tenant = await repo.findTenantBySubdomain(process.env['M2O_ONSITE_TENANT']?.trim() ?? '');
      if (!tenant) throw new Error('会社が見つかりません');
      return ai.llmFor(tenant.id);
    }),
  });
  return () => withAiUsage({ purpose: 'worker:law-watch' }, () => runOnsiteLawWatch({ dir: machineDir(process.env), watch, store, bulletins, taxRates: () => taxSide.taxRates(), notify: notifyMachine }));
})() : null;

/** いまの「サーバー」の全体の状態（「サーバー」の API と同じ材料。読めない部分は null にして注意にする）。 */
async function machineHealthNow() {
  const [status, runtime, capacity] = await Promise.all([
    machineStatus(machineConfigFromEnv(process.env, appVersion())).catch(() => null),
    Promise.all([runtimeBeats.read(), runtimeBeats.postgresVersion().catch(() => null), runtimeBeats.database().catch(() => null)])
      .then(([beats, postgres, database]) => runtimeEnvironment(beats, postgres, { deployment: 'onsite', debug: process.env['M2O_DEBUG'] === 'true', inference: inferenceText(localLlmFromEnv(process.env), 'onsite'), database }))
      .catch(() => null),
    runtimeBeats.capacityWeek().catch(() => null),
  ]);
  return machineHealth(status, runtime, Date.now(), capacity);
}

/** 会議の後の議事録を見回る間隔（10 分）。 */
const AUTO_MINUTES_INTERVAL_MS = 10 * 60_000;
let lastAutoMinutes = 0;
let lastScheduleReplies = 0;
let lastRecruitingPurge = 0;
let lastDemandForecast = 0;
let lastMarketWatch = 0;
/** 販売品の相場の見回りを見る間隔（第29.24節。1 時間ごとに見て、前の見回りから 30 日たった会社だけ回す）。 */
const MARKET_WATCH_INTERVAL_MS = 3_600_000;
/** 在庫の需要の予測を見る間隔（第29.14節。1 時間ごとに見て、月曜の朝 6 時から週に 1 回回す）。 */
const DEMAND_FORECAST_INTERVAL_MS = 3_600_000;
// 会社の行事の見直し（第29.25.4節）。承認したお知らせを、その日のうちに在庫の見込みへ入れる
const INVENTORY_EVENTS_INTERVAL_MS = Number(process.env['INVENTORY_EVENTS_INTERVAL_MS'] ?? 30 * 60_000);
let lastInventoryEvents = 0;
/** 採用支援の応募書類と結果を消す見回りの間隔（第9.6.6節。6 時間ごと。消すのは 6 か月を過ぎたものだけ）。 */
const RECRUITING_PURGE_INTERVAL_MS = 6 * 3_600_000;
/** 社外との日程調整の返事を見る間隔（第9.5.3.1節。既定 15 分）。 */
const SCHEDULE_REPLY_INTERVAL_MS = Number(process.env['SCHEDULE_REPLY_INTERVAL_MS'] ?? 15 * 60_000);

/**
 * 見回りの 1 回分（定時実行・通知・各業務の見回り・待ち行列の 1 件）。{@link patrolLoop} が止める合図まで繰り返す。
 *
 * @remarks 中で投げられた例外は patrolLoop が受け止めて、少し待ってから次の回へ進む（仕様書 第8.6.7.1節「止まらないように」）。
 * 見回りごとの try・catch は、ほかの見回りを飛ばさないために残す。
 */
async function patrolOnce(): Promise<void> {
  let handled = false;

  if (Date.now() - lastScheduleCheck >= SCHEDULE_INTERVAL_MS) {
    lastScheduleCheck = Date.now();
    try {
      const started = await scheduler.tick(new Date());
      for (const runId of started) log.info('定時実行を起動しました', { runId });
    } catch (err) {
      log.error('定時実行の見回りで例外が発生しました', { err });
    }
  }

  if (Date.now() - lastNotifyCheck >= NOTIFY_INTERVAL_MS) {
    lastNotifyCheck = Date.now();
    try {
      const r = await notifier.sweep(new Date());
      if (r.sent > 0) log.info('通知の転送を届けました', r);
    } catch (err) {
      log.error('通知の転送の見回りで例外が発生しました', { err });
    }
  }

  if (Date.now() - lastProactiveCheck >= PROACTIVE_INTERVAL_MS) {
    lastProactiveCheck = Date.now();
    try {
      const started = await withAiUsage({ purpose: 'worker:proactive' }, () => proactive.tick(new Date()));
      if (started.length > 0) log.info('秘書が先回りして業務を起こしました', { count: started.length });
    } catch (err) {
      log.error('先回りの見回りで例外が発生しました', { err });
    }
  }

  if (Date.now() - lastConversationCheck >= CONVERSATION_INTERVAL_MS) {
    lastConversationCheck = Date.now();
    try {
      await withAiUsage({ purpose: 'worker:memory' }, () => conversations.sweep(new Date()));
      // 学習はイベントのたびに行う（第10.13節）。ここでは以前の形の候補の移し替えと、処理済みのイベントの片付けだけ
      const adopted = await learning.adoptLegacyCandidates(new Date());
      if (adopted > 0) log.info('以前の記憶の候補を覚えたことに移しました', { adopted });
      const before = new Date(Date.now() - AGENT_EVENT_KEEP_DAYS * 86_400_000).toISOString();
      for (const tenantId of await repo.listTenantIds({ closed: true })) await repo.purgeAgentEvents(tenantId, before);
    } catch (err) {
      log.error('会話ログの入れ替えで例外が発生しました', { err });
    }
  }

  // ローカルの形の機械: ワーカーが動いていることを書き、毎晩 2 時（日本時間）か頼まれたときに控えを取り、毎月 1 回戻せるかを確かめる（第8.6.5節・第8.6.7節）
  await writeWorkerBeat(machineDir(process.env), appVersion()).catch(() => undefined);
  // 起動の直後は、ほかの部分の知らせがそろうまで待つ（はじめの 1 回は 1 分後）
  if (machineAlerter && Date.now() - lastMachineAlert >= HEALTH_ALERT_INTERVAL_MS && Date.now() - WORKER_STARTED_AT.getTime() >= 60_000) {
    lastMachineAlert = Date.now();
    try {
      const h = await machineHealthNow();
      const kind = await machineAlerter.check(h);
      if (kind) log.info('警戒の知らせを管理者に届けました', { kind, level: h.level });
    } catch (err) {
      log.warn('警戒の知らせを届けられませんでした（次の回で試し直します）', { err });
    }
  }
  if (backupCfg && Date.now() - lastBackupCheck >= 60_000) {
    lastBackupCheck = Date.now();
    try {
      const now = new Date();
      const jst = new Date(now.getTime() + 9 * 3_600_000);
      const today = jst.toISOString().slice(0, 10).replace(/-/g, '');
      const status = await readBackupStatus(backupCfg.dir);
      const requested = await takeBackupRequest(backupCfg.dir);
      const due = jst.getUTCHours() >= 2 && !status.last?.name.startsWith(today);
      if (requested || due) {
        const rec = await runBackup(backupCfg, now);
        log.info(rec.ok ? 'バックアップを取りました' : 'バックアップを取れませんでした', { name: rec.name, bytes: rec.dbBytes, error: rec.error });
        // 失敗は出来事として知らせず、警戒の知らせ（machineHealth の「毎晩のバックアップに失敗しました」。理由も添える）にまとめる（仕様書 第23.8.7節）
        if (rec.ok) startOffsite(backupCfg.dir, rec.name);
        const lastTest = status.restoreTest?.at ? new Date(Date.parse(status.restoreTest.at) + 9 * 3_600_000).toISOString().slice(0, 7) : null;
        if (rec.ok && lastTest !== jst.toISOString().slice(0, 7)) {
          // 戻せなかったときも、警戒の知らせ（「戻せるかの確認に失敗しました」）にまとめる
          const t = await restoreTest(backupCfg, now);
          log.info(t?.ok ? 'バックアップを戻せることを確かめました' : 'バックアップを戻せませんでした', { tables: t?.tables, error: t?.error });
        }
      }
    } catch (err) {
      log.warn('バックアップの見回りで例外が発生しました', { err });
    }
  }
  // クラウドの形: ワーカーが動いていることを 1 分ごとに書き、毎晩 0 時 30 分（日本時間）すぎに前の日の数を残す（第23.8.15節）
  if (opsSide && Date.now() - lastOpsBeat >= 60_000) {
    lastOpsBeat = Date.now();
    await opsSide.beat(workerBeatId, appVersion()).catch((err) => log.debug('ワーカーの知らせを書けませんでした', { err }));
    // 予告の期限が来た通常の停止を行う（第23.8.6節）
    const stopped = await opsSide.applyDueSuspensions().catch((err) => { log.warn('予告の期限が来た停止を行えませんでした', { err }); return 0; });
    if (stopped > 0) log.info('予告の期限が来た会社のご利用を停止しました', { tenants: stopped });
    // 期限が来たか切られた代理アクセスの、終わったあとの知らせ（第23.6.1節）
    const ended = await opsSide.sweepProxy().catch((err) => { log.warn('代理アクセスの終わりを知らせられませんでした', { err }); return 0; });
    if (ended > 0) log.info('代理アクセスの終わりを会社の管理者に知らせました', { grants: ended });
    const jst = new Date(Date.now() + 9 * 3_600_000);
    const yesterday = new Date(jst.getTime() - 86_400_000).toISOString().slice(0, 10);
    if (jst.getUTCHours() * 60 + jst.getUTCMinutes() >= 30 && lastDailyRecorded !== yesterday) {
      try {
        const n = await opsSide.recordDaily(yesterday);
        lastDailyRecorded = yesterday;
        log.info('会社ごとの毎日の数を残しました', { day: yesterday, tenants: n });
      } catch (err) {
        log.warn('会社ごとの毎日の数を残せませんでした', { err });
      }
    }
  }
  // 更新（機械の上の update.sh が行う）に失敗していたら、会社の管理者に 1 度だけ知らせる（第8.6.4節）
  if (onsite && Date.now() - lastUpdateCheck >= 60_000) {
    lastUpdateCheck = Date.now();
    try {
      const failed = await takeUnnotifiedUpdateFailure(machineDir(process.env));
      if (failed) {
        await notifyMachine(failed.result === 'rolled-back' ? `新しい版（${failed.to}）を入れられず、前の版に戻しました` : `新しい版（${failed.to}）を入れられませんでした`,
          `${failed.error ?? ''}。管理者ページの「サーバー」で確かめ、導入した技術者に伝えてください。`);
      }
      const major = await takeUnnotifiedNextMajor(machineDir(process.env));
      if (major) {
        await notifyMachine(`大きな更新（${major}）が出ています`,
          '夜の自動の更新では入りません。セキュリティの修正はいちばん新しい版にだけ入るため、導入した技術者に伝えて、早めに手で入れてもらってください。');
      }
    } catch (err) {
      log.warn('更新の結果の見回りで例外が発生しました', { err });
    }
  }

  // 会議が終わったら議事録を作り始める（10 分ごと。第9.5.2.1節）
  if (Date.now() - lastAutoMinutes >= AUTO_MINUTES_INTERVAL_MS) {
    lastAutoMinutes = Date.now();
    try {
      const n = await withAiUsage({ purpose: 'worker:minutes' }, () => autoMinutes.tick(new Date()));
      if (n > 0) log.info('会議の後の議事録を始めました', { count: n });
    } catch (err) {
      log.warn('会議の後の議事録の見回りで例外が発生しました', { err });
    }
  }

  // 販売品の相場の月の見回り（第29.24節、Q-243）。相場から ±20% を超えて離れた品目を管理者に知らせる
  if (Date.now() - lastMarketWatch >= MARKET_WATCH_INTERVAL_MS) {
    lastMarketWatch = Date.now();
    try {
      const n = await withAiUsage({ purpose: 'worker:inventory' }, () => runMarketWatch({ listTenantIds: () => repo.listTenantIds(), market: inventoryMarket }, new Date()));
      if (n > 0) log.info('販売品の相場を見回りました', { items: n });
    } catch (err) {
      log.warn('販売品の相場の見回りで例外が発生しました', { err });
    }
  }

  // 会社の行事と休業を、在庫の見込みに入れる（第29.25.4節）。需要の予測より先に行う
  if (Date.now() - lastInventoryEvents >= INVENTORY_EVENTS_INTERVAL_MS) {
    lastInventoryEvents = Date.now();
    try {
      const n = await withAiUsage({ purpose: 'worker:inventory' }, () => inventoryEvents.sweepAll(new Date()));
      if (n > 0) log.info('会社の行事を在庫の見込みに入れました', { events: n });
    } catch (err) {
      log.warn('会社の行事の見直しで例外が発生しました', { err });
    }
  }

  // 在庫の需要の予測（週に 1 回、月曜の朝。第29.14節、Q-116）
  if (Date.now() - lastDemandForecast >= DEMAND_FORECAST_INTERVAL_MS) {
    lastDemandForecast = Date.now();
    try {
      const n = await withAiUsage({ purpose: 'worker:inventory' }, () => runDemandForecasts({
        listTenantIds: () => repo.listTenantIds(), settingsOf: async (t) => (await repo.getTenantSettings(t)).inventory,
        store: inventory.store, llmFor: (t) => ai.llmFor(t), researchFor: (t) => ai.researchFor(t),
        // 曜日の重みは会社の営業する曜日で数える（第29.14.3節）
        openWeekdaysOf: async (t) => (await repo.getTenantSettings(t)).company.businessDays ?? [1, 2, 3, 4, 5],
      }, new Date()));
      if (n > 0) log.info('在庫の需要の予測を決め直しました', { items: n });
    } catch (err) {
      log.warn('在庫の需要の予測で例外が発生しました', { err });
    }
  }

  // 採用支援の応募書類と結果を、6 か月を過ぎたら消す（第9.6.6節、Q-239）
  if (Date.now() - lastRecruitingPurge >= RECRUITING_PURGE_INTERVAL_MS) {
    lastRecruitingPurge = Date.now();
    try {
      const n = await purgeRecruitingRuns(repo, files, new Date());
      if (n > 0) log.info('保持期間を過ぎた採用支援の中身を消しました', { runs: n });
    } catch (err) {
      log.warn('採用支援の中身を消す見回りで例外が発生しました', { err });
    }
    // 社内ナレッジ Q&A の、30 日を過ぎた質問と答えと、同じ質問の古い答えを消す（第9.5.4節、ADR-0219）。会社ごとの失敗はほかの会社を止めない
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const n = await tidyQaHistory(repo, files, tenantId);
        if (n > 0) log.info('社内ナレッジ Q&A の古い質問と答えを消しました', { tenantId, runs: n });
      } catch (err) {
        log.warn('社内ナレッジ Q&A の古い質問と答えを消す見回りで例外が発生しました', { tenantId, err });
      }
      // 1 年を過ぎた実行の、途中の記録を消す（第19.3節、ADR-0222）。本人の結果と承認の記録は残す
      try {
        const n = await tidyRunRecords(repo, tenantId);
        if (n > 0) log.info('1 年を過ぎた実行の記録を片付けました', { tenantId, runs: n });
      } catch (err) {
        log.warn('1 年を過ぎた実行の記録を片付ける見回りで例外が発生しました', { tenantId, err });
      }
    }
    // 確定申告の準備の頼みと答えを、7 日を過ぎたら消す（第61.14節、ADR-0207）
    try {
      const n = await purgeIncomeRuns(repo, files, new Date());
      if (n > 0) log.info('保持期間を過ぎた確定申告の準備の中身を消しました', { runs: n });
    } catch (err) {
      log.warn('確定申告の準備の中身を消す見回りで例外が発生しました', { err });
    }
    // 確定申告の答えを、申告の期限から 7 年を過ぎたら消す（第61.13節、ADR-0208）。会計を切っている会社も見る
    try {
      const n = await purgeIncomeReturns(repo, accounting.deps.store, (tenantId, err) => log.warn('残す期間を過ぎた確定申告の答えを消せませんでした', { tenantId, err }));
      if (n > 0) log.info('残す期間を過ぎた確定申告の答えを消しました', { returns: n });
    } catch (err) {
      log.warn('確定申告の答えを消す見回りで例外が発生しました', { err });
    }
  }

  // 社外との日程調整の返事の見張り（15 分ごと。第9.5.3.1節）
  if (Date.now() - lastScheduleReplies >= SCHEDULE_REPLY_INTERVAL_MS) {
    lastScheduleReplies = Date.now();
    try {
      const r = await withAiUsage({ purpose: 'worker:schedule' }, () => scheduleReplies.tick(new Date()));
      if (r.chosen + r.other + r.expired > 0) log.info('社外との日程調整の返事を見ました', r);
    } catch (err) {
      log.warn('社外との日程調整の返事の見張りで例外が発生しました', { err });
    }
  }

  // 秘書のメモの知らせと催促（1 分ごと。第10.17.3節）と、90 日を過ぎた済んだメモの削除（1 日 1 回。Q-400）。
  // 拡張機能の日付・時刻の決まり（1 分ごと。第50.6.3節）も同じ回で見回る。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastMemoTick >= MEMO_TICK_INTERVAL_MS) {
    lastMemoTick = Date.now();
    const purge = Date.now() - lastMemoPurge >= MEMO_PURGE_INTERVAL_MS;
    if (purge) lastMemoPurge = Date.now();
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const r = await memos.tick(tenantId, new Date());
        if (r.remind + r.nudge + r.due > 0) log.info('秘書のメモを知らせました', { tenantId, ...r });
        if (purge) {
          const n = await memos.purge(tenantId, new Date());
          if (n > 0) log.info('済んで 90 日を過ぎたメモを消しました', { tenantId, count: n });
          // 拡張機能の表: 削除して 30 日を過ぎた記録・削除した拡張機能の記録・消した項目の値（第50.4.3節・第50.9節、Q-394）
          const x = await extensionRecords.purge(tenantId, new Date(Date.now() - EXTENSION_KEEP_DAYS * 86_400_000).toISOString());
          if (x > 0) log.info('削除して 30 日を過ぎた拡張機能の表の記録を消しました', { tenantId, count: x });
          const y = await extensionFirings.purge(tenantId, new Date(Date.now() - EXTENSION_FIRING_KEEP_DAYS * 86_400_000).toISOString());
          if (y > 0) log.info('90 日を過ぎた拡張機能の決まりの記録を消しました', { tenantId, count: y });
          const z = await extensionLifecycle.purge(tenantId, new Date());
          if (z > 0) log.info('400 日を過ぎた拡張機能を使った日を消しました', { tenantId, count: z });
        }
      } catch (err) {
        log.warn('秘書のメモの見回りで例外が発生しました', { tenantId, err });
      }
      // 拡張機能の日付・時刻の決まり（1 分ごと。第50.6.3節）
      try {
        const n = await extensionRules.sweep(tenantId, new Date());
        if (n > 0) log.info('拡張機能の決まりを動かしました', { tenantId, count: n });
      } catch (err) {
        log.warn('拡張機能の決まりの見回りで例外が発生しました', { tenantId, err });
      }
      // メールの窓口で始めた業務の結果を、送った本人に返す（1 分ごと。第54.5.2節）。1 日 1 回、90 日を過ぎた記録を消す
      try {
        const sent = await mailEntrance.sweep(tenantId);
        if (sent > 0) log.info('メールの窓口の結果を返しました', { tenantId, sent });
        if (purge) await mailEntrance.purge(tenantId);
      } catch (err) {
        log.warn('メールの窓口の結果を返せませんでした', { tenantId, err });
      }
      // 結びつけていない Chat の窓口を、管理者に一度だけ知らせる（第54.5.4節。10 分ごと）
      try {
        if (new Date().getMinutes() % 10 === 0) await chatEntrance.review(tenantId);
      } catch (err) {
        log.warn('Chat の窓口を確かめられませんでした', { tenantId, err });
      }
      // 公開していない・項目が変わった Web のフォームを、管理者に一度だけ知らせる（第54.5.5節。10 分ごと）。1 日 1 回、90 日を過ぎた受けた記録を消す
      try {
        if (new Date().getMinutes() % 10 === 0) await formEntrance.review(tenantId);
        if (purge) await formEntrance.purge(tenantId);
      } catch (err) {
        log.warn('Web のフォームを確かめられませんでした', { tenantId, err });
      }
      // サイトのチャット: 1 日 1 回、最後のやり取りから 1 年を過ぎた会話と、1 年を過ぎた設定の前の版を消す（第51.7.1節）
      if (purge) {
        try {
          const n = await siteChat.purge(tenantId, new Date());
          if (n > 0) log.info('1 年を過ぎたサイトのチャットの会話を消しました', { tenantId, count: n });
        } catch (err) {
          log.warn('サイトのチャットの古い会話を消せませんでした', { tenantId, err });
        }
      }
      // URL を作っていない外からの呼び出しを、管理者に一度だけ知らせる（第54.5.6節。10 分ごと）。1 日 1 回、90 日を過ぎた受けた記録を消す
      try {
        if (new Date().getMinutes() % 10 === 0) await callEntrance.review(tenantId);
        if (purge) await callEntrance.purge(tenantId);
      } catch (err) {
        log.warn('外からの呼び出しを確かめられませんでした', { tenantId, err });
      }
      // 必須の会社ごとの設定が空の拡張機能を、管理者に一度だけ知らせる。外した拡張機能の値を消す（第54.7.1節。10 分ごと）
      try {
        if (new Date().getMinutes() % 10 === 0) await extensionSettings.review(tenantId);
      } catch (err) {
        log.warn('拡張機能の会社ごとの設定を確かめられませんでした', { tenantId, err });
      }
      // コミュニティの目録から下げられた拡張機能を切り、管理者に理由を知らせる（第54.7.2節。10 分ごと。目録は 1 時間覚えておく）
      try {
        if (new Date().getMinutes() % 10 === 0) {
          const off = await reviewWithdrawn({ repo, catalog: communityCatalog, entries: async (t) => (await hub.forTenant(t)).entries }, tenantId);
          if (off.length > 0) log.info('コミュニティの目録から下げられた拡張機能を切りました', { tenantId, extensions: off });
        }
      } catch (err) {
        log.warn('コミュニティの目録から下げたものを確かめられませんでした', { tenantId, err });
      }
      // 知っている相手を会社の記録から集め直す（1 日 1 回。第53.5節）
      if (purge) {
        try {
          const r = await counterparts.refresh(tenantId);
          if (r.added + r.changed + r.removed > 0) log.info('知っている相手を集め直しました', { tenantId, ...r });
        } catch (err) {
          log.warn('知っている相手を集め直せませんでした', { tenantId, err });
        }
      }
      // 拡張機能の時刻の入口を、入れた人の定時実行にそろえる（1 分ごと。第54.5.1節）
      try {
        const r = await syncExtensionTriggers(repo, tenantId, (await hub.forTenant(tenantId)).entries);
        if (r.created + r.updated + r.paused + r.resumed + r.removed > 0) log.info('拡張機能の時刻の入口をそろえました', { tenantId, ...r });
      } catch (err) {
        log.warn('拡張機能の時刻の入口をそろえられませんでした', { tenantId, err });
      }
    }
  }

  // 宣言で作る拡張機能の使い捨てと定着（第50.19.6節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastExtensionLifecycle >= EXTENSION_LIFECYCLE_INTERVAL_MS) {
    lastExtensionLifecycle = Date.now();
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const tidied = await extensionLifecycle.tidy(tenantId, new Date());
        if (tidied.length > 0) log.info('使っていない拡張機能をメニューから外しました', { tenantId, count: tidied.length });
        if (await extensionLifecycle.prepareDue(tenantId, new Date())) {
          const made = await withAiUsage({ purpose: 'worker:extension-prepare' }, () => extensionLifecycle.prepare(tenantId, new Date()));
          if (made.length > 0) log.info('繰り返しに気づいて拡張機能を用意しました', { tenantId, count: made.length });
        }
        // アイコンの無い入れたクルーに、AI がアイコンを選ぶ（第54.8.3節）。推論が使えない会社では、名前と説明から決まりで選ぶ
        const got = await ai.llmFor(tenantId).catch(() => null);
        const llm = got && got.name !== 'stub' && got.name !== 'unconfigured' ? got : null;
        const picked = await withAiUsage({ purpose: 'worker:crew-icons' }, () => extensionBuilder.pickIcons(tenantId, llm));
        if (picked > 0) log.info('アイコンの無いクルーにアイコンを選びました', { tenantId, count: picked, byAi: !!llm });
      } catch (err) {
        log.warn('拡張機能の使い捨てと定着の見回りで例外が発生しました', { tenantId, err });
      }
    }
  }

  // 説明の足りないクルーに、AI が使い方を書く（第6.10.5.2節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastCrewGuide >= CREW_GUIDE_INTERVAL_MS) {
    lastCrewGuide = Date.now();
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const n = await withAiUsage({ purpose: 'worker:crew-guide' }, () => crewGuides.write(tenantId, async () => {
          const got = await ai.llmFor(tenantId).catch(() => null);
          return got && got.name !== 'stub' && got.name !== 'unconfigured' ? got : null;
        }));
        if (n > 0) log.info('説明の足りないクルーに使い方を書きました', { tenantId, count: n });
      } catch (err) {
        log.warn('クルーの使い方を書く見回りで例外が発生しました', { tenantId, err });
      }
    }
  }

  // 社内のお知らせの締切の前の知らせ（3 日前と当日の朝 8 時から。第10.15.1節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastNoticeRemind >= NOTICE_REMIND_INTERVAL_MS) {
    lastNoticeRemind = Date.now();
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const n = await notices.remind(tenantId, new Date());
        if (n > 0) log.info('お知らせの締切の前の知らせを届けました', { tenantId, count: n });
      } catch (err) {
        log.warn('お知らせの締切の前の知らせで例外が発生しました', { tenantId, err });
      }
    }
  }

  // 不正の兆しの見張り（第16.8節）。5 分ごとに見回り、朝 7 時を過ぎたら前の日の数を 1 通にまとめる。会社ごとの失敗はほかの会社を止めない。
  // まとめを 1 日 1 回にする正の印はデータベース（claimDigest）。securityDigestOn は、この起動の中で何度も問い合わせないためだけのもの
  if (Date.now() - lastSecurityCheck >= SECURITY_INTERVAL_MS) {
    lastSecurityCheck = Date.now();
    const jstNow = new Date(Date.now() + 9 * 3_600_000);
    const today = jstNow.toISOString().slice(0, 10);
    const digest = securityDigestOn !== today && jstNow.getUTCHours() >= INVENTORY_WATCH_HOUR;
    if (digest) securityDigestOn = today;
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const r = await security.scan(tenantId);
        if (r.found.length) log.info('不正の兆しを知らせました', { tenantId, signals: r.found.map((s) => s.type), signedOut: r.signedOut.length });
        // 自動でログアウトさせたときは、その会社の分を自動で証拠保全する（第16.10.5節）。
        // 攻撃が続いて何度もログアウトさせても膨れないよう、自動の保全は同じ会社で 1 日に 1 回まで
        const recentAuto = r.signedOut.length
          ? (await systemLogs.listEvidence(tenantId).catch(() => [])).some((p) => p.createdKind === 'system' && Date.parse(p.createdAt) > Date.now() - 86_400_000)
          : true;
        if (r.signedOut.length && !recentAuto) {
          const because = [...new Set(r.found.filter((s) => s.type === 'auto_signout').flatMap((s) => (s.detail['because'] as string[] | undefined) ?? []))];
          await systemLogs.requestEvidence(tenantId, {
            id: `ev-${randomUUID()}`, scope: onsite ? 'machine' : 'tenant', createdKind: 'system', createdBy: 'security-watch',
            reason: `不正の兆しの見張りが自動でログアウトさせた（${because.join('・') || '重い兆しが重なった'}）`.slice(0, 300),
            from: new Date(Date.now() - SYSTEM_LOG_KEEP_DAYS * 86_400_000).toISOString(), to: new Date().toISOString(),
          }).catch((err) => log.error('自動の証拠保全を頼めませんでした', { tenantId, err }));
        }
        if (digest) await security.dailyDigest(tenantId);
      } catch (err) {
        log.warn('不正の兆しの見張りで例外が発生しました', { tenantId, err });
      }
    }
  }

  // AI の利用の暴走の見張り（前の 14 日の平均の 3 倍を超えた日を、止めずに管理者に知らせる）と、13 か月を過ぎた記録の片付け（第6.6.2節）
  if (Date.now() - lastAiUsageCheck >= AI_USAGE_INTERVAL_MS) {
    lastAiUsageCheck = Date.now();
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        if (await aiMeter.watchSpike(tenantId)) log.info('AI の利用がふだんより多い日を知らせました', { tenantId });
        await aiMeter.prune(tenantId, new Date(Date.now() - AI_USAGE_KEEP_DAYS * 86_400_000));
        // Google の API を呼んだ回数も、残す日数を過ぎたら消す（第14.3.5.5節）
        await googleUsage.prune(tenantId, usageDayOf(Date.now() - GOOGLE_USAGE_KEEP_DAYS * 86_400_000));
        // MCP の回数（太平洋時間の日）も同じ日数だけ残す（第14.3.6.8節）
        if (await googleAgent.patrol.noticeUsage(tenantId)) log.info('MCP の回数が上限に近い日が続いていることを知らせました', { tenantId });
        // Google の期限の前に、準備のそろっていない会社の管理者へ知らせる（第14.3.6.3節）
        const left = await googleAgent.service.noticeDeadline(tenantId);
        if (left !== null) log.info('Google の接続の期限が近いことを知らせました', { tenantId, left });
        await googleAgent.store.pruneUsage(tenantId, pacificDayOf(Date.now() - GOOGLE_USAGE_KEEP_DAYS * 86_400_000));
      } catch (err) {
        log.warn('AI の利用の見張りで例外が発生しました', { tenantId, err });
      }
    }
  }

  if (Date.now() - lastRetentionCheck >= RETENTION_INTERVAL_MS) {
    lastRetentionCheck = Date.now();
    try {
      const r = await retention.sweep(new Date());
      if (r.expired > 0 || r.redacted > 0) log.info('保持期間の見回りを行いました', r);
    } catch (err) {
      log.error('保持期間の見回りで例外が発生しました', { err });
    }
    // Google の確かめのうち、7 日のあいだ答えの無いものを無効にし、終わった実行に残ったものを消す（第14.3.6.6節）
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const closed = await engine.expireGoogleQuestions(tenantId);
        if (closed > 0) log.info('答えの無い Google の確かめを無効にしました', { tenantId, closed });
        await googleAgent.store.pruneQuestions(tenantId);
      } catch (err) {
        log.warn('Google の確かめの見回りで例外が発生しました', { tenantId, err });
      }
    }
  }

  // 文字にしないまま残った録音を消す（業務に渡さず 1 日たったもの・業務が終わっても文字にならなかったもの。第9.4.5節）
  if (Date.now() - lastRecordingSweep >= RECORDING_SWEEP_MS) {
    lastRecordingSweep = Date.now();
    try {
      const n = await discardStaleRecordings(repo, files, new Date(), log);
      if (n > 0) log.info('文字にしないまま残った録音を消しました', { n });
      // 止めずに 1 日たった途中の録音（その場で録るもの。第9.4.5.1節）
      const live = await discardStaleLiveRecordings(repo, files, new Date(), log);
      if (live > 0) log.info('止めずに残った途中の録音を消しました', { n: live });
    } catch (err) {
      log.error('残った録音の見回りで例外が発生しました', { err });
    }
  }

  // システムログの区切りを作り、28 日を過ぎた区切りを捨て、昨日までの日ごとの改ざんの確かめの値を残す（第16.10.2節・第16.10.3節）
  if (Date.now() - lastSystemLogCare >= SYSTEM_LOG_CARE_MS) {
    lastSystemLogCare = Date.now();
    try {
      await systemLogs.prepare();
      const dropped = await systemLogs.rotate(SYSTEM_LOG_KEEP_DAYS);
      const sealed = await systemLogs.sealDays(new Date().toISOString().slice(0, 10));
      if (dropped || sealed) log.info('システムログを入れ替え、日ごとの値を残しました', { dropped, sealed });
    } catch (err) {
      log.error('システムログの入れ替えで例外が発生しました', { err });
    }
  }
  // 長く使われない会社の片付け（第23.3節）。180 日で管理者に知らせ、さらに 30 日で解約済みにする。クラウドの形だけ
  if (!onsite && Date.now() - lastIdleWatch >= IDLE_WATCH_INTERVAL_MS) {
    lastIdleWatch = Date.now();
    try {
      const done = await idleWatchTick({
        store: signupIdleStore, log,
        notifyAdmins: async (tenantId, title, body) => {
          for (const u of (await repo.listUsers(tenantId)).filter((x) => x.status === 'active' && x.roles.includes('admin'))) {
            await repo.createNotification({ id: randomUUID(), tenantId, userId: u.id, kind: 'service', title, body, runId: null, readAt: null, createdAt: new Date().toISOString() });
          }
        },
      });
      if (done.length > 0) log.info('長く使われない会社の片付けを行いました', { notices: done.filter((x) => x.action === 'notice').length, cancelled: done.filter((x) => x.action === 'cancelled').length });
    } catch (err) {
      log.warn('長く使われない会社の見回りに失敗しました', { err });
    }
  }
  // 解約から 90 日を過ぎた会社を消す（第23.3.3節）。取り消せないので、消してよいかはデータベースの関数がもう一度確かめる
  if (Date.now() - lastClosingPurge >= CLOSING_PURGE_INTERVAL_MS) {
    lastClosingPurge = Date.now();
    await purgeClosedTenants({ store: closingStore, files, decrypt: (s) => box.decrypt(s), log })
      .catch((err) => log.error('解約した会社の削除の見回りで例外が発生しました', { err }));
  }
  // 待っている証拠保全を 1 つずつ作る（待ち行列を止めないよう並べて行う。第16.10.5節）
  if (!evidenceBusy && Date.now() - lastEvidenceCheck >= EVIDENCE_CHECK_MS) {
    lastEvidenceCheck = Date.now();
    evidenceBusy = true;
    void evidence.tick().catch((err) => log.error('証拠保全で例外が発生しました', { err })).finally(() => { evidenceBusy = false; });
  }

  // 権限区画を持つ前に作った承認に、業務の定義から区画を埋める（起動のあと一度だけ。第9.2.3節、移行 138）。
  // 数が多いと時間がかかるため、待ち行列を止めないよう並べて行う（埋まるまでの判断は、実行エンジンが定義の区画で確かめる）
  if (!approvalCompartmentsFilled) {
    approvalCompartmentsFilled = true;
    void fillApprovalCompartments(repo, resolveDefinition)
      .then((filled) => { if (filled > 0) log.info('承認に権限区画を埋めました', { filled }); })
      .catch((err) => log.error('承認に権限区画を埋められませんでした', { err }));
  }

  // ワーカーが段の途中で止まった実行（再起動・障害）を、止まった段から再開する（仕様書 第9.3節・第17章）
  if (Date.now() - lastRunRecoveryCheck >= RUN_RECOVERY_INTERVAL_MS) {
    lastRunRecoveryCheck = Date.now();
    try {
      for (const r of await repo.recoverStaleRuns(new Date(Date.now() - RUN_STALE_MS), RUN_RECOVERIES)) {
        if (r.resumed) log.info('途中で止まった実行を、止まった段から再開します', { runId: r.id, tenantId: r.tenantId });
        else log.warn('途中で何度も止まった実行を、失敗にしました', { runId: r.id, tenantId: r.tenantId });
      }
    } catch (err) {
      log.error('止まった実行の見回りで例外が発生しました', { err });
    }
  }

  // 待っている実行を、空きがあるだけ取り出して走らせる。終わるのを待たずに、見回りを続ける
  try {
    if ((await lanes.fill()) > 0) handled = true;
  } catch (err) {
    log.error('待っている実行を取り出せませんでした', { err });
  }
  // 名刺を 1 枚読み取る（第27.4節）。業務の実行と同じ間隔で見る
  try {
    if (await withAiUsage({ purpose: 'worker:cards' }, () => cards.processNext())) handled = true;
    // 読み取る名刺が無いときだけ、これまでの名刺の裏を 1 枚読み直す（英語の表記と裏の文を足す。第27.5.1節、Q-216）
    else if (await withAiUsage({ purpose: 'worker:cards' }, () => cards.readOldBack())) handled = true;
  } catch (err) {
    log.error('名刺の読み取りで例外が発生しました', { err });
  }
  // 外部のアプリからの配信（第13.4.4節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastDeliveryCheck >= DELIVERY_INTERVAL_MS) {
    lastDeliveryCheck = Date.now();
    const readMail = Date.now() - lastDeliveryMailCheck >= DELIVERY_MAIL_INTERVAL_MS;
    if (readMail) lastDeliveryMailCheck = Date.now();
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        if (readMail) await deliveries.readMail(tenantId);
        if ((await deliveries.tick(tenantId)) > 0) handled = true;
      } catch (err) {
        log.warn('配信の見回りで例外が発生しました', { tenantId, err: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  // 承認されたまとめてのメールを 1 通送る（第27.9.1節）。1 つのまとめてのメールは数秒おきに送る
  try {
    if (await bulkMail.processNext(connector, async (tenantId) => appUrl((await repo.findTenantById(tenantId))?.subdomain ?? ''))) handled = true;
  } catch (err) {
    log.error('まとめてのメールの送信で例外が発生しました', { err });
  }
  if (Date.now() - lastCardPurge >= CARD_PURGE_INTERVAL_MS) {
    lastCardPurge = Date.now();
    try {
      const n = await cards.purgeExpired();
      if (n > 0) log.info('期限を過ぎた名刺を消しました', { cards: n });
    } catch (err) {
      log.error('名刺の消去の見回りで例外が発生しました', { err });
    }
  }
  if (Date.now() - lastLeftPeople >= LEFT_PEOPLE_INTERVAL_MS) {
    lastLeftPeople = Date.now();
    try {
      const r = await leftPeople.sweep(new Date());
      if (r.stopped + r.purged > 0) log.info('退職した人の後始末をしました', r);
    } catch (err) {
      log.error('退職した人の後始末の見回りで例外が発生しました', { err });
    }
  }
  if (Date.now() - lastDemoPurge >= DEMO_PURGE_INTERVAL_MS) {
    lastDemoPurge = Date.now();
    try {
      const purged = await demoStore.purgeDue();
      // 運営者が早く終えた体験は、データベースではもう消えている。ファイルの置き場は、ここでまとめて消す（何度消しても同じ）
      const recent = await demoStore.deletedSince(new Date(Date.now() - 26 * 3_600_000));
      for (const t of new Set([...purged, ...recent])) await files.removeTenant(t);
      if (purged.length > 0) log.info('期限の来た体験版の会社を消しました', { tenants: purged.length });
    } catch (err) {
      log.error('体験版の会社の削除の見回りで例外が発生しました', { err });
    }
  }
  if (Date.now() - lastKnowledgeEmbed >= KNOWLEDGE_EMBED_INTERVAL_MS) {
    lastKnowledgeEmbed = Date.now();
    try {
      const r = await knowledgeEmbedder.tick();
      if (r.embedded + r.failed > 0) log.info('知識の節を埋め込みました', r);
    } catch (err) {
      log.error('知識の埋め込みの見回りで例外が発生しました', { err });
    }
    try {
      const r = await memoryEmbedder.tick();
      if (r.embedded + r.failed > 0) log.info('記憶と会話の要約を埋め込みました', r);
    } catch (err) {
      log.error('記憶の埋め込みの見回りで例外が発生しました', { err });
    }
  }
  if (Date.now() - lastGoogleContactsSync >= GOOGLE_CONTACTS_INTERVAL_MS) {
    lastGoogleContactsSync = Date.now();
    try {
      const r = await googleContacts.tick(cardsAccess(repo));
      if (r.updated + r.added > 0) log.info('名刺を Google の連絡先に写しました', r);
    } catch (err) {
      log.error('Google の連絡先の見回りで例外が発生しました', { err });
    }
  }
  if (Date.now() - lastSignatureCheck >= SIGNATURE_INTERVAL_MS) {
    lastSignatureCheck = Date.now();
    try {
      const { applied } = await signatures.tick(new Date());
      if (applied > 0) log.info('メールの署名から名刺を新しくしました', { contacts: applied });
    } catch (err) {
      log.error('メールの署名の見回りで例外が発生しました', { err });
    }
  }

  // 在庫の Web への公開を、日本時間の日付が変わったら作り直す（第29.12.1節）。使用期限を過ぎた数を外す
  {
    const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    if (publicationRefreshedOn !== today) {
      publicationRefreshedOn = today;
      try {
        const n = (await inventoryPublisher?.refreshAll(new Date())) ?? 0;
        if (n > 0) log.info('在庫の公開を作り直しました', { tenants: n });
      } catch (err) {
        log.error('在庫の公開の作り直しで例外が発生しました', { err });
      }
    }
  }

  // 在庫の毎朝の見直し（第29.14節）。日本時間の決まった時刻を過ぎたら、その日 1 回だけ
  {
    const jst = new Date(Date.now() + 9 * 3_600_000);
    const today = jst.toISOString().slice(0, 10);
    if (inventoryWatchedOn !== today && jst.getUTCHours() >= INVENTORY_WATCH_HOUR) {
      inventoryWatchedOn = today;
      try {
        const n = (await inventoryWatch?.dailyAll(new Date())) ?? 0;
        if (n > 0) log.info('在庫の見張りの知らせを送りました', { notifications: n });
      } catch (err) {
        log.error('在庫の見張りで例外が発生しました', { err });
      }
    }
  }

  // 有給の付与と取得義務の見回り（第30.7.1節）と労務の期限の知らせ（第30.19.1節）。会社ごとの失敗はほかの会社を止めない
  {
    const jst = new Date(Date.now() + 9 * 3_600_000);
    const today = jst.toISOString().slice(0, 10);
    // 会社の一覧が読めたときだけ「今日は済んだ」にする（データベースが切れていたら、次の回に見回り直す）
    const tenants = leaveWatchedOn !== today && jst.getUTCHours() >= INVENTORY_WATCH_HOUR
      ? await repo.listTenantIds().catch((err) => { log.warn('有給と労務の期限の見回りで、会社の一覧を読めませんでした。次の回に見回り直します', { err }); return null; })
      : null;
    if (tenants) {
      leaveWatchedOn = today;
      let n = 0;
      for (const tenantId of tenants) {
        try {
          n += await attendance.daily(tenantId);
          n += await laborCalendar.daily(tenantId);
        } catch (err) {
          log.warn('有給と労務の期限の見回りに失敗しました', { tenantId, err });
        }
      }
      if (n > 0) log.info('有給の取得義務と労務の期限を知らせました', { notifications: n });
    }
  }

  // サイネージの見回り（第31.5.1節）。ふだん動いている時間帯に 5 分つながらない画面を知らせる。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastSignageCheck >= SIGNAGE_INTERVAL_MS) {
    lastSignageCheck = Date.now();
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const r = await signage.sweep(tenantId);
        if (r.notified > 0) log.info('つながらないサイネージの画面を知らせました', { tenantId, screens: r.notified });
        const p = await signageInterrupts.sweep(tenantId);
        if (p.texts + p.rows > 0) log.info('サイネージの割り込みの文と古い行を消しました', { tenantId, texts: p.texts, rows: p.rows });
        // 在庫の入荷の案内は 3 日で外す（第31.6.7節）
        const stock = await sweepStockNotices(signage, tenantId);
        if (stock > 0) log.info('サイネージの在庫の案内を外しました', { tenantId, notices: stock });
      } catch (err) {
        log.warn('サイネージの見回りに失敗しました', { tenantId, err });
      }
    }
  }

  // 問い合わせの見張り（第33.7節）。期限の前の日・期限を過ぎたとき・手つかずを知らせ、90 日を過ぎた原文を消す
  if (Date.now() - lastInquiryCheck >= INQUIRY_INTERVAL_MS) {
    lastInquiryCheck = Date.now();
    try {
      const r = await withAiUsage({ purpose: 'worker:inquiries' }, () => inquiryWatch.tick(new Date()));
      if (r.notified + r.forgotten > 0) log.info('問い合わせの期限を知らせ、古い原文を消しました', { notified: r.notified, forgotten: r.forgotten });
    } catch (err) {
      log.warn('問い合わせの見張りに失敗しました', { err });
    }
  }

  // 問い合わせの窓口のアカウントのメールを読む（第33.18節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastInquiryMailCheck >= INQUIRY_MAIL_INTERVAL_MS) {
    lastInquiryMailCheck = Date.now();
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const r = await inquiries.ingest(tenantId, new Date());
        if (r.created + r.appended + r.skipped + r.sent > 0) log.info('問い合わせの窓口のメールを読みました', { tenantId, ...r });
      } catch (err) {
        log.warn('問い合わせの窓口のメールを読めませんでした', { tenantId, err: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  // 競合の分析の作業（第36.18節）。待っている作業を 1 つ取り、終わるのを待たずに次へ進む
  if (Date.now() - lastCompetitorCheck >= COMPETITOR_INTERVAL_MS) {
    lastCompetitorCheck = Date.now();
    try {
      await withAiUsage({ purpose: 'worker:competitors' }, () => competitorWatch.tick());
    } catch (err) {
      log.warn('競合の分析の作業を始められませんでした', { err });
    }
  }

  // お知らせの予約の時刻と期間の後（第35.17節）
  if (Date.now() - lastAnnouncementCheck >= ANNOUNCEMENT_INTERVAL_MS) {
    lastAnnouncementCheck = Date.now();
    try {
      const r = await withAiUsage({ purpose: 'worker:announcements' }, () => announcements.tick(new Date()));
      if (r.published + r.ended > 0) log.info('お知らせの予約を出し、期間の後を片付けました', { published: r.published, ended: r.ended });
    } catch (err) {
      log.warn('お知らせの見回りに失敗しました', { err });
    }
  }

  // メールの見回り（第9.5.1.1節）。1 人ずつ 15 分たっていれば見る（間隔はこの関数が人ごとに確かめる）。終わるのを待たない
  if (!mailBusy && Date.now() - lastMailPoll >= MAIL_POLL_MS) {
    lastMailPoll = Date.now();
    mailBusy = true;
    void (async () => {
      const tenants = (await repo.listTenantIds()).filter((id) => connector.sourceFor(id) !== 'mock');
      return withAiUsage({ purpose: 'worker:mail' }, () => mailWatch.tick(tenants, new Date()));
    })().catch((err: unknown) => log.warn('メールの見回りに失敗しました', { err })).finally(() => { mailBusy = false; });
  }

  // 販売の書類と受注: メールに届いた注文書の取り込み（第42.13.1節）と、朝の締めの請求書の下書き・納期の見張り（第42.13.2節・第42.13.3節）
  if (Date.now() - lastSalesMail >= SALES_MAIL_INTERVAL_MS) {
    lastSalesMail = Date.now();
    try {
      const n = await withAiUsage({ purpose: 'worker:sales-mail' }, () => salesWatch.mailTick(new Date()));
      if (n > 0) log.info('メールに届いた注文書を受注に入れました', { imported: n });
    } catch (err) {
      log.warn('注文書のメールの見回りに失敗しました', { err });
    }
  }
  if (Date.now() - lastSalesMorning >= SALES_MORNING_INTERVAL_MS) {
    lastSalesMorning = Date.now();
    try {
      const r = await salesWatch.morningTick(new Date());
      if (r.drafts + r.due > 0) log.info('締めの請求書の下書きを作り、納期の近い受注を知らせました', { drafts: r.drafts, due: r.due });
    } catch (err) {
      log.warn('販売の書類と受注の朝の見回りに失敗しました', { err });
    }
  }

  // 契約の解約の申し出の期限と終わりの知らせ、自動更新の繰り越し（第38.6節）
  if (Date.now() - lastContractCheck >= CONTRACT_INTERVAL_MS) {
    lastContractCheck = Date.now();
    try {
      const r = await contracts.tick(new Date());
      if (r.notified + r.renewed > 0) log.info('契約の期限を知らせ、自動更新を進めました', { notified: r.notified, renewed: r.renewed });
    } catch (err) {
      log.warn('契約の期限の見張りに失敗しました', { err });
    }
  }

  // 補助金・助成金の月の調べものと、「気になる」にした制度の締め切りの知らせ（第39.7節）と、公募の変更の読み直し（第39.18節）
  if (Date.now() - lastSubsidyCheck >= SUBSIDY_INTERVAL_MS) {
    lastSubsidyCheck = Date.now();
    try {
      const r = await withAiUsage({ purpose: 'worker:subsidies' }, () => subsidies.tick(new Date()));
      if (r.searched + r.reminded + r.changed > 0) log.info('補助金・助成金を調べ、締め切りと公募の変更を知らせました', { searched: r.searched, reminded: r.reminded, changed: r.changed });
    } catch (err) {
      log.warn('補助金・助成金の見張りに失敗しました', { err });
    }
  }

  // 意思決定支援の相談を受け持ち、討論を裏で進める（第43.11.2節。止まったワーカーの相談も、続きから受け持つ）
  if (Date.now() - lastDecisionPoll >= DECISION_POLL_MS) {
    lastDecisionPoll = Date.now();
    try {
      const n = await decisionRunner.poll();
      if (n > 0) log.info('意思決定支援の討論を受け持ちました', { started: n, running: decisionRunner.size });
    } catch (err) {
      log.warn('意思決定支援の相談を受け持てませんでした', { err });
    }
    // 記録したばかりの判断の、確かめることを裏で作る（第43.20.5節）
    decisionRunner.makeChecks();
  }
  // 決めたことの目安の見張りと振り返り（1 時間に 1 回。第43.20.6節）。推論を待つので、裏で動かして見回りを止めない
  if (!decisionPatrol && Date.now() - lastDecisionPatrol >= DECISION_PATROL_INTERVAL_MS) {
    lastDecisionPatrol = Date.now();
    decisionPatrol = decisionRunner.patrol().catch((err: unknown) => log.warn('決めたことの振り返りができませんでした', { err })).finally(() => { decisionPatrol = null; });
  }
  if (Date.now() - lastDecisionPurge >= DECISION_PURGE_INTERVAL_MS) {
    lastDecisionPurge = Date.now();
    try {
      const n = await decisions.purge(new Date());
      if (n > 0) log.info('ゴミ箱の意思決定支援の相談を消しました', { purged: n });
    } catch (err) {
      log.warn('ゴミ箱の意思決定支援の相談を消せませんでした', { err });
    }
  }

  if (Date.now() - lastSiteEditPurge >= SITE_EDIT_PURGE_INTERVAL_MS) {
    lastSiteEditPurge = Date.now();
    try {
      let n = 0;
      for (const id of await repo.listTenantIds({ closed: true })) n += await siteUpdates.purgeOld(id);
      if (n > 0) log.info('90 日を過ぎたサイトの直しの本文を消しました', { purged: n });
    } catch (err) {
      log.warn('サイトの直しの本文を消せませんでした', { err });
    }
  }

  // AI の受付（第56章）。受付を切った会社は処理の中で飛ばす。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastReceptionSweep >= RECEPTION_SWEEP_INTERVAL_MS) {
    lastReceptionSweep = Date.now();
    for (const id of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const r = await reception.sweep(id);
        if (r.escalated + r.noResponse > 0) log.info('返事の無い受付を見回りました', { tenantId: id, ...r });
      } catch (err) {
        log.warn('返事の無い受付を見回れませんでした', { tenantId: id, err });
      }
    }
  }
  if (Date.now() - lastReceptionDevices >= RECEPTION_DEVICE_INTERVAL_MS) {
    lastReceptionDevices = Date.now();
    for (const id of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const n = await receptionDevices.sweep(id);
        if (n > 0) log.info('つながらない受付の端末を知らせました', { tenantId: id, devices: n });
      } catch (err) {
        log.warn('受付の端末を見回れませんでした', { tenantId: id, err });
      }
    }
  }
  if (Date.now() - lastReceptionCalendar >= RECEPTION_CALENDAR_INTERVAL_MS) {
    lastReceptionCalendar = Date.now();
    for (const id of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        if (!await googleAgent.patrol.turn({ tenantId: id, userId: '' }, 'calendar', 'reception', new Date())) continue;
        const r = await reception.syncCalendar(id);
        if (r.added + r.removed > 0) log.info('カレンダーの予定から来訪の予定を作りました', { tenantId: id, ...r });
      } catch (err) {
        log.warn('カレンダーの予定から来訪の予定を作れませんでした', { tenantId: id, err });
      }
    }
  }
  if (Date.now() - lastReceptionPurge >= RECEPTION_PURGE_INTERVAL_MS) {
    lastReceptionPurge = Date.now();
    try {
      let n = 0;
      for (const id of await repo.listTenantIds({ closed: true })) n += await reception.purge(id);
      if (n > 0) log.info('残す日数を過ぎた来訪の記録を消しました', { purged: n });
    } catch (err) {
      log.warn('来訪の記録を消せませんでした', { err });
    }
  }
  if (Date.now() - lastExpensePurge >= EXPENSE_PURGE_INTERVAL_MS) {
    lastExpensePurge = Date.now();
    for (const id of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const n = await expenses.purge(id);
        // 規程が変わっていれば、経費の決まりを読み直す（第57.5.1節）
        if ((await repo.getTenantSettings(id)).expenses.enabled) await withAiUsage({ purpose: 'worker:expenses' }, () => expenses.refreshRules(id));
        if (n > 0) log.info('残す期間を過ぎた経費と領収書を消しました', { tenantId: id, purged: n });
      } catch (err) {
        log.warn('残す期間を過ぎた経費を消せませんでした', { tenantId: id, err });
      }
    }
  }

  // 締め日が近い、出していない経費の知らせ（第57.4節）
  if (Date.now() - lastExpenseRemind >= EXPENSE_REMIND_INTERVAL_MS) {
    lastExpenseRemind = Date.now();
    for (const id of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const n = await expenses.remind(id);
        if (n > 0) log.info('出していない経費があることを知らせました', { tenantId: id, people: n });
      } catch (err) {
        log.warn('出していない経費を知らせられませんでした', { tenantId: id, err });
      }
    }
  }

  // 会計: 請求書・経費・給与・明細の取り込み、締めていない月の知らせ、締めた月の読み（第58.5節・第58.8節）
  if (Date.now() - lastAccounting >= ACCOUNTING_INTERVAL_MS) {
    lastAccounting = Date.now();
    for (const id of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        if (!(await repo.getTenantSettings(id)).accounting.enabled) continue;
        const r = await withAiUsage({ purpose: 'worker:accounting' }, () => accounting.tick(id));
        if (r.added > 0 || r.notified || r.read) log.info('帳簿に記録を取り込みました', { tenantId: id, ...r });
      } catch (err) {
        log.warn('帳簿の定期の処理ができませんでした', { tenantId: id, err });
      }
    }
  }

  // お客様との関係: 記録の元から束ねる・許した人のメールと予定（30 分ごと）。フォローと AI のまとめ（1 日に 1 回。第60.5節・第60.7節）
  if (Date.now() - lastCrmSync >= CRM_SYNC_INTERVAL_MS) {
    lastCrmSync = Date.now();
    const jst = new Date(Date.now() + 9 * 3_600_000);
    const today = jst.toISOString().slice(0, 10);
    const daily = jst.getUTCHours() >= 8 && lastCrmDay !== today;
    if (daily) lastCrmDay = today;
    for (const id of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        // 取り消せる期間を過ぎた取り込みの、元に戻すための値を消す（顧客管理を切っていても）
        if (daily) await crm.tidyImports(id);
        if (!(await repo.getTenantSettings(id)).crm.enabled) continue;
        const r = await crm.sync(id);
        const mail = await crm.ingestPersonal(id);
        // 配った案内を、相手のお客様の記録に付ける（名刺をお客様と結んだ後に。第60.19.4節）
        const outreach = await crm.noteOutreach(id).catch((err: unknown) => { log.warn('配った案内を記録できませんでした', { tenantId: id, err }); return 0; });
        if (r.accounts > 0 || r.events > 0 || mail > 0 || outreach > 0) log.info('お客様の記録を束ねました', { tenantId: id, ...r, mail, outreach });
        // 満足度の答えに書かれた一言を読む（低い答えは、その日のうちに返事を下書きする。第60.19.5節）
        await withAiUsage({ purpose: 'worker:crm' }, () => crm.surveys!.readAnswers(id)).catch((err: unknown) => { log.warn('満足度の答えを読めませんでした', { tenantId: id, err }); return 0; });
        if (!daily) continue;
        const made = await withAiUsage({ purpose: 'worker:crm' }, async () => ({
          stages: await crm.ensureStages(id), merged: await crm.judgeSame(id), related: await crm.judgeRelations(id), summaries: await crm.refreshSummaries(id),
          // 案内の効果の数え直し（先月の振り返りに載せるので、その前に。第60.19.4節）
          outreach: await crm.patrolOutreach(id).catch((err: unknown) => { log.warn('案内の効果を数え直せませんでした', { tenantId: id, err }); return 0; }),
          // 確度の引き直し・月の初めの控え・競合との結び・先月の振り返り（月の初めの営業日。第60.18節）
          ...(await crm.patrolMonth(id)),
          // 満足度を聞く相手を選び、承認に回す（週に 1 回。第60.19.5節）
          asked: await crm.surveys!.weekly(id).catch((err: unknown) => { log.warn('満足度を聞く相手を選べませんでした', { tenantId: id, err }); return 0; }),
        }));
        const f = await crm.patrolFollowups(id);
        log.info('お客様のフォローを見ました', { tenantId: id, ...f, ...made });
      } catch (err) {
        log.warn('お客様の記録の定期の処理ができませんでした', { tenantId: id, err });
      }
    }
  }

  // プロジェクトの遅れの見回り（日本時間の 8 時と 13 時を過ぎたら、それぞれ 1 日に 1 回。第62.7節）と、
  // 作業に結んだものの出来事を記録に写すこと（10 分ごと。推論は使わない。第62.6節）、週の報告と振り返り（第62.18節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastProjectCheck >= PROJECT_CHECK_MS) {
    lastProjectCheck = Date.now();
    const jst = new Date(Date.now() + 9 * 3_600_000);
    const hour = jst.getUTCHours();
    const day = jst.toISOString().slice(0, 10);
    // 朝の分がまだなら、昼を過ぎていても朝の分から行う（ワーカーを昼に起こした日も、聞き取りと一言を欠かさない）。2 度目でも同じ知らせは送らない
    const slot: 'morning' | 'noon' | null = hour < 8 ? null : lastProjectSlot < `${day}:morning` ? 'morning' : hour >= 13 && lastProjectSlot < `${day}:noon` ? 'noon' : null;
    const key = slot ? `${day}:${slot}` : '';
    if (slot) lastProjectSlot = key;
    for (const id of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        if (!(await repo.getTenantSettings(id)).projects.enabled) continue;
        const copied = await projects.syncRefs(id);
        if (copied > 0) log.info('プロジェクトの作業に結んだものの出来事を記録しました', { tenantId: id, copied });
        // 週の報告（週の最後の営業日の 15 時過ぎ。同じ週に 2 度は送らない）と、完了にしたプロジェクトの振り返り（第62.18節）
        const w = await withAiUsage({ purpose: 'worker:projects' }, () => projects.weekly(id));
        if (w.projects > 0) log.info('プロジェクトの週の報告を送りました', { tenantId: id, ...w });
        const retros = await withAiUsage({ purpose: 'worker:projects' }, () => projects.retros(id));
        if (retros > 0) log.info('プロジェクトの振り返りを書きました', { tenantId: id, retros });
        // 本人のカレンダーの作業の期日と節目（第62.18.6節）と、意思決定支援の結論（第62.18.9節）
        const cal = await googleAgent.patrol.turn({ tenantId: id, userId: '' }, 'calendar-sync', 'projects', new Date()) ? await projects.syncCalendars(id) : { created: 0, updated: 0, removed: 0 };
        if (cal.created + cal.updated + cal.removed > 0) log.info('作業の期日をカレンダーに入れました', { tenantId: id, ...cal });
        const consulted = await projects.consults(id);
        if (consulted > 0) log.info('意思決定支援の結論をプロジェクトに記録しました', { tenantId: id, consulted });
        // 協力者の返事（M2Office が送ったスレッドだけ。第62.19.3節）
        const replies = await googleAgent.patrol.turn({ tenantId: id, userId: '' }, 'reply', 'projects', new Date())
          ? await withAiUsage({ purpose: 'worker:projects' }, () => projects.partnerReplies(id)) : 0;
        if (replies > 0) log.info('協力者の返事を読みました', { tenantId: id, replies });
        if (!slot) continue;
        const r = await withAiUsage({ purpose: 'worker:projects' }, () => projects.patrol(id, slot));
        if (r.alerts > 0 || r.asked > 0 || r.escalated > 0 || r.partners > 0) log.info('プロジェクトの遅れを見回りました', { tenantId: id, slot, ...r });
      } catch (err) {
        log.warn('プロジェクトの見回りができませんでした', { tenantId: id, err });
      }
    }
  }

  // 承認待ちのサイトのコメントを、会社の管理者に知らせる（第45.18.3節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastSiteCommentWatch >= SITE_COMMENT_WATCH_MS) {
    lastSiteCommentWatch = Date.now();
    for (const id of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const n = await siteUpdates.watchComments(id);
        if (n > 0) log.info('承認待ちのサイトのコメントを知らせました', { tenantId: id, count: n });
        // プラグイン・テーマ・本体の状態（週に 1 回。前の見回りの時刻は置き場で数える。第45.18.5節）
        const h = await siteUpdates.watchHealth(id);
        if (h > 0) log.info('サイトに更新が要るものを知らせました', { tenantId: id, count: h });
      } catch (err) {
        log.warn('サイトのコメントを見回れませんでした', { tenantId: id, err });
      }
    }
  }

  // ほかの CRM からの取り込みと取り消し（第60.19.2節）。多い表では時間がかかるので、終わるのを待たない。待っているものが無くなるまで続ける
  if (!crmImportBusy && Date.now() - lastCrmImportPoll >= CRM_IMPORT_POLL_MS) {
    lastCrmImportPoll = Date.now();
    crmImportBusy = true;
    void withAiUsage({ purpose: 'worker:crm' }, async () => {
      while (await crm.runNextImport()) log.info('お客様の取り込みを 1 つ進めました');
    }).catch((err: unknown) => {
      log.warn('お客様の取り込みを進められませんでした', { err });
    }).finally(() => { crmImportBusy = false; });
  }

  // 待っている動画を作る（第64.13節）。1 本に数分かかるので、終わるのを待たない。前の回が終わるまで次を始めない
  if (!mediaVideoBusy && Date.now() - lastMediaVideoPoll >= MEDIA_VIDEO_POLL_MS) {
    lastMediaVideoPoll = Date.now();
    mediaVideoBusy = true;
    void withAiUsage({ purpose: 'worker:media' }, () => mediaStudio.video.run()).then((n) => {
      if (n > 0) log.info('動画を作りました', { videos: n });
    }).catch((err: unknown) => {
      log.warn('動画の見回りに失敗しました', { err });
    }).finally(() => { mediaVideoBusy = false; });
  }

  // 資料を裏で置いて読む（第44.11節）。読むのに時間がかかるので、終わるのを待たない。前の回が終わるまで次を始めない
  if (!libraryBusy && Date.now() - lastLibraryPoll >= LIBRARY_POLL_MS) {
    lastLibraryPoll = Date.now();
    libraryBusy = true;
    void withAiUsage({ purpose: 'worker:library' }, async () => {
      const tenants: string[] = [];
      for (const id of await repo.listTenantIds()) {
        // 見本の接続口はプロセスごとのメモリーにあるので、見本の会社の資料は API のプロセスが扱う
        if (connector.sourceFor(id) !== 'mock' && (await repo.getTenantSettings(id)).library.enabled) tenants.push(id);
      }
      await libraryKeeper.tick(tenants);
      return library.tick(tenants);
    }).then((n) => {
      if (n > 0) log.info('資料を整理しました', { items: n });
    }).catch((err: unknown) => {
      log.warn('資料の整理に失敗しました', { err });
    }).finally(() => { libraryBusy = false; });
  }

  // 資料のメールの添付を見る（第44.4節）。前の回が終わるまで次を始めない
  if (!libraryMailBusy && Date.now() - lastLibraryMailPoll >= LIBRARY_MAIL_POLL_MS) {
    lastLibraryMailPoll = Date.now();
    libraryMailBusy = true;
    void (async () => {
      const tenants: string[] = [];
      for (const id of await repo.listTenantIds()) {
        // 見本の会社は API のプロセスが扱う（見本の接続口はプロセスごとのメモリーにある）
        if (connector.sourceFor(id) !== 'mock' && (await repo.getTenantSettings(id)).library.enabled) tenants.push(id);
      }
      // やり取りの要約で AI を使う（第44.18節）。会社の AI の利用量に数える
      return withAiUsage({ purpose: 'worker:library' }, () => libraryMail.tick(tenants));
    })().then((n) => {
      if (n > 0) log.info('メールの添付とやり取りを資料に入れました', { items: n });
    }).catch((err: unknown) => {
      log.warn('メールの添付の取り込みに失敗しました', { err });
    }).finally(() => { libraryMailBusy = false; });
  }

  // 最後に貯めた日から有効期限の日数がたった会員のポイントを失効させる（第40.6節）
  if (Date.now() - lastMemberExpiry >= MEMBER_EXPIRY_INTERVAL_MS) {
    lastMemberExpiry = Date.now();
    try {
      const expired = await members.tick(new Date());
      if (expired > 0) log.info('会員のポイントを失効させました', { members: expired });
    } catch (err) {
      log.warn('会員のポイントの失効に失敗しました', { err });
    }
  }

  // 掲示の期間が終わった販促物を、作った人に知らせる（第41.8節。会員と同じ 1 時間ごとに見る）
  if (Date.now() - lastPrintCheck >= MEMBER_EXPIRY_INTERVAL_MS) {
    lastPrintCheck = Date.now();
    try {
      const told = await printDesigns.tick(new Date());
      if (told > 0) log.info('掲示の期間が終わった販促物を知らせました', { designs: told });
    } catch (err) {
      log.warn('販促物の見張りに失敗しました', { err });
    }
    // 90 日使っていない画像の部品を消す（第64.16節）。できあがった画像は残る
    try {
      const removed = await mediaStudio.tick(new Date());
      if (removed > 0) log.info('使わなくなった画像の部品を片付けました', { removed });
    } catch (err) {
      log.warn('画像の部品の片付けに失敗しました', { err });
    }
  }

  // 終わって 1 年を過ぎた予約を消す（第37.11節）
  if (Date.now() - lastReservationPurge >= RESERVATION_PURGE_INTERVAL_MS) {
    lastReservationPurge = Date.now();
    try {
      const removed = await reservations.tick(new Date());
      if (removed > 0) log.info('終わって 1 年を過ぎた予約を消しました', { removed });
    } catch (err) {
      log.warn('終わった予約の片付けに失敗しました', { err });
    }
  }

  // つないだ Google の会議室の返事と、Google の側で動かした・消した予定に、予約を合わせる（第37.19.3節）
  if (Date.now() - lastRoomFollow >= ROOM_FOLLOW_INTERVAL_MS) {
    lastRoomFollow = Date.now();
    const all = Date.now() - lastRoomFollowAll >= ROOM_FOLLOW_ALL_MS;
    if (all) lastRoomFollowAll = Date.now();
    try {
      const changed = await reservations.followRooms(all, new Date());
      if (changed > 0) log.info('会議室の予約を Google に合わせました', { changed });
    } catch (err) {
      log.warn('会議室の予約の見直しに失敗しました', { err });
    }
  }

  // コラムのサイネージ用の画像を作り、期間の過ぎた組を外す（第32.18.6節）
  if (Date.now() - lastColumnSignageCheck >= COLUMN_SIGNAGE_INTERVAL_MS) {
    lastColumnSignageCheck = Date.now();
    try {
      const n = await withAiUsage({ purpose: 'worker:columns' }, () => columnSignage.tick(new Date()));
      if (n > 0) log.info('コラムのサイネージ用の画像を作りました', { sets: n });
    } catch (err) {
      log.warn('コラムのサイネージ用の画像の見回りに失敗しました', { err });
    }
  }

  // コラムの作成の予約・予定表・テーマ案（第32.18.4節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastColumnPlanCheck >= COLUMN_PLAN_INTERVAL_MS) {
    lastColumnPlanCheck = Date.now();
    try {
      const r = await withAiUsage({ purpose: 'worker:columns' }, () => columnPlanner.tick(new Date()));
      if (r.themes + r.prepared + r.skipped + r.placed > 0) log.info('コラムの予約・予定表・テーマ案を見回りました', r);
    } catch (err) {
      log.warn('コラムの作成の見回りに失敗しました', { err });
    }
  }

  // Webの分析の月の便り（第34.18節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastWebReviewCheck >= WEB_REVIEW_INTERVAL_MS) {
    lastWebReviewCheck = Date.now();
    try {
      const r = await withAiUsage({ purpose: 'worker:web-review' }, () => webReview.tick(new Date()));
      if (r.created + r.checked > 0) log.info('Web の月の便りを作り、直すべき所を探しました', { created: r.created, checked: r.checked });
    } catch (err) {
      log.warn('Webの分析の見回りに失敗しました', { err });
    }
  }
  // 効果のレポート（第6.7.13節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastEffectCheck >= EFFECT_INTERVAL_MS) {
    lastEffectCheck = Date.now();
    try {
      const r = await withAiUsage({ purpose: 'worker:effect' }, () => effect.tick(new Date()));
      if (r.created > 0) log.info('効果のレポートを作りました', { created: r.created });
    } catch (err) {
      log.warn('効果のレポートの見回りに失敗しました', { err });
    }
  }

  // 会社の決まりの見直し（第63.19節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastCompanyRuleReview >= COMPANY_RULE_REVIEW_INTERVAL_MS) {
    lastCompanyRuleReview = Date.now();
    try {
      const r = await companyRules.tick(new Date());
      if (r.notified > 0) log.info('会社の決まりの見直しを知らせました', { tenants: r.notified });
    } catch (err) {
      log.warn('会社の決まりの見直しの見回りに失敗しました', { err });
    }
  }

  // 制度の見回り（ローカルの形だけ。第59.13節）
  if (onsiteLaw && !onsiteLawRunning && Date.now() - lastOnsiteLaw >= ONSITE_LAW_INTERVAL_MS) {
    lastOnsiteLaw = Date.now();
    onsiteLawRunning = true;
    void onsiteLaw().catch((err) => log.warn('制度の見回りで例外が発生しました', { err })).finally(() => { onsiteLawRunning = false; });
  }

  // 制度の変更の知らせ（第59.12.7節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastLawNotice >= LAW_NOTICE_INTERVAL_MS) {
    lastLawNotice = Date.now();
    try {
      const r = await lawBulletins.tick(new Date());
      if (r.notified > 0) log.info('制度の変更を会社に知らせました', { tenants: r.notified });
    } catch (err) {
      log.warn('制度の変更の知らせの見回りに失敗しました', { err });
    }
  }

  // 秘書が学んだことの整理（第11.11.4節）。会社ごとの失敗はほかの会社を止めない
  if (Date.now() - lastConsolidateCheck >= CONSOLIDATE_INTERVAL_MS) {
    lastConsolidateCheck = Date.now();
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        const now = new Date();
        if (!(await consolidator.due(tenantId, now))) continue;
        const r = await withAiUsage({ purpose: 'worker:knowledge' }, () => consolidator.run(tenantId, now));
        log.info('秘書が学んだことを整理しました', { tenantId, knowledge: r.knowledge, memories: r.memories, purged: r.purged });
      } catch (err) {
        log.warn('秘書が学んだことの整理に失敗しました', { tenantId, err });
      }
    }
  }

  // 本人の像と案件ノートを作る・書き足す（第11.13.1節・第11.13.5節）。答えられなかった問いの週 1 回の見直し（第11.13.6節）
  if (Date.now() - lastProfileCheck >= PROFILE_INTERVAL_MS) {
    lastProfileCheck = Date.now();
    try {
      const r = await withAiUsage({ purpose: 'worker:cases' }, () => cases.tick(new Date()));
      if (r.users > 0) log.info('案件ノートを書き足しました', r);
    } catch (err) {
      log.warn('案件ノートの見回りに失敗しました', { err });
    }
    for (const tenantId of await repo.listTenantIds().catch(() => [] as string[])) {
      try {
        if (await knowledgeGaps.due(tenantId, new Date())) {
          const r = await knowledgeGaps.weekly(tenantId, new Date());
          if (r.answered + r.open > 0) log.info('答えられなかった問いを見直しました', { tenantId, ...r });
        }
      } catch (err) {
        log.warn('答えられなかった問いの見直しに失敗しました', { tenantId, err });
      }
      // サイトのチャットの QA の案（第51.13.1節）。週に 1 回、月曜の 8 時を過ぎてから、答えられなかった質問から作って管理者に知らせる
      try {
        if (await siteChat.qaDraftsDue(tenantId, new Date())) {
          const n = await withAiUsage({ purpose: 'worker:site-chat' }, () => siteChat.draftQaFromHistory(tenantId, new Date()));
          if (n > 0) log.info('サイトのチャットの QA の案を作りました', { tenantId, count: n });
        }
      } catch (err) {
        log.warn('サイトのチャットの QA の案を作れませんでした', { tenantId, err });
      }
    }
    try {
      const r = await withAiUsage({ purpose: 'worker:profile' }, () => profiles.tick(new Date()));
      if (r.built > 0) log.info('本人の像を作りました', { built: r.built });
    } catch (err) {
      log.warn('本人の像の見回りに失敗しました', { err });
    }
  }

  // 業務と秘書のイベントを 1 件処理する（第10.13節）。業務の実行と同じ間隔で見る
  try {
    const outcome = await conductor.tick(new Date());
    if (outcome) {
      handled = true;
      if (outcome.action === 'learned' && (outcome.learned > 0 || outcome.promoted > 0)) {
        log.info('秘書がその場で学びました', { tenantId: outcome.event.tenantId, kind: outcome.event.kind, learned: outcome.learned, promoted: outcome.promoted });
      }
    }
  } catch (err) {
    log.error('秘書の受け手で例外が発生しました', { err });
  }

  if (!handled) await sleep(POLL_INTERVAL_MS);
}

await patrolLoop({ running: () => running, once: patrolOnce, sleep, log });

// 進めている実行が終わるのを待ってから、接続を閉じる
if (lanes.size > 0) log.info('進めている実行が終わるのを待っています', { runs: lanes.size });
await lanes.drain();

log.info('停止しました');
await repo.close();
await contactStore.close();

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** サービス本体の版（ルートの package.json。競合の分析が読むときの名乗りに入れる）。 */
function appVersion(): string {
  try {
    return (JSON.parse(readFileSync(appPath('package.json'), 'utf8')) as { version?: string }).version ?? '0';
  } catch {
    return '0';
  }
}
