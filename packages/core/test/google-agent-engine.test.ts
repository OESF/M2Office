/**
 * @file Google の確かめの問いで、業務を止めて続けることの確かめ（仕様書 第14.3.6.6節、ADR-0199）。
 *
 * 見張ること: M2Office の承認の前に Google へ送らない・答えられるのは本人のボタンだけ・答えたあと二重に行わない・
 * 本人の確認の要る操作を飛ばさない・「許可しない」と期限切れでは行わない。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type AgentDefinition, type Approval, type Job, type Run, type RunStep, type TenantSettings } from '@m2office/shared';
import {
  ApprovalForbiddenError, BUILTIN_TOOLS, GoogleAgentRoutes, GoogleAgentRoutingConnector, GoogleAnswerError, GoogleMcpConnector, GoogleQuestions, MemoryFileStore,
  MockWorkspaceConnector, RunEngine, SecretBox, ToolRegistry, GOOGLE_QUESTION_TTL_MS, type LlmProvider, type Repository, type Tool,
} from '../src/index.js';
import { fakeGoogle, ok, question, type FakeReply, type SeenCall } from './google-agent-fake.js';

const SEND = { name: 'gmail.send', args: { to: ['c@out.example'], subject: '件名', body: '本文' } };
const REQUESTER = 'u-member';

/** 道具の見本。どれも接続口を通して Google を動かす。 */
const p = (ctx: { tenantId: string; userId: string }) => ({ tenantId: ctx.tenantId, userId: ctx.userId });
const EXTRA: Tool[] = [
  { name: 'x.two', risk: 'external-send', description: '2 通送る', async invoke(_a, ctx) {
    for (const n of ['1', '2']) await ctx.connector.mail.send(p(ctx), { to: ['c@out.example'], cc: [], subject: n, body: '' });
    return { sent: true };
  } },
  { name: 'x.draft', risk: 'draft', description: '下書き', async invoke(_a, ctx) { return ctx.connector.mail.createDraft(p(ctx), { to: 'c@out.example', subject: 'd', body: '' } as never); } },
  { name: 'x.move', risk: 'external-send', description: '参加者を変える', async invoke(_a, ctx) { return ctx.connector.calendar.update(p(ctx), { eventId: 'e1', attendees: ['c@out.example'] }); } },
  { name: 'x.mix', risk: 'external-send', description: '送って、読んで、また送る', async invoke(_a, ctx) {
    await ctx.connector.mail.send(p(ctx), { to: ['c@out.example'], cc: [], subject: '1', body: '' });
    await ctx.connector.mail.search(p(ctx), { query: 'x' });
    await ctx.connector.mail.send(p(ctx), { to: ['c@out.example'], cc: [], subject: '2', body: '' });
    return { sent: true };
  } },
  { name: 'x.look', risk: 'read', description: '読む', async invoke(_a, ctx) { return { threads: await ctx.connector.mail.search(p(ctx), { query: 'x' }) }; } },
  { name: 'x.note', risk: 'write-internal', description: '予定に入れる', async invoke(_a, ctx) { return ctx.connector.calendar.create(p(ctx), { title: 'n', start: '2027-01-20T10:00', end: '2027-01-20T11:00', attendees: [] }); } },
];

const def = (steps: AgentDefinition['steps']): AgentDefinition => ({
  schemaVersion: 1, id: 'x-test', version: 1, name: '見本の業務', category: 'test', description: '', locale: 'ja-JP', compartment: null, inputs: {},
  tools: ['gmail.send', 'x.two', 'x.draft', 'x.note', 'x.move', 'x.mix', 'x.look'], steps, constraints: [], limits: { maxSteps: 10, maxTokens: 100_000, timeoutSec: 60 },
});
const GATED = def([{ id: 'gate', type: 'approval', approverRole: ['approver'], present: '送る内容' }, { id: 'send', type: 'agent', instruction: '送る' }, { id: 'end', type: 'agent', instruction: 'まとめる' }]);
const PLAIN: AgentDefinition = { ...def([{ id: 'do', type: 'agent', instruction: '行う' }, { id: 'end', type: 'agent', instruction: 'まとめる' }]), tools: ['x.draft', 'x.note', 'x.look'] };

function setup(d: AgentDefinition, turns: { name: string; args?: Record<string, unknown> }[][], reply: (c: SeenCall, n: number) => FakeReply, confirmWrites = false) {
  const steps: RunStep[] = [];
  const approvals: Approval[] = [];
  const audits: any[] = [];
  const notes: any[] = [];
  const now = new Date().toISOString();
  const job: Job = { id: 'j', tenantId: 't', agentId: d.id, agentVersion: 1, requestedBy: REQUESTER, origin: 'menu', input: {}, createdAt: now };
  const runs: Run[] = [{ id: 'r', jobId: 'j', tenantId: 't', status: 'running', cursor: 0, startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null }];
  const users = [{ id: 'u-admin', tenantId: 't', email: 'a@x.example', displayName: '管理者', roles: ['admin', 'approver'], status: 'active' }, { id: REQUESTER, tenantId: 't', email: 'm@x.example', displayName: '一般', roles: ['member'], status: 'active' }];
  const settings = { ...structuredClone(DEFAULT_TENANT_SETTINGS), automation: { writeInternal: confirmWrites ? 'require' : 'allow', perAgent: {} } } as TenantSettings;
  const swap = <T extends { id: string }>(xs: T[], x: T) => { xs[xs.findIndex((y) => y.id === x.id)] = x; };
  const repo = {
    getJob: async () => job, getRun: async () => runs[0]!, updateRun: async (r: Run) => { runs[0] = r; },
    listRunSteps: async () => [...steps], appendRunStep: async (_t: string, s: RunStep) => { steps.push(s); }, updateRunStep: async (_t: string, s: RunStep) => swap(steps, s),
    getRunStepById: async (_t: string, id: string) => steps.find((s) => s.id === id) ?? null,
    createApproval: async (a: Approval) => { approvals.push(a); }, getApproval: async (_t: string, id: string) => approvals.find((a) => a.id === id) ?? null,
    updateApproval: async (a: Approval) => { if (approvals.find((x) => x.id === a.id)?.decision) return false; swap(approvals, a); return true; },
    listRunApprovals: async () => approvals, listApprovalsForFileInput: async () => [], appendAudit: async (e: any) => { audits.push(e); }, createNotification: async (n: any) => { notes.push(n); },
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, findTenantById: async () => ({ id: 't', workspaceDomain: 'x.example' }), listUsers: async () => users,
    listNotifications: async () => [], listArtifacts: async () => [], createArtifact: async () => undefined, getTenantSettings: async () => settings, getUserSettings: async () => DEFAULT_USER_SETTINGS,
    listUserCompartments: async () => [], listUserGroupIds: async () => [], listGroupsOfUser: async () => [], listConnections: async () => [],
  } as unknown as Repository;
  let turn = 0;
  const llm: LlmProvider = {
    name: 'scripted',
    async complete() {
      const calls = turns[turn++] ?? [];
      return { text: calls.length ? calls.map((c) => '```tool\n' + JSON.stringify({ name: c.name, args: c.args ?? {} }) + '\n```').join('\n') : '終わりました', tokensUsed: 1 };
    },
  };
  const g = fakeGoogle(reply);
  void g.store.saveLink({ tenantId: 't', state: 'mcp', checks: {}, checkedAt: null, switchedBy: null, switchedAt: null });
  const rest = new MockWorkspaceConnector();
  const restCalls: string[] = [];
  rest.mail = new Proxy(rest.mail, { get: (t, op: string) => (...args: unknown[]) => { restCalls.push(op); return (t as unknown as Record<string, (...a: unknown[]) => unknown>)[op]!(...args); } });
  const registry = new ToolRegistry();
  for (const t of [...BUILTIN_TOOLS, ...EXTRA]) registry.register(t);
  let offset = 0;
  const engine = new RunEngine({
    repo, llm, registry, files: new MemoryFileStore(), resolveDefinition: () => d,
    connector: new GoogleAgentRoutingConnector(rest, new GoogleMcpConnector(g.client), new GoogleAgentRoutes({ store: g.store, deployment: 'cloud', now: () => Date.parse('2027-01-20T00:00:00+09:00') })),
    googleQuestions: new GoogleQuestions({ store: g.store, box: new SecretBox('k'), now: () => Date.now() + offset }),
  });
  const pending = () => approvals.find((a) => !a.decision)!;
  return {
    engine, g, steps, approvals, audits, notes, restCalls, pending, run: () => runs[0]!, later: (ms: number) => { offset = ms; },
    go: async () => { const r = runs[0]!; if (r.status === 'queued') runs[0] = { ...r, status: 'running' }; return engine.advance(runs[0]!); },
    approve: () => engine.decideApproval('t', pending().id, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null),
    writes: () => g.calls.filter((c) => /send|create/.test(c.tool)),
  };
}

test('M2Office の承認の前には、Google に 1 回も送らない。承認のあとの問いで止まり、本人の答えで同じ中身を 1 度だけ行う', async () => {
  const s = setup(GATED, [[SEND]], (c) => (c.choice ? ok({ id: 'm1' }) : question()));
  assert.equal((await s.go()).outcome, 'awaiting_approval');
  assert.equal(s.g.calls.length, 0, '承認の前');
  await s.approve();
  assert.equal((await s.go()).outcome, 'awaiting_approval');
  assert.equal(s.writes().length, 1);
  const ask = s.pending();
  assert.equal(ask.approverUserId, REQUESTER);
  assert.ok(!JSON.stringify([ask, s.steps.at(-1), s.notes, s.audits]).includes('メールの送信を許可しますか'), 'Google の文を、承認・知らせ・監査に残さない');

  // 承認者も、承認の口からの「承認」も、答えにならない
  await assert.rejects(s.engine.answerGoogleQuestion('t', ask.id, 'u-admin', 'ALLOW_ONCE'), ApprovalForbiddenError);
  await assert.rejects(s.engine.decideApproval('t', ask.id, 'approved', { id: REQUESTER, roles: ['member'] }, null), GoogleAnswerError);
  await assert.rejects(s.engine.answerGoogleQuestion('t', ask.id, REQUESTER, 'YES'), /選べない答え/);
  assert.equal(s.run().status, 'awaiting_approval');

  assert.deepEqual(await s.engine.answerGoogleQuestion('t', ask.id, REQUESTER, 'ALLOW_ONCE'), { runId: 'r', denied: false });
  await assert.rejects(s.engine.answerGoogleQuestion('t', ask.id, REQUESTER, 'ALLOW_ONCE'), GoogleAnswerError);
  assert.equal((await s.go()).outcome, 'completed');
  assert.deepEqual(s.writes().map((c) => c.choice), [undefined, 'ALLOW_ONCE']);
  assert.deepEqual(s.writes()[1]!.args, s.writes()[0]!.args);
  assert.equal(s.g.store.questions.size, 0, '済んだ問いは消す');
  assert.deepEqual(s.restCalls, [], 'REST では行わない');
  assert.equal(s.audits.filter((a) => a.action === 'google.answer').length, 1);
});

test('1 つの道具が 2 通送るとき、2 通目で問いが返っても、1 通目は送り直さない', async () => {
  const s = setup(GATED, [[{ name: 'x.two' }]], (c) => (c.args['subject'] === '2' && !c.choice ? question() : ok({ id: String(c.args['subject']) })));
  await s.go(); await s.approve(); await s.go();
  await s.engine.answerGoogleQuestion('t', s.pending().id, REQUESTER, 'ALLOW_90_DAYS');
  assert.equal((await s.go()).outcome, 'completed');
  assert.deepEqual(s.writes().map((c) => [c.args['subject'], c.choice]), [['1', undefined], ['2', undefined], ['2', 'ALLOW_90_DAYS']]);
});

test('承認した操作が 2 つあり、2 つ目で問いが返っても、1 つ目は行い直さない', async () => {
  const second = { ...SEND, args: { ...SEND.args, subject: 'その 2' } };
  const s = setup(GATED, [[SEND, second]], (c) => (c.args['subject'] === 'その 2' && !c.choice ? question() : ok({ id: 'm' })));
  await s.go(); await s.approve(); await s.go();
  await s.engine.answerGoogleQuestion('t', s.pending().id, REQUESTER, 'ALLOW_ONCE');
  assert.equal((await s.go()).outcome, 'completed');
  assert.deepEqual(s.writes().map((c) => c.args['subject']), ['件名', 'その 2', 'その 2']);
});

test('続けて 2 回問いが返っても、そのたびに止まり、答えを使い回さない', async () => {
  const s = setup(GATED, [[{ name: 'x.two' }]], (c) => (c.choice ? ok({ id: 'm' }) : question(`s-${c.args['subject']}`)));
  await s.go(); await s.approve(); await s.go();
  await s.engine.answerGoogleQuestion('t', s.pending().id, REQUESTER, 'ALLOW_ONCE');
  assert.equal((await s.go()).outcome, 'awaiting_approval', '2 通目の問い');
  await s.engine.answerGoogleQuestion('t', s.pending().id, REQUESTER, 'ALLOW_ONCE');
  assert.equal((await s.go()).outcome, 'completed');
  assert.deepEqual(s.writes().map((c) => [c.args['subject'], c.requestState]), [['1', undefined], ['1', 's-1'], ['2', undefined], ['2', 's-2']]);
});

test('「許可しない」なら行わずに業務を止める。前に済ませた操作があれば、そのことを伝える', async () => {
  const s = setup(GATED, [[{ name: 'x.two' }]], (c) => (c.args['subject'] === '2' ? question() : ok({ id: 'm' })));
  await s.go(); await s.approve(); await s.go();
  const id = s.pending().id;
  assert.equal((await s.engine.answerGoogleQuestion('t', id, REQUESTER, 'DENY')).denied, true);
  assert.notEqual(s.run().status, 'queued');
  assert.match(s.approvals.find((a) => a.id === id)!.comment ?? '', /この前の操作は、すでに行っています/);
  assert.equal(s.writes().length, 2, '答えのあとに Google を呼ばない');
  assert.equal(s.g.store.questions.size, 0);
});

test('承認の要らない書き込みで問いが返っても、止めて本人に聞き、答えのあとに行う', async () => {
  const s = setup(PLAIN, [[{ name: 'x.draft' }]], (c) => (c.choice ? ok({ id: 'd1' }) : question()));
  assert.equal((await s.go()).outcome, 'awaiting_approval');
  await s.engine.answerGoogleQuestion('t', s.pending().id, REQUESTER, 'ALLOW_ONCE');
  assert.equal((await s.go()).outcome, 'completed');
  assert.deepEqual(s.writes().map((c) => c.choice), [undefined, 'ALLOW_ONCE']);
});

test('同じ段に本人の確認の要る操作があるとき、問いに答えても、その確認は飛ばさない', async () => {
  const s = setup(PLAIN, [[{ name: 'x.draft' }, { name: 'x.note' }]], (c) => (c.tool === 'create_draft' && !c.choice ? question() : ok({ id: 'x' })), true);
  assert.equal((await s.go()).outcome, 'awaiting_approval');
  await s.engine.answerGoogleQuestion('t', s.pending().id, REQUESTER, 'ALLOW_ONCE');
  assert.equal((await s.go()).outcome, 'awaiting_approval', '社内への書き込みの確認で止まる');
  assert.deepEqual(s.writes().map((c) => c.tool), ['create_draft', 'create_draft'], '予定はまだ作らない');
  await s.engine.decideApproval('t', s.pending().id, 'approved', { id: REQUESTER, roles: ['member'] }, null);
  assert.equal((await s.go()).outcome, 'completed');
  assert.deepEqual(s.writes().map((c) => c.tool), ['create_draft', 'create_draft', 'create_event']);
});

test('読む道具で問いが返ったら、業務を止めずに、読めなかったわけを返す', async () => {
  const s = setup(PLAIN, [[{ name: 'x.look' }]], () => question());
  assert.equal((await s.go()).outcome, 'completed');
  assert.equal(s.approvals.length, 0);
  assert.match(JSON.stringify(s.steps[0]!.output), /"available":false.*読めませんでした/);
});

test('書く道具が、書く前に読むところで問いが返ったら、本人に聞いてから、読むところから続ける', async () => {
  const s = setup(GATED, [[{ name: 'x.move' }]], (c) => (c.tool === 'get_event' && !c.choice ? question() : ok({ id: 'e1', attendees: [] })));
  await s.go(); await s.approve();
  assert.equal((await s.go()).outcome, 'awaiting_approval');
  await s.engine.answerGoogleQuestion('t', s.pending().id, REQUESTER, 'ALLOW_ONCE');
  assert.equal((await s.go()).outcome, 'completed');
  assert.deepEqual(s.g.calls.map((c) => [c.tool, c.choice]), [['get_event', undefined], ['get_event', 'ALLOW_ONCE'], ['update_event', undefined]]);
});

test('送る・読む・送るの順の操作で、読むところと 2 通目で問いが返っても、1 通目を送り直さず、同じ問いを繰り返さない', async () => {
  const s = setup(GATED, [[{ name: 'x.mix' }]], (c) => (c.args['subject'] === '1' || c.choice ? ok({ id: 'm', threads: [] }) : question()));
  await s.go(); await s.approve();
  assert.equal((await s.go()).outcome, 'awaiting_approval', '読むところの問い');
  await s.engine.answerGoogleQuestion('t', s.pending().id, REQUESTER, 'ALLOW_ONCE');
  assert.equal((await s.go()).outcome, 'awaiting_approval', '2 通目の問い');
  await s.engine.answerGoogleQuestion('t', s.pending().id, REQUESTER, 'ALLOW_ONCE');
  assert.equal((await s.go()).outcome, 'completed');
  assert.deepEqual(s.g.calls.map((c) => [c.args['subject'] ?? '読む', c.choice]), [
    ['1', undefined], ['読む', undefined], ['読む', 'ALLOW_ONCE'], ['2', undefined], ['2', 'ALLOW_ONCE'],
  ]);
});

test('7 日答えが無ければ無効にし、行わずに止めて本人に知らせる', async () => {
  const s = setup(GATED, [[SEND]], () => question());
  await s.go(); await s.approve(); await s.go();
  const id = s.pending().id;
  assert.equal(await s.engine.expireGoogleQuestions('t'), 0);
  s.later(GOOGLE_QUESTION_TTL_MS + 1);
  await assert.rejects(s.engine.answerGoogleQuestion('t', id, REQUESTER, 'ALLOW_ONCE'), /期限/);
  const before = s.notes.length;
  assert.equal(await s.engine.expireGoogleQuestions('t'), 1);
  assert.deepEqual([s.run().status, s.g.store.questions.size, s.writes().length], ['cancelled', 0, 1]);
  assert.ok(s.notes.length > before);
});

test('待っているあいだ、続きのしるしは暗号化して持つ', async () => {
  const s = setup(GATED, [[SEND]], () => question('secret-state'));
  await s.go(); await s.approve(); await s.go();
  const q = [...s.g.store.questions.values()][0]!;
  assert.ok(!JSON.stringify(q).includes('secret-state'));
  assert.deepEqual([q.userId, q.runId, q.tool], [REQUESTER, 'r', 'send_message']);
});

test('Google が省いて返したメールがあれば、読む道具の結果に「すべて読めたとは伝えない」と添える', async () => {
  const s = setup(PLAIN, [[{ name: 'x.look' }]], () => ok({ threads: [], omittedContent: { omittedReasonCounts: [{ reason: 'ENCRYPTED', omittedCount: 2 }] } }));
  assert.equal((await s.go()).outcome, 'completed');
  assert.match(JSON.stringify(s.steps), /暗号化 2 件.*すべて読めたとは伝えないでください/);
});
