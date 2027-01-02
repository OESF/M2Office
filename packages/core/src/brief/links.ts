/**
 * @file ブリーフと会議の準備のリンク（仕様書 第9.5.5.1.4節・第9.5.5.2節、ADR-0213）。道具が返した行き先だけを、プログラムがリンクにする。
 *
 * Web で調べた出典の URL は 200 字を超えることが多く、推論に書き写させると、リンクを落とすか 1 字違えて開けなくなる。
 * そこで、推論に渡す前に、行き先をどれも短い印（`link:1a2b3c4d`）に置き換え、書き上がった文の印を元の行き先に戻す。
 * 短い行き先だけをそのまま渡すと、印の無い項目に推論が印を作ってしまうため、例外は設けない。
 * 道具が返していない行き先は、推論が作ったものとみなし、リンクを外して文字だけを残す。
 */

import { createHash } from 'node:crypto';
import type { AgentDefinition } from '@m2office/shared';

/** この字数を超える行き先は、文の途中に書かれたものも置き換える。短い行き先は、ほかの言葉や行き先の一部に当たりうるので、値の全体だけにする。 */
const LONG = 30;

/** 値の全体が、Web の URL か、画面の中の場所（`/inventory/…`）か。 */
const isDestination = (v: string): boolean => /^https?:\/\/[^\s<>"'\\]+$/.test(v) || /^\/(?!\/)(?=[\w\-.~%/]*[a-z])[\w\-.~%/]*$/.test(v);

/** 行き先の印。同じ行き先は、どの段でも同じ印になる。 */
const markOf = (url: string): string => `link:${createHash('sha256').update(url).digest('hex').slice(0, 8)}`;

/**
 * 道具の結果から、行き先を集める。
 *
 * @param values 道具の結果や、前の段の出力
 * @returns 値の全体が行き先になっているもの（`url`・`path`・`link` など）
 *
 * @remarks 文の途中に書かれた URL は集めない。メールや Web の文に紛れた行き先を、押せるリンクに変えないため（不変則 I-6）
 */
export function collectLinks(values: unknown): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') { if (isDestination(v)) out.add(v); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(values);
  return out;
}

/** 行き先を印に置き換えた写しを返す（推論に渡す分だけ。残す記録は元のまま）。 */
export function shortenLinks<T>(value: T, links: ReadonlySet<string>): T {
  // 長いものから置き換える。短い行き先が、長い行き先の一部のことがあるため
  const all = [...links].sort((a, b) => b.length - a.length);
  if (all.length === 0 || value === undefined) return value;
  let json = JSON.stringify(value);
  for (const url of all) {
    const whole = JSON.stringify(url);
    json = url.length > LONG ? json.replaceAll(whole.slice(1, -1), markOf(url)) : json.replaceAll(whole, `"${markOf(url)}"`);
  }
  return JSON.parse(json) as T;
}

/** Markdown のリンク。文字の中の角括弧は 1 段まで（「[重要] 見積の件」のような件名）。 */
const MD_LINK = /\[((?:[^[\]\n]|\[[^[\]\n]{0,80}\]){1,200})\]\(([^()\s]{1,4000})\)/g;

/**
 * 推論が書いた文の印を元の行き先に戻し、道具が返していない行き先のリンクを外す。
 *
 * @param text 推論が書いた文
 * @param links 道具が返した行き先（{@link collectLinks}）
 * @param instruction 段の指示。指示に書いた場所（`[メールを開く](/mail)`）は、道具が返していなくても使える
 */
export function restoreLinks(text: string, links: ReadonlySet<string>, instruction = ''): string {
  const byMark = new Map([...links].map((u) => [markOf(u), u]));
  const given = new Set([...instruction.matchAll(/\]\((\/[^()\s]+)\)/g)].map((m) => m[1]!));
  const target = (href: string): string | null => {
    if (/^link:/i.test(href)) return byMark.get(href.toLowerCase()) ?? null;
    if (/^(https?:\/\/|\/)/i.test(href)) return links.has(href) || given.has(href) ? href : null;
    return null;
  };
  // 行き先の中の括弧は、画面の Markdown がリンクの終わりと読むため、符号にする
  const link = (label: string, url: string) => `[${label.replace(/\[/g, '【').replace(/\]/g, '】')}](${url.replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
  return text
    .replace(MD_LINK, (_all, label: string, href: string) => {
      const url = target(href);
      return url ? link(label, url) : label;
    })
    // リンクの形にせず、印だけを書いたもの
    .replace(/\blink:[0-9a-f]{8}\b/gi, (mark) => {
      const url = byMark.get(mark.toLowerCase());
      return url ? link('開く', url) : '';
    });
}

/**
 * 行き先をプログラムが確かめる業務か。ブリーフと会議の準備は、メール・資料・画面へのリンクをいくつも並べるため、推論に長い行き先を書き写させない。
 *
 * @param def 業務の定義
 */
export const usesToolLinks = (def: Pick<AgentDefinition, 'id' | 'category'>): boolean => def.category === 'briefing' || def.id === 'meeting-prep';

/** 読み上げる文のためにリンクを外し、文字だけを残す（URL を声で読ませない）。 */
export const withoutLinks = (text: string): string => text.replace(MD_LINK, '$1');

/** 印の写し方。{@link usesToolLinks} の業務の、段の指示の後に添える。 */
export const TOOL_LINK_NOTE = [
  '',
  '# リンクの書き方',
  '道具の結果の行き先（url・path・link・source）は、`link:1a2b3c4d` のような短い印にしてある。リンクは `[文字](link:1a2b3c4d)` のように、印を 1 字も変えずに写して書く。印は後で本物の行き先に置き換わる。',
  '**その項目に付いている行き先だけを使う。** 別の項目の行き先を付けない。行き先の無い項目にはリンクを付けない。行き先を自分で作らない。印だけを文の中に書かない。',
].join('\n');
