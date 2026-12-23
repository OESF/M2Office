/**
 * @file 就業規則の条文の部品（仕様書 第63.18.1節〜第63.18.4節）。文はすべて運営が書いたもので、国のモデル就業規則や民間のひな形の文を写していない。
 *
 * - 会社の答えから来る約束は `promise`、法律で決まっていてどの会社も同じ約束は `lawPromise` に分ける（第63.18.8節）
 * - 法律で必ず書くこと（労働基準法 第89条第1号〜第3号）を満たす部品は `covers` を持つ。欠けていれば決められない
 * - 割増率と有給休暇の日数は法律の数を入れ、人事の設定がそれより高ければ設定の数を入れる
 * - 答えていないことで、お金・休み・処分の約束を増やさない。固定の残業代・競業の禁止・裁量労働・フレックスの部品は作らない（Q-651）
 */

import { dayText, isSettled, minutesText, picked, timeText, workMinutes, type RuleAnswers } from '../answers.js';
import type { PartContext, RulePart } from '../parts.js';
import { retirementAge, scheduleOf, uses44, usesVariable } from './legal.js';
import { ALLOWANCES, DAY_IDS } from './questions.js';

const pick = (c: PartContext, q: string, ...ids: string[]) => picked(c.a, q, ...ids);
const settled = (c: PartContext, q: string) => isSettled(c.a, q);
const omakase = (c: PartContext, q: string) => c.a[q]?.state === 'omakase';
const t = (c: PartContext, q: string, f: string) => c.a[q]?.texts[f] ?? '';
const n = (c: PartContext, q: string, f: string) => c.a[q]?.numbers[f] ?? 0;
const list = (items: string[]) => items.map((x, i) => `（${i + 1}）${x}`);
const normal = (c: PartContext) => c.facts.form === 'normal';
const kindName: Record<string, string> = { regular: '正社員', contract: '契約社員', part: 'パートやアルバイト' };
const weekLimit = (c: PartContext) => (uses44(c.a, c.facts) ? 44 : 40);

/** 休みの日の並び（条文と約束の両方で使う）。 */
function holidayItems(c: PartContext): string[] {
  const p = c.a['holidays']?.picks ?? [];
  const week = [...DAY_IDS.slice(1), DAY_IDS[0]].filter((d) => p.includes(d)).map((d) => `${'日月火水木金土'[DAY_IDS.indexOf(d)]}曜日`);
  return [
    ...(week.length ? [week.join('、')] : []), ...(p.includes('roster') ? [`1 週間に ${n(c, 'holidays', 'perWeek')} 日、シフト表で決める日`] : []),
    ...(p.includes('national') ? ['祝日'] : []), ...(p.includes('yearEnd') ? [`年末年始（${t(c, 'holidays', 'yearEnd')}）`] : []), ...(p.includes('summer') ? [`夏の休み（${t(c, 'holidays', 'summer')}）`] : []),
  ];
}

/** 毎週 1 日の、法律で決められた休み。人事の設定で決めた曜日が休みに入っていれば、それを使う。 */
export function legalHolidayOf(c: PartContext): string {
  const p = c.a['holidays']?.picks ?? [];
  const set = c.facts.hr?.settings?.work.legalHoliday;
  const off = DAY_IDS.map((d, i) => (p.includes(d) ? i : -1)).filter((i) => i >= 0);
  const day = set !== undefined && off.includes(set) ? set : off.length === 1 ? off[0]! : null;
  return day !== null ? `${'日月火水木金土'[day]}曜日` : '日曜日から土曜日までの 1 週間にある休みの日のうち、いちばん後の日';
}

/** 手当の並び。 */
const allowanceItems = (c: PartContext) => ALLOWANCES.filter((x) => pick(c, 'allowances', x.id))
  .map((x) => ({ name: x.name || t(c, 'allowances', 'otherName'), who: t(c, 'allowances', x.who) }));
/** 割増率（法律の数と人事の設定の、高いほう）。 */
function rates(c: PartContext) {
  const s = c.facts.hr?.settings?.payroll.premiums;
  const max = (law: number, own?: number) => Math.max(law, own ?? 0);
  return { overtime: max(25, s?.overtime), over60: max(50, s?.over60), night: max(25, s?.night), holiday: max(35, s?.holiday) };
}
const above = (c: PartContext) => { const r = rates(c); return r.overtime > 25 || r.over60 > 50 || r.night > 25 || r.holiday > 35; };
const rateText = (c: PartContext) => { const r = rates(c); return `残業には ${r.overtime}%（1 か月に 60 時間を超えた分は ${r.over60}%）、法律で決められた休みの日の仕事には ${r.holiday}%、夜 10 時から朝 5 時までの仕事には ${r.night}% を足して払います`; };

/** お試しの期間の月数（無ければ 0）。 */
export const trialMonths = (a: RuleAnswers): number => (picked(a, 'trial', 'm3') ? 3 : picked(a, 'trial', 'm6') ? 6 : 0);
const noticeText = (c: PartContext) => (pick(c, 'notice', 'm1') ? '1 か月前' : pick(c, 'notice', 'days') ? `${n(c, 'notice', 'days')} 日前` : '2 週間前');
const hasSickLeave = (c: PartContext) => normal(c) && pick(c, 'sickLeave', 'yes');
const disciplined = (c: PartContext) => normal(c) && pick(c, 'discipline', 'yes');

const LEAVES: { id: string; when: string; days: string }[] = [
  { id: 'wedding', when: '本人が結婚したとき', days: 'weddingDays' }, { id: 'funeral', when: '親、配偶者、子が亡くなったとき', days: 'funeralDays' },
  { id: 'birth', when: '配偶者が子を産んだとき', days: 'birthDays' }, { id: 'other', when: '', days: 'otherDays' },
];
const leaveItems = (c: PartContext) => LEAVES.filter((x) => pick(c, 'specialLeave', x.id)).map((x) => `${x.when || t(c, 'specialLeave', 'otherName')}は、${n(c, 'specialLeave', x.days)} 日`);

const CONDUCT: { id: string; text: string; short: string }[] = [
  { id: 'contact', short: '休むときと遅れるときは連絡する', text: '休むときと、遅れるときは、仕事の始まる時刻までに会社に連絡する。急なことで連絡できないときは、できるようになったらすぐに連絡する' },
  { id: 'secret', short: '仕事で知った秘密を守る', text: '仕事で知った、会社とお客様の秘密を、仕事のほかに使わず、人に話さない。辞めた後も同じとする' },
  { id: 'side', short: '副業は前もって届け出る', text: 'ほかの仕事（副業）をするときは、前もって会社に届け出る。会社は、仕事に障りが出る、会社の秘密がもれる、会社の信用を傷つける、会社の利益を害する、のどれかに当たるときは、やめるか、やり方を変えるように求めることがある' },
  { id: 'dress', short: '身だしなみを整える', text: '身だしなみは、清潔で、仕事の安全と、お客様への応対に合うものにする' },
  { id: 'sns', short: 'SNS に秘密や人を傷つけることを書かない', text: 'SNS やインターネットに、会社やお客様の秘密と、人を傷つけることを書かない' },
];
const conductIds = (c: PartContext) => (omakase(c, 'conduct') ? ['contact', 'secret'] : c.a['conduct']?.picks ?? []);

/** 就業規則の部品（並びが条の順）。 */
export const WORK_RULES_PARTS: RulePart[] = [
  {
    id: 'wr-purpose', version: 1, doc: 'main', heading: '目的', question: '', obligation: false, sources: ['labour'], law: '労働基準法 第89条',
    text: (c) => [`この規則は、${c.company || '会社'}で働く人の、働く時間、休み、給料、入社と退職などの決まりを定める。`, 'この規則に書いていないことは、労働基準法などの法律による。'],
  },
  {
    id: 'wr-scope', version: 1, doc: 'main', heading: '対象の人', question: 'kinds', obligation: false, sources: ['contract'], law: '労働契約法 第7条・第12条',
    text: (c) => {
      const kinds = (c.a['kinds']?.picks ?? []).map((k) => kindName[k]!);
      return [
        `この規則は、会社が雇うすべての従業員${kinds.length ? `（${kinds.join('、')}）` : ''}に当てはまる。対象の人を書いた条は、そこに書いた人だけに当てはまる。`,
        '働く日と時間、給料の額、雇う期間は、1 人ずつの労働条件通知書で決める。労働条件通知書の条件がこの規則より良いところは、労働条件通知書による。',
      ];
    },
  },
  {
    id: 'wr-join', version: 1, doc: 'main', heading: '入社のとき', question: '', obligation: true, sources: ['labour'], law: '労働基準法 第15条',
    text: () => ['会社は、従業員を雇うときに、給料、働く時間、休みなどの条件を書いた労働条件通知書を渡す。', '従業員は、住所、連絡先、給料の振込先など、会社の手続きに要ることを届け出る。変わったときも、すぐに届け出る。'],
    lawPromise: () => ['雇うときに、働く条件を書いた書面を渡します'],
  },
  {
    id: 'wr-trial', version: 1, doc: 'main', heading: 'お試しの期間', question: 'trial', obligation: true, group: 'leaving', sources: ['labour', 'contract'], law: '労働基準法 第20条・第21条、労働契約法 第16条',
    when: (c) => trialMonths(c.a) > 0,
    text: (c) => [
      `入社の日から ${trialMonths(c.a)} か月を、お試しの期間とする。この期間も、働いた年数に数える。`,
      'お試しの期間に、仕事を続けてもらうことが難しいと分かったときは、会社は、そのわけを話したうえで、本採用をしないことがある。',
      '入社から 14 日を過ぎた人の本採用をしないときも、解雇のときと同じに、前もって知らせるか、手当を払う。',
    ],
    promise: (c) => [`入社から ${trialMonths(c.a)} か月は、お試しの期間です`],
  },
  {
    id: 'wr-hours', version: 1, doc: 'main', heading: '働く時刻と休憩', question: 'hours', obligation: true, group: 'time', covers: ['hours', 'break'], sources: ['labour'], law: '労働基準法 第32条・第34条',
    when: (c) => pick(c, 'hours', 'fixed'),
    text: (c) => {
      const s = scheduleOf(c.a)!.spans[0]!;
      return [
        `働く時刻は、${timeText(s.start)}から ${timeText(s.end)}までとする。1 日に働く時間は、${minutesText(workMinutes(s))}とする。`,
        s.breakMinutes ? `このうち ${s.breakMinutes} 分を休憩とし、仕事の途中に取る。休憩の時間は、自由に使ってよい。` : '働く時間が 6 時間までのため、休憩は設けない。',
        `労働条件通知書で別の時刻を決めた人は、その時刻による。その人の休憩は、1 日に働く時間が 6 時間を超えるときは 45 分、8 時間を超えるときは 1 時間より短くしない。`,
        `残業を除いて、1 週間に働く時間は ${weekLimit(c)} 時間までとする。`,
      ];
    },
    promise: (c) => {
      const s = scheduleOf(c.a)!.spans[0]!;
      return [`働く時刻は ${timeText(s.start)}から ${timeText(s.end)}まで（休憩 ${s.breakMinutes} 分）で、1 日 ${minutesText(workMinutes(s))}です`, ...(weekLimit(c) === 44 ? ['1 週間に 44 時間まで働いてもらうことがあります'] : [])];
    },
  },
  {
    id: 'wr-shift', version: 1, doc: 'main', heading: '働く時刻と休憩', question: 'hours', obligation: true, group: 'time', covers: ['hours', 'break', 'rotation'], sources: ['labour', 'labourOrder'], law: '労働基準法 第32条・第34条',
    when: (c) => pick(c, 'hours', 'shift'),
    text: (c) => [
      '働く時刻と休憩は、次の組のどれかとする。',
      ...list(scheduleOf(c.a)!.spans.map((s) => `${s.name}: ${timeText(s.start)}から ${timeText(s.end)}まで。${s.breakMinutes ? `休憩 ${s.breakMinutes} 分` : '休憩なし'}。働く時間は ${minutesText(workMinutes(s))}`)),
      'だれが、どの日に、どの組で働くかは、シフト表で決める。会社は、シフト表の始まりの日より前に知らせる。知らせた後に変えるときは、本人と話し合って決める。',
      '休憩は仕事の途中に取り、自由に使ってよい。',
      '労働条件通知書で別の時刻を決めた人は、その時刻による。その人の休憩は、1 日に働く時間が 6 時間を超えるときは 45 分、8 時間を超えるときは 1 時間より短くしない。',
      ...(usesVariable(c.a, c.facts) ? [] : [`残業を除いて、1 週間に働く時間は ${weekLimit(c)} 時間までとする。シフト表も、この時間に収める。`]),
    ],
    promise: (c) => [
      `働く時刻は、${scheduleOf(c.a)!.spans.map((s) => `${s.name}（${timeText(s.start)}から ${timeText(s.end)}まで、休憩 ${s.breakMinutes} 分）`).join('・')}のどれかです`,
      'だれがどの組で働くかは、シフト表で前もって知らせます。知らせた後の変更は、本人と話し合って決めます',
      ...(weekLimit(c) === 44 && !usesVariable(c.a, c.facts) ? ['1 週間に 44 時間まで働いてもらうことがあります'] : []),
    ],
  },
  {
    id: 'wr-variable', version: 1, doc: 'main', heading: '1 か月単位の変形労働時間制', question: 'hours', obligation: true, group: 'time', sources: ['labour', 'labourOrder'], law: '労働基準法 第32条の2・第60条、労働基準法施行規則 第12条の2',
    when: (c) => usesVariable(c.a, c.facts),
    text: (c) => {
      const next = n(c, 'payday', 'closing') >= 31 ? '毎月 1 日' : n(c, 'payday', 'closing') < 28 ? `毎月 ${n(c, 'payday', 'closing') + 1} 日` : '給料の締め日の次の日';
      return [
        `シフトで働く従業員の働く時間は、1 か月単位の変形労働時間制による。${next}から始まる 1 か月を平均して、1 週間に ${weekLimit(c)} 時間を超えないように、シフト表を作る。`,
        '会社は、その 1 か月が始まる前に、働く日と、日ごとの時刻をシフト表で決めて、知らせる。',
        `この範囲では、1 日に 8 時間、1 週間に ${weekLimit(c)} 時間を超えて働く日や週があってよい。`,
        '満 18 歳に満たない人と、妊娠中か、子を産んで 1 年に満たない人で求めた人には、1 日に 8 時間、1 週間に 40 時間を超えて働かせない。',
      ];
    },
    promise: (c) => [`シフトで働く人は、1 か月を平均して 1 週間に ${weekLimit(c)} 時間までの範囲で、1 日に 8 時間を超えて働く日があります`],
  },
  {
    id: 'wr-holidays', version: 1, doc: 'main', heading: '休みの日', question: 'holidays', obligation: true, group: 'leave', covers: ['holiday'], sources: ['labour'], law: '労働基準法 第35条',
    when: (c) => pick(c, 'holidays', ...DAY_IDS, 'roster'),
    text: (c) => ['休みの日は、次のとおりとする。', ...list(holidayItems(c)), `このうち、${legalHolidayOf(c)}を、法律で決められた毎週 1 日の休みの日とする。`, '労働条件通知書で別の休みの日を決めた人は、その日による。その人にも、毎週 1 日は休みの日を設ける。'],
    promise: (c) => [`休みの日は、${holidayItems(c).join('・')}です`],
    lawPromise: () => ['毎週 1 日は、必ず休みの日にします'],
  },
  {
    id: 'wr-overtime', version: 1, doc: 'main', heading: '残業と、休みの日の仕事', question: 'overtime', obligation: true, group: 'time', sources: ['labour'], law: '労働基準法 第33条・第36条・第60条・第61条・第66条',
    when: (c) => pick(c, 'overtime', 'yes') || omakase(c, 'overtime'),
    text: () => [
      '会社は、仕事の都合で要るときは、従業員の代表と協定（36 協定）を結び、労働基準監督署に届け出たうえで、その協定の範囲で、残業や、休みの日の仕事をしてもらうことがある。',
      '満 18 歳に満たない人には、残業、休みの日の仕事、夜 10 時から朝 5 時までの仕事をさせない。',
      '妊娠中の人と、子を産んで 1 年に満たない人が求めたときは、残業、休みの日の仕事、夜 10 時から朝 5 時までの仕事をさせない。',
    ],
    promise: () => ['協定の範囲で、残業や、休みの日の仕事をしてもらうことがあります'],
    lawPromise: () => ['残業と休みの日の仕事は、従業員の代表との協定を届け出たときだけです'],
  },
  {
    id: 'wr-no-overtime', version: 1, doc: 'main', heading: '残業と、休みの日の仕事', question: 'overtime', obligation: true, group: 'time', sources: ['labour'], law: '労働基準法 第33条・第61条・第66条',
    when: (c) => pick(c, 'overtime', 'no'),
    text: () => [
      '残業と、休みの日の仕事は、しない。地震や火事などの災害で、どうしても要るときは、法律の決まりによる。',
      '満 18 歳に満たない人と、妊娠中か、子を産んで 1 年に満たない人で求めた人には、夜 10 時から朝 5 時までの仕事をさせない。',
    ],
    promise: () => ['残業と、休みの日の仕事はありません'],
  },
  {
    id: 'wr-annual', version: 1, doc: 'main', heading: '有給休暇', question: 'halfDay', obligation: true, group: 'leave', covers: ['leave'], sources: ['labour', 'labourOrder'], law: '労働基準法 第39条・第115条・第136条、労働基準法施行規則 第24条の3・第25条',
    text: (c) => [
      '入社の日から 6 か月続けて働き、働く日の 8 割以上に出た従業員に、10 日の有給休暇を付ける。その後は、1 年ごとに、その 1 年の働く日の 8 割以上に出た人に、次の日数を付ける。',
      ...list(['入社から 1 年 6 か月で 11 日', '2 年 6 か月で 12 日', '3 年 6 か月で 14 日', '4 年 6 か月で 16 日', '5 年 6 か月で 18 日', '6 年 6 か月と、その後の 1 年ごとに 20 日']),
      '1 週間に働く時間が 30 時間に満たず、働く日が 1 週間に 4 日まで（週で決めていない人は、1 年に 216 日まで）の人の日数は、労働基準法施行規則 第24条の3 の表による。',
      `有給休暇は、従業員が選んだ日に取る。その日に取ると仕事が回らなくなるときは、会社は、ほかの日にしてもらうことがある。${pick(c, 'halfDay', 'yes') ? '半日でも取れる。' : '1 日ごとに取る。'}`,
      '1 回に 10 日以上付いた人には、付いた日から 1 年のうちに、5 日は必ず取ってもらう。自分で取った日が 5 日に足りないときは、会社が、本人の希望を聞いて、足りない分の日を決める。',
      '使わなかった分は、付いた日から 2 年まで使える。',
      '有給休暇の日には、いつもの日に、いつもの時間を働いたときと同じ給料を払う。有給休暇を取ったことを理由に、不利な扱いをしない。',
    ],
    promise: (c) => (pick(c, 'halfDay', 'yes') ? ['有給休暇は、半日でも取れます'] : pick(c, 'halfDay', 'no') ? ['有給休暇は、1 日ごとに取ります'] : []),
    lawPromise: () => ['有給休暇は、入社から 6 か月で 10 日、その後は 1 年ごとに、法律のとおりの日数を付けます（働く日が少ない人は、日数に合わせて少なくなります）', '1 年に 10 日以上付いた人には、5 日は必ず取ってもらいます'],
  },
  {
    id: 'wr-legal-leave', version: 1, doc: 'main', heading: '法律で決まっている休み', question: '', obligation: true, covers: ['leave'], sources: ['labour', 'equal'], law: '労働基準法 第7条・第65条・第66条・第67条・第68条、男女雇用機会均等法 第9条・第17条・第18条',
    text: () => [
      '次の休みや時間は、求めた人が取れる。',
      ...list([
        '子を産む前の休み。産む予定の日の前の 6 週間（双子以上は 14 週間）', '子を産んだ後の休み。8 週間。求めなくても休みとする。6 週間を過ぎて本人が求め、医師が差し支えないと認めた仕事には就ける',
        '1 歳に満たない子を育てる女性の、子を育てるための時間。1 日に 2 回、30 分ずつ', '生理の日に働くことがとてもつらいときの休み', '妊娠中の人と、子を産んで 1 年に満たない人が、健康診査と保健指導を受ける時間',
        '選挙で投票する、裁判員になるなど、公の務めのための時間',
      ]),
      '妊娠中の人が求めたときは、軽い仕事に変える。健康診査や保健指導で指導を受けた人には、働く時間を変える、仕事を軽くするなど、その指導を守れるようにする。',
      'この条の休みと時間の分の給料は、払わない。休みを取ったことを理由に、不利な扱いをしない。',
    ],
    lawPromise: () => ['子を産む前と後の休み、子を育てる時間、生理の日の休み、健康診査の時間、公の務めの時間は、求めれば取れます（給料は出ません）'],
  },
  {
    id: 'wr-care-ref', version: 1, doc: 'main', heading: '育児と介護の休み', question: '', obligation: true, covers: ['leave'], sources: ['childcare'], law: '育児・介護休業法 第5条・第11条・第16条の2・第16条の5',
    text: () => ['育児休業、介護休業、子の看護等休暇、介護休暇と、子育てや介護をする人の働き方は、別に定める「育児と介護の決まり」による。「育児と介護の決まり」も、この規則の一部とする。'],
    lawPromise: () => ['育児休業、介護休業、子の看護等休暇、介護休暇は、「育児と介護の決まり」のとおりに取れます'],
  },
  {
    id: 'wr-special-leave', version: 1, doc: 'main', heading: '会社が決めた休み', question: 'specialLeave', obligation: true, group: 'leave', covers: ['leave'], sources: ['own'], law: '労働基準法 第89条',
    when: (c) => normal(c) && pick(c, 'specialLeave', 'wedding', 'funeral', 'birth', 'other'),
    text: (c) => ['次のときは、休みを取れる。', ...list(leaveItems(c)), `この休みの日の給料は、${pick(c, 'specialLeave', 'paid') ? '払う' : '払わない'}。`, '取りたいときは、前もって会社に届け出る。前もって言えないときは、後ですぐに届け出る。'],
    promise: (c) => leaveItems(c).map((x) => `${x}の休みを取れます（給料は${pick(c, 'specialLeave', 'paid') ? '払います' : '出ません'}）`),
  },
  {
    id: 'wr-sick-leave', version: 1, doc: 'main', heading: '病気やけがで長く休むとき', question: 'sickLeave', obligation: true, group: 'leave', sources: ['labour'], law: '労働基準法 第19条・第89条',
    when: hasSickLeave,
    text: (c) => [
      `仕事が元でない病気やけがで、医師が長く休むことが要ると認めたときは、休み始めた日から ${n(c, 'sickLeave', 'months')} か月まで、籍を残したまま休める（休職）。`,
      '休職のあいだの給料は、払わない。',
      '働けるようになったら、元の仕事に戻る。元の仕事が難しいときは、ほかの仕事ができないかを、本人と話し合う。',
      '期間が終わっても働けないときは、期間の終わりの日に退職とする。会社は、その日を前もって本人に知らせる。',
      '仕事が元の病気やけがで休むときは、この条によらず、法律の決まりによる。',
    ],
    promise: (c) => [`病気やけがで長く休むときは、${n(c, 'sickLeave', 'months')} か月まで籍を残します（給料は出ません）。戻れないときは退職になります`],
  },
  {
    id: 'wr-wage', version: 1, doc: 'main', heading: '給料の決め方と計算', question: '', obligation: true, group: 'money', covers: ['wage'], sources: ['labour'], law: '労働基準法 第24条・第26条・第89条',
    text: (c) => [
      `給料は、基本給と${allowanceItems(c).length ? '、この規則に書いた手当、割増の給料' : '割増の給料'}とする。`,
      '基本給は、月、日、時間のどれで決めるかも含めて、仕事の中身、経験、働きぶりをみて、1 人ずつ労働条件通知書で決める。その地域の最低賃金を下回らない。',
      ...(c.facts.hr?.settings && !c.facts.hr.settings.payroll.deductAbsence ? [] : ['休んだ、遅れた、早く帰ったなどで働かなかった時間の分は、払わない。給料を払うと決めた休みは除く。']),
      '給料からは、所得税、住民税、社会保険料、雇用保険料など、法律で決められたものだけを差し引く。ほかのものを差し引くのは、従業員の代表と協定を結んだときだけとする。',
      '会社の都合で休んでもらったときは、平均賃金の 6 割の手当を払う。',
    ],
    promise: () => ['基本給の額は、1 人ずつの労働条件通知書で決めます'],
    lawPromise: () => ['給料は最低賃金を下回りません。税金や保険料のほかは、協定なしに差し引きません', '会社の都合で休んでもらったときは、平均賃金の 6 割を払います'],
  },
  {
    id: 'wr-allowances', version: 1, doc: 'main', heading: '手当', question: 'allowances', obligation: true, group: 'money', covers: ['wage'], sources: ['labour', 'contract'], law: '労働基準法 第89条、パートタイム・有期雇用労働法 第8条',
    when: (c) => allowanceItems(c).length > 0,
    text: (c) => ['次の手当を払う。額と、もらえる条件は、労働条件通知書で決める。', ...list(allowanceItems(c).map((x) => `${x.name}。対象は、${x.who || 'すべての従業員'}`))],
    promise: (c) => [`${allowanceItems(c).map((x) => (x.who ? `${x.name}（${x.who}）` : x.name)).join('・')}を払います。額ともらえる条件は、労働条件通知書で決めます`],
  },
  {
    id: 'wr-premium', version: 1, doc: 'main', heading: '割増の給料', question: '', obligation: true, group: 'money', covers: ['wage'], sources: ['labour', 'labourOrder'], law: '労働基準法 第37条、労働基準法施行規則 第19条・第21条',
    text: (c) => {
      const r = rates(c);
      return [
        '次の時間には、1 時間あたりの給料に、次の割合を足して払う。',
        ...list([
          `1 日に 8 時間か、1 週間に ${weekLimit(c)} 時間を超えて働いた時間は、${r.overtime}%。1 か月に 60 時間を超えた分は、${r.over60}%`, `法律で決められた毎週 1 日の休みの日に働いた時間は、${r.holiday}%`,
          `夜 10 時から朝 5 時までに働いた時間は、${r.night}%。ほかの割合にも、さらに足す`,
        ]),
        ...(usesVariable(c.a, c.facts) ? ['1 か月単位の変形労働時間制で働く人の残業の時間は、シフト表で決めた時間と、法律の決まりで数える。'] : []),
        '1 時間あたりの給料は、月で決めた給料なら、1 年を平均した 1 か月の働く時間で割った額とする。通勤手当や家族手当など、法律で除くと決められた手当は、入れずに計算する。',
      ];
    },
    promise: (c) => (above(c) ? [rateText(c)] : []),
    lawPromise: (c) => (above(c) ? [] : [rateText(c)]),
  },
  {
    id: 'wr-payday', version: 1, doc: 'main', heading: '給料の締め日と支払日', question: 'payday', obligation: true, group: 'money', covers: ['payday', 'wage'], sources: ['labour', 'labourOrder'], law: '労働基準法 第23条・第24条、労働基準法施行規則 第7条の2',
    when: (c) => pick(c, 'payday', 'next', 'same'),
    text: (c) => [
      `給料は、毎月${dayText(n(c, 'payday', 'closing')) === '末日' ? '末日' : ` ${n(c, 'payday', 'closing')} 日`}に締め、${pick(c, 'payday', 'next') ? '次の月' : 'その月'}の ${dayText(n(c, 'payday', 'pay'))}に払う。払う日が銀行の休みの日に当たるときは、その前の日に払う。`,
      '給料は、全額を、本人に直接、お金で払う。本人が同意したときは、本人の口座に振り込む。',
      '辞めた人の給料は、本人が求めたら、7 日のうちに払う。',
    ],
    promise: (c) => [`給料は、毎月${dayText(n(c, 'payday', 'closing'))}に締め、${pick(c, 'payday', 'next') ? '次の月' : 'その月'}の ${dayText(n(c, 'payday', 'pay'))}に払います（銀行の休みの日なら、その前の日）`],
    lawPromise: () => ['給料は、全額を、毎月決まった日に払います'],
  },
  {
    id: 'wr-raise', version: 1, doc: 'main', heading: '給料の見直し', question: 'raise', obligation: true, group: 'money', covers: ['raise'], sources: ['labour'], law: '労働基準法 第89条',
    when: (c) => settled(c, 'raise'),
    text: (c) => (pick(c, 'raise', 'yearly') ? [`給料は、毎年 ${n(c, 'raise', 'month')} 月に見直す。上げるかと、上げる額は、会社の業績と、本人の働きぶりをみて決める。`]
      : pick(c, 'raise', 'no') ? ['給料を上げる見直し（昇給）は、しない。'] : ['給料を見直す時期は、決めない。会社の業績と、本人の働きぶりをみて、上げることがある。']),
    promise: (c) => [pick(c, 'raise', 'yearly') ? `給料は、毎年 ${n(c, 'raise', 'month')} 月に見直します（上がらないこともあります）` : pick(c, 'raise', 'no') ? '昇給はありません' : '給料の見直しの時期は決まっていません。会社の業績と働きぶりをみて、上げることがあります'],
  },
  {
    id: 'wr-bonus', version: 1, doc: 'main', heading: '賞与', question: 'bonus', obligation: true, group: 'money', sources: ['own'], law: '労働基準法 第89条',
    when: (c) => settled(c, 'bonus'),
    text: (c) => {
      const who = t(c, 'bonus', 'who') || 'すべての従業員';
      return pick(c, 'bonus', 'yes') ? [`賞与は、${who}に、${t(c, 'bonus', 'when')}に払う。額は、会社の業績と、本人の働きぶりをみて、そのつど決める。会社の業績がとても悪いときは、払わないことがある。`]
        : pick(c, 'bonus', 'sometimes') ? [`賞与は、会社の業績をみて、${who}に払うことがある。払うかと、額と、払う日は、そのつど決める。`] : ['賞与は、無い。'];
    },
    promise: (c) => {
      const who = t(c, 'bonus', 'who') ? `${t(c, 'bonus', 'who')}に、` : '';
      return [pick(c, 'bonus', 'yes') ? `賞与を、${who}${t(c, 'bonus', 'when')}に払います（額はそのつど決め、業績がとても悪いときは払わないことがあります）` : pick(c, 'bonus', 'sometimes') ? `賞与を、${who}業績をみて払うことがあります` : '賞与はありません'];
    },
  },
  {
    id: 'wr-severance', version: 1, doc: 'main', heading: '退職金', question: 'severance', obligation: true, group: 'money', sources: ['own'], law: '労働基準法 第89条',
    when: (c) => settled(c, 'severance'),
    text: (c) => {
      const who = t(c, 'severance', 'who') || 'すべての従業員';
      return pick(c, 'severance', 'chutaikyo') ? [`退職金は、${who}に、中小企業退職金共済（中退共）の制度で払う。会社が毎月の掛金を払い、辞めたときに、中退共から本人に直接払われる。額と条件は、中退共の決まりによる。`]
        : pick(c, 'severance', 'other') ? [`退職金は、${who}に、別に定める退職金の決まりによって払う。その決まりも、この規則の一部とする。`] : ['退職金は、無い。'];
    },
    promise: (c) => {
      const who = t(c, 'severance', 'who') ? `（${t(c, 'severance', 'who')}）` : '';
      return [pick(c, 'severance', 'chutaikyo') ? `退職金は、中小企業退職金共済（中退共）の制度で払います${who}` : pick(c, 'severance', 'other') ? `退職金は、別に定める退職金の決まりのとおりに払います${who}` : '退職金はありません'];
    },
  },
  {
    id: 'wr-leave', version: 1, doc: 'main', heading: '辞めるとき', question: 'notice', obligation: true, group: 'leaving', covers: ['leaving'], sources: ['labour'], law: '民法 第627条・第628条、労働基準法 第22条・第23条',
    when: (c) => settled(c, 'notice'),
    text: (c) => [
      '次のときに、退職とする。',
      ...list([
        '本人が辞めると申し出て、辞める日になったとき', '雇う期間を決めた人の、期間が終わったとき', ...(retirementAge(c.a) ? ['定年になったとき'] : []), ...(hasSickLeave(c) ? ['休職の期間が終わっても働けないとき'] : []), '本人が亡くなったとき',
      ]),
      `辞めたいときは、辞める日の ${noticeText(c)}までに、会社に申し出る。雇う期間を決めた人が、期間の途中で辞めるときは、法律の決まりによる。`,
      '辞める人は、仕事を引き継ぎ、会社から借りている物を返す。会社は、本人が求めたら、働いた期間や仕事の中身などを書いた証明書を渡す。',
    ],
    promise: (c) => [`辞めるときは、${noticeText(c)}までに申し出てもらいます`],
  },
  {
    id: 'wr-retirement', version: 1, doc: 'main', heading: '定年', question: 'retirement', obligation: true, group: 'leaving', covers: ['leaving'], sources: ['aged'], law: '高年齢者雇用安定法 第8条・第9条',
    when: (c) => settled(c, 'retirement'),
    text: (c) => {
      const age = retirementAge(c.a);
      if (!age) return ['定年は、無い。'];
      return [
        `定年は ${age} 歳とし、${age} 歳になった月の終わりの日に退職とする。雇う期間を決めた人には、当てはめない。`,
        ...(age < 65 ? ['定年の後も働きたい人は、だれでも、65 歳になるまで続けて雇う。働く日と時間、給料は、そのときに話し合い、労働条件通知書で決める。'] : []),
      ];
    },
    promise: (c) => {
      const age = retirementAge(c.a);
      return [!age ? '定年はありません' : age < 65 ? `定年は ${age} 歳です。希望する人は、65 歳まで続けて働けます` : `定年は ${age} 歳です`];
    },
  },
  {
    id: 'wr-dismissal', version: 1, doc: 'main', heading: '解雇', question: '', obligation: true, group: 'leaving', covers: ['dismissal', 'leaving'], sources: ['labour', 'contract', 'equal'], law: '労働基準法 第19条・第20条・第22条、労働契約法 第16条・第17条、男女雇用機会均等法 第9条、育児・介護休業法 第10条',
    text: (c) => [
      '会社は、次のときに、従業員を解雇することがある。',
      ...list([
        '病気やけがなどで働くことができず、ほかの仕事に替えても難しいとき', '仕事の出来や勤めぶりがとても悪く、教えたり注意したりしても直らないとき', '会社の仕事が減り、ほかの手を尽くしても、人を減らすほかないとき',
        ...(disciplined(c) ? ['決まりを破り、懲戒による解雇に当たるとき'] : []), 'ほかに、これらと同じくらいの、やむを得ないわけがあるとき',
      ]),
      'このどれかに当たっても、だれが見てももっともなわけが無ければ、解雇しない。',
      '解雇するときは、30 日前までに本人に知らせるか、30 日に足りない日数の分の平均賃金を払う。法律で、前もって知らせなくてよいと決められているときは除く。',
      '仕事が元の病気やけがで休んでいるあいだと、その後の 30 日、子を産む前と後の休みのあいだと、その後の 30 日は、解雇しない。結婚、妊娠、出産や、この規則と「育児と介護の決まり」の休みを取ったことを理由に、解雇しない。',
      '会社は、本人が求めたら、解雇のわけを書いた証明書を渡す。',
    ],
    lawPromise: () => ['解雇は、だれが見てももっともなわけがあるときだけです。30 日前に知らせるか、足りない日数の分の平均賃金を払います', '結婚・妊娠・出産や、育児と介護の休みを理由に、辞めさせません'],
  },
  {
    id: 'wr-conduct', version: 1, doc: 'main', heading: '守ること', question: 'conduct', obligation: true, group: 'discipline', sources: ['own'], law: '労働基準法 第89条',
    when: (c) => normal(c) && CONDUCT.some((x) => conductIds(c).includes(x.id)),
    text: (c) => ['従業員は、次のことを守る。', ...list(CONDUCT.filter((x) => conductIds(c).includes(x.id)).map((x) => x.text))],
    promise: (c) => [`従業員に守ってもらうこと: ${CONDUCT.filter((x) => conductIds(c).includes(x.id)).map((x) => x.short).join('・')}`],
  },
  {
    id: 'wr-harassment', version: 1, doc: 'main', heading: 'ハラスメントの禁止', question: '', obligation: true, sources: ['power', 'sexual', 'maternity', 'care'], law: '労働施策総合推進法 第31条、男女雇用機会均等法 第11条・第15条、育児・介護休業法 第25条',
    text: (c) => (c.facts.harassmentPolicy
      ? ['ハラスメントをしてはならない。してはいけないことと、相談の窓口は、「ハラスメントの防止に関する方針」による。']
      : ['仕事での立場を使った嫌がらせ、性的な嫌がらせ、妊娠、出産、育児や介護の休みについての嫌がらせなど、ハラスメントをしてはならない。', '会社は、相談の窓口を決めて知らせ、相談した人に不利な扱いをしない。']),
    lawPromise: () => ['ハラスメントを禁じ、相談した人に不利な扱いをしません'],
  },
  {
    id: 'wr-discipline', version: 1, doc: 'main', heading: '決まりを破ったときの処分', question: 'discipline', obligation: true, group: 'discipline', sources: ['labour', 'contract'], law: '労働基準法 第89条・第91条、労働契約法 第15条',
    when: disciplined,
    text: () => [
      '会社は、従業員が次のことをしたときは、その重さに応じて、処分をすることがある。',
      ...list([
        'わけなく、休みや遅れを繰り返したとき', 'わけなく、この規則や、仕事の指示に従わないとき', '会社やほかの人の、お金や物を盗んだとき、わざと壊したとき', 'ハラスメントをしたとき', '仕事で知った秘密をもらしたとき',
        '仕事に就く大切な条件になる経歴や資格を偽ったとき', '法律に触れることなどをして、会社の信用をひどく傷つけたとき', 'ほかに、これらと同じくらいの、良くないことをしたとき',
      ]),
      '処分は、次の 4 つとする。',
      ...list([
        '注意。書面で注意し、直すことを求める', '減給。給料を減らす。1 回の額は平均賃金の 1 日分の半分まで、合わせて、1 か月の給料の 10 分の 1 までとする', '出勤の停止。7 日まで働くことを止め、そのあいだの給料を払わない',
        '懲戒による解雇。前もって知らせることと手当は、「解雇」の条による',
      ]),
      '処分の前に、必ず本人の話を聞く。したことに見合わない重い処分はしない。1 つのことで 2 度は処分しない。この決まりを使い始める前のことは、処分しない。',
    ],
    promise: () => ['決まりを破ったときの処分は、注意・減給（1 回は平均賃金の半日分、合わせて 1 か月の給料の 1 割まで）・出勤の停止（7 日まで、給料は出ません）・懲戒による解雇の 4 つです', '処分の前に、必ず本人の話を聞きます'],
  },
  {
    id: 'wr-safety', version: 1, doc: 'main', heading: '安全と健康', question: '', obligation: true, sources: ['safety', 'contract'], law: '労働契約法 第5条、労働安全衛生法 第66条、労働基準法 第75条',
    when: normal,
    text: () => [
      '会社は、従業員が、安全に、健康に働けるようにする。従業員も、安全のための決まりと指示を守る。',
      '会社は、法律の対象になる従業員に、雇うときと、その後は 1 年に 1 回、会社の費用で健康診断を受けさせる。従業員は、これを受ける。',
      '仕事中や、通勤の途中にけがをしたときや、仕事が元で病気になったときは、すぐに会社に伝える。労災保険の給付を受けられる。',
    ],
    lawPromise: () => ['法律の対象になる人は、1 年に 1 回、会社の費用で健康診断を受けられます', '仕事中や通勤の途中のけがには、労災保険の給付があります'],
  },
  {
    id: 'wr-change', version: 1, doc: 'main', heading: '知らせることと、変えるとき', question: '', obligation: true, sources: ['labour', 'contract'], law: '労働基準法 第90条・第106条、労働契約法 第9条・第10条',
    text: (c) => [
      '会社は、この規則を、従業員がいつでも見られるようにする。',
      `会社は、この規則を変えるときは、${(c.facts.headcount ?? 0) >= 10 ? '従業員の代表の意見を聴き、' : ''}変えた中身を従業員に知らせる。従業員に不利になる変え方は、法律の決まりを守って行う。`,
    ],
    lawPromise: () => ['この規則は、いつでも見られます。変えるときは、変えた中身を知らせます'],
  },
];

/** 国のモデル就業規則（令和 7 年 12 月版）にあって、部品にしなかったことと、そのわけ（第63.18.11節）。 */
export const WORK_RULES_LEFT_OUT: { what: string; why: string }[] = [
  { what: '採用の手続きで出す書類の細かな決まり・人事異動・出向', why: '小さな会社では、1 人ずつの労働条件通知書で決めれば足りる。要る会社は、足す文に書ける' },
  { what: '1 年単位の変形労働時間制・フレックスタイム制・裁量労働・固定の残業代', why: '従業員の代表との協定が別に要るか、書き方 1 つで無効になりやすい（Q-651）。国の作成の道具を案内する' },
  { what: '休みの日の振り替えと、代わりの休み', why: '質問していないので、会社の権利だけを増やさない。要る会社は、足す文に書ける' },
  { what: '有給休暇の時間単位の取得と、計画的に取らせること', why: '従業員の代表との協定が別に要る' },
  { what: '期間を決めた契約から、期間を決めない契約への切り替え（無期転換）', why: '労働契約法 第18条がそのまま働き、書かなくても権利は変わらない。「知っておくこと」で知らせる' },
  { what: '退職金の計算の決まり', why: '長く重い支払いの約束になるため作らない（Q-653）' },
  { what: '職業訓練・表彰・公益通報者の保護・裁判員のほかの細かな特別の休み', why: '決めている会社だけが書けばよい（労働基準法 第89条第7号・第9号など）。要る会社は、足す文に書ける。公益通報者の保護は、法律がそのまま働く' },
  { what: '辞めた後の競業の禁止', why: '書き方と当てはめ方で無効になりやすい（Q-651）' },
];
