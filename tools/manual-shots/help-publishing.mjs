/**
 * @file ヘルプの記事「コラムの作成」「サイトの更新」「販促物の作成」に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空のデータだけを渡して撮る。カバー・紙芝居・チラシの絵は、本物の組み版の部品で作る
 * （手で書いた絵が、本物の作りと食い違わないように）。API・データベース・AI には届かない。
 * 画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この 3 本だけなら `node --import tsx tools/manual-shots/help-publishing.mjs`。図の名前を並べれば、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { renderCover, renderSvgPng } from '../../packages/core/src/columns/cover.ts';
import { previewPng } from '../../packages/core/src/print-designs/render.ts';
import { layout } from '../../packages/core/src/print-designs/templates.ts';
import { GUTTER, NOW, ago, json, marks, takeHelpShots, type } from './help.mjs';
import { mount } from './shots.mjs';

const wait = (ms = 700) => `await new Promise((r) => setTimeout(r, ${ms}));`;
const at = (s) => new Date(`2026-${s.replace(' ', 'T')}:00+09:00`).toISOString();
const names = process.argv.slice(2);
/** 名前を並べられた図だけを撮る。`answer` は、要求の道から答えを返す。 */
const take = async (answer, shots) => {
  const list = shots.filter(([name]) => names.length === 0 || names.includes(name));
  if (list.length > 0) await takeHelpShots(({ path }) => answer(path.replace(/^\/v1/, '').split('?')[0]) ?? json({ error: `見本の答えがありません: ${path}` }, 404),
    list.map(([name, screen, steps, width = 900]) => [name, screen, [GUTTER, wait(900), ...steps], { width, path: '/expense-entry' }]));
};
/** 図に要らない部分を、選び方で消す。 */
const off = (sel) => `document.querySelectorAll(${JSON.stringify(sel)}).forEach((x) => { x.style.display = 'none'; });`;
/** 印の付いた子だけを残して、ほかの子を消す（`:has()` で書けない並びのため）。 */
const only = (parent, ...keep) => `for (const x of document.querySelector(${JSON.stringify(parent)}).children) if (!${JSON.stringify(keep)}.some((s) => x.matches(s) || x.querySelector(s))) x.style.display = 'none';`;
/** PNG を、道具が返せる形（SVG に包む）にする。 */
const png = (bytes, w, h) => ({ status: 200, type: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image width="${w}" height="${h}" href="data:image/png;base64,${Buffer.from(bytes).toString('base64')}"/></svg>` });
/** 机の上のノートとペンの絵（コラムとチラシで使う）。 */
const desk = (ground, main, sub) => {
  const book = (x, y, w, h, color, turn) => `<g transform="translate(${x} ${y}) rotate(${turn})"><rect x="8" y="12" width="${w}" height="${h}" rx="14" fill="#0002"/><rect width="${w}" height="${h}" rx="14" fill="${color}"/><rect x="26" width="10" height="${h}" fill="#fff5"/><rect x="${w * 0.32}" y="${h * 0.2}" width="${w * 0.46}" height="${h * 0.16}" rx="6" fill="#fffd"/></g>`;
  const pen = (x, y, color, turn) => `<g transform="translate(${x} ${y}) rotate(${turn})"><rect width="30" height="350" rx="14" fill="${color}"/><path d="M2 350h26l-13 62z" fill="#e8c9a0"/><rect width="30" height="44" rx="14" fill="#fff8"/></g>`;
  const bytes = renderSvgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900"><rect width="1200" height="900" fill="${ground}"/><circle cx="1010" cy="170" r="250" fill="#fff6"/><circle cx="150" cy="790" r="210" fill="#fff5"/>${book(170, 210, 330, 460, main, -8)}${book(470, 290, 300, 420, sub, 5)}${pen(860, 250, main, 14)}${pen(960, 270, '#e0a030', 24)}</svg>`, 1200);
  return { bytes, url: `data:image/png;base64,${Buffer.from(bytes).toString('base64')}` };
};
const WARM = desk('#fbe3d0', '#c2483a', '#2f6f73');
const COOL = desk('#dcebe6', '#1f6f5c', '#d98f4e');
const by = { createdBy: 'u2', createdByName: '鈴木 美咲' };

// ---- コラムの作成 ----
const TITLE = '続けられる手帳の選び方｜書く量と持ち歩き方で決める';
const column = (id, title, status, min, o = {}) => ({ id, theme: title, memo: '', status, currentVersion: 1, title, reviewCount: 0, submittedVersion: null, runId: null, wpEditUrl: null, failure: null, plannedFor: null, publishAt: null, ...by, createdAt: ago(min), updatedAt: ago(min), ...o });
const COLUMN = column('co1', TITLE, 'draft', 30, { theme: '手帳の選び方', currentVersion: 2, reviewCount: 2, plannedFor: '2026-12-24', publishAt: at('12-24 09:00') });
const version = (n, o = {}) => ({
  version: n, title: TITLE, titles: [TITLE, '春まで続く手帳の選び方', '手帳が続かない人のための、3 つの選び方'], description: '手帳が続かない理由と、書く量・持ち歩き方からの選び方を、文具店がお伝えします。',
  body: '新しい手帳を買っても、春には書かなくなっている。そんな声を、店頭でよくうかがいます。\n\n## 書く量で選ぶ\n\n- 予定だけなら、1 か月が見開きの形\n- やることも書くなら、1 週間が見開きの形\n\n## 持ち歩き方で選ぶ\n\n外で開くことが多い方には、ポケットに入る大きさが向いています。',
  sns: { short: '手帳が続かない方へ。書く量で選ぶと、春まで続きます。', long: '手帳を買っても、春には書かなくなっていませんか。書く量と持ち歩き方から選ぶこつを、文具店がお伝えします。' }, sources: [{ title: '手帳の使い方の調査', url: 'https://chosa.example/techo' }],
  review: [
    { quote: 'かならず続きます', reason: '効き目の言い切りです。人によって違うので、言い方を弱めると安心です', suggestion: '続けやすくなります', by: 'ai', kind: 'expression' },
    { quote: 'よくうかがいます', reason: '店頭で聞いた話を 1 つ足すと、もっと身近になります', suggestion: '', by: 'ai', kind: 'readability' },
  ],
  origin: 'rewrite', ...by, createdAt: ago(30), cover: { fileId: `cv${n}`, kind: 'ai', pattern: null, photoId: null, alt: '机の上の手帳とペン', aiAttempts: 1, note: '' }, ...o,
});
const theme = (id, source, text, why, o = {}) => ({ id, theme: text, why, source, columnId: null, sourceTitle: '', sourceUrl: '', status: 'open', createdAt: ago(200), ...o });
const COLUMNS = {
  columns: [COLUMN, column('co2', '名入れのペンの選び方', 'awaiting', 60 * 20), column('co3', '冬の贈り物に、文具を選ぶ 3 つの理由', 'scheduled', 60 * 50, { publishAt: at('12-28 09:00') }), column('co4', 'ノートの紙の違いと、書き心地', 'placed', 60 * 24 * 12)], total: 4, wordpress: null, pageUrl: null,
  themes: [
    theme('t1', 'season', '新学期の文具を、早めにそろえるこつ', '1 月の終わりから、入園と入学の準備が始まるため'),
    theme('t2', 'question', '名入れは何文字まで入りますか？', 'この 3 か月で 6 件の質問があったため'),
    theme('t3', 'news', '筆記具の回収の取り組みが広がっています', '店でも回収の箱を置けるため', { sourceTitle: '筆記具の回収', sourceUrl: 'https://news.example/' }),
    theme('t4', 'rewrite', 'ペンの選び方', '読まれた回数が、3 か月で半分になったため', { columnId: 'co9' }),
  ],
  plan: [{ date: '2026-12-24', columnId: 'co1', title: TITLE, status: 'draft' }, { date: '2027-01-14', columnId: null, title: '', status: null }, { date: '2027-01-28', columnId: null, title: '', status: null }],
};
const SCENES = [['手帳は「書く量」で選ぶ', COOL], ['予定だけなら 1 か月の見開き', WARM], ['店頭で書き比べできます', desk('#e6e4f2', '#4a4a8c', '#c98a3a')]];
const signageSet = { id: 'cs1', columnId: 'co1', kind: 'image', status: 'ready', scenes: SCENES.map(([caption]) => ({ caption, picture: '' })), outputs: SCENES.map((_, index) => ({ orientation: 'landscape', index, fileId: `s${index}`, kind: 'image' })), note: '', error: null, runId: null, screenIds: [], publishUntil: null, createdBy: 'u2', createdAt: ago(12), updatedAt: ago(10), videoSeconds: null, imageStyle: 'illustration', voice: null, bgm: null };
const columnAnswer = (p) => {
  if (p === '/columns') return json(COLUMNS);
  // サイネージの欄は、承認したコラムにだけ出る（co5）
  if (p === '/columns/co1' || p === '/columns/co5') return json({ column: p.endsWith('5') ? { ...COLUMN, id: 'co5', status: 'approved' } : COLUMN, versions: [version(2), version(1, { review: [], origin: 'ai', createdAt: ago(300) })], wordpress: { siteUrl: 'https://www.mihon-shoji.example', username: 'editor' }, webMetrics: null, publicUrl: null });
  if (p.startsWith('/columns/signage/cs1/files/')) { const [caption, { bytes }] = SCENES[Number(p.at(-1))]; return png(renderCover({ title: caption, background: { kind: 'image', image: { bytes, mimeType: 'image/png' } } }), 1200, 630); }
  if (/^\/columns\/co\d\/signage$/.test(p)) return json({ usable: true, reason: null, sets: [signageSet], narrated: { usable: true, reason: null, bgm: [{ id: 'calm', label: '穏やか' }] } });
  if (/^\/columns\/co\d\//.test(p)) return png(renderCover({ title: TITLE, background: { kind: 'image', image: { bytes: (p.includes('1/cover') && p.includes('versions') ? WARM : COOL).bytes, mimeType: 'image/png' } } }), 1200, 630);
  return null;
};
const columns = (columnId) => mount('コラムの作成', '/src/Columns.tsx', 'Columns', null, { columnId }, ['onOpen', 'onApprovals']);
await take(columnAnswer, [
  ['wc-themes', columns(null), [marks([[1, '.cards-toolbar button', 'コラムを書く'], [2, '.cards-toolbar button', 'テーマ案', 'after'], [3, '.ct-source .badge'], [4, '.ct-actions .btn.ghost', '', 'after'], [5, '.columns-plan h3'], [6, '.columns-list tbody button']])], 1000],
  ['wc-new', columns(null), ["click('コラムを書く')", wait(300), type('.columns-new input', '手帳の選び方'), type('.columns-new textarea', '店頭では「続かない」という相談が多いです。書く量で選ぶことをおすすめしています。画像は、明るい水彩画のようにしてください。'), only('.columns', '.cards-toolbar', '.columns-new'), marks([[1, '.columns-new input'], [2, '.columns-new textarea'], [3, '.columns-new button', '書く', 'bottom']])]],
  ['wc-cover', columns('co1'), [only('.columns', '.cards-toolbar', '.columns-publish', '.columns-cover'), off('.columns-tabs'), marks([[1, '.columns-publish'], [2, '.columns-cover img, .columns-cover-empty'], [3, '.columns-cover-side select', '', 'after'], [4, '.columns-cover-side button', '画像を再作成', 'after'], [5, '.columns-cover-side button', 'ファイル', 'after']])], 960],
  ['wc-edit', columns('co1'), [off('.cards-toolbar, .columns-publish, .columns-cover, .columns-review, .columns-signage, .columns-rewrite, .columns h3'), marks([[1, '.columns-tabs button', 'プレビュー', 'after'], [2, '.columns-edit .link'], [3, '.columns-edit textarea'], [4, '.columns-edit button', '短い', 'top'], [5, '.columns-edit button', '保存', 'after']])], 960],
  ['wc-review', columns('co1'), [off('.cards-toolbar, .columns-publish, .columns-cover, .columns-tabs, .columns-edit, .columns-signage'), marks([[1, '.columns-review li'], [2, '.columns-review button', '', 'after'], [3, '.columns-rewrite input'], [4, 'button', '承認へ進む', 'after'], [5, 'button', '版（']])], 960],
  ['wc-signage', columns('co5'), [off('.cards-toolbar, .columns-publish, .columns-cover, .columns-tabs, .columns-edit, .columns-rewrite, .columns-review'), "for (const x of document.querySelectorAll('.columns h3')) if (!x.closest('.columns-signage')) x.style.display = 'none';", "for (const b of document.querySelectorAll('.columns > .row')) b.style.display = 'none';", marks([[1, '.columns-make-style select', '', 'after'], [2, '.columns-make-card button', '', 'after'], [3, '.columns-make-card:nth-child(2) button', '', 'after'], [4, '.columns-make-card:nth-child(3) button', '', 'after'], [5, '.columns-signage-set button', '素材に登録', 'top']])], 960],
]);

// ---- サイトの更新 ----
const edit = (id, status, request, day, pages, o = {}) => ({ id, status, request, requestedBy: 'u1', revertOf: null, terms: [], actions: [], createdAt: at(day), appliedAt: status === 'awaiting' ? null : at(day), revertible: status === 'applied', purged: false, account: { kind: 'company', username: 'editor' }, pages, ...o });
const page = (title, path, before, after) => ({ kind: 'pages', wpId: path, title, link: `https://www.mihon-shoji.example/${path}`, newTitle: null, changes: [{ before, after }], result: 'applied', reason: '' });
const EDITS = [
  edit('se1', 'applied', '土曜日の営業時間を、18 時までに直して。載っている所は全部', '12-21 09:40', [page('店舗のご案内', 'shop', '土曜日 10:00〜19:00', '土曜日 10:00〜18:00'), page('よくあるご質問', 'faq', '土曜日は夜 7 時まで開いています。', '土曜日は夕方 6 時まで開いています。')]),
  edit('se2', 'awaiting', '年末年始の休みのお知らせの記事を作って、アイキャッチも付けて', '12-21 09:10', [], { actions: [{ kind: 'create', text: '記事「年末年始のお休み」を作る', link: '', result: 'pending', reason: '' }] }),
  edit('se3', 'applied', '採用のページの締め切りを 1 月 15 日に', '12-14 11:20', [page('採用のご案内', 'recruit', '12 月 20 日', '1 月 15 日')]),
];
const SITE = { connected: true, siteUrl: 'https://www.mihon-shoji.example', name: '見本商事', description: '文具と贈り物の店', account: { kind: 'company', username: 'editor', displayName: '見本商事 編集', roles: ['編集者'] }, missing: [], problem: null, types: [{ name: '投稿', restBase: 'posts' }, { name: '固定ページ', restBase: 'pages' }] };
const siteUpdates = mount('サイトの更新', '/src/SiteUpdates.tsx', 'SiteUpdates', null, {});
await take((p) => ({ '/site-updates': json({ items: EDITS, total: EDITS.length }), '/site-updates/site': json(SITE), '/site-updates/mcp-sites': json({ items: [], rest: true }) })[p], [
  ['su-list', siteUpdates, ["document.querySelector('.site-edit button.link').click()", wait(300), marks([[1, '.site-card strong, .site-card .row'], [2, '.site-edit button.link'], [3, '.site-edit .badge', '', 'top'], [4, '.site-edit-changes'], [5, '.site-edit button', '元に戻す', 'after']])]],
]);

// ---- 販促物の作成 ----
const SALE = { headline: '新春 文具の福袋', sub: '毎年ご好評の福袋を、今年もご用意しました', body: 'ノート・ペン・手帳など 6 点入り\n名入れの引換券つき\nおひとり様 2 袋まで', period: '1 月 5 日（火）〜 1 月 15 日（金）', price: '3,300 円', note: '価格は税込です', qrUrl: '', pieces: [] };
const SHOP = { name: '見本商事', address: '見本県見本市見本町 1-2-3', phone: '03-0000-0000', website: 'www.mihon-shoji.example' };
const draw = (size, template, color, palette, copy, picture, w, h) => png(previewPng(layout({ size, template, color, palette, headlineScale: 1, copy, image: picture?.url ?? null, logo: null, qr: null, company: SHOP })[0], size), w, h);
const FLYERS = [['band', '#a63a2e', 0, WARM], ['photo-top', '#1f6f5c', 1, COOL], ['split', '#1d4f8c', 0, WARM]];
const printVersion = (no, o = {}) => ({ id: `pv${no}`, designId: 'pd1', no, proposal: no < 4, template: FLYERS[(no - 1) % 3][0], palette: 0, color: '', headlineScale: 1, copy: SALE, image: 'photo', aiImage: false, checks: [], instruction: '', createdBy: 'u2', createdAt: ago(20 - no), ...o });
const design = (id, title, kind, state, o = {}) => ({ id, title, kind, size: 'A4', currentVersionId: 'pv1', postFrom: null, postTo: null, place: '', removedAt: null, request: '', remadeFrom: null, ...by, createdAt: ago(60), updatedAt: ago(40), signage: { state: 'none', screens: [], at: null }, canva: null, state, ...o });
const CHOSEN = design('pd2', '新春の福袋のチラシ', 'flyer', 'upcoming', { currentVersionId: 'pv4', postFrom: '2027-01-05', postTo: '2027-01-15', place: '入口' });
const LIST = [CHOSEN, design('pd3', '手帳フェアのポスター', 'poster', 'posted', { postFrom: '2026-12-01', postTo: '2026-12-31', place: '入口', signage: { state: 'on', screens: ['入口'], at: null } }), design('pd4', '名入れの受付のご案内', 'notice', 'posted', { postFrom: '2026-11-01', place: 'レジ横' }), design('pd5', '秋の文具まつりのチラシ', 'flyer', 'ended', { postFrom: '2026-10-01', postTo: '2026-10-15', place: '入口' })];
const COPIES = { pd2: [SALE, 1], pd3: [{ ...SALE, headline: '来年の手帳フェア', sub: '書き比べて選べます', body: '国内外の 120 種類\n名入れは 1 本から', period: '12 月 31 日（木）まで', price: '', note: '' }, 0], pd4: [{ ...SALE, headline: '名入れ、承ります', sub: 'ペン 1 本から、3 日で仕上げます', body: '受付は 2 階です', period: '', price: '1 本 330 円', note: '' }, 2], pd5: [{ ...SALE, headline: '秋の文具まつり', sub: '人気のノートが勢ぞろい', body: 'くじ引きもあります', period: '10 月 1 日〜 15 日', price: '全品 10% オフ', note: '' }, 0] };
const printAnswer = (p) => {
  if (p === '/print-designs') return json({ items: LIST, total: LIST.length, counts: { draft: 0, upcoming: 1, posted: 2, ended: 1, removed: 0 }, today: '2026-12-21', admin: true, drive: true });
  if (p === '/print-designs/pd1') return json({ state: 'draft', links: { signage: true, announcements: true, drive: true, canva: 'off' }, design: { ...design('pd1', '新春の福袋のチラシ', 'flyer', 'draft'), currentVersionId: null }, versions: [printVersion(1), printVersion(2), printVersion(3)] });
  if (p === '/print-designs/pd2') return json({
    state: 'upcoming', links: { signage: true, announcements: true, drive: true, canva: 'ready' }, design: CHOSEN,
    versions: [printVersion(4, { template: 'photo-top', instruction: '見出しをもっと大きく', checks: [{ kind: 'law', message: '「毎年ご好評」の根拠を確かめてください' }] }), printVersion(3), printVersion(2), printVersion(1)].map((v) => ({ ...v, designId: 'pd2' })),
  });
  const m = /^\/print-designs\/(pd\d)\/(?:versions\/pv(\d)|thumb)/.exec(p);
  if (!m) return null;
  const [copy, i] = m[1] === 'pd1' ? [SALE, Number(m[2]) - 1] : COPIES[m[1]];
  const [template, color, palette, picture] = FLYERS[i];
  return draw('A4', template, color, palette, copy, picture, 794, 1123);
};
const prints = (designId) => mount('販促物の作成', '/src/PrintDesigns.tsx', 'PrintDesigns', null, { designId }, ['onOpen', 'onAnnouncement']);
await take(printAnswer, [
  ['pr-list', prints(null), [type('.prd-create textarea', '新春の福袋のチラシを A4 で。1/5〜15、3,300 円、ノート・ペン・手帳など 6 点入り'), marks([[1, '.prd-create textarea'], [2, '.prd-create select', '', 'top'], [3, '.prd-create button', '写真を使う', 'top'], [4, '.prd-create button', '案を作る', 'top'], [5, '.prd .seg'], [6, '.prd-tile']])], 980],
  ['pr-proposals', prints('pd1'), [off('.prd-versions, .prd-foot, .back-button:last-of-type'), marks([[1, '.prd-proposals li .btn', '', 'top']])], 980],
  ['pr-detail', prints('pd2'), ["document.querySelector('.prd-copy').open = false;", marks([[1, '.prd-checks li'], [2, '.prd-revise textarea'], [3, '.prd-downloads button', 'PDF'], [4, '.prd-links button'], [5, '.prd-copy summary'], [6, '.prd-post input'], [7, '.prd-remake summary'], [8, '.prd-versions summary']])], 1040],
]);
