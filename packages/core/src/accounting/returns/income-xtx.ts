/**
 * @file 所得税の確定申告のデータ（`.xtx`）を作る（仕様書 第61.11節、ADR-0203）。事業主が e-Tax ソフト（WEB 版）に読み込み、自分で署名して送る。**署名は付けない。M2Office はどこにも送らない。**
 *
 * - 申告書・決算書・保険料と寄附金の明細・医療費の明細書を、1 つのデータに入れる（読み込んだ後に足せる保証が無いため）
 * - 様式の形は `income-forms.ts`、額は `income-tax.ts` の計算の結果。ここでは計算をしない（明細の合計だけを足す）
 * - **マイナンバーは受け取らない。** 書く場所だけを空で用意し、画面がブラウザーの中で埋める（ADR-0204）
 */

import { MY_NUMBER_SLOT, BK_HOUSING_DEALS, BK_INCOME_LIFE, BK_INCOME_QUAKE, BK_INCOME_SMALL, BK_INCOME_WIDOW, bkHousingAsksContract, bkHousingAsksTax, bkMedicalTotals, bkPolicyTotals, type BkFiler, type BkIncomeAnswers, type BkIncomeBill, type BkIncomeBooks, type BkIncomeCredit, type BkIncomePolicy, type BkIncomeRelative, type BkSoleStatementView } from '@m2office/shared';
import { ageAtLeast } from '../../hr/personal-deductions.js';
import { aboutFiler, cut, day, gen, monthDay, own, soleFiler, wrapReturn, writeForms, yearMonth, type FormItem } from './etax.js';
import { INCOME_PROCEDURE, incomeForms } from './income-forms.js';
import { housingBalance } from './income-housing.js';
import { clauseText, deductedList, payersOf, workersOf } from './income-sheets.js';
import type { IncomeTaxResult } from './income-tax.js';
import { money, pages, statementValues, sumOf } from './statement-xtx.js';

/** 申告のデータの材料。 */
export interface IncomeXtxInput {
  year: number;
  /** 作った日 */
  today: string;
  filer: BkFiler;
  officeName: string;
  /** 事業所の所在地（会社の情報） */
  place: string;
  answers: BkIncomeAnswers;
  books: BkIncomeBooks;
  result: IncomeTaxResult;
  statement: BkSoleStatementView;
  parties: ReadonlyMap<string, { address?: string; number?: string }>;
}

/** 0 でも書く欄（計算のもとと合計）。 */
const ZERO_TOO = new Set(['ア', '1', '12', '25', '26', '30', '31', '32', '42', '44', '45', '46', '49', '50']);
const REST = '次葉合計';
/** 「該当する」の区分。当てはまらなければ書かない。 */
const mark = (on: boolean, code = 1): string | undefined => (on ? own('kubun_CD', code) : undefined);
const add = (l: readonly { amount: number | null }[]) => l.reduce((n, x) => n + (x.amount ?? 0), 0);

/** 医療費の 1 行。 */
const bill = (b: BkIncomeBill): FormItem => ({ person: cut(b.person, 30), payee: cut(b.payee, 40), item: cut(b.item, 100), care: mark(b.kind === 'care'), drug: mark(b.kind === 'drug'), nursing: mark(b.kind === 'nursing'), other: mark(b.kind === 'other'), paid: money(b.paid), covered: money(b.covered) });

/** 医療費の明細書。1 枚目と、続きのページ。 */
function medicalForms(a: BkIncomeAnswers, boxes: Record<string, number>): Record<string, FormItem[]> {
  const m = a.medical;
  const deduction = boxes['28'] ?? 0;
  if (m.kind === 'none' || deduction === 0) return {};
  const first = m.kind === 'medical' ? 16 : 18;
  const all = bkMedicalTotals(m);
  const total = (l: BkIncomeBill[]) => ({ paid: l.reduce((n, b) => n + b.paid, 0), covered: l.reduce((n, b) => n + b.covered, 0) });
  const [own1, rest] = [total(m.bills), m.bills.slice(first)];
  const more = pages({}, { bills: [rest.map(bill), 25] }).map((p, n): FormItem => { const t = total(rest.slice(n * 25, n * 25 + 25)); return { ...p, billsPaid: sumOf(t.paid), billsCovered: money(t.covered) }; });
  const income = Math.max(0, boxes['12'] ?? 0);
  const net = Math.max(0, all.paid - all.covered);
  const page: FormItem = {
    bills: m.bills.slice(0, first).map(bill), paid: sumOf(all.paid), covered: money(all.covered), net: sumOf(net), deduction: sumOf(deduction), ...(m.bills.length > 0 ? { billsPaid: sumOf(own1.paid), billsCovered: money(own1.covered) } : {}),
    ...(rest.length > 0 ? { restName: REST, restPaid: sumOf(total(rest).paid), restCovered: sumOf(total(rest).covered) } : {}),
  };
  if (m.kind === 'medical') {
    const five = Math.floor((income * 5) / 100);
    return { medical: [{ ...page, listed: money(m.notice.listed), noticePaid: money(m.notice.paid), noticeCovered: money(m.notice.covered), income: sumOf(income), five: sumOf(five), floor: sumOf(Math.min(100_000, five)) }], ...(rest.length > 0 ? { medicalMore: more } : {}) };
  }
  return { self: [{ ...page, ...(m.effort ? { [m.effort]: mark(true) } : {}), effortBy: cut(m.effortBy, 30) }], ...(rest.length > 0 ? { selfMore: more } : {}) };
}

/** 社会保険料控除等の明細。源泉徴収票で引かれた分は、明細が要らないので入れない。 */
function insuranceForms(a: BkIncomeAnswers): FormItem[] {
  if (a.social.length + a.small.length + a.life.length + a.earthquake.length === 0) return [];
  const first: FormItem = {};
  const lists: Record<string, [FormItem[], number]> = {};
  const put = (name: string, rows: readonly { label: string; amount: number | null }[], size: number, key: 'name' | 'company', max: number) => {
    lists[name] = [rows.map((r): FormItem => ({ [key]: cut(r.label, max), amount: money(r.amount) })), size];
    if (rows.length > 0) first[`${name}Sum`] = sumOf(add(rows));
    if (rows.length > size) { first[`${name}Rest`] = REST; first[`${name}RestSum`] = sumOf(add(rows.slice(size))); }
  };
  put('social', a.social, 6, 'name', 10);
  const each = <K extends string>(kinds: Record<K, string>, l: BkIncomePolicy<K>[], size: number) => { for (const k of Object.keys(kinds) as K[]) put(k, l.filter((p) => p.kind === k).map((p) => ({ label: p.company, amount: p.amount })), size, 'company', 30); };
  each(BK_INCOME_LIFE, a.life, 5);
  each(BK_INCOME_QUAKE, a.earthquake, 4);
  const small = bkPolicyTotals(BK_INCOME_SMALL, a.small);
  return pages({ ...first, mutual: money(small.mutual), ideco: money(small.ideco), disabled: money(small.disabled), smallSum: money(add(a.small)) }, lists);
}

/** 住宅借入金等特別控除額の計算明細書。 */
function housingForm(a: BkIncomeAnswers, r: IncomeTaxResult): FormItem[] {
  const [h, x] = [a.housing, r.housing];
  if (!h || !x) return [];
  const area = (n: number | undefined) => (n ? n.toFixed(2).replace(/\.?0+$/, '') : undefined);
  // 2022 年までは「新築住宅の購入」を建てた家と分けて書く。2023 年からは、どちらも 1
  const [before, old] = [h.movedIn! < '2023-01-01', h.movedIn! < '2022-01-01'];
  const deal = { build: 1, new: before ? 2 : 1, resale: old ? 2 : 3, used: old ? 2 : 4 } satisfies Record<keyof typeof BK_HOUSING_DEALS, number>;
  const shared = (p: { share: [number, number] } | null): [string?, string?] => (p && p.share[0] !== p.share[1] ? [String(p.share[0]), String(p.share[1])] : []);
  const [[top, bottom], [landTop, landBottom]] = [shared(h.house), shared(h.land)];
  const direct = h.loans.filter((l) => l.direct).length;
  const columns = Object.fromEntries((['house', 'land', 'both'] as const).flatMap((k) => {
    const c = x.columns[k];
    return c ? [[`${k}Balance`, sumOf(c.balance)], [`${k}Duty`, '100.00'], [`${k}Mine`, sumOf(c.balance)], [`${k}Lower`, sumOf(c.lower)], [`${k}Living`, c.living === null ? undefined : c.living.toFixed(1)], [`${k}Amount`, sumOf(c.amount)]] : [];
  }));
  const tax = bkHousingAsksTax(h) ? h.tax : null;
  return [{
    kana1: cut(h.owners[0]?.kana ?? '', 30), owner1: cut(h.owners[0]?.name ?? '', 30), kana2: cut(h.owners[1]?.kana ?? '', 30), owner2: cut(h.owners[1]?.name ?? '', 30),
    movedIn: day(h.movedIn!), deal: mark(true, deal[h.deal!]), contractedOn: h.contractedOn && bkHousingAsksContract(h) ? day(h.contractedOn) : undefined, price: money(h.house.price), subsidy: money(h.house.subsidy), net: sumOf(x.house.net), area: area(h.house.area), living: area(h.house.living),
    ...(h.land && x.land ? { landMovedIn: day(h.movedIn!), landPrice: money(h.land.price), landSubsidy: money(h.land.subsidy), landNet: sumOf(x.land.net), landArea: area(h.land.area), landLiving: area(h.land.living), landTop, landBottom, landMine: sumOf(x.land.mine), landGift: money(x.land.gift), landOwn: sumOf(x.land.own) } : {}),
    taxNone: mark(tax === 'none'), taxEight: mark(tax === 'eight'), taxTen: mark(tax === 'ten'), top, bottom, mine: sumOf(x.house.mine), gift: money(x.house.gift), own: sumOf(x.house.own),
    allMine: sumOf(x.house.mine + (x.land?.mine ?? 0)), allGift: money(x.house.gift + (x.land?.gift ?? 0)), allOwn: sumOf(x.own),
    direct: direct > 0 ? mark(true, direct === h.loans.length ? 1 : 2) : undefined, ...columns, balance: sumOf(x.balance), no: String(x.row.no), amount: sumOf(x.amount), [x.row.box]: sumOf(x.amount),
  }];
}

/** 住宅ローンの年末の残高の証明書に書いてあること。銀行が税務署に直接知らせるローンは要らない。 */
function loanForms(a: BkIncomeAnswers, r: IncomeTaxResult): FormItem[] {
  if (!a.housing || !r.housing) return [];
  return a.housing.loans.filter((l) => !l.direct && housingBalance(l) > 0).map((l): FormItem => {
    const at = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
    const span = Math.max(0, at(l.to) - at(l.from) + 1);
    return {
      [l.scope]: mark(true), balance: money(l.balance), borrowedOn: l.borrowedOn ? day(l.borrowedOn) : undefined, original: money(l.original), from: yearMonth(`${l.from}-01`), to: yearMonth(`${l.to}-01`), years: String(Math.floor(span / 12)), months: String(span % 12),
      certifiedOn: l.certifiedOn ? day(l.certifiedOn) : undefined, address: cut(l.address, 60), lender: cut(l.lender, 30),
    };
  });
}

/** 税額から引く寄附の計算明細書。寄附が 3 件より多ければ、次のページに続ける。 */
function creditForms(a: BkIncomeAnswers, r: IncomeTaxResult): Partial<Record<BkIncomeCredit, FormItem[]>> {
  return Object.fromEntries((Object.entries(r.credits)).map(([k, c]) => [k, pages({
    own: sumOf(c.own), other: sumOf(c.other), both: sumOf(c.own + c.other), income: sumOf(r.after), limit: sumOf(c.limit), room: sumOf(c.room), usable: sumOf(c.usable), floor: sumOf(c.floor), before: sumOf(c.before), tax: sumOf(c.tax), quarter: sumOf(c.quarter),
    rest: k === 'npo' ? sumOf(c.rest) : undefined, credit: sumOf(c.amount),
  }, { gifts: [a.gifts.filter((g) => g.credit === k).map((g): FormItem => ({ name: cut(g.to, 30), on: g.on ? day(g.on) : undefined, amount: money(g.amount) })), 3] })]));
}

/** 第四表に書くこと。 */
function fourthPage(r: IncomeTaxResult, year: number): FormItem[] {
  if (!r.loss.sheet) return [];
  const b = r.boxes;
  const yy = (ago: number) => gen('era', 5) + gen('yy', year - ago - 2018);
  const columns = [3, 2, 1].flatMap((ago) => [[`year${ago}`, yy(ago)], [`blue${ago}`, b[`loss${ago}`] === undefined ? undefined : yy(ago)], ...['loss', 'used', 'next'].map((k) => [`${k}${ago}`, money(b[`${k}${ago}`])])]);
  return [{ ordinary: sumOf(b['67'] ?? 0), total: sumOf(b['81'] ?? 0), blueLoss: b['82'] === undefined ? undefined : sumOf(b['82']), after: b['93'] === undefined ? undefined : sumOf(b['93']), ...Object.fromEntries(columns) }];
}

/** 第二表のページ。 */
function secondPages(i: IncomeXtxInput): FormItem[] {
  const { result: r, books, year } = i;
  // 所得が残らない年は、保険料と寄附の控除を第一表に書かないので、第二表の内訳も書かない
  const a: BkIncomeAnswers = r.loss.sheet ? { ...i.answers, social: [], small: [], life: [], earthquake: [], gifts: [], slips: i.answers.slips.map((s) => ({ ...s, social: 0, life: 0, earthquake: 0 })) } : i.answers;
  const b = r.boxes;
  const incomes = [
    ...payersOf(a, books).map((p) => ({ kind: books.property?.only ? '不動産' : '事業(営業等)', item: '', ...p, name: p.party })),
    ...a.slips.map((s) => ({ kind: s.kind === 'salary' ? '給与' : '雑(公的年金等)', item: s.kind === 'salary' ? '給料' : '', address: s.address, name: s.payer, pay: s.pay, tax: s.tax })),
  ];
  const slip = (k: 'social' | 'life' | 'earthquake') => a.slips.reduce((n, s) => n + s[k], 0);
  const social: FormItem[] = [
    ...(slip('social') > 0 ? [{ name: '源泉徴収分', amount: money(slip('social')) }] : []), ...a.social.map((l) => ({ name: cut(l.label, 10), amount: money(l.amount), own: money(l.amount) })),
    ...a.small.map((l) => ({ name: cut(l.kind === 'ideco' ? '確定拠出年金' : l.kind === 'mutual' ? '小規模企業共済' : '心身障害者扶養', 10), amount: money(l.amount), own: money(l.amount) })),
  ];
  // 保険料の欄は文字で書く。源泉徴収票の控除だけを使うときは、そのことだけを書く
  const paid = <K extends string>(kinds: Record<K, string>, list: BkIncomePolicy<K>[], slipped: number, lead: K): FormItem => {
    const t = bkPolicyTotals(kinds, list);
    const keys = (Object.keys(kinds) as K[]).filter((k) => t[k] > 0);
    if (keys.length === 0) return slipped > 0 ? { [lead]: '源泉徴収分のみ' } : {};
    return Object.fromEntries(keys.flatMap((k) => [[k, t[k].toLocaleString('ja-JP')], ...(slipped > 0 ? [] : [[`${k}Own`, t[k].toLocaleString('ja-JP')]])]));
  };
  const spouse = a.spouse && (r.spouseSame || (b['21'] ?? 0) > 0) ? a.spouse : null;
  const disabled = (p: BkIncomeRelative) => ({ general: mark(p.disability === 'general'), special: mark(p.disability === 'special') });
  const relatives = a.relatives.flatMap((p, n): FormItem[] => {
    const k = r.relatives[n];
    if (!k || k.kind === 'none') return [];
    const d = k.kind === 'specific-relative' ? { general: undefined, special: undefined } : disabled(p);
    return [{ name: cut(p.name, 30), number: MY_NUMBER_SLOT, relation: cut(p.relation, 5), birth: p.birthDate ? day(p.birthDate) : undefined, disabled: d.general, special: d.special, specific: k.amount > 0 && k.kind === 'specific-relative' ? String(k.amount / 10_000) : undefined, under16: mark(k.kind === 'under16'), apart: mark(!p.cohabiting) }];
  });
  const aparts = [...(spouse ? [spouse] : []), ...a.relatives.filter((_, n) => (r.relatives[n]?.kind ?? 'none') !== 'none')].filter((p) => !p.cohabiting).map((p): FormItem => ({ name: cut(p.name, 30), address: cut(p.address, 60) }));
  const moves = ([[a.openedOn, 1], [a.closedOn, 2]] as [string | null, number][]).filter(([on]) => on?.startsWith(String(year))).map(([on, code]): FormItem => ({ kind: mark(true, code), on: monthDay(on!) }));
  if (a.otherOffice) { if (moves[0]) moves[0]['office'] = mark(true); else moves.push({ office: mark(true) }); }
  const gift = (...k: string[]) => money(a.gifts.filter((g) => k.includes(g.kind)).reduce((n, g) => n + g.amount, 0));
  const deducted = deductedList(a, r);
  const late = incomes.slice(4);
  const spouseMarks = spouse ? disabled(spouse) : null;
  const widow = (b['17'] ?? 0) > 0;
  const other = a.slips.some((s) => s.kind === 'salary') || b['7'] !== undefined;
  return pages({
    rentBefore: books.property?.special ? sumOf(books.property.special) : undefined, rentDeduction: money(books.property?.deduction), withheld: sumOf(b['49'] ?? 0), ...(late.length > 0 ? { restName: REST, restTax: sumOf(late.reduce((n, x) => n + x.tax, 0)) } : {}),
    ...paid(BK_INCOME_LIFE, a.life, slip('life'), 'newGeneral'), ...paid(BK_INCOME_QUAKE, a.earthquake, slip('earthquake'), 'quake'),
    clause: cut(clauseText(a, r), 100), ...(deducted.length > 0 ? { giftAddress: cut(deducted[0]!.address, 60), giftName: cut(`${deducted[0]!.to}${deducted.length > 1 ? 'ほか' : ''}`, 40), gifts: money(add(deducted)) } : {}),
    widow: mark(widow && a.widow === 'widow'), widowBy: widow && a.widow === 'widow' && a.widowBy ? own('kubun_CD', Object.keys(BK_INCOME_WIDOW).indexOf(a.widowBy) + 1) : undefined, singleParent: mark(widow && a.widow === 'single-parent'),
    student: mark(r.student), disabled: mark(a.disability === 'general'), special: mark(a.disability === 'special'),
    ...(spouse ? { spouse: cut(spouse.name, 30), spouseNumber: MY_NUMBER_SLOT, spouseBirth: spouse.birthDate ? day(spouse.birthDate) : undefined, spouseDisabled: r.spouseSame ? spouseMarks!.general : undefined, spouseSpecial: r.spouseSame ? spouseMarks!.special : undefined, spouseSame: mark(r.spouseSame && r.total > 10_000_000), spouseApart: mark(!spouse.cohabiting) } : {}),
    resident: other ? own('kubun_CD', a.resident === 'salary' ? 1 : 2) : undefined, furusato: gift('furusato'), relief: gift('relief'), prefecture: gift('prefecture', 'both'), city: gift('city', 'both'),
  }, {
    incomes: [incomes.map((x): FormItem => ({ kind: x.kind, item: cut(x.item, 10), address: cut(x.address, 100), name: cut(x.name, 40), pay: money(x.pay), tax: sumOf(x.tax) })), 4],
    workers: [workersOf(a, books).map((w): FormItem => ({ name: cut(w.name, 30), number: MY_NUMBER_SLOT, birth: w.birthDate ? day(w.birthDate) : undefined, relation: cut(w.relation, 5), months: w.months > 0 ? `${w.months}か月` : undefined, amount: money(w.amount) })), 2],
    social: [social, 3], relatives: [relatives, 4], aparts: [aparts, 1], moves: [moves, 1],
  });
}

/** e-Tax に読み込むデータを作る。 */
export function buildIncomeXtx(i: IncomeXtxInput): string {
  const { answers: a, result: r, year, statement } = i;
  const b = r.boxes;
  const blue = statement.filing === 'blue';
  const sheet = statementValues({ statement, address: i.filer.address, place: i.place, phone: i.filer.phone, openedOn: a.openedOn, closedOn: a.closedOn, workers: workersOf(a, i.books), parties: i.parties });
  const books = statement.answers.goodBooks ? '1' : '2';
  const others: Record<string, string | undefined> = {
    nextYear: gen('era', 5) + gen('yy', year + 1 - 2018), blue: mark(blue), ...(statement.business ? { books } : {}), ...(statement.property ? { rentBooks: books } : {}), adjusted: r.adjusted > 0 ? String(r.adjusted) : undefined, self: a.medical.kind === 'self' && (b['28'] ?? 0) > 0 ? '1' : undefined,
    single: a.widow === 'single-parent' && (b['17'] ?? 0) > 0 ? '1' : undefined, spouseSpecial: r.counts.spouse === 'special' ? '1' : undefined, specificCount: money(r.counts.specificRelative),
    loss: mark(r.loss.sheet), yearEnd: (b['35'] ?? 0) > 0 && !r.housing ? '1' : undefined,
  };
  const gifts = (b['29'] ?? 0) > 0 ? deductedList(a, r) : [];
  const lists: Record<string, FormItem[]> = {
    ...sheet.lists, ...medicalForms(a, b), second: secondPages(i), fourth: fourthPage(r, year), housing: housingForm(a, r), loans: loanForms(a, r), ...creditForms(a, r), insurance: r.loss.sheet ? [] : insuranceForms(a),
    gifts: gifts.length === 0 ? [] : pages({ sum: sumOf(add(gifts)), ...(gifts.length > 3 ? { rest: REST, restSum: sumOf(add(gifts.slice(3))) } : {}) },
      { gifts: [gifts.map((g): FormItem => ({ on: g.on ? day(g.on) : undefined, address: cut(g.address, 60), name: cut(g.to, 40), amount: money(g.amount) })), 3] }),
  };
  const it = aboutFiler(soleFiler(i.filer), i.officeName, b['53'] !== undefined && b['53'] > 0, INCOME_PROCEDURE, [
    ['NOZEISHA_BANGO', MY_NUMBER_SLOT], ['ICHIGATSUIPPI_ADR', '同上'], ['NOZEISHA_YAGO', cut(a.shop, 30) ?? ''], ['BIRTHDAY', a.birthDate ? day(a.birthDate) : ''], ['SHOKUGYO', cut(a.job, 20) ?? ''],
    ['NENBUN', gen('era', 5) + gen('yy', year - 2018)], ['SHINKOKU_KBN', own('kubun_CD', 1) + own('kubun_NM', '確定')],
  ]);
  const value = (ref: string): string | undefined => {
    const [kind, key] = [ref.slice(0, 1), ref.slice(2)];
    if (kind === 's') return sheet.values[key];
    if (kind === 'h') return others[key];
    // 納める額も戻る額も無いときは、納める欄に 0 を書く
    if (key === '52' && (b['52'] ?? b['53']) === 0) return '0';
    const n = b[key];
    return n === undefined || (n === 0 && !ZERO_TOO.has(key)) ? undefined : String(n);
  };
  return wrapReturn('shotoku', INCOME_PROCEDURE, it, writeForms(incomeForms(blue, { business: statement.business, property: !!statement.property }), { it, today: i.today, name: i.filer.name, value, list: (name) => lists[name] ?? [] }));
}
