/**
 * @file 動く文字の字の形（仕様書 第64.7節）。同梱の書体から輪郭と幅を取り出し、SVG の道にする。
 *
 * 1 コマごとに書体のファイルを読ませると遅いので、字は輪郭で描く（描く部品は書体を読まない）。立体の文字（第64.7.1節）も同じ輪郭から作る。
 */

import { readFileSync } from 'node:fs';
import fontkit from '@pdf-lib/fontkit';
import { COVER_FONT_FILES } from '../../columns/cover.js';
import { toBundledFontChars } from '../../files/font-chars.js';

/** 輪郭の命令（書体の座標。1 字の高さを 1 とし、y は上が正）。 */
type Command = { command: string; args: number[] };
interface RawGlyph { advanceWidth: number; path: { commands: Command[] } }
interface RawFont { unitsPerEm: number; hasGlyphForCodePoint(code: number): boolean; glyphForCodePoint(code: number): RawGlyph }

/** 字の真ん中の高さ（1 字の高さを 1 としたときの、下の線から上への距離）。漢字の見た目の中心に合わせる。 */
const MIDDLE = 0.38;

/** 書体 1 つの、字の形。 */
export class Glyphs {
  private readonly font: RawFont;
  private readonly cache = new Map<string, { w: number; d: string; commands: Command[] }>();

  constructor(file: string = COVER_FONT_FILES[0]!) {
    this.font = (fontkit as unknown as { create(b: Uint8Array): RawFont }).create(readFileSync(file));
  }

  private of(ch: string) {
    let g = this.cache.get(ch);
    if (!g) {
      const code = toBundledFontChars(ch).codePointAt(0)!;
      const raw = this.font.glyphForCodePoint(this.font.hasGlyphForCodePoint(code) ? code : '〓'.codePointAt(0)!);
      const u = this.font.unitsPerEm;
      const commands = raw.path.commands.map((c) => ({ command: c.command, args: c.args.map((v) => v / u) }));
      const n = (v: number) => String(Math.round(v * 1000));
      const letter: Record<string, string> = { moveTo: 'M', lineTo: 'L', quadraticCurveTo: 'Q', bezierCurveTo: 'C', closePath: 'Z' };
      g = { w: raw.advanceWidth / u, d: commands.map((c) => letter[c.command]! + c.args.map(n).join(' ')).join(''), commands };
      this.cache.set(ch, g);
    }
    return g;
  }

  /** 字の幅（大きさを 1 としたとき）。 */
  width(text: string): number {
    let w = 0;
    for (const ch of text) w += this.of(ch).w;
    return w;
  }

  /** 字 1 つの道。真ん中を原点に置く（大きさ `size` 画素）。 */
  char(ch: string, size: number, fill: string, extra = ''): string {
    const g = this.of(ch);
    if (!g.d) return '';
    const k = size / 1000;
    return `<path d="${g.d}" transform="translate(${r(-g.w * size / 2)} ${r(MIDDLE * size)}) scale(${r5(k)} ${r5(-k)})" fill="${fill}"${extra}/>`;
  }

  /** 文字の列を、左端 `x`・真ん中の高さ `y` に描く。 */
  text(s: string, x: number, y: number, size: number, fill: string, anchor: 'start' | 'middle' | 'end' = 'start', extra = ''): string {
    const w = this.width(s) * size;
    const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    const k = size / 1000;
    let at = 0;
    const parts: string[] = [];
    for (const ch of s) {
      const g = this.of(ch);
      if (g.d) parts.push(`<path d="${g.d}" transform="translate(${r(at * 1000)} 0)"/>`);
      at += g.w;
    }
    return `<g transform="translate(${r(x0)} ${r(y + MIDDLE * size)}) scale(${r5(k)} ${r5(-k)})" fill="${fill}"${extra}>${parts.join('')}</g>`;
  }

  /** 字の並びの、それぞれの真ん中の x（左端を 0 とする）。 */
  centers(s: string, size: number): { ch: string; x: number }[] {
    let at = 0;
    return [...s].map((ch) => { const w = this.of(ch).w * size; const x = at + w / 2; at += w; return { ch, x }; });
  }

  /** 立体にするための輪郭（点の並び。字の真ん中を原点、大きさを 1 とする）。曲線は `steps` 本の線に割る。 */
  outline(ch: string, steps = 5): [number, number][][] {
    const g = this.of(ch);
    const out: [number, number][][] = [];
    let cur: [number, number][] = [];
    let [x, y] = [0, 0];
    const add = (px: number, py: number) => { if (!cur.length || Math.hypot(cur.at(-1)![0] - px, cur.at(-1)![1] - py) > 1e-4) cur.push([px, py]); };
    for (const { command, args } of g.commands) {
      if (command === 'moveTo') { if (cur.length) out.push(cur); cur = []; add(args[0]!, args[1]!); } else if (command === 'lineTo') add(args[0]!, args[1]!);
      else if (command === 'quadraticCurveTo' || command === 'bezierCurveTo') {
        const p = [x, y, ...args];
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const u = 1 - t;
          if (args.length === 4) add(u * u * p[0]! + 2 * u * t * p[2]! + t * t * p[4]!, u * u * p[1]! + 2 * u * t * p[3]! + t * t * p[5]!);
          else add(u ** 3 * p[0]! + 3 * u * u * t * p[2]! + 3 * u * t * t * p[4]! + t ** 3 * p[6]!, u ** 3 * p[1]! + 3 * u * u * t * p[3]! + 3 * u * t * t * p[5]! + t ** 3 * p[7]!);
        }
      }
      if (args.length) [x, y] = args.slice(-2) as [number, number];
    }
    if (cur.length) out.push(cur);
    return out.map((c) => {
      const a = c[0]!;
      const b = c.at(-1)!;
      return (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4 ? c.slice(0, -1) : c).map(([px, py]) => [px - g.w / 2, py - MIDDLE] as [number, number]);
    });
  }
}

/** 画素の数を、短い字にする。 */
export const r = (v: number): string => String(Math.round(v * 10) / 10);
const r5 = (v: number): string => v.toFixed(5);
