/**
 * @file 拡張機能の一覧の権限の説明が、クルー自身の表の道具を、入れる前と止まっているあいだも正しく示すことの確かめ（不変則 I-8、仕様書 第12.10.5節）。
 *
 * 表の道具は、クルーが入って動いているあいだしか道具の一覧に載らない。同意の画面（入れる前）と、
 * 会社の設定が空で止まっているクルーでも、「不明なツール」にせず、表の宣言から説明と危険度を出すことを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import type { ExtensionEntry } from '@m2office/core';
import { extensionsRoute } from '../src/routes/extensions.js';
import type { AppEnv } from '../src/middleware/tenant.js';

const ID = 'skill.team-3p';
const TOOLS = [`x.${ID}.updates.search`, `x.${ID}.updates.create`, 'chat.post'];

/** 表を 1 つ持つ、まだ入れていないクルー。 */
function entry(): ExtensionEntry {
  return {
    pkg: {
      manifest: { id: ID, name: 'チームの週報（3P）', version: '1.0.0', publisher: { name: '自社' }, permissions: { tools: TOOLS, max_risk_level: 'external-send' } },
      agents: [], connectors: [],
      tables: [{ key: 'updates', name: '週報', scope: 'shared', title: 'heading', fields: [{ key: 'heading', name: '見出し', type: 'text', required: true }] }],
    } as never,
    origin: 'private', installed: null, needsReconsent: false, active: false, unmet: ['会社の設定（チームの名前）'],
  };
}

/** 一覧の API を、見本の口で呼べるようにする。道具の一覧には表の道具が無い（動いていないため）。 */
function app() {
  const empty = { get: () => undefined };
  const deps = {
    tenantView: async () => ({ entries: [entry()], registry: empty, disabledTools: new Set<string>() }),
    registry: empty,
    repo: { getTenantSettings: async () => ({ access: { scopes: {} } }), listPrivateExtensions: async () => [] },
    cards: { bulk: { store: { countOptOuts: async () => 0 } } },
    columns: { service: { aiUsage: async () => null } },
    extensionUsage: { tidied: async () => new Map() },
    opsSide: { operatorProfile: async () => null },
    ai: { deployment: () => 'cloud' },
    hub: { templatePackages: () => [], iconNameOf: () => null },
  };
  const a = new Hono<AppEnv>();
  a.use('*', async (c, next) => {
    c.set('ctx', { tenant: { id: 't1' }, user: { id: 'u-admin', tenantId: 't1', email: 'a@x.example', displayName: '管理者', roles: ['admin'], status: 'active' } } as never);
    await next();
  });
  a.route('/', extensionsRoute(deps as never));
  return a;
}

test('入れる前・止まっているクルーでも、表の道具の説明と危険度を出す（「不明なツール」にしない）', async () => {
  const res = await app().request('/');
  assert.equal(res.status, 200);
  const body = await res.json() as { items: { id: string; permissions: { tools: { name: string; does: string; risk: string | null }[] } }[] };
  const tools = body.items.find((i) => i.id === ID)!.permissions.tools;
  const search = tools.find((t) => t.name === `x.${ID}.updates.search`)!;
  const create = tools.find((t) => t.name === `x.${ID}.updates.create`)!;
  assert.equal(search.risk, 'read');
  assert.match(search.does, /表「週報」を探します/);
  assert.equal(create.risk, 'write-internal');
  assert.match(create.does, /表「週報」に記録を足します/);
  assert.ok(!tools.some((t) => t.does === '（不明なツール）' && t.name.startsWith('x.')));
});
