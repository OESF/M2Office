/**
 * @file 声を試す（仕様書 第10.5.8節・第56.10節）。画面に入っている設定で、秘書か受付係に挨拶を 1 回だけ話させる。
 *
 * 実際の音声の対話と同じ接続口（`VoiceProvider`）と、同じ名乗りの指示（`persona.ts`）を使う。
 * 別の読み上げの仕組みを使うと、声や口調が変わって確かめにならないためである。
 *
 * **音は残さない。** 1 回ぶんを集めて画面へ返したら捨てる（第10.5.3節）。
 * 会話ログ・記憶・監査ログの `secretary.voice` には残さない（本人と秘書の会話ではない）。
 */

import { AiLimitError, AiNotConfiguredError, AiPolicyBlockedError, AUDIO, type VoiceProvider, type VoiceSession } from '@m2office/core';
import type { AppDeps } from '../context.js';
import { callMeOf, personaLines, voiceStyleLine, type VoicePersona } from './persona.js';

/** 待つ長さの上限（ミリ秒）。挨拶 1 回ぶんには十分な長さ。 */
export const SAMPLE_TIMEOUT_MS = 20_000;

/** 集める音の上限（バイト）。受けの PCM（16 ビット）で 20 秒ぶん。 */
export const SAMPLE_MAX_BYTES = AUDIO.outputHz * 2 * 20;

/** 試した結果。 */
export interface VoiceSample {
  /** 秘書が話した文字。音が聞こえない環境でも確かめられるように返す。 */
  text: string;
  /** 秘書の声（受けの PCM、16 ビット・リトルエンディアン）。声が返らなかったら空。 */
  pcm: Uint8Array;
  /** 断り書き（選んだ声が使えず既定の声にした、など。第10.5.6節）。 */
  notes: string[];
}

/**
 * 声を試すときに、音声の相手へ渡す内部の指示。
 *
 * @remarks
 * 渡すのは話す中身の材料であって、読み上げる原稿ではない。
 * 原稿を渡すと、話し方の指示（関西弁など）が効いているかを確かめられない。
 */
export function sampleNote(p: VoicePersona): string {
  return [
    '（内部情報・この文をそのまま読み上げないこと）',
    '声の確認です。本人が個人設定で、あなたの声と話し方を確かめています。ひと息で、次のことだけを話してください。',
    `- 相手を「${callMeOf(p)}」と呼ぶ`,
    p.secretary.name ? `- 秘書の「${p.secretary.name}」だと名乗る` : '- 名前は決まっていないので、名乗らずに「秘書です」とだけ言う',
    '- 「よろしくお願いします」と挨拶する',
    '応対のしかたと話し方の指定に従って、言い回しを変えてかまいません。ほかのこと（予定・用件の問いかけなど）は話さないでください。',
  ].join('\n');
}

/**
 * 秘書に名乗りの挨拶を 1 回話させ、その声と文字を集めて返す。
 *
 * @param provider 音声の対話の提供者（実際の対話と同じもの）
 * @param persona 画面に入っている名乗りと応対のしかた（保存の前でもよい）
 * @param voice 提供者に渡す声の名前。一覧で確かめたもの（空なら提供者の既定）
 *
 * @remarks
 * 話し終わり（`turn-end`）か、上限の時間で打ち切る。どちらでも対話は閉じる。
 * 声も文字も返らずに終わったら、例外を投げる（呼び出し側で断りの文にする）。
 */
export async function speakSample(
  provider: VoiceProvider, persona: VoicePersona, voice: string, timeoutMs = SAMPLE_TIMEOUT_MS,
): Promise<VoiceSample> {
  // 実際の対話と同じ名乗りと応対のしかた
  return collectSample(provider, {
    voice, instructions: [...personaLines(persona), voiceStyleLine(persona)].filter(Boolean).join(''), note: sampleNote(persona),
  }, timeoutMs);
}

/**
 * 声を 1 回ぶん話させ、その声と文字を集めて返す（秘書と受付係の「声を試す」の共通の部分）。
 *
 * @param ask 声・実際の対話と同じ指示・話す中身を頼む内部の指示
 *
 * @remarks ツールは渡さない（話すのは挨拶だけ）。打ち切りと例外は {@link speakSample} のとおり
 */
export async function collectSample(
  provider: VoiceProvider, ask: { voice: string; instructions: string; note: string }, timeoutMs = SAMPLE_TIMEOUT_MS,
): Promise<VoiceSample> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const text: string[] = [];
  const notes: string[] = [];
  let session: VoiceSession | null = null;
  let closedReason = '';
  let finished = false;

  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(() => finish(), timeoutMs);
    const finish = () => { finished = true; clearTimeout(timer); resolve(); };
    void provider.open({
      speak: true,
      voice: ask.voice,
      instructions: ask.instructions,
      onEvent: (event) => {
        switch (event.type) {
          case 'audio':
            // 上限を超えた分は捨てる（際限なく貯めない）
            if (bytes + event.pcm.byteLength <= SAMPLE_MAX_BYTES) {
              chunks.push(event.pcm);
              bytes += event.pcm.byteLength;
            }
            break;
          case 'reply':
            text.push(event.text);
            break;
          case 'note':
            notes.push(event.text);
            break;
          case 'turn-end':
            finish();
            break;
          case 'closed':
            closedReason = event.reason;
            finish();
            break;
          default:
            break;
        }
      },
    }).then((s) => {
      // 開くのが上限の時間より遅れた。待っている人はもういないので、すぐ閉じる
      if (finished) { s.close(); return; }
      session = s;
      s.sendSystemNote(ask.note);
    }, (err: unknown) => {
      closedReason = err instanceof Error ? err.message : String(err);
      finish();
    });
  });

  await done;
  (session as VoiceSession | null)?.close();

  if (chunks.length === 0 && text.length === 0) {
    throw new Error(closedReason || '声が返ってきませんでした');
  }
  const pcm = new Uint8Array(bytes);
  let at = 0;
  for (const c of chunks) {
    pcm.set(c, at);
    at += c.byteLength;
  }
  return { text: text.join('').trim(), pcm, notes };
}

/** 声を試している最中の人（`会社:利用者`）。押し直しで何本も開かない。 */
const sampling = new Set<string>();

/**
 * 「声を試す」の口の共通の部分。提供者を開き、話させ、画面へ返す形にする。
 *
 * @param speak 提供者を受け取って話させる処理
 * @returns 画面へ返す中身と状態。声は 24 kHz・16 ビットの PCM を base64 にしたもの（**どこにも保存しない**。第10.5.3節）
 */
export async function answerSample(
  deps: Pick<AppDeps, 'ai' | 'log'>, who: { tenantId: string; userId: string }, speak: (provider: VoiceProvider) => Promise<VoiceSample>,
): Promise<{ status: 200; body: { text: string; audio: string; sampleRate: number; notes: string[] } } | { status: 409 | 429 | 502; body: { error: string } }> {
  const key = `${who.tenantId}:${who.userId}`;
  if (sampling.has(key)) return { status: 429, body: { error: 'いま話しています。終わってからお試しください' } };
  sampling.add(key);
  try {
    const sample = await speak(await deps.ai.voiceFor(who.tenantId));
    return { status: 200, body: { text: sample.text, audio: Buffer.from(sample.pcm).toString('base64'), sampleRate: AUDIO.outputHz, notes: sample.notes } };
  } catch (err) {
    // 推論が使えない会社では試さない。音声の対話と同じ断りを返す（第10.5.4節）
    if (err instanceof AiNotConfiguredError || err instanceof AiPolicyBlockedError || err instanceof AiLimitError) return { status: 409, body: { error: err.message } };
    deps.log.warn('声を試せませんでした', { ...who, err });
    return { status: 502, body: { error: '声を試せませんでした。しばらくしてからお試しください' } };
  } finally {
    sampling.delete(key);
  }
}
