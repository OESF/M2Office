/**
 * @file 道具の足りなさの記録（仕様書 第54.4.8節「磨き方」）。
 *
 * 拡張機能が使えなかった道具・足りなかった道具を、道具の名前と種類と回数だけで数える。運営が次に作る道具を決める材料にする。
 * 頼みの文・引数・結果・誰の呼び出しかは残さない。名前は推論が書いたものを含むので、道具の名前の形でないものは数えない。
 */

/**
 * 足りなさの種類。
 *
 * - `not_in_catalog`: 作る AI が選んだが、作るときの道具の一覧に無かった
 * - `unusable`: 一覧にあるが、会社で使えない（業務を入れていない・接続が無い）ので外した
 * - `refused`: 拡張機能の業務が使うときに断られた（定義に無い・段が違う・承認の手前で送ろうとした）
 * - `returns_mismatch`: 返すものが約束（`returns`）と違った
 */
export type ToolGapKind = 'not_in_catalog' | 'unusable' | 'refused' | 'returns_mismatch';

/** 1 件の足りなさ。 */
export interface ToolGap {
  kind: ToolGapKind;
  tool: string;
}

/** 記録を残す日数。過ぎた分は、足し込むときに消す。 */
export const TOOL_GAP_KEEP_DAYS = 90;

/** 道具の名前の形（`gmail.send`・`acct.list_invoices`・`x.拡張機能.表.op` は数えない）。 */
const TOOL_NAME = /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+){1,2}$/;

/**
 * 数えてよい道具の名前にする。
 *
 * @returns 道具の名前の形でない・長すぎるものは `null`（推論が書いた文を残さないため）
 */
export function toolGapName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const n = name.trim();
  return n.length <= 64 && TOOL_NAME.test(n) ? n : null;
}

/**
 * 足りなさを、数えてよいものだけにそろえる（名前の形を確かめ、同じものを 1 つにする）。
 */
export function toolGaps(kind: ToolGapKind, names: readonly unknown[]): ToolGap[] {
  const tools = new Set(names.map(toolGapName).filter((n): n is string => n !== null));
  return [...tools].map((tool) => ({ kind, tool }));
}
