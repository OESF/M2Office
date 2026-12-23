/**
 * @file スキル（SKILL.md）で書いた業務エージェントを、拡張機能に組み立てる（仕様書 第12.12節、ADR-0029）。
 *
 * **エンジニアが知っているスキル（Claude Code の Skills・Agent Skills）の書き方のまま読む。**
 * スキルの項目は、M2Office で意味のあるものは同じ意味で効かせ（`name`・`description`・`when_to_use`・`argument-hint`・
 * `arguments` と `$ARGUMENTS` の置き換え・`disable-model-invocation`・`user-invocable`・`effort`・補助のファイル）、
 * 意味の無いものは無視して知らせる。M2Office で覚えることは 4 つだけ（第12.12.1節）:
 * ツールは `allowed-tools` に M2Office のツールを書く・利用者向けの説明は `HELP.md`・プログラムは動かない・承認は書かない。
 *
 * プログラム（`scripts/`、本文の `` !`コマンド` ``）は読み込まず、実行しない（不変則 I-7）。
 */

import { RISK_ORDER, isCrewIcon, isSupportingPath, type AgentDefinition, type AgentStep, type ApprovalStep, type EffectWork, type RiskLevel } from '@m2office/shared';
import { parseEffectWork } from '../effect/works.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { ExtensionFiles, ExtensionManifest } from './loader.js';
import { inferRequires, parseRequires } from './requires.js';
import { connectionPlaceholder, connectorTools, isConnectionToolName, type ConnectorDeclaration } from './connectors.js';
import { DECLARATION_FILE, readDeclarations } from '../extension-tables/declaration.js';
import { tableTools } from '../extension-tables/tools.js';

/**
 * クルーのロールのファイルの名前（仕様書 第12.1.2節、ADR-0161）。M2Office が作る・書き出すものはこの名前にする。
 */
export const ROLE_FILE = 'ROLE.md';

/** 一般のスキルの形式のファイルの名前。取り込みでは今までどおり受け付け、ロールとして持つ（第12.1.2節）。 */
export const SKILL_FILE = 'SKILL.md';

/**
 * ファイルの集まりの SKILL.md を ROLE.md に置き換える（ROLE.md が無いときだけ）。
 *
 * @remarks
 * 一般のスキルと、前に取り込んだ SKILL.md のものを、中では ROLE.md として扱うため、読み込みの入口ごとに通す。
 * 両方あるときは置き換えず、{@link loadExtensionFiles} が「どちらか 1 つ」と断る。もとの集まりは変えない
 *
 * @returns 置き換えた写し（置き換えが要らなければ、もとの集まり）
 */
export function toRoleFiles(files: ExtensionFiles): ExtensionFiles {
  if (files.has(ROLE_FILE) || !files.has(SKILL_FILE)) return files;
  return new Map([...files].map(([k, v]) => [k === SKILL_FILE ? ROLE_FILE : k, v]));
}

/** 補助のファイルの合計の上限（字。第12.12.2節）。 */
export const SKILL_FILES_MAX_CHARS = 500_000;

/** ツールを書かないときに使う、読むだけのツール（第12.12.1節）。 */
export const SKILL_DEFAULT_TOOLS = ['knowledge.search', 'file.read_text'];

/** 補助のファイルを読むツール（第12.12.2節）。補助のファイルがあるときだけ足す。 */
export const SKILL_READ_TOOL = 'skill.read';

/** フォルダの名前を覚えておくための、パッケージの中の印（`name` を省いたとき。第12.12.2節）。 */
export const SKILL_FOLDER_ENTRY = '.skill-folder';

/** 既定の上限（第12.12.5節）。 */
const LIMITS = { maxSteps: 10, maxTokens: 1_000_000, timeoutSec: 300 };
/**
 * 推論の強さが `xhigh`・`max`（高性能のモデル）のスキルの上限（第12.12.5節、第 0.146.0 版）。
 *
 * @remarks 契約書チェックのように、長い文書をツールを呼ぶたびに読み直す業務のため。強さを上げた業務だけが使う
 */
const LIMITS_ADVANCED = { maxSteps: 10, maxTokens: 1_000_000, timeoutSec: 600 };
/**
 * 点検する業務（`REVIEW.md` を持つもの。仕様書 第55.13.7節、Q-485）の上限。高性能の業務の上限を、点検と直しの分だけ広げる（時間 2.5 倍・量 3 倍。量は第20.2.7節）。
 */
const LIMITS_REVIEW = { maxSteps: 10, maxTokens: 3_000_000, timeoutSec: 1500 };

/** 点検の観点のファイル（仕様書 第55.13.1節）。置いてあれば、作業の段を別の AI が点検する。作業の役には見せない。 */
export const REVIEW_FILE = 'REVIEW.md';

/**
 * ファイルの中身を文字として読む。UTF-8 として読めないものと、NUL を含むもの（画像など）は `null`。
 *
 * @remarks 補助のファイルを拡張子で絞らず、文字として読めるかで決める（仕様書 第12.12.2節、Q-496）
 */
export function readCrewText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.includes('\u0000') ? null : text;
  } catch {
    return null;
  }
}

/** M2Office で使わないスキルの項目。取り込みの画面で知らせる（第12.12.2節）。 */
const IGNORED_FIELDS: Record<string, string> = {
  model: 'M2Office は会社の Gemini で動きます',
  context: 'M2Office の業務は、もともと 1 件ずつ独立して動きます',
  agent: 'M2Office の業務は、もともと 1 件ずつ独立して動きます',
  background: 'M2Office の業務は、もともと 1 件ずつ独立して動きます',
  'disallowed-tools': 'M2Office では、allowed-tools に書いたツールしか使えません',
  hooks: 'M2Office ではフックを動かしません',
  paths: 'M2Office にはファイルの場所がありません',
  shell: 'M2Office はコマンドを動かしません',
};

/** effort から推論の強さへ（第12.12.2節）。 */
const EFFORT_TIER: Record<string, AgentDefinition['tier']> = {
  low: 'fast', medium: 'standard', high: 'standard', xhigh: 'advanced', max: 'advanced',
};

/** フロントマターの値。一覧（`arguments` など）と、1 段の入れ子（`metadata`）を持てる。 */
export type Frontmatter = Record<string, string | string[] | Record<string, string>>;

/**
 * SKILL.md をフロントマターと本文に分ける。フロントマターが無ければ、全体を本文として読む（スキルと同じく、すべての項目は任意）。
 *
 * @remarks
 * YAML の基本の形だけを読む（依存のパッケージを増やさない。第20.8節）。
 * キーと値・引用符・複数行の文字（`|`・`>`）・一覧（`[a, b]` と `- a`）・1 段の入れ子（`metadata`）。
 */
export function parseSkill(text: string): { frontmatter: Frontmatter; body: string } {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
  if (!m) return { frontmatter: {}, body: src.trim() };
  const lines = m[1]!.split('\n');
  const data: Frontmatter = {};
  let i = 0;
  const block = (min: number, folded: boolean): string => {
    const out: string[] = [];
    while (i < lines.length && (lines[i]!.trim() === '' || indent(lines[i]!) >= min)) {
      out.push(lines[i]!.slice(Math.min(min, indent(lines[i]!))));
      i++;
    }
    while (out.length > 0 && out[out.length - 1]!.trim() === '') out.pop();
    return folded ? out.join(' ').replace(/\s+/g, ' ').trim() : out.join('\n');
  };
  const scalar = (raw: string, childIndent: number): string | string[] => {
    const v = raw.trim();
    if (v === '|' || v === '|-' || v === '>' || v === '>-') {
      const first = lines[i];
      return first === undefined ? '' : block(Math.max(indent(first), childIndent), v.startsWith('>'));
    }
    if (v.startsWith('[') && v.endsWith(']')) {
      return v.slice(1, -1).split(',').map((x) => unquote(x.trim())).filter(Boolean);
    }
    return unquote(v);
  };
  while (i < lines.length) {
    const line = lines[i]!;
    i++;
    if (!line.trim() || line.trim().startsWith('#') || indent(line) > 0) continue;
    const kv = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!;
    const rest = kv[2]!.trim();
    if (rest === '' && i < lines.length && indent(lines[i]!) > 0) {
      const depth = indent(lines[i]!);
      if (/^\s*-\s/.test(lines[i]!)) {
        // 一覧（- a）
        const items: string[] = [];
        while (i < lines.length && (lines[i]!.trim() === '' || indent(lines[i]!) >= depth)) {
          const it = /^\s*-\s+(.*)$/.exec(lines[i]!);
          i++;
          if (it) items.push(unquote(it[1]!.trim()));
        }
        data[key] = items;
        continue;
      }
      // 入れ子の対応表（metadata）
      const child: Record<string, string> = {};
      while (i < lines.length && (lines[i]!.trim() === '' || indent(lines[i]!) >= depth)) {
        const c = /^\s+([A-Za-z0-9_.-]+):(.*)$/.exec(lines[i]!);
        i++;
        if (c) {
          const v = scalar(c[2]!, depth + 1);
          child[c[1]!] = Array.isArray(v) ? v.join(' ') : v;
        }
      }
      data[key] = child;
    } else {
      data[key] = scalar(rest, 1);
    }
  }
  return { frontmatter: data, body: src.slice(m[0].length).trim() };
}

const indent = (line: string) => line.length - line.trimStart().length;

function unquote(v: string): string {
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    const inner = v.slice(1, -1);
    return v.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\n/g, '\n') : inner.replace(/''/g, "'");
  }
  return v;
}

/** 文字の値（一覧なら空白でつなぐ）。 */
const text = (v: Frontmatter[string] | undefined): string =>
  typeof v === 'string' ? v : Array.isArray(v) ? v.join(' ') : '';
/** 一覧の値（文字なら空白・「、」・「,」で区切る）。 */
const list = (v: Frontmatter[string] | undefined): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s、,]+/) : []).map((x) => x.trim()).filter(Boolean);
/** 真偽の値（スキルと同じく yes・on・1 も真）。 */
const truthy = (v: Frontmatter[string] | undefined): boolean => /^(true|yes|on|1)$/i.test(text(v).trim());

/**
 * 入力の欄の型（`m2office-inputs`。第12.12.3.1節）。名前は HTML の部品に合わせる。
 *
 * @remarks `implemented` が偽の型は文法の中に場所を決めてあるが、この版では使えない（取り込まずに知らせる）
 */
const INPUT_TYPES: Record<string, { format?: string; implemented: boolean; choice: 'none' | 'required' | 'optional' }> = {
  text: { implemented: true, choice: 'none' },
  textarea: { format: 'textarea', implemented: true, choice: 'none' },
  date: { format: 'date', implemented: true, choice: 'none' },
  file: { format: 'file', implemented: true, choice: 'none' },
  select: { implemented: false, choice: 'required' },
  radio: { format: 'radio', implemented: false, choice: 'required' },
  // 選択肢が無ければチェックボックス 1 つ（真か偽）、あればチェックボックスの組
  checkbox: { implemented: false, choice: 'optional' },
};
/** 欄の属性（第12.12.3.1節）。`implemented` が偽の属性は、この版では使えない。 */
const INPUT_ATTRIBUTES: Record<string, { implemented: boolean }> = {
  label: { implemented: false },
  placeholder: { implemented: true },
  default: { implemented: false },
};
/** 第 0.210.0 版までの日本語の種類の名前。配った拡張機能を壊さないために読み続ける。 */
const LEGACY_INPUT_TYPES: Record<string, string> = { 短文: 'text', 長文: 'textarea', 日付: 'date', ファイル: 'file' };
/** 第 0.210.0 版までの任意の印。 */
const LEGACY_OPTIONAL = /^[（(]任意[）)]/;

type InputSchema = {
  type: 'object'; required: string[];
  properties: Record<string, { type: 'string'; title: string; format?: string; examples?: string[] }>;
};

/** 読み取った 1 つの欄（文法どおりの形。第12.12.3.1節）。 */
interface InputLine {
  name: string;
  optional: boolean;
  type: string;
  /** 型の後ろの選択肢。書かれていなければ `null`。 */
  options: string[] | null;
  attributes: { name: string; args: (string | boolean)[] }[];
}

/**
 * `m2office-inputs` の 1 行を文法どおりに読む（第12.12.3.1節）。
 *
 * @returns 読めなければ理由。古い書き方（日本語の型・「（任意）」・型の後ろの `"…"`）も読む
 */
function readInputLine(line: string): InputLine | { error: string } {
  const head = /^(.+?)\s*[:：]\s*(.*)$/.exec(line);
  if (!head) return { error: '「欄の名前: 型」の形ではありません' };
  const optional = /[?？]$/.test(head[1]!);
  const name = head[1]!.replace(/\s*[?？]$/, '').trim();
  if (!name || /[?？@]/.test(name)) return { error: '欄の名前がありません（名前に ? と @ は使えません）' };
  const rest = head[2]!;
  let pos = 0;
  const space = () => { while (pos < rest.length && /\s/.test(rest[pos]!)) pos++; };
  /** `"…"` を読む（`\"` と `\\` を逃がす）。無ければ `null`。 */
  const str = (): string | null => {
    if (rest[pos] !== '"') return null;
    let out = '';
    for (pos++; pos < rest.length; pos++) {
      const ch = rest[pos]!;
      if (ch === '\\' && pos + 1 < rest.length) { out += rest[++pos]; continue; }
      if (ch === '"') { pos++; return out; }
      out += ch;
    }
    return null;
  };
  /** `( 値 , … )` を読む。 */
  const list = (allowBool: boolean): (string | boolean)[] | { error: string } => {
    pos++; // "("
    const out: (string | boolean)[] = [];
    space();
    if (rest[pos] === ')') { pos++; return out; }
    for (;;) {
      space();
      const s = str();
      if (s !== null) out.push(s);
      else {
        const word = /^(true|false)\b/.exec(rest.slice(pos));
        if (!allowBool || !word) return { error: '値は "…" で囲んでください' };
        out.push(word[1] === 'true');
        pos += word[1]!.length;
      }
      space();
      if (rest[pos] === ',') { pos++; continue; }
      if (rest[pos] === ')') { pos++; return out; }
      return { error: '「)」がありません' };
    }
  };

  const typeWord = /^[A-Za-z]+|^[^\s(（@"]+/.exec(rest);
  if (!typeWord) return { error: '型がありません' };
  const legacy = LEGACY_INPUT_TYPES[typeWord[0]];
  const type = legacy ?? typeWord[0].toLowerCase();
  pos = typeWord[0].length;
  let options: string[] | null = null;
  let legacyOptional = false;
  if (legacy) {
    // 古い書き方の「（任意）」は、日本語の型のすぐ後ろにだけ書かれていた
    space();
    const lo = LEGACY_OPTIONAL.exec(rest.slice(pos));
    if (lo) { legacyOptional = true; pos += lo[0].length; }
  } else if (rest[pos] === '(') {
    const got = list(false);
    if ('error' in got) return got;
    options = got as string[];
  }
  const attributes: InputLine['attributes'] = [];
  for (;;) {
    space();
    if (pos >= rest.length) break;
    if (rest[pos] === '@') {
      const a = /^@([a-z][a-z0-9]*)/.exec(rest.slice(pos));
      if (!a) return { error: '属性は @名前(…) の形で書きます' };
      pos += a[0].length;
      if (rest[pos] !== '(') return { error: `@${a[1]} の後ろに (…) がありません` };
      const args = list(true);
      if ('error' in args) return args;
      attributes.push({ name: a[1]!, args });
      continue;
    }
    // 第 0.211.0 版の、型の後ろの "…"（@placeholder と同じ）
    const s = str();
    if (s !== null) { attributes.push({ name: 'placeholder', args: [s] }); continue; }
    return { error: `「${rest.slice(pos)}」が読めません` };
  }
  return { name, optional: optional || legacyOptional, type, options, attributes };
}

/**
 * 入力のフォームを作る（第12.12.5節）。`m2office-inputs`、無ければ `arguments`、無ければ「依頼」の欄 1 つ。
 *
 * @param hint `argument-hint`。欄ごとの例が無いときに、ファイルでない最初の 1 行・複数行の欄に薄く置く
 * @returns 欄の定義と、取り込めない理由（`problems`）・知らせること（`notices`。知らない属性を無視したなど）
 */
export function parseInputs(
  inputs: string | undefined, args: string[] = [], hint = '',
): { schema: InputSchema; problems: string[]; notices: string[] } {
  const examples = hint ? { examples: [hint] } : {};
  if (inputs?.trim()) {
    const properties: InputSchema['properties'] = {};
    const required: string[] = [];
    const problems: string[] = [];
    const notices: string[] = [];
    const typeNames = Object.keys(INPUT_TYPES).join('・');
    for (const raw of inputs.split('\n')) {
      const line = raw.replace(/^[-*・\s]+/, '').trim();
      if (!line || line.startsWith('#')) continue;
      const bad = (why: string) => problems.push(`m2office-inputs の「${line}」: ${why}`);
      const read = readInputLine(line);
      if ('error' in read) { bad(`${read.error}（書き方は「欄の名前: 型 @属性(…)」。型は ${typeNames}）`); continue; }
      const spec = INPUT_TYPES[read.type];
      if (!spec) { bad(`型「${read.type}」はありません（型は ${typeNames}）`); continue; }
      if (spec.choice === 'none' && read.options) { bad(`${read.type} には選択肢を書けません`); continue; }
      if (spec.choice === 'required' && !read.options?.length) { bad(`${read.type} には選択肢を ("…", "…") で書きます`); continue; }
      if (!spec.implemented) { bad(`${read.type}${read.options ? '(…)' : ''} はこの版ではまだ使えません`); continue; }
      if (properties[read.name]) { bad('同じ名前の欄がほかにあります'); continue; }
      let placeholder: string | undefined;
      let failed = false;
      for (const a of read.attributes) {
        const attr = INPUT_ATTRIBUTES[a.name];
        if (!attr) { notices.push(`m2office-inputs の「${read.name}」の @${a.name} は知らない属性のため使いません`); continue; }
        if (!attr.implemented) { bad(`@${a.name} はこの版ではまだ使えません`); failed = true; break; }
        if (a.name === 'placeholder') {
          if (read.type !== 'text' && read.type !== 'textarea') { bad('@placeholder は text と textarea の欄に付けます'); failed = true; break; }
          if (a.args.length !== 1 || typeof a.args[0] !== 'string') { bad('@placeholder には "…" を 1 つ書きます'); failed = true; break; }
          // 画面が「例: 」を付けるので、書かれていれば外す
          placeholder = a.args[0].replace(/^例\s*[:：]\s*/, '').trim();
        }
      }
      if (failed) continue;
      // 欄ごとの例が無ければ、argument-hint をファイルでない最初の 1 行・複数行の欄に置く（第6.10.4.1節）
      const textual = read.type === 'text' || read.type === 'textarea';
      const first = textual && !Object.values(properties).some((p) => p.format === undefined || p.format === 'textarea');
      const example = placeholder ? { examples: [placeholder] } : first ? examples : {};
      properties[read.name] = { type: 'string', title: read.name, ...(spec.format ? { format: spec.format } : {}), ...example };
      if (!read.optional) required.push(read.name);
    }
    return { schema: { type: 'object', required, properties }, problems, notices };
  }
  if (args.length > 0) {
    const properties: InputSchema['properties'] = {};
    for (const [n, a] of args.entries()) properties[a] = { type: 'string', title: a, ...(n === 0 ? examples : {}) };
    return { schema: { type: 'object', required: [...args], properties }, problems: [], notices: [] };
  }
  return {
    schema: { type: 'object', required: ['request'], properties: { request: { type: 'string', title: '依頼', format: 'textarea', ...examples } } },
    problems: [], notices: [],
  };
}

/**
 * 指示の中の `$ARGUMENTS`・`$ARGUMENTS[N]`・`$N`・`$名前` を入力で置き換える（スキルと同じ。仕様書 第12.12.2節）。
 *
 * @param names 欄の名前の並び（`arguments` か入力の欄の順）
 * @remarks `\$` は置き換えずに `$` として残す
 */
export function substituteArguments(instruction: string, input: Record<string, unknown>, names: string[]): string {
  const keys = names.length > 0 ? names : Object.keys(input);
  const values = keys.map((k) => String(input[k] ?? '').trim());
  const all = values.filter(Boolean).join(' ');
  const byName = new Map(keys.map((k, n) => [k, values[n]!]));
  const ESC = '\u0000';
  return instruction
    .replace(/\\\$/g, ESC)
    .replace(/\$ARGUMENTS\[(\d+)\]/g, (_, n) => values[Number(n)] ?? '')
    .replace(/\$ARGUMENTS\b/g, all)
    .replace(/\$(\d+)\b/g, (_, n) => values[Number(n)] ?? '')
    .replace(/\$([^\s$0-9.,;:!?、。「」()（）\[\]{}'"`*]+)/gu, (whole, name: string) => (byName.has(name) ? byName.get(name)! : whole))
    .replaceAll(ESC, '$');
}

/** SKILL.md から組み立てた拡張機能のファイルと、知らせること・問題。 */
export interface SkillPackage {
  /** 検証に回すファイル（組み立てた `manifest.json` と `agents/<name>.json` を含む）。 */
  files: ExtensionFiles;
  /** 保存するファイル（元の SKILL.md・HELP.md・補助のファイル・アイコン。除いたものを含まない）。 */
  keep: ExtensionFiles;
  /** 取り込みの画面に出すこと（無視した項目・除いたプログラムなど）。 */
  notices: string[];
  problems: string[];
}

/**
 * SKILL.md を含むファイルの集まりを、拡張機能のファイルに組み立てる（仕様書 第12.12.5節）。
 *
 * @param registry ツールの登録簿（ツールの有無と危険度で、承認の段と扱う最大の危険度を決める）
 */
export function buildSkillPackage(files: ExtensionFiles, registry: ToolRegistry): SkillPackage {
  const notices: string[] = [];
  const problems: string[] = [];
  const decode = (b: Uint8Array) => new TextDecoder().decode(b);
  const { frontmatter: fm, body: rawBody } = parseSkill(decode(files.get(ROLE_FILE) ?? new Uint8Array()));
  const meta = (typeof fm['metadata'] === 'object' && !Array.isArray(fm['metadata']) ? fm['metadata'] : {}) as Record<string, string>;

  // 本文のコマンド（!`...`）は実行しない。消して知らせる（第12.12.6節）
  let body = rawBody;
  const commands = [...body.matchAll(/!`[^`\n]+`|```!\n[\s\S]*?```/g)].length;
  if (commands > 0) {
    body = body.replace(/```!\n[\s\S]*?```/g, '（コマンドの実行は M2Office では行いません）').replace(/!`[^`\n]+`/g, '（コマンドの実行は M2Office では行いません）');
    notices.push(`本文のコマンド（!\`…\`）${commands} か所は実行しません。消して取り込みました`);
  }
  if (/\$\{CLAUDE_[A-Z_]+\}/.test(body)) notices.push('本文の ${CLAUDE_…} は M2Office では使えません。そのまま残しています');

  const folder = files.has(SKILL_FOLDER_ENTRY) ? decode(files.get(SKILL_FOLDER_ENTRY)!).trim() : '';
  const name = text(fm['name']).trim() || folder;
  const description = (text(fm['description']).trim() || firstLine(body)).slice(0, 1536);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) {
    problems.push(name
      ? `name（${name}）は英小文字・数字・ハイフンで書いてください（64 字まで。例: expense-check）`
      : 'name がありません。name を書くか、ROLE.md を名前のフォルダに入れて ZIP にしてください');
  }
  if (!description) problems.push('description がありません。何をするか・いつ使うかを書いてください');
  if (!body) problems.push('ROLE.md に本文（業務の指示）がありません');
  for (const [k, why] of Object.entries(IGNORED_FIELDS)) if (k in fm) notices.push(`${k} は使いません（${why}）`);

  // 持ち込むもの: SKILL.md・HELP.md・宣言・アイコン・評価のケースと、それ以外の文字のファイル（補助のファイル）と文字でないファイル（持つだけ）。
  // scripts/ の下と隠しファイルは除く（第12.12.2節・第12.12.6節、Q-496）
  const keep: ExtensionFiles = new Map();
  const dropped: string[] = [];
  const held: string[] = [];
  const supporting: { path: string; text: string }[] = [];
  let help = '';
  let review = '';
  for (const [path, bytes] of files) {
    // コネクタの宣言（第12.11節）は SKILL.md と同じフォルダに置ける（第12.12.7節、第 0.131.0 版）
    if (path === ROLE_FILE || path === 'icon.png' || path === 'README.md' || path === SKILL_FOLDER_ENTRY
      || /^evals\/[^/]+\.json$/.test(path) || /^connectors\/[^/]+\.json$/.test(path)
      // 表・画面・決まりの宣言（第50.3節）。M2Office が読んで組み立てる
      || DECLARATION_FILE.test(path)
      // 会社ごとの設定の宣言（第54.7.1節）
      || path === 'settings.json') {
      keep.set(path, bytes);
      continue;
    }
    if (path === 'HELP.md') { keep.set(path, bytes); help = decode(bytes).trim(); continue; }
    // 点検の観点は補助のファイルにしない（作業の役が読めると、点検の役と同じ観点に寄せてしまう。第55.13.1節）
    if (path === REVIEW_FILE) { keep.set(path, bytes); review = decode(bytes).trim(); continue; }
    if (isSupportingPath(path)) {
      keep.set(path, bytes);
      const text = readCrewText(bytes);
      if (text === null) held.push(path);
      else supporting.push({ path, text });
      continue;
    }
    dropped.push(path);
  }
  if (dropped.length > 0) {
    notices.push(`次のファイルは取り込みませんでした（プログラムは M2Office の中で実行しません。隠しファイルも持ちません）: ${dropped.join(', ')}。本文がこれらに頼る部分は動きません`);
  }
  if (held.length > 0) {
    notices.push(`次のファイルは持ちますが、AI はまだ読みません（画像など文字でないもの）: ${held.join(', ')}`);
  }
  const chars = supporting.reduce((n, r) => n + r.text.length, 0);
  if (chars > SKILL_FILES_MAX_CHARS) {
    problems.push(`補助のファイルが長すぎます（合計 ${chars.toLocaleString('ja-JP')} 字。${SKILL_FILES_MAX_CHARS.toLocaleString('ja-JP')} 字まで）`);
  }

  // 同じフォルダのコネクタのツールも allowed-tools に書ける（<コネクタの ID>.<ツール>）。宣言の検証は組み立てた後に行う
  const connectors: ConnectorDeclaration[] = [];
  for (const [path, bytes] of keep) {
    if (!/^connectors\/[^/]+\.json$/.test(path)) continue;
    try {
      const c = JSON.parse(decode(bytes)) as ConnectorDeclaration;
      if (c && typeof c.id === 'string' && Array.isArray(c.tools)) connectors.push(c);
    } catch {
      // 読めない宣言は、組み立てた後の検証で理由を返す
    }
  }
  // ツールは allowed-tools に M2Office のツールを書く。スキルの環境のツールは無視して知らせる（第12.12.1節 1）
  const declared = list(fm['allowed-tools']).map((t) => t.replace(/\(.*\)$/, ''));
  // 同梱していない会社の接続のツール（<接続の ID>.<ツール>）は、会社の接続の画面で登録したものを使う（第12.11.0節、ADR-0037）。
  // 同梱したコネクタの ID と、内蔵のツールの頭の部分は除く
  const builtinPrefixes = new Set(registry.names().map((n) => n.split('.')[0]!));
  const bundledIds = new Set(connectors.map((c) => c.id));
  const connections = [...new Set(declared.filter((t) => isConnectionToolName(t, builtinPrefixes) && !bundledIds.has(t.split('.')[0]!)))];
  // 表を宣言していれば、表の道具（x.{拡張機能}.{表}.…）も allowed-tools に書ける（第50.7節）
  const extensionId = meta['m2office-id']?.trim() || `skill.${name}`;
  const declarations = readDeclarations(new Map([...keep].filter(([k]) => DECLARATION_FILE.test(k)).map(([k, v]) => [k, decode(v)])), extensionId);
  const ownTableTools = declarations.problems.length === 0 ? tableTools(extensionId, text(fm['name']).trim() || name, declarations.tables, declarations.rules, declarations.data, declarations.screens) : [];
  const local = registry.extend([
    ...connectors.flatMap((c) => connectorTools(c)),
    ...connections.map((n) => connectionPlaceholder(n)),
    ...ownTableTools,
  ]);
  if (connections.length > 0) {
    const ids = [...new Set(connections.map((n) => n.split('.')[0]!))];
    notices.push(`会社の接続（${ids.join('・')}）のツールを使います。管理者ページの「接続」で登録されていない会社では、この業務は使えません`);
  }
  const known = declared.filter((t) => local.get(t));
  const unknown = declared.filter((t) => !local.get(t));
  if (unknown.length > 0) notices.push(`allowed-tools の ${[...new Set(unknown)].join('・')} は M2Office のツールではないため使いません（M2Office のツールは開発者マニュアル 第6章）`);
  // allowed-tools を空で書けばツールを使わない。書かない・M2Office のツールが 1 つも無いときは、読むだけのツール
  const none = 'allowed-tools' in fm && declared.length === 0;
  // 表を宣言してツールを書かないときは、その表の道具をすべて使う（表だけの拡張機能。第50.3節）
  const fallback = ownTableTools.length > 0 ? [...ownTableTools.map((t) => t.name), ...SKILL_DEFAULT_TOOLS] : SKILL_DEFAULT_TOOLS;
  const tools = [...new Set(none ? [] : known.length > 0 ? known : fallback), ...(supporting.length > 0 ? [SKILL_READ_TOOL] : [])];

  const args = list(fm['arguments']);
  const { schema, problems: inputProblems, notices: inputNotices } = parseInputs(meta['m2office-inputs'], args, text(fm['argument-hint']));
  problems.push(...inputProblems);
  notices.push(...inputNotices);
  if (problems.length > 0) return { files: new Map(), keep, notices, problems };

  // 効果の推計に使う時間（仕様書 第6.7.12節）。形が違えば使わず、知らせる
  const effect = parseEffectWork(meta['m2office-effect']);
  if (meta['m2office-effect'] && !effect) notices.push('m2office-effect は「手でしていたこと | 手作業の分 | M2Office での分」の形で書きます。形が違うため使いません');
  const effort = text(fm['effort']).trim().toLowerCase();
  // 読むだけとして使う会社の接続の道具（第54.4.7節）。承認の段に置かない。実行のときは会社で読むだけのときだけ使える（hub.ts）
  const reads = [...new Set(list(meta['m2office-reads']).filter((x) => connections.includes(x) && tools.includes(x)))];
  const def = compileSkill({
    name, description, whenToUse: text(fm['when_to_use']).trim(), body, supporting, tools, inputs: schema,
    title: firstHeading(body) || name, approver: meta['m2office-approver']?.trim() ?? '',
    examples: (meta['m2office-examples'] ?? '').split('\n').map((l) => l.replace(/^[-*・\s]+/, '').trim()).filter(Boolean),
    help, effect, arguments: meta['m2office-inputs'] ? Object.keys(schema.properties) : args,
    connections, reads, ...(review ? { review } : {}),
    route: !truthy(fm['disable-model-invocation']),
    // 学ばない業務の印（第12.12.3節。契約書チェックなど）
    private: truthy(meta['m2office-private']),
    // 外部の AI を使ってよい業務の印（第16.3.7.1節、ADR-0059）。会社のデータを読むツールを持てば、実行のときに無視される
    externalAi: truthy(meta['m2office-external-ai']),
    menu: !('user-invocable' in fm) || truthy(fm['user-invocable']),
    tier: EFFORT_TIER[effort],
  }, local);
  // 会社の接続のツールは、組み立てのときには危険度が分からない。送るツールとして数える（承認の段が入るのと同じ扱い。
  // 仮のツールの危険度（read）のまま数えると、投稿する業務でも同意の画面に「読むだけ」と出ていた。仕様書 第12.11.2節）
  const risks = tools.map((t): RiskLevel | undefined => (connections.includes(t) && !reads.includes(t) ? 'external-send' : local.get(t)?.risk))
    .filter((r): r is RiskLevel => !!r);
  // 要るもの（内蔵の業務と会社の接続。第54.4.6節）。書いたものに、道具から分かるものを足す
  const declaredRequires = parseRequires(meta['m2office-requires']);
  if (declaredRequires.unknown.length > 0) {
    notices.push(`m2office-requires の ${declaredRequires.unknown.join('・')} は、この M2Office に無い業務・接続です。このままでは入れられません`);
  }
  const requires = inferRequires(tools, declaredRequires);
  // クルーのアイコン（第54.8.3節）。知らない名前は使わず、頭の 1 文字のままにする
  const iconName = meta['m2office-icon']?.trim() ?? '';
  if (iconName && !isCrewIcon(iconName)) notices.push(`m2office-icon の「${iconName}」は M2Office のアイコンに無いため使いません（選べる名前は開発者マニュアル 第4章）`);
  const manifest: ExtensionManifest = {
    id: extensionId,
    name: def.name,
    version: /^\d+\.\d+\.\d+$/.test(meta['version'] ?? '') ? meta['version']! : '1.0.0',
    description,
    publisher: { name: meta['author']?.trim() || '自社' },
    platform_schema: '>=1 <2',
    permissions: {
      tools,
      max_risk_level: risks.reduce<RiskLevel>((top, r) => (RISK_ORDER[r] > RISK_ORDER[top] ? r : top), 'read'),
      ...(connections.length > 0 ? { connections } : {}),
    },
    ...copiedFrom(meta['m2office-copied-from']),
    ...(requires ? { requires } : {}),
    ...(isCrewIcon(iconName) ? { icon_name: iconName } : {}),
  };
  const out: ExtensionFiles = new Map();
  const encode = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
  out.set('manifest.json', encode(manifest));
  out.set(`agents/${name}.json`, encode(def));
  for (const [k, v] of keep) if (k === 'icon.png' || k === 'README.md' || k.startsWith('evals/') || k.startsWith('connectors/') || k.startsWith('tables/') || k.startsWith('screens/') || k.startsWith('rules/') || k.startsWith('triggers/') || k.startsWith('company-rules/') || k.startsWith('data/') || k.startsWith('calc/') || k.startsWith('views/') || k === 'settings.json') out.set(k, v);
  return { files: out, keep, notices, problems };
}

/** 公式のスキルの写しの元（`{ID}@{版}`。仕様書 第50.19.5節）。読めなければ持たない。 */
function copiedFrom(v: string | undefined): { copied_from?: { id: string; version: string } } {
  const m = /^([A-Za-z0-9._-]+)@(\d+\.\d+\.\d+)$/.exec(v?.trim() ?? '');
  return m ? { copied_from: { id: m[1]!, version: m[2]! } } : {};
}

/** 本文の最初の見出し（`# 〇〇`）。 */
const firstHeading = (body: string) => /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? '';
/** 本文の最初の空でない行（見出しの印を外す）。 */
const firstLine = (body: string) => (body.split('\n').find((l) => l.trim()) ?? '').replace(/^#+\s*/, '').trim();

/**
 * スキルからエージェント定義を組み立てる（仕様書 第12.12.5節）。
 *
 * @remarks
 * 本文を指示にした段を 1 つ作る。送るツール（`external-send` 以上）があれば「作業 → 承認 → 送る」にする。
 * 承認は、社外にもお金にも関わらなければ自動で通る（ADR-0028）。
 */
export function compileSkill(s: {
  name: string; title: string; description: string; whenToUse: string; body: string;
  supporting: { path: string; text: string }[];
  tools: string[]; inputs: InputSchema; approver: string; examples: string[]; help: string;
  /** 効果の推計に使う時間（`metadata.m2office-effect`。第6.7.12節）。 */
  effect?: EffectWork | null;
  arguments: string[]; route: boolean; menu: boolean; tier?: AgentDefinition['tier'];
  /** 学ばない業務（`metadata.m2office-private`。第12.12.3節）。 */
  private?: boolean;
  /** 外部の AI を使ってよい業務（`metadata.m2office-external-ai`。第16.3.7.1節）。 */
  externalAi?: boolean;
  /** 同梱していない会社の接続のツール。危険度が分からないため、作業の段と送る段の両方に置く（第12.11.2節）。 */
  connections?: string[];
  /** そのうち、読むだけとして使うもの（`metadata.m2office-reads`。第54.4.7節）。作業の段にだけ置く。 */
  reads?: string[];
  /** 点検の観点（`REVIEW.md` の本文。第55.13.1節）。あれば作業の段に付け、上限を点検の分だけ広げる。 */
  review?: string;
}, registry: ToolRegistry): AgentDefinition {
  const connections = s.connections ?? [];
  const reads = (s.reads ?? []).filter((t) => connections.includes(t));
  const sends = s.tools.filter((t) => {
    if (connections.includes(t)) return false;
    const risk = registry.get(t)?.risk;
    return risk ? RISK_ORDER[risk] >= RISK_ORDER['external-send'] : false;
  });
  const works = s.tools.filter((t) => !sends.includes(t));
  const files = s.supporting.length === 0 ? '' : [
    '', '---', `補助のファイル（本文で参照しているものは、必要なときに ${SKILL_READ_TOOL} で開く）: ${s.supporting.map((f) => f.path).join('、')}`,
  ].join('\n');
  const work: AgentStep = {
    id: 'work', type: 'agent', label: '作業', tools: works, ...(s.review ? { review: s.review } : {}),
    instruction: sends.length > 0
      ? `${s.body}${files}\n\n---\nこの段では、送る前の作業までを行う。送る中身（宛先・本文など）は、この段の答えに書く。送ることは次の段で行う。`
      : `${s.body}${files}`,
  };
  const steps: AgentDefinition['steps'] = [work];
  // 会社の接続のツールは、送る・書き込むツールかもしれない。承認の後の段にも置く（読むだけなら、作業の段で使える）
  const afterGate = [...sends, ...connections.filter((t) => !reads.includes(t))];
  if (afterGate.length > 0) {
    const byRequester = !s.approver || /依頼|本人/.test(s.approver);
    const roles = /管理者/.test(s.approver) ? ['admin'] : ['admin', 'approver'];
    const gate: ApprovalStep = {
      id: 'approve', type: 'approval', label: '承認',
      ...(byRequester ? { approver: 'requester' as const, approverRole: [] } : { approverRole: roles }),
      present: '送る内容', onReject: 'stop',
    };
    steps.push(gate, {
      id: 'send', type: 'agent', label: '送る', tools: afterGate, ...(sends.length > 0 ? { required: [sends[0]!] } : {}),
      instruction: sends.length > 0
        ? `${s.body}\n\n---\nこの段では、作業の段の答えに書いた中身を、そのとおりに送る。中身を書き換えない。作業の段で送らないと決めたものは送らない。`
        : `${s.body}\n\n---\nこの段では、作業の段で「承認の直後の段でのみ実行できます」と断られた接続のツールがあれば、作業の段の答えのとおりに行う。`
          + '無ければツールを呼ばない。最後に、作業の段の答えをそのまま示して終える。',
    });
  }
  const firstField = Object.keys(s.inputs.properties)[0] ?? 'request';
  return {
    schemaVersion: 1, id: s.name, version: 1, name: s.title, category: 'skill',
    // 画面の一覧には description だけを出し、秘書が取り次ぐ手がかり（スキルの自動の呼び出しと同じ役割）に when_to_use を添える（仕様書 第9.2節）
    description: s.description,
    ...(s.whenToUse ? { routeHint: `${s.description}（${s.whenToUse}）` } : {}),
    locale: 'ja-JP', compartment: null,
    ...(s.route ? {} : { secretaryRoute: false }),
    ...(s.menu ? {} : { menu: false }),
    ...(s.tier ? { tier: s.tier } : {}),
    ...(s.private ? { private: true } : {}),
    ...(s.externalAi ? { externalAi: true } : {}),
    ...(reads.length > 0 ? { connectionReads: reads } : {}),
    skill: { arguments: s.arguments, files: s.supporting },
    inputs: s.inputs, tools: s.tools, steps, constraints: [], limits: s.review ? LIMITS_REVIEW : s.tier === 'advanced' ? LIMITS_ADVANCED : LIMITS,
    help: {
      summary: s.description,
      ...(s.help ? { body: s.help } : {}),
      ...(s.effect ? { effect: s.effect } : {}),
      ...(s.examples.length > 0 ? { examples: s.examples.map((e) => ({ title: e, input: { [firstField]: e } })) } : {}),
    },
  };
}
