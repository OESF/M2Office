/**
 * @file 制度の見張りの運営の API（仕様書 第59.4節〜第59.7節）の確かめ。
 *
 * 処理できるのは運営管理者だけ、公式のページと見比べた印が無ければ表に入れない、案の段階は「予定」で入れる、
 * 開発に回す・まとめて片付ける・知らせ（急ぐものと月のまとめ）、を見る。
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
  for (const p of ['/run', '/sweep', '/changes/c1/status', '/changes/c1/reflect']) assert.equal((await s.mon(p, { status: 'done', checked: true })).status, 403);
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

test('開発に回す: 指示文が付き、「対応待ち」に残る。直す前に「対応した」にするときは、わけが要る', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1')); await s.lawStore.addChange(change('n1', { kind: 'notice', taxRows: [] }));
  const view = async () => (await s.admin('')).body.changes as unknown as { id: string; code: string; status: string; dev: { text: string; issueUrl: string | null } | null }[];
  const c1 = (await view()).find((c) => c.id === 'c1')!;
  assert.ok(c1.dev!.text.includes(c1.code) && c1.dev!.text.includes('第15.1.1節'));
  assert.match(c1.dev!.issueUrl!, /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/new\?/);
  assert.equal((await s.admin('/changes/c1/status', { status: 'done' })).status, 400, '数の変更');
  assert.equal((await s.admin('/changes/n1/status', { status: 'done' })).status, 200, '知らせるだけは、読んだだけでよい');
  assert.equal((await view()).find((c) => c.id === 'n1')!.dev, null);
  assert.equal((await s.admin('/changes/c1/status', { status: 'dev' })).status, 200);
  assert.equal((await view()).find((c) => c.id === 'c1')!.status, 'dev');
  assert.equal((await s.admin('/changes/c1/status', { status: 'done', note: ' ' })).status, 400);
  assert.equal((await s.admin('/changes/c1/status', { status: 'done', note: '計算に影響しない' })).status, 200);
  assert.equal((await s.admin('/changes/none/status', { status: 'dev' })).status, 404);
});

test('まとめて片付ける: 画面に出ていて、片付けてよいと決まったものだけ。ほかは残す', async () => {
  const s = await setup();
  const t = { verdict: 'unrelated' as const, why: '港の名前だけ', quote: 'x', areas: [], readAll: true, articles: [], clear: true, hold: '' };
  for (const id of ['a', 'b', 'c', 'd']) await s.lawStore.addChange(change(id, { kind: 'law', taxRows: [] }));
  await s.lawStore.saveTriage('a', t); await s.lawStore.saveTriage('b', { ...t, clear: false, hold: '全部は読めませんでした' }); await s.lawStore.saveTriage('d', t);
  const r = await s.admin('/sweep', { ids: ['a', 'b', 'c'] });
  assert.equal((r.body as unknown as { count: number }).count, 1);
  assert.deepEqual(await Promise.all(['a', 'b', 'c', 'd'].map(async (id) => (await s.lawStore.change(id))!.status)), ['auto', 'open', 'open', 'open']);
  assert.equal((await s.lawStore.change('a'))!.statusNote, '港の名前だけ');
  assert.ok(s.audits.includes('law.watch_sweep'));
  assert.equal(((await s.admin('/sweep', {})).body as unknown as { count: number }).count, 0);
});

test('知らせ: 月のまとめは月に 1 度。急ぐものは見つけた回と毎週月曜。送れなければ次に送り直す', async () => {
  const s = await setup();
  const sent: { title: string; body: string }[] = [];
  const send = async (t: { title: string; body: string }) => { sent.push(t); };
  const at = (day: string) => notifyLawWatch(s.watch, s.lawStore, s.store, send, new Date(`${day}T00:00:00Z`));
  await assert.rejects(notifyLawWatch(s.watch, s.lawStore, s.store, async () => { throw new Error('届かない'); }, new Date('2026-12-18T00:00:00Z')));
  assert.equal(await at('2026-12-18'), true);
  assert.match(sent[0]!.title, /2026 年 12 月のまとめ/);
  assert.equal(await at('2026-12-18'), false);
  // 急がないものは、見つけた回には知らせない
  await s.lawStore.addChange(change('far'));
  assert.equal(await at('2026-12-22'), false);
  await s.lawStore.addChange(change('near', { what: '控除の額が変わる', from: '2027-01-01' }));
  assert.equal(await at('2026-12-22'), true);
  assert.match(sent[1]!.body, /確かめるもの（1 件）\n・控除の額が変わる/);
  assert.equal(await at('2026-12-23'), false, '同じものを毎日知らせない');
  assert.equal(await at('2026-12-28'), true, '月曜');
  // 表を足すたびに直さずに済むよう、どの表も古くなっている遠い先の月曜（1 月 9 日。2 日にまとめを送った後）で確かめる
  await at('2040-01-02');
  assert.equal(await at('2040-01-09'), true);
  assert.match(sent.at(-1)!.body, /更新待ちの法令の表[^]*源泉徴収税額表/);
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
