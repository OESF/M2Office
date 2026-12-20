/**
 * @file 受付の端末（登録・鍵・つながらない知らせ・試しすぎの止め・1 日の声の回数）と、端末からの受付（QR と番号・声の受付係の道具・会話を残す・
 * 受付係に渡す会社の情報とお客様のこと）の確かめ（仕様書 第56.4節・第56.6節〜第56.8節・第56.11節・第56.28節・第56.29節）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type Notification, type TenantSettings } from '@m2office/shared';
import {
  MemoryDeviceStore, MemoryReceptionStore, PostgresDeviceStore, ReceptionDevices, ReceptionKiosk, ReceptionService, SecretBox,
  receptionMoment, receptionNameMatches, tokenFromQr, type Repository,
} from '../src/index.js';

/** 2026-12-21（月）10:00（日本時間） */
const NOW = new Date('2026-12-21T01:00:00Z');
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+09:00`;
const SECRET = 'a'.repeat(40);

function setup(opts: { enabled?: boolean; fallback?: string[]; extra?: Partial<ConstructorParameters<typeof ReceptionKiosk>[0]> } = {}) {
  let clock = NOW;
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ', address: '東京都千代田区千代田1-1', phone: '03-0000-0000' },
    reception: { ...DEFAULT_TENANT_SETTINGS.reception, enabled: opts.enabled ?? true, fallbackUserIds: opts.fallback ?? [] },
  };
  const users = [
    { id: 'boss', email: 'boss@alpha.example.jp', displayName: '社長 一郎', roles: ['admin'], status: 'active' },
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '佐藤 花子', roles: ['member'], status: 'active' },
    { id: 'u2', email: 'u2@alpha.example.jp', displayName: '鈴木 次郎', roles: ['member'], status: 'active' },
    { id: 'u3', email: 'u3@alpha.example.jp', displayName: '佐藤 三郎', roles: ['member'], status: 'active' },
  ];
  const profiles: Record<string, { furigana: string; title: string }> = {
    u1: { furigana: 'さとう はなこ', title: '営業部' }, u2: { furigana: 'すずき じろう', title: '' }, u3: { furigana: 'さとう さぶろう', title: '総務部' },
  };
  const audits: { action: string }[] = [];
  const notes: Notification[] = [];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    findTenantById: async () => ({ id: 't1', subdomain: 'a', name: 'アルファ', workspaceDomain: null, status: 'active' }),
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    listUserGroupIds: async () => [],
    listGroups: async () => [{ id: 'g1', name: '開発チーム', memberIds: ['u2'] }],
    getUserSettings: async (_t: string, id: string) => ({ ...structuredClone(DEFAULT_USER_SETTINGS), profile: { ...DEFAULT_USER_SETTINGS.profile, ...(profiles[id] ?? {}) } }),
    createNotification: async (n: Notification) => { notes.push(n); },
    appendAudit: async (e: { action: string }) => { audits.push(e); },
  } as unknown as Repository;
  const store = new MemoryReceptionStore();
  const now = () => clock;
  const reception = new ReceptionService({
    store, repo, box: new SecretBox('reception-kiosk-test'), calendar: { list: async () => [] } as never, now,
    placesOf: async () => [], originOf: async () => 'https://a.example.jp',
  });
  const deviceStore = new MemoryDeviceStore();
  const devices = new ReceptionDevices({ store: deviceStore, repo, reception, now });
  const kiosk = new ReceptionKiosk({ reception, devices, store, repo, now, ...opts.extra });
  return {
    reception, devices, kiosk, store, deviceStore, notes, audits,
    setClock: (d: Date) => { clock = d; }, setSettings: (f: (s: TenantSettings) => TenantSettings) => { settings = f(settings); },
  };
}

const boss = { tenantId: 't1', userId: 'boss' };
const u1 = { tenantId: 't1', userId: 'u1' };

/** 端末を登録し、鍵と端末を返す。 */
async function register(s: ReturnType<typeof setup>, name = '1 階の入口') {
  const p = await s.devices.createPairing('t1', SECRET);
  assert.ok('code' in p);
  const claimed = await s.devices.claim(boss, p.code, name);
  assert.ok('device' in claimed, 'error' in claimed ? claimed.error : '');
  const polled = await s.devices.pollPairing('t1', SECRET);
  assert.equal(polled.status, 'registered');
  const key = (polled as { key: string }).key;
  const device = (await s.devices.byKey('t1', key))!;
  return { key, device };
}

test('端末の登録: 番号を受付の担当が入れると、端末は鍵を 1 度だけ受け取る。鍵はハッシュだけを持ち、削除すると効かなくなる', async () => {
  const s = setup();
  assert.ok('error' in (await s.devices.createPairing('t1', 'short')), '合言葉の形が違えば作らない');
  const other = 'd'.repeat(40);
  const p = await s.devices.createPairing('t1', other);
  assert.ok('code' in p && /^\d{6}$/.test(p.code));
  assert.equal((await s.devices.pollPairing('t1', other)).status, 'waiting');
  const denied = await s.devices.claim(u1, p.code, '入口');
  assert.ok('error' in denied && denied.status === 403, '受付の担当でない人は登録できない');
  const { key, device } = await register(s);
  assert.equal(device.name, '1 階の入口');
  assert.ok(![...s.deviceStore.devices.values()].some((d) => d.keyHash === key), '鍵そのものは持たない');
  assert.equal((await s.devices.pollPairing('t1', SECRET)).status, 'expired', '鍵は 1 度だけ渡す');
  assert.ok(s.audits.some((a) => a.action === 'reception.device_add'));
  assert.equal(await s.devices.byKey('t1', 'x'.repeat(43)), null);
  assert.equal(await s.devices.remove(boss, device.id), true);
  assert.equal(await s.devices.byKey('t1', key), null, '削除したら鍵は効かない');
  assert.ok(s.audits.some((a) => a.action === 'reception.device_remove'));
});

test('端末の登録: 5 台まで。同じ名前は避け、名前は 20 字まで', async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) {
    const p = await s.devices.createPairing('t1', `${'b'.repeat(39)}${i}`);
    assert.ok('code' in p);
    const r = await s.devices.claim(boss, p.code, '入口');
    assert.ok('device' in r);
  }
  const names = (await s.devices.list(boss))!.map((d) => d.name);
  assert.equal(new Set(names).size, 5, '名前が重ならない');
  const p = await s.devices.createPairing('t1', 'c'.repeat(40));
  assert.ok('code' in p);
  const r = await s.devices.claim(boss, p.code, '6 台目');
  assert.ok('error' in r && r.status === 409);
  assert.equal(await s.devices.list(u1), null, '担当でない人は一覧を見られない');
});

test('生きている知らせとつながらない知らせ: ふだん動いている時間帯に 5 分つながらなければ、受付の担当に 1 度だけ知らせる', async () => {
  const s = setup({ fallback: ['u1'] });
  const { device } = await register(s);
  // 前の週の同じ時間帯に動いていた印を付ける（ふだん動いている時間帯）
  for (let d = 1; d <= 7; d++) {
    s.setClock(new Date(NOW.getTime() - d * 86_400_000));
    await s.devices.heartbeat('t1', device);
  }
  s.setClock(NOW);
  await s.devices.heartbeat('t1', device);
  assert.equal(await s.devices.sweep('t1'), 0, 'つながっている');
  assert.equal((await s.devices.list(boss))![0]!.online, true);
  s.setClock(new Date(NOW.getTime() + 6 * 60_000));
  assert.equal((await s.devices.list(boss))![0]!.online, false);
  assert.equal(await s.devices.sweep('t1'), 1);
  assert.equal(await s.devices.sweep('t1'), 0, '1 度だけ');
  const n = s.notes.filter((x) => x.title.includes('未接続'));
  assert.deepEqual(n.map((x) => x.userId), ['u1'], '受付の担当（代わりの人）に知らせる');
  assert.equal(n[0]!.kind, 'reception');
});

test('違う QR と番号を試しすぎた端末は 10 分止め、受付の担当に知らせる。止めている間も「担当者を呼ぶ」は使える', async () => {
  const s = setup();
  const { device } = await register(s);
  let d = device;
  for (let i = 0; i < 10; i++) {
    const r = await s.kiosk.pass('t1', d, '999999');
    assert.ok('error' in r && !r.locked);
    d = (await s.deviceStore.getDevice('t1', device.id))!;
  }
  const locked = await s.kiosk.pass('t1', d, '999999');
  assert.ok('error' in locked && locked.locked, '11 回目で止める');
  d = (await s.deviceStore.getDevice('t1', device.id))!;
  assert.ok(s.devices.locked(d));
  assert.ok(s.notes.some((x) => x.title.includes('止めました')));
  const call = await s.kiosk.call('t1', d);
  assert.ok('checkin' in call, '担当者を呼ぶは使える');
  s.setClock(new Date(NOW.getTime() + 11 * 60_000));
  assert.equal(s.devices.locked(d), null, '10 分で戻る');
});

test('QR で受け付ける: 受付のアドレスでも印だけでも読め、予定の相手に知らせる。結果は最小限で、ほかの端末からは見えない', async () => {
  const s = setup();
  const { device } = await register(s);
  const v = await s.reception.addVisit(u1, { startAt: at('2026-12-21', '14:00'), visitorCompany: 'ベータ商事', visitorName: '山田 太郎', instruction: '会議室 A に案内' });
  assert.ok(!('error' in v));
  const invite = await s.reception.invite(u1, v.visit.id);
  assert.ok(invite);
  const url = await s.reception.inviteLink('t1', invite.token);
  assert.equal(tokenFromQr(url), invite.token);
  assert.equal(tokenFromQr(invite.token), invite.token);
  const r = await s.kiosk.pass('t1', device, url);
  assert.ok('checkin' in r, 'error' in r ? r.error : '');
  assert.equal(r.checkin.host, '佐藤');
  assert.equal(r.checkin.instruction, '会議室 A に案内');
  assert.deepEqual(Object.keys(r.checkin).sort(), ['escalated', 'host', 'id', 'instruction', 'message', 'outcome'].sort(), '連絡先・予定の一覧は返さない');
  assert.ok(s.notes.some((x) => x.userId === 'u1'), '相手に知らせた');
  const c = (await s.store.getCheckin('t1', r.checkin.id))!;
  assert.deepEqual([c.via, c.deviceId], ['kiosk', device.id]);
  const other = await register(s, '2 階');
  assert.equal(await s.kiosk.view('t1', r.checkin.id, other.device), null, 'ほかの端末からは見えない');
  await s.reception.respond(u1, r.checkin.id, { kind: 'coming' });
  assert.equal((await s.kiosk.view('t1', r.checkin.id, device))!.message, 'すぐに参ります');
});

test('声の受付係の道具: 予定を名前と相手で探し、社内の人を名前・部署で探す。決まらなければ代わりの人へ', async () => {
  const s = setup();
  const { device } = await register(s);
  const v = await s.reception.addVisit(u1, { startAt: at('2026-12-21', '14:00'), visitorCompany: '株式会社ベータ商事', visitorName: '山田 太郎', visitorReading: 'やまだ たろう' });
  assert.ok(!('error' in v));
  const found = await s.kiosk.findVisit('t1', device, { company: 'ベータ商事', name: 'ヤマダ', host: 'さとう' });
  assert.ok('status' in found && found.status === 'found');
  assert.equal(found.host, '佐藤');
  assert.equal((await s.kiosk.findVisit('t1', device, { name: '田中' }) as { status: string }).status, 'none');
  const byCode = await s.kiosk.findVisit('t1', device, { code: v.visit.code });
  assert.ok('status' in byCode && byCode.status === 'found');

  assert.equal((await s.kiosk.findPerson('t1', { name: '鈴木' })).status, 'found');
  assert.deepEqual(await s.kiosk.findPerson('t1', { name: '佐藤' }), { status: 'many', ask: '部署を伺ってください' });
  const sales = await s.kiosk.findPerson('t1', { name: 'さとう', department: '営業' });
  assert.ok(sales.status === 'found' && sales.person_ref === 'u1' && sales.label === '佐藤');
  assert.equal((await s.kiosk.findPerson('t1', { name: '佐藤', department: '経理' })).status, 'unclear', '部署でも決まらなければ全員に知らせない');
  assert.equal((await s.kiosk.findPerson('t1', { name: '鈴木', department: '開発' })).status, 'found', 'グループの名前でも絞る');
  assert.equal((await s.kiosk.findPerson('t1', { name: '高橋' })).status, 'none');

  const walk = await s.kiosk.notify('t1', device, { company: 'ガンマ', name: '田中', purpose: 'noAppointment' });
  assert.ok('checkinId' in walk && walk.escalated, '相手が分からなければ代わりの人へ');
  const other = (await s.reception.addVisit(u1, { startAt: at('2026-12-22', '10:00'), visitorCompany: 'デルタ' }));
  assert.ok(!('error' in other));
  const wrongDay = await s.kiosk.notify('t1', device, { visitRef: other.visit.id });
  assert.ok('checkinId' in wrongDay);
  assert.equal((await s.store.getCheckin('t1', wrongDay.checkinId))!.visitId, null, '今日でない予定は指せない');
});

test('受付係に渡すもの: 会社の公開の項目・社外向けに承認した案内・その時の様子。お客様が前にも来たかと所在地の都道府県', async () => {
  const s = setup({
    extra: {
      momentOf: async () => receptionMoment(NOW, { area: '東京地方', text: '雨', rain: 80 }, DEFAULT_TENANT_SETTINGS.company),
      approvedOf: async () => 'よくある質問:\nQ: 駐車場はありますか\nA: ございません',
      addressOf: async () => '〒530-0001 大阪府大阪市北区梅田1-1',
    },
  });
  const { device } = await register(s);
  const b = await s.kiosk.briefing('t1');
  assert.ok(b.company.includes('所在地: 東京都千代田区千代田1-1'));
  assert.ok(b.company.some((x) => x.startsWith('営業する曜日: 月・火・水・木・金')));
  assert.match(b.moment, /東京地方の今日の天気: 雨/);
  assert.match(b.approved, /駐車場/);
  assert.equal(JSON.stringify(b).includes('佐藤'), false, '社内の人の名前は入れない');

  // 前の日に約束なしで来た方が、今日は約束をして来た
  s.setClock(new Date('2026-12-18T01:00:00Z'));
  assert.ok('checkinId' in await s.kiosk.notify('t1', device, { company: 'ベータ商事', name: '山田 太郎', purpose: 'noAppointment' }));
  s.setClock(NOW);
  await s.reception.addVisit(u1, { startAt: at('2026-12-21', '14:00'), visitorCompany: '株式会社ベータ商事', visitorName: '山田 太郎', visitorEmail: 'yamada@beta.example.jp' });
  const found = await s.kiosk.findVisit('t1', device, { company: 'ベータ商事', name: '山田', host: '佐藤' });
  assert.ok('status' in found && found.status === 'found');
  assert.equal(found.about, '以前にもお越しの方。お客様の会社の所在地（名刺から）: 大阪府（当社は東京都）');
  await s.reception.addVisit(u1, { startAt: at('2026-12-21', '15:00'), visitorCompany: 'ガンマ', visitorName: '高橋 一' });
  const first = await s.kiosk.findVisit('t1', device, { name: '高橋' });
  assert.ok('status' in first && first.status === 'found' && first.about.startsWith('記録の上では初めてのご来訪'));
});

test('名前の比べ方: 敬称・会社の種類・空白・カタカナとひらがなの違いを除く', () => {
  assert.ok(receptionNameMatches('やまださん', '山田 太郎', 'ヤマダ タロウ'));
  assert.ok(receptionNameMatches('ベータ商事', '株式会社ベータ商事'));
  assert.ok(!receptionNameMatches('山', '山田 太郎'));
  assert.ok(!receptionNameMatches('田中', '山田 太郎', 'ヤマダ'));
});

test('会話を残す: 知らせた受付に付ける。知らせる前に終わったら「途中で終わった」で 1 件。何も話さなければ残さない。30 日で消す', async () => {
  const s = setup();
  const { device } = await register(s);
  await s.kiosk.saveTranscript('t1', device, null, [{ who: 'receptionist', text: 'いらっしゃいませ' }]);
  assert.equal((await s.store.listCheckins('t1', {})).length, 0, '人が通り過ぎただけ');
  await s.kiosk.saveTranscript('t1', device, null, [{ who: 'receptionist', text: 'いらっしゃいませ' }, { who: 'visitor', text: 'えっと' }]);
  const abandoned = await s.store.listCheckins('t1', {});
  assert.deepEqual(abandoned.map((c) => c.outcome), ['abandoned']);
  const n = await s.kiosk.notify('t1', device, { company: 'ガンマ', name: '田中' });
  assert.ok('checkinId' in n);
  await s.kiosk.saveTranscript('t1', device, n.checkinId, [{ who: 'visitor', text: 'ガンマの田中です' }]);
  assert.deepEqual((await s.store.getCheckin('t1', n.checkinId))!.transcript, [{ who: 'visitor', text: 'ガンマの田中です' }]);
  s.setClock(new Date(NOW.getTime() + 31 * 86_400_000));
  await s.reception.purge('t1');
  assert.equal((await s.store.getCheckin('t1', n.checkinId))!.transcript, null, '30 日を過ぎたら文を消す');
});

test('1 日の声の受付: 会社の上限を超えたら使わない。0 なら声の受付を使わない', async () => {
  const s = setup();
  s.setSettings((x) => ({ ...x, reception: { ...x.reception, dailyVoiceLimit: 2 } }));
  assert.equal(await s.devices.takeVoice('t1'), true);
  assert.equal(await s.devices.takeVoice('t1'), true);
  assert.equal(await s.devices.takeVoice('t1'), false);
  s.setClock(new Date(NOW.getTime() + 86_400_000));
  assert.equal(await s.devices.takeVoice('t1'), true, '次の日は戻る');
  s.setSettings((x) => ({ ...x, reception: { ...x.reception, dailyVoiceLimit: 0 } }));
  assert.equal(await s.devices.takeVoice('t1'), false);
});

// 本物の PostgreSQL の置き場
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const dbReady = await (async () => {
  const c = new pg.Client({ connectionString: APP, connectionTimeoutMillis: 1500 });
  try {
    await c.connect();
    await c.query(`select set_config('app.tenant_id', 't-alpha', false)`);
    await c.query('select 1 from reception_devices limit 1');
    return true;
  } catch { return false; } finally { await c.end().catch(() => undefined); }
})();

test('置き場（PostgreSQL）: 端末・番号・時間帯の印・声の回数を読み書きし、ほかの会社からは見えない', { skip: dbReady ? false : '開発のデータベース（移行 240 まで）が動いていません' }, async () => {
  const store = new PostgresDeviceStore(APP);
  const tenant = 't-alpha';
  const tag = `test-rdev-${Date.now()}`;
  const day = '2030-01-07';
  try {
    await store.createPairing(tenant, { id: `${tag}-p`, code: '123456', secretHash: `${tag}-s`, expiresAt: '2030-01-07T05:10:00.000Z' });
    assert.equal((await store.findPairingByCode(tenant, '123456', new Date('2030-01-07T05:00:00Z')))?.id, `${tag}-p`);
    assert.equal(await store.findPairingByCode('t-beta', '123456', new Date('2030-01-07T05:00:00Z')), null);
    await store.createDevice(tenant, { id: `${tag}-d`, name: `${tag}`.slice(-20) }, 'u-a-admin');
    await store.setPairingDevice(tenant, `${tag}-p`, `${tag}-d`);
    assert.equal((await store.findPairingBySecret(tenant, `${tag}-s`))?.deviceId, `${tag}-d`);
    await store.setDeviceKey(tenant, `${tag}-d`, `${tag}-k`);
    assert.equal((await store.deviceByKey(tenant, `${tag}-k`))?.id, `${tag}-d`);
    assert.equal(await store.deviceByKey('t-beta', `${tag}-k`), null, 'ほかの会社からは見えない');
    await store.touchDevice(tenant, `${tag}-d`, new Date('2030-01-07T05:00:00Z'));
    assert.equal((await store.getDevice(tenant, `${tag}-d`))?.lastSeenAt, '2030-01-07T05:00:00.000Z');
    await store.touchDevice(tenant, `${tag}-d`, new Date('2030-01-07T05:00:00Z'), 'slow');
    assert.equal((await store.getDevice(tenant, `${tag}-d`))?.drawingIssue, 'slow');
    await store.markPresence(tenant, `${tag}-d`, day, 3);
    await store.markPresence(tenant, `${tag}-d`, day, 40);
    assert.deepEqual(await store.listPresence(tenant, `${tag}-d`, day), [{ day, slots: (1n << 3n) | (1n << 40n) }]);
    assert.equal(await store.takeVoice(tenant, '2030-01-07', 1), true);
    assert.equal(await store.takeVoice(tenant, '2030-01-07', 1), false, '上限を超えたら数えない');
    assert.equal(await store.removeDevice(tenant, `${tag}-d`), true);
    assert.equal(await store.deviceByKey(tenant, `${tag}-k`), null);
  } finally {
    const c = new pg.Client({ connectionString: APP });
    await c.connect();
    await c.query('begin');
    await c.query(`select set_config('app.tenant_id', $1, true)`, [tenant]);
    await c.query('delete from reception_pairings where tenant_id = $1 and id like $2', [tenant, `${tag}%`]);
    await c.query('delete from reception_device_presence where tenant_id = $1 and device_id like $2', [tenant, `${tag}%`]);
    await c.query('delete from reception_devices where tenant_id = $1 and id like $2', [tenant, `${tag}%`]);
    await c.query(`delete from reception_voice_days where tenant_id = $1 and day = '2030-01-07'`, [tenant]);
    await c.query('commit');
    await c.end();
    await store.close();
  }
});
