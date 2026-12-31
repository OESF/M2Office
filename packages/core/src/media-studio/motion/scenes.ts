/**
 * @file 動く文字の型（仕様書 第64.7節）。場面の材料と時刻から、1 コマの絵（SVG の中身）を作る。
 *
 * 型はここに用意したものだけで、AI は選んで言葉を入れる（ADR-0232）。どの型も、横長と縦長のどちらでも組める。
 */

import { MEDIA_ENERGIES, MEDIA_TRANSITION_SECONDS, mediaEase, type MediaEnergy, type MediaScene, type SolidSpec } from '@m2office/shared';
import { r, type Glyphs } from './glyphs.js';
import type { Palette, Tone, ToneColors } from './palette.js';
import { solidSvg } from './solid.js';
import { drawText, layout, plainText, settledAt, type Entrance, type TextBlock, type TextBox } from './text.js';

const { clamp, out3, out5, in3, back, mix, noise } = mediaEase;

/** 絵 1 枚（描く前に、画面の大きさまで縮めておく）。 */
export interface MotionPicture { href: string; w: number; h: number }

/** 描く場面。 */
export interface MotionScene {
  scene: MediaScene;
  tone: Tone;
  pictures: MotionPicture[];
  /** AI の動画（`movie` だけ）。時刻から 1 コマを返す */
  film?: { w: number; h: number; frame(t: number): string | null };
  /** 写真のように見える AI の絵と動画の隅に「イメージ」と出すか */
  mark?: boolean;
  /** 地と立体の字を、この絵に差し替える（作る人のパソコンで描いた本格版）。時刻から絵を返す */
  backdrop?: (t: number) => string | null;
}

/** 1 コマを描くのに要るもの。 */
export interface DrawContext {
  W: number;
  H: number;
  g: Glyphs;
  palette: Palette;
  energy: MediaEnergy;
  /** 1 拍の長さ（秒） */
  beat: number;
  logo: MotionPicture | null;
}

/** 動きの強さの倍率。 */
export const ENERGY: Record<keyof typeof MEDIA_ENERGIES, number> = { calm: 0.55, normal: 1, lively: 1.35 };

interface Now extends DrawContext { s: MotionScene; c: ToneColors; k: number; t: number; d: number; seed: number; pulse: number; beatNo: number; wide: boolean; pad: number }

/**
 * 範囲に合わせて字を組む。会話で大きさを変えた場面（第64.12節）は、ふつうの大きさを基にして変える。
 *
 * @param free まわりに何も無い字か。大きくするときに、範囲を画面の端の手前まで広げる
 */
function fit(n: Now, text: string, strong: readonly string[], b: TextBox, free = false): TextBlock {
  const base = layout(n.g, text, strong, b);
  const z = n.s.scene.scale ?? 1;
  if (z === 1) return base;
  const wide = free && z > 1;
  const room = b.align === 'start' ? n.W - 60 - b.x : n.W - 80;
  return layout(n.g, text, strong, { ...b, max: base.size * z, w: wide ? Math.max(b.w, Math.min(b.w * z, room)) : b.w, h: wide ? b.h * Math.min(z, 1.25) : b.h, lines: b.lines + (wide ? 1 : 0) });
}

const rect = (x: number, y: number, w: number, h: number, rx: number, fill: string, extra = '') => `<rect x="${r(x)}" y="${r(y)}" width="${r(Math.max(0, w))}" height="${r(Math.max(0, h))}" rx="${r(rx)}" fill="${fill}"${extra}/>`;
const group = (x: number, y: number, inner: string, o: { s?: number; rot?: number; alpha?: number } = {}) => (inner
  ? `<g transform="translate(${r(x)} ${r(y)})${o.rot ? ` rotate(${r(o.rot)})` : ''}${o.s !== undefined ? ` scale(${Math.max(0.001, o.s).toFixed(3)})` : ''}"${o.alpha !== undefined && o.alpha < 1 ? ` opacity="${clamp(o.alpha).toFixed(3)}"` : ''}>${inner}</g>` : '');

/** 弾けて広がる放射の線。 */
function burst(n: Now, cx: number, cy: number, at: number, from: number, color: string): string {
  const p = (n.t - at) / 0.62;
  if (p <= 0 || p >= 1) return '';
  const e = out3(p);
  return Array.from({ length: 16 }, (_, i) => {
    const a = (i / 16) * Math.PI * 2 + 0.2;
    const near = from * (0.9 + 0.75 * e) * (i % 2 ? 1 : 1.12);
    const len = from * 0.34 * (1 - p) * (i % 2 ? 0.7 : 1);
    return `<line x1="${r(cx + Math.cos(a) * near)}" y1="${r(cy + Math.sin(a) * near * 0.72)}" x2="${r(cx + Math.cos(a) * (near + len))}" y2="${r(cy + Math.sin(a) * (near + len) * 0.72)}" stroke="${color}" stroke-width="${r(14 * (1 - p * 0.6))}" stroke-linecap="round"/>`;
  }).join('');
}

/** 広がって消える輪。 */
function ring(n: Now, cx: number, cy: number, at: number, to: number, color: string): string {
  const p = (n.t - at) / 0.7;
  return p <= 0 || p >= 1 ? '' : `<circle cx="${r(cx)}" cy="${r(cy)}" r="${r(to * (0.35 + 0.65 * out3(p)))}" fill="none" stroke="${color}" stroke-width="${r(34 * (1 - p) ** 2)}" stroke-opacity="${(1 - p).toFixed(2)}"/>`;
}

/** 紙吹雪。 */
function confetti(n: Now, cx: number, cy: number, at: number): string {
  const colors = [n.c.strong, n.c.mark, n.c.ink];
  const out: string[] = [];
  for (let i = 0; i < Math.round(56 * n.k); i++) {
    const d = n.t - at - noise(i) * 0.1;
    if (d <= 0) continue;
    const a = noise(i + 40) * Math.PI * 2;
    const q = (300 + noise(i + 90) * 760) * (1 - Math.exp(-d * 2.6));
    const x = cx + Math.cos(a) * q * (n.wide ? 1.15 : 0.7);
    const y = cy + Math.sin(a) * q * 0.7 + d * d * 210;
    if (x < -40 || x > n.W + 40 || y < -40 || y > n.H + 40) continue;
    const s = 10 + noise(i + 7) * 14;
    out.push(`<g transform="translate(${r(x)} ${r(y)}) rotate(${r(d * 260 * (noise(i + 3) - 0.3))}) scale(1 ${Math.cos(d * 7 + i).toFixed(2)})">${i % 4 ? rect(-s, -s * 0.5, s * 2, s, 2, colors[i % 3]!) : `<circle r="${r(s * 0.7)}" fill="${colors[i % 3]}"/>`}</g>`);
  }
  return out.join('');
}

/** 札（会社の色の帯に入れた一言）。真ん中から開く。 */
function pill(n: Now, text: string, x: number, y: number, at: number, a: { w: number; max: number; lines?: number; align?: 'middle' | 'start' }): string {
  const p = (n.t - at) / 0.4;
  if (!text || p <= 0) return '';
  const pad = a.max * 0.62;
  const b = layout(n.g, text, [], { x: 0, y: 0, w: a.w - pad * 2, h: a.max * 3, max: a.max, lines: a.lines ?? 2, align: 'middle' });
  const [w, h] = [b.w + pad * 2, b.h + b.size * 0.62];
  const cx = a.align === 'start' ? x + w / 2 : x;
  return group(cx, y, rect(-w / 2 * out5(p), -h / 2, w * out5(p), h, Math.min(h / 2, b.size * 0.95), n.c.mark) + (p > 0.35 ? `<g opacity="${clamp((p - 0.35) * 2.5).toFixed(2)}">${plainText(n.g, b, n.c.onMark)}</g>` : ''), { s: 0.9 + 0.1 * back(p, 2.6 * n.k) });
}

/** 上に置く小さな見出し。左の印が伸びてから、字が出る。 */
function heading(n: Now, text: string, box: { y: number; max: number }, strong: readonly string[]): { svg: string; bottom: number } {
  if (!text) return { svg: '', bottom: box.y };
  const w = n.W - n.pad * 2 - 50;
  const b = fit(n, text, strong, { x: n.pad + 50, y: 0, w, h: box.max * 2.6, max: box.max, lines: 2, align: 'start' });
  const y = box.y + b.h / 2;
  for (const l of b.lines) l.y += y;
  const bar = out5(n.t / 0.35);
  return {
    svg: rect(n.pad, y - (b.h * 0.42) * bar, 16, b.h * 0.84 * bar, 8, n.c.mark) + drawText(n.g, { ...b, top: y - b.h / 2 }, { t: n.t, at: 0.08, energy: n.k * 0.8, entrance: 'rise', accents: [], pulse: n.pulse }, n.c),
    bottom: box.y + b.h,
  };
}

/** 地の飾り。場面ごとに変え、ゆっくり動かし続ける。 */
function decor(n: Now): string {
  const { W, H, c, t, k, seed } = n;
  const kind = seed % 4;
  const o = (v: number) => (n.s.tone === 'light' ? v * 0.9 : v).toFixed(3);
  const drift = t * 26 * k;
  if (kind === 0) {
    return [0, 1, 2].map((i) => `<circle cx="${r(W * (i % 2 ? 0.93 : 0.06))}" cy="${r(H * (i % 2 ? 0.1 : 0.95))}" r="${r(180 + i * 170 + drift + n.pulse * 10 * k)}" fill="none" stroke="${c.shape}" stroke-width="${36 - i * 8}" stroke-opacity="${o(0.08 - i * 0.015)}"/>`).join('');
  }
  if (kind === 1) {
    return Array.from({ length: 9 }, (_, i) => { const x = ((i * 300 + drift * 1.6) % 2700) - 450; return `<polygon points="${r(x)},0 ${r(x + 110)},0 ${r(x + 110 - H * 0.36)},${H} ${r(x - H * 0.36)},${H}" fill="${c.shape}" fill-opacity="${o(0.045)}"/>`; }).join('');
  }
  if (kind === 2) {
    return `<defs><pattern id="dots" width="64" height="64" patternUnits="userSpaceOnUse" patternTransform="translate(${r(drift * 0.6)} ${r(drift * 0.4)})"><circle cx="32" cy="32" r="${r(5.5 + n.pulse * 1.6 * k)}" fill="${c.shape}" fill-opacity="${o(0.13)}"/></pattern><linearGradient id="dotsFade" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="0.34" stop-color="#fff" stop-opacity="0"/><stop offset="0.68" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient><mask id="dotsMask"><rect width="${W}" height="${H}" fill="url(#dotsFade)"/></mask></defs><rect width="${W}" height="${H}" fill="url(#dots)" mask="url(#dotsMask)"/>`;
  }
  return [[0.08, 0.16, 250], [0.95, 0.86, 340], [0.86, 0.08, 130]].map(([x, y, q], i) => `<circle cx="${r(W * x! + Math.sin(t * 0.8 + i * 2) * 28 * k)}" cy="${r(H * y! + Math.cos(t * 0.7 + i) * 24 * k)}" r="${r(q! * (0.8 + 0.2 * out3(t / 0.8)) + n.pulse * 8 * k)}" fill="${c.shape}" fill-opacity="${o(0.06)}"/>`).join('');
}

/** 小さな飾りの形。拍で跳ねる。落ち着いた動きのときは出さない。 */
function sprinkles(n: Now): string {
  if (n.k < 0.9) return '';
  const spots = n.wide ? [[0.07, 0.2], [0.93, 0.24], [0.1, 0.83], [0.9, 0.8]] : [[0.1, 0.12], [0.9, 0.16], [0.1, 0.88], [0.88, 0.84]];
  return spots.map(([x, y], i) => {
    const p = (n.t - 0.25 - i * 0.09) / 0.45;
    if (p <= 0) return '';
    const s = 26 + noise(n.seed * 9 + i) * 16;
    const color = i % 2 ? n.c.strong : n.c.mark;
    const what = (n.seed + i) % 4;
    const shape = what === 0 ? `<circle r="${r(s * 0.7)}" fill="none" stroke="${color}" stroke-width="11"/>` : what === 1 ? `<path d="M0 ${r(-s)}L${r(s * 0.9)} ${r(s * 0.6)}L${r(-s * 0.9)} ${r(s * 0.6)}Z" fill="${color}"/>`
      : what === 2 ? `<path d="M${r(-s)} 0H${r(s)}M0 ${r(-s)}V${r(s)}" stroke="${color}" stroke-width="13" stroke-linecap="round"/>` : `<path d="M${r(-s * 1.6)} 0q${r(s * 0.4)} ${r(-s)} ${r(s * 0.8)} 0t${r(s * 0.8)} 0t${r(s * 0.8)} 0t${r(s * 0.8)} 0" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round"/>`;
    return group(n.W * x!, n.H * y! - n.pulse * 16 * n.k + Math.sin(n.t * 1.6 + i) * 8, shape, { s: back(p, 2.4), rot: n.t * (i % 2 ? 26 : -20) * n.k });
  }).join('');
}

/** 地（色と飾り）。 */
function ground(n: Now): string {
  return `<defs><radialGradient id="bg" cx=".5" cy=".46" r=".72"><stop offset="0" stop-color="${n.c.glow}"/><stop offset="1" stop-color="${n.c.bg}"/></radialGradient></defs><rect width="${n.W}" height="${n.H}" fill="url(#bg)"/>${decor(n)}`;
}

/** 場面の動きの強さから、字の出方を選ぶ。 */
const entrance = (n: Now): Entrance => (n.k < 0.9 ? 'rise' : (['pop', 'drop', 'swing', 'pop'] as const)[n.seed % 4]!);

// ---- 型 ----------------------------------------------------------------------------------------

/** 立体の文字の材料。 */
export function solidSpec(s: MediaScene, size: { W: number; H: number }, energy: MediaEnergy, seconds: number, wrap: (text: string) => { text: string; strong: boolean[] }[]): SolidSpec {
  const wide = size.W > size.H;
  const under = !!s.sub || (s.kind === 'end' && s.lines.length > 0) || (s.kind === 'count' && !!s.head);
  return {
    lines: wrap(s.kind === 'count' ? `${s.number}${s.unit}` : s.head), move: s.solid?.move ?? 'orbit', aspect: size.W / size.H, seconds, energy: ENERGY[energy],
    lift: under ? (wide ? 0.55 : 0.4) : 0.15, room: under ? 0.58 : 0.74, confetti: s.kind === 'count' || (s.kind === 'end' && energy === 'lively') ? 1.15 : null, ...(s.scale ? { scale: s.scale } : {}),
  };
}

/** 立体にする字を行に分ける（2 行まで）。 */
export function solidLines(g: Glyphs, s: MediaScene, size: { W: number; H: number }): (text: string) => { text: string; strong: boolean[] }[] {
  const per = size.W > size.H ? 8 : 5;
  return (text) => {
    const b = layout(g, text, s.kind === 'count' ? [s.number] : s.strong, { x: 0, y: 0, w: per * 100, h: 260, max: 100, lines: 2 });
    return b.lines.map((l) => ({ text: l.chars.map((c) => c.ch).join(''), strong: l.chars.map((c) => c.strong) }));
  };
}

function solid(n: Now): string {
  const s = n.s.scene;
  const spec = solidSpec(s, n, n.energy, n.d, solidLines(n.g, s, n));
  const settled = 1.25;
  const base = n.wide ? n.H * 0.83 : n.H * 0.72;
  const parts = [n.s.backdrop ? '' : solidSvg(n.g, spec, s.solid!.finish, n.c, n.t, n)];
  if (s.accents.includes('burst')) parts.push(burst(n, n.W / 2, n.H * 0.42, settled - 0.2, n.wide ? 520 : 380, n.c.mark));
  if (s.kind === 'count' && s.head) parts.push(centered(n, s.head, n.H * 0.13, 84, 0.1));
  if (s.sub) parts.push(pill(n, s.sub, n.W / 2, base, settled, { w: n.W - n.pad * 2, max: 62 }));
  if (s.kind === 'end') parts.push(contacts(n, s.sub ? base + 120 : base, settled + 0.25));
  return parts.join('');
}

/** 真ん中にそろえた、動きの小さい字。 */
function centered(n: Now, text: string, y: number, max: number, at: number, lines = 2): string {
  const b = fit(n, text, n.s.scene.strong, { x: n.W / 2, y, w: n.W - n.pad * 2, h: max * 2.6, max, lines });
  return drawText(n.g, b, { t: n.t, at, energy: n.k * 0.7, entrance: 'rise', accents: [], pulse: n.pulse }, n.c);
}

function title(n: Now): string {
  const s = n.s.scene;
  const y = n.H * (s.sub ? 0.45 : 0.5);
  const b = fit(n, s.head, s.strong, { x: n.W / 2, y, w: n.W - n.pad * 2, h: n.H * 0.56, max: n.wide ? 240 : 200, lines: n.wide ? 2 : 4 }, true);
  const done = settledAt(b, 0.12);
  return (s.accents.includes('burst') ? burst(n, n.W / 2, y, done - 0.25, Math.max(300, b.w * 0.44), n.c.mark) : '')
    + drawText(n.g, b, { t: n.t, at: 0.12, energy: n.k, entrance: entrance(n), accents: s.accents, pulse: n.pulse, beatNo: n.beatNo }, n.c)
    + pill(n, s.sub, n.W / 2, y + b.h / 2 + (n.wide ? 118 : 130), done, { w: n.W - n.pad * 2, max: 62 });
}

function impact(n: Now): string {
  const s = n.s.scene;
  const y = n.H * (s.sub ? 0.46 : 0.5);
  const b = fit(n, s.head, s.strong, { x: 0, y: 0, w: n.W - n.pad * 1.6, h: n.H * 0.62, max: n.wide ? 330 : 290, lines: n.wide ? 2 : 4, leading: 1.14 }, true);
  const step = Math.min(n.beat, 0.55);
  const hit = (i: number) => 0.08 + i * step + 0.22;
  const last = hit(b.lines.length - 1);
  // 奥から広がる集中線
  const cone = Array.from({ length: 26 }, (_, i) => {
    const a = (i / 26) * Math.PI * 2 + noise(i + n.seed) * 0.16 + n.t * 0.05;
    const w = 0.02 + noise(i * 3 + n.seed) * 0.035;
    const from = (n.wide ? 520 : 470) * (1.05 + noise(i * 7) * 0.4);
    const pt = (q: number, l: number) => `${r(n.W / 2 + Math.cos(q) * l)},${r(y + Math.sin(q) * l)}`;
    return `<polygon points="${pt(a, from)} ${pt(a - w, 1700)} ${pt(a + w, 1700)}" fill="${n.c.shape}" fill-opacity="${(0.13 * Math.min(1, n.k) * clamp(n.t * 4)).toFixed(3)}"/>`;
  }).join('');
  let shake = 0;
  const rows = b.lines.map((l, i) => {
    const p = (n.t - (hit(i) - 0.22)) / 0.26;
    if (p <= 0) return '';
    const since = n.t - hit(i);
    if (since > 0 && since < 0.3) shake += Math.sin(since * 70) * 15 * n.k * (1 - since / 0.3);
    const beatUp = s.accents.includes('pulse') && n.t > last + 0.3 ? n.pulse * 0.045 : 0;
    const one: TextBlock = { ...b, lines: [{ ...l, y: 0 }], h: b.size * 1.14, count: l.chars.length };
    const marks = drawText(n.g, one, { t: n.t, at: hit(i) - 1.2, energy: 0, entrance: 'rise', accents: n.t > last ? s.accents.filter((x) => x !== 'pulse') : [], pulse: 0 }, n.c);
    return group(0, l.y, marks, { s: (1 + (1 - out3(p)) * 1.9) * (1 + beatUp), alpha: p * 2.5, rot: (1 - out3(p)) * (i % 2 ? 7 : -7) * n.k });
  }).join('');
  return cone + ring(n, n.W / 2, y, last, n.wide ? 900 : 700, n.c.mark) + (s.accents.includes('burst') ? burst(n, n.W / 2, y, last, Math.max(320, b.w * 0.46), n.c.mark) : '')
    + group(n.W / 2 + shake, y + shake * 0.6, rows, { rot: n.k > 1.2 ? -3 : 0, s: 1 + 0.02 * clamp(n.t / n.d) }) + pill(n, s.sub, n.W / 2, y + b.h / 2 + 105, last + 0.3, { w: n.W - n.pad * 2, max: 62 });
}

/** 畳みかける言葉の、1 つずつの長さ（拍の数）。字の多い言葉ほど長くし、余りは最後の言葉に足す。 */
export function barrageBeats(words: readonly string[], beats: number): number[] {
  const len = words.map((w) => Math.max(1, [...w].length));
  const out = words.map(() => 1);
  for (let left = beats - out.length; left > 0; left--) {
    const need = out.map((b, i) => len[i]! / b * (i === out.length - 1 ? 1.35 : 1));
    out[need.indexOf(Math.max(...need))]! += 1;
  }
  return out;
}

function barrage(n: Now): string {
  const s = n.s.scene;
  const words = s.lines.length ? s.lines : [s.head];
  const beats = barrageBeats(words, Math.max(words.length, Math.round(n.d / n.beat)));
  const tones: Tone[] = [n.s.tone, n.s.tone === 'pop' ? 'brand' : 'pop', n.s.tone === 'deep' ? 'brand' : 'deep'];
  let at = 0;
  let i = 0;
  while (i < words.length - 1 && n.t >= (at + beats[i]!) * n.beat) at += beats[i++]!;
  const t = n.t - at * n.beat;
  const c = n.palette[tones[i % 3]!];
  const me: Now = { ...n, c, t, s: { ...n.s, tone: tones[i % 3]! }, seed: n.seed + i };
  const b = fit(n, words[i]!, s.strong, { x: 0, y: 0, w: n.W - n.pad * 1.8, h: n.H * 0.55, max: n.wide ? 300 : 260, lines: n.wide ? 2 : 3, leading: 1.14 }, true);
  const p = clamp(t / 0.24);
  const e = out5(p);
  const from = [[-1, 0], [1, 0], [0, 1], [0, -1]][(i + n.seed) % 4]!;
  // 色の替わり目は、光って見えないよう、面を滑らせて替える（1 秒に 3 回より速くは替わらない）
  const before = i > 0 ? n.palette[tones[(i - 1) % 3]!] : null;
  const cover = before && p < 1
    ? `<rect width="${n.W}" height="${n.H}" fill="${before.bg}"/><g transform="translate(${r(from[0]! * n.W * (1 - e))} ${r(from[1]! * n.H * (1 - e))})">${ground(me)}</g>` : ground(me);
  const pulse = 1 + 0.05 * n.k * n.pulse * (t > 0.35 ? 1 : 0);
  return `${cover}${sprinkles({ ...me, t: t + 1 })}${s.head && s.lines.length ? group(n.W / 2, n.H * 0.14, plainText(n.g, layout(n.g, s.head, [], { x: 0, y: 0, w: n.W - n.pad * 2, h: 90, max: 64, lines: 1 }), c.ink), { alpha: n.t * 4 }) : ''}`
    + group(n.W / 2 + from[0]! * (1 - e) * n.W * 0.7, n.H / 2 + from[1]! * (1 - e) * n.H * 0.7, drawText(n.g, b, { t: 9, at: 0, energy: 0, entrance: 'rise', accents: [], pulse: 0 }, c), { s: pulse * (0.7 + 0.3 * back(t / 0.3, 2)), rot: (i % 2 ? 4 : -4) * n.k })
    + ring(me, n.W / 2, n.H / 2, 0.1, n.wide ? 760 : 560, c.mark);
}

/** 数字を、もとの書き方（桁の区切り・小数）のまま数え上げる。 */
export function countText(target: string, k: number): string {
  const value = Number(target.replace(/[,，]/g, ''));
  if (!Number.isFinite(value) || k >= 1) return target;
  const decimals = /\.(\d+)$/.exec(target)?.[1]?.length ?? 0;
  const v = value * k;
  return /[,，]/.test(target) ? v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : v.toFixed(decimals);
}

function count(n: Now): string {
  const s = n.s.scene;
  const y = n.H * 0.52;
  const max = n.W - n.pad * 2;
  const wn = n.g.width(s.number);
  const wu = n.g.width(s.unit) * 0.42;
  const size = Math.min(Math.min(n.wide ? 430 : 400, max / (wn + wu + 0.08), n.H * 0.42) * (s.scale ?? 1), (n.W - 100) / (wn + wu + 0.08), n.H * 0.5);
  const stop = Math.min(1.55, n.d * 0.45);
  const p = (n.t - 0.18) / (stop - 0.18);
  const text = countText(s.number, out3(p));
  const hop = n.t > stop ? 1 + 0.16 * Math.max(0, 1 - (n.t - stop) / 0.3) + n.pulse * 0.02 * n.k : 0.92 + 0.08 * clamp(p);
  const all = (wn + wu + 0.06) * size;
  // 数字は右の端をそろえて置く（桁が増えても、単位が動かない）
  const right = -all / 2 + wn * size;
  const disc = back((n.t - 0.02) / 0.5, 1.5) * (n.wide ? 470 : 500);
  // 数え上がる進み具合を、数字の下の線で見せる
  const bar = Math.min(all, max) * 0.94;
  return `<circle cx="${n.W / 2}" cy="${r(y)}" r="${r(disc)}" fill="${n.c.shape}" fill-opacity="${n.s.tone === 'light' ? 0.1 : 0.08}"/>`
    + rect(n.W / 2 - bar / 2, y + size * 0.6, bar, 16, 8, n.c.shape, ' fill-opacity="0.16"') + rect(n.W / 2 - bar / 2, y + size * 0.6, bar * out3(p), 16, 8, n.c.mark)
    + ring(n, n.W / 2, y, stop, n.wide ? 820 : 640, n.c.mark) + burst(n, n.W / 2, y, stop, Math.max(420, all * 0.5), n.c.mark)
    + group(n.W / 2, y, n.g.text(text, right, 0, size, n.c.strong, 'end') + n.g.text(s.unit, right + size * 0.06, size * 0.2, size * 0.42, n.c.ink), { s: hop, alpha: n.t * 5 })
    + (s.head ? centered(n, s.head, n.H * (n.wide ? 0.14 : 0.2), n.wide ? 92 : 88, 0.05) : '') + (n.k > 0.9 ? confetti(n, n.W / 2, y, stop) : '')
    + pill(n, s.sub, n.W / 2, n.H * (n.wide ? 0.88 : 0.8), stop + 0.15, { w: n.W - n.pad * 2, max: 60 });
}

/** 項目が出る時刻。場面の前半に、拍に合わせてそろえて出す。 */
export function arrivalTimes(d: number, beat: number, count: number, first: number): number[] {
  const step = Math.max(1, Math.floor((d * 0.62 - first) / beat / Math.max(1, count))) * beat;
  return Array.from({ length: count }, (_, i) => first + i * Math.min(step, (d * 0.7) / count));
}
const arrivals = (n: Now, count: number, first: number) => arrivalTimes(n.d, n.beat, count, first);

function list(n: Now): string {
  const s = n.s.scene;
  const head = heading(n, s.head, { y: n.wide ? 96 : 190, max: n.wide ? 100 : 96 }, s.strong);
  const top = head.bottom + (n.wide ? 46 : 70);
  const bottom = n.H - (s.sub ? 190 : 90);
  const rows = s.lines.length;
  const h = Math.min(n.wide ? 204 : 290, (bottom - top) / rows);
  const y0 = top + (bottom - top - h * rows) / 2;
  const at = arrivals(n, rows, s.head ? 0.5 : 0.2);
  const w = n.W - n.pad * 2;
  const q = Math.min(h * 0.32, 60);
  const blocks = s.lines.map((l) => fit(n, l, s.strong, { x: 0, y: 0, w: w - q * 2 - 120, h: h * 0.84, max: Math.min(98, h * 0.52), lines: h > 150 && !n.wide ? 2 : 1, align: 'start' }));
  const size = Math.min(...blocks.map((b) => b.size));
  return head.svg + s.lines.map((l, i) => {
    const t = n.t - at[i]!;
    if (t <= 0) return '';
    const b = layout(n.g, l, s.strong, { x: q * 2 + 78, y: 0, w: w - q * 2 - 120, h: h * 0.84, max: size, lines: 2, align: 'start' });
    const e = out5(t / 0.42);
    const latest = i === rows - 1 || n.t < at[i + 1]!;
    const lift = latest ? 1 : 0;
    const number = String(i + 1);
    return group(n.pad + (1 - e) * 260, y0 + h * (i + 0.5), rect(0, -h * 0.42, w, h * 0.84, 26, n.s.tone === 'light' ? '#ffffff' : n.c.shape, ` fill-opacity="${n.s.tone === 'light' ? (lift ? 1 : 0.7) : (lift ? 0.17 : 0.08)}"`)
      + group(q + 36, 0, `<circle r="${r(q)}" fill="${n.c.mark}"/>${n.g.text(number, 0, 0, q * 1.15, n.c.onMark, 'middle')}`, { s: back((t - 0.08) / 0.4, 2.6 * n.k) }) + plainText(n.g, b, n.c.ink, n.c.strong), { alpha: t * 5, s: 1 + 0.02 * lift * Math.max(0, 1 - t / 0.5) });
  }).join('') + pill(n, s.sub, n.W / 2, n.H - 105, at.at(-1)! + 0.45, { w: n.W - n.pad * 2, max: 56 });
}

/** 右（縦長では下）を指す矢印。 */
const chevron = (size: number, color: string, down: boolean) => `<path d="M${-size * 0.4} ${-size}L${size * 0.5} 0L${-size * 0.4} ${size}" fill="none" stroke="${color}" stroke-width="${r(size * 0.52)}" stroke-linecap="round" stroke-linejoin="round"${down ? ' transform="rotate(90)"' : ''}/>`;

function flow(n: Now): string {
  const s = n.s.scene;
  const head = heading(n, s.head, { y: n.wide ? 96 : 190, max: n.wide ? 100 : 96 }, s.strong);
  const top = head.bottom + 60;
  const bottom = n.H - (s.sub ? 190 : 100);
  const count = s.lines.length;
  const gap = n.wide ? 84 : 84;
  const w = n.wide ? Math.min(560, (n.W - n.pad * 2 - gap * (count - 1)) / count) : n.W - n.pad * 2;
  const h = n.wide ? Math.min(470, bottom - top) : Math.min(300, (bottom - top - gap * (count - 1)) / count);
  const x0 = (n.W - (n.wide ? w * count + gap * (count - 1) : w)) / 2;
  const y0 = top + (bottom - top - (n.wide ? h : h * count + gap * (count - 1))) / 2;
  const at = arrivals(n, count, s.head ? 0.5 : 0.2);
  const card = n.s.tone === 'light' ? '#ffffff' : n.c.shape;
  const q = n.wide ? 50 : Math.min(48, h * 0.26);
  const box = (max: number) => (n.wide ? { x: w / 2, y: h * 0.58, w: w - 56, h: h * 0.62, max, lines: 4 } : { x: q * 2 + 80, y: h / 2, w: w - q * 2 - 120, h: h * 0.8, max, lines: 2, align: 'start' as const });
  const size = Math.min(...s.lines.map((l) => fit(n, l, s.strong, box(86)).size));
  return head.svg + s.lines.map((l, i) => {
    const t = n.t - at[i]!;
    if (t <= 0) return '';
    const x = n.wide ? x0 + i * (w + gap) : x0;
    const y = n.wide ? y0 : y0 + i * (h + gap);
    const b = layout(n.g, l, s.strong, box(size));
    const badge = group(n.wide ? w / 2 : q + 38, n.wide ? 0 : h / 2, `<circle r="${r(q)}" fill="${n.c.mark}"/>${n.g.text(String(i + 1), 0, 0, q * 1.15, n.c.onMark, 'middle')}`, { s: back((t - 0.12) / 0.4, 2.8 * n.k) });
    const body = `<g transform="translate(${r(-w / 2)} ${r(-h / 2)})">${rect(0, 0, w, h, 30, card, ` fill-opacity="${n.s.tone === 'light' ? 1 : 0.13}"`)}${plainText(n.g, b, n.c.ink, n.c.strong)}${badge}</g>`;
    const arrow = i > 0 ? group(n.wide ? x - gap / 2 - (1 - out3(t / 0.35)) * 40 : n.W / 2, n.wide ? y + h / 2 : y - gap / 2 - (1 - out3(t / 0.35)) * 30, chevron(26, n.c.mark, !n.wide), { alpha: t * 5, s: 1 + n.pulse * 0.14 * n.k }) : '';
    return arrow + group(x + w / 2, y + h / 2, body, { s: 0.6 + 0.4 * back(t / 0.42, 1.6 * n.k), alpha: t * 5 });
  }).join('') + pill(n, s.sub, n.W / 2, n.H - 105, at.at(-1)! + 0.45, { w: n.W - n.pad * 2, max: 56 });
}

function versus(n: Now): string {
  const s = n.s.scene;
  const head = heading(n, s.head, { y: n.wide ? 90 : 170, max: n.wide ? 96 : 92 }, s.strong);
  const top = head.bottom + 54;
  const bottom = n.H - (s.sub ? 200 : 100);
  const second = Math.min(0.2 + Math.max(2, Math.round(n.d * 0.3 / n.beat)) * n.beat, n.d * 0.45);
  const gap = 34;
  const w = n.wide ? (n.W - n.pad * 2 - gap) / 2 : n.W - n.pad * 2;
  const h = n.wide ? bottom - top : (bottom - top - gap) / 2;
  const card = (i: number, at: number) => {
    const t = n.t - at;
    if (t <= 0) return '';
    const cx = n.wide ? n.pad + w / 2 + i * (w + gap) : n.W / 2;
    const cy = n.wide ? top + h / 2 : top + h / 2 + i * (h + gap);
    const e = out5(t / 0.5);
    const b = fit(n, s.lines[i] ?? '', s.strong, { x: 0, y: 0, w: w - 110, h: h * 0.8, max: n.wide ? 132 : 118, lines: 4 });
    const main = i === 1;
    const fill = main ? n.c.mark : n.s.tone === 'light' ? '#ffffff' : n.c.shape;
    const bump = main && s.accents.includes('pulse') ? n.pulse * 0.025 : 0;
    return group(cx + (n.wide ? (i ? 1 : -1) * (1 - e) * n.W * 0.6 : (i ? 1 : -1) * (1 - e) * n.W), cy,
      rect(-w / 2, -h / 2, w, h, 36, fill, main ? '' : ` fill-opacity="${n.s.tone === 'light' ? 0.85 : 0.14}"`) + plainText(n.g, b, main ? n.c.onMark : n.c.ink), { s: 1 + bump, alpha: !main && n.t > second ? 1 - 0.38 * clamp((n.t - second) / 0.4) : 1 });
  };
  const p = (n.t - second - 0.3) / 0.4;
  const mx = n.wide ? n.W / 2 : n.W / 2;
  const my = n.wide ? top + h / 2 : top + h + gap / 2;
  return head.svg + card(0, 0.25) + card(1, second)
    + (p > 0 ? group(mx, my, `<circle r="66" fill="${n.c.bg}"/><circle r="54" fill="${n.c.ink}"/>${chevron(19, n.c.bg, !n.wide)}`, { s: back(p, 2.6 * n.k) }) : '')
    + (s.accents.includes('burst') ? burst(n, n.wide ? n.W * 0.75 : n.W / 2, n.wide ? top + h / 2 : top + h * 1.5 + gap, second + 0.2, w * 0.45, n.c.strong) : '')
    + pill(n, s.sub, n.W / 2, n.H - 110, second + 0.7, { w: n.W - n.pad * 2, max: 56 });
}

/** 絵を、範囲いっぱいに切り抜いて置く。`zoom` で寄り、`dx`・`dy` でずらす。 */
function cover(p: MotionPicture, W: number, H: number, zoom: number, dx: number, dy: number): string {
  const s = Math.max(W / p.w, H / p.h) * zoom;
  const [w, h] = [p.w * s, p.h * s];
  return `<image href="${p.href}" x="${((W - w) / 2 + dx * (w - W) / 2).toFixed(2)}" y="${((H - h) / 2 + dy * (h - H) / 2).toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" preserveAspectRatio="none"/>`;
}

/** 画面いっぱいの絵を、寄りながら少しずつ動かす。 */
const moving = (n: Now, p: MotionPicture) => cover(p, n.W, n.H, n.seed % 2 ? mix(1.16, 1.05, n.t / n.d) : mix(1.05, 1.16, n.t / n.d), mix(-0.7, 0.7, n.t / n.d) * (n.seed % 3 === 0 ? 1 : -1), 0);

/** 絵の右上の「イメージ」。`right` は絵の右の端。 */
const imageMark = (n: Now, right = n.W) => (n.s.mark ? `<g opacity="0.82">${n.g.text('イメージ', right - 34, 42, 26, '#ffffff', 'end')}</g>` : '');

/** 画面と絵の向きが大きく違うか。4:3 の写真くらいまでは切り抜き、それより細長いものは片側に置く（第64.6節）。 */
const crossed = (n: Now, p: { w: number; h: number }) => (n.wide ? p.h / p.w > 1.5 : p.w / p.h > 1.5);

/** 画面と向きの違う絵か動画を片側に置き、残りに字を組む。縦の画面では上、横の画面では左。 */
function beside(n: Now, p: { w: number; h: number }, media: (w: number, h: number) => string): string {
  const s = n.s.scene;
  const [w, h] = n.wide ? [Math.round(Math.min(n.W * 0.46, n.H * p.w / p.h)), n.H] : [n.W, Math.round(Math.min(n.H * 0.5, n.W * p.h / p.w))];
  const e = out5(n.t / 0.5);
  const area = n.wide ? { x: w + (n.W - w) / 2, y: n.H / 2, w: n.W - w - 170, h: n.H * 0.6 } : { x: n.W / 2, y: h + (n.H - h) / 2, w: n.W - n.pad * 2, h: (n.H - h) * 0.6 };
  const y = area.y - (s.sub ? 60 : 0);
  const b = fit(n, s.head, s.strong, { x: area.x, y, w: area.w, h: area.h, max: n.wide ? 170 : 180, lines: 4 });
  const done = settledAt(b, 0.35);
  const line = n.wide ? rect(w, 0, 16, n.H * e, 0, n.c.mark) : rect(0, h, n.W * e, 16, 0, n.c.mark);
  return `${ground(n)}<defs><clipPath id="half"><rect width="${w}" height="${h}"/></clipPath></defs><g transform="translate(${n.wide ? r(-(1 - e) * w) : 0} ${n.wide ? 0 : r(-(1 - e) * h)})"><g clip-path="url(#half)">${media(w, h)}</g>${imageMark(n, w)}</g>${line}`
    + (s.accents.includes('burst') ? burst(n, area.x, y, done - 0.2, Math.max(260, b.w * 0.45), n.c.mark) : '')
    + drawText(n.g, b, { t: n.t, at: 0.35, energy: n.k, entrance: entrance(n), accents: s.accents, pulse: n.pulse, beatNo: n.beatNo }, n.c)
    + pill(n, s.sub, area.x, y + b.h / 2 + 100, done, { w: area.w + 60, max: 56 });
}

/** AI の動画の上に、大きな字を重ねる。動画のコマが無ければ、始まりの絵で「写真に帯」にする。 */
function movie(n: Now): string {
  const s = n.s.scene;
  const film = n.s.film;
  const shot = film?.frame(n.t);
  if (!film || !shot) return photo(n);
  const image = (w: number, h: number) => cover({ href: shot, w: film.w, h: film.h }, w, h, 1, 0, 0);
  if (crossed(n, film)) return beside(n, film, image);
  const c: ToneColors = { ...n.palette.brand, ink: '#ffffff', strong: n.palette.strongOnPhoto };
  const y = n.H * (s.sub ? (n.wide ? 0.66 : 0.68) : 0.74);
  const b = fit(n, s.head, s.strong, { x: n.W / 2, y, w: n.W - n.pad * 2, h: n.H * 0.36, max: n.wide ? 210 : 180, lines: n.wide ? 2 : 3, leading: 1.16 }, true);
  const at = 0.45;
  const done = settledAt(b, at);
  // 動く絵の上でも読めるよう、下を暗くし、字の後ろに影を敷く
  const shadow = drawText(n.g, { ...b, lines: b.lines.map((l) => ({ ...l, y: l.y + b.size * 0.05, chars: l.chars.map((x) => ({ ...x, x: x.x + b.size * 0.03, strong: false })) })) },
    { t: n.t, at, energy: n.k, entrance: entrance(n), accents: [], pulse: n.pulse, beatNo: n.beatNo }, { ...c, ink: '#000000', strong: '#000000' });
  return `${image(n.W, n.H)}<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.3" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.62"/></linearGradient></defs><rect width="${n.W}" height="${n.H}" fill="url(#shade)"/>`
    + (s.accents.includes('burst') ? burst(n, n.W / 2, y, done - 0.25, Math.max(300, b.w * 0.44), c.mark) : '') + `<g opacity="0.45">${shadow}</g>`
    + drawText(n.g, b, { t: n.t, at, energy: n.k, entrance: entrance(n), accents: s.accents, pulse: n.pulse, beatNo: n.beatNo }, c)
    + pill({ ...n, c }, s.sub, n.W / 2, y + b.h / 2 + (n.wide ? 76 : 96), done, { w: n.W - n.pad * 2, max: 58 }) + imageMark(n);
}

function photo(n: Now): string {
  const s = n.s.scene;
  const picture = n.s.pictures[0];
  if (!picture) return `${ground(n)}${sprinkles(n)}${title(n)}`;
  if (crossed(n, picture)) return beside(n, picture, (w, h) => cover(picture, w, h, mix(1.02, 1.12, n.t / n.d), 0, 0));
  const c: ToneColors = { ...n.palette.brand, strong: n.palette.strongOnPhoto };
  const w = n.wide ? n.W * 0.74 : n.W - 60;
  const b = fit(n, s.head, s.strong, { x: n.pad, y: 0, w: w - n.pad - 90, h: n.H * 0.34, max: n.wide ? 136 : 122, lines: n.wide ? 2 : 3, align: 'start', leading: 1.2 });
  const h = b.h + 74;
  const y = n.H - (s.sub ? 220 : 130) - h / 2;
  const e = out5((n.t - 0.12) / 0.5);
  const e2 = out5((n.t - 0.22) / 0.5);
  const width = b.w + n.pad + 80;
  // 帯は、差し色の細い帯が先に走り、会社の色の帯が追いかける
  const band = (len: number, fill: string, dy: number) => (len <= 0 ? '' : `<polygon points="-10,${r(y - h / 2 + dy)} ${r(len + 46)},${r(y - h / 2 + dy)} ${r(len)},${r(y + h / 2 + dy)} -10,${r(y + h / 2 + dy)}" fill="${fill}"/>`);
  const lines = { ...b, lines: b.lines.map((l) => ({ ...l, y: l.y + y })) };
  const t = (n.t - 0.75) / 0.4;
  const under = s.sub ? layout(n.g, s.sub, [], { x: n.pad, y: 0, w: w - n.pad - 60, h: 80, max: 58, lines: 1, align: 'start' }) : null;
  const uy = y + h / 2 + 62;
  return moving(n, picture) + `<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.4" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.45"/></linearGradient></defs><rect width="${n.W}" height="${n.H}" fill="url(#shade)"/>`
    + band((width + 26) * e, c.mark, 14) + band(width * e2, c.bg, 0)
    + drawText(n.g, lines, { t: n.t, at: 0.42, energy: n.k * 0.9, entrance: n.k < 0.9 ? 'rise' : 'pop', accents: s.accents.filter((a) => a !== 'burst'), pulse: n.pulse }, c)
    + (under && t > 0 ? group(-(1 - out5(t)) * 300, 0, rect(-10, uy - 46, under.w + n.pad + 50, 92, 0, '#ffffff', ' fill-opacity="0.95"') + `<g transform="translate(0 ${r(uy)})">${plainText(n.g, under, c.bg)}</g>`, { alpha: t * 3 }) : '') + imageMark(n);
}

function photos(n: Now): string {
  const s = n.s.scene;
  const list = n.s.pictures.slice(0, 4);
  if (list.length < 2) return photo(n);
  const m = list.length;
  const headH = s.head ? (n.wide ? 210 : 300) : 60;
  const area = { x: n.pad * 0.7, y: 70, w: n.W - n.pad * 1.4, h: n.H - 70 - headH - 40 };
  const cols = n.wide ? m : m === 2 ? 1 : 2;
  const rows = Math.ceil(m / cols);
  const gap = 44;
  const cw = (area.w - gap * (cols - 1)) / cols;
  const ch = (area.h - gap * (rows - 1)) / rows;
  const at = arrivals(n, m, 0.15);
  const cards = list.map((p, i) => {
    const t = n.t - at[i]!;
    if (t <= 0) return '';
    const row = Math.floor(i / cols);
    const lone = m === 3 && !n.wide && row === 1;
    const w = lone ? area.w : cw;
    const x = area.x + (lone ? area.w / 2 : (i % cols) * (cw + gap) + cw / 2);
    const y = area.y + row * (ch + gap) + ch / 2;
    const id = `card${i}`;
    const e = out5(t / 0.42);
    const tilt = (i % 2 ? 1.8 : -2) * (0.5 + n.k * 0.5);
    return group(x, y - (1 - e) * 160, `${rect(-w / 2 + 14, -ch / 2 + 20, w, ch, 18, '#000000', ' fill-opacity="0.28"')}${rect(-w / 2, -ch / 2, w, ch, 18, '#ffffff')}`
      + `<clipPath id="${id}"><rect x="${r(-w / 2 + 16)}" y="${r(-ch / 2 + 16)}" width="${r(w - 32)}" height="${r(ch - 32)}" rx="8"/></clipPath><g clip-path="url(#${id})"><g transform="translate(${r(-w / 2 + 16)} ${r(-ch / 2 + 16)})">${cover(p, w - 32, ch - 32, 1.04 + 0.05 * (n.t / n.d), 0, 0)}</g></g>`,
    { s: 1.35 - 0.35 * back(t / 0.42, 1.3 * n.k), rot: tilt + (1 - e) * (i % 2 ? 14 : -14) * n.k, alpha: t * 6 });
  }).join('');
  return ground(n) + cards + (s.head ? centered(n, s.head, n.H - headH / 2 - (s.sub ? 40 : 4), n.wide ? 96 : 92, 0.3) : '')
    + (s.sub ? centered({ ...n, c: { ...n.c, ink: n.c.strong } }, s.sub, n.H - 52, 48, at.at(-1)! + 0.3, 1) : '') + imageMark(n);
}

function when(n: Now): string {
  const s = n.s.scene;
  const count = s.lines.length;
  const headY = n.H * (n.wide ? 0.16 : 0.17);
  const at = arrivals(n, count, s.head ? 0.45 : 0.15);
  const top = s.head ? headY + 110 : 90;
  const bottom = n.H - (s.sub ? 200 : 80);
  // いちばん上の札（日時）を大きくする
  const weights = s.lines.map((_, i) => (i ? 1 : 1.45));
  const unit = Math.min(n.wide ? 210 : 240, (bottom - top) / weights.reduce((a, b) => a + b, 0));
  let y = top + (bottom - top - unit * weights.reduce((a, b) => a + b, 0)) / 2;
  const cards = s.lines.map((l, i) => {
    const h = unit * weights[i]!;
    const cy = y + h / 2;
    y += h;
    const t = n.t - at[i]!;
    if (t <= 0) return '';
    const b = fit(n, l, s.strong, { x: 0, y: 0, w: n.W - n.pad * 2 - 130, h: h * 0.78, max: Math.min(i ? 96 : 150, h * 0.62), lines: n.wide ? 1 : 2, leading: 1.16 });
    const w = b.w + 130;
    const [bh, first] = [Math.min(h * 0.86, b.h + 60), i === 0];
    const tilt = (i % 2 ? 1 : -1) * 1.6 * n.k;
    const p = out5(t / 0.3);
    return group(n.W / 2, cy, rect(-w / 2 + 10, -bh / 2 + 14, w, bh, 20, '#000000', ' fill-opacity="0.22"') + rect(-w / 2, -bh / 2, w, bh, 20, first ? n.c.mark : '#ffffff') + rect(-w / 2 + 14, -bh / 2 + 14, w - 28, bh - 28, 11, 'none', ` stroke="${first ? n.c.onMark : n.c.bg}" stroke-opacity="0.35" stroke-width="3"`)
      + plainText(n.g, b, first ? n.c.onMark : n.palette.light.ink), { s: 1.7 - 0.7 * p + (first ? n.pulse * 0.02 * n.k : 0), rot: tilt + (1 - p) * (i % 2 ? 9 : -9), alpha: t * 7 });
  }).join('');
  return (s.head ? centered(n, s.head, headY, n.wide ? 104 : 100, 0.06) : '') + cards + pill(n, s.sub, n.W / 2, n.H - 110, at.at(-1)! + 0.4, { w: n.W - n.pad * 2, max: 56 });
}

/** 締めの連絡先。 */
function contacts(n: Now, y: number, at: number): string {
  const lines = n.s.scene.lines.slice(0, 3);
  return lines.map((l, i) => {
    const p = (n.t - at - i * 0.12) / 0.4;
    if (p <= 0) return '';
    const b = layout(n.g, l, [], { x: n.W / 2, y: y + i * 76, w: n.W - n.pad * 2, h: 70, max: 52, lines: 1 });
    return `<g opacity="${clamp(p * 1.6).toFixed(2)}" transform="translate(0 ${r((1 - out3(p)) * 40)})">${plainText(n.g, b, n.c.ink)}</g>`;
  }).join('');
}

function end(n: Now): string {
  const s = n.s.scene;
  const logo = n.logo;
  const rows = Math.min(3, s.lines.length);
  const under = (s.sub ? 130 : 0) + rows * 76;
  const lh = logo ? (n.wide ? 210 : 260) : 0;
  const b = fit(n, s.head, s.strong, { x: n.W / 2, y: 0, w: n.W - n.pad * 2, h: n.H * 0.36, max: n.wide ? 190 : 160, lines: n.wide ? 1 : 3 }, true);
  const total = lh + (lh ? 50 : 0) + b.h + (under ? 60 + under : 0);
  let y = (n.H - total) / 2;
  const parts: string[] = [];
  if (logo) {
    const k = Math.min((lh - 40) / logo.h, (n.W * 0.5) / logo.w);
    const [w, h] = [logo.w * k, logo.h * k];
    parts.push(group(n.W / 2, y + lh / 2, `${rect(-w / 2 - 44, -lh / 2, w + 88, lh, 32, '#ffffff')}<image href="${logo.href}" x="${r(-w / 2)}" y="${r(-h / 2)}" width="${r(w)}" height="${r(h)}"/>`, { s: back((n.t - 0.05) / 0.5, 1.8 * n.k) }));
    y += lh + 50;
  }
  const cy = y + b.h / 2;
  const block = { ...b, lines: b.lines.map((l) => ({ ...l, y: l.y + cy })) };
  const start = logo ? 0.35 : 0.12;
  const done = settledAt(b, start);
  parts.push((s.accents.includes('burst') ? burst(n, n.W / 2, cy, done - 0.2, Math.max(320, b.w * 0.5), n.c.mark) : '') + drawText(n.g, block, { t: n.t, at: start, energy: n.k, entrance: entrance(n), accents: s.accents, pulse: n.pulse, beatNo: n.beatNo }, n.c));
  y += b.h + 60;
  if (s.sub) { parts.push(pill(n, s.sub, n.W / 2, y + 45, done, { w: n.W - n.pad * 2, max: 58, lines: 1 })); y += 130; }
  parts.push(contacts(n, y + 38, done + 0.2));
  return (n.k > 1.2 ? confetti(n, n.W / 2, cy, done - 0.1) : '') + parts.join('');
}

const KINDS: Record<MediaScene['kind'], (n: Now) => string> = { title, impact, barrage, count, list, flow, versus, photo, photos, movie, when, end };
/** 左上に見出しを置く型。重なるので、小さな飾りは出さない。 */
const HEADED = new Set<MediaScene['kind']>(['list', 'flow', 'versus']);
/** 地を自分で描く型。 */
const OWN_GROUND = new Set<MediaScene['kind']>(['barrage', 'photo', 'photos', 'movie']);

/**
 * 場面の、ある時刻の絵（SVG の中身）。
 *
 * @param i 何番目の場面か（飾りと出方を変える番号）
 * @param t 場面の始まりからの秒
 * @param d 場面の長さ（秒）
 */
export function drawScene(x: DrawContext, s: MotionScene, i: number, t: number, d: number): string {
  const inBeat = (t % x.beat) / x.beat;
  const n: Now = {
    ...x, s, c: x.palette[s.tone], k: ENERGY[x.energy], t, d, seed: i, pulse: Math.max(0, 1 - inBeat / 0.55) ** 2, beatNo: Math.floor(t / x.beat), wide: x.W > x.H, pad: x.W > x.H ? 120 : 84,
  };
  if (s.scene.solid) {
    const own = s.backdrop?.(t);
    return (own ? `<image href="${own}" width="${x.W}" height="${x.H}" preserveAspectRatio="none"/>` : ground(n)) + solid(own ? n : { ...n, s: { ...s, backdrop: undefined } });
  }
  if (OWN_GROUND.has(s.scene.kind)) return KINDS[s.scene.kind](n);
  // 字がそろった後も止まって見えないよう、場面の終わりまで、ゆっくり寄り続ける
  const near = 1 + 0.035 * clamp(t / d) * Math.min(1, n.k + 0.2);
  return `${ground(n)}${HEADED.has(s.scene.kind) ? '' : sprinkles(n)}<g transform="translate(${r(x.W / 2 * (1 - near))} ${r(x.H / 2 * (1 - near))}) scale(${near.toFixed(4)})">${KINDS[s.scene.kind](n)}</g>`;
}

/** 場面の切り替えにかける時間（秒）。 */
export const TRANSITION = MEDIA_TRANSITION_SECONDS;

/** 切り替えの途中の絵。前の場面の上に、次の場面を出していく。 */
export function drawTransition(kind: 'bands' | 'circle' | 'push' | 'cross', x: DrawContext, a: { svg: string; tone: Tone }, b: { svg: string; tone: Tone }, p: number, i: number): string {
  const { W, H } = x;
  const lead = x.palette[b.tone].mark;
  if (kind === 'cross') return `${a.svg}<g opacity="${clamp(p).toFixed(3)}">${b.svg}</g>`;
  if (kind === 'push') {
    const e = mediaEase.inOut(p);
    const [dx, dy] = W > H ? [W, 0] : [0, H];
    return `<g transform="translate(${r(-dx * e)} ${r(-dy * e)})">${a.svg}</g><g transform="translate(${r(dx * (1 - e))} ${r(dy * (1 - e))})">${b.svg}</g>`;
  }
  const id = `cut${i}`;
  if (kind === 'circle') {
    const full = Math.hypot(W, H) / 2 + 20;
    return `${a.svg}<circle cx="${W / 2}" cy="${H / 2}" r="${r(full * out3(p * 1.25))}" fill="${lead}"/><clipPath id="${id}"><circle cx="${W / 2}" cy="${H / 2}" r="${r(full * in3(p))}"/></clipPath><g clip-path="url(#${id})">${b.svg}</g>`;
  }
  const n = 5;
  const h = H / n;
  const reach = (delay: number, k: number) => (W + 200) * out3((p - k * 0.07 - delay) / 0.62);
  const shape = (delay: number) => Array.from({ length: n }, (_, k) => { const w = reach(delay, k); return w <= 0 ? '' : `<polygon points="-10,${r(k * h - 1)} ${r(w)},${r(k * h - 1)} ${r(w - 70)},${r((k + 1) * h + 1)} -10,${r((k + 1) * h + 1)}"/>`; }).join('');
  return `${a.svg}<g fill="${lead}">${shape(0)}</g><clipPath id="${id}">${shape(0.12)}</clipPath><g clip-path="url(#${id})">${b.svg}</g>`;
}
