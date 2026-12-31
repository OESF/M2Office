/**
 * @file 立体の文字の動きの元（仕様書 第64.7.1節、ADR-0233）。時刻を渡すと、字の置き方・向き・カメラを返す。
 *
 * サーバーの簡略版（SVG）と、作る人のパソコンの本格版（three.js）は、どちらもこの計算だけを使う。動きをここ以外で足さない（2 つの見え方がずれるため）。
 * 長さの単位は「カメラから見て、画面の縦が約 7」。y は上が正、z は手前が正。
 */

import type { MediaSolidMove } from '../types/media-video.js';
import { mediaEase } from './ease.js';

/** 字 1 つの置き方。 */
export interface SolidGlyph {
  ch: string;
  /** 字の大きさと厚み */
  size: number;
  depth: number;
  /** 強める字（強い色にする） */
  strong: boolean;
  /** 位置・向き（x→y→z の順に回す角度）・縮尺 */
  p: [number, number, number];
  r: [number, number, number];
  s: number;
}

/** 紙吹雪 1 枚。 */
export interface SolidBit { p: [number, number, number]; r: [number, number, number]; s: number; tone: number }

/** ある時刻の場面。 */
export interface SolidFrame {
  glyphs: SolidGlyph[];
  camera: { p: [number, number, number]; look: [number, number, number]; fov: number; roll: number };
  bits: SolidBit[];
  /** 床の高さ。字のすぐ下に置き、簡略版と本格版で同じ所に映り込みを作る */
  floor: number;
  /** 表面を流れる光の帯の位置（0〜1 で画面を横切る。外なら出さない） */
  sheen: number;
}

/** 場面の材料。 */
export interface SolidSpec {
  /** 字の行（2 行まで）。`strong` は強める字の番号 */
  lines: { text: string; strong: boolean[] }[];
  move: MediaSolidMove;
  /** 画面の横 ÷ 縦 */
  aspect: number;
  /** 字のまとまりを、画面の真ん中から上へずらす量（0 で真ん中） */
  lift: number;
  /** 字が使ってよい高さの割合（0〜1） */
  room: number;
  /** 場面の長さ（秒） */
  seconds: number;
  /** 動きの強さの倍率（落ち着き 0.6・ふつう 1・にぎやか 1.3） */
  energy: number;
  /** 紙吹雪を出す時刻（秒）。出さないなら `null` */
  confetti: number | null;
  /** 字の大きさ（1 がふつう） */
  scale?: number;
}

/** カメラの距離と縦の画角。 */
const DISTANCE = 9.6;
const FOV = 40;
/** 真ん中の奥行きで見える縦の長さ。 */
const VIEW = 2 * DISTANCE * Math.tan((FOV / 2) * Math.PI / 180);

const { out3, out5, in3, inOut, back, bounce, mix, noise: rnd } = mediaEase;

/** 字を 1 行に並べた x の位置。読点と句点は詰める。 */
function place(text: string, size: number, advance: (ch: string) => number): { ch: string; x: number }[] {
  const chars = [...text];
  const widths = chars.map((c, i) => advance(c) * size * (i < chars.length - 1 && '、。'.includes(c) ? 0.7 : 1));
  let x = -widths.reduce((a, b) => a + b, 0) / 2;
  return chars.map((ch, i) => { const at = x + widths[i]! / 2; x += widths[i]!; return { ch, x: at }; });
}

/** 字がそろって正面を向くまでの時間（秒）。読める時間は、ここから後で数える。 */
export function solidSettled(spec: Pick<SolidSpec, 'lines'>): number {
  return 1.3 + Math.max(0, ...spec.lines.map((l) => [...l.text].length)) * 0.06 + (spec.lines.length - 1) * 0.35;
}

/** 飛び抜ける動きが始まる時刻（終わりからの秒）。 */
const LEAVE = 0.65;

/**
 * 時刻 `t`（場面の始まりからの秒）の、立体の文字の置き方。
 *
 * @param advance 字の幅（大きさを 1 としたとき）
 */
export function solidFrame(spec: SolidSpec, t: number, advance: (ch: string) => number): SolidFrame {
  const viewW = VIEW * spec.aspect;
  const longest = Math.max(1, ...spec.lines.map((l) => [...l.text].reduce((n, c) => n + advance(c), 0)));
  const n = Math.max(1, spec.lines.length);
  // 斜めから見ると手前の端が広がるので、画面の幅いっぱいにはしない
  const fit = Math.min((viewW * 0.8) / longest, (VIEW * spec.room * 0.8) / (n * 1.18), 2.5);
  // 会話で大きくと言われた場面は、画面からはみ出さない所まで大きくする
  const size = !spec.scale || spec.scale === 1 ? fit : Math.min(fit * spec.scale, (viewW * 0.93) / longest, (VIEW * 0.86) / (n * 1.18));
  const depth = size * 0.3;
  const k = spec.energy;
  const go = spec.move === 'fly' ? in3((t - (spec.seconds - LEAVE)) / LEAVE) : 0;
  const glyphs: SolidGlyph[] = [];
  spec.lines.forEach((line, row) => {
    const y = spec.lift + ((n - 1) / 2 - row) * size * 1.18;
    const chars = place(line.text, size, advance);
    chars.forEach((c, i) => {
      const seed = row * 31 + i;
      const at = 0.05 + row * 0.35 + i * 0.06;
      const float = Math.sin(t * 2.1 + i * 0.75 + row) * 0.035 * k;
      const add = (p: SolidGlyph['p'], r: SolidGlyph['r'], s = 1) => glyphs.push({ ch: c.ch, size, depth, strong: !!line.strong[i], p, r, s });
      if (spec.move === 'drop') {
        const p = (t - at) / 0.7;
        if (p <= 0) return;
        const b = bounce(p);
        add([c.x, mix(y + VIEW * 0.95, y, b), 0], [0, 0, (1 - b) * (rnd(seed) - 0.5) * 1.5 * k], 1);
      } else if (spec.move === 'spin') {
        const p = (t - at) / 1.05;
        if (p <= 0) return;
        add([c.x, y + float, 0], [(1 - out5(p)) * Math.PI * 4, Math.sin(t * 1.5 + i * 0.5) * 0.07 * k, 0], Math.max(0.001, back(p * 1.4, 1.4)));
      } else if (spec.move === 'rise') {
        const p = (t - at) / 0.75;
        if (p <= 0) return;
        add([c.x, mix(y - VIEW * 0.75, y, out5(p)) + float, mix(2.4, 0, out5(p))], [mix(1.9, 0, back(p, 1.2)), 0, 0], 1);
      } else {
        // 奥から回り込む。「手前へ飛び抜ける」は、同じ入り方をして、終わりに手前へ抜ける
        const p = (t - at) / 0.9;
        if (p <= 0) return;
        const e = out5(p);
        const side = c.x >= 0 ? 1 : -1;
        add([mix(c.x * 2.4, c.x, e) + go * side * (2 + rnd(seed) * 3), mix(y + 2.6 * (row ? -1 : 1), y, e) + float + go * (rnd(seed + 5) - 0.35) * 4, mix(-16, 0, e) + go * (12 + rnd(seed) * 5)],
          [go * (rnd(seed + 3) - 0.5) * 2.6, (1 - out3(p)) * -3.4 + go * side * 1.3, 0], 1);
      }
    });
  });
  // カメラは、斜めから正面へ回り込んで止まる。止まった後も、ほんの少しだけ動かし続ける
  const arc = inOut((t + 0.2) / 2.1);
  const swing = { orbit: -0.6, fly: -0.45, drop: 0.5, spin: -0.38, rise: 0.34 }[spec.move] * Math.min(1.1, k);
  const a = mix(swing, -swing * 0.22, arc) + Math.sin(t * 0.7) * 0.02 * k;
  // 落ちた瞬間に、カメラが小さく揺れる
  const hit = spec.move === 'drop' ? [0.32, 0.32 + 0.35].slice(0, n).reduce((sum, h) => { const d = t - h; return sum + (d > 0 && d < 0.35 ? Math.sin(d * 60) * (1 - d / 0.35) * 0.08 * k : 0); }, 0) : 0;
  const floor = spec.lift - ((n - 1) / 2) * size * 1.18 - size * 0.56;
  const camera: SolidFrame['camera'] = {
    // 低い所から見上げて始める。床の下までは下げない（床に映った字が、床を通さずに見えてしまう）
    p: [Math.sin(a) * DISTANCE, Math.max(floor + 0.3, mix(-1.1, 0.45, arc)) + hit, Math.cos(a) * DISTANCE - go * 1.5], look: [0, hit * 0.6, 0], fov: FOV, roll: mix(swing * 0.1, 0, arc),
  };
  const bits: SolidBit[] = [];
  if (spec.confetti !== null) {
    for (let i = 0; i < Math.round(70 * k); i++) {
      const d = t - spec.confetti - rnd(i) * 0.12;
      if (d <= 0) continue;
      const an = rnd(i + 200) * Math.PI * 2;
      const q = (3 + rnd(i + 90) * 5.5) * (1 - Math.exp(-d * 2.2));
      const y = Math.sin(an) * q * 0.62 + 0.4 - d * d * 0.32;
      if (y < -5) continue;
      bits.push({ p: [Math.cos(an) * q * Math.min(1, spec.aspect), y, (rnd(i + 50) - 0.5) * 5 * (1 - Math.exp(-d * 2)) - 0.5], r: [d * 5 * (rnd(i) + 0.4), d * 4 * rnd(i + 7), i], s: 0.06 + rnd(i + 31) * 0.08, tone: i % 3 });
    }
  }
  return { glyphs, camera, bits, floor, sheen: (t - 1.1) / 0.9 };
}
