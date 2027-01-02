/**
 * @file AI の答えが、書ける量の上限で切れたときの扱い（仕様書 第20.2.7節、ADR-0187）。
 *
 * 空や途中の答えを、ふつうの答えとして渡さない。会社の推論は、すべてここを通る。
 */

import type { LlmProvider, LlmRequest, LlmResponse } from './provider.js';

/** 途中で切れた文章の終わりに添える言葉。 */
export const CUT_NOTE = '\n（AI が書ける量の上限に達したため、ここで切れています。この続きはありません）';

/** 書ける量の上限で切れ、使える答えが残らなかった。 */
export class LlmCutOffError extends Error {
  constructor() {
    super('推論が書ける量の上限で切れ、答えを書けませんでした');
    this.name = 'LlmCutOffError';
  }
}

/** 書ける量の上限で切れたか（OpenAI 互換は `length`、Gemini は `MAX_TOKENS`）。 */
export const isCut = (res: { finishReason?: string }): boolean => res.finishReason === 'length' || res.finishReason === 'MAX_TOKENS';

/** 答えの JSON の部分（```` ```json ```` の囲みを除く）。JSON で始まっていなければ `null`。 */
function wholeJson(text: string): string | null {
  const t = text.trim().replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '');
  return /^[{[]/.test(t) ? t : null;
}

function broken(text: string): boolean {
  const j = wholeJson(text);
  if (j === null) return false;
  try { JSON.parse(j); return false; } catch { return true; }
}

/**
 * 会社の推論を包み、切れた答えを見分ける。空なら失敗、途中で切れた JSON は 1 度だけ頼み直し、文章なら切れたことを添える。
 *
 * @remarks 利用の記録（`meterLlm`）の外側に置く。頼み直した分も、失敗にした分も、費用に数えるため
 */
export function settleLlm(inner: LlmProvider): LlmProvider {
  if (inner.name === 'unconfigured') return inner;
  const settle = async (ask: () => Promise<LlmResponse>): Promise<LlmResponse> => {
    const first = await ask();
    if (!isCut(first)) return first;
    if (!first.text.trim()) throw new LlmCutOffError();
    if (wholeJson(first.text) === null) return { ...first, text: first.text + CUT_NOTE };
    if (!broken(first.text)) return first;
    const second = await ask();
    if (!second.text.trim() || (isCut(second) && broken(second.text))) throw new LlmCutOffError();
    // 分けて数えた分も足す（費用は分けた数から出すため）
    const sum = (k: 'inputTokens' | 'outputTokens' | 'cachedTokens') => (first[k] === undefined && second[k] === undefined ? {} : { [k]: (first[k] ?? 0) + (second[k] ?? 0) });
    return { ...second, tokensUsed: first.tokensUsed + second.tokensUsed, ...sum('inputTokens'), ...sum('outputTokens'), ...sum('cachedTokens') };
  };
  // ほかの操作（埋め込み・画像・声）は、そのまま通す
  const wrapped = Object.assign(Object.create(inner) as LlmProvider, { complete: (req: LlmRequest) => settle(() => inner.complete(req)) });
  if (inner.readImage) wrapped.readImage = (req) => settle(() => inner.readImage!(req));
  if (inner.extractFromImage) wrapped.extractFromImage = (req) => settle(() => inner.extractFromImage!(req));
  // 届いた分はもう画面に出ているので、頼み直さない
  if (inner.completeStream) {
    wrapped.completeStream = async (req, onText) => {
      const res = await inner.completeStream!(req, onText);
      if (!isCut(res)) return res;
      if (!res.text.trim()) throw new LlmCutOffError();
      onText(CUT_NOTE);
      return { ...res, text: res.text + CUT_NOTE };
    };
  }
  // 道具の呼び出しが届いていれば、それを使って続ける（第9.3.2節）
  if (inner.completeTools) {
    wrapped.completeTools = async (req) => {
      const res = await inner.completeTools!(req);
      if (!isCut(res) || res.toolCalls.length > 0) return res;
      if (!res.text.trim()) throw new LlmCutOffError();
      return { ...res, text: res.text + CUT_NOTE };
    };
  }
  return wrapped;
}
