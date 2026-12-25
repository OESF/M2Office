/**
 * @file ヘルプの記事「録音のまとめの使い方」「録音から議事録やメモを作る」（docs/help/start-recording-notes.md・start-recordings.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社の録音だけを渡して撮る。API・データベース・AI には届かない。使い方は help-mail.mjs と同じ。
 *
 * @remarks 録音の画面は、マイクも画面の共有も使わない。画面の中で作った音を、マイクの音の代わりに渡す
 */

import { RECORDING_NOTES as DEF } from '../../packages/core/src/agents/basic.ts';
import { ago, finishedRun, json, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const ANSWER = `「新しいお店の棚の並べ方」を作りました。

いちばん大事なことは、入口の近くに、子どもがさわれる見本のおもちゃを置くことです。

要確認の箇所が 1 つあります: 奥の棚の幅`;
const BODY = `# 新しいお店の棚の並べ方

- 入口の近くには、子どもがさわれる見本のおもちゃを置く
- 文具は、レジの横の低い棚にまとめる
- 棚の高さは、見本家具の寸法を見てから決める

## 考えたこと

- 大人の目の高さに合わせると、子どもの手が届かない
- レジの横なら、待っているあいだに文具を見てもらえる

## やること

- 見本家具に、奥の棚の幅を聞く（要確認: 奥の棚の幅）`;
/** 録音から作った文書 1 件。 */
const deck = (id, title, { sharing = 'private', days = 0 } = {}) => ({
  id, kind: 'doc', title, design: null, sharing, url: 'https://docs.google.com/mihon', pptxUrl: null, downloads: ['docx', 'pdf'], mine: true, recording: true,
  createdAt: ago(days * 1440), updatedAt: ago(days * 1440),
});
const DECKS = [deck('r1', '新しいお店の棚の並べ方'), deck('r2', '見本工房との打ち合わせ（看板の大きさ）', { sharing: 'company', days: 6 })];
const DONE = finishedRun(DEF.id, {}, ANSWER, {
  steps: DEF.steps.map((s) => [s.id, s.label]), artifacts: [{ id: 'art-1', runId: 'r1', kind: 'document', title: DECKS[0].title, body: BODY, slideDeckId: 'r1', createdAt: ago(1) }],
});
/** 録り始めたばかりの録音。 */
const REC = { id: 'rec-1', seconds: 0, nextSeq: 0, startedAt: ago(0) };

/** 画面からの要求への答え。 */
function answer({ path, method }) {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (p === '/slide-decks') return json({ mine: DECKS, shared: [], mineTotal: DECKS.length, sharedTotal: 0 });
  if (p === '/slide-decks/r1') return json(DECKS[0]);
  if (p === '/files/recordings/current') return json({ recording: null });
  if (p === '/files/recordings/meeting') return json({ meeting: { title: '見本工房との打ち合わせ', start: ago(5), end: ago(-55), attendees: [] } });
  if (p === '/files/recordings') return json({ recording: REC, resumed: false });
  if (p.startsWith('/files/recordings/rec-1/parts/')) return json({ recording: REC });
  return json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る ------------------------------------------------------------------------------------------

const FILE = '/src/components.tsx';
/** 録音の画面は、ページの上に重ねて出る。番号の位置がずれないように、重ねずに置く（題名は隠れるので出さない）。 */
const FLAT = "document.querySelector('[data-shot] > h1').remove(); Object.assign(document.querySelector('.tour-backdrop').style, { position: 'static', borderRadius: '8px', padding: '32px 40px' });";
/** マイクの音の代わりに、画面の中で作った音を渡す。 */
const SOUND = `navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(); await c.resume(); const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0.25; const d = c.createMediaStreamDestination(); o.connect(g).connect(d); o.start(); return d.stream; };`;
const recorder = mount('録音のまとめ', '/src/Recorder.tsx', 'RecorderDialog', '', {}, ['onDone', 'onClose']);

const SHOTS = [
  ['recording-notes-form', mount(DEF.name, FILE, 'AgentForm', '', { agent: { id: DEF.id, name: DEF.name, inputs: DEF.inputs }, fill: { request: '箇条書きで短く' } }),
    ["document.querySelector('textarea').style.minHeight = '64px';", marks([['1', '.file-drop'], ['2', '#style'], ['3', '#title'], ['4', '#request']])]],
  ['recording-notes-result', mount(DEF.name, FILE, 'RunView', '', { detail: DONE, viewerId: 'u-tanaka' }, ['onOpenRun']),
    [marks([['1', '.slide-deck-actions .row-actions'], ['2', '.slide-deck-revise textarea'], ['3', '.slide-deck-revise .btn'], ['4', '.reply h1, .reply h2, .reply h3, .reply h4', '新しいお店の棚の並べ方']])]],
  ['recording-notes-list', mount(DEF.name, '/src/slide-decks.tsx', 'SlideDeckList', '', { kind: 'doc', recordings: true }, ['onOpenRun']),
    [marks([['1', '.slide-deck-row a.btn'], ['2', '.slide-deck-row .btn', '作り直す', 'top'], ['3', '.slide-deck-sharing', '', 'top'], ['4', '.slide-deck-row .btn', '削除', 'top']])]],
  ['recorder-choose', recorder, [FLAT, marks([['1', '.recorder .btn', '会議の音も', 'bottom'], ['2', '.recorder .btn', 'マイクだけ', 'bottom']])]],
  ['recorder-recording', `${SOUND}${recorder}`, [FLAT, "click('マイクだけ'); await new Promise((r) => setTimeout(r, 4000));",
    marks([['1', '.recorder-head'], ['2', '.recorder-level', '', 'top'], ['3', '.recorder .btn', '止める', 'bottom'], ['4', '.recorder .btn', 'キャンセル', 'bottom']])]],
];
// 名前を書けば、その図だけを撮る（例: node --import tsx tools/manual-shots/help-recordings.mjs recorder-choose）
const only = process.argv.slice(2);
await takeHelpShots(answer, only.length ? SHOTS.filter(([name]) => only.includes(name)) : SHOTS);
