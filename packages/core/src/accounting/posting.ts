/**
 * @file M2Office の記録と明細から、仕訳を作る決まり（仕様書 第58.5節・第58.6節）。推論は呼ばない。
 *
 * 請求書は納品の日に売上を立て、経費は確定した額、給与は会社の合計だけを使う。消し込みの相手は行の `ref` で追う。
 * 仕訳の行はいつも正の額にし、マイナスは借方と貸方を入れ替えて表す。
 */

import {
  BK_NO_TAX, purchaseDeduction, taxRateOn,
  type BkAccount, type BkLine, type BkRole, type BkSource, type BkTax, type BkTaxDefault, type BkDecided, type ExpenseItem, type ExpensesSettings, type PayRun, type PaySlip, type TaxRateEntry,
} from '@m2office/shared';
import { invoiceTreatment, routeText, taxLinesOf } from '../expenses/export.js';
import type { StoredDoc } from '../sales-docs/store.js';
import { accountOf, isBalanced, taxIncluded } from './calc.js';
import { partyKey } from './statement.js';

/** これから入れる仕訳。 */
export interface Draft {
  date: string;
  party: string;
  memo: string;
  source: BkSource;
  sourceId: string;
  decided: BkDecided;
  reason: string;
  lines: BkLine[];
  voucherId?: string | null;
  adjusting?: boolean;
}

/** 仕訳の行を作る。0 なら作らず、マイナスなら側を入れ替える。 */
export function line(side: 'debit' | 'credit', accountId: string, amount: number, o: { tax?: BkTax; taxAmount?: number; ref?: string } = {}): BkLine[] {
  if (amount === 0) return [];
  return [{ side: amount > 0 ? side : side === 'debit' ? 'credit' : 'debit', accountId, amount: Math.abs(amount), tax: o.tax ?? BK_NO_TAX, taxAmount: Math.abs(o.taxAmount ?? 0), ref: o.ref ?? '' }];
}

const clip = (s: string, n: number): string => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** 仕入れの行の消費税。 */
export function purchaseTax(date: string, rate: number, qualified: boolean | null): BkTax {
  if (rate === 0) return BK_NO_TAX;
  return { kind: 'purchase', rate, deduct: purchaseDeduction(date, qualified !== false), verified: qualified !== null };
}

/**
 * 科目の既定の区分から、行の消費税を決める。
 *
 * @param qualified 登録番号のある相手か。分からなければ `null`（適格とみなし、締めるときに知らせる）
 */
export function taxFor(account: Pick<BkAccount, 'section'>, tax: BkTaxDefault, date: string, table: TaxRateEntry[], qualified: boolean | null): BkTax {
  if (tax === 'none') return BK_NO_TAX;
  const income = account.section === 'sales' || account.section === 'other-income' || account.section === 'special-income';
  if (tax === 'exempt' || tax === 'export') return income ? { kind: tax === 'export' ? 'sales-export' : 'sales-exempt', rate: 0, deduct: 0, verified: true } : BK_NO_TAX;
  const rate = taxRateOn(tax, date, table);
  return income ? { kind: 'sales', rate, deduct: 0, verified: true } : purchaseTax(date, rate, qualified);
}

/** 消費税の付く行を作る（税込の額から、含まれる消費税を出す）。 */
export const taxedLine = (side: 'debit' | 'credit', accountId: string, amount: number, tax: BkTax, ref = ''): BkLine[] =>
  line(side, accountId, amount, { tax, taxAmount: taxIncluded(Math.abs(amount), tax.rate), ref });

/** 請求書の月ごとの売上（納品の月で分けられたら、その月ごと）。 */
function bySaleMonth(doc: StoredDoc, deliveries: StoredDoc[]): { date: string; lines: { rate: number; base: number; tax: number }[] }[] {
  const whole = [{ date: doc.issuedOn, lines: doc.taxLines }];
  if (deliveries.length === 0 || deliveries.length !== doc.deliveryIds.length) return whole;
  const months = new Map<string, { date: string; base: Map<number, number> }>();
  for (const d of deliveries) {
    const m = months.get(d.issuedOn.slice(0, 7)) ?? { date: d.issuedOn, base: new Map<number, number>() };
    if (d.issuedOn > m.date) m.date = d.issuedOn;
    for (const l of d.taxLines) m.base.set(l.rate, (m.base.get(l.rate) ?? 0) + l.base);
    months.set(d.issuedOn.slice(0, 7), m);
  }
  const list = [...months.values()].sort((a, b) => a.date.localeCompare(b.date));
  const base = (rate: number) => list.reduce((n, m) => n + (m.base.get(rate) ?? 0), 0);
  const rates = new Set([...doc.taxLines.map((l) => l.rate), ...list.flatMap((m) => [...m.base.keys()])]);
  // 納品書の額と請求書の額が合わなければ、分けずに最後の納品の日で 1 つにする
  if ([...rates].some((r) => base(r) !== (doc.taxLines.find((l) => l.rate === r)?.base ?? 0))) return [{ date: list.at(-1)!.date, lines: doc.taxLines }];
  return list.map((m, i) => ({
    date: m.date,
    lines: doc.taxLines.map((l) => {
      const part = m.base.get(l.rate) ?? 0;
      const before = list.slice(0, i).reduce((n, x) => n + Math.floor(((x.base.get(l.rate) ?? 0) * l.rate) / 100), 0);
      // 消費税は請求書の額が正。端数は最後の月に寄せる
      return { rate: l.rate, base: part, tax: i === list.length - 1 ? l.tax - before : Math.floor((part * l.rate) / 100) };
    }),
  }));
}

/**
 * 発行した請求書から、売上の仕訳を作る（取引の日は納品の日。第58.5節）。
 *
 * @param deliveries 請求書にまとめた納品書
 */
export function invoiceDrafts(doc: StoredDoc, deliveries: StoredDoc[], accounts: BkAccount[], taxable: boolean): Draft[] {
  const ref = `invoice:${doc.id}`;
  return bySaleMonth(doc, deliveries).flatMap((m): Draft[] => {
    const sales = m.lines.flatMap((l) => line('credit', accountOf(accounts, 'sales'), l.base + l.tax,
      { tax: !taxable ? BK_NO_TAX : l.rate === 0 ? BK_NO_TAX : { kind: 'sales', rate: l.rate, deduct: 0, verified: true }, taxAmount: taxable ? l.tax : 0 }));
    const total = m.lines.reduce((n, l) => n + l.base + l.tax, 0);
    const lines = [...line('debit', accountOf(accounts, 'receivable'), total, { ref }), ...sales];
    if (!isBalanced(lines)) return [];
    const exempt = taxable && m.lines.some((l) => l.rate === 0 && l.base !== 0);
    return [{
      date: m.date, party: clip(doc.party.name, 80), memo: clip(`請求書 ${doc.number ?? ''}${doc.version > 1 ? `（第 ${doc.version} 版）` : ''} ${doc.subject}`, 200),
      source: 'invoice', sourceId: `${doc.id}#${m.date.slice(0, 7)}`, decided: 'record', reason: exempt ? '消費税のかからない売上があります（非課税なら、科目の消費税を「非課税」に直してください）' : '', lines,
    }];
  });
}

/** 経費の消し込みの相手（人ごとに残りを追う）。 */
export const personRef = (p: ExpenseItem['person']): string => `person:${p.kind}:${p.id}`;

/** 確定した経費 1 件の仕訳（科目と税区分の決まりは、経費の書き出しと同じ。第57.8.1節）。 */
export function expenseDraft(i: ExpenseItem, s: ExpensesSettings, accounts: BkAccount[], taxable: boolean): Draft | null {
  if (!i.date || !i.amount) return null;
  const category = s.categories.find((c) => c.id === i.categoryId);
  const account = accounts.find((a) => a.name === category?.account);
  const t = invoiceTreatment(i, s);
  const deduct = t.kind === 'qualified' ? 100 : t.kind === 'transitional' ? t.percent : 0;
  const lines = [
    ...taxLinesOf(i).flatMap((l) => {
      const tax: BkTax = !taxable || l.rate === 0 ? BK_NO_TAX : { kind: 'purchase', rate: l.rate, deduct, verified: true };
      return taxedLine('debit', account?.id ?? accountOf(accounts, 'misc'), l.amount, tax);
    }),
    ...line('credit', accountOf(accounts, 'accrued'), i.amount, { ref: personRef(i.person) }),
  ];
  if (!isBalanced(lines)) return null;
  return {
    date: i.date, party: clip(i.person.name, 80), memo: clip(`経費 ${category?.label ?? ''} ${routeText(i)} ${i.payee} ${i.note}`, 200), source: 'expense', sourceId: i.id,
    decided: 'record', reason: account ? '' : `「${category?.account ?? ''}」の科目が無いため、雑費に入れました`, lines,
  };
}

/** 給与の 1 回の、会社の合計（人ごとの額と名前は渡さない。第30.4節 H-3・第58.5節）。 */
export interface PayrollTotals {
  runId: string;
  kind: PayRun['kind'];
  payMonth: string;
  payDate: string;
  periodEnd: string;
  people: number;
  /** 従業員の給与と、分ける人の給与（法人は役員の報酬、個人事業は専従者給与。通勤手当と、返す経費を除く） */
  salary: number;
  officer: number;
  commute: number;
  /** 社会保険料（健康・介護・子育て・厚生年金）・雇用保険料・所得税・住民税・ほかの控除 */
  social: number;
  labor: number;
  tax: number;
  resident: number;
  other: number;
  /** 年末調整の還付（不足はマイナス） */
  refund: number;
  /** 給与と一緒に返す経費 */
  expenses: number;
  net: number;
}

/** 明細を、会社の合計にする。**人ごとの値は、この関数から外に出さない。** */
export function payrollTotals(run: PayRun, slips: PaySlip[], officerIds: ReadonlySet<string>): PayrollTotals {
  const t: PayrollTotals = {
    runId: run.id, kind: run.kind, payMonth: run.payMonth, payDate: run.payDate, periodEnd: run.periodEnd, people: slips.length,
    salary: 0, officer: 0, commute: 0, social: 0, labor: 0, tax: 0, resident: 0, other: 0, refund: 0, expenses: 0, net: 0,
  };
  for (const s of slips) {
    const exp = s.meta?.expenses?.amount ?? 0;
    let pay = 0;
    for (const l of s.lines) {
      if (l.kind === 'pay') {
        if (l.code === 'commute') t.commute += l.amount;
        else if (l.code === 'yea') t.refund += l.amount;
        else pay += l.amount;
      } else if (l.code === 'health' || l.code === 'child' || l.code === 'pension') t.social += l.amount;
      else if (l.code === 'employment') t.labor += l.amount;
      else if (l.code === 'income-tax') t.tax += l.amount;
      else if (l.code === 'resident-tax') t.resident += l.amount;
      else if (l.code === 'yea') t.refund -= l.amount;
      else t.other += l.amount;
    }
    // 返す経費は、調整の行として支給（マイナスなら控除）に入っている
    if (exp > 0) pay -= exp; else t.other += exp;
    t.expenses += exp;
    t[officerIds.has(s.employeeId) ? 'officer' : 'salary'] += pay;
    t.net += s.net;
  }
  return t;
}

/**
 * 確定した給与の仕訳。月の給与は働いた月の末日、賞与と年末調整は支払いの日に入れる。
 *
 * @param settled 給与と一緒に返した経費（人ごと。経費の記録から引く）。合計が給与の額と合わなければ、人に分けずに入れる
 * @remarks 会社が払う社会保険料は、納めたとき（預り金を超えた分）に法定福利費へ入れる
 */
/**
 * 個人事業の、家族の従業員の給与の扱い（第61.9節）。青色は届け出た額（`cap`）までを専従者給与にし、超えた分を事業主貸にする。
 * 白色は経費にならない（専従者控除になる）ので、全部を事業主貸にする。`cap` が `null` なら上限をかけない。
 */
export interface FamilyPay { white: boolean; cap: number | null }

export function payrollDraft(t: PayrollTotals, settled: { ref: string; amount: number }[], accounts: BkAccount[], taxable: boolean, family: FamilyPay | null = null): Draft | null {
  const id = (r: BkRole) => accountOf(accounts, r);
  const allowed = !family ? t.officer : family.white ? 0 : family.cap === null ? t.officer : Math.min(t.officer, family.cap);
  const atPeriod = t.kind === 'monthly' || t.kind === 'correction';
  const date = atPeriod ? t.periodEnd : t.payDate;
  const travel = accounts.find((a) => a.id === 'travel')?.id ?? id('misc');
  const held = (k: string) => `withheld:${k}:${t.payMonth}`;
  const lines = [
    // `officer` は、法人では役員の報酬、個人事業では専従者給与（第61.9節）
    ...line('debit', id(t.kind === 'bonus' ? 'bonus' : 'salary'), t.salary), ...line('debit', id(accounts.some((a) => a.role === 'family-salary') ? 'family-salary' : 'officer-pay'), allowed),
    ...line('debit', id('owner-draw'), t.officer - allowed),
    // 通勤手当は、帳簿だけで控除できる（通常必要な分。国税庁 No.6496）
    ...taxedLine('debit', travel, t.commute, taxable ? purchaseTax(date, 10, true) : BK_NO_TAX),
    ...(settled.reduce((n, x) => n + x.amount, 0) === t.expenses ? settled : [{ ref: `payroll-expenses:${t.runId}`, amount: t.expenses }]).flatMap((x) => line('debit', id('accrued'), x.amount, { ref: x.ref })),
    ...line('debit', id('withheld'), t.refund, { ref: held('tax') }),
    ...line('credit', id('withheld'), t.social, { ref: held('social') }), ...line('credit', id('withheld'), t.labor, { ref: held('labor') }),
    ...line('credit', id('withheld'), t.tax, { ref: held('tax') }), ...line('credit', id('withheld'), t.resident, { ref: held('resident') }), ...line('credit', id('withheld'), t.other, { ref: held('other') }),
    ...line('credit', id('salary-payable'), t.net, { ref: `salary:${t.runId}` }),
  ];
  if (!isBalanced(lines)) return null;
  const label = { monthly: '給与', bonus: '賞与', yea: '年末調整', correction: '給与の訂正', trial: '給与' }[t.kind];
  return { date, party: '', memo: `${t.payMonth.replace('-', ' 年 ')} 月支払いの${label}（会社の合計）`, source: 'payroll', sourceId: t.runId, decided: 'record', reason: '', lines };
}

/** もとの書類ごとの、売掛・買掛・未払の残り（`amount` は借方を正とする）。 */
export interface OpenItem {
  ref: string;
  accountId: string;
  amount: number;
  party: string;
  date: string;
}

/** 明細の行と、残りの対応。 */
export type BankMatch =
  /** `withheld` は、報酬から引かれた源泉所得税（個人事業だけ。第61.8節）。事業主貸にする */
  | { kind: 'matched'; items: OpenItem[]; welfare: number; reason: string; withheld?: number }
  /** 額の合うものはあるが、名前が合わない・いくつもある（AI か担当が選ぶ） */
  | { kind: 'candidates'; items: OpenItem[] }
  | { kind: 'none' };

const SOCIAL = /(シヤカイホケン|社会保険|年金|ネンキン|コウセイロウドウ|厚生労働省)/;
const NATIONAL_TAX = /(ゼイムシヨ|税務署|国税|コクゼイ|源泉|ゲンセン)/;
const RESIDENT = /(シミンゼイ|住民税|ジユウミンゼイ|チホウゼイ|地方税|市役所|区役所|シヤクシヨ|クヤクシヨ)/;

/**
 * 明細の行に当たる残りを探す（第58.6節「入金と請求書をつなぐ」）。
 *
 * **額と相手の名前がどちらも合い、当てはまるものが 1 つだけ**のときに `matched`。
 * 社会保険料は、預かった分を超えた額を会社の負担（`welfare`）とする。
 */
/**
 * 報酬・料金から引かれる源泉所得税（No.2798）。100 万円以下は 10.21%、超える部分は 20.42%。1 円未満は切り捨て。
 *
 * @example withholdingOn(100_000) // 10_210
 * @example withholdingOn(1_500_000) // 204_200
 */
export function withholdingOn(base: number): number {
  if (base <= 0) return 0;
  return base <= 1_000_000 ? Math.floor((base * 1021) / 10000) : Math.floor(((base - 1_000_000) * 2042) / 10000) + 102_100;
}

/**
 * 入金が、請求額から源泉所得税を引いた額か（第61.8節）。合えば引かれた額。
 * 源泉の額は、消費税を分けて書いた請求書では税抜の額から、分けていなければ税込の額から計算する。どちらで合っても認める。
 */
export function withheldGap(billed: number, received: number): number | null {
  if (received <= 0 || received >= billed) return null;
  const bases = [billed, Math.floor(billed / 1.1), Math.round(billed / 1.1), Math.ceil(billed / 1.1)];
  for (const b of bases) { const w = withholdingOn(b); if (w > 0 && billed - w === received) return w; }
  return null;
}

/**
 * 明細の行を、M2Office の記録の残りに当てる。
 *
 * @param opt.withholding 報酬から源泉所得税を引かれる個人事業か（第61.8節）。入金が請求額から源泉の額を引いた額でも、名前が合えば当てる
 */
export function matchBank(row: { amount: number; description: string }, open: OpenItem[], opt: { withholding?: boolean } = {}): BankMatch {
  const n = Math.abs(row.amount);
  const key = partyKey(row.description);
  if (row.amount < 0) {
    const held = (k: string) => open.filter((o) => o.ref.startsWith(`withheld:${k}:`) && o.amount < 0).sort((a, b) => a.ref.localeCompare(b.ref));
    if (SOCIAL.test(key) || SOCIAL.test(row.description)) {
      const first = held('social')[0];
      // 会社の負担は、預かった分とほぼ同じ額になる。大きく違えば担当に任せる
      if (first && n >= -first.amount && n <= -first.amount * 3) return { kind: 'matched', items: [first], welfare: n + first.amount, reason: '預かった社会保険料と、会社の負担' };
    }
    for (const [re, k, why] of [[NATIONAL_TAX, 'tax', '預かった所得税'], [RESIDENT, 'resident', '預かった住民税']] as const) {
      if (!re.test(key) && !re.test(row.description)) continue;
      const list = held(k);
      const one = list.find((o) => -o.amount === n);
      if (one) return { kind: 'matched', items: [one], welfare: 0, reason: why };
      if (list.length > 1 && -list.reduce((s, o) => s + o.amount, 0) === n) return { kind: 'matched', items: list, welfare: 0, reason: `${why}（まとめて納付）` };
    }
    const salary = open.filter((o) => o.ref.startsWith('salary:') && -o.amount === n);
    if (salary.length === 1) return { kind: 'matched', items: salary, welfare: 0, reason: '給与の差引支給の合計と同じ額' };
  }
  const same = open.filter((x) => (row.amount > 0 ? x.ref.startsWith('invoice:') && x.amount === n : (x.ref.startsWith('voucher:') || x.ref.startsWith('person:')) && -x.amount === n));
  const named = same.filter((x) => nameIn(key, x.party));
  if (named.length === 1) return { kind: 'matched', items: named, welfare: 0, reason: '額と相手の名前が同じ' };
  if (opt.withholding && row.amount > 0 && same.length === 0) {
    // 報酬から源泉所得税を引かれた入金。名前が合い、差が源泉の額に合うものが 1 つだけのときに当てる（第61.8節）
    const held = open.filter((x) => x.ref.startsWith('invoice:') && nameIn(key, x.party)).map((x) => ({ x, w: withheldGap(x.amount, n) })).filter((y) => y.w !== null);
    if (held.length === 1) return { kind: 'matched', items: [held[0]!.x], welfare: 0, withheld: held[0]!.w!, reason: `請求額から源泉所得税 ${held[0]!.w!.toLocaleString('ja-JP')} 円を引いた入金` };
  }
  return same.length > 0 ? { kind: 'candidates', items: named.length > 1 ? named : same } : { kind: 'none' };
}

function nameIn(key: string, party: string): boolean {
  const p = partyKey(party);
  if (!p || !key) return false;
  const [short, long] = p.length <= key.length ? [p, key] : [key, p];
  return p === key || (short.length >= 3 && long.includes(short));
}

/** 対応した明細の行の仕訳。 */
export function matchedLines(row: { amount: number }, bankAccountId: string, m: Extract<BankMatch, { kind: 'matched' }>, accounts: BkAccount[]): BkLine[] {
  return [
    ...line('debit', bankAccountId, row.amount),
    // 残りを 0 にする向きに入れる
    ...m.items.flatMap((o) => line('credit', o.accountId, o.amount, { ref: o.ref })),
    ...line('debit', accountOf(accounts, 'welfare'), m.welfare),
    // 引かれた源泉所得税は、確定申告で精算する事業主の所得税の前払い（事業主貸。第61.8節）
    ...line('debit', accountOf(accounts, 'owner-draw'), m.withheld ?? 0),
  ];
}

/** 科目を決めた明細の行の仕訳（出金は借方に費用、入金は貸方に収益）。 */
export function accountLines(row: { amount: number }, bankAccountId: string, accountId: string, tax: BkTax): BkLine[] {
  return [...line('debit', bankAccountId, row.amount), ...taxedLine('credit', accountId, row.amount, tax)];
}
