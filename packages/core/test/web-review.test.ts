/**
 * @file Webの分析の段 1・段 2 の単体テスト（仕様書 第34.18節・第34.19節）。期間の決め方・サイトの選び方・月の便りの数字（プログラムが計算する）・
 * 秘書の問い（決まった一覧の外は呼ばない）・担当の許可とサイトの自動の選択・月に 1 回の便りと知らせ・ツール・
 * 直すべき所（6 つの種類・依頼文・状態・また見つかったとき）・コラムごとの数字・13 か月の移り変わりと印・足りない API（第34.22節）。見本の口（MockWebData）で確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type Notification, type TenantCredential, type TenantSettings } from '@m2office/shared';
import {
  MemoryWebReviewStore, MockWebData, WebReviewService, WEB_REVIEW_TOOLS, accessRequestDraft, answerAsk, checkAsk, monthFigures, periodRange, pickSite, plainWebReport,
  GoogleWebData, WebDataError, monthTrend, shiftMonth, webReviewEventsFrom, findIssues, rankBand, requestDraftFor, inquiryCountsFrom, closedDaysBetween, MockWorkspaceConnector, BUILTIN_TOOLS, type WebReviewColumns, type InquiryStore,
  type Repository, type ToolContext,
} from '../src/index.js';

function setup(opts: { website?: string; columns?: WebReviewColumns; links?: Partial<Pick<ConstructorParameters<typeof WebReviewService>[0], 'inquiries' | 'competitors' | 'closedOn' | 'events'>> } = {}) {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', shortName: 'アルファ', website: opts.website ?? 'https://www.alpha.example.jp/' },
    webReview: { ...DEFAULT_TENANT_SETTINGS.webReview, enabled: true },
  };
  const creds = new Map<string, TenantCredential>();
  const notes: Notification[] = [];
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  const users = [
    { id: 'boss', email: 'boss@alpha.example.jp', displayName: '責任者', roles: ['admin'], status: 'active' },
    { id: 'admin2', email: 'a2@alpha.example.jp', displayName: '管理者 2', roles: ['admin'], status: 'active' },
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
    getUserSettings: async (_t: string, id: string) => ({ notifications: { kinds: { webReview: id !== 'admin2' } } }),
    createNotification: async (n: Notification) => { notes.push(n); },
    appendAudit: async (e: { action: string; detail: Record<string, unknown> }) => { audits.push(e); },
  } as unknown as Repository;
  const store = new MemoryWebReviewStore();
  const service = new WebReviewService({
    store, repo, llmFor: async () => null, ...(opts.columns ? { columns: opts.columns } : {}), ...(opts.links ?? {}),
    data: { repo, box: { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.slice(4) } as never, sourceFor: () => 'mock' },
  });
  return { service, store, notes, audits, creds, settings: () => settings };
}

const boss = { tenantId: 't1', userId: 'boss' };
const OCT4 = new Date('2026-10-04T01:00:00Z'); // 日本時間 10 月 4 日 10 時

test('期間: 先月は前の月と比べ、先週は月曜から日曜。読めない日付は扱わない', () => {
  assert.deepEqual(periodRange('lastMonth', OCT4), { start: '2026-09-01', end: '2026-09-30', label: '9 月', compare: { start: '2026-08-01', end: '2026-08-31' } });
  const week = periodRange('lastWeek', OCT4)!;
  assert.deepEqual([week.start, week.end, week.compare.start, week.compare.end], ['2026-09-21', '2026-09-27', '2026-09-14', '2026-09-20']);
  assert.deepEqual(periodRange('last7Days', OCT4)!.end, '2026-10-03', '今日はまだ数字が無いので昨日まで');
  assert.equal(periodRange('custom', OCT4, { start: '2026-09-31', end: 'x' }), null);
  // 1 月の先月は前の年の 12 月
  assert.equal(periodRange('lastMonth', new Date('2027-01-10T00:00:00Z'))!.start, '2026-12-01');
});

test('サイトの選び方: 会社の Web サイトのホスト名で決まった規則で選び、決められなければ選ばない', () => {
  const props = [
    { id: 'properties/1', name: '本店', account: 'A', uris: ['https://www.alpha.example.jp/'] },
    { id: 'properties/2', name: 'ほかの店', account: 'A', uris: ['https://beta.example.jp'] },
  ];
  const sites = [{ siteUrl: 'https://www.alpha.example.jp/', permission: 'siteOwner' }, { siteUrl: 'sc-domain:alpha.example.jp', permission: 'siteOwner' }];
  const p = pickSite('alpha.example.jp', props, sites);
  assert.equal(p.property?.id, 'properties/1');
  assert.equal(p.site?.siteUrl, 'sc-domain:alpha.example.jp', 'ドメインのプロパティを先にする');
  assert.deepEqual(pickSite('https://gamma.example.jp', props, sites), { property: null, site: null }, '合うものが無く、いくつもあれば選ばない');
  assert.equal(pickSite('', [props[1]!], []).property?.id, 'properties/2', '見られるものが 1 つだけならそれ');
});

test('月の便りの数字: プログラムが計算し、前の月・前の年と比べる。キーイベントが無ければ問い合わせのページで数える', async () => {
  const f = await monthFigures(new MockWebData(), '2026-09', { propertyId: 'properties/100001', siteUrl: 'sc-domain:alpha.example.jp' });
  assert.equal(f.start, '2026-09-01');
  assert.equal(f.end, '2026-09-30');
  assert.ok(f.analytics && f.search);
  assert.ok(f.analytics.users.value! > 100 && f.analytics.users.previous !== null && f.analytics.users.lastYear !== null);
  assert.equal(f.few, false);
  assert.equal(f.analytics.inquiries.basis, 'pages', 'キーイベントが無ければ問い合わせのページで数える');
  assert.ok(f.analytics.inquiries.value! > 0);
  assert.equal(f.analytics.sources[0]!.label, '検索', 'どこから来たかは言い換える');
  assert.equal(f.analytics.regions[0]!.label, '東京都', '都道府県は日本語にする');
  assert.ok(f.analytics.mobileShare! > 0.5);
  assert.equal(f.search.topQueries.length, 5);
  assert.deepEqual(f.missing, []);
  // 選んでいないものは推し量らず、理由を残す
  const none = await monthFigures(new MockWebData(), '2026-09', { propertyId: null, siteUrl: 'sc-domain:alpha.example.jp' });
  assert.equal(none.analytics, null);
  assert.ok(none.missing.some((m) => /プロパティを選んでいません/.test(m)));
});

test('決まった形の便り: 来た人が少ない月は上がり下がりを書かず、取れなかった数字を書く', async () => {
  const f = await monthFigures(new MockWebData(), '2026-09', { propertyId: 'properties/100001', siteUrl: null });
  const text = plainWebReport({ ...f, few: true });
  assert.ok(!/前の月より [+-]/.test(text.summary));
  assert.match(text.good, /少ない/);
  assert.match(plainWebReport(f).concern, /取得できなかった数字/);
  assert.ok(plainWebReport(f).next.length >= 1);
});

test('秘書の問い: 決まった指標と切り口の組み合わせだけ。数字・期間・比べた相手を返す', async () => {
  assert.equal(checkAsk({ metric: 'users', breakdown: 'searchQuery', period: 'lastMonth' }), 'その切り口は扱っていません');
  assert.equal(checkAsk({ metric: 'bounce' as never, breakdown: 'none', period: 'lastMonth' }), 'その指標は扱っていません');
  const target = { propertyId: 'properties/100001', siteUrl: 'sc-domain:alpha.example.jp' };
  const src = await answerAsk(new MockWebData(), target, { metric: 'users', breakdown: 'source', period: 'lastMonth' }, OCT4);
  assert.ok(!('error' in src));
  if (!('error' in src)) {
    assert.deepEqual(src.period, { start: '2026-09-01', end: '2026-09-30', label: '9 月' });
    assert.equal(src.rows[0]!.label, '検索');
    assert.ok(src.value! > 0 && src.change !== null);
  }
  const page = await answerAsk(new MockWebData(), target, { metric: 'pageViews', breakdown: 'none', period: 'lastMonth', contains: 'price' }, OCT4);
  assert.ok(!('error' in page) && page.value! > 0);
  const word = await answerAsk(new MockWebData(), target, { metric: 'searchClicks', breakdown: 'searchQuery', period: 'lastMonth', contains: '料金' }, OCT4);
  assert.ok(!('error' in word) && word.source === 'Search Console' && word.rows.every((r) => r.label.includes('料金')));
  const noSite = await answerAsk(new MockWebData(), { propertyId: 'properties/100001', siteUrl: null }, { metric: 'searchClicks', breakdown: 'none', period: 'lastMonth' }, OCT4);
  assert.deepEqual(noSite, { error: 'Search Console のサイトを選んでいません' });
});

test('担当の許可: つなぐと会社の Web サイトに合うプロパティとサイトを選び、外すとすぐ読まなくなる', async () => {
  const { service, settings, creds, audits } = setup();
  assert.equal((await service.status('t1')).state, 'notConnected');
  const st = await service.connect(boss, { email: 'Boss@alpha.example.jp', refreshToken: null });
  assert.equal(st.state, 'ready');
  assert.equal(settings().webReview.connection?.email, 'boss@alpha.example.jp');
  assert.equal(settings().webReview.property?.id, 'properties/100001');
  assert.equal(settings().webReview.siteUrl, 'sc-domain:alpha.example.jp');
  assert.ok(creds.has('web_review'));
  assert.ok(audits.some((a) => a.action === 'web_review.connect') && audits.some((a) => a.action === 'web_review.select'));
  assert.equal(await service.select(boss, { siteUrl: 'sc-domain:other.example.jp' }), 'そのサイトは見られません', '見られるものの中からだけ選べる');
  await service.disconnect(boss);
  assert.equal(settings().webReview.connection, null);
  assert.equal(creds.has('web_review'), false);
  assert.ok('error' in (await service.ask('t1', { metric: 'users', breakdown: 'none', period: 'lastMonth' })));
  // 合うものを決められなければ、選ぶのを待つ
  const other = setup({ website: 'https://gamma.example.jp' });
  assert.equal((await other.service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null })).state, 'ready', '見られるものが 1 つだけならそれを選ぶ');
});

test('制作会社への依頼文: 担当のアドレスを閲覧者と制限付きユーザーに足してもらう（送らない）', () => {
  const d = accessRequestDraft('boss@alpha.example.jp', 'アルファ', 'https://www.alpha.example.jp/');
  assert.match(d.body, /boss@alpha\.example\.jp を、このサイトのプロパティの「閲覧者」/);
  assert.match(d.body, /「制限付きユーザー」/);
});

test('月の便り: 3 日の 8 時を過ぎたら先月分を 1 回だけ作り、担当と管理者に知らせる（切っている人には知らせない）', async () => {
  const { service, store, notes, audits } = setup();
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  assert.equal((await service.tick(new Date('2026-10-02T22:59:00Z'))).created, 0, '日本時間 3 日の 7 時 59 分は作らない');
  assert.equal((await service.tick(new Date('2026-10-03T00:00:00Z'))).created, 1);
  assert.equal((await service.tick(new Date('2026-10-03T01:00:00Z'))).created, 0, '月に 1 回だけ');
  const r = (await store.get('t1', '2026-09'))!;
  assert.ok(r.summary.length > 0 && r.next.length >= 1);
  assert.equal(r.figures.analytics?.users.value !== null, true);
  assert.deepEqual(notes.filter((n) => /便り/.test(n.title)).map((n) => [n.userId, n.kind, n.title]), [['boss', 'webReview', '9 月の Web の便りが届きました']], '担当と管理者に。切っている管理者には届けない');
  assert.ok(audits.some((a) => a.action === 'web_review.report'));
  assert.equal((await service.recentSummary('t1', new Date(Date.parse(r.createdAt) + 86_400_000)))?.month, '2026-09');
  assert.equal(await service.recentSummary('t1', new Date(Date.parse(r.createdAt) + 9 * 86_400_000)), null, '週次ブリーフには 8 日のうちだけ');
});

test('ツール: 使えない人には使えないと返し、選び直しは管理者だけ', async () => {
  const { service } = setup();
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  const ctx = (userId: string, on = true) => ({ tenantId: 't1', userId, webReview: { service, access: async () => (on ? { enabled: true } : null) } }) as unknown as ToolContext;
  const tool = (name: string) => WEB_REVIEW_TOOLS.find((t) => t.name === name)!;
  assert.equal((await tool('web_review.ask').invoke({ metric: 'users' }, ctx('u1', false)) as { available: boolean }).available, false);
  const ans = await tool('web_review.ask').invoke({ metric: 'users', breakdown: 'device' }, ctx('u1')) as { available: boolean; rows: { label: string }[] };
  assert.equal(ans.available, true);
  assert.equal(ans.rows[0]!.label, 'スマホ');
  const out = await tool('web_review.ask').invoke({ metric: 'users', breakdown: 'searchQuery' }, ctx('u1')) as { available: boolean; reason: string };
  assert.equal(out.reason, 'その切り口は扱っていません');
  assert.equal((await tool('web_review.select').invoke({ site: 'alpha' }, ctx('u1')) as { reason: string }).reason, '選び直せるのは管理者だけです');
  assert.equal((await tool('web_review.select').invoke({ site: 'alpha' }, ctx('boss')) as { available: boolean }).available, true);
  const report = await tool('web_review.report').invoke({}, ctx('u1')) as { report: null; note: string };
  assert.match(report.note, /毎月 3 日/);
  // 社外に出すのは、承認の後に依頼文を送るツールだけ（第34.21節）
  for (const t of WEB_REVIEW_TOOLS.filter((x) => x.name !== 'web_review.request_send')) assert.ok(t.risk === 'read' || t.risk === 'write-internal', '社外には何も出さない');
});

const COLUMN_URL = 'https://www.alpha.example.jp/column/spring/';
const fakeColumns: WebReviewColumns = { published: async () => [{ id: 'col-1', title: '春のコラム', url: COLUMN_URL }] };

test('直すべき所: 6 つの種類を決まった基準で見つけ、コラムには依頼文を作らず、ほかには制作会社への依頼文を下書きする', async () => {
  assert.equal(rankBand(3.2), 0, '平均の順位は四捨五入して区切る');
  assert.equal(rankBand(8), 2);
  const r = await findIssues(new MockWebData(undefined, () => OCT4.getTime()), {
    propertyId: 'properties/100001', siteUrl: 'sc-domain:alpha.example.jp', origin: 'https://www.alpha.example.jp', companyNames: ['見本の会社'],
    columns: [{ id: 'col-1', title: '春のコラム', url: COLUMN_URL }],
  }, 'アルファ', OCT4);
  const by = (k: string) => r.findings.filter((f) => f.kind === k).map((f) => f.target);
  assert.deepEqual(by('lowCtr'), ['/service/']);
  assert.deepEqual(by('nearFirstPage').sort(), ['/column/spring/', '/price/']);
  assert.deepEqual(by('missingContent'), ['冬 乾燥 対策'], '会社の名前を含む言葉は除く');
  assert.deepEqual(by('notIndexed'), ['/company/']);
  assert.deepEqual(by('slowMobile'), ['/price/']);
  assert.deepEqual(by('fading'), ['/column/winter/']);
  const spring = r.findings.find((f) => f.target === '/column/spring/')!;
  assert.equal(spring.columnId, 'col-1');
  assert.equal(spring.requestDraft, null, 'コラムは書き直しを頼むので依頼文を作らない');
  const slow = r.findings.find((f) => f.kind === 'slowMobile')!;
  assert.match(slow.advice, /38 点/);
  assert.match(slow.requestDraft!.body, /ページ: https:\/\/www\.alpha\.example\.jp\/price\//);
  assert.match(slow.requestDraft!.body, /スマホでの表示を速くしていただけますでしょうか/);
  assert.equal(r.findings.find((f) => f.kind === 'missingContent')!.requestDraft, null);
  assert.deepEqual(r.pageMetrics.map((m) => m.path), ['/column/spring/']);
  assert.ok(r.pageMetrics[0]!.views! > 0 && r.pageMetrics[0]!.readSeconds! > 0 && r.pageMetrics[0]!.queries.length > 0);
  assert.deepEqual(r.missing, []);
  // 推論の案があるときだけ「上の案を参考に」と頼む
  assert.match(requestDraftFor('lowCtr', { url: 'u', title: 't' }, '理由\n案:\n題名: x', 'ア').body, /上の案を参考に/);
  assert.doesNotMatch(requestDraftFor('lowCtr', { url: 'u', title: 't' }, '理由', 'ア').body, /上の案/);
});

test('直すべき所の見回り: 初めては見回り、また見つかっても新しいにしない。見送りはそのまま、済んだは 28 日を過ぎたら新しいに戻す', async () => {
  const { service, store, notes, audits } = setup({ columns: fakeColumns });
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  const first = (await service.checkFindings('t1', OCT4))!;
  assert.equal(first.found, 7);
  assert.equal(first.fresh, 7);
  assert.ok(notes.some((n) => n.userId === 'boss' && /直すべき所が 7 件/.test(n.title)), '担当に知らせる');
  assert.ok(audits.some((a) => a.action === 'web_review.check'));
  assert.equal((await service.columnMetrics('t1', 'col-1'))?.path, '/column/spring/', 'コラムの数字を置く');
  const list = await service.findings('t1');
  const slow = list.find((f) => f.kind === 'slowMobile')!;
  const fade = list.find((f) => f.kind === 'fading')!;
  assert.equal(await service.setFindingStatus({ tenantId: 't1', userId: 'u1' }, slow.id, 'dismissed'), null);
  assert.equal(await service.setFindingStatus({ tenantId: 't1', userId: 'u1' }, fade.id, 'done'), null);
  assert.equal(await service.setFindingStatus({ tenantId: 't1', userId: 'u1' }, 'nope', 'done'), '直すべき所が見つかりません');
  const again = (await service.checkFindings('t1', new Date(OCT4.getTime() + 7 * 86_400_000)))!;
  assert.equal(again.fresh, 0, 'また見つかっても新しいにしない');
  assert.equal((await store.finding('t1', slow.id))!.status, 'dismissed', '見送りはそのまま');
  assert.equal((await service.findings('t1')).some((f) => f.id === fade.id), false, '済んだは一覧（新しい・見た）に出さない');
  // 済んだにして 28 日を過ぎてからまた見つかったら、新しいに戻す
  const later = (await service.checkFindings('t1', new Date(Date.now() + 40 * 86_400_000)))!;
  assert.equal(later.fresh, 1);
  assert.equal((await store.finding('t1', fade.id))!.status, 'new');
});

test('直すべき所の見回りの番: 頼まれた・初めてならすぐ、ふだんは月曜の 5 時を過ぎて前から 6 日より経ったとき', async () => {
  const { service, settings } = setup();
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  assert.equal((await service.tick(new Date('2026-10-04T01:00:00Z'))).checked, 1, '初めては日曜でも見回る');
  assert.equal((await service.tick(new Date('2026-10-04T02:00:00Z'))).checked, 0);
  assert.equal(await service.requestCheck(boss), null);
  assert.ok(settings().webReview.checkRequestedAt);
  assert.equal((await service.tick(new Date('2026-10-04T03:00:00Z'))).checked, 1, '今すぐチェック');
  assert.equal(settings().webReview.checkRequestedAt, null);
  assert.equal((await service.tick(new Date('2026-10-11T19:00:00Z'))).checked, 0, '日本時間の月曜 4 時はまだ');
  assert.equal((await service.tick(new Date('2026-10-11T21:00:00Z'))).checked, 1, '日本時間の月曜 6 時');
});

test('ツール: 直すべき所を理由と依頼文つきで返す（送らない）', async () => {
  const { service } = setup({ columns: fakeColumns });
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  const ctx = { tenantId: 't1', userId: 'u1', webReview: { service, access: async () => ({ enabled: true, checkedAt: null }) } } as unknown as ToolContext;
  const tool = WEB_REVIEW_TOOLS.find((t) => t.name === 'web_review.findings')!;
  assert.equal(tool.risk, 'read');
  assert.match((await tool.invoke({}, ctx) as { note: string }).note, /まだ見回っていません/);
  await service.checkFindings('t1', OCT4);
  const r = await tool.invoke({ kind: 'slowMobile' }, ctx) as { items: { kind: string; requestDraft: { subject: string } | null }[] };
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0]!.kind, 'スマホで遅いページ');
  assert.match(r.items[0]!.requestDraft!.subject, /Web サイトの直しのお願い/);
});

test('段 3: 月の便りに問い合わせの件数と競合の動きを並べる（件数だけ。問い合わせは推論に渡さない）', async () => {
  const { service, store } = setup({ links: {
    inquiries: { monthCounts: async () => ({ value: 12, previous: 8, bySource: [{ label: '検索', count: 5 }, { label: '紹介', count: 4 }] }) },
    competitors: { monthMoves: async () => ({ changes: 3, kinds: [{ label: 'キャンペーン', count: 3 }] }), topicCounts: async (_t, words) => new Map(words.map((w) => [w, 2])) },
    closedOn: async (_t, d) => d >= '2026-09-21' && d <= '2026-09-23',
  } });
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  await service.createMonthly('t1', '2026-09');
  const r = (await store.get('t1', '2026-09'))!;
  assert.deepEqual(r.figures.inquiryRecords, { value: 12, previous: 8, bySource: [{ label: '検索', count: 5 }, { label: '紹介', count: 4 }] });
  assert.match(r.summary, /問い合わせの記録では、問い合わせが 12 件（前の月 8 件）、そのうち Web や検索で知った人が 5 件でした/);
  assert.equal(r.figures.competitors?.changes, 3);
  assert.equal(r.figures.closureDays, 3);
  assert.match(r.concern, /9 月は休業の期間が 3 日あり/);
  assert.ok(r.next.some((x) => /近くの同業の動き（3 件）/.test(x)));
  // 合う記事が無い言葉には、その話題を載せている競合の数を添える（名前は入れない）
  await service.checkFindings('t1', OCT4);
  const missing = (await service.findings('t1')).find((f) => f.kind === 'missingContent')!;
  assert.match(missing.advice, /見ている競合のうち 2 社が、この話題をページに載せています/);
});

test('問い合わせの件数: 届いた月で数え、前の月と、どこで知ったかの内訳を返す。使っていない会社では返さない', async () => {
  let enabled = true;
  const repo = { getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, inquiries: { ...DEFAULT_TENANT_SETTINGS.inquiries, enabled } }) } as unknown as Repository;
  const at = (d: string) => new Date(`${d}T10:00:00+09:00`).toISOString();
  const items = [
    { createdAt: at('2026-09-02'), source: '検索' }, { createdAt: at('2026-09-20'), source: '検索' }, { createdAt: at('2026-09-30'), source: '' },
    { createdAt: at('2026-08-15'), source: '紹介' }, { createdAt: at('2026-10-01'), source: '検索' },
  ];
  const store = { list: async () => items } as unknown as InquiryStore;
  const c = inquiryCountsFrom({ store, repo });
  assert.deepEqual(await c.monthCounts('t1', '2026-09'), { value: 3, previous: 1, bySource: [{ label: '検索', count: 2 }, { label: '不明', count: 1 }] });
  enabled = false;
  assert.equal(await c.monthCounts('t1', '2026-09'), null);
});

test('予定の候補: 会社の営業日でない日（営業しない曜日・祝日・休業の期間）を返す（第35.7節）', async () => {
  const days = await closedDaysBetween({ businessDays: [1, 2, 3, 4, 5], holidaysClosed: true }, '2026-11-01T00:00:00+09:00', '2026-11-05T00:00:00+09:00',
    async (d) => d === '2026-11-04');
  assert.deepEqual(days, [
    { date: '2026-11-01', reason: '営業しない曜日' }, { date: '2026-11-03', reason: '祝日（休み）' }, { date: '2026-11-04', reason: '休業（お知らせで出した期間）' },
  ]);
});

test('予定の空き: 会社の営業日でない日を添え、候補にしないよう伝える（お知らせで出した休業も）', async () => {
  const freebusy = BUILTIN_TOOLS.find((t) => t.name === 'calendar.freebusy')!;
  const ctx = {
    tenantId: 't1', userId: 'u1', connector: new MockWorkspaceConnector(),
    repo: { getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, businessDays: [1, 2, 3, 4, 5], holidaysClosed: true } }) },
    closedOn: async (d: string) => d === '2026-11-04',
  } as unknown as ToolContext;
  const r = await freebusy.invoke({ emails: ['u1@alpha.example.jp'], from: '2026-11-02T00:00:00+09:00', to: '2026-11-06T00:00:00+09:00' }, ctx) as { companyClosed: { date: string }[]; closedNote: string };
  assert.deepEqual(r.companyClosed.map((x) => x.date), ['2026-11-03', '2026-11-04']);
  assert.match(r.closedNote, /候補を出さない/);
});

test('依頼文を承認の後に送る: 宛先が無ければ進めず、承認した中身と違えば送らない。送ったら日時を残して「見た」にする（第34.21節）', async () => {
  const runs: unknown[] = [];
  const { service, store, audits } = setup({ columns: fakeColumns });
  (service as unknown as { deps: { submitter: unknown } }).deps.submitter = async (_t: string, _u: string, input: unknown) => { runs.push(input); return 'run-1'; };
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  await service.checkFindings('t1', OCT4);
  const slow = (await service.findings('t1')).find((f) => f.kind === 'slowMobile')!;
  assert.deepEqual(await service.requestPreview('t1', slow.id), { error: '制作会社のメールアドレスを入れてください' });
  assert.equal(await service.setAgency(boss, { email: 'あて先', name: '' }), 'メールアドレスが読めません');
  assert.equal(await service.setAgency(boss, { email: 'Web@Agency.example.jp', name: '制作会社' }), null);
  const p = await service.requestPreview('t1', slow.id);
  assert.ok(!('error' in p) && p.to === 'web@agency.example.jp' && /Gmail/.test(p.from));
  assert.deepEqual(await service.submitRequest(boss, slow.id), { runId: 'run-1' });
  assert.deepEqual(runs, [{ findingId: slow.id, to: 'web@agency.example.jp' }]);
  if ('error' in p) return;
  const sent: { to: string; subject: string }[] = [];
  const fallback = async (m: { to: string; subject: string; body: string }) => { sent.push(m); };
  assert.ok('error' in (await service.sendRequest(boss, slow.id, 'other@agency.example.jp', p.digest, fallback)), '宛先が変われば送らない');
  assert.deepEqual(await service.sendRequest(boss, slow.id, p.to, p.digest, fallback), { sent: true, to: 'web@agency.example.jp' });
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.subject, /Web サイトの直しのお願い/);
  const after = (await store.finding('t1', slow.id))!;
  assert.ok(after.requestSentAt);
  assert.equal(after.status, 'seen');
  assert.ok(audits.some((a) => a.action === 'web_review.request_send' && (a.detail as { toDomain: string }).toDomain === 'agency.example.jp'));
  const tool = WEB_REVIEW_TOOLS.find((t) => t.name === 'web_review.request_send')!;
  assert.equal(tool.risk, 'external-send');
  const ctx = { tenantId: 't1', userId: 'boss', webReview: { service, access: async () => ({ enabled: true }) } } as unknown as ToolContext;
  const prepared = await tool.prepare!({ findingId: slow.id, to: 'web@agency.example.jp' }, ctx);
  assert.ok(prepared.kind === 'ready' && /宛先: web@agency\.example\.jp/.test(prepared.shown ?? '') && prepared.audience === 'external');
});

test('書き方の傾向: 読まれた時間の長い上半分のコラムの、字数と見出しの数の真ん中の値を一文にする。3 本に満たなければ出さない（第32.18.5節）', async () => {
  const shapes: Record<string, { chars: number; headings: number }> = {
    a: { chars: 2380, headings: 5 }, b: { chars: 2620, headings: 4 }, c: { chars: 1200, headings: 3 }, d: { chars: 900, headings: 2 },
  };
  const urls = Object.keys(shapes).map((id) => ({ id, title: id, url: `https://www.alpha.example.jp/column/${id}/` }));
  const cols: WebReviewColumns = { published: async () => urls, shape: async (_t, id) => shapes[id] ?? null };
  const { service, store } = setup({ columns: cols });
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  const put = (id: string, views: number, read: number) => store.putPageMetrics('t1', { path: `/column/${id}/`, start: '2026-09-06', end: '2026-10-03', views, readSeconds: read, searchClicks: 0, searchImpressions: 0, queries: [] });
  await put('a', 100, 120);
  await put('b', 80, 95);
  assert.equal(await service.columnTendency('t1'), null, '3 本に満たない');
  await put('c', 50, 40);
  await put('d', 10, 300);
  assert.equal(await service.columnTendency('t1'), 'これまでのコラムのうち、じっくり読まれたものは 2,400 字前後・見出し 4 つ前後でした。長さと見出しの数の目安にしてください');
});

/** Google の答えのまね。`answer` が返したものを、その URL の答えにする。 */
function withFetch<T>(answer: (url: string, body: Record<string, unknown>) => { status?: number; body: unknown }, run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
    const r = answer(url, typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {});
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return run().finally(() => { globalThis.fetch = real; });
}

const disabledBody = (service: string | null) => ({ error: { status: 'PERMISSION_DENIED', message: 'has not been used in project before or it is disabled', details: [{ reason: 'SERVICE_DISABLED', ...(service ? { metadata: { service } } : {}) }] } });

test('足りない API: 3 つを 1 度ずつ確かめ、有効でないものだけを名前で返す。権限の無いだけのものは入れない（第34.22節）', async () => {
  const seen: string[] = [];
  const data = new GoogleWebData({ clientId: 'c', clientSecret: 's', refreshToken: 'r' }, undefined, { ok: (s) => seen.push(`ok:${s}`), disabled: (s) => seen.push(`ng:${s}`) });
  await withFetch((url) => {
    if (url.includes('analyticsadmin')) return { status: 403, body: disabledBody('analyticsadmin.googleapis.com') };
    if (url.includes('/webmasters/')) return { status: 403, body: disabledBody(null) };
    return { status: 403, body: { error: { status: 'PERMISSION_DENIED', message: 'no access' } } };
  }, async () => {
    assert.deepEqual((await data.disabledApis()).sort(), ['analyticsadmin.googleapis.com', 'searchconsole.googleapis.com']);
    await assert.rejects(data.properties(), /Google Analytics Admin API が有効になっていません/);
  });
  assert.ok(seen.includes('ng:searchconsole.googleapis.com'), '「有効になっていない API」に載せる');
  assert.ok(!seen.some((s) => s.includes('analyticsdata')));
});

test('13 か月の移り変わり: 月ごとの数は、その月だけを読んだ数と同じ。数字の無い月は 0 とせず、読み切れなければ付けない', async () => {
  const data = new MockWebData('www.alpha.example.jp');
  const target = { propertyId: 'properties/100001', siteUrl: 'sc-domain:alpha.example.jp' };
  const f = await monthFigures(data, '2026-09', target);
  const trend = (await monthTrend(data, '2026-09', target))!;
  assert.equal(trend.length, 13);
  assert.equal(trend[0]!.month, '2025-09');
  assert.deepEqual(trend[12], { month: '2026-09', users: f.analytics!.users.value, clicks: f.search!.clicks.value });
  assert.equal(trend[11]!.users, f.analytics!.users.previous);
  assert.equal(trend[0]!.users, f.analytics!.users.lastYear);

  const google = new GoogleWebData({ clientId: 'c', clientSecret: 's', refreshToken: 'r' });
  const rows = await withFetch((url) => (url.includes('/webmasters/')
    ? { body: { rows: [{ keys: ['2026-08-31'], clicks: 2, impressions: 9, ctr: 0.1, position: 4 }, { keys: ['2026-09-01'], clicks: 3, impressions: 9, ctr: 0.1, position: 4 }, { keys: ['2026-09-30'], clicks: 4, impressions: 9, ctr: 0.1, position: 4 }] } }
    : { body: { rows: [{ dimensionValues: [{ value: '202609' }], metricValues: [{ value: '120' }] }] } }), () => monthTrend(google, '2026-09', target));
  assert.deepEqual(rows!.slice(-2), [{ month: '2026-08', users: null, clicks: 2 }, { month: '2026-09', users: 120, clicks: 7 }]);
  assert.equal(rows![0]!.users, null);

  const down = await withFetch(() => ({ status: 500, body: {} }), () => monthTrend(new GoogleWebData({ clientId: 'c', clientSecret: 's', refreshToken: 'r' }), '2026-09', target));
  assert.equal(down, null, '通信の失敗では、欠けた図を残さない');
});

test('移り変わりは便りに付ける。前に届いた便りには見回りが後から足す', async () => {
  const { service, store } = setup();
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  await service.createMonthly('t1', '2026-09');
  const r = (await store.get('t1', '2026-09'))!;
  assert.equal(r.figures.trend?.length, 13);
  const { trend: _trend, ...old } = r.figures;
  await store.add('t1', { ...r, month: '2026-08', figures: { ...old, month: '2026-08' } });
  assert.deepEqual(await store.withoutTrend('t1'), ['2026-08']);
  assert.equal(await service.fillTrends('t1', OCT4), 1);
  assert.equal((await store.get('t1', '2026-08'))!.figures.trend?.at(-1)?.month, '2026-08');
  assert.equal((await store.get('t1', '2026-08'))!.summary, r.summary, '文は変えない');
  assert.equal(shiftMonth('2026-09', -12), '2025-09');
});

test('サイトにしたことの印: 外に出したものだけを日付の順に並べ、下書き・元に戻したもの・サイトに出していないお知らせは入れない', async () => {
  const at = (d: string) => `${d}T01:00:00.000Z`;
  const page = (title: string, result: string, wpStatus = 'publish') => ({ title, result, wpStatus });
  const events = webReviewEventsFrom({
    columns: { placed: async () => [
      { id: 'c1', title: '春の手入れ', wpPostId: '1', webUrl: 'https://www.alpha.example.jp/column/spring/', publishedAt: '2026-08-31T16:00:00.000Z' },
      { id: 'c2', title: '下書き', wpPostId: '2', webUrl: null, publishedAt: null },
    ] } as never,
    announcements: { list: async () => [
      { title: '夏の休み', status: 'ended', channels: ['web', 'line'], publishedAt: at('2026-08-01') },
      { title: 'LINE だけ', status: 'published', channels: ['line'], publishedAt: at('2026-08-02') },
      { title: '予約', status: 'scheduled', channels: ['web'], publishedAt: null },
    ] } as never,
    siteEdits: { list: async () => [
      { status: 'applied', revertOf: null, appliedAt: at('2026-08-10'), pages: [page('料金', 'applied'), page('料金', 'applied'), page('書きかけ', 'applied', 'draft'), page('失敗', 'failed')], actions: [] },
      { status: 'reverted', revertOf: null, appliedAt: at('2026-08-11'), pages: [page('戻した', 'applied')], actions: [] },
      { status: 'applied', revertOf: null, appliedAt: at('2025-01-01'), pages: [page('期間の外', 'applied')], actions: [] },
    ] } as never,
  });
  assert.deepEqual(await events('t1', '2025-09-01', '2026-09-30'), [
    { date: '2026-08-01', kind: 'announcement', title: '夏の休み' },
    { date: '2026-08-10', kind: 'siteUpdate', title: '料金' },
    { date: '2026-09-01', kind: 'column', title: '春の手入れ' },
  ]);
});

test('今すぐチェック: 終わるまでチェック中とし、読めなければ頼みを取り下げて終える（ずっとチェック中にしない）', async () => {
  const { service, settings, creds } = setup();
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  await service.tick(OCT4);
  const checkedAt = settings().webReview.checkedAt;
  await service.requestCheck(boss);
  assert.equal(service.checking(settings().webReview), true);
  assert.equal(service.checking(settings().webReview, new Date(Date.now() + 16 * 60_000)), false, '長くかかりすぎたら、できなかったものとする');
  creds.clear();
  (service as unknown as { deps: { data: { sourceFor: () => string } } }).deps.data.sourceFor = () => 'google';
  assert.equal((await service.tick(OCT4)).checked, 0);
  assert.equal(settings().webReview.checkRequestedAt, null);
  assert.equal(settings().webReview.checkedAt, checkedAt, '前のチェックの日時は変えない');
});

test('登録の状態: 会社情報の URL と正式な URL が違っても、正式なほうで確かめる。Google がまだ知らないページは、不具合と言わず 1 件にまとめる', async () => {
  const known = { verdict: 'PASS', coverage: '送信して登録されました', robots: 'ALLOWED', fetch: 'SUCCESSFUL' };
  const unknown = { verdict: 'NEUTRAL', coverage: 'URL が Google に認識されていません', robots: 'ROBOTS_TXT_STATE_UNSPECIFIED', fetch: 'PAGE_FETCH_STATE_UNSPECIFIED', indexing: 'INDEXING_STATE_UNSPECIFIED', canonical: '' };
  const paths = ['/', '/cases/', '/agents/', '/gone/', '/members/'];
  const asked: string[] = [];
  const site = (registered: string[]) => Object.assign(new MockWebData('www.alpha.example.jp'), {
    report: async (_p: string, q: { dimensions?: string[] }) => (q.dimensions?.[1] === 'pageTitle' ? paths.map((p) => ({ dims: [p, `題名 ${p}`], values: [50] })) : []),
    search: async () => [],
    pageSpeed: async () => ({ score: 90, opportunities: [] }),
    inspect: async (_s: string, url: string) => {
      asked.push(url);
      const u = new URL(url);
      // `www` 付きは、トップだけを「代替ページ」として知っている
      if (u.hostname.startsWith('www.')) return u.pathname === '/' ? { verdict: 'NEUTRAL', coverage: '代替ページ（適切な canonical タグあり）', robots: 'ALLOWED', fetch: 'SUCCESSFUL', canonical: 'https://alpha.example.jp/' } : unknown;
      if (u.pathname === '/gone/') return { verdict: 'FAIL', coverage: '見つかりませんでした（404）', robots: 'ALLOWED', fetch: 'NOT_FOUND' };
      if (u.pathname === '/members/') return { verdict: 'NEUTRAL', coverage: 'noindex タグによって除外されました', robots: 'ALLOWED', fetch: 'SUCCESSFUL', indexing: 'BLOCKED_BY_META_TAG' };
      return registered.includes(u.pathname) ? known : unknown;
    },
  });
  const target = { propertyId: 'properties/1', siteUrl: 'sc-domain:alpha.example.jp', origin: 'https://www.alpha.example.jp', companyNames: [], columns: [] };
  const all = await findIssues(site(['/', '/cases/', '/agents/']), target, 'アルファ', OCT4);
  assert.deepEqual(all.findings.map((f) => f.target), ['/gone/', '/members/'], '正式な URL で登録されていれば出さない');
  assert.ok(asked.slice(1).every((u) => u.startsWith('https://alpha.example.jp/')));
  assert.match(all.findings[0]!.advice, /ページが見つかりません（404）/);
  assert.match(all.findings[1]!.advice, /noindex/);

  const some = await findIssues(site(['/']), target, 'アルファ', OCT4);
  const f = some.findings.find((x) => x.target === 'サイトマップ')!;
  assert.match(f.title, /2 つ/);
  assert.match(f.advice, /ページの不具合ではありません/);
  assert.doesNotMatch(f.advice, /読めませんでした|エラー/);
  assert.match(f.requestDraft!.body, /https:\/\/alpha\.example\.jp\/cases\//);
});

test('直すべき所: 確かめ直して当てはまらなくなったものは一覧から外す。人が決めたものと、確かめられなかったものは残す', async () => {
  const { service, store } = setup();
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  const old = (kind: 'notIndexed' | 'slowMobile', target: string) => store.putFinding('t1', { kind, target, title: target, figures: {}, advice: '', requestDraft: null, columnId: null }, OCT4);
  await old('notIndexed', '/');
  await old('notIndexed', '/not-checked/');
  await old('slowMobile', '/');
  const slow = (await service.findings('t1')).find((f) => f.kind === 'slowMobile')!;
  await service.setFindingStatus({ tenantId: 't1', userId: 'u1' }, slow.id, 'dismissed');
  await service.checkFindings('t1', OCT4);
  const now = await store.findings('t1');
  assert.ok(!now.some((f) => f.kind === 'notIndexed' && f.target === '/'));
  assert.ok(now.some((f) => f.target === '/not-checked/'));
  assert.equal((await store.finding('t1', slow.id))!.status, 'dismissed');
});

test('記録が無いだけの月: 取得の失敗と分け、つながっていることと、いつから記録があるかを伝える。権限や API のわけは、そのまま出す（第34.22節）', async () => {
  const target = { propertyId: 'properties/100001', siteUrl: 'sc-domain:alpha.example.jp' };
  const withSearch = (search: MockWebData['search']) => Object.assign(new MockWebData('www.alpha.example.jp'), { search });
  const row = (day: string) => ({ keys: [day], clicks: 1, impressions: 5, ctr: 0.2, position: 9 });
  const late = await monthFigures(withSearch(async (_s, q) => (q.dimensions?.[0] === 'date' ? [row('2026-10-15'), row('2026-10-12')] : [])), '2026-09', target);
  assert.equal(late.search, null);
  assert.deepEqual(late.missing, []);
  assert.equal(late.noRecord?.search, 'Search Console: つながっていますが、9 月の記録はありません。記録は 10 月 12 日から始まっています。');
  assert.match(plainWebReport(late).concern, /記録は 10 月 12 日から/);
  const none = await monthFigures(withSearch(async () => []), '2026-09', target);
  assert.match(none.noRecord!.search!, /登録したばかりなら、数日たつと出はじめます/);
  const denied = await monthFigures(withSearch(async () => { throw new WebDataError('このプロパティかサイトを見る権限がありません', 'denied'); }), '2026-09', target);
  assert.equal(denied.noRecord, undefined);
  assert.match(denied.missing[0]!, /見る権限がありません/);
});

test('取れなかった数字のある便り: 見回りが読み直して作り直す（知らせは増やさない）', async () => {
  const { service, store, notes } = setup();
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  await service.createMonthly('t1', '2026-09');
  const r = (await store.get('t1', '2026-09'))!;
  const { trend: _t, ...old } = r.figures;
  await store.replace('t1', { ...r, concern: '前の文', figures: { ...old, search: null, missing: ['Search Console: 読めませんでした'] } });
  const before = notes.length;
  assert.equal(await service.fillTrends('t1', OCT4), 1);
  const again = (await store.get('t1', '2026-09'))!;
  assert.ok(again.figures.search && again.figures.trend?.length === 13);
  assert.deepEqual(again.figures.missing, []);
  assert.notEqual(again.concern, '前の文');
  assert.equal(notes.length, before);
});

test('数字が何も読めない月: 便りを作れなかった知らせは、月に 1 回だけ', async () => {
  const { service, notes, creds } = setup();
  await service.connect(boss, { email: 'boss@alpha.example.jp', refreshToken: null });
  const fail = async () => { throw new WebDataError('読めません', 'failed'); };
  (service as unknown as { open: unknown }).open = async () => Object.assign(new MockWebData('www.alpha.example.jp'), { report: fail, search: fail });
  assert.ok(creds);
  for (let i = 0; i < 3; i += 1) assert.equal(await service.createMonthly('t1', '2026-09'), null);
  assert.equal(notes.filter((n) => /作れませんでした/.test(n.title)).length, 1);
});
