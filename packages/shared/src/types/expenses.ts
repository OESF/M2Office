/**
 * @file 経費の精算（内蔵の拡張。仕様書 第57章）の型と決まり。
 *
 * 従業員が立て替えたお金を 1 件ずつ持つ。立て替えた人は、アカウントを持つ人（`user`）か、人事の台帳にいる人（`employee`）。
 * 人が決めるのは、経費の担当の確定だけである（第57.2節）。振込と会計への直接の書き込みは行わない。
 */

/** 経費の精算の拡張機能の ID。 */
export const EXPENSES_EXTENSION_ID = 'expenses';

/** 費目の性質。`transport` は区間の欄を、`meal` は相手と人数の欄を出す。 */
export type ExpenseCategoryKind = 'transport' | 'lodging' | 'meal' | 'goods' | 'other';

/** 費目（会社が変えられる。第57.5節・第57.8.1節）。 */
export interface ExpenseCategory {
  id: string;
  label: string;
  /** 会計に渡すときの借方の勘定科目 */
  account: string;
  kind: ExpenseCategoryKind;
}

/** 既定の費目。 */
export const DEFAULT_EXPENSE_CATEGORIES: ExpenseCategory[] = [
  { id: 'transport', label: '交通費', account: '旅費交通費', kind: 'transport' },
  { id: 'lodging', label: '宿泊', account: '旅費交通費', kind: 'lodging' },
  { id: 'meeting', label: '会議・飲食', account: '会議費', kind: 'meal' },
  { id: 'entertainment', label: '接待', account: '交際費', kind: 'meal' },
  { id: 'supplies', label: '消耗品', account: '消耗品費', kind: 'goods' },
  { id: 'communication', label: '通信・送料', account: '通信費', kind: 'other' },
  { id: 'other', label: 'その他', account: '雑費', kind: 'other' },
];

/** 経費の精算の会社の設定。既定は切り。 */
export interface ExpensesSettings {
  enabled: boolean;
  /** 経費の担当（確かめて確定する人）。空なら会社の管理者（Q-530） */
  officerUserIds: string[];
  categories: ExpenseCategory[];
  /** 会計に渡すときの貸方の勘定科目 */
  creditAccount: string;
  /** 1 万円未満の少額特例を使う会社か（帳簿だけで仕入税額控除ができる。第57.8.1節） */
  smallAmountRule: boolean;
  /** 車の 1 km あたりの額（円）。0 なら距離から計算しない */
  carRate: number;
  /** 返し方。`payroll` でも、給与を M2Office で確定していない会社と、次の給与の対象にならない人は一覧で支払う（第57.8.0節） */
  payout: 'payroll' | 'list';
  /** 締め日（31 は月末）。`null` なら、人事・給与を使う会社は給与の締め日、ほかは月末 */
  closingDay: number | null;
  scan: ExpenseScanSettings;
}

/** 紙の原本を捨てられるスキャナ保存（第57.9.1節）の設定。会社の管理者が、3 つを確かめて入れる。クラウド版だけで働く。 */
export interface ExpenseScanSettings {
  enabled: boolean;
  /** 使い始めた日時。これより前の領収書には使わない */
  since: string | null;
  /** 使い始めた管理者の ID */
  by: string | null;
}

/** 経費の精算の会社の設定の既定。 */
export const DEFAULT_EXPENSES_SETTINGS: ExpensesSettings = {
  enabled: false, officerUserIds: [], categories: DEFAULT_EXPENSE_CATEGORIES, creditAccount: '未払金', smallAmountRule: false, carRate: 0,
  payout: 'payroll', closingDay: null, scan: { enabled: false, since: null, by: null },
};

/** 経費の決まり。 */
export const EXPENSE_LIMITS = {
  amountMax: 10_000_000,
  payeeChars: 80,
  noteChars: 200,
  placeChars: 40,
  attendeesChars: 100,
  reasonChars: 200,
  categoryMax: 20,
  accountChars: 24,
  /** 領収書 1 枚の大きさ（バイト） */
  receiptBytes: 10 * 1024 * 1024,
  /** 画面が送る領収書の長い辺（画素）。A4 を 200 dpi で読める大きさより大きい（第57.9節） */
  receiptLongSide: 4096,
  /** スキャナ保存で要る画像の細かさ（A4 を 200 dpi で読み取った画素の数。第57.9.1節） */
  scanLongSide: 2338,
  scanShortSide: 1654,
  /** スキャナ保存で、領収書の日付から入れられる期限（か月と営業日。Q-538） */
  scanMonths: 2,
  scanBusinessDays: 7,
  /** 登録の QR が使える日数 */
  inviteDays: 7,
  /** 使わなければスマホの登録が切れる日数 */
  phoneIdleDays: 90,
  /** 退職日から入れられる日数（Q-534） */
  afterLeavingDays: 30,
  /** アカウントの無い人が 1 日に入れられる件数 */
  perPersonDaily: 50,
  /** アカウントの無い人の読み取りと運賃の調べ（1 時間に） */
  phoneAiPerHour: 60,
  /** この日数より前の経費に「日付が古い」の印を付ける */
  oldDays: 93,
  /** 確定したものを残す年数・出していない下書きを残す日数（第57.9節） */
  keepYears: 10,
  draftKeepDays: 365,
  /** 一度に書き出せる件数・領収書のまとめに入れられる大きさ（バイト） */
  exportMax: 5000,
  zipBytes: 300 * 1024 * 1024,
  /** 締め日の何日前から知らせるか */
  remindDays: 3,
  /** 1 人が入れられる定期の数・1 つの定期の駅の数 */
  passes: 3,
  passStations: 80,
} as const;

/** 経費の状態。`withdrawn` は、一度出したものの取り下げ。 */
export type ExpenseStatus = 'draft' | 'submitted' | 'returned' | 'confirmed' | 'paid' | 'withdrawn';

/** 状態の名前。 */
export const EXPENSE_STATUS_LABELS: Record<ExpenseStatus, string> = {
  draft: '下書き', submitted: '確認待ち', returned: '差し戻し', confirmed: '確定', paid: '精算済み', withdrawn: '取り下げ',
};

/** 額の出どころ（第57.6.1節）。 */
export type ExpenseFareSource = 'provider' | 'history' | 'ai' | 'manual' | 'receipt' | 'distance';

/** 出どころの名前。 */
export const EXPENSE_FARE_SOURCE_LABELS: Record<ExpenseFareSource, string> = {
  provider: '運賃のサービス', history: '前と同じ', ai: '目安（AI の調べ）', manual: '本人の入力', receipt: '領収書', distance: '距離から計算',
};

/** 交通費の区間。 */
export interface ExpenseRoute {
  from: string;
  to: string;
  via: string;
  roundTrip: boolean;
  mode: 'transit' | 'car';
  /** 片道の運賃（円）。分からなければ `null` */
  oneWay: number | null;
  /** 車の距離（km。片道） */
  distanceKm: number | null;
}

/** 税率ごとの額（税込）。税率は法令の表（第15.1.1.1節）にあるもの。0 は対象外。 */
export interface ExpenseTaxLine {
  rate: number;
  amount: number;
}

/** 点検の印（決まったプログラムが付ける。第57.5節・第57.6.4節）。 */
export type ExpenseFlagKind = 'same-receipt' | 'duplicate' | 'same-route' | 'no-receipt' | 'amount-differs' | 'estimate' | 'old' | 'negative' | 'rule' | 'pass';

/** 印の名前。 */
export const EXPENSE_FLAG_LABELS: Record<ExpenseFlagKind, string> = {
  'same-receipt': '同じ領収書の申請があります', duplicate: '日付・支払先・額が同じ申請があります', 'same-route': '同じ日に同じ区間の申請があります',
  'no-receipt': '領収書がありません', 'amount-differs': '額が領収書の読み取りと違います', estimate: '運賃は目安です', old: '日付が 3 か月より前です', negative: 'マイナスの額です',
  rule: '会社の決まりに合わないところがあります', pass: '定期の区間と重なっています',
};

/** 規程・定期の区間と合わない所（第57.5.1節・第57.6.4節）。 */
export interface ExpenseCheckNote {
  kind: 'rule' | 'pass';
  text: string;
  /** 根拠の文（規程の文をそのまま。定期なら空） */
  quote: string;
  /** 規程の名前と条（定期なら空） */
  source: string;
}

/** 規程から読み取った経費の決まり（第57.5.1節）。 */
export interface ExpenseRule {
  kind: 'max' | 'deadline' | 'receipt' | 'approval';
  /** 当てはまる費目。空ならすべて */
  categoryIds: string[];
  amount: number | null;
  /** 領収書・承認の決まりで、ちょうどの額を含まない（「1 万円を超える場合」） */
  over: boolean;
  per: 'item' | 'person' | 'night';
  days: number | null;
  months: number | null;
  /** 翌月の何日までか（28 以上は月末） */
  nextMonthDay: number | null;
  /** 役職・地域などの条件。プログラムでは確かめられないので、言葉のまま見せる */
  condition: string;
  quote: string;
  source: string;
}

/** 規程から読み取った決まりの様子（経費の担当の設定に出す）。 */
export interface ExpenseRulesView {
  rules: { text: string; quote: string; source: string }[];
  readAt: string | null;
  /** 最後の読み取りがうまくいかなかったわけ */
  error: string;
}

/** 定期の区間（第57.6.4節）。 */
export interface ExpensePass {
  from: string;
  to: string;
  via: string;
  /** 起点から終点までの駅（推論が並べ、本人が直せる） */
  stations: string[];
  /** 期限（YYYY-MM-DD）。無ければ `null` */
  until: string | null;
}

/** 立て替えた人。 */
export interface ExpensePerson {
  kind: 'user' | 'employee';
  id: string;
  name: string;
}

/** 経費 1 件。 */
export interface ExpenseItem {
  id: string;
  person: ExpensePerson;
  /** 入れた人（本人か、代わりに入れた社員）。`self` は本人のスマホ */
  enteredBy: { kind: 'user' | 'self'; id: string; name: string };
  date: string | null;
  categoryId: string;
  amount: number | null;
  payee: string;
  note: string;
  /** 相手と人数（飲食・接待） */
  attendees: string;
  /** 適格請求書発行事業者の登録番号（`T` と 13 桁）。無ければ空 */
  invoiceNumber: string;
  taxLines: ExpenseTaxLine[];
  route: ExpenseRoute | null;
  amountSource: ExpenseFareSource;
  /** 出どころの補い（前に使った日・出典の URL など） */
  sourceNote: string;
  status: ExpenseStatus;
  returnReason: string;
  flags: ExpenseFlagKind[];
  /** 規程・定期の区間と合わない所 */
  checks: ExpenseCheckNote[];
  receipt: ExpenseReceipt | null;
  submittedAt: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  paidAt: string | null;
  /** 給与で返したときの支給月（YYYY-MM）。一覧で支払ったら `null` */
  payMonth: string | null;
  /** 会計の形で書き出した日時 */
  exportedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 領収書の画像（第57.9節）。 */
export interface ExpenseReceipt {
  id: string;
  kind: 'png' | 'jpeg' | 'webp' | 'pdf';
  bytes: number;
  sha256: string;
  /** 読み取れた額。読めなければ `null` */
  readAmount: number | null;
  uploadedAt: string;
  /** 画像の縦横と色つきか（中身から読む）。PDF や読めないものは `null` */
  width: number | null;
  height: number | null;
  color: boolean | null;
  /** 紙と同じに写っていると確かめた日時。確かめていなければ `null` */
  matchedAt: string | null;
  /** 紙の原本を捨ててよいか（第57.9.1節）。スキャナ保存を使わない会社と、まだ出していないものは `null` */
  paper: 'discard' | 'keep' | null;
  /** 紙も残すわけ */
  paperReason: string;
}

/** アカウントの無い人と、スマホの登録の様子。 */
export interface ExpenseOutsidePerson {
  employeeId: string;
  name: string;
  /** 同じ名前の人を見分ける社員番号（同じ名前が無ければ空） */
  code: string;
  phone: 'none' | 'invited' | 'registered';
  registeredAt: string | null;
  lastUsedAt: string | null;
}

/** 運賃を調べた結果（画面に返す形）。 */
export interface ExpenseFareResult {
  /** 見つかった額。無ければ `null`（本人が入れる） */
  oneWay: number | null;
  /** 車のとき、前と同じ区間の片道の距離（km）。無ければ `null` */
  distanceKm: number | null;
  source: ExpenseFareSource;
  note: string;
  /** Google マップで同じ区間を開くリンク */
  mapUrl: string;
  /** うまくいかなかったことの知らせ */
  message: string;
}

/** 会計への書き出しの形（第57.8.1節）。 */
export type ExpenseExportFormat = 'yayoi' | 'moneyforward' | 'csv' | 'xlsx' | 'zip' | 'totals' | 'archive';

/** 書き出しの形の名前。 */
export const EXPENSE_EXPORT_LABELS: Record<ExpenseExportFormat, string> = {
  yayoi: '弥生会計の形（freee会計でも取り込めます）', moneyforward: 'マネーフォワード クラウド会計の形', csv: '汎用の一覧（CSV）', xlsx: '汎用の一覧（Excel）',
  zip: '一覧と領収書のまとめ（ZIP）', totals: '人ごとの合計（Excel）',
  archive: '領収書と記録の持ち出し（ZIP。取り下げと撮り直しの前も含む）',
};

/**
 * Google マップの乗換（車なら道順）の画面を、起点と終点を入れて開くリンク（鍵は要らない。第57.6.2節）。
 *
 * @example expenseMapUrl({ from: '新宿駅', to: '横浜駅', mode: 'transit' })
 */
export function expenseMapUrl(r: { from: string; to: string; mode: 'transit' | 'car' }): string {
  const q = new URLSearchParams({ api: '1', origin: r.from, destination: r.to, travelmode: r.mode === 'car' ? 'driving' : 'transit' });
  return `https://www.google.com/maps/dir/?${q}`;
}

/**
 * 「駅すぱあと for web」の検索の画面（第57.6.3節）。人が自分で見て額を入れるためのリンクで、中身は読み取らない。
 * 起点と終点を入れた状態では開けない（API でしか得られない駅の番号が要るため）。
 */
export const EKISPERT_WEB_URL = 'https://roote.ekispert.net/';

/** 人が書き写せる短い経費の番号（ID の頭の 8 字。表計算で数に化けないよう E を付ける）。会計の摘要・一覧・領収書のファイルの名前に入れ、探せるようにする。 */
export const expenseNumber = (id: string): string => `E${id.slice(0, 8)}`;

/** 操作の記録の名前。 */
export const EXPENSE_ACTION_LABELS: Record<string, string> = {
  create: '入れた', update: '直した', receipt: '領収書を付けた', submit: '出した', paper: '紙と見比べた', withdraw: '取り下げた', confirm: '確定した', unconfirm: '確定を取り消した',
  return: '差し戻した', paid: '精算済みにした', payroll: '給与で返した', export: '会計に渡した',
};

/** 区間から額を出す（片道の運賃か、距離と 1 km あたりの額）。出せなければ `null`。 */
export function expenseRouteAmount(r: ExpenseRoute, carRate: number): number | null {
  const oneWay = r.mode === 'car' ? (r.distanceKm !== null && carRate > 0 ? r.distanceKm * carRate : null) : r.oneWay;
  return oneWay === null ? null : Math.round(oneWay * (r.roundTrip ? 2 : 1));
}
