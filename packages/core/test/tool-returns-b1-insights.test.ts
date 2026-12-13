/**
 * @file 段 B1 の道具（競合・Web の分析・報告・採用・会社の見た目）が返すものの単体テスト（仕様書 第54.4.2節・第54.4.4節）。
 *
 * - `competitors.list`・`competitors.facts`・`competitors.report`・`web_review.ask`・`web_review.findings`・`web_review.report`・
 *   `web_review.status`・`report.find`・`recruit.check_text`・`company_design.show` を見本のデータで呼ぶ
 * - 行えたときと、行えなかったとき（業務を切っている・見つからない・まだ無い）の両方で、返したものが定義に合うことを確かめる
 * - 読む道具が記録の ID を返すこと（Q-464）と、行えなかったときに `available: false` と `reason` を返すことも確かめる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type Notification, type TenantCredential, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, CompanyDesignService, CompetitorService, CompetitorWatch, MemoryCompanyDesignStore, MemoryCompetitorStore, MemoryFileStore,
  MemoryWebReviewStore, MockPageFetcher, MOCK_SITES, StubLlmProvider, WebReviewService, checkToolReturns, exportCatalog,
  type LlmProvider, type LlmRequest, type Repository, type ToolContext,
} from '../src/index.js';

const tools = new Map(BUILTIN_TOOLS.map((t) => [t.name, t]));

/** 道具を呼び、返したものが定義に合うことを確かめる。 */
const call = async (name: string, args: Record<string, unknown>, ctx: ToolContext) => {
  const tool = tools.get(name);
  assert.ok(tool, `${name} がありません`);
  assert.ok(tool.returns, `${name} に返すものの定義がありません`);
  for (const [k, s] of Object.entries(tool.returns.properties)) assert.ok(s.description, `${name}.${k} に説明がありません`);
  const out = await tool.invoke(args, ctx);
  assert.deepEqual(checkToolReturns(tool.returns, out), [], `${name} が約束と違う形で返しました`);
  return out as Record<string, any>;
};

const COMPETITOR_SETTINGS = { enabled: true, areaOverride: null, mapKey: null, autoMax: 10, watch: 'monthly' } as const;

/** 競合の分析の見本（競合の分析の単体テストと同じ作り）。 */
function competitorSetup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', address: '東京都千代田区丸の内一丁目' },
    competitors: { ...COMPETITOR_SETTINGS },
  };
  const users = [{ id: 'u1', email: 'u1@alpha.example.jp', displayName: '受付', roles: ['member'], status: 'active' }];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    findTenantById: async () => ({ id: 't1', name: '株式会社アルファ商事' }),
    listTenantIds: async () => ['t1'],
    listUserGroupIds: async () => [],
    getUserSettings: async () => ({ notifications: { kinds: { competitor: true } } }),
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
    listBriefs: async (_t: string, _u: string, agentId: string) => (agentId === 'morning-brief'
      ? [{ runId: 'run-brief-1', title: '朝のブリーフ（12 月 13 日）', createdAt: '2026-12-13T00:00:00.000Z' }]
      : []),
  } as unknown as Repository;
  const store = new MemoryCompetitorStore();
  const fetcher = new MockPageFetcher({ ...MOCK_SITES });
  const service = new CompetitorService({
    store, repo, llmFor: async () => new StubLlmProvider(), placesKeyFor: async () => null, sourceFor: () => 'mock',
    userAgent: 'test', fetcherFor: () => fetcher,
  });
  const watch = new CompetitorWatch({ service, store, repo });
  const ctx = (on: boolean) => ({
    tenantId: 't1', userId: 'u1', repo,
    competitors: { service, access: async () => (on ? { ...COMPETITOR_SETTINGS } : null) },
  }) as unknown as ToolContext;
  return { service, watch, repo, ctx };
}

test('競合: 切っている会社・まだ無いときは理由を返し、探した後は ID つきで一覧・事実・レポートを返す', async () => {
  const { service, watch, ctx } = competitorSetup();
  // 切っている会社
  for (const name of ['competitors.list', 'competitors.facts', 'competitors.report']) {
    const off = await call(name, {}, ctx(false));
    assert.equal(off['available'], false);
    assert.ok(off['reason']);
  }
  // まだ探していない
  const empty = await call('competitors.list', {}, ctx(true));
  assert.equal(empty['available'], true);
  assert.equal(empty['profile'], null);
  const noReport = await call('competitors.report', {}, ctx(true));
  assert.equal(noReport['available'], false);
  assert.match(noReport['reason'], /レポートはまだありません/);

  await service.requestDiscover({ tenantId: 't1', userId: 'u1' });
  await watch.tick({ wait: true });

  const list = await call('competitors.list', {}, ctx(true));
  assert.equal(list['available'], true);
  assert.equal(list['untrusted'], true);
  assert.ok(list['competitors'].length > 0);
  assert.ok(list['competitors'].every((c: { id: string }) => typeof c.id === 'string' && c.id), '競合の ID を返す（Q-464）');
  assert.ok(list['profile']);

  const facts = await call('competitors.facts', { q: '競合 A' }, ctx(true));
  assert.equal(facts['available'], true);
  assert.equal(facts['competitors'].length, 1);
  assert.ok(facts['competitors'][0].id);
  assert.ok(facts['self'].length > 0);
  await call('competitors.facts', {}, ctx(true));
  const unknown = await call('competitors.facts', { q: '覚えていない店' }, ctx(true));
  assert.equal(unknown['available'], false);
  assert.match(unknown['reason'], /覚えていません/);

  const report = await call('competitors.report', {}, ctx(true));
  assert.equal(report['available'], true);
  assert.ok(report['id'], 'レポートの ID を返す（report.export に渡せる）');
  const [stored] = await service.reports({ tenantId: 't1', userId: 'u1' }, 1);
  assert.equal(report['id'], stored!.id);
});

test('報告を探す: 使えないときは理由、見つからなければ空と知らせ、見つかれば書き出しに渡す種類と ID を返す', async () => {
  const { service, watch, repo } = competitorSetup();
  const base = { tenantId: 't1', userId: 'u1', repo } as unknown as ToolContext;
  const off = await call('report.find', {}, base);
  assert.equal(off['available'], false);
  assert.ok(off['reason']);

  const catalog = exportCatalog({ repo, competitors: { service, access: async () => ({ ...COMPETITOR_SETTINGS }) } as never });
  const withCatalog = { ...base, reportExport: { service: {} as never, catalog } } as unknown as ToolContext;
  const none = await call('report.find', { kind: 'competitor-report' }, withCatalog);
  assert.deepEqual(none['candidates'], []);
  assert.ok(none['note']);

  await service.requestDiscover({ tenantId: 't1', userId: 'u1' });
  await watch.tick({ wait: true });
  const found = await call('report.find', {}, withCatalog);
  assert.equal(found['available'], true);
  const kinds = found['candidates'].map((c: { kind: string }) => c.kind);
  assert.ok(kinds.includes('competitor-report') && kinds.includes('competitor-list') && kinds.includes('brief'));
  assert.ok(found['candidates'].every((c: { id: string; title: string }) => c.id && c.title));
});

/** Webの分析の見本（Webの分析の単体テストと同じ作り）。 */
function webSetup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', shortName: 'アルファ', website: 'https://www.alpha.example.jp/' },
    webReview: { ...DEFAULT_TENANT_SETTINGS.webReview, enabled: true },
  };
  const creds = new Map<string, TenantCredential>();
  const users = [
    { id: 'boss', email: 'boss@alpha.example.jp', displayName: '責任者', roles: ['admin'], status: 'active' },
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '社員', roles: ['member'], status: 'active' },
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
    listTenantIds: async () => ['t1'],
    getUserSettings: async () => ({ notifications: { kinds: { webReview: true } } }),
    createNotification: async (_n: Notification) => undefined,
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const store = new MemoryWebReviewStore();
  const service = new WebReviewService({
    store, repo, llmFor: async () => null,
    data: { repo, box: { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.slice(4) } as never, sourceFor: () => 'mock' },
  });
  const ctx = (on = true) => ({
    tenantId: 't1', userId: 'u1', repo,
    webReview: { service, access: async () => (on ? { ...settings.webReview } : null) },
  }) as unknown as ToolContext;
  return { service, ctx };
}

const boss = { tenantId: 't1', userId: 'boss' };

test('Webの分析: 切っている会社・つないでいないときは理由を返し、つないだ後は数字・状態・便り・直すべき所を返す', async () => {
  const { service, ctx } = webSetup();
  // 切っている会社
  for (const [name, args] of [['web_review.ask', { metric: 'users' }], ['web_review.findings', {}], ['web_review.report', {}], ['web_review.status', {}]] as const) {
    const off = await call(name, args, ctx(false));
    assert.equal(off['available'], false);
    assert.ok(off['reason']);
  }
  // つないでいない
  const notConnected = await call('web_review.status', {}, ctx());
  assert.equal(notConnected['state'], 'notConnected');
  const askBefore = await call('web_review.ask', { metric: 'users' }, ctx());
  assert.equal(askBefore['available'], false);
  const reportBefore = await call('web_review.report', {}, ctx());
  assert.equal(reportBefore['available'], false, 'つないでいないのに空の便りとして返さない');
  assert.match(reportBefore['reason'], /Google とつなぐ/);
  const findingsBefore = await call('web_review.findings', {}, ctx());
  assert.deepEqual(findingsBefore['items'], []);
  assert.match(findingsBefore['note'], /まだ見回っていません/);

  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  const ready = await call('web_review.status', {}, ctx());
  assert.equal(ready['available'], true);
  assert.equal(ready['state'], 'ready');

  const ask = await call('web_review.ask', { metric: 'users', breakdown: 'device' }, ctx());
  assert.equal(ask['available'], true);
  assert.ok(ask['rows'].length > 0);
  const total = await call('web_review.ask', { metric: 'searchClicks' }, ctx());
  assert.equal(total['available'], true);
  assert.equal(total['source'], 'Search Console');
  const words = await call('web_review.ask', { metric: 'searchClicks', breakdown: 'searchQuery' }, ctx());
  assert.equal(words['available'], true);
  assert.equal(words['untrusted'], true, '検索の言葉は外の人が書いたもの');
  const bad = await call('web_review.ask', { metric: 'users', breakdown: 'searchQuery' }, ctx());
  assert.equal(bad['available'], false);

  const noReport = await call('web_review.report', {}, ctx());
  assert.equal(noReport['available'], true);
  assert.equal(noReport['report'], null);
  assert.match(noReport['note'], /毎月 3 日/);
  assert.equal((await service.tick(new Date('2026-10-03T00:00:00Z'))).created, 1);
  const report = await call('web_review.report', {}, ctx());
  assert.equal(report['available'], true);
  assert.equal(report['month'], '2026-09');
  assert.equal(report['untrusted'], true);
  assert.ok(report['figures']);
  await call('web_review.report', { month: '2026-09' }, ctx());
  await call('web_review.report', { recent: true }, ctx());

  await service.checkFindings('t1', new Date('2026-10-04T01:00:00Z'));
  const findings = await call('web_review.findings', {}, ctx());
  assert.equal(findings['available'], true);
  assert.ok(findings['items'].length > 0);
  const stored = await service.findings('t1');
  for (const f of findings['items'] as { id: string }[]) assert.ok(stored.some((x) => x.id === f.id), '直すべき所の ID を返す（web_review.request_send に渡せる）');
});

test('採用の文の点検: 文が無ければ理由を返し、求人原稿は確かめたい点と抜けを返す', async () => {
  const repo = { getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社テスト' } }) } as unknown as Repository;
  const ctx = { tenantId: 't1', userId: 'u1', repo } as unknown as ToolContext;
  const empty = await call('recruit.check_text', { kind: 'posting', text: ' ' }, ctx);
  assert.equal(empty['available'], false);
  assert.equal(empty['checked'], false);
  assert.ok(empty['reason']);
  const posting = await call('recruit.check_text', { kind: 'posting', text: '営業マン募集。35 歳以下の若手歓迎。月給 25 万円。' }, ctx);
  assert.equal(posting['checked'], true);
  assert.ok(posting['problems'].length > 0 && posting['missing'].length > 0);
  const summary = await call('recruit.check_text', { kind: 'summary', text: '営業 5 年。簿記 2 級。' }, ctx);
  assert.equal(summary['ok'], true);
});

/** 会社の見た目の見本（会社の見た目の単体テストと同じ作り）。 */
function designSetup() {
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, shortName: '見本の会社', logoFileId: null, website: '' } };
  const repo = {
    getTenantSettings: async () => settings,
    findUserById: async (_t: string, id: string) => ({ id, roles: id === 'boss' ? ['admin'] : ['member'], status: 'active' }),
    getFile: async () => null,
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const llm = {
    name: 'fake',
    async complete(_req: LlmRequest) {
      return { text: JSON.stringify({ colors: { primary: '#2e6b4f' }, typography: { headingJa: 'Noto Serif JP' }, summary: '落ち着いた緑の見た目' }), tokensUsed: 1 };
    },
    async extractFromImage() { return { text: '{}', tokensUsed: 1 }; },
  } as unknown as LlmProvider;
  const service = new CompanyDesignService({ store: new MemoryCompanyDesignStore(), repo, files: new MemoryFileStore(), llmFor: async () => llm });
  const ctx = (on = true) => ({ tenantId: 't1', userId: 'u1', repo, ...(on ? { companyDesign: service } : {}) }) as unknown as ToolContext;
  return { service, ctx };
}

test('会社の見た目: 使えないときは理由、まだ無ければ exists が偽、作った後は見た目と版を返す', async () => {
  const { service, ctx } = designSetup();
  const off = await call('company_design.show', {}, ctx(false));
  assert.equal(off['available'], false);
  assert.ok(off['reason']);
  const none = await call('company_design.show', {}, ctx());
  assert.equal(none['exists'], false);
  const made = await service.generate(boss, '落ち着いた感じで');
  assert.ok(!('error' in made));
  const shown = await call('company_design.show', {}, ctx());
  assert.equal(shown['available'], true);
  assert.equal(shown['exists'], true);
  assert.equal(shown['design'].version, 1);
  assert.equal(shown['versions'].length, 1);
  assert.equal(shown['untrusted'], undefined);
  const imported = await service.importDesignMd(boss, '---\nname: Sample\n---\n\n## Colors\n\n```yaml\ncolors:\n  primary: "#1A1C1E"\n```\n', 'sample.md');
  assert.ok(!('error' in imported), JSON.stringify(imported));
  const after = await call('company_design.show', {}, ctx());
  assert.equal(after['untrusted'], true, '取り込んだ文を含む版があれば、外の中身として扱う');
});
