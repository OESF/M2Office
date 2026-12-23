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

/** 済ませた呼び出し 1 つ。M2Office の中の読み取り（{@link rememberForResume}）も、同じ並びに控える。 */
export interface DoneGoogleCall {
  /** 道具と引数のしるし。 */
  hash: string;
  result: unknown;
  /** 書く道具か。読んだものは、書いた中身がそれを元に決まるため、書いたものと一緒に控える。 */
  write?: boolean;
  /** 本人が問いに答えて読めたものか。 */
  answered?: boolean;
}

/** 1 つの操作（M2Office の道具の呼び出し 1 回）の続き。 */
export interface GoogleInvocation {
  /** この操作の中で済ませた呼び出し（前に止まるまでの分を含む。行った順）。 */
  done: DoneGoogleCall[];
  /** 本人が答えた問い。1 度だけ使う。 */
  answer?: { hash: string; requestState: string; choice: string };
}

/** この操作で返った問い。 */
interface Asked extends Error {
  question: { done: DoneGoogleCall[] };
}

interface Invocation extends GoogleInvocation {
  /** 次に見る書き込みの場所。 */
  next: number;
  /** もう使った読み取り。同じものを続けて読んだとき、2 度目は読み直す。 */
  used: Set<DoneGoogleCall>;
  asked?: Asked;
}

interface Scope {
  routes?: Map<string, GoogleAgentRoute>;
  invocation?: Invocation;
  /** 問いを本人に出さない（読む道具と、なくてもよいもの）。問いで断ったときに呼ぶ。 */
  quiet?: () => void;
  /** Google が省いて返したことを控える口。 */
  gap?: (text: string) => void;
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

/**
 * 1 つの操作として動かす。済ませた呼び出しは `inv.done` に足される。
 *
 * @remarks
 * **途中で問いが返ったら、道具がその失敗を受け流していても、最後に問いとして投げ直す**（問いが消えて、できたように見えるのを防ぐ）。
 * 問いのあとの呼び出しは、すべて同じ問いで断る（本人の答えの前に、先へ進ませない）
 */
export async function withGoogleInvocation<T>(given: GoogleInvocation, fn: () => Promise<T>): Promise<T> {
  const inv: Invocation = Object.assign(given, { next: 0, used: new Set<DoneGoogleCall>() });
  try {
    const out = await store.run({ ...store.getStore(), invocation: inv }, fn);
    if (!inv.asked) return out;
  } catch (err) {
    if (!inv.asked) throw err;
  }
  inv.asked.question.done = soFar(inv);
  throw inv.asked;
}

/** この操作で問いが返ったことを控える。操作の外（見回りなど）では何もしない。 */
export function noteGoogleQuestion(err: Asked): void {
  const inv = store.getStore()?.invocation;
  if (inv) inv.asked ??= err;
}

/**
 * 問いが返っても本人に聞かず、ただの断りとして扱う（仕様書 第14.3.6.6節）。
 *
 * @param refused 問いで断ったときに呼ぶ
 * @remarks 読む道具と、控えの文書を作る・飾りの画像を貼るなど、できなくても頼みごとは済むものに使う。**できなかったことを、必ず結果に書く**
 */
export function withoutGoogleQuestions<T>(fn: () => Promise<T>, refused: () => void = () => undefined): Promise<T> {
  const outer = store.getStore();
  return store.run({ ...outer, quiet: () => { refused(); outer?.quiet?.(); } }, fn);
}

/**
 * この中で、Google が省いて返したことを `note` に集める（仕様書 第14.3.6.6節）。
 *
 * @remarks 接続口の答えの形には「省いた」を入れる場所が無い。黙って捨てると、すべて読めたように見えるため、別に運ぶ
 */
export function withGoogleGaps<T>(fn: () => Promise<T>, note: (text: string) => void): Promise<T> {
  return store.run({ ...store.getStore(), gap: note }, fn);
}

/** Google が省いて返したことを控える（読んだ側の道具が、結果に書く）。集める人がいなければ何もしない。 */
export function noteGoogleGap(text: string): void {
  store.getStore()?.gap?.(text);
}

/**
 * Google に書く合間に M2Office の中を読むとき、続きから行っても前と同じ答えを返す（仕様書 第14.3.6.6節）。
 *
 * @param key 何を読むか（同じ操作の中で重ならない名前）
 * @remarks 書いたものを自分で覚えてから次を書くところ（「作ったフォルダの番号を覚える」など）で使う。
 * 使わないと、続きから行うときに「もう作ってある」と読めてしまい、済ませた書き込みと順番が合わなくなる
 */
export async function rememberForResume<T>(key: string, read: () => Promise<T>): Promise<T> {
  const resumed = resumeCall(`local:${key}`, false);
  if (resumed.kind === 'done') return resumed.result as T;
  const value = await read();
  if (resumed.kind === 'call') resumed.finish(value);
  return value;
}

/** 問いを本人に出さないことになっているときの、断ったしるしを付ける口。出してよいなら `undefined`。 */
export function quietGoogleQuestions(): (() => void) | undefined {
  return store.getStore()?.quiet;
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

/** 次の書き込みの場所。無ければ `done` の終わり。 */
function nextWrite(inv: Invocation): number {
  let i = inv.next;
  while (i < inv.done.length && !inv.done[i]!.write) i++;
  return i;
}

/**
 * 預けるぶん。最後の書き込みより後に読んだものは、続きを行うときに読み直せるので持たない（本人が答えて読めたものは残す）。
 */
function soFar(inv: Invocation): DoneGoogleCall[] {
  const last = inv.done.findLastIndex((d) => d.write);
  return inv.done.filter((d, i) => i <= last || d.answered);
}

/**
 * 呼び出しの前に、続きがあるかを見る。
 *
 * @param write 書く道具か
 * @returns 前に済ませていれば、その結果。書く道具で、済ませたものと中身が違えば `changed`（行わない）。まだなら、答えがあれば添えて返す
 * @throws この操作で、すでに問いが返っているとき
 * @remarks
 * 書き込みは、行った順のとおりでなければならない。読み取りは、同じ書き込みの間なら順番を問わない（並べて読むと前後するため）。
 * 書く前に読んだものは、続きから行うときも**前に読んだとおり**に返す。書いた後のものを読むと、済ませた書き込みと中身が変わってしまう
 */
export function resumeCall(hash: string, write: boolean): ResumedCall {
  const inv = store.getStore()?.invocation;
  if (!inv) return { kind: 'call', finish: () => undefined, soFar: () => [] };
  if (inv.asked) throw inv.asked;
  const at = nextWrite(inv);
  const pending = inv.done[at];
  if (write && pending) {
    if (pending.hash !== hash) return { kind: 'changed' };
    inv.next = at + 1;
    return { kind: 'done', result: pending.result };
  }
  if (!write) {
    const before = inv.done.slice(inv.next, at).find((d) => d.hash === hash && !inv.used.has(d));
    if (before) {
      inv.used.add(before);
      return { kind: 'done', result: before.result };
    }
  }
  // 済ませた分をたどり終える前の読み取りには、答えを使わない（答えは、止まったところのもの）
  const mine = !pending && inv.answer?.hash === hash ? inv.answer : undefined;
  if (mine || write) delete inv.answer;
  return {
    kind: 'call',
    ...(mine ? { answer: { requestState: mine.requestState, choice: mine.choice } } : {}),
    finish: (result) => {
      const entry: DoneGoogleCall = { hash, result, ...(write ? { write: true } : {}), ...(mine && !write ? { answered: true } : {}) };
      inv.used.add(entry);
      inv.done.splice(nextWrite(inv), 0, entry);
      if (write) inv.next = inv.done.length;
    },
    soFar: () => soFar(inv),
  };
}
