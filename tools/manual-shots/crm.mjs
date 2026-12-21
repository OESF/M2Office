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

import { DEFAULT_CRM_STAGES } from '../../packages/shared/src/index.ts';
import { BASE, js, openShots } from './shots.mjs';

const OUT = new URL('../../docs/manual/crm/images/', import.meta.url);
/** 画面の中の時計（2026 年 12 月 21 日 月曜の朝 9 時半）。 */
const NOW = '2026-12-21T00:30:00Z';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const ME = { id: 'u1', name: '田中 一郎' };
const stages = { stages: [...DEFAULT_CRM_STAGES], source: 'ai', version: 1, updatedAt: '2026-12-01T00:00:00Z' };
const account = (id, name, o = {}) => ({
  id, name, kana: '', kind: 'company', status: 'active', statusByPerson: false, ownerId: ME.id, ownerByPerson: false, industry: '', address: '', website: '', domains: [],
  referral: '', summary: '', summaryAt: null, mergedInto: null, lastEventAt: '2026-12-18T05:00:00Z', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-12-18T05:00:00Z', ownerName: ME.name, ...o,
});
const deal = (id, accountId, accountName, o = {}) => ({
  id, accountId, accountName, title: '', ownerId: ME.id, ownerName: ME.name, stage: 'propose', stageByPerson: false, amount: null, amountEstimated: true, amountBasis: '', probability: 40,
  probabilityBasis: '段階「提案」の目安', expectedOn: null, source: '会話', outcome: null, lostReason: null, outcomeNote: '', competitor: '', revisitOn: null, quoteIds: [], orderIds: [], contractIds: [],
  nextStep: '', lastActivityAt: '2026-12-18T05:00:00Z', closedAt: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-12-18T05:00:00Z', ...o,
});
const followup = (id, accountId, accountName, title, dueOn, o = {}) => ({
  id, accountId, accountName, dealId: null, title, reason: '', signal: '', dueOn, ownerId: ME.id, ownerName: ME.name, origin: 'ai', needsContact: true, draft: null, runId: null, doneAt: null,
  doneBy: null, createdAt: '2026-12-15T00:00:00Z', ...o,
});
const event = (id, kind, label, at, summary, userName = ME.name) => ({ id, accountId: 'a1', dealId: null, kind, label, at, direction: 'out', summary, source: 'talk', sourceId: '', userId: userName ? ME.id : '', userName });

const KOMUTEN = account('a1', '見本工務店', { summary: '倉庫の改修を相談中。来月に予算が決まる見込み。決めるのは社長。' });
const deals = [
  deal('d1', 'a1', '見本工務店', { title: '倉庫の改修', stage: 'propose', amount: 800000, amountBasis: '会話から（推定）', probability: 40, expectedOn: '2027-01-31', nextStep: '予算が決まったら見積を出す' }),
  deal('d2', 'a2', 'サンプル精機', { title: '事務所の空調の入れ替え', stage: 'quote', amount: 1450000, amountEstimated: false, amountBasis: '見積書の合計', probability: 60, expectedOn: '2027-01-15', nextStep: '見積の返事をうかがう' }),
  deal('d3', 'a3', '見本ホーム', { title: '展示場の照明', stage: 'consult', amount: null, probability: 25, nextStep: '現地を見に行く日を決める' }),
  deal('d4', 'a4', '見本物流', { title: '倉庫の床の補修', stage: 'decide', amount: 620000, amountEstimated: false, amountBasis: '見積書の合計', probability: 75, expectedOn: '2026-12-28', nextStep: '社内の決裁を待つ' }),
];
const followups = [
  followup('f1', 'a2', 'サンプル精機', '見積の返事をうかがう', '2026-12-19', { reason: '見積書を出してから 10 日、返事がありません', dealId: 'd2' }),
  followup('f2', 'a4', '見本物流', '決裁の結果を聞く', '2026-12-21', { reason: '「月曜に決まる」と話していました', origin: 'talk', dealId: 'd4' }),
  followup('f3', 'a5', '見本食品', 'ごあいさつの連絡をする', '2026-12-23', { reason: '大事なお客様で、2 か月連絡していません' }),
  followup('f4', 'a6', '見本設備', '納めた後の様子をうかがう', '2026-12-24', { reason: '納めてから 2 週間です', needsContact: false }),
];
const rows = [
  { ...account('a2', 'サンプル精機'), openDeals: 1, openAmount: 1450000, nextFollowup: { title: '見積の返事をうかがう', dueOn: '2026-12-19' } },
  { ...account('a4', '見本物流'), openDeals: 1, openAmount: 620000, nextFollowup: { title: '決裁の結果を聞く', dueOn: '2026-12-21' } },
  { ...account('a5', '見本食品', { lastEventAt: '2026-10-20T05:00:00Z' }), openDeals: 0, openAmount: 0, nextFollowup: { title: 'ごあいさつの連絡をする', dueOn: '2026-12-23' } },
  { ...KOMUTEN, openDeals: 1, openAmount: 800000, nextFollowup: null },
  { ...account('a3', '見本ホーム', { status: 'prospect' }), openDeals: 1, openAmount: 0, nextFollowup: null },
];
const before = [
  event('e2', 'card', '名刺を交換した', '2026-11-05T02:00:00Z', '見本工務店 総務部 山本さん', ''),
  event('e1', 'visited', '訪問した', '2026-12-04T05:00:00Z', '倉庫を見せてもらった。屋根の雨漏りと床のひび割れを直したい'),
];
const WRITTEN = '今日訪問。社長に会えた。来月に予算が決まる。倉庫の改修で見積は 80 万円くらい。1 月 8 日に結果を聞く';
const detail = (written) => ({
  account: KOMUTEN, links: [], merged: [],
  events: written ? [event('e3', 'visited', '訪問した', '2026-12-21T00:30:00Z', WRITTEN), ...before.slice().reverse()] : before.slice().reverse(),
  deals: written ? [deals[0]] : [],
  followups: written ? [followup('f9', 'a1', '見本工務店', '予算の結果を聞く', '2027-01-08', { origin: 'talk', dealId: 'd1' })] : [],
});

/** 画面からの要求への答え。 */
function answer(path, method, scene) {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  const json = (v) => ({ type: 'application/json', body: JSON.stringify(v) });
  if (p === '/crm') return json({ consent: 'yes', stages, users: [ME] });
  if (p === '/crm/sync') return json({ accounts: 0, events: 0, deals: 0 });
  if (p === '/crm/accounts') return json({ accounts: rows, total: rows.length });
  if (p === '/crm/accounts/a1/write' && method === 'POST') { scene.written = true; return json({ done: ['訪問した', '商談', '次にやること（01/08 まで）'], read: true }); }
  if (p === '/crm/accounts/a1') return json(detail(scene.written));
  if (p === '/crm/deals') return json({ deals: scene.few ? [deals[0], deals[3]] : deals, stages, owners: [{ ownerId: ME.id, ownerName: ME.name, open: 4, openAmount: 2870000, won90: 3, wonAmount90: 2100000 }] });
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
    { caption: '①「商談」のタブ（段階ごと）', data: await phone({ scene: { few: true }, steps: [crm('deals'), trim('.table-scroll')] }) },
    { caption: '② 商談の「直す」を押したところ', data: await phone({ scene: { few: true }, steps: [crm('deals'), "click('直す')", trim('.table-scroll')] }) },
  ], 860);
} finally {
  await close();
}
