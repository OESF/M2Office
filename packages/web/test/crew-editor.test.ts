/**
 * @file クルーの編集の画面の、直しかけの中身の決まり（仕様書 第54.8.2節）の単体テスト。
 *
 * 入力欄に出す中身が直しかけの中身になること（元の中身に戻らないこと）と、保存のときに送るものを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentText, editPayload, type CrewEditState } from '../src/crew-editor.js';

const base: CrewEditState = {
  files: [{ path: 'ROLE.md', text: '元のロール' }, { path: 'HELP.md', text: '元の説明' }, { path: 'icon.png', text: null }],
  edits: {}, added: {}, removed: [],
};

test('すでにあるファイルは、直しかけの中身を出す（打った文字が元に戻らない）', () => {
  assert.equal(currentText(base, 'ROLE.md'), '元のロール');
  const typed = { ...base, edits: { 'ROLE.md': '元のロールに足した' } };
  assert.equal(currentText(typed, 'ROLE.md'), '元のロールに足した');
  assert.equal(currentText(typed, 'icon.png'), null, '文でないファイルは直せない');
  assert.equal(currentText(typed, 'nothing.md'), null);
});

test('足したファイルは、書き始めの中身から直しかけの中身へ', () => {
  const added = { ...base, added: { 'assets/a.md': '' } };
  assert.equal(currentText(added, 'assets/a.md'), '');
  assert.equal(currentText({ ...added, edits: { 'assets/a.md': '# 見積' } }, 'assets/a.md'), '# 見積');
});

test('保存のときは、直したもの・足したもの・消すものだけを送る', () => {
  assert.equal(editPayload(base).dirty, false);
  assert.equal(editPayload({ ...base, edits: { 'ROLE.md': '元のロール' } }).dirty, false, '元に戻したものは送らない');
  const s: CrewEditState = { ...base, edits: { 'ROLE.md': '直した', 'assets/a.md': '中身' }, added: { 'assets/a.md': '' }, removed: ['HELP.md'] };
  const p = editPayload(s);
  assert.deepEqual(p.files, { 'ROLE.md': '直した', 'assets/a.md': '中身' });
  assert.deepEqual(p.changed, { 'ROLE.md': '直した' });
  assert.deepEqual(p.remove, ['HELP.md']);
  assert.equal(p.dirty, true);
  assert.deepEqual(editPayload({ ...base, edits: { 'HELP.md': '直した' }, removed: ['HELP.md'] }).files, {}, '消すものは直しても送らない');
});
