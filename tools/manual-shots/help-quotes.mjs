/**
 * @file ヘルプの記事「見積書の作成の使い方」「採用支援の使い方」（docs/help/start-quotes.md・start-recruiting.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社の見積書と応募書類の要約だけを渡して撮る。API・データベース・AI には届かない。
 * 見積書の金額・前の版からの違い・PDF・承認の文は、製品と同じ組み立てで作る（図だけが実際と違う形にならないようにするため）。使い方は help-mail.mjs と同じ。
 */

import { execFileSync } from 'node:child_process';
import { discountLines, docMarkdown, docTotals, quoteDiff, renderSalesDoc } from '../../packages/core/src/sales-docs/index.ts';
import { AG07_QUOTE } from '../../packages/core/src/agents/ag-07-quote.ts';
import { AG16_RECRUITING } from '../../packages/core/src/agents/ag-16-recruiting.ts';
import { checkRecruitText } from '../../packages/core/src/tools/recruit.ts';
import { DEFAULT_TENANT_SETTINGS } from '../../packages/shared/src/index.ts';
import { ago, approvalOf, finishedRun, GUTTER, json, marks, takeHelpShots, type } from './help.mjs';
import { mount } from './shots.mjs';

const ME = 'u-tanaka';

// ---- 見積書 ----------------------------------------------------------------------------------------

const REQUEST = 'ホームページの制作。デザイン 30 万円、コーディング 20 万円、店の写真の撮影';
const TO = '見本家具株式会社 山田様';
const MAIL = 'yamada@kagu.example';
const item = (name, unitPrice) => ({ name, code: '', quantity: 1, unit: '式', unitPrice, taxRate: 10, taxCategory: 'standard' });
const ITEMS = [item('デザイン', 300000), item('コーディング', 200000), item('店の写真の撮影', 50000)];
const quote = (id, number, name, items, issuedOn, validUntil, o = {}) => ({
  id, kind: 'quote', number, version: 1, previousId: null, superseded: false, status: 'issued',
  party: { name, department: '', person: '', address: '', phone: '', email: '' }, subject: '', items, ...docTotals(items, 'floor'), issuedOn, dueOn: null,
  terms: '銀行振込', notes: '', orderId: null, invoiceId: null, deliveryIds: [], fileId: 'x', cancelReason: '', notices: [], validUntil, outcome: null, outcomeNote: '',
  runId: 'r1', createdBy: ME, createdByName: '田中 一郎', createdAt: `${issuedOn}T02:00:00Z`, ...o,
});
const FIRST = quote('q1', 'Q-20261221-01', '見本家具株式会社', ITEMS, '2026-12-21', '2027-01-20', { party: { name: '見本家具株式会社', department: '', person: '山田', address: '', phone: '', email: '' } });
/** 合計から 5 万円値引きした再見積。 */
const SECOND = { ...FIRST, ...quote('q2', FIRST.number, '', [...ITEMS, ...discountLines(ITEMS, 50000)], '2026-12-21', '2027-01-20'), party: FIRST.party, version: 2, previousId: 'q1' };
const LIST = [
  SECOND,
  quote('q3', 'Q-20261216-01', '見本工房', [item('ちらしの印刷', 84000)], '2026-12-16', '2027-01-15'),
  quote('q4', 'Q-20261204-02', '見本電気', [item('パンフレットの制作', 180000)], '2026-12-04', '2027-01-03', { outcome: 'won' }),
  quote('q5', 'Q-20261127-01', '見本設備', [item('看板のデザイン', 120000)], '2026-11-27', '2026-12-27', { outcome: 'lost', outcomeNote: '予算が合わなかった' }),
  quote('q6', 'Q-20261110-01', '見本運輸', [item('社用車のステッカー', 66000)], '2026-11-10', '2026-12-10'),
];
const FROM = ['見本商事株式会社', '〒000-0000 東京都見本区見本町 4-5-6', '電話 03-0000-0000', '登録番号 T0000000000000'];
/** 見積書の PDF を、画面の中の枠に写せるよう画像にする（撮影用の Chrome は、枠の中の PDF を描かないため）。 */
const pdfPage = async (d) => {
  const pdf = await renderSalesDoc(d, { from: FROM, bankAccount: '', sealBox: true }, DEFAULT_TENANT_SETTINGS);
  const png = execFileSync('pdftoppm', ['-r', '130', '-png', '-singlefile', '-'], { input: Buffer.from(pdf), maxBuffer: 2e8 });
  return `<meta charset="utf-8"><body style="margin:0"><img style="display:block;width:100%" src="data:image/png;base64,${png.toString('base64')}">`;
};
const quoteArtifact = { id: 'art-1', runId: 'r1', kind: 'quote', title: `御見積書 ${FIRST.number}（見本家具株式会社）`, body: docMarkdown(FIRST), fileId: 'f1', createdAt: ago(1) };
const MADE = `御見積書 ${FIRST.number} を作りました。合計は **${FIRST.total.toLocaleString('ja-JP')} 円**（税込）、有効期限は 2027 年 1 月 20 日です。\n\n「店の写真の撮影」は、前の見積書の単価 50,000 円を使いました。`;
const MAIL_BODY = `見本家具株式会社\n山田様\n\nお世話になっております。見本商事の田中です。\nホームページの制作の見積書をお送りします。\n\n見積番号: ${FIRST.number}\n合計: ${FIRST.total.toLocaleString('ja-JP')} 円（税込）\n有効期限: 2027 年 1 月 20 日\n\nご確認のほど、よろしくお願いいたします。`;
const SEND = approvalOf({
  def: AG07_QUOTE, gate: 'gate-send', texts: { create: MADE }, artifacts: [quoteArtifact],
  calls: [{ name: 'gmail.send', args: { to: [MAIL], subject: `御見積書（${FIRST.number}）のご送付`, body: MAIL_BODY, attachments: ['f1'] }, notes: [`添えるファイル: 御見積書_${FIRST.number}_見本家具株式会社.pdf`] }],
});

// ---- 採用支援 ---------------------------------------------------------------------------------------

const POSTING = `# 営業事務（正社員）の求人

見本商事株式会社では、受注の入力と電話の応対をする方を募集します。

| 項目 | 内容 |
|---|---|
| 仕事の内容 | 仕事内容は、受注と発注の入力、電話と来客の応対、書類の整理です |
| 変更の範囲 | 会社の定める業務 |
| 契約期間 | 期間の定めなし（正社員） |
| 試用期間 | 3 か月（条件は同じです） |
| 勤務地 | 本社。変更の範囲は（要記入） |
| 勤務時間 | 9:00〜18:00（休憩 60 分） |
| 休日 | 週休 2 日（土曜・日曜）、年末年始 |
| 時間外労働 | 月に平均（要記入）時間 |
| 給与 | 月給 22 万円から |
| 保険 | 健康保険・厚生年金・雇用保険・労災保険 |
| 受動喫煙を防ぐ措置 | 屋内は禁煙 |

## 応募の方法

職務経歴書をお送りください。面接は 1 回です。`;
const COMPARE = `# 応募書類の要約と比較

募集する仕事: 営業事務（正社員）

| 見るところ | Aさん | Bさん |
|---|---|---|
| 職歴 | 食品の卸で受注の入力を 4 年 | 小売店の販売を 6 年 |
| 資格 | 日商簿記 2 級 | 販売士 2 級 |
| 条件に合う点 | 受注の入力と電話の応対の経験がある | 来客と電話の応対に慣れている |
| 確かめたい点 | 在庫の管理の経験 | 表計算ソフトを使った仕事の経験 |

## 面接の質問の案

1. 1 日に何件ほど、どんな手順で受注を入力していましたか（Aさん）
2. 表計算ソフトで、どんな表を作ったことがありますか（Bさん）
3. 忙しい時間に電話と入力が重なったら、どう進めますか（お二人とも）`;
// 見本の文も、製品の点検を通るものにする
for (const [kind, text] of [['posting', POSTING], ['summary', COMPARE], ['questions', COMPARE]]) {
  const r = checkRecruitText(kind, text, '見本商事株式会社');
  if (r.problems.length || r.missing.length) throw new Error(`見本の文が点検を通りません: ${JSON.stringify(r)}`);
}
const POSITION = '営業事務（正社員）。月給 22 万円から。9:00〜18:00（休憩 1 時間）。週休 2 日（土日）。勤務地は本社';

/** 終わった実行（成果物つき）。`steps` は行った段だけ。 */
const done = (def, input, answer, steps, artifact) => finishedRun(def.id, input, answer, {
  steps: def.steps.filter((s) => steps.includes(s.id)).map((s) => [s.id, s.label]), artifacts: [artifact],
});
const recruit = (request, answer, title, body) => done(AG16_RECRUITING, { request }, answer, ['read', 'draft'], { id: 'art-1', runId: 'r1', kind: 'recruiting', title, body, createdAt: ago(1) });

/** 画面からの要求への答え。 */
async function answer({ path, method }) {
  const p = new URL(path, 'http://a.localhost').pathname.replace(/^\/v1/, '');
  if (p === '/quotes') return json({ items: LIST, total: LIST.length, orders: true });
  if (p === '/quotes/q2/pdf') return { type: 'text/html', body: await pdfPage(SECOND) };
  if (p === '/quotes/q2') return json({ doc: SECOND, versions: [SECOND, { ...FIRST, superseded: true }], order: null, orders: [], invoice: null, deliveries: [], receipts: [], diff: quoteDiff(FIRST, SECOND), taxNotes: [] });
  if (p === '/files/f-cv') return json({ id: 'f-cv', name: '職務経歴書_Aさん.pdf', kind: 'pdf', size: 120000 });
  return json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る ------------------------------------------------------------------------------------------

const FILE = '/src/components.tsx';
const form = (def, initial) => mount(def.name, FILE, 'AgentForm', '', { agent: { id: def.id, name: def.name, inputs: def.inputs }, initial });
const result = (def, detail) => mount(def.name, FILE, 'RunView', '', { detail, viewerId: ME }, ['onOpenRun']);
/** 入れた文が切れないように、欄を高くする。 */
const TALL = "for (const el of document.querySelectorAll('textarea')) el.style.minHeight = '72px';";
const WAIT = 'await new Promise((r) => setTimeout(r, 1500));';
const H = '.reply h1, .reply h2, .reply h3, .reply h4';

const SHOTS = [
  ['quote-form', form(AG07_QUOTE, { request: REQUEST, to: TO, sendTo: MAIL }), [TALL, marks([['1', '#request'], ['2', '#to'], ['3', '#sendTo'], ['4', '#validDays'], ['5', '#terms'], ['6', '.btn', '実行']])]],
  ['quote-result', result(AG07_QUOTE, done(AG07_QUOTE, { request: REQUEST, to: TO }, MADE, ['create'], quoteArtifact)),
    [marks([['1', '.card .reply p'], ['2', H, '御見積書'], ['3', '.btn', 'ダウンロード']])]],
  ['quote-approval', mount('承認トレイ', FILE, 'ApprovalRow', '', { approval: SEND, defaultOpen: true }), [marks([['1', H, '判断するもの'], ['2', H, '承認すると'], ['3', '.reply li', '添えるファイル'], ['4', '.btn', '承認する']])]],
  ['quote-list', mount('見積書の作成', '/src/quotes.tsx', 'QuoteList', '', {}, ['onOpenRun', 'onOpenSales']),
    [marks([['1', '.contracts-filter'], ['2', '.contracts-table tbody td'], ['3', '.contracts-table .badge', '', 'after']])]],
  ['quote-view', mount('見積書の作成', '/src/quotes.tsx', 'QuoteView', '', { id: 'q2' }, ['onBack', 'onOpen', 'onOpenRun', 'onOpenSales']),
    [GUTTER, "for (const el of document.querySelectorAll('.back-btn')) el.style.display = 'none'; document.querySelector('.sales-pdf').style.height = '560px';", type('.sales-ask textarea', 'コーディングを 18 万円にして'), WAIT,
      marks([['1', '.sales-flags li'], ['2', '.sales-pdf'], ['3', '.sales-side .btn', '受注にする', 'after'], ['4', '.sales-ask textarea'], ['5', '.sales-ask input'], ['6', '.sales-ask .btn', '再見積', 'after'], ['7', '.sales-side .btn', '取り消し', 'after'], ['8', '.sales-links']])], { width: 940 }],
  ['recruit-form', form(AG16_RECRUITING, { request: 'この応募書類を要約して、面接の質問の案も作って', position: POSITION, fileId: 'f-cv' }), [TALL, WAIT, marks([['1', '#request'], ['2', '#position'], ['3', '.file-drop'], ['4', '.btn', '実行']])]],
  ['recruit-posting', result(AG16_RECRUITING, recruit('営業事務の求人原稿を作って', '営業事務の求人原稿を作りました。\n\n「（要記入）」が 2 つあります: 勤務地の変更の範囲、時間外労働の時間', '営業事務（正社員）の求人', POSTING)),
    [marks([['1', '.card .reply p'], ['2', '.md-table, .reply table'], ['3', '.artifact-head .btn, .artifact-head button']])]],
  ['recruit-compare', result(AG16_RECRUITING, recruit('この 2 人の応募書類を要約して比べて。面接の質問の案も', '2 人の応募書類を同じ見るところで並べ、面接の質問の案を 3 つ作りました。', '応募書類の要約と比較', COMPARE)),
    [marks([['1', '.md-table, .reply table'], ['2', H, '面接の質問の案']])]],
];
// 名前を書けば、その図だけを撮る（例: node --import tsx tools/manual-shots/help-quotes.mjs quote-list）
const only = process.argv.slice(2);
await takeHelpShots(answer, only.length ? SHOTS.filter(([name]) => only.includes(name)) : SHOTS);
