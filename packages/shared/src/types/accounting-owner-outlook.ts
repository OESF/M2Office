/**
 * @file 個人事業主の「年度の見込み」（仕様書 第61.22.6節、ADR-0240）の型。
 *
 * - **中身を見られるのは、確定申告の区画と同じ人（事業主本人と、本人が許した人）だけ。** 帳簿の担当には、事業の利益と消費税の見込みだけを見せる
 * - 額はすべて決まった計算が作る。AI は、納付通知書の数字を写すことと、職業から業種を選ぶことだけを行う
 */

import type { BkMeasureAsk, BkMeasure, BkRange } from './accounting-outlook.js';

/** 個人事業税の業種（地方税法 72 条の 2）。`rate` は %。0 はかからない仕事。 */
export const BK_TRADES = {
  first: { label: '物品の販売・製造・請負・飲食・旅館・不動産の貸付・運送・印刷・写真など（第一種）', rate: 5 },
  farm: { label: '畜産・水産（第二種）', rate: 4 },
  medical: { label: '医業・歯科医業・薬剤師・獣医（第三種）', rate: 5 },
  expert: { label: '弁護士・税理士・社労士・コンサルタント・デザイン・設計・理容・美容・クリーニングなど（第三種）', rate: 5 },
  therapy: { label: 'あん摩・はり・きゅう・柔道整復・装蹄師（第三種）', rate: 3 },
  none: { label: 'かからない仕事（文筆・音楽・スポーツの選手・農業など）', rate: 0 },
} as const;
/** 個人事業税の業種の名前。 */
export type BkTradeId = keyof typeof BK_TRADES;

/** 国民健康保険料の、4 つの区分。 */
export const BK_INSURANCE_PARTS = { medical: '医療分', support: '支援金分', care: '介護分', child: '子ども分' } as const;
/** 国民健康保険料の区分の名前。 */
export type BkInsurancePartId = keyof typeof BK_INSURANCE_PARTS;

/** 納付通知書から読んだ、1 つの区分。 */
export interface BkInsurancePart {
  /** 所得に掛ける率（%） */
  rate: number;
  /** 所得にかかわらない額の、世帯の合計（均等割と平等割） */
  flat: number;
  /** もとになった所得（世帯の合計。基礎控除 43 万円を引いた後） */
  base: number;
  /** 上限 */
  cap: number;
}

/** 納付通知書から読んだもの。写真は残さない。 */
export interface BkInsuranceNotice {
  /** 年度（4 月から） */
  year: number;
  /** 世帯の、1 年の保険料 */
  total: number;
  parts: Partial<Record<BkInsurancePartId, BkInsurancePart>>;
  /** 納期ごとの日と額 */
  dues: { on: string; amount: number }[];
}

/** 比べる手（Q-772）。 */
export const BK_OWNER_MEASURES = {
  mutual: '小規模企業共済', ideco: 'iDeCo（個人型の確定拠出年金）', pension: '国民年金の先払いと付加保険料', fund: '経営セーフティ共済', small: '40 万円未満の資産を全額経費に', family: '家族への給与',
  simple: '消費税の計算方法', blue: '青色申告特別控除の上乗せ', furusato: 'ふるさと納税の上限の目安',
} as const;
/** 比べる手の名前。 */
export type BkOwnerMeasureId = keyof typeof BK_OWNER_MEASURES;

/** 比べに使う、事業主への質問の答え。答えていなければ無い。 */
export interface BkOwnerFacts {
  /** 小規模企業共済・iDeCo に、いま払っている月の額 */
  mutualMonthly?: number;
  idecoMonthly?: number;
  /** 国民年金基金と付加保険料に払っている月の額（iDeCo の上限から引く） */
  pensionMore?: number;
  /** 経営セーフティ共済: 入っているか・いまの積立・前に解約した日 */
  fundJoined?: boolean;
  fundBalance?: number;
  fundLeftOn?: string;
  /** 事業を手伝う家族がいるか（ほかに仕事が無く、1 年の半分より長く働ける、15 歳以上の人） */
  familyHelper?: boolean;
  /** その家族は、配偶者控除か扶養控除の対象か */
  familyCounted?: boolean;
  /** 消費税: みなし仕入率（%）と、来年に 1,000 万円以上のものを買うか */
  simpleRate?: number;
  bigPurchase?: boolean;
  /** 医業など: 売上のうち、社会保険診療の割合（%）。事業税がかからない */
  insuredShare?: number;
}

/** 作る会社の形。 */
export const BK_COMPANY_FORMS = { kk: '株式会社', gk: '合同会社' } as const;
/** 作る会社の形の名前。 */
export type BkCompanyForm = keyof typeof BK_COMPANY_FORMS;

/** 法人にしたときの比べの前提（第61.22.8節）。 */
export interface BkCompanyPlan {
  form: BkCompanyForm;
  /** 資本金 */
  capital: number;
  /** 健康保険の率を引く都道府県。`null` なら会社の所在地から */
  prefecture: string | null;
  /** 毎年の手続きにかかる費用。`null` は「入っていない」 */
  yearlyCost: number | null;
  /** 社長の給与（1 か月）。`null` なら、手元のお金がいちばん多い額 */
  pay: number | null;
  /** 比べる 1 年の利益。`null` なら、帳簿からの見込み */
  profit: number | null;
}

/** 前提の既定。 */
export const DEFAULT_COMPANY_PLAN: BkCompanyPlan = { form: 'kk', capital: 1_000_000, prefecture: null, yearlyCost: null, pay: null, profit: null };

/** 個人のままの 1 年（円）。`left` は、利益から税と保険料を引いた残り（生活費を引く前）。 */
export interface BkSoleSide { income: number; resident: number; business: number; insurance: number; pension: number; left: number }

/** 法人にしたときの 1 年（円）。 */
export interface BkCompanySide {
  /** 社長の給与（1 か月） */
  pay: number;
  /** 会社の税（法人税・地方税など） */
  companyTax: number;
  /** 社会保険料の、会社の分と本人の分 */
  companySocial: number;
  ownSocial: number;
  /** 本人の所得税・住民税と、個人に残した不動産の事業税 */
  income: number;
  resident: number;
  business: number;
  /** 会社に残るお金・本人に残るお金・その合計（生活費を引く前） */
  company: number;
  person: number;
  kept: number;
}

/** 1 つの利益での比べ。 */
export interface BkCompanyScene {
  profit: number;
  sole: BkSoleSide;
  /** 2 年目の形（作るお金が無く、前の年の事業税を引いた年） */
  company: BkCompanySide;
  /** 法人にしたときの手元のお金から、個人のままの手元のお金を引いた額（作った年と、3 年の合計） */
  first: number;
  three: number;
  /** この利益では、生活費をまかなう給与を払うと、会社のお金が足りなくなる */
  short: boolean;
}

/** 画面に出す、法人にしたときの比べ。 */
export interface BkCompanyView {
  year: number;
  /** 比べられないわけ。空なら比べられる */
  stop: string;
  plan: BkCompanyPlan & { prefecture: string };
  /** 会社を作るときにかかるお金 */
  setup: number;
  /** 生活費（1 か月）と、それをまかなえる給与の下限 */
  living: number;
  floor: number;
  /** 利益が低め・ふつう・高めのとき */
  scenes: BkCompanyScene[];
  /** 利益ごとの、1 年の手元のお金（法人は 3 年の平均。会社のお金が足りなくなる利益では `null`） */
  line: { profit: number; sole: number; company: number | null }[];
  /** 法人のほうが手元に残るようになる利益。図の範囲に無ければ `null` */
  crossing: number | null;
  /** 額にしないで並べる、変わること */
  changes: string[];
  lacks: string[];
  notes: string[];
  /** 意思決定支援に渡す、数字だけの文（家族のことと名前は入れない） */
  topic: string;
}

/** 事業主の見込みへの、1 年分の答え。 */
export interface BkOwnerOutlookSaved {
  /** 業種。`null` はまだ決まっていない */
  trade: BkTradeId | null;
  /** AI が職業から選んだか（人が選び直すと `false`） */
  tradeGuessed: boolean;
  /** 国民健康保険: 通知書から読んだもの。国民健康保険組合のように額が決まっている人は、1 年の額 */
  notice: BkInsuranceNotice | null;
  insuranceYearly: number | null;
  /** 1 か月の生活費。`null` なら、帳簿の引き出しの平均 */
  living: number | null;
  chosen: { id: BkOwnerMeasureId; amount: number | null; done: boolean }[];
  facts: BkOwnerFacts;
  /** 法人にしたときの比べの前提 */
  company: BkCompanyPlan;
}

/** 答えの既定。 */
export const DEFAULT_OWNER_OUTLOOK: BkOwnerOutlookSaved = { trade: null, tradeGuessed: false, notice: null, insuranceYearly: null, living: null, chosen: [], facts: {}, company: DEFAULT_COMPANY_PLAN };

/** 事業主の見込みの額。出せないものは `null`（0 円と取り違えない）。 */
export interface BkOwnerTotals {
  /** 青色申告特別控除の前の、事業と不動産の利益 */
  profit: BkRange;
  /** 所得税（復興特別所得税などを含む 1 年の税額） */
  income: BkRange;
  resident: BkRange;
  business: BkRange | null;
  consumption: BkRange | null;
  insurance: BkRange | null;
  /** この年の分の税と保険料をすべて納めた後に残る、手元のお金 */
  cash: BkRange | null;
}

/** 比べた手の 1 つ。 */
export interface BkOwnerMeasure extends Pick<BkMeasure, 'state' | 'kind' | 'amount' | 'input' | 'until' | 'untilText' | 'how' | 'later' | 'filing' | 'chosen' | 'done'> {
  id: BkOwnerMeasureId;
  title: string;
  /** 税（所得税・住民税・事業税・消費税）と、国民健康保険料の増減。額を入れていなければ `null` */
  tax: number | null;
  insurance: number | null;
  /** 額の単位。`month` は 1 か月の額、`total` は今年の合計 */
  unit: 'month' | 'total';
  /** 手元のお金の増減（払った額を含む） */
  cash: number | null;
  asks: (Omit<BkMeasureAsk, 'key'> & { key: keyof BkOwnerFacts })[];
}

/** 画面に出すもの。 */
export interface BkOwnerOutlookView {
  year: number;
  /** 選べる年 */
  years: number[];
  closedTo: string;
  left: number;
  /** 見込みを出せないわけ。空なら出せる */
  stop: string;
  base: BkOwnerTotals | null;
  chosen: BkOwnerTotals | null;
  /** 1 年に納める国民年金（60 歳になるまで。対象でなければ `null`） */
  pension: number | null;
  /** 1 か月の生活費と、自分で入れた額か */
  living: { amount: number; own: boolean };
  /** これから納める日と額（マイナスは戻る額） */
  dues: { label: string; on: string; amount: number }[];
  /** 前の年の額で補ったもの */
  filled: string[];
  /** 額を出せないものと、そのわけ */
  lacks: string[];
  measures: BkOwnerMeasure[];
  /** どう見積もったか */
  notes: string[];
  saved: BkOwnerOutlookSaved;
}
