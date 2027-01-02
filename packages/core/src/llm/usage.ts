/**
 * @file 推論の窓口が返す使った量を、費用の計算に使う形にそろえる（仕様書 第20.2.8.5節・第21.4.1節、ADR-0243）。
 *
 * Gemini は考えた分も出力の単価で数えるが、出力の数には入れず、合計にだけ入れて返す。出力の数をそのまま使うと、
 * 考える量の多いモデルの費用を少なく見せてしまうため、**合計から入力を引いた残りを出力とする**。
 */

/** 使った量。分けて返らなかったものは入れない（費用は、すべて出力とみなして数える）。 */
export interface LlmUsage {
  tokensUsed: number;
  inputTokens?: number;
  outputTokens?: number;
  /** 入力のうち、キャッシュから読めた分。 */
  cachedTokens?: number;
  /** 実際に使われた口（`flex` は半額。返事に無ければ入れない）。 */
  serviceTier?: string;
}

/** OpenAI 互換の窓口の `usage`。 */
export interface ChatUsage {
  total_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

/** Gemini の `generateContent` の `usageMetadata`。 */
export interface GeminiUsage {
  totalTokenCount?: number;
  promptTokenCount?: number;
  /** 検索などの道具が足した入力。 */
  toolUsePromptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
  serviceTier?: string;
}

/** 合計・入力・出力から、そろえた形を作る。 */
function settle(total: number | undefined, input: number | undefined, shown: number | undefined, cached: number | undefined, tier: string | undefined): LlmUsage {
  const output = total !== undefined && input !== undefined ? Math.max(total - input, shown ?? 0) : shown;
  return {
    tokensUsed: total ?? (input ?? 0) + (output ?? 0),
    ...(input !== undefined ? { inputTokens: input } : {}),
    ...(output !== undefined ? { outputTokens: output } : {}),
    ...(cached ? { cachedTokens: Math.min(cached, input ?? cached) } : {}),
    ...(tier ? { serviceTier: tier } : {}),
  };
}

/**
 * OpenAI 互換の窓口の返事から、使った量を読む。
 *
 * @param tier 返事の `service_tier`
 */
export function chatUsage(u: ChatUsage | null | undefined, tier?: unknown): LlmUsage {
  return settle(u?.total_tokens, u?.prompt_tokens, u?.completion_tokens, u?.prompt_tokens_details?.cached_tokens, typeof tier === 'string' ? tier : undefined);
}

/** Gemini の `generateContent` の返事から、使った量を読む。 */
export function geminiUsage(u: GeminiUsage | null | undefined): LlmUsage {
  const input = u?.promptTokenCount === undefined ? undefined : u.promptTokenCount + (u.toolUsePromptTokenCount ?? 0);
  const shown = u?.candidatesTokenCount === undefined && u?.thoughtsTokenCount === undefined ? undefined : (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
  return settle(u?.totalTokenCount, input, shown, u?.cachedContentTokenCount, u?.serviceTier);
}
