/**
 * @file 帳簿と会社の答えから、法人税の申告書の材料を集める（仕様書 第58.19.3節）。
 *
 * **まだ対応していない形を見つけたら、`stop` に理由を入れる。** 近い額を出して申告書にはしない。帳簿と答えが合わないところは `todo` に入れる。
 */

import {
  BK_CORP_SPECIALS, BK_NO_LEVIES, DEFAULT_CORP_ANSWERS, bkMonthEnd, bkShiftMonth, bkNamed, bkIs, type BkAccount, type BkCorpAnswers, type BkCorpOpening, type BkDonation, type BkEntry, type BkLevies,
} from '@m2office/shared';
import type { ClosingBuilt, CorporateLedger } from '../closing-service.js';
import { CORPORATE_TAX_RATES } from '../law/corporate-tax.js';
import { buildStatements } from '../statements.js';
import type { AccountingStore } from '../store.js';
import type { EstimateMore } from '../tax-estimate.js';
import { equipmentCredit, incentiveAssets, incentiveGaps, type EquipmentInput } from '../equipment.js';
import { usableWages, wageCredit, wageInput, wageStop, type WageInput } from '../wage-credit.js';
import { assetForms } from './corporate-assets.js';
import { businessLoss, carrybackYear, refundedTax } from './carryback.js';
import { donationLimit, usableLosses, type CorpInput } from './corporate.js';
import { carryDetails } from './corporate-details.js';
import { carryOverview } from './corporate-overview.js';

const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const total = (v: BkLevies): number => v.corporate + v.prefecture + v.city + v.business;

/** 預金の利息から引かれる所得税と復興特別所得税の率。 */
const WITHHOLDING = 0.15315;

/** 申告書の様式がそろっている年度（終わりの月）。様式は毎年 4 月に替わる。 */
export const CORP_FORM_RANGE = { from: '2026-04', to: '2027-03' } as const;

/** 会社の答え。`saved` は、この年度に答えがあるか。`carried` は、続きの額を前の年度から写したか。 */
export interface CorpAnswered { answers: BkCorpAnswers; saved: boolean; carried: boolean }

/**
 * 会社の答えを読む。前の年度の申告を出してあれば、株主などの変わりにくい答えと、続きの額（未納の税金・欠損金）を引き継ぐ。
 */
export async function corpAnswers(store: Pick<AccountingStore, 'getReturn' | 'getOutlook' | 'listDeadlines'>, tenantId: string, to: string, founded: boolean, ended: boolean): Promise<CorpAnswered> {
  const [plan, saved, prev] = await Promise.all([ended ? store.getOutlook(tenantId, to) : null, store.getReturn(tenantId, to, 'corporate'), store.getReturn(tenantId, bkShiftMonth(to, -12), 'corporate')]);
  const base = structuredClone(DEFAULT_CORP_ANSWERS);
  if (prev) {
    for (const k of ['blue', 'extended', 'business', 'industry', 'representativeAddress', 'totalShares', 'shareholders', 'tokyo'] as const) if (prev[k] !== undefined) (base as unknown as Record<string, unknown>)[k] = prev[k];
    if (prev.details) base.details = carryDetails(prev.details);
    // 去年のこの年度の額は、今年の比べる額になる
    if (prev.wages) base.wages = { ...base.wages, before: prev.wages.now, certified: prev.wages.certified };
    if (prev.overview) base.overview = carryOverview(prev.overview);
  }
  // 前の年度のうちに青色申告を申請したと入れてあれば、この年度から青色として扱う（第58.23.6節）
  if (base.blue !== true && (await store.listDeadlines(tenantId)).some((x) => x.key === `blue:${bkShiftMonth(to, -12)}` && x.data.status === 'done')) base.blue = true;
  const answers = { ...base, ...(saved ?? {}) };
  // 前の版では、繰戻し還付は「まだ対応していないもの」の 1 つだった
  if (!saved?.carryback && (saved?.specials as string[] | undefined)?.includes('carryback')) answers.carryback = { ...answers.carryback, use: true };
  answers.specials = answers.specials.filter((x) => Object.hasOwn(BK_CORP_SPECIALS, x));
  if (prev?.filed && !answers.carryback.before) {
    const first = `${bkShiftMonth(to, -23)}-01`;
    const [end, began] = [bkMonthEnd(bkShiftMonth(to, -12)), prev.foundedOn ?? first];
    answers.carryback = { ...answers.carryback, before: carrybackYear(prev.filed.boxes, began > first && began <= end ? began : first, end) };
  }
  const carried = answers.opening === null && !!prev?.filed;
  if (carried) { answers.opening = prev!.filed!.carry; if (answers.losses.length === 0) answers.losses = prev!.filed!.losses; }
  if (!saved?.equipment && prev?.filed?.equipment) answers.equipment = prev.filed.equipment;
  if (!saved?.wages && prev?.filed?.wages) answers.wages = { ...answers.wages, carried: prev.filed.wages };
  // 年度が終わったら、「年度の見込み」で選んだ賃上げの控除と共済を、答えの始めの値にする（条件の確かめは、会社が行う）
  const chosen = (id: string) => plan?.answers.chosen?.find((x) => x.id === id);
  if (!saved?.wages && chosen('wages')) answers.wages = { ...answers.wages, use: true };
  if (!saved?.carryback && chosen('carryback')) answers.carryback = { ...answers.carryback, use: true };
  if (!saved?.fund && chosen('fund')) answers.fund = { paid: chosen('fund')!.amount ?? 0, checked: false };
  if (founded) { answers.opening = { unpaid: { ...BK_NO_LEVIES }, refund: { ...BK_NO_LEVIES }, incomeTaxRefund: 0, items: [] }; answers.losses = []; answers.equipment = { invest: 0, strengthen: 0 }; }
  return { answers, saved: saved !== null, carried };
}

/** 決算の「法人税など」を、申告書と同じ所得で見込むための足し引き。 */
export function estimateMore(a: BkCorpAnswers, l: CorporateLedger, startDay: string, months: number, capital: number, wages: WageInput | null, equipment: EquipmentInput | null): EstimateMore {
  const o = a.opening;
  const losses = usableLosses(a.losses, startDay);
  return {
    adjustments: [
      // 前の年度からの続きに答えるまでは、決算の「この年度に納めた事業税」を使う（二重に引かない）
      { label: '法人税等の科目に入れた、前の年度の税金など', amount: o ? -l.other : 0 },
      { label: '費用にした、前の年度の法人税と住民税', amount: o && l.paidAsCost ? o.unpaid.corporate + o.unpaid.prefecture + o.unpaid.city : 0 },
      { label: '前の年度に戻ると計算した事業税', amount: o?.refund.business ?? 0 },
      { label: '戻った所得税', amount: -(o?.incomeTaxRefund ?? 0) },
      ...a.adjustments.map((x) => ({ label: x.label, amount: x.sign === 'add' ? x.amount : -x.amount })),
    ],
    // 費用にした会社では、前の年度の事業税はもう引いてある
    ...(wages || equipment ? { credit: (corporate: number) => (wages ? wageCredit(wages, corporate).total : 0) + (equipment ? equipmentCredit(equipment, corporate).total : 0) } : {}),
    donationOver: (before) => donationLimit(a.donations, before, capital, months).over,
    withheldTax: a.withheld.tax, carriedLoss: losses.length > 0 ? losses.reduce((n, x) => n + x.amount, 0) : null, ...(losses.some((x) => x.local !== undefined || x.back !== undefined) ? { businessLoss: businessLoss(losses), refundedTax: refundedTax(losses) } : {}), businessTaxPaid: o ? (l.paidAsCost ? 0 : o.unpaid.business) + (a.interim?.business ?? 0) : null, tokyo: a.tokyo,
  };
}

/** 賃上げの控除の材料。使わず、繰り越した額も無ければ `null`。 */
export function wagesOf(a: BkCorpAnswers, b: Pick<ClosingBuilt, 'wages' | 'months'>, start: string, to: string, founded: boolean): WageInput | null {
  const i = wageInput(a.wages, b.wages, { from: start, to: bkMonthEnd(to), months: b.months, founded });
  return a.wages.use || usableWages(a.wages.carried, start).length > 0 ? i : null;
}

/** 集めた材料。 */
export interface CorpBooks {
  /** 計算できないときは `null` */
  input: CorpInput | null;
  stop: string;
  todo: string[];
  notes: string[];
  /** 東京 23 区のほかで、地方税の率を直した会社か */
  customLocal: boolean;
  interest: number;
  capital: number;
  donations: BkDonation[];
}

const none: BkCorpOpening = { unpaid: BK_NO_LEVIES, refund: BK_NO_LEVIES, incomeTaxRefund: 0, items: [] };

/** 帳簿から集める。 */
export function corporateFromBooks(b: ClosingBuilt, a: BkCorpAnswers): CorpBooks {
  const { view: closing, books: c, months, ledger, began, corporate: l } = b;
  const { from, to } = closing;
  const founded = closing.partial && closing.answers.founded;
  const start = founded ? a.foundedOn ?? `${c.start}-01` : `${from}-01`;
  const s = buildStatements(ledger, began, to, new Set());
  const byName = (re: RegExp, section?: string): BkAccount[] => c.accounts.filter((x) => bkNamed(x, re) && (!section || x.section === section));
  const amountOf = (ids: BkAccount[]) => ids.map((x) => ({ account: x, amount: movement(b, x.id) })).filter((x) => x.amount !== 0);
  const todo: string[] = [];
  const notes: string[] = [];
  const customLocal = !a.tokyo && (closing.answers.local.inhabitants !== null || closing.answers.local.perCapita !== null);

  // ---- 純資産（別表五(一)） ----
  const pair = (list: typeof s.equity) => ({ open: list.reduce((n, x) => n + x.opening, 0), close: list.reduce((n, x) => n + x.closing, 0) });
  const retainedRow = s.equity.at(-1)!;
  const rest = s.equity.slice(0, -1);
  const isCapital = (n: string) => /^資本金/.test(n);
  const isSurplus = (n: string) => /^資本剰余金$|資本準備金/.test(n);
  const isLegal = (n: string) => /利益準備金/.test(n);
  const isFund = (n: string) => /積立金/.test(n);
  const odd = rest.find((x) => !isCapital(x.name) && !isSurplus(x.name) && !isLegal(x.name) && !isFund(x.name) && (x.opening !== 0 || x.closing !== 0));
  const [capital, surplus, legal] = [pair(rest.filter((x) => isCapital(x.name))), pair(rest.filter((x) => isSurplus(x.name))), pair(rest.filter((x) => isLegal(x.name)))];
  const funds = rest.filter((x) => isFund(x.name) && (x.opening !== 0 || x.closing !== 0)).map((x) => ({ name: x.name, open: x.opening, close: x.closing }));
  const dividend = 0 - retainedRow.other - (legal.close - legal.open) - funds.reduce((n, x) => n + x.close - x.open, 0);

  const donationRows = donationsOf(c.accounts, b.entries);
  const interest = byName(/受取利息/).reduce((n, x) => n + movement(b, x.id), 0);
  const assets = assetForms(closing.assets, to, c.fiscalStartMonth, months);
  const rates = CORPORATE_TAX_RATES.find((r) => start >= r.from && start <= r.until);
  const i = closing.answers.interimCorporate?.amount ?? 0;
  const stop = closing.partial && !founded ? `${c.start.slice(0, 4)} 年 ${Number(c.start.slice(5))} 月から付け始めたため、年度の初めからの数字がそろっていません。この年度の申告書は、前の帳簿と合わせて作ってください`
    : to < CORP_FORM_RANGE.from || to > CORP_FORM_RANGE.to || !rates ? `${CORP_FORM_RANGE.from.replace('-', ' 年 ').replace(' 0', ' ')} 月から ${CORP_FORM_RANGE.to.replace('-', ' 年 ').replace(' 0', ' ')} 月までに終わる年度の様式だけに対応しています`
      : a.specials.length > 0 ? `「${BK_CORP_SPECIALS[a.specials[0]!]}」ときの計算には、まだ対応していません。この年度の申告書は、国税庁の「申告書の書き方」に沿って e-Tax のソフトで作ってください`
        : a.blue === false ? '青色申告の会社だけに対応しています。青色申告の承認を受けると、欠損金の繰り越しなどが使えます（次の年度が始まる前の日までに申請します）'
          : odd ? `純資産の「${odd.name}」があるときの計算には、まだ対応していません`
            : capital.close <= 0 ? '帳簿に資本金がありません。「始めの残高」に資本金を入れてください'
              : capital.close > 100_000_000 ? '資本金が 1 億円までの会社だけに対応しています'
                : dividend < 0 ? `繰越利益剰余金に、利益と配当のほかで増えた額（${yen(-dividend)}）があります。仕訳を確かめてください`
                  : closing.tax.stop ? `決算の「法人税など」が計算できません。${closing.tax.stop}` : assets.stop;
  if (stop) return { input: null, stop, todo, notes, customLocal, interest, capital: capital.close, donations: donationRows };

  // ---- 答えと帳簿の突き合わせ ----
  const o = a.opening ?? none;
  const split = a.interim;
  const paid: BkLevies = split ? { corporate: split.national + split.local + split.defense, prefecture: split.prefecture, city: split.city, business: split.business } : BK_NO_LEVIES;
  if (a.blue === null) todo.push('青色申告の会社かを選んでください');
  if (!a.checked) todo.push('当てはまるものが無いかを確かめてください');
  if (a.opening === null) todo.push('前の年度から続く税金の額を入れてください');
  if (i > 0 && !split) todo.push('中間に納めた額の内訳を入れてください');
  else if (total(paid) !== i) todo.push(`中間に納めた額の内訳の合計（${yen(total(paid))}）を、決算で入れた額（${yen(i)}）に合わせてください`);
  if (founded && a.foundedOn?.slice(0, 7) !== c.start) todo.push('設立の日を入れてください');
  if (customLocal && a.prefecture === null) todo.push('住民税のうち、都道府県の分を入れてください');
  const lateSum = a.late.additional + a.late.overdue + a.late.localOverdue + a.late.stamp;
  const fines = closing.answers.fines - lateSum;
  if (fines < 0) todo.push(`加算税や延滞税の内訳（${yen(lateSum)}）が、決算の「罰金・延滞税など」（${yen(closing.answers.fines)}）より多くなっています`);
  const losses = usableLosses(a.losses, start);
  if (losses.length === 0 && closing.answers.carriedLoss > 0) todo.push(`決算で入れた繰り越した欠損金（${yen(closing.answers.carriedLoss)}）を、年度ごとに入れてください`);
  const booked = donationRows.reduce((n, x) => n + x.amount, 0);
  const listed = a.donations.reduce((n, x) => n + x.amount, 0);
  if (booked > listed) todo.push(`「寄附金」の科目の額（${yen(booked)}）を、寄附の一覧に入れてください（いま ${yen(listed)}）`);
  if (a.donations.some((x) => !x.to || !x.on || x.amount <= 0 || (x.kind !== 'other' && (!x.address || !x.purpose)))) todo.push('寄附の一覧の、空いているところを入れてください');
  if (o.refund.corporate + o.refund.prefecture + o.refund.city + o.refund.business > l.receivable) todo.push(`前の年度に戻ると計算した税金（${yen(total(o.refund))}）が、帳簿の「未収入金」の始めの残り（${yen(l.receivable)}）に入っていません`);
  if (l.other !== 0) {
    const known = a.withheld.tax + lateSum + (l.paidAsCost ? total(o.unpaid) : 0);
    if (l.other < -o.incomeTaxRefund) todo.push('「法人税、住民税及び事業税」がマイナスになっています。戻った税金の仕訳を確かめてください（未収に立てた税金なら、未収入金を減らすのが決まりです。赤字を前の年度に戻して返ってきた税金なら、「前の年度から続く税金」に入れてください）');
    if (l.other > known) todo.push(`「法人税、住民税及び事業税」に、分からない額（${yen(l.other - known)}）が入っています。前の年度の税金なら「前の年度から続く税金」に、引かれた所得税や延滞税なら、それぞれの欄に入れてください`);
  }
  if (a.withheld.tax > a.withheld.income) todo.push('利息から引かれた所得税が、利息の額より多くなっています');
  if (a.totalShares === null || a.shareholders.length === 0) todo.push('株主を入れてください');
  else if (a.shareholders.reduce((n, h) => n + h.shares, 0) > a.totalShares) todo.push('株主の株数の合計が、発行済みの株数より多くなっています');
  else if (a.shareholders.some((h) => !h.name || !h.address || h.shares <= 0)) todo.push('株主の名前・住所・株数を入れてください');
  if (!a.business || !a.industry) todo.push('事業種目と業種を入れてください');
  if (!a.representativeAddress) todo.push('代表者の住所を入れてください');
  const wages = wagesOf(a, b, start, to, founded);
  if (wages && a.wages.use) {
    const no = wageStop(wages);
    if (b.wages.beforeMonths === 0 && a.wages.before.total === null) todo.push('賃上げの控除: 前の年度の従業員の給与の合計を入れてください（帳簿に 1 年分がそろっていません）');
    else if (no) todo.push(`賃上げの控除: ${no}。「使う」を外してください`);
    else if (wageCredit(wages, 1_000_000).limit === 0) notes.push('従業員の給与が前の年度より 1.5% 以上増えていないので、賃上げの控除は 0 円です');
    if (!a.wages.checked) todo.push('賃上げの控除: 条件を確かめてください');
  }
  for (const x of incentiveAssets(closing.assets, start, bkMonthEnd(to))) { const gaps = incentiveGaps(x, bkMonthEnd(to)); if (gaps.length > 0) todo.push(`設備の特例: 決算の固定資産の「${x.name}」に、${gaps.join('・')}を入れてください`); }
  if (a.fund.paid > 0 && !a.fund.checked) todo.push('経営セーフティ共済: 入り直した契約ではないことを確かめてください');
  if (!a.decidedOn || a.decidedOn <= bkMonthEnd(to)) todo.push('決算を確定した日（株主総会の日）を入れてください');

  // ---- 法人税等の計上。まだ入れていなければ、入れたとみなして計算する ----
  const t = closing.tax;
  const local = customLocal ? { prefecture: Math.min(a.prefecture ?? 0, t.levies.city), city: t.levies.city - Math.min(a.prefecture ?? 0, t.levies.city) } : { prefecture: t.levies.prefecture, city: t.levies.city };
  const levies: BkLevies = { corporate: t.levies.corporate, ...local, business: t.levies.business };
  const keys = Object.keys(levies) as (keyof BkLevies)[];
  const step = closing.steps.find((x) => x.kind === 'corporate')!;
  const missing = step.entryIds.length === 0;
  const reserve = { ...l.reserve };
  let { net } = s;
  const back = keys.reduce((n, k) => n + Math.max(0, paid[k] - levies[k]), 0);
  if (missing) {
    todo.push('決算の「法人税など」を入れてください');
    net += l.interim - total(levies);
    reserve.added += keys.reduce((n, k) => n + Math.max(0, levies[k] - paid[k]), 0);
  } else {
    // 帳簿で仮払（未収）に残っている税金が、申告書の戻る税金と同じか
    const cost = c.accounts.filter((x) => x.section === 'corporate-tax').reduce((n, x) => n + movement(b, x.id), 0);
    const asset = i + reserve.added + l.other - cost;
    if (asset !== back) todo.push(`戻る税金の額（${yen(back)}）が、決算で未収に立てた額（${yen(asset)}）と違います。決算の「法人税など」を入れ直してください`);
    else if (step.state === 'stale') notes.push('決算で計上した「法人税など」が、申告書の税額と違います。決算で入れ直すと、そろいます');
  }
  const lines = amountOf(byName(/交際|接待/).concat(c.accounts.filter((x) => bkIs(x, 'entertainment') && !bkNamed(x, /交際|接待/))));
  let small = closing.answers.smallDining;
  const entertainment = lines.map((x) => { const part = Math.min(small, Math.max(0, x.amount)); small -= part; return { name: x.account.name, amount: x.amount, small: part }; });

  if (dividend > 0) notes.push(`繰越利益剰余金から減った ${yen(dividend)}を、この年度に出した配当とみなしました`);
  if (surplus.close > 0) notes.push('資本剰余金は、資本準備金とみなしました');
  if (interest > 0 && a.withheld.tax === 0) { const gross = Math.round(interest / (1 - WITHHOLDING)); notes.push(`受取利息が ${yen(interest)}あります。利息から引かれた所得税を入れると、法人税から引けます（手取りで記帳していれば、引かれる前は ${yen(gross)}、所得税は ${yen(Math.floor(gross * WITHHOLDING))}くらいです。通帳や計算書で確かめてください）`); }
  if (l.paidAsCost) notes.push('前の年度の税金は、納めたときに費用にしたとみなしました');
  return {
    stop: '', todo, notes, customLocal, interest, capital: capital.close, donations: donationRows,
    input: {
      from: start, to: bkMonthEnd(to), months, rates: rates!, net, dividend, sales: s.income.length > 0 ? salesOf(b) : 0, capital, surplus, legal, funds, retained: { open: retainedRow.opening, close: retainedRow.closing + (net - s.net) },
      reserve, interim: split ?? { national: 0, local: 0, defense: 0, prefecture: 0, city: 0, business: 0 }, levies: { prefecture: levies.prefecture, city: levies.city, business: levies.business }, opening: o, paidAsCost: l.paidAsCost,
      officerExcess: closing.answers.officerExcess ?? closing.officer.excess, entertainment, late: a.late, fines: Math.max(0, fines), adjustments: a.adjustments, donations: a.donations, withheld: a.withheld, losses, equipment: b.equipment, totalShares: a.totalShares ?? 0, shareholders: a.shareholders, assets, wages, employees: closing.answers.employees ?? 0, fund: a.fund.paid, carryback: a.carryback.use && a.carryback.before && !founded ? { amount: a.carryback.amount, before: a.carryback.before } : null,
    },
  };
}

/** 年度の中の、損益の科目の動き（費用と収益。どちらも正の数で。決算の仕訳を含む）。 */
function movement(b: ClosingBuilt, accountId: string): number {
  const a = b.books.accounts.find((x) => x.id === accountId)!;
  const credit = a.section === 'sales' || a.section === 'other-income' || a.section === 'special-income';
  return b.ledger.totals.filter((t) => t.accountId === accountId && t.month >= b.began && t.month <= b.view.to).reduce((n, t) => n + ((t.side === 'credit') === credit ? 1 : -1) * (t.amount - (b.ledger.settings.taxpayer === 'taxable' && b.ledger.settings.taxMethod === 'excluded' ? t.taxPaid + t.taxReceived : 0)), 0);
}

const salesOf = (b: ClosingBuilt): number => b.books.accounts.filter((x) => x.section === 'sales').reduce((n, x) => n + movement(b, x.id), 0);

/** 「寄附金」の科目の仕訳を、寄附の一覧の形にする（区分は会社が選ぶ）。 */
export function donationsOf(accounts: BkAccount[], entries: BkEntry[]): BkDonation[] {
  const ids = new Set(accounts.filter((x) => bkIs(x, 'donation') || bkNamed(x, /寄附|寄付/)).map((x) => x.id));
  return entries.filter((e) => !e.voidedAt).flatMap((e) => e.lines.filter((x) => ids.has(x.accountId)).map((x): BkDonation => ({ on: e.date, to: e.party, address: '', purpose: e.memo, kind: 'other', amount: x.side === 'debit' ? x.amount : -x.amount })));
}
