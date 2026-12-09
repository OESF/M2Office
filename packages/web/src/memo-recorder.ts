/**
 * @file スマホのメモのページで声を録る仕組み（仕様書 第10.17.7節、ADR-0155）。
 *
 * マイクの音を 16 kHz・モノラル・16 ビットの PCM にして、画面の中だけにためる（3 分まで）。止めたら 1 つにして送る。
 * 送ったら捨てる（録音は画面にも置き場にも残さない。第10.5.3節）。録り方はその場で録る録音（第9.4.5.1節）と同じ取り込みを使う。
 */

import { MEMO_RECORD_MAX_SEC } from '@m2office/shared';
import { micErrorReason, micUnavailableReason, WORKLET } from './voice.js';

/** 標本化の周波数（サーバーの WAV の見出しと同じ）。 */
const RATE = 16_000;

/**
 * 声のメモを録る。
 *
 * @remarks 1 回ごとに作り、`stop` か `cancel` で終える
 */
export class MemoRecorder {
  private chunks: Int16Array[] = [];
  private samples = 0;
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;

  /**
   * @param onSeconds 録れている長さ（秒）
   * @param onLimit 3 分に達した（画面は止めて送る）
   */
  constructor(private readonly onSeconds: (sec: number) => void, private readonly onLimit: () => void) {}

  /**
   * マイクを取り、録り始める。押した操作の中から呼ぶ。
   *
   * @throws Error マイクを使えないとき（利用者に見せる理由）
   */
  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(micUnavailableReason());
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      throw new Error(micErrorReason(err));
    }
    const context = new AudioContext({ sampleRate: RATE });
    await context.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' })));
    const node = new AudioWorkletNode(context, 'm2o-mic', { processorOptions: { frames: RATE / 10 } });
    node.port.onmessage = (ev: MessageEvent<Float32Array>) => this.take(ev.data);
    context.createMediaStreamSource(stream).connect(node);
    // 音を出さずに動かすため、無音の行き先へつなぐ
    const silent = context.createGain();
    silent.gain.value = 0;
    node.connect(silent).connect(context.destination);
    this.stream = stream;
    this.context = context;
  }

  private take(frame: Float32Array): void {
    if (!this.context) return;
    const pcm = new Int16Array(frame.length);
    for (let i = 0; i < frame.length; i++) pcm[i] = Math.max(-1, Math.min(1, frame[i]!)) * 0x7fff;
    this.chunks.push(pcm);
    this.samples += pcm.length;
    this.onSeconds(this.samples / RATE);
    if (this.samples >= MEMO_RECORD_MAX_SEC * RATE) this.onLimit();
  }

  private release(): void {
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    void this.context?.close().catch(() => undefined);
    this.stream = null;
    this.context = null;
  }

  /** 止めて、録った音（PCM）を 1 つにして返す。手元には残さない。 */
  stop(): Blob {
    this.release();
    const blob = new Blob(this.chunks.map((c) => c.buffer as ArrayBuffer), { type: 'application/octet-stream' });
    this.chunks = [];
    this.samples = 0;
    return blob;
  }

  /** 録るのをやめて、録った音を捨てる。 */
  cancel(): void {
    this.release();
    this.chunks = [];
    this.samples = 0;
  }
}
