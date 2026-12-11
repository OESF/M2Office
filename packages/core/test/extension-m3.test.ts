/**
 * @file 宣言で作る拡張機能の M3-1（予定表・かんばん・グラフ、計算の項目、基準のデータ）の単体テスト。
 *
 * 式を JavaScript として動かさずに読んで計算すること、見本で確かめること、基準のデータの出どころと権利、
 * 選択肢の元、項目ごとのまとめ（件数・合計・日本時間の日付）、画面の部品の決め方、AI が書く計算の見本を確かめる。
 *
 * @see 仕様書 第50.19.7節
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { User } from '@m2office/shared';
import {
  BUILTIN_TOOLS, ExtTableService, MemoryExtRecordStore, ToolRegistry, computeFormulas, loadExtensionFiles, evaluateFormula, formulaExampleProblems, parseFormula, readDeclarations,
  tableToolName, tableTools, viewsFor, type ReferenceData, type TableRef, type ToolContext,
} from '../src/index.js';
import { DRAFT, fakeLlm, setup } from './builder-fixtures.js';

const calc = (src: string, values: Record<string, unknown> = {}, today = '2026-12-10', data?: ReferenceData[]) => {
  const p = parseFormula(src);
  assert.ok(p.ok, `読めない: ${src} ${!p.ok ? p.problem : ''}`);
  return evaluateFormula(p.node, { values, today, ...(data ? { data } : {}) });
};

test('式: 四則と優先順位・比べる・論理・空の値・0 で割る・丸め', () => {
  assert.equal(calc('1 + 2 * 3'), 7);
  assert.equal(calc('(1 + 2) * 3'), 9);
  assert.equal(calc('-price * qty', { price: 120, qty: 3 }), -360);
  assert.equal(calc('price * qty', { price: 120, qty: null }), null, '空の値を含む計算は空');
  assert.equal(calc('10 / 0'), null, '0 で割れば空');
  assert.equal(calc('round(2.345, 2)'), 2.35);
  assert.equal(calc('round(-2.5)'), -3, '負の数も絶対値で四捨五入');
  assert.equal(calc('floor(2.7) + ceil(2.1) + abs(-1)'), 6);
  assert.equal(calc('max(1, 5, 3) - min(4, 2)'), 3);
  assert.equal(calc('a >= 3 and not (b = "x")', { a: 3, b: 'y' }), true);
  assert.equal(calc('a < 3 or b != "x"', { a: 5, b: 'x' }), false);
  assert.equal(calc('if(empty(due), "未定", "あり")', { due: null }), '未定');
  assert.equal(calc('concat(name, "（", count, "台）")', { name: 'プロジェクター', count: 2 }), 'プロジェクター（2台）');
  assert.equal(calc('concat(a, b)', { a: '前', b: null }), '前', 'concat は空を飛ばす');
});

test('式: 日付の差・日数を足す・今日・日時は日本時間の日付', () => {
  assert.equal(calc('days(today(), due)', { due: '2026-12-13' }), 3);
  assert.equal(calc('days(today(), due)', { due: '2026-12-08' }), -2);
  assert.equal(calc('add_days(lent, 14)', { lent: '2026-12-25' }), '2027-01-08');
  assert.equal(calc('due < today()', { due: '2026-12-09' }), true);
  // 2026-12-09T15:30Z は日本時間の 12 月 10 日
  assert.equal(calc('days(at, "2026-12-11")', { at: '2026-12-09T15:30:00.000Z' }), 1);
});

test('式: JavaScript として動かさず、決まった関数のほかは読まない', () => {
  for (const [src, word] of [
    ['constructor.constructor("x")()', '数が読めません'], ['eval("1")', '関数「eval」は使えません'], ['process', ''], ['"閉じない', '閉じていません'],
    ['1 +', '途中で終わって'], ['round(1, 2, 3)', '引数は 1〜2 個'], ['a; b', '使えない文字'], ['x'.repeat(501), '500 字まで'],
  ] as const) {
    const p = parseFormula(src);
    if (word === '') { assert.ok(p.ok); assert.equal(calc(src, {}), null, '項目に無い名前は空'); continue; }
    assert.equal(p.ok, false, src);
    assert.match((p as { problem: string }).problem, new RegExp(word), src);
  }
  assert.equal(parseFormula('('.repeat(30) + '1' + ')'.repeat(30)).ok, false, '入れ子は 20 まで');
});

const UNITS: Record<string, string> = {
  'data/units.csv': '単位,倍率,種類\ncm,0.01,長さ\nm,1,長さ\n"km",1000,"長さ"\n',
  'data/units.json': JSON.stringify({ name: '長さの単位', source: '作った人が書いた換算表', license: '自社' }),
};

test('基準のデータ: 出どころと権利が要り、選択肢の元と lookup に使える', () => {
  const fields = [
    { key: 'unit', name: '単位', type: 'choice', choices_from: { data: 'units', column: '単位' } },
    { key: 'value', name: '値', type: 'number', decimals: 2 },
    {
      key: 'meters', name: 'メートル', type: 'formula', formula: 'value * lookup("units", "単位", unit, "倍率")', decimals: 3, unit: 'm',
      examples: [{ values: { unit: 'km', value: 1.5 }, expect: 1500 }, { values: { unit: 'cm', value: 30 }, expect: 0.3 }],
    },
  ];
  const ok = readDeclarations(new Map([...Object.entries(UNITS), ['tables/lengths.json', JSON.stringify({ name: '長さ', scope: 'shared', fields })]]), 'skill.units');
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.tables[0]!.fields[0]!.choices, ['cm', 'm', 'km']);
  assert.equal(ok.data[0]!.license, '自社');
  assert.deepEqual(computeFormulas(ok.tables[0]!.fields, { unit: 'm', value: 2 }, '2026-12-10', ok.data), { meters: 2 });

  const noLicense = readDeclarations(new Map([
    ['data/units.csv', UNITS['data/units.csv']!], ['data/units.json', JSON.stringify({ name: '単位', source: 'どこか' })],
    ['tables/lengths.json', JSON.stringify({ name: '長さ', scope: 'shared', fields })],
  ]), 'skill.units');
  assert.ok(noLicense.problems.some((p) => /license（権利）/.test(p)));
  const noMeta = readDeclarations(new Map([['data/units.csv', UNITS['data/units.csv']!]]), 'skill.units');
  assert.ok(noMeta.problems.some((p) => /出どころと権利/.test(p)));
});

test('基準のデータ: SKILL.md の拡張機能に入れても、組み立てた形に残る', () => {
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const enc = (x: string) => new TextEncoder().encode(x);
  const files = new Map<string, Uint8Array>([
    ['SKILL.md', enc(['---', 'name: units', 'description: 長さの換算', '---', '', '# 長さ', '', '長さを記録する。', ''].join('\n'))],
    ...Object.entries(UNITS).map(([k, v]) => [k, enc(v)] as [string, Uint8Array]),
    ['tables/lengths.json', enc(JSON.stringify({ name: '長さ', scope: 'shared', fields: [{ key: 'unit', name: '単位', type: 'choice', choices_from: { data: 'units', column: '単位' } }] }))],
  ]);
  const r = loadExtensionFiles(files, registry, {});
  assert.deepEqual(r.problems, []);
  assert.equal(r.pkg?.data?.[0]?.key, 'units');
  assert.deepEqual(r.pkg?.tables?.[0]?.fields[0]?.choices, ['cm', 'm', 'km']);
});

test('計算の項目: 見本が合わなければ入れない。回り込み・無い項目・入れる値の書き方も入れない', () => {
  const read = (fields: unknown[]) => readDeclarations(new Map([['tables/items.json', JSON.stringify({ name: '品物', scope: 'shared', fields })]]), 'skill.items').problems;
  const base = [{ key: 'price', name: '単価', type: 'number' }, { key: 'qty', name: '数', type: 'number' }];
  assert.deepEqual(read([...base, { key: 'total', name: '金額', type: 'formula', formula: 'price * qty', examples: [{ values: { price: 100, qty: 3 }, expect: 300 }] }]), []);
  assert.ok(read([...base, { key: 'total', name: '金額', type: 'formula', formula: 'price * qty', examples: [{ values: { price: 100, qty: 3 }, expect: 301 }] }])
    .some((p) => /答えが合いません/.test(p)));
  assert.ok(read([...base, { key: 'a', name: 'A', type: 'formula', formula: 'b + 1' }, { key: 'b', name: 'B', type: 'formula', formula: 'a + 1' }])
    .some((p) => /回り込んで/.test(p)));
  assert.ok(read([...base, { key: 't', name: 'T', type: 'formula', formula: 'price * amount' }]).some((p) => /amount は表にありません/.test(p)));
  assert.ok(read([...base, { key: 't', name: 'T', type: 'formula', formula: 'price', required: true }]).some((p) => /required・unique/.test(p)));
  assert.ok(read([...base, { key: 't', name: 'T', type: 'formula', formula: 'lookup("none", "a", price, "b")' }]).some((p) => /基準のデータ「none」がありません/.test(p)));
  // ほかの計算の項目を使える。today を使う見本は today を書く
  assert.deepEqual(read([
    { key: 'due', name: '返す予定日', type: 'date' },
    { key: 'left', name: '残り日数', type: 'formula', formula: 'days(today(), due)', unit: '日', examples: [{ values: { due: '2026-12-13' }, today: '2026-12-10', expect: 3 }] },
    { key: 'late', name: '遅れ', type: 'formula', result: 'bool', formula: 'left < 0', examples: [{ values: { due: '2026-12-01' }, today: '2026-12-10', expect: true }] },
  ]), []);
  // 決まりは計算の項目を使えない
  const rule = readDeclarations(new Map([
    ['tables/items.json', JSON.stringify({ name: '品物', scope: 'shared', fields: [...base, { key: 'total', name: '金額', type: 'formula', formula: 'price * qty' }] })],
    ['rules/big.json', JSON.stringify({ name: '大きい', table: '品物', when: { kind: 'changed', field: '金額' }, do: [{ type: 'notify', to: ['creator'], text: '大きい' }] })],
  ]), 'skill.items');
  assert.ok(rule.problems.some((p) => p.startsWith('rules/big.json')), JSON.stringify(rule.problems));
});

const users: User[] = [
  { id: 'u-tanaka', tenantId: 't1', email: 'tanaka@a.example', displayName: '田中 花子', roles: ['member'], status: 'active' } as User,
  { id: 'u-sato', tenantId: 't1', email: 'sato@a.example', displayName: '佐藤 次郎', roles: ['member'], status: 'active' } as User,
];

function tableSetup() {
  const fields = [
    { key: 'name', name: '名前', type: 'text', required: true, search: true },
    { key: 'owner', name: '担当', type: 'person' },
    { key: 'status', name: '状態', type: 'choice', choices: ['受付', '対応中', '完了'], default: '受付' },
    { key: 'due', name: '期限', type: 'date' },
    { key: 'visited', name: '来た日時', type: 'datetime' },
    { key: 'price', name: '金額', type: 'number' },
    { key: 'left', name: '残り日数', type: 'formula', formula: 'days(today(), due)', unit: '日' },
  ];
  const r = readDeclarations(new Map([['tables/cases.json', JSON.stringify({ name: '案件', scope: 'shared', fields })]]), 'skill.cases');
  assert.deepEqual(r.problems, []);
  const service = new ExtTableService({
    store: new MemoryExtRecordStore(),
    repo: { listUsers: async () => users, getFile: async () => null, createNotification: async () => undefined, appendAudit: async () => undefined } as never,
  });
  const ref: TableRef = { extensionId: 'skill.cases', extensionName: '案件', table: r.tables[0]!, tables: r.tables };
  return { service, ref, tables: r.tables };
}

const who = { userId: 'u-sato', admin: false };

test('計算の項目: 入れられず、読むたびに計算して返す', async () => {
  const { service, ref } = tableSetup();
  const bad = await service.create('t1', who, ref, { name: 'A', left: 3 });
  assert.equal(bad.ok, false);
  assert.match((bad as { problems: string[] }).problems.join(), /計算の項目には入れられません/);
  const now = new Date('2026-12-10T01:00:00Z');
  const made = await service.create('t1', who, ref, { name: 'A', due: '2026-12-15' }, now);
  assert.ok(made.ok);
  assert.equal('left' in made.record.data, false, '保存しない');
  const [v] = await service.views('t1', who, ref, [made.record], now);
  assert.equal(v!.values['left'], 5);
  const found = await service.search('t1', who, ref, { filters: { left: 5 } });
  assert.match(found.problems.join(), /計算の項目「残り日数」では絞り込めません/);
});

test('まとめる: 件数・合計・人の名前・日時は日本時間の日・上限を超えたら「そのほか」', async () => {
  const { service, ref } = tableSetup();
  const add = (v: Record<string, unknown>) => service.create('t1', who, ref, v);
  await add({ name: 'A', status: '受付', owner: '田中', price: 100, visited: '2026-12-09T15:30:00Z' });
  await add({ name: 'B', status: '対応中', owner: '田中', price: 250, visited: '2026-12-10T02:00:00Z' });
  await add({ name: 'C', status: '対応中', price: 50, visited: '2026-12-09T14:59:00Z' });
  const byStatus = await service.group('t1', who, ref, { group: '状態', sum: '金額' });
  assert.deepEqual(byStatus.groups, [{ value: '対応中', count: 2, sum: 300 }, { value: '受付', count: 1, sum: 100 }]);
  assert.equal(byStatus.total, 3);
  const byOwner = await service.group('t1', who, ref, { group: 'owner' });
  assert.deepEqual(byOwner.groups.map((g) => [g.value === null ? null : byOwner.labels[g.value as string], g.count]), [['田中 花子', 2], [null, 1]]);
  const byDay = await service.group('t1', who, ref, { group: 'visited', by: 'day' });
  assert.deepEqual(Object.fromEntries(byDay.groups.map((g) => [g.value, g.count])), { '2026-12-10': 2, '2026-12-09': 1 }, '日本時間の日付');
  const filtered = await service.group('t1', who, ref, { group: 'status', filters: { visited: { from: '2026-12-10', to: '2026-12-10' } } });
  assert.equal(filtered.total, 2, '日時の項目を日付で絞ると、日本時間のその日');
  assert.match((await service.group('t1', who, ref, { group: 'left' })).problems.join(), /まとめられません/);
  for (let i = 0; i < 55; i++) await add({ name: `N${i}`, owner: null, status: '完了', due: `2027-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, '0')}` });
  const many = await service.group('t1', who, ref, { group: 'due', by: 'day' });
  assert.equal(many.groups.length, 50);
  assert.ok(many.rest && many.rest.count > 0);
});

test('秘書の道具: group_by でまとめて数え、計算の項目は入れる引数にしない', async () => {
  const { service, ref, tables } = tableSetup();
  const tools = tableTools('skill.cases', '案件', tables);
  const get = (op: 'search' | 'create') => tools.find((t) => t.name === tableToolName('skill.cases', 'cases', op))!;
  assert.equal('left' in (get('create').args.properties ?? {}), false);
  const ctx = { tenantId: 't1', userId: 'u-sato', extensionTables: { service, actor: async () => who } } as unknown as ToolContext;
  await service.create('t1', who, ref, { name: 'A', status: '受付' });
  await service.create('t1', who, ref, { name: 'B', status: '完了' });
  await service.create('t1', who, ref, { name: 'C', status: '完了' });
  const res = await get('search').invoke({ group_by: '状態' }, ctx) as { groups: { value: string; count: number }[]; total: number };
  assert.deepEqual(res.groups, [{ value: '完了', count: 2 }, { value: '受付', count: 1 }]);
  assert.equal(res.total, 3);
});

test('画面の部品: 宣言が無ければ日付・状態から決め、宣言で変える・出さない', () => {
  const { tables } = tableSetup();
  const t = tables[0]!;
  assert.deepEqual(viewsFor(t), { calendar: { date: 'due' }, board: { field: 'status' }, chart: { group: 'status', by: 'month', kind: 'bar' }, map: null });
  const kindFirst = { ...t, fields: [{ key: 'kind', name: '種類', type: 'choice' as const, choices: ['画面', '電池'] }, ...t.fields] };
  assert.equal(viewsFor(kindFirst).board?.field, 'status', '既定値のある選択肢（状態）を先に選ぶ');
  assert.deepEqual(viewsFor(t, { key: 'x', table: 'cases', calendar: { date: 'visited' }, board: false, chart: { group: 'visited', sum: 'price', by: 'day' } }),
    { calendar: { date: 'visited' }, board: null, chart: { group: 'visited', sum: 'price', by: 'day', kind: 'line' }, map: null });
  const read = (screen: unknown) => readDeclarations(new Map([
    ['tables/cases.json', JSON.stringify({ name: '案件', scope: 'shared', fields: t.fields })], ['screens/cases.json', JSON.stringify({ table: 'cases', ...(screen as object) })],
  ]), 'skill.cases').problems;
  assert.deepEqual(read({ calendar: { date: 'due', end: 'visited' }, board: { field: 'status' } }), []);
  assert.ok(read({ calendar: { date: 'name' } }).some((p) => /calendar\.date/.test(p)));
  assert.ok(read({ board: { field: 'owner' } }).some((p) => /board\.field/.test(p)));
  assert.ok(read({ chart: { group: 'status', sum: 'name' } }).some((p) => /chart\.sum/.test(p)));
  assert.ok(read({ list: { sort: { field: 'left' } } }).some((p) => /計算の項目は使えません/.test(p)));
});

test('AI が作る計算の項目には見本が要る（無ければ直させる）', async () => {
  const withFormula = (examples?: unknown[]) => ({
    ...DRAFT,
    tables: [DRAFT.tables[0], {
      ...DRAFT.tables[1],
      fields: [...DRAFT.tables[1]!.fields, { key: 'left', name: '残り日数', type: 'formula', formula: 'days(today(), due)', unit: '日', ...(examples ? { examples } : {}) }],
    }],
  });
  assert.equal(formulaExampleProblems(withFormula().tables as never).length, 1);
  const s = setup();
  const llm = fakeLlm([JSON.stringify(withFormula()), JSON.stringify(withFormula([{ values: { due: '2026-12-13' }, today: '2026-12-10', expect: 3 }]))]);
  const made = await s.builder.build('t1', { userId: 'u-admin', admin: true }, '機材の貸し出しと残り日数', llm);
  assert.ok(made.ok, JSON.stringify(made));
  assert.equal(llm.calls, 2, '見本が無い 1 回目は直させる');
  const bad = setup();
  const wrong = await bad.builder.build('t1', { userId: 'u-admin', admin: true }, '残り日数', fakeLlm(Array(4).fill(JSON.stringify(withFormula([{ values: { due: '2026-12-13' }, today: '2026-12-10', expect: 4 }])))));
  assert.equal(wrong.ok, false, '見本が合わなければ入れない');
});
