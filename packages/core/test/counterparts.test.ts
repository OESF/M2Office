/**
 * @file 知っている相手の単体テスト（仕様書 第53.5節、Q-440）。
 *
 * - 名刺・販売の書類・返事をした問い合わせ・契約から集め、記録から種類を推す。契約の相手の会社はドメインで持つ
 * - 自分の会社のドメインとフリーメールを会社のドメインにしない
 * - 集め直しで、人が直したものは上書きせず、元の記録が無くなった相手は外す
 * - 差出人はアドレスを先に、無ければドメインで引き、外したものは知らない相手にする
 * - 秘書に頼んで直す（種類・外す・足す）。一覧は管理者だけ、使えるのは問い合わせの記録を使える人だけ
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CounterpartService, MemoryCounterpartStore, counterpartsCorrect, counterpartsList, gatherCounterparts, readTriggers,
  type CounterpartSources, type ToolContext,
} from '../src/index.js';

/** フリーメールのドメインの見本（本物のドメインをテストに書かない）。 */
const PERSONAL = ['free.example'];

const seeds = {
  contacts: [
    { email: 'Yamada@Partner.example', name: '山田', company: '株式会社パートナー' },
    { email: 'sato@partner.example', name: '佐藤', company: 'パートナー' },
    { email: 'kimura@free.example', name: '木村', company: 'パートナー' },
    { email: 'self@corp.example', name: '自分', company: '見本商事' },
    { email: 'tax@advisor.example', name: '税の先生', company: '会計事務所' },
  ],
  sales: [{ email: 'buyer@shop.example', name: '買い手', company: 'ショップ' }],
  inquiries: [{ email: 'asker@free.example', name: '問い合わせた人', company: '' }],
  contracts: ['株式会社パートナー'],
};

test('会社の記録から集め、記録から種類を推す。契約の相手の会社はドメインで持つ', () => {
  const list = gatherCounterparts(seeds, ['corp.example'], new Date('2026-12-14T00:00:00Z'), PERSONAL);
  const by = (v: string) => list.find((c) => c.value === v);
  assert.equal(by('yamada@partner.example')?.relation, 'partner', '契約の相手の会社の人は取引先');
  assert.equal(by('partner.example')?.match, 'domain');
  assert.equal(by('partner.example')?.company, '株式会社パートナー');
  assert.equal(by('free.example'), undefined, 'フリーメールは会社のドメインにしない');
  assert.equal(by('kimura@free.example')?.relation, 'other', 'フリーメールの人は、その人のアドレスだけで持つ');
  assert.equal(by('self@corp.example'), undefined, '自分の会社の人は作らない');
  assert.equal(by('buyer@shop.example')?.relation, 'customer', '販売の書類の相手はお客様');
  assert.equal(by('asker@free.example')?.relation, 'customer', '返事をした問い合わせの相手はお客様');
  assert.equal(by('tax@advisor.example')?.relation, 'other', '名刺だけならその他');
});

function setup() {
  const store = new MemoryCounterpartStore();
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  let current = { ...seeds, contacts: [...seeds.contacts] };
  const sources: CounterpartSources = {
    contacts: async () => current.contacts, salesParties: async () => current.sales,
    repliedInquiries: async () => current.inquiries, contractParties: async () => current.contracts,
  };
  const repo = {
    listUsers: async () => [{ id: 'boss', email: 'boss@corp.example', roles: ['admin'], status: 'active' }, { id: 'u1', email: 'u1@corp.example', roles: ['member'], status: 'active' }],
    findUserById: async (_t: string, id: string) => (id === 'boss' ? { id, roles: ['admin'] } : { id, roles: ['member'] }),
    appendAudit: async (a: { action: string; detail: Record<string, unknown> }) => { audits.push(a); },
  };
  const service = new CounterpartService({ store, repo: repo as never, sources, personalDomains: PERSONAL });
  return { service, store, audits, repo, set: (f: (c: typeof current) => typeof current) => { current = f(current); } };
}

test('集め直し: 人が直したものは上書きせず、元の記録が無くなった相手は外す', async () => {
  const s = setup();
  const first = await s.service.refresh('t');
  assert.ok(first.added >= 7);
  assert.deepEqual(await s.service.refresh('t'), { added: 0, changed: 0, removed: 0 }, '変わらなければ書かない');
  assert.equal((await s.service.correct('t', 'u1', 'tax@advisor.example', { relation: 'advisor' })).ok, true);
  s.set((c) => ({ ...c, contacts: c.contacts.filter((x) => x.email !== 'tax@advisor.example' && x.email !== 'kimura@free.example') }));
  const r = await s.service.refresh('t');
  assert.equal(r.removed, 1, '元の記録が無くなった相手は外す（人が直したものは残す）');
  assert.equal((await s.service.of('t', 'tax@advisor.example'))?.relation, 'advisor', '人が直した種類は残る');
  assert.equal(await s.service.of('t', 'kimura@free.example'), null);
});

test('差出人はアドレスを先に、無ければ会社のドメインで引く。外したものは知らない相手', async () => {
  const s = setup();
  await s.service.refresh('t');
  assert.equal((await s.service.of('t', 'Yamada@partner.example'))?.match, 'address');
  const byDomain = await s.service.of('t', 'new.person@partner.example');
  assert.equal(byDomain?.match, 'domain', '契約の相手の会社の誰からでも');
  assert.equal(byDomain?.relation, 'partner');
  assert.equal(await s.service.of('t', 'stranger@unknown.example'), null);
  const r = await s.service.correct('t', 'u1', 'パートナー', { exclude: true });
  assert.ok(r.ok && r.counterparts.length >= 2, '会社の名前で、同じ会社の人とドメインをまとめて外す');
  assert.equal(await s.service.of('t', 'new.person@partner.example'), null, '外したものは知らない相手');
  assert.ok(!JSON.stringify(s.audits).includes('partner.example'), '監査ログにアドレスを残さない');
});

test('直す: 知らないアドレスやドメインは人が足した相手として作り、フリーメールのドメインは会社にしない', async () => {
  const s = setup();
  const added = await s.service.correct('t', 'u1', 'lawyer@law.example', { relation: 'advisor', name: '弁護士の先生' });
  assert.ok(added.ok);
  assert.equal((await s.service.of('t', 'lawyer@law.example'))?.relation, 'advisor');
  await s.service.refresh('t');
  assert.ok(await s.service.of('t', 'lawyer@law.example'), '人が足した相手は集め直しで消さない');
  assert.equal((await s.service.correct('t', 'u1', 'free.example', { relation: 'partner' })).ok, false);
  assert.equal((await s.service.correct('t', 'u1', '知らない人', { relation: 'partner' })).ok, false);
  assert.equal((await s.service.correct('t', 'u1', 'lawyer@law.example', {})).ok, false, '何を直すか分からなければ直さない');
});

test('道具: 一覧は管理者だけ、使えるのは問い合わせの記録を使える人だけ', async () => {
  const s = setup();
  await s.service.refresh('t');
  const ctx = (userId: string, access: boolean) => ({
    tenantId: 't', userId, repo: s.repo, counterparts: s.service, inquiries: { service: {} as never, access: async () => access },
  }) as unknown as ToolContext;
  assert.equal((await counterpartsList.invoke({}, ctx('u1', true)) as { available: boolean }).available, false, '管理者でなければ一覧は見られない');
  const listed = await counterpartsList.invoke({ q: 'partner.example' }, ctx('boss', true)) as { available: boolean; items: { value: string; match: string; relation: string }[] };
  assert.equal(listed.available, true);
  assert.deepEqual(listed.items.find((i) => i.match === '会社のドメイン'), { ...listed.items.find((i) => i.match === '会社のドメイン')!, value: 'partner.example', relation: '取引先' });
  assert.ok(listed.items.every((i) => i.relation === '取引先'), '契約の相手の会社の人は取引先');
  assert.equal((await counterpartsCorrect.invoke({ target: 'tax@advisor.example', relation: 'advisor' }, ctx('u1', false)) as { ok: boolean }).ok, false);
  const fixed = await counterpartsCorrect.invoke({ target: 'tax@advisor.example', relation: 'advisor' }, ctx('u1', true)) as { ok: boolean; items: { relation: string }[] };
  assert.equal(fixed.ok, true);
  assert.equal(fixed.items[0]!.relation, '顧問');
});

test('入口の宣言: external は真か偽だけ', () => {
  const files = (o: Record<string, object>) => new Map(Object.entries(o).map(([k, v]) => [k, JSON.stringify(v)]));
  const ok = readTriggers(files({ 'triggers/a.json': { kind: 'mail', name: 'a', address: 'toiawase', external: true } }), 'skill.x', ['x']);
  assert.equal(ok.triggers[0]?.kind === 'mail' && ok.triggers[0].external, true);
  const bad = readTriggers(files({ 'triggers/a.json': { kind: 'mail', name: 'a', address: 'toiawase', external: 'yes' } }), 'skill.x', ['x']);
  assert.ok(bad.problems.some((p) => p.includes('external')));
});
