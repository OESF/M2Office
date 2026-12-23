/**
 * @file 制度の見張りの置き場（PostgreSQL、移行 274）の確かめ。運営のロールで、見立て・「開発に回す」・月のまとめを書いて読めること、会社の側のロールでは触れないことを見る。
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { LawTriage } from '@m2office/shared';
import { changeCode, PostgresLawWatchStore } from '../src/index.js';
import { dbTest } from './db.js';

const OPS = 'postgres://m2office_ops:m2office_ops@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('制度の見張りの置き場: 見立てと状態を書いて読める。同じ月のまとめは 1 度だけ。会社の側からは触れない', { url: OPS, migration: 274, ready: (c) => c.query('select triage from ops.law_changes limit 0') }, async () => {
  const pool = new pg.Pool({ connectionString: OPS, max: 2 });
  const app = new pg.Client({ connectionString: APP });
  await app.connect();
  const [id, key] = [randomUUID(), `test:${randomUUID()}`];
  const month = '1999-01';
  try {
    const store = new PostgresLawWatchStore(pool);
    await store.addChange({ id, dedupeKey: key, sourceId: 'test', kind: 'law', title: '確かめ', what: 'x', quote: '', url: 'https://laws.e-gov.go.jp/', publishedOn: null, stage: null, from: '2027-04-01', to: null, boundary: '', audience: '', areas: [], taxRows: [], unverified: [] });
    const t: LawTriage = { verdict: 'unrelated', why: 'わけ', quote: '抜き書き', areas: ['payroll'], readAll: true, articles: [{ law: '所得税法', article: '第1条', change: 'changed' }], clear: true, hold: '' };
    await store.saveTriage(id, t);
    const got = (await store.change(id))!;
    assert.deepEqual([got.triage, got.code, got.from], [t, changeCode(key), '2027-04-01']);
    assert.ok(await store.setStatus(id, 'dev', '', '運営'));
    assert.equal((await store.waiting()).find((c) => c.id === id)?.dedupeKey, key);
    assert.ok((await store.changes()).some((c) => c.id === id));
    assert.ok(await store.setStatus(id, 'auto', 'わけ', 'AI'));
    assert.ok(!(await store.waiting()).some((c) => c.id === id));
    assert.equal(await store.digestSent(month), false);
    await store.saveDigest(month, '1 度目'); await store.saveDigest(month, '2 度目');
    assert.equal(await store.digestSent(month), true);
    assert.equal((await pool.query('select body from ops.law_digests where month = $1', [month])).rows[0].body, '1 度目');
    await assert.rejects(app.query('select 1 from ops.law_digests'), /permission denied/);
    await assert.rejects(app.query('select 1 from ops.law_changes'), /permission denied/);
  } finally {
    await pool.query('delete from ops.law_changes where id = $1', [id]).catch(() => undefined);
    await pool.query('delete from ops.law_digests where month = $1', [month]).catch(() => undefined);
    await app.end(); await pool.end();
  }
});
