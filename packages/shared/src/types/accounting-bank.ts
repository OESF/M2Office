/**
 * @file 銀行に出す資料と、打ち手の振り返りの型（仕様書 第58.31.10節・第58.31.18節、ADR-0238）。
 *
 * 額はすべて決まった計算が作る。AI は、借りたい額と月の読み取りと、会社の説明の下書きだけを行う。
 */

import type { BkWhatIf } from './accounting.js';

/** 新しく借りるお金。言われていないものは `null`（推測で埋めない）。 */
export interface BkBorrow {
  amount: number | null;
  /** 借りる月（`YYYY-MM`） */
  month: string | null;
  /** 返す年数 */
  years: number | null;
  /** 1 年の利率（%） */
  rate: number | null;
}

/** 会社の説明（経営者が直せる 3 つの文）。 */
export const BK_STORY_PARTS = { business: '会社の説明', use: 'お金の使いみち', repay: '返し方' } as const;
/** 文の名前。 */
export type BkStoryPart = keyof typeof BK_STORY_PARTS;

/** 残している、会社の説明。 */
export interface BkBankStory extends Record<BkStoryPart, string> {
  /** 経営者の頼み（「4 月に 500 万円を 5 年で借りて、厨房を直したい」） */
  request: string;
  borrow: BkBorrow | null;
  /** 人が直したか。直した文は、秘書が書き直さない */
  edited: boolean;
  /** 何の会社かが会社の知識から分からず、下書きに書けていない。人が直したら消える */
  needBusiness?: true;
  updatedAt: string;
}

/** 資金繰り表の 1 か月。出るお金はマイナス。 */
export interface BkBankMonth {
  month: string;
  /** `closed`: 締めた実績、`open`: 締めていない実績、`now`: 今月（今日までの実績と残りの予定）、`plan`: 予定 */
  state: 'closed' | 'open' | 'now' | 'plan';
  opening: number;
  in: number;
  out: number;
  asset: number;
  loan: number;
  closing: number;
  /** 新しく借りるお金と、その返済（利息を含む）。借りたときの月末の残り */
  borrowed: number;
  repaid: number;
  closingWith: number;
}

/** 借入の一覧の 1 行。予定表の入っていない借入は、毎月の返済と終わる月が分からない（`null`）。 */
export interface BkBankLoan { lender: string; amount: number | null; left: number; monthly: number | null; last: string | null }

/** 「銀行に出す資料」の画面に出すもの。 */
export interface BkBankView {
  story: BkBankStory | null;
  /** 借りたときの計算に足りないもの（「いつ借りるか」など）。借りる話が無ければ空 */
  missing: string[];
  /** 借りたときの返済の計算（文） */
  borrowText: string;
  /** 資料の数字に無い数字のある文 */
  unmatched: string[];
  months: BkBankMonth[];
  /** 借りたときを並べられるか */
  withBorrow: boolean;
  /** 入るもの */
  parts: { name: string; note: string }[];
  /** 入らないものと、そのわけ */
  left: { name: string; why: string }[];
}

/** 選んだ打ち手の、月の平均の数字。 */
export interface BkMoveSums { sales: number; variable: number; fixed: number; profit: number }

/** 今月の読みから選んだ打ち手。選んだときの数字を残す。 */
export interface BkMove {
  id: string;
  /** もとの読みの月 */
  month: string;
  title: string;
  body: string;
  check: string;
  /** 試算の文。試算できない打ち手は空 */
  effect: string;
  /** 始める月（`YYYY-MM`） */
  start: string;
  /** 選んだときの月の平均と、条件どおりになったときの月の平均 */
  before: BkMoveSums;
  expected: BkMoveSums | null;
  params: BkWhatIf | null;
  createdBy: string;
  createdAt: string;
}

/** 見込みと実際の比べ。1 回目は始めた月、2 回目は 3 か月の平均。 */
export interface BkMoveCheck {
  from: string;
  to: string;
  actual: BkMoveSums;
  /** 前の年の同じ月（帳簿にあるとき） */
  lastYear: BkMoveSums | null;
}

/** 画面に出す、選んだ打ち手。 */
export interface BkMoveView extends Omit<BkMove, 'createdBy' | 'params'> {
  checks: BkMoveCheck[];
  /** 次に比べる月。もう 3 か月を見終わっていれば空 */
  next: string;
}

/** 決まり。 */
export const BK_BANK_LIMITS = {
  /** 資金繰り表の、過ぎた月と先の月の数 */
  past: 6, ahead: 6,
  /** 決算書の数 */
  years: 3,
  requestChars: 1_000, storyChars: 3_000, yearsMax: 50,
  /** 残せる打ち手の数 */
  moves: 50,
  /** 2 回目に比べる、始めてからの月の数 */
  moveMonths: 3,
} as const;
