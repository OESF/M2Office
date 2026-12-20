/**
 * @file 上限の置き方のテスト（仕様書 第20.2.7節、ADR-0187）。細かい上限を足し戻さないことと、切れた答え・長い文書の扱いを確かめる。
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { readContract } from '../src/contracts/extract.js';
import { extractPdfText } from '../src/files/pdf.js';
import { ocrPages } from '../src/files/ocr-pages.js';
import { MATERIAL_CHARS, MATERIAL_CHARS_LOCAL, material, materialParts } from '../src/llm/material.js';
import type { LlmProvider, LlmRequest, LlmResponse } from '../src/llm/provider.js';
import { CUT_NOTE, LlmCutOffError, settleLlm } from '../src/llm/settle.js';
import { AI_WAIT_MS, aiWait } from '../src/llm/wait.js';
import { readOrder } from '../src/sales-docs/extract.js';

const ROOT = new URL('../../', import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.ts$/.test(e.name) ? [join(dir, e.name)] : []));
}
const all = ['core', 'api', 'worker'].flatMap((p) => sources(join(ROOT, p, 'src'))).map((f) => ({ f: f.slice(ROOT.length), text: readFileSync(f, 'utf8') }));

test('AI の出力の上限を、どこからも渡さない（鍵の確かめを除く）', () => {
  const hit = all.filter(({ f, text }) => /maxOutputTokens\s*[:,?]|max_tokens\s*:|max_completion_tokens/.test(text) && f !== 'core/src/secrets/gemini-check.ts').map((x) => x.f);
  assert.deepEqual(hit, [], '長さは頼み方で決める。上限を渡すと、考える量しだいで答えが空になる');
});

test('AI に渡す文書・メールを、決まった字数で黙って切らない（切るなら material を使う）', () => {
  const hit = all.flatMap(({ f, text }) => text.split('\n').flatMap((l, i) => {
    const m = /(?:データ|本文|契約書|調べた)[^`]*`?[^\n]*\b(?:text|body|prose|research)\.slice\(0, ?([\d_]+)\)/.exec(l);
    return m && Number(m[1]!.replace(/_/g, '')) >= 1_000 ? [`${f}:${i + 1}`] : [];
  }));
  assert.deepEqual(hit, []);
});

/** 決まった答えを順に返す推論。 */
function scripted(answers: LlmResponse[], name = 'gemini') {
  const asked: LlmRequest[] = [];
  const llm: LlmProvider = { name, complete: async (r) => { asked.push(r); return answers[Math.min(asked.length, answers.length) - 1]!; } };
  return { llm: settleLlm(llm), asked };
}
const ask: LlmRequest = { tier: 'fast', messages: [{ role: 'user', content: '頼み' }] };
const res = (text: string, finishReason = 'stop'): LlmResponse => ({ text, tokensUsed: 5, finishReason });

test('切れた答え: 空は失敗、途中の JSON は 1 度だけ頼み直す、文章は切れたことを添える', async () => {
  await assert.rejects(scripted([res('', 'length')]).llm.complete(ask), LlmCutOffError);

  const again = scripted([res('```json\n{"a": [1, 2', 'length'), res('{"a": [1, 2]}')]);
  const r = await again.llm.complete(ask);
  assert.equal(r.text, '{"a": [1, 2]}');
  assert.equal(r.tokensUsed, 10, '頼み直した分も数える');
  assert.equal(again.asked.length, 2);

  const never = scripted([res('{"a": [1', 'length')]);
  await assert.rejects(never.llm.complete(ask), LlmCutOffError);
  assert.equal(never.asked.length, 2, '頼み直すのは 1 度だけ');

  assert.equal((await scripted([res('書きかけの文', 'MAX_TOKENS')]).llm.complete(ask)).text, `書きかけの文${CUT_NOTE}`);
  assert.equal((await scripted([res('', 'stop')]).llm.complete(ask)).text, '', '切れたのでなければ、そのまま渡す');
});

test('切れた答え: 道具の呼び出しが届いていれば、それを使う。包んでも、ほかの操作はそのまま使える', async () => {
  class Inner implements LlmProvider {
    readonly name = 'gemini';
    calls = [{ id: '1', name: 'x', args: {} }];
    async complete(): Promise<LlmResponse> { return res('ok'); }
    async completeTools() { return { ...res('', 'length'), toolCalls: this.calls }; }
    async embed() { return { vectors: [[this.calls.length]], model: 'm', inputTokens: 1 }; }
  }
  const inner = new Inner();
  const llm = settleLlm(inner);
  assert.equal(llm.name, 'gemini');
  assert.equal((await llm.completeTools!({ tier: 'fast', messages: [], tools: [] })).toolCalls.length, 1);
  assert.deepEqual((await llm.embed!({ kind: 'query', items: [] })).vectors, [[1]]);
  inner.calls = [];
  await assert.rejects(llm.completeTools!({ tier: 'fast', messages: [], tools: [] }), LlmCutOffError);
});

test('待つ時間: 10 分。Node.js の 5 分の決まりより長く待つ部品が、いまの Node.js で効く', async () => {
  assert.equal(AI_WAIT_MS, 600_000);
  const server = createServer((_q, r) => { setTimeout(() => r.end('ok'), 2_500); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { signal: _s, ...short } = aiWait(500);
    assert.ok('dispatcher' in short, '通信の部品を作れる');
    // 合図（signal）を外しても、部品に渡した時間で切れる ＝ 渡した時間が効いている
    await assert.rejects(fetch(url, short), (e: unknown) => /HEADERS_TIMEOUT/.test(String((e as { cause?: { code?: string } }).cause?.code)));
    assert.equal(await (await fetch(url, aiWait())).text(), 'ok');
  } finally { server.closeAllConnections(); server.close(); }
});

test('材料: 終わりまで渡し、超えたときだけ切って、切ったことを書く', () => {
  const long = 'あ'.repeat(MATERIAL_CHARS);
  assert.equal(material(long), long);
  assert.match(material(`${long}い`), /先頭の 200,000 字だけを読みました（全 200,001 字）/);
  assert.match(material('あ'.repeat(MATERIAL_CHARS_LOCAL + 1), { name: 'local' }), /先頭の 30,000 字/);
  const p = materialParts(Array.from({ length: 900 }, (_, i) => `${i} ${'い'.repeat(98)}`).join('\n'), { name: 'local' });
  assert.ok(p.parts.length > 1 && p.parts.every((x) => x.length <= MATERIAL_CHARS_LOCAL));
  assert.match(p.parts.at(-1)!, /^899 /m, '最後まで入る');
  assert.equal(p.note, '');
});

const filler = Array.from({ length: 900 }, (_, i) => `第${i + 1}条（一般）この条は、ほかの条と同じく、当事者が誠実に協議して定めるものとし、必要に応じて別に書面で定める。`).join('\n');
const contractText = `業務委託契約書\n株式会社みほん（甲）と株式会社サンプル（乙）\n${filler}\n第999条（更新）期間の満了の 3 か月前までに申し出がなければ、1 年更新する。`;

/** 渡された文の中に書かれていることだけを答える推論。 */
const reader = (name: string, seen: string[]): LlmProvider => ({
  name,
  complete: async (r) => {
    const t = r.messages.at(-1)!.content;
    seen.push(t);
    const renew = t.includes('第999条（更新）');
    return res(JSON.stringify({
      party: t.includes('株式会社サンプル') ? '株式会社サンプル' : '', kind: t.includes('業務委託契約書') ? 'outsourcing' : 'other', title: '', signedOn: null, startOn: null, endOn: null,
      autoRenew: renew, renewMonths: renew ? 12 : null, noticeRule: renew ? '第999条 満了の 3 か月前まで' : '', noticeDays: renew ? 90 : null,
    }));
  },
});

test('契約書: 30,000 字より後に書かれた更新の条件を読む。分けて読むローカル AI でも同じ', async () => {
  assert.ok(contractText.length > 40_000);
  for (const name of ['gemini', 'local']) {
    const seen: string[] = [];
    const r = await readContract(reader(name, seen), contractText, '株式会社みほん', '2026-12-20');
    assert.deepEqual([r.party, r.kind, r.autoRenew, r.noticeDays, r.renewMonths, r.note], ['株式会社サンプル', 'outsourcing', true, 90, 12, undefined], name);
    assert.equal(seen.length > 1, name === 'local');
  }
});

test('注文書: 分けて読んでも、品目をすべてつなぐ', async () => {
  const llm: LlmProvider = {
    name: 'local',
    complete: async (r) => {
      const names = [...r.messages.at(-1)!.content.matchAll(/^品目(\d+) /gm)].map((m) => m[1]);
      return res(JSON.stringify({ party: { name: names.includes('1') ? '株式会社サンプル' : '' }, items: names.map((n) => ({ name: `品目${n}`, quantity: 1, unitPrice: 100 })) }));
    },
  };
  const text = `注文書\n${Array.from({ length: 700 }, (_, i) => `品目${i + 1} ${'ー'.repeat(60)}`).join('\n')}`;
  const r = await readOrder(llm, text, '株式会社みほん', '2026-12-20');
  assert.equal(r.party.name, '株式会社サンプル');
  assert.ok(r.items.length >= 100, `${r.items.length} 件`);
});

test('文字の無い PDF: 10 ページずつ、終わりまで読み取る', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 25; i++) doc.addPage([200, 200]);
  const sizes: number[] = [];
  const r = await ocrPages(await doc.save(), Array.from({ length: 25 }, (_, i) => i + 1), async (q) => {
    const n = (await extractPdfText(q.bytes)).pageCount;
    sizes.push(n);
    return `${n} ページ`;
  });
  assert.deepEqual(sizes.sort((a, b) => b - a), [10, 10, 5]);
  assert.equal(r?.pages.length, 25);
  assert.equal(r?.text, '10 ページ\n\n10 ページ\n\n5 ページ', '元の順につなぐ');
});
