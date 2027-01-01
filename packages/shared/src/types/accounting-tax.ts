/**
 * @file 税の質問への答え（仕様書 第58.22節、ADR-0186）の型。
 *
 * **根拠は、質問のときに読んだ国税庁のページと、法令の表だけ。** 額はすべて決まった計算が作る。AI は、質問を分けることと、ページから条件を取り出すことだけを行う。
 */

import type { BkWatched } from './accounting-deadlines.js';

/** 質問の種類。`rule` は計算の付かない、決まりだけの質問。 */
export const BK_TAX_TOPICS = {
  asset: '買った物の処理', repair: '直した費用', share: '事業と暮らしの按分', family: '家族への給与', measure: '特例の比べ', entertainment: '食事代・贈り物', withholding: '報酬の源泉徴収', stamp: '収入印紙', officer: '役員の報酬', filing: '届出の期限', rule: '税の決まり',
} as const;
/** 質問の種類の名前。 */
export type BkTaxTopic = keyof typeof BK_TAX_TOPICS;

/** 答えの様子。`ask` は、結論を分ける事実が足りない。`unsure` は、公式のページで確かめきれなかった。 */
export type BkTaxState = 'answer' | 'ask' | 'outside' | 'refused' | 'unsure';

/**
 * 条件を、会社に当てはめた結果。
 *
 * @remarks `assumed`・`todo`・`rare` は、会社の事実からは分からないが、聞かずに答えた条件（仕様書 第58.22.2節「聞くことの選び方」）。
 * `assumed` は、ふつうはそうなので前提に置いたもの。**必ず答えと一緒に見せ、違えば答え直せるようにする。** `todo` はこれからすれば満たせること、`rare` はめったに無い例外
 */
export interface BkTaxCase { text: string; holds: 'yes' | 'no' | 'unknown' | 'assumed' | 'todo' | 'rare' }

/** 選べる処理の 1 つ。額は、出せなければ `null`。 */
export interface BkTaxOption {
  label: string;
  /** 今年の費用になる額 */
  expense: number | null;
  /** 今年の税の増減（減るとマイナス）と、手元のお金の増減 */
  tax: number | null;
  cash: number | null;
  /** 後の年度のことと、条件 */
  later: string;
  /** いまの事実で選べるか */
  open: boolean;
}

/** 会社に聞くこと。 */
export interface BkTaxAsk { key: string; label: string; type: 'choice' | 'yen' | 'number' | 'text'; choices: { value: string; label: string }[] }

/** 会社が答えた事実。 */
export interface BkTaxFact { key: string; label: string; value: string; /** 画面に出す答え */ text: string }

/** 根拠のページ。 */
export interface BkTaxSource {
  title: string;
  url: string;
  /** いつ現在の法令か。ページに書いていなければ空 */
  asOf: string;
  /** ページの文のままの抜き書き */
  quotes: string[];
  /** 年度の始まりより 1 年以上前の法令か */
  old: boolean;
}

/** 確かめきれないときの聞き先。 */
export interface BkTaxHelp { phone: string; hours: string; menu: string; /** 電話でそのまま読める文 */ script: string; written: string }

/** 答え。 */
export interface BkTaxAnswer {
  state: BkTaxState;
  topic: BkTaxTopic;
  conclusion: string;
  cases: BkTaxCase[];
  figures: { label: string; value: string }[];
  options: BkTaxOption[];
  /** すること（残す書類・届出と期限） */
  todo: string[];
  asks: BkTaxAsk[];
  sources: BkTaxSource[];
  /** 近く変わる予定（まだ法律ではないもの） */
  planned: string[];
  notes: string[];
  help: BkTaxHelp | null;
  /** 伝票の欄に渡す言葉。仕訳にできなければ空 */
  slip: string;
  /** 根拠を確かめられず、出さなかった文の数 */
  dropped: number;
  /** この答えから、知らせに入れた期限（第58.23.3節） */
  deadline?: BkWatched | null;
}

/** 答えを作るために、AI が質問から読み取ったもの（画面には出さない）。 */
export interface BkTaxWork { topic: BkTaxTopic; values: Record<string, string | number | boolean>; pages: string[]; /** 国税庁の分類（近い事例を探す先） */ area?: 'hojin' | 'shotoku' | 'shohi' | 'gensen' | 'inshi' | 'hotei'; /** 計算で答えられない残りの質問 */ rest: string }

/** 残した質問と答え（帳簿と同じ年数、残す）。 */
export interface BkTaxRecord {
  id: string;
  question: string;
  facts: BkTaxFact[];
  answer: BkTaxAnswer;
  /** もとにした仕訳 */
  entryId: string | null;
  askedBy: string;
  askedAt: string;
  updatedAt: string;
  /** 事業主個人の税の質問（第61.22.7節）。**帳簿に残さない**ので、`id` は空 */
  personal?: true;
}

/** 決まり。 */
export const BK_TAX_LIMITS = { questionChars: 1000, answerChars: 300, asks: 3, pages: 3, /** 読んだページを使い回す日数と、一覧を使い回す日数 */ pageDays: 7, /** 画面に並べる前の質問 */ list: 50 } as const;

/** 国税庁の電話相談（第58.22.5節。2026-12-20 に確かめた）。 */
export const BK_TAX_PHONE = { number: '0570-00-5901', hours: '平日の 8 時 30 分から 17 時まで', written: 'https://www.nta.go.jp/taxes/shiraberu/sodan/index.htm', checkedOn: '2026-12-20' } as const;
