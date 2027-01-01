/**
 * @file 所得税の確定申告の計算の単体テスト（仕様書 第61.11節・第61.16節）。国税庁の令和 8 年分の手引きの記入例と 1 円まで合うこと、
 * 給与・年金・事業の組み合わせ、控除の境目、赤字のとき。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_INCOME_ANSWERS, type BkIncomeAnswers, type BkIncomeRelative } from '@m2office/shared';
import { INCOME_TAX_R8 as R8, incomeTaxRules } from '../src/accounting/law/income-tax-2026.js';
import { yearlyTables } from '../src/law-watch/tables.js';
import { LAW_NEXT_PLACES } from '../src/law-watch/next-tables.js';
import { LAW_BOOK } from '../src/hr/law/index.js';
import { calcIncomeTax, incomeTaxOf, pensionIncome, relativeIncome, type IncomeTaxInput } from '../src/accounting/returns/income-tax.js';

const relative = (o: Partial<BkIncomeRelative>): BkIncomeRelative => ({ name: '架空 家族', relation: '子', birthDate: null, pay: 0, pension: 0, other: 0, disability: 'none', cohabiting: true, address: '', ...o });
const answers = (o: Partial<BkIncomeAnswers> = {}): BkIncomeAnswers => ({ ...structuredClone(DEFAULT_INCOME_ANSWERS), birthDate: '1980-05-10', ...o });
const slip = (o: Partial<BkIncomeAnswers['slips'][number]>): BkIncomeAnswers['slips'][number] => ({ kind: 'salary', payer: '架空商事', address: '', pay: 0, tax: 0, social: 0, life: 0, earthquake: 0, housing: 0, housingOn: null, ...o });
const medical = (kind: BkIncomeAnswers['medical']['kind'], paid: number, covered = 0): BkIncomeAnswers['medical'] => ({ kind, notice: { listed: 0, paid: 0, covered: 0 }, bills: [{ person: '架空 太一', payee: '架空医院', kind: 'care', item: '', paid, covered }], effort: null, effortBy: '' });
const gift = (kind: BkIncomeAnswers['gifts'][number]['kind'], amount: number): BkIncomeAnswers['gifts'][number] => ({ to: '架空市', kind, amount, on: '2026-05-01', address: '架空県架空市 1', credit: null });
const calc = (o: Partial<BkIncomeAnswers> = {}, income = 4_000_000, more: Partial<IncomeTaxInput> = {}) => calcIncomeTax({ law: R8, answers: answers(o), business: { sales: 9_000_000, income, family: 0, blueDeduction: 650_000 }, withheld: 0, ...more });

// 記入例は次男の年収を書いていない。第二表の「特親」が 6（万円）なので、合計所得が 115 万円を超え 120 万円以下になる年収を入れる
test('公式の記入例（令和 8 年分の手引き）: 事業・不動産・配当・給与・年金・一時の所得がある人の第一表と、1 円まで合う', () => {
  const { boxes: b, counts } = calcIncomeTax({
    law: R8, business: { sales: 40_572_600, income: 5_367_200, family: 1_020_000, blueDeduction: 550_000 }, withheld: 0,
    extras: { ウ: 2_257_000, エ: 120_000, サ: 360_000, 3: 1_239_200, 5: 120_000, 11: 180_000, 27: 230_000, 33: 12_000, 36: 14_000 },
    answers: answers({
      birthDate: '1959-09-01', slips: [slip({ pay: 2_320_500, tax: 18_378 }), slip({ kind: 'pension', payer: '架空年金', pay: 780_100 })],
      spouse: relative({ relation: '妻', birthDate: '1967-06-01' }),
      relatives: [relative({ relation: '母', birthDate: '1935-03-03', disability: 'special' }), relative({ birthDate: '2004-09-01', pay: 1_900_000 }), relative({ birthDate: '2006-11-02' })],
      social: [{ label: '国民健康保険', amount: 801_582 }, { label: '国民年金', amount: 430_300 }], small: [{ kind: 'mutual', amount: 180_000 }],
      life: [{ kind: 'newGeneral', company: '架空生命', amount: 204_000 }], earthquake: [{ kind: 'quake', company: '架空損保', amount: 25_000 }],
      medical: medical('medical', 211_400), gifts: [gift('relief', 265_000)], prepaid: 240_000,
    }),
  });
  const want: Record<string, number> = {
    ア: 40_572_600, オ: 2_320_500, カ: 780_100, 1: 5_367_200, 6: 1_544_000, 7: 0, 10: 0, 12: 8_450_400,
    13: 1_231_882, 14: 180_000, 15: 60_000, 16: 25_000, 17: 0, 19: 750_000, 21: 380_000, 23: 1_210_000, 24: 60_000, 25: 620_000, 26: 4_516_882, 28: 111_400, 29: 263_000, 30: 5_121_282,
    31: 3_329_000, 32: 238_300, 42: 212_300, 44: 212_300, 45: 4_458, 46: 216_758, 49: 18_378, 50: 198_300, 51: 240_000, 53: 41_700, 56: 8_450_400, 58: 1_020_000, 59: 550_000,
  };
  assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, b[k]])), want);
  assert.equal(b['52'], undefined);
  assert.equal(b['57'], undefined, '配偶者控除のときは、配偶者の合計所得を書かない');
  assert.equal(counts.elderlyCohabiting, 1);
});

test('事業だけの人: 納める額は 100 円未満を切り捨て、源泉が多ければそのまま戻る', () => {
  const b = calc({ social: [{ label: '国民年金', amount: 210_000 }] }).boxes;
  // 400 万 − 21 万 − 基礎控除 104 万 = 275 万。× 10% − 97,500 = 177,500。× 2.1% = 3,727
  assert.deepEqual([b['25'], b['31'], b['32'], b['45'], b['46'], b['52']], [1_040_000, 2_750_000, 177_500, 3_727, 181_227, 181_200]);
  const back = calc({ social: [{ label: '国民年金', amount: 210_000 }] }, 4_000_000, { withheld: 300_111 }).boxes;
  assert.deepEqual([back['50'], back['52'], back['53']], [-118_884, undefined, 118_884]);
});

test('公的年金: 65 歳の境目（昭和 37 年 1 月 1 日以前の生まれ）と、ほかの所得が 1,000 万円・2,000 万円を超えるとき', () => {
  assert.deepEqual([pensionIncome(R8, 1_300_000, false, 0), pensionIncome(R8, 1_299_999, false, 0), pensionIncome(R8, 3_300_000, true, 0), pensionIncome(R8, 3_299_999, true, 0), pensionIncome(R8, 1_000_000, true, 0)], [700_000, 699_999, 2_200_000, 2_199_999, 0]);
  assert.deepEqual([10_000_000, 10_000_001, 20_000_001].map((o) => pensionIncome(R8, 4_100_000, false, o)), [2_800_000, 2_900_000, 3_000_000]);
  assert.deepEqual([pensionIncome(R8, 7_700_000, true, 0), pensionIncome(R8, 10_000_000, true, 0)], [5_860_000, 8_045_000]);
  const age = (birthDate: string) => calc({ birthDate, slips: [slip({ kind: 'pension', pay: 1_500_000 })] }).boxes['7'];
  assert.deepEqual([age('1962-01-01'), age('1962-01-02')], [400_000, 850_000]);
});

test('給与と年金の両方があれば所得金額調整控除を引き、850 万円を超える給与は 23 歳未満の扶養があるときに引く', () => {
  const both = calc({ birthDate: '1955-01-01', slips: [slip({ pay: 2_000_000 }), slip({ kind: 'pension', pay: 2_000_000 })] }).boxes;
  assert.deepEqual([both['6'], both['7']], [1_260_000 - 100_000, 900_000]);
  const high = (relatives: BkIncomeRelative[]) => calc({ slips: [slip({ pay: 9_000_001 })], relatives }).boxes['6'];
  assert.deepEqual([high([]), high([relative({ birthDate: '2015-01-01' })])], [7_050_001, 7_050_001 - 50_001], '1 円未満は切り上げ');
});

test('控除: 医療費は所得の 5% か 10 万円の少ない方を超えた分、寄附は所得の 40% まで、源泉徴収票の保険の控除はそのまま使う', () => {
  const med = (m: BkIncomeAnswers['medical'], income?: number) => calc({ medical: m }, income).boxes['28'];
  assert.deepEqual([med(medical('medical', 300_000, 50_000)), med(medical('medical', 300_000), 1_000_000), med(medical('medical', 5_000_000)), med(medical('self', 200_000)), med(medical('none', 300_000))], [150_000, 250_000, 2_000_000, 88_000, 0]);
  // 医療費のお知らせの額は、明細に足す
  assert.equal(med({ ...medical('medical', 100_000), notice: { listed: 90_000, paid: 80_000, covered: 5_000 } }), 75_000);
  const given = (amount: number, income?: number) => calc({ gifts: [gift('furusato', amount)] }, income).boxes['29'];
  assert.deepEqual([given(50_000), given(1_000), given(900_000, 1_000_000)], [48_000, 0, 398_000]);
  const kept = calc({ slips: [slip({ pay: 3_000_000, social: 400_000, life: 40_000, earthquake: 12_000 })] });
  assert.deepEqual([kept.boxes['13'], kept.boxes['15'], kept.boxes['16'], kept.warnings], [400_000, 40_000, 12_000, []]);
  const mixed = calc({ slips: [slip({ pay: 3_000_000, life: 40_000 })], life: [{ kind: 'newGeneral', company: '架空生命', amount: 60_000 }, { kind: 'newGeneral', company: '架空生命 2', amount: 40_000 }, { kind: 'care', company: '架空生命', amount: 90_000 }] });
  assert.equal(mixed.boxes['15'], 80_000);
  assert.match(mixed.warnings[0]!, /源泉徴収票の内訳/);
});

test('配偶者: 給与の年収から所得を出し、配偶者控除・配偶者特別控除・無しを決める', () => {
  const spouse = (pay: number, income?: number) => { const r = calc({ spouse: relative({ relation: '妻', birthDate: '1982-01-01', pay }) }, income); return [r.boxes['21'], r.boxes['57']]; };
  assert.deepEqual([spouse(1_360_000), spouse(1_360_001), spouse(2_100_000), spouse(1_000_000, 10_000_001)], [[380_000, undefined], [380_000, 620_001], [0, undefined], [0, undefined]]);
  assert.equal(relativeIncome(R8, { pay: 2_000_000, pension: 2_000_000, other: 50_000, birthDate: '1950-01-01' }), 1_260_000 + 900_000 - 100_000 + 50_000);
});

test('税額の速算表の境目と、事業の赤字を給与から引くとき。表の無い年は計算しない', () => {
  assert.deepEqual([1_949_000, 1_950_000, 3_300_000, 6_950_000, 9_000_000, 18_000_000, 40_000_000].map((n) => incomeTaxOf(R8, n).tax), [97_450, 97_500, 232_500, 962_500, 1_434_000, 4_404_000, 13_204_000]);
  const b = calc({ slips: [slip({ pay: 5_000_000, tax: 100_000 })] }, -1_000_000).boxes;
  assert.deepEqual([b['1'], b['6'], b['12']], [-1_000_000, 3_560_000, 2_560_000]);
  assert.equal(incomeTaxRules(2027), null);
});

test('制度の見張り: 令和 9 年分の決まりが要るのは 2028 年 1 月からで、国税庁の手引きの題名で出たことに気づく', () => {
  const t = yearlyTables(LAW_BOOK).find((x) => x.id === 'income-tax')!;
  assert.deepEqual([t.monthDay, t.list[0]!.from], ['01-01', '2027-01-01']);
  const place = LAW_NEXT_PLACES['income-tax']!;
  assert.match(place.url(2028), /tebiki\/2027\/pdf/);
  const hit = (text: string) => place.found(2028).every((re) => re.test(text));
  assert.deepEqual([hit('令和9年分所得税及び復興特別所得税の確定申告の手引き'), hit('令和8年分所得税及び復興特別所得税の確定申告の手引き')], [true, false]);
});
