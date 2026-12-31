/**
 * @file 来訪の数の振り返りの画面（仕様書 第56.30.2節）の計算と、受付のタブの場所の確かめ。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { busyHours, minutesLabel } from '../src/reception-figures.js';
import { parseRoute, routePath } from '../src/route.js';

test('分の書き方と、来訪のあった時間帯（間の 0 は残す）', () => {
  assert.deepEqual([0, 1, 59, 60, 80].map(minutesLabel), ['1 分以内', '1 分', '59 分', '1 時間', '1 時間 20 分']);
  const hours = Array.from({ length: 24 }, (_, h) => (h === 9 ? 2 : h === 11 ? 1 : 0));
  assert.deepEqual(busyHours(hours), [{ hour: 9, count: 2 }, { hour: 10, count: 0 }, { hour: 11, count: 1 }]);
  assert.deepEqual(busyHours(Array.from({ length: 24 }, () => 0)), []);
});

test('受付の振り返りのタブは、アドレスから開ける', () => {
  const route = parseRoute('/reception/summary');
  assert.deepEqual(route, { kind: 'reception', tab: 'summary', checkinId: null });
  assert.equal(routePath(route), '/reception/summary');
});
