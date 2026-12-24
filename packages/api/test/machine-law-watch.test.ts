/**
 * @file 「サーバー」の制度の見回りの口（仕様書 第59.13節）の確かめ。ローカルの形だけで使え、入り切りを監査ログに残す。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { MemoryLawBulletinStore, MemoryLawWatchStore } from '@m2office/core';
import type { OnsiteLawWatchView } from '@m2office/shared';
import type { AppDeps } from '../src/context.js';
import type { AppEnv } from '../src/middleware/tenant.js';
import { machineRoute } from '../src/routes/machine.js';

test('制度の見回り: 初めは切。入れる・切ると残り、監査ログに載る。クラウドの形では使えない', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'm2o-machine-'));
  const before = process.env['M2O_MACHINE_DIR'];
  process.env['M2O_MACHINE_DIR'] = dir;
  t.after(async () => { if (before === undefined) delete process.env['M2O_MACHINE_DIR']; else process.env['M2O_MACHINE_DIR'] = before; await rm(dir, { recursive: true, force: true }); });
  const state = { deployment: 'onsite' };
  const audits: string[] = [];
  const deps = {
    ai: { deployment: () => state.deployment }, onsiteLaw: { store: new MemoryLawWatchStore(), bulletins: new MemoryLawBulletinStore() },
    repo: { appendAudit: async (a: { action: string }) => { audits.push(a.action); } },
  } as unknown as AppDeps;
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => { c.set('ctx', { tenant: { id: 't' }, user: { id: 'u' } } as never); await next(); });
  app.route('/machine', machineRoute(deps));
  const view = async () => (await app.request('/machine/law-watch')).json() as Promise<OnsiteLawWatchView>;
  const put = async (body: unknown) => (await app.request('/machine/law-watch', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
  assert.deepEqual(await view(), { on: false, lastRun: null, trouble: [], left: [] });
  assert.equal(await put({ on: 'yes' }), 400);
  assert.equal(await put({ on: true }), 200);
  assert.equal((await view()).on, true);
  assert.equal(await put({ on: false }), 200);
  assert.equal((await view()).on, false);
  assert.deepEqual(audits, ['machine.law_watch_on', 'machine.law_watch_off']);
  state.deployment = 'cloud';
  assert.deepEqual([(await app.request('/machine/law-watch')).status, await put({ on: true })], [404, 404]);
});
