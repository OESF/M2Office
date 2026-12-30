/**
 * @file 個人設定の確かめの単体テスト（仕様書 第6.5.5節）。知らせの種類は、画面に並ぶものすべてを切れる（後から足した種類が、保存で「入」に戻らない）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_USER_SETTINGS } from '@m2office/shared';
import { validateUserSettings } from '../src/routes/me.js';

test('知らせの種類: どの種類も切れて、切ったまま残る。知らない種類は捨てる', () => {
  const names = Object.keys(DEFAULT_USER_SETTINGS.notifications.kinds);
  assert.ok(names.includes('crmReview') && names.includes('accounting'));
  for (const name of names) {
    const r = validateUserSettings('notifications', { kinds: { [name]: false, unknown: false } }, []) as { value: { kinds: Record<string, boolean> } };
    assert.deepEqual(Object.keys(r.value.kinds).sort(), [...names].sort());
    assert.deepEqual(Object.entries(r.value.kinds).filter(([, on]) => !on).map(([k]) => k), [name]);
  }
});
