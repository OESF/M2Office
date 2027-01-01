/**
 * @file 使う順の知らせ（仕様書 第29.25.2節、ADR-0241）の単体テスト。
 *
 * 出庫で読んだロットから減らすこと、帳簿に無い・足りないときは期限の近いロットで補って伝えること、期限の近いロットが同じ倉庫に残っていれば
 * 使った本人に伝えること（ほかの倉庫・期限切れ・廃棄は数えない）、毎朝の知らせと秘書の答え、使う速さを記録の全部から数えることを確かめる。
 * 置き場の問い合わせは、メモリと PostgreSQL の両方で同じ答えになることを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type InventorySettings, type Notification, type User } from '@m2office/shared';
import { InventoryService, InventoryWatch, MemoryInventoryStore, PostgresInventoryStore, type InventoryStore, type Repository } from '../src/index.js';
import { nearerLot } from '../src/inventory/use-order.js';
import { dbTest } from './db.js';

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

function setup(store: InventoryStore = new MemoryInventoryStore(), T = 't1', lots = true) {
  const settings: InventorySettings = {
    ...DEFAULT_TENANT_SETTINGS.inventory, enabled: true, lowDefault: 0, features: { ...DEFAULT_TENANT_SETTINGS.inventory.features, lots, units: true },
  };
  const notifications: Notification[] = [];
  const users = [{ id: 'u1', tenantId: T, email: 'a@x.example', displayName: '担当', roles: ['admin'], status: 'active' } as User];
  const repo = {
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, inventory: settings }), listUserGroupIds: async () => [], appendAudit: async () => undefined,
    listUsers: async () => users, listTenantIds: async () => [T], getUserSettings: async () => structuredClone(DEFAULT_USER_SETTINGS),
    listNotifications: async () => notifications, createNotification: async (n: Notification) => { notifications.push(n); },
  } as unknown as Repository;
  const service = new InventoryService({ store, repo });
  const item = async (name: string, extra: Record<string, unknown> = {}) => {
    const r = await service.saveItem(T, 'u1', { name, unit: '本', ...extra });
    assert.ok('item' in r, JSON.stringify(r));
    return r.item.id;
  };
  const place = async (warehouse: string, shelf = '') => {
    const r = await service.addLocation(T, warehouse, shelf);
    assert.ok('id' in r, JSON.stringify(r));
    return r.id;
  };
  const move = async (kind: 'in' | 'out' | 'adjust' | 'transfer', itemId: string, qty: number, extra: Record<string, unknown> = {}) => {
    const r = await service.recordMove(T, 'u1', { kind, itemId, qty, ...extra });
    assert.ok(r.ok, JSON.stringify(r));
    return r;
  };
  return { service, store, notifications, watch: new InventoryWatch({ repo, service }), item, place, move };
}

const taken = (r: { moves: { lot?: string | null; delta: number }[] }) => r.moves.map((m) => `${m.lot}:${m.delta}`).join(',');
const NEAR = { lot: 'NEAR', expiresOn: '2099-01-31' };
const FAR = { lot: 'FAR', expiresOn: '2099-06-30' };

test('読んだロットから減らし、期限の近いロットが同じ倉庫に残っていれば、本人に伝える', async () => {
  const { item, place, move } = setup();
  const id = await item('軟膏');
  const [a, b] = [await place('倉庫', '棚1'), await place('倉庫', '棚2')];
  await move('in', id, 3, { ...NEAR, locationId: a });
  await move('in', id, 5, { ...FAR, locationId: b });
  const r = await move('out', id, 1, { lot: 'FAR', lotScanned: true });
  assert.equal(taken(r), 'FAR:-1', '手に取った物のロットから減らす');
  assert.deepEqual(r.warnings, ['期限の近いロット NEAR（2099-01-31 まで・3 本）が残っています']);
  assert.deepEqual([r.nearer?.lot, r.nearer?.qty, r.nearer?.locationId], ['NEAR', 3, a], '「数を直す」に使う中身も返す');
  // ロットを読まなければ、いままでどおり近いものから。伝えることは無い
  const auto = await move('out', id, 1);
  assert.deepEqual([taken(auto), auto.warnings, auto.nearer], ['NEAR:-1', [], undefined]);
  // 棚を選んだために遠いほうを使ったときも伝える
  assert.match((await move('out', id, 1, { locationId: b })).warnings[0]!, /ロット NEAR（2099-01-31 まで・2 本）/);
  // 近いロットの数を 0 に直したら、もう伝えない
  await move('adjust', id, -2, { lot: 'NEAR', locationId: a, reason: '数え直し' });
  assert.deepEqual((await move('out', id, 1, { lot: 'FAR', lotScanned: true })).warnings, []);
});

test('伝えないもの: 廃棄・ほかの倉庫にある分・期限の切れた分', async () => {
  const { item, place, move } = setup();
  const id = await item('軟膏');
  const [main, branch] = [await place('本店'), await place('支店')];
  await move('in', id, 3, { ...NEAR, locationId: branch });
  await move('in', id, 2, { lot: 'OLD', expiresOn: '2020-01-31', locationId: main });
  await move('in', id, 5, { ...FAR, locationId: main });
  assert.deepEqual((await move('out', id, 1, { lot: 'FAR', lotScanned: true })).warnings, [], '支店の分と期限切れは数えない');
  await move('in', id, 1, { ...NEAR, locationId: main });
  assert.deepEqual((await move('out', id, 1, { lot: 'FAR', lotScanned: true, purpose: 'disposal' })).warnings, [], '廃棄では言わない');
  // 用途を省くと前に選んだもの（廃棄）になるので、社内消費と書く
  assert.equal((await move('out', id, 1, { lot: 'FAR', lotScanned: true, purpose: 'internal' })).warnings.length, 1);
  // 使用期限の分からないロットとは比べない
  assert.equal(nearerLot([{ locationId: 'a', lotId: '1', lot: 'X', expiresOn: null, qty: 1 }], [{ locationId: 'a', lotId: '2', lot: 'Y', expiresOn: '2099-01-01', qty: 1 }], () => '倉庫', new Date().toISOString()), null);
});

test('読んだロットが帳簿に無い・足りないときは、期限の近いロットから減らして伝える。断らず、マイナスにもしない', async () => {
  const { service, item, move } = setup();
  const id = await item('軟膏');
  await move('in', id, 3, NEAR);
  await move('in', id, 2, FAR);
  const none = await move('out', id, 1, { lot: 'ZZZ', lotScanned: true });
  assert.deepEqual([taken(none), none.warnings], ['NEAR:-1', ['読んだロット ZZZ は帳簿にありません。使用期限の近いロットから減らしました']]);
  const short = await move('out', id, 3, { lot: 'FAR', lotScanned: true });
  assert.deepEqual([taken(short), short.warnings], ['FAR:-2,NEAR:-1', ['読んだロット FAR は帳簿に 2 本 しかありません。残りは使用期限の近いロットから減らしました']]);
  // 名前を打って選んだロット（秘書・外のアプリ）は、無ければ断る
  const typed = await service.recordMove('t1', 'u1', { kind: 'out', itemId: id, qty: 1, lot: 'ZZZ' });
  assert.ok(!typed.ok && /見つかりません/.test(typed.error));
  // ロットを使わない会社では、読んだロットを見ない
  const plain = setup(undefined, 't1', false);
  const p = await plain.item('封筒');
  await plain.move('in', p, 5);
  assert.deepEqual((await plain.move('out', p, 1, { lot: 'ZZZ', lotScanned: true })).warnings, []);
});

test('期限の切れた物を読んだら、そのロットから減らす', async () => {
  const { item, move } = setup();
  const id = await item('軟膏');
  await move('in', id, 2, { lot: 'OLD', expiresOn: '2020-01-31' });
  await move('in', id, 2, NEAR);
  assert.equal(taken(await move('out', id, 1, { lot: 'OLD', lotScanned: true })), 'OLD:-1');
});

test('開封後の期限のある品目: 開封品が残っているのに未開封を読んだら伝える。いま開けたものは数えない', async () => {
  const { item, move } = setup();
  const id = await item('注射薬', { unit: '回', packUnit: 'バイアル', packSize: 5, openLifeHours: 28 * 24 });
  await move('in', id, 1, { ...NEAR, unit: 'pack' });
  await move('in', id, 1, { ...FAR, unit: 'pack' });
  assert.deepEqual((await move('out', id, 1)).warnings, [], '自動で開けたときは伝えない');
  const r = await move('out', id, 1, { lot: 'FAR', lotScanned: true });
  assert.ok(r.moves.some((m) => m.kind === 'open' && m.lot === 'FAR'), '読んだロットを開ける');
  assert.equal(r.nearer?.opened, true);
  assert.match(r.warnings[0]!, /^開封したもの NEAR（開封 1）（.+ まで・4 回.*）が残っています$/);
});

/** 置き場の問い合わせを、同じ記録で確かめる（メモリと PostgreSQL で同じ答えになること）。 */
async function checkStore(store: InventoryStore, T: string) {
  const s = setup(store, T);
  const id = await s.item('軟膏');
  const fine = await s.item('包帯');
  const [main, branch] = [await s.place('本店'), await s.place('支店')];
  const tick = () => new Promise((r) => { setTimeout(r, 5); });
  await s.move('in', id, 3, { ...NEAR, locationId: main });
  await s.move('in', id, 9, { ...FAR, locationId: main });
  await s.move('in', id, 3, { lot: 'B-NEAR', expiresOn: '2099-01-15', locationId: branch });
  await s.move('in', fine, 4, { ...NEAR, locationId: main });
  await tick();
  assert.deepEqual(await s.service.useOrder(T), [], 'まだ何も使っていない');
  await s.move('out', fine, 1);
  const wrong = await s.move('out', id, 1, { lot: 'FAR', lotScanned: true });
  await s.move('out', id, 1, { lot: 'FAR', lotScanned: true, purpose: 'disposal' });
  const rows = await s.service.useOrder(T);
  assert.deepEqual(rows.map((r) => [r.item.name, r.lot, r.qty, r.place]), [['軟膏', 'NEAR', 3, '本店']], '支店の近いロットは数えない');
  assert.ok(!JSON.stringify(rows).includes('u1'), 'だれが使ったかは出さない');
  // 後から入った近いロットは、追い越されたことにならない
  await tick();
  await s.move('in', id, 2, { lot: 'NEW', expiresOn: '2099-01-01', locationId: main });
  assert.deepEqual((await s.service.useOrder(T)).map((r) => r.lot), ['NEAR']);
  const since = new Date(Date.now() - 3_600_000).toISOString();
  assert.equal(await store.countOuts(T, since), 3);
  // 取り消したら、どちらからも外れる
  const undone = await s.service.undo(T, 'u1', wrong.moves[0]!.id);
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.deepEqual(await s.service.useOrder(T), []);
  assert.equal(await store.countOuts(T, since), 2);
  assert.deepEqual(await store.recorders(T, since), ['u1']);
  assert.deepEqual(await store.recorders(T, new Date(Date.now() + 60_000).toISOString()), []);
}

test('使う順が守れていないものを数える（メモリの置き場）', async () => { await checkStore(new MemoryInventoryStore(), 't1'); });

dbTest('使う順が守れていないものを数える（PostgreSQL の置き場）', { url: OWNER, migration: 219, ready: (c) => c.query('select opened_at from inventory_lots limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const T = `t-inv-${randomUUID().slice(0, 8)}`;
  const store = new PostgresInventoryStore(APP);
  try {
    await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [T]);
    await checkStore(store, T);
  } finally {
    await store.close();
    await owner.query('DELETE FROM tenants WHERE id = $1', [T]).catch(() => undefined);
    await owner.end();
  }
});

test('毎朝の知らせ: 使用期限の行に添え、だれが使ったかは書かない', async () => {
  const { service, watch, notifications, item, move } = setup();
  const day = (n: number) => new Date(Date.now() + 9 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
  const id = await item('軟膏');
  await move('in', id, 9, { lot: 'A', expiresOn: day(7) });
  await move('in', id, 9, { lot: 'B', expiresOn: day(200) });
  await new Promise((r) => { setTimeout(r, 5); });
  await move('out', id, 1, { lot: 'B', lotScanned: true });
  assert.equal(await watch.daily('t1', new Date()), 1);
  assert.match(notifications[0]!.body, /軟膏.*が 7 日後に期限（後から入った分を先に使っています）/);
  assert.ok(!notifications[0]!.body.includes('担当'));
  const row = (await service.forecast('t1')).find((r) => r.itemId === id)!;
  assert.deepEqual(row.expiring.map((e) => [e.lot, e.newerFirst ?? false]), [['A', true]]);
});

test('使う速さは、4 週の記録が 2,000 件を超えても全部から数える', async () => {
  const store = new MemoryInventoryStore();
  const { service, item, move } = setup(store);
  const id = await item('袋');
  await move('in', id, 10_000);
  const at = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const loc = (await service.detail('t1', id))!.stock[0]!;
  await store.applyMoves('t1', Array.from({ length: 2800 }, () => ({
    id: randomUUID(), kind: 'out' as const, itemId: id, lotId: loc.lotId, fromLocationId: loc.locationId, toLocationId: null, delta: -1, reason: '', purpose: 'sale' as const,
    source: 'sales' as const, sourceId: null, reversalOf: null, batchId: randomUUID(), createdBy: 'app:1', createdAt: at,
  })));
  assert.equal((await service.forecast('t1')).find((r) => r.itemId === id)!.dailyUse, 100, '2,800 ÷ 28 日');
});
