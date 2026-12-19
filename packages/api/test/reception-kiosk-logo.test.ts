/**
 * @file 受付の端末に出す会社の名前とロゴ（仕様書 第56.10節）の確かめ。正式名称を先に出すこと、ロゴは端末の鍵が無ければ読めないこと、
 * PNG・JPEG でないファイルをロゴとして出さないこと。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { DEFAULT_TENANT_SETTINGS, type ReceptionKioskState, type TenantSettings } from '@m2office/shared';
import type { AppDeps } from '../src/context.js';
import { receptionKioskRoute } from '../src/routes/reception-kiosk.js';

/** 会社情報とロゴのファイルの種類だけを決めた、受付の端末の口。 */
function kioskApp(company: Partial<TenantSettings['company']>, kind: string | null) {
  const deps = {
    receptionKiosk: {
      devices: {
        enabled: async () => true,
        byKey: async (_t: string, key: string | null) => (key === 'ok' ? { name: '入口' } : null),
        effectiveRole: async () => 'visitor',
      },
      kiosk: {},
    },
    repo: {
      getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, ...company } }),
      getFile: async (tenantId: string) => (kind && tenantId === 't1' ? { kind } : null),
    },
    files: { get: async () => new Uint8Array([1, 2, 3]) },
    companyDesign: { current: async () => null },
    ai: { llmFor: async () => { throw new Error('推論は使わない'); } },
  } as unknown as AppDeps;
  const app = new Hono<{ Variables: { tenant: { id: string; name: string } } }>();
  app.use('*', async (c, next) => { c.set('tenant', { id: 't1', name: '登録の名前' }); await next(); });
  app.route('/', receptionKioskRoute(deps) as never);
  const get = (path: string, key = 'ok') => app.request(path, { headers: { authorization: `Bearer ${key}` } });
  return { get, state: async () => (await (await get('/state')).json()) as ReceptionKioskState };
}

test('会社の名前は正式名称を先に、無ければ略称、それも無ければ登録の名前を出す', async () => {
  assert.equal((await kioskApp({ legalName: '株式会社アルファ商事', shortName: 'アルファ' }, null).state()).companyName, '株式会社アルファ商事');
  assert.equal((await kioskApp({ legalName: '', shortName: 'アルファ' }, null).state()).companyName, 'アルファ');
  assert.equal((await kioskApp({ legalName: '', shortName: '' }, null).state()).companyName, '登録の名前');
});

test('ロゴ: 印はファイルを替えると変わり、ファイルの ID は出さない。端末の鍵が無ければ読めない', async () => {
  const a = kioskApp({ logoFileId: 'file-1' }, 'png');
  const mark = (await a.state()).logo;
  assert.ok(mark && !mark.includes('file-1'));
  assert.notEqual((await kioskApp({ logoFileId: 'file-2' }, 'png').state()).logo, mark);
  const ok = await a.get('/logo');
  assert.deepEqual([ok.status, ok.headers.get('content-type'), ok.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
  assert.equal((await a.get('/logo', 'wrong')).status, 401);
});

test('ロゴが無い会社と、PNG・JPEG でないファイルは、印が null でロゴは 404', async () => {
  for (const app of [kioskApp({ logoFileId: null }, null), kioskApp({ logoFileId: 'file-1' }, 'pdf')]) {
    assert.equal((await app.state()).logo, null);
    assert.equal((await app.get('/logo')).status, 404);
  }
});
