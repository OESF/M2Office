/**
 * @file サイトのチャットの公開の口の単体テスト（仕様書 第51.8節）。
 *
 * - 枠のページは、スクリプトを同じ場所のものだけにし、登録したドメインの中でだけ開ける（見出し）
 * - 貼るスクリプトは会社のサイトから読める。知らない鍵は 404
 * - ボタンのロゴは PNG・JPEG を会社のサイトから読める形で返し、中のスクリプトは動かさない
 * - 質問などは JSON だけを受け、大きすぎるものは 413。発信元の回数は会社ごとの秘密で数える
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteChatPalette, type SiteChatPublicView } from '@m2office/core';
import { SITE_CHAT_BODY_MAX, siteChatPublicRoute } from '../src/routes/site-chat-public.js';

const KEY = 'k'.repeat(32);
const view: SiteChatPublicView = {
  company: '見本商店', title: '', greeting: 'こんにちは', terms: '## 規約', termsVersion: 2, position: 'right', icon: null, look: { primary: null, radius: null },
  palette: siteChatPalette(null, { primary: null, radius: null }), closed: false,
  links: [{ label: 'お問い合わせ', url: 'https://shop.example/contact' }], domains: ['shop.example'],
};

function app() {
  const calls: { kind: string; args: unknown[] }[] = [];
  const deps = {
    log: { warn: () => undefined },
    siteChat: {
      view: async (key: string) => (key === KEY ? view : null),
      publicIcon: async (key: string) => (key === KEY ? { type: 'image/png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) } : null),
      open: async (key: string, input: { termsVersion: number; pagePath?: string; allowed?: (s: string) => boolean }) => {
        calls.push({ kind: 'open', args: [key, input.termsVersion, input.pagePath] });
        if (key !== KEY) return { kind: 'not_found' };
        if (input.termsVersion !== 2) return { kind: 'terms', view };
        return input.allowed?.('secret') === false ? { kind: 'busy', view } : { kind: 'ok', conversationId: 'c'.repeat(32), view };
      },
      ask: async (key: string, conversationId: string, question: string, allowed: (s: string) => boolean) => {
        calls.push({ kind: 'ask', args: [key, conversationId, question] });
        if (key !== KEY) return { kind: 'not_found' };
        return allowed('secret') ? { kind: 'answer', turnId: 't1', text: '答え', links: [], answered: true, remaining: 19 } : { kind: 'busy', text: '混み合っています', links: [] };
      },
      feedback: async (key: string, conversationId: string, turnId: string, resolved: boolean) => {
        calls.push({ kind: 'feedback', args: [key, conversationId, turnId, resolved] });
        return key === KEY;
      },
    },
  };
  return { route: siteChatPublicRoute(deps as never), calls };
}

test('ボタンのロゴは、会社のサイトから読め、中のスクリプトは動かさない。無い・知らない鍵は 404（第51.8.1節）', async () => {
  const { route } = app();
  const res = await route.request(`/${KEY}/icon?v=abc`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'; sandbox/);
  assert.match(res.headers.get('cache-control') ?? '', /max-age=86400/);
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
  const missing = await route.request(`/${'x'.repeat(32)}/icon`);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
});

const json = (body: unknown, address = '192.0.2.10') => ({
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': address }, body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('枠のページは同じ場所のスクリプトだけを読み、登録したドメインの中でだけ開ける。知らない鍵は 404', async () => {
  const { route } = app();
  const res = await route.request(`/${KEY}/`);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /frame-ancestors 'self' https:\/\/shop\.example https:\/\/\*\.shop\.example$/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(await res.text(), /見本商店のチャット/);
  const missing = await route.request(`/${'x'.repeat(32)}/`);
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  const bare = await route.request(`/${KEY}`);
  assert.equal(bare.status, 301);
  assert.equal(bare.headers.get('location'), `/${KEY}/`);
});

test('貼るスクリプトは会社のサイトから読め、動きのスクリプトは鍵によらない。知らない鍵は 404', async () => {
  const { route } = app();
  const w = await route.request(`/${KEY}/widget.js`);
  assert.equal(w.status, 200);
  assert.match(w.headers.get('content-type') ?? '', /javascript/);
  assert.equal(w.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.ok((await w.text()).includes(KEY));
  assert.equal((await route.request(`/${'x'.repeat(32)}/widget.js`)).status, 404);
  const a = await route.request('/app.js');
  assert.equal(a.status, 200);
  assert.match(a.headers.get('content-type') ?? '', /javascript/);
});

test('会話を始める・質問する・「解決した」を残す。JSON だけを受け、大きすぎるものは 413', async () => {
  const { route, calls } = app();
  const o = await route.request(`/${KEY}/open`, json({ termsVersion: 2, pagePath: '/menu' }));
  assert.deepEqual(await o.json(), { kind: 'ok', conversationId: 'c'.repeat(32) });
  assert.deepEqual(calls[0], { kind: 'open', args: [KEY, 2, '/menu'] });
  assert.deepEqual(await (await route.request(`/${KEY}/open`, json({ termsVersion: 1 }))).json(), { kind: 'terms', termsVersion: 2 });
  const a = await route.request(`/${KEY}/ask`, json({ conversationId: 'c'.repeat(32), question: '営業時間は？' }));
  assert.equal(a.status, 200);
  assert.equal((await a.json() as { kind: string }).kind, 'answer');
  assert.equal((await route.request(`/${KEY}/feedback`, json({ conversationId: 'c'.repeat(32), turnId: 't1', resolved: true }))).status, 204);
  assert.deepEqual(calls.at(-1), { kind: 'feedback', args: [KEY, 'c'.repeat(32), 't1', true] });
  assert.equal((await route.request(`/${'x'.repeat(32)}/ask`, json({ conversationId: 'c', question: 'q' }))).status, 404);
  assert.equal((await route.request(`/${KEY}/ask`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'question=q' })).status, 415);
  assert.equal((await route.request(`/${KEY}/ask`, json({ question: 'あ'.repeat(SITE_CHAT_BODY_MAX) }))).status, 413);
  assert.equal((await route.request(`/${KEY}/ask`, json('[1]'))).status, 400);
});

test('同じ発信元からの質問は 1 時間に 30 回まで。ほかの発信元は数えない', async () => {
  const { route } = app();
  const ask = (address: string) => route.request(`/${KEY}/ask`, json({ conversationId: 'c'.repeat(32), question: '質問' }, address));
  for (let i = 0; i < 30; i++) assert.equal((await (await ask('192.0.2.20')).json() as { kind: string }).kind, 'answer');
  assert.equal((await (await ask('192.0.2.20')).json() as { kind: string }).kind, 'busy');
  assert.equal((await (await ask('192.0.2.21')).json() as { kind: string }).kind, 'answer');
});
