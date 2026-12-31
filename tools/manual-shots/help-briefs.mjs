/**
 * @file ヘルプの記事「朝のブリーフ・週次ブリーフ」（docs/help/start-briefs.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社（見本商事株式会社）のデータだけを渡して撮る。API・データベース・AI には届かない
 * （`/v1/` への要求は、すべてこの道具が答える）。画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この記事だけなら `node --import tsx tools/manual-shots/help-briefs.mjs`）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { briefNumbersOf } from '../../packages/core/src/accounting/brief-numbers.ts';
import { OVERSEAS_CREDIT } from '../../packages/core/src/weather/overseas.ts';
import { json, marks, takeHelpShots } from './help.mjs';
import { js, mount } from './shots.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const NEWS = (name, n) => `[${name}](https://news.example/${n})`;
/** 締めた月の数字。文は本物のプログラムに書かせ、画面と違わないようにする。 */
const NUMBERS = briefNumbersOf([
  { month: '2025-11', sales: 3_920_000, gross: 2_010_000, operating: 402_000, cash: 5_480_000 },
  { month: '2026-10', sales: 4_150_000, gross: 2_160_000, operating: 455_000, cash: 6_020_000 },
  { month: '2026-11', sales: 4_480_000, gross: 2_290_000, operating: 518_000, cash: 6_310_000 },
], '2026-11', 'corporation', '名入れの注文が増え、売上が伸びました');
const MORNING = [
  'おはようございます。13 時から見本工房さんとの打ち合わせです。見積書の送付を午前のうちに済ませると、午後が楽になります。', '',
  '## 今日のメモ', '- 【今日】13:00 見本工房さんに渡す見本帳を持っていく', '',
  '## 社内のお知らせ', '- 【あと 3 日】年末調整の書類を出してください（総務部）', '',
  '## 天気', '- **会社（千代田区）**: 晴れ、最高 11℃、雨の確率 0%', '- **出張先（福岡市）** 明日 12/22（火）: くもり のち 雨、12℃ / 6℃、雨の確率 60%', '- **出張先（台北）** 明日 12/22（火）: くもり、一時 雨、19℃ / 15℃、降る量 3 mm', '', '[気象庁の予報](https://www.jma.go.jp/bosai/forecast/)', '', OVERSEAS_CREDIT, '',
  '## 今日の予定', '- **13:00〜14:00** [見本工房 打ち合わせ](https://calendar.example/1)（見本工房 本社）', '  - 12:25 ごろに会社を出ると間に合います（目安）', '- **16:00〜16:30** [部内の定例](https://calendar.example/2)（オンライン）', '',
  '## ToDo', '- 【期限切れ】[先週の議事録を確かめる](https://tasks.example/1)', '- 【今日まで】[出展の申込書の下書きを確かめる](https://tasks.example/2)', '- 【12/25 まで】[年賀状の宛先を見直す](https://tasks.example/3)', '',
  '## 返事の要りそうなメール',
  '### 注文（5 件）', '次にやること: 年明けの納期の表を作る（12/25 まで）', '- 【返事】[木のトレーの注文について](/mail/m1) — 山本様: 1 月 15 日までに納められるか（12/22 まで）', '- 【対応】[納品書の宛名の変更](/mail/m3) — 石田様: 宛名を直して送り直す', '- 【返事待ち】[名入れの見本の確認](/mail/m4) — 中村様（12/11 に送信）', '- [ほか 2 件](/mail/category/c1)', '',
  '### 店舗の内装（1 件）', '- 【返事】[床材の色の確認](/mail/m5) — 佐藤様: 年内に色を決めてほしい', '',
  '### そのほか（1 件）', '- 【返事】[年末年始の営業について](/mail/m2) — 小川様: 12 月 30 日に開いているか', '', '[メールを開く](/mail)', '',
  '## 会社の数字', '', NUMBERS.body, '',
  '## 在庫', '- 【期限 12/28】[ワックス（つや消し）](/inventory/i1): 6 個', '- 【あと 4 日】[養生テープ](/inventory/i2): 使える数 8 巻', '  - 発注の案: 30 巻（見本資材）', '',
  '## 関心の分野', '### 店舗づくり', `- **木目の床材の新しい見本帳が公開**: 傷に強い加工が 12 色に増えた（${NEWS('見本建材', 1)}）`, '',
  '## 主なニュース', `- **小さな会社のデジタル化の相談窓口が広がる**: 年明けから 20 か所増える（${NEWS('見本経済新聞', 3)}）`, `- **年末の宅配便の受け付けの締切**: 遠い地域は 28 日まで（${NEWS('見本運輸', 4)}）`,
].join('\n');
const WEEKLY = [
  '今週の山場は 23 日（水）です。現地の確認と、見積書の期限が重なります。福岡への出張の日は雨の予報です。', '',
  '## 今週の予定', '| 曜日 | 主な予定 | メモ |', '|---|---|---|', '| 月 12/21 | 13:00 [見本工房 打ち合わせ](https://calendar.example/1) | 見本帳を持っていく |', '| 火 12/22 | 終日 [福岡へ出張](https://calendar.example/3) | 移動が長い日 |', '| 水 12/23 | 15:00 [現地の確認](https://calendar.example/4) | 午前はまとまった空き |', '| 木 12/24 | 10:00 [部内の定例](https://calendar.example/5) | 会議は 1 件だけ |', '| 金 12/25 | 17:00 [仕事納めの準備](https://calendar.example/6) | — |', '',
  '## 今週の期限', '- 【期限切れ】[先週の議事録を確かめる](https://tasks.example/1)', '- 【12/23 まで】[内装の見積書を送る](https://tasks.example/3)', '',
  '## 今週の天気予報', '### 会社（千代田区）', '| 日付 | 天気 | 最高／最低 | 雨の確率 |', '|---|---|---|---|', '| 12/21（月） | 晴れ | 11℃ / — | 0% |', '| 12/22（火） | くもり | 10℃ / 4℃ | 30% |', '| 12/23（水） | **雨** | 8℃ / 5℃ | 70% |', '',
  '## 関心の分野の先週の動き', '### 店舗づくり', `- **内装用の木材** 先週末 1 枚 1,980 円（前週比 +1.5%、12/18 時点。${NEWS('見本建材', 5)}）`, '',
  '## 今週のイベント', `- 【12/23】**店舗の照明と什器の展示会**（見本国際展示場・店舗づくり。${NEWS('見本展示会事務局', 7)}）`,
].join('\n');
const list = (agentId, title, days, hour) => days.map((d, i) => ({ runId: `${agentId}-${i}`, agentId, title, createdAt: `2026-${d}T${hour}:00+09:00` }));
const LISTS = {
  'morning-brief': list('morning-brief', '朝のブリーフ', ['12-21', '12-18', '12-17', '12-16', '12-15', '12-14'], '07:30'),
  'weekly-brief': list('weekly-brief', '週次ブリーフ', ['12-21', '12-14', '12-07', '11-30'], '07:00'),
};
/** 在庫管理と顧客管理を使っている人。 */
const ME = { id: 'u1', inventory: true, crm: true, accounting: { officer: true, viewer: false } };

/** 画面からの要求への答え。 */
function answer({ path, method }) {
  const url = new URL(path, 'http://a.localhost');
  const p = url.pathname.replace(/^\/v1/, '');
  if (p === '/briefs') return json({ items: LISTS[url.searchParams.get('agent')], more: false, running: null });
  if (p === '/briefs/morning-brief-0') return json({ brief: { ...LISTS['morning-brief'][0], body: MORNING } });
  if (p === '/briefs/weekly-brief-0') return json({ brief: { ...LISTS['weekly-brief'][0], body: WEEKLY } });
  if (p === '/me/settings' && method === 'GET') return json({ brief: { topics: [], omit: [], weeklyOmit: [] } });
  if (p === '/me/settings/brief' && method === 'PUT') return json({ ok: true });
  return json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る ------------------------------------------------------------------------------------------

/** ブリーフの画面。題名は画面の部品が出すので、撮る道具の題名は隠す。 */
const screen = (id, name) => `${mount('', '/src/Briefs.tsx', 'BriefScreen', '', { agent: { id, name }, me: ME, title: name })} h.remove();`;
/** 図が長くなりすぎないよう、見せる項目だけを残す（上に並ぶ項目の名前は、すべて残る）。 */
const only = (...titles) => `{ const keep = ${js(titles)}; for (const s of document.querySelectorAll('.brief-part')) if (!keep.includes(s.querySelector('h2').textContent)) s.remove(); }`;
/** 項目の枠だけにする（題名・最初の文・過去の一覧を除く）。 */
const PARTS = "for (const s of ['.briefs-head', '.briefs-meta', '.brief-lead', '.brief-jump', '.briefs-list']) document.querySelector(s).style.display = 'none'; document.querySelector('.briefs').style.gridTemplateColumns = '1fr';";
const morning = screen('morning-brief', '朝のブリーフ');

await takeHelpShots(answer, [
  ['brief-morning', morning, [only('今日のメモ', '社内のお知らせ', '天気', '今日の予定'), marks([['1', '.brief-lead'], ['2', '.brief-jump'], ['3', '.brief-part'], ['4', '.briefs-list', '', 'right'], ['5', '.briefs-head .btn', '項目を選ぶ']])]],
  ['brief-links', morning, [only('ToDo', '返事の要りそうなメール', '在庫', '主なニュース'), PARTS, marks([['1', '.brief-part li', '期限切れ'], ['2', '.brief-part li', '返事'], ['3', '.brief-part li', '小さな会社']])]],
  ['brief-numbers', morning, [only('会社の数字'), PARTS]],
  ['brief-items', morning, ["click('項目を選ぶ')", "for (const x of ['在庫', '一般のニュース']) [...document.querySelectorAll('.brief-items label')].find((l) => l.textContent === x).querySelector('input').click(); document.activeElement?.blur(); document.querySelector('.briefs-wrap').style.display = 'none';"]],
  ['brief-weekly', screen('weekly-brief', '週次ブリーフ'), [only('今週の予定', '今週の期限', '今週の天気予報')]],
]);
