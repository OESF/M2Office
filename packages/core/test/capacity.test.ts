/**
 * @file 余力の判断（仕様書 第23.8.7節「業務の待ちと余力」）の確かめ。待ちだけ・資源だけ・両方・ディスクだけのときの判断と、
 * 1 度混んだだけでは騒がないこと、記録が足りないときに決めつけないこと、データベースでの数え方
 * （待ち行列に入った時刻・全体の上限と 1 社の上限の区別・日の区切り）を見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { CapacityWeek } from '@m2office/shared';
import { capacityView, queueNow, queuePointFromRow } from '../src/index.js';
import { dbTest } from './db.js';

const NOW = Date.parse('2027-01-20T03:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const DAY = 86_400_000;
/** 余裕のある 7 日。 */
const calm: CapacityWeek = {
  now: { at: ago(30_000), lanes: 4, perTenant: 2, running: 1, waiting: 0, held: 0, waitS: 0, heldS: 0 },
  queueSince: ago(7 * DAY), wait: { days: 0, minutes: 0, maxS: 0 }, held: { days: 0, minutes: 0, maxS: 0 },
  machineSince: ago(7 * DAY), memory: 34, cpuHours: 0, swapDays: 0, disk: 8,
};
const view = (o: Partial<CapacityWeek>, onsite = false) => capacityView({ ...calm, ...o }, { onsite }, NOW);
const busy = { days: 4, minutes: 52, maxS: 480 };

test('待ちが無く資源に余裕があれば「足りています」。することは無い', () => {
  assert.deepEqual(view({}), { kind: 'ok', title: '足りています', detail: '直近 7 日: 1 分以上の待ち なし・メモリーの使用 平均 34%', action: null });
});

test('待ちが続いて資源に余裕があれば、サーバーは上げずに数を増やす。いまの数と次の数を出す', () => {
  const v = view({ wait: busy });
  assert.equal(v.kind, 'lanes');
  assert.equal(v.detail, '直近 7 日: 混んだ日が 4 日・待ちのあった時間 52 分・最長 8 分・メモリーの使用は平均 34% で余裕があります');
  assert.match(v.action!, /サーバーは上げなくてよい.*（RUN_LANES）を 4 から 6 に増やす/);
});

test('待ちが続いて資源も足りなければ、サーバーを上げてから数を増やす。資源だけなら、サーバーだけ', () => {
  const both = view({ wait: busy, memory: 82 });
  assert.equal(both.kind, 'both');
  assert.match(both.action!, /サーバーの大きさを上げる.*上げてから、.*4 から 6/);
  for (const short of [{ memory: 76 }, { swapDays: 5 }, { cpuHours: 3 }]) {
    const v = view(short);
    assert.equal(v.kind, 'server');
    assert.ok(!v.action!.includes('RUN_LANES'), '待ちが無ければ、数は増やさない');
  }
  assert.equal(view({ swapDays: null }).kind, 'ok', 'Swap を数えないサーバー（macOS）では、理由にしない');
});

test('1 日だけ混んでも騒がない。ディスクだけなら容量の相談で、80% からは資源の注意に任せる', () => {
  const once = view({ wait: { days: 1, minutes: 40, maxS: 900 } });
  assert.deepEqual([once.kind, once.action], ['ok', null]);
  assert.match(once.detail, /1 分以上の待ち 40 分（最長 15 分）/, '起きたことは見せる');
  assert.equal(view({ disk: 72 }).kind, 'disk');
  assert.equal(view({ disk: 85 }).kind, 'ok', '同じことを 2 つ出さない');
});

test('1 社の上限で待つのは、クラウドの形では判断に入れず、会社が 1 つのローカルの形では入れる', () => {
  assert.deepEqual([view({ held: busy }).kind, view({ held: busy }).action], ['ok', null]);
  assert.match(view({ held: busy }).detail, /1 社の上限での待ち 52 分/);
  const v = view({ held: busy }, true);
  assert.equal(v.kind, 'lanes');
  assert.match(v.action!, /RUN_LANES_PER_TENANT）を 2 から 4/);
  const wide = capacityView({ ...calm, held: busy, now: { ...calm.now!, perTenant: 4 } }, { onsite: true }, NOW);
  assert.match(wide.action!, /（RUN_LANES）を 4 から 6/, '1 社の上限が全体の数まで来ていれば、全体の数を増やす');
});

test('記録が 3 日に満たなければ決めつけない。資源の記録が足りなければ、平均では決めない', () => {
  const v = view({ queueSince: ago(DAY) });
  assert.deepEqual([v.kind, v.title, v.action], ['recording', '記録中です（あと 2 日で判断します）', null]);
  assert.equal(view({ queueSince: null }).title, '記録中です（あと 3 日で判断します）');
  assert.equal(view({ machineSince: ago(DAY), memory: 90 }).kind, 'ok');
  assert.equal(view({ queueSince: ago(DAY), memory: 90 }).kind, 'server', '資源の記録が 7 日あれば、待ちの記録を待たずに言う');
});

test('いまの様子: 記録が 3 分より古ければ、分からないとする。待ちの長さは分にする', () => {
  assert.equal(queueNow(calm, NOW)?.lanes, 4);
  assert.equal(queueNow({ ...calm, now: { ...calm.now!, at: ago(4 * 60_000) } }, NOW), null);
  assert.equal(queueNow(null, NOW), null);
  assert.deepEqual(queuePointFromRow({ at: ago(0), wait_s: 90, held_s: 0, running: 4, lanes: 4 }), { at: ago(0), waitMin: 1.5, heldMin: 0, running: 4, lanes: 4 });
});

const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 待ち行列に入った時刻から数え、全体の上限と 1 社の上限の待ちを分け、7 日をまとめる', { url: OWNER, migration: 293, ready: (c) => c.query(`select 'capacity_week()'::regprocedure`) }, async () => {
  const db = new pg.Client({ connectionString: OWNER });
  await db.connect();
  const [a, b] = [`t-cap-a-${randomUUID()}`, `t-cap-b-${randomUUID()}`];
  const put = async (id: string, tenant: string, status: string) => {
    await db.query(`insert into jobs (id, tenant_id, agent_id, agent_version, requested_by, origin) values ($1, $2, 'x', 1, 'u', 'manual')`, [id, tenant]);
    await db.query(`insert into runs (id, job_id, tenant_id, status, started_at, heartbeat_at) values ($1, $1, $2, $3, now() - interval '3 days', now())`, [id, tenant, status]);
  };
  const waited = (id: string, s: number) => db.query(`update runs set queued_at = now() - make_interval(secs => $2) where id = $1`, [id, s]);
  const last = async () => (await db.query<{ w: CapacityWeek }>('select capacity_week() as w')).rows[0]!.w;
  try {
    // 1 つの取引の中で作り、最後に取り消す。動いている開発のワーカーには見えない
    await db.query('begin');
    await db.query(`update runs set status = 'completed' where status in ('queued', 'running')`);
    await db.query('delete from run_queue_samples');
    await db.query(`insert into tenants (id, subdomain, name, status) values ($1, $1, '見本 A', 'active'), ($2, $2, '見本 B', 'active')`, [a, b]);
    // 承認の後に戻った実行: 依頼は 3 日前でも、待ちは戻ったときから数える
    await put(`${b}-1`, b, 'awaiting_approval');
    await db.query(`update runs set status = 'queued' where id = $1`, [`${b}-1`]);
    const at = await db.query<{ fresh: boolean }>(`select queued_at > now() - interval '1 minute' as fresh from runs where id = $1`, [`${b}-1`]);
    assert.equal(at.rows[0]!.fresh, true);
    for (const n of [1, 2]) await put(`${a}-${n}`, a, 'running');
    await put(`${a}-3`, a, 'queued');
    await waited(`${a}-3`, 400);
    await waited(`${b}-1`, 130);
    await db.query(`select m2o_sample_run_queue(4, 2, interval '3 minutes')`);
    const n1 = (await last()).now!;
    assert.deepEqual([n1.lanes, n1.perTenant, n1.running, n1.waiting, n1.held, n1.waitS, n1.heldS], [4, 2, 2, 1, 1, 130, 400]);
    // 止めた会社の分は数えない（始まることが無いので、待ちが伸び続けて見える）
    await db.query(`update tenants set status = 'suspended' where id = $1`, [a]);
    await db.query(`select m2o_sample_run_queue(4, 2, interval '3 minutes')`);
    assert.deepEqual([(await db.query('select held from run_queue_samples order by held limit 1')).rows[0].held], [0]);
    // 7 日のまとめ: 10 分以上待ちのあった日だけを、混んだ日に数える。同じ分に 2 つあっても 1 分と数える
    await db.query('delete from run_queue_samples');
    const seed = (day: number, minutes: number, s: number) => db.query(
      `insert into run_queue_samples (at, lanes, per_tenant, running, waiting, held, wait_s, held_s)
       select date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo' - make_interval(days => $1) + make_interval(mins => m), 4, 2, 4, 1, 0, $3, 0
         from generate_series(1, $2::int) m cross join generate_series(1, 2)`, [day, minutes, s]);
    await seed(1, 12, 90); await seed(2, 9, 90); await seed(3, 30, 300); await seed(4, 60, 59);
    const w = await last();
    assert.deepEqual(w.wait, { days: 2, minutes: 51, maxS: 300 });
    assert.deepEqual(w.held, { days: 0, minutes: 0, maxS: 0 });
    const points = await db.query('select * from run_queue_points(7)');
    assert.ok(points.rows.length > 0 && Math.max(...points.rows.map((r: { wait_s: number }) => r.wait_s)) === 300);
  } finally {
    await db.query('rollback').catch(() => undefined);
    await db.end();
  }
});

dbTest('置き場（PostgreSQL）: アプリは会社をまたぐ数だけを読み、運営は決めた関数だけで読む', { url: OWNER, migration: 293, ready: (c) => c.query(`select 'capacity_week()'::regprocedure`) }, async () => {
  const db = new pg.Client({ connectionString: OWNER });
  await db.connect();
  try {
    await db.query('begin');
    await db.query('set local role m2office_app');
    await db.query(`select m2o_sample_run_queue(4, 2, interval '3 minutes')`);
    assert.equal((await db.query('select capacity_week() as w')).rows[0].w.now.lanes, 4);
    await db.query('rollback');
    await db.query('begin');
    await db.query('set local role m2office_ops');
    assert.ok((await db.query('select ops.capacity_week() as w')).rows[0].w.wait);
    await db.query('select * from ops.run_queue_points(1)');
    await assert.rejects(db.query('select * from public.run_queue_samples'), /permission denied/);
  } finally {
    await db.query('rollback').catch(() => undefined);
    await db.end();
  }
});
