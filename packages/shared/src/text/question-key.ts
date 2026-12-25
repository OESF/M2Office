/**
 * @file 社内ナレッジ Q&A の、同じ質問を見分ける（仕様書 第9.5.4節「これまでの質問と答え」、ADR-0219）。
 *
 * 前の答えを消すサーバーと、一覧から隠す画面で、同じ決まりを使うため、ここに置く。
 */

/**
 * 質問を比べる形にする。全角と半角・大文字と小文字・空白・終わりの「？」「。」の違いだけなら、同じ質問とみなす。
 *
 * @remarks 言い回しの違う質問は、別の質問のままにする。似ているだけの質問の答えを消すと、元に戻せないため
 */
export function questionKey(question: string): string {
  const s = question.normalize('NFKC').toLowerCase().replace(/\s/g, '');
  let end = s.length;
  while (end > 0 && '。.?!、,'.includes(s[end - 1]!)) end -= 1;
  return s.slice(0, end);
}
