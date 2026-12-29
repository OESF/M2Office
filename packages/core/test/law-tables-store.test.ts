/**
 * @file 画面から入れる給与の表の置き場（PostgreSQL、移行 279。仕様書 第59.12.5節）の確かめ。
 *
 * 案・もう 1 人の確かめ・取り下げを書いて読めること、会社の側は使っている表だけを関数で読め、表には触れないこと、
 * 取り下げの知らせが、その表で確定した給与のある会社の、人事区画の人だけに届くことを見る。
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { OpsAppSide, PostgresLawTableStore, type BuiltLawTable } from '../src/index.js';
import { dbTest } from './db.js';

const OPS = process.env['OPS_DATABASE_URL'] ?? 'postgres://m2office_ops:m2office_ops@localhost:3105/m2office';
const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const ready = (c: pg.Client) => c.query('select how from ops.law_tables limit 0');
// ほかの版と重ならない、遠い昔の日付（計算には使われない）
const DAY = '1999-03-01';
const built = (version: string, sha256: string, over: Partial<BuiltLawTable> = {}): BuiltLawTable => ({
  table: 'care', effectiveOn: DAY, version, value: { effectiveFrom: '1999-03', rate: 1.5 }, valueHash: 'h1', source: 'https://www.kyoukaikenpo.or.jp/',
  files: [{ name: 'a.xlsx', url: 'https://www.kyoukaikenpo.or.jp/a.xlsx', sha256, size: 3, bytes: new Uint8Array([1, 2, 3]) }], checks: [{ state: 'ok', label: '効き始め', detail: DAY }],
  changed: { count: 1, of: 1 }, diff: [{ label: '介護保険料率', before: '1.4%', after: '1.5%', big: false }], eyes: [{ id: 'x', label: 'x', value: '1.5%' }], error: '', ...over,
});

dbTest('給与の表の置き場: 案は作り直せる。入れた表は上書きしない。会社の側は、使っている表だけを読める', { url: OPS, migration: 279, ready }, async () => {
  const ops = new pg.Pool({ connectionString: OPS, max: 2 });
  const app = new pg.Pool({ connectionString: APP, max: 2 });
  const [version, sha] = [`見本 ${randomUUID()}`, `${randomUUID()}${randomUUID()}`.replace(/-/g, '')];
  const mine = async () => (await new OpsAppSide(app).lawTables()).filter((t) => t.version === version);
  try {
    const store = new PostgresLawTableStore(ops);
    assert.equal(await store.saveDraft(built(version, sha, { value: null, valueHash: '', error: '読めない' }), new Date()), true);
    assert.equal(await store.saveDraft(built(version, sha), new Date('2026-12-24T00:00:00Z')), true);
    const e = (await store.entries()).find((x) => x.version === version)!;
    assert.deepEqual([e.state, e.error, e.effectiveOn, e.changed, e.diff.length, e.eyes.length, e.files, e.builtAt], ['draft', '', DAY, { count: 1, of: 1 }, 1, 1, [{ name: 'a.xlsx', url: 'https://www.kyoukaikenpo.or.jp/a.xlsx', sha256: sha, size: 3 }], '2026-12-24T00:00:00.000Z']);
    assert.equal(await store.enter(e.id, '違う', { id: 'a', name: 'A' }, '', true), false);
    assert.equal(await store.enter(e.id, 'h1', { id: 'a', name: 'A' }, '確かめた', true), true);
    assert.equal(await store.saveDraft(built(version, sha), new Date()), false);
    assert.equal((await mine()).length, 0, '確かめ待ちは使わない');
    assert.equal(await store.confirm(e.id, { id: 'a', name: 'A' }, false), false);
    assert.equal(await store.sendBack(e.id), true);
    await store.enter(e.id, 'h1', { id: 'a', name: 'A' }, '確かめた', true);
    assert.equal(await store.confirm(e.id, { id: 'b', name: 'B' }, false), true);
    const [t] = await mine();
    assert.deepEqual([t!.table, t!.effectiveOn, t!.value, t!.how], ['care', DAY, { effectiveFrom: '1999-03', rate: 1.5 }, '確かめた']);
    assert.match(t!.checkedOn, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(await store.value(e.id), { effectiveFrom: '1999-03', rate: 1.5 });
    await assert.rejects(app.query('select 1 from ops.law_tables'), /permission denied/);
    await assert.rejects(app.query("select ops.law_table_usage('x')"), /permission denied/);
    assert.equal(await store.withdraw(e.id, { id: 'a', name: 'A' }, '誤り'), true);
    assert.deepEqual([(await mine()).length, (await store.entry(e.id))!.note], [0, '誤り']);
    assert.equal(await store.saveDraft(built(version, sha), new Date()), true, '取り下げた後は、もう一度案を置ける');
  } finally {
    await ops.query('delete from ops.law_tables where version = $1', [version]).catch(() => undefined);
    await ops.query('delete from ops.law_files where sha256 = $1', [sha]).catch(() => undefined);
    await ops.end(); await app.end();
  }
});

dbTest('取り下げの知らせ: その表で確定した給与のある会社の、人事区画の人だけに届く', { url: OWNER, migration: 279, ready }, async () => {
  // 確定した給与の回はデータベースが消させないので、所有者の接続の 1 つの取引の中で確かめ、書き込まずに戻す
  const c = new pg.Client({ connectionString: OWNER });
  await c.connect();
  const version = `見本 ${randomUUID()}`;
  const [run, hr, other] = [randomUUID(), randomUUID(), randomUUID()];
  const store = new PostgresLawTableStore({ query: async (q: string, p?: unknown[]) => {
    await c.query('set local role m2office_ops');
    try { return await c.query(q, p); } finally { await c.query('reset role'); }
  } } as unknown as pg.Pool);
  try {
    await c.query('begin');
    for (const id of [hr, other]) await c.query("insert into users (id, tenant_id, email, display_name) values ($1, 't-alpha', $2, '見本')", [id, `${id}@law.example`]);
    await c.query("insert into compartments (id, tenant_id, name) values ($1, 't-alpha', 'hr') on conflict (tenant_id, name) do nothing", [randomUUID()]);
    await c.query("insert into compartment_members (compartment_id, user_id, assigned_by) select id, $1, 'test' from compartments where tenant_id = 't-alpha' and name = 'hr'", [hr]);
    await c.query("insert into pay_runs (id, tenant_id, pay_month, pay_date, period_start, period_end, law) values ($1, 't-alpha', '1999-03', '1999-03-25', '1999-02-01', '1999-02-28', $2::jsonb)", [run, JSON.stringify({ [version]: { version, source: '', reviewed: true } })]);
    assert.deepEqual([await store.usage(version), await store.notice(version, '題', '文')], [0, 0], '確定していない回は数えない');
    await c.query("update pay_runs set status = 'confirmed' where id = $1", [run]);
    assert.equal(await store.usage(version), 1);
    assert.ok((await store.notice(version, `題 ${version}`, '文')) >= 1);
    const got = (await c.query('select user_id from notifications where title = $1', [`題 ${version}`])).rows.map((r) => r.user_id as string);
    assert.deepEqual([got.includes(hr), got.includes(other)], [true, false]);
  } finally {
    await c.query('rollback').catch(() => undefined);
    await c.end();
  }
});
