/**
 * @file 退職した人の利用を止め、30 日後に本人の記憶を消すこと（仕様書 第11.14.1節、ADR-0237）の確かめ。
 *
 * 見回りの判断（最後の管理者は止めない・失敗したら次の回でやり直す・知らせる相手）と、置き場（移行 312。30 日より前は消さない・
 * 戻したら消さない・ほかの人と会社の知識は残る・退職日を直したらやり直す・「止めない」を守る）を見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { AuditEvent, Notification, User } from '@m2office/shared';
import {
  HrService, LeftPeople, PostgresHrStore, PostgresPersonalDataStore, PostgresRepository, silentLogger,
  type DueStopLogin, type LeftPeopleDeps, type Repository,
} from '../src/index.js';
import { dbTest } from './db.js';

const NOW = new Date('2027-04-01T00:30:00+09:00');
const user = (id: string, roles: User['roles'], status: User['status'] = 'active'): User =>
  ({ id, tenantId: 't', email: `${id}@a.example`, displayName: id, roles, status });

function fake(users: User[], due: DueStopLogin[], over: Partial<LeftPeopleDeps> = {}) {
  const log = { done: [] as string[], cannot: [] as string[], notices: [] as Notification[], audits: [] as AuditEvent[], cleaned: [] as string[] };
  const repo = {
    listTenantIds: async () => ['t'],
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    updateUser: async (u: User) => { users = users.map((x) => (x.id === u.id ? u : x)); },
    createNotification: async (n: Notification) => { log.notices.push(n); },
    appendAudit: async (e: AuditEvent) => { log.audits.push(e); },
  } as unknown as Repository;
  const people = new LeftPeople({
    repo, logger: silentLogger,
    stopRuns: async (_t, id) => { log.cleaned.push(id); return ['r1']; },
    purgeGoogle: async () => 0, disconnectAgent: async () => false, purgeLibrary: async () => 0, removeWordPress: async () => undefined,
    hr: {
      dueStopLogins: async () => due.filter((d) => !log.done.includes(d.taskId)),
      markLoginStopped: async (_t, id) => { log.done.push(id); },
      noticeCannotStop: async (_t, d) => { log.cannot.push(d.taskId); },
    },
    store: { due: async () => [], purge: async () => null },
    ...over,
  });
  return { people, log, now: () => users };
}
const due = (userId: string): DueStopLogin => ({ taskId: `task-${userId}`, employeeId: `e-${userId}`, userId });

test('退職日の翌日が来た人を止め、片付け、ほかの管理者にだけ知らせる', async () => {
  const f = fake([user('boss', ['admin']), user('gone', ['admin']), user('member', ['member']), user('old', ['admin'], 'disabled')], [due('gone')]);
  assert.deepEqual(await f.people.sweep(NOW), { stopped: 1, purged: 0 });
  assert.equal(f.now().find((u) => u.id === 'gone')!.status, 'disabled');
  assert.deepEqual(f.log.cleaned, ['gone']);
  assert.deepEqual(f.log.notices.map((n) => n.userId), ['boss'], '本人・管理者でない人・止まっている管理者には知らせない');
  assert.deepEqual(f.log.audits.map((a) => [a.action, a.detail]), [['user.auto-disable', { stoppedRuns: 1 }]]);
  assert.deepEqual(await f.people.sweep(NOW), { stopped: 0, purged: 0 }, '2 度は止めない');
});

test('最後の管理者は止めず、担当者に知らせる。ほかの管理者ができたら止める', async () => {
  const people = [user('gone', ['admin']), user('member', ['member'])];
  const f = fake(people, [due('gone')]);
  assert.equal((await f.people.sweep(NOW)).stopped, 0);
  assert.deepEqual([f.log.cannot, f.log.done, f.log.cleaned], [['task-gone'], [], []], '何も変えない');
  people[1]!.roles = ['admin'];
  assert.equal((await f.people.sweep(NOW)).stopped, 1);
});

test('片付けに失敗したら手続きを残し、次の回でやり直す。1 人の失敗で、ほかの人を止め忘れない', async () => {
  let fail = true;
  const f = fake([user('boss', ['admin']), user('a', ['member']), user('b', ['member'])], [due('a'), due('b')], {
    purgeGoogle: async (_t, id) => { if (fail && id === 'a') throw new Error('つながらない'); },
  });
  assert.equal((await f.people.sweep(NOW)).stopped, 2, '片付けに失敗しても、利用は止まっている');
  assert.deepEqual(f.log.done, ['task-b']);
  assert.deepEqual(f.log.audits.map((a) => [a.targetId, a.detail]), [['a', {}], ['b', { stoppedRuns: 1 }]], '止めたことは、片付けの失敗にかかわらず残す');
  fail = false;
  await f.people.sweep(NOW);
  assert.deepEqual(f.log.notices.map((n) => n.title), ['aさんの利用を止めました', 'bさんの利用を止めました'], '知らせは 1 人に 1 度だけ');
  assert.deepEqual(f.log.done, ['task-b', 'task-a']);
  assert.ok(f.log.cleaned.filter((x) => x === 'a').length === 2, 'もう止まっていても、片付けはやり直す');
});

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const need = { url: OWNER, migration: 312, ready: (c: pg.Client) => c.query('select skipped, personal_purged_at from hr_tasks, users limit 0') };

/** 使い捨ての会社を作り、終わったら消す。 */
async function withTenant(work: (x: { t: string; db: pg.Pool; repo: PostgresRepository; addUser: (id: string, role: string) => Promise<string> }) => Promise<void>): Promise<void> {
  const db = new pg.Pool({ connectionString: OWNER, max: 2 });
  const repo = new PostgresRepository(APP);
  const t = `t-left-${randomUUID().slice(0, 8)}`;
  try {
    await db.query(`insert into tenants (id, name, subdomain) values ($1, '見本の会社', $1)`, [t]);
    await work({
      t, db, repo,
      addUser: async (id, role) => {
        const uid = `${t}-${id}`;
        await repo.createUser({ id: uid, tenantId: t, email: `${id}@${t}.example`, displayName: id, roles: [role as User['roles'][number]], status: 'active' });
        return uid;
      },
    });
  } finally {
    await db.query('delete from tenants where id = $1', [t]).catch(() => undefined);
    await db.end();
    await repo.close();
  }
}

dbTest('記憶などを消す: 30 日を過ぎた人だけ。戻した人・ほかの人・会社の知識は残る', need, async () => {
  await withTenant(async ({ t, db, repo, addUser }) => {
    const store = new PostgresPersonalDataStore(APP);
    try {
      const [gone, back, other] = [await addUser('gone', 'member'), await addUser('back', 'member'), await addUser('other', 'member')];
      const at = new Date().toISOString();
      await repo.saveKnowledge({ id: `${t}-k`, tenantId: t, kind: 'promoted', title: '締め日', body: '見本商事の締め日は 20 日', source: '秘書', compartment: null, updatedAt: at });
      for (const u of [gone, back, other]) {
        await repo.createMemory({ id: `${u}-m`, tenantId: t, userId: u, text: '朝は早い', source: 'secretary', kind: 'fact', createdAt: at });
        await repo.saveConversationDigest({ tenantId: t, userId: u, day: '2027-01-01', summary: '打ち合わせ', compartment: null, createdAt: at });
        await db.query(`insert into user_profiles (tenant_id, user_id, body) values ($1, $2, '朝が早い')`, [t, u]);
        await db.query(`insert into case_notes (id, tenant_id, user_id, title, last_day) values ($1, $2, $3, '見積', '2027-01-01')`, [`${u}-c`, t, u]);
        await db.query(`insert into conversations (id, tenant_id, user_id, message, reply, layer, search_text) values ($1, $2, $3, 'はい', 'はい', 'direct', 'はい')`, [`${u}-v`, t, u]);
        await db.query(`insert into secretary_memos (id, tenant_id, user_id, body, kind, source) values ($1, $2, $3, '電話する', 'note', 'secretary')`, [`${u}-n`, t, u]);
        for (const [id, knowledge] of [['yes', `${t}-k`], ['no', null]] as const) {
          await db.query(`insert into promotions (id, tenant_id, user_id, text, status, knowledge_id) values ($1, $2, $3, '見本', $4, $5)`, [`${u}-${id}`, t, u, knowledge ? 'approved' : 'rejected', knowledge]);
        }
      }
      const left = async (u: string) => {
        const n: Record<string, number> = {};
        for (const table of ['memories', 'conversation_digests', 'user_profiles', 'case_notes', 'conversations', 'secretary_memos', 'promotions']) {
          n[table] = Number((await db.query(`select count(*) from ${table} where tenant_id = $1 and user_id = $2`, [t, u])).rows[0].count);
        }
        return Object.values(n);
      };
      for (const u of [gone, back]) await repo.updateUser({ ...(await repo.findUserById(t, u))!, status: 'disabled' });
      const before = new Date(Date.now() - 30 * 86_400_000);
      assert.deepEqual(await store.due(t, before), [], '止めた直後は消さない');
      await db.query(`update users set disabled_at = now() - interval '31 days' where tenant_id = $1 and status = 'disabled'`, [t]);
      assert.deepEqual((await store.due(t, before)).sort(), [back, gone].sort());
      // 一覧を読んだ後に、管理者が利用を戻した
      await repo.updateUser({ ...(await repo.findUserById(t, back))!, status: 'active' });
      assert.equal(await store.purge(t, back, before), null, '戻した人は消さない');
      assert.equal(await store.purge(t, gone, before), 7);
      assert.deepEqual(await left(gone), [0, 0, 0, 0, 0, 0, 1], '会社の知識にした記録だけが残る');
      assert.deepEqual(await left(back), [1, 1, 1, 1, 1, 1, 2]);
      assert.deepEqual(await left(other), [1, 1, 1, 1, 1, 1, 2]);
      assert.equal((await repo.listKnowledge(t)).length, 1, '会社の知識は残る');
      assert.deepEqual(await store.due(t, before), [], '消した人は、もう見ない');
      // 戻してからまた止めたら、もう一度数える
      await repo.updateUser({ ...(await repo.findUserById(t, gone))!, status: 'active' });
      await repo.updateUser({ ...(await repo.findUserById(t, gone))!, status: 'disabled' });
      await db.query(`update users set disabled_at = now() - interval '31 days' where id = $1`, [gone]);
      assert.deepEqual(await store.due(t, before), [gone]);
    } finally {
      await store.close();
    }
  });
});

dbTest('退職の手続き: 翌日に止める手続きを作り、日を直すとやり直し、「止めない」を守る', need, async () => {
  await withTenant(async ({ t, db, repo, addUser }) => {
    const store = new PostgresHrStore(APP);
    try {
      const boss = await addUser('boss', 'admin');
      const staff = await addUser('staff', 'member');
      const hr = new HrService({ store, repo });
      const on = async (enabled: boolean) => repo.saveTenantSettings(t, 'hr', { ...(await repo.getTenantSettings(t)).hr, enabled }, boss);
      await on(true);
      const made = await hr.create(t, boss, { name: '見本 太郎', email: `staff@${t}.example`, hiredOn: '2020-04-01' });
      assert.ok('employee' in made);
      const id = made.employee.id;
      const task = async () => (await hr.detail(t, boss, id))!.tasks.find((x) => x.code === 'stop-login')!;
      const day = (s: string) => new Date(`${s}T09:00:00+09:00`);

      await hr.leave(t, boss, id, { leftOn: '2027-03-31', reason: '自己都合' });
      assert.equal((await hr.detail(t, boss, id))!.employee.userId, staff, '同じメールアドレスの利用者に結び付く');
      assert.equal((await task()).dueOn, '2027-04-01');
      assert.deepEqual(await hr.dueStopLogins(t, day('2027-03-31')), [], '退職日のうちは止めない');
      assert.equal((await hr.dueStopLogins(t, day('2027-04-01')))[0]?.userId, staff);
      await on(false);
      assert.deepEqual(await hr.dueStopLogins(t, day('2027-04-01')), [], '人事・給与を切っている会社では止めない');
      await on(true);
      assert.equal(await hr.setTaskDone(t, boss, (await task()).id, true), null, '人が済んだにはできない');

      // 止めた後に、退職日の誤りを直す
      await hr.markLoginStopped(t, (await task()).id);
      await hr.leave(t, boss, id, { leftOn: '2027-03-31', reason: '会社都合' });
      assert.ok((await task()).doneAt, '日が同じなら、やり直さない');
      assert.ok('error' in await hr.keepLogin(t, boss, (await task()).id, true), '止めた後は選べない');
      await hr.leave(t, boss, id, { leftOn: '2027-06-30' });
      assert.deepEqual([(await task()).dueOn, (await task()).doneAt], ['2027-07-01', null]);

      // 使い続ける
      const kept = await hr.keepLogin(t, boss, (await task()).id, true);
      assert.ok(!('error' in kept) && kept.skipped);
      await hr.leave(t, boss, id, { leftOn: '2027-07-31' });
      assert.deepEqual(await hr.dueStopLogins(t, day('2028-01-01')), [], '日を直しても、止めないまま');
      const again = await hr.keepLogin(t, boss, (await task()).id, false);
      assert.ok(!('error' in again) && !again.skipped && again.dueOn === '2027-08-01');
      assert.equal((await hr.dueStopLogins(t, day('2027-08-01'))).length, 1);

      // この仕組みが入る前の退職（期限が空）は、自動では止めない
      await db.query(`update hr_tasks set due_on = null where tenant_id = $1 and code = 'stop-login'`, [t]);
      assert.deepEqual(await hr.dueStopLogins(t, day('2030-01-01')), []);
    } finally {
      await store.close?.();
    }
  });
});
