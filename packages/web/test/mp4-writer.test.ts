/**
 * @file ブラウザーの MP4 の書き出しの単体テスト（仕様書 第64.7.1節）。サーバーの確かめ（`readMp4`）で読めること・コマの数と長さ・始まりの位置。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMp4 } from '../../core/src/signage/mp4.js';
import { writeMp4 } from '../src/mp4-writer.js';

test('書き出した MP4 は、サーバーの確かめで大きさ・長さ・コマの数が読める', async () => {
  const samples = Array.from({ length: 45 }, (_, i) => ({ data: new Uint8Array(10 + i).fill(i + 1), key: i % 30 === 0 }));
  const mp4 = writeMp4({ width: 1080, height: 1920, fps: 30, description: new Uint8Array([1, 0x64, 0, 0x28, 0xff, 0xe0, 0]), samples });
  const info = await readMp4(async (o, l) => mp4.subarray(o, o + l), mp4.length);
  assert.ok(info.ok, JSON.stringify(info));
  assert.deepEqual([info.width, info.height, info.durationMs, info.frames], [1080, 1920, 1500, 45]);
  // 表に書いた始まりの位置に、最初のコマがある
  const at = Buffer.from(mp4).indexOf('stco');
  const offset = new DataView(mp4.buffer).getUint32(at + 12);
  assert.deepEqual([...mp4.subarray(offset, offset + 10)], Array(10).fill(1));
  assert.equal(offset + samples.reduce((n, s) => n + s.data.length, 0), mp4.length);
});
