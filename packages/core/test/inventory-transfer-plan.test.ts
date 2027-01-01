/**
 * @file 拠点の間の移動の案（仕様書 第29.25.3節、ADR-0241）の単体テスト。
 *
 * 足りない倉庫へ余っている倉庫から移す数、渡した側が足りなくならないこと、期限までに使い切れないロットの回し先、倉庫のはっきりしない出庫が
 * 多い品目で案を出さないこと、場所を選ばない出庫の倉庫の決め方、「移した」の記録と取り消し、倉庫が 1 つの会社で何も変わらないことを確かめる。
 * 置き場の問い合わせは、メモリと PostgreSQL の両方で同じ答えになることと、ほかの会社の記録が混ざらないことを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type InventoryItemView, type InventorySettings, type Notification, type User } from '@m2office/shared';
import {
  InventoryService, InventoryWatch, MemoryInventoryStore, planTransfers, PostgresInventoryStore, type InventoryStore, type Repository, type TransferItemInput, type TransferStock,
} from '../src/index.js';
import { dbTest } from './db.js';

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const SETTINGS: InventorySettings = {
  ...DEFAULT_TENANT_SETTINGS.inventory, enabled: true, lowDefault: 0, leadDaysDefault: 7, features: { ...DEFAULT_TENANT_SETTINGS.inventory.features, lots: true, units: true },
};
const TODAY = '2027-01-10';
const after = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 倉庫ごとの「4 週の使用」と在庫から、案を出す材料を作る。 */
function input(use: Record<string, number | [number, number]>, stock: [string, number, number?, string?][], item: Partial<InventoryItemView> = {}, extra: Partial<TransferItemInput> = {}): TransferItemInput {
  return {
    item: { id: 'i1', name: '手袋', unit: '箱', packUnit: '', packSize: null, status: 'active', reserved: 0, forecast: null, ...item } as InventoryItemView,
    warehouses: [...new Set([...Object.keys(use), ...stock.map((s) => s[0])])],
    usage: Object.entries(use).map(([warehouse, u]) => ({ warehouse, used: Array.isArray(u) ? u[0] : u, unsure: Array.isArray(u) ? u[1] : 0 })),
    stock: stock.map(([warehouse, qty, life, lot], k): TransferStock => ({
      locationId: warehouse, warehouse, lotId: lot ?? (life === undefined ? null : `L${k}`), lot: lot ?? null, expiresOn: life === undefined ? null : after(life), qty, opened: false,
    })),
    leadDays: 7, skipped: () => false, settings: SETTINGS, today: TODAY, ...extra,
  };
}
/** 計算の部品とは別に、期限の近いものから 1 日ずつ使って、`days` 日に足りない数を数える（1 日に `daily`）。 */
function missing(lots: { qty: number; life: number }[], daily: number, days: number): number {
  const rest = lots.map((l) => ({ ...l })).sort((a, b) => a.life - b.life);
  let short = 0;
  for (let d = 1; d <= days; d++) {
    let need = daily;
    for (const l of rest) if (l.life >= d) { const n = Math.min(l.qty, need); l.qty -= n; need -= n; }
    short += need;
  }
  return short;
}
const plan = (i: TransferItemInput) => planTransfers(i).map((r) => `${r.from}→${r.to}:${r.line.qty}`).join(',');

test('足りない倉庫の 14 日分まで、余っている倉庫から移す', () => {
  // 本店は 1 日 2 箱で残り 4 箱（2 日分）。倉庫は使っていないので全部余り
  const rows = planTransfers(input({ 本店: 56 }, [['本店', 4], ['倉庫', 100]]));
  assert.deepEqual(rows.map((r) => [r.from, r.to, r.line.qty, r.line.reason]), [['倉庫', '本店', 24, '本店はあと 2 日分（1 日 2 箱）']]);
  assert.match(planTransfers(input({ 本店: 56 }, [['倉庫', 100]]))[0]!.line.reason, /本店に残りがない/);
  // 7 日もつなら出さない
  assert.equal(plan(input({ 本店: 56 }, [['本店', 14], ['倉庫', 100]])), '');
  // 余りが届かなければ、ある分だけ
  assert.equal(plan(input({ 本店: 56 }, [['本店', 4], ['倉庫', 5]])), '倉庫→本店:5');
  // 仕入れの単位にそろえる。届かなければそろえない
  assert.equal(plan(input({ 本店: 56 }, [['本店', 4], ['倉庫', 100]], { packUnit: 'ケース', packSize: 10 })), '倉庫→本店:30');
  assert.equal(plan(input({ 本店: 56 }, [['本店', 4], ['倉庫', 26]], { packUnit: 'ケース', packSize: 10 })), '倉庫→本店:26');
});

test('渡した側が足りなくならない（入荷日数＋14 日に使う分と、取り置きの全部を残す）', () => {
  // 支店は 1 日 1 箱。21 日分と取り置き 3 箱を残すので、30 箱から渡せるのは 6 箱
  assert.equal(plan(input({ 本店: 56, 支店: 28 }, [['本店', 0], ['支店', 30]], { reserved: 3 })), '支店→本店:6');
  assert.equal(plan(input({ 本店: 56, 支店: 28 }, [['本店', 0], ['支店', 21]])), '');
  // 期限の近いロットを渡しても、渡した側の先の分が残る。受け取る側で捨てる分も出さない（5 日で使えるのは 10 箱）
  const rows = planTransfers(input({ 本店: 56, 支店: 28 }, [['支店', 30, 5, 'A'], ['支店', 40, 200, 'B']]));
  const parts = rows.find((r) => r.to === '本店')!.line.parts;
  assert.equal(parts.find((p) => p.lotId === 'A')!.qty, 10);
  assert.ok((parts.find((p) => p.lotId === 'B')?.qty ?? 0) <= 19, '支店の 21 日分を B から残す');
  // 残りがあっても期限が切れる日までなら、足りないとみなす
  assert.equal(plan(input({ 本店: 28 }, [['本店', 50, 3, 'X'], ['倉庫', 100]])), '倉庫→本店:11');
  // でたらめな組み合わせでも、渡した側は前より足りなくならず、全体の数は変わらない
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  let checked = 0;
  for (let k = 0; k < 300; k++) {
    const names = ['A', 'B', 'C'];
    const stock = names.flatMap((w) => Array.from({ length: rnd(4) }, (_, j): [string, number, number, string] => [w, 1 + rnd(60), 1 + rnd(120), `${w}${j}`]));
    const use = Object.fromEntries(names.map((w) => [w, rnd(3) === 0 ? 0 : rnd(90)]));
    const i = input(use, stock, { reserved: rnd(5) });
    i.warehouses = names;
    const out = planTransfers(i);
    for (const w of names) {
      const sent = out.filter((r) => r.from === w).reduce((a, r) => a + r.line.qty, 0);
      if (!sent) continue;
      const have = stock.filter((s) => s[0] === w).reduce((a, s) => a + s[1], 0);
      assert.ok(sent <= have - i.item.reserved, `${k}: ${w} は取り置きを残す`);
      // 渡した後の 21 日（入荷日数＋14 日）に足りない数が、渡す前より増えない
      const lotsOf = (minus: boolean) => stock.filter((s) => s[0] === w).map((s) => ({
        life: s[2], qty: s[1] - (minus ? out.filter((r) => r.from === w).flatMap((r) => r.line.parts).filter((p) => p.lotId === s[3]).reduce((a, p) => a + p.qty, 0) : 0),
      }));
      const daily = Math.round((use[w]! / 28) * 100) / 100;
      assert.ok(missing(lotsOf(true), daily, 21) <= missing(lotsOf(false), daily, 21) + 1e-6, `${k}: ${w} が足りなくならない`);
      checked++;
    }
    for (const r of out) {
      assert.ok(!out.some((x) => x.from === r.to && x.to === r.from), `${k}: 同じ品目を行ったり来たりさせない`);
      assert.ok(Number.isInteger(r.line.qty) && r.line.qty > 0);
      for (const p of r.line.parts) {
        const moved = out.filter((x) => x.from === r.from).flatMap((x) => x.line.parts).filter((x) => x.lotId === p.lotId).reduce((a, x) => a + x.qty, 0);
        assert.ok(moved <= stock.find((s) => s[3] === p.lotId)![1], `${k}: ロットの数を超えない`);
      }
    }
  }
  assert.ok(checked > 100, `渡す側を確かめた数 ${checked}`);
});

test('期限までに使い切れないロットは、使い切れる倉庫へ回す', () => {
  // 支店は 1 日 0.25 箱。20 箱のうち 10 日で使うのは 2.5 箱。本店（1 日 2 箱）は手持ちが別にあり、10 日で 20 箱使える
  const rows = planTransfers(input({ 本店: 56, 支店: 7 }, [['支店', 20, 10, 'A'], ['支店', 30, 300, 'B'], ['本店', 60, 300, 'C']]));
  assert.deepEqual(rows.map((r) => [r.from, r.to, r.line.qty, r.line.reason]), [['支店', '本店', 17, '支店では 1/20 の期限までに使い切れない']]);
  // 本店の手持ちも同じころに切れるなら、回しても捨てる分が増えるので出さない
  assert.equal(plan(input({ 本店: 56, 支店: 7 }, [['支店', 20, 10, 'A'], ['支店', 30, 300, 'B'], ['本店', 60, 10, 'C']])), '');
  // だれも使っていない品目は出さない
  assert.equal(plan(input({}, [['支店', 20, 10, 'A'], ['本店', 0]])), '');
});

test('案を出さないもの: 倉庫のはっきりしない出庫が 2 割を超える品目・移さないと決めた組・開封品・止めた品目', () => {
  assert.equal(plan(input({ 本店: [56, 11] }, [['本店', 4], ['倉庫', 100]])), '倉庫→本店:24');
  assert.equal(plan(input({ 本店: [56, 12] }, [['本店', 4], ['倉庫', 100]])), '');
  const two = input({ 本店: 56 }, [['本店', 4], ['倉庫', 100], ['支店', 50]], {}, { skipped: (f, t) => f === '倉庫' && t === '本店' });
  assert.equal(plan(two), '支店→本店:24', 'ほかの倉庫からの案は出す');
  const opened = input({ 本店: 56 }, [['倉庫', 100]]);
  opened.warehouses = ['本店', '倉庫'];
  opened.stock[0]!.opened = true;
  assert.equal(plan(opened), '');
  assert.equal(plan(input({ 本店: 56 }, [['本店', 4], ['倉庫', 100]], { status: 'stopped' })), '');
});

function setup(store: InventoryStore = new MemoryInventoryStore(), T = 't1') {
  const notifications: Notification[] = [];
  const audits: string[] = [];
  const users = [{ id: 'u1', tenantId: T, email: 'a@x.example', displayName: '担当', roles: ['admin'], status: 'active' } as User];
  const repo = {
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, inventory: SETTINGS }), listUserGroupIds: async () => [], appendAudit: async (e: { action: string }) => { audits.push(e.action); },
    listUsers: async () => users, listTenantIds: async () => [T], getUserSettings: async () => structuredClone(DEFAULT_USER_SETTINGS),
    listNotifications: async () => notifications, createNotification: async (n: Notification) => { notifications.push(n); },
  } as unknown as Repository;
  const service = new InventoryService({ store, repo });
  const item = async (name: string, extra: Record<string, unknown> = {}) => {
    const r = await service.saveItem(T, 'u1', { name, unit: '箱', ...extra });
    assert.ok('item' in r, JSON.stringify(r));
    return r.item.id;
  };
  const place = async (warehouse: string, shelf = '') => {
    const r = await service.addLocation(T, warehouse, shelf);
    assert.ok('id' in r, JSON.stringify(r));
    return r.id;
  };
  const move = async (kind: 'in' | 'out' | 'adjust' | 'transfer', itemId: string, qty: number, extra: Record<string, unknown> = {}, who = 'u1') => {
    const r = await service.recordMove(T, who, { kind, itemId, qty, ...(kind === 'out' ? { purpose: 'internal' as const } : {}), ...extra });
    assert.ok(r.ok, JSON.stringify(r));
    return r;
  };
  const at = async (itemId: string) => {
    const locs = new Map((await service.locations(T)).map((l) => [l.id, l.warehouse]));
    const out: Record<string, number> = {};
    for (const s of (await service.detail(T, itemId))!.stock) out[locs.get(s.locationId)!] = (out[locs.get(s.locationId)!] ?? 0) + s.qty;
    return out;
  };
  return { service, store, notifications, audits, watch: new InventoryWatch({ repo, service }), item, place, move, at };
}
const from = (r: { moves: { fromLocationId: string | null; delta: number; placeBy?: string | null }[] }, names: Record<string, string>) =>
  r.moves.map((m) => `${names[m.fromLocationId!]}:${m.delta}:${m.placeBy}`).join(',');

test('場所を選ばない出庫は、その人が前に選んだ倉庫から使う。倉庫が 1 つの会社では何も変わらない', async () => {
  const s = setup();
  const id = await s.item('手袋');
  const main = await s.place('本店');
  await s.move('in', id, 10, { lot: 'A', expiresOn: '2099-01-31', locationId: main });
  assert.equal(from(await s.move('out', id, 1), { [main]: '本店' }), '本店:-1:only');
  const branch = await s.place('支店', '棚1');
  const names = { [main]: '本店', [branch]: '支店' };
  await s.move('in', id, 3, { lot: 'B', expiresOn: '2099-06-30', locationId: branch }, 'u2');
  // u1 は倉庫が 2 つになってから選んでいない → いままでどおり期限の近いものから減らし、推し量ったと印を付ける
  assert.equal(from(await s.move('out', id, 1), names), '本店:-1:guessed');
  // u2 は支店を選んだことがある → 期限が先でも、支店のものを使う
  assert.equal(from(await s.move('out', id, 1, {}, 'u2'), names), '支店:-1:last');
  // その倉庫で足りなければ、残りはほかの倉庫から使い、そこだけ印を付ける
  assert.equal(from(await s.move('out', id, 3, {}, 'u2'), names), '支店:-2:last,本店:-1:guessed');
  // スマホで最後に開いた棚の倉庫は、前に選んだ倉庫より先に使う。知らない倉庫の名前は使わない
  assert.equal(from(await s.move('out', id, 1, { warehouse: '本店' }, 'u2'), names), '本店:-1:chosen');
  assert.equal(from(await s.move('out', id, 1, { warehouse: '無い倉庫' }, 'u3'), names), '本店:-1:guessed');
  assert.equal(from(await s.move('out', id, 1, { locationId: main }), names), '本店:-1:chosen');
  // 何も残っていないときは、その人の倉庫をマイナスにする
  await s.move('out', id, 4, { locationId: main }, 'u4');
  await s.move('in', id, 1, { locationId: branch }, 'u5');
  await s.move('out', id, 1, {}, 'u5');
  const minus = await s.move('out', id, 2, {}, 'u5');
  assert.equal(from(minus, names), '支店:-2:last');
  assert.match(minus.warnings.join(), /マイナス/);
});

test('開封後の期限のある品目も、その人の倉庫の開封品と未開封から使う', async () => {
  const s = setup();
  const id = await s.item('目薬', { openLifeHours: 48 });
  const [main, branch] = [await s.place('本店'), await s.place('支店')];
  await s.move('in', id, 2, { lot: 'A', expiresOn: '2099-01-31', locationId: main });
  await s.move('in', id, 2, { lot: 'B', expiresOn: '2099-06-30', locationId: branch }, 'u2');
  const r = await s.move('out', id, 1, {}, 'u2');
  assert.deepEqual(r.moves.filter((m) => m.kind === 'out').map((m) => [m.fromLocationId, m.placeBy]), [[branch, 'last']]);
  assert.deepEqual(await s.at(id), { 本店: 2, 支店: 1 });
});

/** 案を出す・記録する・取り消す・移さない、を同じ記録で確かめる（メモリと PostgreSQL で同じ答えになること）。 */
async function checkStore(store: InventoryStore, T: string) {
  const s = setup(store, T);
  const id = await s.item('手袋');
  const other = await s.item('包帯');
  const depot = await s.place('倉庫', 'A');
  await s.move('in', id, 40, { lot: 'A', expiresOn: '2099-01-31', locationId: depot });
  assert.deepEqual((await s.service.transferPlan(T)).groups, [], '倉庫が 1 つなら空');
  const shop = await s.place('本店');
  await s.move('in', id, 60, { lot: 'B', expiresOn: '2099-06-30', locationId: depot });
  await s.move('in', id, 30, { lot: 'S', expiresOn: '2099-06-30', locationId: shop });
  await s.move('in', other, 5, { locationId: depot });
  await s.move('out', id, 28, { locationId: shop });
  const wrong = await s.move('out', id, 1, { locationId: depot });
  const undone = await s.service.undo(T, 'u1', wrong.moves[0]!.id);
  assert.ok(undone.ok);
  assert.equal(undone.moves[0]!.placeBy, 'chosen', '取り消しは、元の記録の印を引き継ぐ');
  await s.move('out', id, 5, { locationId: depot, purpose: 'disposal' });
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const usage = (await store.usageByWarehouse(T, since)).sort((a, b) => b.used - a.used);
  assert.deepEqual(usage.filter((u) => u.used > 0), [{ itemId: id, warehouse: '本店', used: 28, unsure: 0 }], '取り消し・廃棄は数えない');

  const plan1 = await s.service.transferPlan(T);
  assert.deepEqual(plan1.groups.map((g) => [g.from, g.to, g.lines.map((l) => [l.name, l.qty])]), [['倉庫', '本店', [['手袋', 12]]]], '1 日 1 箱の 14 日分から、手持ちの 2 箱を引く');
  const before = (await s.service.forecast(T)).find((r) => r.itemId === id)!;
  // 二重に記録しない
  const done = await s.service.recordTransfers(T, 'u1', { from: '倉庫', to: '本店', lines: [{ itemId: id, qty: 37 }], since: plan1.at });
  assert.ok(done.ok, JSON.stringify(done));
  assert.deepEqual(await s.at(id), { 倉庫: 58, 本店: 39 }, '直した数で記録する');
  const again = await s.service.recordTransfers(T, 'u2', { from: '倉庫', to: '本店', lines: [{ itemId: id, qty: 12 }], since: plan1.at });
  assert.ok(!again.ok && /もう移したと記録されています/.test(again.error), JSON.stringify(again));
  const row = (await s.service.forecast(T)).find((r) => r.itemId === id)!;
  assert.deepEqual([row.available, row.daysLeft, row.proposal], [before.available, before.daysLeft, before.proposal], '会社の全体の見張りは変わらない');
  // 組ごと取り消せる。取り消したら、また記録できる
  assert.ok((await s.service.undo(T, 'u1', done.moveId)).ok);
  assert.deepEqual(await s.at(id), { 倉庫: 95, 本店: 2 });
  const second = await s.service.recordTransfers(T, 'u1', { from: '倉庫', to: '本店', since: plan1.at, source: 'secretary' });
  assert.ok(second.ok, JSON.stringify(second));
  assert.deepEqual(await s.at(id), { 倉庫: 83, 本店: 14 }, '数を省けば案のとおり');
  assert.deepEqual((await s.service.transferPlan(T)).groups, []);
  for (const [bad, re] of [[{ from: '倉庫', to: '倉庫' }, /倉庫が見つかりません/], [{ from: '倉庫', to: '本店' }, /案はありません/],
    [{ from: '倉庫', to: '本店', lines: [{ itemId: id, qty: 1000 }] }, /83 箱 しかありません/], [{ from: '倉庫', to: '本店', lines: [{ itemId: id, qty: -1 }] }, /正の値/]] as const) {
    const r = await s.service.recordTransfers(T, 'u1', { ...bad, ...('lines' in bad ? { lines: [...bad.lines] } : {}) });
    assert.ok(!r.ok && re.test(r.error), JSON.stringify(r));
  }
  // この間では移さない・戻す
  await s.move('out', id, 12, { locationId: shop });
  assert.equal((await s.service.transferPlan(T)).groups.length, 1);
  assert.deepEqual(await s.service.skipTransfer(T, 'u1', { from: '倉庫', to: '本店' }, true), { ok: true });
  assert.deepEqual(await s.service.skipTransfer(T, 'u1', { from: '倉庫', to: '本店' }, true), { ok: true }, '2 度押しても同じ');
  const off = await s.service.transferPlan(T);
  assert.deepEqual([off.groups, off.skips], [[], [{ from: '倉庫', to: '本店' }]]);
  await s.service.skipTransfer(T, 'u1', { from: '倉庫', to: '本店' }, false);
  assert.equal((await s.service.transferPlan(T)).groups.length, 1);
  assert.ok('error' in await s.service.skipTransfer(T, 'u1', { from: '倉庫', to: '無い店' }, true));
  assert.ok(s.audits.includes('inventory.transfer.skip') && s.audits.includes('inventory.transfer.unskip'));
  assert.equal(await store.lastWarehouse(T, 'u1'), '本店');
  assert.equal(await store.lastWarehouse(T, 'nobody'), null);
}

test('移動の案を出し、記録し、取り消す（メモリの置き場）', async () => { await checkStore(new MemoryInventoryStore(), 't1'); });

dbTest('移動の案を出し、記録し、取り消す。ほかの会社には見えない（PostgreSQL の置き場）', { url: OWNER, migration: 321, ready: (c) => c.query('select place_by from inventory_moves limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [T, B] = [randomUUID().slice(0, 8), randomUUID().slice(0, 8)].map((x) => `t-inv-${x}`) as [string, string];
  const store = new PostgresInventoryStore(APP);
  try {
    for (const t of [T, B]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    await checkStore(store, T);
    await store.setTransferSkip(T, { from: '倉庫', to: '本店' }, true, 'u1', new Date().toISOString());
    assert.deepEqual(await store.listTransferSkips(B), []);
    assert.deepEqual(await store.usageByWarehouse(B, '2020-01-01T00:00:00Z'), []);
    assert.equal(await store.lastWarehouse(B, 'u1'), null);
    // 前の版の記録（印が無い）は、倉庫のはっきりしない分に数える
    await owner.query('update inventory_moves set place_by = null where tenant_id = $1', [T]);
    const old = await store.usageByWarehouse(T, '2020-01-01T00:00:00Z');
    assert.ok(old.every((u) => u.unsure === u.used) && old.some((u) => u.used > 0));
  } finally {
    await store.close();
    await owner.query('DELETE FROM tenants WHERE id = any($1)', [[T, B]]).catch(() => undefined);
    await owner.end();
  }
});

test('毎朝の知らせに、行き先ごとに 1 行で載せる', async () => {
  const s = setup();
  const id = await s.item('手袋');
  const [depot, shop] = [await s.place('倉庫'), await s.place('本店')];
  await s.move('in', id, 400, { locationId: depot });
  await s.move('in', id, 30, { locationId: shop });
  await s.move('out', id, 28, { locationId: shop });
  assert.equal(await s.watch.daily('t1', new Date()), 1);
  assert.match(s.notifications[0]!.body, /- 倉庫 → 本店: \[手袋\]\(\/inventory\/[^)]+\) 12 箱/);
  assert.ok(!/足りなくなりそう/.test(s.notifications[0]!.body), '会社の全体では足りている');
});
