/**
 * @file ヘルプの管理者向けの記事のうち「記録」（ダッシュボード・利用状況・実行の一覧・監査ログ・稼働の報告・不正の兆しの見張り・ヘルプの見直し・データの渡し先・サーバー・サポートの閲覧）に載せる、画面の見本を撮る。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `node --import tsx tools/manual-shots/help-admin-records.mjs`（図の名前を並べれば、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { AUDIT_CATEGORIES } from '../../packages/api/src/audit/present.ts';
import { agentArea } from '../../packages/api/src/agent-group.ts';
import { assignAgentFaces, buildDataRecipients, effectReportMarkdown, describeRule, machineHealth, serviceReports, stepLabel } from '../../packages/core/src/index.ts';
import { auditActionLabel, nodeSupport } from '../../packages/shared/src/index.ts';
import { AGENTS, ME, USERS, agentName, at, keep, off, takeAdminShots, wait } from './admin-page.mjs';
import { NOW, ago, marks } from './help.mjs';

const agent = (id) => AGENTS.find((a) => a.id === id);

// ---- ダッシュボード ----
const faces = assignAgentFaces(AGENTS);
const LOAD = { minutes: [1, 0, 0, 4, 0], scheduling: [0, 1, 0, 2, 0], 'document-draft': [0, 0, 1, 3, 1] };
const NOVIEW = { entryOf: () => undefined };
const person = (id, name, self, secretary, over = {}) => ({
  userId: id, name, state: self[0], detail: self[1], agentName: null, route: over.route ?? null, device: over.device ?? null, photo: null,
  self: { state: self[0], detail: self[1] }, secretary: { state: secretary[0], detail: secretary[1], busy: secretary[2] ?? false, name: secretary[3] ?? '秘書', avatar: `/avatars/${secretary[4]}` },
});
const flow = (runId, id, status, requester, origin, min, now, waitingFor = null) => ({
  runId, agentName: agentName(id), status, requester, origin, startedAt: ago(min), waitingFor,
  steps: agent(id).steps.map((s, i) => ({ label: stepLabel(s), state: i < now ? 'done' : i === now ? (waitingFor ? 'waiting' : 'current') : 'todo' })),
});
const gate = agent('scheduling').steps.findIndex((s) => s.type === 'approval');
const LIVE = {
  generatedAt: NOW,
  counts: { activeUsers: 3, running: 1, awaitingApproval: 2, failedToday: 1, todayRuns: 14, todayCostJpy: 86, todaySavedMinutes: 312, todayWithMinutes: 48 },
  agents: AGENTS.map((a) => { const [running, awaiting, queued, todayRuns, todayFailed] = LOAD[a.id] ?? [0, 0, 0, 0, 0]; return { agentId: a.id, name: a.name, face: faces.get(a.id), group: agentArea(NOVIEW, a), running, awaiting, queued, todayRuns, todayFailed }; }),
  flows: [
    flow('r1', 'minutes', 'running', '高橋 健', 'menu', 2, 1),
    flow('r2', 'scheduling', 'awaiting_approval', '田中 一郎', 'secretary', 26, gate, { who: '田中 一郎さん', since: ago(18), kind: 'approval' }),
  ],
  failures: [{ runId: 'r3', agentName: agentName('document-draft'), requester: '小川 さやか', at: at('12-21 09:42'), reason: 'Google と接続していません。個人設定の「接続」でつないでください' }],
  people: [
    person('u1', '鈴木 美咲', ['idle', 'ログイン中'], ['idle', '待機', false, 'こはる', 'secretary1.png'], { route: 'ブラウザー', device: 'パソコン' }),
    person('u2', '田中 一郎', ['approval', '承認の依頼あり'], ['awaiting', '承認待ち', false, 'みらい', 'secretary5.png'], { route: 'ブラウザー', device: 'パソコン' }),
    person('u3', '高橋 健', ['offline', 'オフライン'], ['running', `${agentName('minutes')}を実行中`, true, '秘書', 'secretary8.png']),
    person('u4', '小川 さやか', ['talking', '秘書と会話中'], ['activity', 'メールを確認中', true, 'ひかり', 'secretary10.png'], { route: 'ブラウザー', device: 'スマートフォン' }),
  ],
  peopleSummary: null,
  backlog: [
    { approvalId: 'a1', agentName: agentName('scheduling'), what: '新しい看板の打ち合わせの候補を送る', requester: '田中 一郎', approver: '田中 一郎さん', since: ago(18) },
    { approvalId: 'a2', agentName: agentName('minutes'), what: '議事録を共有する', requester: '高橋 健', approver: '承認者', since: ago(75) },
  ],
  events: [
    { at: ago(2), kind: 'start', text: `高橋 健さんの「${agentName('minutes')}」が始まりました` }, { at: ago(18), kind: 'wait', text: `「${agentName('scheduling')}」が承認待ちになりました` },
    { at: ago(41), kind: 'done', text: `「${agentName('meeting-prep')}」が終わりました` }, { at: ago(48), kind: 'fail', text: `「${agentName('document-draft')}」が失敗しました` },
    { at: ago(180), kind: 'done', text: `「${agentName('morning-brief')}」が終わりました` }, { at: ago(181), kind: 'start', text: `「${agentName('morning-brief')}」が始まりました` },
  ],
  connections: [
    ['ai', 'ai', 'Gemini', 'ok', true, 42, 0, 2100], ['gmail', 'google', 'Gmail', 'ok', true, 18, 0, 420, 612], ['calendar', 'google', 'カレンダー', 'ok', false, 6, 0, 310, 284], ['tasks', 'google', 'ToDo', 'ok', false, 2, 0, 280, 41],
    ['chat', 'google', 'Chat', 'ok', false, 3, 0, 350, 37], ['drive', 'google', 'ドライブ', 'slow', false, 5, 0, 3600, 73], ['mcp:1', 'mcp', '見本の課題管理', 'fail', false, 4, 2, 900],
  ].map(([target, group, name, state, active, calls, fails, avgMs, today]) => ({ target, group, name, state, active, calls, fails, avgMs, lastError: fails ? '届かない' : null, ...(today ? { today } : {}) })),
  security: { state: 'watching', lastScanAt: ago(3), signals24h: 0, high24h: 0, last: null, google: 'connected' }, nodeWarn: null, nodeSecurity: null, workerDown: false,
};
const FIGURES = {
  period: 'thisMonth', label: '2026 年 12 月（21 日まで）', from: '2026-12-01', to: '2026-12-21', completed: 212, savedMinutes: 3480, manualMinutes: 4260, withMinutes: 780, aiCostJpy: 2940, costPerSavedHourJpy: 51,
  byAgent: [['minutes', 18, 1080, 75, 15], ['document-draft', 24, 960, 50, 10], ['morning-brief', 76, 760, 12, 2], ['scheduling', 14, 280, 25, 5]].map(([id, completed, savedMinutes, before, after]) => ({ agentId: id, name: agentName(id), completed, savedMinutes, before, after, customized: id === 'minutes' })),
  byPurpose: [['秘書', 1240, 642], [agentName('document-draft'), 610, 24], [agentName('minutes'), 520, 18], ['自動の処理', 210, 180]].map(([label, costJpy, calls], i) => ({ purpose: `p${i}`, label, costJpy, calls })),
  previous: { label: '2026 年 11 月（21 日まで）', completed: 168, savedMinutes: 2700, aiCostJpy: 2510 }, unusedAgents: [], knowledge: { learned: 46, added: 9, used: 31 },
};
const REPORT = {
  id: 'er1', month: '2026-11', kind: 'monthly', createdBy: null, createdAt: at('12-01 07:02'), figures: { ...FIGURES, label: '2026 年 11 月', period: 'lastMonth', from: '2026-11-01', to: '2026-11-30', previous: { ...FIGURES.previous, label: '2026 年 10 月' } },
  body: {
    summary: ['11 月は、手作業なら 71 時間の仕事が 13 時間で済みました', '議事録の作成が、いちばん時間を減らしました', 'AI の費用は 2,940 円でした'],
    time: '議事録と文書の下書きで、減らした時間の半分を超えました。', cost: 'AI の費用は、秘書との会話が 4 割ほどです。', balance: '1 時間減らすのにかかった AI の費用は 51 円でした。', notices: ['在庫管理は、まだ使われていません'], next: ['会議の録音から議事録を作る使い方を、ほかの部署にも広げる'],
  },
};
const day = (n) => new Date(Date.parse(`2026-12-${String(15 + n).padStart(2, '0')}T00:00:00Z`)).toISOString().slice(0, 10);
const STATS = {
  days: 7, totals: { runs: 74, completed: 70, failed: 2, successRate: 97, avgDurationSec: 38, savedMinutes: 1190, costJpy: 640, tokens: 812000 },
  daily: [[12, 0, 180], [15, 1, 240], [11, 0, 170], [13, 0, 230], [4, 0, 30], [5, 0, 40], [14, 1, 300]].map(([runs, failed, savedMinutes], n) => ({ day: day(n), runs, completed: runs - failed, failed, costJpy: runs * 9, savedMinutes })),
  hourly: Array.from({ length: 24 }, (_, h) => ({ 7: 12, 8: 6, 9: 11, 10: 10, 11: 6, 13: 9, 14: 7, 15: 5, 16: 4, 17: 3, 18: 1 })[h] ?? 0),
  byAgent: [['minutes', 6, 6, 100, 64, 360, 175], ['document-draft', 9, 8, 89, 41, 320, 230], ['morning-brief', 28, 28, 100, 22, 280, 60], ['scheduling', 5, 5, 100, 35, 100, 45]].map(([id, runs, completed, successRate, avgDurationSec, savedMinutes, costJpy]) => ({ agentId: id, name: agentName(id), enabled: true, runs, completed, successRate, avgDurationSec, savedMinutes, costJpy, tokens: 0 })),
  secretary: { direct: 88, route: 41, chat: 96 }, backlog: { pending: 2, oldestSince: ago(75) }, knowledge: { items: 58, searches: 31 }, health: { workspace: '接続中', llm: 'Gemini' },
};
const sse = { type: 'text/event-stream', body: `data: ${JSON.stringify(LIVE)}\n\n` };

// ---- 利用状況・実行の一覧・定時実行・監査ログ ----
const AI_USAGE = {
  month: '2026-12', current: '2026-12', recorded: true,
  months: [['2026-07', 640, 210], ['2026-08', 1480, 455], ['2026-09', 1910, 590], ['2026-10', 2720, 806], ['2026-11', 3560, 1012], ['2026-12', 2940, 864]].map(([month, costJpy, calls]) => ({ month, costJpy, calls })),
  prev: { month: '2026-11', costJpy: 2510, calls: 720, untilDay: 21, fromDay: null }, settings: { monthlyJpy: 5000, perUserShare: 0.4 }, source: 'tenant', platformCap: null, monthlyJpy: 5000, userLimitJpy: 2000, usedJpy: 2940, calls: 864,
  byPurpose: [['秘書', 1240, 642, 980], [agentName('document-draft'), 610, 24, 330], [agentName('minutes'), 520, 18, 610], ['朝のブリーフ', 280, 76, 250], ['メールの片付け', 190, 92, 160], ['コラムの作成', 100, 12, 0], ['競合の分析（見回り）', 0, 0, 180]].map(([label, costJpy, calls, prevJpy], i) => ({ purpose: `p${i}`, label, costJpy, calls, prevJpy })),
  byUser: [['u-tanaka', '田中 一郎', 1120, 322, 860], ['u-suzuki', '鈴木 美咲', 890, 251, 940], ['u-takahashi', '高橋 健', 550, 111, 310], [null, '自動の処理', 380, 180, 400]].map(([userId, name, costJpy, calls, prevJpy]) => ({ userId, name, costJpy, calls, prevJpy, over: false })),
};
const usage = [['morning-brief', 164, 1312000, 330], ['document-draft', 52, 936000, 1290], ['minutes', 41, 1107000, 1180], ['scheduling', 33, 396000, 300]].map(([id, runs, tokens, costJpy]) => ({ agentId: id, name: agentName(id), runs, tokens, costJpy }));
const USAGE = { items: usage, total: { runs: 290, costJpy: 3100 }, note: null };
const run = (id, agentId, status, by, origin, min) => ({ id, status, startedAt: ago(min), endedAt: null, tokensUsed: 0, costJpy: 0, agentId, agentName: agentName(agentId), origin, requestedBy: by });
const RUNS = { total: 290, items: [run('r1', 'document-draft', 'running', 'u-takahashi', 'menu', 2), run('r2', 'scheduling', 'awaiting_approval', 'u-tanaka', 'secretary', 26), run('r3', 'minutes', 'failed', 'u-ogawa', 'menu', 48), run('r4', 'meeting-prep', 'completed', 'u-tanaka', 'secretary', 41), run('r5', 'morning-brief', 'completed', 'u-suzuki', 'schedule', 180)] };
const CHOICES = {
  origins: ['menu', 'secretary', 'schedule'], agents: ['document-draft', 'meeting-prep', 'minutes', 'morning-brief', 'scheduling'].map((id) => ({ id, name: agentName(id) })),
  people: [['u-ogawa', '小川 さやか'], ['u-suzuki', '鈴木 美咲'], ['u-takahashi', '高橋 健'], ['u-tanaka', '田中 一郎']].map(([id, name]) => ({ id, name })),
};
// きっかけで絞ったときは、定時実行のものだけを返す
const SCHEDULED = [run('q1', 'morning-brief', 'completed', 'u-suzuki', 'schedule', 180), run('q2', 'morning-brief', 'completed', 'u-suzuki', 'schedule', 1620)];
const runsOf = ({ path }) => (path.includes('origin=schedule') ? { total: 2, items: SCHEDULED, choices: CHOICES } : { ...RUNS, choices: CHOICES });
const drafts = agent('minutes').steps;
const RUN = {
  id: 'run_7f3c1a92', status: 'failed', startedAt: ago(48), endedAt: ago(47), failureReason: 'Google と接続していません。個人設定の「接続」でつないでください', tokensUsed: 3120, costJpy: 4, savedMinutes: 0, origin: 'menu',
  steps: drafts.slice(0, 2).map((s, i) => ({ seq: i, label: stepLabel(s), kind: s.type, status: i ? 'failed' : 'succeeded', startedAt: ago(48), endedAt: ago(47), calls: i ? [{ label: 'Google ドキュメントを作る', ok: false, changes: true, reason: 'Google と接続していません' }] : [{ label: 'ドライブの録音を読む', ok: true, changes: false }] })),
};
const sched = (id, userName, agentId, rule, next, last, state = 'active', blockedReason = null) => ({ id, userId: id, userName, agentId, agentName: agentName(agentId), label: describeRule(rule), timezone: 'Asia/Tokyo', nextRunAt: next && at(next), lastRunAt: last && at(last), state, blockedReason });
const BUSINESS = { kind: 'business', hour: 7, minute: 30 };
const SCHEDULES = { items: [
  sched('s1', '小川 さやか', 'morning-brief', BUSINESS, '12-22 07:30', '12-18 07:30', 'blocked', '対象者が Google と接続していません'),
  sched('s2', '鈴木 美咲', 'morning-brief', BUSINESS, '12-22 07:30', '12-21 07:30'),
  sched('s3', '田中 一郎', 'weekly-brief', { kind: 'weekly', weekday: 1, hour: 7, minute: 0 }, '12-28 07:00', '12-21 07:00'),
  sched('s4', '高橋 健', 'meeting-prep', { kind: 'weekdays', hour: 8, minute: 30 }, null, '12-11 08:30', 'paused'),
] };
const audit = (id, min, who, action, target, category, actor, targetRaw, detail = {}) => ({ id, occurredAt: ago(min), who, what: auditActionLabel({ action, detail: { decision: detail.判断 === '承認' ? 'approved' : undefined } }), target, category, action, actor, targetRaw, detail });
const AUDIT = {
  hasMore: true, people: USERS.map((u) => ({ id: u.id, name: u.displayName })), categories: AUDIT_CATEGORIES.map(({ id, label }) => ({ id, label })),
  items: [
    audit('e1', 4, '秘書（田中 一郎さんの依頼）', 'secretary.route', agentName('scheduling'), '秘書', 'secretary:u-tanaka', 'agent:scheduling'),
    audit('e2', 9, '田中 一郎', 'approval.decide', agentName('scheduling'), '承認', 'user:u-tanaka', 'approval:ap_51c0', { 判断: '承認' }),
    audit('e3', 10, `業務「${agentName('scheduling')}」（田中 一郎さんの依頼）`, 'run.await_approval', agentName('scheduling'), '業務の実行', 'agent:scheduling', 'run:run_19d2'),
    audit('e4', 52, '鈴木 美咲', 'connection.google.connect', 'Google Workspace', '接続', 'user:u-suzuki', 'connection:google'),
    audit('e5', 180, 'システム（定時実行）', 'job.create', agentName('morning-brief'), '業務の実行', 'system:scheduler', 'agent:morning-brief'),
  ],
};

// ---- 稼働の報告・ヘルプの見直し・データの渡し先・サポート ----
const INCIDENT = { id: 'i1', title: '画面が開けない', impact: 'down', startedAt: at('12-08 14:05'), endedAt: at('12-08 14:27'), body: '', updates: [{ at: at('12-08 14:09'), body: '画面を開けない状態を確かめ、直しています' }, { at: at('12-08 14:27'), body: '復旧しました。サーバーの処理の詰まりが原因でした' }] };
const PLANNED = { id: 'i2', title: 'データベースの更新', impact: 'maintenance', startedAt: at('12-13 23:00'), endedAt: at('12-13 23:40'), body: '', updates: [{ at: at('12-10 10:00'), body: '12 月 13 日の 23 時から 1 時間ほど止めます' }, { at: at('12-13 23:40'), body: '更新が終わりました' }] };
const SLOW = { id: 'i3', title: '予定の読み込みが遅い', impact: 'degraded', startedAt: at('10-06 09:30'), endedAt: at('10-06 11:10'), body: '', updates: [{ at: at('10-06 09:42'), body: '予定の読み込みに時間がかかっています' }, { at: at('10-06 11:10'), body: '復旧しました' }] };
// 稼働率と止まった時間は、製品の計算で出す
const SERVICE = { reports: serviceReports('2026-04', [PLANNED, INCIDENT, SLOW], new Date(NOW)), open: [] };
const FEEDBACK = {
  missDays: 90, misses: [{ question: '議事録はどこに共有すればいい？', count: 6, lastAt: ago(60 * 5) }, { question: '経費の締め日はいつ？', count: 3, lastAt: ago(60 * 29) }, { question: 'パソコンを持ち出すときの手続きは？', count: 1, lastAt: ago(60 * 70) }],
  ratings: [{ articleId: 'start-schedules', title: '定時実行の使い方', helpful: 4, notHelpful: 3 }, { articleId: 'start-mail', title: 'メールの使い方', helpful: 12, notHelpful: 1 }],
};
const SUGGEST = { articleId: 'agent-minutes', reason: '議事録の作り方を説明している記事です。共有先の決まりは見つかりませんでした', existing: null, note: '当社では、議事録の共有先は（当社のやり方を書いてください）です。' };
const RECIPIENTS = { items: buildDataRecipients({
  deployment: 'cloud', hosting: { provider: '見本クラウド株式会社', location: '日本（東京）' }, ai: { policy: 'cloud', geminiSource: 'tenant', localConfigured: false }, credentials: new Set(['google_oauth']),
  extensions: { webReview: false, printDesigns: true, competitors: false, columns: false, inquiries: false, library: false, siteUpdates: false }, canvaAvailable: false, connectors: [{ id: 'c1', name: '見本の課題管理', url: 'https://mcp.tasks.example/mcp' }],
}) };
const grant = (id, over) => ({ id, operatorLabel: '運営のサポート', scope: 'admin', reason: '朝のブリーフが届かない件の調べ', state: 'requested', requestedAt: ago(35), decidedAt: null, hours: null, expiresAt: null, endedAt: null, views: 0, ...over });
const SUPPORT = { items: [
  grant('g1', {}), grant('g2', { scope: 'runs', reason: '議事録が途中で止まる件の調べ', state: 'approved', requestedAt: ago(150), decidedAt: ago(140), hours: 4, expiresAt: at('12-21 14:10'), views: 3 }),
  grant('g3', { reason: '接続の設定の確かめ', state: 'ended', requestedAt: at('12-03 11:20'), hours: 1, views: 5 }),
] };

// ---- サーバー（ローカルの形） ----
const GB = 1024 ** 3;
const node = nodeSupport('v24.24.0', '2026-12-21');
const proc = { version: '0.71.0', node, startedAt: ago(60 * 24 * 12 + 200), lastSeen: ago(1), stale: false };
const RUNTIME = {
  api: proc, worker: proc, postgres: 'PostgreSQL 17.5', deployment: 'onsite', debug: false, inference: 'ローカル AI（gemma）', nodeWarn: null, nodeSecurity: null, database: { bytes: 6.2 * GB, connections: 18, max: 100 }, checkedAt: NOW,
  machine: { os: 'Ubuntu 26.04', arch: 'x64', cpu: '見本の CPU', cores: 16, memTotal: 64 * GB, memFree: 38 * GB, load: [3.2, 2.9, 2.6], swapTotal: 8 * GB, swapFree: 7.6 * GB, diskTotal: 1000 * GB, diskFree: 640 * GB, netRx: 0, netTx: 0 },
};
const SAMPLES = { net: { rx: 6.4e9, tx: 2.1e9 }, samples: Array.from({ length: 289 }, (_, i) => {
  const m = (288 - i) * 5; const h = new Date(Date.parse(NOW) - m * 60_000 + 9 * 3_600_000).getUTCHours(); const busy = h >= 8 && h < 19 ? 1 : 0;
  return { at: ago(m), cpu: 6 + busy * (14 + 9 * Math.sin(i / 9)) + (h === 2 ? 34 : 0), memory: 38 + busy * 4 + Math.sin(i / 21), swap: 5, disk: 36, rxMbps: 0.2 + busy * (2 + Math.sin(i / 6)), txMbps: 0.1 + busy * 0.8 };
}) };
const machine = (over = {}) => ({
  version: '0.71.0', checkedAt: NOW, database: { ok: true, ms: 3, error: null }, worker: { ok: true, lastSeen: ago(1), version: '0.71.0' },
  entrance: { host: 'office.mihon-shoji.example', certExpires: at('12-31 09:00').replace('2026-12-31', '2027-02-28'), certDaysLeft: 69, error: null }, localAi: { configured: true, ok: true, models: ['gemma'], error: null },
  disk: { data: { free: 640 * GB, total: 1000 * GB }, backup: { free: 330 * GB, total: 2000 * GB } },
  backup: {
    configured: true, status: { last: { name: 'b1', at: at('12-21 02:04'), ok: true, dbBytes: 1.4 * GB, error: null }, lastOk: at('12-21 02:04'), restoreTest: { at: at('12-01 03:10'), ok: true, name: 'b0', tables: 180, error: null } },
    offsite: { configured: true, status: { last: { name: 'o1', at: at('12-21 02:31'), ok: false, snapshot: null, bytesAdded: 0, error: 'NAS に届きませんでした' }, lastOkSnapshot: 'x', check: { at: at('12-02 03:40'), ok: true, error: null } } },
  },
  update: { settings: { auto: true, signed: true, hour: 3 }, last: { at: at('12-20 03:02'), from: 'v0.70.0', to: 'v0.71.0', result: 'updated' }, heldUntil: null }, ...over,
});
const M = machine();
const MACHINE = { ...M, health: machineHealth(M, RUNTIME, Date.parse(NOW)) };
const log = (id, min, level, service, msg) => ({ id, at: ago(min), level, service, msg, tenantId: 't-mihon', userId: null, requestId: `req_${id}8a1`, runId: null, fields: {} });
const LOGS = { items: [log('4', 2, 'info', 'api', '要求に答えた'), log('3', 9, 'warn', 'worker', '別の置き場へ送れませんでした'), log('2', 31, 'info', 'worker', 'バックアップの様子を確かめた')], next: null, range: { from: ago(1440), to: NOW } };
const ONSITE = { me: { deployment: 'onsite' } };
/** 見出しの文字で選んだカードだけを残す。 */
const card = (...titles) => `for (const el of document.querySelectorAll('main.canvas > *, main.canvas > div[id]:not(.card) > *')) { const t = el.querySelector('h3')?.textContent ?? ''; if (el.querySelector(':scope > .card')) continue; if (!${JSON.stringify(titles)}.some((x) => t.startsWith(x))) el.style.display = 'none'; }`;

/** 見張りが兆しを見つけた日の様子。 */
const ALARM = { ...LIVE, security: { ...LIVE.security, signals24h: 2, high24h: 1, last: { label: '大量の持ち出し', at: ago(42), severity: 'high' } } };

await takeAdminShots({
  '/admin/dashboard/live': LIVE, '/admin/dashboard/stream': () => sse, '/admin/dashboard/stats': STATS, '/admin/effect': { figures: FIGURES }, '/admin/effect/reports': { reports: [{ id: 'er1', month: '2026-11', kind: 'monthly', headline: REPORT.body.summary[0], createdAt: REPORT.createdAt }] },
  '/admin/effect/reports/er1': { report: REPORT, markdown: effectReportMarkdown(REPORT, '見本商事株式会社') },
  '/admin/usage': USAGE, '/admin/ai-usage': AI_USAGE, '/admin/runs': runsOf, '/admin/runs/r3': RUN, '/admin/schedules': SCHEDULES, '/admin/audit-events': AUDIT,
  '/admin/service-report': SERVICE, '/help/feedback': FEEDBACK, '/help/feedback/suggest': SUGGEST, '/help/articles': { items: [{ id: 'agent-minutes', title: agentName('minutes'), category: 'agents' }], manuals: [] }, '/admin/connections/recipients': RECIPIENTS, '/admin/support': SUPPORT,
  '/admin/machine': MACHINE, '/admin/machine/runtime': RUNTIME, '/admin/machine/runtime/samples': SAMPLES, '/admin/machine/law-watch': { on: true, lastRun: { startedAt: at('12-21 05:00'), finishedAt: at('12-21 05:06'), read: 41, failed: 0 }, trouble: [], left: [] },
  '/admin/machine/logs': LOGS, '/admin/machine/logs/digests': { items: ['2026-12-20', '2026-12-19'].map((day) => ({ day, rows: 18240, nowRows: 18240, sha256: 'x', chain: 'x', intact: true })) }, '/admin/machine/logs/files': { items: [['api.log', 18.2], ['worker.log', 9.6], ['access.log', 31.4]].map(([name, mb]) => ({ name, size: mb * 1e6, updatedAt: ago(4) })), configured: true }, '/admin/machine/evidence': { items: [{ id: 'ev1', scope: 'tenant', tenantId: 't-mihon', reason: '不審なログインの調べ', createdKind: 'user', createdBy: '鈴木 美咲', rangeFrom: at('12-11 00:00'), rangeTo: at('12-18 10:00'), status: 'ready', size: 48_200_000, sha256: '9f2c41ab77e05d13c8', failure: null, createdAt: at('12-18 10:02'), readyAt: at('12-18 10:03'), deletedAt: null }] },
}, [
  ['ad-now', '/admin', [keep('.effect-headline', '.pair-grid', '.tiles', 'h1', 'h2', '.updated-at'), marks([
    [1, '.seg', '', 'top'], [2, '.effect-headline'], [3, '.pair'], [4, '.pair:nth-child(3) .pair-avatar.busy'], [5, '.tiles']])], { width: 1000 }],
  ['ad-agents', '/admin', [keep('.agent-grid', '.health-list'), "document.querySelectorAll('.agent-all')[0].open = true;", marks([[1, '.security-watch', '', 'corner'], [2, '.agent-state.busy:not(.security-watch)', '', 'corner'], [3, '.agent-all[open] summary', '', 'after'], [4, '.agent-state:not(.busy)', '', 'corner'], [5, 'main .card', '接続先']])], { width: 1000 }],
  ['ad-board', '/board', [], { full: true, width: 1500, height: 900 }],
  ['ad-flow', '/admin', [keep('.flow'), "document.querySelector('details.fold').open = true;", marks([[1, '.flow'], [2, '.flow p.waiting', '', 'right'], [3, 'details.fold'], [4, '.backlog'], [5, '.events', '', 'left']])], { width: 1000 }],
  ['ad-effect', '/admin', ["click('集計');", wait(900), keep('.effect'), "click('2026 年 11 月');", wait(700), "{ let el = [...document.querySelectorAll('.effect-report h1, .effect-report h2, .effect-report h3, .effect-report h4')].find((x) => x.textContent === '時間の節約'); while (el) { const next = el.nextElementSibling; el.remove(); el = next; } }", marks([[1, '.effect .seg', '', 'left'], [2, '.effect .effect-headline'], [3, '.effect .tiles'], [4, '.effect .dash-grid'], [5, '.effect-reports .row', '', 'left'], [6, '.effect-report .btn', 'コピー', 'left']])], { width: 1000 }],
  ['ad-stats', '/admin', ["click('集計');", wait(900), off('.effect'), marks([[1, '.small-seg:not(.effect .small-seg)', '', 'after'], [2, 'main.canvas > .tiles'], [3, 'main.canvas > .dash-grid'], [4, '.table-scroll'], [5, '.dash-grid.three']])], { width: 1000 }],
  ['ad-usage', '/admin/usage', ["document.querySelector('.grid2').remove(); document.querySelectorAll('main.canvas > .stats, main.canvas > table, main.canvas > h3, main.canvas > p').forEach((x) => x.remove());",
    marks([[1, '.aiu-months'], [2, '.stats'], [3, '.meter'], [4, 'label.field'], [5, '.aiu-changes']])], { width: 1000 }],
  ['ad-usage-detail', '/admin/usage', ["document.querySelectorAll('.card > :not(.grid2)').forEach((x) => x.remove());",
    marks([[1, '.grid2 table'], [2, '.grid2 table:last-child', '', 'top'], [3, 'main.canvas > .stats'], [4, 'main.canvas > table']])], { width: 1000 }],
  ['ad-runs', '/admin/runs', [`click('${agentName('minutes')}');`, wait(), marks([[1, '.audit-filter'], [2, '.fold-head'], [3, '.fold-row.open .error'], [4, '.fold-row.open .steps'], [5, '.run-calls li', '失敗'], [6, '.fold-row.open .kv']])], { width: 1000 }],
  ['ad-schedules', '/admin/runs/schedules', [marks([[1, 'tbody tr:first-child'], [2, 'tbody tr:first-child td:last-child .status', '', 'after'], [3, 'tbody tr:last-child td:last-child .status', '', 'after'], [4, '.fold-row']])], { width: 1000 }],
  ['ad-audit', '/admin/audit', ["document.querySelectorAll('.audit-table tr.clickable')[1].click();", wait(), marks([[1, '.audit-filter'], [2, '.audit-filter .btn', '', 'after'], [3, 'tr[aria-expanded="true"]'], [4, '.audit-detail'], [5, 'main.canvas > .btn', '', 'after']])], { width: 1000 }],
  ['ad-service', '/admin/service', [marks([[1, '.service-months'], [2, 'main.canvas > .card'], [3, '.row .btn', '書き出す', 'left']])]],
  ['ad-security', '/admin', [keep('.agent-grid'), "[...document.querySelectorAll('.agent-state')].slice(1).forEach((x) => { x.style.display = 'none'; }); document.querySelector('.agent-grid').style.gridTemplateColumns = '380px';", marks([[1, '.security-watch .chip', '', 'after'], [2, '.security-watch .agent-body > .muted.small', 'Google', 'after'], [3, '.security-watch .agent-body > .small:not(.muted)', '', 'after']])], { width: 760, paths: { '/admin/dashboard/live': ALARM, '/admin/dashboard/stream': () => ({ ...sse, body: `data: ${JSON.stringify(ALARM)}\n\n` }) } }],
  ['ad-help-review', '/admin/helpReview', ["click('補足の案');", wait(900), marks([[1, 'tbody tr'], [2, '.note-suggestion select'], [3, '.note-suggestion textarea'], [4, '.note-suggestion .btn'], [5, 'button.link', '外す', 'after'], [6, 'main.canvas > table:last-of-type']])]],
  ['ad-recipients', '/admin/connectors/recipients', ["[...document.querySelectorAll('tbody tr')].slice(8).forEach((x) => { x.style.display = 'none'; });", marks([[1, 'tbody tr'], [2, 'tbody tr:nth-child(5)'], [3, 'tbody tr:nth-child(6)']])], { width: 1100 }],
  ['ad-support', '/admin/support', [marks([[1, '.support-ask:nth-child(2)'], [2, 'select', '', 'bottom'], [3, '.btn', '切る', 'after'], [4, 'main.canvas > .card:last-child']])]],
  ['ad-machine', '/admin/machine', ["document.querySelectorAll('main.canvas > *').forEach((x) => { if (!x.matches('h1, h2, .page-title, .status-panel') && !x.querySelector('h1')) x.style.display = 'none'; });", marks([[1, '.status-banner'], [2, '.status-items'], [3, '.status-tiles'], [4, '.status-banner .btn', '', 'top']])], { ...ONSITE, width: 1000 }],
  ['ad-machine-env', '/admin/machine', ["document.querySelector('.status-panel').remove(); document.querySelectorAll('.status-items').forEach((x) => x.remove());", card('稼働環境', 'サーバーの資源'), marks([[1, '.runtime-card'], [2, '.resource-card'], [3, '.resource-card .seg', '', 'left']])], { ...ONSITE, width: 1000 }],
  ['ad-machine-parts', '/admin/machine', ["document.querySelector('.status-panel').remove(); document.querySelectorAll('.status-items').forEach((x) => x.remove());", card('各部の動き', 'バックアップ', '更新', '制度の見回り'), marks([[1, '#health-parts'], [2, '#health-backup'], [3, '#health-backup .btn', '', 'after'], [4, '#health-update .btn', '', 'after'], [5, '.btn', '見回りを切る', 'after']])], { ...ONSITE, width: 1000 }],
  ['ad-machine-logs', '/admin/machine', ["document.querySelector('.status-panel').remove(); document.querySelectorAll('.status-items').forEach((x) => x.remove());", card('システムログ', 'サーバーのログのファイル', '証拠保全'), "click('証拠保全', 'button');", wait(), marks([[1, 'main .card select', '', 'left'], [2, 'main .btn', 'ダウンロード（JSON）', 'top'], [3, '.log-form textarea', '', 'left']])], { ...ONSITE, width: 1000 }],
]);
