/**
 * @file 勘定科目内訳明細書と法人事業概況説明書（仕様書 第58.19.3.1節）の単体テスト。額が決算書と合うこと、1 件ずつ書く決まり、会社の答えの受け取りと引き継ぎ、人ごとの給与を出さないこと。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CORP_ANSWERS, bkShiftMonth, type BkCorpView, type BkDetailId } from '@m2office/shared';
import { carryDetails, mergeDetail } from '../src/accounting/returns/corporate-details.js';
import { mergeOverview } from '../src/accounting/returns/corporate-overview.js';
import { ANSWERS, FILER, NONE, OPENING, TO, company, ok } from './accounting-company.js';

const sheet = (v: BkCorpView, id: BkDetailId) => v.details.find((s) => s.id === id)!;
const cells = (v: BkCorpView, id: BkDetailId, ...keys: string[]) => (sheet(v, id)?.rows ?? []).map((r) => keys.map((k) => r.cells[k] ?? ''));
const FRESH = { opening: { 'corporate-tax-payable': 0, retained: 4_000_000 } };
const NO_TAX = { ...OPENING, unpaid: NONE };

test('内訳明細書: 売掛金は 50 万円以上を相手ごとに並べ、ほかをまとめ、合計を決算書と合わせる', async () => {
  const c = await company({ ...FRESH, docs: [{ kind: 'invoice', status: 'issued', createdAt: '2026-01-01', party: { name: '株式会社 青空', address: '東京都港区 1-1' }, deliveryIds: [], lines: [], items: [], date: '2020-01-01' }] });
  ok(await c.service.returns.saveFiler(c.me, FILER));
  const sell = (party: string, amount: number) => c.add('2026-08-31', 'sales', amount, { party, lines: [{ side: 'debit', accountId: 'receivable', amount, tax: 'none' }, { side: 'credit', accountId: 'sales', amount, tax: 'none' }] });
  for (let n = 1; n <= 6; n += 1) await sell(`大口 ${n}`, 500_000 + n);
  await sell('株式会社青空', 300_000);
  await sell('小口商店', 200_000);
  await c.answer({ ...ANSWERS, opening: NO_TAX });
  let v = await c.view();
  const rows = cells(v, 'receivables', 'name', 'amount', 'memo');
  assert.equal(rows.length, 7, '50 万円以上が 5 件以上あれば、それだけを並べる');
  assert.deepEqual(rows[0], ['大口 6', 500_006, '']);
  assert.deepEqual(rows[6], ['その他', 500_000, '2 件の合計']);
  assert.equal(sheet(v, 'receivables').totals['amount'], 6 * 500_000 + 21 + 500_000);
  assert.equal(sheet(v, 'receivables').gaps, 6, '所在地の無い相手。まとめた行は数えない');
  assert.ok(v.notes.some((n) => n.includes('空いている欄')) && !v.todo.some((t) => t.includes('空いている')), '空いた欄は、申告を止めない');

  // 関係のある相手は、額によらず 1 件ずつ。所在地は、発行した請求書の宛先から入る
  const key = sheet(v, 'receivables').rows[0]!.key;
  v = await c.answer({ detail: { table: 'receivables', rows: [{ key, party: '大口 6', cells: { number: 'T1234567890123', amount: 1 } }] } });
  assert.equal(v.answers.details.parties['大口6']!['number'], 'T1234567890123');
  assert.deepEqual([cells(v, 'receivables', 'amount', 'number')[0], sheet(v, 'receivables').gaps], [[500_006, 'T1234567890123'], 5], '帳簿の額は直せない。番号があれば所在地は要らない');
});

test('内訳明細書: 5 件に満たなければ多い順に 5 件。借入金・地代家賃・棚卸・事業所・役員を、帳簿の額と合わせる', async () => {
  const c = await company(FRESH);
  ok(await c.service.returns.saveFiler(c.me, FILER));
  await c.add('2025-10-20', 'long-loan', 3_000_000, { direction: 'in', party: '青葉銀行' });
  await c.add('2025-10-21', 'officer-loan', 700_000, { direction: 'in', party: '青葉 太郎' });
  await c.add('2026-03-31', 'interest-expense', 60_000, { party: '青葉銀行' });
  await c.add('2026-01-31', 'rent', 1_200_000, { party: '大家不動産' });
  await c.add('2026-02-28', 'officer-pay', 2_000_000);
  await c.add('2026-02-28', 'salary', 1_500_000);
  await c.add('2026-04-30', 'misc-income', 120_000, { direction: 'in', party: '市役所', memo: '補助の金額' });
  await c.add('2026-04-30', 'misc-income', 30_000, { direction: 'in', party: '町内会' });
  const pay = { side: 'credit', accountId: 'withheld', tax: 'none' };
  await c.add('2026-09-30', 'professional', 100_000, { party: '例の事務所', memo: '報酬 源泉所得税', lines: [{ side: 'debit', accountId: 'professional', amount: 100_000, tax: 'none' }, { ...pay, amount: 10_210 }, { side: 'credit', accountId: 'cash', amount: 89_790, tax: 'none' }] });
  ok(await c.service.closing.answer(c.me, TO, { officerExcess: 0 }));
  await c.answer({ ...ANSWERS, opening: NO_TAX });
  await c.finish();
  let v = await c.view();
  assert.deepEqual(cells(v, 'borrowings', 'name', 'amount', 'interest'), [['青葉銀行', 3_000_000, 60_000], ['青葉 太郎', 700_000, '']]);
  assert.deepEqual(cells(v, 'rents', 'name', 'amount', 'from', 'to', 'kind'), [['大家不動産', 1_200_000, '2025-10-01', '2026-09-30', '家賃']]);
  assert.deepEqual(cells(v, 'gains', 'name', 'amount'), [['市役所', 120_000]], '10 万円に満たない相手は書かない');
  assert.deepEqual(cells(v, 'withheldTax', 'month', 'kind', 'amount'), [['2026-09', '3', 10_210]]);
  assert.deepEqual(cells(v, 'received', 'name', 'amount'), [['源泉所得税', 10_210]], '50 万円に満たなくても、源泉所得税は書く');
  assert.deepEqual(cells(v, 'officers', 'name', 'role', 'fixed'), [['青葉 太郎', '01', 2_000_000]], '役員が 1 人なら、役員報酬はその人の分');
  assert.equal(sheet(v, 'offices').totals['sales'], 30_000_000);

  // 2 人目の役員と、2 つ目の事業所。多すぎれば止める
  v = await c.answer({ detail: { table: 'officers', added: [{ role: '04', name: '青葉 花子', relation: '02', address: '東京都千代田区', full: '2', fixed: 500_000, employee: 100_000 }] } });
  assert.deepEqual([cells(v, 'officers', 'name', 'fixed'), v.todo.filter((t) => t.includes('⑭'))], [[['青葉 太郎', 1_500_000], ['青葉 花子', 500_000]], []]);
  v = await c.answer({ detail: { table: 'offices', added: [{ name: '支店', address: '東京都', manager: '次郎', business: '小売', sales: 40_000_000 }] } });
  assert.ok(v.todo.some((t) => t.startsWith('⑬')));
  v = await c.answer({ detail: { table: 'offices', added: [{ name: '支店', address: '東京都', manager: '次郎', business: '小売', sales: 10_000_000 }] } });
  assert.deepEqual([cells(v, 'offices', 'name', 'sales'), v.todo.some((t) => t.startsWith('⑬'))], [[['株式会社青葉商店', 20_000_000], ['支店', 10_000_000]], false]);

  await c.settle();
  const file = ok(await c.service.corporate.download(c.me, TO, 'xtx'));
  const xml = new TextDecoder().decode(file.bytes);
  const order = [...xml.matchAll(/<(HO[IK]\d{3}) VR=/g)].map((m) => m[1]);
  assert.deepEqual(order, [...order].sort(), '様式は、国税庁の決まりの順');
  for (const id of ['HOI010', 'HOI090', 'HOI100', 'HOI110', 'HOI130', 'HOI141', 'HOI150', 'HOI160', 'HOK010']) assert.ok(order.includes(id) || id === 'HOI010' || id === 'HOI090', id);
  for (const x of ['<HKC00100>3700000</HKC00100><HKC00200>60000</HKC00200>', '<ILB00020>2100000</ILB00020><ILB00030>2100000</ILB00030>', '<ILB00050>1400000</ILB00050>', '<HMC00200>30000000</HMC00200>', '<IAI01100>30000</IAI01100>', '<IAI02000>26000</IAI02000>', '<IAI02200>7616</IAI02200>', '<IAI02300>18384</IAI02300>', '<IAE04500>M2Office</IAE04500>', '<IAI02230>700</IAI02230><IAI02240>3000</IAI02240>']) assert.ok(xml.includes(x), x);
  assert.equal((xml.match(/<IAP20000>/g) ?? []).length, 12);
  assert.equal(new TextDecoder().decode(ok(await c.service.corporate.download(c.me, TO, 'pdf')).bytes.slice(0, 5)), '%PDF-');
  assert.ok(!JSON.stringify(c.audits).includes('青葉 花子'), '操作の記録に、役員の名前を残さない');

  // 次の年度: 役員と事業所は引き継ぎ、その年度だけの額と、確かめたことは落とす
  const next = bkShiftMonth(TO, 12);
  c.clock.now = '2027-11-01T01:00:00Z';
  const after = (await c.view(next)).answers;
  assert.deepEqual(after.details.rows.officers, [{ role: '04', name: '青葉 花子', relation: '02', address: '東京都千代田区', full: '2' }]);
  assert.deepEqual([after.overview.checked, after.details.rows.offices![0]!['sales']], [false, undefined]);
});

test('概況説明書: 給与からは、会社の合計と人数だけを使う', async () => {
  const run = (id: string, periodEnd: string) => ({ id, kind: 'monthly', payMonth: periodEnd.slice(0, 7), payDate: periodEnd, periodStart: periodEnd, periodEnd, status: 'paid', law: {}, warnings: [], checks: [] });
  const slip = (runId: string, employeeId: string, pay: number, tax: number) => ({ id: `${runId}${employeeId}`, runId, employeeId, employeeName: '見えてはいけない名前', gross: pay, deductions: tax, net: pay - tax, warnings: [], lines: [{ kind: 'pay', code: 'base', label: '基本給', amount: pay }, { kind: 'deduct', code: 'income-tax', label: '所得税', amount: tax }] });
  const c = await company({ ...FRESH, payroll: { runs: [run('r1', '2026-03-31'), run('r2', '2026-04-30')], slips: { r1: [slip('r1', 'e1', 300_000, 8_000), slip('r1', 'e2', 250_000, 6_000)], r2: [slip('r2', 'e1', 300_000, 8_000)] } } });
  await c.service.sync('t1');
  await c.answer({ ...ANSWERS, opening: NO_TAX, overview: { months: { '2026-03': { tax: 1, staff: 9 }, '2026-05': { staff: 3, tax: 5_000 } } } });
  const v = await c.view();
  const of = (m: string) => { const x = v.overview.months.find((y) => y.month === m)!; return [x.tax, x.staff]; };
  assert.deepEqual([of('2026-03'), of('2026-04'), of('2026-05')], [[14_000, 2], [8_000, 1], [null, null]]);
  assert.deepEqual([v.overview.autos.taxSalary, v.overview.autos.usePayroll], ['1', '1']);
  assert.match(v.overview.autos.summary!, /^売上高は 30,000 千円。営業利益は/);
  assert.ok(!JSON.stringify(v).includes('見えてはいけない'));
  assert.deepEqual(cells(v, 'withheldTax', 'month', 'kind', 'amount'), [['2026-03', '1', 14_000], ['2026-04', '1', 8_000]]);
});

test('内訳明細書と概況説明書の答えの受け取り: 読めない値と、帳簿の欄を捨てる', () => {
  const d = mergeDetail(DEFAULT_CORP_ANSWERS.details, { table: 'rents', rows: [{ key: 'a', party: '大家 不動産', cells: { amount: 5, use: 'あ'.repeat(40), from: '2026-02-30', address: '東京都', kind: '知らない', name: '別の名前' } }, { key: 'unknown', party: '', cells: { name: '貸主' } }], added: [{ use: 'x' }] });
  assert.deepEqual(d, { parties: { 大家不動産: { address: '東京都' } }, fills: { rents: { a: { use: 'あ'.repeat(10) }, unknown: { name: '貸主' } } }, rows: {} }, '帳簿の相手の名前は直せない。行を足せない表には足さない');
  assert.deepEqual(mergeDetail(d, { table: '__proto__', rows: [] }), d);
  assert.deepEqual(mergeDetail(d, { table: 'rents', rows: [{ key: 'a', party: '大家不動産', cells: { address: '', use: '' } }] }).parties, {}, '空にすると消える');
  const s = mergeDetail(d, { table: 'stock', added: [{ item: '本', quantity: '12.345', price: -1, amount: 1.5 }, { amount: 'x' }] });
  assert.deepEqual([s.rows.stock, carryDetails(s).rows], [[{ item: '本', quantity: 12.35 }], {}]);

  const o = mergeOverview(DEFAULT_CORP_ANSWERS.overview, { values: { holders: true, officers: '1.5', branches: 1000, wage: '9', opens: '25:00', closes: '18:30', sideRate1: 33.33, trade: ' 小売 ', 知らない: 1 }, months: { '2026-03': { tax: '', staff: 3 }, x: { tax: 1 } }, checked: 1 });
  assert.deepEqual(o, { values: { holders: '1', closes: '18:30', sideRate1: '33.3', trade: '小売' }, months: { '2026-03': { staff: 3 } }, checked: false });
});
