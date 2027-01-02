/**
 * @file 会計の「部門」の単体テスト（仕様書 第58.31.6節）。部門と共通の合計が会社の額と同じこと・決め方・覚え・締めた月・給与の人数・書き出し。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_BK_ACCOUNTS, type BkBudget, type BkUnitResult } from '@m2office/shared';
import { PostgresAccountingStore } from '../src/index.js';
import { monthResults } from '../src/accounting/calc.js';
import { unitNames } from '../src/accounting/export.js';
import { ACCOUNTING_TOOLS } from '../src/accounting/tools.js';
import { accountNamed, accountsNear } from '../src/accounting/named.js';
import { payrollParts, splitAmount } from '../src/accounting/units.js';
import { dbTest } from './db.js';
import { bankOf, invoice, live, ok, put, setup, who, type S } from './accounting-setup.js';

const acc = who('acc');
const TAX = 'standard';
const unit = async (s: S, name: string, over: object = {}) => ok(await s.service.units.save(acc, { name, ...over })).unit;
const result = async (s: S, from = '2026-11', to = '2026-11', by = acc): Promise<BkUnitResult> => ok(await s.service.units.result(by, from, to)).result!;
const close = async (s: S, month: string) => assert.ok(await s.store.closeMonth('t1', { month, status: 'closed', closedBy: 'acc', closedAt: '2026-12-02T00:00:00Z' } as never, await s.store.fingerprint('t1', month)));
const spend = async (s: S, date: string, accountId: string, amount: number, party: string) => ok(await s.service.addEntry(acc, { date, direction: 'out', accountId, amount, tax: TAX, party })).entry;
/** 部門と共通の合計が、会社の月の数字と 1 円まで同じか。 */
async function same(s: S, r: BkUnitResult) {
  const entries = (await live(s)).filter((e) => e.date.slice(0, 7) >= r.from && e.date.slice(0, 7) <= r.to);
  const totals = await s.store.monthTotals('t1', `${r.to}-31`);
  const months = [...new Set(entries.map((e) => e.date.slice(0, 7)))].sort();
  const list = monthResults({ accounts: await s.store.listAccounts('t1'), totals, settings: { taxpayer: s.settings().accounting.taxpayer, taxMethod: s.settings().accounting.taxMethod, fiscalStartMonth: 4 } }, months, new Set(), new Set());
  assert.deepEqual([r.total.sales, r.total.profit], [list.reduce((n, m) => n + m.sales, 0), list.reduce((n, m) => n + m.profit, 0)]);
  for (const k of ['sales', 'costs', 'profit'] as const) assert.equal(r[k].reduce((n, x) => n + x, 0), r.total[k], k);
  for (const row of r.rows) assert.equal(row.amounts.reduce((n, x) => n + x, 0), row.total, row.name);
}

test('割合で分けた額の合計は、いつももとの額と同じ', () => {
  for (const [n, w] of [[100, [1, 1, 1]], [-100, [1, 2]], [1, [6, 4]], [9_007_199_254_740_991, [3, 3, 1]], [10, [0, 0]]] as [number, number[]][]) assert.equal(splitAmount(n, w).reduce((a, b) => a + b, 0), n);
  assert.deepEqual(splitAmount(100_000, [6, 4]), [60_000, 40_000]);
});

test('使っていない会社には何も出さない。足すと、担当した人の所属・口座・覚えから決まり、分からないものは共通に残る', async () => {
  for (const taxMethod of ['included', 'excluded'] as const) {
    const s = setup({ settings: { taxMethod } });
    s.data.people = [{ id: 'e1', userId: 'staff', category: 'regular', status: 'active', department: '駅前店 ホール' }, { id: 'e2', userId: 'boss', category: 'regular', status: 'active', department: '本店' }];
    const b = await bankOf(s);
    s.docs.push(invoice('a', { createdBy: 'staff' } as never), invoice('b', { createdBy: 'staff', orderId: 'o1', party: { name: 'ベータ商事' } } as never), invoice('c', { createdBy: 'ceo', party: { name: '株式会社ガンマ' } } as never));
    s.data.orders = [{ id: 'o1', createdBy: 'boss', party: { name: 'ベータ商事' }, total: 0, dueOn: null, cancelled: false }];
    await s.service.sync('t1');
    assert.equal(ok(await s.service.units.result(acc, '2026-11', '2026-11')).result, null);
    assert.equal(ok(await s.service.entry(acc, (await live(s))[0]!.id)).units, null);
    const [main, station] = [await unit(s, '本店'), await unit(s, '駅前店', { departments: ['駅前店　ホール'], bankIds: [b.id] })];
    await put(s, b.id, [['2026/11/20', '電気', '10001', '', '99000']]);
    const rent = await spend(s, '2026-11-10', 'rent', 100_001, '見本不動産');
    const r = await result(s);
    assert.deepEqual(r.units.map((u) => u.name), ['本店', '駅前店', '共通']);
    const net = taxMethod === 'included' ? 110_000 : 100_000;
    assert.deepEqual(r.sales, [net, net, net], '受注を作った人・請求書を作った人・だれの所属にも無い人');
    await same(s, r);
    // 家賃を 6 対 4 で分けて覚える
    const m = ok(await s.service.units.mark(acc, rent.id, { shares: [{ unit: main.id, weight: 6 }, { unit: station.id, weight: 4 }] }));
    assert.equal(m.text, '本店 6・駅前店 4');
    const next = await spend(s, '2026-11-25', 'rent', 50_000, '見本不動産');
    const q = await result(s);
    await same(s, q);
    const row = q.rows.find((x) => x.accountId === 'rent')!;
    assert.equal(row.amounts[2], 0);
    assert.ok(Math.abs(row.amounts[0]! / row.total - 0.6) < 0.001);
    assert.equal(ok(await s.service.entry(acc, next.id)).units!.by, '相手の覚え');
    assert.equal(s.settings().accounting.taxMethod, taxMethod);
  }
});

test('人が付けた部門は、覚えや取り込みで変わらない。行ごとに付けられ、行の並びが変わると共通に戻る', async () => {
  const s = setup();
  const [main, station] = [await unit(s, '本店'), await unit(s, '駅前店')];
  const e = await spend(s, '2026-11-10', 'rent', 100_000, '見本不動産');
  ok(await s.service.units.mark(acc, e.id, { shares: [], remember: false }));
  ok(await s.service.units.assign(acc, { party: '見本不動産', shares: [{ unit: main.id, weight: 1 }] }));
  assert.equal(ok(await s.service.entry(acc, e.id)).units!.text, '共通', '人が共通と決めた');
  assert.equal((await result(s)).loose, 0);
  const slip = ok(await s.service.addEntry(acc, { date: '2026-11-12', party: '見本文具', lines: [{ side: 'debit', accountId: 'supplies', amount: 3_000, tax: TAX }, { side: 'debit', accountId: 'books', amount: 2_000, tax: TAX }, { side: 'credit', accountId: 'cash', amount: 5_000 }], units: [main.id, station.id, ''] })).entry;
  const r = await result(s);
  assert.deepEqual(r.rows.map((x) => [x.name, x.amounts]), [...r.rows.map((x) => [x.name, x.accountId === 'rent' ? [0, 0, 100_000] : x.accountId === 'supplies' ? [3_000, 0, 0] : [0, 2_000, 0]])]);
  // 額だけを直しても部門は残り、行を入れ替えると共通に戻って「部門の無いもの」に数える
  ok(await s.service.update(acc, slip.id, { lines: [{ side: 'debit', accountId: 'supplies', amount: 4_000, tax: TAX }, { side: 'debit', accountId: 'books', amount: 2_000, tax: TAX }, { side: 'credit', accountId: 'cash', amount: 6_000 }] }));
  assert.deepEqual((await result(s)).costs.slice(0, 2), [4_000, 2_000]);
  ok(await s.service.update(acc, slip.id, { lines: [{ side: 'debit', accountId: 'supplies', amount: 6_000, tax: TAX }, { side: 'credit', accountId: 'cash', amount: 6_000 }] }));
  const t = await result(s);
  assert.deepEqual([t.costs.slice(0, 2), t.loose], [[0, 0], 1]);
  await same(s, t);
});

test('締めた月の仕訳にも部門だけを後から付けられ、仕訳は変わらず、記録が残る。もう付いているものは後から動かない', async () => {
  const s = setup();
  const e = await spend(s, '2026-11-10', 'rent', 100_000, '見本不動産');
  await close(s, '2026-11');
  const before = [JSON.stringify(await s.store.getEntry('t1', e.id)), await s.store.fingerprint('t1', '2026-11')];
  const [main, station] = [await unit(s, '本店'), await unit(s, '駅前店')];
  assert.ok('error' in await s.service.update(acc, e.id, { accountId: 'misc' }));
  ok(await s.service.units.assign(acc, { account: '地代家賃', shares: [{ unit: main.id, weight: 1 }] }));
  assert.deepEqual((await result(s)).costs, [100_000, 0, 0]);
  ok(await s.service.units.assign(acc, { account: '地代家賃', shares: [{ unit: station.id, weight: 1 }] }));
  assert.deepEqual((await result(s)).costs, [100_000, 0, 0], '締めた月で、もう決まっているもの');
  ok(await s.service.units.mark(acc, e.id, { shares: [{ unit: station.id, weight: 1 }] }));
  assert.deepEqual((await result(s)).costs, [0, 100_000, 0]);
  assert.deepEqual([JSON.stringify(await s.store.getEntry('t1', e.id)), await s.store.fingerprint('t1', '2026-11')], before);
  assert.ok((await s.store.listEvents('t1', e.id)).some((x) => x.action === 'unit_mark' && JSON.stringify(x.detail).includes(main.id)));
  // やめた部門は、使った月には残り、新しくは選べない
  ok(await s.service.units.stop(acc, station.id));
  assert.deepEqual((await result(s)).units.map((u) => u.name), ['本店', '駅前店', '共通']);
  assert.ok('error' in await s.service.units.mark(acc, e.id, { shares: [{ unit: station.id, weight: 1 }] }));
});

test('科目の言い方: 略した名前でも 1 つに決まる。2 つ以上に当てはまれば決めず、似ていないものは選ばない', () => {
  const named = (w: string) => accountNamed(DEFAULT_BK_ACCOUNTS, w)?.name;
  assert.deepEqual(['広告費', '広告宣伝費', '家賃', '光熱費', '支払 手数料', '通信費', '雑費'].map(named), ['広告宣伝費', '広告宣伝費', '地代家賃', '水道光熱費', '支払手数料', '通信費', '雑費']);
  assert.deepEqual(['費', '手当て', '謎の費', '保険代', ''].map(named), [undefined, undefined, undefined, undefined, undefined]);
  const two = [{ name: '広告宣伝費' }, { name: '広告制作費' }];
  assert.equal(accountNamed(two, '広告費'), undefined);
  assert.equal(accountsNear(two, '広告費').length, 2);
});

test('決めるのは経理の担当だけ。見てよい人は損益だけ。言われた名前が 1 つに決まらなければ候補を返す', async () => {
  const s = setup();
  const main = await unit(s, '本店');
  await spend(s, '2026-11-10', 'rent', 100_000, '見本不動産');
  for (const u of ['ceo', 'staff', 'boss', 'hr']) for (const r of [await s.service.units.list(who(u)), await s.service.units.save(who(u), { name: 'x' }), await s.service.units.assign(who(u), { party: '見本不動産', shares: [] })]) assert.ok('error' in r, u);
  assert.ok((await result(s, '2026-11', '2026-11', who('ceo'))).rows.length > 0);
  assert.ok('error' in await s.service.units.result(who('staff'), '2026-11', '2026-11'));
  for (const name of ['', '共通', '本 店', 'あ'.repeat(21)]) assert.ok('error' in await s.service.units.save(acc, { name }), name);
  // 秘書の道具: もうある部門を足そうとしたら何も変えず、分け方の道具を教える
  const use = (name: string, args: object) => ACCOUNTING_TOOLS.find((t) => t.name === name)!.invoke(args as Record<string, unknown>, { ...acc, accounting: { service: s.service } } as never) as Promise<{ available: boolean; reason?: string; shares?: string }>;
  // 新しい部門は足さず、画面の場所を返す。もうある部門には、所属を結べる
  for (const names of [['駅南'], [main.name, '駅南']]) {
    const added = await use('accounting.set_unit', { action: 'add', names }) as { available: boolean; reason?: string; path?: string };
    assert.deepEqual([added.available, added.path], [false, '/accounting/settings']);
    assert.match(added.reason!, /「設定」の「部門ごとに分ける」で足します。いまの部門: 本店。/);
  }
  assert.equal((await use('accounting.set_unit', { action: 'add', names: [main.name], departments: ['厨房'] })).available, true);
  const kept = (await s.service.units.list(acc) as { units: { name: string; active: boolean; departments: string[] }[] }).units.filter((u) => u.active);
  assert.deepEqual(kept.map((u) => [u.name, u.departments]), [[main.name, ['厨房']]]);
  // 割り振っていないことは、数字と一緒に道具が渡す
  const shown = await ACCOUNTING_TOOLS.find((t) => t.name === 'accounting.units')!.invoke({ to: '2026-11' }, { ...acc, accounting: { service: s.service } } as never) as { note?: string };
  assert.match(shown.note!, /割り振っていません/);
  const again = await use('accounting.set_unit', { action: 'add', names: [main.name] });
  assert.equal(again.available, false);
  assert.match(again.reason!, /もう部門にあります.*accounting\.mark_unit/);
  assert.equal((await use('accounting.mark_unit', { what: '見本不動産', kind: 'party', shares: [{ unit: main.name, weight: 1 }] })).available, true);
  assert.equal((await use('accounting.mark_unit', { what: '地代家賃', kind: 'account', shares: [{ unit: main.name, weight: 1 }] })).available, true);
  assert.equal((await use('accounting.mark_unit', { what: '広告費', kind: 'account', shares: [{ unit: main.name, weight: 1 }] })).available, true);
  // 2 つ以上に分けるのに割合が無ければ、均等とみなさず、聞き返させる
  const sub = await unit(s, '支店');
  for (const weight of [undefined, null, '']) {
    const open = await use('accounting.mark_unit', { what: '地代家賃', kind: 'account', shares: [{ unit: main.name, weight }, { unit: sub.name, weight }] });
    assert.equal(open.available, false);
    assert.match(open.reason!, /聞き返してください/);
  }
  assert.equal((await use('accounting.mark_unit', { what: '地代家賃', kind: 'account', shares: [{ unit: main.name, weight: 1 }, { unit: sub.name, weight: 1 }] })).available, true);
  const r = await s.service.units.assign(acc, { party: 'どこか', shares: [{ unit: main.id, weight: 1 }] });
  assert.ok('candidates' in r && r.candidates.includes('見本不動産'));
  const q = await s.service.units.assign(acc, { account: '存在しない科目', shares: [{ unit: main.id, weight: 1 }] });
  assert.ok('error' in q);
  assert.ok('error' in await s.service.units.assign(acc, { party: '見本不動産', shares: [{ unit: 'other', weight: 1 }] }));
});

const run = { id: 'r1', kind: 'monthly', status: 'paid', payMonth: '2026-11', payDate: '2026-11-25', periodEnd: '2026-11-30' };
const slip = (employeeId: string, pay: number) => ({ runId: 'r1', employeeId, lines: [{ kind: 'pay', code: 'basic', amount: pay }], net: pay, meta: null });
const person = (id: string, department: string, category = 'regular') => ({ id, userId: null, category, status: 'active', department });

test('給与は 3 人以上の部門の合計だけ。残りが 1〜2 人になるなら、人数の少ない部門から共通に戻す', () => {
  const at = (groups: Record<string, number>, apart: string[] = []) => {
    const slips = Object.entries(groups).flatMap(([u, n]) => Array.from({ length: n }, (_, k) => slip(`${u}-${k}`, 200_000 + k)));
    return payrollParts(run as never, slips as never, new Set(apart), (id) => (id.startsWith('-') ? null : id.split('-')[0]!), 'salary').map((p) => p.unit);
  };
  assert.deepEqual(at({ a: 2, b: 2 }), []);
  assert.deepEqual(at({ a: 3 }), ['a']);
  assert.deepEqual(at({ a: 3, b: 3 }), ['a', 'b']);
  assert.deepEqual(at({ a: 4, b: 2 }), [], '残りの 2 人の額が、引き算で分かる');
  assert.deepEqual(at({ a: 5, b: 3, c: 1 }), ['a'], 'c の 1 人を隠すために、b も共通に戻す');
  assert.deepEqual(at({ a: 5, b: 2, c: 1 }), ['a'], '残りは 3 人');
  assert.deepEqual(at({ a: 3, '': 2 }), []);
  assert.deepEqual(at({ a: 3, b: 1 }, ['b-0']), ['a'], '役員は給与の合計に入っていない');
  assert.deepEqual(payrollParts({ ...run, kind: 'correction' } as never, [slip('a-0', 1), slip('a-1', 1), slip('a-2', 1)] as never, new Set(), () => 'a', 'salary'), []);
});

test('部門の給与は、人事の担当が許したときだけ届き、やめると消える。1 人ずつの額は、どこにも出ない', async () => {
  const s = setup({ settings: { payroll: { linked: true, by: 'hr', at: null } }, hr: true });
  s.data.people = [person('e0', '本店', 'officer'), ...['a', 'b', 'c'].map((x) => person(x, '本店')), ...['d', 'e', 'f'].map((x) => person(x, '駅前店'))];
  s.data.runs = [run];
  s.data.slips = [slip('e0', 600_000), slip('a', 201_111), slip('b', 202_222), slip('c', 203_333), slip('d', 180_001), slip('e', 190_001), slip('f', 200_001)];
  await unit(s, '本店'); await unit(s, '駅前店');
  await s.service.sync('t1');
  const pay = async () => (await result(s)).rows.find((x) => x.accountId === 'salary')!.amounts;
  assert.deepEqual(await pay(), [0, 0, 1_176_669], '許していなければ、すべて共通');
  for (const u of ['acc', 'boss', 'ceo']) assert.ok('error' in await s.service.setPayroll(who(u), { units: true }), u);
  ok(await s.service.setPayroll(who('hr'), { units: true }) as object);
  assert.deepEqual(await pay(), [606_666, 570_003, 0]);
  const r = await result(s);
  assert.deepEqual(r.rows.find((x) => x.accountId === 'officer-pay')!.amounts, [0, 0, 600_000]);
  const all = JSON.stringify([r, await s.store.listUnitMarks('t1'), await s.service.units.facts(await (s.service as unknown as { load: (t: string) => Promise<never> }).load('t1'), '2026-11')]);
  for (const n of ['201111', '202222', '203333', '180001', '190001', '200001', '201,111']) assert.ok(!all.includes(n), n);
  // 1 人が辞めて 2 人になった部門は、開いている月なら共通に戻る。残りが 2 人になるので、もう 1 つの部門も出さない
  s.data.slips = s.data.slips.slice(0, -1);
  await s.service.sync('t1');
  assert.deepEqual((await pay()).slice(0, 2), [0, 0]);
  s.data.slips.push(slip('f', 200_001));
  await s.service.sync('t1');
  ok(await s.service.setPayroll(who('hr'), { units: false }) as object);
  assert.deepEqual((await pay()).slice(0, 2), [0, 0]);
  ok(await s.service.setPayroll(who('hr'), { units: true }) as object);
  ok(await s.service.setPayroll(who('hr'), { linked: false }) as object);
  assert.equal((await s.store.listUnitMarks('t1')).length, 0);
  assert.equal(s.settings().accounting.payroll.units ?? false, false);
});

test('書き出し: 部門の欄に名前が入り、額と消費税の合計は変わらない。長い名前は上限に収め、同じになるなら番号を付ける', async () => {
  const s = setup();
  const [main, station] = [await unit(s, '本店'), await unit(s, '駅前店')];
  const e = await spend(s, '2026-11-10', 'rent', 100_001, '見本不動産');
  const text = async (format: string) => new TextDecoder('shift_jis').decode(ok(await s.service.exportFile(acc, { format, from: '2026-11', to: '2026-11' })).bytes).trim().split('\r\n').map((l) => l.split(','));
  const before = await text('yayoi');
  ok(await s.service.units.mark(acc, e.id, { shares: [{ unit: main.id, weight: 2 }, { unit: station.id, weight: 1 }] }));
  const y = await text('yayoi');
  assert.deepEqual(y.map((r) => [r[6], r[8], r[12]]), [['本店', '66667', ''], ['駅前店', '33334', '']].map((x, n) => (n === 0 ? ['本店', y[0]![8], ''] : ['駅前店', y[1]![8], ''])));
  assert.equal(y.reduce((n, r) => n + Number(r[8]), 0), Number(before[0]![8]));
  const m = (await text('moneyforward')).slice(1);
  assert.deepEqual(m.map((r) => r[4]), ['本店', '駅前店']);
  assert.equal(m.reduce((n, r) => n + Number(r[8]), 0), 100_001);
  assert.ok(ok(await s.service.exportFile(acc, { format: 'yayoi', from: '2026-11', to: '2026-11' })).notes.some((n) => /部門の欄/.test(n)));
  const names = unitNames(new Map([['a', '東京第一営業所の販売の係'], ['b', '東京第一営業所の販売の班'], ['c', 'East, "1"']]), 24);
  assert.deepEqual([...names.values()], ['東京第一営業所の販売の係', '東京第一営業所の販売の班', 'East 1']);
  assert.deepEqual([...unitNames(new Map([['a', '東京第一営業所の販売の係その一'], ['b', '東京第一営業所の販売の係その二']]), 24).values()], ['東京第一営業所の販売の係', '東京第一営業所の販売の2']);
});

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
dbTest('部門と予算の保存（PostgreSQL）: 人の印は自動で上書きされず、決めた予算は変えられず、ほかの会社からは見えない', { url: OWNER, migration: 316, ready: (c) => c.query('select 1 from bk_units limit 0') }, async () => {
  const owner = new pg.Client({ connectionString: OWNER });
  await owner.connect();
  const store = new PostgresAccountingStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const [t, u] = [`t-bku-${randomUUID().slice(0, 8)}`, `t-bkv-${randomUUID().slice(0, 8)}`];
  try {
    await owner.query('insert into tenants (id, name, subdomain) values ($1, $1, $1), ($2, $2, $2)', [t, u]);
    const one = { id: 'u1', name: '本店', departments: ['本店'], bankIds: [], active: true, sort: 1 };
    assert.deepEqual([await store.saveUnit(t, one), await store.saveUnit(t, { ...one, id: 'u2' }), await store.saveUnit(u, one), await store.saveUnit(t, { ...one, active: false })], [true, false, true, true]);
    assert.deepEqual(await store.listUnits(t), [{ ...one, active: false }]);
    const tax = { kind: 'none' as const, rate: 0, deduct: 100, verified: true };
    await store.saveAccounts(t, [{ id: 'rent', name: '地代家賃', section: 'sga', role: null, tax: 'none', variable: false, active: true, sort: 1 }, { id: 'cash', name: '現金', section: 'current-asset', role: null, tax: 'none', variable: false, active: true, sort: 2 }]);
    const e = (await store.addEntry(t, { date: '2026-11-10', party: '大家', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', adjusting: false, lines: [{ side: 'debit', accountId: 'rent', amount: 10, tax, taxAmount: 0, ref: '' }, { side: 'credit', accountId: 'cash', amount: 10, tax, taxAmount: 0, ref: '' }] }, 'u'))!;
    const mark = { entryId: e.id, by: 'party' as const, shares: [{ unit: 'u1', weight: 1 }], rows: null, parts: null, shape: 'x', updatedBy: 'system' };
    const marks = async () => (await store.listUnitMarks(t, { from: '2026-11-01', to: '2026-11-30' })).map((m) => [m.by, m.shares, m.shape]);
    await store.saveUnitMarks(t, [mark]);
    await store.saveUnitMarks(t, [{ ...mark, by: 'user', shares: [{ unit: '', weight: 1 }] }]);
    await store.saveUnitMarks(t, [mark]);
    await store.deleteUnitMarks(t, { entryIds: [e.id] });
    assert.deepEqual(await marks(), [['user', [{ unit: '', weight: 1 }], 'x']]);
    assert.deepEqual([await store.listUnitMarks(u), await store.listUnitMarks(t, { from: '2026-12-01' })], [[], []]);
    await store.deleteUnitMarks(t, { by: 'user' });
    assert.deepEqual(await marks(), []);
    const rule = { key: '大家', name: '大家', shares: [{ unit: 'u1', weight: 6 }] };
    await store.saveUnitRule(t, rule, 'u');
    assert.deepEqual([await store.listUnitRules(t), await store.listUnitRules(u), await store.deleteUnitRule(u, '大家'), await store.deleteUnitRule(t, '大家')], [[rule], [], false, true]);
    const b: BkBudget = { id: 'b1', yearTo: '2027-03', version: 0, base: [{ accountId: 'rent', unit: '', months: Array<number>(12).fill(10) }], changes: [], notes: ['x'], createdBy: 'u', createdAt: '2026-11-01T00:00:00.000Z', decidedBy: null, decidedAt: null, rev: 1 };
    assert.deepEqual([await store.addBudget(t, b), await store.addBudget(t, { ...b, id: 'b2' })], [true, false]);
    assert.deepEqual([await store.updateBudget(t, { ...b, notes: [] }), await store.updateBudget(t, b), await store.updateBudget(u, { ...b, rev: 2 })], [true, false, false]);
    assert.equal(await store.decideBudget(t, b, 'u', '2026-11-02T00:00:00.000Z'), null);
    assert.equal(await store.decideBudget(t, { ...b, rev: 2 }, 'u', '2026-11-02T00:00:00.000Z'), 1);
    assert.deepEqual(await store.listBudgets(t, '2027-03'), [{ ...b, notes: [], version: 1, rev: 3, decidedBy: 'u', decidedAt: '2026-11-02T00:00:00.000Z' }]);
    assert.deepEqual([await store.deleteBudget(t, 'b1'), await store.updateBudget(t, { ...b, rev: 3 }), await store.addBudget(t, { ...b, id: 'b2' }), await store.deleteBudget(t, 'b2'), await store.listBudgets(u)], [false, false, true, true, []]);
  } finally {
    await owner.query('delete from tenants where id = any($1)', [[t, u]]).catch(() => undefined);
    await Promise.allSettled([store.close(), owner.end()]);
  }
});
