/**
 * @file ヘルプの記事「意思決定支援」「競合の分析」「補助金・助成金の案内」「Webの分析」に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空のデータだけを渡して撮る。API・データベース・AI には届かない。
 * 画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この 4 本だけなら `node --import tsx tools/manual-shots/help-strategy.mjs`。図の名前を並べれば、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { GUTTER, NOW, ago, json, marks, takeHelpShots, type } from './help.mjs';
import { mount } from './shots.mjs';

const wait = (ms = 700) => `await new Promise((r) => setTimeout(r, ${ms}));`;
const at = (s) => new Date(`2026-${s.replace(' ', 'T')}:00+09:00`).toISOString();
const names = process.argv.slice(2);
/** 名前を並べられた図だけを撮る。`paths` は、要求の道 → 答え。 */
const take = async (paths, shots) => {
  const answer = ({ path }) => { const p = path.replace(/^\/v1/, '').split('?')[0]; return p in paths ? json(paths[p]) : json({ error: `見本の答えがありません: ${p}` }, 404); };
  const list = shots.filter(([name]) => names.length === 0 || names.includes(name));
  if (list.length > 0) await takeHelpShots(answer, list.map(([name, screen, steps, width = 900]) => [name, screen, [GUTTER, wait(), ...steps], { width, path: '/expense-entry' }]));
};
/** 図に要らない部分を、選び方で消す。 */
const off = (sel) => `document.querySelectorAll(${JSON.stringify(sel)}).forEach((x) => { x.style.display = 'none'; });`;

// ---- 意思決定支援 ----
const I1 = 'お客様は離れないか', I2 = '利益は増えるか', I3 = '先に受けた予約の値段';
const SPEAKER = { A: 'con', B: 'pro', 視: 'lens' };
const claim = (code, issue, kind, target, grounds, gist, o = {}) => ({ code, debate: 1, turnId: code.split('-')[0], role: SPEAKER[code[0]], issue, kind, target, grounds, gist, body: gist, state: 'standing', stateReason: '', refutedBy: null, pivot: false, unverified: false, ...o });
const CLAIMS = [
  claim('A1-1', I1, 'new', null, ['材料 1'], '常連のお客様が売上の 6 割。値上げは足が遠のくきっかけになる'),
  claim('B1-1', I1, 'rebut', 'A1-1', ['材料 4'], '去年 3% 上げたときは、買う回数は減らなかった'),
  claim('A2-1', I1, 'counter', 'B1-1', ['推測'], '10% は去年の 3 倍。同じ結果になるとは言えない', { state: 'unanswered' }),
  claim('A1-2', I2, 'new', null, ['材料 2'], '売る数が 9% 減ると、増えた分は消える', { state: 'refuted', refutedBy: 'B2-2', stateReason: '上げ幅を 5% にすれば、減っても利益が残る' }),
  claim('B2-2', I2, 'revise', 'A1-2', ['材料 1', '材料 2'], 'よく売れる 3 品だけ 5% 上げれば、数が 4% 減っても利益は増える', { pivot: true }),
  claim('視1-1', I3, 'new', null, ['推測'], '4 月より前に受けた予約を、前の値段で渡すかが決まっていない'),
];
const turn = (id, seq, text, o = {}) => ({ id, debate: 1, seq, turn: Number(id[1]), stage: 'main', issue: null, role: SPEAKER[id[0]], text, done: true, stopped: false, rewritten: false, createdAt: ago(200 - seq), rev: seq, ...o });
const lean = (issue, label, l, changedBy, reason) => ({ debate: 1, issue, at: label, label, lean: l, changedBy, reason });
const DECISION = {
  session: {
    id: 'dc1', createdBy: 'u1', topic: '主力の商品を 10% 値上げしたい。どう思う？', question: '主力の商品の値段を、来年の 4 月から 10% 上げるべきか', viewpoints: ['お客様', '利益', '競合', '社員'], turns: 10, crossCheck: false,
    status: 'done', endReason: 'turns', endNote: '', progress: '', missing: ['競合が値上げする予定'], digs: [], comparison: null, ai: 'cloud', costJpy: 38, books: 'used', sharedWith: [], createdAt: ago(220), updatedAt: ago(190), rev: 9,
    review: {
      ok: true, problem: '', points: [
        { result: 'confirmed', reason: '見立ては、論点の表と合っています', reportQuote: 'よく売れる 3 品だけ 5% 上げ', sourceQuote: '', judge: '' },
        { result: 'confirmed', reason: '競合の値上げの予定は、材料にありません', reportQuote: '競合が値上げする予定は、材料にありませんでした。', sourceQuote: '材料に無いもの: 競合が値上げする予定', judge: '' },
        { result: 'confirmed', reason: '議論の流れは、主張の記録と合っています', reportQuote: '常連のお客様が離れる心配から始まり', sourceQuote: '常連のお客様が売上の 6 割', judge: '' },
        { result: 'fixed', reason: 'やめる目安に、いつまでに見るかがありませんでした', reportQuote: '売れた数が大きく減ったとき', sourceQuote: '', judge: '' },
      ],
    },
    report: {
      verdict: '一度に 10% ではなく、よく売れる 3 品だけ 5% 上げ、3 か月の数字を見て残りを決める',
      sections: [
        { heading: '議論の流れ', body: '常連のお客様が離れる心配から始まり、上げ幅と品数を絞れば利益が残る、という案に落ち着きました。' },
        { heading: '進めるなら', body: '- **最初の一歩**: 1 か月前に、理由と時期を店頭と LINE で伝える\n- **見る数字**: 3 品の売れた数と、常連のお客様の来店の回数\n- **やめる目安**: 3 か月で、売れた数が 10% を超えて減ったとき' },
        { heading: '確かめていない前提', body: '- 競合が値上げする予定は、材料にありませんでした。\n- 4 月より前に受けた予約を、前の値段で渡すかが決まっていません（お客様の視点、視1-1）。' },
      ],
    },
  },
  materials: [['data', '在庫と売上の 12 か月の推移'], ['books', '帳簿の数字（法人会計）'], ['company', '会社の情報'], ['knowledge', '去年の値上げの議事録']].map(([kind, title], i) => ({ no: i + 1, kind, title, source: '', summary: '', ok: true })),
  turns: [
    turn('A1', 1, '【新しい論点】\n常連のお客様が売上の 6 割を占めています（材料 1）。値上げは、足が遠のくきっかけになります。\n【新しい論点】\n売る数が 9% 減ると、値上げで増えた分は消えます（材料 2）。'),
    turn('B1', 2, '【反論】\n去年の 9 月に 3% 上げたとき、常連のお客様の買う回数は減りませんでした（材料 4）。理由を先に伝えたことが効いています。'),
    turn('視1', 3, '【新しい論点】\n名入れの予約は、受けてから渡すまでに 1 か月かかります。4 月より前に受けた分を新しい値段にすると、約束が違うと受け取られます。前の値段で渡すと決めて、値上げを知らせる紙に書き添えてください。', { stage: 'lens', issue: 'お客様' }),
  ],
  claims: CLAIMS,
  issueStates: [lean(I1, '3 ターン目の後', 'even', null, ''), lean(I2, '3 ターン目の後', 'con', 'A1-2', ''), lean(I1, '6 ターン目の後', 'con', 'A2-1', '去年の上げ幅との違いに、答えが出ていない'), lean(I2, '6 ターン目の後', 'pro', 'B2-2', '売る数が減っても利益が残る案が出た'), lean(I3, '6 ターン目の後', 'open', null, '')],
  mine: true, rev: 9,
  follow: { state: 'none', outcomes: [], checks: [], lookbacks: [], lookOn: null, delayed: '', problem: '', projectId: null, viewers: ['鈴木 美咲'], canProject: true },
};
/** 開いた材料（国の統計と、お題に書いたページ。値は見本）。 */
const PUBLIC = {
  ...DECISION, session: { ...DECISION.session, missing: ['小麦粉の輸入価格の見通し'] },
  materials: [
    { kind: 'statistics', title: '消費者物価指数（小麦粉・ビスケット）', source: '消費者物価指数（総務省）2026年11月 https://www.e-stat.go.jp/dbview?sid=0004052037', summary: '2026年11月の値（基準の年を 100 とする指数）\n- 小麦粉（全国）: 指数 104.5、前の年の同じ月より +5.4%\n- ビスケット（全国）: 指数 118.2、前の年の同じ月より +6.1%\n読み方: 家庭が店で買う値段の動きで、仕入れ値そのものではない。' },
    { kind: 'page', title: '価格改定のお知らせ｜見本の菓子店', source: 'https://kashi.example/news/price', summary: '2026 年 10 月から、焼き菓子の詰め合わせを平均 7% 値上げした。理由は原材料と包材の値上がり。' },
  ].map((m, i) => ({ no: i + 1, ok: true, ...m })),
};
/** 決めたことと、確かめること（値上げの相談の 2 か月後）。 */
const check = (id, what, source, unit, before, stop, now, extra = {}) => ({ id, what, source, param: '', paramName: '', unit, baseline: { period: '2026-11', value: before, missing: '' }, stop, stopText: '', due: '2027-03-22', crossed: false, question: '', answer: null, values: now === null ? [] : [{ period: '2027-01', value: now, missing: '', crossed: false, readAt: NOW }], ...extra });
const DECIDED = {
  ...DECISION.follow, state: 'watching', lookOn: '2027-03-22',
  outcomes: [{ id: 'o1', choice: 'conditional', note: '上げるのは 3 品だけ、4 月から 5%。常連のお客様には先に伝える', until: null, by: 'u1', at: at('12-22 10:00') }],
  checks: [
    check('c1', '粗利率', 'books.gross_rate', '%', 33.4, { when: 'below', value: 30, months: 1 }, 34.1), check('c2', '月の売上', 'books.sales', '円', 3120000, { when: 'below', value: 2808000, months: 1 }, 3055000),
    check('c3', '常連のお客様の反応', 'ask', '', null, null, null, { baseline: { period: '', value: null, missing: '' }, question: '常連のお客様の反応は、どうでしたか' }),
  ],
};
const row = (what, unit, before, stop, now, text = '') => ({ what, unit, before, beforeOn: before === null ? '' : '2026-11', stop, stopText: '', now, nowOn: now === null ? '' : '2027-02', crossed: false, text });
const LOOKED = {
  ...DECIDED, state: 'done', lookOn: '2027-03-22', checks: [],
  lookbacks: [{
    id: 'l1', on: '2027-03-22', kind: 'result', gist: '粗利率は上がり、常連のお客様も離れていません', changed: true,
    table: [row('粗利率', '%', 33.4, { when: 'below', value: 30, months: 1 }, 34.6), row('月の売上', '円', 3120000, { when: 'below', value: 2808000, months: 1 }, 3090000), row('常連のお客様の反応', '', null, null, null, '値段のことを言う方は 2 人だけ。来る回数は変わらない')],
    sections: [
      { heading: '合っていたこと', body: '- 先に伝えれば常連のお客様は離れない、という見立ては合っていました' }, { heading: 'まだ分からないこと', body: '- 新しいお客様が減ったかどうかは、数字がありません' },
      { heading: '同じ時期に起きたほかのこと', body: '- 近くの店が 2 月に値上げをしました。値上げの影響が小さく見えているかもしれません' }, { heading: 'これから考えること', body: '- 残りの品も上げるか、3 品のまま続けるか' },
    ],
  }],
};
const summary = (id, title, status, verdict, min, mine = true, choice = null) => ({ id, title, status, verdict, choice, createdBy: 'u1', mine, createdAt: ago(min), updatedAt: ago(min) });
const decisions = (id) => mount('意思決定支援', '/src/Decisions.tsx', 'Decisions', null, { id }, ['onOpen']);
await take({
  '/decisions': { items: [summary('dc1', DECISION.session.question, 'done', DECISION.session.report.verdict, 190), summary('dc2', '2 つ目の店を、駅前に出すべきか', 'debating', null, 3), summary('dc3', '配送を、外の会社に任せるべきか', 'done', '繁忙期の 2 か月だけ任せ、費用と苦情の数を比べる', 60 * 24 * 6, false, 'conditional')], total: 3 },
  '/decisions/books': { available: true, sales: true }, '/decisions/dc1': DECISION, '/decisions/dc4': { ...DECISION, follow: DECIDED }, '/decisions/dc5': { ...DECISION, follow: LOOKED }, '/decisions/dc6': PUBLIC,
  '/decisions/people': { items: [{ id: 'u2', name: '鈴木 美咲', reason: null }, { id: 'u3', name: '高橋 健', reason: null }, { id: 'u4', name: '小川 さやか', reason: '帳簿を見られない人' }] },
}, [
  ['dc-new', decisions(null), [type('.dcs-new textarea', '主力の商品を 10% 値上げしたい。どう思う？'), marks([[1, '.dcs-new textarea'], [2, '.dcs-new label.btn', '', 'bottom'], [3, '.dcs-new .dcs-turns', '', 'bottom'], [4, '.dcs-new label', '突き合わせ', 'bottom'], [5, '.dcs-new label', '帳簿の数字', 'bottom'], [6, '.dcs-new label', '営業の数字', 'bottom'], [7, '.dcs-new .btn:not(.ghost)', '始める', 'bottom'], [8, '.dcs-item']])]],
  ['dc-report', decisions('dc1'), [off('.dcs-controls, .dcs-modes, .dcs-flow, .dcs-follow'), marks([[1, '.dcs-head h2'], [2, '.dcs-materials summary'], [3, '.dcs-review summary'], [4, '.dcs-verdict'], [5, '.dcs-report-sec h3'], [6, '.dcs-report h3', '論点の表']])]],
  ['dc-public', decisions('dc6'), ["document.querySelector('.dcs-materials').open = true; document.querySelectorAll('.dcs-materials li').forEach((l) => { l.style.marginTop = '30px'; })", wait(200), off('.dcs-follow, .dcs-controls, .dcs-modes, .dcs-flow, .dcs-report, .dcs-head'), marks([[1, '.dcs-materials .badge', '', 'top'], [2, '.dcs-source a', '', 'after'], [3, '.dcs-materials li:nth-child(2) .badge', '', 'top']])]],
  ['dc-flow', decisions('dc1'), [off('.dcs-follow, .dcs-controls, .dcs-report, .dcs-materials, .dcs-head'), marks([[1, '.dcs-modes .seg'], [2, '.dcs-issue header .dcs-lean', '', 'top'], [3, '.dcs-claim .dcs-code'], [4, '.dcs-claim.refuted .dcs-state'], [5, '.dcs-claim.pivot .badge', '', 'top'], [6, '.dcs-issue header button', '掘り下げる', 'top']])]],
  ['dc-order', decisions('dc1'), ["click('発言の順')", wait(300), off('.dcs-follow, .dcs-controls, .dcs-report, .dcs-materials, .dcs-head')]],
  ['dc-lean', decisions('dc1'), ["click('優勢の推移')", wait(300), off('.dcs-follow, .dcs-controls, .dcs-report, .dcs-materials, .dcs-head')]],
  ['dc-decide', decisions('dc1'), ["click('条件をつけて進める')", wait(200), type('.dcs-choose textarea', '上げるのは 3 品だけ、4 月から 5%。常連のお客様には先に伝える'), off('.dcs-controls, .dcs-modes, .dcs-flow, .dcs-report, .dcs-materials, .dcs-head'), marks([[1, '.dcs-choose .btn', '条件をつけて', 'top'], [2, '.dcs-choose textarea'], [3, '.dcs-choose .btn', '記録する'], [4, '.dcs-choose span.muted', '', 'after']])]],
  ['dc-checks', decisions('dc4'), [off('.dcs-controls, .dcs-modes, .dcs-flow, .dcs-report, .dcs-materials, .dcs-head'), marks([[1, '.dcs-follow .dcs-verdict'], [2, '.dcs-follow .btn', 'プロジェクトにする', 'after'], [3, '.dcs-checks tbody td'], [4, '.dcs-checks tbody td:nth-child(3)'], [5, '.dcs-answer'], [6, '.dcs-checks .dcs-interject'], [7, '.dcs-look-on']])]],
  ['dc-lookback', decisions('dc5'), [off('.dcs-controls, .dcs-modes, .dcs-flow, .dcs-report, .dcs-materials, .dcs-head'), marks([[1, '.dcs-follow .btn', 'もう一度', 'after'], [2, '.dcs-lookback .dcs-verdict'], [3, '.dcs-lookback tbody td'], [4, '.dcs-lookback h4']])]],
  ['dc-controls', decisions('dc1'), ["click('共有')", wait(400), off('.dcs-follow, .dcs-modes, .dcs-flow, .dcs-report, .dcs-materials, .dcs-head'), marks([[1, '.dcs-interject'], [2, '.dcs-controls button', '続ける', 'top'], [3, '.dcs-controls button', '共有', 'top'], [4, '.dcs-share']])]],
]);

// ---- 競合の分析 ----
const rival = (i, name, host, distanceM, rating, ratingCount, factCount) => ({ id: `cp${i}`, origin: 'ai', name, url: `https://${host}/`, distanceM, reason: '同じ町の、文具と贈り物の店', status: 'watching', lastReadAt: at('12-20 05:00'), pagesRead: 6, pagesFailed: 0, readNote: '', factCount, attributions: [], rating, ratingCount, placeId: 'p', createdBy: 'u1', createdAt: NOW });
const fact = (n, kind, text, page) => ({ id: `f${n}`, competitorId: 'cp1', period: '2026-12', kind, text, sourceUrl: `https://www.ekimae-bungu.example/${page}`, createdAt: NOW });
const REPORT = {
  id: 'rp1', period: '2026-12', changes: 2, createdBy: 'u1', createdAt: at('12-20 05:30'), themes: ['名入れのペンの選び方'], announcementIdeas: [{ text: '名入れを 1 本から、3 日で承ります', why: '近くの店は 5 本からのため' }],
  text: '### 先月から変わったこと\n\n- **駅前ぶんぐ** が、手帳の 10% 引きを始めました（12 月 31 日まで）\n- **ギフトの見本屋** が、土曜日の営業を 20 時までに延ばしました\n\n### 自社との違い\n\n| | 自社 | 駅前ぶんぐ | ギフトの見本屋 |\n|---|---|---|---|\n| 名入れ | 1 本から | 5 本から | なし |\n| 仕上がり | 3 日 | 1 週間 | — |\n| 包装 | 無料 | 110 円 | 無料 |',
};
const competitors = mount('競合の分析', '/src/Competitors.tsx', 'Competitors', null, {}, ['onColumn', 'onAnnouncement']);
await take({
  '/competitors': {
    profile: { business: '文具と贈り物の店', services: [], coverage: '', strengths: [], location: '見本県見本市', website: 'https://www.mihon-shoji.example', area: { local: true, radiusM: 3000, keyword: '文具店', reason: 'お客様の多くが市内から来ているため、近くの店を見ます' }, pagesRead: 8, pagesFailed: 0, updatedAt: NOW },
    competitors: [rival(1, '駅前ぶんぐ', 'www.ekimae-bungu.example', 420, 4.1, 86, 14), rival(2, 'ギフトの見本屋', 'www.gift-mihonya.example', 1100, 4.4, 132, 11), rival(3, '紙とペンの店 サンプル', 'www.kami-pen.example', 2300, null, null, 9)],
    job: null, lastJob: null, mapNote: '', selfRating: null, nextWatchAt: at('12-28 05:00'),
  },
  '/competitors/reports/list': { reports: [REPORT, { ...REPORT, id: 'rp0', period: '2026-11', changes: 0, createdAt: at('11-01 05:30') }], total: 2 }, '/competitors/progress': { job: null, lastJob: null, count: 3 },
  '/competitors/cp1/facts': { facts: [fact(1, 'service', '名入れ 5 本から 1 本 330 円。仕上がりは 1 週間', 'order'), fact(2, 'campaign', '手帳の 10% 引き（12 月 31 日まで）', 'news'), fact(3, 'hours', '平日 10:00〜19:00、日曜は休み', 'shop')] },
}, [
  ['cp-list', competitors, [off('.competitors-reports'), marks([[1, '.competitors-self button', '探し直す', 'bottom'], [2, '.competitors-self button', '今すぐ', 'bottom'], [3, '.competitors-self button', '自社のデータ', 'bottom'], [4, '.competitors-add input'], [5, '.competitors-table tbody button.link']])], 960],
  ['cp-facts', competitors, ["document.querySelector('.competitors-table tbody button.link').click()", wait(), off('.competitors-reports, .competitors-self, .competitors-add, .competitors-table tbody tr:nth-child(n+3), .competitors-source'), marks([[1, '.competitors-facts li'], [2, '.competitors-facts li a', '', 'after']])], 960],
  ['cp-report', competitors, [off('.competitors-self, .competitors-add, .table-scroll:has(.competitors-table), .competitors-source, .competitors > .row'), marks([[1, '.competitors-reports button', 'レポートの作成', 'after'], [2, '.competitors-report-body h3'], [3, '.competitors-themes h4', 'コラムの話題'], [4, '.competitors-themes h4', 'お知らせの案']])], 960],
]);

// ---- 補助金・助成金 ----
const subsidy = (n, name, provider, kind, fit, reason, conditions, amount, rate, deadline, status = 'new') => ({ id: `s${n}`, name, provider, kind, fit, reason, conditions, amount, rate, startOn: '2026-11-01', deadline, sourceTitle: `${name}の公募要領`, sourceUrl: 'https://hojo.example/', origin: 'jgrants', status, statusBy: null, foundAt: ago(200), updatedAt: ago(200) });
const subsidies = mount('補助金・助成金', '/src/Subsidies.tsx', 'Subsidies', null, {});
await take({
  '/subsidies': {
    items: [
      subsidy(1, '見本市 新しい店の応援補助金', '見本市 商工課', 'subsidy', 'likely', '来年 4 月に駅前へ店を出す計画に合いそうです。内装の工事と看板が対象です。', '市内で 1 年以上、事業を続けていること。工事を始める前に申請すること。', '100 万円', '2 分の 1', '2027-01-04', 'interested'),
      subsidy(2, '見本県 省エネ設備の入れ替え補助', '見本県 産業振興センター', 'subsidy', 'likely', '空調と照明の入れ替えの予定に合いそうです。', '入れ替えで使う電気が 1 割以上減ること。', '200 万円', '3 分の 1', '2027-02-26'),
      subsidy(3, '見本 働く人の学び直し助成', '見本労働局', 'grant', 'check', '従業員 12 人で、在庫の管理の研修を予定しています。', '研修の 1 か月前までに計画を出すこと。', '1 人 10 万円', '4 分の 3', '2027-03-31'),
    ], total: 3, today: '2026-12-21', profile: { industry: '文具と雑貨の小売り', region: '見本県 見本市', employees: '6〜20 人' }, interest: '新しい店・省エネ', industry: '', searchedAt: at('12-20 07:10'), searching: false, admin: true,
    contacts: [{ name: '見本県よろず支援拠点', role: '補助金の選び方と、計画の立て方の相談', url: 'https://yorozu.example/' }, { name: '見本商工会議所', role: '申請書の書き方の相談', url: '' }, { name: '見本労働局', role: '雇用関係の助成金の相談', url: 'https://roudou.example/' }],
  },
}, [
  ['sb-list', subsidies, [marks([[1, '.sbs-profile'], [2, '.sbs-bar button', '', 'bottom'], [3, '.sbs-bar .seg', '', 'after'], [4, '.sbs-name'], [5, '.sbs-actions a', '', 'after'], [6, '.sbs-actions button', '見送り', 'bottom']])], 920],
  ['sb-contacts', subsidies, ["document.querySelector('.sbs-contacts').open = true;", off('.sbs-profile, .sbs-bar, .sbs-list, .sbs > p')], 920],
]);

// ---- Web の分析 ----
const n = (value, previous, lastYear = null) => ({ value, previous, lastYear });
/** 13 か月の移り変わり（来た人・検索で押された回数）。 */
const WEB_TREND = [[1210, 540], [1150, 510], [1240, 560], [1180, 530], [1420, 640], [1510, 690], [1390, 620], [1300, 600], [1340, 640], [1290, 610], [1470, 730], [1600, 820], [1840, 980]]
  .map(([users, clicks], i) => ({ month: new Date(Date.UTC(2025, 10 + i, 1)).toISOString().slice(0, 7), users, clicks }));
/** サイトにしたこと（図の印）。 */
const WEB_EVENTS = [
  { date: '2026-03-02', kind: 'announcement', title: '新学期の名入れフェア' }, { date: '2026-08-20', kind: 'siteUpdate', title: '名入れのご注文' },
  { date: '2026-09-10', kind: 'column', title: 'ペンの選び方' }, { date: '2026-11-04', kind: 'column', title: '手帳の選び方' }, { date: '2026-11-16', kind: 'announcement', title: '年末の営業のご案内' },
];
const WEB_REPORT = {
  id: 'wr11', month: '2026-11', createdAt: at('12-03 07:00'), summary: 'サイトに来た人は 1,840 人で、10 月より 15% 増えました。「手帳」で探して来る人が増えています。', good: '手帳の選び方の記事が、検索から 210 回読まれました。', concern: '名入れのページを見た人のうち、問い合わせのページへ進んだ人が少なめです。',
  next: ['名入れのページの上のほうに、値段と日数を書く', '手帳の記事から、名入れのページへのリンクを足す'],
  figures: {
    month: '2026-11', start: '2026-11-01', end: '2026-11-30', few: false, missing: [],
    analytics: { users: n(1840, 1600), newUsers: n(1390, 1190), sessions: n(2310, 2040), pageViews: n(5480, 4900), engagementRate: n(0.58, 0.55), inquiries: { ...n(42, 35), basis: 'pages' }, sources: [{ label: '検索', sessions: 1320 }, { label: '直接', sessions: 480 }, { label: 'SNS', sessions: 260 }, { label: 'ほかのサイト', sessions: 140 }, { label: '地図', sessions: 90 }, { label: 'メール', sessions: 20 }], topPages: [{ path: '/', title: 'トップページ', views: 1420 }, { path: '/column/techo', title: '手帳の選び方', views: 690 }, { path: '/order', title: '名入れのご注文', views: 540 }], mobileShare: 0.71, regions: [] },
    search: { impressions: n(24600, 21900), clicks: n(980, 820), ctr: n(0.04, 0.037), position: n(12.4, 13.8), topQueries: [{ query: '手帳 選び方', clicks: 210, impressions: 3900 }, { query: '名入れ ペン 1本から', clicks: 96, impressions: 1100 }, { query: '見本商事', clicks: 74, impressions: 160 }], risingQueries: [{ query: '手帳 選び方', clicks: 210, previous: 88 }, { query: '名入れ ペン 1本から', clicks: 96, previous: 61 }] },
    trend: WEB_TREND,
  },
};
const finding = (id, kind, target, title, advice, o = {}) => ({ id, kind, target, title, figures: {}, advice, requestDraft: null, columnId: null, status: 'new', foundAt: at('12-21 06:00'), updatedAt: at('12-21 06:00'), ...o });
/** コラムの作成とのつなぎ（押しても何もしない）を渡す。 */
const webReview = mount('Webの分析', '/src/WebReview.tsx', 'WebReview', null, { month: null }, ['onOpen']).replace("changeKey: '',", 'columns: { open() {}, async create() {} },');
await take({
  '/web-review': {
    status: { state: 'ready', connection: null, property: { id: '1', name: '見本商事' }, siteUrl: 'https://www.mihon-shoji.example', advice: '', requestDraft: null }, latest: WEB_REPORT, events: WEB_EVENTS,
    reports: [{ id: 'wr11', month: '2026-11', summary: '', createdAt: NOW }, { id: 'wr10', month: '2026-10', summary: '', createdAt: NOW }], admin: true, checkedAt: at('12-21 06:00'), checkRequested: false, agency: { email: 'support@web-seisaku.example' },
    findings: [
      finding('wf1', 'lowCtr', '/order', '名入れのご注文', '検索の結果に 1,100 回出ていますが、押した人は少なめです。題名に「1 本から・3 日で」と入れると、選ばれやすくなります。', { requestDraft: { subject: '名入れのご注文のページの題名について', body: 'お世話になっております。\n名入れのご注文のページの題名を、次のように変えていただけますか。\n\n名入れのペン・ノート｜1 本から、3 日で仕上げます' } }),
      finding('wf2', 'missingContent', '万年筆 手入れ', '万年筆 手入れ', 'この言葉で 420 回検索に出ていますが、答える記事がありません。手入れの手順をコラムにすると、来る人が増えそうです。'),
      finding('wf3', 'fading', '/column/pen', 'ペンの選び方', 'この 3 か月で読まれた回数が、その前の半分になりました。新しい商品の名前と写真に入れ替えると、また読まれやすくなります。', { columnId: 'co9' }),
    ],
  },
}, [
  ['wr-report', webReview, ["for (const x of document.querySelector('.web-review').children) if (!x.classList.contains('web-review-report')) x.style.display = 'none';", marks([[1, '.web-review-summary'], [2, '.wr-section h3', 'お客様の流れ'], [3, '.wr-section h3', '13 か月'], [4, '.wr-section h3', 'どこから'], [5, '.wr-columns'], [6, '.web-review-points'], [7, '.web-review-report h3', '次にやること'], [8, '.web-review-figures summary']])], 960],
  ['wr-findings', webReview, ["document.querySelector('.web-review-finding details').open = true;", off('.web-review-report, .web-review > .card:has(.web-review-months)'), marks([[1, 'button', '今すぐチェック', 'after'], [2, '.web-review-finding .badge'], [3, '.web-review-finding summary'], [4, '.web-review-finding button', '制作会社に送る', 'after'], [5, '.web-review-finding:nth-child(2) button'], [6, '.web-review-finding:nth-child(3) button', '書き直し']])], 960],
]);
