/**
 * @file クルーの版の置き場（PostgreSQL、移行 215）の確かめ。同じ番号で中身の違う版を残すと、前の中身を別の名前で残すことと、会社の境目を見る。
 *
 * @see 仕様書 第50.9節、ADR-0228
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresExtensionVersionStore } from '../src/index.js';
import { dbTest } from './db.js';

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const [A, B] = ['t-alpha', 't-beta'];

dbTest('クルーの版: 同じ番号で中身が違えば前の中身も残し、同じ中身なら増やさない。ほかの会社の版には触れない', { url: APP, migration: 215, ready: (c) => c.query('select version from tenant_extension_versions limit 0') }, async () => {
  const store = new PostgresExtensionVersionStore(APP);
  const ext = `skill.test-${randomUUID()}`;
  let at = Date.now();
  const save = (tenantId: string, body: string, note: string) => store.save({
    tenantId, extensionId: ext, version: '1.1.0', files: { 'ROLE.md': body, 'a.md': 'eA==' }, sizeBytes: 1, note, savedBy: 'u', savedAt: new Date(at += 1000).toISOString(),
  });
  const list = async (t: string) => (await store.list(t, ext)).map((v) => `${v.version} ${v.note}`);
  try {
    await save(B, 'b0', 'ほかの会社');
    await save(A, 'a0', '画面で直した');
    await save(A, 'a0', '同じ中身');
    assert.deepEqual(await list(A), ['1.1.0 同じ中身']);
    await save(A, 'a1', '取り込み 1');
    await save(A, 'a2', '取り込み 2');
    assert.deepEqual(await list(A), ['1.1.0 取り込み 2', '1.1.0-old.2 取り込み 1', '1.1.0-old.1 同じ中身']);
    assert.equal((await store.get(A, ext, '1.1.0-old.1'))?.files['ROLE.md'], 'a0');
    assert.deepEqual(await list(B), ['1.1.0 ほかの会社']);
  } finally {
    const c = new pg.Client({ connectionString: APP });
    await c.connect();
    for (const t of [A, B]) {
      await c.query(`select set_config('app.tenant_id', $1, false)`, [t]);
      await c.query('delete from tenant_extension_versions where tenant_id = $1 and extension_id = $2', [t, ext]);
    }
    await c.end();
    await store.close();
  }
});
