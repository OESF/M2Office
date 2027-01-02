/**
 * @file 問題集の成績のうち、直しに使っていない新しい問いの分を、1 行にする（仕様書 第49.10節、ADR-0242）。
 *
 * 指示を直すときに見た問いで合格しても、ほかの言い方で動くとは言えない。そのため、指示にも前の直しにも使っていない問いに
 * `fresh: true` を付け、その分の成績を別に出す。新しい問いで外れて指示を直したら、その問いから印を外し、別の新しい問いを足す。
 */

/**
 * 新しい問いの成績。新しい問いが無ければ空の文。
 *
 * @template T
 * @param {T[]} rows 採点の終わったもの
 * @param {(row: T) => unknown} isFresh 新しい問いか
 * @param {(row: T) => boolean} isOk 正解か
 * @param {(row: T) => string} name 外れたものを挙げるときの名前
 */
export function freshLine(rows, isFresh, isOk, name) {
  const fresh = rows.filter((r) => isFresh(r));
  if (fresh.length === 0) return '';
  const missed = fresh.filter((r) => !isOk(r));
  return `直しに使っていない新しい問い: 正解 ${fresh.length - missed.length}/${fresh.length}${missed.length ? `（外れ: ${[...new Set(missed.map(name))].join('・')}）` : ''}`;
}
