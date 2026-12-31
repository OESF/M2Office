/**
 * @file Gmail のラベルの一覧の読み方（仕様書 第9.5.1.1.4節）。REST と MCP の接続口が同じものを使う。
 */

/**
 * Gmail のラベルの一覧から、本人が作ったものだけを選ぶ。
 *
 * @param labels Google が返した一覧。`type` を返さないつなぎ（MCP）では、ID の形で見分ける（本人のものは `Label_` で始まる）
 */
export function userLabels(labels: readonly { id?: string; name?: string; type?: string }[]): Map<string, string> {
  return new Map(labels.filter((l) => l.id && l.name && (l.type ? l.type === 'user' : /^Label_/.test(l.id))).map((l) => [l.id!, l.name!]));
}
