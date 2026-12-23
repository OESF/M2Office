/**
 * @file 経費の精算の段 3 の単体テスト（仕様書 第57.6.2節・第57.9.1節）。紙の原本を捨てられるスキャナ保存（期限・画像の細かさと色・見比べ・
 * 分からないものは必ず残す）、使い始める条件（管理者・3 つの印・クラウド版だけ）、画像の付いた下書きを消さずに残す、記録の持ち出し、経費の番号、
 * 前と同じ区間の車の距離、規程のひな形、PostgreSQL の側で記録を書き換えられないこと。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import JSZip from 'jszip';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, expenseNumber, type ExpenseItem, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, ExpenseService, MemoryExpenseStore, PostgresExpenseStore, extractDocxText, moneyForwardCsv, paperVerdict, receiptPixels, scanDeadline, scanRuleDocx, yayoiCsv,
  type ExpenseUser, type Repository, type ToolContext,
} from '../src/index.js';
import { dbTest } from './db.js';

/** 2026-12-21（月）10:00（日本時間） */
const NOW = new Date('2026-12-21T01:00:00Z');
const weekday = async (d: string) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());

/** 縦横と成分の数だけを持つ JPEG。`tail` で中身（ハッシュ）を変える。 */
function jpeg(width: number, height: number, parts = 3, tail = 0): Uint8Array {
  const w16 = (n: number) => [n >> 8, n & 0xff];
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 8 + parts * 3, 8, ...w16(height), ...w16(width), parts, ...Array.from({ length: parts * 3 }, () => 1), 0xff, 0xda, 0, 2, tail, 0xff, 0xd9]);
}
const GOOD = jpeg(3024, 4032);

function setup(opts: { scanAvailable?: boolean } = {}) {
  let clock = NOW;
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, expenses: { ...DEFAULT_TENANT_SETTINGS.expenses, enabled: true, carRate: 20 } };
  const users = [
    { id: 'boss', email: 'boss@alpha.example.jp', displayName: '社長 一郎', roles: ['admin'], status: 'active' },
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '佐藤 花子', roles: ['member'], status: 'active' },
  ];
  const files = new Map<string, Uint8Array>();
  const audits: string[] = [];
  let read: object = { kind: 'receipt', date: '2026-12-18', payee: 'ガンマ文具', total: 1320 };
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS, createNotification: async () => undefined, appendAudit: async (e: { action: string }) => { audits.push(e.action); },
    searchKnowledge: async () => ({ hits: [] }),
  } as unknown as Repository;
  const store = new MemoryExpenseStore();
  const service = new ExpenseService({
    store, repo, now: () => clock, people: { list: async () => [] }, scanAvailable: opts.scanAvailable ?? true, isBusinessDay: (_t, d) => weekday(d),
    files: { put: async (t: string, k: string, b: Uint8Array) => { files.set(`${t}/${k}`, b); }, get: async (t: string, k: string) => files.get(`${t}/${k}`) ?? null, remove: async (t: string, k: string) => { files.delete(`${t}/${k}`); } } as never,
    llmFor: async () => ({ name: 'test', extractFromImage: async () => ({ text: JSON.stringify(read), tokensUsed: 1 }) }) as never, researchFor: async () => null,
  });
  return { service, store, files, audits, repo, setRead: (r: object) => { read = r; }, setClock: (d: string) => { clock = new Date(d); }, settings: () => settings.expenses };
}
const who = (userId: string, tenantId = 't1'): ExpenseUser => ({ tenantId, userId });
const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };
const marks = { rule: true, readable: true, advisor: true };
const photo = (bytes = GOOD) => ({ bytes, kind: 'jpeg' as const });

test('期限: 領収書の日付から 2 か月と 7 営業日。同じ日の無い月は月の終わりで数え、営業日が分からなければ延ばさない', async () => {
  assert.equal(await scanDeadline('2026-04-21', weekday), '2026-06-30', '2 か月の終わりは 6/20（土）。6/22〜6/30 が 7 営業日');
  assert.equal(await scanDeadline('2026-12-31', async () => true), '2027-03-06', '2 か月の終わりは 2/27');
  assert.equal(await scanDeadline('2026-04-21', async () => false), '2026-06-20');
});

test('画像の縦横と色は中身から読む', () => {
  assert.deepEqual(receiptPixels(GOOD), { width: 3024, height: 4032, color: true });
  assert.equal(receiptPixels(jpeg(3024, 4032, 1)).color, false, '白黒');
  const png = new Uint8Array(33);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 9, 0x22, 0, 0, 12, 0xee, 8, 6]);
  assert.deepEqual(receiptPixels(png), { width: 2338, height: 3310, color: true });
  png[25] = 3;
  assert.equal(receiptPixels(png).color, false, '色の数の少ない PNG');
  assert.deepEqual(receiptPixels(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])), { width: null, height: null, color: null });
});

test('紙を捨ててよいのは、すべての条件を確かめられたときだけ。1 つでも欠ければ残す', async () => {
  const r = { kind: 'jpeg' as const, width: 2338, height: 1654, color: true, uploadedAt: '2026-12-21T01:00:00.000Z' };
  const input = { date: '2026-12-18', matched: true, since: '2026-12-01T00:00:00.000Z', isBusinessDay: weekday };
  assert.deepEqual(await paperVerdict(r, input), { paper: 'discard', reason: '' });
  for (const [x, y, reason] of [
    [{ kind: 'pdf' as const }, {}, /PDF/], [{ width: 2337 }, {}, /小さすぎます/], [{ height: 1653 }, {}, /小さすぎます/], [{ width: null, height: null, color: null }, {}, /確かめられません/], [{ color: false }, {}, /色/],
    [{}, { matched: false }, /見比べ/], [{}, { date: null }, /日付がありません/], [{}, { date: '2026-11-30' }, /使い始める前/], [{ uploadedAt: '2026-11-30T23:59:59.000Z' }, {}, /使い始める前/],
    [{ uploadedAt: '2027-03-02T00:00:00.000Z' }, {}, /期限（2027-02-26）を過ぎています/],
  ] as const) {
    const v = await paperVerdict({ ...r, ...x }, { ...input, ...y });
    assert.equal(v.paper, 'keep', JSON.stringify([x, y]));
    assert.match(v.reason, reason);
  }
});

test('使い始められるのは、クラウド版で、管理者が 3 つの印を付けたときだけ。使い始めた日時は動かない', async () => {
  const s = setup();
  for (const [u, scan] of [['u1', { enabled: true, marks }], ['boss', { enabled: true }], ['boss', { enabled: true, marks: { ...marks, advisor: false } }]] as const) assert.ok('error' in await s.service.updateSettings(who(u), { scan }));
  assert.equal(s.service.scanning(s.settings()), false);
  ok(await s.service.updateSettings(who('boss'), { scan: { enabled: true, marks } }));
  assert.deepEqual(s.settings().scan, { enabled: true, since: NOW.toISOString(), by: 'boss' });
  s.setClock('2026-12-22T01:00:00Z');
  ok(await s.service.updateSettings(who('boss'), { scan: { enabled: true } }));
  assert.equal(s.settings().scan.since, NOW.toISOString());
  ok(await s.service.updateSettings(who('boss'), { scan: { enabled: false } }));
  assert.deepEqual([s.settings().scan, s.audits.filter((a) => a.includes('scan'))], [{ enabled: false, since: null, by: null }, ['expenses.scan_on', 'expenses.scan_off']]);
  const onsite = setup({ scanAvailable: false });
  assert.match((await onsite.service.updateSettings(who('boss'), { scan: { enabled: true, marks } }) as { error: string }).error, /クラウド版だけ/);
});

test('出すときに見比べれば「捨てられる」、見比べなければ「残す」。使わない会社では何も決めない', async () => {
  const off = setup();
  const o = ok(await off.service.addReceipt(who('u1'), photo())).item;
  assert.equal('paper' in ok(await off.service.submit(who('u1'), [o.id], { matched: true })), false);
  assert.equal((await off.store.getItem('t1', o.id))!.receipt!.paper, null);

  const s = setup();
  ok(await s.service.updateSettings(who('boss'), { scan: { enabled: true, marks } }));
  s.setRead({ kind: 'receipt', date: '2026-12-21', payee: 'ガンマ文具', total: 1320 });
  const a = ok(await s.service.addReceipt(who('u1'), photo())).item;
  const b = ok(await s.service.addReceipt(who('u1'), photo(jpeg(3024, 4032, 3, 1)))).item;
  const small = ok(await s.service.addReceipt(who('u1'), photo(jpeg(800, 600))));
  assert.match(small.message, /撮り直せます/);
  assert.deepEqual(ok(await s.service.submit(who('u1'), [a.id, small.item.id], { matched: true })).paper!.map((p) => p.discard), [true, false]);
  assert.deepEqual(ok(await s.service.submit(who('u1'), [b.id])).paper, [{ id: b.id, discard: false, reason: '紙と見比べたかを確かめていません' }]);
  const r = (await s.store.getItem('t1', a.id))!.receipt!;
  assert.deepEqual([r.paper, r.matchedAt, s.store.receipts[0]!.matchedBy], ['discard', NOW.toISOString(), 'u1']);

  // 差し戻しのあとに出し直しても、一度見比べたものは見比べたまま
  await s.service.giveBack(who('boss'), [a.id], '費目');
  s.setClock('2026-12-22T01:00:00Z');
  assert.equal(ok(await s.service.submit(who('u1'), [a.id])).paper![0]!.discard, true);
  assert.equal((await s.store.getItem('t1', a.id))!.receipt!.matchedAt, NOW.toISOString());
  // 撮り直したら、新しい画像をもう一度見比べる
  await s.service.giveBack(who('boss'), [a.id], '写り');
  ok(await s.service.addReceipt(who('u1'), photo(jpeg(3024, 4032, 3, 2)), { itemId: a.id }));
  assert.equal(ok(await s.service.submit(who('u1'), [a.id])).paper![0]!.discard, false);
  assert.equal((await s.store.listEvents('t1', a.id)).filter((e) => e.action === 'paper').length, 3, '決めるたびに記録を残す');
});

test('スキャナ保存を使う会社では、画像の付いた下書きを消しても取り下げにして画像を残し、1 年を過ぎても消さない', async () => {
  const s = setup();
  ok(await s.service.updateSettings(who('boss'), { scan: { enabled: true, marks } }));
  const a = ok(await s.service.addReceipt(who('u1'), photo())).item;
  const b = ok(await s.service.addReceipt(who('u1'), photo(jpeg(3024, 4032, 3, 1)))).item;
  const plain = ok(await s.service.add(who('u1'), { payee: '画像なし' })).item;
  assert.deepEqual(ok(await s.service.remove(who('u1'), a.id)), { removed: 'withdrawn' });
  assert.deepEqual(ok(await s.service.remove(who('u1'), plain.id)), { removed: 'deleted' });
  assert.equal(s.files.size, 2);
  assert.deepEqual((await s.service.search(who('boss'), { statuses: ['withdrawn'] }))!.items.map((i) => i.id), [a.id], '取り下げたものも探せる');
  s.setClock('2028-02-01T01:00:00Z');
  assert.equal(await s.service.purge('t1'), 0);
  s.setClock('2037-01-01T01:00:00Z');
  assert.equal(await s.service.purge('t1'), 2);
  assert.equal(s.files.size, 0);
  assert.equal(await s.store.getItem('t1', b.id), null);
});

test('持ち出しには、撮り直しの前と取り下げも含めて、画像・入れた日時・ハッシュ・見比べた記録・直しの記録が入る', async () => {
  const s = setup();
  ok(await s.service.updateSettings(who('boss'), { scan: { enabled: true, marks } }));
  s.setRead({ kind: 'receipt', date: '2026-12-21', payee: 'ガンマ文具', total: 1320 });
  const a = ok(await s.service.addReceipt(who('u1'), photo())).item;
  ok(await s.service.addReceipt(who('u1'), photo(jpeg(3024, 4032, 3, 1)), { itemId: a.id }));
  await s.service.submit(who('u1'), [a.id], { matched: true });
  s.setRead({ kind: 'none' });
  const gone = ok(await s.service.addReceipt(who('u1'), photo(jpeg(3024, 4032, 3, 2)))).item;
  await s.service.remove(who('u1'), gone.id);
  ok(await s.service.addReceipt(who('u1'), photo(jpeg(3024, 4032, 3, 3))));
  const range = { format: 'archive', from: '2026-12-21', to: '2026-12-21' };
  assert.ok('error' in await s.service.exportFile(who('u1'), range), '担当だけ');
  assert.ok('error' in await s.service.exportFile(who('boss'), { ...range, from: '2026-12-22', to: '2026-12-22' }));
  const out = ok(await s.service.exportFile(who('boss'), range));
  assert.equal(out.count, 2, '出していない下書きは入れない');
  const zip = await JSZip.loadAsync(out.bytes);
  assert.equal(Object.keys(zip.files).filter((n) => n.startsWith('領収書/') && n.endsWith('.jpg')).length, 3);
  const records = await zip.file('領収書の記録.csv')!.async('string');
  for (const r of s.store.receipts.slice(0, 3)) assert.ok(records.includes(r.sha256));
  assert.match(records, /2026-12-21 10:00:00.*捨てられる/);
  const list = await zip.file('経費.csv')!.async('string');
  assert.match(list, new RegExp(`${expenseNumber(a.id)}_2\\.jpg`), '一覧には最後の画像の名前');
  assert.match(list, /取り下げ/);
  const events = await zip.file('操作の記録.csv')!.async('string');
  for (const word of ['紙と見比べた', '取り下げた', '佐藤 花子']) assert.ok(events.includes(word), word);
  assert.equal((await s.store.getItem('t1', a.id))!.exportedAt, null, '会計に渡した印は付けない');
});

test('経費の番号を、仕訳の摘要と一覧に入れ、番号で探せる。長い摘要でも番号は欠けない', async () => {
  const s = setup();
  const a = ok(await s.service.add(who('u1'), { date: '2026-12-18', categoryId: 'supplies', payee: 'ガンマ文具', amount: 500, note: 'あ'.repeat(200) })).item;
  await s.service.submit(who('u1'), [a.id]);
  const n = expenseNumber(a.id);
  const memo = yayoiCsv([a], s.settings()).split(',')[16]!;
  assert.ok(memo.length <= 64 && memo.endsWith(` ${n}`));
  assert.ok(moneyForwardCsv([a], s.settings()).includes(` ${n}`));
  for (const q of [n, n.toLowerCase(), a.id.slice(0, 8)]) assert.equal((await s.service.search(who('boss'), { q }))!.total, 1, q);
  assert.equal((await s.service.search(who('boss'), { q: 'E0000000' }))!.total, 0);
});

test('車の距離は、会社で前に確定した同じ区間から入れる。初めての区間は入れない。電車の運賃とは混ざらない', async () => {
  const s = setup();
  const route = { from: '本社', to: '倉庫', via: '', roundTrip: true, mode: 'car', distanceKm: 12.5 };
  const first = ok(await s.service.fare(who('u1'), { mode: 'car', from: '本社', to: '倉庫' }));
  assert.deepEqual([first.distanceKm, first.source], [null, 'manual']);
  assert.match(first.message, /Google マップ/);
  const a = ok(await s.service.add(who('u1'), { date: '2026-12-18', categoryId: 'transport', route, amountSource: 'distance' })).item;
  assert.deepEqual([a.amount, a.sourceNote], [500, '1 km 20 円']);
  await s.service.submit(who('u1'), [a.id]);
  assert.equal(ok(await s.service.fare(who('u1'), { mode: 'car', from: '本社', to: '倉庫' })).distanceKm, null, '確定の前は使わない');
  ok(await s.service.confirm(who('boss'), [a.id]));
  const again = ok(await s.service.fare(who('u1'), { mode: 'car', from: '倉庫', to: '本社' }));
  assert.deepEqual([again.distanceKm, again.source, again.note], [12.5, 'history', '距離は 2026-12-18 の経費と同じ']);
  assert.match(again.mapUrl, /travelmode=driving/);
  assert.equal(ok(await s.service.fare(who('u1'), { from: '本社', to: '倉庫' })).oneWay, null);
  const back = { ...route, from: '倉庫', to: '本社', roundTrip: false };
  assert.equal(ok(await s.service.add(who('u1'), { date: '2026-12-21', categoryId: 'transport', route: back, amountSource: 'distance' })).item.sourceNote, '1 km 20 円・距離は 2026-12-18 の経費と同じ');
  assert.equal(ok(await s.service.add(who('u1'), { date: '2026-12-21', categoryId: 'transport', route: { ...back, distanceKm: 13 }, amountSource: 'distance' })).item.sourceNote, '1 km 20 円', '直した距離は「同じ」と書かない');

  // 秘書から車の経費を入れる
  const tool = BUILTIN_TOOLS.find((t) => t.name === 'expenses.add')!;
  const ctx = { tenantId: 't1', userId: 'u1', repo: s.repo, expenses: { service: s.service } } as unknown as ToolContext;
  const r = await tool.invoke({ date: '2026-12-21', from: '本社', to: '倉庫', byCar: true }, ctx) as { available: boolean; item: { amount: number } };
  assert.deepEqual([r.available, r.item.amount], [true, 250]);
});

test('規程のひな形は Word で、会社の名前・期限・画像の細かさが入り、確かめてから使うことを初めに書く', async () => {
  const t = await extractDocxText(await scanRuleDocx('アルファ株式会社'));
  for (const word of ['これは下書きです', 'アルファ株式会社', '2 か月以内', '7 営業日', '2,338 画素', '4 ポイント']) assert.ok(t.includes(word), word);
  assert.doesNotMatch(t, /認証済み|に対応して/);
});

const url = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
dbTest('PostgreSQL: 領収書の記録は書き換えられず、紙を捨ててよいとした経費は消せない。番号・距離・見比べの記録を引ける', { url, migration: 246, ready: (c) => c.query('select replaced_at, paper from exp_receipts limit 0') }, async () => {
  const probe = new pg.Client({ connectionString: url });
  await probe.connect();
  const store = new PostgresExpenseStore(url);
  const tenant = 't-alpha';
  const head = Math.random().toString(16).slice(2, 10).padEnd(8, '0');
  // 昔の日付なら、残す期間を過ぎているので、終わりに片付けられる
  const at = '2001-12-21T01:00:00.000Z';
  const item = (id: string, more: Partial<ExpenseItem> = {}): ExpenseItem => ({
    id, person: { kind: 'user', id: `p-${head}`, name: '試し' }, enteredBy: { kind: 'user', id: `p-${head}`, name: '試し' }, date: '2001-12-18', categoryId: 'transport', amount: 250, payee: '', note: '', attendees: '', invoiceNumber: '',
    taxLines: [], route: { from: `本社${head}`, to: '倉庫', via: '', roundTrip: false, mode: 'car', oneWay: null, distanceKm: 12.5 }, amountSource: 'distance', sourceNote: '', status: 'draft', returnReason: '', flags: [], checks: [],
    receipt: null, submittedAt: null, confirmedAt: null, confirmedBy: null, paidAt: null, payMonth: null, exportedAt: null, createdAt: at, updatedAt: at, ...more,
  });
  const [a, b] = [`${head}-a`, `${head}-b`];
  const now = new Date().toISOString();
  try {
    await store.createItem(tenant, item(a), `car:${head}`);
    await store.createItem(tenant, item(b, { createdAt: now, updatedAt: now }), null);
    const receipt = { id: `${head}-r1`, kind: 'jpeg' as const, bytes: 3, sha256: `${head}${'a'.repeat(56)}`, readAmount: null, uploadedAt: at, width: 3024, height: 4032, color: true, matchedAt: null, paper: null, paperReason: '' };
    await store.addReceipt(tenant, a, receipt, 'u');
    await store.addReceipt(tenant, b, { ...receipt, id: `${head}-r2` }, 'u');
    await store.setPaper(tenant, receipt.id, { paper: 'discard', reason: '', matched: { at, by: 'u' } });
    await store.setPaper(tenant, receipt.id, { paper: 'discard', reason: '', matched: null });
    const [r] = await store.receiptRecords(tenant, [a]);
    assert.deepEqual([r!.paper, r!.matchedAt, r!.matchedBy, r!.width, r!.color], ['discard', at, 'u', 3024, true]);
    assert.ok(Date.parse(r!.recordedAt) > Date.parse('2026-01-01'), 'データベースの時計で記録する');
    assert.deepEqual((await store.getItem(tenant, a))!.receipt!.paper, 'discard');

    await probe.query(`select set_config('app.tenant_id', $1, false)`, [tenant]);
    for (const set of [`sha256 = 'x'`, `uploaded_at = now()`, `recorded_at = '2001-01-01'`, `bytes = 9`, `item_id = '${b}'`]) await assert.rejects(probe.query(`update exp_receipts set ${set} where id = $1`, [receipt.id]), /書き換えられません/, set);
    await store.addReceipt(tenant, a, { ...receipt, id: `${head}-r3` }, 'u');
    await assert.rejects(probe.query(`update exp_receipts set replaced_at = null, paper = 'keep' where id = $1`, [receipt.id]), /書き換えられません/, '撮り直しの前の記録');
    await assert.rejects(probe.query('delete from exp_receipts where id = $1', [receipt.id]), /permission denied/);

    assert.equal(await store.countItems(tenant, { q: `E${head}` }), 2);
    assert.equal(await store.lastDistance(tenant, `car:${head}`), null);
    await store.transition(tenant, [a], ['draft'], { status: 'submitted', at });
    await store.transition(tenant, [a], ['submitted'], { status: 'confirmed', at, by: 'boss' });
    assert.deepEqual(await store.lastDistance(tenant, `car:${head}`), { distanceKm: 12.5, date: '2001-12-18' });
    assert.deepEqual((await store.expired(tenant, { draft: '2099-01-01', done: '2000-01-01', keepPhotos: true })).filter((id) => id.startsWith(head)), [], '画像の付いた下書きは残す');
    assert.deepEqual((await store.expired(tenant, { draft: '2099-01-01', done: '2000-01-01' })).filter((id) => id.startsWith(head)), [b]);

    await store.setPaper(tenant, `${head}-r2`, { paper: 'discard', reason: '', matched: null });
    await assert.rejects(store.purge(tenant, [b]), /消せません/);
    await assert.rejects(store.deleteDraft(tenant, b), /消せません/);
    await store.setPaper(tenant, `${head}-r2`, { paper: 'keep', reason: '試し', matched: null });
    assert.equal(await store.purge(tenant, [a, b]), 2, '残す期間（10 年）を過ぎたものは消せる');
  } finally {
    await store.setPaper(tenant, `${head}-r2`, { paper: 'keep', reason: '', matched: null }).catch(() => undefined);
    await store.purge(tenant, [a]).catch(() => undefined);
    await store.purge(tenant, [b]).catch(() => undefined);
    await store.close();
    await probe.end();
  }
});
