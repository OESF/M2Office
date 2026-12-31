/**
 * @file 画像を組む（仕様書 第64.5節）。絵か写真を画面の向きに切り抜き、その上に見出し・ひとこと・値段・期間を M2Office の書体で置く。
 *
 * 字は必ずここで組み、生成 AI には描かせない（第64.3節の 1）。字の後ろには、どんな絵でも読めるように、会社の色を暗くした影を敷く。
 * 写真は切り抜きと明るさだけを変え、中身を描き替えない。
 */

import { MEDIA_SIDES, type MediaLook, type MediaSide, type MediaText } from '@m2office/shared';
import { dataUrl, esc, patternSvg, renderSvgPng, widthOf, wrapAt } from '../columns/cover.js';
import { photoOrientation } from '../expenses/receipt.js';
import { imageSize } from '../signage/image-size.js';

/** 組む材料。 */
export interface MediaComposeInput {
  side: MediaSide;
  text: MediaText;
  look: MediaLook;
  /** 主の色（`#rrggbb`。白い字が読める濃さ） */
  color: string;
  /** 絵か写真。無ければ、会社の色の地にする */
  image: { bytes: Uint8Array; mimeType: string } | null;
  /** 隅に「イメージ」と出すか（写真のように見える生成 AI の絵。第64.14節） */
  mark: boolean;
}

/** 写真の向きの記録（Exif の 1〜8）を、見える向きに直す行列にする。 */
export function orientMatrix(o: number, w: number, h: number): string {
  const m: Record<number, number[]> = {
    2: [-1, 0, 0, 1, w, 0], 3: [-1, 0, 0, -1, w, h], 4: [1, 0, 0, -1, 0, h],
    5: [0, 1, 1, 0, 0, 0], 6: [0, 1, -1, 0, h, 0], 7: [0, -1, -1, 0, h, w], 8: [0, -1, 1, 0, 0, w],
  };
  return m[o] ? ` matrix(${m[o].join(' ')})` : '';
}

/** 色を黒に寄せる（`k` は残す割合）。字の後ろの影に使う。 */
function shade(hex: string, k: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '#101418';
  return `#${[0, 2, 4].map((i) => Math.round(parseInt(m[1]!.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * 絵を、残す所（`focus`）がなるべく中央に来るように、画面いっぱいに切り抜いて置く。
 *
 * @returns 読めない画像なら `null`
 */
function placed(c: MediaComposeInput, W: number, H: number): string | null {
  if (!c.image) return null;
  const size = imageSize(c.image.bytes);
  if (!size) return null;
  const o = photoOrientation(c.image.bytes);
  const [vw, vh] = o >= 5 ? [size.height, size.width] : [size.width, size.height];
  const s = Math.max(W / vw, H / vh);
  const at = (view: number, all: number, f: number) => Math.min(0, Math.max(view - all, view / 2 - all * f));
  const x = at(W, vw * s, c.look.focus.x);
  const y = at(H, vh * s, c.look.focus.y);
  const bright = c.look.bright !== 1 ? ' filter="url(#bright)"' : '';
  return `<g${bright}><g transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${s.toFixed(5)})${orientMatrix(o, size.width, size.height)}">`
    + `<image href="${dataUrl({ bytes: c.image.bytes, mimeType: size.mime })}" width="${size.width}" height="${size.height}" preserveAspectRatio="none"/></g></g>`;
}

/** 字を、幅と行数に収まる大きさまで縮めて行に分ける。 */
function fit(text: string, width: number, start: number, maxLines: number, min: number): { lines: string[]; size: number } {
  for (let size = start; size > min; size -= 6) {
    const lines = wrapAt(text, width / size);
    if (lines.length <= maxLines) return { lines, size };
  }
  const lines = wrapAt(text, width / min);
  return { lines: lines.length > maxLines + 1 ? [...lines.slice(0, maxLines), `${lines[maxLines]!.replace(/.$/u, '')}…`] : lines, size: min };
}

/** 1 枚を SVG に組む（PNG にする前の形。自動テストで中身を確かめる）。 */
export function mediaSvg(c: MediaComposeInput): string {
  const { w: W, h: H } = MEDIA_SIDES[c.side];
  const wide = c.side === 'landscape';
  const pad = wide ? 100 : 80;
  // 横に並べる組み方は、縦長では狭くなるので下に置く
  const place = c.look.place === 'left' && !wide ? 'bottom' : c.look.place;
  const picture = placed(c, W, H);
  const { headline, sub, price, period } = c.text;
  const any = !!(headline || sub || price || period);

  const boxW = place === 'left' ? Math.round(W * 0.48) : W - pad * 2;
  const k = c.look.scale;
  // 見出しは 2 行までで読める大きさに収まればそれを使い、収まらない縦長だけ 3 行にする
  const start = Math.round(([...headline].length <= 9 ? 170 : 140) * k);
  const two = headline ? fit(headline, boxW, start, 2, 60) : { lines: [], size: 0 };
  const head = headline && !wide && two.size < 104 ? fit(headline, boxW, start, 3, 60) : two;
  const under = sub ? fit(sub, boxW, Math.round(66 * k), 2, 40) : { lines: [], size: 0 };
  const pay = price ? fit(price, boxW - 80, Math.round(112 * k), 1, 48) : { lines: [], size: 0 };
  const when = period ? fit(period, boxW, Math.round(58 * k), 2, 38) : { lines: [], size: 0 };

  const centered = place === 'center';
  const left = centered ? W / 2 : pad;
  const anchor = centered ? ' text-anchor="middle"' : '';
  const parts: string[] = [];
  let y = 0;
  const line = (text: string, size: number, weight: 400 | 700, height: number) => {
    parts.push(`<text x="${left}" y="${Math.round(y + height * 0.5 + size * 0.36)}"${anchor} font-family="Noto Sans JP" font-weight="${weight}" font-size="${size}" fill="#fff">${esc(text)}</text>`);
    y += height;
  };
  if (headline) {
    parts.push(`<rect x="${centered ? W / 2 - 60 : left}" y="0" width="120" height="12" rx="6" fill="#fff" fill-opacity="0.9"/>`);
    y += 34;
    for (const l of head.lines) line(l, head.size, 700, Math.round(head.size * 1.24));
  }
  if (sub) {
    y += headline ? 14 : 0;
    for (const l of under.lines) line(l, under.size, 700, Math.round(under.size * 1.4));
  }
  if (price || period) y += headline || sub ? 30 : 0;
  // 値段は会社の色の札に入れる。期間は、入れば札の右、入らなければ下
  let beside = false;
  if (price) {
    const w = Math.min(boxW, Math.round(widthOf(pay.lines[0]!) * pay.size + 88));
    const h = Math.round(pay.size * 1.42);
    beside = !centered && when.lines.length === 1 && w + 44 + widthOf(when.lines[0]!) * when.size <= boxW;
    const x = centered ? (W - w) / 2 : left;
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.round(h * 0.22)}" fill="${picture ? esc(c.color) : '#fff'}"/>`,
      `<text x="${x + w / 2}" y="${Math.round(y + h / 2 + pay.size * 0.36)}" text-anchor="middle" font-family="Noto Sans JP" font-weight="700" font-size="${pay.size}" fill="${picture ? '#fff' : esc(c.color)}">${esc(pay.lines[0]!)}</text>`);
    if (beside) parts.push(`<text x="${x + w + 44}" y="${Math.round(y + h / 2 + when.size * 0.36)}" font-family="Noto Sans JP" font-weight="700" font-size="${when.size}" fill="#fff">${esc(when.lines[0]!)}</text>`);
    y += h;
  }
  if (period && !beside) {
    y += price ? 18 : 0;
    for (const l of when.lines) line(l, when.size, 700, Math.round(when.size * 1.4));
  }
  const blockH = y;
  const top = place === 'top' ? pad : place === 'bottom' ? H - pad - blockH : (H - blockH) / 2;

  // 黒ではなく会社の色を残した濃い色にする（黒だけだと、明るい絵が灰色に濁って見える）
  const dark = shade(c.color, 0.4);
  const defs: string[] = [];
  let veil = '';
  if (picture && any) {
    // 字の後ろ（`solid` まで）は一様に暗くし、その先は絵に溶かす。1 つのぼかしで描く（分けると継ぎ目に線が出る）
    const stops = (solid: number) => [[0, 0.82], [solid, 0.74], [solid + (1 - solid) * 0.35, 0.44], [solid + (1 - solid) * 0.7, 0.14], [1, 0]]
      .map(([o, a]) => `<stop offset="${o!.toFixed(3)}" stop-color="${dark}" stop-opacity="${a}"/>`).join('');
    if (place === 'center') veil = `<rect width="${W}" height="${H}" fill="${dark}" fill-opacity="0.68"/>`;
    else if (place === 'left') {
      const solid = pad + Math.round(boxW * 0.9);
      const all = solid + Math.round(W * 0.26);
      defs.push(`<linearGradient id="veil" x1="0" y1="0" x2="1" y2="0">${stops(solid / all)}</linearGradient>`);
      veil = `<rect width="${all}" height="${H}" fill="url(#veil)"/>`;
    } else {
      const solid = Math.round(blockH + pad * 1.2);
      const all = Math.min(H, solid + Math.round(H * 0.24));
      const down = place === 'bottom';
      defs.push(`<linearGradient id="veil" x1="0" y1="${down ? 1 : 0}" x2="0" y2="${down ? 0 : 1}">${stops(Math.min(0.92, solid / all))}</linearGradient>`);
      veil = `<rect y="${down ? H - all : 0}" width="${W}" height="${all}" fill="url(#veil)"/>`;
    }
  }
  if (picture && c.look.bright !== 1) {
    const f = (ch: string) => `<feFunc${ch} type="linear" slope="${c.look.bright}"/>`;
    defs.push(`<filter id="bright" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feComponentTransfer>${f('R')}${f('G')}${f('B')}</feComponentTransfer></filter>`);
  }
  const markAt = place === 'top' ? H - 40 - 52 : 40;
  const mark = picture && c.mark
    ? `<rect x="${W - 40 - 148}" y="${markAt}" width="148" height="52" rx="26" fill="#000" fill-opacity="0.45"/><text x="${W - 40 - 74}" y="${markAt + 36}" text-anchor="middle" font-family="Noto Sans JP" font-weight="400" font-size="28" fill="#fff">イメージ</text>`
    : '';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    defs.length ? `<defs>${defs.join('')}</defs>` : '',
    picture ?? `<rect width="${W}" height="${H}" fill="${esc(c.color)}"/>${patternSvg('bands', '#ffffff', W, H)}`,
    veil,
    any ? `<g transform="translate(0 ${Math.round(Math.max(pad * 0.5, top))})">${parts.join('')}</g>` : '',
    mark,
    '</svg>',
  ].join('');
}

/** できあがりの画像と、一覧に出す小さな画像（どちらも PNG）。 */
export function composeMedia(c: MediaComposeInput): { full: Uint8Array; small: Uint8Array } {
  const svg = mediaSvg(c);
  const { w, h } = MEDIA_SIDES[c.side];
  return { full: renderSvgPng(svg, w), small: renderSvgPng(svg, Math.round(w >= h ? 640 : 640 * w / h)) };
}

/**
 * サイネージの素材に収まる大きさの PNG にする（第31.6.1節。1 枚 5 MB まで）。細かい写真で超えるときは、縦横を少しずつ小さくする。
 *
 * @param max バイト数の上限
 */
export function fitPng(png: Uint8Array, max: number): Uint8Array {
  let out = png;
  const size = imageSize(png);
  for (const k of [0.85, 0.7, 0.55]) {
    if (out.length <= max || !size) break;
    const w = Math.round(size.width * k);
    out = renderSvgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}"><image href="${dataUrl({ bytes: png, mimeType: 'image/png' })}" width="${size.width}" height="${size.height}"/></svg>`, w);
  }
  return out;
}
