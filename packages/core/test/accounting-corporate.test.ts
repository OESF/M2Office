/**
 * @file 法人税の申告（仕様書 第58.19.3節）の単体テスト。国税庁の「申告書の書き方」の設例と 1 円まで突き合わせ、別表四と別表五(一)の検算が、いろいろな場合に合うことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BK_NO_LEVIES, type BkAsset, type BkCorpInterim, type BkCorpOpening, type BkLevies } from '@m2office/shared';
import { CORPORATE_TAX_RATES } from '../src/accounting/law/corporate-tax.js';
import { assetForms } from '../src/accounting/returns/corporate-assets.js';
import { carryLosses } from '../src/accounting/returns/carryback.js';
import { estimateTax, type EstimateMore } from '../src/accounting/tax-estimate.js';
import { corporateReturn, donationLimit, type CorpInput, type CorpResult } from '../src/accounting/returns/corporate.js';

const asset = (a: Partial<BkAsset>): BkAsset => ({ id: 'a', name: 'パソコン', kind: 'equipment', accountId: 'equipment', entryId: null, bookedAccountId: null, acquiredOn: '2026-04-10', serviceOn: '2026-04-10', cost: 1_500_000, method: 'lump3', legalYears: 4, lifeYears: 4, lifeCode: '', usedMonths: null, openingMonth: null, openingBook: null, manual: {}, disposal: null, note: '', createdAt: '', updatedAt: '', ...a });
const noOpening: BkCorpOpening = { unpaid: { ...BK_NO_LEVIES }, refund: { ...BK_NO_LEVIES }, incomeTaxRefund: 0, items: [] };
const noInterim: BkCorpInterim = { national: 0, local: 0, defense: 0, prefecture: 0, city: 0, business: 0 };
const same = (n: number) => ({ open: n, close: n });
const base: CorpInput = {
  from: '2026-04-01', to: '2027-03-31', months: 12, rates: CORPORATE_TAX_RATES[1]!, net: 600_000, dividend: 0, sales: 30_000_000, capital: same(10_000_000), surplus: same(0), legal: same(0), funds: [], retained: { open: 1_800_000, close: 2_400_000 },
  reserve: { open: 0, paid: 0, added: 150_000 }, interim: noInterim, levies: { prefecture: 0, city: 0, business: 0 }, opening: noOpening, paidAsCost: false, officerExcess: 0, entertainment: [{ name: '交際費', amount: 500_000, small: 0 }],
  late: { additional: 0, overdue: 0, localOverdue: 0, stamp: 0 }, fines: 0, adjustments: [], donations: [{ on: '2026-10-01', to: '町内会', address: '', purpose: '', kind: 'other', amount: 50_000 }], withheld: { income: 0, tax: 0 },
  losses: [{ from: '2025-04-01', to: '2026-03-31', amount: 100_000 }], totalShares: 200, shareholders: [{ name: '株主 一郎', address: '東京都千代田区', group: 1, relation: '01', shares: 200, company: false }], assets: assetForms([asset({})], '2027-03', 4, 12),
  wages: null, employees: 8, fund: 0, carryback: null,
};

test('国税庁の書き方の設例と、1 円まで同じになる', () => {
  const r = corporateReturn(base);
  const b = r.boxes;
  assert.equal(r.problem, '');
  assert.deepEqual([b['15:1'], b['15:3'], b['15:5'], b['4:4.a'], b['4:23.a']], [500_000, 500_000, 0, 150_000, 750_000]);
  assert.deepEqual([b['14-2:9'], b['14-2:10'], b['14-2:13'], b['14-2:14'], b['14-2:23']], [800_000, 20_000, 25_000, 11_250, 38_750]);
  assert.deepEqual([b['4:43.a'], b['4:43.b'], b['4:43.y'], b['4:44.a'], b['4:52.a']], [788_750, 750_000, 38_750, 100_000, 688_750]);
  assert.deepEqual([b['1:1'], b['1:2'], b['1:13'], b['1-2:74'], b['1:30'], b['1:31'], b['1:38'], b['1-1:50']], [688_750, 103_200, 103_200, 688_000, 103_000, 10_609, 10_600, 0]);
  assert.deepEqual([b['5-2:4.6'], b['5-1:27.d'], b['5-2b:41'], b['7-1:all.c']], [113_800, 113_800, 150_000, 0]);
  assert.deepEqual(r.total, { corporate: 103_200, local: 10_600, defense: 0, sum: 113_800 });
  assert.deepEqual([base.assets.pools[0]!.limit, base.assets.pools[0]!.booked, base.assets.pools[0]!.short], [500_000, 500_000, 0]);
});

/**
 * 税引前の利益などから、M2Office の決算のとおりに帳簿を作って、申告書を計算する。
 * 税額は種類ごとに、足りなければ未払に、納めすぎなら未収に立てる。
 */
function year(o: { pretax: number; levies?: Omit<BkLevies, 'corporate'>; opening?: BkCorpOpening; more?: Partial<CorpInput>; interim?: BkCorpInterim; retained?: number }): { r: CorpResult; input: CorpInput } {
  const interim = o.interim ?? noInterim;
  const levies = o.levies ?? { prefecture: 30_000, city: 80_000, business: 120_000 };
  const opening = o.opening ?? noOpening;
  const unpaid = opening.unpaid.corporate + opening.unpaid.prefecture + opening.unpaid.city + opening.unpaid.business;
  const paid = { corporate: interim.national + interim.local + interim.defense, prefecture: interim.prefecture, city: interim.city, business: interim.business };
  let corporate = 0;
  for (let n = 0; ; n += 1) {
    const due: BkLevies = { corporate, ...levies };
    const keys = Object.keys(due) as (keyof BkLevies)[];
    const added = keys.reduce((s, k) => s + Math.max(0, due[k] - paid[k]), 0);
    const net = o.pretax - keys.reduce((s, k) => s + due[k], 0) - (o.more?.paidAsCost ? unpaid : 0);
    const open = o.retained ?? 5_000_000;
    const input: CorpInput = { ...base, net, interim, levies, opening, donations: [], losses: [], entertainment: [], assets: assetForms([], '2027-03', 4, 12), ...o.more, retained: { open, close: open + net - (o.more?.dividend ?? 0) }, reserve: { open: o.more?.paidAsCost ? 0 : unpaid, paid: o.more?.paidAsCost ? 0 : unpaid, added } };
    const r = corporateReturn(input);
    const next = r.boxes['1:13']! + r.boxes['1:38']! + (r.boxes['1-1:57'] ?? 0);
    if (next === corporate || n > 9) return { r, input };
    corporate = next;
  }
}

test('中間・配当・罰金・延滞税・交際費の超えた分があっても、検算が合う', () => {
  const { r, input } = year({
    pretax: 20_000_000, interim: { national: 800_000, local: 80_000, defense: 0, prefecture: 20_000, city: 60_000, business: 90_000 },
    opening: { ...noOpening, unpaid: { corporate: 900_000, prefecture: 30_000, city: 90_000, business: 400_000 }, items: [{ label: '減価償却超過額', amount: 70_000 }] },
    more: { dividend: 1_000_000, fines: 30_000, late: { additional: 10_000, overdue: 4_000, localOverdue: 3_000, stamp: 600 }, entertainment: [{ name: '交際費', amount: 9_000_000, small: 200_000 }], adjustments: [{ label: '減価償却超過額', amount: 20_000, sign: 'sub', keep: true }, { label: '貸倒損失の否認', amount: 50_000, sign: 'add', keep: true }] },
  });
  assert.equal(r.problem, '');
  // 所得 = 税引前 − 前の年度の事業税 − 中間の事業税 ＋ この年度に費用にした事業税（未払の分）… を、別表四の外で確かめる
  const taxes = input.levies.business - input.interim.business;
  assert.equal(r.boxes['4:52.a'], 20_000_000 - input.levies.business + taxes - 400_000 + 30_000 + 17_600 + 800_000 - 20_000 + 50_000);
  assert.deepEqual(r.carry.items, [{ label: '減価償却超過額', amount: 50_000 }, { label: '貸倒損失の否認', amount: 50_000 }]);
  assert.equal(r.family, 2);
});

test('中間に納めすぎた税金が戻る年度と、その次の年度', () => {
  const interim = { national: 3_000_000, local: 300_000, defense: 50_000, prefecture: 100_000, city: 250_000, business: 900_000 };
  const first = year({ pretax: 4_000_000, interim });
  assert.equal(first.r.problem, '');
  assert.equal(first.r.boxes['4:52.a'], 4_000_000 - 900_000, '納めた事業税は、戻る分も含めて、納めた年度の損金');
  assert.ok(first.r.total.sum < 0);
  assert.equal(first.r.carry.refund.business, 780_000);
  assert.equal(first.r.boxes['5-1:31.d'], first.input.retained.close + first.input.reserve.added - Object.values(first.r.carry.refund).reduce((n, x) => n + x, 0) + first.r.carry.refund.corporate + first.r.carry.refund.prefecture + first.r.carry.refund.city - first.r.carry.unpaid.corporate - first.r.carry.unpaid.prefecture - first.r.carry.unpaid.city);
  const second = year({ pretax: 5_000_000, opening: first.r.carry, retained: first.input.retained.close });
  assert.equal(second.r.problem, '');
  assert.equal(second.r.boxes['4:52.a'], 5_000_000 + 780_000, '戻った事業税は、次の年度の益金');
});

test('赤字の年度は均等割だけになり、欠損金と戻る所得税を次の年度に引き継ぐ', () => {
  const a = year({ pretax: -3_000_000, levies: { prefecture: 20_000, city: 50_000, business: 0 }, more: { withheld: { income: 100_000, tax: 15_315 } } });
  assert.equal(a.r.problem, '');
  assert.equal(a.r.boxes['1:21'], 15_315);
  assert.equal(a.r.total.sum, -15_315);
  assert.deepEqual(a.r.losses, [{ from: '2026-04-01', to: '2027-03-31', amount: 3_000_000 - 15_315 }]);
  assert.equal(a.r.carry.incomeTaxRefund, 15_315);
  const b = year({ pretax: 10_000_000, opening: a.r.carry, retained: a.input.retained.close, more: { losses: [{ from: '2016-04-01', to: '2017-03-31', amount: 1_000_000 }, { from: '2017-04-01', to: '2018-03-31', amount: 2_000_000 }, ...a.r.losses] } });
  assert.equal(b.r.problem, '');
  assert.deepEqual(b.r.lossRows.map((x) => [x.from, x.used, x.next]), [['2017-04-01', 2_000_000, 0], ['2026-04-01', 2_984_685, 0]], '期限を過ぎたもの（2018 年 3 月までに始まった年度は 9 年）は使えず、古い順に引く');
  assert.equal(b.r.boxes['4:52.a'], 10_000_000 - 15_315 - 4_984_685);
});

test('赤字を前の年度に戻す: 還付請求書と別表の欄、次の年度に引き継ぐ額', () => {
  const before = { from: '2025-04-01', to: '2026-03-31', income: 4_000_000, tax: 590_000, withheld: 10_000, local: 61_800, defense: 0 };
  const loss = { pretax: -3_000_000, levies: { prefecture: 20_000, city: 50_000, business: 0 } };
  const a = year({ ...loss, more: { carryback: { amount: null, before } } });
  assert.equal(a.r.problem, '');
  assert.deepEqual(a.r.carryback, { ...before, loss: 3_000_000, used: 3_000_000, paid: 600_000, refund: 450_000, local: 46_350, defense: 0 }, '60 万円 × 300 万円 ÷ 400 万円。地方法人税は 10.3%');
  const b = a.r.boxes;
  assert.deepEqual([b['1:23'], b['1:43外'], b['1:24'], b['1:27'], b['7-1:now.a'], b['7-1:now.b'], b['7-1:now.c'], b['7-1:all.c'], b['R:15']], [450_000, 46_350, 0, 0, 3_000_000, 3_000_000, 0, 0, 450_000]);
  assert.equal(a.r.total.sum, 0, '申告書の納める額には入れない');
  assert.deepEqual(a.r.losses, [{ from: '2026-04-01', to: '2027-03-31', amount: 0, local: 3_000_000, back: 450_000 }], '法人税では繰り越さないが、事業税では全額を繰り越す');
  assert.equal(a.r.carry.incomeTaxRefund, 496_350);
  const part = year({ ...loss, more: { carryback: { amount: 1_000_000, before } } });
  assert.deepEqual([part.r.carryback!.refund, part.r.losses], [150_000, [{ from: '2026-04-01', to: '2027-03-31', amount: 2_000_000, local: 3_000_000, back: 150_000 }]]);
  assert.equal(part.r.boxes['1:27'], 2_000_000);
  const small = year({ ...loss, more: { carryback: { amount: null, before: { ...before, income: 1_000_000, local: 50_000 } } } });
  assert.deepEqual([small.r.carryback!.used, small.r.carryback!.refund, small.r.carryback!.local, small.r.losses[0]!.amount], [1_000_000, 600_000, 50_000, 2_000_000], '前の年度の所得と、納めた地方法人税までしか戻らない');

  // 次の年度。受け取った税金は益金にならず、事業税は全額の赤字で、法人税割は戻った法人税を引いて計算する
  const next = year({ pretax: 5_000_000, opening: a.r.carry, retained: a.input.retained.close, more: { losses: a.r.losses } });
  assert.equal(next.r.problem, '');
  assert.equal(next.r.boxes['4:52.a'], 5_000_000 - 496_350);
  assert.deepEqual(next.r.lossRows, [], '法人税で使える欠損金は無い');
  assert.deepEqual(next.r.losses, next.r.boxes['1:9']! >= 450_000 ? [] : [{ from: '2026-04-01', to: '2027-03-31', amount: 0, local: 0, back: 0 }]);
});

test('赤字を前の年度に戻した後の、事業税と法人税割の見込み', () => {
  const at = (more: Partial<EstimateMore>) => estimateTax({ startDay: '2026-04-01', months: 12, pretax: 5_000_000, officerExcess: 0, entertainmentOver: 0, answers: { fines: 0, businessTaxPaid: 0, carriedLoss: 0, capital: 10_000_000, employees: 5, local: { business: null, inhabitants: null, perCapita: null } }, more: { adjustments: [], donationOver: () => 0, withheldTax: 0, carriedLoss: 0, businessTaxPaid: null, tokyo: false, ...more } });
  const [plain, after] = [at({}), at({ businessLoss: 3_000_000, refundedTax: 450_000 })];
  const base = (v: typeof plain, label: string) => v.lines.find((x) => x.label.startsWith(label))?.base;
  assert.equal(after.levies.corporate, plain.levies.corporate, '国の税は変わらない');
  assert.deepEqual([base(plain, '事業税（年 400 万円まで）'), base(after, '事業税（年 400 万円まで）')], [4_000_000, 2_000_000]);
  assert.deepEqual([base(plain, '法人税割（都'), base(after, '法人税割（都')], [750_000, 300_000]);
  const many = [{ from: '2024-04-01', to: '2025-03-31', amount: 0, local: 1_000_000, back: 100_000 }, { from: '2025-04-01', to: '2026-03-31', amount: 500_000 }];
  assert.deepEqual(carryLosses(many, (x) => x.amount, 1_200_000, 60_000, () => false), [{ from: '2024-04-01', to: '2025-03-31', amount: 0, local: 0, back: 40_000 }, { from: '2025-04-01', to: '2026-03-31', amount: 500_000, local: 300_000 }], '事業税は古い赤字から使うので、新しい行の残りも法人税とずれる');
});

test('所得税の控除・防衛特別法人税・前の年度の税金を費用にした会社', () => {
  const { r } = year({ pretax: 60_000_000, opening: { ...noOpening, unpaid: { corporate: 900_000, prefecture: 30_000, city: 90_000, business: 400_000 } }, more: { paidAsCost: true, withheld: { income: 100_000, tax: 15_315 } } });
  assert.equal(r.problem, '');
  const tax = r.boxes['1:2']!;
  assert.equal(r.boxes['1:13'], Math.floor((tax - 15_315) / 100) * 100);
  assert.equal(r.boxes['1-1:49'], Math.floor((tax - 5_000_000) / 1000) * 1000);
  assert.equal(r.boxes['1-1:50'], Math.floor((r.boxes['1-1:49']! * 4) / 100));
  assert.equal(r.boxes['5-2:5.5'], 900_000);
});

test('寄附金: 特定公益増進法人の枠は、一般の枠と別に使う', () => {
  const g = donationLimit([{ on: '', to: '', address: '', purpose: '', kind: 'public', amount: 1_000_000 }, { on: '', to: '', address: '', purpose: '', kind: 'designated', amount: 300_000 }, { on: '', to: '', address: '', purpose: '', kind: 'other', amount: 200_000 }], 8_500_000, 10_000_000, 12);
  // 所得 1,000 万円: 一般 (25 万 + 2.5 万) ÷ 4 = 68,750、特別 (62.5 万 + 3.75 万) ÷ 2 = 331,250
  assert.deepEqual([g.general, g.extra, g.over], [68_750, 331_250, 1_500_000 - 300_000 - 68_750 - 331_250]);
});

test('別表十六: 定額法・定率法・改定償却率・少額の特例を、台帳の償却費と同じ額で書く', () => {
  const f = assetForms([
    asset({ id: '1', name: '内装', kind: 'building-fixture', method: 'straight', lifeYears: 15, cost: 3_000_000, acquiredOn: '2026-07-01', serviceOn: '2026-07-01' }),
    asset({ id: '2', name: '車', kind: 'vehicle', method: 'declining', lifeYears: 6, cost: 2_000_000, acquiredOn: '2022-04-01', serviceOn: '2022-04-01' }),
    asset({ id: '3', name: 'いす', method: 'special', cost: 350_000 }),
    asset({ id: '4', name: '捨てた机', method: 'straight', cost: 350_000, acquiredOn: '2024-04-01', serviceOn: '2024-04-01', disposal: { on: '2026-09-01', kind: 'scrap', amount: 0, accountId: null } }),
    asset({ id: '5', name: '土地', kind: 'land', method: 'none', cost: 9_000_000, lifeYears: null }),
  ], '2027-03', 4, 12);
  assert.equal(f.stop, '');
  const [s, d] = [f.straight[0]!, f.declining[0]!];
  assert.deepEqual([s.calc, s.amount, s.rate, s.short], [150_750, 150_750, '0.067', 0]);
  // 200 万円・6 年の定率法: 3 年で 593,482 円まで減り、4 年目（197,629 < 198,220）から改定償却率。5 年目も同じ額
  assert.deepEqual([d.revised, d.revisedRate, d.revisedCalc, d.amount, d.guaranteed, d.book], [593_482, '0.334', 198_222, 198_222, 198_220, 197_038]);
  assert.equal(f.small, 350_000);
  const short = assetForms([asset({ name: '内装', kind: 'building-fixture', method: 'straight', lifeYears: 15, cost: 3_000_000, acquiredOn: '2026-07-01', serviceOn: '2026-07-01' })], '2027-03', 4, 9);
  assert.deepEqual([short.straight[0]!.rate, short.straight[0]!.limit, short.straight[0]!.amount], ['0.051', 153_000, 150_750], '9 か月の年度は、月割りした率の端数を切り上げる');
});

test('賃上げの控除と共済: 別表六(二十四)・付表一・六(六)・十(八)がつながり、地方法人税にも及ぶ', () => {
  const pay = (total: number) => ({ total, filled: 0, kept: 0 });
  const wages: CorpInput['wages'] = { from: '2026-04-01', to: '2027-03-31', months: 12, founded: false, use: true, now: pay(25_200_000), before: { ...pay(24_000_000), months: 12 }, certified: false, carried: [{ from: '2024-04-01', to: '2025-03-31', amount: 200_000 }] };
  const plain = year({ pretax: 12_000_000 }).r;
  const { r } = year({ pretax: 12_000_000, more: { wages, fund: 2_400_000 } });
  const b = r.boxes;
  assert.deepEqual([plain.problem, r.problem], ['', '']);
  assert.deepEqual([b['6-24:7'], b['6-24:22'], b['6-24:40'], b['6-24:42'], b['6-24:45'], b['6-24:48'], b['6-24:51']], [0.05, 1_200_000, 360_000, Math.floor(b['1:2']! / 5), 360_000, Math.floor(b['1:2']! / 5) - 360_000, Math.floor(b['1:2']! / 5)]);
  assert.deepEqual([b['6-6:5'], b['1:3'], b['1:9'], b['1:28']], [b['6-24:51'], b['6-24:51'], b['1:2']! - b['6-24:51']!, b['1:9']]);
  assert.equal(b['1:31'], Math.floor(Math.floor(b['1:9']! / 1000) * 1000 * 0.103), '地方法人税は、控除の後の法人税額にかかる');
  assert.deepEqual([b['10-8:26'], b['10-8:27'], r.wage!.next], [2_400_000, 2_400_000, [{ from: '2024-04-01', to: '2025-03-31', amount: 200_000 - b['6-24:48']! }]]);
  assert.deepEqual(r.sheets.find((s) => s.id === 'T')!.rows.map((x) => x.no).filter((x) => /007|374/.test(x)), ['00701', '00702', '00374'], '適用額明細書');
  assert.ok(!plain.sheets.some((s) => s.id.startsWith('6-')), '使わなければ付けない');
});
