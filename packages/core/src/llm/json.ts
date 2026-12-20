/**
 * @file AI の答えの中から、JSON の部分を取り出す部品。
 *
 * AI は、頼んだ JSON の前後に説明や ``` を付けることがある。正規表現の `\{[\s\S]*\}` は、形の崩れた答えで「{」が長く続くと
 * 何秒も止まる（5 万字で約 4 秒）ので、文字で探す。
 */

/**
 * 最初の「{」から最後の「}」まで（`open` が「[」なら「]」まで）を取り出す。無ければ `undefined`。
 *
 * 正しい JSON かは確かめない。読むところで `JSON.parse` の失敗に備える。
 *
 * @example JSON.parse(jsonPart(res.text) ?? 'null')
 */
export function jsonPart(text: string, open: '{' | '[' = '{'): string | undefined {
  const start = text.indexOf(open);
  const end = text.lastIndexOf(open === '{' ? '}' : ']');
  return start >= 0 && end > start ? text.slice(start, end + 1) : undefined;
}
