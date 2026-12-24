/**
 * @file 年度の見込みの計算（仕様書 第58.21.2節、ADR-0185）。締めた月は帳簿の額、残りの月は見積もりで、年度の終わりの利益・税・手元のお金を出す。**推論に計算させない。**
 *
 * - 売上: 前の年度の同じ月 × 今年の伸び。前の年度の帳簿が無ければ、締めた月の平均
 * - 売上と一緒に動く費用: 売上に対する、締めた月の割合。動かない費用: 直近 3 か月の平均（一度だけの大きな支払いを除く）。賞与: 前の年度の同じ月
 * - 減価償却などの決算の処理は、決算の画面と同じ計算（`closing-service.ts`）。税額は `tax-estimate.ts`。**すべての月を締めて決算を入れれば、決算の税額と 1 円まで同じになる**
 */

import { bkActsAs, bkIs, bkIsBalance, bkIsDebit, bkNamed, bkShiftMonth, taxRateOn, type BkAccount, type BkClosingKind, type BkOutlookTotals, type BkPlan, type BkRange, type BkTaxEstimate } from '@m2office/shared';
import { bookLines, costShape, isExcluded, monthsBetween, resultByAccount, trialBalance } from './calc.js';
import type { ClosingBuilt } from './closing-service.js';
import { entertainmentOver, estimateTax, officerExcess } from './tax-estimate.js';
import { isWage, usableWages, wageCredit, wageInput, type WageInput } from './wage-credit.js';

const sum = (l: number[]): number => l.reduce((n, x) => n + x, 0);
const ONE_OFF = 100_000;

/** 直近の月のふつうの額。1 か月だけ飛び抜けて大きい額は、一度だけの支払いとみなして除く。 */
export function usual(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s[Math.floor((s.length - 1) / 2)]!;
  const max = s.at(-1)!;
  return Math.round(xs.length >= 3 && max - mid >= ONE_OFF && max > mid * 2 ? mid : sum(xs) / xs.length);
}

/** 見込みの条件の組。特例を入れるときは、この額を動かして計算し直す。 */
export interface Scene {
  /** 税引前の利益（税込で記帳する会社の、納める消費税を引く前） */
  pretax: number;
  /** 従業員の給与の、会社の合計 */
  wages: number;
  /** 税を納める前の、手元のお金 */
  cash: number;
  /** 預かる消費税と、払う消費税 */
  received: number;
  paid: number;
  /** 預かる消費税のうち、食料品 1% の分（簡易課税では、全額が控除される。第58.30.4節） */
  food: number;
  /** 簡易課税の会社が、この年度から原則で計算するか（食料品の特例。第58.30.6節） */
  general?: boolean;
  /** 賃上げの控除を使うか */
  wageCredit: boolean;
  /** 設備の税額控除の額（法人税額の 20% の上限の前） */
  equipment: number;
}

/** 条件の組から計算した結果。 */
export interface Outcome { estimate: BkTaxEstimate; /** 税引前の利益 */ pretax: number; tax: number | null; consumption: number | null; cash: number | null; /** 控除の前の法人税額 */ gross: number; wage: WageInput }

/** 見込みの材料と、計算のしかた。 */
export interface Projection {
  scene: Scene;
  /** 売上の見込みと、低め・高めの幅（売上・利益・預かる消費税） */
  sales: number;
  spread: { sales: number; pretax: number; consumption: number };
  left: string[];
  closed: string[];
  welfareRate: number;
  variableRate: number;
  entertainment: number;
  /** 来年度に同じ売上と仕入があるときの、預かる消費税と払う消費税の増減と、食料品 1% の分（食料品の税率が変わる年度だけ動く） */
  nextTax: { received: number; paid: number; food: number };
  evaluate: (s: Scene) => Outcome;
  notes: string[];
}

/** 決算の処理のうち、まだ帳簿に入れていない分の、利益への影響。 */
function pending(b: ClosingBuilt, kinds: BkClosingKind[]): number {
  const byId = new Map(b.books.accounts.map((a) => [a.id, a]));
  return sum(kinds.filter((k) => b.view.steps.find((x) => x.kind === k)?.entryIds.length === 0).flatMap((k) => (b.drafts.get(k) ?? []).filter((d) => d.adjusting).flatMap((d) => bookLines(d.lines, b.books.settings, b.books.accounts)))
    .filter((l) => { const a = byId.get(l.accountId); return !!a && !bkIsBalance(a.section); }).map((l) => (l.side === 'credit' ? l.amount : -l.amount)));
}

/**
 * 見込みを計算する。
 *
 * @param closedTo 締めた最後の月
 * @param cashIds 現金と預金の科目
 * @returns 見積もれなければ `null`（締めた月が無い）
 */
export function project(b: ClosingBuilt, closedTo: string, plans: BkPlan[], cashIds: ReadonlySet<string>): Projection | null {
  const { view, ledger, books: c, estimate } = b;
  const { answers } = view;
  const { accounts } = c;
  const notes: string[] = [];
  const year = monthsBetween(b.began, view.to);
  const closed = year.filter((m) => m <= closedTo);
  const left = year.filter((m) => m > closedTo);
  const known = monthsBetween(c.start, closedTo < view.to ? closedTo : view.to);
  if (known.length === 0) return null;
  const cache = new Map<string, Map<string, number>>();
  const of = (m: string) => { const r = cache.get(m) ?? resultByAccount(ledger, m, m); cache.set(m, r); return r; };
  const amount = (m: string, f: (a: BkAccount) => boolean) => sum(accounts.filter(f).map((a) => of(m).get(a.id) ?? 0));
  const isSales = (a: BkAccount) => a.section === 'sales';
  const isDep = (a: BkAccount) => bkNamed(a, /減価償却/);
  const isBonus = (a: BkAccount) => bkActsAs(a, 'bonus');
  const isCost = (a: BkAccount) => a.section === 'cogs' || a.section === 'sga';
  const isVariable = (a: BkAccount) => isCost(a) && a.variable;
  const isFixed = (a: BkAccount) => (isCost(a) && !a.variable && !isDep(a) && !isBonus(a)) || a.section === 'other-expense' || a.section === 'other-income';
  const signed = (a: BkAccount) => (bkIsDebit(a.section) ? -1 : 1);
  const salesOf = (m: string) => amount(m, isSales);

  // ---- 売上 ----
  const last12 = known.slice(-12);
  const pairs = closed.filter((m) => bkShiftMonth(m, -12) >= c.start);
  const before = sum(pairs.map((m) => salesOf(bkShiftMonth(m, -12))));
  const growth = pairs.length >= 3 && before > 0 ? sum(pairs.map(salesOf)) / before : 1;
  const base = closed.length >= 3 ? closed : last12;
  const average = sum(base.map(salesOf)) / base.length;
  const seasonal = left.length > 0 && left.every((m) => bkShiftMonth(m, -12) >= c.start);
  const expected = (m: string) => (seasonal ? salesOf(bkShiftMonth(m, -12)) * growth : average);
  if (left.length > 0) {
    notes.push(!seasonal ? `残り ${left.length} か月の売上は、締めた ${base.length} か月の平均で見積もりました（前の年度の同じ月の帳簿が無いため）`
      : pairs.length >= 3 && before > 0 ? `残り ${left.length} か月の売上は、前の年度の同じ月の ${Math.round(growth * 1000) / 10}% で見積もりました（締めた ${pairs.length} か月の比べから）` : `残り ${left.length} か月の売上は、前の年度の同じ月と同じと見積もりました`);
  }
  const leftSales = left.map((m) => Math.round(expected(m)));
  const salesSum = sum(base.map(salesOf));
  const variableRate = salesSum > 0 ? sum(base.map((m) => amount(m, isVariable))) / salesSum : 0;

  // ---- 動かない費用と、賞与 ----
  const last3 = known.slice(-3);
  const fixedRows = accounts.filter(isFixed).map((a) => ({ a, n: signed(a) * usual(last3.map((m) => of(m).get(a.id) ?? 0)) }));
  const fixed = sum(fixedRows.map((x) => x.n));
  const bonuses = left.map((m) => { const p = bkShiftMonth(m, -12); return p >= c.start ? amount(p, isBonus) : 0; });
  if (left.length > 0) notes.push(`毎月の固定の費用は、直近 ${last3.length} か月の平均です。一度だけの大きな支払いは除きました`);
  if (sum(bonuses) > 0) notes.push(`賞与は、前の年度の同じ月と同じ額（${sum(bonuses).toLocaleString('ja-JP')} 円）を入れました`);
  else if (left.length > 0 && known.some((m) => amount(m, isBonus) > 0)) notes.push('残りの月の賞与は、入っていません。払う予定があれば、足してください');
  const shape = costShape(ledger, last12[0]!, last12.at(-1)!);
  const welfareRate = shape.welfareRate ?? 0;

  // ---- 会社が足した予定 ----
  const planned = plans.flatMap((p) => left.filter((m) => m >= p.from && m <= p.to).map(() => p));
  const plan = (k: BkPlan['kind']) => sum(planned.filter((p) => p.kind === k).map((p) => p.amount));
  const planPay = plan('pay') + plan('bonus');
  const planSales = plan('sales');
  if (planSales !== 0 && variableRate > 0) notes.push(`足した売上には、一緒に動く費用（売上の ${Math.round(variableRate * 1000) / 10}%）を見込んでいます`);
  if (planPay !== 0) notes.push(welfareRate > 0 ? `足した給与と賞与には、会社が払う社会保険料（帳簿の割合の ${Math.round(welfareRate * 1000) / 10}%）を見込んでいます` : '足した給与と賞与に、会社が払う社会保険料は入っていません（帳簿にまだ無いため）');
  const planEffect = planSales * (1 - variableRate) - plan('cost') - planPay * (1 + welfareRate);

  // ---- 利益 ----
  const profitOf = (f: (a: BkAccount) => boolean, m: string) => sum(accounts.filter(f).map((a) => signed(a) * (of(m).get(a.id) ?? 0)));
  const isResult = (a: BkAccount) => !bkIsBalance(a.section) && a.section !== 'corporate-tax';
  const actual = sum(closed.map((m) => profitOf(isResult, m)));
  const adjusted = trialBalance({ ...ledger, totals: ledger.totals.filter((t) => t.adjusting && t.month >= b.began && t.month <= view.to) }, b.began, view.to, true).rows.filter((r) => isResult(accounts.find((a) => a.id === r.accountId)!)).reduce((n, r) => n + r.credit - r.debit, 0);
  const rest = leftSales.reduce((n, s) => n + s - Math.round(s * variableRate), 0) + fixed * left.length - Math.round(sum(bonuses) * (1 + welfareRate)) + Math.round(planEffect);
  const closingKinds: BkClosingKind[] = ['assets', 'inventory', 'accruals', 'prepaids', 'bad-debts'];
  const undone = pending(b, closingKinds);
  const open = view.steps.filter((x) => ['assets', 'inventory'].includes(x.kind) && x.stop && x.state === 'todo');
  if (left.length > 0 || open.length > 0) notes.push('減価償却は、固定資産の台帳から計算した年度の分が入っています。在庫の増減・未払・前払は、決算の画面に入れた分だけです');

  // ---- 消費税 ----
  const { settings } = c;
  const taxable = settings.taxpayer === 'taxable' && settings.taxRule !== null;
  const excluded = isExcluded(settings);
  const result = new Set(accounts.filter((a) => !bkIsBalance(a.section)).map((a) => a.id));
  const taxOf = (months: string[], k: 'taxReceived' | 'taxPaid', only: boolean) => sum(ledger.totals.filter((t) => !t.adjusting && months.includes(t.month) && (!only || result.has(t.accountId))).map((t) => ((t.side === 'credit') === (k === 'taxReceived') ? t[k] : -t[k])));
  const costSum = sum(base.map((m) => amount(m, (a) => isCost(a) && !isDep(a))));
  const receivedRate = salesSum > 0 ? taxOf(base, 'taxReceived', true) / salesSum : 0;
  const paidRate = costSum > 0 ? taxOf(base, 'taxPaid', true) / costSum : 0;
  const leftCost = sum(leftSales.map((s) => s * variableRate)) + left.length * -sum(fixedRows.filter((x) => isCost(x.a)).map((x) => x.n));
  const buying = plan('cost') + plan('asset');
  // 食料品の税率が変わる月をまたぐときは、食料品の分だけを、その月の税率に直す。その月の食料品の税率と同じ 8% か 1% の行を、食料品とみなす（変わった後も 8% のままの新聞などは直さない）
  const foodRate = (m: string) => taxRateOn('food', `${m}-01`, c.table);
  /** 食料品の売上と仕入れの、税率 1% あたりの消費税。 */
  const foodUnit = (months: string[], k: 'received' | 'paid', only: boolean) => sum(ledger.totals.filter((t) => !t.adjusting && months.includes(t.month) && (!only || result.has(t.accountId))).map((t) => {
    const r = foodRate(t.month);
    if (r !== 8 && r !== 1) return 0;
    const n = t.low[`${k}${r}`];
    return ((t.side === 'credit') === (k === 'received') ? n : -n) / r;
  }));
  /** 見積もりの元の月の、食料品の消費税（元の月の税率のまま）。 */
  const foodTax = (k: 'received' | 'paid') => sum(base.map((m) => foodUnit([m], k, true) * foodRate(m)));
  /** 残りの月 `m` に、元の月と同じ割合で売り買いしたときの、食料品の消費税の差。 */
  const shift = (m: string, k: 'received' | 'paid', amount: number, total: number) => (total > 0 ? (amount / total) * (foodUnit(base, k, true) * foodRate(m) - foodTax(k)) : 0);
  const monthSales = left.map((m, i) => leftSales[i]! + sum(plans.filter((p) => p.kind === 'sales' && m >= p.from && m <= p.to).map((p) => p.amount)));
  const monthFixed = -sum(fixedRows.filter((x) => isCost(x.a)).map((x) => x.n));
  const movedReceived = Math.round(sum(left.map((m, i) => shift(m, 'received', monthSales[i]!, salesSum))));
  const movedPaid = Math.round(sum(left.map((m, i) => shift(m, 'paid', monthSales[i]! * variableRate + monthFixed, costSum))));
  const leftReceived = Math.round((sum(leftSales) + planSales) * receivedRate) + movedReceived;
  const leftPaid = Math.round((leftCost + planSales * variableRate) * paidRate + (excluded ? buying * 0.1 : (buying * 10) / 110)) + movedPaid;
  const received = taxOf(closed, 'taxReceived', false) + leftReceived;
  const paid = taxOf(closed, 'taxPaid', false) + leftPaid;
  // 税込で記帳する会社では、消費税が変わった分だけ、売上と費用の額も変わる
  const repriced = excluded ? 0 : movedReceived - movedPaid;
  const leftUnit = left.map((_, i) => (salesSum > 0 ? (monthSales[i]! / salesSum) * foodUnit(base, 'received', true) : 0));
  const leftUnitPaid = left.map((_, i) => (costSum > 0 ? ((monthSales[i]! * variableRate + monthFixed) / costSum) * foodUnit(base, 'paid', true) : 0));
  const at1 = (months: string[], units: number[]) => sum(months.map((m, i) => (foodRate(m) === 1 ? units[i]! : 0)));
  const units = { received: closed.map((m) => foodUnit([m], 'received', false)), paid: closed.map((m) => foodUnit([m], 'paid', false)) };
  const food = Math.round(at1(closed, units.received) + at1(left, leftUnit));
  if (movedReceived !== 0 || movedPaid !== 0) notes.push('税率の変わる月からは、食料品の消費税を新しい税率で見積もりました。前の税率の売上と仕入れを、食料品とみなしています');
  const nextTax = ((): Projection['nextTax'] => {
    const rates = Array.from({ length: 12 }, (_, i) => foodRate(bkShiftMonth(view.to, i + 1)));
    const mean = sum(rates) / 12;
    const now = (k: 'received' | 'paid', rest: number[]) => ({ unit: sum(units[k]) + sum(rest), tax: sum(closed.map((m, i) => units[k][i]! * foodRate(m))) + sum(left.map((m, i) => rest[i]! * foodRate(m))) });
    const [r, q] = [now('received', leftUnit), now('paid', leftUnitPaid)];
    return { received: Math.round(r.unit * mean - r.tax), paid: Math.round(q.unit * mean - q.tax), food: Math.round((r.unit * rates.filter((x) => x === 1).length) / 12) };
  })();

  // ---- 手元のお金 ----
  const trial = trialBalance(ledger, b.began, closedTo < view.to ? closedTo : view.to, false);
  const balance = (f: (name: string, id: string) => boolean) => sum(trial.rows.filter((r) => f(r.name, r.accountId)).map((r) => r.closing));
  const loans = accounts.filter((a) => bkNamed(a, /借入/) && a.section.endsWith('liability')).map((a) => a.id);
  const repaid = usual(last3.map((m) => sum(ledger.totals.filter((t) => t.month === m && loans.includes(t.accountId) && t.side === 'debit').map((t) => t.amount))));
  if (left.length > 0 && repaid > 0) notes.push(`借入の元金の返済は、毎月 ${repaid.toLocaleString('ja-JP')} 円を見込んでいます`);
  const owed = balance((n) => /未払法人税|未払消費税/.test(n));
  const cash = balance((_, id) => cashIds.has(id)) - owed + rest + repriced - plan('asset') - repaid * left.length + (excluded ? leftReceived - leftPaid : 0);
  if (left.length > 0) notes.push('手元のお金は、売掛金と買掛金の残りがいまと同じとして計算しています');

  // ---- 賃上げ・交際費・役員の報酬 ----
  const payLeft = fixedRows.filter((x) => isWage(x.a)).reduce((n, x) => n - x.n, 0) * left.length + sum(bonuses);
  const variablePay = leftSales.reduce((n, s) => n + (salesSum > 0 ? (s * sum(base.map((m) => amount(m, (a) => isVariable(a) && isWage(a))))) / salesSum : 0), 0);
  const wagesActual = sum(closed.map((m) => amount(m, isWage))) + (b.wages.now - sum(year.map((m) => amount(m, isWage))));
  const wages = wagesActual + Math.round(payLeft + variablePay) + planPay;
  const isDining = (a: BkAccount) => bkIs(a, 'entertainment') || bkNamed(a, /交際|接待/);
  const entertainment = sum(closed.map((m) => amount(m, isDining))) + fixedRows.filter((x) => isDining(x.a)).reduce((n, x) => n - x.n, 0) * left.length;
  const entOver = left.length === 0 ? estimate.entertainmentOver : entertainmentOver(entertainment, answers.smallDining, estimate.startDay, b.months)?.over ?? 0;
  const payMonths = view.officer.months.filter((m) => m.month <= closedTo);
  const excess = left.length === 0 ? estimate.officerExcess : answers.officerExcess ?? officerExcess([...payMonths, ...left.map((month) => ({ month, amount: payMonths.at(-1)?.amount ?? 0 }))]);
  const told = b.answered.answers.wages;
  const founded = view.partial && answers.founded;
  const endDay = new Date(Date.UTC(Number(view.to.slice(0, 4)), Number(view.to.slice(5)), 0)).toISOString().slice(0, 10);
  const simple = settings.taxRule === 'simple' ? answers.simpleRate : null;
  const step = view.steps.find((x) => x.kind === 'consumption')!;

  const evaluate = (s: Scene): Outcome => {
    const eased = settings.taxRule === 'simple' && !s.general;
    const raw = !taxable || (eased && simple === null) ? null : eased ? Math.floor(((s.received - s.food) * (100 - simple!)) / 100) : s.received - s.paid;
    // すべて締めてあれば、決算と同じ額（申告書の計算）を使う。特例で動いた分だけを足す
    const exact = left.length === 0 && !step.stop && raw !== null && !s.general;
    const atScene = exact && settings.taxRule !== 'simple' ? view.consumption.due - (s.paid - paid) : exact ? view.consumption.due : raw;
    const due = atScene === null ? null : atScene > 0 ? Math.floor(atScene / 100) * 100 : Math.trunc(atScene);
    // 税込で記帳する会社は、納める消費税が費用になる。税抜の会社は、預かった額と払った額の差から納める額を引いた残り（端数と、簡易課税の差）が雑収入になる
    const posted = step.entryIds.length > 0;
    const pretax = s.pretax + (due === null || posted ? 0 : excluded ? s.received - s.paid - due : -due);
    const input = wageInput({ ...told, use: s.wageCredit, ...(told.now.total !== null ? { now: { ...told.now, total: told.now.total + s.wages - wages } } : {}) }, { ...b.wages, now: s.wages }, { from: estimate.startDay, to: endDay, months: b.months, founded });
    const useWages = input.use || usableWages(input.carried, input.from).length > 0;
    let gross = 0;
    const credit = (corporate: number) => { gross = corporate; return (useWages ? wageCredit(input, corporate).total : 0) + Math.min(s.equipment, Math.floor((corporate * 20) / 100)); };
    const more = { ...(estimate.more ?? { adjustments: [], donationOver: () => 0, withheldTax: 0, carriedLoss: null, businessTaxPaid: null, tokyo: false }), credit };
    const tax = estimateTax({ ...estimate, pretax, officerExcess: excess, entertainmentOver: entOver, more });
    const total = tax.stop ? null : tax.total;
    // 消費税を計算できないときは、手元のお金も出さない
    const advance = (answers.interimCorporate?.amount ?? 0) + (answers.interimConsumption?.amount ?? 0);
    return { estimate: tax, pretax, tax: total, consumption: due, cash: total === null || (taxable && due === null) ? null : s.cash - total - (due ?? 0) + advance, gross, wage: input };
  };

  // ---- 幅 ----
  const compare = seasonal && pairs.length >= 3 ? pairs : last12;
  const gaps = compare.map((m) => { const e = seasonal && pairs.length >= 3 ? salesOf(bkShiftMonth(m, -12)) * growth : average; return e > 0 ? salesOf(m) / e - 1 : 0; });
  const ratio = Math.min(0.5, Math.sqrt(sum(gaps.map((x) => x * x)) / Math.max(1, gaps.length - 1)));
  const salesSpread = Math.round(ratio * Math.sqrt(sum(leftSales.map((x) => x * x))));
  const costs = last12.map((m) => profitOf(isFixed, m)).sort((x, y) => x - y);
  const middle = costs[Math.floor((costs.length - 1) / 2)]!;
  const drift = costs.map((x) => Math.abs(x - middle)).sort((x, y) => x - y)[Math.floor((costs.length - 1) / 2)]! * 1.5 * Math.sqrt(left.length);
  const pretaxSpread = Math.round(Math.sqrt((salesSpread * (1 - variableRate)) ** 2 + drift ** 2));
  if (left.length > 0) notes.push(`低めと高めの幅は、締めた ${compare.length} か月の、月ごとのぶれから決めました`);
  return {
    scene: { pretax: actual + adjusted + undone + rest + repriced, wages, cash, received, paid, food, wageCredit: told.use, equipment: 0 },
    sales: sum(closed.map(salesOf)) + sum(leftSales) + planSales + (excluded ? 0 : movedReceived), nextTax, spread: { sales: salesSpread, pretax: pretaxSpread, consumption: Math.round(salesSpread * (simple === null ? receivedRate * (1 - variableRate) : received > 0 ? (receivedRate * (received - food)) / received : receivedRate)) },
    left, closed, welfareRate, variableRate, entertainment, evaluate, notes,
  };
}

/** 条件の組を、低め・ふつう・高めの 3 通りで計算する。 */
export function totalsAt(p: Projection, s: Scene): { totals: BkOutlookTotals; outcome: Outcome } {
  const at = (d: -1 | 0 | 1): Outcome => p.evaluate({ ...s, pretax: s.pretax + d * p.spread.pretax, cash: s.cash + d * p.spread.pretax, received: s.received + d * p.spread.consumption });
  const [low, mid, high] = [at(-1), at(0), at(1)];
  const range = (f: (o: Outcome) => number | null): BkRange | null => { const v = [f(low), f(mid), f(high)]; return v.some((x) => x === null) ? null : { low: v[0]!, mid: v[1]!, high: v[2]! }; };
  return {
    outcome: mid,
    totals: { sales: { low: p.sales - p.spread.sales, mid: p.sales, high: p.sales + p.spread.sales }, pretax: range((o) => o.pretax)!, tax: range((o) => o.tax), consumption: range((o) => o.consumption), cash: range((o) => o.cash) },
  };
}
