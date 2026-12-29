/**
 * @file 会社に知らせる文と、届けた記録の置き場（PostgreSQL、移行 280。仕様書 第59.12.7節）の確かめ。
 *
 * 同じ変更の案は 1 つだけ・見ている間に変わった文は知らせない・会社の側は知らせた文だけを関数で読める・
 * 届けた記録はほかの会社からも運営からも見えないことを見る。
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { OpsAppSide, PostgresLawBulletinStore, PostgresLawNoticeStore, type NewLawBulletin } from '../src/index.js';
import { dbTest } from './db.js';

const OPS = process.env['OPS_DATABASE_URL'] ?? 'postgres://m2office_ops:m2office_ops@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
// 施行日を遠い昔にして、開発のワーカーが会社に届けないようにする
const draft = (changeId: string): NewLawBulletin => ({
  changeId, title: '見本', what: '変わります', todo: '', from: '1999-03-01', to: null, boundaryOn: null, areas: ['sales'], facts: ['food-items'], source: { title: '公式', url: 'https://www.nta.go.jp/x.htm', quote: '', checkedOn: '1999-01-01' }, material: '元の文', unverified: ['数（1%）'],
});

dbTest('会社に知らせる文の置き場: 案は変更ごとに 1 つ。見ていた文のままのときだけ知らせ、会社の側は知らせたものだけを読む', { url: OPS, migration: 280, ready: (c) => c.query('select material from ops.law_bulletins limit 0') }, async () => {
  const [ops, app, changeId] = [new pg.Pool({ connectionString: OPS, max: 2 }), new pg.Pool({ connectionString: APP, max: 2 }), `見本 ${randomUUID()}`];
  const mine = async (id: string) => (await new OpsAppSide(app).lawBulletins()).find((p) => p.id === id);
  try {
    const store = new PostgresLawBulletinStore(ops);
    const id = (await store.add(draft(changeId)))!;
    assert.equal(await store.add(draft(changeId)), null);
    const b = (await store.get(id))!;
    assert.deepEqual([b.state, b.from, b.areas, b.facts, b.unverified, b.source.checkedOn, await store.material(id)], ['draft', '1999-03-01', ['sales'], ['food-items'], ['数（1%）'], '1999-01-01', '元の文']);
    assert.equal(await mine(id), undefined, '案は読めない');
    // 出典の化けた題名を直しても、見ていた文は変わらないので、そのまま直せる
    const url = `https://www.nta.go.jp/${randomUUID()}.pdf`;
    await ops.query(`update ops.law_bulletins set source_title = $2, source_url = $3 where id = $1`, [id, '\uFFFDa\uFFFD', url]);
    await store.retitle(url, '通達の改正');
    await store.retitle(url, '替えない');
    assert.equal((await store.get(id))!.source.title, '通達の改正');
    assert.equal(await store.edit(id, b.updatedAt, { ...b, title: '直した' }, []), true);
    assert.equal(await store.send(id, b.updatedAt, '管理', ''), false, '前の文のままでは知らせられない');
    const now = (await store.get(id))!;
    assert.equal(await store.send(id, now.updatedAt, '管理', '対応済みです。'), true);
    assert.deepEqual([(await mine(id))!.title, (await mine(id))!.ours, (await mine(id))!.withdrawn], ['直した', '対応済みです。', null]);
    assert.equal(await store.edit(id, now.updatedAt, b, []), false);
    assert.equal(await store.withdraw(id, '管理', '誤り'), true);
    assert.equal((await mine(id))!.withdrawn, '誤り');
    const again = (await store.add(draft(changeId)))!;
    assert.equal(await store.dismiss(again, '管理'), true);
    const third = (await store.add(draft(changeId)))!;
    assert.equal(await store.reopen(again), false, 'ほかの案があれば戻さない');
    await store.dismiss(third, '管理');
    assert.equal(await store.reopen(again), true);
    assert.equal((await store.list()).filter((x) => x.changeId === changeId).length, 3);
    await assert.rejects(app.query('select 1 from ops.law_bulletins'), /permission denied/);
  } finally {
    await ops.query('delete from ops.law_bulletins where change_id = $1', [changeId]).catch(() => undefined);
    await ops.end(); await app.end();
  }
});

dbTest('届けた記録: 会社ごとに分かれ、運営のロールからは読めない', { url: APP, migration: 280, ready: (c) => c.query('select bulletin_id from law_notices limit 0') }, async () => {
  const store = new PostgresLawNoticeStore(APP);
  const [app, ops, bulletinId] = [new pg.Pool({ connectionString: APP, max: 1 }), new pg.Pool({ connectionString: OPS, max: 1 }), `見本 ${randomUUID()}`];
  const mine = async (t: string) => (await store.list(t)).filter((r) => r.bulletinId === bulletinId);
  const at = '2026-12-24T00:00:00.000Z';
  try {
    await store.save('t-alpha', { bulletinId, toldAt: at, remindedAt: null, correctedAt: null });
    await store.save('t-alpha', { bulletinId, toldAt: '2030-01-01T00:00:00Z', remindedAt: at, correctedAt: null });
    assert.deepEqual(await mine('t-alpha'), [{ bulletinId, toldAt: at, remindedAt: at, correctedAt: null }]);
    assert.deepEqual(await mine('t-beta'), []);
    assert.equal((await app.query('select 1 from law_notices where bulletin_id = $1', [bulletinId])).rowCount, 0, '会社を決めなければ読めない');
    await assert.rejects(ops.query('select 1 from law_notices'), /permission denied/);
  } finally {
    const c = await app.connect();
    try {
      await c.query('begin'); await c.query(`select set_config('app.tenant_id', 't-alpha', true)`);
      await c.query('delete from law_notices where bulletin_id = $1', [bulletinId]); await c.query('commit');
    } finally { c.release(); }
    await store.close(); await app.end(); await ops.end();
  }
});
