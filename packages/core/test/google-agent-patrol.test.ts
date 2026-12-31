/**
 * @file MCP に切り替えた会社の見回りの確かめ（仕様書 第14.3.6.7節・第14.3.6.8節、ADR-0199）。
 *
 * 見張ること: 間隔が人数で決まり、上限に収まる・量が多い日は空ける・REST の会社は今までどおり・
 * 読めなかったことを読めたように見せない・問いを人に溜めない・知らせは 1 度だけ。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MailThreadRow } from '../src/index.js';
import {
  GoogleAgentRoutes, GoogleMcpConnector, GooglePatrol, MailService, MailWatch, MemoryMailStore, StubLlmProvider, calendarPace, mailPace,
  type Repository, type StoredGoogleGrant,
} from '../src/index.js';
import { fakeGoogle, ok, question, type FakeReply, type SeenCall } from './google-agent-fake.js';

const LIMITS = { daily: 5000, reserve: 1000 };
const O = { tenantId: 't', userId: 'u' };
const jst = (s: string) => new Date(`2027-01-${s}:00+09:00`);

/** つなぎ・見回り・メールの置き場を組み立てる。`people` 人が、AI のための許可をしている。 */
async function setup(reply: (c: SeenCall, n: number) => FakeReply, opts: { people?: number; state?: 'rest' | 'mcp' } = {}) {
  const clock = { now: jst('20T10:00') };
  const g = fakeGoogle(reply, { now: () => clock.now.getTime() });
  const users = Array.from({ length: opts.people ?? 1 }, (_, i) => ({
    id: i ? `u${i}` : 'u', tenantId: 't', email: `u${i || ''}@x.example`, displayName: '人', status: 'active', roles: i === 1 ? ['admin'] : ['member'],
  }));
  for (const u of users) {
    await g.store.saveGrant({ tenantId: 't', userId: u.id, refreshTokenEnc: 'e', googleEmail: u.email, scopes: ['gmail.readonly', 'calendar'], connectedAt: '', checkedAt: '' } as StoredGoogleGrant);
  }
  await g.store.saveLink({ tenantId: 't', state: opts.state ?? 'mcp', checks: {}, checkedAt: null, switchedBy: null, switchedAt: null });
  const notices: { userId: string; title: string }[] = [];
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => ({ company: {} }), getUserSettings: async () => ({ secretary: { proactivity: 'normal' } }),
    getGoogleConnection: async () => ({ scopes: ['gmail.readonly'] }), listGoogleConnections: async () => [{ userId: 'rest', scopes: [] }],
    createNotification: async (n: { userId: string; title: string }) => { notices.push(n); }, getRun: async () => null, listRunApprovals: async () => [], getTenantCredential: async () => null,
  } as unknown as Repository;
  const routes = new GoogleAgentRoutes({ store: g.store, deployment: 'cloud', now: () => clock.now.getTime() });
  const patrol = new GooglePatrol({ routes, store: g.store, meter: g.meter, repo, now: () => clock.now.getTime() });
  const store = new MemoryMailStore();
  const mail = new GoogleMcpConnector(g.client, async () => 'x.example').mail;
  const watch = new MailWatch({ store, repo, mail, llmFor: async () => new StubLlmProvider(), isMock: () => false, patrol });
  const service = new MailService({ store, repo, mail, watch, llmFor: async () => null, now: () => clock.now });
  return { ...g, clock, patrol, repo, notices, store, mail, watch, service };
}

test('メールの整理の間隔は、人数で決まる。どの人数でも、人の頼みごとに残す分には手を付けない', () => {
  const of = (n: number) => { const p = mailPace(n, LIMITS); return `${p.minutes}${p.daytime ? '昼' : ''}`; };
  assert.deepEqual([1, 4, 5, 7, 8, 14, 15, 25].map(of), ['15', '15', '15昼', '15昼', '30昼', '30昼', '60昼', '60昼']);
  for (const n of [1, 4, 5, 7, 8, 14, 15, 25, 26, 40, 60, 80]) {
    const p = mailPace(n, LIMITS);
    assert.ok(n * (Math.floor((p.daytime ? 720 : 1440) / p.minutes) * 10 + 40) <= 4000, `${n} 人`);
  }
  assert.ok(mailPace(26, LIMITS).minutes > 60);
  assert.deepEqual(mailPace(500, LIMITS), { minutes: 720, daytime: true }, '多くても、日に 1 度は見る');
  assert.deepEqual(mailPace(26, { daily: 50_000, reserve: 1000 }), { minutes: 15, daytime: false }, '上限が増えれば、間隔も戻る');
  assert.deepEqual([calendarPace(1, LIMITS).minutes, calendarPace(20, LIMITS).minutes, calendarPace(100, LIMITS).minutes], [10, 17, 30]);
});

test('見る番: 昼だけ見る・80% で空ける・94% で止める。REST の会社は、今までの間隔に任せる', async () => {
  const s = await setup(() => ok({}), { people: 8 });
  const due = (last: string | null, now: string) => { s.clock.now = jst(now); return s.patrol.due(O, 'mail', last ? jst(last).getTime() : null, jst(now)); };
  assert.equal(await due(null, '20T10:00'), true);
  assert.equal(await due('20T10:00', '20T10:20'), false);
  assert.equal(await due('20T10:00', '20T10:30'), true);
  assert.equal(await due('20T19:50', '20T20:30'), false, '夜は見ない');
  assert.equal(await due('20T19:50', '21T08:00'), true);
  await s.store.watch(O);
  const day = '2027-01-20';
  const add = (units: number) => s.patrol['deps'].store.addUsage('t', { day, product: 'gmail', units });
  await add(4000);
  assert.equal(await due('21T17:30', '21T18:00'), true, '太平洋時間の次の日は、数え直す');
  assert.equal(await due('21T10:00', '21T10:30'), false);
  assert.equal(await due('21T10:00', '21T11:00'), true, '80% を超えたら 60 分');
  assert.equal(await s.patrol.turn(O, 'light', 'x', jst('21T11:00')), false, '急がないものは止める');
  await add(700);
  assert.equal(await due('21T08:00', '21T12:00'), false, '94% で止める');
  assert.equal(await s.patrol.mailStale('t', jst('21T08:00').toISOString(), jst('21T12:00')), false, '止めている間を、故障のように見せない');
  assert.notEqual(await s.patrol.due(O, 'calendar', null, jst('21T12:00')), false, '製品ごとに数える');

  const r = await setup(() => ok({}), { state: 'rest' });
  assert.equal(await r.patrol.due(O, 'mail', null, jst('20T02:00')), null);
  assert.equal(await r.patrol.turn(O, 'light', 'x', jst('20T02:00')) && await r.patrol.turn(O, 'light', 'x', jst('20T02:00')), true);
  assert.deepEqual(await r.patrol.connections('t'), [{ userId: 'rest', scopes: [] }]);
  assert.equal(await r.patrol.mailStale('t', null, jst('20T02:00')), null);
});

test('見回りが止まっているとみなすのは、間隔の 2 倍を過ぎたとき。昼だけの会社は、朝の始まりから数える', async () => {
  const s = await setup(() => ok({}), { people: 8 });
  const stale = (last: string, now: string) => { s.clock.now = jst(now); return s.patrol.mailStale('t', jst(last).toISOString(), jst(now)); };
  assert.deepEqual([await stale('20T10:00', '20T10:50'), await stale('20T10:00', '20T11:10')], [false, true]);
  assert.deepEqual([await stale('20T19:50', '21T03:00'), await stale('20T19:50', '21T08:30'), await stale('20T19:50', '21T09:10')], [false, false, true]);
});

const NOW = () => new Date();
const msg = (id: string, over: Record<string, unknown> = {}) => ({
  id, subject: 'お見積りのご依頼', sender: 'c@out.example', toRecipients: ['u@x.example'], snippet: '見積をご教示ください', date: NOW().toISOString(), labelIds: ['INBOX'], ...over,
});

test('ラベルの名前は、本人が作ったものだけを読む（第9.5.1.1.4節）', async () => {
  const s = await setup((c) => (c.tool === 'list_labels' ? ok({ labels: [{ labelId: 'INBOX', name: 'INBOX' }, { labelId: 'Label_1', name: '新店舗' }] }) : ok({})));
  assert.deepEqual([...await s.mail.labelNames!(O)], [['Label_1', '新店舗']]);
  const empty = await setup(() => ok({}));
  assert.equal((await empty.mail.labelNames!(O)).size, 0);
});

test('前回からの分は検索 1 回で済み、見出しも読み直さない。長いスレッドだけ取り直す', async () => {
  let threads: unknown[] = [];
  const s = await setup((c) => (c.tool === 'search_threads' ? ok({ threads }) : ok({ id: c.args['threadId'] as string, messages: [msg('m9')] })));
  const start = await s.mail.historyStart!(O);
  threads = [
    { id: 'a', messageCount: 1, messages: [msg('m1')] },
    { id: 'long', messageCount: 9, messages: [msg('m2', { date: '2026-01-01T00:00:00Z' })] },
    { id: 'b', messageCount: 1, messages: [msg('m3')] },
    { id: 'old', messageCount: 1, messages: [msg('m4', { date: '2026-01-01T00:00:00Z' })] },
  ];
  const r = await s.mail.historySince!(O, start);
  assert.deepEqual(r?.threadIds, ['a', 'long', 'b'], '前に見た分は返さない。新しいものより前に並ぶ長いスレッドは、変わったとみなす');
  assert.deepEqual([...r!.heads!.keys()], ['a', 'b']);
  assert.equal(s.calls.length, 1);
  assert.match(String(s.calls[0]!.args['query']), /in:sent.*after:\d{4}\/\d{2}\/\d{2}/);
  threads = [threads[1], threads[3]];
  assert.deepEqual((await s.mail.historySince!(O, start))?.threadIds, ['long'], '長いスレッドに 1 通だけ届いたときも、見落とさない');
  s.calls.length = 1;
  assert.equal(await s.mail.historySince!(O, '12345'), null, 'REST の履歴の番号からは続けられないので、直近を見直す');
  assert.equal(await s.mail.historySince!(O, `t${Date.now() - 8 * 86_400_000}`), null);
  assert.equal((await s.mail.threadHeads!(O, 'long'))[0]!.id, 'm9');
  assert.equal(s.calls.at(-1)!.args['messageFormat'], 'MINIMAL');
});

/** 1 度見終わった人にする。 */
const watched = (s: Awaited<ReturnType<typeof setup>>, minutesAgo = 60) => s.store.saveWatch(O, {
  historyId: `t${Date.now() - minutesAgo * 60_000}`, startedAt: NOW().toISOString(), checkedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), error: null, prefs: {},
});
const row = (threadId: string): MailThreadRow => ({
  threadId, group: 'reply', state: 'open', doneReason: null, doneAt: null, lastMessageId: 'old', replyToId: 'old', from: 'c@out.example', subject: '件名', summary: '', dueText: '', dueDate: null,
  lastAt: NOW().toISOString(), sentAt: null, sentTo: '', recipients: { to: [], cc: [] }, draftState: 'none', draft: '', categoryId: null, outgoing: null, sendRunId: null,
} as unknown as MailThreadRow);

test('メールの整理: 届いたメールを並べ、アーカイブしたものは午前と午後に 1 度ずつ確かめて片付ける', async () => {
  const s = await setup((c) => (c.tool === 'search_threads' ? ok({ threads: [{ id: 'a', messageCount: 1, messages: [msg('m1')] }] })
    : ok({ id: c.args['threadId'] as string, messages: [msg('old', { labelIds: [] })] })));
  await watched(s, 13 * 60);
  await s.store.saveThread(O, row('gone'));
  await s.watch.runFor(O, NOW(), true);
  assert.equal((await s.store.thread(O, 'a'))?.state, 'open');
  assert.equal((await s.store.thread(O, 'gone'))?.doneReason, 'archived');
  await s.store.saveThread(O, row('gone'));
  const n = s.calls.filter((c) => c.args['threadId'] === 'gone').length;
  await s.watch.runFor(O, new Date(Date.now() + 60_000), true);
  const crossed = Math.floor((Date.now() + 9 * 3_600_000) / 43_200_000) !== Math.floor((Date.now() + 60_000 + 9 * 3_600_000) / 43_200_000);
  if (!crossed) assert.equal(s.calls.filter((c) => c.args['threadId'] === 'gone').length, n, '同じ半日のうちは、確かめ直さない');
});

test('Google の確かめで読めないとき: 止めて、続きを残し、問いを溜めない。本人と管理者に 1 度だけ知らせ、画面にも出す', async () => {
  let ask = true;
  const s = await setup((c) => (ask ? question() : c.tool === 'search_threads' ? ok({ threads: [] }) : ok({})), { people: 2 });
  s.clock.now = NOW();
  await watched(s);
  const before = (await s.store.watch(O))!.historyId;
  await s.watch.runFor(O, NOW(), true);
  await s.watch.runFor(O, NOW(), true);
  assert.equal((await s.store.watch(O))!.historyId, before, '読めなかった分を、見たことにしない');
  assert.deepEqual(s.notices.map((n) => n.userId).sort(), ['u', 'u1']);
  assert.equal((await s.service.watchState(O)).state, 'error');
  assert.equal(await s.patrol.due(O, 'mail', null, NOW()), false, 'しばらくは試さない');
  assert.equal((await s.patrol['deps'].store.openQuestions('t', 'u')).length, 0);
  ask = false;
  await s.watch.runFor(O, NOW(), true);
  assert.equal((await s.service.watchState(O)).state, 'ready');
  ask = true;
  await s.watch.runFor(O, NOW(), true);
  assert.equal(s.notices.length, 4, '直った後にまた読めなくなれば、もう一度知らせる');
});

test('Google が省いたメールは、その日のうちは画面と秘書の答えに出す', async () => {
  let omit = true;
  const s = await setup(() => ok({ threads: [], ...(omit ? { omittedContent: { omittedReasonCounts: [{ reason: 'CONFIDENTIAL', omittedCount: 2 }] } } : {}) }));
  await watched(s, 5);
  const at = NOW();
  await s.watch.runFor(O, at, true);
  const first = await s.service.watchState(O);
  assert.equal(first.state, 'ready');
  assert.match(first.note ?? '', /2 件/);
  omit = false;
  await s.watch.runFor(O, at, true);
  assert.match((await s.service.watchState(O)).note ?? '', /2 件/);
  await s.watch.runFor(O, new Date(at.getTime() + 86_400_000), true);
  assert.equal((await s.service.watchState(O)).note, undefined);
});

test('「メールを見て」は、その場で読み直す。続けて頼まれても、数分は読み直さない。REST の会社では読み足さない', async () => {
  const s = await setup(() => ok({ threads: [] }));
  await watched(s, 10);
  await s.service.freshen(O);
  assert.equal(s.calls.length, 1);
  await s.service.freshen(O);
  assert.equal(s.calls.length, 1);
  const r = await setup(() => ok({ threads: [] }), { state: 'rest' });
  await watched(r, 10);
  await r.service.freshen(O);
  assert.equal(r.calls.length, 0);
});

test('上限に近い日が 3 日続いたら、管理者に知らせる。続いていても 7 日に 1 度', async () => {
  const s = await setup(() => ok({}), { people: 2 });
  const add = (day: string) => s.patrol['deps'].store.addUsage('t', { day, product: 'gmail', units: 4200 });
  s.clock.now = jst('21T10:00'); // 太平洋時間では 20 日
  await add('2027-01-19'); await add('2027-01-18');
  assert.equal(await s.patrol.noticeUsage('t'), false);
  await add('2027-01-17');
  assert.deepEqual([await s.patrol.noticeUsage('t'), await s.patrol.noticeUsage('t')], [true, false]);
  assert.deepEqual(s.notices.map((n) => n.userId), ['u1']);
});
