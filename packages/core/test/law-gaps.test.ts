/**
 * @file まだ対応していない制度の変更を画面に出す（仕様書 第59.7.1節、ADR-0209、移行 284）の確かめ。
 *
 * 出すのは開発に回したものだけ・日付が確かでないものは出さない・確かめていない要約は見せない・直した版が入れば消える・
 * 時期を過ぎた表と予定のままの税率・使っている機能の会社だけ・本体に入れて配る形と、データベースの関数。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, TAX_RATE_TABLE, type LawGap, type TenantSettings } from '@m2office/shared';
import {
  bulletinSource, changeCode, LAW_BOOK, LawBulletinService, lawGapOf, LawGaps, lawNotices, MemoryLawNoticeStore, OpsAppSide, PostgresLawBulletinStore, PostgresLawWatchStore, tableGaps, type LawGapRow, type LawGapsDeps,
} from '../src/index.js';
import { dbTest } from './db.js';

const row = (key: string, over: Partial<LawGapRow> = {}): LawGapRow => ({
  dedupeKey: key, kind: 'build', stage: 'promulgated', title: `題 ${key}`, what: '控除の上限が変わる', from: '2027-04-01', to: null, areas: ['accounting', 'other'], url: 'https://www.nta.go.jp/x.htm', unverified: [], told: null, retracted: false, ...over,
});
const gap = (r: LawGapRow): LawGap => { const g = lawGapOf(r); assert.ok(!('hidden' in g), 'hidden' in g ? g.hidden : ''); return g; };
const why = (r: LawGapRow): string => { const g = lawGapOf(r); return 'hidden' in g ? g.hidden : ''; };

test('出すかどうか: 日付と段階が確かなものだけ。確かめていない要約は、公式の題名だけにする', () => {
  assert.deepEqual(gap(row('a')), { id: changeCode('a'), title: '題 a', what: '控除の上限が変わる', from: '2027-04-01', to: null, areas: ['accounting'], url: 'https://www.nta.go.jp/x.htm' });
  assert.equal(gap(row('a', { unverified: ['率'] })).what, '');
  assert.equal(gap(row('a', { retracted: true })).what, '');
  for (const stage of ['plan', 'passed', null] as const) assert.match(why(row('a', { stage })), /公布されたと確かめられていません/);
  assert.match(why(row('a', { unverified: ['日付'] })), /日付を元の文で/);
  assert.match(why(row('a', { from: null })), /いつからか/);
  assert.match(why(row('a', { areas: ['other'] })), /関わる機能/);
  assert.match(why(row('a', { kind: 'law', stage: 'effective' })), /法令ごとに分かれる/);
  assert.match(why(row('table:care:2027-03-01', { stage: null })), /自動で出ます/);
});

test('会社に知らせた文があれば、運営者が確かめたその文と日付を使う', () => {
  const told = { title: '上限が変わります', what: '10 万円になります。', from: '2027-10-01', to: '2028-03-31', areas: ['expenses' as const], url: 'https://www.mof.go.jp/y.htm' };
  assert.deepEqual(gap(row('a', { kind: 'law', stage: 'effective', unverified: ['日付', '率'], retracted: true, told })), { id: changeCode('a'), ...told });
  assert.match(why(row('a', { told: { ...told, from: null } })), /いつからか/);
});

test('時期を過ぎた表と、予定のままの税率: 会社の側だけで分かる', () => {
  const ids = (day: string, taxes = TAX_RATE_TABLE) => tableGaps(LAW_BOOK, taxes, day).map((g) => g.id);
  assert.deepEqual(ids('2026-12-24'), [], 'いまは、遅れている表は無い');
  assert.deepEqual(ids('2027-02-28').filter((x) => /care|health/.test(x)), []);
  const march = tableGaps(LAW_BOOK, TAX_RATE_TABLE, '2027-03-01').find((g) => g.id === 'table:care:2027-03-01')!;
  assert.deepEqual([march.title, march.areas], ['介護保険料率（2027 年 3 月からの版）', ['payroll', 'social']]);
  assert.ok(!ids('2029-06-01').some((x) => x.includes('income-tax')), '確定申告は、申告の画面が伝える');
  const planned = [...TAX_RATE_TABLE, { category: 'standard' as const, rate: 12, from: '2028-04-01', planned: true }];
  assert.ok(!ids('2028-03-31', planned).some((x) => x.startsWith('tax:')));
  const tax = tableGaps(LAW_BOOK, planned, '2028-04-01').find((g) => g.id === 'tax:standard:2028-04-01')!;
  assert.match(`${tax.title} ${tax.what}`, /12%.*前の税率で計算/);
});

function reader(rows: LawGapRow[], over: Partial<LawGapsDeps> = {}) {
  const state = { now: new Date('2027-03-31T14:59:00Z'), rows, fail: false, reads: 0 };
  const book = { ...LAW_BOOK, withholding: [], bonus: [], health: [], care: [], childSupport: [], employment: [], minimumWage: [], yea: [] };
  const gaps = new LawGaps({
    rows: async () => { state.reads += 1; if (state.fail) throw new Error('x'); return state.rows; }, book, taxRates: async () => TAX_RATE_TABLE, cloud: true, bundled: [], handled: [], now: () => state.now, ...over,
  });
  const at = async (iso: string) => { state.now = new Date(iso); return (await gaps.list()).map((g) => g.title); };
  return { gaps, state, at };
}

test('いつ出るか: 施行日の日本時間 0 時から。終わりの日を過ぎたら消え、戻せば 5 分で消える', async () => {
  const s = reader([row('a'), row('b', { from: '2027-01-01', to: '2027-04-30' }), row('hid', { stage: 'plan', from: '2026-01-01' })]);
  assert.deepEqual(await s.at('2027-03-31T14:59:00Z'), ['題 b']);
  assert.deepEqual(await s.at('2027-03-31T15:00:00Z'), ['題 b', '題 a']);
  assert.equal(s.state.reads, 1, '5 分は読み直さない');
  assert.deepEqual(await s.at('2027-05-01T00:00:00Z'), ['題 a']);
  s.state.fail = true;
  assert.deepEqual(await s.at('2027-05-02T00:00:00Z'), ['題 a'], '読めないあいだも、出し続ける');
  s.state.fail = false; s.state.rows = [];
  assert.deepEqual(await s.at('2027-05-03T00:00:00Z'), []);
});

test('直した版が入れば、運営の側の状態を待たずに消える。本体に入れた分は、ローカルの形だけで使う', async () => {
  assert.deepEqual(await reader([row('a')], { handled: [{ code: changeCode('a'), version: '0.70.0', note: 'x' }] }).at('2027-05-01T00:00:00Z'), []);
  const bundled = [gap(row('a')), gap(row('late', { from: '2027-06-01' })), gap(row('done'))];
  const handled = [{ code: changeCode('done'), version: '0.70.0', note: 'x' }];
  assert.deepEqual(await reader([], { bundled, handled }).at('2027-05-01T00:00:00Z'), [], 'クラウドでは使わない');
  const onsite = reader([], { bundled, handled, cloud: false });
  assert.deepEqual(await onsite.at('2027-05-01T00:00:00Z'), ['題 a']);
  assert.deepEqual(await onsite.at('2027-06-01T00:00:00Z'), ['題 a', '題 late']);
  const text = bulletinSource([], [bundled[0]!]).text;
  assert.match(text, /BUNDLED_LAW_BULLETINS: LawBulletinPost\[\] = \[\];/);
  assert.match(text, /BUNDLED_LAW_GAPS: LawGap\[\] = \[\n  \{"id":"LW-/);
});

test('会社ごと: 使っている機能の分だけ。秘書の答えにも添える', async () => {
  const settings = structuredClone(DEFAULT_TENANT_SETTINGS) as TenantSettings;
  settings.salesDocs.enabled = false; settings.accounting.enabled = true; settings.expenses.enabled = false;
  const service = new LawBulletinService({
    repo: { getTenantSettings: async () => settings, listUsers: async () => [{ id: 'u', status: 'active', roles: ['member'] }], listUserCompartments: async () => [] } as never,
    store: new MemoryLawNoticeStore(), posts: async () => [], bundled: [], facts: async () => null, now: () => new Date('2027-05-01T00:00:00Z'),
    gaps: { list: async () => [gap(row('a')), gap(row('b', { areas: ['sales'] })), gap(row('c', { areas: ['payroll'] }))] },
  });
  assert.deepEqual((await service.gaps('t')).map((g) => g.title), ['題 a']);
  const r = await lawNotices.invoke({}, { tenantId: 't', userId: 'u', lawBulletins: { service } } as never) as { unsupported?: { title: string; areas: string[] }[] };
  assert.deepEqual(r.unsupported!.map((x) => [x.title, x.areas]), [['題 a', ['会計']]]);
});

const OPS = process.env['OPS_DATABASE_URL'] ?? 'postgres://m2office_ops:m2office_ops@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 会社の側は、対応待ちの変更と知らせた文だけを関数で読める', { url: APP, migration: 284, ready: (c) => c.query('select * from m2o_law_gaps() limit 0') }, async () => {
  const [ops, app, key] = [new pg.Pool({ connectionString: OPS, max: 2 }), new pg.Pool({ connectionString: APP, max: 1 }), `gap-test-${randomUUID()}`];
  const store = new PostgresLawWatchStore(ops);
  const bulletins = new PostgresLawBulletinStore(ops);
  const mine = async () => (await new OpsAppSide(app).lawGaps()).find((r) => r.dedupeKey === key);
  // 段階を「案」にして、動いている開発の画面に出ないようにする
  try {
    const { id } = await store.addChange({
      id: randomUUID(), dedupeKey: key, sourceId: 'test', kind: 'build', title: '見本', what: '変わる', quote: '', url: 'https://www.nta.go.jp/x.htm', publishedOn: null, stage: 'plan', from: '1999-03-01', to: '1999-04-01', boundary: '', audience: '', areas: [], taxRows: [], unverified: ['率'],
    });
    assert.equal(await mine(), undefined, '確かめる前のものは読めない');
    await store.setStatus(id, 'dev', '', '管理');
    await store.saveTriage(id, { verdict: 'relevant', why: '', quote: '', areas: ['expenses'], articles: [], readAll: true, clear: false, hold: '' });
    assert.deepEqual(await mine(), row(key, { stage: 'plan', title: '見本', what: '変わる', from: '1999-03-01', to: '1999-04-01', areas: ['expenses'], unverified: ['率'] }));
    assert.equal((await store.change(id))!.code, changeCode(key));
    const draft = (await bulletins.add({ changeId: id, title: '知らせ', what: '中身', todo: '', from: '1999-03-02', to: '1999-04-02', boundaryOn: null, areas: ['sales'], facts: [], source: { title: '公式', url: 'https://www.nta.go.jp/y.htm', quote: '', checkedOn: '1999-01-01' }, material: '', unverified: [] }))!;
    assert.equal((await mine())!.told, null, '案は使わない');
    await bulletins.send(draft, (await bulletins.get(draft))!.updatedAt, '管理', '');
    assert.deepEqual((await mine())!.told, { title: '知らせ', what: '中身', from: '1999-03-02', to: '1999-04-02', areas: ['sales'], url: 'https://www.nta.go.jp/y.htm' });
    await bulletins.withdraw(draft, '管理', '誤り');
    assert.deepEqual([(await mine())!.told, (await mine())!.retracted], [null, true]);
    await assert.rejects(app.query('select 1 from ops.law_changes'), /permission denied/);
  } finally {
    await ops.query('delete from ops.law_bulletins where change_id in (select id from ops.law_changes where dedupe_key = $1)', [key]).catch(() => undefined);
    await ops.query('delete from ops.law_changes where dedupe_key = $1', [key]);
    await Promise.all([ops.end(), app.end()]);
  }
});
