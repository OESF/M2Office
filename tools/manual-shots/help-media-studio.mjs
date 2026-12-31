/**
 * @file ヘルプの記事「画像と動画の作成」に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空のデータだけを渡して撮る。並ぶ画像は、本物の組み版の部品（`composeMedia`）で作る。
 * 背景の絵は手で書いた図形で、生成 AI では描かない（費用をかけず、いつ撮っても同じになるように）。API・データベース・AI には届かない。
 * 画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `node --import tsx tools/manual-shots/help-media-studio.mjs`（図の名前を並べれば、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104）
 */

import { renderSvgPng } from '../../packages/core/src/columns/cover.ts';
import { composeMedia } from '../../packages/core/src/media-studio/compose.ts';
import { Glyphs } from '../../packages/core/src/media-studio/motion/glyphs.ts';
import { paletteOf } from '../../packages/core/src/media-studio/motion/palette.ts';
import { mediaTimeline } from '../../packages/core/src/media-studio/motion/timeline.ts';
import { movieFrame, tonesOf } from '../../packages/core/src/media-studio/motion/frame.ts';
import { EMPTY_MEDIA_SCENE } from '../../packages/shared/src/index.ts';
import { GUTTER, ago, json, marks, takeHelpShots, type } from './help.mjs';
import { mount } from './shots.mjs';

const wait = (ms = 700) => `await new Promise((r) => setTimeout(r, ${ms}));`;
const by = { createdBy: 'u2', createdByName: '鈴木 美咲' };

/** 机の上のノートとペンの絵。 */
const desk = (ground, main, sub) => {
  const book = (x, y, w, h, color, turn) => `<g transform="translate(${x} ${y}) rotate(${turn})"><rect x="10" y="14" width="${w}" height="${h}" rx="16" fill="#0002"/><rect width="${w}" height="${h}" rx="16" fill="${color}"/><rect x="34" width="12" height="${h}" fill="#0002"/><rect x="${w * 0.35}" y="${h * 0.2}" width="${w * 0.45}" height="${h * 0.16}" rx="8" fill="#fffc"/></g>`;
  const pen = (x, y, color, turn) => `<g transform="translate(${x} ${y}) rotate(${turn})"><rect width="34" height="420" rx="16" fill="${color}"/><path d="M2 420h30l-15 74z" fill="#e8c9a0"/><rect width="34" height="54" rx="16" fill="#fff8"/></g>`;
  return renderSvgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1600" viewBox="0 0 1600 1600"><rect width="1600" height="1600" fill="${ground}"/><circle cx="1330" cy="430" r="330" fill="#fff6"/><circle cx="240" cy="1180" r="260" fill="#fff4"/>${book(380, 470, 470, 620, main, -8)}${book(830, 560, 400, 540, sub, 7)}${pen(1290, 520, main, 18)}${pen(1390, 560, sub, 27)}</svg>`, 1600);
};
const WARM = desk('#fbe3d0', '#c2483a', '#2f6f73');
const COOL = desk('#dcebe6', '#1f6f5c', '#d98f4e');
const DUSK = desk('#e6e4f2', '#4a4a8c', '#c98a3a');

const text = (headline, sub = '', price = '', period = '') => ({ headline, sub, price, period });
/** 作ったもの: [題名, 字, 絵, 絵の種類, 送った画面, 何分前] */
const WORKS = {
  m1: ['新春の福袋', text('新春 文具の福袋', 'ノート・ペン・手帳など 6 点入り', '3,300 円', '1/5（火）〜1/15（金）'), WARM, 'ai', [], 6],
  m5: ['新春の福袋の動画', text('新春 文具の福袋'), null, 'none', [], 14],
  m2: ['名入れのご案内', text('ペンの名入れ、承ります', '贈り物にもどうぞ'), DUSK, 'ai', ['入口'], 60 * 26],
  m3: ['年末年始の営業', text('年末年始の営業のご案内', '', '', '12/30（水）〜1/3（日）はお休みです'), null, 'none', ['入口', 'レジ横'], 60 * 50],
  m4: ['手帳フェア', text('2027 年の手帳がそろいました'), COOL, 'photo', [], 60 * 74],
};
const COLOR = '#1f5f8b';
/** 動画の台本。店の名前と中身は架空。 */
const SCRIPT = {
  seconds: 30, energy: 'normal', beat: 'light', track: null, voice: 'bright', transitions: ['bands', 'circle'],
  scenes: [
    { kind: 'title', head: '新春 文具の福袋', sub: '1/5（火）から', strong: ['福袋'], solid: { move: 'orbit', finish: 'metal' }, narration: '新春恒例、文具の福袋です。' },
    { kind: 'list', head: '6 点入り', lines: ['ノート', 'ペン', '手帳'], narration: 'ノートとペン、手帳など、6 点入り。' },
    { kind: 'count', head: 'まとめて', number: '3,300', unit: '円', narration: 'まとめて、3,300 円。' },
    { kind: 'when', head: '売り出し', lines: ['1/5（火）〜1/15（金）'], narration: '1 月 5 日から 15 日まで。' },
    { kind: 'end', head: '見本文具店', narration: '見本文具店で、お待ちしています。' },
  ].map((s) => ({ ...EMPTY_MEDIA_SCENE, ...s })),
};
const { timeline: TIMES } = mediaTimeline(SCRIPT, SCRIPT.scenes.map(() => 2500));
/** 動画の 1 コマ（字が出そろった所）。本物の描く部品で作る。 */
const FILM = Buffer.from(renderSvgPng(movieFrame({
  W: 1920, H: 1080, g: new Glyphs(), palette: paletteOf(COLOR, null), energy: SCRIPT.energy, beat: TIMES.beat, logo: null, transitions: SCRIPT.transitions, timeline: TIMES,
  scenes: SCRIPT.scenes.map((scene, i) => ({ scene, tone: tonesOf(SCRIPT.scenes)[i], pictures: [], film: null, mark: false })),
}, 2.4), 1920));
const video = { state: 'ready', progress: 1, error: null, script: SCRIPT, starts: TIMES.starts, durations: TIMES.durations, polished: false, sendTo: [] };
const version = (id, no, o = {}) => {
  const [, t, , art, , min] = WORKS[id];
  return { id: `${id}v${no}`, workId: id, no, text: t, look: { place: art === 'none' ? 'center' : 'bottom', scale: 1, bright: 1, focus: { x: 0.5, y: 0.5 } }, color: COLOR, art, style: art === 'ai' ? 'illustration' : null, sides: id === 'm1' ? ['landscape', 'portrait'] : ['landscape'], notes: [], instruction: '', costJpy: art === 'ai' ? 8 : 0, createdBy: 'u2', createdAt: ago(min), video: id === 'm5' ? video : null, ...(id === 'm5' ? { sides: ['landscape', 'portrait'], costJpy: 9 } : {}), ...o };
};
const work = (id) => { const [title, , , , sent, min] = WORKS[id]; return { id, kind: id === 'm5' ? 'video' : 'image', title, request: '', currentVersionId: `${id}v2`, sent: sent.map((screenName, i) => ({ screenId: `s${i}`, screenName, assetId: 'a', versionId: `${id}v2`, at: ago(min) })), ...by, createdAt: ago(min + 4), updatedAt: ago(min) }; };
const USAGE = { used: 12, limit: 300, imageJpy: 8, videoUsed: 24, videoLimit: 300, videoJpy: 10.85 };
const SCREENS = [{ id: 's0', name: '入口', orientation: 'landscape' }, { id: 's1', name: 'レジ横', orientation: 'portrait' }];
const answer = ({ path }) => {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  if (p === '/media') return json({ items: Object.keys(WORKS).map((id) => ({ ...work(id), version: version(id, 2) })), total: 5, usage: USAGE });
  if (p === '/media/m1') return json({ work: work('m1'), versions: [version('m1', 2, { instruction: '値段をもっと大きく', costJpy: 0 }), version('m1', 1, { createdAt: ago(12) })], screens: SCREENS, usage: USAGE, admin: false });
  if (p === '/media/m5') return json({ work: work('m5'), versions: [version('m5', 2)], screens: SCREENS, tracks: [], usage: USAGE, admin: false });
  if (p.startsWith('/media/m5/')) return { status: 200, type: 'image/png', body: FILM };
  const m = /^\/media\/(m\d)\/versions\/m\dv(\d)\/(landscape|portrait)$/.exec(p);
  if (!m) return json({ error: `見本の答えがありません: ${p}` }, 404);
  const [, t, picture, art] = WORKS[m[1]];
  const { full } = composeMedia({ side: m[3], text: t, look: { ...version(m[1], 2).look, scale: m[2] === '2' ? 1.1 : 0.9 }, color: COLOR, image: picture && { bytes: picture, mimeType: 'image/png' }, mark: false });
  const [w, h] = m[3] === 'landscape' ? [1920, 1080] : [1080, 1920];
  return { status: 200, type: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image width="${w}" height="${h}" href="data:image/png;base64,${Buffer.from(full).toString('base64')}"/></svg>`, art };
};

const screen = (workId) => mount('画像と動画の作成', '/src/MediaStudio.tsx', 'MediaStudio', null, { workId, changeKey: 0 }, ['onOpen']);
/** 図を撮るブラウザーには GPU が無く「本格的に仕上げる」が出ないので、あることにする。 */
const WITH_GPU = "VideoEncoder.isConfigSupported = async () => ({ supported: true }); HTMLCanvasElement.prototype.getContext = ((f) => function (k, ...a) { return k === 'webgl2' ? { getParameter: () => 'GPU', getExtension: () => null } : f.call(this, k, ...a); })(HTMLCanvasElement.prototype.getContext);\n";
const SHOTS = [
  ['ms-list', screen(null), [type('.prd-create textarea', '新春の福袋の画像。ノート・ペン・手帳など 6 点入りで 3,300 円、1/5〜15'), marks([[1, '.prd-create textarea'], [2, '.prd-create select', '', 'top'], [3, '.prd-create button', '写真を使う', 'top'], [4, '.prd-create button', '作る', 'top'], [5, '.prd-tile']])], 980],
  ['ms-detail', screen('m1'), [marks([[1, '.mds-main .seg', '', 'after'], [2, '.prd-copy'], [3, '.prd-revise textarea'], [4, '.mds-actions button', 'サイネージ', 'top'], [5, '.mds-actions button', 'JPEG', 'top'], [6, '.prd-versions summary']])], 1040],
  ['ms-video', WITH_GPU + screen('m5'), [marks([[1, '.mds-picture'], [2, '.mds-sound', '', 'corner'], [3, '.mds-script ol'], [4, 'button', '本格的に', 'top'], [5, 'a.btn', 'MP4', 'top'], [6, '.prd-revise textarea']])], 1040],
  ['ms-send', screen('m1'), ["click('サイネージに送る')", wait(300), "document.querySelectorAll('.prd-main, .prd-revise, .prd-versions, .prd-foot').forEach((x) => { x.style.display = 'none'; });", marks([[1, '.mds-send label'], [2, '.mds-send .btn', '', 'bottom']])], 900],
];
const names = process.argv.slice(2);
await takeHelpShots(answer, SHOTS.filter(([n]) => !names.length || names.includes(n)).map(([name, s, steps, width]) => [name, s, [GUTTER, wait(1500), ...steps], { width, path: '/expense-entry' }]));
