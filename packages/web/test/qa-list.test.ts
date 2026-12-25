/**
 * @file 社内ナレッジ Q&A の一覧に、同じ質問の古い答えを出さないことの単体テスト。
 *
 * @see 仕様書 第9.5.4節 これまでの質問と答え
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestAnswers } from '../src/qa-list.js';

const item = (runId: string, question: string, status = 'completed') => ({ runId, question, status, at: '2026-12-25T00:00:00Z' });

test('同じ質問は、新しい答えだけを出す。聞き直しの途中と失敗では、前の答えも出したままにする', () => {
  const before = [item('b', '交通費の精算のルールは'), item('c', '夏季休暇は何日'), item('d', '交通費の精算のルールは？')];
  assert.deepEqual(latestAnswers(before).map((x) => x.runId), ['b', 'c']);
  for (const status of ['queued', 'running', 'failed']) {
    assert.deepEqual(latestAnswers([item('a', '交通費の精算のルールは', status), ...before]).map((x) => x.runId), ['a', 'b', 'c'], status);
  }
  assert.deepEqual(latestAnswers([item('a', '交通費の精算のルールは'), ...before]).map((x) => x.runId), ['a', 'c']);
});
