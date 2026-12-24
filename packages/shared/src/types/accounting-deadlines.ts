/**
 * @file 届出と申告の期限（仕様書 第58.23節、ADR-0189）の型。
 *
 * **日は決まった計算だけが出す。** 残すのは、会社が入れたこと（出した日・総会の日・前の年度の税額）と、知らせた段だけ。
 */

/** 期限の種類。 */
export const BK_DEADLINE_KINDS = {
  'corporate-return': '法人税の申告', 'consumption-return': '消費税の申告', 'corporate-interim': '法人税の中間申告', 'consumption-interim': '消費税の中間申告', property: '償却資産の申告（固定資産税）',
  simple: '簡易課税を選ぶ届出', 'simple-off': '簡易課税をやめる届出', bonus: '役員の賞与の届出', blue: '青色申告の申請', extend: '申告の期限を延ばす申請', officer: '役員の報酬の見直し', measure: '選んだ特例',
  'food-general': '簡易課税を、この年度からやめる届出', 'food-taxable': '消費税の課税を選ぶ届出（食料品の特例）',
  'income-return': '所得税の確定申告', prepay: '所得税の予定納税', family: '家族の従業員の給与の届出', opening: '開業届',
} as const;
/** 期限の種類の名前。 */
export type BkDeadlineKind = keyof typeof BK_DEADLINE_KINDS;

/** 個人事業主の所得税にかかわる期限（仕様書 第61.12節）。事業主本人と、本人が許した人だけが見る。 */
export const BK_OWNER_DEADLINES = ['income-return', 'prepay', 'blue', 'family', 'opening'] as const satisfies readonly BkDeadlineKind[];

/** 会社が選ぶ届出のうち、頼まれて見張れるもの。 */
export const BK_WATCH_KINDS = ['simple', 'simple-off', 'bonus', 'blue', 'extend'] as const;
/** 頼まれて見張れる届出の名前。 */
export type BkWatchKind = (typeof BK_WATCH_KINDS)[number];

/** 前の年度の税額（中間申告が要るかを決める）。国の分だけで、地方税を入れない。 */
export interface BkPriorTax { corporate: number | null; consumption: number | null }

/** 期限の 1 つに残すもの。 */
export interface BkDeadlineSaved {
  /** 出した・今年は出さない */
  status: 'done' | 'skip' | null;
  /** 出した日 */
  on: string | null;
  /** 聞いたか頼んだので見張るもの。`tax` は、もとになった税の質問の答えの ID */
  watch: { tax: string | null } | null;
  /** 役員の賞与を決めた（決める）総会の日 */
  meeting: string | null;
  /** 前の年度の税額（鍵が `prior:` のものだけ） */
  prior: BkPriorTax | null;
  /** 前の年度の仕入れのうち、食料品でない 8% の分（新聞の定期購読など。税込）。会社が直したとき（鍵が `prior:` のものだけ） */
  kept?: number | null;
}

/** 一覧に出す期限。 */
export interface BkDeadline {
  key: string;
  kind: BkDeadlineKind;
  title: string;
  /** 本当の期限 */
  date: string;
  /** この日までに出す日。延びない期限が休みの日に当たれば、その前の最後の平日 */
  by: string;
  /** 今日から `by` までの日数。過ぎていればマイナス */
  left: number;
  state: 'open' | 'done' | 'skip' | 'late';
  /** 出した日 */
  on: string | null;
  /** しなければならないものか（会社が選ぶものではない） */
  duty: boolean;
  /** 要るか分からないときの、確かめること。分かっていれば空 */
  unsure: string;
  /** 過ぎたときに、次にすること。過ぎていなければ空 */
  next: string;
  /** 要る理由・過ぎるとどうなるか・出す所 */
  why: string;
  miss: string;
  where: string;
  notes: string[];
  /** 国税庁などのページ */
  url: string;
  /** 経営の判断が要るもの（見るだけの人にも出す） */
  managers: boolean;
  /** この画面で「出した」を入れられるか。申告は「申告」の画面で入れる */
  marks: boolean;
  /** 頼まれて入れたものか（「知らせない」で外せる） */
  watched: boolean;
  /** 事業主の期限か（個人事業。見られる人なら「出した」を入れられる） */
  owner: boolean;
  /** 総会の日を入れる欄を出すか */
  meeting: { value: string | null } | null;
  /** 前の年度の税額が分からず、ここで入れてほしい税の種類 */
  prior: keyof BkPriorTax | null;
  /** 中間申告の特例で除いた、8% のままの仕入れ（税込）。直せるときだけ。`found` は帳簿から見分けた額 */
  kept: { value: number | null; found: number } | null;
}

/** 「期限」の欄に出すもの。 */
export interface BkDeadlineView {
  items: BkDeadline[];
  /** 答えがあると見張れるもの */
  questions: string[];
  /** 中間申告が要るかを決めた、前の年度の税額（国の分）。最初の年度と、見るだけの人には `null` */
  prior: { year: string; taxes: { tax: keyof BkPriorTax; value: number | null; /** どこから取ったか（出した申告書・入れた額・帳簿からの計算）。分からなければ空 */ source: string; /** 会社が入れた額 */ entered: number | null }[] } | null;
  /** 「出した」を入れられる人か */
  officer: boolean;
  /** 個人事業の会社か（年度でなく、年と呼ぶ） */
  sole: boolean;
}

/** 税の質問の答えから、知らせに入れた期限。 */
export interface BkWatched { key: string; title: string; date: string }

/** 決まり。 */
export const BK_DEADLINE_LIMITS = { /** 一覧に出す先の日数と、過ぎたものを残す日数 */ ahead: 366, late: 90, /** 知らせる時（残りの日数） */ first: 31, second: 14, /** 延びない届出の、最後の知らせ */ last: 3, /** 画面に初めから出す日数 */ near: 90 } as const;
