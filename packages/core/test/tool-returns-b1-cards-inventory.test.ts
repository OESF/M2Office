/**
 * @file 段 B1 の道具（名刺・在庫・契約・会員の読む道具 15）の返すものの定義の単体テスト（仕様書 第54.4.2節・第54.4.4節）。
 *
 * - どの道具も返すものの定義を持ち、どの項目にも説明がある
 * - 見本のデータ（メモリの店とサービス）で、行えたときと行えなかったとき（業務を切った会社・見つからない・1 つに決まらない）の両方を呼び、
 *   返したものが定義に合う（合わなければテストが落ちる）
 * - 一覧と 1 件の結果が記録の ID を返し、候補は共通の形（`id`・`label`）で返す（Q-464）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TENANT_SETTINGS, EMPTY_CARD_FIELDS, type Contact, type ContactCard, type ContactChange, type TenantSettings,
} from '@m2office/shared';
import {
  CARD_TOOLS, CONTRACT_TOOLS, CardService, ContractService, INVENTORY_TOOLS, InventoryMarketService, InventoryService, MEMBER_TOOLS,
  MemberService, MemoryContractStore, MemoryFileStore, InventoryEvents, MemoryInventoryStore, MemoryMarketStore, MemoryMemberStore, MockLineVerifier,
  MockWorkspaceConnector, checkToolReturns, inventoryAccess, type Repository, type Tool, type ToolContext,
} from '../src/index.js';
import type { LlmProvider } from '../src/llm/provider.js';
import type { ResearchProvider } from '../src/research/provider.js';

/** 担当の道具（第54.4.4節の B1 のうち、名刺・在庫・契約・会員）。 */
const NAMES = [
  'contacts.search', 'contacts.get', 'contacts.changes', 'card.read',
  'inventory.search', 'inventory.history', 'inventory.orders', 'inventory.forecast', 'inventory.use_order', 'inventory.transfer_plan', 'inventory.event_outlook', 'inventory.market', 'inventory.check_market', 'inventory.read_slip',
  'contracts.find', 'members.find',
];
const TOOLS = new Map<string, Tool>([...CARD_TOOLS, ...INVENTORY_TOOLS, ...CONTRACT_TOOLS, ...MEMBER_TOOLS].map((t) => [t.name, t]));

/** 道具を呼び、返したものが定義に合うことを確かめる。 */
const call = async (name: string, args: Record<string, unknown>, ctx: ToolContext) => {
  const tool = TOOLS.get(name)!;
  const out = await tool.invoke(args, ctx);
  assert.deepEqual(checkToolReturns(tool.returns!, out), [], `${name} が約束と違う形で返しました`);
  return out as Record<string, any>;
};

/** 行えたことを確かめる（`available` が false でない）。 */
const ok = (out: Record<string, any>, what: string) => assert.notEqual(out['available'], false, `${what}: ${out['reason'] ?? ''}`);

/** 画像の推論の見本（答えの文を決めて返す）。 */
const imageLlm = (text: string): LlmProvider => ({
  name: 'gemini', complete: async () => ({ text: '', tokensUsed: 0 }), extractFromImage: async () => ({ text, tokensUsed: 1 }),
} as unknown as LlmProvider);

/** ファイルの置き場と、そのファイルの記録を持つ文脈の部品。 */
async function fileParts() {
  const files = new MemoryFileStore();
  const metas = new Map<string, Record<string, unknown>>();
  const put = async (id: string, kind: string) => {
    metas.set(id, { id, tenantId: 't1', ownerUserId: 'u1', name: `${id}.${kind}`, kind, mime: '', size: 3, sha256: '', origin: 'upload', runId: null, createdAt: '2026-12-13T00:00:00.000Z' });
    await files.put('t1', id, new Uint8Array([1, 2, 3]));
  };
  await put('img', 'png');
  await put('memo', 'txt');
  return { files, getFile: async (_t: string, id: string) => metas.get(id) ?? null };
}

test('担当の道具は、どれも返すものの定義を持ち、どの項目にも説明がある', () => {
  for (const n of NAMES) {
    const tool = TOOLS.get(n);
    assert.ok(tool?.returns, `${n} に返すものの定義がありません`);
    for (const [k, s] of Object.entries(tool!.returns!.properties)) assert.ok(s.description, `${n}.${k} に説明がありません`);
  }
});

// ---- 名刺 ----

const contact = (over: Partial<Contact> = {}): Contact => ({
  ...EMPTY_CARD_FIELDS, id: 'k1', tenantId: 't1', scope: 'company', ownerUserId: 'u1', note: '展示会で会った', status: 'active', trashedAt: null,
  createdBy: 'u1', createdAt: '2026-10-01T00:00:00Z', updatedBy: 'u1', updatedAt: '2026-10-01T00:00:00Z',
  name: '佐野 毅', nameKana: 'さの つよし', company: '株式会社サンプル', department: '営業部', title: '課長',
  phones: [{ kind: 'main', number: '03-1111-2222' }], emails: ['sano@sample.example'], address: '東京都千代田区1-1',
  english: { name: 'Tsuyoshi Sano', company: 'Sample Inc.', department: 'Sales', title: 'Manager', address: '' }, related: ['サンプル物流'], products: ['見本の箱'],
  backText: '当社はサンプルの会社です', ...over,
});

/** 名刺の置き場（メモリ。道具が使うものだけ）。 */
class FakeContactStore {
  contacts = new Map<string, Contact>([['k1', contact()], ['k2', contact({ id: 'k2', name: '田中 一郎', english: undefined, related: undefined, products: undefined, backText: undefined })]]);
  cards: ContactCard[] = [
    { id: 'cc1', tenantId: 't1', contactId: 'k1', scope: 'company', ownerUserId: 'u1', batchId: 'b', seq: 0, frontFileId: null, backFileId: null, frontRotation: 0, backRotation: 0, frontCorners: null, backCorners: null, paired: false, status: 'done', failureReason: null, extracted: { ...EMPTY_CARD_FIELDS, name: '佐野 毅', company: '株式会社むかし', title: '係長' }, corrected: {}, receivedOn: '2025-04-01', createdAt: '2025-04-01T00:00:00Z' },
    { id: 'cc2', tenantId: 't1', contactId: 'k1', scope: 'company', ownerUserId: 'u2', batchId: 'b', seq: 1, frontFileId: null, backFileId: null, frontRotation: 0, backRotation: 0, frontCorners: null, backCorners: null, paired: false, status: 'done', failureReason: null, extracted: null, corrected: {}, receivedOn: '2026-10-01', createdAt: '2026-10-01T00:00:00Z' },
  ];
  changes: ContactChange[] = [{
    id: 'ch1', contactId: 'k1', source: 'mail_signature', occurredAt: new Date(Date.now() - 86_400_000).toISOString(), revertedAt: null, createdAt: new Date().toISOString(),
    fields: { title: { before: '係長', after: '課長' }, phones: { before: [{ kind: 'main', number: '03-0000-0000' }], after: [{ kind: 'main', number: '03-1111-2222' }] } },
  }];
  async listContacts(_w: unknown, q: { q?: string; limit?: number }) {
    return [...this.contacts.values()].filter((c) => !q.q || `${c.name} ${c.company}`.includes(q.q)).slice(0, q.limit).map((c) => ({ id: c.id, lastReceivedOn: c.id === 'k1' ? '2026-10-01' : null }));
  }
  async getContact(_w: unknown, id: string) { return this.contacts.get(id) ?? null; }
  async listCardsOfContact(_w: unknown, id: string) { return this.cards.filter((c) => c.contactId === id); }
  async listChanges() { return this.changes; }
}

async function cardsCtx(on = true, llm: LlmProvider = imageLlm('{"isCard": false}')): Promise<ToolContext> {
  const store = new FakeContactStore();
  const { files, getFile } = await fileParts();
  const repo = {
    getFile, listApprovalsForFileInput: async () => [],
    listUsers: async () => [{ id: 'u1', displayName: '総務' }, { id: 'u2', displayName: '営業' }],
  } as unknown as Repository;
  const service = new CardService({ store: store as never, repo, files, llmFor: async () => llm });
  return {
    tenantId: 't1', userId: 'u1', runId: 'r1', repo, files,
    cards: { service, store: store as never, llm, access: async () => (on ? { defaultScope: 'company' as const } : null) },
  } as unknown as ToolContext;
}

test('名刺の読む道具: 行えたときと行えなかったときの両方が約束に合う', async () => {
  const ctx = await cardsCtx();
  const found = await call('contacts.search', { query: '佐野' }, ctx);
  ok(found, 'contacts.search');
  assert.equal(found['items'].length, 1);
  assert.equal(found['items'][0].contactId, 'k1');
  const all = await call('contacts.search', {}, ctx);
  assert.equal(all['items'].length, 2);
  assert.equal(all['items'][1].lastReceivedOn, null);
  const none = await call('contacts.search', { query: 'いない人' }, ctx);
  assert.equal(none['count'], 0);

  const one = await call('contacts.get', { contactId: 'k1' }, ctx);
  ok(one, 'contacts.get');
  assert.equal(one['contact'].contactId, 'k1');
  assert.equal(one['history'].length, 1, '以前の会社の名刺');
  assert.deepEqual(one['exchanges'].map((x: { cardId: string; mine: boolean }) => [x.cardId, x.mine]), [['cc1', true], ['cc2', false]]);
  const plain = await call('contacts.get', { contactId: 'k2' }, ctx);
  assert.equal(plain['contact'].english, null);
  const missing = await call('contacts.get', { contactId: 'no-such' }, ctx);
  assert.equal(missing['available'], false);

  const changes = await call('contacts.changes', {}, ctx);
  ok(changes, 'contacts.changes');
  assert.equal(changes['items'].length, 1);
  assert.deepEqual(changes['items'][0].changes.map((c: { field: string }) => c.field), ['役職', '電話']);

  const off = await cardsCtx(false);
  for (const [name, args] of [['contacts.search', {}], ['contacts.get', { contactId: 'k1' }], ['contacts.changes', {}], ['card.read', { fileId: 'img' }]] as const) {
    const r = await call(name, args, off);
    assert.equal(r['available'], false, `${name} は名刺管理を切った会社では行えない`);
  }
});

test('名刺の読み取り: 読めたとき（何枚も写っている）・名刺でないとき・ファイルが違うとき・推論が無いとき', async () => {
  const two = JSON.stringify({ isCard: true, cards: [
    { name: '田中', company: 'A社', phones: [{ kind: 'mobile', number: '090-1111-2222' }], textTop: 'up', corners: [[100, 100], [100, 450], [300, 450], [300, 100]] },
    { name: '佐藤', company: 'A社', textTop: 'down' },
  ] });
  const read = await call('card.read', { fileId: 'img' }, await cardsCtx(true, imageLlm(two)));
  ok(read, 'card.read');
  assert.equal(read['isCard'], true);
  assert.equal(read['fields'].name, '田中');
  assert.equal(read['cards'].length, 2);

  const notCard = await call('card.read', { fileId: 'img' }, await cardsCtx(true, imageLlm('{"isCard": false}')));
  assert.equal(notCard['available'], false, '名刺として読めなければ行えなかったとして返す');
  assert.equal(notCard['isCard'], false);
  assert.match(notCard['reason'], /名刺と見分けられない/);

  const ctx = await cardsCtx();
  assert.equal((await call('card.read', { fileId: 'memo' }, ctx))['available'], false);
  assert.equal((await call('card.read', { fileId: 'no-such' }, ctx))['available'], false);
  const noVision = await call('card.read', { fileId: 'img' }, await cardsCtx(true, { name: 'gemini', complete: async () => ({ text: '', tokensUsed: 0 }) } as unknown as LlmProvider));
  assert.equal(noVision['available'], false);
});

// ---- 在庫 ----

const research = (): ResearchProvider => ({
  name: 'gemini',
  research: async () => ({ source: 'gemini', text: 'A 店 1,980 円（税込）', sources: [{ title: 'a.example', url: 'https://a.example/x' }], queries: [], tokensUsed: 1 }),
});
const textLlm = (answer: unknown): LlmProvider => ({ name: 'gemini', complete: async () => ({ text: JSON.stringify(answer), tokensUsed: 1 }) } as unknown as LlmProvider);

async function inventorySetup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    inventory: { ...DEFAULT_TENANT_SETTINGS.inventory, enabled: true, lowDefault: 5, features: { ...DEFAULT_TENANT_SETTINGS.inventory.features, lots: true, reserve: true } },
  };
  const { files, getFile } = await fileParts();
  const repo = {
    getTenantSettings: async () => settings, listUserGroupIds: async () => [], appendAudit: async () => undefined,
    listUsers: async () => [{ id: 'u1', roles: ['member'] }], getFile, listApprovalsForFileInput: async () => [],
  } as unknown as Repository;
  const service = new InventoryService({ store: new MemoryInventoryStore(), repo });
  const events = new InventoryEvents({ service, repo });
  const market = new InventoryMarketService({
    inventory: service, repo, store: new MemoryMarketStore(), research: async () => research(),
    llm: async () => textLlm({ offers: [{ source: 1, shop: 'A 店', price: 1980, taxIncluded: true }] }),
  });
  let slipText = JSON.stringify({ isSlip: true, supplier: '〇〇商事', date: '2026-12-01', lines: [{ name: 'トナー 黒', sku: 'TN-1', code: '', qty: 2, unit: '箱', lot: 'L1', expiresOn: '2027-01-31', unitPrice: '2500' }] });
  const ctx = {
    tenantId: 't1', userId: 'u1', runId: 'r1', repo, files,
    inventory: { service, market, events, llm: async () => imageLlm(slipText), access: () => inventoryAccess(repo)('t1', 'u1') },
  } as unknown as ToolContext;

  // 品目: 販売品（相場を調べる）・消耗品 2 つ（名前が似ていて 1 つに決まらない）・開封すると期限が変わるもの
  const save = async (input: Record<string, unknown>) => {
    const r = await service.saveItem('t1', 'u1', input);
    assert.ok('item' in r, JSON.stringify(r));
    return r.item;
  };
  const sup = await service.saveSupplier('t1', { name: '〇〇商事', method: 'web', contact: 'https://shop.example', leadDays: 3 });
  assert.ok('id' in sup);
  const cream = await save({ name: 'ハンドクリーム 50g', kind: 'sale', price: 2000, maker: '見本化粧品', supplierId: sup.id });
  const paperA = await save({ name: 'コピー用紙 A4', kind: 'supply', supplierId: sup.id });
  await save({ name: 'コピー用紙 B5', kind: 'supply' });
  const serum = await save({ name: '美容液', kind: 'supply', openLifeHours: 672 });
  await service.recordMove('t1', 'u1', { kind: 'in', itemId: cream.id, qty: 10, lot: 'C1', expiresOn: '2027-01-31' });
  await service.recordMove('t1', 'u1', { kind: 'out', itemId: cream.id, qty: 7, purpose: 'sale' });
  await service.recordMove('t1', 'u1', { kind: 'in', itemId: paperA.id, qty: 20 });
  await service.recordMove('t1', 'u1', { kind: 'out', itemId: paperA.id, qty: 18 });
  await service.recordMove('t1', 'u1', { kind: 'in', itemId: serum.id, qty: 3, lot: 'S1', expiresOn: '2027-06-30' });
  await service.recordMove('t1', 'u1', { kind: 'out', itemId: serum.id, qty: 1 });
  const order = await service.createOrder('t1', 'u1', { supplierId: sup.id, lines: [{ itemId: paperA.id, qty: 10 }], status: 'ordered' });
  assert.ok(!('error' in order));
  return { ctx, service, events, setSlip: (t: string) => { slipText = t; }, turnOff: () => { settings = { ...settings, inventory: { ...settings.inventory, enabled: false } }; }, setMarket: (on: boolean) => { settings = { ...settings, inventory: { ...settings.inventory, features: { ...settings.inventory.features, market: on } } }; } };
}

test('在庫の読む道具: 行えたときの結果が約束に合い、記録の ID を返す', async () => {
  const s = await inventorySetup();
  const found = await call('inventory.search', {}, s.ctx);
  ok(found, 'inventory.search');
  assert.ok(found['items'].length >= 4);
  assert.ok(found['items'].every((i: { itemId: string }) => i.itemId));
  assert.ok(found['items'].some((i: { openLife?: string }) => i.openLife), '開封すると期限が変わる品目');
  assert.equal((await call('inventory.search', { query: 'いない品目' }, s.ctx))['count'], 0);

  const history = await call('inventory.history', { query: 'ハンドクリーム' }, s.ctx);
  ok(history, 'inventory.history');
  assert.ok(history['moves'].length > 0);
  const allHistory = await call('inventory.history', { kind: 'out' }, s.ctx);
  assert.ok(allHistory['moves'].length > 0);

  ok(await call('inventory.use_order', {}, s.ctx), 'inventory.use_order');
  // 会社の行事（第29.25.4節）。行事が無ければ空、名前が当たらなければ理由と、この先の行事を返す
  const noEvents = await call('inventory.event_outlook', { event: '' }, s.ctx);
  ok(noEvents, 'inventory.event_outlook');
  assert.ok(noEvents['count'] === 0 && noEvents['note']);
  const ahead = (n: number) => new Date(Date.now() + 9 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
  const added = await s.events.add('t1', 'u1', { name: '創業祭', startDate: ahead(5), endDate: ahead(7), about: '', closed: false });
  assert.ok('event' in added);
  const creamId = found['items'].find((i: { name: string }) => i.name.startsWith('ハンドクリーム')).itemId as string;
  await s.events.setItem('t1', 'u1', added.event, creamId, { related: true, times: 3 });
  const outlook = await call('inventory.event_outlook', { event: '創業' }, s.ctx);
  ok(outlook, 'inventory.event_outlook');
  assert.deepEqual(outlook['events'][0].items.map((i: { itemId: string; times: number; basis: string }) => [i.itemId, i.times, i.basis]), [[creamId, 3, '聞いた倍率']]);
  assert.ok(outlook['events'][0].items[0].need, '使っている品目には、行事の間に使う見込みを返す');
  const missing = await call('inventory.event_outlook', { event: '雪まつり' }, s.ctx);
  assert.match(missing['reason'], /入っていません/);
  assert.deepEqual(missing['candidates'].map((c: { id: string }) => c.id), [added.event.id]);
  // 倉庫が 1 つなら使えない。2 つになれば、案と「移さない」組を返す（第29.25.3節）
  assert.match((await call('inventory.transfer_plan', {}, s.ctx))['reason'], /倉庫が 1 つだけ/);
  const shop = await s.service.addLocation('t1', '本店');
  assert.ok('id' in shop);
  const paper = found['items'].find((i: { name: string }) => i.name === 'コピー用紙 B5').itemId as string;
  const main = (await s.service.locations('t1')).find((l) => l.warehouse !== '本店')!;
  await s.service.recordMove('t1', 'u1', { kind: 'in', itemId: paper, qty: 200, locationId: main.id });
  await s.service.recordMove('t1', 'u1', { kind: 'in', itemId: paper, qty: 28, locationId: shop.id });
  await s.service.recordMove('t1', 'u1', { kind: 'out', itemId: paper, qty: 28, locationId: shop.id, purpose: 'internal' });
  const transfers = await call('inventory.transfer_plan', {}, s.ctx);
  ok(transfers, 'inventory.transfer_plan');
  assert.deepEqual(transfers['groups'].map((g: { from: string; to: string; lines: { name: string; qty: string }[] }) => [g.from, g.to, g.lines.map((l) => `${l.name} ${l.qty}`)]), [[main.warehouse, '本店', ['コピー用紙 B5 14 個']]]);
  await s.service.skipTransfer('t1', 'u1', { from: main.warehouse, to: '本店' }, true);
  const none = await call('inventory.transfer_plan', {}, s.ctx);
  ok(none, 'inventory.transfer_plan');
  assert.deepEqual([none['groups'], none['skipped'].length], [[], 1]);
  const orders = await call('inventory.orders', {}, s.ctx);
  ok(orders, 'inventory.orders');
  assert.equal(orders['orders'].length, 1);
  assert.match(orders['orders'][0].number, /^PO-/);
  assert.equal((await call('inventory.orders', { item: 'コピー用紙 A4' }, s.ctx))['orders'].length, 1);

  // 30 件を超えても、いちばん古くて遅れている発注を落とさず、切った件数を伝える
  const made = (n: number, late?: number) => ({
    number: `PO-${n}`, supplierName: '見本商会', method: 'email', status: 'ordered', orderedAt: null, dueOn: null, lines: [], ...(late ? { overdueDays: late } : {}),
  });
  const many = [...Array.from({ length: 32 }, (_, i) => made(i + 1)), made(33, 2), made(34, 9)];
  const service = s.service;
  const real = service.orders.bind(service);
  service.orders = async () => many as never;
  const long = await call('inventory.orders', {}, s.ctx);
  service.orders = real;
  assert.equal(long['orders'].length, 30);
  assert.deepEqual(long['orders'].slice(0, 3).map((o: { number: string }) => o.number), ['PO-34', 'PO-33', 'PO-1']);
  assert.match(long['note'], /ほかに 4 件/);

  const forecast = await call('inventory.forecast', { all: true }, s.ctx);
  ok(forecast, 'inventory.forecast');
  assert.ok(forecast['items'].length > 0);

  const unchecked = await call('inventory.market', {}, s.ctx);
  ok(unchecked, 'inventory.market');
  assert.equal(unchecked['items'][0].status, 'unchecked');
  assert.ok(unchecked['items'][0].itemId);
  const checked = await call('inventory.check_market', { query: 'ハンドクリーム' }, s.ctx);
  ok(checked, 'inventory.check_market');
  assert.equal(checked['checked'], true);
  assert.ok(checked['item'].itemId);
  const market = await call('inventory.market', {}, s.ctx);
  assert.equal(market['items'][0].status, checked['item'].status, '調べた結果を覚えている');

  const slip = await call('inventory.read_slip', { fileId: 'img' }, s.ctx);
  ok(slip, 'inventory.read_slip');
  assert.equal(slip['isSlip'], true);
  assert.equal(slip['lines'].length, 1);
});

test('在庫の読む道具: 行えなかったとき（切った会社・見つからない・1 つに決まらない・読めない）も約束に合う', async () => {
  const s = await inventorySetup();
  // 1 つに決まらなければ、共通の候補の形（id・label）で返す
  const ambiguous = await call('inventory.history', { query: 'コピー用紙' }, s.ctx);
  assert.equal(ambiguous['available'], false);
  assert.deepEqual(ambiguous['candidates'].map((c: { label: string }) => c.label).sort(), ['コピー用紙 A4', 'コピー用紙 B5']);
  assert.ok(ambiguous['candidates'].every((c: { id: string }) => c.id));
  const missing = await call('inventory.history', { query: 'いない品目' }, s.ctx);
  assert.equal(missing['available'], false, '品目が無いのに空の記録を返さない');
  assert.match(missing['reason'], /見つかりませんでした/);
  const orderAmbiguous = await call('inventory.orders', { item: 'コピー用紙' }, s.ctx);
  assert.equal(orderAmbiguous['available'], false, '品目が決まらないのに空の発注を返さない');
  assert.equal(orderAmbiguous['candidates'].length, 2);
  assert.equal((await call('inventory.orders', { item: 'いない品目' }, s.ctx))['available'], false);
  const notSale = await call('inventory.check_market', { query: 'コピー用紙 A4' }, s.ctx);
  assert.equal(notSale['available'], false);
  assert.equal(notSale['checked'], false);
  assert.equal((await call('inventory.check_market', { query: 'いない品目' }, s.ctx))['available'], false);
  assert.equal((await call('inventory.market', { kind: 'purchase' }, s.ctx))['available'], false, '仕入れの相場は管理者だけ');
  s.setSlip('{"isSlip": false}');
  const notSlip = await call('inventory.read_slip', { fileId: 'img' }, s.ctx);
  assert.equal(notSlip['available'], false, '納品書として読めなければ行えなかったとして返す');
  assert.equal(notSlip['isSlip'], false);
  assert.equal((await call('inventory.read_slip', { fileId: 'memo' }, s.ctx))['available'], false);
  s.setMarket(false);
  assert.equal((await call('inventory.market', {}, s.ctx))['available'], false);
  assert.equal((await call('inventory.check_market', { query: 'ハンドクリーム' }, s.ctx))['available'], false);
  s.turnOff();
  for (const name of ['inventory.search', 'inventory.history', 'inventory.orders', 'inventory.forecast', 'inventory.use_order', 'inventory.transfer_plan', 'inventory.event_outlook', 'inventory.market', 'inventory.check_market', 'inventory.read_slip']) {
    const r = await call(name, { query: 'ハンドクリーム', fileId: 'img' }, s.ctx);
    assert.equal(r['available'], false, `${name} は在庫管理を切った会社では行えない`);
  }
});

// ---- 契約・会員 ----

test('契約の台帳を引く: 記録の ID と画面の場所を返し、切った会社では行えない', async () => {
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, contracts: { enabled: true, storage: null } };
  const repo = {
    listUsers: async () => [{ id: 'u1', displayName: '総務', roles: ['member'], status: 'active' }],
    findUserById: async () => ({ id: 'u1', displayName: '総務', roles: ['member'], status: 'active' }),
    getTenantSettings: async () => settings, appendAudit: async () => undefined, listUserGroupIds: async () => [],
  } as unknown as Repository;
  const service = new ContractService({ store: new MemoryContractStore(), repo, files: new MemoryFileStore(), drive: new MockWorkspaceConnector().drive, llmFor: async () => null });
  const u1 = { tenantId: 't1', userId: 'u1' };
  await service.create(u1, { party: '株式会社ベータ保守', title: 'サーバー保守契約', startOn: '2027-04-01', endOn: '2028-03-31', autoRenew: true, noticeDays: 90, renewMonths: 12 });
  await service.create(u1, { party: '株式会社ガンマ', title: '秘密保持契約書' });
  const ctx = (on: boolean) => ({ tenantId: 't1', userId: 'u1', contracts: { service, access: async () => (on ? settings.contracts : null) } }) as unknown as ToolContext;
  const found = await call('contracts.find', {}, ctx(true));
  ok(found, 'contracts.find');
  assert.equal(found['contracts'].length, 2);
  for (const c of found['contracts']) assert.equal(c.path, `/contracts/${encodeURIComponent(c.id)}`, 'ID と画面の場所の両方を返す');
  assert.equal((await call('contracts.find', { query: '保守', dueWithinDays: 3650 }, ctx(true)))['count'], 1);
  settings = { ...settings, contracts: { enabled: false, storage: null } };
  assert.equal((await call('contracts.find', {}, ctx(false)))['available'], false);
});

test('会員を引く: 記録の ID を返し、1 人に決まらなければ候補の全員を members で返す。切った会社では行えない', async () => {
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, members: { ...DEFAULT_TENANT_SETTINGS.members, enabled: true } };
  const repo = {
    listUsers: async () => [{ id: 'u1', roles: ['member'], status: 'active' }],
    findUserById: async () => ({ id: 'u1', roles: ['member'], status: 'active' }),
    getTenantSettings: async () => settings, listTenantIds: async () => ['t1'], listUserGroupIds: async () => [], appendAudit: async () => undefined,
  } as unknown as Repository;
  const service = new MemberService({ store: new MemoryMemberStore(), repo, lineFor: () => new MockLineVerifier() });
  const u1 = { tenantId: 't1', userId: 'u1' };
  for (const nickname of ['たなか', 'たなかじろう', 'すずき']) assert.ok(!('error' in (await service.create(u1, { nickname }))));
  const ctx = (on: boolean) => ({ tenantId: 't1', userId: 'u1', members: { service, access: async () => (on ? settings.members : null) } }) as unknown as ToolContext;
  const all = await call('members.find', { order: 'points' }, ctx(true));
  ok(all, 'members.find');
  assert.equal(all['total'], 3);
  for (const m of all['members']) assert.equal(m.path, `/members/${encodeURIComponent(m.id)}`, 'ID と画面の場所の両方を返す');
  const many = await call('members.find', { query: 'たなか' }, ctx(true));
  assert.equal(many['members'].length, 2);
  const one = await call('members.find', { query: '会員番号 3' }, ctx(true));
  assert.equal(one['members'][0].nickname, 'すずき');
  assert.equal((await call('members.find', { query: 'いない人' }, ctx(true)))['count'], 0);
  assert.equal((await call('members.find', {}, ctx(false)))['available'], false);
});
