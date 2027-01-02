/**
 * @file 推論に渡す時刻の書き方と、業務の指示の見出しの書き方の単体テスト（仕様書 第9.3.2節・第9.2.5.1節）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentDefinition } from '@m2office/shared';
import * as core from '../src/index.js';
import { localTimes } from '../src/engine/local-times.js';

test('時差つきの日時を、同じ時刻の日本時間にそろえる', () => {
  const got = localTimes([{ start: '2027-01-05T01:00:00Z', end: '2027-01-04T21:30:00.000-05:00', day: '2027-01-05T15:30Z', jst: '2027-01-05T10:00:00+09:00' }]);
  assert.deepEqual(got, [{ start: '2027-01-05T10:00:00+09:00', end: '2027-01-05T11:30:00+09:00', day: '2027-01-06T00:30:00+09:00', jst: '2027-01-05T10:00:00+09:00' }]);
});

test('文章の中の日時・日付だけの値・項目の名前・読めない日時は変えず、元の値も変えない', () => {
  const value = { text: '開始は "2027-01-05T01:00:00Z" です', due: '2027-01-05', '2027-01-05T01:00:00Z': 1, bad: '2027-13-45T01:00:00Z', none: null };
  assert.deepEqual(localTimes(value), value);
  const source = { at: '2027-01-05T01:00:00Z' };
  localTimes(source);
  assert.equal(source.at, '2027-01-05T01:00:00Z');
  assert.equal(localTimes(undefined), undefined);
});

test('業務の指示は、見出しの行に書き方の説明を混ぜない（説明ごと答えに写されるため）', () => {
  const defs = new Map<string, AgentDefinition>();
  const isDef = (v: unknown): v is AgentDefinition => !!v && typeof v === 'object' && typeof (v as AgentDefinition).id === 'string' && Array.isArray((v as AgentDefinition).steps);
  for (const v of Object.values(core).flatMap((x) => (Array.isArray(x) ? x as unknown[] : [x]))) if (isDef(v)) defs.set(v.id, v);
  assert.ok(defs.size > 30, `業務を集められていません（${defs.size}）`);
  for (const def of defs.values()) for (const step of def.steps) {
    if (step.type !== 'agent') continue;
    const mixed = step.instruction.split('\n').filter((l) => /^#{2,4} [^（]+（/.test(l));
    assert.deepEqual(mixed, [], `${def.id} の ${step.id}`);
  }
});
