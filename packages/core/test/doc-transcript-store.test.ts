/**
 * @file 録音から作った文書の置き場（PostgreSQL、移行 288）の確かめ。文字起こしを書いて読み、一覧では中身を読まず、録音のものだけに絞れるかを見る。
 *
 * @see 仕様書 第9.5.5.3節 録音のまとめ、ADR-0221
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresSlideDeckStore, type SlideDeck } from '../src/index.js';
import { dbTest } from './db.js';

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const [A, B] = ['t-alpha', 't-beta'];

dbTest('録音から作った文書: 文字起こしを会社ごとに書いて読み、一覧は有無だけを返して録音のものに絞れる', { url: APP, migration: 288, ready: (c) => c.query('select transcript, transcript_shown from slide_decks limit 0') }, async () => {
  const store = new PostgresSlideDeckStore(APP);
  const c = new pg.Client({ connectionString: APP });
  await c.connect();
  const tag = randomUUID();
  const [me, other] = [`u-test-${tag}`, `u-test2-${tag}`];
  const at = new Date().toISOString();
  const deck = (id: string, more: Partial<SlideDeck>): SlideDeck => ({
    id: `${id}-${tag}`, kind: 'doc', tenantId: A, userId: me, presentationId: 'DOC1', title: id, design: null, template: null, theme: null, sharing: 'private',
    request: '', plan: null, body: '本文', imagePrompts: {}, runId: null, builtAt: at, createdAt: at, updatedAt: at, ...more,
  });
  try {
    await c.query(`select set_config('app.tenant_id', $1, false)`, [A]);
    for (const u of [me, other]) await c.query('insert into users (id, tenant_id, email, display_name) values ($1, $2, $3, $4)', [u, A, `${u}@x.example`, '確かめ']);
    await store.save(deck('plain', {}));
    const rec = deck('rec', { transcript: '[00:01] 話者 1: 棚の話', transcriptShown: true, sharing: 'company' });
    await store.save(rec);

    const plain = await store.get(A, `plain-${tag}`);
    assert.deepEqual([plain?.transcript, plain?.transcriptShown], [null, true]);
    assert.equal((await store.get(A, rec.id))?.transcript, '[00:01] 話者 1: 棚の話');
    assert.equal(await store.get(B, rec.id), null, 'ほかの会社からは見えない');

    assert.deepEqual((await store.listMine(A, me, 50, 'doc')).map((d) => [d.title, d.transcript]).sort(), [['plain', null], ['rec', '']]);
    assert.deepEqual((await store.listMine(A, me, 50, 'doc', 0, true)).map((d) => d.title), ['rec']);
    assert.deepEqual((await store.listMine(A, me, 50, 'doc', 1, true)).map((d) => d.title), []);
    assert.deepEqual([await store.countMine(A, me, 'doc'), await store.countMine(A, me, 'doc', true)], [2, 1]);
    assert.deepEqual((await store.listShared(A, other, 50, 'doc', 0, true)).filter((d) => d.userId === me).map((d) => d.title), ['rec']);
    assert.ok(await store.countShared(A, other, 'doc', true) >= 1);

    await store.save({ ...rec, transcript: '[00:01] 話者 1（鈴木）: 棚の話', transcriptShown: false });
    const again = await store.get(A, rec.id);
    assert.deepEqual([again?.transcript, again?.transcriptShown], ['[00:01] 話者 1（鈴木）: 棚の話', false]);
  } finally {
    await c.query(`select set_config('app.tenant_id', $1, false)`, [A]);
    await c.query('delete from users where id = any($1)', [[me, other]]).catch(() => undefined);
    await c.end();
    await store.close();
  }
});
