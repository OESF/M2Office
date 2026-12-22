/**
 * @file 就業規則に添える用紙と案内（仕様書 第63.18.6節、Q-655）。意見書の用紙・届け出るものの一覧・知っておいてほしいこと。
 *
 * 届の用紙は埋めない（社会保険労務士法 第2条の「申請書等」の作成に近づかないため）。意見書の中身は従業員の代表が書くので、欄だけを出す。
 */

import type { CompanyRuleDoc } from '@m2office/shared';
import { picked, workMinutes, type RuleAnswers, type RuleFacts } from '../answers.js';
import { scheduleOf, uses44, usesVariable, weeklyOff } from './legal.js';

/** 国の様式と、作成と届出の道具（2026-12-23 に開けることを確かめた）。 */
export const FORM_LINKS = {
  filingForms: { label: '国の様式を開く（就業規則届・意見書）', url: 'https://www.mhlw.go.jp/bunya/roudoukijun/roudoujouken01/index.html' },
  eGov: { label: '電子申請を開く（e-Gov）', url: 'https://shinsei.e-gov.go.jp/' },
  agreement36: { label: '国の無料の作成の道具を開く', url: 'https://www.startup-roudou.mhlw.go.jp/support_1.html' },
  termsNotice: { label: '労働条件通知書の国の様式を開く', url: 'https://www.mhlw.go.jp/bunya/roudoukijun/roudoujouken01/index.html' },
} as const;

/** 従業員の代表の選び方（労働基準法施行規則 第6条の2）。 */
export const REPRESENTATIVE = '従業員の代表は、管理職でない人の中から、投票や挙手で、従業員が選びます（パートやアルバイトも選ぶのに加わります）。会社が指名した人は、代表になれません';

/** 届け出が要る会社か（働く人が 10 人以上）。 */
export const needsFiling = (f: RuleFacts): boolean => (f.headcount ?? 0) >= 10;

const line = '＿'.repeat(34);

/** 意見書の用紙。書くのは従業員の代表で、M2Office は欄だけを出す。 */
export const opinionDoc = (title: string, company: string): CompanyRuleDoc => ({
  kind: 'opinion', title,
  body: [
    `${company || '（会社の名前）'}　代表者 様`, '日付　　　　　年　　　月　　　日',
    '「就業規則」と「育児と介護の決まり」の案について、次のとおり意見を述べます。', '## 意見', ...Array.from({ length: 10 }, () => line), '## 従業員の代表', `氏名　${'＿'.repeat(20)}`, `代表を選んだやり方（投票、挙手など）　${'＿'.repeat(14)}`,
    '## 書き方', '意見は、従業員の代表が、自分で書きます。反対の意見でも、「意見はありません」でもかまいません。会社が代わりに書くことはできません。',
  ].join('\n'),
});

/** 届け出るものの一覧。 */
export const filingDoc = (title: string, revising: boolean): CompanyRuleDoc => ({
  kind: 'filing', title,
  body: [
    '## 出すもの', `（1）就業規則${revising ? '変更' : ''}届（国の様式を使う。会社の名前、住所、働く人の数などを、会社で書く）`, '（2）就業規則と「育児と介護の決まり」', '（3）従業員の代表の意見書（代表の名前があるもの）',
    '## 出す先', '働く場所を受け持つ労働基準監督署。窓口、郵送、電子申請（e-Gov）のどれでも出せる。窓口と郵送では、同じものを 2 部出すと、1 部に受け付けの印を押して返してもらえる。',
    '## 気をつけること', '働く場所が 2 つ以上ある会社は、10 人以上が働く場所ごとに、その場所を受け持つ労働基準監督署に出す。', '決めたら、遅れずに出す。変えたときも、同じように意見を聴いて出す。',
  ].join('\n'),
});

/** 知っておいてほしいこと（たたんで見せる）。その会社に関わることだけを、大事な順に並べる。 */
export function workRulesNotes(a: RuleAnswers, f: RuleFacts): string[] {
  const s = scheduleOf(a);
  const who = ['allowances', 'bonus', 'severance'].some((q) => a[q]?.state === 'answered' && Object.entries(a[q]!.texts).some(([k, v]) => /who$/i.test(k) && v));
  const notice = picked(a, 'notice', 'm1') || (picked(a, 'notice', 'days') && (a['notice']!.numbers['days'] ?? 0) > 14);
  const limit = uses44(a, f) ? 44 : 40;
  return [
    needsFiling(f)
      ? '代表の意見は、同意ではありません。反対の意見でも、届け出れば使えます。ただ、反対が多いときは、中身を見直すほうが、後でもめません'
      : '10 人未満の会社に、就業規則を作る義務はありません。作って知らせると、10 人以上の会社と同じように、守る約束になります。3 歳から小学校に入る前の子がいる人の働き方だけは、10 人未満の会社も、決める前に従業員の代表の意見を聴くことが、法律で決められています',
    REPRESENTATIVE,
    ...(picked(a, 'overtime', 'no') ? [] : ['残業や、休みの日の仕事をしてもらうには、この規則のほかに、従業員の代表との協定（36 協定）を結び、先に労働基準監督署に届け出ることが要ります']),
    ...(s && s.shift && !usesVariable(a, f) && Math.max(...s.spans.map(workMinutes)) * (7 - weeklyOff(a)) > limit * 60 ? [`組の選び方によっては、1 週間に ${limit} 時間を超えます。シフト表は、${limit} 時間に収まるように組んでください`] : []),
    ...(notice ? ['期間を決めずに雇った人は、法律では 2 週間前の申し出で辞められます。「1 か月前」と書いても、2 週間で辞められるとみられることがあります'] : []),
    ...(who ? ['手当や賞与、退職金を一部の人だけに出すときは、仕事の中身の違いなど、そのわけを説明できることが要ります（パートタイム・有期雇用労働法 第8条）'] : []),
    '解雇の理由に当たっても、だれが見てももっともなわけが無ければ、解雇は認められません（労働契約法 第16条）',
    ...(picked(a, 'discipline', 'yes') ? ['処分も、したことに見合わない重いものは、認められません（労働契約法 第15条）。迷うときは、決める前に無料の公的な相談先に聞いてください'] : []),
    ...(picked(a, 'severance', 'other') ? ['退職金の決まりも、就業規則の一部です。まだ書いたものが無ければ、だれに・どう計算して・いつ払うかを書いて、登録してください'] : []),
    ...(picked(a, 'kinds', 'contract', 'part') ? ['期間を決めて雇う契約が、更新で合わせて 5 年を超えた人は、求めれば、期間を決めない契約に変わります（労働契約法 第18条）'] : []),
    '休憩は、みんなで同じ時間に取るのが決まりです。交代で取るには、従業員の代表との協定が要ります。店、病院や医院、飲食店、旅館、運送、銀行などは、協定が無くても交代で取れます',
    ...(needsFiling(f) ? ['働く場所が 2 つ以上あるときは、10 人以上が働く場所ごとに届け出ます。中身は、会社で 1 つでかまいません'] : []),
    '1 年単位の変形労働時間制とフレックスタイム制は、従業員の代表との協定が別に要るため、ここでは作れません。国の無料の作成の道具を使ってください',
    '育児休業や介護休業のあいだは、雇用保険から給付を受けられることがあります。病気で長く休むときは、健康保険から傷病手当金を受けられることがあります',
  ];
}
