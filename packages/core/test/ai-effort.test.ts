/**
 * @file 仕事ごとの考える量の単体テスト（仕様書 第20.2.8.3節、ADR-0243）。
 * モデルごとの読み替え、渡さないモデル、窓口に届く形、どの仕事に何を渡すかを、窓口の見本で確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DEFAULT_MODELS, MODEL_PRICES, OpenAiCompatibleProvider, defaultGeminiModels, thinkingLevel, type LlmEffort } from '../src/index.js';
import { passStations } from '../src/expenses/passes.js';
import { rewriteColumn } from '../src/columns/writer.js';
import { askAdvice } from '../src/accounting/advice.js';

/** 届いた本文を覚える窓口。`busy` のモデルは混んでいると断る。 */
async function gateway(busy: string[] = []) {
  const got: { url: string; body: Record<string, any> }[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += String(c); });
    req.on('end', () => {
      const body = JSON.parse(raw) as Record<string, any>;
      const url = req.url ?? '';
      got.push({ url, body });
      const model = String(body['model'] ?? decodeURIComponent(url.split('/models/')[1]?.split(':')[0] ?? ''));
      res.writeHead(busy.includes(model) ? 503 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(url.includes(':generateContent')
        ? { candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: 'STOP' }] }
        : { choices: [{ message: { content: '{"body":"本文","description":"説明"}' }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  return { got, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1beta/openai`, close: () => server.close() };
}

test('考える量: モデルが受け付ける値に読み替え、分からないモデルと軽いモデルには渡さない', () => {
  assert.equal(thinkingLevel('gemini-helium', 'minimal'), 'minimal');
  assert.equal(thinkingLevel('models/gemini-helium', 'medium'), 'medium');
  for (const m of ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash']) {
    assert.equal(thinkingLevel(m, 'minimal'), 'low', `${m} は minimal を断る`);
    assert.equal(thinkingLevel(m, 'high'), 'high');
  }
  assert.equal(thinkingLevel('gemini-helium', undefined), undefined);
  for (const m of [DEFAULT_MODELS.fast, DEFAULT_MODELS.standard, 'qwen3:8b', '', 'constructor']) assert.equal(thinkingLevel(m, 'low' as LlmEffort), undefined, m);
  assert.ok(thinkingLevel(DEFAULT_MODELS.advanced, 'low'), '既定の高性能のモデルは、考える量を受け付ける');
  assert.ok(MODEL_PRICES[DEFAULT_MODELS.advanced], '既定の高性能のモデルの値段が表に無い');
});

test('考える量: 窓口ごとの言い方で届く。重さを渡さなければ何も足さず、軽いモデルに退避したら外す', async () => {
  const api = await gateway(['gemini-4-hydrogen']);
  try {
    const messages = [{ role: 'user' as const, content: 'x' }];
    const p = new OpenAiCompatibleProvider('k', { ...defaultGeminiModels(), advanced: 'gemini-helium' }, api.base);
    await p.complete({ tier: 'advanced', effort: 'medium', messages });
    await p.complete({ tier: 'advanced', messages });
    await p.complete({ tier: 'standard', effort: 'low', messages });
    assert.deepEqual(api.got.map((g) => g.body['reasoning_effort']), ['medium', undefined, undefined]);

    api.got.length = 0;
    await p.extractFromImage({ bytes: new Uint8Array([1]), mimeType: 'image/png', prompt: 'x', tier: 'advanced', effort: 'low' });
    await p.extractFromImage({ bytes: new Uint8Array([1]), mimeType: 'image/png', prompt: 'x' });
    await p.transcribeAudio({ bytes: new Uint8Array([1]), kind: 'wav', range: null, hints: [], speakers: [], previous: '', effort: 'low' });
    assert.deepEqual(api.got.map((g) => g.body['generationConfig']), [
      { responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'LOW' } },
      { responseMimeType: 'application/json' },
      { thinkingConfig: { thinkingLevel: 'LOW' } },
    ]);

    api.got.length = 0;
    const old = new OpenAiCompatibleProvider('k', { fast: 'gemini-3.5-flash-lite', standard: 'gemini-3.5-flash-lite', advanced: 'gemini-4-hydrogen' }, api.base);
    await old.complete({ tier: 'advanced', effort: 'minimal', messages });
    assert.deepEqual(api.got.map((g) => [g.body['model'], g.body['reasoning_effort']]), [['gemini-4-hydrogen', 'low'], ['gemini-3.5-flash-lite', undefined]]);
  } finally { api.close(); }
});

test('考える量: 軽い仕事だけを下げ、間違いの害が大きい会計の相談と定期券の区間では下げない', async () => {
  const api = await gateway();
  try {
    const p = new OpenAiCompatibleProvider('k', { ...defaultGeminiModels(), advanced: 'gemini-helium' }, api.base);
    const level = async (run: () => Promise<unknown>) => { api.got.length = 0; await run().catch(() => undefined); return [api.got[0]?.body['model'], api.got[0]?.body['reasoning_effort']]; };
    assert.deepEqual(await level(() => passStations(p, { from: '甲', to: '乙', via: '' })), ['gemini-helium', undefined]);
    assert.deepEqual(await level(() => rewriteColumn(p, { title: '題', body: '本文', description: '' }, '短く', '')), ['gemini-helium', 'medium']);
    assert.deepEqual(await level(() => askAdvice(p, { month: '2026-12', closed: true, facts: [], shape: {} as never, cash: 0, notes: [], business: '', question: '', now: new Date() })), ['gemini-helium', undefined]);
  } finally { api.close(); }
});
