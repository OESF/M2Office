/**
 * @file 制度の見張りの運営の API（仕様書 第59.4節〜第59.7節）の確かめ。
 *
 * 処理できるのは運営管理者だけ、公式のページと見比べた印が無ければ表に入れない、案の段階は「予定」で入れる、
 * 知らせは新しいものを見つけた回と月曜だけ、を見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, LawWatch, MemoryLawWatchStore, MockPageFetcher, type NewLawChange, type Operator, type OpsStore } from '@m2office/core';
import type { TaxRateEntry } from '@m2office/shared';
import { opsApp } from '../src/ops/app.js';
import { lawWatchScheduled, notifyLawWatch, opsLawWatch } from '../src/ops/law-watch.js';

const log = createLogger({ service: 'test', level: 'error', format: 'json', write: () => undefined });
const config = { login: null, googleDomains: [] as string[], devLogin: true, cookieSecure: false, sessionTtlHours: 12 };
const OPS = { host: 'ops.lvh.me:3100', 'content-type': 'application/json' };
const change = (id: string, over: Partial<NewLawChange> = {}): NewLawChange => ({
  id, dedupeKey: id, sourceId: 'nta', kind: 'numbers', title: '引下げ', what: '税率が 1% になる', quote: 'x', url: 'https://www.nta.go.jp/x.htm', publishedOn: '2026-12-18', stage: 'promulgated',
  from: '2031-04-01', to: '2033-03-31', boundary: '', audience: '', areas: ['sales'], taxRows: [{ category: 'food', rate: 2, from: '2031-04-01', to: '2033-03-31' }], unverified: [], ...over,
});

async function setup() {
  const ops = [
    { id: 'op-admin', email: 'admin@ops.example', displayName: '管理', role: 'admin', status: 'active', createdAt: '', lastLoginAt: null },
    { id: 'op-mon', email: 'mon@ops.example', displayName: '監視', role: 'monitor', status: 'active', createdAt: '', lastLoginAt: null },
  ] as Operator[];
  let rows: (TaxRateEntry & { sourceUrl: string; checkedOn: string | null })[] = [];
  const audits: string[] = [];
  const store = {
    findOperatorByEmail: async (e: string) => ops.find((o) => o.email === e) ?? null,
    createSession: async (operatorId: string) => ({ token: operatorId, session: { id: operatorId, operatorId, csrfToken: 'c', expiresAt: '', verified: true } }),
    findSession: async (t: string) => ({ session: { id: t, operatorId: t, csrfToken: 'c', expiresAt: '', verified: true }, operator: ops.find((o) => o.id === t)! }),
    audit: async (_o: string, a: string) => { audits.push(a); },
    listTaxRates: async () => rows, saveTaxRates: async (r: typeof rows) => { rows = r; }, salesDraftCount: async () => 0, taxRateNotice: async () => 2,
  } as unknown as OpsStore;
  const lawStore = new MemoryLawWatchStore();
  const watch = new LawWatch({ store: lawStore, fetcher: new MockPageFetcher({}), sources: [], ai: async () => ({ reason: 'x' }) });
  const app = opsApp({ store, config, log, lawWatch: { watch, store: lawStore, scheduled: false } });
  const as = (who: string) => async (path: string, body?: unknown) => {
    const res = await app.request(`/v1/ops/law-watch${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...OPS, cookie: `m2o_ops_session=${who}`, 'x-csrf-token': 'c' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() as Record<string, never> & { error?: string; planned?: boolean; changes: { id: string; taxCheck: { before: number; state: string }[] }[]; tables: unknown[] } };
  };
  return { app, store, lawStore, watch, audits, admin: as('op-admin'), mon: as('op-mon'), rows: () => rows };
}

test('制度の見張り: 見るのは監視のロールもできる。動かす・処理する・表に入れるのは運営管理者だけ', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1'));
  const got = await s.mon('');
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.changes[0]!.taxCheck.map((x) => x.state), ['new']);
  assert.ok(got.body.tables.length >= 8);
  for (const p of ['/run', '/changes/c1/status', '/changes/c1/reflect']) assert.equal((await s.mon(p, { status: 'done', checked: true })).status, 403);
  assert.equal((await s.admin('/run', {})).status, 202);
  await s.watch.settled();
  assert.ok(s.audits.includes('law.watch_run'));
});

test('表に入れる: 見比べた印が要る。公布されたものは確定で入り、出典と確認した日が付き、変更は対応済みになる', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1'));
  assert.equal((await s.admin('/changes/c1/reflect', {})).status, 400);
  assert.equal(s.rows().length, 0);
  const r = await s.admin('/changes/c1/reflect', { checked: true });
  assert.deepEqual([r.status, r.body.planned], [200, false]);
  const added = s.rows().find((x) => x.rate === 2)!;
  assert.deepEqual([added.from, added.to, added.planned ?? false, added.sourceUrl], ['2031-04-01', '2033-03-31', false, 'https://www.nta.go.jp/x.htm']);
  assert.match(added.checkedOn!, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(s.rows().length > 1, '同梱の行を残す');
  assert.equal((await s.lawStore.change('c1'))!.status, 'done');
  assert.equal((await s.admin('/changes/c1/reflect', { checked: true })).status, 400);
  assert.equal((await s.admin('/changes/none/reflect', { checked: true })).status, 404);
});

test('表に入れる: 案の段階は「予定」で入れ、未処理のまま残す。決まったら同じ行を確定にする', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('p', { stage: 'plan' }));
  assert.equal((await s.admin('/changes/p/reflect', { checked: true })).body.planned, true);
  assert.equal(s.rows().find((x) => x.rate === 2)!.planned, true);
  assert.equal((await s.lawStore.change('p'))!.status, 'open');
  await s.lawStore.addChange(change('q'));
  await s.admin('/changes/q/reflect', { checked: true });
  const two = s.rows().filter((x) => x.rate === 2);
  assert.deepEqual([two.length, two[0]!.planned ?? false], [1, false]);
});

test('関係なしにはわけが要る。戻せる', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1'));
  assert.equal((await s.admin('/changes/c1/status', { status: 'ignored', note: ' ' })).status, 400);
  assert.equal((await s.admin('/changes/c1/status', { status: 'x' })).status, 400);
  assert.equal((await s.admin('/changes/c1/status', { status: 'ignored', note: '酒類だけの話' })).status, 200);
  assert.deepEqual([(await s.lawStore.change('c1'))!.status, (await s.lawStore.change('c1'))!.handledBy], ['ignored', '管理']);
  await s.admin('/changes/c1/status', { status: 'open' });
  assert.equal((await s.lawStore.change('c1'))!.handledBy, '');
});

test('知らせ: 新しい変更は 1 度だけ。送れなければ次に送り直す。催促は月曜だけ', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1', { from: '2027-01-01' }));
  const sent: string[] = [];
  const send = async (t: { body: string }) => { sent.push(t.body); };
  const fri = new Date('2026-12-18T00:00:00Z');
  await assert.rejects(notifyLawWatch(s.watch, s.lawStore, s.store, async () => { throw new Error('届かない'); }, fri));
  assert.equal(await notifyLawWatch(s.watch, s.lawStore, s.store, send, fri), true);
  assert.match(sent[0]!, /新しく見つけた変更（1 件）/);
  assert.ok(!sent[0]!.includes('更新待ち'));
  assert.equal(await notifyLawWatch(s.watch, s.lawStore, s.store, send, fri), false);
  assert.equal(await notifyLawWatch(s.watch, s.lawStore, s.store, send, new Date('2026-12-21T00:00:00Z')), true);
  assert.match(sent[1]!, /まだ手を付けていない変更（1 件）/);
  // 表を足すたびに直さずに済むよう、どの表も古くなっている遠い先の月曜で確かめる
  assert.equal(await notifyLawWatch(s.watch, s.lawStore, s.store, send, new Date('2040-01-02T00:00:00Z')), true);
  assert.match(sent[2]!, /更新待ちの法令の表[^]*源泉徴収税額表/);
});

test('運営の AI: 鍵が無い・上限に達した・復号できないときは、わけを残して使わない', async () => {
  const lawStore = new MemoryLawWatchStore();
  const make = (env: Record<string, string>, over: object = {}) => {
    const store = { platformAiKeyEnc: async () => null, platformAiSettings: async () => ({ platformCapJpy: 100 }), platformAiTotal: async () => 100, ...over } as unknown as OpsStore;
    const w = opsLawWatch({ store, lawStore, box: { decrypt: () => { throw new Error('x'); } }, env, log }) as unknown as { deps: { ai: () => Promise<{ reason?: string }> } };
    return w.deps.ai();
  };
  assert.match((await make({})).reason!, /運営の鍵が無い/);
  assert.match((await make({ GEMINI_API_KEY: 'k' })).reason!, /上限に達した/);
  assert.match((await make({}, { platformAiKeyEnc: async () => 'enc' })).reason!, /復号できない/);
  assert.equal((await make({ GEMINI_API_KEY: 'k' }, { platformAiTotal: async () => 0 })).reason, undefined);
});

test('定時の見回りは本番だけ。開発では M2O_LAW_WATCH=on のときだけ、本番でも off で止められる', () => {
  assert.deepEqual([{}, { NODE_ENV: 'production' }, { M2O_LAW_WATCH: 'on' }, { NODE_ENV: 'production', M2O_LAW_WATCH: 'off' }].map((e) => lawWatchScheduled(e as Record<string, string>)), [false, true, true, false]);
});
