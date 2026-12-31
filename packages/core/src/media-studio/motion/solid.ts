/**
 * @file 立体の文字の簡略版（仕様書 第64.7.1節、ADR-0233）。字の輪郭に厚みを付け、計算だけで立体の面を並べて SVG にする。
 *
 * GPU もブラウザーも使わないので、サーバーの後ろで描ける。動きは `solidFrame`（shared）だけで決め、ここでは描くだけにする。
 */

import { solidFrame, type MediaSolidFinish, type SolidGlyph, type SolidSpec } from '@m2office/shared';
import type { Glyphs } from './glyphs.js';
import { blend, type ToneColors } from './palette.js';

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const f1 = (v: number) => v.toFixed(1);

/** 光の向き（左上の手前から）。 */
const LIGHT = unit([-0.45, 0.75, 0.5]);

/** 向き（x・y・z の角度）を 3×3 の行列にする（three.js の `XYZ` と同じ順）。 */
function rotation([x, y, z]: V3): V3[] {
  const [a, b, c, d, e, f] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)];
  return [[c * e, -c * f, d], [a * f + b * e * d, a * e - b * f * d, -b * c], [b * f - a * e * d, b * e + a * f * d, a * c]];
}

/** 画面の点に写す計算。カメラの後ろと、近すぎる点は `null`。 */
function projector(cam: { p: V3; look: V3; fov: number; roll: number }, W: number, H: number): (p: V3) => [number, number] | null {
  const back = unit(sub(cam.p, cam.look));
  const right = unit(cross([Math.sin(cam.roll), Math.cos(cam.roll), 0], back));
  const up = cross(back, right);
  const k = H / 2 / Math.tan((cam.fov / 2) * Math.PI / 180);
  return (p) => {
    const d = sub(p, cam.p);
    const z = -dot(d, back);
    return z < 1.1 ? null : [W / 2 + (dot(d, right) / z) * k, H / 2 - (dot(d, up) / z) * k];
  };
}

/** 正面の色の並び（上から下）。 */
function faceStops(color: string, finish: MediaSolidFinish): [number, string][] {
  const [lo, hi] = [blend(color, '#1a0d00', 0.38), blend(color, '#ffffff', 0.75)];
  if (finish === 'matte') return [[0, blend(color, '#ffffff', 0.12)], [1, blend(color, '#000000', 0.08)]];
  // 金属は、空と地面が映ったように、真ん中で明るさが折り返す
  if (finish === 'metal') return [[0, hi], [0.42, color], [0.5, lo], [0.56, blend(color, '#ffffff', 0.35)], [1, hi]];
  return [[0, hi], [0.45, color], [1, blend(color, '#000000', 0.16)]];
}

/**
 * 立体の文字の、ある時刻の絵（SVG の中身。地は含まない）。
 *
 * @param t 場面の始まりからの秒
 */
export function solidSvg(g: Glyphs, spec: SolidSpec, finish: MediaSolidFinish, c: ToneColors, t: number, size: { W: number; H: number }): string {
  const { W, H } = size;
  const st = solidFrame(spec, t, (ch) => g.width(ch));
  const pr = projector(st.camera, W, H);
  const eye = st.camera.p;
  const defs: string[] = [];
  const face = (strong: boolean) => (strong ? c.strong : c.ink);
  const paint = (id: string, strong: boolean, y0: number, y1: number, flip: number) => {
    // 床に映った字は、床から離れるほど消える
    if (flip) {
      const color = blend(face(strong), c.bg, 0.25);
      defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="${f1(y0)}" x2="0" y2="${f1(y0 + (y1 - y0) * 0.72)}"><stop offset="0" stop-color="${color}" stop-opacity="${flip.toFixed(2)}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient>`);
      return `url(#${id})`;
    }
    defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="${f1(y0)}" x2="0" y2="${f1(y1)}">${faceStops(face(strong), finish).map(([o, x]) => `<stop offset="${o}" stop-color="${x}"/>`).join('')}</linearGradient>`);
    return `url(#${id})`;
  };
  let seq = 0;
  // 床から高い字ほど、映り込みを薄くする（2 行目より上の行と、落ちてくる途中の字）
  const shineOf = (o: SolidGlyph) => Math.max(0, 0.36 * (1 - (o.p[1] - st.floor - o.size * 0.56) / (o.size * 1.1)));

  const draw = (o: SolidGlyph, flip: boolean): { far: number; svg: string } | null => {
    const m = rotation(o.r);
    const at = (x: number, y: number, z: number): V3 => {
      const v: V3 = [x * o.s, y * o.s, z * o.s];
      const p: V3 = [dot(m[0]!, v) + o.p[0], dot(m[1]!, v) + o.p[1], dot(m[2]!, v) + o.p[2]];
      return flip ? [p[0], 2 * st.floor - p[1], p[2]] : p;
    };
    const zero = at(0, 0, 0);
    const normal = unit(sub(at(0, 0, 1), zero));
    const seen = dot(normal, sub(eye, zero)) > 0;
    const half = (o.depth / 2) * (seen ? 1 : -1);
    const quads: { far: number; svg: string }[] = [];
    const shape: string[] = [];
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const contour of g.outline(o.ch)) {
      const pts = contour.map(([x, y]) => [x * o.size, y * o.size] as const);
      const near = pts.map(([x, y]) => at(x, y, half));
      const nearS = near.map(pr);
      if (nearS.some((p) => !p)) return null;
      for (const p of nearS) { x0 = Math.min(x0, p![0]); x1 = Math.max(x1, p![0]); y0 = Math.min(y0, p![1]); y1 = Math.max(y1, p![1]); }
      shape.push(`M${nearS.map((p) => `${f1(p![0])} ${f1(p![1])}`).join('L')}Z`);
      if (flip) continue;
      const far = pts.map(([x, y]) => at(x, y, -half));
      const farS = far.map(pr);
      if (farS.some((p) => !p)) return null;
      const base = face(o.strong);
      for (let i = 0; i < pts.length; i++) {
        const j = (i + 1) % pts.length;
        const [dx, dy] = [pts[j]![0] - pts[i]![0], pts[j]![1] - pts[i]![1]];
        const l = Math.hypot(dx, dy) || 1;
        const n = unit(sub(at(-dy / l, dx / l, 0), zero));
        const mid: V3 = [(near[i]![0] + far[j]![0]) / 2, (near[i]![1] + far[j]![1]) / 2, (near[i]![2] + far[j]![2]) / 2];
        const view = sub(eye, mid);
        if (dot(n, view) <= 0) continue;
        // 側面は正面より暗くして、正面の字の形がはっきり見えるようにする
        const k = Math.max(0, dot(n, LIGHT));
        const fill = blend(blend(base, c.bg, 0.8), blend(base, c.bg, 0.3), Math.min(1, 0.08 + k * 0.8 + (finish === 'matte' ? 0 : k ** 8 * 0.4)));
        quads.push({
          far: Math.hypot(...view),
          svg: `<path d="M${[nearS[i]!, nearS[j]!, farS[j]!, farS[i]!].map((p) => `${f1(p[0])} ${f1(p[1])}`).join('L')}Z" fill="${fill}" stroke="${fill}" stroke-width="1.2"/>`,
        });
      }
    }
    // 画面から大きく外れた字を渡すと、描く部品が止まることがある（ADR-0233）
    if (x1 < 0 || x0 > W || y1 < 0 || y0 > H) return null;
    const d = shape.join('');
    const id = `f${seq++}`;
    const fill = paint(id, o.strong, y0, y1, flip ? shineOf(o) : 0);
    const lit = Math.min(1, Math.max(0.3, 0.66 + 0.62 * (seen ? 1 : -1) * dot(normal, LIGHT)));
    let svg = quads.sort((a, b) => b.far - a.far).map((q) => q.svg).join('');
    if (!flip && finish !== 'matte') svg += `<path d="${d}" fill="none" stroke="${blend(face(o.strong), '#ffffff', 0.8)}" stroke-width="3.5" stroke-linejoin="round"/>`;
    svg += `<path d="${d}" fill="${fill}"/>`;
    if (lit < 0.98 && !flip) svg += `<path d="${d}" fill="#000" fill-opacity="${((1 - lit) * 0.55).toFixed(3)}"/>`;
    if (!flip && finish !== 'matte' && st.sheen > 0 && st.sheen < 1) svg += `<path d="${d}" fill="url(#sheen)"/>`;
    return { far: Math.hypot(...sub(zero, eye)), svg };
  };

  const sx = -W * 0.35 + st.sheen * W * 1.7;
  defs.push(`<linearGradient id="sheen" gradientUnits="userSpaceOnUse" x1="${f1(sx)}" y1="0" x2="${f1(sx + W * 0.16)}" y2="${f1(H * 0.12)}"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.85"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`);
  const mirror = st.glyphs.filter((o) => o.p[1] > st.floor && shineOf(o) > 0.02).map((o) => draw(o, true)).filter((x) => x !== null).map((x) => x.svg).join('');
  const letters = st.glyphs.map((o) => draw(o, false)).filter((x) => x !== null).sort((a, b) => b.far - a.far).map((x) => x.svg).join('');
  const tones = [c.strong, c.mark, c.ink];
  const bits = st.bits.map((b) => {
    const m = rotation(b.r);
    const pts = ([[-1, -0.62], [1, -0.62], [1, 0.62], [-1, 0.62]] as const).map(([x, y]) => pr([m[0]![0] * x * b.s + m[0]![1] * y * b.s + b.p[0], m[1]![0] * x * b.s + m[1]![1] * y * b.s + b.p[1], m[2]![0] * x * b.s + m[2]![1] * y * b.s + b.p[2]]));
    return pts.every((p) => p && p[0] > -50 && p[0] < W + 50 && p[1] > -50 && p[1] < H + 50) ? `<polygon points="${pts.map((p) => `${f1(p![0])},${f1(p![1])}`).join(' ')}" fill="${tones[b.tone]}"/>` : '';
  }).join('');
  return `<defs>${defs.join('')}</defs>${mirror}${letters}${bits}`;
}
