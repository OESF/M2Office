/**
 * @file 所得税の確定申告の計算（仕様書 第61.11節）。国税庁の手引きの順に、第一表の欄の値を作る。副作用を持たず、推論も使わない。
 *
 * - 欄は様式の番号のまま持つ（`1`〜`66` と、収入の `ア`〜`サ`）。画面・控え・e-Tax のデータは、どれもこの値から作る
 * - 繰り越した赤字は、合計所得（基礎控除や配偶者の限度を見る額）からは引かず、医療費・寄附の限度と課税される所得からだけ引く
 * - 画面から入れられない所得と控除（不動産・配当・一時・雑損・配当控除など）も、`extras` で受け取れる。公式の記入例と 1 円まで合わせるため
 */

import { BK_INCOME_CREDITS, BK_INCOME_LIFE, BK_INCOME_QUAKE, bkMedicalTotals, bkPolicyTotals, type BkIncomeAnswers, type BkIncomeBooks, type BkIncomeCredit, type BkIncomeLoss, type BkIncomeRelative, type YeaPerson, type YeaResult } from '@m2office/shared';
import { ageAtLeast, employmentIncome, familyOf, personalDeductions, type DeductionFacts, type RelativeKind } from '../../hr/personal-deductions.js';
import type { IncomeTaxRules } from '../law/income-tax-2026.js';
import { deductedGifts, giftChoices, giftCredits, giftTotal, type CreditLines, type GiftWays } from './income-gifts.js';
import { calcHousing, housingOver, type HousingResult } from './income-housing.js';
import { carryLoss, type LossResult } from './income-loss.js';

/** 様式の欄の値。値が無い欄は入れない。 */
export type IncomeBoxes = Record<string, number>;

/** 計算のもと。 */
export interface IncomeTaxInput {
  law: IncomeTaxRules;
  answers: BkIncomeAnswers;
  /** 事業の収入（㋐）・所得（①）・専従者給与（控除）の合計・青色申告特別控除 */
  business: { sales: number; income: number; family: number; blueDeduction: number; /** 貸している物件の収入（ウ）と所得（③） */ property?: BkIncomeBooks['property'] };
  /** 報酬から引かれた源泉所得税の合計 */
  withheld: number;
  /** 前の 3 年から繰り越した青色申告の赤字と、今年が青色申告か（省けば青色） */
  losses?: readonly BkIncomeLoss[];
  blue?: boolean;
  /** 画面からは入れられない欄（記入例での照らし合わせに使う） */
  extras?: IncomeBoxes;
}

/** 計算の結果。 */
export interface IncomeTaxResult {
  boxes: IncomeBoxes;
  /** 欄ごとの、計算のわけ */
  how: Record<string, string>;
  counts: YeaResult['counts'];
  /** 配偶者の合計所得（見積もり） */
  spouseIncome: number;
  /** 配偶者が、同一生計配偶者か（所得が扶養と同じ限度まで） */
  spouseSame: boolean;
  /** 勤労学生控除を受けられるか */
  student: boolean;
  /** 家族の答えと同じ並びの、親族の区分と、特定親族特別控除の額 */
  relatives: { kind: RelativeKind; amount: number }[];
  /** 給与から引いた所得金額調整控除（申告書の「区分」。1 は子ども・特別障害者など、2 は給与と年金の両方、3 は両方とも、0 は無し） */
  adjusted: 0 | 1 | 2 | 3;
  /** 損益通算の後の所得の合計（マイナスは赤字。繰り越した赤字を引く前） */
  total: number;
  /** 総所得金額等（繰り越した赤字を引いた後。医療費と寄附の限度のもと） */
  after: number;
  loss: LossResult;
  /** 住宅ローン控除の計算。年末調整で済んでいれば、その額だけを使う */
  housing: HousingResult | null;
  /** 寄附の引き方と、税額から引く額の計算。`better` は、その種類だけ引き方を替えたときより、納める税金がいくら少ないか（人が決めた引き方が損なら、マイナス） */
  ways: GiftWays;
  credits: Partial<Record<BkIncomeCredit, CreditLines>>;
  better: Partial<Record<BkIncomeCredit, number>>;
  warnings: string[];
}

const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const sum = (l: readonly number[]) => l.reduce((n, x) => n + x, 0);

/** 公的年金等の所得（`other` は、年金以外の合計所得金額）。 */
export function pensionIncome(law: IncomeTaxRules, pay: number, over65: boolean, other: number): number {
  const band = law.pension[over65 ? 'over65' : 'under65'].find((b) => b.max === null || pay <= b.max)!;
  const tier = other <= law.pension.otherBands[0] ? 0 : other <= law.pension.otherBands[1] ? 1 : 2;
  return Math.max(0, Math.floor((pay * band.percent) / 100) - band.minus[tier]);
}

/** 家族の合計所得。給与と年金の年収から計算する（両方あれば、所得金額調整控除も引く）。 */
export function relativeIncome(law: IncomeTaxRules, p: Pick<BkIncomeRelative, 'pay' | 'pension' | 'other' | 'birthDate'>): number {
  const salary = employmentIncome(law.personal, p.pay ?? 0);
  const pension = pensionIncome(law, p.pension, ageAtLeast(p.birthDate, law.year, 65), salary + p.other);
  return Math.max(0, salary + pension - bothAdjustment(law, salary, pension) + p.other);
}

/**
 * 家族の収入が給与だけ・年金だけのとき、扶養と配偶者控除の所得の線に収まる、いちばん多い年収。
 *
 * 税の質問で使う。国税庁のページは年金の計算の表を文字で載せていないので、ページだけでは答えられない。
 */
export function familyPayLimits(law: IncomeTaxRules): { income: number; salary: number; pensionOver65: number; pensionUnder65: number } {
  const income = law.personal.dependents.incomeMax;
  const most = (of: (pay: number) => number): number => {
    let [low, high] = [0, 10_000_000];
    while (low < high) { const mid = Math.ceil((low + high) / 2); if (of(mid) <= income) low = mid; else high = mid - 1; }
    return low;
  };
  return { income, salary: most((p) => employmentIncome(law.personal, p)), pensionOver65: most((p) => pensionIncome(law, p, true, 0)), pensionUnder65: most((p) => pensionIncome(law, p, false, 0)) };
}

/** 給与と年金の両方がある人の、所得金額調整控除。 */
function bothAdjustment(law: IncomeTaxRules, salary: number, pension: number): number {
  const cap = law.bothAdjustment;
  return salary > 0 && pension > 0 ? Math.max(0, Math.min(salary, cap) + Math.min(pension, cap) - cap) : 0;
}

/** 家族の答えを、控除の計算の形にする。 */
function toPerson(law: IncomeTaxRules, p: BkIncomeRelative): YeaPerson {
  return { name: p.name, relation: p.relation, birthDate: p.birthDate, incomeEstimate: relativeIncome(law, p), disability: p.disability === 'special' && p.cohabiting ? 'special-cohabiting' : p.disability, cohabiting: p.cohabiting };
}

/** 控除の計算に渡す、本人・家族・保険料。住民税の見込みも、同じものから計算する。 */
export function incomeFacts(law: IncomeTaxRules, a: BkIncomeAnswers): DeductionFacts {
  const [L, Q] = [bkPolicyTotals(BK_INCOME_LIFE, a.life), bkPolicyTotals(BK_INCOME_QUAKE, a.earthquake)];
  return {
    self: { otherIncome: 0, disability: a.disability, widow: a.widow, workingStudent: a.student },
    spouse: a.spouse ? toPerson(law, a.spouse) : null, dependents: a.relatives.map((p) => toPerson(law, p)),
    insurance: {
      lifeNewGeneral: L.newGeneral, lifeOldGeneral: L.oldGeneral, lifeNewCare: L.care, lifeNewPension: L.newPension, lifeOldPension: L.oldPension,
      earthquake: Q.quake, oldLongTerm: Q.oldLong, social: 0, smallBusiness: 0,
    },
  };
}

/** 課税される所得金額から、税額を出す（速算表）。 */
export function incomeTaxOf(law: IncomeTaxRules, taxable: number): { tax: number; percent: number; deduction: number } {
  const b = law.rates.find((x) => x.max === null || taxable <= x.max)!;
  return { tax: Math.max(0, Math.round((taxable * b.percent) / 100) - b.deduction), percent: b.percent, deduction: b.deduction };
}

/** 年末調整で引かれた住宅ローン控除の、合計所得の上限（2022 年から 2,000 万円）。 */
const housingCap = (a: BkIncomeAnswers): number => (a.slips.some((s) => s.housing > 0 && (s.housingOn ?? '') >= '2022-01-01') ? 20_000_000 : 30_000_000);

/** 確定申告の計算をする。 */
export function calcIncomeTax(i: IncomeTaxInput): IncomeTaxResult {
  const { law, answers: a, business } = i;
  const r = law.personal;
  const x = i.extras ?? {};
  const rent = business.property;
  const boxes: IncomeBoxes = { ...x };
  const how: Record<string, string> = {};
  const put = (no: string, n: number, why = '') => { boxes[no] = n; if (why) how[no] = why; };
  const slips = (kind: 'salary' | 'pension') => a.slips.filter((s) => s.kind === kind);
  const [salary, pension] = [slips('salary'), slips('pension')];
  const [pay, received] = [sum(salary.map((s) => s.pay)), sum(pension.map((s) => s.pay))];

  // ---- 収入と所得 ----
  if (!rent?.only) {
    put('ア', business.sales, '決算書の収入');
    put('1', business.income, '決算書の所得金額');
  }
  if (rent) {
    put('ウ', rent.sales, '不動産の決算書の収入');
    put('3', rent.income, rent.special !== 0 ? `不動産の赤字 ${yen(-rent.special)}から、土地を買ったローンの利息を除いた額` : '不動産の決算書の所得金額');
  }
  if (pay > 0) put('オ', pay, '源泉徴収票の支払金額の合計');
  if (received > 0) put('カ', received, '源泉徴収票の支払金額の合計');

  const [L, Q] = [bkPolicyTotals(BK_INCOME_LIFE, a.life), bkPolicyTotals(BK_INCOME_QUAKE, a.earthquake)];
  const facts = incomeFacts(law, a);
  const family = familyOf(r, law.year, facts);
  const gross = employmentIncome(r, pay);
  const ia = r.incomeAdjustment;
  const first = pay > ia.payOver && (family.under23 || family.specialDisabled) ? Math.min(ia.max, Math.ceil((Math.min(pay, ia.payCap) - ia.payOver) * ia.rate)) : 0;
  const others = sum(['2', '3', '4', '5', '8', '9', '11'].map((k) => boxes[k] ?? 0));
  const annuity = pensionIncome(law, received, ageAtLeast(a.birthDate, law.year, 65), business.income + others + gross - first);
  const second = bothAdjustment(law, gross, annuity);
  if (pay > 0) put('6', Math.max(0, gross - first - second), `給与の年収 ${yen(pay)}から、給与所得控除${first + second > 0 ? `と所得金額調整控除 ${yen(first + second)}` : ''}を引いた額`);
  if (received > 0) put('7', annuity, `年金の年額 ${yen(received)}から、公的年金等控除を引いた額`);
  put('10', annuity + (x['8'] ?? 0) + (x['9'] ?? 0), '⑦から⑨までの計');
  const total = sum(['1', '2', '3', '4', '5', '6', '10', '11'].map((k) => boxes[k] ?? 0));
  const loss = carryLoss(total, i.losses ?? [], law.year, i.blue ?? true);
  const after = Math.max(0, total) - loss.used;
  // 赤字の年と、繰り越した赤字で所得が残らない年は、第四表に書くので、第一表の所得の合計から課税される所得までは空ける
  const { sheet } = loss;
  Object.assign(boxes, loss.boxes);
  if (sheet) {
    put('67', total, '①から⑥までの計 ＋ ⑩');
    put('81', total);
    if (total < 0 && (i.blue ?? true)) put('82', total);
    if (loss.used > 0) put('93', after, '繰り越した赤字を引いた後の所得');
  } else {
    if (loss.used > 0) put('62', loss.used, '前の年までの赤字のうち、この年の所得から引く額');
    put('12', after, `①から⑥までの計 ＋ ⑩ ＋ ⑪${loss.used > 0 ? ' − 繰り越した赤字' : ''}`);
  }

  // ---- 所得から差し引かれる額 ----
  const social = sum(a.social.map((l) => l.amount ?? 0)) + sum(a.slips.map((s) => s.social));
  const small = sum(a.small.map((l) => l.amount ?? 0));
  const { deductions: d, counts, warnings } = personalDeductions(r, law.year, facts, family, { selfIncome: Math.max(0, total), social, small });
  const [slipLife, slipQuake] = [sum(a.slips.map((s) => s.life)), sum(a.slips.map((s) => s.earthquake))];
  // 年末調整で引かれた控除は、証明書を入れていなければ、源泉徴収票の控除額をそのまま使う
  const life = sum(Object.values(L)) > 0 ? d.life : slipLife;
  const earthquake = Q.quake + Q.oldLong > 0 ? d.earthquake : slipQuake;
  if (slipLife > 0 && life !== slipLife) warnings.push('生命保険料は、入れた保険料から計算しました。源泉徴収票の内訳にある保険料も、足して入れてください');
  if (slipQuake > 0 && earthquake !== slipQuake) warnings.push('地震保険料は、入れた保険料から計算しました。源泉徴収票の分も、足して入れてください');
  // 所得が残らない年は、どの控除も税金を変えないので、第一表には基礎控除だけを書く
  const putIn: typeof put = (no, n, why) => { if (!sheet) put(no, n, why); };
  putIn('13', social, '払った額の合計');
  putIn('14', small, '払った額の合計');
  putIn('15', life, life === slipLife && slipLife > 0 ? '源泉徴収票の控除額' : '保険の種類ごとの控除額の合計（12 万円まで）');
  putIn('16', earthquake, earthquake === slipQuake && slipQuake > 0 ? '源泉徴収票の控除額' : '5 万円まで');
  putIn('17', d.widow);
  putIn('19', d.student + d.disability);
  putIn('21', d.spouse + d.spouseSpecial, d.spouseSpecial > 0 ? '配偶者特別控除' : d.spouse > 0 ? '配偶者控除' : '');
  putIn('23', d.dependents);
  putIn('24', d.specificRelative);
  put('25', d.basic, `合計所得 ${yen(total)}のときの額`);
  put('26', sum(['13', '14', '15', '16', '17', '19', '21', '23', '24', '25'].map((k) => boxes[k] ?? 0)));
  const bills = bkMedicalTotals(a.medical);
  const net = Math.max(0, bills.paid - bills.covered);
  const floor = Math.min(law.medical.floor, Math.floor(after * law.medical.rate));
  const medical = a.medical.kind === 'medical' ? Math.min(law.medical.max, Math.max(0, net - floor)) : a.medical.kind === 'self' ? Math.min(law.selfMedication.max, Math.max(0, net - law.selfMedication.floor)) : 0;
  putIn('28', medical, a.medical.kind === 'medical' ? `${yen(net)} − ${yen(floor)}` : a.medical.kind === 'self' ? `${yen(net)} − ${yen(law.selfMedication.floor)}（8 万 8 千円まで）` : '');
  const fixed = sum(['33', '34', '39'].map((k) => x[k] ?? 0));
  const slipHousing = sum(a.slips.map((s) => s.housing));
  const house = a.housing && !sheet ? calcHousing(a.housing, law.year) : null;
  const over = house ? housingOver(a.housing!, house.row, total) : slipHousing > 0 && total > housingCap(a) ? housingCap(a) : null;
  if (over !== null) warnings.push(`合計所得が ${yen(over)}を超えるので、この年は住宅ローン控除を受けられません`);
  const housing = sheet || over !== null ? 0 : slipHousing > 0 ? slipHousing : house?.amount ?? x['35'] ?? 0;

  // ---- 寄附の引き方ごとに、課税される所得から差し引く所得税額までを計算し、税金のいちばん少ないものを選ぶ ----
  const attempt = (ways: GiftWays) => {
    const gifts = deductedGifts(a.gifts, ways);
    const donated = Math.min(gifts, Math.floor(after * law.donation.rate));
    const donation = sheet ? 0 : Math.max(0, donated - law.donation.floor);
    const out = boxes['26']! + (x['27'] ?? 0) + (boxes['28'] ?? 0) + donation;
    const taxable = Math.max(0, Math.floor((after - out) / 1000) * 1000);
    const t = incomeTaxOf(law, taxable);
    const credits = giftCredits(law, a.gifts, ways, after, t.tax);
    const credit = sum(Object.values(credits).map((c) => c.amount)) + (x['36'] ?? 0);
    return { ways, gifts, donated, donation, out, taxable, t, credits, credit, rest: Math.max(0, t.tax - fixed - housing - credit) };
  };
  const best = giftChoices(a.gifts, a.giftWays).map(attempt).reduce((m, c) => (c.rest < m.rest ? c : m));
  const better = Object.fromEntries((Object.keys(BK_INCOME_CREDITS) as BkIncomeCredit[]).filter((k) => giftTotal(a.gifts, k) > 0).map((k) => [k, attempt({ ...best.ways, [k]: best.ways[k] === 'credit' ? 'deduct' : 'credit' }).rest - best.rest])) as IncomeTaxResult['better'];
  const { taxable, t } = best;
  putIn('29', best.donation, best.gifts > 0 ? `${yen(best.donated)} − ${yen(law.donation.floor)}` : '');
  put('30', best.out, '㉖ ＋ ㉗ ＋ ㉘ ＋ ㉙');

  // ---- 税金 ----
  putIn('31', taxable, '⑫ − ㉚（1,000 円未満は切り捨て）');
  put('32', t.tax, sheet ? '所得が残らないので 0 円' : `㉛ × ${t.percent}%${t.deduction > 0 ? ` − ${yen(t.deduction)}` : ''}`);
  if (housing > 0) put('35', housing, slipHousing > 0 ? '源泉徴収票の額（年末調整で引かれた控除）' : house ? `年末の残高 ${yen(house.balance)}${house.balance > house.row.limit ? `（${yen(house.row.limit)}まで）` : ''} × ${house.row.perMille / 10}%` : '');
  if (best.credit > 0) put('36', best.credit, '政党・認定 NPO 法人・公益社団法人などへの寄附');
  put('42', best.rest, '㉜から、税額から引く控除を引いた額');
  put('44', Math.max(0, boxes['42']! - (x['43'] ?? 0)), '㊷ − ㊸');
  put('45', Math.floor((boxes['44']! * law.surtaxPerMille) / 1000), '㊹ × 2.1%');
  put('46', boxes['44']! + boxes['45']!, '㊹ ＋ ㊺');
  const withheld = i.withheld + sum(a.slips.map((s) => s.tax));
  put('49', withheld, '報酬から引かれた分と、源泉徴収票の分の合計');
  const due = boxes['46']! - (x['47'] ?? 0) - (x['48'] ?? 0) - withheld;
  put('50', due > 0 ? Math.floor(due / 100) * 100 : due, '㊻ − ㊾（プラスなら 100 円未満は切り捨て）');
  if (a.prepaid > 0) put('51', a.prepaid, '第 1 期と第 2 期の合計');
  const last = boxes['50']! - a.prepaid;
  put(last > 0 ? '52' : '53', Math.abs(last), '㊿から、予定納税の額を引いた額');

  // ---- その他 ----
  if (received > 0) put('56', total - annuity, '所得の合計 − ⑦');
  const spouseIncome = facts.spouse?.incomeEstimate ?? 0;
  if (d.spouseSpecial > 0) put('57', spouseIncome);
  if (business.family > 0) put('58', business.family, '決算書の額');
  if (business.blueDeduction > 0) put('59', business.blueDeduction, '決算書の額');
  if (pension.length > 0 && sum(pension.map((s) => s.tax)) > 0) put('60', sum(pension.map((s) => s.tax)));
  const relatives = family.deps.map(({ p, kind }) => ({ kind, amount: kind === 'specific-relative' ? r.specificRelative.find((x) => p.incomeEstimate > x.min && p.incomeEstimate <= x.max)?.amount ?? 0 : 0 }));
  const adjusted = ((first > 0 ? 1 : 0) + (second > 0 ? 2 : 0)) as IncomeTaxResult['adjusted'];
  return { boxes, how, counts, spouseIncome, spouseSame: family.spouseSame, student: d.student > 0, relatives, adjusted, total, after, loss, housing: housing > 0 && slipHousing === 0 ? house : null, ways: best.ways, credits: sheet ? {} : best.credits, better: sheet ? {} : better, warnings };
}
