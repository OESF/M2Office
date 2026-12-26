/**
 * @file ヘルプの記事「経費の精算」（docs/help/start-expenses.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空のデータ（見本商事・田中 一郎など）だけを渡して撮る。API・データベース・AI には届かない（`/v1/` への要求は、すべてこの道具が答える）。
 * 画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この 1 本だけなら `node --import tsx tools/manual-shots/help-expenses.mjs`。図の名前を並べれば、その図だけ撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { createRequire } from 'node:module';
import { DEFAULT_EXPENSE_CATEGORIES, DEFAULT_EXPENSES_SETTINGS } from '../../packages/shared/src/index.ts';
import { ago, hide, json, marks, phones, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

const QRCode = createRequire(new URL('../../packages/api/package.json', import.meta.url))('qrcode');

// ---- 架空のデータ ----------------------------------------------------------------------------------

const ME = { kind: 'user', id: 'u-tanaka', name: '田中 一郎' };
const PART = { kind: 'employee', id: 'e9', name: '小川 さやか' };
const route = (from, to, oneWay, o = {}) => ({ from, to, via: '', roundTrip: true, mode: 'transit', oneWay, distanceKm: null, ...o });
const receipt = (id, o = {}) => ({ id, kind: 'jpeg', bytes: 1, sha256: '', readAmount: null, uploadedAt: '', width: 3000, height: 4000, color: true, matchedAt: null, paper: null, paperReason: '', ...o });
const item = (n, o) => ({
  id: `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`, person: ME, enteredBy: { kind: 'user', id: ME.id, name: ME.name }, date: '2026-12-18', categoryId: 'supplies', amount: 0, payee: '', note: '',
  attendees: '', invoiceNumber: '', taxLines: [], route: null, amountSource: 'manual', sourceNote: '', status: 'draft', returnReason: '', flags: [], checks: [], receipt: null, submittedAt: null,
  confirmedAt: null, confirmedBy: null, paidAt: null, payMonth: null, exportedAt: null, createdAt: '', updatedAt: '', ...o,
});
const pens = item(1, { amount: 1980, payee: '見本文具 駅前店', invoiceNumber: 'T1234567890123', taxLines: [{ rate: 10, amount: 1980 }], amountSource: 'receipt', receipt: receipt('r1') });
const trip = item(2, { date: '2026-12-17', categoryId: 'transport', amount: 1160, route: route('新宿', '横浜', 580), amountSource: 'history', sourceNote: '2026-11-20 の経費と同じ', note: '見本工房さまを訪問' });
const mine = [
  pens, trip,
  item(3, { date: '2026-12-14', categoryId: 'meeting', amount: 2400, payee: '喫茶 みほん', attendees: '見本工房 2 名・当社 1 名', status: 'returned', returnReason: '相手のお名前を摘要に書いてください', receipt: receipt('r3') }),
  item(4, { date: '2026-12-08', categoryId: 'communication', amount: 880, payee: '見本運輸', status: 'submitted', receipt: receipt('r4') }),
  item(5, { date: '2026-11-20', categoryId: 'transport', amount: 1160, route: route('新宿', '横浜', 580), status: 'confirmed' }),
];
const part = (x) => ({ ...x, person: PART, enteredBy: { kind: 'self', id: 'p1', name: PART.name } });
const RULE = { kind: 'rule', text: '1 万円を超える買い物は、事前の承認が要ります', quote: '1 件 1 万円を超える物品の購入は、事前に所属長の承認を受ける。', source: '経費規程 第 5 条' };
const review = [
  { ...pens, status: 'submitted' }, { ...trip, status: 'submitted' },
  part(item(6, { date: '2026-12-15', amount: 12800, payee: '見本家電', status: 'submitted', receipt: receipt('r6'), note: '延長コードなど', amountSource: 'receipt', flags: ['rule'], checks: [RULE] })),
  part(item(7, { date: '2026-12-11', categoryId: 'transport', amount: 420, route: route('大宮', '浦和', 210), status: 'submitted' })),
];
/** 紙を捨てられる会社で、出したあとの 2 枚（1 枚は捨てられ、1 枚は残す）。 */
const PAPER = [
  item(11, { amount: 1980, payee: '見本文具 駅前店', amountSource: 'receipt', receipt: receipt('r1') }),
  item(12, { date: '2026-12-16', categoryId: 'meeting', amount: 3300, payee: '喫茶 みほん', attendees: '見本工房 1 名・当社 1 名', amountSource: 'receipt', receipt: receipt('r12', { width: 900, height: 1200 }) }),
];
const SENT = [['discard', ''], ['keep', '画像が小さい（近づいて撮り直してください）']].map(([paper, paperReason], i) => ({ ...PAPER[i], status: 'submitted', receipt: { ...PAPER[i].receipt, matchedAt: ago(1), paper, paperReason } }));
const common = { carRate: 20, scan: false, closing: '2026-12-31', passes: [{ from: '大宮', to: '新宿', via: '', until: '2027-03-31', stations: ['大宮', '浦和', '赤羽', '池袋', '新宿'] }] };
const home = {
  ...common, officer: false, admin: false, me: ME.id, people: [PART], categories: DEFAULT_EXPENSE_CATEGORIES, settings: { ...DEFAULT_EXPENSES_SETTINGS, enabled: true, officerUserIds: ['u-suzuki'], carRate: 20 }, scanAvailable: false,
  rules: { rules: [], readAt: '2026-12-01T00:00:00Z', error: '' }, payroll: '2027 年 1 月の給与', officers: [{ id: 'u-suzuki', name: '鈴木 美咲' }], users: [{ id: ME.id, name: ME.name }, { id: 'u-suzuki', name: '鈴木 美咲' }],
};
const RECEIPT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" font-family="Hiragino Sans, sans-serif" font-size="14" fill="#222"><rect width="300" height="300" fill="#fffdf6"/>
<text x="150" y="42" text-anchor="middle" font-size="22" font-weight="700">領 収 書</text><text x="150" y="74" text-anchor="middle">見本文具 駅前店</text><text x="24" y="98">2026 年 12 月 18 日</text>
<path d="M24 108H276" stroke="#999" stroke-dasharray="4 3"/><text x="24" y="132">ボールペン　10 本</text><text x="276" y="132" text-anchor="end">¥1,100</text><text x="24" y="156">ノート　4 冊</text><text x="276" y="156" text-anchor="end">¥880</text>
<path d="M24 170H276" stroke="#999" stroke-dasharray="4 3"/><text x="24" y="200" font-size="18" font-weight="700">合計</text><text x="276" y="200" text-anchor="end" font-size="20" font-weight="700">¥1,980</text>
<text x="24" y="224" font-size="12">（10% 対象 ¥1,980）</text><text x="24" y="258" font-size="12">登録番号 T1234567890123</text><text x="24" y="280" font-size="12">これは見本です</text></svg>`;
const qr = await QRCode.toString('https://m2office.example/', { type: 'svg', margin: 2 });

/** 画面からの要求への答え。`scene` は図ごとの違い（担当か・紙を捨てられる会社か・出したあとか）。 */
const answerFor = (scene) => ({ path, method }) => {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (/\/receipts\/r\d/.test(p)) return { type: 'image/svg+xml', body: RECEIPT_SVG };
  if (p.endsWith('/submit') && scene.sent) { scene.items = scene.items.map((x) => ({ ...x, status: 'submitted' })); return json({ submitted: 2, left: [], paper: [] }); }
  if (p.endsWith('/submit')) { scene.items = SENT; return json({ submitted: 2, left: [], paper: SENT.map((x) => ({ id: x.id, discard: x.receipt.paper === 'discard', reason: x.receipt.paperReason })) }); }
  if (p.endsWith('/fare')) return json({ oneWay: 580, distanceKm: null, source: 'ai', note: '乗換の案内のページ', mapUrl: '', message: '' });
  if (p === '/expenses') return json({ ...home, officer: !!scene.officer, admin: !!scene.officer, scan: !!scene.scan, scanAvailable: !!scene.scanAvailable });
  if (p === '/expense-entry') return json({ ...common, passes: [], name: PART.name, companyName: '見本商事株式会社', categories: DEFAULT_EXPENSE_CATEGORIES, items: scene.items, total: scene.items.length });
  if (p === '/expenses/items') return json({ items: scene.items ?? mine, total: (scene.items ?? mine).length });
  if (p === '/expenses/review') return json({ items: review, total: review.length, payroll: null });
  if (p === '/expenses/outside') return json({ people: [{ employeeId: PART.id, name: PART.name, code: '', phone: scene.allowed ? 'invited' : 'none', registeredAt: null, lastUsedAt: null }, { employeeId: 'e2', name: '石井 ゆり', code: '', phone: 'registered', registeredAt: ago(30_000), lastUsedAt: ago(4000) }] });
  if (p.endsWith('/allow')) { scene.allowed = true; return json({ name: PART.name, qr }); }
  return method === 'GET' ? json({}) : json({ ok: true });
};

// ---- 図 --------------------------------------------------------------------------------------------

const office = (tab) => mount('経費の精算', '/src/Expenses.tsx', 'Expenses', tab);
/** いちばん上の経費だけを残す。 */
const FIRST_ONLY = hide('.exp-month > .exp-list > li:nth-child(n+2)', '.exp-month:nth-of-type(n+2)', '.exp-passes', '.exp-submit');

const SHOTS = [
  ['exp-board', office(null), [marks([[1, '.exp-pick'], [2, '.exp-bar button', '交通費を入れる', 'top'], [3, '.exp-bar button', '手で入れる', 'top'], [4, '.exp-submit'], [5, '.exp-item.is-returned'], [6, '.exp-passes summary']])]],
  ['exp-receipt', office(null), ["document.querySelector('.exp-row').click()", FIRST_ONLY, marks([[1, '.exp-form label', '日付'], [2, '.exp-form img, .exp-receipt'], [3, '.exp-form button', '保存'], [4, 'label', '領収書を撮り直す', 'bottom']])]],
  ['exp-paper', office(null), [marks([[1, '.exp-check'], [2, '.exp-submit button']])], { scan: true, items: PAPER }],
  ['exp-paper-done', office(null), ["document.querySelector('.exp-check input').click()", "click('まとめて出す')", "await new Promise((r) => setTimeout(r, 800))", hide('.exp-bar', '.exp-passes'), marks([[1, '.exp-paper.is-discard'], [2, '.exp-paper.is-keep']])], { scan: true, items: PAPER }],
  ['exp-fare', office(null), ["click('交通費を入れる')", "fill('起点', '新宿'); fill('終点', '横浜')", "find('往復').querySelector('input').click()", "click('運賃を調べる')", hide('.exp-month', '.exp-passes', '.exp-submit'),
    marks([[1, '.exp-form label', '起点'], [2, 'label', '往復'], [3, 'a', 'Google マップで確かめる', 'bottom'], [4, '.exp-form label', '額']])]],
  ['exp-pass', office(null), ["document.querySelector('.exp-passes summary').click()", hide('.exp-month', '.exp-submit', '.exp-bar:not(.exp-passes .exp-bar)'), marks([[1, '.exp-passes label', '起点'], [2, '.exp-passes label', '間の駅']])]],
  ['exp-outside', office('people'), ["click('本人に入れてもらう')", marks([[1, '.exp-qr'], [2, 'button', '新しい QR を出す', 'top'], [3, 'button', '取り消す', 'top']])]],
  ['exp-phone', phones('/src/ExpenseEntry.tsx', 'ExpenseEntry', {}, '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'), ["click('まとめて出す', '.phone:nth-child(2) button')", "await new Promise((r) => setTimeout(r, 800))", hide('.exp-passes'),
    marks([[1, '.phone:nth-child(1) .exp-pick'], [2, '.phone:nth-child(1) .exp-submit button'], [3, '.phone:nth-child(2) .exp-status', '', 'after']])], { items: [part(pens), part({ ...trip, note: '見本工房へ配達' })], sent: true }],
  ['exp-review', office('review'), ["click('気になるところの無い')", "[...document.querySelectorAll('.exp-item.is-flagged .exp-row')][0].click()", hide('.exp-receipt', '.exp-history'),
    marks([[1, 'button', '気になるところの無い', 'top'], [2, '.exp-item.is-flagged'], [3, 'button', '確定する', 'top'], [4, 'button', '差し戻す', 'top']])], { officer: true }],
  ['exp-scan-start', office('settings'), ["for (const el of document.querySelector('.exp-scan').parentElement.children) if (!el.matches('.exp-scan')) el.style.display = 'none'; document.querySelectorAll('.exp-scan input').forEach((x) => x.click());",
    marks([[1, '.exp-scan a', '規程のひな形', 'after'], [2, '.exp-scan .exp-check'], [3, '.exp-scan .btn', '使い始める', 'after']])], { officer: true, scanAvailable: true }],
  ['exp-scan-export', office('export'), ["{ const el = document.querySelector('.exp-form select'); el.value = 'archive'; el.dispatchEvent(new Event('change', { bubbles: true })); }", marks([[1, 'label', '形'], [2, 'label', '入れた日（から）'], [3, 'button', '書き出す']])], { officer: true }],
  ['exp-export', office('export'), [marks([[1, 'label', '形'], [2, 'label', '経費の日付（から）'], [3, 'button', '書き出す']])], { officer: true }],
];
const only = process.argv.slice(2);
for (const [name, screen, steps, scene = {}] of SHOTS) if (only.length === 0 || only.includes(name)) await takeHelpShots(answerFor({ ...scene }), [[name, screen, steps]]);
