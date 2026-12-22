/**
 * @file 人事・給与の設定と、就業規則の答えのつなぎ（仕様書 第63.18.2節・第63.18.9節）。
 *
 * - 設定で分かっている答えを、まとまりの頭で 1 度に確かめる形にする（{@link hrPresets}）。はっきり読めるものだけを答えにし、読めないものはふつうに聞く
 * - 決めたら、答えから直接、設定の案を作る（{@link hrProposalRaw}）。文書を AI に読ませ直さない。入れるかは管理者が選ぶ（第30.8.2節）
 */

import type { CompanyRuleAnswer, CompanyRuleQuestion } from '@m2office/shared';
import { answered, isSettled, parseShifts, picked, shiftLines, type RuleAnswers, type RuleFacts } from '../answers.js';
import { cleanRuleAnswer } from '../questions.js';
import type { PartContext } from '../parts.js';
import { legalHolidayOf, WORK_RULES_PARTS } from './parts.js';
import { ALLOWANCES, DAY_IDS, holidayAnswer } from './questions.js';

const NONE = /^(昇給|賞与|退職金|退職手当)?(は|:|：)?、?(なし|無し|無い|ない|ありません|支給しない|支給なし|行わない)。?$/;
/** 会社の定めの文が「無い」と言い切っているか。空白を先に取り除き、空白が長く続く文でもすぐ終わる形にする。 */
export const saysNone = (text: string): boolean => NONE.test(text.replace(/\s/g, ''));
const NAMES: [string, RegExp][] = [['commute', /通勤|交通費/], ['position', /役職|職務|管理職/], ['family', /家族|扶養/], ['license', /資格|免許/], ['housing', /住宅|家賃/]];

/** 設定から読める答え（問いの ID ごと）。 */
function known(f: RuleFacts): Record<string, CompanyRuleAnswer> {
  const out: Record<string, CompanyRuleAnswer> = {};
  const kinds = new Set((f.hr?.employments ?? []).flatMap((e) => (e === 'officer' ? [] : [e === 'arbeit' ? 'part' : e])));
  if (kinds.size) out['kinds'] = answered(['regular', 'contract', 'part'].filter((k) => kinds.has(k as 'part')));
  const s = f.hr?.settings;
  if (!s) return out;
  if (s.shift.patterns.length) {
    const lines = shiftLines(s.shift.patterns);
    // 名前に数が入るなど、欄の形で読み戻せないものは、答えにしない
    if (parseShifts(lines)) out['hours'] = answered(['shift'], { shifts: lines });
  }
  const off = [0, 1, 2, 3, 4, 5, 6].filter((d) => !s.work.weekdays.includes(d));
  if (off.length && s.work.weekdays.length) out['holidays'] = holidayAnswer(off, s.work.nationalHolidays);
  out['overtime'] = answered([s.agreement.enabled ? 'yes' : 'no']);
  out['halfDay'] = answered([s.leave.halfDay ? 'yes' : 'no']);
  out['payday'] = answered([s.pay.payMonth], {}, { closing: s.pay.closingDay, pay: s.pay.payDay });
  if (s.payroll.items.length) {
    const names = s.payroll.items.map((i) => i.name);
    const rest = names.filter((x) => !NAMES.some(([, re]) => re.test(x)));
    out['allowances'] = answered([...NAMES.filter(([, re]) => names.some((x) => re.test(x))).map(([id]) => id), ...(rest.length ? ['other'] : [])], rest.length ? { otherName: rest.join('、') } : {});
  }
  const month = /^毎年\s*(\d{1,2})\s*月/.exec(s.notice.raise.normalize('NFKC').trim());
  if (month) out['raise'] = answered(['yearly'], {}, { month: Number(month[1]) });
  else if (saysNone(s.notice.raise)) out['raise'] = answered(['no']);
  if (saysNone(s.notice.bonus)) out['bonus'] = answered(['no']);
  if (saysNone(s.notice.severance)) out['severance'] = answered(['no']);
  return out;
}

/** まだ答えていない問いのうち、設定で分かっている答え（欄の決まりに合うものだけ）。 */
export function hrPresets(questions: CompanyRuleQuestion[], answers: RuleAnswers, f: RuleFacts): { question: CompanyRuleQuestion; answer: CompanyRuleAnswer }[] {
  const all = known(f);
  return questions.flatMap((question) => {
    const raw = answers[question.id] ? undefined : all[question.id];
    const r = raw ? cleanRuleAnswer(question, raw) : null;
    return r && 'answer' in r ? [{ question, answer: r.answer }] : [];
  });
}

/**
 * 決めた答えから、人事・給与の設定の案の元（規程を読み取った答えと同じ形の JSON）を作る。
 *
 * @remarks 根拠の抜き書きには、組み立てた条の文を使う。給料の割増率は聞いていないので、案に入れない
 */
export function hrProposalRaw(c: PartContext): string {
  const { a } = c;
  const lines = (id: string): string[] => {
    const p = WORK_RULES_PARTS.find((x) => x.id === id)!;
    return p.when?.(c) ?? true ? p.text(c) : [];
  };
  const out: Record<string, { value: unknown; quote: string }> = {};
  const put = (key: string, value: unknown, quote: string | undefined) => { if (quote) out[key] = { value, quote }; };
  if (a['payday']?.state === 'answered') {
    const quote = lines('wr-payday')[0];
    put('closingDay', a['payday'].numbers['closing'], quote);
    put('payDay', a['payday'].numbers['pay'], quote);
    put('payMonth', a['payday'].picks[0], quote);
  }
  if (a['holidays']?.state === 'answered') {
    const quote = lines('wr-holidays').filter((l) => /^（\d+）/.test(l)).join('、');
    const off = DAY_IDS.map((d, i) => (picked(a, 'holidays', d) ? i : -1)).filter((i) => i >= 0);
    // シフトで休む会社の働く曜日は、休みの答えからは決まらない
    if (off.length && !picked(a, 'holidays', 'roster')) put('workdays', [0, 1, 2, 3, 4, 5, 6].filter((d) => !off.includes(d)), quote);
    const legal = '日月火水木金土'.indexOf(legalHolidayOf(c).slice(0, 1));
    if (/^.曜日$/.test(legalHolidayOf(c))) put('legalHoliday', legal, lines('wr-holidays').find((l) => l.startsWith('このうち')));
    put('nationalHolidays', picked(a, 'holidays', 'national'), quote);
  }
  if (isSettled(a, 'halfDay')) put('halfDay', picked(a, 'halfDay', 'yes'), lines('wr-annual').find((l) => /取れる。$|1 日ごとに取る。$/.test(l)));
  const names = ALLOWANCES.filter((x) => picked(a, 'allowances', x.id)).flatMap((x) => (x.name ? [x.name] : (a['allowances']!.texts['otherName'] ?? '').split(/[、,・]/).map((y) => y.trim()).filter(Boolean)));
  const now = c.facts.hr?.settings?.payroll.items.map((i) => i.name) ?? [];
  // いまの手当と同じ種類なら、案にしない（割増の基礎などの、会社が直した扱いを消さないため）
  const kindOf = (x: string) => NAMES.find(([, re]) => re.test(x))?.[0] ?? x;
  if (names.length && [...new Set(names.map(kindOf))].sort().join() !== [...new Set(now.map(kindOf))].sort().join()) put('allowances', names, lines('wr-allowances').slice(1).join('、'));
  for (const [key, id] of [['raise', 'wr-raise'], ['bonus', 'wr-bonus'], ['severance', 'wr-severance']] as const) {
    const text = lines(id).join('');
    put(key, text, text);
  }
  const leaving = [lines('wr-retirement').join(''), lines('wr-leave').find((l) => l.startsWith('辞めたいとき')) ?? '', '解雇の事由は、就業規則の「解雇」の条による。'].filter(Boolean).join('\n');
  put('retirement', leaving, lines('wr-leave').find((l) => l.startsWith('辞めたいとき')));
  return JSON.stringify(out);
}
