/**
 * @file サイトのチャットの管理の口の単体テスト（仕様書 第51.10節）。
 *
 * - 管理者だけが使える
 * - 設定を直す・AI の文を確かめる・始める・QA の取り込み（CSV）・見た目の見本（スクリプトを持たず、M2Office の画面の中でだけ開ける）
 * - 失敗は `{ error }` と 400
 * - 問い合わせの記録の「チャット」のタブの口は、問い合わせの記録を使える人だけ（第51.7.2節）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { MemorySiteChatStore, SiteChatService } from '@m2office/core';
import { DEFAULT_TENANT_SETTINGS } from '@m2office/shared';
import type { AppEnv } from '../src/middleware/tenant.js';
import { siteChatAdminRoute } from '../src/routes/site-chat-admin.js';
import { inquiriesRoute } from '../src/routes/inquiries.js';

const T = 't1';

function appAs(roles: string[]) {
  const settings = { ...structuredClone(DEFAULT_TENANT_SETTINGS), inquiries: { ...DEFAULT_TENANT_SETTINGS.inquiries, enabled: true } };
  const repo = {
    findTenantById: async () => ({ id: T, subdomain: 'a', name: '見本商店', status: 'active' }),
    getTenantSettings: async () => settings,
    listUsers: async () => [],
    listNotifications: async () => [],
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
  };
  const siteChat = new SiteChatService({ store: new MemorySiteChatStore(), repo: repo as never, llm: () => null });
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('ctx', { tenant: { id: T }, user: { id: 'u1', tenantId: T, roles, status: 'active' } } as never);
    await next();
  });
  app.route('/', siteChatAdminRoute({ siteChat }));
  return app;
}

const json = (method: string, body: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('管理者だけが使える', async () => {
  assert.equal((await appAs(['member']).request('/')).status, 403);
  const r = await appAs(['admin']).request('/');
  assert.equal(r.status, 200);
  const v = await r.json() as { state: { status: string }; missing: string[]; qa: unknown[] };
  assert.equal(v.state.status, 'draft');
  assert.ok(v.missing.length > 0);
});

test('設定を直して始める。足りなければ 400 で理由を返す', async () => {
  const app = appAs(['admin']);
  assert.equal((await app.request('/start', { method: 'POST' })).status, 400);
  const saved = await app.request('/config', json('PUT', {
    config: {
      guide: '営業時間は平日の 10 時から 18 時です。',
      links: [{ label: 'お問い合わせ', url: 'https://shop.example/contact', fallback: true }],
      domains: ['shop.example'],
    },
    ai: ['guide', 'nope'],
  }));
  assert.equal(saved.status, 200);
  const state = (await saved.json() as { state: { config: { unchecked: string[] } } }).state;
  assert.deepEqual(state.config.unchecked, ['guide']);
  assert.equal((await app.request('/start', { method: 'POST' })).status, 400);
  assert.equal((await app.request('/check', json('POST', { field: 'guide' }))).status, 200);
  const started = await app.request('/start', { method: 'POST' });
  assert.equal(started.status, 200);
  assert.match((await started.json() as { state: { publicKey: string } }).state.publicKey, /^[A-Za-z0-9_-]{32}$/);
  const bad = await app.request('/config', json('PUT', { config: { domains: ['not a domain'] } }));
  assert.equal(bad.status, 400);
  assert.match((await bad.json() as { error: string }).error, /ドメイン/);
});

test('案内の文をサイトから下書きする口: 管理者だけ。作れなければ 400 で理由を返す', async () => {
  assert.equal((await appAs(['member']).request('/draft-guide', { method: 'POST' })).status, 403);
  const r = await appAs(['admin']).request('/draft-guide', { method: 'POST' });
  assert.equal(r.status, 400);
  assert.match((await r.json() as { error: string }).error, /AI が使えない/);
});

test('よくある QA を CSV から取り込み、見た目の見本はスクリプトを持たない', async () => {
  const app = appAs(['admin']);
  const form = new FormData();
  form.append('file', new File(['質問,答え\n駐車場はありますか,ありません\n'], 'qa.csv', { type: 'text/csv' }));
  const r = await app.request('/qa/import', { method: 'POST', body: form });
  assert.equal(r.status, 200);
  assert.equal((await r.json() as { result: { added: number } }).result.added, 1);
  const p = await app.request('/preview?primary=%23d9480f&radius=4');
  assert.equal(p.status, 200);
  assert.match(p.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'/);
  const html = await p.text();
  assert.ok(html.includes('#d9480f') && !html.includes('<script'));
  assert.equal((await app.request('/samples', { method: 'POST' })).status, 400);
});

test('チャットのタブの口: 問い合わせの記録を使える人だけが、履歴と会話の中身を読める', async () => {
  const siteChat = new SiteChatService({ store: new MemorySiteChatStore(), repo: { getTenantSettings: async () => DEFAULT_TENANT_SETTINGS } as never, llm: () => null });
  const appFor = (allowed: boolean) => {
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
      c.set('ctx', { tenant: { id: T }, user: { id: 'u1', tenantId: T, roles: ['member'], status: 'active' } } as never);
      await next();
    });
    app.route('/', inquiriesRoute({ siteChat, inquiries: { service: {}, access: async () => (allowed ? { enabled: true } : null) } } as never));
    return app;
  };
  assert.equal((await appFor(false).request('/chat')).status, 403);
  const r = await appFor(true).request('/chat?filter=unanswered');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { started: false, status: 'draft', items: [], next: null });
  assert.equal((await appFor(true).request('/chat/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status, 404);
  assert.equal((await appFor(false).request('/chat/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/inquiry', { method: 'POST' })).status, 403, '利用範囲の外の人は残せない');
});

test('チャットのタブの口: 会話を問い合わせとして残す（押した人で作り、2 度目は前の問い合わせ）', async () => {
  const store = new MemorySiteChatStore();
  const made: string[] = [];
  const siteChat = new SiteChatService({
    store, repo: { getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, appendAudit: async () => undefined } as never, llm: () => null,
    toInquiry: async (_t, userId) => { made.push(userId); return { id: 'inq-1' }; },
  });
  const id = 'B'.repeat(32);
  await store.openConversation({ id, tenantId: T, pagePath: '/', termsVersion: 1, consentedAt: '2026-12-15T00:00:00.000Z', trial: false, startedAt: '2026-12-15T00:00:00.000Z', lastAt: '2026-12-15T00:00:00.000Z', inquiryId: null });
  await store.addTurn({ id: 't1', tenantId: T, conversationId: id, seq: 1, question: '営業時間は？', answer: '10 時からです。', qaIds: [], links: [], answered: true, resolved: null, masked: false, trial: false, createdAt: '2026-12-15T00:01:00.000Z' });
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('ctx', { tenant: { id: T }, user: { id: 'u1', tenantId: T, roles: ['member'], status: 'active' } } as never);
    await next();
  });
  app.route('/', inquiriesRoute({ siteChat, inquiries: { service: {}, access: async () => ({ enabled: true }) } } as never));
  const first = await app.request(`/chat/${id}/inquiry`, { method: 'POST' });
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), { inquiryId: 'inq-1', created: true });
  const again = await app.request(`/chat/${id}/inquiry`, { method: 'POST' });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { inquiryId: 'inq-1', created: false });
  assert.deepEqual(made, ['u1']);
  const missing = await app.request(`/chat/${'C'.repeat(32)}/inquiry`, { method: 'POST' });
  assert.equal(missing.status, 400);
});
