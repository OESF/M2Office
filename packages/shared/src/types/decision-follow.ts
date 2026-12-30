/**
 * @file 意思決定支援の「決めたことの記録」と「振り返り」の型と決まり（仕様書 第43.20.4節〜第43.20.6節）。
 *
 * 記録するのは経営者の言葉だけで、AI が推し量って記録しない。数字を読むことと、目安を越えたかの判断はプログラムが行う。
 */

import type { DecisionReport } from './decisions.js';

/** 決めたことの選び方。 */
export const DECISION_CHOICE_LABELS = { go: '進める', conditional: '条件をつけて進める', drop: '見送る', later: '先に延ばす' } as const;
export type DecisionChoice = keyof typeof DECISION_CHOICE_LABELS;

/** 決まりの数。 */
export const DECISION_FOLLOW_LIMITS = {
  /** 一言の字数 */
  noteMax: 1000,
  /** 1 つの判断の、確かめることの数 */
  checksMax: 5,
  /** AI が決める振り返りまでの月数 */
  lookMonthsMin: 1,
  lookMonthsMax: 6,
  /** 本人の言葉で決める、いちばん先の月数（先に延ばす日・振り返る日） */
  daysAheadMonths: 36,
  /** 見送ったものの前提を見る月数 */
  dropMonths: 6,
  /** 目安の見張りの間隔（日） */
  watchDays: 7,
  /** 人に聞いてから、答えを待つ日数 */
  answerDays: 7,
  /** 決めていない相談を、朝のブリーフに 1 度だけ載せるまでの日数 */
  undecidedDays: 7,
} as const;

/** 決めたことの記録の 1 つ。変えたら行を足し、いちばん新しいものが今の判断。 */
export interface DecisionOutcome {
  id: string;
  choice: DecisionChoice;
  /** 理由や条件（空でもよい） */
  note: string;
  /** 先に延ばしたときの、いつまで（`YYYY-MM-DD`） */
  until: string | null;
  by: string;
  at: string;
}

/** 数字の単位。 */
export type DecisionNumberUnit = '円' | '%' | '件' | '人' | '回' | '日' | '点';

/** 読める数字の決まり。`monthly` は、月が出そろってから読む。`param` は、品目などの選択が要る。 */
export interface DecisionNumberSpec {
  label: string;
  unit: DecisionNumberUnit | '';
  monthly: boolean;
  param?: string;
  /** 画面に出す、読む所の名前 */
  from: string;
}

/** M2Office が読める数字（第43.20.5節）。 */
export const DECISION_NUMBERS = {
  'books.sales': { label: '月の売上', unit: '円', monthly: true, from: '会計' },
  'books.gross_rate': { label: '粗利率', unit: '%', monthly: true, from: '会計' },
  'books.fixed': { label: '月の動かない費用', unit: '円', monthly: true, from: '会計' },
  'books.profit': { label: '月の営業の利益', unit: '円', monthly: true, from: '会計' },
  'books.cash': { label: '月末の手元のお金', unit: '円', monthly: true, from: '会計' },
  'orders.count': { label: '月の受注の件数', unit: '件', monthly: true, from: '販売の書類と受注' },
  'orders.amount': { label: '月の受注の額（税込）', unit: '円', monthly: true, from: '販売の書類と受注' },
  'crm.won_count': { label: '月にまとまった商談の件数', unit: '件', monthly: true, from: '顧客管理' },
  'crm.won_amount': { label: '月にまとまった商談の額（税込）', unit: '円', monthly: true, from: '顧客管理' },
  'crm.win_rate': { label: '商談のまとまる割合（直近 6 か月）', unit: '%', monthly: true, from: '顧客管理' },
  'crm.satisfaction': { label: '満足度の平均（直近 3 か月。5 がいちばんよい）', unit: '点', monthly: true, from: '顧客管理' },
  'inquiries.count': { label: '月の問い合わせの件数', unit: '件', monthly: true, param: '問い合わせの種類（省くとすべて）', from: '問い合わせの記録' },
  'inquiries.complaints': { label: '月の苦情の件数', unit: '件', monthly: true, from: '問い合わせの記録' },
  'inventory.usage': { label: '月に使った量', unit: '', monthly: true, param: '品目', from: '在庫管理' },
  'inventory.stockouts': { label: '月の在庫切れの回数', unit: '回', monthly: true, param: '品目', from: '在庫管理' },
  'members.count': { label: '会員の数', unit: '人', monthly: false, from: '会員とポイント' },
  'members.visits': { label: '月の会員の来店の回数', unit: '回', monthly: true, from: '会員とポイント' },
  'web.users': { label: '月にサイトに来た人の数', unit: '人', monthly: true, from: 'Webの分析' },
  'web.inquiries': { label: '月に問い合わせのページへ進んだ数', unit: '回', monthly: true, from: 'Webの分析' },
  'projects.short_days': { label: 'プロジェクトの期日に足りない営業日', unit: '日', monthly: false, param: 'プロジェクト', from: 'プロジェクト管理' },
  'projects.late_tasks': { label: 'プロジェクトの遅れている作業の数', unit: '件', monthly: false, param: 'プロジェクト', from: 'プロジェクト管理' },
} as const satisfies Record<string, DecisionNumberSpec>;
export type DecisionNumberKey = keyof typeof DECISION_NUMBERS;

/** 数字の決まりを引く（`param` のある・なしを同じ形で読む）。 */
export const decisionNumberSpec = (key: DecisionNumberKey): DecisionNumberSpec => DECISION_NUMBERS[key];

/** やめる目安。`value` は、読んだ値と比べる数（プログラムが決めたもの）。 */
export interface DecisionStop {
  when: 'below' | 'above';
  value: number;
  /** 何か月続いたら越えたことにするか（「3 か月続けて」。続けることを求めなければ 1） */
  months: number;
}

/** 確かめることの読んだ値の 1 つ。 */
export interface DecisionCheckValue {
  /** 何の値か（月ごとの数字は `YYYY-MM`、その日の数字は `YYYY-MM-DD`） */
  period: string;
  /** 取得できなければ `null` */
  value: number | null;
  /** 取得できなかった理由 */
  missing: string;
  /** この値が、目安の数を越えているか（続けて何か月かは見ない） */
  crossed: boolean;
  readAt: string;
}

/** 確かめること（第43.20.5節）。 */
export interface DecisionCheck {
  id: string;
  /** 何を見るか */
  what: string;
  /** 読む数字。`ask` は人に聞く */
  source: DecisionNumberKey | 'ask';
  /** 品目・種類・プロジェクトの ID（要らなければ空）と、その名前 */
  param: string;
  paramName: string;
  unit: DecisionNumberUnit | '';
  /** 決めたときの値 */
  baseline: Pick<DecisionCheckValue, 'period' | 'value' | 'missing'>;
  /** やめる目安。報告にも一言にも無ければ `null` */
  stop: DecisionStop | null;
  /** 目安のもとの文（報告か一言からの引用）。人に聞くものは、これだけを出す */
  stopText: string;
  /** 振り返る日（`YYYY-MM-DD`） */
  due: string;
  /** いま目安を越えているか */
  crossed: boolean;
  /** 人への質問と、答え（人に聞くものだけ） */
  question: string;
  answer: string | null;
  /** 読んだ値（新しい順） */
  values: DecisionCheckValue[];
}

/** 振り返りの表の 1 行（プログラムが作る）。 */
export interface DecisionLookbackRow {
  what: string;
  unit: DecisionNumberUnit | '';
  before: number | null;
  /** 決めたときの値の月か日 */
  beforeOn: string;
  stop: DecisionStop | null;
  stopText: string;
  now: number | null;
  nowOn: string;
  crossed: boolean;
  /** 値が無いときの理由か、人に聞いた答え */
  text: string;
}

/** 振り返り（第43.20.6節）。 */
export interface DecisionLookback {
  id: string;
  /** 書いた日（`YYYY-MM-DD`） */
  on: string;
  /** `result` は決めたことの振り返り、`premise` は見送った理由の前提の見直し */
  kind: 'result' | 'premise';
  /** 1 行のまとめ */
  gist: string;
  table: DecisionLookbackRow[];
  /** 見出しごとの本文。`unverified` は、表に無い数字のある文 */
  sections: DecisionReport['sections'];
  /** 見送った理由の前提が変わったか（`premise` だけ） */
  changed: boolean;
}

/** 振り返りの進み。`making` は確かめることを作っているところ。 */
export type DecisionFollowState = 'none' | 'making' | 'watching' | 'dropped' | 'later' | 'done' | 'stopped';

/** 相談の「決めたこと」と「振り返り」のすべて（画面に渡すもの）。 */
export interface DecisionFollow {
  state: DecisionFollowState;
  /** 決めたこと（新しい順） */
  outcomes: DecisionOutcome[];
  checks: DecisionCheck[];
  /** 振り返り（新しい順） */
  lookbacks: DecisionLookback[];
  /** 振り返る日 */
  lookOn: string | null;
  /** 1 度延ばした理由 */
  delayed: string;
  /** 確かめることを作れなかったときの理由 */
  problem: string;
  /** 「プロジェクトにする」で作ったプロジェクト */
  projectId: string | null;
  /** 見える人の名前（始めた人だけに渡す） */
  viewers: string[];
  /** 「プロジェクトにする」を出すか（始めた人が、プロジェクト管理を使えるときだけ） */
  canProject: boolean;
}

/** 値を文にする（「2,700,000 円」「31.2%」）。 */
export function decisionNumberText(value: number | null, unit: DecisionNumberUnit | ''): string {
  if (value === null) return '取得できなかった';
  const n = unit === '%' || unit === '点' ? Math.round(value * 10) / 10 : Math.round(value * 100) / 100;
  return `${n.toLocaleString('ja-JP')}${unit === '%' || !unit ? unit : ` ${unit}`}`;
}

/** いつの値か（「2026 年 11 月」「12 月 30 日」）。 */
export function decisionPeriodText(period: string): string {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(period);
  if (!m) return '';
  return m[3] ? `${Number(m[2])} 月 ${Number(m[3])} 日` : `${m[1]} 年 ${Number(m[2])} 月`;
}

/** やめる目安を文にする（「30% を下回ったら」）。数にできなかったものは、もとの文を出す。 */
export function decisionStopText(c: Pick<DecisionCheck, 'stop' | 'stopText' | 'unit'>): string {
  if (!c.stop) return c.stopText;
  // 数字と記号の後だけ空ける（「30% を」「2,808,000 円を」）
  const value = decisionNumberText(c.stop.value, c.unit);
  return `${c.stop.months > 1 ? `${c.stop.months} か月続けて ` : ''}${value}${/[\d%]$/.test(value) ? ' ' : ''}を${c.stop.when === 'below' ? '下回ったら' : '上回ったら'}`;
}

/** 決めたことを 1 行にする（画面・書き出し・秘書で同じ文を出す）。 */
export function decisionOutcomeLine(o: DecisionOutcome): string {
  const day = new Date(Date.parse(o.at) + 9 * 3_600_000).toISOString().slice(0, 10);
  return `${DECISION_CHOICE_LABELS[o.choice]}${o.until ? `（${decisionDateText(o.until)}まで）` : ''} — ${decisionDateText(day)}`;
}

/** 日付を「2026 年 12 月 30 日」にする。 */
export function decisionDateText(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${m[1]} 年 ${Number(m[2])} 月 ${Number(m[3])} 日` : day;
}
