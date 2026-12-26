/**
 * @file 探す言葉が電話番号の一部かの見分けの確かめ（仕様書 第27.8節）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phoneQueryDigits } from '../src/repository/phone-query.js';

test('電話番号と番号の形だけを、数字として探す', () => {
  for (const [w, d] of [['090-1111', '0901111'], ['０９０ー１１１１', '0901111'], ['(03) 1234', '031234'], ['+81-90', '8190'], ['12', '12'], ['No.12', '12'], ['12番', '12']] as const) {
    assert.equal(phoneQueryDigits(w), d, w);
  }
});

test('文字の混ざった言葉から、数字を抜き出さない（関係の無い電話番号の人を当てない）', () => {
  for (const w of ['株式会社2025', '一郎my4j4q4m', 'a123@example.com', '3M', '山田', '']) assert.equal(phoneQueryDigits(w), '', w);
});
