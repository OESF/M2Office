/**
 * @file ヘルプの記事「文書の作成」「表の作成」「スライドの作成」の使い方（docs/help/start-documents.md・start-sheets.md・start-slides.md）に載せる、画面の見本を撮る。
 *
 * 3 つの業務は、結果の画面（開く・取り出す・共有・作り直す）と一覧の部品が同じなので、1 つの道具で撮る。
 * 本物の画面の部品に、架空の会社の文書・表・スライドだけを渡して撮る。API・データベース・AI には届かない。使い方は help-mail.mjs と同じ。
 */

import { DOCUMENT_DRAFT, SHEET_BUILDER, SLIDES } from '../../packages/core/src/agents/basic.ts';
import { planOutline } from '../../packages/core/src/slides/plan.ts';
import { ago, finishedRun, json, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const ME = 'u-tanaka';
const DOC_REQUEST = '社内向けの、年末年始の休みの案内文。休みは 12/29 から 1/3 まで、1/4 から通常どおり。急ぎの連絡先は総務の高橋';
const DOC_BODY = `# 年末年始の休みのお知らせ

社員のみなさま

年末年始の休みを、次のとおりとします。

## 休みの期間

- **休み**: 12 月 29 日（火）から 1 月 3 日（日）まで
- **仕事始め**: 1 月 4 日（月）。通常どおりの時間に始めます

## 休みの前にすること

- 取引先に、休みの期間を知らせてください
- 自分の席の電源を切ってください

## 急ぎの連絡先

総務 高橋 健（要確認: 休みのあいだの電話番号）`;

const SHEET_REQUEST = '開店の準備の費用を、項目・頼む先・金額の表にして。看板は見本工房で 28 万円、棚は見本家具で 15 万円、照明は見本電気で 9 万円、チラシは見本印刷で 4 万円。合計も入れて';
const SHEET_BODY = `| 項目 | 頼む先 | 金額（円） |
|---|---|---|
| 看板 | 見本工房 | 280000 |
| 棚 | 見本家具 | 150000 |
| 照明 | 見本電気 | 90000 |
| チラシ | 見本印刷 | 40000 |
| 合計 |  | 560000 |`;

const SLIDES_REQUEST = '新しいお店の開店の案内を 5 ページで。商店街の人に見せる。開店は 4 月 1 日、木のおもちゃと文具の店';
/** 結果の画面の文は、本物の組み立て（`planOutline`）で作る。 */
const SLIDES_BODY = `デザイン: ポップ\n\n${planOutline({
  title: '新しいお店が 4 月 1 日に開きます',
  subtitle: '木のおもちゃと文具の店',
  imagePrompt: '木のおもちゃが並ぶ明るい棚',
  slides: [
    { layout: 'STATEMENT', title: '子どもも大人も楽しめる店です', message: '見て、さわって、選べる店', sub: '木のおもちゃと文具をそろえます' },
    { layout: 'CARDS', title: '店でできることは 3 つです', items: [
      { icon: '🧸', title: 'さわって選ぶ', text: '見本のおもちゃで遊べます' }, { icon: '✏️', title: '名前を入れる', text: '鉛筆に名前を入れます' }, { icon: '🎁', title: '贈り物にする', text: '包みを無料で付けます' },
    ] },
    { layout: 'TIMELINE', title: '開店までの予定です', items: [{ date: '2/26', title: '看板の取り付け' }, { date: '3/25', title: '内覧会' }, { date: '4/1', title: '開店' }] },
    { layout: 'CHECKLIST', title: 'お願いしたいことが 2 つあります', items: [{ title: 'チラシを店先に置く' }, { title: '内覧会に来る' }] },
  ],
  sources: [{ title: '表紙などの画像は、AI（画像を作るモデル）が作ったものです' }, { title: '商店街の催しの予定', url: 'https://shotengai.example/events' }],
})}`;

/** 作ったもの 1 件。 */
const deck = (id, kind, title, { sharing = 'private', design = null, days = 0, owner } = {}) => ({
  id, kind, title, design, sharing, url: 'https://docs.google.com/mihon', pptxUrl: null,
  downloads: { doc: ['docx', 'pdf'], sheet: ['xlsx', 'pdf'], slides: ['pptx'] }[kind],
  ...(owner ? { ownerName: owner } : {}), mine: !owner, createdAt: ago(days * 1440), updatedAt: ago(days * 1440),
});
const DECKS = {
  d1: deck('d1', 'doc', '年末年始の休みのお知らせ'),
  s1: deck('s1', 'sheet', '開店の準備の費用'),
  p1: deck('p1', 'slides', '新しいお店が 4 月 1 日に開きます', { design: 'ポップ' }),
};
const DOCS = {
  mine: [DECKS.d1, deck('d2', 'doc', '12 月の全社会議の案内', { sharing: 'company', design: '見本商事の文書', days: 11 })],
  shared: [deck('d3', 'doc', '新しいお店の開店の計画', { sharing: 'company', days: 5, owner: '鈴木 美咲' })],
};

/** 会社のテンプレート（文書と表）。見本の絵は、色の帯のある紙を描く。 */
const TEMPLATES = {
  doc: { id: 't-doc', kind: 'doc', name: '見本商事の文書', company: true, removable: false, thumbnail: true },
  sheet: { id: 't-sheet', kind: 'sheet', name: '見本商事の表', company: true, removable: false, thumbnail: true },
};
const PAPER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><rect width="160" height="90" fill="#fff"/><rect width="160" height="16" fill="#2f6f4f"/><rect x="14" y="28" width="70" height="6" fill="#2f6f4f"/><g fill="#d5ddd8"><rect x="14" y="42" width="132" height="4"/><rect x="14" y="52" width="132" height="4"/><rect x="14" y="62" width="96" height="4"/></g></svg>`;

/** 終わった実行（成果物つき）。 */
const done = (def, input, answer, title, body, slideDeckId) => finishedRun(def.id, input, answer, {
  steps: def.steps.map((s) => [s.id, s.label]), artifacts: [{ id: 'art-1', runId: 'r1', kind: 'document', title, body, slideDeckId, createdAt: ago(1) }],
});

/** 画面からの要求への答え。 */
function answer({ path, method }) {
  const url = new URL(path.replace(/^\/v1/, ''), 'http://x');
  const p = url.pathname;
  if (p === '/agents/slide-designs') return json({ templates: [], company: null, defaultChoice: 'business' });
  if (p === '/agents/doc-templates' || p === '/agents/sheet-templates') return json({ defaultChoice: '標準' });
  if (p === '/slide-themes') { const t = TEMPLATES[url.searchParams.get('kind')]; return json({ items: t ? [t] : [] }); }
  if (p.endsWith('/thumbnail')) return { status: 200, type: 'image/svg+xml', body: PAPER };
  if (p === '/slide-decks') return json({ ...DOCS, mineTotal: DOCS.mine.length, sharedTotal: DOCS.shared.length });
  const d = DECKS[p.split('/').pop()];
  if (d) return json(d);
  return json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る ------------------------------------------------------------------------------------------

const FILE = '/src/components.tsx';
const form = (def, initial) => mount(def.name, FILE, 'AgentForm', '', { agent: { id: def.id, name: def.name, inputs: def.inputs }, initial });
const result = (def, detail) => mount(def.name, FILE, 'RunView', '', { detail, viewerId: ME }, ['onOpenRun']);
/** 入れた文が切れないように、欄を高くする。 */
const TALL = "document.querySelector('textarea').style.minHeight = '92px';";
const H = '.reply h1, .reply h2, .reply h3, .reply h4';

const SHOTS = [
  ['doc-form', form(DOCUMENT_DRAFT, { request: DOC_REQUEST }), [TALL, marks([['1', '.slide-design-card'], ['2', '#request'], ['3', '.switch-label', '共有'], ['4', '.btn', '実行']])]],
  ['doc-result', result(DOCUMENT_DRAFT, done(DOCUMENT_DRAFT, { request: DOC_REQUEST }, '「年末年始の休みのお知らせ」を作りました。\n\n要確認の箇所が 1 つあります: 休みのあいだの電話番号', DECKS.d1.title, DOC_BODY, 'd1')),
    [marks([['1', '.slide-deck-actions .row-actions'], ['2', '.slide-deck-revise textarea'], ['3', '.slide-deck-revise .btn'], ['4', H, '年末年始の休みのお知らせ']])]],
  ['doc-list', mount('文書の作成', '/src/slide-decks.tsx', 'SlideDeckList', '', { kind: 'doc' }, ['onOpenRun']),
    [marks([['1', '.slide-deck-row a.btn'], ['2', '.slide-deck-row .btn', '作り直す', 'top'], ['3', '.slide-deck-sharing', '', 'top'], ['4', '.slide-deck-row .btn', '削除', 'top'], ['5', '.slide-decks h2', '会社で共有']])]],
  ['sheet-form', form(SHEET_BUILDER, { request: SHEET_REQUEST }), [TALL, marks([['1', '.slide-design-card'], ['2', '#request'], ['3', '.file-drop'], ['4', '.switch-label', '共有']])]],
  ['sheet-result', result(SHEET_BUILDER, done(SHEET_BUILDER, { request: SHEET_REQUEST }, '「開店の準備の費用」を 4 件の項目で作りました。合計は 560,000 円です。', DECKS.s1.title, SHEET_BODY, 's1')),
    [marks([['1', '.slide-deck-actions .row-actions'], ['2', '.slide-deck-revise textarea'], ['3', '.md-table, .reply table']])]],
  ['slides-form', form(SLIDES, { request: SLIDES_REQUEST, design: 'pop' }), [TALL, marks([['1', '.slide-design-card'], ['2', '#request'], ['3', '.switch-label', '画像'], ['4', '.switch-label', '共有']])]],
  ['slides-result', result(SLIDES, done(SLIDES, { request: SLIDES_REQUEST, design: 'pop' }, '「新しいお店が 4 月 1 日に開きます」を 5 ページで作りました。', DECKS.p1.title, SLIDES_BODY, 'p1')),
    [marks([['1', '.slide-deck-actions .row-actions'], ['2', '.slide-deck-revise textarea'], ['3', H, '1. '], ['4', H, '出典']])]],
];
// 名前を書けば、その図だけを撮る（例: node --import tsx tools/manual-shots/help-drafts.mjs doc-list）
const only = process.argv.slice(2);
await takeHelpShots(answer, only.length ? SHOTS.filter(([name]) => only.includes(name)) : SHOTS);
