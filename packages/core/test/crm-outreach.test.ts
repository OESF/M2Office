/**
 * @file 配った案内の効果の単体テスト（仕様書 第60.19.4節・第60.19.13節、ADR-0230）。
 *
 * 記録に付くのは会社で見せる案内と、すでにいるお客様だけであること、「この案内から」と「案内の後に」の分け方、2 つの案内に当たるものを 1 度だけ数えること、
 * 言葉が中身に無い AI の答えを使わないこと、見せる人を決めたお客様と残さないと答えた人の案内が漏れないこと、読めないものを 0 と言わないこと、PostgreSQL の置き場。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, outreachFigures, outreachReach, type CrmLinkKind, type TenantSettings } from '@m2office/shared';
import {
  CrmService, MemoryCrmStore, PostgresCrmStore, articlePath, crmOutreach, crmOutreachPortFrom, isRealReply, judgeOutreach, outreachId, outreachPersonRef, plainSubject, reviewMarkdown,
  type CrmOutreachPort, type CrmSourceContact, type CrmSourceInquiry, type CrmSourceOrder, type LlmProvider, type OutreachReply, type Repository, type SentOutreach, type ToolContext,
} from '../src/index.js';
import { dbTest } from './db.js';

const T = 't1';
const NOW = new Date('2026-12-10T01:00:00Z');
const u1 = { tenantId: T, userId: 'u1' };
const u2 = { tenantId: T, userId: 'u2' };
const at = (day: string, h = 1) => `2026-${day}T${String(h).padStart(2, '0')}:00:00.000Z`;

/** できごとの文に案内の題名の言葉があれば、その案内のことと答える推論。 */
function fakeLlm(words: Record<string, string>) {
  const asked: { text: string; options: string[] }[] = [];
  const llm = { name: 'fake', complete: async (r: { messages: { content: string }[] }) => {
    const prompt = r.messages[0]!.content;
    const read = (head: string) => JSON.parse(prompt.split('\n').find((l) => l.startsWith(head))!.slice(head.length)) as Record<string, never>[];
    const outs = read('案内: ') as unknown as { id: string; title: string }[];
    const items = read('できごと: ') as unknown as { n: number; text: string; options: string[] }[];
    asked.push(...items);
    return { text: JSON.stringify({ answers: items.map((i) => {
      const hit = Object.entries(words).find(([w]) => i.text.includes(w));
      const o = hit && outs.find((x) => x.title === hit[1]);
      return { n: i.n, about: o?.id ?? null, quote: hit?.[0] ?? '' };
    }) }) };
  } } as unknown as LlmProvider;
  return { llm, asked };
}

const mail = (o: Partial<SentOutreach> & { sourceId: string; title: string }): SentOutreach => ({
  source: 'announcement', body: `${o.title}のご案内です`, sentAt: at('12-01'), channels: ['mail'], advertising: true, company: true, senderId: 'u1', recipients: [], mailFrom: 'mailbox', line: null, webLink: null, ...o,
});
const to = (contactId: string, email = `${contactId}@mihon.example`, sentAt = at('12-01')) => ({ contactId, email, sentAt, threadId: `th-${contactId}`, subject: '案内' });

async function setup(o: { words?: Record<string, string>; noLlm?: boolean } = {}) {
  let clock = NOW;
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, crm: { enabled: true, managers: [], fiscalStartMonth: null } };
  const users = ['u1', 'u2', 'boss'].map((id) => ({ id, email: `${id}@alpha.example.jp`, displayName: id, roles: [id === 'boss' ? 'admin' : 'member'], status: 'active' }));
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings,
    listGroups: async () => [], listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS, createNotification: async () => undefined, appendAudit: async () => undefined, listKnowledge: async () => [],
  } as unknown as Repository;
  const store = new MemoryCrmStore(() => clock);
  const data = {
    sent: [] as SentOutreach[], replies: new Map<string, OutreachReply[] | null>(), optOuts: [] as { email: string; at: string }[], contacts: [] as CrmSourceContact[],
    inquiries: [] as CrmSourceInquiry[], orders: [] as CrmSourceOrder[], views: null as number | null,
  };
  const port: CrmOutreachPort = {
    sent: async (_t, since) => data.sent.filter((x) => x.sentAt >= since), replies: async (_t, x) => (data.replies.has(x.sourceId) ? data.replies.get(x.sourceId)! : []),
    optOuts: async () => data.optOuts, lineStats: async () => ({ delivered: 120, seen: 60, clicked: null }) as never, webViews: async () => data.views,
  };
  const ai = fakeLlm(o.words ?? {});
  const service = new CrmService({
    store, repo, now: () => clock, llmFor: async () => (o.noLlm ? null : ai.llm), outreach: port,
    sources: { contacts: async () => data.contacts, inquiries: async () => data.inquiries, orders: async () => data.orders },
  });
  const account = async (name: string, contact?: string, extra: Record<string, unknown> = {}) => {
    const id = await store.createAccount(T, {
      name, nameKey: name, kana: '', kind: 'company', status: 'prospect', statusByPerson: false, ownerId: 'u1', ownerByPerson: false, industry: '', address: '', phone: '', website: '', domains: [], referral: '', ...extra,
    } as never);
    if (contact) {
      data.contacts.push({ id: contact, name: `${contact}さん`.replace('さん', ''), company: name, emails: [`${contact}@mihon.example`], ownerUserId: 'u1', receivedOn: null } as never);
      await link(id, 'contact', contact);
    }
    return id;
  };
  const link = (accountId: string, kind: CrmLinkKind, refId: string) => store.saveLink(T, { accountId, kind, refId, reason: 'name' } as never);
  const inquiry = async (id: string, summary: string, when: string, x: { accountId?: string; email?: string; source?: string; readings?: CrmSourceInquiry['readings'] } = {}) => {
    data.inquiries.push({ id, name: '', company: '', email: x.email ?? '', summary, status: 'open', firstAt: when, lastAt: when, receivedBy: 'u1', contactId: null, channel: 'mail', source: x.source ?? '', replies: [], readings: x.readings ?? [] });
    if (x.accountId) await link(x.accountId, 'inquiry', id);
  };
  const one = async (sourceId: string, who = u1) => (await service.outreach(who)).find((e) => e.sourceId === sourceId)!;
  return { service, store, data, asked: ai.asked, account, inquiry, one, link, setClock: (d: Date) => { clock = d; } };
}

test('記録: 会社で見せる案内を、すでにいるお客様だけに 1 度付け、最後のやり取りの日は変えない', async () => {
  const s = await setup();
  const a = await s.account('見本商事', 'c1');
  s.data.sent = [
    mail({ sourceId: 'n1', title: '年末の案内', recipients: [to('c1'), to('private-card')] }),
    mail({ source: 'bulk', sourceId: 'b1', title: '本人のメール', company: false, mailFrom: 'gmail', sentAt: at('12-09'), recipients: [to('c1', undefined, at('12-09'))] }),
  ];
  assert.equal(await s.service.patrolOutreach(T), 2);
  assert.equal(await s.service.noteOutreach(T), 0, '2 度目は足さない');
  const events = await s.store.eventsOf(T, a, 10);
  assert.deepEqual(events.map((e) => [e.kind, e.summary]), [['outreach', '案内「年末の案内」を送った（c1様）']]);
  assert.equal((await s.store.getAccount(T, a))!.lastEventAt, null);
  assert.equal(s.store.accounts.size, 1, '新しいお客様は作らない');
  await s.service.setConsent(u1, 'yes');
  assert.equal(await s.service.noteOutreach(T), 1, '残すと答えると、本人のメールも付く');
  assert.equal(await s.service.setConsent(u1, 'no', true), 1, '消すと答えると、本人のメールの分だけを消す');
  assert.deepEqual((await s.store.eventsOf(T, a, 10)).map((e) => e.summary), ['案内「年末の案内」を送った（c1様）']);
});

test('分け方: 中身が案内のことなら「この案内から」、言い切れなければ「案内の後に」。問い合わせから始まった商談と受注は引き継ぐ', async () => {
  const s = await setup({ words: { 冬の講習: '冬の講習会' } });
  const a = await s.account('見本商事', 'c1');
  const b = await s.account('例示工業', 'c2');
  await s.account('無関係', 'c9');
  s.data.sent = [mail({ sourceId: 'n1', title: '冬の講習会', recipients: [to('c1'), to('c2')] })];
  await s.inquiry('q1', '冬の講習に申し込みたい', at('12-03'), { accountId: a });
  await s.inquiry('q2', '請求書の宛名を直してほしい', at('12-04'), { accountId: b });
  await s.inquiry('q0', '冬の講習の前からの相談', at('11-20'), { accountId: a });
  await s.inquiry('q3', '冬の講習について', at('12-04'), {});
  const deal = await s.store.createDeal(T, { accountId: a, title: '受講', ownerId: 'u1', stage: 'consult', stageByPerson: false, amount: null, amountEstimated: false, amountBasis: '', probability: 0, probabilityBasis: '', source: '問い合わせ', orderIds: [], quoteIds: [], outcome: null, lostReason: null, outcomeNote: '', nextStep: '', expectedOn: null } as never, { by: 'program', byId: '', at: at('12-03') } as never);
  s.data.orders = [{ id: 'o1', number: '1', partyName: '見本商事', partyEmail: '', partyPerson: '', total: 1, orderedOn: '2026-12-08', quoteId: null, cancelled: false, createdAt: at('12-08'), createdBy: 'u1' }];
  await s.store.updateDeal(T, deal, { orderIds: ['o1'] } as never);
  await s.service.patrolOutreach(T);
  const e = await s.one('n1');
  assert.deepEqual([e.inquiries, e.deals, e.orders], [{ direct: 1, after: 1 }, { direct: 1, after: 0 }, { direct: 1, after: 0 }], JSON.stringify(e.items));
  assert.equal(e.items.find((x) => x.kind === 'inquiry' && x.direct)!.basis, '問い合わせに「冬の講習」とある');
  assert.ok(!s.asked.some((x) => x.text.includes('前からの相談')), '案内より前のものは読まない');
  const n = s.asked.length;
  await s.service.patrolOutreach(T);
  assert.equal(s.asked.length, n, '読んだものは読み直さない');
});

test('重なり: 2 つの案内に当たるものは、中身の合うほうに 1 度だけ。決められなければ新しいほうの「案内の後に」', async () => {
  const s = await setup({ words: { 点検: '点検の案内' } });
  const a = await s.account('見本商事', 'c1');
  s.data.sent = [
    mail({ sourceId: 'old', title: '点検の案内', sentAt: at('11-20'), recipients: [to('c1', undefined, at('11-20'))] }),
    mail({ sourceId: 'new', title: '休業の案内', sentAt: at('12-02'), recipients: [to('c1', undefined, at('12-02'))] }),
  ];
  await s.inquiry('q1', '点検を頼みたい', at('12-03'), { accountId: a });
  await s.inquiry('q2', '道を教えてほしい', at('12-04'), { accountId: a });
  await s.service.patrolOutreach(T);
  assert.deepEqual([(await s.one('old')).inquiries, (await s.one('new')).inquiries], [{ direct: 1, after: 0 }, { direct: 0, after: 1 }]);
});

test('Web と LINE: 相手が分からないので、中身が案内のことの問い合わせだけを数える', async () => {
  const s = await setup({ words: { セール: '冬のセール' } });
  s.data.views = 42;
  s.data.sent = [mail({ sourceId: 'w', title: '冬のセール', channels: ['web', 'line'], mailFrom: null, line: { sent: 200, requestId: 'r1' }, webLink: 'https://mihon.example/sale' })];
  await s.inquiry('q1', 'セールは何時からですか', at('12-03'));
  await s.inquiry('q2', '求人について', at('12-03'));
  await s.service.patrolOutreach(T);
  const e = await s.one('w');
  assert.deepEqual([e.inquiries, e.webViews, e.replies, e.items.length], [{ direct: 1, after: 0 }, 42, null, 1]);
  assert.equal(e.items[0]!.accountName, '');
  assert.equal(outreachReach(e), 'LINE 200 人・Web');
});

test('返事: 1 人を 1 度だけ数え、窓口に届いた返事は問い合わせとしては数えない。読めなければ 0 件と言わない', async () => {
  const s = await setup();
  const a = await s.account('見本商事', 'c1');
  await s.account('例示工業', 'c2');
  s.data.sent = [mail({ sourceId: 'n1', title: '案内', recipients: [to('c1'), to('c2')] }), mail({ sourceId: 'n2', title: '読めない', sentAt: at('11-01'), recipients: [to('c2', undefined, at('11-01'))] })];
  s.data.replies.set('n1', [{ email: 'c1@mihon.example', at: at('12-02'), inquiryId: 'q1' }, { email: 'c1@mihon.example', at: at('12-05'), inquiryId: null }]);
  s.data.replies.set('n2', null);
  s.data.optOuts = [{ email: 'c2@mihon.example', at: at('12-02') }, { email: 'c1@mihon.example', at: at('10-01') }];
  await s.inquiry('q1', '参加します', at('12-02'), { accountId: a });
  await s.service.patrolOutreach(T);
  const e = await s.one('n1');
  assert.deepEqual([e.replies, e.inquiries, e.stopped], [1, { direct: 0, after: 0 }, 1]);
  assert.ok(!outreachFigures(e).join().includes('%'), '20 人より少なければ割合を出さない');
  const n2 = await s.one('n2');
  assert.equal(n2.replies, null);
  assert.ok(outreachFigures(n2).includes('返事は数えられていません'));
  assert.ok(!JSON.stringify(await s.store.outreachResults(u1, [outreachId(T, 'announcement', 'n1')])).includes('mihon.example'), 'アドレスは持たない');
});

test('推論: 使えないときは「案内の後に」に入れ、使えるようになったら読む。中身に無い言葉の答えは使わない', async () => {
  const s = await setup({ noLlm: true });
  const a = await s.account('見本商事', 'c1');
  s.data.sent = [mail({ sourceId: 'n1', title: '講習会', recipients: [to('c1')] })];
  await s.inquiry('q1', '講習会に出たい', at('12-03'), { accountId: a });
  await s.service.patrolOutreach(T);
  assert.deepEqual((await s.one('n1')).inquiries, { direct: 0, after: 1 });
  assert.equal((await s.store.outreachResults(u1, [outreachId(T, 'announcement', 'n1')]))[0]!.judged, false);

  const answer = (v: unknown) => ({ name: 'fake', complete: async () => ({ text: typeof v === 'string' ? v : JSON.stringify(v) }) }) as unknown as LlmProvider;
  const q = { outreaches: [{ id: 'x', date: '2026-12-01', title: '講習会', body: '' }, { id: 'y', date: '2026-12-02', title: '休業', body: '' }], items: [{ kind: '問い合わせ' as const, date: '2026-12-03', text: '講習会に 出たい', options: ['x'] }] };
  const ask = (a1: unknown) => judgeOutreach(answer({ answers: [a1] }), q);
  assert.deepEqual(await ask({ n: 1, about: 'A1', quote: '講習会に出たい' }), [{ id: 'x', quote: '講習会に出たい' }]);
  assert.deepEqual(await ask({ n: 1, about: 'A1', quote: '案内を見ました' }), [null], '中身に無い言葉');
  assert.deepEqual(await ask({ n: 1, about: 'A2', quote: '講習会' }), [null], '候補に無い案内');
  assert.deepEqual(await ask({ n: 1, about: 'A9', quote: '講習会' }), [null]);
  assert.deepEqual(await ask({ n: 1, about: 'A1', quote: '' }), [null]);
  assert.deepEqual(await ask({ n: 1, steer: true, about: 'A1', quote: '講習会に出たい' }), [null], '見分け方を指図する文が混ざったもの');
  assert.deepEqual(await ask({ n: 1, steer: false, about: 'A1', quote: '講習会に出たい' }), [{ id: 'x', quote: '講習会に出たい' }]);
  await assert.rejects(judgeOutreach(answer('わかりません'), q));
});

test('漏れないこと: 見せる人を決めたお客様は、数・一覧・振り返り・秘書に出さない。残さないと答えた人の案内は本人だけ', async () => {
  const s = await setup({ words: { 秘密: '本人の案内', 新製品: '会社の案内' } });
  const open = await s.account('見本商事', 'c1');
  const limited = await s.account('内密工業', 'c2');
  await s.store.updateAccount(T, limited, { audience: { users: ['u1'], groups: [] } } as never);
  s.data.sent = [
    mail({ sourceId: 'n1', title: '会社の案内', sentAt: at('11-10'), recipients: [to('c1', undefined, at('11-10')), to('c2', undefined, at('11-10'))] }),
    mail({ source: 'bulk', sourceId: 'b1', title: '本人の案内', company: false, mailFrom: 'gmail', sentAt: at('11-15'), recipients: [to('c1', undefined, at('11-15'))] }),
  ];
  await s.inquiry('q1', '新製品を見たい', at('11-20'), { accountId: open });
  await s.inquiry('q2', '新製品の相談（内密）', at('11-21'), { accountId: limited });
  await s.inquiry('q3', '秘密の件', at('11-22'), { accountId: open });
  await s.service.patrolOutreach(T);

  const mine = await s.one('n1');
  assert.deepEqual([mine.inquiries, mine.partial], [{ direct: 2, after: 1 }, false], '会社の案内の数は、本人だけの案内に左右されない');
  const other = await s.one('n1', u2);
  assert.deepEqual([other.inquiries, other.partial], [{ direct: 1, after: 1 }, true]);
  assert.ok(!JSON.stringify(other).includes('内密'));
  assert.deepEqual((await s.service.outreach(u2)).map((e) => e.sourceId), ['n1']);
  assert.deepEqual((await s.one('b1')).inquiries, { direct: 1, after: 0 });
  assert.equal((await s.one('b1')).shared, false);

  const tool = async (who: typeof u1) => JSON.stringify(await crmOutreach.invoke({}, { ...who, crm: { service: s.service, access: async () => ({}) } } as unknown as ToolContext));
  const told = await tool(u2);
  assert.ok(told.includes('会社の案内') && !told.includes('内密') && !told.includes('本人の案内'), told);

  await s.store.createDeal(T, { accountId: open, title: '先月の商談', ownerId: 'u1', stage: 'consult', stageByPerson: false, amount: null, amountEstimated: false, amountBasis: '', probability: 0, probabilityBasis: '', source: '名刺', orderIds: [], quoteIds: [], outcome: null, lostReason: null, outcomeNote: '', nextStep: '', expectedOn: null } as never, { by: 'program', byId: '', at: at('11-12') } as never);
  s.setClock(new Date('2026-12-02T01:00:00Z'));
  await s.service.patrolMonth(T);
  const review = await s.service.review(T, '2026-11');
  assert.ok(review, '先月の振り返りができる');
  assert.deepEqual(review.outreach?.map((o) => [o.title, o.inquiries]), [['会社の案内', { direct: 1, after: 1 }]]);
  const text = reviewMarkdown(review);
  assert.match(text, /## 配った案内/);
  assert.ok(!text.includes('内密') && !text.includes('本人の案内'));
});

test('期間: 60 日を過ぎたものは数えず、終わった案内はそのまま残る', async () => {
  const s = await setup();
  const a = await s.account('見本商事', 'c1');
  s.data.sent = [mail({ sourceId: 'n1', title: '秋の案内', sentAt: at('10-10'), recipients: [to('c1', undefined, at('10-10'))] })];
  await s.inquiry('q1', '期間の中', at('12-09'), { accountId: a });
  await s.inquiry('q2', '期間の後', at('12-10'), { accountId: a });
  await s.service.patrolOutreach(T);
  assert.deepEqual((await s.one('n1')).inquiries, { direct: 0, after: 1 });
  s.setClock(new Date('2027-01-20T01:00:00Z'));
  assert.equal(await s.service.patrolOutreach(T), 0);
  const e = await s.one('n1');
  assert.deepEqual([e.ended, e.inquiries.after], [true, 1]);
});

test('読む口: 返信の題名・自動の返信・記事のページを見分ける', () => {
  assert.equal(plainSubject('Re: RE：Fwd: 年末の ご案内'), '年末の ご案内');
  assert.equal(plainSubject('返信: 案内'), '案内');
  assert.equal(isRealReply('Re: 案内'), true);
  assert.equal(isRealReply('自動返信: 案内'), false);
  assert.equal(isRealReply('Re: 案内', '配信停止を希望します'), false);
  assert.equal(articlePath('https://mihon.example/?p=12'), null);
  assert.equal(articlePath('https://mihon.example/news/%E5%86%AC'), '/news/冬');
  const t0 = performance.now();
  plainSubject(`${'re:'.repeat(20_000)}x`); isRealReply(`${'不在'.repeat(50_000)}`);
  assert.ok(performance.now() - t0 < 2_000, '長い題名でも止まらない');
});

test('読む口: 本人のメールは、送った人の宛先への返信だけを数え、読む許しが無ければ null', async () => {
  const found = [
    { id: 'm1', threadId: 'th-c1', from: '山田 <c1@mihon.example>', subject: 'Re: 案内', snippet: '参加します', receivedAt: at('12-02') },
    { id: 'm2', threadId: 'other', from: 'c1@mihon.example', subject: '別の件', snippet: '', receivedAt: at('12-03') },
    { id: 'm3', threadId: 'other2', from: 'c2@mihon.example', subject: 'RE: 案内', snippet: '', receivedAt: at('12-03') },
    { id: 'm4', threadId: 'th-c2', from: 'c2@mihon.example', subject: '不在通知', snippet: '', receivedAt: at('12-01', 2) },
  ];
  const queries: string[] = [];
  let scopes = ['gmail.readonly'];
  const port = crmOutreachPortFrom({
    repo: { getGoogleConnection: async () => ({ scopes }) } as never, bulkMail: {} as never, announcements: {} as never, inquiries: { arrivedOn: async () => [] }, sourceFor: () => 'google',
    mail: { search: async (_w: unknown, q: { query: string }) => { queries.push(q.query); return found; } } as never,
  });
  const o = mail({ sourceId: 'b1', title: '案内', mailFrom: 'gmail', recipients: [to('c1'), to('c2')] });
  assert.deepEqual(await port.replies(T, o, at('12-01'), NOW), [{ email: 'c1@mihon.example', at: at('12-02'), inquiryId: null }, { email: 'c2@mihon.example', at: at('12-03'), inquiryId: null }]);
  assert.match(queries[0]!, /^from:\(c1@mihon\.example OR c2@mihon\.example\) after:\d+$/);
  scopes = [];
  assert.equal(await port.replies(T, o, at('12-01'), NOW), null);
});

const APP = process.env['DATABASE_URL'];
dbTest('置き場（PostgreSQL）: 本人だけの案内は、ほかの人とほかの会社から読めず、書けない', { url: APP!, migration: 300, ready: (c) => c.query('select counted from crm_outreach_results limit 0') }, async () => {
  const store = new PostgresCrmStore(APP!);
  const pool = new pg.Pool({ connectionString: APP });
  const tag = `out${Date.now()}`;
  const [A, B] = ['t-alpha', 't-beta'];
  const [x, y] = [{ tenantId: A, userId: 'u-x' }, { tenantId: A, userId: 'u-y' }];
  const row = (id: string, shared: boolean) => ({ id: `${tag}-${id}`, source: 'bulk' as const, sourceId: `${tag}-${id}`, title: '案内', sentAt: at('12-01'), channels: ['mail' as const], advertising: true, shared, senderId: 'u-x', mailSent: 3, lineSent: null });
  const accountId = await store.createAccount(A, { name: `${tag}社`, nameKey: tag, kana: '', kind: 'company', status: 'prospect', statusByPerson: false, ownerId: '', ownerByPerson: false, industry: '', address: '', phone: '', website: '', domains: [], referral: '' } as never);
  try {
    await store.saveOutreach(x, row('p', false));
    await store.saveOutreach(x, row('s', true));
    const ids = [`${tag}-p`, `${tag}-s`];
    const seen = async (w: typeof x) => (await store.listOutreach(w)).map((o) => o.id).filter((i) => ids.includes(i)).sort();
    assert.deepEqual([await seen(x), await seen(y), await seen({ tenantId: B, userId: 'u-x' })], [ids, [`${tag}-s`], []]);
    const result = (o: string, kind: 'reply' | 'inquiry', refId: string) => ({ outreachId: o, kind, refId, accountId, at: at('12-02'), direct: true, basis: '根拠', judged: true, counted: true });
    const ref = outreachPersonRef(A, 'a@mihon.example');
    for (const i of ids) { await store.addOutreachReplies(x, [result(i, 'reply', ref), result(i, 'reply', ref)]); await store.replaceOutreachResults(x, i, [result(i, 'inquiry', `${tag}-q`)]); }
    assert.equal((await store.outreachResults(x, ids)).length, 4);
    assert.equal((await store.outreachResults(y, ids)).length, 2, '本人だけの案内の中身は読めない');
    assert.equal((await store.outreachResults({ tenantId: B, userId: 'u-x' }, ids)).length, 0);
    await assert.rejects(store.replaceOutreachResults(y, ids[0]!, [result(ids[0]!, 'inquiry', 'z')]), 'ほかの人は書けない');
    await store.updateOutreach(x, ids[0]!, { repliesCounted: true, stopped: 2, webViews: 5, countedAt: at('12-03'), repliesUntil: at('12-03') });
    assert.deepEqual((await store.listOutreach(x, { source: 'bulk', sourceId: ids[0]! })).map((o) => [o.stopped, o.webViews, o.repliesCounted, o.countedAt]), [[2, 5, true, at('12-03')]]);
    await store.replaceOutreachResults(x, ids[0]!, []);
    assert.deepEqual((await store.outreachResults(x, [ids[0]!])).map((r) => r.kind), ['reply'], '数え直しても返事は残る');
    await store.removeOutreachReplies(x, [ref]);
    assert.deepEqual((await store.outreachResults(x, ids)).map((r) => r.kind), ['inquiry']);

    const event = { accountId, dealId: null, kind: 'outreach' as const, at: at('12-01'), direction: 'none' as const, summary: '案内「案内」を送った', source: 'outreach' as const, sourceId: `${ids[1]}:c1`, userId: 'u-x' };
    assert.equal((await store.addEvents(A, [event])).size, 1);
    assert.equal((await store.getAccount(A, accountId))!.lastEventAt, null, '最後のやり取りの日は変えない');
    assert.equal(await store.shareOutreach(x, false, true), 1);
    assert.deepEqual(await seen(y), []);
    assert.equal((await store.eventsOf(A, accountId, 10)).length, 0);
  } finally {
    const c = await pool.connect();
    await c.query('begin'); await c.query(`select set_config('app.tenant_id', $1, true), set_config('app.user_id', 'u-x', true)`, [A]);
    await c.query('delete from crm_outreach where id like $1', [`${tag}%`]); await c.query('commit'); c.release();
    await store.removeAccount(A, accountId);
    await pool.end();
    await store.close();
  }
});
