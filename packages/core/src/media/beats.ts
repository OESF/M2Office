/**
 * @file 拍のある曲と効果音をプログラムで合成する（仕様書 第64.9節）。動画の動く文字を拍に合わせるために使う。
 *
 * 曲の素材を持たずに作るので、権利の心配が無い（`bgm.ts` と同じ考え方）。1 拍目は必ず 0 秒から始まるので、場面の変わり目を拍にそろえれば、字と音が合う。
 */

import { MEDIA_BEATS, type MediaBeat } from '@m2office/shared';
import type { Pcm16 } from './wav.js';

/** 合成の標本化周波数。 */
const RATE = 32_000;
const TAU = Math.PI * 2;
const freq = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** 1 回鳴る音（標本の並び）。 */
type Shot = Float32Array;
const shot = (seconds: number, f: (t: number, i: number) => number): Shot => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => f(i / RATE, i));

/** 番号から決まる雑音（毎回同じ音になる）。 */
function noiseOf(seed: number): () => number {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2147483648 - 1; };
}

/** 高い音だけを残した雑音。 */
function hiss(seconds: number, decay: number, seed: number, bright: number): Shot {
  const next = noiseOf(seed);
  let last = 0;
  return shot(seconds, (t) => { const x = next(); const y = x - last * bright; last = x; return y * 0.5 * Math.exp(-t * decay); });
}

const kick = (from: number, decay: number): Shot => { let ph = 0; return shot(0.34, (t) => { ph += (TAU * (45 + from * Math.exp(-t * 32))) / RATE; return Math.sin(ph) * Math.exp(-t * decay) + (t < 0.004 ? 0.3 : 0); }); };
const snare = (tone: number, decay: number, seed: number): Shot => { const n = hiss(0.24, decay, seed, 0.6); return shot(0.24, (t, i) => n[i]! * 1.1 + Math.sin(TAU * tone * t) * Math.exp(-t * 26) * 0.5); };

/** 弾く音（倍音を足し、高い倍音ほど早く消す）。 */
const pluck = (midi: number, seconds: number, bright: number, decay: number): Shot => {
  const f = freq(midi);
  return shot(seconds, (t) => {
    let v = 0;
    for (let k = 1; k <= 6; k++) v += Math.sin(TAU * f * k * t) * (bright ** (k - 1) / k) * Math.exp(-t * decay * (0.6 + k * 0.4));
    return v * Math.min(1, t * 250) * Math.min(1, (seconds - t) * 60);
  });
};
/** 伸ばす音（少しずらした 2 つを重ねて、広がりを出す）。 */
const pad = (midi: number, seconds: number, bright: number): Shot => {
  const f = freq(midi);
  return shot(seconds, (t) => {
    let v = 0;
    for (const d of [0.997, 1.003]) for (let k = 1; k <= 5; k++) v += Math.sin(TAU * f * d * k * t) * bright ** (k - 1) / k;
    return v * 0.5 * Math.min(1, t * 14) * Math.min(1, (seconds - t) * 9);
  });
};

/** 1 つの曲の譜。拍は 0.5 刻みで書く（1 小節は 4 拍）。 */
interface Groove {
  /** 和音（1 小節ずつ。低い音が先頭） */
  chords: number[][];
  kick: number[];
  snare: number[];
  /** 細かい刻み（拍） */
  hat: number[];
  /** 低音を鳴らす拍と、和音の根音からの高さ */
  bass: [number, number][];
  /** 旋律（拍・和音の何番目の音か・高さ） */
  line: [number, number, number][];
  /** 和音を鳴らす拍 */
  comp: number[];
  shots: { kick: Shot; snare: Shot; hat: Shot; bass: (m: number) => Shot; line: (m: number) => Shot; comp: (m: number, bar: number) => Shot };
  gain: { kick: number; snare: number; hat: number; bass: number; line: number; comp: number };
}

const every = (step: number, from = 0) => Array.from({ length: Math.ceil((4 - from) / step) }, (_, i) => from + i * step);

const GROOVES: Record<MediaBeat, () => Groove> = {
  // C → G → Am → F。四つ打ちに、跳ねる旋律
  upbeat: () => ({
    chords: [[36, 60, 64, 67], [43, 59, 62, 67], [45, 60, 64, 69], [41, 60, 65, 69]], kick: [0, 1, 2, 3], snare: [1, 3], hat: every(1, 0.5).concat([1.75, 3.75]),
    bass: [[0, 0], [0.5, 12], [1, 0], [1.5, 12], [2, 0], [2.5, 12], [3, 0], [3.5, 12]],
    line: [[0, 3, 12], [0.5, 2, 12], [1, 1, 12], [1.5, 3, 12], [2.25, 2, 12], [2.75, 3, 12], [3.25, 1, 24], [3.5, 3, 12]], comp: [0, 1.5, 3],
    shots: { kick: kick(150, 13), snare: snare(210, 20, 7), hat: hiss(0.07, 70, 3, 0.92), bass: (m) => pluck(m, 0.24, 0.75, 7), line: (m) => pluck(m, 0.3, 0.45, 9), comp: (m) => pluck(m, 0.34, 0.6, 7) },
    gain: { kick: 0.9, snare: 0.42, hat: 0.3, bass: 0.42, line: 0.24, comp: 0.17 },
  }),
  // F → C → Dm → B♭。つまびく和音と、軽い刻み
  light: () => ({
    chords: [[41, 60, 65, 69], [36, 60, 64, 67], [38, 62, 65, 69], [46, 58, 62, 65]], kick: [0, 2, 2.5], snare: [1, 3], hat: every(0.5),
    bass: [[0, 0], [1.5, 7], [2, 0], [3, 7]], line: [[0, 1, 12], [0.5, 2, 12], [1.5, 3, 12], [2, 2, 12], [3, 1, 24], [3.5, 3, 12]], comp: [0, 0.5, 1.5, 2, 2.5, 3.5],
    shots: { kick: kick(80, 17), snare: hiss(0.09, 45, 11, 0.4), hat: hiss(0.05, 80, 5, 0.95), bass: (m) => pluck(m, 0.42, 0.35, 5), line: (m) => pluck(m, 0.45, 0.3, 8), comp: (m) => pluck(m + 12, 0.22, 0.4, 14) },
    gain: { kick: 0.55, snare: 0.32, hat: 0.17, bass: 0.42, line: 0.3, comp: 0.15 },
  }),
  // Am → F → C → G。重い低音と、頭で鳴る和音
  power: () => ({
    chords: [[33, 57, 60, 64], [29, 57, 60, 65], [36, 55, 60, 64], [31, 55, 59, 62]], kick: [0, 0.75, 1.5, 2.5], snare: [1, 3], hat: every(0.25),
    bass: [[0, 0], [0.75, 0], [1.5, 0], [2, 0], [2.5, 0], [3.5, 12]], line: [[2, 3, 12], [2.5, 2, 12], [3, 3, 12], [3.5, 1, 24]], comp: [0, 1.5, 2.5],
    shots: { kick: kick(190, 9), snare: snare(170, 13, 19), hat: hiss(0.04, 95, 13, 0.9), bass: (m) => pad(m + 12, 0.36, 0.72), line: (m) => pad(m, 0.3, 0.55), comp: (m) => pad(m, 0.5, 0.75) },
    gain: { kick: 1, snare: 0.55, hat: 0.15, bass: 0.34, line: 0.13, comp: 0.15 },
  }),
  // Dm7 → G → Cmaj7 → Am。やわらかい和音を伸ばす
  mellow: () => ({
    chords: [[38, 60, 65, 69], [43, 59, 65, 69], [36, 59, 64, 67], [45, 60, 64, 67]], kick: [0, 2.5], snare: [1, 3], hat: every(1, 0.5),
    bass: [[0, 0], [2.5, 7]], line: [[1, 3, 12], [1.5, 2, 12], [2.5, 1, 24], [3, 3, 12]], comp: [0, 2],
    shots: { kick: kick(50, 15), snare: hiss(0.12, 34, 23, 0.2), hat: hiss(0.06, 60, 29, 0.9), bass: (m) => pluck(m, 1, 0.2, 2), line: (m) => pluck(m, 0.9, 0.2, 4), comp: (m) => pluck(m, 1.45, 0.25, 1.6) },
    gain: { kick: 0.5, snare: 0.2, hat: 0.12, bass: 0.45, line: 0.24, comp: 0.2 },
  }),
};

/** 効果音の種類。 */
export type EffectSound = 'whoosh' | 'pop' | 'tick' | 'hit';

/** 鳴らす時刻（秒）つきの効果音。 */
export interface EffectCue { at: number; sound: EffectSound }

const EFFECTS: Record<EffectSound, () => Shot> = {
  whoosh: () => { const n = noiseOf(41); let y = 0; return shot(0.42, (t) => { const k = Math.sin(Math.PI * Math.min(1, t / 0.42)); y += (n() - y) * (0.04 + 0.3 * k * k); return y * k * k * 1.5; }); },
  pop: () => { let ph = 0; return shot(0.11, (t) => { ph += (TAU * (420 + 900 * Math.min(1, t * 14))) / RATE; return Math.sin(ph) * Math.exp(-t * 34) * 0.7; }); },
  tick: () => shot(0.025, (t) => Math.sin(TAU * 2100 * t) * Math.exp(-t * 210) * 0.4),
  hit: () => { const b = snare(120, 9, 37); let ph = 0; return shot(0.6, (t, i) => { ph += (TAU * (60 + 160 * Math.exp(-t * 24))) / RATE; return Math.sin(ph) * Math.exp(-t * 7) + (b[i] ?? 0) * 0.5; }); },
};

/**
 * 曲と効果音を、指定の長さで合成する。曲は 0 秒が 1 拍目で、終わりの 1.2 秒は消えていく。
 *
 * @param beat 曲。`null` なら効果音だけ
 * @returns 32 kHz・モノラルの標本
 */
export function synthBeat(beat: MediaBeat | null, seconds: number, effects: readonly EffectCue[] = []): Pcm16 {
  const total = Math.max(1, Math.round(seconds * RATE));
  const buf = new Float32Array(total);
  const put = (s: Shot, at: number, gain: number) => {
    const from = Math.round(at * RATE);
    for (let i = 0; i < s.length && from + i < total; i++) if (from + i >= 0) buf[from + i]! += s[i]! * gain;
  };
  if (beat) {
    const g = GROOVES[beat]();
    const step = 60 / MEDIA_BEATS[beat].bpm;
    const notes = new Map<string, Shot>();
    const note = (part: 'bass' | 'line' | 'comp', midi: number, bar: number) => {
      const key = `${part}:${midi}`;
      let s = notes.get(key);
      if (!s) { s = part === 'comp' ? g.shots.comp(midi, bar) : g.shots[part](midi); notes.set(key, s); }
      return s;
    };
    for (let bar = 0; bar * 4 * step < seconds; bar++) {
      const chord = g.chords[bar % g.chords.length]!;
      const at = (b: number) => (bar * 4 + b) * step;
      g.kick.forEach((b) => put(g.shots.kick, at(b), g.gain.kick));
      g.snare.forEach((b) => put(g.shots.snare, at(b), g.gain.snare));
      g.hat.forEach((b, i) => put(g.shots.hat, at(b), g.gain.hat * (i % 2 ? 0.7 : 1)));
      g.bass.forEach(([b, up]) => put(note('bass', chord[0]! + up, bar), at(b), g.gain.bass));
      g.comp.forEach((b) => chord.slice(1).forEach((m) => put(note('comp', m, bar), at(b), g.gain.comp)));
      // 旋律は 2 小節目から入れる（はじめの字に音が重なりすぎないように）
      if (bar > 0) g.line.forEach(([b, k, up]) => put(note('line', chord[k]! + up, bar), at(b), g.gain.line));
    }
  }
  const sounds = new Map<EffectSound, Shot>();
  for (const e of effects) {
    if (!sounds.has(e.sound)) sounds.set(e.sound, EFFECTS[e.sound]());
    put(sounds.get(e.sound)!, e.at, beat ? 0.5 : 0.7);
  }
  let peak = 0;
  for (const x of buf) peak = Math.max(peak, Math.abs(x));
  // 大きい所をなめらかに抑えて、全体の大きさをそろえる
  const scale = peak > 0 ? 1.7 / peak : 0;
  const samples = new Int16Array(total);
  const fade = 1.2 * RATE;
  for (let i = 0; i < total; i++) samples[i] = Math.round(Math.tanh(buf[i]! * scale) * 0.78 * Math.min(1, (total - i) / fade) * 32767);
  return { sampleRate: RATE, channels: 1, samples };
}
