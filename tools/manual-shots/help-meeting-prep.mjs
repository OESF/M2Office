/**
 * @file ヘルプの記事「会議の準備の使い方」（docs/help/start-meeting-prep.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社の会議・メール・資料だけを渡して撮る。API・データベース・AI には届かない。使い方は help-mail.mjs と同じ。
 */

import { MEETING_PREP as DEF } from '../../packages/core/src/agents/basic.ts';
import { finishedRun, json, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const TITLE = '新しいお店の看板の打ち合わせ';
const MEMO = `## 会議
- **題名**: ${TITLE}
- **日時**: 12 月 22 日（火）14:00〜15:00
- **場所**: 会議室 A
- **参加者**: 田中 一郎、鈴木 美咲、山本 直子様（見本工房）

## 前回の決定事項と宿題
12 月 15 日の議事録から
- **決まったこと**: 看板は、店の名前だけの木の看板にする
- **宿題**: 看板のデザインの 2 案目をもらう（鈴木、12 月 18 日まで）
- **宿題**: 入口の幅を測る（田中、12 月 21 日まで）

## 関係するメールの要点
- 12/18 山本 直子様: [看板の 2 案目をお送りします](https://mail.google.com/mail/u/0/#all/1)。文字を大きくした案。返事は打ち合わせの席でよい
- 12/16 山本 直子様: [木の見本について](https://mail.google.com/mail/u/0/#all/2)。当日、木の見本を 3 種類持ってくる

## 関係する資料
- [新しいお店の平面図](https://drive.google.com/file/d/mihon/view)。入口は道の側に 1 か所

## プロジェクトの進み具合
- 進んだ割合は 42%、期日は 4/1、終わる見込みは 3/30。次の節目は「看板の取り付け」（2/26）
- 決めておくこと: 「電気の工事」の担当が決まっていません

[プロジェクトを開く](/projects/p1)

## 確かめておくこと・持っていくもの
- 入口の幅を測ったメモを持っていく
- 2 案のどちらにするかを、この席で決める`;
const DONE = finishedRun(DEF.id, { meeting: '明日の看板の打ち合わせ' }, MEMO, { steps: DEF.steps.map((s) => [s.id, s.label]) });

// ---- 撮る ------------------------------------------------------------------------------------------

const answer = ({ path, method }) => json({ error: `見本の答えがありません: ${method} ${path}` }, 404);
const FILE = '/src/components.tsx';
const H = '.reply h2, .reply h3, .reply h4';

await takeHelpShots(answer, [
  ['prep-form', mount('会議の準備', FILE, 'AgentForm', '', { agent: { id: DEF.id, name: DEF.name, inputs: DEF.inputs }, fill: { meeting: '明日の看板の打ち合わせ' } }), [marks([['1', '#meeting'], ['2', '.btn', '実行']])]],
  ['prep-result', mount('会議の準備', FILE, 'RunView', '', { detail: DONE, viewerId: 'u-tanaka' }), [marks([
    ['1', H, '会議'], ['2', H, '前回の決定事項'], ['3', H, '関係するメール'], ['4', H, '関係する資料'], ['5', H, 'プロジェクトの進み具合'], ['6', H, '確かめておくこと'],
  ])]],
]);
