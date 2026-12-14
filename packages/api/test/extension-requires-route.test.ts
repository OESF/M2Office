/**
 * @file 拡張機能の API が、要るもの（内蔵の業務と会社の接続）の足りない拡張機能の導入とスイッチを断ることの確かめ（仕様書 第54.4.6節）。
 *
 * 会社から見た拡張機能の一覧と置き場は見本の口にし、管理者の要求として API を呼ぶ。
 * 足りなければ 409 と足りないものを返して記録を残さないこと、そろっていれば入り、切るのは足りなくてもできることを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import type { ExtensionEntry } from '@m2office/core';
import { extensionsRoute } from '../src/routes/extensions.js';
import type { AppEnv } from '../src/middleware/tenant.js';

/** 自社専用の拡張機能 1 つ分の、会社から見た姿。 */
function entry(id: string, o: { installed: boolean; enabled?: boolean; unmet: string[] }): ExtensionEntry {
  return {
    pkg: { manifest: { id, name: id, version: '1.0.0', permissions: { tools: ['memo.add'], max_risk_level: 'write-internal' } }, agents: [], connectors: [] } as never,
    origin: 'private',
    installed: o.installed
      ? { tenantId: 't1', extensionId: id, version: '1.0.0', consentedPermissions: { tools: ['memo.add'], max_risk_level: 'write-internal' }, installedBy: 'u-admin', installedAt: '', enabled: o.enabled ?? false } as never
      : null,
    needsReconsent: false,
    active: false,
    unmet: o.unmet,
  };
}

/** 管理者として拡張機能の API を呼べるようにする。 */
function appWith(entries: ExtensionEntry[]) {
  const enabledCalls: string[] = [];
  const audits: string[] = [];
  const deps = {
    tenantView: async () => ({ entries }),
    repo: {
      setExtensionEnabled: async (_t: string, id: string, on: boolean) => { enabledCalls.push(`${id}:${on}`); return true; },
      appendAudit: async (a: { action: string }) => { audits.push(a.action); },
    },
  };
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('ctx', {
      tenant: { id: 't1' }, user: { id: 'u-admin', tenantId: 't1', email: 'a@x.example', displayName: '管理者', roles: ['admin'], status: 'active' },
    } as never);
    await next();
  });
  app.route('/', extensionsRoute(deps as never));
  return { app, enabledCalls, audits };
}

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('要るものが足りない拡張機能は、同意しても導入できず、足りないものを返す', async () => {
  const { app, enabledCalls, audits } = appWith([entry('skill.site-note', { installed: false, unmet: ['サイトの更新（拡張機能）', 'WordPress（更新サイト）の接続'] })]);
  const res = await app.request('/skill.site-note/install', json({ consent: true }));
  assert.equal(res.status, 409);
  const body = await res.json() as { error: string; unmet: string[] };
  assert.deepEqual(body.unmet, ['サイトの更新（拡張機能）', 'WordPress（更新サイト）の接続']);
  assert.match(body.error, /サイトの更新（拡張機能）・WordPress/);
  assert.deepEqual(enabledCalls, []);
  assert.deepEqual(audits, []);
});

test('足りない拡張機能のスイッチは入れられないが、切ることはできる。そろえば入る', async () => {
  const lacking = appWith([entry('skill.site-note', { installed: true, enabled: true, unmet: ['サイトの更新（拡張機能）'] })]);
  const on = await lacking.app.request('/skill.site-note/enabled', { ...json({ enabled: true }), method: 'PUT' });
  assert.equal(on.status, 409);
  assert.deepEqual((await on.json() as { unmet: string[] }).unmet, ['サイトの更新（拡張機能）']);
  assert.deepEqual(lacking.enabledCalls, []);

  const off = await lacking.app.request('/skill.site-note/enabled', { ...json({ enabled: false }), method: 'PUT' });
  assert.equal(off.status, 200);
  assert.deepEqual(lacking.enabledCalls, ['skill.site-note:false']);
  assert.deepEqual(lacking.audits, ['extension.disable']);

  const ready = appWith([entry('skill.site-note', { installed: true, enabled: false, unmet: [] })]);
  const res = await ready.app.request('/skill.site-note/enabled', { ...json({ enabled: true }), method: 'PUT' });
  assert.equal(res.status, 200);
  assert.deepEqual(ready.enabledCalls, ['skill.site-note:true']);
  assert.deepEqual(ready.audits, ['extension.enable']);
});
