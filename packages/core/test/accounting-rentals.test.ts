/**
 * @file 不動産所得の計算の単体テスト（仕様書 第61.22.5節）。事業と不動産の分け方・青色申告特別控除の分け合い・土地の利息・貸している規模・家賃の消費税・仕訳の印・申告のデータ。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BK_RENTAL_ALL, bkIsBalance, type BkEntry, type BkLease, type BkPropertyStatement, type BkRental, type BkRentalMark } from '@m2office/shared';
import { line } from '../src/accounting/posting.js';
import { askRentals, parseLease } from '../src/accounting/rentals-ai.js';
import { asksRental, canMarkRental, guessRental, landInterest, pastKey, readRental, rentalScale, rentAt, rentChecks, rentTax, splitRent } from '../src/accounting/rentals.js';
import { secondSheet } from '../src/accounting/returns/income-sheets.js';
import { buildIncomeXtx } from '../src/accounting/returns/income-xtx.js';
import { bothStatements, rentalResults, rentGaps, splitProperty, type PropertyInput } from '../src/accounting/sole-property.js';
import { blueDeductions } from '../src/accounting/sole-statement.js';
import { RENTAL_ACCOUNTS, rentalCase, rentalInput } from './income-xtx-fixture.js';

const byId = new Map(RENTAL_ACCOUNTS.map((a) => [a.id, a]));
const box = (p: BkPropertyStatement, no: string): number => p.pages[0]!.fields.find((f) => f.no === no)!.amount;
const table = (p: BkPropertyStatement, id: string) => p.pages.flatMap((x) => x.tables).find((t) => t.id === id)!;
const made = (i: PropertyInput) => { const r = bothStatements(i); return { ...r, p: r.made.property! }; };
const lease = (o: Partial<BkLease> = {}): BkLease => ({ id: 'l1', tenant: '架空 借主', room: '', use: 'home', area: null, from: '2025-04', to: null, rents: [{ from: '2025-04', amount: 70_000 }], keyMoney: 70_000, deposit: 140_000, ...o });
const rental = (o: Partial<BkRental> = {}): BkRental => ({ id: 'r1', name: '架空荘', kind: 'apartment', address: '東京都架空区 1-1', count: 4, leases: [lease()], assetIds: [], loan: null, active: true, sort: 1, ...o });
const entry = (party: string, lines: BkEntry['lines'], o: Partial<BkEntry> = {}): BkEntry => ({ id: 'e1', no: 1, date: '2026-05-10', party, memo: '', source: 'bank', sourceId: '', decided: 'ai', reason: '', adjusting: false, voucherId: null, reviewedAt: null, voidedAt: null, createdBy: 'acc', createdAt: '', updatedAt: '', lines, ...o }) as BkEntry;
const rent = (party: string, amount = 70_000) => entry(party, [...line('debit', 'bank', amount), ...line('credit', 'rental-income', amount)]);
const paid = (party: string, accountId = 'repair') => entry(party, [...line('debit', accountId, 30_000), ...line('credit', 'bank', 30_000)]);

test('事業と不動産: 2 つの決算書の、収入・費用・所得を足すと、どの例でも帳簿の 1 年と 1 円まで同じになる', () => {
  for (const filing of ['blue', 'white'] as const) for (const o of [{}, { only: true }, { many: true }, { loss: true }, { only: true, loss: true }]) {
    const i = rentalInput(filing, o);
    const { split, made: m, p } = made(i);
    for (const r of i.trial.rows.filter((x) => !bkIsBalance(x.section))) {
      const of = (rows: typeof i.trial.rows) => rows.filter((x) => x.accountId === r.accountId).reduce((n, x) => n + x.closing, 0);
      assert.equal(of(split.property.trial.rows) + (split.only ? 0 : of(split.business.trial.rows)), r.closing, `${filing} ${JSON.stringify(o)} ${r.accountId}`);
    }
    assert.equal(p.before + (m.business ? m.income + m.deduction.amount : 0), i.trial.profit, `${filing} ${JSON.stringify(o)}`);
    assert.equal(rentalResults(i.rentals, split).reduce((n, r) => n + r.profit, 0), p.before, '物件ごとの収支の計も同じ');
  }
});

test('不動産用の決算書: 様式の欄に入る。30% だけ不動産の電気代は、その分だけ。月別の売上にも不動産の分は入らない', () => {
  const { made: m, p } = made(rentalInput('blue'));
  assert.deepEqual(['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑱', '⑲', '⑳', '㉑', '㉒', '㉓', '㉔'].map((n) => box(p, n)), [1_260_000, 50_000, 12_000, 1_322_000, 90_000, 30_000, 150_000, 440_000, 200_000, 1_010_000, 312_000, 0, 312_000, 312_000, 0, 0]);
  const [a, b] = table(p, 'rent-income').rows;
  assert.deepEqual([a!['kind'], a!['place'], a!['year'], a!['before'], a!['monthly'], a!['note'], a!['renewal'], a!['deposit']], ['アパート', '東京都架空区 10-1 101', 660_000, 50_000, 60_000, '7 月から', 50_000, 100_000]);
  assert.deepEqual([b!['year'], b!['before'], b!['monthly'], b!['other']], [600_000, null, 50_000, 12_000]);
  const months = m.pages.flatMap((x) => x.tables).find((t) => t.id === 'monthly')!;
  assert.equal(months.rows.reduce((n, r) => n + Number(r['sales'] ?? 0), 0), 6_000_000);
  const white = made(rentalInput('white')).p;
  assert.deepEqual(['①', '④', '⑤', '㋑', '㋺', '㋩', '⑫', '⑬', '⑭', '⑮'].map((n) => box(white, n)), [1_260_000, 62_000, 1_322_000, 90_000, 30_000, 150_000, 1_010_000, 312_000, 0, 312_000]);
});

test('青色申告特別控除: 枠は 1 つで不動産から先に引く。赤字は無いものとし、小さな規模で事業の黒字が無ければ 10 万円まで', () => {
  const answers = { ...rentalInput('blue').answers, etax: true };
  const of = (business: number | null, property: number | null, scale = false) => { const d = blueDeductions(2026, { business, property, scale }, answers); return [d.property, d.business]; };
  assert.deepEqual(of(4_000_000, 300_000), [300_000, 350_000]);
  assert.deepEqual(of(4_000_000, 900_000), [650_000, 0]);
  assert.deepEqual(of(200_000, -500_000), [0, 200_000]);
  assert.deepEqual(of(-100_000, 900_000, true), [650_000, 0]);
  assert.deepEqual(of(null, 900_000), [100_000, 0]);
  assert.deepEqual(of(null, 900_000, true), [650_000, 0]);
  assert.deepEqual(of(null, 40_000), [40_000, 0]);
});

test('土地の利息: 借りたお金は先に建物に充てる。赤字のうち土地の分は、ほかの所得から引けない（△100 と 90 なら △10）', () => {
  assert.equal(landInterest(rental({ loan: { total: 40_000_000, building: 30_000_000 } }), 2_000_000), 500_000);
  assert.equal(landInterest(rental({ loan: { total: 20_000_000, building: 30_000_000 } }), 2_000_000), 0, '建物の代金より少ない借入');
  assert.equal(landInterest(rental({ kind: 'land' }), 90), 90);
  assert.equal(landInterest(rental(), 90), null, '分からなければ、推測しない');
  const loss = made(rentalInput('blue', { loss: true })).p;
  assert.deepEqual([loss.income, loss.landInterest, loss.declared], [-1_488_000, 500_000, -988_000]);
  // 土地の分が赤字より大きければ、申告書に書く所得は 0
  const i = rentalInput('blue', { loss: true });
  i.rentals[0]!.loan = { total: 40_000_000, building: 4_000_000 };
  const all = made(i).p;
  assert.deepEqual([all.landInterest, all.declared], [1_800_000, 0]);
  i.rentals[0]!.loan = null;
  const unknown = made(i).p;
  assert.ok(unknown.lacks.some((x) => /借りた額/.test(x)), unknown.lacks.join());
});

test('貸している規模: 5 棟か 10 室から事業としての規模。答えがあれば従う。小さければ家族の給与を経費にしない', () => {
  const of = (list: BkRental[], a: 'auto' | 'business' | 'small' = 'auto') => rentalScale(list, a);
  assert.deepEqual([of([rental({ count: 9 })]).business, of([rental({ count: 10 })]).business, of([rental({ kind: 'house', count: 5 })]).business, of([rental({ count: 10, active: false })]).business], [false, true, true, false]);
  assert.equal(of([rental({ count: 4 }), rental({ kind: 'house', count: 3 })]).near, true);
  assert.equal(of([rental({ count: 1 })], 'business').business, true);
  const i = rentalInput('blue', { only: true });
  const e = { ...entry('', [...line('debit', 'family-salary', 200_000), ...line('credit', 'cash', 200_000)], { source: 'payroll', date: '2026-06-25' }), id: 'fam' };
  i.entries.push(e);
  i.trial = { ...i.trial, profit: i.trial.profit - 200_000, rows: [...i.trial.rows, { ...i.trial.rows.find((r) => r.accountId === 'taxes')!, accountId: 'family-salary', name: '専従者給与', opening: 0, debit: 200_000, credit: 0, closing: 200_000 }] };
  const small = made(i).p;
  assert.deepEqual([small.before, box(small, '⑳')], [342_000, 0]);
  i.rentals[0]!.count = 10;
  const big = made(i).p;
  assert.deepEqual([big.before, box(big, '⑳')], [142_000, 200_000]);
});

test('貸借対照表: 事業もあれば一般用に合わせて 1 つ、不動産だけなら不動産用の 4 ページ。どちらも左右が合う', () => {
  const both = made(rentalInput('blue'));
  assert.equal(both.p.pages.some((x) => x.tables.some((t) => t.id === 'balance')), false);
  const own = both.made.pages.at(-1)!.tables.find((t) => t.id === 'balance')!;
  assert.equal(own.total!['assetClose'], own.total!['debtClose']);
  assert.equal(own.rows.find((r) => r['debtLabel'] === '青色申告特別控除前の所得金額')!['debtClose'], 4_929_999 + 312_000, '両方の所得の計');
  const only = made(rentalInput('blue', { only: true }));
  assert.deepEqual([only.made.business, only.made.pages, only.p.only], [false, [], true]);
  const sheet = table(only.p, 'balance');
  assert.equal(sheet.total!['assetClose'], sheet.total!['debtClose']);
  assert.equal(sheet.rows.find((r) => r['debtLabel'] === '青色申告特別控除前の所得金額')!['debtClose'], 342_000);
  assert.ok(sheet.rows.some((r) => /敷金/.test(String(r['debtLabel'])) && r['debtClose'] === 200_000), '預かった敷金が負債に出る');
});

test('決まっていない仕訳: 事業の分として数え、見分けを求める。家賃の科目は、印が無くても不動産の分', () => {
  const i = rentalInput('blue');
  i.marks = [];
  const s = splitProperty(i);
  assert.equal(s.property.trial.rows.find((r) => r.accountId === 'rental-income')!.closing, 1_260_000);
  assert.equal(s.property.trial.rows.some((r) => r.accountId === 'repair'), false);
  assert.ok(s.loose.some((e) => e.party === '架空工務店'));
  assert.ok(!s.loose.some((e) => e.party === '架空 借主1'));
});

test('家賃の確かめ: 契約の額より入金が少ない人だけを、前の月までの分で出す', () => {
  const i = rentalInput('blue');
  assert.deepEqual(rentGaps(i, splitProperty(i)), []);
  i.rentals[0]!.leases[1]!.rents[0]!.amount = 55_000;
  assert.deepEqual(rentGaps(i, splitProperty(i)).map((g) => [g.tenant, g.expected, g.received]), [['架空 借主2', 660_000, 600_000]]);
  i.today = '2026-07';
  assert.deepEqual(rentGaps(i, splitProperty(i)), [], '年の途中は、まだ来ていない月を数えない');
  assert.deepEqual(rentChecks([rental({ leases: [lease({ to: '2026-02' })] })], new Map([['l1', 70_000]]), '2026-01', '2026-06').map((g) => g.expected), [140_000], '出た後の月は数えない');
});

test('家賃の消費税と分け方: 住まいと土地は非課税、店と駐車場は課税。初めの入金は、契約の額と合うときだけ家賃・礼金・敷金に分ける', () => {
  assert.deepEqual([rentTax({ kind: 'apartment' }, lease()), rentTax({ kind: 'apartment' }, lease({ use: 'other' })), rentTax({ kind: 'shop' }, undefined), rentTax({ kind: 'parking' }, undefined), rentTax({ kind: 'land' }, undefined), rentTax({ kind: 'house' }, lease({ use: 'mixed' }))], ['exempt', 'standard', 'standard', 'standard', 'exempt', null]);
  const l = lease({ from: '2026-04', rents: [{ from: '2026-04', amount: 70_000 }, { from: '2026-10', amount: 72_000 }], keyMoney: 50_000, deposit: 100_000 });
  assert.deepEqual([rentAt(l, '2026-03'), rentAt(l, '2026-04'), rentAt(l, '2026-11')], [0, 70_000, 72_000]);
  assert.deepEqual(splitRent(l, 220_000, '2026-03'), { rent: 70_000, keyMoney: 50_000, deposit: 100_000 });
  assert.deepEqual(splitRent(l, 72_000, '2026-11'), { rent: 72_000, keyMoney: 0, deposit: 0 });
  const even = lease({ from: '2026-04', rents: [{ from: '2026-04', amount: 70_000 }], keyMoney: 70_000, deposit: 140_000 });
  assert.deepEqual(splitRent(even, 280_000, '2026-03'), { rent: 70_000, keyMoney: 70_000, deposit: 140_000 }, '家賃 4 か月分とも読める額でも、契約どおりに分ける');
  assert.equal(splitRent(even, 140_000, '2026-03'), null, '家賃と礼金とも、敷金だけとも読める額は分けない');
  assert.equal(splitRent(l, 123_456, '2026-04'), null, '合わない額は、推測で分けない');
});

test('仕訳の印: 覚え・借りている人の名前・前と同じ相手の順に決める。決められなければ聞く', () => {
  const clues = { rentals: [rental(), rental({ id: 'r2', name: '架空ビル', kind: 'shop', leases: [lease({ id: 'l2', tenant: '架空商店', use: 'other' })] })], accounts: byId, rules: new Map(), past: new Map() };
  assert.deepEqual([guessRental(rent('カクウ　シャクヌシ'), clues)?.target, guessRental(rent('架空 借主'), clues)?.leaseId, guessRental(rent('架空商店'), clues)?.target], [undefined, 'l1', 'r2']);
  const e = paid('架空工務店');
  assert.equal(guessRental(e, clues), null);
  const past = new Map([[pastKey(e, byId), { target: 'r2', leaseId: '', pct: 50, by: 'user' as BkRentalMark['by'] }]]);
  assert.deepEqual([guessRental(e, { ...clues, past })?.target, guessRental(e, { ...clues, past })?.pct], ['r2', 50]);
  const rules = new Map([['架空工務店', { key: '架空工務店', name: '架空工務店', target: '', leaseId: '', pct: 100 }]]);
  assert.equal(guessRental(e, { ...clues, past, rules })?.target, '', '覚えが先');
  assert.deepEqual([asksRental(e, byId), asksRental({ ...e, source: 'payroll' }, byId), canMarkRental({ ...e, source: 'opening' }, byId), canMarkRental(entry('', [...line('debit', 'bank', 1), ...line('credit', 'cash', 1)]), byId)], [true, false, false, false]);
});

test('物件を受け取る: 読める形だけ。駐車場の用途は住まいにせず、契約の日の逆転とローンの額を確かめる', () => {
  const ok = readRental({ kind: 'parking', address: '東京都架空区 2-2', leases: [{ tenant: '架空 花子', rents: [{ amount: 8_000 }] }, { tenant: '架空 次郎', rents: [] }] }, undefined, new Set(), 3) as BkRental;
  assert.deepEqual([ok.name, ok.count, ok.leases[0]!.use, ok.sort], ['東京都架空区 2-2', 2, 'other', 3]);
  const bad = (o: object) => readRental({ kind: 'house', name: '架空の家', ...o }, undefined, new Set(['a1']), 1);
  assert.match(String(bad({ kind: 'castle' })), /種類/);
  assert.match(String(bad({ leases: [{ from: '2026-05', to: '2026-04' }] })), /始まりと終わり/);
  assert.match(String(bad({ loan: { total: 0, building: 0 } })), /借りた額/);
  assert.deepEqual((bad({ assetIds: ['a1', 'x'] }) as BkRental).assetIds, ['a1']);
});

test('推論: 見分けは番号で選ばせ、知らない番号は「分からない」にする。契約書は、家賃と共益費をプログラムが足す', async () => {
  const q = (key: string, party: string) => ({ key, party, memo: '', account: '修繕費', income: false, amount: 1, count: 1, date: '2026-05-01' });
  const llm = { name: 'gemini', complete: async () => ({ text: JSON.stringify({ rows: [{ n: 0, target: 'R2', why: '所在地' }, { n: 1, target: 'business' }, { n: 2, target: 'common' }, { n: 3, target: 'R9' }, { n: 9, target: 'R1' }] }), tokensUsed: 1 }) } as never;
  const got = await askRentals(llm, [q('a', 'A'), q('b', 'B'), q('c', 'C'), q('d', 'D')], [rental(), rental({ id: 'r2' })], { notes: [], examples: [] });
  assert.deepEqual(['a', 'b', 'c', 'd'].map((k) => got.get(k)!.target), ['r2', '', BK_RENTAL_ALL, null]);
  const r = parseLease('```json\n{"lease": true, "kind": "apartment", "name": "架空荘", "address": "東京都架空区 1-1", "room": "101", "use": "home", "area": "30.25㎡", "tenant": "架空 太郎", "from": "2026-04-01", "to": "2028-03-31", "rent": "65,000円", "common": 5000, "keyMoney": null, "deposit": 130000}\n```')!;
  assert.deepEqual([r.rent, r.from, r.to, r.area, r.keyMoney, r.deposit], [70_000, '2026-04', '2028-03', 30.25, null, 130_000]);
  assert.equal(parseLease('{"lease": false, "rent": 1}'), null);
  assert.equal(parseLease('読めません'), null);
});

test('確定申告: 第一表のウと③・控除の計、第二表の事業税の 2 つの欄、不動産用の様式が入る。不動産だけの人に事業の欄を書かない', () => {
  const both = rentalCase('blue');
  const b = both.result.boxes;
  assert.deepEqual([b['ア'], b['ウ'], b['1'], b['3'], both.books.blueDeduction], [6_000_000, 1_322_000, 4_591_999, 0, 650_000]);
  const xml = buildIncomeXtx(both);
  for (const t of ['KOA210-1', 'KOA220-1', 'KOA220-2', 'KOA220-3']) assert.ok(xml.includes(`<${t}`), t);
  assert.ok(!xml.includes('<KOA220-4'), '事業もある人の貸借対照表は、一般用に 1 つ');
  assert.match(xml, /<AMF01510>312000<\/AMF01510>/);
  assert.match(xml, /<AMF01540>312000<\/AMF01540><AMF01550>338000<\/AMF01550>/);
  assert.match(xml, /<ABI00170>312000<\/ABI00170>/);
  const only = rentalCase('blue', { only: true });
  const one = buildIncomeXtx(only);
  assert.deepEqual([only.result.boxes['ア'], only.result.boxes['1'], only.result.boxes['3']], [undefined, undefined, 242_000]);
  assert.ok(!one.includes('<KOA210') && one.includes('<KOA220-4'));
  const loss = rentalCase('white', { loss: true });
  assert.match(buildIncomeXtx(loss), /<ABI00150>-1488000<\/ABI00150>/);
  assert.equal(loss.result.boxes['3'], -988_000);
  const rows = secondSheet(loss.answers, loss.books, loss.result, 2026).flatMap((s) => s.rows.map((r) => r.label));
  assert.ok(rows.includes('損益通算の特例適用前の不動産所得'));
});
