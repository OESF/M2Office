/**
 * @file 既定のモデルと費用の計算の単体テスト（仕様書 第20.2.2節・第21.4.1節）。
 *
 * 費用を少なく見せないこと、「そのときの最新」を指す別名を既定にしないことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODELS, MODEL_PRICES, MODEL_PRICE_CHANGES, UNKNOWN_MODEL_PRICE, costJpy, isHotSwapAlias, modelPrice, usdJpy,
  DEFAULT_IMAGE_MODEL, DEFAULT_LIVE_MODEL, imageModel,
} from '../src/index.js';

test('既定のモデルは、値段の分かっているものだけを使う', () => {
  for (const [tier, model] of Object.entries(DEFAULT_MODELS)) {
    assert.ok(MODEL_PRICES[model], `${tier} の既定 ${model} が値段の表に無い`);
  }
});

test('既定に「そのときの最新」を指す別名を使わない（中身が入れ替わる）', () => {
  for (const [tier, model] of Object.entries(DEFAULT_MODELS)) {
    assert.equal(isHotSwapAlias(model), false, `${tier} の既定 ${model} は入れ替わる別名`);
  }
  assert.equal(isHotSwapAlias('gemini-flash-latest'), true);
  assert.equal(isHotSwapAlias('gemini-3.5-flash-lite'), false);
});

test('高速の既定は、標準より高くない', () => {
  const fast = MODEL_PRICES[DEFAULT_MODELS.fast]!;
  const standard = MODEL_PRICES[DEFAULT_MODELS.standard]!;
  assert.ok(fast.inputUsd <= standard.inputUsd && fast.outputUsd <= standard.outputUsd);
});

test('入力と出力を分けて、モデルごとの単価で計算する（仕様書 第21.4.1節）', () => {
  // gemini-3.5-flash-lite: 入力 $0.30 / 出力 $2.50、為替 155 円
  const yen = costJpy('gemini-3.5-flash-lite', 1_000_000, 0);
  assert.equal(yen, Math.round(0.30 * usdJpy() * 10_000) / 10_000);
  // 出力は入力より高い。まとめて数えると実態から外れる
  assert.ok(costJpy('gemini-3.5-flash-lite', 0, 1_000_000) > yen * 8);
});

test('models/ の前置きが付いていても、同じ単価で計算する', () => {
  assert.equal(
    costJpy('models/gemini-3.5-flash-lite', 1000, 1000),
    costJpy('gemini-3.5-flash-lite', 1000, 1000),
  );
});

test('値段の分からないモデルは、最も高い単価で見積もる（少なく見せない）', () => {
  const unknown = costJpy('まだ知らないモデル', 1_000_000, 1_000_000);
  const highest = Math.max(...Object.values(MODEL_PRICES).map((p) => p.inputUsd + p.outputUsd));
  assert.ok(UNKNOWN_MODEL_PRICE.inputUsd + UNKNOWN_MODEL_PRICE.outputUsd >= highest);
  for (const [name, p] of Object.entries(MODEL_PRICES)) {
    assert.ok(unknown >= costJpy(name, 1_000_000, 1_000_000), `${name} より安く見積もっている`);
    // 埋め込みのモデルは出力が無い（入力だけに値段が付く）
    if (!/embedding/.test(name)) assert.ok(p.outputUsd > p.inputUsd, `${name} の出力が入力より安い（表の写し間違い）`);
  }
});

test('既定の見直し（2026-12-09。ADR-0152）: 高性能は gemini-4-hydrogen、音声は gemini-4-live、高速・標準は据え置き', () => {
  assert.equal(DEFAULT_MODELS.fast, 'gemini-3.5-flash-lite');
  assert.equal(DEFAULT_MODELS.standard, 'gemini-3.5-flash-lite');
  assert.equal(DEFAULT_MODELS.advanced, 'gemini-4-hydrogen');
  assert.equal(DEFAULT_LIVE_MODEL, 'gemini-4-live');
  assert.ok(MODEL_PRICES[DEFAULT_LIVE_MODEL], '音声の既定が値段の表に無い');
});

test('日付で変わると告げられた値段は、その日から新しい値段で数える（第20.2.2節）', () => {
  const before = new Date('2026-12-31T23:59:59Z');
  const after = new Date('2027-01-01T00:00:00Z');
  assert.deepEqual(modelPrice('gemini-3.8-flash', before), { inputUsd: 0.75, outputUsd: 3.75 });
  assert.deepEqual(modelPrice('gemini-3.8-flash', after), { inputUsd: 1.50, outputUsd: 7.50 });
  assert.deepEqual(modelPrice('models/gemini-3.8-flash-tts', after), { inputUsd: 1.00, outputUsd: 18.00 });
  assert.ok(costJpy('gemini-3.8-flash', 1_000_000, 1_000_000, after) > costJpy('gemini-3.8-flash', 1_000_000, 1_000_000, before));
  // 変わらないモデルはそのまま。表に無いモデルは null（呼び出す側が高いほうで数える）
  assert.deepEqual(modelPrice('gemini-3.5-flash-lite', after), MODEL_PRICES['gemini-3.5-flash-lite']);
  assert.equal(modelPrice('まだ知らないモデル'), null);
  // 変わった後の値段も、値段の分からないモデルの見積もりを超えない（少なく見せない）
  for (const [name, changes] of Object.entries(MODEL_PRICE_CHANGES)) {
    assert.ok(MODEL_PRICES[name], `${name} は値段の表に無い`);
    for (const c of changes) assert.ok(c.price.inputUsd + c.price.outputUsd <= UNKNOWN_MODEL_PRICE.inputUsd + UNKNOWN_MODEL_PRICE.outputUsd, `${name} の ${c.from} からの値段`);
  }
});

test('為替は環境変数で変えられ、おかしな値は既定に戻す', () => {
  assert.equal(usdJpy({ USD_JPY: '160' }), 160);
  assert.equal(usdJpy({ USD_JPY: '0' }), 155);
  assert.equal(usdJpy({ USD_JPY: 'いくら' }), 155);
  assert.equal(usdJpy({}), 155);
});

test('画像のモデル: 既定は Nano Banana 2.1（終了する gemini-3.1-flash-image を使わない）。MODEL_IMAGE で変えられる', () => {
  const saved = process.env['MODEL_IMAGE'];
  try {
    delete process.env['MODEL_IMAGE'];
    assert.equal(imageModel(), 'gemini-nano-banana-2.1');
    assert.equal(DEFAULT_IMAGE_MODEL, 'gemini-nano-banana-2.1');
    process.env['MODEL_IMAGE'] = '  gemini-next-image  ';
    assert.equal(imageModel(), 'gemini-next-image');
    process.env['MODEL_IMAGE'] = ' ';
    assert.equal(imageModel(), 'gemini-nano-banana-2.1');
  } finally {
    if (saved === undefined) delete process.env['MODEL_IMAGE'];
    else process.env['MODEL_IMAGE'] = saved;
  }
});
