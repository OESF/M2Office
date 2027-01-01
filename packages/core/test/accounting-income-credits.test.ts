/**
 * @file 確定申告の、税額から引く控除と赤字の単体テスト（仕様書 第61.22.2節・第61.22.3節、ADR-0240）。住宅ローン控除（2 年目から）・寄附の税額控除・青色の赤字の繰り越しと第四表。
 * 国税庁の令和 8 年分の記載例と 1 円まで合うこと、限度と年数の境目、引き方の選び方、書類の読み取り、秘書との会話を確かめる。名前はすべて架空。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BK_HOUSING_PART, DEFAULT_INCOME_ANSWERS, type BkIncomeAnswers, type BkIncomeHousing } from '@m2office/shared';
import { housingClause, housingRow } from '../src/accounting/law/housing-loan.js';
import { INCOME_TAX_R8 as R8 } from '../src/accounting/law/income-tax-2026.js';
import { calcHousing, housingBalance, housingTodo, livingPercent } from '../src/accounting/returns/income-housing.js';
import { housingDay } from '../src/accounting/returns/income-housing-proof.js';
import { carryBack, carryLoss, lossesAfter } from '../src/accounting/returns/income-loss.js';
import { applyProofs } from '../src/accounting/returns/income-proofs.js';
import { clauseText, detailSheets } from '../src/accounting/returns/income-sheets.js';
import { changeIncome } from '../src/accounting/returns/income-talk.js';
import { calcIncomeTax, type IncomeTaxInput } from '../src/accounting/returns/income-tax.js';
import { buildIncomeXtx } from '../src/accounting/returns/income-xtx.js';
import { GIFTS, HOUSING, LOSSES, caseOf } from './income-xtx-fixture.js';

const answers = (o: Partial<BkIncomeAnswers> = {}): BkIncomeAnswers => ({ ...structuredClone(DEFAULT_INCOME_ANSWERS), birthDate: '1980-05-10', ...o });
const calc = (o: Partial<BkIncomeAnswers> = {}, income = 6_000_000, more: Partial<IncomeTaxInput> = {}) => calcIncomeTax({ law: R8, answers: answers(o), business: { sales: 20_000_000, income, family: 0, blueDeduction: 650_000 }, withheld: 0, ...more });
const [LOAN] = HOUSING.loans;
const home = (o: Partial<BkIncomeHousing> = {}): BkIncomeHousing => ({ ...HOUSING, owners: [], house: { ...BK_HOUSING_PART, price: 60_000_000, area: 100, living: 100 }, land: null, loans: [{ ...LOAN!, scope: 'house', original: 60_000_000, balance: 55_000_000 }], ...o });
const gift = (credit: BkIncomeAnswers['gifts'][number]['credit'], amount: number): BkIncomeAnswers['gifts'][number] => ({ to: `架空の寄附先 ${credit ?? '市'}`, kind: credit ? 'other' : 'furusato', amount, on: '2026-05-01', address: '架空県架空市 1', credit });
const tags = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]!.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());

test('住宅ローン控除: 国税庁の記載例と 1 円まで合う（代金・持分・贈与・残高・割合・控除額）', () => {
  // 記載例①: 家 2,200 万円・土地 2,800 万円。残高 2,150 万円と 2,750 万円。限度 5,000 万円・0.7%
  const one = calcHousing(home({
    movedIn: '2024-11-01', type: 'certified', deal: 'build', young: true, house: { ...BK_HOUSING_PART, price: 22_000_000, area: 150, living: 150 }, land: { ...BK_HOUSING_PART, price: 28_000_000, area: 300, living: 300 },
    loans: [{ ...LOAN!, scope: 'house', original: 22_000_000, balance: 21_500_000 }, { ...LOAN!, scope: 'land', original: 28_000_000, balance: 27_500_000 }],
  }), 2026)!;
  assert.deepEqual([one.row.no, one.own, one.columns.house?.amount, one.columns.land?.amount, one.balance, one.amount], [1, 50_000_000, 21_500_000, 27_500_000, 49_000_000, 343_000]);
  // 記載例②: 家 3,000 万円から補助金 45 万円を引き、持分 3 分の 2・贈与 500 万円。控除の対象の残高 5,333,600 円
  const two = calcHousing(home({ house: { price: 30_000_000, subsidy: 450_000, gift: 5_000_000, area: 110, living: 110, share: [2, 3] }, loans: [{ ...LOAN!, scope: 'house', original: 9_000_000, balance: 5_333_600 }] }), 2026)!;
  assert.deepEqual([two.house.net, two.house.mine, two.house.own, two.balance, two.amount], [29_550_000, 19_700_000, 14_700_000, 5_333_600, 37_300]);
});

test('住宅ローン控除: 住み始めた年・家の種類・買い方・消費税で、限度と率が決まる。受けられる年数を過ぎたら計算しない', () => {
  const row = (movedIn: string, type: BkIncomeHousing['type'], deal: BkIncomeHousing['deal'], o: Partial<BkIncomeHousing> = {}) => { const r = housingRow(home({ movedIn, type, deal, ...o })); return r && [r.no, r.limit / 10_000, r.perMille, r.years]; };
  assert.deepEqual(row('2024-06-01', 'certified', 'new', { young: true }), [1, 5000, 7, 13]);
  assert.deepEqual(row('2025-06-01', 'certified', 'new'), [1, 4500, 7, 13]);
  assert.deepEqual(row('2024-06-01', 'zeh', 'build'), [3, 3500, 7, 13]);
  assert.deepEqual(row('2024-06-01', 'other', 'new'), [5, 2000, 7, 10]);
  assert.deepEqual(row('2023-06-01', 'other', 'resale'), [5, 3000, 7, 13]);
  assert.deepEqual(row('2023-06-01', 'zeh', 'used'), [3, 3000, 7, 10]);
  assert.deepEqual(row('2022-03-01', 'other', 'build', { tax: 'ten', contractedOn: '2021-09-30' }), [6, 4000, 10, 13], '契約の時期で決まる特例');
  assert.deepEqual(row('2022-03-01', 'other', 'build', { tax: 'ten', contractedOn: '2021-10-01' }), [5, 3000, 7, 13]);
  assert.deepEqual(row('2022-03-01', 'other', 'new', { tax: 'ten', contractedOn: '2021-11-30' }), [6, 4000, 10, 13]);
  assert.deepEqual([row('2019-06-01', 'other', 'new', { tax: 'eight' }), row('2019-06-01', 'other', 'used', { tax: 'none' })], [[5, 4000, 10, 10], [5, 2000, 10, 10]]);
  assert.equal(row('2016-12-31', 'other', 'new', { tax: 'eight' }), null);
  const used = home({ deal: 'used', type: 'other', movedIn: '2022-02-01' });
  assert.deepEqual([calcHousing(used, 2022), calcHousing(used, 2031)?.amount, calcHousing(used, 2032)], [null, 140_000, null]);
});

test('住宅ローン控除: 店つきの家は住まいの分だけ、90% 以上なら全部。借り換えは前の残高の分だけ', () => {
  assert.deepEqual([[100, 89.9], [100, 90], [120.5, 90.38], [3, 1]].map(([area, living]) => livingPercent({ area: area!, living: living! })), [89.9, 100, 75.1, 33.4]);
  assert.equal(livingPercent({ area: 200, living: 178 }), 89);
  const shop = calcHousing(home({ house: { ...BK_HOUSING_PART, price: 30_000_000, area: 100, living: 60 }, loans: [{ ...LOAN!, scope: 'house', balance: 20_000_000 }] }), 2026)!;
  assert.deepEqual([shop.columns.house?.living, shop.balance, shop.amount], [60, 12_000_000, 84_000]);
  // 家と土地で割合が違えば、代金で分けてから掛ける
  const both = calcHousing(HOUSING, 2026)!;
  assert.deepEqual([both.columns.both?.living, both.columns.house?.living, both.balance, both.amount], [null, 75.1, 17_939_358, 125_500]);
  assert.equal(housingBalance({ ...LOAN!, original: 22_000_000, refinanced: 20_000_000, balance: 11_000_000 }), 10_000_000);
  assert.equal(housingBalance({ ...LOAN!, original: 18_000_000, refinanced: 20_000_000, balance: 11_000_000 }), 11_000_000);
});

test('住宅ローン控除: 税額から引き、納める税金より多い分は戻らない。所得が上限を超えた年は、わけを伝えて引かない', () => {
  const r = calc({ housing: home({ loans: [{ ...LOAN!, scope: 'house', balance: 20_000_000 }] }) });
  const plain = calc();
  assert.deepEqual([r.boxes['35'], r.boxes['42']], [140_000, plain.boxes['42']! - 140_000]);
  const small = calc({ housing: home() }, 1_500_000).boxes;
  assert.deepEqual([small['35'], small['42'], small['44']], [280_000, 0, 0]);
  const rich = calc({ housing: home() }, 20_000_001);
  assert.deepEqual([rich.boxes['35'], rich.housing], [undefined, null]);
  assert.match(rich.warnings[0]!, /20,000,000 円を超える/);
  assert.match(calc({ housing: home({ house: { ...BK_HOUSING_PART, price: 30_000_000, area: 45, living: 45 } }) }, 10_000_001).warnings[0]!, /10,000,000 円を超える/, '50 平方メートル未満の家');
  // 年末調整で引かれていれば、源泉徴収票の額を使い、計算明細書は付けない
  const slip = { kind: 'salary' as const, payer: '架空商会', address: '', pay: 3_000_000, tax: 0, social: 0, life: 0, earthquake: 0, housing: 98_000, housingOn: '2023-04-10' };
  const paid = caseOf('blue', false, { slips: [slip] });
  assert.deepEqual([paid.result.boxes['35'], paid.result.housing, clauseText(paid.answers, paid.result)], [98_000, null, '令和5年4月10日居住開始']);
  const x = buildIncomeXtx(paid);
  assert.deepEqual([tags(x, 'ABB00650'), tags(x, 'ABB00647'), x.includes('<KOB130'), tags(x, 'ABF00000')], [['98000'], ['1'], false, ['令和5年4月10日居住開始']]);
});

test('住宅ローン控除: 1 年目は止め、足りない答えは暮らしの言葉で聞く。第二表の印', () => {
  assert.match(housingTodo(home({ movedIn: '2026-04-01' }), 2026)[0]!, /1 年目の申告は、まだ作れません/);
  assert.deepEqual(housingTodo(HOUSING, 2026), []);
  const left = housingTodo(home({ type: null, movedIn: '2022-04-01', tax: 'ten', loans: [{ ...LOAN!, balance: null, certifiedOn: null }] }), 2026).join('／');
  assert.match(left, /家の種類（認定住宅など）・契約の日を入れて/);
  assert.match(left, /架空銀行 本店.*2026 年 12 月 31 日の残高・残高の証明書の日付/);
  assert.match(housingTodo(home({ house: { ...BK_HOUSING_PART, price: 1, area: 100, living: 49 } }), 2026).join(), /半分に足りない/);
  assert.match(housingTodo(home({ movedIn: '2017-04-01', tax: 'ten' }), 2027).join(), /10 年が過ぎています/);
  const clause = (o: Partial<BkIncomeHousing>) => housingClause(home(o));
  assert.equal(clause({ type: 'certified', movedIn: '2024-11-01' }), '（認）令和6年11月1日居住開始');
  assert.equal(clause({ type: 'other', movedIn: '2019-04-30', tax: 'eight' }), '平成31年4月30日居住開始（特）');
  assert.equal(clause({ type: 'other', movedIn: '2019-10-02', tax: 'ten' }), '令和元年10月2日居住開始（特特）');
  assert.equal(clause({ type: 'other', movedIn: '2022-03-01', deal: 'build', tax: 'ten', contractedOn: '2021-09-30', house: { ...BK_HOUSING_PART, price: 1, area: 45, living: 45 } }), '令和4年3月1日居住開始（特特特）');
});

test('寄附: 納める税金が少ない方を選び、差額を返す。人が決めた引き方は変えない', () => {
  // 所得 600 万円・税率 20%。政党 30% と 40% の税額控除の方が、所得から引く 20% より得
  const r = calc({ gifts: [gift('party', 102_000)] });
  assert.deepEqual([r.ways.party, r.credits.party?.before, r.boxes['36'], r.boxes['29']], ['credit', 30_000, 30_000, 0]);
  assert.equal(r.better.party, 30_000 - 20_000);
  const fixed = calc({ gifts: [gift('party', 102_000)], giftWays: { party: 'deduct', npo: 'auto', public: 'auto' } });
  assert.deepEqual([fixed.ways.party, fixed.boxes['29'], fixed.boxes['36'], fixed.better.party], ['deduct', 100_000, undefined, -10_000]);
  // 所得が大きく税率 45% なら、所得から引く方が得
  assert.equal(calc({ gifts: [gift('npo', 1_002_000)] }, 60_000_000).ways.npo, 'deduct');
  assert.deepEqual(calc({ gifts: [gift(null, 50_000)] }).credits, {});
  // 同じ額なら、所得から引く方（書類が少ない）
  assert.equal(calc({ gifts: [gift('npo', 1_000)] }).ways.npo, 'deduct');
});

test('寄附: 所得の 40%・税額の 25%・2,000 円の限度を、公益 → 認定 NPO → 政党の順に分け合う', () => {
  const ways = { party: 'credit', npo: 'credit', public: 'credit' } as const;
  const r = calc({ gifts: [gift('public', 600_000), gift('npo', 500_000), gift('party', 2_000_000)], giftWays: ways }, 5_000_000);
  const { public: p, npo, party } = r.credits;
  const tax = r.boxes['32']!;
  const quarter = Math.floor(tax / 400) * 100;
  assert.deepEqual([p!.floor, npo!.floor, party!.floor, p!.other, npo!.other, party!.other], [2_000, 0, 0, 0, 600_000, 1_100_000]);
  assert.deepEqual([p!.amount, npo!.rest, npo!.amount], [Math.min(239_200, quarter), quarter - p!.amount, Math.min(200_000, quarter - p!.amount)], '公益と認定 NPO は、25% の限度を分け合う');
  assert.deepEqual([party!.usable, party!.before, party!.amount], [900_000, 270_000, Math.min(270_000, quarter)], '所得の 40%（200 万円）の残りまで');
  assert.equal(r.boxes['36'], p!.amount + npo!.amount + party!.amount);
});

test('赤字: 古い年から引き、3 年を過ぎた残りは消える。今年の赤字は青色だけ繰り越す', () => {
  const some = carryLoss(600_000, LOSSES, 2026, true);
  assert.deepEqual([some.used, some.next, some.sheet], [600_000, [{ year: 2024, amount: 200_000 }, { year: 2025, amount: 200_000 }], true]);
  const all = carryLoss(1_000_000, LOSSES, 2026, true);
  assert.deepEqual([all.used, all.next, all.sheet], [1_000_000, [], false], '所得が残らなくても、引ききれたら第四表は要らない');
  const none = carryLoss(-400_000, LOSSES, 2026, true);
  assert.deepEqual([none.used, none.next], [0, [{ year: 2024, amount: 300_000 }, { year: 2025, amount: 200_000 }, { year: 2026, amount: 400_000 }]]);
  assert.deepEqual(carryLoss(-400_000, [], 2026, false).next, []);
  // 出した控えから、次の年に引き継ぐ
  assert.deepEqual(lossesAfter({ on: '2027-03-01', boxes: none.boxes }, 2026), none.next);
});

test('赤字: 控除の境目は、繰り越しを引く前と後を使い分ける。赤字の年は第四表を出し、要らない欄を書かない', () => {
  const med: BkIncomeAnswers['medical'] = { kind: 'medical', notice: { listed: 0, paid: 0, covered: 0 }, bills: [{ person: '架空 太一', payee: '架空医院', kind: 'care', item: '', paid: 200_000, covered: 0 }], effort: null, effortBy: '' };
  const r = calc({ medical: med, gifts: [gift(null, 900_000)] }, 3_000_000, { losses: [{ year: 2025, amount: 1_500_000 }] });
  assert.deepEqual([r.boxes['12'], r.boxes['62'], r.boxes['28'], r.boxes['29'], r.total, r.after], [1_500_000, 1_500_000, 125_000, 598_000, 3_000_000, 1_500_000], '医療費の 5% と寄附の 40% は、引いた後の所得で見る');
  assert.equal(r.boxes['25'], calc({}, 3_000_000).boxes['25'], '基礎控除は、引く前の所得で見る');
  const loss = calc({ medical: med, gifts: [gift(null, 50_000)], social: [{ label: '国民年金', amount: 200_000 }] }, -2_000_000).boxes;
  assert.deepEqual([loss['67'], loss['81'], loss['82'], loss['32'], loss['12'], loss['31'], loss['13'], loss['28'], loss['29']], [-2_000_000, -2_000_000, -2_000_000, 0, undefined, undefined, undefined, undefined, undefined]);
  // 給与から引いても残る赤字だけを繰り越す
  const pay = { kind: 'salary' as const, payer: '架空商会', address: '', pay: 2_000_000, tax: 40_000, social: 0, life: 0, earthquake: 0, housing: 0, housingOn: null };
  const mixed = calc({ slips: [pay] }, -2_000_000);
  assert.deepEqual([mixed.boxes['next0'], mixed.boxes['53']], [2_000_000 - mixed.boxes['6']!, 40_000], '引かれた税金は戻る');
});

test('赤字の繰戻し: 前の年の税金からの目安。前の年が赤字か、青色でなければ 0', () => {
  const last = calc({}, 6_000_000).boxes;
  const back = carryBack(R8, last, 1_000_000);
  assert.ok(back > 0 && back <= last['44']!);
  assert.equal(carryBack(R8, last, 100_000_000), last['44']);
  assert.deepEqual([carryBack(R8, { ...last, 59: 0 }, 1_000_000), carryBack(R8, { 59: 650_000 }, 1_000_000)], [0, 0]);
});

test('e-Tax のデータ: 第四表・住宅ローンの明細書と証明書の中身・寄附の明細書を、決まった順に入れる', () => {
  const names = (xml: string) => [...xml.matchAll(/<(KO[AEB]\d{3}) VR=/g)].map((m) => m[1]);
  const full = buildIncomeXtx(caseOf('blue', false, { housing: HOUSING, gifts: GIFTS }));
  assert.deepEqual(names(full), ['KOA020', 'KOA210', 'KOB130', 'KOB200', 'KOB200', 'KOB920', 'KOB930', 'KOE040', 'KOE070', 'KOE080']);
  assert.deepEqual([tags(full, 'HAM00015'), tags(full, 'HAM00020'), tags(full, 'HAS20100'), tags(full, 'HAG00005')], [['4'], ['125500'], ['125500'], ['2']], '二面の、同じ欄にも書く。一部のローンだけが、銀行から直接');
  assert.deepEqual([tags(full, 'IHI00000'), tags(full, 'IHE00010'), tags(full, 'IHF00040'), tags(full, 'IHF00050')], [['架空銀行 本店'], ['21500000'], ['35'], ['0']], '証明書の要るローンだけ');
  assert.deepEqual([tags(full, 'IGC00030'), tags(full, 'BTC00080').length], [['架空市'], 4], '税額から引く寄附は、所得から引く方の明細に入れない');
  assert.match(tags(full, 'ABF00000')[0]!, /^（認）令和5年4月10日居住開始、措法41の18、措法41の18の2、措法41の18の3$/);

  const i = caseOf('blue', false, { losses: LOSSES }, -3_000_000);
  const x = buildIncomeXtx(i);
  assert.deepEqual([tags(x, 'ABA00253'), tags(x, 'ABN00030'), tags(x, 'ABP00020'), tags(x, 'ABP00500'), tags(x, 'ABP00870'), tags(x, 'ABP01240'), tags(x, 'ABP01360')], [['1'], ['-3000000'], ['-3000000'], ['500000'], [], ['300000'], ['200000']]);
  assert.deepEqual([tags(x, 'ABP00320'), tags(x, 'ABB00410'), x.includes('<KOE040')], [['5 5'], [], false]);
  const sheets = detailSheets(i.answers, i.result, 2026);
  assert.ok(sheets.some((s) => s.title === '第四表　損失額の計算'));
  assert.ok(!buildIncomeXtx(caseOf('blue', false)).includes('KOA020-4'));
});

const proofs = (docs: Record<string, unknown>[], cur: Partial<BkIncomeAnswers> = {}) => applyProofs(answers(cur), { docs, myNumber: false }, { year: 2026, owner: '架空 太一', law: R8, books: { filing: 'blue', sales: 0, income: 0, family: 0, blueDeduction: 0, withheld: [], workers: [] } });
const DETAIL = { type: 'housing_detail', name: '架空 太一', year: '令和7年分', movedIn: '令和5年4月10日', houseType: 'energy', deal: 'new', taxRate: '10', joint: false, extensionCost: null, house: { price: 24_000_000, subsidy: 600_000, area: '120.50', living: '90.38㎡', share: '3/4' }, land: { price: 20_000_000, area: 150, living: 112.5, share: '3/4' } };
const BALANCE = { type: 'housing_balance', name: '架空 太一', year: '令和8年', lender: '株式会社架空銀行', address: '東京都架空区 9', scope: 'both', balance: '21,500,000円', original: 25_000_000, borrowedOn: '令和5年4月5日', from: '令和5年5月', to: '令和40年4月', certifiedOn: '令和8年11月1日', joint: false };

test('書類の読み取り: 前の年の明細書から家のことを、銀行の証明書から残高を入れる。もう入っている答えは変えない', () => {
  const r = proofs([DETAIL, BALANCE]);
  const h = r.answers.housing!;
  assert.deepEqual([h.movedIn, h.type, h.deal, h.house.price, h.house.area, h.house.living, h.house.share, h.land?.living], ['2023-04-10', 'energy', 'new', 24_000_000, 120.5, 90.38, [3, 4], 112.5]);
  assert.deepEqual(h.loans, [{ scope: 'both', lender: '株式会社架空銀行', address: '東京都架空区 9', original: 25_000_000, borrowedOn: '2023-04-05', from: '2023-05', to: '2058-04', balance: 21_500_000, certifiedOn: '2026-11-01', refinanced: null, direct: false }]);
  assert.deepEqual([r.read.done.length, r.read.skipped], [2, []]);
  // 次の年は、残高だけが入る
  const next = proofs([BALANCE], { housing: { ...h, loans: [{ ...h.loans[0]!, balance: null, certifiedOn: null }] } });
  assert.deepEqual([next.answers.housing!.loans.length, next.answers.housing!.loans[0]!.balance], [1, 21_500_000]);
  const again = proofs([{ ...DETAIL, house: { ...DETAIL.house, price: 99 } }, BALANCE], { housing: h });
  assert.equal(again.answers.housing!.house.price, 24_000_000);
  assert.match(again.read.check[0]!, /家の代金が、もう入っている答えと違います/);
  assert.match(again.read.skipped[0]!, /もう入っています/);
});

test('書類の読み取り: 連帯債務・増改築・2 つの控除は「当てはまるもの」で止める。ほかの人の書類と、違う年の残高は入れない', () => {
  for (const d of [{ ...DETAIL, joint: true }, { ...DETAIL, extensionCost: '3,000,000 円' }, { ...BALANCE, joint: true }]) { const r = proofs([d], { checked: true }); assert.deepEqual([r.answers.specials, r.answers.checked, r.answers.housing], [['housing'], false, null]); }
  assert.match(proofs([{ ...DETAIL, name: '架空 春子' }]).read.skipped[0]!, /架空 春子さんのもの/);
  assert.match(proofs([{ ...BALANCE, year: '令和7年' }]).read.skipped[0]!, /2025 年分/);
  assert.equal(proofs([{ ...BALANCE, balance: null }]).answers.housing, null);
  const slip = { type: 'salary', name: '架空 太一', payer: '架空商会', address: '', year: '令和8年分', pay: 5_000_000, tax: 0, social: 0, life: 0, earthquake: 0, housing: 80_000, housingFull: '120,000', housingOn: '5年4月10日' };
  const one = proofs([{ ...slip, housingOn: '令和5年4月10日' }]).answers;
  assert.deepEqual([one.slips[0]!.housing, one.slips[0]!.housingOn, one.specials], [120_000, '2023-04-10', []], '引ききれなかった分があれば、引ける額の全部を使う');
  assert.deepEqual(['5年4月10日', '5 年 4 月 10 日', '5.4.10', '31年3月1日', '2023年4月10日', '', null].map(housingDay), ['2023-04-10', '2023-04-10', '2023-04-10', '2019-03-01', '2023-04-10', null, null], '元号の無い欄');
  for (const [kinds, special] of [[['住(特)'], []], [['認', ''], []], [null, []], [['住', '増'], ['housing']], [['増'], ['housing']], [['震(特)'], ['housing']]] as const) assert.deepEqual(proofs([{ ...slip, housingKinds: kinds }]).answers.specials, special, JSON.stringify(kinds));
  const g = proofs([{ type: 'gift', year: null, total: null, items: [{ to: '架空党', on: '2026/5/1', amount: 10_000, kind: 'other', credit: 'party' }, { to: '架空市', on: '2026/5/2', amount: 10_000, kind: 'furusato', credit: 'constructor' }] }]).answers.gifts;
  assert.deepEqual(g.map((x) => x.credit), ['party', null]);
});

test('秘書との会話: 年末の残高・繰り越した赤字・寄附の引き方。足りなければ聞き、前の年の申告から引き継いだ赤字は変えない', () => {
  const books = { filing: 'blue' as const, sales: 0, income: 0, family: 0, blueDeduction: 0, withheld: [], workers: [] };
  const tell = (a: BkIncomeAnswers, args: Record<string, unknown>, lossFiled = false) => changeIncome(a, args, { year: 2026, books, lossFiled });
  const ask = (a: BkIncomeAnswers, args: Record<string, unknown>, filed = false): string => { const r = tell(a, args, filed); assert.ok('ask' in r, JSON.stringify(r)); return r.ask; };
  assert.match(ask(answers(), { item: 'housing_balance', amount: 1 }), /控除証明書.*写真/);
  const a = answers({ housing: HOUSING });
  assert.match(ask(a, { item: 'housing_balance', amount: 20_000_000 }), /どのローンのことですか（架空銀行 本店・架空信用金庫）/);
  const r = tell(a, { item: 'housing_balance', name: '架空銀行', amount: 20_000_000 });
  assert.ok('answers' in r);
  assert.deepEqual([r.answers.housing!.loans[0]!.balance, r.before], [20_000_000, '架空銀行 本店の年末の残高 21,500,000 円']);
  assert.match(ask(answers(), { item: 'loss', amount: 1_000_000 }), /2023 年から 2025 年/);
  const l = tell(answers(), { item: 'loss', amount: 1_000_000, loss_year: 2025 });
  assert.deepEqual('answers' in l && l.answers.losses, [{ year: 2025, amount: 1_000_000 }]);
  assert.match(ask(answers(), { item: 'loss', amount: 1, loss_year: 2025 }, true), /引き継いでいる/);
  assert.match(ask(answers(), { item: 'gift_way', credit: 'party' }), /得な方に任せる・所得から引く・税額から引く/);
  const w = tell(answers(), { item: 'gift_way', credit: 'party', way: 'deduct' });
  assert.equal('answers' in w && w.answers.giftWays.party, 'deduct');
});
