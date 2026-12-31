/**
 * @file 動画の効果音を置く時刻を決める（仕様書 第64.9節）。にぎやかのときだけ、字が出る音・数え上がる音・切り替えの音を付ける。
 */

import type { MediaScript } from '@m2office/shared';
import type { EffectCue } from '../../media/beats.js';
import { arrivalTimes, barrageBeats } from './scenes.js';
import type { MediaTimeline } from './timeline.js';

/** 場面の動きに合わせた効果音。 */
export function effectCues(script: Pick<MediaScript, 'energy' | 'scenes'>, tl: MediaTimeline): EffectCue[] {
  if (script.energy !== 'lively') return [];
  const out: EffectCue[] = [];
  script.scenes.forEach((s, i) => {
    const at = tl.starts[i]!;
    const d = tl.durations[i]!;
    if (i > 0) out.push({ at: at - 0.08, sound: 'whoosh' });
    if (s.kind === 'count' && !s.solid) {
      const stop = Math.min(1.55, d * 0.45);
      for (let t = 0.2; t < stop - 0.05; t += 0.075) out.push({ at: at + t, sound: 'tick' });
      out.push({ at: at + stop, sound: 'hit' });
    } else if (s.kind === 'impact' || s.solid) out.push({ at: at + (s.solid ? 0.95 : 0.3), sound: 'hit' });
    else if (s.kind === 'barrage') { let b = 0; for (const n of barrageBeats(s.lines, Math.max(s.lines.length, Math.round(d / tl.beat)))) { out.push({ at: at + b * tl.beat + 0.05, sound: 'pop' }); b += n; } } else if (s.kind === 'list' || s.kind === 'flow' || s.kind === 'when') arrivalTimes(d, tl.beat, s.lines.length, s.head ? 0.5 : 0.2).forEach((t) => out.push({ at: at + t + 0.08, sound: 'pop' }));
    else out.push({ at: at + 0.2, sound: 'pop' });
  });
  return out;
}
