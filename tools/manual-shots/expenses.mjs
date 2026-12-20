/**
 * @file 経費の精算のユーザーマニュアル（docs/manual/expenses/）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空のデータ（見本商事・佐藤 花子など）だけを渡して撮る。API・データベース・AI には届かない
 * （`/v1/` への要求は、すべてこの道具が答える）。画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:expenses-shots`
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { createRequire } from 'node:module';
import { DEFAULT_EXPENSE_CATEGORIES, DEFAULT_EXPENSES_SETTINGS } from '../../packages/shared/src/index.ts';
import { BASE, mount, openShots } from './shots.mjs';

const QRCode = createRequire(new URL('../../packages/api/package.json', import.meta.url))('qrcode');
const OUT = new URL('../../docs/manual/expenses/images/', import.meta.url);

// ---- 架空のデータ ----------------------------------------------------------------------------------

const ME = { kind: 'user', id: 'u1', name: '佐藤 花子' };
const PART = { kind: 'employee', id: 'e1', name: '鈴木 一郎' };
const route = (from, to, oneWay, extra = {}) => ({ from, to, via: '', roundTrip: true, mode: 'transit', oneWay, distanceKm: null, ...extra });
const receipt = (id) => ({ id, kind: 'jpeg', bytes: 1, sha256: '', readAmount: null, uploadedAt: '', width: 3000, height: 4000, color: true, matchedAt: null, paper: null, paperReason: '' });
const item = (n, o) => ({
  id: `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`, person: ME, enteredBy: { kind: 'user', id: ME.id, name: ME.name }, date: '2026-12-15', categoryId: 'supplies', amount: 0, payee: '', note: '',
  attendees: '', invoiceNumber: '', taxLines: [], route: null, amountSource: 'manual', sourceNote: '', status: 'draft', returnReason: '', flags: [], checks: [], receipt: null, submittedAt: null,
  confirmedAt: null, confirmedBy: null, paidAt: null, payMonth: null, exportedAt: null, createdAt: '', updatedAt: '', ...o,
});
const pens = item(1, { amount: 1980, payee: '見本文具 駅前店', invoiceNumber: 'T1234567890123', taxLines: [{ rate: 10, amount: 1980 }], amountSource: 'receipt', receipt: receipt('r1') });
const trip = item(2, { date: '2026-12-14', categoryId: 'transport', amount: 1160, route: route('新宿', '横浜', 580), amountSource: 'history', sourceNote: '2026-11-20 の経費と同じ', note: '見本工業さまを訪問' });
const mine = [
  pens, trip,
  item(3, { date: '2026-12-10', categoryId: 'meeting', amount: 2400, payee: '喫茶 みほん', attendees: '見本工業 2 名・当社 1 名', status: 'returned', returnReason: '相手のお名前を摘要に書いてください', receipt: receipt('r3') }),
  item(4, { date: '2026-12-08', categoryId: 'communication', amount: 880, payee: '見本運輸', status: 'submitted', receipt: receipt('r4') }),
  item(5, { date: '2026-11-20', categoryId: 'transport', amount: 1160, route: route('新宿', '横浜', 580), status: 'confirmed' }),
];
const self = (x) => ({ ...x, person: PART, enteredBy: { kind: 'self', id: 'p1', name: PART.name } });
const forReview = [
  { ...pens, status: 'submitted' }, { ...trip, status: 'submitted' },
  self(item(6, { date: '2026-12-12', amount: 12800, payee: '見本家電', status: 'submitted', receipt: receipt('r6'), note: '延長コードなど', amountSource: 'receipt', flags: ['rule'], checks: [{ kind: 'rule', text: '1 万円を超える買い物は、事前の承認が要ります', quote: '1 件 1 万円を超える物品の購入は、事前に所属長の承認を受ける。', source: '経費規程 第 5 条' }] })),
  self(item(7, { date: '2026-12-11', categoryId: 'transport', amount: 420, route: route('大宮', '浦和', 210), status: 'submitted' })),
];
const categories = DEFAULT_EXPENSE_CATEGORIES;
const common = { carRate: 20, scan: false, closing: '2026-12-31', passes: [] };
const overview = {
  ...common, officer: true, admin: true, me: ME.id, people: [PART], categories, settings: { ...DEFAULT_EXPENSES_SETTINGS, enabled: true, officerUserIds: ['u2'], carRate: 20 }, scanAvailable: false,
  rules: { rules: [], readAt: '2026-12-01T00:00:00Z', error: '' }, payroll: '2027 年 1 月の給与', officers: [{ id: 'u2', name: '高橋 明' }], users: [{ id: 'u1', name: ME.name }, { id: 'u2', name: '高橋 明' }],
};
const RECEIPT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" font-family="Hiragino Sans, sans-serif" font-size="14" fill="#222"><rect width="300" height="300" fill="#fffdf6"/>
<text x="150" y="42" text-anchor="middle" font-size="22" font-weight="700">領 収 書</text><text x="150" y="74" text-anchor="middle">見本文具 駅前店</text><text x="24" y="98">2026 年 12 月 15 日</text>
<path d="M24 108H276" stroke="#999" stroke-dasharray="4 3"/><text x="24" y="132">ボールペン　10 本</text><text x="276" y="132" text-anchor="end">¥1,100</text><text x="24" y="156">ノート　4 冊</text><text x="276" y="156" text-anchor="end">¥880</text>
<path d="M24 170H276" stroke="#999" stroke-dasharray="4 3"/><text x="24" y="200" font-size="18" font-weight="700">合計</text><text x="276" y="200" text-anchor="end" font-size="20" font-weight="700">¥1,980</text>
<text x="24" y="224" font-size="12">（10% 対象 ¥1,980）</text><text x="24" y="258" font-size="12">登録番号 T1234567890123</text><text x="24" y="280" font-size="12">これは見本です</text></svg>`;

/** 画面からの要求への答え。 */
function answer(path, method, scene) {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (/\/receipts\/r\d/.test(p)) return { type: 'image/svg+xml', body: RECEIPT_SVG };
  const json = (v) => ({ type: 'application/json', body: JSON.stringify(v) });
  if (p === '/expense-entry') return json({ ...common, name: PART.name, companyName: '見本商事株式会社', categories, items: scene.items ?? [], total: (scene.items ?? []).length });
  if (p.endsWith('/submit')) { scene.items = scene.after ?? scene.items; return json({ submitted: 2, left: [] }); }
  if (p.endsWith('/fare')) return json({ oneWay: 580, distanceKm: null, source: 'ai', note: '乗換の案内のページ https://example.jp/', mapUrl: '', message: '' });
  // 経費の担当でない社員には、担当のタブ（確かめる・会計に渡す・設定）が出ない
  if (p === '/expenses') return json(scene.staff ? { ...overview, officer: false, admin: false } : overview);
  if (p === '/expenses/items') return json({ items: mine, total: mine.length });
  if (p === '/expenses/review') return json({ items: forReview, total: forReview.length, payroll: null });
  if (p === '/expenses/outside') return json({ people: [{ employeeId: 'e1', name: PART.name, code: '', phone: scene.allowed ? 'invited' : 'none', registeredAt: null, lastUsedAt: null }, { employeeId: 'e2', name: '田中 めぐみ', code: '', phone: 'registered', registeredAt: '2026-12-01T00:00:00Z', lastUsedAt: '2026-12-16T03:00:00Z' }] });
  if (p.endsWith('/allow')) { scene.allowed = true; return json({ name: PART.name, qr: scene.qr }); }
  return { status: 404, ...json({ error: `見本の答えがありません: ${method} ${p}` }) };
}

// ---- 撮る ---------------------------------------------------------------------------------------

const { shot, compose, close } = await openShots(OUT);
const office = (tab) => mount('経費の精算', '/src/Expenses.tsx', 'Expenses', tab);
const view = ({ scene = {}, ...o }) => shot({ url: `${BASE}/expense-entry`, answer: (r) => answer(r.path, r.method, scene), ...o });
const phone = (o) => view({ width: 390, mobile: true, ...o });
const desk = (o) => view({ width: 860, ...o });
const asPart = (list) => list.map((x) => self(x));

try {
  const qr = await QRCode.toString('https://example.jp/', { type: 'svg', margin: 2 });
  await compose('board', [{ data: await desk({ scene: { staff: true }, steps: [office(null), "document.querySelectorAll('.exp-passes').forEach((x) => x.remove())"] }) }], 900);
  await compose('receipt', [{ data: await desk({ scene: { staff: true }, steps: [office(null), "[...document.querySelectorAll('.exp-row')][0].click()", "document.querySelectorAll('.exp-month > .exp-list > li:nth-child(n+2), .exp-month:nth-of-type(n+2), .exp-passes').forEach((x) => x.remove())"] }) }], 900);
  await compose('fare', [{ data: await desk({ scene: { staff: true }, steps: [office(null), "click('交通費を入れる')", "fill('起点', '新宿'); fill('終点', '横浜')", "find('往復').querySelector('input').click()", "click('運賃を調べる')", "document.querySelectorAll('.exp-month, .exp-passes, .exp-submit').forEach((x) => x.remove())"] }) }], 900);
  const drafts = asPart([pens, trip]);
  await compose('phone', [
    { caption: '① ページを開いたところ', data: await phone({ scene: { items: [] } }) },
    { caption: '② 領収書を撮ると、読み取った中身が入ります', data: await phone({ scene: { items: asPart([pens]) }, steps: ["document.querySelector('.exp-row').click()", "document.querySelectorAll('.exp-passes, .exp-receipt, .exp-form img').forEach((x) => x.remove())"] }) },
    { caption: '③「まとめて出す」を押したところ', data: await phone({ scene: { items: drafts, after: drafts.map((x) => ({ ...x, status: 'submitted' })) }, steps: ["click('まとめて出す')"] }) },
  ], 1200);
  await compose('outside', [{ data: await desk({ scene: { qr, staff: true }, steps: [office('people'), "click('本人に入れてもらう')"] }) }], 900);
  await compose('review', [{ data: await desk({ steps: [office('review'), "click('気になるところの無い')", "[...document.querySelectorAll('.exp-item.is-flagged .exp-row')][0].click()", "document.querySelectorAll('.exp-receipt, .exp-history').forEach((x) => x.remove())"] }) }], 900);
  await compose('settings', [{ data: await desk({ steps: [office('settings')] }) }], 900);
  await compose('export', [{ data: await desk({ steps: [office('export')] }) }], 900);
} finally {
  await close();
}
