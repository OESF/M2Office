/**
 * @file 保存のボタンの判定の試験（仕様書 第6.10.4.2節）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasChanges, isBriefDone, sameContent } from '../src/save-changed.js';

test('中身が同じなら、項目の順番が違っても同じとみなす', () => {
  assert.equal(sameContent({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 }), true);
  assert.equal(sameContent({ a: 1, b: undefined }, { a: 1 }), true);
});

test('並びの順番・件数・null と空の文字は、違いとして数える', () => {
  assert.equal(sameContent(['a', 'b'], ['b', 'a']), false);
  assert.equal(sameContent(['a'], ['a', 'b']), false);
  assert.equal(sameContent({ a: null }, { a: '' }), false);
  assert.equal(sameContent({ a: null }, {}), false);
  assert.equal(sameContent([], {}), false);
});

test('直して元に戻したら、変更なしになる', () => {
  const saved = { name: '受付', days: '30' };
  assert.equal(hasChanges({ ...saved, name: '総合受付' }, saved, null), true);
  assert.equal(hasChanges({ ...saved }, saved, null), false);
});

test('保存した後は変更なし。元の値に戻すのも、直したと数える', () => {
  const before = { name: '受付' };
  const after = { name: '総合受付' };
  const sent = { value: after, savedThen: before };
  // 読み直す前（saved はまだ古い）
  assert.equal(hasChanges(after, before, sent), false);
  assert.equal(hasChanges(before, before, sent), true);
  // 読み直した後
  assert.equal(hasChanges(after, after, sent), false);
  assert.equal(hasChanges(before, after, sent), true);
});

test('サーバーが値を整えても、保存したばかりの中身は変更なしと数える', () => {
  const typed = { waiting: ' 1 階のロビー ' };
  const tidy = { waiting: '1 階のロビー' };
  const sent = { value: typed, savedThen: { waiting: '' } };
  assert.equal(hasChanges(typed, tidy, sent), false);
  assert.equal(hasChanges(tidy, tidy, sent), false);
});

test('保存されている中身を渡さない画面は、最後に保存した中身と比べる', () => {
  const sent = { value: { a: '1' }, savedThen: undefined };
  assert.equal(hasChanges({ a: '1' }, undefined, sent), false);
  assert.equal(hasChanges({ a: '2' }, undefined, sent), true);
  assert.equal(hasChanges({ a: '' }, undefined, null), true);
});

test('数秒で消すのは、終わったことだけを言う短い知らせ', () => {
  assert.equal(isBriefDone('保存しました'), true);
  assert.equal(isBriefDone('保存しました。'), true);
  assert.equal(isBriefDone('保存しました（3 人の管理者に知らせました）'), false);
  assert.equal(isBriefDone('承認へ進めました'), true);
  assert.equal(isBriefDone('保存しました。次に、Google と接続してください。'), false);
  assert.equal(isBriefDone('保存できませんでした'), false);
});
