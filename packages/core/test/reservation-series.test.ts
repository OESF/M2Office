/**
 * @file 繰り返しの予約を、これからの回だけまとめて変えるところの単体テスト（仕様書 第37.19.2節）。回の組にし方・重なる回と
 * 1 回だけ直した回を残す・取り消した回を作り直さない・枠を手放さない・本人と管理者だけ・PostgreSQL での移行と保存・秘書の読み取り。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, reservationRuleText, reservationSeriesChangedText, type ReservationSeriesChanged } from '@m2office/shared';
import {
  MemoryReservationStore, MockWorkspaceConnector, PostgresReservationStore, ReservationService, Secretary, answerReservation, answerSeriesPending, type SeriesPending, planSeriesChange,
  type LlmProvider, type Repository, type ReservationStore, type SeriesOccurrence,
} from '../src/index.js';
import { dbTest } from './db.js';

/** 2026-10-06（火）9:00（日本時間） */
const NOW = new Date('2026-10-06T00:00:00Z');
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+09:00`;
const boss = { tenantId: 't1', userId: 'boss' };
const u1 = { tenantId: 't1', userId: 'u1' };
const u2 = { tenantId: 't1', userId: 'u2' };

function setup(store: ReservationStore = new MemoryReservationStore()) {
  const users = [['boss', 'admin'], ['u1', 'member'], ['u2', 'member']]
    .map(([id, role]) => ({ id, email: `${id}@alpha.example.jp`, displayName: id, roles: [role], status: 'active' }));
  const notes: { userId: string; title: string; body: string }[] = [];
  const audits: { action: string; detail: unknown }[] = [];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, reservations: { enabled: true } }),
    listTenantIds: async () => ['t1'],
    listUserGroupIds: async () => [],
    getUserSettings: async () => ({ notifications: { kinds: { reservation: true } } }),
    createNotification: async (n: { userId: string; title: string; body: string }) => { notes.push(n); },
    appendAudit: async (e: { action: string; detail: unknown }) => { audits.push(e); },
  } as unknown as Repository;
  let clock = NOW;
  const connector = new MockWorkspaceConnector();
  const calls: string[] = [];
  const calendar = new Proxy(connector.calendar, {
    get: (t, k) => (['create', 'update', 'cancel'].includes(String(k))
      ? (...a: unknown[]) => { calls.push(String(k)); return (t as unknown as Record<string, (...x: unknown[]) => unknown>)[String(k)]!(...a); }
      : Reflect.get(t, k)),
  });
  const service = new ReservationService({ store, repo, calendar, now: () => clock });
  return { service, store, notes, audits, calls, setClock: (d: Date) => { clock = d; } };
}

async function weekly(s: ReturnType<typeof setup>, over: Partial<Parameters<ReservationService['createSeries']>[1]> = {}) {
  const a = await s.service.addItem(boss, { name: '会議室 A' });
  const b = await s.service.addItem(boss, { name: '会議室 B' });
  assert.ok(!('error' in a) && !('error' in b));
  // 10/12 から毎週月曜 10 時。90 日先（1/3）までに 12 回
  const r = await s.service.createSeries(u1, { itemId: a.item.id, rule: 'weekly', startsOn: '2026-10-12', startTime: '10:00', endTime: '11:00', purpose: '朝会', ...over });
  assert.ok(!('error' in r));
  return { a: a.item, b: b.item, id: r.series.id, booked: r.booked };
}
const changed = (r: ReservationSeriesChanged | { error: string }): ReservationSeriesChanged => { assert.ok(!('error' in r), JSON.stringify(r)); return r; };
/** これからの回を「10/12 10:00 会議室」の形で並べる。 */
async function rows(s: ReturnType<typeof setup>, id: string): Promise<string[]> {
  return (await s.store.listBySeries('t1', id, NOW.toISOString()))
    .map((r) => `${new Date(Date.parse(r.startAt) + 9 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ')}`);
}
const occ = (days: string[], over: Record<string, Partial<SeriesOccurrence>> = {}): SeriesOccurrence[] =>
  days.map((day) => ({ id: day, day, status: 'booked', byHand: false, ...over[day] }));

test('回の組: 曜日を変えると同じ週の中で動き、隔週にすると 1 週おきに取り消し、毎週に戻すと足す', () => {
  const mondays = ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02'];
  const base = { nth: null, endsOn: null };
  const tue = planSeriesChange('weekly', occ(mondays), { ...base, rule: 'weekly', weekday: 2 }, '2026-11-02');
  // 終わりのそばの回も、同じ週の中なら 90 日先を少し越えて動く
  assert.deepEqual(tue.move.map((m) => m.to), ['2026-10-13', '2026-10-20', '2026-10-27', '2026-11-03']);
  assert.deepEqual([tue.cancel, tue.add, tue.until], [[], [], '2026-11-03']);
  // 日曜は、月曜から始まる同じ週の終わり
  assert.equal(planSeriesChange('weekly', occ(mondays), { ...base, rule: 'weekly', weekday: 0 }, '2026-11-02').move[0]!.to, '2026-10-18');
  const bi = planSeriesChange('weekly', occ(mondays), { ...base, rule: 'biweekly', weekday: 1 }, '2026-11-02');
  assert.deepEqual([bi.move.map((m) => m.to), bi.cancel], [['2026-10-12', '2026-10-26'], ['2026-10-19', '2026-11-02']]);
  const back = planSeriesChange('biweekly', occ(['2026-10-12', '2026-10-26']), { ...base, rule: 'weekly', weekday: 1 }, '2026-11-02');
  assert.deepEqual([back.cancel, back.add], [[], ['2026-10-19', '2026-11-02']]);
  // 隔週の曜日を変えても、どの週かは変わらない
  assert.deepEqual(planSeriesChange('biweekly', occ(['2026-10-12', '2026-10-26']), { ...base, rule: 'biweekly', weekday: 4 }, '2026-11-08').move.map((m) => m.to), ['2026-10-15', '2026-10-29']);
});

test('回の組: 毎月との間は同じ月の中で近い回を動かす。1 回だけ直した回は残し、取り消した回は作り直さない', () => {
  const mondays = ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16'];
  const monthly = planSeriesChange('weekly', occ(mondays), { rule: 'monthly', weekday: 1, nth: 3, endsOn: null }, '2026-11-20');
  assert.deepEqual([monthly.move.map((m) => m.to), monthly.cancel.length, monthly.add], [['2026-10-19', '2026-11-16'], 4, []]);
  // 第 1 月曜は 10 月ではもう過ぎているので、10 月の回は取り消し、11 月から
  const first = planSeriesChange('weekly', occ(mondays), { rule: 'monthly', weekday: 1, nth: 1, endsOn: null }, '2026-11-20');
  assert.deepEqual([first.move.map((m) => m.to), first.cancel.length], [['2026-11-02'], 5]);
  const shifted = planSeriesChange('monthly', occ(['2026-10-13', '2026-11-10']), { rule: 'monthly', weekday: 5, nth: 5, endsOn: null }, '2026-11-20');
  assert.deepEqual(shifted.move.map((m) => m.to), ['2026-10-30', '2026-11-27']);
  const hand = planSeriesChange('weekly', occ(mondays.slice(0, 3), { '2026-10-19': { byHand: true }, '2026-10-26': { byHand: true, status: 'cancelled' } }),
    { rule: 'weekly', weekday: 2, nth: null, endsOn: null }, '2026-10-27');
  assert.deepEqual([hand.move.map((m) => m.to), hand.keep, hand.cancel, hand.add], [['2026-10-13'], ['2026-10-19'], [], []]);
  // 終わりの日より後は、1 回だけ直した回も取り消す
  const end = planSeriesChange('weekly', occ(mondays, { '2026-11-09': { byHand: true } }), { rule: 'weekly', weekday: 1, nth: null, endsOn: '2026-10-31' }, '2026-11-20');
  assert.deepEqual([end.move.length, end.cancel, end.keep], [3, ['2026-11-02', '2026-11-09', '2026-11-16'], []]);
});

test('時刻を変える: 重なる回は前のまま残し、予約と予定をその場で移す（取り消して取り直さない）', async () => {
  const s = setup();
  const { a, id } = await weekly(s);
  const before = await s.store.listBySeries('t1', id, NOW.toISOString());
  // 10/26 の 11 時は、ほかの人が先に取っている
  assert.ok('reservation' in (await s.service.book(u2, { itemId: a.id, startAt: at('2026-10-26', '11:30'), endAt: at('2026-10-26', '12:00') })));
  s.calls.length = 0;
  const r = changed(await s.service.changeSeries(u1, id, { from: '2026-10-19', startTime: '11:00', endTime: '12:00' }));
  assert.equal(r.booked, 10);
  assert.deepEqual(r.kept.map((k) => [k.reason, k.startAt]), [['taken', new Date(at('2026-10-26', '10:00')).toISOString()]]);
  assert.deepEqual((await rows(s, id)).slice(0, 4), ['10-12 10:00', '10-19 11:00', '10-26 10:00', '11-02 11:00']);
  const after = await s.store.listBySeries('t1', id, NOW.toISOString());
  assert.deepEqual(after.map((x) => [x.id, x.calendarEventId]), before.map((x) => [x.id, x.calendarEventId]));
  assert.deepEqual([...new Set(s.calls)], ['update']);
  assert.equal(s.calls.length, 10);
  assert.match(reservationSeriesChangedText(r), /^会議室 Aの繰り返しを毎週月曜 11:00〜12:00にしました（10\/19 から 10 回）。ほかの予約と重なるため、前のまま残した回: 10\/26。$/);
  // もう一度同じに変えても、空いた回だけが動き、ほかの予定には触らない
  const other = (await s.store.list('t1', { from: at('2026-10-26', '11:00'), to: at('2026-10-26', '12:00'), itemId: a.id }))[0]!;
  assert.equal(await s.service.cancel(u2, other.id), null);
  s.calls.length = 0;
  assert.deepEqual(changed(await s.service.changeSeries(u1, id, { from: '2026-10-19', startTime: '11:00', endTime: '12:00' })).kept, []);
  assert.deepEqual(s.calls, ['update']);
  // 見張りは、新しい決まりで先を足す
  s.setClock(new Date('2026-10-13T00:00:00Z'));
  await s.service.tick();
  assert.equal((await rows(s, id)).at(-1), '01-04 11:00');
});

test('部屋・用件・終わりの日を変える。1 回だけ直した回はそのまま、取り消した回は作り直さない', async () => {
  const s = setup();
  const { b, id } = await weekly(s);
  const list = await s.store.listBySeries('t1', id, NOW.toISOString());
  assert.ok('reservation' in (await s.service.change(u1, list[1]!.id, { startAt: at('2026-10-20', '14:00'), endAt: at('2026-10-20', '15:00') })));
  assert.equal(await s.service.cancel(u1, list[2]!.id), null);
  const r = changed(await s.service.changeSeries(u1, id, { itemId: b.id, purpose: '  全体  朝会 ', startsOn: '2026-10-13', endsOn: '2026-11-17' }));
  assert.deepEqual(r.kept.map((k) => k.reason), ['by_hand']);
  assert.deepEqual(await rows(s, id), ['10-13 10:00', '10-20 14:00', '11-03 10:00', '11-10 10:00', '11-17 10:00']);
  assert.equal(r.cancelled, 6);
  const now = await s.store.listBySeries('t1', id, NOW.toISOString());
  assert.deepEqual(now.map((x) => [x.itemId === b.id, x.purpose]), [[true, '全体 朝会'], [false, '朝会'], [true, '全体 朝会'], [true, '全体 朝会'], [true, '全体 朝会']]);
  assert.equal(reservationRuleText(r.series), '毎週火曜 10:00〜11:00');
  assert.equal(r.series.status, 'stopped');
  // 終わりの日まで作り終えて止まっていても、残りの回があれば変えられ、終わりを無くせばまた続く
  const again = changed(await s.service.changeSeries(u1, id, { endsOn: null }));
  assert.equal(again.series.status, 'active');
  assert.equal((await rows(s, id)).length, 5 + 6);
  // 決まりを変えて取り消した回は、1 回だけ取り消した回と違い、作り直す
  const bi = changed(await s.service.changeSeries(u1, id, { from: '2026-11-01', rule: 'biweekly' }));
  assert.ok(bi.cancelled > 0);
  const weeklyAgain = changed(await s.service.changeSeries(u1, id, { from: '2026-11-01', rule: 'weekly' }));
  assert.equal(weeklyAgain.cancelled, 0);
  assert.equal((await rows(s, id)).length, 11);
});

test('今日の回と過ぎた回: 始まった回は変えず、変えた先が過ぎている回は前のまま残す', async () => {
  const s = setup();
  // 毎週水曜。10/7（水）の朝に月曜へ変えると、今週の月曜は過ぎている
  const { id } = await weekly(s, { startsOn: '2026-10-07', startTime: '15:00', endTime: '16:00' });
  const r = changed(await s.service.changeSeries(u1, id, { weekday: 1 }));
  assert.deepEqual(r.kept.map((k) => k.reason), ['past']);
  assert.deepEqual((await rows(s, id)).slice(0, 3), ['10-07 15:00', '10-12 15:00', '10-19 15:00']);
  // 始まった後は、その回に触らない
  s.setClock(new Date(at('2026-10-12', '15:30')));
  changed(await s.service.changeSeries(u1, id, { startTime: '16:00', endTime: '17:00' }));
  assert.deepEqual((await rows(s, id)).slice(0, 3), ['10-07 15:00', '10-12 15:00', '10-19 16:00']);
});

test('変えられるのは本人と管理者だけ。管理者が変えたら 1 回だけ知らせて監査ログに残す。誤りは断る', async () => {
  const s = setup();
  const { id } = await weekly(s);
  const err = async (who: typeof u1, input: Parameters<ReservationService['changeSeries']>[2]) => {
    const r = await s.service.changeSeries(who, id, input);
    return 'error' in r ? r.error : null;
  };
  assert.match((await err(u2, { startTime: '11:00', endTime: '12:00' }))!, /本人と管理者だけ/);
  assert.match((await err(u1, { startTime: '12:00' }))!, /始めと終わりの時刻/);
  assert.match((await err(u1, { startsOn: '2026-10-01' }))!, /過ぎた日/);
  assert.match((await err(u1, { startsOn: '2027-03-01' }))!, /90 日先まで/);
  assert.match((await err(u1, { endsOn: '来月' }))!, /YYYY-MM-DD/);
  assert.match((await err(u1, { itemId: 'nai' }))!, /見つかりません/);
  assert.match((await err(u1, { from: '2027-06-01' }))!, /これからの回がありません/);
  assert.ok('error' in (await s.service.changeSeries({ tenantId: 't2', userId: 'u1' }, id, { endsOn: null })));
  assert.equal(s.notes.length, 0);
  changed(await s.service.changeSeries(boss, id, { startTime: '11:00', endTime: '12:00' }));
  assert.deepEqual(s.notes.map((n) => [n.userId, n.title]), [['u1', '繰り返しの予約を管理者が変えました']]);
  assert.match(s.notes[0]!.body, /毎週月曜 11:00〜12:00/);
  assert.deepEqual(s.audits.filter((x) => x.action === 'reservation.admin_change').map((x) => x.detail), [{ change: 'change-series', count: 12 }]);
});

test('秘書: 繰り返しを持つ人の頼みを推論が読み、プログラムが長さを保って変える', async () => {
  const s = setup();
  const { b, id } = await weekly(s);
  let answer: Record<string, unknown> = {};
  const seen: string[] = [];
  const llm = {
    name: 'fake', complete: async (q: { messages: { content: string }[] }) => { seen.push(q.messages[0]!.content); return { text: JSON.stringify(answer) }; },
  } as unknown as LlmProvider;
  const say = async (who: string, text: string, a: Record<string, unknown>) => { answer = a; return answerReservation({ service: s.service, access: async () => true, llmFor: async () => llm }, 't1', who, false, text, NOW); };
  const eleven = await say('u1', '来週から朝会を11時にして', { scope: 'series', number: 1, from: '2026-10-19', start: '11:00' });
  assert.equal(eleven!.kind, 'series');
  assert.match(eleven!.text, /毎週月曜 11:00〜12:00/);
  assert.deepEqual((await rows(s, id)).slice(0, 2), ['10-12 10:00', '10-19 11:00']);
  assert.match(seen[0]!, /1\. 会議室 A 毎週月曜 10:00〜11:00（朝会）/);
  assert.match((await say('u1', '朝会の部屋を会議室 B に替えて', { scope: 'series', number: 1, item: '会議室B' }))!.text, /会議室 Bの繰り返し/);
  assert.equal((await s.store.getSeries('t1', id))!.itemId, b.id);
  assert.match((await say('u1', '朝会は来月からやめて', { scope: 'series', number: 1, stop: true, from: '2026-11-01' }))!.text, /10\/31 まで/);
  assert.match((await say('u1', '定例を変えて', { scope: 'series', number: 1 }))!.text, /どう変えますか/);
  // 1 回だけの話は、いままでどおりその日の予約を変える
  assert.match((await say('u1', '来週の朝会は14時からにして', { scope: 'one', number: 1, from: '2026-10-12', start: '14:00', end: '15:00', date: '2026-10-12' }))!.text, /10\/12 14:00〜15:00 に変えました/);
  // 2 つあれば、どれを変えるかを確かめてから変える。答えるまでは何も変えない
  assert.ok(!('error' in (await s.service.createSeries(u1, { itemId: b.id, rule: 'monthly', startsOn: '2026-10-16', startTime: '09:00', endTime: '10:30', purpose: '幹部会' }))));
  const deps = { service: s.service, access: async () => true };
  const reply = (p: { pending?: SeriesPending } | null, text: string) => answerSeriesPending(deps, 't1', 'u1', p!.pending!, text, NOW);
  const before = JSON.stringify(await rows(s, id));
  const guess = await say('u1', '来週から定例を13時にして', { scope: 'series', number: 1, from: '2026-10-19', start: '13:00' });
  assert.match(guess!.text, /^1\. 会議室 B 毎週月曜.*\n→ 10\/19 から、13:00 始まりに変える\n[\s\S]*（はい／いいえ）[\s\S]*\n2\. 会議室 B 毎月第 3 金曜 09:00〜10:30（幹部会）$/);
  assert.equal(JSON.stringify(await rows(s, id)), before);
  assert.equal(await reply(guess, '明日の天気は？'), null, 'ほかの話なら、新しい頼みとして扱う');
  assert.equal(await reply(guess, '幹部会は何時から？'), null, '名前の入った問いを、答えと取り違えない');
  assert.equal(await reply(guess, '5'), null);
  assert.equal(await reply(guess, 'いいえ'), '変えるのをやめました。');
  assert.equal(JSON.stringify(await rows(s, id)), before);
  // 見立てと違うものを番号で選べる。長さは、選んだ繰り返しのものを保つ
  assert.match((await reply(guess, '２番です'))!, /毎月第 \d 金曜 13:00〜14:30/);
  assert.equal(JSON.stringify(await rows(s, id)), before, '見立ての繰り返しは変えない');
  // 決まらなければ見立てを出さずに尋ねる。「はい」では変えない
  const open = await say('u1', '定例を変えて。火曜に', { scope: 'series', number: 0, weekday: '火' });
  assert.match(open!.text, /^どの繰り返しの予約ですか[\s\S]*1\. [\s\S]*2\. [\s\S]*→ 火曜に変える$/);
  assert.equal(await reply(open, 'はい'), null);
  assert.equal(await say('u1', '明日の天気は？', { scope: 'other', number: 0 }), null);
  const stop = await say('u1', '幹部会はもうやめて', { scope: 'series', number: 2, stop: true });
  assert.match(stop!.text, /→ やめる/);
  assert.match((await reply(stop, 'はい'))!, /繰り返しを止め/);
  assert.equal(await reply(stop, '幹部会'), null, '止めた後の名前は、もう当たらない');
  // 繰り返しを持たない人では推論を呼ばない
  const n = seen.length;
  assert.equal(await say('u2', '定例を火曜にして', { scope: 'series' }), null);
  assert.equal(seen.length, n);
});

test('秘書の本体: どれを変えるかを聞いた次の「2」で変える。ほかの話をはさんだら忘れる', async () => {
  const s = setup();
  const { b, id } = await weekly(s);
  const other = await s.service.createSeries(u1, { itemId: b.id, rule: 'monthly', startsOn: '2026-10-16', startTime: '09:00', endTime: '10:30', purpose: '幹部会' });
  assert.ok(!('error' in other));
  const llm = {
    name: 'fake', complete: async (q: { messages: { content: string }[] }) => {
      const sys = q.messages[0]!.content;
      const text = sys.startsWith('会社の会議室・社用車・備品の、繰り返し') ? JSON.stringify({ scope: 'series', number: 1, start: '14:00' })
        : sys.startsWith('秘書への頼みを読み取り') ? JSON.stringify({ to: q.messages.at(-1)!.content.includes('午後 2 時') ? 'reservation' : 'answer' }) : 'わかりました';
      return { text, usage: { inputTokens: 0, outputTokens: 0 } };
    },
  } as unknown as LlmProvider;
  const repo = {
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, reservations: { enabled: true } }),
    getUserSettings: async () => ({ ...DEFAULT_USER_SETTINGS, memory: { ...DEFAULT_USER_SETTINGS.memory, keepConversations: false } }),
    findUserById: async () => ({ id: 'u1', displayName: '一般', roles: ['member'] }),
    listMemories: async () => [], listUserCompartments: async () => [], listConversationsOfDay: async () => [],
    searchKnowledge: async () => ({ hits: [], rewrites: [] }), appendAudit: async () => undefined,
  } as unknown as Repository;
  const secretary = new Secretary({ repo, llm, connector: {} as never, agents: [], reservations: { service: s.service, access: async () => true, llmFor: async () => llm } });
  const ask = '定例を午後 2 時からに変えて';
  assert.match((await secretary.respond('t1', 'u1', ask)).text, /この繰り返しでよろしいですか/);
  await secretary.respond('t1', 'u1', 'ありがとう');
  assert.doesNotMatch((await secretary.respond('t1', 'u1', '2')).text, /繰り返しを/, '間にほかの話をはさんだら、番号だけでは変えない');
  assert.match((await secretary.respond('t1', 'u1', ask)).text, /この繰り返しでよろしいですか/);
  assert.match((await secretary.respond('t1', 'u1', '2')).text, /金曜 14:00〜15:30/);
  assert.equal((await s.store.getSeries('t1', id))!.startTime, '10:00');
  assert.equal((await s.store.getSeries('t1', other.series.id))!.startTime, '14:00');
});

const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('PostgreSQL: まとめて変えても保存した値が合い、重なりは断る。移行は、前からある回に印を付ける', {
  url: APP, migration: 326, ready: (c) => c.query('select by_hand from reservations limit 0'),
}, async () => {
  const owner = new pg.Client({ connectionString: OWNER });
  await owner.connect();
  const [t1, t2] = [`t-rss-${randomUUID().slice(0, 8)}`, `t-rss-${randomUUID().slice(0, 8)}`];
  const store = new PostgresReservationStore(APP);
  try {
    for (const t of [t1, t2]) await owner.query(`insert into tenants (id, subdomain, name) values ($1, $1, '予約のテスト')`, [t]);
    const s = setup(store);
    const me = { tenantId: t1, userId: 'u1' };
    const a = await s.service.addItem({ tenantId: t1, userId: 'boss' }, { name: '会議室 A' });
    assert.ok(!('error' in a));
    const made = await s.service.createSeries(me, { itemId: a.item.id, rule: 'weekly', startsOn: '2026-10-12', startTime: '23:00', endTime: '24:00', endsOn: '2026-11-09', purpose: '夜間' });
    assert.ok(!('error' in made));
    const { id } = made.series;
    const list = () => store.listOccurrences(t1, id, '2026-10-01');
    const first = await list();
    assert.deepEqual(first.map((r) => [r.seriesDay, r.byHand]), ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09'].map((d) => [d, false]));
    assert.equal(await s.service.cancel(me, first[1]!.id), null);
    assert.ok('reservation' in (await s.service.change(me, first[2]!.id, { startAt: at('2026-10-27', '09:00'), endAt: at('2026-10-27', '10:00') })));
    assert.ok('reservation' in (await s.service.book({ tenantId: t1, userId: 'u2' }, { itemId: a.item.id, startAt: at('2026-11-02', '22:00'), endAt: at('2026-11-02', '23:00') })));

    // 移行の前の形（列が空）に戻し、移行をもう一度流すと、同じ印が付く
    const marks = (await list()).map((r) => [r.id, r.status, r.byHand]);
    await owner.query(`update reservations set series_day = null, by_hand = false where tenant_id = $1`, [t1]);
    await owner.query(`update reservation_series set status = 'active' where id = $1`, [id]);
    await owner.query(readFileSync(new URL('../../../db/migrations/326_reservation_series_change.sql', import.meta.url), 'utf8'));
    assert.deepEqual((await list()).map((r) => [r.id, r.status, r.byHand]), marks);

    const r = changed(await s.service.changeSeries(me, id, { startTime: '22:30', endTime: '23:30', purpose: '夜間の点検' }));
    assert.deepEqual([r.booked, r.kept.map((k) => k.reason), r.cancelled, r.series.startTime, r.series.purpose], [2, ['by_hand', 'taken'], 0, '22:30', '夜間の点検']);
    assert.equal((await list()).filter((x) => x.status === 'booked').length, 4);
    // ほかの会社からは見えず、変えられない
    assert.deepEqual(await store.listOccurrences(t2, id, '2026-10-01'), []);
    assert.ok('error' in (await s.service.changeSeries({ tenantId: t2, userId: 'u1' }, id, { endsOn: null })));
  } finally {
    await owner.query(`delete from tenants where id = any($1)`, [[t1, t2]]);
    await owner.end();
    await store.close();
  }
});
