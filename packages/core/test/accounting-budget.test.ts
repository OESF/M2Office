/**
 * @file 会計の「予算」の単体テスト（仕様書 第58.31.5節）。下書き・言葉の直し・取り消し・版・実績との差・着地・年度の始めの知らせ。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BK_ACCOUNTS, bkShiftMonth, type BkBudgetEdit, type BkBudgetRow, type BkBudgetView } from '@m2office/shared';
import { applyEdit, budgetGaps, budgetRows, draftBase, editText, planEdits, sumsOf, type BudgetContext } from '../src/accounting/budget.js';
import { readEdit } from '../src/accounting/budget-service.js';
import { monthsBetween } from '../src/accounting/calc.js';
import { accountingBudgetDraft, accountingBudgetEdit, accountingBudgetUndo } from '../src/accounting/tools.js';
import { validateToolArgs, type Tool } from '../src/tools/registry.js';
import { ok, setup, who, type S } from './accounting-setup.js';

const acc = who('acc');
const months = monthsBetween('2026-04', '2027-03');
const ctx: BudgetContext = { accounts: DEFAULT_BK_ACCOUNTS, months, welfareRate: 0.15 };
const flat = (n: number) => Array<number>(12).fill(n);
const rows: BkBudgetRow[] = [
  { accountId: 'sales', unit: 'a', months: flat(600_000) }, { accountId: 'sales', unit: '', months: flat(400_000) }, { accountId: 'purchase', unit: 'a', months: flat(200_000) },
  { accountId: 'salary', unit: '', months: flat(300_000) }, { accountId: 'welfare', unit: '', months: flat(45_000) }, { accountId: 'rent', unit: 'a', months: flat(100_000) },
];
const edit = (over: Partial<BkBudgetEdit>): BkBudgetEdit => ({ target: 'sales', accountId: null, unit: null, change: 'more', by: 'percent', amount: 10, kind: 'monthly', from: months[0]!, to: months[11]!, follow: true, ...over });
const done = (e: Partial<BkBudgetEdit>, from = rows) => { const r = applyEdit(from, edit(e), ctx); assert.ok(!('error' in r), 'error' in r ? r.error : ''); return (r as { rows: BkBudgetRow[] }).rows; };
const at = (list: BkBudgetRow[], accountId: string, unit = '') => list.find((r) => r.accountId === accountId && r.unit === unit)?.months ?? flat(0);
const all = (list: BkBudgetRow[], accountId: string, k: number) => list.filter((r) => r.accountId === accountId).reduce((n, r) => n + r.months[k]!, 0);

test('下書きは前の年度の同じ月から作り、無い月は平均にする。1 か月だけ大きい費用は伝える', () => {
  const moves = monthsBetween('2025-04', '2026-03').flatMap((month, k) => [{ month, accountId: 'sales', unit: '', amount: 1_000_400 + k * 1000 }, { month, accountId: 'repair', unit: '', amount: k === 5 ? 900_000 : 10_000 }, { month, accountId: 'interest', unit: '', amount: 5_000 }]);
  const d = draftBase(moves, ctx, { start: '2025-04', closedTo: '2026-03' })!;
  assert.deepEqual(d.base.map((r) => r.accountId), ['sales', 'repair'], '利息は並べない');
  assert.deepEqual(d.base[0]!.months.slice(0, 2), [1_000_000, 1_001_000]);
  assert.match(d.notes.join(), /9 月に 900,000 円/);
  const short = draftBase(moves, ctx, { start: '2025-10', closedTo: '2026-03' })!;
  assert.equal(short.base[0]!.months[0], 1_009_000, '半年の平均');
  assert.match(short.notes.join(), /6 か月は、締めた 6 か月の平均/);
  assert.equal(draftBase([], ctx, { start: '2026-04', closedTo: '2026-03' }), null);
});

test('直しの計算: 割合・毎月・全体・決まった額。売上と一緒に動く費用と社会保険料もついて動く。もとの行は変えない', () => {
  const copy = JSON.stringify(rows);
  const up = done({});
  assert.deepEqual([at(up, 'sales', 'a')[0], at(up, 'sales')[0], at(up, 'purchase', 'a')[0], at(up, 'rent', 'a')[0]], [660_000, 440_000, 220_000, 100_000]);
  assert.equal(at(done({ follow: false }), 'purchase', 'a')[0], 200_000);
  const hire = done({ target: 'pay', by: 'yen', amount: 250_000, from: '2027-02' });
  assert.deepEqual([at(hire, 'salary')[9], at(hire, 'salary')[10], at(hire, 'welfare')[10]], [300_000, 550_000, 82_500]);
  const year = done({ target: 'cost', by: 'yen', amount: 1_000_001, kind: 'whole' });
  assert.equal(at(year, 'misc').reduce((a, b) => a + b, 0) + at(year, 'salary').reduce((a, b) => a + b, 0) - 3_600_000 + at(year, 'welfare').reduce((a, b) => a + b, 0) - 540_000, 1_000_001, '部門を言われていない費用は共通に足し、合計は言われた額');
  const set = done({ target: 'account', accountId: 'rent', unit: null, change: 'set', by: 'yen', amount: 80_000 });
  assert.equal(all(set, 'rent', 0), 80_000);
  const sales = done({ by: 'yen', change: 'set', kind: 'whole', amount: 15_000_000 });
  assert.equal(months.reduce((n, _, k) => n + all(sales, 'sales', k), 0), 15_000_000);
  assert.equal(at(sales, 'purchase', 'a')[0], 250_000);
  const fresh = done({ target: 'account', accountId: 'advertising', by: 'yen', amount: 600_000, kind: 'whole', from: '2026-10', to: '2026-12' });
  assert.deepEqual(at(fresh, 'advertising').slice(5, 10), [0, 200_000, 200_000, 200_000, 0]);
  const one = done({ unit: 'a', amount: 50, change: 'less' });
  assert.deepEqual([at(one, 'sales', 'a')[0], at(one, 'sales')[0]], [300_000, 400_000]);
  assert.equal(JSON.stringify(rows), copy);
});

test('入れられない直しは、わけを返して何も変えない', () => {
  for (const [e, re] of [[{ target: 'account', accountId: 'rent', by: 'yen', change: 'less', amount: 100_001 }, /100,000 円なので、それより多くは減らせません/], [{ change: 'less', amount: 101 }, /100% より/], [{ change: 'set' }, /割合/],
    [{ target: 'account', accountId: 'advertising' }, /円で言って/], [{ from: '2028-01', to: '2028-02' }, /期間/]] as [Partial<BkBudgetEdit>, RegExp][]) {
    const r = applyEdit(rows, edit(e), ctx);
    assert.match('error' in r ? r.error : '', re);
  }
  // 前の直しを取り消すと入れられなくなる直しは、飛ばす
  const r = budgetRows(rows, [edit({ target: 'account', accountId: 'rent', by: 'yen', change: 'less', amount: 150_000 }), edit({})], ctx);
  assert.deepEqual([r.skipped.length, all(r.rows, 'sales', 0)], [1, 1_100_000]);
});

test('読み取り: マイナスの額は受け取らず、科目と部門の名前が決まらなければ、言い直し方を返す', () => {
  const units = [{ id: 'u1', name: '本店' }];
  const read = (v: object) => readEdit({ target: 'sales', change: 'more', by: 'percent', amount: 10, ...v }, ctx, units);
  for (const [v, re] of [[{ amount: -10 }, /いくら/], [{ amount: null }, /いくら/], [{ change: '' }, /増やすのか/], [{ by: '' }, /何 %/], [{ target: 'account', account: '謎の費' }, /使える科目: /], [{ unit: '支店' }, /部門: 本店/], [{ from: '2027-05', to: '2027-06' }, /期間/], [{ amount: 1001 }, /大きすぎ/]] as [object, RegExp][]) {
    const r = read(v);
    assert.match('error' in r ? r.error : '', re, JSON.stringify(v));
  }
  const r = read({ target: 'account', account: '家賃', unit: '共通', by: 'yen', amount: 5000.4, amount_kind: 'whole', from: '2026-01' }) as BkBudgetEdit;
  assert.deepEqual([r.accountId, r.unit, r.amount, r.kind, r.from, r.to], ['rent', '', 5000, 'whole', '2026-04', '2027-03']);
  assert.equal(editText(edit({ target: 'pay', by: 'yen', amount: 250_000, from: '2027-02' }), DEFAULT_BK_ACCOUNTS, new Map(), months), '2027 年 2 月からの従業員の給与を 月 250,000 円増やす');
  assert.equal(editText(edit({ unit: 'u1', follow: false }), DEFAULT_BK_ACCOUNTS, new Map([['u1', '本店']]), months), '本店の売上を 10%増やす（一緒に動く費用はそのまま）');
});

test('会社の予定は直しになり、買い物は費用に入れない。差は大きい順に 3 つまで', () => {
  const p = (kind: string, amount: number, label = 'x') => ({ id: kind, kind, label, from: '2026-01', to: '2026-06', amount }) as never;
  const e = planEdits([p('sales', -50_000), p('asset', 900_000), p('bonus', 300_000), p('cost', 20_000, '広告宣伝費を増やす'), p('pay', 200_000)], ctx);
  assert.deepEqual(e.map((x) => [x.target, x.accountId, x.change, x.amount, x.from]), [['sales', null, 'less', 50_000, '2026-04'], ['account', 'bonus', 'more', 300_000, '2026-04'], ['account', 'advertising', 'more', 20_000, '2026-04'], ['pay', null, 'more', 200_000, '2026-04']]);
  const g = budgetGaps([{ accountId: 'sales', amount: 100_000 }, { accountId: 'rent', amount: 50_000 }, { accountId: 'misc', amount: 5_000 }], [{ accountId: 'sales', amount: 150_000 }, { accountId: 'rent', amount: 90_000 }, { accountId: 'misc', amount: 6_000 }, { accountId: 'repair', amount: 20_000 }, { accountId: 'books', amount: 30_000 }], DEFAULT_BK_ACCOUNTS);
  assert.deepEqual(g.map((x) => [x.accountId, x.better]), [['sales', true], ['rent', false], ['books', false]]);
  assert.deepEqual(sumsOf([{ accountId: 'sales', amount: 10 }, { accountId: 'purchase', amount: 3 }, { accountId: 'rent', amount: 2 }], DEFAULT_BK_ACCOUNTS), { sales: 10, cogs: 3, gross: 7, sga: 2, operating: 5 });
});

/** 前の年度の 12 か月と、今年度の `until` までを締めた会社。 */
async function closed(until: string, form = {}): Promise<S> {
  const s = setup({ start: '2025-04', settings: { taxpayer: 'exempt', taxRule: null, ...form } });
  for (const m of monthsBetween('2025-04', until)) {
    for (const [accountId, amount, direction, party] of [['sales', m > '2026-03' ? 1_200_000 : 1_000_000, 'in', '株式会社アルファ'], ['purchase', 300_000, 'out', 'ベータ商事'], ['rent', 100_000, 'out', '見本不動産']] as const) ok(await s.service.addEntry(acc, { date: `${m}-15`, direction, accountId, amount, tax: 'none', party }));
    assert.ok(await s.store.closeMonth('t1', { month: m, status: 'closed', closedBy: 'acc', closedAt: '2026-12-01T00:00:00Z' } as never, await s.store.fingerprint('t1', m)));
  }
  return s;
}
const view = async (s: S, version?: number): Promise<BkBudgetView> => ok(await s.service.budget.show(who('ceo'), '2027-03', version)).budget;

test('経営者が下書きを作り、言葉で直し、取り消し、決める。直すと次の版になり、どちらとも比べられる', async () => {
  const s = await closed('2026-06');
  for (const u of ['staff', 'boss', 'hr']) for (const r of [await s.service.budget.show(who(u)), await s.service.budget.draft(who(u)), await s.service.budget.edit(who(u), null, [{}]), await s.service.budget.decide(who(u))]) assert.ok('error' in r, u);
  const d = ok(await s.service.budget.draft(who('ceo'), '2027-03')).budget;
  assert.deepEqual([d.budget!.version, d.budget!.year.sales, d.budget!.year.operating, d.compare, d.previous!.sales], [0, 12_000_000, 7_200_000, null, 12_000_000]);
  s.data.answer = { edits: [{ target: 'sales', account: null, unit: null, change: 'more', by: 'percent', amount: 10, amount_kind: 'monthly', from: '2026-04', to: '2027-03', price_only: false }] };
  const r = ok(await s.service.budget.say(who('ceo'), '2027-03', '売上は 1 割増やしたい'));
  assert.deepEqual([r.done, r.before.sales, r.after.sales, r.after.cogs], [['売上を 10%増やす'], 12_000_000, 13_200_000, 3_960_000]);
  // 1 つでも入れられなければ、どれも入れない
  assert.ok('error' in await s.service.budget.edit(who('ceo'), '2027-03', [{ target: 'sales', change: 'more', by: 'percent', amount: 5 }, { target: 'account', account: '地代家賃', change: 'less', by: 'yen', amount: 999_999 }]));
  assert.equal((await view(s)).budget!.changes.length, 1);
  ok(await s.service.budget.edit(who('ceo'), '2027-03', [{ target: 'account', account: '地代家賃', change: 'more', by: 'yen', amount: 20_000, amount_kind: 'monthly' }]));
  const undone = ok(await s.service.budget.undo(who('ceo'), '2027-03', (await view(s)).budget!.changes[0]!.id)).budget;
  assert.deepEqual([undone.budget!.year.sales, undone.budget!.year.sga], [12_000_000, 1_440_000]);
  const first = ok(await s.service.budget.decide(who('ceo'), '2027-03')).budget;
  assert.deepEqual([first.budget!.version, first.drafting, first.versions.length], [1, false, 1]);
  assert.ok('error' in await s.service.budget.decide(who('ceo'), '2027-03'));
  assert.deepEqual(first.compare!.sofar, { budget: { sales: 3_000_000, cogs: 900_000, gross: 2_100_000, sga: 360_000, operating: 1_740_000 }, actual: { sales: 3_600_000, cogs: 900_000, gross: 2_700_000, sga: 300_000, operating: 2_400_000 } });
  assert.deepEqual(first.compare!.gaps.map((g) => [g.name, g.better, g.why]), [['売上高', true, ['「株式会社アルファ」が前の年度の同じ月より 200,000 円多い']], ['地代家賃', true, []]]);
  assert.ok(Math.abs(first.landing!.sales - 14_400_000) < 300_000, String(first.landing!.sales));
  // 決めた後に直すと、下書きは決めた予算から始まる
  ok(await s.service.budget.edit(who('ceo'), '2027-03', [{ target: 'sales', change: 'set', by: 'yen', amount: 14_000_000, amount_kind: 'whole' }]));
  assert.deepEqual([(await view(s)).budget!.version, (await view(s, 1)).budget!.year.sales, (await view(s, 1)).compare !== null], [0, 12_000_000, true]);
  const second = ok(await s.service.budget.decide(who('ceo'), '2027-03')).budget;
  assert.deepEqual([second.budget!.version, second.budget!.year.sales, second.budget!.year.sga, second.versions.map((v) => v.version)], [2, 14_000_000, 1_440_000, [2, 1]]);
  assert.equal((await view(s, 1)).budget!.year.sales, 12_000_000, '前の版は変わらない');
});

test('部門ごとの予算と実績を足すと、会社の予算と実績になる。今月の読みの材料に、差とわけが入る', async () => {
  const s = await closed('2026-06');
  const one = ok(await s.service.units.save(acc, { name: '本店' })).unit;
  ok(await s.service.units.assign(acc, { party: '株式会社アルファ', shares: [{ unit: one.id, weight: 2 }, { unit: '', weight: 1 }] }));
  ok(await s.service.budget.draft(acc, '2027-03'));
  ok(await s.service.budget.edit(acc, '2027-03', [{ target: 'sales', unit: '本店', change: 'more', by: 'percent', amount: 7 }, { target: 'cost', change: 'more', by: 'yen', amount: 12_345, amount_kind: 'monthly' }]));
  const v = ok(await s.service.budget.decide(acc, '2027-03')).budget;
  for (const k of ['budget', 'actual'] as const) for (const [f, g] of [['sales', 'sales'], ['profit', 'operating']] as const) assert.equal(v.units.reduce((n, u) => n + u[k][f], 0), v.compare!.sofar[k][g], `${k} ${f}`);
  assert.equal(v.budget!.rows.reduce((n, r) => n + (r.section === 'sales' ? r.year : 0), 0), v.budget!.year.sales);
  const c = await (s.service as unknown as { load: (t: string) => Promise<never> }).load('t1');
  const facts = (await s.service.budget.facts(c, '2026-06')).map((f) => f.text).join('\n');
  assert.match(facts, /予算との差が大きい科目: 売上高は 1,200,000 円で、予算より [\d,]+ 円多い（利益が増える向き）。「株式会社アルファ」が前の年度の同じ月より 200,000 円多い/);
  assert.match(facts, /着地の見込み/);
  assert.deepEqual(await s.service.budget.facts(c, '2026-05'), [], '読む月と違えば出さない');
});

test('秘書の道具: 直しに要る欄はすべて必須。言葉で受け取った直しを登録し、大きさが無ければ聞き返させる', async () => {
  const s = await closed('2026-06');
  const use = (tool: Tool) => (args: object) => tool.invoke(args as Record<string, unknown>, { ...acc, accounting: { service: s.service } } as never) as Promise<{ available: boolean; reason?: string; done?: string; changes?: string[] }>;
  const [draft, edit1, undo] = [accountingBudgetDraft, accountingBudgetEdit, accountingBudgetUndo].map(use) as [ReturnType<typeof use>, ReturnType<typeof use>, ReturnType<typeof use>];
  const full = { target: '通信費', change: 'set', amount: 20_000, measure: 'yen_monthly' };
  assert.deepEqual(validateToolArgs(accountingBudgetEdit.args!, full), []);
  for (const key of Object.keys(full)) assert.deepEqual(validateToolArgs(accountingBudgetEdit.args!, { ...full, [key]: undefined }), [`${key} がありません`]);

  assert.match((await undo({})).reason!, /取り消せる直しがありません/);
  assert.match((await edit1({ target: '売上', change: 'more', amount: 0, measure: 'percent' })).reason!, /聞き返して/);
  assert.equal((await view(s)).budget, null, '大きさの無い直しでは、下書きも作らない');
  assert.deepEqual(validateToolArgs(accountingBudgetDraft.args!, {}), ['wish がありません']);
  assert.match((await draft({ wish: 'change' })).reason!, /聞き返して/);
  assert.equal((await view(s)).budget, null, '変える頼みだけで、下書きを残さない');
  assert.deepEqual((await draft({ wish: 'make' })).changes, []);
  for (const [args, re] of [
    [full, /通信費を 月 20,000 円にする/], [{ target: '売上', change: 'more', amount: 5, measure: 'percent' }, /売上を 5%増やす/], [{ target: '給与', change: 'more', amount: 250_000, measure: 'yen_monthly', from: '2027-02' }, /2027 年 2 月からの従業員の給与を 月 250,000 円増やす/],
    [{ target: '広告宣伝費', change: 'set', amount: 600_000, measure: 'yen_whole' }, /広告宣伝費を 合わせて 600,000 円にする/],
  ] as [object, RegExp][]) assert.match((await edit1(args)).done!, re);
  assert.match((await edit1({ ...full, target: '謎の費' })).reason!, /「謎の費」.*使える科目/);
  assert.match((await undo({})).done!, /取り消した: .*広告宣伝費/);
  assert.deepEqual((await view(s)).budget!.changes.length, 3);
});

test('年度の始めに、前の年度を締めていれば下書きを作り、担当と経営者に 1 度だけ知らせる', async () => {
  const s = await closed('2026-03');
  const told = () => s.notes.filter((n) => /予算の下書き/.test(n.title));
  s.setClock('2026-04-20T01:00:00Z');
  await s.service.tick('t1');
  await s.service.tick('t1');
  assert.deepEqual(told().map((n) => n.userId).sort(), ['acc', 'ceo']);
  assert.match(told()[0]!.body, /売上 1,200 万円、営業の利益 720 万円/);
  // 消した後に、勝手に作り直さない
  ok(await s.service.budget.drop(acc, '2027-03'));
  await s.service.tick('t1');
  assert.deepEqual([told().length, (await view(s)).budget], [2, null]);
  // 年度の途中からは作らない
  const late = await closed('2026-06');
  late.setClock('2026-09-20T01:00:00Z');
  await late.service.tick('t1');
  assert.equal(late.notes.filter((n) => /予算の下書き/.test(n.title)).length, 0);
  assert.equal(bkShiftMonth('2026-04', 3), '2026-07');
});
