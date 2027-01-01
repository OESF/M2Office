/**
 * @file 個人事業会計の段 1 の単体テスト（仕様書 第61章）。科目の一覧・事業の形態での入り切り・会計の切り替え・
 * 家事按分（計算と月の締めでの仕訳）・報酬から引かれた源泉所得税・年が替わったときの元入金・法人だけの部分を断ること・秘書の道具。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  DEFAULT_BK_ACCOUNTS, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, SOLE_ACCOUNTING_EXTENSION_ID, ACCOUNTING_EXTENSION_ID, bkDefaultAccounts, bkExtensionOf, bkFiscalStartOf,
  type BkEntry, type BkLine, type BkShare, type Notification, type TenantSettings,
} from '@m2office/shared';
import { BUILTIN_TOOLS, AccountingService, MemoryAccountingStore, PostgresAccountingStore, builtinOn, unmetRequirements, type BkUser, type Repository, type ToolContext } from '../src/index.js';
import { trialBalance, totalsOf } from '../src/accounting/calc.js';
import { shareDrafts, shareFor, sharePct, shareProblem } from '../src/accounting/shares.js';
import { line, matchBank, matchedLines, payrollDraft, taxedLine, withheldGap, withholdingOn, type OpenItem, type PayrollTotals } from '../src/accounting/posting.js';
import { soleHints } from '../src/accounting/ai.js';
import { BUILTIN_EXTENSIONS, disabledBuiltinIds } from '../src/extensions/hub.js';
import { dbTest } from './db.js';

/** 2027-01-05（火）10:00（日本時間） */
const NOW = new Date('2027-01-05T01:00:00Z');
const who = (userId: string): BkUser => ({ tenantId: 't1', userId });
const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };
const ACCOUNTS = bkDefaultAccounts('sole');

function setup(o: { form?: 'sole' | 'corporation'; enabled?: boolean } = {}) {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, fiscalYearStartMonth: 4, businessForm: o.form ?? 'sole' },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: o.enabled ?? true, officerUserIds: ['acc'], viewerUserIds: [], startMonth: '2026-12', taxpayer: 'taxable', taxRule: 'general', taxMethod: 'included' },
  };
  const users = ['acc', 'boss'].map((id) => ({ id, email: `${id}@shop.example`, displayName: id, roles: id === 'boss' ? ['admin'] : ['member'], status: 'active' }));
  const notes: Notification[] = [];
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, s: keyof TenantSettings, v: unknown) => { settings = { ...settings, [s]: v }; }, listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS,
    createNotification: async (n: Notification) => { notes.push(n); }, appendAudit: async () => undefined, listUserCompartments: async () => [], listCompartments: async () => [], isCompartmentMember: async () => false,
  } as unknown as Repository;
  const store = new MemoryAccountingStore();
  const service = new AccountingService({
    store, repo, now: () => NOW, files: { put: async () => undefined, get: async () => null, remove: async () => undefined },
    expenses: { listItems: async () => [] } as never, payroll: { listRuns: async () => [], listSlips: async () => [] } as never, employees: { listEmployees: async () => [] } as never,
    sales: { listDocs: async () => [], listOrders: async () => [] }, llmFor: async () => { throw new Error('AI は使わない'); },
  });
  return { service, store, notes, settings: () => settings, set: (s: TenantSettings) => { settings = s; } };
}

test('個人事業の科目: 事業主貸・事業主借・元入金・専従者給与があり、資本金・役員報酬・法人税は無い。年度は 1 月から', () => {
  const ids = new Set(ACCOUNTS.map((a) => a.id));
  for (const id of ['owner-draw', 'owner-loan', 'owner-capital', 'family-salary']) assert.ok(ids.has(id), id);
  for (const id of ['capital', 'officer-pay', 'corporate-tax', 'officer-loan', 'retained']) assert.ok(!ids.has(id), id);
  assert.equal(ACCOUNTS.find((a) => a.role === 'retained')?.name, '元入金');
  assert.equal(ACCOUNTS.find((a) => a.id === 'salary')?.name, '給料賃金');
  assert.equal(new Set(ACCOUNTS.map((a) => a.name)).size, ACCOUNTS.length, '名前は重ならない');
  assert.ok(DEFAULT_BK_ACCOUNTS.some((a) => a.id === 'capital') && !DEFAULT_BK_ACCOUNTS.some((a) => a.id === 'owner-draw'), '法人の一覧は変わらない');
  assert.deepEqual([bkFiscalStartOf('sole', 4), bkFiscalStartOf('corporation', 4)], [1, 4]);
  assert.deepEqual([bkExtensionOf('sole'), bkExtensionOf('corporation')], [SOLE_ACCOUNTING_EXTENSION_ID, ACCOUNTING_EXTENSION_ID]);
});

test('会計と個人事業会計は同じ設定で入り切りし、事業の形態でどちらか一方だけが入る', () => {
  const on = (form: 'sole' | 'corporation') => ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, businessForm: form }, accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true } });
  const corp = BUILTIN_EXTENSIONS.find((b) => b.pkg.manifest.id === ACCOUNTING_EXTENSION_ID)!;
  const sole = BUILTIN_EXTENSIONS.find((b) => b.pkg.manifest.id === SOLE_ACCOUNTING_EXTENSION_ID)!;
  assert.deepEqual([builtinOn(on('sole'), corp), builtinOn(on('sole'), sole), builtinOn(on('corporation'), corp), builtinOn(on('corporation'), sole)], [false, true, true, false]);
  assert.ok(disabledBuiltinIds(on('sole')).includes(ACCOUNTING_EXTENSION_ID));
  assert.ok(!disabledBuiltinIds(on('sole')).includes(SOLE_ACCOUNTING_EXTENSION_ID));
  assert.deepEqual(unmetRequirements({ businesses: [ACCOUNTING_EXTENSION_ID] }, on('sole')), [], '会計の道具を使うクルーは、個人事業会計でも使える');
  assert.deepEqual(sole.section, 'accounting');
  assert.ok(sole.pkg.manifest.name.includes('ベータ版'));
});

test('もう一方の会計に替えられるのは、会計を切っていて、帳簿が空のときだけ。替えると科目をその形態の標準にする', async () => {
  const s = setup({ form: 'corporation', enabled: true });
  assert.match(await s.service.switchForm('t1', 'sole'), /切ってください/);
  s.set({ ...s.settings(), accounting: { ...s.settings().accounting, enabled: false } });
  await s.store.addEntry('t1', { date: '2026-12-10', party: '', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [...line('debit', 'supplies', 1100), ...line('credit', 'cash', 1100)] }, 'acc');
  assert.match(await s.service.switchForm('t1', 'sole'), /帳簿が残っています/);
  const empty = setup({ form: 'corporation', enabled: false });
  await empty.store.saveAccounts('t1', DEFAULT_BK_ACCOUNTS);
  assert.equal(await empty.service.switchForm('t1', 'sole'), '');
  assert.deepEqual(await empty.store.listAccounts('t1'), [], '次に読むときに個人事業の標準を入れる');
  assert.equal(await empty.service.switchForm('t1', 'corporation'), '', '同じ形態なら何もしない');
});

test('按分の割合は根拠の量から計算する。相手の言葉が合う按分を先に、年は決めた年から後に使う', () => {
  assert.deepEqual([sharePct(12, 60), sharePct(400, 1000), sharePct(1, 3), sharePct(5, 0), sharePct(70, 60)], [20, 40, 33, null, null]);
  const base = { label: 'x', basis: 'y', updatedBy: 'acc', updatedAt: '' };
  const shares: BkShare[] = [
    { ...base, id: 'a', accountId: 'utilities', party: '', businessPct: 20, fromYear: 2026 },
    { ...base, id: 'b', accountId: 'utilities', party: '見本ガス', businessPct: 10, fromYear: 2026 },
    { ...base, id: 'c', accountId: 'utilities', party: '', businessPct: 30, fromYear: 2028 },
  ];
  assert.equal(shareFor(shares, 'utilities', '見本電力 12月分', 2027)?.id, 'a');
  assert.equal(shareFor(shares, 'utilities', 'ミホン 見本 ガス', 2027)?.id, 'b', '空白を問わない');
  assert.equal(shareFor(shares, 'utilities', '見本電力', 2028)?.id, 'c');
  assert.equal(shareFor(shares, 'utilities', '見本電力', 2025), null);
  assert.equal(shareFor(shares, 'rent', '大家', 2027), null);
  const p = { accountId: 'utilities', label: '自宅の電気', businessPct: 20, basis: '60 平方メートルのうち 12', fromYear: 2027, party: '' };
  assert.equal(shareProblem(p, ACCOUNTS), '');
  assert.match(shareProblem({ ...p, accountId: 'sales' }, ACCOUNTS), /経費の科目ではない/);
  assert.match(shareProblem({ ...p, basis: ' ' }, ACCOUNTS), /根拠/);
  assert.match(shareProblem({ ...p, businessPct: 120 }, ACCOUNTS), /0 から 100/);
});

test('按分の仕訳: その月の支払いの事業でない分を、借方 事業主貸・貸方 もとの科目にし、消費税も同じ割合で戻す', () => {
  const e = (date: string, lines: BkLine[], source = 'bank', party = '見本電力'): BkEntry => ({ id: randomUUID(), no: 1, date, party, memo: '', source, sourceId: '', decided: 'record', reason: '', adjusting: false, voucherId: null, reviewedAt: null, voidedAt: null, createdBy: 'acc', createdAt: '', updatedAt: '', lines } as BkEntry);
  const tax = { kind: 'purchase' as const, rate: 10, deduct: 100, verified: true };
  const entries = [
    e('2027-01-10', [...taxedLine('debit', 'utilities', 11_000, tax), ...line('credit', 'cash', 11_000)]),
    e('2027-01-20', [...taxedLine('debit', 'utilities', 5_500, tax), ...line('credit', 'cash', 5_500)]),
    // 返ってきた分（貸方）は引く
    e('2027-01-25', [...line('debit', 'cash', 1_100), ...taxedLine('credit', 'utilities', 1_100, tax)]),
    // 前の月と、按分の仕訳そのものは数えない
    e('2026-12-28', [...taxedLine('debit', 'utilities', 99_000, tax), ...line('credit', 'cash', 99_000)]),
    e('2027-01-31', [...line('debit', 'owner-draw', 777), ...line('credit', 'utilities', 777)], 'share'),
  ];
  const share: BkShare = { id: 's1', accountId: 'utilities', party: '', label: '自宅の電気', businessPct: 30, basis: '6 部屋のうち 2 部屋弱', fromYear: 2027, updatedBy: 'acc', updatedAt: '' };
  const [d, ...rest] = shareDrafts('2027-01', entries, [share], 'owner-draw');
  assert.equal(rest.length, 0);
  assert.equal(d!.source, 'share');
  assert.equal(d!.date, '2027-01-31');
  assert.equal(d!.sourceId, 'share:2027-01:s1');
  const credit = d!.lines.filter((l) => l.side === 'credit');
  assert.equal(credit.reduce((n, l) => n + l.amount, 0), Math.floor(15_400 * 70 / 100), '暮らしの分は 70%');
  assert.equal(credit[0]!.taxAmount, Math.floor(1_400 * 70 / 100), '消費税の分も 70% を戻す');
  assert.equal(credit[0]!.tax.kind, 'purchase');
  assert.deepEqual(d!.lines.filter((l) => l.side === 'debit').map((l) => [l.accountId, l.amount]), [['owner-draw', 10_780]]);
  assert.deepEqual(shareDrafts('2027-01', entries, [{ ...share, businessPct: 100 }], 'owner-draw'), [], '全部が事業なら作らない');
  assert.deepEqual(shareDrafts('2027-02', entries, [share], 'owner-draw'), [], '支払いの無い月は作らない');
});

test('月の締めで按分の仕訳を作り、締め直しのたびに今の按分に合わせる。法人の会社では按分を決められない', async () => {
  const s = setup();
  const me = who('acc');
  ok(await s.service.saveOpening(me, [{ accountId: 'cash', amount: 500_000 }, { accountId: 'owner-capital', amount: 500_000 }]));
  ok(await s.service.addEntry(me, { date: '2026-12-10', direction: 'out', accountId: 'utilities', amount: 20_000, tax: 'standard', party: '見本電力' }));
  ok(await s.service.addEntry(me, { date: '2026-12-11', direction: 'out', accountId: 'rent', amount: 100_000, tax: 'exempt', party: '見本不動産' }));
  const r = ok(await s.service.setShare(me, { accountId: 'utilities', label: '自宅の電気', business: 12, total: 60, basis: '家 60 平方メートルのうち仕事部屋 12 平方メートル', fromYear: 2026 }));
  assert.equal(r.share.businessPct, 20);
  ok(await s.service.setShare(me, { accountId: 'rent', label: '自宅の家賃', businessPct: 20, basis: '家 60 平方メートルのうち仕事部屋 12 平方メートル', fromYear: 2026 }));
  assert.equal(ok(await s.service.shares(me)).shares.length, 2);
  assert.ok('error' in await s.service.setShare(who('boss'), { accountId: 'rent', label: 'x', businessPct: 1, basis: 'x' }), '経理の担当だけ');
  ok(await s.service.close(me, '2026-12'));
  const made = (await s.store.listEntries('t1', { asc: true })).filter((e) => e.source === 'share' && !e.voidedAt);
  assert.deepEqual(made.map((e) => e.lines.find((l) => l.side === 'debit')!.amount).sort((a, b) => a - b), [16_000, 80_000]);
  const t = trialBalance({ accounts: await s.store.listAccounts('t1'), totals: totalsOf(await s.store.listEntries('t1', {})), settings: { taxpayer: 'taxable', taxMethod: 'included', fiscalStartMonth: 1 } }, '2026-12', '2026-12');
  const at = (id: string) => t.rows.find((x) => x.accountId === id)?.closing ?? 0;
  assert.deepEqual([at('utilities'), at('rent'), at('owner-draw')], [4_000, 20_000, 96_000], '経費に残るのは事業の分だけ');

  const corp = setup({ form: 'corporation' });
  assert.match(String((await corp.service.setShare(me, { accountId: 'rent', label: 'x', businessPct: 1, basis: 'x' }) as { error: string }).error), /個人事業/);
});

test('報酬から源泉所得税を引かれた入金は、請求額に当て、引かれた額を事業主貸にする（個人事業だけ）', () => {
  assert.deepEqual([withholdingOn(100_000), withholdingOn(1_000_000), withholdingOn(1_500_000), withholdingOn(0)], [10_210, 102_100, 204_200, 0]);
  // 消費税を分けて書いた請求書（税抜 10 万円・税込 11 万円）は、税抜の額から引かれる
  assert.equal(withheldGap(110_000, 110_000 - 10_210), 10_210);
  assert.equal(withheldGap(110_000, 110_000 - 11_231), 11_231, '税込の額から引かれても合う');
  assert.equal(withheldGap(110_000, 100_000), null, '源泉の額でない差は当てない');
  const open: OpenItem[] = [{ ref: 'invoice:a', accountId: 'receivable', amount: 110_000, party: '株式会社見本出版', date: '2026-12-10' }];
  const row = { amount: 110_000 - 10_210, description: 'カ）ミホンシユツパン 株式会社見本出版' };
  const corp = matchBank(row, open);
  assert.ok(corp.kind === 'matched' && corp.part && corp.withheld === undefined, '法人の帳簿では源泉と見ず、一部の入金として残りを追う');
  const m = matchBank(row, open, { withholding: true });
  assert.equal(m.kind, 'matched');
  if (m.kind !== 'matched') return;
  assert.equal(m.withheld, 10_210);
  const lines = matchedLines(row, 'bank-1', m, ACCOUNTS);
  assert.deepEqual(lines.map((l) => [l.side, l.accountId, l.amount]), [['debit', 'bank-1', 99_790], ['credit', 'receivable', 110_000], ['debit', 'owner-draw', 10_210]]);
  assert.equal(matchBank({ ...row, description: '別の会社' }, open, { withholding: true }).kind, 'none', '名前が合わなければ当てない');
});

test('給与の取り込み: 個人事業では、家族の従業員の分を専従者給与にする（法人は役員の報酬）', () => {
  const t: PayrollTotals = { runId: 'r1', kind: 'monthly', payMonth: '2027-01', payDate: '2027-01-25', periodEnd: '2027-01-31', people: 2, salary: 150_000, officer: 80_000, commute: 0, social: 0, labor: 0, tax: 3_000, resident: 0, other: 0, refund: 0, expenses: 0, net: 227_000 };
  const sole = payrollDraft(t, [], ACCOUNTS, false)!;
  assert.deepEqual(sole.lines.filter((l) => l.side === 'debit').map((l) => [l.accountId, l.amount]), [['salary', 150_000], ['family-salary', 80_000]]);
  const corp = payrollDraft(t, [], DEFAULT_BK_ACCOUNTS, false)!;
  assert.ok(corp.lines.some((l) => l.accountId === DEFAULT_BK_ACCOUNTS.find((a) => a.role === 'officer-pay')!.id && l.amount === 80_000));
});

test('年が替わると、前の年までの事業主貸と事業主借は元入金に入る', () => {
  const e = (date: string, lines: BkLine[]): BkEntry => ({ id: randomUUID(), no: 1, date, source: 'manual', adjusting: false, voidedAt: null, lines } as unknown as BkEntry);
  const entries = [
    e('2026-01-01', [...line('debit', 'cash', 1_000_000), ...line('credit', 'owner-capital', 1_000_000)]),
    e('2026-03-10', [...line('debit', 'cash', 2_000_000), ...line('credit', 'sales', 2_000_000)]),
    e('2026-04-10', [...line('debit', 'owner-draw', 600_000), ...line('credit', 'cash', 600_000)]),
    e('2026-05-10', [...line('debit', 'supplies', 50_000), ...line('credit', 'owner-loan', 50_000)]),
  ];
  const settings = { taxpayer: 'exempt' as const, taxMethod: 'included' as const, fiscalStartMonth: 1 };
  const t = trialBalance({ accounts: ACCOUNTS, totals: totalsOf(entries), settings }, '2027-01', '2027-01');
  const opening = (id: string) => t.rows.find((r) => r.accountId === id)?.opening ?? 0;
  assert.deepEqual([opening('owner-draw'), opening('owner-loan')], [0, 0], '新しい年は 0 から');
  // 元入金 = 100 万 + 所得（200 万 − 5 万）+ 事業主借 5 万 − 事業主貸 60 万
  assert.equal(opening('owner-capital'), 1_000_000 + 1_950_000 + 50_000 - 600_000);
  assert.equal(t.debit, t.credit);
});

test('個人事業会計では、法人税の申告を断る。見込みは利益と消費税だけを出す（決算・消費税の申告・期限は使える）', async () => {
  const s = setup();
  const me = who('acc');
  assert.match(String((await s.service.corporate.view(me) as { error?: string }).error), /個人事業/);
  const outlook = await s.service.outlook.view(me);
  assert.ok(!('error' in outlook), '見込みは使える');
  assert.doesNotMatch(JSON.stringify(outlook), /所得税|住民税|国民健康保険/, '事業主の税は、ここには出ない');
  assert.ok(!('error' in await s.service.closing.view(me, '2026-12')), '決算は使える');
  assert.ok(ok(await s.service.deadlines.view(me)).deadlines.items.every((i) => !['corporate-return', 'corporate-interim', 'officer', 'bonus', 'extend'].includes(i.kind)), '法人だけの期限は出ない');
  const o = ok(await s.service.overview(me));
  assert.deepEqual([o.form, o.fiscalStartMonth], ['sole', 1]);
  assert.equal((await s.service.roles(me))?.form, 'sole');
});

test('秘書の道具: 按分を決め、答えの画面の場所を個人事業会計にする。AI には個人の支払いを事業主貸にするよう伝える', async () => {
  const s = setup();
  const tool = BUILTIN_TOOLS.find((t) => t.name === 'accounting.share')!;
  assert.equal(tool.risk, 'write-internal');
  const ctx = { tenantId: 't1', userId: 'acc', accounting: { service: s.service } } as unknown as ToolContext;
  const r = await tool.invoke({ account: '水道光熱費', label: '自宅の電気', business: 1, total: 4, basis: '4 部屋のうち 1 部屋を仕事に使う' }, ctx) as { available: boolean; business_pct: number; path: string };
  assert.deepEqual([r.available, r.business_pct, r.path], [true, 25, '/sole-accounting/shares']);
  const miss = await tool.invoke({ account: '売上高', label: 'x', basis: 'x', business_pct: 10 }, ctx) as { available: boolean; candidates?: unknown[] };
  assert.equal(miss.available, false);
  assert.ok((miss.candidates?.length ?? 0) > 0);
  const numbers = BUILTIN_TOOLS.find((t) => t.name === 'accounting.numbers')!;
  const n = await numbers.invoke({}, ctx) as { path?: string };
  if (n.path) assert.ok(n.path.startsWith('/sole-accounting'), n.path);
  assert.ok(soleHints(ACCOUNTS).some((h) => h.includes('owner-draw') && h.includes('国民健康保険')));
  assert.deepEqual(soleHints(DEFAULT_BK_ACCOUNTS), [], '法人の帳簿には添えない');
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 按分は同じ科目・相手・年なら置き換え、按分の仕訳を入れられ、ほかの会社からは見えない', { url: OWNER, migration: 262, ready: (c) => c.query('select 1 from bk_shares limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [a, b] = [`t-bks-${randomUUID().slice(0, 8)}`, `t-bks-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP);
  try {
    for (const t of [a, b]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    await store.saveAccounts(a, ACCOUNTS);
    const x: BkShare = { id: randomUUID(), accountId: 'utilities', party: '', label: '自宅の電気', businessPct: 20, basis: '60 のうち 12', fromYear: 2026, updatedBy: 'acc', updatedAt: '2027-01-05T01:00:00.000Z' };
    await store.saveShare(a, x);
    await store.saveShare(a, { ...x, id: randomUUID(), businessPct: 25 });
    assert.deepEqual((await store.listShares(a)).map((y) => y.businessPct), [25], '同じ科目・相手・年は 1 つ');
    assert.deepEqual(await store.listShares(b), []);
    assert.ok((await store.usedAccounts(a)).has('utilities'));
    const e = await store.addEntry(a, { date: '2026-12-31', party: '', memo: '按分', source: 'share', sourceId: 'share:2026-12:x', decided: 'record', reason: '', lines: [...line('debit', 'owner-draw', 100), ...line('credit', 'utilities', 100)] }, 'system');
    assert.equal(e?.source, 'share');
    assert.ok(await store.deleteShare(a, (await store.listShares(a))[0]!.id));
    assert.equal(await store.deleteShare(b, x.id), false);
  } finally {
    for (const t of [a, b]) await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
  }
});
