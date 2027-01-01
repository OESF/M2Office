/**
 * @file 個人事業会計の段 1 の残りと段 2 の単体テスト（仕様書 第61.7〜61.10節）。確かめの一覧・専従者給与の上限・
 * 減価償却の方法と事業に使う割合・資産を売った損益・消費税の期限・青色申告決算書と収支内訳書の欄・決算の項目。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  BK_SOLE_CLOSING_KINDS, DEFAULT_SOLE_ANSWERS, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, bkDefaultAccounts,
  type BkAsset, type BkAssetYear, type BkEntry, type BkLine, type BkShare, type BkSoleStatementView, type TenantSettings,
} from '@m2office/shared';
import { BUILTIN_TOOLS, AccountingService, MemoryAccountingStore, PostgresAccountingStore, type BkUser, type Repository, type ToolContext } from '../src/index.js';
import { totalsOf, trialBalance } from '../src/accounting/calc.js';
import { assetDrafts, businessPart } from '../src/accounting/closing.js';
import { assetOptions, statutoryMethod } from '../src/accounting/assets.js';
import { line, payrollDraft, type PayrollTotals } from '../src/accounting/posting.js';
import { consumptionDue } from '../src/accounting/returns/service.js';
import { readSole } from '../src/accounting/service.js';
import { soleChecks } from '../src/accounting/sole.js';
import { blueDeduction, soleStatement, soleStatementCsv, whiteFamilyDeduction } from '../src/accounting/sole-statement.js';
import { dbTest } from './db.js';

const ACCOUNTS = bkDefaultAccounts('sole');
const NOW = new Date('2027-01-05T01:00:00Z');
const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };
let no = 0;
const entry = (date: string, party: string, lines: BkLine[], o: Partial<BkEntry> = {}): BkEntry => ({
  id: randomUUID(), no: ++no, date, party, memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', adjusting: false, voucherId: null, reviewedAt: null, voidedAt: null, createdBy: 'acc', createdAt: '', updatedAt: '', lines, ...o,
} as BkEntry);
const share = (o: Partial<BkShare>): BkShare => ({ id: randomUUID(), accountId: 'rent', party: '', label: '自宅', businessPct: 25, basis: '60 平方メートルのうち 15', fromYear: 2026, updatedBy: 'acc', updatedAt: '', ...o });

/** 架空の士業の 1 年（自宅の一部を事務所にし、家族に給与を払う）。 */
function year2026(white = false): BkEntry[] {
  return [
    entry('2025-12-31', '', [...line('debit', 'cash', 500_000), ...line('credit', 'owner-capital', 500_000)], { source: 'opening' }),
    entry('2026-03-10', '架空商事', [...line('debit', 'cash', 3_000_000), ...line('credit', 'sales', 3_000_000)]),
    entry('2026-03-11', '', [...line('debit', 'cash', 10_000), ...line('credit', 'misc-income', 10_000)]),
    entry('2026-04-01', '架空問屋', [...line('debit', 'purchase', 1_000_000), ...line('credit', 'cash', 1_000_000)]),
    entry('2026-04-25', '架空不動産', [...line('debit', 'rent', 1_200_000), ...line('credit', 'cash', 1_200_000)]),
    entry('2026-04-30', '', [...line('debit', 'owner-draw', 900_000), ...line('credit', 'rent', 900_000)], { source: 'share' }),
    entry('2026-05-10', '架空電力', [...line('debit', 'utilities', 100_000), ...line('credit', 'cash', 100_000)]),
    entry('2026-05-11', 'ENEOS 架空店', [...line('debit', 'travel', 50_000), ...line('credit', 'cash', 50_000)]),
    entry('2026-05-12', '架空銀行', [...line('debit', 'fee', 5_000), ...line('credit', 'cash', 5_000)]),
    entry('2026-05-13', '', [...line('debit', 'misc', 3_000), ...line('credit', 'cash', 3_000)]),
    entry('2026-06-25', '', [...line('debit', white ? 'owner-draw' : 'family-salary', 960_000), ...line('credit', 'cash', 960_000)], { source: 'payroll' }),
    entry('2026-12-31', '', [...line('debit', 'inventory', 200_000), ...line('credit', 'closing-stock', 200_000)], { source: 'closing', adjusting: true }),
  ];
}

function statement(white = false, answers = DEFAULT_SOLE_ANSWERS) {
  const entries = year2026(white);
  const books = { accounts: ACCOUNTS, totals: totalsOf(entries), settings: { taxpayer: 'exempt' as const, taxMethod: 'included' as const, fiscalStartMonth: 1 } };
  return soleStatement({
    year: 2026, from: '2026-01', to: '2026-12', filing: white ? 'white' : 'blue', answers, accounts: ACCOUNTS, trial: trialBalance(books, '2026-01', '2026-12', true), totals: books.totals,
    entries: entries.filter((e) => e.source !== 'opening'), assets: [], shares: [share({ party: '架空不動産', businessPct: 25 })], family: white ? [{ name: '架空花子', relation: '妻', monthly: 80_000, bonus: 0 }] : [], banks: new Set(),
  });
}
const f = (v: Omit<BkSoleStatementView, 'ready' | 'left'>, page: number, n: string) => v.pages.find((p) => p.no === page)!.fields.find((x) => x.no === n)?.amount;

test('青色申告決算書: 損益計算書の欄（①〜㊺）を様式の番号で作り、所得は帳簿の 1 年の損益と同じになる', () => {
  const v = statement();
  assert.equal(v.title, '令和 8 年分 青色申告決算書（一般用）');
  assert.deepEqual(v.formIds.length, 4);
  assert.deepEqual(['①', '③', '⑤', '⑥', '⑦'].map((n) => f(v, 1, n)), [3_010_000, 1_000_000, 200_000, 800_000, 2_210_000]);
  // 地代家賃は按分の後（120 万 − 90 万）。支払手数料は空いた欄 ㉕ に名前と一緒に入る
  assert.deepEqual(['⑩', '⑪', '㉓', '㉛'].map((n) => f(v, 1, n)), [100_000, 50_000, 300_000, 3_000]);
  const free = v.pages[0]!.fields.find((x) => x.no === '㉕')!;
  assert.deepEqual([free.label, free.amount], ['支払手数料', 5_000]);
  assert.deepEqual(['㉜', '㉝', '㊳', '㊷', '㊸', '㊹', '㊺'].map((n) => f(v, 1, n)), [458_000, 1_752_000, 960_000, 960_000, 792_000, 650_000, 142_000]);
  assert.equal(v.income, 142_000);
  assert.deepEqual(v.notes, [], '帳簿の損益と合い、どの科目も欄に入る');
});

test('青色申告決算書: 2〜4 ページ（月別の売上・地代家賃の内訳・青色申告特別控除額の計算・貸借対照表）', () => {
  const v = statement();
  const table = (p: number, id: string) => v.pages.find((x) => x.no === p)!.tables.find((t) => t.id === id)!;
  const monthly = table(2, 'monthly');
  assert.equal(monthly.rows.find((r) => r['month'] === '3 月')!['sales'], 3_000_000);
  assert.deepEqual([monthly.total!['sales'], monthly.total!['purchase']], [3_010_000, 1_000_000], '計は ① と ③ に合う');
  const rent = table(2, 'rent');
  assert.deepEqual([rent.rows[0]!['party'], rent.rows[0]!['rent'], rent.rows[0]!['necessary']], ['架空不動産', 1_200_000, 300_000]);
  assert.equal(table(2, 'deduction').rows.find((r) => r['no'] === '⑨')!['amount'], 650_000);
  const bs = table(4, 'balance');
  // 元入金 = 期首の資産 − 期首の負債。期末は 資産 = 負債 + 事業主借 + 元入金 + 控除前の所得
  assert.ok(bs.rows.some((r) => r['debtLabel'] === '元入金' && r['debtOpen'] === 500_000));
  assert.deepEqual([bs.total!['assetClose'], bs.total!['debtClose']], [1_292_000, 1_292_000]);
  assert.ok(bs.rows.some((r) => r['assetLabel'] === '事業主貸' && r['assetClose'] === 900_000 && r['assetOpen'] === null));
  const csv = soleStatementCsv(v);
  assert.ok(csv.startsWith('\uFEFF令和 8 年分 青色申告決算書（一般用）'));
  assert.ok(csv.includes('㊺,所得金額（㊸－㊹）,142000'));
});

test('収支内訳書（白色）: 家族の給与は経費にせず、専従者控除（配偶者 86 万円まで）を引く', () => {
  const v = statement(true);
  assert.equal(v.title, '令和 8 年分 収支内訳書（一般用）');
  assert.deepEqual(['④', '⑨', '⑩', '⑮', '㋩', '㋥', '㋹'].map((n) => f(v, 1, n)), [3_010_000, 800_000, 2_210_000, 300_000, 100_000, 50_000, 3_000]);
  assert.equal(v.pages[0]!.fields.find((x) => x.no === '㋾')!.label, '支払手数料');
  // 控除前 175.2 万 ÷ 2 = 87.6 万 > 86 万 なので 86 万
  assert.deepEqual(['⑱', '⑲', '⑳', '㉑'].map((n) => f(v, 1, n)), [458_000, 1_752_000, 860_000, 892_000]);
  assert.equal(v.deduction.amount, 0, '白色に青色申告特別控除は無い');
  assert.deepEqual(whiteFamilyDeduction(600_000, [{ name: 'a', relation: '子', monthly: 0, bonus: 0 }, { name: 'b', relation: '妻', monthly: 0, bonus: 0 }]).amount, 400_000, '60 万 ÷ 3 = 20 万 を 2 人');
});

test('青色申告特別控除: e-Tax か優良な電子帳簿なら 65 万円、そうでなければ 55 万円。所得まで。令和 9 年分からは 65・75・10 万円', () => {
  assert.equal(blueDeduction(2026, 1_000_000, { etax: true, goodBooks: false }).amount, 650_000);
  assert.equal(blueDeduction(2026, 1_000_000, { etax: false, goodBooks: true }).amount, 650_000);
  assert.equal(blueDeduction(2026, 1_000_000, { etax: false, goodBooks: false }).amount, 550_000);
  assert.equal(blueDeduction(2026, 300_000, { etax: true, goodBooks: false }).amount, 300_000);
  assert.equal(blueDeduction(2026, -10, { etax: true, goodBooks: false }).amount, 0);
  const later = (etax: boolean, goodBooks: boolean) => blueDeduction(2027, 1_000_000, { etax, goodBooks }).amount;
  assert.deepEqual([later(true, false), later(true, true), later(false, false), later(false, true)], [650_000, 750_000, 100_000, 100_000]);
  assert.equal(statement(false, { ...DEFAULT_SOLE_ANSWERS, etax: false }).deduction.amount, 550_000);
});

test('減価償却: 個人事業はすべて定額法がふつう。事業に使う割合の残りは事業主貸、売った損益は事業主借・事業主貸', () => {
  assert.deepEqual([statutoryMethod('equipment'), statutoryMethod('equipment', true), statutoryMethod('vehicle', true), statutoryMethod('land', true)], ['declining', 'straight', 'straight', 'none']);
  const car: BkAsset = {
    id: 'a1', name: '自家用車', kind: 'vehicle', accountId: 'vehicle', entryId: null, bookedAccountId: null, acquiredOn: '2026-01-10', serviceOn: '2026-01-10', cost: 1_200_000, method: 'straight', legalYears: 6, lifeYears: 6, lifeCode: '',
    usedMonths: null, openingMonth: null, openingBook: null, manual: {}, disposal: null, note: '', businessPct: 60, createdAt: '', updatedAt: '',
  };
  const options = assetOptions(car, '2026-12', 1, 3_000_000, true);
  assert.equal(options[0]!.method, 'straight');
  assert.ok(options.some((o) => o.method === 'declining' && /届出をした人/.test(o.note)));
  const y: BkAssetYear = { opening: 0, added: 1_200_000, amount: 200_400, removed: 0, closing: 999_600, months: 12, how: '' };
  const s = { taxpayer: 'exempt' as const, taxMethod: 'included' as const };
  const lines = assetDrafts('2026-12', [{ a: car, y }], new Map(), s, [], { draw: 'owner-draw', loan: 'owner-loan' }).drafts[0]!.lines;
  const amt = (id: string, side: string) => lines.filter((l) => l.accountId === id && l.side === side).reduce((n, l) => n + l.amount, 0);
  assert.deepEqual([amt('depreciation', 'debit'), amt('owner-draw', 'debit'), amt('vehicle', 'credit')], [businessPart(200_400, 60), 200_400 - 120_240, 200_400]);
  assert.equal(businessPart(200_400, 60), 120_240);
  // 法人の会計では割合を使わない
  const corp = assetDrafts('2026-12', [{ a: car, y }], new Map(), s, []).drafts[0]!.lines;
  assert.equal(corp.filter((l) => l.accountId === 'depreciation').reduce((n, l) => n + l.amount, 0), 200_400);
  const sold = { ...car, businessPct: null, disposal: { on: '2026-12-20', kind: 'sale' as const, amount: 1_100_000, accountId: 'cash' } };
  const off = assetDrafts('2026-12', [{ a: sold, y: { ...y, removed: 999_600, closing: 0 } }], new Map(), s, [], { draw: 'owner-draw', loan: 'owner-loan' }).drafts.find((d) => d.sourceId.endsWith(':assets:off'))!.lines;
  assert.ok(!off.some((l) => l.accountId === 'asset-sale-gain' || l.accountId === 'asset-sale-loss'), '売却益・売却損の科目を使わない');
  assert.equal(off.filter((l) => l.accountId === 'owner-loan').reduce((n, l) => n + (l.side === 'credit' ? l.amount : -l.amount), 0), 1_100_000 - 999_600);
});

test('専従者給与: 青色は届け出た額までを専従者給与にし、超えた分を事業主貸にする。白色は全部を事業主貸にする', () => {
  const t: PayrollTotals = { runId: 'r1', kind: 'monthly', payMonth: '2027-01', payDate: '2027-01-25', periodEnd: '2027-01-31', people: 2, salary: 150_000, officer: 120_000, commute: 0, social: 0, labor: 0, tax: 3_000, resident: 0, other: 0, refund: 0, expenses: 0, net: 267_000 };
  const debit = (d: ReturnType<typeof payrollDraft>) => d!.lines.filter((l) => l.side === 'debit').map((l) => [l.accountId, l.amount]);
  assert.deepEqual(debit(payrollDraft(t, [], ACCOUNTS, false, { white: false, cap: 100_000 })), [['salary', 150_000], ['family-salary', 100_000], ['owner-draw', 20_000]]);
  assert.deepEqual(debit(payrollDraft(t, [], ACCOUNTS, false, { white: false, cap: null })), [['salary', 150_000], ['family-salary', 120_000]]);
  assert.deepEqual(debit(payrollDraft(t, [], ACCOUNTS, false, { white: true, cap: 100_000 })), [['salary', 150_000], ['owner-draw', 120_000]]);
});

test('確かめの一覧: 按分の要りそうな支払いと聞くこと・按分の確かめ直し・源泉所得税の相手ごとの合計・払う側の源泉徴収・専従者給与', () => {
  const entries = [
    entry('2025-06-25', '旧大家', [...line('debit', 'rent', 80_000), ...line('credit', 'cash', 80_000)]),
    entry('2026-04-25', '新大家', [...line('debit', 'rent', 90_000), ...line('credit', 'cash', 90_000)]),
    entry('2026-05-10', '架空電力', [...line('debit', 'utilities', 12_000), ...line('credit', 'cash', 12_000)]),
    entry('2026-05-11', 'ENEOS 架空店', [...line('debit', 'travel', 6_000), ...line('credit', 'cash', 6_000)]),
    entry('2026-05-12', '架空文具', [...line('debit', 'supplies', 3_000), ...line('credit', 'cash', 3_000)]),
    // 報酬 11 万円（税込）から 10,210 円を引かれた入金
    entry('2026-06-30', '架空出版', [...line('debit', 'cash', 99_790), ...line('debit', 'owner-draw', 10_210), ...line('credit', 'receivable', 110_000, { ref: 'invoice:1' })], { source: 'bank' }),
    entry('2026-07-25', '', [...line('debit', 'salary', 100_000), ...line('debit', 'family-salary', 100_000), ...line('debit', 'owner-draw', 20_000), ...line('credit', 'salary-payable', 220_000)], { source: 'payroll', memo: '2026 年 7 月支払いの給与（会社の合計）' }),
    entry('2026-08-10', '架空税理士事務所', [...line('debit', 'professional', 55_000), ...line('credit', 'cash', 55_000)]),
  ];
  const k = soleChecks({ year: 2026, accounts: ACCOUNTS, entries, shares: [share({ accountId: 'rent', businessPct: 25, fromYear: 2025, label: '自宅の家賃' })], assets: [], sole: { filing: 'blue', family: [{ name: '架空花子', relation: '妻', monthly: 100_000, bonus: 0 }] } });
  assert.deepEqual(k.hints.map((h) => [h.accountName, h.party, h.topic]), [['水道光熱費', '架空電力', 'utility'], ['旅費交通費', 'ENEOS 架空店', 'car']], '家賃は按分を決めてある。消耗品は聞かない');
  assert.match(k.hints[0]!.question, /仕事に使う部屋の広さ/);
  assert.deepEqual(k.recheck.map((r) => r.label), ['自宅の家賃']);
  assert.match(k.recheck[0]!.reason, /新大家/);
  assert.deepEqual(k.withholding, [{ party: '架空出版', received: 99_790, withheld: 10_210, count: 1 }]);
  const slips = [
    entry('2026-09-10', '架空出版', [...line('debit', 'cash', 89_790), ...line('debit', 'owner-draw', 10_210), ...line('credit', 'sales', 100_000)]),
    entry('2026-09-11', '架空書店', [...line('debit', 'cash', 70_000), ...line('debit', 'owner-draw', 30_000), ...line('credit', 'sales', 100_000)]),
  ];
  assert.deepEqual(soleChecks({ year: 2026, accounts: ACCOUNTS, entries: slips, shares: [], assets: [], sole: { filing: 'blue', family: [] } }).withholding, [{ party: '架空出版', received: 89_790, withheld: 10_210, count: 1 }], '売上の伝票に直接入れた源泉も数え、私用に使った分は数えない');
  assert.deepEqual(k.payer.map((p) => [p.party, p.amount]), [['架空税理士事務所', 55_000]], '給与を払っているので、報酬から源泉徴収が要る');
  assert.deepEqual(k.family, [{ month: '2026-07', paid: 120_000, declared: 100_000, over: 20_000 }]);
  assert.equal(k.familyUndeclared, false);
  const none = soleChecks({ year: 2026, accounts: ACCOUNTS, entries: entries.filter((e) => e.source !== 'payroll'), shares: [], assets: [], sole: { filing: 'blue', family: [] } });
  assert.deepEqual(none.payer, [], '給与を払っていなければ、源泉徴収は要らない');
});

test('設定と期限: 青色か白色かと届け出た額を読み、個人事業の消費税の期限は翌年 3 月 31 日', () => {
  const cur = { filing: 'blue' as const, family: [] };
  assert.deepEqual(readSole({ filing: 'white' }, cur), { filing: 'white', family: [] });
  assert.deepEqual(readSole({ family: [{ name: ' 架空花子 ', relation: '妻', monthly: '100,000', bonus: 0 }] }, cur), { filing: 'blue', family: [{ name: '架空花子', relation: '妻', monthly: 100_000, bonus: 0 }] });
  assert.match(String((readSole({ filing: 'pink' }, cur) as { error: string }).error), /青色/);
  assert.match(String((readSole({ family: [{ name: 'x', monthly: -1 }] }, cur) as { error: string }).error), /0 以上/);
  assert.equal(consumptionDue({ form: 'sole' }, '2026-12', false), '2027-03-31');
  assert.equal(consumptionDue({ form: 'corporation' }, '2026-03', false), '2026-06-01', '法人は 2 か月後（5 月 31 日が日曜）');
});

function setup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, businessForm: 'sole' },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: ['acc'], startMonth: '2026-01', taxpayer: 'exempt', taxRule: null, taxMethod: 'included' },
  };
  const users = [{ id: 'acc', email: 'acc@shop.example', displayName: 'acc', roles: ['member'], status: 'active' }];
  const repo = {
    listUsers: async () => users, findUserById: async () => users[0], getTenantSettings: async () => settings, saveTenantSettings: async (_t: string, s: keyof TenantSettings, v: unknown) => { settings = { ...settings, [s]: v }; },
    listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS, createNotification: async () => undefined, appendAudit: async () => undefined, listUserCompartments: async () => [], listCompartments: async () => [], isCompartmentMember: async () => false,
  } as unknown as Repository;
  const store = new MemoryAccountingStore();
  const service = new AccountingService({
    store, repo, now: () => NOW, files: { put: async () => undefined, get: async () => null, remove: async () => undefined },
    expenses: { listItems: async () => [] } as never, payroll: { listRuns: async () => [], listSlips: async () => [] } as never, employees: { listEmployees: async () => [] } as never,
    sales: { listDocs: async () => [], listOrders: async () => [] }, llmFor: async () => { throw new Error('AI は使わない'); },
  });
  return { service, store, settings: () => settings };
}

test('個人事業の決算と決算書: 項目は 6 つ（役員の報酬・交際費・法人税は無い）。決算書は締めるまで下書き。法人税の申告は断る', async () => {
  const s = setup();
  const me: BkUser = { tenantId: 't1', userId: 'acc' };
  await s.store.saveAccounts('t1', ACCOUNTS);
  for (const e of year2026().filter((x) => x.source !== 'opening' && x.source !== 'closing')) await s.store.addEntry('t1', { date: e.date, party: e.party, memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: e.lines }, 'acc');
  const closing = ok(await s.service.closing.view(me, '2026-12')).closing;
  assert.deepEqual(closing.steps.map((x) => x.kind), BK_SOLE_CLOSING_KINDS);
  const v = ok(await s.service.sole.statement(me, 2026)).statement;
  assert.equal(v.ready, false);
  assert.ok(v.left.some((x) => /12 月までを締めて/.test(x)));
  assert.equal(f(v, 1, '①'), 3_010_000);
  const saved = ok(await s.service.sole.answer(me, 2026, { etax: false, notes: '4 月に事務所を移した' })).statement;
  assert.deepEqual([saved.answers.etax, saved.answers.notes], [false, '4 月に事務所を移した']);
  const file = ok(await s.service.sole.file(me, 2026));
  assert.match(file.name, /青色申告決算書.*_下書き\.csv$/);
  // 控えの PDF: 作成コーナーへ写すときに横に置く紙。中身は PDF の頭で始まる
  const pdf = ok(await s.service.sole.file(me, 2026, 'pdf'));
  assert.match(pdf.name, /青色申告決算書.*_下書き_控え\.pdf$/);
  assert.equal(new TextDecoder().decode(pdf.bytes.slice(0, 5)), '%PDF-');
  assert.match(String((await s.service.sole.file(me, 2026, 'xtx') as { error?: string }).error), /ファイルの形/);
  assert.match(String((await s.service.corporate.view(me) as { error?: string }).error), /個人事業/);
  assert.match(String((await s.service.sole.statement({ tenantId: 't1', userId: 'nobody' }) as { error?: string }).error), /経理の担当/);
  // 設定: 青色か白色かと、届け出た額
  ok(await s.service.updateSettings(me, { sole: { filing: 'white', family: [{ name: '架空花子', relation: '妻', monthly: 80_000 }] } }));
  assert.deepEqual(s.settings().accounting.sole, { filing: 'white', family: [{ name: '架空花子', relation: '妻', monthly: 80_000, bonus: 0 }] });
  assert.equal(ok(await s.service.sole.statement(me, 2026)).statement.title, '令和 8 年分 収支内訳書（一般用）');
});

test('秘書の道具: 確かめの一覧から聞くことを返し、青色か白色かと届け出た額を残す', async () => {
  const s = setup();
  await s.store.saveAccounts('t1', ACCOUNTS);
  await s.store.addEntry('t1', { date: '2026-05-10', party: '架空電力', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [...line('debit', 'utilities', 12_000), ...line('credit', 'cash', 12_000)] }, 'acc');
  const ctx = { tenantId: 't1', userId: 'acc', accounting: { service: s.service } } as unknown as ToolContext;
  const checks = BUILTIN_TOOLS.find((t) => t.name === 'accounting.sole_checks')!;
  assert.equal(checks.risk, 'read');
  const r = await checks.invoke({ year: 2026 }, ctx) as { available: boolean; hints: { account: string; question: string }[]; path: string };
  assert.deepEqual([r.available, r.hints[0]?.account, r.path], [true, '水道光熱費', '/sole-accounting/shares']);
  const set = BUILTIN_TOOLS.find((t) => t.name === 'accounting.sole_settings')!;
  assert.equal(set.risk, 'write-internal');
  const w = await set.invoke({ family: [{ name: '架空花子', relation: '妻', monthly: 100_000, bonus: 200_000 }] }, ctx) as { available: boolean; filing: string };
  assert.deepEqual([w.available, w.filing], [true, '青色申告']);
  assert.equal(s.settings().accounting.sole?.family[0]?.bonus, 200_000);
  const share = BUILTIN_TOOLS.find((t) => t.name === 'accounting.share')!;
  const sh = await share.invoke({ account: '水道光熱費', label: '自宅の電気', business: 1, total: 4, basis: '4 部屋のうち 1 部屋' }, ctx) as { path: string };
  assert.equal(sh.path, '/sole-accounting/shares');
  const after = await checks.invoke({ year: 2026 }, ctx) as { hints: unknown[] };
  assert.deepEqual(after.hints, [], '按分を決めたら聞かない');
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 資産の事業に使う割合と、決算書への答えを残し、ほかの会社からは見えない', { url: OWNER, migration: 263, ready: (c) => c.query('select business_pct from bk_assets limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [a, b] = [`t-bkc-${randomUUID().slice(0, 8)}`, `t-bkc-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP);
  try {
    for (const t of [a, b]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    await store.saveAccounts(a, ACCOUNTS);
    const car: BkAsset = {
      id: randomUUID(), name: '自家用車', kind: 'vehicle', accountId: 'vehicle', entryId: null, bookedAccountId: null, acquiredOn: '2026-01-10', serviceOn: '2026-01-10', cost: 1_200_000, method: 'straight', legalYears: 6, lifeYears: 6, lifeCode: '',
      usedMonths: null, openingMonth: null, openingBook: null, manual: {}, disposal: null, note: '', businessPct: 60, createdAt: '2027-01-05T01:00:00.000Z', updatedAt: '2027-01-05T01:00:00.000Z',
    };
    await store.saveAsset(a, car, 'acc');
    assert.equal((await store.listAssets(a))[0]?.businessPct, 60);
    await store.saveAsset(a, { ...car, businessPct: null }, 'acc');
    assert.equal((await store.listAssets(a))[0]?.businessPct, null);
    assert.deepEqual(await store.listAssets(b), []);
    await store.saveReturn(a, '2026-12', 'sole', { etax: false, goodBooks: false, notes: '4 月に移転' }, 'acc');
    assert.deepEqual(await store.getReturn(a, '2026-12', 'sole'), { etax: false, goodBooks: false, notes: '4 月に移転' });
    assert.equal(await store.getReturn(b, '2026-12', 'sole'), null);
  } finally {
    for (const t of [a, b]) await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
  }
});
