/**
 * @file ヘルプの記事「受注と販売の書類」「契約書の管理」「会員とポイント」（docs/help/start-sales-docs.md・start-contracts.md・start-members.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社のデータだけを渡して撮る。API・データベース・AI には届かない（`/v1/` への要求は、すべてこの道具が答える）。
 * 書類の PDF は、製品と同じ組み立て（`renderSalesDoc`）で架空の会社のものを作る。画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この 3 本だけなら `node --import tsx tools/manual-shots/help-sales.mjs`。図の名前を並べれば、その図だけ撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { execFileSync } from 'node:child_process';
import { renderSalesDoc } from '../../packages/core/src/sales-docs/index.ts';
import { DEFAULT_TENANT_SETTINGS } from '../../packages/shared/src/index.ts';
import { GUTTER, hide, json, marks, phones, takeHelpShots, type } from './help.mjs';
import { mount } from './shots.mjs';

// ---- 受注と販売の書類 -----------------------------------------------------------------------------------

const party = (name, person = '') => ({ name, department: '', person, address: '東京都見本区見本町 1-2-3', phone: '03-0000-0000', email: '' });
const item = (name, code, quantity, unit, unitPrice, o = {}) => ({ name, code, quantity, unit, unitPrice, taxRate: 10, taxCategory: 'standard', ...o });
/** 品目から、小計・消費税・合計を出す（税率は 10% だけ）。 */
const sums = (items) => {
  const subtotal = items.reduce((n, i) => n + i.quantity * i.unitPrice, 0);
  const tax = Math.floor(subtotal / 10);
  return { subtotal, tax, total: subtotal + tax, taxLines: [{ rate: 10, base: subtotal, tax }] };
};
const TRAY = item('木のトレー（ナラ）', 'TR-01', 30, '個', 2400);
const COASTER = item('木のコースター', 'CS-02', 60, '枚', 500);

const progress = (o = {}) => ({ acknowledged: false, deliveredRate: 0, invoiced: 'none', unbilledDeliveries: 0, receipted: false, next: null, ...o });
const order = (id, number, name, items, o = {}) => ({
  id, number, party: party(name), customerRef: '', orderedOn: '2026-12-15', dueOn: '2027-01-15', deliverTo: '', terms: '', notes: '', items, ...sums(items), statedTotal: null, status: 'open',
  delivered: items.map(() => 0), flags: [], sourceFileId: null, source: 'upload', quoteNumber: null, quoteId: null, progress: progress(), mailMessageId: null, stock: [], cancelReason: '',
  createdBy: 'u1', createdByName: '田中 一郎', createdAt: '2026-12-15T02:00:00Z', updatedAt: '2026-12-15T02:00:00Z', ...o,
});
const KOBO = order('so-1', 'S-20261215-001', '見本工房', [TRAY, COASTER], {
  party: party('見本工房', '山本 直子'), customerRef: 'PO-1208', deliverTo: '見本工房 本店', terms: '月末締め 翌月末払い', status: 'partial', delivered: [30, 0], sourceFileId: 'f1', quoteNumber: 'Q-20261210-002', quoteId: 'sd-q',
  flags: [{ kind: 'quote', text: '木のコースター の単価 500 円 が、見積（Q-20261210-002）の 480 円 と違います' }],
  progress: progress({ acknowledged: true, deliveredRate: 33, unbilledDeliveries: 1, next: { label: '納品書を作る', action: 'delivery' } }),
  stock: [{ index: 1, itemId: 'i2', itemName: '木のコースター', held: 60, reservationId: 'rv1', availableAtLink: 85 }],
});
const orders = [
  order('so-2', 'S-20261218-002', '見本商店', [item('棚（3 段）', 'SH-03', 3, '台', 28000)], { orderedOn: '2026-12-18', dueOn: null, flags: [{ kind: 'unread', text: '納期が入っていません' }], source: 'secretary' }),
  KOBO,
  order('so-3', 'S-20261207-001', '見本家具', [item('木の丸いす', 'ST-01', 12, '脚', 8500)], { orderedOn: '2026-12-07', dueOn: '2026-12-18', customerRef: 'K-0091', progress: progress({ acknowledged: true }) }),
  order('so-4', 'S-20261130-003', '見本運輸', [item('荷札の箱', '', 200, '個', 320)], {
    orderedOn: '2026-11-30', dueOn: '2026-12-10', status: 'delivered', quoteNumber: 'Q-20261125-001', progress: progress({ deliveredRate: 100, unbilledDeliveries: 2 }),
  }),
  order('so-5', 'S-20261116-001', '見本印刷', [item('名入れの木札', 'NF-10', 50, '枚', 900)], {
    orderedOn: '2026-11-16', dueOn: '2026-11-28', status: 'invoiced', customerRef: '26-118', quoteNumber: 'Q-20261110-004（再見積 2）', progress: progress({ acknowledged: true, deliveredRate: 100, invoiced: 'all' }),
  }),
];
const doc = (id, kind, number, to, items, o = {}) => ({
  id, kind, number, version: 1, previousId: null, superseded: false, status: number ? 'issued' : 'draft', party: to, subject: '', items, ...sums(items), issuedOn: '2026-12-18', dueOn: null, terms: '', notes: '',
  orderId: 'so-1', invoiceId: null, deliveryIds: [], fileId: 'x', cancelReason: '', notices: [], validUntil: null, outcome: null, outcomeNote: '', runId: null, createdBy: 'u1', createdByName: '田中 一郎',
  createdAt: '2026-12-18T02:00:00Z', ...o,
});
const DELIVERY = doc('sd-d', 'delivery', 'D-20261218-001', KOBO.party, [TRAY]);
const QUOTE = doc('sd-q', 'quote', 'Q-20261210-002', KOBO.party, [TRAY, item('木のコースター', 'CS-02', 60, '枚', 480)], { issuedOn: '2026-12-10', validUntil: '2027-01-09', outcome: 'won', orderId: null });
const documents = [DELIVERY, doc('sd-a', 'acknowledgement', 'A-20261215-001', KOBO.party, KOBO.items, { issuedOn: '2026-12-15' }), QUOTE];
const DRAFT = doc('sd-i', 'invoice', null, KOBO.party, [{ ...TRAY, group: '12/18 納品 D-20261218-001' }], { issuedOn: '2026-12-21', dueOn: '2027-01-31', orderId: null, deliveryIds: ['sd-d'] });
const FROM = ['見本商事株式会社', '〒000-0000 東京都見本区見本町 4-5-6', '電話 03-0000-0000', '登録番号 T0000000000000'];
/** 書類の PDF を、画面の中の枠に写せるよう画像にする（撮影用の Chrome は、枠の中の PDF を描かないため）。 */
const pdfPage = async (d) => {
  const pdf = await renderSalesDoc(d, { from: FROM, bankAccount: '見本銀行 見本支店 普通 0000000 ミホンショウジ（カ', sealBox: true }, DEFAULT_TENANT_SETTINGS);
  const png = execFileSync('pdftoppm', ['-r', '130', '-png', '-singlefile', '-'], { input: Buffer.from(pdf), maxBuffer: 2e8 });
  return `<meta charset="utf-8"><body style="margin:0"><img style="display:block;width:100%" src="data:image/png;base64,${png.toString('base64')}">`;
};

// ---- 契約書の管理 ----------------------------------------------------------------------------------------

const contract = (id, name, kind, title, o = {}) => ({
  id, party: name, kind, title, signedOn: null, startOn: null, endOn: null, autoRenew: false, renewMonths: null, noticeRule: '', noticeDays: null, noticeDeadline: null, status: 'active', ownerId: 'u1', ownerName: '田中 一郎',
  driveFileId: 'g1', driveFileName: '契約書.pdf', reviewRunId: null, previousId: null, note: '', unknown: [], renewedCount: 0, createdBy: 'u1', createdAt: '2026-02-01T00:00:00Z', updatedAt: '2026-02-01T00:00:00Z', ...o,
});
const HOSHU = contract('c1', '見本設備', 'maintenance', '空調設備の保守', {
  signedOn: '2025-03-20', startOn: '2026-04-01', endOn: '2027-03-31', autoRenew: true, renewMonths: 12, noticeDays: 90, noticeDeadline: '2026-12-31', reviewRunId: 'r1', renewedCount: 1,
  noticeRule: '第 12 条 本契約の期間満了の 3 か月前までに、いずれからも書面による申し出が無いときは、同じ条件でさらに 1 年間更新する。',
});
const contracts = [
  HOSHU,
  contract('c2', '見本運輸', 'outsourcing', '商品の配送の委託', { startOn: '2026-02-01', endOn: '2027-01-31', ownerName: '鈴木 美咲' }),
  contract('c3', '見本ホーム', 'lease_property', '倉庫の賃貸借', { startOn: '2025-06-01', endOn: '2027-05-31', autoRenew: true, noticeDays: 180, noticeDeadline: '2026-12-02', status: 'cancel_requested' }),
  contract('c4', '見本物流', 'basic', '取引の基本の決まり', { startOn: '2026-08-01', endOn: '2027-07-31', autoRenew: true, unknown: ['noticeDeadline'], ownerName: '鈴木 美咲' }),
  contract('c5', '見本工房', 'nda', '新しい商品の相談', { startOn: '2026-11-01', endOn: '2028-10-31', ownerName: '高橋 健' }),
];

// ---- 会員とポイント ---------------------------------------------------------------------------------------

const member = (id, number, nickname, balance, visits, lastVisitAt, o = {}) => ({
  id, number, nickname, phone: '', birthday: null, line: false, balance, visits, yearVisits: visits, rank: 'regular', lastVisitAt, lastEarnedAt: lastVisitAt, createdAt: '2025-10-04T03:00:00Z', ...o,
});
const HANA = member('m12', 12, 'はなちゃん', 38, 31, '2026-12-19T05:00:00Z', { phone: '090-0000-0000', birthday: '12-24', line: true, yearVisits: 26, rank: 'gold' });
const members = [
  HANA,
  member('m27', 27, 'さとう', 12, 14, '2026-12-17T03:00:00Z', { rank: 'silver' }),
  member('m31', 31, 'ゆうき', 6, 5, '2026-12-12T07:00:00Z', { line: true }),
  member('m8', 8, 'いのうえ', 21, 9, '2026-09-30T02:00:00Z'),
  member('m35', 35, 'みどり', 1, 1, '2026-12-20T06:00:00Z', { line: true, createdAt: '2026-12-20T06:00:00Z' }),
];
const point = (id, kind, points, at, o = {}) => ({ id, memberId: 'm12', kind, points, rewardId: null, rewardName: '', reversalOf: null, reversed: false, note: '', createdBy: 'u2', createdByName: '鈴木 美咲', createdAt: at, ...o });
const points = [
  point('p5', 'purchase', 18, '2026-12-19T05:04:00Z'), point('p4', 'visit', 1, '2026-12-19T05:00:00Z'), point('p3', 'reward', -10, '2026-12-05T06:10:00Z', { rewardName: 'ドリンク 1 杯' }),
  point('p2', 'adjust', 5, '2026-12-05T06:00:00Z', { note: 'お待たせしたお詫び', createdByName: '田中 一郎' }), point('p1', 'visit', 1, '2026-12-05T05:50:00Z'),
];
const reward = (id, name, n, o = {}) => ({ id, name, points: n, birthdayOnly: false, minRank: 'regular', validFrom: null, validTo: null, status: 'active', createdAt: '2026-04-01T00:00:00Z', ...o });
const rewards = [
  reward('w1', '誕生月のケーキ', 1, { birthdayOnly: true }), reward('w2', 'ゴールドのデザート', 5, { minRank: 'gold' }), reward('w3', 'ドリンク 1 杯', 10), reward('w4', '木のコースター', 40), reward('w5', '夏のかき氷', 8, { status: 'stopped' }),
];
const message = (id, at, audience, count, status, o = {}) => ({ id, kind: 'custom', audience, text: '', count, status, runId: null, sent: count, createdBy: 'u1', createdAt: at, ...o });
const messages = [message('l2', '2026-12-21T00:00:00Z', 'expiring', 7, 'awaiting', { kind: 'expiry', sent: 0 }), message('l1', '2026-11-24T03:00:00Z', 'line', 84, 'sent')];
/** 会員証の QR に見える模様（読めない見本）。 */
const qr = () => {
  const n = 25; const eye = (x, y) => [[0, 0], [n - 7, 0], [0, n - 7]].some(([a, b]) => x >= a && x < a + 7 && y >= b && y < b + 7);
  const on = (x, y) => { for (const [a, b] of [[0, 0], [n - 7, 0], [0, n - 7]]) { const dx = x - a, dy = y - b; if (dx >= 0 && dx < 7 && dy >= 0 && dy < 7) return dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx > 1 && dx < 5 && dy > 1 && dy < 5); } return ((x * 7 + y * 13 + x * y) % 5) < 2; };
  let cells = ''; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (on(x, y) && (eye(x, y) || (x > 0 && y > 0))) cells += `<rect x="${x + 2}" y="${y + 2}" width="1.03" height="1.03"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 4} ${n + 4}"><rect width="100%" height="100%" fill="#fff"/>${cells}</svg>`;
};

/** 画面からの要求への答え。 */
async function answer({ path, method }) {
  const url = new URL(path, 'http://a.localhost');
  const p = url.pathname.replace(/^\/v1/, '');
  if (p === '/sales/orders') return json({ items: orders, total: orders.length });
  if (p === '/sales/orders/so-1') return json({ order: KOBO, documents });
  if (p === '/sales/stock-items') return json({ items: [{ id: 'i1', name: '木のトレー（ナラ）', sku: 'TR-01', unit: '個', available: 12 }, { id: 'i2', name: '木のコースター', sku: 'CS-02', unit: '枚', available: 25 }] });
  if (p === '/sales/suggestions') return json({ parties: ['見本工房', '見本商店'], items: [{ name: '木のトレー（ナラ）', code: 'TR-01', unit: '個', unitPrice: 2400, taxCategory: 'standard', count: 90 }] });
  if (p === '/quotes') return json({ items: [QUOTE], total: 1, orders: true });
  if (p === '/sales/documents/sd-i/pdf') return { type: 'text/html', body: await pdfPage(DRAFT) };
  if (p === '/sales/documents/sd-i') return json({ doc: DRAFT, order: null, invoice: null, deliveries: [DELIVERY], receipts: [], versions: [DRAFT], taxNotes: [] });
  if (p === '/contracts') return json({ items: contracts, total: contracts.length, storage: { folderName: '契約書（M2Office）' } });
  if (p === '/contracts/c1') return json({ contract: HOSHU });
  if (p === '/members') return json({ items: members.filter((m) => !url.searchParams.has('q') || String(m.number) === url.searchParams.get('q')), settings: { visitPoints: 1, yenPerPoint: 100, expiryDays: 365, line: true }, rank: { silver: 8, gold: 20, auto: true, at: '2026-12-01T00:00:00Z' }, admin: true });
  if (p === '/members/m12') return json({ member: HANA, points, candidates: [], cardUrl: 'https://m2o.example/v1/member-card/mihonmihonmihonmihon' });
  if (p === '/members/m12/qr.svg') return { type: 'image/svg+xml', body: qr() };
  if (p === '/members/m12/visit') return json({ member: { ...HANA, balance: 39 }, points: 1 });
  if (p === '/members/card') return json({ member: HANA, rewards: rewards.slice(0, 4).map((r) => ({ ...r, enough: HANA.balance >= r.points })) });
  if (p === '/members/rewards') return json({ items: rewards });
  if (p === '/members/messages') return json({ items: messages, total: messages.length, counts: { line: 84, away: 13, expiring: 7 } });
  return json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る -----------------------------------------------------------------------------------------------

const WAIT = 'await new Promise((r) => setTimeout(r, 1500));';
const salesScreen = (itemId) => mount('受注と販売の書類', '/src/SalesDocs.tsx', 'SalesDocs', '', { itemId }, ['onOpen', 'onOpenRun']);
const contractScreen = (contractId) => mount('契約書の管理', '/src/Contracts.tsx', 'Contracts', '', { contractId, userId: 'u1' }, ['onOpen']);
const memberScreen = (memberId) => mount('会員', '/src/Members.tsx', 'Members', '', { memberId }, ['onOpen']);
const line = (n) => `.sales-line:nth-of-type(${n}) input`;
/** 店員のスマホ（左: はじめの画面、右: 会員証を読んだところ）。 */
const STAFF = phones('/src/MobileMembers.tsx', 'MobileMembers', { me: { members: true, tenant: { name: '見本商事' } } }, '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"/>');
const PHONE = (n, rest) => `.phone:nth-child(${n}) ${rest}`;

const SHOTS = [
  ['sales-orders', salesScreen(null), [GUTTER, marks([['1', '.segmented'], ['2', '.contracts-entry .btn'], ['3', '.contracts-entry .btn', '手で入れる', 'after'], ['4', '.contracts-filter'], ['5', '.contracts-table tbody td'], ['6', '.contracts-table th', '見積', 'right']])], { width: 1200 }],
  ['sales-manual', salesScreen(null), ["click('手で入れる')", WAIT, type('.sales-manual .row input', '見本工房'), type(line(2), '木のトレー（ナラ）'), type(`${line(2)}[type="number"]`, '10'), "fill('納期', '2027-01-15');",
    hide('.segmented', '.contracts-entry', '.contracts-filter', '.pager', '.table-scroll'), marks([['1', '.sales-manual .row label', '取引先'], ['2', '.sales-line'], ['3', '.sales-manual .btn', '品目を足す'], ['4', '.sales-manual .link', '詳しく', 'after'], ['5', '.sales-manual .btn', '入れる']])]],
  ['sales-order', salesScreen('so-1'), [GUTTER, hide('.back-btn'), marks([['1', '.sales-flow'], ['2', '.sales-flags li'], ['3', '.contracts-detail label', '相手の注文番号'], ['4', '.contracts-detail tbody tr:nth-child(2)'], ['5', '.contracts-detail > label', '見積書'], ['6', '.sales > .row .btn', '注文書を開く'], ['7', '.sales h3', '書類']])], { width: 940 }],
  ['sales-doc', salesScreen('sd-i'), [GUTTER, hide('.back-btn'), "document.querySelector('.sales-pdf').style.height = '600px';", type('.sales-ask input', 'yamamoto@kobo.example'), WAIT,
    marks([['1', '.sales-pdf'], ['2', '.sales-side .btn', '発行', 'after'], ['3', '.sales-ask .btn', '発行して送る', 'after'], ['4', '.sales-ask .btn', '直す', 'after'], ['5', '.sales-links']])], { width: 940 }],
  ['contracts-list', contractScreen(null), [GUTTER, marks([['1', '.contracts-entry .btn'], ['2', '.contracts-entry .btn', '手で入れる', 'after'], ['3', '.contracts-filter'], ['4', '.contracts-table tbody td'], ['5', '.contracts-table tbody tr:nth-child(4) .badge', '確かめて', 'top']])], { width: 900 }],
  ['contracts-detail', contractScreen('c1'), [hide('.contracts > .row:first-child', '.back-btn'), marks([['1', '.contracts > p'], ['2', '.contracts-detail > .row'], ['3', '.contracts-detail .check', '自動更新'], ['4', '.contracts-rule'], ['5', '.contracts > .row .btn', '契約書を開く', 'bottom'], ['6', '.contracts > .row .btn', '契約書チェックで見直す', 'bottom'], ['7', '.contracts > .row .btn', '解約を申し出た', 'bottom']])]],
  ['members-phone', STAFF, [type(PHONE(1, '.m-search'), '12'), type(PHONE(2, '.m-search'), '12'), WAIT, "document.querySelector('.phone:nth-child(2) .m-hit').click();", WAIT,
    marks([['1', PHONE(1, '.m-big'), '会員証を読む'], ['2', PHONE(1, '.m-search')], ['3', PHONE(1, '.m-big'), '会員を作る'], ['4', PHONE(2, '.m-big'), '来店'], ['5', PHONE(2, '.m-mbr-buy')], ['6', PHONE(2, '.m-mbr-rewards')]])], { width: 860 }],
  ['members-list', memberScreen(null), [marks([['1', '.mbr > .row .btn', '会員を作る'], ['2', '.mbr > .row .btn', 'LINE で知らせる', 'top'], ['3', '.mbr-search'], ['4', '.mbr-table-wrap tbody td']])]],
  ['members-detail', memberScreen('m12'), [hide('.mbr > .row:first-child', '.mbr .danger', '.back-btn'), marks([['1', '.mbr-balance'], ['2', '.mbr-fields'], ['3', '.mbr-qr .btn'], ['4', '.mbr > .row:not(:first-child)'], ['5', '.mbr-points tbody td']])]],
  ['members-rewards', memberScreen(null), ["click('特典')", WAIT, type('.mbr-rewards input', 'クッキー 1 枚'), type('.mbr-rewards input[type="number"]', '3'), hide('.mbr > .row', '.mbr-table-wrap'), marks([['1', '.mbr-rewards > .row'], ['2', '.mbr-reward-list li'], ['3', '.mbr-reward-list .switch', '', 'after']])]],
  ['members-line', memberScreen(null), ["click('LINE で知らせる')", WAIT, hide('.mbr > .row', '.mbr-table-wrap'), marks([['1', '.mbr-line select'], ['2', '.mbr-line textarea'], ['3', '.mbr-line .btn', '承認へ進める'], ['4', '.mbr-line-list li']])]],
];
const names = process.argv.slice(2);
await takeHelpShots(answer, names.length ? SHOTS.filter(([name]) => names.includes(name)) : SHOTS);
