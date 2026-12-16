/**
 * @file 人が書いた SKILL.md を、書いたところを壊さずに直す（仕様書 第50.19.5節・第50.19.10節、Q-406・Q-418）。
 *
 * すでにあるスキルに表・画面・決まりを足すとき、公式のスキルの写しを作るとき、一般のスキルを M2Office の道具に当て直すときに使う。
 * 頭の見出し（YAML）は、直す項目の行だけを書き換え、ほかの行はそのまま残す。
 * 本文には「表の使い方」の節を印（HTML の注釈）で囲んで置き、次に直すときはその節だけを置き換える。
 */

/** 本文に置く「表の使い方」の節の始まりと終わりの印。 */
const TABLES_BEGIN = '<!-- m2office-tables -->';
const TABLES_END = '<!-- /m2office-tables -->';

/** 頭の見出しの行と本文に分ける。見出しが無ければ行は空。 */
function split(text: string): { lines: string[]; body: string; had: boolean } {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
  return m ? { lines: m[1]!.split('\n'), body: src.slice(m[0].length), had: true } : { lines: [], body: src, had: false };
}

function join(lines: string[], body: string): string {
  return `---\n${lines.join('\n')}\n---\n${body.replace(/^\n+/, '')}`;
}

const indentOf = (line: string) => line.length - line.trimStart().length;

/** 頭の段（字下げの無い行）の `key` の範囲（続く字下げの行を含む）。無ければ `null`。 */
function topRange(lines: string[], key: string): [number, number] | null {
  const i = lines.findIndex((l) => indentOf(l) === 0 && new RegExp(`^${key}:`).test(l));
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && (lines[j]!.trim() === '' || indentOf(lines[j]!) > 0)) j++;
  // 終わりの空行は、次の項目との区切りとして残す
  while (j > i + 1 && lines[j - 1]!.trim() === '') j--;
  return [i, j];
}

/** 頭の段の `key` を 1 行の値にする（無ければ足す）。 */
function setTop(lines: string[], key: string, value: string): void {
  const r = topRange(lines, key);
  if (r) lines.splice(r[0], r[1] - r[0], `${key}: ${value}`);
  else lines.push(`${key}: ${value}`);
}

/** `metadata` の中の `key` を 1 行の値にする（無ければ足す。`metadata` が無ければ作る）。 */
function setMeta(lines: string[], key: string, value: string): void {
  const r = topRange(lines, 'metadata');
  if (!r || lines[r[0]]!.trim() !== 'metadata:') {
    if (r) lines.splice(r[0], r[1] - r[0]);
    lines.push('metadata:', `  ${key}: ${value}`);
    return;
  }
  const [start, end] = r;
  const child = lines.slice(start + 1, end).find((l) => l.trim() !== '');
  const pad = child ? ' '.repeat(indentOf(child)) : '  ';
  for (let i = start + 1; i < end; i++) {
    if (indentOf(lines[i]!) === pad.length && lines[i]!.trimStart().startsWith(`${key}:`)) {
      let j = i + 1;
      while (j < end && (lines[j]!.trim() === '' || indentOf(lines[j]!) > pad.length)) j++;
      lines.splice(i, j - i, `${pad}${key}: ${value}`);
      return;
    }
  }
  lines.splice(end, 0, `${pad}${key}: ${value}`);
}

/** YAML の 1 行の文字の値（引用符で囲む）。 */
const quoted = (v: string) => JSON.stringify(v);

/**
 * SKILL.md の頭の見出しを直す。指定した項目だけを書き換える。
 *
 * @param edit.tools `allowed-tools` を書いているときだけ、この一覧に置き換える（書いていなければ足さない。表の道具は自動で入る）
 * @param edit.forceTools `allowed-tools` を書いていなくても、この一覧を書く（公式のスキルの写しで、道具を確かに残すため）
 */
export function editSkillFrontmatter(text: string, edit: {
  name?: string; version?: string; id?: string; copiedFrom?: string; adaptedFrom?: string; tools?: string[]; forceTools?: boolean;
  /** 作った人（`metadata.author`。コミュニティに公開するときに承認の画面で入れた名前。第54.7.3節） */
  author?: string;
  /** アイコンの名前（`metadata.m2office-icon`。第54.8.3節） */
  icon?: string;
  /** ライセンス（`license`。コミュニティに公開するときは Apache-2.0。第54.7.3節） */
  license?: string;
}): string {
  const { lines, body } = split(text);
  if (edit.name !== undefined) setTop(lines, 'name', edit.name);
  if (edit.tools && (edit.forceTools || topRange(lines, 'allowed-tools'))) setTop(lines, 'allowed-tools', `[${edit.tools.join(', ')}]`);
  if (edit.id !== undefined) setMeta(lines, 'm2office-id', edit.id);
  if (edit.version !== undefined) setMeta(lines, 'version', edit.version);
  if (edit.copiedFrom !== undefined) setMeta(lines, 'm2office-copied-from', quoted(edit.copiedFrom));
  // 一般のスキルを当て直した印（`{元の名前}@{元の版か指紋}`。第50.19.10節、Q-418）
  if (edit.adaptedFrom !== undefined) setMeta(lines, 'm2office-adapted-from', quoted(edit.adaptedFrom));
  if (edit.author !== undefined) setMeta(lines, 'author', quoted(edit.author));
  if (edit.icon !== undefined) setMeta(lines, 'm2office-icon', edit.icon);
  if (edit.license !== undefined) setTop(lines, 'license', edit.license);
  return join(lines, body);
}

/**
 * 本文を置き換える（頭の見出しはそのまま）。一般のスキルを当て直すときに使う（第50.19.10節、Q-418）。
 *
 * @remarks 「表の使い方」の節があれば、置き換えた本文の終わりに残す
 */
export function setSkillBody(text: string, body: string): string {
  const { lines, had } = split(text);
  const usage = tablesSectionOf(text);
  const next = `${body.trim()}\n`;
  const out = had ? join(lines, next) : next;
  return usage ? setTablesSection(out, usage) : out;
}

/** 本文の「表の使い方」の節を置き換える（無ければ終わりに足す）。 */
export function setTablesSection(text: string, section: string): string {
  const { lines, body, had } = split(text);
  const block = `${TABLES_BEGIN}\n## 表の使い方\n\n${section.trim()}\n${TABLES_END}`;
  const s = body.indexOf(TABLES_BEGIN);
  const e = body.indexOf(TABLES_END);
  const next = s >= 0 && e > s
    ? `${body.slice(0, s)}${block}${body.slice(e + TABLES_END.length)}`
    : `${body.trimEnd()}\n\n${block}\n`;
  return had ? join(lines, next) : next;
}

/** 本文の「表の使い方」の節（無ければ空）。 */
export function tablesSectionOf(text: string): string {
  const { body } = split(text);
  const s = body.indexOf(TABLES_BEGIN);
  const e = body.indexOf(TABLES_END);
  return s >= 0 && e > s ? body.slice(s + TABLES_BEGIN.length, e).replace(/^\s*## 表の使い方\s*/, '').trim() : '';
}

/** 本文の最初の見出し（`# 〇〇`）を変える（無ければ頭に足す）。業務の名前になる。 */
export function setSkillTitle(text: string, title: string): string {
  const { lines, body, had } = split(text);
  const next = /^#\s+.+$/m.test(body) ? body.replace(/^#\s+.+$/m, `# ${title}`) : `# ${title}\n\n${body}`;
  return had ? join(lines, next) : next;
}
