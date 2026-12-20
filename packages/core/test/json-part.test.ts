/**
 * @file AI の答えから JSON の部分を取り出す部品の確かめ。前に使っていた正規表現と同じ結果になること（長い答えで止まらないことは long-input.test.ts）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonPart } from '../src/index.js';

test('最初の「{」から最後の「}」までを取り出し、前に使っていた正規表現と同じ結果になる', () => {
  for (const s of ['{"a":1}', '説明です。\n```json\n{"a":{"b":[1,2]}}\n```\n以上', 'なし', '', '{', '}', '}{', '} {"a":1}', '{"a":1} と {"b":2}', '{"a":1', '[1] {"a":[2]} [3]']) {
    assert.equal(jsonPart(s), /\{[\s\S]*\}/.exec(s)?.[0], s);
    assert.equal(jsonPart(s, '['), /\[[\s\S]*\]/.exec(s)?.[0], s);
  }
});
