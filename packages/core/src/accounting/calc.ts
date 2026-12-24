/**
 * @file 帳簿の計算（仕様書 第58.2節・第58.8節）。試算表・月の損益・「もしも」。**額と合計は、ここだけが作る**（推論に計算させない）。
 *
 * 仕訳の行はいつも税込で持つ。税抜で記帳する会社では、読むときに消費税の分を仮払消費税等・仮受消費税等へ移す。
 * 年度が変わると、損益計算書の科目は 0 に戻り、前の年度までの利益は繰越利益剰余金に入る。
 */

import {
  BK_OWNER_ROLES, BK_SECTIONS, BK_WHAT_IF_NONE, bkFiscalYear, bkIsBalance, bkIsDebit, bkMonthEnd, bkShiftMonth, bkActsAs,
  type BkAccount, type BkEntry, type BkLine, type BkMonthResult, type BkRole, type BkTrial, type BkTrialRow, type BkWhatIf, type BkWhatIfResult, type AccountingSettings,
} from '@m2office/shared';

/** 月・科目・側ごとの合計（置き場が足し算して返す）。 */
export interface MonthTotal {
  month: string;
  adjusting: boolean;
  accountId: string;
  side: 'debit' | 'credit';
  amount: number;
  /** 税抜で記帳するときに、仮払消費税等・仮受消費税等へ移す額 */
  taxPaid: number;
  taxReceived: number;
  /** そのうち 8% と 1% の行の分（食料品の税率が変わる年度の見込みに使う。第58.30.4節） */
  low: LowTax;
}

/** 税率が 8% と 1% の行の消費税。 */
export interface LowTax { paid8: number; paid1: number; received8: number; received1: number }

/** 行の消費税のうち、仮払消費税等へ移す額（控除できない分は費用に残す。1 円未満は切り捨て）。 */
export const deductibleTax = (taxAmount: number, deduct: number): number => Math.floor((taxAmount * deduct) / 100);

/** 税込の額に含まれる消費税（1 円未満は切り捨て）。 */
export const taxIncluded = (amount: number, rate: number): number => Math.floor((amount * rate) / (100 + rate));

/** 仕訳の借方と貸方の合計が合うか（どの行も正の整数で、2 行以上）。 */
export function isBalanced(lines: BkEntry['lines']): boolean {
  if (lines.length < 2 || lines.some((l) => !Number.isSafeInteger(l.amount) || l.amount <= 0)) return false;
  const sum = (side: 'debit' | 'credit') => lines.filter((l) => l.side === side).reduce((n, l) => n + l.amount, 0);
  return sum('debit') === sum('credit');
}

/** 仕訳から、月・科目・側ごとの合計を作る（データベースの足し算と同じ決まり。テスト用のメモリの置き場が使う）。 */
export function totalsOf(entries: BkEntry[]): MonthTotal[] {
  const map = new Map<string, MonthTotal>();
  for (const e of entries) {
    if (e.voidedAt) continue;
    for (const l of e.lines) {
      const month = e.date.slice(0, 7);
      const k = `${month}|${e.adjusting}|${l.accountId}|${l.side}`;
      const t = map.get(k) ?? { month, adjusting: e.adjusting, accountId: l.accountId, side: l.side, amount: 0, taxPaid: 0, taxReceived: 0, low: { paid8: 0, paid1: 0, received8: 0, received1: 0 } };
      t.amount += l.amount;
      const rate = l.tax.rate === 8 || l.tax.rate === 1 ? l.tax.rate : null;
      if (l.tax.kind === 'purchase') { const n = deductibleTax(l.taxAmount, l.tax.deduct); t.taxPaid += n; if (rate) t.low[`paid${rate}`] += n; }
      if (l.tax.kind === 'sales') { t.taxReceived += l.taxAmount; if (rate) t.low[`received${rate}`] += l.taxAmount; }
      map.set(k, t);
    }
  }
  return [...map.values()];
}

/** 税抜で記帳する会社か（免税の会社は税込だけ）。 */
export const isExcluded = (s: Pick<AccountingSettings, 'taxpayer' | 'taxMethod'>): boolean => s.taxpayer === 'taxable' && s.taxMethod === 'excluded';

/** 計算に要るもの。 */
export interface Books {
  accounts: BkAccount[];
  totals: MonthTotal[];
  /** 消費税の扱いと、会社の年度の始まりの月 */
  settings: Pick<AccountingSettings, 'taxpayer' | 'taxMethod'> & { fiscalStartMonth: number };
}

/** 役から科目の ID を引く。 */
export const accountOf = (accounts: BkAccount[], role: BkRole): string => accounts.find((a) => a.role === role)?.id ?? role;

/** 月・科目ごとの動き（借方を正とする）。 */
function moves(b: Books): { month: string; adjusting: boolean; accountId: string; debit: number; credit: number }[] {
  const ex = isExcluded(b.settings);
  const [paid, received] = [accountOf(b.accounts, 'tax-paid'), accountOf(b.accounts, 'tax-received')];
  return b.totals.flatMap((t) => {
    const at = (accountId: string, n: number) => ({ month: t.month, adjusting: t.adjusting, accountId, debit: t.side === 'debit' ? n : 0, credit: t.side === 'credit' ? n : 0 });
    if (!ex || (t.taxPaid === 0 && t.taxReceived === 0)) return [at(t.accountId, t.amount)];
    return [at(t.accountId, t.amount - t.taxPaid - t.taxReceived), ...(t.taxPaid ? [at(paid, t.taxPaid)] : []), ...(t.taxReceived ? [at(received, t.taxReceived)] : [])];
  });
}

/**
 * 試算表を作る。
 *
 * @param from 始めの月（`YYYY-MM`）
 * @param to 終わりの月
 * @param withAdjusting 決算の仕訳を入れるか（`to` の月の分。前の年度の分はいつも入れる）
 */
export function trialBalance(b: Books, from: string, to: string, withAdjusting = false): BkTrial {
  const year = bkFiscalYear(from, b.settings.fiscalStartMonth).from;
  const byId = new Map(b.accounts.map((a) => [a.id, a]));
  const retained = accountOf(b.accounts, 'retained');
  // 個人事業の事業主貸と事業主借は、年度が替わると元入金に入る（第61.5節）
  const owner = new Set(b.accounts.filter((a) => BK_OWNER_ROLES.some((r) => bkActsAs(a, r))).map((a) => a.id));
  const acc = new Map<string, { opening: number; debit: number; credit: number }>();
  const row = (id: string) => { const r = acc.get(id) ?? { opening: 0, debit: 0, credit: 0 }; acc.set(id, r); return r; };
  for (const m of moves(b)) {
    if (m.month > to) continue;
    if (m.month >= from) {
      if (m.adjusting && !withAdjusting) continue;
      const r = row(m.accountId);
      r.debit += m.debit;
      r.credit += m.credit;
      continue;
    }
    const balance = bkIsBalance(byId.get(m.accountId)?.section ?? 'equity');
    // 前の年度の損益は、繰越利益剰余金（個人事業は元入金）に入っている。事業主貸と事業主借も、前の年度の分は元入金に入っている
    row((!balance || owner.has(m.accountId)) && m.month < year ? retained : m.accountId).opening += m.debit - m.credit;
  }
  const rows: BkTrialRow[] = b.accounts.filter((a) => acc.has(a.id)).map((a) => {
    const r = acc.get(a.id)!;
    const sign = bkIsDebit(a.section) ? 1 : -1;
    return { accountId: a.id, name: a.name, section: a.section, opening: norm(sign * r.opening), debit: r.debit, credit: r.credit, closing: norm(sign * (r.opening + r.debit - r.credit)) };
  }).filter((r) => r.opening !== 0 || r.debit !== 0 || r.credit !== 0)
    .sort((x, y) => BK_SECTIONS.indexOf(x.section) - BK_SECTIONS.indexOf(y.section) || byId.get(x.accountId)!.sort - byId.get(y.accountId)!.sort);
  const profit = rows.filter((r) => !bkIsBalance(r.section)).reduce((n, r) => n + r.credit - r.debit, 0);
  return { from, to, rows, debit: rows.reduce((n, r) => n + r.debit, 0), credit: rows.reduce((n, r) => n + r.credit, 0), profit };
}

/** -0 を 0 にする。 */
const norm = (n: number): number => (n === 0 ? 0 : n);

/** 月ごとの損益と、月末の残り。 */
export function monthResults(b: Books, months: string[], closed: ReadonlySet<string>, cashAccounts: ReadonlySet<string>): BkMonthResult[] {
  const byId = new Map(b.accounts.map((a) => [a.id, a]));
  const all = moves(b);
  const roleIds = (roles: BkRole[]) => new Set(roles.map((r) => accountOf(b.accounts, r)));
  const [receivable, payable] = [roleIds(['receivable']), roleIds(['payable', 'accrued', 'salary-payable'])];
  return months.map((month) => {
    const inMonth = all.filter((m) => m.month === month && !m.adjusting);
    const of = (...s: string[]) => inMonth.filter((m) => s.includes(byId.get(m.accountId)?.section ?? '')).reduce((n, m) => n + m.credit - m.debit, 0);
    const until = (ids: ReadonlySet<string>) => all.filter((m) => m.month <= month && ids.has(m.accountId)).reduce((n, m) => n + m.debit - m.credit, 0);
    const sales = of('sales');
    const cogs = norm(-of('cogs'));
    const sga = norm(-of('sga'));
    const ordinary = sales - cogs - sga + of('other-income', 'other-expense');
    return {
      month, closed: closed.has(month), sales, cogs, gross: sales - cogs, sga, operating: sales - cogs - sga, ordinary, profit: ordinary + of('special-income', 'special-loss', 'corporate-tax'),
      cash: until(cashAccounts), receivable: until(receivable), payable: norm(-until(payable)),
    };
  });
}

/** 期間の科目ごとの損益（費用と収益。どちらも正の数で）。 */
export function resultByAccount(b: Books, from: string, to: string): Map<string, number> {
  const byId = new Map(b.accounts.map((a) => [a.id, a]));
  const out = new Map<string, number>();
  for (const m of moves(b)) {
    const a = byId.get(m.accountId);
    if (!a || bkIsBalance(a.section) || m.adjusting || m.month < from || m.month > to) continue;
    out.set(a.id, (out.get(a.id) ?? 0) + (bkIsDebit(a.section) ? m.debit - m.credit : m.credit - m.debit));
  }
  return out;
}

/** 費用を、売上と一緒に動くものと動かないものに分けた月の平均。 */
export interface CostShape {
  months: number;
  sales: number;
  variable: number;
  fixed: number;
  profit: number;
  /** 給与に対する、会社が払う社会保険料の割合（帳簿から。分からなければ `null`） */
  welfareRate: number | null;
}

/** 期間の月の平均を、動く費用と動かない費用に分ける（第58.8.1節「もうけ」）。営業の損益だけを見る。 */
export function costShape(b: Books, from: string, to: string): CostShape {
  let months = 0;
  for (let m = from; m <= to; m = bkShiftMonth(m, 1)) months += 1;
  const r = resultByAccount(b, from, to);
  const sum = (f: (a: BkAccount) => boolean) => b.accounts.filter(f).reduce((n, a) => n + (r.get(a.id) ?? 0), 0);
  const avg = (n: number) => Math.round(n / Math.max(1, months));
  const sales = sum((a) => a.section === 'sales');
  const variable = sum((a) => (a.section === 'cogs' || a.section === 'sga') && a.variable);
  const fixed = sum((a) => (a.section === 'cogs' || a.section === 'sga') && !a.variable);
  const pay = sum((a) => bkActsAs(a, 'salary') || bkActsAs(a, 'bonus') || bkActsAs(a, 'officer-pay'));
  const welfare = sum((a) => bkActsAs(a, 'welfare'));
  return { months, sales: avg(sales), variable: avg(variable), fixed: avg(fixed), profit: avg(sales) - avg(variable) - avg(fixed), welfareRate: pay > 0 && welfare > 0 ? welfare / pay : null };
}

/**
 * 「もしも」を計算する（第58.8.1節）。
 *
 * 値段が変わると売上だけが動き、売る数が変わると売上と動く費用が一緒に動く。固定の費用と人は、そのまま足す。
 */
export function whatIf(shape: CostShape, cash: number, input: Partial<BkWhatIf>): BkWhatIfResult {
  const w = { ...BK_WHAT_IF_NONE, ...input };
  const notes: string[] = [];
  const volume = 1 + w.volumePct / 100;
  const sales = Math.round(shape.sales * (1 + w.pricePct / 100) * volume);
  const variable = Math.round(shape.variable * volume * (1 + w.variablePct / 100));
  let hire = w.hireYen;
  if (w.hireYen !== 0) {
    if (shape.welfareRate === null) notes.push('会社が払う社会保険料は入っていません（帳簿にまだ無いため）');
    else {
      hire = Math.round(w.hireYen * (1 + shape.welfareRate));
      notes.push(`会社が払う社会保険料を、いまの帳簿の割合（給与の ${Math.round(shape.welfareRate * 1000) / 10}%）で足しました`);
    }
  }
  const fixed = shape.fixed + w.fixedYen + hire;
  const profit = sales - variable - fixed;
  const left = cash - w.onceYen;
  if (shape.months < 3) notes.push(`もとにしたのは ${shape.months} か月分だけです`);
  if (shape.variable === 0) notes.push('売上と一緒に動く費用が、帳簿にありません。科目の設定を確かめてください');
  return {
    months: shape.months,
    before: { sales: shape.sales, variable: shape.variable, fixed: shape.fixed, profit: shape.profit },
    after: { sales, variable, fixed, profit }, diff: profit - shape.profit,
    cash: left, cashMonths: profit < 0 ? Math.max(0, Math.floor((left / -profit) * 10) / 10) : null, notes,
  };
}

/** 始めの月から終わりの月までの並び。 */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 240; m = bkShiftMonth(m, 1)) out.push(m);
  return out;
}

/** 日ごとの残高（口座の科目。`from` より前の残高に足していく）。 */
export function dailyBalance(entries: Pick<BkEntry, 'date' | 'lines' | 'voidedAt'>[], accountId: string, opening = 0): Map<string, number> {
  const days = new Map<string, number>();
  for (const e of entries) {
    if (e.voidedAt) continue;
    const n = e.lines.filter((l) => l.accountId === accountId).reduce((s, l) => s + (l.side === 'debit' ? l.amount : -l.amount), 0);
    if (n !== 0) days.set(e.date, (days.get(e.date) ?? 0) + n);
  }
  let total = opening;
  return new Map([...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, n]) => [d, (total += n)]));
}

/** 月の始めの日と終わりの日。 */
export const monthRange = (month: string): { from: string; to: string } => ({ from: `${month}-01`, to: bkMonthEnd(month) });

/** 帳簿に載せる行。税抜で記帳する会社では、消費税の分を仮払消費税等・仮受消費税等の行に分ける。 */
export function bookLines(lines: BkLine[], s: Pick<Books['settings'], 'taxpayer' | 'taxMethod'>, accounts: BkAccount[]): { side: BkLine['side']; accountId: string; amount: number; line: BkLine }[] {
  const ex = isExcluded(s);
  return lines.flatMap((l) => {
    const tax = !ex ? 0 : l.tax.kind === 'purchase' ? deductibleTax(l.taxAmount, l.tax.deduct) : l.tax.kind === 'sales' ? l.taxAmount : 0;
    const main = { side: l.side, accountId: l.accountId, amount: l.amount - tax, line: l };
    return tax === 0 ? [main] : [...(main.amount > 0 ? [main] : []), { side: l.side, accountId: accountOf(accounts, l.tax.kind === 'sales' ? 'tax-received' : 'tax-paid'), amount: tax, line: l }];
  });
}
