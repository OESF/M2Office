/**
 * @file 確認の画面に、道具の引数の内部の名前（`in`・`won` など）を出さないことの確かめ（仕様書 第9.4節）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_TOOLS } from '../src/index.js';
import { hasChoiceLabels } from '../src/engine/choice-labels.js';
import { describeCall } from '../src/engine/describe-call.js';

test('選択肢のある道具は、確認の画面に日本語で出せる（並べ忘れが無い）', () => {
  const missing: string[] = [];
  for (const t of BUILTIN_TOOLS) {
    // 読むだけの道具と下書きは確認に出ない。prepare のある道具は、中身を自分で組み立てる
    if (t.risk === 'read' || t.risk === 'draft' || t.prepare) continue;
    for (const [arg, spec] of Object.entries(t.args?.properties ?? {})) {
      const values = ((spec as { enum?: unknown[] }).enum ?? []).filter((v): v is string => typeof v === 'string' && /^[a-z]/.test(v));
      if (values.length === 0 || hasChoiceLabels(t.name, arg, values)) continue;
      // describe-call.ts に行のある道具は、その行が言葉にする
      if (values.some((v) => describeCall({ name: t.name, args: { [arg]: v } }).split(/[*:／ \n]+/).includes(v))) missing.push(`${t.name}.${arg}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('内部の名前ではなく日本語で出し、人が書いた文はそのまま出す', () => {
  assert.match(describeCall({ name: 'rules.make', args: { kind: 'expense' } }), /旅費と経費/);
  assert.match(describeCall({ name: 'inventory.move', args: { kind: 'in', item: 'in-line 用の部品' } }), /入庫／in-line 用の部品$/);
});

test('参加者のいない予定では、招待を送ると言わない', () => {
  const at = { title: '資料作り', start: '2026-12-28T14:00:00+09:00', end: '2026-12-28T15:00:00+09:00' };
  assert.match(describeCall({ name: 'calendar.create', args: at }), /^\*\*予定を登録します\*\*/);
  assert.match(describeCall({ name: 'calendar.create', args: { ...at, attendees: ['a@alpha.example'] } }), /招待を送ります.*参加者 a@alpha\.example/);
});
