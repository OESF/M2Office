/**
 * @file 個人事業主の住民税・個人事業税・国民健康保険料・国民年金の見込みの計算（仕様書 第61.22.6節、ADR-0240）。副作用を持たず、推論も使わない。
 *
 * - 所得税の計算（`returns/income-tax.ts`）の結果と、確定申告の答えから計算する。控除の額だけを、住民税の表に替える
 * - 市区町村と都道府県の条例で変わるところ（均等割の上乗せ・かからない所得の線・納期）は、標準の決まりで計算する
 * - 国民健康保険の率と額は市区町村ごとに違うので、**納付通知書から読んだものだけを使う。無ければ計算しない**
 */

import { BK_TRADES, bkShiftMonth, type BkIncomeAnswers, type BkInsuranceNotice, type BkInsurancePart, type BkInsurancePartId, type BkTradeId } from '@m2office/shared';
import { ageAtLeast, familyOf, personalDeductions } from '../hr/personal-deductions.js';
import { BUSINESS_TAX, INSURANCE_CAPS, PENSION, RESIDENT_TAX as R } from './law/owner-taxes.js';
import type { IncomeTaxRules } from './law/income-tax-2026.js';
import { incomeFacts, incomeTaxOf, type IncomeTaxResult } from './returns/income-tax.js';

const sum = (l: readonly number[]) => l.reduce((n, x) => n + x, 0);
const floor100 = (n: number) => Math.floor(Math.max(0, n) / 100) * 100;
const floor1000 = (n: number) => Math.floor(Math.max(0, n) / 1000) * 1000;

/** 住民税の計算の結果。 */
export interface ResidentTax {
  /** 1 年に納める額（所得割 ＋ 均等割 ＋ 森林環境税） */
  total: number;
  /** 所得割（ふるさと納税と住宅ローン控除の前。ふるさと納税の上限のもと） */
  levy: number;
  /** 課税される所得 */
  taxable: number;
  /** ふるさと納税の特例分の率（90% − 所得税の率 × 1.021） */
  giftRate: number;
  /** 前提と、計算に入れていないこと */
  notes: string[];
}

/**
 * 次の年度に納める住民税の見込み。
 *
 * @param r その年分の所得税の計算の結果
 */
export function residentTax(law: IncomeTaxRules, a: BkIncomeAnswers, r: IncomeTaxResult): ResidentTax {
  const notes: string[] = [];
  const facts = incomeFacts(law, a);
  // 地震保険料は、払った額の半分が控除になる
  const own = { ...facts, insurance: { ...facts.insurance, earthquake: Math.ceil(facts.insurance.earthquake / 2) } };
  const family = familyOf(R.personal, law.year, own);
  const total = Math.max(0, r.total);
  const after = r.after;
  const social = sum(a.social.map((l) => l.amount ?? 0)) + sum(a.slips.map((s) => s.social));
  const { deductions: d, counts } = personalDeductions(R.personal, law.year, own, family, { selfIncome: total, social, small: sum(a.small.map((l) => l.amount ?? 0)) });
  // 年末調整で引かれた保険料は、払った額が分からないので、控除の上限の割合（7 万円 ÷ 12 万円、2 万 5 千円 ÷ 5 万円）から見積もる
  const [slipLife, slipQuake] = [sum(a.slips.map((s) => s.life)), sum(a.slips.map((s) => s.earthquake))];
  const life = d.life > 0 ? d.life : Math.round((Math.min(slipLife, 120_000) * 7) / 12);
  const quake = d.earthquake > 0 ? d.earthquake : Math.round(Math.min(slipQuake, 50_000) / 2);
  if ((life !== d.life) || (quake !== d.earthquake)) notes.push('住民税の生命保険料と地震保険料の控除は、源泉徴収票の控除の額から見積もりました');
  const out = d.social + d.smallBusiness + life + quake + d.spouse + d.spouseSpecial + d.dependents + d.specificRelative + d.basic + d.disability + d.widow + d.student + (r.boxes['28'] ?? 0);
  const taxable = floor1000(after - out);

  // ---- かからない人 ----
  const people = 1 + (family.spouseSame ? 1 : 0) + family.deps.filter((x) => x.kind !== 'none' && x.kind !== 'specific-relative').length;
  const line = (f: typeof R.free) => f.each * people + f.base + (people > 1 ? f.family : 0);
  const weak = (a.disability !== 'none' || a.widow !== 'none') && total <= R.freePerson;
  if (weak || total <= line(R.freeFlat)) return { total: 0, levy: 0, taxable, giftRate: 0, notes: [...notes, '所得が少ないので、住民税はかからない見込みです（線は市区町村で少し違います）'] };

  // ---- 調整控除（所得税との、控除の差） ----
  const g = R.gap;
  const col = R.personal.spouse.selfBands.findIndex((b) => total <= b);
  const spouseGap = d.spouse === 0 || col < 0 ? 0 : (counts.spouse === 'elderly' ? g.spouseElderly : g.spouse)[col]!;
  const single = (x: typeof a.disability) => (x === 'special' ? g.special : x === 'general' ? g.disability : 0);
  const gap = g.basic + spouseGap + single(a.disability) + (d.widow === 0 ? 0 : a.widow === 'widow' ? g.widow : g.singleParent) + (d.student > 0 ? g.student : 0)
    + counts.disabilityGeneral * g.disability + (counts.disabilitySpecial - counts.disabilitySpecialCohabiting) * g.special + counts.disabilitySpecialCohabiting * g.specialCohabiting
    + counts.general * g.general + counts.specific * g.specific + (counts.elderly - counts.elderlyCohabiting) * g.elderly + counts.elderlyCohabiting * g.elderlyCohabiting;
  const rate = (R.rate.city + R.rate.prefecture) / 100;
  const adjust = total > g.incomeMax ? 0 : taxable <= g.line ? Math.min(gap, taxable) * 0.05 : Math.max(g.least, gap - (taxable - g.line)) * 0.05;
  const free = line(R.free);
  // 線をわずかに超えたときは、手取りが線を下回らないところまで減る
  const levy = after <= free ? 0 : Math.min(Math.max(0, taxable * rate - adjust), after - free);

  // ---- 住宅ローン控除の、所得税から引ききれない分 ----
  const basicMore = Math.max(0, (r.boxes['25'] ?? 0) - 480_000);
  const loan = Math.max(0, (r.boxes['35'] ?? 0) - Math.max(0, (r.boxes['32'] ?? 0) - (r.boxes['33'] ?? 0) - (r.boxes['34'] ?? 0)));
  const movedIn = a.housing?.movedIn ?? a.slips.find((s) => s.housing > 0)?.housingOn ?? '';
  const high = movedIn >= '2014-04-01' && movedIn <= '2021-12-31' && a.housing?.tax !== 'none' ? R.housing.high : R.housing;
  const house = loan === 0 ? 0 : Math.min(loan, high.max, ((r.boxes['31'] ?? 0) + (movedIn >= '2016-01-01' && movedIn <= '2025-12-31' ? basicMore : 0)) * (high.percent / 100));
  if (house > 0) notes.push(`住宅ローン控除の、所得税から引ききれない分 ${Math.floor(house).toLocaleString('ja-JP')} 円を、住民税から引きました`);

  // ---- 寄附 ----
  const furusato = sum(a.gifts.filter((x) => x.kind === 'furusato' || x.kind === 'relief' || x.kind === 'both').map((x) => x.amount));
  const only = { city: sum(a.gifts.filter((x) => x.kind === 'city').map((x) => x.amount)), prefecture: sum(a.gifts.filter((x) => x.kind === 'prefecture').map((x) => x.amount)) };
  const room = Math.floor((after * R.donation.incomePercent) / 100);
  const basis = (paid: number, percent: number) => (Math.max(0, Math.min(paid, room) - R.donation.floor) * percent) / 100;
  const giftRate = giftRateOf(law, taxable - gap - basicMore);
  const town = sum(a.gifts.filter((x) => x.kind === 'furusato').map((x) => x.amount));
  const cap = Math.min((levy * R.donation.specialPercent) / 100, law.year >= R.donation.specialMaxFrom ? R.donation.specialMax : Infinity);
  const gift = basis(furusato, 10) + basis(only.city, R.rate.city) + basis(only.prefecture, R.rate.prefecture) + Math.min(cap, Math.max(0, town - R.donation.floor) * giftRate);
  if (a.gifts.some((x) => x.kind === 'other')) notes.push('国や学校などへの寄附は、市区町村が条例で指定していれば、住民税も減ります（計算には入れていません）');
  return { total: floor100(levy - house - gift) + R.flat, levy: Math.floor(levy), taxable, giftRate, notes };
}

/** ふるさと納税の、特例分の率。`taxable` は、住民税の課税所得から控除の差を引いた額（マイナスなら 90%）。 */
export const giftRateOf = (law: IncomeTaxRules, taxable: number): number => 0.9 - (taxable < 0 ? 0 : (incomeTaxOf(law, taxable).percent / 100) * 1.021);

/** ふるさと納税で、自己負担が 2,000 円で済む寄附の上限の目安。住民税がかからなければ 0。 */
export function giftLimit(year: number, t: Pick<ResidentTax, 'levy' | 'giftRate'>): number {
  if (t.levy <= 0) return 0;
  const cap = Math.min((t.levy * R.donation.specialPercent) / 100, year >= R.donation.specialMaxFrom ? R.donation.specialMax : Infinity);
  return Math.floor((cap / t.giftRate + R.donation.floor) / 1000) * 1000;
}

/** 個人事業税の計算のもと。 */
export interface BusinessTaxInput {
  /** 青色申告特別控除の前の、事業の所得（赤字はマイナス。事業が無ければ 0） */
  business: number;
  /** 事業としての規模で貸しているときの、不動産の所得（青色申告特別控除の前）。規模でなければ 0 */
  property: number;
  trade: BkTradeId | null;
  /** 医業などの、社会保険診療の割合（%）。この分にはかからない */
  insuredShare: number;
  /** 前の年から繰り越した赤字 */
  losses: number;
  /** この年に事業をした月の数（開業・廃業の年は 12 より少ない） */
  months: number;
}

/**
 * 翌年に納める個人事業税の見込み。
 *
 * @returns 業種が決まっていないのに、額が業種で変わるときは `null`
 */
export function businessTax(i: BusinessTaxInput): number | null {
  const own = i.trade === 'medical' ? Math.round((i.business * (100 - i.insuredShare)) / 100) : i.business;
  const free = Math.ceil((BUSINESS_TAX.deduction * i.months) / 12);
  const total = own + i.property - i.losses;
  if (total <= free) return 0;
  if (i.trade === null && i.business > 0) return null;
  const rate = i.trade === null ? 0 : BK_TRADES[i.trade].rate;
  // 事業と不動産の率が違うときは、所得の割合で分ける
  const [b, p] = [rate === 0 ? 0 : Math.max(0, own), Math.max(0, i.property)];
  if (b + p === 0) return 0;
  const taxable = floor1000((rate === 0 ? p - Math.max(0, i.losses) : total) - free);
  return floor100((taxable * ((b * rate) / 100 + (p * BK_TRADES.first.rate) / 100)) / (b + p));
}

/** 国民健康保険料の計算の結果。 */
export interface InsuranceEstimate {
  /** 1 年の額 */
  total: number;
  /** 通知書のもとの数字から計算し直した額と、通知書の額が合うか */
  matches: boolean;
}

/**
 * 通知書の率と額で、所得が変わったときの、1 年の国民健康保険料を計算する。区分ごとの上限を超えない。
 *
 * @param baseOf 区分ごとの、もとになる所得（世帯の合計）
 */
export function insuranceOf(n: BkInsuranceNotice, baseOf: (id: BkInsurancePartId, p: BkInsurancePart) => number): InsuranceEstimate {
  const at = (f: typeof baseOf) => sum((Object.entries(n.parts) as [BkInsurancePartId, BkInsurancePart][]).map(([id, p]) => Math.min(p.cap, Math.floor((Math.max(0, f(id, p)) * p.rate) / 100) + p.flat)));
  return { total: floor100(at(baseOf)), matches: Math.abs(at((_, p) => p.base) - n.total) <= Math.max(1_000, n.total * 0.01) };
}

/** 国民健康保険のもとになる所得（総所得金額等 − 43 万円）。 */
export const insuranceBase = (after: number): number => Math.max(0, after - INSURANCE_CAPS.basic);

/** その月の国民年金の保険料。表に無い先の月は、いちばん新しい額。 */
export const pensionMonthly = (month: string): number => PENSION.monthly.filter((x) => x.from <= month).at(-1)?.amount ?? PENSION.monthly[0].amount;

/** その年に国民年金を納める月（20 歳になった月から、60 歳になる月の前の月まで）。生年月日が無ければ、20 歳から 59 歳とみなす。 */
export function pensionMonths(year: number, birthDate: string | null): string[] {
  const all = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  if (!birthDate) return all;
  // 年齢に達するのは、誕生日の前の日
  const before = new Date(Date.parse(`${birthDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 7);
  return all.filter((m) => m >= bkShiftMonth(before, PENSION.ageFrom * 12) && m < bkShiftMonth(before, PENSION.ageTo * 12));
}

/** その年の国民年金の保険料。納める月が無ければ `null`。 */
export function pensionYearly(year: number, birthDate: string | null): number | null {
  const l = pensionMonths(year, birthDate);
  return l.length === 0 || (birthDate !== null && ageAtLeast(birthDate, year - 1, PENSION.ageTo)) ? null : sum(l.map(pensionMonthly));
}
