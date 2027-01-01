/**
 * @file 個人事業のままと、法人にしたときの比べ（仕様書 第61.22.8節、ADR-0240）。同じ利益で、税・社会保険料・手元のお金を並べる。推論に計算させない。
 *
 * - 個人の側は「税の見込み」（`owner-outlook.ts`）、会社の税は法人会計（`tax-estimate.ts`）、社会保険料は給与計算と同じ率・等級・端数で計算する
 * - 社長の給与は、**いまの生活費をまかなえる額より低くしない**（Q-774）。その中で、会社と本人の手元を合わせた額がいちばん多いものを選ぶ
 * - 分からないものは推測せず、比べないか、「入っていない」と伝える
 */

import { type BkCompanyPlan, type BkCompanySide, type BkIncomeAnswers, type BkIncomeRelative, type BkSoleSide } from '@m2office/shared';
import type { Law } from '../hr/law/lookup.js';
import { reachMonth, round50 } from '../hr/payroll.js';
import { healthIn } from '../hr/social.js';
import { CHILD_LEVY, COMPANY_SETUP, setupCost } from './law/company-setup.js';
import { CORPORATE_TAX_RATES } from './law/corporate-tax.js';
import { booksAt, ownerOutcome, plainOwner, type OwnerInput } from './owner-outlook.js';
import { businessTax, pensionYearly, residentTax } from './owner-taxes.js';
import { calcIncomeTax, relativeIncome } from './returns/income-tax.js';
import { estimateTax } from './tax-estimate.js';

const sum = (l: readonly number[]) => l.reduce((n, x) => n + x, 0);
/** 給与を探すきざみ（1 か月の額）。 */
const STEP = 10_000;
/** 比べる年の数。 */
export const COMPANY_YEARS = 3;

/** 比べのもと。 */
export interface CompanyInput {
  owner: OwnerInput;
  plan: BkCompanyPlan & { prefecture: string };
  law: Law;
  /** 保険料の率を引く月（YYYY-MM） */
  month: string;
  /** 1 か月の生活費。給与の手取りを、これより低くしない */
  living: number;
}

/** 1 か月の社会保険料。 */
export interface Premiums { own: number; company: number }

/**
 * 社長の 1 か月の社会保険料。本人の分は給与計算と同じ端数で引き、会社の分は全体から本人の分を引いた残りと、会社だけが納める拠出金。
 *
 * @returns 率か等級の表が無ければ `null`
 */
export function officerPremiums(law: Law, prefecture: string, month: string, birthDate: string, pay: number): Premiums | null {
  const std = law.grade(Math.round(pay), month)?.value.health.amount;
  if (!std) return null;
  let [own, all] = [0, 0];
  const add = (base: number, rate: number) => { own += round50((base * rate) / 100 / 2); all += Math.floor(Math.round(base * rate) / 100); };
  if (healthIn(birthDate, month)) {
    const health = law.healthRate(prefecture, month);
    const care = month >= reachMonth(birthDate, 40) && month < reachMonth(birthDate, 65) ? law.careRate(month) : { value: 0 };
    if (!health || !care) return null;
    add(std, Math.round((health.value + care.value) * 1000) / 1000);
    const child = law.childSupportRate(month);
    if (child) add(std, child.value);
  }
  if (month < reachMonth(birthDate, 70)) {
    const [rate, base] = [law.pensionRate(month), law.pensionAmountFor(std, month)];
    if (!rate || !base) return null;
    add(base.value.amount, rate.value);
    all += Math.floor(Math.round(base.value.amount * CHILD_LEVY.percent) / 100);
  }
  return { own, company: all - own };
}

/** 事業主が自分で納める、国民健康保険と国民年金の控除。会社の社会保険に入ると無くなる。 */
const OWN_INSURANCE = /国民健康保険|国保|国民年金/;
const withoutOwn = (a: BkIncomeAnswers): BkIncomeAnswers => ({ ...a, social: a.social.filter((l) => !OWN_INSURANCE.test(l.label.normalize('NFKC'))) });

/** 配偶者が、会社の社会保険の扶養に入れる収入か。 */
export const canDepend = (p: BkIncomeRelative): boolean => (p.pay ?? 0) + p.pension + Math.max(0, p.other) < COMPANY_SETUP.dependentIncome;

/** 比べの計算。同じ給与の計算を繰り返さないよう、途中の結果を持つ。 */
export class CompanyCompare {
  private readonly input: OwnerInput;
  /** いまの見込みの利益（事業と不動産） */
  readonly profit: number;
  /** 不動産の利益。法人にしても、個人に残す */
  private readonly rent: number | null;
  private readonly pensions: { own: number; spouse: number };
  private readonly people = new Map<number, { side: Omit<BkCompanySide, 'company' | 'companyTax' | 'kept'>; premiums: Premiums } | null>();

  constructor(private readonly i: CompanyInput) {
    // 繰り越した赤字は、いつか使い切る。1 年と 3 年を同じ条件で比べるために外す
    this.input = { ...i.owner, answers: withoutOwn(i.owner.answers), losses: [] };
    const now = ownerOutcome(this.input, plainOwner(this.input.p));
    this.profit = now.profit;
    this.rent = now.rent;
    const { spouse } = this.input.answers;
    const { year } = this.input;
    this.pensions = { own: pensionYearly(year, this.input.answers.birthDate) ?? 0, spouse: spouse && canDepend(spouse) ? pensionYearly(year, spouse.birthDate) ?? 0 : 0 };
  }

  /** 扶養に入ると納めなくてよくなる、配偶者の 1 年の国民年金。 */
  get pensionOfSpouse(): number { return this.pensions.spouse; }

  /** 個人のまま、この利益だったときの 1 年。額を出せなければ `null`。 */
  sole(profit: number): BkSoleSide | null {
    const plain = plainOwner(this.input.p);
    const scene = { ...plain, scene: { ...plain.scene, pretax: plain.scene.pretax + profit - this.profit } };
    // 国民健康保険は控除の前の所得で決まるので、先に額を出し、国民年金と一緒に控除へ入れる
    const first = ownerOutcome(this.input, scene);
    if (first.insurance === null || first.business === null) return null;
    const pension = this.pensions.own + this.pensions.spouse;
    const o = ownerOutcome(this.input, { ...scene, social: first.insurance + pension });
    return {
      income: o.income, resident: o.resident, business: o.business!, insurance: first.insurance, pension,
      left: profit - o.income - o.resident - o.business! - first.insurance - pension,
    };
  }

  /** 会社から月 `pay` の給与を受け取る本人の 1 年。 */
  private person(pay: number) {
    const held = this.people.get(pay);
    if (held !== undefined) return held;
    const { law, answers, statement, year } = this.input;
    const premiums = officerPremiums(this.i.law, this.i.plan.prefecture, this.i.month, answers.birthDate!, pay);
    if (!premiums) { this.people.set(pay, null); return null; }
    const pr = statement.property;
    const own = premiums.own * 12;
    const next: BkIncomeAnswers = { ...answers, slips: [...answers.slips, { kind: 'salary', payer: '', address: '', pay: pay * 12, tax: 0, social: own, life: 0, earthquake: 0, housing: 0, housingOn: null }] };
    const books = { ...booksAt(this.input, null, this.rent, pr, null), sales: 0, family: 0 };
    const tax = calcIncomeTax({ law, answers: next, business: books, withheld: 0, losses: [], blue: statement.filing === 'blue' });
    const income = tax.boxes['46'] ?? 0;
    const resident = residentTax(law, next, tax).total;
    // 事業としての規模で貸していれば、不動産の分の個人事業税は残る
    const business = pr?.scale.business ? businessTax({ business: 0, property: this.rent ?? 0, trade: this.input.trade, insuredShare: 0, losses: 0, months: 12 }) ?? 0 : 0;
    const out = { premiums, side: { pay, income, resident, business, ownSocial: own, companySocial: premiums.company * 12, person: pay * 12 + (this.rent ?? 0) - income - resident - business - own } };
    this.people.set(pay, out);
    return out;
  }

  /** 給与だけの、1 か月の手取り。 */
  private net(pay: number): number | null {
    const p = this.person(pay);
    return p && Math.floor((p.side.person - (this.rent ?? 0)) / 12);
  }

  /** 生活費をまかなえる、いちばん低い給与（1 か月。1 万円きざみ）。率の表が無ければ `null`。 */
  floor(): number | null {
    for (let pay = Math.max(STEP, Math.ceil(this.i.living / STEP) * STEP); pay <= 50_000_000; pay += STEP) {
      const n = this.net(pay);
      if (n === null) return null;
      if (n >= this.i.living) return pay;
    }
    return null;
  }

  /**
   * 会社にして、月 `pay` の給与を払ったとき。
   *
   * @returns 年ごとの額（作った年に、作るお金がかかる）。計算できなければ、そのわけ
   */
  company(profit: number, pay: number): { years: BkCompanySide[]; taxStop: '' } | { years: null; taxStop: string } {
    const { plan, month } = this.i;
    const p = this.person(pay);
    if (!p) return { years: null, taxStop: '社会保険料の率の表が、まだ M2Office にありません' };
    // 先の年度の率が決まっていなければ、いま決まっているいちばん新しい率で計算する
    const last = CORPORATE_TAX_RATES.at(-1)!;
    const startDay = `${month}-01` < last.from ? last.from : `${month}-01` > last.until ? last.until : `${month}-01`;
    const years: BkCompanySide[] = [];
    let [paid, loss] = [0, 0];
    for (let n = 0; n < COMPANY_YEARS; n++) {
      const pretax = profit - (this.rent ?? 0) - pay * 12 - p.side.companySocial - (plan.yearlyCost ?? 0) - (n === 0 ? setupCost(plan.form, plan.capital) : 0);
      const e = estimateTax({
        startDay, months: 12, pretax, officerExcess: 0, entertainmentOver: 0,
        answers: { fines: 0, businessTaxPaid: paid, carriedLoss: loss, capital: plan.capital, employees: 1, local: { business: null, inhabitants: null, perCapita: null } },
      });
      if (e.stop) return { years: null, taxStop: e.stop };
      const before = pretax - paid;
      loss = before < 0 ? loss - before : loss - Math.min(loss, before);
      paid = e.levies.business;
      years.push({ ...p.side, companyTax: e.total, company: pretax - e.total, kept: pretax - e.total + p.side.person });
    }
    return { years, taxStop: '' };
  }

  /**
   * いちばん手元に残る給与（1 か月）。
   *
   * @param floor 下限（{@link floor}）
   * @param step 探すきざみ。図の点を作るときは粗くする
   */
  best(profit: number, floor: number, step = STEP): number {
    const total = (pay: number) => { const c = this.company(profit, pay); return c.years ? sum(c.years.map((y) => y.kept)) : -Infinity; };
    const most = (profit - (this.rent ?? 0)) / 12;
    let [pay, top] = [floor, total(floor)];
    for (let next = Math.ceil((floor + 1) / step) * step; next <= most; next += step) { const t = total(next); if (t > top) [pay, top] = [next, t]; }
    return pay;
  }

  /** 会社が赤字にならずに、その給与を払い続けられるか（2 年目の会社のお金で見る）。 */
  lasts(years: readonly BkCompanySide[]): boolean { return (years[1] ?? years[0])!.company >= 0; }
}

/** 家族のうち、収入の線を超えて会社の健康保険の扶養に入れない人の数。 */
export const outsiders = (i: OwnerInput): number => [i.answers.spouse, ...i.answers.relatives].filter((p) => p && (!canDepend(p) || relativeIncome(i.law, p) >= COMPANY_SETUP.dependentIncome)).length;
