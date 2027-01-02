/**
 * @file 推論に見せない引数の単体テスト（仕様書 第9.3.2節「見せない引数」）。
 *
 * クルーとの約束で消せない引数を、推論には見せず、渡されれば受け取ることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_TOOLS, toolSpecOf } from '../src/index.js';
import { offeredArgs, validateToolArgs } from '../src/tools/registry.js';

const orders = BUILTIN_TOOLS.find((t) => t.name === 'inventory.orders')!;

test('見せない引数は、推論に渡す定義に入らない', () => {
  assert.deepEqual(offeredArgs(orders).map(([k]) => k), ['item']);
  assert.deepEqual(Object.keys((toolSpecOf(orders).parameters as { properties: object }).properties), ['item']);
  assert.doesNotMatch(orders.description, /late/);
});

test('見せない引数も、クルーが渡せば受け取り、型は確かめる', () => {
  assert.deepEqual(validateToolArgs(orders.args!, { late: true }), []);
  assert.equal(validateToolArgs(orders.args!, { late: 'はい' }).length, 1);
});

test('必須の引数には、見せない印を付けない', () => {
  for (const t of BUILTIN_TOOLS) for (const k of t.args?.required ?? []) assert.notEqual(t.args!.properties[k]?.retired, true, `${t.name} の ${k}`);
});
