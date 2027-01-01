/**
 * @file 会計の「部門」と「予算」の型（仕様書 第58.31.5節・第58.31.6節、ADR-0238）。
 *
 * 部門の印は仕訳の行とは別に持つ。締めた月の額・科目・日付に触れずに、部門だけを後から付けられるようにするため。
 */

import type { BkSection } from './accounting.js';

/** 部門の上限と決まった人数。 */
export const BK_UNIT_LIMITS = {
  units: 30,
  /** マネーフォワード クラウド会計の部門の名前は 20 字まで */
  nameChars: 20,
  departments: 20, departmentChars: 60,
  /** 分ける割合の、1 つの数の上限 */
  weightMax: 10_000,
  rules: 2_000,
  /** 給与の合計を部門に分けるのに要る人数（これより少ないと、個人の額が分かる） */
  people: 3,
} as const;

/** 部門の決まっていない売上と費用の呼び方。 */
export const BK_COMMON_NAME = '共通';

/** 部門（店・事業・拠点など）。 */
export interface BkUnit {
  id: string;
  name: string;
  /** この部門とみなす「所属」の書き方。名前と同じ所属は、書かなくても入る */
  departments: string[];
  /** この部門だけが使う口座 */
  bankIds: string[];
  active: boolean;
  sort: number;
}

/** 1 つの部門の取り分。`unit` が空なら「共通」。 */
export interface BkUnitShare { unit: string; weight: number }

/** 部門の決め方。`payroll` は人事から届いた部門の合計。 */
export type BkUnitBy = 'user' | 'party' | 'account' | 'person' | 'bank' | 'payroll';

/** 決め方の呼び方。 */
export const BK_UNIT_BY: Record<BkUnitBy, string> = {
  user: '人が決めた', party: '相手の覚え', account: '科目の覚え', person: '担当した人の所属', bank: '使った口座', payroll: '人事から届いた部門の合計',
};

/** 仕訳 1 つに付けた部門。 */
export interface BkUnitMark {
  entryId: string;
  by: BkUnitBy;
  /** 仕訳の全体の分け方 */
  shares: BkUnitShare[];
  /** 行ごとの部門（行の並びと同じ順。空は共通）。行を分けて付けたときだけ */
  rows: string[] | null;
  /** 部門ごとに届いた額（給与だけ。税込の行の額のうちの分） */
  parts: { accountId: string; unit: string; amount: number }[] | null;
  /** `rows` と `parts` を付けたときの行の形。行が変わったら使わない */
  shape: string;
  updatedBy: string;
  updatedAt: string;
}

/** 次から同じ分け方にする覚え（相手か、科目）。 */
export interface BkUnitRule {
  /** 相手の鍵か `account:` と科目の ID */
  key: string;
  /** 画面に出す名前 */
  name: string;
  shares: BkUnitShare[];
}

/** 部門ごとの損益の 1 行。`amounts` は部門の並びと同じ順で、最後が「共通」。 */
export interface BkUnitRow { accountId: string; name: string; section: BkSection; amounts: number[]; total: number }

/** 部門ごとの損益。どの行も、部門と共通を足すと会社の額になる。 */
export interface BkUnitResult {
  from: string;
  to: string;
  closed: boolean;
  /** 並び。最後は「共通」（`id` が空） */
  units: { id: string; name: string }[];
  rows: BkUnitRow[];
  sales: number[];
  costs: number[];
  /** 部門の利益（売上 − その部門だけの費用）。共通の列は、共通の売上 − 共通の費用 */
  profit: number[];
  total: { sales: number; costs: number; profit: number };
  /** 「共通」に入っている、部門を付けられる仕訳の数（人が共通と決めたものを除く） */
  loose: number;
}

/** 予算の上限。 */
export const BK_BUDGET_LIMITS = {
  /** 下書きに要る、締めた月の数 */
  months: 1,
  /** 年度の始めに自動で下書きを作るのに要る、前の年度の締めた月の数 */
  autoMonths: 6,
  versions: 20, changes: 100, textChars: 500, percentMax: 1_000,
  /** 今月の読みに入れる差の数 */
  gaps: 3,
} as const;

/** 予算の 1 行（科目と部門ごと。額は 12 か月分で、科目の立つ側を正とする）。 */
export interface BkBudgetRow { accountId: string; unit: string; months: number[] }

/** 直すもの。`sales` は売上の全部、`cost` は費用の全部、`pay` は従業員の給与、`account` は 1 つの科目。 */
export type BkBudgetTarget = 'sales' | 'cost' | 'pay' | 'account';

/** 言葉で頼まれた直し 1 つ。額はいつもプラスで、増やすか減らすかは `change` が決める。 */
export interface BkBudgetEdit {
  target: BkBudgetTarget;
  accountId: string | null;
  /** 部門の ID。`null` なら会社の全体 */
  unit: string | null;
  change: 'more' | 'less' | 'set';
  by: 'percent' | 'yen';
  amount: number;
  /** 円のとき、毎月の額か、期間の全体の額か */
  kind: 'monthly' | 'whole';
  from: string;
  to: string;
  /** 売上を変えるとき、売上と一緒に動く費用も同じ割合で変えるか（値段だけの変更なら `false`） */
  follow: boolean;
}

/** 残した直し。 */
export interface BkBudgetChange extends BkBudgetEdit { id: string; text: string }

/** 年度の予算の 1 つの版。 */
export interface BkBudget {
  id: string;
  yearTo: string;
  /** 決めた順の番号。下書きは 0 */
  version: number;
  /** もとにした額（直しを入れる前） */
  base: BkBudgetRow[];
  changes: BkBudgetChange[];
  /** 下書きを作るときに、確かめてほしいこと */
  notes: string[];
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  /** 書き換えるたびに増える番号（2 人が同時に直しても、片方が消えないようにする） */
  rev: number;
}

/** 予算と並べる項目。 */
export const BK_BUDGET_LINES = { sales: '売上', cogs: '売上原価', gross: '粗利', sga: '販売費と管理費', operating: '営業の利益' } as const;
export type BkBudgetLine = keyof typeof BK_BUDGET_LINES;
export type BkBudgetSums = Record<BkBudgetLine, number>;

/** 予算との差の大きい科目。`better` は、利益が増える向きの差か。 */
export interface BkBudgetGap { accountId: string; name: string; budget: number; actual: number; better: boolean; why: string[] }

/** 画面と秘書に出す、年度の予算。 */
export interface BkBudgetView {
  from: string;
  to: string;
  /** 選べる年度（終わりの月） */
  years: string[];
  months: string[];
  closedTo: string;
  /** 下書きか、決めた予算。無ければ `null` */
  budget: { id: string; version: number; decidedAt: string | null; year: BkBudgetSums; monthly: BkBudgetSums[]; changes: { id: string; text: string }[]; notes: string[]; rows: { accountId: string; name: string; section: BkSection; unit: string; months: number[]; year: number }[] } | null;
  /** 決めた予算の版（新しい順） */
  versions: { version: number; decidedAt: string }[];
  /** 直している途中の下書きがあるか */
  drafting: boolean;
  /** 前の年度の実績（12 か月そろっていなければ `null`） */
  previous: BkBudgetSums | null;
  /** 締めた最後の月と、年度の始めからの合計の比べ。決めた予算と、締めた月があるとき */
  compare: { month: string; now: { budget: BkBudgetSums; actual: BkBudgetSums }; sofar: { budget: BkBudgetSums; actual: BkBudgetSums }; gaps: BkBudgetGap[] } | null;
  /** 着地の見込み（締めた月の実績 ＋ 残りの月の見込み）。見積もれなければ `null` */
  landing: BkBudgetSums | null;
  /** 部門ごとの比べ（部門を使い、年度の始めから締めた月までがあるとき） */
  units: { id: string; name: string; budget: { sales: number; profit: number }; actual: { sales: number; profit: number } }[];
  /** 下書きを作れないわけ。作れるなら空 */
  stop: string;
}
