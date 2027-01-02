/**
 * @file マスター管理画面の URL の単体テスト（仕様書 第23.8.2節）。
 *
 * 左のメニューのどの画面も、URL から同じ画面に戻れること、URL を手で書き換えても壊れないことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OPS_PAGES, opsPath, parseOpsRoute } from '../src/ops-route.js';

test('どのメニューの画面も、自分の URL から同じ画面に戻る', () => {
  for (const page of OPS_PAGES) assert.deepEqual(parseOpsRoute(opsPath({ page, item: null })), { page, item: null });
  assert.equal(new Set(OPS_PAGES.map((page) => opsPath({ page, item: null }))).size, OPS_PAGES.length);
});

test('会社の詳細とヘルプの章も、URL から開き直せる', () => {
  assert.equal(opsPath({ page: 'tenants', item: 't-alpha' }), '/tenants/t-alpha');
  assert.deepEqual(parseOpsRoute('/tenants/t-alpha'), { page: 'tenants', item: 't-alpha' });
  assert.deepEqual(parseOpsRoute('/help/07-server'), { page: 'help', item: '07-server' });
});

test('最初の画面・知らない URL・使えない ID は、一覧にする', () => {
  for (const p of ['/', '/nothing', '/nothing/t-alpha', '/tenants/', '/tenants/%E0%A4%A', '/tenants/a%20b', '/tenants/..%2Fx']) assert.deepEqual(parseOpsRoute(p), { page: 'tenants', item: null }, p);
  assert.deepEqual(parseOpsRoute('/server/x'), { page: 'server', item: null }, '1 件を持たない画面では読まない');
});
