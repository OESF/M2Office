/**
 * @file 元の画像（assets/brand/icon.png か icon.svg）から、画面のタブのアイコン（favicon）とホーム画面のアイコンを作る。
 *
 * 作るもの（packages/web/public/）:
 * - favicon.ico（16・32・48 を 1 つに入れたもの）
 * - apple-touch-icon.png（180×180。iPhone の「ホーム画面に追加」）
 * - icon-192.png・icon-512.png（Android のホーム画面。manifest.webmanifest から指す）
 * - icon-maskable-512.png（丸く切り抜かれても欠けないよう、絵を中央の 8 割に縮め、周りを元の画像の四隅の色で埋めたもの）
 * - スマホのページ（在庫・会員・打刻・サイネージ・経費など）ごとの apple-touch-icon-{ページ}.png・icon-{ページ}-192/512.png・icon-{ページ}-maskable-512.png
 *   （共通のアイコンの右上に、ページごとの色と絵の印を重ねたもの。ホーム画面で見分けるため）
 *
 * 使い方: node scripts/build-icons.mjs
 * 元の画像を差し替えたら、もう一度実行して、できたファイルをコミットする（仕様書 第6.1.1.3節）。
 *
 * @remarks 画像の組み立ては @resvg/resvg-js（カバー画像と同じ部品。ADR-0065）
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../packages/core/package.json', import.meta.url));
const { Resvg } = require('@resvg/resvg-js');

const root = new URL('../', import.meta.url);
const out = new URL('packages/web/public/', root);
const svgPath = new URL('assets/brand/icon.svg', root);
const pngPath = new URL('assets/brand/icon.png', root);

if (!existsSync(svgPath) && !existsSync(pngPath)) {
  console.error('assets/brand/icon.svg か icon.png を置いてください');
  process.exit(1);
}
// 元の画像は SVG を先にする（どの大きさでも滑らか）
const source = existsSync(svgPath)
  ? `data:image/svg+xml;base64,${readFileSync(svgPath).toString('base64')}`
  : `data:image/png;base64,${readFileSync(pngPath).toString('base64')}`;

/** 元の画像を `size` 四方の PNG にする。`body` は SVG の中身（既定は元の画像をそのまま敷く）。 */
function render(size, body = `<image href="${source}" x="0" y="0" width="${size}" height="${size}"/>`) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${body}</svg>`;
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
}

/** PNG をいくつか入れた .ico を作る（PNG をそのまま入れる形。今のブラウザーと Windows が読める）。 */
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e);
    head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt8(0, e + 2);
    head.writeUInt8(0, e + 3);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p.data)]);
}

const write = (name, data) => {
  writeFileSync(new URL(name, out), data);
  console.log(`${name}（${data.length.toLocaleString('ja-JP')} バイト）`);
};

write('favicon.ico', ico([16, 32, 48].map((size) => ({ size, data: render(size) }))));
write('apple-touch-icon.png', render(180));
write('icon-192.png', render(192));
write('icon-512.png', render(512));
// マスク用: 元の画像の四隅の色で周りを塗り、その上に 8 割に縮めた絵を、縁をなじませて重ねる
const base = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><image href="${source}" width="512" height="512"/></svg>`).render();
const at = (x, y) => {
  const i = (y * base.width + x) * 4;
  return `#${[0, 1, 2].map((k) => base.pixels[i + k].toString(16).padStart(2, '0')).join('')}`;
};
const [tl, tr, bl, br] = [at(6, 6), at(505, 6), at(6, 505), at(505, 505)];
write('icon-maskable-512.png', render(512, [
  '<defs>',
  `<linearGradient id="bg1" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="${bl}"/><stop offset="1" stop-color="${tr}"/></linearGradient>`,
  `<linearGradient id="bg2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${tl}"/><stop offset="1" stop-color="${br}"/></linearGradient>`,
  '<radialGradient id="fade"><stop offset="0.86" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>',
  '<mask id="soft"><rect x="51" y="51" width="410" height="410" fill="url(#fade)"/></mask>',
  '</defs>',
  '<rect width="512" height="512" fill="url(#bg1)"/>',
  '<rect width="512" height="512" fill="url(#bg2)" fill-opacity="0.5"/>',
  `<image href="${source}" x="51" y="51" width="410" height="410" mask="url(#soft)"/>`,
].join('')));

// スマホのページのアイコン（仕様書 第6.1.1.3節「スマホのページを置いたとき」）。
// ホーム画面にいくつ置いても見分けられるよう、共通のアイコンの右上に、ページごとの色の絵の印（白い縁）を重ねる。
// 右下は Android の Chrome がショートカットに Chrome の印を重ねる場所なので使わない。左上はロボットの顔に重なる
// 絵は 100 四方で描き、印の大きさに合わせて縮める
/** 線で描く部分を、白い縁つきの色の線にする（太い白の上に細い色を重ねる）。 */
function outlined(d, color) {
  return `<path d="${d}" fill="none" stroke="#fff" stroke-width="17" stroke-linecap="round" stroke-linejoin="round"/>`
    + `<path d="${d}" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`;
}

const PAGE_BADGES = {
  // 在庫: 立方体（面ごとに橙の濃さを変える）
  inventory: { art: '<g stroke="#fff" stroke-width="5" stroke-linejoin="round"><path d="M50 8 L90 29 L50 50 L10 29 Z" fill="#F7A65A"/><path d="M10 29 L50 50 L50 94 L10 73 Z" fill="#E8781E"/><path d="M90 29 L50 50 L50 94 L90 73 Z" fill="#C25E12"/></g>' },
  // 会員: 人（青）
  members: { art: '<g fill="#2A6FE0" stroke="#fff" stroke-width="5" stroke-linejoin="round"><circle cx="50" cy="29" r="20"/><path d="M12 93 C12 64 30 54 50 54 C70 54 88 64 88 93 Z"/></g>' },
  // 打刻: 時計（紫）
  punch: { art: '<circle cx="50" cy="50" r="42" fill="#7A45D0" stroke="#fff" stroke-width="5"/><path d="M50 26 L50 52 L68 63" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>' },
  // メモ: マイク（地の緑に埋もれないよう、濃い緑。第10.17.7節）
  memo: { art: outlined('M22 44 C22 64 34 74 50 74 C66 74 78 64 78 44 M50 74 L50 91 M34 91 L66 91', '#0B7A43') + '<rect x="34" y="6" width="32" height="56" rx="16" fill="#0B7A43" stroke="#fff" stroke-width="5"/>' },
  // 経費の入力: 領収書（赤紫。下の端はぎざぎざ。円の印）
  expense: { art: '<path d="M18 6 L82 6 L82 94 L71 84 L60.5 94 L50 84 L39.5 94 L29 84 L18 94 Z" fill="#B3256E" stroke="#fff" stroke-width="5" stroke-linejoin="round"/><path d="M36 20 L50 40 L64 20 M50 40 L50 68 M36 45 L64 45 M36 57 L64 57" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>' },
  // 宣言で作る拡張機能のスマホのページ: 台帳（紺の表。拡張機能ごとに作り分けない。第50.5.1節）
  ext: { art: '<rect x="8" y="10" width="84" height="80" rx="9" fill="#1E3A8A" stroke="#fff" stroke-width="5"/><path d="M8 34 L92 34 M8 56 L92 56 M36 34 L36 90" stroke="#fff" stroke-width="6"/>' },
  // サイネージ: 画面（赤）
  signage: { art: outlined('M50 72 L50 87 M30 90 L70 90', '#D93A4A') + '<rect x="6" y="12" width="88" height="60" rx="8" fill="#D93A4A" stroke="#fff" stroke-width="5"/><rect x="17" y="23" width="66" height="38" rx="3" fill="#F49AA3"/>' },
};

/**
 * 中心 (cx, cy)・半径 r に収まる印の SVG。丸の地は付けず、色の絵だけを白い縁で緑の地とロボットの絵から浮かせる
 * （丸の地つきでは大きく重たく見えた。第 0.617.2 版）。
 */
function badge({ art }, cx, cy, r) {
  const t = (r * 1.45) / 100;
  return `<g transform="translate(${(cx - 50 * t).toFixed(2)} ${(cy - 50 * t).toFixed(2)}) scale(${t.toFixed(4)})">${art}</g>`;
}

const plain = (size) => `<image href="${source}" x="0" y="0" width="${size}" height="${size}"/>`;
const maskableBody = readFileSync(new URL('icon-maskable-512.png', out)).toString('base64');
for (const [page, b] of Object.entries(PAGE_BADGES)) {
  // 印は 512 四方で右上（中心 384, 128・半径 104）。iPhone の角の丸みにかからない位置
  const withBadge = (size) => {
    const k = size / 512;
    return plain(size) + badge(b, 384 * k, 128 * k, 104 * k);
  };
  write(`apple-touch-icon-${page}.png`, render(180, withBadge(180)));
  write(`icon-${page}-192.png`, render(192, withBadge(192)));
  write(`icon-${page}-512.png`, render(512, withBadge(512)));
  // マスク用は丸く切り抜かれても印が欠けないよう、中央の 8 割の円（半径 205）の内側に置く
  write(`icon-${page}-maskable-512.png`, render(512,
    `<image href="data:image/png;base64,${maskableBody}" x="0" y="0" width="512" height="512"/>${badge(b, 340, 172, 78)}`));
}
