/**
 * @file 保存のボタンの判定（仕様書 第6.10.4.2節）。直したところがあるかと、数秒で消してよい知らせか。
 *
 * 画面の部品（`save.tsx`）から分けてあるのは、ブラウザ無しで試せるようにするため。
 */

/**
 * 2 つの値の中身が同じか。
 *
 * @remarks
 * 画面の下書きと、サーバーから読んだ値を比べる。項目の順番の違いと、「項目が無い」と `undefined` の違いは同じとみなす
 * （画面で一度触って戻しただけの値を「直した」と数えないため）。`null` と空の文字は別のものとして扱う。
 */
export function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameContent(x, b[i]));
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => sameContent(x[k], y[k]));
}

/** 最後に保存できた中身。`savedThen` は、そのとき画面が「保存されている」と受け取っていた値。 */
export interface SentContent { value: unknown; savedThen: unknown }

/**
 * 直したところがあるか（保存のボタンを押せるか）。
 *
 * @param value いま画面に入っている中身
 * @param saved サーバーから読んだ、保存されている中身。渡さない画面では `undefined`
 * @param sent この画面で最後に保存できた中身。まだ保存していなければ `null`
 *
 * @remarks
 * 保存した後に `saved` が変わっていなければ、まだ読み直していないということなので、`saved` は古い。送った中身とだけ比べる
 * （古い値と比べると、保存した後で元の値に戻したときに「直していない」と数えてしまい、戻せなくなる）。
 * 読み直した後は、`saved` と送った中身のどちらかと同じなら直していないとみなす。サーバーが値を整えることがあるため（前後の空白を除くなど）。
 */
export function hasChanges(value: unknown, saved: unknown, sent: SentContent | null): boolean {
  if (sent && sameContent(value, sent.value)) return false;
  if (sent && sameContent(saved, sent.savedThen)) return true;
  return saved === undefined || !sameContent(value, saved);
}

/**
 * 終わったことだけを伝える短い知らせか（「保存しました」「文面を直しました」「削除しました」など）。
 *
 * @remarks ほかに読むことがある知らせ（注意・件数の内訳・次にすること）は、途中に「。」や「（」が入るので当たらない。数秒で消さない。
 * 「保存できませんでした」のような、できなかった知らせも当てない。失敗は自分では消さない（仕様書 第6.10.4.2節）。
 */
export function isBriefDone(text: string): boolean {
  const t = text.trim();
  return /^[^。（\n]{1,24}した。?$/.test(t) && !/ませんでした。?$/.test(t);
}
