/**
 * @file 本人の受信トレイに届いたメールを、会社の問い合わせの記録に残す（仕様書 第9.5.1.1.4節 ①、ADR-0235）の単体テスト。
 *
 * 頼めるかの答え・見回りで残るもの・問い合わせでないものが会社の側に何も残らないこと・AI が読めなかったもの・同じ 1 通を二重に足さないこと・
 * 本人の返事・開けるのは本人だけであること・やめる・使えなくなったとき・秘書の言い回しを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type Notification, type TenantSettings } from '@m2office/shared';
import pg from 'pg';
import {
  InquiryService, MailFiling, MailService, MailWatch, MemoryInquiryStore, MemoryMailStore, MockMailbox, MockWorkspaceConnector, PostgresGoogleCopies, PostgresInquiryStore, Secretary, StubLlmProvider, inquiryAnswer, mailCommand, mailLessonsText,
  type LlmProvider, type MailHead, type MailMessage, type Repository, type TenantCredential,
} from '../src/index.js';
import { dbTest } from './db.js';

const T = 't-file';
const o = { tenantId: T, userId: 'u1' };
const other = { tenantId: T, userId: 'u2' };
const ME = 'tanaka@example.co.jp';
const BOX = 'inquiry@example.co.jp';
const MIN = 60_000;

type Mail = Partial<MailHead> & { id: string; threadId: string; body?: string; replyTo?: string };

function setup(opts: { llm?: LlmProvider; enabled?: boolean } = {}) {
  const users = [
    { id: 'u1', tenantId: T, email: ME, displayName: '田中', status: 'active', roles: ['member'] },
    { id: 'u2', tenantId: T, email: 'sato@example.co.jp', displayName: '佐藤', status: 'active', roles: ['member'] },
  ];
  const state = {
    settings: {
      ...DEFAULT_TENANT_SETTINGS, inquiries: { enabled: opts.enabled ?? true, mailbox: null },
      access: { ...DEFAULT_TENANT_SETTINGS.access, agents: { ...DEFAULT_TENANT_SETTINGS.access.agents, inquiries: { mode: 'all', userIds: [], groupIds: [] } } },
    } as unknown as TenantSettings,
    llm: opts.llm ?? new StubLlmProvider() as LlmProvider,
    cred: null as TenantCredential | null,
  };
  const notes: Notification[] = [];
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  const repo = {
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    listUsers: async () => users, listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS, getTenantSettings: async () => state.settings,
    getGoogleConnection: async () => null, getTenantCredential: async () => state.cred, saveTenantCredential: async (c: TenantCredential) => { state.cred = c; },
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { state.settings = { ...state.settings, [section]: value }; }, createNotification: async (n: Notification) => { notes.push(n); }, getRun: async () => null, listRunApprovals: async () => [],
    appendAudit: async (e: { action: string; detail: Record<string, unknown> }) => { audits.push(e); },
  } as unknown as Repository;
  const heads = new Map<string, (MailHead & { body: string; replyTo?: string })[]>();
  let changed: string[] = [];
  let clock = Date.now();
  const add = (m: Mail) => {
    heads.set(m.threadId, [...heads.get(m.threadId) ?? [], {
      from: '客 <guest@customer.example>', to: [BOX], cc: [], subject: '営業時間について', snippet: '', receivedAt: new Date(clock).toISOString(), labels: ['INBOX'], bulk: false, listId: '',
      body: '土曜は開いていますか。', ...m,
    }]);
  };
  const mail = {
    ...new MockWorkspaceConnector().mail,
    historyStart: async () => '1', historySince: async () => ({ historyId: '2', threadIds: changed }),
    threadIdsOf: async (_p: unknown, q: string) => (q.includes('in:sent') ? [] : [...heads.keys()]),
    threadHeads: async (_p: unknown, id: string) => heads.get(id) ?? [],
    thread: async (_p: unknown, id: string) => (heads.get(id) ?? []).map((h) => ({ ...h })) as unknown as MailMessage[],
    get: async (p: { userId: string }, id: string) => (p.userId === 'u1' ? [...heads.values()].flat().find((h) => h.id === id) ?? null : null) as unknown as MailMessage,
  };
  const inquiryStore = new MemoryInquiryStore();
  const inquiries = new InquiryService({ store: inquiryStore, repo, llmFor: async () => state.llm, inboxMail: mail,
    mailbox: { repo, box: { encrypt: (x: string) => x, decrypt: (x: string) => x } as never, sourceFor: () => 'mock' },
  });
  const store = new MemoryMailStore();
  const filing = new MailFiling({ repo, store, mail, inquiries });
  const watch = new MailWatch({ store, repo, mail, llmFor: async () => new StubLlmProvider(), isMock: () => true, filing });
  const service = new MailService({ store, repo, mail, watch, llmFor: async () => new StubLlmProvider() });
  return {
    repo, state, users, notes, audits, store, inquiryStore, inquiries, filing, service, add,
    /** 一定の時間のあとに届いたことにして、見回る。 */
    look: async (...mails: Mail[]) => { clock += 16 * MIN; mails.forEach(add); changed = [...new Set(mails.map((m) => m.threadId))]; await watch.runFor(o, new Date(clock)); },
    start: async () => { await watch.runFor(o, new Date(clock), true); },
    now: () => new Date(clock).toISOString(),
    list: () => inquiries.list(o, {}),
  };
}

test('頼む: だれに見えるようになるかを添えて 1 度だけ確かめ、「はい」で始める。いま並んでいるものも次の見回りで入る', async () => {
  const s = setup();
  s.add({ id: 'm1', threadId: 't1' });
  await s.start();
  const asked = await s.filing.ask(o, 'inquiry@', 'inquiry@ に来たものは、会社の問い合わせにも残して', null);
  assert.equal(asked.confirm, BOX);
  assert.match(asked.text, /「inquiry@」に届いたメールの要約が、問い合わせの記録を使える人（2 人）みんなに見えるようになります/);
  assert.equal((await s.list()).length, 0, '「はい」の前は何も残さない');
  assert.match(await s.filing.start(o, BOX), /一覧にある 1 件も/);
  await s.look();
  const [i] = await s.list();
  assert.equal(i?.from.email, 'guest@customer.example');
  assert.match(i!.summary, /営業時間について/);
  assert.equal(i!.nextTask?.assignee, 'u1', '「返事をする」の担当は頼んだ本人');
  await s.look();
  assert.equal((await s.list()).length, 1, 'もう一度見ても増えない');
  assert.ok(s.audits.some((a) => a.action === 'inquiry.inbox_start') && !JSON.stringify(s.audits).includes(BOX), '監査ログに宛先を残さない');
});

test('頼む: 残せないときは、わけを答える', async () => {
  const s = setup();
  s.add({ id: 'm1', threadId: 't1' });
  await s.start();
  const said = async (a: string, why: Parameters<typeof s.filing.ask>[3] = null, who = o) => { const r = await s.filing.ask(who, a, `${a} に来たものは会社の問い合わせに残して`, why); assert.equal(r.confirm, undefined); return r.text; };
  assert.match(await said('tanaka@'), /ふだんのアドレス/);
  assert.match(await said('info@other.example'), /会社のドメインのアドレスではない/);
  assert.match(await said('sales@'), /まだ見たことがありません/);
  assert.match(await said('inquiry@', 'paused'), /見回りを止めている/);
  assert.match(await said('inquiry@', 'not-connected'), /Google につながっていない/);
  await s.filing.start(o, BOX);
  assert.match(await said('inquiry@'), /すでに会社の問い合わせにも残しています/);
  assert.match(await said('inquiry@', null, other), /田中さんがすでに/);
  assert.equal(await s.inquiryStore.takeInbox(T, BOX, 'u2'), false, '1 つの宛先に 1 人');
  s.state.settings = { ...s.state.settings, inquiries: { ...s.state.settings.inquiries, enabled: false } };
  assert.match(await said('inquiry@'), /使っていない/);
});

test('見回り: 問い合わせでないもの・ほかの宛先・配信・社内の人からのものは、会社の側に何も残さない', async () => {
  const s = setup();
  await s.start();
  await s.filing.start(o, BOX);
  await s.look(
    { id: 'a1', threadId: 'a', subject: '新サービスのご提案', body: '突然のご連絡失礼いたします。弊社サービスのご案内いたします。' },
    { id: 'b1', threadId: 'b', to: [ME], subject: '個人的な相談', body: '相談があります' },
    { id: 'c1', threadId: 'c', bulk: true, listId: '<news.shop.example>' },
    { id: 'd1', threadId: 'd', from: '佐藤 <sato@example.co.jp>' },
    { id: 'e1', threadId: 'e', labels: ['SPAM'] },
  );
  assert.equal((await s.list()).length, 0);
  assert.equal(s.inquiryStore.mails.length, 0, '差出人と件名も残さない');
  assert.equal((await s.inquiries.skippedMails(o)).items.length, 0);
  // 会社のグループを通ったものは、配信の見出しがあっても見る
  await s.look({ id: 'g1', threadId: 'g', bulk: true, listId: '<inquiry.example.co.jp>', from: `'客' via 問い合わせ <${BOX}>`, replyTo: 'guest@customer.example' });
  const [i] = await s.list();
  assert.equal(i?.from.email, 'guest@customer.example', 'グループが差出人を書き換えても、返信先からお客様を読む');
});

test('AI が読めなかったものは残さず、次の見回りで見る。決まった言葉では見分けない', async () => {
  const s = setup();
  await s.start();
  await s.filing.start(o, BOX);
  s.state.llm = { name: 'gemini', complete: async () => { throw new Error('混み合っています'); } } as unknown as LlmProvider;
  await s.look({ id: 'm1', threadId: 't1' });
  assert.equal((await s.list()).length, 0);
  assert.equal((await s.store.thread(o, 't1'))?.inquirySeen, '');
  s.state.llm = new StubLlmProvider();
  await s.look();
  assert.equal((await s.list()).length, 1);
  assert.equal((await s.store.thread(o, 't1'))?.inquirySeen, 'm1');
});

test('続き: 本人の返事が会話の履歴に入り「返事をする」が済みになる。お客様の返事も足す', async () => {
  const s = setup();
  await s.start();
  await s.filing.start(o, BOX);
  await s.look({ id: 'm1', threadId: 't1' });
  await s.look({ id: 'm2', threadId: 't1', from: `田中 <${ME}>`, to: ['guest@customer.example'], labels: ['SENT'], body: '土曜も開いています。' });
  const id = (await s.list())[0]!.id;
  let d = await s.inquiries.detail(o, id);
  assert.deepEqual(d!.events.map((e) => [e.direction, e.createdByName]), [['in', '田中'], ['out', '田中']]);
  assert.ok(d!.tasks.every((t) => t.doneAt), '「返事をする」が済み');
  await s.look({ id: 'm3', threadId: 't1', body: 'ありがとうございます。駐車場はありますか。' });
  d = await s.inquiries.detail(o, id);
  assert.equal(d!.events.length, 3);
  assert.equal((await s.list()).length, 1);
  assert.equal((await s.store.thread(o, 't1'))?.inquirySeen, 'm3');
});

test('ほかの人: 要約は見えるが、メールは開けず、返事の下書きもできない', async () => {
  const s = setup();
  await s.start();
  await s.filing.start(o, BOX);
  await s.look({ id: 'm1', threadId: 't1', body: '土曜は開いていますか。詳しくは添付のとおりです。' });
  const id = (await s.list())[0]!.id;
  const mine = (await s.inquiries.detail(o, id))!;
  const theirs = (await s.inquiries.detail(other, id))!;
  assert.deepEqual(mine.replyBy, { name: '田中', mine: true, threadId: 't1' });
  assert.deepEqual(theirs.replyBy, { name: '田中', mine: false, threadId: null });
  assert.equal(theirs.events[0]!.mail, null, 'メールの番号を渡さない');
  assert.equal(theirs.events[0]!.summary, mine.events[0]!.summary);
  const ev = mine.events[0]!.id;
  assert.match((await s.inquiries.mailOf(o, ev) as { body: string }).body, /添付のとおり/);
  assert.match((await s.inquiries.mailOf(other, ev) as { error: string }).error, /届いた本人だけ/);
  assert.match((await s.inquiries.draftReply(other, id, '') as { error: string }).error, /田中さんのメールに届いたもの/);
  assert.match((await s.inquiries.draftReply(o, id, '') as { error: string }).error, /メールの画面から/);
});

test('同じ 1 通は二重に足さない: 窓口のアカウントが先に入れたもの（10 分以内・同じ差出人と件名）', async () => {
  const s = setup();
  await s.start();
  await s.filing.start(o, BOX);
  const id = await s.inquiryStore.create(T, { from: { name: '客', company: '', phone: '', email: 'guest@customer.example' }, contactId: null, channel: 'mail', category: '質問', summary: '窓口から', source: '不明', temperature: 'normal', receivedBy: 'mailbox', createdBy: 'mailbox' });
  const at = new Date(Date.parse(s.now()) + 16 * MIN);
  await s.inquiryStore.logMail(T, { messageId: 'box-1', threadId: 'box-t', direction: 'in', status: 'inquiry', inquiryId: id, from: 'Guest@customer.example', subject: '営業時間について', to: BOX, reason: '', receivedAt: new Date(at.getTime() - 9 * MIN).toISOString() });
  await s.look({ id: 'm1', threadId: 't1' });
  assert.equal((await s.list()).length, 1);
  assert.equal((await s.inquiryStore.events(T, id)).length, 0, '足さない');
  const same = (date: string) => s.inquiryStore.sameMail(T, { from: 'guest@customer.example', subject: '営業時間について', date }, 'u1');
  assert.equal(await same(at.toISOString()), id);
  assert.equal(await same(new Date(at.getTime() + 5 * MIN).toISOString()), null, '10 分より離れていれば別のメール');
});

test('同じ 1 通は二重に足さない: 利用者の受信トレイから先に入ったものを、窓口のアカウントも読んだ', async () => {
  MockMailbox.clear();
  const s = setup();
  await s.start();
  await s.filing.start(o, BOX);
  await s.look({ id: 'm1', threadId: 't1' });
  const before = (await s.list())[0]!;
  assert.equal(await s.inquiries.connectMailbox({ tenantId: T, userId: 'u2' }, { email: BOX, refreshToken: null }), null);
  const at = (await s.inquiries.detail(o, before.id))!.events[0]!.at;
  MockMailbox.deliver(BOX, { id: 'box-1', from: '客 <guest@customer.example>', fromAddress: 'guest@customer.example', to: [BOX], subject: '営業時間について', date: at, body: '土曜は開いていますか。' });
  await s.inquiries.ingest(T);
  assert.equal((await s.inquiries.detail(o, before.id))!.events.length, 1);
  assert.equal((await s.list()).filter((i) => i.from.email === 'guest@customer.example').length, 1);
  assert.ok(s.inquiryStore.mails.some((m) => m.messageId === 'box-1' && m.inquiryId === before.id), '窓口のスレッドは、その問い合わせの続きになる');
  assert.match((await s.filing.ask(other, 'inquiry@', 'inquiry@ も問い合わせに残して', null)).text, /田中さんがすでに/);
  await s.filing.stop(o, null);
  assert.match((await s.filing.ask(o, 'inquiry@', 'inquiry@ も問い合わせに残して', null)).text, /窓口のアカウントがすでに/);
  MockMailbox.clear();
});

test('1 通だけ足す: 宛先を頼んでいなくても残り、その後のやり取りも足す', async () => {
  const s = setup();
  s.add({ id: 'm1', threadId: 't1', to: [ME], subject: '新サービスのご提案' });
  await s.start();
  assert.match(await s.filing.add(o, null), /どのメールのことか/);
  assert.match(await s.filing.add(o, 't1'), /会社の問い合わせに残しました[\s\S]*\/inquiries\//);
  assert.match(await s.filing.add(o, 't1'), /すでに会社の問い合わせに残っています/);
  await s.look({ id: 'm2', threadId: 't1', to: [ME], body: 'その後いかがですか。' });
  const [i] = await s.list();
  assert.equal((await s.inquiries.detail(o, i!.id))!.events.length, 2);
});

test('やめる: 残したものはそのままで、次から残さない。使えなくなったら止めて 1 度だけ知らせる', async () => {
  const s = setup();
  await s.start();
  await s.filing.start(o, BOX);
  await s.look({ id: 'm1', threadId: 't1' });
  assert.deepEqual(await s.filing.kept(o), ['inquiry@']);
  assert.match(await s.filing.stop(o, 'sales@'), /残していません/);
  assert.match(await s.filing.stop(o, null), /「inquiry@」に届いたものを、会社の問い合わせに残すのをやめました/);
  await s.look({ id: 'm2', threadId: 't1' }, { id: 'n1', threadId: 't2' });
  const items = await s.list();
  assert.equal(items.length, 1);
  assert.equal((await s.inquiries.detail(o, items[0]!.id))!.events.length, 1);

  await s.filing.start(o, BOX);
  s.state.settings = { ...s.state.settings, inquiries: { ...s.state.settings.inquiries, enabled: false } };
  await s.look({ id: 'p1', threadId: 't3' });
  await s.look({ id: 'q1', threadId: 't4' });
  assert.deepEqual(await s.filing.kept(o), []);
  assert.equal(s.notes.filter((n) => /残すのを止めました/.test(n.title)).length, 1);
});

test('秘書の言い回し: 残す・やめる・このメールも。カテゴリーの直しとは分ける', () => {
  const kind = (m: string) => { const c = mailCommand(m); return c ? [c.kind, 'address' in c ? c.address : null] : null; };
  for (const m of ['inquiry@ に来たものは、会社の問い合わせにも残して', 'ｉｎｑｕｉｒｙ＠ に届いたメールは問い合わせの記録に残してください', 'inquiry@example.co.jp 宛ては問合せに記録して']) assert.equal(kind(m)?.[0], 'inquiryKeep', m);
  assert.deepEqual(kind('問い合わせに残すのをやめて'), ['inquiryStop', null]);
  assert.deepEqual(kind('inquiry@ を問い合わせに残すのはもうやめて'), ['inquiryStop', 'inquiry@']);
  assert.deepEqual(kind('このメールも問い合わせに残して'), ['inquiryAdd', null]);
  assert.deepEqual(kind('このメールも問い合わせに入れて'), ['inquiryAdd', null]);
  assert.notEqual(kind('inquiry@ に来たメールは問い合わせにして')?.[0], 'inquiryKeep', 'カテゴリーの直し');
  assert.equal(kind('問い合わせを残して'), null, '問い合わせの記録の業務への頼み');
  for (const m of ['はい', 'はい、お願いします', 'いいです', 'OK', '大丈夫です', 'はい、残してください']) assert.equal(inquiryAnswer(m), 'yes', m);
  for (const m of ['いいえ', 'やめて', 'やっぱりいい']) assert.equal(inquiryAnswer(m), 'no', m);
  for (const m of ['明日の予定は？', 'はいしゃの予約を入れて', '残っている仕事は？']) assert.equal(inquiryAnswer(m), null, m);
  assert.match(mailLessonsText([], ['inquiry@']), /「inquiry@」に届いたものは、会社の問い合わせにも残しています/);
});

test('秘書: 会話で確かめてから始める。ほかのことを言われたら、聞いたことは忘れる', async () => {
  const s = setup();
  s.add({ id: 'm1', threadId: 't1' });
  await s.start();
  const secretary = new Secretary({ repo: s.repo, llm: new StubLlmProvider(), connector: new MockWorkspaceConnector(), agents: [], mail: s.service });
  const say = async (m: string) => (await secretary.respond(T, 'u1', m)).text;
  assert.match(await say('inquiry@ に来たものは、会社の問い合わせにも残して'), /2 人）みんなに見えるようになります。よいですか/);
  assert.match(await say('いいえ'), /残しません/);
  assert.deepEqual(await s.filing.kept(o), []);
  await say('inquiry@ に来たものは、会社の問い合わせにも残して');
  await say('こんにちは');
  await say('はい');
  assert.deepEqual(await s.filing.kept(o), [], '間にほかの話が入ったら始めない');
  await say('inquiry@ に来たものは、会社の問い合わせにも残して');
  assert.match(await say('はい、お願いします'), /これから「inquiry@」に届いた問い合わせは/);
  assert.deepEqual(await s.filing.kept(o), ['inquiry@']);
  assert.match(await say('メールについて何を覚えてる？'), /「inquiry@」に届いたものは、会社の問い合わせにも残しています/);
  assert.match(await say('問い合わせに残すのをやめて'), /やめました/);
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 1 つの宛先に 1 人・窓口の分と混ざらない・ほかの会社から見えない。Google の切断で番号だけを消す', { url: APP, migration: 311, ready: (c) => c.query('select address from inquiry_inboxes limit 0') }, async () => {
  const [A, B] = ['t-alpha', 't-beta'];
  const store = new PostgresInquiryStore(APP);
  const copies = new PostgresGoogleCopies(APP);
  const c = new pg.Client({ connectionString: APP });
  await c.connect();
  const tag = `f${Date.now()}`;
  const [me, them, box] = [`u-me-${tag}`, `u-ot-${tag}`, `box-${tag}@example.co.jp`];
  await c.query(`select set_config('app.tenant_id', $1, false)`, [A]);
  let id = '';
  try {
    for (const u of [me, them]) await c.query('insert into users (id, tenant_id, email, display_name) values ($1, $2, $3, $4)', [u, A, `${u}@x.example`, '確かめ']);
    assert.equal(await store.takeInbox(A, box, me), true);
    assert.equal(await store.takeInbox(A, box, them), false);
    assert.deepEqual((await store.inboxes(A, me)).map((b) => b.address), [box]);
    assert.equal((await store.inboxes(B)).some((b) => b.address === box), false, 'ほかの会社からは見えない');

    id = await store.create(A, { from: { name: '客', company: '', phone: '', email: `${tag}@customer.example` }, contactId: null, channel: 'mail', category: '質問', summary: '用件', source: '不明', temperature: 'normal', receivedBy: me, createdBy: me });
    const at = '2027-01-01T00:00:00.000Z';
    const mail = { messageId: `m-${tag}`, threadId: `t-${tag}`, to: box, userId: me };
    await store.addEvent(A, id, { direction: 'in', channel: 'mail', summary: '用件', body: null, createdBy: me, at, mail });
    await store.logMail(A, { ...mail, direction: 'in', status: 'inquiry', inquiryId: id, from: `客 <${tag}@customer.example>`, subject: tag, reason: '', receivedAt: at });
    const [ev] = await store.events(A, id);
    assert.equal(ev?.inbox?.userId, me);
    assert.equal(ev?.mail?.threadId, mail.threadId);

    assert.equal((await store.seenMail(A, [mail.messageId])).size, 0, '窓口の「見たメール」には入らない');
    assert.equal(await store.inquiryOfThread(A, mail.threadId), null);
    assert.equal(await store.inquiryOfThread(A, mail.threadId, me), id);
    assert.deepEqual([...await store.followedThreads(A, me, [mail.threadId, 'none'])], [[mail.threadId, { inquiryId: id, to: box }]]);
    assert.equal((await store.followedThreads(A, them, [mail.threadId])).size, 0);
    assert.equal(await store.inboxSeen(A, me, { id: 'x', date: at, direction: 'in' }), true, '番号が変わっても、届いた時刻で分かる');
    assert.equal(await store.inboxSeen(A, me, { id: 'x', date: at, direction: 'out' }), false);
    const same = (date: string, user: string | null, t = A) => store.sameMail(t, { from: `${tag}@customer.example`, subject: tag, date }, user);
    assert.equal(await same('2027-01-01T00:09:00.000Z', null), id);
    assert.equal(await same('2027-01-01T00:09:00.000Z', them), id);
    assert.equal(await same('2027-01-01T00:09:00.000Z', me), null, '自分の分とは比べない');
    assert.equal(await same('2027-01-01T00:11:00.000Z', null), null);
    assert.equal(await same('2027-01-01T00:09:00.000Z', null, B), null);

    await copies.purgeUser(A, me);
    const [after] = await store.events(A, id);
    assert.equal(after?.summary, '用件', '要約は残る');
    assert.equal(after?.mail, null, 'メールをたどる番号は消える');
    assert.equal(after?.inbox?.userId, me);
    assert.deepEqual(await store.inboxes(A, me), []);
    assert.equal((await store.followedThreads(A, me, [mail.threadId])).size, 0);
    assert.equal(await store.inboxSeen(A, me, { id: mail.messageId, date: at, direction: 'in' }), true, 'つなぎ直しても二重に入らない');
  } finally {
    if (id) await store.delete(A, id).catch(() => undefined);
    await c.query('delete from inquiry_mail_messages where mail_user_id = any($1)', [[me, them]]).catch(() => undefined);
    await c.query('delete from users where id = any($1)', [[me, them]]).catch(() => undefined);
    await c.end();
  }
});
