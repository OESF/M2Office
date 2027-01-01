/**
 * @file 会計の「部門」の計算（仕様書 第58.31.6節、ADR-0238）。付けた部門から、部門ごとの損益を出す。部門を記録と覚えから決める。
 *
 * **部門と「共通」を足すと、必ず会社の額になる**（1 円まで同じ。分けた端数は、後の部門が持つ）。共通の費用は部門に割り振らない。
 * 給与は、3 人以上の部門の合計だけを使う。残りが 1〜2 人になる分け方もしない（引き算で個人の額が分かるため）。
 */

import {
  BK_COMMON_NAME, BK_SECTIONS, BK_UNIT_LIMITS, bkIsBalance, bkIsDebit, type BkAccount, type BkEntry, type BkLine, type BkUnit, type BkUnitBy, type BkUnitMark, type BkUnitResult, type BkUnitRule, type BkUnitShare, type PayRun, type PaySlip,
} from '@m2office/shared';
import { bookLines, type Books } from './calc.js';
import { payrollTotals } from './posting.js';
import { partyKey } from './statement.js';

/** 行の形（借方か貸方かと、科目）。付けた後に行の並びが変わったかを見分ける。額だけの直しでは変わらない。 */
export const lineShape = (lines: BkLine[]): string => JSON.stringify(lines.map((l) => [l.side === 'debit' ? 0 : 1, l.accountId]));

/** 行の並びが変わって、使えなくなった印か。部門は「共通」に戻る。 */
export const isStale = (m: BkUnitMark, e: BkEntry): boolean => (m.rows !== null || m.parts !== null) && m.shape !== lineShape(e.lines);

/** 整数の額を、割合で分ける。分けた額の合計は、いつももとの額と同じ。 */
export function splitAmount(n: number, weights: number[]): number[] {
  const all = weights.reduce((s, w) => s + BigInt(w), 0n);
  if (all <= 0n) return weights.map((_, k) => (k === 0 ? n : 0));
  const size = BigInt(Math.abs(n));
  let [seen, given] = [0n, 0n];
  return weights.map((w) => {
    seen += BigInt(w);
    const upto = (size * seen) / all;
    const part = Number(upto - given);
    given = upto;
    return n < 0 && part !== 0 ? -part : part;
  });
}

/** 損益の科目の行があるか（部門を付けられる仕訳か）。始めの残高と決算の仕訳は、月の損益に入らないので付けない。 */
export const canMark = (e: BkEntry, result: ReadonlySet<string>): boolean => e.source !== 'opening' && !e.adjusting && !e.voidedAt && e.lines.some((l) => result.has(l.accountId));

/** 部門がまだ決まっていないか。 */
export const isLoose = (e: BkEntry, marks: ReadonlyMap<string, BkUnitMark>): boolean => { const m = marks.get(e.id); return !m || isStale(m, e); };

/** 損益の科目の ID。 */
export const resultIds = (accounts: BkAccount[]): Set<string> => new Set(accounts.filter((a) => !bkIsBalance(a.section)).map((a) => a.id));

/**
 * 仕訳の 1 行を、部門ごとの割合にする。無くなった部門の分は「共通」にする。
 *
 * @param amount その行の、分ける額（税抜で記帳する会社では、消費税を除いた額）
 */
function lineParts(e: BkEntry, n: number, amount: number, mark: BkUnitMark | undefined, known: ReadonlySet<string>): { unit: string; amount: number }[] {
  const common = [{ unit: '', amount }];
  if (!mark) return common;
  const at = (id: string) => (known.has(id) ? id : '');
  const fits = mark.shape === lineShape(e.lines);
  if (mark.parts) {
    const line = e.lines[n]!;
    const parts = fits ? mark.parts.filter((p) => p.accountId === line.accountId && line.side === 'debit') : [];
    const sum = parts.reduce((s, p) => s + p.amount, 0);
    return sum > amount ? common : [...parts.map((p) => ({ unit: at(p.unit), amount: p.amount })), { unit: '', amount: amount - sum }];
  }
  if (mark.rows && fits) return [{ unit: at(mark.rows[n] ?? ''), amount }];
  if (mark.shares.length === 0) return common;
  const list = splitAmount(amount, mark.shares.map((s) => s.weight));
  return mark.shares.map((s, k) => ({ unit: at(s.unit), amount: list[k]! }));
}

/** 部門ごとの動きのもと。 */
export interface UnitInput {
  /** 取り消した仕訳を除く */
  entries: BkEntry[];
  marks: ReadonlyMap<string, BkUnitMark>;
  units: Pick<BkUnit, 'id'>[];
  accounts: BkAccount[];
  settings: Books['settings'];
}

/** 月・科目・部門ごとの額（科目の立つ側を正とする）。決算の仕訳は入れない。 */
export interface UnitMove { month: string; accountId: string; unit: string; amount: number }

/** 仕訳を、月・科目・部門ごとの額にする。 */
export function unitMoves(i: UnitInput): UnitMove[] {
  const byId = new Map(i.accounts.map((a) => [a.id, a]));
  const known = new Set(i.units.map((u) => u.id));
  const out = new Map<string, UnitMove>();
  for (const e of i.entries) {
    if (e.adjusting || e.voidedAt) continue;
    const mark = i.marks.get(e.id);
    const index = new Map(e.lines.map((l, n) => [l, n]));
    for (const b of bookLines(e.lines, i.settings, i.accounts)) {
      const a = byId.get(b.accountId);
      if (!a || bkIsBalance(a.section)) continue;
      const sign = (b.side === 'debit') === bkIsDebit(a.section) ? 1 : -1;
      for (const p of lineParts(e, index.get(b.line)!, b.amount, mark, known)) {
        if (p.amount === 0) continue;
        const month = e.date.slice(0, 7);
        const k = `${month}|${a.id}|${p.unit}`;
        const m = out.get(k) ?? { month, accountId: a.id, unit: p.unit, amount: 0 };
        m.amount += sign * p.amount;
        out.set(k, m);
      }
    }
  }
  return [...out.values()];
}

/** 部門ごとの損益。やめた部門も、期間に額があれば並べる。 */
export function unitResult(i: Omit<UnitInput, 'units'> & { units: BkUnit[] }, from: string, to: string, closed: boolean): BkUnitResult {
  const moves = unitMoves(i).filter((m) => m.month >= from && m.month <= to);
  const shown = [...i.units.filter((u) => u.active || moves.some((m) => m.unit === u.id)).map(({ id, name }) => ({ id, name })), { id: '', name: BK_COMMON_NAME }];
  const order = new Map(i.accounts.map((a) => [a.id, BK_SECTIONS.indexOf(a.section) * 1_000_000 + a.sort]));
  const rows = i.accounts.flatMap((a) => {
    const mine = moves.filter((m) => m.accountId === a.id);
    if (mine.length === 0) return [];
    const amounts = shown.map((u) => mine.filter((m) => m.unit === u.id).reduce((n, m) => n + m.amount, 0));
    return amounts.some((n) => n !== 0) ? [{ accountId: a.id, name: a.name, section: a.section, amounts, total: amounts.reduce((n, x) => n + x, 0) }] : [];
  }).sort((x, y) => order.get(x.accountId)! - order.get(y.accountId)!);
  const sum = (f: (r: typeof rows[number]) => number) => shown.map((_, k) => rows.reduce((n, r) => n + f(r) * r.amounts[k]!, 0));
  const all = (l: number[]) => l.reduce((n, x) => n + x, 0);
  const sales = sum((r) => (r.section === 'sales' ? 1 : 0));
  const profit = sum((r) => (bkIsDebit(r.section) ? -1 : 1));
  // 費用は、売上から利益を引いたもの（営業外の収益は費用から引く）。こうすると、3 つの数字がいつも合う
  const costs = sales.map((n, k) => n - profit[k]!);
  const result = resultIds(i.accounts);
  const loose = i.entries.filter((e) => e.date.slice(0, 7) >= from && e.date.slice(0, 7) <= to && e.source !== 'payroll' && canMark(e, result) && isLoose(e, i.marks)).length;
  return { from, to, closed, units: shown, rows, sales, costs, profit, total: { sales: all(sales), costs: all(costs), profit: all(profit) }, loose };
}

/** 覚えの鍵（科目）。 */
export const accountRuleKey = (accountId: string): string => `account:${accountId}`;

/** 部門を決める手がかり。 */
export interface UnitClues {
  rules: ReadonlyMap<string, BkUnitRule>;
  /** 使っている部門 */
  active: ReadonlySet<string>;
  /** その仕訳を担当した人の部門（請求書と受注を作った人・経費を出した人）。分からなければ `null` */
  person: (e: BkEntry) => string | null;
  /** 口座の科目 → その口座だけを使う部門 */
  banks: ReadonlyMap<string, string>;
  result: ReadonlySet<string>;
}

/** 記録と覚えから部門を決める。決められなければ `null`（共通のまま。理由を作って割り振らない）。 */
export function guessUnit(e: BkEntry, c: UnitClues): { by: BkUnitBy; shares: BkUnitShare[] } | null {
  const usable = (r: BkUnitRule | undefined) => (r && r.shares.every((s) => s.unit === '' || c.active.has(s.unit)) ? r.shares : null);
  const key = partyKey(e.party);
  const byParty = key.length >= 2 ? usable(c.rules.get(key)) : null;
  if (byParty) return { by: 'party', shares: byParty };
  const accounts = new Set(e.lines.filter((l) => c.result.has(l.accountId)).map((l) => l.accountId));
  const byAccount = accounts.size === 1 ? usable(c.rules.get(accountRuleKey([...accounts][0]!))) : null;
  if (byAccount) return { by: 'account', shares: byAccount };
  const one = (unit: string | null | undefined, by: BkUnitBy) => (unit && c.active.has(unit) ? { by, shares: [{ unit, weight: 1 }] } : null);
  return one(c.person(e), 'person') ?? one(e.lines.map((l) => c.banks.get(l.accountId)).find((u) => u), 'bank');
}

/** 所属の書き方をそろえる。 */
export const departmentKey = (v: string): string => v.normalize('NFKC').replace(/\s/g, '').toLowerCase();

/** 所属から部門を引く。同じ所属が 2 つの部門に入っていれば決めない。 */
export function unitOfDepartment(units: BkUnit[]): (department: string) => string | null {
  const map = new Map<string, Set<string>>();
  for (const u of units.filter((x) => x.active)) for (const d of [u.name, ...u.departments].map(departmentKey).filter(Boolean)) map.set(d, (map.get(d) ?? new Set()).add(u.id));
  return (d) => { const s = map.get(departmentKey(d)); return s?.size === 1 ? [...s][0]! : null; };
}

/**
 * 給与の 1 回を、部門の合計にする。**人ごとの額は、この関数から外に出さない。**
 *
 * @param unitOf 従業員の部門。役員と家族の従業員、部門の分からない人は「共通」
 * @returns 3 人以上の部門の合計だけ。「共通」に残る人が 1〜2 人になるときは、人数の少ない部門から共通に戻す
 * @remarks 通勤手当・会社が払う社会保険料・役員の報酬は分けない（人数の少ない分が、引き算で分かるため）。年末調整と訂正の回も分けない
 */
export function payrollParts(run: PayRun, slips: PaySlip[], apart: ReadonlySet<string>, unitOf: (employeeId: string) => string | null, accountId: string): NonNullable<BkUnitMark['parts']> {
  if (run.kind !== 'monthly' && run.kind !== 'bonus') return [];
  const people = slips.filter((s) => !apart.has(s.employeeId)).map((s) => ({ unit: unitOf(s.employeeId) ?? '', pay: payrollTotals(run, [s], apart).salary })).filter((p) => p.pay !== 0);
  const groups = new Map<string, { people: number; amount: number }>();
  for (const p of people) { const g = groups.get(p.unit) ?? { people: 0, amount: 0 }; g.people += 1; g.amount += p.pay; groups.set(p.unit, g); }
  const shown = [...groups].filter(([unit, g]) => unit && g.people >= BK_UNIT_LIMITS.people && g.amount > 0).sort((a, b) => b[1].people - a[1].people || b[1].amount - a[1].amount);
  const rest = () => people.length - shown.reduce((n, [, g]) => n + g.people, 0);
  while (shown.length > 0 && rest() > 0 && rest() < BK_UNIT_LIMITS.people) shown.pop();
  return shown.map(([unit, g]) => ({ accountId, unit, amount: g.amount }));
}

/** 分け方を読む。同じ部門はまとめ、0 の取り分は除く。読めなければ `null`。 */
export function readShares(v: unknown, known: ReadonlySet<string>): BkUnitShare[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > BK_UNIT_LIMITS.units + 1) return null;
  const out = new Map<string, number>();
  for (const x of v as { unit?: unknown; weight?: unknown }[]) {
    const unit = typeof x?.unit === 'string' ? x.unit : null;
    const weight = Number(x?.weight ?? 1);
    if (unit === null || (unit !== '' && !known.has(unit)) || !Number.isFinite(weight) || weight < 0) return null;
    out.set(unit, (out.get(unit) ?? 0) + weight);
  }
  const list = [...out].filter(([, w]) => w > 0);
  // 「33.3 と 66.7」のような小数の割合は、整数の比に直す
  const scale = list.some(([, w]) => !Number.isInteger(w)) ? 100 : 1;
  const shares = list.map(([unit, w]) => ({ unit, weight: Math.round(w * scale) }));
  return shares.length > 0 && shares.every((s) => s.weight > 0 && s.weight <= BK_UNIT_LIMITS.weightMax) ? shares : null;
}

/** 部門の付いた仕訳を、部門ごとの行に分ける（会計ソフトに渡すとき。額と消費税の合計は変わらない）。 */
export function splitByUnit(e: BkEntry, mark: BkUnitMark | undefined, known: ReadonlySet<string>, result: ReadonlySet<string>): { line: BkLine; unit: string }[] {
  return e.lines.flatMap((l, n) => {
    if (!result.has(l.accountId)) return [{ line: l, unit: '' }];
    const merged = new Map<string, number>();
    for (const p of lineParts(e, n, l.amount, mark, known)) merged.set(p.unit, (merged.get(p.unit) ?? 0) + p.amount);
    const parts = [...merged].filter(([, x]) => x > 0);
    const taxes = splitAmount(l.taxAmount, parts.map(([, x]) => x));
    return parts.map(([unit, amount], k) => ({ line: { ...l, amount, taxAmount: taxes[k]! }, unit }));
  });
}
