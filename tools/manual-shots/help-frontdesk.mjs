/**
 * @file ヘルプの記事「受付」「サイネージ」「ナレッジの整理」に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空のデータだけを渡して撮る。受付の端末のカメラと声の通信は、この道具の中の作りものに差し替える。API・データベース・AI には届かない。
 * 画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この 3 本だけなら `node --import tsx tools/manual-shots/help-frontdesk.mjs`。図の名前を並べれば、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import QRCode from 'qrcode';
import { screenSvg } from '../../packages/core/src/announcements/screen-image.ts';
import { GUTTER, NOW, ago, json, marks, phones, takeHelpShots, type } from './help.mjs';
import { mount } from './shots.mjs';

const wait = (ms = 700) => `await new Promise((r) => setTimeout(r, ${ms}));`;
const svg = (body) => ({ status: 200, type: 'image/svg+xml', body });
/** 日本時間の日時（`at('12-21 14:00')`。2026 年）。 */
const at = (s) => new Date(`2026-${s.replace(' ', 'T')}:00+09:00`).toISOString();
const names = process.argv.slice(2);
/** 名前を並べられた図だけを撮る。 */
const take = async (answer, shots, now = NOW) => {
  const list = shots.filter(([name]) => names.length === 0 || names.includes(name));
  if (list.length > 0) await takeHelpShots(answer, list, { now });
};
/** 部品だけを出して撮る 1 枚。 */
const part = (name, screen, steps, width = 900) => [name, screen, [GUTTER, ...steps], { width, path: '/expense-entry' }];
/** 図に要らない部分を、選び方で消す。 */
const off = (sel) => `document.querySelectorAll(${JSON.stringify(sel)}).forEach((x) => { x.style.display = 'none'; });`;
const PEOPLE = [['u1', '田中 一郎'], ['u2', '鈴木 美咲'], ['u3', '高橋 健'], ['u4', '小川 さやか']].map(([id, name]) => ({ id, name }));

// ---- 受付 ----
const visit = (id, startAt, visitorCompany, visitorName, partySize, host, o = {}) => ({
  id, startAt: at(`12-21 ${startAt}`), visitorCompany, visitorName, visitorReading: '', visitorEmail: '', partySize, hostUserIds: [PEOPLE[host].id], hostNames: [PEOPLE[host].name], instruction: '', source: 'manual',
  calendarEventId: null, note: '', code: '482915', status: 'expected', arrivedAt: null, createdBy: 'u1', createdAt: ago(900), checkinId: null, outcome: null, ...o,
});
const VISITS = [
  visit('v1', '10:00', '見本工房', '佐々木 由美', 1, 1, { status: 'arrived', arrivedAt: at('12-21 09:56'), checkinId: 'c1', outcome: 'handled', source: 'calendar' }),
  visit('v2', '14:00', '見本食品', '小林 由美', 2, 0, { instruction: '会議室 A に案内' }), visit('v3', '16:30', '見本印刷', '中村 悟', 1, 2),
];
const checkin = (id, arrivedAt, visitorCompany, visitorName, host, purpose, outcome, o = {}) => ({
  id, visitId: null, arrivedAt: at(arrivedAt), visitorCompany, visitorName, partySize: 1, hostUserIds: host === null ? [] : [PEOPLE[host].id], hostNames: host === null ? [] : [PEOPLE[host].name], purpose, summary: '', via: 'kiosk',
  outcome, response: null, notifiedUserIds: ['u1'], escalatedAt: null, createdBy: null, deviceId: 'd1', transcript: null, leftAt: null, responderName: null, visitStartAt: null, instruction: '', ...o,
});
const CHECKINS = [
  checkin('c1', '12-21 09:56', '見本工房', '佐々木 由美', 1, 'appointment', 'handled'), checkin('c2', '12-18 15:20', '見本運輸', '', null, 'delivery', 'handled', { summary: '荷物を 2 つ届けに' }),
  checkin('c3', '12-18 11:05', '見本電機', '伊藤 誠', 2, 'noAppointment', 'waiting', { summary: '新しい製品の案内' }), checkin('c4', '12-17 13:58', '見本食品', '小林 由美', 0, 'appointment', 'handled', { leftAt: at('12-17 15:05') }),
  checkin('c5', '12-16 10:12', '', '山本', 3, 'noAppointment', 'declined', { summary: '伝言: 後日あらためて電話する' }),
];
const REPLY = checkin('c9', '12-21 10:28', '見本食品', '小林 由美', 0, 'appointment', 'pending', {
  partySize: 2, visitStartAt: at('12-21 10:30'), instruction: '会議室 A に案内',
  transcript: [{ who: 'receptionist', text: 'いらっしゃいませ。QR コードをお持ちでしたら、画面の上のカメラにかざしてください。' }, { who: 'visitor', text: '見本食品の小林です。田中さんと 10 時半に。' }, { who: 'receptionist', text: '小林様、お待ちしておりました。田中にお知らせします。' }],
});
const SETTINGS = { enabled: true, fallbackUserIds: ['u4'], guidance: { waiting: '1 階のロビー', directions: '会議室 A は、エレベーターで 3 階へ上がって右手です', fallback: '総務の者が参ります。おかけになってお待ちください', extension: '100 番（受付の横の電話から）' }, retentionDays: 365, voice: '', speakingStyle: '明るく、ゆっくり', dailyVoiceLimit: 200, persona: 'vrm1', imageFileId: null, language: 'ja', farewell: true };
const SUMMARY = {
  month: '2026-11', count: 38, people: 61, previousCount: 31, replyMinutes: 2, noResponse: 2, stayMinutes: 65,
  months: [['2026-05', 22], ['2026-06', 27], ['2026-07', 30], ['2026-08', 19], ['2026-09', 33], ['2026-10', 31], ['2026-11', 38], ['2026-12', 24]].map(([month, count]) => ({ month, count, people: Math.round(count * 1.6), partial: false })),
  purposes: [{ purpose: 'appointment', count: 21 }, { purpose: 'delivery', count: 9 }, { purpose: 'noAppointment', count: 6 }, { purpose: 'other', count: 2 }],
  weekdays: [0, 6, 9, 8, 11, 4, 0], hours: Array.from({ length: 24 }, (_, h) => ({ 9: 3, 10: 9, 11: 5, 13: 6, 14: 8, 15: 4, 16: 3 })[h] ?? 0),
  hosts: [{ name: '田中 一郎', count: 14 }, { name: '鈴木 美咲', count: 9 }, { name: '高橋 健', count: 5 }],
  companies: [{ name: '見本食品', count: 6 }, { name: '見本運輸', count: 5 }, { name: '見本工房', count: 3 }, { name: '見本電機', count: 2 }],
};
const device = (id, name, role) => ({ id, name, role, lastSeenAt: ago(1), online: true, drawingIssue: null, registeredAt: ago(60 * 24 * 30) });
const receptionAnswer = async ({ path }) => {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (p === '/reception') return json({ desk: true, settings: SETTINGS, farewell: true, people: PEOPLE, fallback: [PEOPLE[3]], me: 'u1' });
  if (p === '/reception/visits') return json({ visits: VISITS });
  if (p.endsWith('/qr.svg')) return svg(await QRCode.toString('https://m2office.mihon-shoji.example/reception/invite/sample', { type: 'svg', margin: 0 }));
  if (p.endsWith('/invite')) return json({ visit: VISITS[1], url: 'https://m2office.mihon-shoji.example/reception/invite/sample', code: '482915' });
  if (p === '/reception/checkins') return json({ checkins: CHECKINS, total: CHECKINS.length });
  if (p === '/reception/checkins/c9') return json({ checkin: REPLY, farewell: true });
  if (p === '/reception/summary') return json({ summary: SUMMARY });
  if (p === '/reception/devices') return json({ devices: [device('d1', '1 階の入口', 'visitor'), device('d2', '裏口', 'both')], badgeAllowed: true });
  // 受付の端末
  if (p === '/reception-kiosk/pairings') return json({ code: '482915' });
  if (p === '/reception-kiosk/pairings/poll') return json({ status: 'registered', key: 'sample' });
  if (p === '/reception-kiosk/state') return json({ deviceName: '1 階の入口', role: 'visitor', companyName: '見本商事株式会社', logo: null, fallback: '', extension: '', language: 'ja', farewell: true, voice: { available: true }, persona: 'vrm1', image: null, colors: null });
  return json({ ok: true });
};
/** 受付の端末のカメラ・マイクと、受付係の声の通信の作りもの。 */
const FAKE_DEVICES = `
const c = document.createElement('canvas'); c.width = 640; c.height = 480; const g = c.getContext('2d');
const paint = () => { g.fillStyle = '#d5e0dd'; g.fillRect(0, 0, 640, 480); g.fillStyle = '#8fa8a2'; g.beginPath(); g.arc(320, 215, 78, 0, 7); g.fill(); g.beginPath(); g.ellipse(320, 470, 165, 150, 0, 0, 7); g.fill(); };
paint(); setInterval(paint, 200);
navigator.mediaDevices.getUserMedia = async () => new MediaStream([...c.captureStream(5).getTracks(), ...new AudioContext().createMediaStreamDestination().stream.getTracks()]);
const Real = window.WebSocket;
window.WebSocket = class extends EventTarget { constructor(url, p) { super(); if (!String(url).includes('reception-kiosk')) return new Real(url, p); this.readyState = 1; const say = (m) => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(m) }));
  setTimeout(() => { say({ type: 'reply', text: '小林様、お待ちしておりました。田中にお知らせしました。' }); say({ type: 'heard', text: '見本食品の小林です。田中さんと 2 時に。' }); }, 300); } send() {} close() {} };
window.WebSocket.OPEN = 1;`;
const reception = (tab) => mount('受付', '/src/Reception.tsx', 'Reception', tab, { changeKey: '' }, ['onOpenCheckin']);
const reply = mount('返事', '/src/Reception.tsx', 'ReceptionReply', null, { id: 'c9' });
await take(receptionAnswer, [
  part('rc-visits', reception(null), [wait(), marks([[1, '.rcp-tabs'], [2, 'button', '予定を入れる', 'top'], [3, 'button', '約束の無い来訪', 'top'], [4, '.rcp-list li:nth-child(2) .rcp-time'], [5, '.rcp-list li:nth-child(2) .rcp-actions button', '来たことを知らせる'], [6, '.rcp-list li:nth-child(2) .rcp-actions button:last-child', '', 'after']])]),
  part('rc-form', reception(null), [wait(), "click('予定を入れる')", wait(300), type('.rcp-grid label:nth-child(4) input', '見本食品'), type('.rcp-grid label:nth-child(5) input', '小林 由美'), type('.rcp-form > label input', '会議室 A に案内'), off('.rcp-tabs, .rcp-bar, .rcp-list'),
    marks([[1, '.rcp-grid label'], [2, '.rcp-grid label:nth-child(5)'], [3, '.rcp-field'], [4, '.rcp-form > label'], [5, '.rcp-form button.btn', '保存']])]),
  part('rc-qr', reception(null), [wait(), "document.querySelector('.rcp-list li:nth-child(2) .rcp-actions button:nth-child(2)').click()", wait(), off('.rcp-tabs, .rcp-bar, .rcp-list li:nth-child(1), .rcp-list li:nth-child(3)'), marks([[1, '.rcp-qr img, .rcp-qr svg'], [2, '.rcp-code', '', 'right'], [3, '.rcp-qr input', '', 'after']])]),
  ['rc-kiosk', '', [FAKE_DEVICES, "for (let i = 0; i < 60 && !document.querySelector('.rk-big'); i++) await new Promise((r) => setTimeout(r, 200)); document.querySelector('.rk-big').click()", wait(6000), "click('日本語')", wait(2500),
    marks([[1, '.rk-qr-spot'], [2, '.rk-captions'], [3, '.rk-call']])], { path: '/reception/kiosk', width: 1100, height: 700 }],
  part('rc-reply', reply, [wait(), "document.querySelector('.rcp-transcript').open = true;", marks([[1, '.rcp-reply .card'], [2, '.rcp-reply > label'], [3, '.rcp-answers'], [4, '.rcp-transcript summary']])]),
  part('rc-records', reception('records'), [wait(), off('.rcp-tabs'), marks([[1, 'input[type=search]'], [2, 'td button.link', '見本工房'], [3, 'td .badge', '', 'after'], [4, '.rcp-bar button', 'いま社内', 'top'], [5, '.rcp-bar button', 'CSV', 'after']])]),
  part('rc-summary', reception('summary'), [wait(), off('.rcp-tabs'), marks([[1, '.rcs h3', '月ごと'], [2, '.rcs h3', '2026 年'], [3, '.rcs h3', '曜日'], [4, '.rcs h3', '用件']])]),
  part('rc-devices', reception('settings'), [wait(), off('.rcp-tabs, .rcp-form:not(.rcp-devices)'), "{ const w = document.createTreeWalker(document.querySelector('.rcp-devices'), 4); while (w.nextNode()) w.currentNode.nodeValue = w.currentNode.nodeValue.replace(location.origin, 'https://m2office.mihon-shoji.example'); }", marks([[1, '.rcp-devices button', 'QR', 'top'], [2, 'select[aria-label="端末の役割"]', '', 'top'], [3, 'input[aria-label="端末の番号"]'], [4, '.rcp-devices button', '掲示', 'top']])]),
  part('rc-settings', reception('settings'), [wait(1500), off('.rcp-tabs, .rcp-devices'), marks([[1, '.rcp-form:not(.rcp-devices) .rcp-field'], [2, 'label', 'お待ちいただく場所'], [3, '.rcp-personas'], [4, 'label[for="rcp-voice"]'], [5, '.rcp-numbers']])]),
]);

// ---- サイネージ ----
const SCREENS = [
  ['冬の贈り物', { headline: '冬の贈り物', period: '12 月 25 日（金）まで', detail: '包装と名入れを、無料で承ります。', note: 'レジでお声がけください', color: '#a63a2e' }],
  ['手帳フェア', { headline: '2027 年の手帳', period: '1 月 15 日（金）まで', detail: '30 種類をそろえました。', note: '2 階の売り場へどうぞ', color: '#1d4f8c' }],
  ['年末年始の休み', { headline: '年末年始の休み', period: '12 月 29 日（火）〜 1 月 4 日（月）', detail: '新年は 1 月 5 日（火）の 10 時から開けます。', note: 'どうぞよいお年をお迎えください', color: null }],
  ['名入れのご案内', { headline: '名入れ 3 日で', period: 'ペン・ノート・手帳', detail: '1 点から承ります。', note: '受付はレジで', color: '#6b4a8c' }],
];
const ASSETS = SCREENS.map(([name], i) => ({ id: `as${i}`, kind: 'image', name, mime: 'image/png', bytes: 420000, sha256: '', width: 1920, height: 1080, durationMs: null, hasThumbnail: true, isInterrupt: i === 3, isCallBack: false, textPlace: i === 3 ? 'bottom' : null, jingle: null, caption: null, narration: false, createdAt: ago(60 * 24 * 5), screens: i === 3 ? [] : ['sc1'] }));
/** PDF のまとまりのページ（表紙は「手帳フェア」の絵）。 */
const PAGES = [1, 2, 3].map((page) => ({ ...ASSETS[1], id: `pg-as${page}`, name: `店内の案内 ${page}`, bytes: 180000, setId: 'st1', page, screens: ['sc2'] }));
const screenOf = (id, name, current) => ({ id, name, orientation: 'landscape', rotation: 0, volume: 40, transition: 'fade', kenBurns: false, flowVersion: 3, lastSeenAt: NOW, onlineSince: ago(60 * 6), lastReport: { current, flowVersion: 3, cached: 4, uncached: [], failed: [], pageVersion: '', viewport: { width: 1920, height: 1080 }, storageFree: null, audio: true }, online: true, registeredAt: NOW });
const interrupt = (id, text, min, origin) => ({ id, kind: 'text', text, assetId: null, origin, seconds: 15, createdAt: ago(min), targets: [{ screenId: 'sc1', state: 'done', startedAt: ago(min), endedAt: ago(min) }] });
const phrase = (id, template, count, hasNumber = false) => ({ id, template, hasNumber, count });
const BAND = { id: 'bd1', start: '17:00', end: '20:00', days: 63 };
const signageAnswer = async ({ path }) => {
  const [p, query = ''] = path.replace(/^\/v1/, '').split('?');
  if (p === '/signage') return json({ screens: [screenOf('sc1', '入口', 'as0'), screenOf('sc2', 'レジの横', 'as2')], usage: { bytes: 1680000, limit: 2 * 1024 ** 3 }, maxScreens: 3, slides: true, settings: { enabled: true, imageSeconds: 15, color: null, interruptSeconds: 15, chime: true, jingle: '', callTemplate: '', callTemplateNoPlace: '', stockNotices: false }, color: '#1f3a5f', admin: true });
  if (p === '/signage/assets') return json({ assets: [...ASSETS, ...PAGES], sets: [{ id: 'st1', kind: 'pdf', name: '店内の案内', pages: 3, updatedAt: NOW }] });
  if (p === '/signage/interrupts') return json({ interrupts: [interrupt('i1', '12 番の方、レジへどうぞ', 4, 'mobile'), interrupt('i2', '名入れの受付は 2 階です', 38, 'secretary')] });
  if (p === '/signage/sounds') return json({ sounds: [] });
  if (p === '/signage/phrases') return json({ phrases: [phrase('p1', '{番号} 番の方、レジへどうぞ', 12, true), phrase('p2', 'まもなく閉店します', 8), phrase('p3', '名入れの受付は 2 階です', 5)], assets: [{ assetId: 'as3', count: 2 }] });
  if (p.endsWith('/entries')) return json({ version: 3, entries: (query.includes('band') ? [1, 0] : [0, 1, 2]).map((i) => ({ assetId: `as${i}`, seconds: i === 2 ? 20 : null, ...i === 1 && !query && { paused: true } })), bands: [BAND], band: query.includes('band') ? 'bd1' : null });
  if (/qr/.test(p)) return svg(await QRCode.toString('https://m2office.mihon-shoji.example/m/signage', { type: 'svg', margin: 0 }));
  const hit = /as(\d)/.exec(p);
  if (hit) return svg(screenSvg(SCREENS[Number(hit[1])][1]));
  return json({ ok: true });
};
const signage = mount('サイネージ', '/src/Signage.tsx', 'Signage', null, {});
/** 1 つの札だけを残す。 */
const card = (sel) => `{ const keep = document.querySelector(${JSON.stringify(sel)}); if (!keep) throw new Error('札がありません'); for (let el = keep; !el.dataset.shot; el = el.parentElement) for (const x of el.parentElement.children) if (x !== el && x.tagName !== 'H1') x.style.display = 'none'; }`;
const STAFF = phones('/src/MobileSignage.tsx', 'MobileSignage', { me: { signage: true, tenant: { name: '見本商事' }, user: { id: 'u1' } } }, '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
await take(signageAnswer, [
  part('sg-screens', signage, [wait(1200), card('.signage-screens'), marks([[1, '.signage-screen .signage-name', '', 'right'], [2, '.signage-screen .badge'], [3, '.signage-screen .signage-settings'], [4, '.signage-add input']])], 1040),
  part('sg-flow', signage, [wait(1200), card('.signage-flow'), marks([[1, '.signage-bands'], [2, '.signage-entries > *'], [3, '.signage-entries .num-input', '', 'top'], [4, '.signage-entries .switch', '', 'top'], [5, '.signage-flow button', 'ファイルを選ぶ', 'bottom']])], 1040),
  part('sg-band', signage, [wait(1200), "[...document.querySelectorAll('.signage-bands button')][1].click()", wait(), card('.signage-flow'), marks([[1, '.signage-bands button:nth-child(2)', '', 'top'], [2, '.signage-band-edit'], [3, '.signage-days', '', 'top']])], 1040),
  part('sg-assets', signage, [wait(1200), card('.signage-assets'), marks([[1, '.signage-assets button', 'ファイルを選ぶ', 'top'], [2, '.signage-asset .signage-thumb'], [3, '.signage-asset:nth-child(4) label.check', '', 'left'], [4, '.signage-asset:nth-child(4) select', '', 'left'], [5, '.signage-set .signage-thumb'], [6, '.signage-set .btn', '差し替える', 'bottom']])], 1040),
  part('sg-message', signage, [wait(1200), card('.m-sig-compose'), "document.querySelectorAll('.m-sig-targets, .m-sig-buttons, .m-sig-options').forEach((x) => { x.style.display = ''; });", marks([[1, '.m-sig-targets'], [2, '.m-sig-buttons'], [3, '.m-sig-compose'], [4, '.m-sig-options']])], 1040),
  ['sg-staff', STAFF, [type('.phone:nth-child(2) .m-sig-compose input, .phone:nth-child(2) .m-sig-compose textarea', '本日は 18 時まで営業します'), off('.phone:nth-child(1) .m-sig-section:nth-of-type(2), .phone:nth-child(2) .m-sig-section:nth-of-type(1)'), wait(600),
    marks([[1, '.phone:nth-child(1) .m-sig-targets'], [2, '.phone:nth-child(1) .m-sig-buttons'], [3, '.phone:nth-child(1) .m-sig-compose'], [4, '.phone:nth-child(2) .m-sig-screen']])], { path: '/expense-entry', width: 940 }],
]);

// ---- ナレッジの整理 ----
const doc = (id, title, format, tags, docDate, summary, o = {}) => ({
  id, ownerId: 'u1', driveFileId: `g-${id}`, driveUrl: 'https://drive.example/', placed: true, originalName: `${title}.${format}`, format, mime: '', sizeBytes: 482000, entry: 'pc', title, docType: '', counterparty: '', contactId: null, tags, docDate, receivedAt: `${docDate}T03:00:00Z`,
  summary, keywords: [], readState: 'read', readNote: '', readScope: '', edited: [], shareScope: 'self', knowledgeId: null, verifiedAt: null, viewedAt: null, createdAt: ago(3000), updatedAt: ago(3000), mine: true, ownerName: null, why: [], ...o,
});
const DOCS = [
  doc('k1', '工事の見積書 新しい店の内装', 'pdf', ['見本工務店', '新店舗', '見積書'], '2026-12-14', '内装の工事一式で 2,860,000 円（税込）。工期は 6 週間、支払いは完成の翌月末。', { entry: 'mail', viewedAt: ago(200) }),
  doc('k2', '見本工務店 新店舗の内装 支払い条件の取り決め', 'mail', ['見本工務店', '新店舗', '支払い条件'], '2026-12-12', '着工のときに 3 割、完成の翌月末に残りを払うことで合意した。追加の工事は、着手の前に見積もりを出す。', { entry: 'mail', driveFileId: null }),
  doc('k3', '内装の図面 第 2 案', 'pdf', ['見本工務店', '新店舗', '図面'], '2026-12-07', 'レジを入口の右に移し、通路の幅を 1.2 メートルに広げた案。'),
  doc('k4', '看板のデザイン案', 'png', ['見本印刷', '新店舗', 'デザイン'], '2026-12-04', '木目の地に白い文字の案と、紺の地に金の文字の案の 2 つ。', { shareScope: 'group' }),
  doc('k5', '出展の申込書', 'pdf', ['展示会', '申込書'], '2026-11-20', '春の展示会に、2 小間で申し込んだ控え。', { mine: false, ownerName: '鈴木 美咲' }),
];
const TAGS = { 新店舗: ['物件の契約書', '内装の図面 第 2 案', '看板のデザイン案', '工事の見積書', '開店までの工程表'], 見本工務店: ['工事の見積書', '内装の図面 第 2 案', '打ち合わせの議事録', '支払い条件の取り決め'], 展示会: ['出展の申込書', 'ブースの図面', '去年の来場者の一覧', '展示品の写真'], 補助金: ['申請書の控え', '事業計画書', '交付の決定通知'], 見本電機: ['基本契約書', '注文書 11 月', '納品書 11 月', '保守の契約書'] };
const TYPES = ['契約書', '図面', '見積書', '議事録', '申請書'];
const graphOf = (tags, extra) => {
  const nodes = [], links = [];
  for (const tag of tags) {
    nodes.push({ id: `tag:${tag}`, kind: 'tag', label: tag, docType: '', degree: TAGS[tag].length });
    for (const t of TAGS[tag]) {
      if (!nodes.some((n) => n.id === t)) nodes.push({ id: t, kind: 'item', label: t, docType: TYPES.find((x) => t.includes(x)) ?? '資料', degree: 2, summary: '', date: '2026-11-20', url: null });
      links.push({ source: `tag:${tag}`, target: t, kind: 'tag', hub: true, strength: 1, reason: '' });
    }
  }
  for (const [a, b] of extra) links.push({ source: a, target: b, kind: 'words', hub: false, strength: 2, reason: '同じ語が出てくる' });
  const count = nodes.filter((n) => n.kind === 'item').length;
  return { nodes, links, total: count, shown: count, matched: [] };
};
const related = (id, title, reason, kind) => ({ id, title, docType: '', docDate: null, receivedAt: NOW, kind, strength: 1, reason });
const DETAIL = {
  ...DOCS[0], originalName: '御見積書_20261214.pdf', keywords: ['内装', '電気の工事', '工期', '支払い'], docType: '見積書', counterparty: '見本工務店', sharedGroups: [], thread: null,
  origins: [{ entry: 'mail', folder: '', sender: '山田 太郎 <yamada@komuten.example>', subject: '新店舗の内装の御見積の件', at: '2026-12-14T03:00:00Z' }],
  related: [related('k2', DOCS[1].title, '同じやり取り', 'thread'), related('k3', DOCS[2].title, '同じタグ（見本工務店・新店舗）', 'tag'), related('k6', '開店までの工程表', '同じタグ（新店舗）', 'tag')],
};
const libraryAnswer = ({ path }) => {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (p === '/library') return json({ items: DOCS, total: DOCS.length, facets: { tags: [...Object.keys(TAGS), '見積書', '図面'], years: [2026, 2025] }, progress: { pending: 0, paused: 0, blocked: null }, google: true, picker: true });
  if (p === '/library/mail') return json({ enabled: true, gmail: true, drive: true, checkedAt: ago(9), backFrom: '2025-12-21', backUntil: null, backDone: true, scanned: 2140, imported: 128, error: '', threads: { backFrom: '2025-12-21', backUntil: null, backDone: true, waiting: null, scanned: 640, kept: 42 } });
  if (p === '/library/graph') return json(graphOf(Object.keys(TAGS), [['打ち合わせの議事録', '内装の図面 第 2 案'], ['申請書の控え', '交付の決定通知'], ['基本契約書', '保守の契約書'], ['注文書 11 月', '納品書 11 月'], ['出展の申込書', 'ブースの図面']]));
  if (p === '/library/k1/graph') return json(JSON.parse(JSON.stringify(graphOf(['新店舗', '見本工務店'], [['工事の見積書', '支払い条件の取り決め']])).replace(/"(id|source|target)":"工事の見積書"/g, '"$1":"k1"')));
  if (p === '/library/groups') return json({ groups: [{ id: 'g1', name: '新店舗の準備', members: 4 }, { id: 'g2', name: '営業', members: 6 }] });
  if (p === '/library/k1') return json(DETAIL);
  return json({ error: `見本の答えがありません: ${p}` }, 404);
};
const library = (itemId) => mount('ナレッジの整理', '/src/Library.tsx', 'Library', null, { itemId, changeKey: '' }, ['onOpen']);
/** 後ろのタブでも、つながりの図の動きが進むようにする。 */
const TICK = 'window.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 8);';
await take(libraryAnswer, [
  part('lb-list', library(null), [wait(900), marks([[1, '.library-add summary'], [2, '.library-mail'], [3, '.library-view'], [4, '.library-search', '', 'top'], [5, '.library-title', '工事の見積書'], [6, '.library-row-tags']])], 960),
]);
// つながりの図は、画面の時計を止めると点が散らないので、本物の時計で撮る（日時の出ない画面だけ）
await take(libraryAnswer, [
  part('lb-item', `${TICK}\n${library('k1')}`, [wait(4500), marks([[1, '.library-actions'], [2, '.library-share'], [3, '.library-form label:nth-child(2)'], [4, '.library-versions h3'], [5, '.library-facts']])], 960),
  part('lb-graph', `${TICK}\n${library(null)}`, [wait(), "click('つながり')", wait(6000), off('.library-entry, .library-mail'), marks([[1, '.library-view'], [2, '.library-search', '', 'top']])], 960),
], null);
