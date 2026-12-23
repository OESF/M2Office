/**
 * @file AI のための Google のつなぎの置き場（PostgreSQL、移行 275）の確かめ。会社の境目と、消し方・数え方を見る。
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresGoogleAgentStore, type StoredGoogleQuestion } from '../src/index.js';
import { dbTest } from './db.js';

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const [A, B] = ['t-alpha', 't-beta'];

dbTest('AI のための Google の置き場: 許可・問い・回数を会社ごとに書いて読み、ほかの会社からは見えない', { url: APP, migration: 276, ready: (c) => c.query('select read_blocked_at from google_agent_grants limit 0') }, async () => {
  const store = new PostgresGoogleAgentStore(APP);
  const c = new pg.Client({ connectionString: APP });
  await c.connect();
  const tag = randomUUID();
  const user = `u-test-${tag}`;
  const at = new Date().toISOString();
  const day = '1999-01-01';
  const q: StoredGoogleQuestion = {
    id: randomUUID(), tenantId: A, userId: user, runId: `r-${tag}`, approvalId: `a-${tag}`, callKey: 's:0', product: 'gmail', tool: 'send_message',
    title: '許可しますか？', message: '中身', choices: [{ value: 'ALLOW_ONCE', label: '今回だけ' }], stateEnc: 'enc', choice: null, createdAt: at, expiresAt: new Date(Date.now() - 1000).toISOString(),
  };
  try {
    await c.query(`select set_config('app.tenant_id', $1, false)`, [A]);
    await c.query('insert into users (id, tenant_id, email, display_name) values ($1, $2, $3, $4)', [user, A, `${tag}@x.example`, '確かめ']);
    await c.query(`insert into jobs (id, tenant_id, agent_id, agent_version, requested_by, origin) values ($1, $2, 'x', 1, $3, 'menu')`, [`j-${tag}`, A, user]);
    await c.query(`insert into runs (id, job_id, tenant_id, status) values ($1, $2, $3, 'awaiting_approval')`, [q.runId, `j-${tag}`, A]);
    await c.query(`insert into run_steps (id, run_id, seq, step_id, kind, status) values ($1, $2, 0, 'google:question', 'approval', 'awaiting')`, [`s-${tag}`, q.runId]);
    await c.query(`insert into approvals (id, run_step_id, tenant_id, present) values ($1, $2, $3, '')`, [q.approvalId, `s-${tag}`, A]);

    assert.match(await store.deadline(), /^\d{4}-\d{2}-\d{2}$/);
    const limits = await store.limits();
    assert.ok(limits.daily > limits.reserve && limits.reserve >= 0);

    await store.saveGrant({ tenantId: A, userId: user, refreshTokenEnc: 'e1', googleEmail: 'x@x.example', scopes: ['tasks'], connectedAt: at, checkedAt: at });
    assert.equal(await store.grant(B, user), null);
    assert.equal((await store.markReadBlocked(A, user, at)).user, true);
    assert.equal((await store.markReadBlocked(A, user, at)).user, false, '知らせるのは 1 度だけ');
    await store.clearReadBlocked(B, user);
    assert.equal((await store.markReadBlocked(A, user, at)).user, false, 'ほかの会社からは消せない');
    await store.clearReadBlocked(A, user);
    assert.equal((await store.markReadBlocked(A, user, at)).user, true, '読めるようになった後は、もう一度知らせる');
    assert.ok((await store.grants(A)).some((g) => g.userId === user));
    assert.equal(await store.deleteGrant(A, user, 'ほかの許可'), null, '違う許可なら消さない');
    assert.equal(await store.deleteGrant(B, user), null);
    assert.equal((await store.deleteGrant(A, user, 'e1'))?.refreshTokenEnc, 'e1');

    await store.saveQuestion(q);
    assert.equal(await store.questionOfApproval(B, q.approvalId), null);
    assert.deepEqual((await store.questionOfApproval(A, q.approvalId))?.choices, q.choices);
    assert.equal((await store.questionOfCall(A, q.runId, 's:0'))?.id, q.id);
    assert.equal((await store.openQuestions(A, user)).length, 1);
    assert.equal((await store.openQuestions(A, 'u-other')).filter((x) => x.id === q.id).length, 0);
    assert.ok((await store.expiredQuestions(A, at)).some((x) => x.id === q.id));
    assert.equal(await store.answerQuestion(B, q.id, 'ALLOW_ONCE'), false);
    assert.deepEqual([await store.answerQuestion(A, q.id, 'ALLOW_ONCE'), await store.answerQuestion(A, q.id, 'DENY')], [true, false], '後の答えで上書きしない');
    assert.equal((await store.questionOfApproval(A, q.approvalId))?.choice, 'ALLOW_ONCE');
    await store.pruneQuestions(A);
    assert.ok(await store.questionOfApproval(A, q.approvalId), '動いている実行の問いは残す');
    await c.query(`update runs set status = 'cancelled' where id = $1`, [q.runId]);
    assert.ok(await store.pruneQuestions(A) >= 1, '終わった実行の問いは消す');
    await store.saveQuestion(q);
    await store.deleteQuestion(A, q.id);
    assert.equal(await store.questionOfApproval(A, q.approvalId), null);

    await Promise.all([store.addUsage(A, { day, product: 'gmail', units: 10 }), store.addUsage(A, { day, product: 'gmail', units: 1 })]);
    assert.deepEqual((await store.usage(A, day)).filter((r) => r.day === day), [{ day, product: 'gmail', units: 11 }]);
    assert.equal((await store.usage(B, day)).filter((r) => r.day === day).length, 0);
    assert.equal(await store.pruneUsage(A, '1999-01-02'), 1);

    // 会社を決めずに読んでも、何も見えない
    await c.query(`select set_config('app.tenant_id', '', false)`);
    assert.equal((await c.query('select 1 from google_agent_grants')).rowCount, 0);
    await assert.rejects(c.query('select google_mcp_deadline from ops.platform_settings'), /permission denied/);
    await assert.rejects(c.query('select google_mcp_daily_limit from ops.platform_settings'), /permission denied/);
  } finally {
    await c.query(`select set_config('app.tenant_id', $1, false)`, [A]).catch(() => undefined);
    await c.query('delete from approvals where id = $1', [q.approvalId]).catch(() => undefined);
    await c.query('delete from jobs where id = $1', [`j-${tag}`]).catch(() => undefined);
    await c.query('delete from users where id = $1', [user]).catch(() => undefined);
    await store.pruneUsage(A, '1999-01-02').catch(() => undefined);
    await c.end(); await store.close();
  }
});
