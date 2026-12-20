/**
 * @file AI の返事を待つ時間を、1 か所で決める（仕様書 第20.2.7節、ADR-0187）。
 *
 * AI の速さはモデルと頼みで変わる。ここは、つながったまま返事が来ないときに止めるためだけの時間で、ふつうの返事の何倍も長く取る。
 */

/** AI の返事を待つ時間（10 分）。 */
export const AI_WAIT_MS = 600_000;

/** Node.js が通信に使っている部品（undici）の置き場所。 */
const DISPATCHER = Symbol.for('undici.globalDispatcher.1');

const waiting = new Map<number, unknown>();

/**
 * 長く待つための通信の部品。
 *
 * @remarks Node.js の `fetch` は、何もしないと返事の始まりを 5 分しか待たない。`AbortSignal` では延ばせないため、同じ部品を長い時間で作る。
 * 作れなければ `undefined`（そのときは 5 分で切れる。Node.js を上げたときに気づけるよう、自動テストで効き目を確かめる）
 */
function dispatcherFor(ms: number): unknown {
  if (waiting.has(ms)) return waiting.get(ms);
  let made: unknown;
  try {
    const Agent = (globalThis as Record<symbol, { constructor?: unknown } | undefined>)[DISPATCHER]?.constructor as (new (o: object) => unknown) | undefined;
    made = Agent ? new Agent({ headersTimeout: ms, bodyTimeout: ms }) : undefined;
  } catch { made = undefined; }
  waiting.set(ms, made);
  return made;
}

/**
 * AI への `fetch` に足す設定。
 *
 * @param ms 待つ時間。既定は {@link AI_WAIT_MS}
 * @returns 1 回の頼みで使い回す。別のモデルに退避しても、待つ時間の合計は変わらない
 */
export function aiWait(ms: number = AI_WAIT_MS): RequestInit & { signal: AbortSignal } {
  const dispatcher = dispatcherFor(ms);
  return { signal: AbortSignal.timeout(ms), ...(dispatcher ? { dispatcher } : {}) } as RequestInit & { signal: AbortSignal };
}
