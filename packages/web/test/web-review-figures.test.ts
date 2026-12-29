/**
 * @file Webの分析の図の計算の単体テスト（仕様書 第34.22節）。どこから来たかの束ね方・縦の目盛り・折れ線の切れ目・月ごとの印。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventsByMonth, groupSources, lineSegments, shareText, trendTop } from '../src/web-review-figures.js';

test('どこから来たか: 分け方の名前を束ね、並びを変えず、無い束は出さない', () => {
  const g = groupSources([
    { label: '直接（ブックマーク・URL の入力など）', sessions: 30 }, { label: '検索', sessions: 50 }, { label: 'SNS の広告', sessions: 6 },
    { label: '検索の広告', sessions: 4 }, { label: 'メール', sessions: 9 }, { label: '分からない', sessions: 1 },
  ]);
  assert.deepEqual(g.map((x) => [x.label, x.sessions]), [['検索', 50], ['直接', 30], ['広告', 10], ['そのほか', 10]]);
  assert.equal(shareText(g[0]!.share), '50%');
  assert.equal(shareText(0.004), '1% 未満');
  assert.deepEqual(groupSources([]), []);
});

test('縦の目盛り: いちばん大きい値が収まる切りのよい偶数', () => {
  for (const max of [0, 1, 3, 7, 11, 99, 1040, 9999]) {
    const top = trendTop(max);
    assert.ok(top >= max && top % 2 === 0, `${max} → ${top}`);
  }
  assert.equal(trendTop(1040), 1200);
});

test('折れ線: 数字の無い月をまたいで結ばない', () => {
  assert.deepEqual(lineSegments([null, 1, 2, null, 3]).map((s) => s.map((p) => p.i)), [[1, 2], [4]]);
});

test('印: 月ごとにまとめる', () => {
  const m = eventsByMonth([{ date: '2026-08-01', kind: 'column', title: 'あ' }, { date: '2026-08-20', kind: 'siteUpdate', title: 'い' }, { date: '2026-09-02', kind: 'announcement', title: 'う' }]);
  assert.deepEqual([...m].map(([k, v]) => [k, v.length]), [['2026-08', 2], ['2026-09', 1]]);
});
