/**
 * @file 推論の出力からツール呼び出しを取り出す（文の約束 ```tool）。道具呼び出しの機能を持たない推論（見本など）のための予備。
 *
 * 機能を持つ推論には、業務の段も接続の業務も、道具の定義を機能で渡す（仕様書 第9.3.2節「道具の渡し方」・第48.6節）。
 *
 * @see 仕様書 第20.2節 LLM 抽象化層
 */

/**
 * 推論の出力からツール呼び出しを取り出す。
 *
 * 出力に含まれる ```tool ブロックを解析する。
 *
 * @param text 推論の出力
 * @returns 取り出せたツール呼び出しの一覧。解析できないブロックは無視する
 *
 * @remarks
 * 道具呼び出しの機能を持たない推論のときだけ使う。機能を持つ推論にこの約束で頼むと、
 * 上位のモデルが正式な呼び出しを出そうとして提供者の側で止められ、答えが空で返る
 * （2026-12-14 に Gemini で確認。仕様書 第9.3.2節）。
 */
export function parseToolCalls(text: string): { name: string; args: Record<string, unknown> }[] {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const re = /```tool\s*\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const body = m[1];
    if (!body) continue;
    try {
      const parsed = JSON.parse(body) as { name?: unknown; args?: unknown };
      if (typeof parsed.name === 'string') {
        calls.push({
          name: parsed.name,
          args: (parsed.args ?? {}) as Record<string, unknown>,
        });
      }
    } catch {
      // 解析できないブロックは無視する。推測で補わない
    }
  }
  return calls;
}
