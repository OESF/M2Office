/**
 * @file AI の受付の小さな残りの確かめ（仕様書 第56.30節）。来訪の記録の書き出し・来訪の数の振り返り・帰るときの受付（QR・声・画面）・
 * はじめの言葉と内線の番号の設定・掲示の PDF・秘書のツール。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type ReceptionCheckin, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, MemoryDeviceStore, MemoryReceptionStore, ReceptionDevices, ReceptionKiosk, ReceptionService, SecretBox,
  receptionMonths, receptionNoticeText, renderReceptionNotice, summarizeReception, type Repository, type ToolContext,
} from '../src/index.js';

/** 2026-12-21（月）10:00（日本時間） */
const NOW = new Date('2026-12-21T01:00:00Z');
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+09:00`).toISOString();
const SECRET = 'a'.repeat(40);

function setup(reception: Partial<TenantSettings['reception']> = {}) {
  let clock = NOW;
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, reception: { ...DEFAULT_TENANT_SETTINGS.reception, enabled: true, ...reception },
  };
  const user = (id: string, displayName: string, roles = ['member']) => ({ id, email: `${id}@alpha.example.jp`, displayName, roles, status: 'active' });
  const users = [user('boss', '社長 一郎', ['admin']), user('u1', '佐藤 花子'), user('u2', '鈴木 次郎')];
  const audits: { action: string; detail?: Record<string, unknown> }[] = [];
  const notes: { title: string }[] = [];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    findTenantById: async () => ({ id: 't1', subdomain: 'a', name: 'アルファ', status: 'active' }),
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    listUserGroupIds: async () => [],
    listGroups: async () => [],
    getUserSettings: async () => structuredClone(DEFAULT_USER_SETTINGS),
    createNotification: async (n: { title: string }) => { notes.push(n); },
    appendAudit: async (e: { action: string }) => { audits.push(e); },
  } as unknown as Repository;
  const store = new MemoryReceptionStore();
  const now = () => clock;
  const service = new ReceptionService({ store, repo, box: new SecretBox('reception-records-test'), now, originOf: async () => 'https://a.example.jp' });
  const devices = new ReceptionDevices({ store: new MemoryDeviceStore(), repo, reception: service, now });
  const kiosk = new ReceptionKiosk({ reception: service, devices, store, repo, now });
  return { service, devices, kiosk, store, audits, notes, repo, setClock: (d: Date) => { clock = d; } };
}

const boss = { tenantId: 't1', userId: 'boss' };
const u1 = { tenantId: 't1', userId: 'u1' };
const u2 = { tenantId: 't1', userId: 'u2' };

let seq = 0;
const row = (arrivedAt: string, more: Partial<ReceptionCheckin> = {}): ReceptionCheckin => ({
  id: `c${String(++seq).padStart(5, '0')}`, visitId: null, arrivedAt, visitorCompany: '見本食品', visitorName: '小林 由美', partySize: 1, hostUserIds: ['u1'],
  purpose: 'noAppointment', summary: '', via: 'kiosk', outcome: 'handled', response: null, notifiedUserIds: [], escalatedAt: null, createdBy: null,
  deviceId: 'd1', transcript: null, leftAt: null, ...more,
});

async function device(s: ReturnType<typeof setup>) {
  const p = await s.devices.createPairing('t1', SECRET);
  assert.ok('code' in p);
  assert.ok('device' in (await s.devices.claim(boss, p.code, '入口')));
  const polled = (await s.devices.pollPairing('t1', SECRET)) as { key: string };
  return (await s.devices.byKey('t1', polled.key))!;
}

test('書き出し: 見られる範囲と絞り込みは一覧と同じ。会話の文を入れず、式を止め、監査ログには件数だけを残す', async () => {
  const s = setup();
  const reply = { kind: 'wait' as const, minutes: 10, note: '少し待って', by: 'u1', at: at('2026-12-20', '14:03') };
  await s.store.createCheckin('t1', row(at('2026-12-20', '14:00'), {
    visitorCompany: '=HYPERLINK("https://x.example","見て")', summary: '改行,と「かぎ」', partySize: 3, response: reply, outcome: 'waiting',
    leftAt: at('2026-12-20', '15:30'), transcript: [{ who: 'visitor', text: '内緒の会話です' }],
  }));
  await s.store.createCheckin('t1', row(at('2026-12-21', '09:00'), { hostUserIds: ['u2'], visitorCompany: '見本電機', via: 'staff' }));
  const all = await s.service.exportCheckins(boss);
  assert.ok(all && 'csv' in all);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(all.csv);
  assert.ok(text.startsWith('\uFEFF来た日時,帰った日時,'), 'BOM と見出し');
  const lines = text.trimEnd().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1]!, /見本電機/, '新しい順');
  assert.match(lines[2]!, /^2026\/12\/20 14:00,2026\/12\/20 15:30,/, '日本時間');
  assert.ok(!/(^|,)"?=HYPERLINK/.test(lines[2]!), '来訪者の言葉を式として動かさない');
  assert.match(lines[2]!, /待ってもらう（10 分）|（10 分）。少し待って/);
  assert.ok(!text.includes('内緒の会話'), '受付の会話は入れない');
  const mine = await s.service.exportCheckins(u2);
  assert.ok(mine && 'csv' in mine && mine.count === 1, '担当でない人は自分が相手の記録だけ');
  const narrowed = await s.service.exportCheckins(boss, { q: '電機' });
  assert.ok(narrowed && 'csv' in narrowed && narrowed.count === 1);
  const log = s.audits.filter((a) => a.action === 'reception.export');
  assert.deepEqual(log.map((a) => a.detail), [{ count: 2 }, { count: 1 }, { count: 1 }]);
});

test('書き出し: 500 件を超えても、重ならず漏れない', async () => {
  const s = setup();
  for (let i = 0; i < 1203; i++) await s.store.createCheckin('t1', row(at('2026-12-20', '10:00'), { visitorName: `客${i}` }));
  const r = await s.service.exportCheckins(boss);
  assert.ok(r && 'csv' in r);
  assert.equal(r.count, 1203);
  assert.equal(new Set(new TextDecoder().decode(r.csv).match(/客\d+/g)).size, 1203);
});

test('振り返り: 途中で終わった受付を数えず、曜日と時間帯は日本時間、返事は最初の返事まで、真ん中の値で数える', () => {
  const answered = (t: string, first: string, last: string) => row(t, { response: { kind: 'coming', minutes: null, note: '', by: 'u1', at: last, firstAt: first } });
  const list = [
    answered(at('2026-12-01', '00:30'), at('2026-12-01', '00:32'), at('2026-12-01', '05:00')),
    answered(at('2026-12-02', '10:00'), at('2026-12-02', '10:04'), at('2026-12-02', '10:04')),
    row(at('2026-12-02', '10:59'), { outcome: 'noResponse', partySize: 4, hostUserIds: ['u2', 'u1'], visitorCompany: '見本電機' }),
    row(at('2026-12-02', '11:00'), { outcome: 'abandoned', partySize: 9 }),
    row(at('2026-12-03', '10:00'), { purpose: 'delivery', hostUserIds: [], visitorCompany: '', leftAt: at('2026-12-03', '11:20') }),
  ];
  const months = [{ month: '2026-11', count: 2, people: 2, partial: false }, { month: '2026-12', count: 4, people: 7, partial: false }];
  const r = summarizeReception('2026-12', months, list, (id) => ({ u1: '佐藤', u2: '鈴木' })[id] ?? '');
  assert.deepEqual([r.count, r.people, r.previousCount, r.noResponse], [4, 7, 2, 1]);
  assert.deepEqual(r.weekdays, [0, 0, 1, 2, 1, 0, 0], '12/1 0:30 は火曜');
  assert.deepEqual([r.hours[0], r.hours[10], r.hours[11]], [1, 3, 0]);
  assert.equal(r.replyMinutes, 3, '2 分と 4 分の真ん中（押し直した時刻では数えない）');
  assert.equal(r.stayMinutes, 80);
  assert.deepEqual(r.hosts, [{ name: '佐藤', count: 3 }, { name: '鈴木', count: 1 }]);
  assert.deepEqual(r.companies, [{ name: '見本食品', count: 2 }, { name: '見本電機', count: 1 }]);
  assert.deepEqual(r.purposes, [{ purpose: 'noAppointment', count: 3 }, { purpose: 'delivery', count: 1 }]);
  assert.equal(summarizeReception('2026-12', [{ ...months[0]!, partial: true }, months[1]!], list, () => '').previousCount, null, '一部が消えた月とは比べない');
});

test('振り返り: 初めて記録のある月から並べ、間の来訪の無い月は 0、残す日数を過ぎて全部消えた月は並べない', () => {
  const rows = [{ month: '2026-08', count: 3, people: 3 }, { month: '2026-12', count: 1, people: 1 }];
  const long = receptionMonths(rows, NOW, new Date(NOW.getTime() - 365 * 86_400_000));
  assert.deepEqual(long.map((m) => [m.month, m.count]), [['2026-08', 3], ['2026-09', 0], ['2026-10', 0], ['2026-11', 0], ['2026-12', 1]]);
  const short = receptionMonths(rows, NOW, new Date(NOW.getTime() - 90 * 86_400_000));
  assert.deepEqual(short.map((m) => [m.month, m.partial]), [['2026-12', false]], '8 月は残す日数の外。初めの記録の前は並べない');
  const edge = receptionMonths([{ month: '2026-09', count: 2, people: 2 }], NOW, new Date(NOW.getTime() - 90 * 86_400_000));
  assert.deepEqual([edge[0]!.month, edge[0]!.partial], ['2026-09', true]);
  assert.deepEqual(receptionMonths([], NOW, new Date(0)).map((m) => m.month), ['2026-12'], '記録が無ければ今月だけ');
});

test('振り返りとツール: 担当でない人は自分が相手の記録だけを数え、知らない月は「無い」と返す', async () => {
  const s = setup();
  for (const h of ['u1', 'u1', 'u2']) await s.store.createCheckin('t1', row(at('2026-12-10', '10:00'), { hostUserIds: [h] }));
  assert.equal((await s.service.summary(boss, '2026-12'))!.count, 3);
  assert.equal((await s.service.summary(u2))!.count, 1);
  assert.equal((await s.service.summary(boss, '2020-01'))!.month, '2026-12', '画面は、並べていない月ならいちばん新しい月');
  const tool = BUILTIN_TOOLS.find((t) => t.name === 'reception.summary')!;
  const ctx = { tenantId: 't1', userId: 'boss', repo: s.repo, reception: { service: s.service } } as unknown as ToolContext;
  const got = (await tool.invoke({ month: '2026-12' }, ctx)) as { count: number; weekdays: { name: string; count: number }[] };
  assert.equal(got.count, 3);
  assert.deepEqual(got.weekdays, [{ name: '木曜日', count: 3 }]);
  assert.equal(((await tool.invoke({ month: '2020-01' }, ctx)) as { available: boolean }).available, false);
  assert.equal(((await tool.invoke({}, { ...ctx, reception: undefined } as ToolContext)) as { available: boolean }).available, false);
});

test('返事を押し直しても、最初の返事の時刻は変わらない', async () => {
  const s = setup();
  await s.store.createCheckin('t1', row(at('2026-12-21', '09:58'), { id: 'first', outcome: 'pending' }));
  await s.service.respond(u1, 'first', { kind: 'wait', minutes: 5 });
  s.setClock(new Date(NOW.getTime() + 20 * 60_000));
  const r = await s.service.respond(u1, 'first', { kind: 'coming' });
  assert.ok('checkin' in r);
  assert.deepEqual([r.checkin.response!.firstAt, r.checkin.response!.at], [NOW.toISOString(), new Date(NOW.getTime() + 20 * 60_000).toISOString()]);
});

test('画面から: 見られる人だけが、今日来た記録にだけ帰った時刻を残し、取り消せる', async () => {
  const s = setup({ farewell: true });
  await s.store.createCheckin('t1', row(at('2026-12-21', '09:00'), { id: 'today' }));
  await s.store.createCheckin('t1', row(at('2026-12-20', '16:00'), { id: 'yesterday' }));
  await s.store.createCheckin('t1', row(at('2026-12-21', '09:10'), { id: 'box', purpose: 'delivery' }));
  assert.ok('error' in (await s.service.setLeft(u2, 'today', true)), '相手でない人は残せない');
  const late = await s.service.setLeft(u1, 'yesterday', true);
  assert.ok('error' in late && late.error.includes('来られた日'), '後から推測の時刻を入れさせない');
  assert.deepEqual((await s.service.checkins(boss, { inside: true }))!.checkins.map((c) => c.id), ['today'], '今日来て、まだ帰っていない人。配達は除く');
  const done = await s.service.setLeft(u1, 'today', true);
  assert.ok('checkin' in done && done.checkin.leftAt === NOW.toISOString());
  assert.equal((await s.service.checkins(boss, { inside: true }))!.total, 0);
  const undone = await s.service.setLeft(u1, 'today', false);
  assert.ok('checkin' in undone && undone.checkin.leftAt === null);
});

test('QR をもう一度: 10 分のうちは同じ受付のまま知らせ直さず、10 分たてばお帰り。使わない会社では新しい来訪として受ける', async () => {
  for (const farewell of [true, false]) {
    const s = setup({ farewell });
    const d = await device(s);
    const v = await s.service.addVisit(u1, { startAt: at('2026-12-21', '10:00'), visitorName: '小林' });
    assert.ok('visit' in v);
    const token = (await s.service.invite(u1, v.visit.id))!.token;
    const first = await s.kiosk.pass('t1', d, token);
    assert.ok('checkin' in first);
    s.setClock(new Date(NOW.getTime() + 5 * 60_000));
    const again = await s.kiosk.pass('t1', d, token);
    assert.ok('checkin' in again && again.checkin.id === first.checkin.id, 'かざし直しただけ');
    assert.equal(s.notes.length, 1, '2 度知らせない');
    s.setClock(new Date(NOW.getTime() + 40 * 60_000));
    const later = await s.kiosk.pass('t1', d, token);
    if (farewell) {
      assert.deepEqual(later, { left: true });
      assert.equal((await s.store.getCheckin('t1', first.checkin.id))!.leftAt, new Date(NOW.getTime() + 40 * 60_000).toISOString());
      assert.equal(s.notes.length, 1, '担当者には知らせない');
      s.setClock(new Date(NOW.getTime() + 41 * 60_000));
      assert.deepEqual(await s.kiosk.pass('t1', d, token), { left: true }, 'かざし直しても、新しい来訪にしない');
      s.setClock(new Date(NOW.getTime() + 90 * 60_000));
      const back = await s.kiosk.pass('t1', d, token);
      assert.ok('checkin' in back && back.checkin.id !== first.checkin.id, '戻ってきたら、新しい来訪');
      assert.deepEqual(await s.kiosk.pass('t1', d, token, true), { left: true }, '「お帰りの方」の後なら、来てすぐでもお帰り');
    } else {
      assert.ok('checkin' in later && later.checkin.id !== first.checkin.id);
      assert.equal(s.notes.length, 2);
    }
  }
});

test('声で帰る: 会社と名前から 1 人に決まるときだけ残す。別の人の記録には残さない', async () => {
  const s = setup({ farewell: true });
  const add = (id: string, visitorCompany: string, visitorName: string) => s.store.createCheckin('t1', row(at('2026-12-21', '09:00'), { id, visitorCompany, visitorName }));
  const left = async (id: string) => (await s.store.getCheckin('t1', id))!.leftAt !== null;
  await add('a', '株式会社見本食品', '小林 由美');
  await add('b', '見本電機', '小林 誠');
  await add('c', '見本運輸', '山本');
  assert.equal(await s.kiosk.leave('t1', { name: '小林' }), false, '同じ姓が 2 人なら決めない');
  assert.equal(await s.kiosk.leave('t1', { company: '見本運輸', name: '田中' }), false, '名前が違えば、会社だけで決めない');
  assert.equal(await s.kiosk.leave('t1', {}), false);
  assert.deepEqual([await left('a'), await left('b'), await left('c')], [false, false, false]);
  assert.equal(await s.kiosk.leave('t1', { company: '見本食品', name: '小林さん' }), true);
  assert.deepEqual([await left('a'), await left('b')], [true, false]);
  assert.equal(await s.kiosk.leave('t1', { company: '見本運輸' }), true, '会社だけでも 1 人なら残す');
  assert.deepEqual((await s.kiosk.hints('t1')).inside, ['見本電機 小林 誠'], '聞き取りの手がかりは、まだいる人だけ');
  const off = setup();
  await off.store.createCheckin('t1', row(at('2026-12-21', '09:00'), { id: 'x' }));
  assert.equal(await off.kiosk.leave('t1', { name: '小林' }), false, '使わない会社では残さない');
  assert.deepEqual((await off.kiosk.hints('t1')).inside, []);
});

test('設定: はじめの言葉は用意した 4 つだけ。内線の番号は 60 字まで', async () => {
  const s = setup();
  const r = await s.service.updateSettings(boss, { language: 'en', farewell: true, guidance: { extension: ` 100 番${'あ'.repeat(80)}` } });
  assert.ok('settings' in r);
  assert.deepEqual([r.settings.language, r.settings.farewell, r.settings.guidance.extension.length], ['en', true, 60]);
  for (const language of ['fr', 'toString', 3]) assert.ok('error' in (await s.service.updateSettings(boss, { language })));
  const kept = await s.service.updateSettings(boss, { guidance: { waiting: 'ロビー' } });
  assert.ok('settings' in kept && kept.settings.guidance.extension.startsWith('100 番') && kept.settings.language === 'en', '渡さない項目は変えない');
});

test('掲示: 残す日数と使い方は設定のとおり。声の受付を使わない会社には、マイクと AI のことを書かない。A4 の 1 枚に収まる', async () => {
  const base = { company: '見本商事株式会社', phone: '03-0000-0000', logo: null, voice: true, retentionDays: 180, extension: '100 番（受付の横の電話から）' };
  const all = JSON.stringify(receptionNoticeText(base));
  for (const x of ['180 日', '30 日', 'マイク', 'Gemini', '内線 100 番', '03-0000-0000', '180 days']) assert.ok(all.includes(x), x);
  const quiet = JSON.stringify(receptionNoticeText({ ...base, voice: false, extension: '' }));
  for (const x of ['マイク', 'Gemini', 'AI', '内線', '30 日']) assert.ok(!quiet.includes(x), x);
  for (const input of [base, { ...base, company: `${'長い名前の'.repeat(20)}株式会社`, extension: 'あ'.repeat(60), logo: { bytes: new Uint8Array([1, 2, 3]), type: 'image/png' as const } }]) {
    const pdf = await PDFDocument.load(await renderReceptionNotice(input));
    assert.equal(pdf.getPageCount(), 1);
  }
});
