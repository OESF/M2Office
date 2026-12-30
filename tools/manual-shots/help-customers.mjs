/**
 * @file ヘルプの記事「名刺管理」「顧客管理」「問い合わせの記録」（docs/help/start-cards.md・start-crm.md・start-inquiries.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社のデータだけを渡して撮る。API・データベース・AI には届かない（`/v1/` への要求は、すべてこの道具が答える）。
 * 名刺の画像も、この道具が描いた架空のもの。画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この 3 本だけなら `node --import tsx tools/manual-shots/help-customers.mjs`。図の名前を並べれば、その図だけ）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { KOMUTEN, ME, RELATIONS, deals, event, expired, followup, followups, forecast, people, person, review, rows, stages } from './crm-sample.mjs';
import { GUTTER, hide, json, marks, takeHelpShots, type } from './help.mjs';
import { js, mount } from './shots.mjs';

// ---- 名刺管理 ---------------------------------------------------------------------------------------

/** 架空の名刺（[氏名, ふりがな, 会社, 部署, 役職, メールの名前, 色, 受け取った日]）。 */
const PEOPLE = [
  ['山本 直子', 'やまもと なおこ', '見本工房', '営業部', '部長', 'yamamoto@kobo.example', '#2f6f5e', '2026-12-18'],
  ['小川 翔', 'おがわ しょう', '見本印刷', '制作課', '', 'ogawa@insatsu.example', '#8a4b2a', '2026-12-18'],
  ['森 由香', 'もり ゆか', '見本家具', '商品企画室', '室長', 'mori@kagu.example', '#3b4f8a', '2026-12-11'],
  ['西田 誠', 'にしだ まこと', '見本運輸', '', '所長', '', '#6a5a2c', '2026-12-04'],
];
const cardOf = ([name, nameKana, company, department, title, email, , on], i) => ({
  id: `c${i}`, scope: i === 2 ? 'personal' : 'company', ownerUserId: 'u1', name, nameKana, company, department, title, emails: email ? [email] : [], status: 'active', trashedAt: null,
  cardId: `k${i}`, frontFileId: `f${i}`, frontRotation: 0, frontKind: 'image', frontCorners: null, lastReceivedOn: on, cardCount: 1,
});
const cards = PEOPLE.map(cardOf);
/** 名刺の画像を描く。 */
const cardImage = ([name, , company, department, title, email, color]) => `<svg xmlns="http://www.w3.org/2000/svg" width="910" height="550" viewBox="0 0 910 550" font-family="Hiragino Sans, sans-serif">
  <rect width="910" height="550" fill="#fffdf8"/><rect width="26" height="550" fill="${color}"/><text x="80" y="110" font-size="42" font-weight="700" fill="${color}">${company}</text>
  <text x="80" y="235" font-size="28" fill="#555">${[department, title].filter(Boolean).join('　')}</text><text x="80" y="315" font-size="64" font-weight="700" fill="#222">${name}</text>
  <text x="80" y="430" font-size="26" fill="#555">東京都見本区見本町 1-2-3</text><text x="80" y="480" font-size="26" fill="#555">03-0000-0000　${email}</text></svg>`;
const contact = {
  ...cards[0], tenantId: 't', postalCode: '000-0000', address: '東京都見本区見本町 1-2-3', phones: [{ kind: 'direct', number: '03-0000-0000' }, { kind: 'mobile', number: '090-0000-0000' }],
  website: 'www.kobo.example', extra: '', note: '木のトレーの新作に関心がある', kanaEstimated: true, createdBy: 'u1', createdAt: '2026-12-18T05:00:00Z', updatedBy: null, updatedAt: '2026-12-18T05:00:00Z',
};
const cardDetail = {
  contact, ownerName: ME.name, updatedByName: null, canManage: true, google: null, history: [], bulkMails: [],
  cards: [{ id: 'k0', receivedOn: '2026-12-18', receivedBy: ME.name, mine: true, hasFront: true, hasBack: false, frontRotation: 0, backRotation: 0, note: null, frontCorners: null, backCorners: null }],
  changes: [{ id: 'h1', occurredAt: '2026-12-20T01:00:00Z', fields: { title: { before: '課長', after: '部長' } } }],
};
const bulk = { subject: '展示会でのお礼', body: '{会社名}\n{氏名} 様\n\n先日の展示会では、お時間をいただきありがとうございました。\n年明けに、新しい見本帳をお持ちしてご案内いたします。\n\n田中 一郎' };
const bulkPreview = {
  id: 'b1', status: 'draft', ...bulk, advertising: false, problems: [], progress: { total: 0, sent: 0, failed: 0, skipped: 0, pending: 0 },
  recipients: [cards[0], cards[1]].map((c) => ({ contactId: c.id, name: c.name, company: c.company, email: c.emails[0] })),
  excluded: [{ contactId: 'c3', name: cards[3].name, company: cards[3].company, email: '', reason: 'メールアドレスがありません' }],
  sample: { to: 'yamamoto@kobo.example', subject: bulk.subject, body: bulk.body.replace('{会社名}', '見本工房').replace('{氏名}', '山本 直子') },
};

// ---- 顧客管理 ---------------------------------------------------------------------------------------

const account = {
  account: KOMUTEN, relations: RELATIONS, links: [], merged: [], audience: { names: [], canDecide: true }, restricted: false, deals: [deals[0]],
  followups: [followup('f9', 'a1', '見本工務店', '予算の結果を聞く', '2027-01-08', { reason: '「1 月 8 日に決まる」と話していました', origin: 'talk', dealId: 'd1' })],
  events: [
    event('e4', 'visited', '訪問した', '2026-12-18T05:00:00Z', '社長に会えた。来月に予算が決まる。見積は 80 万円くらい'),
    event('e3', 'inquiry', '問い合わせ', '2026-12-04T05:00:00Z', '倉庫の屋根の雨漏りと床のひび割れを直したい', ''),
    event('e2', 'card', '名刺を交換した', '2026-11-05T02:00:00Z', '見本工務店 総務部 山本さん', ''),
  ],
};

// ---- 問い合わせの記録 ---------------------------------------------------------------------------------

const task = (id, what, due, doneAt = null) => ({ id, assignee: 'u1', assigneeName: ME.name, what, due, doneAt, createdAt: '2026-12-18T02:00:00Z' });
const inquiry = (id, from, channel, category, summary, source, nextTask, o = {}) => ({
  id, from: { name: '', company: '', phone: '', email: '', ...from }, contactId: null, channel, category, summary, source, temperature: 'normal', status: 'open', receivedBy: 'u1', receivedByName: ME.name,
  firstAt: '2026-12-18T02:00:00Z', lastAt: '2026-12-18T02:00:00Z', nextTask, createdBy: 'u1', createdAt: '2026-12-18T02:00:00Z', updatedAt: '2026-12-18T02:00:00Z', ...o,
});
const YAMAMOTO = inquiry('q1', { name: '山本', company: '見本工房', phone: '03-0000-0000', email: 'yamamoto@kobo.example' }, 'mail', '見積もり', '木のトレー 200 個の見積もりがほしい。1 月 15 日までに納めてほしい', 'ホームページ', task('t1', '返事をする', '2026-12-21'), { temperature: 'high', contactId: 'c0' });
const inquiries = [
  inquiry('q2', { name: '佐藤' }, 'phone', '予約', '年明けに店を見学したい', '知り合いの紹介', task('t2', '見学の日を電話で伝える', '2026-12-19'), { lastAt: '2026-12-17T06:00:00Z' }),
  YAMAMOTO,
  inquiry('q3', { name: 'ゆかり' }, 'line', '質問', '年末年始も開いているか', '不明', task('t3', '返事をする', '2026-12-22'), { lastAt: '2026-12-20T03:00:00Z' }),
  inquiry('q4', { name: '井上', company: '見本商店' }, 'visit', '見積もり', '棚を 3 台そろえたい', '看板', null, { lastAt: '2026-12-16T05:00:00Z' }),
];
const history = (id, at, direction, channel, summary, o = {}) => ({ id, at, direction, channel, summary, body: null, createdBy: 'u1', createdByName: ME.name, mail: null, ...o });
const inquiryDetail = {
  inquiry: YAMAMOTO, tasks: [task('t1', '返事をする', '2026-12-21'), task('t0', '在庫を確かめる', '2026-12-18', '2026-12-18T07:00:00Z')],
  events: [
    history('v1', '2026-12-18T02:00:00Z', 'in', 'mail', '木のトレー 200 個の見積もりがほしい。1 月 15 日までに納めてほしい', { createdByName: '窓口のメール', mail: { messageId: 'm1', threadId: 'th1', to: 'info@mihon.example' } }),
    history('v2', '2026-12-18T07:00:00Z', 'out', 'phone', '木の種類を電話で確かめた。ナラでよいとのこと'),
  ],
  replies: [{
    id: 'p1', inquiryId: 'q1', channel: 'mail', to: 'yamamoto@kobo.example', from: 'info@mihon.example', subject: 'Re: 木のトレーの見積もりのお願い', status: 'draft', runId: null, createdBy: 'u1', createdByName: ME.name,
    createdAt: '2026-12-21T01:00:00Z', sentAt: null,
    body: '見本工房\n山本様\n\nお問い合わせいただき、ありがとうございます。\n木のトレー 200 個（ナラ）のお見積もりを、明日 12 月 22 日までにお送りします。\n1 月 15 日までの納品については、製作の予定を確かめてお返事いたします。\n\n見本商事株式会社\n田中 一郎',
  }],
};
const REVIEW = ['11 月の問い合わせは 24 件でした（前の月より 6 件多い）。', '経路: メール 11・電話 7・LINE 4・来店 2。', 'どこで知ったか: ホームページ 10・知り合いの紹介 6・不明 5・看板 3。', '多かった分類: 見積もり 9・質問 8・予約 4。', '見込みの強さ: ふつう 14・高い 7・低い 3。', '窓口の宛先: info@mihon.example 8・sales@mihon.example 3。'].join('\n');

/** 画面からの要求への答え。 */
function answer({ path, method }) {
  const url = new URL(path, 'http://a.localhost');
  const p = url.pathname.replace(/^\/v1/, '');
  const image = /^\/cards\/card\/k(\d)\/front$/.exec(p);
  if (image) return { type: 'image/svg+xml', body: cardImage(PEOPLE[Number(image[1])]) };
  if (p === '/cards') return json({ items: cards, total: cards.length, pageSize: 100, progress: { total: 8, finished: 5 }, unresolved: [], unresolvedTotal: 0, defaultScope: 'company', hasMore: false });
  if (p === '/cards/c0') return json(cardDetail);
  if (p === '/cards/c0/meetings') return json({ available: true, days: [{ date: '2026-12-18', events: [{ start: '2026-12-18T04:00:00Z', title: '暮らしの道具の展示会' }] }] });
  if (p === '/cards/bulk-mails' && method === 'POST') return json({ id: 'b1' });
  if (p === '/cards/bulk-mails/b1') return json(method === 'GET' ? bulkPreview : { ok: true });
  if (p === '/crm') return json({ me: ME.id, consent: 'yes', stages, users: [ME, { id: 'u2', name: '鈴木 花子' }, { id: 'u3', name: '佐藤 健' }], expired: 0 });
  if (p === '/crm/accounts/a1/people') return json({ people });
  if (p === '/crm/accounts/a1/person') return json(person);
  if (p === '/crm/expired') return json({ accounts: expired });
  if (p === '/crm/sync') return json({ accounts: 0, events: 0, deals: 0 });
  if (p === '/crm/accounts') return json({ accounts: rows, total: rows.length });
  if (p === '/crm/accounts/a1') return json(account);
  if (p === '/crm/accounts/a1/audience') return json({ groups: [{ id: 'g1', name: '営業部', memberCount: 4 }, { id: 'g2', name: '役員', memberCount: 2 }], elsewhere: [{ label: '見積書', count: 2 }, { label: '問い合わせの記録', count: 1 }] });
  if (p === '/crm/deals') return json({ deals: [deals[0], deals[3]], stages, partial: false, owners: [{ ownerId: ME.id, ownerName: ME.name, open: 2, openAmount: 1420000, won90: 3, wonAmount90: 2100000 }] });
  if (p === '/crm/forecast') return json(forecast);
  if (p === '/crm/reviews') return json({ months: ['2026-11', '2026-10', '2026-09'] });
  if (p === '/crm/reviews/2026-11') return json(review);
  if (p === '/crm/followups') return json({ followups: followups.map((f) => (f.id === 'f3' ? { ...f, ownerId: 'u2', ownerName: '鈴木 花子' } : f)) });
  if (p === '/inquiries/chat') return json({ started: true, items: [], total: 0 });
  if (p === '/inquiries') return json(url.searchParams.has('contactId') ? { items: [YAMAMOTO], total: 1, facets: { categories: [], assignees: [] } } : { items: inquiries, total: inquiries.length, facets: { categories: ['見積もり', '予約', '質問'], assignees: [ME] } });
  if (p === '/inquiries/q1') return json(inquiryDetail);
  if (p === '/inquiries/review') return json({ stats: {}, text: REVIEW });
  if (p === '/inquiries/faq') return json({ topics: [{ topic: '年末年始の営業', count: 6, inquiries: 2, chat: 4 }, { topic: '名入れができるか', count: 4, inquiries: 3, chat: 1 }] });
  return json({ error: `見本の答えがありません: ${method} ${p}` }, 404);
}

// ---- 撮る ------------------------------------------------------------------------------------------

const WAIT = 'await new Promise((r) => setTimeout(r, 1500));';
/** 表の 1 行に収まるよう、表の画面は広めの幅で撮る。 */
const WIDE = { width: 940 };
const cardScreen = (contactId) => mount('名刺管理', '/src/Cards.tsx', 'Cards', '', { contactId, admin: true, mailer: { email: 'tanaka@mihon.example', google: true } }, ['onOpen', 'onApprovals', 'onInquiry']);
const crmScreen = (tab, accountId = null) => mount('顧客管理', '/src/Crm.tsx', 'Crm', tab, { accountId }, ['onGo', 'onOpenRun']);
const inquiryScreen = (inquiryId) => mount('問い合わせの記録', '/src/Inquiries.tsx', 'Inquiries', '', { inquiryId, userId: 'u1' }, ['onOpen', 'onContact', 'onColumn']);
/** 見出しから次の見出しまでを隠す。 */
const hideParts = (...titles) => `for (const h3 of document.querySelectorAll('.inquiries > h3')) if (${js(titles)}.includes(h3.textContent)) { let el = h3; do { el.style.display = 'none'; el = el.nextElementSibling; } while (el && el.tagName !== 'H3' && !el.classList.contains('inquiries-replies')); }`;
const BULK = [
  "click('選ぶ')", "for (const n of ['山本', '小川', '西田']) [...document.querySelectorAll('label.card-row')].find((l) => l.textContent.includes(n)).querySelector('input').click();", "click('選んだ 3 件')",
  type('.bulk-mail .field input', bulk.subject), type('.bulk-mail textarea', bulk.body), WAIT,
];
const WROTE = 'いま山本さんから電話。来月の見積もりがほしい。ホームページを見たって。金曜日までに送る';

const SHOTS = [
  ['cards-list', cardScreen(null), [marks([['1', '.cards-toolbar .btn', 'ファイルを選ぶ'], ['2', '.cards-toolbar label', '自分だけ', 'top'], ['3', '.cards-search'], ['4', '.card-progress'], ['5', '.card-row']])]],
  ['cards-detail', cardScreen('c0'), [hide('.back-btn'), marks([['1', '.card-scope', '', 'after'], ['2', '.card-actions'], ['3', '.card-fields'], ['4', '.card-exchanges'], ['5', '.card-exchanges', '12 月 20 日']])]],
  ['cards-bulk', cardScreen(null), [...BULK, "document.querySelector('.bulk-mail textarea').rows = 8;", marks([['1', '.bulk-search'], ['2', '.bulk-recipients tbody tr'], ['3', '.bulk-mail .field'], ['4', '.bulk-sample'], ['5', '.bulk-mail > .row .btn']])]],
  ['crm-accounts', crmScreen(null), [GUTTER, marks([['1', '.segmented'], ['2', '.crm-list tbody td'], ['3', '.crm-list tbody td:nth-child(2) button', '見本工務店', 'after']])], WIDE],
  ['crm-account', crmScreen(null, 'a1'), [type('textarea[aria-label="書く"]', '今日電話。見積は 1 月 10 日までにほしいとのこと'), hide('.crm-merge', '.crm-add-followup', '.back-btn'), marks([['1', '.crm-account-head select', '', 'top'], ['2', '.crm-audience-button', '', 'top'], ['3', '.crm-summary'], ['4', '.crm-write'], ['5', '.crm-followup'], ['6', '.crm-deal'], ['7', '.crm-timeline'], ['8', '.crm-relations']])]],
  ['crm-audience', crmScreen(null, 'a1'), [
    "click('見せる人: 会社で共有')", WAIT, "document.querySelectorAll('.crm-audience input[type=radio]')[1].click();", WAIT,
    "[...document.querySelectorAll('.crm-audience label')].find((l) => l.textContent.includes('営業部')).querySelector('input').click();",
    hide('.back-btn', '.crm-account > :not(.crm-account-head):not(.crm-audience)'), marks([['1', '.crm-audience-button', '', 'top'], ['2', '.crm-audience label.check'], ['3', '.crm-audience label', '営業部'], ['4', '.crm-audience .btn', '決める', 'after']]),
  ]],
  ['crm-person', crmScreen(null, 'a1'), [
    "click('この人の記録')", WAIT, hide('.back-btn', '.crm-account > :not(.crm-people)'),
    marks([['1', '.crm-people .row .btn', 'この人の記録', 'after'], ['2', '.crm-person li input'], ['3', '.crm-person .badge', 'ほかの人', 'after'], ['4', '.crm-person .badge.warn', '', 'after'], ['5', '.crm-person > .row .btn', 'この人の記録をまとめる', 'bottom'], ['6', '.crm-person > .row .btn', 'この人の記録を削除', 'bottom']]),
  ]],
  ['crm-expired', crmScreen('expired'), ["document.querySelector('.crm-expired li input').click();", "[...document.querySelectorAll('.crm-expired .btn')].find((b) => b.textContent === '削除').click();", hide('.back-btn')]],
  ['crm-followups', crmScreen('followups-all'), [marks([['1', '.crm-followup'], ['2', '.crm-followup .btn', 'メールを書く', 'bottom'], ['3', '.crm-followup .btn', '済んだ', 'bottom'], ['4', '.crm-followup .btn', '要らない', 'bottom'], ['5', '.crm-followup .btn', '自分がやる', 'after']])]],
  ['crm-forecast', crmScreen('deals'), ["document.querySelector('.crm-month.now + .crm-month').click();", WAIT, hide('.crm-forecast ~ *'), marks([['1', '.crm-sum'], ['2', '.crm-plot'], ['3', '.crm-month-deals'], ['4', '.crm-forecast > p.muted'], ['5', '.crm-forecast-head .btn', '振り返り', 'bottom']])]],
  ['crm-review', crmScreen('review'), [hide('.back-btn')]],
  ['crm-deals', crmScreen('deals'), [hide('.crm-forecast'), marks([['1', '.crm-deal select', '', 'top'], ['2', '.crm-deal .btn', '直す', 'after'], ['3', '.crm-deal .btn', 'まとまった', 'bottom'], ['4', '.crm-owners']])]],
  ['inquiries-list', inquiryScreen(null), [GUTTER, type('.inquiries-entry input', WROTE), marks([['1', '.inquiries-entry'], ['2', '.inquiries-filter .btn', '対応中'], ['3', '.inquiries-filter .btn', '問い合わせでないもの'], ['4', '.inquiries-list tbody td']])], WIDE],
  ['inquiries-detail', inquiryScreen('q1'), [hide('.back-btn', '.inquiries-replies', '.inquiries-danger'), marks([['1', '.inquiries-fields'], ['2', '.inquiries-tasks'], ['3', '.inquiries-events'], ['4', '.inquiries-mail button', 'メールを開く', 'after'], ['5', '.inquiries-events ~ .inquiries-entry']])]],
  ['inquiries-reply', inquiryScreen('q1'), [hide('.back-btn', '.inquiries > .row', '.inquiries > h2', '.inquiries-fields', '.inquiries-fields + p', '.inquiries-entry'), hideParts('次にやること', '会話の履歴'), marks([['1', '.inquiries-replies > .row'], ['2', '.inquiries-reply-edit label', '宛先'], ['3', '.inquiries-reply-edit label', '本文'], ['4', '.inquiries-reply-edit .btn', '承認へ進む', 'bottom']])]],
  ['inquiries-review', inquiryScreen(null), ["click('振り返り')", WAIT, hide('.inquiries-tabs', '.inquiries-entry', '.inquiries-filter', '.inquiries-list', '.pager'), marks([['1', '.inquiries-panel .btn', '先月'], ['2', '.inquiries-review'], ['3', '.inquiries-faq']])]],
];
const names = process.argv.slice(2);
await takeHelpShots(answer, names.length ? SHOTS.filter(([name]) => names.includes(name)) : SHOTS);
