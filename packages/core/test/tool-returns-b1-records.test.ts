/**
 * @file 段 B1 で拡張機能に開く、業務の記録を読む道具（問い合わせ・販売の書類と見積・資料・補助金・お知らせ・販促物）の
 * 返すものの定義（`returns`）の単体テスト（仕様書 第54.4.2節・第54.4.4節、Q-464）。
 *
 * - 見本のデータ（メモリの店とサービス）で、行えたときと行えなかったとき（業務が切られている・見つからない）の両方を呼ぶ
 * - 返したものが定義に合う（`checkToolReturns` が空）ことと、行えた道を本当に通ったこと（一覧が空でない・`id` がある）を確かめる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import {
  ANNOUNCEMENT_TOOLS, AnnouncementService, INQUIRY_TOOLS, InquiryService, LIBRARY_TOOLS, LibraryService, MemoryAnnouncementStore, MemoryFileStore,
  MemoryInquiryStore, MemoryLibraryStore, MemoryPrintDesignStore, MemorySalesDocStore, MemorySubsidyStore, MockJGrants, MockLineClient, MockWorkspaceConnector,
  PRINT_DESIGN_TOOLS, PrintDesignService, QUOTE_TOOLS, SALES_DOC_TOOLS, SUBSIDY_TOOLS, SalesDocService, StubLlmProvider, SubsidyService,
  announcementDigest, checkToolReturns, saveFile, silentLogger,
  type LlmProvider, type QuoteRecord, type Repository, type TenantCredential, type Tool, type ToolContext,
} from '../src/index.js';

/** 道具を呼び、返したものが定義に合うことを確かめる。 */
async function call(tools: Tool[], name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, any>> {
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, `${name} が見つかりません`);
  assert.ok(tool.returns, `${name} に返すものの定義がありません`);
  for (const [k, s] of Object.entries(tool.returns.properties)) assert.ok(s.description, `${name}.${k} に説明がありません`);
  const out = await tool.invoke(args, ctx);
  assert.deepEqual(checkToolReturns(tool.returns, out), [], `${name} が約束と違う形で返しました`);
  return out as Record<string, any>;
}

/** 行えなかった結果か（理由つき）。 */
function assertUnavailable(out: Record<string, any>, name: string): void {
  assert.equal(out['available'], false, `${name} は行えなかったはず`);
  assert.equal(typeof out['reason'], 'string', `${name} の理由が reason にありません`);
}

const T = 't1';
const who = { tenantId: T, userId: 'u1' };

test('問い合わせ: inquiries.list・review・faq は約束どおりに返し、一覧は記録の ID を返す', async () => {
  const repo = {
    findUserById: async (_t: string, id: string) => ({ id, status: 'active', email: `${id}@example.jp`, roles: ['member'], displayName: '受付' }),
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, inquiries: { ...DEFAULT_TENANT_SETTINGS.inquiries, enabled: true } }),
    listTenantIds: async () => [T],
    listUserGroupIds: async () => [],
    listUsers: async () => [],
    getUserSettings: async () => ({ profile: { timezone: 'Asia/Tokyo' }, notifications: { kinds: { inquiry: false } } }),
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const store = new MemoryInquiryStore();
  const service = new InquiryService({ store, repo, llmFor: async () => new StubLlmProvider(), contacts: null });
  for (const text of ['いま田中さんから電話。見積もりがほしい。明日までに送る', 'いま佐藤さんから電話。見積もりがほしい', 'いま鈴木さんから電話。見積もりがほしい']) {
    const r = await service.record(who, text);
    assert.notEqual(r.kind, 'error');
  }
  const ctx = (on: boolean) => ({ tenantId: T, userId: 'u1', inquiries: { service, access: async () => (on ? { enabled: true } : null) } }) as unknown as ToolContext;

  const list = await call(INQUIRY_TOOLS, 'inquiries.list', {}, ctx(true));
  assert.ok(list['items'].length > 0);
  assert.match(list['items'][0].id, /^inq-/);
  assert.equal(list['items'][0].path, `/inquiries/${list['items'][0].id}`);
  await call(INQUIRY_TOOLS, 'inquiries.list', { status: 'all', q: '見つからない言葉', days: 7, waiting: true }, ctx(true));

  const month = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7);
  const review = await call(INQUIRY_TOOLS, 'inquiries.review', { month }, ctx(true));
  assert.equal(review['total'], 3);
  await call(INQUIRY_TOOLS, 'inquiries.review', {}, ctx(true));

  const faq = await call(INQUIRY_TOOLS, 'inquiries.faq', { days: 30 }, ctx(true));
  assert.ok(faq['topics'].length > 0, '同じ分類が 3 件あるので話題が出る');

  for (const name of ['inquiries.list', 'inquiries.review', 'inquiries.faq']) assertUnavailable(await call(INQUIRY_TOOLS, name, {}, ctx(false)), name);
});

/** 販売の書類と受注の見本の環境。 */
function salesSetup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', invoiceRegistrationNumber: 'T1234567890123' },
    invoice: { ...DEFAULT_TENANT_SETTINGS.invoice, paymentDue: '翌月末' },
    salesDocs: { enabled: true },
  };
  const users = [{ id: 'u1', email: 'u1@alpha.example.jp', displayName: '営業', roles: ['member'], status: 'active' }];
  const files: Record<string, unknown>[] = [];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    listUserGroupIds: async () => [],
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
    createFile: async (f: Record<string, unknown>) => { files.push(f); },
    getFile: async (_t: string, id: string) => files.find((f) => f['id'] === id) ?? null,
    replaceFileMeta: async () => undefined,
    deleteFile: async () => undefined,
    listApprovalsForFileInput: async () => [],
    createArtifact: async () => undefined,
  } as unknown as Repository;
  const fileStore = new MemoryFileStore();
  const service = new SalesDocService({ store: new MemorySalesDocStore(), repo, files: fileStore, llmFor: async () => null });
  const ctx = (): ToolContext => ({
    tenantId: T, userId: 'u1', runId: 'run-1', compartment: null, repo, files: fileStore, connector: {} as ToolContext['connector'],
    salesDocs: { service, access: async () => (settings.salesDocs.enabled ? settings.salesDocs : null) },
  });
  const upload = async (text: string) =>
    (await saveFile(repo, fileStore, { tenantId: T, ownerUserId: 'u1', name: '注文書.txt', kind: 'txt', bytes: new TextEncoder().encode(text), origin: 'upload', runId: null })).id;
  return { service, ctx, upload, off: () => { settings = { ...settings, salesDocs: { enabled: false } }; } };
}

const ORDER = [
  '注文書', '株式会社アルファ商事 御中', '株式会社見本商事', '注文番号: PO-7788', '注文日: 2026年10月20日', '納期: 2026年11月5日',
  '支払条件: 20日締め翌月末払い', 'ケーブル3m 10 本 1,200 12,000', 'ルーター 2 台 15,000 30,000', '合計 46,300',
].join('\n');

test('販売の書類: sales.documents・sales.orders は約束どおりに返す（見積書・納品書・請求書の下書き・受注の進み具合）', async () => {
  const { service, ctx, upload, off } = salesSetup();
  const quote = await service.createQuote(who, { to: '株式会社見本商事 御中', items: [{ name: 'ルーター', code: '', quantity: 2, unit: '台', unitPrice: 14000, taxRate: 10 }] }, null);
  assert.ok(!('error' in quote));
  const order = await service.importOrder(who, await upload(ORDER));
  assert.ok(!('error' in order));
  const delivery = await service.createDocument(who, { kind: 'delivery', orderId: order.order.id }, null);
  assert.ok(!('error' in delivery));
  const invoice = await service.createDocument(who, { kind: 'invoice', deliveryIds: [delivery.doc.id] }, null);
  assert.ok(!('error' in invoice));
  assert.equal(invoice.doc.status, 'draft');

  const docs = await call(SALES_DOC_TOOLS, 'sales.documents', {}, ctx());
  assert.ok(docs['documents'].length >= 3);
  assert.ok(docs['documents'].some((d: Record<string, unknown>) => d['documentId'] === quote.doc.id && typeof d['state'] === 'string'), '見積書は状態を返す');
  assert.ok(docs['documents'].some((d: Record<string, unknown>) => d['documentId'] === delivery.doc.id && typeof d['billed'] === 'boolean'), '納品書は請求済みかを返す');
  await call(SALES_DOC_TOOLS, 'sales.documents', { kind: 'delivery', unbilled: true }, ctx());
  await call(SALES_DOC_TOOLS, 'sales.documents', { number: 'X-存在しない' }, ctx());

  const orders = await call(SALES_DOC_TOOLS, 'sales.orders', {}, ctx());
  assert.ok(orders['orders'].length > 0);
  assert.equal(orders['orders'][0].orderId, order.order.id);
  await call(SALES_DOC_TOOLS, 'sales.orders', { notDelivered: true }, ctx());

  off();
  assertUnavailable(await call(SALES_DOC_TOOLS, 'sales.documents', {}, ctx()), 'sales.documents');
  assertUnavailable(await call(SALES_DOC_TOOLS, 'sales.orders', {}, ctx()), 'sales.orders');
});

test('見積書: quote.search は販売の書類の見積書と、販売の書類の処理が無い環境の見積書の両方で、ID つきで約束どおりに返す', async () => {
  const { service, ctx } = salesSetup();
  const made = await service.createQuote(who, { to: '株式会社見本商事 山田様', items: [{ name: 'デザイン', code: '', quantity: 1, unit: '式', unitPrice: 300000, taxRate: 10 }] }, null);
  assert.ok(!('error' in made));
  const found = await call(QUOTE_TOOLS, 'quote.search', { to: '見本' }, ctx());
  assert.equal(found['found'], 1);
  assert.equal(found['quotes'][0].quoteId, made.doc.id);
  assert.equal((await call(QUOTE_TOOLS, 'quote.search', { to: '当たらない会社' }, ctx()))['found'], 0);

  // 販売の書類の処理が無い環境（いままでの見積書の記録）
  const record: QuoteRecord = {
    id: 'qt-1', tenantId: T, number: 'Q-20261201-01', requestedBy: 'u1', runId: 'r0', toName: '前の会社',
    items: [{ name: '保守（月額）', quantity: 1, unit: '式', unitPrice: 10000, taxRate: 10 }], subtotal: 10000, tax: 1000, total: 11000, validUntil: null, fileId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  const legacy = {
    tenantId: T, userId: 'u1', runId: 'r1', compartment: null,
    repo: { listQuotes: async (_t: string, q: { to?: string } = {}) => [record].filter((x) => !q.to || x.toName.includes(q.to)) },
  } as unknown as ToolContext;
  const old = await call(QUOTE_TOOLS, 'quote.search', {}, legacy);
  assert.equal(old['quotes'][0].quoteId, 'qt-1', 'いままでの記録でも ID を返す');
  assert.equal(old['quotes'][0].expired, false);
});

test('資料: library.search・library.read は約束どおりに返し、読めないときは理由を返す', async () => {
  const connector = new MockWorkspaceConnector();
  const stored = new Map<string, unknown>();
  let enabled = true;
  const repo = {
    appendAudit: async () => undefined,
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, library: { enabled } }),
    listUserGroupIds: async () => [],
    getFile: async (_t: string, id: string) => stored.get(id) ?? null,
    saveFileMeta: async (m: { id: string }) => { stored.set(m.id, m); },
    createFile: async (m: { id: string }) => { stored.set(m.id, m); },
    listArtifacts: async () => [],
  } as unknown as Repository;
  const llm = { name: 'stub', complete: async () => ({ text: '', tokensUsed: 0 }) } as unknown as LlmProvider;
  const service = new LibraryService({
    store: new MemoryLibraryStore(), repo, files: new MemoryFileStore(), drive: connector.drive as never, logger: silentLogger,
    llmFor: async () => llm, readerState: async () => 'ok', now: () => new Date('2026-11-07T00:00:00Z'),
  });
  const added = await service.importFile(who, { name: '見積.txt', bytes: new TextEncoder().encode('A 社の見積。合計 100,000 円') });
  assert.ok('item' in added);
  await service.importFile(who, { name: '契約.txt', bytes: new TextEncoder().encode('A 社との契約') });
  const ctx = () => ({ tenantId: T, userId: 'u1', library: { service, access: async () => (enabled ? { enabled: true } : null) } }) as unknown as ToolContext;

  const found = await call(LIBRARY_TOOLS, 'library.search', { query: '見積' }, ctx());
  assert.ok(found['items'].length > 0);
  assert.equal(found['items'][0].id, added.item.id);
  await call(LIBRARY_TOOLS, 'library.search', {}, ctx());

  const read = await call(LIBRARY_TOOLS, 'library.read', { id: added.item.id }, ctx());
  assert.notEqual(read['available'], false, '読めるはず');
  assert.match(read['text'], /合計 100,000 円/);
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.read', { id: 'lib-none' }, ctx()), 'library.read');

  enabled = false;
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.search', { query: '見積' }, ctx()), 'library.search');
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.read', { id: added.item.id }, ctx()), 'library.read');
});

test('補助金: subsidies.find・subsidies.search は約束どおりに返し、候補の ID を返す', async () => {
  const clock = new Date('2026-10-06T00:00:00Z');
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', address: '大阪府大阪市北区梅田一丁目 1 番 1 号' },
    subsidies: { ...DEFAULT_TENANT_SETTINGS.subsidies, enabled: true },
  };
  const users = [{ id: 'u1', email: 'u1@alpha.example.jp', displayName: '総務', roles: ['member'], status: 'active' }];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    listTenantIds: async () => [T],
    listUserGroupIds: async () => [],
    getUserSettings: async () => ({ notifications: { kinds: { subsidy: true } } }),
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const mock = new MockJGrants(() => clock);
  const service = new SubsidyService({
    store: new MemorySubsidyStore(), repo, sourceFor: () => mock, llmFor: async () => null, employeesOf: async () => null, now: () => clock,
  });
  const ctx = (on: boolean) => ({ tenantId: T, userId: 'u1', subsidies: { service, access: async () => (on ? settings.subsidies : null) } }) as unknown as ToolContext;

  const searched = await call(SUBSIDY_TOOLS, 'subsidies.search', {}, ctx(true));
  assert.ok(searched['items'].length > 0);
  assert.ok(searched['added'] > 0);
  const again = await call(SUBSIDY_TOOLS, 'subsidies.search', {}, ctx(true));
  assert.equal(again['searchedToday'], true, '同じ日は調べ直さない');

  const found = await call(SUBSIDY_TOOLS, 'subsidies.find', {}, ctx(true));
  assert.ok(found['items'].length > 0);
  assert.equal(typeof found['items'][0].id, 'string');
  assert.ok(found['contacts'].length > 0);
  await call(SUBSIDY_TOOLS, 'subsidies.find', { query: '当たらない制度' }, ctx(true));

  assertUnavailable(await call(SUBSIDY_TOOLS, 'subsidies.find', {}, ctx(false)), 'subsidies.find');
  assertUnavailable(await call(SUBSIDY_TOOLS, 'subsidies.search', {}, ctx(false)), 'subsidies.search');
});

test('お知らせ: announcements.list・closures は約束どおりに返し、一覧はお知らせの ID を返す', async () => {
  MockLineClient.clear();
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', shortName: 'アルファ', phone: '03-0000-0000' },
    announcements: { enabled: true, webPublish: 'publish', webCategory: 'お知らせ', screens: null },
    inquiries: { ...DEFAULT_TENANT_SETTINGS.inquiries, line: { botName: '見本', basicId: '@mock', connectedBy: 'boss', connectedAt: '2026-10-01T00:00:00Z' } },
  };
  const creds = new Map<string, TenantCredential>([
    ['line', { tenantId: T, kind: 'line', secretEnc: `enc:${JSON.stringify({ secret: 's', token: '' })}`, meta: { mock: true }, updatedBy: 'boss', updatedAt: '' } as TenantCredential],
  ]);
  const repo = {
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    getTenantCredential: async (_t: string, kind: string) => creds.get(kind) ?? null,
    findTenantById: async () => ({ id: T, name: '株式会社アルファ商事' }),
    listUsers: async () => [{ id: 'boss', displayName: '責任者', roles: ['admin'], status: 'active' }],
    listUserGroupIds: async () => [],
    listTenantIds: async () => [T],
    getUserSettings: async () => ({ notifications: { kinds: { announcement: true } } }),
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const box = { encrypt: (v: string) => `enc:${v}`, decrypt: (v: string) => v.slice(4) } as never;
  const store = new MemoryAnnouncementStore();
  const service = new AnnouncementService({
    store, repo, box, llmFor: async () => new StubLlmProvider(), line: { repo, box, sourceFor: () => 'mock' }, submitter: async () => 'run-1',
  });
  const ctx = (on: boolean) => ({ tenantId: T, userId: 'boss', announcements: { service, access: async () => (on ? { enabled: true } : null) } }) as unknown as ToolContext;

  // 休業の期間がまだ無い会社
  const none = await call(ANNOUNCEMENT_TOOLS, 'announcements.closures', {}, ctx(true));
  assert.deepEqual(none['closures'], []);
  assert.equal(typeof none['note'], 'string');

  const r = await service.draft(who, '年末年始の休業のお知らせ 12/28〜1/5');
  if (!('announcement' in r)) throw new Error('下書きを作れない');
  const list = await call(ANNOUNCEMENT_TOOLS, 'announcements.list', {}, ctx(true));
  assert.equal(list['items'][0].id, r.announcement.id);
  assert.equal(typeof list['line']?.used, 'number', 'LINE をつないだ会社は友だちの数と残りを返す');

  await service.publish(who, r.announcement.id, announcementDigest((await store.get(T, r.announcement.id))!));
  const closures = await call(ANNOUNCEMENT_TOOLS, 'announcements.closures', {}, ctx(true));
  assert.ok(closures['closures'].length > 0);
  assert.equal(closures['note'], undefined, '休業の期間があれば知らせを添えない');

  assertUnavailable(await call(ANNOUNCEMENT_TOOLS, 'announcements.list', {}, ctx(false)), 'announcements.list');
  assertUnavailable(await call(ANNOUNCEMENT_TOOLS, 'announcements.closures', {}, ctx(false)), 'announcements.closures');
});

test('販促物: print.find は約束どおりに返し、販促物の ID を返す', async () => {
  const settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '見本商店株式会社', shortName: '見本商店', address: '東京都千代田区1-1', phone: '03-1234-5678' },
    printDesigns: { enabled: true },
  };
  const users = [{ id: 'u1', email: 'u1@alpha.example.jp', displayName: '店員', roles: ['member'], status: 'active' }];
  const repo = {
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    listTenantIds: async () => [T],
    listUserGroupIds: async () => [],
    appendAudit: async () => undefined,
    getUserSettings: async () => ({ notifications: { kinds: { print: true } } }),
    createNotification: async () => undefined,
    getFile: async () => null,
    listApprovalsForFileInput: async () => [],
  } as unknown as Repository;
  const stub = { name: 'stub', complete: async () => ({ text: '', tokensUsed: 0 }) } as unknown as LlmProvider;
  const service = new PrintDesignService({
    store: new MemoryPrintDesignStore(), repo, files: new MemoryFileStore(), llmFor: async () => stub, now: () => new Date('2026-10-06T00:00:00Z'),
  });
  const made = await service.create(who, { request: '秋のセールのチラシ。10/10（土）から' });
  if ('error' in made) throw new Error(made.error);
  await service.setPost(who, made.design.id, { postFrom: '2026-10-01', postTo: '2026-10-31', place: '入口' });
  let on = true;
  const ctx = () => ({ tenantId: T, userId: 'u1', printDesigns: { service, access: async () => (on ? { enabled: true } : null) } }) as unknown as ToolContext;

  const found = await call(PRINT_DESIGN_TOOLS, 'print.find', {}, ctx());
  assert.ok(found['items'].length > 0);
  assert.equal(found['items'][0].id, made.design.id);
  assert.equal(found['items'][0].place, '入口');
  assert.equal((await call(PRINT_DESIGN_TOOLS, 'print.find', { query: '当たらない言葉', state: 'ended' }, ctx()))['count'], 0);

  on = false;
  assertUnavailable(await call(PRINT_DESIGN_TOOLS, 'print.find', {}, ctx()), 'print.find');
});
