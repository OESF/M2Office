/**
 * @file 動く文字の、字の組み方と強め方（仕様書 第64.7節）。字を行に分けて大きさを決め、1 字ずつ動かして描く。
 */

import { mediaEase, type MediaAccent } from '@m2office/shared';
import { wordPieces } from '../../columns/cover.js';
import { r, type Glyphs } from './glyphs.js';
import type { ToneColors } from './palette.js';

const { clamp, out3, back, noise } = mediaEase;

/** 組んだ字の 1 行。`x` は左端、`y` は真ん中の高さ。 */
export interface TextLine { chars: { ch: string; x: number; strong: boolean }[]; x: number; y: number; w: number }

/** 組んだ字。 */
export interface TextBlock { size: number; lines: TextLine[]; w: number; h: number; top: number; count: number }

/** 組む範囲。`x` は、左ぞろえなら左端、中央ぞろえなら真ん中。`y` は真ん中の高さ。 */
export interface TextBox { x: number; y: number; w: number; h: number; max: number; lines: number; align?: 'middle' | 'start'; leading?: number }

/** 強める言葉の字に印を付ける。 */
export function strongChars(text: string, strong: readonly string[]): boolean[] {
  const chars = [...text];
  const on = chars.map(() => false);
  for (const word of strong) {
    const w = [...word];
    if (!w.length) continue;
    for (let i = 0; i + w.length <= chars.length; i++) if (w.every((c, k) => chars[i + k] === c)) for (let k = 0; k < w.length; k++) on[i + k] = true;
  }
  return on;
}

/** 行を替えてよい所で分けた言葉。強める言葉・数と単位・月日・かっこの中は割らない。 */
export function unbroken(text: string, strong: readonly string[]): string[] {
  const out: string[] = [];
  for (const w of wordPieces(text, Infinity)) {
    const last = out.at(-1);
    const joined = last !== undefined && (/[（「『【〔(]$/.test(last) || (/[0-9０-９]\s?$/.test(last) && /^[^\s、。]/.test(w)) || (/[0-9０-９]月$/.test(last) && /^[0-9０-９]/.test(w)) || (/^[（(]/.test(w) && /[日月]$/.test(last)));
    if (joined) out[out.length - 1] = last + w;
    else out.push(w);
  }
  for (const word of strong) {
    const at = text.indexOf(word);
    if (!word || at < 0) continue;
    // 強める言葉にかかる切れ目をつなぐ
    for (let i = 0, from = 0; i < out.length - 1;) {
      const cut = from + out[i]!.length;
      if (cut > at && cut < at + word.length) out.splice(i, 2, out[i]! + out[i + 1]!);
      else { from = cut; i++; }
    }
  }
  return out;
}

/** 言葉を、いちばん少ない行に、長さをそろえて並べる。1 行に入らない言葉があれば `null`。 */
function rowsOf(words: readonly string[], width: (s: string) => number, max: number): string[] | null {
  const fill = (limit: number): string[] | null => {
    const rows: string[] = [];
    let cur = '';
    for (const w of words) {
      if (width(w.trim()) > limit) return null;
      if (cur && width((cur + w).trim()) > limit) { rows.push(cur.trim()); cur = w; } else cur += w;
    }
    if (cur.trim()) rows.push(cur.trim());
    return rows;
  };
  const best = fill(max);
  if (!best || best.length < 2) return best;
  // 同じ行の数に収まるいちばん狭い幅にすると、行の長さがそろう
  let rows = best;
  for (let k = 0.94; k > 0.4; k -= 0.06) { const next = fill(max * k); if (!next || next.length > best.length) break; rows = next; }
  return rows;
}

/** 字を、範囲に収まるいちばん大きい大きさで組む。行の割れ目は言葉の切れ目にする。 */
export function layout(g: Glyphs, text: string, strong: readonly string[], b: TextBox): TextBlock {
  const leading = b.leading ?? 1.24;
  let size = b.max;
  const parts = text.split('\n').filter((x) => x.trim()).map((x) => unbroken(x, strong));
  let rows: string[] = [];
  for (; size > 22; size = Math.floor(size * 0.95)) {
    const got = parts.map((x) => rowsOf(x, (y) => g.width(y), b.w / size));
    rows = got.flatMap((x) => x ?? []);
    if (got.every((x) => x) && rows.length <= b.lines && rows.length * size * leading <= b.h + size * 0.12) break;
  }
  // 強める印は、行に分ける前の文で付ける（言葉が行をまたいでも残す）
  const marks = strongChars(text.replace(/\n/g, ''), strong);
  const all = [...text.replace(/\n/g, '')];
  let at = 0;
  const h = rows.length * size * leading;
  const lines = rows.map((row, i): TextLine => {
    const w = g.width(row) * size;
    const x = b.align === 'start' ? b.x : b.x - w / 2;
    const chars = g.centers(row, size).map((c) => {
      while (at < all.length && all[at] !== c.ch) at++;
      return { ch: c.ch, x: x + c.x, strong: marks[at++] ?? false };
    });
    return { chars, x, w, y: b.y - h / 2 + (i + 0.5) * size * leading };
  });
  return { size, lines, w: Math.max(0, ...lines.map((l) => l.w)), h, top: b.y - h / 2, count: lines.reduce((n, l) => n + l.chars.length, 0) };
}

/** 1 字ずつの出方。 */
export type Entrance = 'pop' | 'rise' | 'drop' | 'swing';

/** 動かし方。 */
export interface TextMotion {
  t: number;
  /** 出始める時刻 */
  at: number;
  /** 動きの強さの倍率 */
  energy: number;
  entrance: Entrance;
  accents: readonly MediaAccent[];
  /** 拍の強さ（1 が拍の頭で、0 まで下がる） */
  pulse: number;
  /** 何拍目か。渡すと、そろった後の字が、1 字おきに拍で跳ねる */
  beatNo?: number;
}

/** 1 字ごとの出る間隔（秒）。字が多いほど詰める。 */
const gapOf = (count: number) => Math.min(0.065, 0.75 / Math.max(1, count));

/** 字がすべて出そろう時刻。 */
export const settledAt = (b: TextBlock, at: number): number => at + gapOf(b.count) * b.count + 0.34;

/** 強める字の、行ごとの範囲。強める字が無ければ、最後の行の全部。 */
function strongRanges(b: TextBlock): { x0: number; x1: number; y: number }[] {
  const out: { x0: number; x1: number; y: number }[] = [];
  for (const l of b.lines) {
    let from = -1;
    l.chars.forEach((c, i) => {
      if (c.strong && from < 0) from = i;
      if (from >= 0 && (!c.strong || i === l.chars.length - 1)) {
        const to = c.strong ? i : i - 1;
        out.push({ x0: l.chars[from]!.x - b.size / 2, x1: l.chars[to]!.x + b.size / 2, y: l.y });
        from = -1;
      }
    });
  }
  const last = b.lines.at(-1);
  return out.length || !last ? out : [{ x0: last.x, x1: last.x + last.w, y: last.y }];
}

/** 字の後ろに描く強め（蛍光ペン）。 */
function behind(b: TextBlock, m: TextMotion, c: ToneColors): string {
  if (!m.accents.includes('marker')) return '';
  const start = settledAt(b, m.at) - 0.25;
  return strongRanges(b).map((s, i) => {
    const p = out3((m.t - start - i * 0.16) / 0.32);
    if (p <= 0) return '';
    const w = (s.x1 - s.x0 + b.size * 0.24) * p;
    const h = b.size * 1.1;
    const x = s.x0 - b.size * 0.12;
    const k = b.size * 0.09;
    return `<polygon points="${r(x + k)},${r(s.y - h / 2)} ${r(x + w + k)},${r(s.y - h / 2)} ${r(x + w - k)},${r(s.y + h / 2)} ${r(x - k)},${r(s.y + h / 2)}" fill="${c.mark}"/>`;
  }).join('');
}

/** 字の前に描く強め（下線・丸）。 */
function front(b: TextBlock, m: TextMotion, c: ToneColors): string {
  const out: string[] = [];
  const start = settledAt(b, m.at) - 0.1;
  const ranges = strongRanges(b);
  if (m.accents.includes('underline')) {
    ranges.forEach((s, i) => {
      const p = out3((m.t - start - i * 0.16) / 0.4);
      if (p <= 0) return;
      const y = s.y + b.size * 0.6;
      const w = (s.x1 - s.x0) * p;
      const k = b.size * 0.055;
      // 筆で引いたように、始まりが細く、終わりが少し上がる
      out.push(`<path d="M${r(s.x0)} ${r(y + k)}Q${r(s.x0 + w * 0.5)} ${r(y - k * 1.2)} ${r(s.x0 + w)} ${r(y - k)}Q${r(s.x0 + w + k)} ${r(y)} ${r(s.x0 + w)} ${r(y + k * 0.7)}Q${r(s.x0 + w * 0.5)} ${r(y + k * 0.8)} ${r(s.x0)} ${r(y + k * 1.5)}Z" fill="${c.mark}"/>`);
    });
  }
  if (m.accents.includes('circle')) {
    ranges.slice(0, 2).forEach((s, i) => {
      const p = clamp((m.t - start - i * 0.2) / 0.5);
      if (p <= 0) return;
      const rx = (s.x1 - s.x0) / 2 + b.size * 0.24;
      const ry = b.size * 0.74;
      const cx = (s.x0 + s.x1) / 2;
      const turns = 1.08 * (1 - (1 - p) ** 2);
      const pts = Array.from({ length: 41 }, (_, k) => {
        const a = -2.2 + (k / 40) * turns * Math.PI * 2;
        const wob = 1 + 0.045 * (k / 40);
        return `${r(cx + Math.cos(a) * rx * wob)} ${r(s.y + Math.sin(a) * ry * wob)}`;
      });
      out.push(`<path d="M${pts.join('L')}" fill="none" stroke="${c.mark}" stroke-width="${r(b.size * 0.055)}" stroke-linecap="round" stroke-linejoin="round"/>`);
    });
  }
  return out.join('');
}

/** 字を 1 つずつ動かして描く。強めも一緒に描く。 */
export function drawText(g: Glyphs, b: TextBlock, m: TextMotion, c: ToneColors): string {
  const gap = gapOf(b.count);
  const marker = m.accents.includes('marker');
  const markStart = settledAt(b, m.at) - 0.25;
  const parts: string[] = [];
  let i = 0;
  for (const l of b.lines) {
    for (const ch of l.chars) {
      const n = i++;
      const p = (m.t - m.at - n * gap) / 0.42;
      if (p <= 0) continue;
      const e = out3(p);
      let [dx, dy, s, rot, o] = [0, 0, 1, 0, 1];
      if (m.entrance === 'pop') { dy = (1 - e) * b.size * 0.85; s = back(p, 1 + 1.5 * m.energy); rot = (1 - e) * -20 * m.energy; } else if (m.entrance === 'drop') { dy = -(1 - mediaEase.bounce(p * 0.8)) * b.size * 1.5; rot = (1 - e) * (noise(n) - 0.5) * 50 * m.energy; o = clamp(p * 5); } else if (m.entrance === 'swing') { dy = (1 - e) * -b.size * 0.3; s = 1 + (1 - e) * 0.9; rot = (1 - back(p, 2.4)) * 32 * m.energy; o = clamp(p * 4); } else { dy = (1 - e) * b.size * 0.42; o = clamp(p * 1.8); }
      // 出た後も、波のように小さく揺れ続ける。にぎやかなほど大きい
      const after = clamp((p - 1) / 2);
      dy += Math.sin(m.t * 4.6 - n * 0.55) * b.size * 0.022 * m.energy * m.energy * after;
      if (m.beatNo !== undefined && m.energy > 0.7) {
        if ((n + m.beatNo) % 2 === 0) dy -= m.pulse * b.size * 0.075 * m.energy * after;
        if (ch.strong) s *= 1 + m.pulse * 0.05 * m.energy * after;
      }
      if (ch.strong && m.accents.includes('pulse')) s *= 1 + m.pulse * 0.13 * after;
      const mark = marker && (ch.strong || (l === b.lines.at(-1) && !b.lines.some((x) => x.chars.some((y) => y.strong)))) && m.t > markStart + 0.1;
      const path = g.char(ch.ch, b.size, mark ? c.onMark : ch.strong ? c.strong : c.ink);
      parts.push(`<g transform="translate(${r(ch.x + dx)} ${r(l.y + dy)}) rotate(${r(rot)}) scale(${Math.max(0.01, s).toFixed(3)})"${o < 1 ? ` opacity="${o.toFixed(2)}"` : ''}>${path}</g>`);
    }
  }
  return behind(b, m, c) + parts.join('') + front(b, m, c);
}

/** 動かさない 1 行（札や小さな字）。強める字だけ色を替える。 */
export function plainLine(g: Glyphs, l: TextLine, size: number, ink: string, strong = ink): string {
  return l.chars.map((c) => `<g transform="translate(${r(c.x)} ${r(l.y)})">${g.char(c.ch, size, c.strong ? strong : ink)}</g>`).join('');
}

/** 動かさない字のまとまり。 */
export const plainText = (g: Glyphs, b: TextBlock, ink: string, strong = ink): string => b.lines.map((l) => plainLine(g, l, b.size, ink, strong)).join('');
