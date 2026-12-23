/**
 * @file 秘書の答えに、Google のつなぎで読んだメールや予定が入っているかを見分ける（仕様書 第14.3.5.9節）。
 *
 * 読んだところ（接続口・メールの一覧）が {@link noteGoogleUse} で印を付け、答えを組み立てる側が {@link watchGoogleUse} で受け取る。
 * あいだの関数の引数を増やさずに運ぶ。印の付いた答えは、本人が Google を切断したときに消す。
 */

import { AsyncLocalStorage } from 'node:async_hooks';

interface Watch {
  used: boolean;
  outer?: Watch;
}

const store = new AsyncLocalStorage<Watch>();

/**
 * この中で Google から読んだものを使ったかを見張る。
 *
 * @returns 関数の結果と、使ったか。入れ子にすると、外側にも印が付く
 */
export async function watchGoogleUse<T>(fn: () => Promise<T>): Promise<{ value: T; used: boolean }> {
  const outer = store.getStore();
  const watch: Watch = { used: false, ...(outer ? { outer } : {}) };
  const value = await store.run(watch, fn);
  return { value, used: watch.used };
}

/** Google のつなぎで読んだものを渡した。見張る人がいなければ何もしない。 */
export function noteGoogleUse(): void {
  for (let w = store.getStore(); w; w = w.outer) w.used = true;
}
