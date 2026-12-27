/**
 * @file ヘルプの「PDF で読む」から開く本の単体テスト（仕様書 第23.8.16節・第6.10.7.3節）。
 *
 * 画面から開ける本がすべて `docs/pdf/` にあり、控え（`books.json`）と同じ中身で、置き場の外を読ませないことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { appPath, helpPdfDir, helpPdfHeaders, OPS_BOOKS, readHelpPdf, type ManualMeta } from '../src/index.js';

test('画面から開ける本はすべて置いてあり、控えの要約値と合う（作り直した PDF と books.json を一緒に入れている）', () => {
  const known = JSON.parse(readFileSync(join(helpPdfDir(), 'books.json'), 'utf8')) as Record<string, { sha256: string }>;
  const manuals = appPath('docs', 'manual');
  const fromManuals = readdirSync(manuals).map((d) => join(manuals, d, 'manual.json')).filter((p) => existsSync(p))
    .map((p) => (JSON.parse(readFileSync(p, 'utf8')) as ManualMeta).pdf).filter((n) => n !== undefined);
  const names = [...OPS_BOOKS.map((b) => b.name), ...fromManuals];
  assert.deepEqual([...names].sort(), Object.keys(known).sort());
  assert.deepEqual(readdirSync(helpPdfDir()).filter((n) => n.endsWith('.pdf')).sort(), [...names].sort(), '使わない PDF を置かない');
  for (const n of names) {
    const pdf = readHelpPdf(helpPdfDir(), n);
    assert.equal(pdf?.subarray(0, 5).toString(), '%PDF-', n);
    assert.equal(createHash('sha256').update(pdf!).digest('hex'), known[n]!.sha256, n);
    assert.ok(pdf!.length < 2_000_000, `${n}: リポジトリに入れるので小さく保つ（書体が丸ごと入っていないか）`);
  }
});

test('置き場の外と PDF 以外は読まない。見出しは日本語の題名で、端末に残させない', () => {
  for (const n of ['../ops-manual/README.md', '../pdf/ops-manual.pdf', 'books.json', 'OPS-MANUAL.pdf', 'none.pdf', '']) assert.equal(readHelpPdf(helpPdfDir(), n), null, n);
  const h = helpPdfHeaders('計算の根拠');
  assert.match(h['content-disposition']!, /^inline; /);
  assert.ok(h['content-disposition']!.includes(encodeURIComponent('計算の根拠.pdf')));
  assert.equal(h['cache-control'], 'private, no-store');
});
