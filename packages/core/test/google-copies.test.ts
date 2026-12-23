/**
 * @file Google を切断したときに消す写し（PostgreSQL、移行 278）の確かめ。メールや予定の入った秘書の答えと番号だけを、本人の分に限って消すことを見る。
 * 期限の知らせの控えと、運営が見る各社の様子も、同じ移行なのでここで見る。
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresGoogleAgentStore, PostgresGoogleCopies, PostgresRepository } from '../src/index.js';
import { dbTest } from './db.js';

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OPS = 'postgres://m2office_ops:m2office_ops@localhost:3105/m2office';
const need = { url: APP, migration: 278, ready: (c: pg.Client) => c.query('select google from conversations limit 0') };
const [A, B] = ['t-alpha', 't-beta'];

/** 試しの利用者を作り、終わったら消す。 */
async function withUsers(fn: (c: pg.Client, me: string, other: string, tag: string) => Promise<void>) {
  const c = new pg.Client({ connectionString: APP });
  await c.connect();
  const tag = randomUUID();
  const [me, other] = [`u-me-${tag}`, `u-ot-${tag}`];
  await c.query(`select set_config('app.tenant_id', $1, false)`, [A]);
  try {
    for (const u of [me, other]) await c.query('insert into users (id, tenant_id, email, display_name) values ($1, $2, $3, $4)', [u, A, `${u}@x.example`, '確かめ']);
    await fn(c, me, other, tag);
  } finally {
    await c.query('delete from conversations where user_id = any($1)', [[me, other]]).catch(() => undefined);
    await c.query('delete from schedule_requests where requested_by = any($1)', [[me, other]]).catch(() => undefined);
    await c.query('delete from crm_accounts where id = $1', [`a-${tag}`]).catch(() => undefined);
    await c.query('delete from sales_mail_seen where user_id = any($1)', [[me, other]]).catch(() => undefined);
    await c.query('delete from google_contact_prefs where user_id = $1', [me]).catch(() => undefined);
    await c.query('delete from project_calendar_events where user_id = any($1)', [[me, other]]).catch(() => undefined);
    await c.query('delete from users where id = any($1)', [[me, other]]).catch(() => undefined);
    await c.end();
  }
}

dbTest('切断: メールや予定の入った秘書の答えと番号だけを消し、ほかの答えとほかの人の分は残す', need, async () => {
  const repo = new PostgresRepository(APP);
  const copies = new PostgresGoogleCopies(APP);
  try {
    await withUsers(async (c, me, other, tag) => {
      const talk = (id: string, userId: string, over: Record<string, unknown>) => repo.appendConversation({
        id: `${id}-${tag}`, tenantId: A, userId, message: '頼み', reply: '答え', layer: 'full', agentId: null, runId: null, createdAt: new Date().toISOString(), ...over,
      } as never);
      await talk('mail', me, { google: true });
      await talk('plain', me, { google: false, message: '予定という言葉があっても、印が無いと分かっている' });
      await talk('old-mail', me, { mentions: [{ kind: 'mail', title: '件名', id: 'm' }] });
      await talk('old-word', me, { message: '明日の予定は？' });
      await talk('old-plain', me, { message: '就業規則を教えて' });
      await talk('theirs', other, { google: true });
      await c.query(`insert into schedule_requests (id, tenant_id, requested_by, title, thread_id, expires_at) values ($1, $2, $3, '打ち合わせ', 'th', now()), ($4, $2, $5, '打ち合わせ', 'th', now())`, [`s1-${tag}`, A, me, `s2-${tag}`, other]);
      await c.query(`insert into project_calendar_events (tenant_id, user_id, item_id, event_id, day, title) values ($1, $2, $3, 'e', current_date, '作業')`, [A, me, `i-${tag}`]);

      await c.query(`insert into sales_mail_seen (tenant_id, user_id, mail_id) values ($1, $2, 'm1'), ($1, $3, 'm1')`, [A, me, other]);
      await c.query(`select set_config('app.user_id', $1, false)`, [me]);
      await c.query(`insert into google_contact_prefs (tenant_id, user_id, auto, group_name) values ($1, $2, true, '名刺')`, [A, me]);

      await c.query(`insert into crm_accounts (id, tenant_id, name, name_key) values ($1, $2, '見本商店', $1)`, [`a-${tag}`, A]);
      await c.query(`insert into crm_events (id, tenant_id, account_id, kind, at, summary, source, source_id, user_id, home_id) values ($1, $2, $3, 'mail_in', now(), '見積もりの相談', 'mail', $1, $4, $3)`, [`e-${tag}`, A, `a-${tag}`, me]);

      assert.deepEqual(await copies.purgeUser(B, me), { answers: 0, ids: 0 }, 'ほかの会社からは消せない');
      assert.deepEqual(await copies.purgeUser(A, me), { answers: 3, ids: 4 });
      assert.deepEqual((await c.query('select auto, group_name from google_contact_prefs where user_id = $1', [me])).rows, [{ auto: false, group_name: null }]);
      assert.equal((await c.query('select 1 from sales_mail_seen where user_id = $1', [other])).rowCount, 1);
      const left = (await c.query('select id from conversations where user_id = any($1) order by id', [[me, other]])).rows.map((r) => String(r.id).replace(`-${tag}`, ''));
      assert.deepEqual(left.sort(), ['old-plain', 'plain', 'theirs']);
      assert.equal((await c.query('select 1 from crm_events where user_id = $1', [me])).rowCount, 1, 'お客様の記録の出来事は、会社の仕事の記録として残す');
      const threads = (await c.query('select id, thread_id from schedule_requests where requested_by = any($1) order by id', [[me, other]])).rows.map((r) => r.thread_id);
      assert.deepEqual(threads, [null, 'th'], '日程の調整そのものは残し、番号だけを消す');
    });
  } finally {
    await copies.close();
    await repo.close();
  }
});

dbTest('期限の知らせと頼んだ日は 1 度だけ控える。届け出の記録は付けて取り消せる', need, async () => {
  const store = new PostgresGoogleAgentStore(APP);
  const c = new pg.Client({ connectionString: APP });
  await c.connect();
  await c.query(`select set_config('app.tenant_id', $1, false)`, [B]);
  const before = (await c.query('select * from google_agent_links where tenant_id = $1', [B])).rows[0] ?? null;
  try {
    await c.query('delete from google_agent_links where tenant_id = $1', [B]);
    const marks = [];
    for (const [day, stage] of [['1999-02-01', 30], ['1999-02-01', 30], ['1999-02-01', 7], ['1999-02-01', 14], ['1999-03-01', 30]] as const) marks.push(await store.markDeadlineNoticed(B, day, stage));
    assert.deepEqual(marks, [true, false, true, false, true], '期限の日が変われば、改めて知らせる');
    assert.deepEqual([await store.markPeopleAsked(B, '1999-01-01'), await store.markPeopleAsked(B, '1999-01-07'), await store.markPeopleAsked(B, '1999-01-08')], [true, false, true]);
    await store.saveExceptionFiled(B, { at: '1999-01-01T00:00:00.000Z', by: 'u' });
    assert.deepEqual(await store.exceptionFiled(B), { at: '1999-01-01T00:00:00.000Z', by: 'u' });
    await store.saveExceptionFiled(B, null);
    assert.equal(await store.exceptionFiled(B), null);
    const link = (await store.link(B))!;
    assert.deepEqual([link.state, link.externalMail], ['rest', null]);
    await store.saveLink({ ...link, externalMail: false });
    assert.equal((await store.link(B))!.externalMail, false);
  } finally {
    await c.query('delete from google_agent_links where tenant_id = $1', [B]);
    if (before) {
      const cols = Object.keys(before);
      await c.query(`insert into google_agent_links (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((k) => (k === 'checks' ? JSON.stringify(before[k]) : before[k])));
    }
    await c.end(); await store.close();
  }
});

dbTest('運営が見る各社の様子: 数と状態だけを返し、会社の側のロールでは読めない', { ...need, url: OPS, ready: (c) => c.query('select * from ops.google_agent_states() limit 0') }, async () => {
  const ops = new pg.Client({ connectionString: OPS });
  const app = new pg.Client({ connectionString: APP });
  await Promise.all([ops.connect(), app.connect()]);
  try {
    const r = await ops.query('select * from ops.google_agent_states()');
    assert.deepEqual(r.fields.map((f) => f.name), ['tenant_id', 'name', 'state', 'client', 'connected', 'granted', 'checked_at', 'external_mail', 'busiest']);
    await assert.rejects(app.query('select * from ops.google_agent_states()'), /permission denied/);
  } finally {
    await Promise.all([ops.end(), app.end()]);
  }
});
