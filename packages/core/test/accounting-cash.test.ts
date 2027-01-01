/**
 * @file お金の予定（資金繰り表）・足りなくなる知らせ・借入の返済の予定表のテスト（仕様書 第58.31.12節）。
 *
 * 同じお金を 2 度数えないこと、年度の見込みと同じ額になること、合わない予定表を使わないことを確かめる。
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { bkMonthEnd, bkShiftMonth, type BkCashAlert, type BkLoan, type BkLoanRow } from '@m2office/shared';
import { AccountingService, buildSampleCompany, PostgresAccountingStore } from '../src/index.js';
import { dayIn, findShortage, loanProblem, matchLoan, shouldTell, typicalDay, usualLags, withheldDay } from '../src/accounting/cash.js';
import { readTry } from '../src/accounting/cash-service.js';
import { readSpokenPlan } from '../src/accounting/outlook-service.js';
import { accountingPlan } from '../src/accounting/tools.js';
import { loanAccount, parseLoan } from '../src/accounting/loans.js';
import { company, ok } from './accounting-company.js';
import { dbTest } from './db.js';

const rows = (from: string, n: number, principal: number, interest: number, left = principal * n): BkLoanRow[] => Array.from({ length: n }, (_, i) => ({ on: dayIn(bkShiftMonth(from, i), 27), principal, interest, balance: left - principal * (i + 1) }));
const loan = (over: Partial<BkLoan> = {}): BkLoan => ({ id: 'l1', lender: '見本銀行', amount: 1_200_000, borrowedOn: '2026-03-27', accountId: 'long-loan', rows: rows('2026-04', 24, 50_000, 3_000), kind: 'pdf', name: '返済予定表.pdf', createdBy: 'u', createdAt: '2026-04-01T00:00:00.000Z', ...over });
const sumOf = (l: { amount: number }[]) => l.reduce((n, x) => n + x.amount, 0);

test('日の決め方: 月末・休みの日・納期の特例', () => {
  assert.equal(dayIn('2027-02', 31), '2027-02-28');
  assert.equal(typicalDay([]), null);
  assert.equal(typicalDay([{ from: '2026-09-30', to: '2026-10-31' }, { from: '2026-10-31', to: '2026-11-30' }])!('2027-01'), '2027-02-28', '翌月の末');
  assert.equal(withheldDay('social', '2027-01', { tax: false, resident: false }), '2027-02-01', '1 月 31 日は日曜');
  assert.equal(withheldDay('tax', '2026-12', { tax: false, resident: false }), '2027-01-12', '1 月 10 日は日曜、11 日は成人の日');
  assert.equal(withheldDay('tax', '2026-12', { tax: true, resident: false }), '2027-01-20');
  assert.equal(withheldDay('resident', '2026-12', { tax: false, resident: true }), '2027-06-10');
});

test('相手のいつもの遅れは、3 回以上の入金のまん中。早く払う相手は 0 日', () => {
  const invoices = [1, 2, 3, 4].map((n) => ({ id: `d${n}`, number: `S-${n}`, party: n === 4 ? '見本工業' : '見本商事', issuedOn: `2026-0${n}-28`, dueOn: `2026-0${n + 1}-28` }));
  const paid = (n: number, date: string) => ({ source: 'bank', date, lines: [{ side: 'credit', ref: `invoice:d${n}` }] });
  const lags = usualLags([paid(1, '2026-03-05'), paid(2, '2026-04-07'), paid(3, '2026-04-28'), paid(4, '2026-05-30')] as never, invoices);
  assert.deepEqual([...lags.values()], [5], '1 回だけの相手は入れない');
});

test('借入: 予定表の元金の合計が借りた額と合わなければ、使わない', () => {
  assert.equal(loanProblem(1_200_000, rows('2026-04', 24, 50_000, 3_000)), '');
  assert.match(loanProblem(1_300_000, rows('2026-04', 24, 50_000, 3_000).map((r) => ({ ...r, balance: null }))), /合いません/);
  assert.equal(loanProblem(3_000_000, rows('2026-04', 24, 50_000, 3_000)), '', '途中からの予定表は、残りがつながり、0 円で終わればよい');
  const broken = rows('2026-04', 24, 50_000, 3_000); broken[5] = { ...broken[5]!, principal: 5_000 };
  assert.match(loanProblem(3_000_000, broken), /合いません/);
  assert.match(loanProblem(1_200_000, rows('2026-04', 24, 50_000, 3_000).reverse()), /順に/);
  const json = (o: object) => parseLoan(JSON.stringify({ kind: 'loan', lender: '見本銀行', amount: 100_000, borrowedOn: '令和8年4月1日', rows: [['2026-04-01', 0, 0, 100_000], ['2026-05-01', 50_000, 500, 50_000], ['2026-06-01', 50_000, 250, 0]], ...o }));
  const good = json({});
  assert.deepEqual([good.problem, good.borrowedOn, good.rows.length], ['', '2026-04-01', 2], '借りた日の行は数えない');
  assert.match(json({ rows: [['2026-05-01', null, 500, 0]] }).problem, /1 回目/);
  assert.match(json({ kind: 'none' }).problem, /分かりません/);
  assert.match(json({ lender: '' }).problem, /名前/);
  assert.match(parseLoan('すみません').problem, /分かりません/);
});

test('借入: 明細の行は、日と額が合うときだけ元金と利息に分け、額が違えば聞く', () => {
  const at = (date: string, amount: number, description = 'ﾕｳｼ ﾍﾝｻｲ') => matchLoan({ date, amount, description }, [loan()]);
  assert.deepEqual([at('2026-12-28', -53_000)?.kind, at('2026-12-28', -53_000)?.row.on], ['matched', '2026-12-27'], '休みの日にかかる分のずれ');
  assert.equal(at('2026-12-28', -60_000)?.kind, 'differs');
  assert.equal(at('2026-12-28', -60_000, 'ﾌﾘｺﾐ ｶ)ｱｵﾊﾞ'), null, '返済と分からない行は、そのまま');
  assert.equal(at('2026-12-28', 53_000), null, '入金');
  assert.equal(at('2026-12-10', -53_000), null, '日が離れている');
  const two = [loan(), loan({ id: 'l2', lender: '見本公庫' })];
  assert.equal(matchLoan({ date: '2026-12-28', amount: -53_000, description: 'ﾕｳｼ ﾍﾝｻｲ' }, two), null, 'どちらの借入か決められない');
  const accounts = [{ id: 'short-loan', name: '短期借入金', section: 'current-liability', active: true }, { id: 'long-loan', name: '長期借入金', section: 'fixed-liability', active: true }] as never;
  assert.equal(loanAccount(accounts, '見本銀行', rows('2026-04', 24, 1, 0), '2026-03-27'), 'long-loan');
  assert.equal(loanAccount(accounts, '見本銀行', rows('2026-04', 6, 1, 0), '2026-03-27'), 'short-loan');
});

test('知らせ: 低めで 0 円を下回る日が先。同じことは 1 度だけ、1 週間早まるか大きく増えたらもう一度', () => {
  const points = [{ on: '2027-01-10', low: 90, mid: 100, high: 110 }, { on: '2027-01-25', low: 10, mid: 40, high: 70 }, { on: '2027-02-25', low: -30, mid: 20, high: 70 }];
  assert.deepEqual(findShortage({ points, estimated: true }, 50), { kind: 'short', on: '2027-02-25', amount: -30, gap: 30 });
  assert.deepEqual(findShortage({ points: points.slice(0, 2), estimated: true }, 50), { kind: 'thin', on: '2027-01-25', amount: 40, gap: 10 });
  assert.equal(findShortage({ points, estimated: false }, 50), null, '見積もれなければ知らせない');
  const now: BkCashAlert = { kind: 'short', on: '2027-02-25', amount: -30, gap: 100 };
  const tell = (over: Partial<BkCashAlert>, last = { kind: 'short' as const, on: '2027-02-25', gap: 100 }) => shouldTell({ ...now, ...over }, last, '2027-01-05', 10);
  assert.ok(shouldTell(now, null, '2027-01-05', 10));
  assert.deepEqual([tell({}), tell({ on: '2027-02-19' }), tell({ on: '2027-02-18' }), tell({ gap: 149 }), tell({ gap: 150 })], [false, false, true, false, true]);
});

test('「もしも」は、読める形だけを受け取る', () => {
  const r = readTry({ plans: [{ kind: 'asset', label: '車', from: '2027-02', to: '2027-02', amount: 2_000_000 }, { kind: 'x' }], late: [{ party: '見本商事', days: 30 }, { party: '', days: 3 }, { party: 'あ', days: -1 }, { party: 'い', days: 9_999 }] });
  assert.deepEqual([r.plans!.length, r.late], [1, [{ party: '見本商事', days: 30 }]]);
  assert.deepEqual(readTry('x'), { plans: [], late: [] });
});

test('AI が読み取った予定の符号は、「増えるか減るか」から付ける。買い物が入金にならない', () => {
  const at = (x: object) => readSpokenPlan({ kind: 'asset', label: '車', from: '2027-02', to: '2027-02', ...x })?.amount ?? null;
  assert.deepEqual([at({ amount: 2_000_000, change: 'more' }), at({ amount: -2_000_000, change: 'more' })], [2_000_000, 2_000_000], '払うのでマイナスにされても、買い物は増える');
  assert.deepEqual([at({ kind: 'pay', amount: 300_000, change: 'less' }), at({ kind: 'pay', amount: -300_000, change: 'less' })], [-300_000, -300_000]);
  assert.deepEqual([at({ amount: 2_000_000 }), at({ amount: -2_000_000 }), at({ amount: 0, change: 'more' })], [2_000_000, null, null], '増減が無いのにマイナスのものは、決めつけない');
});

test('「もしも」の言葉: AI がマイナスで返しても、買い物は手元のお金を減らす。秘書の道具も同じ', async () => {
  const c = await buildSampleCompany({ scene: 'mid', today: '2026-12-05', startMonth: '2026-04' });
  c.ai.answers.push(['これからのお金の予定や「もしも」', { plans: [{ kind: 'asset', label: '車', from: '2027-01', to: '2027-01', amount: -2_000_000, change: 'more' }], late: [] }]);
  const r = ok(await c.service.cash.tryOut(c.me, { text: '来月 200 万円の車を買ったら？' })).result;
  assert.equal(r.tried.plans![0]!.amount, 2_000_000);
  assert.ok(r.after.end.mid < r.before.end.mid - 1_500_000);
  const ctx = { tenantId: c.me.tenantId, userId: c.me.userId, accounting: { service: c.service } } as never;
  const plan = (x: object) => accountingPlan.invoke({ kind: 'pay', label: '退職', from: '2027-02', to: '2027-03', amount: 300_000, ...x }, ctx) as Promise<{ available: boolean; saved?: string }>;
  assert.match((await plan({ change: 'less' })).saved!, /-300,000 円/);
  assert.equal((await plan({ amount: -300_000 })).available, false);
});

// ---- 見本の会社 ----------------------------------------------------------------------------------------

test('見本の会社: 月ごとの行をたどると終わりの額になり、明細にある支払いを 2 度数えない', async () => {
  const c = await buildSampleCompany({ scene: 'mid', today: '2026-12-05', startMonth: '2026-04' });
  const v = ok(await c.service.cash.view(c.me)).cash;
  assert.ok(v.estimated);
  let at = v.balance;
  for (const m of v.months) {
    assert.equal(m.opening, at);
    assert.equal(m.opening + m.in + m.out + m.asset + m.loan, m.closing, m.month);
    for (const g of ['in', 'out', 'asset', 'loan'] as const) assert.equal(sumOf(m.items.filter((x) => x.group === g)), m[g], `${m.month} ${g}`);
    assert.equal(v.points.find((p) => p.on === bkMonthEnd(m.month))!.mid, m.closing);
    at = m.closing;
  }
  assert.equal(v.months.length, 7);
  const dec = v.months[0]!;
  // 11 月の返済は明細にあり、確認待ち（仮払金）になっている。12 月に置くのは 1 回分だけ
  assert.equal(dec.loan, -50_000);
  const named = (re: RegExp) => sumOf(dec.items.filter((x) => re.test(x.label)));
  assert.deepEqual([named(/不動産/), named(/年金事務所/), named(/給料/)], [-165_000, -134_000, -480_000]);
  assert.ok(v.notes.some((n) => /季節/.test(n)));
  assert.deepEqual(v.needSchedule, ['長期借入金']);
  // 仕入れや家賃が入った後の日から見ると、その分は置かない
  const late = await buildSampleCompany({ scene: 'mid', today: '2026-12-29', startMonth: '2026-04' });
  const w = ok(await late.service.cash.view(late.me)).cash.months[0]!;
  assert.ok(!w.items.some((x) => /不動産|年金事務所|給料/.test(x.label)), JSON.stringify(w.items));
  assert.equal(w.loan, -50_000, '12 月の明細に返済が無いので、まだ払っていないとみる');
});

test('見本の会社: 出した請求書・受け取った書類・給与を、どれも 1 度だけ数える', async () => {
  const c = await buildSampleCompany({ scene: 'mid', today: '2026-12-26', startMonth: '2026-04' });
  const open = ok(await c.service.openItems(c.me)).items.filter((i) => i.ref.startsWith('invoice:'));
  assert.ok(open.length > 0);
  const v = ok(await c.service.cash.view(c.me)).cash;
  const decided = v.months.flatMap((m) => m.items).filter((i) => i.sure === 'decided' && i.group === 'in');
  const unknown = v.undated.filter((u) => u.amount > 0);
  assert.equal(sumOf(decided) + sumOf(unknown), sumOf(open), '帳簿の残りと同じ');
});

test('年度の終わりの手元のお金が、年度の見込みと同じになる（掛け・税・締めていない月の実績が無いとき）', async () => {
  const c = await company({ sales: 2_000_000 });
  for (let n = 0; n < 6; n++) {
    const m = bkShiftMonth('2025-10', n);
    await c.add(`${m}-10`, 'sales', 1_000_000 + n * 50_000, { direction: 'in', party: '見本商事' });
    await c.add(`${m}-20`, 'purchase', 300_000 + n * 10_000, { party: '見本金属' });
    await c.add(`${m}-25`, 'rent', 150_000, { party: '見本不動産' });
  }
  for (let m = '2025-10'; m <= '2026-03'; m = bkShiftMonth(m, 1)) assert.ok(await c.store.closeMonth('t1', { month: m, status: 'closed', closedBy: 'acc', closedAt: '2026-04-01T00:00:00Z' }, await c.store.fingerprint('t1', m)));
  c.clock.now = '2026-04-01T00:30:00Z';
  const outlook = ok(await c.service.outlook.view(c.me, '')).outlook;
  const cash = ok(await c.service.cash.view(c.me)).cash;
  const end = cash.months.find((m) => m.month === outlook.to)!.closing;
  const dues = outlook.dues.reduce((n, d) => n + d.amount, 0);
  const inYear = cash.months.filter((m) => m.month <= outlook.to).flatMap((m) => m.items).filter((i) => /税/.test(i.label));
  // 年度の見込みは、この年度の税も引いた後の額。お金の予定は、納める日（年度の後）に引く
  const gap = end - dues - outlook.base!.cash!.mid;
  assert.ok(Math.abs(gap) <= 12, `差 ${gap}（端数は 1 か月 1 円まで）`);
  assert.equal(sumOf(inYear), -200_000, '始めの残高にある未払の税も、払うものに入れる');
});

test('「もしも」: 大きな買い物と入金の遅れを、残さずに計算し、予定に入れると残る', async () => {
  const c = await buildSampleCompany({ scene: 'mid', today: '2026-12-05', startMonth: '2026-04' });
  const before = ok(await c.service.cash.view(c.me)).cash;
  const car = { kind: 'asset', label: '配達の車', from: '2027-02', to: '2027-02', amount: 9_500_000 };
  const r = ok(await c.service.cash.tryOut(c.me, { plans: [car] })).result;
  const tax = r.after.end.mid - r.before.end.mid + 10_450_000;
  assert.ok(tax > 0, `税込で出ていき、納める税は減る: ${tax}`);
  assert.ok(r.after.alert && r.after.lowest.on >= '2027-02-01');
  assert.equal(ok(await c.service.cash.view(c.me)).cash.plans.length, before.plans.length, '残らない');
  assert.match((await c.service.cash.tryOut(c.me, { late: [{ party: '知らない会社', days: 30 }] }) as { error: string }).error, /見つかりません/);
  const plan = ok(await c.service.cash.addPlan(c.me, car)).plan;
  const after = ok(await c.service.cash.view(c.me)).cash;
  assert.deepEqual([after.plans.length, after.lowest], [before.plans.length + 1, r.after.lowest]);
  ok(await c.service.cash.dropPlan(c.me, plan.id));
  assert.deepEqual(ok(await c.service.cash.view(c.me)).cash.lowest, before.lowest);
  assert.ok('error' in await c.service.cash.dropPlan(c.me, plan.id));
  c.ai.answers.push(['これからのお金の予定や「もしも」', { plans: [car], late: [] }]);
  assert.deepEqual(ok(await c.service.cash.tryOut(c.me, { text: '2 月に 950 万円の車を買ったら' })).result.after.end, r.after.end);
});

test('知らせは 1 日 1 度だけ計算し、同じことは 1 度だけ。理由と手を 3 つまで', async () => {
  const c = await buildSampleCompany({ scene: 'mid', today: '2026-12-20', startMonth: '2026-04' });
  const ctx = async (s: AccountingService) => ok(await (s as unknown as { deadlines: { deps: { open: (w: object) => Promise<object> } } }).deadlines.deps.open(c.me)) as never;
  assert.equal(await c.service.cash.notice(await ctx(c.service)), null, '足りている');
  assert.ok((await c.store.listCash(c.me.tenantId)).has('snap:2026-12'), '月の見込みを残す');
  ok(await c.service.cash.addPlan(c.me, { kind: 'asset', label: '店の改装', from: '2027-02', to: '2027-02', amount: 9_500_000 }));
  const fresh = () => new AccountingService(c.service.deps as never);
  const one = fresh();
  const n = await one.cash.notice(await ctx(one));
  assert.match(n!.title, /足りなくなります|下回る見込み/);
  assert.match(n!.body, /店の改装 10,450,000 円/);
  assert.match(n!.body, /先に延ばす/);
  assert.ok((n!.body.match(/^- /gm) ?? []).length <= 7);
  assert.equal(await one.cash.notice(await ctx(one)), null, '同じ日は計算しない');
  const two = fresh();
  assert.equal(await two.cash.notice(await ctx(two)), null, '立ち上げ直しても、同じことは知らせない');
  ok(await two.cash.setLine(c.me, 5_000_000));
  assert.ok(await two.cash.notice(await ctx(two)), '境目を変えたら、判断し直す');
  assert.deepEqual(ok(await two.cash.view(c.me)).cash.line, { amount: 5_000_000, own: true });
  ok(await two.cash.setLine(c.me, null));
  assert.equal(ok(await two.cash.view(c.me)).cash.line!.own, false);
  assert.ok('error' in await two.cash.setLine(c.me, -1));
});

test('借入の予定表を入れると、返済を元金と利息に分けて帳簿に入れ、予定と残りに出す', async () => {
  const c = await buildSampleCompany({ scene: 'mid', today: '2026-12-05', startMonth: '2026-04' });
  const list = rows('2026-04', 36, 50_000, 3_000);
  Object.assign(c.ai.image, { kind: 'loan', lender: '見本銀行', amount: 1_800_000, borrowedOn: '2026-03-27', rows: list.map((r) => [r.on, r.principal, r.interest, r.balance]) });
  const file = { bytes: new Uint8Array([1, 2, 3]), kind: 'pdf' as const, name: '返済予定表.pdf' };
  const r = ok(await c.service.cash.addLoan(c.me, file));
  assert.ok(r.loan && !r.replaced && r.reading.problem === '', JSON.stringify(r.reading.problem));
  const entry = (await c.store.listEntries(c.me.tenantId, { from: '2026-11-27', to: '2026-11-27' })).find((e) => e.lines.some((l) => l.accountId === 'long-loan'))!;
  assert.deepEqual(entry.lines.map((l) => [l.side, l.accountId.replace(/^bank-.*/, 'bank'), l.amount]), [['debit', 'long-loan', 50_000], ['debit', 'interest-expense', 3_000], ['credit', 'bank', 53_000]]);
  assert.equal(entry.reason, '返済の予定表の日と額');
  const v = ok(await c.service.cash.view(c.me)).cash;
  assert.deepEqual(v.needSchedule, []);
  const dec = v.months[0]!.items;
  assert.deepEqual(dec.filter((i) => i.group === 'loan').map((i) => [i.label, i.amount, i.sure]), [['見本銀行への返済', -53_000, 'decided']]);
  assert.ok(!dec.some((i) => /利息/.test(i.label)), '利息を 2 度数えない');
  assert.deepEqual([v.loans[0]!.left, v.loans[0]!.next!.on], [1_800_000 - 8 * 50_000, '2026-12-27']);
  assert.ok(ok(await c.service.cash.addLoan(c.me, file)).replaced, '同じ借入は差し替え');
  assert.equal((await c.store.listLoans(c.me.tenantId)).length, 1);
  const id = (await c.store.listLoans(c.me.tenantId))[0]!.id;
  assert.ok(await c.service.cash.loanFile(c.me, id));
  c.ai.image['amount'] = 9_000_000; for (const x of c.ai.image['rows'] as unknown[][]) x[3] = null;
  const bad = ok(await c.service.cash.addLoan(c.me, file));
  assert.equal(bad.loan, null);
  assert.match(bad.reading.problem, /合いません/);
  assert.equal((await c.store.listLoans(c.me.tenantId)).length, 1, '合わない予定表は残さない');
  ok(await c.service.cash.deleteLoan(c.me, id));
  assert.equal(await c.service.cash.loanFile(c.me, id), null);
});

test('返済の額が予定表と違えば、分けずに確認待ちにする', async () => {
  const c = await buildSampleCompany({ scene: 'mid', today: '2026-12-05', startMonth: '2026-04' });
  await c.store.addLoan(c.me.tenantId, loan({ rows: rows('2026-04', 24, 50_000, 3_500) }));
  await c.service.sync(c.me.tenantId);
  const e = (await c.store.listEntries(c.me.tenantId, { from: '2026-11-27', to: '2026-11-27' })).find((x) => /ヘンサイ|ﾍﾝｻｲ/.test(x.memo))!;
  assert.deepEqual([e.decided, e.reviewedAt], ['unknown', null]);
  assert.match(e.reason, /53,500 円）と額が違う/);
});

test('見られない人には何も出さず、見るだけの人は借入の書類を扱えない', async () => {
  const c = await company({});
  const other = { tenantId: 't1', userId: 'x' };
  const viewer = { tenantId: 't1', userId: 'ceo' };
  for (const r of [await c.service.cash.view(other), await c.service.cash.tryOut(other, { plans: [] }), await c.service.cash.addPlan(other, {}), await c.service.cash.setLine(other, 1), await c.service.cash.dropPlan(other, 'x')]) assert.ok('error' in r && Object.keys(r).length === 1);
  assert.ok(!('error' in await c.service.cash.view(viewer)));
  assert.ok('error' in await c.service.cash.addLoan(viewer, { bytes: new Uint8Array([1]), kind: 'pdf', name: 'a' }));
  assert.ok('error' in await c.service.cash.deleteLoan(viewer, 'x'));
  assert.equal(await c.service.cash.loanFile(viewer, 'x'), null);
});

// ---- データベース --------------------------------------------------------------------------------------

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('借入とお金の予定の置き場（PostgreSQL）: ほかの会社からは見えず、知らせの印は 1 人だけが取れる', { url: OWNER, migration: 314, ready: (c) => c.query('select due_on from bk_vouchers limit 0') }, async () => {
  const owner = new pg.Client({ connectionString: OWNER });
  await owner.connect();
  const [a, b] = [`t-cash-${randomUUID().slice(0, 8)}`, `t-cash-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP);
  try {
    await owner.query('insert into tenants (id, name, subdomain) values ($1, $1, $1), ($2, $2, $2)', [a, b]);
    const l = loan({ id: randomUUID() });
    await store.addLoan(a, l);
    assert.deepEqual(await store.listLoans(a), [l]);
    assert.deepEqual(await store.listLoans(b), []);
    assert.equal(await store.deleteLoan(b, l.id), false);
    await store.saveCash(a, 'line', { amount: 1 }, 'u');
    await store.saveCash(a, 'line', { amount: 2 }, 'u');
    assert.deepEqual([...(await store.listCash(a))], [['line', { amount: 2 }]]);
    assert.equal((await store.listCash(b)).size, 0);
    const first = { kind: 'short', on: '2027-02-01', gap: 1 };
    const taken = await Promise.all([store.swapCash(a, 'notice', null, first), store.swapCash(a, 'notice', null, first)]);
    assert.deepEqual(taken.sort(), [false, true]);
    assert.ok(await store.swapCash(a, 'notice', { gap: 1, on: '2027-02-01', kind: 'short' }, { ...first, gap: 2 }), '項目の順が違っても同じ');
    assert.equal(await store.swapCash(a, 'notice', first, { ...first, gap: 3 }), false);
    await store.deleteCash(a, 'notice');
    assert.equal((await store.listCash(a)).has('notice'), false);
    assert.ok(await store.deleteLoan(a, l.id));
  } finally {
    await owner.query('delete from tenants where id = any($1)', [[a, b]]).finally(() => owner.end());
    await (store as unknown as { pool?: { end(): Promise<void> } }).pool?.end();
  }
});
