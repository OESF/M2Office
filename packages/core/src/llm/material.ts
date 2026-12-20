/**
 * @file AI に渡す材料（文書・メール・調べた文）の量を、1 か所で決める（仕様書 第20.2.7節、ADR-0187）。
 *
 * 文書は終わりまで渡す。1 度に渡せる量を超えるときだけ分け、それでも渡し切れなければ、どこまで渡したかを必ず書く。
 * 黙って切ると、後ろに書かれた条件を「書かれていない」と答えてしまう。
 */

import type { LlmProvider } from './provider.js';

/** 1 度に渡す文字の量。ふつうの契約書（数万字）の何倍も入る。 */
export const MATERIAL_CHARS = 200_000;

/** ローカル AI に 1 度に渡す文字の量。1 度に読める量が、クラウドのモデルより小さいため。 */
export const MATERIAL_CHARS_LOCAL = 30_000;

/** AI が書いた文を残す長さの歯止め。ふつうの答えの何十倍も長く、壊れて書き続けた答えだけが当たる。 */
export const ANSWER_GUARD = 50_000;

/** 1 つの文書を分ける数の上限。壊れたファイルで頼みが増え続けないための歯止め。 */
const PARTS_MAX = 30;

type Reader = Pick<LlmProvider, 'name'> | null | undefined;

/** その AI に 1 度に渡せる文字の量。 */
export const materialChars = (llm?: Reader): number => (llm?.name === 'local' ? MATERIAL_CHARS_LOCAL : MATERIAL_CHARS);

/** どこまで読んだかの断り。全部読んだなら空。 */
export const readUpTo = (read: number, total: number): string =>
  (read < total ? `長いため、先頭の ${read.toLocaleString('ja-JP')} 字だけを読みました（全 ${total.toLocaleString('ja-JP')} 字）` : '');

/**
 * 材料を 1 度の頼みに入れる。
 *
 * @returns そのままの文。量を超えるときだけ切り、切ったことを終わりに書く（AI が「書かれていない」と取り違えないように）
 */
export function material(text: string, llm?: Reader): string {
  const max = materialChars(llm);
  return text.length <= max ? text : `${text.slice(0, max)}\n…（${readUpTo(max, text.length)}）`;
}

/** 長い文書を、段落の切れ目で、決まった量ずつに分ける。 */
export function splitText(text: string, size: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cutAt = rest.lastIndexOf('\n', size);
    const at = cutAt > size * 0.5 ? cutAt : size;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\n+/, '');
  }
  if (rest || parts.length === 0) parts.push(rest);
  return parts;
}

/**
 * 文書を終わりまで読むために、AI に渡す順に分ける。ほとんどの文書は 1 つのまま。
 *
 * @returns 分けた文と、読み切れないときの断り（`note`。読み切れるなら空）
 */
export function materialParts(text: string, llm?: Reader): { parts: string[]; note: string } {
  const all = splitText(text, materialChars(llm));
  const parts = all.slice(0, PARTS_MAX);
  return { parts, note: all.length > parts.length ? readUpTo(parts.reduce((n, p) => n + p.length, 0), text.length) : '' };
}
