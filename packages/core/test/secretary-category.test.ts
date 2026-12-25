/**
 * @file 秘書が「カテゴリー」がどの機能のものかを見分ける単体テスト（仕様書 第45.17.1節、ADR-0142）。
 *
 * 手がかりがあればそのまま取り次ぐ。手がかりが無く、メールとサイトのどちらもあり得るときは 1 度だけ聞き返し、
 * 答えを取り次ぎの好みとして覚えて、次からは聞かない（三浦さん「わからないときは聞き返して欲しい」）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OFFICIAL_AGENTS, SITE_UPDATE_EDIT, Secretary, type LlmProvider, type Memory, type Repository } from '../src/index.js';

const SECRETARY_LOOKUP = OFFICIAL_AGENTS.find((a) => a.id === 'secretary-lookup')!;

function setup() {
  const memories: Memory[] = [];
  const started: { agentId: string; input: Record<string, unknown> }[] = [];
  const repo = {
    getTenantSettings: async () => ({ agents: { disabled: [] }, access: { scopes: {} }, company: { legalName: '', shortName: '' } }),
    getUserSettings: async () => ({ secretary: { name: '', callMe: '', style: 'polite' }, memory: { keepConversations: false, learning: true, excludes: [] } }),
    findUserById: async () => ({ id: 'u1', displayName: '三浦' }),
    listMemories: async () => memories,
    listRoutingMemories: async () => memories.filter((m) => m.kind === 'routing'),
    createMemory: async (m: Memory) => { memories.push(m); },
    deleteMemory: async (_t: string, _u: string, id: string) => { const i = memories.findIndex((m) => m.id === id); if (i >= 0) memories.splice(i, 1); },
    listUserCompartments: async () => [],
    listConversationsOfDay: async () => [],
    searchKnowledge: async () => ({ hits: [], rewrites: [] }),
    appendAudit: async () => undefined,
    appendConversation: async () => undefined,
    addLearningCount: async () => undefined,
  } as unknown as Repository;
  const llm = {
    name: 'fake',
    async complete(req: { messages: { role: string; content: string }[] }) {
      const system = req.messages[0]?.content ?? '';
      if (system.includes('入力を JSON のオブジェクトで返して')) return { text: '{}', tokensUsed: 1 };
      return { text: 'none', tokensUsed: 1 };
    },
  } as unknown as LlmProvider;
  const s = new Secretary({
    repo, llm, connector: {} as never, agents: [SITE_UPDATE_EDIT],
    startAgent: async (_t: string, _u: string, a: { id: string }, input: Record<string, unknown>) => { started.push({ agentId: a.id, input }); return { runId: `run-${started.length}`, already: false }; },
    startLookup: async () => ({ runId: 'run-lookup', already: false }),
    // メールの画面を使える人（カテゴリーの頼みを、メールのものとしても拾う）
    mail: { store: { categories: async () => [] } } as never,
  });
  return { s, started, memories };
}

test('手がかりのある「カテゴリー」はサイトの更新に取り次ぎ、聞き返さない', async () => {
  const { s, started } = setup();
  const reply = await s.respond('t', 'u1', 'ブログに「旅行」というカテゴリーを作って');
  assert.deepEqual(started.map((x) => x.agentId), [SITE_UPDATE_EDIT.id]);
  assert.doesNotMatch(reply.text, /ですか/);
});

test('手がかりの無い「カテゴリー」は 1 度だけ聞き返し、答えを覚えて、次からは聞かない', async () => {
  const { s, started, memories } = setup();
  const ask = await s.respond('t', 'u1', '採用というカテゴリーを作って');
  assert.equal(ask.text, 'メールのカテゴリーですか、サイト（WordPress）のカテゴリーですか。');
  assert.equal(started.length, 0, '聞き返すあいだは何もしない');
  await s.respond('t', 'u1', 'サイトのほう');
  assert.deepEqual(started.map((x) => x.agentId), [SITE_UPDATE_EDIT.id], '答えを受けて、聞き返した頼みを続ける');
  assert.equal(memories.filter((m) => m.kind === 'routing' && m.agentId === SITE_UPDATE_EDIT.id).length, 1, '答えを取り次ぎの好みとして覚える');
  const again = await s.respond('t', 'u1', 'イベントというカテゴリーを作って');
  assert.doesNotMatch(again.text, /メールのカテゴリーですか/, '2 度目は聞かない');
  assert.equal(started.length, 2);
});

/** 読み取りが決まった先を選ぶ秘書。メールの直しに届いた頼みと、調べものに回った頼みを数える。 */
function setupSort(to: string, agents = [SECRETARY_LOOKUP]) {
  const asked: string[] = [];
  const lookups: string[] = [];
  const viewing: unknown[] = [];
  const repo = {
    getTenantSettings: async () => ({ agents: { disabled: [] }, access: { scopes: {} }, company: { legalName: '', shortName: '' }, automation: {} }),
    getUserSettings: async () => ({ secretary: { name: '', callMe: '', style: 'polite', proactivity: 'low' }, memory: { keepConversations: true, learning: true, excludes: [] }, profile: { timezone: 'Asia/Tokyo' }, display: {} }),
    findUserById: async () => ({ id: 'u1', displayName: '本人', roles: [] }),
    listMemories: async () => [], listRoutingMemories: async () => [], listUserCompartments: async () => [], getUserProfile: async () => null,
    searchKnowledge: async () => ({ hits: [], rewrites: [] }), appendAudit: async () => undefined, appendConversation: async () => undefined, addLearningCount: async () => undefined,
  } as unknown as Repository;
  const llm = {
    name: 'fake',
    complete: async (req: { messages: { content: string }[] }) => ({
      text: req.messages[0]!.content.startsWith('秘書への頼みを読み取り') ? JSON.stringify({ reason: '', to, kind: '', open: [], refersBack: false, changes: true, ownTodo: false }) : '答え', tokensUsed: 1,
    }),
  } as unknown as LlmProvider;
  const s = new Secretary({
    repo, llm, connector: {} as never, agents,
    startAgent: async () => ({ runId: 'run-1', already: false }),
    startLookup: async (_t: string, _u: string, request: string) => { lookups.push(request); return { runId: 'run-lookup', already: false }; },
    mail: { store: { categories: async () => [] }, categoryRequest: async (_o: unknown, text: string, _now: Date, v?: unknown) => { asked.push(text); viewing.push(v); return { text: 'カテゴリーを直しました。', tokensUsed: 1 }; } } as never,
  });
  return { s, asked, lookups, viewing };
}

test('メールの分け方の直しかどうかは読み取りが決める。決まった言い方に当たらなくても届き、ほかの先を選んだら言い方の形で上書きしない', async () => {
  const sort = setupSort('mail-sort', [SECRETARY_LOOKUP, SITE_UPDATE_EDIT]);
  // カテゴリーの名前に「ホームページ」があってもサイトの頼みにしない
  for (const m of ['このメールは青木さんの件ではないよ', '本田さんのメールは青木さんのカテゴリーではなくホームページのカテゴリー']) await sort.s.respond('t', 'u1', m);
  assert.equal(sort.asked.length, 2);
  const look = setupSort('secretary-lookup');
  await look.s.respond('t', 'u1', '本田さんからのメールは青木さんのカテゴリーに入れてあったか調べて');
  assert.equal(look.lookups.length, 1);
  assert.equal(look.asked.length, 0);
});

test('開いている画面: 見ているメールやカテゴリーを直しに渡す。手がかりの無い「カテゴリー」も、メールの画面ならメールのこととみなして聞き返さない', async () => {
  const { s, asked, viewing } = setupSort('mail-sort', [SECRETARY_LOOKUP, SITE_UPDATE_EDIT]);
  const item = { kind: 'mail-category', id: 'mc-1', title: '青木慎一' };
  await s.respond('t', 'u1', 'このカテゴリーを削除して', undefined, { screen: { view: 'mail', label: 'メール', item } });
  assert.deepEqual(viewing, [item]);
  const ask = await s.respond('t', 'u1', 'このカテゴリーを削除して');
  assert.match(ask.text, /メールのカテゴリーですか、サイト/, '画面が分からなければ、いままでどおり聞き返す');
  assert.equal(asked.length, 1);
});
