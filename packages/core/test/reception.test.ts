/**
 * @file AI の受付の段 1（前半）の単体テスト（仕様書 第56章）。来訪の予定（本人が相手・番号・QR の印は暗号）・見られる人・
 * QR と受付の番号（当日だけ）・来たことを知らせる（相手・代わりの人）・返事・2 分で代わりの人と 5 分で応答なし・
 * カレンダーの予定から作る候補（社外・対面・会社の中だけ、相手をまとめる、消した予定を作り直さない）・記録を残す日数・設定・
 * 受付の知らせを Chat にすぐ送る・秘書のツール・PostgreSQL の置き場。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type Notification, type TenantSettings, type UserSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, MemoryReceptionStore, MockNotificationSender, NotificationDelivery, PostgresReceptionStore, PostgresRepository, ReceptionService, SecretBox, isVisitEvent,
  receptionDayOf, type CalendarConnector, type CalendarEvent, type Repository, type ToolContext,
} from '../src/index.js';
import { dbTest } from './db.js';

/** 2026-12-21（月）10:00（日本時間） */
const NOW = new Date('2026-12-21T01:00:00Z');
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+09:00`;

function setup(opts: { enabled?: boolean; events?: Record<string, CalendarEvent[]> } = {}) {
  let clock = NOW;
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ', address: '東京都千代田区 1-2-3' },
    reception: { ...DEFAULT_TENANT_SETTINGS.reception, enabled: opts.enabled ?? true },
  };
  const users = [
    { id: 'boss', email: 'boss@alpha.example.jp', displayName: '社長 一郎', roles: ['admin'], status: 'active' },
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '佐藤 花子', roles: ['member'], status: 'active' },
    { id: 'u2', email: 'u2@alpha.example.jp', displayName: '鈴木 次郎', roles: ['member'], status: 'active' },
    { id: 'u3', email: 'u3@alpha.example.jp', displayName: '佐藤 三郎', roles: ['member'], status: 'active' },
  ];
  const audits: { action: string }[] = [];
  const notes: Notification[] = [];
  let userSettings: UserSettings = structuredClone(DEFAULT_USER_SETTINGS);
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    findTenantById: async () => ({ id: 't1', subdomain: 'a', name: 'アルファ', workspaceDomain: null, status: 'active' }),
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    listUserGroupIds: async () => [],
    getUserSettings: async () => userSettings,
    createNotification: async (n: Notification) => { notes.push(n); },
    appendAudit: async (e: { action: string }) => { audits.push(e); },
  } as unknown as Repository;
  const store = new MemoryReceptionStore();
  const events = opts.events ?? {};
  const calendar = { list: async (p: { userId: string }) => events[p.userId] ?? [] } as unknown as CalendarConnector;
  const service = new ReceptionService({
    store, repo, box: new SecretBox('reception-test'), calendar, now: () => clock,
    placesOf: async () => ['会議室 A', '東京都千代田区 1-2-3'], originOf: async () => 'https://a.example.jp',
    cardOf: async (_t, _u, emails) => (emails.includes('yamada@beta.example') ? { name: '山田 太郎', company: 'ベータ商事', reading: 'ヤマダ タロウ' } : null),
  });
  return {
    service, store, notes, audits, events,
    settings: () => settings, setClock: (d: Date) => { clock = d; },
    setUserSettings: (s: UserSettings) => { userSettings = s; },
  };
}

const boss = { tenantId: 't1', userId: 'boss' };
const u1 = { tenantId: 't1', userId: 'u1' };
const u2 = { tenantId: 't1', userId: 'u2' };

async function visit(s: ReturnType<typeof setup>, who = u1, input: Record<string, unknown> = {}) {
  const r = await s.service.addVisit(who, { startAt: at('2026-12-21', '14:00'), visitorCompany: 'ベータ商事', visitorName: '山田 太郎', ...input });
  assert.ok(!('error' in r), 'error' in r ? r.error : '');
  return r.visit;
}

test('予定を入れると、相手は本人になり、6 桁の受付の番号が付く。QR の印は暗号にして持つ', async () => {
  const s = setup();
  const v = await visit(s);
  assert.deepEqual(v.hostUserIds, ['u1']);
  assert.deepEqual(v.hostNames, ['佐藤 花子']);
  assert.match(v.code, /^\d{6}$/);
  const stored = [...s.store.visits.values()][0]!;
  assert.equal(stored.tokenEnc.includes(v.code), false);
  assert.equal(stored.codeEnc.includes(v.code), false, '番号も暗号');
  const inv = await s.service.invite(u1, v.id);
  assert.ok(inv);
  assert.equal(stored.tokenHash.length, 64, '印はハッシュで引く');
  assert.equal(await s.service.inviteLink('t1', inv.token), `https://a.example.jp/r/${inv.token}`);
  assert.equal(await s.service.inviteLink('t1', inv.token, 'https://b.example.jp///'), `https://b.example.jp/r/${inv.token}`, '末尾の / は除く');
  assert.equal(await s.service.inviteLink('t1', inv.token, '/'.repeat(50_000)), `/r/${inv.token}`, '/ が多くても止まらない');
});

test('来訪者の会社か名前が無い・日時が無い・知らない相手の予定は断る', async () => {
  const s = setup();
  assert.ok('error' in (await s.service.addVisit(u1, { startAt: at('2026-12-21', '14:00') })));
  assert.ok('error' in (await s.service.addVisit(u1, { visitorName: '山田' })));
  assert.ok('error' in (await s.service.addVisit(u1, { startAt: at('2026-12-21', '14:00'), visitorName: '山田', hostUserIds: ['nobody'] })));
  assert.ok('error' in (await s.service.addVisit(u1, { startAt: at('2026-12-21', '14:00'), visitorName: '山田', visitorEmail: 'not-mail' })));
});

test('受付を切っている会社では使えない', async () => {
  const s = setup({ enabled: false });
  assert.equal(await s.service.access('t1', 'u1'), null);
  assert.ok('error' in (await s.service.addVisit(u1, { startAt: at('2026-12-21', '14:00'), visitorName: '山田' })));
  assert.ok('error' in (await s.service.checkIn('t1', { via: 'kiosk', visitorName: '山田' })));
});

test('予定は、相手と入れた人と受付の担当（管理者と代わりの人）だけが見る', async () => {
  const s = setup();
  await visit(s, u1);
  await visit(s, u2, { visitorName: '田中' });
  assert.equal((await s.service.visits(u1))!.length, 1);
  assert.equal((await s.service.visits(boss))!.length, 2, '管理者は全員分');
  // 代わりの人を決めると、その人も受付の担当になり、管理者は既定の代わりの人から外れる
  const r = await s.service.updateSettings(boss, { fallbackUserIds: ['u2'] });
  assert.ok(!('error' in r));
  assert.equal((await s.service.visits(u2))!.length, 2);
  assert.deepEqual((await s.service.deskUsers('t1')).map((u) => u.id), ['u2']);
  assert.equal(await s.service.isDesk('t1', 'boss'), true, '管理者は受付の担当のまま');
  assert.equal(s.audits.at(-1)!.action, 'reception.settings');
});

test('設定を変えられるのは受付の担当だけで、記録を残す日数は 90〜1,095 日', async () => {
  const s = setup();
  assert.ok('error' in (await s.service.updateSettings(u1, { retentionDays: 200 })));
  assert.ok('error' in (await s.service.updateSettings(boss, { retentionDays: 30 })));
  const r = await s.service.updateSettings(boss, { retentionDays: 180, guidance: { waiting: '1 階のロビーでお待ちください' } });
  assert.ok(!('error' in r));
  assert.equal(s.settings().reception.retentionDays, 180);
  assert.equal(s.settings().reception.guidance.waiting, '1 階のロビーでお待ちください');
});

test('受付係の人物と声: 用意した人物だけを選べ、知らない声は入れない。1 日の声の回数は 0〜1,000', async () => {
  const s = setup();
  assert.equal(s.settings().reception.persona, 'vrm1', '既定は 3D の人物');
  assert.ok(!('error' in (await s.service.updateSettings(boss, { persona: 'photo1', voice: 'Kore', speakingStyle: '明るく' }))));
  assert.deepEqual([s.settings().reception.persona, s.settings().reception.voice, s.settings().reception.speakingStyle], ['photo1', 'Kore', '明るく']);
  assert.ok('error' in (await s.service.updateSettings(boss, { persona: 'https://evil.example/face.png' })), '任意の絵は出させない');
  assert.ok('error' in (await s.service.updateSettings(boss, { persona: 'illust-a' })), 'なくしたイラストの人物は選べない');
  assert.ok('error' in (await s.service.updateSettings(boss, { voice: 'Nobody' })));
  assert.ok('error' in (await s.service.updateSettings(boss, { dailyVoiceLimit: 1001 })));
  assert.ok(!('error' in (await s.service.updateSettings(boss, { dailyVoiceLimit: 0 }))));
});

test('QR のアドレスのページは、日時と会社の名前だけを出し、受付は予定の当日だけ通す', async () => {
  const s = setup();
  const v = await visit(s, u1, { startAt: at('2026-12-22', '14:00') });
  const { token } = (await s.service.invite(u1, v.id))!;
  const page = await s.service.invitePage('t1', token);
  assert.deepEqual(page, { startAt: new Date(at('2026-12-22', '14:00')).toISOString(), visitorLabel: 'ベータ商事 山田 太郎様', companyName: '株式会社アルファ' });
  assert.equal(await s.service.invitePage('t1', 'x'.repeat(32)), null);
  assert.equal(await s.service.visitByPass('t1', { token }), null, '前の日は通さない');
  s.setClock(new Date('2026-12-22T00:30:00Z'));
  assert.equal((await s.service.visitByPass('t1', { token }))?.id, v.id, '当日は通す');
  assert.equal((await s.service.visitByPass('t1', { code: v.code }))?.id, v.id, '受付の番号でも通す');
  s.setClock(new Date('2026-12-22T15:30:00Z'));
  assert.equal(await s.service.visitByPass('t1', { token }), null, '次の日は通さない');
});

test('QR で受け付けると、予定の相手に「受付」の知らせを出し、予定を「来た」にする', async () => {
  const s = setup();
  const v = await visit(s, u1, { instruction: '会議室 A に案内' });
  const { token } = (await s.service.invite(u1, v.id))!;
  const r = await s.service.checkIn('t1', { via: 'kiosk', token, summary: '打ち合わせ' });
  assert.ok(!('error' in r));
  assert.deepEqual(r.notified, ['u1']);
  const n = s.notes.at(-1)!;
  assert.equal(n.kind, 'reception');
  assert.equal(n.title, '受付: ベータ商事 山田 太郎様がお見えです（14:00 のお約束）');
  assert.match(n.body, new RegExp(`\\[返事をする\\]\\(/reception/checkins/${r.checkin.id}\\)`));
  assert.equal(r.checkin.purpose, 'appointment');
  assert.equal(r.checkin.instruction, '会議室 A に案内');
  assert.equal((await s.service.visits(u1))![0]!.status, 'arrived');
});

test('約束の無い来訪は会いたい人に、相手が分からなければ代わりの人（既定は管理者）に知らせる', async () => {
  const s = setup();
  const a = await s.service.checkIn('t1', { via: 'kiosk', visitorCompany: 'ガンマ社', visitorName: '高橋', hostUserIds: ['u2'], purpose: 'noAppointment' });
  assert.ok(!('error' in a));
  assert.deepEqual(a.notified, ['u2']);
  assert.match(s.notes.at(-1)!.title, /（お約束なし）$/);
  const b = await s.service.checkIn('t1', { via: 'kiosk', visitorCompany: '宅配便', purpose: 'delivery' });
  assert.ok(!('error' in b));
  assert.deepEqual(b.notified, ['boss']);
  assert.ok(b.checkin.escalatedAt, '代わりの人に知らせたことを残す');
  assert.match(s.notes.at(-1)!.title, /（配達）$/);
});

test('「受付」の知らせを切った人には知らせない', async () => {
  const s = setup();
  const off = structuredClone(DEFAULT_USER_SETTINGS);
  off.notifications.kinds.reception = false;
  s.setUserSettings(off);
  const r = await s.service.checkIn('t1', { via: 'kiosk', visitorName: '高橋', hostUserIds: ['u2'] });
  assert.ok(!('error' in r));
  assert.deepEqual(r.notified, []);
});

test('返事は相手・知らせを受けた人・受付の担当だけができ、画面から受けた人にも返事を知らせる', async () => {
  const s = setup();
  const v = await visit(s);
  assert.ok('error' in (await s.service.checkIn('t1', { via: 'staff', actorUserId: 'u2', visitId: v.id })), '他人の予定は、受付の担当でなければ ID で受けられない');
  const r = await s.service.checkIn('t1', { via: 'staff', actorUserId: 'boss', visitId: v.id });
  assert.ok(!('error' in r));
  assert.equal(r.visit?.id, v.id);
  assert.ok('error' in (await s.service.respond({ tenantId: 't1', userId: 'u3' }, r.checkin.id, { kind: 'coming' })), '関係の無い人は返事できない');
  assert.ok('error' in (await s.service.respond(u1, r.checkin.id, { kind: 'nope' })));
  const ok = await s.service.respond(u1, r.checkin.id, { kind: 'wait', minutes: 10, note: '電話が終わったら行きます' });
  assert.ok(!('error' in ok));
  assert.equal(ok.checkin.outcome, 'waiting');
  assert.equal(ok.checkin.response?.minutes, 10);
  assert.equal(ok.checkin.responderName, '佐藤 花子');
  const toStaff = s.notes.at(-1)!;
  assert.equal(toStaff.userId, 'boss');
  assert.match(toStaff.body, /10 分ほどお待ちいただきます。ひとこと: 電話が終わったら行きます/);
  const again = await s.service.respond(u1, r.checkin.id, { kind: 'coming' });
  assert.ok(!('error' in again));
  assert.equal(again.checkin.outcome, 'handled', '押し直せば置き換える');
});

test('返事が無ければ 2 分で代わりの人にも知らせ、5 分で「応答なし」にする', async () => {
  const s = setup();
  const r = await s.service.checkIn('t1', { via: 'kiosk', visitorName: '高橋', hostUserIds: ['u2'] });
  assert.ok(!('error' in r));
  assert.deepEqual(await s.service.sweep('t1', new Date(NOW.getTime() + 60_000)), { escalated: 0, noResponse: 0 });
  assert.deepEqual(await s.service.sweep('t1', new Date(NOW.getTime() + 2 * 60_000)), { escalated: 1, noResponse: 0 });
  const n = s.notes.at(-1)!;
  assert.equal(n.userId, 'boss');
  assert.match(n.title, /^受付（返事がありません）: /);
  assert.deepEqual(await s.service.sweep('t1', new Date(NOW.getTime() + 3 * 60_000)), { escalated: 0, noResponse: 0 }, '2 度は知らせない');
  assert.deepEqual(await s.service.sweep('t1', new Date(NOW.getTime() + 5 * 60_000)), { escalated: 0, noResponse: 1 });
  assert.equal((await s.service.checkin(boss, r.checkin.id))!.outcome, 'noResponse');
  // 代わりの人は、知らせを受けたので返事ができる
  const late = await s.service.respond(boss, r.checkin.id, { kind: 'proxy' });
  assert.ok(!('error' in late));
  assert.equal(late.checkin.outcome, 'handled');
});

test('返事をした受付は見回らない', async () => {
  const s = setup();
  const r = await s.service.checkIn('t1', { via: 'kiosk', visitorName: '高橋', hostUserIds: ['u2'] });
  assert.ok(!('error' in r));
  await s.service.respond(u2, r.checkin.id, { kind: 'coming' });
  assert.deepEqual(await s.service.sweep('t1', new Date(NOW.getTime() + 10 * 60_000)), { escalated: 0, noResponse: 0 });
});

test('記録は、本人が相手か知らされたものだけ。受付の担当は全員分を探せる', async () => {
  const s = setup();
  await s.service.checkIn('t1', { via: 'kiosk', visitorCompany: 'ガンマ社', visitorName: '高橋', hostUserIds: ['u2'] });
  await s.service.checkIn('t1', { via: 'kiosk', visitorCompany: 'デルタ社', visitorName: '伊藤', hostUserIds: ['u1'] });
  assert.equal((await s.service.checkins(u1))!.total, 1);
  assert.equal((await s.service.checkins(boss))!.total, 2);
  const hit = await s.service.checkins(boss, { q: 'ガンマ' });
  assert.equal(hit!.checkins[0]!.hostNames[0], '鈴木 次郎');
  assert.equal(await s.service.checkin(u1, hit!.checkins[0]!.id), null, '他人の記録は開けない');
});

test('記録を残す日数を過ぎた記録と予定を消す', async () => {
  const s = setup();
  await visit(s);
  await s.service.checkIn('t1', { via: 'kiosk', visitorName: '高橋', hostUserIds: ['u2'] });
  assert.equal(await s.service.purge('t1', new Date(NOW.getTime() + 300 * 86_400_000)), 0);
  assert.equal(await s.service.purge('t1', new Date(NOW.getTime() + 366 * 86_400_000)), 2);
});

test('カレンダーの予定のうち、社外の人がいて、対面で、場所が空か会社の中のものだけを来訪の候補にする', () => {
  const internal = new Set(['alpha.example.jp']);
  const places = ['会議室 A', '東京都千代田区 1-2-3'];
  const base: CalendarEvent = { id: 'e', title: '打ち合わせ', start: at('2026-12-21', '14:00'), end: at('2026-12-21', '15:00'), attendees: ['u1@alpha.example.jp', 'yamada@beta.example'], location: null };
  assert.equal(isVisitEvent(base, internal, places), true);
  assert.equal(isVisitEvent({ ...base, location: '会議室 A（2F）' }, internal, places), true);
  assert.equal(isVisitEvent({ ...base, attendees: ['u1@alpha.example.jp', 'u2@alpha.example.jp'] }, internal, places), false, '社内だけ');
  assert.equal(isVisitEvent({ ...base, location: 'https://meet.google.com/abc' }, internal, places), false, 'オンライン');
  assert.equal(isVisitEvent({ ...base, title: 'オンライン定例' }, internal, places), false);
  assert.equal(isVisitEvent({ ...base, location: 'ベータ商事 本社' }, internal, places), false, '先方へ行く');
  assert.equal(isVisitEvent({ ...base, allDay: true }, internal, places), false);
});

test('カレンダーから作る予定は、名刺から来訪者を引き、同じ会議の相手を 1 つにまとめ、消えた予定は外す', async () => {
  const ev: CalendarEvent = { id: 'ev1', title: 'ベータ商事 打ち合わせ', start: at('2026-12-21', '14:00'), end: at('2026-12-21', '15:00'), attendees: ['u1@alpha.example.jp', 'u2@alpha.example.jp', 'yamada@beta.example', 'sato@beta.example'], location: '' };
  const s = setup({ events: { u1: [ev], u2: [ev] } });
  assert.deepEqual(await s.service.syncCalendar('t1'), { added: 1, removed: 0 });
  const list = (await s.service.visits(boss))!;
  assert.equal(list.length, 1);
  assert.deepEqual(list[0]!.hostUserIds, ['u1', 'u2']);
  assert.equal(list[0]!.visitorName, '山田 太郎');
  assert.equal(list[0]!.visitorCompany, 'ベータ商事');
  assert.equal(list[0]!.visitorEmail, 'yamada@beta.example');
  assert.equal(list[0]!.partySize, 2);
  assert.equal(list[0]!.source, 'calendar');
  const code = list[0]!.code;
  // もう一度見回っても、印と番号は変えない
  assert.deepEqual(await s.service.syncCalendar('t1'), { added: 0, removed: 0 });
  assert.equal((await s.service.visits(boss))![0]!.code, code);
  s.events['u1'] = [];
  s.events['u2'] = [];
  assert.deepEqual(await s.service.syncCalendar('t1'), { added: 0, removed: 1 });
});

test('画面で消したカレンダーの予定は作り直さず、手で入れた予定と同じ来訪も作らない', async () => {
  const ev: CalendarEvent = { id: 'ev1', title: '面談', start: at('2026-12-21', '14:00'), end: at('2026-12-21', '15:00'), attendees: ['u1@alpha.example.jp', 'guest@beta.example'], location: null };
  const s = setup({ events: { u1: [ev] } });
  await s.service.syncCalendar('t1');
  const id = (await s.service.visits(u1))![0]!.id;
  assert.equal(await s.service.removeVisit(u1, id), null);
  await s.service.syncCalendar('t1');
  assert.equal((await s.service.visits(u1))!.length, 0, '消した予定は出ない');
  const s2 = setup({ events: { u1: [ev] } });
  await visit(s2, u1, { startAt: at('2026-12-21', '14:15') });
  await s2.service.syncCalendar('t1');
  assert.equal((await s2.service.visits(u1))!.length, 1, '手で入れた予定だけ');
});

test('日付は日本時間で数える', () => {
  assert.equal(receptionDayOf(new Date('2026-12-21T15:30:00Z')), '2026-12-22');
});

test('受付の知らせは、本人が Chat を入れていなくても、控える時でも、すぐ Chat に送る（種類ごとに切れる）', async () => {
  const settings = structuredClone(DEFAULT_USER_SETTINGS);
  settings.notifications.quietHours = { from: '00:00', to: '23:59' };
  const notifications: Notification[] = [
    { id: 'n1', tenantId: 't1', userId: 'u1', kind: 'reception', title: '受付: ベータ商事 山田様がお見えです（14:00 のお約束）', body: '[返事をする](/reception/checkins/rck-1)', runId: null, readAt: null, createdAt: NOW.toISOString(), deliveredAt: null, deliveryNote: null },
    { id: 'n2', tenantId: 't1', userId: 'u1', kind: 'run', title: '業務が終わりました', body: '', runId: 'r1', readAt: null, createdAt: NOW.toISOString(), deliveredAt: null, deliveryNote: null },
  ];
  const repo = {
    listTenantIds: async () => ['t1'],
    findTenantById: async () => ({ id: 't1', subdomain: 'a', name: 'A', workspaceDomain: null, status: 'active' }),
    findUserById: async () => ({ id: 'u1', tenantId: 't1', email: 'u1@alpha.example.jp', displayName: '佐藤', roles: ['member'], status: 'active' }),
    getUserSettings: async () => settings,
    listUndeliveredNotifications: async () => notifications.filter((n) => !n.deliveredAt),
    markNotificationDelivered: async (_t: string, id: string, deliveredAt: string | null, note: string) => {
      const n = notifications.find((x) => x.id === id)!;
      n.deliveredAt = deliveredAt;
      n.deliveryNote = note;
    },
    appendAudit: async () => {},
  } as unknown as Repository;
  const sender = new MockNotificationSender();
  const delivery = new NotificationDelivery({ repo, sender, linkFor: () => 'https://a.example.jp' });
  const r = await delivery.sweep(NOW);
  assert.deepEqual(r, { sent: 1, held: 0 });
  assert.equal(sender.outbox.length, 1);
  assert.equal(sender.outbox[0]!.link, 'https://a.example.jp/reception/checkins/rck-1');
  assert.equal(sender.outbox[0]!.kindLabel, '受付');
  assert.equal(notifications[1]!.deliveryNote, '画面内のみ', 'ほかの種類はいつもどおり');
  // 種類ごとに切った人には送らない
  notifications.push({ ...notifications[0]!, id: 'n3', deliveredAt: null, deliveryNote: null });
  settings.notifications.chatOff = ['reception'];
  await delivery.sweep(NOW);
  assert.equal(sender.outbox.length, 1);
});

test('秘書のツールで予定を入れる（相手の名前から社内の人を決め、同じ名前が何人かいれば候補を返す）', async () => {
  const s = setup();
  const tool = BUILTIN_TOOLS.find((t) => t.name === 'reception.add_visit')!;
  const ctx = { tenantId: 't1', userId: 'u1', repo: (s.service as unknown as { deps: { repo: Repository } }).deps.repo, reception: { service: s.service } } as unknown as ToolContext;
  const ok = await tool.invoke({ startAt: at('2026-12-22', '10:00'), visitorCompany: 'ベータ商事', visitorName: '山田', hosts: ['鈴木'] }, ctx) as { available: boolean; visit: { hosts: string; code: string } };
  assert.equal(ok.available, true);
  assert.equal(ok.visit.hosts, '鈴木 次郎');
  assert.match(ok.visit.code, /^\d{6}$/);
  const amb = await tool.invoke({ startAt: at('2026-12-22', '10:00'), visitorName: '山田', hosts: ['佐藤'] }, ctx) as { available: boolean; candidates: { label: string }[] };
  assert.equal(amb.available, false);
  assert.deepEqual(amb.candidates.map((c) => c.label).sort(), ['佐藤 三郎', '佐藤 花子']);
  const records = BUILTIN_TOOLS.find((t) => t.name === 'reception.records')!;
  assert.equal((await records.invoke({}, { ...ctx, reception: undefined } as unknown as ToolContext) as { available: boolean }).available, false);
});

// 本物の PostgreSQL の置き場（リポジトリが日時を文字で受け取る設定を全体に入れるので、リポジトリを先に作ってから確かめる）
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 予定と記録を読み書きし、カレンダーの予定を 1 つにまとめ、ほかの会社からは見えない', { url: APP, migration: 306, ready: async (c) => { await c.query('select visitor_email from reception_visits limit 0'); await c.query('select device_id, transcript, left_at from reception_checkins limit 0'); } }, async () => {
  const repo = new PostgresRepository(APP);
  const store = new PostgresReceptionStore(APP);
  const tenant = 't-alpha';
  const tag = `test-reception-${Date.now()}`;
  const base = {
    startAt: '2030-01-07T05:00:00.000Z', visitorCompany: 'ベータ商事', visitorName: '山田', visitorReading: '', visitorEmail: 'yamada@beta.example',
    partySize: 2, hostUserIds: ['u-host'], instruction: '会議室 A', source: 'screen' as const, calendarEventId: null, note: '',
    status: 'expected' as const, arrivedAt: null, createdBy: 'u-host', createdAt: '2030-01-01T00:00:00.000Z', tokenEnc: 'enc:t', codeEnc: 'enc:c',
  };
  try {
    await store.createVisit(tenant, { ...base, id: `${tag}-v1`, tokenHash: `${tag}-h1` });
    const got = (await store.getVisit(tenant, `${tag}-v1`))!;
    assert.equal(got.startAt, base.startAt);
    assert.equal(got.createdAt, base.createdAt);
    assert.deepEqual(got.hostUserIds, ['u-host']);
    assert.equal((await store.visitByTokenHash(tenant, `${tag}-h1`))?.id, `${tag}-v1`);
    assert.equal(await store.getVisit('t-beta', `${tag}-v1`), null, 'ほかの会社からは見えない');
    await store.updateVisit(tenant, `${tag}-v1`, { status: 'arrived', arrivedAt: '2030-01-07T05:01:00.000Z', hostUserIds: ['u-host', 'u-2'] });
    const range = { from: '2030-01-07T00:00:00.000Z', to: '2030-01-08T00:00:00.000Z' };
    const listed = (await store.listVisits(tenant, range)).filter((v) => v.id.startsWith(tag));
    assert.deepEqual(listed.map((v) => [v.status, v.arrivedAt, v.hostUserIds.length]), [['arrived', '2030-01-07T05:01:00.000Z', 2]]);

    const cal = { ...base, id: `${tag}-v2`, tokenHash: `${tag}-h2`, source: 'calendar' as const, calendarEventId: `${tag}-ev`, visitorName: '', note: '定例' };
    assert.equal(await store.upsertCalendarVisit(tenant, cal), true);
    assert.equal(await store.upsertCalendarVisit(tenant, { ...cal, id: `${tag}-v3`, tokenHash: `${tag}-h3`, visitorName: '山田', note: '定例（変更）' }), false, '同じ会議は 1 つ');
    const merged = (await store.getVisit(tenant, `${tag}-v2`))!;
    assert.deepEqual([merged.visitorName, merged.note, merged.tokenHash], ['山田', '定例（変更）', `${tag}-h2`], '空の項目だけ埋め、印は変えない');
    assert.equal(await store.pruneCalendarVisits(tenant, 'u-host', range, [`${tag}-ev`]), 0);
    assert.equal(await store.pruneCalendarVisits(tenant, 'u-host', range, []), 1);

    const checkin = {
      id: `${tag}-c1`, visitId: `${tag}-v1`, arrivedAt: '2030-01-07T05:01:00.000Z', visitorCompany: 'ベータ商事', visitorName: '山田 100%', partySize: 2,
      hostUserIds: ['u-host'], purpose: 'appointment' as const, summary: '打ち合わせ', via: 'kiosk' as const, outcome: 'pending' as const, response: null,
      notifiedUserIds: ['u-host'], escalatedAt: null, createdBy: null, deviceId: null, transcript: null, leftAt: null,
    };
    await store.createCheckin(tenant, checkin);
    assert.ok((await store.openCheckins(tenant)).some((c) => c.id === `${tag}-c1`));
    await store.updateCheckin(tenant, `${tag}-c1`, { outcome: 'handled', response: { kind: 'coming', minutes: null, note: '', by: 'u-host', at: '2030-01-07T05:02:00.000Z' } });
    const c1 = (await store.getCheckin(tenant, `${tag}-c1`))!;
    assert.deepEqual([c1.outcome, c1.response?.kind, c1.arrivedAt], ['handled', 'coming', '2030-01-07T05:01:00.000Z']);
    await store.updateCheckin(tenant, `${tag}-c1`, { transcript: [{ who: 'visitor', text: 'こんにちは' }] });
    assert.deepEqual((await store.getCheckin(tenant, `${tag}-c1`))!.transcript, [{ who: 'visitor', text: 'こんにちは' }], '受付の会話を残す');
    const q = { from: range.from, to: range.to, q: '100%', userId: 'u-host' };
    assert.deepEqual((await store.listCheckins(tenant, q)).map((c) => c.id), [`${tag}-c1`], '% は文字として探す');
    assert.equal(await store.countCheckins(tenant, { ...q, userId: 'u-other' }), 0);
    assert.deepEqual((await store.checkinsForVisits(tenant, [`${tag}-v1`])).map((c) => c.id), [`${tag}-c1`]);
    assert.equal(await store.getCheckin('t-beta', `${tag}-c1`), null);
    // 帰った時刻と、いま社内にいる人・月ごとの数（第56.30節）
    assert.deepEqual((await store.visitsByIds(tenant, [`${tag}-v1`, 'none'])).map((v) => v.id), [`${tag}-v1`]);
    assert.deepEqual(await store.visitsByIds('t-beta', [`${tag}-v1`]), []);
    const inside = async () => (await store.listCheckins(tenant, { ...q, inside: true })).length;
    assert.equal(await inside(), 1);
    await store.updateCheckin(tenant, `${tag}-c1`, { leftAt: '2030-01-07T06:00:00.000Z' });
    assert.equal((await store.getCheckin(tenant, `${tag}-c1`))!.leftAt, '2030-01-07T06:00:00.000Z');
    assert.equal(await inside(), 0);
    await store.updateCheckin(tenant, `${tag}-c1`, { leftAt: null });
    assert.equal(await inside(), 1, '取り消せる');
    // 日本時間で月を分ける（1/31 15:30 UTC は 2 月）。途中で終わったものは数えない
    await store.createCheckin(tenant, { ...checkin, id: `${tag}-c2`, visitId: null, arrivedAt: '2030-01-31T15:30:00.000Z', partySize: 1, hostUserIds: [`${tag}-h`] });
    await store.createCheckin(tenant, { ...checkin, id: `${tag}-c3`, visitId: null, arrivedAt: '2030-01-31T14:30:00.000Z', partySize: 3, hostUserIds: [`${tag}-h`] });
    await store.createCheckin(tenant, { ...checkin, id: `${tag}-c4`, visitId: null, arrivedAt: '2030-01-31T14:30:00.000Z', outcome: 'abandoned', hostUserIds: [`${tag}-h`] });
    assert.deepEqual(await store.monthlyCheckins(tenant, { from: '2030-01-01T00:00:00.000Z', userId: `${tag}-h` }),
      [{ month: '2030-01', count: 1, people: 3 }, { month: '2030-02', count: 1, people: 1 }]);
  } finally {
    const c = new pg.Client({ connectionString: APP });
    await c.connect();
    await c.query('begin');
    await c.query(`select set_config('app.tenant_id', $1, true)`, [tenant]);
    await c.query('delete from reception_checkins where tenant_id = $1 and id like $2', [tenant, `${tag}%`]);
    await c.query('delete from reception_visits where tenant_id = $1 and id like $2', [tenant, `${tag}%`]);
    await c.query('commit');
    await c.end();
    await store.close();
    await (repo as unknown as { close?: () => Promise<void> }).close?.();
  }
});
