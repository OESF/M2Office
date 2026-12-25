/**
 * @file ヘルプの記事「メール」（docs/help/mail.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社（見本商事株式会社）のデータだけを渡して撮る。API・データベース・AI には届かない
 * （`/v1/` への要求は、すべてこの道具が答える）。画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { ago, json, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const CATS = [{ id: 'c1', name: '注文', count: 2 }, { id: 'c2', name: '問い合わせ', count: 1 }, { id: 'c3', name: '新店舗の準備', count: 2 }];
const mail = (n, group, from, subject, summary, cat, to, o = {}) => {
  const c = CATS.find((x) => x.name === cat);
  return {
    threadId: `m${n}`, group, category: c ? { id: c.id, name: c.name } : null, arrivedTo: to ? `${to}@mihon-shoji.example` : null, from, subject, summary,
    due: '', dueDate: null, lastAt: ago(35 * n), sentAt: null, draftReady: false, sending: false, ...o,
  };
};
const ORDER = mail(1, 'reply', '山本 直子 <yamamoto@kobo.example>', '木のトレーの注文について', '1 月 15 日までに納められるか', '注文', 'order', { due: '今日まで', dueDate: '2026-12-21', draftReady: true });
const OVERVIEW = {
  reply: [ORDER, mail(2, 'reply', '小川 恵 <ogawa@ogawa.example>', '年末年始の営業について', '12 月 30 日に開いているか', '問い合わせ', 'info', { draftReady: true })],
  action: [mail(3, 'action', '見本不動産 <keiyaku@fudosan.example>', '契約書の写しをお送りします', '写しを確かめて返送する', '新店舗の準備', '', { due: '12/24 まで', dueDate: '2026-12-24' })],
  waiting: [mail(4, 'waiting', '渡辺 由美 <watanabe@butsuryu.example>', '配送の料金のお見積もりのお願い', '見積もりの返事を待っています', '', '', { sentAt: '2026-12-15T02:20:00Z', draftReady: true })],
  read: Array.from({ length: 12 }, (_, i) => mail(20 + i, 'read', '社内', 'お知らせ', '', i === 0 ? '注文' : '', '')), promo: Array.from({ length: 8 }, (_, i) => mail(40 + i, 'promo', '広告', 'ご案内', '')), promoCount: 8,
  categories: CATS, watch: { state: 'ready', checkedAt: ago(4), error: null, stale: false }, aiLimited: false,
};
const THREAD = {
  item: ORDER, done: false, readError: null, sending: null, sender: '田中 一郎 <tanaka@mihon-shoji.example>', recipients: { to: ['yamamoto@kobo.example'], cc: [] },
  replySubject: `Re: ${ORDER.subject}`, gmailUrl: 'https://mail.google.com/',
  messages: [{ id: 'x1', from: ORDER.from, at: ORDER.lastAt, mine: false, body: '見本商事 御中\n\n見本工房の山本です。木のトレーを 40 枚、注文したいのですが、\n1 月 15 日までに届けていただくことはできますか。' }],
  draft: '山本様\n\nお世話になっております。見本商事の田中です。\nご注文ありがとうございます。\n1 月 15 日までにお届けできるか、製作の予定を確かめて、\n本日中に改めてお返事いたします。\n\n田中 一郎',
};

/** 画面からの要求への答え。 */
function answer({ path, method }) {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (p === '/mail') return json(OVERVIEW);
  if (p === '/mail/threads/m1') return json(THREAD);
  if (p === '/mail/threads/m1/draft' && method === 'PUT') return json({ ok: true });
  return json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る ------------------------------------------------------------------------------------------

const screen = (threadId) => mount('メール', '/src/Mail.tsx', 'MailScreen', '', { threadId }).replace('onTab: render', 'onOpen: () => undefined');
/** 図に要らない、戻る・済みのボタンを除く。 */
const PLAIN = "for (const x of [...document.querySelectorAll('.mail-actions, .back-link, .back-btn')]) x.remove();";

await takeHelpShots(answer, [
  ['mail-list', screen(null), [marks([['1', '.mail-cats'], ['2', '.mail-group h2', '返事が要る'], ['3', '.mail-group h2', '対応が要る'], ['4', '.mail-group h2', '返事待ち'], ['5', '.mail-group summary', '目を通すだけ']])]],
  ['mail-reply', screen('m1'), ["document.querySelector('.mail-draft').rows = 9;", PLAIN, marks([['1', '.mail-draft'], ['2', '.mail-ask'], ['3', '.mail-reply .btn', '送る']])]],
  ['mail-confirm', screen('m1'), ["click('送る')", "document.querySelector('.mail-messages').remove();", PLAIN]],
  ['mail-category', screen(null), ["click('注文')", marks([['1', '.mail-cats'], ['2', '.mail-row']])]],
]);
