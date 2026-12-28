/**
 * @file 秘書のメモと催促の単体テスト（仕様書 第10.17節、ADR-0155、Q-399〜Q-401）。
 *
 * 推論の答えの読み取り（時刻の直し・過ぎた時刻・期限の前の知らせ）、残す・並べる・済み・あとで、本人の境界、
 * 知らせる時刻の知らせ・期限の前・期限の「終わりましたか」（1 度だけ・控える時と「控えめ」の人・長く止まっていたとき）、
 * 90 日を過ぎた済んだメモを消すこと、控える時にもメモの知らせだけは Chat に送ること、
 * 秘書がメモを残す・直す・「あとで〇〇する」を Google の ToDo でなくメモに入れることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_USER_SETTINGS, type Notification, type Tenant, type UserSettings } from '@m2office/shared';
import {
  MemoService, MemoryMemoStore, MockNotificationSender, NotificationDelivery, Secretary, answerMemo, defaultNudge, localToIso, memoTimeText,
  parseMemoReading, parseMemoUpdate, type LlmProvider, type Repository,
} from '../src/index.js';

const TZ = 'Asia/Tokyo';
/** 2026-12-09（水）10:15 日本時間。 */
const NOW = new Date('2026-12-09T01:15:00.000Z');
const jst = (local: string) => new Date(`${local}:00+09:00`).toISOString();

function setup(o: { proactivity?: 'low' | 'normal'; quiet?: boolean } = {}) {
  const sent: Notification[] = [];
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  const settings = structuredClone(DEFAULT_USER_SETTINGS);
  settings.secretary.proactivity = o.proactivity ?? 'normal';
  if (o.quiet) settings.notifications.quietHours = { from: '00:00', to: '23:59' };
  const repo = {
    getUserSettings: async () => settings,
    createNotification: async (n: Notification) => { sent.push(n); },
    appendAudit: async (e: { action: string; detail: Record<string, unknown> }) => { audits.push(e); },
  } as unknown as Repository;
  const store = new MemoryMemoStore();
  const memos = new MemoService({ store, repo });
  return { memos, store, sent, audits, settings };
}

/** 決まった答えを返す推論。 */
function fakeLlm(answer: (system: string, user: string) => string): LlmProvider {
  return {
    name: 'fake',
    complete: async (req: { messages: { content: string }[] }) => ({ text: answer(req.messages[0]?.content ?? '', String(req.messages.at(-1)?.content ?? '')), tokensUsed: 1 }),
  } as unknown as LlmProvider;
}

test('時刻の読み取り: 本人の時間帯の時刻を ISO にし、時刻の言い方に戻せる', () => {
  assert.equal(localToIso('2026-12-09T13:00', TZ), '2026-12-09T04:00:00.000Z');
  assert.equal(localToIso('2026-12-09 17:30', TZ), '2026-12-09T08:30:00.000Z');
  assert.equal(localToIso('13時', TZ), null, '形の違うものは読まない');
  assert.equal(memoTimeText('2026-12-09T04:00:00.000Z', NOW, TZ), '13:00');
  assert.equal(memoTimeText('2026-12-10T00:00:00.000Z', NOW, TZ), '明日 9:00');
  assert.equal(memoTimeText('2026-12-12T00:00:00.000Z', NOW, TZ), '12/12 9:00');
});

test('推論の答えの読み取り: 過ぎた時刻は次のその時刻にし、期限の前の知らせを期限までの長さから決める', () => {
  // 午後一番に資料の確認、夕方までに会議の資料
  const r = parseMemoReading('{"text":"会議の資料を作る","kind":"todo","remindAt":"2026-12-09T13:00","dueAt":"2026-12-09T17:00","nudgeAt":null}', 'x', NOW, TZ);
  assert.deepEqual([r.text, r.kind, r.remindAt, r.dueAt], ['会議の資料を作る', 'todo', jst('2026-12-09T13:00'), jst('2026-12-09T17:00')]);
  assert.ok(r.nudgeAt && r.nudgeAt > NOW.toISOString() && r.nudgeAt < r.dueAt!, '期限の前の知らせは、いまと期限の間');
  // 夜に「朝 9 時に」と残したら翌朝にする
  const night = new Date('2026-12-09T13:00:00.000Z'); // 22:00
  const p = parseMemoReading('{"text":"銀行に電話","kind":"todo","remindAt":"2026-12-09T09:00","dueAt":null}', 'x', night, TZ);
  assert.equal(p.remindAt, jst('2026-12-10T09:00'));
  // 覚え書きは期限を持たない
  const n = parseMemoReading('{"text":"駐車場は B2","kind":"note","remindAt":null,"dueAt":"2026-12-09T17:00"}', 'x', NOW, TZ);
  assert.deepEqual([n.kind, n.dueAt, n.nudgeAt], ['note', null, null]);
  // 読めない答えは、本人の言葉のまま、時刻の無いやることにする
  const bad = parseMemoReading('わかりません', '明日の朝 見積を出す', NOW, TZ);
  assert.deepEqual([bad.text, bad.kind, bad.remindAt, bad.dueAt], ['明日の朝 見積を出す', 'todo', null, null]);
  assert.equal(defaultNudge(jst('2026-12-09T10:45'), NOW), null, '期限まで 1 時間を切っていれば知らせない');
});

test('残す・並べる・済み・あとで。ほかの人のメモは扱えない', async () => {
  const { memos, audits } = setup();
  const a = await memos.add('t1', 'u1', { text: '資料の確認', remindAt: jst('2026-12-09T13:00'), source: 'secretary' }, NOW);
  await memos.add('t1', 'u1', { text: '会議の資料', dueAt: jst('2026-12-09T09:00'), source: 'secretary' }, NOW);
  await memos.add('t1', 'u1', { text: '駐車場は B2', kind: 'note', source: 'mobile' }, NOW);
  await memos.add('t1', 'u1', { text: '来週の段取り', remindAt: jst('2026-12-11T09:00'), source: 'chat' }, NOW);
  await memos.add('t1', 'u2', { text: '別の人のメモ', source: 'mobile' }, NOW);
  const o = await memos.overview('t1', 'u1', NOW);
  assert.deepEqual(o.overdue.map((m) => m.text), ['会議の資料']);
  assert.deepEqual(o.today.map((m) => m.text), ['資料の確認']);
  assert.deepEqual(o.upcoming.map((m) => m.text), ['来週の段取り']);
  assert.deepEqual(o.untimed.map((m) => m.text), ['駐車場は B2']);
  assert.equal(await memos.act('t1', 'u2', a.id, { kind: 'done' }, NOW), null, 'ほかの人のメモは直せない');
  assert.equal(await memos.get('t2', 'u1', a.id), null, 'ほかの会社からは見えない');
  const snoozed = await memos.act('t1', 'u1', a.id, { kind: 'snooze' }, NOW);
  assert.equal(snoozed?.remindAt, new Date(NOW.getTime() + 30 * 60_000).toISOString(), '「あとで」は 30 分後');
  const done = await memos.act('t1', 'u1', a.id, { kind: 'done' }, NOW);
  assert.deepEqual([done?.state, done?.closedAt], ['done', NOW.toISOString()]);
  assert.ok(audits.every((e) => !JSON.stringify(e.detail).includes('資料')), '監査ログに本文を残さない');
});

test('時刻の過ぎたメモは翌日から「今日」に出さない。期限のあるものは済むまで出す', async () => {
  const { memos } = setup();
  const visit = await memos.add('t1', 'u1', { text: '約束', remindAt: jst('2026-12-10T10:00'), source: 'secretary' }, NOW);
  await memos.add('t1', 'u1', { text: '見積を出す', dueAt: jst('2026-12-10T17:00'), source: 'secretary' }, NOW);
  await memos.add('t1', 'u1', { text: '資料を作る', remindAt: jst('2026-12-10T09:00'), dueAt: jst('2026-12-11T17:00'), source: 'secretary' }, NOW);
  const at = async (local: string) => {
    const o = await memos.overview('t1', 'u1', new Date(jst(local)));
    const names = (list: { text: string }[]) => list.map((m) => m.text);
    return { overdue: names(o.overdue), today: names(o.today), upcoming: names(o.upcoming), past: names(o.past) };
  };
  assert.deepEqual(await at('2026-12-10T23:59'), { overdue: ['見積を出す'], today: ['資料を作る', '約束'], upcoming: [], past: [] }, 'その日のうちは、時刻を過ぎても今日のもの');
  assert.deepEqual(await at('2026-12-11T00:00'), { overdue: ['見積を出す'], today: ['資料を作る'], upcoming: [], past: ['約束'] }, '知らせが昨日でも、期限が今日なら今日のもの');
  assert.deepEqual(await at('2026-12-28T07:00'), { overdue: ['資料を作る', '見積を出す'], today: [], upcoming: [], past: ['約束'] });
  // 過ぎたものも、秘書に聞けば出て、会話で済みにできる
  const later = new Date(jst('2026-12-28T07:00'));
  const llm = fakeLlm((system) => { assert.match(system, /3\. .*約束/); return '{"index":3,"action":"done"}'; });
  assert.match((await answerMemo({ memos, llm }, 't1', 'u1', 'メモを見せて', 'list', 'secretary', later))?.text ?? '', /過ぎたもの\n- 12\/10 10:00 約束/);
  assert.match((await answerMemo({ memos, llm }, 't1', 'u1', '約束のメモは済み', 'update', 'secretary', later))?.text ?? '', /「約束」を済みにしました/);
  assert.equal((await memos.get('t1', 'u1', visit.id))?.state, 'done');
});

test('知らせ: 時刻に 1 度だけ。期限の前に 1 度と、期限に「終わりましたか」', async () => {
  const { memos, sent } = setup();
  const m = await memos.add('t1', 'u1', {
    text: '会議の資料を作る', remindAt: jst('2026-12-09T13:00'), dueAt: jst('2026-12-09T17:00'), nudgeAt: jst('2026-12-09T15:00'), source: 'secretary',
  }, NOW);
  assert.deepEqual(await memos.tick('t1', new Date(jst('2026-12-09T12:59'))), { remind: 0, nudge: 0, due: 0 });
  assert.deepEqual(await memos.tick('t1', new Date(jst('2026-12-09T13:00'))), { remind: 1, nudge: 0, due: 0 });
  assert.deepEqual(await memos.tick('t1', new Date(jst('2026-12-09T13:01'))), { remind: 0, nudge: 0, due: 0 }, '同じ知らせは 2 度送らない');
  assert.deepEqual(await memos.tick('t1', new Date(jst('2026-12-09T15:00'))), { remind: 0, nudge: 1, due: 0 });
  assert.deepEqual(await memos.tick('t1', new Date(jst('2026-12-09T17:00'))), { remind: 0, nudge: 0, due: 1 });
  assert.deepEqual(sent.map((n) => [n.kind, n.userId, n.title]), [
    ['memo', 'u1', '13:00 です。会議の資料を作る（期限 17:00）'],
    ['memo', 'u1', '17:00までの「会議の資料を作る」、進んでいますか'],
    ['memo', 'u1', '「会議の資料を作る」の期限です。終わりましたか'],
  ]);
  assert.deepEqual(await memos.tick('t1', new Date(jst('2026-12-10T09:00'))), { remind: 0, nudge: 0, due: 0 }, '催促は 2 回まで');
  // 済んだメモは知らせない
  const done = await memos.add('t1', 'u1', { text: '電話', remindAt: jst('2026-12-09T18:00'), source: 'secretary' }, NOW);
  await memos.act('t1', 'u1', done.id, { kind: 'done' }, NOW);
  assert.deepEqual(await memos.tick('t1', new Date(jst('2026-12-09T18:00'))), { remind: 0, nudge: 0, due: 0 });
  assert.ok(m.id);
});

test('控える時と「控えめ」の人: 本人が決めた時刻の知らせだけを送り、催促は控える', async () => {
  const quiet = setup({ quiet: true });
  await quiet.memos.add('t1', 'u1', { text: '薬を飲む', remindAt: jst('2026-12-09T22:00'), dueAt: jst('2026-12-09T23:00'), nudgeAt: jst('2026-12-09T22:30'), source: 'secretary' }, NOW);
  assert.deepEqual(await quiet.memos.tick('t1', new Date(jst('2026-12-09T23:00'))), { remind: 1, nudge: 0, due: 0 }, '時刻の知らせは控える時にも送る（Q-401）');
  quiet.settings.notifications.quietHours = null;
  assert.deepEqual(await quiet.memos.tick('t1', new Date(jst('2026-12-10T07:00'))), { remind: 0, nudge: 0, due: 1 }, '明けてから、期限の知らせだけ（期限の前は過ぎた）');

  const low = setup({ proactivity: 'low' });
  await low.memos.add('t1', 'u1', { text: '見積を出す', remindAt: jst('2026-12-09T13:00'), dueAt: jst('2026-12-09T17:00'), nudgeAt: jst('2026-12-09T15:00'), source: 'secretary' }, NOW);
  assert.deepEqual(await low.memos.tick('t1', new Date(jst('2026-12-09T17:00'))), { remind: 1, nudge: 0, due: 0 }, '「控えめ」の人には催促しない');
  assert.deepEqual(await low.memos.tick('t1', new Date(jst('2026-12-09T17:05'))), { remind: 0, nudge: 0, due: 0 });
});

test('ワーカーが長く止まっていたら、古い知らせは送らない。済んで 90 日を過ぎたメモは消す', async () => {
  const { memos, store, sent } = setup();
  await memos.add('t1', 'u1', { text: '古い用事', remindAt: jst('2026-12-01T09:00'), source: 'secretary' }, new Date(jst('2026-11-30T09:00')));
  assert.deepEqual(await memos.tick('t1', NOW), { remind: 0, nudge: 0, due: 0 });
  assert.equal(sent.length, 0);
  assert.equal((await memos.tick('t1', NOW)).remind, 0, '送ったことにしたので見直さない');
  const old = await memos.add('t1', 'u1', { text: '済んだ用事', source: 'secretary' }, NOW);
  await memos.act('t1', 'u1', old.id, { kind: 'done' }, new Date('2026-09-01T00:00:00Z'));
  const recent = await memos.add('t1', 'u1', { text: '最近済んだ', source: 'secretary' }, NOW);
  await memos.act('t1', 'u1', recent.id, { kind: 'done' }, NOW);
  assert.equal(await memos.purge('t1', NOW), 1);
  assert.deepEqual(store.rows.map((r) => r.text).sort(), ['古い用事', '最近済んだ']);
});

test('控える時でも、メモの知らせは Chat に送り、ほかの通知は明けるまで待つ', async () => {
  const tenant: Tenant = { id: 't1', subdomain: 'a', name: 'A 社', workspaceDomain: null, status: 'active' } as Tenant;
  const settings: UserSettings = structuredClone(DEFAULT_USER_SETTINGS);
  settings.notifications.channels = { chat: true };
  settings.notifications.quietHours = { from: '22:00', to: '07:00' };
  let list: Notification[] = [
    { id: 'n1', tenantId: 't1', userId: 'u1', kind: 'approval', title: '承認の依頼', body: '', runId: null, readAt: null, createdAt: '2026-12-09T13:00:00.000Z', deliveredAt: null },
    { id: 'n2', tenantId: 't1', userId: 'u1', kind: 'memo', title: '23:00 です。薬を飲む', body: '', runId: null, readAt: null, createdAt: '2026-12-09T14:00:00.000Z', deliveredAt: null },
  ];
  const repo = {
    listTenantIds: async () => ['t1'], findTenantById: async () => tenant,
    findUserById: async () => ({ id: 'u1', email: 'u1@a.example', status: 'active' }), getUserSettings: async () => settings,
    listUndeliveredNotifications: async () => list.filter((n) => !n.deliveredAt),
    markNotificationDelivered: async (_t: string, id: string, at: string | null, note: string) => { list = list.map((n) => (n.id === id ? { ...n, deliveredAt: at, deliveryNote: note } : n)); },
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const sender = new MockNotificationSender();
  const delivery = new NotificationDelivery({ repo, sender, linkFor: () => 'https://a.example' });
  assert.deepEqual(await delivery.sweep(new Date('2026-12-09T14:00:00.000Z')), { sent: 1, held: 1 }, '日本時間 23:00');
  assert.deepEqual(sender.outbox.map((x) => [x.kindLabel, x.title, x.link]), [['メモ', '23:00 です。薬を飲む', 'https://a.example/m/memo']]);
  assert.deepEqual(await delivery.sweep(new Date('2026-12-09T23:00:00.000Z')), { sent: 1, held: 0 }, '明けてから承認の依頼を送る');
});

test('秘書の直しの読み取り: 番号と操作を読み、決められなければ候補を返す', () => {
  const base = { tenantId: 't1', userId: 'u1', kind: 'todo' as const, nudgeAt: null, state: 'open' as const, source: 'secretary' as const, createdAt: '', updatedAt: '', closedAt: null, remindedAt: null, nudgedAt: null, dueAskedAt: null };
  const list = [
    { ...base, id: 'a', text: '会議の資料', remindAt: null, dueAt: jst('2026-12-09T17:00') },
    { ...base, id: 'b', text: '見積の確認', remindAt: jst('2026-12-09T13:00'), dueAt: null },
  ];
  assert.deepEqual(parseMemoUpdate('{"index":1,"action":"done"}', list, TZ), { memo: list[0], action: { kind: 'done' } });
  assert.deepEqual(parseMemoUpdate('{"index":2,"action":"snooze","minutes":30}', list, TZ), { memo: list[1], action: { kind: 'snooze', minutes: 30 } });
  assert.deepEqual(parseMemoUpdate('{"index":2,"action":"change","remindAt":"2026-12-09T14:00"}', list, TZ), { memo: list[1], action: { kind: 'change', remindAt: jst('2026-12-09T14:00') } });
  assert.deepEqual(parseMemoUpdate('{"index":null,"candidates":[1,2],"action":"done"}', list, TZ), { ask: list });
  assert.equal(parseMemoUpdate('{"index":5,"action":"done"}', list, TZ), null, '無い番号は読まない');
});

test('秘書がメモを残し、一言で返す。「終わった」で済みにする', async () => {
  const { memos } = setup();
  const llm = fakeLlm((sys) => (sys.startsWith('本人のメモを読み取り')
    ? '{"text":"会議の資料を作る","kind":"todo","remindAt":null,"dueAt":"2026-12-09T17:00","nudgeAt":"2026-12-09T14:00"}'
    : '{"index":1,"action":"done"}'));
  const added = await answerMemo({ memos, llm }, 't1', 'u1', 'メモして、夕方までに会議の資料を作らないと', 'add', 'secretary', NOW);
  assert.equal(added?.text, 'メモしました: 会議の資料を作る（期限は17:00です）');
  const done = await answerMemo({ memos, llm }, 't1', 'u1', '会議の資料、終わった', 'update', 'secretary', NOW);
  assert.equal(done?.text, '「会議の資料を作る」を済みにしました');
  const list = await answerMemo({ memos, llm }, 't1', 'u1', '今日のメモは？', 'list', 'secretary', NOW);
  assert.equal(list?.text, '残っているメモはありません');
});

test('「あとで〇〇する」は、メモがあれば Google の ToDo でなくメモに入れる（Q-399）', async () => {
  const { memos, store } = setup();
  const tasks: unknown[] = [];
  const repo = {
    getTenantSettings: async () => ({ agents: { disabled: [] }, access: { scopes: {} }, company: { legalName: '', shortName: '' } }),
    getUserSettings: async () => ({ ...DEFAULT_USER_SETTINGS, memory: { ...DEFAULT_USER_SETTINGS.memory, keepConversations: false } }),
    findUserById: async () => ({ id: 'u1', displayName: '一般' }),
    listMemories: async () => [], listUserCompartments: async () => [], listConversationsOfDay: async () => [],
    searchKnowledge: async () => ({ hits: [], rewrites: [] }), appendAudit: async () => undefined,
  } as unknown as Repository;
  const llm = fakeLlm((sys) => {
    if (sys.startsWith('秘書への頼みを読み取り')) return JSON.stringify({ to: 'answer', ownTodo: true });
    if (sys.startsWith('本人のメモを読み取り')) return '{"text":"山田さんに見積を送る","kind":"todo","remindAt":"2026-12-09T13:00","dueAt":null}';
    return 'わかりました';
  });
  const connector = { tasks: { create: async (_p: unknown, t: unknown) => { tasks.push(t); return { taskId: 'x' }; } } } as never;
  const s = new Secretary({ repo, llm, connector, agents: [], memos });
  const reply = await s.respond('t1', 'u1', '午後一番で山田さんに見積を送らないと');
  assert.equal(tasks.length, 0, 'Google の ToDo には入れない');
  assert.deepEqual(store.rows.map((r) => [r.text, r.source]), [['山田さんに見積を送る', 'capture']]);
  assert.match(reply.text, /（メモしました: (?:明日 )?13:00 に山田さんに見積を送る（(?:明日 )?13:00にお知らせします）） ?$/);
});
