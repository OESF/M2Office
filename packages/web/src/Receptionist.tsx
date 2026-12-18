/**
 * @file 受付係の見た目（仕様書 第56.10節の段 1）。人物の絵と口の形の差し替え・瞬き・小さな揺れ。
 *
 * - イラストの人物は、絵のファイルを使わずに線と面で描く。服と背景は会社の見た目の色（第46章）
 * - 写真のような人物は、`/receptionists/<id>/` の 7 枚の JPEG（ふだん・瞬き・あ・い・う・え・お）を差し替える。置いていなければイラストに戻す
 * - 口の形は、端末で受付係の声の大きさと帯ごとの強さから決める（{@link voiceFeatures}・{@link mouthFromFeatures}）。重い計算はしない
 */

import { useEffect, useState } from 'react';
import { RECEPTIONIST_FRAMES, RECEPTIONIST_PRESETS, type ReceptionKioskState, type ReceptionistMouth } from '@m2office/shared';

/** 声として扱う大きさの下限（波の 2 乗平均の平方根）。これより小さければ口を閉じる。 */
const VOICE_RMS = 0.02;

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
export function mouthFromFeatures(z: VoiceFeatures): Exclude<ReceptionistMouth, 'closed'> {
  if (z.open > 0) return z.bright > 0.9 ? 'e' : z.bright < -0.4 ? 'o' : 'a';
  return z.bright > 0.3 ? 'i' : 'u';
}

/**
 * 声のふだん（移動平均と広がり）を覚え、手がかりをふだんからの外れにする。
 *
 * @remarks 声の人や録り方で値の幅が変わるので、決まった境目ではなく、その声のふだんと比べる。はじめの値は女性の声の実測のおおよそ
 */
export class VoiceNormalizer {
  private mean: VoiceFeatures = { open: -1.4, bright: -1.2 };
  private variance: VoiceFeatures = { open: 0.42 ** 2, bright: 0.76 ** 2 };

  /** @param rate 1 回ごとにふだんを寄せる割合（1 秒に 20 回なら 0.03 で約 2 秒） */
  constructor(private readonly rate = 0.03) {}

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
 * @remarks 1 秒に 20 回まで見る。小さな音なら閉じる。同じ形を 2 回続けて見てから変える（ちらつかせない）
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
    const timer = window.setInterval(() => {
      analyser.getFloatFrequencyData(freq);
      analyser.getFloatTimeDomainData(wave);
      let sum = 0;
      for (const x of wave) sum += x * x;
      const rms = Math.sqrt(sum / wave.length);
      const next: ReceptionistMouth = rms < VOICE_RMS ? 'closed' : mouthFromFeatures(norm.next(voiceFeatures(freq, analyser.context.sampleRate, rms)));
      if (next === last && next !== shown) { shown = next; setMouth(next); }
      last = next;
    }, 50);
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

type Colors = NonNullable<ReceptionKioskState['colors']>;
const DEFAULT_COLORS: Colors = { primary: '#0f766e', onPrimary: '#ffffff', background: '#f6f7f8', surface: '#ffffff', text: '#1a1a1a' };

/** 口の形の絵（イラスト）。口の真ん中を (100, 131) に置く。 */
function IllustMouth({ mouth }: { mouth: ReceptionistMouth }) {
  const lip = '#9b3b3b';
  const inner = '#5a1f22';
  switch (mouth) {
    case 'closed': return <path d="M91 130 Q100 135 109 130" fill="none" stroke={lip} strokeWidth="2.2" strokeLinecap="round" />;
    case 'a': return <ellipse cx="100" cy="132" rx="8" ry="7" fill={inner} stroke={lip} strokeWidth="1.6" />;
    case 'i': return <g><rect x="89" y="129" width="22" height="5" rx="2.5" fill={inner} stroke={lip} strokeWidth="1.4" /><rect x="91" y="129.5" width="18" height="2" rx="1" fill="#fff" /></g>;
    case 'u': return <ellipse cx="100" cy="131" rx="4" ry="3.6" fill={inner} stroke={lip} strokeWidth="1.6" />;
    case 'e': return <g><ellipse cx="100" cy="131.5" rx="10" ry="4.5" fill={inner} stroke={lip} strokeWidth="1.5" /><rect x="92" y="127.5" width="16" height="2" rx="1" fill="#fff" /></g>;
    case 'o': return <ellipse cx="100" cy="132" rx="6" ry="7" fill={inner} stroke={lip} strokeWidth="1.6" />;
  }
}

/**
 * イラストの受付係（実在しない人物）。
 *
 * @param variant `illust-a`（長めの髪）・`illust-b`（短い髪）
 */
function Illustration({ variant, colors, mouth, blink }: { variant: string; colors: Colors; mouth: ReceptionistMouth; blink: boolean }) {
  const skin = '#f3d4bd';
  const shade = '#e5b99c';
  const hair = variant === 'illust-b' ? '#2b2522' : '#3a2a22';
  const eye = (cx: number) => (blink
    ? <path d={`M${cx - 6} 104 Q${cx} 107 ${cx + 6} 104`} fill="none" stroke="#2a2a2a" strokeWidth="2" strokeLinecap="round" />
    : <g><ellipse cx={cx} cy="104" rx="4.2" ry="5" fill="#2a2a2a" /><circle cx={cx + 1.3} cy="102.4" r="1.3" fill="#fff" /></g>);
  return (
    <svg viewBox="0 0 200 240" className="rk-person-svg" role="img" aria-label="受付係">
      <rect width="200" height="240" fill={colors.surface} />
      <circle cx="100" cy="120" r="92" fill={colors.primary} opacity="0.08" />
      {/* 長めの髪は後ろに */}
      {variant !== 'illust-b' && <path d="M52 100 Q50 40 100 36 Q150 40 148 100 L150 168 Q128 176 120 160 L80 160 Q72 176 50 168 Z" fill={hair} />}
      {/* 体（上着は会社の主の色） */}
      <path d="M30 240 Q34 186 76 176 L100 196 L124 176 Q166 186 170 240 Z" fill={colors.primary} />
      <path d="M84 172 L100 196 L116 172 L112 164 L88 164 Z" fill="#fff" />
      <path d="M90 156 L110 156 L112 172 Q100 182 88 172 Z" fill={shade} />
      {/* 顔 */}
      <ellipse cx="100" cy="108" rx="38" ry="46" fill={skin} />
      <ellipse cx="62" cy="110" rx="6" ry="9" fill={skin} />
      <ellipse cx="138" cy="110" rx="6" ry="9" fill={skin} />
      {/* 前髪 */}
      {variant === 'illust-b'
        ? <path d="M60 98 Q58 54 100 52 Q144 54 140 98 Q130 72 104 70 Q84 74 70 82 Q64 88 60 98 Z" fill={hair} />
        : <path d="M60 104 Q56 56 100 54 Q146 56 140 104 Q134 76 112 70 Q96 84 70 86 Q64 92 60 104 Z" fill={hair} />}
      {/* 眉・目・鼻・頬・口 */}
      <path d="M76 92 Q84 88 92 91" fill="none" stroke={hair} strokeWidth="2.4" strokeLinecap="round" />
      <path d="M108 91 Q116 88 124 92" fill="none" stroke={hair} strokeWidth="2.4" strokeLinecap="round" />
      {eye(84)}
      {eye(116)}
      <path d="M100 112 Q97 119 101 120" fill="none" stroke={shade} strokeWidth="1.8" strokeLinecap="round" />
      <ellipse cx="76" cy="122" rx="7" ry="4" fill="#f2a7a0" opacity="0.35" />
      <ellipse cx="124" cy="122" rx="7" ry="4" fill="#f2a7a0" opacity="0.35" />
      <IllustMouth mouth={mouth} />
    </svg>
  );
}

/** 写真のような人物の絵が置いてあるか（ふだんの顔を読めたか）。 */
export function usePhotoAvailable(id: string): boolean | null {
  const [ok, setOk] = useState<boolean | null>(null);
  useEffect(() => {
    const preset = RECEPTIONIST_PRESETS.find((p) => p.id === id);
    if (preset?.kind !== 'photo') { setOk(false); return; }
    const img = new Image();
    img.onload = () => setOk(true);
    img.onerror = () => setOk(false);
    img.src = `/receptionists/${id}/base.jpg`;
  }, [id]);
  return ok;
}

/** 写真のような人物。7 枚を先に読み込み、重ねて差し替える（ちらつかせない）。 */
function Photo({ id, mouth, blink }: { id: string; mouth: ReceptionistMouth; blink: boolean }) {
  const frame = mouth !== 'closed' ? mouth : blink ? 'blink' : 'base';
  return (
    <div className="rk-person-photo" role="img" aria-label="受付係">
      {RECEPTIONIST_FRAMES.map((f) => <img key={f} src={`/receptionists/${id}/${f}.jpg`} alt="" className={f === frame ? 'on' : ''} />)}
    </div>
  );
}

/**
 * 受付係（人物の絵・瞬き・口の形）。
 *
 * @param persona 人物（{@link RECEPTIONIST_PRESETS}）。写真の絵が無ければイラストを出す
 * @param analyser 受付係の声の分析の口（話していなければ null）
 * @param colors 会社の見た目の色（無ければ M2Office の色）
 */
export function Receptionist({ persona, analyser, colors, size }: {
  persona: string; analyser: AnalyserNode | null; colors: ReceptionKioskState['colors']; size?: 'large' | 'small';
}) {
  const blink = useBlink();
  const mouth = useLipSync(analyser);
  const photo = usePhotoAvailable(persona);
  const illust = RECEPTIONIST_PRESETS.find((p) => p.id === persona)?.kind === 'illustration' ? persona : 'illust-a';
  return (
    <div className={`rk-person${size === 'small' ? ' is-small' : ''}${mouth !== 'closed' ? ' is-talking' : ''}`}>
      {photo ? <Photo id={persona} mouth={mouth} blink={blink} /> : <Illustration variant={illust} colors={colors ?? DEFAULT_COLORS} mouth={mouth} blink={blink} />}
    </div>
  );
}

/** 設定の画面の見本（口は閉じ、瞬きだけ）。 */
export function ReceptionistSample({ persona }: { persona: string }) {
  return <Receptionist persona={persona} analyser={null} colors={null} size="small" />;
}
