/**
 * @file 従業員に不利になる直しを見つける（仕様書 第63.18.7節）。決めた答えと、直した答えを、決まったプログラムで比べる。
 *
 * 見つけても止めない。会社だけでは決められないことがあると示し、だれに・なぜを書く欄を出すために使う。
 */

import type { AnyCompanyRuleKind, CompanyRuleAddition } from '@m2office/shared';
import { minutesText, picked, yen, type RuleAnswers, type RuleFacts } from './answers.js';
import { retirementAge, scheduleOf, uses44, weeklyOff } from './work-rules/legal.js';
import { ALLOWANCES, CHILDCARE_WAYS, childcareWays } from './work-rules/questions.js';

const num = (a: RuleAnswers, q: string, f: string): number | undefined => (a[q]?.state === 'answered' ? a[q]!.numbers[f] : undefined);
const text = (a: RuleAnswers, q: string, f: string): string => (a[q]?.state === 'answered' ? a[q]!.texts[f] ?? '' : '');

/** 就業規則の、不利になる直し。 */
function workRules(x: RuleAnswers, y: RuleAnswers, facts: RuleFacts): string[] {
  const out: string[] = [];
  const say = (on: boolean, s: string) => { if (on) out.push(s); };
  const had = (q: string, ...ids: string[]) => picked(x, q, ...ids);
  const has = (q: string, ...ids: string[]) => picked(y, q, ...ids);
  const [s0, s1] = [scheduleOf(x), scheduleOf(y)];
  if (s0 && s1) say(s1.max > s0.max, `1 日に働く時間が増えます（${minutesText(s0.max)} → ${minutesText(s1.max)}）`);
  say(weeklyOff(y) < weeklyOff(x), `1 週間の休みの日が減ります（${weeklyOff(x)} 日 → ${weeklyOff(y)} 日）`);
  for (const [id, name] of [['national', '祝日の休み'], ['yearEnd', '年末年始の休み'], ['summer', '夏の休み']] as const) {
    if (had('holidays', id) && !has('holidays', id)) out.push(`${name}が無くなります`);
    else if (id !== 'national' && had('holidays', id) && text(x, 'holidays', id) !== text(y, 'holidays', id)) out.push(`${name}が変わります（${text(x, 'holidays', id)} → ${text(y, 'holidays', id)}）。日数が減るなら、不利になります`);
  }
  say(!uses44(x, facts) && uses44(y, facts), '1 週間に働く時間の上限が、40 時間から 44 時間に増えます');
  say(had('overtime', 'no') && !has('overtime', 'no'), '残業や、休みの日の仕事をしてもらうことができるようになります');
  say(had('halfDay', 'yes') && !has('halfDay', 'yes'), '半日の有給休暇が無くなります');
  for (const [id, name] of [['wedding', '結婚の休み'], ['funeral', 'お葬式の休み'], ['birth', '配偶者の出産の休み'], ['other', text(x, 'specialLeave', 'otherName')]] as const) {
    const [b, a] = [had('specialLeave', id) ? num(x, 'specialLeave', `${id}Days`) ?? 0 : 0, has('specialLeave', id) ? num(y, 'specialLeave', `${id}Days`) ?? 0 : 0];
    if (a < b) out.push(a ? `${name}が減ります（${b} 日 → ${a} 日）` : `${name}が無くなります`);
  }
  say(had('specialLeave', 'paid') && !has('specialLeave', 'paid'), '会社が決めた休みの日の給料が、出なくなります');
  for (const w of ALLOWANCES) {
    const name = w.name || text(x, 'allowances', 'otherName');
    if (!had('allowances', w.id)) continue;
    if (!has('allowances', w.id) || (!w.name && text(y, 'allowances', 'otherName') !== name)) out.push(`${name}が無くなります`);
    else if (text(y, 'allowances', w.who) && text(x, 'allowances', w.who) !== text(y, 'allowances', w.who)) out.push(`${name}の対象の人が変わります（${text(x, 'allowances', w.who) || '全員'} → ${text(y, 'allowances', w.who)}）`);
  }
  const rank = (a: RuleAnswers, q: string, order: string[]) => { const i = order.findIndex((id) => picked(a, q, id)); return i < 0 ? 0 : order.length - i; };
  say(rank(y, 'raise', ['yearly', 'sometimes']) < rank(x, 'raise', ['yearly', 'sometimes']), '給料の見直しの約束が減ります');
  for (const [q, name, order] of [['bonus', '賞与', ['yes', 'sometimes']], ['severance', '退職金', ['other', 'chutaikyo']]] as const) {
    const [b, a] = [rank(x, q, [...order]), rank(y, q, [...order])];
    if (b && !a) out.push(`${name}が無くなります`);
    else if (q === 'bonus' && a < b) out.push('賞与の約束が、「出す」から「出すことがある」に変わります');
    else if (q === 'severance' && b && a !== b) out.push('退職金の決まりが変わります。もらえる額が減るなら、不利になります');
    else if (a && text(y, q, 'who') && text(x, q, 'who') !== text(y, q, 'who')) out.push(`${name}の対象の人が変わります（${text(x, q, 'who') || '全員'} → ${text(y, q, 'who')}）`);
  }
  const [m0, m1] = [num(x, 'sickLeave', 'months') ?? 0, num(y, 'sickLeave', 'months') ?? 0];
  if (m1 < m0) out.push(m1 ? `病気で休むときに籍を残す期間が減ります（${m0} か月 → ${m1} か月）` : '病気で休むときに籍を残す決まりが無くなります');
  const [r0, r1] = [retirementAge(x), retirementAge(y)];
  if (r1 && (!r0 || r1 < r0)) out.push(r0 ? `定年が早くなります（${r0} 歳 → ${r1} 歳）` : `定年（${r1} 歳）ができます`);
  const days = (a: RuleAnswers) => (picked(a, 'notice', 'm1') ? 30 : picked(a, 'notice', 'days') ? num(a, 'notice', 'days') ?? 14 : 14);
  say(days(y) > days(x), '辞めるときの申し出が早くなります');
  const trial = (a: RuleAnswers) => (picked(a, 'trial', 'm6') ? 6 : picked(a, 'trial', 'm3') ? 3 : 0);
  say(trial(y) > trial(x), 'お試しの期間が長くなります');
  say(!had('discipline', 'yes') && has('discipline', 'yes'), '決まりを破ったときの処分ができます');
  const gone = childcareWays(x).filter((w) => !childcareWays(y).includes(w));
  if (gone.length) out.push(`子育て中の人が選べる働き方が減ります（${gone.map((w) => CHILDCARE_WAYS.find((z) => z.id === w)!.label).join('・')}）`);
  return out;
}

/** 旅費と経費の、不利になる直し。 */
function expense(x: RuleAnswers, y: RuleAnswers): string[] {
  const out: string[] = [];
  const names: Record<string, string> = { transport: '交通費', lodging: '宿泊', supplies: '備品や消耗品', entertain: 'お客様との食事や手みやげ' };
  for (const [id, name] of Object.entries(names)) if (picked(x, 'items', id) && !picked(y, 'items', id)) out.push(`${name}を立て替えられなくなります`);
  const [l0, l1] = [num(x, 'lodging', 'limit'), num(y, 'lodging', 'limit')];
  if (l1 && !l0 && x['lodging'] && x['lodging'].state !== 'undecided' && !picked(x, 'lodging', 'none')) out.push(`宿泊に上限ができます（1 泊 ${yen(l1)}）`);
  else if (l0 && l1 && l1 < l0) out.push(`宿泊の上限が下がります（${yen(l0)} → ${yen(l1)}）`);
  const [a0, a1] = [num(x, 'allowance', 'amount') ?? 0, num(y, 'allowance', 'amount') ?? 0];
  if (a1 < a0) out.push(a1 ? `日当が下がります（${yen(a0)} → ${yen(a1)}）` : '日当が無くなります');
  const [k0, k1] = [num(x, 'car', 'yenPerKm') ?? 0, num(y, 'car', 'yenPerKm') ?? 0];
  if (k0 && k1 && k1 < k0) out.push(`自分の車を使ったときの額が下がります（1 km ${yen(k0)} → ${yen(k1)}）`);
  if (picked(x, 'car', 'perKm', 'actual') && picked(y, 'car', 'no')) out.push('自分の車を使ったときの支払いが無くなります');
  if (picked(x, 'seat', 'reserved') && picked(y, 'seat', 'free')) out.push('新幹線の席が、指定席から自由席になります');
  if (picked(x, 'lostReceipt', 'note') && picked(y, 'lostReceipt', 'ask', 'no')) out.push('領収書を無くしたときに、払われないことがあります');
  return out;
}

/**
 * 従業員に不利になる直し（画面にそのまま出す文）。無ければ空。
 *
 * @param before いま使っている決まりの答えと、会社が足した文
 */
export function worsened(
  kind: AnyCompanyRuleKind, before: { answers: RuleAnswers; additions: CompanyRuleAddition[] }, after: { answers: RuleAnswers; additions: CompanyRuleAddition[] }, facts: RuleFacts,
): string[] {
  const own = kind === 'work-rules' ? workRules(before.answers, after.answers, facts) : kind === 'expense' ? expense(before.answers, after.answers) : [];
  const kept = new Set(after.additions.map((a) => a.id));
  return [...own, ...before.additions.filter((a) => !kept.has(a.id)).map((a) => `会社が足した文「${a.heading}」が無くなります`)];
}
