/**
 * @file ガントチャートの並べ方の単体テスト（仕様書 第62.10節）。範囲・親の下に小さな作業・遅れの見込みのはみ出し・今日と期日の位置。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daysBetween, ganttDayWidth, ganttDays, ganttLayout, ganttZoomFor, shiftDay, type GanttItem } from '../src/gantt.js';

const item = (o: Partial<GanttItem> & { id: string }): GanttItem => ({ kind: 'task', parentId: null, sort: 0, startOn: null, dueOn: null, forecastOn: null, ...o });

test('ガント: 範囲は今日・期日・作業の日付を含み、親の下に小さな作業が続く', () => {
  const items = [
    item({ id: 'b', sort: 2, startOn: '2026-12-24', dueOn: '2026-12-25', forecastOn: '2026-12-29' }),
    item({ id: 'a', sort: 1, startOn: '2026-12-21', dueOn: '2026-12-23' }),
    item({ id: 'a1', parentId: 'a', sort: 0, startOn: '2026-12-21', dueOn: '2026-12-21' }),
    item({ id: 'm', kind: 'milestone', sort: 3, dueOn: '2027-01-08' }),
  ];
  const l = ganttLayout(items, '2027-01-15', '2026-12-22');
  assert.equal(l.from, '2026-12-20');
  assert.deepEqual(l.rows.map((r) => [r.item.id, r.depth]), [['a', 0], ['a1', 1], ['b', 0], ['m', 0]]);
  const b = l.rows.find((r) => r.item.id === 'b')!;
  assert.deepEqual([b.start, b.end, b.lateEnd], [4, 6, 10], '見込みが期日より遅ければ、はみ出す分を持つ');
  assert.equal(l.rows.find((r) => r.item.id === 'm')!.start, daysBetween('2026-12-20', '2027-01-08'));
  assert.equal(l.today, 2);
  assert.equal(l.due, daysBetween('2026-12-20', '2027-01-15'));
  assert.equal(ganttDays(l.from, 3).join(','), '2026-12-20,2026-12-21,2026-12-22');
});

test('ガント: 日付の無い作業は棒を持たず、短すぎる計画でも 2 週間は描く', () => {
  const l = ganttLayout([item({ id: 'x' })], null, '2026-12-21');
  assert.equal(l.rows[0]!.start, null);
  assert.equal(l.days, 14);
  assert.equal(l.due, null);
});

test('ガント: 縮め方は範囲の長さで決まり、棒を動かした日数だけ日付をずらす', () => {
  assert.equal(ganttZoomFor(30), 'day');
  assert.equal(ganttZoomFor(90), 'week');
  assert.equal(ganttZoomFor(300), 'month');
  assert.ok(ganttDayWidth('day') > ganttDayWidth('week') && ganttDayWidth('week') > ganttDayWidth('month'));
  assert.equal(shiftDay('2026-12-30', 3), '2027-01-02');
  assert.equal(shiftDay('2027-01-02', -3), '2026-12-30');
});
