/**
 * @file 就業規則で聞くこと（仕様書 第63.18.2節、Q-649）。5 つのまとまりに分け、短い形は 14、ふつうの形は 18 まで。
 *
 * 給料の割増率と有給休暇の日数は聞かない（法律の数を条文に入れるため）。人事・給与の設定にある答えは、まとまりの頭で 1 度に確かめる（hr.ts）。
 */

import type { CompanyRuleField } from '@m2office/shared';
import { answered, isSettled, type QuestionDef, type RuleAnswers, type RuleFacts } from '../answers.js';
import { scheduleOf } from './legal.js';

/** 短い形では聞かない問い（第63.18.2節の表）。 */
export const NORMAL_ONLY = ['specialLeave', 'sickLeave', 'conduct', 'discipline'];

/** 曜日の選択肢の ID（0=日曜〜6=土曜の順）。 */
export const DAY_IDS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const WEEK = '日月火水木金土';

const T1 = '働く時間と休み';
const T2 = 'お金';
const T3 = '入社と退職';
const T4 = '守ってほしいこと';
const T5 = '子育てと介護';
const normal = (_a: RuleAnswers, f: RuleFacts) => f.form === 'normal';
const who = (id: string): CompanyRuleField => ({ id, label: 'だれに（空なら、全員）', type: 'text', optional: true, placeholder: '例: 正社員と契約社員' });
const days = (id: string, label = '何日'): CompanyRuleField => ({ id, label, type: 'number', unit: '日', min: 1, max: 60 });

/** 手当の選択肢と、条文での呼び方。 */
export const ALLOWANCES: { id: string; name: string; who: string }[] = [
  { id: 'commute', name: '通勤手当', who: 'commuteWho' }, { id: 'position', name: '役職手当', who: 'positionWho' }, { id: 'family', name: '家族手当', who: 'familyWho' },
  { id: 'license', name: '資格手当', who: 'licenseWho' }, { id: 'housing', name: '住宅手当', who: 'housingWho' }, { id: 'other', name: '', who: 'otherWho' },
];

/** 3 歳から小学校に入る前の子がいる人への、働き方の選択肢（育児・介護休業法 第23条の3）。 */
export const CHILDCARE_WAYS: { id: string; label: string }[] = [
  { id: 'shift', label: '始まりと終わりの時刻を、早めるか遅らせる' }, { id: 'telework', label: '家で働く（月に 10 日まで）' }, { id: 'short', label: '1 日 6 時間の短い勤務' },
  { id: 'leave', label: '子育てのための休み（年に 10 日まで）' }, { id: 'facility', label: '預ける所を用意するか、ベビーシッターの代金を助ける' },
];
/** 「おまかせ」で選ぶ 2 つ（費用のかからないもの）。 */
export const CHILDCARE_DEFAULT = ['shift', 'short'];

/** 就業規則の問い（聞く順）。 */
export const WORK_RULES_DEFS: QuestionDef[] = [
  {
    id: 'kinds', block: T1, topic: '働く人の種類', text: 'どんな雇い方の人がいますか。これから雇う人も選んでください。', multiple: true,
    choices: [{ id: 'regular', label: '正社員' }, { id: 'contract', label: '契約社員（期間を決めて雇う人）' }, { id: 'part', label: 'パートやアルバイト' }],
  },
  {
    id: 'hours', block: T1, topic: '働く時刻と休憩', text: '働く時刻は、何時から何時までですか。休憩は何分ですか。', required: true, own: true,
    choices: [{ id: 'fixed', label: '決まった時刻で働く', fields: ['start', 'end', 'break'] }, { id: 'shift', label: 'シフトや曜日で、時刻が違う', fields: ['shifts'] }],
    defs: [
      { id: 'start', label: '始まり', type: 'time' }, { id: 'end', label: '終わり', type: 'time' }, { id: 'break', label: '休憩', type: 'number', unit: '分', min: 0, max: 300 },
      { id: 'shifts', label: '組ごとの時刻（1 行に 1 組）', type: 'shifts', placeholder: '早番 7:00〜16:00 休憩 60 分\n遅番 13:00〜22:00 休憩 60 分' },
    ],
    hint: '1 人ずつ時刻が違うパートの人の分は、労働条件通知書で決めます。',
  },
  {
    id: 'holidays', block: T1, topic: '休みの日', text: '決まった休みの日は、いつですか。', multiple: true, required: true, own: true,
    choices: [
      ...[...DAY_IDS.slice(1), 'sun' as const].map((id) => ({ id, label: `${WEEK[DAY_IDS.indexOf(id)]}曜日` })),
      { id: 'national', label: '祝日' }, { id: 'yearEnd', label: '年末年始', fields: ['yearEnd'] }, { id: 'summer', label: '夏の休み', fields: ['summer'] },
      { id: 'roster', label: '曜日は決めず、シフトで休む', fields: ['perWeek'] },
      {
        id: 'special44', label: '1 週間に 44 時間まで働いてもらう（10 人未満の商店・医院・飲食店などだけ）',
        when: (a, f) => (f.headcount ?? 0) < 10 && (scheduleOf(a)?.max ?? 0) * 6 > 40 * 60 && (f.hr?.settings?.shift.variable !== true),
      },
    ],
    defs: [
      { id: 'yearEnd', label: 'いつからいつまで', type: 'text', placeholder: '例: 12 月 29 日から 1 月 3 日' }, { id: 'summer', label: 'いつ、何日', type: 'text', placeholder: '例: 8 月に 3 日' },
      { id: 'perWeek', label: '1 週間に', type: 'number', unit: '日', min: 1, max: 6 },
    ],
  },
  {
    id: 'overtime', block: T1, topic: '残業と、休みの日の仕事', text: '残業や、休みの日の仕事はありますか。', required: true,
    choices: [{ id: 'yes', label: 'ある' }, { id: 'no', label: '無い' }],
    hint: '割増の率は、法律の数を入れます。あるときは、働く人の代表との協定（36 協定）と、労働基準監督署への届出が要ります。',
  },
  {
    id: 'halfDay', block: T1, topic: '半日の有給休暇', text: '有給休暇を、半日でも取れるようにしますか。',
    choices: [{ id: 'yes', label: '取れるようにする' }, { id: 'no', label: '1 日ごとにする' }], hint: '有給休暇の日数は、法律のとおりに入れます。',
  },
  {
    id: 'specialLeave', block: T1, topic: '法律に無い休み', text: '結婚やお葬式などの休みは、ありますか。', multiple: true, when: normal,
    choices: [
      { id: 'wedding', label: '本人の結婚', fields: ['weddingDays'] }, { id: 'funeral', label: '親・配偶者・子が亡くなったとき', fields: ['funeralDays'] },
      { id: 'birth', label: '配偶者の出産', fields: ['birthDays'] }, { id: 'other', label: 'ほかの休み', fields: ['otherName', 'otherDays'] },
      { id: 'paid', label: 'この休みの日にも、給料を払う' }, { id: 'none', label: '無い' },
    ],
    defs: [
      days('weddingDays'), days('funeralDays'), days('birthDays'), { id: 'otherName', label: 'どんなとき', type: 'text', placeholder: '例: 兄弟姉妹が亡くなったとき' }, days('otherDays'),
    ],
  },
  {
    id: 'payday', block: T2, topic: '給料の締め日と支払日', text: '給料は、いつ締めて、いつ払いますか。', required: true, own: true,
    choices: [{ id: 'next', label: '締めた次の月に払う', fields: ['closing', 'pay'] }, { id: 'same', label: '締めた月に払う', fields: ['closing', 'pay'] }],
    defs: [{ id: 'closing', label: '締め日（月末なら 31）', type: 'day' }, { id: 'pay', label: '支払日（月末なら 31）', type: 'day' }],
  },
  {
    id: 'allowances', block: T2, topic: '手当', text: '手当はありますか。だれに出しますか。', multiple: true, required: true,
    choices: [...ALLOWANCES.map((x) => ({ id: x.id, label: x.name || 'ほかの手当', fields: x.id === 'other' ? ['otherName', 'otherWho'] : [x.who] })), { id: 'none', label: '無い' }],
    defs: [...ALLOWANCES.map((x) => who(x.who)), { id: 'otherName', label: '手当の名前', type: 'text', placeholder: '例: 皆勤手当' }],
    hint: '額は、1 人ずつの労働条件通知書で決めます。正社員だけに出すように違いを付けるときは、そのわけを説明できることが要ります。',
  },
  {
    id: 'raise', block: T2, topic: '給料の見直し', text: '給料の見直しは、いつしますか。', required: true,
    choices: [{ id: 'yearly', label: '毎年、決まった月にする', fields: ['month'] }, { id: 'sometimes', label: '決まった時期は無い' }, { id: 'no', label: '見直しはしない' }],
    defs: [{ id: 'month', label: '何月', type: 'number', unit: '月', min: 1, max: 12 }], hint: (_a, f) => now(f, 'raise'),
  },
  {
    id: 'bonus', block: T2, topic: '賞与', text: '賞与は出しますか。だれに出しますか。',
    choices: [{ id: 'yes', label: '毎年、決まった時期に出す', fields: ['when', 'who'] }, { id: 'sometimes', label: '会社の業績をみて、出すことがある', fields: ['who'] }, { id: 'no', label: '出さない' }],
    defs: [{ id: 'when', label: 'いつ', type: 'text', placeholder: '例: 7 月と 12 月' }, who('who')], hint: (_a, f) => now(f, 'bonus'),
  },
  {
    id: 'severance', block: T2, topic: '退職金', text: '退職金はありますか。',
    choices: [{ id: 'no', label: '無い' }, { id: 'chutaikyo', label: '中小企業退職金共済（中退共）に入っている', fields: ['who'] }, { id: 'other', label: '別の決まりがある', fields: ['who'] }],
    defs: [who('who')], hint: (_a, f) => now(f, 'severance'),
  },
  {
    id: 'trial', block: T3, topic: 'お試しの期間', text: '入社してすぐの、お試しの期間はありますか。',
    choices: [{ id: 'none', label: '無い' }, { id: 'm3', label: '3 か月' }, { id: 'm6', label: '6 か月' }],
  },
  {
    id: 'notice', block: T3, topic: '辞めるときの申し出', text: '辞めるときは、いつまでに言ってほしいですか。', required: true,
    choices: [{ id: 'w2', label: '2 週間前まで' }, { id: 'm1', label: '1 か月前まで' }, { id: 'days', label: 'ほかの日数', fields: ['days'] }],
    defs: [{ id: 'days', label: '何日前まで', type: 'number', unit: '日前', min: 1, max: 365 }], hint: (_a, f) => now(f, 'retirement'),
  },
  {
    id: 'retirement', block: T3, topic: '定年', text: '定年はありますか。', required: true,
    choices: [{ id: 'none', label: '無い' }, { id: 'r65', label: '65 歳' }, { id: 'r60', label: '60 歳（希望する人は、65 歳まで働ける）' }, { id: 'age', label: 'ほかの年齢', fields: ['age'] }],
    defs: [{ id: 'age', label: '何歳', type: 'number', unit: '歳', min: 40, max: 90 }],
  },
  {
    id: 'sickLeave', block: T3, topic: '病気で長く休むとき', text: '病気やけがで長く休むとき、籍を残す期間はありますか。', when: normal,
    choices: [{ id: 'yes', label: 'ある', fields: ['months'] }, { id: 'none', label: '決めていない・無い' }],
    defs: [{ id: 'months', label: '何か月まで', type: 'number', unit: 'か月', min: 1, max: 36 }], hint: '仕事が元の病気やけがは、これと別に、法律で守られます。',
  },
  {
    id: 'conduct', block: T4, topic: '守ってほしいこと', text: '特に守ってほしいことは、どれですか。', multiple: true, when: normal,
    choices: [
      { id: 'contact', label: '休むときと遅れるときの連絡' }, { id: 'secret', label: '仕事で知った秘密' }, { id: 'side', label: '副業の届け出' }, { id: 'dress', label: '身だしなみ' }, { id: 'sns', label: 'SNS に書いてはいけないこと' }, { id: 'none', label: '特に無い' },
    ],
  },
  {
    id: 'discipline', block: T4, topic: '決まりを破ったときの処分', text: '決まりを破ったときの処分を、書いておきますか。', when: normal,
    choices: [{ id: 'yes', label: '書いておく（注意・減給・出勤の停止・懲戒による解雇）' }, { id: 'no', label: '書かない' }], hint: '書いておかないと、処分はできません。書いても、軽いことで重い処分をすると、認められないことがあります。',
  },
  {
    id: 'childcare', block: T5, topic: '小さな子がいる人の働き方', text: '3 歳から小学校に入る前の子がいる人に、どの働き方を用意しますか。2 つ以上選んでください。', multiple: true, required: true, choices: CHILDCARE_WAYS,
    hint: '法律で、2 つ以上を用意することが決められています。「おまかせ」では、費用のかからない 2 つ（時刻を早めるか遅らせる・1 日 6 時間の短い勤務）にします。',
  },
];

/** 労働条件通知書のいまの文を、問いの手がかりに添える。 */
function now(f: RuleFacts, key: 'raise' | 'bonus' | 'severance' | 'retirement'): string {
  const text = f.hr?.settings?.notice[key]?.replace(/\s+/g, ' ').trim();
  return text ? `いまの労働条件通知書では「${text.slice(0, 120)}」としています。` : '';
}

/** 選んだ働き方（おまかせなら、費用のかからない 2 つ）。 */
export const childcareWays = (a: RuleAnswers): string[] => (!isSettled(a, 'childcare') ? [] : a['childcare']!.state === 'omakase' ? CHILDCARE_DEFAULT : a['childcare']!.picks);

/** 「決まった曜日の休み」の答えを、曜日の番号から作る。 */
export const holidayAnswer = (off: number[], national: boolean) => answered([...off.map((d) => DAY_IDS[d]!), ...(national ? ['national'] : [])]);
