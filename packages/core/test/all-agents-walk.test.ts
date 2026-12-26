/**
 * @file 組み込みの業務を 1 つ残らず、始まりから終わりまで実行エンジンで進める確かめ（仕様書 第20.2.4節）。
 *
 * 見張ること: どの業務も、始める前の検証・段の並び・承認の段で行き止まりにならないこと。承認されるまで社外に出る道具を動かさないこと。
 * 推論の代わりに「道具を呼ばない」返事を返すので、答えの中身や道具の動きは見ない（それぞれのテストと通しの確認が見る）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type AgentDefinition, type Approval, type Job, type Run, type RunStep } from '@m2office/shared';
import * as core from '../src/index.js';
import { BUILTIN_TOOLS, MemoryFileStore, MockWorkspaceConnector, OFFICIAL_AGENTS, RunEngine, ToolRegistry, type LlmProvider, type Repository } from '../src/index.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

/** 公開しているもの（配列でも 1 つでも）から、業務の定義を集める。足した業務を並べ忘れても、ここで見つかる。 */
const DEFINITIONS = [...new Map([...OFFICIAL_AGENTS, ...Object.values(core).flat()]
  .filter((x): x is AgentDefinition => typeof x === 'object' && x !== null && 'schemaVersion' in x && 'steps' in x && 'tools' in x)
  .map((d) => [d.id, d])).values()];

/** 1 つの業務を、承認しながら終わりまで進める。 */
async function walk(def: AgentDefinition) {
  const at = new Date().toISOString();
  const steps: RunStep[] = [];
  const approvals: Approval[] = [];
  const job: Job = { id: 'j', tenantId: 't', agentId: def.id, agentVersion: def.version, requestedBy: 'u', origin: 'menu', input: { request: '見本の頼み' }, createdAt: at };
  let run: Run = { id: 'r', jobId: 'j', tenantId: 't', status: 'running', cursor: 0, startedAt: at, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  const user = { id: 'u', tenantId: 't', email: 'a@alpha.example', displayName: '見本 太郎', roles: ['admin', 'approver'], status: 'active' };
  const known: Record<string, unknown> = {
    getJob: async () => job, getRun: async () => run, updateRun: async (r: Run) => { run = r; },
    listRunSteps: async () => [...steps], appendRunStep: async (_t: string, s: RunStep) => { steps.push(s); },
    updateRunStep: async (_t: string, s: RunStep) => { steps[steps.findIndex((x) => x.id === s.id)] = s; },
    getRunStepById: async (_t: string, id: string) => steps.find((s) => s.id === id) ?? null,
    createApproval: async (a: Approval) => { approvals.push(a); }, getApproval: async (_t: string, id: string) => approvals.find((a) => a.id === id) ?? null,
    updateApproval: async (a: Approval) => { approvals[approvals.findIndex((x) => x.id === a.id)] = a; return true; }, listRunApprovals: async () => approvals,
    findUserById: async () => user, listUsers: async () => [user], findTenantById: async () => ({ id: 't', name: '見本商事', workspaceDomain: 'alpha.example' }),
    // 区画のある業務（採用支援など）は、担当に入っている人として進める
    listUserCompartments: async () => (def.compartment ? [def.compartment] : []),
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, getUserSettings: async () => DEFAULT_USER_SETTINGS,
  };
  // 一覧は空、1 件は無し。業務ごとに読むものが違うので、名前で答える
  const repo = new Proxy(known, { get: (t, k: string) => t[k] ?? (k === 'then' ? undefined : async () => (/^list|^search|^find.*s$/.test(k) ? [] : null)) }) as unknown as Repository;
  const llm: LlmProvider = { name: 'silent', complete: async () => ({ text: '見本の結果です。', tokensUsed: 1 }) };
  const engine = new RunEngine({ repo, llm, registry, files: new MemoryFileStore(), connector: new MockWorkspaceConnector(), resolveDefinition: () => def });
  const seen: string[] = [];
  for (let i = 0; i < def.steps.length + 2; i++) {
    const { outcome } = await engine.advance(run);
    seen.push(outcome);
    const waiting = approvals.find((a) => !a.decision);
    if (outcome !== 'awaiting_approval' || !waiting) break;
    await engine.decideApproval('t', waiting.id, 'approved', { id: 'u', roles: ['admin', 'approver'] }, null);
    run = { ...run, status: 'running' };
  }
  return { status: run.status, reason: run.failureReason, seen, steps };
}

test('組み込みの業務は、どれも終わりまで進む', async () => {
  assert.ok(DEFINITIONS.length >= 74, `業務の定義を集められていない（${DEFINITIONS.length}）`);
  const stuck: string[] = [];
  for (const def of DEFINITIONS) {
    const r = await walk(def).catch((err: Error) => ({ status: 'error', reason: err.message, seen: [], steps: [] }));
    if (r.status !== 'completed') stuck.push(`${def.id}: ${r.status} ${r.reason ?? ''} [${r.seen.join('>')}]`);
  }
  assert.deepEqual(stuck, []);
});

test('社外に出る道具があるのに承認の段が無い業務は、始まる前に止まる（この確かめが気づけることの確かめ）', async () => {
  const def = DEFINITIONS.find((d) => d.id === 'extension-builder')!;
  const r = await walk({ ...def, steps: def.steps.filter((s) => s.type !== 'approval') });
  assert.equal(r.status, 'failed');
  assert.match(r.reason ?? '', /作りに誤りがある/);
});
