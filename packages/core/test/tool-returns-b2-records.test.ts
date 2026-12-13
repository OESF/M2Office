/**
 * @file 段 B2 で拡張機能に開く、業務の記録に書く道具（問い合わせ・ナレッジの整理・補助金）の返すものの定義（`returns`）と、
 * ID で指す形の単体テスト（仕様書 第54.4.2節・第54.4.4節、Q-464）。
 *
 * - 見本のデータ（メモリの店とサービス、見本の推論）で、行えたときと行えなかったとき（業務が切られている・見つからない・
 *   1 つに決まらない・ID でも言葉でも指していない）の両方を呼ぶ
 * - 返したものが定義に合う（`checkToolReturns` が空）ことと、記録が本当に書かれたこと・ID で指した記録だけが書き換わることを確かめる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type TenantSettings, type User, type UserGroup } from '@m2office/shared';
import {
  INQUIRY_TOOLS, InquiryService, LIBRARY_TOOLS, LibraryMailWatch, LibraryService, MemoryFileStore, MemoryInquiryStore, MemoryLibraryStore, MemorySubsidyStore,
  MockJGrants, MockMailbox, MockWorkspaceConnector, SUBSIDY_TOOLS, StubLlmProvider, SubsidyService, checkToolReturns, saveFile, silentLogger,
  type KnowledgeItem, type MailConnector, type MailHead, type MailMessage, type Repository, type TenantCredential, type Tool, type ToolContext,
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

/** 1 つに決まらなかった結果か（共通の候補の形）。 */
function assertCandidates(out: Record<string, any>, name: string, min = 2): void {
  assertUnavailable(out, name);
  assert.ok(Array.isArray(out['candidates']) && out['candidates'].length >= min, `${name} は候補を返すはず`);
  for (const c of out['candidates']) {
    assert.equal(typeof c.id, 'string');
    assert.ok(c.label, `${name} の候補に名前がありません`);
  }
}

const T = 't1';

// ───────── 問い合わせ ─────────

/** 窓口のアカウントをつないだ問い合わせの見本の環境（返事の下書きを書ける）。 */
async function inquirySetup() {
  MockMailbox.clear();
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, inquiries: { enabled: true, mailbox: null } };
  const creds = new Map<string, TenantCredential>();
  const users = [
    { id: 'boss', email: 'boss@alpha.example.jp', displayName: '責任者', roles: ['admin'], status: 'active' },
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '受付', roles: ['member'], status: 'active' },
  ];
  const repo = {
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    getTenantCredential: async (_t: string, kind: string) => creds.get(kind) ?? null,
    saveTenantCredential: async (c: TenantCredential) => { creds.set(c.kind, c); },
    deleteTenantCredential: async (_t: string, kind: string) => creds.delete(kind),
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    listUserGroupIds: async () => [],
    listTenantIds: async () => [T],
    getUserSettings: async () => ({ profile: { timezone: 'Asia/Tokyo' }, notifications: { kinds: { inquiry: false } } }),
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
    getRun: async () => null,
  } as unknown as Repository;
  const store = new MemoryInquiryStore();
  const service = new InquiryService({
    store, repo, llmFor: async () => new StubLlmProvider(),
    mailbox: { repo, box: { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.slice(4) } as never, sourceFor: () => 'mock' },
  });
  await service.connectMailbox({ tenantId: T, userId: 'boss' }, { email: 'info@alpha.example.jp', refreshToken: null });
  await service.ingest(T);
  const ctx = (on: boolean) => ({ tenantId: T, userId: 'u1', inquiries: { service, access: async () => (on ? { enabled: true } : null) } }) as unknown as ToolContext;
  return { service, store, ctx };
}

test('問い合わせ: inquiries.record は残した記録の ID を返し、ID で指した問い合わせに続きを足す。1 つに決まらなければ共通の候補を返す', async () => {
  const { store, ctx } = await inquirySetup();

  const made = await call(INQUIRY_TOOLS, 'inquiries.record', { text: 'いま田中さんから電話。見積もりがほしい。明日までに送る' }, ctx(true));
  assert.notEqual(made['available'], false);
  assert.equal(made['kind'], '新しい問い合わせ');
  assert.match(made['id'], /^inq-/);
  assert.equal(made['path'], `/inquiries/${made['id']}`);
  const saved = await store.get(T, made['id']);
  assert.ok(saved, '記録が本当に作られた');
  assert.equal(saved.from.name, '田中');
  assert.equal(made['addedTask']?.what, saved.nextTask?.what, '次にやることも残した');

  // ID で指すと、その問い合わせに足す（ほかの問い合わせは変えない）
  const other = await call(INQUIRY_TOOLS, 'inquiries.record', { text: 'いま田中さんから電話。別件で予約したい' }, ctx(true));
  assert.equal(other['kind'], '新しい問い合わせ');
  const before = (await store.events(T, other['id'])).length;
  const appended = await call(INQUIRY_TOOLS, 'inquiries.record', { text: '田中さんに見積もりを送った', inquiryId: made['id'] }, ctx(true));
  assert.equal(appended['kind'], '前の問い合わせの続き');
  assert.equal(appended['id'], made['id']);
  assert.deepEqual((await store.events(T, made['id'])).map((e) => e.direction), ['in', 'out'], 'ID で指した問い合わせに足した');
  assert.equal((await store.events(T, other['id'])).length, before, 'ほかの問い合わせは変えない');

  // 「田中さん」が 2 つあり、どちらの続きか決まらない
  assertCandidates(await call(INQUIRY_TOOLS, 'inquiries.record', { text: '田中さんに折り返した' }, ctx(true)), 'inquiries.record');
  assertUnavailable(await call(INQUIRY_TOOLS, 'inquiries.record', { text: '折り返した', inquiryId: 'inq-none' }, ctx(true)), 'inquiries.record');
  assertUnavailable(await call(INQUIRY_TOOLS, 'inquiries.record', { text: '' }, ctx(true)), 'inquiries.record');
  assertUnavailable(await call(INQUIRY_TOOLS, 'inquiries.record', { text: 'いま田中さんから電話' }, ctx(false)), 'inquiries.record');
});

test('問い合わせ: inquiries.reply_draft は ID か言葉で問い合わせを指し、reply_send に渡す返事の ID を返す', async () => {
  const { service, store, ctx } = await inquirySetup();
  const open = await service.list({ tenantId: T, userId: 'u1' }, { status: 'open' });
  const mail = open.find((i) => i.channel === 'mail')!;
  const form = open.find((i) => i.channel === 'form')!;

  // 言葉で指す
  const byWord = await call(INQUIRY_TOOLS, 'inquiries.reply_draft', { q: '佐々木' }, ctx(true));
  assert.notEqual(byWord['available'], false);
  assert.equal(byWord['inquiryId'], mail.id);
  assert.equal(byWord['to'], 'sasaki@example.net');
  const replies = await store.replies(T, mail.id);
  assert.equal(replies[0]?.id, byWord['replyId'], '返事の下書きが本当に書かれた');
  assert.equal(replies[0]?.status, 'draft', '送らない');

  // ID で指す（inquiries.list の結果の id と同じもの）
  const listed = await call(INQUIRY_TOOLS, 'inquiries.list', { q: '山本' }, ctx(true));
  assert.equal(listed['items'][0].id, form.id);
  const byId = await call(INQUIRY_TOOLS, 'inquiries.reply_draft', { inquiryId: listed['items'][0].id }, ctx(true));
  assert.equal(byId['inquiryId'], form.id);
  assert.equal(byId['to'], 'yamamoto@example.com');
  assert.equal((await store.replies(T, form.id))[0]?.id, byId['replyId'], 'ID で指した問い合わせに書いた');
  assert.equal((await store.replies(T, mail.id)).length, 1, 'ほかの問い合わせの返事は増やさない');

  // 1 つに決まらない・見つからない・どちらでも指していない・業務を切っている
  await service.record({ tenantId: T, userId: 'u1' }, 'いま田中さんから電話。見積もりがほしい');
  await service.record({ tenantId: T, userId: 'u1' }, 'いま田中さんから電話。別件で予約したい');
  assertCandidates(await call(INQUIRY_TOOLS, 'inquiries.reply_draft', { q: '田中' }, ctx(true)), 'inquiries.reply_draft');
  assertUnavailable(await call(INQUIRY_TOOLS, 'inquiries.reply_draft', { q: '見つからない人' }, ctx(true)), 'inquiries.reply_draft');
  assertUnavailable(await call(INQUIRY_TOOLS, 'inquiries.reply_draft', { inquiryId: 'inq-none' }, ctx(true)), 'inquiries.reply_draft');
  const none = await call(INQUIRY_TOOLS, 'inquiries.reply_draft', {}, ctx(true));
  assertUnavailable(none, 'inquiries.reply_draft');
  assert.match(none['reason'], /inquiryId/);
  assertUnavailable(await call(INQUIRY_TOOLS, 'inquiries.reply_draft', { q: '佐々木' }, ctx(false)), 'inquiries.reply_draft');
});

// ───────── ナレッジの整理 ─────────

type Msg = MailMessage & { threadId: string };

/** 偽の Gmail（やり取りだけ）。 */
function fakeMail(threads: Map<string, Msg[]>): MailConnector {
  return {
    threadHeads: async (_p: unknown, id: string): Promise<MailHead[]> => (threads.get(id) ?? []).map((m) => ({
      id: m.id, threadId: id, from: m.from, to: [], cc: [], subject: m.subject, snippet: m.snippet, receivedAt: m.receivedAt, labels: m.labels, bulk: false,
    })),
    thread: async (_p: unknown, id: string) => threads.get(id) ?? [],
    get: async (_p: unknown, id: string) => [...threads.values()].flat().find((m) => m.id === id) ?? null,
  } as unknown as MailConnector;
}

/** ナレッジの整理の見本の環境（共有・会社の知識・メールのやり取りまで）。推論は見本の推論。 */
function librarySetup() {
  const now = new Date('2026-11-13T03:00:00Z');
  const connector = new MockWorkspaceConnector(() => now);
  const store = new MemoryLibraryStore();
  const files = new MemoryFileStore();
  const knowledge: KnowledgeItem[] = [];
  const stored = new Map<string, unknown>();
  let enabled = true;
  const users: User[] = [
    { id: 'u1', tenantId: T, email: 'owner@corp.example', displayName: '持ち主', roles: ['member'], status: 'active' },
    { id: 'u2', tenantId: T, email: 'sales@corp.example', displayName: '営業の人', roles: ['member'], status: 'active' },
  ];
  const groups: UserGroup[] = [
    { id: 'g-sales1', tenantId: T, name: '営業一課', description: '', memberIds: ['u1', 'u2'] },
    { id: 'g-sales2', tenantId: T, name: '営業二課', description: '', memberIds: ['u2'] },
  ];
  const repo = {
    appendAudit: async () => undefined,
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, library: { enabled } }),
    listUserGroupIds: async (_t: string, userId: string) => groups.filter((g) => g.memberIds.includes(userId)).map((g) => g.id),
    listGroups: async () => groups,
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    findTenantById: async () => ({ id: T, workspaceDomain: 'corp.example' }),
    saveKnowledge: async (k: KnowledgeItem) => { knowledge.push(k); },
    createNotification: async () => undefined,
    getUserSettings: async () => DEFAULT_USER_SETTINGS,
    getFile: async (_t: string, id: string) => stored.get(id) ?? null,
    saveFileMeta: async (m: { id: string }) => { stored.set(m.id, m); },
    createFile: async (m: { id: string }) => { stored.set(m.id, m); },
    replaceFileMeta: async () => undefined,
    listArtifacts: async () => [],
  } as unknown as Repository;
  const service = new LibraryService({
    store, repo, files, drive: connector.drive as never, logger: silentLogger, llmFor: async () => new StubLlmProvider(), readerState: async () => 'ok', now: () => now,
  });
  const at = new Date(now.getTime() - 3_600_000).toISOString();
  const threads = new Map<string, Msg[]>([['thread-pay', [
    { id: 'thread-pay-1', threadId: 'thread-pay', from: '田中 <tanaka@sample.example.jp>', subject: '新店舗の支払い条件', snippet: '', body: '支払いは月末締め翌月末払いでお願いします。', receivedAt: at, unread: false, labels: ['INBOX'] },
  ]]]);
  // 「このやり取りも残して」の口をつなぐ（第44.18.1節）
  new LibraryMailWatch({ service, store, mail: fakeMail(threads), repo, access: async () => true, logger: silentLogger, now: () => now });
  const ctx = () => ({ tenantId: T, userId: 'u1', runId: 'run-1', repo, library: { service, access: async () => (enabled ? { enabled: true } : null) } }) as unknown as ToolContext;
  /** 本人の資料を 1 つ入れ、読み取りを終えた形にする。 */
  const put = async (name: string, fields: { title?: string; docType?: string; summary?: string } = {}) => {
    const r = await service.importFile({ tenantId: T, userId: 'u1' }, { name, bytes: new TextEncoder().encode(`${name} の中身。`) });
    assert.ok('item' in r);
    await store.finishRead(T, r.item.id, {
      readState: 'done', readNote: '', readScope: '', title: fields.title ?? name, docType: fields.docType ?? '見積', counterparty: 'A 社', summary: fields.summary ?? `${name} の要約`, keywords: [], tags: ['A 社'],
    });
    return r.item.id;
  };
  const upload = async (name: string) =>
    (await saveFile(repo, files, { tenantId: T, ownerUserId: 'u1', name, kind: 'txt', bytes: new TextEncoder().encode(`${name} の中身`), origin: 'upload', runId: null })).id;
  return { service, store, knowledge, ctx, put, upload, off: () => { enabled = false; } };
}

test('ナレッジの整理: library.add はファイルとメールのやり取り（見本の推論で要約）を資料に入れ、入れた資料の ID を返す', async () => {
  const env = librarySetup();
  const me = { tenantId: T, userId: 'u1' };

  const fileId = await env.upload('見積.txt');
  const added = await call(LIBRARY_TOOLS, 'library.add', { fileId }, env.ctx());
  assert.notEqual(added['available'], false);
  assert.equal(added['duplicate'], false);
  assert.ok(await env.store.get(me, added['item'].id), '資料が本当に入った');
  const again = await call(LIBRARY_TOOLS, 'library.add', { fileId }, env.ctx());
  assert.equal(again['duplicate'], true);
  assert.equal(again['item'].id, added['item'].id);

  // メールのやり取り（見本の推論は件名と最初の本文から要約を作る）
  const kept = await call(LIBRARY_TOOLS, 'library.add', { mailId: 'thread-pay' }, env.ctx());
  assert.notEqual(kept['available'], false);
  assert.equal(kept['untrusted'], true);
  const item = await env.store.get(me, kept['item'].id);
  assert.equal(item?.format, 'mail', 'やり取りが資料に入った');
  assert.match(kept['item'].summary, /月末締め翌月末払い/);

  assertUnavailable(await call(LIBRARY_TOOLS, 'library.add', {}, env.ctx()), 'library.add');
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.add', { fileId: 'file-none' }, env.ctx()), 'library.add');
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.add', { mailId: 'no-such-mail' }, env.ctx()), 'library.add');
  env.off();
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.add', { fileId }, env.ctx()), 'library.add');
});

test('ナレッジの整理: library.update・library.forget_mail・library.knowledge は ID で指した資料だけを書き換える', async () => {
  const env = librarySetup();
  const me = { tenantId: T, userId: 'u1' };
  const a = await env.put('見積_a.txt');
  const b = await env.put('見積_b.txt');

  const updated = await call(LIBRARY_TOOLS, 'library.update', { id: a, counterparty: 'B 社', tags: ['B 社', '保守'] }, env.ctx());
  assert.equal(updated['item'].id, a);
  assert.equal((await env.store.get(me, a))?.counterparty, 'B 社', '記録が本当に直った');
  assert.equal((await env.store.get(me, b))?.counterparty, 'A 社', 'ほかの資料は変えない');
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.update', { id: 'lib-none', title: 'x' }, env.ctx()), 'library.update');
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.update', { id: a }, env.ctx()), 'library.update');

  const k = await call(LIBRARY_TOOLS, 'library.knowledge', { id: a }, env.ctx());
  assert.equal(k['already'], false);
  assert.equal(env.knowledge.length, 1);
  assert.equal(env.knowledge[0]!.id, k['knowledgeId'], '会社の知識が本当に入った');
  assert.equal((await env.store.get(me, a))?.knowledgeId, k['knowledgeId']);
  assert.equal((await env.store.get(me, b))?.knowledgeId ?? null, null, 'ほかの資料は変えない');
  assert.equal((await call(LIBRARY_TOOLS, 'library.knowledge', { id: a }, env.ctx()))['already'], true);
  // 個人の情報に関わる資料は会社の知識にしない（いまの決まりのまま）
  const pay = await env.put('給与明細.txt', { title: '10 月の給与明細', docType: '給与明細' });
  const refused = await call(LIBRARY_TOOLS, 'library.knowledge', { id: pay }, env.ctx());
  assertUnavailable(refused, 'library.knowledge');
  assert.match(refused['reason'], /個人の情報/);
  assert.equal(env.knowledge.length, 1);
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.knowledge', { id: 'lib-none' }, env.ctx()), 'library.knowledge');

  const kept = await call(LIBRARY_TOOLS, 'library.add', { mailId: 'thread-pay' }, env.ctx());
  const forgot = await call(LIBRARY_TOOLS, 'library.forget_mail', { id: kept['item'].id }, env.ctx());
  assert.equal(forgot['removed'], true);
  assert.equal(await env.store.get(me, kept['item'].id), null, '目録から本当に外れた');
  const fileItem = await call(LIBRARY_TOOLS, 'library.forget_mail', { id: b }, env.ctx());
  assertUnavailable(fileItem, 'library.forget_mail');
  assert.equal(fileItem['removed'], false, 'ファイルの資料は外さない');
  assert.equal(fileItem['available'], false, '印が false のときは available も false（実行の記録が失敗と読む）');
  assert.ok(await env.store.get(me, b));

  env.off();
  for (const [name, args] of [['library.update', { id: a, title: 'x' }], ['library.knowledge', { id: a }], ['library.forget_mail', { id: a }]] as const) {
    assertUnavailable(await call(LIBRARY_TOOLS, name, args, env.ctx()), name);
  }
});

test('ナレッジの整理: library.share はグループを ID か名前で指し、決まらなければ共通の候補を返す。1 件も変えられなければ行えなかったとする', async () => {
  const env = librarySetup();
  const me = { tenantId: T, userId: 'u1' };
  const a = await env.put('見積_a.txt');
  const b = await env.put('見積_b.txt');

  // 「営業」は 2 つのグループに当たる
  const amb = await call(LIBRARY_TOOLS, 'library.share', { ids: [a], scope: 'group', group: '営業' }, env.ctx());
  assertCandidates(amb, 'library.share');
  assert.deepEqual(amb['candidates'].map((c: { id: string }) => c.id).sort(), ['g-sales1', 'g-sales2']);
  assert.equal((await env.store.get(me, a))?.shareScope, 'self', '決まらなければ共有しない');

  const byId = await call(LIBRARY_TOOLS, 'library.share', { ids: [a], scope: 'group', groupId: 'g-sales2' }, env.ctx());
  assert.notEqual(byId['available'], false);
  assert.equal(byId['shared'][0].id, a);
  assert.equal(byId['shared'][0].people, 1);
  assert.deepEqual((await env.store.shares(me, a)).map((s) => s.groupId), ['g-sales2'], 'ID で指したグループに共有した');
  assert.equal((await env.store.get(me, b))?.shareScope, 'self', 'ほかの資料は変えない');

  const byName = await call(LIBRARY_TOOLS, 'library.share', { ids: [b], scope: 'group', group: '営業一課' }, env.ctx());
  assert.deepEqual((await env.store.shares(me, b)).map((s) => s.groupId), ['g-sales1']);
  assert.equal(typeof byName['undo'], 'string');
  const back = await call(LIBRARY_TOOLS, 'library.share', { ids: [b], scope: 'self' }, env.ctx());
  assert.equal(back['undo'], null);
  assert.equal((await env.store.get(me, b))?.shareScope, 'self');

  // 機微な資料は会社で共有する前に止める（何も変えていないので行えなかったとする）
  const pay = await env.put('給与明細.txt', { title: '10 月の給与明細', docType: '給与明細' });
  const held = await call(LIBRARY_TOOLS, 'library.share', { ids: [pay], scope: 'company' }, env.ctx());
  assertUnavailable(held, 'library.share');
  assert.equal(held['held'][0].id, pay);
  assert.equal((await env.store.get(me, pay))?.shareScope, 'self');
  const failed = await call(LIBRARY_TOOLS, 'library.share', { ids: ['lib-none'], scope: 'company' }, env.ctx());
  assertUnavailable(failed, 'library.share');
  assert.equal(failed['failed'][0].id, 'lib-none');

  assertCandidates(await call(LIBRARY_TOOLS, 'library.share', { ids: [a], scope: 'group', groupId: 'g-none' }, env.ctx()), 'library.share');
  assertCandidates(await call(LIBRARY_TOOLS, 'library.share', { ids: [a], scope: 'group', group: '経理' }, env.ctx()), 'library.share');
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.share', { ids: [], scope: 'company' }, env.ctx()), 'library.share');
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.share', { ids: [a], scope: 'world' }, env.ctx()), 'library.share');
  env.off();
  assertUnavailable(await call(LIBRARY_TOOLS, 'library.share', { ids: [a], scope: 'company' }, env.ctx()), 'library.share');
});

// ───────── 補助金 ─────────

test('補助金: subsidies.mark は subsidies.find の id で候補を指し、指した候補だけの状態を変える。決まらなければ共通の候補を返す', async () => {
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
  const me = { tenantId: T, userId: 'u1' };
  await service.search(me);
  const ctx = (on: boolean) => ({ tenantId: T, userId: 'u1', subsidies: { service, access: async () => (on ? settings.subsidies : null) } }) as unknown as ToolContext;

  const found = await call(SUBSIDY_TOOLS, 'subsidies.find', {}, ctx(true));
  assert.ok(found['items'].length >= 2);
  const [first, second] = found['items'] as { id: string; name: string }[];
  const marked = await call(SUBSIDY_TOOLS, 'subsidies.mark', { subsidyId: first!.id, status: 'interested' }, ctx(true));
  assert.notEqual(marked['available'], false);
  assert.equal(marked['id'], first!.id);
  assert.equal(marked['name'], first!.name);
  assert.equal(marked['status'], '気になる');
  const after = await service.list(me);
  assert.equal(after.find((c) => c.id === first!.id)?.status, 'interested', '指した候補の状態が本当に変わった');
  assert.equal(after.find((c) => c.id === second!.id)?.status, 'new', 'ほかの候補は変えない');

  // 言葉で指す形（秘書のため）も残す
  const byWord = await call(SUBSIDY_TOOLS, 'subsidies.mark', { query: '省エネ', status: 'skipped' }, ctx(true));
  assert.equal(byWord['status'], '見送り');
  assert.equal((await service.list(me)).find((c) => c.id === byWord['id'])?.status, 'skipped');

  const many = await call(SUBSIDY_TOOLS, 'subsidies.mark', { query: '見本', status: 'interested' }, ctx(true));
  assertCandidates(many, 'subsidies.mark');
  assert.ok(many['candidates'].every((c: { id: string }) => after.some((s) => s.id === c.id)), '候補の id は subsidies.find の id と同じ');
  assertUnavailable(await call(SUBSIDY_TOOLS, 'subsidies.mark', { status: 'interested' }, ctx(true)), 'subsidies.mark');
  assertUnavailable(await call(SUBSIDY_TOOLS, 'subsidies.mark', { subsidyId: 'sub-none', status: 'interested' }, ctx(true)), 'subsidies.mark');
  assertUnavailable(await call(SUBSIDY_TOOLS, 'subsidies.mark', { query: '当たらない制度', status: 'interested' }, ctx(true)), 'subsidies.mark');
  assertUnavailable(await call(SUBSIDY_TOOLS, 'subsidies.mark', { subsidyId: second!.id, status: 'done' }, ctx(true)), 'subsidies.mark');
  assert.equal((await service.list(me)).find((c) => c.id === second!.id)?.status, 'new', '違う状態では変えない');
  assertUnavailable(await call(SUBSIDY_TOOLS, 'subsidies.mark', { subsidyId: first!.id, status: 'new' }, ctx(false)), 'subsidies.mark');
});
