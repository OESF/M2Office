/**
 * @file 外のプログラム（ffmpeg）を使う重い処理を、1 つのプロセスの中で 1 つずつ行うための順番待ち。
 *
 * 業務は同時にいくつか動く（仕様書 第9.3節「同時に動かす数」）。動画の書き出しと録音の分割が重なると、
 * 小さなサーバーではメモリと CPU が足りなくなるので、ここで順番を待たせる。
 *
 * @see 仕様書 第20.4.6節「重い処理」
 */

let last: Promise<unknown> = Promise.resolve();

/**
 * 前の重い処理が終わってから、渡した処理を行う。
 *
 * @param work 行う処理。失敗しても、次に待っている処理は進む
 * @returns `work` の結果（例外もそのまま返る）
 *
 * @remarks `work` の中から、もう一度この関数を呼ばない（自分を待って終わらなくなる）
 */
export function heavyTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = last.then(work, work);
  last = mine.catch(() => undefined);
  return mine;
}
