/**
 * @file 会社の決まりの答えと、聞かなくても分かっていることの形（仕様書 第63.6節・第63.18.2節）。問いと部品の両方が使う。
 */

import { HR_EMPLOYMENTS, type AiPolicyMode, type CompanyRuleAnswer, type CompanyRuleField, type HrSettings, type WorkRulesForm } from '@m2office/shared';
import type { ExtensionRule } from './extension.js';

/** 人事・給与で分かっていること（就業規則だけで使う）。 */
export interface RuleHrFacts {
  /** 会社の設定。一度も保存していなければ `null`（既定の値を、会社の答えとして見せないため）。 */
  settings: HrSettings | null;
  /** 台帳にいる人の雇い方（重なりを除いたもの）。 */
  employments: (typeof HR_EMPLOYMENTS)[number]['id'][];
}

/** 聞かなくても分かっていること。 */
export interface RuleFacts {
  /** 就業規則を登録しているか。登録していれば聞かない（登録が無くても、紙で持っていることがあるので聞く）。 */
  workRules: boolean;
  /** 就業規則に処分（懲戒）を書いたか。M2Office で作っていなければ `null`。 */
  discipline?: boolean | null;
  /** 社長のほかに働いている人の数。分からなければ `null`。 */
  headcount?: number | null;
  /** 就業規則の形（10 人以上なら、いつもふつうの形）。 */
  form?: WorkRulesForm;
  /** ハラスメントの方針を決めているか。 */
  harassmentPolicy?: boolean;
  hr?: RuleHrFacts | null;
  /** 会社の設定の住所・電話番号・法人か（情報の扱いだけで使う。お客様に示す文に書く）。 */
  profile?: { address: string; phone: string; corporation: boolean };
  /** 会社の AI の方針（情報の扱いだけで使う）。 */
  aiMode?: AiPolicyMode;
  /** 拡張機能（クルー）が足した決まりの、問いと部品（第63.19.6節）。本体の決まりでは無い。 */
  custom?: ExtensionRule;
}

/** 答えの一式（問いの ID ごと）。 */
export type RuleAnswers = Record<string, CompanyRuleAnswer>;

/** 問いの定義。`when` が偽なら聞かない。 */
export interface QuestionDef {
  id: string;
  text: string;
  topic: string;
  multiple?: boolean;
  choices?: { id: string; label: string; fields?: string[]; when?: (a: RuleAnswers, f: RuleFacts) => boolean }[];
  /** いつも出す欄。 */
  fields?: string[];
  defs?: CompanyRuleField[];
  hint?: string | ((a: RuleAnswers, f: RuleFacts) => string);
  when?: (a: RuleAnswers, f: RuleFacts) => boolean;
  /** 法律で必ず書くこと（「まだ決めていない」を選べない）。 */
  required?: boolean;
  /** 会社でしか分からないこと（「おまかせ」を選べない）。 */
  own?: boolean;
  /** まとまりの名前。 */
  block?: string;
}

/** 答えの中で、その選択肢を選んだか。 */
export const picked = (a: RuleAnswers, question: string, ...ids: string[]): boolean =>
  a[question]?.state === 'answered' && ids.some((id) => a[question]!.picks.includes(id));

/** 決めた（答えたか、おまかせにした）。「まだ決めていない」と未回答は条文にしない。 */
export const isSettled = (a: RuleAnswers, question: string): boolean => a[question]?.state === 'answered' || a[question]?.state === 'omakase';

/** 答えた形の答えを作る。 */
export const answered = (picks: string[] = [], texts: Record<string, string> = {}, numbers: Record<string, number> = {}): CompanyRuleAnswer =>
  ({ state: 'answered', picks, texts, numbers });

/** 円の書き方。 */
export const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;

/** 日の書き方（31 は末日）。 */
export const dayText = (n: number): string => (n >= 31 ? '末日' : `${n} 日`);

/** 時刻の書き方（`09:30` → 「9 時 30 分」）。 */
export const timeText = (t: string): string => `${Number(t.slice(0, 2))} 時${t.slice(3) === '00' ? '' : ` ${Number(t.slice(3))} 分`}`;

/** 分の長さの書き方（480 → 「8 時間」、465 → 「7 時間 45 分」）。 */
export const minutesText = (m: number): string =>
  [m >= 60 ? `${Math.floor(m / 60)} 時間` : '', m % 60 || m === 0 ? `${m % 60} 分` : ''].filter(Boolean).join(' ');

const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/** 時刻をそろえる（「9:00」「９時３０分」→ `09:30`）。読めなければ `null`。 */
export function cleanTime(v: unknown): string | null {
  const m = /^(\d{1,2})(?::(\d{2})|時(?:(\d{1,2})分|(半))?)$/.exec(String(v ?? '').normalize('NFKC').replace(/\s/g, ''));
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[4] ? 30 : Number(m[2] ?? m[3] ?? 0);
  return h <= 23 && min <= 59 ? `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` : null;
}

/** 働く時刻 1 組。 */
export interface WorkSpan {
  name: string;
  start: string;
  end: string;
  breakMinutes: number;
}

/** 組の数の上限。 */
export const SHIFT_MAX = 8;

/**
 * 組ごとの時刻を読む（1 行に 1 組。「早番 7:00〜16:00 休憩 60 分」）。
 *
 * @returns 読めない行が 1 つでもあれば `null`（一部だけを条文にしないため）
 */
export function parseShifts(text: string): WorkSpan[] | null {
  const lines = text.normalize('NFKC').split(/\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0 || lines.length > SHIFT_MAX) return null;
  const out: WorkSpan[] = [];
  for (const raw of lines) {
    if (raw.length > 80) return null;
    // 「22時〜翌7時半」のような書き方も受ける
    const line = raw.replace(/翌日?/g, '').replace(/(\d{1,2})時(?:(半)|(\d{1,2})分)?/g, (_m, h: string, half?: string, min?: string) => `${h}:${half ? '30' : (min ?? '0').padStart(2, '0')}`);
    const m = /^(\D{1,20}?) ?(\d{1,2}):(\d{2}) ?[~〜\-–ー] ?(\d{1,2}):(\d{2}) ?[(、,]? ?休憩 ?(\d{1,3}) ?分 ?\)?$/.exec(line);
    const start = m && cleanTime(`${m[2]}:${m[3]}`);
    const end = m && cleanTime(`${m[4]}:${m[5]}`);
    if (!m || !start || !end) return null;
    out.push({ name: m[1]!.trim(), start, end, breakMinutes: Number(m[6]) });
  }
  return new Set(out.map((s) => s.name)).size === out.length ? out : null;
}

/** 組ごとの時刻を、欄に入れる形にする。 */
export const shiftLines = (spans: WorkSpan[]): string => spans.map((s) => `${s.name} ${s.start}〜${s.end} 休憩 ${s.breakMinutes} 分`).join('\n');

/** 始まりから終わりまでの分（終わりが始まりより前なら、次の日とみる）。 */
export const spanMinutes = (s: Pick<WorkSpan, 'start' | 'end'>): number => {
  const d = toMinutes(s.end) - toMinutes(s.start);
  return d > 0 ? d : d + 1440;
};

/** 休憩を除いた、働く分。 */
export const workMinutes = (s: Pick<WorkSpan, 'start' | 'end' | 'breakMinutes'>): number => spanMinutes(s) - s.breakMinutes;

/** 時刻に分を足す。 */
export const addMinutes = (t: string, m: number): string => {
  const x = (toMinutes(t) + m) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
};
