/**
 * @file 勘定科目内訳明細書と法人事業概況説明書（仕様書 第58.19.3.1節）の値を、申告のデータ（`.xtx`）の様式に並べる。様式の形は `corporate-forms.ts` の `D:…`。
 *
 * 1 ページに書ける行の数を超えたら、ページを足す。計は最後のページだけに書く。
 */

import { bkDetailTable, bkOverviewField, type BkDetailId, type BkDetailRow, type BkDetailSheet, type BkOverviewId } from '@m2office/shared';
import { day, esc, formText, gen, own, splitPhone, yearMonth, type FormItem } from './etax.js';
import type { OverviewMonth, OverviewResult } from './corporate-overview.js';

const num = (n: number | string | null | undefined): string | undefined => (n ? String(n) : undefined);
const text = (s: string | number | undefined, max: number): string | undefined => { const t = [...formText(String(s ?? ''))].slice(0, max).join(''); return t ? esc(t) : undefined; };
const chunk = <T>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const kubun = (v: string | number): string => own('kubun_CD', v);
/** 番号で書く欄（ほかの選ぶ欄は、言葉のまま書く）。 */
const CODED = new Set(['role', 'full', 'officers.relation', 'withheldTax.kind']);

/** 1 行を、様式の値にする。 */
function item(id: BkDetailId, r: BkDetailRow): FormItem {
  const out: FormItem = {};
  for (const c of bkDetailTable(id).columns) {
    const v = r.cells[c.id];
    if (v === undefined || v === '') continue;
    const s = String(v);
    if (c.id === 'number' && c.label !== '口座番号') {
      // 登録番号は T を除いた 13 桁。様式に書けるのは片方だけ
      if (s.startsWith('T')) out['registered'] = esc(s.slice(1)); else out['corporate'] = gen('hojinbango', s);
    } else if (c.kind === 'yen') out[c.id] = num(v);
    else if (c.kind === 'day') out[c.id] = day(s);
    else if (c.kind === 'month') out[c.id] = yearMonth(s);
    else if (c.kind === 'pick') out[c.id] = CODED.has(c.id) || CODED.has(`${id}.${c.id}`) ? kubun(s) : text(s, 10);
    else if (c.kind === 'number') out[c.id] = s;
    else out[c.id] = text(s, c.max ?? 30);
  }
  return out;
}

/** 内訳明細書の値。名前は様式の `D:…` に対応する。行の無い様式は付けない。 */
export function detailForms(sheets: BkDetailSheet[], people: { familySalary: number; familyWages: number; salaries: number; wages: number }): Record<string, FormItem[]> {
  const sheet = (id: BkDetailId) => sheets.find((s) => s.id === id);
  const rows = (id: BkDetailId) => sheet(id)?.rows ?? [];
  const items = (id: BkDetailId) => rows(id).map((r) => item(id, r));
  const total = (id: BkDetailId, c = 'amount') => num(sheet(id)?.totals[c]);
  /** 行をページに分ける。`sums` は、最後のページの計 */
  const pages = (id: BkDetailId, n: number, sums: FormItem = {}): FormItem[] => { const p = chunk(items(id), n); return p.map((x, i) => ({ rows: x, ...(i === p.length - 1 ? sums : {}) })); };
  /** 2 つか 3 つの表が並ぶ様式を、ページごとに合わせる。 */
  const beside = (...parts: FormItem[][]): FormItem[] => Array.from({ length: Math.max(0, ...parts.map((p) => p.length)) }, (_, i) => Object.assign({}, ...parts.map((p) => p[i] ?? {})) as FormItem);
  const rename = (p: FormItem[], name: string): FormItem[] => p.map(({ rows: r, ...x }) => ({ ...x, [name]: r }));
  const simple = (id: BkDetailId, n: number) => pages(id, n, { total: total(id) });

  const PAY = ['employee', 'fixed', 'notified', 'performance', 'other'] as const;
  const pay = (r: BkDetailRow) => PAY.reduce((n, c) => n + Number(r.cells[c] ?? 0), 0);
  const officer = (r: BkDetailRow): FormItem => ({ ...item('officers', r), pay: num(pay(r)) });
  const team = rows('officers');
  const [boss, ...others] = team;
  const kin = team.filter((r) => String(r.cells['relation'] ?? '90') !== '90');
  const all = team.reduce((n, r) => n + pay(r), 0);
  const ofKin = kin.reduce((n, r) => n + pay(r), 0);
  const salary = people.salaries - (sheet('officers')?.totals['employee'] ?? 0);
  const officerPages = chunk(others, 9);
  const paid = boss && all + salary + people.wages > 0;
  const officers: FormItem[] = !paid ? [] : Array.from({ length: Math.max(1, officerPages.length) }, (_, i) => ({
    ...(i === 0 ? { boss: [officer(boss)] } : {}), rows: (officerPages[i] ?? []).map(officer),
    ...(i < officerPages.length - 1 ? {} : {
      pay: num(all), ...Object.fromEntries([...PAY, 'retirement'].map((c) => [c, total('officers', c)])), officer: num(all), officerKin: num(ofKin), salary: num(salary), salaryKin: num(people.familySalary), wage: num(people.wages), wageKin: num(people.familyWages), all: num(all + salary + people.wages), allKin: num(ofKin + people.familySalary + people.familyWages),
    }),
  }));
  const held = chunk(rows('withheldTax').map((r): FormItem => ({ year: day(`${String(r.cells['month'])}-01`).replace(/<gen:mm>.*$/, ''), mm: String(Number(String(r.cells['month']).slice(5))), kind: kubun(String(r.cells['kind'] ?? '1')), amount: num(r.cells['amount']) })), 6);
  return {
    'D:010': simple('deposits', 23), 'D:020': simple('notesIn', 23), 'D:030': simple('receivables', 26),
    'D:040': beside(pages('suspense', 11), rename(pages('loans', 7, { total: total('loans'), interest: total('loans', 'interest') }), 'rows2')),
    'D:050': simple('stock', 24), 'D:060': simple('securities', 15), 'D:070': pages('property', 10), 'D:080': simple('notesOut', 23),
    'D:090': beside(simple('payables', 23), rename(pages('dividendsDue', 2), 'dividends'), rename(pages('bonusesDue', 2), 'bonuses')),
    'D:100': beside(pages('received', 12), held.map((x) => ({ rows2: x }))), 'D:110': pages('borrowings', 14, { total: total('borrowings'), interest: total('borrowings', 'interest') }),
    'D:130': pages('offices', 14, { sales: total('offices', 'sales'), stock: total('offices', 'stock'), staff: num(rows('offices').reduce((n, r) => n + Number(r.cells['staff'] ?? 0), 0)) }), 'D:141': officers,
    'D:150': beside(pages('rents', 8), rename(pages('keyMoney', 3), 'rows2'), rename(pages('royalties', 3), 'rows3')), 'D:160': beside(pages('gains', 10), rename(pages('losses', 10), 'rows2')),
  };
}

/** 概況説明書の値。`family` は同族会社か（代表者に対する報酬等は、同族会社だけが書く）、`excluded` は税抜で記帳しているか。 */
export function overviewForm(o: OverviewResult, family: boolean, tax: { taxable: boolean; excluded: boolean }): FormItem {
  const v = o.values;
  const has = (...ids: BkOverviewId[]) => ids.some((id) => v[id] && v[id] !== '2');
  const yes = (b: boolean) => kubun(b ? 1 : 2);
  const out: FormItem = {};
  for (const id of Object.keys(v) as BkOverviewId[]) {
    const f = bkOverviewField(id);
    if (f.kind === 'yes' || f.kind === 'pick') out[id] = kubun(v[id]!);
    else if (f.kind === 'text' || f.kind === 'long') out[id] = text(v[id], f.max ?? 20);
    else if (f.kind !== 'time' && f.kind !== 'yen') out[id] = num(Number(v[id]));
  }
  for (const [key, n] of Object.entries(o.amounts)) if (family || !/Boss/.test(key)) out[`m_${key}`] = num(n);
  const { taxed, cashRate, creditRate } = o.amounts;
  const jobs = ([1, 2, 3, 4] as const).map((n) => ({ job: v[`job${n}`], count: Number(v[`jobCount${n}`] ?? 0) })).filter((x) => x.job || x.count);
  const staff = Number(v.officers ?? 0) + jobs.reduce((n, x) => n + x.count, 0);
  const phone = v.advisorPhone ? splitPhone(v.advisorPhone) : null;
  const time = (s: string | undefined, name: 'open' | 'close'): FormItem => (s ? { [`${name}Hour`]: String(Number(s.slice(0, 2))), [`${name}Minute`]: String(Number(s.slice(3))) } : {});
  const line = (m: Omit<OverviewMonth, 'month' | 'staff'>): FormItem => ({ sales1: num(m.sales1), sales2: num(m.sales2), buy1: num(m.buy1), buy2: num(m.buy2), outsource: num(m.outsource), people: num(m.people), tax: num(m.tax), any: num(m.any) });
  return {
    ...out, one: kubun(1), two: kubun(2), soft: 'M2Office', hasHomepage: yes(has('homepage')),
    hasImport: yes(has('importFrom', 'importGoods', 'importAmount')), hasExport: yes(has('exportTo', 'exportGoods', 'exportAmount')), noTrade: yes(!has('importFrom', 'importGoods', 'importAmount', 'exportTo', 'exportGoods', 'exportAmount')),
    hasSea: yes(has('seaFee', 'seaRoyalty', 'seaService', 'seaSecurities', 'seaLoan', 'seaProperty', 'seaOther')), hasSeaOther: yes(has('seaOther')),
    jobs: jobs.map((x) => ({ job: text(x.job, 20), count: num(x.count) })), staff: num(staff), hasOs: yes(has('os')), plain: yes(v.excellent !== '1'), noEc: yes(!has('ecSales', 'ecPurchase', 'ecCost')),
    // 販売チャネルは、インターネットで売っている会社だけが書く
    ...(has('ecSales') ? {} : { ownShop: undefined, otherShop: undefined }), taxed: num(taxed), method: tax.taxable ? kubun(tax.excluded ? 1 : 2) : undefined,
    sides: ([1, 2, 3] as const).filter((n) => v[`side${n}`]).map((n) => ({ name: text(v[`side${n}`], 20), rate: num(Number(v[`sideRate${n}`] ?? 0)) })), cashRate: num(cashRate), creditRate: num(creditRate),
    ledgers: o.ledgers.map((x) => ({ name: text(x, 40) })), advisorPhone: phone ? phone.map((x, n) => gen(`tel${n + 1}`, x)).join('') : undefined,
    unions: ([1, 2] as const).filter((n) => v[`union${n}`]).map((n) => ({ name: text(v[`union${n}`], 20), role: text(v[`unionRole${n}`], 10) })), ...time(v.opens, 'open'), ...time(v.closes, 'close'),
    ...Object.fromEntries(Object.entries(o.heads).map(([key, s]) => [`h_${key}`, text(s, 8)])),
    months: o.months.map((m) => ({ ...line(m), mm: String(Number(m.month.slice(5))), staff: num(m.staff) })), totals: [line(o.total)], previous: o.previous ? [line(o.previous)] : [],
  };
}
