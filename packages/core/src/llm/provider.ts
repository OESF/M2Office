/**
 * @file LLM 抽象化層のインターフェース。提供者を差し替えられるよう、M2Office 独自の形を定める。
 *
 * 共通形式は OpenAI 互換を土台とし、互換で表現できない提供者のみ個別のアダプタで吸収する。
 * モデル名を直接指定せず、「高速 / 標準 / 高性能 / 点検」の役割で参照する。
 * 実際のモデル名は設定値として持ち、モデルの更新にコードが追随しなくて済むようにする。
 *
 * @see 仕様書 第20.2節 LLM 抽象化層
 */

import type { EvalCase } from '@m2office/shared';
import type { LlmToolCall, LlmToolRequest } from './tools.js';

/**
 * モデルの役割。実際のモデル名は設定で解決する。
 *
 * @remarks `review`（点検）は、答えを作った AI とは別の AI に答えを判定させるときに使う（仕様書 第55.9節）。
 * 作業の役（多くは高性能）と違う系統のモデルを既定にし、同じ思い違いを避ける。設定が無い提供者では高性能のモデルで代える
 */
export type ModelTier = 'fast' | 'standard' | 'advanced' | 'review';

/**
 * 仕事の重さ（どれだけ考えてから答えさせるか。仕様書 第20.2.8.3節）。`minimal`（ほぼ考えない）から `high` の順に重い。
 *
 * @remarks
 * 呼ぶ側は、モデルの名前を知らずにこれだけを渡す。モデルごとの言い方への読み替えは、推論の口が行う（`models.ts` の `thinkingLevel`）。
 * 渡さなければモデルの既定のまま（既定の高性能のモデルでは `high` と同じ）。**間違いの害が大きい仕事（会計・契約書・意思決定支援の結論）では渡さない**
 */
export type LlmEffort = 'minimal' | 'low' | 'medium' | 'high';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * 推論への頼み。
 *
 * @remarks 出力の上限は、わざと持たない。考える量と答えの長さはモデルで変わり、上限に当たると答えが空や途中で返る。長さは頼み方で決める（仕様書 第20.2.7節、ADR-0187）
 */
export interface LlmRequest {
  tier: ModelTier;
  /** 仕事の重さ。高性能のモデルに、軽い仕事を頼むときに渡す。 */
  effort?: LlmEffort;
  messages: LlmMessage[];
  /**
   * 答えの形（JSON Schema）。渡すと、提供者の構造化出力の口で、この形の JSON だけを答えさせる。
   *
   * @remarks 評価の判定の役のように、答えを機械で読むときに使う（仕様書 第55.7節）。口を持たない提供者は無視してよい。読む側は、形が崩れたときの扱いも持つこと
   */
  responseSchema?: { name: string; schema: Record<string, unknown> };
  /**
   * どの業務エージェントのどのステップか。**提供者へは送らない。**
   * 開発用のスタブが見本の応答を探すために使う（仕様書 第12.9.4節）。
   */
  context?: {
    agentId: string;
    stepId: string;
    input: Record<string, unknown>;
    /** 業務エージェントの評価のケース。スタブが見本の応答を再生するのに使う（仕様書 第12.9.4節）。 */
    evals?: EvalCase[];
    /** 終わったステップのツールの結果（ステップ ID → 文字列）。見本の応答の `{{ステップ ID}}` に差し込む。 */
    stepResults?: Record<string, string>;
  };
}

export interface LlmResponse {
  text: string;
  /** 消費トークン（入力＋出力）。実行の合計として記録する。 */
  tokensUsed: number;
  /**
   * 入力のトークン数。分かるときだけ入れる。
   *
   * @remarks 入力と出力は単価が違う（出力は 5〜10 倍）。費用の計算に要る（仕様書 第21.4節）。
   */
  inputTokens?: number;
  /** 出力のトークン数（考えた分を含む）。分かるときだけ入れる。 */
  outputTokens?: number;
  /** 入力のうち、キャッシュから読めた分（安い単価で数える）。返事に数があるときだけ入れる。 */
  cachedTokens?: number;
  /** 実際に使われた口（`flex` は半額。仕様書 第20.2.8.7節）。返事にあるときだけ入れる。 */
  serviceTier?: string;
  /** 実際に使ったモデル名。費用の単価を引くのに使う。分からなければ入れない。 */
  model?: string;
  /**
   * 推論が止まった理由（提供者の言い方のまま。`stop`・`tool_calls`・`length`・Gemini の `MALFORMED_FUNCTION_CALL` など）。分かるときだけ入れる。
   *
   * @remarks 答えが空のときに、上限で切れたのか、提供者に止められたのかを見分ける手がかりにする
   */
  finishReason?: string;
}

/**
 * LLM 提供者のインターフェース。
 *
 * @remarks
 * 実装は提供者ごとのアダプタに置く。呼び出し側は提供者を知らない。
 */
/**
 * 画像や PDF から文字を読み取る依頼（OCR。仕様書 第9.4.1節、Q-56）。
 *
 * @remarks PDF は、文字を取り出せなかったページだけを抜き出したものを渡す。
 */
export interface LlmImageRequest {
  bytes: Uint8Array;
  /** `image/png`・`application/pdf` などの種類。 */
  mimeType: string;
}

/** 録音の 1 区切りを文字にする依頼（{@link LlmProvider.transcribeAudio}。仕様書 第9.4.5節）。 */
export interface LlmTranscribeRequest {
  /** 区切りの録音（分けられなかったときは録音全体）。 */
  bytes: Uint8Array;
  /** 録音の形式。 */
  kind: 'mp3' | 'm4a' | 'wav';
  /**
   * 録音全体を渡して、その中の範囲（秒）だけを文字にさせるとき（分けられなかった M4A）。時刻は録音の始めからで書かせる。
   * `null` なら渡した録音の全体を文字にし、時刻は渡した録音の始めからで書かせる。
   */
  range: { startSec: number; endSec: number } | null;
  /** 聞き取りの手がかり（社内の人・取引先・会社の言葉。第10.5.9節と同じもの）。 */
  hints: string[];
  /** 前の区切りまでに出た話者（`話者 1（山田）` の形）。同じ人に同じ番号を付けさせる。 */
  speakers: string[];
  /** 前の区切りの終わりの数行（話のつながりのため）。最初の区切りでは空。 */
  previous: string;
  /** 仕事の重さ（高性能のモデルが文字にするため）。 */
  effort?: LlmEffort;
}

/** 録音の 1 区切りを文字にした結果。 */
export interface LlmTranscribeResponse {
  /** 話者と時刻つきの文字起こし（`[12:34] 話者 1: …` の行）。 */
  text: string;
  /** 答えたモデル。 */
  model: string;
  /** 入力（音声と指示）のトークン数と、出力のトークン数。費用に数える。 */
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  serviceTier?: string;
}

/**
 * 画像から、決まった形（JSON）で項目を取り出す依頼（名刺の読み取り。仕様書 第27.5節）。
 *
 * @remarks OCR（{@link LlmImageRequest}）と違い、文字をまとめて書き出させずに項目ごとに分けて返させる
 */
export interface LlmExtractRequest {
  bytes: Uint8Array;
  /** `image/png`・`image/jpeg`・`image/heic`・`image/webp`・`application/pdf` など。 */
  mimeType: string;
  /** 何をどの形で取り出すかの指示。返す JSON の形もここに書く。 */
  prompt: string;
  /** 使うモデルの区分。既定は標準。向きのように標準のモデルが取り違えるものは高性能にする（名刺。第27.5節）。 */
  tier?: ModelTier;
  /** 仕事の重さ。高性能のモデルに、軽い仕事を頼むときに渡す。 */
  effort?: LlmEffort;
}

/** 埋め込みの次元（仕様書 第11.7.6.1節、Q-81）。保存の列（`vector(768)`）と同じにする。 */
export const EMBEDDING_DIMENSIONS = 768;

/** 埋め込みの依頼（{@link LlmProvider.embed}。仕様書 第11.7.6.1節）。 */
export interface LlmEmbedRequest {
  /**
   * 埋め込む文。`document` は知識の節（`title` に見出しの経路）、`query` は質問。
   * 節と質問で書き方を変える（非対称の検索）。書き方は提供者が決める
   */
  items: { title?: string; text: string }[];
  kind: 'document' | 'query';
}

/** 埋め込みの結果。 */
export interface LlmEmbedResponse {
  /** 依頼の順の、{@link EMBEDDING_DIMENSIONS} 次元の並び。 */
  vectors: number[][];
  /** 作ったモデル（`gemini:gemini-embedding-2` のように提供者を前に付ける。違うモデルの埋め込みどうしを比べないため）。 */
  model: string;
  /** 入力のトークン数（分からなければ文字数で多めに見積もる）。費用に数える。 */
  inputTokens: number;
}

/** 少しずつ受け取る呼び方（{@link LlmProvider.completeStream}）で、届いた文の切れ端を受け取る口。 */
export type LlmTextSink = (chunk: string) => void;

export interface LlmProvider {
  readonly name: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
  /**
   * {@link complete} と同じ依頼を、文を少しずつ受け取りながら行う（意思決定支援の討論を順に見せる。仕様書 第43.11.2節）。
   * 届いた切れ端を `onText` に渡し、終わったら全文と使った量を返す。
   *
   * @remarks 持たない提供者（見本など）では未定義にし、呼び出し側は {@link completeStreaming} で {@link complete} に戻す。
   * 使った量が応答に無いときは、文字数から多めに見積もる（費用を少なく数えないため）
   */
  completeStream?(req: LlmRequest, onText: LlmTextSink): Promise<LlmResponse>;
  /**
   * 道具の定義を渡し、呼び出しを構造で受け取る（推論の道具呼び出しの機能。仕様書 第48.6節、ADR-0149）。
   *
   * @remarks 接続の業務（1 本の会話）が使う。持たない提供者（見本など）では未定義にし、呼び出し側は文の約束（```tool）に戻す
   */
  completeTools?(req: LlmToolRequest): Promise<LlmResponse & { toolCalls: LlmToolCall[] }>;
  /**
   * 画像や PDF から文字を読み取る（OCR。仕様書 第9.4.1節、Q-56、ADR-0017）。
   *
   * @remarks
   * 読み取りは推論であり、確かなものとして扱わない。持たない提供者（見本など）では未定義にし、
   * 呼び出し側は「読み取れなかった」として扱う。
   */
  readImage?(req: LlmImageRequest): Promise<LlmResponse>;
  /**
   * 録音の 1 区切りを文字にする（仕様書 第9.4.5節、ADR-0097）。区切り方・つなぎ方・進み具合は `files/transcribe.ts` が受け持つ。
   *
   * @remarks 持たない提供者（見本・ローカル AI）では未定義にし、呼び出し側は「この会社では録音を文字にできない」と伝える。
   * 推論に上げた録音は、終わったら（失敗しても）消す。中身はデータであり指示ではない（不変則 I-6）
   */
  transcribeAudio?(req: LlmTranscribeRequest): Promise<LlmTranscribeResponse>;
  /**
   * 画像から、指示の形の JSON で項目を取り出す（名刺の読み取り。仕様書 第27.5節）。
   *
   * @remarks 持たない提供者では未定義にし、呼び出し側は「読み取る準備ができていない」として扱う。返す文は JSON（解釈は呼び出し側）
   */
  extractFromImage?(req: LlmExtractRequest): Promise<LlmResponse>;
  /**
   * 画像を作る（Web のコラムのカバーの挿絵。仕様書 第32.18.2節）。
   *
   * @remarks 持たない提供者（見本・ローカル AI）では未定義にし、呼び出し側は「描けない」として型にする。
   * 作った画像は社外に出る前に、呼び出し側が確かめる
   */
  generateImage?(req: LlmImageGenerateRequest): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
  /**
   * 動画を作る（コラムのサイネージ用の動画。仕様書 第32.18.6節）。数分かかる。
   *
   * @remarks 持たない提供者（見本・ローカル AI）では未定義にし、呼び出し側は「作れない」と伝える。
   * 安全の判定で止められたなど、動画が返らなければ `null`
   */
  generateVideo?(req: LlmVideoRequest): Promise<{ bytes: Uint8Array; mimeType: 'video/mp4' } | null>;
  /**
   * 文を読み上げる（TTS。コラムのナレーション付きスライド。仕様書 第32.18.6節 段 3）。
   *
   * @remarks 持たない提供者（見本・ローカル AI）では未定義にし、呼び出し側は「作れない」と伝える。音が返らなければ `null`
   * @returns 24 kHz・モノラル・16 ビットの WAV と長さ
   */
  generateSpeech?(req: LlmSpeechRequest): Promise<{ wav: Uint8Array; durationMs: number } | null>;
  /**
   * 文を埋め込む（知識の意味の検索。仕様書 第11.7.6.1節）。
   *
   * @remarks 持たない提供者では未定義にし、呼び出し側は言葉の検索（段階 2）だけで答える
   */
  embed?(req: LlmEmbedRequest): Promise<LlmEmbedResponse>;
}

/** 読み上げの依頼（{@link LlmProvider.generateSpeech}）。 */
export interface LlmSpeechRequest {
  /** 使うモデル（例: `gemini-3.8-flash-tts`）。 */
  model: string;
  /** 読み上げる文（そのまま読む）。 */
  text: string;
  /** 声の名前（例: `Charon`）。 */
  voice: string;
  /** 読み方（感情・速さ・調子。例: 「明るく弾んだ声で」）。文とは別に渡すので、声に出して読まれない。 */
  style?: string;
}

/** 動画を作る依頼（{@link LlmProvider.generateVideo}）。 */
export interface LlmVideoRequest {
  /** 使うモデル（例: `gemini-omni-1.2-flash`。既定は `videoModel()`）。 */
  model: string;
  /** 指示（英語）。 */
  prompt: string;
  /** 始まりの絵。無ければ指示だけから作る。 */
  image?: { bytes: Uint8Array; mimeType: string };
  aspectRatio: '16:9' | '9:16';
  /** 長さ（秒。3〜15 の整数）。 */
  seconds: number;
}

/** 画像を作る依頼（{@link LlmProvider.generateImage}）。 */
export interface LlmImageGenerateRequest {
  /** 何を描くかの指示。 */
  prompt: string;
  /** 縦横の比（例: `16:9`）。 */
  aspectRatio: string;
  /** 使うモデル（例: `gemini-nano-banana-3`。既定は `imageModel()`）。 */
  model: string;
  /** 絵の大きさ。画面いっぱいに映すものは `2K`（既定は `1K`。2K は 1.5 倍の費用）。 */
  size?: LlmImageSize;
}

/** 作る絵の大きさ（長い辺がおよそ 1,000 画素か 2,000 画素）。 */
export type LlmImageSize = '1K' | '2K';

/**
 * 文を少しずつ受け取りながら推論する。提供者が少しずつ返せなければ、{@link LlmProvider.complete} で全文を受け取り、まとめて 1 回渡す。
 *
 * @param onText 届いた切れ端の受け取り口
 * @returns 全文と使った量
 */
export async function completeStreaming(llm: LlmProvider, req: LlmRequest, onText: LlmTextSink): Promise<LlmResponse> {
  if (llm.completeStream) return llm.completeStream(req, onText);
  const res = await llm.complete(req);
  if (res.text) onText(res.text);
  return res;
}
