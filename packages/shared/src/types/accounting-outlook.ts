/**
 * @file 年度の見込みと、特例の比べ（仕様書 第58.21節、ADR-0185）の型。
 *
 * 額はすべて決まった計算が作る。AI は、会社の言葉を予定（{@link BkPlan}）に直すことと、結果を言葉にすることだけを行う。
 */

/** 会社が足す予定の種類。`asset` は買うもの（その年の費用にはせず、お金だけが減る）。 */
export const BK_PLAN_KINDS = { sales: '売上', cost: '費用', pay: '給与', bonus: '賞与', asset: '設備などの買い物' } as const;
/** 予定の種類の名前。 */
export type BkPlanKind = keyof typeof BK_PLAN_KINDS;

/** 会社が足す予定の 1 件。`from` から `to` まで、毎月 `amount` 円が増える（マイナスは減る）。 */
export interface BkPlan { id: string; kind: BkPlanKind; label: string; from: string; to: string; amount: number }

/** 比べる特例（第58.21.3節）。 */
export const BK_MEASURES = {
  wages: '賃上げの税額控除',
  invest: '設備の特例（中小企業投資促進税制）',
  strengthen: '設備の特例（経営強化税制）',
  small: '少額の資産を全額費用に',
  fund: '経営セーフティ共済',
  bonus: '決算の賞与',
  prepay: '1 年分の前払い',
  foodRule: '消費税を、今年度から原則の計算に（食料品の特例）',
  consumption: '消費税の計算方法',
  carryback: '赤字を前の年度に戻す',
} as const;
/** 特例の名前。 */
export type BkMeasureId = keyof typeof BK_MEASURES;

/** 特例の種類。`cut` は本当に減る、`defer` は先に延ばす、`pay` は人に払う、`next` は次の年度が変わる。 */
export const BK_MEASURE_KINDS = { cut: '本当に減る', defer: '先に延ばす', pay: '人に払う', next: '来年度が変わる' } as const;

/** 選んだ特例。`done` は、もう行って帳簿に入っている（見込みには足さず、決算の確かめに出す）。 */
export interface BkChosen { id: BkMeasureId; amount: number | null; done: boolean }

/** 比べに使う、会社への質問の答え。答えていなければ無い。 */
export interface BkOutlookFacts {
  /** 大きな会社に株を半分以上持たれていない（従業員 500 人以下の会社） */
  independent?: boolean;
  /** 設備を買う: 税額控除でなく、特別償却か即時償却を選ぶ */
  investSpecial?: boolean;
  strengthenSpecial?: boolean;
  /** 経営力向上計画の認定がある */
  certifiedPlan?: boolean;
  /** 共済: 入っているか・いまの積立額・前に解約した日 */
  fundJoined?: boolean;
  fundBalance?: number;
  fundLeftOn?: string;
  /** 消費税: みなし仕入率（%）と、来年度に 1,000 万円以上のものを買うか */
  simpleRate?: number;
  bigPurchase?: boolean;
}

/** 年度ごとに残すもの。 */
export interface BkOutlookSaved { plans: BkPlan[]; chosen: BkChosen[]; facts: BkOutlookFacts }
/** 残すものの既定。 */
export const DEFAULT_OUTLOOK: BkOutlookSaved = { plans: [], chosen: [], facts: {} };

/** 3 通りの額。 */
export interface BkRange { low: number; mid: number; high: number }

/** 見込みの数字。 */
export interface BkOutlookTotals {
  sales: BkRange;
  /** 税引前の利益 */
  pretax: BkRange;
  /** 法人税・住民税・事業税などの合計。出せなければ `null` */
  tax: BkRange | null;
  /** 消費税。免税か、出せなければ `null` */
  consumption: BkRange | null;
  /** 税を納めた後の、手元のお金 */
  cash: BkRange | null;
}

/** 会社に聞くこと（特例ごと）。 */
export interface BkMeasureAsk { key: keyof BkOutlookFacts; label: string; type: 'yesno' | 'yen' | 'day' | 'rate'; /** 「はい」「いいえ」では取り違えるときの、答えの言葉（真・偽の順） */ words?: [string, string] }

/** 比べた特例の 1 つ。 */
export interface BkMeasure {
  id: BkMeasureId;
  title: string;
  kind: keyof typeof BK_MEASURE_KINDS;
  /** `ok` は使える、`maybe` は使えるかもしれない（{@link asks} に答えると分かる）、`near` はあと少しで届く、`no` は会社の答えから使えない */
  state: 'ok' | 'maybe' | 'near' | 'no';
  /** 計算に使った額（会社が入れたもの。入れていなければ初めの案）。額の要らない特例は `null` */
  amount: number | null;
  /** 額を入れる欄を出すか */
  input: boolean;
  /** 今年の税の増減（減るとマイナス。`next` の特例は来年度の消費税）と、手元のお金の増減。額を入れていなければ `null` */
  tax: number | null;
  cash: number | null;
  /** 後の年度のこと */
  later: string;
  /** いつまでに */
  until: string;
  untilText: string;
  /** 条件と、計算のもと */
  how: string[];
  /** あと少しで届くときの文 */
  gap: string;
  asks: BkMeasureAsk[];
  /** 申告でのこと（申告書をまだ作れない、など） */
  filing: string;
  chosen: boolean;
  done: boolean;
}

/** 落とし忘れ（特例ではなく、事実どおりに直すもの）。 */
export interface BkLeftover { title: string; body: string; path: string }

/** 「年度の見込み」の画面に出すもの。 */
export interface BkOutlookDeals {
  /** 今月から年度の終わりまで。`forecast` は見込み、`all` はすべてまとまったときの額（税込）。 */
  months: { month: string; forecast: number; all: number }[];
  /** 見られない商談を除いたか。 */
  partial: boolean;
}

export interface BkOutlookView {
  from: string;
  to: string;
  years: string[];
  /** 締めた最後の月。無ければ空 */
  closedTo: string;
  /** 年度の残りの月の数（締めていない月） */
  left: number;
  /** 見込みを出せないわけ。税だけ出せないときは `taxStop` */
  stop: string;
  taxStop: string;
  /** 何もしないとき・選んだものを入れたとき */
  base: BkOutlookTotals | null;
  chosen: BkOutlookTotals | null;
  /** 前の年度の額（帳簿が 1 年分そろっているとき） */
  previous: { sales: number; pretax: number; tax: number | null; consumption: number | null } | null;
  /** 納める日と額（中間に納めた分を引いた後。`base` か、選んだものがあればその「ふつう」の額） */
  dues: { label: string; on: string; amount: number }[];
  measures: BkMeasure[];
  leftovers: BkLeftover[];
  /** どう見積もったか */
  notes: string[];
  /** 関わりのある、近く変わる予定 */
  planned: string[];
  saved: BkOutlookSaved;
}

/** 会話から読み取った予定の案（会社が確かめてから残す）。 */
export type BkPlanDraft = Omit<BkPlan, 'id'>;

/** 決まり。 */
export const BK_OUTLOOK_LIMITS = { /** 見込みに要る、締めた月の数 */ months: 3, plans: 30, textChars: 400 } as const;
