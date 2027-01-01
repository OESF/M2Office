/**
 * @file 段 B2 の道具（名刺・在庫・契約・会員の記録に書く道具 10）の返すものの定義の単体テスト（仕様書 第54.4.2節・第54.4.4節）。
 *
 * - どの道具も返すものの定義を持ち、どの項目にも説明がある
 * - 見本のデータ（メモリの店とサービス）で、行えたとき（記録が本当に書かれたこと）と、行えなかったとき
 *   （業務を切った会社・見つからない・1 つに決まらない・ID でも言葉でも指していない）の両方を呼び、返したものが定義に合う
 * - 記録の ID で指せば、言葉が 1 つに決まらなくても、その記録が書き換わる（Q-464）。候補は共通の形（`id`・`label`）で返す
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TENANT_SETTINGS, EMPTY_CARD_FIELDS, type Contact, type ContactCard, type TenantSettings,
} from '@m2office/shared';
import {
  CARD_TOOLS, CONTRACT_TOOLS, CardService, ContractService, GoogleContactsService, INVENTORY_TOOLS, InventoryBookings, InventoryService,
  MEMBER_TOOLS, MemberService, MemoryContractStore, MemoryFileStore, InventoryEvents, MemoryInventoryStore, MemoryMemberStore, MockLineVerifier,
  MockWorkspaceConnector, checkToolReturns, inventoryAccess, saveFile,
  type GoogleContactLink, type GoogleContactPrefs, type Repository, type Tool, type ToolContext, type WorkspaceConnector,
} from '../src/index.js';
import type { LlmProvider } from '../src/llm/provider.js';

/** 担当の道具（第54.4.4節の B2 のうち、名刺・在庫・契約・会員）。 */
const NAMES = [
  'contacts.save', 'contacts.google_push',
  'inventory.move', 'inventory.transfer_done', 'inventory.transfer_skip', 'inventory.event_add', 'inventory.event_cancel', 'inventory.event_move', 'inventory.event_item', 'inventory.record_order', 'inventory.reserve', 'inventory.receive_slip', 'inventory.mark_discontinued',
  'contracts.register', 'contracts.update', 'members.points',
];
const TOOLS = new Map<string, Tool>([...CARD_TOOLS, ...INVENTORY_TOOLS, ...CONTRACT_TOOLS, ...MEMBER_TOOLS].map((t) => [t.name, t]));

/** 道具を呼び、返したものが定義に合うことを確かめる。 */
const call = async (name: string, args: Record<string, unknown>, ctx: ToolContext) => {
  const tool = TOOLS.get(name)!;
  const out = await tool.invoke(args, ctx);
  assert.deepEqual(checkToolReturns(tool.returns!, out), [], `${name} が約束と違う形で返しました`);
  return out as Record<string, any>;
};

/** 候補が共通の形（`id`・`label`）であることを確かめ、名前を並べて返す。 */
const labels = (out: Record<string, any>) => {
  assert.ok(Array.isArray(out['candidates']), '候補を返す');
  for (const c of out['candidates']) assert.ok(typeof c.id === 'string' && c.id && typeof c.label === 'string' && c.label, '候補は id と label');
  return (out['candidates'] as { label: string }[]).map((c) => c.label).sort();
};

/** 画像の推論の見本（答えの文を決めて返す）。 */
const imageLlm = (text: () => string): LlmProvider => ({
  name: 'gemini', complete: async () => ({ text: '', tokensUsed: 0 }), extractFromImage: async () => ({ text: text(), tokensUsed: 1 }),
} as unknown as LlmProvider);

/** ファイルの置き場と、ファイルの記録を持つ文脈の部品（保存したファイルも引ける）。 */
async function fileParts() {
  const files = new MemoryFileStore();
  const metas = new Map<string, Record<string, unknown>>();
  const put = async (id: string, kind: string) => {
    metas.set(id, { id, tenantId: 't1', ownerUserId: 'u1', name: `${id}.${kind}`, kind, mime: '', size: 3, sha256: '', origin: 'upload', runId: null, createdAt: '2026-12-13T00:00:00.000Z' });
    await files.put('t1', id, new Uint8Array([1, 2, 3]));
  };
  await put('img', 'png');
  await put('memo', 'txt');
  return {
    files, metas,
    getFile: async (_t: string, id: string) => metas.get(id) ?? null,
    createFile: async (m: Record<string, unknown>) => { metas.set(String(m['id']), m); },
  };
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
  ...EMPTY_CARD_FIELDS, id: 'k1', tenantId: 't1', scope: 'company', ownerUserId: 'u1', note: '', status: 'active', trashedAt: null,
  createdBy: 'u1', createdAt: '2026-10-01T00:00:00Z', updatedBy: 'u1', updatedAt: '2026-10-01T00:00:00Z',
  name: '佐野 毅', nameKana: 'さの つよし', company: '株式会社サンプル', department: '営業部', title: '課長',
  phones: [{ kind: 'main', number: '03-1111-2222' }], emails: ['sano@sample.example'], address: '東京都千代田区1-1', ...over,
});

const card = (id: string, contactId: string | null, owner: string, receivedOn: string, status: ContactCard['status'] = 'done'): ContactCard => ({
  id, tenantId: 't1', contactId, scope: 'company', ownerUserId: owner, batchId: 'b', seq: 0, frontFileId: null, backFileId: null,
  frontRotation: 0, backRotation: 0, frontCorners: null, backCorners: null, paired: false, status, failureReason: null,
  extracted: null, corrected: {}, receivedOn, createdAt: `${receivedOn}T00:00:00Z`,
});

/** 名刺と Google の連絡先へのつなぎの置き場（メモリ。道具とサービスが使うものだけ）。 */
class FakeContactStore {
  contacts = new Map<string, Contact>([['k1', contact()], ['k2', contact({ id: 'k2', name: '田中 一郎', emails: [] })]]);
  cards: ContactCard[] = [card('cc1', 'k1', 'u1', '2026-10-01'), card('cc2', 'k1', 'u2', '2026-11-01')];
  links = new Map<string, GoogleContactLink>();
  prefs: GoogleContactPrefs = { auto: false, autoSince: null, group: null };
  async getContact(_w: unknown, id: string) { return this.contacts.get(id) ?? null; }
  async listCardsOfContact(_w: unknown, id: string) { return this.cards.filter((c) => c.contactId === id).sort((a, b) => b.receivedOn.localeCompare(a.receivedOn)); }
  async getCard(_w: unknown, id: string) { return this.cards.find((c) => c.id === id) ?? null; }
  async updateCard(_w: unknown, id: string, patch: Partial<ContactCard>) { const c = this.cards.find((x) => x.id === id); if (c) Object.assign(c, patch); }
  async updateContact(_w: unknown, id: string, patch: Partial<Contact>) { const c = this.contacts.get(id); if (c) this.contacts.set(id, { ...c, ...patch }); }
  async createCards(_w: unknown, cards: { id: string; scope: ContactCard['scope']; receivedOn: string }[]) {
    for (const c of cards) this.cards.push({ ...card(c.id, null, 'u1', c.receivedOn, 'pending'), scope: c.scope });
  }
  async insertContact(_w: unknown, c: Contact) { this.contacts.set(c.id, c); }
  async findByEmails() { return []; }
  async findByNameCompany(_w: unknown, _s: unknown, name: string, company: string) { return [...this.contacts.values()].filter((c) => c.name === name && c.company === company); }
  async getGooglePrefs() { return { ...this.prefs }; }
  async saveGooglePrefs(_w: unknown, p: GoogleContactPrefs) { this.prefs = { ...p }; }
  async listGoogleLinks(_w: unknown, ids: string[]) { return ids.map((id) => this.links.get(id)).filter((x): x is GoogleContactLink => !!x); }
  async saveGoogleLink(_w: unknown, l: GoogleContactLink) { this.links.set(l.contactId, structuredClone(l)); }
  async deleteGoogleLink(_w: unknown, id: string) { this.links.delete(id); }
}

/**
 * 名刺の道具の文脈。
 *
 * @param google mock は見本の Google、denied は Google の連絡先の許可が無い人、none はつなぎが無い配備
 */
async function cardsSetup(opts: { on?: boolean; google?: 'mock' | 'denied' | 'none' } = {}) {
  const { on = true, google = 'mock' } = opts;
  const store = new FakeContactStore();
  const { files, getFile, createFile } = await fileParts();
  const repo = {
    getFile, createFile, listApprovalsForFileInput: async () => [], getUserSettings: async () => null, appendAudit: async () => undefined,
    listUsers: async () => [{ id: 'u1', displayName: '総務', status: 'active' }, { id: 'u2', displayName: '営業', status: 'active' }],
    getGoogleConnection: async () => ({ scopes: [] }),
  } as unknown as Repository;
  const llm = imageLlm(() => '{"isCard": false}');
  const service = new CardService({ store: store as never, repo, files, llmFor: async () => llm });
  const mock = new MockWorkspaceConnector();
  const connector = (google === 'denied'
    ? new Proxy(mock, { get: (t, k) => (k === 'sourceFor' ? () => 'google' : Reflect.get(t, k)) })
    : mock) as unknown as WorkspaceConnector;
  const googleContacts = new GoogleContactsService({ store: store as never, connector, repo });
  const ctx = {
    tenantId: 't1', userId: 'u1', runId: 'r1', repo, files,
    cards: {
      service, store: store as never, llm, access: async () => (on ? { defaultScope: 'company' as const } : null),
      ...(google === 'none' ? {} : { google: googleContacts }),
    },
  } as unknown as ToolContext;
  return { ctx, store, book: () => mock.people.get('t1:u1') };
}

test('contacts.save: 読み取った名刺を登録し、連絡先を直し、受け取った日を直す。行えなければ saved を false にして理由を返す', async () => {
  const s = await cardsSetup();
  const made = await call('contacts.save', { card: { fileId: 'img', fields: { name: '山田 花子', company: '株式会社見本', emails: ['yamada@mihon.example'] }, rotation: 0 } }, s.ctx);
  assert.equal(made['saved'], true, made['reason']);
  assert.ok(!('available' in made), '行えたときは available を付けない');
  assert.equal(made['untrusted'], true, '名刺に書かれた文を返す');
  const added = s.store.contacts.get(made['contactId']);
  assert.equal(added?.name, '山田 花子', '連絡先が本当にできた');
  assert.ok(s.store.cards.some((c) => c.contactId === made['contactId'] && c.status === 'done'), '名刺も登録した');

  const fixed = await call('contacts.save', { contactId: 'k1', fields: { title: '部長' }, note: '展示会で会った' }, s.ctx);
  assert.equal(fixed['saved'], true);
  assert.equal(s.store.contacts.get('k1')?.title, '部長');
  assert.equal(s.store.contacts.get('k1')?.note, '展示会で会った');
  assert.equal(s.store.contacts.get('k2')?.title, '課長', 'ID で指したもの以外は直さない');

  const dated = await call('contacts.save', { contactId: 'k1', receivedOn: '2020-01-15' }, s.ctx);
  assert.equal(dated['saved'], true);
  assert.equal(dated['receivedOn'], '2020-01-15');
  assert.equal(s.store.cards.find((c) => c.id === 'cc1')?.receivedOn, '2020-01-15', '呼んだ人が受け取った名刺の日を直した');
  assert.equal(s.store.cards.find((c) => c.id === 'cc2')?.receivedOn, '2026-11-01', 'ほかの人が受け取った名刺は直さない');

  for (const [args, why] of [
    [{}, '連絡先も名刺も指していない'],
    [{ contactId: 'no-such', fields: { title: '部長' } }, '連絡先が無い'],
    [{ contactId: 'k1', receivedOn: '2020-01-15', cardId: 'cc2' }, 'ほかの人の名刺の日'],
    [{ contactId: 'k1', receivedOn: '2020-02-30' }, '日付として読めない'],
    [{ card: { fileId: 'img', fields: { title: '部長' } } }, '氏名も会社名も無い'],
    [{ card: { fileId: 'memo', fields: { name: 'A' } } }, '名刺の画像でない'],
  ] as const) {
    const r = await call('contacts.save', args, s.ctx);
    assert.equal(r['saved'], false, why);
    assert.equal(r['available'], false, '行えなかったときは available も false');
    assert.ok(r['reason'], `${why}: 理由がある`);
  }
  const off = await call('contacts.save', { contactId: 'k1', fields: { title: '社長' } }, (await cardsSetup({ on: false })).ctx);
  assert.equal(off['available'], false, '名刺管理を切った会社では行えない');
});

test('contacts.google_push: 本人の Google の連絡先に入れ、外す。行えなければ done を false にして理由を返す', async () => {
  const s = await cardsSetup();
  const pushed = await call('contacts.google_push', { contactIds: ['k1', 'no-such'] }, s.ctx);
  assert.equal(pushed['done'], true, pushed['reason']);
  assert.equal(pushed['added'], 1);
  assert.deepEqual(pushed['failed'].map((f: { contactId: string }) => f.contactId), ['no-such']);
  assert.equal(s.book()?.people.size, 1, 'Google の連絡先に本当に入った');
  assert.ok(s.store.links.has('k1'));
  const again = await call('contacts.google_push', { contactIds: ['k1'] }, s.ctx);
  assert.equal(again['updated'], 1, '入れたものは新しくする');

  const removed = await call('contacts.google_push', { contactIds: ['k1', 'k2'], remove: true }, s.ctx);
  assert.equal(removed['done'], true);
  assert.equal(removed['removed'], 1);
  assert.ok(removed['note'], '入れていない名刺があったことを添える');
  assert.equal(s.book()?.people.size, 0, 'Google の連絡先から本当に外した');

  const none = await call('contacts.google_push', { contactIds: [] }, s.ctx);
  assert.equal(none['done'], false, '連絡先を指していない');
  assert.equal(none['available'], false, '行えなかったときは available も false');
  assert.ok(none['reason']);
  const denied = await call('contacts.google_push', { contactIds: ['k1'] }, (await cardsSetup({ google: 'denied' })).ctx);
  assert.equal(denied['done'], false);
  assert.equal(denied['available'], false, '行えなかったときは available も false');
  assert.match(denied['reason'], /許可/);
  assert.equal((await call('contacts.google_push', { contactIds: ['k1'] }, (await cardsSetup({ google: 'none' })).ctx))['available'], false);
  assert.equal((await call('contacts.google_push', { contactIds: ['k1'] }, (await cardsSetup({ on: false })).ctx))['available'], false);
});

// ---- 在庫 ----

async function inventorySetup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    inventory: { ...DEFAULT_TENANT_SETTINGS.inventory, enabled: true, features: { ...DEFAULT_TENANT_SETTINGS.inventory.features, lots: true, reserve: true } },
  };
  let roles = ['member'];
  const { files, getFile } = await fileParts();
  const repo = {
    getTenantSettings: async () => settings, listUserGroupIds: async () => [], appendAudit: async () => undefined,
    listUsers: async () => [{ id: 'u1', roles }], getFile, listApprovalsForFileInput: async () => [],
    findTenantById: async (id: string) => ({ id, status: 'active' }),
  } as unknown as Repository;
  let slipText = '';
  const llm = imageLlm(() => slipText);
  const store = new MemoryInventoryStore();
  const service = new InventoryService({ store, repo, llm: async () => llm });
  const bookings = new InventoryBookings({ store, service, repo });
  const events = new InventoryEvents({ service, repo });
  let withBookings = true;
  const ctx = {
    tenantId: 't1', userId: 'u1', runId: 'r1', repo, files,
    inventory: {
      service, events, llm: async () => llm, access: () => inventoryAccess(repo)('t1', 'u1'),
      get bookings() { return withBookings ? bookings : undefined; },
    },
  } as unknown as ToolContext;

  const save = async (input: Record<string, unknown>) => {
    const r = await service.saveItem('t1', 'u1', input);
    assert.ok('item' in r, JSON.stringify(r));
    return r.item;
  };
  const sup = await service.saveSupplier('t1', { name: '〇〇商事', method: 'web', contact: 'https://shop.example', leadDays: 3 });
  assert.ok('id' in sup);
  // 品目: 販売品・名前が似ていて 1 つに決まらない消耗品 2 つ（B5 は仕入先が無い）・開封すると期限が変わるもの
  const cream = await save({ name: 'ハンドクリーム 50g', kind: 'sale', price: 2000, supplierId: sup.id });
  const paperA = await save({ name: 'コピー用紙 A4', kind: 'supply', supplierId: sup.id });
  const paperB = await save({ name: 'コピー用紙 B5', kind: 'supply' });
  const serum = await save({ name: '美容液', kind: 'supply', openLifeHours: 672 });
  await service.recordMove('t1', 'u1', { kind: 'in', itemId: cream.id, qty: 10 });
  await service.recordMove('t1', 'u1', { kind: 'in', itemId: paperA.id, qty: 20 });
  await service.recordMove('t1', 'u1', { kind: 'in', itemId: serum.id, qty: 3, lot: 'S1', expiresOn: '2099-06-30' });
  const view = async (id: string) => (await service.detail('t1', id))!.item;
  return {
    ctx, service, cream, paperA, paperB, serum, view,
    setSlip: (t: string) => { slipText = t; },
    setAdmin: (on: boolean) => { roles = on ? ['admin'] : ['member']; },
    setReserve: (on: boolean) => { settings = { ...settings, inventory: { ...settings.inventory, features: { ...settings.inventory.features, reserve: on } } }; },
    dropBookings: () => { withBookings = false; },
    turnOff: () => { settings = { ...settings, inventory: { ...settings.inventory, enabled: false } }; },
  };
}

test('inventory.move: 品目の ID か言葉で指して記録する。1 つに決まらなければ記録せず共通の候補を返す', async () => {
  const s = await inventorySetup();
  // ID で指せば、言葉が 1 つに決まらなくてもその品目に記録する
  const byId = await call('inventory.move', { kind: 'in', itemId: s.paperB.id, item: 'コピー用紙', qty: 5 }, s.ctx);
  assert.equal(byId['recorded'], true, byId['reason']);
  assert.equal(byId['itemId'], s.paperB.id);
  assert.equal((await s.view(s.paperB.id)).onHand, 5, 'ID で指した品目に本当に記録した');
  assert.equal((await s.view(s.paperA.id)).onHand, 20, 'ほかの品目は変えない');

  const out = await call('inventory.move', { kind: 'out', item: 'ハンドクリーム 50g', qty: 2, purpose: 'sale' }, s.ctx);
  assert.equal(out['recorded'], true);
  assert.equal(out['purpose'], '販売');
  assert.equal(out['places'].length, 1);
  assert.equal((await s.view(s.cream.id)).onHand, 8);

  const opened = await call('inventory.move', { kind: 'open', itemId: s.serum.id, qty: 1 }, s.ctx);
  assert.equal(opened['recorded'], true, opened['reason']);
  assert.equal(opened['kind'], '開封');
  assert.ok(opened['expiresAt'], '開けたものの期限');
  assert.equal((await s.view(s.serum.id)).opened, 1);

  const ambiguous = await call('inventory.move', { kind: 'in', item: 'コピー用紙', qty: 1 }, s.ctx);
  assert.equal(ambiguous['recorded'], false);
  assert.equal(ambiguous['available'], false, '行えなかったときは available も false');
  assert.ok(!('needsChoice' in ambiguous), '独自の印は返さない');
  assert.deepEqual(labels(ambiguous), ['コピー用紙 A4', 'コピー用紙 B5']);
  assert.ok(ambiguous['candidates'].some((c: { id: string }) => c.id === s.paperB.id), '候補の id は itemId に渡せる');
  assert.equal((await s.view(s.paperA.id)).onHand, 20, '決まらなければ記録しない');

  for (const [args, why] of [
    [{ kind: 'in', item: 'いない品目', qty: 1 }, '品目が無い'],
    [{ kind: 'in', itemId: 'no-such', qty: 1 }, 'ID の品目が無い'],
    [{ kind: 'in', qty: 1 }, 'ID でも言葉でも指していない'],
    [{ kind: 'transfer', itemId: s.cream.id, qty: 1 }, '移動の先が無い'],
    [{ kind: 'drop', itemId: s.cream.id, qty: 1 }, '記録の種類が違う'],
  ] as const) {
    const r = await call('inventory.move', args, s.ctx);
    assert.equal(r['recorded'], false, why);
    assert.equal(r['available'], false, '行えなかったときは available も false');
    assert.ok(r['reason'], `${why}: 理由は reason`);
    assert.ok(!('note' in r), `${why}: 理由を note に入れない`);
  }
  s.turnOff();
  assert.equal((await call('inventory.move', { kind: 'in', itemId: s.cream.id, qty: 1 }, s.ctx))['available'], false);
});

test('inventory.record_order: 発注を記録し・取り消す。品目は ID でも指せ、行えなければ recorded を false にして理由を返す', async () => {
  const s = await inventorySetup();
  const made = await call('inventory.record_order', { itemId: s.paperB.id, item: 'コピー用紙', qty: 4, supplier: '〇〇商事' }, s.ctx);
  assert.equal(made['recorded'], true, made['reason']);
  assert.equal(made['itemId'], s.paperB.id);
  assert.match(made['order'].number, /^PO-/);
  const open = await s.service.orders('t1', { open: true });
  assert.ok(open.some((o) => o.number === made['order'].number && o.lines.some((l) => l.itemId === s.paperB.id && l.qty === 4)), '発注が本当に記録された');

  const cancelled = await call('inventory.record_order', { cancel: made['order'].number }, s.ctx);
  assert.equal(cancelled['recorded'], true);
  assert.equal(cancelled['cancelled'].number, made['order'].number);
  assert.ok(!(await s.service.orders('t1', { open: true })).some((o) => o.number === made['order'].number), '取り消した');

  const ambiguous = await call('inventory.record_order', { item: 'コピー用紙', qty: 1 }, s.ctx);
  assert.equal(ambiguous['recorded'], false);
  assert.equal(ambiguous['available'], false, '行えなかったときは available も false');
  assert.deepEqual(labels(ambiguous), ['コピー用紙 A4', 'コピー用紙 B5']);
  for (const [args, why] of [
    [{ itemId: s.paperB.id, qty: 1 }, '仕入先が決まっていない'],
    [{ itemId: s.paperA.id, qty: 0 }, '数が無い'],
    [{ itemId: s.paperA.id, qty: 1, supplier: 'いない商事' }, '仕入先が無い'],
    [{ cancel: 'PO-000000-999' }, '発注番号が無い'],
    [{ qty: 1 }, 'ID でも言葉でも指していない'],
  ] as const) {
    const r = await call('inventory.record_order', args, s.ctx);
    assert.equal(r['recorded'], false, why);
    assert.equal(r['available'], false, '行えなかったときは available も false');
    assert.ok(r['reason'], `${why}: 理由は reason`);
    assert.ok(!('note' in r), `${why}: 理由を note に入れない`);
  }
  s.turnOff();
  assert.equal((await call('inventory.record_order', { itemId: s.paperA.id, qty: 1 }, s.ctx))['available'], false);
});

test('inventory.transfer_done・inventory.transfer_skip: 案のとおりに移したと記録し、移さない組を決める。行えなければ理由を返す（第29.25.3節）', async () => {
  const s = await inventorySetup();
  const main = (await s.service.locations('t1'))[0]!;
  const shop = await s.service.addLocation('t1', '本店', '棚1');
  assert.ok('id' in shop);
  await s.service.addLocation('t1', '本店', '棚2');
  await s.service.recordMove('t1', 'u1', { kind: 'in', itemId: s.paperB.id, qty: 200, locationId: main.id });
  await s.service.recordMove('t1', 'u1', { kind: 'in', itemId: s.paperB.id, qty: 28, locationId: shop.id });
  await s.service.recordMove('t1', 'u1', { kind: 'out', itemId: s.paperB.id, qty: 28, locationId: shop.id, purpose: 'internal' });
  const pair = { from: main.warehouse, to: '本店' };
  const skipped = await call('inventory.transfer_skip', { ...pair, skip: true }, s.ctx);
  assert.equal(skipped['saved'], true, skipped['reason']);
  const nothing = await call('inventory.transfer_done', pair, s.ctx);
  assert.deepEqual([nothing['recorded'], nothing['available']], [false, false]);
  assert.match(nothing['reason'], /移動の案はありません/);
  assert.equal((await call('inventory.transfer_skip', { ...pair, skip: false }, s.ctx))['skip'], false);
  const done = await call('inventory.transfer_done', pair, s.ctx);
  assert.equal(done['recorded'], true, done['reason']);
  assert.deepEqual(done['lines'].map((l: { itemId: string; qty: string }) => [l.itemId, l.qty.split(' ')[0]]), [[s.paperB.id, '14']]);
  // 倉庫の名前だけでも、出庫を記録できる（棚が 2 つある本店）
  const out = await call('inventory.move', { kind: 'out', itemId: s.paperB.id, qty: 1, place: '本店' }, s.ctx);
  assert.equal(out['recorded'], true, out['reason']);
  assert.equal(out['places'][0].from, '本店 棚1');
  for (const [name, args, key] of [
    ['inventory.transfer_done', { from: '無い店', to: '本店' }, 'recorded'], ['inventory.transfer_skip', { from: '無い店', to: '本店', skip: true }, 'saved'], ['inventory.transfer_skip', pair, 'saved'],
  ] as const) {
    const r = await call(name, args, s.ctx);
    assert.deepEqual([r[key], r['available']], [false, false], name);
    assert.ok(r['reason']);
  }
  s.turnOff();
  assert.equal((await call('inventory.transfer_done', pair, s.ctx))['available'], false);
  assert.equal((await call('inventory.transfer_skip', { ...pair, skip: true }, s.ctx))['available'], false);
});

test('inventory.event_*: 会社の行事を入れて、日にち・品目・中止を直す。行えなければ理由か候補を返す（第29.25.4節）', async () => {
  const s = await inventorySetup();
  const ahead = (n: number) => new Date(Date.now() + 9 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
  const party = { name: '創業祭', startDate: ahead(10), endDate: ahead(12), about: 'ハンドクリームを安くする', closed: false };
  const added = await call('inventory.event_add', party, s.ctx);
  assert.deepEqual([added['saved'], added['existed'], added['event'].name, added['items']], [true, false, '創業祭', []], added['reason']);
  assert.ok(added['note'], '推論が使えなければ、このあと選ぶと伝える');
  assert.equal((await call('inventory.event_add', party, s.ctx))['existed'], true);
  assert.equal((await call('inventory.event_add', { ...party, name: '冬休み', startDate: ahead(20), endDate: ahead(21), closed: true }, s.ctx))['event'].closed, true);
  // 名前でも ID でも指せる。倍率の分からない品目は、推測せずに尋ねる
  const unknown = await call('inventory.event_item', { event: '創業祭', item: 'ハンドクリーム', related: true, times: 0 }, s.ctx);
  assert.equal(unknown['saved'], false);
  assert.match(unknown['reason'], /何倍/);
  const set = await call('inventory.event_item', { event: added['event'].eventId, item: 'ハンドクリーム', related: true, times: 3 }, s.ctx);
  assert.deepEqual([set['saved'], set['itemId'], set['times']], [true, s.cream.id, '3 倍'], set['reason']);
  assert.deepEqual(labels(await call('inventory.event_item', { event: '創業祭', item: 'コピー用紙', related: false, times: 0 }, s.ctx)), ['コピー用紙 A4', 'コピー用紙 B5']);
  assert.equal((await call('inventory.event_item', { event: '創業祭', item: 'ハンドクリーム', related: false, times: 0 }, s.ctx))['related'], false);
  assert.equal((await call('inventory.event_move', { event: '創業祭', startDate: ahead(15), endDate: ahead(17) }, s.ctx))['event'].startDate, ahead(15));
  assert.equal((await call('inventory.event_cancel', { event: '創業祭', cancel: true }, s.ctx))['event'].cancelled, true);
  const again = await call('inventory.event_cancel', { event: '創業祭', cancel: true }, s.ctx);
  assert.equal(again['saved'], false);
  assert.equal(labels(again).length, 1, '中止にできる行事を候補に返す');
  assert.equal((await call('inventory.event_cancel', { event: '創業祭', cancel: false }, s.ctx))['event'].cancelled, false);
  const bad = [
    ['inventory.event_add', { ...party, endDate: ahead(5) }], ['inventory.event_add', { ...party, closed: 'はい' }], ['inventory.event_cancel', { event: '', cancel: true }],
    ['inventory.event_move', { event: '雪まつり', startDate: ahead(1), endDate: ahead(2) }], ['inventory.event_item', { event: '創業祭', item: 'いない品目', related: true, times: 2 }],
  ] as const;
  for (const [name, args] of bad) {
    const r = await call(name, { ...args }, s.ctx);
    assert.deepEqual([r['saved'], r['available']], [false, false], name);
    assert.ok(r['reason']);
  }
  s.turnOff();
  for (const [name, args] of bad) assert.equal((await call(name, { ...args }, s.ctx))['available'], false, name);
});

test('inventory.reserve: 取り置き・使った・メニューを覚える。品目は ID でも指せ、決まらなければ共通の候補を返す', async () => {
  const s = await inventorySetup();
  const held = await call('inventory.reserve', { action: 'hold', itemId: s.cream.id, qty: 2, when: '2099-01-10 10:00', booking: 'A123' }, s.ctx);
  assert.equal(held['done'], true, held['reason']);
  assert.equal(held['booking'], 'A123');
  assert.equal(held['itemId'], s.cream.id);
  assert.deepEqual([(await s.view(s.cream.id)).reserved, (await s.view(s.cream.id)).available], [2, 8], '本当に取り置いた');
  const used = await call('inventory.reserve', { action: 'use', booking: 'A123' }, s.ctx);
  assert.equal(used['done'], true);
  assert.equal(used['action'], '使った');
  assert.equal((await s.view(s.cream.id)).onHand, 8, '使ったら在庫を減らす');

  const taught = await call('inventory.reserve', { action: 'teach', menu: '体験コース', itemId: s.paperB.id, item: 'コピー用紙', qty: 1 }, s.ctx);
  assert.equal(taught['done'], true, taught['reason']);
  assert.equal(taught['itemId'], s.paperB.id);
  assert.equal(typeof taught['qty'], 'string', '数は単位つきの文字');
  const noStock = await call('inventory.reserve', { action: 'teach', menu: 'カウンセリング' }, s.ctx);
  assert.equal(noStock['done'], true);
  assert.ok(noStock['note']);

  const ambiguous = await call('inventory.reserve', { action: 'hold', item: 'コピー用紙', qty: 1 }, s.ctx);
  assert.equal(ambiguous['done'], false);
  assert.equal(ambiguous['available'], false, '行えなかったときは available も false');
  assert.ok(!('needsChoice' in ambiguous), '独自の印は返さない');
  assert.deepEqual(labels(ambiguous), ['コピー用紙 A4', 'コピー用紙 B5']);
  for (const [args, why] of [
    [{ action: 'hold', item: 'いない品目', qty: 1 }, '品目が無い'],
    [{ action: 'hold', qty: 1 }, 'ID でも言葉でも指していない'],
    [{ action: 'teach', menu: '体験コース', item: 'コピー用紙' }, 'メニューの品目が決まらない'],
    [{ action: 'cancel', booking: 'Z999' }, '予約番号が無い'],
    [{ action: 'teach', itemId: s.cream.id }, 'メニューが無い'],
    [{ action: 'sell' }, 'action が違う'],
  ] as const) {
    const r = await call('inventory.reserve', args, s.ctx);
    assert.equal(r['done'], false, why);
    assert.equal(r['available'], false, '行えなかったときは available も false');
    assert.ok(r['reason'], `${why}: 理由は reason`);
  }
  s.setReserve(false);
  const noReserve = await call('inventory.reserve', { action: 'hold', itemId: s.cream.id, qty: 1 }, s.ctx);
  assert.equal(noReserve['done'], false, '予約との引き当てを使っていない');
  assert.equal(noReserve['available'], false);
  s.dropBookings();
  assert.equal((await call('inventory.reserve', { action: 'hold', itemId: s.cream.id, qty: 1 }, s.ctx))['available'], false);
});

test('inventory.mark_discontinued: 終売の印を付け・外す。品目は ID でも指せ、行えなければ recorded を false にして理由を返す', async () => {
  const s = await inventorySetup();
  const marked = await call('inventory.mark_discontinued', { itemId: s.paperB.id, item: 'コピー用紙', status: 'planned', date: '2099-03-31', successor: 'コピー用紙 B5 新' }, s.ctx);
  assert.equal(marked['recorded'], true, marked['reason']);
  assert.equal(marked['itemId'], s.paperB.id);
  assert.match(marked['discontinued'], /2099-03-31/);
  assert.equal((await s.view(s.paperB.id)).discontinued?.status, 'planned', '印が本当に付いた');
  assert.equal((await s.view(s.paperA.id)).discontinued ?? null, null, 'ほかの品目には付けない');

  const denied = await call('inventory.mark_discontinued', { itemId: s.paperB.id, clear: true }, s.ctx);
  assert.equal(denied['recorded'], false, '外せるのは管理者だけ');
  assert.equal(denied['available'], false, '行えなかったときは available も false');
  assert.ok(denied['reason']);
  s.setAdmin(true);
  const cleared = await call('inventory.mark_discontinued', { itemId: s.paperB.id, clear: true }, s.ctx);
  assert.equal(cleared['recorded'], true, cleared['reason']);
  assert.equal(cleared['cleared'], true);
  assert.equal((await s.view(s.paperB.id)).discontinued ?? null, null, '印を本当に外した');
  const notMarked = await call('inventory.mark_discontinued', { itemId: s.paperA.id, clear: true }, s.ctx);
  assert.equal(notMarked['recorded'], false, '終売の見込みが無い');
  assert.equal(notMarked['available'], false, '行えなかったときは available も false');
  assert.ok(notMarked['reason']);

  const ambiguous = await call('inventory.mark_discontinued', { item: 'コピー用紙', status: 'ended' }, s.ctx);
  assert.equal(ambiguous['recorded'], false);
  assert.equal(ambiguous['available'], false, '行えなかったときは available も false');
  assert.deepEqual(labels(ambiguous), ['コピー用紙 A4', 'コピー用紙 B5']);
  for (const args of [{ item: 'いない品目' }, { itemId: 'no-such' }, {}]) {
    const r = await call('inventory.mark_discontinued', args, s.ctx);
    assert.equal(r['recorded'], false);
    assert.equal(r['available'], false, '行えなかったときは available も false');
    assert.ok(r['reason']);
    assert.ok(!('note' in r), '理由を note に入れない');
  }
  s.turnOff();
  assert.equal((await call('inventory.mark_discontinued', { itemId: s.paperA.id }, s.ctx))['available'], false);
});

test('inventory.receive_slip: 照らせた行を入庫にし、照らせない行の候補を共通の形で返す。読めなければ recorded を false にする', async () => {
  const s = await inventorySetup();
  s.setSlip(JSON.stringify({
    isSlip: true, supplier: '〇〇商事', date: '2026-12-01',
    lines: [
      { name: 'ハンドクリーム 50g', sku: '', code: '', qty: 2, unit: '個', lot: '', expiresOn: '', unitPrice: '' },
      { name: 'コピー用紙', sku: '', code: '', qty: 1, unit: '箱', lot: '', expiresOn: '', unitPrice: '' },
    ],
  }));
  const r = await call('inventory.receive_slip', { fileId: 'img' }, s.ctx);
  assert.equal(r['recorded'], true, r['reason']);
  assert.equal(r['received'].length, 1);
  assert.equal((await s.view(s.cream.id)).onHand, 12, '照らせた行を本当に入庫にした');
  assert.equal(r['unmatched'].length, 1);
  assert.deepEqual(labels(r['unmatched'][0]), ['コピー用紙 A4', 'コピー用紙 B5'], '照らせない行の候補は id と label');

  const memo = await call('inventory.receive_slip', { fileId: 'memo' }, s.ctx);
  assert.equal(memo['recorded'], false);
  assert.equal(memo['available'], false, '行えなかったときは available も false');
  assert.ok(memo['reason']);
  s.setSlip('{"isSlip": false}');
  const notSlip = await call('inventory.receive_slip', { fileId: 'img' }, s.ctx);
  assert.equal(notSlip['recorded'], false, '納品書として読めない');
  assert.equal(notSlip['available'], false, '行えなかったときは available も false');
  assert.ok(notSlip['reason']);
  s.turnOff();
  assert.equal((await call('inventory.receive_slip', { fileId: 'img' }, s.ctx))['available'], false);
});

// ---- 契約・会員 ----

const SAMPLE = [
  'サーバー保守契約書',
  '株式会社アルファ商事（以下「甲」という。）と株式会社ベータ保守（以下「乙」という。）は、次のとおり契約を結ぶ。',
  '第5条 本契約の期間は、2027年4月1日から2028年3月31日までとする。',
  '期間満了の3か月前までに甲乙いずれからも書面による申し出がないときは、同一条件でさらに1年間延長し、以後も同様とする。',
  '2027年3月15日',
].join('\n');

async function contractsSetup() {
  const settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事' }, contracts: { enabled: true, storage: null },
  };
  const files: Record<string, unknown>[] = [];
  const repo = {
    listUsers: async () => [{ id: 'u1', displayName: '総務', roles: ['member'], status: 'active' }],
    findUserById: async () => ({ id: 'u1', displayName: '総務', roles: ['member'], status: 'active' }),
    getTenantSettings: async () => settings, appendAudit: async () => undefined, listUserGroupIds: async () => [],
    createFile: async (f: Record<string, unknown>) => { files.push(f); },
    getFile: async (_t: string, id: string) => files.find((f) => f['id'] === id) ?? null,
    listApprovalsForFileInput: async () => [],
  } as unknown as Repository;
  const fileStore = new MemoryFileStore();
  const service = new ContractService({ store: new MemoryContractStore(), repo, files: fileStore, drive: new MockWorkspaceConnector().drive, llmFor: async () => null });
  const upload = async (text: string) =>
    (await saveFile(repo, fileStore, { tenantId: 't1', ownerUserId: 'u1', name: '契約書.csv', kind: 'csv', bytes: new TextEncoder().encode(text), origin: 'upload', runId: null })).id;
  const ctx = (on: boolean) => ({ tenantId: 't1', userId: 'u1', contracts: { service, access: async () => (on ? settings.contracts : null) } }) as unknown as ToolContext;
  return { service, upload, ctx };
}

test('contracts.register: 契約書から台帳に入れる。読めない・同じ契約・ファイルが無いときは行えなかったとして返す', async () => {
  const s = await contractsSetup();
  const u1 = { tenantId: 't1', userId: 'u1' };
  const fileId = await s.upload(SAMPLE);
  const made = await call('contracts.register', { fileId }, s.ctx(true));
  assert.equal(made['available'], true, made['reason']);
  assert.equal(made['contract'].party, '株式会社ベータ保守');
  assert.equal(made['linkedToPrevious'], false);
  assert.ok(made['fileNote'], '置き場が無ければ、置けなかった理由を返す');
  assert.equal((await s.service.get(u1, made['contract'].id))?.party, '株式会社ベータ保守', '台帳に本当に入った');

  const same = await call('contracts.register', { fileId: await s.upload(SAMPLE) }, s.ctx(true));
  assert.equal(same['available'], false, '同じ契約はもう台帳にある');
  assert.match(same['reason'], /同じ契約/);
  assert.equal((await call('contracts.register', {}, s.ctx(true)))['available'], false, 'ファイルを渡していない');
  assert.equal((await call('contracts.register', { fileId: await s.upload('契約書') }, s.ctx(true)))['available'], false, '読めない');
  assert.equal((await call('contracts.register', { fileId }, s.ctx(false)))['available'], false, '切った会社');
});

test('contracts.update: 契約の ID か言葉で指して直す。いくつも当たれば共通の候補を返す', async () => {
  const s = await contractsSetup();
  const u1 = { tenantId: 't1', userId: 'u1' };
  const a = await s.service.create(u1, { party: '株式会社ベータ保守', title: 'サーバー保守契約' });
  const b = await s.service.create(u1, { party: '株式会社ガンマ', title: '秘密保持契約書' });
  assert.ok('contract' in a && 'contract' in b);
  const byId = await call('contracts.update', { contractId: b.contract.id, query: '株式会社', status: 'cancel_requested' }, s.ctx(true));
  assert.equal(byId['available'], true, byId['reason']);
  assert.equal(byId['contract'].id, b.contract.id);
  assert.equal((await s.service.get(u1, b.contract.id))?.status, 'cancel_requested', 'ID で指した契約を本当に直した');
  assert.equal((await s.service.get(u1, a.contract.id))?.status, 'active', 'ほかの契約は直さない');
  const byWords = await call('contracts.update', { query: 'ベータ 保守', endOn: '2029-03-31' }, s.ctx(true));
  assert.equal(byWords['available'], true, '言葉の形も残す');
  assert.equal((await s.service.get(u1, a.contract.id))?.endOn, '2029-03-31');

  const many = await call('contracts.update', { query: '株式会社', status: 'ended' }, s.ctx(true));
  assert.equal(many['available'], false);
  assert.deepEqual(labels(many), ['株式会社ガンマ・秘密保持契約書', '株式会社ベータ保守・サーバー保守契約']);
  assert.ok(many['candidates'].some((c: { id: string }) => c.id === a.contract.id), '候補の id は contractId に渡せる');
  for (const [args, why] of [
    [{ status: 'ended' }, 'ID でも言葉でも指していない'],
    [{ contractId: 'no-such', status: 'ended' }, 'ID の契約が無い'],
    [{ query: 'いない相手', status: 'ended' }, '言葉の契約が無い'],
    [{ contractId: a.contract.id, endOn: '来年' }, '直す値が違う'],
  ] as const) {
    const r = await call('contracts.update', args, s.ctx(true));
    assert.equal(r['available'], false, why);
    assert.ok(r['reason'], `${why}: 理由がある`);
  }
  assert.equal((await call('contracts.update', { contractId: a.contract.id, status: 'ended' }, s.ctx(false)))['available'], false);
});

test('members.points: 会員の ID か会員番号・呼び名で指してポイントを直す。いく人も当たれば共通の候補を返す', async () => {
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, members: { ...DEFAULT_TENANT_SETTINGS.members, enabled: true } };
  const repo = {
    listUsers: async () => [{ id: 'u1', roles: ['member'], status: 'active' }],
    findUserById: async () => ({ id: 'u1', roles: ['member'], status: 'active' }),
    getTenantSettings: async () => settings, listTenantIds: async () => ['t1'], listUserGroupIds: async () => [], appendAudit: async () => undefined,
  } as unknown as Repository;
  const service = new MemberService({ store: new MemoryMemberStore(), repo, lineFor: () => new MockLineVerifier() });
  const u1 = { tenantId: 't1', userId: 'u1' };
  const ids: string[] = [];
  for (const nickname of ['たなか', 'たなかじろう', 'すずき']) {
    const r = await service.create(u1, { nickname });
    assert.ok(!('error' in r));
    ids.push(r.member.id);
  }
  const ctx = (on: boolean) => ({ tenantId: 't1', userId: 'u1', members: { service, access: async () => (on ? settings.members : null) } }) as unknown as ToolContext;
  const points = async (id: string) => (await service.list(u1)).find((m) => m.id === id)!.balance;

  const byId = await call('members.points', { memberId: ids[1], query: 'たなか', points: 5, note: '秘書から' }, ctx(true));
  assert.equal(byId['available'], true, byId['reason']);
  assert.equal(byId['member'].id, ids[1]);
  assert.equal(byId['added'], 5);
  assert.equal(byId['untrusted'], true, '本人が入れた呼び名を返す');
  assert.equal(await points(ids[1]!), 5, 'ID で指した会員のポイントを本当に足した');
  assert.equal(await points(ids[0]!), 0, 'ほかの会員は変えない');
  const byNumber = await call('members.points', { query: '会員番号 3', points: 2, note: '秘書から' }, ctx(true));
  assert.equal(byNumber['available'], true, '言葉の形も残す');
  assert.equal(await points(ids[2]!), 2);

  const many = await call('members.points', { query: 'たなか', points: 1, note: '秘書から' }, ctx(true));
  assert.equal(many['available'], false);
  assert.deepEqual(labels(many), ['会員番号 1 たなか', '会員番号 2 たなかじろう']);
  assert.equal(many['untrusted'], true);
  for (const [args, why] of [
    [{ points: 1, note: '秘書から' }, 'ID でも言葉でも指していない'],
    [{ memberId: 'no-such', points: 1, note: '秘書から' }, 'ID の会員が無い'],
    [{ query: 'いない人', points: 1, note: '秘書から' }, '言葉の会員が無い'],
    [{ memberId: ids[0], points: 0, note: '秘書から' }, 'ポイントが 0'],
    [{ memberId: ids[0], points: -1, note: '秘書から' }, 'マイナスになる'],
  ] as const) {
    const r = await call('members.points', args, ctx(true));
    assert.equal(r['available'], false, why);
    assert.ok(r['reason'], `${why}: 理由がある`);
  }
  assert.equal((await call('members.points', { memberId: ids[0], points: 1, note: '秘書から' }, ctx(false)))['available'], false);
});
