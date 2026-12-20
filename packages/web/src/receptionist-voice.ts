/**
 * @file 受付係の声から、口の動きの手がかりを出す（仕様書 第56.24節〜第56.26節）。
 *
 * 写真の人物（絵を選ぶ {@link mouthShape}）と 3D の人物（口の形の重み {@link mouthWeights}）が、同じ手がかりを使う。
 * 端末の中だけで計算し、声をどこにも送らない。
 */

import type { ReceptionistMouth } from '@m2office/shared';

/** 声として扱う大きさの下限（波の 2 乗平均の平方根）。これより小さければ口を閉じる。 */
const VOICE_RMS = 0.02;
/** 口の形を見る間隔（ミリ秒）。1 秒に 25 回 */
export const SAMPLE_MS = 40;
/** あ・え・お の小さく開いた口の絵。 */
const SMALL = { a: 'a1', e: 'e1', o: 'o1' } as const;

/** 周波数の帯（Hz）の強さの合計（`db` は dB）。 */
function band(db: Float32Array, hzPerBin: number, from: number, to: number): number {
  let sum = 0;
  for (let i = Math.max(1, Math.round(from / hzPerBin)); i <= Math.min(db.length - 1, Math.round(to / hzPerBin)); i++) sum += 10 ** ((db[i] ?? -200) / 10);
  return sum + 1e-12;
}

/** 声の 2 つの手がかり。どちらも対数で、大きいほどその性質が強い。 */
export interface VoiceFeatures {
  /** 口の開き。声の大きさと、600〜1,200 Hz の強さ（口を大きく開けると第 1 の共鳴が上がる） */
  open: number;
  /** 明るさ。1,800〜3,700 Hz の強さ（「い」「え」は高い音が強く、「う」「お」は弱い） */
  bright: number;
}

/**
 * 声の音の高さの分布（dB）と大きさから、口の開きと明るさを出す。
 *
 * @param db 周波数ごとの強さ（`AnalyserNode.getFloatFrequencyData` の値）
 * @param sampleRate 標本化周波数
 * @param rms 波の 2 乗平均の平方根（声の大きさ）
 *
 * @remarks 共鳴の山の位置を読む方法は、女性の声の高い基本の音（200〜330 Hz）に引きずられて当たらないため、帯ごとの強さの比を使う
 */
export function voiceFeatures(db: Float32Array, sampleRate: number, rms: number): VoiceFeatures {
  const hz = sampleRate / 2 / db.length;
  return {
    open: Math.log10(Math.max(rms, 1e-6)) + 0.5 * Math.log10(band(db, hz, 600, 1200) / band(db, hz, 150, 600)),
    bright: Math.log10(band(db, hz, 1800, 3700) / band(db, hz, 150, 1200)),
  };
}

/**
 * 口の開きと明るさ（声のふだんからの外れ。標準偏差の何倍か）から、口の形を決める。
 *
 * @remarks 開いていれば「あ」（明るければ「え」、暗ければ「お」）、閉じ気味なら「い」（暗ければ「う」）。
 * 正確な音声の認識ではなく、口の形が声に合って見え、日本語のふつうの話しぶりで 5 つの形がほどよく出ればよい
 */
export function mouthFromFeatures(z: VoiceFeatures): 'a' | 'i' | 'u' | 'e' | 'o' {
  if (z.open > 0) return z.bright > 0.9 ? 'e' : z.bright < -0.4 ? 'o' : 'a';
  return z.bright > 0.3 ? 'i' : 'u';
}

/**
 * 口の開きと明るさの外れから、開きの段まで含めた口の形を決める。
 *
 * @remarks 母音は {@link mouthFromFeatures} で決め、開きで絵を選ぶ。「あ・え・お」は大きく開いた時だけ大きな口、ふだんは小さな口。
 * 「い・う」は少し閉じ気味でも大きな口の絵（もともと開きが小さい）を使い、さらに閉じていれば少し開いた口にする。
 * とても閉じていれば、母音によらず少し開いた口にする
 */
export function mouthShape(z: VoiceFeatures): Exclude<ReceptionistMouth, 'closed' | 'm'> {
  if (z.open < -1.6) return 's';
  const v = mouthFromFeatures(z);
  if (v === 'a' || v === 'e' || v === 'o') return z.open > 0.9 ? v : SMALL[v];
  if (z.open > -0.6) return v;
  return v === 'i' ? 'i1' : 's';
}

/**
 * 声のふだん（移動平均と広がり）を覚え、手がかりをふだんからの外れにする。
 *
 * @remarks 声の人や録り方で値の幅が変わるので、決まった境目ではなく、その声のふだんと比べる。はじめの値は女性の声の実測のおおよそ
 */
export class VoiceNormalizer {
  private mean: VoiceFeatures = { open: -1.4, bright: -1.2 };
  private variance: VoiceFeatures = { open: 0.42 ** 2, bright: 0.76 ** 2 };

  /** @param rate 1 回ごとにふだんを寄せる割合（1 秒に 25 回なら 0.025 で約 2 秒） */
  constructor(private readonly rate = 0.025) {}

  /** 手がかりを覚え、ふだんからの外れを返す。 */
  next(f: VoiceFeatures): VoiceFeatures {
    const z = {
      open: (f.open - this.mean.open) / Math.sqrt(this.variance.open),
      bright: (f.bright - this.mean.bright) / Math.sqrt(this.variance.bright),
    };
    for (const k of ['open', 'bright'] as const) {
      const d = f[k] - this.mean[k];
      this.mean[k] += this.rate * d;
      this.variance[k] = Math.max(1e-4, (1 - this.rate) * (this.variance[k] + this.rate * d * d));
    }
    return z;
  }
}

/**
 * 声を見る口を作る。呼ぶたびに（{@link SAMPLE_MS} ごと）、声のふだんからの外れを返す。声が無ければ `null`。
 *
 * @param analyser 受付係の声をつないだ分析の口
 */
export function voiceReader(analyser: AnalyserNode): () => VoiceFeatures | null {
  const freq = new Float32Array(analyser.frequencyBinCount);
  const wave = new Float32Array(analyser.fftSize);
  const norm = new VoiceNormalizer();
  return () => {
    analyser.getFloatFrequencyData(freq);
    analyser.getFloatTimeDomainData(wave);
    let sum = 0;
    for (const x of wave) sum += x * x;
    const rms = Math.sqrt(sum / wave.length);
    return rms >= VOICE_RMS ? norm.next(voiceFeatures(freq, analyser.context.sampleRate, rms)) : null;
  };
}

/** 3D の人物の口の形（VRM の標準の表情の名前）。 */
export type VrmVowel = 'aa' | 'ih' | 'ou' | 'ee' | 'oh';

/** 口の形ごとの、開きと明るさのおおよその場所と、いちばん大きい重み。 */
const VOWELS: Record<VrmVowel, { open: number; bright: number; max: number }> = {
  aa: { open: 0.9, bright: 0.2, max: 1 },
  ee: { open: 0.5, bright: 1.4, max: 0.9 },
  oh: { open: 0.5, bright: -1, max: 1 },
  ih: { open: -0.8, bright: 0.9, max: 0.9 },
  ou: { open: -0.8, bright: -0.6, max: 1 },
};

/**
 * 口の開きと明るさの外れから、3D の人物の口の形の重み（0〜1）を出す。
 *
 * @param z 声のふだんからの外れ。声が無ければ `null`（すべて 0 にして口を閉じる）
 *
 * @remarks 近い形ほど多く混ぜ、合計を開きの大きさに合わせる。1 つの形を選ばないので、形のあいだをなめらかに移れる
 */
export function mouthWeights(z: VoiceFeatures | null): Record<VrmVowel, number> {
  const out: Record<VrmVowel, number> = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  if (!z) return out;
  const size = Math.min(1, Math.max(0.2, (z.open + 2.1) / 2.7));
  let total = 0;
  for (const k of Object.keys(out) as VrmVowel[]) {
    const v = VOWELS[k];
    total += out[k] = Math.exp(-((z.open - v.open) ** 2 + (z.bright - v.bright) ** 2) / 0.6) + 1e-9;
  }
  for (const k of Object.keys(out) as VrmVowel[]) out[k] = (out[k] / total) * size * VOWELS[k].max;
  return out;
}
