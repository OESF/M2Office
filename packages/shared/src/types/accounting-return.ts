/**
 * @file 申告（仕様書 第58.19節）の型。消費税と地方消費税の確定申告と、どの申告書でも使う形。法人税は `accounting-corporate.ts`。
 *
 * 申告書の欄は「付表と欄の番号」で呼ぶ（`1-3` の `5-1` の A 欄など）。番号は、国税庁の申告書の丸囲みの数字と同じ。
 */

/** 還付を受ける口座。銀行などか、ゆうちょ銀行のどちらか。 */
export interface BkRefundAccount {
  kind: 'bank' | 'post';
  /** 金融機関の名前と区分（1 銀行・2 金庫・3 組合・4 農協・5 漁協） */
  bank: string;
  bankKind: 1 | 2 | 3 | 4 | 5;
  /** 店の名前と区分（1 本店・2 支店・3 本所・4 支所・5 出張所） */
  branch: string;
  branchKind: 1 | 2 | 3 | 4 | 5;
  /** 預金の種類（1 普通・2 当座） */
  deposit: 1 | 2;
  /** 口座の番号。ゆうちょ銀行は、記号（5 桁）と番号（8 桁まで） */
  number: string;
  symbol: string;
}

/** 申告書に書く会社の情報。ほかの申告書でも使う。 */
export interface BkFiler {
  /** 税務署の番号（5 桁） */
  taxOffice: string;
  /** e-Tax の利用者識別番号（16 桁）。暗証番号は預からない */
  etaxId: string;
  /** 法人番号（13 桁） */
  corporateNumber: string;
  name: string;
  nameKana: string;
  postalCode: string;
  address: string;
  phone: string;
  representative: string;
  representativeKana: string;
  refund: BkRefundAccount | null;
}

/** 申告書の計算に、まだ対応していないもの。1 つでもあれば、申告書を作らない。 */
export const BK_CT_SPECIALS = {
  import: '輸入した物の消費税を、税関に納めた',
  recovered: '前に貸倒れにした売掛金を、回収した',
  housing: '人が住むための建物を、貸すために買った',
  switched: '前の年度は免税で、この年度から課税になった',
  short: '課税期間を 3 か月か 1 か月にする届出を出している',
  securities: '株や社債などの有価証券を売った',
  adjust: '2 つ前の年度に 100 万円以上の資産を買い、そのあと課税売上の割合が大きく変わった',
} as const;

/** 消費税の申告書の計算に、まだ対応していないものの名前。 */
export type BkCtSpecial = keyof typeof BK_CT_SPECIALS;

/** 消費税の申告の、会社の答え。 */
export interface BkCtAnswers {
  /** 基準期間（2 つ前の年度）の課税売上高（税抜の円）。帳簿にあれば、それを使う */
  baseSales: number | null;
  /** 基準期間が無い（設立から 2 つめまでの年度） */
  noBase: boolean;
  /** この年度に設立した会社の、設立の日（課税期間の始まり） */
  foundedOn: string | null;
  specials: BkCtSpecial[];
  /** 対応していないものが無いことを確かめたか */
  checked: boolean;
  /** 申告の期限を 1 か月延ばす届出を出してあるか */
  extended: boolean;
  /** 出した日と、出したときの欄の値 */
  filed: { on: string; boxes: Record<string, number> } | null;
  /** 還付の明細書の答え。戻る申告のときだけ使う */
  refund?: BkCtRefund;
}

/** 「消費税の還付申告に関する明細書」（第58.30.12節）の、会社の答え。空なら帳簿から出したものを使う。 */
export interface BkCtRefund {
  /** 主な理由。`null` なら帳簿から決める */
  export: boolean | null;
  invest: boolean | null;
  /** その他の理由の文（60 字まで） */
  other: string | null;
  /** この期間の特殊事情（200 字まで） */
  note: string;
  /** 輸出で使った税関と、通関業者 */
  customs: string;
  broker: string;
  brokerAddress: string;
  /** 相手ごとの、住所と登録番号（T を除いた 13 桁） */
  parties: Record<string, { address?: string; number?: string }>;
}

/** 還付の明細書の答えの既定。 */
export const DEFAULT_CT_REFUND: BkCtRefund = { export: null, invest: null, other: null, note: '', customs: '', broker: '', brokerAddress: '', parties: {} };

/** 還付の明細書に書く相手。 */
export interface BkRefundParty {
  id: string;
  name: string;
  address: string;
  number: string;
  /** 仕入れか固定資産の相手（登録番号の欄がある） */
  buys: boolean;
  /** 住所（仕入れの相手は登録番号でもよい）が足りない */
  needs: boolean;
}

/** 消費税の申告の答えの既定。 */
export const DEFAULT_CT_ANSWERS: BkCtAnswers = { baseSales: null, noBase: false, foundedOn: null, specials: [], checked: false, extended: false, filed: null };

/** 申告書の 1 行。A は軽減税率（6.24%）、B は標準税率（7.8%）、C は合計。1 つの額だけの行は C に入れる。食料品（0.78%）の列がある様式は `cells` に 4 つの列を持つ。 */
export interface BkReturnRow {
  no: string;
  label: string;
  a: number | null;
  b: number | null;
  c: number | null;
  /** 額のほかの値（割合など） */
  text?: string;
  /** どう計算したか */
  how: string;
  /** 列の多い様式（{@link BkReturnSheet.cols} のあるもの）の、列ごとの値 */
  cells?: (number | string | null)[];
}

/** 申告書の 1 枚。 */
export interface BkReturnSheet {
  id: string;
  title: string;
  /** 税率ごとの 3 つの列があるか */
  split: boolean;
  /** 列の多い様式の、列の名前 */
  cols?: string[];
  rows: BkReturnRow[];
}

/** 帳簿から集めた額。どの科目の、どの税率の行から来たか。 */
export interface BkReturnSource {
  label: string;
  accountId: string;
  rate: number;
  /** 税込の額 */
  amount: number;
  /** 行の数 */
  count: number;
}

/** 申告の画面に出すもの。 */
export interface BkReturnView {
  from: string;
  to: string;
  years: string[];
  /** この年度に設立した会社か（設立の日を聞く） */
  founded: boolean;
  /** 免税の会社（申告は要らない） */
  exempt: boolean;
  rule: 'general' | 'simple' | null;
  /** 計算できないわけ。空でなければ、申告書を作らない */
  stop: string;
  /** ファイルを作る前に、残っていること */
  todo: string[];
  /** e-Tax に読み込むファイルを、まだ作れないわけ。空なら作れる（第58.30.5節） */
  noFile: string;
  notes: string[];
  /** 期限（`YYYY-MM-DD`。土日と祝日は次の日） */
  due: string;
  sheets: BkReturnSheet[];
  sources: BkReturnSource[];
  /** 納める額（マイナスは戻る額） */
  total: { national: number; local: number; sum: number } | null;
  /** 帳簿から分かった、基準期間の課税売上高 */
  baseFromBooks: number | null;
  /** 中間に納めた額（決算の答えから） */
  interim: { national: number; local: number };
  /** 簡易課税の、売上の科目ごとの事業の種類 */
  kinds: { accountId: string; kind: number }[];
  /** 出した後に、欄の値が変わったか */
  changed: boolean;
  /** 還付の明細書（戻る申告のときだけ）。理由と、書く相手 */
  refund: { reasons: { export: boolean; invest: boolean; other: string }; exports: boolean; parties: BkRefundParty[] } | null;
  answers: BkCtAnswers;
  filer: BkFiler;
  /** 会社の情報で、足りないところ */
  filerGaps: string[];
  offices: { code: string; name: string }[];
}

/** 申告のファイルの形。 */
export const BK_RETURN_FORMATS = { xtx: 'e-Tax に読み込むファイル（.xtx）', pdf: '控え（PDF）' } as const;

/** 申告のファイルの形の名前。 */
export type BkReturnFormat = keyof typeof BK_RETURN_FORMATS;

/** 簡易課税の事業の種類（1〜6）と、みなし仕入率（%）。 */
export const BK_SIMPLE_KINDS = [
  { kind: 1, rate: 90, label: '卸売業' }, { kind: 2, rate: 80, label: '小売業・農林漁業（飲食料品）' }, { kind: 3, rate: 70, label: '製造業・建設業・農林漁業' },
  { kind: 4, rate: 60, label: '飲食店・そのほか' }, { kind: 5, rate: 50, label: 'サービス業・運輸・通信・金融・保険' }, { kind: 6, rate: 40, label: '不動産業' },
] as const;

/** 欄の番号を、申告書と同じ丸囲みの数字にする（`5-1` は ⑤-1）。 */
export const bkBoxNo = (no: string): string => no && no.split('-').map((x, i) => {
  const n = Number(x);
  return i > 0 ? `-${x}` : String.fromCodePoint(n <= 20 ? 0x245f + n : n <= 35 ? 0x3250 + n - 20 : 0x32b0 + n - 35);
}).join('');
