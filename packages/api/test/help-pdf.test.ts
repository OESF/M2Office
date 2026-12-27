/**
 * @file マニュアルの「PDF で読む」の受け口の単体テスト（仕様書 第6.10.7.3節）。章を読める人だけが開けることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { DEFAULT_TENANT_SETTINGS } from '@m2office/shared';
import type { AppDeps } from '../src/context.js';
import type { AppEnv } from '../src/middleware/tenant.js';
import { helpRoute } from '../src/routes/help.js';

/** 人事・給与だけの権限を切り替えられる、見せかけの会社。ほかの業務はどれも使えない。 */
function appFor(hr: boolean, roles: string[] = ['member']) {
  const closed = { access: async () => false, roles: async () => null };
  const known: Record<string, unknown> = {
    repo: { getTenantSettings: async () => DEFAULT_TENANT_SETTINGS },
    tenantView: async () => ({ entries: [], registry: {} }),
    agentsFor: async () => [],
    hr: { access: async () => hr, attendance: { selfEmployee: async () => ({ id: 'e1' }) } },
    helpManuals: [
      { id: 'hr-payroll', title: '人事・給与', extension: 'hr' },
      { id: 'hr-basis', title: '計算の根拠', extension: 'hr', under: 'hr-payroll', pdf: 'hr-payroll-basis.pdf' },
      { id: 'bad', title: '置き場の外', extension: 'hr', pdf: '../ops-manual/README.md' },
    ],
  };
  const deps = new Proxy(known, { get: (t, k) => t[k as string] ?? closed }) as unknown as AppDeps;
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => { c.set('ctx', { tenant: { id: 't-a' }, user: { id: 'u1', roles } } as never); await next(); });
  app.route('/', helpRoute(deps));
  return app;
}

test('計算の根拠の PDF: 人事・給与を使える人だけが開ける。管理者でも、使えなければ本があることも知らせない', async () => {
  const res = await appFor(true).request('/manuals/hr-basis/pdf');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.ok(res.headers.get('content-disposition')!.includes(encodeURIComponent('人事・給与の計算の根拠.pdf')));
  assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  // 自分の給与明細だけを見る人（給与・勤怠の本人）と、人事区画に入っていない管理者
  for (const roles of [['member'], ['admin']]) {
    const no = await appFor(false, roles).request('/manuals/hr-basis/pdf');
    assert.equal(no.status, 404, roles.join());
    assert.deepEqual(await no.json(), await (await appFor(false, roles).request('/manuals/none/pdf')).json(), '無い本と同じ答え');
  }
});

test('PDF の無いマニュアルと、置き場の外を指すものは 404', async () => {
  for (const id of ['hr-payroll', 'bad', '..%2Fhr-basis']) assert.equal((await appFor(true).request(`/manuals/${id}/pdf`)).status, 404, id);
});
