/**
 * @file 段 B3 で拡張機能に開く、社外へ送る道具（`inquiries.reply_send`・`quote.prepare_mail`・`sales.prepare_mail`・
 * `schedule.send_candidates`・`schedule.confirm_prepare`・`schedule.invite`・`report.export`・`web_review.request_send`）の
 * 返すものの定義（`returns`）の単体テスト（仕様書 第54.4.2節・第54.4.4節）。
 *
 * - 見本のデータ（メモリの店・見本の窓口の箱・MockWorkspaceConnector）で、行えたときと行えなかったときの両方を呼び、
 *   返したものが定義に合う（`checkToolReturns` が空）ことを確かめる
 * - 社外へ送る道具は、エンジンと同じく先に `prepare` を呼び、返った `args`（digest などが入る）で `invoke` を呼ぶ。
 *   行えたときは、本当に送った・作った（見本の箱に届いた・予定ができた・日程調整の状態が変わった・ファイルを置いた）ことまで確かめる
 * - `sales.prepare_mail` は、呼んだ業務が発行できない（`allowedTools` に `sales.issue` が無い）ときに下書きを送る準備をしないことを確かめる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type AgentDefinition, type AuditEvent, type Job, type Notification, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, INQUIRY_TOOLS, InMemoryReportExportStore, InquiryService, MemoryFileStore, MemoryInquiryStore, MemorySalesDocStore, MemoryWebReviewStore,
  MockMailbox, MockWorkspaceConnector, OFFICIAL_AGENTS, QUOTE_TOOLS, REPORT_EXPORT_TOOLS, ReportExportService, SALES_DOC_TOOLS, SCHEDULE_TOOLS,
  SalesDocService, ScheduleReplyWatcher, StubLlmProvider, WEB_REVIEW_TOOLS, WebReviewService, checkToolReturns, saveFile,
  type ExportContent, type ExportSourceResolver, type QuoteRecord, type Repository, type ScheduleRequest, type Tool, type ToolContext, type WebReviewColumns,
} from '../src/index.js';

/** 道具を引き、返すものの定義と、その各項目の説明があることを確かめる。 */
function toolOf(tools: Tool[], name: string): Tool {
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, `${name} が見つかりません`);
  assert.ok(tool.returns, `${name} に返すものの定義がありません`);
  for (const [k, s] of Object.entries(tool.returns.properties)) assert.ok(s.description, `${name}.${k} に説明がありません`);
  return tool;
}

/** 道具を呼び、返したものが定義に合うことを確かめる。 */
async function call(tools: Tool[], name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, any>> {
  const tool = toolOf(tools, name);
  const out = await tool.invoke(args, ctx);
  assert.deepEqual(checkToolReturns(tool.returns!, out), [], `${name} が約束と違う形で返しました`);
  return out as Record<string, any>;
}

/**
 * 社外へ送る道具を、エンジンと同じく `prepare` → `invoke` の順に呼ぶ。`prepare` が ready を返さなければ失敗にする。
 *
 * @returns `invoke` が返したもの（定義に合うことは確かめ済み）
 */
async function callPrepared(tools: Tool[], name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, any>> {
  const tool = toolOf(tools, name);
  assert.ok(tool.prepare, `${name} に承認の前の確かめがありません`);
  const prepared = await tool.prepare(args, ctx);
  assert.equal(prepared.kind, 'ready', `${name} の承認の前の確かめが通りませんでした`);
  if (prepared.kind !== 'ready') throw new Error('ここには来ない');
  return call(tools, name, prepared.args, ctx);
}

/** 行えなかった結果か（道具の印を false にし、理由は reason）。`flag` を省くと、印は確かめない（業務が切られているとき）。 */
function assertFailed(out: Record<string, any>, flag: string | null, name: string): void {
  assert.equal(out['available'], false, `${name} は行えなかったはず`);
  if (flag) assert.equal(out[flag], false, `${name} の ${flag} が false でありません`);
  assert.equal(typeof out['reason'], 'string', `${name} の理由が reason にありません`);
}

const T = 't1';
const who = { tenantId: T, userId: 'u1' };

// ---------------------------------------------------------------------------
// 問い合わせの返事（`inquiries-mail.test.ts` と同じ作り）
// ---------------------------------------------------------------------------

/** 問い合わせの記録の見本の環境。 */
function inquirySetup() {
  MockMailbox.clear();
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, inquiries: { ...DEFAULT_TENANT_SETTINGS.inquiries, enabled: true, mailbox: null } };
  const creds = new Map<string, unknown>();
  const users = [
    { id: 'boss', email: 'boss@alpha.example.jp', displayName: '責任者', roles: ['admin'], status: 'active' },
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '受付', roles: ['member'], status: 'active' },
  ];
  const repo = {
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    getTenantCredential: async (_t: string, kind: string) => creds.get(kind) ?? null,
    saveTenantCredential: async (c: { kind: string }) => { creds.set(c.kind, c); },
    deleteTenantCredential: async (_t: string, kind: string) => creds.delete(kind),
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    listUserGroupIds: async () => [],
    listTenantIds: async () => [T],
    getUserSettings: async () => ({ profile: { timezone: 'Asia/Tokyo' }, notifications: { kinds: { inquiry: true } } }),
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
    getRun: async () => null,
  } as unknown as Repository;
  const store = new MemoryInquiryStore();
  const service = new InquiryService({
    store, repo, llmFor: async () => new StubLlmProvider(),
    mailbox: { repo, box: { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.slice(4) } as never, sourceFor: () => 'mock' },
  });
  let enabled = true;
  const ctx = (): ToolContext => ({
    tenantId: T, userId: 'u1', inquiries: { service, access: async () => (enabled ? { enabled: true, mailbox: null } : null) },
  } as unknown as ToolContext);
  return { service, store, ctx, off: () => { enabled = false; } };
}

test('問い合わせ: inquiries.reply_send は承認の前の確かめの digest で返事を送り、送った先を返す。行えないときは sent: false と理由', async () => {
  const { service, store, ctx, off } = inquirySetup();
  await service.connectMailbox({ tenantId: T, userId: 'boss' }, { email: 'info@alpha.example.jp', refreshToken: null });
  await service.ingest(T);
  const direct = (await service.list(who, { status: 'open' })).find((i) => i.channel === 'mail')!;
  const d = await service.draftReply(who, direct.id);
  assert.ok('reply' in d);
  if (!('reply' in d)) return;

  // 承認の前の確かめ → 返った args（digest 入り）で送る
  const sent = await callPrepared(INQUIRY_TOOLS, 'inquiries.reply_send', { replyId: d.reply.id }, ctx());
  assert.equal(sent['available'], true);
  assert.equal(sent['sent'], true);
  assert.equal(sent['replyId'], d.reply.id);
  assert.equal(sent['to'], 'sasaki@example.net');
  const box = MockMailbox.sent('info@alpha.example.jp');
  assert.equal(box.length, 1, '窓口の箱から本当に送った');
  assert.deepEqual(box[0]!.to, ['sasaki@example.net']);
  assert.equal((await store.replies(T, direct.id))[0]?.status, 'sent');

  // 行えなかったとき: 送った返事をもう一度・承認した中身と違う・見つからない・業務を切っている
  assertFailed(await call(INQUIRY_TOOLS, 'inquiries.reply_send', { replyId: d.reply.id, digest: 'x' }, ctx()), 'sent', 'inquiries.reply_send（送った返事）');
  const form = (await service.list(who, { status: 'open' })).find((i) => i.channel === 'form')!;
  const d2 = await service.draftReply(who, form.id);
  assert.ok('reply' in d2);
  if (!('reply' in d2)) return;
  assertFailed(await call(INQUIRY_TOOLS, 'inquiries.reply_send', { replyId: d2.reply.id, digest: '承認していない' }, ctx()), 'sent', 'inquiries.reply_send（digest が違う）');
  assertFailed(await call(INQUIRY_TOOLS, 'inquiries.reply_send', { replyId: 'reply-存在しない', digest: 'x' }, ctx()), 'sent', 'inquiries.reply_send（見つからない）');
  assert.equal(MockMailbox.sent('info@alpha.example.jp').length, 1, '行えなかったときは送らない');
  off();
  assertFailed(await call(INQUIRY_TOOLS, 'inquiries.reply_send', { replyId: d2.reply.id, digest: 'x' }, ctx()), null, 'inquiries.reply_send（切っている）');
});

// ---------------------------------------------------------------------------
// 販売の書類と見積書（`tool-returns-b2-sales.test.ts` と同じ作り）
// ---------------------------------------------------------------------------

/** 販売の書類と受注の見本の環境。`ctx` に渡したものは ToolContext に足す（`allowedTools`・`runId` など）。 */
function salesSetup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', invoiceRegistrationNumber: 'T1234567890123' },
    invoice: { ...DEFAULT_TENANT_SETTINGS.invoice, paymentDue: '翌月末' },
    salesDocs: { ...DEFAULT_TENANT_SETTINGS.salesDocs, enabled: true },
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
  const ctx = (more: Partial<ToolContext> = {}): ToolContext => ({
    tenantId: T, userId: 'u1', runId: 'run-1', compartment: null, repo, files: fileStore, connector: {} as ToolContext['connector'],
    salesDocs: { service, access: async () => (settings.salesDocs.enabled ? settings.salesDocs : null) },
    ...more,
  });
  return { service, ctx, files, off: () => { settings = { ...settings, salesDocs: { ...settings.salesDocs, enabled: false } }; } };
}

test('書類: sales.prepare_mail は発行できない業務（allowedTools に sales.issue が無い）では下書きを送る準備をしない。発行済みはいつでも送れる', async () => {
  const { ctx, files, off } = salesSetup();
  const order = await call(SALES_DOC_TOOLS, 'sales.record_order', { party: '株式会社見本商事', items: [{ name: 'ケーブル3m', quantity: 5, unit: '本', unitPrice: 1200 }], dueOn: '2026-12-20' }, ctx());
  const delivery = await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'delivery', orderNumber: order['order'].orderId }, ctx());
  const invoice = await call(SALES_DOC_TOOLS, 'sales.create_document', { kind: 'invoice', deliveryNumbers: [delivery['documentId']] }, ctx());
  assert.equal(delivery['created'], true);
  assert.equal(invoice['status'], '下書き');
  const builder = ctx({ allowedTools: ['sales.create_document', 'sales.prepare_mail', 'gmail.send'] });
  const issuer = ctx({ allowedTools: ['sales.create_document', 'sales.issue', 'sales.prepare_mail', 'gmail.send'] });

  // (1) 発行できない業務が下書きを指す → 行えない
  const refused = await call(SALES_DOC_TOOLS, 'sales.prepare_mail', { documentId: invoice['documentId'], sendTo: 'keiri@mihon.example.jp' }, builder);
  assertFailed(refused, null, 'sales.prepare_mail（発行できない業務の下書き）');
  assert.match(refused['reason'], /発行してから/);

  // (2) sales.issue を使える業務 → 下書きでも送る準備ができる（添えるのは下書きのファイル）
  const draft = await call(SALES_DOC_TOOLS, 'sales.prepare_mail', { documentId: invoice['documentId'], sendTo: 'keiri@mihon.example.jp' }, issuer);
  assert.equal(draft['available'], true);
  assert.equal(draft['to'], 'keiri@mihon.example.jp');
  assert.equal(draft['kind'], '請求書');
  assert.equal(draft['number'], null, '下書きの番号は発行で付く');
  assert.equal(draft['attachments'].length, 1);
  assert.equal(typeof draft['note'], 'string', '下書きであることを添える');
  // allowedTools を持たない（エンジンの外から呼ぶ）ときも、これまでどおり送る準備ができる
  assert.equal((await call(SALES_DOC_TOOLS, 'sales.prepare_mail', { documentId: invoice['documentId'], sendTo: 'keiri@mihon.example.jp' }, ctx()))['available'], true);

  // (3) 発行済みの書類は、発行できない業務でも送る準備ができる（この実行のファイルとして写して添える）
  const before = files.length;
  const issued = await call(SALES_DOC_TOOLS, 'sales.prepare_mail', { documentId: delivery['number'], sendTo: 'keiri@mihon.example.jp' }, builder);
  assert.equal(issued['available'], true);
  assert.equal(issued['kind'], '納品書');
  assert.equal(issued['number'], delivery['number']);
  assert.equal(issued['total'], 6600);
  assert.equal(files.length, before + 1, '発行済みの PDF をこの実行のファイルとして写した');
  assert.equal(issued['attachments'][0], files.at(-1)!['id']);
  assert.equal(files.at(-1)!['runId'], 'run-1');

  // 行えなかったとき: 送り先が無い・見つからない・ほかの依頼で作り直した下書き・業務を切っている
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.prepare_mail', { documentId: delivery['documentId'], sendTo: '' }, builder), null, 'sales.prepare_mail（送り先なし）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.prepare_mail', { documentId: 'sd-存在しない', sendTo: 'keiri@mihon.example.jp' }, builder), null, 'sales.prepare_mail（見つからない）');
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.prepare_mail', { documentId: invoice['documentId'], sendTo: 'keiri@mihon.example.jp' }, ctx({ runId: 'run-2', allowedTools: ['sales.issue'] })), null, 'sales.prepare_mail（ほかの依頼の下書き）');
  off();
  assertFailed(await call(SALES_DOC_TOOLS, 'sales.prepare_mail', { documentId: delivery['documentId'], sendTo: 'keiri@mihon.example.jp' }, builder), null, 'sales.prepare_mail（切っている）');
});

test('見積書: quote.prepare_mail はこの依頼で作った見積書の送り先と添えるファイルを返す（販売の書類の処理がある環境と無い環境）', async () => {
  const { ctx, off } = salesSetup();
  const q = await call(QUOTE_TOOLS, 'quote.create', { to: '株式会社見本商事 山田様', items: [{ name: 'デザイン', quantity: 1, unitPrice: 300000 }] }, ctx());
  assert.equal(q['created'], true);
  const mail = await call(QUOTE_TOOLS, 'quote.prepare_mail', { quoteId: q['quoteId'], sendTo: 'yamada@mihon.example.jp' }, ctx());
  assert.equal(mail['available'], true);
  assert.equal(mail['to'], 'yamada@mihon.example.jp');
  assert.equal(mail['attachments'].length, 1);
  assert.equal(mail['total'], 330000);
  assert.match(mail['subjectHint'], /御見積書/);
  // 行えなかったとき: 送り先が無い・ほかの依頼で作った・見つからない
  assertFailed(await call(QUOTE_TOOLS, 'quote.prepare_mail', { quoteId: q['quoteId'], sendTo: '' }, ctx()), null, 'quote.prepare_mail（送り先なし）');
  assertFailed(await call(QUOTE_TOOLS, 'quote.prepare_mail', { quoteId: q['quoteId'], sendTo: 'yamada@mihon.example.jp' }, ctx({ runId: 'run-2' })), null, 'quote.prepare_mail（ほかの依頼）');
  assertFailed(await call(QUOTE_TOOLS, 'quote.prepare_mail', { quoteId: 'sd-存在しない', sendTo: 'yamada@mihon.example.jp' }, ctx()), null, 'quote.prepare_mail（見つからない）');
  // 販売の書類を切っていても、見積書は送れる（第42.14節）
  off();
  assert.equal((await call(QUOTE_TOOLS, 'quote.prepare_mail', { quoteId: q['quoteId'], sendTo: 'yamada@mihon.example.jp' }, ctx()))['available'], true);

  // 販売の書類の処理が無い環境（いままでの見積書の記録）
  const quotes: QuoteRecord[] = [];
  const repo = {
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社テスト' } }),
    listQuotes: async () => quotes.slice().reverse(),
    countQuotesOn: async () => 0,
    createQuote: async (x: QuoteRecord) => { quotes.push(x); },
    createFile: async () => undefined,
    getFile: async () => null,
    createArtifact: async () => undefined,
  } as unknown as Repository;
  const legacy = (runId: string) => ({ tenantId: T, userId: 'u1', runId, compartment: null, repo, connector: new MockWorkspaceConnector(), files: new MemoryFileStore() } as unknown as ToolContext);
  const made = await call(QUOTE_TOOLS, 'quote.create', { to: '株式会社見本商事', items: [{ name: 'デザイン', quantity: 1, unitPrice: 100000 }] }, legacy('r1'));
  assert.equal(made['created'], true);
  const old = await call(QUOTE_TOOLS, 'quote.prepare_mail', { quoteId: made['quoteId'], sendTo: 'yamada@mihon.example.jp' }, legacy('r1'));
  assert.equal(old['available'], true);
  assert.equal(old['number'], made['number']);
  assert.deepEqual(old['attachments'], [quotes[0]!.fileId]);
  assert.equal(old['total'], 110000);
  assertFailed(await call(QUOTE_TOOLS, 'quote.prepare_mail', { quoteId: made['quoteId'], sendTo: 'yamada@mihon.example.jp' }, legacy('r2')), null, 'quote.prepare_mail（記録・ほかの依頼）');
});

// ---------------------------------------------------------------------------
// 社外との日程調整（`schedule-external.test.ts` と同じ作り）
// ---------------------------------------------------------------------------

const future = (days: number, hour = 5) => { const d = new Date(Date.now() + days * 86_400_000); d.setUTCHours(hour, 0, 0, 0); return d.toISOString(); };
const cands = [2, 3, 4].map((d) => ({ start: future(d), end: future(d, 6) }));

/** 日程調整の見本の環境。 */
function scheduleSetup() {
  const requests = new Map<string, ScheduleRequest>();
  const jobs: Job[] = [];
  const repo = {
    listTenantIds: async () => [T],
    findTenantById: async () => ({ id: T, workspaceDomain: 'alpha.example.jp' }),
    createScheduleRequest: async (r: ScheduleRequest) => { requests.set(r.id, r); },
    getScheduleRequest: async (_t: string, id: string) => requests.get(id) ?? null,
    listWaitingScheduleRequests: async () => [...requests.values()].filter((r) => r.status === 'waiting'),
    updateScheduleRequest: async (_t: string, id: string, patch: Partial<ScheduleRequest>) => { requests.set(id, { ...requests.get(id)!, ...patch }); },
    createNotification: async (_n: Notification) => undefined,
    appendAudit: async (_e: AuditEvent) => undefined,
    createJob: async (j: Job) => { jobs.push(j); },
    createRun: async () => undefined,
  } as unknown as Repository;
  const connector = new MockWorkspaceConnector();
  const ctx = { tenantId: T, userId: 'u1', runId: 'r1', compartment: null, repo, connector } as unknown as ToolContext;
  const confirm = OFFICIAL_AGENTS.find((a) => a.id === 'scheduling-confirm') as AgentDefinition;
  const watcher = new ScheduleReplyWatcher({ repo, connector, llmFor: async () => null, agentFor: async () => confirm });
  return { ctx, connector, requests, watcher };
}

test('日程調整: schedule.send_candidates・schedule.confirm_prepare・schedule.invite は候補を送り、選ばれた日時を返し、予定を作って招く。行えないときは印が false と理由', async () => {
  const { ctx, connector, requests, watcher } = scheduleSetup();
  const attendees = ['me@alpha.example.jp', 'tanaka@customer.example.jp'];

  // 候補を送る（承認の前の確かめ → 送る）。候補のメールが社外の人に届き、仮押さえと返事を待つ記録ができる
  const sent = await callPrepared(SCHEDULE_TOOLS, 'schedule.send_candidates', { title: '打ち合わせ', attendees, candidates: cands, subject: '日程のご相談', body: '候補です' }, ctx);
  assert.equal(sent['sent'], true);
  assert.notEqual(sent['available'], false);
  assert.equal(sent['source'], 'mock');
  assert.deepEqual(sent['to'], ['tanaka@customer.example.jp']);
  assert.equal(sent['holds'], 3);
  assert.equal(typeof sent['waiting'], 'string');
  const mail = connector.outbox.filter((o) => o.kind === 'mail');
  assert.equal(mail.length, 1, '候補のメールを本当に送った');
  assert.deepEqual((mail[0]!.body as { to: string[] }).to, ['tanaka@customer.example.jp']);
  const requestId = String(sent['requestId']);
  assert.equal(requests.get(requestId)?.status, 'waiting');

  // 行えなかったとき（送る）: 社内の人だけ・これからの候補が無い。何も送らない
  assertFailed(await call(SCHEDULE_TOOLS, 'schedule.send_candidates', { title: '打ち合わせ', attendees: ['me@alpha.example.jp'], candidates: cands, subject: 's', body: 'b' }, ctx), 'sent', 'schedule.send_candidates（社外の人がいない）');
  assertFailed(await call(SCHEDULE_TOOLS, 'schedule.send_candidates', { title: '打ち合わせ', attendees, candidates: [{ start: future(-2), end: future(-2, 6) }], subject: 's', body: 'b' }, ctx), 'sent', 'schedule.send_candidates（過去の候補だけ）');
  assert.equal(connector.outbox.filter((o) => o.kind === 'mail').length, 1, '行えなかったときは送らない');

  // 返事の前: 選ばれた日時は無く、招けない
  assertFailed(await call(SCHEDULE_TOOLS, 'schedule.confirm_prepare', { requestId }, ctx), null, 'schedule.confirm_prepare（返事の前）');
  assertFailed(await call(SCHEDULE_TOOLS, 'schedule.confirm_prepare', { requestId: 'sr-存在しない' }, ctx), null, 'schedule.confirm_prepare（見つからない）');
  assert.equal((await toolOf(SCHEDULE_TOOLS, 'schedule.invite').prepare!({ requestId }, ctx)).kind, 'problem', '返事の前は承認へ進まない');
  assertFailed(await call(SCHEDULE_TOOLS, 'schedule.invite', { requestId }, ctx), 'invited', 'schedule.invite（返事の前）');

  // 返事で 1 つ目が選ばれる → 選ばれた日時と参加者を返す
  assert.equal((await watcher.tick(new Date(Date.now() + 5 * 60_000))).chosen, 1);
  const chosen = await call(SCHEDULE_TOOLS, 'schedule.confirm_prepare', { requestId }, ctx);
  assert.equal(chosen['available'], true);
  assert.equal(chosen['requestId'], requestId);
  assert.equal(chosen['title'], '打ち合わせ');
  assert.equal(chosen['start'], cands[0]!.start);
  assert.equal(chosen['end'], cands[0]!.end);
  assert.deepEqual(chosen['attendees'], attendees);

  // 招く（承認の前の確かめ → 招く）。予定ができ、仮押さえを消し、日程調整が済みになる
  const invited = await callPrepared(SCHEDULE_TOOLS, 'schedule.invite', { requestId }, ctx);
  assert.equal(invited['invited'], true);
  assert.equal(invited['source'], 'mock');
  assert.deepEqual(invited['attendees'], attendees);
  const events = await connector.calendar.list(who, { from: future(1), to: future(6) });
  const ev = events.find((e) => e.id === invited['eventId']);
  assert.ok(ev, '予定を本当に作った');
  assert.deepEqual([ev.title, ev.start, ev.attendees], ['打ち合わせ', cands[0]!.start, attendees]);
  assert.equal(requests.get(requestId)?.status, 'done');
  assert.equal(connector.outbox.filter((o) => o.kind === 'event.cancel').length, 3, '仮押さえは 3 つとも消す');

  // 済んだ日程調整はもう招かない
  assertFailed(await call(SCHEDULE_TOOLS, 'schedule.invite', { requestId }, ctx), 'invited', 'schedule.invite（済んだ日程調整）');
  assertFailed(await call(SCHEDULE_TOOLS, 'schedule.invite', { requestId: 'sr-存在しない' }, ctx), 'invited', 'schedule.invite（見つからない）');
  // ほかの人の日程調整は見せない
  assertFailed(await call(SCHEDULE_TOOLS, 'schedule.confirm_prepare', { requestId }, { ...ctx, userId: 'u2' }), null, 'schedule.confirm_prepare（ほかの人）');
});

// ---------------------------------------------------------------------------
// 報告の書き出し（`report-export.test.ts` と同じ作り）
// ---------------------------------------------------------------------------

/** 報告の書き出しの見本の環境。 */
function exportSetup() {
  const users = [{ id: 'u1', email: 'u1@alpha.example', displayName: '総務', roles: ['member'], status: 'active' }];
  const repo = {
    findTenantById: async () => ({ id: T, workspaceDomain: 'alpha.example', subdomain: 'alpha' }),
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, shortName: 'アルファ' } }),
    getGoogleConnection: async () => null,
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const connector = new MockWorkspaceConnector();
  const store = new InMemoryReportExportStore();
  const doc: ExportContent = { kind: 'doc', title: '競合の分析（2026 年 12 月）', body: '## 見立て\n\n近くに新しい店ができました。', ai: true, feature: '競合の分析', path: '/competitors' };
  const resolve: ExportSourceResolver = async (viewer, source) => {
    if (source.kind === 'effect-report' && !viewer.roles.includes('admin')) return { error: '効果のレポートを書き出せるのは管理者です', status: 403 };
    if (source.kind === 'competitor-report') return doc;
    return { error: '報告が見つかりません', status: 404 };
  };
  const service = new ReportExportService({ repo, connector, store, resolve, appOrigin: async () => 'https://alpha.example.test' });
  const ctx = { tenantId: T, userId: 'u1', repo, reportExport: { service, catalog: async () => [] } } as unknown as ToolContext;
  return { ctx, connector, store };
}

test('書き出し: report.export は報告をドライブに置き、名前と置き場を返す。書き出せない種類・形・見られない報告は available: false と理由', async () => {
  const { ctx, connector, store } = exportSetup();
  const done = await callPrepared(REPORT_EXPORT_TOOLS, 'report.export', { kind: 'competitor-report', id: 'r1', format: 'Google ドキュメント' }, ctx);
  assert.equal(done['available'], true);
  assert.equal(done['exported'], true);
  assert.equal(done['folderName'], '競合の分析');
  assert.equal(done['replaced'], false);
  assert.equal(done['external'], false);
  assert.equal(typeof done['name'], 'string');
  assert.equal(store.records.length, 1, '書き出しを記録した');
  const file = await connector.drive.read(who, store.records[0]!.fileId);
  assert.ok(file?.text.includes('近くに新しい店ができました'), 'ドライブに本当に置いた');
  // 同じ報告をもう一度 → 同じファイルを入れ替える
  const again = await callPrepared(REPORT_EXPORT_TOOLS, 'report.export', { kind: 'competitor-report', id: 'r1', format: 'Google ドキュメント' }, ctx);
  assert.equal(again['replaced'], true);

  // 行えなかったとき（承認の前の確かめを通らない引数を、invoke に直に渡したとき）
  assertFailed(await call(REPORT_EXPORT_TOOLS, 'report.export', { kind: 'nope', id: 'r1' }, ctx), 'exported', 'report.export（書き出せない種類）');
  assertFailed(await call(REPORT_EXPORT_TOOLS, 'report.export', { kind: 'competitor-report', id: 'r1', format: 'Excel' }, ctx), 'exported', 'report.export（書き出せない形）');
  assertFailed(await call(REPORT_EXPORT_TOOLS, 'report.export', { kind: 'effect-report', id: 'e1' }, ctx), 'exported', 'report.export（見られない報告）');
  assertFailed(await call(REPORT_EXPORT_TOOLS, 'report.export', { kind: 'subsidy-list', id: 'current' }, ctx), 'exported', 'report.export（報告が無い）');
  assert.equal(store.records.length, 1, '行えなかったときは書き出さない');
  // 書き出しの部品が無い（使えない）
  assertFailed(await call(REPORT_EXPORT_TOOLS, 'report.export', { kind: 'competitor-report', id: 'r1' }, { ...ctx, reportExport: undefined } as unknown as ToolContext), null, 'report.export（使えない）');
});

// ---------------------------------------------------------------------------
// Web の分析の依頼文（`web-review.test.ts` と同じ作り）
// ---------------------------------------------------------------------------

const OCT4 = new Date('2026-10-04T01:00:00Z');
const fakeColumns: WebReviewColumns = { published: async () => [{ id: 'col-1', title: '春のコラム', url: 'https://www.alpha.example.jp/column/spring/' }] };

/** Web の分析の見本の環境。 */
function webReviewSetup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', shortName: 'アルファ', website: 'https://www.alpha.example.jp/' },
    webReview: { ...DEFAULT_TENANT_SETTINGS.webReview, enabled: true },
  };
  const creds = new Map<string, unknown>();
  const users = [{ id: 'boss', email: 'boss@alpha.example.jp', displayName: '責任者', roles: ['admin'], status: 'active' }];
  const repo = {
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    getTenantCredential: async (_t: string, kind: string) => creds.get(kind) ?? null,
    saveTenantCredential: async (c: { kind: string }) => { creds.set(c.kind, c); },
    deleteTenantCredential: async (_t: string, kind: string) => creds.delete(kind),
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    listUserGroupIds: async () => [],
    listTenantIds: async () => [T],
    getUserSettings: async () => ({ notifications: { kinds: { webReview: true } } }),
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const store = new MemoryWebReviewStore();
  const service = new WebReviewService({
    store, repo, llmFor: async () => null, columns: fakeColumns,
    data: { repo, box: { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.slice(4) } as never, sourceFor: () => 'mock' },
  });
  const connector = new MockWorkspaceConnector();
  let enabled = true;
  const ctx = { tenantId: T, userId: 'boss', connector, webReview: { service, access: async () => (enabled ? { enabled: true } : null) } } as unknown as ToolContext;
  return { service, store, connector, ctx, off: () => { enabled = false; } };
}

test('Web の分析: web_review.request_send は承認した依頼文を制作会社に送り、直すべき所の ID と送り先を返す。行えないときは sent: false と理由', async () => {
  const { service, store, connector, ctx, off } = webReviewSetup();
  const boss = { tenantId: T, userId: 'boss' };
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  await service.checkFindings(T, OCT4);
  const slow = (await service.findings(T)).find((f) => f.kind === 'slowMobile')!;
  assert.equal(await service.setAgency(boss, { email: 'web@agency.example.jp', name: '制作会社' }), null);

  // 承認の前の確かめ → 返った args（宛先と digest 入り）で送る。本人の Gmail（見本の接続口）から届く
  const sent = await callPrepared(WEB_REVIEW_TOOLS, 'web_review.request_send', { findingId: slow.id, to: 'web@agency.example.jp' }, ctx);
  assert.equal(sent['available'], true);
  assert.equal(sent['sent'], true);
  assert.equal(sent['findingId'], slow.id);
  assert.equal(sent['to'], 'web@agency.example.jp');
  assert.equal(sent['path'], '/web-review');
  const mail = connector.outbox.filter((o) => o.kind === 'mail');
  assert.equal(mail.length, 1, '依頼文を本当に送った');
  assert.deepEqual((mail[0]!.body as { to: string[] }).to, ['web@agency.example.jp']);
  assert.ok((await store.finding(T, slow.id))?.requestSentAt, '送った日時を残した');

  // 行えなかったとき: 承認した中身と違う（宛先が変わった・digest が違う）・見つからない・業務を切っている
  assertFailed(await call(WEB_REVIEW_TOOLS, 'web_review.request_send', { findingId: slow.id, to: 'other@agency.example.jp', digest: 'x' }, ctx), 'sent', 'web_review.request_send（宛先が違う）');
  assertFailed(await call(WEB_REVIEW_TOOLS, 'web_review.request_send', { findingId: slow.id, to: 'web@agency.example.jp', digest: '承認していない' }, ctx), 'sent', 'web_review.request_send（digest が違う）');
  assertFailed(await call(WEB_REVIEW_TOOLS, 'web_review.request_send', { findingId: 'wf-存在しない', to: 'web@agency.example.jp', digest: 'x' }, ctx), 'sent', 'web_review.request_send（見つからない）');
  assert.equal(connector.outbox.filter((o) => o.kind === 'mail').length, 1, '行えなかったときは送らない');
  off();
  assertFailed(await call(WEB_REVIEW_TOOLS, 'web_review.request_send', { findingId: slow.id, to: 'web@agency.example.jp', digest: 'x' }, ctx), null, 'web_review.request_send（切っている）');
});

test('段 B3 の 8 つの道具は、どれも返すものの定義を持ち、社外へ送る道具は承認の前の確かめを持つ', () => {
  const names = ['inquiries.reply_send', 'quote.prepare_mail', 'sales.prepare_mail', 'schedule.send_candidates', 'schedule.confirm_prepare', 'schedule.invite', 'report.export', 'web_review.request_send'];
  for (const name of names) {
    const tool = toolOf(BUILTIN_TOOLS, name);
    if (tool.risk === 'external-send') assert.ok(tool.prepare, `${name} に承認の前の確かめがありません`);
  }
});
