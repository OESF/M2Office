/**
 * @file 会計（内蔵の拡張。仕様書 第58章、ADR-0177）の型と決まり。
 *
 * 会社の日々の取引を仕訳にし、月ごとに締め、決算書を作る。会社が自分で終えるための会計で、税理士を前提にしない（ADR-0179）。
 * **額と合計は決まった計算だけが作り、AI は科目と税区分の案を選ぶだけ**である。締めは人が押す（お金の確定）。
 */

import { DEFAULT_SOLE_SETTINGS, type BkSoleSettings } from './accounting-sole.js';

/** 会計の拡張機能の ID。 */
export const ACCOUNTING_EXTENSION_ID = 'accounting';

/**
 * メニュー・画面の題・拡張機能の一覧に出す名前。正式版にするまで、評価用だと分かる名前にする（第58.28節、ADR-0191）。
 * 個人事業会計と取り違えないよう「法人会計」と呼ぶ（第58.28節）。
 */
export const ACCOUNTING_NAME = '法人会計（ベータ版・評価用）';

/** 個人事業会計の拡張機能の ID（第61章、ADR-0194）。帳簿の部品と設定（`accounting`）は会計と共通で、会社の事業の形態で分かれる。 */
export const SOLE_ACCOUNTING_EXTENSION_ID = 'sole-accounting';

/** 個人事業会計の、メニュー・画面の題・拡張機能の一覧に出す名前（第61.3節）。 */
export const SOLE_ACCOUNTING_NAME = '個人事業会計（ベータ版・評価用）';

/** 事業の形態（第61.3節）。会社の情報に 1 か所で持ち、どちらの会計を有効にしたかで決まる。 */
export type BkForm = 'corporation' | 'sole';

/** 事業の形態から、その会計の拡張機能の ID。 */
export const bkExtensionOf = (form: BkForm): string => (form === 'sole' ? SOLE_ACCOUNTING_EXTENSION_ID : ACCOUNTING_EXTENSION_ID);

/** 事業の形態から、会計の名前。 */
export const bkNameOf = (form: BkForm): string => (form === 'sole' ? SOLE_ACCOUNTING_NAME : ACCOUNTING_NAME);

/**
 * 年度の始まりの月。個人事業は 1 月に決まっている（第61.4節）。法人は会社の情報の「年度の始まり」。
 *
 * @example bkFiscalStartOf('sole', 4) // 1
 */
export const bkFiscalStartOf = (form: BkForm, companyMonth: number): number => (form === 'sole' ? 1 : companyMonth);

/** 会計の画面の上に、どのタブでも出す 1 行（第58.28節）。 */
export const ACCOUNTING_BETA_NOTE = 'ベータ版です。評価のために公開しています。本番の帳簿・決算・申告は、いまの方法で続けてください。';

/** 会計から出る PDF のすべてのページに付ける印（第58.28節）。 */
export const ACCOUNTING_BETA_MARK = 'ベータ版（評価用）';

/** 見本の帳簿の中身の版（第58.29節）。中身を変えたら上げる。不具合の報告に書いてもらい、同じ見本を作り直すときに使う。 */
export const BK_SAMPLE_VERSION = 1;

/** 見本の帳簿の場面と、その呼び方。 */
export const BK_SAMPLE_SCENES = { mid: '年度の途中', start: '始めたところ', 'year-end': '年度の終わり', return: '申告の前' } as const;
export type BkSampleScene = keyof typeof BK_SAMPLE_SCENES;

/** 見本の帳簿の印。デバッグとサポートのためのもので、入れる・消す口は利用者の画面に無い。 */
export interface BkSampleMark {
  version: number;
  scene: BkSampleScene;
  /** 入れたことにした日（`YYYY-MM-DD`） */
  date: string;
  by: string;
}

/** 見本の書類の ID の始まり。もとの書類が無い見本の仕訳を「取り消された」と扱わないために見分ける。 */
export const BK_SAMPLE_SOURCE = 'sample-';

/** 見本の帳簿であることを知らせる文（会計のどの画面にも出し、秘書の答えにも付ける）。 */
export const bkSampleNote = (m: BkSampleMark): string => `見本の帳簿です。架空の会社の数字です（版 ${m.version}・${BK_SAMPLE_SCENES[m.scene]}・${m.date}）。`;

/** 科目の置き場所（貸借対照表と損益計算書の区分）。並びの順に出す。 */
export type BkSection = 'current-asset' | 'fixed-asset' | 'current-liability' | 'fixed-liability' | 'equity'
  | 'sales' | 'cogs' | 'sga' | 'other-income' | 'other-expense' | 'special-income' | 'special-loss' | 'corporate-tax';

/** 区分の呼び方。 */
export const BK_SECTION_LABELS: Record<BkSection, string> = {
  'current-asset': '流動資産', 'fixed-asset': '固定資産', 'current-liability': '流動負債', 'fixed-liability': '固定負債', equity: '純資産',
  sales: '売上高', cogs: '売上原価', sga: '販売費及び一般管理費', 'other-income': '営業外収益', 'other-expense': '営業外費用',
  'special-income': '特別利益', 'special-loss': '特別損失', 'corporate-tax': '法人税等',
};

/** 区分の並び。 */
export const BK_SECTIONS = Object.keys(BK_SECTION_LABELS) as BkSection[];

/** 貸借対照表の区分か（違えば損益計算書）。 */
export const bkIsBalance = (s: BkSection): boolean => ['current-asset', 'fixed-asset', 'current-liability', 'fixed-liability', 'equity'].includes(s);

/** 残高が借方に立つ区分か（資産と費用）。 */
export const bkIsDebit = (s: BkSection): boolean => ['current-asset', 'fixed-asset', 'cogs', 'sga', 'other-expense', 'special-loss', 'corporate-tax'].includes(s);

/** プログラムが決まった使い方をする科目の役。会社の一覧に 1 つずつ要る。 */
export type BkRole = 'cash' | 'receivable' | 'payable' | 'accrued' | 'salary-payable' | 'withheld' | 'suspense-paid' | 'suspense-received'
  | 'tax-paid' | 'tax-received' | 'retained' | 'sales' | 'salary' | 'bonus' | 'officer-pay' | 'welfare' | 'misc'
  | 'owner-draw' | 'owner-loan' | 'family-salary';

/** 役の呼び方（科目の一覧で「M2Office が使う科目」と示す）。 */
export const BK_ROLE_LABELS: Record<BkRole, string> = {
  cash: '現金', receivable: '請求書の売掛', payable: '仕入の買掛', accrued: 'まだ払っていない経費', 'salary-payable': 'まだ払っていない給与', withheld: '給与から預かったもの',
  'suspense-paid': '分からない出金', 'suspense-received': '分からない入金', 'tax-paid': '支払った消費税（税抜のとき）', 'tax-received': '受け取った消費税（税抜のとき）',
  retained: '前の年度までの利益（個人事業は元入金）', sales: '請求書の売上', salary: '給与', bonus: '賞与', 'officer-pay': '役員報酬', welfare: '会社が払う社会保険料', misc: '当てはまる科目の無い経費',
  'owner-draw': '事業のお金の私用（事業主貸）', 'owner-loan': '個人のお金での事業の支払い（事業主借）', 'family-salary': '青色事業専従者への給与',
};

/** 年度が替わると元入金に入る役（第61.5節）。前の年度の損益と一緒に、元入金の始めの残高になる。 */
export const BK_OWNER_ROLES: readonly BkRole[] = ['owner-draw', 'owner-loan'];

/** 仕訳の行に付ける消費税の扱い。税率の数は法令の表（第15.1.1節）から引いて入れる。 */
export interface BkTax {
  /** `none` は消費税に関わらない。`sales-exempt` は非課税の売上、`sales-export` は輸出などの免税の売上 */
  kind: 'none' | 'sales' | 'sales-exempt' | 'sales-export' | 'purchase';
  rate: number;
  /** 仕入れで控除できる割合（%）。100 は適格、0 は控除なし。仕入れのほかは 0 */
  deduct: number;
  /** 登録番号か、帳簿だけで足りる決まりで、控除の割合を確かめたか（仕入れだけ） */
  verified: boolean;
}

/** 消費税に関わらない行。 */
export const BK_NO_TAX: BkTax = { kind: 'none', rate: 0, deduct: 0, verified: true };

/** 科目の既定の消費税の区分（支払いと売上の税率を、取引の日から引くために使う）。 */
export type BkTaxDefault = 'none' | 'standard' | 'food' | 'news' | 'exempt' | 'export';

/** 科目。 */
export interface BkAccount {
  id: string;
  name: string;
  section: BkSection;
  role: BkRole | null;
  tax: BkTaxDefault;
  /** 売上と一緒に動く費用か（損益分岐の計算に使う。費用だけ） */
  variable: boolean;
  active: boolean;
  sort: number;
  /** 仲間の標準の科目の ID（第58.24節）。会社の名前の科目でも、決算と申告で交際費や地代家賃として見分けるために持つ。無ければ名前で見分ける */
  kin?: string;
}

const A = (id: string, name: string, section: BkSection, role: BkRole | null = null, tax: BkTaxDefault = 'none', variable = false): Omit<BkAccount, 'active' | 'sort'> => ({ id, name, section, role, tax, variable });

/** 中小企業の標準の科目（第58.12節）。会社が名前を直し、足し、使わなくできる。 */
export const DEFAULT_BK_ACCOUNTS: BkAccount[] = [
  A('cash', '現金', 'current-asset', 'cash'), A('receivable', '売掛金', 'current-asset', 'receivable'), A('inventory', '商品', 'current-asset'),
  A('advance-paid', '前払金', 'current-asset'), A('prepaid', '前払費用', 'current-asset'), A('advance-for-others', '立替金', 'current-asset'), A('suspense-paid', '仮払金', 'current-asset', 'suspense-paid'),
  A('loan-receivable', '貸付金', 'current-asset'), A('other-receivable', '未収入金', 'current-asset'), A('tax-paid', '仮払消費税等', 'current-asset', 'tax-paid'),
  A('land', '土地', 'fixed-asset'), A('building', '建物', 'fixed-asset', null, 'standard'), A('building-fixture', '建物附属設備', 'fixed-asset', null, 'standard'), A('structure', '構築物', 'fixed-asset', null, 'standard'),
  A('machinery', '機械装置', 'fixed-asset', null, 'standard'), A('vehicle', '車両運搬具', 'fixed-asset', null, 'standard'), A('equipment', '工具器具備品', 'fixed-asset', null, 'standard'), A('software', 'ソフトウェア', 'fixed-asset', null, 'standard'), A('deposit', '敷金・保証金', 'fixed-asset'),
  A('payable', '買掛金', 'current-liability', 'payable'), A('short-loan', '短期借入金', 'current-liability'), A('accrued', '未払金', 'current-liability', 'accrued'), A('salary-payable', '未払費用', 'current-liability', 'salary-payable'),
  A('corporate-tax-payable', '未払法人税等', 'current-liability'), A('consumption-tax-payable', '未払消費税等', 'current-liability'), A('advance-received', '前受金', 'current-liability'), A('withheld', '預り金', 'current-liability', 'withheld'),
  A('suspense-received', '仮受金', 'current-liability', 'suspense-received'), A('tax-received', '仮受消費税等', 'current-liability', 'tax-received'),
  A('long-loan', '長期借入金', 'fixed-liability'), A('officer-loan', '役員借入金', 'fixed-liability'),
  A('capital', '資本金', 'equity'), A('capital-surplus', '資本剰余金', 'equity'), A('retained', '繰越利益剰余金', 'equity', 'retained'),
  A('sales', '売上高', 'sales', 'sales', 'standard'),
  A('opening-stock', '期首商品棚卸高', 'cogs', null, 'none', true), A('purchase', '仕入高', 'cogs', null, 'standard', true), A('outsourcing', '外注費', 'cogs', null, 'standard', true), A('closing-stock', '期末商品棚卸高', 'cogs', null, 'none', true),
  A('officer-pay', '役員報酬', 'sga', 'officer-pay'), A('salary', '給料手当', 'sga', 'salary'), A('bonus', '賞与', 'sga', 'bonus'), A('welfare', '法定福利費', 'sga', 'welfare'), A('benefits', '福利厚生費', 'sga', null, 'standard'),
  A('travel', '旅費交通費', 'sga', null, 'standard'), A('communication', '通信費', 'sga', null, 'standard'), A('shipping', '荷造運賃', 'sga', null, 'standard', true), A('entertainment', '交際費', 'sga', null, 'standard'),
  A('meeting', '会議費', 'sga', null, 'standard'), A('supplies', '消耗品費', 'sga', null, 'standard'), A('utilities', '水道光熱費', 'sga', null, 'standard'), A('rent', '地代家賃', 'sga', null, 'standard'), A('lease', 'リース料', 'sga', null, 'standard'),
  A('advertising', '広告宣伝費', 'sga', null, 'standard'), A('fee', '支払手数料', 'sga', null, 'standard'), A('professional', '支払報酬', 'sga', null, 'standard'), A('insurance', '保険料', 'sga'), A('repair', '修繕費', 'sga', null, 'standard'),
  A('taxes', '租税公課', 'sga'), A('books', '新聞図書費', 'sga', null, 'standard'), A('training', '研修費', 'sga', null, 'standard'), A('membership', '諸会費', 'sga'), A('donation', '寄附金', 'sga'), A('depreciation', '減価償却費', 'sga'), A('bad-debt', '貸倒損失', 'sga'), A('misc', '雑費', 'sga', 'misc', 'standard'),
  A('interest-income', '受取利息', 'other-income'), A('misc-income', '雑収入', 'other-income', null, 'standard'), A('interest-expense', '支払利息', 'other-expense'), A('misc-loss', '雑損失', 'other-expense'),
  A('asset-sale-gain', '固定資産売却益', 'special-income', null, 'standard'), A('special-income', '特別利益', 'special-income'),
  A('asset-sale-loss', '固定資産売却損', 'special-loss'), A('asset-retire-loss', '固定資産除却損', 'special-loss'), A('special-loss', '特別損失', 'special-loss'), A('corporate-tax', '法人税、住民税及び事業税', 'corporate-tax'),
].map((a, i) => ({ ...a, active: true, sort: (i + 1) * 10 }));

/** 個人事業で使わない、法人だけの標準の科目（第61.5節）。 */
const CORPORATE_ONLY = new Set(['capital', 'capital-surplus', 'retained', 'officer-pay', 'officer-loan', 'corporate-tax', 'corporate-tax-payable']);

/** 個人事業で、青色申告決算書の呼び方に合わせる標準の科目の名前。 */
const SOLE_NAMES: Record<string, string> = {
  salary: '給料賃金', outsourcing: '外注工賃', 'interest-expense': '利子割引料', insurance: '損害保険料', entertainment: '接待交際費', 'bad-debt': '貸倒金',
};

/**
 * 個人事業の標準の科目（第61.5節）。法人の一覧から法人だけの科目を除き、事業主貸・事業主借・元入金・専従者給与を足す。
 * ID は法人の標準と同じにし、決算と申告での見分けを共通にする。
 */
export const DEFAULT_SOLE_BK_ACCOUNTS: BkAccount[] = (() => {
  const base = DEFAULT_BK_ACCOUNTS.filter((a) => !CORPORATE_ONLY.has(a.id)).map((a) => ({ ...a, name: SOLE_NAMES[a.id] ?? a.name }));
  const at = (id: string) => base.find((a) => a.id === id)!.sort;
  const add = (after: string, x: Omit<BkAccount, 'active' | 'sort'>, step = 1) => ({ ...x, active: true, sort: at(after) + step });
  return [...base,
    add('tax-paid', A('owner-draw', '事業主貸', 'current-asset', 'owner-draw')),
    add('long-loan', A('owner-loan', '事業主借', 'equity', 'owner-loan')),
    add('long-loan', A('owner-capital', '元入金', 'equity', 'retained'), 2),
    add('salary', A('family-salary', '専従者給与', 'sga', 'family-salary')),
  ].sort((x, y) => x.sort - y.sort);
})();

/** 事業の形態の、標準の科目。 */
export const bkDefaultAccounts = (form: BkForm): BkAccount[] => (form === 'sole' ? DEFAULT_SOLE_BK_ACCOUNTS : DEFAULT_BK_ACCOUNTS);

const STANDARD = new Map([...DEFAULT_BK_ACCOUNTS, ...DEFAULT_SOLE_BK_ACCOUNTS.filter((a) => !DEFAULT_BK_ACCOUNTS.some((b) => b.id === a.id))].map((a) => [a.id, a]));

/** 標準の科目を ID で引く。 */
export const bkStandard = (id: string | null | undefined): BkAccount | undefined => (id ? STANDARD.get(id) : undefined);

/**
 * 科目の名前が、その言葉に当たるか（仲間の標準の科目の名前でも見る。第58.24節）。
 * 決算と申告で科目を名前から見分けるときは、`a.name` を直接見ずに、必ずこれを使う。
 *
 * @example bkNamed({ name: '営業会食費', kin: 'entertainment' }, /交際|接待/) // true
 */
export const bkNamed = (a: Pick<BkAccount, 'name' | 'kin'>, re: RegExp): boolean => {
  const std = bkStandard(a.kin);
  return re.test(a.name) || (!!std && re.test(std.name));
};

/** その標準の科目か、その仲間か。 */
export const bkIs = (a: Pick<BkAccount, 'id' | 'kin'>, standardId: string): boolean => a.id === standardId || a.kin === standardId;

/** その役の科目か、その仲間か（集計の見分けに使う。仕訳を入れる先は、役そのものを持つ 1 つだけ）。 */
export const bkActsAs = (a: Pick<BkAccount, 'role' | 'kin'>, role: BkRole): boolean => a.role === role || bkStandard(a.kin)?.role === role;

/** その月の、消費税の計算のしかた（第58.23.6節）。届け出て変えた会社では、年度で違う。 */
export function bkTaxRuleAt(s: Pick<AccountingSettings, 'taxRule' | 'taxRuleChanges'>, month: string): AccountingSettings['taxRule'] {
  return [...(s.taxRuleChanges ?? [])].sort((a, b) => a.from.localeCompare(b.from)).filter((x) => x.from <= month).at(-1)?.rule ?? s.taxRule;
}

/** 会計の会社の設定。既定は切り。 */
export interface AccountingSettings {
  enabled: boolean;
  /** 経理の担当。空なら会社の管理者 */
  officerUserIds: string[];
  /** 担当が許した人（帳簿と経営の相談を見るだけ。Q-558） */
  viewerUserIds: string[];
  /** 帳簿を付け始める月（`YYYY-MM`）。決めるまで仕訳を作らない。年度の始まりの月は、会社の情報の「年度の始まり」を使う */
  startMonth: string | null;
  /** 課税か免税か（第58.6.1節）。分からなければ `null` で、消費税の集計を出さない */
  taxpayer: 'taxable' | 'exempt' | null;
  taxRule: 'general' | 'simple' | null;
  /** 届け出て変えた、消費税の計算のしかた。`from` の月に始まる年度から変わる（前の年度の決算と申告は、前の計算のまま）。引くときは {@link bkTaxRuleAt} */
  taxRuleChanges: { from: string; rule: 'general' | 'simple' }[];
  /** 税込で記帳するか、税抜で記帳するか。`null` なら税込のまま出す */
  taxMethod: 'included' | 'excluded' | null;
  /** 給与の合計をつなぐか。人事の担当だけが入れられる（第58.5節、Q-545） */
  payroll: {
    linked: boolean; by: string | null; at: string | null;
    /** 3 人以上の部門の合計も受け取るか（第58.31.6節）。人事の担当だけが入れられる。前の版で保存した設定には無い */
    units?: boolean;
  };
  /** 個人事業会計だけで使う設定（第61章）。前の版で保存した設定には無いので、引くときは既定と重ねる */
  sole?: BkSoleSettings;
}

/** 会計の会社の設定の既定。 */
export const DEFAULT_ACCOUNTING_SETTINGS: AccountingSettings = {
  enabled: false, officerUserIds: [], viewerUserIds: [], startMonth: null, taxpayer: null, taxRule: null, taxRuleChanges: [], taxMethod: null,
  payroll: { linked: false, by: null, at: null }, sole: DEFAULT_SOLE_SETTINGS,
};

/** 個人事業の設定（前の版で保存した設定でも、既定と重ねて返す）。 */
export const bkSoleOf = (s: Pick<AccountingSettings, 'sole'>): BkSoleSettings => ({ ...DEFAULT_SOLE_SETTINGS, ...s.sole, family: s.sole?.family ?? [] });

/** 会計の決まり。 */
export const BK_LIMITS = {
  /** 1 行の額（円） */
  amountMax: 100_000_000_000,
  memoChars: 200,
  partyChars: 80,
  reasonChars: 200,
  linesMax: 60,
  accountsMax: 1000,
  bankAccountsMax: 20,
  /** 明細のファイル 1 つの大きさと行の数 */
  fileBytes: 5 * 1024 * 1024,
  rowsPerFile: 5000,
  /** 証憑 1 枚の大きさ */
  voucherBytes: 10 * 1024 * 1024,
  /** 締める前に見てもらう額（円） */
  large: 100_000,
  /** 口座の間の動き・明細と証憑を、同じ取引とみなす日の差 */
  transferDays: 3,
  voucherDays: 60,
  notesMax: 50,
  noteChars: 300,
  /** 帳簿と書類を残す年数（年度の終わりから。第58.11節） */
  keepYears: 11,
} as const;

/** 仕訳のもと。`closing` は決算の仕訳。 */
export type BkSource = 'opening' | 'invoice' | 'expense' | 'payroll' | 'bank' | 'voucher' | 'manual' | 'closing' | 'share' | 'repeat';

/** もとの呼び方。 */
export const BK_SOURCE_LABELS: Record<BkSource, string> = {
  opening: '始めの残高', invoice: '請求書', expense: '経費の精算', payroll: '給与', bank: '明細', voucher: '受け取った書類', manual: '手で入れた', closing: '決算の仕訳', share: '按分', repeat: '毎月の仕訳',
};

/**
 * 家事按分（第61.7節）。科目（と相手の言葉）ごとに、事業に使う割合と根拠を持つ。
 * 月の締めで、その月の支払いのうち事業でない分を事業主貸に移す（もとの `share` の仕訳）。
 */
export interface BkShare {
  id: string;
  accountId: string;
  /** 相手の言葉（例: 電力会社の名前）。空なら、その科目のすべての支払い */
  party: string;
  /** 按分の対象の呼び方（例: 自宅の電気） */
  label: string;
  /** 事業に使う割合（%。0〜100 の整数） */
  businessPct: number;
  /** 根拠（聞いた答え・面積・距離・計算）。税務署に区分を示すために残す */
  basis: string;
  /** この年から使う（次の年も、新しい按分を入れるまで同じ割合） */
  fromYear: number;
  updatedBy: string;
  updatedAt: string;
}

/** 按分の決まり。 */
export const BK_SHARE_LIMITS = { labelChars: 80, basisChars: 1000, partyChars: 80, max: 100 } as const;

/** 科目の決め方（第58.6節の 4 つの順）。 */
export type BkDecided = 'record' | 'near' | 'rule' | 'ai' | 'user' | 'unknown';

/** 決め方の呼び方。 */
export const BK_DECIDED_LABELS: Record<BkDecided, string> = { record: '記録と対応', near: '差のある対応', rule: '前と同じ', ai: 'AI の案', user: '人が決めた', unknown: '分からない' };

/** 仕訳の行。額は税込の円の整数で、いつも正。 */
export interface BkLine {
  side: 'debit' | 'credit';
  accountId: string;
  amount: number;
  tax: BkTax;
  /** 額に含まれる消費税（円）。消費税に関わらない行は 0 */
  taxAmount: number;
  /** 消し込みの相手（`invoice:ID` など）。売掛・買掛・未払の残りを、もとの書類ごとに追うための印。無ければ空 */
  ref: string;
}

/** 仕訳 1 つ。 */
export interface BkEntry {
  id: string;
  /** 会社の中の通し番号。証憑のファイルの名前と、書き出す仕訳に付ける */
  no: number;
  date: string;
  party: string;
  memo: string;
  source: BkSource;
  /** もとの記録の ID（手で入れたものは空） */
  sourceId: string;
  decided: BkDecided;
  /** 決めたわけ（AI の言葉・覚えの言葉） */
  reason: string;
  /** 決算の仕訳（その年度の締めた最後の月に入れる） */
  adjusting: boolean;
  /** 付いている証憑 */
  voucherId: string | null;
  /** 担当が見たか */
  reviewedAt: string | null;
  lines: BkLine[];
  /** 取り消した日時（行は残し、合計に入れない） */
  voidedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** 銀行・カードの口座。 */
export interface BkBankAccount {
  id: string;
  kind: 'bank' | 'card';
  name: string;
  /** 口座番号の下 4 桁だけ */
  last4: string;
  /** 帳簿の科目 */
  accountId: string;
  /** 覚えた列の並び。まだ入れていなければ `null` */
  layout: BkCsvLayout | null;
  createdAt: string;
}

/** 明細の CSV の列の並び（番号は 0 から）。 */
export interface BkCsvLayout {
  /** 中身の始まる行 */
  firstRow: number;
  /** 日付の列（1 つか、年・月・日の 3 つ） */
  date: number[];
  description: number[];
  /** 入金と出金の列。1 つの列に符号で入るときは `amount` */
  deposit: number | null;
  withdrawal: number | null;
  amount: number | null;
  balance: number | null;
}

/** 明細の行。額は、口座にとっての増減（出金とカードの利用はマイナス）。 */
export interface BkBankRow {
  id: string;
  bankAccountId: string;
  fileId: string;
  date: string;
  /** 同じ日の中の順 */
  ord: number;
  description: string;
  amount: number;
  balance: number | null;
  /** 入れた仕訳 */
  entryId: string | null;
}

/** 受け取った請求書・領収書（証憑）。 */
export interface BkVoucher {
  id: string;
  kind: 'png' | 'jpeg' | 'webp' | 'pdf';
  bytes: number;
  sha256: string;
  name: string;
  date: string | null;
  /** 支払期限（書いていなければ `null`。第58.31.3節） */
  dueOn: string | null;
  party: string;
  amount: number | null;
  taxLines: { rate: number; amount: number }[];
  invoiceNumber: string;
  /** 読めなかった・迷ったこと */
  note: string;
  uploadedBy: string;
  uploadedAt: string;
}

/** 会社の覚え（相手の言葉と科目）。 */
export interface BkRule {
  id: string;
  /** そろえた相手の言葉 */
  key: string;
  direction: 'in' | 'out';
  accountId: string;
  party: string;
  taxDefault: BkTaxDefault;
  /** 登録番号のある相手か。分からなければ `null` */
  qualified: boolean | null;
  updatedAt: string;
}

/** 月の状態。行が無い月は開いている。 */
export interface BkPeriod {
  /** `YYYY-MM` */
  month: string;
  status: 'closed' | 'locked';
  closedBy: string;
  closedAt: string;
}

/** 点検の 1 つ。`stop` があると締められない。 */
export interface BkCheck {
  kind: 'opening' | 'bank-balance' | 'statement-gap' | 'statement-missing' | 'suspense' | 'review' | 'duplicate' | 'missing' | 'unusual' | 'tax' | 'unbilled' | 'unlinked' | 'tax-settings' | 'failed';
  level: 'stop' | 'warn';
  text: string;
  entryIds: string[];
}

/** 科目ごとの残高の 1 行（試算表）。 */
export interface BkTrialRow {
  accountId: string;
  name: string;
  section: BkSection;
  /** 前からの残高・期間の借方・期間の貸方・終わりの残高（どれも、その区分の立つ側を正とする） */
  opening: number;
  debit: number;
  credit: number;
  closing: number;
}

/** 試算表。 */
export interface BkTrial {
  from: string;
  to: string;
  rows: BkTrialRow[];
  /** 借方と貸方の合計（必ず同じ） */
  debit: number;
  credit: number;
  /** 期間の利益（法人税等を引いた後） */
  profit: number;
}

/** 月の損益の 1 列。 */
export interface BkMonthResult {
  month: string;
  closed: boolean;
  sales: number;
  cogs: number;
  gross: number;
  sga: number;
  operating: number;
  ordinary: number;
  profit: number;
  /** 現金と預金の月末の残り */
  cash: number;
  receivable: number;
  /** 買掛・未払 */
  payable: number;
}

/** 決算書の 1 行。`level` は字下げで、0 は見出しと合計。`amount` が `null` なら見出しだけ。 */
export interface BkStatementLine {
  label: string;
  amount: number | null;
  level: 0 | 1 | 2;
  strong: boolean;
}

/** 決算書（第58.8.2節）。月・年度の途中・年度のどれでも作れる。 */
export interface BkStatements {
  company: string;
  from: string;
  to: string;
  /** 終わりの月まで締めてあるか */
  closed: boolean;
  /** 年度を閉じてあるか（決算が終わった数字か） */
  locked: boolean;
  /** 貸借対照表（終わりの月の末の残り） */
  balance: { assets: BkStatementLine[]; liabilities: BkStatementLine[] };
  /** 損益計算書（期間の動き） */
  income: BkStatementLine[];
  /** 株主資本等変動計算書 */
  equity: { name: string; opening: number; profit: number; other: number; closing: number }[];
  /** キャッシュフロー計算書（間接法） */
  cashflow: BkStatementLine[];
  /** 当期純利益 */
  net: number;
  /** 合わない合計（あってはならない。あれば画面と書き出しで知らせる） */
  problems: string[];
  notes: string[];
}

/** 伝票の下書き（言葉から AI が作る。人が見て入れるまで、帳簿には入らない）。 */
export interface BkSlipDraft {
  date: string | null;
  party: string;
  memo: string;
  lines: { side: 'debit' | 'credit'; accountId: string; amount: number; tax: BkTaxDefault }[];
  /** 迷ったこと・足りないこと */
  note: string;
}

/** 会社の帳簿と会計ソフトへの書き出しの形（第58.9節）。 */
export type BkExportFormat = 'statements' | 'closing' | 'minutes' | 'yayoi' | 'moneyforward' | 'xlsx' | 'pdf' | 'zip' | 'archive';

/** 書き出しの形の名前。 */
export const BK_EXPORT_LABELS: Record<BkExportFormat, string> = {
  statements: '決算書（PDF。貸借対照表・損益計算書・株主資本等変動計算書・キャッシュフロー計算書）', closing: '決算の書類（PDF。決算書・注記・固定資産の台帳・科目の内訳・税額の見込み）', minutes: '株主総会の議事録の下書き（Word）', zip: '帳簿と書類のまとめ（ZIP。決算書・帳簿・仕訳・書類・見直しておくこと）', yayoi: '仕訳: 弥生会計の形（freee会計でも取り込めます）', moneyforward: '仕訳: マネーフォワード クラウド会計の形',
  xlsx: '帳簿（Excel。仕訳帳・総勘定元帳・試算表・出納帳）', pdf: '試算表と月の推移（PDF）', archive: '帳簿の持ち出し（ZIP。はじめからすべて・操作の記録も）',
};

/** 「もしも」の条件（第58.8.1節）。言葉から AI が読み取り、計算は決まったプログラムが行う。どれも月あたり。 */
export interface BkWhatIf {
  /** 値段の変わる割合（%） */
  pricePct: number;
  /** 売る数の変わる割合（%） */
  volumePct: number;
  /** 売上と一緒に動く費用の変わる割合（%。仕入れの値上げなど） */
  variablePct: number;
  /** 増える固定の費用（円。減るならマイナス） */
  fixedYen: number;
  /** 増える人の給与の合計（円。会社が払う社会保険料は、帳簿の割合で足す） */
  hireYen: number;
  /** 一度だけの支払い（円） */
  onceYen: number;
}

/** 何も変えない条件。 */
export const BK_WHAT_IF_NONE: BkWhatIf = { pricePct: 0, volumePct: 0, variablePct: 0, fixedYen: 0, hireYen: 0, onceYen: 0 };

/** 「もしも」の答え（月の平均との比べ）。 */
export interface BkWhatIfResult {
  /** もとにした月の数 */
  months: number;
  before: { sales: number; variable: number; fixed: number; profit: number };
  after: { sales: number; variable: number; fixed: number; profit: number };
  /** 月の利益の差 */
  diff: number;
  /** いまの手元のお金と、条件のあとに何か月もつか（減らないなら `null`） */
  cash: number;
  cashMonths: number | null;
  notes: string[];
}

/** 経営の相談の材料の 1 つ（決まったプログラムが計算した数字）。 */
export interface BkFact {
  id: string;
  angle: string;
  text: string;
}

/** 打ち手の案。 */
export interface BkAdviceAction {
  title: string;
  body: string;
  good: string;
  risk: string;
  /** 効きそうな額の試算（決まったプログラムが計算した文）。試算できなければ空 */
  effect: string;
  /** うまくいったかの確かめ方 */
  check: string;
  /** 試算に使った条件（打ち手を選んだときに、見込みとして残す） */
  params?: BkWhatIf | null;
}

/** 今月の読み・相談の答え。 */
export interface BkAdvice {
  /** 読んだ月（`YYYY-MM`） */
  month: string;
  /** 相談で聞かれたこと（今月の読みでは空） */
  question: string;
  changes: { title: string; body: string }[];
  actions: BkAdviceAction[];
  /** 経営者に聞きたいこと */
  questions: string[];
  /** 税金のことで、会社が公式の情報で確かめること（税の話が混ざったとき。第58.10節） */
  taxQuestions: string[];
  facts: BkFact[];
  /** 材料と合わず、出さなかった文の数 */
  dropped: number;
  /** 締めた月を読んだか */
  closed: boolean;
  madeAt: string;
}

/** 会社の事情の覚え（相談で聞いたこと）。 */
export interface BkNote {
  id: string;
  text: string;
  createdBy: string;
  createdAt: string;
}

/** 仕訳の番号の書き方（表計算で数に化けないよう B を付ける）。 */
export const bkEntryNumber = (no: number): string => `B${String(no).padStart(5, '0')}`;

/** 月をずらす（`YYYY-MM`）。 */
export function bkShiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/** 月の終わりの日（`YYYY-MM-DD`）。 */
export function bkMonthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** その月の入る年度の、始めの月と終わりの月。 */
export function bkFiscalYear(month: string, startMonth: number): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const from = `${m >= startMonth ? y : y - 1}-${String(startMonth).padStart(2, '0')}`;
  return { from, to: bkShiftMonth(from, 11) };
}

/** 操作の記録の名前。 */
export const BK_ACTION_LABELS: Record<string, string> = {
  create: '入れた', update: '直した', void: '取り消した', review: '確かめた', attach: '証憑を付けた', close: '月を締めた', reopen: '月を開け直した', lock: '年度を閉じた',
  opening: '始めの残高を入れた', import: '明細を入れた', export: '書き出した', account: '科目を変えた', 'accounts-import': '科目の一覧を読み込んだ', 'accounts-undo': '科目の読み込みを元に戻した', bank: '口座を変えた', rule: '覚えを変えた', settings: '設定を変えた',
  unit: '部門を変えた', unit_mark: '部門を付けた', unit_rule: '部門の覚えを変えた', rental: '貸している物件を変えた', rental_mark: '不動産の分かを決めた', rental_rule: '不動産の覚えを変えた', budget_draft: '予算の下書きを作った', budget_edit: '予算の下書きを直した', budget_decide: '予算を決めた', repeat_add: '毎月の仕訳を足した', repeat_stop: '毎月の仕訳をやめた', party_name: '相手の名前のまとめを変えた', opening_parts: '始めの残高の内訳を変えた', late_mail: '入金をたずねるメールを送った',
  asset: '固定資産の台帳を変えた', closing: '決算の答えを変えた', return: '申告の答えを変えた', filer: '申告書に書く会社の情報を変えた', income: '確定申告の答えを変えた', 'income-owner': '確定申告を見られる人を変えた', loan_add: '借入を入れた', loan_replace: '返済の予定表を差し替えた', loan_delete: '借入を削除した',
  bank_draft: '銀行に出す説明を下書きした', bank_save: '銀行に出す説明を直した', move_add: '打ち手を選んだ', move_delete: '選んだ打ち手を削除した',
};
