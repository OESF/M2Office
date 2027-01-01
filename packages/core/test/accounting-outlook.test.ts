/**
 * @file 年度の見込みと、特例の比べの単体テスト（仕様書 第58.21.8節）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bkShiftMonth, type BkMeasureId, type BkOutlookView } from '@m2office/shared';
import { wageCredit, wageGap, wageStop, type WageInput } from '../src/accounting/wage-credit.js';
import { mergeOutlook, readPlan } from '../src/accounting/outlook-service.js';
import { usual } from '../src/accounting/month-shape.js';
import { company, ok } from './accounting-company.js';

const wage = (o: Partial<WageInput> = {}): WageInput => ({ from: '2026-04-01', to: '2027-03-31', months: 12, founded: false, use: true, now: { total: 25_200_000, filled: 0, kept: 0 }, before: { total: 24_000_000, filled: 0, kept: 0, months: 12 }, certified: false, carried: [], ...o });
const pay = (total: number) => ({ total, filled: 0, kept: 0 });

test('賃上げの控除: 1.5%・2.5%・20% の境目の前後で、条文からの手計算と同じになる', () => {
  const at = (total: number, tax = 10_000_000) => { const r = wageCredit(wage({ now: pay(total) }), tax); return [r.ratio, r.rate, r.limit, r.used]; };
  assert.deepEqual(at(24_359_999), [0.014, 0, 0, 0], '1.5% に 1 円足りない');
  assert.deepEqual(at(24_360_000), [0.015, 15, 54_000, 54_000], '36 万円 × 15%');
  assert.deepEqual(at(24_599_999), [0.024, 15, 89_999, 89_999]);
  assert.deepEqual(at(24_600_000), [0.025, 30, 180_000, 180_000], '60 万円 × 30%');
  assert.deepEqual(at(25_200_000, 1_000_000), [0.05, 30, 360_000, 200_000], '法人税額の 20% まで');
  assert.equal(wageCredit(wage({ certified: true }), 10_000_000).used, 420_000, '認定で 35%');
});

test('賃上げの控除: 引き切れない額を繰り越し、5 年で期限が切れる。給与が増えない年度は使えない', () => {
  const first = wageCredit(wage(), 1_000_000);
  assert.deepEqual(first.next, [{ from: '2026-04-01', to: '2027-03-31', amount: 160_000 }]);
  const carried = [{ from: '2020-04-01', to: '2021-03-31', amount: 1 }, { from: '2021-04-01', to: '2022-03-31', amount: 50_000 }, { from: '2024-04-01', to: '2025-03-31', amount: 200_000 }];
  const r = wageCredit(wage({ use: false, carried }), 500_000);
  assert.deepEqual([r.used, r.carriedUsed, r.total, r.next], [0, 100_000, 100_000, [{ from: '2024-04-01', to: '2025-03-31', amount: 150_000 }]], '古い順。6 年前の分は使えない');
  assert.equal(wageCredit(wage({ use: false, now: pay(24_000_000), carried }), 500_000).total, 0, '増えていない');
  assert.deepEqual(wageCredit(wage({ use: false, now: pay(24_000_000), carried }), 500_000).next, [carried[2]], '今年で期限の切れる分は残らない');
});

test('賃上げの控除: 月の数・助成金・使えない会社', () => {
  assert.equal(wageCredit(wage({ now: pay(24_600_000), before: { ...pay(16_000_000), months: 8 } }), 10_000_000).used, 180_000, '8 か月の額を 12 か月にそろえる');
  assert.equal(wageCredit(wage({ now: { total: 25_200_000, filled: 600_000, kept: 0 } }), 10_000_000).used, 180_000, '補ってもらった額を引く');
  assert.equal(wageCredit(wage({ now: { total: 25_200_000, filled: 600_000, kept: 600_000 } }), 10_000_000).used, 180_000, '割合には入れ、増えた額は引いたほうまで');
  assert.match(wageStop(wage({ founded: true })), /設立/);
  assert.match(wageStop(wage({ before: { ...pay(0), months: 12 } })), /前の年度/);
  assert.match(wageStop(wage({ from: '2027-04-01' })), /決まりが/);
  assert.equal(wageStop(wage({ from: '2027-03-31' })), '');
  assert.deepEqual(wageGap(wage({ now: pay(24_420_000) })), { at: 2.5, more: 180_000 }, '仕様書の例: あと 18 万円');
  assert.equal(wageCredit(wage({ now: pay(24_420_000) }), 10_000_000).used, 63_000);
});

test('直近の月のふつうの額から、一度だけの大きな支払いを除く', () => {
  assert.equal(usual([100_000, 110_000, 120_000]), 110_000);
  assert.equal(usual([100_000, 2_000_000, 120_000]), 120_000);
  assert.equal(usual([10_000, 50_000, 12_000]), 24_000, '小さなぶれは平均');
});

/** 2 年分の帳簿。2 年目は `closed` か月を締める。 */
async function years(closed: number, o: { factor?: number; salary?: number; now?: string; /** 課税の会社にして、前の年度の売上（税込み）をこの額にする */ taxed?: number } = {}) {
  const c = await company({ opening: { 'corporate-tax-payable': 0, retained: 4_000_000 }, sales: 1 });
  if (o.taxed) Object.assign(c.settings.accounting, { taxpayer: 'taxable', taxRule: 'general', taxMethod: 'excluded' });
  const tax = o.taxed ? 'standard' : 'none';
  const clock = c.clock;
  const book = async (m: string, f: number, salary: number) => {
    await c.add(`${m}-10`, 'sales', o.taxed && m < '2026-10' ? (m === '2025-10' ? o.taxed - 11_000_000 : 1_000_000) : Math.round((4_000_000 + Number(m.slice(5)) * 100_000) * f), { direction: 'in', tax });
    await c.add(`${m}-12`, 'purchase', Math.round((1_600_000 + Number(m.slice(5)) * 40_000) * f), { tax, ...(o.taxed ? { qualified: true } : {}) });
    await c.add(`${m}-25`, 'salary', salary);
    await c.add(`${m}-25`, 'rent', 300_000);
  };
  clock.now = '2027-10-20T01:00:00Z';
  for (let n = 0; n < 12; n += 1) await book(bkShiftMonth('2025-10', n), 1, 800_000);
  for (let n = 0; n < 12; n += 1) await book(bkShiftMonth('2026-10', n), o.factor ?? 1.1, o.salary ?? 830_000);
  for (let n = 0; n < 12 + closed; n += 1) { const m = bkShiftMonth('2025-10', n); assert.ok(await c.store.closeMonth('t1', { month: m, status: 'closed', closedBy: 'acc', closedAt: '2026-11-01T00:00:00Z' }, await c.store.fingerprint('t1', m))); }
  clock.now = o.now ?? '2027-09-05T01:00:00Z';
  const look = async (): Promise<BkOutlookView> => ok(await c.service.outlook.view(c.me, '2027-09')).outlook;
  const save = async (answers: object): Promise<BkOutlookView> => ok(await c.service.outlook.save(c.me, '2027-09', answers)).outlook;
  const of = (v: BkOutlookView, id: BkMeasureId) => v.measures.find((m) => m.id === id);
  return { ...c, look, save, of };
}

test('見込み: 残りの月が見積もりどおりなら、年度の途中の見込みが、決算の税額と 1 円まで同じになる', async () => {
  const c = await years(9);
  const v = await c.look();
  assert.deepEqual([v.stop, v.taxStop, v.left, v.closedTo], ['', '', 3, '2027-06']);
  const closing = ok(await c.service.closing.view(c.me, '2027-09')).closing;
  assert.equal(v.base!.pretax.mid, closing.tax.pretax, '売上は去年の 110%、仕入は売上の 40%、家賃と給料は同じ');
  assert.equal(v.base!.tax!.mid, closing.tax.total);
  assert.ok(v.notes.some((n) => n.includes('110%')), v.notes.join());
  assert.equal(v.base!.consumption, null, '免税の会社');
  assert.equal(v.base!.cash!.mid, 9_000_000 + (await cashOf(c)) - closing.tax.total, '手元のお金は、年度の終わりの現金から税を引いた額');
});

/** 帳簿の、2 年分の現金の増減（見本は、すべて現金で出入りする）。 */
async function cashOf(c: { store: { monthTotals: (t: string, to: string) => Promise<{ accountId: string; side: string; amount: number }[]> } }): Promise<number> {
  return (await c.store.monthTotals('t1', '2027-09-30')).filter((t) => t.accountId === 'cash').reduce((n, t) => n + (t.side === 'debit' ? t.amount : -t.amount), 0) - 9_000_000;
}

test('見込み: 全部の月を締めると、幅が無くなり、決算と同じ額になる', async () => {
  const c = await years(12, { now: '2027-10-20T01:00:00Z' });
  const v = await c.look();
  const closing = ok(await c.service.closing.view(c.me, '2027-09')).closing;
  assert.deepEqual([v.left, v.base!.pretax, v.base!.tax!.mid], [0, { low: closing.tax.pretax, mid: closing.tax.pretax, high: closing.tax.pretax }, closing.tax.total]);
});

test('見込み: 締めた月が 3 か月に足りなければ出さない。見られない人には返さない', async () => {
  const c = await company();
  for (const m of ['2025-10', '2025-11']) assert.ok(await c.store.closeMonth('t1', { month: m, status: 'closed', closedBy: 'acc', closedAt: '2026-11-01T00:00:00Z' }, await c.store.fingerprint('t1', m)));
  const v = ok(await c.service.outlook.view(c.me)).outlook;
  assert.match(v.stop, /3 か月分/);
  assert.equal(v.base, null);
  assert.ok('error' in await c.service.outlook.view({ tenantId: 't1', userId: 'other' }));
});

test('比べ: 共済・賞与・少額の資産は、税と手元のお金を 2 回の計算の差で出し、選ぶと全部を入れて計算し直す', async () => {
  const c = await years(9, { salary: 810_000 });
  ok(await c.service.corporate.answer(c.me, '2027-09', { blue: true }));
  const v = await c.save({ facts: { independent: true, fundJoined: false } });
  const fund = c.of(v, 'fund')!;
  assert.deepEqual([fund.state, fund.amount], ['ok', 2_400_000]);
  assert.equal(fund.cash, -2_400_000 - fund.tax!, '払った額から、減った税を引く');
  assert.ok(fund.tax! < 0 && fund.cash! < 0);
  const wages = c.of(v, 'wages')!;
  assert.equal(wages.state, 'near', '1.25% の増では届かない');
  assert.match(wages.gap, /あと 24,000 円増えると 1.5% に届き/);
  const bonus = c.of(v, 'bonus')!;
  assert.deepEqual([bonus.amount, bonus.kind], [24_000, 'pay']);
  assert.ok(bonus.how.some((x) => x.includes('賃上げの控除が 0 円から')), bonus.how.join());

  const both = await c.save({ chosen: [{ id: 'fund', amount: 1_200_000 }, { id: 'small', amount: 5_000_000 }] });
  assert.equal(c.of(both, 'small')!.amount, 3_000_000, '年 300 万円まで');
  const sum = c.of(both, 'fund')!.tax! + c.of(both, 'small')!.tax!;
  assert.equal(both.base!.pretax.mid - both.chosen!.pretax.mid, 4_200_000);
  const all = both.chosen!.tax!.mid - both.base!.tax!.mid;
  assert.ok(Math.abs(all - sum) < 1000, `同じ率の中なので、端数のほかは足し算と同じ: ${all} ${sum}`);
  assert.equal((await c.save({ chosen: [{ id: 'fund', amount: 1_200_000, done: true }] })).chosen, null, 'もう行ったものは、見込みに足さない');
});

test('比べ: 赤字なら、税を減らす特例を並べず、前の年度に戻す額を出す', async () => {
  const c = await years(9, { factor: 0.3 });
  ok(await c.service.corporate.answer(c.me, '2027-09', { blue: true }));
  const v = await c.look();
  assert.ok(v.base!.pretax.mid < 0);
  assert.deepEqual(v.measures.map((m) => m.id), ['carryback']);
  const prev = ok(await c.service.closing.view(c.me, '2026-09')).closing.tax;
  const line = (s: string) => prev.lines.filter((l) => l.label.startsWith(s)).reduce((n, l) => n + l.amount, 0);
  const tax = line('法人税（');
  const back = Math.floor((tax * Math.min(-v.base!.pretax.mid, prev.income)) / prev.income);
  assert.equal(v.measures[0]!.cash, back + Math.floor(back * 10.3 / 100), '前の年度の法人税 × 赤字 ÷ 前の年度の所得と、地方法人税');
});

test('比べ: 共済の 800 万円の枠と、解約してから 2 年のあいだ', async () => {
  const c = await years(9);
  assert.equal(c.of(await c.save({ facts: { fundJoined: true, fundBalance: 7_000_000 } }), 'fund')!.amount, 1_000_000);
  assert.equal(c.of(await c.save({ facts: { fundBalance: 8_000_000 } }), 'fund')!.state, 'no');
  assert.equal(c.of(await c.save({ facts: { fundJoined: false, fundLeftOn: '2025-10-02' } }), 'fund')!.state, 'no');
  assert.equal(c.of(await c.save({ facts: { fundJoined: false, fundLeftOn: '2025-09-30' } }), 'fund')!.state, 'ok');
});

test('予定: 足した売上・給与・買い物が、見込みに入る。読めない予定は捨てる', async () => {
  const c = await years(9);
  const before = await c.look();
  const v = await c.save({ plans: [{ kind: 'cost', label: '展示会', from: '2027-08', to: '2027-08', amount: 500_000 }, { kind: 'asset', label: '機械', from: '2027-09', to: '2027-09', amount: 1_000_000 }, { kind: 'x', from: '2027-08', amount: 1 }] });
  assert.equal(v.saved.plans.length, 2);
  assert.equal(before.base!.pretax.mid - v.base!.pretax.mid, 500_000, '買うものは、その年の費用にしない');
  assert.equal(before.base!.cash!.mid - v.base!.cash!.mid, 1_500_000 - (before.base!.tax!.mid - v.base!.tax!.mid));
  assert.equal(readPlan({ kind: 'pay', from: '2027-09', to: '2027-08', amount: 1 }), null);
  assert.deepEqual(readPlan({ kind: 'pay', from: '2027-08', amount: -250_000 }), { kind: 'pay', label: '給与', from: '2027-08', to: '2027-08', amount: -250_000 });
  assert.deepEqual(mergeOutlook({ plans: [], chosen: [], facts: { fundJoined: true } }, { facts: { fundJoined: null, simpleRate: 55, fundLeftOn: 'x' }, chosen: [{ id: 'nothing' }, { id: 'fund', amount: -1 }] }), { plans: [], chosen: [{ id: 'fund', amount: null, done: false }], facts: {} });
  assert.ok('error' in await c.service.outlook.save(c.me, '2027-08', {}), '年度の終わりの月だけ');
});

test('知らせ: 残り 3 か月と、最後の月と、期限の 14 日前に、1 度ずつ', async () => {
  const c = await years(9, { now: '2027-07-10T01:00:00Z' });
  const tick = async (now: string) => { c.clock.now = now; const n = c.sent.length; await c.service.tick('t1'); return c.sent.slice(n).filter((t) => /見込み|期限は/.test(t)); };
  const first = await tick('2027-07-10T01:00:00Z');
  assert.equal(first.length, 2, '経理の担当と、見ることを許された人に');
  assert.match(first[0]!, /残りは 3 か月/);
  assert.deepEqual(await tick('2027-07-11T01:00:00Z'), [], '同じものは 1 度だけ');
  assert.match((await tick('2027-09-01T01:00:00Z'))[0]!, /最後の月/);
  assert.deepEqual(await tick('2027-09-20T01:00:00Z'), [], '選んだものも届出も無ければ、14 日前は知らせない');
});

test('選んだものは、年度が終わると決算の税額と申告の答えに入る', async () => {
  const c = await years(12, { salary: 850_000 });
  ok(await c.service.corporate.answer(c.me, '2027-09', { blue: true }));
  const v = await c.save({ facts: { independent: true, fundJoined: false }, chosen: [{ id: 'wages' }] });
  const m = c.of(v, 'wages')!;
  assert.deepEqual([m.state, m.chosen, v.base!.tax!.mid + m.tax!], ['ok', true, v.chosen!.tax!.mid]);
  assert.equal(m.cash, -m.tax!, '払うものは無いので、減った税のまま残る');
  c.clock.now = '2027-11-01T01:00:00Z';
  const closing = ok(await c.service.closing.view(c.me, '2027-09')).closing;
  assert.deepEqual([closing.chosen.map((x) => x.id), closing.tax.total], [['wages'], v.chosen!.tax!.mid], '決算の税額に、選んだ控除が入る');
  assert.ok(closing.tax.lines.some((l) => l.label.startsWith('税額控除') && l.amount === -180_000), '増えた 60 万円（6.25%）の 30%');
  const r = ok(await c.service.corporate.view(c.me, '2027-09')).return;
  assert.deepEqual([r.answers.wages.use, r.answers.wages.checked], [true, false], '条件の確かめは、会社が行う');
});

test('比べ: 消費税の計算方法は、前の年度の課税売上高が 5,000 万円までのときだけ出し、来年度の差として示す', async () => {
  const at = async (taxed: number) => { const c = await years(9, { taxed }); return { c, v: await c.save({ facts: { simpleRate: 90, bigPurchase: false } }) }; };
  const { c, v } = await at(55_000_000);
  const m = c.of(v, 'consumption')!;
  assert.deepEqual([m.state, m.kind, m.until], ['ok', 'next', '2027-09-30'], '税抜きで 5,000 万円ちょうど。届出は年度の終わりまで');
  const [normal, eased] = [...m.how[0]!.matchAll(/([\d,]+) 円/g)].map((x) => Number(x[1]!.replaceAll(',', '')));
  assert.equal(normal, v.base!.consumption!.mid, '原則の額は、今年の見込みと同じ');
  assert.deepEqual([m.tax, m.cash], [eased! - normal!, normal! - eased!]);
  const picked = await c.save({ chosen: [{ id: 'consumption' }] });
  assert.equal(picked.chosen, null, '来年度のことなので、今年の税額には入れない');
  assert.equal(c.of(await c.save({ facts: { bigPurchase: true } }), 'consumption')!.state, 'no', '大きな買い物をするなら、原則の計算のほうがよい');
  const over = await at(55_000_011);
  assert.equal(over.c.of(over.v, 'consumption'), undefined, '5,000 万円を超えたら出さない');
});

/** 食料品の店の 2 年分の帳簿。税抜の額が毎月同じで、2027 年 4 月から税率だけが 1% になる。`closed` か月を締める。 */
async function foodShop(closed: number, o: { rule: 'general' | 'simple'; method: 'excluded' | 'included'; /** 10% の売上が無く、10% の経費が多い店 */ foodOnly?: boolean }) {
  const c = await company({ opening: { 'corporate-tax-payable': 0, retained: 4_000_000 }, sales: 1 });
  Object.assign(c.settings.accounting, { taxpayer: 'taxable', taxRule: o.rule, taxMethod: o.method });
  c.clock.now = '2027-10-20T01:00:00Z';
  for (let n = 0; n < 24; n += 1) {
    const m = bkShiftMonth('2025-10', n);
    const food = m >= '2027-04' ? 1.01 : 1.08;
    // 1 円だけの初めの売上（`company`）があるので、割合はごくわずかにずれる
    await c.add(`${m}-10`, 'sales', Math.round(2_000_000 * food), { direction: 'in', tax: 'food' });
    if (!o.foodOnly) await c.add(`${m}-11`, 'sales', 1_100_000, { direction: 'in', tax: 'standard' });
    await c.add(`${m}-12`, 'purchase', Math.round(1_000_000 * food), { tax: 'food', qualified: true });
    await c.add(`${m}-25`, 'rent', o.foodOnly ? 880_000 : 330_000, { tax: 'standard', qualified: true });
  }
  for (let n = 0; n < 12 + closed; n += 1) { const m = bkShiftMonth('2025-10', n); assert.ok(await c.store.closeMonth('t1', { month: m, status: 'closed', closedBy: 'acc', closedAt: '2026-11-01T00:00:00Z' }, await c.store.fingerprint('t1', m))); }
  if (closed < 12) c.clock.now = '2027-09-05T01:00:00Z';
  if (o.rule === 'simple') ok(await c.service.closing.answer(c.me, '2027-09', { simpleRate: 80 }));
  const v = ok(await c.service.outlook.save(c.me, '2027-09', { facts: { simpleRate: 80, bigPurchase: false } })).outlook;
  return { c, v, closing: ok(await c.service.closing.view(c.me, '2027-09')).closing };
}

test('見込み: 食料品の税率が年度の途中で 1% になっても、残りの月の消費税・利益・手元のお金が、締めた後の額とほぼ同じになる', async () => {
  const near = (a: number, b: number, why: string) => assert.ok(Math.abs(a - b) <= 400, `${why}: ${a} と ${b}`);
  for (const rule of ['general', 'simple'] as const) for (const method of ['excluded', 'included'] as const) {
    const now = await foodShop(5, { rule, method });
    const end = await foodShop(12, { rule, method });
    const name = `${rule}・${method}`;
    assert.equal(end.v.left, 0);
    near(now.v.base!.consumption!.mid, end.v.base!.consumption!.mid, `${name} の消費税`);
    near(now.v.base!.pretax.mid, end.v.base!.pretax.mid, `${name} の利益`);
    near(now.v.base!.cash!.mid, end.v.base!.cash!.mid, `${name} の手元のお金`);
    assert.equal(end.v.base!.consumption!.mid, end.closing.consumption.due, `${name}: 締めた後は、決算と同じ`);
    assert.ok(now.v.notes.some((n) => n.includes('新しい税率')) && !end.v.notes.some((n) => n.includes('新しい税率')));
    // 来年度（2027-10〜2028-09）は全部が 1%。原則: 2,400 万×1% + 1,200 万×10% − 1,200 万×1% − 360 万×10% = 96 万。簡易: 食料品は 0 で、120 万×20% = 24 万
    const how = now.v.measures.find((m) => m.id === 'consumption')!.how[0]!;
    const [normal, eased] = [...how.matchAll(/([\d,]+) 円/g)].map((y) => Number(y[1]!.replaceAll(',', '')));
    near(normal!, 960_000, `${name} の来年度の原則`);
    near(eased!, 240_000, `${name} の来年度の簡易`);
  }
});

test('比べ: 簡易課税をやめる食料品の特例は、この年度の消費税で比べる。原則のほうが少ないときだけ勧める', async () => {
  const of = (v: BkOutlookView) => v.measures.find((m) => m.id === 'foodRule');
  assert.equal(of((await foodShop(5, { rule: 'general', method: 'excluded' })).v), undefined, '原則の会社には出ない');
  assert.equal(of((await foodShop(5, { rule: 'simple', method: 'excluded' })).v)!.state, 'no', '10% の売上が多い店は、簡易課税のほうが少ない');
  for (const method of ['excluded', 'included'] as const) {
    const { c, v } = await foodShop(5, { rule: 'simple', method, foodOnly: true });
    const m = of(v)!;
    assert.deepEqual([m.state, m.kind, m.until], ['ok', 'cut', '2027-09-30'], method);
    // 簡易: 1,200 万×8%×20% = 19 万 2 千。原則: 96 万 + 12 万 − 48 万 − 6 万 − 96 万 = −42 万
    assert.match(m.how[0]!, /簡易課税で 19[12],\d{3} 円、原則の計算で 4[12]\d,\d{3} 円戻る/);
    assert.ok(m.tax! < 0 && m.cash === -m.tax!, `${method}: ${m.tax} と ${m.cash}`);
    const chosen = ok(await c.service.outlook.save(c.me, '2027-09', { chosen: [{ id: 'foodRule', amount: null, done: false }] })).outlook;
    assert.ok(Math.abs(chosen.chosen!.consumption!.mid + 420_000) < 1_000, `${method}: ${chosen.chosen!.consumption!.mid}`);
  }
});

test('比べ: 設備の 2 つの特例は、合わせて法人税額の 20% まで。特別償却は費用として計算する', async () => {
  const c = await years(5, { now: '2027-03-20T01:00:00Z' });
  ok(await c.service.corporate.answer(c.me, '2027-09', { blue: true }));
  const c7 = await c.save({ facts: { independent: true, certifiedPlan: true }, chosen: [{ id: 'invest', amount: 1_000_000 }] });
  const one = c.of(c7, 'invest')!;
  assert.deepEqual([one.kind, one.cash], ['cut', -1_000_000 - one.tax!]);
  assert.ok(one.tax! <= -70_000 && one.tax! > -90_000, `7% と、地方法人税などに及ぶ分: ${one.tax}`);
  const full = await c.save({ chosen: [{ id: 'invest', amount: 50_000_000 }] });
  const both = await c.save({ chosen: [{ id: 'invest', amount: 50_000_000 }, { id: 'strengthen', amount: 50_000_000 }] });
  assert.equal(both.chosen!.tax!.mid, full.chosen!.tax!.mid, '上限に届いた後は、足しても減らない');
  const special = c.of(await c.save({ facts: { investSpecial: true }, chosen: [{ id: 'invest', amount: 1_000_000 }] }), 'invest')!;
  assert.equal(special.kind, 'defer');
  assert.ok(special.tax! < -60_000 && special.tax! > -130_000, `30 万円の費用の分: ${special.tax}`);
  assert.equal(c.of(await c.save({ facts: { certifiedPlan: false } }), 'strengthen')!.state, 'no');
  assert.equal(c.of(await c.save({ facts: { independent: false } }), 'invest')!.state, 'no');
});
