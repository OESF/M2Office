/**
 * @file 会計のユーザーマニュアルの画面の見本に使う、架空の会社（見本商事株式会社。4 月に始まる年度）。
 *
 * 帳簿の数字・点検・決算・申告・見込みは、どれも**本物の会計の処理**（`AccountingService`）が計算する。置き場はメモリーの中だけで、
 * データベースにも AI にも、ほかのどこにも届かない。AI の答えの代わりは、この中に決めて書いてある。
 */

import { Hono } from 'hono';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, HR_COMPARTMENT, bkMonthEnd, bkShiftMonth } from '../../packages/shared/src/index.ts';
import { AccountingService, MemoryAccountingStore, MockPageFetcher } from '../../packages/core/src/index.ts';
import { RULE_QUOTES } from '../../packages/core/src/accounting/law/small-taxes.ts';
import { TAX_INDEX_URL } from '../../packages/core/src/accounting/tax-pages.ts';
import { accountingRoute } from '../../packages/api/src/routes/accounting.ts';

const T = 't1';
const ME = { tenantId: T, userId: 'sato' };
const USERS = [['sato', '佐藤 花子', ['admin']], ['mihon', '見本 太郎', ['member']], ['takahashi', '高橋 明', ['member']]]
  .map(([id, displayName, roles]) => ({ id, displayName, email: `${id}@example.jp`, roles, status: 'active' }));
const ok = (r) => { if (r && typeof r === 'object' && 'error' in r) throw new Error(String(r.error)); return r; };
const csv = (rows) => new TextEncoder().encode(rows.map((r) => r.join(',')).join('\r\n'));
const kanaDay = (month, day) => `${month.replace('-', '/')}/${String(day).padStart(2, '0')}`;

/** 明細の摘要から、AI の代わりに付ける科目。どれにも当てはまらなければ「分からない」（半角のカナは、会計が全角に直してから渡す）。 */
const GUESSES = [
  [/見本文具/, { account: 'supplies', tax: 'standard', party: '見本文具 駅前店', why: '文具の店での買い物' }],
  [/見本交通/, { account: 'travel', tax: 'standard', party: '見本交通', why: '電車とバスの回数券' }],
  [/ミホンカグ/, { account: 'sales', tax: 'standard', party: '見本家具株式会社', match: 0, why: '請求した相手の入金' }],
  [/ミホンペイ/, { account: 'sales', tax: 'standard', party: '見本ペイ', why: '店のキャッシュレス決済の売上' }],
  [/ブングオロシ/, { account: 'purchase', tax: 'standard', party: '見本文具卸', why: '文具の仕入れ先' }],
  [/フドウサン/, { account: 'rent', tax: 'standard', party: '見本不動産', why: '毎月同じ額の、店の家賃' }],
  [/デンキ/, { account: 'utilities', tax: 'standard', party: '見本電気', why: '電気代' }],
  [/ツウシン/, { account: 'communication', tax: 'standard', party: '見本通信', why: '電話とインターネット' }],
  [/ヤクイン/, { account: 'officer-pay', tax: 'none', party: '', why: '役員の報酬の振込' }],
  [/キユウヨ/, { account: 'salary', tax: 'none', party: '', why: '従業員の給与の振込' }],
  [/ネンキン/, { account: 'welfare', tax: 'none', party: '年金事務所', why: '社会保険料' }],
  [/ウンユ/, { account: 'shipping', tax: 'standard', party: '見本運輸', why: '荷物を送った代金' }],
  [/テスウリヨウ/, { account: 'fee', tax: 'standard', party: '', why: '振込の手数料' }],
  [/コウコク/, { account: 'advertising', tax: 'standard', party: '見本広告', why: 'ちらしと広告の代金' }],
  [/ホケン/, { account: 'insurance', tax: 'none', party: '見本損保', why: '店の火災保険' }],
];
const NONE = { account: null, why: '' };

/** 店の売上（見本ペイからの入金）と仕入れの、月ごとの額。 */
const SALES = { '04': 2_640_000, '05': 2_750_000, '06': 2_530_000, '07': 2_860_000, '08': 2_420_000, '09': 2_750_000, 10: 2_970_000, 11: 3_190_000, 12: 3_850_000, '01': 2_530_000, '02': 2_640_000, '03': 3_410_000 };

/** 1 か月分の銀行の明細（日・摘要・出金・入金）。 */
function bankRows(month, extra = []) {
  const m = month.slice(5);
  const sales = SALES[m];
  return [
    [5, 'ﾌﾘｺﾐ ﾐﾎﾝｶｸﾞ(ｶ', '', 330_000], [10, 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝﾍﾟｲ', '', Math.round(sales * 0.55)], [10, 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝﾌﾞﾝｸﾞｵﾛｼ', Math.round((sales * 0.42) / 1000) * 1000, ''],
    [15, 'ｺｳｻﾞﾌﾘｶｴ ﾐﾎﾝﾃﾞﾝｷ', 21_000 + Number(m) * 350, ''], [20, 'ｺｳｻﾞﾌﾘｶｴ ﾐﾎﾝﾂｳｼﾝ', 16_500, ''], [25, 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝﾍﾟｲ', '', sales - Math.round(sales * 0.55)],
    [25, 'ﾔｸｲﾝﾎｳｼﾕｳ', 400_000, ''], [25, 'ｷﾕｳﾖﾌﾘｺﾐ', 480_000, ''], [26, 'ﾐﾎﾝｳﾝﾕ(ｶ', 38_500, ''], [27, 'ﾌﾘｺﾐ ﾐﾎﾝﾌﾄﾞｳｻﾝ(ｶ', 165_000, ''], [28, 'ﾌﾘｺﾐﾃｽｳﾘﾖｳ', 1_320, ''], [28, 'ﾈﾝｷﾝｼﾞﾑｼﾖ', 134_000, ''],
    ...extra,
  ].sort((a, b) => a[0] - b[0]);
}

const invoice = (n, issuedOn, dueOn, party, base, over = {}) => ({
  id: `inv${n}`, kind: 'invoice', status: 'issued', number: `S-2026-${String(n).padStart(3, '0')}`, version: 1, superseded: false, issuedOn, dueOn, subject: '', party: { name: party, department: '', person: '', address: '東京都中央区見本 1-2-3', phone: '', email: '' },
  items: [{ name: '事務用品のまとめ買い', quantity: 1, unit: '式', unitPrice: base, taxRate: 10 }], taxLines: [{ rate: 10, base, tax: base / 10 }], subtotal: base, total: base * 1.1, deliveryIds: [], invoiceId: null, orderId: null, stockMoves: [],
  createdAt: `${issuedOn}T00:00:00Z`, updatedAt: `${issuedOn}T00:00:00Z`, ...over,
});

/** 国税庁のページの見本。文は、会計が根拠に使う決まりの文だけを入れる。 */
function taxSite() {
  const TITLES = { 5402: '修繕費とならないものの判定', 5403: '少額の減価償却資産になるかどうかの判定の例示', 5408: '中小企業者等の少額減価償却資産の取得価額の損金算入の特例' };
  const by = new Map();
  for (const q of Object.values(RULE_QUOTES)) by.set(q.url, [...(by.get(q.url) ?? []), q.text]);
  const no = (url) => /(\d+)\.htm/.exec(url)?.[1] ?? '';
  const page = (url, texts) => { const t = `No.${no(url)} ${TITLES[no(url)] ?? ''}`.trim(); return { body: `<html><head><title>${t}｜国税庁</title></head><body><h1>${t}</h1><p>[令和8年4月1日現在法令等]</p>${texts.map((x) => `<p>${x}。</p>`).join('')}</body></html>` }; };
  return new MockPageFetcher({ ...Object.fromEntries([...by].map(([url, texts]) => [url, page(url, texts)])), [TAX_INDEX_URL]: { body: `<li><a href="/taxes/shiraberu/taxanswer/hojin/5402.htm">5402 ${TITLES[5402]}</a></li>` } });
}

/**
 * 見本の会社の帳簿を作る。
 *
 * @param until `fresh`（付け始める前）・`start`（始めの残高を入れたところ）・`december`（2026 年 12 月。10 月まで締め、11 月の確認待ちが残る）・`april`（2027 年 4 月。年度の最後まで締め、決算はこれから）・`may`（2027 年 5 月。決算も申告書もできた）
 */
export async function sampleCompany(until) {
  const clock = { now: '2026-04-01T01:00:00Z' };
  let settings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '見本商事株式会社', shortName: '見本商事', fiscalYearStartMonth: 4 },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: ['sato'], viewerUserIds: ['mihon'], startMonth: until === 'fresh' ? null : '2026-04', taxpayer: 'taxable', taxRule: 'general', taxMethod: 'excluded' },
  };
  const files = new Map();
  const docs = [];
  /** AI の答えの代わり（`answers` は、頼みの文の一部 → 答え）。 */
  const ai = { image: {}, answers: [] };
  const repo = {
    listUsers: async () => USERS, findUserById: async (_t, id) => USERS.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings, saveTenantSettings: async (_t, k, v) => { settings = { ...settings, [k]: v }; },
    listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS, createNotification: async () => undefined, appendAudit: async () => undefined, listUserCompartments: async (_t, id) => (id === 'sato' ? [HR_COMPARTMENT] : []),
    listCompartments: async () => [], isCompartmentMember: async (_t, _c, id) => id === 'sato',
  };
  const complete = async ({ messages }) => {
    const text = messages[0].content;
    if (text.includes('経理の担当です')) {
      const rows = text.split('\n').filter((l) => l.startsWith('{"n"')).map((l) => JSON.parse(l));
      return { text: JSON.stringify({ rows: rows.map((r) => ({ n: r.n, ...(GUESSES.find(([re]) => re.test(r.text))?.[1] ?? NONE) })) }), tokensUsed: 1 };
    }
    const hit = ai.answers.find(([part]) => text.includes(part));
    if (!hit) throw new Error(`見本の AI の答えがありません: ${text.slice(0, 120)}`);
    return { text: JSON.stringify(typeof hit[1] === 'function' ? hit[1](text) : hit[1]), tokensUsed: 1 };
  };
  const llm = { name: 'sample', complete, extractFromImage: async () => ({ text: JSON.stringify(ai.image), tokensUsed: 1 }) };
  const store = new MemoryAccountingStore();
  const service = new AccountingService({
    store, repo, now: () => new Date(clock.now), files: { put: async (t, k, b) => { files.set(`${t}/${k}`, b); }, get: async (t, k) => files.get(`${t}/${k}`) ?? null, remove: async () => undefined },
    expenses: { listItems: async () => [] }, payroll: { listRuns: async () => [], listSlips: async () => [] }, employees: { listEmployees: async () => [{ id: 'e0', category: 'officer', status: 'active' }, ...['e1', 'e2', 'e3'].map((id) => ({ id, category: 'regular', status: 'active' }))] },
    sales: { listDocs: async () => docs, listOrders: async () => [] }, llmFor: async () => llm, taxPagesFor: () => taxSite(),
    logger: { info() {}, debug() {}, warn: (m, d) => console.warn(m, d?.err ?? ''), error: (m, d) => console.error(m, d?.err ?? ''), child() { return this; } },
  });
  const app = new Hono();
  app.use('*', async (c, next) => { c.set('ctx', { tenant: { id: T }, user: { id: c.req.header('x-sample-user') ?? 'sato' } }); await next(); });
  app.route('/v1/accounting', accountingRoute({ accounting: service }));
  /** 画面からの要求に、本物の口で答える。 */
  const answer = (user = 'sato') => async ({ path, method, body }) => {
    // 画面の部品を出す前の、もとの画面からの要求
    if (!path.startsWith('/v1/accounting')) return { status: 404, type: 'application/json', body: '{}' };
    const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-sample-user': user }, ...(body && method !== 'GET' ? { body } : {}) });
    if (r.status >= 400) console.warn(`${r.status} ${method} ${path} ${(await r.clone().text()).slice(0, 200)}`);
    return { status: r.status, type: r.headers.get('content-type') ?? 'application/json', body: Buffer.from(await r.arrayBuffer()) };
  };
  const out = { service, store, clock, ai, answer, me: ME, docs };
  if (until === 'fresh') return out;

  // ---- 始めの残高と口座 ---------------------------------------------------------------------------
  const bank = ok(await service.saveBank(ME, { kind: 'bank', name: '見本銀行 駅前支店', last4: '1234' })).bank;
  const card = ok(await service.saveBank(ME, { kind: 'card', name: '見本カード', last4: '5678' })).bank;
  let balance = 4_850_000;
  ok(await service.saveOpening(ME, Object.entries({ [bank.accountId]: balance, cash: 120_000, receivable: 330_000, inventory: 1_450_000, vehicle: 860_000, deposit: 600_000, payable: 0, 'corporate-tax-payable': 310_000, 'consumption-tax-payable': 420_000, 'long-loan': 1_800_000, capital: 3_000_000, retained: 2_680_000 })
    .filter(([, amount]) => amount !== 0).map(([accountId, amount]) => ({ accountId, amount }))));
  docs.push(invoice(0, '2026-03-31', '2026-04-05', '見本家具株式会社', 300_000));
  ok(await service.closing.answer(ME, '2027-03', { capital: 3_000_000, employees: 3 }));
  ok(await service.closing.saveAsset(ME, { name: '配達の車', kind: 'vehicle', accountId: 'vehicle', acquiredOn: '2024-04-10', serviceOn: '2024-04-10', cost: 1_290_000, method: 'straight', legalYears: 6, lifeYears: 6, openingMonth: '2026-04', openingBook: 860_000 }));
  if (until === 'start') return { ...out, bank, card };
  let n = 0;
  /** 1 か月分の請求書・明細・カードの明細・現金を入れる。 */
  const month = async (m, { upTo = 31, extra = [], cards = [] } = {}) => {
    const next = bkShiftMonth(m, 1);
    if (upTo > 25) docs.push(invoice(++n, `${m}-25`, `${next}-05`, '見本家具株式会社', 300_000));
    const rows = bankRows(m, extra).filter(([d]) => d <= upTo).map(([d, text, pay, got]) => { balance += (got || 0) - (pay || 0); return [kanaDay(m, d), text, pay, got, balance]; });
    ok(await service.importStatement(ME, bank.id, { bytes: csv([['日付', '摘要', 'お支払金額', 'お預り金額', '差引残高'], ...rows]), kind: 'csv', name: `見本銀行_${m}.csv` }));
    if (cards.length > 0) ok(await service.importStatement(ME, card.id, { bytes: csv([['利用日', '利用店名', '利用金額'], ...cards.map(([d, text, pay]) => [kanaDay(m, d), text, pay])]), kind: 'csv', name: `見本カード_${m}.csv` }));
  };
  /** 残った確認待ちを、決めた科目で片付ける。 */
  const settle = async (to, pick) => {
    const list = (await store.listEntries(T, { to, asc: true })).filter((e) => !e.reviewedAt && e.source !== 'opening');
    for (const e of list) {
      if (e.decided === 'unknown') ok(await service.update(ME, e.id, pick(e)));
      // 初めの月に、仕入れと費用の相手の登録番号を確かめておく（次の月から同じ相手に使う）
      const buy = e.decided === 'ai' && e.lines.find((l) => l.tax.kind === 'purchase');
      if (buy) ok(await service.update(ME, e.id, { accountId: buy.accountId, party: e.party, tax: 'standard', qualified: true }));
    }
    ok(await service.review(ME, list.map((e) => e.id)));
  };
  const close = async (m) => { ok(await service.close(ME, m)); };
  const pick = (e) => (/レジシステム/.test(e.memo) ? { accountId: 'equipment', party: '見本レジシステム', qualified: true } : /ホウジンゼイ/.test(e.memo) ? { accountId: 'corporate-tax-payable', tax: 'none' } : /シヨウヒゼイ/.test(e.memo) ? { accountId: 'consumption-tax-payable', tax: 'none' }
    : /ヘンサイ/.test(e.memo) ? { lines: [{ side: 'debit', accountId: 'long-loan', amount: 50_000 }, { side: 'debit', accountId: 'interest-expense', amount: 3_000, tax: 'exempt' }, { side: 'credit', accountId: bank.accountId, amount: 53_000 }] }
      : /コウイス/.test(e.memo) ? { accountId: 'repair', party: '見本工務店' } : { accountId: 'benefits', party: '田中 健一', qualified: true });
  const loan = [27, 'ﾕｳｼﾍﾝｻｲ', 53_000, ''];
  for (let m = '2026-04'; m <= '2026-10'; m = bkShiftMonth(m, 1)) {
    clock.now = `${bkShiftMonth(m, 1)}-06T01:00:00Z`;
    await month(m, { extra: [loan, ...(m === '2026-05' ? [[29, 'ｺｸｾﾞｲ ﾎｳｼﾞﾝｾﾞｲ', 310_000, ''], [29, 'ｺｸｾﾞｲ ｼﾖｳﾋｾﾞｲ', 420_000, '']] : []), ...(m === '2026-09' ? [[12, 'ﾌﾘｺﾐ ﾐﾎﾝｺｳｺｸ(ｶ', 165_000, '']] : [])] });
    ok(await service.addEntry(ME, { date: `${m}-18`, accountId: 'entertainment', amount: 12_000 + Number(m.slice(5)) * 500, tax: 'standard', party: '居酒屋 みほん', memo: '取引先との食事', qualified: true }));
    await settle(bkMonthEnd(m), pick);
    await close(m);
  }
  // 11 月は、確認待ちを残しておく。文具の買い物は、AI が科目を決められたものにする
  clock.now = '2026-12-10T01:00:00Z';
  const november = [loan, [9, 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝﾚｼﾞｼｽﾃﾑ', 385_000, ''], [17, 'ﾌﾘｺﾐ ﾀﾅｶ ｹﾝｲﾁ', 33_000, ''], [19, 'ﾌﾘｺﾐ ﾐﾎﾝｺｳｺｸ(ｶ', 66_000, '']];
  await month('2026-11', { extra: november, cards: [[8, '見本文具 駅前店', 4_180], [21, '見本交通 回数券', 12_800], [30, '見本文具 駅前店', 2_640]] });
  await month('2026-12', { upTo: 9 });
  ok(await service.deadlines.mark(ME, { key: 'corporate', action: 'prior', value: 180_000 }));
  ok(await service.deadlines.mark(ME, { key: 'consumption', action: 'prior', value: 327_600 }));
  if (until === 'december') return { ...out, bank, card };

  await settle('2026-11-30', pick);
  for (let m = '2026-11'; m <= '2027-03'; m = bkShiftMonth(m, 1)) {
    clock.now = `${bkShiftMonth(m, 1)}-12T01:00:00Z`;
    if (m > '2026-12') await month(m, { extra: [loan, ...(m === '2027-02' ? [[12, 'ﾌﾘｺﾐ ﾐﾎﾝｿﾝﾎﾟ ﾎｹﾝﾘﾖｳ', 132_000, '']] : [])] });
    if (m === '2026-12') await rest(m);
    ok(await service.addEntry(ME, { date: `${m}-18`, accountId: 'entertainment', amount: 12_000 + Number(m.slice(5)) * 500, tax: 'standard', party: '居酒屋 みほん', memo: '取引先との食事', qualified: true }));
    await settle(bkMonthEnd(m), pick);
    await close(m);
  }
  /** 12 月の残り（10 日から後）。 */
  async function rest(m) {
    docs.push(invoice(++n, `${m}-25`, '2027-01-05', '見本家具株式会社', 300_000));
    const rows = [...bankRows(m, [loan])].filter(([d]) => d > 9).map(([d, text, pay, got]) => { balance += (got || 0) - (pay || 0); return [kanaDay(m, d), text, pay, got, balance]; });
    ok(await service.importStatement(ME, bank.id, { bytes: csv([['日付', '摘要', 'お支払金額', 'お預り金額', '差引残高'], ...rows]), kind: 'csv', name: `見本銀行_${m}_2.csv` }));
  }
  // 年度の後に払った 3 月分の電気代が、「まだ払っていない費用」の候補になる
  clock.now = '2027-04-20T01:00:00Z';
  await month('2027-04', { upTo: 15 });
  if (until === 'april') return { ...out, bank, card };

  const YEAR = '2027-03';
  const { closing, corporate, returns } = service;
  const act = async (kind, action = 'post') => { ok(await closing.act(ME, YEAR, kind, action)); };
  const view = async () => ok(await closing.view(ME, YEAR)).closing;
  const first = await view();
  ok(await closing.saveAsset(ME, { ...registerOf(first), method: 'special' }));
  const ad = first.candidates.find((x) => x.accountId === 'advertising');
  ok(await closing.answer(ME, YEAR, { notAssets: [ad.entryId] }));
  await act('assets');
  ok(await closing.answer(ME, YEAR, { inventory: 1_620_000 }));
  await act('inventory');
  const power = first.accrualRows.find((r) => r.accountId === 'utilities');
  const cover = first.prepaidRows.find((r) => r.accountId === 'insurance');
  ok(await closing.answer(ME, YEAR, { accruals: [{ entryId: power.entryId, accountId: power.accountId, amount: power.amount }], prepaids: [{ entryId: cover.entryId, accountId: cover.accountId, from: '2027-02', to: '2028-01' }], businessTaxPaid: 40_000 }));
  await act('accruals'); await act('prepaids'); await act('bad-debts', 'none'); await act('officer', 'confirm'); await act('entertainment', 'confirm'); await act('consumption');
  clock.now = '2027-05-10T01:00:00Z';
  ok(await returns.saveFiler(ME, { taxOffice: '01101', etaxId: '1234567890123456', corporateNumber: '1234567890123', name: '見本商事株式会社', nameKana: 'ミホンショウジ', postalCode: '100-0001', address: '東京都千代田区見本 1-2-3', phone: '03-0000-0000', representative: '見本　太郎', refund: { kind: 'bank', bank: '見本', bankKind: 1, branch: '駅前', branchKind: 2, deposit: 1, number: '1234567', symbol: '' } }));
  const home = '東京都千代田区見本 4-5-6';
  ok(await corporate.answer(ME, YEAR, {
    blue: true, checked: true, business: '文具と雑貨の小売', industry: '49', representativeAddress: home, decidedOn: '2027-05-20', totalShares: 60, shareholders: [{ name: '見本 太郎', address: home, group: 1, relation: '01', shares: 60 }],
    opening: { unpaid: { corporate: 180_000, prefecture: 30_000, city: 60_000, business: 40_000 }, refund: { corporate: 0, prefecture: 0, city: 0, business: 0 }, incomeTaxRefund: 0, items: [] }, overview: { checked: true },
  }));
  await act('corporate');
  ok(await returns.answer(ME, YEAR, { baseSales: 31_500_000, checked: true }));
  return { ...out, bank, card };
}

/** 買ったレジの、台帳に入れる中身。 */
export function registerOf(view) {
  const c = view.candidates.find((x) => x.accountId === 'equipment');
  const life = view.lives.find((l) => l.kind === 'equipment' && /電子計算機|パソコン/.test(l.label)) ?? view.lives.find((l) => l.kind === 'equipment');
  return { entryId: c.entryId, bookedAccountId: c.accountId, accountId: 'equipment', name: 'レジの機械', kind: 'equipment', acquiredOn: c.date, serviceOn: c.date, cost: c.cost, lifeCode: life.code };
}
