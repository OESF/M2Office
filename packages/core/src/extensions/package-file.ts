/**
 * @file 拡張機能のファイル（`.m2ext`）の作成と展開。
 *
 * `.m2ext` は ZIP であり、直下に `SKILL.md` を置く（JSON の定義は第 0.131.0 版で廃止）。展開はメモリの上だけで行い、
 * ディスクには書かない。入れてよいファイル以外は、展開の時点で拒否する。
 *
 * @see 仕様書 第12.10.2節 ファイルの形式
 */

import JSZip from 'jszip';
import { ROLE_FILE, SKILL_FILE, SKILL_FOLDER_ENTRY, toRoleFiles } from './skill.js';
import { isAllowedExtensionFile, type ExtensionFiles } from './loader.js';

/** `.m2ext` の大きさの上限（仕様書 第12.10.2節）。 */
export const EXTENSION_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** 展開したあとの大きさの合計の上限。極端に圧縮したファイルで記憶を使い尽くさないため。 */
const EXPANDED_MAX_BYTES = 20 * 1024 * 1024;

/** ファイルの数の上限。 */
const MAX_ENTRIES = 200;

/**
 * ファイルの集まりを `.m2ext`（ZIP）にする。
 *
 * @remarks 入れてよいファイルだけを入れる。ほかのファイルは飛ばし、その名前を返す。
 */
export async function packExtension(files: ExtensionFiles): Promise<{ data: Uint8Array; skipped: string[] }> {
  const zip = new JSZip();
  const skipped: string[] = [];
  for (const [path, bytes] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!isAllowedExtensionFile(path)) { skipped.push(path); continue; }
    // 同じ中身から同じファイルができるよう、日時を固定する
    zip.file(path, bytes, { date: new Date('2026-01-01T00:00:00Z') });
  }
  const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return { data, skipped };
}

/**
 * `.m2ext`（ZIP）を展開する。
 *
 * @returns 展開したファイルと、展開の段階で見つかった問題。問題があれば取り込まない
 *
 * @remarks
 * すべてのファイルが 1 つのフォルダの下にある場合（フォルダごと圧縮した場合）は、そのフォルダを外す。
 * パスに `..` や絶対パスを含むものは拒否する。中身の検証は {@link loadExtensionFiles} で行う。
 */
export async function unpackExtension(data: Uint8Array): Promise<{ files: ExtensionFiles; problems: string[] }> {
  const files: ExtensionFiles = new Map();
  if (data.length > EXTENSION_FILE_MAX_BYTES) {
    return { files, problems: ['ファイルが大きすぎます（5 MB まで）'] };
  }
  let zip: JSZip;
  // SKILL.md を 1 つだけ渡されたとき（ZIP でない。第12.10.2節）
  if (looksLikeSkill(data)) {
    files.set(ROLE_FILE, data);
    return { files, problems: [] };
  }
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    return { files, problems: ['ZIP としても ROLE.md・SKILL.md としても読めません。拡張機能のファイル（.m2ext・.zip・.skill）か、ROLE.md・SKILL.md を選んでください'] };
  }
  const entries = Object.values(zip.files).filter((e) => !e.dir && !isJunk(e.name));
  if (entries.length > MAX_ENTRIES) return { files, problems: [`ファイルの数が多すぎます（${MAX_ENTRIES} まで）`] };
  // JSZip は `..` を正規化して名前を返すため、正規化の前の名前で確かめる
  const original = (e: JSZip.JSZipObject) => e.unsafeOriginalName ?? e.name;
  const unsafe = entries.filter((e) => {
    const n = original(e);
    return n.startsWith('/') || n.split('/').includes('..') || n.includes('\\');
  });
  if (unsafe.length > 0) return { files, problems: [`不正なパスがあります: ${unsafe.map(original).join(', ')}`] };

  const prefix = commonFolder(entries.map((e) => e.name));
  let total = 0;
  for (const e of entries) {
    // 展開しながら数え、上限を超えたらそこで止める（全部展開してから比べると、小さな ZIP が数 GB に膨らむ。2026-10-12 の点検）
    const bytes = await readCapped(e, EXPANDED_MAX_BYTES - total);
    if (!bytes) return { files: new Map(), problems: ['展開したあとの大きさが大きすぎます'] };
    total += bytes.length;
    files.set(e.name.slice(prefix.length), bytes);
  }
  // 一般のスキル（SKILL.md）も、クルーのロール（ROLE.md）として持つ（第12.1.2節）
  if (!files.has(ROLE_FILE) && files.has(SKILL_FILE)) {
    const moved = toRoleFiles(files);
    files.clear();
    for (const [k, v] of moved) files.set(k, v);
  }
  // スキルの name を省いたときは、フォルダの名前を使う（スキルと同じ。仕様書 第12.12.2節）
  if (prefix && files.has(ROLE_FILE)) files.set(SKILL_FOLDER_ENTRY, new TextEncoder().encode(prefix.replace(/\/$/, '')));
  return { files, problems: [] };
}

/**
 * ZIP の 1 つのファイルを、展開しながら読む。上限を超えたら展開を止めて `null`。
 *
 * @param budget 読んでよい残りの大きさ（バイト）
 */
function readCapped(e: JSZip.JSZipObject, budget: number): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let stopped = false;
    const stream = e.nodeStream('nodebuffer') as NodeJS.ReadableStream & { destroy?: () => void };
    stream.on('data', (d: Buffer) => {
      if (stopped) return;
      size += d.length;
      if (size > budget) { stopped = true; stream.pause(); stream.destroy?.(); resolve(null); return; }
      chunks.push(d);
    });
    stream.on('error', (err: Error) => { if (!stopped) reject(err); });
    stream.on('end', () => { if (!stopped) resolve(new Uint8Array(Buffer.concat(chunks))); });
  });
}

/** 文字のファイルで、先頭がフロントマター（---）なら SKILL.md とみなす。ZIP は先頭が PK で始まる。 */
function looksLikeSkill(data: Uint8Array): boolean {
  if (data[0] === 0x50 && data[1] === 0x4b) return false;
  const head = new TextDecoder().decode(data.slice(0, 64)).replace(/^\uFEFF/, '');
  return head.startsWith('---');
}

/** OS が自動で作るファイル。取り込みの対象にしない。 */
function isJunk(name: string): boolean {
  return name.startsWith('__MACOSX/') || name.split('/').some((p) => p === '.DS_Store' || p === 'Thumbs.db');
}

/** すべてのパスが同じ 1 つのフォルダの下にあり、直下に manifest.json が無ければ、そのフォルダ名（末尾に `/`）。 */
function commonFolder(names: string[]): string {
  if (names.includes('manifest.json') || names.includes(SKILL_FILE) || names.includes(ROLE_FILE)) return '';
  const first = names[0]?.split('/')[0];
  if (!first || !names.every((n) => n.startsWith(`${first}/`))) return '';
  return `${first}/`;
}
