/**
 * @file メールを M2Office の中で片付ける（仕様書 第9.5.1.1節、ADR-0131）の単体テスト。
 *
 * 見回り（振り分け・下書き・返信したら片付く・アーカイブしたら片付く・返事待ち・急ぎの知らせ）、画面の処理（送る前の控え・開いたら片付く）、
 * 送るツール（確かめた後に控えが変わったら送らない）、秘書の言い回しの見分けを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type UserSettings } from '@m2office/shared';
import {
  MailService, MailWatch, MemoryMailStore, MockWorkspaceConnector, StubLlmProvider, businessDaysSince, mailCommand, mailReplySend, outgoingDigest,
  classifyInbound, classifySent, mineInThread, parseInbound, waitDaysFor, categoryLessonsOf, categoryRule, findCategory, newCategory, parseCategoryActions, assignedThreads, visibleCategories, type MailHead, type Repository, type ToolContext,
} from '../src/index.js';

const T = 't-mail';
const U = 'u-mail';
const o = { tenantId: T, userId: U };

/** 見回りが使う分だけの偽の置き場。 */
function fakeRepo(opts: { proactivity?: UserSettings['secretary']['proactivity']; mailNotice?: boolean } = {}) {
  const notices: { kind: string; title: string }[] = [];
  const user = { id: U, tenantId: T, email: 'me@example.jp', displayName: '三浦', status: 'active', roles: ['member'] };
  const repo = {
    notices,
    findUserById: async () => user,
    listUsers: async () => [user],
    getUserSettings: async () => ({
      ...DEFAULT_USER_SETTINGS,
      secretary: { ...DEFAULT_USER_SETTINGS.secretary, proactivity: opts.proactivity ?? 'normal' },
      notifications: { ...DEFAULT_USER_SETTINGS.notifications, kinds: { ...DEFAULT_USER_SETTINGS.notifications.kinds, mail: opts.mailNotice ?? true } },
    }),
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS,
    getGoogleConnection: async () => null,
    createNotification: async (n: { kind: string; title: string }) => { notices.push(n); },
    getRun: async () => null,
    listRunApprovals: async () => [],
  };
  return repo as typeof repo & Repository;
}

function setup(opts: Parameters<typeof fakeRepo>[0] = {}, now = new Date()) {
  const store = new MemoryMailStore();
  const repo = fakeRepo(opts);
  const connector = new MockWorkspaceConnector(() => now);
  const llm = new StubLlmProvider();
  const watch = new MailWatch({ store, repo, mail: connector.mail, llmFor: async () => llm, isMock: () => true });
  const service = new MailService({ store, repo, mail: connector.mail, watch, llmFor: async () => llm });
  return { store, repo, connector, watch, service };
}

test('最初の見回りで、届いたメールをスレッドごとに振り分け、返事が要るものに下書きを用意する（配信のメールは推論を呼ばずに宣伝）', async () => {
  const { watch, service } = setup();
  const r = await watch.runFor(o, new Date(), true);
  assert.ok(r && r.looked >= 4);
  const v = await service.overview(o);
  assert.equal(v.watch.state, 'ready');
  assert.deepEqual(v.reply.map((x) => x.subject).sort(), ['お打ち合わせの候補日について', '【ご確認】来月分の発注数量について'].sort());
  assert.equal(v.action.length, 1);
  assert.equal(v.promoCount, 1, 'ニュースレターは宣伝・お知らせ');
  assert.equal(v.promo.length, 1, '宣伝・お知らせも、たたんだ一覧に並べる');
  assert.ok(v.reply.every((x) => x.draftReady), '返事が要るものには下書きがある');
  assert.equal(v.action[0]!.draftReady, false, '対応が要るものには下書きを作らない');
});

test('15 分たっていなければ見ない。本人が止めた・積極性が「控えめ」の人は見ない', async () => {
  const { watch, service } = setup();
  const now = new Date();
  assert.ok(await watch.runFor(o, now, true));
  assert.equal(await watch.runFor(o, new Date(now.getTime() + 5 * 60_000)), null, '5 分後は見ない');
  await service.setPrefs(o, (p) => ({ ...p, paused: true }));
  assert.equal(await watch.runFor(o, new Date(now.getTime() + 20 * 60_000)), null);
  assert.equal((await service.overview(o)).watch.state, 'paused');
  const low = setup({ proactivity: 'low' });
  assert.equal(await low.watch.runFor(o, now, true), null);
});

test('HTML のメールは、HTML の本文も返す（動くものを外し、リンクは開いた先から画面を操れない形にする）', async () => {
  const { watch, service } = setup();
  await watch.runFor(o, new Date(), true);
  const promo = (await service.overview(o)).promo[0]!;
  const d = await service.detail(o, promo.threadId);
  const html = d?.messages[0]?.html ?? '';
  assert.ok(html.includes('<table'), 'HTML の本文がある');
  assert.ok(html.includes('rel="noopener noreferrer"'));
  assert.ok(d?.messages[0]?.body, '文字に直した本文も残す（秘書と推論が使う）');
});

test('積極性が「控えめ」でも、「またメールを見て」と言えばメールは見る。「見なくていい」で止まる（第 0.543.0 版）', async () => {
  const low = setup({ proactivity: 'low' });
  const now = new Date();
  assert.equal(await low.watch.reasonNotToWatch(o), 'low');
  await low.service.setPrefs(o, (p) => ({ ...p, paused: false, keepWatching: true }));
  assert.equal(await low.watch.reasonNotToWatch(o), null);
  assert.ok(await low.watch.runFor(o, now, true));
  await low.service.setPrefs(o, ({ keepWatching: _, ...p }) => ({ ...p, paused: true }));
  assert.equal(await low.watch.reasonNotToWatch(o), 'paused');
});

test('最後の取得から 30 分を過ぎたら、見回りが止まっているとみなす。止めている人は止まっているとみなさない', async () => {
  let clock = new Date();
  const s = setup();
  const service = new MailService({ store: s.store, repo: s.repo, mail: s.connector.mail, watch: s.watch, llmFor: async () => null, now: () => clock });
  await s.watch.runFor(o, clock, true);
  const first = (await service.overview(o)).watch;
  assert.equal(first.stale, false);
  assert.ok(first.checkedAt, '最後の取得の日時を返す');
  clock = new Date(clock.getTime() + 31 * 60_000);
  assert.equal((await service.overview(o)).watch.stale, true);
  await service.setPrefs(o, (p) => ({ ...p, paused: true }));
  const paused = (await service.overview(o)).watch;
  assert.equal(paused.state, 'paused');
  assert.equal(paused.stale, false);
  assert.ok(paused.checkedAt, '止めているときも最後の取得の日時を返す');
});

test('本人がそのスレッドに返信したら片付く（未読かどうかでは決めない）', async () => {
  const { watch, service, connector } = setup();
  const now = new Date();
  await watch.runFor(o, now, true);
  const target = (await service.overview(o)).reply.find((x) => x.subject.startsWith('お打ち合わせ'))!;
  // Gmail から返信した（見本の接続口は、受信箱のメールへの返信をスレッドに残す）
  await connector.mail.send(o, { to: ['tanaka@partner.example.jp'], cc: [], subject: 'Re: お打ち合わせの候補日について', body: '水曜の午後でお願いします。', replyTo: target.threadId });
  await watch.runFor(o, new Date(now.getTime() + 16 * 60_000));
  const after = await service.overview(o);
  assert.ok(!after.reply.some((x) => x.threadId === target.threadId), '返信したので一覧から外れる');
});

test('アーカイブしたスレッドは片付く。ラベルが変わっただけなら、済みにしたものを開き直さない', async () => {
  const { store, repo, service } = setup();
  const heads = new Map<string, MailHead[]>();
  const head = (labels: string[]): MailHead => ({
    id: 'm1', threadId: 'th1', from: '山田 <yamada@example.jp>', to: ['me@example.jp'], cc: [], subject: '見積のご依頼', snippet: '見積をご教示ください', receivedAt: new Date().toISOString(), labels, bulk: false,
  });
  heads.set('th1', [head(['INBOX'])]);
  let changed = ['th1'];
  const mail = {
    ...new MockWorkspaceConnector().mail,
    historyStart: async () => '1',
    historySince: async () => ({ historyId: '2', threadIds: changed }),
    threadIdsOf: async (_p: unknown, q: string) => (q.includes('in:sent') ? [] : ['th1']),
    threadHeads: async (_p: unknown, id: string) => heads.get(id) ?? [],
  };
  const watch = new MailWatch({ store, repo, mail, llmFor: async () => new StubLlmProvider(), isMock: () => true });
  const now = new Date();
  await watch.runFor(o, now, true);
  assert.equal((await store.thread(o, 'th1'))?.group, 'reply');
  // 済みにしてから、既読になった（ラベルが変わっただけ）
  await new MailService({ store, repo, mail, watch, llmFor: async () => null }).done(o, 'th1');
  await watch.runFor(o, new Date(now.getTime() + 16 * 60_000));
  assert.equal((await store.thread(o, 'th1'))?.state, 'done', '同じメールのままなら開き直さない');
  // 新しいメールが届いたら開き直し、アーカイブしたら片付く
  heads.set('th1', [{ ...head(['INBOX']), id: 'm2' }]);
  await watch.runFor(o, new Date(now.getTime() + 32 * 60_000));
  assert.equal((await store.thread(o, 'th1'))?.state, 'open');
  heads.set('th1', [{ ...head([]), id: 'm2' }]);
  await watch.runFor(o, new Date(now.getTime() + 48 * 60_000));
  const t = await store.thread(o, 'th1');
  assert.equal(t?.state, 'done');
  assert.equal(t?.doneReason, 'archived');
  changed = [];
  void service;
});

test('「メイン」かどうかは Gmail の検索で決める（新着の印が付いていても、検索で「メイン」に出れば並べる。出なければ並べない）', async () => {
  const { store, repo } = setup();
  const head = (id: string, labels: string[]): MailHead => ({
    id: `m-${id}`, threadId: id, from: '山田 <yamada@example.jp>', to: ['me@example.jp'], cc: [], subject: `件名 ${id}`, snippet: 'ご教示ください',
    receivedAt: new Date().toISOString(), labels, bulk: false,
  });
  const heads: Record<string, MailHead[]> = {
    upd: [head('upd', ['INBOX', 'CATEGORY_UPDATES'])], // 新着のタブを使っていない人の「メイン」
    soc: [head('soc', ['INBOX', 'CATEGORY_SOCIAL'])], // ソーシャルのタブに入ったもの
  };
  const mail = {
    ...new MockWorkspaceConnector().mail,
    historyStart: async () => '1',
    historySince: async () => ({ historyId: '2', threadIds: ['upd', 'soc'] }),
    threadIdsOf: async (_p: unknown, q: string) => (q.includes('category:primary') ? ['upd'] : []),
    threadHeads: async (_p: unknown, id: string) => heads[id] ?? [],
  };
  const watch = new MailWatch({ store, repo, mail, llmFor: async () => new StubLlmProvider(), isMock: () => true });
  const now = new Date();
  await watch.runFor(o, now, true);
  assert.equal((await store.thread(o, 'upd'))?.group, 'reply', '検索で「メイン」に出るものは、印に関わらず並べる');
  await watch.runFor(o, new Date(now.getTime() + 16 * 60_000));
  assert.equal(await store.thread(o, 'soc'), null, '「メイン」に出ないものは並べない');
});

test('本人が送って返事を待っているものは、3 営業日たってから返事待ちに並べる。相手ごとに日数を変えられる', async () => {
  const { store, repo } = setup();
  const sentAt = new Date('2026-11-04T01:00:00Z'); // 水曜（日本時間 10 時。11 月 3 日の祝日の後）
  const mine: MailHead = {
    id: 's1', threadId: 'ts1', from: '三浦 <me@example.jp>', to: ['佐藤 <sato@customer.example.jp>'], cc: [], subject: '見積のご確認',
    snippet: 'ご確認のうえ、ご返信ください', receivedAt: sentAt.toISOString(), labels: ['SENT'], bulk: false,
  };
  const mail = {
    ...new MockWorkspaceConnector().mail,
    historyStart: async () => '1', historySince: async () => ({ historyId: '1', threadIds: [] }),
    threadIdsOf: async (_p: unknown, q: string) => (q.includes('in:sent') ? ['ts1'] : []),
    threadHeads: async () => [mine],
  };
  const watch = new MailWatch({ store, repo, mail, llmFor: async () => new StubLlmProvider(), isMock: () => true });
  const service = new MailService({ store, repo, mail, watch, llmFor: async () => new StubLlmProvider() });
  await watch.runFor(o, sentAt, true);
  assert.equal((await store.thread(o, 'ts1'))?.group, 'waiting');
  assert.equal((await service.overview(o, new Date('2026-11-06T03:00:00Z'))).waiting.length, 0, '金曜はまだ 2 営業日');
  assert.equal((await service.overview(o, new Date('2026-11-09T03:00:00Z'))).waiting.length, 1, '土日を飛ばして月曜で 3 営業日');
  await service.setPrefs(o, (p) => ({ ...p, waitDays: { 佐藤: 5 } }));
  assert.equal((await service.overview(o, new Date('2026-11-09T03:00:00Z'))).waiting.length, 0, '佐藤さんは 5 営業日待つ');
  assert.equal(businessDaysSince(DEFAULT_TENANT_SETTINGS.company, '2026-11-02T01:00:00Z', new Date('2026-11-04T03:00:00Z')), 1, '祝日（11 月 3 日）は数えない');
  assert.equal(waitDaysFor({ waitDays: { 佐藤: 5 } }, '佐藤 <sato@customer.example.jp>'), 5);
  assert.equal(businessDaysSince(DEFAULT_TENANT_SETTINGS.company, '2026-11-06T01:00:00Z', new Date('2026-11-09T03:00:00Z')), 1, '金曜から月曜は 1 営業日（土日を数えない）');
});

test('本人が送った古いメールは、ラベルが変わって履歴に出ても返事待ちに並べない（28 日以内のものだけ。第 0.773.0 版）', async () => {
  const now = new Date('2026-12-22T01:00:00Z');
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
  const head = (id: string, h: Partial<MailHead>): MailHead => ({
    id: `m-${id}`, threadId: id, from: '三浦 <me@example.jp>', to: ['佐藤 <sato@customer.example.jp>'], cc: [], subject: '見積のご確認',
    snippet: 'ご確認のうえ、ご返信ください', receivedAt: daysAgo(10), labels: ['SENT'], bulk: false, ...h,
  });
  const heads: Record<string, MailHead[]> = {
    y2010: [head('y2010', { receivedAt: '2010-02-17T05:39:53.000Z' })],
    d29: [head('d29', { receivedAt: daysAgo(29) })],
    d27: [head('d27', { receivedAt: daysAgo(27) })],
    memo: [head('memo', { to: ['me@example.jp'] })], // 自分への控え
    withCc: [head('withCc', { to: ['me@example.jp'], cc: ['佐藤 <sato@customer.example.jp>'] })],
    // 代表のアドレスから本人に届いたもの（送信用のアドレスに入れていると「送信済み」の印が付く）
    alias: [head('alias', { from: '窓口 <info@example.jp>', to: ['me@example.jp'], labels: ['SENT', 'INBOX'], snippet: '日程をご教示ください' })],
    aliasOld: [head('aliasOld', { from: '窓口 <info@example.jp>', to: ['me@example.jp'], receivedAt: '2010-02-17T05:39:53.000Z' })],
  };
  const { store, repo } = setup();
  const queries: string[] = [];
  const mail = {
    ...new MockWorkspaceConnector().mail,
    historyStart: async () => '1', historySince: async () => ({ historyId: '2', threadIds: Object.keys(heads) }),
    threadIdsOf: async (_p: unknown, q: string) => { queries.push(q); return q.includes('newer_than:2d') ? ['alias'] : []; },
    threadHeads: async (_p: unknown, id: string) => heads[id] ?? [],
  };
  const watch = new MailWatch({ store, repo, mail, llmFor: async () => new StubLlmProvider(), isMock: () => true });
  await watch.runFor(o, now, true);
  assert.ok(queries.includes('in:sent newer_than:28d'), '最初の 1 回も、送ったものは 28 日さかのぼる');
  assert.ok(queries.includes('in:inbox category:primary newer_than:14d'), '届いたものは 14 日のまま');
  await watch.runFor(o, new Date(now.getTime() + 16 * 60_000));
  const group = async (id: string) => (await store.thread(o, id))?.group ?? null;
  assert.equal(await group('y2010'), null, '2010 年に送ったもの');
  assert.equal(await group('d29'), null, '29 日前');
  assert.equal(await group('d27'), 'waiting', '27 日前');
  assert.equal(await group('memo'), null, '宛先が自分だけなら、返事を待つ相手がいない');
  assert.equal(await group('withCc'), 'waiting', 'CC にほかの人がいれば待つ');
  assert.equal(await group('alias'), 'reply', '代表のアドレスから本人に届いたものは、届いたメールとして振り分ける');
  assert.equal(await group('aliasOld'), null, '古いものは並べない');
});

test('推論に、メールの日付と今日の日付を渡す（古いメールと、「今週中」などの期限を読むため。第 0.773.0 版）', async () => {
  const seen: { system: string; user: string }[] = [];
  const llm = { complete: async (r: { messages: { content: string }[] }) => {
    seen.push({ system: r.messages[0]!.content, user: r.messages[1]!.content });
    return { text: '{"items": []}', tokensUsed: 0 };
  } } as unknown as StubLlmProvider;
  const item = { from: 'a@example.jp', subject: '件名', head: '本文', at: '2026-12-20T16:00:00.000Z' };
  await classifyInbound(llm, '2026-12-22', [item, { ...item, at: '' }]);
  await classifySent(llm, '2026-12-22', [item]);
  const rows = JSON.parse(seen[0]!.user) as { date?: string }[];
  assert.equal(rows[0]!.date, '2026-12-21', '日本時間の日付');
  assert.equal(rows[1]!.date, undefined, '読めない日付は渡さない（推測で埋めない）');
  assert.ok(seen.every((x) => x.system.includes('今日は 2026-12-22 です')));
});

test('開いたスレッドの「自分」: 返事の相手にしているメールは、送信済みの印があっても届いたものとする', () => {
  const m = { id: 'm1', from: '窓口 <info@example.jp>', labels: ['SENT', 'INBOX'] };
  assert.equal(mineInThread(m, { group: 'reply', replyToId: 'm1' }, 'me@example.jp'), false);
  assert.equal(mineInThread(m, { group: 'waiting', replyToId: 'm1' }, 'me@example.jp'), true, '返事待ちは、本人が送ったもの');
  assert.equal(mineInThread({ ...m, from: '三浦 <me@example.jp>' }, { group: 'reply', replyToId: 'm1' }, 'me@example.jp'), true);
});

test('急ぎのもの（すぐ知らせる相手）は 1 回だけ知らせる。本人が「メール」の知らせを切っていれば作らない', async () => {
  const a = setup();
  await a.service.setPrefs(o, (p) => ({ ...p, urgentFrom: ['田中'] }));
  const now = new Date();
  await a.watch.runFor(o, now, true);
  assert.equal(a.repo.notices.filter((n) => n.kind === 'mail').length, 1);
  await a.watch.runFor(o, new Date(now.getTime() + 16 * 60_000));
  assert.equal(a.repo.notices.filter((n) => n.kind === 'mail').length, 1, '同じものを 2 度知らせない');
  const b = setup({ mailNotice: false });
  await b.service.setPrefs(o, (p) => ({ ...p, urgentFrom: ['田中'] }));
  await b.watch.runFor(o, now, true);
  assert.equal(b.repo.notices.length, 0);
});

test('送る前の控え: 宛先と本文を確かめる。送っている最中は控えを変えさせない', async () => {
  const { watch, service } = setup();
  await watch.runFor(o, new Date(), true);
  const id = (await service.overview(o)).reply[0]!.threadId;
  assert.deepEqual(await service.prepareSend(o, id, { to: [], cc: [], body: 'x' }), { error: '宛先を入れてください', status: 400 });
  const bad = await service.prepareSend(o, id, { to: ['だれか'], cc: [], body: 'x' });
  assert.ok('error' in bad && bad.status === 400);
  const ok = await service.prepareSend(o, id, { to: ['佐藤 <sato@customer.example.jp>'], cc: [], body: '承知しました。' });
  assert.ok('row' in ok && ok.row.outgoing?.subject.startsWith('Re: '));
  await service.attachSendRun(o, id, 'run-1');
  const again = await service.prepareSend(o, id, { to: ['sato@customer.example.jp'], cc: [], body: '別の本文' });
  assert.ok('error' in again && again.status === 409);
});

test('送るツールは、確かめた後に控えが変わっていたら送らない。送ったら片付く', async () => {
  const { watch, service, store, connector } = setup();
  await watch.runFor(o, new Date(), true);
  const id = (await service.overview(o)).reply[0]!.threadId;
  const ok = await service.prepareSend(o, id, { to: ['sato@customer.example.jp'], cc: [], body: '承知しました。' });
  assert.ok('row' in ok);
  const ctx = { tenantId: T, userId: U, runId: 'r', compartment: null, connector, mail: { store } } as unknown as ToolContext;
  const prepared = await mailReplySend.prepare!({ threadId: id }, ctx);
  assert.equal(prepared.kind, 'ready');
  assert.ok(prepared.kind === 'ready' && prepared.shown?.includes('承知しました。') && prepared.audience === 'external');
  const refused = await mailReplySend.invoke({ threadId: id, digest: 'changed' }, ctx) as { available: boolean };
  assert.equal(refused.available, false);
  const sent = await mailReplySend.invoke({ threadId: id, digest: outgoingDigest(ok.row.outgoing!) }, ctx) as { sent: boolean };
  assert.equal(sent.sent, true);
  assert.equal((await store.thread(o, id))?.state, 'done');
  assert.ok(connector.outbox.some((x) => x.kind === 'mail'));
});

test('「目を通すだけ」は開いたら片付く。ほかの人のスレッドは開けない', async () => {
  const { store, service } = setup();
  await store.saveThread(o, {
    threadId: 'r1', group: 'read', state: 'open', doneReason: null, doneAt: null, lastMessageId: 'm', replyToId: 'm', from: 'a', subject: '共有', summary: '',
    dueText: '', dueDate: null, lastAt: new Date().toISOString(), sentAt: null, sentTo: '', recipients: { to: [], cc: [] }, draftState: 'none', draft: '',
    outgoing: null, sendRunId: null, notifiedAt: null, categoryId: null, updatedAt: new Date().toISOString(),
  });
  assert.equal(await service.detail({ tenantId: T, userId: 'someone-else' }, 'r1'), null);
  const d = await service.detail(o, 'r1');
  assert.equal(d?.done, true);
});

test('推論の答えが読めなければ「目を通すだけ」にする（推測で「返事が要る」にしない）', () => {
  assert.deepEqual(parseInbound('読めない', 2).map((v) => v.group), ['read', 'read']);
  const v = parseInbound('{"items":[{"i":0,"group":"reply","summary":"見積の数量を回答してほしいと言われているので、急いで返事をする必要があります","dueDate":"来週"}]}', 1)[0]!;
  assert.equal(v.group, 'reply');
  assert.ok(v.summary.length <= 30);
  assert.equal(v.dueDate, null, '日付の形でなければ期限の日付にしない');
});

test('秘書の言い回し: 止める・戻す・すぐ知らせる・待つ日数・済んだ・返事を書く・返事待ち', () => {
  assert.deepEqual(mailCommand('メールは見なくていい'), { kind: 'pause' });
  assert.deepEqual(mailCommand('またメールを見て'), { kind: 'resume' });
  assert.deepEqual(mailCommand('佐藤さんからのメールはすぐ知らせて'), { kind: 'urgent', who: '佐藤' });
  assert.deepEqual(mailCommand('佐藤さんは1週間待って'), { kind: 'wait', who: '佐藤', days: 5 });
  assert.deepEqual(mailCommand('田中さんは三日待って'), { kind: 'wait', who: '田中', days: 3 });
  assert.deepEqual(mailCommand('見積の件は済んだ'), { kind: 'done', words: '見積', finished: false });
  assert.deepEqual(mailCommand('佐藤さんへの返事を書いて'), { kind: 'reply', words: '佐藤' });
  assert.deepEqual(mailCommand('返信待ちのメールは？'), { kind: 'waiting' });
  assert.equal(mailCommand('メールをチェックして'), null, 'メールの確認は別の見分け（一覧から答える）');
});

test('カテゴリー: 振り分けと一緒に付ける。2 通に満たないものは並べない。宣伝・お知らせには付けない（第9.5.1.1.1節）', async () => {
  const { store, watch, service } = setup();
  const now = new Date();
  await store.saveCategory(o, newCategory('発注', '取引先からの発注', now.toISOString()));
  await watch.runFor(o, now, true);
  const v = await service.overview(o);
  const order = [...v.reply, ...v.action].find((t) => t.subject.includes('発注'))!;
  const row = await store.thread(o, order.threadId);
  assert.ok(row?.categoryId, '件名に合うカテゴリーを付ける');
  assert.equal(order.category, null, '1 通だけのうちは並べない');
  assert.equal(v.categories.length, 0);
  assert.ok(v.promo.every((t) => t.category === null));
  const promoRow = await store.thread(o, v.promo[0]!.threadId);
  assert.equal(promoRow?.categoryId, null, '宣伝・お知らせには付けない');
});

test('カテゴリー: 名前の後ろに説明を付けた答えは、元のカテゴリーとみなす。かっこの中が説明と違えば、別のもの', () => {
  const cats = [newCategory('新店舗の内装', '高田工務店との内装工事の打ち合わせ', ''), newCategory('新店舗', '', '')];
  assert.equal(findCategory(cats, '新店舗の内装（高田工務店との内装工事の打ち合わせ）')?.id, cats[0]!.id);
  assert.equal(findCategory(cats, '新店舗の内装(高田工務店との内装')?.id, cats[0]!.id, '長さで切れて、閉じかっこが無い');
  assert.equal(findCategory(cats, '新店舗の内装(渋谷)'), null);
  assert.equal(findCategory(cats, '新店舗(渋谷)'), null, '説明の無いカテゴリーは、名前がそのまま同じときだけ');
  assert.match(categoryRule(cats, []), /- 新店舗の内装\n {2}説明: 高田工務店との内装工事の打ち合わせ\n- 新店舗\n/);
});

test('カテゴリー: 人の名前のカテゴリーの決まりと説明を推論に渡す。前のカテゴリーが合わなければ外し、説明の無いものには説明を足す', async () => {
  const { store, repo } = setup();
  const now = new Date();
  await store.saveCategory(o, { ...newCategory('青木慎一', '', now.toISOString()), id: 'c-aoki', seen: 2 });
  const head = (id: string, thread: string, from: string): MailHead => ({ id, threadId: thread, from, to: ['me@example.jp'], cc: [], subject: '面談の日程', snippet: 'ご教示ください', receivedAt: now.toISOString(), labels: ['INBOX'], bulk: false });
  const heads: Record<string, MailHead[]> = { honda: [head('h1', 'honda', '本田 <honda@family.example>')], aoki: [head('a1', 'aoki', '青木慎一 <aoki@design.example>')], keep: [head('k1', 'keep', '森 <mori@guest.example>')] };
  const mail = {
    ...new MockWorkspaceConnector().mail, historyStart: async () => '1', historySince: async () => ({ historyId: '2', threadIds: Object.keys(heads) }),
    threadIdsOf: async (_p: unknown, q: string) => (q.includes('in:sent') ? [] : Object.keys(heads)), threadHeads: async (_p: unknown, id: string) => heads[id] ?? [], thread: async () => [],
  };
  const rules: string[] = [];
  let answer = (from: string): object => (from.includes('honda') || from.includes('aoki') ? { category: '青木慎一', note: from.includes('aoki') ? '青木さんとの\n面談' : '' } : { category: '採用', note: '採用の応募' });
  const llm = { name: 'fake', complete: async (req: { messages: { content: string }[] }) => {
    if (!req.messages[0]!.content.includes('reply（返事が要る）')) return { text: '', tokensUsed: 0 };
    rules.push(req.messages[0]!.content);
    return { text: JSON.stringify({ items: (JSON.parse(req.messages[1]!.content) as { i: number; from: string }[]).map((x) => ({ i: x.i, group: 'read', ...answer(x.from) })) }), tokensUsed: 1 };
  } } as unknown as StubLlmProvider;
  const watch = new MailWatch({ store, repo, mail, llmFor: async () => llm, isMock: () => true });
  await watch.runFor(o, now, true);
  assert.match(rules[0]!, /人の名前のカテゴリーは、その人とのやり取りだけに使う/);
  assert.equal((await store.thread(o, 'honda'))?.categoryId, 'c-aoki');
  const cats = await store.categories(o);
  assert.equal(cats.find((c) => c.id === 'c-aoki')?.note, '青木さんとの 面談', '説明の無いカテゴリーに足す。改行は残さない');
  const recruit = cats.find((c) => c.name === '採用');
  assert.equal(recruit?.note, '採用の応募', '新しいカテゴリーに説明を残す');
  answer = (from) => ({ category: from.includes('honda') ? '-' : '', note: '別の説明' });
  for (const id of Object.keys(heads)) heads[id] = [...heads[id]!, { ...heads[id]![0]!, id: `${id}-2` }];
  await watch.runFor(o, new Date(now.getTime() + 16 * 60_000));
  assert.equal((await store.thread(o, 'honda'))?.categoryId, null, '合わない前のカテゴリーを外す');
  assert.equal((await store.thread(o, 'keep'))?.categoryId, recruit?.id, '空は、前のまま');
  assert.ok(!(await store.categories(o)).some((c) => c.name === '-'));
  assert.equal((await store.categories(o)).find((c) => c.id === 'c-aoki')?.note, '青木さんとの 面談', '前からある説明は書き換えない');
});

test('カテゴリー: 「このメールは〇〇の件」で直し、直したことを覚えて次の振り分けに渡す（学び）', async () => {
  const { store, watch, service } = setup();
  const now = new Date();
  await watch.runFor(o, now, true);
  const target = (await service.overview(o)).reply[0]!;
  await service.detail(o, target.threadId, now);
  const r = await service.categoryRequest(o, 'このメールは新店舗の件', new Date(now.getTime() + 60_000));
  assert.match(r.text, /新店舗/);
  const v = await service.overview(o);
  const item = [...v.reply, ...v.action, ...v.read].find((t) => t.threadId === target.threadId)!;
  assert.equal(item.category?.name, '新店舗', '本人が付けたものは、1 通でも並べる');
  assert.deepEqual(v.categories.map((c) => c.name), ['新店舗']);
  const lessons = categoryLessonsOf(await store.lessons(o));
  assert.equal(lessons[0]?.category, '新店舗');
  assert.ok(categoryRule([], lessons).includes('→ 新店舗'), '直した例を次の振り分けの決まりに入れる');
  // 「もう終わった」で並べなくする
  assert.equal(await service.endCategory(o, '新店舗'), '新店舗');
  assert.equal((await service.overview(o)).categories.length, 0);
});

test('カテゴリー: 似たものをまとめる・作る。絞って答える', async () => {
  const { store, watch, service } = setup();
  const now = new Date();
  await watch.runFor(o, now, true);
  const v0 = await service.overview(o);
  const [a, b] = [...v0.reply, ...v0.action];
  for (const [t, name] of [[a!, 'アルファ商事'], [b!, 'アルファ物流']] as const) {
    await service.detail(o, t.threadId, now);
    await service.categoryRequest(o, `このメールは${name}の件`, now);
  }
  await service.categoryRequest(o, 'アルファ商事とアルファ物流は同じにして', now);
  const v = await service.overview(o);
  assert.deepEqual(v.categories.map((c) => [c.name, c.count]), [['アルファ商事', 2]]);
  const found = await service.findByCategory(o, 'アルファ商事', now);
  assert.equal(found.category, 'アルファ商事');
  assert.equal(found.items.length, 2);
  await service.categoryRequest(o, '採用というカテゴリーを作って', now);
  assert.ok((await store.categories(o)).some((c) => c.name === '採用'));
  // 直した例の名前も、まとめた先に付け替える
  assert.ok(categoryLessonsOf(await store.lessons(o)).every((l) => l.category === 'アルファ商事'));
});

test('カテゴリー: 並べるのは最近 30 日に動きがあり、2 通以上で、終わっていないもの。知らないスレッドへの付け替えは無視する', () => {
  const now = new Date('2026-11-10T00:00:00Z');
  const c = (name: string, seen: number, daysAgo: number, ended?: number) => ({
    ...newCategory(name, '', new Date(now.getTime() - daysAgo * 86_400_000).toISOString()), seen,
    endedAt: ended === undefined ? null : new Date(now.getTime() - ended * 86_400_000).toISOString(),
  });
  const shown = visibleCategories([c('A', 2, 1), c('B', 1, 1), c('C', 3, 40), c('D', 2, 3, 1), c('E', 2, 1, 5)], now).map((x) => x.name);
  assert.deepEqual(shown, ['A', 'E'], '終わった後にメールが来たら、また並べる');
  const acts = parseCategoryActions('{"assign": [{"threadId": "t1", "category": "新店舗"}, {"threadId": "zzz", "category": "x"}], "end": ["採用"]}', new Set(['t1']));
  assert.deepEqual(acts.assign, [{ threadId: 't1', scope: 'this', category: '新店舗' }], '範囲が無ければ、その 1 通だけ');
  assert.deepEqual(acts.end, ['採用']);
});

test('カテゴリー: 相手で言われた付け替えは、推論が 1 通しか選ばなくても、その相手のメールをすべて動かす。1 通だけの直しは、ほかを動かさない', async () => {
  const t = (threadId: string, from: string) => ({ threadId, from });
  const list = [t('t1', '本田 翔 <Honda@family.example>'), t('t2', 'honda@family.example'), t('t3', '本田 翔 <honda@other.example>'), t('t4', ''), t('t5', '')];
  const moved = (assign: Parameters<typeof assignedThreads>[0]) => Object.fromEntries(assignedThreads(assign, list).map((a) => [a.thread.threadId, a.category]));
  assert.deepEqual(moved([{ threadId: 't1', scope: 'from', category: 'A' }]), { t1: 'A', t2: 'A' }, '同じ名前でも、アドレスが違えば別の人');
  assert.deepEqual(moved([{ threadId: 't1', scope: 'this', category: 'A' }]), { t1: 'A' });
  assert.deepEqual(moved([{ threadId: 't2', scope: 'this', category: 'B' }, { threadId: 't1', scope: 'from', category: '' }]), { t1: '', t2: 'B' }, '1 通だけの直しを先にする');
  assert.deepEqual(moved([{ threadId: 't4', scope: 'from', category: 'A' }, { threadId: 'zzz', scope: 'from', category: 'A' }]), { t4: 'A' }, '相手が読めなければ、その 1 通だけ');

  // 見せる 60 件より後ろにあるメールも動かす
  const { store, repo, connector, watch } = setup();
  const now = new Date();
  await watch.runFor(o, now, true);
  const base = (await store.openThreads(o)).find((x) => x.group !== 'promo')!;
  for (let i = 0; i < 70; i++) {
    const lastAt = new Date(now.getTime() - (i + 1) * 86_400_000).toISOString();
    await store.saveThread(o, { ...base, threadId: `h${i}`, from: i % 23 === 0 ? '本田 翔 <honda@family.example>' : `別の人 <p${i}@other.example>`, subject: `件 ${i}`, lastAt, categoryId: null });
  }
  const llm = { name: 'fake', complete: async () => ({ text: '{"assign": [{"threadId": "h0", "scope": "from", "category": "ホームページ"}], "reply": "移しました。"}', tokensUsed: 1 }) } as unknown as StubLlmProvider;
  const service = new MailService({ store, repo, mail: connector.mail, watch, llmFor: async () => llm });
  await service.categoryRequest(o, '本田さんからのメールはホームページの件', now);
  const cat = (await store.categories(o)).find((c) => c.name === 'ホームページ')!;
  assert.deepEqual((await store.openThreads(o)).filter((x) => x.categoryId === cat.id).map((x) => x.threadId).sort(), ['h0', 'h23', 'h46', 'h69']);
  assert.ok(cat.seen >= 4, '動かした数だけ増える');
});

test('カテゴリー: 差出人のアドレスを「届いた宛先」と読み違えた答えでは、何も変えず、覚えず、まだ直していないと答える', async () => {
  const now = new Date();
  // 社外の人と、会社のドメインの同僚
  for (const address of ['honda@family.example', 'honda@example.jp']) {
    const { store, repo, connector, watch } = setup();
    await watch.runFor(o, now, true);
    const base = (await store.openThreads(o)).find((x) => x.group !== 'promo')!;
    await store.saveThread(o, { ...base, threadId: 'h1', from: `本田 翔 <${address}>`, arrivedTo: address });
    const llm = { name: 'fake', complete: async () => ({ text: JSON.stringify({ assign: [], arrivals: [{ address, category: '問い合わせ', target: null }], reply: '問い合わせにしました。' }), tokensUsed: 1 }) } as unknown as StubLlmProvider;
    const service = new MailService({ store, repo, mail: connector.mail, watch, llmFor: async () => llm });
    const state = async () => JSON.stringify([await store.openThreads(o), await store.categories(o), await store.lessons(o)]);
    const before = await state();
    const r = await service.categoryRequest(o, '本田 翔 から届くのは、問い合わせの扱いにして', now);
    assert.match(r.text, /^まだ直していません/);
    assert.equal(await state(), before);
  }
});

test('カテゴリー: 何も直せなかったときは、推論が「直しました」と書いても、まだ直していないと答える', async () => {
  const { store, repo, connector, watch } = setup();
  const llm = { name: 'fake', complete: async () => ({ text: '{"assign": [{"threadId": "zzz", "category": ""}], "reply": "カテゴリーから外しました。"}', tokensUsed: 1 }) } as unknown as StubLlmProvider;
  const service = new MailService({ store, repo, mail: connector.mail, watch, llmFor: async () => llm });
  const r = await service.categoryRequest(o, '本田さんからのメールは青木さんのカテゴリーから外して');
  assert.match(r.text, /^まだ直していません/);
  assert.doesNotMatch(r.text, /外しました/);
});

test('秘書の言い回し: カテゴリーの直しと、カテゴリーで絞る問い', () => {
  assert.equal(mailCommand('このメールは新店舗の件')?.kind, 'teach');
  assert.equal(mailCommand('佐藤さんからのメールはアルファ商事の件')?.kind, 'teach');
  assert.equal(mailCommand('本田さんからのメールは青木さんの件ではなく、ホームページの件')?.kind, 'teach');
  assert.equal(mailCommand('採用というカテゴリーを作って')?.kind, 'teach');
  assert.deepEqual(mailCommand('アルファ商事とアルファ物流は同じにして'), { kind: 'teach', text: 'アルファ商事とアルファ物流は同じにして', weak: true });
  assert.deepEqual(mailCommand('新店舗の件でメール来てる？'), { kind: 'categoryAsk', words: '新店舗' });
  assert.deepEqual(mailCommand('アルファ商事から何か届いた？'), { kind: 'categoryAsk', words: 'アルファ商事' });
  assert.equal(mailCommand('補助金の件はもう終わった')?.kind, 'done', '名前が合えば、カテゴリーを終わりにする（秘書の側で見る）');
});

test('カテゴリー: カテゴリーの前から並んでいた一覧にも、一度だけカテゴリーを付ける', async () => {
  const { store, watch, service } = setup();
  const now = new Date();
  await watch.runFor(o, now, true);
  // カテゴリーの前の状態にする（印を外し、カテゴリーを外す）
  await service.setPrefs(o, ({ categoriesSeededAt: _, ...p }) => p);
  for (const t of await store.openThreads(o)) await store.saveThread(o, { ...t, categoryId: null });
  await store.saveCategory(o, newCategory('打ち合わせ', '', now.toISOString()));
  await watch.runFor(o, new Date(now.getTime() + 20 * 60_000));
  const rows = await store.openThreads(o);
  assert.ok(rows.some((t) => t.subject.includes('打ち合わせ') && t.categoryId), '並んでいたメールにも付ける');
  assert.ok((await service.prefs(o)).categoriesSeededAt, '一度だけ（印を付ける）');
});
