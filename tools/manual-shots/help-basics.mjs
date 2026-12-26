/**
 * @file ヘルプの「基本の操作」の記事（画面の見方・秘書の使い方・承認のしかた。docs/help/start-screen.md・start-secretary.md・start-approvals.md）に載せる、画面の見本を撮る。
 *
 * ほかの記事の道具と違い、部品だけでなく**画面全体**をそのまま動かして撮る（上の帯・左のメニュー・秘書の場所を説明するため）。
 * 画面からの要求（`/v1/`）はすべてこの道具が答え、架空の会社のデータだけを渡す。API・データベース・AI には届かない。
 *
 * 使い方は help-mail.mjs と同じ。図の名前を添えると、その図だけを撮る（例: `node --import tsx tools/manual-shots/help-basics.mjs screen-menu`）
 */

import { AG02_MINUTES as MINUTES, AG03_SCHEDULING as SCHEDULING, OFFICIAL_AGENTS, RETIRED_AGENT_IDS } from '../../packages/core/src/agents/index.ts';
import { SCHEDULING_CONFIRM as CONFIRM } from '../../packages/core/src/agents/scheduling-confirm.ts';
import { DEFAULT_USER_SETTINGS } from '../../packages/shared/src/index.ts';
import { ago, approvalOf, json, marks, takeHelpShots } from './help.mjs';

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

/** 画面からの要求への答え。図ごとに変えるのは `scene`（承認待ち・秘書の答え・ピン止め）だけ。 */
const scene = {};
function answer({ path, method }) {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  const items = { items: [], total: 0 };
  const table = {
    '/me': ME, '/me/settings': { ...SETTINGS, menu: { ...SETTINGS.menu, pinned: scene.pinned } }, '/agents': { agents: AGENTS }, '/approvals': { items: scene.approvals }, '/approvals/decided': { items: DECIDED, total: DECIDED.length }, '/jobs': items,
    '/notifications': { items: [], unread: 3, total: 0, offset: 0, pageSize: 50 }, '/secretary/lookups': { items: [] }, '/secretary/lookups/claim': { items: [] }, '/secretary/home': HOME,
    '/mail/count': { reply: 2 }, '/onboarding/tour': { completedAt: ago(9999) }, '/extension-apps': { apps: [] }, '/me/connections': { items: [] }, '/me/app-links': { items: [] },
    '/me/canva': { configured: false, connected: false, connectedAt: null }, '/law-gaps': { rows: [] },
  };
  if (p === '/secretary' && method === 'POST') return json({ layer: 'full', evidence: [], tokensUsed: 0, elapsedMs: 900, ...scene.reply });
  return p in table ? json(table[p]) : json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る ------------------------------------------------------------------------------------------

const READY = "for (let i = 0; i < 40 && !document.querySelector('.home-message, .fold-row'); i++) await new Promise((r) => setTimeout(r, 250)); if (!document.querySelector('.left')) throw new Error('画面が出ていません');";
/** 秘書のキャンバスの幅を決める（既定は残りの半分で、それより広くはならない）。 */
const canvas = (px) => `document.querySelector('.panes').style.setProperty('--talk-px', '${px}px');`;
/** 秘書の入力欄に書いて送る。 */
const ask = (text) => `const box = document.querySelector('.secretary-input textarea');
Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(text)}); box.dispatchEvent(new Event('input', { bubbles: true }));
await new Promise((r) => setTimeout(r, 200)); document.querySelector('.secretary .send').click(); await new Promise((r) => setTimeout(r, 900)); document.activeElement?.blur();`;
const wide = { width: 1200, height: 760 };

/** 左に番号を置く余白を取る。 */
const ROOM = "document.querySelector('main.canvas').style.padding = '20px 48px';";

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
];
const only = process.argv.slice(2);
for (const [name, set, steps, full] of SHOTS.filter(([n]) => only.length === 0 || only.includes(n))) {
  Object.assign(scene, { approvals: [], reply: { text: PLAN }, pinned: null }, set);
  await takeHelpShots(answer, [[name, READY, steps, full]]);
}
