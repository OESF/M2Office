/**
 * @file 不動産所得の決算書（仕様書 第61.22.5節、ADR-0240）。年の帳簿を「不動産の分」と「事業の分」に分け、不動産所得用の青色申告決算書か収支内訳書の欄の値を作る。副作用を持たない。
 *
 * 欄の番号と名前は、国税庁の様式（令和 8 年分）に合わせる。青色申告決算書（不動産所得用）は様式 ID NTA0KOA220010090〜040090、
 * 収支内訳書（不動産所得用）は NTA0KOA130010100〜020100。
 *
 * - 事業の分は「帳簿の額 − 不動産の分」で出す。だから、2 つの決算書を足すと、必ず帳簿の 1 年の損益と 1 円まで同じになる
 * - 決算と按分の自動の仕訳は、もとの支払いや資産がどちらの分かで分ける
 * - **額はここだけが作り、推論に計算させない**
 */

import {
  BK_RENTAL_ALL, BK_RENTAL_KINDS, BK_RENTAL_USES, bkIsBalance, bkIsDebit, bkMonthEnd, bkShiftMonth,
  type BkAccount, type BkClosingAnswers, type BkEntry, type BkLease, type BkLine, type BkLoan, type BkPropertyStatement, type BkRental, type BkRentalMark, type BkRentalResult, type BkRentCheck, type BkSoleField, type BkSolePage, type BkSoleRow, type BkSoleStatementView, type BkSoleTable, type BkTrialRow, type TaxRateEntry,
} from '@m2office/shared';
import { bookLines, type MonthTotal } from './calc.js';
import { accrualDrafts, assetDrafts, businessPart, prepaidDrafts } from './closing.js';
import type { Draft } from './posting.js';
import { asksRental, depositAt, isDepositHeld, isRentalSales, landInterest, rentAt, rentalScale, rentChecks } from './rentals.js';
import { shareFor, shareSourceId } from './shares.js';
import {
  balanceSheet, blueDeductions, depreciationTable, familyTable, field, kin, parties, rentTable, roleOf, slotOf, soleStatement, wageTable, whiteFamilyDeduction,
  type Slot, type SoleStatementInput,
} from './sole-statement.js';
import { sameParty } from './statement.js';

/** 決算書の名前と様式 ID。 */
export const PROPERTY_FORMS = {
  blue: { title: '青色申告決算書（不動産所得用）', ids: ['NTA0KOA220010090', 'NTA0KOA220020090', 'NTA0KOA220030090', 'NTA0KOA220040090'] },
  white: { title: '収支内訳書（不動産所得用）', ids: ['NTA0KOA130010100', 'NTA0KOA130020100'] },
} as const;

/** 分けるもと。 */
export interface PropertyInput extends SoleStatementInput {
  settings: Parameters<typeof assetDrafts>[3];
  table: TaxRateEntry[];
  /** 事業主貸と事業主借の科目 */
  owner: { draw: string; loan: string };
  /** 次に締める月（戻しの仕訳の日付を決める） */
  openMonth: string;
  rentals: BkRental[];
  marks: BkRentalMark[];
  /** この年と前の年の、未払いと前払いの答え。戻しの仕訳を分けるのに使う */
  closing: Pick<BkClosingAnswers, 'accruals' | 'prepaids'>;
  before: Pick<BkClosingAnswers, 'accruals' | 'prepaids'>;
  /** 答えが指す仕訳のうち、この年の外にあるもの */
  outside: BkEntry[];
  /** 前の年に、事業の売上があったか（年の初めに、不動産だけの人と取り違えないため） */
  soldBefore?: boolean;
  loans: BkLoan[];
  /** 今日の月（まだ来ていない月の家賃を、足りないと言わない） */
  today: string;
}

/** 不動産の分の 1 つ。額は、借方の科目なら費用、貸方の科目なら収入を正とする。 */
interface Part { entry: BkEntry; account: BkAccount; target: string; leaseId: string; amount: number }

/** 分けた結果。 */
export interface PropertySplit {
  /** 事業の収入が無く、不動産だけの人か */
  only: boolean;
  business: SoleStatementInput;
  property: SoleStatementInput;
  parts: Part[];
  /** どちらの分か決まっていない仕訳 */
  loose: BkEntry[];
}

const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const ym = (m: string | null) => (m ? `${Number(m.slice(0, 4))} 年 ${Number(m.slice(5, 7))} 月` : null);

/** 額を重みで分ける。重みの計が全体と同じなら、端数も残さず分け切る。 */
function spread(amount: number, weights: ReadonlyMap<string, number>, whole: number): Map<string, number> {
  const out = new Map<string, number>();
  if (whole === 0) return out;
  const list = [...weights].filter(([, w]) => w !== 0);
  for (const [k, w] of list) out.set(k, Number((BigInt(amount) * BigInt(w)) / BigInt(whole)));
  const rest = amount - [...out.values()].reduce((n, x) => n + x, 0);
  if (list.length > 0 && list.reduce((n, [, w]) => n + w, 0) === whole && rest !== 0) { const [k] = list.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0]!; out.set(k, out.get(k)! + rest); }
  return out;
}

/** 年の帳簿を、不動産の分と事業の分に分ける。 */
export function splitProperty(i: PropertyInput): PropertySplit {
  const byId = new Map(i.accounts.map((a) => [a.id, a]));
  const marks = new Map(i.marks.map((m) => [m.entryId, m]));
  const linked = new Map(i.rentals.flatMap((r) => r.assetIds.flatMap((id) => { const a = i.assets.find((x) => x.id === id); return a?.entryId ? [[a.entryId, r.id] as const] : []; })));
  const rentalOf = new Map(i.rentals.flatMap((r) => r.assetIds.map((id) => [id, r.id] as const)));
  const known = new Map([...i.outside, ...i.entries].map((e) => [e.id, e]));
  const isPl = (id: string) => { const a = byId.get(id); return !!a && !bkIsBalance(a.section); };
  /** 仕訳の印。借りた建物の買い物は、印が無くても、その物件の分とみる。 */
  const markOf = (e: BkEntry): { target: string | null; leaseId: string; pct: number } | null => {
    const m = marks.get(e.id);
    if (linked.has(e.id) && m?.by !== 'user') return { target: linked.get(e.id)!, leaseId: '', pct: 100 };
    return m && m.target && m.target !== BK_RENTAL_ALL && !i.rentals.some((r) => r.id === m.target) ? { ...m, target: BK_RENTAL_ALL, leaseId: '' } : m ?? null;
  };

  // ---- 不動産だけの人か ----
  const own = i.entries.some((e) => marks.get(e.id)?.by === 'user' && marks.get(e.id)!.target === '');
  const sold = i.entries.some((e) => e.lines.some((l) => { const a = byId.get(l.accountId); return a?.section === 'sales' && !isRentalSales(a) && !(markOf(e)?.target); }));
  const only = i.answers.rentalOnly === 'only' || (i.answers.rentalOnly === 'auto' && i.rentals.some((r) => r.active) && !own && !sold && !i.soldBefore);

  const parts: Part[] = [];
  /** 仕訳と科目ごとの、借方を正とした額（帳簿に載る額）。 */
  const netOf = (lines: BkLine[]) => { const m = new Map<string, number>(); for (const l of bookLines(lines, i.settings, i.accounts)) if (isPl(l.accountId)) m.set(l.accountId, (m.get(l.accountId) ?? 0) + (l.side === 'debit' ? l.amount : -l.amount)); return m; };
  const put = (entry: BkEntry, accountId: string, debit: number, target: string, leaseId = '') => {
    const account = byId.get(accountId)!;
    if (debit !== 0) parts.push({ entry, account, target: target || BK_RENTAL_ALL, leaseId, amount: bkIsDebit(account.section) ? debit : -debit });
  };
  /** もとの仕訳 1 つから作った行を、その仕訳の印で分ける。 */
  const derived = (entry: BkEntry, drafts: Draft[], from: BkEntry | undefined) => {
    const m = from ? markOf(from) : null;
    if (!m?.target) return;
    for (const d of drafts) for (const [id, n] of netOf(d.lines)) put(entry, id, Math.trunc((n * m.pct) / 100), m.target);
  };

  for (const e of i.entries) {
    if (e.source === 'opening') continue;
    const net = netOf(e.lines);
    if (net.size === 0) continue;
    const [year, kind, ...rest] = e.source === 'closing' ? e.sourceId.split(':') : [];
    if (e.source === 'share') {
      // 按分でない分を戻す仕訳は、その月の同じ科目の支払いと同じ割合で分ける
      const month = e.date.slice(0, 7);
      const s = i.shares.find((x) => shareSourceId(month, x.id) === e.sourceId);
      for (const [id, n] of net) {
        const [sum, mine] = [{ n: 0 }, new Map<string, number>()];
        for (const o of i.entries) {
          if (!o.date.startsWith(month) || ['share', 'opening', 'closing'].includes(o.source) || shareFor(i.shares, id, o.party, i.year)?.id !== s?.id) continue;
          const x = netOf(o.lines).get(id) ?? 0;
          const m = markOf(o);
          sum.n += x;
          if (m?.target) mine.set(m.target, (mine.get(m.target) ?? 0) + Math.trunc((x * m.pct) / 100));
        }
        for (const [t, x] of spread(n, mine, sum.n)) put(e, id, x, t);
      }
    } else if (year && kind === 'assets') {
      for (const r of i.rentals) {
        const rows = i.assets.filter((a) => rentalOf.get(a.id) === r.id).map(({ year: y, ...a }) => ({ a, y }));
        if (rows.length === 0) continue;
        const d = assetDrafts(year, rows, known, i.settings, i.table, i.owner).drafts.find((x) => x.sourceId === e.sourceId);
        if (d) for (const [id, n] of netOf(d.lines)) put(e, id, n, r.id);
      }
    } else if (year && (kind === 'accruals' || kind === 'prepaids')) {
      const answers = year === i.to ? i.closing : i.before;
      if (kind === 'accruals') for (const x of answers.accruals) derived(e, accrualDrafts(year, [x], known, i.accounts, i.openMonth).filter((d) => d.sourceId === e.sourceId), known.get(x.entryId));
      else answers.prepaids.forEach((x, n) => {
        const backOf = rest.length > 0;
        if (backOf && rest[0] !== String(n)) return;
        derived(e, prepaidDrafts(year, [x], known, i.openMonth).filter((d) => d.sourceId.endsWith(':back') === backOf), known.get(x.entryId));
      });
    } else {
      const m = markOf(e);
      for (const [id, n] of net) {
        const a = byId.get(id)!;
        if (isRentalSales(a)) put(e, id, n, m?.target ?? '', m?.leaseId ?? '');
        else if (m?.target) put(e, id, Math.trunc((n * m.pct) / 100), m.target, m.leaseId);
      }
    }
    if (only) {
      // 不動産だけの人は、決まっていない分も、まとめて不動産の分にする
      for (const [id, n] of net) {
        const a = byId.get(id)!;
        const done = parts.filter((p) => p.entry === e && p.account.id === id).reduce((s, p) => s + (bkIsDebit(a.section) ? p.amount : -p.amount), 0);
        put(e, id, n - done, '');
      }
    }
  }

  // ---- 2 つの決算書のもと ----
  const sums = new Map<string, number>();
  for (const p of parts) sums.set(p.account.id, (sums.get(p.account.id) ?? 0) + p.amount);
  const pl = (r: BkTrialRow) => !bkIsBalance(r.section);
  const rows = (own1: boolean) => i.trial.rows.flatMap((r) => {
    if (!pl(r)) return [r];
    const mine = sums.get(r.accountId) ?? 0;
    const closing = own1 ? r.closing - mine : mine;
    return closing === 0 ? [] : [{ ...r, closing, debit: bkIsDebit(r.section) ? closing : 0, credit: bkIsDebit(r.section) ? 0 : closing }];
  });
  const profitOf = (list: BkTrialRow[]) => list.filter(pl).reduce((n, r) => n + (bkIsDebit(r.section) ? -r.closing : r.closing), 0);
  const [mineRows, restRows] = [rows(false), rows(true)];
  /** 仕訳の行のうち、不動産の分。税込の額のまま同じ割合で分ける（内訳の表に使う）。 */
  const cutLines = (e: BkEntry): { mine: BkLine[]; rest: BkLine[] } => {
    const m = markOf(e);
    const mine: BkLine[] = [];
    const rest: BkLine[] = [];
    for (const l of e.lines) {
      const a = byId.get(l.accountId);
      if (!a || bkIsBalance(a.section)) { mine.push(l); rest.push(l); continue; }
      const n = only || isRentalSales(a) ? l.amount : m?.target ? Math.floor((l.amount * m.pct) / 100) : 0;
      if (n > 0) mine.push({ ...l, amount: n });
      if (n < l.amount) rest.push({ ...l, amount: l.amount - n });
    }
    return { mine, rest };
  };
  const cuts = i.entries.map((e) => ({ e, ...cutLines(e) }));
  const hasPl = (lines: BkLine[]) => lines.some((l) => isPl(l.accountId));
  const totals: MonthTotal[] = parts.map((p) => {
    const debit = bkIsDebit(p.account.section);
    return { month: p.entry.date.slice(0, 7), adjusting: p.entry.adjusting, accountId: p.account.id, side: debit ? 'debit' : 'credit', amount: -p.amount, taxPaid: 0, taxReceived: 0, low: { paid8: 0, paid1: 0, received8: 0, received1: 0 } };
  });
  const base: SoleStatementInput = { year: i.year, from: i.from, to: i.to, filing: i.filing, answers: i.answers, accounts: i.accounts, trial: i.trial, totals: i.totals, entries: i.entries, assets: i.assets, shares: i.shares, family: i.family, banks: i.banks };
  const kept = new Set(cuts.filter((c) => !asksRental(c.e, byId) || marks.get(c.e.id)?.target != null || linked.has(c.e.id) || c.e.lines.every((l) => !isPl(l.accountId) || isRentalSales(byId.get(l.accountId)!))).map((c) => c.e));
  return {
    only, parts,
    property: { ...base, trial: { ...i.trial, rows: mineRows, profit: profitOf(mineRows) }, totals: [], entries: cuts.filter((c) => hasPl(c.mine)).map((c) => ({ ...c.e, lines: c.mine })), assets: i.assets.filter((a) => only || rentalOf.has(a.id)), family: only ? i.family : [] },
    business: { ...base, trial: { ...i.trial, rows: restRows, profit: profitOf(restRows) }, totals: [...i.totals, ...totals], entries: cuts.filter((c) => !hasPl(c.e.lines) || hasPl(c.rest)).map((c) => ({ ...c.e, lines: c.rest })), assets: i.assets.filter((a) => !rentalOf.has(a.id)) },
    loose: only || i.rentals.length === 0 ? [] : i.entries.filter((e) => !kept.has(e)),
  };
}

/** 青色（⑤〜⑪）の経費。⑫〜⑯ は空いた欄、⑰ はその他の経費。 */
const BLUE_COSTS: Slot[] = [
  { no: '⑤', label: '租税公課', ids: ['taxes'], name: /租税|公課/ }, { no: '⑥', label: '損害保険料', ids: ['insurance'], name: /保険/ }, { no: '⑦', label: '修繕費', ids: ['repair'], name: /修繕|修理/ },
  { no: '⑧', label: '減価償却費', ids: ['depreciation'], name: /減価償却/ }, { no: '⑨', label: '借入金利子', ids: ['interest-expense'], name: /利子|利息/ }, { no: '⑩', label: '地代家賃', ids: ['rent'], name: /地代|家賃|賃借/ },
  { no: '⑪', label: '給料賃金', ids: ['salary', 'bonus'], name: /給料|賃金|給与|賞与|手当/ },
];
/** 白色の経費。⑥〜⑩ と、その他の経費 ㋑〜㋩（㋥ は空いた欄、㋭ は雑費）。 */
const WHITE_MAIN: Slot[] = [
  { no: '⑥', label: '給料賃金', ids: ['salary', 'bonus', 'family-salary'], name: /給料|賃金|給与|賞与|手当/ }, { no: '⑦', label: '減価償却費', ids: ['depreciation'], name: /減価償却/ }, { no: '⑧', label: '貸倒金', ids: ['bad-debt'], name: /貸倒/ },
  { no: '⑨', label: '地代家賃', ids: ['rent'], name: /地代|家賃|賃借/ }, { no: '⑩', label: '借入金利子', ids: ['interest-expense'], name: /利子|利息/ },
];
const WHITE_OTHER: Slot[] = [
  { no: '㋑', label: '租税公課', ids: ['taxes'], name: /租税|公課/ }, { no: '㋺', label: '損害保険料', ids: ['insurance'], name: /保険/ }, { no: '㋩', label: '修繕費', ids: ['repair'], name: /修繕|修理/ },
];

const isInterest = (a: BkAccount) => slotOf(a, [BLUE_COSTS[4]!]) !== null;
const isRepair = (a: BkAccount) => slotOf(a, [BLUE_COSTS[2]!]) !== null;
const sum = (list: readonly { amount: number }[]) => list.reduce((n, x) => n + x.amount, 0);

/** 控除前の所得と、経費にしなかった額。青色申告特別控除を分けるのに、事業の決算書より先に要る。 */
export function propertyBefore(s: PropertySplit, i: PropertyInput): { before: number; excluded: number; notes: string[]; scale: ReturnType<typeof rentalScale> } {
  const scale = rentalScale(i.rentals, i.answers.rentalScale);
  const notes: string[] = [];
  let excluded = 0;
  if (!scale.business) {
    const of = (id: string) => sum(s.parts.filter((p) => kin(p.account) === id));
    const family = i.filing === 'blue' ? of('family-salary') : 0;
    if (family > 0) notes.push(`事業としての規模ではないので、家族の従業員の給与 ${yen(family)}は、不動産所得の経費になりません。経費から外しました`);
    // 建物を取り壊した損は、規模が小さければ、その損を引く前の所得まで
    const loss = of('asset-retire-loss');
    const over = Math.max(0, loss - Math.max(0, s.property.trial.profit + family + loss));
    if (over > 0) notes.push(`建物などを取り壊した損のうち ${yen(over)}は、事業としての規模ではないので経費にできません（引く前の所得まで）。経費から外しました`);
    if (of('bad-debt') > 0) notes.push('回収できない家賃は、事業としての規模でなければ、今年の経費ではなく、その家賃を収入に入れた年の収入から引きます。「貸倒損失」の仕訳を確かめてください');
    excluded = family + over;
  }
  return { before: s.property.trial.profit + excluded, excluded, notes, scale };
}

/** 収入の内訳の 1 行。 */
function incomeRow(i: PropertyInput, r: BkRental | null, l: BkLease | null, got: readonly Part[]): BkSoleRow {
  const of = (id: string) => sum(got.filter((p) => kin(p.account) === id));
  const key = got.filter((p) => kin(p.account) === 'rental-key-money');
  // 契約の礼金と同じ額なら礼金（土地は権利金）、違えば更新料
  const first = l && l.keyMoney > 0 ? sum(key.filter((p) => p.amount === l.keyMoney)) : 0;
  const months = Array.from({ length: 12 }, (_, n) => `${i.year}-${String(n + 1).padStart(2, '0')}`).map((m) => ({ m, n: l ? rentAt(l, m) : 0 })).filter((x) => x.n > 0);
  const [a, b] = [months[0], months.at(-1)];
  const change = a && b && a.n !== b.n ? months.find((x) => x.n === b.n)!.m : null;
  const other = sum(got) - sum(key) - of('rental-other');
  return {
    kind: r ? BK_RENTAL_KINDS[r.kind] : '', use: l ? BK_RENTAL_USES[l.use] : '', place: r ? [r.address || r.name, l?.room].filter(Boolean).join(' ') : '', tenant: l?.tenant || (r ? '（借りている人の分からない分）' : '（物件の分からない分）'),
    from: ym(l?.from ?? null), to: ym(l?.to ?? null), area: l?.area ?? null,
    note: change ? `${Number(change.slice(5))} 月から` : '', before: change ? a!.n : null, monthly: b?.n ?? null, year: other,
    keyMoney: r?.kind === 'land' ? 0 : first, right: r?.kind === 'land' ? first : 0, renewal: sum(key) - first, other: of('rental-other'), deposit: l ? depositAt(l, i.to) : 0,
  };
}

/** 収入の内訳（青色 2 ページ、白色 1 ページ）。契約ごとに 1 行。結べない分は、物件ごとに 1 行にして、収入の計と合わせる。 */
function incomeTable(i: PropertyInput, parts: readonly Part[]): BkSoleTable {
  const got = parts.filter((p) => !bkIsDebit(p.account.section));
  const rows: BkSoleRow[] = [];
  const used = new Set<Part>();
  const take = (f: (p: Part) => boolean) => { const list = got.filter((p) => !used.has(p) && f(p)); for (const p of list) used.add(p); return list; };
  for (const r of i.rentals) {
    for (const l of r.leases) {
      const mine = take((p) => p.target === r.id && p.leaseId === l.id);
      const live = (!l.from || l.from <= i.to) && (!l.to || l.to >= `${i.year}-01`);
      if (mine.length > 0 || (live && r.active)) rows.push(incomeRow(i, r, l, mine));
    }
    const rest = take((p) => p.target === r.id);
    if (sum(rest) !== 0) rows.push(incomeRow(i, r, null, rest));
  }
  const rest = take(() => true);
  if (sum(rest) !== 0) rows.push(incomeRow(i, null, null, rest));
  const keys = ['year', 'keyMoney', 'right', 'renewal', 'other', 'deposit'];
  return {
    id: 'rent-income', title: '不動産所得の収入の内訳',
    columns: [{ key: 'kind', label: '貸家・貸地等の別' }, { key: 'use', label: '用途' }, { key: 'place', label: '不動産の所在地' }, { key: 'tenant', label: '賃借人の氏名' }, { key: 'from', label: '契約期間の始まり' }, { key: 'to', label: '終わり' }, { key: 'area', label: '貸付面積（㎡）' },
      { key: 'before', label: '変わる前の月額', money: true }, { key: 'note', label: '変わった月' }, { key: 'monthly', label: '月額', money: true }, { key: 'year', label: '年額', money: true }, { key: 'keyMoney', label: '礼金', money: true }, { key: 'right', label: '権利金', money: true }, { key: 'renewal', label: '更新料', money: true },
      { key: 'other', label: '名義書換料その他', money: true }, { key: 'deposit', label: '保証金・敷金（期末残高）', money: true }],
    rows, total: rows.length === 0 ? null : { kind: '計', ...Object.fromEntries(keys.map((k) => [k, rows.reduce((n, r) => n + Number(r[k] ?? 0), 0)])) },
  };
}

/** 借入金利子の内訳。相手ごとの年の利息と、按分の後の必要経費の額。年の末の借入金は、返済の予定表があるときだけ書く。 */
function interestTable(i: PropertyInput, s: PropertySplit): BkSoleTable {
  const m = new Map<string, { n: number; accountId: string }>();
  for (const e of s.property.entries) {
    if (['share', 'opening', 'closing'].includes(e.source)) continue;
    for (const l of e.lines) { const a = i.accounts.find((x) => x.id === l.accountId); if (a && isInterest(a)) { const k = `${e.party}|${l.accountId}`; const x = m.get(k) ?? { n: 0, accountId: l.accountId }; x.n += l.side === 'debit' ? l.amount : -l.amount; m.set(k, x); } }
  }
  const end = bkMonthEnd(i.to);
  const rows: BkSoleRow[] = [...m].filter(([, x]) => x.n !== 0).map(([k, x]) => {
    const party = k.slice(0, k.lastIndexOf('|'));
    const loan = i.loans.filter((l) => sameParty(l.lender, party));
    const row = loan.length === 1 ? loan[0]!.rows.filter((r) => r.on <= end).at(-1) : undefined;
    return { party: party || '（相手の名前なし）', left: row ? row.balance : null, amount: x.n, necessary: businessPart(x.n, shareFor(i.shares, x.accountId, party, i.year)?.businessPct ?? null) };
  });
  return { id: 'loan-interest', title: '借入金利子の内訳', columns: [{ key: 'party', label: '支払先の住所・氏名' }, { key: 'left', label: '期末現在の借入金等の金額', money: true }, { key: 'amount', label: '本年中の借入金利子', money: true }, { key: 'necessary', label: '左のうち必要経費算入額', money: true }], rows, total: null };
}

/** 修繕費の内訳（白色 2 ページ）。 */
function repairTable(i: PropertyInput, s: PropertySplit): BkSoleTable {
  const rows: BkSoleRow[] = s.property.entries.filter((e) => !['share', 'opening', 'closing'].includes(e.source)).flatMap((e) => {
    const amount = e.lines.reduce((n, l) => { const a = i.accounts.find((x) => x.id === l.accountId); return a && isRepair(a) ? n + (l.side === 'debit' ? l.amount : -l.amount) : n; }, 0);
    return amount === 0 ? [] : [{ party: e.party || '（相手の名前なし）', name: e.memo, on: e.date, amount, necessary: amount }];
  }).sort((a, b) => b.amount - a.amount);
  return { id: 'repairs', title: '修繕費の内訳', columns: [{ key: 'party', label: '支払先の住所・氏名' }, { key: 'name', label: '名称等' }, { key: 'on', label: '支払年月日' }, { key: 'amount', label: '支払金額', money: true }, { key: 'necessary', label: '左のうち必要経費算入額', money: true }], rows, total: null };
}

/** 不動産の保有状況（白色 2 ページ）。 */
function holdingTable(i: PropertyInput): BkSoleTable {
  const live = i.rentals.filter((r) => r.active);
  const home = (r: BkRental) => r.leases.length === 0 ? r.kind !== 'shop' : r.leases.some((l) => l.use !== 'other');
  const n = (f: (r: BkRental) => boolean) => live.filter(f).reduce((s, r) => s + r.count, 0);
  const area = (f: (r: BkRental) => boolean) => live.filter(f).reduce((s, r) => s + r.leases.reduce((x, l) => x + (depositAt({ ...l, deposit: 1 }, i.to) ? l.area ?? 0 : 0), 0), 0);
  const [land, parking, house] = [(r: BkRental) => r.kind === 'land', (r: BkRental) => r.kind === 'parking', (r: BkRental) => r.kind === 'house'];
  const building = (r: BkRental) => !land(r) && !parking(r);
  const rows: BkSoleRow[] = [
    { item: '住宅用の建物（一戸建）', count: n((r) => house(r) && home(r)), area: null }, { item: '住宅用の建物（一戸建以外・室）', count: n((r) => building(r) && !house(r) && home(r)), area: null }, { item: '住宅用の土地（契約の数）', count: n((r) => land(r) && home(r)), area: area((r) => land(r) && home(r)) },
    { item: '住宅用以外の建物（一戸建）', count: n((r) => house(r) && !home(r)), area: null }, { item: '住宅用以外の建物（一戸建以外・室）', count: n((r) => building(r) && !house(r) && !home(r)), area: null }, { item: '住宅用以外の土地', count: n((r) => land(r) && !home(r)), area: area((r) => land(r) && !home(r)) }, { item: '駐車場（台数）', count: n(parking), area: null },
  ];
  return { id: 'holdings', title: '不動産の保有状況', columns: [{ key: 'item', label: '種類' }, { key: 'count', label: '数' }, { key: 'area', label: '総面積（㎡）' }], rows: rows.filter((r) => Number(r['count']) > 0), total: null };
}

/**
 * 不動産所得用の決算書を作る。
 *
 * @param own 事業の控除前の所得（不動産だけの人は `null`）。青色申告特別控除の枠を分けるのに使う
 * @returns 貸している物件も、不動産の収入と経費も無ければ `null`
 */
export function propertyStatement(i: PropertyInput, s: PropertySplit, own: number | null): BkPropertyStatement | null {
  if (s.parts.length === 0 && !(s.only && i.rentals.some((r) => r.active))) return null;
  const byId = new Map(i.accounts.map((a) => [a.id, a]));
  const blue = i.filing === 'blue';
  const { before, excluded, notes, scale } = propertyBefore(s, i);
  const rows = s.property.trial.rows.filter((r) => !bkIsBalance(r.section));
  const used = new Set<string>();
  const take = (f: (a: BkAccount) => boolean) => {
    const hit = rows.filter((r) => !used.has(r.accountId) && f(byId.get(r.accountId)!));
    for (const r of hit) used.add(r.accountId);
    return { amount: hit.reduce((n, r) => n + r.closing, 0), from: hit.map((r) => r.name) };
  };
  const pick = (no: string, label: string, f: (a: BkAccount) => boolean): BkSoleField => { const t = take(f); return field(no, label, t.amount, t.from); };

  // ---- 収入 ----
  const key = pick(blue ? '②' : '②', '礼金・権利金・更新料', (a) => kin(a) === 'rental-key-money');
  const rent = pick('①', '賃貸料', (a) => a.section === 'sales' && kin(a) !== 'rental-other');
  const other = pick('③', '名義書換料その他', (a) => ['sales', 'other-income', 'special-income'].includes(a.section));
  const revenue = rent.amount + key.amount + other.amount;

  // ---- 経費 ----
  const paid = blue ? take((a) => roleOf(a, 'family-salary')) : { amount: 0, from: [] };
  const family = blue && !scale.business ? 0 : paid.amount;
  const cut = excluded - (blue && !scale.business ? paid.amount : 0);
  const costs = (slots: Slot[]) => slots.map((x) => pick(x.no, x.label, (a) => slotOf(a, [x]) !== null));
  const main = costs(blue ? BLUE_COSTS : WHITE_MAIN);
  const more = blue ? [] : costs(WHITE_OTHER);
  const misc = take((a) => roleOf(a, 'misc'));
  // 取り壊した損は、経費にできる分だけを書く
  const rest = rows.filter((r) => !used.has(r.accountId) && r.closing !== 0).map((r) => ({ name: r.name, amount: r.closing - (kin(byId.get(r.accountId)!) === 'asset-retire-loss' ? cut : 0) })).filter((r) => r.amount !== 0).sort((a, b) => b.amount - a.amount);
  const freeNos = blue ? ['⑫', '⑬', '⑭', '⑮', '⑯'] : ['㋥'];
  const free = freeNos.map((no, n) => field(no, rest[n]?.name ?? '', rest[n]?.amount ?? 0, rest[n] ? [rest[n].name] : []));
  const folded = rest.slice(freeNos.length);
  const last = field(blue ? '⑰' : '㋭', blue ? 'その他の経費' : '雑費', misc.amount + sum(folded), [...misc.from, ...folded.map((r) => r.name)]);
  const small = sum([...more, ...free, last]);
  const total = sum(main) + small;
  const profit = revenue - total;

  const whiteFamily = blue || !s.only ? { amount: 0, notes: [] } : scale.business ? whiteFamilyDeduction(profit, i.family) : { amount: 0, notes: i.family.length > 0 ? ['事業としての規模ではないので、専従者控除は受けられません'] : [] };
  notes.push(...whiteFamily.notes);
  const share = blueDeductions(i.year, { business: own, property: before, scale: scale.business }, i.answers);
  const deduction = blue ? share.property : 0;
  const income = before - deduction - whiteFamily.amount;
  if (profit - family !== before) notes.push(`決算書の所得（${yen(profit - family)}）と、帳簿の不動産の分の損益（${yen(before)}）が合いません。科目を確かめてください`);

  // ---- 赤字のときに、ほかの所得から引けない、土地を買ったローンの利息 ----
  const lacks: string[] = [];
  let land = 0;
  if (income < 0) {
    const interest = new Map<string, number>();
    for (const p of s.parts) if (isInterest(p.account)) interest.set(p.target, (interest.get(p.target) ?? 0) + p.amount);
    const single = i.rentals.filter((r) => r.loan).length === 1 && i.rentals.length === 1 ? i.rentals[0]! : null;
    for (const [id, n] of interest) {
      const r = i.rentals.find((x) => x.id === id) ?? single;
      const part = r ? landInterest(r, n) : n > 0 ? null : 0;
      if (part === null) lacks.push(r ? `「${r.name}」を買ったときに借りた額と、そのうち建物の代金を、物件の一覧に入れてください（土地を買った分の利息は、赤字のとき、ほかの所得から引けません）` : `ローンの利息 ${yen(n)}が、どの物件の分かを決めてください（土地を買った分の利息は、赤字のとき、ほかの所得から引けません）`);
      else land += part;
    }
    if (land > 0) notes.push(`赤字 ${yen(-income)}のうち、土地を買ったローンの利息 ${yen(Math.min(land, -income))}は、ほかの所得から引けません`);
  }
  const declared = income < 0 ? Math.min(0, income + land) : income;

  const head = [rent, key, other, field(blue ? '④' : '⑤', blue ? '計' : '計（①＋④）', revenue)];
  const fields = blue
    ? [...head, ...main, ...free, last, field('⑱', '計', total), field('⑲', '差引金額（④－⑱）', profit), field('⑳', '専従者給与', family, paid.from), field('㉑', '青色申告特別控除前の所得金額（⑲－⑳）', before), field('㉒', '青色申告特別控除額', deduction), field('㉓', '所得金額（㉑－㉒）', income),
      field('㉔', '土地等を取得するために要した負債の利子の額', land)]
    : [rent, key, other, field('④', '小計（②＋③）', key.amount + other.amount), head[3]!, ...main, ...more, ...free, last, field('⑪', '小計（㋑〜㋭の計）', small), field('⑫', '経費計（⑥〜⑩の計＋⑪）', total), field('⑬', '専従者控除前の所得金額（⑤－⑫）', profit), field('⑭', '専従者控除', whiteFamily.amount),
      field('⑮', '所得金額（⑬－⑭）', income), field('土地', '土地等を取得するために要した負債の利子の額', land)];

  // ---- 内訳の表 ----
  const incomes = incomeTable(i, s.parts);
  const assets = depreciationTable(s.property);
  for (const c of assets.columns) if (c.key === 'pct') c.label = '貸付割合（%）';
  const rents = rentTable(s.property, byId);
  const interests = interestTable(i, s);
  const wages = wageTable(s.property, byId);
  const fees = parties(s.property, 'professional');
  const workers = familyTable(s.only && scale.business ? i.family : [], family, blue);
  const text = i.answers.notes && s.only ? [field('', `本年中における特殊事情: ${i.answers.notes}`, 0)] : [];
  const pages: BkSolePage[] = [];
  if (blue) {
    pages.push({ no: 1, title: '損益計算書', fields, tables: [] }, { no: 2, title: '不動産所得の収入の内訳・給料賃金・専従者給与', fields: [], tables: [incomes, wages, workers] }, { no: 3, title: '減価償却費の計算・地代家賃・借入金利子・税理士と弁護士などの報酬', fields: [], tables: [assets, rents, interests, ...fees] });
    if (s.only) {
      const bs = balanceSheet(i, byId, before, { form: 'property', excluded });
      notes.push(...bs.notes);
      pages.push({ no: 4, title: '貸借対照表', fields: text, tables: [bs.table] });
    }
  } else pages.push({ no: 1, title: '収支内訳書', fields, tables: [incomes, wages, workers] }, { no: 2, title: '減価償却費の計算・借入金利子・修繕費・地代家賃・不動産の保有状況', fields: text, tables: [assets, interests, repairTable(i, s), rents, holdingTable(i), ...fees] });

  // ---- 確かめ ----
  const dep = main.find((f) => f.label === '減価償却費')!.amount;
  const depTotal = Number(assets.total?.['necessary'] ?? 0);
  if (assets.rows.length > 0 && depTotal !== dep) notes.push(`減価償却費の欄（${yen(dep)}）と、減価償却費の計算の計（${yen(depTotal)}）が合いません。台帳に無い償却や、手で入れた仕訳を確かめてください`);
  if (s.only && i.answers.rentalOnly === 'auto') {
    const n = i.entries.filter((e) => i.marks.some((m) => m.entryId === e.id && m.target === '')).length;
    if (n > 0) notes.push(`事業の売上が無いので、不動産だけの人として作りました。事業の分とみられる支払い ${n} 件も、不動産の経費に入っています。事業もあるなら、「不動産」の「ほかの事業」で「事業もある」を選んでください`);
  }
  if (s.loose.length > 0) notes.push(`不動産の分か事業の分か決まっていない仕訳が ${s.loose.length} 件あります。いまは事業の分に入れています`);
  if (scale.near) notes.push(`${scale.why}。ただし、これに近い規模なので、事業としての規模とみてよいか確かめて、「不動産」の「貸している規模」で選んでください`);
  const held = i.trial.rows.filter((r) => isDepositHeld(byId.get(r.accountId)!)).reduce((n, r) => n + r.closing, 0);
  const owed = i.rentals.flatMap((r) => r.leases).reduce((n, l) => n + depositAt(l, i.to), 0);
  if (held !== owed) notes.push(`預かっている敷金が、契約の合計（${yen(owed)}）と帳簿の「預り敷金」（${yen(held)}）で違います。契約の敷金か、帳簿を始めたときの残高を確かめてください`);
  if (!s.only && i.trial.rows.some((r) => kin(byId.get(r.accountId)!) === 'depreciation') && !blue && i.family.length > 0) notes.push('専従者控除は、事業の収支内訳書に入れています');

  const form = PROPERTY_FORMS[i.filing];
  return {
    title: `令和 ${i.year - 2018} 年分 ${form.title}`, formIds: blue && !s.only ? form.ids.slice(0, 3) : [...form.ids], only: s.only, scale: { business: scale.business, houses: scale.houses, rooms: scale.rooms, why: scale.why },
    revenue, before, deduction, family: whiteFamily.amount, income, landInterest: land, declared, lacks, pages, notes: [...new Set(notes)],
  };
}

/**
 * 事業の決算書と、不動産用の決算書を作る。青色申告特別控除の枠は、不動産から先に使う。
 *
 * @returns 不動産だけの人は、事業の決算書のページが空になる（`business` が `false`）
 */
export function bothStatements(i: PropertyInput): { split: PropertySplit; made: Omit<BkSoleStatementView, 'ready' | 'left'> } {
  const split = splitProperty(i);
  const blue = i.filing === 'blue';
  const rent = split.parts.length > 0 || split.only ? propertyBefore(split, i) : null;
  const own = split.only ? null : soleStatement({ ...split.business, property: rent && { before: rent.before, excluded: rent.excluded } });
  const property = rent && propertyStatement(i, split, own && (own.pages[0]!.fields.find((f) => f.no === (blue ? '㊸' : '⑲'))?.amount ?? 0));
  if (own) return { split, made: { ...own, business: true, property } };
  const { max, why } = blue ? blueDeductions(i.year, { business: null, property: rent!.before, scale: rent!.scale.business }, i.answers) : { max: 0, why: '' };
  return { split, made: { year: i.year, from: i.from, to: i.to, filing: i.filing, title: property?.title ?? '', formIds: [], answers: i.answers, income: 0, pages: [], notes: [], business: false, property, deduction: { amount: 0, max, why } } };
}

/** 物件ごとの収支。どの物件とも決まっていない分は「共通」にまとめる。 */
export function rentalResults(rentals: readonly BkRental[], s: PropertySplit): BkRentalResult[] {
  const of = (id: string, name: string): BkRentalResult => {
    const mine = s.parts.filter((p) => p.target === id);
    const [revenue, costs] = [sum(mine.filter((p) => !bkIsDebit(p.account.section))), sum(mine.filter((p) => bkIsDebit(p.account.section)))];
    return { id, name, revenue, costs, profit: revenue - costs };
  };
  return [...rentals.map((r) => of(r.id, r.name)), of(BK_RENTAL_ALL, 'どの物件とも決めていない分')].filter((r) => r.id !== BK_RENTAL_ALL || r.revenue !== 0 || r.costs !== 0);
}

/**
 * 契約の家賃より入金が少ない人（今月までの分）。
 *
 * だれの分か決まっていない家賃（管理会社がまとめて振り込んだものなど）で足りない分を埋められるときは、足りないとは言わない。
 */
export function rentGaps(i: PropertyInput, s: PropertySplit): BkRentCheck[] {
  const received = new Map<string, number>();
  const open = new Map<string, number>();
  for (const e of s.property.entries) {
    const mark = i.marks.find((m) => m.entryId === e.id);
    const leaseId = mark?.leaseId;
    const n = e.lines.filter((l) => kin(i.accounts.find((a) => a.id === l.accountId) ?? ({ id: '' } as BkAccount)) === 'rental-income').reduce((x, l) => x + (l.side === 'credit' ? l.amount : -l.amount), 0);
    if (leaseId && n !== 0) received.set(leaseId, (received.get(leaseId) ?? 0) + n);
    else if (n !== 0) open.set(mark?.target || BK_RENTAL_ALL, (open.get(mark?.target || BK_RENTAL_ALL) ?? 0) + n);
  }
  // 今月の家賃は、月の途中ではまだ入っていないことがあるので、前の月までで比べる
  const until = [i.to, bkShiftMonth(i.today, -1)].sort()[0]!;
  const gaps = until < i.from ? [] : rentChecks(i.rentals, received, i.from, until);
  return gaps.filter((g) => g.expected - g.received > (open.get(g.rentalId) ?? 0) + (open.get(BK_RENTAL_ALL) ?? 0));
}
