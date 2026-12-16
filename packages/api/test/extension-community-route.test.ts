/**
 * @file コミュニティの並び（`GET /community`）が、導入まで済んだものだけを「導入済み」にすることの確かめ（仕様書 第54.7.2節）。
 *
 * 取り込んで同意の前のものは `pending`、削除したもの（会社から見えないもの）は取り込む前と同じに返す。
 * 目録と会社から見たクルーの一覧は見本の口にする。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import type { ExtensionEntry } from '@m2office/core';
import { extensionsRoute } from '../src/routes/extensions.js';
import type { AppEnv } from '../src/middleware/tenant.js';

/** コミュニティから取り込んだクルー 1 つ分の、会社から見た姿。 */
function fromCommunity(catalogId: string, version: string, installed: boolean): ExtensionEntry {
  const id = `${catalogId}`;
  return {
    pkg: { manifest: { id, name: id, version, permissions: { tools: [], max_risk_level: 'read' } }, agents: [], connectors: [] } as never,
    origin: 'private',
    installed: installed ? { tenantId: 't1', extensionId: id, version, enabled: true } as never : null,
    needsReconsent: false, active: installed, unmet: [],
    community: { kind: 'community', id: catalogId, version, commit: 'a'.repeat(40) } as never,
  };
}

function appWith(entries: ExtensionEntry[]) {
  const catalogEntry = (id: string) => ({ id, name: id, description: '', author: 'x', license: 'Apache-2.0', version: '1.1.0', path: `crews/${id}`, commit: 'a'.repeat(40) });
  const deps = {
    tenantView: async () => ({ entries }),
    communityCatalog: {
      enabled: true, url: 'https://github.com/acme/crews',
      catalog: async () => ({ ok: true, catalog: { entries: ['community.a', 'community.b', 'community.c', 'community.d'].map(catalogEntry), withdrawn: [] } }),
    },
  };
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('ctx', { tenant: { id: 't1' }, user: { id: 'u-admin', tenantId: 't1', roles: ['admin'], status: 'active' } } as never);
    await next();
  });
  app.route('/', extensionsRoute(deps as never));
  return app;
}

test('コミュニティの並び: 導入済み・取り込んで同意の前・新しい版・取り込んでいないものを分ける', async () => {
  const app = appWith([
    fromCommunity('community.a', '1.1.0', true),
    fromCommunity('community.b', '1.1.0', false),
    fromCommunity('community.c', '1.0.0', true),
  ]);
  const res = await app.request('/community');
  assert.equal(res.status, 200);
  const body = await res.json() as { items: { id: string; installed: string | null; pending: boolean; extensionId: string | null; newer: boolean }[] };
  const by = Object.fromEntries(body.items.map((x) => [x.id, { installed: x.installed, pending: x.pending, extensionId: x.extensionId, newer: x.newer }]));
  assert.deepEqual(by['community.a'], { installed: '1.1.0', pending: false, extensionId: 'community.a', newer: false });
  assert.deepEqual(by['community.b'], { installed: null, pending: true, extensionId: 'community.b', newer: false }, '取り込んだだけでは導入済みにしない');
  assert.deepEqual(by['community.c'], { installed: '1.0.0', pending: false, extensionId: 'community.c', newer: true });
  assert.deepEqual(by['community.d'], { installed: null, pending: false, extensionId: null, newer: false }, '削除したものは取り込む前と同じ');
});
