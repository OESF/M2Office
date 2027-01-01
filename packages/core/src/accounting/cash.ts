/**
 * @file お金の予定（資金繰り表）の計算（仕様書 第58.31.3節、ADR-0238）。帳簿のいまの残りから、日ごとの手元のお金を出す。**推論に計算させない。**
 *
 * 同じお金を 2 度数えないよう、次の順に決める。
 * 1. もう帳簿にあるもの（出した請求書・受け取った請求書・確定した給与・預かった税と社会保険料・カードの残り）は、残りを払う日・入る日に置く
 * 2. これからの月の費用と売上は、年度の見込みと同じ見積もり（`month-shape.ts`）から、**もう帳簿に入った分を引いた残り**だけを置く。
 *    家賃などの毎月の支払いは、その残りの中で日を決めるために使う（足さない）
 * 3. 会社が足した予定・税・借入の返済を足す
 */

import { BK_CASH_LIMITS, BK_LIMITS, bkActsAs, bkMonthEnd, bkNamed, bkShiftMonth, type BkAccount, type BkCashAlert, type BkCashGroup, type BkCashItem, type BkCashMonth, type BkCashSure, type BkCashTry, type BkCashUndated, type BkCashView, type BkEntry, type BkLoan, type BkPlan, type BkRange } from '@m2office/shared';
import { isExcluded, monthsBetween, type Books } from './calc.js';
import { addDays, prevOpenDay } from './deadlines.js';
import { isCostAccount, isLoanAccount, isVariableAccount, usual, type MonthShape } from './month-shape.js';
import type { OpenItem } from './posting.js';
import { nextOpenDay } from './returns/books.js';
import { partyKey, sameParty } from './statement.js';

/** お金の動きの 1 つ。`on` から `to` までに、ならして動く（同じ日なら 1 回）。出るお金はマイナス。 */
export interface CashFlow {
  on: string;
  to: string;
  low: number;
  mid: number;
  high: number;
  group: BkCashGroup;
  sure: BkCashSure;
  label: string;
  /** 費用か売上の月（`usual` と `plan` だけ。売掛と買掛の増減を確かめるのに使う） */
  month: string;
  /** どこから来たか: もう帳簿にある残り・いつもの月の見積もり・会社の予定・税・借入 */
  from: 'open' | 'usual' | 'plan' | 'tax' | 'loan';
  party: string;
  /** 期限を過ぎた入金か */
  overdue?: boolean;
}

/** 計算の材料。 */
export interface CashInput {
  today: string;
  /** 何か月先まで */
  months: number;
  books: Books;
  /** 締めた最後の月（無ければ空） */
  closedTo: string;
  /** いつもの月。見積もれなければ `null` */
  shape: MonthShape | null;
  /** 直近 13 か月の仕訳（取り消したものを除く） */
  entries: BkEntry[];
  cashIds: ReadonlySet<string>;
  /** 口座とカード。`last` は明細の最後の日 */
  banks: { name: string; accountId: string; kind: 'bank' | 'card'; last: string | null }[];
  /** 消し込みの残り */
  open: OpenItem[];
  invoices: { id: string; number: string; party: string; issuedOn: string; dueOn: string | null }[];
  vouchers: { id: string; party: string; date: string | null; dueOn: string | null }[];
  /** 確定した給与（会社の合計だけを使う） */
  runs: { id: string; kind: string; payMonth: string; payDate: string; periodEnd: string }[];
  /** 納期の特例を受けているか */
  special: { tax: boolean; resident: boolean };
  /** 受注のうち、まだ請求していない額（税込） */
  orders: { party: string; dueOn: string | null; amount: number }[];
  plans: BkPlan[];
  loans: BkLoan[];
  /** これから納める税（出るお金はプラスで渡す。戻る税はマイナス） */
  taxes: { label: string; on: string; amount: number; sure: BkCashSure }[];
  sole: boolean;
  /** 事業主の税と保険料（見てよい人のときだけ）。`isTax` は、その支払いの仕訳か（生活費の引き出しと二重に数えないため） */
  owner?: { taxes: CashInput['taxes']; isTax: (e: BkEntry) => boolean };
  tries?: BkCashTry;
}

/** 計算の結果。 */
export interface CashPlan extends Pick<BkCashView, 'until' | 'balance' | 'stale' | 'points' | 'lowest' | 'lowestLow' | 'months' | 'undated' | 'estimated' | 'needSchedule' | 'notes'> {
  flows: CashFlow[];
  /** 明細の入っている最後の日（どの口座も、ここまでは帳簿にある） */
  asOf: string;
  /** 毎月の固定の費用（税込）。見積もれなければ `null` */
  fixed: number | null;
}

const sum = (l: number[]): number => l.reduce((n, x) => n + x, 0);
const monthOf = (d: string): string => d.slice(0, 7);
const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;
const signedLine = (l: BkEntry['lines'][number]): number => (l.side === 'debit' ? l.amount : -l.amount);
const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]!; };
const monthsApart = (a: string, b: string): number => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5)) - Number(a.slice(5));
const isEnd = (d: string): boolean => d === bkMonthEnd(monthOf(d));
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** 月の中の日（無い日は月の終わり）。 */
export const dayIn = (month: string, day: number): string => { const end = bkMonthEnd(month); return day >= Number(end.slice(8)) ? end : `${month}-${String(Math.max(1, day)).padStart(2, '0')}`; };

/**
 * 「何か月後の何日に動くか」のまん中を決める（月末の日は 31 とみる）。
 *
 * @returns 月から日を出す関数。もとが無ければ `null`
 */
export function typicalDay(list: { from: string; to: string }[]): ((month: string) => string) | null {
  if (list.length === 0) return null;
  const n = median(list.map((x) => monthsApart(monthOf(x.from), monthOf(x.to)) * 32 + (isEnd(x.to) ? 31 : Number(x.to.slice(8)))));
  return (month) => dayIn(bkShiftMonth(month, Math.floor(n / 32)), n % 32);
}

/**
 * 相手ごとの、支払期限からの遅れ（第58.31.3節）。過去 3 回以上の入金のまん中の日数。早く払う相手は 0 とする。
 *
 * @returns 相手の言葉（そろえたもの）→ 日数
 */
export function usualLags(entries: BkEntry[], invoices: CashInput['invoices']): Map<string, number> {
  const byId = new Map(invoices.map((d) => [`invoice:${d.id}`, d]));
  const seen = new Map<string, number[]>();
  for (const e of entries) {
    if (e.source === 'invoice') continue;
    for (const ref of new Set(e.lines.filter((l) => l.side === 'credit' && l.ref).map((l) => l.ref))) {
      const d = byId.get(ref);
      if (d?.dueOn) seen.set(partyKey(d.party), [...(seen.get(partyKey(d.party)) ?? []), daysBetween(d.dueOn, e.date)]);
    }
  }
  return new Map([...seen].filter(([, xs]) => xs.length >= BK_CASH_LIMITS.lagCount).map(([k, xs]) => [k, Math.max(0, median(xs))]));
}

/** 日ごとの動きにならす（端数は後ろに寄せない。合計は必ず元の額になる）。 */
function spreadOver(amount: number, n: number): number[] {
  let used = 0;
  return Array.from({ length: n }, (_, i) => { const upTo = Math.round((amount * (i + 1)) / n); const x = upTo - used; used = upTo; return x; });
}

/** 明細の入っている最後の日。口座がいくつもあれば、いちばん古いほう（しばらく動きの無い口座は見ない）。明細が無ければ `null`。 */
export function statementAsOf(banks: { last: string | null }[], today: string): string | null {
  const lasts = banks.flatMap((b) => (b.last && b.last >= addDays(today, -90) ? [b.last] : []));
  return lasts.length > 0 ? lasts.reduce((a, b) => (a < b ? a : b)) : null;
}

/** お金の予定を計算する。 */
export function planCash(i: CashInput): CashPlan {
  const { books, shape, entries, today } = i;
  const { accounts } = books;
  const thisMonth = monthOf(today);
  const until = bkMonthEnd(bkShiftMonth(thisMonth, i.months));
  const lastMonth = monthOf(until);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const flows: CashFlow[] = [];
  const undated: BkCashUndated[] = [];
  const notes: string[] = [];
  const lateBy = (party: string): number => i.tries?.late?.find((x) => sameParty(x.party, party))?.days ?? 0;

  const add = (f: Partial<CashFlow> & Pick<CashFlow, 'on' | 'mid' | 'group' | 'sure' | 'label' | 'from'>) => {
    const { mid, party = '' } = f;
    if (mid === 0 && !f.low && !f.high) return;
    const shift = mid > 0 && f.group === 'in' && party ? lateBy(party) : 0;
    const on = addDays(f.on < today ? today : f.on, shift);
    const to = f.to && addDays(f.to, shift) > on ? addDays(f.to, shift) : on;
    flows.push({ low: mid, high: mid, month: monthOf(f.on), party, ...f, on, to });
  };

  // ---- いまの手元のお金 ----
  const raw = (ids: ReadonlySet<string>) => sum(books.totals.filter((t) => ids.has(t.accountId)).map((t) => (t.side === 'debit' ? t.amount : -t.amount)));
  const balance = raw(i.cashIds);
  const banks = i.banks.filter((b) => b.kind === 'bank');
  const stale = banks.filter((b) => !b.last || b.last < addDays(today, -7)).map((b) => ({ name: b.name, last: b.last }));
  // 明細の入っている最後の日。ここより後に動いたはずのお金は、まだ帳簿に無い
  const asOf = statementAsOf(banks, today) ?? addDays(today, -1);

  // ---- 1. もう帳簿にある残り ----
  const invoiceOf = new Map(i.invoices.map((d) => [`invoice:${d.id}`, d]));
  const voucherOf = new Map(i.vouchers.map((v) => [`voucher:${v.id}`, v]));
  const runOf = new Map(i.runs.map((r) => [r.id, r]));
  const lags = usualLags(entries, i.invoices);

  // 受け取った書類を、いつ払っているか（相手ごと・会社の全体）
  const paid = new Map<string, { from: string; to: string }[]>();
  const receipts: { from: string; to: string }[] = [];
  for (const e of entries) {
    for (const ref of new Set(e.lines.filter((l) => l.ref).map((l) => l.ref))) {
      const v = voucherOf.get(ref);
      if (v?.date && e.source === 'bank') for (const k of ['', partyKey(v.party)]) paid.set(k, [...(paid.get(k) ?? []), { from: v.date, to: e.date }]);
      const d = invoiceOf.get(ref);
      if (d && e.source === 'bank') receipts.push({ from: d.issuedOn, to: e.date });
    }
  }
  const nextEnd = (m: string) => bkMonthEnd(bkShiftMonth(m, 1));
  const payDay = typicalDay(paid.get('') ?? []) ?? nextEnd;
  const receiptDay = typicalDay(receipts) ?? typicalDay(i.invoices.flatMap((d) => (d.dueOn ? [{ from: d.issuedOn, to: d.dueOn }] : []))) ?? nextEnd;

  const people = new Map<string, number>();
  for (const o of i.open) {
    const [kind, key = '', month = ''] = o.ref.split(':');
    if (kind === 'invoice') {
      const d = invoiceOf.get(o.ref);
      const label = `${d?.party || o.party || '請求書'}${d?.number ? `（${d.number}）` : ''}`;
      if (!d?.dueOn) { undated.push({ label, amount: o.amount, why: '支払期限が書いていない請求書です' }); continue; }
      const overdue = d.dueOn < today;
      const on = addDays(d.dueOn, lags.get(partyKey(d.party)) ?? 0);
      if (on < today) { undated.push({ label, amount: o.amount, why: `支払期限（${d.dueOn}）を過ぎています` }); continue; }
      add({ on, mid: o.amount, low: overdue ? 0 : o.amount, group: 'in', sure: 'decided', label, from: 'open', party: d.party, overdue });
    } else if (kind === 'voucher') {
      const v = voucherOf.get(o.ref);
      const party = v?.party || o.party;
      if (v?.dueOn) { add({ on: v.dueOn, mid: o.amount, group: 'out', sure: 'decided', label: party || '受け取った請求書', from: 'open', party }); continue; }
      const own = typicalDay(paid.get(partyKey(party)) ?? []);
      add({ on: (own ?? payDay)(monthOf(v?.date ?? o.date)), mid: o.amount, group: 'out', sure: 'estimate', label: `${party || '受け取った請求書'}（支払期限は見積もり）`, from: 'open', party });
    } else if (kind === 'salary') {
      add({ on: runOf.get(key)?.payDate ?? o.date, mid: o.amount, group: 'out', sure: 'decided', label: '給与の振込', from: 'open' });
    } else if (kind === 'withheld') {
      const on = withheldDay(key, month, i.special);
      if (on) add({ on, mid: o.amount, group: 'out', sure: 'decided', label: WITHHELD[key]!, from: 'open' });
      else people.set(key, (people.get(key) ?? 0) + o.amount);
    } else if (kind === 'person') people.set('person', (people.get('person') ?? 0) + o.amount);
  }
  add({ on: bkMonthEnd(thisMonth), mid: people.get('person') ?? 0, group: 'out', sure: 'estimate', label: '立て替えた経費の精算', from: 'open' });
  const heldOther = sum([...people].filter(([k]) => k !== 'person').map(([, n]) => n));
  if (heldOther !== 0) undated.push({ label: '給与から預かったほかのお金', amount: heldOther, why: '納める日が分かりません' });

  // カードの残り
  const cards = i.banks.filter((b) => b.kind === 'card');
  const cardIds = new Set(cards.map((c) => c.accountId));
  const cardDays: { from: string; to: string }[] = [];
  for (const e of entries) if (e.lines.some((l) => l.side === 'debit' && cardIds.has(l.accountId)) && e.lines.some((l) => l.side === 'credit' && i.cashIds.has(l.accountId))) cardDays.push({ from: `${bkShiftMonth(monthOf(e.date), -1)}-15`, to: e.date });
  const cardDay = typicalDay(cardDays) ?? nextEnd;
  for (const c of cards) {
    const on = cardDay(bkShiftMonth(thisMonth, -1));
    add({ on: on > asOf && on >= today ? on : cardDay(thisMonth), mid: raw(new Set([c.accountId])), group: 'out', sure: cardDays.length > 0 ? 'decided' : 'estimate', label: `${c.name}の引き落とし`, from: 'open' });
  }

  // 書類の分からない、売掛・買掛・未払の残り
  const recent = addDays(today, -62);
  for (const a of accounts) {
    const income = bkActsAs(a, 'receivable') || bkNamed(a, /売掛|未収入金/);
    const debt = !cardIds.has(a.id) && (['payable', 'accrued', 'salary-payable', 'withheld'] as const).some((r) => bkActsAs(a, r));
    if (!income && !debt) continue;
    const rest = (raw(new Set([a.id])) - sum(i.open.filter((o) => o.accountId === a.id).map((o) => o.amount))) * (income ? 1 : -1);
    if (rest <= 0) continue;
    const fresh = sum(entries.filter((e) => e.date >= recent).flatMap((e) => e.lines.filter((l) => l.accountId === a.id && !l.ref && l.side === (income ? 'debit' : 'credit')).map((l) => l.amount)));
    const near = Math.min(rest, fresh);
    const on = (income ? receiptDay : payDay)(bkShiftMonth(thisMonth, -1));
    const sign = income ? 1 : -1;
    if (near > 0) add({ on: on >= today ? on : bkMonthEnd(thisMonth), mid: sign * near, group: income ? 'in' : 'out', sure: 'estimate', label: `${a.name}の残り`, from: 'open' });
    if (rest > near) undated.push({ label: `${a.name}の残り`, amount: sign * (rest - near), why: '相手と日が、帳簿から分かりません' });
  }

  // ---- 2. これからの月の、いつもの売上と費用 ----
  const registered = new Set(i.loans.map((l) => l.accountId));
  const loanRows = i.loans.flatMap((l) => l.rows.map((r) => ({ ...r, loan: l, day: nextOpenDay(r.on) })));
  let fixed: number | null = null;
  if (shape) {
    const ratioOf = (f: (a: BkAccount) => boolean, months: string[]): number => {
      if (!isExcluded(books.settings)) return 1;
      const rows = books.totals.filter((t) => !t.adjusting && months.includes(t.month) && byId.has(t.accountId) && f(byId.get(t.accountId)!));
      const gross = sum(rows.map((t) => (t.side === 'debit' ? t.amount : -t.amount)));
      const net = sum(rows.map((t) => (t.side === 'debit' ? 1 : -1) * (t.amount - t.taxPaid - t.taxReceived)));
      return net === 0 ? 1 : gross / net;
    };
    const booked = (m: string, f: (a: BkAccount) => boolean): number => (m > thisMonth ? 0 : sum(books.totals.filter((t) => !t.adjusting && t.month === m && byId.has(t.accountId) && f(byId.get(t.accountId)!)).map((t) => (t.side === 'debit' ? t.amount : -t.amount))));
    const isSales = (a: BkAccount) => a.section === 'sales';
    const salesRatio = ratioOf(isSales, shape.base);
    const variableRatio = ratioOf(isVariableAccount, shape.base);

    /** その科目の費用が、後払い（請求書・カード・立て替え）になる割合。 */
    const looked = entries.filter((e) => e.date >= `${shape.last3[0]!}-01` && e.source !== 'opening' && !e.adjusting);
    const mixOf = (f: (a: BkAccount) => boolean): { card: number; later: number } => {
      const n = { card: 0, later: 0, now: 0 };
      for (const e of looked) {
        const x = sum(e.lines.filter((l) => byId.has(l.accountId) && f(byId.get(l.accountId)!)).map(signedLine));
        if (x <= 0) continue;
        n[e.lines.some((l) => l.side === 'credit' && cardIds.has(l.accountId)) ? 'card' : e.lines.some((l) => l.side === 'credit' && i.cashIds.has(l.accountId)) ? 'now' : 'later'] += x;
      }
      const all = n.card + n.later + n.now;
      return all === 0 ? { card: 0, later: 0 } : { card: n.card / all, later: n.later / all };
    };
    const sold = looked.map((e) => ({ x: -sum(e.lines.filter((l) => byId.has(l.accountId) && isSales(byId.get(l.accountId)!)).map(signedLine)), later: !e.lines.some((l) => l.side === 'debit' && i.cashIds.has(l.accountId)) })).filter((s) => s.x > 0);
    const creditShare = sold.length > 0 ? sum(sold.filter((s) => s.later).map((s) => s.x)) / sum(sold.map((s) => s.x)) : 0;

    // 毎月の決まった出入り（締めた 3 か月の、どの月にもある相手）。月に 2 回以上あるなら、何回目かで分ける
    type Regular = { key: string; nth: number; label: string; amount: number; day: (m: string) => string };
    const hits = (m: string, accountId: string, side: 'debit' | 'credit') => entries.flatMap((e) => {
      const n = monthOf(e.date) === m && !e.adjusting && e.source !== 'payroll' && e.source !== 'opening' ? sum(e.lines.filter((l) => l.accountId === accountId).map(signedLine)) * (side === 'debit' ? 1 : -1) : 0;
      const key = n > 0 ? partyKey(e.party || e.memo) : '';
      return key.length >= 2 ? [{ key, n, date: e.date, label: e.party || byId.get(accountId)!.name, later: !e.lines.some((l) => i.cashIds.has(l.accountId)) }] : [];
    });
    const regularOf = (accountId: string, side: 'debit' | 'credit'): Regular[] => {
      if (shape.last3.length < 3) return [];
      const byMonth = shape.last3.map((m) => hits(m, accountId, side));
      return [...new Set(byMonth[0]!.map((h) => h.key))].flatMap((key) => {
        const own = byMonth.map((l) => l.filter((h) => h.key === key));
        const times = Math.min(...own.map((l) => l.length));
        return Array.from({ length: times }, (_, nth): Regular => {
          // 回数が月で違うときの余りは、最後の回に足す
          const parts = own.map((l) => (nth === times - 1 ? l.slice(nth) : [l[nth]!]));
          const day = parts.some((l) => l[0]!.later) ? (side === 'debit' ? payDay : receiptDay) : typicalDay(parts.map((l) => ({ from: l[0]!.date, to: l[0]!.date })))!;
          return { key, nth, label: own[0]![0]!.label, amount: usual(parts.map((l) => sum(l.map((h) => h.n)))), day };
        });
      });
    };
    // 明細には入っているが、まだ科目の決まっていない出入り（仮払金・仮受金）。もう残りに入っているので、同じ相手の分を置かない
    const unsettled = (m: string, key: string, side: 'debit' | 'credit'): number => entries.filter((e) => monthOf(e.date) === m && partyKey(e.party || e.memo) === key
      && e.lines.some((l) => l.side === side && byId.has(l.accountId) && bkActsAs(byId.get(l.accountId)!, side === 'debit' ? 'suspense-paid' : 'suspense-received'))).length;
    const settled = (m: string, accountId: string, side: 'debit' | 'credit', r: Regular) => m <= thisMonth && hits(m, accountId, side).filter((h) => h.key === r.key).length > r.nth;
    const held = (m: string, accountId: string, side: 'debit' | 'credit', r: Regular) => m <= thisMonth && !settled(m, accountId, side, r) && hits(m, accountId, side).filter((h) => h.key === r.key).length + unsettled(m, r.key, side) > r.nth;
    const came = (m: string, accountId: string, side: 'debit' | 'credit', r: Regular) => settled(m, accountId, side, r) || held(m, accountId, side, r);

    /** ならして動くお金の、月の中の範囲。 */
    const within = (m: string) => ({ on: m < thisMonth ? today : m === thisMonth ? today : `${m}-01`, to: m < thisMonth ? today : bkMonthEnd(m) });
    const pay = (m: string, amount: number, mix: { card: number; later: number }, label: string) => {
      const card = Math.round(amount * mix.card);
      const later = Math.round(amount * mix.later);
      add({ on: cardDay(m), mid: -card, group: 'out', sure: 'estimate', label, from: 'usual', month: m });
      add({ on: payDay(m), mid: -later, group: 'out', sure: 'estimate', label, from: 'usual', month: m });
      add({ ...within(m), mid: -(amount - card - later), group: 'out', sure: 'estimate', label, from: 'usual', month: m });
    };

    // 明細がまだ月の終わりまで入っていない前の月も、残りを置く
    const months = monthsBetween(i.closedTo ? bkShiftMonth(i.closedTo, 1) : thisMonth, lastMonth).filter((m) => m >= thisMonth || bkMonthEnd(m) > asOf);
    const payroll = payrollModel(entries, i.runs, accounts);
    const isPay = (a: BkAccount) => (['salary', 'officer-pay', 'family-salary'] as const).some((r) => bkActsAs(a, r));
    const isInterest = (a: BkAccount) => bkNamed(a, /支払利息/);
    const rows = shape.fixedRows.map(({ a, n }) => ({ a, n: Math.round(n * ratioOf((x) => x.id === a.id, shape.last3)), regular: regularOf(a.id, n < 0 ? 'debit' : 'credit'), mix: mixOf((x) => x.id === a.id) })).filter((r) => r.n !== 0);
    fixed = -sum(rows.filter((r) => isCostAccount(r.a) || r.a.section === 'other-expense').map((r) => r.n));
    const salesRegular = accounts.filter(isSales).flatMap((a) => regularOf(a.id, 'credit').filter((r) => !i.invoices.some((d) => sameParty(d.party, r.label))).map((r) => ({ ...r, accountId: a.id })));
    const variableMix = mixOf(isVariableAccount);
    const variableRegular = accounts.filter(isVariableAccount).flatMap((a) => regularOf(a.id, 'debit').map((r) => ({ ...r, accountId: a.id })));
    const orders = i.orders.filter((o) => o.dueOn && o.amount > 0).map((o) => ({ ...o, month: monthOf(o.dueOn!) < thisMonth ? thisMonth : monthOf(o.dueOn!) }));
    for (const o of i.orders.filter((x) => !x.dueOn && x.amount > 0)) undated.push({ label: `${o.party}の受注`, amount: o.amount, why: '納める日が決まっていません（売上の見積もりとは別です）' });
    const byMonthSales: number[] = [];

    for (const m of months) {
      // 売上
      const expected = Math.round(Math.round(shape.expected(m)) * salesRatio);
      const done = -booked(m, isSales);
      const due = orders.filter((o) => o.month === m);
      const ordered = sum(due.map((o) => o.amount));
      // 前の月の掛けの売上は、もう請求書から帳簿に入っている
      const left = Math.round(Math.max(0, expected - done) * (m < thisMonth ? 1 - creditShare : 1));
      for (const o of due) add({ on: receiptDay(m), mid: o.amount, group: 'in', sure: 'estimate', label: `${o.party}の受注の残り`, from: 'usual', month: m, party: o.party });
      let usualSales = Math.max(0, left - ordered);
      const credit = m < thisMonth ? 0 : Math.round(usualSales * creditShare);
      add({ on: receiptDay(m), mid: credit, group: 'in', sure: 'estimate', label: 'いつもの売上（掛け）', from: 'usual', month: m });
      usualSales -= credit;
      for (const r of salesRegular) {
        if (held(m, r.accountId, 'credit', r)) usualSales = Math.max(0, usualSales - r.amount);
        if (came(m, r.accountId, 'credit', r)) continue;
        const n = Math.min(r.amount, usualSales);
        add({ on: r.day(m), mid: n, group: 'in', sure: 'regular', label: r.label, from: 'usual', month: m, party: r.label });
        usualSales -= n;
      }
      add({ ...within(m), mid: usualSales, group: 'in', sure: 'estimate', label: 'いつもの売上', from: 'usual', month: m });
      const total = Math.max(expected, done + ordered);
      byMonthSales.push(Math.max(0, total - done));

      // 売上と一緒に動く費用
      let moving = Math.max(0, Math.round((total / salesRatio) * shape.variableRate * variableRatio) - Math.round(Math.max(0, booked(m, isVariableAccount))));
      for (const r of variableRegular) {
        if (held(m, r.accountId, 'debit', r)) moving = Math.max(0, moving - r.amount);
        if (came(m, r.accountId, 'debit', r)) continue;
        const n = Math.min(r.amount, moving);
        add({ on: r.day(m), mid: -n, group: 'out', sure: 'regular', label: r.label, from: 'usual', month: m, party: r.label });
        moving -= n;
      }
      pay(m, moving, variableMix, '仕入れなど、売上と一緒に動く費用');

      // 固定の費用
      for (const r of rows) {
        if (payroll && isPay(r.a)) continue;
        let rest = Math.max(0, Math.abs(r.n) - Math.max(0, booked(m, (a) => a.id === r.a.id) * (r.n < 0 ? 1 : -1)));
        if (isInterest(r.a)) rest = Math.max(0, rest - sum(loanRows.filter((x) => monthOf(x.on) === m).map((x) => x.interest)));
        const sign = r.n < 0 ? -1 : 1;
        const group = sign < 0 ? 'out' as const : 'in' as const;
        for (const g of r.regular) {
          if (held(m, r.a.id, r.n < 0 ? 'debit' : 'credit', g)) rest = Math.max(0, rest - g.amount);
          if (came(m, r.a.id, r.n < 0 ? 'debit' : 'credit', g)) continue;
          const n = Math.min(g.amount, rest);
          add({ on: g.day(m), mid: sign * n, group, sure: 'regular', label: g.label, from: 'usual', month: m, party: g.label });
          rest -= n;
        }
        if (payroll && bkActsAs(r.a, 'welfare')) add({ on: nextOpenDay(bkMonthEnd(m)), mid: -rest, group, sure: 'estimate', label: '社会保険料（会社の負担）', from: 'usual', month: m });
        else if (sign > 0) add({ ...within(m), mid: rest, group, sure: 'estimate', label: r.a.name, from: 'usual', month: m });
        else pay(m, rest, r.mix, r.a.name);
      }

      // 賞与（前の年度の同じ月と同じ額）
      const bonus = Math.max(0, Math.round(shape.bonusOf(m)) - Math.max(0, booked(m, (a) => bkActsAs(a, 'bonus'))));
      if (bonus > 0) {
        const last = entries.find((e) => monthOf(e.date) === bkShiftMonth(m, -12) && e.lines.some((l) => l.side === 'debit' && byId.has(l.accountId) && bkActsAs(byId.get(l.accountId)!, 'bonus')));
        add({ on: prevOpenDay(dayIn(m, last ? Number(last.date.slice(8)) : 10)), mid: -Math.round(bonus * (1 + shape.welfareRate)), group: 'out', sure: 'estimate', label: '賞与（会社が払う社会保険料を含む）', from: 'usual', month: m });
      }
    }

    // 給与。確定していない回だけを、いちばん新しい回と同じ割り振りで置く
    if (payroll) {
      const gross = -sum(rows.filter((r) => isPay(r.a)).map((r) => r.n));
      for (const m of monthsBetween(bkShiftMonth(thisMonth, -1), lastMonth)) {
        const day = prevOpenDay(payroll.day(m));
        if (gross <= 0 || payroll.done.has(m) || (m <= thisMonth && day < addDays(today, -3))) continue;
        const parts = Object.entries(payroll.share).map(([k, r]) => [k, Math.round(gross * r)] as const);
        add({ on: day, mid: -(gross - sum(parts.map(([, n]) => n))), group: 'out', sure: 'estimate', label: '給与の振込', from: 'usual', month: m });
        for (const [k, n] of parts) add({ on: withheldDay(k, monthOf(payroll.day(m)), i.special) ?? bkMonthEnd(m), mid: -n, group: 'out', sure: 'estimate', label: WITHHELD[k] ?? '給与から預かったほかのお金', from: 'usual', month: m });
      }
    }

    // 売上と費用のぶれ（年度の見込みの幅と同じ決め方）
    let width = 0;
    const squares = { s: 0 };
    months.forEach((m, n) => {
      squares.s += (byMonthSales[n]! / salesRatio) ** 2;
      const next = Math.sqrt((shape.ratio * Math.sqrt(squares.s) * (1 - shape.variableRate)) ** 2 + (shape.drift * Math.sqrt(n + 1)) ** 2);
      const d = Math.round(next - width);
      width = next;
      add({ ...within(m), mid: 0, low: -d, high: d, group: 'in', sure: 'estimate', label: '見積もりの幅', from: 'usual', month: m });
    });

    // 費用にならない、毎月の決まった支払い（積み立てなど）
    const skip = (a: BkAccount) => i.cashIds.has(a.id) || cardIds.has(a.id) || isLoanAccount(a) || a.section === 'fixed-asset' || !!a.role || bkNamed(a, /未払|未収|仮|前受/);
    for (const a of accounts.filter((x) => (x.section.endsWith('asset') || x.section.endsWith('liability')) && !skip(x))) {
      for (const g of regularOf(a.id, 'debit')) for (const m of months) if (!came(m, a.id, 'debit', g)) add({ on: g.day(m), mid: -g.amount, group: 'out', sure: 'regular', label: g.label, from: 'usual', month: m, party: g.label });
    }

    // 個人事業: 生活費として引き出すお金
    if (i.sole) {
      const owners = new Set(accounts.filter((a) => bkActsAs(a, 'owner-draw') || bkActsAs(a, 'owner-loan')).map((a) => a.id));
      const draw = (m: string) => sum(entries.filter((e) => monthOf(e.date) === m && e.source !== 'opening' && e.lines.some((l) => i.cashIds.has(l.accountId)) && !i.owner?.isTax(e)).flatMap((e) => e.lines.filter((l) => owners.has(l.accountId)).map(signedLine)));
      const n = Math.max(0, usual(shape.last3.map(draw)));
      for (const m of months) add({ ...within(m), mid: -Math.max(0, n - (m <= thisMonth ? draw(m) : 0)), group: 'out', sure: 'estimate', label: '生活費などの引き出し', from: 'usual', month: m });
      notes.push(i.owner ? '事業主の所得税・住民税・個人事業税・国民健康保険は、「税の見込み」の額を入れました。経理の担当には見えません' : '事業主の所得税と住民税は、入っていません。払う予定があれば、足してください');
    }

    // 予定表の無い借入の返済
    for (const r of shape.repaid) {
      const known = sum(loanRows.filter((x) => x.loan.accountId === r.accountId && monthOf(x.on) === shape.last3.at(-1)).map((x) => x.principal));
      const rest = registered.has(r.accountId) ? r.amount - known : r.amount;
      if (rest <= 0) continue;
      const day = typicalDay(looked.filter((e) => shape.last3.includes(monthOf(e.date)) && e.lines.some((l) => l.accountId === r.accountId && l.side === 'debit')).map((e) => ({ from: e.date, to: e.date }))) ?? bkMonthEnd;
      const keys = new Set(looked.filter((e) => e.lines.some((l) => l.accountId === r.accountId && l.side === 'debit')).map((e) => partyKey(e.party || e.memo)).filter((k) => k.length >= 2));
      for (const m of months.filter((x) => x > thisMonth || ![...keys].some((k) => unsettled(x, k, 'debit') > 0))) add({ on: day(m), mid: -Math.max(0, rest - (m <= thisMonth ? Math.max(0, sum(books.totals.filter((t) => t.month === m && t.accountId === r.accountId && t.side === 'debit').map((t) => t.amount)) - known) : 0)), group: 'loan', sure: 'estimate', label: `${byId.get(r.accountId)!.name}の返済`, from: 'usual', month: m });
    }
    notes.push(shape.seasonal ? 'いつもの売上は、前の年度の同じ月から見積もりました' : `いつもの売上は、締めた ${shape.base.length} か月の平均から見積もりました${shape.known.length < 12 ? '。1 年分の記録がまだ無いので、季節による増減は入っていません' : ''}`);
    notes.push('毎月の固定の費用は、締めた直近 3 か月から見積もりました。一度だけの大きな支払いは除きました');

    // ---- 3. 会社が足した予定 ----
    const gross = isExcluded(books.settings) ? 1.1 : 1;
    const spent = (m: string, n: number) => m === thisMonth && entries.some((e) => monthOf(e.date) === m && ['bank', 'voucher', 'manual'].includes(e.source) && [n, Math.round(n * gross)].some((x) => Math.abs(sum(e.lines.filter((l) => l.side === 'debit').map((l) => l.amount)) - x) <= x * 0.02));
    for (const p of [...i.plans, ...(i.tries?.plans ?? [])]) {
      for (const m of monthsBetween(p.from < thisMonth ? thisMonth : p.from, p.to > lastMonth ? lastMonth : p.to)) {
        const f = { sure: 'plan', label: p.label, from: 'plan', month: m } as const;
        const first = m === thisMonth ? today : `${m}-01`;
        if (p.kind === 'sales') {
          add({ ...f, on: bkMonthEnd(m), mid: Math.round(p.amount * salesRatio), group: 'in' });
          add({ ...f, on: bkMonthEnd(m), mid: -Math.round(p.amount * shape.variableRate * variableRatio), group: 'out', label: `${p.label}と一緒に動く費用` });
        } else if (p.kind === 'pay' || p.kind === 'bonus') {
          add({ ...f, on: payroll ? prevOpenDay(payroll.day(m)) : bkMonthEnd(m), mid: -Math.round(p.amount * (1 + shape.welfareRate)), group: 'out' });
        } else if (p.amount > 0 && p.from === p.to && spent(m, p.amount)) notes.push(`予定の「${p.label}」は、同じ額の支払いがもう帳簿にあるので、数えていません`);
        // 日の分からない支払いは、月の初めに置く（足りなくなる日を、遅く見積もらないため）
        else add({ ...f, on: p.amount > 0 ? first : bkMonthEnd(m), mid: -Math.round(p.amount * gross), group: p.kind === 'asset' ? 'asset' : 'out' });
      }
    }
  } else {
    notes.push('締めた月がまだ足りないので、いつもの売上と費用は入っていません。決まっている入金と支払いだけです');
    for (const p of [...i.plans, ...(i.tries?.plans ?? [])]) {
      for (const m of monthsBetween(p.from < thisMonth ? thisMonth : p.from, p.to > lastMonth ? lastMonth : p.to)) add({ on: p.kind === 'sales' ? bkMonthEnd(m) : m === thisMonth ? today : `${m}-01`, mid: p.kind === 'sales' ? p.amount : -p.amount, group: p.kind === 'sales' ? 'in' : p.kind === 'asset' ? 'asset' : 'out', sure: 'plan', label: p.label, from: 'plan', month: m });
    }
  }

  // ---- 税・借入 ----
  for (const t of [...i.taxes, ...(i.owner?.taxes ?? [])]) add({ on: t.on, mid: -t.amount, group: 'out', sure: t.sure, label: t.label, from: 'tax' });
  for (const r of loanRows) {
    if (r.day <= asOf || monthOf(r.on) > lastMonth || isRepaid(entries, r.loan, r.on, i.cashIds)) continue;
    add({ on: r.day, mid: -(r.principal + r.interest), group: 'loan', sure: 'decided', label: `${r.loan.lender}への返済`, from: 'loan', month: monthOf(r.on) });
  }
  const needSchedule = (shape?.repaid ?? []).filter((r) => !registered.has(r.accountId) && !bkNamed(byId.get(r.accountId)!, /役員/)).map((r) => byId.get(r.accountId)!.name);

  return { ...simulate(flows, balance, today, until), until, asOf, balance, stale, undated: undated.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)), estimated: !!shape, needSchedule, notes, flows, fixed };
}

const WITHHELD: Record<string, string> = { social: '社会保険料（預かった分）', tax: '源泉所得税の納付', resident: '住民税の納付', labor: '労働保険料（預かった分）' };

/**
 * 給与から預かったお金を納める日。休みの日なら次の開いている日。
 *
 * 社会保険料は払った月の末日（前の月の分）、源泉所得税と住民税は次の月の 10 日（納期の特例なら半年ごと）、労働保険料は次の 7 月 10 日。
 */
export function withheldDay(kind: string, payMonth: string, special: { tax: boolean; resident: boolean }): string | null {
  const y = Number(payMonth.slice(0, 4));
  const m = Number(payMonth.slice(5));
  if (kind === 'social') return nextOpenDay(bkMonthEnd(payMonth));
  if (kind === 'tax') return nextOpenDay(special.tax ? (m <= 6 ? `${y}-07-10` : `${y + 1}-01-20`) : `${bkShiftMonth(payMonth, 1)}-10`);
  if (kind === 'resident') return nextOpenDay(special.resident ? (m <= 5 ? `${y}-06-10` : m === 12 ? `${y + 1}-06-10` : `${y}-12-10`) : `${bkShiftMonth(payMonth, 1)}-10`);
  if (kind === 'labor') return nextOpenDay(m < 7 ? `${y}-07-10` : `${y + 1}-07-10`);
  return null;
}

/** いちばん新しい月の給与から、払う日と、預かるお金の割合を出す（会社の合計だけ）。給与をつないでいなければ `null`。 */
function payrollModel(entries: BkEntry[], runs: CashInput['runs'], accounts: BkAccount[]): { day: (m: string) => string; share: Record<string, number>; done: Set<string> } | null {
  const monthly = runs.filter((r) => r.kind === 'monthly').sort((a, b) => a.payDate.localeCompare(b.payDate));
  const last = monthly.at(-1);
  const e = last && entries.find((x) => x.source === 'payroll' && x.sourceId === last.id);
  if (!last || !e) return null;
  const pays = new Set(accounts.filter((a) => (['salary', 'officer-pay', 'family-salary'] as const).some((r) => bkActsAs(a, r))).map((a) => a.id));
  const gross = sum(e.lines.filter((l) => pays.has(l.accountId)).map(signedLine));
  const share: Record<string, number> = {};
  for (const l of e.lines) { const m = /^withheld:([a-z]+):/.exec(l.ref); if (m && gross > 0) share[m[1]!] = (share[m[1]!] ?? 0) - signedLine(l) / gross; }
  const day = typicalDay([{ from: last.periodEnd, to: last.payDate }])!;
  return { day, share: Object.fromEntries(Object.entries(share).filter(([, n]) => n > 0 && n < 1)), done: new Set(monthly.map((r) => monthOf(r.periodEnd))) };
}

/** 予定表のその回を、もう払ったか（帳簿に、近い日の返済があるか）。 */
function isRepaid(entries: BkEntry[], loan: BkLoan, on: string, cashIds: ReadonlySet<string>): boolean {
  const row = loan.rows.find((r) => r.on === on)!;
  // 元金と利息に分けていない仕訳もあるので、口座から出た額でも見る
  return entries.some((e) => Math.abs(daysBetween(on, e.date)) <= BK_CASH_LIMITS.loanDays && e.lines.some((l) => cashIds.has(l.accountId) && l.side === 'credit' && (l.amount === row.principal + row.interest || e.lines.some((x) => x.accountId === loan.accountId && x.side === 'debit' && x.amount === row.principal))));
}

/** 日ごとに足していき、月ごとにまとめる。 */
function simulate(flows: CashFlow[], balance: number, today: string, until: string): Pick<CashPlan, 'points' | 'lowest' | 'lowestLow' | 'months'> {
  const count = daysBetween(today, until) + 1;
  const moves = Array.from({ length: count }, () => ({ low: 0, mid: 0, high: 0 }));
  const groups = new Map<string, Record<BkCashGroup, number>>();
  const items = new Map<string, Map<string, BkCashItem>>();
  for (const f of flows) {
    const first = daysBetween(today, f.on);
    const n = daysBetween(f.on, f.to) + 1;
    const parts = { low: spreadOver(f.low, n), mid: spreadOver(f.mid, n), high: spreadOver(f.high, n) };
    for (let k = 0; k < n && first + k < count; k++) {
      const at = moves[first + k]!;
      at.low += parts.low[k]!; at.mid += parts.mid[k]!; at.high += parts.high[k]!;
      const m = monthOf(addDays(today, first + k));
      const g = groups.get(m) ?? { in: 0, out: 0, asset: 0, loan: 0 };
      g[f.group] += parts.mid[k]!;
      groups.set(m, g);
      if (parts.mid[k] === 0) continue;
      const list = items.get(m) ?? new Map<string, BkCashItem>();
      const key = `${f.group}|${f.sure}|${f.label}`;
      const day = n === 1 ? f.on : '';
      const cur = list.get(key);
      list.set(key, cur ? { ...cur, amount: cur.amount + parts.mid[k]!, on: cur.on === day ? day : '' } : { label: f.label, group: f.group, sure: f.sure, on: day, amount: parts.mid[k]! });
      items.set(m, list);
    }
  }
  const now = { low: balance, mid: balance, high: balance };
  const points = moves.map((x, k) => { now.low += x.low; now.mid += x.mid; now.high += x.high; return { on: addDays(today, k), ...now }; });
  const least = (k: 'low' | 'mid', list = points) => { const p = list.reduce((a, b) => (b[k] < a[k] ? b : a)); return { on: p.on, amount: p[k] }; };
  let opening = balance;
  const months = monthsBetween(monthOf(today), monthOf(until)).map((month): BkCashMonth => {
    const list = points.filter((p) => monthOf(p.on) === month);
    const closing = list.at(-1)!.mid;
    const row = { month, opening, ...(groups.get(month) ?? { in: 0, out: 0, asset: 0, loan: 0 }), closing, low: least('mid', list), items: [...(items.get(month)?.values() ?? [])].filter((x) => x.amount !== 0).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)) };
    opening = closing;
    return row;
  });
  return { points, lowest: least('mid'), lowestLow: least('low'), months };
}

/** 足りなくなる日を探す（第58.31.4節）。低めで 0 円を下回る日が先。見積もれていなければ知らせない。 */
export function findShortage(p: Pick<CashPlan, 'points' | 'estimated'>, line: number): BkCashAlert | null {
  if (!p.estimated) return null;
  const at = (k: 'low' | 'mid', under: number, kind: BkCashAlert['kind']): BkCashAlert | null => {
    const first = p.points.find((x) => x[k] < under);
    return first ? { kind, on: first.on, amount: first[k], gap: under - Math.min(...p.points.map((x) => x[k])) } : null;
  };
  return at('low', 0, 'short') ?? at('mid', line, 'thin');
}

/** 前に知らせたこと。 */
export interface CashNotified { kind: BkCashAlert['kind']; on: string; gap: number }

/**
 * もう一度知らせるか（第58.31.4節）。同じことは 1 回だけ。日が 1 週間以上早まるか、足りない額が半分以上増えたら、もう一度知らせる。
 *
 * @param step これより小さい増え方では知らせない額（毎月の固定の費用の 10 分の 1）
 */
export function shouldTell(now: BkCashAlert, last: CashNotified | null, today: string, step: number): boolean {
  if (!last || last.on < today) return true;
  if (last.kind === 'thin' && now.kind === 'short') return true;
  return daysBetween(now.on, last.on) >= 7 || (now.kind === last.kind && now.gap - last.gap >= Math.max(step, last.gap / 2));
}

/** いちばん効いている理由を 3 つまでと、打てる手の案（第58.31.4節）。額はどれも計算したもの。 */
export function shortageStory(p: CashPlan, alert: BkCashAlert): { reasons: string[]; ideas: string[] } {
  const before = p.flows.filter((f) => f.on <= alert.on);
  const late = [...p.undated.filter((u) => u.amount > 0 && u.why.includes('過ぎて')), ...p.flows.filter((f) => f.overdue).map((f) => ({ label: f.label, amount: f.mid }))];
  const lateSum = sum(late.map((u) => u.amount));
  const grouped = new Map<string, number>();
  for (const f of before.filter((x) => x.mid < 0 && (x.from === 'tax' || x.from === 'plan' || x.from === 'loan' || x.group === 'asset' || x.label.startsWith('賞与') || (x.from === 'open' && x.party)))) grouped.set(f.label, (grouped.get(f.label) ?? 0) - f.mid);
  const usualNet = before.filter((f) => f.from === 'usual' && f.group !== 'loan').reduce((n, f) => n + f.mid, 0);
  const reasons = [
    ...[...grouped].map(([label, amount]) => ({ amount, text: `${label} ${yen(amount)}` })),
    ...(lateSum > 0 ? [{ amount: lateSum, text: `期限を過ぎた請求書の入金 ${yen(lateSum)}（${late.length} 件）が、いつ入るか分からない` }] : []),
    ...(usualNet < 0 ? [{ amount: -usualNet, text: `その日までのいつもの入金より、いつもの支払いが ${yen(-usualNet)}多い` }] : []),
  ].sort((a, b) => b.amount - a.amount).slice(0, 3).map((x) => x.text);
  const big = before.filter((f) => f.from === 'open' && f.party && f.mid < 0).sort((a, b) => a.mid - b.mid)[0];
  const asset = before.filter((f) => f.group === 'asset' && f.mid < 0).sort((a, b) => a.mid - b.mid)[0];
  return {
    reasons,
    ideas: [
      ...(lateSum > 0 ? [`期限を過ぎた入金を確かめる（${yen(lateSum)}）`] : []),
      ...(big ? [`${big.party}への支払いの日を相談する（${yen(-big.mid)}）`] : []),
      ...(asset ? [`「${asset.label}」を先に延ばす（${yen(-asset.mid)}）`] : []),
      `借入を相談する（足りないのは ${yen(alert.gap)}）`,
    ],
  };
}

/** 期間の終わりの手元のお金の幅。 */
export const endOf = (p: Pick<CashPlan, 'points'>): BkRange => { const { low, mid, high } = p.points.at(-1)!; return { low, mid, high }; };

/** 明細の行を、返済の予定表の回に当てる（第58.31.8節）。`differs` は、相手と日は合うが額が違う。 */
export function matchLoan(row: { date: string; amount: number; description: string }, loans: BkLoan[]): { kind: 'matched' | 'differs'; loan: BkLoan; row: BkLoan['rows'][number] } | null {
  if (row.amount >= 0) return null;
  const n = -row.amount;
  const near = loans.flatMap((loan) => loan.rows.filter((r) => Math.abs(daysBetween(r.on, row.date)) <= BK_CASH_LIMITS.loanDays).map((r) => ({ loan, row: r })));
  const named = near.filter((x) => sameParty(x.loan.lender, row.description) || /返済|ヘンサイ|ﾍﾝｻｲ/.test(row.description));
  const same = near.filter((x) => x.row.principal + x.row.interest === n);
  const hit = same.length === 1 ? same : same.filter((x) => sameParty(x.loan.lender, row.description));
  if (hit.length === 1) return { kind: 'matched', ...hit[0]! };
  return same.length === 0 && named.length === 1 ? { kind: 'differs', ...named[0]! } : null;
}

/**
 * 読み取った返済の予定表を確かめる（第58.31.8節）。**合わなければ使わない。**
 *
 * 元金の合計が借りた額と同じか、途中からの予定表なら、どの回も「前の残り − 元金 = 残り」で、最後が 0 円になること。
 */
export function loanProblem(amount: number | null, rows: BkLoan['rows']): string {
  if (rows.length === 0) return '返済の予定を読み取れませんでした';
  if (amount === null || amount <= 0) return '借りた額を読み取れませんでした';
  if (rows.some((r, n) => n > 0 && r.on <= rows[n - 1]!.on)) return '返す日が、順に並んでいません';
  const total = sum(rows.map((r) => r.principal));
  if (total === amount) return '';
  const chained = rows.every((r, n) => r.balance !== null && (n === 0 || rows[n - 1]!.balance! - r.principal === r.balance));
  if (chained && rows.at(-1)!.balance === 0 && total < amount) return '';
  return `元金の合計が ${yen(total)}で、借りた額 ${yen(amount)}と合いません`;
}

/** 受け取る額の上限（読み間違いを止めるため）。 */
export const LOAN_AMOUNT_MAX = BK_LIMITS.amountMax;
