/**
 * @file ヘルプの記事「プロジェクト管理」「会議室・社用車・備品」「お知らせの作成」「頼んで作る台帳と記録」に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空のデータだけを渡して撮る。台帳の中身とお知らせの 1 枚は、本物の処理が作る。API・データベース・AI には届かない。
 * 画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この 4 本だけなら `node --import tsx tools/manual-shots/help-office.mjs`。図の名前を並べれば、その図だけ撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { screenSvg } from '../../packages/core/src/announcements/screen-image.ts';
import { GUTTER, NOW, ago, json, marks, takeHelpShots, type } from './help.mjs';
import { ledgerAnswer } from './ledger-sample.mjs';
import { NOW as PROJECT_NOW, answer as projectAnswer } from './projects-sample.mjs';
import { mount } from './shots.mjs';

const wait = (ms = 700) => `await new Promise((r) => setTimeout(r, ${ms}));`;
const WIDE = { width: 900, path: '/expense-entry' };
const names = process.argv.slice(2);
/** 名前を並べられた図だけを撮る。 */
const take = async (answer, shots, now = NOW, wide = {}) => {
  const list = shots.filter(([name]) => names.length === 0 || names.includes(name));
  if (list.length > 0) await takeHelpShots(answer, list.map(([name, screen, ...steps]) => [name, screen, [GUTTER, ...steps], { ...WIDE, ...wide[name] && { width: wide[name] } }]), { now });
};

// ---- プロジェクト管理 ----
const projects = (props) => mount('プロジェクト管理', '/src/Projects.tsx', 'Projects', null, props, ['onGo']);
const OPEN = projects({ mine: false, projectId: 'p1' });
/** 見出しの文字で、その節だけを残す。 */
const only = (heading) => `{ const keep = [...document.querySelectorAll('.projects h4')].find((x) => x.textContent.trim() === '${heading}').closest('section'); [...document.querySelector('.projects-stack').children].forEach((x) => { if (x !== keep) x.style.display = 'none'; }); }`;
/** 表し方の切り替えと、その下の表だけを残す。 */
const VIEW_ONLY = "{ const seg = document.querySelector('.projects-stack > .segmented'); for (let x = seg.previousElementSibling; x; x = x.previousElementSibling) x.style.display = 'none'; document.querySelectorAll('.projects-stack > section').forEach((x) => { x.style.display = 'none'; }); }";
const scene = { written: false };
await take((r) => { if (/^\/v1\/projects\/p1$/.test(r.path)) scene.written = false; return projectAnswer(r.path, r.method, scene); }, [
  ['pj-list', projects({ mine: false, projectId: null }), marks([[1, '[role=tab]', 'プロジェクト'], [2, '.projects-new textarea'], [3, 'button', '計画を作る'], [4, 'button', '表を取り込む'], [5, '.projects-card']])],
  ['pj-plan', projects({ mine: false, projectId: null }), type('.projects-new textarea', '4 月に駅前に 2 号店を開く準備をしたい'), "click('計画を作る')", wait(), "document.querySelectorAll('.projects-cards, .projects-stack > .row:has(input[type=file]), .projects-stack > label').forEach((x) => { x.style.display = 'none'; })", type('.projects-new textarea[aria-label="答え"]', '4 月 1 日に開きたい。田中さんと鈴木さんと。費用は 300 万円まで'),
    marks([[1, '.projects-new textarea'], [2, '.projects-questions'], [3, 'textarea[aria-label="答え"]'], [4, 'button', '答えて計画を作る']])],
  ['pj-open', OPEN, "document.querySelectorAll('.projects-stack > .segmented, .projects-stack > .segmented ~ *').forEach((x) => { x.style.display = 'none'; })", marks([[1, 'button', 'ゴールを直す', 'top'], [2, '.projects-goal'], [3, '.projects-goal .projects-bar'], [4, '.projects-alert'], [5, '.projects-write']])],
  ['pj-gantt', OPEN, "click('月')", wait(300), VIEW_ONLY, marks([[1, '.projects-stack > .segmented']])],
  ['pj-board', OPEN, "click('ボード')", wait(300), VIEW_ONLY],
  ['pj-tasks', OPEN, "click('一覧', '[role=tab]')", wait(300), VIEW_ONLY],
  ['pj-partners', OPEN, only('協力者'), marks([[1, '.projects-members li'], [2, 'select[aria-label="窓口"]', '', 'top'], [3, 'button', '問い合わせる', 'top'], [4, 'input[aria-label="協力者の名前"]']])],
  ['pj-mine', projects({ mine: true, projectId: null }), marks([[1, 'textarea'], [2, 'h4', '遅れ'], [3, 'h4', '今日'], [4, '.projects-task select, .projects-task .segmented, .projects-task button.btn', '', 'left']])],
  ['pj-goal', OPEN, "click('ゴールを直す')", wait(300), "{ const f = document.querySelector('.projects-goal-form'); for (let x = f.nextElementSibling; x; x = x.nextElementSibling) x.style.display = 'none'; }", marks([[1, 'label', '終わりの姿'], [2, 'label', '期日', 'top'], [3, 'label', '会議を結ぶ言葉', 'bottom'], [4, 'button', '保存']])],
], PROJECT_NOW, { 'pj-board': 1120, 'pj-tasks': 1240, 'pj-partners': 1040 });

// ---- 予約 ----
const jst = (day, time) => new Date(`${day}T${time}:00+09:00`).toISOString();
const PEOPLE = [['u1', '田中 一郎'], ['u2', '鈴木 美咲'], ['u3', '高橋 健'], ['u4', '小川 さやか']].map(([id, name]) => ({ id, name }));
const ROOMS = [['r1', '会議室 A', 'room', 8, '3 階'], ['r2', '会議室 B', 'room', 4, '3 階'], ['r3', '社用車 1 号', 'car', 5, '裏の駐車場'], ['r4', 'プロジェクター', 'equipment', null, '総務の棚']]
  .map(([id, name, kind, capacity, location], i) => ({ id, name, kind, capacity, location, sortOrder: i, status: 'active', createdBy: 'u1', createdAt: NOW }));
const book = (n, itemId, start, end, who, purpose, day = '2026-12-21', seriesId = null) => ({ id: `b${n}`, itemId, startAt: jst(day, start), endAt: jst(day, end), purpose, userId: PEOPLE[who].id, userName: PEOPLE[who].name, calendarEventId: 'c', status: 'booked', seriesId, seriesDay: seriesId ? day : null, byHand: false, createdBy: PEOPLE[who].id, updatedBy: PEOPLE[who].id, createdAt: NOW, updatedAt: NOW });
const BOOKINGS = [
  book(1, 'r1', '09:00', '10:00', 1, '朝の打ち合わせ', '2026-12-21', 's1'), book(2, 'r1', '10:30', '12:00', 0, '見本食品さまと打ち合わせ'), book(3, 'r1', '14:00', '15:30', 2, '新しい店の相談'), book(4, 'r2', '09:30', '10:30', 3, '採用の面接'), book(5, 'r2', '13:00', '14:00', 0, '来月の売り場の相談'),
  book(6, 'r3', '09:00', '12:00', 2, '配達と集金'), book(7, 'r3', '13:30', '16:30', 1, '見本工房へ訪問'), book(8, 'r4', '10:30', '12:00', 0, '会議室 A で使う'),
  book(9, 'r1', '13:00', '14:00', 0, '来週の準備', '2026-12-23'), book(10, 'r3', '10:00', '15:00', 3, '展示会の下見', '2026-12-24'), book(11, 'r2', '10:00', '11:00', 1, '採用の面接', '2026-12-22'),
];
/** Google の会議室（`googleRoom` を入れると、会議室 A・B がつながった会社の画面になる）。 */
const G = (n) => `mihon-${n}@resource.calendar.google.com`;
const FOUND = [['a', '本社-3-大会議室', 8, 'r1'], ['b', '本社-3-小会議室', 4, null], ['c', '本社-1-応接室', 6, null]].map(([n, name, capacity, itemId]) => ({ email: G(n), name, capacity, itemId }));
const inRange = (path) => { const q = new URL(`http://x${path}`).searchParams; const [from, to] = [q.get('from'), q.get('to')]; return BOOKINGS.filter((b) => (!to || b.startAt < to) && (!from || b.endAt > from)); };
const reservationAnswer = ({ path, method }) => {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (p === '/reservations' && method === 'POST') return json({ error: '重なっています', conflict: { taken: { startAt: jst('2026-12-21', '14:00'), endAt: jst('2026-12-21', '15:30'), userName: '高橋 健' }, nextFree: { startAt: jst('2026-12-21', '15:30'), endAt: jst('2026-12-21', '16:30') }, others: [ROOMS[1]] } }, 409);
  if (p === '/reservations') return json({ items: ROOMS, reservations: inRange(path), me: 'u1', admin: true });
  if (p === '/reservations/google-rooms') return json({ state: 'ok', rooms: FOUND });
  if (p === '/reservations/mine') return json({ reservations: BOOKINGS.filter((b) => b.userId === 'u1') });
  if (p === '/reservations/series/s1') return json({ series: { id: 's1', itemId: 'r1', purpose: '朝の打ち合わせ', rule: 'weekly', weekday: 1, nth: null, startTime: '09:00', endTime: '10:00', startsOn: '2026-10-05', endsOn: null, status: 'active', ruleText: '毎週月曜 9:00〜10:00', itemName: '会議室 A', userName: '鈴木 美咲' } });
  return json({ error: `見本の答えがありません: ${p}` }, 404);
};
/** 会議室 A を Google につないだ会社。 */
const linkedAnswer = (q) => {
  const p = q.path.replace(/^\/v1/, '').split('?')[0];
  if (p === '/reservations' && q.method !== 'POST') return json({ items: ROOMS.map((r) => (r.id === 'r1' ? { ...r, googleRoom: G('a') } : r)), reservations: inRange(q.path), me: 'u1', admin: true });
  if (p === '/reservations/google-uses') return json({ state: 'ok', uses: [{ itemId: 'r1', startAt: jst('2026-12-21', '16:00'), endAt: jst('2026-12-21', '17:00') }], unseen: [], changed: false });
  return reservationAnswer(q);
};
const reservations = mount('予約', '/src/Reservations.tsx', 'Reservations', null, { userId: 'u1' });
/** 日の表の、会議室 A の 14 時の少し下を押して予約の欄を開く。 */
const OPEN_FORM = "{ const col = document.querySelector('.rsv-col'); col.setPointerCapture = () => undefined; const b = col.getBoundingClientRect(); for (const t of ['pointerdown', 'pointerup']) { col.dispatchEvent(new PointerEvent(t, { bubbles: true, button: 0, pointerId: 1, clientX: b.left + 20, clientY: b.top + 12 * 4 * 9.6 })); await new Promise((r) => setTimeout(r, 100)); } }";
await take(reservationAnswer, [
  ['rs-day', reservations, marks([[1, '.rsv-bar .seg'], [2, '.rsv-block.is-mine', '', 'top'], [3, 'button', '予約できるもの', 'top'], [4, 'h2', '自分の予約']])],
  ['rs-form', reservations, OPEN_FORM, wait(300), type('.rsv-purpose', '売り場の打ち合わせ'), "{ for (const [label, v] of [['始め', '14:30'], ['終わり', '15:30']]) { const s = document.querySelector('select[aria-label=\"' + label + '\"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, v); s.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 100)); } }", wait(200), "click('予約する')", wait(),
    "document.querySelectorAll('.rsv-bar, .rsv-day, .rsv-mine').forEach((x) => { x.style.display = 'none'; })", marks([[1, 'select[aria-label="予約するもの"]'], [2, 'select[aria-label="繰り返し"]', '', 'top'], [3, 'button', '予約する', 'top'], [4, '.rsv-conflict']])],
  ['rs-week', reservations, "click('週')", wait(), "document.querySelectorAll('.rsv-mine').forEach((x) => { x.style.display = 'none'; })"],
  ['rs-view', reservations, "document.querySelector('.rsv-block').click()", wait(), "document.querySelectorAll('.rsv-bar, .rsv-day, .rsv-mine').forEach((x) => { x.style.display = 'none'; })", marks([[1, '.rsv-detail .badge', '', 'after'], [2, 'button', '変える'], [3, 'button', 'この回だけ取り消す', 'bottom'], [4, 'button', 'これから全部', 'bottom']])],
  ['rs-repeat', reservations, "document.querySelector('.rsv-block').click()", wait(), "click('変える')", wait(300), "click('この回から後をすべて')", wait(300), "document.querySelectorAll('.rsv-bar, .rsv-day, .rsv-mine').forEach((x) => { x.style.display = 'none'; })", marks([[1, '.rsv-form .seg', '', 'after'], [2, 'select[aria-label="繰り返し"]', '', 'top'], [3, 'input[aria-label="繰り返しの終わり"]', '', 'top'], [4, 'button', '変える', 'top']])],
  ['rs-items', reservations, "click('予約できるもの')", wait(300), "document.querySelectorAll('.rsv-bar, .rsv-day, .rsv-mine').forEach((x) => { x.style.display = 'none'; })", marks([[1, 'input[aria-label="足すものの名前"]'], [2, '.rsv-items-list li, .rsv-items-list > *'], [3, 'button[role=switch]', '', 'after']])],
], NOW, { 'rs-form': 1180, 'rs-week': 1160, 'rs-repeat': 1180 });
await take(linkedAnswer, [
  ['rs-linked', reservations, "document.querySelectorAll('.rsv-mine').forEach((x) => { x.style.display = 'none'; })", marks([[1, '.rsv-block.is-google', '', 'bottom']])],
  ['rs-google', reservations, "click('予約できるもの')", wait(300), "click('Google の会議室から')", wait(), "document.querySelectorAll('.rsv-bar, .rsv-day, .rsv-mine, .rsv-items-list').forEach((x) => { x.style.display = 'none'; })", marks([[1, 'button', '切断', 'after'], [2, '.rsv-google select', '', 'top'], [3, '.rsv-google-room button', '追加', 'after'], [4, 'input[aria-label="会議室のアドレス"]']])],
], NOW, { 'rs-google': 1180 });

// ---- お知らせの作成 ----
const HOLIDAY = { headline: '年末年始の休み', period: '12 月 29 日（火）〜 1 月 4 日（月）', detail: '新年は 1 月 5 日（火）の 10 時から開けます。', note: 'どうぞよいお年をお迎えください', color: '#1f6f5c' };
const by = { createdBy: 'u1', createdByName: '田中 一郎' };
const NOTICE = {
  id: 'an1', title: '年末年始の休みのお知らせ', body: '12/29 から 1/4 まで休み。1/5 の 10 時から', startDate: '2026-12-29', endDate: '2027-01-04', publishAt: jst('2026-12-22', '09:00'), status: 'draft', channels: ['web', 'line', 'mail', 'signage'], mailContactIds: ['c1', 'c2', 'c3'], runId: null, ...by, createdAt: ago(40), updatedAt: ago(20), publishedAt: null,
  texts: {
    web: { title: '年末年始の休みのお知らせ', body: 'いつもご利用いただき、ありがとうございます。\n誠に勝手ながら、12 月 29 日（火）から 1 月 4 日（月）までお休みをいただきます。\n新年は 1 月 5 日（火）の 10 時から営業いたします。' },
    line: 'いつもありがとうございます。\n年末年始は 12/29（火）〜 1/4（月）をお休みします。\n新年は 1/5（火）の 10 時から開けます。よいお年をお迎えください。', signage: HOLIDAY,
    mail: { subject: '年末年始の休業のご案内', body: '{会社名}\n{氏名} 様\n\n平素より大変お世話になっております。見本商事です。\n12 月 29 日（火）から 1 月 4 日（月）まで休業いたします。' },
  },
};
const notice = (id, title, status, channels, start, end, at) => ({ ...NOTICE, id, title, status, channels, startDate: start, endDate: end, publishAt: null, publishedAt: at });
const RECIPIENTS = [['c1', '佐々木 由美', '見本工房', 'sasaki@kobo.example', '2026-11-12', null], ['c2', '渡辺 隆', '見本家具', 'watanabe@kagu.example', '2026-06-03', null], ['c3', '中村 恵', '', 'nakamura@mail.example', null, '2026-12-08']]
  .map(([contactId, name, company, email, exchangedOn, inquiredOn]) => ({ contactId, name, company, department: '', email, exchangedOn, inquiredOn }));
const noticeAnswer = ({ path }) => {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (p === '/announcements') return json({ items: [NOTICE, notice('an2', '手帳フェアのお知らせ', 'published', ['web', 'line', 'signage'], '2026-12-10', '2027-01-15', jst('2026-12-10', '09:00')), notice('an3', '土曜日の営業時間の変更', 'ended', ['web', 'signage'], '2026-11-01', '2026-11-30', jst('2026-10-26', '10:00'))], total: 3 });
  if (p === '/announcements/line/status') return json({ line: { followers: 186, remaining: 640 } });
  if (p === '/announcements/an1') return json({ announcement: NOTICE, outputs: [], available: { web: true, line: true, signage: true, mail: true }, wordpress: true, storeColor: '#1f6f5c' });
  if (p === '/announcements/an1/recipients') return json({ recipients: RECIPIENTS });
  if (p === '/announcements/an1/preview') return json({ id: 'an1', digest: '', problems: [], line: null, screens: ['入口', 'レジの横'], web: '', mail: null });
  if (p === '/announcements/an1/screen.png') return { status: 200, type: 'image/svg+xml', body: screenSvg(HOLIDAY) };
  return json({ error: `見本の答えがありません: ${p}` }, 404);
};
const notices = (announcementId) => mount('お知らせの作成', '/src/Announcements.tsx', 'Announcements', null, { announcementId }, ['onOpen', 'onApprovals']);
/** 出し先のタブを開き、その中だけを残す。 */
const channel = (label) => ["click('" + label + "', '.announcements-tabs button')", wait(1200), "document.querySelectorAll('.announcements > .row, .announcements-head').forEach((x) => { x.style.display = 'none'; })"];
await take(noticeAnswer, [
  ['an-list', notices(null), type('.inquiries-entry input', '年末年始の休業 12/29〜1/4'), marks([[1, '.inquiries-entry input'], [2, 'button', '作る', 'top'], [3, 'td', '年末年始'], [4, 'th', '状態', 'top']])],
  ['an-edit', notices('an1'), wait(), marks([[1, 'label', '題名'], [2, 'input[aria-labelledby="announcement-publish-at"]', '', 'after'], [3, '.announcements-head label.check'], [4, '.announcements-tabs'], [5, 'button', '承認へ進む', 'bottom']])],
  ['an-line', notices('an1'), ...channel('LINE'), marks([[1, 'label', 'LINE の文'], [2, '.announcements-line-bubble']])],
  ['an-mail', notices('an1'), ...channel('メール'), marks([[1, 'label', '本文'], [2, 'input[aria-label="宛先の頼み"]'], [3, 'input[aria-label="宛先を探す"]'], [4, '.announcements-recipients li']])],
  ['an-signage', notices('an1'), ...channel('サイネージ'), marks([[1, 'label', '見出し'], [2, '.announcements-colors'], [3, '.announcements-screen']])],
]);

// ---- 頼んで作る台帳 ----
const APPS = Object.fromEntries(JSON.parse(String((await ledgerAnswer({ path: '/v1/extension-apps', method: 'GET' })).body)).apps.map((a) => [a.id.replace('skill.', ''), a]));
const FIRST_LOAN = JSON.parse(String((await ledgerAnswer({ path: '/v1/extension-apps/skill.equipment-lending/tables/loans/records', method: 'GET' })).body)).records?.[0]?.id ?? null;
const ledger = (key, table, recordId = null) => mount(APPS[key].name, '/src/ExtensionApps.tsx', 'ExtensionApp', null, { app: APPS[key], table, recordId }, ['onOpen']);
await take(ledgerAnswer, [
  ['xa-list', ledger('equipment-lending', 'loans'), wait(), marks([[1, '.xa-tabs'], [2, 'button', '足す'], [3, '.xa-filters'], [4, '.xa-views'], [5, 'td button.link']])],
  ['xa-add', ledger('equipment-lending', 'loans'), wait(), "click('足す')", wait(300), "document.querySelectorAll('.xa-filters, .xa-views, .xa-summary, .table-scroll').forEach((x) => { x.style.display = 'none'; })", marks([[1, '.xa-form .xa-input'], [2, '.xa-form button', '足す']])],
  ['xa-record', ledger('equipment-lending', 'loans', FIRST_LOAN), wait(), "click('変えた記録')", wait(), marks([[1, 'button', '直す', 'top'], [2, '.xa-field button.link'], [3, '.xa-history']])],
  ['xa-calendar', ledger('equipment-lending', 'loans'), wait(), "click('予定表')", wait()],
  ['xa-board', ledger('repair-intake', 'tickets'), wait(), "click('かんばん')", wait()],
  ['xa-chart', ledger('repair-intake', 'tickets'), wait(), "click('グラフ')", wait()],
], NOW, { 'xa-board': 1240 });
