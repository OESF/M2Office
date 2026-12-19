/**
 * @file 経費の推論の答えを JSON で受け取る小さな道具（規程の読み取りと、定期の駅の並び。仕様書 第57.5.1節・第57.6.4節）。
 */

import type { LlmProvider, ModelTier } from '../llm/provider.js';
import { aiAvailable } from '../llm/unconfigured.js';

/**
 * 1 回だけ頼み、答えの中の JSON を返す。
 *
 * @throws 推論が使えない・JSON が無い・壊れているとき
 */
export async function completeJson(llm: LlmProvider, prompt: string, maxOutputTokens: number, tier: ModelTier = 'standard'): Promise<unknown> {
  if (!aiAvailable(llm)) throw new Error('AI が使えません');
  const { text } = await llm.complete({ tier, messages: [{ role: 'user', content: prompt }], maxOutputTokens });
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('答えを読めませんでした');
  return JSON.parse(text.slice(start, end + 1)) as unknown;
}
