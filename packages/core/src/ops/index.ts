/**
 * @file マスター管理画面（仕様書 第23.8.15節、ADR-0078）の公開窓口。決まり（rules.ts）とデータベースの口（store.ts）。
 */

export {
  RESERVED_SUBDOMAINS, OPERATOR_ROLES,
  operatorCan, parseOpsDomains, opsDomainAllowed, opsSharedDomain, checkNewTenant, tenantErrorText, welcomeText, tenantsCsv, statusNoticeText, SUSPEND_REASONS, LOCK_REASONS,
  type OperatorRole, type OpsAction, type NewTenantInput,
} from './rules.js';
export {
  OpsStore, OpsRuleError, sha256,
  type Operator, type OpsSession, type TenantOverview, type OpsAuditEntry,
  type OpsSignupSettings, type OperatorProfile, type OpsPlatformAiSettings, type TenantDetail, type ServerStatus, type StatusRequest, type OpsProxyGrant, type OpsIncident, type OpsPasskey, type OpsDemo, type OpsDemoDefaults, OPS_PASSKEY_MAX, OPS_ENROLL_CODE_HOURS,
} from './store.js';
export { OpsAppSide } from './app-side.js';
export { loadOpsManual, searchOpsManual, linkChapters, opsManualImageRefs, readOpsManualImage, OPS_MANUAL_INTRO, type OpsManualChapter, type OpsManualEntry, type OpsManualImageRef } from './manual.js';
export { serviceReport, serviceReports, serviceReportSince, serviceIncidentsOf, SERVICE_REPORT_MONTHS, monthRange, INCIDENT_IMPACT_LABEL, type IncidentImpact, type ServiceIncident, type ServiceReport } from './incidents.js';
export { proxyAllowed, ProxyAccessStore, PROXY_HOURS, PROXY_DEFAULT_HOURS, type ProxyScope, type ProxyGrant, type ProxySessionInfo } from './proxy.js';
export { readCloudBackupRun, readRestorePoints, nextNightlyRun, cloudBackupView, CLOUD_BACKUP_STALE_MS, type CloudBackupRun, type CloudBackupInventory, type CloudBackupView, type RestorePoint, type WalArchiveStatus } from './cloud-backup.js';
export { HealthAlerter, nextHealthAlert, healthAlertText, postHealthAlert, HEALTH_ALERT_REMIND_MS, HEALTH_ALERT_INTERVAL_MS, HEALTH_ADVICE_REPEAT_MS, INITIAL_HEALTH_ALERT_STATE, type HealthAlertKind, type HealthAlertState } from './health-alert.js';
export { opsHealth, machineHealth, jstShort, OPS_HEALTH_AREAS, MACHINE_HEALTH_AREAS, OPS_HEALTH_RULES, type OpsHealthArea, type OpsHealthLevel, type OpsHealthItem, type OpsHealthAreaView, type OpsHealthView, type OpsHealthInput } from './health.js';
export { capacityView, queueNow, queuePointFromRow, CAPACITY_RULES } from './capacity.js';
export { readEdgeStatus, edgeStatusView, edgeLevel, edgeSurge, alertKindLabel, wafKindLabel, EDGE_SURGE_RATIO, EDGE_SURGE_MIN, EDGE_TOP, EDGE_STATUS_STALE_MS, EDGE_CERT_SOON_MS, EDGE_PEER_ONLINE_MS, type EdgeStatus, type EdgeStatusView, type EdgeCount, type EdgeLevel, type EdgeFinding, type EdgeTrendPoint } from './edge-status.js';
