/**
 * @file ヘルプの記事「在庫管理」（docs/help/start-inventory.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社のデータだけを渡して撮る。API・データベース・AI には届かない（`/v1/` への要求は、すべてこの道具が答える）。
 * 品目の画像とカメラの映像も、この道具が描いた架空のもの。画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この記事だけなら `node --import tsx tools/manual-shots/help-inventory.mjs`。図の名前を並べれば、その図だけ撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { DEFAULT_INVENTORY_SETTINGS } from '../../packages/shared/src/index.ts';
import { GUTTER, hide, json, marks, phones, takeHelpShots, type } from './help.mjs';
import { mount } from './shots.mjs';

const LOCATIONS = [
  { id: 'l1', warehouse: '倉庫', shelf: 'A 棚', labelKey: 'k1' }, { id: 'l2', warehouse: '倉庫', shelf: 'B 棚', labelKey: 'k2' }, { id: 'l3', warehouse: '店頭', shelf: '', labelKey: 'k3' },
];
/** 品目（`have` はいまの数、`free` は使える数）。 */
const item = (id, name, kind, category, unit, have, o = {}) => ({
  id, name, publicName: '', sku: '', maker: '', category, kind, taxCategory: 'standard', taxRate: 10, unit, packUnit: '', packSize: null, price: null, priceTaxIncluded: true, employeePrice: null, purchasePrice: null,
  purchaseTaxIncluded: false, photoFileId: null, lowThreshold: null, forecast: null, discontinued: null, supplierId: null, leadDays: null, openLifeHours: null, note: '', status: 'active', codes: [], updatedAt: '2026-12-01T00:00:00Z',
  onHand: have, reserved: 0, expired: 0, available: have, opened: 0, low: false, nearestExpiry: null, onOrder: 0, onOrderDue: null, ...o,
});
const forecast = (factor, note) => ({ low: 10, factor, note, at: '2026-12-21T00:00:00Z', weekdays: null });
const CREAM = item('i1', 'ハンドクリーム（ゆず）', 'sale', '化粧品', '個', 46, {
  price: 1320, purchasePrice: 620, maker: '見本化粧品', supplierId: 's1', photoFileId: 'p1', reserved: 4, available: 42, nearestExpiry: '2027-10-31', codes: ['4900000000001'], sku: 'HC-01', forecast: forecast(1.5, '冬に多く売れる'),
});
const TEA = item('i2', '緑茶 100g', 'sale', '食品', '袋', 18, { price: 864, taxCategory: 'food', taxRate: 8, purchasePrice: 480, supplierId: 's2', photoFileId: 'p2', nearestExpiry: '2027-01-12' });
const PAPER = item('i3', 'コピー用紙 A4', 'supply', '事務用品', '冊', 3, { packUnit: '箱', packSize: 5, supplierId: 's3', low: true });
const TONER = item('i4', 'トナー 黒', 'supply', '事務用品', '本', 1, { supplierId: 's3', low: true, onOrder: 2, onOrderDue: '2026-12-24' });
const SOAP = item('i5', '石けん（ラベンダー）', 'sale', '化粧品', '個', 0, { price: 660, purchasePrice: 280, maker: '見本化粧品', supplierId: 's1', low: true });
const TAPE = item('i6', '梱包テープ', 'supply', '梱包', '巻', 24, { supplierId: 's3', discontinued: { status: 'planned', date: '2027-03-31', successor: '梱包テープ（紙）', url: 'https://tape.example/news', source: '見本テープのお知らせ', checkedAt: '2026-12-07T00:00:00Z' } });
const DYE = item('i7', '染料（藍）', 'material', '材料', '本', 9, { expired: 1, available: 8, nearestExpiry: '2026-12-10', supplierId: 's2' });
const items = [CREAM, TEA, PAPER, TONER, SOAP, TAPE, DYE];
const settings = { ...DEFAULT_INVENTORY_SETTINGS, features: { ...DEFAULT_INVENTORY_SETTINGS.features, lots: true, units: true, order: true, forecast: true, market: true, reserve: true, publish: true } };
const list = { items, locations: LOCATIONS, settings, admin: true, runningOut: ['i5', 'i3'], taxRounding: 'floor', todayOut: 6, taxReview: null };

const usage = (i, daily, prevDaily, daysLeft, next4w, o = {}) => ({
  itemId: i.id, name: i.name, kind: i.kind, category: i.category, unit: i.unit, daily, prevDaily, changePct: Math.round((daily / prevDaily - 1) * 100), daysLeft, next4w, factor: 1, note: '', booked: 0, weekdays: null, ...o,
});
const usages = [
  usage(SOAP, 0.6, 0.5, 0, 17), usage(PAPER, 0.4, 0.4, 7, 11), usage(TONER, 0.1, 0.1, 10, 3),
  usage(CREAM, 1.6, 1.1, 18, 77, { nextWeek: 17, events: ['初売り 1/2〜4 は 2.2 倍（去年の実績）'], factor: 1.5, note: '冬に多く売れる', booked: 4, weekdays: [1.9, 0.6, 0.6, 0.7, 0.8, 1.1, 1.8], weekdayNote: '土日に多い' }), usage(TEA, 0.6, 0.7, 30, 17), usage(TAPE, 0.5, 0.5, 48, 14),
];
const WEEKLY = [5, 6, 6, 5, 7, 7, 8, 8, 9, 11, 12, 13].map((qty, i) => ({ week: new Date(Date.UTC(2026, 8, 28) + i * 7 * 86_400_000).toISOString().slice(0, 10), qty, ...(i === 7 ? { events: ['創業祭'] } : {}) }));
const move = (id, kind, delta, at, o = {}) => ({ id, kind, itemId: 'i1', lotId: null, lot: null, fromLocationId: kind === 'out' ? 'l3' : null, toLocationId: kind === 'out' ? null : 'l3', delta, reason: '', purpose: null, source: 'manual', reversalOf: null, createdBy: 'u1', createdByName: '田中 一郎', createdAt: at, ...o });
const detail = {
  item: CREAM, weekly: WEEKLY, usage: usages[3],
  events: [
    { id: 'e2', name: '初売り', startDate: '2027-01-02', endDate: '2027-01-04', factor: 2.2, basis: 'past', actual: null },
    { id: 'e1', name: '創業祭', startDate: '2026-11-20', endDate: '2026-11-22', factor: 2, basis: 'guess', actual: 1.8 },
  ],
  stock: [{ locationId: 'l3', lotId: 'x1', lot: 'Y2610', expiresOn: '2027-10-31', qty: 16 }, { locationId: 'l1', lotId: 'x2', lot: 'Y2611', expiresOn: '2027-11-30', qty: 30 }],
  moves: [
    move('m3', 'out', -2, '2026-12-21T01:10:00Z', { purpose: 'sale' }), move('m2', 'transfer', 10, '2026-12-20T02:00:00Z', { fromLocationId: 'l1', toLocationId: 'l3', createdBy: 'u2', createdByName: '鈴木 美咲' }),
    move('m1', 'in', 30, '2026-12-17T03:00:00Z', { toLocationId: 'l1', reason: '納品書', createdBy: 'u2', createdByName: '鈴木 美咲' }),
  ],
};
const market = (i, median, min, max, offers, o = {}) => {
  const diffPct = Math.round((i.price / median - 1) * 100); const position = diffPct > 10 ? 'high' : diffPct < -10 ? 'low' : 'fair';
  return { id: `c-${i.id}`, itemId: i.id, kind: 'sale', checkedAt: '2026-12-14T00:00:00Z', status: 'found', ourPrice: i.price, median, min, max, offers, diffPct, position, comment: '', sources: [], checkedBy: 'u1', ...o };
};
const source = (shop, price, o = {}) => ({ shop, url: 'https://shop.example/', price, listed: price, taxIncluded: true, from: 'web', ...o });
const CREAM_MARKET = market(CREAM, 1430, 1280, 1650, 6, { comment: '相場（1,430 円）並み。最安は 1,280 円（見本ドラッグ）', sources: [source('見本ドラッグ', 1280), source('見本ストア', 1430), source('見本雑貨店', 1540, { from: 'competitor' })] });

const suppliers = [['s1', '見本化粧品', 'mail', 'order@cosme.example', 5], ['s2', '見本商店', 'phone', '03-0000-0000', 3], ['s3', '見本事務用品', 'web', 'https://office.example/order', 2]]
  .map(([id, name, method, contact, leadDays]) => ({ id, name, method, contact, leadDays, note: '', status: 'active' }));
const plan = (i, dailyUse, daysLeft, qty, reason, o = {}) => {
  const s = suppliers.find((x) => x.id === i.supplierId);
  return {
    itemId: i.id, name: i.name, unit: i.unit, packUnit: i.packUnit, packSize: i.packSize, available: i.available, dailyUse, daysLeft, leadDays: s.leadDays, low: i.low, runningOut: true, expiring: [],
    proposal: qty ? { qty, packs: i.packSize ? qty / i.packSize : null, supplierId: s.id, supplierName: s.name, method: s.method, contact: s.contact, reason } : null, onOrder: 0, onOrderDue: null, ...o,
  };
};
const plans = [
  plan(SOAP, 0.6, 0, 20, '過去 4 週で 1 日 0.6 個使用。あと 0 日で無くなる見込み（仕入れに 5 日）'),
  plan(PAPER, 0.4, 7, 10, '使える数が目安（5 冊）以下。過去 4 週で 1 日 0.4 冊使用'),
  plan(CREAM, 1.6, 18, 30, '過去 4 週で 1 日 1.6 個使用。初売りの終わりまでに足りなくなる見込み。初売り 1/2〜4 は 2.2 倍（去年の実績）', { runningOut: false, eventShort: '初売り（1/2〜4）' }),
  plan(TEA, 0.6, 30, 0, '', { low: false, runningOut: false, expiring: [{ lot: 'G1', expiresOn: '2027-01-12', qty: 6, days: 22 }] }),
];
const purchase = (id, number, s, status, i, qty, o = {}) => ({
  id, number, supplierId: s.id, supplierName: s.name, method: s.method, status, orderedAt: status === 'pending' ? null : '2026-12-18T02:00:00Z', dueOn: null, runId: null, fileId: 'f', createdBy: 'u1', createdByName: '田中 一郎',
  createdAt: '2026-12-18T02:00:00Z', closedAt: null, lines: [{ id: `${id}-1`, itemId: i.id, itemName: i.name, unit: i.unit, packUnit: '', packSize: null, qty, received: 0 }], ...o,
});
const orders = [
  purchase('po2', 'PO-202612-004', suppliers[1], 'pending', TEA, 20),
  purchase('po1', 'PO-202612-003', suppliers[2], 'ordered', TONER, 2, { dueOn: '2026-12-24' }),
];
const count = {
  count: { id: 'n1', scope: 'all', scopeValue: '', status: 'open', startedBy: 'u1', startedByName: '田中 一郎', startedAt: '2026-12-21T00:30:00Z', closedBy: null, closedAt: null }, counted: 3, uncounted: 4, differing: 2,
  rows: [[CREAM, 'l3', 16, 14], [PAPER, 'l1', 3, 4], [TAPE, 'l2', 24, 24]].map(([i, locationId, book, counted]) => ({
    itemId: i.id, itemName: i.name, unit: i.unit, packUnit: i.packUnit, packSize: i.packSize, locationId, lotId: null, lot: null, expiresOn: null, counted, book, diff: counted - book,
  })),
};
/** 品目の画像（瓶と袋の絵）。 */
const photo = (id) => `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 48 48"><rect width="48" height="48" fill="${id === 'i1' ? '#fdf3d7' : '#e6f0e2'}"/>${id === 'i1'
  ? '<rect x="16" y="9" width="16" height="6" rx="1.5" fill="#fff"/><path d="M14 15h20l-2 25H16z" fill="#f0b429"/><rect x="17" y="22" width="14" height="9" rx="1" fill="#fff"/><circle cx="24" cy="26.500" r="2.500" fill="#f0b429"/>'
  : '<path d="M13 10h22v30H13z" fill="#4f7f52"/><path d="M13 10h22v4H13z" fill="#3b613e"/><rect x="18" y="20" width="12" height="12" rx="1" fill="#fff"/><path d="M24 22c4 2 4 6 0 8c-4-2-4-6 0-8z" fill="#4f7f52"/>'}</svg>`;
/** カメラに写した箱とバーコードの絵（読めない見本）。 */
const CAMERA = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480"><rect width="640" height="480" fill="#6e6a62"/><rect x="110" y="90" width="420" height="300" rx="8" fill="#f4efe4"/>
  <rect x="190" y="170" width="260" height="140" fill="#fff"/>${[...Array(34)].map((_, i) => `<rect x="${206 + i * 6.7}" y="184" width="${1.5 + ((i * 7) % 4)}" height="96" fill="#222"/>`).join('')}</svg>`;

/** 画面からの要求への答え。 */
function answer({ path, method }) {
  const url = new URL(path, 'http://a.localhost');
  const p = url.pathname.replace(/^\/v1/, '');
  const image = /^\/inventory\/items\/(i\d)\/photo$/.exec(p);
  if (image) return { type: 'image/svg+xml', body: photo(image[1]) };
  if (p === '/inventory') return json(list);
  if (p === '/inventory/items/i1') return json(detail);
  if (p === '/inventory/items/i1/market') return json({ checks: [CREAM_MARKET] });
  if (p === '/inventory/market') return json({ available: true, checks: [CREAM_MARKET, market(TEA, 740, 680, 860, 5), market(SOAP, 780, 700, 880, 4)], running: false });
  if (p === '/inventory/usage') return json({ rows: usages });
  if (p === '/inventory/suppliers') return json({ suppliers });
  if (p === '/inventory/forecast') return json({ rows: plans });
  if (p === '/inventory/transfers') return json({ at: '2026-12-21T00:00:00Z', skips: [], groups: [{ from: '倉庫', to: '店頭', lines: [
    { itemId: 'i1', name: CREAM.name, unit: '個', packUnit: '', packSize: null, qty: 18, reason: '店頭はあと 3 日分（1 日 1.6 個）' },
    { itemId: 'i2', name: TEA.name, unit: '袋', packUnit: '', packSize: null, qty: 6, reason: '倉庫では 1/12 の期限までに使い切れない' },
  ] }] });
  if (p === '/inventory/orders') return json({ orders, total: orders.length, pending: [{ id: 'po2', number: 'PO-202612-004', supplierId: 's2' }] });
  if (p === '/inventory/counts') return json({ open: count, recent: [] });
  if (p === '/inventory/counts/n1/explain') return json({ text: 'ハンドクリーム（ゆず）: 昨日、倉庫から店頭へ 10 個動かしています。店頭で売れた 2 個の出庫が、まだ記録されていないのかもしれません。' });
  if (p.startsWith('/inventory/sales')) return json({ total: 0, items: [] });
  if (p === '/me/settings') return json({ secretary: { name: 'みらい', avatar: 'miyu' } });
  return json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る -----------------------------------------------------------------------------------------------

const WAIT = 'await new Promise((r) => setTimeout(r, 1500));';
const WIDE = { width: 940 };
const screen = (itemId = null) => mount('在庫管理', '/src/Inventory.tsx', 'Inventory', '', { itemId, userId: 'u1' }, ['onOpen']);
const CLOSE = hide('.inventory-bar', '.inventory-tabs', '.back-btn', '.inventory-foot');
const STAFF = phones('/src/MobileInventory.tsx', 'MobileInventory', { me: { inventory: true, tenant: { name: '見本商事' }, user: { id: 'u1' } } }, CAMERA);
/** はじめは隠す列（製品では、画面の土台の `TableColumns` が隠す）を、同じように隠す。 */
const HIDDEN_COLUMNS = `for (const th of document.querySelectorAll('.inventory-table th[data-col-default="hidden"]')) for (const row of th.closest('table').rows) if (row.cells[th.cellIndex]) row.cells[th.cellIndex].style.display = 'none';`;
const RIGHT = (rest) => `.phone:nth-child(2) ${rest}`;

const SHOTS = [
  ['inventory-phone', STAFF, [`[...document.querySelectorAll('${RIGHT('.m-action')}')].find((b) => b.textContent.trim() === '出庫').click();`, WAIT,
    `[...document.querySelectorAll('${RIGHT('.m-quick-item')}')].find((b) => b.textContent.startsWith('コピー用紙')).click();`, WAIT,
    marks([['1', '.phone:nth-child(1) .m-action', '出庫'], ['2', '.phone:nth-child(1) .m-action', '入庫'], ['3', RIGHT('.scanner-video')], ['4', RIGHT('.m-quick')], ['5', RIGHT('.m-stepper')], ['6', RIGHT('.m-purposes')], ['7', RIGHT('.m-primary')]])], { width: 860 }],
  ['inventory-summary', screen(), [GUTTER, hide('.inventory-bar', '.inventory-tabs', '.inventory-filter', '.table-scroll', '.inventory-foot'), marks([['1', '.inv-say'], ['2', '.inv-cards .inv-card']])], WIDE],
  ['inventory-list', screen(), [HIDDEN_COLUMNS, GUTTER, hide('.inv-summary'), marks([['1', '.inventory-bar'], ['2', '.inventory-tabs'], ['3', '.inventory-filter'], ['4', '.inventory-table tbody td'], ['5', '.inventory-table tbody td', '24 巻'], ['6', '.inventory-table th.marks', '', 'middle']])], WIDE],
  ['inventory-out', screen(), ["document.querySelector('.inv-cart').click();", WAIT, hide('.inv-summary', '.inventory-tabs', '.inventory-filter', '.table-scroll', '.inventory-foot'), marks([['1', '.inv-quick-qty', '', 'top'], ['2', '.inv-quick .chips, .inv-quick [role="group"], .inv-quick [role="radiogroup"]'], ['3', '.inv-quick .btn', '決定', 'bottom']])]],
  ['inventory-item', screen('i1'), [hide('.back-btn', '.inv-photo', '.market-section ~ *', '.inventory .danger'), marks([['1', '.inventory-figures'], ['2', '.inventory-move'], ['3', '.inventory-stock'], ['4', '.usage-svg'], ['5', '.market-section']])]],
  ['inventory-usage', screen(), ["click('減り具合')", WAIT, GUTTER, CLOSE, marks([['1', '.inventory-filter'], ['2', '.inventory-usage th', 'あと', 'top'], ['3', '.inventory-usage th', '次の 4 週', 'top'], ['4', '.inventory-usage th', '予測', 'top']])], WIDE],
  ['inventory-market', screen(), ["click('価格の比較')", WAIT, GUTTER, CLOSE, hide('.inventory-filter'), marks([['1', '.inventory-market .seg'], ['2', '.inventory-market .btn', 'まとめて調べる', 'after'], ['3', '.inventory-market th', '相場', 'top'], ['4', '.inventory-market th', '位置', 'top']])], WIDE],
  ['inventory-transfer', screen(), ["click('発注の案')", WAIT, GUTTER, CLOSE, hide('.transfer-plan ~ *'), marks([['1', '.transfer-plan .order-head'], ['2', '.transfer-plan .order-qty input', '', 'top'], ['3', '.transfer-actions .btn', '移した'], ['4', '.transfer-actions .btn', 'この間では移さない', 'after']])], WIDE],
  ['inventory-orders', screen(), ["click('発注の案')", WAIT, "document.querySelector('.transfer-plan').remove();", CLOSE, hide('.pager'), marks([['1', '.order-head'], ['2', '.order-qty input', '', 'top'], ['3', '.order-group .btn', '発注のメールを作る', 'after'], ['4', '.order-head strong', '発注待ち'], ['5', '.order-actions .btn', '発注完了', 'top'], ['6', '.order-head strong', '入荷待ち'], ['7', '.order-actions .btn', '残りを入庫する', 'top']])]],
  ['inventory-count', screen(), ["click('棚卸し')", WAIT, "click('差の一覧')", WAIT, hide('.back-btn'), marks([['1', '.segmented'], ['2', '.stocktake-diff tbody td']])]],
];
const names = process.argv.slice(2);
await takeHelpShots(answer, names.length ? SHOTS.filter(([name]) => names.includes(name)) : SHOTS);
