/**
 * @file 顧客管理のユーザーマニュアル（docs/manual/crm/）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空のデータ（見本工務店・田中 一郎など）だけを渡して撮る。API・データベース・AI には届かない
 * （`/v1/` への要求は、すべてこの道具が答える）。画面の形や文言を変えたら、撮り直して図を新しくする。
 * 営業の人はスマホで使うことが多いので、スマホの幅で撮る。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:crm-shots`
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { writeFileSync } from 'node:fs';
import { KOMUTEN, ME, RELATIONS, deals, event, followup, followups, forecast, review, rows, stages } from './crm-sample.mjs';
import { BASE, js, openShots } from './shots.mjs';

const OUT = new URL('../../docs/manual/crm/images/', import.meta.url);
/** 画面の中の時計（2026 年 12 月 21 日 月曜の朝 9 時半）。 */
const NOW = '2026-12-21T00:30:00Z';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const before = [
  event('e2', 'card', '名刺を交換した', '2026-11-05T02:00:00Z', '見本工務店 総務部 山本さん', ''),
  event('e1', 'visited', '訪問した', '2026-12-04T05:00:00Z', '倉庫を見せてもらった。屋根の雨漏りと床のひび割れを直したい'),
];
const WRITTEN = '今日訪問。社長に会えた。来月に予算が決まる。倉庫の改修で見積は 80 万円くらい。1 月 8 日に結果を聞く';
const detail = (written) => ({
  account: KOMUTEN, relations: RELATIONS, links: [], merged: [], audience: { names: [], canDecide: true }, restricted: false,
  events: written ? [event('e3', 'visited', '訪問した', '2026-12-21T00:30:00Z', WRITTEN), ...before.slice().reverse()] : before.slice().reverse(),
  deals: written ? [deals[0]] : [],
  followups: written ? [followup('f9', 'a1', '見本工務店', '予算の結果を聞く', '2027-01-08', { origin: 'talk', dealId: 'd1' })] : [],
});

/** 画面からの要求への答え。 */
function answer(path, method, scene) {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  const json = (v) => ({ type: 'application/json', body: JSON.stringify(v) });
  if (p === '/crm') return json({ me: ME.id, consent: 'yes', stages, users: [ME], expired: 0 });
  if (p === '/crm/accounts/a1/people') return json({ people: [] });
  if (p === '/crm/sync') return json({ accounts: 0, events: 0, deals: 0 });
  if (p === '/crm/accounts') return json({ accounts: rows, total: rows.length });
  if (p === '/crm/accounts/a1/write' && method === 'POST') { scene.written = true; return json({ done: ['訪問した', '商談', '次にやること（01/08 まで）'], read: true }); }
  if (p === '/crm/accounts/a1') return json(detail(scene.written));
  if (p === '/crm/deals') return json({ deals: scene.few ? [deals[0], deals[3]] : deals, stages, partial: false, owners: [{ ownerId: ME.id, ownerName: ME.name, open: 4, openAmount: 2870000, won90: 3, wonAmount90: 2100000 }] });
  if (p === '/crm/forecast') return json(forecast);
  if (p === '/crm/reviews') return json({ months: ['2026-11'] });
  if (p === '/crm/reviews/2026-11') return json(review);
  if (p === '/crm/followups') return json({ followups });
  return { status: 404, ...json({ error: `見本の答えがありません: ${method} ${p}` }) };
}

/** 顧客管理の画面の中身だけを、同じ見た目で出す（タブとお客様は、画面の中で押せば切り替わる）。 */
const crm = (tab, accountId = null) => `
const main = await (await fetch('/src/main.tsx')).text();
const ReactDOM = (await import(main.match(/"([^"]*deps\\/react-dom_client[^"]*)"/)[1])).default;
const React = (await import(main.match(/"([^"]*deps\\/react\\.js[^"]*)"/)[1])).default;
const { Crm } = await import('/src/Crm.tsx');
document.getElementById('root').remove();
const box = document.createElement('div'); box.dataset.shot = '1'; box.style.padding = '16px'; document.body.append(box);
const h = document.createElement('h1'); h.textContent = '顧客管理'; h.style.cssText = 'font-size:18px;margin:0 0 12px'; box.append(h);
const body = document.createElement('div'); box.append(body);
const root = ReactDOM.createRoot(body);
const render = (tab, accountId) => root.render(React.createElement(Crm, { changeKey: '', tab, accountId, onGo: render, onOpenRun: () => undefined }));
render(${js(tab)}, ${js(accountId)});
await new Promise((r) => setTimeout(r, 1200));`;

/** 「書く」の欄に打つ。 */
const type = (text) => `const el = document.querySelector('textarea[aria-label="書く"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${js(text)}); el.dispatchEvent(new Event('input', { bubbles: true }));`;
/** 図に要らない部分（同じ会社・足す欄など）を外す。 */
const trim = (sel) => `document.querySelectorAll(${js(sel)}).forEach((x) => x.remove());`;

// ---- ほかの業務とのつながりの図 ----------------------------------------------------------------------

/** 左（経緯が集まる元）・右（つながる先）に並べる業務と、その一言。 */
const FROM = [['名刺管理', '名刺を交換した'], ['問い合わせの記録', '相談・注文・不満の声'], ['受付', '来社した'], ['秘書に話す・「書く」', '訪問・電話・約束'], ['メールと予定', '「残す」と答えた人の一言だけ'], ['会社の知識', '打ち合わせの議事録']];
const TO = [['見積書・販売の書類と受注', '額と段階が進む'], ['契約書の管理', '更新の時期を知らせる'], ['プロジェクト管理', '受注から納品まで'], ['お知らせ・まとめてのメール', '案内の効果を数える'], ['競合の分析', 'ぶつかっている会社の動き'], ['意思決定支援・会計', '売上の見込みを材料に']];
/** 図の HTML。画面の見本ではないので、画面の色だけをそろえる。 */
const connect = () => {
  const list = (rows, side) => rows.map(([name, note]) => `<li class="${side}"><b>${name}</b><span>${note}</span></li>`).join('');
  return `<meta charset="utf-8"><style>body{margin:0;background:#fff;font-family:"Hiragino Sans",sans-serif;color:#1c2733}main{display:grid;grid-template-columns:1fr 300px 1fr;gap:56px;padding:12px;align-items:center}
ul{list-style:none;margin:0;padding:0;display:grid;gap:14px}li{position:relative;border:1.5px solid #b9c4cd;border-radius:10px;padding:11px 14px;background:#f5f7f9}b{display:block;font-size:19px}span{font-size:16px;color:#4d5b68}
li::after{content:"→";position:absolute;top:50%;transform:translateY(-50%);font-size:30px;color:#0f766e}li.from::after{right:-46px}li.to::after{content:"⇄";left:-46px}
section{border:3px solid #0f766e;border-radius:16px;background:#e6f2ef;padding:22px 20px;text-align:center}h1{font-size:28px;margin:0 0 14px;color:#0f766e}section p{font-size:18px;margin:8px 0;padding:9px;background:#fff;border-radius:8px}</style>
<main><ul>${list(FROM, 'from')}</ul><section><h1>顧客管理</h1><p>お客様ごとの<br>経緯</p><p>動いている商談</p><p>次にやること<br>（毎朝の知らせ）</p><p>売上の見込みと<br>月 1 回の振り返り</p></section><ul>${list(TO, 'to')}</ul></main>`;
};

// ---- 撮る ---------------------------------------------------------------------------------------

const { shot, compose, close } = await openShots(OUT);
const phone = ({ scene = {}, ...o }) => shot({ url: `${BASE}/expense-entry`, width: 390, mobile: true, now: NOW, answer: (r) => answer(r.path, r.method, scene), ...o });

try {
  // 外すのは最後だけ（React が出した部品を先に外すと、描き直しで落ちる）
  const tidy = trim('.crm-merge, .crm-add-followup');
  await compose('write', [
    { caption: '① お客様の画面を開いたところ', data: await phone({ steps: [crm(null, 'a1'), tidy] }) },
    { caption: '②「書く」の欄に、あったことを打つ', data: await phone({ steps: [crm(null, 'a1'), type(WRITTEN), tidy] }) },
    { caption: '③「書く」を押すと、AI が振り分けます', data: await phone({ steps: [crm(null, 'a1'), type(WRITTEN), "click('書く')", 'await new Promise((r) => setTimeout(r, 1200));', tidy] }) },
  ], 1200);
  await compose('followups', [
    { caption: '①「フォロー」のタブ（次にやること）', data: await phone({ steps: [crm('followups')] }) },
    { caption: '②「お客様」のタブ（今動くべき順）', data: await phone({ steps: [crm(null), trim('.crm-list th:nth-child(n+4), .crm-list td:nth-child(n+4)')] }) },
  ], 860);
  await compose('deals', [
    { caption: '①「商談」のタブ（段階ごと）', data: await phone({ scene: { few: true }, steps: [crm('deals'), trim('.crm-forecast, .table-scroll')] }) },
    { caption: '② 商談の「直す」を押したところ', data: await phone({ scene: { few: true }, steps: [crm('deals'), "click('直す')", trim('.crm-forecast, .table-scroll')] }) },
  ], 860);
  await compose('forecast', [
    { caption: '①「商談」の上の「売上の見込み」', data: await phone({ steps: [crm('deals'), trim('.crm-forecast ~ *')] }) },
    { caption: '② 棒を押すと、その月の商談が出ます', data: await phone({ steps: [crm('deals'), "document.querySelector('.crm-month.now + .crm-month').click();", 'await new Promise((r) => setTimeout(r, 400));', trim('.crm-forecast ~ *')] }) },
    { caption: '③「振り返り」（先月の営業のまとめ）', data: await phone({ steps: [crm('review')] }) },
  ], 1200);
  writeFileSync(new URL('connect.png', OUT), Buffer.from(await shot({ url: `data:text/html;charset=utf-8,${encodeURIComponent(connect())}`, width: 1120, scale: 1.6 }), 'base64'));
} finally {
  await close();
}
