/**
 * @file 推論（Gemini）が使えない会社では動かさないことの単体テスト。
 *
 * 運営の鍵も会社の鍵も無い会社で、秘書・業務・音声・調べものが「設定されていません」と伝え、
 * 見本の応答で動いたように見せないことを確かめる。見本の応答（スタブ）は自動テストのときだけ使う。
 *
 * @see 仕様書 第20.2.4節、ADR-0030
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_NOT_CONFIGURED_MESSAGE, AiNotConfiguredError, OFFICIAL_AGENTS, RunEngine, SecretBox, Secretary, TenantAiResolver,
  ToolRegistry, BUILTIN_TOOLS, MockWorkspaceConnector, MemoryFileStore, UnconfiguredLlmProvider, platformAi, platformKeyAllowed,
  type Repository,
} from '../src/index.js';

test('運営の設定から推論を決める。鍵が無ければ「設定されていない」、スタブは LLM_PROVIDER=stub のときだけ', () => {
  assert.equal(platformAi({}).llm.name, 'unconfigured', '既定は gemini。鍵が無ければ設定されていない');
  assert.equal(platformAi({ LLM_PROVIDER: 'gemini' }).research.name, 'unconfigured');
  const withKey = platformAi({ LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'AIza-x' });
  assert.deepEqual([withKey.llm.name, withKey.research.name, withKey.platformKey, withKey.testMode], ['gemini', 'gemini', 'AIza-x', false]);
  const stub = platformAi({ LLM_PROVIDER: 'stub', GEMINI_API_KEY: 'AIza-x' });
  assert.deepEqual([stub.llm.name, stub.testMode, stub.platformKey], ['stub', true, null], 'スタブは自動テスト専用');
});

test('推論が使えない会社の秘書は、何を聞かれても設定されていないことだけを伝える', async () => {
  const repo = { appendConversation: async () => assert.fail('会話ログに残さない') } as unknown as Repository;
  const s = new Secretary({ repo, llm: new UnconfiguredLlmProvider(), connector: new MockWorkspaceConnector(), agents: OFFICIAL_AGENTS });
  const r = await s.respond('t', 'u', '今日の予定は？');
  assert.equal(r.text, AI_NOT_CONFIGURED_MESSAGE);
  assert.match(r.text, /管理者ページの「接続」/);
});

test('推論が使えない会社の業務は進めず、理由を残して失敗にする（定時実行も同じ）', async () => {
  const runs: Record<string, unknown>[] = [];
  const now = new Date().toISOString();
  const run = { id: 'r1', jobId: 'j1', tenantId: 't', status: 'running', cursor: 0, startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  const repo = {
    getJob: async () => ({ id: 'j1', tenantId: 't', agentId: 'knowledge-qa', agentVersion: 1, requestedBy: 'u', origin: 'schedule', input: {}, createdAt: now }),
    updateRun: async (r: Record<string, unknown>) => { runs.push(r); },
    appendAudit: async () => undefined, getRun: async () => run, listUsers: async () => [], createNotification: async () => undefined,
    getUserSettings: async () => ({ notifications: { kinds: {} } }), listNotifications: async () => [],
  } as unknown as Repository;
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const engine = new RunEngine({
    repo, llm: new UnconfiguredLlmProvider(), registry, connector: new MockWorkspaceConnector(), files: new MemoryFileStore(),
    resolveDefinition: () => OFFICIAL_AGENTS.find((a) => a.id === 'knowledge-qa')!,
  });
  const res = await engine.advance(run as never);
  assert.equal(res.outcome, 'failed');
  assert.equal(res.outcome === 'failed' ? res.reason : '', AI_NOT_CONFIGURED_MESSAGE);
});

test('鍵の無い会社では音声を始めない。見本の音声は自動テストのときだけ', async () => {
  const repo = { getTenantCredential: async () => null } as unknown as Repository;
  const base = {
    repo, box: new SecretBox('k'), fallbackLlm: new UnconfiguredLlmProvider(), fallbackResearch: platformAi({}).research, platformKey: null,
    defaults: { fast: 'f', standard: 's', advanced: 'a', research: 'r', live: 'l' }, baseUrl: 'http://x',
  };
  await assert.rejects(new TenantAiResolver(base).voiceFor('t'), AiNotConfiguredError);
  assert.equal((await new TenantAiResolver({ ...base, testMode: true }).voiceFor('t')).name, 'mock');
});

test('スターターと有料の会社は運営の鍵を使わない。自社の鍵だけで動く（第23.4.5節）。確かめられないときも使わない', async () => {
  const repo = { getTenantCredential: async () => null, getTenantSettings: async () => ({}) } as unknown as Repository;
  const platform = { name: 'platform' } as unknown as LlmProvider;
  const base = {
    repo, box: new SecretBox('k'), fallbackLlm: platform, fallbackResearch: platformAi({}).research, platformKey: 'operator-key',
    defaults: { fast: 'f', standard: 's', advanced: 'a', research: 'r', live: 'l' }, baseUrl: 'http://x',
  };
  const of = async (platformAllowed?: (t: string) => Promise<boolean>) => {
    const r = new TenantAiResolver({ ...base, platformAllowed });
    return { source: (await r.geminiFor('t')).source, llm: await (r as unknown as { cloudLlm(t: string): Promise<LlmProvider> }).cloudLlm('t') };
  };
  const allowed = await of(async () => true);
  assert.equal(allowed.source, 'platform');
  assert.equal(allowed.llm, platform);
  const denied = await of(async () => false);
  assert.equal(denied.source, 'none');
  assert.equal(denied.llm.name, 'unconfigured');
  const failed = await of(async () => { throw new Error('読めない'); });
  assert.equal(failed.source, 'none');
  assert.equal(failed.llm.name, 'unconfigured');
  // 指定が無ければ、これまでどおり（ローカルの形・運営者が作った会社）
  assert.equal((await of()).source, 'platform');
});


test('運営の鍵を使えるのは、クラウドの形では体験版の会社だけ。ローカル・自社運用はどの会社も使える。自動テストの形はスタブで答える（ADR-0151）', async () => {
  assert.equal(platformKeyAllowed('cloud', 'd-abc123'), true, '体験版の会社');
  assert.equal(platformKeyAllowed('cloud', 't-playground'), false, '区分の無い会社・「請求しない」の会社も自社の鍵');
  assert.equal(platformKeyAllowed('onsite', 't-office'), true, 'ローカル・自社運用の配備の鍵は、その会社自身の鍵');
  const repo = { getTenantCredential: async () => null, getTenantSettings: async () => ({}) } as unknown as Repository;
  const stub = new TenantAiResolver({
    repo, box: new SecretBox('k'), fallbackLlm: { name: 'stub' } as unknown as LlmProvider, fallbackResearch: platformAi({}).research, platformKey: null,
    defaults: { fast: 'f', standard: 's', advanced: 'a', research: 'r', live: 'l' }, baseUrl: 'http://x', testMode: true,
    platformAllowed: async (t) => platformKeyAllowed('cloud', t),
  });
  assert.equal(await stub.platformAllowedFor('t-playground'), true);
  assert.equal(stub.hasPlatformKey(), true);
});

test('運営の鍵を使えない会社は、前に「運営一括」を選んだままでも、登録した自社の鍵で動く（第23.4.5節）', async () => {
  const box = new SecretBox('k');
  const cred = { secretEnc: box.encrypt('tenant-key'), meta: { mode: 'platform' } };
  const repo = { getTenantCredential: async () => cred, getTenantSettings: async () => ({}) } as unknown as Repository;
  const base = {
    repo, box, fallbackLlm: new UnconfiguredLlmProvider(), fallbackResearch: platformAi({}).research, platformKey: 'operator-key',
    defaults: { fast: 'f', standard: 's', advanced: 'a', research: 'r', live: 'l' }, baseUrl: 'http://x',
  };
  const denied = new TenantAiResolver({ ...base, platformAllowed: async () => false });
  assert.deepEqual([(await denied.geminiFor('t')).source, (await denied.geminiFor('t')).apiKey], ['tenant', 'tenant-key']);
  assert.equal(await denied.platformAllowedFor('t'), false);
  // 運営の鍵を使える会社（体験版・運営が作った会社）は、選んだとおり運営の鍵
  const allowed = new TenantAiResolver({ ...base, platformAllowed: async () => true });
  assert.deepEqual([(await allowed.geminiFor('t')).source, (await allowed.geminiFor('t')).apiKey], ['platform', 'operator-key']);
  assert.equal(await allowed.platformAllowedFor('t'), true);
});
