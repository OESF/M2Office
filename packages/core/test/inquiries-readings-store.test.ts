/**
 * @file 問い合わせの置き場（PostgreSQL）の、届いた 1 通の見立ての単体テスト（仕様書 第60.18.5節）。
 * 見立ての残し方・初めの 1 通の見分け・同じお客様の直近の件数・分けたときの移し方・会社の境目。
 */

import assert from 'node:assert/strict';
import { PostgresInquiryStore } from '../src/index.js';
import { dbTest } from './db.js';

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 見立てを 1 通ごとに残し、初めの 1 通を見分け、同じお客様の直近の件数を数える。ほかの会社からは見えない', { url: APP, migration: 296, ready: (c) => c.query('select signal, fresh from inquiry_events limit 0') }, async () => {
  const store = new PostgresInquiryStore(APP);
  const t = 't-alpha';
  const email = `reading-${Date.now()}@mihon.example`;
  const made: string[] = [];
  const mk = async () => {
    const id = await store.create(t, { from: { name: '', company: '', phone: '', email }, contactId: null, channel: 'mail', category: 'その他', summary: '用件', source: '不明', temperature: 'normal', receivedBy: 'mailbox', createdBy: 'mailbox' });
    made.push(id);
    return id;
  };
  try {
    const [a, b] = [await mk(), await mk()];
    const add = (id: string, at: string, summary: string, reading: { signal: 'unhappy' | 'cancel' | null; fresh: boolean } | null) =>
      store.addEvent(t, id, { direction: 'in', channel: 'mail', summary, body: null, createdBy: 'mailbox', at, reading });
    const e1 = await add(a, '2026-12-01T00:00:00.000Z', '見積もりのお願い', { signal: null, fresh: true });
    const e2 = await add(a, '2026-12-02T00:00:00.000Z', '返事が遅い', { signal: 'unhappy', fresh: false });
    await add(a, '2026-12-03T00:00:00.000Z', '読めなかった', null);
    const of = async (tenant: string) => (await store.readings(tenant, '2026-11-30T00:00:00.000Z')).filter((r) => made.includes(r.inquiryId));
    assert.deepEqual((await of(t)).map((r) => [r.id, r.first, r.signal, r.fresh]), [[e1, true, null, true], [e2, false, 'unhappy', false]], '見立ての無いものは返さない');
    assert.equal((await of('t-beta')).length, 0);
    const recent = await store.recentFrom(t, { email: email.toUpperCase() }, '2026-11-30T00:00:00.000Z');
    assert.equal(recent.count, 3);
    assert.equal(recent.summaries[0], '読めなかった', '新しい順');
    assert.equal((await store.recentFrom('t-beta', { email }, '2026-11-30T00:00:00.000Z')).count, 0);
    assert.equal((await store.recentFrom(t, {}, '2026-11-30T00:00:00.000Z')).count, 0, '相手が分からなければ数えない');
    await store.moveEvent(t, e2, b, { signal: 'cancel', fresh: false });
    const moved = (await of(t)).find((r) => r.id === e2);
    assert.deepEqual([moved?.inquiryId, moved?.first, moved?.signal], [b, true, 'cancel']);
  } finally {
    for (const id of made) await store.delete(t, id).catch(() => undefined);
    await store.close();
  }
});
