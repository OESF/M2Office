/**
 * @file 段 B2 で拡張機能に開く、販売の書類と見積の書く道具（`sales.record_order`・`sales.update_order`・`sales.import_order`・
 * `sales.create_document`・`sales.revise`・`quote.create`・`quote.revise`・`quote.lost`）の返すものの定義（`returns`）の単体テスト
 * （仕様書 第54.4.2節・第54.4.4節、Q-464）。
 *
 * - 見本のデータ（メモリの店とサービス）で、行えたときと行えなかったとき（業務が切られている・見つからない・1 つに決まらない・
 *   何も指していない）の両方を呼び、返したものが定義に合う（`checkToolReturns` が空）ことを確かめる
 * - 行えたときは、記録が本当に書かれた・作られたことまで確かめる。ID で指したときは、その記録が書き換わり、ほかの記録が変わらないことを確かめる
 * - 見積の道具は、販売の書類の処理がある環境と無い環境（いままでの見積書の記録）の両方の道を呼ぶ
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import {
  MemoryFileStore, MemorySalesDocStore, MockWorkspaceConnector, QUOTE_TOOLS, SALES_DOC_TOOLS, SalesDocService, checkToolReturns, saveFile,
  type QuoteRecord, type Repository, type Tool, type ToolContext,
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

/** 行えなかった結果か（道具の印を false にし、理由は reason）。 */
function assertFailed(out: Record<string, any>, flag: string, name: string): void {
  assert.equal(out['available'], false, `${name} は行えなかったはず`);
  assert.equal(out[flag], false, `${name} の ${flag} が false でありません`);
  assert.equal(typeof out['reason'], 'string', `${name} の理由が reason にありません`);
}

const T = 't1';
const who = { tenantId: T, userId: 'u1' };

/** 販売の書類と受注の見本の環境（`tool-returns-b1-records.test.ts` と同じ作り）。 */
function salesSetup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', invoiceRegistrationNumber: 'T1234567890123' },
    invoice: { ...DEFAULT_TENANT_SETTINGS.invoice, paymentDue: '翌月末' },
    salesDocs: { enabled: true },
  };
  const users = [{ id: 'u1', email: 'u1@alpha.example.jp', displayName: '営業', roles: ['member'], status: 'active' }];
  const files: Record<string, unknown>[] = [];
  const artifacts: Record<string, unknown>[] = [];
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
    createArtifact: async (a: Record<string, unknown>) => { artifacts.push(a); },
  } as unknown as Repository;
  const fileStore = new MemoryFileStore();
  const service = new SalesDocService({ store: new MemorySalesDocStore(), repo, files: fileStore, llmFor: async () => null });
  const ctx = (): ToolContext => ({
    tenantId: T, userId: 'u1', runId: 'run-1', compartment: null, repo, files: fileStore, connector: {} as ToolContext['connector'],
    salesDocs: { service, access: async () => (settings.salesDocs.enabled ? settings.salesDocs : null) },
  });
  const upload = async (text: string) =>
    (await saveFile(repo, fileStore, { tenantId: T, ownerUserId: 'u1', name: '注文書.txt', kind: 'txt', bytes: new TextEncoder().encode(text), origin: 'upload', runId: null })).id;
  return { service, ctx, upload, artifacts, off: () => { settings = { ...settings, salesDocs: { enabled: false } }; } };
}

const ORDER = [
  '注文書', '株式会社アルファ商事 御中', '株式会社見本商事', '注文番号: PO-7788', '注文日: 2026年10月20日', '納期: 2026年11月5日',
  '支払条件: 20日締め翌月末払い', 'ケーブル3m 10 本 1,200 12,000', 'ルーター 2 台 15,000 30,000', '合計 46,300',
].join('\n');

test('受注: sales.record_order・sales.import_order は受注を作り、見積書は ID でも番号でも指せる。行えないときは imported: false と理由', async () => {
  const { service, ctx, upload, off } = salesSetup();

  // 電話で受けた注文
  const rec = await call(SALES_DOC_TOOLS, 'sales.record_order', { party: '株式会社見本商事', items: [{ name: 'ケーブル3m', quantity: 5, unit: '本', unitPrice: 1200 }], dueOn: '2026-12-20', customerRef: 'TEL-1' }, ctx());
  assert.equal(rec['imported'], true);
  assert.match(rec['order'].orderId, /^so-/);
  const saved = await service.getOrder(who, rec['order'].orderId);
  assert.equal(saved?.order.dueOn, '2026-12-20', '受注が本当に作られた');
  assert.equal(saved?.order.customerRef, 'TEL-1');
  // 同じ注文をもう一度 → 作らずに、もうある受注を返す（行えなかったのではない）
  const dup = await call(SALES_DOC_TOOLS, 'sales.record_order', { party: '株式会社見本商事', items: [{ name: 'ケーブル3m', quantity: 5, unit: '本' }], customerRef: 'TEL-1' }, ctx());
  assert.equal(dup['imported'], false);
  assert.equal(dup['duplicate'], true);
  assert.equal(dup['order'].orderId, rec['order'].orderId);
  assert.notEqual(dup['available'], false);
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.record_order', { party: '', items: [{ name: 'x' }] }, ctx()), 'imported', 'sales.record_order（取引先なし）');

  // 注文書のファイルから
  const imp = await call(SALES_DOC_TOOLS, 'sales.import_order', { fileId: await upload(ORDER) }, ctx());
  assert.equal(imp['imported'], true);
  assert.equal(imp['order'].customerRef, 'PO-7788');
  assert.ok(await service.getOrder(who, imp['order'].orderId));

  // 見積書から（ID で指す・番号で指す）。指した見積書が受注済みになり、ほかの見積書は変わらない
  const qa = await service.createQuote(who, { to: '株式会社見本商事', items: [{ name: 'ルーター', code: '', quantity: 2, unit: '台', unitPrice: 14000, taxRate: 10 }] }, null);
  const qb = await service.createQuote(who, { to: '株式会社見本商事', items: [{ name: 'ハブ', code: '', quantity: 1, unit: '台', unitPrice: 5000, taxRate: 10 }] }, null);
  assert.ok(!('error' in qa) && !('error' in qb));
  const found = await call(QUOTE_TOOLS, 'quote.search', { to: '見本' }, ctx());
  const idOfB = found['quotes'].find((q: Record<string, unknown>) => q['number'] === qb.doc.number).quoteId;
  const byId = await call(SALES_DOC_TOOLS, 'sales.import_order', { quoteNumber: idOfB }, ctx());
  assert.equal(byId['imported'], true);
  assert.equal(byId['order'].quote, qb.doc.number, '指した見積書（B）から受注にした');
  const quotes = await service.listQuotes(who);
  assert.equal(quotes.find((q) => q.id === qb.doc.id)?.outcome, 'won');
  assert.notEqual(quotes.find((q) => q.id === qa.doc.id)?.outcome, 'won', 'ほかの見積書は変わらない');
  const byNumber = await call(SALES_DOC_TOOLS, 'sales.import_order', { quoteNumber: qa.doc.number }, ctx());
  assert.equal(byNumber['imported'], true);
  assert.equal(byNumber['order'].quote, qa.doc.number);
  const again = await call(SALES_DOC_TOOLS, 'sales.import_order', { quoteNumber: qa.doc.id }, ctx());
  assert.equal(again['duplicate'], true, '同じ見積書から 2 度は作らない');

  // 行えなかったとき: 何も指していない・見つからない・業務を切っている
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.import_order', {}, ctx()), 'imported', 'sales.import_order（何も指していない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.import_order', { quoteNumber: 'Q-19990101-99' }, ctx()), 'imported', 'sales.import_order（見つからない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.import_order', { quoteParty: '取引の無い会社' }, ctx()), 'imported', 'sales.import_order（取引先の見積書が無い）');
  off();
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.record_order', { party: '株式会社見本商事', items: [{ name: 'x' }] }, ctx()), 'imported', 'sales.record_order（切っている）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.import_order', { quoteNumber: qa.doc.number }, ctx()), 'imported', 'sales.import_order（切っている）');
});

test('受注: sales.update_order は受注の ID でも番号でも指せ、指した受注だけを直す。相手の注文番号が重なれば candidates を返す', async () => {
  const { service, ctx, off } = salesSetup();
  const a = await call(SALES_DOC_TOOLS, 'sales.record_order', { party: '株式会社見本商事', items: [{ name: 'ケーブル3m', quantity: 5, unit: '本', unitPrice: 1200 }], customerRef: 'PO-1', dueOn: '2026-12-20' }, ctx());
  const b = await call(SALES_DOC_TOOLS, 'sales.record_order', { party: '有限会社サンプル', items: [{ name: 'ルーター', quantity: 1, unit: '台', unitPrice: 15000 }], customerRef: 'PO-1', dueOn: '2026-12-20' }, ctx());
  assert.equal(a['imported'], true);
  assert.equal(b['imported'], true);

  // ID で指す → その受注だけが直る
  const upd = await call(SALES_DOC_TOOLS, 'sales.update_order', { number: b['order'].orderId, dueOn: '2026-12-25' }, ctx());
  assert.equal(upd['updated'], true);
  assert.equal(upd['order'].orderId, b['order'].orderId);
  assert.equal((await service.getOrder(who, b['order'].orderId))?.order.dueOn, '2026-12-25');
  assert.equal((await service.getOrder(who, a['order'].orderId))?.order.dueOn, '2026-12-20', 'ほかの受注は変わらない');
  // 受注番号で指す
  const byNumber = await call(SALES_DOC_TOOLS, 'sales.update_order', { number: a['order'].number, terms: '月末締め翌月末払い' }, ctx());
  assert.equal(byNumber['updated'], true);
  assert.equal((await service.getOrder(who, a['order'].orderId))?.order.terms, '月末締め翌月末払い');

  // 相手の注文番号が 2 件に当たる → 直さずに候補
  const amb = await call(SALES_DOC_TOOLS, 'sales.update_order', { number: 'PO-1', dueOn: '2027-01-10' }, ctx());
  assertFailed(amb, 'updated', 'sales.update_order（1 つに決まらない）');
  assert.deepEqual(amb['candidates'].map((c: { id: string }) => c.id).sort(), [a['order'].orderId, b['order'].orderId].sort());
  assert.ok(amb['candidates'].every((c: { label: string }) => /^S-/.test(c.label)));
  assert.equal((await service.getOrder(who, a['order'].orderId))?.order.dueOn, '2026-12-20', '1 つに決まらなければ何も直さない');

  // 取り消す（ID で指す）
  const cancel = await call(SALES_DOC_TOOLS, 'sales.update_order', { number: a['order'].orderId, cancelReason: '先方の都合' }, ctx());
  assert.equal(cancel['cancelled'], true);
  assert.equal(cancel['orderId'], a['order'].orderId);
  assert.equal((await service.getOrder(who, a['order'].orderId))?.order.status, 'cancelled');
  // 取り消した受注は直せない・見つからない・何も指していない・業務を切っている
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.update_order', { number: a['order'].orderId, dueOn: '2027-01-10' }, ctx()), 'updated', 'sales.update_order（取り消した受注）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.update_order', { number: 'S-19990101-99' }, ctx()), 'updated', 'sales.update_order（見つからない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.update_order', { number: 'so-存在しない' }, ctx()), 'updated', 'sales.update_order（ID が見つからない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.update_order', {}, ctx()), 'updated', 'sales.update_order（何も指していない）');
  off();
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.update_order', { number: b['order'].orderId, dueOn: '2027-01-10' }, ctx()), 'updated', 'sales.update_order（切っている）');
});

test('書類: sales.create_document・sales.revise は受注・納品書・請求書を ID でも番号でも指せ、作った書類を返す。行えないときは created: false と理由', async () => {
  const { service, ctx, artifacts, off } = salesSetup();
  const order = await call(SALES_DOC_TOOLS, 'sales.record_order', { party: '株式会社見本商事', items: [{ name: 'ケーブル3m', quantity: 5, unit: '本', unitPrice: 1200 }], customerRef: 'PO-9', dueOn: '2026-12-20' }, ctx());
  const other = await call(SALES_DOC_TOOLS, 'sales.record_order', { party: '有限会社サンプル', items: [{ name: 'ルーター', quantity: 1, unit: '台', unitPrice: 15000 }], customerRef: 'PO-9', dueOn: '2026-12-20' }, ctx());

  // 受注の ID から納品書（作ったら発行済み）
  const delivery = await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'delivery', orderNumber: order['order'].orderId }, ctx());
  assert.equal(delivery['created'], true);
  assert.match(delivery['documentId'], /^sd-/);
  assert.equal(delivery['kind'], '納品書');
  const stored = (await service.get(who, delivery['documentId']))?.doc;
  assert.equal(stored?.orderId, order['order'].orderId, '指した受注につないだ');
  assert.ok(artifacts.some((x) => x['kind'] === 'sales-delivery'), '成果物も残す');
  // 受注番号から（ほかの受注の納品書）
  const delivery2 = await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'delivery', orderNumber: other['order'].number }, ctx());
  assert.equal((await service.get(who, delivery2['documentId']))?.doc.orderId, other['order'].orderId);

  // 納品書の ID から請求書の下書き → 下書きを ID で指して直す
  const invoice = await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'invoice', deliveryNumbers: [delivery['documentId']] }, ctx());
  assert.equal(invoice['created'], true);
  assert.equal(invoice['status'], '下書き');
  assert.equal(typeof invoice['next'], 'string');
  assert.deepEqual((await service.get(who, invoice['documentId']))?.doc.deliveryIds, [delivery['documentId']]);
  const edited = await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'invoice', documentId: invoice['documentId'], subject: '12 月分のケーブル' }, ctx());
  assert.equal(edited['created'], true);
  assert.equal((await service.get(who, invoice['documentId']))?.doc.subject, '12 月分のケーブル', '指した下書きが書き換わった');

  // 発行済みの納品書の訂正版（ID で指す・番号で指す）。指した書類だけに新しい版ができる
  const revised = await call(SALES_DOC_TOOLS, 'sales.revise', { number: delivery2['documentId'], notes: '数量を確かめました' }, ctx());
  assert.equal(revised['created'], true);
  const v2 = (await service.get(who, revised['documentId']))?.doc;
  assert.equal(v2?.previousId, delivery2['documentId'], '指した納品書の訂正版');
  assert.equal(v2?.version, 2);
  assert.equal((await service.get(who, delivery['documentId']))?.doc.superseded, false, 'ほかの納品書は変わらない');
  const byNumber = await call(SALES_DOC_TOOLS, 'sales.revise', { number: delivery2['number'], notes: 'もう一度' }, ctx());
  assert.equal(byNumber['created'], true);
  assert.equal((await service.get(who, byNumber['documentId']))?.doc.previousId, revised['documentId'], '番号なら新しい版から');

  // 行えなかったとき
  const amb = await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'delivery', orderNumber: 'PO-9' }, ctx());
  assertFailed(amb, 'created', 'sales.create_document（受注が 1 つに決まらない）');
  assert.equal(amb['candidates'].length, 2);
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'nothing' }, ctx()), 'created', 'sales.create_document（種類が違う）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'invoice', documentId: 'sd-存在しない' }, ctx()), 'created', 'sales.create_document（下書きが見つからない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'delivery', orderNumber: 'S-19990101-99' }, ctx()), 'created', 'sales.create_document（受注が見つからない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'receipt', invoiceNumber: 'I-19990101-99' }, ctx()), 'created', 'sales.create_document（請求書が見つからない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'delivery', documentId: delivery['documentId'] }, ctx()), 'created', 'sales.create_document（発行済みは書き換えない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.revise', { number: 'D-19990101-99' }, ctx()), 'created', 'sales.revise（見つからない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.revise', {}, ctx()), 'created', 'sales.revise（何も指していない）');
  off();
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'delivery', orderNumber: order['order'].orderId }, ctx()), 'created', 'sales.create_document（切っている）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.revise', { number: delivery['documentId'] }, ctx()), 'created', 'sales.revise（切っている）');
});

test('見積書（販売の書類の処理がある環境）: quote.create・quote.revise・quote.lost は見積書を ID でも番号でも指せ、指した見積書だけを書き換える', async () => {
  const { service, ctx, off } = salesSetup();
  const a = await call(QUOTE_TOOLS, 'quote.create', { to: '株式会社見本商事 山田様', items: [{ name: 'デザイン', quantity: 1, unitPrice: 300000 }] }, ctx());
  const b = await call(QUOTE_TOOLS, 'quote.create', { to: '有限会社サンプル', items: [{ name: '撮影', quantity: 1 }] }, ctx());
  assert.equal(a['created'], true);
  assert.match(a['quoteId'], /^sd-/);
  assert.equal(a['path'], `/sales/${a['quoteId']}`);
  assert.equal(a['total'], 330000);
  assert.equal(typeof a['docError'], 'string', 'Google ドキュメントに残せなくても見積書はできている');
  assert.deepEqual(b['missingPrice'], ['撮影']);
  assert.equal((await service.get(who, a['quoteId']))?.doc.kind, 'quote', '見積書が本当に作られた');
  // 販売の書類を切っていても、見積書は作れる（第42.14節）
  off();
  assert.equal((await call(QUOTE_TOOLS, 'quote.create', { items: [{ name: '保守', quantity: 1, unitPrice: 10000 }] }, ctx()))['created'], true);

  // 再見積: ID で指す → 指した見積書だけ新しい版になる
  const re = await call(QUOTE_TOOLS, 'quote.revise', { quote: b['quoteId'], items: [{ name: '撮影', quantity: 1, unitPrice: 50000 }] }, ctx());
  assert.equal(re['created'], true);
  assert.ok(Array.isArray(re['diff']));
  const reDoc = (await service.get(who, re['quoteId']))?.doc;
  assert.equal(reDoc?.previousId, b['quoteId']);
  assert.equal(reDoc?.total, 55000);
  assert.equal((await service.get(who, a['quoteId']))?.doc.superseded, false, 'ほかの見積書は変わらない');
  // 再見積: 番号で指す（版の付いた番号でもよい）
  const re2 = await call(QUOTE_TOOLS, 'quote.revise', { quote: re['number'], discountTotal: 5000 }, ctx());
  assert.equal(re2['created'], true);
  assert.equal((await service.get(who, re2['quoteId']))?.doc.previousId, re['quoteId']);

  // 失注: ID で指す → 指した見積書だけ失注
  const lost = await call(QUOTE_TOOLS, 'quote.lost', { quote: a['quoteId'], reason: '予算が合わない' }, ctx());
  assert.equal(lost['done'], true);
  const after = await service.listQuotes(who);
  assert.equal(after.find((q) => q.number === a['number'])?.outcome, 'lost');
  assert.equal(after.find((q) => q.id === re2['quoteId'])?.outcome ?? null, null, 'ほかの見積書は変わらない');
  // 失注: 番号で指す
  assert.equal((await call(QUOTE_TOOLS, 'quote.lost', { quote: re2['number'] }, ctx()))['done'], true);
  assert.equal((await service.get(who, re2['quoteId']))?.doc.outcome, 'lost');

  // 行えなかったとき: 品目が無い・見つからない・見積書でない ID・何も指していない
  assertFailed(await call(QUOTE_TOOLS, 'quote.create', { items: [] }, ctx()), 'created', 'quote.create（品目なし）');
  assertFailed(await call(QUOTE_TOOLS, 'quote.revise', { quote: 'Q-19990101-99', discountTotal: 1000 }, ctx()), 'created', 'quote.revise（見つからない）');
  assertFailed(await call(QUOTE_TOOLS, 'quote.revise', { quote: '' }, ctx()), 'created', 'quote.revise（何も指していない）');
  assertFailed(await call(QUOTE_TOOLS, 'quote.revise', { quote: re2['quoteId'], discountTotal: 999999999 }, ctx()), 'created', 'quote.revise（値引きが大きすぎる）');
  assertFailed(await call(QUOTE_TOOLS, 'quote.lost', { quote: 'sd-存在しない' }, ctx()), 'done', 'quote.lost（見つからない）');
  assertFailed(await call(QUOTE_TOOLS, 'quote.lost', {}, ctx()), 'done', 'quote.lost（何も指していない）');
});

test('見積書（販売の書類の処理が無い環境）: quote.create はいままでの見積書の記録に残し、quote.revise・quote.lost は行えなかったと返す', async () => {
  const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, '');
  const quotes: QuoteRecord[] = [{
    id: 'qt-old', tenantId: T, number: `Q-${day}-01`, requestedBy: 'u9', runId: 'r0', toName: '前の会社',
    items: [{ name: '保守（月額）', quantity: 1, unit: '式', unitPrice: 10000, taxRate: 10 }], subtotal: 10000, tax: 1000, total: 11000, validUntil: null, fileId: null,
    createdAt: new Date().toISOString(),
  }];
  const repo = {
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社テスト', taxRounding: 'floor' } }),
    listQuotes: async (_t: string, q: { to?: string } = {}) => quotes.filter((x) => !q.to || x.toName.includes(q.to)).slice().reverse(),
    countQuotesOn: async (_t: string, d: string) => quotes.filter((x) => x.number.startsWith(`Q-${d}-`)).length,
    createQuote: async (q: QuoteRecord) => { quotes.push(q); },
    createFile: async () => undefined,
    getFile: async () => null,
    createArtifact: async () => undefined,
  } as unknown as Repository;
  const ctx = { tenantId: T, userId: 'u1', runId: 'r1', compartment: null, repo, connector: new MockWorkspaceConnector(), files: new MemoryFileStore() } as unknown as ToolContext;

  const made = await call(QUOTE_TOOLS, 'quote.create', { to: '株式会社見本商事', items: [{ name: 'デザイン', quantity: 1, unitPrice: 300000 }, { name: '保守 (月額)', quantity: 12, unit: 'か月' }, { name: '撮影' }] }, ctx);
  assert.equal(made['created'], true);
  assert.equal(made['number'], `Q-${day}-02`);
  assert.deepEqual(made['fromPast'], ['保守 (月額)']);
  assert.deepEqual(made['missingPrice'], ['撮影']);
  assert.equal(typeof made['fileName'], 'string');
  assert.equal(quotes.at(-1)?.id, made['quoteId'], '見積書の記録が本当に残った');
  assert.equal(quotes.at(-1)?.toName, '株式会社見本商事');

  assertFailed(await call(QUOTE_TOOLS, 'quote.create', { items: [{ quantity: 1 }] }, ctx), 'created', 'quote.create（品目なし・処理なし）');
  assertFailed(await call(QUOTE_TOOLS, 'quote.revise', { quote: made['quoteId'], discountTotal: 1000 }, ctx), 'created', 'quote.revise（処理なし）');
  assertFailed(await call(QUOTE_TOOLS, 'quote.lost', { quote: made['quoteId'] }, ctx), 'done', 'quote.lost（処理なし）');
  assert.equal(quotes.length, 2, '行えなかったときは何も書かない');
});
