/**
 * @file 所得税の確定申告のデータの単体テストで使う、架空の事業主の 1 年（仕様書 第61.16節）。
 *
 * 様式の行に収まる小さな例と、どの一覧も次のページに続く大きな例を持つ。国税庁のスキーマに照らす確かめ（リポジトリの外で行う）でも、同じ例を使う。
 */

import { BK_HOUSING_PART, DEFAULT_INCOME_ANSWERS, DEFAULT_SOLE_ANSWERS, bkDefaultAccounts, BK_RENTAL_ACCOUNTS, type BkAccount, type BkAsset, type BkAssetYear, type BkEntry, type BkFiler, type BkIncomeAnswers, type BkIncomeBooks, type BkIncomeHousing, type BkIncomeLoss, type BkLease, type BkRental, type BkRentalMark, TAX_RATE_TABLE, type BkIncomeRelative, type BkLine, type BkSoleStatementView } from '@m2office/shared';
import { totalsOf, trialBalance } from '../src/accounting/calc.js';
import { incomeTaxRules } from '../src/accounting/law/income-tax-2026.js';
import { line } from '../src/accounting/posting.js';
import { incomeBooks } from '../src/accounting/returns/income-service.js';
import { payersOf } from '../src/accounting/returns/income-sheets.js';
import { calcIncomeTax } from '../src/accounting/returns/income-tax.js';
import type { IncomeXtxInput } from '../src/accounting/returns/income-xtx.js';
import { bothStatements, type PropertyInput } from '../src/accounting/sole-property.js';
import { soleStatement } from '../src/accounting/sole-statement.js';

const range = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i + 1));

/** 申告書に書く情報。会社の情報の登録番号から入った 13 桁は、個人の申告には書かれないはず。 */
export const FILER: BkFiler = {
  taxOffice: '01101', etaxId: '', corporateNumber: '1234567890123', name: '架空 太一', nameKana: 'カクウ タイチ', postalCode: '100-0001', address: '東京都架空区架空町 1-2-3', phone: '03-1234-5678', representative: '架空の代表', representativeKana: '',
  refund: { kind: 'bank', bank: '架空', bankKind: 1, branch: '本店', branchKind: 1, deposit: 1, number: '1234567', symbol: '' },
};

let no = 0;
const entry = (date: string, party: string, lines: BkLine[], o: Partial<BkEntry> = {}): BkEntry => ({
  id: `e${++no}`, no, date, party, memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', adjusting: false, voucherId: null, reviewedAt: null, voidedAt: null, createdBy: 'acc', createdAt: '', updatedAt: '', lines, ...o,
} as BkEntry);
const move = (date: string, party: string, debit: string, credit: string, amount: number, o: Partial<BkEntry> = {}) => entry(date, party, [...line('debit', debit, amount), ...line('credit', credit, amount)], o);

/** 決算書。`many` は、どの内訳も様式の行より多い例。 */
export function statementOf(filing: 'blue' | 'white', many: boolean): BkSoleStatementView {
  const accounts = bkDefaultAccounts('sole');
  const n = many ? 9 : 1;
  const entries = [
    move('2025-12-31', '', 'cash', 'owner-capital', 5_000_000, { source: 'opening' }),
    ...range(n, (i) => move(`2026-0${i}-10`, `架空商事${i}`, 'cash', 'sales', (many ? 3_000_000 : 9_000_000) - i * 1000)), move('2026-03-11', '', 'cash', 'misc-income', 10_000),
    ...range(n, (i) => move(`2026-0${i}-12`, `架空問屋${i}`, 'purchase', 'cash', 500_000 + i)), ...range(many ? 3 : 1, (i) => move(`2026-0${i}-25`, `架空不動産${i}`, 'rent', 'cash', 600_000)),
    move('2026-05-10', '架空電力', 'utilities', 'cash', 100_000), move('2026-05-12', '架空銀行', 'fee', 'cash', 5_000), move('2026-05-13', '', 'misc', 'cash', 3_000), move('2026-06-25', '', 'salary', 'cash', 1_200_000),
    ...range(many ? 3 : 1, (i) => move(`2026-0${i}-26`, `架空税理士${i}`, 'professional', 'cash', 110_000)), ...range(many ? 3 : 1, (i) => move(`2026-0${i}-27`, `架空貸主${i}`, 'interest-expense', 'cash', 20_000)),
    ...(filing === 'blue' ? [move('2026-06-25', '', 'family-salary', 'cash', 1_200_000, { source: 'payroll' })] : []),
    ...(many ? ['advance-paid', 'prepaid', 'advance-for-others', 'suspense-paid', 'other-receivable', 'software', 'deposit', 'structure'].map((a) => move('2026-07-01', '', a, 'cash', 10_000)) : []),
    move('2026-12-31', '', 'inventory', 'closing-stock', 200_000, { source: 'closing', adjusting: true }),
  ];
  const asset = (i: number) => ({
    id: `a${i}`, name: `架空の機械 その ${i} 号（店の奥）`, kind: 'equipment', acquiredOn: '2024-04-01', cost: 1_000_000, method: 'straight', lifeYears: 5, usedMonths: 0, businessPct: i === 1 ? 80 : null, year: { opening: 650_000, added: 0, amount: 200_000, months: 12, closing: 450_000 } as unknown as BkAssetYear,
  }) as unknown as BkAsset & { year: BkAssetYear };
  const books = { accounts, totals: totalsOf(entries), settings: { taxpayer: 'exempt' as const, taxMethod: 'included' as const, fiscalStartMonth: 1 } };
  const s = soleStatement({
    year: 2026, from: '2026-01', to: '2026-12', filing, answers: { ...DEFAULT_SOLE_ANSWERS, etax: true, notes: '架空の店を <移転> した' }, accounts, trial: trialBalance(books, '2026-01', '2026-12', true), totals: books.totals,
    entries: entries.filter((e) => e.source !== 'opening'), assets: range(n, asset), shares: [], family: filing === 'white' ? WORKERS(many).map((w) => ({ name: w.name, relation: w.relation, monthly: 80_000, bonus: 0 })) : [], banks: new Set(),
  });
  return { ...s, business: true, property: null, ready: true, left: [] };
}

/** 家賃の科目を足した、個人事業の科目の一覧。 */
export const RENTAL_ACCOUNTS: BkAccount[] = [...bkDefaultAccounts('sole'), ...BK_RENTAL_ACCOUNTS.map((a, n) => ({ ...a, active: true, sort: 900 + n }))];

/**
 * 事業をしながらアパートを貸している人（`only` は不動産だけの人）の、決算書のもと。
 *
 * @param o.many どの内訳も様式の行より多い例。`o.loss` は、土地を買ったローンの利息で赤字になる例
 */
export function rentalInput(filing: 'blue' | 'white', o: { only?: boolean; many?: boolean; loss?: boolean } = {}): PropertyInput {
  const rooms = o.many ? 18 : 2;
  const leases = range(rooms, (i): BkLease => ({ id: `l${i}`, tenant: `架空 借主${i}`, room: `${100 + i}`, use: i === 2 ? 'other' : 'home', area: 30.25, from: '2024-04', to: '2028-03', rents: [{ from: '2024-04', amount: 50_000 }, ...(i === 1 ? [{ from: '2026-07', amount: 60_000 }] : [])], keyMoney: 0, deposit: 100_000 }));
  const rental: BkRental = { id: 'r1', name: '架空ハイツ', kind: 'apartment', address: '東京都架空区 10-1', count: rooms, leases, assetIds: ['b1'], loan: { total: 40_000_000, building: 30_000_000 }, active: true, sort: 1 };
  const marks: BkRentalMark[] = [];
  const mark = (e: BkEntry, leaseId = '', target = 'r1', pct = 100) => { marks.push({ entryId: e.id, by: 'user', target, leaseId, pct, why: '', updatedBy: 'acc', updatedAt: '' }); return e; };
  const entries = [
    move('2025-12-31', '', 'cash', 'owner-capital', 5_000_000, { source: 'opening' }), move('2025-12-31', '', 'cash', 'deposit-held', rooms * 100_000, { source: 'opening' }), move('2025-12-31', '', 'building', 'owner-capital', 20_000_000, { source: 'opening' }),
    ...range(rooms, (i) => mark(move(`2026-06-${String(i).padStart(2, '0')}`, `架空 借主${i}`, 'cash', 'rental-income', i === 1 ? 660_000 : 600_000), `l${i}`)),
    mark(move('2026-04-02', '架空 借主1', 'cash', 'rental-key-money', 50_000), 'l1'), mark(move('2026-04-03', '架空 借主2', 'cash', 'rental-other', 12_000), 'l2'),
    mark(move('2026-05-01', '架空市役所', 'taxes', 'cash', 90_000)), mark(move('2026-05-02', '架空損保', 'insurance', 'cash', 30_000)), mark(move('2026-08-02', '架空工務店', 'repair', 'cash', 150_000, { memo: '屋根の修理' })),
    mark(move('2026-12-27', '架空銀行', 'interest-expense', 'cash', o.loss ? 2_000_000 : 200_000)), mark(move('2026-09-01', '架空管理', 'fee', 'cash', 60_000)), ...range(o.many ? 7 : 1, (i) => mark(move(`2026-10-0${i}`, `架空の店${i}`, ['misc', 'utilities', 'communication', 'travel', 'advertising', 'supplies', 'outsourcing'][i - 1]!, 'cash', 10_000 * i))),
    move('2026-12-31', '', 'depreciation', 'building', 440_000, { source: 'closing', sourceId: '2026-12:assets', adjusting: true }),
    ...(o.only ? [] : [move('2026-03-10', '架空商事', 'cash', 'sales', 6_000_000), move('2026-03-12', '架空問屋', 'purchase', 'cash', 1_000_000), mark(move('2026-04-10', '架空電力', 'utilities', 'cash', 100_001), '', 'r1', 30)]),
  ];
  const building = { id: 'b1', name: '架空ハイツの建物', kind: 'building', accountId: 'building', entryId: null, bookedAccountId: null, acquiredOn: '2016-04-01', serviceOn: '2016-04-01', cost: 20_000_000, method: 'straight', lifeYears: 47, usedMonths: null, businessPct: null, disposal: null, year: { opening: 20_000_000, added: 0, amount: 440_000, removed: 0, closing: 19_560_000, months: 12, how: '' } } as unknown as BkAsset & { year: BkAssetYear };
  const accounts = RENTAL_ACCOUNTS;
  const settings = { taxpayer: 'exempt' as const, taxMethod: 'included' as const, fiscalStartMonth: 1 };
  const books = { accounts, totals: totalsOf(entries), settings };
  return {
    year: 2026, from: '2026-01', to: '2026-12', filing, answers: { ...DEFAULT_SOLE_ANSWERS }, accounts, trial: trialBalance(books, '2026-01', '2026-12', true), totals: books.totals, entries: entries.filter((e) => e.source !== 'opening'), assets: [building], shares: [],
    family: [], banks: new Set(), settings, table: TAX_RATE_TABLE, owner: { draw: 'owner-draw', loan: 'owner-loan' }, openMonth: '2027-01', rentals: [rental], marks, closing: { accruals: [], prepaids: [] }, before: { accruals: [], prepaids: [] }, outside: [], loans: [], today: '2027-02',
  };
}

/** 不動産のある人の、申告のデータの材料。 */
export function rentalCase(filing: 'blue' | 'white', o: Parameters<typeof rentalInput>[1] = {}): IncomeXtxInput {
  const statement: BkSoleStatementView = { ...bothStatements(rentalInput(filing, o)).made, ready: true, left: [] };
  return { ...caseOf(filing, false), statement, ...caseBooks(statement, answersOf(false)) };
}

/** 決算書から、申告書のもとになる額と計算の結果を作る（画面の処理と同じ関数を使う）。 */
function caseBooks(statement: BkSoleStatementView, answers: BkIncomeAnswers): Pick<IncomeXtxInput, 'books' | 'result'> {
  const books: BkIncomeBooks = { ...incomeBooks(statement), withheld: [], workers: [] };
  return { books, result: calcIncomeTax({ law: incomeTaxRules(2026)!, answers, business: books, withheld: 0, losses: [], blue: statement.filing === 'blue' }) };
}

const WORKERS = (many: boolean) => range(many ? 5 : 1, (i) => ({ name: `架空 花子${i}`, relation: i === 1 ? '妻' : '子' }));
const person = (o: Partial<BkIncomeRelative>): BkIncomeRelative => ({ name: '架空 次郎', relation: '子', birthDate: '2010-04-01', pay: 0, pension: 0, other: 0, disability: 'none', cohabiting: true, address: '', ...o });

/** 答え。`many` は、どの明細も様式の行より多い例。 */
export function answersOf(many: boolean): BkIncomeAnswers {
  const base: BkIncomeAnswers = { ...structuredClone(DEFAULT_INCOME_ANSWERS), birthDate: '1980-05-10', job: '小売業', shop: '架空商店 & 仲間', social: [{ label: '国民年金', amount: 210_000 }], checked: true };
  if (!many) return base;
  return {
    ...base, birthDate: '1955-01-01', disability: 'general', prepaid: 100_000, openedOn: '2026-02-01', closedOn: '2026-11-30', otherOffice: true, resident: 'salary',
    spouse: person({ name: '架空 春子', relation: '配偶者', birthDate: '1926-12-20', disability: 'special', cohabiting: false, address: '大阪府架空市 9-9' }),
    relatives: [person({ relation: '母', birthDate: '1911-03-03', disability: 'special' }), person({ birthDate: '2005-09-01', pay: 1_900_000 }), person({ birthDate: '2020-11-02' }), person({ birthDate: '2008-01-01', cohabiting: false, address: '京都府架空市 1' }), person({ birthDate: '2004-01-03' }), person({ name: '架空 高給', birthDate: '1999-01-01', pay: 5_000_000 })],
    slips: [{ kind: 'salary', payer: '架空商会', address: '東京都架空区 5', pay: 2_000_000, tax: 30_000, social: 150_000, life: 0, earthquake: 0, housing: 0, housingOn: null }, { kind: 'pension', payer: '架空年金機構', address: '東京都架空区 6', pay: 2_000_000, tax: 20_000, social: 0, life: 0, earthquake: 0, housing: 0, housingOn: null }],
    payers: range(4, (i) => ({ party: `架空出版${i}`, address: `東京都架空区 ${i}`, withheld: null })), workers: WORKERS(true).map((w) => ({ name: w.name, birthDate: '1990-01-01', months: 12, amount: 240_000 })),
    social: range(8, (i) => ({ label: `国民健康保険の納付${i}`, amount: 10_000 * i })), small: [{ kind: 'mutual', amount: 120_000 }, { kind: 'ideco', amount: 240_000 }, { kind: 'disabled', amount: 9_300 }],
    life: [...range(7, (i) => ({ kind: 'newGeneral' as const, company: `架空生命${i}`, amount: 30_000 })), { kind: 'care', company: '架空生命', amount: 50_000 }, { kind: 'oldGeneral', company: '架空生命', amount: 60_000 }, { kind: 'newPension', company: '架空年金', amount: 70_000 }, { kind: 'oldPension', company: '架空年金', amount: 80_000 }],
    earthquake: [...range(5, (i) => ({ kind: 'quake' as const, company: `架空損保${i}`, amount: 5_000 })), { kind: 'oldLong', company: '架空損保', amount: 9_000 }],
    medical: { kind: 'medical', notice: { listed: 90_000, paid: 80_000, covered: 5_000 }, bills: range(45, (i) => ({ person: '架空 太一', payee: `架空医院${i}`, kind: (['care', 'drug', 'nursing', 'other'] as const)[i % 4]!, item: '', paid: 10_000, covered: i === 40 ? 3_000 : 0 })), effort: null, effortBy: '' },
    gifts: range(5, (i) => ({ to: `架空市${i}`, kind: (['furusato', 'relief', 'prefecture', 'city', 'both'] as const)[i - 1]!, amount: 10_000, on: `2026-0${i}-15`, address: `架空県架空市 ${i}`, credit: null })),
  };
}

/** 家と土地のローンで、2023 年に店つきの家に住み始めた人。1 本は証明書のいる形、もう 1 本は銀行が直接知らせる形。 */
export const HOUSING: BkIncomeHousing = {
  movedIn: '2023-04-10', type: 'energy', deal: 'new', tax: null, contractedOn: null, young: false, delayed: false, owners: [{ name: '架空 春子', kana: 'カクウ ハルコ' }],
  house: { ...BK_HOUSING_PART, price: 24_000_000, subsidy: 600_000, area: 120.5, living: 90.38, share: [3, 4] }, land: { ...BK_HOUSING_PART, price: 20_000_000, gift: 1_000_000, area: 150, living: 112.5, share: [3, 4] },
  loans: [
    { scope: 'both', lender: '架空銀行 本店', address: '東京都架空区 9', original: 25_000_000, borrowedOn: '2023-04-05', from: '2023-05', to: '2058-04', balance: 21_500_000, certifiedOn: '2026-11-01', refinanced: null, direct: false },
    { scope: 'house', lender: '架空信用金庫', address: '', original: 3_000_000, borrowedOn: '2023-04-05', from: '2023-05', to: '2043-04', balance: 2_400_000, certifiedOn: null, refinanced: null, direct: true },
  ],
};
/** 税額から引く方も選べる寄附と、そうでない寄附。政党は、様式の 3 行に収まらない 4 件。 */
export const GIFTS: BkIncomeAnswers['gifts'] = [
  { to: '架空市', kind: 'furusato', amount: 30_000, on: '2026-05-01', address: '架空県架空市 1', credit: null }, ...range(4, (i) => ({ to: `架空党 第 ${i} 支部`, kind: 'other' as const, amount: 20_000, on: `2026-0${i}-20`, address: '東京都架空区 20', credit: 'party' as const })),
  { to: '認定 NPO 法人 架空の森', kind: 'prefecture', amount: 50_000, on: '2026-06-01', address: '東京都架空区 21', credit: 'npo' }, { to: '公益財団法人 架空', kind: 'other', amount: 40_000, on: null, address: '東京都架空区 22', credit: 'public' },
];
/** 前の 3 年から繰り越した赤字。 */
export const LOSSES: BkIncomeLoss[] = [{ year: 2023, amount: 500_000 }, { year: 2024, amount: 300_000 }, { year: 2025, amount: 200_000 }];

/** データの材料 1 つ。`income` を渡すと、事業の所得をその額（赤字はマイナス）に置き換える。 */
export function caseOf(filing: 'blue' | 'white', many: boolean, change: Partial<BkIncomeAnswers> = {}, income?: number): IncomeXtxInput {
  const statement = statementOf(filing, many);
  const answers = { ...answersOf(many), ...change };
  const field = (x: string) => statement.pages[0]!.fields.find((f) => f.no === x)?.amount ?? 0;
  const books: BkIncomeBooks = {
    filing, sales: field(filing === 'blue' ? '①' : '④'), income: income ?? statement.income, family: field(filing === 'blue' ? '㊳' : '⑳'), blueDeduction: income === undefined ? statement.deduction.amount : 0,
    withheld: answers.payers.map((p) => ({ party: p.party, received: 89_790, withheld: 10_210 })), workers: many || filing === 'white' ? WORKERS(many) : [],
  };
  const result = calcIncomeTax({ law: incomeTaxRules(2026)!, answers, business: books, withheld: payersOf(answers, books).reduce((n, p) => n + p.tax, 0), losses: answers.losses, blue: filing === 'blue' });
  const parties = new Map([['架空商事1', { address: '東京都架空区 77', number: 'T9999999999999' }], ['架空不動産1', { address: '東京都架空区 88' }]]);
  return { year: 2026, today: '2027-02-20', filer: FILER, officeName: '麹町', place: '東京都架空区 店の町 4', answers, books, result, statement, parties };
}
