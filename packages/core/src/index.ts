/**
 * @file `@m2office/core` の公開窓口。外から使うものをここでまとめて書き出す。
 *
 * ドメインロジックのみを置く。HTTP・フレームワーク・画面に依存しない。
 * API とワーカーの双方から同じロジックを呼ぶ。
 *
 * @see 仕様書 第20.5節 リポジトリ構成
 */

export {
  createLogger, createLoggerFromEnv, silentLogger, LOG_LEVELS, attachLogSink,
  type Logger, type LogLevel, type LogFields, type LoggerOptions, type LogSink,
} from './log/logger.js';
export { SystemLogSink, logRow, type LogQuery } from './log/db-sink.js';
export {
  PostgresSystemLogStore, chainOf, EVIDENCE_CHUNK_BYTES, SYSTEM_LOG_KEEP_DAYS,
  type SystemLogLine, type SystemLogFilter, type SystemLogDigest, type EvidencePackage,
} from './log/store.js';
export { EvidenceBuilder, type EvidenceBuilderDeps, type EvidenceFile } from './log/evidence.js';
export { parseLogFilter, logLinesCsv, logExportZip, SYSTEM_LOG_PAGE, SYSTEM_LOG_EXPORT_MAX } from './log/export.js';

export * from './llm/provider.js';
export { StubLlmProvider, stubEmbedding, STUB_EMBEDDING_CONCEPTS } from './llm/stub.js';
export { AI_NOT_CONFIGURED_MESSAGE, AiNotConfiguredError, UnconfiguredLlmProvider, UnconfiguredResearchProvider, aiAvailable } from './llm/unconfigured.js';
export { LocalLlmProvider, localLlmFromEnv, type LocalLlmConfig } from './llm/local.js';
export {
  deploymentFromEnv, effectiveAiPolicy, isLocalPolicy, externalAiAllowed, PolicyBlockedLlmProvider, PolicyBlockedResearchProvider,
  AiPolicyBlockedError, LOCAL_AI_NOT_CONFIGURED, type Deployment, type AiKind,
} from './llm/policy.js';
export { OpenAiCompatibleProvider, LlmRequestError, isBalanceError, evalFlex, DEFAULT_EMBEDDING_MODEL, transcribePrompt, type FlexOptions } from './llm/gemini.js';
export type { GeminiModelMap } from './llm/gemini.js';
export { AI_WAIT_MS, aiWait } from './llm/wait.js';
export { jsonPart } from './llm/json.js';
export { MATERIAL_CHARS, MATERIAL_CHARS_LOCAL, material, materialParts } from './llm/material.js';
export { CUT_NOTE, LlmCutOffError, settleLlm } from './llm/settle.js';

export type {
  Repository, AgentEvent, Plan, PlanStep, DisabledConnectorTool, TenantConnection, KnowledgeHit, KnowledgeItem, KnowledgeSearchResult, KnowledgeSectionView, RunStatRow, InstalledExtension, PrivateExtension, PrivateExtensionSource, CompartmentAssignment,
  CredentialKind, TenantCredential, GoogleConnection, UserPhoto, AuditQuery, DecidedApproval, ConnectionSecret, UserConnection, Memory, MemoryKind, UserProfile, MemoryEmbedItem, CaseNote, LiveRecording, QuoteItem, QuoteRecord, ScheduleRequest, ScheduleCandidate,
} from './repository/types.js';
export { PostgresRepository } from './repository/postgres.js';
export { createPool, watchPool, installPoolLogger, describePoolError, assertDatabaseConfigured, isTransientDbError, keepAliveOnTransientErrors, type PoolOptions } from './repository/pool.js';
export { canViewRun, decidableBy, withCompartments, type RunViewer } from './engine/run-access.js';
export { fillApprovalCompartments } from './engine/approval-compartments.js';
export * from './conversations/rotation.js';
export * from './voice/provider.js';
export { GeminiLiveProvider } from './voice/gemini-live.js';
export { MockVoiceProvider } from './voice/mock.js';
export { tidyTranscript } from './voice/transcript.js';
export * from './memory/learn.js';
export * from './memory/team.js';
export * from './memory/kinds.js';
export { READ_ANSWER, READ_OPEN, parseReading, readRequest, readingPrompt, type Reading, type ReadingChoice, type ReadingInput } from './secretary/reading.js';
export * from './memory/promotion.js';
export * from './memory/work.js';
export * from './memory/profile.js';
export * from './memory/embed.js';
export * from './memory/cases.js';
export * from './memory/feature-learning.js';
export * from './memory/corrections.js';
export * from './dashboard/presence.js';
export * from './notify/sender.js';
export * from './notify/delivery.js';
export * from './notify/google-chat.js';
export * from './notify/slack.js';
export * from './notify/list.js';
export * from './notify/preferences.js';
export * from './retention/google-data.js';
export * from './retention/revocation.js';
export * from './health/index.js';
export * from './knowledge/index.js';

export {
  buildConnector, MockWorkspaceConnector, GoogleWorkspaceConnector, TenantRoutingConnector, ConnectorUnavailableError,
  GOOGLE_API_ENDPOINTS, GoogleTokenSource, type GoogleApiEndpoints, type ConnectorDeps,
  agentGoogleGrant,
} from './connectors/index.js';
export {
  HttpMcpClient, MCP_TIMEOUT_MS, MCP_CALL_TIMEOUT_MS, MCP_RESULT_LIMIT, argsFromInputSchema,
  type McpClient, type McpToolInfo, type McpCallResult,
} from './connectors/mcp.js';
export {
  discoverOAuthEndpoints, registerOAuthClient, buildConnectionAuthUrl, exchangeConnectionCode, refreshConnectionToken, fetchAccountLabel,
  revokeConnectionToken, ConnectionOAuthError, type OAuthEndpoints, type OAuthTokens,
} from './connectors/oauth.js';
export { CONNECTION_PRESETS, presetById, scopesForTools, presetRisk, resolveArgNames, type ConnectionPreset } from './connectors/presets.js';
export {
  CONNECTOR_TOOL_ROLES, CONNECTOR_ROLE_WORDS, riskOfRole, heuristicRole, profileToolRoles, profileConnectionSummary, applyReviewedRoles, siteInfoTool, parseSiteInfo, descriptionExcerpt,
  type ConnectorToolRole, type ToolRoleProfile, type ConnectionProfile, type ToolHint,
} from './connectors/profile.js';
export {
  CONNECTION_AGENT_PREFIX, SITE_CONNECTION_AGENT_PREFIX, connectionAgent, connectionAgentId, siteConnectionAgentId, connectionIdOfAgent, siteLabelOf,
} from './connectors/connection-agent.js';
export { selectConnectionTools, TOOL_SELECT_THRESHOLD, TOOL_SELECT_MAX } from './engine/tool-select.js';
export { FILE_SEND_MAX_BYTES, FILE_SEND_MAX_PER_RUN, fileSendTargetProblem, handedFilesOf, sendHandedFile, siteOfHost, type FileSendFormat, type HandedFile } from './connectors/file-send.js';
export { mcpSiteOf, siteHandOff, handOffParentOf, REQUEST_LABEL, siteChildFinished, type SiteHandOff, type SiteHandOffParent, type SiteHandOffParents } from './connectors/site-handoff.js';
export { siteOptions, userSites, outputSiteOf, OUTPUT_SITE_ASK, type OutputSite, type UserSitesDeps } from './connectors/sites.js';
export { IN_FLOW_HOURS, isInFlowApproval } from './engine/in-flow.js';
export { CONVERSATION_CONTRACT, CONVERSATION_CONTRACT_VERSION, CONVERSATION_MAX_ROUNDS, FILES_SEND, LOAD_ALL_BELOW, M2OFFICE_TOOL_PREFIX, TOOLS_LOAD, conversationSystem, filesSendSpec, handedFilesText, isFilesSendName, foldMessages, completeByText, jsonSchemaOf, toolSpecOf } from './engine/conversation.js';
export { toWireName, fromWireName, sanitizeSchema, checkJsonArgs, openAiToolBody, openAiToolCalls, type LlmToolSpec, type LlmToolCall, type LlmChatMessage, type LlmToolRequest } from './llm/tools.js';
export { recordedCallFailure, childDidWork, selectionRequest } from './engine/run-engine.js';
export { APPROVAL_STOP, APPROVAL_TALK_HOURS, isApprovalCorrection, correctedRequest, type ApprovalTalkDeps, type PendingTalkApproval } from './secretary/approval-talk.js';
export { answeredSite, isRestSiteAgent, isSiteAgent, namedSite, siteAliases, siteAskText, siteKeyOfAgent, type SiteOption } from './secretary/site-choice.js';
export {
  ConnectionCredentials, needsConnectionMessage, lostConnectionMessage, type ConnectionCredentialsDeps,
} from './connectors/credentials.js';
export type {
  WorkspaceConnector, ConnectorPrincipal, DataSource, MailSummary, MailMessage,
  CalendarEvent, TaskItem, BusySlot, DriveFile, DrivePermission, DirectoryPerson, MeetTranscript, FormResponses, ConnectorUnavailableKind,
  ContactsConnector, PeoplePerson, PeopleField,
} from './connectors/types.js';
export { PEOPLE_FIELDS, byPerson } from './connectors/types.js';
export * from './google/agent/index.js';
export { watchGoogleUse, noteGoogleUse } from './google/use.js';
export { PostgresGoogleCopies, type GoogleCopies } from './retention/google-copies.js';
export {
  LeftPeople, LastAdminError, PostgresPersonalDataStore, cleanUpSuspended, suspendUser, PERSONAL_DATA_KEEP_DAYS,
  type DueStopLogin, type LeftPeopleDeps, type PersonalDataStore, type StopLoginSource, type SuspendDeps,
} from './retention/left-people.js';
export { isRoomAddress } from './connectors/google/rooms.js';
export { GoogleMcpConnector } from './connectors/google/mcp.js';
export { fromGooglePerson } from './connectors/google/people.js';

export * from './files/index.js';
export { SecretBox, secretBoxFromEnv } from './secrets/box.js';
export { fetchGooglePhoto, isGooglePhotoUrl, MAX_PHOTO_BYTES } from './google/photo.js';
export {
  TenantAiResolver, platformAi, platformKeyAllowed, type GeminiModels, type GeminiSettingsMeta, type ResolvedGemini, type TenantAiResolverDeps,
} from './secrets/tenant-ai.js';
export { checkGeminiText, checkGeminiLive, geminiKeyProblem, type CheckResult } from './secrets/gemini-check.js';
export {
  PlatformAiSource, PostgresPlatformAiSettingsReader, envTenantCapJpy,
  type PlatformAiSettings, type PlatformAiSettingsReader, type PlatformAiBase,
} from './secrets/platform-ai.js';
export {
  GOOGLE_OAUTH_ENDPOINTS, GOOGLE_LOGIN_SCOPES, googleScopeUrl, googleScopeLabel, createPkce, buildGoogleAuthUrl,
  buildGoogleLoginUrl, exchangeGoogleLoginCode,
  exchangeGoogleCode, refreshGoogleAccessToken, googleGrantedScopes, googleUserEmail, revokeGoogleToken, GoogleOAuthError,
  checkGoogleClient, isGoogleClientError, googleUserInfo,
  type GoogleOAuthEndpoints, type GoogleClientVerdict,
} from './google/oauth.js';
export {
  GeminiResearchProvider, MockResearchProvider, type ResearchProvider, type ResearchResult,
} from './research/provider.js';
export {
  normalizeSlidePlan, planOutline, isStandardLayout, SlidePlanError, SLIDE_LAYOUTS, SLIDE_LAYOUT_LABEL, CHART_TYPES, CHART_TYPE_LABEL, MAX_SLIDES,
  type SlidePlan, type SlideSpec, type SlideLayout, type ChartType,
} from './slides/plan.js';
export { PostgresSlideImageHost, isPublicImageBase, SLIDE_IMAGE_TTL_MS } from './slides/image-host.js';
export { PostgresApiGapStore, installApiGapSink, noteApiDisabled, noteApiOk, type ApiGap, type ApiGapSink } from './google/api-gaps.js';
export {
  BufferedGoogleUsageSink, GOOGLE_USAGE_KEEP_DAYS, GOOGLE_USAGE_PRODUCTS, PostgresGoogleUsageStore, countGoogleCall, countingFetch,
  googleUsageProductOf, installGoogleUsageSink, usageDayOf, type GoogleUsageProduct, type GoogleUsageRow, type GoogleUsageStore,
} from './google/usage.js';
export { PostgresSlideThemeStore, InMemorySlideThemeStore, SlideThemeService, SLIDE_THEMES_MAX, type SlideTheme, type SlideThemeStore, type SlideThemeViewer } from './slides/themes.js';
export { readTheme, SlideThemeUnavailableError, THEME_FIELDS, type ThemeLook, type ThemeLayout } from './slides/theme.js';
export { TRANSCRIPT_HEADING, composeWithTranscript, nameSpeakers, withoutTranscript } from './files/doc-transcript.js';
export { PostgresSlideDeckStore, InMemorySlideDeckStore, SlideDeckService, SLIDE_DECK_LIST_MAX, slideDeckLinks, draftLinks, EXPORT_MIME, HAND_EDIT_GRACE_MS, type SlideDeck, type SlideDeckStore, type SlideDeckViewer } from './slides/decks.js';
export { pieChartPng, pieChartSvg } from './slides/pie.js';
export {
  describeTemplate, TEMPLATE_FIELDS, type TemplateManifest, type TemplateLayout, type TemplateSlot, type SlidesPresentation,
} from './slides/template.js';
export * from './help/index.js';
export * from './extensions/index.js';
export * from './counterparts/index.js';

export { ToolRegistry, argsUnknown, validateToolArgs, toolGoogleScopes } from './tools/registry.js';
export type { Tool, ToolContext, ArgSpec, ToolArgsSchema, ReturnSpec, ToolReturnsSchema, GoogleScope, GoogleScopeLevel } from './tools/registry.js';
export { checkToolReturns, describeReturns, COMMON_RETURNS } from './tools/returns.js';
export { TOOL_GAP_KEEP_DAYS, toolGapName, toolGaps, type ToolGap, type ToolGapKind } from './tools/gaps.js';
export { BUILTIN_TOOLS } from './tools/builtin.js';
export { quoteTotals, quoteItemKey, quoteItemAmount, quoteMarkdown, QUOTE_TOOLS, QUOTE_VALID_DAYS } from './tools/quote.js';
export { readQuoteSample, type QuoteSampleKind } from './files/quote-sample.js';
export { buildDataRecipients, type DataRecipientFacts } from './privacy/recipients.js';
export { checkRecruitText, RECRUIT_TOOLS } from './tools/recruit.js';
export {
  InventoryMarketService, PostgresMarketStore, MemoryMarketStore, runMarketWatch, competitorPriceFacts, researchItemPrice, researchItemPurchase, purchaseExTax, marketSummary, marketComment, relatedFacts, taxIncluded,
  MARKET_FAIR_PCT, MARKET_ALERT_PCT, MARKET_BATCH_MAX, type MarketStore, type CompetitorPriceFact,
} from './inventory/market.js';
export { forecastDemand, runDemandForecasts, demandBase, baseFactor, askDemandFactors, demandDue, DEMAND_FACTOR_MIN, DEMAND_FACTOR_MAX, type DemandBase } from './inventory/demand.js';
export { purgeRecruitingRuns, RECRUITING_KEEP_MS } from './agents/recruiting-retention.js';
export { compactSteps, runRecordsSince, tidyRunRecords, REMOVED_INPUT_KEEP_DAYS, RUN_RECORD_KEEP_DAYS, type RunRecordsRepo } from './retention/run-records.js';
export { QA_AGENT_ID, QA_KEEP_MS, qaRunsToPurge, tidyQaHistory } from './retention/qa-history.js';
export { purgeIncomeReturns } from './accounting/returns/income-keep.js';
export { INCOME_AGENT_ID, INCOME_KEEP_MS, SOLE_INCOME_DESK, purgeIncomeRuns, withoutIncomeAgent } from './accounting/agents.js';
export { ScheduleReplyWatcher, SCHEDULE_TOOLS, SCHEDULE_WAIT_MS, SCHEDULING_CONFIRM_AGENT_ID, guessScheduleReply, readScheduleReply, slotText, splitAttendees, type ScheduleReply, type ScheduleReplyWatcherDeps } from './scheduling/external.js';

export { AUTO_PASS_REASON, RunEngine, costOf, needsHuman } from './engine/run-engine.js';
export {
  MAX_REVISIONS, REVIEW_READ_ROUNDS, REVIEW_SCHEMA, REVIEW_SYSTEM, REPLY_HEADING, disputedSection, mustFix, reviewAsk, reviewHeader,
  revisionAsk, runReview, sourceTextOf, splitReply, supersededArtifactIds, unfixedSection, verifyFindings,
  REVIEW_DEFAULT_MINUTES, definitionReviewed, reviewEstimateMinutes,
} from './engine/review.js';
export type { FindingKind, FindingWeight, ReviewFinding, ReviewMaterial, ReviewOutcome, ReviewReply, ReviewTally } from './engine/review.js';
export {
  DEFAULT_MODELS, DEFAULT_LIVE_MODEL, DEFAULT_IMAGE_MODEL, imageModel, MODEL_PRICES, MODEL_PRICE_CHANGES, modelPrice, UNKNOWN_MODEL_PRICE,
  costJpy, responseCost, thinkingLevel, defaultGeminiModels, isHotSwapAlias, usdJpy, warnHotSwapModels,
  type ModelPrice,
} from './llm/models.js';
export type { AdvanceResult, RunEngineDeps } from './engine/run-engine.js';
export { validateDefinition } from './engine/validate.js';
export { todayJst } from './engine/run-engine.js';
export { describeCall, jpDate, type DescribedCall, type DescribeContext } from './engine/describe-call.js';
export { adminCallsOf, changesState, failedNoteText, failureOf, marksOf, recordCall, recordsOfSteps, unreadNoteText, type RecordedCall, type RecordedFile } from './engine/done-record.js';
export { composeApprovalPresent, describeContext, executedCalls, hideInternalIds, repeatsArtifact, type ExecutedCall } from './engine/approval-present.js';
export { enqueueJob, setEnqueueAiGuard } from './engine/enqueue.js';
export { cancelRun, createdDriveLinks, CANCELLABLE } from './engine/cancel.js';
export type { CancelActor, CancelOutcome } from './engine/cancel.js';
export { Scheduler, SCHEDULE_SKIP_TITLE, SCHEDULE_TOOL_DISABLED_TITLE } from './scheduler/scheduler.js';
export { scheduleBlocker, scheduleChecks } from './scheduler/blocker.js';
export type { ScheduleChecks, ScheduleBlock, ScheduleBlockKind } from './scheduler/blocker.js';
export { nextRunAt, validateRule, describeRule, localDay } from './scheduler/rule.js';
export { businessDayChecker, closedReason, closedDaysBetween, CLOSED_REASON_LABELS, type BusinessDayDeps, type ClosedReason } from './scheduler/business-days.js';
export { isSchedulable, missingInputs, withEnabled, triggeredNow } from './scheduler/control.js';
export { SCHEDULE_ACTIONS, answerSchedule, type ScheduleAction, type ScheduleAnswer } from './secretary/schedules.js';
export { SecretaryConductor, type ConductorDeps, type ConductorOutcome } from './secretary/conductor.js';
export {
  PlanRunner, createPlan, cancelPlan, planProgress, planStatusText, planningPrompt, parsePlan,
  PLAN_MAX_STEPS, PLAN_MAX_PARALLEL, type PlanRunnerDeps, type PlanDraft,
} from './secretary/plan.js';
export { parseToolCalls } from './engine/tool-protocol.js';
export {
  RunNotResumableError, DefinitionInvalidError, TenantBoundaryError, ApprovalForbiddenError, GoogleAnswerError,
} from './engine/errors.js';

export {
  OFFICIAL_AGENTS, LOOKUP_AGENT_ID, PLAN_REPORT_AGENT_ID, resolveOfficialAgent, stepLabel,
  agentFace, assignAgentFaces, MORNING_BRIEF, AG05_WEEKLY_BRIEF, RETIRED_AGENT_IDS,
} from './agents/index.js';
export { Secretary, acceptsFile, commandText, fillInputs, readNoteRequest, recordingTaker, isRecordingName } from './secretary/secretary.js';
export { ProactiveWatcher, PROACTIVE_TRIGGER, TRAVEL_PREFIX, PREP_WINDOW_MIN, TRAVEL_NOTICE_HOUR, isMeetingSoon, hasPlace, meetingKey } from './secretary/proactive.js';
export type { SecretaryReply, ResponseLayer } from './secretary/secretary.js';
export { caseMailLine, closeness, recall, type CaseMailCounts, type Recall } from './secretary/recall.js';
export {
  DAY_RECORD_MAX, MEMORY_BUDGET, MENTIONS_MAX, WEEK_DAYS, delegateContext, hasContext, loadWorkingMemory, mentionsFromTools, mentionsOfRun,
  referredDays, routeSituation, screenMention, situationText, weekText, type DayRecord, type ScreenContext, type WorkingMemory,
} from './secretary/working-memory.js';
export { LIST_MIN, SPOKEN_MAX, needsCanvas } from './secretary/canvas.js';
export { HOME_SUGGESTIONS_MAX, homeBriefPrompt, parseHomeBrief, pickSome, secretaryExamples, type HomeBrief } from './secretary/home.js';
export { secretaryClockLine } from './secretary/clock.js';
export { correctMemory, correctionPrompt, parseCorrection, type CorrectionOp, type CorrectionResult } from './secretary/correct.js';
export { DIRECT_QUERIES, type EvidenceItem } from './secretary/catalog.js';
export {
  MEMORY_MAX_CHARS, memoryTextOf, refuseToRemember, refusalMessage,
} from './secretary/memory.js';
export * from './cards/index.js';
export * from './inventory/index.js';
export * from './apps/index.js';
export * from './security/index.js';
export * from './deliveries/index.js';
export * from './columns/index.js';
export * from './inquiries/index.js';
export * from './site-chat/index.js';
export * from './competitors/index.js';
export * from './estat/index.js';
export * from './law-watch/index.js';
export * from './law-bulletins/index.js';
export * from './announcements/index.js';
export * from './contracts/index.js';
export * from './sales-docs/index.js';
export * from './reservations/index.js';
export * from './subsidies/index.js';
export * from './decisions/index.js';
export * from './signup/index.js';
export {
  ClosingService, PostgresClosingStore, ClosingError, CLOSING_DAYS, purgeClosedTenants, EXPORT_SHEETS, NOT_EXPORTED, EXPORT_PART_LABELS, isWithheldColumn, zipStream,
  type ClosingStore, type TenantClosing, type ExportPart, type ExportPartView, type ReadyMade, type ZipEntry,
} from './closing/index.js';
export * from './print-designs/index.js';
export * from './media-studio/index.js';
export * from './library/index.js';
export * from './site-updates/index.js';
export * from './reception/index.js';
export * from './weather/index.js';
export * from './expenses/index.js';
export * from './accounting/index.js';
export * from './crm/index.js';
export * from './projects/index.js';
export * from './company-rules/index.js';
export * from './design/index.js';
export * from './mail/index.js';
export * from './members/index.js';
export * from './web-review/index.js';
export * from './hr/index.js';
export * from './signage/index.js';
export * from './notices/index.js';
export * from './memos/index.js';
export * from './exports/index.js';
export { MEMO_KINDS, answerMemo, memoAddedText, memoOverviewText, parseMemoUpdate, memoUpdatePrompt, type MemoKindOfRequest } from './secretary/memos.js';
export * from './extension-tables/index.js';
export * from './brief/index.js';
export { NOTICE_KINDS, answerNotice, type NoticeAnswer, type NoticeKind } from './secretary/notices.js';
export { signageRequest, signageFileRequest, answerSignage, signageConfirmText, SIGNAGE_YES, SIGNAGE_NO, type SignageSecretaryDeps, type SignageRequest } from './secretary/signage.js';
export { securityRequest, answerSecurity, type SecurityRequest, type SecuritySecretaryDeps } from './secretary/security.js';
export { answerReservation, answerSeriesPending, type SeriesPending, parseReservation, readSeriesChange, timesOf, itemIn, seriesOf, type SeriesReading, type ReservationSecretaryDeps, type ReservationAsk, type SeriesAsk } from './secretary/reservations.js';
export * from './chat/group-share.js';
export * from './chat/inbound.js';
export {
  AiUsageMeter, AiLimitError, FREE_SEARCHES, AI_BALANCE_MESSAGE, AI_BALANCE_PLATFORM_MESSAGE, PostgresAiUsageStore, aiUsageMeterFromEnv, withAiUsage, enterAiUsage, currentAiUsage, meterLlm, meterResearch,
  effectiveMonthlyLimit, jstMonth, purposeGroup, AI_LIMIT_COMPANY_MESSAGE, AI_LIMIT_USER_MESSAGE, AI_LIMIT_PLATFORM_MESSAGE, AI_LIMIT_TRIAL_MESSAGE,
  type AiUsageScope, type AiUsageEntry, type AiUsageTotals, type AiUsageStore, type AiLimitSource, type AiUsageMeterDeps, type PlatformAiCap,
} from './usage/ai-usage.js';
export { shiftMonth, monthStart, fillMonths, previousRange, withPrevious, AI_USAGE_MONTHS, type AiUsageMonth, type AiUsageMonthView, type AiUsagePrevRange, type AiUsageCompared } from './usage/months.js';
export { purposeLabel } from './usage/purpose-labels.js';
export * from './effect/index.js';
export { voiceWords, voiceWordsLine, correctHeard, mishearOf, addMishear, toKatakana, VOICE_WORDS_MAX, MISHEARS_MAX, type VoiceWord, type Mishear, type VoiceWordsDeps } from './secretary/voice-words.js';
export { ONGOING_LEAD_MIN, ongoingMeeting, type OngoingMeeting } from './meetings/ongoing.js';
export { AutoMinutes, autoMinutesRequest, meetingTitleKey, minutesStopped, MINUTES_AGENT_ID, type AutoMinutesDeps } from './meetings/auto-minutes.js';
export { appRoot, appPath } from './app-root.js';
export {
  runBackup, restoreTest, readBackupStatus, requestBackup, takeBackupRequest, backupsToKeep, backupName, diskSpace,
  machineStatus, writeWorkerBeat, machineDir, backupConfigFromEnv, machineConfigFromEnv,
  availableMemoryOf, linuxSwapOf, macSwapOf, linuxNetOf, macNetOf, currentMachine, inferenceText, beatFromRow, samplePointFromRow, netTotalFromRow, sampleDays, databaseFromRow, DATABASE_USAGE_SQL,
  PostgresRuntimeBeatStore, writeRuntimeBeat, runtimeEnvironment, RUNTIME_SAMPLE_KEEP_DAYS,
  RUNTIME_BEAT_INTERVAL_MS, RUNTIME_BEAT_STALE_MS, WORKER_BEAT_INTERVAL_MS, WORKER_DOWN_MS, workerDown, type RuntimeBeatStore,
  type BackupConfig, type BackupRecord, type BackupStatus, type MachineConfig, type MachineStatus,
  readUpdateStatus, holdUpdates, takeUnnotifiedUpdateFailure, takeUnnotifiedNextMajor, type UpdateRecord, type UpdateSettings, type UpdateStatus,
  runOffsite, checkOffsite, readOffsiteStatus, offsiteConfigFromEnv, parseBackupSummary, OFFSITE_KEEP, type OffsiteConfig, type OffsiteRecord, type OffsiteStatus,
  machineAdminFromEnv, hashMachinePassword, verifyMachinePassword, base32Encode, base32Decode, totpCode, verifyTotp, totpUri,
  machineSessionKey, issueMachineSession, verifyMachineSession, machineCsrf, MachineLoginThrottle,
  MACHINE_ADMIN_SESSION_MS, MACHINE_ADMIN_MAX_FAILURES, MACHINE_ADMIN_LOCK_MS, MACHINE_ADMIN_ACTOR, type MachineAdminConfig,
} from './machine/index.js';
export {
  RESERVED_SUBDOMAINS, OPERATOR_ROLES,
  operatorCan, parseOpsDomains, opsDomainAllowed, opsSharedDomain, checkNewTenant, tenantErrorText, welcomeText, tenantsCsv, statusNoticeText, SUSPEND_REASONS, LOCK_REASONS,
  type OperatorRole, type OpsAction, type NewTenantInput,
  OpsStore, OpsRuleError, sha256 as opsSha256,
  type Operator, type OpsSession, type TenantOverview, type OpsAuditEntry,
  type OperatorProfile, type OpsPlatformAiSettings, type TenantDetail, type ServerStatus, type StatusRequest, type OpsProxyGrant, type OpsPasskey, type OpsDemo, OPS_PASSKEY_MAX, OPS_ENROLL_CODE_HOURS, OpsAppSide,
  proxyAllowed, ProxyAccessStore, PROXY_HOURS, PROXY_DEFAULT_HOURS, type ProxyScope, type ProxyGrant, type ProxySessionInfo,
  serviceReport, serviceReports, serviceReportSince, serviceIncidentsOf, SERVICE_REPORT_MONTHS, monthRange, INCIDENT_IMPACT_LABEL, type IncidentImpact, type ServiceIncident, type ServiceReport, type OpsIncident,
  loadOpsManual, searchOpsManual, linkChapters, opsManualImageRefs, readOpsManualImage, OPS_MANUAL_INTRO, type OpsManualChapter, type OpsManualEntry, type OpsManualImageRef,
  readCloudBackupRun, readRestorePoints, nextNightlyRun, cloudBackupView, CLOUD_BACKUP_STALE_MS, type CloudBackupRun, type CloudBackupInventory, type CloudBackupView, type RestorePoint, type WalArchiveStatus,
  HealthAlerter, nextHealthAlert, healthAlertText, postHealthAlert, HEALTH_ALERT_REMIND_MS, HEALTH_ALERT_INTERVAL_MS, HEALTH_ADVICE_REPEAT_MS, capacityView, queueNow, queuePointFromRow, CAPACITY_RULES, INITIAL_HEALTH_ALERT_STATE, type HealthAlertKind, type HealthAlertState,
  opsHealth, machineHealth, jstShort, OPS_HEALTH_AREAS, MACHINE_HEALTH_AREAS, OPS_HEALTH_RULES, type OpsHealthArea, type OpsHealthLevel, type OpsHealthItem, type OpsHealthAreaView, type OpsHealthView, type OpsHealthInput,
  readEdgeStatus, edgeStatusView, edgeLevel, edgeSurge, alertKindLabel, wafKindLabel, EDGE_SURGE_RATIO, EDGE_SURGE_MIN, EDGE_TOP, EDGE_STATUS_STALE_MS, EDGE_CERT_SOON_MS, EDGE_PEER_ONLINE_MS, type EdgeStatus, type EdgeStatusView, type EdgeCount, type EdgeLevel, type EdgeFinding, type EdgeTrendPoint,
} from './ops/index.js';
export * from './demo/index.js';
export { scoreEval, CONTRACT_REVIEW_AVOID, CONTRACT_REVIEW_MUST, type EvalScore } from './evals/score.js';
export { judgeOnce, judgeTwice, calibrateJudge, quoteFound, judgeAsk, JUDGE_SYSTEM, VERDICT_SCHEMA, label as judgementLabel, mergeUsage, type PointVerdict, type PointJudgement, type JudgeUsage, type Calibration } from './evals/judge.js';
export * from './net/outbound.js';
