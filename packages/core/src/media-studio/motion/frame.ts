/**
 * @file 動画の 1 コマを組む（仕様書 第64.6節の段 6）。時刻から、いまの場面と、切り替えの途中なら前の場面を重ねて SVG にする。
 */

import type { MediaScene, MediaTransition } from '@m2office/shared';
import type { Tone } from './palette.js';
import { drawScene, drawTransition, TRANSITION, type DrawContext, type MotionScene } from './scenes.js';
import type { MediaTimeline } from './timeline.js';

/** 動画 1 本の、描く材料。 */
export interface MotionMovie extends DrawContext {
  scenes: MotionScene[];
  transitions: MediaTransition[];
  timeline: MediaTimeline;
}

/** 型ごとの、合う地（前と同じになったら次を使う）。 */
const TONES: Record<MediaScene['kind'], Tone[]> = {
  title: ['deep', 'brand', 'light'], impact: ['pop', 'brand', 'deep'], barrage: ['brand', 'deep', 'pop'], count: ['light', 'brand', 'deep'], list: ['light', 'brand', 'deep'],
  flow: ['light', 'brand', 'deep'], versus: ['light', 'deep', 'brand'], photo: ['brand', 'deep'], photos: ['deep', 'light', 'brand'], movie: ['deep', 'brand'], when: ['brand', 'deep', 'light'], end: ['deep', 'brand'],
};

/** 場面ごとの地を決める。隣の場面と同じ地が続かないようにする。立体の字は、明るい面が浮き出る濃い地に置く。 */
export function tonesOf(scenes: readonly MediaScene[]): Tone[] {
  const out: Tone[] = [];
  scenes.forEach((s, i) => {
    const want = s.solid ? (['deep', 'brand'] as Tone[]) : TONES[s.kind];
    out.push(want.find((x) => x !== out[i - 1]) ?? want[0]!);
  });
  return out;
}

/** 動画の時刻 `now`（秒）の 1 コマ（SVG）。 */
export function movieFrame(m: MotionMovie, now: number): string {
  const { starts, durations } = m.timeline;
  let i = starts.length - 1;
  while (i > 0 && now < starts[i]! - 1e-6) i--;
  const t = Math.max(0, now - starts[i]!);
  let body = drawScene(m, m.scenes[i]!, i, t, durations[i]!);
  if (i > 0 && t < TRANSITION) {
    const kind = m.transitions.length ? m.transitions[(i - 1) % m.transitions.length]! : 'cross';
    // 同じ名前の色の定義がぶつからないよう、前の場面の名前を変える
    const before = drawScene(m, m.scenes[i - 1]!, i - 1, durations[i - 1]! + t, durations[i - 1]!).replace(/(id="|url\(#)/g, '$1p-');
    body = drawTransition(kind, m, { svg: before, tone: m.scenes[i - 1]!.tone }, { svg: body, tone: m.scenes[i]!.tone }, t / TRANSITION, i);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${m.W}" height="${m.H}" viewBox="0 0 ${m.W} ${m.H}">${body}</svg>`;
}
