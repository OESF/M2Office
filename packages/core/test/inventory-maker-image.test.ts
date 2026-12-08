/**
 * @file 品目のメーカーと画像（仕様書 第29.6.4節、Q-389）と、区分の「備品」（第29.6.1節）の単体テスト。
 *
 * メーカーを保存し、探す・取り込み・書き出しで使うこと、画像を入れる・入れ替える・外す・削除で消すこと、
 * JPEG と PNG だけを受けて大きすぎる画像を断ること、Web への公開ではメーカーと画像を選んだときだけ出し、
 * 公開の中身に入っている画像だけを鍵で読めること、公開のデータでは画像の ID を URL に置き換えることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import {
  InventoryPublisher, InventoryService, ITEM_IMAGE_LIMITS, MemoryFileStore, MemoryInventoryStore, itemImageKey, publicSnapshotJson,
  renderPublicPage, type Repository,
} from '../src/index.js';
import { kindOf } from '../src/inventory/service.js';

function setup() {
  const settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    inventory: {
      ...DEFAULT_TENANT_SETTINGS.inventory, enabled: true, lowDefault: 3,
      features: { ...DEFAULT_TENANT_SETTINGS.inventory.features, publish: true },
    },
  };
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  const repo = {
    getTenantSettings: async () => settings, listUserGroupIds: async () => [],
    listUsers: async () => [{ id: 'u1', displayName: '管理 太郎' }], listTenantIds: async () => ['t1'],
    appendAudit: async (e: { action: string; detail: Record<string, unknown> }) => { audits.push(e); },
  } as unknown as Repository;
  const store = new MemoryInventoryStore();
  const files = new MemoryFileStore();
  const service = new InventoryService({ store, repo, files });
  const publisher = new InventoryPublisher({ store, service, repo });
  return { store, files, service, publisher, audits };
}

/** JPEG の先頭の印を付けた中身（大きさは `size`）。 */
const jpeg = (size = 100) => { const b = new Uint8Array(size); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const png = (size = 100) => { const b = new Uint8Array(size); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };

async function item(service: InventoryService, input: Record<string, unknown>) {
  const r = await service.saveItem('t1', 'u1', { name: '品目', ...input });
  assert.ok('item' in r, JSON.stringify(r));
  return r.item;
}

test('メーカー: 保存し、探す欄で当たり、取り込みの見出しを読み、書き出しに列を出す', async () => {
  const { service } = setup();
  const a = await item(service, { name: 'ハンドクリーム', maker: '  見本化粧品  ' });
  assert.equal(a.maker, '見本化粧品', '前後の空白を除く');
  const kept = await service.saveItem('t1', 'u1', { id: a.id, note: 'メモ' });
  assert.ok('item' in kept);
  assert.equal(kept.item.maker, '見本化粧品', '省けば変えない');
  assert.deepEqual((await service.list('t1', { q: '見本化粧' })).map((i) => i.name), ['ハンドクリーム'], 'メーカーで探せる');

  const r = await service.importRows('t1', 'u1', [['品名', '製造元'], ['日焼け止め', '見本製薬']]);
  assert.equal(r.mapping.find((m) => m.header === '製造元')?.field, 'maker');
  assert.equal((await service.list('t1', { q: '日焼け止め' }))[0]?.maker, '見本製薬');

  const out = await service.exportRows('t1', 'u1');
  const col = out.columns.indexOf('メーカー');
  assert.ok(col >= 0, '書き出しにメーカーの列');
  assert.ok(out.rows.some((row) => row[col] === '見本化粧品'));
});

test('区分の「備品」: 選べて、取り込みでは「備品」「什器」を備品と読む', async () => {
  const { service } = setup();
  const a = await item(service, { name: 'はさみ', kind: 'equipment' });
  assert.equal(a.kind, 'equipment');
  assert.equal(kindOf('備品'), 'equipment');
  assert.equal(kindOf('什器'), 'equipment');
  assert.equal(kindOf('消耗品'), 'supply');
  assert.equal(kindOf('よく分からない'), 'other');
});

test('画像: 入れる・入れ替える（前の画像を消す）・外す。JPEG と PNG だけで、大きすぎれば断る。監査ログに残す', async () => {
  const { service, files, audits } = setup();
  const a = await item(service, { name: 'ハンドクリーム' });
  const set = await service.setPhoto('t1', 'u1', a.id, jpeg(), jpeg(50));
  assert.ok('item' in set, JSON.stringify(set));
  const first = set.item.photoFileId!;
  assert.match(first, /^[0-9a-f]{24}$/);
  assert.equal((await service.photo('t1', a.id))?.mime, 'image/jpeg');
  assert.equal((await service.photo('t1', a.id, 's'))?.bytes.length, 50, '縮小は別に持つ');

  const again = await service.setPhoto('t1', 'u1', a.id, png(), png(40));
  assert.ok('item' in again);
  assert.notEqual(again.item.photoFileId, first, '入れ直すと ID が変わる');
  assert.equal(await files.get('t1', itemImageKey(first)), null, '前の画像は消す');
  assert.equal((await service.photo('t1', a.id))?.mime, 'image/png');

  assert.deepEqual(await service.setPhoto('t1', 'u1', a.id, new Uint8Array([1, 2, 3, 4, 5]), jpeg()), { error: '画像は JPEG か PNG にしてください' });
  assert.deepEqual(await service.setPhoto('t1', 'u1', a.id, jpeg(ITEM_IMAGE_LIMITS.imageBytes + 1), jpeg()), { error: '画像が大きすぎます（2 MB まで）' });
  assert.deepEqual(await service.setPhoto('t1', 'u1', 'none', jpeg(), jpeg()), { error: '品目が見つかりません' });

  const removed = await service.removePhoto('t1', 'u1', a.id);
  assert.ok('item' in removed);
  assert.equal(removed.item.photoFileId, null);
  assert.equal(await service.photo('t1', a.id), null);
  assert.deepEqual(audits.filter((e) => e.action === 'inventory.item.photo').map((e) => e.detail['set']), [true, true, false]);
  assert.ok(!JSON.stringify(audits).includes('255,216'), '画像そのものは残さない');
});

test('画像: 品目を削除すると画像も消し、取り消しても画像は戻らない', async () => {
  const { service, files } = setup();
  const a = await item(service, { name: '綿棒' });
  const set = await service.setPhoto('t1', 'u1', a.id, jpeg(), jpeg());
  assert.ok('item' in set);
  const id = set.item.photoFileId!;
  const del = await service.deleteItem('t1', 'u1', a.id);
  assert.ok('ok' in del);
  assert.equal(await files.get('t1', itemImageKey(id)), null);
  await service.restoreItem('t1', 'u1', del.item, del.purged);
  assert.equal((await service.list('t1')).find((i) => i.id === a.id)?.photoFileId, null);
});

test('Web への公開: メーカーと画像は選んだときだけ出し、公開の中身に入っている画像だけを鍵で読める', async () => {
  const { service, publisher } = setup();
  const a = await item(service, { name: 'ハンドクリーム', maker: '見本化粧品', price: 1200 });
  const b = await item(service, { name: 'マスク' });
  const c = await item(service, { name: '公開しない品目' });
  const shot = await service.setPhoto('t1', 'u1', a.id, jpeg(), jpeg(30));
  assert.ok('item' in shot);
  const hidden = await service.setPhoto('t1', 'u1', c.id, jpeg(), jpeg());
  assert.ok('item' in hidden);
  const imageId = shot.item.photoFileId!;

  const plain = await publisher.preview('t1', { itemIds: [a.id, b.id], fields: [], showCount: false });
  assert.ok(!('error' in plain));
  assert.ok(!JSON.stringify(plain).includes('見本化粧品') && !JSON.stringify(plain).includes(imageId), '選ばなければ出さない');

  const v = await publisher.create('t1');
  assert.ok(!('error' in v));
  const approved = await publisher.approve('t1', 'u1', v.publication.id, { itemIds: [a.id, b.id], fields: ['maker', 'image'], showCount: false });
  assert.ok(!('error' in approved));
  const key = approved.publication.key!;
  const snap = (await publisher.byKey(key))!;
  assert.deepEqual(snap.items.map((r) => [r.name, r.maker ?? null, r.image ?? null]), [['ハンドクリーム', '見本化粧品', imageId], ['マスク', null, null]]);

  assert.equal((await publisher.imageByKey(key, imageId, 's'))?.bytes.length, 30);
  assert.equal(await publisher.imageByKey(key, hidden.item.photoFileId!), null, '公開していない品目の画像は読めない');
  assert.equal(await publisher.imageByKey('x'.repeat(32), imageId), null, '鍵が違えば読めない');
  await publisher.stop('t1', 'u1', v.publication.id);
  assert.equal(await publisher.imageByKey(key, imageId), null, '止めたら読めない');

  const json = publicSnapshotJson(snap, key, 'https://acme.example');
  const row = json.items[0]!;
  assert.equal(row.image, undefined, '公開のデータに画像の ID をそのまま出さない');
  assert.equal(row.imageUrl, `https://acme.example/v1/public/inventory/${key}/images/${imageId}`);
  assert.equal(row.thumbnailUrl, `https://acme.example/v1/public/inventory/${key}/images/${imageId}?size=s`);

  const page = renderPublicPage(snap, key);
  assert.ok(page.includes(`<img src="/v1/public/inventory/${key}/images/${imageId}?size=s"`), '埋め込みのページに縮小を出す');
  assert.ok(page.includes('見本化粧品'));
  assert.ok(!page.includes('<script'), 'スクリプトを持たない');
});
