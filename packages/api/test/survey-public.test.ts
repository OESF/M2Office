/**
 * @file 満足度の答えのページの受け口の単体テスト（仕様書 第60.19.5節）。
 *
 * - ページはスクリプトと外の読み込みを許さず、ほかのサイトの中に入れさせず、鍵の付いたアドレスを外に渡さない
 * - 開いただけでは答えを受けない。点を選んでいないもの・続けて送りすぎたもの・大きすぎるものも受けない
 * - 知らない鍵・形の違う鍵は、どれも同じ 404 のページにする
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORM_BODY_MAX, type SurveyOpening } from '@m2office/core';
import { surveyPublicRoute } from '../src/routes/survey-public.js';

const KEY = 'k'.repeat(64);

function app(o: Partial<SurveyOpening> = {}) {
  const answers: unknown[][] = [];
  const view: SurveyOpening = { company: '見本の会社', look: null, question: '棚はいかがでしたか', score: null, closed: false, ...o };
  const surveys = {
    open: async (key: string) => (key === KEY ? view : null),
    answer: async (...a: unknown[]) => { answers.push(a.slice(1)); return a[0] === KEY ? view : null; },
  };
  return { route: surveyPublicRoute({ log: { warn: () => undefined }, crm: { surveys } } as never), answers };
}
const post = (body: string, type = 'application/x-www-form-urlencoded') => ({ method: 'POST', headers: { 'content-type': type, 'x-forwarded-for': '192.0.2.10' }, body });

test('ページ: 見出しで守り、開いただけでは答えを受けない', async () => {
  const { route, answers } = app();
  const res = await route.request(`/${KEY}`);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy') ?? '';
  for (const p of ["default-src 'none'", "frame-ancestors 'none'", "form-action 'self'"]) assert.ok(csp.includes(p), p);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(await res.text(), /棚はいかがでしたか/);
  assert.equal(answers.length, 0);
});

test('鍵: 知らない鍵と形の違う鍵は、同じ 404 のページ', async () => {
  const { route, answers } = app();
  const pages = [await route.request(`/${'z'.repeat(64)}`), await route.request('/short'), await route.request(`/${'z'.repeat(64)}`, post('score=5'))];
  assert.deepEqual(pages.map((r) => r.status), [404, 404, 404]);
  assert.equal(new Set(await Promise.all(pages.map((r) => r.text()))).size, 1);
  assert.equal(answers.length, 0);
});

test('答え: 1〜5 だけを受け、形の違うもの・大きいもの・期限の過ぎたもの・続けて送りすぎたものは受けない', async () => {
  const { route, answers } = app();
  for (const [body, type, status] of [['comment=x', undefined, 400], ['score=6', undefined, 400], ['score=5', 'application/json', 415], [`score=5&comment=${'a'.repeat(FORM_BODY_MAX)}`, undefined, 413]] as const) {
    assert.equal((await route.request(`/${KEY}`, post(body, type))).status, status, body.slice(0, 20));
  }
  assert.equal(answers.length, 0);
  assert.equal((await route.request(`/${KEY}`, post('score=4&comment=%E4%B8%80%E8%A8%80'))).status, 200);
  assert.deepEqual(answers, [[4, '一言']]);
  const statuses: number[] = [];
  for (let i = 0; i < 300 && statuses.at(-1) !== 429; i++) statuses.push((await route.request(`/${KEY}`, post('score=4'))).status);
  assert.equal(statuses.at(-1), 429);
  const closed = app({ closed: true });
  assert.match(await (await closed.route.request(`/${KEY}`, post('score=4'))).text(), /受付は終わりました/);
  assert.equal(closed.answers.length, 0);
});
