/**
 * @file 動画の色（仕様書 第64.7節）。会社の主の色と差し色から、地・字・強める色の組を決める。字と地の明るさの差は、ここで確かめて足りるまで寄せる。
 */

/** 地の種類。濃い地・会社の色の地・明るい地・差し色の地。 */
export type Tone = 'deep' | 'brand' | 'light' | 'pop';

/** 地 1 つの色の組。 */
export interface ToneColors {
  /** 地（真ん中と、まわり） */
  glow: string;
  bg: string;
  /** 字 */
  ink: string;
  /** 強める字 */
  strong: string;
  /** 飾りの形 */
  shape: string;
  /** 札・線 */
  mark: string;
  /** 札の上の字 */
  onMark: string;
}

type Rgb = [number, number, number];
const parse = (hex: string): Rgb => { const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1] ?? '1f5f8b'; return [0, 2, 4].map((i) => parseInt(m.slice(i, i + 2), 16)) as Rgb; };
const hex = (c: Rgb): string => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;

function toHsl(color: string): [number, number, number] {
  const [r, g, b] = parse(color).map((v) => v / 255) as Rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

/** 色相（度）・鮮やかさ・明るさ（0〜1）から色を作る。 */
export function hsl(h: number, s: number, l: number): string {
  const f = (n: number) => { const k = (n + (((h % 360) + 360) % 360) / 30) % 12; return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
  return hex([f(0), f(8), f(4)]);
}

/** 2 つの色を混ぜる（`k` は 2 つ目の割合）。 */
export function blend(a: string, b: string, k: number): string {
  const [x, y] = [parse(a), parse(b)];
  return hex(x.map((v, i) => v + (y[i]! - v) * k) as Rgb);
}

/** 相対的な明るさ（WCAG の決め方）。 */
function luminance(color: string): number {
  const [r, g, b] = parse(color).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 2 つの色の明るさの差（1〜21。大きい字は 3 以上で読める）。 */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** 地の上で読めるまで、色を明るいほうか暗いほうへ寄せる。`on` が 2 つなら（濃淡の両端）、どちらの上でも読めるようにする。 */
export function legible(color: string, on: string | string[], ratio: number): string {
  const grounds = [on].flat();
  const worst = (c: string) => Math.min(...grounds.map((g) => contrast(c, g)));
  // 明るいほうと暗いほうの、差を大きく取れるほうへ寄せる
  const to = worst('#101010') > worst('#ffffff') ? '#101010' : '#ffffff';
  let c = color;
  for (let k = 0; k <= 1 && worst(c) < ratio; k += 0.06) c = blend(color, to, k);
  return c;
}

/** 動画 1 本の色。 */
export type Palette = Record<Tone, ToneColors> & { strongOnPhoto: string };

/**
 * 会社の色から、4 つの地の色を作る。
 *
 * @param primary 主の色
 * @param accent 差し色（無ければ、主の色と離れた色を選ぶ）
 */
export function paletteOf(primary: string, accent?: string | null): Palette {
  const [h, s] = toHsl(primary);
  const sat = s < 0.12 ? s : Math.min(0.78, Math.max(0.42, s));
  // 差し色は、主の色が寒色なら暖かい橙、暖色なら山吹か青緑にする
  const warm = h < 75 || h > 320;
  const own = accent && contrast(accent, primary) > 1.6 ? toHsl(accent) : null;
  const [ah, as, al] = own ?? (warm ? [h > 25 && h < 75 ? 186 : 43, 0.85, 0.5] : [17, 0.88, 0.56]);
  const yellow = warm && h > 35 && h < 62 ? '#ffe9a8' : '#ffd042';
  const deepBg = hsl(h, sat * 0.95, 0.085);
  const deepGlow = hsl(h, sat, 0.24);
  const brandBg = hsl(h, sat, 0.2);
  const brandGlow = hsl(h, sat, 0.32);
  const lightBg = hsl(h, Math.min(0.5, sat), 0.9);
  const lightGlow = hsl(h, Math.min(0.5, sat), 0.975);
  const popBg = hsl(ah, as, Math.min(0.44, al));
  const popGlow = hsl(ah, as, Math.min(0.56, al + 0.08));
  const popGround = [popBg, popGlow];
  const popInk = popGround.every((g) => contrast('#ffffff', g) >= 3) ? '#ffffff' : legible(hsl(h, sat, 0.12), popGround, 4.5);
  // 強める字は、白い字の地では濃い色、濃い字の地では会社の色を読めるまで濃くした色
  const popStrong = legible(popInk === '#ffffff' ? hsl(h, sat, 0.12) : hsl(h, Math.max(sat, 0.7), 0.34), popGround, 3);
  const deepStrong = legible(yellow, deepGlow, 5);
  const onDark = { ink: '#ffffff', shape: '#ffffff' };
  const lightStrong = legible(hsl(ah, as, 0.45), lightBg, 4.2);
  return {
    deep: { ...onDark, glow: deepGlow, bg: deepBg, strong: deepStrong, mark: hsl(ah, as, al), onMark: contrast('#ffffff', hsl(ah, as, al)) >= 3 ? '#ffffff' : '#1a1a1a' },
    brand: { ...onDark, glow: brandGlow, bg: brandBg, strong: legible(yellow, brandGlow, 3.4), mark: yellow, onMark: legible(brandBg, yellow, 4.5) },
    light: { glow: lightGlow, bg: lightBg, ink: hsl(h, sat, 0.17), strong: lightStrong, shape: hsl(h, sat, 0.5), mark: hsl(h, sat, 0.33), onMark: '#ffffff' },
    pop: { glow: popGlow, bg: popBg, ink: popInk, strong: popStrong, shape: popInk, mark: hsl(h, sat, 0.2), onMark: '#ffffff' },
    strongOnPhoto: yellow,
  };
}
