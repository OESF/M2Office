/**
 * @file スマホで最後に開いた棚の倉庫を覚える部品（仕様書 第29.25.3節）の単体テスト。
 *
 * 会社ごとに分けて覚えることと、保存できないブラウザーでも止まらないことを確かめる。
 */

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { lastWarehouse, rememberWarehouse } from '../src/inventory-place.js';

const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const use = (value: unknown) => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true });
afterEach(() => { if (original) Object.defineProperty(globalThis, 'localStorage', original); else delete (globalThis as { localStorage?: unknown }).localStorage; });

test('最後に開いた棚の倉庫を、会社ごとに覚える', () => {
  const kept = new Map<string, string>();
  use({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } });
  assert.ok(!lastWarehouse('t1'));
  rememberWarehouse('t1', '本店');
  rememberWarehouse('t2', '倉庫');
  rememberWarehouse('t1', '支店');
  assert.equal(lastWarehouse('t1'), '支店');
  assert.equal(lastWarehouse('t2'), '倉庫');
});

test('保存できないブラウザーでは覚えないだけで、止まらない', () => {
  const fail = () => { throw new Error('使えません'); };
  use({ getItem: fail, setItem: fail });
  assert.doesNotThrow(() => rememberWarehouse('t1', '本店'));
  assert.ok(!lastWarehouse('t1'));
});
