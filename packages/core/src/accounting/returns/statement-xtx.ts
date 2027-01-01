/**
 * @file 青色申告決算書・収支内訳書を、確定申告のデータの値にする（仕様書 第61.10節・第61.11節、ADR-0203）。画面に出す決算書（`sole-statement.ts`）と同じ値から作る。
 *
 * - 様式の行より多いものは次のページに続け、「次葉合計」を書く。貸借対照表の空いた行だけは、残りを「その他」にまとめる
 * - 従業員の名前は会計が持たない（第58.5節）ので、給料賃金の内訳は合計だけを書く
 */

import type { BkSoleRow, BkSoleStatementView, BkSoleTable } from '@m2office/shared';
import { cut, monthDay, day, own, phoneOf, yearMonth, type FormItem } from './etax.js';
import { propertyValues } from './property-xtx.js';

/** 専従者 1 人の、決算書に書くこと。 */
export interface StatementWorker { name: string; relation: string; birthDate: string | null; months: number; amount: number | null }

/** 決算書の値の材料。 */
export interface StatementInput {
  statement: BkSoleStatementView;
  /** 納税地（住所）と、事業所の所在地と、電話番号 */
  address: string;
  place: string;
  phone: string;
  /** この年に始めた日・やめた日 */
  openedOn: string | null;
  closedOn: string | null;
  workers: StatementWorker[];
  /** 相手の所在地と登録番号（分かっているものだけ） */
  parties: ReadonlyMap<string, { address?: string; number?: string }>;
}

/** 額。0 と空は書かない。 */
export const money = (n: unknown): string | undefined => (typeof n === 'number' && n !== 0 ? String(n) : undefined);
/** 額。0 も書く（合計の欄）。 */
export const sumOf = (n: number): string => String(n);
/** 一覧を、ページの行の数ずつに分ける。 */
const chunk = <T>(list: readonly T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/**
 * 様式のページを作る。1 ページ目だけに書くことと、行の決まった一覧を渡すと、足りる数のページにする。
 *
 * @param lists 一覧の名前ごとの、中身と 1 ページの行の数
 */
export function pages(first: FormItem, lists: Record<string, [items: FormItem[], rows: number]>): FormItem[] {
  const parts = Object.entries(lists).map(([k, [items, rows]]) => [k, chunk(items, rows)] as const);
  const count = Math.max(1, ...parts.map(([, p]) => p.length));
  return Array.from({ length: count }, (_, i) => ({ ...(i === 0 ? first : {}), ...Object.fromEntries(parts.map(([k, p]) => [k, p[i] ?? []])) }));
}

/** 生まれた日から、年の終わりの年齢。 */
export const age = (birth: string | null, year: number): string | undefined => (birth ? String(Math.max(1, year - Number(birth.slice(0, 4)))) : undefined);

/** 表の「2026 年 4 月」を、様式の年月にする。 */
export const rowMonth = (t: unknown): string | undefined => { const m = /(\d+) 年 (\d+) 月/.exec(String(t)); return m ? yearMonth(`${m[1]}-${m[2]!.padStart(2, '0')}-28`) : undefined; };

/** 内訳の表の相手の、名前と所在地（分かっているときだけ）。 */
export const partyOf = (known: StatementInput['parties']) => (r: BkSoleRow): { name: string | undefined; address?: string } => {
  const address = cut(known.get(String(r['party']))?.address ?? '', 100);
  return { name: /^（相手の名前なし）$/.test(String(r['party'])) ? undefined : cut(String(r['party'] ?? ''), 30), ...(address ? { address } : {}) };
};

const n0 = (v: unknown) => Number(v ?? 0);

/** 減価償却費の計算の行と、計・次葉合計。 */
export function assetItems(owned: readonly BkSoleRow[], size: number): { items: FormItem[]; sums: FormItem } {
  const add = (l: readonly BkSoleRow[], k: string) => money(l.reduce((n, r) => n + n0(r[k]), 0));
  const items = owned.map((r): FormItem => ({
    name: cut(String(r['name']), 16), acquired: rowMonth(r['acquired']), cost: money(r['cost']), base: money(r['base']), method: cut(String(r['method'] ?? ''), 10), life: n0(r['life']) >= 2 ? String(r['life']) : undefined, rate: r['rate'] ? n0(r['rate']).toFixed(3) : undefined,
    months: n0(r['months']) >= 1 ? String(r['months']) : undefined, normal: money(r['normal']), extra: money(r['extra']), total: money(r['total']), pct: String(r['pct'] ?? 100), necessary: money(r['necessary']), left: money(r['left']), note: cut(String(r['note'] ?? ''), 15),
  }));
  const over = owned.slice(size);
  return {
    items, sums: owned.length === 0 ? {} : {
      normal: add(owned, 'normal'), total: add(owned, 'total'), necessary: add(owned, 'necessary'), left: add(owned, 'left'),
      ...(over.length > 0 ? { assetRest: '次葉合計', restNormal: add(over, 'normal'), restTotal: add(over, 'total'), restNecessary: add(over, 'necessary'), restLeft: add(over, 'left') } : {}),
    },
  };
}

/** 空いた行に入りきらない科目を、最後の行の「その他」にまとめる。 */
function fold(list: { label: string; open: number; close: number }[], max: number): FormItem[] {
  const kept = list.length <= max ? list : [...list.slice(0, max - 1), list.slice(max - 1).reduce((x, r) => ({ label: 'その他', open: x.open + r.open, close: x.close + r.close }), { label: '', open: 0, close: 0 })];
  return kept.map((r) => ({ name: cut(r.label, 10), open: money(r.open), close: money(r.close) }));
}

/**
 * 貸借対照表の値。
 *
 * @param size 様式に名前の書いてある行の数と、空いた行の数
 * @returns `values` は行の順の値（`ao`・`ac` は資産の期首と期末、`do`・`dc` は負債）と合計
 */
export function balanceItems(t: BkSoleTable, size: { assets: number; debts: number; moreAssets: number; moreDebts: number }) {
  const side = (r: BkSoleRow, k: 'asset' | 'debt') => ({ label: String(r[`${k}Label`]), open: n0(r[`${k}Open`]), close: n0(r[`${k}Close`]) });
  const draws = t.rows.findIndex((r) => r['assetLabel'] === '事業主貸');
  // 負債の終わり。一般用は貸倒引当金の行、不動産所得用は事業主借の行の前まで
  const ends = ['貸倒引当金', '事業主借'].map((x) => t.rows.findIndex((r) => r['debtLabel'] === x)).find((n) => n >= 0)!;
  const own = (label: string) => t.rows.slice(ends).map((r) => side(r, 'debt')).find((r) => r.label === label);
  const values: Record<string, string | undefined> = {};
  for (let n = 0; n < size.assets; n++) { const r = side(t.rows[n]!, 'asset'); values[`ao${n}`] = money(r.open); values[`ac${n}`] = money(r.close); }
  for (let n = 0; n < size.debts; n++) { const r = side(t.rows[n]!, 'debt'); values[`do${n}`] = money(r.open); values[`dc${n}`] = money(r.close); }
  Object.assign(values, { aoSum: sumOf(n0(t.total?.['assetOpen'])), acSum: sumOf(n0(t.total?.['assetClose'])), doSum: sumOf(n0(t.total?.['debtOpen'])), dcSum: sumOf(n0(t.total?.['debtClose'])) });
  return {
    values, draw: money(side(t.rows[draws]!, 'asset').close), loan: money(own('事業主借')?.close), capitalOpen: sumOf(own('元入金')?.open ?? 0), capital: sumOf(own('元入金')?.close ?? 0), before: sumOf(own('青色申告特別控除前の所得金額')?.close ?? 0),
    moreAssets: fold(t.rows.slice(size.assets, draws).map((r) => side(r, 'asset')), size.moreAssets), moreDebts: fold(t.rows.slice(size.debts, ends).map((r) => side(r, 'debt')), size.moreDebts),
  };
}

/** 決算書の値（1 つだけの欄と、くり返しの一覧）を作る。事業の決算書に、不動産用の決算書を足す。 */
export function statementValues(i: StatementInput): { values: Record<string, string | undefined>; lists: Record<string, FormItem[]> } {
  const s = i.statement;
  const began = i.openedOn ?? `${s.from}-01`;
  const start = began.startsWith(String(s.year)) ? began : `${s.year}-01-01`;
  const end = i.closedOn?.startsWith(String(s.year)) ? i.closedOn : `${s.year}-12-31`;
  const span = { from: monthDay(start), to: monthDay(end), start, end: day(end) };
  const own = s.business ? businessValues(i, span) : { values: { from: span.from, to: span.to }, lists: {} };
  const rent = s.property ? propertyValues(i, s.property, span) : { values: {}, lists: {} };
  return { values: { ...own.values, ...rent.values }, lists: { ...own.lists, ...rent.lists } };
}

/** 事業の決算書の値。 */
function businessValues(i: StatementInput, span: { from: string; to: string; end: string }): { values: Record<string, string | undefined>; lists: Record<string, FormItem[]> } {
  const s = i.statement;
  const blue = s.filing === 'blue';
  const fields = s.pages[0]?.fields ?? [];
  const table = (id: string): BkSoleTable | undefined => s.pages.flatMap((p) => p.tables).find((t) => t.id === id);
  const rows = (id: string): BkSoleRow[] => table(id)?.rows ?? [];
  const num = (v: unknown) => Number(v ?? 0);
  const add = (l: readonly BkSoleRow[], k: string) => l.reduce((n, r) => n + num(r[k]), 0);

  // ---- 1 ページ ----
  // 計算のもとと合計の欄は、0 でも書く
  const zero = new Set(blue ? '①⑥⑦㉜㉝㊸㊹㊺' : '①④⑨⑩⑱⑲㉑');
  const values: Record<string, string | undefined> = Object.fromEntries(fields.filter((f) => f.no).map((f) => [f.no, f.amount !== 0 || zero.has(f.no) ? String(f.amount) : undefined]));
  Object.assign(values, { address: cut(i.address, 100), place: cut(i.place, 100), phone: phoneOf(i.phone) || undefined, ...span });
  const free = fields.filter((f) => (blue ? '㉕㉖㉗㉘㉙㉚' : '㋾㋻㋕㋵㋟').includes(f.no) && f.amount !== 0 && f.no).map((f): FormItem => ({ name: cut(f.label, 10), amount: money(f.amount) }));

  // ---- 内訳 ----
  const wage = rows('wages')[0];
  const wages: FormItem = wage ? { salary: money(wage['salary']), bonus: money(wage['bonus']), wages: money(wage['total']), wageTax: money(wage['tax']) } : {};
  const number = (party: unknown) => { const digits = i.parties.get(String(party))?.number?.replace(/\D/g, ''); return digits?.length === 13 ? digits : undefined; };
  const party = partyOf(i.parties);
  const family = (blue ? i.workers : i.workers.filter((w) => w.months > 0));
  const familyRows = family.map((w): FormItem => ({ name: cut(w.name, 30), relation: cut(w.relation, 5), age: age(w.birthDate, s.year), months: money(w.months), total: money(w.amount) }));
  const perPage = blue ? 4 : 3;
  const late = family.slice(perPage);
  const familySum: FormItem = family.length === 0 ? {} : {
    familyMonths: money(family.reduce((n, w) => n + w.months, 0)), familyTotal: money(family.reduce((n, w) => n + (w.amount ?? 0), 0)),
    ...(late.length > 0 ? { familyRest: '次葉合計', familyRestMonths: money(late.reduce((n, w) => n + w.months, 0)), familyRestTotal: money(late.reduce((n, w) => n + (w.amount ?? 0), 0)) } : {}),
  };
  const rents = rows('rent').map((r): FormItem => ({ ...party(r), item: cut(String(r['item'] ?? ''), 14), rent: money(r['rent']), necessary: money(r['necessary']) }));
  const interests = rows('interest-expense').map((r): FormItem => ({ ...party(r), amount: money(r['amount']), necessary: money(r['necessary']) }));
  const fees = rows('professional').map((r): FormItem => ({ ...party(r), amount: money(r['amount']), necessary: money(r['necessary']), tax: money(r['tax']) }));
  // 画面の表は 4 つの相手まで出すが、様式は 3 つまで。残りは「上記以外」に足す
  const dealings = (id: string) => {
    const [all, total] = [rows(id).slice(0, -1), num(table(id)?.total?.['amount'])];
    const top = all.slice(0, 3);
    return { items: top.map((r): FormItem => ({ ...party(r), number: number(r['party']), amount: money(r['amount']) })), other: money(total - add(top, 'amount')), total };
  };
  const [sold, bought] = [dealings('sales-detail'), dealings('purchase-detail')];
  const misc = blue ? num(rows('monthly').find((r) => r['month'] === '雑収入')?.['sales']) : 0;
  const deal: FormItem = {
    // 青色の様式は、雑収入を「上記以外の売上先の計」に含める
    salesOther: money(num(sold.other) + misc), salesTotal: sumOf(sold.total + misc), buyOther: bought.other, buyTotal: money(bought.total),
  };

  // ---- 減価償却費 ----
  const owned = rows('depreciation');
  const size = blue ? 7 : 6;
  const { items: assets, sums: assetSum } = assetItems(owned, size);
  const notes = cut(s.answers.notes, blue ? 275 : 500);

  if (!blue) {
    return {
      values, lists: {
        white1: pages({ ...values, business: own('kubun_CD', 1), ...wages, ...familySum }, { free: [free, 5], fees: [fees, 2], family: [familyRows, 3] }),
        white2: pages({ ...deal, ...assetSum, notes }, { salesTo: [sold.items, 3], buyFrom: [bought.items, 3], assets: [assets, size], rents: [rents, 2], interests: [interests, 2] }),
      },
    };
  }

  // ---- 青色だけのページ ----
  const monthly = table('monthly')!;
  const months: FormItem = Object.fromEntries(monthly.rows.slice(0, 12).flatMap((r, n) => [[`sales${n + 1}`, money(r['sales'])], [`purchase${n + 1}`, money(r['purchase'])]]));
  const deduction = s.deduction.amount;
  const before = Math.max(0, fields.find((f) => f.no === '㊸')?.amount ?? 0);
  const line = (no: string) => num(rows('deduction').find((r) => r['no'] === no)?.['amount']);
  const big = s.deduction.max > 100_000;
  // 不動産の所得は、ある人だけが書く
  const shared: FormItem = s.property ? { rentBefore: sumOf(line('⑥')), [big ? 'rent65' : 'rent10']: sumOf(line('⑧')) } : {};
  const b = balanceItems(table('balance')!, { assets: 16, debts: 6, moreAssets: 5, moreDebts: 12 });
  Object.assign(values, b.values, { draw: b.draw, loan: b.loan, capitalOpen: b.capitalOpen, capital: b.capital, before: b.before });
  return {
    values, lists: {
      free, moreAssets: b.moreAssets, moreDebts1: b.moreDebts.slice(0, 7), moreDebts2: b.moreDebts.slice(7),
      blue2: pages({ ...months, misc: money(misc), sales: sumOf(num(monthly.total?.['sales'])), purchase: money(monthly.total?.['purchase']), ...wages, ...familySum, before: sumOf(before), ...shared, [big ? 'deduction65' : 'deduction10']: sumOf(deduction) },
        { family: [familyRows, 4], rents: [rents, 2] }),
      blue3: pages({ ...deal, ...assetSum, notes }, { salesTo: [sold.items, 3], buyFrom: [bought.items, 3], assets: [assets, size], interests: [interests, 2], fees: [fees, 2] }),
    },
  };
}
