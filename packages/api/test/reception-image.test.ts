/**
 * @file 会社が用意した受付係の絵（仕様書 第56.31.2節）の口の確かめ。担当だけが、権利と同意の印を付けて PNG か JPEG を登録できること、
 * 替えたら前の絵を消すこと、端末には鍵が無いと渡さず、絵が消えていれば既定の人物に戻ることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { MemoryReceptionStore, ReceptionService, SecretBox } from '@m2office/core';
import { DEFAULT_TENANT_SETTINGS, type ReceptionKioskState, type TenantSettings } from '@m2office/shared';
import type { AppDeps } from '../src/context.js';
import { receptionRoute } from '../src/routes/reception.js';
import { receptionKioskRoute } from '../src/routes/reception-kiosk.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

/** 会社 1 つ分の受付の口（`as` は、boss＝管理者か u1＝従業員）と、端末の口。 */
function setup() {
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, reception: { ...DEFAULT_TENANT_SETTINGS.reception, enabled: true } };
  const files = new Map<string, { meta: Record<string, unknown>; bytes: Uint8Array }>();
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  const users = [{ id: 'boss', displayName: '管理者', roles: ['admin'], status: 'active' }, { id: 'u1', displayName: '従業員', roles: ['member'], status: 'active' }];
  const store = {
    put: async (_t: string, id: string, bytes: Uint8Array) => { files.set(id, { meta: {}, bytes }); },
    get: async (t: string, id: string) => (t === 't1' ? files.get(id)?.bytes ?? null : null),
    remove: async (_t: string, id: string) => { files.delete(id); },
  };
  const repo = {
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, listUserGroupIds: async () => [],
    createFile: async (m: { id: string }) => { files.get(m.id)!.meta = m; },
    getFile: async (_t: string, id: string) => files.get(id)?.meta ?? null,
    deleteFile: async () => undefined,
    appendAudit: async (e: { action: string; detail: Record<string, unknown> }) => { audits.push(e); },
  };
  const deps = {
    repo, files: store, ai: { voiceFor: async () => ({}) }, companyDesign: { current: async () => null },
    reception: new ReceptionService({ store: new MemoryReceptionStore(), repo, box: new SecretBox('テスト') } as never),
    receptionKiosk: { kiosk: {}, devices: { enabled: async () => true, byKey: async (_t: string, key: string | null) => (key === 'ok' ? { name: '入口' } : null), effectiveRole: async () => 'visitor' } },
  } as unknown as AppDeps;
  const desk = (as: string) => {
    const a = new Hono<{ Variables: { ctx: unknown } }>();
    a.use('*', async (c, next) => { c.set('ctx', { tenant: { id: 't1' }, user: { id: as } }); await next(); });
    a.route('/v1/reception', receptionRoute(deps) as never);
    return a;
  };
  const kiosk = new Hono<{ Variables: { tenant: unknown } }>();
  kiosk.use('*', async (c, next) => { c.set('tenant', { id: 't1', name: '見本' }); await next(); });
  kiosk.route('/', receptionKioskRoute(deps) as never);
  const put = (as: string, bytes: Uint8Array, q = '?confirmed=1') => desk(as).request(`/v1/reception/image${q}`, { method: 'PUT', body: Buffer.from(bytes) });
  return {
    desk, put, files, audits, reception: () => settings.reception,
    fromKiosk: (path: string, key = 'ok') => kiosk.request(path, { headers: { authorization: `Bearer ${key}` } }),
    state: async () => (await (await kiosk.request('/state', { headers: { authorization: 'Bearer ok' } })).json()) as ReceptionKioskState,
  };
}

test('登録: 担当だけが、権利と同意の印を付けて、PNG か JPEG を登録できる。登録するとすぐ受付係になる', async () => {
  const s = setup();
  assert.equal((await s.put('u1', PNG)).status, 403);
  assert.equal((await s.put('boss', PNG, '')).status, 400);
  assert.equal((await s.put('boss', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status, 415);
  assert.equal(s.files.size, 0, '断ったものは残さない');
  assert.equal((await s.put('boss', PNG)).status, 200);
  assert.deepEqual([s.reception().persona, s.reception().imageFileId], ['image', [...s.files.keys()][0]]);
  assert.deepEqual([s.audits.at(-1)!.action, s.audits.at(-1)!.detail['rightsConfirmed']], ['reception.image', true]);
  const seen = await s.desk('u1').request('/v1/reception/image');
  assert.deepEqual([seen.status, seen.headers.get('content-type'), seen.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
});

test('替えると前の絵を消し、削除すると既定の人物に戻る。絵の無い会社では、設定で「会社の絵」を選べない', async () => {
  const s = setup();
  const choose = (persona: string) => s.desk('boss').request('/v1/reception/settings', { method: 'PUT', body: JSON.stringify({ persona }), headers: { 'content-type': 'application/json' } });
  assert.equal((await choose('image')).status, 400);
  await s.put('boss', PNG);
  const first = s.reception().imageFileId!;
  assert.equal((await s.put('boss', JPEG)).status, 200);
  assert.deepEqual([s.files.has(first), s.files.size], [false, 1]);
  assert.equal((await choose('photo2')).status, 200);
  assert.ok(s.reception().imageFileId, 'ほかの人物を選んでも、絵は残す');
  assert.equal((await choose('image')).status, 200);
  assert.equal((await s.desk('u1').request('/v1/reception/image', { method: 'DELETE' })).status, 403);
  assert.equal((await s.desk('boss').request('/v1/reception/image', { method: 'DELETE' })).status, 200);
  assert.deepEqual([s.reception().persona, s.reception().imageFileId, s.files.size], ['vrm1', null, 0]);
});

test('端末: 絵は端末の鍵が要り、印は替えると変わる。絵が消えていれば既定の人物を出す', async () => {
  const s = setup();
  assert.deepEqual([(await s.state()).persona, (await s.state()).image, (await s.fromKiosk('/persona-image')).status], ['vrm1', null, 404]);
  await s.put('boss', PNG);
  const mark = (await s.state()).image;
  assert.ok(mark && !mark.includes(s.reception().imageFileId!));
  assert.equal((await s.state()).persona, 'image');
  assert.equal((await s.fromKiosk('/persona-image')).headers.get('content-type'), 'image/png');
  assert.equal((await s.fromKiosk('/persona-image', 'wrong')).status, 401);
  await s.put('boss', JPEG);
  assert.notEqual((await s.state()).image, mark);
  s.files.clear();
  assert.deepEqual([(await s.state()).persona, (await s.state()).image], ['vrm1', null]);
});
