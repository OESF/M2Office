/**
 * @file 所得税の確定申告書の、第一表と第二表の組み立て（仕様書 第61.11節）。計算した欄の値と答えから、画面・控えの PDF・CSV に出す表を作る。
 *
 * 欄の番号と名前は、令和 8 年分の様式に合わせる。マイナンバーの欄は作らない（ADR-0204）。
 */

import {
  BK_HOUSING_DEALS, BK_HOUSING_SCOPES, BK_HOUSING_TYPES, BK_INCOME_BILLS, BK_INCOME_CREDITS, BK_INCOME_EFFORTS, BK_INCOME_GIFTS, BK_INCOME_LIFE, BK_INCOME_QUAKE, BK_INCOME_SMALL, BK_INCOME_WIDOW, bkMedicalTotals, bkPolicyTotals,
  type BkIncomeAnswers, type BkIncomeBooks, type BkIncomeCredit, type BkFiler, type BkIncomeRelative, type BkReturnRow, type BkReturnSheet,
} from '@m2office/shared';
import { csvText } from '../../files/sheet.js';
import { ageAtLeast } from '../../hr/personal-deductions.js';
import { housingClause } from '../law/housing-loan.js';
import type { IncomeBoxes, IncomeTaxResult } from './income-tax.js';

/** 欄の番号を、様式と同じ書き方にする（50 までは丸囲み、51 からはかっこ、収入は丸囲みのカナ）。 */
export function incomeBoxNo(no: string): string {
  const n = Number(no);
  if (!Number.isInteger(n)) { const k = 'アイウエオカキクケコサ'.indexOf(no); return k < 0 ? no : String.fromCodePoint(0x32d0 + k); }
  return n > 50 ? `(${n})` : String.fromCodePoint(n <= 20 ? 0x245f + n : n <= 35 ? 0x3250 + n - 20 : 0x32b0 + n - 35);
}

/** 第一表の欄の並びと名前。 */
const FIRST: { title: string; boxes: [string, string][] }[] = [
  { title: '収入金額等', boxes: [['ア', '事業（営業等）'], ['ウ', '不動産'], ['エ', '配当'], ['オ', '給与'], ['カ', '雑（公的年金等）'], ['サ', '一時']] },
  { title: '所得金額等', boxes: [['1', '事業（営業等）'], ['3', '不動産'], ['5', '配当'], ['6', '給与'], ['7', '雑（公的年金等）'], ['10', '雑の計（⑦から⑨まで）'], ['11', '総合譲渡・一時'], ['12', '合計']] },
  {
    title: '所得から差し引かれる金額', boxes: [
      ['13', '社会保険料控除'], ['14', '小規模企業共済等掛金控除'], ['15', '生命保険料控除'], ['16', '地震保険料控除'], ['17', '寡婦、ひとり親控除'], ['19', '勤労学生、障害者控除'], ['21', '配偶者（特別）控除'], ['23', '扶養控除'], ['24', '特定親族特別控除'], ['25', '基礎控除'],
      ['26', '⑬から㉕までの計'], ['27', '雑損控除'], ['28', '医療費控除'], ['29', '寄附金控除'], ['30', '合計'],
    ],
  },
  {
    title: '税金の計算', boxes: [
      ['31', '課税される所得金額'], ['32', '㉛に対する税額'], ['35', '（特定増改築等）住宅借入金等特別控除'], ['36', '政党等寄附金等特別控除'], ['42', '差引所得税額'], ['44', '再差引所得税額（基準所得税額）'], ['45', '復興特別所得税額'], ['46', '所得税及び復興特別所得税の額'], ['49', '源泉徴収税額'], ['50', '申告納税額'], ['51', '予定納税額'], ['52', '第 3 期分の税額（納める税金）'], ['53', '第 3 期分の税額（還付される税金）'],
    ],
  },
  { title: 'その他', boxes: [['56', '公的年金等以外の合計所得金額'], ['57', '配偶者の合計所得金額'], ['58', '専従者給与（控除）額の合計額'], ['59', '青色申告特別控除額'], ['60', '雑所得・一時所得等の源泉徴収税額の合計額'], ['62', '本年分で差し引く繰越損失額']] },
];
/** 第四表（赤字の年と、繰り越した赤字で所得が残らない年だけ）の欄の名前。 */
const FOURTH: [string, string][] = [['67', '経常所得'], ['81', '損失額又は所得金額の合計額'], ['82', '青色申告者の損失の金額'], ['93', '医療費控除と寄附金控除の計算で使用する所得金額の合計額']];
/** 0 でも出す欄。ほかは、額があるときだけ出す。 */
const ALWAYS = new Set(['ア', '1', '12', '13', '25', '26', '30', '31', '32', '42', '44', '45', '46', '49', '50']);

const day = (d: string | null) => (d ? `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日` : '');
const row = (label: string, cells: (string | number | null)[]): BkReturnRow => ({ no: '', label, a: null, b: null, c: null, how: '', cells });
const table = (id: string, title: string, cols: string[], rows: BkReturnRow[]): BkReturnSheet[] => (rows.length > 0 ? [{ id, title, split: false, cols, rows }] : []);

/** 第一表の上の欄と、税金が戻るときの受け取り先。書くことのある欄だけを出す。 */
export function headSheet(a: BkIncomeAnswers, f: BkFiler, refund: boolean): BkReturnSheet {
  const r = refund ? f.refund : null;
  const pairs: [string, string][] = [
    ['納税地', [f.postalCode, f.address].filter(Boolean).join(' ')], ['氏名', f.name], ['フリガナ', f.nameKana], ['生年月日', day(a.birthDate)], ['職業', a.job], ['屋号・雅号', a.shop], ['電話番号', f.phone],
    ['還付される税金の受取場所', !r ? '' : r.kind === 'post' ? `ゆうちょ銀行 記号 ${r.symbol} 番号 ${r.number}` : `${r.bank} ${r.branch} ${r.deposit === 1 ? '普通' : '当座'} ${r.number}`],
  ];
  return { id: '1-head', title: '第一表　住所・氏名など', split: false, cols: ['書くこと'], rows: pairs.filter(([, x]) => x).map(([k, x]) => row(k, [x])) };
}

/** 第一表。 */
export function firstSheet(r: IncomeTaxResult): BkReturnSheet[] {
  const b: IncomeBoxes = r.boxes;
  return FIRST.flatMap((g, n) => {
    const rows = g.boxes.filter(([no]) => b[no] !== undefined && (b[no] !== 0 || ALWAYS.has(no))).map(([no, label]): BkReturnRow => ({ no: incomeBoxNo(no), label, a: null, b: null, c: b[no]!, how: r.how[no] ?? '' }));
    return rows.length > 0 ? [{ id: `1-${n}`, title: `第一表　${g.title}`, split: false, rows }] : [];
  });
}

/** 第四表と、繰り越した赤字の計算。 */
export function lossSheets(r: IncomeTaxResult, year: number): BkReturnSheet[] {
  const b = r.boxes;
  const { sheet } = r.loss;
  const at = (k: string) => [3, 2, 1, 0].map((ago) => b[`${k}${ago}`] ?? null);
  const lines = ([['前年分までに引ききれなかった損失額', 'loss'], ['本年分で差し引く損失額', 'used'], ['翌年分以後に繰り越して差し引かれる損失額', 'next']] as [string, string][]).map(([label, k]) => row(label, at(k))).filter((x) => x.cells!.some((c) => c !== null));
  const totals = FOURTH.filter(([no]) => b[no] !== undefined).map(([no, label]): BkReturnRow => ({ no: incomeBoxNo(no), label, a: null, b: null, c: b[no]!, how: r.how[no] ?? '' }));
  return [
    ...(sheet ? [{ id: '4-total', title: '第四表　損失額の計算', split: false, rows: totals }] : []),
    ...table('4-years', sheet ? '第四表　繰越損失を差し引く計算' : '繰り越した赤字の計算', [3, 2, 1, 0].map((ago) => `${year - ago} 年の赤字`), lines),
  ];
}

/** 第二表の「特例適用条文等」に書くこと。住宅ローン控除の住み始めた日と、税額から引く寄附の条文。 */
export function clauseText(a: BkIncomeAnswers, r: IncomeTaxResult): string {
  if (!r.boxes['35'] && !r.boxes['36']) return '';
  const on = a.slips.filter((s) => s.housing > 0 && s.housingOn).map((s) => housingClause({ movedIn: s.housingOn! }));
  const home = !r.boxes['35'] ? [] : r.housing && a.housing ? [housingClause(a.housing)] : on;
  const laws: [BkIncomeCredit, string][] = [['party', '措法41の18'], ['npo', '措法41の18の2'], ['public', '措法41の18の3']];
  return [...home, ...laws.filter(([k]) => r.credits[k] && r.credits[k].amount > 0).map(([, x]) => x)].join('、').slice(0, 100);
}

/** 第二表の「寄附金控除」に書く寄附（税額から引くものは、ここに書かない）。 */
export const deductedList = (a: BkIncomeAnswers, r: IncomeTaxResult): BkIncomeAnswers['gifts'] => (r.loss.sheet ? [] : a.gifts.filter((g) => !g.credit || r.ways[g.credit] === 'deduct'));

/** 源泉所得税を引いた相手の、額と所在地（支払調書の額があれば、それを使う）。 */
export function payersOf(a: BkIncomeAnswers, books: BkIncomeBooks): { party: string; address: string; pay: number; tax: number }[] {
  return books.withheld.map((w) => {
    const p = a.payers.find((x) => x.party === w.party);
    return { party: w.party, address: p?.address ?? '', pay: w.received + w.withheld, tax: p?.withheld ?? w.withheld };
  });
}

/** 家族の従業員の、申告書に書くこと。1 人だけなら、帳簿の額を使う。 */
export function workersOf(a: BkIncomeAnswers, books: BkIncomeBooks): { name: string; relation: string; birthDate: string | null; months: number; amount: number | null }[] {
  if (books.family === 0) return [];
  return books.workers.map((w) => {
    const x = a.workers.find((k) => k.name === w.name);
    return { ...w, birthDate: x?.birthDate ?? null, months: x?.months ?? 0, amount: books.workers.length === 1 ? books.family : x?.amount ?? null };
  });
}

/** 第二表。書くことのある欄だけを出す。 */
export function secondSheet(a: BkIncomeAnswers, books: BkIncomeBooks, r: IncomeTaxResult, year: number): BkReturnSheet[] {
  const [L, Q] = [bkPolicyTotals(BK_INCOME_LIFE, a.life), bkPolicyTotals(BK_INCOME_QUAKE, a.earthquake)];
  const slip = (k: 'social' | 'life' | 'earthquake') => a.slips.reduce((n, s) => n + s[k], 0);
  const marks = (p: BkIncomeRelative, spouse: boolean) => [
    p.disability === 'special' ? `特障${p.cohabiting ? '（同居）' : ''}` : p.disability === 'general' ? '障' : '',
    !spouse && p.birthDate && !ageAtLeast(p.birthDate, year, 16) ? '住民税 16' : '', p.cohabiting ? '' : '別居',
  ].filter(Boolean).join('・');
  const income: BkReturnRow[] = [
    ...payersOf(a, books).map((p) => row(books.property?.only ? '不動産' : '事業（営業等）', [p.party, p.address, p.pay, p.tax])),
    ...a.slips.map((s) => row(s.kind === 'salary' ? '給与' : '雑（公的年金等）', [s.payer, s.address, s.pay, s.tax])),
  ];
  const paid = (l: { label: string; amount: number | null }[], from: number) => [...(from > 0 ? [row('源泉徴収分', [from, 0])] : []), ...l.map((x) => row(x.label, [x.amount, x.amount]))];
  const kinds: [string, number][] = [['新生命保険料', L.newGeneral], ['旧生命保険料', L.oldGeneral], ['介護医療保険料', L.care], ['新個人年金保険料', L.newPension], ['旧個人年金保険料', L.oldPension]];
  const life = kinds.filter(([, n]) => n > 0).map(([k, n]) => row(k, [n]));
  const quake = ([['地震保険料', Q.quake], ['旧長期損害保険料', Q.oldLong]] as [string, number][]).filter(([, n]) => n > 0).map(([k, n]) => row(k, [n]));
  const only = (n: number) => (n > 0 ? [row('源泉徴収分のみ', [null])] : []);
  const self = [
    a.widow === 'widow' && r.boxes['17']! > 0 ? `寡婦${a.widowBy ? `（${BK_INCOME_WIDOW[a.widowBy]}）` : ''}` : a.widow === 'single-parent' && r.boxes['17']! > 0 ? 'ひとり親' : '', a.student && r.boxes['19']! > 0 ? '勤労学生' : '',
    a.disability === 'special' ? '特別障害者' : a.disability === 'general' ? '障害者' : '',
  ].filter(Boolean);
  const people: BkReturnRow[] = [
    ...(a.spouse ? [row(a.spouse.name, ['配偶者', day(a.spouse.birthDate), marks(a.spouse, true)])] : []),
    ...a.relatives.map((p) => row(p.name, [p.relation, day(p.birthDate), marks(p, false)])),
  ];
  const gift = (...k: string[]) => a.gifts.filter((g) => k.includes(g.kind)).reduce((n, g) => n + g.amount, 0);
  const local: BkReturnRow[] = [
    ...(a.slips.some((s) => s.kind === 'salary') || r.boxes['7'] !== undefined ? [row('給与・公的年金等のほかの所得に係る住民税の徴収方法', [a.resident === 'salary' ? '特別徴収（給与から引く）' : '自分で納付'])] : []),
    ...([[BK_INCOME_GIFTS.furusato, gift('furusato')], ['共同募金、日赤その他の寄附', gift('relief')], ['都道府県の条例で指定した寄附', gift('prefecture', 'both')], ['市区町村の条例で指定した寄附', gift('city', 'both')]] as [string, number][]).filter(([, n]) => n > 0).map(([k, n]) => row(k, [n])),
    ...[a.spouse, ...a.relatives].flatMap((p) => (p && !p.cohabiting ? [row(`別居の配偶者・親族: ${p.name}`, [p.address])] : [])),
    ...(books.property?.special ? [row('損益通算の特例適用前の不動産所得', [books.property.special])] : []), ...(books.property?.deduction ? [row('不動産所得から差し引いた青色申告特別控除額', [books.property.deduction])] : []),
    ...(a.openedOn ? [row('この年に開業した日', [day(a.openedOn)])] : []), ...(a.closedOn ? [row('この年に廃業した日', [day(a.closedOn)])] : []),
    ...(a.otherOffice ? [row('他の都道府県の事務所等', ['ある'])] : []),
  ];
  return [
    ...table('2-income', '第二表　所得の内訳', ['支払者', '所在地か法人番号', '収入金額', '源泉徴収税額'], income),
    ...table('2-social', '第二表　⑬ 社会保険料控除', ['支払保険料等の計', 'うち年末調整等以外'], paid(a.social, slip('social'))),
    ...table('2-small', '第二表　⑭ 小規模企業共済等掛金控除', ['支払保険料等の計', 'うち年末調整等以外'], paid(a.small.map((x) => ({ label: BK_INCOME_SMALL[x.kind], amount: x.amount })), 0)),
    ...table('2-life', '第二表　⑮ 生命保険料控除', ['支払保険料等の計'], life.length > 0 ? life : only(slip('life'))),
    ...table('2-quake', '第二表　⑯ 地震保険料控除', ['支払保険料等の計'], quake.length > 0 ? quake : only(slip('earthquake'))),
    ...table('2-self', '第二表　本人に関する事項', ['当てはまるもの'], self.length > 0 ? [row('⑰から⑳まで', [self.join('・')])] : []),
    ...table('2-people', '第二表　配偶者や親族に関する事項', ['続柄', '生年月日', '当てはまるもの'], people),
    ...table('2-workers', '第二表　事業専従者に関する事項', ['続柄', '生年月日', '従事した月数', '給与（控除）額'], workersOf(a, books).map((w) => row(w.name, [w.relation, day(w.birthDate), w.months > 0 ? `${w.months} か月` : '', w.amount]))),
    ...table('2-gifts', '第二表　㉙ 寄附金控除', ['寄附した日', '所在地', '寄附金'], deductedList(a, r).map((g) => row(g.to, [day(g.on), g.address, g.amount]))),
    ...table('2-clause', '第二表　特例適用条文等', ['書くこと'], clauseText(a, r) ? [row('特例適用条文等', [clauseText(a, r)])] : []),
    ...table('2-local', '第二表　住民税・事業税に関する事項', ['書くこと'], local),
  ];
}

/** 住宅借入金等特別控除額の計算明細書。 */
function housingSheets(a: BkIncomeAnswers, r: IncomeTaxResult): BkReturnSheet[] {
  const [h, x] = [a.housing, r.housing];
  if (!h || !x) return [];
  const share = (p: { share: [number, number] } | null) => (p ? (p.share[0] === p.share[1] ? '全部' : `${p.share[0]} / ${p.share[1]}`) : null);
  const two = (label: string, home: string | number | null, land: string | number | null) => row(label, [home, land]);
  return [
    ...table('3-house', '住宅借入金等特別控除額の計算明細書　家と土地', ['家', '土地'], [
      two('住み始めた日', day(h.movedIn), h.land ? day(h.movedIn) : null), two('種類と買い方', `${BK_HOUSING_TYPES[h.type!]}・${BK_HOUSING_DEALS[h.deal!]}`, null), ...(h.contractedOn ? [two('契約日', day(h.contractedOn), null)] : []),
      two('補助金を引く前の代金', h.house.price, h.land?.price ?? null), two('補助金', h.house.subsidy, h.land?.subsidy ?? null), two('総面積（平方メートル）', String(h.house.area), h.land ? String(h.land.area) : null), two('居住用の面積（平方メートル）', String(h.house.living), h.land ? String(h.land.living) : null),
      two('① 共有持分', share(h.house), share(h.land)), two('② 持分の代金', x.house.mine, x.land?.mine ?? null), two('③ 贈与の特例の額', x.house.gift, x.land?.gift ?? null), two('④ 持分に係る取得対価の額', x.house.own, x.land?.own ?? null),
    ]),
    ...table('3-loan', '住宅借入金等特別控除額の計算明細書　年末残高', ['⑤ 年末残高', '⑧ ④と⑦の少ない方', '⑨ 居住用割合', '⑩ 居住用の分'], [
      ...(['house', 'land', 'both'] as const).flatMap((k) => { const c = x.columns[k]; return c ? [row(BK_HOUSING_SCOPES[k], [c.balance, c.lower, c.living === null ? '家と土地で別' : `${c.living.toFixed(1)}%`, c.amount])] : []; }),
      row('⑪ 合計', [null, null, null, x.balance]), row(`⑫ 控除額（番号 ${x.row.no}。限度 ${x.row.limit.toLocaleString('ja-JP')} 円 × ${x.row.perMille / 10}%）`, [null, null, null, x.amount]),
    ]),
  ];
}

/** 税額から引く寄附の、計算明細書。 */
function creditSheets(a: BkIncomeAnswers, r: IncomeTaxResult): BkReturnSheet[] {
  const title: Record<BkIncomeCredit, string> = { party: '政党等寄附金特別控除額の計算明細書', npo: '認定NPO法人等寄附金特別控除額の計算明細書', public: '公益社団法人等寄附金特別控除額の計算明細書' };
  return (Object.keys(BK_INCOME_CREDITS) as BkIncomeCredit[]).flatMap((k) => {
    const c = r.credits[k];
    if (!c) return [];
    const steps: [string, number][] = [
      ['① 寄附金の額', c.own], ['② ①のほかの寄附金の額', c.other], ['⑤ 所得金額の合計額 × 40%', c.limit], ['⑦ ①と、⑤−②の少ない方', c.usable], ['⑧ 2 千円 − ②', c.floor], ['⑨（⑦−⑧）× 率', c.before], ['⑪ 所得税の額 × 25%', c.quarter],
      ...(k === 'npo' && c.rest !== c.quarter ? [['⑫ ⑪ − 公益社団法人等の控除額', c.rest] as [string, number]] : []), [k === 'npo' ? '⑬ 控除額' : '⑫ 控除額', c.amount],
    ];
    return table(`3-credit-${k}`, title[k], ['額'], [...a.gifts.filter((g) => g.credit === k).map((g) => row(`${g.to}（${day(g.on)}）`, [g.amount])), ...steps.map(([x, n]) => row(x, [n]))]);
  });
}

/** 明細書に書くこと（第四表・住宅ローン・税額から引く寄附・保険料・医療費）。e-Tax に読み込むデータの、明細書と同じ中身。 */
export function detailSheets(a: BkIncomeAnswers, r: IncomeTaxResult, year: number): BkReturnSheet[] {
  const m = a.medical;
  const sum = bkMedicalTotals(m);
  const total = row('合計', m.kind === 'self' ? ['', sum.paid, sum.covered] : ['', '', sum.paid, sum.covered]);
  const notice = m.notice.paid > 0 ? [row('医療費のお知らせ', ['', `書いてある額 ${m.notice.listed.toLocaleString('ja-JP')} 円`, m.notice.paid, m.notice.covered])] : [];
  return [
    ...lossSheets(r, year), ...housingSheets(a, r), ...creditSheets(a, r),
    ...table('3-policies', '保険料の内訳', ['保険の種類', '払った額'], [...a.life.map((p) => row(p.company, [`生命保険　${BK_INCOME_LIFE[p.kind]}`, p.amount])), ...a.earthquake.map((p) => row(p.company, [BK_INCOME_QUAKE[p.kind], p.amount]))]),
    ...(m.kind === 'medical' && sum.paid > 0 ? table('3-medical', '医療費控除の明細書', ['病院・薬局など', '区分', '払った額', '戻った額'], [...notice, ...m.bills.map((b) => row(b.person, [b.payee, BK_INCOME_BILLS[b.kind], b.paid, b.covered])), total]) : []),
    ...(m.kind === 'self' && sum.paid > 0 ? [
      ...table('3-effort', 'セルフメディケーション税制の明細書　取組', ['書類を出したところ'], m.effort ? [row(BK_INCOME_EFFORTS[m.effort], [m.effortBy])] : []),
      ...table('3-medical', 'セルフメディケーション税制の明細書　医薬品', ['医薬品', '払った額', '戻った額'], [...m.bills.map((b) => row(b.payee, [b.item, b.paid, b.covered])), total]),
    ] : []),
  ];
}

/** 欄の値と第二表を、CSV にする（作成コーナーに写すときに横に置く）。 */
export function incomeCsv(title: string, sheets: BkReturnSheet[]): string {
  const cell = (x: string | number | null | undefined) => { const t = typeof x === 'string' ? csvText(x) : x === null || x === undefined ? '' : String(x); return /[",\n]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t; };
  const lines = [[title], ...sheets.flatMap((s) => [[], [s.title], ['欄', '項目', ...(s.cols ?? ['額'])], ...s.rows.map((r) => [r.no, r.label, ...(r.cells ?? [r.c])])])];
  return `\uFEFF${lines.map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`;
}
