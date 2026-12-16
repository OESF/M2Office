/**
 * @file クルーに選べるアイコン（仕様書 第54.8.3節）が、画面の線のアイコンにすべて描かれているかの単体テスト。
 *
 * 名前の一覧（`CREW_ICONS`）と、描いた形（`public/icons.svg` の symbol）が食い違うと、画面に何も出ない。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CREW_ICONS, crewIconChoices, isCrewIcon } from '@m2office/shared';

test('クルーに選べるアイコンは、すべて icons.svg に描かれている', () => {
  const svg = readFileSync(new URL('../public/icons.svg', import.meta.url), 'utf8');
  const drawn = new Set([...svg.matchAll(/<symbol id="([a-z-]+)"/g)].map((m) => m[1]));
  const missing = Object.keys(CREW_ICONS).filter((k) => !drawn.has(k));
  assert.deepEqual(missing, []);
});

test('選べる名前かを見分け、AI に渡す一覧を作る', () => {
  assert.equal(isCrewIcon('tool'), true);
  assert.equal(isCrewIcon('rocket'), false);
  assert.equal(isCrewIcon('nav-collapse'), false, '画面の操作のアイコンはクルーに選べない');
  assert.equal(isCrewIcon(null), false);
  assert.match(crewIconChoices(), /tool（工具・修理）/);
});
