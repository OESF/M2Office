/**
 * @file Google の MCP を呼ぶあいだの文脈（仕様書 第14.3.6.3節・第14.3.6.6節）。
 *
 * 道具と接続口のあいだの引数を増やさずに、次の 2 つを呼び出しの奥まで運ぶ。
 * - **つなぎの固定**: 1 回の実行の中で、途中で切り替わっても始めたときのつなぎで動かす
 * - **操作の続き**: 確かめの問いに本人が答えたあと、道具を呼び直したとき、済ませた呼び出しをもう一度行わず、
 *   止まったところに答えを付けて続ける
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

/** 会社の、AI が動かす Google のつなぎ。`stopped` は、期限の日を過ぎて準備がそろっていない会社。 */
export type GoogleAgentRoute = 'rest' | 'mcp' | 'stopped';

/** 済ませた書き込み 1 つ。 */
export interface DoneGoogleCall {
  /** 道具と引数のしるし。 */
  hash: string;
  result: unknown;
}

/** 1 つの操作（M2Office の道具の呼び出し 1 回）の続き。 */
export interface GoogleInvocation {
  /** この操作の中で済ませた書き込みと、本人が答えて読めたもの（前に止まるまでの分を含む）。 */
  done: DoneGoogleCall[];
  /** 本人が答えた問い。1 度だけ使う。 */
  answer?: { hash: string; requestState: string; choice: string };
}

interface Scope {
  routes?: Map<string, GoogleAgentRoute>;
  invocation?: GoogleInvocation & { next: number };
}

const store = new AsyncLocalStorage<Scope>();

/**
 * この中の Google の呼び出しは、最初に決まったつなぎのまま動かす（仕様書 第14.3.6.3節「切り替えの途中の実行」）。
 *
 * @remarks 入れ子にすると、外側の決まりを受け継ぐ
 */
export function withGoogleRoute<T>(fn: () => Promise<T>): Promise<T> {
  const outer = store.getStore();
  return store.run({ ...outer, routes: outer?.routes ?? new Map() }, fn);
}

/** 決めたつなぎを覚えて返す。文脈が無ければ、そのたびに決める。 */
export async function pinnedRoute(tenantId: string, resolve: () => Promise<GoogleAgentRoute>): Promise<GoogleAgentRoute> {
  const routes = store.getStore()?.routes;
  const hit = routes?.get(tenantId);
  if (hit) return hit;
  const got = await resolve();
  routes?.set(tenantId, got);
  return got;
}

/** 1 つの操作として動かす。済ませた書き込みは `inv.done` に足される。 */
export function withGoogleInvocation<T>(inv: GoogleInvocation, fn: () => Promise<T>): Promise<T> {
  return store.run({ ...store.getStore(), invocation: Object.assign(inv, { next: 0 }) }, fn);
}

/** 道具と引数のしるし（並びによらない）。同じ操作の続きかを見分ける。 */
export function googleCallHash(product: string, tool: string, args: Record<string, unknown>): string {
  const stable = (v: unknown): unknown => (Array.isArray(v) ? v.map(stable)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, stable(x)]))
      : v);
  return createHash('sha256').update(JSON.stringify([product, tool, stable(args)])).digest('hex');
}

/** 呼び出し 1 つを始めるときの、前の続き。 */
export type ResumedCall =
  | { kind: 'done'; result: unknown }
  | { kind: 'changed' }
  | { kind: 'call'; answer?: { requestState: string; choice: string }; finish(result: unknown): void; soFar(): DoneGoogleCall[] };

/**
 * 呼び出しの前に、続きがあるかを見る。
 *
 * @param write 書く道具か。読む道具は、本人が答えて読めたものだけを控える（続きから行うたびに、同じ問いを繰り返さないため）
 * @returns 前に済ませていれば、その結果。書く道具で、済ませたものと中身が違えば `changed`（行わない）。まだなら、答えがあれば添えて返す
 */
export function resumeCall(hash: string, write: boolean): ResumedCall {
  const inv = store.getStore()?.invocation;
  if (!inv) return { kind: 'call', finish: () => undefined, soFar: () => [] };
  const before = inv.done[inv.next];
  if (before?.hash === hash) {
    inv.next++;
    return { kind: 'done', result: before.result };
  }
  if (before && write) return { kind: 'changed' };
  // 済ませた分をたどり終える前の読み取りには、答えを使わない（答えは、止まったところのもの）
  const mine = !before && inv.answer?.hash === hash ? inv.answer : undefined;
  if (mine || (write && !before)) delete inv.answer;
  return {
    kind: 'call',
    ...(mine ? { answer: { requestState: mine.requestState, choice: mine.choice } } : {}),
    finish: (result) => { if (write || mine) { inv.done.push({ hash, result }); inv.next = inv.done.length; } },
    soFar: () => [...inv.done],
  };
}
