/**
 * @file アカウントの無い人の経費の入力のページの API（仕様書 第57.3.1節）の確かめ。QR の登録で鍵をスクリプトから読めないクッキーに置くこと、
 * 決まった見出しの無い書き込みを断ること、鍵が無い・違うと理由を分けずに断ること、本文の中身で領収書の種類を見分けること。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import type { AppDeps } from '../src/context.js';
import { expenseEntryRoute } from '../src/routes/expense-entry.js';
import { receiptKind } from '../src/routes/expenses.js';

const KEY = 'k'.repeat(32);

function entryApp() {
  const calls: unknown[] = [];
  const deps = {
    auth: { cookieSecure: true },
    expenses: {
      registerPhone: async (tenantId: string, token: string) => (tenantId === 't1' && token === 'good' ? { key: KEY } : null),
      phoneActor: async (_t: string, key: string) => (key === KEY ? { tenantId: 't1', phoneId: 'p1', employeeId: 'e1', name: '田中 実' } : null),
      phoneHome: async () => ({ name: '田中 実', companyName: 'アルファ', categories: [], carRate: 0 }),
      myItems: async () => ({ items: [], total: 0 }),
      savePasses: async (a: { employeeId: string }, p: unknown) => (Array.isArray(p) ? { passes: [a.employeeId, p.length], message: '' } : { error: 'x' }),
      add: async (a: unknown, b: unknown) => { calls.push([a, b]); return { item: { id: 'x' } }; },
      addReceipt: async (_a: unknown, f: { kind: string }) => ({ item: { id: f.kind }, message: '' }),
      receiptFile: async (_a: unknown, id: string) => (id === 'r1' ? { bytes: Uint8Array.from([1]), kind: 'jpeg' } : null),
    },
  } as unknown as AppDeps;
  const app = new Hono<{ Variables: { tenant: { id: string } } }>();
  app.use('*', async (c, next) => { c.set('tenant', { id: 't1' }); await next(); });
  app.route('/v1/expense-entry', expenseEntryRoute(deps) as never);
  const call = (method: string, path: string, opts: { key?: string; mark?: boolean; body?: BodyInit } = {}) => app.request(`/v1/expense-entry${path}`, {
    method, ...(opts.body !== undefined ? { body: opts.body } : {}),
    headers: { ...(opts.key ? { cookie: `m2o_expense=${opts.key}` } : {}), ...(opts.mark === false ? {} : { 'x-m2o-expense': '1' }) },
  });
  return { call, calls };
}

test('登録すると、鍵はスクリプトから読めないクッキーに置き、本文には返さない。違う印は理由を分けずに断る', async () => {
  const { call } = entryApp();
  const ok = await call('POST', '/register', { body: JSON.stringify({ token: 'good' }) });
  assert.equal(ok.status, 201);
  assert.ok(!(await ok.text()).includes(KEY));
  const cookie = ok.headers.get('set-cookie')!;
  for (const part of [`m2o_expense=${KEY}`, 'HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/v1/expense-entry', 'Max-Age=7776000']) assert.ok(cookie.includes(part), part);
  const bad = await call('POST', '/register', { body: JSON.stringify({ token: 'bad' }) });
  assert.equal(bad.status, 401);
  const none = await call('GET', '');
  assert.deepEqual([none.status, await none.json()], [401, await bad.json()]);
});

test('鍵があれば自分の経費を開け、決まった見出しの無い書き込みは断る', async () => {
  const { call, calls } = entryApp();
  const home = await call('GET', '', { key: KEY });
  assert.deepEqual([home.status, home.headers.get('cache-control')], [200, 'no-store']);
  assert.ok(home.headers.get('set-cookie')?.includes('Max-Age=7776000'), '開くたびに期限を延ばす');
  assert.equal((await call('POST', '/items', { key: KEY, mark: false, body: '{}' })).status, 403);
  assert.equal((await call('POST', '/items', { key: 'z'.repeat(32), body: '{}' })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await call('POST', '/items', { key: KEY, body: '{"amount":1}' })).status, 201);
  assert.equal(calls.length, 1);
});

test('領収書は中身で種類を見分け、画像と PDF のほかは断る。大きすぎるものも断る', async () => {
  const { call } = entryApp();
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
  assert.equal(((await (await call('POST', '/receipts', { key: KEY, body: jpeg })).json()) as { item: { id: string } }).item.id, 'jpeg');
  assert.equal((await call('POST', '/receipts', { key: KEY, body: '<svg onload=alert(1)>' })).status, 415);
  assert.equal((await call('POST', '/receipts', { key: KEY, body: new Uint8Array(10 * 1024 * 1024 + 1) })).status, 413);
  const img = await call('GET', '/receipts/r1', { key: KEY });
  assert.deepEqual([img.status, img.headers.get('content-type'), img.headers.get('x-content-type-options')], [200, 'image/jpeg', 'nosniff']);
  assert.equal((await call('GET', '/receipts/r2', { key: KEY })).status, 404);
  assert.equal(receiptKind(new TextEncoder().encode('%PDF-1.7')), 'pdf');
  assert.equal(receiptKind(new TextEncoder().encode('RIFF1234WEBPVP8 ')), 'webp');
});

test('定期の区間は、この端末の本人のものとして入れ替える', async () => {
  const { call } = entryApp();
  const r = await call('PUT', '/passes', { key: KEY, body: JSON.stringify({ passes: [{}], employeeId: 'e2' }) });
  assert.deepEqual([r.status, (await r.json() as { passes: unknown }).passes], [200, ['e1', 1]]);
  assert.equal((await call('PUT', '/passes', { key: KEY, body: '{}' })).status, 400);
  assert.equal((await call('PUT', '/passes', { key: KEY, mark: false, body: '{"passes":[]}' })).status, 403);
});
