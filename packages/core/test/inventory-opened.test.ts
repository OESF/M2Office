/**
 * @file 開封すると期限が変わる品（仕様書 第29.8.1節、Q-391・Q-392）の単体テスト。
 *
 * 開封品の期限が「開けた日時＋開封後の期限」と元のロットの使用期限の早いほうになること、使うときに開封品から減らし、
 * 無ければ 1 つ（仕入れの単位 1 つ）自動で開けること、取り消しで開封も戻ること、使わずに開けられること、
 * 期限を直せる（元のロットより後にはできない）こと、期限の切れた開封品を使える数と候補から外すこと、
 * 開封品を捨てた分を使う速さに数えること、開封後の期限の無い品目はいままでどおりであることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, openLifeLabel, type TenantSettings } from '@m2office/shared';
import { InventoryService, MemoryInventoryStore, type Repository } from '../src/index.js';
import { isExpired, lotEndAt, openedExpiry, planOpenedOut } from '../src/inventory/opened.js';

function setup() {
  const settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    inventory: {
      ...DEFAULT_TENANT_SETTINGS.inventory, enabled: true, lowDefault: 0,
      features: { ...DEFAULT_TENANT_SETTINGS.inventory.features, lots: true, units: true },
    },
  };
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  const repo = {
    getTenantSettings: async () => settings, listUserGroupIds: async () => [],
    listUsers: async () => [{ id: 'u1', displayName: '管理 太郎' }], listTenantIds: async () => ['t1'],
    appendAudit: async (e: { action: string; detail: Record<string, unknown> }) => { audits.push(e); },
  } as unknown as Repository;
  const store = new MemoryInventoryStore();
  const service = new InventoryService({ store, repo });
  return { store, service, audits };
}

/** 1 バイアル 5 回・開封後 28 日の注射薬を作り、ロット L1 を 2 バイアル入れる。 */
async function vial(service: InventoryService, extra: Record<string, unknown> = {}) {
  const r = await service.saveItem('t1', 'u1', { name: '注射薬', unit: '回', packUnit: 'バイアル', packSize: 5, openLifeHours: 28 * 24, ...extra });
  assert.ok('item' in r, JSON.stringify(r));
  const got = await service.recordMove('t1', 'u1', { kind: 'in', itemId: r.item.id, qty: 2, unit: 'pack', lot: 'L1', expiresOn: '2099-06-30' });
  assert.ok(got.ok, JSON.stringify(got));
  return r.item;
}

const use = async (service: InventoryService, itemId: string, qty: number, extra: Record<string, unknown> = {}) => {
  const r = await service.recordMove('t1', 'u1', { kind: 'out', itemId, qty, ...extra });
  assert.ok(r.ok, JSON.stringify(r));
  return r;
};

test('開封品の期限は、開けた日時＋開封後の期限と、元のロットの使用期限の日の終わりの早いほう', () => {
  assert.deepEqual(openedExpiry('2026-12-09T06:00:00.000Z', 24, '2027-06-30'), { expiresAt: '2026-12-10T06:00:00.000Z', expiresOn: '2026-12-10' });
  // 元のロットが 12/20 までなら、28 日後ではなく 12/20 の終わり（日本時間 12/21 の 0 時）
  assert.deepEqual(openedExpiry('2026-12-09T06:00:00.000Z', 28 * 24, '2026-12-20'), { expiresAt: lotEndAt('2026-12-20'), expiresOn: '2026-12-20' });
  assert.equal(lotEndAt('2026-12-20'), '2026-12-20T15:00:00.000Z');
  assert.equal(isExpired({ expiresOn: '2026-12-10', expiresAt: '2026-12-10T06:00:00.000Z' }, '2026-12-10T05:59:00.000Z'), false);
  assert.equal(isExpired({ expiresOn: '2026-12-10', expiresAt: '2026-12-10T06:00:00.000Z' }, '2026-12-10T06:00:00.000Z'), true, '開封品は時刻で切れる');
  assert.equal(isExpired({ expiresOn: '2026-12-10' }, '2026-12-10T14:59:00.000Z'), false, 'ロットはその日のうち使える');
  assert.equal(openLifeLabel(672), '28 日');
  assert.equal(openLifeLabel(6), '6 時間');
});

test('割り当て: 開封品を先に、足りなければ使用期限の近いロットから 1 つずつ開ける', () => {
  const now = '2026-12-09T00:00:00.000Z';
  const rows = [
    { locationId: 'A', lotId: 'L2', lot: 'L2', expiresOn: '2027-09-30', qty: 5 },
    { locationId: 'A', lotId: 'L1', lot: 'L1', expiresOn: '2027-03-31', qty: 5 },
    { locationId: 'A', lotId: 'O1', lot: 'L1（開封 1）', expiresOn: '2026-12-20', expiresAt: '2026-12-20T00:00:00.000Z', openedAt: '2026-12-01T00:00:00.000Z', qty: 2 },
    { locationId: 'A', lotId: 'O0', lot: 'L1（開封 0）', expiresOn: '2026-12-01', expiresAt: '2026-12-01T00:00:00.000Z', openedAt: '2026-11-01T00:00:00.000Z', qty: 3 },
  ];
  const { steps, left } = planOpenedOut(rows, 9, 5, now);
  assert.equal(left, 0);
  assert.deepEqual(steps.map((s) => (s.type === 'open' ? `open ${s.fromLotId} ${s.qty}` : `take ${s.lotId ?? `#${s.openedRef}`} ${s.qty}`)), [
    'take O1 2', // 期限の切れた O0 は使わない
    'open L1 5', 'take #0 5',
    'open L2 5', 'take #1 2',
  ]);
});

test('使うと 1 バイアル開け、開封品から減らす。数は開封済みと未開封に分かれる', async () => {
  const { service } = setup();
  const item = await vial(service);
  const r = await use(service, item.id, 1);
  assert.deepEqual(r.moves.map((m) => `${m.kind} ${m.delta}`), ['open -5', 'open 5', 'out -1']);
  assert.equal(r.item.onHand, 9);
  assert.equal(r.item.available, 9);
  assert.equal(r.item.opened, 4, '開封済み 4 回');
  const d = (await service.detail('t1', item.id))!;
  const opened = d.stock.find((s) => s.openedAt)!;
  assert.equal(opened.lot, 'L1（開封 1）');
  assert.equal(opened.parentLot, 'L1');
  assert.equal(opened.qty, 4);
  assert.ok(opened.expiresAt && Date.parse(opened.expiresAt) - Date.parse(opened.openedAt!) === 28 * 86_400_000, '開けてから 28 日');
  assert.equal(d.stock.find((s) => s.lot === 'L1')?.qty, 5, '未開封は 1 バイアル');

  // 3 回使っても開けない。さらに 3 回使うと、開封品の残りの 1 回と、新しく開けた 1 本から 2 回
  const r2 = await use(service, item.id, 3);
  assert.deepEqual(r2.moves.map((m) => `${m.kind} ${m.delta}`), ['out -3']);
  const r3 = await use(service, item.id, 3);
  assert.deepEqual(r3.moves.map((m) => `${m.kind} ${m.delta}`), ['out -1', 'open -5', 'open 5', 'out -2']);
  assert.equal(r3.item.onHand, 3);
  assert.equal(r3.item.opened, 3);
});

test('取り消すと、自動で開けた記録もまとめて戻る', async () => {
  const { service } = setup();
  const item = await vial(service);
  const r = await use(service, item.id, 1);
  const back = await service.undo('t1', 'u1', r.moves[2]!.id);
  assert.ok(back.ok, JSON.stringify(back));
  assert.equal(back.item.onHand, 10);
  assert.equal(back.item.opened ?? 0, 0);
  const d = (await service.detail('t1', item.id))!;
  assert.deepEqual(d.stock.map((s) => `${s.lot} ${s.qty}`), ['L1 10']);
});

test('使わずに開けられ、期限を短く直せる。元のロットの使用期限より後にはできない', async () => {
  const { service, audits } = setup();
  const item = await vial(service, {});
  const r = await service.openPack('t1', 'u1', { itemId: item.id });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.moves.map((m) => `${m.kind} ${m.delta}`), ['open -5', 'open 5']);
  assert.equal(r.item.opened, 5);
  const d = (await service.detail('t1', item.id))!;
  const lotId = d.stock.find((s) => s.openedAt)!.lotId!;
  const soon = new Date(Date.now() + 6 * 3_600_000).toISOString();
  const set = await service.setOpenedExpiry('t1', 'u1', lotId, soon);
  assert.ok(set.ok, JSON.stringify(set));
  assert.equal((await service.detail('t1', item.id))!.stock.find((s) => s.openedAt)!.expiresAt, soon);
  assert.ok(audits.some((a) => a.action === 'inventory.lot.expiry'));
  const late = await service.setOpenedExpiry('t1', 'u1', lotId, '2100-01-01T00:00:00Z');
  assert.ok(!late.ok && /元のロットの使用期限/.test(late.error));
  const parent = d.stock.find((s) => !s.openedAt)!.lotId!;
  const notOpened = await service.setOpenedExpiry('t1', 'u1', parent, soon);
  assert.ok(!notOpened.ok && /開封品だけ/.test(notOpened.error));
});

test('期限の切れた開封品は使える数から外し、次に使うときは新しく開ける（自動で消さない）', async () => {
  const { service, store } = setup();
  const item = await vial(service);
  await use(service, item.id, 1);
  const d = (await service.detail('t1', item.id))!;
  const openedId = d.stock.find((s) => s.openedAt)!.lotId!;
  await store.setLotExpiry('t1', openedId, { expiresAt: new Date(Date.now() - 60_000).toISOString(), expiresOn: '2026-01-01', by: 'u1', at: new Date().toISOString() });
  const view = (await service.list('t1'))[0]!;
  assert.equal(view.onHand, 9, '帳簿の数は残す（自動で廃棄にしない。Q-392）');
  assert.equal(view.expired, 4);
  assert.equal(view.available, 5);
  assert.equal(view.opened ?? 0, 0);
  const r = await use(service, item.id, 1);
  assert.deepEqual(r.moves.map((m) => `${m.kind} ${m.delta}`), ['open -5', 'open 5', 'out -1'], '切れた開封品からは使わない');
  assert.notEqual(r.moves[2]!.lotId, openedId);
});

test('開封品を捨てた分は使う速さに数え、ほかの廃棄は数えない', async () => {
  const { service, store } = setup();
  const item = await vial(service);
  await use(service, item.id, 1);
  const d = (await service.detail('t1', item.id))!;
  const opened = d.stock.find((s) => s.openedAt)!.lot!;
  await use(service, item.id, 4, { purpose: 'disposal', lot: opened });
  await use(service, item.id, 5, { purpose: 'disposal', lot: 'L1' });
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const until = new Date(Date.now() + 86_400_000).toISOString();
  assert.equal((await store.usageByItem('t1', since, until)).get(item.id), 5, '使った 1 回＋開封品を捨てた 4 回。未開封の廃棄 5 回は数えない');
});

test('廃棄でロットを選ばなければ、期限の切れた開封品から捨てる（開けない）', async () => {
  const { service, store } = setup();
  const item = await vial(service);
  await use(service, item.id, 1);
  const openedId = (await service.detail('t1', item.id))!.stock.find((s) => s.openedAt)!.lotId!;
  await store.setLotExpiry('t1', openedId, { expiresAt: new Date(Date.now() - 60_000).toISOString(), expiresOn: '2026-01-01', by: 'u1', at: new Date().toISOString() });
  const r = await use(service, item.id, 4, { purpose: 'disposal' });
  assert.deepEqual(r.moves.map((m) => `${m.kind} ${m.delta} ${m.lotId === openedId ? '開封品' : m.lot}`), ['out -4 開封品']);
  assert.equal(r.item.onHand, 5);
  assert.equal(r.item.expired, 0);
});

test('開封後の期限の無い品目は、使っても開けない（いままでどおり）', async () => {
  const { service } = setup();
  const item = await vial(service, { openLifeHours: null });
  const r = await use(service, item.id, 1);
  assert.deepEqual(r.moves.map((m) => `${m.kind} ${m.delta}`), ['out -1']);
  const p = await service.openPack('t1', 'u1', { itemId: item.id });
  assert.ok(!p.ok && /開封後の期限がありません/.test(p.error));
});
