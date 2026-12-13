/**
 * @file 段 C3 で拡張機能に開く、競合を確かめる道具（`competitors.check`）と、その作業の状態を読む `work.status`（kind=competitor）の
 * 単体テスト（仕様書 第54.4.5節、Q-466・Q-468）。
 *
 * - 見回りを始めると、待たずに作業の ID と状態を返し、返したものが定義に合う（`checkToolReturns` が空）ことを確かめる
 * - 作業の状態を、頼んだ本人だけが読めること、終わったら「終わった」、失敗したら「失敗した」と理由を返すことを確かめる
 * - 作業が失敗したら、頼んだ人に知らせることを確かめる（これまでは知らせなかった）
 * - 業務を切った会社では「行えなかった」を返すことを確かめる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, COMPETITOR_TOOLS, CompetitorService, CompetitorWatch, MemoryCompetitorStore, MockPageFetcher, MOCK_SITES, StubLlmProvider,
  checkToolReturns, type Repository, type Tool, type ToolContext,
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

/** 競合の分析の見本の環境（`external` が false なら、作業は「社内だけで AI を使う会社」として失敗する）。 */
function setup(opts: { external?: boolean } = {}) {
  const settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', address: '東京都千代田区丸の内一丁目' },
    competitors: { enabled: true, areaOverride: null, mapKey: null, autoMax: 10, watch: 'monthly' },
  };
  const notes: { title: string; body: string; userId: string; kind: string }[] = [];
  const repo = {
    listUsers: async () => [],
    getTenantSettings: async () => settings,
    saveTenantSettings: async () => undefined,
    findTenantById: async () => ({ id: 't1', name: '株式会社アルファ商事' }),
    listTenantIds: async () => ['t1'],
    listUserGroupIds: async () => [],
    getUserSettings: async () => ({ notifications: { kinds: { competitor: true } } }),
    createNotification: async (n: { title: string; body: string; userId: string; kind: string }) => { notes.push(n); },
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const store = new MemoryCompetitorStore();
  const fetcher = new MockPageFetcher({ ...MOCK_SITES });
  const service = new CompetitorService({
    store, repo, llmFor: async () => new StubLlmProvider(), placesKeyFor: async () => null, sourceFor: () => 'mock',
    userAgent: 'test', fetcherFor: () => fetcher, ...(opts.external === false ? { externalAllowed: async () => false } : {}),
  });
  const watch = new CompetitorWatch({ service, store, repo });
  const ctx = (userId = 'u1', on = true) => ({
    tenantId: 't1', userId, runId: 'r1', compartment: null, repo,
    competitors: { service, access: async () => (on ? settings.competitors : null) },
  }) as unknown as ToolContext;
  return { service, watch, notes, ctx };
}

test('competitors.check: 待たずに作業の ID と状態を返し、終わったら work.status が「終わった」と読む', async () => {
  const s = setup();
  const out = await call(COMPETITOR_TOOLS, 'competitors.check', {}, s.ctx());
  assert.equal(out['available'], true);
  assert.equal(out['started'], true);
  assert.equal(typeof out['jobId'], 'string');
  const before = await call(BUILTIN_TOOLS, 'work.status', { kind: 'competitor', id: out['jobId'] }, s.ctx());
  assert.equal(before['state'], 'running');
  // 同じ見回りを重ねて頼むと、始めずに動いている作業の ID を返す
  const again = await call(COMPETITOR_TOOLS, 'competitors.check', {}, s.ctx());
  assert.equal(again['started'], false);
  assert.equal(again['jobId'], out['jobId']);
  assert.equal(await s.watch.tick({ wait: true }), 1);
  const after = await call(BUILTIN_TOOLS, 'work.status', { kind: 'competitor', id: out['jobId'] }, s.ctx());
  assert.equal(after['state'], 'done');
  assert.ok(s.notes.some((n) => n.userId === 'u1' && n.kind === 'competitor'), '終わったら知らせる');
  // ほかの人が始めた作業は読めない
  const other = await call(BUILTIN_TOOLS, 'work.status', { kind: 'competitor', id: out['jobId'] }, s.ctx('u2'));
  assert.equal(other['available'], false);
});

test('competitors.check: 作業が失敗したら、頼んだ人に知らせ、work.status が理由を返す', async () => {
  const s = setup({ external: false });
  const out = await call(COMPETITOR_TOOLS, 'competitors.check', {}, s.ctx());
  await s.watch.tick({ wait: true });
  const st = await call(BUILTIN_TOOLS, 'work.status', { kind: 'competitor', id: out['jobId'] }, s.ctx());
  assert.equal(st['state'], 'failed');
  assert.match(st['reason'], /社内のサーバーだけで AI を使う/);
  const note = s.notes.find((n) => n.userId === 'u1');
  assert.ok(note, '失敗も知らせる');
  assert.equal(note.title, '競合を見回れませんでした');
});

test('competitors.check: 業務を切った会社では行えなかったと返す（work.status も）', async () => {
  const s = setup();
  const out = await call(COMPETITOR_TOOLS, 'competitors.check', {}, s.ctx('u1', false));
  assert.equal(out['available'], false);
  assert.equal(typeof out['reason'], 'string');
  const st = await call(BUILTIN_TOOLS, 'work.status', { kind: 'competitor', id: 'cjb-none' }, s.ctx('u1', false));
  assert.equal(st['available'], false);
});
