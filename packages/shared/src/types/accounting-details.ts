/**
 * @file 勘定科目内訳明細書と法人事業概況説明書（仕様書 第58.19.3.1節、ADR-0184）の欄と型。
 *
 * 様式の欄は、ここの表だけで持つ。画面の入力・受け取る値の確かめ・控え・申告のデータは、どれもこの表から作る。
 * **`book` の欄は帳簿から出す額で、会社は直せない。** 違っていれば、もとの仕訳を直す。
 */

import { BK_SHAREHOLDER_RELATIONS } from './accounting-corporate.js';
import type { BkReturnSheet } from './accounting-return.js';

/** 欄の形。`number` は小数も書ける数、`month` は `YYYY-MM`、`pick` は番号を選ぶ。 */
export type BkDetailKind = 'yen' | 'text' | 'day' | 'month' | 'number' | 'pick';

/** 内訳明細書の欄の 1 つ。 */
export interface BkDetailColumn {
  id: string;
  label: string;
  kind: BkDetailKind;
  /** 文字の数、または整数の桁の数 */
  max?: number;
  /** 小数の桁の数 */
  decimals?: number;
  options?: Record<string, string>;
  /** 帳簿から出す欄（足した行では会社が入れる） */
  book?: true;
  /** 相手の情報。相手ごとに 1 度だけ入れ、どの内訳書でも使う */
  party?: true;
  /** 空いていても数えない欄 */
  optional?: true;
  /** その年度だけの値（次の年度に引き継がない） */
  yearly?: true;
}

/** 内訳明細書の 1 つの表。 */
export interface BkDetailTable {
  label: string;
  columns: BkDetailColumn[];
  /** 会社が行を足せるときの、行の呼び方 */
  add?: string;
  /** 行が無くても画面に出すか */
  always?: true;
  /** 足した行を、次の年度に引き継ぐか */
  carry?: true;
}

const name = (label: string, max = 30): BkDetailColumn => ({ id: 'name', label, kind: 'text', max, book: true });
const number: BkDetailColumn = { id: 'number', label: '登録番号か法人番号', kind: 'text', max: 14, party: true };
const address = (label = '所在地', max = 100): BkDetailColumn => ({ id: 'address', label, kind: 'text', max, party: true });
const relation: BkDetailColumn = { id: 'relation', label: '会社・代表者との関係', kind: 'text', max: 10, party: true, optional: true };
const account: BkDetailColumn = { id: 'account', label: '科目', kind: 'text', max: 10, book: true };
const amount = (label = '年度末の残り'): BkDetailColumn => ({ id: 'amount', label, kind: 'yen', book: true });
const memo = (max: number): BkDetailColumn => ({ id: 'memo', label: '摘要', kind: 'text', max, optional: true, yearly: true });
const yen = (id: string, label: string): BkDetailColumn => ({ id, label, kind: 'yen', optional: true, yearly: true });
const note = (label: string): BkDetailColumn[] => [name(label), number, { id: 'issued', label: '振出日', kind: 'day', yearly: true }, { id: 'due', label: '支払期日', kind: 'day', yearly: true }, { id: 'bank', label: '支払銀行', kind: 'text', max: 11 }, { id: 'branch', label: '支店', kind: 'text', max: 11 }, amount('金額')];

/** 役員の役職（国税庁の様式の番号）。 */
export const BK_OFFICER_ROLES: Record<string, string> = {
  '01': '代表取締役', '02': '常務取締役', '03': '専務取締役', '04': '取締役', '05': '監査役', '99': 'そのほかの役員',
};

/** 代表者との関係（株主の続き柄と同じ番号のうち、内訳明細書にあるもの）。 */
export const BK_OFFICER_RELATIONS: Record<string, string> = Object.fromEntries(Object.entries(BK_SHAREHOLDER_RELATIONS).filter(([k]) => !['05', '06', '20', '21'].includes(k)));

/** 源泉所得税の預り金の、所得の種類。 */
export const BK_WITHHELD_KINDS: Record<string, string> = { '1': '給与', '2': '退職', '3': '報酬・料金', '4': '利子', '5': '配当', '6': '非居住者', '9': 'そのほか' };

/** 内訳明細書の表（様式の番号の順）。 */
export const BK_DETAIL_TABLES = {
  deposits: { label: '① 預貯金等', columns: [
    { id: 'bank', label: '金融機関', kind: 'text', max: 11 }, { id: 'branch', label: '支店', kind: 'text', max: 11 }, { id: 'kind', label: '種類', kind: 'text', max: 10 }, { id: 'number', label: '口座番号', kind: 'text', max: 14 }, amount(), memo(30)] },
  notesIn: { label: '② 受取手形', add: '手形', columns: [...note('振出人'), { id: 'discount', label: '割引した銀行と支店', kind: 'text', max: 22, optional: true, yearly: true }, memo(50)] },
  receivables: { label: '③ 売掛金（未収入金）', columns: [account, name('相手'), number, address(), amount(), memo(50)] },
  suspense: { label: '④ 仮払金（前渡金）', columns: [account, name('相手'), number, address(), relation, amount(), memo(50)] },
  loans: { label: '④ 貸付金と受取利息', columns: [name('貸付先'), number, address(), relation, amount(), yen('interest', 'この年度の利息'), { id: 'rate', label: '利率（%）', kind: 'number', max: 3, decimals: 3 }, { id: 'security', label: '担保の内容', kind: 'text', max: 40, optional: true }] },
  stock: { label: '⑤ 棚卸資産', add: '品目', columns: [account, { id: 'item', label: '品目', kind: 'text', max: 20 }, { id: 'quantity', label: '数量', kind: 'number', max: 11, decimals: 2, optional: true, yearly: true }, { id: 'price', label: '単価', kind: 'number', max: 11, decimals: 2, optional: true, yearly: true }, amount(), memo(30)] },
  securities: { label: '⑥ 有価証券（出資金など）', add: '銘柄', carry: true, columns: [
    { id: 'section', label: '区分', kind: 'pick', options: { その他: 'そのほか', 満期: '満期まで持つもの', 売買: '売り買いするもの' } }, { id: 'kind', label: '種類', kind: 'text', max: 10 }, { id: 'name', label: '銘柄', kind: 'text', max: 10, book: true },
    { id: 'quantity', label: '数量', kind: 'number', max: 11, decimals: 2, optional: true }, amount(), memo(50)] },
  property: { label: '⑦ 固定資産（土地と建物）', columns: [
    { id: 'kind', label: '種類・構造', kind: 'text', max: 10 }, { id: 'use', label: '用途', kind: 'text', max: 10 }, { id: 'area', label: '面積（㎡）', kind: 'number', max: 11, decimals: 2 }, { id: 'place', label: '物件の所在地', kind: 'text', max: 100 }, amount(),
    { id: 'on', label: '買った日・売った日', kind: 'day', book: true }, { id: 'reason', label: '理由', kind: 'text', max: 10, book: true }, { id: 'cost', label: '取得価額', kind: 'yen', book: true }, { id: 'before', label: '直前の帳簿の価額', kind: 'yen', book: true },
    { ...name('相手'), optional: true }, { ...number, optional: true }, { ...address('相手の所在地'), optional: true }, { id: 'since', label: '売った物件を買った月', kind: 'month', book: true }] },
  notesOut: { label: '⑧ 支払手形', add: '手形', columns: [...note('支払先'), memo(50)] },
  payables: { label: '⑨ 買掛金（未払金・未払費用）', columns: [account, name('相手'), number, address(), amount(), memo(50)] },
  dividendsDue: { label: '⑨ 未払配当金', columns: [{ id: 'on', label: '支払いを決めた日', kind: 'day', yearly: true }, amount()] },
  bonusesDue: { label: '⑨ 未払役員賞与', columns: [{ id: 'on', label: '支払いを決めた日', kind: 'day', yearly: true }, amount()] },
  received: { label: '⑩ 仮受金（前受金・預り金）', columns: [account, name('相手'), number, address(), relation, amount(), memo(50)] },
  withheldTax: { label: '⑩ 源泉所得税の預り金', columns: [{ id: 'month', label: '払った月', kind: 'month', book: true }, { id: 'kind', label: '所得の種類', kind: 'pick', options: BK_WITHHELD_KINDS }, amount()] },
  borrowings: { label: '⑪ 借入金と支払利子', columns: [name('借入先'), relation, address(), amount(), yen('interest', 'この年度の利子'), { id: 'rate', label: '利率（%）', kind: 'number', max: 3, decimals: 3 }, { id: 'security', label: '担保の内容', kind: 'text', max: 20, optional: true }] },
  offices: { label: '⑬ 売上高等の事業所別', add: '事業所', always: true, carry: true, columns: [
    { id: 'name', label: '事業所', kind: 'text', max: 30 }, { id: 'address', label: '所在地', kind: 'text', max: 100 }, { id: 'manager', label: '責任者', kind: 'text', max: 30 }, { id: 'relation', label: '代表者との関係', kind: 'text', max: 10, optional: true }, { id: 'business', label: '事業の内容', kind: 'text', max: 30 },
    { id: 'sales', label: '売上高', kind: 'yen', book: true, yearly: true }, { id: 'stock', label: '年度末の棚卸', kind: 'yen', book: true, yearly: true }, { id: 'staff', label: '年度末の人数', kind: 'number', max: 6, decimals: 0, yearly: true, optional: true }, { id: 'office', label: '源泉所得税を納める税務署', kind: 'text', max: 15, optional: true }, memo(30)] },
  officers: { label: '⑭ 役員給与等', add: '役員', always: true, carry: true, columns: [
    { id: 'role', label: '役職', kind: 'pick', options: BK_OFFICER_ROLES }, { id: 'duty', label: '担当', kind: 'text', max: 10, optional: true }, { id: 'name', label: '名前', kind: 'text', max: 30 }, { id: 'relation', label: '代表者との関係', kind: 'pick', options: BK_OFFICER_RELATIONS },
    { id: 'address', label: '住所', kind: 'text', max: 60 }, { id: 'full', label: '勤め方', kind: 'pick', options: { '1': '常勤', '2': '非常勤' } },
    yen('employee', '使用人の職務の分'), yen('fixed', '毎月同じ額の報酬'), yen('notified', '届け出た賞与'), yen('performance', '業績連動'), yen('other', 'そのほか'), yen('retirement', '退職金')] },
  rents: { label: '⑮ 地代家賃', columns: [
    { id: 'kind', label: '区分', kind: 'pick', options: { 家賃: '家賃', 地代: '地代' } }, { id: 'use', label: '用途', kind: 'text', max: 10 }, { id: 'place', label: '物件の所在地', kind: 'text', max: 100 }, name('貸主'), number, address('貸主の所在地'),
    { id: 'from', label: '期間の始まり', kind: 'day', yearly: true }, { id: 'to', label: '期間の終わり', kind: 'day', yearly: true }, amount('払った賃借料'), memo(40)] },
  keyMoney: { label: '⑮ 権利金・礼金・更新料', add: '支払い', always: true, columns: [
    { id: 'name', label: '支払先', kind: 'text', max: 30 }, { id: 'number', label: '登録番号か法人番号', kind: 'text', max: 14, optional: true }, { id: 'address', label: '所在地', kind: 'text', max: 100 }, { id: 'on', label: '払った日', kind: 'day' }, { id: 'amount', label: '金額', kind: 'yen' }, { id: 'what', label: '内容', kind: 'text', max: 30 }, memo(40)] },
  royalties: { label: '⑮ 特許や商標の使用料', add: '使用料', always: true, columns: [
    { id: 'title', label: '権利の名前', kind: 'text', max: 10 }, { id: 'name', label: '支払先', kind: 'text', max: 30 }, { id: 'number', label: '登録番号か法人番号', kind: 'text', max: 14, optional: true }, { id: 'address', label: '所在地', kind: 'text', max: 100 },
    { id: 'from', label: '契約の始まり', kind: 'month' }, { id: 'to', label: '契約の終わり', kind: 'month' }, { id: 'payFrom', label: '支払いの対象の始まり', kind: 'month' }, { id: 'payTo', label: '支払いの対象の終わり', kind: 'month' }, { id: 'amount', label: '金額', kind: 'yen' }, memo(40)] },
  gains: { label: '⑯ 雑益等', columns: [account, { id: 'what', label: '内容', kind: 'text', max: 30, yearly: true }, name('相手'), number, address(), amount('金額')] },
  losses: { label: '⑯ 雑損失等', columns: [account, { id: 'what', label: '内容', kind: 'text', max: 30, yearly: true }, name('相手'), number, address(), amount('金額')] },
} as const satisfies Record<string, BkDetailTable>;

/** 内訳明細書の表の名前。 */
export type BkDetailId = keyof typeof BK_DETAIL_TABLES;

/** 表の定義を、共通の形で引く。 */
export const bkDetailTable = (id: BkDetailId): BkDetailTable => BK_DETAIL_TABLES[id];

/** 欄の値。 */
export type BkDetailCells = Record<string, string | number>;

/** 内訳明細書の 1 行。 */
export interface BkDetailRow {
  key: string;
  cells: BkDetailCells;
  /** 帳簿の相手の名前（分からない額の行は空）。名前の欄は、空のときだけ直せる */
  party: string;
  /** 会社が足した行か */
  added: boolean;
  /** 会社が足した行の残り（帳簿の額から、足した行を引いたもの）の行か、小さい額をまとめた行か */
  rest: boolean;
}

/** 内訳明細書の 1 つの表（画面に出すもの）。 */
export interface BkDetailSheet {
  id: BkDetailId;
  rows: BkDetailRow[];
  /** 額の欄の合計 */
  totals: Record<string, number>;
  /** 空いている欄の数 */
  gaps: number;
}

/** 内訳明細書の、会社の答え。 */
export interface BkCorpDetails {
  /** 相手の名前ごとの、所在地・番号・関係 */
  parties: Record<string, BkDetailCells>;
  /** 帳簿から作った行に、会社が足した値 */
  fills: Partial<Record<BkDetailId, Record<string, BkDetailCells>>>;
  /** 会社が足した行 */
  rows: Partial<Record<BkDetailId, BkDetailCells[]>>;
}

// ---- 法人事業概況説明書 -----------------------------------------------------------------------------

/** 概況説明書の欄の形。`yes` は「はい・いいえ」（空なら「いいえ」）、`long` は長い文、`time` は `HH:MM`。 */
export type BkOverviewKind = 'yes' | 'text' | 'long' | 'count' | 'percent' | 'yen' | 'pick' | 'time';

/** 概況説明書の欄の 1 つ。 */
export interface BkOverviewField {
  group: BkOverviewGroup;
  label: string;
  kind: BkOverviewKind;
  max?: number;
  options?: Record<string, string>;
  /** その年度だけの答え（次の年度に引き継がない） */
  yearly?: true;
}

/** 概況説明書の欄のまとまり。 */
export const BK_OVERVIEW_GROUPS = {
  summary: '当期の営業成績', business: '事業', people: '年度末に働いている人', keeping: '経理', pc: 'PC と電子帳簿', trade: '販売と決済日', changes: 'この年度に変わったこと', overseas: '海外との取引', advisor: '税理士が関わっているとき',
} as const;
/** 概況説明書の欄のまとまりの名前。 */
export type BkOverviewGroup = keyof typeof BK_OVERVIEW_GROUPS;

const of = (group: BkOverviewGroup) => (label: string, kind: BkOverviewKind, o: Partial<BkOverviewField> = {}): BkOverviewField => ({ group, label, kind, ...o });
const [biz, ppl, keep, pc, trade, change, sea, adv] = (['business', 'people', 'keeping', 'pc', 'trade', 'changes', 'overseas', 'advisor'] as const).map(of) as [ReturnType<typeof of>, ReturnType<typeof of>, ReturnType<typeof of>, ReturnType<typeof of>, ReturnType<typeof of>, ReturnType<typeof of>, ReturnType<typeof of>, ReturnType<typeof of>];
const KEEPER = { '1': '親族（代表者の本人を含む）', '2': '他人' };

/** 概況説明書の、会社に聞く欄。帳簿から分かる欄は、答えが空なら帳簿の値を使う。 */
export const BK_OVERVIEW_FIELDS = {
  summary: of('summary')('営業成績の概要（影響のあったこと・方針を変えたこと）', 'long', { max: 240, yearly: true }),
  business: biz('事業の内容', 'long', { max: 120 }), trade: biz('業の名前（「小売」なら「小売業」の形になります）', 'text', { max: 20 }), homepage: biz('ホームページのアドレス', 'text', { max: 60 }),
  branches: biz('国内の支店・営業所・工場などの数', 'count', { max: 3 }), subsidiaries: biz('国内の子会社の数', 'count', { max: 3 }),
  side1: biz('兼業の種目 1', 'text', { max: 20 }), sideRate1: biz('売上に占める割合（%）', 'percent'), side2: biz('兼業の種目 2', 'text', { max: 20 }), sideRate2: biz('売上に占める割合（%）', 'percent'), side3: biz('兼業の種目 3', 'text', { max: 20 }), sideRate3: biz('売上に占める割合（%）', 'percent'),
  special: biz('同じ業種の会社と違うところ', 'long', { max: 200 }), equipment: biz('主な設備（名前・用途・大きさ・台数・広さなど）', 'long', { max: 400 }),
  officers: ppl('常勤の役員の数', 'count', { max: 4 }), job1: ppl('職種 1（事務員・販売員・技術者など）', 'text', { max: 20 }), jobCount1: ppl('その人数', 'count', { max: 5 }), job2: ppl('職種 2', 'text', { max: 20 }), jobCount2: ppl('その人数', 'count', { max: 5 }),
  job3: ppl('職種 3', 'text', { max: 20 }), jobCount3: ppl('その人数', 'count', { max: 5 }), job4: ppl('職種 4', 'text', { max: 20 }), jobCount4: ppl('その人数', 'count', { max: 5 }), family: ppl('代表者の家族の数（代表者を除く）', 'count', { max: 6 }), partTime: ppl('アルバイトの数', 'count', { max: 6 }),
  wage: ppl('賃金の決め方', 'pick', { options: { '1': '固定', '2': '歩合', '3': '固定と歩合' } }), housing: ppl('社宅か寮がある', 'yes'), familySalary: ppl('給料と賞与のうち、代表者の家族の分（円。役員の報酬を除く）', 'yen', { yearly: true }), familyWages: ppl('売上原価の賃金のうち、代表者の家族の分（円）', 'yen', { yearly: true }),
  cashKeeper: keep('現金を管理する人', 'text', { max: 30 }), cashRelation: keep('現金を管理する人と代表者の関係', 'pick', { options: KEEPER }), bankKeeper: keep('通帳を管理する人', 'text', { max: 30 }), bankRelation: keep('通帳を管理する人と代表者の関係', 'pick', { options: KEEPER }),
  taxSalary: keep('源泉徴収: 給与を払った', 'yes'), taxFees: keep('源泉徴収: 個人への報酬・料金を払った', 'yes'), taxInterest: keep('源泉徴収: 利子を払った', 'yes'), taxDividend: keep('源泉徴収: 配当を払った', 'yes', { yearly: true }), taxForeign: keep('源泉徴収: 海外に住む人か会社に払った', 'yes'), taxRetirement: keep('源泉徴収: 退職金を払った', 'yes', { yearly: true }),
  audit: keep('経理の社内監査をしている', 'yes'), auditSheet: keep('使っているチェックシートの名前', 'text', { max: 20 }), ledgers: keep('M2Office のほかに付けている帳簿（「、」で区切る）', 'long', { max: 200 }),
  windows: pc('Windows を使っている', 'yes'), mac: pc('Mac を使っている', 'yes'), linux: pc('Linux を使っている', 'yes'), os: pc('そのほかの OS', 'text', { max: 20 }), usePayroll: pc('給与の管理に使っている', 'yes'), useStock: pc('在庫・販売の管理に使っている', 'yes'), useProduction: pc('生産の管理に使っている', 'yes'),
  mail: pc('メールソフトの名前', 'text', { max: 20 }), excellent: pc('優良な電子帳簿の要件を満たし、届出を出している', 'yes'), scanner: pc('受け取った書類をスキャナ保存している', 'yes'),
  ecSales: trade('インターネットで売っている', 'yes'), ecPurchase: trade('インターネットで仕入れている', 'yes'), ecCost: trade('インターネットで経費の買い物をしている', 'yes'), ownShop: trade('自社のホームページで売っている', 'yes'), otherShop: trade('ほかの会社のホームページで売っている', 'yes'),
  salesClose: trade('売上の締切日', 'text', { max: 20 }), salesPay: trade('売上の決済日', 'text', { max: 20 }), purchaseClose: trade('仕入の締切日', 'text', { max: 20 }), purchasePay: trade('仕入の決済日', 'text', { max: 20 }), outsourceClose: trade('外注費の締切日', 'text', { max: 20 }), outsourcePay: trade('外注費の決済日', 'text', { max: 20 }),
  salaryClose: trade('給料の締切日', 'text', { max: 20 }), salaryPay: trade('給料の支給日', 'text', { max: 20 }), opens: trade('営業を始める時刻', 'time'), closes: trade('営業を終える時刻', 'time'), weekly: trade('定休日（毎週の曜日。「土日」など）', 'text', { max: 3 }), monthly: trade('定休日（毎月の日）', 'text', { max: 8 }),
  union1: trade('入っている組合や団体 1', 'text', { max: 20 }), unionRole1: trade('その役職', 'text', { max: 10 }), union2: trade('入っている組合や団体 2', 'text', { max: 20 }), unionRole2: trade('その役職', 'text', { max: 10 }),
  holders: change('株主か持ち株の数が変わった', 'yes', { yearly: true }), delivery: change('その変わったことは「株式交付」による', 'yes', { yearly: true }), officersChanged: change('役員か、役員の報酬の額が変わった', 'yes', { yearly: true }),
  importFrom: sea('輸入の相手の国', 'text', { max: 20 }), importGoods: sea('輸入した主な商品', 'text', { max: 20 }), importAmount: sea('輸入の額（百万円）', 'count', { max: 9, yearly: true }), exportTo: sea('輸出の相手の国', 'text', { max: 20 }), exportGoods: sea('輸出した主な商品', 'text', { max: 20 }), exportAmount: sea('輸出の額（百万円）', 'count', { max: 9, yearly: true }),
  seaFee: sea('海外との手数料の取引がある', 'yes'), seaRoyalty: sea('海外とのロイヤルティーの取引がある', 'yes'), seaService: sea('海外との役務の提供の取引がある', 'yes'), seaSecurities: sea('海外との証券の売買がある', 'yes'), seaLoan: sea('海外との金銭の貸借がある', 'yes'), seaProperty: sea('海外との不動産の売買がある', 'yes'), seaOther: sea('海外とのそのほかの取引', 'text', { max: 20 }),
  seaBranches: sea('海外の支店の数', 'count', { max: 3 }), seaCountry1: sea('主な海外の支店の国 1', 'text', { max: 20 }), seaStaff1: sea('その従業員の数', 'count', { max: 3 }), seaCountry2: sea('主な海外の支店の国 2', 'text', { max: 20 }), seaStaff2: sea('その従業員の数', 'count', { max: 3 }),
  seaSubs: sea('海外の子会社の数', 'count', { max: 3 }), seaSubsHalf: sea('そのうち、出資が 50% 以上の数', 'count', { max: 2 }), seaSub1: sea('主な海外の子会社 1', 'text', { max: 20 }), seaRate1: sea('出資の割合（%）', 'count', { max: 3 }), seaSub2: sea('主な海外の子会社 2', 'text', { max: 20 }), seaRate2: sea('出資の割合（%）', 'count', { max: 3 }),
  advisor: adv('税理士の名前', 'text', { max: 30 }), advisorAddress: adv('事務所の所在地', 'text', { max: 60 }), advisorPhone: adv('事務所の電話番号', 'text', { max: 20 }), advReturn: adv('申告書の作成', 'yes'), advAttend: adv('調査の立ち会い', 'yes'), advAsk: adv('税務の相談', 'yes'), advStatements: adv('決算書の作成', 'yes'),
  advSlips: adv('伝票の整理', 'yes'), advSub: adv('補助簿の記帳', 'yes'), advLedger: adv('総勘定元帳の記帳', 'yes'), advWithhold: adv('源泉徴収の事務', 'yes'),
} as const satisfies Record<string, BkOverviewField>;

/** 概況説明書の欄の名前。 */
export type BkOverviewId = keyof typeof BK_OVERVIEW_FIELDS;

/** 欄の定義を、共通の形で引く。 */
export const bkOverviewField = (id: BkOverviewId): BkOverviewField => BK_OVERVIEW_FIELDS[id];

/** 概況説明書の、会社の答え。 */
export interface BkCorpOverview {
  /** 欄の答え。「はい」は `1`、「いいえ」は `2`。空の欄は持たない */
  values: Partial<Record<BkOverviewId, string>>;
  /** 給与をつないでいない会社が入れる、月ごとの源泉徴収税額（円）と、給与を払った人数 */
  months: Record<string, { tax?: number; staff?: number }>;
  /** 会社が、この年度の中身を確かめたか */
  checked: boolean;
}

/** 概況説明書の、画面に出すもの。 */
export interface BkOverviewView {
  /** 帳簿から作った、主要科目と月別の表 */
  sheets: BkReturnSheet[];
  /** 帳簿と設定から分かった値（答えが空のときに使う） */
  autos: Partial<Record<BkOverviewId, string>>;
  /** 月ごとの、帳簿から分かった源泉徴収税額と人数 */
  months: { month: string; tax: number | null; staff: number | null }[];
}
