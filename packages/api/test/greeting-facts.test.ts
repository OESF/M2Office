/**
 * @file 秘書の第一声の材料の「今日」を、サーバーの時計の地域に頼らず日本時間で決めることの確かめ（仕様書 第6.1.4節・第20.2.4.1節）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Logger } from '@m2office/core';
import type { AppDeps } from '../src/context.js';
import { greetingFacts } from '../src/secretary/facts.js';

test('今日の予定の範囲は、世界標準時のサーバーでも日本時間の 0 時から 24 時間', async () => {
  const before = process.env['TZ'];
  process.env['TZ'] = 'UTC';
  try {
    let range = { from: '', to: '' };
    const deps = {
      connector: { calendar: { list: async (_who: unknown, r: { from: string; to: string }) => { range = r; return []; } } },
      repo: { listPendingApprovals: async () => [] },
    } as unknown as AppDeps;
    await greetingFacts(deps, 't-x', 'u-x', { warn: () => undefined } as unknown as Logger);
    assert.match(range.from, /T15:00:00\.000Z$/);
    assert.equal(Date.parse(range.to) - Date.parse(range.from), 86_400_000);
    assert.ok(Date.parse(range.from) <= Date.now() && Date.now() < Date.parse(range.to));
  } finally {
    if (before === undefined) delete process.env['TZ']; else process.env['TZ'] = before;
  }
});
