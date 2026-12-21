/**
 * @file お客様との関係の段 1 の単体テスト（仕様書 第60章）。束ねる（ドメイン・名前・個人）、出来事を 2 度付けない、
 * 問い合わせ → 見積 → 受注・失注で商談が進む、名刺だけでは商談を作らない、状態と担当、フォロー（作る・重ねない・出来事で済む・知らせ）、
 * 同じ会社・別の会社と学び、本人が許したメールだけを一言で残す・止めて消す、会話の記録、秘書のツール、使えない人には使えないと返す、
 * PostgreSQL の置き場。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type Notification, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, CRM_PACKAGE, CrmService, PERSONAL_MAIL_DOMAINS, emailsIn, MemoryCrmStore, PostgresCrmStore, ambiguousPairs, nameKeyOf, personKeyOf,
  type CrmSourceContact, type CrmSourceDoc, type CrmSourceInquiry, type CrmSourceOrder, type Repository, type ToolContext,
} from '../src/index.js';

/** 2026-12-21（月）10:00（日本時間） */
const NOW = new Date('2026-12-21T01:00:00Z');
const T = 't1';

function setup(opts: { enabled?: boolean; llm?: (prompt: string) => string } = {}) {
  let clock = NOW;
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, crm: { enabled: opts.enabled ?? true } };
  const users = [
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '佐藤 花子', roles: ['member'], status: 'active' },
    { id: 'u2', email: 'u2@alpha.example.jp', displayName: '鈴木 次郎', roles: ['member'], status: 'active' },
  ];
  const notes: Notification[] = [];
  const audits: { action: string }[] = [];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    listUserGroupIds: async () => [],
    getUserSettings: async () => DEFAULT_USER_SETTINGS,
    createNotification: async (n: Notification) => { notes.push(n); },
    appendAudit: async (e: { action: string }) => { audits.push(e); },
  } as unknown as Repository;
  const src = {
    contacts: [] as CrmSourceContact[], docs: [] as CrmSourceDoc[], orders: [] as CrmSourceOrder[], inquiries: [] as CrmSourceInquiry[],
    threads: [] as { threadId: string; from: string; subject: string; summary: string; lastAt: string; sentAt: string | null; sentTo: string; recipients: { to: string[]; cc: string[] }; lastMessageId: string; updatedAt: string }[],
    optedOut: new Set<string>(),
  };
  const prompts: string[] = [];
  const store = new MemoryCrmStore(() => clock);
  const service = new CrmService({
    store, repo, now: () => clock,
    sources: {
      contacts: async () => src.contacts, docs: async () => src.docs, orders: async () => src.orders, inquiries: async () => src.inquiries,
      optedOut: async (_t, emails) => new Set(emails.filter((e) => src.optedOut.has(e))),
    },
    llmFor: async () => (opts.llm ? ({ complete: async (r: { messages: { content: string }[] }) => { prompts.push(r.messages[0]!.content); return { text: opts.llm!(r.messages[0]!.content) }; } }) as never : null),
    mail: { threadsSince: async () => src.threads } as never,
  });
  return {
    service, store, src, notes, audits, prompts,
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
const dbReady = await (async () => {
  const c = new pg.Client({ connectionString: APP });
  try { await c.connect(); await c.query(`select set_config('app.tenant_id', 't-alpha', false)`); await c.query('select home_id from crm_events limit 1'); return true; } catch { return false; } finally { await c.end().catch(() => undefined); }
})();

test('置き場（PostgreSQL）: お客様・結び・出来事・商談・フォロー・まとめて戻す・本人の出来事を消す。ほかの会社からは見えない', { skip: dbReady ? false : '開発のデータベース（移行 261 まで）が動いていません' }, async () => {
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
    });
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
