/**
 * @file 会計の「予算」の計算（仕様書 第58.31.5節、ADR-0238）。前の年度の実績からの下書き・言葉で頼まれた直し・実績との差・着地の見込み。
 *
 * **額はすべてここで計算する。推論には、何をどれだけ変えるかの読み取りだけをさせる。** 増やすか減らすかの符号と、期間での割り算もここで行う。
 * 予算は科目と部門の行で持つので、部門の予算を足すと会社の予算になる。並べるのは営業の利益まで（利息・特別な損益・税金は入れない）。
 */

import {
  BK_BUDGET_LIMITS, BK_LIMITS, bkActsAs, bkShiftMonth, type BkAccount, type BkBudgetChange, type BkBudgetEdit, type BkBudgetGap, type BkBudgetRow, type BkBudgetSums, type BkPlan,
} from '@m2office/shared';
import { accountOf } from './calc.js';
import { isCostAccount, isDepreciation, isSalesAccount, isVariableAccount, usual, type MonthShape } from './month-shape.js';
import { splitAmount, type UnitMove } from './units.js';

const sum = (l: number[]): number => l.reduce((n, x) => n + x, 0);
const yen = (n: number): string => `${Math.round(n).toLocaleString('ja-JP')} 円`;
const monthText = (m: string): string => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
/** 予算に並べる科目か。 */
export const isBudgetAccount = (a: BkAccount): boolean => isSalesAccount(a) || isCostAccount(a);
/** 下書きの額は千円にそろえる。 */
const round = (n: number): number => { const r = Math.round(n / 1000) * 1000; return r === 0 ? 0 : r; };

/** 計算に要るもの。 */
export interface BudgetContext {
  accounts: BkAccount[];
  /** 年度の月の並び（12 か月） */
  months: string[];
  /** 給与に対する、会社が払う社会保険料の割合 */
  welfareRate: number;
}

/**
 * 下書きのもとを作る。前の年度の同じ月の実績を入れ、無い月はこれまでの平均にする。
 *
 * @param o.start 帳簿を付け始めた月
 * @param o.closedTo 締めた最後の月
 * @returns 締めた月が無ければ `null`
 */
export function draftBase(moves: UnitMove[], ctx: BudgetContext, o: { start: string; closedTo: string }): { base: BkBudgetRow[]; notes: string[] } | null {
  const byId = new Map(ctx.accounts.map((a) => [a.id, a]));
  const mine = moves.filter((m) => m.month <= o.closedTo && byId.has(m.accountId) && isBudgetAccount(byId.get(m.accountId)!));
  const known: string[] = [];
  for (let m = o.closedTo; m >= o.start && known.length < 12; m = bkShiftMonth(m, -1)) known.push(m);
  if (known.length < BK_BUDGET_LIMITS.months) return null;
  const rows = new Map<string, BkBudgetRow>();
  const at = new Map(mine.map((m) => [`${m.month}|${m.accountId}|${m.unit}`, m.amount]));
  for (const m of mine) {
    const k = `${m.accountId}|${m.unit}`;
    if (rows.has(k)) continue;
    const of = (month: string) => at.get(`${month}|${k}`) ?? 0;
    const mean = sum(known.map(of)) / known.length;
    rows.set(k, { accountId: m.accountId, unit: m.unit, months: ctx.months.map((x) => { const p = bkShiftMonth(x, -12); return round(p >= o.start && p <= o.closedTo ? of(p) : mean); }) });
  }
  const lacking = ctx.months.filter((x) => { const p = bkShiftMonth(x, -12); return p < o.start || p > o.closedTo; });
  const base = [...rows.values()].filter((r) => r.months.some((n) => n !== 0));
  // 1 か月だけ大きかった費用は、今年もあるのかを会社しか知らない。消さずに伝える
  const once = ctx.accounts.filter((a) => isCostAccount(a) && !a.variable && !bkActsAs(a, 'bonus')).flatMap((a) => {
    const list = ctx.months.map((_, k) => sum(base.filter((r) => r.accountId === a.id).map((r) => r.months[k]!)));
    const max = Math.max(...list);
    const others = sum(list) - max;
    return max >= 300_000 && max > (others / 11) * 3 && lacking.length === 0 ? [{ a, max, k: list.indexOf(max) }] : [];
  }).sort((x, y) => y.max - x.max).slice(0, 5);
  return {
    base, notes: [
      ...(lacking.length > 0 ? [`前の年度の実績が無い ${lacking.length} か月は、締めた ${known.length} か月の平均にしました`] : []),
      ...once.map((x) => `${x.a.name}は、前の年度の ${Number(ctx.months[x.k]!.slice(5))} 月に ${yen(x.max)}ありました。今年も同じ月に入れてあります`),
    ],
  };
}

/** 会社の予定（第58.21.2節）を、予算の直しにする。買い物は費用にならないので入れない。 */
export function planEdits(plans: BkPlan[], ctx: BudgetContext): (BkBudgetEdit & { text: string })[] {
  const [first, last] = [ctx.months[0]!, ctx.months.at(-1)!];
  const bonus = accountOf(ctx.accounts, 'bonus');
  return plans.flatMap((p) => {
    const [from, to] = [p.from < first ? first : p.from, p.to > last ? last : p.to];
    if (p.kind === 'asset' || from > to || p.amount === 0) return [];
    const named = p.kind === 'cost' ? ctx.accounts.filter((a) => isCostAccount(a) && a.active && p.label.includes(a.name)) : [];
    const target = p.kind === 'sales' ? 'sales' : p.kind === 'pay' ? 'pay' : p.kind === 'cost' && named.length !== 1 ? 'cost' : 'account';
    return [{ target, accountId: target === 'account' ? (p.kind === 'bonus' ? bonus : named[0]!.id) : null, unit: null, change: p.amount > 0 ? 'more' : 'less', by: 'yen', amount: Math.abs(p.amount), kind: 'monthly', from, to, follow: true, text: `予定から: ${p.label}` }];
  });
}

const targets = (e: BkBudgetEdit, accounts: BkAccount[]): ((a: BkAccount) => boolean) =>
  e.target === 'account' ? (a) => a.id === e.accountId : e.target === 'sales' ? isSalesAccount : e.target === 'pay' ? (a) => a.id === accountOf(accounts, 'salary') : isCostAccount;

/** 行が無いときに足す先の科目。 */
const homeOf = (e: BkBudgetEdit, accounts: BkAccount[]): string =>
  e.target === 'account' ? e.accountId! : e.target === 'sales' ? accounts.find((a) => isSalesAccount(a) && a.active)?.id ?? accountOf(accounts, 'sales') : accountOf(accounts, e.target === 'pay' ? 'salary' : 'misc');

/**
 * 直しを 1 つ入れた行を返す。もとの行は変えない。
 *
 * - 割合（%）は、当てはまる行のそれぞれの月に掛ける
 * - 額は、いまの額の比で分ける。**会社の全体の費用を増やすだけで部門を言われていなければ、「共通」に足す**（理由を作って割り振らない）
 * - 売上を変えると、売上と一緒に動く費用も同じ割合で変える（`follow` が `false` なら変えない）
 * - 給与を変えると、会社が払う社会保険料も、いまの帳簿の割合で変える
 *
 * @returns 入れられなければ、わけと直し方
 */
export function applyEdit(rows: BkBudgetRow[], e: BkBudgetEdit, ctx: BudgetContext): { rows: BkBudgetRow[] } | { error: string } {
  const out = rows.map((r) => ({ ...r, months: [...r.months] }));
  const byId = new Map(ctx.accounts.map((a) => [a.id, a]));
  const inUnit = (r: BkBudgetRow) => e.unit === null || r.unit === e.unit;
  const pick = (f: (a: BkAccount) => boolean) => out.filter((r) => inUnit(r) && byId.has(r.accountId) && f(byId.get(r.accountId)!));
  const index = ctx.months.flatMap((m, k) => (m >= e.from && m <= e.to ? [k] : []));
  if (index.length === 0) return { error: `期間は、${monthText(ctx.months[0]!)}から ${monthText(ctx.months.at(-1)!)}の間で言ってください` };
  const row = (accountId: string, unit: string) => {
    const had = out.find((r) => r.accountId === accountId && r.unit === unit);
    if (had) return had;
    const made = { accountId, unit, months: ctx.months.map(() => 0) };
    out.push(made);
    return made;
  };
  const list = pick(targets(e, ctx.accounts));
  const now = index.map((k) => sum(list.map((r) => r.months[k]!)));
  const whole = sum(now);
  let want: number[];
  if (e.by === 'percent') {
    if (e.change === 'set') return { error: '割合は「何 % 増やす」「何 % 減らす」で言ってください。決まった額にするなら、円で言ってください' };
    if (e.change === 'less' && e.amount > 100) return { error: '100% より多くは減らせません' };
    if (whole === 0) return { error: 'いまの予算に額が無いので、割合では変えられません。円で言ってください' };
    want = now.map((n) => Math.round(n * (1 + (e.change === 'more' ? e.amount : -e.amount) / 100)));
  } else {
    // 期間の全体の額は、売上と「にする」ではいまの月ごとの比で、ほかは同じ額ずつに分ける
    const weights = (e.target === 'sales' || e.change === 'set') && now.every((n) => n >= 0) && whole > 0 ? now : index.map(() => 1);
    const each = e.kind === 'monthly' ? index.map(() => e.amount) : splitAmount(e.amount, weights);
    want = each.map((n, k) => (e.change === 'set' ? n : e.change === 'more' ? now[k]! + n : now[k]! - n));
    const short = want.findIndex((n) => n < 0);
    if (short >= 0) return { error: `${monthText(ctx.months[index[short]!]!)}の予算は ${yen(now[short]!)}なので、それより多くは減らせません` };
  }
  const moved = new Map<string, number[]>();
  index.forEach((k, n) => {
    const d = want[n]! - now[n]!;
    if (d === 0) return;
    const weights = list.map((r) => Math.max(0, r.months[k]!));
    const common = e.by === 'yen' && e.change === 'more' && e.target !== 'sales' && e.unit === null && out.some((r) => r.unit !== '');
    const into = common || sum(weights) === 0 ? [{ r: list.find((r) => common ? r.unit === '' : true) ?? row(homeOf(e, ctx.accounts), e.unit ?? ''), d }] : splitAmount(d, weights).map((x, j) => ({ r: list[j]!, d: x }));
    for (const x of into) {
      x.r.months[k]! += x.d;
      const u = moved.get(x.r.unit) ?? ctx.months.map(() => 0);
      u[k]! += x.d;
      moved.set(x.r.unit, u);
    }
    if (e.target === 'sales' && e.follow && now[n]! > 0) for (const r of pick(isVariableAccount)) r.months[k] = Math.round((r.months[k]! * want[n]!) / now[n]!);
  });
  if (e.target === 'pay' && ctx.welfareRate > 0) {
    for (const [unit, months] of moved) { const r = row(accountOf(ctx.accounts, 'welfare'), unit); months.forEach((d, k) => { r.months[k] = Math.max(0, r.months[k]! + Math.round(d * ctx.welfareRate)); }); }
  }
  if (out.some((r) => r.months.some((n) => !Number.isSafeInteger(n) || Math.abs(n) > BK_LIMITS.amountMax))) return { error: '額が大きすぎます。もう一度言ってください' };
  return { rows: out };
}

/** もとの額に、残した直しを順に入れる。入れられなくなった直しは飛ばす（前の直しを取り消したときに起きる）。 */
export function budgetRows(base: BkBudgetRow[], changes: BkBudgetEdit[], ctx: BudgetContext): { rows: BkBudgetRow[]; skipped: BkBudgetEdit[] } {
  let rows = base;
  const skipped: BkBudgetEdit[] = [];
  for (const c of changes) { const r = applyEdit(rows, c, ctx); if ('error' in r) skipped.push(c); else ({ rows } = r); }
  return { rows, skipped };
}

/** 直しの言い方。 */
export function editText(e: BkBudgetEdit, accounts: BkAccount[], units: ReadonlyMap<string, string>, months: string[]): string {
  const what = { sales: '売上', cost: '費用の全体', pay: '従業員の給与', account: accounts.find((a) => a.id === e.accountId)?.name ?? '' }[e.target];
  const span = e.from === months[0] && e.to === months.at(-1) ? '' : e.from === e.to ? `${monthText(e.from)}の` : e.to === months.at(-1) ? `${monthText(e.from)}からの` : `${monthText(e.from)}から ${monthText(e.to)}までの`;
  const size = e.by === 'percent' ? `${e.amount}%` : `${e.kind === 'monthly' ? '月 ' : e.from === e.to ? '' : '合わせて '}${yen(e.amount)}`;
  return `${span}${e.unit === null ? '' : `${units.get(e.unit) ?? '共通'}の`}${what}を ${size}${e.change === 'set' ? 'にする' : e.change === 'more' ? '増やす' : '減らす'}${e.target === 'sales' && !e.follow ? '（一緒に動く費用はそのまま）' : ''}`;
}

/** 売上・売上原価・粗利・販売費と管理費・営業の利益にまとめる。 */
export function sumsOf(list: { accountId: string; amount: number }[], accounts: BkAccount[]): BkBudgetSums {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const of = (section: string) => sum(list.filter((x) => byId.get(x.accountId)?.section === section).map((x) => x.amount));
  const [sales, cogs, sga] = [of('sales'), of('cogs'), of('sga')];
  return { sales, cogs, gross: sales - cogs, sga, operating: sales - cogs - sga };
}

/** 予算の、月の範囲の額（科目と部門ごと）。 */
export const budgetAmounts = (rows: BkBudgetRow[], index: number[]): { accountId: string; unit: string; amount: number }[] => rows.map((r) => ({ accountId: r.accountId, unit: r.unit, amount: sum(index.map((k) => r.months[k]!)) }));

/**
 * 予算との差の大きい科目（会社の全体。大きい順に 3 つまで）。1 万円より小さい差は出さない。
 *
 * @param why 差のわけ（相手と品目）を引く処理
 */
export function budgetGaps(budget: { accountId: string; amount: number }[], actual: { accountId: string; amount: number }[], accounts: BkAccount[], why: (accountId: string) => string[] = () => []): BkBudgetGap[] {
  const of = (list: { accountId: string; amount: number }[], id: string) => sum(list.filter((x) => x.accountId === id).map((x) => x.amount));
  return accounts.filter(isBudgetAccount).map((a) => ({ a, budget: of(budget, a.id), actual: of(actual, a.id) })).filter((x) => Math.abs(x.actual - x.budget) >= 10_000)
    .sort((x, y) => Math.abs(y.actual - y.budget) - Math.abs(x.actual - x.budget)).slice(0, BK_BUDGET_LIMITS.gaps)
    .map(({ a, budget: b, actual: n }) => ({ accountId: a.id, name: a.name, budget: b, actual: n, better: isSalesAccount(a) ? n > b : n < b, why: why(a.id) }));
}

/** 名前ごとの額の、2 つの月の差の大きいもの（2 つまで）。 */
export function movers(now: ReadonlyMap<string, number>, before: ReadonlyMap<string, number>, than: string): string[] {
  return [...new Set([...now.keys(), ...before.keys()])].filter(Boolean).map((name) => ({ name, d: (now.get(name) ?? 0) - (before.get(name) ?? 0) })).filter((x) => Math.abs(x.d) >= 10_000)
    .sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, 2).map((x) => `「${x.name}」が${than}より ${yen(Math.abs(x.d))}${x.d > 0 ? '多い' : '少ない'}`);
}

/**
 * 着地の見込み。締めた月の実績に、残りの月の見込みを足す。見込みは「年度の見込み」と同じ、いつもの月（{@link MonthShape}）から出す。
 *
 * @param actual この年度の締めた月の実績
 */
export function landingOf(actual: BkBudgetSums, shape: MonthShape, ctx: BudgetContext, closedTo: string, plans: BkPlan[]): BkBudgetSums {
  const salesSum = sum(shape.base.map(shape.salesOf));
  const rate = (section: string) => (salesSum > 0 ? sum(shape.base.map((m) => shape.amount(m, (a) => isVariableAccount(a) && a.section === section))) / salesSum : 0);
  const fixed = (section: string) => sum(shape.fixedRows.filter((r) => r.a.section === section).map((r) => -r.n)) + sum(ctx.accounts.filter((a) => a.section === section && isDepreciation(a)).map((a) => usual(shape.last3.map((m) => shape.amount(m, (x) => x.id === a.id)))));
  const out = { sales: actual.sales, cogs: actual.cogs, sga: actual.sga };
  const [rates, fixes] = [{ cogs: rate('cogs'), sga: rate('sga') }, { cogs: fixed('cogs'), sga: fixed('sga') }];
  for (const m of ctx.months.filter((x) => x > closedTo)) {
    const of = (kind: BkPlan['kind']) => sum(plans.filter((p) => p.kind === kind && p.from <= m && p.to >= m).map((p) => p.amount));
    const sales = shape.expected(m) + of('sales');
    out.sales += sales;
    out.cogs += sales * rates.cogs + fixes.cogs;
    out.sga += sales * rates.sga + fixes.sga + shape.bonusOf(m) + of('bonus') + of('cost') + of('pay') * (1 + shape.welfareRate);
  }
  const [sales, cogs, sga] = [Math.round(out.sales), Math.round(out.cogs), Math.round(out.sga)];
  return { sales, cogs, gross: sales - cogs, sga, operating: sales - cogs - sga };
}

/** 人の言葉の科目の名前から、予算の科目を引く。 */
export function budgetAccount(accounts: BkAccount[], words: string): BkAccount | undefined {
  const norm = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
  const name = norm(words);
  const list = accounts.filter((a) => a.active && isBudgetAccount(a));
  const near = name.length >= 2 ? list.filter((a) => norm(a.name).includes(name) || name.includes(norm(a.name))) : [];
  return list.find((a) => a.id === words || norm(a.name) === name) ?? (near.length === 1 ? near[0] : undefined);
}

/** 直しを、画面と記録に残す形にする。 */
export const toChange = (e: BkBudgetEdit, id: string, text: string): BkBudgetChange => ({ ...e, id, text });
