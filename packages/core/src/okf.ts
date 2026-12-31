/**
 * @file OKF（Open Knowledge Format）v0.2 の文書を書く、共通の部分（仕様書 第11.10節）。
 *
 * 個人の資料の目録（`library/okf.ts`。第44.16節）と、会社の知識の書き出し（`knowledge/export.ts`。第11.14.2節）が使う。
 * OKF の新しい版が出たら、違いを見比べて、ここと 2 つの書き出しを直し、{@link OKF_VERSION} を上げる。
 */

/** 合わせている OKF の版（最上位の `index.md` に書く）。 */
export const OKF_VERSION = '0.2';

/**
 * 頭書き（YAML）を `---` で囲む。
 *
 * @remarks
 * Google ドライブの表示などは頭書きを Markdown の段落として描き、行を 1 つにつなげて読みにくくする。
 * そこで各行の終わりに空白 2 つ（Markdown の改行。YAML では意味を持たない）を置き、閉じの `---` の前に空行を入れる
 * （空行が無いと、すぐ上の行が `---` で大きな見出しになる）。
 */
export function okfFrontMatter(lines: string[]): string[] {
  return ['---', ...lines.map((l) => `${l}  `), '', '---'];
}

/** YAML の文字（JSON の文字は YAML の二重引用符の文字として読める）。 */
export const okfText = (s: string): string => JSON.stringify(s);

/** 題名を、どの OS でもファイル名に使える形にする（記号と改行を除き、60 字まで）。空になれば `fallback`。 */
export function okfFileBase(title: string, fallback: string): string {
  return [...title.replace(/[\u0000-\u001f\\/:*?"<>|#[\]^]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 60).join('').trim() || fallback;
}

/** 相対のリンクの行き先（Markdown のリンクが「(」「)」で切れないよう、それも符号にする）。 */
export const okfLink = (path: string): string => encodeURI(path).replace(/\(/g, '%28').replace(/\)/g, '%29');

/** リンクの文字（かぎかっこを除き、1 行にする）。 */
export const okfLabel = (s: string): string => s.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();
