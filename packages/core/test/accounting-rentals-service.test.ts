/**
 * @file 「不動産」の窓口の単体テスト（仕様書 第61.22.5節）。使える人・物件と契約書・仕訳の見分けと覚え・家賃の入金の分け方・締めた月・秘書の道具と、データベースの行ごとの決まり。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresAccountingStore } from '../src/index.js';
import { parseLease } from '../src/accounting/rentals-ai.js';
import { ACCOUNTING_TOOLS } from '../src/accounting/tools.js';
import { dbTest } from './db.js';
import { bankOf, brief, live, ok, PNG, put, setup, who, type S } from './accounting-setup.js';

const acc = who('acc');
const refused = (r: object): string => String((r as { error?: string }).error ?? '');
/** 事業をしながら物件を貸す人の会社。「工務店」はアパートの分、「電力」は分からない、ほかは事業の分。 */
const sole = (o: Parameters<typeof setup>[0] = {}) => setup({
  form: 'sole', start: '2026-01', settings: { taxpayer: 'exempt', taxRule: null }, rental: (p) => (p.includes('工務店') ? 'R1' : p.includes('電力') ? null : 'business'), guess: (t) => ({ account: t.includes('工務店') ? 'repair' : t.includes('電力') ? 'utilities' : t.includes('ヤマダ') ? 'misc-income' : 'misc', party: t }), ...o,
});
const HOUSE = { kind: 'apartment', name: '架空荘', address: '東京都架空区架空町 1-2-3', count: 4, leases: [{ id: 'l1', tenant: '山田 太郎', room: '101', use: 'home', from: '2026-04', rents: [{ from: '2026-04', amount: 70_000 }], keyMoney: 70_000, deposit: 140_000 }] };
const markOf = async (s: S, party: string) => { const e = (await live(s)).find((x) => x.party.includes(party))!; return ok(await s.service.entry(acc, e.id)).rental; };
const view = async (s: S) => ok(await s.service.rentals.view(acc, 2026)).rentals;
const tool = (s: S, name: string, args: object = {}, userId = 'acc') => ACCOUNTING_TOOLS.find((t) => t.name === name)!.invoke(args as never, {
  tenantId: 't1', userId, accounting: { service: s.service }, repo: { getFile: async () => ({ id: 'f', ownerUserId: userId, kind: 'png', mime: 'image/png', name: 'a.png' }) }, files: { get: async () => PNG },
} as never) as Promise<Record<string, any>>;

test('使えるのは、個人事業の会社の経理の担当だけ。物件が無ければ、仕訳にも数字にも何も出さない', async () => {
  const s = sole();
  for (const id of ['ceo', 'staff', 'boss']) {
    for (const r of [s.service.rentals.view(who(id)), s.service.rentals.save(who(id), HOUSE), s.service.rentals.remove(who(id), 'x'), s.service.rentals.readContract(who(id), { bytes: PNG, mimeType: 'image/png' }), s.service.rentals.mark(who(id), 'x', { target: '' }), s.service.rentals.assign(who(id), { party: 'x', target: '' }), s.service.rentals.forget(who(id), 'x')]) assert.ok(refused(await r), id);
    for (const name of ['accounting.rentals', 'accounting.set_rental', 'accounting.set_tenant', 'accounting.add_lease', 'accounting.mark_rental']) assert.equal((await tool(s, name, { name: 'x', kind: 'house', party: 'x', target: '事業', fileId: 'f', rental: '', change: 'leave', tenant: '', month: '2026-04' }, id))['available'], false, `${id} ${name}`);
  }
  const e = ok(await s.service.addEntry(acc, { date: '2026-05-01', direction: 'out', accountId: 'repair', amount: 1000, tax: 'none', party: '架空工務店' })).entry;
  assert.equal(ok(await s.service.entry(acc, e.id)).rental, null);
  assert.deepEqual(ok(await s.service.overview(acc)).rentals, { count: 0, loose: 0 });
  assert.equal(ok(await s.service.overview(who('ceo'))).rentals, null);
  const corp = setup();
  assert.match(refused(await corp.service.rentals.view(acc)), /個人事業/);
  assert.equal(ok(await corp.service.overview(acc)).rentals, null);
});

test('物件を足すと、借りている人からの入金は家賃に、物件の支払いは物件の分になる。分からないものだけを聞き、決めると次から同じになる', async () => {
  const s = sole();
  const b = await bankOf(s);
  await put(s, b.id, [
    ['2026/03/28', '山田 太郎', '', '280000', '1280000'], ['2026/04/28', '山田 太郎', '', '70000', '1350000'], ['2026/05/10', '架空工務店', '30000', '', '1320000'], ['2026/05/11', '架空電力', '12000', '', '1308000'], ['2026/05/12', '架空商店', '5000', '', '1303000'],
  ]);
  const r = ok(await s.service.rentals.save(acc, HOUSE));
  assert.ok(r.marked >= 4, String(r.marked));
  assert.match((await view(s)).property!.notes.join(), /不動産だけの人として作りました。事業の分とみられる支払い 1 件/);
  assert.equal(ok(await s.service.overview(acc)).rentals!.loose, 0, '不動産だけの人には聞かない');
  ok(await s.service.addEntry(acc, { date: '2026-05-20', direction: 'in', accountId: 'sales', amount: 90_000, tax: 'none', party: '架空商店' }));
  const list = await live(s);
  // 始めの入金は、家賃 1 か月・礼金・敷金に分かれる
  assert.match(brief(list.find((e) => e.date === '2026-03-28')!), /-rental-income:70000 -rental-key-money:70000 -deposit-held:140000$/);
  assert.match(brief(list.find((e) => e.date === '2026-04-28')!), /-rental-income:70000/);
  assert.deepEqual([(await markOf(s, '工務店'))!.text, (await markOf(s, '商店'))!.text, (await markOf(s, '電力'))!.target], ['架空荘', '事業の分', null]);
  const v = await view(s);
  assert.deepEqual([v.loose.map((e) => e.party), v.results.map((x) => [x.name, x.revenue, x.costs])], [['架空電力'], [['架空荘', 210_000, 30_000]]]);
  assert.deepEqual(v.gaps.map((g) => [g.tenant, g.expected, g.received]), [['山田 太郎', 560_000, 140_000]]);
  assert.deepEqual(ok(await s.service.overview(acc)).rentals, { count: 1, loose: 1 });
  // 30% だけ物件の分と決めて覚える
  const power = list.find((e) => e.party === '架空電力')!;
  assert.match(ok(await s.service.rentals.mark(acc, power.id, { target: r.rental.id, pct: 30 })).text, /架空荘 30%/);
  await put(s, b.id, [['2026/06/11', '架空電力', '10000', '', '1293000']]);
  const next = await markOf(s, '電力');
  assert.ok(next);
  const after = await view(s);
  assert.equal(after.loose.length, 0);
  assert.equal(after.results[0]!.costs, 30_000 + 3_600 + 3_000);
  assert.match(refused(await s.service.rentals.mark(acc, list.find((e) => e.date === '2026-04-28')!.id, { target: '' })), /いつも不動産の分/);
  assert.match(refused(await s.service.rentals.mark(acc, power.id, { target: r.rental.id, pct: 0 })), /1 から 100/);
  assert.equal(ok(await s.service.rentals.forget(acc, after.rules[0]!.key)).ok, true);
});

test('カナの名前の入金: 読みが同じ借りている人を選ばせ、家賃の科目に直す。科目が決まらなかった入金も同じ。管理会社がまとめて振り込んだ家賃があれば、足りないとは言わない', async () => {
  const s = sole({ rental: (p) => (/ヤマダ|ﾔﾏﾀﾞ/.test(p) ? 'T1' : p.includes('カンリ') ? 'R1' : p.includes('ナゾ') ? null : 'business'), guess: (t) => ({ account: t.includes('カンリ') ? 'rental-income' : t.includes('ナゾ') || t.includes('ヤマダ') ? null : 'sales', party: t }) });
  ok(await s.service.rentals.save(acc, { ...HOUSE, leases: [...HOUSE.leases, { id: 'l2', tenant: '佐藤 花子', room: '102', use: 'home', from: '2026-04', rents: [{ from: '2026-04', amount: 60_000 }] }] }));
  const b = await bankOf(s);
  await put(s, b.id, [['2026/04/28', 'ヤマダ タロウ', '', '70000', '1000000'], ['2026/05/28', 'ヤマダ タロウ', '', '70000', '1070000'], ['2026/05/29', 'ナゾノ ヒト', '', '5000', '1075000'], ['2026/05/30', 'カンリ（カ', '', '480000', '1555000'], ['2026/05/31', '架空商店', '', '9000', '1564000']]);
  const list = await live(s);
  for (const e of list.filter((x) => /ヤマダ/.test(x.party))) assert.match(brief(e), /-rental-income:70000$/);
  assert.deepEqual([(await markOf(s, 'ヤマダ'))!.text, (await markOf(s, 'カンリ'))!.target !== ''], ['架空荘（山田 太郎）', true]);
  assert.ok(s.prompts.some((p) => p.includes('T1=山田 太郎（R1・101）')));
  const asked = s.prompts.filter((p) => p.includes('貸している物件: ')).length;
  await s.service.sync('t1');
  assert.equal(s.prompts.filter((p) => p.includes('貸している物件: ')).length, asked, '分からなかった入金を、取り込みのたびに尋ねない');
  const v = await view(s);
  assert.deepEqual(v.gaps.map((g) => g.tenant), [], 'だれの分か決まっていない家賃がある');
  assert.equal(v.loose.length, 0);
});

test('後から借りている人を足すと、前に推論が「事業の分」とした入金を見直す。人が決めたものは変えない', async () => {
  const s = sole({ rental: (p) => (p.includes('ヤマダ') ? 'T1' : 'business'), guess: (t) => ({ account: 'sales', party: t }) });
  const b = await bankOf(s);
  const r = ok(await s.service.rentals.save(acc, { ...HOUSE, leases: [] })).rental;
  await put(s, b.id, [['2026/04/28', 'ヤマダ タロウ', '', '70000', '1000000'], ['2026/05/28', '架空商店', '', '9000', '1009000']]);
  const shop = (await live(s)).find((e) => e.party === '架空商店')!;
  ok(await s.service.rentals.mark(acc, shop.id, { target: r.id, remember: false }));
  assert.equal((await markOf(s, 'ヤマダ'))!.target, '');
  ok(await s.service.rentals.save(acc, { id: r.id, leases: HOUSE.leases }));
  assert.equal((await markOf(s, 'ヤマダ'))!.text, '架空荘（山田 太郎）');
  assert.match(brief((await live(s)).find((e) => /ヤマダ/.test(e.party))!), /-rental-income:70000$/);
  assert.deepEqual([(await markOf(s, '架空商店'))!.target, (await markOf(s, '架空商店'))!.by], [r.id, '人が決めた']);
});

test('年の初めで事業の売上がまだ無くても、前の年に売上があれば、不動産だけの人とはみない', async () => {
  const s = sole({ start: '2025-01' });
  ok(await s.service.addEntry(acc, { date: '2025-05-20', direction: 'in', accountId: 'sales', amount: 90_000, tax: 'none', party: '架空商店' }));
  ok(await s.service.addEntry(acc, { date: '2026-01-12', direction: 'out', accountId: 'misc', amount: 5_000, tax: 'none', party: '架空商店' }));
  ok(await s.service.rentals.save(acc, HOUSE));
  assert.equal((await view(s)).property, null);
  ok(await s.service.sole.answer(acc, 2026, { rentalOnly: 'only' }));
  assert.equal((await view(s)).property!.income, -5_000);
  // 前の年に決まっていない仕訳が残っていれば、数に入れ、その年を先に開く
  ok(await s.service.addEntry(acc, { date: '2025-09-01', direction: 'out', accountId: 'utilities', amount: 700, tax: 'none', party: '架空電力' }));
  assert.equal(ok(await s.service.overview(acc)).rentals!.loose, 1);
  assert.equal(ok(await s.service.rentals.view(acc)).rentals.year, 2025);
});

test('締めた月: 仕訳の行も、付いている印も変えない。人は印だけを付けられる', async () => {
  const s = sole();
  const b = await bankOf(s);
  await put(s, b.id, [['2026/01/28', '山田 太郎', '', '70000', '1070000'], ['2026/01/29', '架空工務店', '3000', '', '1067000']]);
  const before = (await live(s)).map(brief);
  assert.ok(await s.store.closeMonth('t1', { month: '2026-01', status: 'closed', closedBy: 'acc', closedAt: '2026-02-02T00:00:00Z' } as never, await s.store.fingerprint('t1', '2026-01')));
  const r = ok(await s.service.rentals.save(acc, { ...HOUSE, leases: [{ ...HOUSE.leases[0], from: '2025-04', rents: [{ from: '2025-04', amount: 70_000 }] }] }));
  assert.deepEqual((await live(s)).map(brief), before);
  assert.equal((await markOf(s, '工務店'))!.target, r.rental.id, 'まだ印の無いものには付く');
  const e = (await live(s)).find((x) => x.party.includes('工務店'))!;
  ok(await s.service.rentals.mark(acc, e.id, { target: '', remember: false }));
  await s.service.sync('t1');
  assert.equal((await markOf(s, '工務店'))!.target, '', '人が決めたものは変えない');
});

test('契約書: 物件と借りている人を入れ、同じ所在地なら同じ物件に足す。更新の契約書は、前の家賃を残して直す', async () => {
  const s = sole();
  s.data.read = { lease: true, kind: 'apartment', name: '架空荘', address: '東京都架空区架空町１丁目２番３号', room: '101', use: 'home', area: 25.5, tenant: '山田 太郎', from: '2024-04-01', to: '2026-03-31', rent: 65000, common: 5000, keyMoney: 70000, deposit: 140000 };
  const file = { bytes: PNG, mimeType: 'image/png' };
  const one = ok(await s.service.rentals.readContract(acc, file));
  assert.deepEqual([one.added, one.lease.rents, one.asks.length], [true, [{ from: '2024-04', amount: 70_000 }], 1], one.asks.join());
  s.data.read = { ...s.data.read, name: '', address: '東京都架空区架空町1-2-3', room: '102', tenant: '佐藤 花子' };
  const two = ok(await s.service.rentals.readContract(acc, file));
  assert.deepEqual([two.rental.id, two.rental.leases.length, two.asks], [one.rental.id, 2, []]);
  s.data.read = { ...s.data.read, room: '101', tenant: '山田　太郎', from: '2026-04-01', to: '2028-03-31', rent: 67000, keyMoney: null, deposit: null };
  const again = ok(await s.service.rentals.readContract(acc, file));
  assert.deepEqual([again.added, again.rental.leases.length, again.lease.rents, again.lease.deposit], [false, 2, [{ from: '2024-04', amount: 70_000 }, { from: '2026-04', amount: 72_000 }], 140_000]);
  s.data.read = { lease: false };
  assert.match(refused(await s.service.rentals.readContract(acc, file)), /読めませんでした/);
});

test('契約書の字: 「2か月分」は家賃から計算し、読めないものは空のまま', () => {
  const read = (o: object) => parseLease(JSON.stringify({ lease: true, kind: 'apartment', rent: '70,000円', common: 5000, ...o }))!;
  for (const two of ['2か月分', '２ヶ月', '賃料の2ヵ月分', '2 カ月分', '2箇月分']) assert.equal(read({ deposit: two }).deposit, 140_000, two);
  assert.deepEqual([read({ keyMoney: '1.5か月分' }).keyMoney, read({ keyMoney: 0 }).keyMoney, read({ keyMoney: null }).keyMoney, read({ deposit: '140,000' }).deposit, read({ rent: null, deposit: '2か月分' }).deposit, read({}).rent], [105_000, 0, null, 140_000, null, 75_000]);
  assert.deepEqual([read({ from: '令和8年4月1日', to: '2028-03' }).from, read({ from: '2026-04-01', to: '2025-03-31' }).to], ['2026-04', null]);
  assert.equal(parseLease('{"lease": false}'), null);
});

test('削除: 帳簿に使っていない物件は消え、使っている物件は「貸すのをやめた」にして残る', async () => {
  const s = sole();
  const empty = ok(await s.service.rentals.save(acc, { kind: 'land', address: '東京都架空区 9' })).rental;
  assert.equal(ok(await s.service.rentals.remove(acc, empty.id)).kept, false);
  ok(await s.service.addEntry(acc, { date: '2026-05-01', direction: 'out', accountId: 'repair', amount: 1000, tax: 'none', party: '架空工務店' }));
  const r = ok(await s.service.rentals.save(acc, HOUSE)).rental;
  assert.equal(ok(await s.service.rentals.remove(acc, r.id)).kept, true);
  assert.deepEqual((await view(s)).rentals.map((x) => [x.id, x.active]), [[r.id, false]]);
  assert.match(refused(await s.service.rentals.remove(acc, 'nope')), /見つかりません/);
});

test('秘書の道具: 物件・借りている人・家賃の変更・退去を話で入れ、相手の支払いを決める。足りなければ何も変えず、聞き返す', async () => {
  const s = sole();
  ok(await s.service.addEntry(acc, { date: '2026-06-01', direction: 'out', accountId: 'utilities', amount: 12_000, tax: 'none', party: '架空電力' }));
  ok(await s.service.addEntry(acc, { date: '2026-06-02', direction: 'in', accountId: 'sales', amount: 90_000, tax: 'none', party: '架空商店' }));
  assert.match((await tool(s, 'accounting.set_tenant', { rental: '', change: 'add', tenant: '山田', month: '2026-04' }))['reason'], /まだありません/);
  const made = await tool(s, 'accounting.set_rental', { name: '架空荘', kind: 'apartment', count: 4 });
  assert.deepEqual([made['available'], made['count'], made['ask'].length, made['path']], [true, 4, 2, '/sole-accounting/rentals']);
  assert.match((await tool(s, 'accounting.set_rental', { name: '架空荘', kind: 'apartment', loan_total: 1000 }))['reason'], /両方/);
  assert.match((await tool(s, 'accounting.set_tenant', { rental: '', change: 'add', tenant: '山田', month: '2026-04' }))['reason'], /月の家賃/);
  await tool(s, 'accounting.set_tenant', { rental: 'アパート', change: 'add', tenant: '山田 太郎', month: '2026-04', rent: 70_000, room: '101' });
  const up = await tool(s, 'accounting.set_tenant', { rental: '架空荘', change: 'rent', tenant: '', room: '101', month: '2026-07', rent: 72_000 });
  assert.deepEqual([up['available'], up['lease'].rent], [true, 72_000], up['reason']);
  const out = await tool(s, 'accounting.set_tenant', { rental: '架空荘', change: 'leave', tenant: '山田さん', month: '2026-09' });
  assert.equal(out['lease'].to, '2026-09');
  assert.match((await tool(s, 'accounting.set_tenant', { rental: '架空荘', change: 'leave', tenant: '鈴木', month: '2026-09' }))['reason'], /見つかりません.*山田/);
  const rows = await tool(s, 'accounting.rentals', { year: 2026 });
  assert.deepEqual([rows['loose_count'], rows['gaps'][0].expected], [1, 70_000 * 3 + 72_000 * 3]);
  assert.match((await tool(s, 'accounting.mark_rental', { party: '架空電力', target: '別荘' }))['reason'], /どの物件/);
  const mark = await tool(s, 'accounting.mark_rental', { party: '架空電力', target: 'アパート', pct: 50 });
  assert.deepEqual([mark['available'], mark['decided'], mark['marked']], [true, '架空荘 50%', 1]);
  assert.ok((await tool(s, 'accounting.mark_rental', { party: '知らない店', target: '事業' }))['candidates'].length > 0);
  assert.equal((await tool(s, 'accounting.rentals', { year: 2026 }))['loose_count'], 0);
  s.data.read = { lease: true, kind: 'parking', address: '東京都架空区 8-8', tenant: '佐藤', from: '2026-05-01', rent: 8000 };
  const read = await tool(s, 'accounting.add_lease', { fileId: 'f' });
  assert.deepEqual([read['available'], read['added'], read['lease'].use], [true, true, '住宅用以外']);
});

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
dbTest('不動産の保存（PostgreSQL）: 人の印は自動で上書きされず、ほかの会社からは見えない', { url: OWNER, migration: 319, ready: (c) => c.query('select 1 from bk_rentals limit 0') }, async () => {
  const owner = new pg.Client({ connectionString: OWNER });
  await owner.connect();
  const store = new PostgresAccountingStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const [t, u] = [`t-bkr-${randomUUID().slice(0, 8)}`, `t-bkq-${randomUUID().slice(0, 8)}`];
  try {
    await owner.query('insert into tenants (id, name, subdomain) values ($1, $1, $1), ($2, $2, $2)', [t, u]);
    const r = { id: 'r1', name: '架空荘', kind: 'apartment' as const, address: '架空町', count: 2, leases: [{ ...HOUSE.leases[0]!, use: 'home' as const, area: null, to: null }], assetIds: [], loan: { total: 10, building: 4 }, active: true, sort: 1 };
    await store.saveRental(t, r, 'acc');
    await store.saveRental(t, { ...r, active: false }, 'acc');
    assert.deepEqual([await store.listRentals(t), await store.listRentals(u)], [[{ ...r, active: false }], []]);
    const tax = { kind: 'none' as const, rate: 0, deduct: 100, verified: true };
    await store.saveAccounts(t, [{ id: 'repair', name: '修繕費', section: 'sga', role: null, tax: 'none', variable: false, active: true, sort: 1 }, { id: 'cash', name: '現金', section: 'current-asset', role: null, tax: 'none', variable: false, active: true, sort: 2 }] as never);
    const e = (await store.addEntry(t, { date: '2026-11-10', party: '架空工務店', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', adjusting: false, lines: [{ side: 'debit', accountId: 'repair', amount: 10, tax, taxAmount: 0, ref: '' }, { side: 'credit', accountId: 'cash', amount: 10, tax, taxAmount: 0, ref: '' }] } as never, 'acc'))!;
    const mark = { entryId: e.id, by: 'ai' as const, target: null, leaseId: '', pct: 100, why: '', updatedBy: 'system' };
    const marks = async () => (await store.listRentalMarks(t, { from: '2026-11-01', to: '2026-11-30' })).map((m) => [m.by, m.target, m.pct]);
    await store.saveRentalMarks(t, [mark]);
    assert.deepEqual(await marks(), [['ai', null, 100]]);
    await store.deleteRentalMarks(t, { undecided: true });
    assert.deepEqual(await marks(), []);
    await store.saveRentalMarks(t, [{ ...mark, by: 'user', target: 'r1', pct: 30 }]);
    await store.saveRentalMarks(t, [{ ...mark, target: '' }]);
    assert.deepEqual([await marks(), await store.listRentalMarks(u), await store.listRentalMarks(t, { from: '2026-12-01' })], [[['user', 'r1', 30]], [], []]);
    const rule = { key: '架空工務店', name: '架空工務店', target: 'r1', leaseId: '', pct: 30 };
    await store.saveRentalRule(t, rule, 'acc');
    assert.deepEqual([await store.listRentalRules(t), await store.listRentalRules(u), await store.deleteRentalRule(u, rule.key), await store.deleteRentalRule(t, rule.key)], [[rule], [], false, true]);
  } finally {
    await owner.query('delete from bk_lines where tenant_id = any($1)', [[t, u]]).catch(() => undefined);
    for (const x of ['bk_rental_rules', 'bk_rental_marks', 'bk_rentals', 'bk_entries', 'bk_accounts']) await owner.query(`delete from ${x} where tenant_id = any($1)`, [[t, u]]).catch(() => undefined);
    await owner.query('delete from tenants where id = any($1)', [[t, u]]).catch(() => undefined);
    await owner.end();
    await (store as unknown as { pool?: { end: () => Promise<void> }; close?: () => Promise<void> }).close?.();
  }
});
