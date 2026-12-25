/**
 * @file ヘルプの記事「議事録の作成・共有の使い方」（docs/help/start-minutes.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社の会議だけを渡して撮る。API・データベース・AI には届かない。使い方は help-mail.mjs と同じ。
 */

import { AG02_MINUTES as DEF } from '../../packages/core/src/agents/index.ts';
import { ago, approvalOf, finishedRun, json, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const TITLE = '新しいお店の定例';
const MINUTES = `# 新しいお店の定例（12 月 21 日）

参加者: 田中 一郎、鈴木 美咲、高橋 健

## 決定事項
- 看板は、店の名前だけの木の看板にする
- 開店の日は 4 月 1 日のまま動かさない

## 担当と期限
| やること | 担当 | 期限 |
|---|---|---|
| 看板のデザインの 2 案目をもらう | 鈴木 美咲 | 12 月 24 日 |
| 工事を始める日を決める | 田中 一郎 | 12 月 25 日 |

## 保留
- チラシを配る範囲（枚数の見積もりを見てから決める）`;
const DOC = 'https://docs.google.com/document/d/mihon';
const minutes = { id: 'art-1', runId: 'r1', kind: 'document', title: `${TITLE} 議事録`, body: MINUTES, createdAt: ago(3) };
const ANSWER = `議事録を作り、チャットのスペース「新店舗の準備」で共有しました。

- **ToDo**: 決定事項から 2 件を登録しました
- **文書**: [${TITLE} 議事録（Google ドキュメント）](${DOC})。会社の全員が閲覧できます
- **社内の知識**: 登録しました。秘書や社内ナレッジ Q&A が、この議事録から答えます`;
const DONE = finishedRun('minutes', { title: TITLE }, ANSWER, { steps: DEF.steps.map((s) => [s.id, s.label]), gates: ['gate-content', 'gate-share'], artifacts: [minutes] });

const POST = `【議事録】${TITLE}（12 月 21 日）\n決定: 木の看板にする／開店の日は 4 月 1 日のまま\n宿題: 看板の 2 案目（鈴木、12/24）、工事を始める日（田中、12/25）`;
const SHARE = approvalOf({
  def: DEF, gate: 'gate-share', artifacts: [{ ...minutes, body: MINUTES.split('\n\n## 担当と期限')[0] }],
  calls: [
    { name: 'drive.share_company', args: { fileId: 'f1' }, shown: `${TITLE} 議事録` },
    { name: 'chat.post', args: { space: 'spaces/1', text: POST }, shown: '見本工房との打ち合わせ' },
    { name: 'knowledge.register', args: { artifactId: 'art-1' } },
  ],
  done: [{ name: 'docs.create', args: {}, result: { created: true, file: { name: `${TITLE} 議事録`, url: DOC } } }],
});

// ---- 撮る ------------------------------------------------------------------------------------------

const answer = ({ path, method }) => json({ error: `見本の答えがありません: ${method} ${path}` }, 404);
const FILE = '/src/components.tsx';

await takeHelpShots(answer, [
  ['minutes-form', mount('議事録の作成・共有', FILE, 'AgentForm', '', { agent: { id: DEF.id, name: DEF.name, inputs: DEF.inputs }, fill: { title: TITLE, space: '新店舗の準備' } }),
    ["document.querySelector('textarea').style.minHeight = '64px';", marks([['1', '#title'], ['2', '.file-drop'], ['3', '#transcript'], ['4', '#space']])]],
  ['minutes-result', mount('議事録の作成・共有', FILE, 'RunView', '', { detail: DONE, viewerId: 'u-tanaka' }), [marks([['1', '.card .reply'], ['2', '.reply h2, .reply h3, .reply h4', '決定事項'], ['3', '.md-table, .reply table'], ['4', '.reply h2, .reply h3, .reply h4', '保留']])]],
  ['minutes-approval', mount('承認トレイ', FILE, 'ApprovalRow', '', { approval: SHARE, busy: false, defaultOpen: true }), [marks([['1', '.reply h2, .reply h3', '判断するもの'], ['2', '.reply h2, .reply h3', '承認すると'], ['3', '.btn', '承認する']])]],
]);
