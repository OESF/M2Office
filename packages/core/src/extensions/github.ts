/**
 * @file GitHub の公開のリポジトリから、スキルのフォルダだけを読む（仕様書 第50.19.10節 M4-2、Q-418）。
 *
 * 管理者が渡した `https://github.com/{持ち主}/{リポジトリ}/tree/{版}/{フォルダ}` の URL から、そのフォルダの中のファイルを読む。
 * 読む先は GitHub の決まった宛先（`api.github.com` と `raw.githubusercontent.com`）だけで、会社のデータは送らない。
 * 読んだものは、ファイルからの取り込みと同じ確かめに通す（第12.9.2節）。プログラムは読んでも動かさない（不変則 I-7）。
 */

import { ROLE_FILE, SKILL_FILE, SKILL_FOLDER_ENTRY, toRoleFiles } from './skill.js';
import type { ExtensionFiles } from './loader.js';
import { EXTENSION_FILE_MAX_BYTES } from './package-file.js';

/** 読む URL の部品。 */
export interface GithubFolder {
  owner: string;
  repo: string;
  /** 版（ブランチ・タグ・コミット）。 */
  ref: string;
  /** リポジトリの中のフォルダ（`/` 区切り。空ならリポジトリの直下）。 */
  path: string;
}

/** 読むファイルの数の上限（`.m2ext` と同じ）。 */
const MAX_FILES = 200;

/** たどるフォルダの深さの上限。 */
const MAX_DEPTH = 4;

/** 1 回の読み込みの待ち時間。 */
const TIMEOUT_MS = 15_000;

/** 名前に使える文字（持ち主・リポジトリ・版）。 */
const NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * GitHub のフォルダの URL を読む。
 *
 * @returns 読めなければ `null`。`github.com` の `tree` の URL だけを受ける（ほかの宛先には読みに行かない）
 * @remarks 版に `/` を含むブランチは受けない（フォルダとの切れ目が決まらないため）。タグかコミットを使う
 */
export function parseGithubFolderUrl(url: string): GithubFolder | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.port) return null;
  const parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  const [owner, repo, kind, ref, ...rest] = parts;
  if (!owner || !repo || kind !== 'tree' || !ref) return null;
  if (![owner, repo, ref].every((p) => NAME.test(p)) || rest.some((p) => p === '..' || p === '.' || p.includes('\\'))) return null;
  return { owner, repo: repo.replace(/\.git$/, ''), ref, path: rest.join('/') };
}

/** GitHub の中身の一覧の 1 件（使うところだけ）。 */
type ContentItem = { type: string; name: string; path: string; size: number; download_url: string | null };

/**
 * GitHub のフォルダの中のファイルを読む。
 *
 * @param fetchImpl 読み込みの口（試すときに差し替える）
 * @returns 読んだファイル（フォルダの名前を、スキルの名前の手がかりとして添える）と、読めなかった理由
 * @remarks
 * 危険度: read。GitHub から読むだけで、会社のデータは送らない。読む先は `api.github.com` と `raw.githubusercontent.com` だけ。
 * ファイルの数（200）・大きさの合計（5 MB）・深さ（4）を超えたら読むのをやめる
 */
export async function fetchGithubFolder(
  folder: GithubFolder, fetchImpl: typeof fetch = fetch,
): Promise<{ files: ExtensionFiles; problems: string[] }> {
  const files: ExtensionFiles = new Map();
  let total = 0;
  const get = (url: string) => fetchImpl(url, {
    headers: { 'User-Agent': 'M2Office', Accept: 'application/vnd.github+json' },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const walk = async (path: string, depth: number): Promise<string | null> => {
    const api = `https://api.github.com/repos/${encodeURIComponent(folder.owner)}/${encodeURIComponent(folder.repo)}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(folder.ref)}`;
    const res = await get(api);
    if (res.status === 404) return 'フォルダが見つかりません（公開のリポジトリか、URL の版とフォルダを確かめてください）';
    if (!res.ok) return `GitHub から読めませんでした（${res.status}）`;
    const list = await res.json() as ContentItem[] | ContentItem;
    if (!Array.isArray(list)) return 'URL はフォルダではありません。スキルのフォルダ（ROLE.md か SKILL.md のあるフォルダ）の URL を渡してください';
    for (const item of list) {
      const rel = folder.path ? item.path.slice(folder.path.length + 1) : item.path;
      if (item.type === 'dir') {
        if (depth >= MAX_DEPTH) continue;
        const problem = await walk(item.path, depth + 1);
        if (problem) return problem;
        continue;
      }
      if (item.type !== 'file' || !item.download_url) continue;
      if (files.size >= MAX_FILES) return `ファイルが多すぎます（${MAX_FILES} まで）`;
      total += item.size;
      if (total > EXTENSION_FILE_MAX_BYTES) return 'フォルダが大きすぎます（5 MB まで）';
      // 中身を読む先は GitHub の決まった宛先だけ（一覧に書かれた別の宛先には読みに行かない）
      const raw = new URL(item.download_url);
      if (raw.protocol !== 'https:' || raw.hostname !== 'raw.githubusercontent.com') continue;
      const body = await get(raw.toString());
      if (!body.ok) return `${rel} を読めませんでした（${body.status}）`;
      const bytes = new Uint8Array(await body.arrayBuffer());
      files.set(rel, bytes);
    }
    return null;
  };
  try {
    const problem = await walk(folder.path, 0);
    if (problem) return { files: new Map(), problems: [problem] };
  } catch (err) {
    return { files: new Map(), problems: [`GitHub から読めませんでした（${(err as Error).message}）`] };
  }
  if (!files.has(ROLE_FILE) && !files.has(SKILL_FILE)) return { files: new Map(), problems: ['フォルダに ROLE.md も SKILL.md もありません。スキルのフォルダの URL を渡してください'] };
  // スキルの name を省いたときは、フォルダの名前を使う（第12.12.2節）
  const last = (folder.path || folder.repo).split('/').pop()!;
  files.set(SKILL_FOLDER_ENTRY, new TextEncoder().encode(last));
  // 一般のスキル（SKILL.md）も、クルーのロール（ROLE.md）として持つ（第12.1.2節）
  return { files: toRoleFiles(files), problems: [] };
}
