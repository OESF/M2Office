/**
 * @file 受付係の口の形の決め方の単体テスト（仕様書 第56.10節）。
 *
 * 声の大きさと帯ごとの強さから口の開きと明るさを出し、あ・い・う・え・お を決めることを、作った音の分布で確かめる。
 * 開きの段（少し・小さく・大きく）で絵を選ぶことも確かめる。
 * あわせて、写真の人物ごとに 13 枚の絵がそろっていること（欠けると、口を動かしたときに顔が消える）、3D の人物の重さ・表情・利用の許し（第56.26節）と、
 * 知らない人物を既定の人物にすることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { RECEPTIONIST_FALLBACK, RECEPTIONIST_FRAMES, RECEPTIONIST_PRESETS, receptionistOf } from '@m2office/shared';
import { VoiceNormalizer, mouthFromFeatures, mouthShape, mouthWeights, voiceFeatures } from '../src/receptionist-voice.js';

const RATE = 24_000;
const BINS = 512;

/** 基本の高さ f0 の倍音が並び、その強さが共鳴（f1・f2）の近くで高くなる声の分布（dB）。 */
function voiced(f0: number, f1: number, f2: number): Float32Array {
  const db = new Float32Array(BINS).fill(-100);
  const hz = RATE / 2 / BINS;
  const env = (f: number) => Math.max(-20 - Math.abs(f - f1) / 25, -24 - Math.abs(f - f2) / 30, -60);
  for (let h = f0; h < 4000; h += f0) db[Math.round(h / hz)] = env(h) + 6 * Math.log2(1000 / h);
  return db;
}

test('声の手がかり: 「あ」は「う」より開き、「い」は「う」より明るい（基本の高さ 220 Hz の女性の声）', () => {
  const a = voiceFeatures(voiced(220, 850, 1300), RATE, 0.2);
  const i = voiceFeatures(voiced(220, 330, 2500), RATE, 0.2);
  const u = voiceFeatures(voiced(220, 360, 1400), RATE, 0.2);
  assert.ok(a.open > u.open, `開き: あ ${a.open} う ${u.open}`);
  assert.ok(i.bright > u.bright, `明るさ: い ${i.bright} う ${u.bright}`);
  assert.ok(voiceFeatures(voiced(220, 850, 1300), RATE, 0.4).open > a.open, '大きな声ほど開く');
});

test('口の形: 開きと明るさの外れから、5 つの形を決める', () => {
  assert.equal(mouthFromFeatures({ open: 1, bright: 0 }), 'a');
  assert.equal(mouthFromFeatures({ open: 1, bright: 1.5 }), 'e');
  assert.equal(mouthFromFeatures({ open: 1, bright: -1 }), 'o');
  assert.equal(mouthFromFeatures({ open: -1, bright: 1 }), 'i');
  assert.equal(mouthFromFeatures({ open: -1, bright: -1 }), 'u');
});

test('口の形の段: あ・え・お は大きく開いた時だけ大きな口、とても閉じていれば少し開いた口', () => {
  assert.equal(mouthShape({ open: 1.5, bright: 0 }), 'a');
  assert.equal(mouthShape({ open: 0.4, bright: 0 }), 'a1');
  assert.equal(mouthShape({ open: 0.4, bright: 1.5 }), 'e1');
  assert.equal(mouthShape({ open: 0.4, bright: -1 }), 'o1');
  assert.equal(mouthShape({ open: -0.3, bright: 1 }), 'i');
  assert.equal(mouthShape({ open: -1, bright: 1 }), 'i1');
  assert.equal(mouthShape({ open: -1, bright: -1 }), 's');
  assert.equal(mouthShape({ open: -2, bright: 1.5 }), 's');
});

test('声のふだん: 同じ声が続くとふだんに寄り、外れが小さくなる', () => {
  const n = new VoiceNormalizer();
  const f = { open: 0, bright: 0 };
  const first = n.next(f);
  let z = first;
  for (let k = 0; k < 300; k++) z = n.next(f);
  assert.ok(Math.abs(z.open) < Math.abs(first.open) / 10, `${first.open} → ${z.open}`);
});

test('3D の人物の口: 声が無ければ閉じ、開きと明るさに近い形がいちばん大きくなる', () => {
  const top = (open: number, bright: number) => Object.entries(mouthWeights({ open, bright })).sort((a, b) => b[1] - a[1])[0]![0];
  assert.deepEqual(Object.values(mouthWeights(null)), [0, 0, 0, 0, 0]);
  assert.deepEqual([top(1, 0.2), top(0.5, 1.5), top(0.5, -1.1), top(-0.8, 1), top(-0.8, -0.7)], ['aa', 'ee', 'oh', 'ih', 'ou']);
  const sum = (open: number) => Object.values(mouthWeights({ open, bright: 0 })).reduce((a, b) => a + b, 0);
  assert.ok(sum(1) > sum(-1), '大きな声ほど大きく開く');
  for (const open of [-9, 0, 9]) for (const bright of [-9, 0, 9]) for (const w of Object.values(mouthWeights({ open, bright }))) assert.ok(w >= 0 && w <= 1, `${open} ${bright} → ${w}`);
});

test('写真の受付係は、どれも 13 枚の絵がそろい、1 枚 200 KB を超えない', () => {
  for (const p of RECEPTIONIST_PRESETS.filter((x) => x.kind === 'photo')) {
    const dir = new URL(`../public/receptionists/${p.id}/`, import.meta.url);
    for (const f of RECEPTIONIST_FRAMES) {
      const file = new URL(`${f}.jpg`, dir);
      assert.ok(existsSync(file), `${p.id}/${f}.jpg が無い`);
      assert.ok(statSync(file).size <= 200_000, `${p.id}/${f}.jpg が大きすぎる`);
    }
  }
});

test('3D の受付係は、20 MB までの VRM 1.0 で、口と目の表情がそろい、配り直しと商用の利用が許され、連絡先が入っていない', () => {
  for (const p of RECEPTIONIST_PRESETS.filter((x) => x.kind === 'vrm')) {
    const dir = new URL(`../public/receptionists/${p.id}/`, import.meta.url);
    assert.ok(statSync(new URL('poster.jpg', dir)).size <= 200_000, `${p.id}/poster.jpg が大きすぎる`);
    const bytes = readFileSync(new URL('model.vrm', dir));
    assert.ok(bytes.length <= 20_000_000, `${p.id}/model.vrm が大きすぎる`);
    assert.equal(bytes.toString('latin1', 0, 4), 'glTF');
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))) as { extensions: { VRMC_vrm?: { meta: Record<string, unknown>; expressions: { preset: Record<string, unknown> } } } };
    const vrm = gltf.extensions.VRMC_vrm;
    assert.ok(vrm, 'VRM 1.0 でない');
    for (const e of ['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'relaxed']) assert.ok(vrm.expressions.preset[e], `表情 ${e} が無い`);
    assert.deepEqual(
      [vrm.meta['avatarPermission'], vrm.meta['commercialUsage'], vrm.meta['allowRedistribution'], vrm.meta['modification']],
      ['everyone', 'corporation', true, 'allowModificationRedistribution'],
    );
    assert.doesNotMatch(JSON.stringify(vrm.meta), /@/, '連絡先のメールアドレスが入っている');
  }
});

test('受付係の人物: 既定は 3D の人物。知らない ID（なくしたイラストの人物など）も既定にする。代わりの人物は写真', () => {
  assert.equal(RECEPTIONIST_PRESETS[0]!.kind, 'vrm');
  assert.equal(receptionistOf('illust-a').id, RECEPTIONIST_PRESETS[0]!.id);
  assert.equal(receptionistOf('photo2').id, 'photo2');
  assert.equal(receptionistOf(RECEPTIONIST_FALLBACK).kind, 'photo');
  // 会社の絵（第56.31.2節）は、用意した人物の並びには入れない
  assert.equal(receptionistOf('image').kind, 'still');
  assert.ok(!RECEPTIONIST_PRESETS.some((p) => p.id === 'image'));
});
