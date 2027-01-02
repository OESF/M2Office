/**
 * @file 接続の置き場（`createPool`・`watchPool`）の単体テスト。
 * データベースの起動し直しで接続が切れても、プロセスが例外で落ちず、警告を残し、次の問い合わせでつなぎ直すことを確かめる。
 * 本物のデータベースは使わず、node-postgres の置き場に見本の接続を差し込む。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { createLogger, createPool, describePoolError, installPoolLogger, watchPool, type Logger } from '../src/index.js';
import { openConnections, SHARED_MAX } from '../src/repository/pool.js';
import { dbTest } from './db.js';

/** 書いたログの行を手元に貯めるロガー。 */
function capture(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const log = createLogger({ service: 'test', level: 'debug', format: 'json', write: (line) => lines.push(line) });
  return { log, lines };
}

/** データベースの起動し直しで切られたときと同じ形の失敗。 */
function terminated(): Error {
  return Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' });
}

/** node-postgres の接続の見本。つなぐ・問い合わせる・閉じるだけを行い、作った数を数える。 */
function fakeClientClass() {
  const made: FakeClient[] = [];
  class FakeClient extends EventEmitter {
    readonly id = made.length + 1;
    _queryable = true;
    _ending = false;
    constructor() {
      super();
      made.push(this);
    }
    connect(cb: (err?: Error) => void): void {
      setImmediate(() => cb());
    }
    query(_text: string, _values: unknown, cb: (err: Error | undefined, res: { rows: { id: number }[] }) => void): void {
      setImmediate(() => cb(undefined, { rows: [{ id: this.id }] }));
    }
    end(cb?: () => void): Promise<void> | void {
      this._ending = true;
      if (cb) return void setImmediate(cb);
      return Promise.resolve();
    }
    ref(): void {}
    unref(): void {}
    /** データベース側で接続が切られたことにする（node-postgres の接続と同じく、使えなくしてから 'error' を出す）。 */
    drop(): void {
      this._queryable = false;
      this.emit('error', terminated());
    }
  }
  return { FakeClient, made };
}

test('見張りの無い置き場は、切れた接続の error で例外を投げる（直す前の落ち方）', () => {
  const pool = new pg.Pool({ connectionString: 'postgres://u:p@localhost:1/x' });
  assert.throws(() => pool.emit('error', terminated()), /administrator command/);
});

test('createPool の置き場は、error を出しても例外を投げず、名前と種類を警告に残す', async () => {
  const { log, lines } = capture();
  const pool = createPool('postgres://m2office_app:s3cret@localhost:3105/m2office', { max: 2, name: 'inquiries', logger: log });
  assert.doesNotThrow(() => pool.emit('error', terminated()));
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.equal(rec['level'], 'warn');
  assert.equal(rec['pool'], 'inquiries');
  assert.equal(rec['code'], '57P01');
  assert.ok(!lines[0]!.includes('s3cret'));
  assert.ok(!lines[0]!.includes('postgres://'));
  await pool.end();
});

test('使っていない接続が切れたら置き場から外れ、次の問い合わせで新しい接続につなぎ直す', async () => {
  const { log, lines } = capture();
  const { FakeClient, made } = fakeClientClass();
  const pool = new pg.Pool({ Client: FakeClient as unknown as typeof pg.Client, max: 1 });
  watchPool(pool, 'repository', log);

  const first = await pool.query<{ id: number }>('select 1');
  assert.equal(first.rows[0]?.id, 1);
  assert.equal(pool.idleCount, 1);

  assert.doesNotThrow(() => made[0]!.drop());
  assert.equal(pool.totalCount, 0);
  assert.ok(lines.some((l) => l.includes('"level":"warn"') && l.includes('"pool":"repository"')));

  const second = await pool.query<{ id: number }>('select 1');
  assert.equal(second.rows[0]?.id, 2);
  assert.equal(made.length, 2);
  await pool.end();
});

test('借りている間（トランザクションの途中）に切れても例外を投げず、返した接続は外れる', async () => {
  const { log } = capture();
  const { FakeClient, made } = fakeClientClass();
  const pool = new pg.Pool({ Client: FakeClient as unknown as typeof pg.Client, max: 1 });
  watchPool(pool, 'cards', log);

  const client = await pool.connect();
  assert.doesNotThrow(() => made[0]!.drop());
  client.release();
  assert.equal(pool.totalCount, 0);

  const again = await pool.query<{ id: number }>('select 1');
  assert.equal(again.rows[0]?.id, 2);
  await pool.end();
});

test('ロガーを渡さなければ、installPoolLogger で置いたロガーに書く', async () => {
  const { log, lines } = capture();
  installPoolLogger(log);
  try {
    const pool = createPool('postgres://u:p@localhost:1/x', { max: 1, name: 'notices' });
    pool.emit('error', terminated());
    assert.equal(lines.length, 1);
    assert.ok(lines[0]!.includes('"pool":"notices"'));
    await pool.end();
  } finally {
    installPoolLogger(null);
  }
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('ストアの置き場がいくつあっても、接続は共有の上限を超えず、すべての問い合わせが答える', { url: APP, migration: 1, ready: async () => true }, async () => {
  const pools = Array.from({ length: 30 }, (_, i) => createPool(APP, { max: 4, name: `store-${i}` }));
  let most = 0;
  const ask = async (p: pg.Pool, i: number) => { const r = await p.query<{ n: number }>('select $1::int as n, pg_sleep(0.01)', [i]); most = Math.max(most, openConnections()); return r.rows[0]!.n; };
  const got = await Promise.all(Array.from({ length: 300 }, (_, i) => ask(pools[i % 30]!, i)));
  assert.deepEqual(got, Array.from({ length: 300 }, (_, i) => i));
  assert.ok(most > 1 && most <= SHARED_MAX, `開いた接続は最大 ${most}`);
  await Promise.all(pools.slice(1).map((p) => p.end()));
  assert.equal((await pools[0]!.query('select 1 as n')).rows[0].n, 1, 'ほかの置き場を閉じても使える');
  await pools[0]!.end();
  await assert.rejects(pools[0]!.query('select 1'), /after calling end/);
});

dbTest('1 つの置き場は自分の上限までしか使わない。取引の中だけの会社の ID は、次に借りた人に残らない', { url: APP, migration: 1, ready: async () => true }, async () => {
  const one = createPool(APP, { max: 1, name: 'one' });
  const two = createPool(APP, { max: 1, name: 'two' });
  try {
    const held = await one.connect();
    let second = false;
    const later = one.query('select 1').then(() => { second = true; });
    await two.query('select pg_sleep(0.05)');
    assert.equal(second, false, '返すまで、同じ置き場の次は待つ。ほかの置き場は使える');
    await held.query('begin');
    await held.query(`select set_config('app.tenant_id', 't-held', true)`);
    await held.query('commit');
    held.release();
    await later;
    for (const p of [one, two, one, two]) assert.equal((await p.query(`select current_setting('app.tenant_id', true) as t`)).rows[0].t || '', '');
    // 失敗した問い合わせのあとも使える
    await assert.rejects(one.query('select no_such_column'));
    assert.equal((await one.query('select 2 as n')).rows[0].n, 2);
  } finally {
    await Promise.all([one.end(), two.end()]);
  }
});

test('describePoolError は理由の文に混ざった接続文字列を伏せる', () => {
  const d = describePoolError(new Error('could not connect to postgres://admin:hunter2@db:5432/m2office'));
  assert.equal(d.code, undefined);
  assert.ok(!d.reason.includes('hunter2'));
  assert.ok(d.reason.includes('[接続文字列]'));
  assert.deepEqual(describePoolError('切れた'), { reason: '切れた' });
});
