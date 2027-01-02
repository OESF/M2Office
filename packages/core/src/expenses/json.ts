/**
 * @file 経費の推論の答えを JSON で受け取る小さな道具（規程の読み取りと、定期の駅の並び。仕様書 第57.5.1節・第57.6.4節）。
 */

import type { LlmEffort, LlmProvider, ModelTier } from '../llm/provider.js';
import { aiAvailable } from '../llm/unconfigured.js';

/**
 * 1 回だけ頼み、答えの中の JSON を返す。
 *
 * @param effort 仕事の重さ。高性能のモデルに軽い仕事を頼むときだけ渡す（{@link LlmEffort}）
 * @remarks 出力の上限は渡さない。答える前に考える分も上限に入り、その量はモデルと質問で変わるため、細かい上限は答えを空にする（2026-12-20 に税の質問の問題集で確かめた）。暴走はモデルの上限と通信の待ち時間で止まる
 * @throws 推論が使えない・JSON が無い・壊れているとき
 */
export async function completeJson(llm: LlmProvider, prompt: string, tier: ModelTier = 'standard', effort?: LlmEffort): Promise<unknown> {
  if (!aiAvailable(llm)) throw new Error('AI が使えません');
  const { text, finishReason } = await llm.complete({ tier, ...(effort ? { effort } : {}), messages: [{ role: 'user', content: prompt }] });
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(finishReason === 'length' ? '答えが上限で切れました' : '答えを読めませんでした');
  return JSON.parse(text.slice(start, end + 1)) as unknown;
}
