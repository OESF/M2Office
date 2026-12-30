/**
 * @file ヘルプの管理者向けの記事のうち「クルー」と「拡張機能」の図を撮る。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `node --import tsx tools/manual-shots/help-admin-extensions.mjs`（図の名前を並べれば、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 *
 * クルーと拡張機能の名前・説明・使う道具は、同梱の本物の定義から作る（図の中身が本物とずれないように）。会社の設定・URL・鍵はすべて架空のもの。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { importLines } from '../../packages/core/src/crm/service.ts';
import { BUILTIN_EXTENSIONS } from '../../packages/core/src/extensions/hub.ts';
import { loadExtensions, loadTemplates } from '../../packages/core/src/extensions/loader.ts';
import { BUILTIN_TOOLS, ToolRegistry } from '../../packages/core/src/index.ts';
import { tableTools } from '../../packages/core/src/extension-tables/tools.ts';
import { DEFAULT_TENANT_SETTINGS } from '../../packages/shared/src/index.ts';
import { AGENTS, at, takeAdminShots, USERS, wait } from './admin-page.mjs';
import { ago, marks, type } from './help.mjs';

const ROOT = new URL('../../extensions', import.meta.url).pathname;
const registry = new ToolRegistry().extend(BUILTIN_TOOLS);
const RISK_WORDS = {
  read: '読むだけ（書き込みも送信もしない）', draft: '下書きや資料を作る（送信はしない）', 'write-internal': '社内に書き込む（ToDo の登録など）',
  'external-send': '社外や他の人へ送る（必ず承認のあと）', financial: 'お金に関わる処理をする（必ず承認のあと）',
};
const icons = { 'equipment-lending': 'package', 'visitor-log': 'users' };

/** 拡張機能の定義（パッケージ）から、画面に渡す形を作る（`packages/api/src/routes/extensions.ts` の `describe` と同じ中身）。 */
function view({ manifest, icon, readme, agents, connectors, tables, rules, data, screens, triggers, companyRules }, o = {}) {
  const own = tables?.length ? tableTools(manifest.id, manifest.name, tables, rules, data, screens) : [];
  const remote = connectors.flatMap((c) => c.tools.map((t) => ({ name: `${c.id}.${t.name}`, does: `${t.description}（外部のサービス「${c.name}」を使います）`, risk: t.risk })));
  const { tools, max_risk_level: max } = manifest.permissions;
  return {
    id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description ?? '', publisher: manifest.publisher, icon: icon ?? null, iconName: null, readme: readme ?? null,
    counts: { agents: agents.length, connectors: connectors.length, tools: remote.length }, agents: agents.map((a) => ({ id: a.id, name: a.name, summary: a.help?.summary ?? a.description })),
    companyRules: (companyRules ?? []).map(({ title, reason }) => ({ title, reason })), mailWindows: (triggers ?? []).filter((t) => t.kind === 'mail').map((t) => ({ name: t.name, address: t.address, external: t.external === true })),
    connectors: connectors.map((c) => ({ id: c.id, name: c.name, description: c.description ?? '', url: c.url, auth: c.auth.type, authText: '認証なし（公開されている情報だけを扱います）', tools: [] })),
    permissions: { maxRisk: max, maxRiskText: RISK_WORDS[max], tools: tools.map((name) => {
      const t = registry.get(name) ?? own.find((x) => x.name === name);
      return { name, does: t?.helpText ?? remote.find((x) => x.name === name)?.does ?? name, risk: t?.risk ?? null };
    }) },
    origin: 'official', originText: '公式', originalName: null, renamable: false, editable: false, installed: null, enabled: false, needsReconsent: false, unmet: [], hasSettings: false, active: false, tidied: false, scope: 'all', ...o,
  };
}

const OFFICIAL = loadExtensions(ROOT, registry, AGENTS.map((a) => a.id)).packages;
const TEMPLATES = loadTemplates(ROOT, registry).packages;
const official = (dir) => OFFICIAL.find((p) => p.manifest.id.endsWith(dir));
const template = (dir) => TEMPLATES.find((p) => p.manifest.id === `template.${dir}`);
const installed = { installed: { version: '1.0.0', installedAt: at('11-10 10:00') }, enabled: true, active: true, renamable: true };
const REVIEW = view(official('contract-review'));
const WIKI = view(official('deepwiki-research'));
const LENDING = view(template('equipment-lending'), { ...installed, id: 'skill.equipment-lending', publisher: { name: '見本商事株式会社' }, origin: 'private', originText: '自社', editable: true, iconName: icons['equipment-lending'], built: true });
const CLERK = view(template('inquiry-clerk'), { id: 'skill.inquiry-clerk', publisher: { name: '見本商事株式会社' }, origin: 'private', originText: '自社' });
const TEMPLATE_CARDS = TEMPLATES.map((p) => ({ id: p.manifest.id, name: p.manifest.name, description: p.manifest.description, version: p.manifest.version, tables: (p.tables ?? []).map((t) => t.name), iconName: null }));

/** クルーのフォルダのファイル（「編集」の画面に並ぶもの）。 */
function crewFiles(dir) {
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  return walk(dir).filter((f) => !f.includes('/evals/')).map((f) => { const text = readFileSync(f, 'utf8'); return { path: relative(dir, f), text, size: text.length }; });
}
const LENDING_DIR = join(ROOT, 'templates/equipment-lending');
if (!existsSync(LENDING_DIR)) throw new Error('ひな形「機材・備品の貸し出し」がありません');

// ---- 拡張機能の設定 ----
const D = DEFAULT_TENANT_SETTINGS;
const SITE = { siteUrl: 'https://www.mihon-shoji.example', username: 'm2office' };
const SETTINGS = {
  'business-cards': { cards: { defaultScope: 'company', mailSignature: true, bulkMailAdminApproval: false, optOuts: 2 } },
  inventory: { inventory: { ...D.inventory, features: { ...D.inventory.features, reserve: true }, yahooClientId: '…3f9k' } },
  hr: { hr: { ...D.hr, office: { name: '見本商事株式会社', address: '東京都見本区見本町 1-2-3', form: 'corporation' }, health: { kind: 'kyokai', prefecture: '東京都' } } },
  signage: { signage: { ...D.signage, stockNotices: true } },
  'web-columns': { webColumns: { ...D.webColumns, industry: '9050', audience: '市内の子育て世帯', topics: ['家具の手入れ', '部屋の広さに合う家具の選び方'], supervisor: { name: '鈴木 美咲', title: 'インテリアコーディネーター' }, aiIllustration: true, plan: { perMonth: 2, weekday: 3 }, wordpress: SITE }, columnAiUsage: { used: 4, limit: 100 } },
  inquiries: { inquiries: { ...D.inquiries, mailbox: { email: 'info@mihon-shoji.example' }, line: { botName: '見本商事', basicId: '@mihon' } } },
  competitors: { competitors: { ...D.competitors, mapKey: true, notifyUsers: ['u-tanaka'] } },
  announcements: { announcements: { ...D.announcements, webCategory: 'お知らせ' } },
  'web-review': { webReview: { ...D.webReview, connection: { email: 'suzuki@mihon-shoji.example' }, property: { id: 'p1', name: '見本商事のサイト' }, siteUrl: 'https://www.mihon-shoji.example/', agency: { email: 'web@mihon-design.example' } } },
  crm: { crm: { managers: ['u-tanaka'] } },
  members: { members: { ...D.members, rankSilver: 6, rankGold: 14 } },
  'site-updates': { siteUpdates: { enabled: true, adminApproval: false } }, contracts: { contracts: D.contracts }, 'sales-docs': { salesDocs: D.salesDocs }, subsidies: { subsidies: { interest: '', industry: '', profile: null } },
};
const OFF = ['reservations', 'subsidies', 'decisions', 'accounting', 'sole-accounting', 'print-designs'];
const BUILTIN = BUILTIN_EXTENSIONS.map(({ pkg }) => view(pkg, { ...installed, origin: 'builtin', originText: '', renamable: false, enabled: !OFF.includes(pkg.manifest.id), ...SETTINGS[pkg.manifest.id] }));
const ACCESS = { scopes: {}, targets: [], groups: [{ id: 'g1', name: '営業', memberCount: 2 }, { id: 'g2', name: '総務', memberCount: 2 }], users: USERS.map(({ id, displayName, email }) => ({ id, displayName, email })) };
const DRAFT = {
  id: 's1', extensionId: LENDING.id, name: LENDING.name, title: LENDING.name, summary: LENDING.description, removed: ['担当の人の名前（1 か所）', '倉庫の住所'], changed: ['「見本商事の備品」を「会社の備品」に直しました'], review: [], ownWork: false,
  defaultAuthor: 'M2Office の利用者', files: crewFiles(LENDING_DIR).map((f) => f.path), skill: '', help: '', tables: [],
};

/** ほかの CRM からの取り込みの結果（見本）。`lines` は core の `importLines` で作る。 */
const n = (added, filled = 0) => ({ added, filled, same: 0 });
const IMPORTED = {
  id: 'i1', userId: 'u-tanaka', state: 'done', error: '', undoReport: null, undoneAt: null, canUndo: true, createdAt: ago(60), finishedAt: ago(55),
  files: ['会社.csv', '担当者.csv', '商談.csv', '活動.csv'].map((name) => ({ name, size: 40_000 })),
  report: {
    counts: { company: n(182, 24), person: n(341), deal: n(96), activity: n(1204) }, optOuts: 7, tables: [], unreadable: [], unusedColumns: [{ table: '会社.csv', columns: ['評価'] }], unknownOwners: ['退職した 人'], notes: [],
    problemCount: 3, problems: [{ table: '活動.csv', row: 18, reason: '日付が無いか読めない' }, { table: '活動.csv', row: 240, reason: '日付が無いか読めない' }, { table: '担当者.csv', row: 77, reason: '会社が見つからない' }],
  },
};
const CRM_IMPORT = { ...IMPORTED, lines: importLines(IMPORTED) };

/** 開いたカードだけを残す。 */
const card = (name) => [`click(${JSON.stringify(name)}, '.ext-head');`, wait(700), "document.querySelectorAll('.ext-accordion:not(.open)').forEach((x) => { x.style.display = 'none'; });"];
/** カードの中の「業務エージェント」と「説明」を外す（設定だけの図にする）。 */
const settingsOnly = "document.querySelectorAll('.ext-details').forEach((x) => { x.style.display = 'none'; });";
/** 設定の欄を、行の番号で指す。 */
const line = (n) => `.ext-inventory > :nth-child(${n})`;
/** 選んだ所だけを、画面のいちばん上に出す（同意・編集・公開の画面は、押したカードの下に開くため）。 */
const alone = (sel) => `{ const el = document.querySelector(${JSON.stringify(sel)}); [...document.querySelector('main.canvas').children].forEach((x) => { x.style.display = 'none'; }); document.querySelector('main.canvas').append(el); window.scrollTo(0, 0); }`;
const EXT = '/admin/extensions';
const CREW = '/admin/crews/installed';

await takeAdminShots({
  '/admin/extensions': { items: [...BUILTIN, LENDING, { ...REVIEW, ...installed }, CLERK], canShareTemplates: true }, '/admin/access': ACCESS,
  '/admin/extensions/templates': { templates: TEMPLATE_CARDS }, '/admin/extensions/community': { enabled: true, items: [{ id: 'c1', name: '忘れ物の台帳', description: '忘れ物を記録し、保管の期限が近いものを知らせます', author: '見本の利用者', license: 'Apache-2.0', version: '1.0.0', iconName: 'package', installed: false, pending: false, extensionId: null, newer: false }] },
  [`/extension-apps/${LENDING.id}/files`]: { extensionId: LENDING.id, name: LENDING.name, version: LENDING.version, files: crewFiles(LENDING_DIR) }, '/admin/extensions/share-drafts/s1': DRAFT,
  '/admin/extensions/inventory/booking-sources': { items: [{ id: 'b1', name: '見本の予約システム', mapping: { at: 'x' }, status: 'active', createdAt: ago(9000), lastReceivedAt: ago(90) }], sources: [{ id: 'b1', name: '見本の予約システム', mapping: { at: 'x' }, status: 'active', createdAt: ago(9000), lastReceivedAt: ago(90) }] },
  '/admin/extensions/hr/allowances': { items: [{ name: '役職手当', premiumBase: true, taxable: true, set: false }, { name: '住宅手当', premiumBase: false, taxable: true, set: true }] },
  '/admin/extensions/hr/labor-industries': { industries: [{ code: '98', category: 'その他', name: '卸売業・小売業、飲食店又は宿泊業', rate: 3 }, { code: '94', category: 'その他', name: 'その他の各種事業', rate: 3 }] },
  '/admin/extensions/hr/rule-checks': { checks: [] }, '/admin/knowledge': { items: [{ id: 'k1', title: '賃金規程', category: 'rule', status: 'active' }] },
  '/signage/sounds': { sounds: [{ id: 's1', name: '店の音', mime: 'audio/mpeg', bytes: 40000, durationMs: 2400, createdAt: ago(9000) }] }, '/company-design': { current: null },
  '/admin/extensions/web-columns/web-types': { types: [{ restBase: 'posts', name: '投稿', column: false }, { restBase: 'blog', name: 'コラム', column: true }], current: 'blog', auto: true }, '/admin/extensions/web-columns/bgm': { tracks: [] },
  '/crm/imports': { items: [CRM_IMPORT] },
  '/admin/extensions/announcements/screens': { screens: [{ id: 'd1', name: '入口' }, { id: 'd2', name: 'レジの横' }] }, '/admin/extensions/announcements/web-types': { types: [{ restBase: 'news', name: 'お知らせ', news: true }, { restBase: 'posts', name: '投稿', news: false }], current: 'news', auto: true },
  '/admin/extensions/web-review/candidates': { candidates: { properties: [{ id: 'p1', name: '見本商事のサイト', account: '見本商事', uris: ['https://www.mihon-shoji.example'] }], sites: [{ siteUrl: 'https://www.mihon-shoji.example/', permission: 'siteOwner' }] }, status: { state: 'ready', connection: null, property: null, siteUrl: null, advice: '', requestDraft: null }, error: null,
    apis: { disabled: [{ service: 'analyticsdata.googleapis.com', label: 'Google Analytics Data API' }], enableUrl: 'https://console.cloud.google.com/' } },
}, [
  ['ax-add', '/admin/crews/add', [type('.ext-build textarea', '来客の受付簿を作って。来客を記録したら予定に入れてほしい'), "[...document.querySelectorAll('.ext-grid')].forEach((g) => [...g.children].slice(2).forEach((x) => { x.style.display = 'none'; }));", marks([
    [1, '.ext-build textarea'], [2, '.ext-build .btn'], [3, '.ext-add h2', '公式'], [4, '.ext-add h2', 'ひな形'], [5, '.ext-add h2', 'コミュニティ'], [6, '.ext-add input[type=url]'], [7, '.ext-head .btn', 'ファイルから']])], { paths: { '/admin/extensions': { items: [REVIEW, WIKI], canShareTemplates: true } } }],
  ['ax-consent', '/admin/crews/add', ["[...document.querySelectorAll('.ext-card')].find((x) => x.textContent.includes('リポジトリ調査')).querySelector('.btn').click();", wait(900), alone('.consent'), marks([
    [1, '.consent h4'], [2, '.consent p', '業務エージェント'], [3, '.consent p', '外部のサービス'], [4, '.consent p', '使う操作'], [5, '.consent p', '扱う最大'], [6, '.consent h4', '利用できる人'], [7, '.consent .btn', '同意して']])], { paths: { '/admin/extensions': { items: [REVIEW, WIKI], canShareTemplates: true } } }],
  ['ax-crews', CREW, [`click(${JSON.stringify(LENDING.name)}, '.ext-head');`, wait(700), marks([
    [1, '.ext-add .btn', '内容を確認'], [2, '.ext-accordion.open .ext-head'], [3, '.ext-accordion.open .ext-switch', '', 'bottom'], [4, '.ext-body .link', '名前を変える', 'after'], [5, '.ext-body > .small', '利用できる人'], [6, '.ext-foot .link', '編集'], [7, '.ext-foot .link', 'ファイルに', 'bottom'], [8, '.ext-foot .link', 'コミュニティに', 'bottom'], [9, '.ext-foot .link', '削除', 'after']])]],
  ['ax-edit', CREW, [`click(${JSON.stringify(LENDING.name)}, '.ext-head');`, wait(500), "click('編集', '.ext-foot .link');", wait(1200), "click('ROLE.md', '.crew-editor-files .link');", wait(200), alone('.crew-editor'), marks([
    [1, '.crew-editor-files'], [2, '.crew-editor-side .link', 'ファイルを足す'], [3, '.crew-editor-text', '', 'after'], [4, '.crew-editor .btn', '確かめる'], [5, '.crew-editor .btn', '保存して', 'bottom']])]],
  ['ax-share', `${CREW}?share=s1`, [alone('.consent'), marks([[1, '.consent h3', '除いた'], [2, '.consent h3', '直した'], [3, '.consent summary'], [4, '.consent input', '', 'after'], [5, '.consent .btn', '公開を'], [6, '.consent .btn', 'キャンセル', 'after']])]],
  ['ax-list', EXT, ["[...document.querySelectorAll('.ext-accordion')].slice(6).forEach((x) => { x.style.display = 'none'; });", `click('名刺管理', '.ext-head');`, wait(500), marks([[1, '.ext-head[aria-expanded="true"]'], [2, '.ext-switch', '', 'bottom'], [3, '.ext-body > .small', '利用できる人'], [4, '.segmented', '', 'after'], [5, '.ext-body .check', 'メールの署名'], [6, '.ext-body .check', 'まとめて', 'after'], [7, '.ext-body .link', '配信の停止', 'after']])]],
  ['ax-inventory', EXT, [...card('在庫管理'), settingsOnly, marks([[1, line(1)], [2, line(2)], [3, line(3)], [4, '.booking-sources .row'], [5, '.booking-sources .btn', '受け口を作る', 'after']])]],
  ['ax-hr', EXT, [...card('人事・給与'), settingsOnly, marks([[1, '.hr-proposal'], [2, line(2)], [3, line(3)], [4, line(4)], [5, line(5)], [6, line(6)], [7, line(7)], [8, line(8)], [9, '.hr-allowances'], [10, line(10)], [11, line(11)], [12, line(12)], [13, line(13)]])]],
  ['ax-signage', EXT, [...card('サイネージ'), settingsOnly, marks([[1, '.ext-signage-group h4', 'スケジュール'], [2, '.ext-signage-group h4', '割り込み'], [3, '.ext-signage-group .btn', '▶', 'after'], [4, '.ext-signage-group .btn', '追加', 'after'], [5, '.ext-signage-group h4', '呼び出し']])]],
  ['ax-columns', EXT, [...card('コラムの作成'), settingsOnly, marks([[1, '.ext-columns label', '業種'], [2, '.ext-columns .muted', '表現の決まり', 'top'], [3, '.ext-columns .check', 'AI が', 'top'], [4, '.ext-columns label', '入れる種類', 'top'], [5, '.ext-columns label', 'カテゴリー'], [6, '.ext-columns .check', 'AI で', 'top'], [7, '.ext-columns-wide', '読み手'], [8, '.ext-columns-wide', '分野'], [9, '.ext-columns label', '監修者'], [10, '.ext-columns label', '予定表'], [11, '.ext-columns .row', '更新サイト'], [12, '.ext-columns .row', 'ナレーション']])]],
  ['ax-announce', EXT, [...card('お知らせの作成'), settingsOnly, marks([[1, line(1)], [2, '.ext-inventory label', '入れる種類', 'top'], [3, '.ext-inventory label', 'カテゴリー', 'after'], [4, line(2)]])]],
  ['ax-members', EXT, [...card('会員とポイント'), settingsOnly, "document.querySelectorAll('.ext-inventory code').forEach((x) => { x.textContent = 'https://mihon.m2office.example/v1/member-card/line'; });", marks([[1, line(1)], [2, line(2)], [3, '.ext-inventory p code', '', 'after'], [4, '.ext-inventory .check'], [5, '.ext-inventory .muted', 'ランク', 'after']])]],
  ['ax-crm', EXT, [...card('顧客管理'), settingsOnly, "document.querySelector('.ext-inventory .exp-pick').closest('.row').style.marginTop = '30px';", marks([[1, '.ext-inventory .exp-pick', '', 'top'], [2, '.ext-inventory .btn', 'Excel で', 'top'], [3, '.crm-import ul'], [4, '.crm-import .link', '取り消す', 'after']])]],
  ['ax-web-review', EXT, [...card('Webの分析'), settingsOnly, marks([[1, line(1)], [2, line(2)], [3, line(3)], [4, line(4)]])]],
  ['ax-competitors', EXT, [...card('競合の分析'), settingsOnly, marks([[1, line(1)], [2, line(2)], [3, line(3)], [4, line(4)], [5, line(5)]])]],
]);
