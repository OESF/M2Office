/**
 * @file 会計の「相手ごと」の型（仕様書 第58.31.7節〜第58.31.9節、ADR-0238）。遅れている入金・相手ごとの内訳・毎月の仕訳。
 */

import type { BkLine } from './accounting.js';

/** 上限と決まった日数。 */
export const BK_PARTY_LIMITS = {
  /** いつもの遅れが分からない相手を、遅れとして知らせる日数（支払期限から） */
  lateDays: 7,
  /** 毎月の仕訳にする、続いた月の数 */
  repeatMonths: 3,
  repeats: 200,
  /** 毎月の仕訳の、期間の上限（月） */
  repeatSpan: 120,
  /** 相手のまとめ・始めの残高の相手の数 */
  names: 2_000, openingParts: 2_000,
  /** たずねるメールの記録を、相手ごとに残す数 */
  mails: 10,
  subjectChars: 150, mailChars: 5_000,
} as const;

/** 期限を過ぎた請求書 1 件。 */
export interface BkLateItem {
  ref: string;
  number: string;
  issuedOn: string;
  dueOn: string;
  /** 残りの額 */
  amount: number;
  /** 遅れた日数。明細の入っている最後の日までを数える。まだ確かめられなければ `null` */
  days: number | null;
}

/**
 * 相手の様子。
 * - `late` いつもの遅れを過ぎた
 * - `usual` 期限は過ぎたが、いつもの遅れの中
 * - `unseen` 明細がまだ入っていないので、確かめられない
 * - `check` その相手からの、まだつないでいない入金がある
 */
export type BkLateState = 'late' | 'usual' | 'unseen' | 'check';

/** 様子の呼び方。 */
export const BK_LATE_STATES: Record<BkLateState, string> = { late: '遅れています', usual: 'いつもの遅れの中', unseen: 'まだ確かめられません', check: '入金を確かめてください' };

/** 遅れている入金の、相手 1 つ。 */
export interface BkLateParty {
  key: string;
  party: string;
  state: BkLateState;
  total: number;
  /** いちばん長い遅れの日数 */
  days: number | null;
  /** いつもの遅れ（過去の入金のまん中）。分からなければ `null` */
  usual: number | null;
  items: BkLateItem[];
  /** まだつないでいない、その相手からの入金 */
  unlinked: { id: string; on: string; amount: number }[];
  /** 送った「たずねるメール」（新しい順） */
  mails: { on: string; subject: string }[];
}

/** 遅れている入金の一覧。 */
export interface BkLateView {
  today: string;
  /** 明細の入っている最後の日。明細が無ければ `null` */
  asOf: string | null;
  parties: BkLateParty[];
  /** 遅れている額の合計（`late` だけ） */
  total: number;
  /** 支払期限の無い請求書の数 */
  noDue: number;
}

/** 毎月の仕訳（第58.31.8節）。 */
export interface BkRepeat {
  id: string;
  party: string;
  memo: string;
  /** 1 か月分の行 */
  lines: BkLine[];
  /** 入れる日（1〜31。月に無ければ末日） */
  day: number;
  from: string;
  /** 終わりの月。続けるなら `null` */
  to: string | null;
  /** 全体の額。割り切れない分は、終わりの月に入れる */
  total: number | null;
  /** 帳簿から見つけたものか、人に言われたものか */
  found: boolean;
  /** やめた日時 */
  stoppedAt: string | null;
  createdBy: string;
  createdAt: string;
}

/** 画面と秘書に出す、毎月の仕訳。 */
export interface BkRepeatView extends Omit<BkRepeat, 'lines' | 'createdBy' | 'stoppedAt'> {
  debit: string;
  credit: string;
  amount: number;
  /** 最後に入れた月 */
  last: string | null;
}

/** 相手ごとの内訳の 1 行（額は、科目の立つ側を正とする）。 */
export interface BkPartRow {
  key: string; name: string; opening: number; debit: number; credit: number; closing: number;
  /** この行にまとめた、ほかの書き方の名前 */
  aliases: string[];
}

/** 科目の、相手（預金は口座、借入金は契約）ごとの内訳。合計は試算表のその科目と必ず同じ。 */
export interface BkBreakdown {
  from: string;
  to: string;
  name: string;
  /** 行が表すもの */
  by: 'party' | 'bank' | 'loan';
  rows: BkPartRow[];
  /** 相手の分からない分（無ければ `null`） */
  rest: BkPartRow | null;
  total: Omit<BkPartRow, 'key' | 'name' | 'aliases'>;
}

/** 始めの残高の、相手ごとの内訳（額は、科目の立つ側を正とする）。 */
export interface BkOpeningPart { accountId: string; name: string; amount: number }

/** 相手の名前のまとめ（人が直したもの）。 */
export interface BkPartyName { key: string; from: string; to: string }
