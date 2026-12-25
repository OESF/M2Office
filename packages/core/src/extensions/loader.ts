/**
 * @file 拡張機能の読み込みと検証。業務エージェント（L1）とコネクタ（L2）の宣言を読む。
 *
 * 拡張機能は「ファイルの集まり」として検証する。ディレクトリ（公式の配布元）から読んでも、
 * `.m2ext` ファイル（管理者の取り込み）から読んでも、同じ検証を通る。
 * 第三者のコードは読み込まない。読むのは宣言的な定義（JSON）と説明（Markdown・画像）だけである（不変則 I-7）。
 *
 * @see 仕様書 第12.9節 拡張機能の読み込みと導入
 * @see 仕様書 第12.10節 持ち運べる拡張機能
 * @see 開発者マニュアル docs/developer/
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { RISK_LEVELS, RISK_ORDER, crewFileKind, type AgentDefinition, type EvalCase, type RiskLevel } from '@m2office/shared';
import type { ToolRegistry } from '../tools/registry.js';
import { validateDefinition } from '../engine/validate.js';
import type { ExtensionRequires } from './requires.js';
import { buildSkillPackage, ROLE_FILE, SKILL_FILE, SKILL_FOLDER_ENTRY, toRoleFiles, type SkillPackage } from './skill.js';
import {
  checkConnector, connectionPlaceholder, connectorToolName, connectorTools, type ConnectorDeclaration,
} from './connectors.js';
import type { CalcDeclaration } from '../extension-tables/calc.js';
import type { ViewDeclaration } from '../extension-tables/views.js';
import { COMPANY_RULE_FILE, readExtensionRules, type ExtensionRule } from '../company-rules/extension.js';
import { readSettingsDeclaration, SETTINGS_FILE, type SettingItem } from './settings.js';
import { DECLARATION_FILE, readDeclarations, type ScreenDeclaration, type TableDeclaration } from '../extension-tables/declaration.js';
import { readTriggers, type TriggerDeclaration } from './triggers.js';
import type { ReferenceData } from '../extension-tables/formula.js';
import type { RuleDeclaration } from '../extension-tables/rules.js';
import { tableTools } from '../extension-tables/tools.js';

/** 拡張機能のマニフェスト（仕様書 第12.3節）。 */
export interface ExtensionManifest {
  /** 拡張機能の ID。逆ドメイン名の形を推奨する（例: `jp.example.hello-world`）。 */
  id: string;
  name: string;
  /** セマンティックバージョニング（例: `1.0.0`）。 */
  version: string;
  description?: string;
  publisher: { name: string; verified?: boolean };
  /** 対応するエージェント定義スキーマの版の範囲（例: `>=1 <2`）。 */
  platform_schema: string;
  permissions: {
    /** 使ってよいツール。定義はこの中のツールだけを使える。コネクタのツールは `<コネクタの ID>.<名前>`。 */
    tools: string[];
    /** 扱う最大の危険度。定義のツールもコネクタのツールもこれを超えられない。 */
    max_risk_level: RiskLevel;
    /**
     * 同梱していない会社の接続のツール（`<接続の ID>.<ツール>`。仕様書 第12.11.0節）。`tools` にも入る。
     *
     * @remarks 危険度は会社の接続で決まる。その会社に接続が無ければ、そのツールを使う業務は使えない
     */
    connections?: string[];
  };
  /**
   * 公式のスキルの写しなら、元の ID と版（`metadata.m2office-copied-from` の `{ID}@{版}`。仕様書 第50.19.5節、Q-406）。
   *
   * @remarks 公式の版が上がったことを、管理者ページの「拡張機能」に出すのに使う
   */
  copied_from?: { id: string; version: string };
  /**
   * 要るもの（内蔵の業務と会社の接続。仕様書 第54.4.6節）。`SKILL.md` の `metadata.m2office-requires` と、道具から分かるものを合わせて組み立てる。
   *
   * @remarks 会社で満たせなければ、導入とスイッチを断り、入れた後なら業務を使えないものにする
   */
  requires?: ExtensionRequires;
  /**
   * クルーのアイコンの名前（`metadata.m2office-icon`。画面の線のアイコン。仕様書 第54.8.3節）。
   *
   * @remarks `icon.png` があればそちらを先に出す。選べる名前は `CREW_ICONS`（`@m2office/shared`）
   */
  icon_name?: string;
}

/** 拡張機能を構成するファイル。キーはパッケージの中のパス（`/` 区切り）。 */
export type ExtensionFiles = Map<string, Uint8Array>;

/** 読み込んだ拡張機能。 */
export interface ExtensionPackage {
  manifest: ExtensionManifest;
  /** 業務エージェント。ID は `<拡張機能の ID>:<定義の ID>` に置き換え済み。 */
  agents: AgentDefinition[];
  /** コネクタの宣言（仕様書 第12.11節）。 */
  connectors: ConnectorDeclaration[];
  /** 表の宣言（仕様書 第50.4節）。内蔵の拡張は持たない。 */
  tables?: TableDeclaration[];
  /** 画面の宣言（仕様書 第50.5節）。省いた表の画面は M2Office が作る。 */
  screens?: ScreenDeclaration[];
  /** 決まりの宣言（仕様書 第50.6節）。 */
  rules?: RuleDeclaration[];
  /** 入口の宣言（仕様書 第54.5.1節）。いまは時刻の入口だけ。 */
  triggers?: TriggerDeclaration[];
  /** 基準のデータ（仕様書 第50.10節・第50.19.7節）。計算の項目の `lookup` と選択肢の元に使う。 */
  data?: ReferenceData[];
  /** 閉じた箱の計算（仕様書 第50.19.8節）。使う人のブラウザーの囲いの中だけで動かす（不変則 I-7）。 */
  calcs?: CalcDeclaration[];
  /** 箱に入れた HTML の画面（仕様書 第54.6.1節）。使う人のブラウザーの囲いの中だけで描く。 */
  views?: ViewDeclaration[];
  /** 会社ごとの設定の項目（仕様書 第54.7.1節）。値は会社の設定（`extensionSettings`）に持つ。 */
  settings?: SettingItem[];
  /** 会社の決まり（仕様書 第63.19.6節）。会社の決まりの画面の「ほかの決まり」に並ぶ。 */
  companyRules?: ExtensionRule[];
  /** 管理者向けの説明（`README.md`）。 */
  readme: string | null;
  /** アイコン（`icon.png`）。`data:` URL。内蔵の拡張は、画面の置き場の画像のパス（`/extensions/{名前}.png`。256×256 の PNG）。 */
  icon: string | null;
  /** 読み込んだディレクトリ。ファイルから取り込んだものは `null`。 */
  dir: string | null;
}

/** 読み込みの結果。検証を通らなかった拡張機能は `errors` に入る。 */
export interface LoadResult {
  packages: ExtensionPackage[];
  errors: { dir: string; problems: string[] }[];
}

/** 読み込みの条件。 */
export interface LoadOptions {
  /** すでに使われている業務エージェントの ID（公式の業務エージェントと、ほかの拡張機能）。 */
  takenAgents?: Iterable<string>;
  /** すでに使われているコネクタの ID（ほかの拡張機能）。 */
  takenConnectors?: Iterable<string>;
}

/**
 * 書く人がパッケージに入れてよいファイル（仕様書 第12.10.2節）。これ以外は拒否する。
 *
 * @remarks JSON の定義（`manifest.json`・`agents/*.json`）は第 0.131.0 版で廃止し、ここには入れない（第12.12.7節）。
 */
const ALLOWED_FILES = [
  // スキルの形式（第12.12節）。補助のファイルは下の isAllowedExtensionFile で、場所と拡張子によらず持つ（scripts/ と隠しファイルは除く。Q-496）
  /^(ROLE|SKILL)\.md$/,
  /^connectors\/[^/]+\.json$/,
  /^evals\/[^/]+\.json$/,
  // 表と画面の宣言（第50.3節）。JSON の宣言。HTML の画面は views/ に置き、囲いの中だけで描く（下。不変則 I-7）
  /^tables\/[^/]+\.json$/,
  /^screens\/[^/]+\.json$/,
  /^rules\/[^/]+\.json$/,
  // 入口（第54.5節）。いまは時刻の入口だけ
  /^triggers\/[^/]+\.json$/,
  // 会社の決まり（第63.19.6節）。問いと条の文の宣言だけで、プログラムは書けない
  /^company-rules\/[^/]+\.json$/,
  // 基準のデータ（第50.10節）。読むだけのデータで、出どころと権利の宣言（data/{鍵}.json）と対にする
  /^data\/[^/]+\.(csv|json)$/,
  // 閉じた箱の計算（第50.19.8節）。M2Office のサーバーでは動かさず、使う人のブラウザーの外と通信できない囲いの中だけで動かす（不変則 I-7）
  /^calc\/[^/]+\.(json|js)$/,
  // 箱に入れた HTML の画面（第54.6.1節）。M2Office のサーバーでは動かさず、使う人のブラウザーの外と通信できない囲いの中だけで描く
  /^views\/[^/]+\.(json|html)$/,
  // 会社ごとの設定の宣言（第54.7.1節）。値は会社の設定に持ち、ファイルには入れない
  /^settings\.json$/,
  /^help\/[^/]+\.md$/,
  /^README\.md$/,
  /^icon\.png$/,
];

/** アイコンの大きさの上限。 */
const ICON_MAX_BYTES = 256 * 1024;

/** SKILL.md から M2Office が組み立てた中の形にだけ現れるファイル。書く人は入れない。 */
const COMPILED_FILES = [/^manifest\.json$/, /^agents\/[^/]+\.json$/];

/**
 * 書く人がパッケージに入れてよいファイルか。
 *
 * @remarks 宣言の決まった場所のファイルと、それ以外の補助のファイル（`references/`・`assets/` など。スキルと同じく場所と名前を決め打ちしない。
 * 仕様書 第12.12.2節、Q-496）。`scripts/` の下と隠しファイルは入れない（不変則 I-7）
 */
export function isAllowedExtensionFile(path: string): boolean {
  return ALLOWED_FILES.some((re) => re.test(path)) || crewFileKind(path).kind !== 'blocked';
}

/** 組み立てた中の形として持ってよいファイルか（書く人が入れてよいものと、組み立てで作るもの）。 */
function isCompiledFile(path: string): boolean {
  return isAllowedExtensionFile(path) || COMPILED_FILES.some((re) => re.test(path));
}

/**
 * ディレクトリの下の拡張機能をすべて読み込む。
 *
 * @param root 拡張機能を置くディレクトリ（例: リポジトリ直下の `extensions`）
 * @param registry 内蔵のツールの登録簿。定義のツールの存在と危険度を確かめる
 * @param takenIds すでに使われている業務エージェントの ID（公式の業務エージェント）
 */
export function loadExtensions(root: string, registry: ToolRegistry, takenIds: Iterable<string>): LoadResult {
  const result: LoadResult = { packages: [], errors: [] };
  if (!existsSync(root)) return result;
  const takenAgents = new Set(takenIds);
  const takenConnectors = new Set<string>();
  for (const name of readdirSync(root).sort()) {
    const dir = join(root, name);
    // ひな形（第50.19.10節）は入れて使う拡張機能ではないので、ここでは読まない（{@link loadTemplates}）
    if (!statSync(dir).isDirectory() || name.startsWith('.') || name === TEMPLATES_DIR) continue;
    const { pkg, problems } = loadExtension(dir, registry, { takenAgents, takenConnectors });
    if (pkg && problems.length === 0) {
      result.packages.push(pkg);
      for (const a of pkg.agents) takenAgents.add(a.id);
      for (const c of pkg.connectors) takenConnectors.add(c.id);
    } else {
      result.errors.push({ dir, problems });
    }
  }
  return result;
}

/** 公式の配布元の中の、ひな形を置くフォルダの名前（`extensions/templates/`。仕様書 第50.19.10節）。 */
export const TEMPLATES_DIR = 'templates';

/** ひな形の拡張機能の ID の頭（`template.{名前}`）。写すときに `skill.{名前}` に変える。 */
export const TEMPLATE_ID_PREFIX = 'template.';

/**
 * 公式の配布元のひな形をすべて読み込む（仕様書 第50.19.10節、Q-416）。
 *
 * @param root 拡張機能を置くディレクトリ（例: リポジトリ直下の `extensions`）。ひな形はその下の `templates/`
 * @remarks
 * ひな形は会社が頼んだときに AI が写して直す出発点で、そのまま入れて使うものではない。
 * ID が `template.` で始まり、表を持つ（第50.3節）ものだけを使う。表の道具のほかに使う道具は、AI が作るときの一覧の中だけにする（呼ぶ側で確かめる）
 */
export function loadTemplates(root: string, registry: ToolRegistry): LoadResult {
  const result: LoadResult = { packages: [], errors: [] };
  const base = join(root, TEMPLATES_DIR);
  if (!existsSync(base)) return result;
  for (const name of readdirSync(base).sort()) {
    const dir = join(base, name);
    if (!statSync(dir).isDirectory() || name.startsWith('.')) continue;
    const { pkg, problems } = loadExtension(dir, registry, {});
    const more = [
      ...(pkg && !pkg.manifest.id.startsWith(TEMPLATE_ID_PREFIX) ? [`ひな形の ID は ${TEMPLATE_ID_PREFIX}{名前} にしてください（${pkg.manifest.id}）`] : []),
      // 表か入口（メールの窓口など。第54.5節）のどちらかが要る
      ...(pkg && (pkg.tables?.length ?? 0) === 0 && (pkg.triggers?.length ?? 0) === 0 ? ['ひな形には表（tables/）か入口（triggers/）が要ります'] : []),
    ];
    if (pkg && problems.length === 0 && more.length === 0) result.packages.push(pkg);
    else result.errors.push({ dir, problems: [...problems, ...more] });
  }
  return result;
}

/**
 * ディレクトリの中のファイルを読み集める。`.` で始まるものは飛ばす。
 *
 * 種類は一覧を取るときに受け取り、読む前に調べ直さない（調べてから読むまでの間に差し替えられないように）。
 * シンボリックリンクは、フォルダの外を指しうるので読まない。
 */
export function readExtensionDir(dir: string): ExtensionFiles {
  let files: ExtensionFiles = new Map();
  const walk = (d: string) => {
    const entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) files.set(relative(dir, full).split(sep).join('/'), readFileSync(full));
    }
  };
  walk(dir);
  // SKILL.md のものも ROLE.md として読む（第12.1.2節）
  files = toRoleFiles(files);
  return files;
}

/**
 * 1 つの拡張機能をディレクトリから読み込み、検証する。
 *
 * @returns 読み込んだ拡張機能と、検証で見つかった問題。問題があれば使ってはならない
 */
export function loadExtension(
  dir: string,
  registry: ToolRegistry,
  options: LoadOptions | Set<string> = {},
): { pkg: ExtensionPackage | null; problems: string[]; notices?: string[] } {
  if (!existsSync(join(dir, ROLE_FILE)) && !existsSync(join(dir, SKILL_FILE))) {
    return { pkg: null, problems: [existsSync(join(dir, 'manifest.json')) ? JSON_FORMAT_RETIRED : NO_ROLE] };
  }
  const opts = options instanceof Set ? { takenAgents: options } : options;
  const files = readExtensionDir(dir);
  // スキルの name を省いたときは、フォルダの名前を使う（スキルと同じ。仕様書 第12.12.2節）
  if (files.has(ROLE_FILE)) files.set(SKILL_FOLDER_ENTRY, new TextEncoder().encode(basename(dir)));
  const res = loadExtensionFiles(files, registry, opts);
  return { pkg: res.pkg ? { ...res.pkg, dir } : null, problems: res.problems, ...(res.notices ? { notices: res.notices } : {}) };
}

/**
 * ファイルの集まりから拡張機能を読み込み、検証する（仕様書 第12.9.2節、第12.10.2節）。
 *
 * @remarks ディレクトリからも `.m2ext` からも、この関数で同じ検証を行う。
 */
export function loadExtensionFiles(
  given: ExtensionFiles,
  registry: ToolRegistry,
  options: LoadOptions = {},
): { pkg: ExtensionPackage | null; problems: string[]; notices?: string[]; keep?: ExtensionFiles } {
  // クルーのロールは ROLE.md。一般のスキル（SKILL.md）も受け付け、ロールとして読む（第12.1.2節）
  if (given.has(ROLE_FILE) && given.has(SKILL_FILE)) return { pkg: null, problems: ['ROLE.md と SKILL.md の両方があります。どちらか 1 つにしてください'] };
  const source = toRoleFiles(given);
  // 拡張機能は SKILL.md で書く。JSON の定義（manifest.json＋agents/*.json）は第 0.131.0 版で廃止した（第12.12.7節）
  const jsonDefinition = [...source.keys()].filter((k) => k === 'manifest.json' || /^agents\/[^/]+\.json$/.test(k));
  if (!source.has(ROLE_FILE)) {
    return { pkg: null, problems: [jsonDefinition.length > 0 ? JSON_FORMAT_RETIRED : NO_ROLE] };
  }
  if (jsonDefinition.length > 0) {
    return { pkg: null, problems: [`${jsonDefinition.join('・')} は入れられません。ROLE.md から M2Office が組み立てます（第12.12.7節）`] };
  }
  // SKILL.md を拡張機能の中の形に組み立ててから、同じ検証を通す（第12.12節）
  const skill: SkillPackage = buildSkillPackage(source, registry);
  if (skill.problems.length > 0) return { pkg: null, problems: skill.problems, notices: skill.notices };
  const res = loadPackageFiles(skill.files, registry, options);
  return { ...res, notices: skill.notices, keep: skill.keep };
}

/** JSON の定義の拡張機能を断るときの言葉。 */
export const JSON_FORMAT_RETIRED = 'JSON の定義（manifest.json と agents/*.json）は廃止しました（第 0.131.0 版）。ROLE.md（または SKILL.md）で書いてください（開発者マニュアル 第3章・第4章）';

/** ロールのファイルが無いときの言葉。 */
const NO_ROLE = 'ROLE.md（または SKILL.md）がありません';

/**
 * 組み立てた後の形（manifest.json＋agents/*.json）を検証する（仕様書 第12.9.2節）。
 *
 * @remarks
 * **利用者の拡張機能の取り込みには使わない**（JSON の定義は廃止した。{@link loadExtensionFiles} を使う）。
 * SKILL.md から組み立てた定義の検証の規則（ツールの許可・危険度・承認ゲートなど）を、単体テストで直接確かめるために書き出す
 */
export function loadCompiledExtension(
  files: ExtensionFiles, registry: ToolRegistry, options: LoadOptions = {},
): { pkg: ExtensionPackage | null; problems: string[] } {
  return loadPackageFiles(files, registry, options);
}

/** 拡張機能のファイル（manifest.json の形）を読み込み、検証する。 */
function loadPackageFiles(
  files: ExtensionFiles,
  registry: ToolRegistry,
  options: LoadOptions,
): { pkg: ExtensionPackage | null; problems: string[] } {
  const problems: string[] = [];
  const text = (path: string) => new TextDecoder().decode(files.get(path));
  const json = <T>(path: string): T | null => {
    try {
      return JSON.parse(text(path)) as T;
    } catch (err) {
      problems.push(`${path}: JSON として読めません: ${(err as Error).message}`);
      return null;
    }
  };
  const under = (folder: string, ext: string) =>
    [...files.keys()].filter((k) => k.startsWith(`${folder}/`) && k.endsWith(ext)).sort();

  const disallowed = [...files.keys()].filter((k) => !isCompiledFile(k));
  if (disallowed.length > 0) {
    problems.push(`入れてはならないファイルがあります（プログラムなどは入れられません）: ${disallowed.join(', ')}`);
  }
  if (!files.has('manifest.json')) return { pkg: null, problems: [...problems, 'manifest.json がありません'] };
  const manifest = json<ExtensionManifest>('manifest.json');
  if (!manifest) return { pkg: null, problems };
  problems.push(...checkManifest(manifest));
  if (problems.length > 0) return { pkg: null, problems };

  // コネクタ。ID は内蔵のツールの名前の頭の部分や、ほかの拡張機能のコネクタと重なってはならない
  const reserved = new Set([...registry.names().map((n) => n.split('.')[0]!), ...(options.takenConnectors ?? [])]);
  const connectors: ConnectorDeclaration[] = [];
  for (const f of under('connectors', '.json')) {
    const c = json<ConnectorDeclaration>(f);
    if (!c) continue;
    const p = checkConnector(c, reserved);
    problems.push(...p.map((x) => `${f}: ${x}`));
    if (p.length > 0) continue;
    reserved.add(c.id);
    connectors.push(c);
    for (const t of c.tools) {
      const name = connectorToolName(c.id, t.name);
      if (RISK_ORDER[t.risk] > RISK_ORDER[manifest.permissions.max_risk_level]) {
        problems.push(`${f}: ${name} の危険度（${t.risk}）が max_risk_level（${manifest.permissions.max_risk_level}）を超えています`);
      }
    }
  }
  // 表・画面・決まりの宣言（第50.4節〜第50.6節）
  const declarations = readDeclarations(
    new Map([...files.keys()].filter((k) => DECLARATION_FILE.test(k)).map((k) => [k, text(k)])), manifest.id);
  problems.push(...declarations.problems);
  // この拡張機能の中で使えるツール = 内蔵のツール + この拡張機能のコネクタのツール + 会社の接続のツール（仮）+ 表の道具
  const local = registry.extend([
    ...connectors.flatMap((c) => connectorTools(c)),
    ...(manifest.permissions.connections ?? []).map((n) => connectionPlaceholder(n)),
    ...tableTools(manifest.id, manifest.name, declarations.tables, declarations.rules, declarations.data, declarations.screens),
  ]);
  const unknown = manifest.permissions.tools.filter((t) => !local.get(t));
  if (unknown.length > 0) {
    problems.push(`manifest.json: permissions.tools に、内蔵のツールにもこのクルーの接続の宣言にも無いツールがあります: ${unknown.join(', ')}`);
  }

  // 評価のケース（見本の応答を含む）を、業務エージェントごとに集める
  const evals = new Map<string, EvalCase[]>();
  for (const f of under('evals', '.json')) {
    const e = json<{ agent?: string; cases?: EvalCase[] }>(f);
    if (!e) continue;
    if (!e.agent || !Array.isArray(e.cases)) { problems.push(`${f}: agent と cases が必要です`); continue; }
    evals.set(e.agent, [...(evals.get(e.agent) ?? []), ...e.cases]);
  }

  const agents: AgentDefinition[] = [];
  const localIds = new Set<string>();
  const takenAgents = new Set(options.takenAgents ?? []);
  const agentFiles = under('agents', '.json');
  if (agentFiles.length === 0 && connectors.length === 0 && declarations.tables.length === 0) {
    problems.push('業務エージェント（agents/*.json）・接続の宣言（connectors/*.json）・表（tables/*.json）のどれかが 1 つ以上必要です');
  }
  for (const f of agentFiles) {
    const raw = json<AgentDefinition>(f);
    if (!raw) continue;
    const localId = raw.id;
    if (typeof localId !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(localId)) {
      problems.push(`${f}: id は英小文字・数字・ハイフンで書いてください（例: hello）`);
      continue;
    }
    localIds.add(localId);
    const def: AgentDefinition = {
      ...raw,
      id: `${manifest.id}:${localId}`,
      evals: [...(raw.evals ?? []), ...(evals.get(localId) ?? [])],
    };
    problems.push(...checkAgent(def, manifest, local, takenAgents).map((p) => `${f}: ${p}`));
    agents.push(def);
  }
  for (const agentId of evals.keys()) {
    if (!localIds.has(agentId)) problems.push(`evals: 業務エージェント ${agentId} の定義がありません`);
  }
  // 決まりが始める業務は、同じ拡張機能の業務だけ（第50.6.2節）
  for (const r of declarations.rules) {
    for (const a of r.do) {
      if (a.type === 'start' && !localIds.has(a.agent)) problems.push(`rules/${r.key}.json: 始める業務（${a.agent}）がこのクルーにありません`);
    }
  }
  // 入口（第54.5.1節）。始めるのは同じ拡張機能の業務だけ
  const triggerFiles = new Map([...files.keys()].filter((k) => /^triggers\/[^/]+\.json$/.test(k)).map((k) => [k, text(k)]));
  const triggers = readTriggers(triggerFiles, manifest.id, [...localIds]);
  problems.push(...triggers.problems);
  // 会社ごとの設定（第54.7.1節）
  const settingsDecl = readSettingsDeclaration(files.has(SETTINGS_FILE) ? text(SETTINGS_FILE) : undefined);
  problems.push(...settingsDecl.problems);
  // 会社の決まり（第63.19.6節）
  const companyRules = readExtensionRules(new Map([...files.keys()].filter((k) => COMPANY_RULE_FILE.test(k)).map((k) => [k, text(k)])), manifest.id,
    { crew: manifest.name, author: manifest.publisher.name, version: manifest.version });
  problems.push(...companyRules.problems);

  let icon: string | null = null;
  const png = files.get('icon.png');
  if (png) {
    const isPng = png.length > 8 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
    if (!isPng) problems.push('icon.png が PNG の画像ではありません');
    else if (png.length > ICON_MAX_BYTES) problems.push('icon.png は 256 KB までです');
    else icon = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
  }
  const readme = files.has('README.md') ? text('README.md') : null;
  return {
    pkg: {
      manifest, agents, connectors, readme, icon, dir: null,
      ...(declarations.tables.length > 0 ? {
        tables: declarations.tables, screens: declarations.screens,
        ...(declarations.rules.length > 0 ? { rules: declarations.rules } : {}),
        ...(declarations.views.length > 0 ? { views: declarations.views } : {}),
      } : {}),
      // 入口は表を持たない業務にも書ける（毎朝の段取りなど）
      ...(triggers.triggers.length > 0 ? { triggers: triggers.triggers } : {}),
      ...(companyRules.rules.length > 0 ? { companyRules: companyRules.rules } : {}),
      ...(settingsDecl.items.length > 0 ? { settings: settingsDecl.items } : {}),
      ...(declarations.tables.length > 0 || declarations.calcs.length > 0 ? {
        ...(declarations.data.length > 0 ? { data: declarations.data } : {}),
        ...(declarations.calcs.length > 0 ? { calcs: declarations.calcs } : {}),
      } : {}),
    },
    problems,
  };
}

/** マニフェストの必須項目を確かめる（仕様書 第12.9.2節 検証 1）。 */
function checkManifest(m: ExtensionManifest): string[] {
  const p: string[] = [];
  if (!m.id || !/^[a-z0-9]+(\.[a-z0-9-]+)+$/.test(m.id)) p.push('id は逆ドメイン名の形で書いてください（例: jp.example.hello-world）');
  if (!m.name) p.push('name がありません');
  if (!m.version || !/^\d+\.\d+\.\d+$/.test(m.version)) p.push('version はセマンティックバージョニング（例: 1.0.0）で書いてください');
  if (!m.publisher?.name) p.push('publisher.name がありません');
  if (!m.platform_schema) p.push('platform_schema がありません（例: ">=1 <2"）');
  else if (!/>=\s*1\b/.test(m.platform_schema)) p.push(`platform_schema が対応していない版を指しています: ${m.platform_schema}`);
  if (!Array.isArray(m.permissions?.tools)) p.push('permissions.tools がありません');
  if (!RISK_LEVELS.includes(m.permissions?.max_risk_level)) {
    p.push(`permissions.max_risk_level は ${RISK_LEVELS.join('・')} のいずれかです`);
  }
  const names = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string'));
  if (m.requires !== undefined && (typeof m.requires !== 'object' || !names(m.requires?.businesses) || !names(m.requires?.connections))) {
    p.push('requires の businesses と connections は、名前の並びで書いてください');
  }
  return p;
}

/** 業務エージェントの定義を確かめる（仕様書 第12.9.2節 検証 2〜6）。 */
function checkAgent(
  def: AgentDefinition, m: ExtensionManifest, registry: ToolRegistry, taken: Set<string>,
): string[] {
  const p: string[] = [];
  try {
    validateDefinition(def, registry);
  } catch (err) {
    p.push((err as Error).message);
  }
  const undeclared = def.tools.filter((t) => !m.permissions.tools.includes(t));
  if (undeclared.length > 0) p.push(`マニフェストの permissions.tools に無いツールを使っています: ${undeclared.join(', ')}`);
  const tooRisky = registry.allowed(def.tools)
    .filter((t) => RISK_ORDER[t.risk] > RISK_ORDER[m.permissions.max_risk_level]);
  if (tooRisky.length > 0) {
    p.push(`max_risk_level（${m.permissions.max_risk_level}）を超えるツールを使っています: ${tooRisky.map((t) => `${t.name}（${t.risk}）`).join(', ')}`);
  }
  if (!def.help?.summary) p.push('help.summary がありません。クルーの業務エージェントには必須です');
  if (taken.has(def.id)) p.push(`ID ${def.id} はすでに使われています`);
  return p;
}
