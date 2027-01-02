/**
 * @file Gmail のラベルの手がかりと、ブリーフのカテゴリー（仕様書 第9.5.1.1.4節、ADR-0235）の単体テスト。
 *
 * 本人が作ったラベルだけを読むこと、推論への渡し方、読めないときに振り分けが止まらないこと、ブリーフの分け方・順・数を確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS } from '@m2office/shared';
import {
  MailLabels, MailWatch, MemoryMailStore, MockWorkspaceConnector, StubLlmProvider, arrivalRule, classifyInbound, classifySent, cleanCategoryName, collectLinks, groupMailBrief, labelRule, mailBrief, newCategory, placeByArrival, proposeCategories, withoutLabelPath,
  type LlmProvider, type MailHead, type MailThreadRow, type Repository, type ToolContext,
} from '../src/index.js';
import { userLabels } from '../src/connectors/google/labels.js';

const o = { tenantId: 't-labels', userId: 'u-labels' };
const NOW = new Date('2027-01-05T01:00:00Z');

const row = (threadId: string, over: Partial<MailThreadRow> = {}): MailThreadRow => ({
  threadId, group: 'reply', state: 'open', doneReason: null, doneAt: null, lastMessageId: threadId, replyToId: threadId, from: '佐藤 <sato@example.com>', subject: `件名 ${threadId}`,
  summary: '一言', dueText: '', dueDate: null, lastAt: '2027-01-04T00:00:00Z', sentAt: null, sentTo: '', recipients: { to: [], cc: [] }, draftState: 'none', draft: '', categoryId: null,
  outgoing: null, sendRunId: null, arrivedTo: '', inquirySeen: '', ...over,
} as unknown as MailThreadRow);

test('ラベル: 本人が作ったものだけを選ぶ。種類を返さないつなぎでは、ID の形で見分ける', () => {
  const rest = userLabels([{ id: 'INBOX', name: 'INBOX', type: 'system' }, { id: 'Label_1', name: '新店舗', type: 'user' }, { id: 'Label_2', type: 'user' }]);
  assert.deepEqual([...rest], [['Label_1', '新店舗']]);
  assert.deepEqual([...userLabels([{ id: 'CATEGORY_PROMOTIONS', name: 'プロモーション' }, { id: 'Label_9', name: '採用' }])], [['Label_9', '採用']]);
});

test('ラベル: 一覧は 6 時間使い回す。読めなければ空を返し、1 時間おいてから試す', async () => {
  let calls = 0;
  let fail = false;
  const labels = new MailLabels({ labelNames: async () => { calls += 1; if (fail) throw new Error('読めない'); return new Map([['Label_1', '新店舗']]); } });
  const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
  const heads = [{ labels: ['INBOX', 'Label_1'] }, { labels: ['Label_1', 'Label_7'] }];
  assert.deepEqual((await labels.reader(o, at(0)))(heads), ['新店舗']);
  await labels.reader(o, at(5));
  assert.equal(calls, 1);
  await labels.reader({ ...o, userId: 'u-other' }, at(5));
  assert.equal(calls, 2, '人ごとに読む');
  fail = true;
  assert.deepEqual((await labels.reader(o, at(7)))(heads), []);
  await labels.reader(o, at(7.5));
  assert.equal(calls, 3);
  fail = false;
  assert.deepEqual((await labels.reader(o, at(8.1)))(heads), ['新店舗']);
  assert.deepEqual((await new MailLabels({}).reader(o, NOW))(heads), [], 'ラベルを読めない接続口');
});

test('ラベル: 付いているメールだけに添えて推論に渡す。一覧を読めなくても、振り分けは続ける', async () => {
  assert.equal(labelRule([{}, { labels: [] }]), '');
  const user = { id: o.userId, tenantId: o.tenantId, email: 'me@example.co.jp', displayName: '田中', status: 'active', roles: ['member'] };
  const repo = {
    findUserById: async () => user, listUsers: async () => [user], getUserSettings: async () => DEFAULT_USER_SETTINGS, getTenantSettings: async () => DEFAULT_TENANT_SETTINGS,
    getGoogleConnection: async () => null, createNotification: async () => undefined, getRun: async () => null, listRunApprovals: async () => [],
  } as unknown as Repository;
  const run = async (labelNames: () => Promise<Map<string, string>>) => {
    const head = (threadId: string, labels: string[]): MailHead => ({
      id: threadId, threadId, from: '客 <guest@customer.example>', to: ['me@example.co.jp'], cc: [], subject: `見積のお願い ${threadId}`, snippet: 'ご返信ください',
      receivedAt: new Date().toISOString(), labels: ['INBOX', ...labels], bulk: false, listId: '',
    });
    const heads: Record<string, MailHead[]> = { a: [head('a', ['Label_1'])], b: [head('b', [])] };
    const asked: string[] = [];
    const stub = new StubLlmProvider();
    const llm = { name: 'stub', complete: async (r: Parameters<LlmProvider['complete']>[0]) => { asked.push(JSON.stringify(r.messages)); return stub.complete(r); } } as unknown as LlmProvider;
    const store = new MemoryMailStore();
    const mail = {
      ...new MockWorkspaceConnector().mail, labelNames, historyStart: async () => '1', historySince: async () => ({ historyId: '2', threadIds: [] }),
      threadIdsOf: async (_p: unknown, q: string) => (q.includes('in:sent') ? [] : Object.keys(heads)), threadHeads: async (_p: unknown, id: string) => heads[id] ?? [], thread: async () => [],
    };
    await new MailWatch({ store, repo, mail, llmFor: async () => llm, isMock: () => true }).runFor(o, new Date(), true);
    return { asked: asked.find((x) => x.includes('見積のお願い a') && x.includes('group')) ?? '', open: await store.openThreads(o) };
  };
  const ok = await run(async () => new Map([['Label_1', '取引先/アルファ商事']]));
  assert.equal(ok.asked.split('取引先/アルファ商事').length - 1, 1, '付いている 1 通だけに添える');
  assert.match(ok.asked, /本人が Gmail で付けたラベル/);
  const ng = await run(async () => { throw new Error('読めない'); });
  assert.equal(ng.open.length, 2);
  assert.doesNotMatch(ng.asked, /本人が Gmail で付けたラベル/);
});

test('宛先の用途とカテゴリーの重さは、プログラムが決める（続いているまとまり・前のカテゴリー・本人のラベル・用途の順）', async () => {
  assert.match(arrivalRule([{ to: 'info@x.example' }]), /purpose に書く/);
  assert.equal(arrivalRule([{}]), '');
  const at = { to: 'info@x.example' };
  const place = (category: string, mail: Parameters<typeof placeByArrival>[1], known: string[] = [], purpose = '問い合わせ') => placeByArrival({ category, note: '説明', purpose }, mail, known).category;
  assert.equal(place('', at), '問い合わせ', '続いているまとまりが無ければ、用途');
  assert.equal(place('店の見学', at), '問い合わせ', '話題ごとの新しい名前より、用途を先にする');
  assert.equal(place('新店舗', at, ['新店舗']), '新店舗', 'いまのカテゴリーが先');
  assert.equal(place('展示会', { ...at, labels: ['展示会'] }), '展示会', '本人のラベルが先');
  assert.equal(place('アルファ商事', { ...at, labels: ['取引先/アルファ商事'] }), 'アルファ商事');
  assert.equal(place('', { ...at, prev: '新店舗' }), '', '空は、前のカテゴリーのまま');
  assert.equal(place('-', { ...at, prev: '新店舗' }), '問い合わせ', '前のカテゴリーを外すなら、用途');
  assert.equal(place('店の見学', {}), '店の見学', '宛先が無ければ変えない');
  assert.equal(place('店の見学', at, [], ''), '店の見学', '用途が分からなければ変えない');
  const says = { name: 'stub', complete: async () => ({ text: JSON.stringify({ items: [{ i: 0, group: 'reply', summary: '', category: '店の見学', purpose: '問い合わせ' }, { i: 1, group: 'promo', summary: '', category: '', purpose: '問い合わせ' }] }), tokensUsed: 0 }) } as unknown as LlmProvider;
  const mail = { from: '客 <guest@x.example>', subject: '見学', head: '', ...at };
  assert.deepEqual((await classifyInbound(says, '2027-01-05', [mail, mail])).verdicts.map((v) => v.category), ['問い合わせ', ''], '宣伝には付けない');
  const notice = (category: string, known: string[]) => classifyInbound({ name: 'stub', complete: async () => ({ text: JSON.stringify({ items: [{ i: 0, group: 'promo', category, note: '説明', purpose: '問い合わせ' }] }), tokensUsed: 0 }) } as unknown as LlmProvider, '2027-01-05', [mail], '', known).then((r) => [r.verdicts[0]!.category, r.verdicts[0]!.note]);
  assert.deepEqual(await notice('新店舗', ['新店舗']), ['新店舗', ''], 'お知らせも、もうあるカテゴリーに合えば付ける');
  assert.deepEqual(await notice('冬の売り出し', ['新店舗']), ['', ''], 'お知らせのために、新しい名前は作らない');
});

test('ラベル: 推論が入れ子の名前をそのまま書いても、カテゴリーは終わりの名前だけにする', async () => {
  const path = '取引先/アルファ商事';
  assert.deepEqual([withoutLabelPath(path, [path]), withoutLabelPath('営業/広報', [path]), withoutLabelPath('新店舗', ['新店舗']), withoutLabelPath('', [path]), withoutLabelPath(path, undefined)],
    ['アルファ商事', '営業/広報', '新店舗', '', path], 'ラベルを写したものだけを直す');
  const long = '関東地方と近畿地方と東海地方の取引先/アルファ商事';
  assert.notEqual(cleanCategoryName(long), long);
  assert.equal(withoutLabelPath(cleanCategoryName(long), [long]), 'アルファ商事', '長さで切れた名前でも見分ける');
  const says = (text: string) => ({ name: 'stub', complete: async () => ({ text, tokensUsed: 0 }) }) as unknown as LlmProvider;
  const mail = { from: '森 <mori@alpha.example>', subject: '納品の日程', head: '', labels: [path] };
  assert.equal((await classifyInbound(says(JSON.stringify({ items: [{ i: 0, group: 'reply', summary: '', category: path }] })), '2027-01-05', [mail])).verdicts[0]!.category, 'アルファ商事');
  assert.equal((await classifySent(says(JSON.stringify({ items: [{ i: 0, waiting: true, category: path }] })), '2027-01-05', [mail]))[0]!.category, 'アルファ商事');
  assert.deepEqual((await proposeCategories(says(JSON.stringify({ categories: [{ name: path, note: '' }, { name: 'アルファ商事', note: '' }] })), [mail])).categories.map((c) => c.name), ['アルファ商事']);
});

test('ブリーフ: 期限の近いカテゴリーから並べ、「そのほか」は最後。1 つ 3 通・全部で 8 通まで。残りは数と行き先で伝える', () => {
  const cats = ['店', '採用', '展示会', '講習'].map((name, i) => ({ id: `mc-${i}`, name }));
  const many = (n: number, categoryId: string | null, over: Partial<MailThreadRow> = {}) => Array.from({ length: n }, (_, i) => row(`${categoryId}-${i}`, { categoryId, ...over }));
  const threads = [
    ...many(2, null, { dueDate: '2027-01-05' }), ...many(5, 'mc-0', { dueDate: '2027-01-09' }), ...many(1, 'mc-1', { dueDate: '2027-01-06', dueText: '明日まで' }),
    ...many(3, 'mc-2'), ...many(1, 'mc-hidden'), ...many(2, 'mc-3', { group: 'waiting', sentAt: '2026-12-20T00:00:00Z' }),
  ];
  const got = groupMailBrief(threads, cats, [{ mailCategoryId: 'mc-0', nextStep: '床材を決める', dueOn: '2027-01-09' }, { mailCategoryId: 'mc-1', nextStep: '', dueOn: null }])!;
  assert.deepEqual(got.groups.map((g) => [g.category, g.count, g.items.length, g.more]), [['採用', 1, 1, 0], ['店', 5, 3, 2], ['展示会', 3, 3, 0], ['講習', 2, 1, 1]]);
  assert.equal(got.rest, 3, '載せられなかった「そのほか」（並べていないカテゴリーのものを含む）');
  assert.deepEqual([got.groups[1]!.next, got.groups[0]!.next], [{ text: '床材を決める', dueOn: '2027-01-09' }, null]);
  assert.deepEqual([got.groups[3]!.items[0]!.label, got.groups[3]!.items[0]!.sentAt], ['返事待ち', '2026-12-20T00:00:00Z']);
  assert.ok(collectLinks(got).has('/mail/category/mc-0'), '行き先は、リンクとして使える形にする');
});

test('ブリーフ: 3 通までか、まとまりが 1 つだけなら分けない', () => {
  const cats = [{ id: 'mc-0', name: '店' }];
  assert.equal(groupMailBrief([row('1', { categoryId: 'mc-0' }), row('2'), row('3')], cats), null);
  assert.equal(groupMailBrief(['1', '2', '3', '4'].map((id) => row(id, { categoryId: 'mc-0' })), cats), null);
  assert.equal(groupMailBrief(['1', '2', '3', '4'].map((id) => row(id)), cats), null);
  assert.equal(groupMailBrief([row('1', { categoryId: 'mc-0' }), ...['2', '3', '4'].map((id) => row(id))], cats)?.groups.at(-1)?.category, 'そのほか');
});

test('mail.brief: 分けるときは groups、分けないときはラベルごと。返事待ちは長いものだけを数える', async () => {
  const store = new MemoryMailStore();
  await store.saveWatch(o, { historyId: '1', startedAt: null, checkedAt: new Date().toISOString(), error: null, prefs: {} });
  const cat = { ...newCategory('新店舗', '', new Date().toISOString()), seen: 3 };
  await store.saveCategory(o, cat);
  const ctx = { ...o, repo: { getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, listCaseNotes: async () => [{ mailCategoryId: cat.id, nextStep: '床材を決める', dueOn: null }] }, mail: { store } } as unknown as ToolContext;
  const long = new Date(Date.now() - 20 * 86_400_000).toISOString();
  await store.saveThread(o, row('1', { categoryId: cat.id }));
  await store.saveThread(o, row('2', { group: 'action' }));
  await store.saveThread(o, row('3', { group: 'waiting', sentAt: new Date().toISOString() }));
  await store.saveThread(o, row('4', { group: 'read' }));
  const flat = await mailBrief.invoke({}, ctx) as Record<string, unknown>;
  assert.deepEqual([flat['replyCount'], flat['actionCount'], flat['longWaitingCount'], 'groups' in flat], [1, 1, 0, false]);
  assert.equal((flat['reply'] as unknown[]).length, 1);
  await store.saveThread(o, row('5', { group: 'waiting', sentAt: long, categoryId: cat.id }));
  await store.saveThread(o, row('6', { categoryId: cat.id }));
  const grouped = await mailBrief.invoke({}, ctx) as { groups: { category: string; count: number; next: unknown }[]; reply?: unknown };
  assert.deepEqual(grouped.groups.map((g) => [g.category, g.count, g.next]), [['新店舗', 3, { text: '床材を決める', dueOn: null }], ['そのほか', 1, null]]);
  assert.equal(grouped.reply, undefined);
});
