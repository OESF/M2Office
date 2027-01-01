/**
 * @file 「お金の予定」の図の、目盛りと置き場所のテスト。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cashScale, monthStarts, shortYen } from '../src/cash-figures.js';

const p = (on: string, mid: number, w = 0) => ({ on, low: mid - w, mid, high: mid + w });

test('縦の目盛りは、0 円・低め・高め・境目をすべて入れる', () => {
  for (const [low, high, line] of [[9_000_000, 11_000_000, 1_200_000], [-300_000, 900_000, null], [5, 9, 50], [0, 0, null]] as const) {
    const s = cashScale([p('2027-01-01', low), p('2027-01-02', high, 10)], line);
    assert.ok(s.min <= Math.min(0, low) && s.max >= Math.max(high + 10, line ?? 0), JSON.stringify(s));
    assert.ok(s.ticks.includes(0) && s.ticks.length >= 3 && s.ticks.length <= 7, JSON.stringify(s));
  }
});

test('月の初めと、短い額', () => {
  assert.deepEqual(monthStarts([p('2027-01-31', 1), p('2027-02-01', 1), p('2027-02-02', 1)]), [{ month: '2027-01', at: 0 }, { month: '2027-02', at: 1 }]);
  assert.deepEqual([0, 9_999, 2_500_000, -300_000, 120_000_000].map(shortYen), ['0', '9,999', '250 万', '-30 万', '1.2 億']);
});
