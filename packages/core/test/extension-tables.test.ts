/**
 * @file 宣言で作る拡張機能の表の単体テスト。
 *
 * 表と画面の宣言の確かめ、記録の値の確かめ、見える範囲（会社で共有・自分だけ・人の項目の人）、
 * 人と参照を名前で受けること、重ならない項目、削除と戻し、表の道具、SKILL.md と表を合わせた拡張機能の読み込みを確かめる。
 *
 * @see 仕様書 第50章、ADR-0154
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { User } from '@m2office/shared';
import {
  jpDate, BUILTIN_TOOLS, ExtTableService, MemoryExtRecordStore, ToolRegistry, checkRecord, loadExtensionFiles, readDeclarations,
  screenFor, tableToolName, tableTools, type TableDeclaration, type TableRef, type ToolContext,
} from '../src/index.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

const enc = (s: string) => new TextEncoder().encode(s);
const json = (v: unknown) => JSON.stringify(v);

const EQUIPMENT = {
  name: '機材', scope: 'shared',
  fields: [
    { key: 'name', name: '機材の名前', type: 'text', required: true, search: true },
    { key: 'label', name: 'ラベル', type: 'barcode', unique: true },
  ],
};
const LOANS = {
  name: '貸し出し', scope: 'shared', title: 'item',
  fields: [
    { key: 'item', name: '機材', type: 'ref', table: 'equipment', required: true },
    { key: 'borrower', name: '借りた人', type: 'person', required: true },
    { key: 'lent_on', name: '貸した日', type: 'date', default: 'today' },
    { key: 'due', name: '返す予定日', type: 'date' },
    { key: 'count', name: '数', type: 'number', unit: '台', default: 1 },
    { key: 'status', name: '状態', type: 'choice', choices: ['貸し出し中', '返却済み'], default: '貸し出し中' },
    { key: 'note', name: 'メモ', type: 'longtext' },
  ],
};

function declared(files: Record<string, unknown>) {
  return readDeclarations(new Map(Object.entries(files).map(([k, v]) => [k, json(v)])), 'skill.equipment-lending');
}

const users: User[] = [
  { id: 'u-admin', tenantId: 't1', email: 'admin@a.example', displayName: '管理 太郎', roles: ['admin'], status: 'active' } as User,
  { id: 'u-tanaka', tenantId: 't1', email: 'tanaka@a.example', displayName: '田中 花子', roles: ['member'], status: 'active' } as User,
  { id: 'u-sato', tenantId: 't1', email: 'sato@a.example', displayName: '佐藤 次郎', roles: ['member'], status: 'active' } as User,
];

function setup() {
  const store = new MemoryExtRecordStore();
  const notes: { userId: string; title: string }[] = [];
  const audits: string[] = [];
  const repo = {
    listUsers: async () => users,
    getFile: async () => null,
    createNotification: async (n: { userId: string; title: string }) => { notes.push(n); },
    appendAudit: async (e: { action: string }) => { audits.push(e.action); },
  };
  const service = new ExtTableService({ store, repo: repo as never });
  const { tables } = declared({ 'tables/equipment.json': EQUIPMENT, 'tables/loans.json': LOANS });
  const ref = (key: string): TableRef => ({ extensionId: 'skill.equipment-lending', extensionName: '機材の貸し出し', table: tables.find((t) => t.key === key)!, tables });
  return { store, service, notes, audits, tables, ref };
}

/** 日本時間の今日（`YYYY-MM-DD`）。 */
const todayJstDate = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

const member = (userId: string) => ({ userId, admin: false });

test('表の宣言: 正しい宣言は通り、画面の宣言が無ければ M2Office が一覧の列・絞り込み・合計を決める', () => {
  const r = declared({ 'tables/equipment.json': EQUIPMENT, 'tables/loans.json': LOANS });
  assert.deepEqual(r.problems, []);
  assert.equal(r.tables.length, 2);
  const loans = r.tables.find((t) => t.key === 'loans')!;
  const s = screenFor(loans);
  assert.ok(s.list.columns.includes('item') && s.list.columns.includes('borrower'), '見出しと必須の項目を並べる');
  assert.ok(!s.list.columns.includes('note'), '長い文字は一覧に並べない');
  assert.deepEqual(s.list.filters, ['status', 'borrower', 'lent_on', 'due'], '選択肢・人・日付の順');
  assert.equal(s.title, 'item', 'かんばんのカードが見出しを 2 度出さないために渡す');
  // 日付が先にいくつあっても、状態を落とさない
  const dates = ['a', 'b', 'c', 'd'].map((key) => ({ key, name: key, type: 'date' as const }));
  assert.deepEqual(screenFor({ ...loans, fields: [...dates, ...loans.fields] }).list.filters, ['status', 'borrower', 'a', 'b']);
  assert.deepEqual(s.list.sums, ['count']);
});

test('表の宣言: 合わない宣言は理由を返す（鍵・種類・選択肢・参照の先・人の範囲・画面の列）', () => {
  const r = declared({
    'tables/Bad.json': EQUIPMENT,
    'tables/loans.json': {
      name: '貸し出し', scope: 'people',
      fields: [
        { key: 'item', name: '機材', type: 'ref', table: 'missing' },
        { key: 'item', name: '重なり', type: 'text' },
        { key: 'kind', name: '種類', type: 'choice' },
        { key: 'what', name: '謎', type: 'color' },
      ],
    },
    'screens/loans.json': { table: 'loans', list: { columns: ['nope'], sums: ['kind'] } },
  });
  const all = r.problems.join('\n');
  assert.match(all, /tables\/Bad\.json: ファイルの名前/);
  assert.match(all, /key（item）が重なっています/);
  assert.match(all, /choices（選択肢）を/);
  assert.match(all, /type は/);
  assert.match(all, /人（person）の項目が 1 つ以上必要/);
  assert.match(all, /参照する表（missing）が/);
  assert.match(all, /list\.columns の nope/);
  assert.match(all, /list\.sums の 種類 は数の項目ではありません/);
});

test('記録の値: 数・日付・選択肢・はい・いいえをそろえ、必須と既定値を見る。名前でも項目を受ける', () => {
  const t = declared({ 'tables/equipment.json': EQUIPMENT, 'tables/loans.json': LOANS }).tables.find((x) => x.key === 'loans')!;
  const ok = checkRecord(t, { 機材: 'e1', borrower: 'u-tanaka', due: '2026/12/3', 数: '１，２' }, 'create', '2026-12-10');
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.values['item'], 'e1');
  assert.equal(ok.values['due'], '2026-12-03');
  assert.equal(ok.values['count'], 12);
  assert.equal(ok.values['lent_on'], '2026-12-10', '既定値の today');
  assert.equal(ok.values['status'], '貸し出し中');
  const bad = checkRecord(t, { 状態: '紛失', due: '2026-02-30', 色: '赤' }, 'create', '2026-12-10');
  assert.match(bad.problems.join('\n'), /選択肢に無い値です（紛失）/);
  assert.match(bad.problems.join('\n'), /無い日付です/);
  assert.match(bad.problems.join('\n'), /項目「色」は/);
  assert.match(bad.problems.join('\n'), /機材 は必須です/);
  assert.deepEqual(checkRecord(t, { note: '' }, 'update', '2026-12-10').problems, [], '直すときは渡した項目だけを見る');
});

test('数の丸め: 桁に丸めて持ち、値が変わったときだけ知らせを添える（第50.19.11節、Q-492）', async () => {
  const t = declared({ 'tables/equipment.json': EQUIPMENT, 'tables/loans.json': LOANS }).tables.find((x) => x.key === 'loans')!;
  const rounded = checkRecord(t, { 機材: 'e1', borrower: 'u-tanaka', 数: 1.5 }, 'create', '2026-12-10');
  assert.equal(rounded.values['count'], 2);
  assert.deepEqual(rounded.notes, ['数: 1.5 を 2 にしました（この項目は整数です）']);
  assert.deepEqual(checkRecord(t, { 数: 2 }, 'update', '2026-12-10').notes, [], '変わらなければ知らせない');
  const hours: TableDeclaration = { ...t, fields: [{ key: 'hours', name: '時間', type: 'number', decimals: 1 }] };
  const one = checkRecord(hours, { 時間: 1.25 }, 'update', '2026-12-10');
  assert.equal(one.values['hours'], 1.3);
  assert.deepEqual(one.notes, ['時間: 1.25 を 1.3 にしました（この項目は小数 1 桁です）']);
  assert.deepEqual(checkRecord(hours, { 時間: 1.5 }, 'update', '2026-12-10').notes, []);

  const { service, ref } = setup();
  const who = member('u-sato');
  await service.create('t1', who, ref('equipment'), { 機材の名前: 'プロジェクター', ラベル: 'EQ-001' });
  const loan = await service.create('t1', who, ref('loans'), { 機材: 'プロジェクター', 借りた人: '田中さん', 数: 2.4 });
  assert.ok(loan.ok, JSON.stringify(loan));
  assert.equal(loan.record.data['count'], 2);
  assert.deepEqual(loan.notes, ['数: 2.4 を 2 にしました（この項目は整数です）']);
  const fixed = await service.update('t1', who, ref('loans'), loan.record.id, { 数: 3 });
  assert.ok(fixed.ok && fixed.notes === undefined, '丸めなければ notes を付けない');
});

test('記録: 人と参照を名前で受け、重ならない項目を守り、絞り込み・合計・削除と戻し・変えた記録を扱う', async () => {
  const { service, ref, audits } = setup();
  const who = member('u-sato');
  const e1 = await service.create('t1', who, ref('equipment'), { 機材の名前: 'プロジェクター', ラベル: 'EQ-001' });
  assert.ok(e1.ok);
  const dup = await service.create('t1', who, ref('equipment'), { 機材の名前: '別の機材', ラベル: 'EQ-001' });
  assert.ok(!dup.ok && /EQ-001」はすでにあります/.test(dup.problems.join()));
  await service.create('t1', who, ref('equipment'), { 機材の名前: 'カメラ', ラベル: 'EQ-002' });

  const loan = await service.create('t1', who, ref('loans'), { 機材: 'プロジェクター', 借りた人: '田中さん', 返す予定日: '2026-12-12', 数: 2 });
  assert.ok(loan.ok, JSON.stringify(loan));
  assert.equal(loan.record.data['borrower'], 'u-tanaka');
  assert.equal(loan.record.data['item'], e1.ok ? e1.record.id : '');
  const nobody = await service.create('t1', who, ref('loans'), { 機材: 'カメラ', 借りた人: '鈴木さん' });
  assert.ok(!nobody.ok && /「鈴木さん」が見つかりません/.test(nobody.problems.join()));
  await service.create('t1', who, ref('loans'), { 機材: 'カメラ', 借りた人: 'sato@a.example', 状態: '返却済み' });

  const lent = await service.search('t1', who, ref('loans'), { filters: { 状態: '貸し出し中' }, sums: ['count'] });
  assert.equal(lent.total, 1);
  assert.equal(lent.records[0]!.title, 'プロジェクター', '参照の見出しを添える');
  assert.equal(lent.records[0]!.labels['u-tanaka'], '田中 花子');
  assert.equal(lent.sums['count'], 2);
  const byPerson = await service.search('t1', who, ref('loans'), { filters: { 借りた人: '田中' } });
  assert.equal(byPerson.total, 1);
  const byDate = await service.search('t1', who, ref('loans'), { filters: { due: { from: '2026-12-11', to: '2026-12-31' } } });
  assert.equal(byDate.total, 1);

  const detail = await service.get('t1', who, ref('equipment'), e1.ok ? e1.record.id : '');
  assert.equal(detail?.referencedBy[0]?.records.length, 1, '参照されている記録をたどれる');

  const id = loan.record.id;
  const upd = await service.update('t1', who, ref('loans'), id, { 状態: '返却済み' });
  assert.ok(upd.ok && upd.record.data['status'] === '返却済み' && upd.record.data['borrower'] === 'u-tanaka');
  assert.ok((await service.setDeleted('t1', who, ref('loans'), id, true)).ok);
  assert.equal((await service.search('t1', who, ref('loans'))).total, 1);
  assert.equal((await service.search('t1', who, ref('loans'), { deleted: true })).total, 1, '削除したものは 30 日のうち戻せる');
  assert.ok((await service.setDeleted('t1', who, ref('loans'), id, false)).ok);
  const hist = await service.history('t1', who, ref('loans'), id);
  assert.deepEqual(hist?.map((h) => h.action), ['create', 'update', 'delete', 'restore']);
  assert.ok(audits.includes('extension.record.create') && audits.includes('extension.record.delete'));
});

test('見える範囲: 自分だけの表は作った人だけ、人の項目の人の表は作った人と入っている人だけ。ほかの会社の記録は見えない', async () => {
  const { service } = setup();
  const mine: TableDeclaration = { key: 'notes', name: '覚え', scope: 'mine', fields: [{ key: 'text', name: '中身', type: 'text' }] };
  const people: TableDeclaration = { key: 'tasks', name: '頼みごと', scope: 'people', fields: [{ key: 'text', name: '中身', type: 'text' }, { key: 'who', name: '担当', type: 'person' }] };
  const r = (t: TableDeclaration): TableRef => ({ extensionId: 'skill.x', extensionName: 'x', table: t, tables: [mine, people] });
  await service.create('t1', member('u-sato'), r(mine), { 中身: '佐藤のもの' });
  assert.equal((await service.search('t1', member('u-tanaka'), r(mine))).total, 0);
  assert.equal((await service.search('t1', { userId: 'u-admin', admin: true }, r(mine))).total, 0, '自分だけの表は管理者にも見せない');
  assert.equal((await service.search('t1', member('u-sato'), r(mine))).total, 1);

  await service.create('t1', member('u-sato'), r(people), { 中身: '田中さんへ', 担当: '田中' });
  await service.create('t1', member('u-sato'), r(people), { 中身: '自分の分' });
  assert.equal((await service.search('t1', member('u-tanaka'), r(people))).total, 1);
  assert.equal((await service.search('t1', member('u-sato'), r(people))).total, 2);
  assert.equal((await service.search('t1', { userId: 'u-admin', admin: true }, r(people))).total, 2, '管理者は共有の範囲の表を見られる');
  assert.equal((await service.search('t2', member('u-sato'), r(people))).total, 0, 'ほかの会社の記録は返さない');
});

test('表の道具: 探す・足す・直す・削除を項目ごとの引数で行い、合わない値は理由を返す', async () => {
  const { service, tables } = setup();
  const tools = tableTools('skill.equipment-lending', '機材の貸し出し', tables);
  const get = (t: string, op: 'search' | 'create' | 'update' | 'delete') => tools.find((x) => x.name === tableToolName('skill.equipment-lending', t, op))!;
  assert.equal(tools.length, 10, '表ごとに探す・足す・直す・削除・帳票');
  assert.equal(get('loans', 'search').risk, 'read');
  assert.equal(get('loans', 'create').risk, 'write-internal');
  assert.deepEqual(get('loans', 'create').args?.properties['status']?.enum, ['貸し出し中', '返却済み']);
  const ctx = { tenantId: 't1', userId: 'u-sato', extensionTables: { service, actor: async () => member('u-sato') } } as unknown as ToolContext;
  await get('equipment', 'create').invoke({ name: 'プロジェクター' }, ctx);
  const made = await get('loans', 'create').invoke({ item: 'プロジェクター', borrower: '田中', due: '2026-12-12' }, ctx) as { ok: boolean; record: { id: string; fields: Record<string, unknown> } };
  assert.ok(made.ok);
  assert.equal(made.record.fields['借りた人'], '田中 花子');
  assert.equal(made.record.fields['数'], '1 台');
  const bad = await get('loans', 'create').invoke({ item: 'プロジェクター', borrower: '田中', status: '紛失' }, ctx) as { ok: boolean; problems: string[] };
  assert.ok(!bad.ok && bad.problems.length > 0);
  const found = await get('loans', 'search').invoke({ status: '貸し出し中', due_from: '2026-12-01' }, ctx) as { total: number; sums: Record<string, number> };
  assert.equal(found.total, 1);
  assert.equal(found.sums['数'], 1);
  assert.ok((await get('loans', 'update').invoke({ id: made.record.id, status: '返却済み' }, ctx) as { ok: boolean }).ok);
  assert.ok((await get('loans', 'delete').invoke({ id: made.record.id }, ctx) as { ok: boolean }).ok);
  // 操作の確認の画面に出す中身: 項目の名前と、人・参照の名前。内部の ID は出さない（第9.4節）
  const projector = (await get('equipment', 'search').invoke({}, ctx) as { records: { id: string }[] }).records[0]!.id;
  const total = (await get('loans', 'search').invoke({}, ctx) as { total: number }).total;
  const check = await get('loans', 'create').prepare!({ item: projector, borrower: '田中', count: 2 }, ctx);
  assert.ok(check.kind === 'ready');
  assert.equal(check.shown, '- 機材: プロジェクター\n- 借りた人: 田中 花子\n- 貸した日: ' + jpDate(todayJstDate()) + '\n- 数: 2 台\n- 状態: 貸し出し中');
  const lost = await get('loans', 'create').prepare!({ item: '8cc18e9b-36a6-420c-b193-849cfaa18c29', borrower: '山本' }, ctx);
  assert.equal(lost.kind, 'problem', '承認しても記録できない値は、確認に出さずに理由を返す');
  assert.match((lost as { reason: string }).reason, /機材: .*見つかりません。借りた人: 会社の利用者に「山本」が見つかりません/);
  // 「担当は私」は頼んだ人のこと
  const mine = await get('loans', 'create').prepare!({ item: 'プロジェクター', borrower: '私' }, ctx) as { shown: string };
  assert.match(mine.shown, /- 借りた人: (?!私)\S+/);
  const kept = await get('loans', 'create').invoke({ item: 'プロジェクター', borrower: '田中' }, ctx) as { record: { id: string } };
  assert.deepEqual(await get('loans', 'update').prepare!({ id: kept.record.id, status: '返却済み' }, ctx),
    { kind: 'ready', args: { id: kept.record.id, status: '返却済み' }, shown: '「プロジェクター」\n- 状態: 返却済み' }, '直すときは、どの記録の何を変えるか');
  assert.equal((await get('loans', 'delete').prepare!({ id: kept.record.id }, ctx) as { shown: string }).shown, '「プロジェクター」');
  assert.equal((await get('loans', 'delete').prepare!({ id: 'none' }, ctx)).kind, 'unchecked');
  assert.equal((await get('loans', 'search').invoke({}, ctx) as { total: number }).total, total + 1, '確かめるだけでは何も書かない');
  const none = await get('loans', 'search').invoke({}, { ...ctx, extensionTables: undefined } as ToolContext) as { ok: boolean };
  assert.equal(none.ok, false, '表の処理が無ければ使えないと返す');
});

test('探す道具は、当たった記録をすべて返したとき、計算の項目（金額）の合計も返す', async () => {
  const { service } = setup();
  const { tables, problems } = declared({ 'tables/orders.json': {
    name: '注文', scope: 'shared',
    fields: [
      { key: 'customer', name: 'お名前', type: 'text', required: true },
      { key: 'price', name: '単価', type: 'number', unit: '円' }, { key: 'quantity', name: '数', type: 'number' },
      { key: 'amount', name: '金額', type: 'formula', formula: 'price * quantity', unit: '円' },
    ],
  } });
  assert.deepEqual(problems, []);
  const tools = tableTools('skill.equipment-lending', '注文', tables);
  const run = (op: 'search' | 'create', args: Record<string, unknown>) => tools.find((x) => x.name === tableToolName('skill.equipment-lending', 'orders', op))!
    .invoke(args, { tenantId: 't1', userId: 'u-sato', extensionTables: { service, actor: async () => member('u-sato') } } as unknown as ToolContext);
  await run('create', { customer: '鈴木様', price: 6800, quantity: 2 });
  await run('create', { customer: '佐藤様', price: 6800, quantity: 3 });
  assert.deepEqual((await run('search', {}) as { sums: unknown }).sums, { 単価: 13600, 数: 5, 金額: 34000 });
  assert.deepEqual((await run('search', { limit: 1 }) as { sums: unknown }).sums, { 単価: 13600, 数: 5 }, '一部しか返していなければ、計算の項目の合計は出さない');
});

test('拡張機能の読み込み: SKILL.md と表を合わせて読み、ツールを書かなければ表の道具をすべて使う', () => {
  const files = new Map<string, Uint8Array>([
    ['SKILL.md', enc('---\nname: equipment-lending\ndescription: 機材の貸し出しを記録し、いま誰が何を借りているかに答える\n---\n# 機材の貸し出し\n\n貸し出しの頼みを表に記録する。')],
    ['HELP.md', enc('機材の貸し出しの台帳です。')],
    ['tables/equipment.json', enc(json(EQUIPMENT))],
    ['tables/loans.json', enc(json(LOANS))],
    ['screens/loans.json', enc(json({ table: 'loans', list: { columns: ['item', 'borrower', 'due', 'status'], sort: { field: 'due' } } }))],
  ]);
  const { pkg, problems } = loadExtensionFiles(files, registry, {});
  assert.deepEqual(problems, []);
  assert.equal(pkg?.manifest.id, 'skill.equipment-lending');
  assert.equal(pkg?.tables?.length, 2);
  assert.equal(pkg?.screens?.[0]?.table, 'loans');
  assert.ok(pkg?.agents[0]?.tools.includes('x.skill.equipment-lending.loans.create'));
  assert.equal(pkg?.manifest.permissions.max_risk_level, 'write-internal', '社外に出ない（承認は要らない）');
  const broken = new Map(files);
  broken.set('tables/loans.json', enc(json({ ...LOANS, fields: [{ key: 'item', name: '機材', type: 'ref', table: 'gone' }] })));
  assert.ok(loadExtensionFiles(broken, registry, {}).problems.some((p) => /参照する表（gone）/.test(p)));
});
