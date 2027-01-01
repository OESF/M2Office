/**
 * @file 銀行に出す資料の計算と、PDF・Excel（仕様書 第58.31.10節・第58.31.18節、ADR-0238）。**推論に計算させない。**
 *
 * 過ぎた月の実績は、預金と現金の動いた仕訳を、相手の科目で分ける。先の月は「お金の予定」（`cash.ts`）をそのまま使う。
 * 締めていない月と予定には、そのことを書く。悪い数字は隠さない。借りられるかは判定しない。
 */

import { BK_BUDGET_LINES, BK_STORY_PARTS, bkNamed, type BkAccount, type BkBankLoan, type BkBankMonth, type BkBankStory, type BkBorrow, type BkBudgetLine, type BkBudgetView, type BkCashMonth, type BkEntry, type BkLoan, type BkMonthResult, type BkStatements, type BkStoryPart } from '@m2office/shared';
import { renderWorkbook } from '../files/sheet.js';
import { isExcluded, trialBalance, type Books } from './calc.js';
import { drawStatements, drawTrial, EQUITY_COLUMNS, openPdf, resultRows, statementRows, TRIAL_COLUMNS, trialRows } from './export.js';
import { isLoanAccount } from './month-shape.js';

const sum = (l: number[]): number => l.reduce((n, x) => n + x, 0);
const yen = (n: number): string => `${n < 0 ? '△' : ''}${Math.abs(n).toLocaleString('ja-JP')} 円`;
const num = (n: number | null): string => (n === null ? '' : n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
const monthText = (m: string): string => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
const dayText = (d: string): string => `${monthText(d.slice(0, 7))} ${Number(d.slice(8))} 日`;
const signed = (l: BkEntry['lines'][number]): number => (l.side === 'debit' ? l.amount : -l.amount);

/** 月の中の、お金の動きの合計。出るお金はマイナス。 */
export type CashMoves = Pick<BkBankMonth, 'in' | 'out' | 'asset' | 'loan'>;

/**
 * 仕訳から、月ごとのお金の動きを、相手の科目で分けて足す。分けた額の合計は、預金と現金の増減と必ず同じになる。
 *
 * @param entries 取り消していない仕訳。始めの残高は数えない
 */
export function cashMoves(entries: readonly BkEntry[], accounts: readonly BkAccount[], cashIds: ReadonlySet<string>): Map<string, CashMoves> {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out = new Map<string, CashMoves>();
  for (const e of entries) {
    if (e.source === 'opening' || e.voidedAt || !e.lines.some((l) => cashIds.has(l.accountId))) continue;
    const m = out.get(e.date.slice(0, 7)) ?? { in: 0, out: 0, asset: 0, loan: 0 };
    const others = e.lines.filter((l) => !cashIds.has(l.accountId)).map((l) => ({ a: byId.get(l.accountId), n: -signed(l) }));
    const loan = others.some((x) => x.a && isLoanAccount(x.a));
    let rest = 0;
    for (const { a, n } of others) {
      // 返済と一緒に払った利息は、返済に入れる
      if (a && (isLoanAccount(a) || (loan && bkNamed(a, /支払利息/)))) m.loan += n;
      else if (a?.section === 'fixed-asset') m.asset += n;
      else rest += n;
    }
    if (rest > 0) m.in += rest; else m.out += rest;
    out.set(e.date.slice(0, 7), m);
  }
  return out;
}

/** 借りたときの計算に足りないもの。 */
export function borrowMissing(b: BkBorrow | null): string[] {
  return !b ? [] : [b.amount === null ? 'いくら借りるか' : '', b.month === null ? 'いつ借りるか' : '', b.years === null ? '何年で返すか' : ''].filter(Boolean);
}

/** 返済の 1 回。 */
export interface BorrowRow { month: string; principal: number; interest: number }

/**
 * 新しい借入の返済。借りた次の月から、元金を毎月同じ額ずつ返す（端数は最後の回）。利率が分からなければ、利息は 0 のまま。
 *
 * @returns 額・月・年数のどれかが分からなければ `null`
 */
export function borrowRows(b: BkBorrow | null, shift: (month: string, n: number) => string): BorrowRow[] | null {
  if (!b || b.amount === null || b.month === null || b.years === null) return null;
  const count = Math.max(1, Math.round(b.years * 12));
  const each = Math.floor(b.amount / count);
  let left = b.amount;
  return Array.from({ length: count }, (_, k) => {
    const principal = k === count - 1 ? left : each;
    const interest = Math.floor((left * (b.rate ?? 0)) / 1200);
    left -= principal;
    return { month: shift(b.month!, k + 1), principal, interest };
  });
}

/** 新しい借入の返済を、文にする。 */
export function borrowText(b: BkBorrow | null, rows: BorrowRow[] | null): string {
  if (!b || !rows) return '';
  const first = rows[0]!;
  return `${monthText(b.month!)}に ${yen(b.amount!)}を借り、${monthText(first.month)}から ${rows.length} 回で返すと、毎月返す元金は ${yen(first.principal)}です。`
    + (b.rate === null ? '利率が分からないので、利息は入っていません。' : `利息は年 ${b.rate}% で、はじめの月が ${yen(first.interest)}、全部で ${yen(sum(rows.map((r) => r.interest)))}です。`)
    + '元金を毎月同じ額ずつ返し、返し始めを遅らせない計算です。';
}

/**
 * 資金繰り表の月を並べる。過ぎた月は帳簿の実績、今月は今日までの実績と残りの予定、先の月は予定。
 *
 * @param o.closing 帳簿の、月末の現金と預金（過ぎた月）
 * @param o.plan お金の予定。1 つめは今月（今日から）
 */
export function bankMonths(o: { past: string[]; closedTo: string; closing: (month: string) => number; moves: ReadonlyMap<string, CashMoves>; plan: readonly BkCashMonth[]; borrow: BkBorrow | null; rows: BorrowRow[] | null }): BkBankMonth[] {
  const none: CashMoves = { in: 0, out: 0, asset: 0, loan: 0 };
  let extra = 0;
  const month = (m: string, state: BkBankMonth['state'], v: CashMoves, closing: number): BkBankMonth => {
    const borrowed = o.rows && state !== 'closed' && state !== 'open' && o.borrow!.month === m ? o.borrow!.amount! : 0;
    const row = o.rows?.find((r) => r.month === m);
    const repaid = row ? -(row.principal + row.interest) : 0;
    extra += borrowed + repaid;
    return { month: m, state, opening: closing - v.in - v.out - v.asset - v.loan, ...v, closing, borrowed, repaid, closingWith: closing + extra };
  };
  return [
    ...o.past.map((m) => month(m, m <= o.closedTo ? 'closed' : 'open', o.moves.get(m) ?? none, o.closing(m))),
    ...o.plan.map((p, n) => {
      const done = n === 0 ? o.moves.get(p.month) ?? none : none;
      return month(p.month, n === 0 ? 'now' : 'plan', { in: p.in + done.in, out: p.out + done.out, asset: p.asset + done.asset, loan: p.loan + done.loan }, p.closing);
    }),
  ];
}

/**
 * 借入の一覧。返済の予定表の入った借入と、予定表の無い借入の科目の残り。
 *
 * @param asOf 明細の入っている最後の日
 */
export function bankLoans(loans: readonly BkLoan[], views: readonly { id: string; left: number; next: { principal: number; interest: number } | null; last: string; gap: number }[], books: Books): { rows: BkBankLoan[]; notes: string[] } {
  const rows: BkBankLoan[] = [];
  const notes: string[] = [];
  for (const l of loans) {
    const v = views.find((x) => x.id === l.id);
    if (!v || v.left <= 0) continue;
    rows.push({ lender: l.lender, amount: l.amount, left: v.left, monthly: v.next ? v.next.principal + v.next.interest : null, last: v.last });
  }
  for (const a of books.accounts.filter(isLoanAccount)) {
    const own = loans.filter((l) => l.accountId === a.id);
    const left = -sum(books.totals.filter((t) => t.accountId === a.id).map((t) => (t.side === 'debit' ? t.amount : -t.amount)));
    if (own.length === 0) { if (left > 0) rows.push({ lender: `${a.name}（返済の予定表なし）`, amount: null, left, monthly: null, last: null }); continue; }
    const gap = views.find((x) => x.id === own[0]!.id)?.gap ?? 0;
    if (gap !== 0) notes.push(`${a.name}は、帳簿の残り（${yen(left)}）と、返済の予定表の残りが ${yen(Math.abs(gap))}違います`);
  }
  return { rows: rows.sort((x, y) => y.left - x.left), notes };
}

/** 資料 1 式の中身。 */
export interface BankPack {
  company: { name: string; address: string; phone: string };
  today: string;
  now: Date;
  books: Books;
  story: BkBankStory | null;
  months: BkBankMonth[];
  withBorrow: boolean;
  borrowText: string;
  /** 資金繰り表の下に書くこと */
  cashNotes: string[];
  /** 締めた最後の月までの試算表。年度を閉じた月で終わっていれば `null`（決算書と同じになる） */
  trial: { from: string; to: string; results: BkMonthResult[] } | null;
  /** 閉じた年度の決算書（新しい順） */
  statements: BkStatements[];
  loans: { rows: BkBankLoan[]; notes: string[] };
  budget: BkBudgetView | null;
}

const STATE = { closed: '', open: '（締める前）', now: '（途中）', plan: '（予定）' } as const;
const storyParts = (s: BkBankStory | null): [string, string][] => (Object.entries(BK_STORY_PARTS) as [BkStoryPart, string][]).flatMap(([k, label]) => (s?.[k].trim() ? [[label, s[k].trim()] as [string, string]] : []));

/** 資金繰り表の行。 */
function cashRows(p: BankPack): { label: string; values: number[]; strong: boolean }[] {
  const row = (label: string, f: (m: BkBankMonth) => number, strong = false) => ({ label, values: p.months.map(f), strong });
  return [
    row('月の初めの残り', (m) => m.opening, true), row('本業の入金', (m) => m.in), row('本業の出金', (m) => m.out), row('設備', (m) => m.asset), row('借入と返済', (m) => m.loan), row('月末の残り', (m) => m.closing, true),
    ...(p.withBorrow ? [row('新しく借りるお金', (m) => m.borrowed), row('新しい借入の返済', (m) => m.repaid), row('借りたときの月末の残り', (m) => m.closingWith, true)] : []),
  ];
}

const LOAN_HEAD = ['借りた先', '借りた額', '残り', '毎月の返済', '終わる月'];
const loanRow = (l: BkBankLoan): (string | number)[] => [l.lender, l.amount ?? '分かりません', l.left, l.monthly ?? '分かりません', l.last ? monthText(l.last.slice(0, 7)) : '分かりません'];
const BUDGET_HEAD = ['', '実績', '予算', '差', '年度の予算', '着地の見込み'];
function budgetRows(v: BkBudgetView): (string | number)[][] {
  const c = v.compare!;
  return (Object.entries(BK_BUDGET_LINES) as [BkBudgetLine, string][]).map(([k, label]) => [label, c.sofar.actual[k], c.sofar.budget[k], c.sofar.actual[k] - c.sofar.budget[k], v.budget!.year[k], v.landing ? v.landing[k] : '']);
}

/** 1 つの PDF にまとめる。並びは、説明・資金繰り・試算表・決算書・借入・予算。 */
export async function bankPdf(p: BankPack): Promise<Uint8Array> {
  const kit = await openPdf();
  const made = `${p.today.replace(/-/g, '/')} に M2Office で作成`;
  const name = p.company.name ? `${p.company.name}　` : '';
  const tall: [number, number] = [595, 842];
  const parts = storyParts(p.story);
  if (parts.length > 0) {
    const title = '会社の説明';
    const d = kit.table(tall, made);
    const sub = `${name}${dayText(p.today)}`;
    d.start(title, sub);
    d.text(title, sub, [...[p.company.address, p.company.phone ? `電話 ${p.company.phone}` : ''].filter(Boolean), ''], 9);
    for (const [label, text] of parts) { d.head(title, sub, label); d.text(title, sub, [...text.split('\n'), ''], 10); }
    if (p.borrowText) { d.head(title, sub, '借りたときの返済'); d.text(title, sub, [p.borrowText], 10); }
  }
  {
    const title = '資金繰り表';
    const d = kit.table([842, 595], `*は、締める前の月です。予定は、いまの帳簿と会社の予定からの見込みです。${made}`);
    const sub = `${name}${monthText(p.months[0]!.month)} から ${monthText(p.months.at(-1)!.month)}　単位: 円`;
    d.start(title, sub);
    const w = Math.min(66, (770 - 110) / p.months.length);
    d.table(title, sub, ['', ...p.months.map((m) => `${Number(m.month.slice(5))}月${m.state === 'open' ? '*' : m.state === 'now' ? '途中' : m.state === 'plan' ? '予定' : ''}`)],
      cashRows(p).map((r) => ({ cells: [r.label, ...r.values.map(num)], strong: r.strong, band: r.strong })), [110, ...p.months.map(() => w)], 1, p.months.length > 12 ? 6.5 : 7);
    d.text(title, sub, ['', ...p.cashNotes.map((n) => `・${n}`)], 8.5);
  }
  if (p.trial) drawTrial(kit, { books: p.books, ...p.trial, company: p.company.name, closed: true, now: p.now });
  for (const s of p.statements) drawStatements(kit, s, isExcluded(p.books.settings), p.now);
  if (p.loans.rows.length > 0) {
    const title = '借入の一覧';
    const d = kit.table(tall, made);
    const sub = `${name}${dayText(p.today)}　単位: 円`;
    d.start(title, sub);
    d.table(title, sub, LOAN_HEAD, [
      ...p.loans.rows.map((l) => ({ cells: loanRow(l).map((c) => (typeof c === 'number' ? num(c) : c)) })),
      { cells: ['合計', '', num(sum(p.loans.rows.map((l) => l.left))), '', ''], strong: true, band: true },
    ], [193, 85, 85, 80, 80], 1, 9);
    d.text(title, sub, ['', ...(p.loans.rows.some((l) => l.monthly !== null) ? ['毎月の返済は、次に払う元金と利息です。'] : []), ...p.loans.notes.map((n) => `・${n}`)], 9);
  }
  if (p.budget?.compare && p.budget.budget) {
    const title = '予算と実績';
    const d = kit.table(tall, `決算の前の数字です。着地の見込みは、締めた月の実績に、残りの月の見込みを足したものです。${made}`);
    const sub = `${name}${monthText(p.budget.from)} から ${monthText(p.budget.compare.month)}まで　単位: 円`;
    d.start(title, sub);
    d.table(title, sub, BUDGET_HEAD, budgetRows(p.budget).map((r) => ({ cells: r.map((c) => (typeof c === 'number' ? num(c) : c)) })), [103, 84, 84, 84, 84, 84], 1, 9);
  }
  return kit.pdf.save();
}

/** 1 つの Excel にまとめる（1 つの書類が 1 枚のシート）。 */
export async function bankXlsx(p: BankPack): Promise<Uint8Array> {
  const parts = storyParts(p.story);
  const trial = p.trial && trialBalance(p.books, p.trial.from, p.trial.to, true);
  return renderWorkbook([
    ...(parts.length > 0 ? [{ title: '会社の説明', columns: ['項目', '中身'], rows: [['会社の名前', p.company.name], ['住所', p.company.address], ['電話', p.company.phone], ...parts, ...(p.borrowText ? [['借りたときの返済', p.borrowText]] : [])] }] : []),
    { title: '資金繰り表', columns: ['', ...p.months.map((m) => `${m.month}${STATE[m.state]}`)], rows: [...cashRows(p).map((r) => [r.label, ...r.values]), [''], ...p.cashNotes.map((n) => [n])] },
    ...(p.trial && trial ? [
      { title: '試算表', columns: TRIAL_COLUMNS, rows: trialRows(trial) },
      { title: '月の推移', columns: ['', ...p.trial.results.map((r) => r.month), '合計'], rows: resultRows(p.trial.results) },
    ] : []),
    ...p.statements.flatMap((s) => [
      { title: `貸借対照表 ${s.to}`, columns: ['科目', '額'], rows: statementRows([...s.balance.assets, ...s.balance.liabilities]) },
      { title: `損益計算書 ${s.to}`, columns: ['科目', '額'], rows: statementRows(s.income) },
      { title: `株主資本等変動計算書 ${s.to}`, columns: EQUITY_COLUMNS, rows: s.equity.map((e) => [e.name, e.opening, e.profit, e.other, e.closing]) },
      { title: `キャッシュフロー計算書 ${s.to}`, columns: ['', '額'], rows: statementRows(s.cashflow) },
    ]),
    ...(p.loans.rows.length > 0 ? [{ title: '借入の一覧', columns: LOAN_HEAD, rows: [...p.loans.rows.map(loanRow), ...p.loans.notes.map((n) => [n])] }] : []),
    ...(p.budget?.compare && p.budget.budget ? [{ title: '予算と実績', columns: BUDGET_HEAD, rows: budgetRows(p.budget) }] : []),
  ]);
}
