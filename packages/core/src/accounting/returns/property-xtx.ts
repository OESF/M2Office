/**
 * @file 不動産所得用の青色申告決算書・収支内訳書を、確定申告のデータに入れる（仕様書 第61.22.5節、ADR-0240）。画面に出す決算書（`sole-property.ts`）と同じ値から作る。
 *
 * 様式は令和 8 年分（青色は KOA220 の 9.0、白色は KOA130 の 10.0）。国税庁の仕様で 2027-01-01 に確かめた。
 *
 * - 様式の行より多い物件と資産は、次のページに続けて「次葉合計」を書く
 * - 事業もある人の貸借対照表は、事業の決算書に合わせて書く（ここには出さない）
 * - 従業員の名前は会計が持たない（第58.5節）ので、給料賃金の内訳は合計だけを書く
 */

import type { BkPropertyStatement, BkSoleRow, BkSoleTable } from '@m2office/shared';
import { cut, day, type FormItem } from './etax.js';
import { age, assetItems, balanceItems, money, pages, partyOf, rowMonth, type StatementInput } from './statement-xtx.js';

const t5 = (n: number) => String(n).padStart(5, '0');
const steps = (head: string, from: number, names: readonly string[], step = 10) => names.map((x, i) => `${head}${t5(from + step * i)}=${x}`).join(' ');
const filer = (p: string) => `${p}00000(${p}00010=@NOZEISHA_ADR ${p}00020(${p}00030=@NOZEISHA_NM_KN ${p}00040=@NOZEISHA_NM) ${p}00050=@SHOKUGYO ${p}00060=@NOZEISHA_TEL)`;
/** 収入の内訳の 1 行。青色と白色で、番号だけが違う。 */
const income = (k: string, n: readonly number[]) => {
  const t = (i: number) => `${k}${t5(n[i]!)}`;
  return `${t(0)}=.kind ${t(1)}=.use ${t(2)}=.place ${t(3)}(${t(4)}=.tenant) ${t(5)}(${t(6)}=.from ${t(7)}=.to) ${t(8)}=.area ${t(9)}(${t(10)}(${t(11)}=.untilText ${t(12)}=.until ${t(13)}=.sinceText ${t(14)}=.since ${t(15)}=.year) ${t(16)}=.keyMoney ${t(17)}=.right ${t(18)}=.renewal ${t(19)}=.other ${t(20)}=.deposit)`;
};
const count = (n: number) => Array.from({ length: n }, (_, i) => i);

/** 青色申告決算書（不動産所得用）。`s:p…` は決算書の欄の番号。 */
export const BLUE_PROPERTY_FORM = `KOA220/9.0(
  KOA220-1(ANA00000=@NENBUN ${filer('ANB')} ANE00000=@TEISYUTSU_DAY
    ANF00000(ANF00010(ANF00020(ANF00030=s:from ANF00040=s:to) ANF00050=s:pOther ANF00070(${steps('ANF', 80, ['s:p①', 's:p②', 's:p③', 's:p④'])})
      ANF00120(${steps('ANF', 130, [...'⑤⑥⑦⑧⑨⑩⑪'].map((x) => `s:p${x}`))} ANF00195*propertyFree(ANF00060=.name ANF00200=.amount) ANF00210=s:p⑰ ANF00220=s:p⑱)
      ANF00230=s:p⑲ ANF00240=s:p⑳ ANF00250=s:p㉑ ANF00260=s:p㉒ ANF00270=s:p㉓ ANF00280=s:p㉔)))
  KOA220-2*propertyBlue2(
    ANF00330(ANF00340*.incomes(${income('ANF', [350, 355, 360, 370, 390, 400, 410, 420, 430, 440, 450, 460, 470, 480, 490, 500, 510, 520, 530, 540, 550])})
      ANF00551(ANF00552=.incomeRest ANF00553=.restYear ANF00554=.restKey ANF00555=.restOther ANF00556=.restDeposit) ANF00560(ANF00570=.sumYear ANF00580=.sumKey ANF00590=.sumOther ANF00600=.sumDeposit))
    ANF00610(ANF00710(ANF00730(ANF00740=.salary ANF00750=.bonus ANF00760=.wages) ANF00770=.wageTax))
    ANF00780*.family(ANF00790=.name ANF00800=.relation ANF00810=.age ANF00820=.months ANF00830(ANF00860=.total)))
  KOA220-3*propertyBlue3(ANJ00000=@NENBUN ANK00000(ANK00010=@NOZEISHA_NM_KN ANK00020=@NOZEISHA_NM)
    ANF00880(ANF00890*.assets(ANF00900=.name ANF00920=.acquired ANF00930=.cost ANF00940=.base ANF00950=.method ANF00960=.life ANF00970(ANF00980=.rate) ANF01010=.months ANF01020=.normal ANF01030=.extra ANF01040=.total ANF01050=.pct ANF01060=.necessary ANF01070=.left ANF01080=.note)
      ANF01081(ANF01082=.assetRest ANF01083=.restNormal ANF01085=.restTotal ANF01086=.restNecessary ANF01087=.restLeft) ANF01090(ANF01100=.normal ANF01120=.total ANF01130=.necessary ANF01140=.left))
    ANF01160*.rents(ANF01170(ANF01180=.address ANF01190=.name) ANF01200=.item ANF01210(ANF01240=.rent) ANF01250=.necessary)
    ANF01260*.interests(ANF01270(ANF01280=.address ANF01290=.name) ANF01300=.left ANF01310=.amount ANF01320=.necessary)
    ANF01330*.fees(ANF01340(ANF01350=.address ANF01360=.name) ANF01370=.amount ANF01380=.necessary ANF01390=.tax))
  KOA220-4(ANG00000(ANG00010=s:pEnd
    ANG00020(ANG00025*propertyAssets(ANG00030=.name ANG00240=.open ANG00460=.close) ANG00040(ANG00050=s:pFrom ${steps('ANG', 60, count(18).map((n) => `s:pao${n}`))} ANG00250=s:paoSum)
      ANG00260(ANG00270=s:pTo ${steps('ANG', 280, count(18).map((n) => `s:pac${n}`))} ANG00470=s:pDraw ANG00480=s:pacSum))
    ANG00490(ANG00495*propertyDebts(ANG00500=.name ANG00560=.open ANG00640=.close) ANG00510(ANG00520=s:pFrom ${steps('ANG', 530, count(3).map((n) => `s:pdo${n}`))} ANG00570=s:pCapitalOpen ANG00580=s:pdoSum)
      ANG00590(ANG00600=s:pTo ${steps('ANG', 610, count(3).map((n) => `s:pdc${n}`))} ANG00650=s:pLoan ANG00660=s:pCapital ANG00670=s:pBefore ANG00680=s:pdcSum))
    ANG00690=s:pNotes)))`;

/** 収支内訳書（不動産所得用）。 */
export const WHITE_PROPERTY_FORM = `KOA130/10.0(
  KOA130-1*propertyWhite1(AKA00000=@NENBUN ${filer('AKB')} AKE00000=@TEISYUTSU_DAY AKF00000(AKF00010=.from AKF00020=.to)
    AKG00000(AKG00010=.freeName AKG00020(AKG00030=.① AKG00040(AKG00050=.② AKG00060=.③ AKG00070=.④) AKG00080=.⑤)
      AKG00090(${steps('AKG', 100, [...'⑥⑦⑧⑨⑩'].map((x) => `.${x}`))} AKG00150(${steps('AKG', 160, [...'㋑㋺㋩㋥㋭⑪'].map((x) => `.${x}`))}) AKG00220=.⑫) AKG00230=.⑬ AKG00240=.⑭ AKG00250=.⑮ AKG00260=.土地)
    AKH00000(AKH00010*.incomes(${income('AKH', [20, 25, 30, 40, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220])})
      AKH00221(AKH00222=.incomeRest AKH00223=.restYear AKH00224=.restKey AKH00225=.restOther AKH00226=.restDeposit) AKH00230(AKH00240=.sumYear AKH00250=.sumKey AKH00260=.sumOther AKH00270=.sumDeposit))
    AKI00000(AKI00090(AKI00120=.salary AKI00130=.bonus AKI00140=.wages AKI00150=.wageTax) AKI00160(AKI00180=.salary AKI00190=.bonus AKI00200=.wages AKI00210=.wageTax))
    AKJ00000(AKJ00010*.family(AKJ00020=.name AKJ00030=.age AKJ00040=.relation AKJ00050=.months) AKJ00052(AKJ00054=.familyRest AKJ00056=.familyRestMonths) AKJ00060=.familyMonths))
  KOA130-2*propertyWhite2(
    AKK00000(AKK00010*.assets(AKK00020=.name AKK00050=.acquired AKK00060=.cost AKK00070=.base AKK00080=.method AKK00090=.life AKK00100(AKK00110=.rate) AKK00140=.months AKK00150=.normal AKK00160=.extra AKK00170=.total AKK00180=.pct AKK00190=.necessary AKK00200=.left AKK00210=.note)
      AKK00211(AKK00212=.assetRest AKK00213=.restNormal AKK00215=.restTotal AKK00216=.restNecessary AKK00217=.restLeft) AKK00220(AKK00230=.normal AKK00250=.total AKK00260=.necessary AKK00270=.left))
    AKL00000*.interests(AKL00010(AKL00020=.address AKL00030=.name) AKL00040=.left AKL00050=.amount AKL00060=.necessary)
    AKM00000*.repairs(AKM00010(AKM00020=.address AKM00030=.name) AKM00040=.item AKM00050=.on AKM00060=.amount AKM00070=.necessary)
    AKN00000(AKN00010(AKN00020(AKN00030=.homeHouse AKN00040=.homeRoom) AKN00050(AKN00060=.homeLand AKN00070=.homeLandArea)) AKN00080(AKN00090(AKN00100=.otherHouse AKN00110=.otherRoom) AKN00120(AKN00130=.otherLand AKN00140=.otherLandArea)) AKN00150(AKN00170=.parking))
    AKO00000*.rents(AKO00010(AKO00020=.address AKO00030=.name) AKO00040=.item AKO00050(AKO00080=.rent) AKO00090=.necessary)
    AKP00000*.fees(AKP00010(AKP00020=.address AKP00030=.name) AKP00040=.amount AKP00050=.necessary AKP00060=.tax) AKQ00000=.notes))`;

const REST = '次葉合計';
const num = (v: unknown) => Number(v ?? 0);

/** 収入の内訳の行と、計・次葉合計。 */
function incomeItems(t: BkSoleTable | undefined, size: number): { items: FormItem[]; sums: FormItem } {
  const list = t?.rows ?? [];
  const area = (v: unknown) => (num(v) > 0 ? num(v).toFixed(2).replace(/\.?0+$/, '') : undefined);
  const items = list.map((r): FormItem => {
    // 途中で家賃が変わったら、変わる前と後の月額を、上と下の段に書く
    const month = num(/^(\d+)/.exec(String(r['note'] ?? ''))?.[1]);
    const changed = month > 1 && num(r['before']) > 0;
    return {
      kind: cut(String(r['kind'] ?? ''), 10), use: cut(String(r['use'] ?? ''), 10), place: cut(String(r['place'] ?? ''), 60), tenant: /^（/.test(String(r['tenant'])) ? undefined : cut(String(r['tenant'] ?? ''), 30),
      from: rowMonth(r['from']), to: rowMonth(r['to']), area: area(r['area']),
      ...(changed ? { untilText: `${month - 1}月分まで`, until: money(r['before']), sinceText: `${month}月分から`, since: money(r['monthly']) } : { until: money(r['monthly']) }),
      year: money(r['year']), keyMoney: money(r['keyMoney']), right: money(r['right']), renewal: money(r['renewal']), other: money(r['other']), deposit: money(r['deposit']),
    };
  });
  const add = (l: readonly BkSoleRow[], ...k: string[]) => money(l.reduce((n, r) => n + k.reduce((s, x) => s + num(r[x]), 0), 0));
  const sum = (head: string, l: readonly BkSoleRow[]): FormItem => ({ [`${head}Year`]: add(l, 'year'), [`${head}Key`]: add(l, 'keyMoney', 'right', 'renewal'), [`${head}Other`]: add(l, 'other'), [`${head}Deposit`]: add(l, 'deposit') });
  const late = list.slice(size);
  return { items, sums: list.length === 0 ? {} : { ...sum('sum', list), ...(late.length > 0 ? { incomeRest: REST, ...sum('rest', late) } : {}) } };
}

/** 不動産用の決算書の値を作る。欄の番号の頭に `p` を付けて、事業の決算書と分ける。 */
export function propertyValues(i: StatementInput, p: BkPropertyStatement, span: { from: string; to: string; start: string; end: string }): { values: Record<string, string | undefined>; lists: Record<string, FormItem[]> } {
  const blue = i.statement.filing === 'blue';
  const fields = p.pages[0]?.fields ?? [];
  const table = (id: string) => p.pages.flatMap((x) => x.tables).find((t) => t.id === id);
  const rows = (id: string) => table(id)?.rows ?? [];
  const zero = new Set(blue ? '①④⑱⑲㉑㉓' : '①⑤⑫⑬⑮');
  const box = Object.fromEntries(fields.filter((f) => f.no).map((f) => [f.no, f.amount !== 0 || zero.has(f.no) ? String(f.amount) : undefined]));
  const party = partyOf(i.parties);
  const wage = rows('wages')[0];
  const wages: FormItem = wage ? { salary: money(wage['salary']), bonus: money(wage['bonus']), wages: money(wage['total']), wageTax: money(wage['tax']) } : {};
  // 家族の従業員は、事業もある人なら、事業の決算書にだけ書く
  const people = p.only && p.scale.business ? i.workers.filter((w) => blue || w.months > 0) : [];
  const family = people.map((w): FormItem => ({ name: cut(w.name, 30), relation: cut(w.relation, 5), age: age(w.birthDate, i.statement.year), months: money(w.months), total: money(w.amount) }));
  const months = (l: typeof people) => money(l.reduce((n, w) => n + w.months, 0));
  const rents = rows('rent').map((r): FormItem => ({ ...party(r), item: cut(String(r['item'] ?? ''), 14), rent: money(r['rent']), necessary: money(r['necessary']) }));
  const interests = rows('loan-interest').map((r): FormItem => ({ ...party(r), left: money(r['left']), amount: money(r['amount']), necessary: money(r['necessary']) }));
  const fees = rows('professional').map((r): FormItem => ({ ...party(r), amount: money(r['amount']), necessary: money(r['necessary']), tax: money(r['tax']) }));
  const [incomeSize, assetSize] = blue ? [15, 13] : [7, 7];
  const income = incomeItems(table('rent-income'), incomeSize);
  const owned = assetItems(rows('depreciation'), assetSize);
  const notes = p.only ? cut(i.statement.answers.notes, 500) : undefined;

  if (!blue) {
    const held = (word: string, key: 'count' | 'area') => { const n = num(rows('holdings').find((r) => String(r['item']).startsWith(word))?.[key]); return n > 0 ? (key === 'area' ? n.toFixed(2).replace(/\.?0+$/, '') : String(n)) : undefined; };
    const late = people.slice(2);
    return {
      values: {}, lists: {
        propertyWhite1: pages({ ...box, from: span.from, to: span.to, freeName: cut(fields.find((f) => f.no === '㋥' && f.amount !== 0)?.label ?? '', 10), ...wages, ...income.sums, ...(people.length > 0 ? { familyMonths: months(people) } : {}), ...(late.length > 0 ? { familyRest: REST, familyRestMonths: months(late) } : {}) },
          { incomes: [income.items, incomeSize], family: [family, 2] }),
        propertyWhite2: pages({
          ...owned.sums, notes, homeHouse: held('住宅用の建物（一戸建）', 'count'), homeRoom: held('住宅用の建物（一戸建以外', 'count'), homeLand: held('住宅用の土地', 'count'), homeLandArea: held('住宅用の土地', 'area'),
          otherHouse: held('住宅用以外の建物（一戸建）', 'count'), otherRoom: held('住宅用以外の建物（一戸建以外', 'count'), otherLand: held('住宅用以外の土地', 'count'), otherLandArea: held('住宅用以外の土地', 'area'), parking: held('駐車場', 'count'),
        }, {
          assets: [owned.items, assetSize], interests: [interests, 2], rents: [rents, 2], fees: [fees, 2],
          repairs: [rows('repairs').map((r): FormItem => ({ ...party(r), item: cut(String(r['name'] ?? ''), 14), on: r['on'] ? day(String(r['on'])) : undefined, amount: money(r['amount']), necessary: money(r['necessary']) })), 3],
        }),
      },
    };
  }

  const values: Record<string, string | undefined> = Object.fromEntries(Object.entries(box).map(([k, v]) => [`p${k}`, v]));
  if (values['p③']) values['pOther'] = '名義書換料その他';
  const lists: Record<string, FormItem[]> = {
    propertyFree: fields.filter((f) => f.no && '⑫⑬⑭⑮⑯'.includes(f.no) && f.amount !== 0).map((f): FormItem => ({ name: cut(f.label, 10), amount: money(f.amount) })),
    propertyBlue2: pages({ ...wages, ...income.sums }, { incomes: [income.items, incomeSize], family: [family, 1] }),
    propertyBlue3: pages(owned.sums, { assets: [owned.items, assetSize], rents: [rents, 2], interests: [interests, 3], fees: [fees, 2] }),
  };
  const sheet = table('balance');
  if (sheet) {
    const b = balanceItems(sheet, { assets: 18, debts: 3, moreAssets: 3, moreDebts: 16 });
    Object.assign(values, Object.fromEntries(Object.entries(b.values).map(([k, v]) => [`p${k}`, v])), { pEnd: span.end, pFrom: span.from, pTo: span.to, pDraw: b.draw, pLoan: b.loan, pCapitalOpen: b.capitalOpen, pCapital: b.capital, pBefore: b.before, pNotes: notes });
    lists['propertyAssets'] = b.moreAssets;
    lists['propertyDebts'] = b.moreDebts;
  }
  return { values, lists };
}

