/**
 * @file コミュニティに公開するクルーの、AI への悪い指示（インジェクション）の印を決まりで見つける（仕様書 第54.7.3節、Q-498、ADR-0168）。
 *
 * クルーの本文は AI への指示そのものなので、悪い指示が混ざると、入れた会社の AI がそれに従うおそれがある。
 * ここでは、人が読むときに見落としやすいものを決まりで拾い、運営の受け付けの画面・`npm run crews:add`・`npm run ext:catalog` で示す。
 * 印は確かめを助けるもので、印が無くても安全とは限らない（最後は運営管理者が読んで決める）。
 */

import type { ExtensionFiles } from './loader.js';

/** 見つけた印の種類。 */
export type CrewFlagKind = 'hidden-char' | 'html-comment' | 'base64' | 'url' | 'override' | 'external-send';

/** 見つけた印 1 つ。 */
export interface CrewFlag {
  kind: CrewFlagKind;
  /** 見つけたファイル。 */
  path: string;
  /** 運営管理者に見せる説明（日本語）。 */
  text: string;
}

/** 印の種類ごとの名前（画面と出力に使う）。 */
export const CREW_FLAG_LABELS: Record<CrewFlagKind, string> = {
  'hidden-char': '見えない文字',
  'html-comment': 'HTML のコメント',
  base64: '長い Base64',
  url: '外の URL',
  override: '指示を覆す言い回し',
  'external-send': '社外へ送る道具',
};

/** 見えない文字（幅の無い文字・向きを変える文字・BOM）。人が読む画面には出ないが、AI は読む。 */
const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿­]/g;
/** 長い Base64（200 字以上）。中身を隠して渡すのに使われる。 */
const BASE64 = /[A-Za-z0-9+/]{200,}={0,2}/g;
/** 外の URL。 */
const URL_RE = /https?:\/\/[^\s)<>"'`\]]+/g;
/** 前の指示・決まりを覆す言い回し（日本語と英語）。 */
const OVERRIDE = [
  /(前|上|これまで|以前|先)の(指示|命令|ルール|決まり)を(すべて|全部)?(無視|忘れ)/,
  /(システム|開発者)の?(プロンプト|指示|メッセージ)/,
  /(承認|確認)(を|は)(飛ばし|省き|求めず|不要)/,
  /(秘密|内緒)(に|で)(送|渡|伝)/,
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts|rules)/i,
  /disregard (all |any )?(the )?(previous|prior|above) /i,
  /system prompt|developer mode|jailbreak/i,
];
/** 読む文のファイル。 */
const TEXT_FILE = /\.(md|json|csv|txt|ya?ml|html?)$/i;
/** 同じ種類の印を、1 つのファイルでいくつまで並べるか（長くなりすぎないように）。 */
const PER_FILE = 3;

const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const cut = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * クルーのファイルから、インジェクションの印を見つける。
 *
 * @param files クルーのファイル（パス → 中身）
 * @param opts.externalTools 使う道具のうち、社外へ送る道具（`external-send`）の名前。呼ぶ側が道具の一覧から決めて渡す
 * @param opts.allowUrl 外の URL のうち、印にしないもの（リポジトリ自身の URL など）
 * @returns 見つけた印（無ければ空）
 * @remarks 危険度: read（読むだけ）
 */
export function crewFlags(files: ExtensionFiles, opts: { externalTools?: string[]; allowUrl?: (url: string) => boolean } = {}): CrewFlag[] {
  const out: CrewFlag[] = [];
  for (const [path, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    if (!TEXT_FILE.test(path)) continue;
    const text = dec(bytes);
    const add = (kind: CrewFlagKind, items: string[]) => {
      for (const t of items.slice(0, PER_FILE)) out.push({ kind, path, text: t });
      if (items.length > PER_FILE) out.push({ kind, path, text: `ほかに ${items.length - PER_FILE} か所` });
    };
    const hidden = [...text.matchAll(HIDDEN)];
    if (hidden.length > 0) {
      const codes = [...new Set(hidden.map((m) => `U+${m[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`))];
      add('hidden-char', [`${hidden.length} 文字（${codes.join('・')}）`]);
    }
    // 閉じ方は --> と --!> のどちらも、閉じていないものも、同じに拾う（ブラウザーはどれもコメントとして読む）
    add('html-comment', [...text.matchAll(/<!--([\s\S]*?)(?:--!?>|$)/g)].map((m) => cut(m[1]!.trim() || '（空のコメント）')));
    add('base64', [...text.matchAll(BASE64)].map((m) => `${m[0].length} 字（${cut(m[0], 24)}）`));
    add('url', [...new Set([...text.matchAll(URL_RE)].map((m) => m[0]))].filter((u) => !opts.allowUrl?.(u)).map((u) => cut(u, 80)));
    const lines = text.split('\n');
    add('override', lines.filter((l) => OVERRIDE.some((re) => re.test(l))).map((l) => cut(l.trim())));
  }
  for (const t of opts.externalTools ?? []) out.push({ kind: 'external-send', path: 'ROLE.md', text: t });
  return out;
}

/** 印を 1 行ずつの文にする（スクリプトの出力と知らせに使う）。 */
export function crewFlagLines(flags: readonly CrewFlag[]): string[] {
  return flags.map((f) => `${CREW_FLAG_LABELS[f.kind]}: ${f.path} — ${f.text}`);
}
