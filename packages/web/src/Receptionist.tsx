/**
 * @file 受付係の見た目（仕様書 第56.10節の段 1）。人物の絵と口の形の差し替え・瞬き・小さな揺れ。
 *
 * - 人物は写真のような実在しない人物。`/receptionists/<id>/` の 13 枚の JPEG（`RECEPTIONIST_FRAMES`）を重ねて差し替える
 * - 口の形は、端末で受付係の声の大きさと帯ごとの強さから決める（{@link voiceFeatures}・{@link mouthShape}）。重い計算はしない
 * - 母音は 5 つ、開きは 3 段（少し・小さく・大きく）。話す間の短い切れ目は閉じた口にし、絵は 0.07 秒で溶け合わせて替える（第56.24節）
 */

import { useEffect, useState } from 'react';
import { RECEPTIONIST_FRAMES, receptionistOf, type ReceptionistMouth } from '@m2office/shared';

/** 声として扱う大きさの下限（波の 2 乗平均の平方根）。これより小さければ口を閉じる。 */
const VOICE_RMS = 0.02;
/** 声が途切れてから、待つ間のほほえんだ口に戻すまで（ミリ秒）。それまでは話す間の閉じた口にする */
const PAUSE_MS = 300;
/** 口の形を見る間隔（ミリ秒）。1 秒に 25 回 */
const SAMPLE_MS = 40;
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
 * 受付係の声から口の形を決め続ける。
 *
 * @param analyser 受付係の声をつないだ分析の口（無ければ閉じたまま）
 * @returns いまの口の形
 *
 * @remarks 1 秒に 25 回見る。小さな音なら、話す間は閉じた口、0.3 秒途切れたらほほえんだ口にする。
 * 同じ形を 2 回続けて見てから変える（ちらつかせない）
 */
export function useLipSync(analyser: AnalyserNode | null): ReceptionistMouth {
  const [mouth, setMouth] = useState<ReceptionistMouth>('closed');
  useEffect(() => {
    if (!analyser) return;
    const freq = new Float32Array(analyser.frequencyBinCount);
    const wave = new Float32Array(analyser.fftSize);
    const norm = new VoiceNormalizer();
    let last: ReceptionistMouth = 'closed';
    let shown: ReceptionistMouth = 'closed';
    let voicedAt = 0;
    const timer = window.setInterval(() => {
      analyser.getFloatFrequencyData(freq);
      analyser.getFloatTimeDomainData(wave);
      let sum = 0;
      for (const x of wave) sum += x * x;
      const rms = Math.sqrt(sum / wave.length);
      const now = Date.now();
      let next: ReceptionistMouth;
      if (rms >= VOICE_RMS) {
        voicedAt = now;
        next = mouthShape(norm.next(voiceFeatures(freq, analyser.context.sampleRate, rms)));
      } else {
        next = now - voicedAt < PAUSE_MS ? 'm' : 'closed';
      }
      if (next === last && next !== shown) { shown = next; setMouth(next); }
      last = next;
    }, SAMPLE_MS);
    return () => clearInterval(timer);
  }, [analyser]);
  return mouth;
}

/** 待つ間の瞬き（3〜6 秒ごとに 0.15 秒）。 */
function useBlink(): boolean {
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    let t: number | undefined;
    const next = () => {
      t = window.setTimeout(() => {
        setClosed(true);
        t = window.setTimeout(() => { setClosed(false); next(); }, 150);
      }, 3000 + Math.random() * 3000);
    };
    next();
    return () => clearTimeout(t);
  }, []);
  return closed;
}

/**
 * 人物の絵。すべての絵を先に読み込んで重ね、いまの絵だけを浮かせる。
 *
 * @remarks ふだんの絵はいつも下に見せておき、ほかの絵を短く溶け合わせて出し入れする。
 * どの絵も口元か目元のほかはふだんの絵と同じなので、溶け合わせる間に背景や顔が透けない
 */
function Photo({ id, mouth, blink }: { id: string; mouth: ReceptionistMouth; blink: boolean }) {
  const frame = mouth !== 'closed' ? mouth : blink ? 'blink' : 'base';
  return (
    <div className="rk-person-photo" role="img" aria-label="受付係">
      {RECEPTIONIST_FRAMES.map((f) => <img key={f} src={`/receptionists/${id}/${f}.jpg`} alt="" className={f === 'base' ? 'is-base' : f === frame ? 'on' : ''} />)}
    </div>
  );
}

/**
 * 受付係（人物の絵・瞬き・口の形）。
 *
 * @param persona 人物（`RECEPTIONIST_PRESETS` の ID。知らない ID は既定の人物）
 * @param analyser 受付係の声の分析の口（話していなければ null）
 */
export function Receptionist({ persona, analyser, size }: { persona: string; analyser: AnalyserNode | null; size?: 'large' | 'small' }) {
  const blink = useBlink();
  const mouth = useLipSync(analyser);
  return (
    <div className={`rk-person${size === 'small' ? ' is-small' : ''}${mouth !== 'closed' ? ' is-talking' : ''}`}>
      <Photo id={receptionistOf(persona).id} mouth={mouth} blink={blink} />
    </div>
  );
}

/** 設定の画面の見本（口は閉じ、瞬きだけ）。 */
export function ReceptionistSample({ persona }: { persona: string }) {
  return <Receptionist persona={persona} analyser={null} size="small" />;
}
