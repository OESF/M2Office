/**
 * @file 就業規則と、1 人ずつの労働条件の食い違い（仕様書 第63.19.3節、Q-662）。
 *
 * 就業規則を下回る労働条件は、その部分が無効になり、就業規則のとおりになる（労働契約法 第12条）。
 * M2Office の就業規則は「別の時刻や休みの日を労働条件通知書で決めた人は、それによる」と書いているので、時刻や曜日の違いは下回りではない。
 * **どの人にも当てはめると書いてある 4 つだけ**を、数で比べる。結果は人事・給与の区画の人にだけ見せる。
 */

import type { HrEmployee, HrTerms } from '@m2office/shared';
import type { RuleAnswers, RuleFacts } from '../answers.js';
import { workMinutes } from '../answers.js';
import { uses44, usesVariable } from './legal.js';
import { trialMonths } from './parts.js';

/** 比べる人 1 人（台帳の値）。 */
export interface RuleTermsPerson {
  id: string;
  name: string;
  hiredOn: string | null;
  terms: Pick<HrTerms, 'weeklyHours' | 'weeklyDays' | 'startTime' | 'endTime' | 'breakMinutes' | 'probationUntil' | 'schedule'>;
}

/** 下回っている条件 1 つ。 */
export interface TermsBelow {
  field: 'week' | 'rest' | 'break' | 'trial';
  label: string;
  have: string;
  rule: string;
}

/** 数で比べられないので、比べていないこと。 */
export const TERMS_NOT_COMPARED = ['手当・賞与・退職金', '定年', '休みの曜日と祝日', '文で書かれた条件', '家族の従業員の条件'];

/** 比べる人か。事業主と役員は労働者でなく、家族の従業員は労働者に当たるかを言い切れないので、比べない。 */
export const comparesTerms = (e: Pick<HrEmployee, 'category' | 'employment' | 'status'>): boolean => e.status === 'active' && e.category === 'employee' && e.employment !== 'officer';

const TIME = /^\d{1,2}:\d{2}$/;
/** 月を足した日（月末を越えない）。 */
function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * 1 人の労働条件のうち、就業規則を下回るもの。
 *
 * @returns `known` は、1 週間の働く時間が台帳から分かり、比べられたか（比べる必要の無い働き方なら真）
 */
export function termsBelow(a: RuleAnswers, f: RuleFacts, p: RuleTermsPerson, today: string): { below: TermsBelow[]; known: boolean } {
  const t = p.terms;
  const below: TermsBelow[] = [];
  const day = TIME.test(t.startTime) && TIME.test(t.endTime) && t.startTime !== t.endTime && t.breakMinutes !== null
    ? workMinutes({ start: t.startTime.padStart(5, '0'), end: t.endTime.padStart(5, '0'), breakMinutes: t.breakMinutes }) : null;
  // 期間をならして時間を数える働き方では、1 週間の数だけで下回るとは言えない
  const averaged = t.schedule === 'annual' || t.schedule === 'flex' || (t.schedule === 'shift' && usesVariable(a, f));
  const hours = t.weeklyHours ?? (day !== null && t.weeklyDays !== null ? (day * t.weeklyDays) / 60 : null);
  const limit = uses44(a, f) ? 44 : 40;
  if (!averaged) {
    if (hours !== null && hours > limit) below.push({ field: 'week', label: '1 週間に働く時間', have: `${Math.round(hours * 100) / 100} 時間`, rule: `${limit} 時間まで` });
    if ((t.weeklyDays ?? 0) >= 7) below.push({ field: 'rest', label: '休みの日', have: '1 週間に 7 日働く', rule: '毎週 1 日は休み' });
  }
  const need = day === null ? 0 : day > 480 ? 60 : day > 360 ? 45 : 0;
  if (day !== null && t.breakMinutes! < need) below.push({ field: 'break', label: '休憩', have: `${t.breakMinutes} 分`, rule: `${need} 分以上` });
  const months = trialMonths(a);
  // 終わったお試しの期間は、もう直すことが無い。「3 か月後の同じ日まで」と数えた 1 日の違いは、下回りとしない
  if (months && p.hiredOn && t.probationUntil && t.probationUntil >= today && t.probationUntil > addMonths(p.hiredOn, months)) {
    below.push({ field: 'trial', label: 'お試しの期間', have: `${t.probationUntil} まで`, rule: `入社から ${months} か月` });
  }
  return { below, known: averaged || hours !== null };
}
