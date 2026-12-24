/**
 * @file 青色申告決算書・収支内訳書を、確定申告のデータの値にする（仕様書 第61.10節・第61.11節、ADR-0203）。画面に出す決算書（`sole-statement.ts`）と同じ値から作る。
 *
 * - 様式の行より多いものは次のページに続け、「次葉合計」を書く。貸借対照表の空いた行だけは、残りを「その他」にまとめる
 * - 従業員の名前は会計が持たない（第58.5節）ので、給料賃金の内訳は合計だけを書く
 */

import type { BkSoleRow, BkSoleStatementView, BkSoleTable } from '@m2office/shared';
import { cut, gen, monthDay, day, own, phoneOf, type FormItem } from './etax.js';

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

/** 決算書の値（1 つだけの欄と、くり返しの一覧）を作る。 */
export function statementValues(i: StatementInput): { values: Record<string, string | undefined>; lists: Record<string, FormItem[]> } {
  const s = i.statement;
  const blue = s.filing === 'blue';
  const fields = s.pages[0]?.fields ?? [];
  const table = (id: string): BkSoleTable | undefined => s.pages.flatMap((p) => p.tables).find((t) => t.id === id);
  const rows = (id: string): BkSoleRow[] => table(id)?.rows ?? [];
  const num = (v: unknown) => Number(v ?? 0);
  const add = (l: readonly BkSoleRow[], k: string) => l.reduce((n, r) => n + num(r[k]), 0);
  const month = (from: string) => (from.slice(0, 4) === String(s.year) ? from : `${s.year}-01-01`);
  const start = month(i.openedOn ?? `${s.from}-01`);
  const end = i.closedOn?.startsWith(String(s.year)) ? i.closedOn : `${s.year}-12-31`;

  // ---- 1 ページ ----
  // 計算のもとと合計の欄は、0 でも書く
  const zero = new Set(blue ? '①⑥⑦㉜㉝㊸㊹㊺' : '①④⑨⑩⑱⑲㉑');
  const values: Record<string, string | undefined> = Object.fromEntries(fields.filter((f) => f.no).map((f) => [f.no, f.amount !== 0 || zero.has(f.no) ? String(f.amount) : undefined]));
  Object.assign(values, { address: cut(i.address, 100), place: cut(i.place, 100), phone: phoneOf(i.phone) || undefined, from: monthDay(start), to: monthDay(end), end: day(end) });
  const free = fields.filter((f) => (blue ? '㉕㉖㉗㉘㉙㉚' : '㋾㋻㋕㋵㋟').includes(f.no) && f.amount !== 0 && f.no).map((f): FormItem => ({ name: cut(f.label, 10), amount: money(f.amount) }));

  // ---- 内訳 ----
  const wage = rows('wages')[0];
  const wages: FormItem = wage ? { salary: money(wage['salary']), bonus: money(wage['bonus']), wages: money(wage['total']), wageTax: money(wage['tax']) } : {};
  const known = (party: unknown) => { const p = i.parties.get(String(party)); const digits = p?.number?.replace(/\D/g, ''); return { address: cut(p?.address ?? '', 100), number: digits?.length === 13 ? digits : undefined }; };
  const party = (r: BkSoleRow) => { const k = known(r['party']); return { name: /^（相手の名前なし）$/.test(String(r['party'])) ? undefined : cut(String(r['party'] ?? ''), 30), ...(k.address ? { address: k.address } : {}) }; };
  const family = (blue ? i.workers : i.workers.filter((w) => w.months > 0));
  const age = (birth: string | null) => (birth ? String(Math.max(1, s.year - Number(birth.slice(0, 4)))) : undefined);
  const familyRows = family.map((w): FormItem => ({ name: cut(w.name, 30), relation: cut(w.relation, 5), age: age(w.birthDate), months: money(w.months), total: money(w.amount) }));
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
    return { items: top.map((r): FormItem => ({ ...party(r), number: known(r['party']).number, amount: money(r['amount']) })), other: money(total - add(top, 'amount')), total };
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
  const ym = (t: unknown) => { const m = /(\d+) 年 (\d+) 月/.exec(String(t)); return m ? day(`${m[1]}-${m[2]!.padStart(2, '0')}-28`).replace(/<gen:dd>.*$/, '') : undefined; };
  const assets = owned.map((r): FormItem => ({
    name: cut(String(r['name']), 16), acquired: ym(r['acquired']), cost: money(r['cost']), base: money(r['base']), method: cut(String(r['method'] ?? ''), 10), life: num(r['life']) >= 2 ? String(r['life']) : undefined, rate: r['rate'] ? num(r['rate']).toFixed(3) : undefined,
    months: num(r['months']) >= 1 ? String(r['months']) : undefined, normal: money(r['normal']), extra: money(r['extra']), total: money(r['total']), pct: String(r['pct'] ?? 100), necessary: money(r['necessary']), left: money(r['left']), note: cut(String(r['note'] ?? ''), 15),
  }));
  const over = owned.slice(size);
  const assetSum: FormItem = owned.length === 0 ? {} : {
    normal: money(add(owned, 'normal')), total: money(add(owned, 'total')), necessary: money(add(owned, 'necessary')), left: money(add(owned, 'left')),
    ...(over.length > 0 ? { assetRest: '次葉合計', restNormal: money(add(over, 'normal')), restTotal: money(add(over, 'total')), restNecessary: money(add(over, 'necessary')), restLeft: money(add(over, 'left')) } : {}),
  };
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
  const balance = table('balance')!;
  const [capitals, draws] = [balance.rows.findIndex((r) => r['debtLabel'] === '貸倒引当金'), balance.rows.findIndex((r) => r['assetLabel'] === '事業主貸')];
  const side = (r: BkSoleRow, k: 'asset' | 'debt') => ({ label: String(r[`${k}Label`]), open: num(r[`${k}Open`]), close: num(r[`${k}Close`]) });
  /** 空いた行に入りきらない科目を、最後の行の「その他」にまとめる。 */
  const fold = (list: ReturnType<typeof side>[], max: number): FormItem[] => {
    const kept = list.length <= max ? list : [...list.slice(0, max - 1), list.slice(max - 1).reduce((x, r) => ({ label: 'その他', open: x.open + r.open, close: x.close + r.close }), { label: '', open: 0, close: 0 })];
    return kept.map((r) => ({ name: cut(r.label, 10), open: money(r.open), close: money(r.close) }));
  };
  const debt = (label: string) => balance.rows.slice(capitals).map((r) => side(r, 'debt')).find((r) => r.label === label);
  for (let n = 0; n < 16; n++) { const r = side(balance.rows[n]!, 'asset'); values[`ao${n}`] = money(r.open); values[`ac${n}`] = money(r.close); }
  for (let n = 0; n < 6; n++) { const r = side(balance.rows[n]!, 'debt'); values[`do${n}`] = money(r.open); values[`dc${n}`] = money(r.close); }
  const debts = fold(balance.rows.slice(6, capitals).map((r) => side(r, 'debt')), 12);
  Object.assign(values, {
    draw: money(side(balance.rows[draws]!, 'asset').close), aoSum: sumOf(num(balance.total?.['assetOpen'])), acSum: sumOf(num(balance.total?.['assetClose'])), doSum: sumOf(num(balance.total?.['debtOpen'])), dcSum: sumOf(num(balance.total?.['debtClose'])),
    loan: money(debt('事業主借')?.close), capitalOpen: sumOf(debt('元入金')?.open ?? 0), capital: sumOf(debt('元入金')?.close ?? 0), before: sumOf(debt('青色申告特別控除前の所得金額')?.close ?? 0),
  });
  return {
    values, lists: {
      free, moreAssets: fold(balance.rows.slice(16, draws).map((r) => side(r, 'asset')), 5), moreDebts1: debts.slice(0, 7), moreDebts2: debts.slice(7),
      blue2: pages({ ...months, misc: money(misc), sales: sumOf(num(monthly.total?.['sales'])), purchase: money(monthly.total?.['purchase']), ...wages, ...familySum, before: sumOf(before), ...(deduction > 100_000 ? { deduction65: sumOf(deduction) } : { deduction10: sumOf(deduction) }) },
        { family: [familyRows, 4], rents: [rents, 2] }),
      blue3: pages({ ...deal, ...assetSum, notes }, { salesTo: [sold.items, 3], buyFrom: [bought.items, 3], assets: [assets, size], interests: [interests, 2], fees: [fees, 2] }),
    },
  };
}
