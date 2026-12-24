/**
 * @file 道具が返すものの定義（`returns`）の単体テスト（仕様書 第54.4.2節、Q-458・Q-459）。
 *
 * - 拡張機能に開く道具（`BUILDER_TOOL_CATALOG`）は、どれも返すものの定義を持つ（段 A で足した 29 を含む。第54.4.3節）
 * - 見本のデータで実際に呼び、返したものが定義に合う（合わなければテストが落ちる）
 * - 確かめの部品が、合わないところを項目の道筋だけで返す（値を出さない）
 * - 段 A までの書く道具も、行えなかったときは印を false にし `available: false` と `reason` を返す。実行の記録が失敗と読む（第54.4.4節）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS } from '@m2office/shared';
import {
  BUILDER_TOOL_CATALOG, BUILTIN_TOOLS, InMemorySlideDeckStore, InMemorySlideThemeStore, MemoService, MemoryMemoStore, MemoryNoticeStore,
  MockResearchProvider, MockWorkspaceConnector, NoticeService, SlideDeckService, SlideThemeService, ToolRegistry,
  checkToolReturns, describeReturns, failureOf, type ToolContext, type ToolReturnsSchema,
} from '../src/index.js';
import { MemoryFileStore } from '../src/files/store.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

/** 見本のデータで呼べる文脈を作る。 */
async function makeCtx(): Promise<ToolContext & { connector: MockWorkspaceConnector }> {
  const repo = {
    getTenantSettings: async () => ({}),
    findUserById: async (_t: string, id: string) => ({ id, email: `${id}@example.co.jp`, displayName: id, roles: [] }),
    getUserSettings: async () => structuredClone(DEFAULT_USER_SETTINGS),
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
    searchKnowledge: async () => ({
      hits: [{ id: 'k1', title: '就業規則', heading: '第23条（年次有給休暇）', path: [], citation: '就業規則 › 第23条', body: '年次有給休暇は…', source: '就業規則.pdf', category: 'rule', matchedBy: 'meaning' }],
      rewrites: [{ from: '有休', to: ['年次有給休暇'] }],
    }),
    getFile: async (_t: string, id: string) => (id === 'f1'
      ? { id: 'f1', tenantId: 't', ownerUserId: 'u1', name: 'メモ.txt', kind: 'txt', mime: 'text/plain', size: 12, sha256: '', origin: 'upload', runId: null, createdAt: '2026-12-13T00:00:00.000Z' }
      : null),
  };
  const files = new MemoryFileStore();
  await files.put('t', 'f1', new TextEncoder().encode('打ち合わせのメモ'));
  return {
    tenantId: 't', userId: 'u1', runId: 'r', compartment: null, repo: repo as never, files,
    connector: new MockWorkspaceConnector(),
    research: new MockResearchProvider(),
    memos: new MemoService({ store: new MemoryMemoStore(), repo: repo as never }),
    slideDecks: {
      get: async (_p: unknown, id: string) => (id === 'd1'
        ? { id: 'd1', kind: 'doc', title: '社内の案内', sharing: 'private', request: '案内文', userId: 'u1', body: '# 案内' }
        : null),
    } as never,
  };
}

const call = async (name: string, args: Record<string, unknown>, ctx: ToolContext) => {
  const tool = registry.get(name)!;
  const out = await tool.invoke(args, ctx);
  assert.deepEqual(checkToolReturns(tool.returns!, out), [], `${name} が約束と違う形で返しました`);
  return out as Record<string, any>;
};

test('拡張機能に開く道具は、どれも返すものの定義を持つ（Q-459）', () => {
  const missing = BUILDER_TOOL_CATALOG.filter((n) => !registry.get(n)?.returns);
  assert.deepEqual(missing, [], `返すものの定義が無い道具: ${missing.join(', ')}`);
  for (const n of BUILDER_TOOL_CATALOG) {
    for (const [k, s] of Object.entries(registry.get(n)!.returns!.properties)) assert.ok(s.description, `${n}.${k} に説明がありません`);
  }
});

test('読む道具: 見本のデータで呼んだ結果が約束に合う', async () => {
  const ctx = await makeCtx();
  const events = await call('calendar.list', {}, ctx);
  assert.ok(events['items'].length > 0);
  await call('calendar.freebusy', { emails: ['a@example.co.jp'] }, ctx);
  await call('calendar.freebusy', { emails: [] }, ctx);
  const mails = await call('gmail.search', { query: '見積' }, ctx);
  const first = (await call('gmail.search', { query: '' }, ctx))['items'][0] ?? mails['items'][0];
  if (first) await call('gmail.get', { id: first.id }, ctx);
  await call('gmail.get', { id: 'no-such-mail' }, ctx);
  await call('knowledge.search', { query: '有休' }, ctx);
  const found = await call('drive.search', { query: '' }, ctx);
  if (found['items'][0]) await call('drive.read', { fileId: found['items'][0].id }, ctx);
  await call('drive.read', { fileId: 'no-such-file' }, ctx);
  await call('docs.get', { draftId: 'd1' }, ctx);
  await call('docs.get', { draftId: 'none' }, ctx);
  await call('tasks.list', {}, ctx);
  await call('file.read_text', { fileId: 'f1' }, ctx);
  await call('file.read_text', { fileId: 'none' }, ctx);
  await call('web.research', { topic: '中小企業の人手不足' }, ctx);
  await call('web.research', { topic: '' }, ctx);
  await call('directory.search', { query: '' }, ctx);
});

test('作る・書く・送る道具: 見本のデータで呼んだ結果が約束に合う', async () => {
  const ctx = await makeCtx();
  const doc = await call('docs.create', { title: '議事メモ', body: '1 行目' }, ctx);
  await call('docs.create', { title: '空' }, ctx);
  await call('docs.append', { documentId: doc['file'].id, text: '2 行目' }, ctx);
  await call('docs.append', { documentId: 'none', text: 'x' }, ctx);
  const sheet = await call('sheets.create', { title: '訪問の記録', columns: ['日付', '会社'], rows: [['12/1', '見本工業']] }, ctx);
  await call('sheets.append', { spreadsheetId: sheet['file'].id, rows: [['12/2', '見本商事']] }, ctx);
  await call('sheets.append', { spreadsheetId: sheet['file'].id, rows: [] }, ctx);
  await call('sheets.read', { spreadsheetId: sheet['file'].id }, ctx);
  await call('sheets.read', { spreadsheetId: 'none' }, ctx);
  await call('gmail.create_draft', { to: 'a@customer.example', subject: '件名', body: '本文' }, ctx);
  const task = await call('tasks.create', { title: '請求書を確かめる', due: '2026-12-20' }, ctx);
  await call('tasks.complete', { taskId: task['taskId'] }, ctx);
  await call('tasks.complete', { taskId: 'none' }, ctx);
  const memo = await call('memo.add', { text: '明日 9 時に電話する', remindAt: '2026-12-14T09:00:00+09:00' }, ctx);
  assert.equal(memo['added'], true);
  await call('memo.list', {}, ctx);
  await call('memo.list', { query: '電話' }, ctx);
  await call('notification.send', { title: 'お知らせ', body: '本文' }, ctx);
  await call('notification.send', { title: 'x', body: 'y', to: 'other' }, ctx);
  await call('gmail.send', { to: ['a@customer.example'], subject: '件名', body: '本文' }, ctx);
  await call('gmail.send', { to: [], subject: '件名', body: '本文' }, ctx);
  const ev = await call('calendar.create', { title: '打ち合わせ', start: '2026-12-15T10:00:00+09:00', end: '2026-12-15T11:00:00+09:00', attendees: [], room: '会議室' }, ctx);
  await call('calendar.update', { eventId: ev['eventId'], title: '打ち合わせ（変更）' }, ctx);
  await call('calendar.update', { eventId: 'none', title: 'x' }, ctx);
  await call('chat.post', { space: 'spaces/AAAA', text: 'こんにちは' }, ctx);
});

/** 段 A で足した道具（第54.4.3節）を呼べる文脈。作った文書・表・スライド・社内のお知らせ・ファイルの保存まで動かす。 */
async function makeStageACtx() {
  const files = new Map<string, Record<string, unknown>>();
  const repo = {
    getTenantSettings: async () => structuredClone(DEFAULT_TENANT_SETTINGS),
    findTenantById: async () => ({ id: 't', workspaceDomain: 'example.co.jp' }),
    findUserById: async (_t: string, id: string) => ({ id, email: `${id}@example.co.jp`, displayName: id, roles: [] }),
    getUserSettings: async () => structuredClone(DEFAULT_USER_SETTINGS),
    listUserGroupIds: async () => [],
    listGroups: async () => [],
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
    createArtifact: async () => undefined,
    createFile: async (m: Record<string, unknown>) => { files.set(String(m['id']), m); },
    getFile: async (_t: string, id: string) => files.get(id) ?? null,
  };
  const store = new MemoryFileStore();
  const put = async (id: string, name: string, kind: string, text: string) => {
    const bytes = new TextEncoder().encode(text);
    files.set(id, { id, tenantId: 't', ownerUserId: 'u1', name, kind, mime: 'text/plain', size: bytes.byteLength, sha256: '', origin: 'upload', runId: null, createdAt: '2026-12-13T00:00:00.000Z' });
    await store.put('t', id, bytes);
  };
  await put('v1', '契約書（前）.txt', 'txt', '第1条（目的）\n本契約は業務の委託を定める。\n第2条（期間）\n期間は1年とする。');
  await put('v2', '契約書（後）.txt', 'txt', '第1条（目的）\n本契約は業務の委託を定める。\n第2条（期間）\n期間は2年とする。');
  await put('c1', '訪問の記録.csv', 'csv', '日付,会社,件数\n12/1,見本工業,3\n12/2,見本商事,1');
  const connector = new MockWorkspaceConnector();
  const notices = new NoticeService({ store: new MemoryNoticeStore({ u1: '総務' }), repo: repo as never });
  // 期限を過ぎたお知らせは一覧に出ないので、期限はテストを流す日から決める
  const now = new Date();
  await notices.create('t', 'u1', { title: '年末調整の書類', body: '期限までに総務へ', all: true, dueOn: new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10) }, now);
  const ctx: ToolContext = {
    tenantId: 't', userId: 'u1', runId: 'r', compartment: null, repo: repo as never, files: store, connector,
    memos: new MemoService({ store: new MemoryMemoStore(), repo: repo as never }),
    slideDecks: new SlideDeckService({ store: new InMemorySlideDeckStore(), repo: repo as never, connector }),
    slideThemes: new SlideThemeService({ store: new InMemorySlideThemeStore(), connector }),
    notices,
  };
  return ctx;
}

test('段 A で足した道具: 見本のデータで呼んだ結果が約束に合う（第54.4.3節）', async () => {
  const ctx = await makeStageACtx();
  // メール・予定
  await call('gmail.list', {}, ctx);
  await call('gmail.unread', { limit: 1 }, ctx);
  const ev = await call('calendar.create', { title: '打ち合わせ', start: '2026-12-15T10:00:00+09:00', end: '2026-12-15T11:00:00+09:00', attendees: [] }, ctx);
  assert.equal((await call('calendar.cancel', { eventId: ev['eventId'] }, ctx))['cancelled'], true);
  assert.equal((await call('calendar.cancel', { eventId: 'none' }, ctx))['cancelled'], false);
  // メモ・社内のお知らせ
  const memo = await call('memo.add', { text: '見積を送る', kind: 'todo' }, ctx);
  assert.equal((await call('memo.update', { id: memo['memo'].id, action: 'done' }, ctx))['updated'], true);
  await call('memo.update', { id: 'none', action: 'done' }, ctx);
  await call('memo.update', { id: memo['memo'].id, action: 'unknown' }, ctx);
  assert.equal((await call('notices.list', {}, ctx))['notices'].length, 1);
  await call('notices.list', {}, { ...ctx, notices: undefined });
  // ドライブ
  await call('drive.create_folder', { name: '見積' }, ctx);
  const doc = await call('docs.create', { title: '議事メモ', body: '1 行目' }, ctx);
  assert.equal((await call('drive.share_company', { fileId: doc['file'].id }, ctx))['shared'], true);
  await call('drive.share_company', { fileId: 'none' }, ctx);
  assert.equal((await call('drive.share', { fileId: doc['file'].id, emails: ['a@customer.example'] }, ctx))['shared'], true);
  await call('drive.share', { fileId: doc['file'].id, emails: [] }, ctx);
  // ドキュメント・スプレッドシート・スライド
  const d = await call('docs.draft', { title: '社内の案内', body: '# 案内\n本文' }, ctx);
  assert.ok(d['draftId'], '文書を作れた');
  await call('docs.draft', { title: '空', body: '' }, ctx);
  await call('docs.list', {}, ctx);
  await call('docs.share', { draftId: d['draftId'], sharing: '会社で共有' }, ctx);
  await call('docs.share', { draftId: 'none', sharing: '自分だけ' }, ctx);
  const sh = await call('sheets.draft', { title: '訪問の記録', columns: ['日付', '会社'], rows: [['12/1', '見本工業']] }, ctx);
  assert.ok(sh['draftId'], '表を作れた');
  await call('sheets.draft', { title: '空', columns: [] }, ctx);
  await call('sheets.list', {}, ctx);
  await call('sheets.get', { draftId: sh['draftId'] }, ctx);
  await call('sheets.get', { draftId: 'none' }, ctx);
  await call('sheets.share', { draftId: sh['draftId'], sharing: '会社で共有' }, ctx);
  assert.ok((await call('slides.template', {}, ctx))['message']);
  const deck = await call('slides.create', { title: '来期の方針', slides: [{ layout: 'BULLET', title: '重点', body: '採用\n育成', takeaway: '人を増やす' }], images: false }, ctx);
  assert.ok(deck['deckId'], `スライドを作れた: ${JSON.stringify(deck)}`);
  await call('slides.list', {}, ctx);
  assert.ok((await call('slides.get', { deckId: deck['deckId'] }, ctx))['plan']);
  await call('slides.get', { deckId: 'none' }, ctx);
  await call('slides.share', { deckId: deck['deckId'], sharing: '自分だけ' }, ctx);
  await call('slides.list', {}, { ...ctx, slideDecks: undefined });
  // ファイルの形
  await call('document.create', { title: '議事録', body: '決めたこと' }, ctx);
  await call('docx.render', { title: '案内', blocks: [{ heading: '案内' }, { text: '本文' }] }, ctx);
  assert.equal((await call('docx.redline', { fileId: 'v1', edits: [{ before: '1年', after: '2年', reason: '期間を延ばす' }] }, ctx))['created'], true);
  await call('docx.redline', { fileId: 'none', edits: [] }, ctx);
  assert.equal((await call('pdf.render', { title: '納品書', rows: [{ name: '作業', quantity: 1, unitPrice: 1000, amount: 1000 }] }, ctx))['created'], true);
  await call('pdf.render', { title: '納品書', rows: [] }, ctx);
  await call('sheet.render', { title: '一覧', format: 'csv', columns: ['a'], rows: [['1']] }, ctx);
  await call('sheet.render', { title: '一覧', columns: [], rows: [] }, ctx);
  assert.equal((await call('sheet.read', { fileId: 'c1' }, ctx))['rows'].length, 3);
  await call('sheet.read', { fileId: 'v1' }, ctx);
  const cmp = await call('file.compare', { before: 'v1', after: 'v2' }, ctx);
  assert.ok(cmp['changes'].length > 0);
  await call('file.compare', { before: 'none', after: 'v2' }, ctx);
  // 会議・フォーム
  assert.equal((await call('meet.transcript', {}, ctx))['available'], true);
  await call('meet.transcript', { meetingId: 'none' }, ctx);
  assert.equal((await call('forms.responses', { formId: 'mock-file-t-3' }, ctx))['count'], 3);
  await call('forms.responses', { formId: 'none' }, ctx);
});

test('段 A までの書く道具: 行えなかったときは available が false で、実行の記録が失敗と読む（第54.4.4節）', async () => {
  const ctx = await makeStageACtx();
  /** 行えなかった結果か（印が false・available が false・理由がある・実行の記録が失敗と読む）。 */
  const failed = async (name: string, args: Record<string, unknown>, flag: string, c: ToolContext = ctx) => {
    const out = await call(name, args, c);
    assert.ok(out[flag] === false || out[flag] === 0, `${name} の ${flag} が false でない`);
    assert.equal(out['available'], false, `${name} が available: false を返さない`);
    assert.ok(typeof out['reason'] === 'string' && out['reason'], `${name} が理由を返さない`);
    assert.equal(failureOf({ result: out }), out['reason'], `${name} を実行の記録が失敗と読まない`);
  };
  const doc = await call('docs.create', { title: '議事メモ', body: '1 行目' }, ctx);
  await failed('docs.create', { title: '空' }, 'created');
  await failed('docs.append', { documentId: 'none', text: 'x' }, 'appended');
  await failed('sheets.append', { spreadsheetId: 'none', rows: [['1']] }, 'appended');
  await failed('tasks.complete', { taskId: 'none' }, 'completed');
  await failed('memo.update', { id: 'none', action: 'done' }, 'updated');
  await failed('memo.update', { id: 'none', action: 'unknown' }, 'updated');
  await failed('memo.add', { text: 'x' }, 'added', { ...ctx, memos: undefined });
  await failed('notification.send', { title: 'x', body: 'y', to: 'other' }, 'sent');
  await failed('gmail.send', { to: [], subject: '件名', body: '本文' }, 'sent');
  await failed('calendar.update', { eventId: 'none', title: 'x' }, 'updated');
  await failed('calendar.cancel', { eventId: 'none' }, 'cancelled');
  await failed('drive.share', { fileId: doc['file'].id, emails: [] }, 'shared');
  await failed('drive.share', { fileId: 'none', emails: ['a@customer.example'] }, 'shared');
  await failed('drive.share_company', { fileId: 'none' }, 'shared');
  await failed('pdf.render', { title: '納品書', rows: [] }, 'created');
  await failed('sheet.render', { title: '一覧', columns: [], rows: [] }, 'created');

  // 何もすることが無かっただけのときは失敗にしない（足す行が無い・本人が受け取らない種類の知らせ）
  const sheet = await call('sheets.create', { title: '訪問の記録', columns: ['日付'], rows: [] }, ctx);
  const none = await call('sheets.append', { spreadsheetId: sheet['file'].id, rows: [] }, ctx);
  assert.equal(none['appended'], 0);
  assert.equal(failureOf({ result: none }), null);
  assert.ok(none['note']);
  const quiet = { ...ctx, repo: { ...(ctx.repo as object), getUserSettings: async () => ({ ...structuredClone(DEFAULT_USER_SETTINGS), notifications: { ...DEFAULT_USER_SETTINGS.notifications, kinds: { ...DEFAULT_USER_SETTINGS.notifications.kinds, run: false } } }) } } as never;
  const skipped = await call('notification.send', { title: 'x', body: 'y' }, quiet);
  assert.equal(skipped['sent'], false);
  assert.equal(failureOf({ result: skipped }), null);
  assert.ok(skipped['note']);
});

test('確かめ: 合わないところを、値を出さずに項目の道筋で返す', () => {
  const schema: ToolReturnsSchema = {
    properties: {
      count: { type: 'number', description: '数' },
      items: { type: 'array', description: '一覧', items: { type: 'object', description: '1 件', properties: { id: { type: 'string', description: 'ID' }, due: { type: 'string', description: '期限', nullable: true } } } },
    },
  };
  assert.deepEqual(checkToolReturns(schema, { count: 1, items: [{ id: 'a', due: null }] }), []);
  const bad = checkToolReturns(schema, { count: '1', items: [{ id: 2, due: null, secret: '中身' }], extra: true });
  assert.deepEqual(bad, [
    'count: number のはずが string です',
    'items[].id: string のはずが number です',
    'items[].secret: 約束にない項目です',
    'extra: 約束にない項目です',
  ]);
  assert.ok(!bad.join().includes('中身'), '値を出さない');
  assert.deepEqual(checkToolReturns(schema, { items: [] }), ['count: 約束の項目がありません']);
  // 行えなかった結果は、約束の項目が無くてもよい（実行の仕組みが断られた読む道具の結果を直す形）
  assert.deepEqual(checkToolReturns(schema, { source: 'google', available: false, reason: '取得できませんでした' }), []);
  assert.deepEqual(checkToolReturns(schema, [1]), ['オブジェクトのはずが array です']);
});

test('返すものの定義を短い文にする（推論と開発者マニュアルに見せる）', () => {
  const s = describeReturns(registry.get('tasks.list')!.returns!);
  assert.equal(s, 'count?、items[]{id・title・due・completed・url?}');
});
