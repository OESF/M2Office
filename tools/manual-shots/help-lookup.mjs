/**
 * @file ヘルプの記事「調べものの頼み方」（docs/help/start-lookup.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の予定・メール・時刻だけを渡して撮る。API・データベース・AI には届かない。使い方は help-mail.mjs と同じ。
 */

import { SECRETARY_LOOKUP as DEF } from '../../packages/core/src/agents/index.ts';
import { finishedRun, json, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const TRIP = '1 月 13 日に、名古屋駅の近くで 13 時から 15 時まで打ち合わせ。東京から日帰りで、新幹線の時刻も含めた行程を教えて';
const PLAN = `1 月 13 日（水）の日帰りの行程です。その日の 10:00 の「部内の定例」と重なるため、出席の変更が要ります。

| 時刻 | 移動・用件 | 所要時間 |
|---|---|---|
| 9:20 | 会社を出発 → 東京駅 | 25 分 |
| 10:00 → 11:40 | 東京駅 → 名古屋駅（新幹線） | 1 時間 40 分 |
| 13:00 〜 15:00 | 打ち合わせ（名古屋駅の近く） | 2 時間 |
| 15:40 → 17:20 | 名古屋駅 → 東京駅（新幹線） | 1 時間 40 分 |

時刻は目安です。切符を買う前に、予約のサイトで確かめてください。カレンダーに入れますか。

**出典**
- [見本鉄道 時刻表](https://timetable.example/)
- [見本の駅の案内](https://station.example/)`;
const FOUND = `見本工房とのメールが 3 件見つかりました。

- 12/21 山本 直子様: [木のトレーの注文について](https://mail.google.com/mail/u/0/#all/1)
- 12/17 山本 直子様: [お見積もりのお願い](https://mail.google.com/mail/u/0/#all/2)
- 12/7 山本 直子様: [先日の打ち合わせのお礼](https://mail.google.com/mail/u/0/#all/3)

**決めた条件**（12 月 17 日までのやり取りの要約から）
- 数は 40 枚、予算は 6 万円まで
- 届ける日は 1 月 15 日まで

くわしくは、[やり取りの要約](/library/f1)で読めます。`;
const STEPS = { steps: DEF.steps.map((s) => [s.id, s.label]) };

// ---- 撮る ------------------------------------------------------------------------------------------

const answer = ({ path, method }) => json({ error: `見本の答えがありません: ${method} ${path}` }, 404);
const FILE = '/src/components.tsx';
const run = (request, text) => mount('秘書の調べもの', FILE, 'RunView', '', { detail: finishedRun(DEF.id, { request }, text, STEPS), viewerId: 'u-tanaka' });

await takeHelpShots(answer, [
  ['lookup-form', mount('秘書の調べもの', FILE, 'AgentForm', '', { agent: { id: DEF.id, name: DEF.name, inputs: DEF.inputs }, fill: { request: TRIP } }), [marks([['1', '#request'], ['2', '.file-drop'], ['3', '.btn', '実行']])]],
  ['lookup-trip', run(TRIP, PLAN), [marks([['1', '.reply p'], ['2', '.reply table'], ['3', '.reply p', '時刻は目安'], ['4', '.reply p', '出典']])]],
  ['lookup-mail', run('見本工房のメールを探して。決めた条件も知りたい', FOUND), [marks([['1', '.reply ul'], ['2', '.reply p', '決めた条件'], ['3', '.reply p', 'くわしくは']])]],
]);
