/**
 * @file 実行の一覧の絞り込み・本人による削除・1 年を過ぎた記録の片付けの、置き場（PostgreSQL、移行 289）の確かめ。会社の境目を見る。
 *
 * @see 仕様書 第6.2.4.2節・第6.6.8.2節・第19.3節、ADR-0222
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresRepository } from '../src/index.js';
import { dbTest } from './db.js';

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const [A, B] = ['t-alpha', 't-beta'];

dbTest('実行の記録: 条件で絞り、本人だけが削除でき、1 年を過ぎた途中の記録を消す。ほかの会社には触れない', { url: APP, migration: 289, ready: (c) => c.query('select records_purged_at, owner_removed_at from runs limit 0') }, async () => {
  const repo = new PostgresRepository(APP);
  const c = new pg.Client({ connectionString: APP });
  await c.connect();
  const tag = randomUUID();
  const user = `u-test-${tag}`;
  const now = new Date();
  const agent = `x-${tag}`;
  // 新しい完了・新しい失敗（定時実行）・動いている・2000 年の完了
  const runs = [['new', 'menu', 'completed', now], ['failed', 'schedule', 'failed', now], ['live', 'menu', 'running', now], ['old', 'menu', 'completed', new Date('2000-01-01T00:00:00Z')]] as const;
  const id = (k: string) => `r-${k}-${tag}`;
  try {
    await c.query(`select set_config('app.tenant_id', $1, false)`, [A]);
    await c.query('insert into users (id, tenant_id, email, display_name) values ($1, $2, $3, $4)', [user, A, `${tag}@x.example`, '確かめ']);
    for (const [k, origin, status, at] of runs) {
      await c.query(`insert into jobs (id, tenant_id, agent_id, agent_version, requested_by, origin, input, agent_name) values ($1, $2, $3, 1, $4, $5, $6, '確かめの業務')`, [`j-${k}-${tag}`, A, agent, user, origin, JSON.stringify({ q: '頼み' })]);
      await c.query('insert into runs (id, job_id, tenant_id, status, started_at, ended_at) values ($1, $2, $3, $4, $5, $5)', [id(k), `j-${k}-${tag}`, A, status, at]);
      for (const [seq, out] of [{ tools: [{ name: 'x' }] }, { text: '答え', tools: [{ name: 'x' }] }].entries()) {
        await c.query(`insert into run_steps (id, run_id, seq, step_id, kind, status, input, output) values ($1, $2, $3, 's', 'agent', 'succeeded', '{"p":1}', $4)`, [`s-${k}-${seq}-${tag}`, id(k), seq, JSON.stringify(out)]);
      }
      await c.query(`insert into artifacts (id, run_id, tenant_id, kind, title, body) values ($1, $2, $3, 'markdown', '結果', '本文')`, [`a-${k}-${tag}`, id(k), A]);
    }
    const since = new Date(now.getTime() - 86_400_000).toISOString();
    const list = async (f: Parameters<PostgresRepository['countRuns']>[1], tenant = A) => {
      const rows = (await repo.listRunsWithJobs(tenant, { agentId: agent, ...f, limit: 50 })).map((r) => r.run.id.slice(2, -tag.length - 1)).sort();
      assert.equal(await repo.countRuns(tenant, { agentId: agent, ...f }), rows.length, '件数は一覧と同じ条件で数える');
      return rows;
    };
    assert.deepEqual(await list({}), ['failed', 'live', 'new', 'old']);
    assert.deepEqual(await list({ since }), ['failed', 'live', 'new']);
    assert.deepEqual(await list({ since, origin: 'schedule' }), ['failed']);
    assert.deepEqual(await list({ since, status: 'completed', requestedBy: user }), ['new']);
    assert.deepEqual(await list({}, B), []);
    const facets = await repo.runFacets(A, since);
    assert.equal(facets.agents.find((x) => x.id === agent)?.name, '確かめの業務');
    assert.ok(facets.userIds.includes(user) && facets.origins.includes('schedule'));
    assert.ok(!(await repo.runFacets(B, since)).userIds.includes(user));

    // 片付け: 終わった 2000 年のものだけ。ほかの会社からは触れない
    const before = new Date('2000-06-01T00:00:00Z').toISOString();
    assert.deepEqual((await repo.listRunsToCompact(A, before, 1000)).filter((x) => x.endsWith(tag)), [id('old')]);
    assert.ok(!(await repo.listRunsToCompact(B, before, 1000)).includes(id('old')));
    const [first, second] = await repo.listRunSteps(A, id('old'));
    const kept = [{ ...second!, input: null, output: { text: '答え' } }];
    await repo.compactRun(B, id('old'), kept, [first!.id], now.toISOString());
    assert.equal((await repo.listRunSteps(A, id('old'))).length, 2);
    await repo.compactRun(A, id('old'), kept, [first!.id], now.toISOString());
    assert.deepEqual((await repo.listRunSteps(A, id('old'))).map((s) => [s.input, s.output]), [[null, { text: '答え' }]]);
    assert.equal((await repo.listArtifacts(A, id('old'))).length, 1, '本人の結果は残す');
    assert.ok(!(await repo.listRunsToCompact(A, before, 1000)).includes(id('old')), '2 度は片付けない');

    // 削除: 本人の、終わったものだけ
    await repo.removeRun(A, 'u-other', id('new'), now.toISOString());
    await repo.removeRun(B, user, id('new'), now.toISOString());
    await repo.removeRun(A, user, id('live'), now.toISOString());
    assert.deepEqual([(await repo.listArtifacts(A, id('new'))).length, (await repo.listArtifacts(A, id('live'))).length], [1, 1]);
    await repo.removeRun(A, user, id('new'), now.toISOString());
    assert.equal((await repo.listArtifacts(A, id('new'))).length, 0);
    assert.deepEqual(await list({ since, requestedBy: user }), ['failed', 'live'], '本人の一覧から外れる');
    assert.deepEqual(await list({ since, requestedBy: user, removed: true }), ['failed', 'live', 'new'], '管理者の一覧には残る');
    assert.deepEqual((await repo.getJob(A, `j-new-${tag}`))?.input, { q: '頼み' });
    const later = new Date(now.getTime() + 1000).toISOString();
    await repo.clearRemovedInputs(B, later);
    assert.deepEqual((await repo.getJob(A, `j-new-${tag}`))?.input, { q: '頼み' });
    await repo.clearRemovedInputs(A, later);
    assert.deepEqual((await repo.getJob(A, `j-new-${tag}`))?.input, {});
  } finally {
    await c.query('delete from jobs where tenant_id = $1 and requested_by = $2', [A, user]);
    await c.query('delete from users where tenant_id = $1 and id = $2', [A, user]);
    await c.end();
    await repo.close?.();
  }
});
