/**
 * @file 鍵の貼り間違いを防ぐ確かめ（仕様書 第20.4.6節「画面に出さない値の尋ね方」・第23.8.14節）。
 *
 * 2026-12-19 に、画面に何も出ない問いへ同じ鍵を 6 回貼り、つながった鍵が保存された。セットアップのスクリプトの部品
 * （deploy/shared/ask-secret.sh）と、画面の側の確かめ（geminiKeyProblem）の両方で、つながった鍵を断ることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGeminiText, geminiKeyProblem } from '../src/index.js';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const lib = join(root, 'deploy/shared/ask-secret.sh');
/** 見本の鍵（本物ではない。2026-05-28 からの形に似せた 53 字）。 */
const KEY = `AQ.${'x1'.repeat(23)}GOOD`;
const REFUSED = `AQ.${'x1'.repeat(23)}BADD`;

/** 部品を読み込んで 1 つ尋ね、出た言葉と決まった値を返す。 */
function ask(input: string, opts: { def?: string; kind?: string; url?: string } = {}): Promise<{ out: string; value: string }> {
  const script = `set -euo pipefail
info() { printf '  %s\\n' "$*"; }; warn() { printf '注意: %s\\n' "$*"; }; die() { printf 'エラー: %s\\n' "$*"; exit 1; }
. "$1"; ask_secret V 'テストの鍵' "$2" "$3"; printf '<<%s>>' "$V"`;
  return new Promise((resolve, reject) => {
    const p = execFile('bash', ['-c', script, '_', lib, opts.def ?? '', opts.kind ?? ''], { env: { ...process.env, M2O_GEMINI_CHECK_URL: opts.url ?? 'http://127.0.0.1:1/' } }, (err, stdout) => {
      const m = /<<(.*)>>$/s.exec(stdout);
      if (err || !m) reject(err ?? new Error(stdout));
      else resolve({ out: stdout.slice(0, m.index), value: m[1]! });
    });
    p.stdin!.end(input);
  });
}

test('セットアップの問い: 画面に出ないことを先に伝え、つながった値は受け付けずに尋ね直す', async () => {
  const r = await ask(`${KEY.repeat(6)}\n${KEY}\n`);
  assert.ok(r.out.indexOf('貼っても画面には何も出ません') < r.out.indexOf('受け付けません'), '入れる前に伝える');
  assert.match(r.out, /同じ値が 6 回つながっています/);
  assert.match(r.out, /受け取りました（53 字、末尾 GOOD）/);
  assert.equal(r.value, KEY);
  assert.ok(!r.out.includes(KEY), '値そのものは出さない');
});

test('セットアップの問い: 貼り付けの印と前後の空白を除き、途中の空白は断る。短い合言葉の末尾は出さない', async () => {
  assert.equal((await ask(`\u001b[200~ ${KEY} \u001b[201~\n`)).value, KEY);
  const r = await ask('abc def-ghi\nabcdefgh12\n');
  assert.match(r.out, /途中に空白/);
  assert.match(r.out, /受け取りました（10 字）/);
  assert.equal(r.value, 'abcdefgh12');
});

test('セットアップの問い: Enter は前の値のまま、「-」は空。前の値がつながっていれば使わない', async () => {
  assert.equal((await ask('\n', { def: 'abcdefgh12' })).value, 'abcdefgh12');
  assert.equal((await ask('-\n', { def: 'abcdefgh12' })).value, '');
  const r = await ask('\n', { def: KEY.repeat(6), kind: 'gemini' });
  assert.match(r.out, /いま入っている値は使えません（同じ値が 6 回つながっています）/);
  assert.equal(r.value, '');
});

test('セットアップの Gemini の鍵: Google が断れば尋ね直し、通れば受け取る。届かなければ止めずに進む', async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const k = String(req.headers['x-goog-api-key'] ?? '');
    seen.push(k);
    res.statusCode = k.endsWith('GOOD') ? 200 : 401;
    res.end('{}');
  });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const r = await ask(`${REFUSED}\n${KEY}\n`, { kind: 'gemini', url });
    assert.match(r.out, /Google がこの鍵を認めませんでした/);
    assert.match(r.out, /使えます/);
    assert.equal(r.value, KEY);
    assert.deepEqual(seen, [REFUSED, KEY]);
  } finally { server.close(); }
  const off = await ask(`${KEY}\n`, { kind: 'gemini' });
  assert.match(off.out, /確かめられませんでした/);
  assert.equal(off.value, KEY);
});

test('セットアップのスクリプト: 画面に出さない値は、どちらの形もこの部品で尋ねる', () => {
  for (const f of ['deploy/vps/setup.sh', 'deploy/onsite/setup.sh']) {
    const body = readFileSync(join(root, f), 'utf8');
    assert.match(body, /shared\/ask-secret\.sh/);
    assert.doesNotMatch(body, /read -rs/, `${f} に、何も伝えない問いを残さない`);
    assert.match(body, /ask_secret GEMINI_API_KEY .* gemini$/m);
  }
});

test('画面で入れる鍵: どちらの形の鍵も受け付け、つながった鍵・空白・長さの違いを断る', () => {
  assert.equal(geminiKeyProblem(KEY), null, '「.」を含む新しい形');
  assert.equal(geminiKeyProblem(`AIza${'Ab3'.repeat(11)}xy`), null, '前からの形');
  assert.match(geminiKeyProblem(KEY.repeat(2)) ?? '', /2 回つながって/);
  assert.match(geminiKeyProblem(KEY.repeat(6)) ?? '', /6 回つながって/, '長さの違いより先に、つながったことを伝える');
  assert.match(geminiKeyProblem(`${KEY.slice(0, 20)} ${KEY.slice(20)}`) ?? '', /空白/);
  assert.match(geminiKeyProblem('AQ.short') ?? '', /8 字/);
});

test('Google の断りは、次にすることが分かる日本語にする。知らない理由はそのまま返す', async () => {
  let message = 'API key not valid. Please pass a valid API key.';
  const server = createServer((_req, res) => { res.statusCode = 400; res.end(JSON.stringify({ error: { message } })); });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const refused = await checkGeminiText(KEY, 'm', base);
    assert.ok(!refused.ok && /Google がこの鍵を認めませんでした/.test(refused.error));
    message = 'Quota exceeded';
    const other = await checkGeminiText(KEY, 'm', base);
    assert.ok(!other.ok && other.error === 'Quota exceeded');
  } finally { server.close(); }
});
