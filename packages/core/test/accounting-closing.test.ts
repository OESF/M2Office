/**
 * @file 決算（仕様書 第58.18節）の単体テスト。減価償却は国税庁の計算例（No.2106・No.5404・No.5410）と 1 円まで突き合わせる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import JSZip from 'jszip';
import { DEFAULT_BK_ACCOUNTS, DEFAULT_CLOSING_ANSWERS, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, bkShiftMonth, type BkAsset, type BkClosingView, type TenantSettings } from '@m2office/shared';
import { AccountingService, MemoryAccountingStore, PostgresAccountingStore, type AccountingStore, type Repository } from '../src/index.js';
import { line, taxedLine } from '../src/accounting/posting.js';
import { sumStock } from '../src/accounting/stock.js';
import { entertainmentOver, estimateTax, officerExcess } from '../src/accounting/tax-estimate.js';
import { partyRows } from '../src/accounting/closing-docs.js';
import type { Books } from '../src/accounting/calc.js';
import { monthsAfter } from '../src/accounting/closing.js';
import { assetOptions, assetProblem, assetYear, statutoryMethod, usedLife } from '../src/accounting/assets.js';
import { DEPRECIATION_RATES } from '../src/accounting/law/depreciation-rates.js';
import { USEFUL_LIVES } from '../src/accounting/law/useful-life.js';
import { dbTest } from './db.js';

const asset = (over: Partial<BkAsset> = {}): BkAsset => ({
  id: 'a', name: '機械', kind: 'machinery', accountId: 'machinery', entryId: null, bookedAccountId: null, acquiredOn: '2020-04-01', serviceOn: '2020-04-01', cost: 1_000_000, method: 'declining', legalYears: 8, lifeYears: 8, lifeCode: '',
  usedMonths: null, openingMonth: null, openingBook: null, manual: {}, disposal: null, note: '', createdAt: '', updatedAt: '', ...over,
});
/** 4 月始まりの会社の、買った年度からの償却費。 */
const run = (a: BkAsset, years: number) => Array.from({ length: years }, (_, i) => assetYear(a, `${Number(a.acquiredOn.slice(0, 4)) + i + 1}-03`, 4).amount);

test('減価償却: 国税庁の計算例（No.5410。100 万円・8 年）と、定額法・250%・200% の定率法が 1 円まで同じ', () => {
  assert.deepEqual(run(asset({ method: 'straight' }), 8), [125_000, 125_000, 125_000, 125_000, 125_000, 125_000, 125_000, 124_999]);
  assert.deepEqual(run(asset(), 8), [250_000, 187_500, 140_625, 105_468, 79_101, 79_260, 79_260, 78_785]);
  assert.deepEqual(run(asset({ acquiredOn: '2008-04-01', serviceOn: '2008-04-01' }), 8), [313_000, 215_031, 147_726, 101_488, 69_722, 51_113, 51_113, 50_806]);
  assert.equal(assetYear(asset(), '2028-03', 4).closing, 1, '1 円を残す');
  assert.equal(assetYear(asset(), '2029-03', 4).amount, 0);
});

test('減価償却: 10 年の定率法の例（No.2106）・年度の途中の月割り・ソフトウェアは 0 円まで', () => {
  const ten = run(asset({ lifeYears: 10 }), 10);
  assert.deepEqual([ten[0], ten[6], ten[9]], [200_000, 65_536, 65_535]);
  assert.equal(assetYear(asset({ method: 'straight', serviceOn: '2020-10-15' }), '2021-03', 4).amount, 62_500, '10 月から 6 か月');
  const soft = asset({ kind: 'software', method: 'straight', lifeYears: 5, cost: 500_000 });
  assert.deepEqual([run(soft, 5).at(-1), assetYear(soft, '2025-03', 4).closing], [100_000, 0]);
});

test('減価償却: 引き継いだ帳簿の価額から続けても、買ったときからの計算と同じになる', () => {
  for (const [n, to] of [[3, '2023-03'], [6, '2026-03']] as const) {
    const book = assetYear(asset(), to, 4).closing;
    const carried = asset({ openingMonth: `${2020 + n}-04`, openingBook: book });
    assert.equal(assetYear(carried, `${2021 + n}-03`, 4).amount, run(asset(), 8)[n]);
  }
});

test('除却と売却は、その月まで償却して残りを落とす。一括償却は 3 年で均等、少額の特例は全額', () => {
  const sold = assetYear(asset({ method: 'straight', disposal: { on: '2021-09-30', kind: 'sale', amount: 0, accountId: null } }), '2022-03', 4);
  assert.deepEqual([sold.opening, sold.amount, sold.removed, sold.closing, sold.months], [875_000, 62_500, 812_500, 0, 6]);
  assert.deepEqual(run(asset({ method: 'lump3', cost: 100_000, serviceOn: '2021-02-01' }), 4), [33_333, 33_333, 33_334, 0]);
  assert.deepEqual(run(asset({ method: 'special', cost: 350_000 }), 2), [350_000, 0]);
});

test('中古の耐用年数（No.5404）: 30 年で 10 年たったものは 22 年、全部を過ぎたものは 20%、2 年が下限', () => {
  assert.deepEqual([usedLife(30, 120), usedLife(6, 100), usedLife(6, 48), usedLife(4, 60)], [22, 2, 2, 2]);
  assert.equal(usedLife(6, 24), 4, '残り 4 年 + 0.4 年 → 4 年');
});

test('10 万円・20 万円・40 万円の境目で、選べる処理が変わる。特例は取得の日で上限が変わり、枠を超えると出ない', () => {
  const at = (cost: number, acquiredOn = '2026-06-01', left = 3_000_000) => assetOptions(asset({ kind: 'equipment', lifeYears: 4, cost, acquiredOn, serviceOn: acquiredOn }), '2027-03', 4, left).map((o) => o.method);
  assert.deepEqual(at(99_999), ['expense', 'lump3', 'declining', 'straight']);
  assert.deepEqual(at(199_999), ['special', 'lump3', 'declining', 'straight']);
  assert.deepEqual(at(399_999), ['special', 'declining', 'straight']);
  assert.deepEqual(at(400_000), ['declining', 'straight']);
  assert.deepEqual(assetOptions(asset({ kind: 'equipment', lifeYears: 4, cost: 350_000, acquiredOn: '2026-03-01', serviceOn: '2026-03-01' }), '2026-03', 4, 3_000_000).map((o) => o.method), ['declining', 'straight'], '2026-03-31 までは 30 万円未満');
  assert.deepEqual(at(350_000, '2026-06-01', 300_000), ['declining', 'straight']);
  assert.equal(statutoryMethod('building'), 'straight');
  assert.ok(assetProblem(asset({ acquiredOn: '2007-03-31', serviceOn: '2007-03-31' })));
});

test('耐用年数の一覧: 番号が重ならず、すべての年数に率がある', () => {
  assert.equal(new Set(USEFUL_LIVES.map((x) => x.code)).size, USEFUL_LIVES.length);
  assert.equal(new Set(USEFUL_LIVES.map((x) => x.label)).size, USEFUL_LIVES.length, '名前も重ならない');
  for (const x of USEFUL_LIVES) assert.ok(DEPRECIATION_RATES.has(x.years), x.label);
});

const basis = { ...DEFAULT_CLOSING_ANSWERS, capital: 5_000_000, employees: 3 };
const tax = (pretax: number, over: object = {}, start = '2026-04-01', months = 12) => estimateTax({ startDay: start, months, pretax, officerExcess: 0, entertainmentOver: 0, answers: { ...basis, ...over } });
const lineOf = (t: ReturnType<typeof tax>, label: string) => t.lines.filter((l) => l.label.startsWith(label)).reduce((n, l) => n + l.amount, 0);

test('税額の見込み: 国税庁の手引の設例（所得 688 千円）と、段のある所得が、申告書の端数の決まりのとおりになる', () => {
  const guide = tax(788_750, { carriedLoss: 100_000 });
  assert.deepEqual([guide.income, lineOf(guide, '法人税（'), lineOf(guide, '地方法人税'), lineOf(guide, '防衛')], [688_000, 103_200, 10_600, 0]);
  const t = tax(15_000_000);
  assert.deepEqual([lineOf(t, '法人税（'), lineOf(t, '地方法人税'), lineOf(t, '事業税'), lineOf(t, '特別法人'), lineOf(t, '法人税割'), lineOf(t, '均等割'), t.total], [2_824_000, 290_800, 842_000, 311_500, 197_600, 70_000, 4_535_900]);
  // 法人税 1,200,000 + 22,000,000 × 23.2% = 6,304,000。防衛特別法人税は (6,304,000 − 5,000,000) × 4%
  assert.equal(lineOf(tax(30_000_000), '防衛'), 52_100);
  assert.equal(lineOf(tax(30_000_000, {}, '2025-04-01'), '防衛'), 0, '2026 年 3 月までに始まる年度には、かからない');
  assert.deepEqual([tax(-500_000).total, tax(-500_000).income], [70_000, 0], '赤字でも均等割はかかる');
});

test('税額の見込み: 表の無い年度・1 億円を超える会社・答えの無いときは、額を出さずにわけを返す', () => {
  for (const t of [tax(1_000_000, {}, '2027-04-01'), tax(1_000_000, { capital: 100_000_001 }), tax(1_000_000, { capital: null }), tax(1_000_000_000 + 1_000)]) assert.deepEqual([t.total, t.lines.length, t.stop !== ''], [0, 0, true]);
  assert.equal(tax(1_000_000, { businessTaxPaid: 300_000, fines: 50_000 }).income, 750_000);
  assert.equal(lineOf(tax(1_000_000, { local: { business: [4, 6, 8], inhabitants: null, perCapita: 80_000 } }), '均等割'), 80_000);
});

test('役員の報酬は、3 か月までの改定なら 0。後から変わると、低い月を超える額が候補になる。交際費は年 800 万円まで', () => {
  const pay = (...n: number[]) => officerExcess(n.map((amount, i) => ({ month: bkShiftMonth('2026-04', i), amount })));
  assert.equal(pay(...Array<number>(12).fill(300_000)), 0);
  assert.equal(pay(300_000, 300_000, 300_000, ...Array<number>(9).fill(500_000)), 0);
  assert.equal(pay(...Array<number>(10).fill(300_000), 500_000, 500_000), 400_000);
  assert.deepEqual(entertainmentOver(9_000_000, 500_000, '2026-04-01', 12), { limit: 8_000_000, over: 500_000 });
  assert.deepEqual(entertainmentOver(5_000_000, 0, '2026-04-01', 6), { limit: 4_000_000, over: 1_000_000 });
  assert.equal(entertainmentOver(1, 0, '2030-04-01', 12), null);
});

test('期間の月の数と、在庫の額（税抜と税込の会社）', () => {
  assert.deepEqual(monthsAfter('2026-10', '2027-09', '2027-03'), { after: 6, total: 12 });
  assert.deepEqual([monthsAfter('2026-04', '2027-03', '2027-03').after, monthsAfter('2027-04', '2028-03', '2027-03').after], [0, 12]);
  const rows = [{ qty: 10, price: 100, included: false, rate: 10 }, { qty: 2, price: 110, included: true, rate: 10 }, { qty: 1, price: null, included: false, rate: 10 }, { qty: 0, price: null, included: false, rate: 10 }];
  assert.deepEqual(sumStock(rows, { taxpayer: 'taxable', taxMethod: 'excluded' }), { value: 1200, missing: 1 });
  assert.deepEqual(sumStock(rows, { taxpayer: 'taxable', taxMethod: 'included' }), { value: 1320, missing: 1 });
});

const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };
const acc = { tenantId: 't1', userId: 'acc' };
const TO = '2027-03';

/** 4 月始まりの会社の、2026 年度の帳簿（すべての月を締めたところまで）。 */
async function year(o: { method?: 'included' | 'excluded'; settings?: Partial<TenantSettings['accounting']>; store?: AccountingStore; tenant?: string } = {}) {
  const t = o.tenant ?? 't1';
  const store = o.store ?? new MemoryAccountingStore();
  const settings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ', fiscalYearStartMonth: 4 },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: ['acc'], viewerUserIds: ['ceo'], startMonth: '2026-04', taxpayer: 'taxable' as const, taxRule: 'general' as const, taxMethod: o.method ?? 'excluded' as const, ...o.settings },
  };
  const users = ['acc', 'ceo'].map((id) => ({ id, displayName: id, roles: ['member'], status: 'active' }));
  const data = { answer: {} as object, prompts: [] as string[] };
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings, listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS,
    appendAudit: async () => undefined, createNotification: async () => undefined, listUserCompartments: async () => [], listCompartments: async () => [],
  } as unknown as Repository;
  const service = new AccountingService({
    store, repo, now: () => new Date('2027-05-20T01:00:00Z'), files: {} as never, expenses: { listItems: async () => [] } as never, payroll: {} as never, employees: {} as never, sales: { listDocs: async () => [], listOrders: async () => [] },
    llmFor: async () => ({ name: 'test', complete: async (r: { messages: { content: string }[] }) => { data.prompts.push(r.messages[0]!.content); return { text: JSON.stringify(data.answer), tokensUsed: 1 }; } }) as never,
    stockValue: async () => ({ value: 400_000, missing: 1 }),
  });
  const me = { tenantId: t, userId: 'acc' };
  const pay = async (date: string, accountId: string, amount: number, over: object = {}) => ok(await service.addEntry(me, { date, direction: 'out', accountId, amount, tax: 'none', ...over })).entry;
  ok(await service.addEntry(me, { date: '2026-04-01', memo: '設立', lines: [{ side: 'debit', accountId: 'cash', amount: 5_000_000 }, { side: 'credit', accountId: 'capital', amount: 5_000_000 }] }));
  await pay('2026-05-10', 'sales', 11_000_000, { direction: 'in', tax: 'standard' });
  const pc = await pay('2026-06-01', 'supplies', 330_000, { party: '電器の店', memo: 'ノートパソコン', tax: 'standard', qualified: true });
  const insurance = await pay('2026-10-01', 'insurance', 120_000, { party: '保険の会社', memo: '年間の保険料' });
  for (let n = 0; n < 12; n += 1) await pay(`${bkShiftMonth('2026-04', n)}-25`, 'officer-pay', n < 11 ? 300_000 : 500_000);
  for (const m of ['2027-01', '2027-02', '2027-03']) await pay(`${m}-20`, 'communication', 11_000, { party: '電話の会社', tax: 'standard', qualified: true });
  await store.addEntry(t, {
    date: '2026-06-30', party: '株式会社ベータ', memo: '設計', source: 'invoice', sourceId: 'iv1#2026-06', decided: 'record', reason: '',
    lines: [...line('debit', 'receivable', 110_000, { ref: 'invoice:iv1' }), ...taxedLine('credit', 'sales', 110_000, { kind: 'sales', rate: 10, deduct: 0, verified: true })],
  }, 'system');
  const phone = await pay('2027-04-20', 'communication', 11_000, { party: '電話の会社', tax: 'standard', qualified: true });
  const close = async (from: string, to: string) => { for (let m = from; m <= to; m = bkShiftMonth(m, 1)) assert.ok(await store.closeMonth(t, { month: m, status: 'closed', closedBy: 'acc', closedAt: '2027-05-01T00:00:00Z' }, await store.fingerprint(t, m))); };
  return { service, store, pc, insurance, phone, close, data, me };
}
type Y = Awaited<ReturnType<typeof year>>;
const step = (v: BkClosingView, kind: string) => v.steps.find((x) => x.kind === kind)!;
const act = async (y: Y, kind: string, action = 'post') => ok(await y.service.closing.act(y.me, TO, kind, action)).closing;
const brief = (v: BkClosingView, kind: string) => step(v, kind).lines.map((l) => `${l.side === 'debit' ? '+' : '-'}${l.accountId}:${l.amount}`);

test('決算: 9 つの項目を入れると、決算書の左右が合い、年度を閉じられる。見られるのも行えるのも担当だけ', async () => {
  const y = await year();
  const c = y.service.closing;
  assert.ok('error' in await c.view({ tenantId: 't1', userId: 'ceo' }));
  let v = ok(await c.view(acc)).closing;
  assert.deepEqual([v.to, v.why !== '', v.candidates.map((x) => [x.entryId, x.cost])], [TO, true, [[y.pc.id, 300_000]]], '締める前は入れられない。買ったパソコンを拾う（税抜）');
  assert.ok('error' in await c.act(acc, TO, 'inventory', 'none'));
  await y.close('2026-04', TO);

  // 固定資産: 30 万円のパソコン（4 年・定率法・6 月から）。処理ごとの、その年度の費用を並べる
  const pc = { entryId: y.pc.id, bookedAccountId: 'supplies', name: 'ノートパソコン', kind: 'equipment', acquiredOn: '2026-06-01', cost: 300_000, lifeCode: USEFUL_LIVES.find((l) => /パソコン/.test(l.label))!.code };
  const o = ok(await c.preview(acc, TO, pc));
  assert.deepEqual(o.options.map((x) => [x.method, x.thisYear]), [['special', 300_000], ['declining', 125_000], ['straight', 62_500]]);
  assert.ok('error' in await c.saveAsset(acc, { ...pc, cost: 300_001 }), '買った額を超えられない');
  ok(await c.saveAsset(acc, pc));
  assert.ok('error' in await c.saveAsset(acc, { ...pc, cost: 1 }), '同じ買い物を、二重に台帳に入れられない');
  v = await act(y, 'assets');
  assert.deepEqual([step(v, 'assets').state, brief(v, 'assets').sort(), v.candidates.length, v.assetGaps], ['posted', ['+depreciation:125000', '+equipment:175000', '-supplies:300000'], 0, []], '仮払の消費税は、そのまま残す');

  // 棚卸・未払・前払・貸倒
  assert.ok('error' in await c.act(acc, TO, 'inventory', 'post'), '額を入れるまで入れられない');
  assert.deepEqual(v.inventory, { before: 0, stock: { value: 400_000, missing: 1 } });
  ok(await c.answer(acc, TO, { inventory: 400_000 }));
  assert.deepEqual(brief(await act(y, 'inventory'), 'inventory'), ['+inventory:400000', '-closing-stock:400000']);
  assert.deepEqual(v.prepaidRows.map((r) => [r.accountId, r.date]), [['insurance', '2026-10-01'], ['communication', '2027-03-20']], '毎月払っている相手は最後の月だけ。台帳に入れた買い物は出さない');
  assert.deepEqual(v.accrualRows.map((r) => [r.entryId, r.likely]), [[y.phone.id, true]], '毎月払っている相手を先に出す');
  ok(await c.answer(acc, TO, { accruals: [{ entryId: y.phone.id, accountId: 'communication', amount: 11_000 }], prepaids: [{ entryId: y.insurance.id, accountId: 'insurance', from: '2026-10', to: '2027-09' }], badDebts: [{ ref: 'invoice:iv1', way: 'uncollectible' }] }));
  assert.deepEqual(brief(await act(y, 'accruals'), 'accruals').sort(), ['+communication:10000', '+tax-paid:1000', '-accrued:11000']);
  assert.deepEqual(brief(await act(y, 'prepaids'), 'prepaids').sort(), ['+prepaid:60000', '-insurance:60000']);
  v = await act(y, 'bad-debts');
  assert.deepEqual([brief(v, 'bad-debts').sort(), v.receivables.map((r) => [r.party, r.amount])], [['+bad-debt:100000', '+tax-received:10000', '-receivable:110000'], [['株式会社ベータ', 110_000]]]);
  const back = (await y.store.listEntries('t1', { from: '2027-04-01', asc: true })).filter((e) => e.source === 'closing');
  assert.deepEqual(back.map((e) => [e.date, e.adjusting, e.lines.map((l) => `${l.side}:${l.accountId}:${l.amount}`).sort()]), [
    ['2027-04-01', false, ['credit:communication:11000', 'debit:accrued:11000']], ['2027-04-01', false, ['credit:prepaid:60000', 'debit:insurance:60000']],
  ], '翌年度の始めに戻す');

  // 役員の報酬は最後の月だけ 20 万円多い。消費税は申告書と同じ計算: 国 787,800 − 26,520 − 7,800 → 753,400、地方 212,400。仮受と仮払の差 966,000 との 200 は雑収入
  assert.equal(v.officer.excess, 200_000);
  await act(y, 'officer', 'confirm');
  await act(y, 'entertainment', 'none');
  v = await act(y, 'consumption');
  assert.deepEqual([v.consumption, brief(v, 'consumption').sort()], [{ received: 1_000_000, paid: 34_000, due: 965_800 }, ['+tax-received:1000000', '-consumption-tax-payable:965800', '-misc-income:200', '-tax-paid:34000']]);

  // 売上 10,100,000 + 期末の棚卸 400,000 − 償却 125,000 − 保険 60,000 − 役員 3,800,000 − 通信 40,000 − 貸倒 100,000 + 消費税の差 200 = 6,375,200。これに 200,000 を足す
  assert.match(step(v, 'corporate').stop, /資本金/);
  assert.match((await c.act(acc, TO, 'corporate', 'post') as { error: string }).error, /資本金/);
  ok(await c.answer(acc, TO, { capital: 5_000_000, employees: 2 }));
  assert.match((await y.service.lockYear(acc, TO, true) as { error: string }).error, /法人税など/);
  v = await act(y, 'corporate');
  assert.deepEqual([v.tax.pretax, v.tax.income], [6_375_200, 6_575_000]);
  assert.deepEqual(brief(v, 'corporate'), [`+corporate-tax:${v.tax.total}`, `-corporate-tax-payable:${v.tax.total}`]);
  assert.ok(v.steps.every((x) => ['posted', 'confirmed', 'none'].includes(x.state)), JSON.stringify(v.steps.map((x) => [x.kind, x.state])));

  // 内訳は、精算した消費税を残さず、未払の相手と額を出す
  const books = { accounts: await y.store.listAccounts('t1'), settings: { taxpayer: 'taxable', taxMethod: 'excluded' } } as unknown as Books;
  const inner = partyRows(await y.store.listEntries('t1', { to: '2027-03-31' }), books, TO, new Set(['cash']));
  assert.deepEqual(inner.filter((r) => !r.strong).map((r) => r.cells[0]).sort(), ['商品', '前払費用', '未払金', '未払法人税等', '未払消費税等'].sort(), '0 円の科目と、仮払・仮受の消費税は出さない');
  const s = ok(await y.service.statements(acc, '2026-04', TO)).statements;
  assert.deepEqual([s.problems, s.net], [[], 6_375_200 - v.tax.total]);
  const pdf = ok(await y.service.exportFile(acc, { format: 'closing', from: '2026-04', to: TO }));
  assert.equal(new TextDecoder().decode(pdf.bytes.slice(0, 5)), '%PDF-');
  const doc = ok(await y.service.exportFile(acc, { format: 'minutes', from: TO, to: TO }));
  const xml = await (await JSZip.loadAsync(doc.bytes)).file('word/document.xml')!.async('string');
  assert.match(xml, /第 1 号議案/);
  assert.match(xml, /10,100,000 円/);

  const all = await JSZip.loadAsync(ok(await y.service.exportFile(acc, { format: 'archive' })).bytes);
  assert.match(await all.file('固定資産の台帳.csv')!.async('string'), /ノートパソコン/);
  assert.equal(JSON.parse(await all.file('決算の答え.json')!.async('string'))[0].answers.capital, 5_000_000, '持ち出しに、台帳と決算の答えも入る');

  ok(await y.service.lockYear(acc, TO, true));
  assert.match((await c.act(acc, TO, 'inventory', 'undo') as { error: string }).error, /閉じて/);
  const a = (await y.store.listAssets('t1'))[0]!;
  assert.ok('error' in await c.saveAsset(acc, { id: a.id, cost: 200_000 }), '閉じた年度で償却した資産の額は直せない');
  assert.ok('error' in await c.removeAsset(acc, a.id));
  ok(await c.saveAsset(acc, { id: a.id, disposal: { on: '2027-06-30', kind: 'scrap' } }));
  const next = ok(await c.view(acc, '2028-03')).closing;
  assert.deepEqual([next.assets[0]!.year.opening, next.answers.capital, next.inventory.before], [175_000, 5_000_000, 400_000], '前の年度の終わりから続く');
});

test('決算: 入れた後に元が変わると知らせ、もう一度押すと入れ直す。「該当なし」と「元に戻す」で取り消す', async () => {
  const y = await year();
  await y.close('2026-04', TO);
  ok(await y.service.closing.answer(acc, TO, { inventory: 100 }));
  await act(y, 'inventory');
  const v = ok(await y.service.closing.answer(acc, TO, { inventory: 250 })).closing;
  assert.equal(step(v, 'inventory').state, 'stale');
  assert.deepEqual([step(await act(y, 'inventory'), 'inventory').state, (await y.store.listEntries('t1', { source: 'closing' })).length], ['posted', 1]);
  assert.equal(step(await act(y, 'inventory', 'none'), 'inventory').state, 'none');
  assert.equal((await y.store.listEntries('t1', { source: 'closing' })).length, 0);
  assert.equal(step(await act(y, 'inventory', 'undo'), 'inventory').state, 'todo');
});

test('決算: 税込の会社の消費税は租税公課に入れる。簡易課税・免税・途中から付けた帳簿は、それぞれの決まりに分かれる', async () => {
  const y = await year({ method: 'included' });
  await y.close('2026-04', TO);
  ok(await y.service.closing.answer(acc, TO, { interimConsumption: { amount: 1_000_000, accountId: 'taxes' } }));
  let v = await act(y, 'consumption');
  assert.deepEqual([v.consumption.due, brief(v, 'consumption').sort()], [976_900, ['+other-receivable:23100', '-taxes:23100']], '中間で納めすぎた分は、未収に立てる');
  const simple = await year({ settings: { taxRule: 'simple' } });
  await simple.close('2026-04', TO);
  assert.match(step(ok(await simple.service.closing.view(acc)).closing, 'consumption').stop, /みなし仕入率/);
  ok(await simple.service.closing.answer(acc, TO, { simpleRate: 50 }));
  v = await act(simple, 'consumption');
  assert.deepEqual([v.consumption.due, brief(v, 'consumption').sort()], [505_000, ['+tax-received:1010000', '-consumption-tax-payable:505000', '-misc-income:472000', '-tax-paid:33000']]);
  const exempt = await year({ settings: { taxpayer: 'exempt', taxRule: null } });
  await exempt.close('2026-04', TO);
  assert.equal(step(await act(exempt, 'consumption', 'none'), 'consumption').state, 'none');
  const mid = await year({ settings: { startMonth: '2026-04' } });
  assert.equal(ok(await mid.service.closing.view(acc)).closing.partial, false);
});

test('固定資産を売ると、帳簿の価額と売った額の差が利益になり、消費税は売った額の全体にかかる。お金の動きは投資活動に入る', async () => {
  const y = await year();
  const c = y.service.closing;
  ok(await y.service.addEntry(acc, { date: '2027-01-20', memo: '車を売った', lines: [{ side: 'debit', accountId: 'cash', amount: 660_000 }, { side: 'credit', accountId: 'suspense-received', amount: 660_000 }] }));
  await y.store.addEntry('t1', { date: '2026-03-31', party: '', memo: '始めの残高', source: 'opening', sourceId: '', decided: 'user', reason: '', lines: [...line('debit', 'vehicle', 500_000), ...line('credit', 'retained', 500_000)] }, 'acc');
  await y.close('2026-04', TO);
  const car = { name: '車', kind: 'vehicle', acquiredOn: '2024-04-10', cost: 1_200_000, legalYears: 6, method: 'straight' };
  assert.match((await c.saveAsset(acc, car) as { error: string }).error, /引き継いだ/);
  ok(await c.saveAsset(acc, { ...car, openingMonth: '2026-04', openingBook: 500_000, disposal: { on: '2027-01-20', kind: 'sale', amount: 660_000, accountId: 'suspense-received' } }));
  // 償却 1,200,000 × 0.167 × 10/12 = 167,000 → 残り 333,000。売った額は税抜 600,000
  const v = await act(y, 'assets');
  assert.deepEqual([v.assets[0]!.year.amount, v.assets[0]!.year.removed, v.assetGaps], [167_000, 333_000, []]);
  const s = ok(await y.service.statements(acc, '2026-04', TO)).statements;
  assert.deepEqual(s.problems, []);
  assert.equal(s.income.find((l) => l.label === '固定資産売却益')!.amount, 267_000);
  assert.equal(s.cashflow.find((l) => l.label === '固定資産の取得と売却')!.amount, 600_000);
});

test('AI は資産の種類だけを選ぶ。一覧に無い番号は使わず、年数と額は受け取らない', async () => {
  const y = await year();
  y.data.answer = { code: 'no-such', kind: 'vehicle', name: '営業車', years: 99, note: '新車か中古かを確かめてください' };
  assert.deepEqual(ok(await y.service.closing.guess(acc, { text: '車を買った' })).guess, { name: '営業車', kind: 'vehicle', code: '', note: '新車か中古かを確かめてください' });
  assert.match(y.data.prompts.at(-1)!, /資料:/);
  assert.ok('error' in await y.service.closing.guess({ tenantId: 't1', userId: 'ceo' }, { text: '車' }));
});

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 台帳と答えを残し、決算の仕訳を入れ直せる。ほかの会社からは見えない', { url: OWNER, migration: 251, ready: (c) => c.query('select 1 from bk_closings limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [a, b] = [`t-bkc-${randomUUID().slice(0, 8)}`, `t-bkc-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP);
  try {
    for (const t of [a, b]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    // 決算の科目の無い、前の版の会社でも、初めに開いたときに足される
    await store.saveAccounts(a, DEFAULT_BK_ACCOUNTS.filter((x) => !['closing-stock', 'asset-retire-loss', 'other-receivable'].includes(x.id)));
    const y = await year({ store, tenant: a });
    await y.close('2026-04', TO);
    const { asset: x } = ok(await y.service.closing.saveAsset(y.me, { entryId: y.pc.id, bookedAccountId: 'supplies', name: 'パソコン', kind: 'equipment', acquiredOn: '2026-06-01', cost: 300_000, legalYears: 4 }));
    assert.deepEqual(await store.listAssets(a), [x]);
    ok(await y.service.closing.saveAsset(y.me, { id: x.id, method: 'straight', note: '本社' }));
    assert.deepEqual([(await store.listAssets(a))[0]!.method, (await store.listAssets(b)).length], ['straight', 0]);
    // 設備の特例も、そのまま残る（移行 318）
    const incentive = { law: 'strengthen' as const, way: 'special' as const, plan: 'profit' as const, use: '事務用', certifiedOn: '2026-05-01', confirmedOn: '2026-04-20', number: '12', checked: true };
    ok(await y.service.closing.saveAsset(y.me, { id: x.id, incentive }));
    assert.deepEqual((await store.listAssets(a))[0]!.incentive, incentive);
    ok(await y.service.closing.saveAsset(y.me, { id: x.id, incentive: null }));
    assert.equal((await store.listAssets(a))[0]!.incentive, null);
    await act(y, 'assets');
    ok(await y.service.closing.answer(y.me, TO, { inventory: 5000, local: { business: [3.75, 5.665, 7.48], inhabitants: 7, perCapita: 70_000 } }));
    await act(y, 'inventory');
    assert.equal(step(await act(y, 'inventory'), 'inventory').state, 'posted');
    assert.deepEqual([(await store.getClosing(a, TO))!.local!.business, await store.getClosing(b, TO)], [[3.75, 5.665, 7.48], null]);
    assert.equal((await store.listEntries(a, { source: 'closing' })).length, 2);
    await store.lockMonths(a, [TO], 'acc', '2027-05-20T00:00:00Z');
    await assert.rejects(store.voidEntry(a, (await store.listEntries(a, { source: 'closing' }))[0]!.id, '2027-05-20T00:00:00Z'), /閉じ|締め/);
    assert.equal(await store.deleteAsset(b, x.id), false);
  } finally {
    for (const t of [a, b]) await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
  }
});
