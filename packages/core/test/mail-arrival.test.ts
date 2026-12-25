/**
 * @file メールを届いた宛先で分ける（仕様書 第9.5.1.1.3節、ADR-0215）の単体テスト。
 *
 * 届いた宛先の決め方（別名・グループ・`+`・決めない場合）、カテゴリーと並べ方、宛先ごとの直しと重さ、返事の CC、
 * 会社の Google グループを通ったメールを配信とみなさないこと（本人の一覧と窓口のアカウント）、秘書の言い回しを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS } from '@m2office/shared';
import {
  MailService, MailWatch, MemoryMailStore, MockWorkspaceConnector, Secretary, StubLlmProvider, arrivalOf, describeLesson, groupLessonFor, isCompanyGroup, mailCategoryText, mailCommand,
  resolveArrival, type LlmProvider, type MailHead, type Repository,
} from '../src/index.js';
import { toItem } from '../src/inquiries/mailbox.js';

const T = 't-arrive';
const U = 'u-arrive';
const o = { tenantId: T, userId: U };
const ME = 'tanaka@example.co.jp';
/** 個人向けのメールのドメイン。 */
const PERSONAL = 'gmail.com';
const NONE: ReadonlySet<string> = new Set();

/** 見回りに、決めたメールだけを渡す。 */
function setup(mails: Partial<MailHead>[], opts: { primary?: string[]; colleagues?: string[] } = {}) {
  const user = { id: U, tenantId: T, email: ME, displayName: '田中', status: 'active', roles: ['member'] };
  const repo = {
    findUserById: async () => user,
    listUsers: async () => [user, ...(opts.colleagues ?? []).map((email, i) => ({ ...user, id: `c${i}`, email }))],
    getUserSettings: async () => DEFAULT_USER_SETTINGS,
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS,
    getGoogleConnection: async () => null,
    createNotification: async () => undefined,
    getRun: async () => null,
    listRunApprovals: async () => [],
  } as unknown as Repository;
  const heads = new Map<string, MailHead[]>();
  const add = (m: Partial<MailHead>) => {
    const threadId = m.threadId ?? `t${heads.size + 1}`;
    heads.set(threadId, [{
      id: `m-${threadId}`, threadId, from: '客 <guest@customer.example>', to: ['inquiry@example.co.jp'], cc: [], subject: '営業時間について', snippet: 'ご教示ください',
      receivedAt: new Date().toISOString(), labels: ['INBOX'], bulk: false, listId: '', ...m,
    }]);
  };
  mails.forEach(add);
  let changed: string[] = [];
  const mail = {
    ...new MockWorkspaceConnector().mail,
    historyStart: async () => '1',
    historySince: async () => ({ historyId: '2', threadIds: changed }),
    threadIdsOf: async (_p: unknown, q: string) => (q.includes('in:sent') ? [] : q.includes('category:primary') ? opts.primary ?? [...heads.keys()] : [...heads.keys()]),
    threadHeads: async (_p: unknown, id: string) => heads.get(id) ?? [],
    thread: async () => [],
  };
  const store = new MemoryMailStore();
  const llm = new StubLlmProvider();
  const watch = new MailWatch({ store, repo, mail, llmFor: async () => llm, isMock: () => true });
  const service = new MailService({ store, repo, mail, watch, llmFor: async () => llm });
  let clock = Date.now();
  /** あとから届いたことにして、もう一度見回る。 */
  const arrive = async (m: Partial<MailHead>) => { add(m); changed = [m.threadId!]; clock += 16 * 60_000; await watch.runFor(o, new Date(clock)); };
  return { store, watch, service, arrive, start: () => watch.runFor(o, new Date(clock), true) };
}

test('届いた宛先: 会社のアドレスが 1 つだけ残るときに決める。決まらなければ決めない', () => {
  const at = (to: string[], cc: string[] = [], listId: string | undefined = '', colleagues = NONE) => arrivalOf({ to, cc, ...(listId === undefined ? {} : { listId }) }, ME, colleagues);
  assert.deepEqual(at(['窓口 <Inquiry@example.co.jp>']), { address: 'inquiry@example.co.jp', kind: 'alias' });
  assert.deepEqual(at(['info@example.co.jp'], [], '<info.example.co.jp>'), { address: 'info@example.co.jp', kind: 'group' });
  assert.equal(at([ME, 'inquiry@example.co.jp']), null, '本人の本来のアドレスにも届いた');
  assert.equal(at(['inquiry@example.co.jp', 'sales@example.co.jp']), null, '2 つ以上残る');
  assert.equal(at(['someone@other.example']), null, '会社のアドレスが無い');
  assert.equal(at([]), null);
  assert.equal(at(['sato@example.co.jp'], [], '', new Set(['sato@example.co.jp'])), null, '同僚宛ての写し');
  assert.deepEqual(at(['tanaka+shop@example.co.jp']), { address: 'tanaka+shop@example.co.jp', kind: 'alias' });
  assert.equal(arrivalOf({ to: ['inquiry@example.co.jp'], cc: [] }, ME, NONE)?.kind, 'unknown', '見出しを返さないつなぎでは分からない');
  assert.equal(arrivalOf({ to: [`someone@${PERSONAL}`], cc: [], listId: '' }, `me@${PERSONAL}`, NONE), null, '個人向けのドメインは会社のものとみなさない');
});

test('会社のグループ: List-Id が会社のドメインのものだけ。似た名前のドメインは会社のものとみなさない', () => {
  assert.equal(isCompanyGroup('Info <info.example.co.jp>', 'example.co.jp'), true);
  assert.equal(isCompanyGroup('<news.shop.example>', 'example.co.jp'), false);
  assert.equal(isCompanyGroup('<info.badexample.co.jp>', 'example.co.jp'), false);
  assert.equal(isCompanyGroup('', 'example.co.jp'), false);
  assert.equal(isCompanyGroup('<info.example.co.jp>', ''), false);
});

test('別名に届いたメールは、用途のカテゴリーに入り、1 通でも並ぶ。返事の CC に別名を入れず、差出人は本来のアドレス', async () => {
  const { start, service } = setup([{ threadId: 'q1', cc: ['partner@customer.example'] }, { threadId: 'me1', to: [ME], subject: '打ち合わせ' }]);
  await start();
  const v = await service.overview(o);
  assert.deepEqual(v.categories.map((c) => [c.name, c.count]), [['問い合わせ', 1]]);
  const hit = v.reply.find((x) => x.threadId === 'q1');
  assert.equal(hit?.arrivedTo, 'inquiry@example.co.jp');
  assert.equal(hit?.category?.name, '問い合わせ');
  assert.equal(v.reply.find((x) => x.threadId === 'me1')?.arrivedTo, null);
  const d = await service.detail(o, 'q1');
  assert.deepEqual(d?.recipients, { to: ['客 <guest@customer.example>'], cc: ['partner@customer.example'] });
  assert.equal(d?.sender, ME);
});

test('会社のグループを通ったメールは、配信の見出しがあっても振り分け、「フォーラム」に入っていても並べる。CC にグループを残す', async () => {
  const group = { to: ['info@example.co.jp'], bulk: true, listId: '<info.example.co.jp>' };
  const { start, service, store } = setup([
    { threadId: 'g1', ...group }, { threadId: 'n1', to: [ME], bulk: true, listId: '<news.shop.example>' },
    { threadId: 'f1', to: ['ml@other.example'], bulk: true, listId: '<ml.other.example>' },
    { threadId: 'p1', ...group, labels: ['INBOX', 'CATEGORY_PROMOTIONS'] },
  ], { primary: ['n1', 'p1'] });
  await start();
  assert.equal((await store.thread(o, 'g1'))?.group, 'reply', '宣伝にしない');
  assert.equal((await store.thread(o, 'n1'))?.group, 'promo', 'ふつうのメールマガジンは、いままでどおり宣伝');
  assert.equal((await store.thread(o, 'p1'))?.group, 'promo', 'Gmail がプロモーションに入れたものは宣伝');
  assert.equal(await store.thread(o, 'f1'), null, '社外のメーリングリストは並べない');
  assert.deepEqual((await service.detail(o, 'g1'))?.recipients.cc, ['info@example.co.jp']);
});

test('宛先ごとの直し: 1 回で覚え、並んでいるものもすぐ直し、次から推論の答えより先にする', async () => {
  const { start, service, arrive, store } = setup([{ threadId: 'q1' }]);
  await start();
  await service.categoryRequest(o, 'inquiry@ に来たメールはお客様の声にして');
  const name = async (id: string) => { const t = await store.thread(o, id); return (await store.categories(o)).find((c) => c.id === t?.categoryId)?.name ?? null; };
  assert.equal(await name('q1'), 'お客様の声');
  await arrive({ threadId: 'q2' });
  assert.equal(await name('q2'), 'お客様の声');
  assert.ok((await service.lessonsView(o)).some((l) => l.text === 'inquiry@example.co.jp に届いたメールは「お客様の声」（あなたの直し）'));
  await service.categoryRequest(o, 'inquiry@ のは宣伝でいい');
  assert.equal((await store.thread(o, 'q1'))?.group, 'promo');
  await arrive({ threadId: 'q3' });
  assert.equal((await store.thread(o, 'q3'))?.group, 'promo');
  assert.equal(await service.forgetLessonsAbout(o, 'inquiry@'), 2, '「inquiry@ のことは忘れて」で消える');
});

test('重さ: 差出人への直しを、宛先への直しより先にする', () => {
  const at = new Date().toISOString();
  const row = (keyType: 'from' | 'to', keyValue: string, target: string) => ({ id: keyType, kind: 'group' as const, keyType, keyValue, target, source: 'told' as const, subject: '', hits: [], firstAt: at, lastAt: at, usedAt: at });
  const lessons = [row('to', 'info@example.co.jp', 'promo'), row('from', 'guest@customer.example', 'reply')];
  assert.equal(groupLessonFor(lessons, 'guest@customer.example', '', 'example.co.jp', new Date(), 'info@example.co.jp')?.target, 'reply');
  assert.equal(groupLessonFor(lessons, 'x@other.example', '', 'example.co.jp', new Date(), 'info@example.co.jp')?.target, 'promo');
  assert.equal(groupLessonFor(lessons, 'x@other.example', '', 'example.co.jp', new Date()), null, '届いた宛先が無ければ当てない');
  assert.match(describeLesson(lessons[0]!), /^info@example\.co\.jp に届いたメール/);
});

test('宛先の読み取り: 会社のドメインで、頼みに書かれたものだけを使う', () => {
  assert.equal(resolveArrival('inquiry@', 'inquiry@ に来たメールは問い合わせにして', ME), 'inquiry@example.co.jp');
  assert.equal(resolveArrival('Inquiry@example.co.jp', 'Inquiry@example.co.jp 宛ては問い合わせ', ME), 'inquiry@example.co.jp');
  assert.equal(resolveArrival('sales@', 'inquiry@ 宛ては問い合わせ', ME), null, '頼みに無い');
  assert.equal(resolveArrival('news@shop.example', 'news@shop.example のは宣伝でいい', ME), null, '会社のアドレスではない');
  assert.equal(resolveArrival('tanaka@', 'tanaka@ 宛ては仕事', ME), null, '本人の本来のアドレス');
});

test('見出しを返さないつなぎ（MCP）では、前に分かった種類を使う。分からなければ CC に残す', async () => {
  const s = setup([{ threadId: 'q1' }]);
  await s.start();
  await s.arrive({ threadId: 'q2', listId: undefined });
  await s.arrive({ threadId: 'q3', listId: undefined, to: ['sales@example.co.jp'] });
  assert.deepEqual((await s.store.thread(o, 'q2'))?.recipients.cc, [], '前に別名と分かっている');
  assert.deepEqual((await s.store.thread(o, 'q3'))?.recipients.cc, ['sales@example.co.jp']);
});

test('見出しを返さないつなぎ（MCP）でも、前にグループと分かっている宛先なら「フォーラム」のメールを並べる', async () => {
  const s = setup([{ threadId: 'g1', to: ['info@example.co.jp'], bulk: true, listId: '<info.example.co.jp>' }], { primary: [] });
  await s.start();
  await s.arrive({ threadId: 'g2', to: ['info@example.co.jp'], listId: undefined });
  await s.arrive({ threadId: 'g3', to: ['sales@example.co.jp'], listId: undefined });
  assert.equal((await s.store.thread(o, 'g2'))?.arrivedTo, 'info@example.co.jp');
  assert.equal(await s.store.thread(o, 'g3'), null, '種類の分からない宛先は、推測で並べない');
});

test('秘書: 届いた宛先とカテゴリーの問いに、推論を呼ばずに一覧から答える。合うメールが無いカテゴリーの問いは、ふつうの読み取りに回す', async () => {
  const { start, service } = setup([{ threadId: 'q1' }, { threadId: 'me1', to: [ME], subject: '打ち合わせ' }]);
  await start();
  const read: string[] = [];
  const llm = { name: 'fake', complete: async (req: { messages: { content: unknown }[] }) => { read.push(String(req.messages[0]?.content ?? '')); return { text: 'none', tokensUsed: 1 }; } } as unknown as LlmProvider;
  const repo = {
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, getUserSettings: async () => DEFAULT_USER_SETTINGS,
    findUserById: async () => ({ id: U, email: ME, displayName: '田中', roles: ['member'] }),
    listMemories: async () => [], listUserCompartments: async () => [], listConversationsOfDay: async () => [], searchKnowledge: async () => ({ hits: [], rewrites: [] }),
    appendAudit: async () => undefined, appendConversation: async () => undefined,
  } as unknown as Repository;
  const s = new Secretary({ repo, llm, connector: new MockWorkspaceConnector(), agents: [], mail: service });
  for (const [ask, want] of [['inquiry@ に何か届いた？', /「inquiry@」に届いたメールが 1 件/], ['問い合わせのメール来てる？', /「問い合わせ」のメールが 1 件/]] as const) {
    assert.match((await s.respond(T, U, ask)).text, want);
  }
  assert.equal(read.length, 0, '推論を呼ばない');
  await s.respond(T, U, '採用のメール来てる？');
  assert.ok(read.length > 0, '合うメールが無ければ、読み取りに回す');
});

test('秘書の言い回し: 届いた宛先の直しと、届いたかの問い。差出人の話とは分ける', async () => {
  for (const m of ['inquiry@ に来たメールは問い合わせにして', 'recruit@ 宛ては採用', 'info@ のは宣伝でいい', 'info@example.co.jp に届いたメールは問い合わせに入れて']) assert.equal(mailCommand(m)?.kind, 'teach', m);
  assert.deepEqual(mailCommand('inquiry@ に何か届いた？'), { kind: 'categoryAsk', words: 'inquiry@' });
  assert.deepEqual(mailCommand('inquiry@ にメール来てる？'), { kind: 'categoryAsk', words: 'inquiry@' });
  assert.deepEqual(mailCommand('問い合わせのメール来てる？'), { kind: 'categoryAsk', words: '問い合わせ', soft: true });
  assert.equal(mailCommand('今日のメール来てる？'), null);
  assert.equal(mailCommand('sato@other.example に来週の予定を送って'), null);
  assert.equal(mailCommand('sato@other.example に見積を送って'), null);
  const { start, service } = setup([{ threadId: 'q1' }, { threadId: 'me1', to: [ME] }]);
  await start();
  const r = await service.findByCategory(o, 'inquiry@');
  assert.deepEqual(r.items.map((x) => x.threadId), ['q1']);
  assert.match(mailCategoryText('inquiry@', r.category, r.items), /「inquiry@」に届いたメールが 1 件/);
});

test('窓口のアカウント: 会社のグループを通ったメールは、一斉の配信とみなさない', () => {
  const mail = (headers: Record<string, string>) => toItem({
    id: 'x', threadId: 'x', payload: { headers: Object.entries({ From: '客 <guest@customer.example>', To: 'contact@example.co.jp', ...headers }).map(([name, value]) => ({ name, value })) },
  } as Parameters<typeof toItem>[0], 'info@example.co.jp');
  assert.equal(mail({ 'List-ID': '<contact.example.co.jp>', Precedence: 'list', 'List-Unsubscribe': '<mailto:x@example.co.jp>' }).bulk, false);
  assert.equal(mail({ 'List-ID': '<news.shop.example>' }).bulk, true);
  assert.equal(mail({ 'List-ID': '<contact.example.co.jp>', 'Auto-Submitted': 'auto-replied' }).bulk, true, '自動の返信は、グループを通っても問い合わせにしない');
});
