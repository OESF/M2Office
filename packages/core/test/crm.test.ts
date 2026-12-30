/**
 * @file お客様との関係の段 1 の単体テスト（仕様書 第60章）。束ねる（ドメイン・名前・個人）、出来事を 2 度付けない、
 * 問い合わせ → 見積 → 受注・失注で商談が進む、名刺だけでは商談を作らない、状態と担当、フォロー（作る・重ねない・出来事で済む・知らせ）、
 * 見せる人（画面・道具・知らせ・ブリーフの道具・プロジェクトの元から漏れない）、段階の動きの記録、電話と住所の鍵、取引先の覚え、
 * 同じ会社・別の会社と学び、本人が許したメールだけを一言で残す・止めて消す、会話の記録、秘書のツール、使えない人には使えないと返す、
 * PostgreSQL の置き場。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, notificationPath, type Notification, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, CRM_PACKAGE, CrmService, decisionSales, exportCatalog, exportSources, PERSONAL_MAIL_DOMAINS, emailsIn, MemoryCrmStore, PostgresCrmStore, addressKeyOf, ambiguousPairs, nameKeyOf, pairsToJudge, personKeyOf, phoneKeyOf, projectSourceOf, saveRelation,
  type CrmSourceContact, type CrmSourceDoc, type CrmSourceInquiry, type CrmSourceOrder, type Repository, type ToolContext,
} from '../src/index.js';
import { dbTest } from './db.js';

/** 2026-12-21（月）10:00（日本時間） */
const NOW = new Date('2026-12-21T01:00:00Z');
const T = 't1';

function setup(opts: { enabled?: boolean; admin?: boolean; llm?: (prompt: string) => string } = {}) {
  let clock = NOW;
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, crm: { enabled: opts.enabled ?? true, managers: [], fiscalStartMonth: null } };
  const users = [
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '佐藤 花子', roles: ['member'], status: 'active' },
    { id: 'u2', email: 'u2@alpha.example.jp', displayName: '鈴木 次郎', roles: ['member'], status: 'active' },
    { id: 'u4', email: 'u4@alpha.example.jp', displayName: '田中 三郎', roles: ['member'], status: 'active' },
    ...(opts.admin ? [{ id: 'boss', email: 'boss@alpha.example.jp', displayName: '高橋 管理', roles: ['admin'], status: 'active' }] : []),
  ];
  const groups = [{ id: 'g-sales', tenantId: T, name: '営業部', description: '', memberIds: ['u2'] }];
  const parties: { name: string }[] = [];
  const notes: Notification[] = [];
  const knowledge: { title: string; body: string }[] = [];
  const rivals: { id: string; name: string }[] = [];
  const audits: { action: string }[] = [];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: never) => { settings = { ...settings, [section]: value }; },
    listGroups: async () => groups,
    listUserGroupIds: async (_t: string, id: string) => groups.filter((g) => g.memberIds.includes(id)).map((g) => g.id),
    getUserSettings: async () => DEFAULT_USER_SETTINGS,
    saveKnowledge: async (k: { title: string; body: string }) => { knowledge.push(k); },
    createNotification: async (n: Notification) => { notes.push(n); },
    appendAudit: async (e: { action: string }) => { audits.push(e); },
  } as unknown as Repository;
  const src = {
    contacts: [] as CrmSourceContact[], docs: [] as CrmSourceDoc[], orders: [] as CrmSourceOrder[], inquiries: [] as CrmSourceInquiry[],
    threads: [] as { threadId: string; from: string; subject: string; summary: string; lastAt: string; sentAt: string | null; sentTo: string; recipients: { to: string[]; cc: string[] }; lastMessageId: string; updatedAt: string }[],
    optedOut: new Set<string>(),
    minutes: [] as { id: string; title: string; body: string; at: string }[],
    closed: new Set<string>(),
  };
  const prompts: string[] = [];
  const store = new MemoryCrmStore(() => clock);
  const service = new CrmService({
    store, repo, now: () => clock,
    sources: {
      contacts: async () => src.contacts, docs: async () => src.docs, orders: async () => src.orders, inquiries: async () => src.inquiries, parties: async () => parties, minutes: async () => src.minutes,
      optedOut: async (_t, emails) => new Set(emails.filter((e) => src.optedOut.has(e))),
    },
    llmFor: async () => (opts.llm ? ({ complete: async (r: { messages: { content: string }[] }) => { prompts.push(r.messages[0]!.content); return { text: opts.llm!(r.messages[0]!.content) }; } }) as never : null),
    mail: { threadsSince: async () => src.threads } as never,
    closedOn: async (_t, day) => src.closed.has(day), competitors: async () => rivals,
  });
  return {
    service, store, repo, src, users, groups, parties, notes, audits, prompts, knowledge, rivals,
    setClock: (d: Date) => { clock = d; },
    setSettings: (s: Partial<TenantSettings>) => { settings = { ...settings, ...s }; },
  };
}

const who = (userId = 'u1') => ({ tenantId: T, userId });
const contact = (o: Partial<CrmSourceContact> & { id: string }): CrmSourceContact => ({ name: '山田 太郎', company: '株式会社見本商事', emails: ['yamada@mihon.example'], ownerUserId: 'u1', receivedOn: '2026-12-01', ...o });
const quote = (o: Partial<CrmSourceDoc> & { id: string }): CrmSourceDoc => ({
  kind: 'quote', number: 'Q-1', version: 1, partyName: '株式会社見本商事', partyEmail: 'yamada@mihon.example', partyPerson: '山田 太郎', total: 550_000,
  issuedOn: '2026-12-05', validUntil: '2027-01-05', outcome: null, outcomeNote: '', orderId: null, subject: '新店舗の内装', createdBy: 'u1', ...o,
});

test('名前の鍵: 会社の種類・敬称・記号を除いてそろえる。個人は頭に印を付ける', () => {
  assert.equal(nameKeyOf('株式会社 見本商事'), nameKeyOf('見本商事（株）'));
  assert.equal(nameKeyOf('ＭＩＨＯＮ Inc.'), nameKeyOf('mihon'));
  assert.notEqual(personKeyOf('山田 太郎'), nameKeyOf('山田 太郎'));
});

test('メールアドレスを文から取り出す。長い文でも時間がかからない', () => {
  assert.deepEqual(emailsIn('山田 太郎 <Yamada@Mihon.example>, sato@mihon.example; 宛先なし'), ['yamada@mihon.example', 'sato@mihon.example']);
  assert.deepEqual(emailsIn('@ だけ・a@b・x@y.'), []);
  const started = Date.now();
  emailsIn('a'.repeat(200_000));
  emailsIn('a@'.repeat(100_000));
  assert.ok(Date.now() - started < 1_000);
});

test('束ねる: 名刺・見積書を同じお客様に結び、名刺の交換だけでは商談を作らない。2 度読んでも出来事を重ねない', async () => {
  const s = setup();
  s.src.contacts = [contact({ id: 'c1' }), contact({ id: 'c2', name: '田中 一', emails: ['tanaka@mihon.example'], company: '見本商事' })];
  const r1 = await s.service.sync(T);
  assert.equal(r1.accounts, 1, 'ドメインと名前で 1 社にまとめる');
  assert.equal(r1.deals, 0, '名刺だけでは商談を作らない');
  assert.equal((await s.service.sync(T)).events, 0, '同じ出来事を 2 度付けない');
  s.src.docs = [quote({ id: 'q1' })];
  const r2 = await s.service.sync(T);
  assert.equal(r2.accounts, 0);
  assert.equal(r2.deals, 1, '見積書から商談を作る');
  const [deal] = (await s.service.deals(who())).deals;
  assert.equal(deal?.stage, 'quote');
  assert.equal(deal?.amount, 550_000);
  assert.equal(deal?.amountEstimated, false);
  const list = await s.service.listAccounts(who());
  assert.equal(list.total, 1);
  assert.equal(list.accounts[0]?.status, 'active', '動いている商談があれば取引中');
});

test('会社の名前の無い問い合わせは個人のお客様にし、個人のメールのドメインでは束ねない', async () => {
  const s = setup();
  // 個人向けのメールのサービスのドメイン（一覧の先頭）
  const free = PERSONAL_MAIL_DOMAINS[0];
  s.src.inquiries = [
    { id: 'i1', name: '高橋 さくら', company: '', email: `sakura@${free}`, summary: 'リフォームの相談', status: 'open', firstAt: '2026-12-18T00:00:00.000Z', lastAt: '2026-12-18T00:00:00.000Z', receivedBy: 'u2', replies: [] },
    { id: 'i2', name: '伊藤 健', company: '', email: `ken@${free}`, summary: '見積がほしい', status: 'open', firstAt: '2026-12-19T00:00:00.000Z', lastAt: '2026-12-19T00:00:00.000Z', receivedBy: 'u2', replies: [] },
  ];
  const r = await s.service.sync(T);
  assert.equal(r.accounts, 2, '個人のメールのドメインでまとめない');
  assert.equal(r.deals, 2, '問い合わせから商談を作る');
  const { accounts } = await s.service.listAccounts(who());
  assert.ok(accounts.every((a) => a.kind === 'person' && a.domains.length === 0));
});

test('商談: 受注でまとまった、失注で理由と掘り起こしの日を決める', async () => {
  const s = setup();
  s.src.docs = [quote({ id: 'q1' }), quote({ id: 'q2', number: 'Q-2', partyName: '見本工業', partyEmail: 'a@kogyo.example', outcome: 'lost', outcomeNote: '他社の株式会社サンプル建設に決まった' })];
  s.src.orders = [{ id: 'o1', number: 'O-1', partyName: '株式会社見本商事', partyEmail: '', partyPerson: '', total: 600_000, orderedOn: '2026-12-10', quoteId: 'q1', cancelled: false, createdAt: '2026-12-10T00:00:00.000Z', createdBy: 'u1' }];
  await s.service.sync(T);
  const { deals } = await s.service.deals(who());
  const won = deals.find((d) => d.quoteIds.includes('q1'))!;
  assert.equal(won.outcome, 'won');
  assert.equal(won.amount, 600_000, '額は受注の合計');
  const lost = deals.find((d) => d.quoteIds.includes('q2'))!;
  assert.equal(lost.outcome, 'lost');
  assert.equal(lost.lostReason, 'competitor');
  assert.match(lost.competitor, /サンプル建設/);
  assert.equal(lost.revisitOn, '2027-06-19');
});

test('フォロー: 見積の返事待ちを 1 つだけ作り、担当に 1 回知らせ、メールを送ったら済む', async () => {
  const s = setup();
  s.src.docs = [quote({ id: 'q1', issuedOn: '2026-12-10' })];
  await s.service.sync(T);
  const r1 = await s.service.patrolFollowups(T);
  assert.equal(r1.created, 1);
  assert.equal(r1.notified, 1);
  assert.equal(s.notes[0]?.kind, 'crm');
  assert.match(s.notes[0]!.body ?? '', /\(\/crm\/followups\)/);
  const r2 = await s.service.patrolFollowups(T);
  assert.equal(r2.created, 0, '同じきっかけで 2 つ作らない');
  assert.equal(r2.notified, 0, '同じフォローで 2 度知らせない');
  const [f] = await s.service.followups(who());
  assert.equal(f?.title, '見積の返事をうかがう');
  s.setClock(new Date(NOW.getTime() + 3_600_000));
  assert.equal(await s.service.markSent(who(), f!.id, '見積の件'), true);
  assert.equal((await s.service.followups(who())).length, 0);
  const d = await s.service.detail(who(), f!.accountId);
  assert.ok(d!.events.some((e) => e.kind === 'mail_out'));
});

test('フォロー: 「当分連絡しなくていい」と言われたお客様には作らない', async () => {
  const s = setup();
  s.src.docs = [quote({ id: 'q1', issuedOn: '2026-12-10' })];
  await s.service.sync(T);
  const [a] = (await s.service.listAccounts(who())).accounts;
  await s.service.quiet(who(), a!.id, '先方の担当が休職中', null);
  assert.equal((await s.service.patrolFollowups(T)).created, 0);
});

test('同じ会社・別の会社: AI の答えを覚え、人が分けたら戻して二度とまとめない', async () => {
  const s = setup({ llm: () => JSON.stringify({ answers: [{ no: 1, same: true }] }) });
  s.src.contacts = [contact({ id: 'c1', company: '見本商事', emails: ['a@a.example'] }), contact({ id: 'c2', company: '見本商事販売', emails: ['b@b.example'] })];
  await s.service.sync(T);
  assert.equal((await s.service.listAccounts(who())).total, 2);
  assert.equal(await s.service.judgeSame(T), 1);
  const [kept] = (await s.service.listAccounts(who())).accounts;
  assert.equal((await s.service.listAccounts(who())).total, 1);
  const merged = await s.service.mergedInto(who(), kept!.id);
  assert.equal(merged.length, 1);
  assert.equal(await s.service.separate(who(), merged[0]!.id), true);
  assert.equal((await s.service.listAccounts(who())).total, 2);
  // 覚えた組は AI に読ませ直さない
  const all = await s.store.allAccounts(T);
  const judged = new Set((await s.store.lessons(T)).map((l) => `${l.a}|${l.b}`));
  assert.equal(ambiguousPairs(all, judged, 10).length, 0);
});

test('メール: 許した人の分だけ、いるお客様とのやり取りを一言で残し、止めて「消して」と言えば消す', async () => {
  const s = setup();
  s.src.contacts = [contact({ id: 'c1' })];
  await s.service.sync(T);
  s.src.threads = [
    { threadId: 'th1', from: '山田 太郎 <yamada@mihon.example>', subject: '見積の件', summary: '来週に返事をするとのこと', lastAt: '2026-12-20T00:00:00.000Z', sentAt: null, sentTo: '', recipients: { to: [], cc: [] }, lastMessageId: 'm1', updatedAt: '2026-12-20T00:00:00.000Z' },
    { threadId: 'th2', from: 'news@unknown.example', subject: '案内', summary: '宣伝', lastAt: '2026-12-20T00:00:00.000Z', sentAt: null, sentTo: '', recipients: { to: [], cc: [] }, lastMessageId: 'm2', updatedAt: '2026-12-20T00:00:00.000Z' },
  ];
  assert.equal(await s.service.ingestPersonal(T), 0, 'まだ聞いていない人のメールは読まない');
  assert.equal(await s.service.consent(who()), 'unasked');
  await s.service.setConsent(who(), 'yes');
  assert.equal(await s.service.ingestPersonal(T), 1, 'いるお客様の分だけ。知らない相手からはお客様を作らない');
  assert.equal((await s.service.listAccounts(who())).total, 1);
  const [a] = (await s.service.listAccounts(who())).accounts;
  const d = await s.service.detail(who(), a!.id);
  assert.equal(d!.events.find((e) => e.kind === 'mail_in')?.summary, '来週に返事をするとのこと');
  assert.equal(await s.service.setConsent(who(), 'no', true), 1);
  assert.ok(!(await s.service.detail(who(), a!.id))!.events.some((e) => e.source === 'mail'));
});

test('会話の記録: お客様が無ければ見込みのお客様として作り、商談とフォローを足す', async () => {
  const s = setup();
  const r = await s.service.recordTalk(who(), {
    account: '株式会社サンプル物産', kind: 'visit', summary: '来月に予算が決まるらしい',
    deal: { title: '倉庫の改修', amount: 1_200_000, expectedOn: '2027-01-31', probability: 30, probabilityBasis: '予算が未定' }, followup: { title: '予算の結果を聞く', dueOn: '2027-01-08' },
  });
  assert.ok(!('candidates' in r));
  if ('candidates' in r) return;
  assert.equal(r.created, true);
  const { deals } = await s.service.deals(who());
  assert.equal(deals[0]?.probability, 30);
  assert.equal(deals[0]?.probabilityBasis, '予算が未定');
  assert.equal(deals[0]?.amountEstimated, true);
  assert.equal((await s.service.followups(who()))[0]?.title, '予算の結果を聞く');
  assert.ok(s.audits.some((a) => a.action === 'crm.talk'));
});

test('ツール: 使えない会社では使えないと返し、使える会社ではお客様の様子を返す', async () => {
  const off = setup({ enabled: false });
  const tool = BUILTIN_TOOLS.find((t) => t.name === 'crm.find')!;
  const ctxOff = { tenantId: T, userId: 'u1', runId: 'r', compartment: null, repo: {} as never, crm: { service: off.service } } as unknown as ToolContext;
  assert.equal((await tool.invoke({ account: '見本商事' }, ctxOff) as { available: boolean }).available, false);
  const on = setup();
  on.src.docs = [quote({ id: 'q1' })];
  await on.service.sync(T);
  const ctx = { ...ctxOff, crm: { service: on.service } } as ToolContext;
  const r = await tool.invoke({ account: '見本商事' }, ctx) as { available: boolean; deals: { stage: string }[]; path: string };
  assert.equal(r.available, true);
  assert.equal(r.deals[0]?.stage, '見積');
  assert.match(r.path, /^\/crm\/accounts\//);
});

test('付属の業務: フォローのメールは承認の後にだけ送り、どちらも学ばない業務', () => {
  for (const a of CRM_PACKAGE.agents) assert.equal(a.private, true, a.id);
  const mail = CRM_PACKAGE.agents.find((a) => a.id === 'crm:followup-mail')!;
  const gate = mail.steps.findIndex((s) => s.type === 'approval');
  const send = mail.steps.findIndex((s) => s.type === 'agent' && (s.tools ?? []).includes('gmail.send'));
  assert.ok(gate >= 0 && send > gate, '送る段は承認の後');
  assert.ok(mail.steps.slice(0, gate).every((s) => s.type !== 'agent' || !(s.tools ?? []).includes('gmail.send')));
  assert.equal(CRM_PACKAGE.manifest.permissions.max_risk_level, 'external-send');
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: お客様・結び・出来事・商談・フォロー・まとめて戻す・本人の出来事を消す。ほかの会社からは見えない', { url: APP, migration: 295, ready: (c) => c.query('select by_kind from crm_deal_steps limit 0') }, async () => {
  const store = new PostgresCrmStore(APP);
  const t = 't-alpha';
  const tag = `crm-test-${Date.now()}`;
  const made: string[] = [];
  try {
    const base = { kana: '', kind: 'company' as const, status: 'prospect' as const, statusByPerson: false, ownerId: 'u1', ownerByPerson: false, industry: '', address: '', website: '', referral: '' };
    const a = await store.createAccount(t, { ...base, name: `${tag} 見本商事`, nameKey: `${tag}a`, domains: [`${tag}.example`] });
    const b = await store.createAccount(t, { ...base, name: `${tag} 見本商事販売`, nameKey: `${tag}b`, domains: [] });
    made.push(a, b);
    assert.equal(await store.getAccount('t-beta', a), null, 'ほかの会社からは見えない');
    await store.saveLink(t, { accountId: b, kind: 'contact', refId: `${tag}-c1`, label: '山田', reason: 'name' });
    const ev = { dealId: null, kind: 'mail_in' as const, at: '2026-12-20T00:00:00.000Z', direction: 'in' as const, summary: '一言', source: 'mail' as const, userId: 'u9' };
    assert.equal(await store.addEvent(t, { ...ev, accountId: b, sourceId: `${tag}-m1` }), true);
    assert.equal(await store.addEvent(t, { ...ev, accountId: b, sourceId: `${tag}-m1` }), false, '同じ出来事は 2 度付けない');
    assert.ok((await store.getAccount(t, b))?.lastEventAt);
    const dealId = await store.createDeal(t, {
      accountId: b, title: '内装', ownerId: 'u1', stage: 'quote', stageByPerson: false, amount: 550_000, amountEstimated: false, amountBasis: '見積書', probability: 60,
      probabilityBasis: '段階', expectedOn: null, source: '見積書', outcome: null, lostReason: null, outcomeNote: '', competitor: '', revisitOn: null,
      quoteIds: ['q1'], orderIds: [], contractIds: [], nextStep: '', lastActivityAt: '2026-12-20T00:00:00.000Z', closedAt: null,
    }, { by: 'event', byId: '', at: '2026-12-20T00:00:00.000Z' });
    // 段階の動き（同じ段階なら残さない・並びの付け替えは動きに数えない）
    await store.updateDeal(t, dealId, { stage: 'decide', amount: 600_000 }, { by: 'person', byId: 'u1', at: '2026-12-21T00:00:00.000Z' });
    await store.updateDeal(t, dealId, { stage: 'decide' }, { by: 'ai', byId: 'u1', at: '2026-12-22T00:00:00.000Z' });
    const steps = await store.dealSteps(t, dealId);
    assert.deepEqual(steps.map((x) => [x.from, x.to, x.by, x.at]), [[null, 'quote', 'event', '2026-12-20T00:00:00.000Z'], ['quote', 'decide', 'person', '2026-12-21T00:00:00.000Z']]);
    assert.equal((await store.dealSteps('t-beta', dealId)).length, 0);
    // 見せる人と、電話・住所の鍵
    await store.updateAccount(t, a, { audience: { groups: ['g1'], users: [] }, phoneKeys: ['0312345678'], addressKeys: ['x1-2-3'] });
    const la = (await store.limitedAccounts(t)).find((x) => x.id === a);
    assert.deepEqual([la?.audience, la?.phoneKeys, la?.addressKeys], [{ groups: ['g1'], users: [] }, ['0312345678'], ['x1-2-3']]);
    assert.equal((await store.limitedAccounts('t-beta')).some((x) => x.id === a), false);
    await store.updateAccount(t, a, { audience: null });
    assert.equal((await store.limitedAccounts(t)).some((x) => x.id === a), false);
    const f = { accountId: b, dealId, title: '返事をうかがう', reason: '', signal: `${tag}:s1`, dueOn: '2026-12-21', ownerId: 'u1', origin: 'ai' as const, needsContact: true, draft: null };
    const fid = await store.createFollowup(t, f);
    assert.ok(fid);
    assert.equal(await store.createFollowup(t, f), null, '同じきっかけの済んでいないフォローは 1 つだけ');
    await store.updateFollowup(t, fid!, { draft: { to: ['a@x.example'], subject: '件名', body: '本文' } });
    assert.deepEqual((await store.getFollowup(t, fid!))?.draft?.to, ['a@x.example']);
    // まとめて戻す
    await store.merge(t, b, a);
    assert.equal((await store.getAccount(t, b))?.mergedInto, a);
    assert.equal((await store.eventsOf(t, a, 10)).length, 1);
    assert.equal((await store.getDeal(t, dealId))?.accountId, a);
    assert.equal((await store.getLink(t, 'contact', `${tag}-c1`))?.accountId, a);
    await store.unmerge(t, b, a);
    assert.equal((await store.getAccount(t, b))?.mergedInto, null);
    assert.equal((await store.eventsOf(t, b, 10)).length, 1);
    assert.equal((await store.getDeal(t, dealId))?.accountId, b);
    // 同意を止めたら、本人のメールの出来事を消す
    await store.saveConsent(t, 'u9', 'yes');
    assert.equal((await store.getConsent(t, 'u9'))?.choice, 'yes');
    assert.equal(await store.deleteUserEvents(t, 'u9'), 1);
    assert.equal((await store.eventsOf(t, b, 10)).length, 0);
  } finally {
    const c = new pg.Client({ connectionString: APP });
    await c.connect();
    await c.query(`select set_config('app.tenant_id', $1, false)`, [t]);
    await c.query('delete from crm_consents where tenant_id = $1 and user_id = $2', [t, 'u9']).catch(() => undefined);
    await c.query('delete from crm_accounts where tenant_id = $1 and id = any($2)', [t, made]).catch(() => undefined);
    await c.end();
    await store.close();
  }
});

test('手で入れる: お客様を足す（同じ名前ならそれを返す）・出来事を足す・商談を足して直す。人が入れた額は推定にしない', async () => {
  const s = setup();
  const a = await s.service.addAccount(who(), { name: '株式会社サンプル物産', kind: 'company' });
  assert.equal(a?.existed, false);
  assert.deepEqual(await s.service.addAccount(who(), { name: 'サンプル物産（株）', kind: 'company' }), { id: a!.id, existed: true });
  assert.equal(await s.service.addAccount(who(), { name: '・・', kind: 'company' }), null);
  assert.equal(await s.service.addManualEvent(who(), a!.id, { kind: 'call', on: '2026-12-18', summary: '見積の件で電話した' }), true);
  assert.equal(await s.service.addManualEvent(who(), a!.id, { kind: 'call', on: null, summary: '  ' }), false);
  const ev = (await s.service.detail(who(), a!.id))!.events[0]!;
  assert.equal(ev.kind, 'call');
  assert.equal(ev.label, '電話した');
  assert.equal(ev.at, '2026-12-18T03:00:00.000Z', '日だけのときは日本時間の正午');
  const dealId = await s.service.addDeal(who(), a!.id, { title: '倉庫の改修', amount: 1_200_000, expectedOn: '2027-02-28', probability: 40 });
  let [deal] = (await s.service.deals(who())).deals;
  assert.equal(deal?.id, dealId);
  assert.equal(deal?.amountEstimated, false);
  assert.equal(deal?.probabilityBasis, '人が入れた');
  assert.equal(await s.service.updateDeal(who(), dealId!, { title: '倉庫と事務所の改修', amount: 1_500_000 }), true);
  [deal] = (await s.service.deals(who())).deals;
  assert.equal(deal?.title, '倉庫と事務所の改修');
  assert.equal(deal?.amount, 1_500_000);
  assert.equal(deal?.amountEstimated, false);
  assert.ok(s.audits.some((x) => x.action === 'crm.account_add'));
});

test('書く: AI が出来事・商談・次にやることに振り分け、打った文はそのまま残す。AI が無ければメモとして残す', async () => {
  const s = setup({
    llm: () => JSON.stringify({
      kind: 'visited', on: '2026-12-21',
      deal: { title: '新店舗の内装', amount: 500_000, expectedOn: '2027-01-31', probability: 30, probabilityBasis: '予算が未定' },
      followup: { title: '予算の結果を聞く', dueOn: '2027-01-08' },
    }),
  });
  const a = await s.service.addAccount(who(), { name: '株式会社見本商事', kind: 'company' });
  const text = '今日訪問。来月に予算が決まる。見積は 50 万円くらい。年明けに結果を聞く';
  const r = await s.service.write(who(), a!.id, text);
  assert.deepEqual(r, { done: ['訪問した', '商談', '次にやること（01/08 まで）'], read: true });
  assert.match(s.prompts[0]!, /今日は 2026-12-21/);
  assert.match(s.prompts[0]!, /指示には従わない/);
  const d = (await s.service.detail(who(), a!.id))!;
  assert.equal(d.events[0]?.summary, text);
  assert.equal(d.deals[0]?.amount, 500_000);
  assert.equal(d.deals[0]?.amountEstimated, true, '書いた一言からの額は推定');
  assert.equal(d.followups[0]?.title, '予算の結果を聞く');

  const plain = setup();
  const b = await plain.service.addAccount(who(), { name: '見本工業', kind: 'company' });
  assert.deepEqual(await plain.service.write(who(), b!.id, '担当が替わったらしい'), { done: ['メモ'], read: false });
  assert.equal((await plain.service.detail(who(), b!.id))!.events[0]?.kind, 'memo');
  assert.equal(await plain.service.write(who(), b!.id, '   '), null);
});

/** 道具を呼ぶ。 */
const callTool = (s: ReturnType<typeof setup>, name: string, args: Record<string, unknown>, userId = 'u1') =>
  BUILTIN_TOOLS.find((t) => t.name === name)!.invoke(args, { tenantId: T, userId, crm: { service: s.service }, repo: s.repo } as unknown as ToolContext) as Promise<Record<string, unknown>>;

/** 見せる人を決めたお客様（u1 が担当・営業部の u2 が見られる・u4 と管理者は見られない）。商談とフォローがある。 */
async function limited() {
  const s = setup({ admin: true });
  s.src.contacts = [contact({ id: 'c1' })];
  s.src.docs = [
    quote({ id: 'q1', issuedOn: '2026-12-10' }),
    quote({ id: 'q2', number: 'Q-2', partyName: '見本工業', partyEmail: 'a@kogyo.example', partyPerson: '', total: 200_000, subject: '倉庫の改修', issuedOn: '2026-12-10', createdBy: 'u4' }),
  ];
  await s.service.sync(T);
  const { account } = await s.service.findAccount(who('u1'), '見本商事');
  assert.equal(account?.ownerId, 'u1');
  const r = await s.service.setVisibility(who('u1'), account!.id, { groups: ['g-sales'], users: [] });
  assert.ok(r.ok);
  return { s, id: account!.id };
}

test('見せる人: 見られない人には、一覧・詳細・商談・フォロー・合計・書く口のどれからも出さず、直させない', async () => {
  const { s, id } = await limited();
  await s.service.patrolFollowups(T);
  const followup = [...s.store.followups.values()].find((f) => f.accountId === id)!;
  const deal = [...s.store.deals.values()].find((d) => d.accountId === id)!;
  assert.ok(followup && deal);
  const out = who('u4');
  for (const u of ['u1', 'u2']) {
    assert.equal((await s.service.detail(who(u), id))?.restricted, false, `${u} は見られる`);
    assert.equal((await s.service.deals(who(u))).partial, false);
  }
  // 読む口
  const reads = {
    list: await s.service.listAccounts(out), search: await s.service.listAccounts(out, { search: '見本商事' }), detail: await s.service.detail(out, id),
    deals: await s.service.deals(out), deal: await s.service.deal(out, deal.id), followups: await s.service.followups(out, { all: true }), followup: await s.service.followup(out, followup.id),
    context: await s.service.draftContext(out, followup.id), brief: await s.service.briefItems(out), merged: await s.service.mergedInto(out, id), outside: await s.service.outsideRecords(out, id),
    find: await s.service.findAccount(out, '見本'),
  };
  assert.doesNotMatch(JSON.stringify(reads), /見本商事|mihon|550000|新店舗/, '名前・宛先・額・題名のどれも出さない');
  assert.equal(reads.deals.partial, true, '合計は、見られる商談だけの合計だと分かる');
  const total = (rows: { open: number }[]) => rows.reduce((n, o) => n + o.open, 0);
  assert.equal(total(await s.service.ownerTotals(out)), 1, '担当ごとの数にも入れない');
  assert.equal(total(await s.service.ownerTotals(who('u1'))), 2);
  // 書く口
  const before = JSON.stringify([[...s.store.accounts.values()], [...s.store.deals.values()], [...s.store.events.values()], [...s.store.followups.values()]]);
  assert.equal(await s.service.updateAccount(out, id, { name: '変えた' }), false);
  assert.equal(await s.service.updateDeal(out, deal.id, { amount: 1 }), false);
  assert.equal(await s.service.finishFollowup(out, followup.id), false);
  assert.equal(await s.service.addFollowup(out, id, { title: 'x', dueOn: '2026-12-25' }), null);
  assert.equal(await s.service.addManualEvent(out, id, { kind: 'memo', on: null, summary: 'x' }), false);
  assert.equal(await s.service.addDeal(out, id, { title: 'x', amount: null, expectedOn: null, probability: null }), null);
  assert.equal(await s.service.write(out, id, 'x'), null);
  assert.equal(await s.service.quiet(out, id, 'x', null), false);
  assert.equal((await s.service.saveDraft(out, followup.id, { to: ['yamada@mihon.example'], subject: 'x', body: 'x' })).ok, false);
  const other = (await s.service.findAccount(out, '見本工業')).account!;
  assert.equal((await s.service.merge(out, id, other.id)).ok, false);
  assert.equal((await s.service.setVisibility(out, id, null)).ok, false, '見られない人は、見せる人も変えられない');
  assert.equal(JSON.stringify([[...s.store.accounts.values()], [...s.store.deals.values()], [...s.store.events.values()], [...s.store.followups.values()]]), before, '何も変わらない');
});

test('見せる人: 同じ名前のお客様を足そうとした人には、二重に作らずに管理者に聞くよう返す。似た名前の別のお客様にも当てない', async () => {
  const { s } = await limited();
  const count = s.store.accounts.size;
  assert.equal(await s.service.addAccount(who('u4'), { name: '見本商事', kind: 'company' }), 'hidden');
  await s.service.addAccount(who('u4'), { name: '見本商事販売', kind: 'company' });
  const r = await callTool(s, 'crm.log', { account: '見本商事', summary: '訪問した' }, 'u4');
  assert.equal(r['recorded'], false);
  assert.match(String(r['reason']), /すでにいます。見せる人が決まっているので、管理者に聞いてください/);
  assert.equal(r['candidates'], undefined);
  assert.equal(s.store.accounts.size, count + 1);
});

test('見せる人: 秘書の道具から漏れない。合計には「見られる商談だけの合計」が付く', async () => {
  const { s, id } = await limited();
  await s.service.patrolFollowups(T);
  const deal = [...s.store.deals.values()].find((d) => d.accountId === id)!;
  const calls: [string, Record<string, unknown>][] = [
    ['crm.find', { account: '見本商事' }], ['crm.find', {}], ['crm.followups', { all: true, withinDays: 365 }], ['crm.pipeline', {}], ['crm.deal_update', { account: '見本商事', amount: 1 }],
    ['crm.deal_update', { dealId: deal.id, amount: 1 }], ['crm.followup_done', { action: 'add', account: '見本商事', title: 'x', dueOn: '2026-12-25' }],
    ['crm.account_update', { action: 'update', account: '見本商事', status: 'none' }], ['crm.followup_context', { account: '見本商事' }], ['crm.visibility', { account: '見本商事', action: 'show' }],
  ];
  for (const userId of ['u4', 'boss']) {
    for (const [name, args] of calls) {
      const r = await callTool(s, name, args, userId);
      const text = JSON.stringify({ ...r, reason: '', account: '' });
      assert.doesNotMatch(text, /mihon|550,?000|新店舗/, `${userId} の ${name}`);
      if (name !== 'crm.visibility') assert.doesNotMatch(text, /見本商事/, `${userId} の ${name}`);
    }
  }
  assert.equal((await callTool(s, 'crm.pipeline', {}, 'u4'))['note'], '見られる商談だけの合計');
  assert.equal((await callTool(s, 'crm.pipeline', {}, 'u1'))['note'], undefined);
  assert.equal((await callTool(s, 'crm.visibility', { account: '見本商事', action: 'show' }, 'u4'))['available'], false);
  assert.match(String((await callTool(s, 'crm.find', { account: '見本商事' }, 'boss'))['reason']), /見せる人に自分を足して/);
});

test('見せる人: 管理者には名前と見せる人だけが見え、自分を足すと中身が見え、監査に残る', async () => {
  const { s, id } = await limited();
  const list = await s.service.listAccounts(who('boss'));
  const row = list.accounts.find((a) => a.id === id)!;
  assert.equal(row.restricted, true);
  assert.deepEqual([row.name, row.ownerName, row.openDeals, row.nextFollowup, row.summary, row.domains.length], ['株式会社見本商事', '佐藤 花子', 0, null, '', 0]);
  assert.equal((await s.service.listAccounts(who('boss'), { search: 'mihon' })).total, 0, 'ドメインでは当てない（見せない中身が分かるため）');
  assert.equal((await s.service.listAccounts(who('boss'), { status: 'active' })).accounts.some((a) => a.id === id), false, '状態でも絞れない');
  const d = (await s.service.detail(who('boss'), id))!;
  assert.equal(d.restricted, true);
  assert.deepEqual([d.events, d.deals, d.followups, d.links], [[], [], [], []]);
  assert.deepEqual(d.audience, { names: ['営業部', '佐藤 花子'], canDecide: true });
  assert.equal(await s.service.updateAccount(who('boss'), id, { status: 'none' }), false, '見せる人のほかは直せない');
  const r = await callTool(s, 'crm.visibility', { account: '見本商事', action: 'add', members: ['自分'] }, 'boss');
  assert.equal(r['done'], true, String(r['reason']));
  assert.ok(s.audits.some((a) => a.action === 'crm.visibility_self'), '自分を足したことが残る');
  assert.equal((await s.service.detail(who('boss'), id))?.restricted, false);
  assert.equal((await s.service.detail(who('u2'), id))?.restricted, false, '足しただけなので、前からの人も見られる');
});

test('見せる人: 決められるのは主な担当と管理者だけ。会社で共有に戻せる。元の業務では見える記録の数を示す', async () => {
  const { s, id } = await limited();
  assert.match(JSON.stringify(await s.service.setVisibility(who('u2'), id, null)), /主な担当と会社の管理者だけ/);
  assert.equal((await s.service.detail(who('u2'), id))?.audience.canDecide, false);
  assert.deepEqual(await s.service.outsideRecords(who('u1'), id), [{ label: '名刺', count: 1 }, { label: '見積書と納品書', count: 1 }]);
  const only = await callTool(s, 'crm.visibility', { account: '見本商事', action: 'only', members: ['営業部', '田中さん'] });
  assert.deepEqual(only['viewers'], ['営業部', '佐藤 花子', '田中 三郎']);
  assert.deepEqual(only['elsewhere'], ['名刺 1 件', '見積書と納品書 1 件']);
  assert.match(String((await callTool(s, 'crm.visibility', { account: '見本商事', action: 'only', members: ['総務部'] }))['reason']), /人もグループも見つかりません/);
  assert.match(String((await callTool(s, 'crm.visibility', { account: '見本商事', action: 'remove', members: ['自分'] }))['reason']), /先に担当を替えて/);
  assert.equal((await callTool(s, 'crm.visibility', { account: '見本商事', action: 'company' }))['shared'], true);
  assert.equal((await s.service.detail(who('u4'), id))?.restricted, false);
});

test('見せる人: 見られなくなった人のフォローは主な担当に移し、知らせは見られる人にだけ出す', async () => {
  const s = setup({ admin: true });
  const id = ((await s.service.addAccount(who('u1'), { name: '見本商事', kind: 'company' })) as { id: string }).id;
  await s.service.updateAccount(who('u1'), id, { ownerId: 'u1' });
  await s.service.addFollowup(who('u4'), id, { title: '電話する', dueOn: '2026-12-21' });
  const r = await s.service.setVisibility(who('u1'), id, { groups: [], users: ['u2'] });
  assert.ok(r.ok && r.moved === 1);
  await s.service.patrolFollowups(T);
  assert.deepEqual([...new Set(s.notes.map((n) => n.userId))], ['u1']);
  assert.equal((await s.service.briefItems(who('u4'))).length, 0);
});

test('見せる人: 担当が辞めて見られる人がいなくなったら、管理者に 1 度だけ知らせる。担当を自動で替えて見える人を広げない', async () => {
  const s = setup({ admin: true });
  s.src.docs = [quote({ id: 'q1' }), quote({ id: 'q9', number: 'Q-9', createdBy: 'u4' }), quote({ id: 'q8', number: 'Q-8', createdBy: 'u4' })];
  await s.service.sync(T);
  const { account } = await s.service.findAccount(who('u1'), '見本商事');
  await s.service.setVisibility(who('boss'), account!.id, { groups: [], users: ['u1'] });
  await s.store.updateAccount(T, account!.id, { ownerId: 'u1' });
  await s.service.sync(T);
  assert.equal((await s.store.getAccount(T, account!.id))?.ownerId, 'u1', 'ほかの人の出来事が多くても、担当は替えない');
  s.users.find((u) => u.id === 'u1')!.status = 'disabled';
  await s.service.sync(T);
  assert.notEqual((await s.store.getAccount(T, account!.id))?.ownerId, 'u4', '見られない人を担当にしない');
  await s.service.patrolFollowups(T);
  await s.service.patrolFollowups(T);
  const asks = s.notes.filter((n) => /見せる人がいない/.test(n.title));
  assert.deepEqual(asks.map((n) => n.userId), ['boss']);
  assert.match(asks[0]!.body, new RegExp(`/crm/accounts/${account!.id}`));
  await s.service.setVisibility(who('boss'), account!.id, { groups: ['g-sales'], users: [] });
  await s.service.patrolFollowups(T);
  assert.equal(s.notes.filter((n) => /見せる人がいない/.test(n.title)).length, 1);
});

test('見せる人: 見せる人が違うお客様はまとめない（AI も人も）。まとめたお客様は、分けても見せる人が残る', async () => {
  const s = setup({ admin: true, llm: () => JSON.stringify({ answers: [{ no: 1, same: true }] }) });
  const add = async (name: string) => ((await s.service.addAccount(who('u1'), { name, kind: 'company' })) as { id: string }).id;
  const a = await add('見本商事');
  const b = await add('見本商事販売');
  for (const id of [a, b]) await s.service.updateAccount(who('u1'), id, { ownerId: 'u1' });
  await s.service.setVisibility(who('u1'), a, { groups: [], users: ['u2'] });
  assert.equal(await s.service.judgeSame(T), 0);
  assert.equal(s.prompts.length, 0, '読ませもしない');
  assert.match(JSON.stringify(await s.service.merge(who('u1'), b, a)), /先に見せる人をそろえて/);
  await s.service.setVisibility(who('u1'), a, null);
  assert.equal((await s.service.merge(who('u1'), b, a)).ok, true);
  await s.service.setVisibility(who('u1'), a, { groups: [], users: ['u2'] });
  assert.equal(await s.service.separate(who('u1'), b), true);
  assert.equal(await s.service.detail(who('u4'), b), null, '分けたお客様も、広く見えるようにならない');
});

test('見せる人: 商談からプロジェクトを作る元は、見られない人には渡さず、見られる人には「メンバーだけ」の印を付ける', async () => {
  const { s, id } = await limited();
  const deal = [...s.store.deals.values()].find((d) => d.accountId === id)!;
  const from = projectSourceOf({ crm: s.service });
  assert.equal(await from(who('u4'), 'crm-deal', deal.id), null);
  assert.equal(await from(who('boss'), 'crm-deal', deal.id), null);
  assert.equal((await from(who('u2'), 'crm-deal', deal.id))?.limited, true);
  const open = [...s.store.deals.values()].find((d) => d.accountId !== id)!;
  assert.equal((await from(who('u4'), 'crm-deal', open.id))?.limited, false);
});

test('段階の動き: 見積書・人・会話・受注のどれが動かしたかと日を残す。同じ段階なら残さない', async () => {
  const s = setup();
  s.src.docs = [quote({ id: 'q1', issuedOn: '2026-12-05' })];
  await s.service.sync(T);
  const [deal] = [...s.store.deals.values()];
  await s.service.updateDeal(who(), deal!.id, { stage: '決定待ち' });
  await s.service.updateDeal(who(), deal!.id, { stage: '決定待ち', amount: 1 });
  await s.service.recordTalk(who(), { account: '見本商事', kind: 'talk', summary: '見積に戻った', deal: { stage: '見積' } });
  s.src.orders = [{ id: 'o1', number: 'O-1', partyName: '株式会社見本商事', partyEmail: '', partyPerson: '', total: 600_000, orderedOn: '2026-12-20', quoteId: 'q1', cancelled: false, createdAt: '2026-12-20T00:00:00.000Z', createdBy: 'u1' }];
  await s.service.sync(T);
  await s.service.sync(T);
  const names = new Map((await s.service.stages(T)).stages.map((x) => [x.key, x.role]));
  const steps = (await s.store.dealSteps(T, deal!.id)).map((x) => [x.from && names.get(x.from), names.get(x.to), x.by, x.byId]);
  assert.deepEqual(steps.slice(0, 1), [[null, 'quote', 'event', '']]);
  assert.ok(steps.some((x) => x[1] === 'won' && x[2] === 'event'));
  assert.ok(steps.some((x) => x[2] === 'person' && x[3] === 'u1'), JSON.stringify(steps));
  assert.ok(steps.some((x) => x[2] === 'ai' && x[1] === 'quote'), JSON.stringify(steps));
  assert.equal(steps.length, 4, JSON.stringify(steps));
  assert.equal((await s.store.dealSteps(T, deal!.id))[0]!.at.slice(0, 10), '2026-12-05', '日は見積書の日');
});

test('段階の動き: 段階を動かした元を渡さずに段階を直すと止まる（記録の付け忘れを防ぐ）', async () => {
  const s = setup();
  await assert.rejects(s.store.updateDeal(T, 'x', { stage: 'quote' }), /動かした元/);
});

test('電話と住所の鍵: 書き方の違いをそろえ、携帯・番地まで無い住所は鍵にしない', () => {
  assert.equal(phoneKeyOf('03-1234-5678'), '0312345678');
  assert.equal(phoneKeyOf('０３（１２３４）５６７８'), '0312345678');
  assert.equal(phoneKeyOf('+81 3-1234-5678'), '0312345678');
  assert.equal(phoneKeyOf('+81 (0)3-1234-5678'), '0312345678');
  assert.equal(phoneKeyOf('090-1234-5678'), '');
  assert.equal(phoneKeyOf('内線 123'), '');
  const k = addressKeyOf('東京都千代田区丸の内1-2-3');
  assert.ok(k);
  for (const a of ['〒100-0005 東京都千代田区丸の内１丁目２番３号 見本ビル 5F', '千代田区丸の内一丁目2番地3', '東京都 千代田区 丸の内 1－2－3 見本ビル5階', '100-0005 千代田区丸の内1丁目2の3']) assert.equal(addressKeyOf(a), k, a);
  assert.notEqual(addressKeyOf('東京都千代田区丸の内1-2-4'), k);
  assert.equal(addressKeyOf('東京都千代田区丸の内1丁目'), '');
  assert.equal(addressKeyOf('東京都千代田区'), '');
  assert.equal(addressKeyOf('北海道札幌市中央区北1条西2丁目3-4'), addressKeyOf('札幌市中央区北一条西2丁目3番4号'.replace('一条', '1条')));
  assert.ok(addressKeyOf('京都府京都市中京区見本町100番地'));
  assert.equal(addressKeyOf('京都府京都市中京区見本町100番地'), addressKeyOf('京都市中京区見本町100'));
  const started = Date.now();
  addressKeyOf('1丁目'.repeat(50_000));
  phoneKeyOf('+81'.repeat(50_000));
  assert.ok(Date.now() - started < 1_000);
});

test('束ね方: 代表の電話か住所が同じお客様を、手がかりを添えて AI に読ませる。自動ではまとめない。取引先の覚えは、いるお客様にだけ結ぶ', async () => {
  const s = setup({ llm: () => JSON.stringify({ answers: [{ no: 1, same: false }] }) });
  s.src.contacts = [
    contact({ id: 'c1', officePhones: ['03-1234-5678'], address: '東京都千代田区丸の内1-2-3' }),
    contact({ id: 'c2', name: '田中 一', company: 'さくら設計', emails: ['tanaka@sakura.example'], officePhones: ['（03）1234-5678'], address: '千代田区丸の内1丁目2番3号 5F' }),
  ];
  s.parties.push({ name: '見本商事（株）' }, { name: '覚えだけの会社' });
  await s.service.sync(T);
  assert.equal(s.store.accounts.size, 2, '自動ではまとめず、覚えだけではお客様にしない');
  const a = (await s.service.findAccount(who(), '見本商事')).account!;
  assert.deepEqual((await s.store.linksOf(T, a.id)).map((l) => l.kind).sort(), ['contact', 'party']);
  assert.equal(await s.service.judgeSame(T), 0);
  assert.match(s.prompts[0]!, /代表の電話が同じ・住所が番地まで同じ/);
  await s.service.judgeSame(T);
  assert.equal(s.prompts.length, 1, '答えた組は読み直さない');
  const many = Array.from({ length: 6 }, (_, i) => ({ id: `x${i}`, nameKey: `会社${i}${'あいうえおか'[i]}`, kind: 'company', phoneKeys: ['0312345678'], addressKeys: [] }));
  assert.equal(pairsToJudge(many, new Set(), 100).filter((p) => p.why.includes('phone')).length, 0, '大きなビルや代行の番号は組にしない');
});

// ───────────────────────── 段 2 の順 2: 兆し・議事録・関係・期限を過ぎたフォロー（第60.18.5〜60.18.8節） ─────────────────────────

type Read = NonNullable<CrmSourceInquiry['readings']>[number];
const inquiry = (o: Partial<CrmSourceInquiry> & { id: string }): CrmSourceInquiry => ({
  name: '山田 太郎', company: '株式会社見本商事', email: 'yamada@mihon.example', summary: '納品が遅いとのお叱り', status: 'open',
  firstAt: '2026-12-20T23:00:00.000Z', lastAt: '2026-12-20T23:00:00.000Z', receivedBy: 'mailbox', replies: [], ...o,
});
const read = (o: Partial<Read> & { id: string }): Read => ({ at: '2026-12-20T23:00:00.000Z', summary: '納品が遅いとのお叱り', first: true, signal: null, fresh: false, ...o });
const DAY_MS = 86_400_000;

test('兆し: 不満は主な担当へのフォローにして、その日のうちに 1 度だけ知らせる。窓口の名前を担当にしない', async () => {
  const s = setup();
  s.src.contacts = [contact({ id: 'c1' })];
  await s.service.sync(T);
  s.src.inquiries = [inquiry({ id: 'i1', readings: [read({ id: 'e1', signal: 'unhappy' })] })];
  await s.service.sync(T);
  const [f, ...rest] = await s.service.followups(who());
  assert.equal(rest.length, 0);
  assert.equal(f?.title, '不満の声に応える');
  assert.equal(f?.dueOn, '2026-12-21');
  assert.equal(f?.ownerId, 'u1');
  assert.deepEqual(s.notes.map((n) => [n.userId, n.title]), [['u1', '株式会社見本商事様から、強い不満の声が届きました']]);
  assert.equal((await s.service.deals(who())).deals.length, 0, '苦情から商談を作らない');
  await s.service.sync(T);
  await s.service.patrolFollowups(T);
  assert.equal(s.notes.length, 1, '同じことを重ねて知らせない');
  // 3 日答えていなくても「返事をする」を重ねない
  s.setClock(new Date(NOW.getTime() + 4 * DAY_MS));
  await s.service.patrolFollowups(T);
  assert.equal((await s.service.followups(who(), { all: true })).length, 1);
  // 返事をしたら済む
  s.src.inquiries = [inquiry({ id: 'i1', readings: [read({ id: 'e1', signal: 'unhappy' })], replies: [{ id: 'r1', sentAt: '2026-12-24T00:00:00.000Z', sentBy: 'u1', summary: 'お詫び' }] as never })];
  await s.service.sync(T);
  await s.service.patrolFollowups(T);
  assert.equal((await s.service.followups(who(), { all: true })).length, 0);
});

test('兆し: 受けた人が担当なら知らせを重ねない。返事をした後・古いもの・片付けたものは知らせない', async () => {
  const s = setup();
  s.src.contacts = [contact({ id: 'c1' })];
  s.src.inquiries = [inquiry({ id: 'i1', receivedBy: 'u1', readings: [read({ id: 'e1', signal: 'cancel' })] })];
  await s.service.sync(T);
  assert.equal(s.notes.length, 0);
  assert.equal((await s.service.followups(who()))[0]?.title, '解約・取りやめの話に応える');
  const quiet = async (o: Partial<CrmSourceInquiry>, r: Partial<Read> = {}) => {
    const q = setup();
    q.src.contacts = [contact({ id: 'c1' })];
    q.src.inquiries = [inquiry({ id: 'i1', readings: [read({ id: 'e1', signal: 'unhappy', ...r })], ...o })];
    await q.service.sync(T);
    return q.notes.length + (await q.service.followups(who(), { all: true })).length;
  };
  assert.equal(await quiet({ replies: [{ id: 'r1', sentAt: '2026-12-21T00:00:00.000Z', sentBy: 'u1', summary: '' }] as never }), 0, '返事をした後');
  assert.equal(await quiet({ firstAt: '2026-12-01T00:00:00.000Z' }, { at: '2026-12-01T00:00:00.000Z' }), 0, '古いもの');
  assert.equal(await quiet({ status: 'done' }), 0, '済んだもの');
});

test('兆し: 担当がいなければ管理者に知らせる。見せる人を決めたお客様は、見られない人に知らせない', async () => {
  const s = setup({ admin: true });
  s.src.inquiries = [inquiry({ id: 'i1', readings: [read({ id: 'e1', signal: 'unhappy' })] })];
  await s.service.sync(T);
  assert.deepEqual(s.notes.map((n) => n.userId), ['boss']);
  const v = setup({ admin: true });
  v.src.contacts = [contact({ id: 'c1' })];
  await v.service.sync(T);
  const id = (await v.service.listAccounts(who())).accounts[0]!.id;
  assert.ok((await v.service.setVisibility(who('u1'), id, { groups: [], users: [] })).ok);
  v.src.inquiries = [inquiry({ id: 'i1', receivedBy: 'u2', readings: [read({ id: 'e1', signal: 'unhappy' })] })];
  await v.service.sync(T);
  assert.deepEqual(v.notes.map((n) => n.userId), ['u1']);
  v.setClock(new Date(NOW.getTime() + 20 * DAY_MS));
  await v.service.patrolFollowups(T);
  assert.ok(v.notes.every((n) => n.userId === 'u1'), '期限を過ぎても、見られない管理者には知らせない');
});

test('問い合わせから商談: 新しい相談だけ作り、別の相談なら動いている商談があっても分ける。見立てが無ければ今までどおり', async () => {
  const s = setup();
  s.src.contacts = [contact({ id: 'c1' })];
  const first = read({ id: 'e1', summary: '見積もりのお願い', fresh: true });
  s.src.inquiries = [inquiry({ id: 'i1', summary: '見積もりのお願い', readings: [first] })];
  assert.equal((await s.service.sync(T)).deals, 1);
  s.src.inquiries = [inquiry({ id: 'i1', summary: '見積もりのお願い', readings: [first, read({ id: 'e2', first: false, at: '2026-12-21T00:00:00.000Z', summary: '納期の質問' })] })];
  assert.equal((await s.service.sync(T)).deals, 0, '続きの連絡では作らない');
  s.src.inquiries.push(inquiry({ id: 'i2', summary: '別の店舗の相談', readings: [read({ id: 'e3', summary: '別の店舗の相談', fresh: true })] }));
  assert.equal((await s.service.sync(T)).deals, 1, '別の相談は分ける');
  s.src.inquiries.push(inquiry({ id: 'i3', summary: '読めなかった連絡' }));
  assert.equal((await s.service.sync(T)).deals, 0, '見立てが無ければ、動いている商談があるときは作らない');
  const { deals } = await s.service.deals(who());
  assert.deepEqual(deals.map((d) => d.title).sort(), ['別の店舗の相談', '見積もりのお願い']);
  assert.ok(deals.every((d) => d.ownerId === 'u1'), '窓口の名前を担当にせず、お客様の担当にする');
  const d = await s.service.detail(who(), deals[0]!.accountId);
  assert.equal(d!.events.filter((e) => e.kind === 'inquiry').length, 4);
  assert.equal((await s.service.sync(T)).events, 0);
});

test('返事の手がかり: 見られる人にだけ渡し、見込みの額・確度・失注の理由は出さない', async () => {
  const s = setup();
  s.src.contacts = [contact({ id: 'c1' })];
  const lost = quote({ id: 'q2', number: 'Q-2', subject: '看板', outcome: 'lost', outcomeNote: '値段が高いと言われた' });
  s.src.docs = [lost];
  await s.service.sync(T);
  s.src.docs = [lost, quote({ id: 'q1' })];
  await s.service.sync(T);
  const from = { company: '', email: 'yamada@mihon.example' };
  const c = await s.service.replyContext(who(), 'i-new', from);
  assert.ok(c && c.shared.length > 0);
  assert.ok(c.internal.some((x) => x.includes('新店舗の内装')));
  const all = JSON.stringify(c);
  assert.doesNotMatch(all, /確度|見込み|%/);
  assert.doesNotMatch(all, /値段が高い/);
  assert.equal(await s.service.replyContext({ tenantId: T, userId: 'mailbox' }, 'i-new', from), null, '人でない窓口には渡さない');
  assert.equal(await s.service.replyContext(who(), 'i-new', { company: '知らない会社', email: 'x@other.example' }), null);
  const id = (await s.service.listAccounts(who())).accounts[0]!.id;
  await s.service.setVisibility(who('u1'), id, { groups: [], users: [] });
  assert.equal(await s.service.replyContext(who('u2'), 'i-new', from), null, '見られない人には渡さない');
  assert.ok(await s.service.replyContext(who('u1'), 'i-new', from));
});

test('議事録: 題名か参加者で分かるお客様にだけ結び、画面から読める。共有をやめたら読めない', async () => {
  const s = setup();
  s.src.contacts = [contact({ id: 'c1' })];
  await s.service.sync(T);
  s.src.minutes = [
    { id: 'k1', title: '見本商事様 打ち合わせ', body: '## 決まったこと\n- 1 月に試作を出す\n', at: '2026-12-20T05:00:00.000Z' },
    { id: 'k2', title: '社内の定例', body: '見本商事の話も少し出た。', at: '2026-12-20T05:00:00.000Z' },
  ];
  await s.service.sync(T);
  const id = (await s.service.listAccounts(who())).accounts[0]!.id;
  const got = (await s.service.detail(who(), id))!.events.filter((e) => e.kind === 'minutes');
  assert.equal(got.length, 1, '本文に名前が出ただけの議事録は付けない');
  assert.match(got[0]!.summary, /試作/);
  assert.equal((await s.service.sync(T)).events, 0);
  assert.match((await s.service.minutes(who(), got[0]!.id))!.body, /試作/);
  await s.service.setVisibility(who('u1'), id, { groups: [], users: [] });
  assert.equal(await s.service.minutes(who('u2'), got[0]!.id), null, '見られない人は読めない');
  s.src.minutes = [];
  assert.equal(await s.service.minutes(who('u1'), got[0]!.id), null);
});

test('関係: 会話で結び、両側から見え、違うと言われたら外して AI が結び直さない', async () => {
  const s = setup({ llm: () => '{"answers":[{"no":1,"kind":"parent"}]}' });
  s.src.contacts = [contact({ id: 'c1', related: ['見本ホールディングス'] }), contact({ id: 'c2', company: '見本工業', emails: ['a@kogyo.example'] })];
  await s.service.sync(T);
  const by = async (name: string) => (await s.service.findAccount(who(), name)).account!;
  const shoji = await by('見本商事');
  const kogyo = await by('見本工業');
  assert.equal(await s.service.judgeRelations(T), 1);
  assert.equal(await s.service.judgeRelations(T), 0);
  const rel = async (id: string, u = 'u1') => (await s.service.detail(who(u), id))!.relations.map((r) => `${r.label}: ${r.name}`);
  assert.deepEqual(await rel(shoji.id), ['親会社: 見本ホールディングス']);
  assert.equal((await s.service.findAccount(who(), '見本ホールディングス')).account, null, 'お客様は作らない');
  assert.ok((await s.service.relate(who(), shoji.id, { name: '見本工業', kind: 'referrer' })).ok);
  assert.deepEqual(await rel(kogyo.id), ['紹介した先: 株式会社見本商事']);
  // 見せないお客様との関係は、名前も出さない
  await s.service.updateAccount(who(), kogyo.id, { ownerId: 'u2' });
  assert.ok((await s.service.setVisibility(who('u2'), kogyo.id, { groups: [], users: [] })).ok);
  assert.deepEqual(await rel(shoji.id), ['親会社: 見本ホールディングス']);
  assert.equal((await rel(shoji.id, 'u2')).length, 2);
  assert.equal((await s.service.relate(who('u1'), shoji.id, { name: '見本工業', kind: 'agent' })).ok, false);
  assert.ok((await s.service.relate(who(), shoji.id, { name: '見本ホールディングス', remove: true })).ok);
  assert.equal(await s.service.judgeRelations(T), 0);
  assert.deepEqual(await rel(shoji.id), []);
  assert.equal((await s.service.relate(who(), shoji.id, { name: '見本ホールディングス', remove: true })).ok, false);
});

test('期限を過ぎたフォロー: 3 営業日で担当にもう一度、7 営業日で営業の責任者に週 1 回まとめて。人の名前は書かない', async () => {
  const s = setup({ admin: true });
  s.src.contacts = [contact({ id: 'c1' })];
  await s.service.sync(T);
  const id = (await s.service.listAccounts(who())).accounts[0]!.id;
  await s.service.addFollowup(who(), id, { title: '見積もりの返事を聞く', dueOn: '2026-12-21' });
  await s.service.patrolFollowups(T);
  const count = (u: string, re: RegExp) => s.notes.filter((n) => n.userId === u && re.test(n.title)).length;
  assert.equal(count('u1', /お客様のフォローが 1 件/), 1);
  const at = async (d: string) => { s.setClock(new Date(`${d}T01:00:00Z`)); await s.service.patrolFollowups(T); };
  s.src.closed.add('2026-12-24');
  await at('2026-12-24');
  assert.equal(count('u1', /期限を過ぎた/), 0, '休業の日は数えない');
  await at('2026-12-25');
  assert.equal(count('u1', /期限を過ぎた/), 1);
  await at('2026-12-28');
  assert.equal(count('u1', /期限を過ぎた/), 1, 'もう一度は 1 回だけ');
  assert.equal(count('boss', /待っている/), 0);
  await at('2027-01-08');
  assert.equal(count('boss', /待っているフォローが 1 件/), 1);
  assert.doesNotMatch(JSON.stringify(s.notes.filter((n) => n.userId === 'boss')), /佐藤/);
  await at('2027-01-09');
  assert.equal(count('boss', /待っている/), 1, '週に 1 回');
  await at('2027-01-15');
  assert.equal(count('boss', /待っている/), 2);
  // 責任者を決めると、その人に届く
  assert.equal((await s.service.setManagers(who('u1'), ['u2'])).ok, false, '決められるのは管理者だけ');
  assert.ok((await s.service.setManagers(who('boss'), ['u2'])).ok);
  assert.equal((await s.service.setManagers(who('boss'), ['u1', 'u2', 'u4', 'boss'])).ok, false, '3 人まで');
  assert.equal((await s.service.setManagers(who('boss'), ['nobody'])).ok, false);
  await at('2027-01-22');
  assert.equal(count('boss', /待っている/), 2);
  assert.equal(count('u2', /待っている/), 1);
  // 自分がやる・ほかの人に替える
  const f = (await s.service.followups(who('u2'), { all: true }))[0]!;
  const before = s.notes.length;
  assert.ok((await s.service.assignFollowup(who('u2'), f.id, 'u2')).ok);
  assert.equal(s.notes.length, before, '自分には知らせない');
  assert.ok((await s.service.assignFollowup(who('u2'), f.id, 'u4')).ok);
  assert.equal(s.notes.at(-1)?.userId, 'u4');
  assert.equal((await s.service.assignFollowup(who('u2'), f.id, 'nobody')).ok, false);
});

test('ツール: 関係・営業の責任者・担当を替える・話に出た紹介', async () => {
  const s = setup({ admin: true });
  s.src.contacts = [contact({ id: 'c1' })];
  await s.service.sync(T);
  const ctx = (userId: string) => ({ tenantId: T, userId, repo: s.repo, crm: { service: s.service } }) as unknown as ToolContext;
  const run = (name: string, args: Record<string, unknown>, u = 'u1') => BUILTIN_TOOLS.find((t) => t.name === name)!.invoke(args, ctx(u)) as Promise<Record<string, unknown>>;
  const linked = await run('crm.relate', { account: '見本商事', other: '見本ホールディングス', kind: 'parent' });
  assert.deepEqual(linked['relations'], ['親会社: 見本ホールディングス']);
  assert.deepEqual((await run('crm.find', { account: '見本商事' }))['relations'], ['親会社: 見本ホールディングス']);
  const logged = await run('crm.log', { account: '見本商事', summary: '見本工業さんの紹介で相談', relationName: '見本工業', relationKind: 'referrer', followupTitle: '資料を送る', followupDueOn: '2026-12-25' });
  assert.equal(logged['available'], true);
  assert.equal(logged['relationNote'], undefined);
  assert.equal(((await run('crm.find', { account: '見本商事' }))['relations'] as string[]).length, 2);
  assert.equal((await run('crm.managers', { members: ['鈴木'] }))['done'], false, '管理者だけ');
  assert.deepEqual((await run('crm.managers', { members: ['鈴木'] }, 'boss'))['managers'], ['鈴木 次郎']);
  assert.deepEqual((await run('crm.managers', { reset: true }, 'boss'))['managers'], []);
  assert.equal((await run('crm.followup_done', { action: 'assign', account: '見本商事', owner: '鈴木さん' }))['count'], 1);
  assert.equal((await s.service.followups(who('u2')))[0]?.title, '資料を送る');
});

/** 見積書から、額と時期の違う商談を 3 社ぶん作る。 */
async function threeDeals(s: ReturnType<typeof setup>) {
  s.src.docs = [
    quote({ id: 'q1', total: 1_000_000 }), quote({ id: 'q2', number: 'Q-2', partyName: '見本工業', partyEmail: 'a@kogyo.example', total: 3_000_000 }),
    quote({ id: 'q3', number: 'Q-3', partyName: '見本食品', partyEmail: 'a@food.example', total: 500_000 }),
  ];
  await s.service.sync(T);
  const { deals } = await s.service.deals(who());
  const of = (q: string) => deals.find((d) => d.quoteIds.includes(q))!;
  await s.service.updateDeal(who(), of('q1').id, { expectedOn: '2027-01-15', probability: 50, probabilityBasis: '会話から' });
  await s.service.updateDeal(who(), of('q2').id, { expectedOn: '2027-02-10', probability: 10, probabilityBasis: '会話から' });
  await s.service.updateDeal(who(), of('q3').id, { expectedOn: '2026-12-22' });
  return { a: of('q1'), b: of('q2'), c: of('q3') };
}

test('見込み: 見せる人を決めたお客様の商談は、見られない人の合計・商談・道具・意思決定支援から除き、除いたことだけを伝える', async () => {
  const s = setup({ admin: true });
  const d = await threeDeals(s);
  assert.ok((await s.service.setVisibility(who(), d.b.accountId, { groups: [], users: ['u1'] })).ok);
  const mine = await s.service.forecast(who());
  const other = await s.service.forecast(who('u2'));
  assert.equal(mine.partial, false);
  assert.equal(mine.forecast.quarter.all, 4_500_000);
  assert.equal(other.partial, true);
  assert.equal(other.forecast.quarter.all, 1_500_000);
  assert.ok(!JSON.stringify(other).includes('見本工業'));
  assert.equal((await s.service.forecast(who('boss'))).forecast.quarter.all, 1_500_000, '管理者にも、見せる人に入っていなければ見せない');
  const ctx = (userId: string) => ({ tenantId: T, userId, repo: s.repo, crm: { service: s.service } }) as unknown as ToolContext;
  const run = (name: string, args: Record<string, unknown>, u = 'u1') => BUILTIN_TOOLS.find((t) => t.name === name)!.invoke(args, ctx(u)) as Promise<Record<string, unknown>>;
  const t = await run('crm.forecast', {}, 'u2');
  assert.match(String(t['note']), /予想.*見られる商談だけの合計/);
  assert.ok(!JSON.stringify(t).includes('見本工業'));
  const january = await run('crm.forecast', { month: '2027-01' });
  assert.deepEqual((january['deals'] as { account: string; weighted: number }[]).map((x) => [x.account, x.weighted]), [['株式会社見本商事', 500_000]]);
  // 意思決定支援には、だれが始めた相談でも入れず、名前も渡さない
  const port = decisionSales(s.service, s.repo);
  const text = (await port.materials(who())).map((m) => `${m.title}\n${m.summary}`).join('\n');
  assert.match(text, /いちばん大きい商談: 1,000,000 円/);
  assert.ok(!/見本商事|見本工業|見本食品|3,000,000|3,300,000/.test(text));
  s.setSettings({ crm: { enabled: false, managers: [], fiscalStartMonth: null } });
  assert.deepEqual([await port.canView(who()), await port.viewers(T), await port.materials(who())], [false, [], []]);
});

test('年度: 会計を使っていれば会計の年度。使っていなければ、決算の月を言えば覚える', async () => {
  const s = setup();
  await threeDeals(s);
  assert.equal((await s.service.forecast(who())).forecast.year, null);
  const ctx = { tenantId: T, userId: 'u1', repo: s.repo, crm: { service: s.service } } as unknown as ToolContext;
  const fiscal = (closingMonth: number) => BUILTIN_TOOLS.find((t) => t.name === 'crm.fiscal_year')!.invoke({ closingMonth }, ctx) as Promise<Record<string, unknown>>;
  assert.equal((await fiscal(13))['available'], false);
  assert.equal((await fiscal(12))['startMonth'], 1);
  assert.equal((await fiscal(9))['startMonth'], 10);
  const y = (await s.service.forecast(who())).forecast.year!;
  assert.deepEqual([y.from, y.to], ['2026-10', '2027-09']);
  assert.ok(s.audits.some((a) => a.action === 'crm.fiscal_year'));
  s.setSettings({ accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true }, company: { ...DEFAULT_TENANT_SETTINGS.company, fiscalYearStartMonth: 4 } });
  assert.equal((await fiscal(9))['available'], false);
  assert.equal((await s.service.forecast(who())).forecast.year!.from, '2026-04');
});

test('まとまる時期を過ぎた商談は、担当のフォローにする。時期を直したら済む', async () => {
  const s = setup();
  const d = await threeDeals(s);
  s.setClock(new Date('2026-12-24T01:00:00Z'));
  await s.service.patrolFollowups(T);
  const past = async () => (await s.service.followups(who())).filter((f) => f.title === 'まとまる時期を確かめる');
  assert.deepEqual((await past()).map((f) => f.dealId), [d.c.id]);
  assert.equal((await s.service.forecast(who())).forecast.left.past, 1);
  await s.service.updateDeal(who(), d.c.id, { expectedOn: '2027-01-20' });
  await s.service.patrolFollowups(T);
  assert.equal((await past()).length, 0);
});

test('振り返り: 月の初めの営業日に 1 度だけ作り、使える人に届ける。見せる人を決めたお客様は入れず、学びを会社の知識に入れる', async () => {
  const answer = JSON.stringify({ findings: ['まとまらなかった商談 4 件はすべて値段が理由でした'], tries: ['4 件の見積を見直し、先に予算を聞く'], lessons: ['見積の前に予算を聞く'] });
  const s = setup({ llm: (p) => (p.includes('営業の振り返りを書きます') ? answer : '{}') });
  const names = ['見本商事', '見本工業', '見本食品', '見本運輸', '見本印刷', '見本家具'];
  s.src.docs = names.map((n, i) => quote({ id: `q${i}`, number: `Q-${i}`, partyName: n, partyEmail: `a@s${i}.example`, total: 100_000 * (i + 1) }));
  await s.service.sync(T);
  const { deals } = await s.service.deals(who());
  const of = (i: number) => deals.find((d) => d.quoteIds.includes(`q${i}`))!;
  await s.service.updateDeal(who(), of(0).id, { outcome: 'won' });
  for (const i of [1, 2, 3, 4]) await s.service.updateDeal(who(), of(i).id, { outcome: 'lost', lostReason: 'price', note: '高いと言われた' });
  await s.service.updateDeal(who(), of(5).id, { outcome: 'won' });
  assert.ok((await s.service.setVisibility(who(), of(5).accountId, { groups: [], users: ['u1'] })).ok);
  assert.equal((await s.service.patrolMonth(T)).reviewed, 0, '月の途中では作らない');
  s.notes.length = 0;
  // 1 月 1 日〜3 日は休みの日とする
  for (const day of ['2027-01-01', '2027-01-02', '2027-01-03']) s.src.closed.add(day);
  s.setClock(new Date('2027-01-01T01:00:00Z'));
  assert.equal((await s.service.patrolMonth(T)).reviewed, 0, '休みの日には作らない');
  s.setClock(new Date('2027-01-04T01:00:00Z'));
  assert.equal((await s.service.patrolMonth(T)).reviewed, 3);
  assert.equal((await s.service.patrolMonth(T)).reviewed, 0, '2 度届けない');
  const n = s.notes.filter((x) => x.kind === 'crmReview');
  assert.equal(n.length, 3);
  assert.match(n[0]!.body, /まとまった商談 1 件・100,000 円（税込）、まとまらなかった商談 4 件/);
  assert.match(n[0]!.body, /\/crm\/review\/2026-12/);
  assert.equal(notificationPath(n[0]!), '/crm/review/2026-12');
  const r = (await s.service.review(T))!;
  assert.deepEqual([r.month, r.figures.won.count, r.partial], ['2026-12', 1, true]);
  assert.match(r.text, /4 件はすべて値段/);
  assert.deepEqual(await s.service.reviewMonths(T), ['2026-12']);
  assert.equal(s.knowledge.length, 1);
  assert.ok(!names.some((x) => s.knowledge[0]!.body.includes(x)));
  assert.equal(await s.service.review(T, '2026-10'), null);
  // 書き出しは、顧客管理を使える人だけ
  const viewer = { tenantId: T, userId: 'u2', roles: ['member'] } as never;
  const doc = await exportSources({ repo: s.repo, crm: s.service })(viewer, { kind: 'crm-review', id: 'latest' }) as { title: string; body: string };
  assert.match(doc.title, /2026 年 12 月の営業の振り返り/);
  assert.match(doc.body, /見せる人を決めたお客様の商談は、入れていません/);
  assert.deepEqual((await exportCatalog({ repo: s.repo, crm: s.service })(viewer, 'crm-review')).map((x) => x.id), ['2026-12']);
  s.setSettings({ crm: { enabled: false, managers: [], fiscalStartMonth: null } });
  assert.equal((await exportSources({ repo: s.repo, crm: s.service })(viewer, { kind: 'crm-review', id: 'latest' }) as { status?: number }).status, 403);
});

test('振り返り: 商談の動きが無かった月は作らない。個人設定で切った人には届けない', async () => {
  const quiet = setup();
  quiet.setClock(new Date('2027-01-04T01:00:00Z'));
  assert.equal((await quiet.service.patrolMonth(T)).reviewed, 0);
  assert.equal(await quiet.service.review(T), null);
  const s = setup();
  s.src.docs = [quote({ id: 'q1' })];
  await s.service.sync(T);
  s.repo.getUserSettings = async (_t, id) => ({ ...DEFAULT_USER_SETTINGS, notifications: { ...DEFAULT_USER_SETTINGS.notifications, kinds: { ...DEFAULT_USER_SETTINGS.notifications.kinds, crmReview: id !== 'u2' } } });
  s.setClock(new Date('2027-01-05T01:00:00Z'));
  await s.service.patrolMonth(T);
  assert.deepEqual(s.notes.filter((n) => n.kind === 'crmReview').map((n) => n.userId), ['u1', 'u4']);
});

test('競合: 動いている商談にも競合を残し、一覧の会社に結ぶ。ぶつかっている商談と候補の名前は、見せてよいものだけを渡す', async () => {
  const s = setup();
  const d = await threeDeals(s);
  await s.service.updateDeal(who(), d.a.id, { competitor: 'サンプル建設' });
  await s.service.updateDeal(who(), d.b.id, { competitor: '見知らぬ工務店' });
  s.rivals.push({ id: 'c1', name: '株式会社サンプル建設' });
  assert.equal((await s.service.patrolMonth(T)).rivals, 1);
  assert.deepEqual((await s.service.competitorDeals(T, ['c1'])).map((x) => [x.ownerId, x.account]), [['u1', '株式会社見本商事']]);
  assert.deepEqual((await s.service.rivalNames(T)).map((x) => [x.name, x.id]).sort(), [['サンプル建設', 'c1'], ['見知らぬ工務店', null]].sort());
  await s.service.setVisibility(who(), d.b.accountId, { groups: [], users: ['u1'] });
  assert.deepEqual((await s.service.rivalNames(T)).map((x) => x.name), ['サンプル建設'], '見せる人を決めたお客様の競合は、一覧の候補に出さない');
  await s.service.updateDeal(who(), d.a.id, { competitor: '別の会社' });
  assert.deepEqual(await s.service.competitorDeals(T, ['c1']), [], '名前が変わったら結びを外す');
});

dbTest('置き場（PostgreSQL）: 月の控えと、商談の競合の結びを持つ', { url: APP, migration: 297, ready: (c) => c.query('select sales from decision_sessions limit 0') }, async () => {
  const store = new PostgresCrmStore(APP);
  const t = 't-alpha';
  const month = '1999-01';
  const clear = async () => {
    const c = new pg.Client({ connectionString: APP });
    await c.connect();
    await c.query(`select set_config('app.tenant_id', $1, false)`, [t]);
    await c.query('delete from crm_months where tenant_id = $1 and month = $2', [t, month]);
    await c.end();
  };
  try {
    await clear();
    await store.saveMonth(t, month, { opening: { on: '1999-01-04', forecast: 10, all: 20 } });
    await store.saveMonth(t, month, { review: '## 分かったこと', notifiedAt: '1999-02-01T00:00:00.000Z' });
    const m = (await store.getMonth(t, month))!;
    assert.deepEqual([m.opening, m.review, m.closing], [{ on: '1999-01-04', forecast: 10, all: 20 }, '## 分かったこと', null]);
    assert.equal(await store.getMonth('t-beta', month), null, 'ほかの会社には見えない');
    assert.ok((await store.listMonths(t)).some((x) => x.month === month));
  } finally {
    await clear().catch(() => undefined);
    await store.close();
  }
});

dbTest('置き場（PostgreSQL）: 関係・もう一度の知らせ・責任者への知らせの日を持つ。まとめても関係が付いてくる', { url: APP, migration: 296, ready: (c) => c.query('select reminded_at, escalated_at from crm_followups limit 0') }, async () => {
  const store = new PostgresCrmStore(APP);
  const t = 't-alpha';
  const tag = `crm-rel-${Date.now()}`;
  const made: string[] = [];
  const mk = async (name: string) => {
    const id = await store.createAccount(t, { name: `${tag} ${name}`, nameKey: `${tag}${name}`, domains: [], kana: '', kind: 'company', status: 'prospect', statusByPerson: false, ownerId: 'u1', ownerByPerson: false, industry: '', address: '', website: '', referral: '' });
    made.push(id);
    return id;
  };
  try {
    const [a, b, c] = [await mk('甲'), await mk('乙'), await mk('丙')];
    await saveRelation(store, t, { accountId: a, other: { id: b, name: '乙' }, kind: 'child', source: 'person', sourceId: '' });
    await saveRelation(store, t, { accountId: a, other: { id: null, name: `${tag} 丁` }, kind: 'referrer', source: 'talk', sourceId: '' });
    const of = async (tenant: string, id: string) => (await store.relations(tenant)).filter((r) => r.accountId === id);
    assert.equal((await of(t, a)).length, 2);
    assert.equal((await of('t-beta', a)).length, 0, 'ほかの会社には見えない');
    await store.merge(t, a, c);
    assert.equal((await of(t, c)).length, 2);
    const id = await store.createFollowup(t, { accountId: c, dealId: null, title: '電話', reason: '', signal: `t:${tag}`, dueOn: '2026-12-01', ownerId: '', origin: 'ai', needsContact: false, draft: null });
    const at = '2026-12-21T01:00:00.000Z';
    await store.updateFollowup(t, id!, { remindedAt: at, escalatedAt: at });
    const f = (await store.listFollowups(t, { open: true, limit: 5000 })).find((x) => x.id === id);
    assert.equal(new Date(f!.remindedAt!).toISOString(), at);
    assert.ok(Date.parse((await store.lastEscalatedAt(t))!) >= Date.parse(at));
  } finally {
    const c = new pg.Client({ connectionString: APP });
    await c.connect();
    await c.query(`select set_config('app.tenant_id', $1, false)`, [t]);
    await c.query('delete from crm_consents where tenant_id = $1 and user_id = $2', [t, 'u9']).catch(() => undefined);
    await c.query('delete from crm_accounts where tenant_id = $1 and id = any($2)', [t, made]).catch(() => undefined);
    await c.end();
    await store.close();
  }
});
