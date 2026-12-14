/**
 * @file Web のフォームの公開のページの受け口の単体テスト（仕様書 第54.5.5節）。
 *
 * - ページはスクリプトと外の読み込みを許さず、送り先は同じページだけ（見出し）
 * - フォームの形（`application/x-www-form-urlencoded`）だけを受け、大きすぎるものは 413
 * - 受けた結果ごとに、送った後・直してほしい・知らない鍵のページを返す
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORM_BODY_MAX, type FormPageView, type FormSubmitResult } from '@m2office/core';
import { formsPublicRoute } from '../src/routes/forms-public.js';

const view: FormPageView = {
  company: '見本の会社', token: '1.abc', look: null, closed: false,
  snapshot: { name: '資料請求', inquiry: true, done: '', fields: [{ key: 'email', label: 'メール', type: 'email', required: true }] },
};

function app(result: FormSubmitResult) {
  const calls: { key: string; form: Record<string, string>; allowed: boolean }[] = [];
  const deps = {
    log: { warn: () => undefined },
    formEntrance: {
      page: async (key: string) => (key === 'k'.repeat(32) ? view : null),
      submit: async (key: string, form: Record<string, string>, allowed: boolean) => { calls.push({ key, form, allowed }); return result; },
    },
  };
  return { route: formsPublicRoute(deps as never), calls };
}

const KEY = 'k'.repeat(32);
const post = (body: string, type = 'application/x-www-form-urlencoded') => ({ method: 'POST', headers: { 'content-type': type, 'x-forwarded-for': '192.0.2.10' }, body });

test('ページはスクリプトと外の読み込みを許さず、知らない鍵は 404', async () => {
  const { route } = app({ kind: 'not_found' });
  const res = await route.request(`/${KEY}`);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /frame-ancestors \*/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const html = await res.text();
  assert.ok(html.includes('資料請求') && !html.includes('<script'));
  assert.equal((await route.request('/unknown')).status, 404);
});

test('フォームの形だけを受け、結果ごとのページを返す', async () => {
  const done = app({ kind: 'done', view, at: '2026-12-14T03:00:00.000Z' });
  const res = await done.route.request(`/${KEY}`, post('f_email=a%40b.example&m2o_t=1.abc'));
  assert.equal(res.status, 200);
  assert.match(await res.text(), /送信しました/);
  assert.deepEqual(done.calls[0]!.form, { f_email: 'a@b.example', m2o_t: '1.abc' });
  assert.equal(done.calls[0]!.allowed, true);
  assert.equal((await done.route.request(`/${KEY}`, post('{"f_email":"x"}', 'application/json'))).status, 415);
  assert.equal((await done.route.request(`/${KEY}`, post(`f_email=${'a'.repeat(FORM_BODY_MAX + 1)}`))).status, 413);
  const invalid = app({ kind: 'invalid', view, errors: { email: 'メールアドレスの形にしてください' }, values: { email: 'x' } });
  const bad = await invalid.route.request(`/${KEY}`, post('f_email=x'));
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /メールアドレスの形にしてください/);
  const missing = app({ kind: 'not_found' });
  assert.equal((await missing.route.request(`/${KEY}`, post('f_email=x'))).status, 404);
});
