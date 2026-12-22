/**
 * @file 情報の扱いと AI の使い方に添える「知っておいてほしいこと」（仕様書 第63.19.5節）。画面ではたたんで見せる。
 */

import { picked, type RuleAnswers, type RuleFacts } from '../answers.js';
import { contactOf } from './parts.js';
import { outsiders } from './questions.js';

/** その会社に関わることだけを、大事な順に並べる。`before` は、直しているときの、いまの答え。 */
export function informationNotes(a: RuleAnswers, f: RuleFacts, before: RuleAnswers | null): string[] {
  const shows = outsiders(a) && a['purpose']?.state === 'answered';
  const added = before?.['purpose']?.state === 'answered' && a['purpose']?.picks.some((p) => !before['purpose']!.picks.includes(p) || (p === 'other' && before['purpose']!.texts['other'] !== a['purpose']!.texts['other']));
  const missing = [...(!f.profile?.address ? ['会社の住所（管理者ページの会社の情報）'] : []), ...(f.profile?.corporation !== false && !a['officer']?.texts['representative'] ? ['代表者の名前'] : []), ...(!contactOf({ a, facts: f }) ? ['問い合わせ先'] : [])];
  return [
    '個人データの扱い方を決めておくことは、会社の大きさに関わらず、個人情報保護法で求められています。書面にすることまでは求められていませんが、書いておくと、教えることと、漏れたときに早く動くことに役立ちます',
    ...(shows ? ['「個人情報の取扱いについて」は、会社のサイトや店に載せてください。載せるのは会社で、M2Office は自動で載せません。書いてある守り方のとおりになっているかを、載せる前に確かめてください'] : []),
    ...(shows && missing.length ? [`「個人情報の取扱いについて」に、${missing.join('と')}がありません。無くても、聞かれたらすぐに答えれば法律に合いますが、書いておくほうが手間が減ります`] : []),
    ...(added ? ['足した使い道は、前に集めた情報には、そのまま使えないことがあります。前の使い道とかけ離れているときは、本人の同意が要ります。そうでないときも、変えたことを知らせるか公表してください'] : []),
    ...(f.aiMode !== 'local-only' ? ['M2Office の AI が、入れたものを学習に使わないかは、あなたの会社が結んでいる AI の会社との契約で決まります。管理者ページの「接続」で使っている AI の会社の規約で確かめてください'] : []),
    ...(picked(a, 'who', 'health') ? ['病院や医院、薬局、介護の仕事には、分野ごとのガイダンスもあります。個人情報保護委員会のサイトで確かめてください'] : []),
    'マイナンバーは、別の法律で、もっと厳しい決まりがあります。この決まりには入れていません',
    '個人情報保護法は 2026 年 7 月に改正され、新しい決まりが 2028 年 7 月 16 日までに始まります。始まる前に部品を直し、この画面で知らせます',
  ];
}
