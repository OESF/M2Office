/**
 * @file 道具が返すものの定義（`returns`）の単体テスト（仕様書 第54.4.2節、Q-458・Q-459）。
 *
 * - 拡張機能に開く道具（`BUILDER_TOOL_CATALOG`）は、どれも返すものの定義を持つ
 * - 見本のデータで実際に呼び、返したものが定義に合う（合わなければテストが落ちる）
 * - 確かめの部品が、合わないところを項目の道筋だけで返す（値を出さない）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_USER_SETTINGS } from '@m2office/shared';
import {
  BUILDER_TOOL_CATALOG, BUILTIN_TOOLS, MemoService, MemoryMemoStore, MockResearchProvider, MockWorkspaceConnector, ToolRegistry,
  checkToolReturns, describeReturns, type ToolContext, type ToolReturnsSchema,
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
  assert.equal(s, 'count?、items[]{id・title・due・completed}');
});
