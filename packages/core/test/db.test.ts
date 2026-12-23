/**
 * @file 本物の PostgreSQL を使うテストの入口（`db.ts`）のテスト。
 *
 * データベースが無い・移行が足りないときだけ飛ばし、答えないときは飛ばさず失敗にすることを確かめる。
 * 本物のデータベースは使わず、その場で開いた口（ポート）で確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { readdirSync, readFileSync } from 'node:fs';
import { dbSkipReason, type DbNeed } from './db.js';

/** その場で口を開き、終わったら閉じる。 */
async function withServer<T>(onSocket: (s: Socket) => void, run: (url: string) => Promise<T>): Promise<T> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((s) => { sockets.add(s); s.on('error', () => undefined); onSocket(s); });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    return await run(`postgres://u:p@127.0.0.1:${(server.address() as AddressInfo).port}/x`);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((done) => server.close(() => done()));
  }
}

const need = (url: string, ready: DbNeed['ready'] = (c) => c.query('select 1')): DbNeed => ({ url, migration: 272, ready });

/** PostgreSQL の返事（種類の 1 文字・長さ・中身）。 */
const message = (type: string, body: Buffer): Buffer => {
  const head = Buffer.alloc(5);
  head.write(type, 0);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const READY = message('Z', Buffer.from('I'));
const LOGIN_OK = Buffer.concat([message('R', Buffer.alloc(4)), READY]);
const failure = (code: string, text: string): Buffer => message('E', Buffer.from(`SERROR\0C${code}\0M${text}\0\0`));

/** つなぐと受け入れ、問い合わせにはエラーを返すデータベースのふり。 */
const failing = (code: string, text: string) => (s: Socket): void => {
  let first = true;
  s.on('data', () => { s.write(first ? LOGIN_OK : Buffer.concat([failure(code, text), READY])); first = false; });
};

test('データベースが無ければ、わけを付けて飛ばす', async () => {
  const url = await withServer(() => undefined, async (u) => u);
  assert.match(String(await dbSkipReason(need(url))), /動いていません（ECONNREFUSED）/);
});

test('移行が足りなければ、番号を付けて飛ばす', async () => {
  await withServer(failing('42P01', 'relation does not exist'), async (url) => {
    assert.match(String(await dbSkipReason(need(url))), /移行 272 が入っていません/);
  });
  await withServer((s) => { s.on('data', () => s.write(LOGIN_OK)); }, async (url) => {
    assert.match(String(await dbSkipReason(need(url, async () => false))), /移行 272 が入っていません/);
    assert.equal(await dbSkipReason(need(url, async () => true)), false);
  });
});

test('動いているのに答えない・接続の数が足りないときは、飛ばさず失敗にする', async () => {
  await withServer(() => undefined, async (url) => {
    await assert.rejects(dbSkipReason(need(url), 200), /確かめられませんでした/);
  });
  await withServer((s) => { s.once('data', () => s.end(failure('53300', 'too many clients'))); }, async (url) => {
    await assert.rejects(dbSkipReason(need(url)), /too many clients/);
  });
});

test('データベースを使うテストは、読み込むときに自分で確かめず、dbTest を使う', () => {
  const dir = new URL('./', import.meta.url);
  const own = readdirSync(dir).filter((f) => f.endsWith('.test.ts') && f !== 'db.test.ts')
    .filter((f) => /connectionTimeoutMillis|\bdbReady\b/.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(own, []);
});
