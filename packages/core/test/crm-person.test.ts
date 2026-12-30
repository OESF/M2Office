/**
 * @file 顧客管理の、本人からの求めと残す期間・見積書の案・訪問の準備の Web の単体テスト（仕様書 第60.18.7節・第60.18.8節・第60.18.10節）。
 *
 * 削除して残るもの（ほかの人の記録・書類・見られないお客様の名前）、束ね直しても戻らないこと、迷うものを初めから外すこと、
 * 「自分だけ」の名刺の持ち主への知らせ、5 年たったお客様、単価は前の書類にある値だけ、外に出す言葉は会社名だけ、PostgreSQL の置き場。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, notificationPath, type Contact, type Notification, type SalesItem, type TenantSettings } from '@m2office/shared';
import {
  CrmService, MemoryCrmStore, MemoryInquiryStore, MemorySalesDocStore, MockPageFetcher, PostgresContactStore, PostgresCrmStore, SalesDocService, crmPersonPortFrom, crmSourcesFrom, crmQuoteContext, crmVisitNews,
  customerNews, datesIn, mentionOf, outreachPersonRef, withoutPerson, type CrmSourceContact, type Repository, type ToolContext,
} from '../src/index.js';
import { dbTest } from './db.js';

const NOW = new Date('2026-12-21T01:00:00Z');
const T = 't1';
const boss = { tenantId: T, userId: 'boss' };
const member = { tenantId: T, userId: 'u1' };

const card = (o: Partial<Contact> & { id: string }): Contact => ({
  tenantId: T, scope: 'company', ownerUserId: 'u1', name: '山田 太郎', nameKana: '', company: '株式会社見本商事', companyKana: '', department: '営業部', title: '部長',
  postalCode: '', address: '', phones: [], emails: ['yamada@mihon.example'], website: '', extra: '', note: '', status: 'active', trashedAt: null,
  createdBy: 'u1', createdAt: '2026-11-01T00:00:00.000Z', updatedBy: null, updatedAt: '2026-11-01T00:00:00.000Z', ...o,
} as Contact);
const item = (name: string, unitPrice: number | null, quantity = 1): SalesItem => ({ name, code: '', quantity, unit: '式', unitPrice, taxRate: 10 });

function setup(now = NOW) {
  let clock = now;
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, crm: { enabled: true, managers: [], fiscalStartMonth: null } };
  const users = [
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '佐藤 花子', roles: ['member'], status: 'active' },
    { id: 'u2', email: 'u2@alpha.example.jp', displayName: '鈴木 次郎', roles: ['member'], status: 'active' },
    { id: 'boss', email: 'boss@alpha.example.jp', displayName: '高橋 管理', roles: ['admin'], status: 'active' },
  ];
  const notes: Notification[] = [];
  const audits: { action: string; detail?: unknown }[] = [];
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings, listGroups: async () => [], listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS,
    createNotification: async (n: Notification) => { notes.push(n); }, appendAudit: async (e: { action: string }) => { audits.push(e); }, listKnowledge: async () => [],
  } as unknown as Repository;
  const cards: Contact[] = [];
  const holders: { userId: string; contactId: string }[] = [];
  const asked: { emails: string[]; name: string; company: string }[] = [];
  const contacts = {
    listContacts: async () => cards.map((c) => ({ ...c, lastReceivedOn: c.createdAt.slice(0, 10) })),
    listCompanyContacts: async () => cards.map((contact) => ({ contact })),
    privateHolders: async (_t: string, p: { emails: string[]; name: string; company: string }) => { asked.push(p); return holders; },
  };
  const cardService = {
    trash: async (_w: unknown, _u: unknown, id: string) => (cards.some((c) => c.id === id) ? null : '見つかりません'),
    purgeNow: async (_w: unknown, _u: unknown, id: string) => { cards.splice(cards.findIndex((c) => c.id === id), 1); return null; },
  };
  const inquiries = new MemoryInquiryStore();
  const salesDocs = new MemorySalesDocStore();
  const store = new MemoryCrmStore(() => clock);
  const minutes: { id: string; title: string; body: string; at: string }[] = [];
  const sources = crmSourcesFrom({ contacts: contacts as never, salesDocs, inquiries });
  const service = new CrmService({
    store, repo, now: () => clock, llmFor: async () => null, sources: { ...sources, minutes: async () => minutes },
    people: crmPersonPortFrom({ contacts: contacts as never, cards: cardService as never, inquiries, salesDocs, repo }),
  });
  const event = (accountId: string, summary: string, sourceId = summary, at = '2026-12-10T00:00:00.000Z') =>
    store.addEvent(T, { accountId, dealId: null, kind: 'visit', at, direction: 'none', summary, source: 'talk', sourceId, userId: 'u1' });
  const quote = (o: { party: string; person?: string; items: SalesItem[]; on?: string; number?: string; outcome?: 'lost' }) => salesDocs.createDoc(T, {
    kind: 'quote', number: o.number ?? `Q-${o.on ?? '1'}`, version: 1, superseded: false, status: 'issued', party: { name: o.party, person: o.person ?? '', email: '', address: '', tel: '' },
    items: o.items, issuedOn: o.on ?? '2026-12-01', total: 100_000, createdBy: 'u1', orderId: null, outcome: o.outcome ?? null, outcomeNote: '',
  } as never);
  const inquiry = (o: { name: string; company?: string; email?: string; phone?: string; summary?: string }) => inquiries.create(T, {
    from: { name: o.name, company: o.company ?? '', email: o.email ?? '', phone: o.phone ?? '' }, contactId: null, channel: 'mail', category: '質問', summary: o.summary ?? '相談', source: '', temperature: 'warm', receivedBy: 'u1', createdBy: 'u1',
  } as never);
  const accountOf = async (name: string) => [...store.accounts.values()].find((a) => a.name.includes(name))!;
  return { service, store, cards, holders, asked, inquiries, salesDocs, notes, audits, minutes, repo, event, quote, inquiry, accountOf, setClock: (d: Date) => { clock = d; } };
}

test('名前の見分け: 氏名・名字と敬称・アドレスで当て、別の名字の中には当てない', () => {
  const p = { names: ['山田 太郎'], emails: ['yamada@mihon.example'] };
  assert.equal(mentionOf('山田太郎様と会った', p), 'sure');
  assert.equal(mentionOf('山田　太郎に電話', p), 'sure');
  assert.equal(mentionOf('Yamada@mihon.example に送った', p), 'sure');
  assert.equal(mentionOf('山田部長が前向き', p), 'family');
  assert.equal(mentionOf('見本商事山田様に見積', p, ['株式会社見本商事', '見本商事']), 'family');
  assert.equal(mentionOf('小山田様に見積', p), 'maybe', '別の名字かもしれないものは、確かとは言わない');
  assert.equal(mentionOf('山田町の現場を見た', p), null);
  assert.equal(withoutPerson('小山田様と見本商事山田様', { ...p, company: '株式会社見本商事' }), '小山田様と見本商事（削除した人）', '別の名字は残す');
  assert.equal(withoutPerson('山田町の山田様', { names: ['山田'], emails: [] }), '山田町の（削除した人）');
  assert.equal(withoutPerson('山田 太郎様と山田部長へ。yamada@mihon.example', p), '（削除した人）と（削除した人）へ。（削除した人）');
});

test('本人の記録: 名刺・問い合わせ・出来事・フォローを集め、ほかの人と、迷うものに印を付ける。管理者だけ', async () => {
  const s = setup();
  s.cards.push(card({ id: 'c1' }), card({ id: 'c2', name: '田中 一', emails: ['tanaka@mihon.example'] }));
  await s.inquiry({ name: '山田', company: '見本商事', email: 'yamada@mihon.example', summary: '納期の相談' });
  await s.service.sync(T);
  const a = await s.accountOf('見本商事');
  await s.event(a.id, '山田様と田中様に会った');
  await s.event(a.id, '小山田様から電話');
  await s.event(a.id, '現場を見た');
  await s.store.createFollowup(T, { accountId: a.id, dealId: null, title: '山田様に電話', reason: '', signal: 'x', dueOn: '2026-12-25', ownerId: 'u1', origin: 'ai', needsContact: false, draft: null });
  assert.deepEqual(await s.service.people(member, a.id), [], '管理者でない人には、だれも出さない');
  assert.equal(await s.service.personRecord(member, a.id, 'contact:c1'), null);
  assert.equal(await s.service.erasePerson(member, a.id, 'contact:c1', ['card:c1']), null);
  assert.deepEqual((await s.service.people(boss, a.id)).map((p) => p.of).sort(), ['contact:c1', 'contact:c2'], '名刺と問い合わせの同じ人は 1 人にする');
  assert.equal(await s.service.personRecord(boss, a.id, 'contact:c9'), null, 'そのお客様の人でなければ出さない');
  const r = (await s.service.personRecord(boss, a.id, 'contact:c1'))!;
  const texts = r.items.map((i) => i.text).join('\n');
  assert.ok(!texts.includes('現場を見た'));
  assert.ok(!r.items.some((i) => i.key === 'card:c2'));
  assert.deepEqual(r.items.filter((i) => i.kind === 'inquiry').map((i) => i.doubt), ['']);
  assert.deepEqual(r.items.find((i) => i.text.includes('田中様'))?.others, ['田中 一']);
  assert.ok(r.items.find((i) => i.text.includes('小山田'))?.doubt, '別の名字かもしれないものは印を付ける');
  assert.equal(r.items.filter((i) => i.kind === 'followup').length, 1);
  const file = (await s.service.personFile(boss, a.id, 'contact:c1', r.items.filter((i) => !i.doubt).map((i) => i.key)))!;
  assert.match(file.name, /^山田 太郎様の記録_2026-12-21\.docx$/);
  assert.equal(Buffer.from(file.bytes).subarray(0, 2).toString(), 'PK');
  assert.ok(s.audits.some((x) => x.action === 'crm.person_export'));
});

test('削除して残るもの: 選んだ記録だけを消し、ほかの人の記録と書類は残す。束ね直しても戻らない', async () => {
  const s = setup();
  s.cards.push(card({ id: 'c1' }), card({ id: 'c2', name: '田中 一', emails: ['tanaka@mihon.example'] }));
  await s.inquiry({ name: '山田 太郎', company: '株式会社見本商事', email: 'yamada@mihon.example' });
  await s.quote({ party: '株式会社見本商事', person: '山田 太郎', items: [item('内装', 100_000)] });
  await s.service.sync(T);
  const a = await s.accountOf('見本商事');
  await s.event(a.id, '山田様に会った');
  await s.event(a.id, '田中様に会った');
  s.minutes.push({ id: 'm1', title: '見本商事様 打ち合わせ', body: '出席: 山田太郎', at: '2026-12-15T00:00:00.000Z' });
  await s.store.updateAccount(T, a.id, { summary: '山田様が前向き', summaryAt: NOW.toISOString() });
  const deal = (await s.store.listDeals(T, { accountId: a.id }))[0]!;
  await s.store.updateDeal(T, deal.id, { nextStep: '山田様に返事をうかがう' });
  s.holders.push({ userId: 'u2', contactId: 'p1' }, { userId: 'u2', contactId: 'p2' });
  const r = (await s.service.personRecord(boss, a.id, 'contact:c1'))!;
  assert.deepEqual(r.kept.map((k) => k.label), ['販売の書類', '会社の知識の議事録']);
  const done = (await s.service.erasePerson(boss, a.id, 'contact:c1', [...r.items.map((i) => i.key), 'card:c2', 'event:unknown']))!;
  assert.deepEqual([done.cards, done.inquiries, done.failed, done.account], [1, 1, 0, false]);
  assert.deepEqual(s.cards.map((c) => c.id), ['c2'], '画面から別の人の名刺の鍵を渡しても、消さない');
  assert.equal((await s.inquiries.list(T)).length, 0);
  assert.equal((await s.salesDocs.listDocs(T)).length, 1, '書類は残す');
  const events = (await s.store.eventsOf(T, a.id)).map((e) => e.summary).join('\n');
  assert.ok(!events.includes('山田') && events.includes('田中'));
  assert.equal((await s.store.getAccount(T, a.id))?.summary, '');
  assert.equal((await s.store.getDeal(T, deal.id))?.nextStep, '（削除した人）に返事をうかがう');
  const before = (await s.store.eventsOf(T, a.id)).length;
  await s.service.sync(T);
  assert.ok(!(await s.store.eventsOf(T, a.id)).some((e) => e.summary.includes('山田')), '束ね直しても、消した出来事は戻らない');
  assert.ok((await s.store.eventsOf(T, a.id)).length - before <= 1, '付くのは、新しい議事録だけ');
  assert.deepEqual(s.notes.filter((n) => n.title.includes('名刺の削除')).map((n) => n.userId), ['u2'], '持ち主 1 人に 1 度だけ頼む');
  assert.equal(notificationPath(s.notes.find((n) => n.title.includes('名刺の削除'))!), '/cards/p2');
  const audit = s.audits.find((x) => x.action === 'crm.person_erase');
  assert.ok(audit && !JSON.stringify(audit).includes('山田'), '監査ログに名前を残さない');
});

test('配った案内の記録と、返事の照合の印も、本人のものだけを開示して消す', async () => {
  const s = setup();
  s.cards.push(card({ id: 'c1' }), card({ id: 'c2', name: '田中 一', emails: ['tanaka@mihon.example'] }));
  await s.service.sync(T);
  const a = await s.accountOf('見本商事');
  const at = '2026-12-05T00:00:00.000Z';
  for (const [c, n] of [['c1', '山田 太郎'], ['c2', '田中 一']]) {
    await s.store.addEvent(T, { accountId: a.id, dealId: null, kind: 'outreach', at, direction: 'none', summary: `案内「休業」を送った（${n}様）`, source: 'outreach', sourceId: `ot_1:${c}`, userId: 'u2' });
  }
  // 会社で見せる案内と、送った人だけに見える案内
  const ref = (e: string) => outreachPersonRef(T, e);
  for (const [id, shared] of [['ot_1', true], ['ot_2', false]] as const) {
    const w = { tenantId: T, userId: 'u2' };
    await s.store.saveOutreach(w, { id, source: 'bulk', sourceId: id, title: '休業', sentAt: at, channels: ['mail'], advertising: false, shared, senderId: 'u2', mailSent: 2, lineSent: null });
    await s.store.addOutreachReplies(w, ['yamada@mihon.example', 'tanaka@mihon.example'].map((e) => ({ outreachId: id, kind: 'reply' as const, refId: ref(e), accountId: a.id, at, direct: true, basis: '案内への返信', judged: true, counted: true })));
  }
  const r = (await s.service.personRecord(boss, a.id, 'contact:c1'))!;
  const texts = r.items.map((i) => i.text).join('\n');
  assert.ok(texts.includes('（山田 太郎様）') && !texts.includes('田中'), texts);
  await s.service.erasePerson(boss, a.id, 'contact:c1', r.items.map((i) => i.key));
  assert.deepEqual((await s.store.eventsOf(T, a.id)).filter((e) => e.source === 'outreach').map((e) => e.sourceId), ['ot_1:c2']);
  assert.deepEqual((await s.store.outreachResults({ tenantId: T, userId: 'u2' }, ['ot_1', 'ot_2'])).map((x) => x.refId), [ref('tanaka@mihon.example'), ref('tanaka@mihon.example')]);
  assert.equal(await s.store.addEvent(T, { accountId: a.id, dealId: null, kind: 'outreach', at, direction: 'none', summary: 'もう一度', source: 'outreach', sourceId: 'ot_1:c1', userId: 'u2' }), false, '見回りが、もう一度付けない');
});

test('見せる人に入っていないお客様は、名前だけを示す。消した名刺と問い合わせから付いた出来事は、そちらからも消す', async () => {
  const s = setup();
  s.cards.push(card({ id: 'c1' }), card({ id: 'c3', company: '見本工業', emails: ['yamada@mihon.example', 'taro@kogyo.example'] }));
  await s.store.createAccount(T, { name: '見本工業', nameKey: '見本工業', domains: ['kogyo.example'], kana: '', kind: 'company', status: 'active', statusByPerson: false, ownerId: 'u1', ownerByPerson: false, industry: '', address: '', website: '', referral: '' });
  await s.service.sync(T);
  const a = await s.accountOf('見本商事');
  const hidden = await s.accountOf('見本工業');
  await s.store.saveLink(T, { accountId: hidden.id, kind: 'contact', refId: 'c3', label: '山田', reason: 'name' });
  for (const e of s.store.events) if (e.sourceId.startsWith('c3:')) e.accountId = hidden.id;
  await s.event(hidden.id, '山田様と秘密の話');
  await s.store.updateAccount(T, hidden.id, { audience: { groups: [], users: ['u1'] } });
  const r = (await s.service.personRecord(boss, a.id, 'contact:c1'))!;
  assert.deepEqual(r.elsewhere, ['見本工業']);
  assert.ok(!JSON.stringify(r).includes('秘密'));
  await s.service.erasePerson(boss, a.id, 'contact:c1', r.items.map((i) => i.key));
  const left = (await s.store.eventsOf(T, hidden.id)).map((e) => e.summary);
  assert.deepEqual(left, ['山田様と秘密の話'], '見られない中身は消さない。元の名刺が無くなった出来事は消す');
  assert.equal(await s.service.personRecord(boss, hidden.id, 'contact:c3'), null);
});

test('個人のお客様は、すべて選べばお客様ごと消す。残した見積書から作り直さず、新しい見積書からは作る', async () => {
  const s = setup();
  await s.inquiry({ name: '高橋 さくら', email: 'sakura@home.example', summary: 'リフォームの相談' });
  await s.quote({ party: '高橋 さくら', items: [item('リフォーム', 300_000)], on: '2026-12-02' });
  await s.service.sync(T);
  const [p] = [...s.store.accounts.values()].filter((x) => x.kind === 'person');
  assert.ok(p);
  await s.event(p.id, '見積を渡した');
  const [person] = await s.service.people(boss, p.id);
  const r = (await s.service.personRecord(boss, p.id, person!.of))!;
  assert.equal(r.whole, p.name);
  assert.ok(r.items.some((i) => i.text.includes('見積を渡した')), 'お客様そのものの記録は、名前が書かれていなくても出す');
  const done = (await s.service.erasePerson(boss, p.id, person!.of, r.items.map((i) => i.key)))!;
  assert.equal(done.account, true);
  assert.equal(s.store.accounts.has(p.id), false);
  const count = s.store.accounts.size;
  await s.service.sync(T);
  assert.equal(s.store.accounts.size, count, '残した見積書から、同じお客様を作り直さない');
  await s.quote({ party: '高橋 さくら', items: [item('外壁', 500_000)], on: '2026-12-20', number: 'Q-new' });
  await s.service.sync(T);
  assert.ok(s.store.accounts.size >= 1, '新しい見積書からは、お客様を作る');
});

test('残す期間: 取引なしで 5 年たったお客様だけを、月に 1 回管理者に知らせる。選んだものを消し、書類は残す', async () => {
  const s = setup();
  s.cards.push(card({ id: 'c1', createdAt: '2020-01-10T00:00:00.000Z' }), card({ id: 'c5', name: '伊藤 健', company: '見本建設', emails: ['ito@kensetsu.example'], createdAt: '2020-02-10T00:00:00.000Z' }));
  await s.quote({ party: '株式会社見本商事', items: [item('内装', 1)], on: '2020-01-20' });
  await s.service.sync(T);
  const [a, b] = [await s.accountOf('見本商事'), await s.accountOf('見本建設')];
  for (const d of await s.store.listDeals(T, { accountId: a.id })) await s.store.updateDeal(T, d.id, { outcome: 'lost', closedAt: '2020-02-01T00:00:00.000Z' });
  await s.store.updateAccount(T, a.id, { status: 'none', statusByPerson: true, audience: { groups: [], users: ['u1'] } });
  await s.store.updateAccount(T, b.id, { status: 'dormant', statusByPerson: true });
  assert.deepEqual(await s.service.expiredAccounts(member), []);
  assert.equal(await s.service.eraseExpired(member, [a.id]), null);
  const list = await s.service.expiredAccounts(boss);
  assert.deepEqual(list.map((x) => [x.id, x.lastOn]), [[a.id, '2020-01-20']], '休眠のお客様は出さない');
  assert.deepEqual(list[0]!.kept, [{ label: '見積書と納品書', count: 1 }]);
  await s.service.patrolMonth(T);
  await s.service.patrolMonth(T);
  const sent = s.notes.filter((n) => n.title.includes('5 年たった'));
  assert.deepEqual(sent.map((n) => n.userId), ['boss'], '管理者に、月に 1 度だけ');
  assert.equal(notificationPath(sent[0]!), '/crm/expired');
  s.setClock(new Date('2027-01-05T01:00:00Z'));
  await s.service.patrolMonth(T);
  assert.equal(s.notes.filter((n) => n.title.includes('5 年たった')).length, 2, '残っていれば、次の月にもう一度');
  assert.deepEqual(await s.service.eraseExpired(boss, [a.id, b.id]), { accounts: 1, failed: 0 }, '期間を過ぎていないものは、渡されても消さない');
  assert.deepEqual(s.cards.map((c) => c.id), ['c5']);
  assert.equal((await s.salesDocs.listDocs(T)).length, 1);
  await s.service.sync(T);
  assert.equal(await s.accountOf('見本商事'), undefined, '残した見積書から戻らない');
});

test('見積書の案: 宛先・担当者と、前の書類の品目と単価を返す。単価は前の書類にある値だけ', async () => {
  const s = setup();
  s.cards.push(card({ id: 'c1' }));
  await s.quote({ party: '株式会社見本商事', person: '山田 太郎', items: [item('デザイン', 300_000), item('保守', null)], on: '2026-10-01', number: 'Q-a' });
  await s.quote({ party: '株式会社見本商事', person: '山田 太郎', items: [item('デザイン', 280_000)], on: '2026-11-01', number: 'Q-b' });
  await s.quote({ party: '見本商事販売', items: [item('別の会社の品目', 1)], on: '2026-11-02', number: 'Q-c' });
  await s.service.sync(T);
  const docs = new SalesDocService({ store: s.salesDocs, repo: s.repo } as never);
  const ctx = (access: boolean) => ({ tenantId: T, userId: 'u1', crm: { service: s.service }, salesDocs: { service: docs, access: async () => (access ? {} : null) } }) as unknown as ToolContext;
  const r = await crmQuoteContext.invoke({ account: '株式会社見本商事' }, ctx(false)) as { to: string; person: string; email: string; items: { name: string; unitPrice: number | null; from: string }[] };
  assert.deepEqual([r.to, r.person, r.email], ['株式会社見本商事', '山田 太郎', 'yamada@mihon.example']);
  assert.deepEqual(r.items.map((i) => [i.name, i.unitPrice]), [['デザイン', 280_000], ['保守', null]], 'いちばん新しい単価。書かれていない単価は埋めない。ほかの会社の品目は出さない');
  assert.match(r.items[0]!.from, /2026-11-01 の見積書 Q-b/);
  const a = await s.accountOf('株式会社見本商事');
  await s.store.updateAccount(T, a.id, { ownerId: 'u2', audience: { groups: [], users: ['u2'] } });
  assert.equal((await crmQuoteContext.invoke({ account: '株式会社見本商事' }, ctx(true)) as { available: boolean }).available, false, '見せる人に入っていなければ返さない');
});

const page = (title: string, body: string) => ({ status: 200, contentType: 'text/html', body: `<html><head><title>${title}</title></head><body>${body}</body></html>` });
const NEWS_SITE = {
  'https://mihon.example/robots.txt': { status: 404, contentType: 'text/plain', body: '' },
  'https://mihon.example/': page('見本商事', '<a href="/news">お知らせ</a><a href="/login">ログイン</a>'),
  'https://mihon.example/news': page('お知らせ', '<ul><li><a href="/news/3">2026.12.01 新店舗を開きました</a></li><li><a href="/news/2">2026年10月5日 展示会に出ます</a></li><li><a href="/news/1">2019年1月5日 新年のごあいさつ</a></li></ul>'),
};
const llm = (text: string, seen: string[] = []) => async () => ({ name: 'fake', complete: async (r: { messages: { content: string }[] }) => { seen.push(r.messages[0]!.content); return { text }; } }) as never;

test('日付: 書かれた年月日だけを読む', () => {
  assert.deepEqual(datesIn('2026.12.1 と 2026年10月05日、令和8年3月4日。12月3日（年が無い）、2026/13/40'), ['2026-12-01', '2026-10-05', '2026-03-04']);
});

test('訪問の準備の Web: お客様のサイトから 1 年以内の知らせを選ぶ。材料に無い日付と URL は捨てる', async () => {
  const pages = new MockPageFetcher(NEWS_SITE as never);
  const plain = await customerNews({ pages, research: null, llm: async () => null, now: NOW }, { name: '見本商事', sites: ['mihon.example'] });
  assert.deepEqual(plain.items, [
    { on: '2026-12-01', title: '新店舗を開きました', url: 'https://mihon.example/news/3' }, { on: '2026-10-05', title: '展示会に出ます', url: 'https://mihon.example/news/2' },
  ]);
  assert.ok(!pages.requested.some((u) => u.includes('login')));
  const made = JSON.stringify({ items: [
    { on: '2026-12-01', title: '新店舗', url: 'https://mihon.example/news/3' }, { on: '2026-12-15', title: '作り話', url: 'https://mihon.example/news/3' }, { on: '2026-12-01', title: '別の場所', url: 'https://evil.example/' },
  ] });
  const r = await customerNews({ pages, research: null, llm: llm(made), now: NOW }, { name: '見本商事', sites: ['mihon.example'] });
  assert.deepEqual(r.items.map((i) => i.title), ['新店舗']);
});

test('訪問の準備の Web: サイトが分からなければ会社名だけで探し、個人のお客様は探さない。外に出さない会社では探さない', async () => {
  const asked: string[] = [];
  const research = { name: 'gemini', research: async (topic: string) => { asked.push(topic); return { source: 'gemini', text: '2026年11月20日に新工場が完成した', sources: [{ title: '記事', url: 'https://news.example/1' }], queries: [], tokensUsed: 0 }; } } as never;
  const answer = JSON.stringify({ items: [{ on: '2026-11-20', title: '新工場が完成', url: 'https://news.example/1' }] });
  const r = await customerNews({ pages: new MockPageFetcher({}), research, llm: llm(answer), now: NOW }, { name: '見本商事', sites: [] });
  assert.equal(r.from, 'search');
  assert.match(r.note, /同じ名前の別の会社/);
  assert.deepEqual(asked, ['見本商事 新しいお知らせ']);
  assert.equal((await customerNews({ pages: null, research, llm: llm(answer), now: NOW }, { name: '見本商事', sites: ['mihon.example'] })).items.length, 0);
  assert.equal(asked.length, 1);

  const s = setup();
  await s.inquiry({ name: '高橋 さくら', email: 'sakura@home.example' });
  await s.service.sync(T);
  const person = [...s.store.accounts.values()].find((x) => x.kind === 'person')!;
  const out = await crmVisitNews.invoke({ account: person.name }, { tenantId: T, userId: 'u1', crm: { service: s.service }, research } as unknown as ToolContext) as { news: unknown[]; note: string };
  assert.deepEqual(out.news, []);
  assert.match(out.note, /個人のお客様/);
  assert.equal(asked.length, 1, '個人の名前を外に出さない');
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 消した出来事を覚えて付け直さない。お客様ごと消す。ほかの会社には触れない', { url: APP, migration: 298, ready: (c) => c.query('select 1 from crm_forgotten limit 0') }, async () => {
  const store = new PostgresCrmStore(APP);
  const t = 't-alpha';
  const tag = `crm-person-${Date.now()}`;
  const mk = (n: string) => store.createAccount(t, { name: `${tag} ${n}`, nameKey: `${tag}${n}`, domains: [], kana: '', kind: 'company', status: 'none', statusByPerson: true, ownerId: '', ownerByPerson: false, industry: '', address: '', website: '', referral: '' });
  const [a, b] = [await mk('甲'), await mk('乙')];
  try {
    const ev = (accountId: string, n: string, at: string) => ({ accountId, dealId: null, kind: 'met' as const, at, direction: 'none' as const, summary: n, source: 'cards' as const, sourceId: `${tag}:${n}`, userId: '' });
    await store.addEvent(t, ev(a, '1', '2026-12-01T00:00:00.000Z'));
    await store.addEvent(t, ev(a, '2', '2026-12-05T00:00:00.000Z'));
    await store.addEvent(t, ev(b, '3', '2026-12-05T00:00:00.000Z'));
    await store.saveLink(t, { accountId: a, kind: 'contact', refId: tag, label: '山田', reason: 'name' });
    const none = { events: [], followups: [], links: [], relations: [], forget: [] };
    await store.erase('t-beta', { ...none, forget: [{ source: 'cards', sourceId: `${tag}:2` }], links: [{ kind: 'contact', refId: tag }] });
    assert.equal((await store.eventsOf(t, a)).length, 2, 'ほかの会社からは消せない');
    await store.erase(t, { ...none, forget: [{ source: 'cards', sourceId: `${tag}:2` }], links: [{ kind: 'contact', refId: tag }] });
    assert.deepEqual((await store.eventsOf(t, a)).map((e) => e.summary), ['1']);
    assert.equal(new Date((await store.getAccount(t, a))!.lastEventAt!).toISOString(), '2026-12-01T00:00:00.000Z', '最後の出来事の日を数え直す');
    assert.equal((await store.linksOf(t, a)).length, 0);
    assert.ok((await store.eventSourceIds(t, 'cards')).has(`${tag}:2`), '見たものとして数える');
    assert.equal(await store.addEvent(t, ev(a, '2', '2026-12-05T00:00:00.000Z')), false, '付け直さない');
    await store.updateAccount(t, b, { mergedInto: a });
    await store.removeAccount('t-beta', a);
    assert.ok(await store.getAccount(t, a));
    await store.removeAccount(t, a);
    assert.deepEqual([await store.getAccount(t, a), await store.getAccount(t, b)], [null, null], 'まとめたお客様も一緒に消す');
    assert.equal((await store.eventsOf(t, b)).length, 0);
    await store.saveMonth(t, '1998-01', { expiredNotifiedAt: '1998-01-05T00:00:00.000Z' });
    await store.saveMonth(t, '1998-01', { review: 'x' });
    assert.ok((await store.getMonth(t, '1998-01'))!.expiredNotifiedAt);
  } finally {
    await store.removeAccount(t, a).catch(() => undefined);
    const c = new pg.Client({ connectionString: APP });
    await c.connect();
    await c.query(`select set_config('app.tenant_id', $1, false)`, [t]);
    await c.query('delete from crm_forgotten where tenant_id = $1 and source_id like $2', [t, `${tag}%`]);
    await c.query(`delete from crm_months where tenant_id = $1 and month = '1998-01'`, [t]);
    await c.end();
    await store.close();
  }
});

dbTest('置き場（PostgreSQL）: 「自分だけ」の名刺は持ち主だけを返し、名刺の無い連絡先はごみ箱に 30 日で消す', { url: APP, migration: 298, ready: (c) => c.query(`select * from m2o_private_contact_holders('x', '{}', '', '') limit 0`) }, async () => {
  const store = new PostgresContactStore(APP);
  const t = 't-alpha';
  const tag = `cp${Date.now()}`;
  const c = new pg.Client({ connectionString: APP });
  await c.connect();
  const owner = (await c.query<{ id: string }>(`select set_config('app.tenant_id', $1, false)`, [t]), await c.query<{ id: string }>(`select id from users where tenant_id = $1 and status = 'active' limit 1`, [t])).rows[0]!.id;
  await c.query(`select set_config('app.user_id', $1, false)`, [owner]);
  const add = (id: string, scope: string, trashedDays: number | null) => c.query(
    `insert into contacts (id, tenant_id, scope, owner_user_id, name, company, emails, status, trashed_at, created_by) values ($1, $2, $3, $4, '山田 太郎', '見本商事', $5, $6, ${trashedDays === null ? 'null' : `now() - interval '${trashedDays} days'`}, $4)`,
    [id, t, scope, owner, [`${tag}@mihon.example`], trashedDays === null ? 'active' : 'trash']);
  try {
    await add(`${tag}-p`, 'personal', null);
    await add(`${tag}-s`, 'company', null);
    await add(`${tag}-old`, 'company', 31);
    await add(`${tag}-new`, 'company', 3);
    const key = { emails: [`${tag.toUpperCase()}@mihon.example`], name: '', company: '' };
    assert.deepEqual(await store.privateHolders(t, key), [{ userId: owner, contactId: `${tag}-p` }], '会社で共有の名刺は含めない');
    assert.deepEqual(await store.privateHolders('t-beta', key), [], 'ほかの会社からは引けない');
    assert.ok((await store.purgeBareContacts()).includes(t));
    const left = (await c.query<{ id: string }>('select id from contacts where id like $1 order by id', [`${tag}%`])).rows.map((r) => r.id);
    assert.deepEqual(left, [`${tag}-new`, `${tag}-p`, `${tag}-s`]);
  } finally {
    await c.query('delete from contacts where id like $1', [`${tag}%`]).catch(() => undefined);
    await c.end();
    await store.close();
  }
});
