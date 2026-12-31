/**
 * @file ヘルプの管理者向けの記事のうち「接続」（Gemini・Google Workspace・Google Chat・更新サイト・LINE・窓口のメール・外部のサービス）の図を撮る。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `node --import tsx tools/manual-shots/help-admin-connections.mjs`（図の名前を並べれば、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 *
 * Google や LINE の画面はまねて作らず、M2Office の画面だけを写す。鍵・URL・アドレスはすべて架空のもの。
 */

import { googleScopeLabel } from '../../packages/core/src/google/oauth.ts';
import { GOOGLE_MCP_PRODUCTS } from '../../packages/core/src/google/agent/products.ts';
import { DEFAULT_USER_SETTINGS } from '../../packages/shared/src/index.ts';
import { agentName, at, off, takeAdminShots, USERS, wait } from './admin-page.mjs';
import { ago, marks, type } from './help.mjs';

const CLIENT = '123456789012-mihon.apps.googleusercontent.com';
const REDIRECT = 'https://mihon.m2office.example/v1/oauth/google/callback';
const SCOPES = [['calendar.events', 'sensitive', ['scheduling', 'meeting-prep']], ['drive.file', 'non-sensitive', ['document-draft', 'slides']], ['gmail.readonly', 'restricted', ['secretary-lookup', 'meeting-prep']], ['tasks', 'sensitive', ['minutes']]];
const person = (u, googleEmail, o = {}) => ({ userId: u.id, name: u.displayName, email: u.email, connected: !!googleEmail, googleEmail, connectedAt: googleEmail ? at('11-02 09:20') : null, missing: [], ...o });
const PEOPLE = [person(USERS[0], USERS[0].email), person(USERS[1], USERS[1].email), person(USERS[2], USERS[2].email, { missing: [googleScopeLabel('tasks')] }), person(USERS[3], null)];
const GOOGLE = {
  clientId: CLIENT, secretRegistered: true, pickerKeyRegistered: true, updatedAt: at('11-02 09:10'), redirectUri: REDIRECT, projectNumber: '123456789012', workspaceSource: 'google',
  apiGaps: [{ service: 'tasks.googleapis.com', label: 'Google Tasks API', firstSeenAt: ago(60), lastSeenAt: ago(20) }],
  chatApp: { registered: true, clientEmail: 'm2office-chat@mihon-example.iam.gserviceaccount.com', updatedAt: at('11-02 09:40'), hook: false, subscription: '' },
  requiredScopes: SCOPES.map(([scope, level]) => ({ scope, level, label: googleScopeLabel(scope) })), users: PEOPLE,
};
const GEMINI = {
  mode: 'byok', keyRegistered: true, updatedAt: at('11-02 09:00'), models: {}, effective: 'tenant', platformKeyAvailable: false, platformAllowed: false,
  defaults: { fast: 'gemini-3.5-flash-lite', standard: 'gemini-3.5-flash', advanced: 'gemini-3.1-pro', research: 'gemini-3.5-flash', live: 'gemini-3.1-flash-live' },
};
const settings = (o = {}) => ({ '/admin/connections': { ai: { deployment: 'cloud', policy: 'cloud', effective: 'cloud', localConfigured: false, ...o.ai }, gemini: { ...GEMINI, ...o.gemini }, google: { ...GOOGLE, ...o.google } } });
const health = (group, target, name, o = {}) => ({ group, target, name, state: 'ok', active: false, calls: 12, fails: 0, avgMs: 420, lastError: null, ...o });
const HEALTH = { items: [
  health('ai', 'gemini', 'Gemini', { calls: 36, avgMs: 2300, active: true }), health('google', 'gmail', 'Gmail', { today: 184 }), health('google', 'calendar', 'カレンダー', { calls: 8, today: 61 }), health('google', 'drive', 'ドライブ', { calls: 0, avgMs: null, today: 12 }),
] };
const AGENT = {
  available: true, state: 'ready', deadline: '2027-02-01', pastDeadline: false, client: { clientId: '123456789012-ai.apps.googleusercontent.com', updatedAt: at('12-20 10:00') },
  checks: Object.entries(GOOGLE_MCP_PRODUCTS).map(([product, { label, service }]) => ({ product, label, service, ok: true, reason: null })), checkedAt: ago(20), switchedAt: null, granted: ['u-suzuki', 'u-tanaka'], usage: [], dailyLimit: 10000,
  externalMail: true, connected: 3, mailPace: { minutes: 15, daytime: false }, restAverage: [{ label: 'Gmail', calls: 1840 }, { label: 'カレンダー', calls: 320 }], exception: null,
};

// ---- 会社の外のサービス ----
const SITE = { siteUrl: 'https://www.mihon-shoji.example', username: 'm2office' };
const services = ({ wordpress = SITE, line = { botName: '見本商事', basicId: '@mihon' }, mailbox = { email: 'info@mihon-shoji.example' } } = {}) => ({ '/admin/extensions': { items: [
  { id: 'web-columns', webColumns: { wordpress } }, { id: 'inquiries', inquiries: { line, mailbox } },
] } });
const RISKS = [['read', '読むだけ'], ['draft', '下書きや資料を作る'], ['write-internal', '社内に書き込む'], ['external-send', '社外や他の人へ送る'], ['financial', 'お金に関わる処理をする']].map(([value, text]) => ({ value, text }));
const ROLES = [['read', '読む'], ['prepare', '準備'], ['review', '見直し'], ['commit', '確定'], ['revert', '戻す']].map(([value, text]) => ({ value, text }));
const tool = (name, description, role, risk, o = {}) => ({ name, description, role, risk, riskText: RISKS.find((r) => r.value === risk).text, enabled: true, roleReviewed: false, ...o });
const conn = (id, name, url, authState, tools, o = {}) => ({
  id, name, url, description: '', auth: authState.type, origin: 'manual', originText: '管理者が登録', tools, profile: null, usedBy: [], authState, sendPolicy: 'block', ...o,
});
const oauth = (o = {}) => ({ type: 'oauth', text: '接続できます', ready: true, clientId: '', secretSet: false, autoRegister: true, autoRegistered: true, redirectUri: 'https://mihon.m2office.example/v1/connections/callback', scopes: [], connectedUsers: 3, preset: null, ...o });
const SHOP = conn('shop', '注文の管理', 'https://mcp.order.example/mcp', oauth(), [
  tool('search_orders', '注文を番号・日付・取引先で探します', 'read', 'read'), tool('draft_order', '注文の下書きを作ります', 'prepare', 'draft'), tool('submit_order', '下書きの注文を確定します', 'commit', 'external-send'),
], { profile: { summary: '仕入先への注文を探し、下書きを作り、確定します', site: false, reviewedAt: null, unreviewed: 3, agentId: null } });
const WIKI = conn('deepwiki', 'DeepWiki', 'https://mcp.deepwiki.com/mcp', { type: 'none', text: '認証なし', ready: true }, [
  tool('ask_wiki_question', '公開リポジトリについて質問し、答えを得ます', 'read', 'read'), tool('read_wiki_structure', '公開リポジトリの説明文書の目次を得ます', 'read', 'read'),
], { originText: 'クルー「リポジトリ調査」', usedBy: [{ id: 'd', name: 'リポジトリ調査' }] });
const CHAT_TOOL = conn('slack', 'Slack', 'https://mcp.slack.com/mcp', oauth({
  text: '設定が必要です', ready: false, autoRegister: false, autoRegistered: false, connectedUsers: 0, scopes: ['search:read.public', 'channels:history', 'users:read', 'chat:write'],
  preset: { id: 'slack', name: 'Slack', setup: ['Slack のワークスペースに社内向けのアプリを作る', 'アプリの「OAuth & Permissions」に、この画面の戻り先の URL を登録する', 'アプリの User Token Scopes に、この画面に出る権限を足す', '「Agents & AI Apps」で、Slack の MCP サーバの利用をオンにする', 'ワークスペースの管理者がアプリを承認する運用なら、承認を受ける'], source: 'Slack', checkedAt: '2026-09-27' },
}), []);
const mcp = (...items) => ({ '/admin/connections/mcp': { items, risks: RISKS, roles: ROLES, presets: [{ id: 'slack', name: 'Slack', description: 'Slack のメッセージを検索し、読み、送ります', url: 'https://mcp.slack.com/mcp' }], localPolicy: false } });
const HOTEL = conn('site', 'サイトの更新の口', 'https://mcp.site.example/mcp', oauth({ text: '接続できます' }), [], { profile: { summary: '採用のサイトのお知らせとページを直します', site: true, siteName: '見本商事 採用サイト', siteUrl: 'https://recruit.mihon-shoji.example', reviewedAt: ago(9000), unreviewed: 0, agentId: 'site-updates:site' } });
const ACCESS = { scopes: {}, targets: [], groups: [{ id: 'g1', name: '広報', memberCount: 2 }], users: USERS.map(({ id, displayName, email }) => ({ id, displayName, email })) };

/** 番号の見出しの付いた「追加の機能」を開く。 */
const openExtra = (id) => `document.querySelector('#${id}').open = true;`;
/** 「Google Workspace」の画面から、選んだ囲みだけを残す。 */
const CARDS = { status: '.card:has(> .google-status)', client: '#google-client', agent: '#google-agent', extra: '.card:has(> .google-extra)', health: '.card:has(.health-list)' };
const only = (name) => Object.entries(CARDS).filter(([k]) => k !== name).map(([, sel]) => off(`main ${sel}`)).join('');
/** 「追加の機能」のうち、選んだものだけを残して開く。 */
const extra = (id) => `${only('extra')}${off(`.google-extra:not(#${id})`)}${openExtra(id)}`;
const row = (name) => `click(${JSON.stringify(name)}, '.fold-head');`;
const G = '/admin/connectors/google';

await takeAdminShots({
  ...settings(), ...services(), ...mcp(SHOP, CHAT_TOOL, WIKI), '/admin/dashboard/connections': HEALTH, '/admin/connections/google-agent': AGENT, '/admin/connections/google-agent/mailbox': { available: true, connected: true, connectedAt: ago(900) },
  '/admin/connections/google/login-audit': { state: 'disconnected', email: null, assignee: null, connectedAt: null, read: null },
  '/admin/connections/gemini/test': ({ body }) => ({ ok: true, model: body?.kind === 'live' ? GEMINI.defaults.live : GEMINI.defaults.standard, ms: 812 }),
  '/admin/google-permissions': { items: SCOPES.map(([scope, level, agents]) => ({ scope, level, tools: [], agents: agents.map(agentName) })) },
  '/admin/settings': { privacy: { googleDataRetentionDays: 7 } }, '/admin/access': ACCESS, '/admin/extensions/sites': { sites: [{ key: 'rest', name: '見本商事' }] },
  '/admin/extensions/site-updates/wordpress-users': { items: [{ userId: 'u-ogawa', name: '小川 さやか', username: 'ogawa', displayName: 'ogawa', roles: ['編集者'], connectedAt: at('12-02 14:00') }] },
  '/admin/connections/mcp/site/users': { items: [] },
  '/admin/connections/line': { ok: true, webhookUrl: 'https://mihon.m2office.example/v1/hooks/line/mihon-0000000000000000' },
}, [
  ['cn-gemini', '/admin/connectors/gemini', ["click('文章を試す');", wait(500), marks([[1, '.kv .badge', '', 'after'], [2, '.kv .btn', '音声', 'after'], [3, 'input[type=password]'], [4, '.grid2 .field'], [5, '.btn', '保存', 'bottom'], [6, '.health-list']])]],
  ['cn-policy', '/admin/connectors/gemini', [off('main .card:not(:has(.segmented))'), marks([[1, '.segmented'], [2, '.row .btn', 'ローカル AI', 'after']])], { paths: settings({ ai: { deployment: 'onsite', policy: 'local-first', effective: 'local-first', localConfigured: true } }) }],
  ['cn-google-status', G, [only('status'), marks([[1, '.google-status li'], [2, '.google-status li', '従業員の接続'], [3, '.google-gap']])]],
  ['cn-google-client', G, [only('client'), marks([[1, '#google-client .btn', '必要な API'], [2, '#google-client .uri'], [3, '#google-client .grid2 .field', 'クライアント ID'], [4, '#google-client .grid2 .field', 'クライアント シークレット', 'corner'], [5, '#google-client .btn', '保存'], [6, '#google-client .btn', 'Google で確認', 'bottom'], [7, '#google-client .btn.danger', '', 'after']])]],
  ['cn-google-extra', G, [only('extra'), openExtra('google-picker'), openExtra('google-audit'), wait(400), marks([[1, '#google-picker summary'], [2, '#google-picker input'], [3, '#google-chat summary'], [4, '#google-audit summary'], [5, '#google-audit .btn', '', 'after']])]],
  ['cn-people', '/admin/connectors/people', [marks([[1, 'tbody tr'], [2, '.warn-inline'], [3, 'tbody tr', '小川']])]],
  ['cn-scopes', '/admin/connectors/permissions', [marks([[1, 'tbody tr'], [2, 'tbody .badge', '', 'bottom'], [3, 'thead th', '利用する業務', 'after']])]],
  ['cn-agent', G, [only('agent'), marks([[1, '#google-agent .google-step'], [2, '#google-agent .google-step', '2'], [3, '#google-agent .google-step', '3'], [4, '#google-agent .google-step', '4'], [5, '#google-agent .btn', '準備を確かめる'], [6, '#google-agent .btn', 'AI のための接続に', 'after']])]],
  ['cn-exception', G, [only('agent'), marks([[1, '#google-agent a.btn'], [2, '#google-agent button.btn', '届け出た', 'after']])], { paths: { '/admin/connections/google-agent': { ...AGENT, available: false, exception: { filedAt: null, filedBy: null } } } }],
  ['cn-chat-key', G, [extra('google-chat'), wait(400), marks([[1, '#google-chat textarea'], [2, '#google-chat .btn', 'ファイルを選ぶ'], [3, '#google-chat .btn', '登録', 'after']])], { paths: settings({ google: { chatApp: { registered: false, clientEmail: '', updatedAt: null, hook: false, subscription: '' } } }) }],
  ['cn-chat-inbound', G, [extra('google-chat'), wait(400), marks([[1, '#google-chat .btn', '受け口の URL', 'after'], [2, '#google-chat input[placeholder*="subscriptions"]'], [3, '#google-chat .btn', '保存', 'after']])]],
  // 従業員の個人設定の「通知」（Google の許可を 1 つ足す案内が出たところ）
  ['cn-chat-me', '/settings/notifications', [wait(600), off('main.canvas > .error, main .notify-group, main .quiet-hours, main .card > .btn, main .card > p.muted'), "[...document.querySelectorAll('main .card h4')].filter((x) => x.textContent.startsWith('Chat に送らない')).forEach((x) => { x.style.display = 'none'; });", "[...document.querySelectorAll('main .check')].forEach((x) => { if (!/^Chat/.test(x.textContent.trim()) && !x.closest('.chat-kinds')) x.style.display = 'none'; });", marks([[1, 'main .check', 'Chat'], [2, 'main .btn', 'Google の許可を足す', 'after'], [3, '.chat-kinds']])], { paths: {
    '/me/settings': { ...DEFAULT_USER_SETTINGS, notifications: { ...DEFAULT_USER_SETTINGS.notifications, channels: { chat: true } } }, '/me/notifications/chat': { appReady: true, dmReady: false }, '/me/notifications/chat/setup': { needsScope: 'chat.spaces.create' }, '/agents': { agents: [] },
  } }],
  ['cn-wordpress', '/admin/connectors/wordpress', [marks([[1, '.site-row'], [2, '.site-row-action .btn', '', 'after'], [3, '.site-row-scope'], [4, '.site-row table'], [5, '.site-row', '見本商事 採用サイト']])], { paths: mcp(HOTEL) }],
  ['cn-wordpress-new', '/admin/connectors/wordpress', [type('input[aria-label="WordPress のサイトの URL"]', SITE.siteUrl), marks([[1, 'input[aria-label="WordPress のサイトの URL"]'], [2, 'input[aria-label="WordPress の利用者名"]'], [3, 'input[type=password]'], [4, '.btn', '接続']])], { paths: { ...services({ wordpress: null }), ...mcp() } }],
  ['cn-line', '/admin/connectors/line', [type('input[aria-label="チャネルのシークレット"]', '0000000000'), type('input[aria-label="チャネルのアクセストークン"]', '0000000000'), marks([[1, 'input[aria-label="チャネルのシークレット"]'], [2, 'input[aria-label="チャネルのアクセストークン"]'], [3, '.btn', '接続']])], { paths: services({ line: null }) }],
  ['cn-mailbox', '/admin/connectors/mailbox', [marks([[1, '.row strong', '', 'top'], [2, '.btn', '切断', 'after'], [3, '.btn', '許可し直す', 'after']])]],
  ['cn-slack-notify', '/admin/connectors/slack', [type('input[aria-label="Slack のアプリの鍵"]', '0000000000'), marks([[1, 'input[aria-label="Slack のアプリの鍵"]'], [2, '.btn', '接続']])], { paths: { '/admin/connections/slack': { connected: false, team: '', botName: '', connectedAt: null, problem: null } } }],
  ['cn-mcp', '/admin/connectors/mcp', [row('注文の管理'), wait(300), "document.querySelector('.tool-list').open = true;", wait(300), marks([[1, 'main .btn', '＋ 接続を追加'], [2, '.conn-row .fold-head', '注文の管理'], [3, '.connection-profile p'], [4, '.connection-profile .btn', 'この役割で使う', 'after'], [5, '.tool-list summary'], [6, 'th', '役割', 'top'], [7, 'th', '危険度', 'top'], [8, 'th', '利用', 'top'], [9, '.fold-body .btn', '接続を確認'], [10, '.fold-body .btn', 'ツールを取り直す', 'bottom'], [11, '.fold-body .btn', '削除', 'after']])]],
  ['cn-mcp-add', '/admin/connectors/mcp', ["click('＋ 接続を追加');", wait(300), type('input[placeholder^="https://mcp"]', 'https://mcp.order.example/mcp'), marks([[1, '.preset-row .btn'], [2, 'input[placeholder^="https://mcp"]'], [3, '.grid2 .field', '認証', 'corner'], [4, '.btn', '追加']])], { paths: mcp(WIKI) }],
  ['cn-slack', '/admin/connectors/mcp', [row('Slack'), wait(400), "document.querySelector('.auth-settings details').open = true;", wait(200), marks([[1, '.auth-settings .copy-row'], [2, '.auth-settings details'], [3, '.auth-settings .form-grid'], [4, '.auth-settings .btn', '登録'], [5, '.auth-settings .btn', '自分で接続'], [6, '.fold-body .btn', 'ツールを取り直す', 'bottom']])], { paths: mcp(CHAT_TOOL) }],
]);
