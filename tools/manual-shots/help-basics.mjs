/**
 * @file ヘルプの「基本の操作」の記事（画面の見方・秘書の使い方・承認のしかた・秘書にできること・業務を実行する・メモと催促・定時実行・秘書に覚えてもらう・個人設定・音声・報告を書き出す。docs/help/start-*.md、report-export.md）に載せる、画面の見本を撮る。
 *
 * ほかの記事の道具と違い、部品だけでなく**画面全体**をそのまま動かして撮る（上の帯・左のメニュー・秘書の場所を説明するため）。
 * 画面からの要求（`/v1/`）はすべてこの道具が答え、架空の会社のデータだけを渡す。API・データベース・AI には届かない。
 *
 * 使い方は help-mail.mjs と同じ。図の名前を添えると、その図だけを撮る（例: `node --import tsx tools/manual-shots/help-basics.mjs screen-menu`）
 */

import { AG02_MINUTES as MINUTES, AG03_SCHEDULING as SCHEDULING, OFFICIAL_AGENTS, RETIRED_AGENT_IDS } from '../../packages/core/src/agents/index.ts';
import { SCHEDULING_CONFIRM as CONFIRM } from '../../packages/core/src/agents/scheduling-confirm.ts';
import { SLIDES } from '../../packages/core/src/agents/basic.ts';
import { BUILTIN_TOOLS, ToolRegistry, buildAgentHelp, describeRule, googleScopeLabel, stepLabel } from '../../packages/core/src/index.ts';
import { memoTimeText } from '../../packages/core/src/memos/read.ts';
import { memoAddedText } from '../../packages/core/src/secretary/memos.ts';
import { DEFAULT_USER_SETTINGS } from '../../packages/shared/src/index.ts';
import { NOW, ago, approvalOf, finishedRun, json, marks, takeHelpShots } from './help.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const ME = {
  tenant: { id: 't-mihon', name: '見本商事株式会社', shortName: '見本商事', logo: null, status: 'active' },
  user: { id: 'u-tanaka', displayName: '田中 一郎', email: 'tanaka@mihon-shoji.example', roles: ['approver', 'member'] },
  auth: { method: 'session' }, csrfToken: 'x', workspaceSource: 'google', photo: null, serverVersion: null, driveFiles: true, cards: true, inventory: true, expenses: true, projects: true,
};
const SETTINGS = {
  ...DEFAULT_USER_SETTINGS,
  secretary: { ...DEFAULT_USER_SETTINGS.secretary, name: 'みらい', callMe: '田中さん' },
  menu: { hidden: [], order: [], pinned: null, categories: [{ id: 'c1', name: 'ブリーフ' }, { id: 'c2', name: '経理' }], categoryOf: { 'morning-brief': 'c1', 'weekly-brief': 'c1', expenses: 'c2', quote: 'c2' } },
  launcher: { hidden: [], links: [{ id: 'l1', label: '見本の問屋の発注', url: 'https://order.example/' }] },
};
const AGENTS = OFFICIAL_AGENTS.filter((a) => !RETIRED_AGENT_IDS.has(a.id)).map((a) => ({
  id: a.id, version: a.version, name: a.name, category: a.category, description: a.description, inputs: a.inputs, hasApproval: a.steps.some((s) => s.type === 'approval'),
  stepCount: a.steps.length, menu: a.menu !== false, schedulable: true, needsConnection: [], extension: null,
}));
const HOME = {
  message: '今日は 13 時から見本工房との打ち合わせがあります。承認待ちが 2 件、まだ見ていないお知らせが 3 件あります。',
  suggestions: ['今日の予定は？', '13 時の打ち合わせの準備をして', '返信が要るメールはある？'],
  example: '1 月の全社会議の案内文を作って',
};
const PLAN = `今日の予定は 3 件です。

| 時刻 | 予定 | 場所 |
|---|---|---|
| 11:00 〜 11:30 | 部内の定例 | 会議室 A |
| 13:00 〜 14:00 | 見本工房との打ち合わせ | 会議室 B |
| 16:00 〜 16:30 | 新しいお店の相談 | オンライン |

13 時の打ち合わせまで、1 時間半あいています。`;
const RULE = `夏季休暇は **3 日**です。7 月から 9 月の間に、続けてでも分けてでも取れます。

取りたい日の 2 週間前までに、上長に申請してください。`;

const SUZUKI = 'suzuki@mihon-shoji.example';
const YAMAMOTO = 'yamamoto@kobo.example';
const SLOTS = ['1/12（火）14:00〜15:00', '1/13（水）10:00〜11:00', '1/14（木）15:00〜16:00'];
const MAIL = `山本様\n\nお世話になっております。見本商事の田中です。\n新しい看板の打ち合わせの日程をご相談させてください。\n次の 3 つのうち、ご都合のよい日時をお知らせいただけますか。\n\n${SLOTS.map((s, i) => `${i + 1}. ${s}`).join('\n')}`;
const SEND = {
  ...approvalOf({
    def: SCHEDULING, gate: 'gate-invite', texts: { propose: '田中さんと鈴木さんの空いている時間から、候補を 3 つ選びました。' },
    calls: [{ name: 'schedule.send_candidates', args: { title: '新しい看板の打ち合わせ', attendees: [SUZUKI, YAMAMOTO], subject: '新しい看板の打ち合わせの日程のご相談', body: MAIL }, shown: `宛先: ${YAMAMOTO}\n件名: 新しい看板の打ち合わせの日程のご相談\n\n${MAIL}` }],
  }), id: 'a-send', inFlow: true,
};
const TITLE = '新しいお店の定例';
const SHARE = {
  ...approvalOf({
    def: MINUTES, gate: 'gate-share',
    artifacts: [{ id: 'art-1', runId: 'r1', kind: 'document', title: `${TITLE} 議事録`, createdAt: ago(3), body: `# ${TITLE}（12 月 21 日）\n\n参加者: 田中 一郎、鈴木 美咲、高橋 健\n\n## 決定事項\n- 看板は、店の名前だけの木の看板にする\n- 開店の日は 4 月 1 日のまま動かさない` }],
    calls: [{ name: 'chat.post', args: { space: 'spaces/1', text: `【議事録】${TITLE}（12 月 21 日）\n決定: 木の看板にする／開店の日は 4 月 1 日のまま` }, shown: '見本工房との打ち合わせ' }],
  }), id: 'a-share', createdAt: ago(25), requestedBy: '高橋 健',
};
const INVITE = {
  ...approvalOf({
    def: CONFIRM, gate: 'gate-invite', texts: { check: `山本様が **${SLOTS[1]}** を選びました。` },
    calls: [{ name: 'schedule.invite', args: { requestId: 'sr-1' }, shown: `予定: 新しい看板の打ち合わせ\n日時: ${SLOTS[1]}\n招く人: ${SUZUKI}、${YAMAMOTO}` }],
  }), id: 'a-invite', createdAt: ago(80),
};
const DECIDED = [
  { id: 'd1', runId: 'r8', agentName: SCHEDULING.name, decision: 'approved', decidedAt: ago(60 * 20), comment: null, requestedBy: null, present: '新しい看板の打ち合わせの候補を、山本様に送ります。', done: [{ text: `候補のメールを送りました（宛先: ${YAMAMOTO}）`, link: null, error: null }, { text: 'カレンダーに「仮押さえ」を 3 件入れました', link: 'https://calendar.google.com/', error: null }] },
  { id: 'd2', runId: 'r7', agentName: MINUTES.name, decision: 'rejected', decidedAt: ago(60 * 47), comment: '金額の行を消してから、もう一度お願いします', requestedBy: '高橋 健', present: '', done: [] },
];

// 秘書にできること
const DECK = 'ローカルで動く LLM の最近の動向を 8 ページのスライドにして';
const QUOTES = `今月届いた見積もりのメールは 3 件です。

| 会社 | 内容 | 金額（税込） | 期限 |
|---|---|---|---|
| [見本工房](https://mail.google.com/mail/u/0/#all/1) | 木の看板 | 88,000 円 | 1/15 |
| [見本家具](https://mail.google.com/mail/u/0/#all/2) | 商品の棚 3 台 | 132,000 円 | 1/8 |
| [見本印刷](https://mail.google.com/mail/u/0/#all/3) | 開店のチラシ 500 枚 | 27,500 円 | 書かれていません |`;

// 業務を実行する（日程調整を例にする）
const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const FORM = { title: '新しい看板の打ち合わせ', attendees: `${SUZUKI}, ${YAMAMOTO}`, durationMin: '60', period: '来月の中ごろ' };
const RUNNING = {
  run: { id: 'r1', jobId: 'j1', status: 'running', startedAt: ago(1), endedAt: null, failureReason: null },
  job: { agentId: SCHEDULING.id, input: FORM, requestedBy: 'u-tanaka' }, artifacts: [], decisions: [],
  plan: SCHEDULING.steps.map((x) => ({ stepId: x.id, label: stepLabel(x), kind: x.type })),
  steps: SCHEDULING.steps.slice(0, 2).map((x, i) => ({ id: `s${i}`, runId: 'r1', stepId: x.id, label: stepLabel(x), seq: i, kind: 'agent', status: i ? 'running' : 'succeeded', input: null, output: null, startedAt: ago(i ? 0.2 : 1), endedAt: i ? null : ago(0.2) })),
};
const job = (id, agentId, status, min) => ({ run: { id, status, startedAt: ago(min) }, job: { agentId } });
const JOBS = [job('h1', SCHEDULING.id, 'awaiting_approval', 2), job('h2', 'meeting-prep', 'completed', 35), job('h3', 'document-draft', 'completed', 60 * 19), job('h4', MINUTES.id, 'cancelled', 60 * 47)];
const PREP = finishedRun('meeting-prep', {}, `**13:00 〜 14:00 見本工房との打ち合わせ**（会議室 B）

- **相手**: 山本 直子様
- **前回決まったこと**: 看板は木にする。大きさは次回決める
- **確かめること**: 看板の大きさと、取り付けの日`, { steps: [['prep', '準備']] });

// メモと催促。時刻の言い方と知らせの文は、本物の組み立て（memos/・secretary/memos.ts）に合わせる
const at = (hm, day = 21) => new Date(`2026-12-${day}T${hm}:00+09:00`).toISOString();
const when = (iso) => memoTimeText(iso, new Date(NOW), 'Asia/Tokyo');
const memo = (id, text, remindAt = null, dueAt = null, over = {}) => ({
  id, text, kind: dueAt ? 'todo' : 'note', state: 'open', source: 'text', createdAt: ago(60), closedAt: null,
  remindAt, remindText: remindAt && when(remindAt), dueAt, dueText: dueAt && when(dueAt), overdue: !!dueAt && dueAt < NOW, ...over,
});
const ESTIMATE = memo('m1', '見積の確認', at('13:00'));
const MEMOS = {
  overdue: [memo('m0', '山本様に見積もりを送る', null, at('18:00', 18))], today: [ESTIMATE, memo('m2', '会議の資料を作る', null, at('17:00'))],
  upcoming: [], untimed: [memo('m3', '棚の寸法は 90 センチ')], closed: [], canRecord: true,
};
const notice = (id, title, min, read = false) => ({ id, tenantId: 't-mihon', userId: 'u-tanaka', kind: 'memo', title, body: '', runId: null, readAt: read ? ago(min) : null, createdAt: ago(min) });
const NOTICES = [
  notice('n3', '「会議の資料を作る」の期限です。終わりましたか', 60 * 17 + 30), notice('n2', '17:00までの「会議の資料を作る」、進んでいますか', 60 * 20 + 30, true), notice('n1', '13:00 です。見積の確認', 60 * 21 + 30, true),
];

// 定時実行
const schedule = (id, agentId, rule, next, last, over = {}) => ({ id, tenantId: 't-mihon', userId: 'u-tanaka', agentId, rule, label: describeRule(rule), input: {}, timezone: 'Asia/Tokyo', enabled: true, nextRunAt: at(...next), lastRunAt: last && at(...last), ...over });
const SCHEDULES = [
  schedule('t1', 'morning-brief', { kind: 'business', hour: 7, minute: 30 }, ['07:30', 22], ['07:30', 21]),
  schedule('t2', 'weekly-brief', { kind: 'weekly', weekday: 1, hour: 7, minute: 0 }, ['07:00', 28], ['07:00', 21]),
  schedule('t3', 'meeting-prep', { kind: 'weekdays', hour: 8, minute: 30 }, ['08:30', 22], null, { enabled: false }),
];

// 秘書に覚えてもらう
const REMEMBER = '山田さんは経理の担当';
const GROWTH = {
  memories: 4, learnedThisWeek: 2, preferences: 2, promoted: 1, corrections: { thisWeek: 2, lastWeek: 5, per100: 4 },
  profile: { updatedAt: ago(60 * 30), body: `## 役割と担当
- 営業と店舗の内装の窓口
- 見積もりの確認と承認

## よく関わる人と取引先
- 山田さん（経理）
- 見本工房の山本様

## いま進んでいること
- 新しい看板づくり（大きさは次回決める）

## よく頼むこと
- 会議の準備と議事録

## 仕事のやり方の好み
- 見積書の宛名は「御中」にする

## よく使う言葉
- （まだ分かりません）` },
};
const remembered = (id, text, over = {}) => ({ id, text, source: 'secretary', createdAt: ago(60 * 24), kind: 'fact', agentName: null, ...over });
const MEMORIES = [
  remembered('k1', REMEMBER), remembered('k2', '答えは短く、結論から書く', { kind: 'preference' }),
  remembered('k3', '見積はいつも税込みで書く', { kind: 'preference', agentName: '見積書の作成' }), remembered('k4', '「資料にして」はスライドの作成に取り次ぐ', { kind: 'routing' }),
];
const CASES = [
  { id: 'c1', title: '新しい看板づくり', state: '見本工房から見積もりが届いた', nextStep: '大きさを決めて返事をする', dueOn: '2027-01-15', lastDay: '2026-12-21', mailCategory: { id: 'm1', name: '見本工房' } },
  { id: 'c2', title: '商品の棚の入れ替え', state: '見本家具の返事を待っている', nextStep: '棚の寸法を伝える', dueOn: '2026-12-18', lastDay: '2026-12-17', mailCategory: null },
];
const TALKS = [
  { id: 'l1', message: '看板の見積もり、どうなった？', reply: '見本工房から 88,000 円（税込）の見積もりが届いています。期限は 1/15 です。', layer: 'full', agentId: null, runId: null, createdAt: ago(25), mentions: [{ kind: 'mail', title: '看板のお見積もり', url: 'https://mail.google.com/mail/u/0/#all/1' }] },
  { id: 'l2', message: '山田さんは経理の担当だと覚えておいて', reply: `覚えました: ${REMEMBER}`, layer: 'direct', agentId: null, runId: null, createdAt: ago(60 * 20), mentions: [] },
];

// 個人設定
const USAGE = { seat: '標準', thisMonth: { runs: 64, costJpy: 0 }, availableAgents: 18, ai: { usedJpy: 420, limitJpy: 3000 }, compartments: [], compartmentLabels: [], groups: ['営業部'], plan: null };
const GOOGLE = {
  available: true, connected: true, googleEmail: ME.user.email, connectedAt: ago(60 * 24 * 40), checkedAt: ago(60), needsReconnect: false,
  scopes: ['gmail.readonly', 'gmail.send', 'calendar.events', 'tasks', 'drive.file'].map((scope) => ({ scope, label: googleScopeLabel(scope), granted: true })),
};

// 報告を書き出す（ブリーフの画面を例にする）
const BRIEF_FILE = '朝のブリーフ 2026年12月21日';
const BRIEFS = ['12-21', '12-18', '12-17', '12-16'].map((d, i) => ({ runId: `b${i}`, agentId: 'morning-brief', title: '朝のブリーフ', createdAt: `2026-${d}T07:30:00+09:00` }));
const BRIEF = ['おはようございます。13 時から見本工房さんとの打ち合わせです。', '', '## 今日の予定', '- **13:00〜14:00** 見本工房 打ち合わせ（見本工房 本社）', '- **16:00〜16:30** 部内の定例（オンライン）', '', '## ToDo', '- 【今日まで】出展の申込書の下書きを確かめる'].join('\n');
const EXPORT_OPTIONS = {
  formats: ['gdoc', 'pdf'], last: { format: 'gdoc', destination: 'default', folderId: 'd1', folderName: '朝礼の資料' }, canPickFolder: true, canUseDrive: true,
  previous: [{ name: '朝のブリーフ 2026年12月18日', url: 'https://docs.google.com/document/d/1', format: 'gdoc', at: ago(60 * 72) }],
};

/** 秘書に渡す書類の見本。 */
const FILES = ['見本工房_見積書.pdf', '見本家具_見積書.pdf'];

/** 画面からの要求への答え。図ごとに変えるのは `scene`（承認待ち・秘書の答え・ピン止め）だけ。 */
const scene = {};
function answer({ path, method }) {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  const items = { items: [], total: 0 };
  const table = {
    '/me': ME, '/me/settings': { ...SETTINGS, menu: { ...SETTINGS.menu, pinned: scene.pinned } }, '/agents': { agents: AGENTS }, '/approvals': { items: scene.approvals }, '/approvals/decided': { items: DECIDED, total: DECIDED.length }, '/jobs': { items: scene.jobs, total: scene.jobs.length }, '/runs/r1': RUNNING, '/runs/h2': PREP,
    [`/help/agents/${SCHEDULING.id}`]: { ...buildAgentHelp(SCHEDULING, registry), companyNote: null, guide: 'start-scheduling' }, '/memos': MEMOS,
    '/schedules': { items: SCHEDULES }, '/me/growth': GROWTH, '/me/memories': { items: MEMORIES }, '/me/cases': { items: CASES, total: CASES.length }, '/me/conversations': { items: TALKS, total: TALKS.length }, '/me/promotions': { items: [{ id: 'p1', text: '見積もりの控えは「見積」フォルダーに入れる', status: 'approved', comment: null, createdAt: ago(60 * 48), decidedAt: ago(60 * 48) }] }, '/mail/lessons': items,
    '/briefs': { items: BRIEFS, more: false, running: null }, '/briefs/b0': { brief: { ...BRIEFS[0], body: BRIEF } }, '/exports/options': EXPORT_OPTIONS,
    '/me/usage': USAGE, '/me/sessions': items, '/me/google': GOOGLE, '/me/google-agent': { available: false, connected: false, googleEmail: null, connectedAt: null, missing: [] }, '/cards/google': { connected: true, granted: false, auto: false },
    '/notifications': { items: scene.notices, unread: scene.notices.length ? 1 : 3, total: scene.notices.length, offset: 0, pageSize: 50 }, '/secretary/lookups': { items: scene.lookups }, '/secretary/lookups/claim': { items: [] }, '/secretary/home': HOME,
    '/mail/count': { reply: 2 }, '/onboarding/tour': { completedAt: ago(9999) }, '/extension-apps': { apps: [] }, '/me/connections': { items: [] }, '/me/app-links': { items: [] },
    '/me/canva': { configured: false, connected: false, connectedAt: null }, '/law-gaps': { rows: [] },
  };
  if (p === '/secretary' && method === 'POST') return json({ layer: 'full', evidence: [], tokensUsed: 0, elapsedMs: 900, ...scene.reply });
  if (p === '/exports' && method === 'POST') return scene.external ? json({ error: '社外の人が見られるフォルダです', external: scene.external }, 409) : json({ name: BRIEF_FILE, url: 'https://docs.google.com/document/d/2', folderName: 'M2Office／ブリーフ', replaced: false, external: false });
  if (p === '/me/voice-test' && method === 'POST') return json({ text: '田中さん、秘書のみらいです。よろしくお願いします。', audio: '', sampleRate: 24000, notes: [] });
  if (p === '/files' && method === 'POST') { scene.uploaded = (scene.uploaded ?? 0) + 1; return json({ id: `f${scene.uploaded}`, name: FILES[scene.uploaded - 1] }); }
  return p in table ? json(table[p]) : json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る ------------------------------------------------------------------------------------------

const READY = "for (let i = 0; i < 40 && !document.querySelector('.home-message, .fold-row, main .card, .m-memo-row'); i++) await new Promise((r) => setTimeout(r, 250)); if (!document.querySelector('.left, .m-memo')) throw new Error('画面が出ていません');";
/** 秘書のキャンバスの幅を決める（既定は残りの半分で、それより広くはならない）。 */
const canvas = (px) => `document.querySelector('.panes').style.setProperty('--talk-px', '${px}px');`;
/** 秘書の入力欄に書いて送る。 */
const ask = (text) => `const box = document.querySelector('.secretary-input textarea');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(text)}); box.dispatchEvent(new Event('input', { bubbles: true }));
await new Promise((r) => setTimeout(r, 200)); document.querySelector('.secretary .send').click(); await new Promise((r) => setTimeout(r, 900)); document.activeElement?.blur();`;
/** 欄に値を入れる（選ぶ欄・時刻・長い文）。 */
const write = (sel, value) => `{ const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); await new Promise((r) => setTimeout(r, 200)); }`;
const GEAR = "document.querySelector('.user-card .gear').click(); await new Promise((r) => setTimeout(r, 300)); if (!document.querySelector('.settings-menu')) throw new Error('個人設定の一覧が開いていません');";
const wide = { width: 1200, height: 760 };

/** 左に番号を置く余白を取る。 */
const ROOM = "document.querySelector('main.canvas').style.padding = '20px 48px';";

/**
 * 秘書との音声を始めたところにする。マイク・スピーカー・サーバーへの接続は使わず、画面に届く知らせだけをまねる。
 *
 * @param said 届いたことにする知らせ（聞こえた言葉 `heard`・秘書の言葉 `reply`・画面に出す答え `secretary`）
 */
const talk = (...said) => `navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [] });
const node = () => ({ gain: {}, connect: (x) => x });
window.AudioContext = class { audioWorklet = { addModule: async () => {} }; createMediaStreamSource() { return node(); } createGain() { return node(); } close() {} };
window.AudioWorkletNode = class { port = {}; connect(x) { return x; } };
let line; window.WebSocket = class extends EventTarget { static OPEN = 1; readyState = 1; send() {} close() {} constructor() { super(); line = this; setTimeout(() => this.dispatchEvent(new Event('open')), 50); } };
document.querySelector('.secretary-avatar').click(); await new Promise((r) => setTimeout(r, 500));
for (const m of ${JSON.stringify(said)}) { line.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(m) })); await new Promise((r) => setTimeout(r, 150)); }
document.activeElement?.blur(); if (!document.querySelector('.secretary-caption')) throw new Error('字幕が出ていません');
// 番号を文のすぐ横に付けられるよう、文の幅に縮める
for (const s of ['.secretary-caption', '.secretary-status']) document.querySelector(s).style.width = 'fit-content';`;
const SAY_TABLE = '今月届いた見積もりを、表にして画面に出して';
const BRIEF_PAGE = { path: '/agents/morning-brief', width: 1100, height: 900 };

const SHOTS = [
  // 画面の見方
  ['screen-overview', { approvals: [SHARE, INVITE] }, [canvas(360), ask('今日の予定は？'), marks([['1', '.topbar', '', 'middle'], ['2', '.nav-top', '', 'corner'], ['3', '.nav-bottom', '', 'corner'], ['4', 'main.canvas', '', 'corner'], ['5', 'aside.talk', '', 'corner'], ['6', '.secretary-input', '', 'right']])], { path: '/', ...wide }],
  ['screen-menu', { approvals: [SHARE, INVITE], pinned: ['minutes', 'mail', 'scheduling'] }, ["click('ブリーフ', '.left button')", "[...document.querySelectorAll('.left .nav-more')].at(5).click();", marks([['1', '.nav-top button', '議事録', 'right'], ['2', '.left button', 'ブリーフ', 'right'], ['3', '.row-menu', '', 'after'], ['4', '.nav-sash', '', 'middle'], ['5', '.gear', '', 'top']])], { path: '/', width: 1000, height: 960 }],
  ['screen-top', {}, ["document.querySelector('.topbar-menu [aria-label=アプリ]').click();", marks([['1', '.brand-home', '', 'bottom'], ['2', '.version-badge', '', 'bottom'], ['3', '.topbar-menu [aria-label=アプリ]', '', 'left'], ['4', '.launcher-head .link-btn', '', 'left']])], { path: '/', width: 1000, height: 760, clip: ['.topbar', '.topbar-popover'], pad: [0, 8] }],
  // 秘書の使い方
  ['secretary-home', { approvals: [SHARE, INVITE] }, [ROOM, marks([['1', '.home-avatar', '', 'top'], ['2', '.home-message'], ['3', '.home-suggestions'], ['4', '.home-tip']])], { path: '/', ...wide, clip: ['.home-avatar', '.home-message', '.home-suggestions', '.home-tip'], pad: [40, 40] }],
  ['secretary-bar', {}, [marks([['1', '.secretary-avatar', '', 'top'], ['2', '.secretary-input', '', 'middle'], ...['秘書にできること', '書類を渡す', 'ドライブから渡す', '録音して渡す', '音声で話す', '送る'].map((t, i) => [String(i + 3), '.secretary .icon-btn', t, 'top'])])], { path: '/', ...wide, clip: ['.pane-footer'], pad: [0, 6] }],
  ['secretary-answer', { reply: { text: RULE, evidence: [{ label: '就業規則', value: '第 24 条（夏季休暇）', kind: 'source', cited: true }] } }, [canvas(760), ask('夏季休暇は何日ありますか'), "document.querySelector('.evidence-fold').open = true;", marks([['1', '.canvas-request', '', 'right'], ['2', '.canvas-result .md', '', 'right'], ['3', '.evidence-fold summary', '', 'after'], ['4', '.talk-toggle', '', 'after']])], { path: '/', width: 1760, height: 760, clip: ['aside.talk .talk-head', '.evidence-fold'], pad: [16, 14] }],
  // 承認のしかた
  ['approval-canvas', { approvals: [SEND] }, [canvas(760), marks([['1', '.talk .reply h2, .talk .reply h3', '判断するもの', 'right'], ['2', '.talk .reply h2, .talk .reply h3', '承認すると', 'right'], ['3', '.talk .btn', '承認する', 'bottom'], ['4', '.talk .btn', '却下する', 'bottom']])], { path: '/', width: 1760, height: 980, clip: ['.talk-head', '.talk .fold-row'], pad: [16, 18] }],
  ['approval-tray', { approvals: [SHARE, INVITE] }, [ROOM, `click(${JSON.stringify(MINUTES.name)}, 'main .fold-head')`, marks([['1', 'main .fold-head'], ['2', 'main .reply h2, main .reply h3', '判断するもの', 'right'], ['3', 'main .reply h2, main .reply h3', '承認すると', 'right'], ['4', 'main .btn', '承認する', 'bottom']])], { path: '/approvals', width: 1160, height: 1000, clip: ['main h1', 'main .fold-row.open', 'main .fold-row:nth-of-type(2)'], pad: [40, 12] }],
  ['approval-reject', { approvals: [SHARE, INVITE] }, [ROOM, `click(${JSON.stringify(MINUTES.name)}, 'main .fold-head')`, "click('却下する', 'main .btn');", `await new Promise((r) => setTimeout(r, 300)); const why = document.querySelector('.reject-reason textarea');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(why, '投稿先は「店舗」のスペースにしてください'); why.dispatchEvent(new Event('input', { bubbles: true })); why.blur();`,
    marks([['1', '.reject-reason textarea', '', 'right'], ['2', '.reject-reason .btn', '却下する', 'bottom'], ['3', '.reject-reason .btn', '戻る', 'bottom']])], { path: '/approvals', width: 1160, height: 1100, clip: ['.fold-row.open .fold-body > p', '.reject-reason'], pad: [40, 34] }],
  ['approval-decided', {}, [ROOM, `click(${JSON.stringify(SCHEDULING.name)}, 'main .fold-head')`, marks([['1', 'main .fold-head'], ['2', '.decided .done-list', '', 'right'], ['3', '.decided .reply', '', 'right'], ['4', '.decided a.btn', '', 'after']])], { path: '/approvals', width: 1160, height: 900, clip: ['main .section-title', 'main .fold-row.open', 'main .fold-row:last-of-type'], pad: [40, 12] }],
  // 秘書にできること
  ['examples-table', { reply: { text: QUOTES } }, [canvas(760), ask('今月届いた見積もりのメールを、会社・金額・期限の表にして'), marks([['1', '.canvas-request', '', 'right'], ['2', '.canvas-result table', '', 'corner']])], { path: '/', width: 1760, height: 760, clip: ['aside.talk .talk-head', '.canvas-result'], pad: [16, 14] }],
  ['examples-task', { reply: { text: `担当の業務「${SLIDES.name}」に頼みました。終わりましたらお伝えします。`, lookup: { runId: 'r1', request: DECK } }, lookups: [{ runId: 'r1', request: DECK, agentName: SLIDES.name, agentId: SLIDES.id, proactive: false, status: 'running', done: false, progress: `「${SLIDES.name}」を進めています`, since: ago(0.8), text: null, failureReason: null, endedAt: null, told: false }] },
    [canvas(420), ask(DECK), marks([['1', '.canvas-request'], ['2', '.canvas-result .md'], ['3', '.secretary-status .lookup', '', 'after']])], { path: '/', width: 1200, height: 640 }],
  ['examples-files', {}, [`const picker = document.querySelector('.secretary input[type=file]'), dt = new DataTransfer(); for (const n of ${JSON.stringify(FILES)}) dt.items.add(new File(['x'], n, { type: 'application/pdf' }));
picker.files = dt.files; picker.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 1200)); if (document.querySelectorAll('.attached').length !== 2) throw new Error('書類が渡っていません');`,
    `const box = document.querySelector('.secretary-input textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'この 2 社の見積書を比べて'); box.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 300));`,
    marks([['1', '.secretary .icon-btn', '書類を渡す', 'top'], ['2', '.attached-list', '', 'right'], ['3', '.secretary-input', '', 'right']])], { path: '/', width: 1000, height: 760, clip: ['.pane-footer'], pad: [0, 6] }],
  // 業務を実行する
  ['agent-form', {}, [ROOM, ...Object.entries({ 目的: FORM.title, 参加者: FORM.attendees, 所要: FORM.durationMin, 希望: FORM.period }).map(([k, v]) => `{ const el = find(${JSON.stringify(k)}, 'main .field').querySelector('input, textarea'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); }`),
    marks([['1', 'main .helptip-btn', '', 'after'], ['2', 'main .field'], ['3', 'main .btn', '実行', 'after']])], { path: `/agents/${SCHEDULING.id}`, width: 1100, height: 900, clip: ['main h1', 'main .card'], pad: [40, 14] }],
  ['agent-help', {}, [ROOM, "document.querySelector('main .helptip-btn').click(); await new Promise((r) => setTimeout(r, 300)); click('注意点とよくある質問を見る', '.agent-help button');",
    marks([['1', '.agent-help .summary'], ['2', '.agent-help .flow-mini'], ['3', '.agent-help .examples'], ['4', '.agent-help .link-btn', '注意点'], ['5', '.agent-help .link-btn', 'くわしい使い方']])], { path: `/agents/${SCHEDULING.id}`, width: 1100, height: 900, clip: ['main h1', '.agent-help'], pad: [40, 14] }],
  ['agent-running', {}, [ROOM, marks([['1', '.running .doing', '', 'left'], ['2', '.running .step-progress', '', 'left'], ['3', '.running .btn', '中止', 'after']])], { path: '/runs/r1', width: 1100, height: 700, clip: ['main h1', 'main .card.running'], pad: [40, 14] }],
  ['agent-history', { jobs: JOBS }, [ROOM, "click('会議の準備', 'main .fold-head'); await new Promise((r) => setTimeout(r, 600));", marks([['1', 'main .fold-head .status', '', 'after'], ['2', 'main .fold-row.open .fold-head'], ['3', 'main .fold-row.open .reply'], ['4', 'main .fold-row.open .btn.danger', '', 'after']])], { path: '/history', width: 1100, height: 900, clip: ['main h1', 'main .fold-row:last-of-type', 'main .fold-row.open'], pad: [40, 12] }],
  // メモと催促
  ['memo-add', { reply: { text: memoAddedText(ESTIMATE, new Date(NOW), 'Asia/Tokyo') } }, [canvas(760), ask('メモして、午後一番で見積の確認'), marks([['1', '.canvas-request', '', 'right'], ['2', '.canvas-result .md', '', 'right']])], { path: '/', width: 1760, height: 760, clip: ['aside.talk .talk-head', '.canvas-result'], pad: [16, 14] }],
  ['memo-notice', { notices: NOTICES }, [ROOM, marks([['1', 'main .notice-line', '13:00'], ['2', 'main .notice-line', '17:00'], ['3', 'main .notice-line', '「会議']])], { path: '/notifications', width: 1100, height: 700, clip: ['main h1', 'main .fold-row:last-of-type'], pad: [40, 12] }],
  ['memo-mobile', {}, ["const page = document.querySelector('.m-memo'); page.style.cssText = 'max-width:390px;min-height:0;margin:24px auto;padding:12px 16px 24px;border:1px solid var(--line);border-radius:28px;background:var(--panel)';",
    marks([['1', '.m-memo-record', '', 'after'], ['2', '.m-memo-input'], ['3', '.m-memo-section'], ['4', '.m-memo-actions .btn', '済み', 'top'], ['5', '.m-memo-actions .btn', 'あとで', 'top']])], { path: '/m/memo', width: 800, height: 760, clip: ['.m-memo'], pad: [205, 16] }],
  // 定時実行
  ['schedule-list', {}, [ROOM, marks([['1', 'main .btn', '追加', 'after'], ['2', 'main .card h3 .status', '', 'after'], ['3', 'main .card .kv'], ['4', 'main .card .btn', '編集', 'bottom'], ['5', 'main .card .btn', '停止する', 'bottom'], ['6', 'main .card .btn', '今すぐ実行', 'bottom'], ['7', 'main .card .btn', '削除', 'after']])], { path: '/schedules', width: 1100, height: 900, clip: ['main h1', 'main .card:last-of-type'], pad: [40, 14] }],
  ['schedule-add', {}, [ROOM, "click('追加', 'main .btn'); await new Promise((r) => setTimeout(r, 300));", write('#schedule-agent', 'document-draft'), write('#schedule-kind', 'weekly'), write('#schedule-weekday', '5'), write('#schedule-time', '16:00'),
    write('main .field textarea', '今週の仕事のまとめを 1 ページで。来週の予定も最後に入れる'), marks([['1', '#schedule-agent'], ['2', '.schedule-when'], ['3', 'main .field textarea'], ['4', 'main .btn', '保存', 'bottom']])], { path: '/schedules', width: 1100, height: 1100, clip: ['main h1', 'main .card'], pad: [40, 14] }],
  // 秘書に覚えてもらう
  ['memory-tell', { reply: { text: `覚えました: ${REMEMBER}\n個人設定の「記憶とデータ」で、覚えていることの確認と削除ができます。` } }, [canvas(760), ask('山田さんは経理の担当だと覚えておいて'), marks([['1', '.canvas-request', '', 'right'], ['2', '.canvas-result .md', '', 'right']])], { path: '/', width: 1760, height: 760, clip: ['aside.talk .talk-head', '.canvas-result'], pad: [16, 14] }],
  ['memory-growth', {}, [ROOM, marks([['1', 'main .growth .tiles'], ['2', 'main .growth-head']])], { path: '/settings/memory', width: 1100, height: 1200, clip: ['main h1', 'main .growth'], pad: [40, 14] }],
  ['memory-list', {}, [ROOM, "document.querySelectorAll('main .memory-fold').forEach((d) => { if (/進んでいる案件|覚えていること/.test(d.querySelector('summary').textContent)) d.open = true; }); await new Promise((r) => setTimeout(r, 300));",
    marks([['1', 'main .card .check', '覚えることを許す'], ['2', 'main .memory-fold summary', '進んでいる案件'], ['3', 'main .memory-fold summary', '覚えていること'], ['4', 'main .memory-fold .badge', '好み'], ['5', 'main .memory-fold summary', 'しまったもの']])], { path: '/settings/memory', width: 1100, height: 2000, clip: ['main .card:nth-of-type(2)'], pad: [40, 14] }],
  ['memory-log', {}, [ROOM, marks([['1', 'main .card .check', '会話を残す'], ['2', "main input[placeholder='言葉で探す']"], ['3', '.conversation-mentions', '', 'left'], ['4', '.conversation-log .btn', '削除', 'top']])], { path: '/settings/memory', width: 1100, height: 2000, clip: ['main .card:nth-of-type(3)'], pad: [40, 14] }],
  // 個人設定
  ['settings-menu', {}, [GEAR, marks([['1', '.user-card .gear', '', 'top'], ['2', '.settings-menu', '', 'corner']])], { path: '/', width: 1000, height: 640 }],
  ['settings-profile', {}, [ROOM, marks([['1', 'main .card', '利用状況', 'corner'], ['2', 'main .profile-avatar'], ['3', 'main .field', '自宅'], ['4', 'main .field', 'いつもの勤務地', 'corner'], ['5', 'main .btn', '保存', 'after']])], { path: '/settings/profile', width: 1100, height: 1200, clip: ['main h1', 'main .card:last-of-type'], pad: [40, 14] }],
  ['settings-secretary', {}, [ROOM, marks([['1', 'main .field', '秘書の名前'], ['2', 'main .field', '応対スタイル'], ['3', 'main .field', '提案の積極性', 'corner'], ['4', 'main .field', '音声で話したとき'], ['5', 'main .field', '話し方の指示'], ['6', 'main .field', 'アバター']])], { path: '/settings/secretary', width: 1100, height: 1600, clip: ['main h1', 'main .card'], pad: [40, 14] }],
  ['settings-notify', {}, [ROOM, marks([['1', 'main .notify-group'], ['2', 'main .quiet-hours'], ['3', 'main .check', '会社の休みの日'], ['4', 'main .check', 'Chat']])], { path: '/settings/notifications', width: 1100, height: 1600, clip: ['main h1', 'main .card'], pad: [40, 14] }],
  ['settings-google', {}, [ROOM, marks([['1', 'main .grant-list'], ['2', 'main .btn', '接続し直す', 'bottom'], ['3', 'main .btn', '許可の状況', 'bottom'], ['4', 'main .btn', '切断', 'after']])], { path: '/settings/google', width: 1100, height: 900, clip: ['main h1', 'main .card'], pad: [40, 22] }],
  // 音声で秘書に話しかける
  ['voice-talk', {}, [talk({ type: 'heard', text: '明日の予定は？' }, { type: 'reply', text: '明日は 10 時から部内の定例、15 時から見本家具さんの来社です。' }),
    marks([['1', '.secretary-avatar', '', 'top'], ['2', '.secretary-caption', '', 'after'], ['3', '.secretary .icon-btn', '音声を終わる', 'top'], ['4', '.secretary-status', '', 'after']])], { path: '/', width: 1000, height: 760, clip: ['.pane-footer'], pad: [0, 6] }],
  ['voice-canvas', {}, [canvas(560), talk({ type: 'heard', text: SAY_TABLE }, { type: 'secretary', request: SAY_TABLE, reply: { text: QUOTES, layer: 'full', evidence: [] } }, { type: 'reply', text: '見積もりは 3 件です。くわしくは画面に出しました。' }),
    marks([['1', '.secretary-caption', '', 'after'], ['2', '.canvas-request', '', 'right'], ['3', '.canvas-result table', '', 'corner']])], { path: '/', width: 1360, height: 640 }],
  ['voice-settings', {}, [ROOM, "{ const el = [...document.querySelectorAll('main .field')].find((f) => f.querySelector('label').textContent === '話し方の指示').querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'ゆっくり、短めに話して'); el.dispatchEvent(new Event('input', { bubbles: true })); }",
    "click('声を試す', 'main .btn'); await new Promise((r) => setTimeout(r, 600)); [...document.querySelectorAll('main .grid2 .field')].forEach((f) => { if (/^(秘書の名前|自分の呼ばれ方|応対スタイル|提案の積極性)/.test(f.textContent)) f.style.display = 'none'; });",
    marks([['1', 'main .check', '声で答える'], ['2', 'main .check', '会話を文字で出す'], ['3', 'main .grid2 .field', '声おまかせ', 'corner'], ['4', 'main .field', '話し方の指示'], ['5', 'main .btn', '声を試す', 'after'], ['6', '.voice-test-result']])], { path: '/settings/secretary', width: 1100, height: 1600, clip: ['main .card h3', 'main .card .check', '.voice-test-result'], pad: [40, 14] }],
  // 報告を書き出す
  ['export-button', {}, [ROOM, "document.querySelector('.briefs-meta .export-actions .btn').click(); await new Promise((r) => setTimeout(r, 700)); document.activeElement?.blur();",
    marks([['1', '.export-actions .btn', '書き出す', 'top'], ['2', '.export-more', '', 'top'], ['3', '.export-note', '', 'after']])], { ...BRIEF_PAGE, clip: ['.briefs-head', '.briefs-body', '.briefs-list'], pad: [40, 14] }],
  ['export-menu', {}, [ROOM, "document.querySelector('.briefs-meta .export-more').click(); await new Promise((r) => setTimeout(r, 700)); document.activeElement?.blur();",
    marks([['1', '.export-field select', '', 'top'], ['2', '.export-field:nth-of-type(2) select', '', 'top'], ['3', '.export-form .btn', '書き出す', 'top'], ['4', '.export-auto-open'], ['5', '.export-menu-previous']])], { ...BRIEF_PAGE, clip: ['.briefs-head', '.briefs-body', '.export-menu', '.briefs-list'], pad: [40, 14] }],
  ['export-external', { external: { folderName: '見本工房との共有', people: 2, domains: ['mihon-kobo.example'], anyone: false, unknown: false } }, [ROOM, "document.querySelector('main.canvas').style.paddingTop = '44px';", "document.querySelector('.briefs-meta .export-actions .btn').click(); await new Promise((r) => setTimeout(r, 700)); document.activeElement?.blur(); document.querySelectorAll('.briefs-body > :not(.briefs-meta), .briefs-item:not(.on)').forEach((x) => { x.style.display = 'none'; });",
    marks([['1', '.export-note.warn'], ['2', '.export-note .btn', '書き出す', 'bottom'], ['3', '.export-note .btn', 'キャンセル', 'bottom']])], { ...BRIEF_PAGE, clip: ['.briefs-head', '.briefs-meta'], pad: [40, 30] }],
];
const only = process.argv.slice(2);
for (const [name, set, steps, full] of SHOTS.filter(([n]) => only.length === 0 || only.includes(n))) {
  Object.assign(scene, { approvals: [], reply: { text: PLAN }, pinned: null, jobs: [], notices: [], lookups: [], uploaded: 0, external: null }, set);
  await takeHelpShots(answer, [[name, READY, steps, full]]);
}
