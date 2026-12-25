/**
 * @file ヘルプの記事の図の受け口の単体テスト（仕様書 第6.10.9.1節）。`docs/help/images/` の中の PNG だけを返すことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppDeps } from '../src/context.js';
import { helpRoute } from '../src/routes/help.js';

test('記事の図: 置いてある PNG を返し、置き場の外と PNG 以外は返さない', async () => {
  const app = helpRoute({} as AppDeps);
  const res = await app.request('/images/mail-list.png');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('cache-control') ?? '', /^private/);
  assert.equal(Buffer.from(await res.arrayBuffer()).subarray(1, 4).toString(), 'PNG');
  for (const name of ['..%2Fmail.md', '%2e%2e%2fREADME.md', 'MAIL-LIST.png', 'mail-list.svg', 'none.png']) {
    assert.equal((await app.request(`/images/${name}`)).status, 404, name);
  }
});
