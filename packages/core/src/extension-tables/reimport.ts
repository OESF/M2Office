/**
 * @file クルーを取り込み直すとき、会社で直した内容が消えないかを見る（仕様書 第12.10.2.1節、ADR-0228）。
 *
 * 「会社で直した」は、最後に取り込んだ（または M2Office の道具に当て直した）版と、いまの版の中身の違いで見る。
 * 新しいファイルにも同じ直しが入っていれば、消えるものは無いとみなす。版の番号だけの違いは数えない。
 */

import type { ExtensionFiles } from '../extensions/loader.js';
import { ROLE_FILE, SKILL_FILE } from '../extensions/skill.js';
import { editSkillFrontmatter } from './skill-edit.js';
import type { ExtensionVersion } from './versions.js';

/** 取り込んだ版の覚え書きの頭（`importPackage` が書く）。 */
export const IMPORT_NOTES = { file: 'ファイルから取り込み', github: 'GitHub から取り込み', community: 'コミュニティから取り込み' } as const;
/** M2Office の道具に当て直した版の覚え書きの頭（人の直しではない）。 */
export const ADAPT_NOTE = '当て直した: ';

/** 示す直しの記録の数。 */
const EDITS_SHOWN = 5;

/** 取り込む前に示すもの（どれかがあれば確かめる）。 */
export interface ReimportLoss {
  /** 会社で直した所のうち、新しいファイルに入っていないもの（パス）。 */
  files: string[];
  /** 会社で直した記録（新しい順）。 */
  edits: { note: string; at: string }[];
  /** 消える表と項目（値のある記録の件数つき）。 */
  removed: string[];
}

type VersionRow = Omit<ExtensionVersion, 'files'>;

/** 人の直しではない版か（取り込んだ・当て直した）。 */
function fromOutside(note: string): boolean {
  return note.startsWith(ADAPT_NOTE) || Object.values(IMPORT_NOTES).some((p) => note.startsWith(p));
}

/**
 * 最後に取り込んだ版と、そのあとに会社で直した版に分ける。
 *
 * @param history 新しい順の版
 * @returns `base` は比べる元の版（会社で作ったクルーなら `null`）
 */
export function companyEdits(history: VersionRow[]): { base: string | null; edits: VersionRow[] } {
  const i = history.findIndex((v) => fromOutside(v.note));
  return i < 0 ? { base: null, edits: history } : { base: history[i]!.version, edits: history.slice(0, i) };
}

const dec = (b: Uint8Array) => new TextDecoder().decode(b);

/** 比べるために、ロールの版の番号をそろえた中身にする。古い名前（SKILL.md）はロールとして扱う。 */
function comparable(files: ExtensionFiles): Map<string, string> {
  const out = new Map<string, string>();
  for (const [path, bytes] of files) {
    // 取り込みのときに覚えたフォルダの名前など（`.` で始まるもの）は、人が直すものではない
    if (path.split('/').some((p) => p.startsWith('.'))) continue;
    const role = path === ROLE_FILE || path === SKILL_FILE;
    out.set(role ? ROLE_FILE : path, role ? editSkillFrontmatter(dec(bytes), { version: '0' }) : Buffer.from(bytes).toString('base64'));
  }
  return out;
}

/**
 * 会社で直した所のうち、新しいファイルに入っていないものを返す。
 *
 * @param base 最後に取り込んだ版の中身。`null`（会社で作った・残っていない）なら、いまの版と違うものをすべて返す
 * @param current いまの版の中身
 * @param next 取り込もうとしている中身
 */
export function lostEdits(base: ExtensionFiles | null, current: ExtensionFiles, next: ExtensionFiles): string[] {
  const b = base ? comparable(base) : null;
  const cur = comparable(current);
  const nxt = comparable(next);
  const out: string[] = [];
  for (const [path, text] of cur) {
    if (nxt.get(path) === text) continue;
    if (b && b.get(path) === text) continue;
    out.push(path);
  }
  // 会社で消したファイルが、また現れる
  for (const path of b?.keys() ?? []) if (!cur.has(path) && nxt.has(path)) out.push(`${path}（会社で消したもの）`);
  return out.sort();
}

/** 示す形にする（新しいものから数件）。 */
export function shownEdits(edits: VersionRow[]): { note: string; at: string }[] {
  return edits.slice(0, EDITS_SHOWN).map((e) => ({ note: e.note, at: e.savedAt }));
}
