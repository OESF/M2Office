/**
 * @file 見本の帳簿（仕様書 第58.29節）のテスト。どの日に入れても作れること・同じ日なら同じ帳簿になること・空の帳簿にだけ入り、印のある帳簿だけが消えること。
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { BK_SAMPLE_SCENES, bkShiftMonth, DEFAULT_TENANT_SETTINGS, type BkSampleMark, type BkSampleScene } from '@m2office/shared';
import { AccountingService, ACCOUNTING_TOOLS, MemoryAccountingStore, buildSampleBooks, buildSampleCompany, insertSampleBooks, PostgresAccountingStore, removeSampleBooks, SampleNotEmpty, sampleFiles, sampleStatus, SAMPLE_PARTS, SAMPLE_SHOP, type MemoryBooks } from '../src/index.js';

/** 中身を決めて始める、メモリーの置き場。 */
class FilledStore extends MemoryAccountingStore {
  constructor(b: MemoryBooks) { super(); (this as unknown as { all: Map<string, MemoryBooks> }).all.set('d-x', b); }
}
const SCENES = Object.keys(BK_SAMPLE_SCENES) as BkSampleScene[];
/** 番号・日付・額だけを残す（ID と作った時刻は毎回変わる）。 */
const shape = (b: MemoryBooks) => b.entries.map((e) => [e.no, e.date, e.party, e.memo, e.source, e.decided, e.reviewedAt !== null, e.lines.map((l) => [l.side, l.accountId.replace(/^(bank|card)-.*/, '$1'), l.amount, l.taxAmount])]);

test('見本の帳簿: どの月のどの日に入れても、4 つの場面を作れて、貸借が合う', async () => {
  for (let i = 0; i < 24; i++) {
    const month = bkShiftMonth('2026-12', i);
    for (const scene of SCENES) {
      const today = `${month}-${['01', '05', '15', '28'][i % 4]}`;
      const b = await buildSampleBooks({ scene, today, userId: 'u' }).catch((e: Error) => { throw new Error(`${scene} ${today}: ${e.message}`); });
      for (const e of b.books.entries) assert.equal(e.lines.reduce((n, l) => n + (l.side === 'debit' ? l.amount : -l.amount), 0), 0);
      assert.equal(b.books.periods.length, { start: 0, mid: 7, 'year-end': 12, return: 12 }[scene], `${scene} ${today}`);
      assert.ok(b.books.entries.every((e) => e.date <= today), `${scene} ${today}: 先の日付の仕訳`);
      assert.equal(b.fiscalYearStartMonth, Number(b.accounting.startMonth!.slice(5)));
    }
  }
});

test('見本の帳簿: 年度の途中は、確認待ちと見込みを試せる', async () => {
  const c = await buildSampleCompany({ scene: 'mid', today: '2026-12-20' });
  const o = await c.service.overview(c.me);
  assert.ok(!('error' in o) && o.toReview > 5 && o.open === '2026-11' && o.periods.length === 7);
  const y = await c.service.outlook.view(c.me, '');
  assert.ok(!('error' in y), JSON.stringify(y).slice(0, 200));
});

test('見本の帳簿: 同じ日と場面なら、いつ作っても同じ帳簿になる', async () => {
  for (const scene of SCENES) {
    const [a, b] = [await buildSampleBooks({ scene, today: '2027-02-28', userId: 'u' }), await buildSampleBooks({ scene, today: '2027-02-28', userId: 'u' })];
    assert.deepEqual(shape(a.books), shape(b.books));
  }
});

test('見本の帳簿: 会社と相手の名前は、どれも見本だと分かる', async () => {
  const b = (await buildSampleBooks({ scene: 'return', today: '2026-12-20', userId: 'u' })).books;
  const named = new Set(b.entries.map((e) => e.party).filter(Boolean));
  for (const n of named) assert.match(n, /見本|みほん|ミホン|年金事務所|田中 健一|ﾐﾎﾝ/, n);
  for (const p of [SAMPLE_PARTS, SAMPLE_SHOP]) for (const n of [p.company, p.customer.party, p.sales.party, p.supplier.party, p.machine.party]) assert.match(n, /見本/);
});

test('見本の帳簿: 「始めたところ」で、見本の明細のファイルを読み込める', async () => {
  const c = await buildSampleCompany({ scene: 'start', today: '2026-12-20' });
  const [bank] = sampleFiles('2026-12-20');
  const r = await c.service.importStatement(c.me, c.bank!.id, { bytes: bank!.bytes, kind: 'csv', name: bank!.name });
  assert.ok(!('error' in r) && r.added === 13 && r.posted === 13, JSON.stringify(r));
});

test('見本の帳簿の間は、会社の記録を入れず、知らせも AI の読みもしない。書き出しの会社名は見本になる', async () => {
  const c = await buildSampleCompany({ scene: 'mid', today: '2026-12-20' });
  await c.store.setState(c.me.tenantId, { sample: { version: 1, scene: 'mid', date: '2026-12-20', by: c.me.userId } });
  const before = shape(c.books());
  const sent: string[] = [];
  const doc = { id: 'real-1', kind: 'invoice', status: 'issued', number: 'S-1', superseded: false, issuedOn: '2026-12-10', dueOn: '2027-01-31', party: { name: '株式会社青葉', address: '' }, items: [{ name: '品', quantity: 1, unit: '式', unitPrice: 1000, taxRate: 10 }], taxLines: [{ rate: 10, base: 1000, tax: 100 }], subtotal: 1000, total: 1100, deliveryIds: [], createdAt: '2026-12-10T00:00:00Z' };
  const deps = { ...c.service.deps, sales: { listDocs: async () => [doc], listOrders: async () => [] }, repo: { ...c.service.deps.repo, createNotification: async (n: { title: string }) => { sent.push(n.title); } }, llmFor: async () => { throw new Error('AI を呼んだ'); } } as never;
  const service = new AccountingService(deps);
  assert.deepEqual(await service.tick(c.me.tenantId), { added: 0, notified: false, read: false });
  assert.deepEqual([shape(c.books()), sent], [before, []]);
  assert.match(await service.sampleNote(c.me.tenantId), /見本の帳簿です.*年度の途中・2026-12-20/);
  assert.equal(await service.leaveWarning(c.me.tenantId), '');
  const o = await service.overview(c.me);
  assert.ok(!('error' in o) && o.sample?.scene === 'mid');
  const out = await service.statements(c.me, '2026-04', '2026-10');
  assert.ok(!('error' in out) && /見本の帳簿（架空の会社）/.test(JSON.stringify(out)), JSON.stringify(out).slice(0, 200));
  const r = await ACCOUNTING_TOOLS.find((t) => t.name === 'accounting.numbers')!.invoke({ month: '2026-10' }, { ...c.me, accounting: { service } } as never) as { sample?: string };
  assert.match(r.sample ?? '', /見本の帳簿/);

  // 体験用の会社では、会社の記録も入れる。見本の請求書の仕訳は、もとの書類が無くても取り消さない
  const demo = new FilledStore(c.books());
  const there = new AccountingService({ ...deps as object, store: demo } as never);
  const x = await there.sync('d-x');
  assert.equal(x.added, 1);
  const list = await demo.listEntries('d-x', { source: 'invoice', withVoided: true });
  assert.ok(list.every((e) => !e.voidedAt) && list.some((e) => e.sourceId.startsWith('real-1')) && !list.some((e) => /取り消し/.test(e.memo)));
});

// ---- データベース --------------------------------------------------------------------------------------

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const skip: string | false = await (async () => {
  const pool = new pg.Pool({ connectionString: OWNER, max: 1, connectionTimeoutMillis: 10_000 });
  try { return (await pool.query("select 1 from information_schema.columns where table_name = 'bk_state' and column_name = 'sample'")).rowCount ? false : '開発のデータベースに、移行 259 が入っていません'; } catch (e) { return `開発のデータベースにつながりません: ${(e as Error).message}`; } finally { await pool.end(); }
})();
const TABLES = ['bk_accounts', 'bk_vouchers', 'bk_entries', 'bk_lines', 'bk_bank_accounts', 'bk_bank_files', 'bk_bank_rows', 'bk_rules', 'bk_periods', 'bk_events', 'bk_advice', 'bk_notes', 'bk_state', 'bk_assets', 'bk_closings', 'bk_filers', 'bk_returns', 'bk_outlooks', 'bk_tax_answers', 'bk_deadlines'];

test('見本の帳簿（PostgreSQL）: 空の帳簿にだけ入り、印のある帳簿だけが消え、前の状態に戻る', { skip }, async () => {
  const owner = new pg.Client({ connectionString: OWNER });
  const app = new pg.Client({ connectionString: APP });
  const ops = new pg.Client({ connectionString: process.env['OPS_DATABASE_URL'] ?? 'postgres://m2office_ops:m2office_ops@localhost:3105/m2office' });
  await owner.connect(); await app.connect(); await ops.connect();
  const key = randomUUID().slice(0, 8);
  const [t, real, demo] = [`t-bks-${key}`, `t-bkr-${key}`, `d-bks-${key}`];
  const store = new PostgresAccountingStore(APP);
  const before = { accounting: DEFAULT_TENANT_SETTINGS.accounting, fiscalYearStartMonth: 4 };
  const count = async (tenant: string) => { const n: Record<string, number> = {}; for (const x of TABLES) { const c = Number((await owner.query(`select count(*) as n from ${x} where tenant_id = $1`, [tenant])).rows[0].n); if (c) n[x] = c; } return n; };
  try {
    await owner.query("insert into tenants (id, name, subdomain) values ($1, $1, $1), ($2, $2, $2)", [t, real]);
    await owner.query("insert into tenants (id, name, subdomain, status, kind) values ($1, $1, '_' || $1, 'trial', 'demo')", [demo]);
    const cash = DEFAULT_ACCOUNT;
    await store.saveAccounts(t, [cash]);
    await store.addEvents(t, [{ entryId: '', action: 'settings', actorId: 'u', detail: {}, at: '2026-11-01T00:00:00Z' }]);
    const empty = await count(t);

    for (const scene of SCENES) {
      const made = await buildSampleBooks({ scene, today: '2026-12-20', userId: 'u' });
      const mark: BkSampleMark = { version: made.version, scene, date: '2026-12-20', by: 'u' };
      await insertSampleBooks(owner, t, made.books, mark, before);
      const saved = await store.listEntries(t, { asc: true, withVoided: true });
      assert.deepEqual(shape({ entries: saved } as MemoryBooks).sort((a, b) => Number(a[0]) - Number(b[0])), shape(made.books).sort((a, b) => Number(a[0]) - Number(b[0])));
      assert.deepEqual((await store.listPeriods(t)).length, made.books.periods.length);
      assert.deepEqual((await store.getState(t)).sample, mark);
      const st = (await sampleStatus(owner, t))!;
      assert.deepEqual([st.entries, st.added, st.before.fiscalYearStartMonth], [made.books.entries.length, 0, 4]);
      // もう一度は入らない
      await assert.rejects(insertSampleBooks(owner, t, made.books, mark, before), SampleNotEmpty);
      // アプリのロールでは消せず、印も外せない
      await app.query("select set_config('app.tenant_id', $1, false)", [t]);
      await assert.rejects(removeSampleBooks(app, t), /permission denied/);
      await assert.rejects(app.query('update bk_state set sample = null where tenant_id = $1', [t]), /m2o_bk_sample:fixed/);
      assert.equal(await removeSampleBooks(owner, t), made.books.entries.length);
      const after = await count(t);
      delete after['bk_state']; delete empty['bk_state'];
      assert.deepEqual(after, empty);
      assert.deepEqual((await store.listAccounts(t)).map((a) => a.id), ['cash']);
    }

    // 本物の帳簿には、入れられず、印を付けられず、消せない（所有者のロールでも）
    const made = await buildSampleBooks({ scene: 'start', today: '2026-12-20', userId: 'u' });
    const mark: BkSampleMark = { version: 1, scene: 'start', date: '2026-12-20', by: 'u' };
    await store.saveAccounts(real, [cash, { ...cash, id: 'sales', name: '売上高', section: 'sales', role: null }]);
    const tax = { kind: 'none' as const, rate: 0, deduct: 100, verified: true };
    await store.addEntry(real, { date: '2026-11-01', party: '', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [{ side: 'debit', accountId: 'cash', amount: 100, tax, taxAmount: 0, ref: '' }, { side: 'credit', accountId: 'sales', amount: 100, tax, taxAmount: 0, ref: '' }] } as never, 'u');
    const books = await count(real);
    await assert.rejects(insertSampleBooks(owner, real, made.books, mark, before), SampleNotEmpty);
    await assert.rejects(owner.query(`update bk_state set sample = '{"version":1}' where tenant_id = $1`, [real]), /m2o_bk_sample:not_empty/);
    await assert.rejects(removeSampleBooks(owner, real), /m2o_bk_sample:none/);
    assert.deepEqual(await count(real), books);

    // アプリのロールは、体験用の会社にだけ入れられる
    await assert.rejects(store.insertSample(t, made.books, mark, before), /m2o_bk_sample:role/);
    const mid = await buildSampleBooks({ scene: 'mid', today: '2026-12-20', userId: 'u' });
    await store.insertSample(demo, mid.books, { ...mark, scene: 'mid' }, before);
    assert.equal((await store.listEntries(demo, { withVoided: true })).length, mid.books.entries.length);
    // 運営のロールで体験を終えると、帳簿ごと消える（貸借の確かめは処理の終わりに動くので、運営のロールでも通ることを見る）
    await owner.query("insert into ops.demo_guests (id, login_id, password_hash, tenant_id, user_id, company, contact, email, ai_cap_jpy, created_by, expires_at) values ($1, $2, 'x', $3, 'u', '', '', '', 1, 'test', now() + interval '1 day')", [`dg-${key}`, `guest-${key.slice(0, 6)}`, demo]);
    assert.equal((await ops.query('select ops.set_demo_scene($1, $2) as ok', [`dg-${key}`, 'return'])).rows[0].ok, true);
    assert.equal((await app.query('select m2o_demo_scene($1) as s', [demo])).rows[0].s, 'return');
    await ops.query('select ops.end_demo($1, $2)', [`dg-${key}`, 'test']);
    assert.deepEqual(await count(demo), {});
  } finally {
    await owner.query('delete from tenants where id = any($1)', [[t, real, demo]]);
    await owner.query('delete from ops.demo_guests where id = $1', [`dg-${key}`]);
    await owner.end(); await app.end(); await ops.end(); await store.close();
  }
});

const DEFAULT_ACCOUNT = { id: 'cash', name: '現金', section: 'current-asset' as const, role: 'cash' as never, tax: 'none' as const, variable: false, active: true, sort: 1 };
