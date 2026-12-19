/**
 * @file 在庫の品目の区分・消費税率・販売品の在庫額（仕様書 第29.6.1節、Q-242）の単体テスト。
 *
 * 区分は 4 つに固定し、作るときに省けば販売価格の有無で決めること、取り込みの区分と税率の読み方、
 * 販売品の在庫額（在庫 − 期限切れ × 販売価格。税込と税抜を税率ごとに直す。価格の無い品目は数えず数を返す）を確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inventorySaleValue, inventoryTaxReview, TAX_RATE_TABLE, type InventoryItemView } from '@m2office/shared';
import { InventoryService, MemoryInventoryStore, type Repository } from '../src/index.js';
import { kindOf, taxCategoryOfText } from '../src/inventory/service.js';

const view = (o: Partial<InventoryItemView>): InventoryItemView => ({
  id: 'x', name: 'x', publicName: '', sku: '', category: '', kind: 'sale', taxCategory: 'standard', taxRate: 10, unit: '個', packUnit: '', packSize: null, price: 1000,
  priceTaxIncluded: true, employeePrice: null, photoFileId: null, lowThreshold: null, supplierId: null, leadDays: null, note: '', status: 'active',
  codes: [], updatedAt: '', onHand: 10, reserved: 0, expired: 0, available: 10, low: false, nearestExpiry: null, ...o,
});

test('取り込みの区分は 4 つのどれかにし、どれでもなければその他。税率は消費税の区分に直して読む', () => {
  assert.equal(kindOf('販売品'), 'sale');
  assert.equal(kindOf('商品'), 'sale');
  assert.equal(kindOf('消耗品'), 'supply');
  assert.equal(kindOf('原材料'), 'material');
  assert.equal(kindOf('材料'), 'material');
  assert.equal(kindOf('化粧品'), 'other');
  for (const v of ['8%', '8', '８％', '8.0%', '1%', '1', '0.08', '0.01', '軽減税率', '8%（軽減）', '飲食料品']) assert.equal(taxCategoryOfText(v), 'food', v);
  for (const v of ['10', '10%', '10.0%', '0.1', '標準']) assert.equal(taxCategoryOfText(v), 'standard', v);
  assert.equal(taxCategoryOfText('8%（新聞）'), 'news');
  for (const v of ['不明', '18%', '5%', '']) assert.equal(taxCategoryOfText(v), null, v);
});

test('品目の税率は、区分と法令の表と今日の日付から引く（表が変われば、品目を直さずに変わる）', async () => {
  const store = new MemoryInventoryStore();
  const repo = { getTenantSettings: async () => ({ inventory: { enabled: true, features: {}, lowDefault: 0 } }), appendAudit: async () => undefined } as unknown as Repository;
  const service = new InventoryService({ store, repo });
  store.rates = [{ category: 'standard', rate: 10, from: '2019-10-01' }, { category: 'food', rate: 8, from: '2019-10-01' }, { category: 'news', rate: 8, from: '2019-10-01' }, { category: 'exempt', rate: 0, from: '2019-10-01' }];
  const r = await service.saveItem('t1', 'u1', { name: 'クッキー', kind: 'sale', price: 1080, taxCategory: 'food' });
  assert.ok('item' in r && r.item.taxRate === 8);
  store.rates = [...store.rates, { category: 'food', rate: 1, from: '2020-01-01' }];
  const got = await store.getItem('t1', r.item.id);
  assert.deepEqual([got!.taxCategory, got!.taxRate, got!.price], ['food', 1, 1080], '税込の販売価格は変えない');
  assert.equal((await store.listItems('t1'))[0]!.taxRate, 1);
});

test('税率が変わる日の 60 日前から 30 日後まで、税込で価格を入れた軽減の販売品を見直しに挙げる', () => {
  const items = [
    view({ id: 'a', name: 'クッキー', taxCategory: 'food', updatedAt: '2026-12-01T00:00:00.000Z' }),
    view({ id: 'b', name: '税抜の品', taxCategory: 'food', priceTaxIncluded: false, updatedAt: '2026-12-01T00:00:00.000Z' }),
    view({ id: 'c', name: '標準の品', updatedAt: '2026-12-01T00:00:00.000Z' }),
    view({ id: 'd', name: '新聞', taxCategory: 'news', updatedAt: '2026-12-01T00:00:00.000Z' }),
    view({ id: 'e', name: '直した品', taxCategory: 'food', updatedAt: '2027-04-02T00:00:00.000Z' }),
    view({ id: 'f', name: '価格なし', taxCategory: 'food', price: null, updatedAt: '2026-12-01T00:00:00.000Z' }),
  ];
  const at = (day: string) => inventoryTaxReview(items, day, TAX_RATE_TABLE);
  assert.equal(at('2026-12-19'), null);
  assert.deepEqual(at('2027-02-01'), { on: '2027-04-01', before: 8, after: 1, items: [{ id: 'a', name: 'クッキー' }] });
  assert.equal(at('2027-04-20')!.items.length, 1);
  assert.equal(at('2027-05-02'), null);
  assert.deepEqual([at('2029-03-01')!.on, at('2029-03-01')!.before, at('2029-03-01')!.after, at('2029-03-01')!.items.length], ['2029-04-01', 1, 8, 2], '戻るときも');
});

test('販売品の在庫額: 在庫 − 期限切れ × 販売価格。税込と税抜を税率ごとに直し、販売品のほか・止めた品目・価格の無い品目は数えない', () => {
  const v = inventorySaleValue([
    view({ id: 'a', price: 1100, onHand: 10, expired: 2 }), // 税込 8,800
    view({ id: 'b', price: 1080, taxCategory: 'food', taxRate: 8, onHand: 5 }), // 税込 5,400（8%）
    view({ id: 'c', price: 1000, priceTaxIncluded: false, onHand: 3 }), // 税抜 3,000
    view({ id: 'd', kind: 'supply', price: 500, onHand: 100 }),
    view({ id: 'e', status: 'stopped', onHand: 1 }),
    view({ id: 'f', price: null }),
  ], 'floor');
  assert.equal(v.counted, 3);
  assert.equal(v.noPrice, 1);
  // 10% 税込 8,800 → 税 800、8% 税込 5,400 → 税 400、10% 税抜 3,000 → 税 300
  assert.equal(v.withTax, 8800 + 5400 + 3300);
  assert.equal(v.withoutTax, 8000 + 5000 + 3000);
});
