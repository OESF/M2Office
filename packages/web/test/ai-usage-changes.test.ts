/**
 * @file 利用状況の増減の数え方と表し方の単体テスト（仕様書 第6.6.2節「月ごとの比較」）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffOf, diffRate, diffText, monthName, prevName, topChanges } from '../src/ai-usage-changes.js';

test('増減は、画面に出る円の数どうしの差にする', () => {
  assert.equal(diffOf(10.4, 9.6), 0, '10 円と 10 円なら ±0');
  assert.deepEqual([diffText(20), diffText(-1200), diffText(0)], ['+20 円', '−1,200 円', '±0 円']);
  assert.deepEqual([diffRate(150, 100), diffRate(50, 100), diffRate(5, 0.2)], ['+50%', '−50%', null]);
});

test('月の呼び名: 比べた範囲が分かる。前の年は年も出す', () => {
  const prev = { month: '2026-11', costJpy: 0, calls: 0, untilDay: null, fromDay: null };
  assert.equal(monthName('2025-12', '2026-01'), '2025 年 12 月');
  assert.equal(prevName(prev, '2026-12'), '11 月');
  assert.equal(prevName({ ...prev, untilDay: 26 }, '2026-12'), '11 月 26 日まで');
  assert.equal(prevName({ ...prev, fromDay: 7 }, '2026-12'), '11 月 7 日から');
  assert.equal(prevName({ ...prev, fromDay: 7, untilDay: 26 }, '2026-12'), '11 月 7〜26 日');
});

test('増えた用途・減った用途: 動きの大きいものから選び、動かないものと比べられないものは出さない', () => {
  const row = (label: string, costJpy: number, prevJpy: number | null) => ({ purpose: label, label, costJpy, calls: 1, prevJpy });
  const got = topChanges([row('a', 10, 0), row('b', 50, 0), row('c', 5, 5), row('d', 0, 80), row('e', 0, 3), row('f', 9, null), row('g', 0, 4)], 2);
  assert.deepEqual(got.map((r) => [r.label, r.diff]), [['b', 50], ['a', 10], ['g', -4], ['d', -80]]);
});
