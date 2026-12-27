/**
 * @file 待っている実行の取り出し（仕様書 第9.3節「同時に動かす数」）の確かめ。会社ごとの上限と、動いている数の少ない会社を先にすることを見る。
 *
 * 1 つの取引の中で会社と実行を作り、最後に取り消す。動いている開発のワーカーには見えない。
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { dbTest } from './db.js';

const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 1 社の上限に達したら、その会社の分は取り出さず、ほかの会社を先にする', { url: OWNER, migration: 291, ready: (c) => c.query(`select 'm2o_claim_next_run(integer, interval)'::regprocedure`) }, async () => {
  const db = new pg.Client({ connectionString: OWNER });
  await db.connect();
  const [a, b] = [`t-claim-a-${randomUUID()}`, `t-claim-b-${randomUUID()}`];
  /** 実行を 1 件置く。`minute` が小さいほど古い（ほかの会社の実行より先になるよう、遠い昔にする）。 */
  const put = async (id: string, tenant: string, minute: number, status = 'queued', heartbeat: string | null = null) => {
    await db.query(`insert into jobs (id, tenant_id, agent_id, agent_version, requested_by, origin) values ($1, $2, 'x', 1, 'u', 'manual')`, [`${tenant}-${id}`, tenant]);
    await db.query(`insert into runs (id, job_id, tenant_id, status, started_at, heartbeat_at) values ($1, $1, $2, $3, timestamptz '2000-01-01' + make_interval(mins => $4::int), case when $5::text is null then null else now() - $5::interval end)`,
      [`${tenant}-${id}`, tenant, status, minute, heartbeat]);
  };
  const claim = async (perTenant = 2) => (await db.query<{ id: string }>(`select id from m2o_claim_next_run($1, interval '3 minutes')`, [perTenant])).rows[0]?.id;
  try {
    await db.query('begin');
    await db.query(`set local session_replication_role = replica`);
    // ほかの会社の待っている実行は、この取引の中だけ片付けておく
    await db.query(`update runs set status = 'completed' where status = 'queued'`);
    await db.query(`insert into tenants (id, subdomain, name, status) values ($1, $1, '見本 A', 'active'), ($2, $2, '見本 B', 'active')`, [a, b]);
    for (const [i, id] of ['1', '2', '3'].entries()) await put(id, a, i);
    await put('1', b, 10);
    assert.equal(await claim(), `${a}-1`, 'はじめは古い順');
    assert.equal(await claim(), `${b}-1`, '動いている数の少ない会社を先にする');
    assert.equal(await claim(), `${a}-2`);
    assert.equal(await claim(), undefined, 'A は 2 件動いているので、3 件目は待つ');
    await db.query(`update runs set heartbeat_at = now() - interval '10 minutes' where id = $1`, [`${a}-1`]);
    assert.equal(await claim(), `${a}-3`, '印の切れた実行は、動いている数に入れない');
    await put('4', a, 5);
    await db.query(`update tenants set status = 'suspended' where id = $1`, [a]);
    assert.equal(await claim(9), undefined, '止めている会社の分は取り出さない');
  } finally {
    await db.query('rollback').catch(() => undefined);
    await db.end();
  }
});
