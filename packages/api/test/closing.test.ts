/**
 * @file 会社の解約とデータの書き出しの口の確かめ。だれが何をできるかと、解約済みの会社で通す道を見る。
 *
 * @see 仕様書 第23.3.3節
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { ClosingError, proxyAllowed, silentLogger } from '@m2office/core';
import type { AppDeps } from '../src/context.js';
import { allowedWhileCancelled, allowedWhileSuspended, type AppEnv } from '../src/middleware/tenant.js';
import { closingRoute } from '../src/routes/closing.js';

/** 口と、呼ばれたことの記録。 */
function setup(opts: { role?: 'admin' | 'member'; status?: string; tenant?: string; deployment?: 'cloud' | 'onsite'; body?: () => AsyncGenerator<Uint8Array> } = {}) {
  const calls: string[] = [];
  const deps = {
    log: silentLogger, ai: { deployment: () => opts.deployment ?? 'cloud' },
    repo: { findUserById: async () => ({ displayName: '管理 花子' }) },
    closing: {
      store: {
        get: async () => ({ cancelledAt: '2026-12-27T00:00:00.000Z', purgeAt: '2027-03-27T00:00:00.000Z', cancelledBy: 'u', reason: '移るため' }),
        cancel: async (_t: string, _u: string, reason: string) => { calls.push(`cancel:${reason}`); return '2027-03-27T00:00:00.000Z'; },
        uncancel: async () => { if (opts.status !== 'cancelled') throw new ClosingError('会社の状態が変わったため'); calls.push('uncancel'); return 'active'; },
      },
      parts: async () => [],
      export: async () => ({ name: 'M2Office_a.zip', body: (opts.body ?? (async function* () { yield Buffer.from('zip'); }))() }),
    },
  } as unknown as AppDeps;
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('ctx', { tenant: { id: opts.tenant ?? 't-a', subdomain: 'a', name: '見本 商事', status: opts.status ?? 'active' }, user: { id: 'u', displayName: '管理 花子', roles: [opts.role ?? 'admin'] } } as never);
    c.set('auth', { method: 'session', csrfToken: 'x' } as never);
    await next();
  });
  app.route('/', closingRoute(deps));
  const post = (path: string, body: object = {}) => app.request(path, { method: 'POST', body: JSON.stringify(body) });
  return { app, post, calls };
}

test('解約済み: 通すのは、ログインと、書き出し・解約の取りやめだけ', () => {
  for (const p of ['/v1/closing', '/v1/closing/export', '/v1/closing/uncancel', '/v1/auth/providers', '/v1/auth/exchange', '/v1/auth/google/start']) assert.ok(allowedWhileCancelled(p), p);
  for (const p of ['/v1/me', '/v1/closings', '/v1/files/f/content', '/v1/secretary', '/v1/auth/proxy-exchange', '/v1/admin/settings']) assert.ok(!allowedWhileCancelled(p), p);
  assert.ok(allowedWhileSuspended('POST', '/v1/closing/cancel') && !allowedWhileSuspended('POST', '/v1/closing/uncancel'));
});

test('運営の代理の閲覧では、書き出しも解約もできない', () => {
  for (const scope of ['admin', 'runs'] as const) for (const p of ['/v1/closing', '/v1/closing/export']) assert.equal(proxyAllowed(scope, 'GET', p), false);
});

test('解約: 管理者が、会社の名前を正しく打ったときだけ。全角と半角の空白の違いは見逃す', async () => {
  const member = setup({ role: 'member' });
  assert.equal((await member.post('/cancel', { name: '見本 商事' })).status, 403);
  const admin = setup();
  assert.equal((await admin.post('/cancel', { name: '見本' })).status, 400);
  assert.equal((await admin.post('/cancel', {})).status, 400);
  assert.deepEqual(admin.calls, []);
  assert.equal((await admin.post('/cancel', { name: ' 見本　商事', reason: ' 移る ' })).status, 200);
  assert.deepEqual(admin.calls, ['cancel:移る']);
});

test('解約: ローカルの形と体験版には無い', async () => {
  assert.equal((await setup({ deployment: 'onsite' }).post('/cancel', { name: '見本 商事' })).status, 404);
  assert.equal(((await (await setup({ deployment: 'onsite' }).app.request('/')).json()) as { canCancel: boolean }).canCancel, false);
  assert.equal((await setup({ tenant: 'd-1' }).app.request('/export')).status, 404);
});

test('解約の取りやめ: 管理者だけ。状態が変わっていたら断る', async () => {
  assert.equal((await setup({ role: 'member', status: 'cancelled' }).post('/uncancel')).status, 403);
  assert.equal((await setup({ status: 'cancelled' }).post('/uncancel')).status, 200);
  assert.equal((await setup().post('/uncancel')).status, 409);
});

test('解約のわけは、管理者にだけ見せる', async () => {
  const reason = async (role: 'admin' | 'member') => ((await (await setup({ role, status: 'cancelled' }).app.request('/')).json()) as { closing: { reason?: string } }).closing.reason;
  assert.equal(await reason('admin'), '移るため');
  assert.equal(await reason('member'), undefined);
});

test('書き出し: 同じ人は 1 つずつ。終わるか、途中でやめれば、また始められる', async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const s = setup({ body: async function* () { yield Buffer.from('a'); await gate; yield Buffer.from('b'); } });
  const first = await s.app.request('/export');
  assert.equal(first.headers.get('content-type'), 'application/zip');
  const reader = first.body!.getReader();
  await reader.read();
  assert.equal((await s.app.request('/export')).status, 429);
  release();
  while (!(await reader.read()).done) { /* 最後まで読む */ }
  const second = await s.app.request('/export');
  assert.equal(second.status, 200);
  await second.body!.cancel();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await s.app.request('/export')).status, 200, 'やめた後も始められる');
});
