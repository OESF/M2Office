/**
 * @file Google の会議室とのつなぎの単体テスト（仕様書 第37.19.3節）。会議室が受けた・断った・返事が無い・届かない、直接取った予定との重なり、
 * Google の側で動かした・消した・会議室を外したとき、つないでいない人、繰り返し、会議の予定と一緒に取るとき、会社の境界。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, type ReservableItem, type Reservation } from '@m2office/shared';
import {
  ConnectorUnavailableError, GoogleRoomTakenError, MemoryReservationStore, MockWorkspaceConnector, PostgresReservationStore, ReservationService, answerReservation,
  isRoomAddress, type BookResult, type CalendarConnector, type Repository,
} from '../src/index.js';
import { nextAttendees, splitAttendees } from '../src/connectors/google/rooms.js';
import { roomNameOf, subtractSpans } from '../src/reservations/google-rooms.js';
import { dbTest } from './db.js';

/** 2026-10-06（火）9:00（日本時間） */
const NOW = new Date('2026-10-06T00:00:00Z');
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+09:00`;
const iso = (date: string, hhmm: string) => new Date(at(date, hhmm)).toISOString();
const LARGE = 'mihon-large@resource.calendar.google.com';
const SMALL = 'mihon-small@resource.calendar.google.com';
const boss = { tenantId: 't1', userId: 'boss' };
const u1 = { tenantId: 't1', userId: 'u1' };
const u2 = { tenantId: 't1', userId: 'u2' };
const DAY = '2026-10-08';
const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

function setup() {
  const users = [['boss', 'admin'], ['u1', 'member'], ['u2', 'member']]
    .map(([id, role]) => ({ id, email: `${id}@alpha.example.jp`, displayName: id, roles: [role], status: 'active' }));
  const notes: { userId: string; title: string; body: string }[] = [];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, reservations: { enabled: true } }),
    listTenantIds: async () => ['t1'],
    listUserGroupIds: async () => [],
    getUserSettings: async () => ({ notifications: { kinds: { reservation: true } } }),
    createNotification: async (n: { userId: string; title: string; body: string }) => { notes.push(n); },
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const store = new MemoryReservationStore();
  const connector = new MockWorkspaceConnector();
  let clock = NOW;
  /** この人の Google は使えない */
  const broken = new Map<string, 'not-connected' | 'unreachable'>();
  const readers = new Set<string>();
  const calendar = new Proxy(connector.calendar as CalendarConnector, {
    get: (t, k) => (p: { userId: string }, ...a: unknown[]) => {
      readers.add(p.userId);
      const kind = broken.get(p.userId);
      if (kind) return Promise.reject(new ConnectorUnavailableError(kind, 'x'));
      return (t as unknown as Record<string, (...x: unknown[]) => unknown>)[String(k)]!(p, ...a);
    },
  });
  const service = new ReservationService({ store, repo, calendar, now: () => clock, wait: async () => undefined });
  const room = async (name: string, googleRoom?: string, capacity?: number): Promise<ReservableItem> => {
    const r = await service.addItem(boss, { name, ...(googleRoom ? { googleRoom } : {}), ...(capacity ? { capacity } : {}) });
    assert.ok(!('error' in r), JSON.stringify(r));
    return r.item;
  };
  /** 予約を、最後に触ってから `minutes` 分たったことにする（見回りは、触ったばかりの予約に手を出さない） */
  const age = (minutes: number) => {
    for (const r of (store as unknown as { rows: Map<string, { updatedAt: string }> }).rows.values()) r.updatedAt = new Date(NOW.getTime() - minutes * 60_000).toISOString();
  };
  return { service, store, notes, connector, broken, readers, room, age, setClock: (d: Date) => { clock = d; } };
}
const booked = (r: BookResult): Reservation => { assert.ok('reservation' in r, JSON.stringify(r)); return r.reservation; };
const events = (s: ReturnType<typeof setup>, who = u1) => s.connector.calendar.list(who, { from: iso('2026-10-07', '00:00'), to: iso('2027-02-01', '00:00') })
  .then((l) => l.filter((e) => e.rooms?.length));
const list = (s: ReturnType<typeof setup>) => s.store.list('t1', { from: iso('2026-10-06', '00:00'), to: iso('2027-02-01', '00:00') });

test('会議室のアドレスだけを会議室として扱い、参加者を変えても会議室と返事を残す', () => {
  assert.ok(isRoomAddress('mihon-c_1a2b@resource.calendar.google.com'));
  for (const bad of ['a@example.jp', '@resource.calendar.google.com', 'a@resource.calendar.google.com.evil.example', 'mihon-a mihon-b@resource.calendar.google.com']) assert.equal(isRoomAddress(bad), false, bad);
  const now = [{ email: 'a@x.example', responseStatus: 'accepted' }, { email: LARGE, resource: true, displayName: '大', responseStatus: 'needsAction' }];
  assert.deepEqual(splitAttendees(now), { attendees: ['a@x.example'], rooms: [{ email: LARGE, name: '大', answer: 'waiting' }] });
  assert.deepEqual(nextAttendees(now, ['a@x.example', 'b@x.example']), [now[0], { email: 'b@x.example' }, now[1]]);
  assert.deepEqual(nextAttendees(now, undefined, { add: [SMALL], remove: [LARGE] }), [now[0], { email: SMALL, resource: true }]);
  assert.throws(() => nextAttendees(now, undefined, { add: ['a@x.example'] }), /会議室のアドレスではありません/);
  assert.deepEqual(roomNameOf('本社-2-大会議室 (12)'), { name: '本社-2-大会議室', capacity: 12 });
  assert.deepEqual(roomNameOf('応接室'), { name: '応接室', capacity: null });
  const span = (a: string, b: string) => ({ startAt: iso(DAY, a), endAt: iso(DAY, b) });
  assert.deepEqual(subtractSpans([span('09:00', '12:00')], [span('10:00', '11:00')]), [span('09:00', '10:00'), span('11:00', '12:00')]);
});

test('つなぐ: 管理者だけが候補から選べ、名前と定員を引き継ぐ。会議室でないアドレスと、二重のつなぎは断る', async () => {
  const s = setup();
  assert.ok('error' in await s.service.findRooms(u1));
  const found = await s.service.findRooms(boss);
  assert.ok(!('error' in found));
  assert.deepEqual(found.rooms.map((r) => [r.name, r.capacity, r.itemId]).sort(), [['本社-2-小会議室', 4, null], ['本社-2-大会議室', 12, null]].sort());
  const a = await s.room('大会議室', LARGE);
  assert.deepEqual([a.googleRoom, a.kind], [LARGE, 'room']);
  assert.match((await s.service.addItem(boss, { name: '二つ目', googleRoom: LARGE }) as { error: string }).error, /もうつないで/);
  assert.match((await s.service.addItem(boss, { name: '人', googleRoom: 'a@alpha.example.jp' }) as { error: string }).error, /会議室のアドレス/);
  s.broken.set('boss', 'not-connected');
  assert.match((await s.service.addItem(boss, { name: '小', googleRoom: SMALL }) as { error: string }).error, /Google に接続すると/);
});

test('取る: 会議室が受ければ取れ、直接取ってある時間は断って次に空く時間とほかの会議室を示す', async () => {
  const s = setup();
  const a = await s.room('大会議室', LARGE);
  const b = await s.room('小会議室', SMALL);
  const c = await s.room('応接室');
  s.connector.roomBusy.push({ email: LARGE, start: iso(DAY, '13:00'), end: iso(DAY, '14:00') });
  const r = booked(await s.service.book(u1, { itemId: a.id, startAt: at(DAY, '10:00'), endAt: at(DAY, '11:00'), purpose: '定例' }));
  assert.equal(r.roomAnswer, 'accepted');
  assert.deepEqual((await events(s)).map((e) => e.rooms!.map((x) => x.email)), [[LARGE]]);
  const no = await s.service.book(u2, { itemId: a.id, startAt: at(DAY, '12:30'), endAt: at(DAY, '13:30') });
  assert.ok('conflict' in no);
  assert.deepEqual(no.conflict.taken, { userName: '', startAt: iso(DAY, '13:00'), endAt: iso(DAY, '14:00') });
  assert.deepEqual(no.conflict.nextFree, { startAt: iso(DAY, '14:00'), endAt: iso(DAY, '15:00') });
  assert.deepEqual(no.conflict.others.map((o) => o.id), [b.id, c.id]);
  // 表に重ねるのは、M2Office の予約を除いた時間だけ
  const g = await s.service.googleUses(u2, { from: iso(DAY, '00:00'), to: iso(DAY, '23:00') });
  assert.deepEqual(g.uses, [{ itemId: a.id, startAt: iso(DAY, '13:00'), endAt: iso(DAY, '14:00') }]);
  assert.equal((await list(s)).length, 1);
});

test('断られたら予約も予定も残さず、いつもの断り方をする。返事が無ければ待ち、後で受けたら知らせる', async () => {
  const s = setup();
  const a = await s.room('大会議室', LARGE);
  s.connector.roomAnswers.set(LARGE, 'declined');
  assert.ok('conflict' in await s.service.book(u1, { itemId: a.id, startAt: at(DAY, '10:00'), endAt: at(DAY, '11:00') }));
  assert.deepEqual([(await list(s)).length, (await events(s)).length], [0, 0]);

  s.connector.roomAnswers.set(LARGE, 'waiting');
  assert.equal(booked(await s.service.book(u1, { itemId: a.id, startAt: at(DAY, '10:00'), endAt: at(DAY, '11:00') })).roomAnswer, 'waiting');
  s.age(5);
  assert.equal(await s.service.followRooms(false, NOW), 0);
  (await events(s))[0]!.rooms![0]!.answer = 'accepted';
  assert.equal(await s.service.followRooms(false, NOW), 1);
  assert.equal((await list(s))[0]!.roomAnswer, 'accepted');
  assert.deepEqual(s.notes.map((n) => [n.userId, n.title]), [['u1', '会議室を取れました']]);
});

test('Google に接続していない人は取れず、つないでいない会議室を示す。届かなければ空いているとみなさない', async () => {
  const s = setup();
  const a = await s.room('大会議室', LARGE);
  await s.room('応接室');
  const ask = { itemId: a.id, startAt: at(DAY, '10:00'), endAt: at(DAY, '11:00') };
  s.broken.set('u1', 'not-connected');
  const r = await s.service.book(u1, ask);
  assert.ok('error' in r);
  assert.match(r.error, /Google に接続すると取れます.*応接室/);
  s.broken.set('u1', 'unreachable');
  const f = await s.service.book(u1, ask);
  assert.ok('error' in f);
  assert.match(f.error, /確かめられません/);
  assert.equal((await s.service.googleUses(u1, { from: iso(DAY, '00:00'), to: iso(DAY, '23:00') })).state, 'failed');
  // 任せて選ぶときは、つないでいないものを取る
  const p = await s.service.pickAndBook(u1, { kind: 'room', startAt: ask.startAt, endAt: ask.endAt });
  assert.ok('reservation' in p && p.item.name === '応接室');
  const p2 = await s.service.pickAndBook(u1, { kind: 'room', startAt: ask.startAt, endAt: ask.endAt });
  assert.ok('error' in p2, '空きが無いとは答えない');
});

test('変える: 会議室が受ければ動き、断られれば前の時間に戻る。ほかの会議室へ移せば前の会議室を外す', async () => {
  const s = setup();
  const a = await s.room('大会議室', LARGE);
  const b = await s.room('小会議室', SMALL);
  const r = booked(await s.service.book(u1, { itemId: a.id, startAt: at(DAY, '10:00'), endAt: at(DAY, '11:00') }));
  assert.equal(booked(await s.service.change(u1, r.id, { startAt: at(DAY, '10:30'), endAt: at(DAY, '11:30') })).roomAnswer, 'accepted');
  assert.equal(booked(await s.service.change(u1, r.id, { itemId: b.id })).itemId, b.id);
  assert.deepEqual((await events(s)).map((e) => [e.start, e.rooms!.map((x) => x.email)]), [[iso(DAY, '10:30'), [SMALL]]]);
  s.connector.roomAnswers.set(LARGE, 'declined');
  assert.ok('conflict' in await s.service.change(u1, r.id, { itemId: a.id, startAt: at(DAY, '15:00'), endAt: at(DAY, '16:00') }));
  const back = (await s.store.get('t1', r.id))!;
  assert.deepEqual([back.itemId, back.startAt, back.roomAnswer, back.status], [b.id, iso(DAY, '10:30'), 'accepted', 'booked']);
  assert.deepEqual((await events(s)).map((e) => [e.start, e.rooms!.map((x) => x.email)]), [[iso(DAY, '10:30'), [SMALL]]]);
  // 届かなければ、取り消したことにしない
  s.broken.set('u1', 'unreachable');
  assert.match((await s.service.cancel(u1, r.id))!, /Google に届かない/);
  s.broken.clear();
  assert.equal(await s.service.cancel(u1, r.id), null);
  assert.equal((await events(s)).length, 0);
});

test('Google の側で予定を動かす・消す・会議室を外すと、予約も合わせる。読むのは予約した人の Google だけ', async () => {
  const s = setup();
  const a = await s.room('大会議室', LARGE);
  const ids: string[] = [];
  for (const h of ['10', '12', '14']) ids.push(booked(await s.service.book(u1, { itemId: a.id, startAt: at(DAY, `${h}:00`), endAt: at(DAY, `${h}:30`) })).id);
  const ev = await Promise.all(ids.map(async (id) => (await s.store.get('t1', id))!.calendarEventId!));
  await s.connector.calendar.update(u1, { eventId: ev[0]!, start: iso(DAY, '16:00'), end: iso(DAY, '17:00') });
  await s.connector.calendar.cancel(u1, { eventId: ev[1]! });
  await s.connector.calendar.update(u1, { eventId: ev[2]!, rooms: { remove: [LARGE] } });
  s.readers.clear();
  s.age(5);
  assert.equal(await s.service.followRooms(false, NOW), 0, '受けた予約を見直すのは 1 時間に 1 度だけ');
  assert.equal(await s.service.followRooms(true, NOW), 3);
  assert.deepEqual([...s.readers], ['u1']);
  const now = await Promise.all(ids.map((id) => s.store.get('t1', id)));
  assert.deepEqual(now.map((r) => r!.status), ['booked', 'cancelled', 'cancelled']);
  assert.deepEqual([now[0]!.startAt, now[0]!.endAt], [iso(DAY, '16:00'), iso(DAY, '17:00')]);
});

test('見回りが Google を読んでいる間に本人が予約を変えても、前の時間に戻さない', async () => {
  const s = setup();
  const a = await s.room('大会議室', LARGE);
  const r = booked(await s.service.book(u1, { itemId: a.id, startAt: at(DAY, '10:00'), endAt: at(DAY, '11:00') }));
  s.age(5);
  const list = s.connector.calendar.list;
  s.connector.calendar.list = async (...args) => {
    const old = (await list(...args)).map((e) => ({ ...e }));
    s.connector.calendar.list = list;
    booked(await s.service.change(u1, r.id, { startAt: at(DAY, '15:00'), endAt: at(DAY, '16:00') }));
    return old;
  };
  await s.service.followRooms(true, NOW);
  assert.equal((await s.store.get('t1', r.id))!.startAt, iso(DAY, '15:00'));
});

test('つなぐ前からの予約は、見回りが会議室に頼む。断られたら取り消して知らせる', async () => {
  const s = setup();
  const a = await s.room('大会議室');
  const x = booked(await s.service.book(u1, { itemId: a.id, startAt: at(DAY, '10:00'), endAt: at(DAY, '11:00') }));
  const y = booked(await s.service.book(u1, { itemId: a.id, startAt: at(DAY, '13:00'), endAt: at(DAY, '14:00') }));
  assert.equal(await s.service.updateItem(boss, a.id, { googleRoom: LARGE }), null);
  s.connector.roomBusy.push({ email: LARGE, start: iso(DAY, '13:30'), end: iso(DAY, '15:00') });
  // 取っている途中かもしれないので、触ってから 10 分は手を出さない
  s.age(5);
  assert.equal(await s.service.followRooms(false, NOW), 0);
  s.age(11);
  await s.service.followRooms(false, NOW);
  assert.deepEqual([(await s.store.get('t1', x.id))!.roomAnswer, (await s.store.get('t1', y.id))!.status], ['accepted', 'cancelled']);
  assert.deepEqual(s.notes.map((n) => n.title), ['会議室に断られました']);
});

test('繰り返し: 直接取ってある日は取れなかった日に入れ、まとめて変えると会議室も動く。Google を読めなければ何も変えない', async () => {
  const s = setup();
  const a = await s.room('大会議室', LARGE);
  s.connector.roomBusy.push({ email: LARGE, start: iso('2026-10-19', '10:00'), end: iso('2026-10-19', '12:00') }, { email: LARGE, start: iso('2026-10-26', '15:00'), end: iso('2026-10-26', '16:00') });
  const r = await s.service.createSeries(u1, { itemId: a.id, rule: 'weekly', startsOn: '2026-10-12', startTime: '10:00', endTime: '11:00' });
  assert.ok(!('error' in r));
  assert.deepEqual([r.booked, r.skipped, r.waiting], [11, ['2026-10-19'], 0]);
  s.broken.set('u1', 'unreachable');
  assert.ok('error' in await s.service.changeSeries(u1, r.series.id, { startTime: '15:00', endTime: '16:00' }));
  assert.equal((await s.store.getSeries('t1', r.series.id))!.startTime, '10:00');
  s.broken.clear();
  const c = await s.service.changeSeries(u1, r.series.id, { startTime: '15:00', endTime: '16:00' });
  assert.ok(!('error' in c), JSON.stringify(c));
  assert.deepEqual(c.kept.map((k) => [k.startAt, k.reason]), [[iso('2026-10-26', '10:00'), 'taken']]);
  const ev = await events(s);
  assert.ok(ev.every((e) => e.rooms![0]!.answer === 'accepted'));
  assert.equal(ev.filter((e) => e.start.slice(11, 16) === '06:00').length, c.booked);
  assert.equal(await s.service.stopSeries(u1, r.series.id), null);
  assert.equal((await events(s)).length, 0);
});

test('繰り返しの先を足すとき Google を読めなければ、取れなかった日にせず次に続きから作る', async () => {
  const s = setup();
  const a = await s.room('大会議室', LARGE);
  const r = await s.service.createSeries(u1, { itemId: a.id, rule: 'weekly', startsOn: '2026-10-12', startTime: '10:00', endTime: '11:00' });
  assert.ok(!('error' in r));
  const before = (await list(s)).length;
  const later = new Date(NOW.getTime() + 14 * 86_400_000);
  s.setClock(later);
  s.broken.set('u1', 'unreachable');
  await s.service.tick(later);
  const held = (await s.store.getSeries('t1', r.series.id))!;
  assert.deepEqual([held.skipped, (await list(s)).length], [[], before]);
  s.broken.clear();
  await s.service.tick(later);
  assert.equal((await list(s)).length, before + 2);
});

test('会議の予定と一緒に取る: 会議の予定に会議室を足す。取り消すと会議は残り、会議室だけを外す', async () => {
  const s = setup();
  const a = await s.room('大会議室', LARGE);
  const { eventId } = await s.connector.calendar.create(u1, { title: '打ち合わせ', start: at(DAY, '10:00'), end: at(DAY, '11:00'), attendees: ['x@out.example'] });
  const r = booked(await s.service.book(u1, { itemId: a.id, startAt: at(DAY, '10:00'), endAt: at(DAY, '11:00') }, { calendar: false, meetingEventId: eventId }));
  const ev = (await events(s))[0]!;
  assert.deepEqual([ev.id, ev.title, ev.location, ev.attendees, r.meetingEvent], [eventId, '打ち合わせ', '大会議室', ['x@out.example'], true]);
  const moved = await s.service.change(u1, r.id, { startAt: at(DAY, '12:00'), endAt: at(DAY, '13:00') });
  assert.ok('error' in moved && /カレンダーで会議の時間を変えて/.test(moved.error));
  assert.equal(await s.service.cancel(u1, r.id), null);
  const left = (await s.connector.calendar.get(u1, { eventId }))!;
  assert.deepEqual([left.title, left.rooms, left.location, left.attendees], ['打ち合わせ', undefined, '', ['x@out.example']]);
});

test('秘書: 空きの答えに「使用中」を出し、題名や取った人は言わない。待ちのときは待っていると答える', async () => {
  const s = setup();
  await s.room('大会議室', LARGE);
  s.connector.roomBusy.push({ email: LARGE, start: iso('2026-10-07', '13:00'), end: iso('2026-10-07', '14:00') });
  const ask = (text: string) => answerReservation({ service: s.service } as Parameters<typeof answerReservation>[0], 't1', 'u1', false, text, NOW);
  const st = await ask('明日の会議室の空きを教えて');
  assert.match(st?.text ?? '', /13:00〜14:00 使用中/, JSON.stringify(st));
  s.connector.roomAnswers.set(LARGE, 'waiting');
  const bk = await ask('明日 10 時から 1 時間、会議室を取って');
  assert.match(bk?.text ?? '', /会議室の返事を待っています/, JSON.stringify(bk));
});

dbTest('PostgreSQL: 会議室のつなぎと返事を保存し、同じ会議室は会社の中で 1 つにだけつなぐ。ほかの会社とは混ざらない', {
  url: APP, migration: 327, ready: (c) => c.query('select google_room from reservable_items limit 0'),
}, async () => {
  const t = [`t-room-${randomUUID().slice(0, 8)}`, `t-room-${randomUUID().slice(0, 8)}`];
  const owner = new pg.Client({ connectionString: OWNER });
  await owner.connect();
  const store = new PostgresReservationStore(APP);
  try {
    for (const id of t) await owner.query('insert into tenants (id, name, subdomain) values ($1, $1, $1)', [id]);
    const base = { kind: 'room' as const, capacity: null, location: '', sortOrder: 0, createdBy: 'u' };
    const a = await store.createItem(t[0]!, { ...base, name: 'A', googleRoom: LARGE });
    await assert.rejects(store.createItem(t[0]!, { ...base, name: 'B', googleRoom: LARGE }), GoogleRoomTakenError);
    await store.createItem(t[1]!, { ...base, name: 'A', googleRoom: LARGE });
    assert.equal((await store.getItem(t[0]!, a))!.googleRoom, LARGE);
  } finally {
    await owner.query('delete from tenants where id = any($1)', [t]).catch(() => undefined);
    await owner.end();
  }
});
