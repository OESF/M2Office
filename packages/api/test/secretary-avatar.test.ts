/**
 * @file 秘書のアバターの既定の単体テスト（仕様書 第6.1.3節・第6.7.4.4節）。
 *
 * 選んでいない人に見本の先頭が出ること、選んだ見本と上げた画像がそのまま出ることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { AVATAR_PRESETS, DEFAULT_AVATAR, effectiveAvatar, presetAvatarUrl } from '@m2office/shared';
import { secretaryAvatarUrl } from '../src/routes/dashboard.js';

test('選んでいない人・いまは無い見本を選んでいた人には、見本の先頭を出す', () => {
  assert.equal(DEFAULT_AVATAR, 'preset:secretary1');
  assert.equal(effectiveAvatar(''), DEFAULT_AVATAR);
  assert.equal(effectiveAvatar('preset:nobody'), DEFAULT_AVATAR);
  assert.equal(secretaryAvatarUrl('u1', ''), '/avatars/secretary1.png');
});

test('選んだ見本と、上げた画像はそのまま出す', () => {
  assert.equal(effectiveAvatar('preset:secretary5'), 'preset:secretary5');
  assert.equal(effectiveAvatar('file:abc'), 'file:abc');
  assert.equal(secretaryAvatarUrl('u 1', 'file:abc'), '/v1/admin/dashboard/people/u%201/secretary-avatar');
});

test('見本の画像は、すべて置いてある（無いと、選んだ顔が既定の顔に替わる）', () => {
  for (const a of AVATAR_PRESETS) {
    const file = new URL(`../../web/public${presetAvatarUrl(`preset:${a.id}`)}`, import.meta.url);
    assert.ok(existsSync(file), `${a.id} の画像が無い`);
  }
});
