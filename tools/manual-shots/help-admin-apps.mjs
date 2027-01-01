/**
 * @file ヘルプの管理者向けの記事のうち「サイトのチャット」と「外部のアプリ」（使い方の例 3 本を含む）の図を撮る。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `node --import tsx tools/manual-shots/help-admin-apps.mjs`（図の名前を並べれば、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { DEFAULT_DESIGN } from '../../packages/core/src/design/tokens.ts';
import { siteChatPalette } from '../../packages/core/src/site-chat/look.ts';
import { renderSiteChatPreview } from '../../packages/core/src/site-chat/page.ts';
import { APP_FUNCTIONS, DEFAULT_SITE_CHAT_CONFIG } from '../../packages/shared/src/index.ts';
import { agentName, at, takeAdminShots, wait } from './admin-page.mjs';
import { ago, marks, type } from './help.mjs';

// ---- サイトのチャット ----
const LINKS = [
  { id: 'l1', label: 'お問い合わせ', url: 'https://www.mihon-shoji.example/contact', when: '見積もりや、担当者と話したいとき', fallback: true },
  { id: 'l2', label: '電話で聞く', url: 'tel:03-0000-0000', when: '急ぎのとき', fallback: false },
];
const CHAT = {
  ...DEFAULT_SITE_CHAT_CONFIG, links: LINKS, title: '見本商事のチャット', greeting: 'こんにちは。商品やお店のことを、AI がお答えします。', domains: ['www.mihon-shoji.example'], unchecked: ['guide'],
  guide: '## 商品\n木のおもちゃと文具をそろえています。名入れは 1 つ 330 円（税込み）です。\n\n## お店\n見本駅の東口から歩いて 3 分です。駐車場はありません。\n\n## 送料\n5,000 円以上のお買い上げで無料です。',
};
const qa = (id, question, answer, o = {}) => ({ id, question, answer, origin: 'human', checked: true, asked: null, createdAt: ago(9000), updatedAt: ago(9000), ...o });
const QA = [
  qa('q1', '駐車場はありますか', '駐車場はありません。お近くの有料の駐車場をお使いください。'),
  qa('q2', '返品はできますか', '届いてから 7 日以内にご連絡ください。未使用のものに限ります。', { origin: 'ai', checked: false, asked: 3 }),
  qa('q3', '海外に送れますか', '（答えを書いてください）', { origin: 'ai', checked: false, asked: 2 }),
];
const TOKENS = { ...DEFAULT_DESIGN, colors: { ...DEFAULT_DESIGN.colors, primary: '#2f6f4f', onPrimary: '#ffffff', link: '#2f6f4f' } };
const LOGO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="#fff"/><path d="M12 36V14l12 12 12-12v22" fill="none" stroke="#2f6f4f" stroke-width="5"/></svg>')}`;
const chat = (status, config = CHAT) => ({
  state: { tenantId: 't', status, version: 6, config, publicKey: status === 'draft' ? null : 'mihon0000000000000000000000000000', startedBy: null, startedAt: null, updatedAt: ago(60) }, missing: [],
  week: { thisWeek: { conversations: 18, questions: 41, answered: 36, resolved: 14, unresolved: 3 }, lastWeek: { conversations: 15, questions: 33, answered: 27, resolved: 10, unresolved: 4 } },
  facts: { name: '見本商事', address: '東京都千代田区見本町 1-2-3', phone: '03-0000-0000', website: 'https://www.mihon-shoji.example', businessDays: [1, 2, 3, 4, 5], holidaysClosed: true },
  qa: QA, versions: [6, 5, 4].map((version) => ({ version, savedAt: at(`12-${10 + version} 10:00`), savedBy: 'u-suzuki' })), companyPrimary: '#2f6f4f', companyLogo: LOGO,
});
const LIVE = chat('live');
const DRAFT = chat('draft', { ...CHAT, unchecked: [] });
const link = ({ label, url }) => ({ label, url });
const SAMPLES = [
  { question: 'お店はどこにありますか', text: '見本駅の東口から歩いて 3 分です。駐車場はありません。', links: [], answered: true }, { question: '名入れはいくらですか', text: '名入れは 1 つ 330 円（税込み）です。', links: [], answered: true },
  { question: '修理はしてもらえますか', text: 'こちらではお答えできません。お問い合わせのページからご連絡ください。', links: [link(LINKS[0])], answered: false },
];
const preview = () => ({ type: 'text/html', body: renderSiteChatPreview({
  company: '見本商事', title: CHAT.title, greeting: CHAT.greeting, terms: CHAT.terms, termsVersion: 1, position: 'right', look: CHAT.look, icon: null, palette: siteChatPalette(TOKENS, CHAT.look), closed: false, links: LINKS.map(link), domains: CHAT.domains,
}) });
const part = (name) => [`click('${name}', '.site-chat-parts button');`, wait()];

// ---- 外部のアプリ ----
const app = (id, name, functions, settings, o = {}) => ({
  id, name, status: 'active', functions, settings, approvedBy: 'u-suzuki', approvedByName: '鈴木 美咲', approvedAt: at('12-01 10:00'), createdAt: at('12-01 09:50'), lastUsedAt: ago(12), callsLast7Days: 214, ...o,
});
const stock = (id, name, category, unit, price, available, sku) => ({
  id, name, publicName: '', sku, maker: '', category, kind: 'sale', taxCategory: 'standard', taxRate: 10, unit, packUnit: '', packSize: null, price, priceTaxIncluded: true, employeePrice: null, purchasePrice: null, purchaseTaxIncluded: false, photoFileId: null, lowThreshold: null,
  forecast: null, discontinued: null, supplierId: null, leadDays: null, openLifeHours: null, note: '', status: 'active', codes: [], updatedAt: ago(60), onHand: available, reserved: 0, expired: 0, available, opened: 0, low: false, nearestExpiry: null, onOrder: 0, onOrderDue: null,
});
const ITEMS = [stock('i1', 'ハンドクリーム（ゆず）', '化粧品', '個', 1320, 42, 'HC-01'), stock('i2', '石けん（ラベンダー）', '化粧品', '個', 660, 0, 'SP-02'), stock('i3', '緑茶 100g', '食品', '袋', 864, 18, 'TE-01')];
const CATALOG = { itemIds: ['i1', 'i2', 'i3'], showCount: true, price: true, employeePrice: false, rule: { kinds: ['sale'], categories: [], excluded: [] } };
const POS = app('a1', 'レジ', ['inventory.catalog', 'inventory.sales'], { catalog: CATALOG, inventoryPlace: { warehouse: '店頭' } });
const MED = app('a2', 'M2Medical', ['accounts.link', 'knowledge.search'], {});
const CALL = app('a3', 'M2Medical', ['deliveries.send'], { deliveries: { maxRecipients: 300, from: 'info@mihon-shoji.example' } });
const NEW = app('a4', '受付のシステム', [], {}, { approvedBy: null, approvedByName: undefined, approvedAt: null, lastUsedAt: null, callsLast7Days: 0 });
const OPTIONS = {
  groups: [{ id: 'g1', name: '管理職' }, { id: 'g2', name: '技術部' }], reservableItems: [], compartments: ['hr'], agents: [{ id: 'minutes', name: agentName('minutes'), risk: 'write-internal' }], signageScreens: [], warehouses: ['倉庫', '店頭'], mailboxSendAs: ['info@mihon-shoji.example', 'news@mihon-shoji.example'],
};
const apps = (...items) => ({ '/admin/apps': ({ method }) => (method === 'POST' ? { app: NEW, key: 'm2oa_mihon_0000000000000000000000' } : { items, max: 20, functions: APP_FUNCTIONS, options: OPTIONS }) });
const DELIVERIES = { total: 2, items: [
  { id: 'd1', title: 'インフルエンザの予防接種のご案内', status: 'done', test: false, total: 86, sent: 84, failed: 2, stopped: 1, createdAt: at('12-15 10:00') },
  { id: 'd2', title: '年末年始の休みのご案内', status: 'awaiting_approval', test: false, total: 120, sent: 0, failed: 0, stopped: 0, createdAt: at('12-21 09:40') },
] };
/** 選んでいない機能を消し、選んだ機能と設定だけを残す。 */
const CHOSEN = "document.querySelectorAll('.app-functions li').forEach((x) => { if (!x.querySelector('input').checked) x.style.display = 'none'; });";
/** 「呼ぶ先」に、撮る機械の名前でなく見本の名前を出す。 */
const URL_SAMPLE = "document.querySelectorAll('.publish-urls input').forEach((x) => { x.value = 'https://mihon.m2office.example/v1'; });";

await takeAdminShots({
  '/admin/site-chat': LIVE, '/admin/site-chat/samples': { samples: SAMPLES }, '/admin/site-chat/preview': preview, '/inventory': { items: ITEMS }, '/inventory/items': { items: ITEMS },
  '/admin/apps/preview/inventory-catalog': { items: ITEMS.map((i) => ({ id: i.id, name: i.name, code: i.sku, price: { amount: i.price, taxIncluded: true }, available: i.available, unit: i.unit, status: i.available ? 'in_stock' : 'out' })) },
  '/admin/apps/a3/deliveries': DELIVERIES, ...apps(POS, MED, NEW),
}, [
  ['ac-status', '/admin/extensions/site-chat', [marks([[1, '.site-chat-part table'], [2, '.site-chat-ai strong'], [3, '.site-chat-part .btn', '止める', 'after'], [4, 'label', '試す'], [5, 'select', '', 'after']])]],
  ['ac-start', '/admin/extensions/site-chat', ["click('見本の答えを作る');", wait(900), marks([[1, '.site-chat-part .btn', '見本の答えを作る'], [2, '.site-chat-samples'], [3, 'label', '試す'], [4, '.site-chat-part .btn', '始める', 'after']])], { paths: { '/admin/site-chat': DRAFT } }],
  ['ac-material', '/admin/extensions/site-chat', [...part('答えに使う情報'), marks([[1, 'label', '会社の基本の情報'], [2, 'label', '案内の文'], [3, '.btn', '確かめた', 'after'], [4, '.btn', 'サイトから下書きする', 'after'], [5, 'label', '答えない話題']])]],
  ['ac-links', '/admin/extensions/site-chat', [...part('案内する URL'), marks([[1, '.site-chat-part .card input'], [2, '.site-chat-part input[aria-label="URL か電話番号"]', '', 'corner'], [3, '.site-chat-part input[aria-label="いつ出すか"]'], [4, 'label', '答えられないとき'], [5, '.btn', '追加', 'after']])]],
  ['ac-qa', '/admin/extensions/site-chat', [...part('よくある QA'), marks([[1, '.site-chat-part label', 'Excel', 'after'], [2, '.site-chat-qa-new'], [3, '.badge', '聞かれた', 'top'], [4, '.btn', '答えを書く', 'top'], [5, '.btn', '確かめた', 'bottom']])]],
  ['ac-look', '/admin/extensions/site-chat', [...part('見た目'), wait(900), marks([[1, 'label', '名前'], [2, 'label', '最初のあいさつ'], [3, '.btn', 'AI が名前', 'after'], [4, 'label', 'ボタンの位置'], [5, 'label', 'ボタンのアイコン'], [6, 'label', '色'], [7, 'label', '角の丸み'], [8, '.site-chat-preview.pc', '', 'corner'], [9, '.site-chat-preview.phone', '', 'corner']])], { width: 1100 }],
  ['ac-place', '/admin/extensions/site-chat', [...part('置き方'), "{ const x = document.querySelector('.site-chat-line'); x.textContent = x.textContent.replace(location.origin, 'https://mihon.m2office.example'); }", marks([[1, 'label', '置いてよいサイト'], [2, 'label', '1 日の質問の上限'], [3, '.site-chat-line'], [4, '.btn', 'コピー'], [5, '.btn', '鍵を作り直す', 'after']])]],
  ['ap-new', '/admin/connectors/apps', ["document.querySelector('.publish-tab.add').click();", wait(300), type('.inventory-publish .row input', '受付のシステム'), wait(200), "click('登録', 'button');", wait(900), URL_SAMPLE, marks([[1, '.publish-tab.add', '', 'after'], [2, '.key-banner'], [3, '.app-functions'], [4, '.publish-actions .btn', 'この内容で許す'], [5, '.publish-actions .btn', '鍵を出し直す', 'bottom'], [6, '.publish-actions .btn', '止める', 'after'], [7, '.publish-urls label']])]],
  ['ap-pos', '/admin/connectors/apps', [wait(900), CHOSEN, URL_SAMPLE, marks([[1, '.app-functions'], [2, '.app-setting .segmented'], [3, '.publish-options .check', '社員価格', 'after'], [4, '.publish-body'], [5, '.publish-preview table', '', 'bottom'], [6, '.publish-actions .btn']])], { width: 1000, paths: apps(POS) }],
  ['ap-medical', '/admin/connectors/apps', [CHOSEN, URL_SAMPLE, marks([[1, '.app-functions'], [2, '.publish-actions .btn'], [3, '.publish-actions .btn', '止める', 'after']])], { paths: apps(MED) }],
  ['ap-delivery', '/admin/connectors/apps', [CHOSEN, URL_SAMPLE, marks([[1, '.app-functions'], [2, 'label', '1 回の宛先の上限'], [3, 'label', '差出人'], [4, '.table-scroll'], [5, '.publish-actions .btn']])], { width: 1000, paths: apps(CALL) }],
]);
