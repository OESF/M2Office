/**
 * @file 重い処理の順番待ち（仕様書 第20.4.6節「重い処理」）の確かめ。同時に走らず、失敗しても次が進むことを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heavyTurn } from '../src/media/turn.js';

test('重い処理は 1 つずつ、頼んだ順に行う。前の失敗は次を止めない', async () => {
  let now = 0;
  let most = 0;
  const order: number[] = [];
  const job = (n: number, fail = false) => heavyTurn(async () => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 5));
    now--;
    order.push(n);
    if (fail) throw new Error(`だめ ${n}`);
    return n;
  });
  const results = await Promise.allSettled([job(1), job(2, true), job(3)]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.deepEqual([most, order], [1, [1, 2, 3]]);
});
