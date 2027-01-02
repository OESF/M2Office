/**
 * @file ほかの会計ソフトの科目の一覧を読み、いまの科目と合わせる（仕様書 第58.24節）。
 *
 * 会計ソフトごとの決まった形は前提にしない。列は見出しの言葉から探し、分からなければ AI に列だけを尋ねる（{@link ./ai.ts}）。
 * ここにある関数は会社のデータを変えない。**似た科目を 2 つ作らない**ことと、**会社だけの科目にも標準の科目の仲間を持たせる**ことが目的である。
 */

import {
  BK_LIMITS, BK_SECTION_LABELS, DEFAULT_BK_ACCOUNTS, bkCanBeKin, bkStandard,
  type BkAccount, type BkAccountFile, type BkAccountItem, type BkAccountPlan, type BkListRow, type BkSection, type BkTaxDefault,
} from '@m2office/shared';
import { CLOSING_ACCOUNTS } from './closing.js';

const nfkc = (v: unknown): string => String(v ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();

/** 名前の比べに使う鍵（全角と半角・空白・区切りの記号の違いをなくす）。 */
export const accountKey = (name: string): string => nfkc(name).replace(/[\s、,・･.。()[\]【】「」\-‐－―]/g, '').toLowerCase();

/** 一覧の列の並び。無い列は `null` か空。 */
export interface AccountLayout {
  /** 中身が始まる行 */
  firstRow: number;
  name: number;
  sub: number | null;
  /** 区分の書かれた列（いくつあってもよい） */
  groups: number[];
  /** 決算書でまとめる先の科目の列（区分の列で決まらないときに使う） */
  parent: number | null;
  tax: number | null;
  use: number | null;
  /** 「非表示」の列のように、印があれば使わないものか */
  useInverted: boolean;
}

const HEAD = {
  name: /^(勘定科目|勘定科目名|勘定科目名称|科目名|科目名称|科目)$/,
  sub: /^補助科目(名|名称)?$/,
  group: /^(帳票|分類|区分|科目区分|科目分類|.*(大|中|小)(区分|分類|カテゴリー?)(名)?|カテゴリー?\d?|種別|属性|貸借区分)$/,
  parent: /^(決算書科目|決算書表示名?|表示名\(決算書\)|集計先|親科目)$/,
  tax: /(税区分|消費税区分|^消費税$)/,
  use: /^(使用|使う|有効|表示|利用|使用する|表示する)$/,
  hidden: /^(非表示|使わない|使用しない|無効)$/,
  amount: /(残高|借方|貸方|金額|当期|前期|期首|構成比)/,
};

/** 見出しから列の並びを探す。額の列があれば試算表とみなし、分からなければ `null`。 */
export function detectAccountLayout(rows: unknown[][]): AccountLayout | 'trial' | null {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const cells = rows[i]!.map((c) => nfkc(c).replace(/\s/g, ''));
    const find = (re: RegExp) => cells.findIndex((c) => re.test(c));
    const name = ['勘定科目', '勘定科目名', '勘定科目名称', '科目名', '科目名称', '科目'].map((w) => cells.indexOf(w)).find((n) => n >= 0) ?? -1;
    if (name < 0) continue;
    if (cells.some((c) => HEAD.amount.test(c))) return 'trial';
    const hidden = find(HEAD.hidden);
    const use = find(HEAD.use);
    const opt = (n: number) => (n >= 0 ? n : null);
    const l: AccountLayout = { firstRow: i + 1, name, sub: opt(find(HEAD.sub)), groups: cells.flatMap((c, n) => (c && HEAD.group.test(c) && n !== name ? [n] : [])), parent: opt(find(HEAD.parent)), tax: opt(find(HEAD.tax)), use: opt(use >= 0 ? use : hidden), useInverted: use < 0 && hidden >= 0 };
    return accountLayoutWorks(rows, l) ? l : null;
  }
  return null;
}

/** その並びで、科目の名前が読めるか。 */
export function accountLayoutWorks(rows: unknown[][], l: AccountLayout): boolean {
  const cols = [l.name, l.sub, ...l.groups, l.parent, l.tax, l.use].filter((n): n is number => n !== null);
  if (!Number.isInteger(l.firstRow) || l.firstRow < 0 || cols.some((n) => !Number.isInteger(n) || n < 0 || n > 60)) return false;
  const body = rows.slice(l.firstRow).filter((r) => r.some((c) => nfkc(c) !== ''));
  const named = body.filter((r) => { const v = nfkc(r[l.name]); return v !== '' && v.length <= 40 && !/^[\d,.-]+$/.test(v); });
  return named.length >= 5 && named.length >= body.length * 0.7 && new Set(named.map((r) => nfkc(r[l.name]))).size >= 5;
}

/** 区分の言葉から、科目の区分を決める。上ほど先に見る（「売上原価」を「売上」と読まないため）。 */
const SECTION_WORDS: [RegExp, BkSection][] = [
  [/製造原価|製品製造|製造経費|労務費|完成工事原価/, 'cogs'], [/売上原価/, 'cogs'], [/販売費|販管費|一般管理費|販売管理費/, 'sga'],
  [/営業外収益/, 'other-income'], [/営業外費用/, 'other-expense'], [/特別利益/, 'special-income'], [/特別損失/, 'special-loss'], [/^(法人税|税等|税金)/, 'corporate-tax'],
  [/流動負債|仕入債務/, 'current-liability'], [/固定負債/, 'fixed-liability'], [/純資産|株主資本|資本金|剰余金|^資本$/, 'equity'],
  [/固定資産(?!(売却|除却|償却))|繰延資産|投資その他/, 'fixed-asset'], [/流動資産|当座資産|棚卸資産|売上債権|現金及び預金|現金・預金/, 'current-asset'],
  [/^仕入$|仕入高$|^当期.*仕入$/, 'cogs'], [/売上高|^売上$|営業収益|^収益$/, 'sales'],
];

/** 区分の言葉（大きい分け方から小さい分け方へ）から、科目の区分を決める。決まらなければ `null`。 */
export function sectionOf(groups: string[]): BkSection | null {
  // 細かい分け方ほど正しい。「負債」だけのような大きい言葉では決めない
  for (const g of groups.map(nfkc).filter(Boolean).reverse()) {
    const hit = SECTION_WORDS.find(([re]) => re.test(g));
    if (hit) return hit[1];
  }
  return null;
}

/** 消費税の区分の言葉を読む。費用の「非課税仕入」は、控除するものが無いので対象外と同じにする。 */
export function taxOf(v: unknown, section: BkSection | null): BkTaxDefault | null {
  const s = nfkc(v).replace(/\s/g, '');
  if (!s) return null;
  if (/対象外|不課税/.test(s)) return 'none';
  if (/輸出|免税/.test(s)) return 'export';
  if (/非課|非売|非仕/.test(s)) return section === 'sales' || section === 'other-income' || section === 'special-income' ? 'exempt' : 'none';
  if (/軽/.test(s)) return 'food';
  return /課税|課売|課仕|課対|10%/.test(s) ? 'standard' : null;
}

// @wordlist 形を読む（第49.4節）
const TOTAL = /(合計|小計|総利益|総損失|総損益|営業利益|営業損益|経常利益|経常損益|純利益|純損失|純損益|税引前)/;
// @wordlist 形を読む（第49.4節）
const PSEUDO = /^(資金|非資金)?(諸口|複合)$|^(不明|未確定)勘定$/;
// @wordlist 形を読む（第49.4節）
const HEADING = /^[[【<〈《].*[\]】>〉》]$/;
/** かっこの無い見出しの行（科目の名前と間違えないよう、決まった言葉だけ） */
// @wordlist 形を読む（第49.4節）
const PLAIN_HEADING = /^(流動資産|当座資産|棚卸資産|固定資産|有形固定資産|無形固定資産|投資その他の資産|繰延資産|流動負債|固定負債|純資産|資本|株主資本|売上|売上高|売上原価|製造原価|販売費及び一般管理費|販売管理費|販管費|営業外収益|営業外費用|特別利益|特別損失)(の部)?$/;
const cost = (s: BkSection): boolean => s === 'cogs' || s === 'sga';

/** 一覧の行を読む。同じ科目が補助科目ごとに並ぶ形は、1 つにまとめる。 */
export function readAccountList(rows: unknown[][], l: AccountLayout): BkAccountFile {
  const found = new Map<string, BkListRow & { own: boolean }>();
  const subs = new Set<string>();
  let [bad, manufacturing] = [0, false];
  let heading: BkSection | null = null;
  for (const r of rows.slice(l.firstRow)) {
    if (!r.some((c) => nfkc(c) !== '')) continue;
    const raw = nfkc(r[l.name]);
    const name = raw.replace(/^[[【<〈《]|[\]】>〉》]$/g, '');
    const sub = l.sub === null ? '' : nfkc(r[l.sub]);
    const others = r.filter((c, n) => n !== l.name && nfkc(c) !== '').length;
    // 区分の列が無い一覧は、「流動資産」のような見出しの行で分かれている
    if (l.groups.length === 0 && others === 0 && (HEADING.test(raw) || (PLAIN_HEADING.test(name) && !bkByName(name))) && sectionOf([name])) { heading = sectionOf([name]); manufacturing ||= /製造原価|製造経費|労務費/.test(name); continue; }
    if (TOTAL.test(name) || PSEUDO.test(name) || HEADING.test(raw)) continue;
    if (!name || name.length > 40 || /^[\d,.-]+$/.test(name)) { bad += 1; continue; }
    const groups = l.groups.map((n) => nfkc(r[n]));
    const std = bkByName(name);
    // 見出しの無い一覧で「売上高」のような科目から次の区分に変わったら、そこから先はその区分とみなす
    if (l.groups.length === 0 && heading && std && std.section !== heading && !(cost(std.section) && cost(heading))) heading = std.section;
    const section = sectionOf(groups) ?? heading ?? (l.parent === null ? null : bkByName(nfkc(r[l.parent]))?.section ?? sectionOf([nfkc(r[l.parent])]));
    if (groups.some((g) => /製造原価|製品製造/.test(g))) manufacturing = true;
    const mark = l.use === null ? '' : nfkc(r[l.use]).toLowerCase();
    const on = l.useInverted ? mark === '' || /^(0|false|いいえ|no|off|-)$/.test(mark) : !/^(0|false|いいえ|使用しない|使わない|no|off|×|x|-)$/.test(mark);
    if (sub) subs.add(`${name}|${sub}`);
    const key = accountKey(name);
    const cur = found.get(key);
    // 補助科目の無い行が、科目そのものの行
    if (!cur) found.set(key, { name, section, tax: l.tax === null ? null : taxOf(r[l.tax], section), active: on, own: !sub });
    else if (!cur.own && !sub) found.set(key, { name, section: section ?? cur.section, tax: l.tax === null ? null : taxOf(r[l.tax], section), active: on, own: true });
    else if (!cur.own && on) cur.active = true;
  }
  const list = [...found.values()].map(({ own: _own, ...x }): BkListRow => x);
  // 免税の会社の一覧は、どの科目も「対象外」になっている。そのまま写すと、課税になったときに区分が無くなる
  const taxed = list.some((x) => x.tax === 'standard');
  return { kind: 'list', rows: taxed ? list : list.map((x) => ({ ...x, tax: null })), bad, subs: subs.size, manufacturing };
}

/** 標準の科目の、よくある別の呼び方。 */
const ALIASES: Record<string, string[]> = {
  cash: ['現金勘定'], receivable: ['売上債権'], inventory: ['商品及び製品', '棚卸資産', '棚卸資産商品', '商品在庫'], 'advance-paid': ['前渡金', '前払金前渡金'], prepaid: ['前払経費'], 'advance-for-others': ['立替払金'],
  'loan-receivable': ['短期貸付金'], 'other-receivable': ['未収金'], 'suspense-paid': ['仮払'], 'tax-paid': ['仮払消費税', '仮払消費税及び地方消費税'],
  'building-fixture': ['建物付属設備', '附属設備', '付属設備'], machinery: ['機械及び装置', '機械・装置', '機械'], vehicle: ['車輌運搬具', '車両及び運搬具', '車輛運搬具', '車両'], equipment: ['工具、器具及び備品', '工具・器具・備品', '器具備品', '工具器具及び備品', '什器備品', '備品'],
  software: ['ソフトウエア'], deposit: ['敷金', '差入保証金', '敷金保証金', '敷金及び保証金', '敷金・差入保証金'], payable: ['仕入債務'], 'short-loan': ['短期借入'], 'corporate-tax-payable': ['未払法人税', '未払法人税住民税'], 'consumption-tax-payable': ['未払消費税', '未払消費税及び地方消費税'],
  withheld: ['預かり金', '従業員預り金'], 'suspense-received': ['仮受'], 'tax-received': ['仮受消費税', '仮受消費税及び地方消費税'], 'long-loan': ['長期借入'], 'officer-loan': ['役員からの借入金', '役員長期借入金', '株主役員従業員長期借入金'],
  'capital-surplus': ['資本準備金'], retained: ['繰越利益', '繰越剰余金', '前期繰越利益'], sales: ['売上', '営業収入', '商品売上高', '国内売上高'], 'opening-stock': ['期首棚卸高', '期首棚卸', '期首商品棚卸', '期首商品製品棚卸高'], 'closing-stock': ['期末棚卸高', '期末棚卸', '期末商品棚卸', '期末商品製品棚卸高'],
  purchase: ['仕入', '商品仕入高', '当期商品仕入高', '当期仕入高'], outsourcing: ['外注加工費', '外注工賃'], 'officer-pay': ['役員報酬額', '役員給与'], salary: ['給与手当', '給料', '給与', '給料賃金', '従業員給与', '給料及び手当'], bonus: ['従業員賞与', '賞与手当'], welfare: ['法定福利'], benefits: ['福利費', '厚生費'],
  travel: ['交通費', '旅費', '旅費・交通費', '出張旅費'], communication: ['通信運搬費'], shipping: ['荷造運送費', '発送費', '運賃', '荷造発送費', '配送費', '荷造費'], entertainment: ['接待交際費', '交際接待費', '接待費'], meeting: ['会議費用'], supplies: ['消耗品', '事務用品費', '事務用消耗品費'],
  utilities: ['光熱費', '水道光熱', '光熱水費'], rent: ['賃借料', '家賃', '地代・家賃', '支払家賃', '事務所家賃'], lease: ['支払リース料', 'リース費'], advertising: ['広告費', '宣伝広告費', '販売促進費', '広告宣伝・販促費'], fee: ['手数料', '振込手数料', '業務手数料'], professional: ['支払報酬料', '顧問料', '報酬料金', '支払顧問料'],
  insurance: ['損害保険料', '支払保険料'], repair: ['修繕維持費', '修理費'], taxes: ['公租公課', '租税'], books: ['図書費', '図書新聞費', '新聞書籍費', '書籍費'], training: ['教育研修費', '研修採用費', '教育訓練費'], membership: ['会費', '諸会費組合費'], donation: ['寄付金'], depreciation: ['償却費', '減価償却', '減価償却額'],
  'bad-debt': ['貸倒れ損失', '貸倒金', '貸倒償却'], misc: ['雑費用', 'その他経費'], 'interest-income': ['受取利子', '預金利息'], 'misc-income': ['雑収益', '雑益'], 'interest-expense': ['支払利子', '利子割引料', '支払利息割引料'], 'misc-loss': ['雑損'],
  'asset-sale-gain': ['固定資産売却益額'], 'asset-sale-loss': ['固定資産売却損額'], 'asset-retire-loss': ['固定資産廃棄損', '固定資産除却損失'], 'corporate-tax': ['法人税等', '法人税住民税事業税', '法人税・住民税及び事業税', '法人税・住民税・事業税'],
};
const BY_ALIAS = new Map(Object.entries(ALIASES).flatMap(([id, l]) => l.map((n) => [accountKey(n), id] as const)));
const BY_NAME = new Map(DEFAULT_BK_ACCOUNTS.map((a) => [accountKey(a.name), a.id]));

/** 名前か、よくある別の呼び方から、標準の科目を引く。 */
export function bkByName(name: string): BkAccount | undefined {
  const k = accountKey(name);
  return bkStandard(BY_NAME.get(k) ?? BY_ALIAS.get(k));
}

/** AI に探してもらった、区分と仲間。`same` は、同じ意味の別の呼び方か。 */
export interface KinGuess { section: BkSection | null; kin: string | null; same: boolean }

/** プログラムが決まった ID で仕訳を入れる標準の科目。使わなくすると、仕訳の行き先が無くなる。 */
const POSTED: readonly string[] = [...CLOSING_ACCOUNTS, 'travel', 'fee', 'capital'];
// @wordlist 形を読む（第49.4節）
const DEPOSIT = /(普通|当座|定期|通知|積立|外貨|貯蓄|納税準備)預金|定期積金|貯金/;

/** 使わなくできない科目か。 */
export const mustStay = (a: BkAccount, used: ReadonlySet<string>): boolean => !!a.role || POSTED.includes(a.id) || used.has(a.id);

/** AI に仲間を探してもらう科目（名前でも別の呼び方でも決まらず、預金でもないもの）。 */
export const unknownRows = (rows: BkListRow[], accounts: BkAccount[], moved: string[] | null): BkListRow[] => {
  const on = moved ? new Set(moved.map(accountKey)) : null;
  const names = new Set(accounts.map((a) => accountKey(a.name)));
  return rows.filter((r) => r.active && (!on || on.has(accountKey(r.name))) && !names.has(accountKey(r.name)) && !bkByName(r.name) && !DEPOSIT.test(nfkc(r.name)));
};

/**
 * 読んだ科目を、いまの科目と合わせて案にする。
 *
 * @param used 仕訳・口座・覚え・固定資産のどれかで使われている科目
 * @param moved 試算表か決算書で動きのあった科目の名前。渡すと、ほかの科目は使わないものとして扱う
 * @param guesses AI の答え（`null` は、AI が使えなかった）
 */
export function planAccounts(rows: BkListRow[], accounts: BkAccount[], used: ReadonlySet<string>, moved: string[] | null, guesses: Map<string, KinGuess> | null): BkAccountPlan {
  const movedKeys = moved ? new Set(moved.map(accountKey)) : null;
  const byKey = new Map(accounts.map((a) => [accountKey(a.name), a]));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const taken = new Set<string>();
  const keptSection: string[] = [];
  let unused = 0;

  // 使うものだけを残す。いまもう使っている科目は、一覧で「使わない」でも残す
  const list = rows.filter((r) => {
    const a = byKey.get(accountKey(r.name));
    const on = r.active && (!movedKeys || movedKeys.has(accountKey(r.name)));
    if (on || (a && mustStay(a, used))) return true;
    unused += 1;
    return false;
  });
  // 1. 名前が同じもの
  const items: (BkAccountItem | null)[] = list.map((r) => {
    const a = byKey.get(accountKey(r.name));
    if (!a || taken.has(a.id)) return null;
    taken.add(a.id);
    const move = !!r.section && r.section !== a.section;
    if (move && mustStay(a, used)) keptSection.push(a.name);
    return { name: a.name, do: 'same', accountId: a.id, from: null, section: move && !mustStay(a, used) ? r.section : a.section, kin: a.kin ?? null, tax: r.tax };
  });
  // 2. よくある別の呼び方と、AI が同じ意味だと答えたもの。1 つの標準の科目に 1 つだけ（先に、決まった表で当たったもの）
  const guess = (r: BkListRow) => { const std = bkByName(r.name); return std ? { section: r.section ?? std.section, kin: std.id, same: true } : guesses?.get(r.name) ?? null; };
  for (const sure of [true, false]) {
    list.forEach((r, i) => {
      if (items[i] || !!bkByName(r.name) !== sure) return;
      const g = guess(r);
      const a = g?.same && g.kin ? byId.get(g.kin) : undefined;
      if (!a || taken.has(a.id)) return;
      const section = r.section ?? a.section;
      const free = !mustStay(a, used);
      if (section !== a.section && !(free && bkCanBeKin(section, a.id))) return;
      taken.add(a.id);
      items[i] = { name: r.name, do: 'rename', accountId: a.id, from: a.name, section, kin: a.id, tax: r.tax };
    });
  }
  // 3. 残りは足す。区分が分からなければ尋ね、預金は口座として登録してもらう
  list.forEach((r, i) => {
    if (items[i]) return;
    const g = guess(r);
    const section = r.section ?? g?.section ?? null;
    const bank = DEPOSIT.test(nfkc(r.name)) && (section === null || section === 'current-asset');
    const kin = bank ? 'cash' : section && g?.kin && bkCanBeKin(section, g.kin) ? g.kin : null;
    items[i] = { name: r.name, do: bank ? 'bank' : section ? 'add' : 'ask', accountId: null, from: null, section: bank ? 'current-asset' : section, kin, tax: r.tax ?? (kin ? bkStandard(kin)!.tax : null) };
  });
  const off = accounts.filter((a) => bkStandard(a.id) && a.active && !taken.has(a.id) && !mustStay(a, used)).map((a) => ({ id: a.id, name: a.name }));
  return { items: items as BkAccountItem[], off, unused, keptSection, ai: guesses !== null };
}

const TAXES: readonly BkTaxDefault[] = ['none', 'standard', 'food', 'news', 'exempt', 'export'];
/**
 * 人が直した案を確かめ、保存する科目にする。会社の科目の並びに合わせ、一覧に無い科目は後ろに置く。
 *
 * @param newId 足す科目の ID を作る
 * @returns 変わる科目の前と後。足す科目は `before` に無い
 */
export function applyPlan(input: { items: unknown; off: unknown }, accounts: BkAccount[], used: ReadonlySet<string>, newId: () => string): { error: string } | { before: BkAccount[]; after: BkAccount[]; added: string[] } {
  if (!Array.isArray(input.items) || input.items.length > BK_LIMITS.accountsMax) return { error: `科目は ${BK_LIMITS.accountsMax} までです` };
  const byId = new Map(accounts.map((a) => [a.id, structuredClone(a)]));
  const listed = new Set<string>();
  const added: string[] = [];
  let order = 0;
  for (const raw of input.items as Partial<BkAccountItem>[]) {
    const how = raw?.do;
    if (how === 'ask') return { error: `「${nfkc(raw.name)}」の区分を選んでください` };
    if (how !== 'same' && how !== 'rename' && how !== 'add') continue;
    const name = nfkc(raw.name);
    if (!name || name.length > 40) return { error: '科目の名前は 40 文字までです' };
    const section = Object.hasOwn(BK_SECTION_LABELS, String(raw.section)) ? raw.section as BkSection : null;
    if (!section) return { error: `「${name}」の区分を選んでください` };
    const kin = typeof raw.kin === 'string' && raw.kin ? raw.kin : null;
    const tax = TAXES.find((t) => t === raw.tax) ?? null;
    order += 10;
    if (how === 'add') {
      if (kin && !bkCanBeKin(section, kin)) return { error: `「${name}」の仲間を選び直してください` };
      const id = newId();
      const std = bkStandard(kin);
      byId.set(id, { id, name, section, role: null, tax: tax ?? std?.tax ?? 'none', variable: cost(section) && !!std?.variable, active: true, sort: order, ...(kin ? { kin } : {}) });
      added.push(id);
      listed.add(id);
      continue;
    }
    const a = byId.get(String(raw.accountId));
    if (!a || listed.has(a.id)) return { error: `「${name}」に合わせる科目を選び直してください` };
    listed.add(a.id);
    if (how === 'rename') { a.name = name; if (bkStandard(a.id)) a.kin = a.id; }
    if (section !== a.section && !mustStay(a, used)) { a.section = section; if (!cost(section)) a.variable = false; }
    if (tax) a.tax = tax;
    a.active = true;
    a.sort = order;
  }
  for (const id of Array.isArray(input.off) ? input.off : []) {
    const a = byId.get(String(id));
    if (a && !listed.has(a.id) && !mustStay(a, used)) a.active = false;
  }
  for (const a of byId.values()) if (!listed.has(a.id)) a.sort = 1_000_000 + (a.sort % 1_000_000);
  if (byId.size > BK_LIMITS.accountsMax) return { error: `科目は ${BK_LIMITS.accountsMax} までです` };
  const seen = new Map<string, string>();
  for (const a of byId.values()) { const k = accountKey(a.name); if (seen.has(k)) return { error: `「${a.name}」が 2 つあります` }; seen.set(k, a.id); }
  const before = new Map(accounts.map((a) => [a.id, a]));
  const after = [...byId.values()].filter((a) => JSON.stringify(a) !== JSON.stringify(before.get(a.id)));
  return { before: after.flatMap((a) => before.get(a.id) ?? []), after, added };
}
