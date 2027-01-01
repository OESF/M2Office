/**
 * @file お金の予定（資金繰り表）と、借入の返済の予定表の型（仕様書 第58.31.3節・第58.31.4節・第58.31.8節、ADR-0238）。
 *
 * 額と日はすべて決まった計算が作る。AI は、返済の予定表を読むことと、会社の言葉を予定に直すことだけを行う。
 */

import type { BkPlan, BkPlanDraft, BkRange } from './accounting-outlook.js';

/** 予定の確かさ（上ほど確か）。 */
export const BK_CASH_SURE = { decided: '決まっている', regular: 'ほぼ毎月ある', plan: '会社が足した', estimate: '見積もり' } as const;
/** 予定の確かさの名前。 */
export type BkCashSure = keyof typeof BK_CASH_SURE;

/** お金の動きの分け方。 */
export const BK_CASH_GROUPS = { in: '本業の入金', out: '本業の出金', asset: '設備', loan: '借入と返済' } as const;
/** 分け方の名前。 */
export type BkCashGroup = keyof typeof BK_CASH_GROUPS;

/** 月の中の、同じ名前の動きをまとめた 1 行。出るお金はマイナス。 */
export interface BkCashItem {
  label: string;
  group: BkCashGroup;
  sure: BkCashSure;
  /** 日が 1 つに決まるときの日。月の中にならしたものは空 */
  on: string;
  amount: number;
}

/** 1 か月の予定（ふつうの見込み）。今月は、今日から月の終わりまで。 */
export interface BkCashMonth {
  month: string;
  opening: number;
  in: number;
  out: number;
  asset: number;
  loan: number;
  closing: number;
  /** その月でいちばん少ない日と額 */
  low: { on: string; amount: number };
  items: BkCashItem[];
}

/** 過ぎた月の、実績と予定の差。予定を残していない月は `planned` が `null`。 */
export interface BkCashPast { month: string; closing: number; planned: number | null }

/** いつ動くか分からないお金（計算に入れていない）。 */
export interface BkCashUndated { label: string; amount: number; why: string }

/** 知らせる境目。会社が決めていなければ、毎月の固定の費用の 1 か月分。 */
export interface BkCashLine { amount: number; own: boolean }

/** 足りなくなる日。`short` は低めで 0 円を、`thin` はふつうで境目を下回る。 */
export interface BkCashAlert {
  kind: 'short' | 'thin';
  on: string;
  /** その日の手元のお金 */
  amount: number;
  /** 期間の中で、いちばん足りない額（プラス） */
  gap: number;
}

/**
 * 足りなくなる知らせの書き出し。ふつうの見込みでも 0 円を下回るなら、「売上が低めに出ると」とは言わない（画面と知らせで言い方をそろえる）。
 */
export const bkCashLead = (v: Pick<BkCashView, 'lowest'>): string => (v.lowest.amount < 0 ? 'このままだと、' : '売上が低めに出ると、');

/** 「お金の予定」の画面に出すもの。 */
export interface BkCashView {
  today: string;
  /** 事業主の税と保険料も入っているか（見てよい人の画面だけ。第61.22.6節） */
  owner: boolean;
  /** 期間の終わりの日 */
  until: string;
  /** 帳簿の、いまの手元のお金 */
  balance: number;
  /** 口座ごとの、明細の最後の日（今日まで入っていない口座だけ） */
  stale: { name: string; last: string | null }[];
  /** 日ごとの手元のお金（`points[0]` は今日の終わり） */
  points: { on: string; low: number; mid: number; high: number }[];
  /** いちばん少ない日（ふつう） */
  lowest: { on: string; amount: number };
  /** 低めでのいちばん少ない日 */
  lowestLow: { on: string; amount: number };
  months: BkCashMonth[];
  past: BkCashPast[];
  undated: BkCashUndated[];
  line: BkCashLine | null;
  alert: BkCashAlert | null;
  /** いつもの売上と費用を見積もれたか（締めた月が足りなければ `false`。決まっているものだけが並ぶ） */
  estimated: boolean;
  /** 返済しているのに、予定表が入っていない借入の科目 */
  needSchedule: string[];
  loans: BkLoanView[];
  /** 会社が足した予定（「年度の見込み」と同じもの） */
  plans: BkPlan[];
  notes: string[];
}

/** 「もしも」。残さずに計算する。 */
export interface BkCashTry {
  plans?: BkPlanDraft[];
  /** この相手の入金が、`days` 日遅れたら */
  late?: { party: string; days: number }[];
}

/** 「もしも」の結果（入れる前と後）。 */
export interface BkCashTried { tried: BkCashTry; before: { lowest: BkCashView['lowest']; end: BkRange }; after: { lowest: BkCashView['lowest']; end: BkRange; alert: BkCashAlert | null } }

/** 返済の 1 回。`balance` は払った後の残り（予定表に無ければ `null`）。 */
export interface BkLoanRow { on: string; principal: number; interest: number; balance: number | null }

/** 借入の契約 1 つ（返済の予定表から）。 */
export interface BkLoan {
  id: string;
  /** 借りた先 */
  lender: string;
  /** 借りた額 */
  amount: number;
  borrowedOn: string | null;
  /** 借入金の科目 */
  accountId: string;
  rows: BkLoanRow[];
  kind: 'png' | 'jpeg' | 'webp' | 'pdf';
  name: string;
  createdBy: string;
  createdAt: string;
}

/** 画面に出す借入。 */
export interface BkLoanView {
  id: string;
  lender: string;
  amount: number;
  /** 予定表のうえでの、いまの残り */
  left: number;
  next: BkLoanRow | null;
  /** 最後に返す日 */
  last: string;
  /** 帳簿の借入金の残りとの差（科目ごとの合計。合っていれば 0） */
  gap: number;
}

/** 読み取った返済の予定表（会社に見せるもの）。`problem` が空でなければ、使わない。 */
export interface BkLoanReading { lender: string; amount: number | null; borrowedOn: string | null; rows: BkLoanRow[]; problem: string }

/** 決まり。 */
export const BK_CASH_LIMITS = {
  /** 先の月の数（初め・延ばしたとき） */
  months: 6, monthsMax: 12,
  loans: 50, loanRows: 600,
  /** 予定表の日と、明細の日のずれ（休みの日にかかる分） */
  loanDays: 7,
  /** 相手のいつもの遅れを使うのに要る、過去の入金の数 */
  lagCount: 3,
  /** 過ぎた月の実績を出す数 */
  past: 3,
  tries: 10, lateDaysMax: 366,
} as const;
