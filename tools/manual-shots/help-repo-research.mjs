/**
 * @file ヘルプの記事「リポジトリ調査（DeepWiki）の使い方」（docs/help/start-repo-research.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、見本の答えだけを渡して撮る。API・データベース・AI・DeepWiki には届かない。使い方は help-mail.mjs と同じ。
 */

import { join } from 'node:path';
import { BUILTIN_TOOLS, ToolRegistry, loadExtension } from '../../packages/core/src/index.ts';
import { ago, finishedRun, json, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const DEF = loadExtension(join(import.meta.dirname, '../../extensions/deepwiki-research'), registry).pkg.agents[0];
const NAME = 'リポジトリ調査（DeepWiki）';

// ---- 見本の答え ------------------------------------------------------------------------------------

const REPO = 'modelcontextprotocol/typescript-sdk';
const ASK = '何をするソフトウェアで、どんな会社が使うものですか';
const input = { リポジトリ: REPO, 知りたいこと: ASK };
const BODY = `## 何をするものか
AI と社内のシステムをつなぐための、共通のつなぎ方（MCP）を使う部品です。自社のシステムを AI から使えるようにするプログラムを、TypeScript で作るときに使います。

## 主な部品
| 部品 | 役割 |
|---|---|
| サーバーの部品 | 自社のシステムの機能を、AI から使えるようにする |
| クライアントの部品 | AI の側から、つないだ機能を呼び出す |

## どんな会社が使うか
- 自社のシステムやサービスを、AI から使えるようにしたい会社
- プログラムを書ける人がいるか、開発を頼める先があることが前提です`;
const ANSWER = `\`${REPO}\` は、**AI と社内のシステムをつなぐプログラムを作るための部品**です。自社のシステムを AI から使えるようにしたい会社が使います。

そのまま使える製品ではなく、プログラムを書く人のためのものです。くわしい中身は資料にまとめました。`;
const doc = { id: 'art-1', runId: 'r1', kind: 'research', title: `リポジトリ調査: ${REPO}`, body: BODY, createdAt: ago(1) };
const DONE = finishedRun(DEF.id, input, ANSWER, { steps: DEF.steps.map((s) => [s.id, s.label ?? '作業']), artifacts: [doc] });

// ---- 撮る ------------------------------------------------------------------------------------------

const answer = ({ path, method }) => json({ error: `見本の答えがありません: ${method} ${path}` }, 404);
const FILE = '/src/components.tsx';

await takeHelpShots(answer, [
  ['repo-form', mount(NAME, FILE, 'AgentForm', '', { agent: { id: DEF.id, name: NAME, inputs: DEF.inputs }, fill: input }), [marks([['1', '.field'], ['2', '.field', '知りたいこと'], ['3', '.btn', '実行']])]],
  ['repo-result', mount(NAME, FILE, 'RunView', '', { detail: DONE, viewerId: 'u-tanaka' }), [marks([['1', '.card .reply'], ['2', '.artifact-tools button'], ['3', '.reply h2, .reply h3, .reply h4', '主な部品']])]],
]);
