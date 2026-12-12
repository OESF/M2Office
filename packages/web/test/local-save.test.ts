/**
 * @file 報告をパソコンのフォルダに保存する部品（仕様書 第52.4.1節）の単体テスト。
 *
 * 同じ名前のファイルを上書きせず「(2)」などを付けること、書けないときに場所を選び直すよう伝えること、
 * フォルダ選びを使えない環境ではダウンロードだけにすることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOWNLOADS, canSaveToFolder, lastLocalPlace, writeToFolder } from '../src/local-save.js';

/** 名前ごとに中身を持つ、にせのフォルダ。 */
function fakeFolder(names: string[]) {
  const files = new Map<string, Blob | null>(names.map((n) => [n, null]));
  return {
    files,
    handle: {
      name: 'デスクトップ',
      async getFileHandle(name: string, o?: { create?: boolean }) {
        if (!files.has(name) && !o?.create) throw new DOMException('無い', 'NotFoundError');
        return {
          async createWritable() {
            return { async write(b: Blob) { files.set(name, b); }, async close() { /* 何もしない */ } };
          },
        };
      },
    },
  };
}

test('同じ名前のファイルがあれば上書きせず、空いている番号を付ける', async () => {
  const f = fakeFolder(['競合の分析.pdf', '競合の分析 (2).pdf']);
  const name = await writeToFolder('desktop', f.handle, '競合の分析.pdf', new Blob(['%PDF']));
  assert.equal(name, '競合の分析 (3).pdf');
  assert.equal(f.files.get('競合の分析.pdf'), null);
  assert.ok(f.files.get('競合の分析 (3).pdf'));
});

test('同じ名前が無ければ、そのままの名前で書く', async () => {
  const f = fakeFolder([]);
  assert.equal(await writeToFolder('desktop', f.handle, '補助金の候補.xlsx', new Blob(['x'])), '補助金の候補.xlsx');
});

test('フォルダに書けないときは、場所を選び直すよう伝える', async () => {
  const broken = {
    name: '古いフォルダ',
    async getFileHandle(): Promise<never> { throw new DOMException('消えた', 'NotAllowedError'); },
  };
  await assert.rejects(writeToFolder('dir-x', broken, 'a.pdf', new Blob(['x'])), /「古いフォルダ」に保存できませんでした。場所を選び直してください/);
});

test('フォルダ選びを使えない環境では、フォルダへの保存を出さず、前回の場所はダウンロードにする', () => {
  assert.equal(canSaveToFolder(), false);
  assert.equal(lastLocalPlace('competitor-report'), DOWNLOADS);
});
