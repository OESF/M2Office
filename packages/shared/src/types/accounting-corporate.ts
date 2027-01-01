/**
 * @file 法人税の申告（仕様書 第58.19.3節、ADR-0183）の型。法人税・地方法人税・防衛特別法人税を、1 つの申告書で出す。
 *
 * 地方税（都道府県民税・市区町村民税・事業税）の額は、法人税の申告書の明細（別表五(二)）に書くために計算する。地方税の申告書は別（eLTAX）。
 */

import type { BkIncentiveLaw } from './accounting-closing.js';
import type { BkCorpDetails, BkCorpOverview, BkDetailSheet, BkOverviewView } from './accounting-details.js';
import type { BkFiler, BkReturnSheet } from './accounting-return.js';

/** 税の種類ごとの額。法人税等は国の 3 つの税の合計、事業税には特別法人事業税を含む。 */
export interface BkLevies { corporate: number; prefecture: number; city: number; business: number }

/** 税の種類の呼び方。 */
export const BK_LEVY_LABELS: Record<keyof BkLevies, string> = { corporate: '法人税・地方法人税・防衛特別法人税', prefecture: '都道府県民税', city: '市区町村民税', business: '事業税・特別法人事業税' };

/** 0 だけの額。 */
export const BK_NO_LEVIES: BkLevies = { corporate: 0, prefecture: 0, city: 0, business: 0 };

/** 法人税の申告書の計算に、まだ対応していないもの。1 つでもあれば、申告書を作らない。 */
export const BK_CORP_SPECIALS = {
  form: '株式会社・有限会社ではない（合同会社・医療法人・一般社団法人など）',
  credit: '研究・地域の雇用・半導体や脱炭素の設備などの、税額控除か特別償却を使う（賃上げの控除は下の欄で、中小企業の設備の特例は決算の固定資産で使えます）',
  dividend: '株の配当か、投資信託の分配金を受け取った',
  securities: '株・投資信託・暗号資産を持っているか、この年度に売った',
  foreign: '外国に税金を納めた。外貨の預金や債権がある。国外の関係会社と取引した',
  group: '資本金 5 億円以上の会社などの 100% の子会社である。100% の親子か兄弟の会社と取引した',
  reserve: '圧縮記帳・引当金・準備金を使う',
  equity: '減資をした。自分の会社の株を買った。資本準備金から配当した',
  reorganize: '合併・分割・解散をした',
} as const;

/** 法人税の申告書の計算に、まだ対応していないものの名前。 */
export type BkCorpSpecial = keyof typeof BK_CORP_SPECIALS;

/** 株主の続き柄（別表二の番号）。 */
export const BK_SHAREHOLDER_RELATIONS: Record<string, string> = {
  '01': '本人', '02': '配偶者', '03': '父', '04': '母', '05': '義父', '06': '義母', '07': '長男', '08': '次男', '09': '三男', '10': '長女', '11': '次女', '12': '三女', '13': '子', '14': '孫', '15': '祖父', '16': '祖母', '17': '兄弟', '18': '姉妹', '90': 'その他',
};

/** 株主の 1 人。 */
export interface BkShareholder {
  name: string;
  address: string;
  /** 家族や、その人が持つ会社は、同じ番号にする（1 から） */
  group: number;
  relation: string;
  shares: number;
  /** ほかの会社に支配されていない法人の株主か（別表二の 19 の欄に書く） */
  company: boolean;
}

/** 寄附金の区分。`designated` は国・地方公共団体と財務大臣の指定、`public` は特定公益増進法人、`npo` は認定 NPO 法人など。 */
export const BK_DONATION_KINDS = { other: 'そのほか（町内会・神社・政治団体など）', designated: '国・自治体・財務大臣が指定したもの', public: '公益法人・学校法人・社会福祉法人・日本赤十字社など', npo: '認定 NPO 法人（特例認定を除く）' } as const;

/** 寄附の 1 件。 */
export interface BkDonation { on: string; to: string; address: string; purpose: string; kind: keyof typeof BK_DONATION_KINDS; amount: number }

/** 前の年度から続く税金と、税務だけの差（前の年度の別表五(一)・五(二)の終わりの額）。 */
export interface BkCorpOpening {
  /** まだ納めていない税金 */
  unpaid: BkLevies;
  /** 中間に納めすぎて、戻る税金 */
  refund: BkLevies;
  /** 戻る所得税（利息から引かれた分）と、赤字を前の年度に戻して返ってくる国の税金 */
  incomeTaxRefund: number;
  /** 帳簿と税務の差（別表五(一)の 3〜21 の行）。 */
  items: { label: string; amount: number }[];
}

/** 中間に納めた額の内訳。 */
export interface BkCorpInterim { national: number; local: number; defense: number; prefecture: number; city: number; business: number }

/** 賃上げの控除の、1 年度分の材料。`total` が `null` なら、帳簿の給料と賞与（役員の報酬を除く）を使う。 */
export interface BkWageYear {
  total: number | null;
  /** 役員の家族など（特殊の関係のある人）への給与。`total` から引く */
  relatives: number;
  /** ほかから補ってもらった額（助成金・出向先の負担など）。このうち雇用調整助成金などの雇用を守る助成金は `kept` */
  filled: number;
  kept: number;
}

/** 賃上げの税額控除（租税特別措置法 42 条の 12 の 5 の 2 項・3 項。第58.21.6節）の答え。 */
export interface BkCorpWages {
  use: boolean;
  now: BkWageYear;
  before: BkWageYear;
  /** 前の年度の月の数。帳簿から分からないときだけ入れる */
  beforeMonths: number | null;
  /** くるみん・えるぼし（2 段階目以上）などの認定がある */
  certified: boolean;
  /** 大きな会社に株を半分以上持たれておらず、条件に当てはまることを確かめた */
  checked: boolean;
  /** 前の年度までに引き切れなかった額（古い順） */
  carried: { from: string; to: string; amount: number }[];
}

/** 経営セーフティ共済の掛金（同 66 条の 11。第58.21.6節）の答え。 */
export interface BkCorpFund {
  /** この年度に払って費用にした掛金 */
  paid: number;
  /** 前に解約してから 2 年のうちに入り直した契約の掛金ではないことを確かめた */
  checked: boolean;
}

/**
 * 繰り越した欠損金の 1 年度分。`amount` は法人税の残り。
 *
 * 前の年度に戻した赤字は、法人税では繰り越せないが、事業税ではそのまま繰り越す。戻った法人税は、住民税の法人税割の計算で、次の年度からの法人税額から引く（第58.31.19節）。
 */
export interface BkCorpLoss {
  from: string;
  to: string;
  amount: number;
  /** 事業税の残り。法人税と同じなら無い */
  local?: number;
  /** 戻った法人税のうち、法人税割の計算でまだ引いていない額 */
  back?: number;
}

/** 赤字を戻す、前の年度の申告書の額（別表一の 1・13・12・38 と、次葉一の 57）。 */
export interface BkCarrybackYear { from: string; to: string; income: number; tax: number; withheld: number; local: number; defense: number }

/** 欠損金の繰戻しによる還付（法人税法 80 条。第58.31.19節）の答え。 */
export interface BkCorpCarryback {
  use: boolean;
  /** 前の年度に戻す額。`null` はいっぱいまで */
  amount: number | null;
  /** 前の年度の額。M2Office で申告していれば、初めから入る */
  before: BkCarrybackYear | null;
  /** 続けて青色申告をしていて、ほかの条件にも当てはまることを確かめた */
  checked: boolean;
}

/** 還付請求書の計算の結果。`paid` は戻すもとになる法人税、`refund` は戻る法人税、`local`・`defense` は一緒に戻る税の見込み。 */
export interface BkCarryback extends BkCarrybackYear { loss: number; used: number; paid: number; refund: number }

/** 法人税の申告の、会社の答え。 */
export interface BkCorpAnswers {
  /** 青色申告の承認を受けているか。選ぶまで `null` */
  blue: boolean | null;
  specials: BkCorpSpecial[];
  checked: boolean;
  /** 申告の期限を 1 か月延ばす届出を出してあるか */
  extended: boolean;
  /** 事業種目と、適用額明細書の業種の番号（2 桁） */
  business: string;
  industry: string;
  representativeAddress: string;
  /** 決算を確定した日（株主総会の日） */
  decidedOn: string | null;
  foundedOn: string | null;
  totalShares: number | null;
  shareholders: BkShareholder[];
  /** この年度の決算で決めた配当（別表一に書く。帳簿に載るのは次の年度） */
  dividend: number;
  donations: BkDonation[];
  /** 預金の利息（税の引かれる前）と、引かれた所得税 */
  withheld: { income: number; tax: number };
  /** 損金にならない税: 加算税・延滞税・地方税の延滞金・過怠税 */
  late: { additional: number; overdue: number; localOverdue: number; stamp: number };
  /** 繰り越した欠損金（古い順）。 */
  losses: BkCorpLoss[];
  opening: BkCorpOpening | null;
  interim: BkCorpInterim | null;
  /** ほかの足し引き。`keep` は、次の年度以後に戻る差（留保） */
  adjustments: { label: string; amount: number; sign: 'add' | 'sub'; keep: boolean }[];
  /** 東京 23 区だけの会社か（住民税がすべて都民税になる） */
  tokyo: boolean;
  /** 地方税の率を直した会社の、住民税のうち都道府県の分 */
  prefecture: number | null;
  /** 勘定科目内訳明細書と法人事業概況説明書の答え（第58.19.3.1節） */
  details: BkCorpDetails;
  overview: BkCorpOverview;
  /** 賃上げの税額控除と、経営セーフティ共済の掛金（第58.21.6節） */
  wages: BkCorpWages;
  fund: BkCorpFund;
  /** 赤字を前の年度に戻す（第58.31.19節） */
  carryback: BkCorpCarryback;
  /** 設備の税額控除の、前の年度に引き切れなかった額（1 年だけ繰り越せる。第58.31.19節） */
  equipment: Record<BkIncentiveLaw, number>;
  /** 出した日と、出したときの欄の値と、次の年度に引き継ぐもの */
  filed: { on: string; boxes: Record<string, number>; carry: BkCorpOpening; losses: BkCorpAnswers['losses']; /** 賃上げの控除の、引き切れなかった額 */ wages?: BkCorpWages['carried']; /** 設備の控除の、引き切れなかった額 */ equipment?: BkCorpAnswers['equipment'] } | null;
}

/** 法人税の申告の答えの既定。 */
export const DEFAULT_CORP_ANSWERS: BkCorpAnswers = {
  blue: null, specials: [], checked: false, extended: false, business: '', industry: '', representativeAddress: '', decidedOn: null, foundedOn: null, totalShares: null, shareholders: [], dividend: 0, donations: [],
  withheld: { income: 0, tax: 0 }, late: { additional: 0, overdue: 0, localOverdue: 0, stamp: 0 }, losses: [], opening: null, interim: null, adjustments: [], tokyo: false, prefecture: null,
  details: { parties: {}, fills: {}, rows: {} }, overview: { values: {}, months: {}, checked: false },
  wages: { use: false, now: { total: null, relatives: 0, filled: 0, kept: 0 }, before: { total: null, relatives: 0, filled: 0, kept: 0 }, beforeMonths: null, certified: false, checked: false, carried: [] }, fund: { paid: 0, checked: false }, carryback: { use: false, amount: null, before: null, checked: false }, equipment: { invest: 0, strengthen: 0 }, filed: null,
};

/** 決まり。株主と寄附の数は、申告書の 1 枚に入る数。 */
export const BK_CORP_LIMITS = { shareholders: 13, donations: 20, items: 12, adjustments: 4, losses: 10, wageYears: 5 } as const;

/** 業種の番号（適用額明細書の記載の手引。2026-12-20 に確かめた）。 */
export const BK_INDUSTRIES: Record<string, string> = {
  '01': '食料品製造業', '02': '製糸・紡績・ねん糸業', '03': '織物業', '04': 'ニット製造業', '05': '染色整理業', '06': 'その他の繊維工業', '07': '衣服・その他の繊維製品製造業', '08': '木材・木製品製造業',
  '09': '家具・装備品製造業', '10': 'パルプ・紙・紙製品製造業', '11': '新聞・出版・印刷業', '12': '化学工業', '13': '石油製品製造業', '14': '石炭製品製造業', '15': 'ゴム製品製造業', '16': '皮革・同製品製造業',
  '17': '窯業・土石製品製造業', '18': '鉄鋼業', '19': '非鉄金属製造業', '20': '金属製品製造業', '21': '機械製造業', '22': '産業用電気機械器具製造業', '23': '民生用電気機械器具・電球製造業', '24': '通信機械器具製造業',
  '25': '輸送用機械器具製造業', '26': '理化学機械器具等製造業', '27': '光学機械器具等製造業', '28': '時計・同部品製造業', '29': 'その他の製造業', '31': '飲食料品卸売業', '32': '繊維品卸売業', '33': '建築材料卸売業',
  '34': '家具・建具・じゅう器卸売業', '35': '医薬品・化粧品卸売業', '36': '機械器具卸売業', '37': '鉱物・金属材料卸売業', '38': '貿易業', '39': 'その他の卸売業', '41': '飲食料品小売業', '42': '織物小売業',
  '43': '衣服・身の回り品小売業', '44': '家具・建具・じゅう器小売業', '45': '医薬品・化粧品小売業', '46': '百貨店', '47': '趣味・娯楽用品等小売業', '49': 'その他の小売業', '51': '総合建設業',
  '52': '職別建設業（設備工事・電気工事を含む）', '61': '鉄道業', '62': '道路旅客運送業', '63': '道路貨物運送業', '64': '水運業', '65': '倉庫業', '66': '放送・電信・電話業', '67': '電気供給業',
  '68': 'ガス・熱供給業', '69': 'その他の運輸・水道業', '71': '対個人サービス業（洗濯・理美容・保育・介護など）', '72': '対事業所サービス業（広告・物品賃貸・情報サービスなど）', '73': '映画業', '74': '娯楽業',
  '75': 'その他のサービス業（土木建築サービス・医療保健など）', '76': '自動車修理業', '77': 'その他の修理業', '78': '料理・飲食店業', '79': '旅館業', '81': '農林業', '82': '漁業・水産養殖業', '83': '金属鉱業',
  '84': '石炭鉱業', '85': '原油・天然ガス鉱業', '86': '非金属鉱業', '87': '銀行・信託業', '88': 'その他の金融業', '89': '証券・商品取引業', '90': '保険・保険サービス業', '91': '不動産業',
  '99': 'その他の産業（教育・分類できないもの）',
};

/** 賃上げの控除の計算の結果（別表六(二十四)の形）。 */
export interface BkWageCredit {
  /** 比べる給与: この年度・前の年度（月の数をそろえた後） */
  pay: number;
  base: number;
  /** 増えた額と、その割合（小数 3 位まで。切り捨て） */
  up: number;
  ratio: number;
  /** 掛ける率（%）。届かなければ 0 */
  rate: number;
  /** 引ける額の上限（率を掛けた額）と、法人税額の 20% */
  limit: number;
  cap: number;
  /** この年度の分で引く額・繰り越した分で引く額・合計 */
  used: number;
  carriedUsed: number;
  total: number;
  /** 次の年度に繰り越す額 */
  next: { from: string; to: string; amount: number }[];
  /** 使えないわけ。空なら計算した */
  stop: string;
}

/** 設備の税額控除の、特例ごとの計算（別表六(十五)・六(二十三)の形）。 */
export interface BkEquipmentPart {
  /** 取得価額の合計・率（%）・掛けた額 */
  total: number;
  rate: number;
  limit: number;
  /** 前の年度から続く額 */
  carried: number;
  /** この年度の分で引く額・前の年度の分で引く額・次の年度に繰り越す額 */
  used: number;
  carriedUsed: number;
  next: number;
}

/** 設備の税額控除の計算の結果。`cap` は法人税額の 20%（2 つの特例を合わせた上限）。 */
export interface BkEquipmentCredit { cap: number; invest: BkEquipmentPart; strengthen: BkEquipmentPart; total: number }

/** 法人税の申告の画面に出すもの。 */
export interface BkCorpView {
  from: string;
  to: string;
  years: string[];
  founded: boolean;
  /** 計算できないわけ。空でなければ、申告書を作らない */
  stop: string;
  /** e-Tax のファイルを作る前に、残っていること */
  todo: string[];
  notes: string[];
  due: string;
  sheets: BkReturnSheet[];
  /** 勘定科目内訳明細書（行があるものと、行を足せるもの）と、法人事業概況説明書 */
  details: BkDetailSheet[];
  overview: BkOverviewView;
  /** 納める額（マイナスは戻る額）。`sum` は国の 3 つの税の合計 */
  total: { corporate: number; local: number; defense: number; sum: number } | null;
  /** 地方税の額（中間を引く前。申告書は別） */
  levies: BkLevies | null;
  /** 帳簿から分かった額 */
  books: { interim: number; fines: number; capital: number; reserve: number; interest: number; carriedLoss: number; /** 寄附金の科目の仕訳 */ donations: BkDonation[]; /** 従業員の給料と賞与の、この年度と前の年度の額（会社の合計） */ wages: { now: number; before: number; beforeMonths: number } };
  /** 前の年度の額を、前の年度の申告から写したか */
  carried: boolean;
  /** 地方税の率を直した会社か（都道府県の分を聞く） */
  customLocal: boolean;
  changed: boolean;
  answers: BkCorpAnswers;
  /** 賃上げの控除の計算。使えない・使わないときは `null` */
  wages: BkWageCredit | null;
  /** 設備の税額控除の計算。使わないときは `null` */
  equipment: BkEquipmentCredit | null;
  /** この年度の赤字（欠損金額）。黒字なら 0 */
  loss: number;
  /** 赤字を前の年度に戻す計算。使わないときは `null` */
  carryback: BkCarryback | null;
  filer: BkFiler;
  filerGaps: string[];
  offices: { code: string; name: string }[];
}

/** 法人税の申告のファイルの形。 */
export const BK_CORP_FORMATS = { xtx: 'e-Tax に読み込むファイル（.xtx）', csv: '決算書（e-Tax に足す CSV）', refund: '還付請求書（.xtx）', pdf: '控え（PDF）' } as const;

/** 法人税の申告のファイルの形の名前。 */
export type BkCorpFormat = keyof typeof BK_CORP_FORMATS;
