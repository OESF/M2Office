/**
 * @file 書き出しの API の単体テスト（仕様書 第52.12節）。選べる形・ドライブへの書き出し・社外に届く置き場の 409・ダウンロードのファイル名。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { DEFAULT_TENANT_SETTINGS } from '@m2office/shared';
import { InMemoryReportExportStore, MockWorkspaceConnector, ReportExportService, type ExportContent, type Repository } from '@m2office/core';
import { exportsRoute } from '../src/routes/exports.js';
import type { AppDeps } from '../src/context.js';
import type { AppEnv } from '../src/middleware/tenant.js';

function app() {
  const repo = {
    findTenantById: async () => ({ id: 't1', workspaceDomain: 'alpha.example', subdomain: 'alpha' }),
    findUserById: async () => ({ id: 'u1', email: 'u1@alpha.example', roles: ['member'] }),
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS,
    getGoogleConnection: async () => null,
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const connector = new MockWorkspaceConnector();
  const doc: ExportContent = { kind: 'doc', title: 'Web の月の便り（2026 年 11 月）', body: '## 要約\n\n来た人が増えました。', ai: true, feature: 'Webの分析', path: '/web-review' };
  const service = new ReportExportService({
    repo, connector, store: new InMemoryReportExportStore(),
    resolve: async (_who, s) => (s.kind === 'web-review' && s.id === '2026-11' ? doc : { error: '報告が見つかりません', status: 404 }),
  });
  const deps = { reportExports: { service, catalog: async () => [] }, connector, repo } as unknown as AppDeps;
  const a = new Hono<AppEnv>();
  a.use('*', async (c, next) => {
    c.set('ctx', { tenant: { id: 't1' }, user: { id: 'u1', roles: ['member'] } } as never);
    await next();
  });
  a.route('/v1/exports', exportsRoute(deps));
  return { a, connector };
}

const post = (a: Hono<AppEnv>, body: unknown) => a.request('/v1/exports', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

test('選べる形と前回の選び方を返し、見られない報告は 404', async () => {
  const { a } = app();
  const ok = await a.request('/v1/exports/options?kind=web-review&id=2026-11');
  assert.equal(ok.status, 200);
  const body = await ok.json() as { formats: string[]; canUseDrive: boolean };
  assert.deepEqual(body.formats, ['gdoc', 'pdf', 'docx']);
  assert.equal(body.canUseDrive, true);
  assert.equal((await a.request('/v1/exports/options?kind=web-review&id=2026-10')).status, 404);
  assert.equal((await a.request('/v1/exports/options?kind=nope&id=x')).status, 400);
});

test('ドライブに書き出すとファイルの名前を返し、ダウンロードはファイルを返す', async () => {
  const { a } = app();
  const r = await post(a, { source: { kind: 'web-review', id: '2026-11' }, format: 'gdoc', destination: { kind: 'default' } });
  assert.equal(r.status, 200);
  const j = await r.json() as { name: string; folderName: string };
  assert.equal(j.folderName, 'Webの分析');
  const d = await post(a, { source: { kind: 'web-review', id: '2026-11' }, format: 'docx', destination: { kind: 'download' } });
  assert.equal(d.status, 200);
  assert.match(d.headers.get('content-type') ?? '', /wordprocessingml/);
  assert.match(d.headers.get('content-disposition') ?? '', /filename\*=UTF-8''.*\.docx/);
});

test('社外に届く置き場は 409 と誰が見られるかを返し、確かめた後だけ置く', async () => {
  const { a, connector } = app();
  const p = { tenantId: 't1', userId: 'u1' };
  const folder = await connector.drive.createFolder(p, { name: '共有の棚', parentId: null });
  connector.setDrivePermissions(folder.id, [{ type: 'domain', email: null, domain: 'partner.example', role: 'reader' }]);
  const req = { source: { kind: 'web-review', id: '2026-11' }, format: 'gdoc', destination: { kind: 'folder', folderId: folder.id } };
  const held = await post(a, req);
  assert.equal(held.status, 409);
  assert.deepEqual((await held.json() as { external: { domains: string[] } }).external.domains, ['partner.example']);
  const done = await post(a, { ...req, confirmExternal: true });
  assert.equal(done.status, 200);
  assert.equal((await done.json() as { external: boolean }).external, true);
});

test('壊れた頼みは 400', async () => {
  const { a } = app();
  assert.equal((await post(a, { format: 'gdoc' })).status, 400);
  assert.equal((await post(a, { source: { kind: 'web-review', id: '2026-11' }, format: 'xlsx', destination: { kind: 'default' } })).status, 400);
});
