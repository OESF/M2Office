/**
 * @file 宣言で作る拡張機能の決まりとスマホのページの単体テスト。
 *
 * 決まりの宣言の確かめ（名前を鍵に直す・合わない宣言の理由）、条件ときっかけ、決まりを動かす仕組み
 * （変わったときの知らせ・値を変える・二度動かさない・決まりが変えた値でほかの決まりを動かさない・知らせは見られる人と使える人だけ・
 * 日付の決まり・時刻の決まりのまとめ・合う記録が無ければ何もしない・業務を始める）、スマホのページ（宣言の確かめ・読む・ボタン）を確かめる。
 *
 * @see 仕様書 第50.5.1節・第50.6節、ADR-0154 の追記
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentDefinition, User } from '@m2office/shared';
import {
  BUILTIN_TOOLS, ToolRegistry, ExtRuleRunner, ExtTableService, MemoryExtRecordStore, MemoryRuleFiringStore, changeTriggers, loadExtensionFiles, matchesConditions,
  mobileFor, readDeclarations, readRules, runMobileAction, scanRecords, type RuleDeclaration, type TableRef,
} from '../src/index.js';

const json = (v: unknown) => JSON.stringify(v);
const EXT = 'skill.equipment-lending';

const EQUIPMENT = {
  name: '機材', scope: 'shared',
  fields: [
    { key: 'name', name: '機材の名前', type: 'text', required: true, search: true },
    { key: 'label', name: 'ラベル', type: 'barcode', unique: true },
    { key: 'state', name: '機材の状態', type: 'choice', choices: ['使える', '修理中'], default: '使える' },
  ],
};
const LOANS = {
  name: '貸し出し', scope: 'people', title: 'item',
  fields: [
    { key: 'item', name: '機材', type: 'ref', table: 'equipment', required: true },
    { key: 'borrower', name: '借りた人', type: 'person', required: true },
    { key: 'lent_on', name: '貸した日', type: 'date', default: 'today' },
    { key: 'due', name: '返す予定日', type: 'date' },
    { key: 'returned_on', name: '返した日', type: 'date' },
    { key: 'status', name: '状態', type: 'choice', choices: ['貸し出し中', '返却済み'], default: '貸し出し中' },
  ],
};

const users: User[] = [
  { id: 'u-admin', tenantId: 't1', email: 'admin@a.example', displayName: '管理 太郎', roles: ['admin'], status: 'active' } as User,
  { id: 'u-tanaka', tenantId: 't1', email: 'tanaka@a.example', displayName: '田中 花子', roles: ['member'], status: 'active' } as User,
  { id: 'u-sato', tenantId: 't1', email: 'sato@a.example', displayName: '佐藤 次郎', roles: ['member'], status: 'active' } as User,
];

function tablesOf() {
  return readDeclarations(new Map([['tables/equipment.json', json(EQUIPMENT)], ['tables/loans.json', json(LOANS)]]), EXT).tables;
}

function rulesOf(files: Record<string, unknown>) {
  return readRules(new Map(Object.entries(files).map(([k, v]) => [k, json(v)])), tablesOf());
}

/** 決まりを動かす仕組みと、メモリの置き場。`access` で利用範囲（拡張機能の ID → 使える人）を決める。 */
function setup(ruleFiles: Record<string, unknown>, opts: { access?: string[]; started?: unknown[]; off?: string[] } = {}) {
  const store = new MemoryExtRecordStore();
  const notes: { userId: string; title: string; body: string; kind: string }[] = [];
  const audits: { action: string; detail?: unknown }[] = [];
  const repo = {
    listUsers: async () => users,
    listGroups: async () => [{ id: 'g1', tenantId: 't1', name: '総務', description: '', memberIds: ['u-sato'] }],
    getTenantSettings: async () => ({ access: { scopes: opts.access ? { [EXT]: { users: opts.access, groups: [] } } : {} } }),
    getFile: async () => null,
    getUserSettings: async (_t: string, uid: string) => ({ notifications: { kinds: { extension: !(opts.off ?? []).includes(uid) } } }),
    createNotification: async (n: { userId: string; title: string; body: string; kind: string }) => { notes.push(n); },
    appendAudit: async (e: { action: string; detail?: unknown }) => { audits.push(e); },
    listPrivateExtensions: async () => [{ extensionId: EXT, importedBy: 'u-admin' }],
  };
  const service = new ExtTableService({ store, repo: repo as never });
  const tables = tablesOf();
  const r = rulesOf(ruleFiles);
  assert.deepEqual(r.problems, []);
  const rules = r.rules;
  const agent = { id: `${EXT}:equipment-lending`, name: '機材の貸し出し', inputs: { type: 'object', properties: { request: { type: 'string' } } } } as unknown as AgentDefinition;
  const pkg = { manifest: { id: EXT, name: '機材の貸し出し' }, agents: [agent], tables, rules };
  const hub = { forTenant: async () => ({ entries: [{ pkg, origin: 'private', installed: { installedBy: 'u-admin' }, active: true, needsReconsent: false }] }) };
  const firings = new MemoryRuleFiringStore();
  const started = opts.started ?? [];
  const runner = new ExtRuleRunner({
    service, firings, hub: hub as never, repo: repo as never,
    start: async (p) => { started.push(p); return 'run-1'; },
  }).attach();
  const ref = (key: string): TableRef => ({ extensionId: EXT, extensionName: '機材の貸し出し', table: tables.find((t) => t.key === key)!, tables, rules });
  return { store, service, runner, firings, notes, audits, ref, started, rules };
}

const member = (userId: string) => ({ userId, admin: false });

test('決まりの宣言: 表と項目を名前で書いても鍵に直す（時刻を省けば 9 時に動く）', () => {
  const r = rulesOf({
    'rules/due-soon.json': {
      name: '返す予定日の前の知らせ', table: '貸し出し',
      when: { kind: 'date', field: '返す予定日', days: -3 },
      if: [{ field: '状態', op: 'eq', value: '貸し出し中' }],
      do: [{ type: 'notify', to: ['field:借りた人', 'creator'], text: '{機材} を {返す予定日} までに返してください' }],
    },
  });
  assert.deepEqual(r.problems, []);
  const rule = r.rules[0]!;
  assert.equal(rule.key, 'due-soon');
  assert.equal(rule.table, 'loans');
  assert.deepEqual(rule.when, { kind: 'date', field: 'due', days: -3 });
  assert.deepEqual(rule.if, [{ field: 'status', op: 'eq', value: '貸し出し中' }]);
  assert.deepEqual((rule.do[0] as { to: string[] }).to, ['field:borrower', 'creator']);
});

test('日数で比べる条件: 今日から n 日後・前と、今日から n 日以内（第50.19.11節、Q-493）', () => {
  const r = rulesOf({
    'rules/soon.json': { name: '期限が近い', table: '貸し出し', when: { kind: 'schedule', every: 'weekly', weekday: 1 }, if: [{ field: '返す予定日', op: 'within', days: 30 }], do: [{ type: 'notify', to: ['creator'] }] },
    'rules/old.json': { name: '古い', table: '貸し出し', when: { kind: 'schedule', every: 'daily' }, if: [{ field: '貸した日', op: 'before', value: '$today-180' }], do: [{ type: 'notify', to: ['creator'] }] },
  });
  assert.deepEqual(r.problems, []);
  const soon = r.rules.find((x) => x.key === 'soon')!.if!;
  const old = r.rules.find((x) => x.key === 'old')!.if!;
  assert.deepEqual(soon, [{ field: 'due', op: 'within', days: 30 }]);
  assert.deepEqual(old, [{ field: 'lent_on', op: 'before', value: '$today-180' }]);
  const t = tablesOf().find((x) => x.key === 'loans')!;
  const today = '2026-12-15';
  // 今日から 30 日以内（両端を含む）
  assert.ok(matchesConditions(t, soon, { due: '2026-12-15' }, today), '今日');
  assert.ok(matchesConditions(t, soon, { due: '2027-01-14' }, today), '30 日後');
  assert.ok(!matchesConditions(t, soon, { due: '2027-01-15' }, today), '31 日後');
  assert.ok(!matchesConditions(t, soon, { due: '2026-12-14' }, today), '昨日');
  assert.ok(!matchesConditions(t, soon, { due: null }, today), '空');
  // 負の日数は n 日前から今日まで
  const past = [{ field: 'lent_on', op: 'within' as const, days: -7 }];
  assert.ok(matchesConditions(t, past, { lent_on: '2026-12-08' }, today));
  assert.ok(!matchesConditions(t, past, { lent_on: '2026-12-07' }, today));
  assert.ok(!matchesConditions(t, past, { lent_on: '2026-12-16' }, today));
  // 今日から n 日前・後と比べる（両端を含まない）。月と年をまたぐ
  assert.ok(matchesConditions(t, old, { lent_on: '2026-06-17' }, today), '181 日前');
  assert.ok(!matchesConditions(t, old, { lent_on: '2026-06-18' }, today), 'ちょうど 180 日前');
  assert.ok(matchesConditions(t, [{ field: 'due', op: 'after', value: '$today+30' }], { due: '2027-01-15' }, today));
  assert.ok(!matchesConditions(t, [{ field: 'due', op: 'after', value: '$today+30' }], { due: '2027-01-14' }, today));

  const bad = rulesOf({
    'rules/a.json': { name: 'A', table: '貸し出し', when: { kind: 'created' }, if: [{ field: '返す予定日', op: 'within', days: 0 }], do: [{ type: 'notify', to: ['creator'] }] },
    'rules/b.json': { name: 'B', table: '貸し出し', when: { kind: 'created' }, if: [{ field: '返す予定日', op: 'within', days: 400 }], do: [{ type: 'notify', to: ['creator'] }] },
    'rules/c.json': { name: 'C', table: '貸し出し', when: { kind: 'created' }, if: [{ field: '状態', op: 'within', days: 3 }], do: [{ type: 'notify', to: ['creator'] }] },
    'rules/d.json': { name: 'D', table: '貸し出し', when: { kind: 'created' }, if: [{ field: '返す予定日', op: 'before', value: '$today+400' }], do: [{ type: 'notify', to: ['creator'] }] },
    'rules/e.json': { name: 'E', table: '貸し出し', when: { kind: 'created' }, if: [{ field: '返す予定日', op: 'before', value: '$tomorrow' }], do: [{ type: 'notify', to: ['creator'] }] },
  });
  const all = bad.problems.join('\n');
  assert.match(all, /rules\/a\.json: .*within の days は 0 でない整数/);
  assert.match(all, /rules\/b\.json: .*within の days/);
  assert.match(all, /rules\/c\.json: .*within は日付・日時の項目に使います/);
  assert.match(all, /rules\/d\.json: .*\$today\+n/);
  assert.match(all, /rules\/e\.json: .*value/);
  assert.equal(bad.rules.length, 0);
});

test('決まりの宣言: 合わない宣言は理由を返す（無い項目・日数の上限・人の項目に値・することが無い・ファイルの名前）', () => {
  const r = rulesOf({
    'rules/a.json': { name: 'A', table: '貸し出し', when: { kind: 'date', field: '色', days: 1 }, do: [{ type: 'notify', to: ['creator'] }] },
    'rules/b.json': { name: 'B', table: '貸し出し', when: { kind: 'date', field: '返す予定日', days: 400 }, do: [{ type: 'notify', to: ['creator'] }] },
    'rules/c.json': { name: 'C', table: '貸し出し', when: { kind: 'created' }, do: [{ type: 'set', values: { 借りた人: 'u-tanaka' } }] },
    'rules/d.json': { name: 'D', table: '貸し出し', when: { kind: 'created' }, do: [] },
    'rules/Bad.json': { name: 'E', table: '貸し出し', when: { kind: 'created' }, do: [{ type: 'notify', to: ['creator'] }] },
  });
  const all = r.problems.join('\n');
  assert.match(all, /rules\/a\.json: .*色/);
  assert.match(all, /rules\/b\.json: .*60/);
  assert.match(all, /rules\/c\.json: .*借りた人/);
  assert.match(all, /rules\/d\.json: /);
  assert.match(all, /rules\/Bad\.json: ファイルの名前/);
  assert.equal(r.rules.length, 0);
});

test('条件ときっかけ: 等しい・空・日付の前後、変わったときと決めた値になったとき', () => {
  const t = tablesOf().find((x) => x.key === 'loans')!;
  assert.ok(matchesConditions(t, [{ field: 'status', op: 'eq', value: '貸し出し中' }], { status: '貸し出し中' }, '2026-12-10'));
  assert.ok(!matchesConditions(t, [{ field: 'status', op: 'ne', value: '貸し出し中' }], { status: '貸し出し中' }, '2026-12-10'));
  assert.ok(matchesConditions(t, [{ field: 'returned_on', op: 'empty' }], { returned_on: null }, '2026-12-10'));
  assert.ok(matchesConditions(t, [{ field: 'due', op: 'before', value: '$today' }], { due: '2026-12-09' }, '2026-12-10'), '期限を過ぎた');
  assert.ok(!matchesConditions(t, [{ field: 'due', op: 'before', value: '$today' }], { due: '2026-12-10' }, '2026-12-10'));
  assert.ok(changeTriggers({ kind: 'created' }, null, { status: '貸し出し中' }));
  assert.ok(!changeTriggers({ kind: 'created' }, { status: '貸し出し中' }, { status: '返却済み' }));
  assert.ok(changeTriggers({ kind: 'changed', field: 'status', to: '返却済み' }, { status: '貸し出し中' }, { status: '返却済み' }));
  assert.ok(!changeTriggers({ kind: 'changed', field: 'status', to: '返却済み' }, { status: '返却済み' }, { status: '返却済み' }), '変わっていなければ動かない');
  assert.ok(!changeTriggers({ kind: 'changed', field: 'status' }, null, { status: '貸し出し中' }), '足したときは「変わった」に入れない');
});

test('変わったときの決まり: 返却済みになったら返した日を今日にし、貸した人に知らせる。決まりが変えた値でほかの決まりは動かない', async () => {
  const { service, ref, notes, audits, firings } = setup({
    'rules/returned.json': {
      name: '返したとき', table: '貸し出し', when: { kind: 'changed', field: '状態', to: '返却済み' },
      do: [{ type: 'set', values: { 返した日: '$today' } }, { type: 'notify', to: ['creator'], text: '{機材} が返されました' }],
    },
    'rules/any-change.json': {
      name: '返した日が入ったとき', table: '貸し出し', when: { kind: 'changed', field: '返した日' },
      do: [{ type: 'notify', to: ['creator'] }],
    },
  });
  const e = await service.create('t1', member('u-sato'), ref('equipment'), { 機材の名前: 'プロジェクター', ラベル: 'EQ-001' });
  assert.ok(e.ok);
  const loan = await service.create('t1', member('u-sato'), ref('loans'), { 機材: 'プロジェクター', 借りた人: '田中さん' });
  assert.ok(loan.ok);
  assert.equal(notes.length, 0, '足しただけでは動かない');
  const now = new Date('2026-12-10T03:00:00Z');
  const upd = await service.update('t1', member('u-tanaka'), ref('loans'), loan.record.id, { 状態: '返却済み' }, now);
  assert.ok(upd.ok);
  const after = await service.get('t1', member('u-sato'), ref('loans'), loan.record.id);
  assert.equal(after!.record.values['returned_on'], '2026-12-10');
  assert.equal(notes.length, 1, '返した日の決まりは、決まりが変えた値では動かない');
  assert.equal(notes[0]!.userId, 'u-sato');
  assert.equal(notes[0]!.kind, 'extension');
  assert.match(notes[0]!.body, /プロジェクター が返されました/);
  assert.match(notes[0]!.body, new RegExp(`\\(/x/${EXT}/loans/${loan.record.id}\\)`), '記録へのリンクを添える');
  assert.ok(audits.some((a) => a.action === 'extension.rule.fire'));
  assert.equal(firings.rows.find((x) => x.ruleKey === 'returned')?.result, 'ok');
  // 変えた記録には「決まり」と残る
  const history = await service.history('t1', member('u-sato'), ref('loans'), loan.record.id);
  assert.ok(history.some((h) => h.by === 'rule:返したとき'));
});

test('知らせは、拡張機能を使える人で記録を見られる人にだけ送る。知らせを切った人には送らない', async () => {
  const { service, ref, notes } = setup({
    'rules/created.json': { name: '貸したとき', table: '貸し出し', when: { kind: 'created' }, do: [{ type: 'notify', to: ['everyone'] }] },
  }, { access: ['u-admin', 'u-sato', 'u-tanaka'] });
  await service.create('t1', member('u-sato'), ref('equipment'), { 機材の名前: 'カメラ', ラベル: 'EQ-002' });
  const loan = await service.create('t1', member('u-sato'), ref('loans'), { 機材: 'カメラ', 借りた人: '田中さん' });
  assert.ok(loan.ok);
  // 貸し出しは「作った人と人の項目の人」だけが見られる。管理者は見られる
  assert.deepEqual(notes.map((n) => n.userId).sort(), ['u-admin', 'u-sato', 'u-tanaka']);

  const limited = setup({
    'rules/created.json': { name: '貸したとき', table: '貸し出し', when: { kind: 'created' }, do: [{ type: 'notify', to: ['everyone'] }] },
  }, { access: ['u-admin', 'u-sato'] });
  await limited.service.create('t1', member('u-sato'), limited.ref('equipment'), { 機材の名前: 'カメラ', ラベル: 'EQ-002' });
  await limited.service.create('t1', member('u-sato'), limited.ref('loans'), { 機材: 'カメラ', 借りた人: '田中さん' });
  assert.deepEqual(limited.notes.map((n) => n.userId).sort(), ['u-admin', 'u-sato'], '利用範囲の外の田中さんには送らない');

  const off = setup({
    'rules/created.json': { name: '貸したとき', table: '貸し出し', when: { kind: 'created' }, do: [{ type: 'notify', to: ['everyone'] }] },
  }, { off: ['u-admin'] });
  await off.service.create('t1', member('u-sato'), off.ref('equipment'), { 機材の名前: 'カメラ', ラベル: 'EQ-002' });
  await off.service.create('t1', member('u-sato'), off.ref('loans'), { 機材: 'カメラ', 借りた人: '田中さん' });
  assert.deepEqual(off.notes.map((n) => n.userId).sort(), ['u-sato', 'u-tanaka'], '「拡張機能」の知らせを切った人には送らない');
});

test('日付の決まり: 3 日前の 9 時を過ぎたら 1 度だけ知らせ、条件に合わない記録と前の日のものは動かさない', async () => {
  const { service, ref, runner, notes } = setup({
    'rules/due-soon.json': {
      name: '返す予定日の前の知らせ', table: '貸し出し', when: { kind: 'date', field: '返す予定日', days: -3 },
      if: [{ field: '状態', op: 'eq', value: '貸し出し中' }],
      do: [{ type: 'notify', to: ['field:借りた人'], text: '{機材} を {返す予定日} までに返してください' }],
    },
  });
  await service.create('t1', member('u-sato'), ref('equipment'), { 機材の名前: 'プロジェクター', ラベル: 'EQ-001' });
  await service.create('t1', member('u-sato'), ref('loans'), { 機材: 'プロジェクター', 借りた人: '田中さん', 返す予定日: '2026-12-13' });
  await service.create('t1', member('u-sato'), ref('loans'), { 機材: 'プロジェクター', 借りた人: '佐藤さん', 返す予定日: '2026-12-13', 状態: '返却済み' });
  await service.create('t1', member('u-sato'), ref('loans'), { 機材: 'プロジェクター', 借りた人: '佐藤さん', 返す予定日: '2026-12-12' });
  assert.equal(await runner.sweep('t1', new Date('2026-12-09T23:59:00Z')), 0, '9 時より前は動かさない');
  assert.equal(await runner.sweep('t1', new Date('2026-12-10T00:01:00Z')), 1);
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.userId, 'u-tanaka');
  assert.match(notes[0]!.body, /プロジェクター を 2026\/12\/13 までに返してください|プロジェクター を 2026-12-13 までに返してください/);
  assert.equal(await runner.sweep('t1', new Date('2026-12-10T05:00:00Z')), 0, '同じ日にもう一度は動かさない');
  assert.equal(await runner.sweep('t1', new Date('2026-12-11T05:00:00Z')), 0, '次の日は別の記録の日');
});

test('時刻の決まり: 毎週月曜の 9 時に、貸し出し中のものをまとめて 1 通で知らせる。合う記録が無ければ何もしない', async () => {
  const { service, ref, runner, notes, firings } = setup({
    'rules/weekly.json': {
      name: '貸し出し中の一覧', table: '貸し出し', when: { kind: 'schedule', every: 'weekly', weekday: 1 },
      if: [{ field: '状態', op: 'eq', value: '貸し出し中' }],
      do: [{ type: 'notify', to: ['group:総務'] }],
    },
  });
  // 2026-12-14 は月曜。まだ記録が無い
  assert.equal(await runner.sweep('t1', new Date('2026-12-14T00:30:00Z')), 0);
  assert.equal(notes.length, 0);
  assert.equal(firings.rows.find((r) => r.ruleKey === 'weekly')?.result, 'skipped');

  await service.create('t1', member('u-sato'), ref('equipment'), { 機材の名前: 'プロジェクター', ラベル: 'EQ-001' });
  await service.create('t1', member('u-sato'), ref('loans'), { 機材: 'プロジェクター', 借りた人: '田中さん' });
  await service.create('t1', member('u-sato'), ref('loans'), { 機材: 'プロジェクター', 借りた人: '佐藤さん' });
  assert.equal(await runner.sweep('t1', new Date('2026-12-15T00:30:00Z')), 0, '火曜は動かない');
  assert.equal(await runner.sweep('t1', new Date('2026-12-21T00:30:00Z')), 1);
  assert.equal(notes.length, 1, '総務の佐藤さんに 1 通');
  assert.equal(notes[0]!.userId, 'u-sato');
  assert.match(notes[0]!.body, /貸し出し中の一覧（2 件）/);
});

test('業務を始める決まり: 記録を書いた人で始め、記録はデータとして渡す', async () => {
  const started: { requestedBy: string; input: Record<string, string> }[] = [];
  const { service, ref } = setup({
    'rules/start.json': { name: '貸したら確かめる', table: '貸し出し', when: { kind: 'created' }, do: [{ type: 'start', agent: 'equipment-lending' }] },
  }, { started });
  await service.create('t1', member('u-sato'), ref('equipment'), { 機材の名前: 'プロジェクター', ラベル: 'EQ-001' });
  await service.create('t1', member('u-tanaka'), ref('loans'), { 機材: 'プロジェクター', 借りた人: '田中さん' });
  assert.equal(started.length, 1);
  assert.equal(started[0]!.requestedBy, 'u-tanaka');
  assert.match(started[0]!.input['request']!, /データです/);
  assert.match(started[0]!.input['request']!, /プロジェクター/);
});

test('拡張機能の読み込み: 決まりの業務が拡張機能に無ければ通さない', () => {
  const skill = ['---', 'name: equipment-lending', 'description: 機材の貸し出し', 'metadata:', `  m2office-id: ${EXT}`, '  version: 1.0.0', '---', '# 機材の貸し出し', '', '表を使う。'].join('\n');
  const enc = (s: string) => new TextEncoder().encode(s);
  const files = new Map<string, Uint8Array>([
    ['SKILL.md', enc(skill)], ['tables/equipment.json', enc(json(EQUIPMENT))], ['tables/loans.json', enc(json(LOANS))],
    ['rules/start.json', enc(json({ name: '始める', table: '貸し出し', when: { kind: 'created' }, do: [{ type: 'start', agent: 'nobody' }] }))],
  ]);
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const r = loadExtensionFiles(files, registry);
  assert.ok(r.problems.some((p) => /nobody/.test(p)), r.problems.join('\n'));
});

test('スマホのページ: バーコードの項目があれば宣言が無くても作り、貸す・返すのボタンで記録を足す・直す', async () => {
  const tables = tablesOf();
  const mobileRaw = {
    fields: ['機材の名前', '機材の状態'],
    actions: [
      { name: '貸す', kind: 'create', table: '貸し出し', values: { 借りた人: '$me', 貸した日: '$today', 状態: '貸し出し中' } },
      { name: '返す', kind: 'update-related', table: '貸し出し', values: { 状態: '返却済み', 返した日: '$today' }, where: [{ field: '状態', op: 'eq', value: '貸し出し中' }] },
      { name: '修理に出す', kind: 'update', values: { 機材の状態: '修理中' }, if: [{ field: '機材の状態', op: 'eq', value: '使える' }] },
    ],
  };
  const d = readDeclarations(new Map([
    ['tables/equipment.json', json(EQUIPMENT)], ['tables/loans.json', json(LOANS)],
    ['screens/equipment.json', json({ table: 'equipment', mobile: mobileRaw })],
  ]), EXT);
  assert.deepEqual(d.problems, []);
  const screen = d.screens.find((s) => s.table === 'equipment');
  const view = mobileFor(tables[0]!, screen, tables, ['name']);
  assert.deepEqual(view?.barcode, ['label']);
  assert.deepEqual(view?.fields, ['name', 'state']);
  assert.equal(mobileFor(tables[1]!, undefined, tables, []), null, 'バーコードの無い表には作らない');
  assert.deepEqual(mobileFor(tables[0]!, undefined, tables, ['name'])?.related, [{ table: 'loans', field: 'item' }], '宣言が無ければ「貸し出しを足す」');

  const actions = screen!.mobile!.actions!;
  const { service, ref } = setup({});
  const e = await service.create('t1', member('u-sato'), ref('equipment'), { 機材の名前: 'プロジェクター', ラベル: 'EQ-001' });
  assert.ok(e.ok);
  const now = new Date('2026-12-10T03:00:00Z');
  let hits = await scanRecords(service, 't1', member('u-tanaka'), ref('equipment'), actions, ' EQ-001 ', now);
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0]!.actions.map((a) => a.name), ['貸す', '修理に出す'], '貸し出し中が無いので「返す」は出さない');
  assert.deepEqual(await scanRecords(service, 't1', member('u-tanaka'), ref('equipment'), actions, 'EQ-999', now), []);

  const lent = await runMobileAction(service, 't1', member('u-tanaka'), ref('equipment'), actions, e.record.id, 0, {}, now);
  assert.ok(lent.ok, JSON.stringify(lent));
  assert.equal(lent.table, 'loans');
  assert.equal(lent.record.data['item'], e.record.id);
  assert.equal(lent.record.data['borrower'], 'u-tanaka');
  assert.equal(lent.record.data['lent_on'], '2026-12-10');

  hits = await scanRecords(service, 't1', member('u-tanaka'), ref('equipment'), actions, 'EQ-001', now);
  assert.deepEqual(hits[0]!.actions.map((a) => a.name), ['貸す', '返す', '修理に出す']);
  assert.equal(hits[0]!.related[0]?.records.length, 1, '参照している貸し出しを添える');
  const back = await runMobileAction(service, 't1', member('u-tanaka'), ref('equipment'), actions, e.record.id, 1, {}, now);
  assert.ok(back.ok, JSON.stringify(back));
  assert.equal(back.record.data['status'], '返却済み');
  assert.equal(back.record.data['returned_on'], '2026-12-10');
  const again = await runMobileAction(service, 't1', member('u-tanaka'), ref('equipment'), actions, e.record.id, 1, {}, now);
  assert.ok(!again.ok, '貸し出し中が無ければ「返す」はできない');
  const bad = await runMobileAction(service, 't1', member('u-tanaka'), ref('equipment'), actions, e.record.id, 9, {}, now);
  assert.ok(!bad.ok);
});

test('スマホのページの宣言: 合わないボタンは理由を返す（名前の長さ・種類・相手の表・ボタンの数）', () => {
  const d = readDeclarations(new Map([
    ['tables/equipment.json', json(EQUIPMENT)], ['tables/loans.json', json(LOANS)],
    ['screens/equipment.json', json({
      table: 'equipment',
      mobile: {
        actions: [
          { name: 'とても長いボタンの名前をつけてみた', kind: 'update', values: { 機材の状態: '修理中' } },
          { name: '謎', kind: 'delete', values: {} },
          { name: '足す', kind: 'create', table: '無い表', values: {} },
        ],
      },
    })],
  ]), EXT);
  const all = d.problems.join('\n');
  assert.match(all, /12/);
  assert.match(all, /kind は/);
  assert.match(all, /無い表/);
  const many = readDeclarations(new Map([
    ['tables/equipment.json', json(EQUIPMENT)], ['tables/loans.json', json(LOANS)],
    ['screens/equipment.json', json({ table: 'equipment', mobile: { actions: Array.from({ length: 7 }, (_, i) => ({ name: `ボタン${i}`, kind: 'update', values: { 機材の状態: '使える' } })) } })],
  ]), EXT);
  assert.match(many.problems.join('\n'), /6 まで/);
});

/** 型の確かめだけ（決まりの形が書き出されていること）。 */
const _typed: RuleDeclaration | null = null;
void _typed;
