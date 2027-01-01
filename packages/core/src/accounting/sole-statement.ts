/**
 * @file 個人事業の決算書（仕様書 第61.10節）。年の帳簿から、青色申告決算書（一般用）か収支内訳書（一般用）の欄の値を作る。
 *
 * 欄の番号と名前は、国税庁の様式（令和 5 年分以降用）に合わせる。青色申告決算書は様式 ID NTA0K0A21001〜4、
 * 収支内訳書は NTA0K0A11001〜2。書き方は「令和 8 年分 青色申告決算書の書き方」による。
 *
 * ここは計算だけで、読み書きと権限は `sole.ts` が受け持つ。**額はここだけが作り、推論に計算させない。**
 * 決算書の所得（青色は ㊸、白色は ⑲）は、帳簿の 1 年の損益と同じになる。違えば注意に書く。
 */

import {
  BK_DEP_LABELS, BK_WHITE_FAMILY_DEDUCTION, bkIsBalance,
  type BkAccount, type BkAsset, type BkAssetYear, type BkEntry, type BkFamilyDeclared, type BkFiling, type BkShare, type BkSoleAnswers, type BkSoleField, type BkSolePage, type BkSoleRow, type BkSoleStatementView, type BkSoleTable, type BkTrial,
} from '@m2office/shared';
import type { MonthTotal } from './calc.js';
import { businessPart } from './closing.js';
import { DEPRECIATION_RATES } from './law/depreciation-rates.js';
import { shareFor } from './shares.js';

/** 決算書を作るもと。 */
export interface SoleStatementInput {
  year: number;
  /** 帳簿のある始めの月と終わりの月（`YYYY-MM`）。年の途中で始めたら、始めの月 */
  from: string;
  to: string;
  filing: BkFiling;
  answers: BkSoleAnswers;
  accounts: BkAccount[];
  /** 年の試算表（決算の仕訳を含む） */
  trial: BkTrial;
  /** 月ごとの動き（月別の売上と仕入れに使う） */
  totals: MonthTotal[];
  /** 年の仕訳（取り消したものを除く） */
  entries: BkEntry[];
  assets: (BkAsset & { year: BkAssetYear })[];
  shares: BkShare[];
  family: BkFamilyDeclared[];
  /** 預金の科目（口座の明細をつないだ科目） */
  banks: ReadonlySet<string>;
  /**
   * 不動産もある人の、不動産の分（第61.22.5節）。控除の枠を分け合い、貸借対照表は両方を合わせて書く。
   * `before` は控除前の所得、`excluded` は経費にならず事業主貸に移した額
   */
  property?: { before: number; excluded: number } | null;
}

/** 欄に割り当てる科目（標準の科目の ID と、会社の名前の科目を見分ける言葉）。 */
export interface Slot { no: string; label: string; ids: string[]; name?: RegExp }

/** 青色申告決算書 1 ページの経費 ⑧〜㉔（㉕〜㉚ は空いた欄、㉛ は雑費）。 */
const BLUE_COSTS: Slot[] = [
  { no: '⑧', label: '租税公課', ids: ['taxes'], name: /租税|公課/ },
  { no: '⑨', label: '荷造運賃', ids: ['shipping'], name: /荷造|運賃|発送|送料/ },
  { no: '⑩', label: '水道光熱費', ids: ['utilities'], name: /水道|光熱|電気|ガス/ },
  { no: '⑪', label: '旅費交通費', ids: ['travel'], name: /旅費|交通/ },
  { no: '⑫', label: '通信費', ids: ['communication'], name: /通信|電話/ },
  { no: '⑬', label: '広告宣伝費', ids: ['advertising'], name: /広告|宣伝/ },
  { no: '⑭', label: '接待交際費', ids: ['entertainment'], name: /交際|接待/ },
  { no: '⑮', label: '損害保険料', ids: ['insurance'], name: /保険/ },
  { no: '⑯', label: '修繕費', ids: ['repair'], name: /修繕|修理/ },
  { no: '⑰', label: '消耗品費', ids: ['supplies'], name: /消耗/ },
  { no: '⑱', label: '減価償却費', ids: ['depreciation'], name: /減価償却/ },
  { no: '⑲', label: '福利厚生費', ids: ['benefits', 'welfare'], name: /福利/ },
  { no: '⑳', label: '給料賃金', ids: ['salary', 'bonus'], name: /給料|賃金|給与|賞与|手当/ },
  { no: '㉑', label: '外注工賃', ids: ['outsourcing'], name: /外注/ },
  { no: '㉒', label: '利子割引料', ids: ['interest-expense'], name: /利子|利息|割引料/ },
  { no: '㉓', label: '地代家賃', ids: ['rent'], name: /地代|家賃|賃借/ },
  { no: '㉔', label: '貸倒金', ids: ['bad-debt'], name: /貸倒/ },
];
const BLUE_FREE = ['㉕', '㉖', '㉗', '㉘', '㉙', '㉚'];

/** 収支内訳書の経費。⑪〜⑯ と、その他の経費 ㋑〜㋸（㋾〜㋟ は空いた欄、㋹ は雑費）。 */
const WHITE_MAIN: Slot[] = [
  { no: '⑪', label: '給料賃金', ids: ['salary', 'bonus', 'family-salary'], name: /給料|賃金|給与|賞与|手当/ },
  { no: '⑫', label: '外注工賃', ids: ['outsourcing'], name: /外注/ },
  { no: '⑬', label: '減価償却費', ids: ['depreciation'], name: /減価償却/ },
  { no: '⑭', label: '貸倒金', ids: ['bad-debt'], name: /貸倒/ },
  { no: '⑮', label: '地代家賃', ids: ['rent'], name: /地代|家賃|賃借/ },
  { no: '⑯', label: '利子割引料', ids: ['interest-expense'], name: /利子|利息|割引料/ },
];
const WHITE_OTHER: Slot[] = [
  { no: '㋑', label: '租税公課', ids: ['taxes'], name: /租税|公課/ },
  { no: '㋺', label: '荷造運賃', ids: ['shipping'], name: /荷造|運賃|発送|送料/ },
  { no: '㋩', label: '水道光熱費', ids: ['utilities'], name: /水道|光熱|電気|ガス/ },
  { no: '㋥', label: '旅費交通費', ids: ['travel'], name: /旅費|交通/ },
  { no: '㋭', label: '通信費', ids: ['communication'], name: /通信|電話/ },
  { no: '㋬', label: '広告宣伝費', ids: ['advertising'], name: /広告|宣伝/ },
  { no: '㋣', label: '接待交際費', ids: ['entertainment'], name: /交際|接待/ },
  { no: '㋠', label: '損害保険料', ids: ['insurance'], name: /保険/ },
  { no: '㋷', label: '修繕費', ids: ['repair'], name: /修繕|修理/ },
  { no: '㋦', label: '消耗品費', ids: ['supplies'], name: /消耗/ },
  { no: '㋸', label: '福利厚生費', ids: ['benefits', 'welfare'], name: /福利/ },
];
const WHITE_FREE = ['㋾', '㋻', '㋕', '㋵', '㋟'];

/** 貸借対照表の決まった行（4 ページ）。預金は名前で分ける。 */
export const BS_ASSETS: Slot[] = [
  { no: 'G01', label: '現金', ids: ['cash'], name: /^現金/ },
  { no: 'G02', label: '当座預金', ids: [], name: /当座/ },
  { no: 'G03', label: '定期預金', ids: [], name: /定期/ },
  { no: 'G04', label: 'その他の預金', ids: [], name: /預金|貯金|口座|銀行/ },
  { no: 'G05', label: '受取手形', ids: [], name: /受取手形/ },
  { no: 'G06', label: '売掛金', ids: ['receivable'], name: /売掛/ },
  { no: 'G07', label: '有価証券', ids: [], name: /有価証券/ },
  { no: 'G08', label: '棚卸資産', ids: ['inventory'], name: /棚卸|商品|製品|在庫/ },
  { no: 'G09', label: '前払金', ids: ['advance-paid'], name: /前払金/ },
  { no: 'G10', label: '貸付金', ids: ['loan-receivable'], name: /貸付/ },
  { no: 'G11', label: '建物', ids: ['building'], name: /^建物$/ },
  { no: 'G12', label: '建物附属設備', ids: ['building-fixture'], name: /附属/ },
  { no: 'G13', label: '機械装置', ids: ['machinery'], name: /機械/ },
  { no: 'G14', label: '車両運搬具', ids: ['vehicle'], name: /車両/ },
  { no: 'G15', label: '工具器具備品', ids: ['equipment'], name: /工具|器具|備品/ },
  { no: 'G16', label: '土地', ids: ['land'], name: /土地/ },
];
const BS_ASSET_FREE = 7;
export const BS_LIABILITIES: Slot[] = [
  { no: 'G50', label: '支払手形', ids: [], name: /支払手形/ },
  { no: 'G51', label: '買掛金', ids: ['payable'], name: /買掛/ },
  { no: 'G52', label: '借入金', ids: ['short-loan', 'long-loan'], name: /借入/ },
  { no: 'G53', label: '未払金', ids: ['accrued'], name: /未払金/ },
  { no: 'G54', label: '前受金', ids: ['advance-received'], name: /前受/ },
  { no: 'G55', label: '預り金', ids: ['withheld'], name: /預り/ },
];
const BS_LIABILITY_FREE = 15;

/** 決算書に書く名前（青色）。 */
export const SOLE_FORMS = {
  blue: { title: '青色申告決算書（一般用）', ids: ['NTA0K0A210010110', 'NTA0K0A210020110', 'NTA0K0A210030110', 'NTA0K0A210040110'] },
  white: { title: '収支内訳書（一般用）', ids: ['NTA0K0A110010120', 'NTA0K0A110020120'] },
} as const;

/** 標準の科目の ID（会社が足した科目は、もとにした科目か自分の ID）。 */
export const kin = (a: BkAccount): string => a.kin ?? a.id;
/** 科目が、その役か。 */
export const roleOf = (a: BkAccount, r: string): boolean => a.role === r || kin(a) === r;
const ym = (d: string) => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月`;

/** 科目を欄に割り当てる。標準の科目は ID で、会社が足した科目は名前で。どの欄にも入らなければ `null`。 */
export function slotOf(a: BkAccount, slots: Slot[]): Slot | null {
  return slots.find((s) => s.ids.includes(kin(a))) ?? (DEFAULT_IDS.has(kin(a)) ? null : slots.find((s) => s.name?.test(a.name)) ?? null);
}
/** 標準の科目の ID（会社が足した科目と見分ける）。 */
const DEFAULT_IDS = new Set([
  'cash', 'receivable', 'inventory', 'advance-paid', 'prepaid', 'advance-for-others', 'suspense-paid', 'loan-receivable', 'other-receivable', 'tax-paid', 'land', 'building', 'building-fixture', 'structure', 'machinery', 'vehicle', 'equipment', 'software', 'deposit',
  'payable', 'short-loan', 'accrued', 'salary-payable', 'consumption-tax-payable', 'advance-received', 'withheld', 'suspense-received', 'tax-received', 'long-loan', 'owner-draw', 'owner-loan', 'owner-capital',
  'sales', 'opening-stock', 'purchase', 'outsourcing', 'closing-stock', 'salary', 'family-salary', 'bonus', 'welfare', 'benefits', 'travel', 'communication', 'shipping', 'entertainment', 'meeting', 'supplies', 'utilities', 'rent', 'lease',
  'advertising', 'fee', 'professional', 'insurance', 'repair', 'taxes', 'books', 'training', 'membership', 'donation', 'depreciation', 'bad-debt', 'misc', 'interest-income', 'misc-income', 'interest-expense', 'misc-loss',
  'rental-income', 'rental-key-money', 'rental-other', 'deposit-held',
  'asset-sale-gain', 'special-income', 'asset-sale-loss', 'asset-retire-loss', 'special-loss',
]);

/** 決算書の欄を 1 つ作る。 */
export const field = (no: string, label: string, amount: number, from: string[] = []): BkSoleField => ({ no, label, amount, from });

/**
 * 決算書の欄を作る。
 *
 * @returns 画面に出す決算書（帳簿を締め終えたかは、呼ぶ側が `ready` と `left` に入れる）
 */
export function soleStatement(i: SoleStatementInput): Omit<BkSoleStatementView, 'ready' | 'left' | 'business' | 'property'> {
  const byId = new Map(i.accounts.map((a) => [a.id, a]));
  const rows = i.trial.rows.filter((r) => byId.has(r.accountId));
  const pl = rows.filter((r) => !bkIsBalance(r.section));
  const amountOf = (id: string) => pl.find((r) => r.accountId === id)?.closing ?? 0;
  const notes: string[] = [];
  const used = new Set<string>();
  const take = (pred: (a: BkAccount) => boolean): { amount: number; from: string[] } => {
    const hit = pl.filter((r) => !used.has(r.accountId) && pred(byId.get(r.accountId)!));
    for (const r of hit) used.add(r.accountId);
    return { amount: hit.reduce((n, r) => n + r.closing, 0), from: hit.filter((r) => r.closing !== 0).map((r) => r.name) };
  };

  // ---- 売上と売上原価 ----
  const sales = take((a) => a.section === 'sales');
  const other = take((a) => a.section === 'other-income' || a.section === 'special-income');
  const openingStock = take((a) => kin(a) === 'opening-stock');
  const closingStock = take((a) => kin(a) === 'closing-stock');
  const isOutsourcing = (a: BkAccount) => slotOf(a, [{ no: '', label: '', ids: ['outsourcing'], name: /外注/ }]) !== null;
  const purchase = take((a) => a.section === 'cogs' && !isOutsourcing(a));
  const stockOut = -closingStock.amount;
  const warn = (ids: string[], text: string) => { if (ids.some((id) => i.accounts.some((a) => kin(a) === id && amountOf(a.id) !== 0))) notes.push(text); };
  warn(['interest-income'], '「受取利息」に額があります。預金の利子は事業の収入ではありません（源泉分離課税）。事業主借に直してください');
  warn(['asset-sale-gain', 'asset-sale-loss'], '固定資産を売った損益は、事業所得ではなく譲渡所得です。決算の仕訳で事業主貸・事業主借に移します。手で入れた分があれば直してください');
  warn(['donation'], '「寄附金」に額があります。個人事業の寄附は経費にならず、確定申告の寄附金控除にします。事業主貸に直してください');

  // ---- 経費 ----
  const familyPaid = take((a) => roleOf(a, 'family-salary'));
  const pages: BkSolePage[] = [];
  const blue = i.filing === 'blue';
  const mainSlots = blue ? BLUE_COSTS : WHITE_MAIN;
  if (!blue) for (const r of pl) if (roleOf(byId.get(r.accountId)!, 'family-salary')) used.delete(r.accountId);
  const costFields = (slots: Slot[]) => slots.map((s) => { const t = take((a) => (a.section === 'sga' || a.section === 'other-expense' || a.section === 'cogs' || a.section === 'special-loss') && slotOf(a, [s]) !== null); return field(s.no, s.label, t.amount, t.from); });
  const mainFields = costFields(mainSlots);
  const otherFields = blue ? [] : costFields(WHITE_OTHER);
  const miscOwn = take((a) => roleOf(a, 'misc') || (!DEFAULT_IDS.has(kin(a)) && /雑費/.test(a.name)));
  const rest = pl.filter((r) => !used.has(r.accountId) && ['sga', 'other-expense', 'cogs', 'special-loss', 'corporate-tax'].includes(r.section) && r.closing !== 0).sort((x, y) => y.closing - x.closing);
  for (const r of rest) used.add(r.accountId);
  const free = blue ? BLUE_FREE : WHITE_FREE;
  const freeFields = free.map((no, n) => { const r = rest[n]; return field(no, r?.name ?? '', r?.closing ?? 0, r ? [r.name] : []); });
  const folded = rest.slice(free.length);
  if (folded.length > 0) notes.push(`空いた欄が足りないので、${folded.map((r) => `「${r.name}」`).join('')}を雑費に入れました`);
  const misc = field(blue ? '㉛' : '㋹', '雑費', miscOwn.amount + folded.reduce((n, r) => n + r.closing, 0), [...miscOwn.from, ...folded.map((r) => r.name)]);
  const leftover = pl.filter((r) => !used.has(r.accountId) && r.closing !== 0);
  if (leftover.length > 0) notes.push(`決算書のどの欄にも入らない科目があります（${leftover.map((r) => r.name).join('、')}）`);

  // ---- 1 ページ ----
  const income1 = sales.amount + other.amount;
  const cost = openingStock.amount + purchase.amount - stockOut;
  let income: number;
  let deduction: BkSoleStatementView['deduction'] = { amount: 0, max: 0, why: '' };
  let fromProperty = 0;
  let fields: BkSoleField[];
  const profit = i.trial.profit;
  if (blue) {
    const g7 = income1 - cost;
    const g32 = [...mainFields, ...freeFields, misc].reduce((n, f) => n + f.amount, 0);
    const g33 = g7 - g32;
    const g42 = familyPaid.amount;
    const g43 = g33 - g42;
    const share = blueDeductions(i.year, { business: g43, property: i.property?.before ?? null, scale: true }, i.answers);
    deduction = { amount: share.business, max: share.max, why: share.why };
    fromProperty = share.property;
    income = g43 - deduction.amount;
    fields = [
      field('①', '売上（収入）金額（雑収入を含む）', income1, [...sales.from, ...other.from]),
      field('②', '期首商品（製品）棚卸高', openingStock.amount, openingStock.from), field('③', '仕入金額（製品製造原価）', purchase.amount, purchase.from),
      field('④', '小計（②＋③）', openingStock.amount + purchase.amount), field('⑤', '期末商品（製品）棚卸高', stockOut, closingStock.from), field('⑥', '差引原価（④－⑤）', cost),
      field('⑦', '差引金額（①－⑥）', g7), ...mainFields, ...freeFields, misc, field('㉜', '計', g32), field('㉝', '差引金額（⑦－㉜）', g33),
      field('㉞', '貸倒引当金（繰戻額等）', 0), field('㉟', '', 0), field('㊱', '', 0), field('㊲', '計（繰戻額等）', 0),
      field('㊳', '専従者給与', g42, familyPaid.from), field('㊴', '貸倒引当金（繰入額等）', 0), field('㊵', '', 0), field('㊶', '', 0), field('㊷', '計（繰入額等）', g42),
      field('㊸', '青色申告特別控除前の所得金額（㉝＋㊲－㊷）', g43), field('㊹', '青色申告特別控除額', deduction.amount), field('㊺', '所得金額（㊸－㊹）', income),
    ];
    if (g43 !== profit) notes.push(`決算書の所得（${g43.toLocaleString('ja-JP')} 円）と帳簿の 1 年の損益（${profit.toLocaleString('ja-JP')} 円）が合いません。科目を確かめてください`);
  } else {
    const g4 = income1;
    const g10 = g4 - cost;
    const g17 = [...otherFields, ...freeFields, misc].reduce((n, f) => n + f.amount, 0);
    const g18 = mainFields.reduce((n, f) => n + f.amount, 0) + g17;
    const g19 = g10 - g18;
    const fd = whiteFamilyDeduction(g19, i.family);
    income = g19 - fd.amount;
    if (familyPaid.amount > 0) notes.push('白色申告では、家族に払った給与は経費になりません（代わりに専従者控除）。給与の取り込みでは事業主貸にします。手で専従者給与に入れた分は直してください');
    fields = [
      field('①', '売上（収入）金額', sales.amount, sales.from), field('②', '家事消費', 0), field('③', 'その他の収入', other.amount, other.from), field('④', '計（①＋②＋③）', g4),
      field('⑤', '期首商品（製品）棚卸高', openingStock.amount, openingStock.from), field('⑥', '仕入金額（製品製造原価）', purchase.amount, purchase.from), field('⑦', '小計（⑤＋⑥）', openingStock.amount + purchase.amount),
      field('⑧', '期末商品（製品）棚卸高', stockOut, closingStock.from), field('⑨', '差引原価（⑦－⑧）', cost), field('⑩', '差引金額（④－⑨）', g10),
      ...mainFields, ...otherFields, ...freeFields, misc, field('⑰', '小計（㋑〜㋹の計）', g17), field('⑱', '経費計（⑪〜⑯の計＋⑰）', g18),
      field('⑲', '専従者控除前の所得金額（⑩－⑱）', g19), field('⑳', '専従者控除', fd.amount), field('㉑', '所得金額（⑲－⑳）', income),
    ];
    notes.push(...fd.notes);
    if (g19 !== profit) notes.push(`収支内訳書の所得（${g19.toLocaleString('ja-JP')} 円）と帳簿の 1 年の損益（${profit.toLocaleString('ja-JP')} 円）が合いません。科目を確かめてください`);
  }
  pages.push({ no: 1, title: blue ? '損益計算書' : '収支内訳書', fields, tables: blue ? [] : [familyTable(i.family, familyPaid.amount, blue), ...parties(i, 'professional')] });

  // ---- 月別の売上と仕入れ・給料・地代家賃 ----
  const monthly = monthlyTable(i, byId, other.amount, blue);
  const wages = wageTable(i, byId);
  const rent = rentTable(i, byId);
  const assetsTable = depreciationTable(i);
  const dep = mainFields.find((f) => f.label === '減価償却費')!;
  const depTotal = Number(assetsTable.total?.['necessary'] ?? 0);
  if (assetsTable.rows.length > 0 && depTotal !== dep.amount) notes.push(`減価償却費の欄（${dep.amount.toLocaleString('ja-JP')} 円）と、減価償却費の計算の計（${depTotal.toLocaleString('ja-JP')} 円）が合いません。台帳に無い償却や、手で入れた仕訳を確かめてください`);
  const interest = parties(i, 'interest-expense');
  if (blue) {
    const g43 = fields.find((f) => f.no === '㊸')!.amount;
    const deductionTable: BkSoleTable = {
      id: 'deduction', title: '青色申告特別控除額の計算', columns: [{ key: 'no', label: '欄' }, { key: 'label', label: '項目' }, { key: 'amount', label: '金額', money: true }],
      rows: [
        { no: '⑥', label: '本年分の不動産所得の金額', amount: Math.max(0, i.property?.before ?? 0) },
        { no: '⑦', label: '青色申告特別控除前の所得金額', amount: Math.max(0, g43) },
        { no: '⑧', label: i.year >= 2027 && deduction.max > 100_000 ? `${deduction.max / 10_000} 万円と⑥のいずれか少ない方の金額` : deduction.max > 100_000 ? '65 万円又は 55 万円と⑥のいずれか少ない方の金額' : '10 万円と⑥のいずれか少ない方の金額', amount: fromProperty },
        { no: '⑨', label: '青色申告特別控除額', amount: deduction.amount },
      ], total: null,
    };
    pages.push({ no: 2, title: '月別売上（収入）金額及び仕入金額・給料賃金・専従者給与・地代家賃・青色申告特別控除額', fields: [], tables: [monthly, wages, familyTable(i.family, familyPaid.amount, blue), rent, deductionTable] });
    pages.push({ no: 3, title: '売上と仕入の明細・減価償却費の計算・利子割引料・税理士と弁護士などの報酬', fields: [], tables: [...topParties(i, byId), assetsTable, ...interest, ...parties(i, 'professional')] });
    const bs = balanceSheet(i, byId, g43 + (i.property?.before ?? 0), { excluded: i.property?.excluded ?? 0 });
    notes.push(...bs.notes);
    pages.push({ no: 4, title: '貸借対照表', fields: [], tables: [bs.table] });
    if (i.answers.notes) pages[2]!.fields.push(field('', `本年中における特殊事情: ${i.answers.notes}`, 0));
  } else {
    pages[0]!.tables.unshift(wages);
    pages.push({ no: 2, title: '売上と仕入の明細・減価償却費の計算・利子割引料・地代家賃', fields: [], tables: [...topParties(i, byId), assetsTable, ...interest, rent] });
    if (i.answers.notes) pages[1]!.fields.push(field('', `本年中における特殊事情: ${i.answers.notes}`, 0));
  }
  const form = SOLE_FORMS[i.filing];
  return { year: i.year, from: i.from, to: i.to, filing: i.filing, title: `令和 ${i.year - 2018} 年分 ${form.title}`, formIds: [...form.ids], answers: i.answers, deduction, income, pages, notes };
}

/**
 * 青色申告特別控除（No.2072）。複式簿記で付け、貸借対照表を付けて期限までに出せば 55 万円、さらに e-Tax で送るか
 * 優良な電子帳簿の届出をすれば 65 万円。令和 9 年分からは、e-Tax で送れば 65 万円、そのうえで優良な電子帳簿か、デジタルシームレス保存の届出があれば 75 万円、
 * 紙で出せば 10 万円（租税特別措置法 25 条の 2）。どの年も、所得が少なければ所得まで。
 */
export function blueDeduction(year: number, before: number, a: Pick<BkSoleAnswers, 'etax' | 'goodBooks'>): { amount: number; why: string } {
  const { business, why } = blueDeductions(year, { business: before, property: null, scale: true }, a);
  return { amount: business, why };
}

/**
 * 青色申告特別控除を、不動産所得と事業所得に分ける（第61.22.5節、No.2072）。枠は両方で 1 つで、不動産所得から先に引く。限度は、両方の黒字の合計。
 *
 * @param p 控除前の所得（無ければ `null`）。`scale` は不動産を事業としての規模で貸しているか。規模でなく、事業の所得も無ければ 10 万円まで
 */
export function blueDeductions(year: number, p: { business: number | null; property: number | null; scale: boolean }, a: Pick<BkSoleAnswers, 'etax' | 'goodBooks'>): { max: number; business: number; property: number; why: string } {
  const big = p.business !== null || p.scale;
  const small = '事業としての規模（おおむね 5 棟か 10 室）ではなく、ほかに事業の所得も無いので 10 万円';
  const [max, why] = !big ? [100_000, small]
    : year >= 2027 ? (!a.etax ? [100_000, 'e-Tax で送らないので 10 万円（令和 9 年分から）'] : a.goodBooks ? [750_000, 'e-Tax で期限までに送り、優良な電子帳簿などの届出をしたので 75 万円'] : [650_000, 'e-Tax で期限までに送るので 65 万円'])
      : a.etax ? [650_000, 'e-Tax で期限までに送るので 65 万円'] : a.goodBooks ? [650_000, '優良な電子帳簿の届出をしたので 65 万円'] : [550_000, 'e-Tax で送らないので 55 万円'];
  const [rent, own] = [Math.max(0, p.property ?? 0), Math.max(0, p.business ?? 0)];
  const before = rent + own;
  const property = Math.min(max, rent);
  return { max, property, business: Math.min(max - property, own), why: before <= 0 ? '所得が無いので、控除はありません' : before < max ? `${why}。所得が少ないので、所得までです` : why };
}

/**
 * 白色申告の事業専従者控除（No.2075）。1 人ごとに、配偶者は 86 万円・ほかは 50 万円と、
 * 控除前の所得を専従者の数に 1 を足した数で割った額の、少ない方。
 */
export function whiteFamilyDeduction(before: number, family: readonly BkFamilyDeclared[]): { amount: number; notes: string[] } {
  if (family.length === 0 || before <= 0) return { amount: 0, notes: [] };
  const per = Math.floor(before / (family.length + 1));
  const amount = family.reduce((n, f) => n + Math.min(/妻|夫|配偶/.test(f.relation) ? BK_WHITE_FAMILY_DEDUCTION.spouse : BK_WHITE_FAMILY_DEDUCTION.other, per), 0);
  return { amount, notes: ['専従者控除は、設定の「家族の従業員」の人数と続柄から計算しました。その年に 6 か月を超えて専ら事業に従事した家族だけが対象です'] };
}

/** 月別の売上と仕入れ（青色 2 ページ）。収支内訳書では使わないが、月の合計を見せるために同じ表を作る。 */
function monthlyTable(i: SoleStatementInput, byId: ReadonlyMap<string, BkAccount>, misc: number, blue: boolean): BkSoleTable {
  const of = (m: string, pred: (a: BkAccount) => boolean, sign: number) => i.totals.filter((t) => t.month === m && pred(byId.get(t.accountId) ?? ({} as BkAccount))).reduce((n, t) => n + sign * (t.side === 'credit' ? t.amount : -t.amount), 0);
  const isPurchase = (a: BkAccount) => a.section === 'cogs' && !['opening-stock', 'closing-stock', 'outsourcing'].includes(kin(a)) && !/外注/.test(a.name);
  const months = Array.from({ length: 12 }, (_, n) => `${i.year}-${String(n + 1).padStart(2, '0')}`);
  const rows: BkSoleRow[] = months.map((m) => ({ month: `${Number(m.slice(5))} 月`, sales: m < i.from ? null : of(m, (a) => a.section === 'sales', 1), purchase: m < i.from ? null : of(m, isPurchase, -1) }));
  rows.push({ month: '家事消費等', sales: 0, purchase: null }, { month: '雑収入', sales: misc, purchase: null });
  const sum = (k: string) => rows.reduce((n, r) => n + Number(r[k] ?? 0), 0);
  return { id: 'monthly', title: blue ? '月別売上（収入）金額及び仕入金額' : '月別の売上と仕入れ（参考）', columns: [{ key: 'month', label: '月' }, { key: 'sales', label: '売上（収入）金額', money: true }, { key: 'purchase', label: '仕入金額', money: true }], rows, total: { month: '計', sales: sum('sales'), purchase: sum('purchase') } };
}

/** 給料賃金の内訳。**人ごとの額は会計に持たない**（第58.5節）ので、合計の 1 行にし、名前は人事・給与の源泉徴収簿から書き写す。 */
export function wageTable(i: SoleStatementInput, byId: ReadonlyMap<string, BkAccount>): BkSoleTable {
  const sum = (ids: string[]) => i.trial.rows.filter((r) => ids.includes(kin(byId.get(r.accountId) ?? ({ id: '' } as BkAccount)))).reduce((n, r) => n + r.closing, 0);
  const salary = sum(['salary']);
  const bonus = sum(['bonus']);
  const tax = i.entries.filter((e) => e.source === 'payroll').flatMap((e) => e.lines).filter((l) => l.side === 'credit' && l.ref?.startsWith('withheld:tax:')).reduce((n, l) => n + l.amount, 0);
  const rows: BkSoleRow[] = salary + bonus === 0 ? [] : [{ name: '従業員の合計（名前と年齢・従事月数は、人事・給与の源泉徴収簿から書き写す）', salary, bonus, total: salary + bonus, tax }];
  return { id: 'wages', title: '給料賃金の内訳', columns: [{ key: 'name', label: '氏名' }, { key: 'salary', label: '給料賃金', money: true }, { key: 'bonus', label: '賞与', money: true }, { key: 'total', label: '合計', money: true }, { key: 'tax', label: '所得税及び復興特別所得税の源泉徴収税額', money: true }], rows, total: null };
}

/** 専従者給与の内訳（青色）か、事業専従者の氏名等（白色）。 */
export function familyTable(family: readonly BkFamilyDeclared[], paid: number, blue: boolean): BkSoleTable {
  const rows: BkSoleRow[] = family.map((f) => ({ name: f.name, relation: f.relation, total: blue && family.length === 1 ? paid : null }));
  if (blue && family.length !== 1 && paid > 0) rows.push({ name: '合計', relation: '', total: paid });
  return { id: 'family', title: blue ? '専従者給与の内訳' : '事業専従者の氏名等', columns: [{ key: 'name', label: '氏名' }, { key: 'relation', label: '続柄' }, ...(blue ? [{ key: 'total', label: '支給額の合計', money: true }] : [])], rows, total: null };
}

/** 地代家賃の内訳。相手ごとの年の額と、按分の後の必要経費の額。 */
export function rentTable(i: SoleStatementInput, byId: ReadonlyMap<string, BkAccount>): BkSoleTable {
  const rentIds = new Set(i.accounts.filter((a) => slotOf(a, [BLUE_COSTS.find((s) => s.no === '㉓')!])).map((a) => a.id));
  const byParty = new Map<string, { gross: number; accountId: string }>();
  for (const e of i.entries) {
    if (e.source === 'share' || e.source === 'closing' || e.source === 'opening') continue;
    for (const l of e.lines) if (rentIds.has(l.accountId)) { const k = `${l.accountId}|${e.party}`; const x = byParty.get(k) ?? { gross: 0, accountId: l.accountId }; x.gross += l.side === 'debit' ? l.amount : -l.amount; byParty.set(k, x); }
  }
  const rows: BkSoleRow[] = [...byParty].filter(([, x]) => x.gross !== 0).map(([k, x]) => {
    const party = k.slice(k.indexOf('|') + 1);
    const pct = shareFor(i.shares, x.accountId, party, i.year)?.businessPct ?? null;
    return { party: party || '（相手の名前なし）', item: byId.get(x.accountId)?.name ?? '', rent: x.gross, necessary: businessPart(x.gross, pct) };
  }).sort((a, b) => Number(b['rent']) - Number(a['rent']));
  return { id: 'rent', title: '地代家賃の内訳', columns: [{ key: 'party', label: '支払先の住所・氏名' }, { key: 'item', label: '賃借物件' }, { key: 'rent', label: '本年中の賃借料・権利金等', money: true }, { key: 'necessary', label: '左の賃借料のうち必要経費算入額', money: true }], rows, total: null };
}

/** 利子割引料（金融機関を除く）・税理士と弁護士などの報酬の内訳。相手ごとの年の額。 */
export function parties(i: SoleStatementInput, id: 'interest-expense' | 'professional'): BkSoleTable[] {
  const ids = new Set(i.accounts.filter((a) => kin(a) === id || (!DEFAULT_IDS.has(kin(a)) && (id === 'professional' ? /報酬|顧問料/ : /利子|利息/).test(a.name))).map((a) => a.id));
  const held = new Set(i.accounts.filter((a) => roleOf(a, 'withheld')).map((a) => a.id));
  const m = new Map<string, { amount: number; tax: number }>();
  for (const e of i.entries) {
    if (e.source === 'share' || e.source === 'opening') continue;
    const amount = e.lines.filter((l) => ids.has(l.accountId)).reduce((n, l) => n + (l.side === 'debit' ? l.amount : -l.amount), 0);
    if (amount === 0) continue;
    const tax = e.lines.filter((l) => l.side === 'credit' && held.has(l.accountId)).reduce((n, l) => n + l.amount, 0);
    const x = m.get(e.party) ?? { amount: 0, tax: 0 };
    m.set(e.party, { amount: x.amount + amount, tax: x.tax + tax });
  }
  const rows: BkSoleRow[] = [...m].filter(([, x]) => x.amount !== 0).map(([party, x]) => ({ party: party || '（相手の名前なし）', amount: x.amount, necessary: x.amount, ...(id === 'professional' ? { tax: x.tax } : {}) }));
  if (rows.length === 0) return [];
  return [id === 'professional'
    ? { id, title: '税理士・弁護士等の報酬・料金の内訳', columns: [{ key: 'party', label: '支払先の住所・氏名' }, { key: 'amount', label: '本年中の報酬等の金額', money: true }, { key: 'necessary', label: '左のうち必要経費算入額', money: true }, { key: 'tax', label: '所得税及び復興特別所得税の源泉徴収税額', money: true }], rows, total: null }
    : { id, title: '利子割引料の内訳（金融機関を除く）', columns: [{ key: 'party', label: '支払先の住所・氏名' }, { key: 'amount', label: '本年中の利子割引料', money: true }, { key: 'necessary', label: '左のうち必要経費算入額', money: true }], rows, total: null }];
}

/** 売上と仕入の明細（上位 4 つの相手と、それ以外の計）。登録番号は会計に無いので空ける。 */
function topParties(i: SoleStatementInput, byId: ReadonlyMap<string, BkAccount>): BkSoleTable[] {
  const make = (id: string, title: string, pred: (a: BkAccount) => boolean, sign: number): BkSoleTable => {
    const m = new Map<string, number>();
    for (const e of i.entries) {
      if (e.source === 'closing' || e.source === 'opening' || e.source === 'share') continue;
      const n = e.lines.filter((l) => pred(byId.get(l.accountId) ?? ({} as BkAccount))).reduce((s, l) => s + sign * (l.side === 'credit' ? l.amount : -l.amount), 0);
      if (n !== 0) m.set(e.party, (m.get(e.party) ?? 0) + n);
    }
    const sorted = [...m].filter(([p]) => p).sort((a, b) => b[1] - a[1]);
    const top = sorted.slice(0, 4);
    const all = [...m.values()].reduce((s, n) => s + n, 0);
    const rows: BkSoleRow[] = [...top.map(([party, amount]) => ({ party, amount })), { party: '上記以外の計', amount: all - top.reduce((s, [, n]) => s + n, 0) }];
    return { id, title, columns: [{ key: 'party', label: '名前（所在地と登録番号は、請求書などから書き写す）' }, { key: 'amount', label: '金額', money: true }], rows, total: { party: '計', amount: all } };
  };
  return [
    make('sales-detail', '売上（収入）金額の明細', (a) => a.section === 'sales', 1),
    make('purchase-detail', '仕入金額の明細', (a) => a.section === 'cogs' && !['opening-stock', 'closing-stock', 'outsourcing'].includes(kin(a)) && !/外注/.test(a.name), -1),
  ];
}

/** 減価償却費の計算。台帳の資産ごとに、事業専用割合と必要経費の額を出す。 */
export function depreciationTable(i: SoleStatementInput): BkSoleTable {
  const rows: BkSoleRow[] = i.assets.filter((a) => a.kind !== 'land' && (a.year.amount > 0 || a.year.closing > 0 || a.year.added > 0)).map((a) => {
    const r = a.lifeYears ? DEPRECIATION_RATES.get(a.lifeYears) : undefined;
    const rate = !r ? null : a.method === 'straight' ? r[1] : a.method === 'declining' ? (a.acquiredOn >= '2012-04-01' ? r[5] : r[2]) : null;
    const base = a.method === 'declining' ? a.year.opening + a.year.added : a.cost;
    const pct = a.businessPct ?? 100;
    return {
      name: a.name, acquired: ym(a.acquiredOn), cost: a.cost, base, method: BK_DEP_LABELS[a.method], life: a.lifeYears, rate, months: a.year.months, normal: a.year.amount, extra: 0, total: a.year.amount, pct,
      necessary: businessPart(a.year.amount, a.businessPct), left: a.year.closing,
      note: a.method === 'special' ? '措法28の2' : a.method === 'lump3' ? '一括償却資産' : a.method === 'expense' ? '少額減価償却資産' : a.usedMonths ? '中古' : '',
    };
  });
  const sum = (k: string) => rows.reduce((n, r) => n + Number(r[k] ?? 0), 0);
  return {
    id: 'depreciation', title: '減価償却費の計算',
    columns: [{ key: 'name', label: '減価償却資産の名称等' }, { key: 'acquired', label: '取得年月' }, { key: 'cost', label: '㋑取得価額', money: true }, { key: 'base', label: '㋺償却の基礎になる金額', money: true }, { key: 'method', label: '償却方法' }, { key: 'life', label: '耐用年数' },
      { key: 'rate', label: '㋩償却率' }, { key: 'months', label: '㋥本年中の償却期間（月）' }, { key: 'normal', label: '㋭本年分の普通償却費', money: true }, { key: 'extra', label: '㋬割増（特別）償却費', money: true }, { key: 'total', label: '㋣本年分の償却費合計', money: true },
      { key: 'pct', label: '㋠事業専用割合（%）' }, { key: 'necessary', label: '㋷本年分の必要経費算入額', money: true }, { key: 'left', label: '㋦未償却残高', money: true }, { key: 'note', label: '摘要' }],
    rows, total: rows.length === 0 ? null : { name: '計', normal: sum('normal'), extra: 0, total: sum('total'), necessary: sum('necessary'), left: sum('left') },
  };
}

/** 不動産所得用の貸借対照表の、決まった行（不動産だけの人が使う）。 */
const PROPERTY_ASSETS: Slot[] = [
  { no: 'P01', label: '現金', ids: ['cash'], name: /^現金/ }, { no: 'P02', label: '普通預金', ids: [], name: /普通/ }, { no: 'P03', label: '定期預金', ids: [], name: /定期/ }, { no: 'P04', label: 'その他の預金', ids: [], name: /預金|貯金|口座|銀行/ },
  { no: 'P05', label: '受取手形', ids: [], name: /受取手形/ }, { no: 'P06', label: '未収賃貸料', ids: ['receivable'], name: /売掛|未収(賃|家賃|賃貸)/ }, { no: 'P07', label: '未収金', ids: ['other-receivable'], name: /未収/ },
  { no: 'P08', label: '有価証券', ids: [], name: /有価証券/ }, { no: 'P09', label: '前払金', ids: ['advance-paid'], name: /前払金/ }, { no: 'P10', label: '貸付金', ids: ['loan-receivable'], name: /貸付/ },
  { no: 'P11', label: '建物', ids: ['building'], name: /^建物$/ }, { no: 'P12', label: '建物附属設備', ids: ['building-fixture'], name: /附属/ }, { no: 'P13', label: '構築物', ids: ['structure'], name: /構築物/ }, { no: 'P14', label: '船舶', ids: [], name: /船舶/ },
  { no: 'P15', label: '工具器具備品', ids: ['equipment'], name: /工具|器具|備品/ }, { no: 'P16', label: '土地', ids: ['land'], name: /土地/ }, { no: 'P17', label: '借地権', ids: [], name: /借地権/ }, { no: 'P18', label: '公共施設負担金', ids: [], name: /公共施設/ },
];
const PROPERTY_DEBTS: Slot[] = [
  { no: 'P50', label: '借入金', ids: ['short-loan', 'long-loan'], name: /借入/ }, { no: 'P51', label: '未払金', ids: ['accrued'], name: /未払金/ }, { no: 'P52', label: '保証金・敷金', ids: ['deposit-held'], name: /敷金|保証金/ },
];
/** 貸借対照表の形ごとの、決まった行と空いた行の数。 */
const SHEETS = {
  business: { assets: BS_ASSETS, debts: BS_LIABILITIES, free: [BS_ASSET_FREE, BS_LIABILITY_FREE] },
  property: { assets: PROPERTY_ASSETS, debts: PROPERTY_DEBTS, free: [3, 16] },
} as const;

/**
 * 貸借対照表（4 ページ）。元入金は「期首の資産の総額 − 期首の負債の総額」（様式の注）。
 *
 * @param o.form 様式（一般用か不動産所得用か）
 * @param o.excluded 帳簿では費用だが、決算書では経費にしない額。事業主貸に足して、左右を合わせる
 */
export function balanceSheet(i: SoleStatementInput, byId: ReadonlyMap<string, BkAccount>, before: number, o: { form?: keyof typeof SHEETS; excluded?: number } = {}): { table: BkSoleTable; notes: string[] } {
  const bs = i.trial.rows.filter((r) => bkIsBalance(r.section));
  const notes: string[] = [];
  const used = new Set<string>();
  const sumOf = (pred: (a: BkAccount) => boolean) => {
    const hit = bs.filter((r) => !used.has(r.accountId) && pred(byId.get(r.accountId)!));
    for (const r of hit) used.add(r.accountId);
    return { open: hit.reduce((n, r) => n + r.opening, 0), close: hit.reduce((n, r) => n + r.closing, 0) };
  };
  const isAsset = (a: BkAccount) => a.section === 'current-asset' || a.section === 'fixed-asset';
  const isDebt = (a: BkAccount) => a.section === 'current-liability' || a.section === 'fixed-liability';
  const form = SHEETS[o.form ?? 'business'];
  const ownerDraw = sumOf((a) => roleOf(a, 'owner-draw'));
  const ownerLoan = sumOf((a) => roleOf(a, 'owner-loan'));
  sumOf((a) => roleOf(a, 'retained'));
  const assetRows: BkSoleRow[] = form.assets.map((s) => {
    const bank = s.no === 'P02' ? (a: BkAccount) => isAsset(a) && (s.name!.test(a.name) || (i.banks.has(a.id) && !/定期|当座|貯蓄/.test(a.name))) : s.label === 'その他の預金' ? (a: BkAccount) => isAsset(a) && (i.banks.has(a.id) || s.name!.test(a.name)) : (a: BkAccount) => isAsset(a) && slotOf(a, [s]) !== null;
    const x = sumOf(bank);
    return { no: s.no, label: s.label, open: x.open, close: x.close };
  });
  const moreAssets = bs.filter((r) => !used.has(r.accountId) && isAsset(byId.get(r.accountId)!) && (r.opening !== 0 || r.closing !== 0));
  for (const r of moreAssets) used.add(r.accountId);
  const fold = (list: typeof bs, n: number) => (list.length <= n ? list.map((r) => ({ label: r.name, open: r.opening, close: r.closing }))
    : [...list.slice(0, n - 1).map((r) => ({ label: r.name, open: r.opening, close: r.closing })), { label: `その他（${list.slice(n - 1).map((r) => r.name).join('・')}）`, open: list.slice(n - 1).reduce((s, r) => s + r.opening, 0), close: list.slice(n - 1).reduce((s, r) => s + r.closing, 0) }]);
  const assetsAll = [...assetRows, ...fold(moreAssets, form.free[0]).map((x, n) => ({ no: `G${form.assets.length + 1 + n}`, ...x })), { no: 'G48', label: '事業主貸', open: null, close: ownerDraw.close + (o.excluded ?? 0) }];
  const debtRows: BkSoleRow[] = form.debts.map((s) => { const x = sumOf((a) => isDebt(a) && slotOf(a, [s]) !== null); return { no: s.no, label: s.label, open: x.open, close: x.close }; });
  const moreDebts = bs.filter((r) => !used.has(r.accountId) && isDebt(byId.get(r.accountId)!) && (r.opening !== 0 || r.closing !== 0));
  for (const r of moreDebts) used.add(r.accountId);
  const debtsAll = [...debtRows, ...fold(moreDebts, form.free[1]).map((x, n) => ({ no: `G${50 + form.debts.length + n}`, ...x })), ...(o.form === 'property' ? [] : [{ no: 'G63', label: '貸倒引当金', open: 0, close: 0 }])];
  const total = (list: BkSoleRow[], k: 'open' | 'close') => list.reduce((n, r) => n + Number(r[k] ?? 0), 0);
  const assetOpen = total(assetsAll, 'open');
  const debtOpen = total(debtsAll, 'open');
  const capital = assetOpen - debtOpen;
  const equity: BkSoleRow[] = [{ no: 'G94', label: '事業主借', open: null, close: ownerLoan.close }, { no: 'G71', label: '元入金', open: capital, close: capital }, { no: 'G96', label: '青色申告特別控除前の所得金額', open: null, close: before }];
  const leftover = bs.filter((r) => !used.has(r.accountId) && (r.opening !== 0 || r.closing !== 0));
  if (leftover.length > 0) notes.push(`貸借対照表のどの行にも入らない科目があります（${leftover.map((r) => r.name).join('、')}）`);
  const right = [...debtsAll, ...equity];
  const [assetClose, rightClose] = [total(assetsAll, 'close'), total(right, 'close')];
  if (assetClose !== rightClose) notes.push(`貸借対照表の期末の資産の合計（${assetClose.toLocaleString('ja-JP')} 円）と、負債・資本の合計（${rightClose.toLocaleString('ja-JP')} 円）が合いません。科目を確かめてください`);
  const rows: BkSoleRow[] = Array.from({ length: Math.max(assetsAll.length, right.length) }, (_, n) => {
    const a = assetsAll[n];
    const b = right[n];
    return { assetLabel: a?.label ?? '', assetOpen: a?.open ?? null, assetClose: a?.close ?? null, debtLabel: b?.['label'] ?? '', debtOpen: b?.['open'] ?? null, debtClose: b?.['close'] ?? null };
  });
  return {
    table: {
      id: 'balance', title: `貸借対照表（資産負債調）${i.from.slice(5) === '01' ? '' : `（期首は ${ym(i.from)}）`}`,
      columns: [{ key: 'assetLabel', label: '資産の部' }, { key: 'assetOpen', label: '期首', money: true }, { key: 'assetClose', label: '期末', money: true }, { key: 'debtLabel', label: '負債・資本の部' }, { key: 'debtOpen', label: '期首', money: true }, { key: 'debtClose', label: '期末', money: true }],
      rows, total: { assetLabel: '合計', assetOpen, assetClose, debtLabel: '合計', debtOpen: total(right, 'open'), debtClose: rightClose },
    },
    notes,
  };
}

/** 決算書の欄の値を、表計算ソフトで開ける CSV にする（作成コーナーに写すときに使う）。 */
export function soleStatementCsv(v: Pick<BkSoleStatementView, 'title' | 'pages'> & Partial<Pick<BkSoleStatementView, 'property'>>): string {
  const q = (x: unknown) => { const s = x === null || x === undefined ? '' : String(x); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const out: string[] = [];
  // 事業と不動産の両方がある人は、事業の次に不動産用を続ける
  for (const p of [...v.pages.map((x, n) => ({ ...x, head: n === 0 ? v.title : '' })), ...(v.property?.pages ?? []).map((x, n) => ({ ...x, head: n === 0 ? v.property!.title : '' }))]) {
    if (p.head) out.push(...(out.length > 0 ? [''] : []), q(p.head));
    out.push('', q(`${p.no} ページ ${p.title}`));
    if (p.fields.length > 0) out.push('欄,項目,金額', ...p.fields.map((f) => [f.no, f.label, f.no ? f.amount : ''].map(q).join(',')));
    for (const t of p.tables) {
      out.push('', q(t.title), t.columns.map((c) => q(c.label)).join(','));
      for (const r of [...t.rows, ...(t.total ? [t.total] : [])]) out.push(t.columns.map((c) => q(r[c.key])).join(','));
    }
  }
  return `\uFEFF${out.join('\r\n')}\r\n`;
}
