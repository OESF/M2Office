/**
 * @file 就業規則の答えが、法律の下限を割っていないかの確かめ（仕様書 第63.18.3節）。AI ではなく、決まったプログラムで行う。
 *
 * 割る答えは、わけと下限を示して聞き直し、下書きに入れない。割増率と有給休暇の日数は聞かず、部品が法律の数を入れる。
 */

import { isSettled, parseShifts, picked, spanMinutes, minutesText, workMinutes, type RuleAnswers, type RuleFacts, type WorkSpan } from '../answers.js';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** 働く時刻の組（決まった時刻なら 1 組）と、いちばん長い日・短い日の働く分。答えが無ければ `null`。 */
export function scheduleOf(a: RuleAnswers): { spans: WorkSpan[]; max: number; min: number; shift: boolean } | null {
  const h = a['hours'];
  if (h?.state !== 'answered') return null;
  const shift = h.picks.includes('shift');
  const spans = shift ? parseShifts(h.texts['shifts'] ?? '') : [{ name: '', start: h.texts['start']!, end: h.texts['end']!, breakMinutes: h.numbers['break']! }];
  return spans?.length ? { spans, max: Math.max(...spans.map(workMinutes)), min: Math.min(...spans.map(workMinutes)), shift } : null;
}

/** 決まった休みの、1 週間の日数（曜日と、シフトで休む日数）。祝日と年末年始は数えない。 */
export const weeklyOff = (a: RuleAnswers): number =>
  (a['holidays']?.picks ?? []).filter((p) => DAYS.includes(p)).length + (picked(a, 'holidays', 'roster') ? a['holidays']!.numbers['perWeek'] ?? 0 : 0);

/** 1 か月単位の変形労働時間制を使うか（人事の設定で使っていて、シフトで働く会社だけ。第63.18.4節）。 */
export const usesVariable = (a: RuleAnswers, f: RuleFacts): boolean => f.hr?.settings?.shift.variable === true && picked(a, 'hours', 'shift');

/** 週 44 時間の特例を使うか（10 人未満の商業・映画や演劇・保健衛生・接客娯楽。労働基準法施行規則 第25条の2）。 */
export const uses44 = (a: RuleAnswers, f: RuleFacts): boolean =>
  (f.headcount ?? 0) < 10 && (picked(a, 'holidays', 'special44') || (usesVariable(a, f) && f.hr!.settings!.shift.special44));

/** 下限を割っているところ 1 つ。 */
export interface LegalProblem {
  /** 関わる問い。 */
  questions: string[];
  message: string;
}

/**
 * 答えの組み合わせで、法律の下限を割っているところ。まだ答えていない問いは見ない。
 */
export function legalProblems(a: RuleAnswers, f: RuleFacts): LegalProblem[] {
  const out: LegalProblem[] = [];
  const no = (questions: string[], message: string) => out.push({ questions, message });
  const s = scheduleOf(a);
  const variable = usesVariable(a, f);
  for (const x of s?.spans ?? []) {
    const name = x.name ? `${x.name}は、` : '';
    const work = workMinutes(x);
    if (work <= 0 || x.breakMinutes >= spanMinutes(x)) { no(['hours'], `${name}休憩が、働く時刻より長くなっています`); continue; }
    if (work > 480 && !variable) no(['hours'], `${name}1 日に働く時間が ${minutesText(work)}になります。1 日に 8 時間までです（労働基準法 第32条）`);
    const need = work > 480 ? 60 : work > 360 ? 45 : 0;
    if (x.breakMinutes < need) no(['hours'], `${name}休憩が足りません。働く時間が 6 時間を超えたら 45 分、8 時間を超えたら 1 時間が要ります（労働基準法 第34条）`);
  }
  if (a['holidays']?.state === 'answered') {
    const off = weeklyOff(a);
    if (off < 1) no(['holidays'], '毎週 1 日は、休みの日が要ります（労働基準法 第35条）。曜日を選ぶか、シフトで休む日数を入れてください');
    if (picked(a, 'holidays', 'special44') && (f.headcount ?? 0) >= 10) no(['holidays'], '1 週間に 44 時間までの特例は、10 人未満の会社だけが使えます（労働基準法施行規則 第25条の2）');
    if (s && off >= 1 && !variable) {
      // 組が 2 つ以上なら、組み合わせで変わる。いちばん短い組だけで働いても超えるときに断る（ほかは条文の上限と「知っておくこと」で守る）
      const week = s.min * Math.max(0, 7 - off);
      const limit = uses44(a, f) ? 44 : 40;
      if (week > limit * 60) {
        no(['hours', 'holidays'], `1 週間に働く時間が ${minutesText(week)}になります。1 週間に ${limit} 時間までです（労働基準法 第32条）。休みの日を増やすか、働く時間を短くしてください`
          + (limit === 40 && (f.headcount ?? 0) < 10 ? '。10 人未満の商店・医院・飲食店などは、44 時間まで選べます' : ''));
      }
    }
  }
  if (picked(a, 'specialLeave', 'paid') && a['specialLeave']!.picks.length === 1) no(['specialLeave'], 'どの休みに給料を払うかを選んでください');
  const days = picked(a, 'notice', 'days') ? a['notice']!.numbers['days'] ?? 0 : 0;
  if (days > 31) no(['notice'], '1 か月より前の申し出は、求められません。期間を決めずに雇った人は、2 週間前の申し出で辞められます（民法 第627条）');
  const age = picked(a, 'retirement', 'age') ? a['retirement']!.numbers['age'] ?? 60 : 60;
  if (age < 60) no(['retirement'], '定年は、60 歳より低くできません（高年齢者雇用安定法 第8条）');
  if (a['childcare']?.state === 'answered' && a['childcare'].picks.length < 2) no(['childcare'], '2 つ以上を選んでください（育児・介護休業法 第23条の3）');
  return out;
}

/** 法律で必ず書くこと（労働基準法 第89条第1号〜第3号）を、確かめる細かさに分けたもの。 */
export const ARTICLE_89 = {
  hours: { no: '第1号', label: '始まりと終わりの時刻' }, break: { no: '第1号', label: '休憩' }, holiday: { no: '第1号', label: '休みの日' }, leave: { no: '第1号', label: '休暇' },
  rotation: { no: '第1号', label: '交替の決まり' }, wage: { no: '第2号', label: '給料の決め方と計算・払い方' }, payday: { no: '第2号', label: '給料の締め日と支払日' }, raise: { no: '第2号', label: '給料の見直し' },
  leaving: { no: '第3号', label: '辞めるとき' }, dismissal: { no: '第3号', label: '解雇の理由' },
} as const;
export type Article89 = keyof typeof ARTICLE_89;

/** この答えで、必ず書かなければならないこと（交替は、シフトの会社だけ）。 */
export const requiredBy89 = (a: RuleAnswers): Article89[] => (Object.keys(ARTICLE_89) as Article89[]).filter((k) => k !== 'rotation' || picked(a, 'hours', 'shift'));

/** 定年の歳（無ければ `null`）。 */
export function retirementAge(a: RuleAnswers): number | null {
  if (!isSettled(a, 'retirement')) return null;
  return picked(a, 'retirement', 'r65') ? 65 : picked(a, 'retirement', 'r60') ? 60 : picked(a, 'retirement', 'age') ? a['retirement']!.numbers['age'] ?? null : null;
}
