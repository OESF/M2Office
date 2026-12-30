/**
 * @file 満足度の調べの単体テスト（仕様書 第60.19.5節・第60.19.9節・第60.19.14節、ADR-0230）。
 *
 * 会社が始めるまで動かないこと、承認した中身だけを送ること、開いただけでは答えにならないこと、偽の鍵、半年に 1 回、配信を停止した人、
 * 宣伝の混じる文を使わないこと、低い答えの知らせ、見せる人を決めたお客様が漏れないこと、10 件より少ないと平均を出さないこと、本人の求めでの削除、PostgreSQL の置き場。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, surveyFigures, surveyLines, type TenantSettings } from '@m2office/shared';
import {
  CRM_SURVEY, CrmService, MemoryCrmStore, MemoryCrmSurveyStore, MockMailbox, PostgresCrmStore, PostgresCrmSurveyStore, SecretBox, StubLlmProvider, crmSurveySend, crmSurveySettings, crmSurveys, nameKeyOf,
  plainSurveyText, renderSurveyDone, renderSurveyPage, surveyVoices, writeSurveys, type CrmSourceContact, type CrmSourceDoc, type CrmSourceInquiry, type LlmProvider, type Repository, type ToolContext,
} from '../src/index.js';
import { dbTest } from './db.js';

const T = 't1';
/** 木曜日の朝（日本時間 10 時）。 */
const NOW = new Date('2026-12-10T01:00:00Z');
const DAY = 86_400_000;
const u1 = { tenantId: T, userId: 'u1' };
const u2 = { tenantId: T, userId: 'u2' };
const boss = { tenantId: T, userId: 'boss' };
const dayAgo = (n: number, from = NOW) => new Date(from.getTime() - n * DAY).toISOString().slice(0, 10);

/** 決まった答えを返す推論。 */
const says = (f: (prompt: string) => unknown) => ({ name: 'fake', complete: async (r: { messages: { content: string }[] }) => ({ text: JSON.stringify(f(r.messages.at(-1)!.content)) }) }) as unknown as LlmProvider;

async function setup(o: { mailbox?: string; llm?: LlmProvider; on?: boolean; sendFails?: (to: string) => Error | null } = {}) {
  let clock = NOW;
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '見本の会社' }, crm: { enabled: true, managers: [], fiscalStartMonth: null, survey: o.on ?? true } };
  const users = ['u1', 'u2', 'boss'].map((id) => ({ id, email: `${id}@alpha.example.jp`, displayName: id, roles: [id === 'boss' ? 'admin' : 'member'], status: 'active' }));
  const notices: { userId: string; title: string }[] = [];
  const audits: string[] = [];
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, key: 'crm', v: TenantSettings['crm']) => { settings[key] = v; },
    listGroups: async () => [], listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS, listKnowledge: async () => [],
    createNotification: async (n: { userId: string; title: string }) => { notices.push(n); }, appendAudit: async (a: { action: string }) => { audits.push(a.action); },
    findTenantById: async (id: string) => (id === T ? { id, name: '見本', subdomain: 'a' } : null), getGoogleConnection: async () => null,
    getTenantCredential: async (_t: string, kind: string) => (kind === 'inquiry_mailbox' && o.mailbox ? { meta: { email: o.mailbox, mock: true }, secretEnc: null, updatedAt: 'x' } : null),
  } as unknown as Repository;
  const store = new MemoryCrmStore(() => clock);
  const surveyStore = new MemoryCrmSurveyStore();
  const data = { docs: [] as CrmSourceDoc[], inquiries: [] as CrmSourceInquiry[], contacts: [] as CrmSourceContact[], optedOut: new Set<string>() };
  const mails: { from: string; to: string; subject: string; body: string; stop: string }[] = [];
  const batches: { userId: string; batchId: string }[] = [];
  const replies: string[] = [];
  const box = new SecretBox('k');
  const people = { cards: [] as unknown[] };
  const service = new CrmService({
    store, repo, now: () => clock, llmFor: async () => o.llm ?? new StubLlmProvider(),
    sources: {
      docs: async () => data.docs, inquiries: async () => data.inquiries, contacts: async () => data.contacts,
      optedOut: async (_t: string, emails: string[]) => new Set(emails.filter((e) => data.optedOut.has(e))),
    } as never,
    people: {
      cards: async () => people.cards, removeCard: async () => { people.cards = []; return true; }, privateHolders: async () => [], inquiries: async () => [], removeInquiries: async () => 0,
      papers: async () => ({ docs: 1, orders: 0 }),
    } as never,
    survey: {
      store: surveyStore, box, mailbox: { repo, box, sourceFor: () => 'mock' } as never, appUrl: async () => 'http://a.example',
      mail: { send: async (who: { userId: string }, m: { to: string[]; subject: string; body: string; listUnsubscribe?: string }) => {
        const err = o.sendFails?.(m.to[0]!); if (err) throw err;
        mails.push({ from: who.userId, to: m.to[0]!, subject: m.subject, body: m.body, stop: m.listUnsubscribe ?? '' }); return { id: 'm' };
      } } as never,
      submitBatch: async (_t, userId, batchId) => { batches.push({ userId, batchId }); return `run-${batches.length}`; },
      submitReply: async (_t, _u, followupId) => { replies.push(followupId); return `reply-${replies.length}`; },
    },
  });
  const surveys = service.surveys!;
  const account = async (name: string, ownerId = 'u1') => {
    const id = await store.createAccount(T, {
      name, nameKey: nameKeyOf(name), kana: '', kind: 'company', status: 'active', statusByPerson: false, ownerId, ownerByPerson: false, industry: '', address: '', phone: '', website: '', domains: [], referral: '',
    } as never);
    await store.saveLink(T, { accountId: id, kind: 'party', refId: nameKeyOf(name), reason: 'name' } as never);
    return id;
  };
  /** 納めて 14 日たったお客様を 1 社足す。 */
  const delivered = async (n: number | string, x: { email?: string; person?: string; ago?: number; ownerId?: string; name?: string } = {}) => {
    const name = x.name ?? `見本${n}商店`;
    const id = (await store.listAccounts?.(T, {} as never).catch(() => []) as { id: string; name: string }[]).find((a) => a.name === name)?.id ?? await account(name, x.ownerId);
    data.docs.push({ id: `d${n}`, kind: 'delivery', number: '1', version: 1, partyName: name, partyEmail: x.email ?? `c${n}@mihon.example`, partyPerson: x.person ?? '', total: 1, issuedOn: dayAgo(x.ago ?? 14, clock), validUntil: null, outcome: null, outcomeNote: '', orderId: null, subject: `棚${n}` } as never);
    return id;
  };
  /** 承認に回し、承認した形で送る。 */
  const sendAll = async () => {
    const n = batches.length;
    await surveys.weekly(T);
    for (const b of batches.slice(n)) {
      const w = { tenantId: T, userId: b.userId };
      const p = await surveys.prepare(w, b.batchId);
      assert.ok('digest' in p, JSON.stringify(p));
      await surveys.send(w, b.batchId, p.digest);
    }
  };
  const keyOf = (i: number) => /public\/survey\/(\S+)/.exec(mails[i]!.body)![1]!;
  return { service, people, surveys, store, surveyStore, settings, data, mails, batches, replies, notices, audits, account, delivered, sendAll, keyOf, get clock() { return clock; }, go: (days: number) => { clock = new Date(clock.getTime() + days * DAY); } };
}

test('会社が始めるまで動かず、始める・止めるは会社の管理者だけ。週に 1 回だけ選び、休みの日は選ばない', async () => {
  const s = await setup({ on: false });
  await s.delivered(1);
  assert.equal(await s.surveys.weekly(T), 0);
  assert.equal((await s.surveys.setEnabled(u1, true)).ok, false);
  assert.deepEqual(await s.surveys.setEnabled(boss, true), { ok: true, on: true });
  assert.deepEqual(s.audits, ['crm.survey_on']);
  s.go(2); // 土曜日
  assert.equal(await s.surveys.weekly(T), 0);
  s.go(2);
  assert.equal(await s.surveys.weekly(T), 1);
  assert.deepEqual(s.batches.map((b) => b.userId), ['u1'], '主な担当が承認する');
  assert.equal(s.mails.length, 0, '承認の前には 1 通も送らない');
  await s.delivered(2);
  s.go(1);
  assert.equal(await s.surveys.weekly(T), 0, '次の週まで選ばない');
  s.go(6);
  assert.equal(await s.surveys.weekly(T), 1, '承認を待つ 1 通は選び直さない');
});

test('承認: 承認した中身だけを送る。ほかの人は承認できず、外した人には送らず、2 度は送らない', async () => {
  const s = await setup();
  await s.delivered(1);
  await s.delivered(2);
  await s.surveys.weekly(T);
  const { batchId } = s.batches[0]!;
  assert.ok('reason' in await s.surveys.prepare(u2, batchId), 'ほかの人の分は無いものとして扱う');
  assert.equal(await s.surveys.recipients(u2, batchId), null);
  const p = await s.surveys.prepare(u1, batchId);
  assert.ok('digest' in p);
  assert.match(p.shown, /宛先: 2 人/);
  assert.match(p.shown, /c1@mihon\.example/);
  assert.ok('reason' in await s.surveys.send(u1, batchId, 'ちがう印'));
  assert.ok('reason' in await s.surveys.send(u2, batchId, p.digest));
  assert.equal(s.mails.length, 0);
  const list = (await s.surveys.recipients(u1, batchId))!;
  const c2 = list.find((x) => x.email === 'c2@mihon.example')!;
  assert.equal(await s.surveys.setRemoved(u2, batchId, c2.id, true), false);
  assert.equal(await s.surveys.setRemoved(u1, batchId, c2.id, true), true);
  assert.deepEqual(await s.surveys.send(u1, batchId, p.digest), { sent: 1, skipped: 0, failed: 0, reason: '' });
  assert.deepEqual(s.mails.map((m) => [m.from, m.to]), [['u1', 'c1@mihon.example']]);
  assert.match(s.mails[0]!.body, /お答えは、当社の担当が今後の対応に使います。/);
  assert.match(s.mails[0]!.stop, /\/v1\/unsubscribe\//);
  assert.ok('reason' in await s.surveys.send(u1, batchId, p.digest));
  assert.equal(s.mails.length, 1);
  assert.equal(await s.surveys.recipients(u1, batchId), null, '送った後は外せない');
});

test('道具: 送る道具は、承認の前の確かめで中身を並べ、止めていれば承認に進まない。業務では承認の段の後にだけ使う', async () => {
  const s = await setup();
  await s.delivered(1);
  await s.surveys.weekly(T);
  const ctx = { ...u1, crm: { service: s.service } } as unknown as ToolContext;
  const r = await crmSurveySend.prepare!({ batchId: s.batches[0]!.batchId }, ctx) as { kind: string; audience?: string; args?: Record<string, unknown> };
  assert.deepEqual([crmSurveySend.risk, r.kind, r.audience], ['external-send', 'ready', 'external']);
  const steps = CRM_SURVEY.steps.map((x) => [x.type, x.type === 'agent' ? x.tools : []]);
  assert.deepEqual(steps, [['agent', ['crm.survey_draft']], ['approval', []], ['agent', ['crm.survey_send']]]);
  assert.equal((await crmSurveySettings.invoke({ on: false }, ctx) as { done: boolean }).done, false, '管理者でなければ止められない');
  s.settings.crm.survey = false;
  assert.equal((await crmSurveySend.prepare!({ batchId: s.batches[0]!.batchId }, ctx) as { kind: string }).kind, 'problem');
  assert.equal((await crmSurveySend.invoke(r.args!, ctx) as { available: boolean }).available, false);
  assert.equal(s.mails.length, 0);
});

test('相手: 配信を停止した人・社内の人・半年のうちに聞いた人・見せる人にいない担当には聞かず、苦情の対応中は見送る', async () => {
  const s = await setup();
  await s.delivered(1);
  await s.delivered(2);
  await s.delivered(3, { email: 'x@alpha.example.jp' });
  await s.delivered(4, { email: '' });
  await s.delivered(5, { ownerId: '' });
  const angry = await s.delivered(6);
  await s.store.createFollowup(T, { accountId: angry, dealId: null, title: '不満の声に応える', reason: '', signal: 'inquiry:x', dueOn: dayAgo(0), ownerId: 'u1', origin: 'ai', needsContact: true, draft: null });
  s.data.optedOut.add('c2@mihon.example');
  await s.sendAll();
  assert.deepEqual(s.mails.map((m) => m.to), ['c1@mihon.example']);
  // 別の納品でも、同じ人には半年のうちは聞かない
  s.go(103);
  await s.delivered(7, { name: '見本1商店', email: 'c1@mihon.example' });
  await s.sendAll();
  assert.equal(s.batches.length, 1, '選ぶ日にはなっているが、相手がいない');
  assert.ok((await s.surveyStore.lastMark(T))! > NOW.toISOString());
  s.go(83);
  await s.delivered(8, { name: '見本1商店', email: 'c1@mihon.example' });
  await s.sendAll();
  assert.equal(s.mails.length, 2, '半年たてば聞ける');
});

test('送る直前: 承認の後に配信を停止した人には送らない。1 人送れなくても、ほかの人には送る', async () => {
  const s = await setup({ sendFails: (to) => (to === 'c2@mihon.example' ? new Error('届きません') : null) });
  for (const n of [1, 2, 3]) await s.delivered(n);
  await s.surveys.weekly(T);
  const { batchId } = s.batches[0]!;
  const p = await s.surveys.prepare(u1, batchId);
  assert.ok('digest' in p);
  s.data.optedOut.add('c1@mihon.example');
  assert.deepEqual(await s.surveys.send(u1, batchId, p.digest), { sent: 1, skipped: 1, failed: 1, reason: '' });
  assert.deepEqual(s.mails.map((m) => m.to), ['c3@mihon.example']);
});

test('窓口: 窓口のアカウントがあれば、そこから送り、営業の責任者が 1 回で承認する', async () => {
  MockMailbox.clear();
  const s = await setup({ mailbox: 'info@alpha.example.jp' });
  await s.delivered(1);
  await s.delivered(2, { ownerId: 'u2' });
  await s.sendAll();
  assert.deepEqual(s.batches.map((b) => b.userId), ['boss']);
  assert.equal(s.mails.length, 0);
  assert.equal(MockMailbox.sent('info@alpha.example.jp').length, 2);
  MockMailbox.clear();
});

test('答え: 開いただけでは答えにならず、偽の鍵は同じく見つからない。期限のうちは答え直せ、過ぎると受けない', async () => {
  const s = await setup();
  const a = await s.delivered(1);
  await s.sendAll();
  const key = s.keyOf(0);
  const view = await s.surveys.open(key);
  assert.deepEqual([view!.company, view!.score, view!.closed], ['見本の会社', null, false]);
  assert.equal((await s.surveyStore.list(T))[0]!.score, null, '開いただけでは何も残らない');
  const other = Buffer.from(new SecretBox('別の鍵').encrypt(JSON.stringify({ t: T, s: 'x' })), 'utf8').toString('base64url');
  for (const bad of [other, `${key.slice(0, -4)}AAAA`, 'x'.repeat(40)]) {
    assert.equal(await s.surveys.open(bad), null);
    assert.equal(await s.surveys.answer(bad, 5, ''), null);
  }
  await s.surveys.answer(key, 4, 'よかった\u0000です');
  await s.surveys.answer(key, 5, 'とてもよかった');
  const events = (await s.store.eventsOf(T, a, 10)).filter((e) => e.kind === 'survey_answer');
  assert.deepEqual(events.map((e) => e.summary), ['満足度: 5（とてもよかった）'], '答え直すと置き換わる');
  assert.equal((await s.surveys.open(key))!.score, 5);
  s.go(60);
  assert.equal((await s.surveys.answer(key, 1, ''))!.closed, true);
  assert.equal((await s.surveyStore.list(T))[0]!.score, 5);
});

test('低い答え: その日のうちに担当と営業の責任者に知らせ、フォローにして返事を下書きに回す。高い答えでは知らせない', async () => {
  const s = await setup();
  const a = await s.delivered(1);
  const b = await s.delivered(2);
  await s.sendAll();
  const key = (to: string) => s.keyOf(s.mails.findIndex((m) => m.to === to));
  await s.surveys.answer(key('c2@mihon.example'), 5, '');
  assert.equal(s.notices.length, 0);
  await s.surveys.answer(key('c1@mihon.example'), 2, '対応がひどい');
  assert.deepEqual(s.notices.map((n) => n.userId).sort(), ['boss', 'u1']);
  const f = (await s.store.listFollowups(T, { accountId: a, open: true }));
  assert.deepEqual(f.map((x) => [x.title, x.ownerId, x.dueOn]), [['満足度の低い答えに応える', 'u1', dayAgo(0)]]);
  assert.equal(await s.surveys.readAnswers(T), 2);
  assert.equal(await s.surveys.readAnswers(T), 0, '同じ答えは読み直さない');
  assert.deepEqual(s.replies, [f[0]!.id], '返事は下書きに回すだけ');
  assert.equal((await s.store.listFollowups(T, { accountId: b, open: true })).length, 0);
  assert.equal(s.mails.length, 2, '返事は、承認するまで送らない');
});

test('見せる人: 決めたお客様の答えは、見られない人の数にも一覧にも入らず、断りが付く。点は担当ごとに出さない', async () => {
  const s = await setup();
  const a = await s.delivered(1);
  await s.delivered(2);
  await s.sendAll();
  for (const i of [0, 1]) await s.surveys.answer(s.keyOf(i), 4, `声${i}`);
  await s.store.updateAccount(T, a, { audience: { users: ['u1'], groups: [] } } as never);
  const ctx = (who: typeof u1) => ({ ...who, crm: { service: s.service } }) as unknown as ToolContext;
  const mine = await crmSurveys.invoke({}, ctx(u1)) as { answers: { account: string }[]; note?: string };
  const theirs = await crmSurveys.invoke({}, ctx(u2)) as { answers: { account: string }[]; note?: string; figures: string[] };
  assert.equal(mine.answers.length, 2);
  assert.deepEqual([theirs.answers.map((x) => x.account), !!theirs.note], [['見本2商店'], true]);
  assert.ok(!JSON.stringify(theirs).includes('見本1'));
  assert.equal((await crmSurveys.invoke({ account: '見本1商店' }, ctx(u2)) as { available: boolean }).available, false);
});

test('平均: 10 件より少なければ出さず、件数だけを並べる', () => {
  assert.equal(surveyFigures(12, [5, 5, 4, 4, 4, 3, 3, 2, 1]).average, null);
  assert.equal(surveyFigures(12, [5, 5, 4, 4, 4, 3, 3, 2, 1, 5]).average, 3.6);
  assert.ok(!surveyLines(surveyFigures(3, [5])).join('').includes('平均 '), surveyLines(surveyFigures(3, [5])).join('／'));
});

test('文: 宣伝の混じる文・確かめられない文は、決まった文に替える。名前の入った声は振り返りに載せない', async () => {
  const items = [{ trigger: 'delivery' as const, topic: '棚' }];
  const write = (question: string, ad: unknown) => says((p) => (p.startsWith('お客様に満足度を聞く、') ? { answers: [{ no: 1, subject: '件名', lead: 'お礼', question }] } : ad));
  assert.equal((await writeSurveys(write('棚はいかがでしたか', { answers: [{ no: 1, advertising: false }] }), items))[0]!.question, '棚はいかがでしたか');
  assert.deepEqual(await writeSurveys(write('棚はいかがでしたか', { answers: [{ no: 1, advertising: true }] }), items), [plainSurveyText('delivery')]);
  assert.deepEqual(await writeSurveys(write('棚はいかがでしたか', {}), items), [plainSurveyText('delivery')]);
  assert.deepEqual(await writeSurveys(write('新商品もいかがですか', { answers: [{ no: 1, advertising: false }] }), items), [plainSurveyText('delivery')]);
  const voices = says(() => ({ voices: [{ text: '返事が早い', count: 3 }, { text: '見本 商店の対応', count: 2 }, { text: '一人の声', count: 1 }] }));
  assert.deepEqual(await surveyVoices(voices, ['a', 'b', 'c'], ['見本商店']), ['返事が早い']);
});

test('AI の答えの形が崩れているか、足りない番号があれば、1 度だけ答え直させる。決まった文に替えたら、わけを知らせる', async () => {
  const items = [{ trigger: 'delivery' as const, topic: '棚' }, { trigger: 'inquiry' as const, topic: '予約' }];
  const good = (n: number) => ({ no: n, subject: '件名', lead: 'お礼', question: `問い${n}` });
  /** 文を書く問いにだけ、決めた順に答える。宣伝の確かめは、いつも「宣伝ではない」。 */
  const llm = (answers: string[]) => {
    const asked: number[] = [];
    return { asked, llm: { name: 'fake', complete: async (r: { messages: { content: string }[] }) => {
      if (!r.messages[0]!.content.startsWith('お客様に満足度を聞く、')) return { text: JSON.stringify({ answers: [{ no: 1, advertising: false }, { no: 2, advertising: false }] }) };
      asked.push(r.messages.length);
      return { text: answers[asked.length - 1] ?? '' };
    } } as unknown as LlmProvider };
  };
  const whole = JSON.stringify({ answers: [good(1), good(2)] });
  for (const [first, turns] of [['{"answers":[{"no":1,', 3], [JSON.stringify({ answers: [good(1)] }), 3], ['', 1]] as const) {
    const x = llm([first, whole]);
    assert.deepEqual((await writeSurveys(x.llm, items)).map((t) => t.question), ['問い1', '問い2'], first);
    assert.deepEqual(x.asked, [1, turns], '空の答えは会話に入れない');
  }
  const broken = llm(['壊れた答え', '壊れた答え']);
  const why: string[] = [];
  assert.deepEqual(await writeSurveys(broken.llm, items, (i, w) => { why.push(`${i}:${w}`); }), [plainSurveyText('delivery'), plainSurveyText('inquiry')]);
  assert.deepEqual([broken.asked.length, why], [2, ['0:unwritten', '1:unwritten']], '答え直しは 1 度だけ');
});

test('ページ: 会社の名前と使い道を出し、スクリプトも外の読み込みも無い。文字は形を壊さない', () => {
  const v = { company: '見本<b>', look: null, question: '"><script>alert(1)</script>', score: null, closed: false };
  const html = renderSurveyPage(v);
  assert.ok(!/<script|src=|https?:\/\/(?!www\.w3)/.test(html), html.slice(0, 200));
  assert.match(html, /お答えは、当社の担当が今後の対応に使います/);
  assert.equal((html.match(/type="radio"/g) ?? []).length, 5);
  assert.ok(!renderSurveyPage({ ...v, closed: true }).includes('<form'));
  assert.ok(!renderSurveyDone(v).includes('<script'));
});

test('本人の求め: 満足度の答えも集め、削除すると消える', async () => {
  const s = await setup();
  const a = await s.delivered(1, { person: '山田 一郎' });
  await s.sendAll();
  await s.surveys.answer(s.keyOf(0), 3, '長い一言');
  const card = { id: 'c1', name: '山田 一郎', company: '見本1商店', emails: ['c1@mihon.example'], ownerUserId: 'u1', scope: 'company', status: 'active', phones: [], createdAt: NOW.toISOString(), department: '', title: '', address: '', note: '', extra: '', website: '' };
  s.data.contacts.push({ ...card, receivedOn: null } as never);
  s.people.cards = [card];
  await s.store.saveLink(T, { accountId: a, kind: 'contact', refId: 'c1', reason: 'name' } as never);
  const record = (await s.service.personRecord(boss, a, 'contact:c1'))!;
  const item = record.items.find((x) => JSON.stringify(x).includes('一言: 長い一言'))!;
  assert.ok(item, JSON.stringify(record.items));
  assert.ok(await s.service.erasePerson(boss, a, 'contact:c1', record.items.map((x) => x.key)));
  assert.equal((await s.surveyStore.list(T)).length, 0);
  assert.equal(await s.surveys.open(s.keyOf(0)), null, '消した 1 通のリンクは、見つからない');
});

const APP = process.env['DATABASE_URL'];
dbTest('置き場（PostgreSQL）: ほかの会社から読めず、同じきっかけに 2 度作れず、送り始めた後は外せず、お客様と一緒に消える', { url: APP!, migration: 301, ready: (c) => c.query('select score from crm_surveys limit 0') }, async () => {
  const [crm, store, pool] = [new PostgresCrmStore(APP!), new PostgresCrmSurveyStore(APP!), new pg.Pool({ connectionString: APP })];
  const tag = `sv${Date.now()}`;
  const [A, B] = ['t-alpha', 't-beta'];
  const accountId = await crm.createAccount(A, { name: `${tag}社`, nameKey: tag, kana: '', kind: 'company', status: 'active', statusByPerson: false, ownerId: '', ownerByPerson: false, industry: '', address: '', phone: '', website: '', domains: [], referral: '' } as never);
  const row = (n: number) => ({ id: `${tag}-${n}`, accountId, contactId: null, trigger: 'delivery' as const, triggerId: `${tag}-d${n}`, name: '', company: '', email: `${n}@${tag}.example`, subject: '件名', lead: 'お礼', question: '問い' });
  try {
    assert.equal(await store.createBatch(A, { id: `${tag}-b`, kind: 'ask', userId: 'u-x', fromMailbox: false, createdAt: NOW.toISOString() }, [row(1), row(2)]), 2);
    assert.equal(await store.createBatch(A, { id: `${tag}-b2`, kind: 'ask', userId: 'u-x', fromMailbox: false, createdAt: NOW.toISOString() }, [{ ...row(1), id: `${tag}-9` }]), 0);
    assert.equal(await store.get(B, `${tag}-1`), null);
    assert.equal(await store.getBatch(B, `${tag}-b`), null);
    assert.deepEqual((await store.list(B)).filter((r) => r.id.startsWith(tag)), []);
    await store.updateBatch(A, `${tag}-b`, { runId: `${tag}-r` });
    assert.equal((await store.batchOfRun(A, `${tag}-r`))!.id, `${tag}-b`);
    assert.equal(await store.batchOfRun(B, `${tag}-r`), null);
    assert.equal(await store.setRemoved(A, `${tag}-b`, `${tag}-2`, true), true);
    assert.equal(await store.claim(A, `${tag}-2`), false, '外した人は送れない');
    assert.deepEqual([await store.claim(A, `${tag}-1`), await store.claim(A, `${tag}-1`)], [true, false], '同じ 1 通は 1 度だけ');
    await store.updateBatch(A, `${tag}-b`, { status: 'sending' });
    assert.equal(await store.setRemoved(A, `${tag}-b`, `${tag}-2`, false), false);
    await store.update(A, `${tag}-1`, { state: 'sent', sentAt: NOW.toISOString(), score: 4, comment: '一言', answeredAt: NOW.toISOString() });
    assert.deepEqual([(await store.get(A, `${tag}-1`))!.score, (await store.get(A, `${tag}-1`))!.comment], [4, '一言']);
    await assert.rejects(store.update(A, `${tag}-1`, { score: 9 as never }), '1〜5 のほかは入らない');
    await crm.removeAccount(A, accountId);
    assert.equal(await store.get(A, `${tag}-1`), null);
  } finally {
    await crm.removeAccount(A, accountId).catch(() => undefined);
    for (const b of [`${tag}-b`, `${tag}-b2`]) await store.removeBatch(A, b);
    await pool.end(); await crm.close(); await store.close?.();
  }
});
