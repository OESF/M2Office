/**
 * @file 費用の記録を実際の料金に合わせることと、残高切れの扱いの単体テスト（仕様書 第20.2.8.5節〜第20.2.8.7節、ADR-0243）。
 * 考えた分・検索などの道具が足した入力・キャッシュ・半額の口の数え方、検索の無料の分、402 を受けたときの文と知らせと休み、
 * 問題集の半額の口の待ち方を、窓口の返事の見本で確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import type { Notification } from '@m2office/shared';
import {
  AI_BALANCE_MESSAGE, AI_BALANCE_PLATFORM_MESSAGE, AiLimitError, AiUsageMeter, FREE_SEARCHES, LlmRequestError, OpenAiCompatibleProvider, PlatformAiSource, PostgresAiUsageStore,
  costJpy, defaultGeminiModels, evalFlex, isBalanceError, meterLlm, meterResearch, responseCost, settleLlm, usdJpy, withAiUsage,
  type AiUsageEntry, type AiUsageStore, type LlmProvider, type LlmResponse, type PlatformAiCap, type ResearchProvider,
} from '../src/index.js';
import { chatUsage, geminiUsage } from '../src/llm/usage.js';
import { llmHealthKind } from '../src/health/llm.js';
import { GeminiResearchProvider } from '../src/research/provider.js';
import { PostgresPlatformAiSettingsReader } from '../src/secrets/platform-ai.js';
import { OpsStore } from '../src/ops/store.js';
import { dbTest } from './db.js';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} と ${b}`);
const yen = (usd: number) => usd * usdJpy();
const BEFORE = new Date('2027-01-05T03:00:00Z');
const AFTER = new Date('2027-01-13T03:00:00Z');
const tick = () => new Promise((r) => { setTimeout(r, 5); });

test('使った量: 考えた分は合計にだけ入るので、合計から入力を引いた残りを出力とする', () => {
  assert.deepEqual(chatUsage({ total_tokens: 1500, prompt_tokens: 1000, completion_tokens: 100 }), { tokensUsed: 1500, inputTokens: 1000, outputTokens: 500 });
  assert.deepEqual(chatUsage({ prompt_tokens: 3, completion_tokens: 2 }), { tokensUsed: 5, inputTokens: 3, outputTokens: 2 }, '合計が無ければ、分かる数を使う');
  assert.deepEqual(chatUsage({ total_tokens: 10, prompt_tokens: 8, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 6 } }, 'flex'),
    { tokensUsed: 10, inputTokens: 8, outputTokens: 2, cachedTokens: 6, serviceTier: 'flex' });
  assert.deepEqual(chatUsage(undefined), { tokensUsed: 0 });
});

test('使った量（generateContent）: 検索などの道具が足した入力は、入力に数える', () => {
  assert.deepEqual(geminiUsage({ totalTokenCount: 1900, promptTokenCount: 100, toolUsePromptTokenCount: 800, candidatesTokenCount: 300, thoughtsTokenCount: 700, cachedContentTokenCount: 50, serviceTier: 'standard' }),
    { tokensUsed: 1900, inputTokens: 900, outputTokens: 1000, cachedTokens: 50, serviceTier: 'standard' });
  assert.deepEqual(geminiUsage({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7 }), { tokensUsed: 22, inputTokens: 10, outputTokens: 12 });
  assert.deepEqual(geminiUsage({ totalTokenCount: 40 }), { tokensUsed: 40 });
});

test('費用: 分けて返らなければ、すべて出力とみなす。キャッシュから読めた分は安く、半額の口は半分', () => {
  const model = 'gemini-3.5-flash-lite';
  near(responseCost({ tokensUsed: 1_000_000, model }).costJpy, yen(2.5));
  near(responseCost({ tokensUsed: 1_100_000, inputTokens: 1_000_000, model }).costJpy, yen(0.3 + 0.25));
  near(responseCost({ tokensUsed: 0, inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 500_000, model }).costJpy, yen(0.15 + 0.015));
  near(responseCost({ tokensUsed: 0, inputTokens: 1_000_000, outputTokens: 1_000_000, serviceTier: 'flex', model }).costJpy, yen(1.4));
  near(responseCost({ tokensUsed: 0, inputTokens: 1_000_000, outputTokens: 0, serviceTier: 'standard', model }).costJpy, yen(0.3));
  const unknown = costJpy('', 1_000_000, 0, BEFORE);
  near(costJpy('', 1_000_000, 0, BEFORE, { cachedTokens: 900_000 }), unknown);
});

test('費用: 1 月 12 日から、Gemini 4 のまとまった入力はキャッシュに書く分として 1.25 倍で数える', () => {
  const big = { inputTokens: 1_000_000, outputTokens: 0, tokensUsed: 1_000_000 };
  near(responseCost({ ...big, model: 'gemini-helium' }, BEFORE).costJpy, yen(1.5));
  near(responseCost({ ...big, model: 'gemini-helium' }, AFTER).costJpy, yen(1.875));
  near(responseCost({ ...big, cachedTokens: 400_000, model: 'gemini-helium' }, AFTER).costJpy, yen(1.5 * (0.4 * 0.05 + 0.6 * 1.25)));
  near(responseCost({ tokensUsed: 4_000, inputTokens: 4_000, outputTokens: 0, model: 'gemini-helium' }, AFTER).costJpy, yen(0.006));
  near(responseCost({ ...big, model: 'gemini-3.5-flash-lite' }, AFTER).costJpy, yen(0.3));
});

test('途中で切れて頼み直したときは、分けた数も 2 回分を足す', async () => {
  let n = 0;
  const llm = settleLlm({ name: 'fake', complete: async (): Promise<LlmResponse> => (n++ === 0
    ? { text: '{"a":', tokensUsed: 30, inputTokens: 10, outputTokens: 20, finishReason: 'length' }
    : { text: '{"a":1}', tokensUsed: 35, inputTokens: 11, outputTokens: 24, cachedTokens: 4, finishReason: 'stop' }) });
  const r = await llm.complete({ tier: 'fast', messages: [] });
  assert.equal(n, 2);
  assert.deepEqual([r.tokensUsed, r.inputTokens, r.outputTokens, r.cachedTokens], [65, 21, 44, 4]);
});

/** 偽の窓口。決めた状態を順に返し（尽きたら 200）、受けた本文を覚える。 */
async function fakeApi(statuses: number[], tier: { body?: string; header?: string } = { body: 'flex' }) {
  const seen: Record<string, unknown>[] = [];
  const read = (req: IncomingMessage) => new Promise<string>((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
  const server = createServer(async (req, res) => {
    seen.push(JSON.parse(await read(req)) as Record<string, unknown>);
    const status = statuses.shift() ?? 200;
    res.writeHead(status, { 'content-type': 'application/json', ...(tier.header ? { 'x-gemini-service-tier': tier.header } : {}) });
    res.end(JSON.stringify(status === 200
      ? { model: 'm', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { total_tokens: 9, prompt_tokens: 3, completion_tokens: 2 }, ...(tier.body ? { service_tier: tier.body } : {}) }
      : { error: { code: status } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
}
const MODELS = { fast: 'm-lite', standard: 'm-lite', advanced: 'm-big' };
const ask = { tier: 'standard' as const, messages: [{ role: 'user' as const, content: 'こんにちは' }] };

test('問題集の半額の口: 混んで断られたら、同じモデルのまま待って頼み直す。尽きたら別のモデルに替えずに断る', async () => {
  const api = await fakeApi([503, 429]);
  try {
    const p = new OpenAiCompatibleProvider('k', MODELS, api.base, 'gemini', undefined, undefined, undefined, { retryMs: [1, 1] });
    const r = await p.complete(ask);
    assert.deepEqual([r.outputTokens, r.serviceTier], [6, 'flex']);
    assert.deepEqual(api.seen.map((b) => [b['model'], b['service_tier']]), [['m-lite', 'flex'], ['m-lite', 'flex'], ['m-lite', 'flex']]);
  } finally { await api.close(); }
  const busy = await fakeApi([503, 503, 503, 503]);
  try {
    const p = new OpenAiCompatibleProvider('k', MODELS, busy.base, 'gemini', undefined, undefined, undefined, { retryMs: [1, 1] });
    await assert.rejects(p.complete(ask), (e: unknown) => e instanceof LlmRequestError && e.status === 503);
    assert.deepEqual(busy.seen.map((b) => b['model']), ['m-lite', 'm-lite', 'm-lite']);
  } finally { await busy.close(); }
});

test('受けた口は返事のヘッダーで見る。本文に無くても半額と分かり、頼んでも定価で受けられたら定価と分かる', async () => {
  for (const [tier, want] of [[{ header: 'flex' }, 'flex'], [{ header: 'standard', body: 'flex' }, 'standard'], [{}, undefined]] as const) {
    const api = await fakeApi([], tier);
    try {
      const r = await new OpenAiCompatibleProvider('k', MODELS, api.base, 'gemini', undefined, undefined, undefined, { retryMs: [1] }).complete(ask);
      assert.equal(r.serviceTier, want);
    } finally { await api.close(); }
  }
});

test('ふだんの頼みには半額の口を付けない。本番では環境変数があっても使わない', async () => {
  const api = await fakeApi([]);
  try {
    await new OpenAiCompatibleProvider('k', MODELS, api.base).complete(ask);
    assert.equal('service_tier' in api.seen[0]!, false);
  } finally { await api.close(); }
  assert.deepEqual(evalFlex({ M2O_EVAL_FLEX: 'on' }), {});
  assert.equal(evalFlex({ M2O_EVAL_FLEX: 'on', NODE_ENV: 'production' }), undefined);
  assert.equal(evalFlex({}), undefined);
});

test('残高切れ（402）: 別のモデルでは呼び直さず、健全性では「残高切れ」と分ける', async () => {
  const api = await fakeApi([402]);
  try {
    await assert.rejects(new OpenAiCompatibleProvider('k', MODELS, api.base).complete(ask), (e: unknown) => isBalanceError(e) && llmHealthKind(e) === 'balance');
    assert.equal(api.seen.length, 1);
  } finally { await api.close(); }
});

/** 手元の記録と、記録の包み。 */
function setup(source: 'platform' | 'tenant', opts: { operatorKey?: boolean; platform?: PlatformAiCap; searched?: number } = {}) {
  let clock = new Date('2027-01-05T03:00:00Z');
  const rows: (AiUsageEntry & { tenantId: string })[] = [];
  const marks = new Set<string>();
  const sent: Notification[] = [];
  const store: AiUsageStore = {
    insert: async (tenantId, e) => { rows.push({ ...e, tenantId }); },
    totals: async () => ({ costJpy: 0, calls: 0, byUser: [], byPurpose: [] }),
    searches: async (t) => (opts.searched ?? 0) + rows.filter((r) => r.tenantId === t).reduce((a, r) => a + (r.searches ?? 0), 0),
    monthly: async () => [], daily: async () => [], prune: async () => 0,
    markAlert: async (t, month, level, user) => { const k = [t, month, level, user].join('/'); if (marks.has(k)) return false; marks.add(k); return true; },
  };
  const errors: unknown[] = [];
  const meter = new AiUsageMeter({
    store, platformCap: null, now: () => clock, onError: (e) => { errors.push(e); },
    limits: { limits: async () => ({ monthlyJpy: null, perUserShare: 0.4 }), source: async () => source },
    notify: async (n) => { sent.push(n); }, admins: async () => ['admin1'],
    ...(opts.platform ? { platform: opts.platform } : {}), ...(opts.operatorKey !== undefined ? { operatorKey: opts.operatorKey } : {}),
  });
  return { meter, rows, sent, errors, forward: (minutes: number) => { clock = new Date(clock.getTime() + minutes * 60_000); } };
}

/** 残高を切り替えられる推論。 */
function wallet() {
  const w = { empty: true, calls: 0 };
  const llm: LlmProvider = {
    name: 'fake',
    complete: async () => {
      w.calls++;
      if (w.empty) throw new LlmRequestError('LLM の呼び出しに失敗しました (402)', '{}', 402);
      return { text: 'ok', tokensUsed: 2, inputTokens: 1, outputTokens: 1, model: 'gemini-3.5-flash-lite' };
    },
  };
  return { w, llm };
}
const call = (llm: LlmProvider, purpose: string, runId?: string) => withAiUsage({ userId: null, purpose, ...(runId ? { runId } : {}) }, () => llm.complete({ tier: 'fast', messages: [] }));

test('残高切れ: わけの分かる文で断り、管理者に 1 日 1 度だけ知らせる。裏の処理は 1 時間休み、1 回だけ試す', async () => {
  const s = setup('tenant');
  const { w, llm: inner } = wallet();
  const llm = meterLlm('t1', inner, s.meter);
  const refused = (e: unknown) => e instanceof AiLimitError && e.scope === 'balance' && e.message === AI_BALANCE_MESSAGE;
  await assert.rejects(call(llm, 'worker:mail'), refused);
  assert.deepEqual(s.sent.map((n) => [n.userId, n.kind, n.title]), [['admin1', 'usage', 'AI の残高がなくなりました']]);
  assert.match(s.sent[0]!.body, /Google AI Studio/);
  assert.equal(s.rows.length, 0, '断られた呼び出しは費用に数えない');
  await assert.rejects(call(llm, 'worker:library'), refused);
  assert.equal(w.calls, 1, '裏の処理は、休む間は呼ばない');
  await assert.rejects(call(llm, 'secretary'), refused);
  await assert.rejects(call(llm, 'agent:morning-brief', 'r1'), refused);
  assert.equal(w.calls, 3, '人の頼みと業務の実行は、残高を足せばすぐ使えるように毎回試す');
  assert.equal(s.sent.length, 1, '同じ日は 1 度だけ');
  s.forward(61);
  const both = await Promise.allSettled([call(llm, 'worker'), call(llm, 'worker')]);
  assert.deepEqual([both.map((r) => r.status), w.calls], [['rejected', 'rejected'], 4], '1 時間たったら 1 回だけ試す');
  s.forward(61);
  w.empty = false;
  await call(llm, 'worker');
  await tick();
  await call(llm, 'worker');
  assert.equal(w.calls, 6, '戻っていれば、そのまま続ける');
  w.empty = true;
  s.forward(24 * 60);
  await assert.rejects(call(llm, 'secretary'), refused);
  assert.equal(s.sent.length, 2, '次の日にまた切れたら知らせる');
});

test('残高切れ: 運営の鍵ではどの会社でも 1 つの残高とみなし、運営にも印を付ける。ほかの鍵の会社は休ませない', async () => {
  const marked: boolean[] = [];
  const platform = { platformCapJpy: () => null, platformTotal: async () => 0, addPlatformUsage: () => undefined, platformSearches: async () => 0, markBalance: async (e: boolean) => { marked.push(e); } };
  const s = setup('platform', { operatorKey: true, platform });
  const { w, llm: inner } = wallet();
  await assert.rejects(call(meterLlm('t1', inner, s.meter), 'secretary'), (e: unknown) => e instanceof AiLimitError && e.message === AI_BALANCE_PLATFORM_MESSAGE);
  assert.match(s.sent[0]!.body, /運営にご連絡ください/);
  await assert.rejects(call(meterLlm('t2', inner, s.meter), 'worker:mail'), AiLimitError);
  assert.equal(w.calls, 1, '同じ鍵の別の会社も休む');
  w.empty = false;
  await call(meterLlm('t2', inner, s.meter), 'secretary');
  await tick();
  assert.deepEqual(marked, [true, false]);
  // 社内のサーバーでは、配備の鍵が会社の鍵
  const onsite = setup('platform', { operatorKey: false });
  await assert.rejects(call(meterLlm('t1', wallet().llm, onsite.meter), 'secretary'), (e: unknown) => e instanceof AiLimitError && e.message === AI_BALANCE_MESSAGE);
  assert.match(onsite.sent[0]!.body, /Google AI Studio/);
});

const found = (queries: string[]): ResearchProvider => ({
  name: 'gemini', research: async () => ({ source: 'gemini', text: '', sources: [], queries, tokensUsed: 1100, inputTokens: 1000, outputTokens: 100, model: 'gemini-3.5-flash-lite' }),
});
const search = (p: ResearchProvider) => withAiUsage({ userId: null, purpose: 'agent:x', runId: 'r' }, () => p.research('x'));

test('検索の費用: 言葉の数で数え、鍵ごとの月の無料の分までは 0 円。超えた言葉だけ料金がかかる', async () => {
  const tokens = costJpy('gemini-3.5-flash-lite', 1000, 100);
  const s = setup('tenant', { searched: FREE_SEARCHES - 3 });
  const p = meterResearch('t1', found(['a', 'b']), s.meter, 'gemini-3.5-flash-lite');
  for (let i = 0; i < 3; i++) { await search(p); await tick(); }
  assert.deepEqual(s.rows.map((r) => r.searches), [2, 2, 2]);
  near(s.rows[0]!.costJpy, tokens);
  near(s.rows[1]!.costJpy, tokens + yen(0.014));
  near(s.rows[2]!.costJpy, tokens + yen(0.028));
  // 数えられないときは、少なく見せない
  const broken = setup('platform', { platform: { platformCapJpy: () => null, platformTotal: async () => 0, addPlatformUsage: () => undefined, platformSearches: async () => { throw new Error('db'); }, markBalance: async () => undefined } });
  await search(meterResearch('t1', found(['a']), broken.meter, 'gemini-3.5-flash-lite'));
  await tick();
  near(broken.rows[0]!.costJpy, tokens + yen(0.014));
  assert.equal(broken.errors.length, 1);
});

test('Web の調べものも、残高切れをわけの分かる文にする。使った量は入力と出力に分けて返す', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response('{}', { status: 402 })) as typeof fetch;
    const s = setup('tenant');
    await assert.rejects(search(meterResearch('t1', new GeminiResearchProvider('k', 'gemini-3.5-flash-lite'), s.meter, 'gemini-3.5-flash-lite')), (e: unknown) => e instanceof AiLimitError && e.scope === 'balance');
    globalThis.fetch = (async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '答え' }] }, groundingMetadata: { webSearchQueries: ['a', 'b'] } }],
      usageMetadata: { totalTokenCount: 900, promptTokenCount: 100, toolUsePromptTokenCount: 500, candidatesTokenCount: 200, thoughtsTokenCount: 100 },
    }), { status: 200 })) as typeof fetch;
    const r = await new GeminiResearchProvider('k', 'gemini-3.5-flash-lite').research('x');
    assert.deepEqual([r.inputTokens, r.outputTokens, r.model, r.queries.length], [600, 300, 'gemini-3.5-flash-lite', 2]);
  } finally { globalThis.fetch = original; }
});

test('運営の鍵の残高の印は、変わったときだけ書く。ほかのプロセスが付けた印も、答えが返れば外す', async () => {
  const wrote: boolean[] = [];
  let other = false;
  const src = new PlatformAiSource({
    reader: { read: async () => ({ keyEnc: null, keySetAt: null, tenantCapJpy: null, platformCapJpy: null }), platformTotal: async () => 0, platformSearches: async () => 7, balanceEmpty: async () => other, markBalance: async (e) => { wrote.push(e); } },
    box: { decrypt: (v) => v }, envTenantCapJpy: null, models: defaultGeminiModels(),
    base: { llm: wallet().llm, research: found([]), platformKey: 'k', testMode: false, baseUrl: 'https://example.invalid' },
  });
  await src.markBalance(false);
  assert.deepEqual(wrote, []);
  await src.markBalance(true);
  await src.markBalance(false);
  await src.markBalance(false);
  assert.deepEqual(wrote, [true, false]);
  other = true;
  await src.refresh();
  await src.markBalance(false);
  assert.deepEqual(wrote, [true, false, false]);
  assert.equal(await src.platformSearches(new Date()), 7);
});

const url = (name: string, role: string) => process.env[name] ?? `postgres://${role}:${role}@localhost:3105/m2office`;
const OWNER = url('MIGRATION_DATABASE_URL', 'm2office');

dbTest('移行 323: 検索の数は運営の鍵の分だけ全社で足し、残高切れの印ははじめの時刻を残す', {
  url: OWNER, migration: 323, ready: (c) => c.query('select searches from ai_usage limit 0'),
}, async () => {
  const pool = (connectionString: string) => new pg.Pool({ connectionString, max: 1 });
  const [owner, opsPool] = [pool(OWNER), pool(url('OPS_DATABASE_URL', 'm2office_ops'))];
  const app = url('DATABASE_URL', 'm2office_app');
  const tenantId = `t-cost-${process.pid}`;
  const reader = new PostgresPlatformAiSettingsReader(app);
  const ops = new OpsStore(opsPool);
  const saved = (await owner.query('select ai_balance_empty_at as at from ops.platform_settings where id = 1')).rows[0].at;
  try {
    await owner.query('insert into tenants (id, name, subdomain) values ($1, $1, $1)', [tenantId]);
    const since = new Date(Date.now() - 60_000);
    const before = await reader.platformSearches(since);
    const usage = new PostgresAiUsageStore(app);
    const row = { userId: null, purpose: 'worker', model: null, inputTokens: 0, outputTokens: 0, units: 1, costJpy: 0, runId: null };
    await usage.insert(tenantId, { ...row, searches: 3, local: false, platformKey: true });
    await usage.insert(tenantId, { ...row, searches: 5, local: false });
    await usage.insert(tenantId, { ...row, searches: 7, local: true, platformKey: true });
    await usage.insert(tenantId, { ...row, local: false });
    assert.equal(await reader.platformSearches(since) - before, 3);
    assert.equal(await usage.searches(tenantId, since), 8);
    assert.equal(await usage.searches('t-other', since), 0);
    await reader.markBalance(false);
    await reader.markBalance(true);
    const first = (await ops.platformAiSettings()).balanceEmptyAt;
    assert.ok(first);
    assert.equal(await reader.balanceEmpty(), true);
    await reader.markBalance(true);
    await ops.markPlatformBalance(true);
    assert.equal((await ops.platformAiSettings()).balanceEmptyAt, first);
    await ops.markPlatformBalance(false);
    assert.equal(await reader.balanceEmpty(), false);
  } finally {
    await owner.query('update ops.platform_settings set ai_balance_empty_at = $1 where id = 1', [saved]);
    await owner.query('delete from ai_usage where tenant_id = $1', [tenantId]);
    await owner.query('delete from tenants where id = $1', [tenantId]);
    await Promise.all([owner.end(), opsPool.end()]);
  }
});
