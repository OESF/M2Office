/**
 * @file 個人事業の期限の単体テスト（仕様書 第61.12節、ADR-0206）。所得税の期限の日・休みの日・要るかの境目と、個人の消費税の中間申告。
 *
 * 見られる人・知らせる相手・置き場の決まりは `accounting-income-service.test.ts`。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BkDeadlineKind, BkDeadlineSaved } from '@m2office/shared';
import { NO_DEADLINE, buildDeadlines, consumptionInterims, stageOf, type DeadlineFacts } from '../src/accounting/deadlines.js';
import { blueDue, buildIncomeDeadlines, monthsLater, type IncomeDeadlineFacts } from '../src/accounting/sole-deadlines.js';

const facts = (o: Partial<IncomeDeadlineFacts> = {}): IncomeDeadlineFacts => ({
  today: '2027-02-01', returns: [{ year: 2026, due: '2027-03-15', transferOn: '2027-04-23', filed: null }], priorTax: null, filing: 'blue', openedOn: null, family: { undeclared: false, over: false }, saved: new Map(), ...o,
});
const find = (f: IncomeDeadlineFacts, kind: BkDeadlineKind) => buildIncomeDeadlines(f).map((r) => r.item).filter((i) => i.kind === kind);

test('確定申告: 休みの日なら次の平日。青色なら控除が減ること・振替納税の日を添え、出した日が入れば済む', () => {
  const [i] = find(facts(), 'income-return');
  assert.deepEqual([i!.date, i!.by, i!.state, i!.owner], ['2027-03-15', '2027-03-15', 'open', true]);
  assert.match(i!.miss, /10 万円に減ります/);
  assert.match(i!.notes.join(), /4 月 23 日/);
  assert.doesNotMatch(find(facts({ filing: 'white' }), 'income-return')[0]!.miss, /特別控除/);
  // 引き継ぐ赤字があれば、そのことを先に伝える
  const [loss] = find(facts({ returns: [{ year: 2026, due: '2027-03-15', transferOn: '', filed: null, loss: true }] }), 'income-return');
  assert.match(loss!.miss, /繰り越せるはずの赤字/);
  assert.match(loss!.notes[0]!, /納める税金が無くても、期限までに必ず/);
  // 2026 年 3 月 15 日は日曜
  assert.equal(find(facts({ today: '2026-02-01', returns: [{ year: 2025, due: '2026-03-15', transferOn: '', filed: null }] }), 'income-return')[0]!.date, '2026-03-16');
  const [done] = find(facts({ returns: [{ year: 2026, due: '2027-03-15', transferOn: '', filed: '2027-02-20' }] }), 'income-return');
  assert.deepEqual([done!.state, done!.on, done!.marks], ['done', '2027-02-20', false]);
  const [late] = find(facts({ today: '2027-03-16' }), 'income-return');
  assert.equal(late!.state, 'late');
  assert.match(late!.next, /すぐに申告書を出して/);
});

test('予定納税: 前の年の申告納税額が 15 万円以上のときだけ、2 回。休みの日なら次の平日', () => {
  assert.deepEqual(find(facts({ priorTax: 149_900 }), 'prepay'), []);
  assert.deepEqual(find(facts({ priorTax: null }), 'prepay'), []);
  const two = find(facts({ priorTax: 150_000 }), 'prepay');
  assert.deepEqual(two.map((i) => [i.key, i.date, i.title]), [['prepay:2027-07', '2027-08-02', '所得税の予定納税（第 1 期）'], ['prepay:2027-11', '2027-11-30', '所得税の予定納税（第 2 期）']]);
  assert.match(two[0]!.notes[0]!, /50,000 円/);
  assert.match(find(facts({ priorTax: 200_000 }), 'prepay')[0]!.notes[0]!, /66,600 円/, '100 円未満は切り捨てた目安');
});

test('青色申告の申請: 白色の人は 3 月 15 日。1 月 16 日以後の開業は 2 か月。延びると確かめられないので、休みの日なら前の平日を示す', () => {
  assert.deepEqual([blueDue(2027, null), blueDue(2027, '2027-01-15'), blueDue(2027, '2027-01-16'), blueDue(2027, '2027-12-31')], ['2027-03-15', '2027-03-15', '2027-03-16', '2028-02-29']);
  assert.deepEqual([monthsLater('2026-12-31', 2), monthsLater('2027-11-10', 2)], ['2027-02-28', '2028-01-10']);
  assert.deepEqual(find(facts(), 'blue'), [], '青色申告で、前から事業をしている人には出さない');
  assert.deepEqual(find(facts({ filing: 'white' }), 'blue').map((i) => i.date), ['2027-03-15']);
  const [i] = find(facts({ today: '2028-01-10', filing: 'white', returns: [] }), 'blue');
  assert.deepEqual([i!.date, i!.by], ['2028-03-15', '2028-03-15']);
  const [sunday] = find(facts({ today: '2026-02-01', filing: 'white', returns: [] }), 'blue');
  assert.deepEqual([sunday!.date, sunday!.by], ['2026-03-15', '2026-03-13']);
});

test('開業届: 2026 年からの開業に、その年の確定申告の期限で出す', () => {
  assert.deepEqual(find(facts({ openedOn: '2026-05-01' }), 'opening').map((i) => [i.key, i.date]), [['opening:2026-12', '2027-03-15']]);
  assert.deepEqual(find(facts({ openedOn: '2025-12-31' }), 'opening'), []);
});

test('専従者給与の届出: 見つけた日にすぐ 1 度、3 月 15 日の前にも知らせる。白色申告には出さない', () => {
  const f = facts({ today: '2026-06-01', family: { undeclared: true, over: false } });
  const [r] = buildIncomeDeadlines(f).filter((x) => x.item.kind === 'family');
  assert.deepEqual([r!.item.date, stageOf(r!, '2026-06-01')], ['2027-03-15', 1]);
  assert.match(r!.item.why, /2 か月以内/);
  assert.match(find(facts({ family: { undeclared: false, over: true } }), 'family')[0]!.why, /すぐに変更の届出/);
  assert.deepEqual(find({ ...f, filing: 'white' }, 'family'), []);
  const saved = new Map<string, BkDeadlineSaved>([['family:2027-12', { ...NO_DEADLINE, status: 'done', on: '2026-05-30' }]]);
  assert.deepEqual(find({ ...f, family: { undeclared: false, over: false }, saved }, 'family').map((i) => i.state), ['done'], '済んだものは取り消せるように残す');
});

test('帳簿の期限: 個人では法人だけのものを出さず、「年」と呼ぶ。年 11 回の中間申告は、1〜3 月分が 5 月末', () => {
  assert.deepEqual(consumptionInterims(60_000_000, 12, '2027-01', true).map((i) => i.on), ['2027-05-31', '2027-05-31', '2027-05-31', '2027-06-30', '2027-07-31', '2027-08-31', '2027-09-30', '2027-10-31', '2027-11-30', '2027-12-31', '2028-01-31']);
  assert.deepEqual(consumptionInterims(1_000_000, 12, '2027-01', true).map((i) => i.on), ['2027-08-31']);
  const f: DeadlineFacts = {
    today: '2027-02-01', startMonth: 1, sole: true, firstYear: false, settings: { taxpayer: 'taxable', taxRule: 'general' }, returns: [{ kind: 'consumption-return', to: '2026-12', due: '2027-03-31', filed: null }],
    prior: { to: '2026-12', months: 12, corporate: { value: null, source: '' }, consumption: { value: 1_000_000, source: 'books' } }, consumptionExtended: false, property: { 2028: { count: 1, cost: 300_000, names: ['机'] } }, propertyGap: false,
    officerPay: false, blue: false, better: null, food: null, foodInterim: null, measures: [], saved: new Map([['simple:2027-12', { ...NO_DEADLINE, watch: { tax: null } }]]),
  };
  const items = buildDeadlines(f).map((r) => r.item);
  assert.deepEqual(items.map((i) => [i.kind, i.date]), [['consumption-return', '2027-03-31'], ['consumption-interim', '2027-08-31'], ['simple', '2027-12-31'], ['property', '2028-01-31']]);
  assert.doesNotMatch(JSON.stringify(items), /年度|設立/);
});
