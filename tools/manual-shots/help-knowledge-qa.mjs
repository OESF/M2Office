/**
 * @file ヘルプの記事「社内ナレッジ Q&A の使い方」（docs/help/start-knowledge-qa.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社の規程と質問だけを渡して撮る。API・データベース・AI には届かない。使い方は help-mail.mjs と同じ。
 */

import { ago, json, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const ME = 'u-tanaka';
const DAY = 24 * 60;
const TRAVEL = `交通費の精算は「経費精算規程」と「出張旅費規程」で決まっています。

### 使える交通手段
- **電車・バス**: ふつうの運賃を支給します（経費精算規程 › 第3章 › 第8条（交通費））
- **タクシー**: 電車やバスを使いにくいときに、前もって所属長の承認を得れば使えます（経費精算規程 › 第3章 › 第8条（交通費））

### 精算の期限
- 支払いから 10 日以内です（経費精算規程 › 第2章 › 第6条）
- 出張のときは、戻ってから 7 日以内です（出張旅費規程 › 第2章 › 第5条）`;
const NONE = '副業について書かれた決まりは、登録されている社内の知識からは見つかりませんでした。\n\n会社の決まりが無いのか、まだ登録されていないのかは分かりません。管理者か、人事の担当にお尋ねください。';
const ASKED = [
  ['r1', '交通費の精算のルールは', 2, TRAVEL], ['r2', '副業はできますか', 2 * DAY + 95, NONE],
  ['r3', '夏季休暇は何日ありますか', 6 * DAY + 40, ''], ['r4', '来客用の駐車場の使い方は', 13 * DAY + 180, ''],
];
const runOf = ([id, , min]) => ({ id, jobId: `j-${id}`, status: 'completed', startedAt: ago(min), endedAt: ago(min), failureReason: null });

/** 画面からの要求への答え。 */
function answer({ path, method }) {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (p === '/jobs') return json({ items: ASKED.map((a) => ({ run: runOf(a), job: { agentId: 'knowledge-qa', input: { question: a[1] }, createdAt: ago(a[2]) } })), total: ASKED.length });
  const a = ASKED.find((x) => p === `/runs/${x[0]}`);
  if (a) {
    return json({
      run: runOf(a), job: { agentId: 'knowledge-qa', input: { question: a[1] }, requestedBy: ME }, artifacts: [],
      steps: [{ id: `s-${a[0]}`, runId: a[0], stepId: 'answer', seq: 1, kind: 'agent', status: 'succeeded', input: null, output: { text: a[3] }, startedAt: ago(a[2]), endedAt: ago(a[2]), label: '回答' }],
    });
  }
  return json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る ------------------------------------------------------------------------------------------

const screen = mount('社内ナレッジ Q&A', '/src/knowledge-qa.tsx', 'KnowledgeQa', '', { agentId: 'knowledge-qa', viewerId: ME, placeholder: '例: 夏季休暇は何日ありますか' });

await takeHelpShots(answer, [
  ['qa-answer', screen, ["click('交通費の精算')", marks([['1', '.ask-box'], ['2', '.qa-answer'], ['3', '.qa-answer li', '支払いから', 'right'], ['4', '.qa-question', '副業は']])]],
  ['qa-not-found', screen, ["click('副業は')", "for (const x of [...document.querySelectorAll('.qa-item:not(.is-open)')]) x.remove();"]],
]);
