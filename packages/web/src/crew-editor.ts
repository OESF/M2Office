/**
 * @file クルーの編集の画面（仕様書 第54.8.2節「編集」「ファイルを足す・消す」）の、直しかけの中身の決まり。
 *
 * 入力欄は表示を中身に合わせる作りなので、いまの中身を返し損なうと、打った文字がすぐ元に戻る。
 * そのため、画面の部品から切り出してテストで確かめる。
 */

/** 編集の画面が持つ状態。 */
export interface CrewEditState {
  /** 開いたときのファイル（文でないものは `text: null`） */
  files: { path: string; text: string | null }[];
  /** 直しかけの中身（パス → 中身）。足したファイルの直しも入る */
  edits: Record<string, string>;
  /** 足したファイル（パス → 書き始めの中身） */
  added: Record<string, string>;
  /** 消すファイル */
  removed: string[];
}

/** いまの中身（直しかけなら直しかけの中身）。文でないファイルと、無いファイルは `null`。 */
export function currentText(s: CrewEditState, path: string): string | null {
  if (path in s.added) return s.edits[path] ?? s.added[path]!;
  const saved = s.files.find((f) => f.path === path)?.text ?? null;
  return saved === null ? null : s.edits[path] ?? saved;
}

/**
 * 保存のときに送るもの。
 *
 * @returns `files` は直したファイルと足したファイル（パス → 中身）、`changed` はそのうち直したもの（印を付ける）、`dirty` は送るものがあるか
 */
export function editPayload(s: CrewEditState): { files: Record<string, string>; changed: Record<string, string>; remove: string[]; dirty: boolean } {
  const saved = (path: string) => s.files.find((f) => f.path === path)?.text ?? '';
  const changed = Object.fromEntries(Object.entries(s.edits).filter(([p, t]) => !(p in s.added) && t !== saved(p) && !s.removed.includes(p)));
  const files = { ...changed, ...Object.fromEntries(Object.keys(s.added).map((p) => [p, currentText(s, p)!])) };
  return { files, changed, remove: s.removed, dirty: Object.keys(files).length + s.removed.length > 0 };
}
