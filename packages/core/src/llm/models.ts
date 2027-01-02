/**
 * @file 使うモデルの既定と、モデルごとの値段。費用の計算もここで行う。
 *
 * モデル名はコードに直書きせず設定で持つ（仕様書 第20.2節）。ここに置くのは**既定値**であり、
 * 会社ごとの上書き（管理者ページ）と環境変数が優先される。
 *
 * @see 仕様書 第20.2節 LLM 抽象化層、第20.2.2節 既定のモデルの選び方
 */

import type { Logger } from '../log/logger.js';
import type { GeminiModels } from '../secrets/tenant-ai.js';
import type { LlmEffort, LlmResponse, ModelTier } from './provider.js';

/**
 * 1 モデルあたりの値段（100 万トークンあたりの米ドル、文章の場合）。
 *
 * @remarks
 * 出どころ: https://aistudio.google.com/docs/pricing （2026-12-09 に確認、有料枠の Standard）。
 * **音声・画像の入力は単価が違う。** ここでは文章として概算する。
 */
export interface ModelPrice {
  /** 入力 100 万トークンあたりの米ドル。 */
  inputUsd: number;
  /** 出力 100 万トークンあたりの米ドル。 */
  outputUsd: number;
}

/**
 * モデルごとの値段（いまの値段。2026-12-09 に Google の料金表で確認）。
 *
 * @remarks
 * 日付で変わると告げられた値段は `MODEL_PRICE_CHANGES` に持ち、費用は `modelPrice` で引く（仕様書 第20.2.2節）。
 * 音声の入出力の単価は文章と違う。この表は文章の単価で、音声は呼び出す側で数える。
 */
export const MODEL_PRICES: Record<string, ModelPrice> = {
  // 軽いモデル。安い順
  'gemini-2.5-flash-lite': { inputUsd: 0.10, outputUsd: 0.40 },
  'gemini-3.1-flash-lite': { inputUsd: 0.25, outputUsd: 1.50 },
  'gemini-2.5-flash': { inputUsd: 0.30, outputUsd: 2.50 },
  'gemini-3.5-flash-lite': { inputUsd: 0.30, outputUsd: 2.50 },
  // 標準のモデル
  'gemini-3.6-flash': { inputUsd: 0.75, outputUsd: 3.75 },
  'gemini-3.7-flash': { inputUsd: 0.75, outputUsd: 3.75 },
  'gemini-3.8-flash': { inputUsd: 0.75, outputUsd: 3.75 },
  'gemini-3.5-flash': { inputUsd: 1.50, outputUsd: 9.00 },
  // 重いモデル
  'gemini-2.5-pro': { inputUsd: 1.25, outputUsd: 10.00 },
  'gemini-3.1-pro-preview': { inputUsd: 2.00, outputUsd: 12.00 },
  // Gemini 4（2026-12-09 に確認）。argon は 2026-12-15 から carbon に回され、carbon の値段で数えられる
  'gemini-4-hydrogen': { inputUsd: 1.50, outputUsd: 7.50 },
  'gemini-helium': { inputUsd: 1.50, outputUsd: 7.50 }, // 2027-01-02 に確認
  'gemini-4-neon': { inputUsd: 3.00, outputUsd: 15.00 },
  'gemini-4-carbon': { inputUsd: 4.00, outputUsd: 20.00 },
  'gemini-4-argon': { inputUsd: 4.00, outputUsd: 20.00 },
  // 音声の対話（Gemini Live）の文字の単価。音声は入力 3.00・出力 12.00（3 つとも同じ値段）
  'gemini-4-live': { inputUsd: 0.75, outputUsd: 4.50 },
  'gemini-live-1': { inputUsd: 0.75, outputUsd: 4.50 }, // 2027-01-02 に確認
  'gemini-3.8-live': { inputUsd: 0.75, outputUsd: 4.50 },
  'gemini-3.1-flash-live-preview': { inputUsd: 0.75, outputUsd: 4.50 },
  // 読み上げ（TTS）。入力は文字、出力は音声の単価（料金の頁の要約で読んだ。原文で確かめ直す）
  'gemini-3.8-flash-tts': { inputUsd: 0.50, outputUsd: 9.00 },
  'gemini-3.8-flash-lite-tts': { inputUsd: 0.50, outputUsd: 6.00 },
  // 埋め込み（知識の意味の検索。第11.7.6.1節）。2026-10-07 に料金の一覧（第三者のもの）で確認。Google の料金表で確かめ直す
  'gemini-embedding-2': { inputUsd: 0.20, outputUsd: 0 },
};

/**
 * 日付で変わると告げられた値段（仕様書 第20.2.2節。2026-12-09 に Google の料金表で確認）。
 *
 * @remarks
 * `from`（UTC の日付。その日の 0 時から）より後の呼び出しは新しい値段で数える。表を直し忘れても、費用を少なく見せないため。
 * 読み上げの 2 つは料金の頁の要約で読んだ値で、原文で確かめ直す。
 */
export const MODEL_PRICE_CHANGES: Record<string, ReadonlyArray<{ from: string; price: ModelPrice }>> = {
  'gemini-3.6-flash': [{ from: '2027-01-01', price: { inputUsd: 1.50, outputUsd: 7.50 } }],
  'gemini-3.7-flash': [{ from: '2027-01-01', price: { inputUsd: 1.50, outputUsd: 7.50 } }],
  'gemini-3.8-flash': [{ from: '2027-01-01', price: { inputUsd: 1.50, outputUsd: 7.50 } }],
  'gemini-3.8-flash-tts': [{ from: '2027-01-01', price: { inputUsd: 1.00, outputUsd: 18.00 } }],
  'gemini-3.8-flash-lite-tts': [{ from: '2027-01-01', price: { inputUsd: 1.00, outputUsd: 12.00 } }],
};

/**
 * 値段の分からないモデルに使う単価。
 *
 * @remarks
 * **推測ではなく、上限として置く。** 表にあるうちで最も高いもの（2026-12-09 の時点では `gemini-4-carbon`）に合わせ、
 * 費用を少なく見せないようにする。表に足せば正しい値になる。
 */
export const UNKNOWN_MODEL_PRICE: ModelPrice = { inputUsd: 4.00, outputUsd: 20.00 };

/**
 * ある時点でのモデルの値段（日付で変わる値段を当てる）。表に無ければ `null`。
 *
 * @param model モデル名（`models/` の前置きがあってもよい）
 * @param at 呼び出しの時点。省けばいま
 */
export function modelPrice(model: string, at: Date = new Date()): ModelPrice | null {
  const name = model.replace(/^models\//, '');
  const base = MODEL_PRICES[name];
  if (!base) return null;
  const day = at.toISOString().slice(0, 10);
  let price = base;
  for (const c of MODEL_PRICE_CHANGES[name] ?? []) if (day >= c.from) price = c.price;
  return price;
}

/**
 * 役割ごとの既定のモデル（仕様書 第20.2.2節）。
 *
 * @remarks
 * **安いほうから選ぶ。** 難しくない仕事に高いモデルを使わない。
 * 選んだ理由:
 *
 * | 役割 | 既定 | 入力/出力（$/100万） | 理由 |
 * |---|---|---|---|
 * | 高速 | `gemini-3.5-flash-lite` | 0.30 / 2.50 | 振り分けと分類。判断が短い |
 * | 標準 | `gemini-3.5-flash-lite` | 0.30 / 2.50 | 業務のステップと秘書の対話。**まず安いほうで試す** |
 * | 高性能 | `gemini-helium` | 1.50 / 7.50 | 難しい業務・会計・意思決定支援・記憶の整理・コラムの執筆・録音の文字起こし。同じ値段の後継で、ほぼ考えない答え方（`minimal`）も選べる（ADR-0243） |
 * | 点検 | `gemini-3.8-flash` | 0.75 / 3.75（2027-01-01 から 1.50 / 7.50） | 別の AI による点検と評価の判定（第55.9節、Q-476）。作業の役の高性能のモデルと違う系統にし、同じ思い違いを避ける |
 *
 * `gemini-2.5-flash-lite` は 0.10 / 0.40 でさらに安いが、**新しいプロジェクトからは使えない**
 * （Google の廃止予定の頁に「過去の利用者に限る」とある。2026-09-24 に確認）。使えるなら上書きしてよい。
 */
export const DEFAULT_MODELS: Record<ModelTier, string> = {
  fast: 'gemini-3.5-flash-lite',
  standard: 'gemini-3.5-flash-lite',
  advanced: 'gemini-helium',
  review: 'gemini-3.8-flash',
};

/**
 * 考える量を指定できるモデルと、受け付ける値（軽い順。2027-01-02 に Google の考える量の頁で確認）。
 *
 * @remarks 何も言わなければほぼ考えない軽いモデル（flash-lite）は、わざと載せない。載っていないモデルには何も渡さない
 */
const THINKING_LEVELS: Record<string, readonly LlmEffort[]> = {
  'gemini-helium': ['minimal', 'low', 'medium', 'high'],
  'gemini-4-hydrogen': ['low', 'medium', 'high'],
  'gemini-4-neon': ['low', 'medium', 'high'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-3.8-flash': ['low', 'medium', 'high'],
  'gemini-3.1-pro-preview': ['low', 'medium', 'high'],
};

/**
 * 仕事の重さを、そのモデルが受け付ける考える量に読み替える（仕様書 第20.2.8.3節）。
 *
 * @returns 渡す値。渡さないほうがよい（値の分からないモデル・軽いモデル・ローカルの AI・重さの指定なし）ときは `undefined`
 * @remarks 受け付けない値を渡すと、依頼ごと断られる（400）。`minimal` を受け付けないモデルには、いちばん軽い値を渡す
 */
export function thinkingLevel(model: string, effort: LlmEffort | undefined): LlmEffort | undefined {
  const name = model.replace(/^models\//, '');
  const levels = Object.hasOwn(THINKING_LEVELS, name) ? THINKING_LEVELS[name] : undefined;
  if (!effort || !levels) return undefined;
  return levels.includes(effort) ? effort : levels[0];
}

/**
 * 名前が「そのときの最新」を指す別名かどうか。
 *
 * @remarks
 * `gemini-flash-latest` のような別名は、**新しい版が出るたび中身が入れ替わる**。
 * 入れ替わった先が試験中の版や高い版であることもある（Google の説明。2026-09-24 に確認）。
 * 既定には使わない。設定されていたら、起動のときに知らせる。
 */
export function isHotSwapAlias(model: string): boolean {
  return /-latest$/.test(model.trim());
}

/**
 * 米ドルを円に直すときの相場。
 *
 * @remarks
 * **概算である。** 実際の請求は Google の為替で決まる。`USD_JPY` で変えられる。
 */
export function usdJpy(env: Record<string, string | undefined> = process.env): number {
  const v = Number(env['USD_JPY']);
  return Number.isFinite(v) && v > 0 ? v : 155;
}

/** キャッシュから読めた入力の割合の値段（Gemini 4 の系統は 95% 引き。2027-01-02 に Google のキャッシュの頁で確認）。 */
const GEMINI_4_CACHE_READ = 0.05;
/** ほかのモデル（2.5・3 の系統）のキャッシュの割合の値段（90% 引き）。 */
const CACHE_READ = 0.1;

/** キャッシュに書く分が有料になるモデル（Gemini 4 の系統。同上）。 */
const CACHE_WRITE_MODELS = new Set(['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-helium']);
/** キャッシュに書く分の値段（入力の単価の倍率）と、有料になる日、書かれる最小の入力の数。 */
const CACHE_WRITE = { from: '2027-01-12', rate: 1.25, minTokens: 4_096 };

/** 費用の数え方に関わる、使い方の違い。 */
export interface CostOptions {
  /** 入力のうち、キャッシュから読めた分。 */
  cachedTokens?: number | undefined;
  /** 実際に使われた口。`flex` なら半額（仕様書 第20.2.8.7節）。 */
  serviceTier?: string | undefined;
}

/**
 * 入力の費用を、ふつうの入力いくつ分に当たるかで数える（キャッシュから読めた分は安く、書く分は高い）。
 *
 * @remarks どれだけ書いたかは返事に無いので、まとまった入力（4,096 トークン以上）は、読めた分を除いてすべて書いたとみなす（少なく見せない）
 */
function inputUnits(model: string, input: number, cached: number, at: Date): number {
  const name = model.replace(/^models\//, '');
  const read = MODEL_PRICES[name] ? Math.min(cached, input) : 0;
  const rest = input - read;
  const gemini4 = CACHE_WRITE_MODELS.has(name);
  const written = gemini4 && input >= CACHE_WRITE.minTokens && at.toISOString().slice(0, 10) >= CACHE_WRITE.from;
  return read * (gemini4 ? GEMINI_4_CACHE_READ : CACHE_READ) + rest * (written ? CACHE_WRITE.rate : 1);
}

/**
 * 1 回の呼び出しの概算費用（円）。
 *
 * @param model 実際に使ったモデル名。分からなければ空文字
 * @param inputTokens 入力のトークン数（キャッシュから読めた分を含む）
 * @param outputTokens 出力のトークン数（考えた分を含む）
 *
 * @remarks
 * 入力と出力は単価が違う（出力は 5〜10 倍）。**まとめて数えると実態から外れる。**
 * 表に無いモデルは、費用を少なく見せないよう最も高い単価で見積もる。
 */
export function costJpy(model: string, inputTokens: number, outputTokens: number, at: Date = new Date(), opts: CostOptions = {}): number {
  const price = modelPrice(model, at) ?? UNKNOWN_MODEL_PRICE;
  const half = opts.serviceTier === 'flex' ? 0.5 : 1;
  const usd = half * (inputUnits(model, inputTokens, opts.cachedTokens ?? 0, at) * price.inputUsd + outputTokens * price.outputUsd) / 1_000_000;
  // 小数 4 桁まで残す。1 回の呼び出しは 0.01 円に満たないことがある
  return Math.round(usd * usdJpy() * 10_000) / 10_000;
}

/** 推論の応答のうち、費用の計算に使う所。 */
export type PricedResponse = Pick<LlmResponse, 'tokensUsed' | 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'serviceTier' | 'model'>;

/**
 * 応答から、入力・出力と概算費用（円）を出す（仕様書 第21.4.1節）。**推論の費用は、どこでもこれで数える。**
 *
 * @param res 推論の応答
 * @param at 呼び出しの時点。省けばいま
 * @remarks 入力と出力に分けて返らないときは、すべて出力とみなす（少なく見せない）
 */
export function responseCost(res: PricedResponse, at: Date = new Date()): { input: number; output: number; costJpy: number } {
  const input = res.inputTokens ?? (res.outputTokens === undefined ? 0 : Math.max(0, res.tokensUsed - res.outputTokens));
  const output = res.outputTokens ?? Math.max(0, res.tokensUsed - input);
  return { input, output, costJpy: costJpy(res.model ?? '', input, output, at, res) };
}

/**
 * 録音を文字にした費用（円。仕様書 第9.4.5節）。入力（音声）は文章より単価が高い。
 *
 * @remarks 音声の入力の単価は、少なく見積もらないよう、文章の入力の単価の 3 倍か 100 万トークンあたり 1 ドルの大きいほうで数える
 * （2.5 系の料金表の音声と文章の比を当てた見積もり。Google の料金表で確かめ直す）。入力には指示の文も入るが、ほとんどが音声なので分けない
 */
export function audioCostJpy(model: string, inputTokens: number, outputTokens: number, at: Date = new Date(), opts: CostOptions = {}): number {
  const price = modelPrice(model, at) ?? UNKNOWN_MODEL_PRICE;
  const half = opts.serviceTier === 'flex' ? 0.5 : 1;
  const usd = half * (inputUnits(model, inputTokens, opts.cachedTokens ?? 0, at) * Math.max(price.inputUsd * 3, 1) + outputTokens * price.outputUsd) / 1_000_000;
  return Math.round(usd * usdJpy() * 10_000) / 10_000;
}

/**
 * 役割ごとのモデル名を、環境変数と既定から決める（仕様書 第20.2.2節）。
 *
 * @remarks
 * **既定は安いほうから選ぶ**（`DEFAULT_MODELS`）。会社ごとの上書きは管理者ページで行う。
 * 「そのときの最新」を指す別名（`…-latest`）は、中身が入れ替わって高い版や試験中の版に
 * なることがあるため既定にしない。設定されていたら起動のときに知らせる。
 */
export function defaultGeminiModels(): GeminiModels {
  const standard = process.env['MODEL_STANDARD'] ?? DEFAULT_MODELS.standard;
  return {
    fast: process.env['MODEL_FAST'] ?? DEFAULT_MODELS.fast,
    standard,
    advanced: process.env['MODEL_ADVANCED'] ?? DEFAULT_MODELS.advanced,
    review: process.env['MODEL_REVIEW']?.trim() || DEFAULT_MODELS.review,
    research: process.env['MODEL_RESEARCH'] ?? standard,
    live: process.env['MODEL_LIVE'] ?? DEFAULT_LIVE_MODEL,
    // 退避先（仕様書 第20.2.5節）。既定は置かない（設定にあるほかの役割のモデルに退避する）
    fallback: process.env['MODEL_FALLBACK']?.trim() ?? '',
  };
}

/**
 * 画像を作る既定のモデル（Nano Banana 3。コラムのカバーとサイネージの挿絵・販促物の画像。仕様書 第32.18.2節・第41.17節）。
 *
 * @remarks 前の版（`gemini-nano-banana-2.1`）と同じ値段の後継（ADR-0243）。合わなければ `MODEL_IMAGE` で切り替えられる
 */
export const DEFAULT_IMAGE_MODEL = 'gemini-nano-banana-3';

/** 画像を作るモデル（`MODEL_IMAGE` があればそれ、無ければ既定）。 */
export function imageModel(): string {
  return process.env['MODEL_IMAGE']?.trim() || DEFAULT_IMAGE_MODEL;
}

/**
 * 動画を作る既定のモデル（Gemini Omni 1.2 Flash。仕様書 第64.8節・第32.18.6節）。
 *
 * @remarks
 * それまでの Veo 3.1 は 2026-10-22 に終了した（https://ai.google.dev/gemini-api/docs/video）。呼び方も違うため、
 * Veo の名前では動かない。次に替わるときは `MODEL_VIDEO` で切り替えられる（同じ呼び方のモデルに限る）
 */
export const DEFAULT_VIDEO_MODEL = 'gemini-omni-1.2-flash';

/**
 * 動画を作るモデル（`MODEL_VIDEO` があればそれ、無ければ既定）。
 *
 * @remarks 終了した Veo の名前が設定に残っていれば、既定を使う（更新した後も動画が作れないままにしないため）
 */
export function videoModel(env: Record<string, string | undefined> = process.env): string {
  const set = env['MODEL_VIDEO']?.trim();
  return set && !/^(models\/)?veo-/i.test(set) ? set : DEFAULT_VIDEO_MODEL;
}

/**
 * 画像 1 枚の値段（米ドル。1K の大きさ。2026-12-31 に Google の料金表で確認）。
 *
 * @remarks 表に無いモデルは、費用を少なく見せないよう、いちばん高いもので数える（{@link imageUsd}）
 */
const IMAGE_PRICES: Record<string, number> = {
  'gemini-nano-banana-2.1': 0.0336,
  'gemini-nano-banana-3': 0.0336,
  'gemini-3.1-flash-image': 0.067,
  'gemini-3-pro-image': 0.134,
};

/** 2K の大きさの値段（米ドル）。表に無いモデルは、少なく見せないよう 1K の 2 倍で数える。 */
const IMAGE_PRICES_2K: Record<string, number> = { 'gemini-nano-banana-2.1': 0.0504, 'gemini-nano-banana-3': 0.0504 };

/** 画像 1 枚の費用の目安（米ドル）。 */
export function imageUsd(model: string, size: '1K' | '2K' = '1K'): number {
  const id = model.replace(/^models\//, '');
  const base = IMAGE_PRICES[id] ?? Math.max(...Object.values(IMAGE_PRICES));
  return size === '2K' ? IMAGE_PRICES_2K[id] ?? base * 2 : base;
}

/**
 * 動画 1 秒の費用の目安（米ドル。720p。2026-12-31 に Google の料金表で確認）。
 *
 * @remarks 1 秒 5,792 トークンで、出力は 100 万トークンあたり 12 ドル。いまは 1 つのモデルしか無いので、ほかの名前も同じに数える
 */
export const VIDEO_USD_PER_SECOND = 0.07;

/**
 * 音声の既定のモデル（仕様書 第20.2.2節・第24.4.2節）。
 *
 * @remarks
 * 前の版（`gemini-4-live`）と、値段もつなぎ方（`BidiGenerateContent`）も同じ後継（ADR-0243）。合わなければ `MODEL_LIVE` で前のモデルに戻せる。
 */
export const DEFAULT_LIVE_MODEL = 'gemini-live-1';

/**
 * 「そのときの最新」を指す別名が設定されていたら知らせる。
 *
 * @remarks
 * 止めはしない。**意図して選んだのかどうかが分かるようにする**だけである。
 */
export function warnHotSwapModels(models: GeminiModels, log: Pick<Logger, 'warn'>): void {
  const swapping = Object.entries(models).filter(([, v]) => isHotSwapAlias(v));
  if (swapping.length === 0) return;
  log.warn(
    'モデル名に「そのときの最新」を指す別名が使われています。新しい版が出ると中身が入れ替わり、'
    + '高い版や試験中の版になることがあります（仕様書 第20.2.2節）',
    Object.fromEntries(swapping),
  );
}
