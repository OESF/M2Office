/**
 * @file 宣言で作る拡張機能の表・画面・決まり・基準のデータ・閉じた箱の計算の宣言（`tables/*.json`・`screens/*.json`・`rules/*.json`・`data/*`・`calc/*`）の形と確かめ（仕様書 第50.4節〜第50.6節・第50.10節・第50.19.7節〜第50.19.9節、ADR-0154）。
 *
 * 拡張機能は表と画面を JSON で宣言し、サーバーで動くコードは持ち込まない（不変則 I-7）。HTML の画面（views/）は、使う人のブラウザーの外と通信できない囲いの中だけで描く（第54.6.1節）。
 * M2Office がこの宣言を読み、記録の置き場・秘書と業務の道具・画面を組み立てる。
 * ここでは宣言を読んで確かめ、記録の値を宣言に合わせて確かめる（どれもデータを触らない純粋な関数）。
 * 決まりの中身は rules.ts、スマホのページの中身は mobile.ts、計算の項目の式は formula.ts、基準のデータは refdata.ts、閉じた箱の計算は calc.ts、
 * 場所の項目の値は location.ts が確かめる。地図（`map`）と帳票（`print`）は、M2Office の部品に使う項目と題名を選ぶだけ（第50.19.9節）。
 */

import { CREW_DECLARATION_FILE } from '@m2office/shared';
import { CALC_FILE, checkFieldCalcs, readCalcs, type CalcDeclaration, type FieldCalc } from './calc.js';
import { VIEW_FILE, readViews, type ViewDeclaration } from './views.js';
import { checkLocationValue } from './location.js';
import { checkFormulas, FORMULA_RESULTS, type FormulaExample, type FormulaResult, type ReferenceData } from './formula.js';
import { normalizeMobile, type MobileScreen } from './mobile.js';
import { REFERENCE_DATA_FILE, readReferenceData } from './refdata.js';
import { readRules, type RuleDeclaration } from './rules.js';

/** 項目の種類（第50.4.1節）。 */
export const FIELD_TYPES = ['text', 'longtext', 'number', 'date', 'datetime', 'choice', 'bool', 'person', 'file', 'barcode', 'ref', 'formula', 'location'] as const;
export type FieldType = typeof FIELD_TYPES[number];

/** 項目の種類の、画面と道具の説明で使う言い方。 */
export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: '文字', longtext: '長い文字', number: '数', date: '日付', datetime: '日時', choice: '選択肢',
  bool: 'はい・いいえ', person: '人', file: 'ファイル・画像', barcode: 'バーコード', ref: '参照', formula: '計算', location: '場所',
};

/** 表の見える範囲（第50.4.2節）。shared: 会社で共有・mine: 自分だけ・people: 作った人と人の項目の人。 */
export const TABLE_SCOPES = ['shared', 'mine', 'people'] as const;
export type TableScope = typeof TABLE_SCOPES[number];

/** 1 つの項目の宣言。 */
export interface FieldDeclaration {
  /** データの中の鍵（英小文字・数字・下線）。M2Office が作るときに付ける。名前を変えても変わらない。 */
  key: string;
  /** 項目の名前（日本語）。 */
  name: string;
  type: FieldType;
  required?: boolean;
  /** 同じ値を 2 つ持たない。 */
  unique?: boolean;
  /** 既定値。足すときに値が無ければ使う。日付は `today` も書ける。 */
  default?: unknown;
  /** 一覧の検索の対象にする。 */
  search?: boolean;
  /** 選択肢（`choice` だけ）。 */
  choices?: string[];
  /** 複数を選べる（`choice` だけ）。 */
  multiple?: boolean;
  /** 小数の桁（`number` だけ。0〜6）。 */
  decimals?: number;
  /** 単位（`number` だけ。例: 台）。 */
  unit?: string;
  /** 参照する表の鍵（`ref` だけ。同じ拡張機能の表）。 */
  table?: string;
  /** 前の版での名前（名前を変えたとき）か、前の版での鍵（鍵を変えたとき。第50.9節）。鍵が同じなら値はそのまま、鍵を変えたなら新しい鍵に写す。 */
  renamed_from?: string;
  /** 選択肢の元にする基準のデータの列（`choice` だけ。第50.19.7節）。読み込むときに `choices` を作る。 */
  choices_from?: { data: string; column: string };
  /** 式（`formula` だけ。第50.19.7節）。M2Office が読んで計算する。 */
  formula?: string;
  /** 計算の答えの形（`formula` だけ。省けば数）。 */
  result?: FormulaResult;
  /** 計算の見本（`formula` だけ）。読み込むたびに通し、合わなければ入れない。 */
  examples?: FormulaExample[];
  /** 閉じた箱の計算の結び付け（入力の画面の「計算して入れる」。第50.19.8節）。数・文字の項目だけ。 */
  calc?: FieldCalc;
}

/** 1 つの表の宣言（`tables/{鍵}.json`）。 */
export interface TableDeclaration {
  /** 表の鍵。ファイルの名前から取る。 */
  key: string;
  name: string;
  scope: TableScope;
  fields: FieldDeclaration[];
  /** 記録の見出しに使う項目の鍵。省けば最初の文字の項目。 */
  title?: string;
}

/** 一覧の画面の宣言。 */
export interface ListScreen {
  columns?: string[];
  sort?: { field: string; dir?: 'asc' | 'desc' };
  filters?: string[];
  sums?: string[];
}

/** 予定表（第50.19.7節）。日付・日時の項目の日に記録を並べる。 */
export interface CalendarView {
  date: string;
  /** 終わりの日の項目。あればその日まで並べる。 */
  end?: string;
}

/** かんばん（第50.19.7節）。1 つを選ぶ選択肢の項目の列に並べる。 */
export interface BoardView {
  field: string;
}

/** グラフ（第50.19.7節）。項目ごとの件数か、数の項目の合計。 */
export interface ChartView {
  group: string;
  /** 日付・日時でまとめるときの単位。省けば月。 */
  by?: 'day' | 'month';
  /** 合計する数の項目。省けば件数。 */
  sum?: string;
  /** 省けば、日付は線・ほかは棒。 */
  kind?: 'bar' | 'line';
}

/** 地図（第50.19.9節）。場所の項目の位置に記録を並べる。 */
export interface MapView {
  field: string;
}

/** 帳票（第50.19.9節）。体裁は M2Office が決め、題名と項目だけを選ぶ。 */
export interface PrintDeclaration {
  /** 題名。省けば表の名前。 */
  title?: string;
  /** 記録の票に出す項目。省けば全部。 */
  fields?: string[];
  /** ラベルに出す項目（2 まで）。省けば見出しの項目。ラベルはバーコードの項目のある表だけ。 */
  labels?: { fields?: string[] };
}

/** 1 つの画面の宣言（`screens/{鍵}.json`）。省けば表から M2Office が作る（第50.5節）。 */
export interface ScreenDeclaration {
  key: string;
  /** どの表の画面か。 */
  table: string;
  list?: ListScreen;
  /** 詳細と入力に並べる項目の順。省けば宣言の順。 */
  fields?: string[];
  /** スマホのページ（第50.5.1節）。省いても、バーコードの項目があれば M2Office が作る。 */
  mobile?: MobileScreen;
  /** 予定表。`false` で出さない。省けば M2Office が決める。 */
  calendar?: CalendarView | false;
  /** かんばん。`false` で出さない。省けば M2Office が決める。 */
  board?: BoardView | false;
  /** グラフ。`false` で出さない。省けば M2Office が決める。 */
  chart?: ChartView | false;
  /** 地図。`false` で出さない。省けば場所の項目があれば出す（第50.19.9節）。 */
  map?: MapView | false;
  /** 帳票（PDF・ラベル）。`false` で出さない。省けば M2Office が決める（第50.19.9節）。 */
  print?: PrintDeclaration | false;
}

/** 表の数・項目の数などの上限。 */
export const DECLARATION_LIMITS = { tables: 20, fields: 60, choices: 50, dataChoices: 1000, boardChoices: 12, nameChars: 40, text: 200, longtext: 5000, labelFields: 2 };

/** 記録の数の上限（Q-395 は案 A）。 */
export const RECORD_LIMITS = { perTable: 50_000, perTenant: 500_000 };

const KEY = /^[a-z][a-z0-9_]{0,31}$/;
const TABLE_KEY = /^[a-z][a-z0-9_]{0,23}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 絞り込みに使える種類。 */
const FILTERABLE: readonly FieldType[] = ['choice', 'person', 'date', 'datetime', 'bool', 'ref'];

/** 道具の名前の頭（第50.7節）。 */
export const TABLE_TOOL_PREFIX = 'x';

/** 表の道具の操作。 */
export const TABLE_TOOL_OPS = ['search', 'create', 'update', 'delete', 'print'] as const;
export type TableToolOp = typeof TABLE_TOOL_OPS[number];

/** 表の道具の名前（`x.{拡張機能}.{表}.{操作}`）。 */
export function tableToolName(extensionId: string, table: string, op: TableToolOp): string {
  return `${TABLE_TOOL_PREFIX}.${extensionId}.${table}.${op}`;
}

/**
 * 表の道具の名前から、拡張機能・表・操作を読む。
 *
 * @returns 表の道具の名前でなければ `null`
 */
export function parseTableToolName(name: string): { extensionId: string; table: string; op: TableToolOp } | null {
  if (!name.startsWith(`${TABLE_TOOL_PREFIX}.`)) return null;
  const parts = name.split('.');
  if (parts.length < 4) return null;
  const op = parts[parts.length - 1] as TableToolOp;
  if (!TABLE_TOOL_OPS.includes(op)) return null;
  return { extensionId: parts.slice(1, -2).join('.'), table: parts[parts.length - 2]!, op };
}

/** 推論に渡す道具の名前の長さの上限（`.` を `__` に置き換えたあと。llm/tools.ts）。 */
const LLM_TOOL_NAME_MAX = 64;

/** 宣言のファイルのパス（表・画面・決まり・入口・基準のデータ・計算・箱に入れた画面）。編集の画面と同じ見分け方を使う（第54.8.2節）。 */
export const DECLARATION_FILE = CREW_DECLARATION_FILE;

/** 計算の項目を除いた表（決まり・スマホのページは計算の項目を使えない。第50.19.7節）。 */
export function withoutFormulas(t: TableDeclaration): TableDeclaration {
  return t.fields.some((f) => f.type === 'formula') ? { ...t, fields: t.fields.filter((f) => f.type !== 'formula') } : t;
}

/**
 * 表・画面・決まりの宣言のファイルを読み、確かめる。
 *
 * @param files パス → 中身（文字）。`tables/`・`screens/`・`rules/` の下だけを見る
 * @param extensionId 道具の名前の長さを確かめるのに使う
 * @returns 読めた表・画面・決まり・基準のデータ・閉じた箱の計算・箱に入れた画面、見つかった問題。問題があれば使ってはならない
 * @remarks 決まりが始める業務が拡張機能の中にあるかは、業務を読んだあとに読み込みの側で確かめる
 */
export function readDeclarations(files: Map<string, string>, extensionId: string): {
  tables: TableDeclaration[]; screens: ScreenDeclaration[]; rules: RuleDeclaration[]; data: ReferenceData[]; calcs: CalcDeclaration[]; views: ViewDeclaration[]; problems: string[];
} {
  const problems: string[] = [];
  const refData = readReferenceData(new Map([...files].filter(([k]) => REFERENCE_DATA_FILE.test(k))));
  problems.push(...refData.problems);
  const calcs = readCalcs(new Map([...files].filter(([k]) => CALC_FILE.test(k))), refData.data);
  problems.push(...calcs.problems);
  const tables: TableDeclaration[] = [];
  const screens: ScreenDeclaration[] = [];
  const parse = (path: string): Record<string, unknown> | null => {
    try {
      const v = JSON.parse(files.get(path) ?? '') as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
      problems.push(`${path}: JSON のオブジェクトで書いてください`);
    } catch (err) {
      problems.push(`${path}: JSON として読めません: ${(err as Error).message}`);
    }
    return null;
  };
  const tablePaths = [...files.keys()].filter((p) => /^tables\/[^/]+\.json$/.test(p)).sort();
  const screenPaths = [...files.keys()].filter((p) => /^screens\/[^/]+\.json$/.test(p)).sort();
  if (tablePaths.length > DECLARATION_LIMITS.tables) problems.push(`表は ${DECLARATION_LIMITS.tables} までです（${tablePaths.length} あります）`);
  for (const path of tablePaths) {
    const key = path.slice('tables/'.length, -'.json'.length);
    const raw = parse(path);
    if (!raw) continue;
    if (!TABLE_KEY.test(key)) { problems.push(`${path}: ファイルの名前（表の鍵）は英小文字・数字・下線で書いてください（24 字まで。例: loans）`); continue; }
    // 画面の道 /x/{拡張機能}/calc/{計算} に使うので、表の鍵にはできない（第50.19.8節）
    if (key === 'calc') { problems.push(`${path}: calc は計算の画面の道に使うので、表の鍵にできません（別の名前にしてください）`); continue; }
    const t: TableDeclaration = {
      key, name: str(raw['name']), scope: raw['scope'] as TableScope,
      fields: Array.isArray(raw['fields']) ? (raw['fields'] as FieldDeclaration[]) : [],
      ...(typeof raw['title'] === 'string' ? { title: raw['title'] } : {}),
    };
    if (!TABLE_SCOPES.includes(t.scope)) t.scope = raw['scope'] === undefined ? 'shared' : t.scope;
    problems.push(...resolveDataChoices(t, refData.data).map((p) => `${path}: ${p}`));
    problems.push(...checkTable(t, extensionId).map((p) => `${path}: ${p}`));
    if (t.fields.every((f) => f && typeof f === 'object')) {
      problems.push(...checkFormulas(t.fields, refData.data).map((p) => `${path}: ${p}`));
      problems.push(...checkFieldCalcs(t.fields, calcs.calcs).map((p) => `${path}: ${p}`));
    }
    tables.push(t);
  }
  // 参照は同じ拡張機能の表だけ（第50.7節）
  const keys = new Set(tables.map((t) => t.key));
  for (const t of tables) {
    for (const f of t.fields) {
      if (f.type === 'ref' && (!f.table || !keys.has(f.table))) problems.push(`tables/${t.key}.json: 項目「${f.name}」が参照する表（${f.table ?? '書かれていません'}）がこのクルーにありません`);
    }
  }
  for (const path of screenPaths) {
    const key = path.slice('screens/'.length, -'.json'.length);
    const raw = parse(path);
    if (!raw) continue;
    const s: ScreenDeclaration = {
      key, table: str(raw['table']),
      ...(raw['list'] && typeof raw['list'] === 'object' ? { list: raw['list'] as ListScreen } : {}),
      ...(Array.isArray(raw['fields']) ? { fields: (raw['fields'] as unknown[]).map(String) } : {}),
      ...(raw['calendar'] !== undefined ? { calendar: raw['calendar'] as CalendarView | false } : {}),
      ...(raw['board'] !== undefined ? { board: raw['board'] as BoardView | false } : {}),
      ...(raw['chart'] !== undefined ? { chart: raw['chart'] as ChartView | false } : {}),
      ...(raw['map'] !== undefined ? { map: raw['map'] as MapView | false } : {}),
      ...(raw['print'] !== undefined ? { print: raw['print'] as PrintDeclaration | false } : {}),
    };
    problems.push(...checkScreen(s, tables).map((p) => `${path}: ${p}`));
    const t = tables.find((x) => x.key === s.table);
    if (raw['mobile'] !== undefined && t) {
      const m = normalizeMobile(raw['mobile'], withoutFormulas(t), tables.map(withoutFormulas));
      problems.push(...m.problems.map((p) => `${path}: ${p}`));
      if (m.mobile) s.mobile = m.mobile;
    }
    screens.push(s);
  }
  const rules = readRules(files, tables.map(withoutFormulas));
  problems.push(...rules.problems);
  // 箱に入れた画面（第54.6.1節）。読む表と操作の表は、宣言した表だけ
  const views = readViews(new Map([...files].filter(([k]) => VIEW_FILE.test(k))), tables);
  problems.push(...views.problems);
  return { tables, screens, rules: rules.rules, data: refData.data, calcs: calcs.calcs, views: views.views, problems };
}

/** 選択肢の元（`choices_from`）から選択肢を作る（第50.19.7節）。 */
function resolveDataChoices(t: TableDeclaration, data: ReferenceData[]): string[] {
  const p: string[] = [];
  for (const f of t.fields) {
    if (!f || typeof f !== 'object' || f.choices_from === undefined) continue;
    const at = `項目「${f.name}」`;
    const from = f.choices_from;
    if (f.type !== 'choice') { p.push(`${at}: choices_from は選択肢（choice）の項目だけに書けます`); continue; }
    const d = from && typeof from === 'object' ? data.find((x) => x.key === from.data) : undefined;
    if (!d) { p.push(`${at}: choices_from の基準のデータ（${String((from as { data?: unknown })?.data ?? '書かれていません')}）がありません`); continue; }
    const i = d.columns.indexOf(from.column);
    if (i < 0) { p.push(`${at}: 基準のデータ「${d.name}」に列「${from.column}」がありません`); continue; }
    const values = [...new Set(d.rows.map((r) => r[i] ?? '').filter(Boolean))];
    if (values.length === 0 || values.length > DECLARATION_LIMITS.dataChoices) { p.push(`${at}: 基準のデータから作る選択肢は 1〜${DECLARATION_LIMITS.dataChoices} 個です（${values.length} 個あります）`); continue; }
    f.choices = values;
  }
  return p;
}

/** 1 つの表の宣言を確かめる。 */
export function checkTable(t: TableDeclaration, extensionId: string): string[] {
  const p: string[] = [];
  if (!t.name || t.name.length > DECLARATION_LIMITS.nameChars) p.push(`name（表の名前）を ${DECLARATION_LIMITS.nameChars} 字までで書いてください`);
  if (!TABLE_SCOPES.includes(t.scope)) p.push(`scope は ${TABLE_SCOPES.join('・')} のいずれかです`);
  if (t.fields.length === 0) p.push('fields（項目）が 1 つ以上必要です');
  if (t.fields.length > DECLARATION_LIMITS.fields) p.push(`項目は ${DECLARATION_LIMITS.fields} までです`);
  const longest = Math.max(...TABLE_TOOL_OPS.map((op) => tableToolName(extensionId, t.key, op).replace(/\./g, '__').length));
  if (longest > LLM_TOOL_NAME_MAX) p.push(`クルーの ID と表の鍵が長すぎます（道具の名前が ${LLM_TOOL_NAME_MAX} 字を超えます）`);
  const keys = new Set<string>();
  const names = new Set<string>();
  for (const [i, f] of t.fields.entries()) {
    const at = `項目 ${i + 1}（${typeof f?.name === 'string' && f.name ? f.name : '名前なし'}）`;
    if (!f || typeof f !== 'object') { p.push(`${at}: オブジェクトで書いてください`); continue; }
    if (typeof f.key !== 'string' || !KEY.test(f.key)) p.push(`${at}: key は英小文字・数字・下線で書いてください（32 字まで）`);
    else if (keys.has(f.key)) p.push(`${at}: key（${f.key}）が重なっています`);
    else keys.add(f.key);
    if (typeof f.name !== 'string' || !f.name.trim() || f.name.length > DECLARATION_LIMITS.nameChars) p.push(`${at}: name を ${DECLARATION_LIMITS.nameChars} 字までで書いてください`);
    else if (names.has(f.name)) p.push(`${at}: 名前が重なっています`);
    else names.add(f.name);
    if (!FIELD_TYPES.includes(f.type)) { p.push(`${at}: type は ${FIELD_TYPES.join('・')} のいずれかです`); continue; }
    if (f.type === 'choice') {
      const c = Array.isArray(f.choices) ? f.choices : [];
      const max = f.choices_from ? DECLARATION_LIMITS.dataChoices : DECLARATION_LIMITS.choices;
      if (c.length === 0 || c.length > max) p.push(`${at}: choices（選択肢）を 1〜${max} 個書いてください`);
      else if (new Set(c).size !== c.length || c.some((x) => typeof x !== 'string' || !x.trim())) p.push(`${at}: 選択肢が空か重なっています`);
    } else if (f.choices !== undefined || f.multiple !== undefined) {
      p.push(`${at}: choices と multiple は選択肢（choice）の項目だけに書けます`);
    }
    if (f.type === 'formula') {
      if (typeof f.formula !== 'string' || !f.formula.trim()) p.push(`${at}: formula（式）を書いてください`);
      if (f.result !== undefined && !FORMULA_RESULTS.includes(f.result)) p.push(`${at}: result は ${FORMULA_RESULTS.join('・')} のいずれかです`);
      if (f.required || f.unique || f.search || (f.default !== undefined && f.default !== null)) p.push(`${at}: 計算の項目には required・unique・search・default は書けません（入れる値ではないため）`);
      if (t.title === f.key) p.push(`${at}: 計算の項目は記録の見出し（title）にできません`);
      if (f.calc !== undefined) p.push(`${at}: 計算の項目には calc（閉じた箱の計算）を書けません`);
    } else if (f.formula !== undefined || f.result !== undefined || f.examples !== undefined) {
      p.push(`${at}: formula・result・examples は計算（formula）の項目だけに書けます`);
    }
    const numeric = f.type === 'number' || (f.type === 'formula' && (f.result ?? 'number') === 'number');
    if (f.decimals !== undefined && (!numeric || !Number.isInteger(f.decimals) || f.decimals < 0 || f.decimals > 6)) p.push(`${at}: decimals は数（number）の項目に 0〜6 で書きます`);
    if (f.unit !== undefined && (!numeric || typeof f.unit !== 'string' || f.unit.length > 10)) p.push(`${at}: unit は数（number）の項目に 10 字までで書きます`);
    if (f.unique && !['text', 'barcode', 'number', 'date'].includes(f.type)) p.push(`${at}: unique（重ならない）は文字・バーコード・数・日付の項目だけに付けられます`);
    if (f.type !== 'formula' && f.default !== undefined && f.default !== null) {
      const d = f.type === 'date' && f.default === 'today' ? { ok: true as const } : checkValue(f, f.default);
      if (!d.ok) p.push(`${at}: 既定値が合いません（${d.problem}）`);
    }
  }
  if (t.scope === 'people' && !t.fields.some((f) => f.type === 'person')) p.push('scope が people のときは、人（person）の項目が 1 つ以上必要です');
  if (t.title !== undefined && !t.fields.some((f) => f.key === t.title)) p.push(`title（${t.title}）の項目がありません`);
  return p;
}

/** 1 つの画面の宣言を確かめる。 */
function checkScreen(s: ScreenDeclaration, tables: TableDeclaration[]): string[] {
  const p: string[] = [];
  const t = tables.find((x) => x.key === s.table);
  if (!t) return [`table（${s.table || '書かれていません'}）の表がありません`];
  const field = (k: string) => t.fields.find((f) => f.key === k);
  const unknown = (ks: unknown, label: string) => {
    if (ks === undefined) return;
    if (!Array.isArray(ks)) { p.push(`${label} は項目の鍵の一覧で書きます`); return; }
    for (const k of ks) if (!field(String(k))) p.push(`${label} の ${String(k)} は表「${t.name}」にありません`);
  };
  unknown(s.list?.columns, 'list.columns');
  unknown(s.list?.filters, 'list.filters');
  unknown(s.list?.sums, 'list.sums');
  unknown(s.fields, 'fields');
  for (const k of s.list?.filters ?? []) {
    const f = field(String(k));
    if (f && !FILTERABLE.includes(f.type)) p.push(`list.filters の ${f.name} は絞り込みに使えません（選択肢・人・日付・はい・いいえ・参照だけ）`);
  }
  for (const k of s.list?.sums ?? []) {
    const f = field(String(k));
    if (f && f.type !== 'number') p.push(`list.sums の ${f.name} は数の項目ではありません`);
  }
  if (s.list?.sort && !field(s.list.sort.field)) p.push(`list.sort の ${s.list.sort.field} は表にありません`);
  if (s.list?.sort && field(s.list.sort.field)?.type === 'formula') p.push('list.sort に計算の項目は使えません');
  const isObj = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (s.calendar !== undefined && s.calendar !== false) {
    if (!isObj(s.calendar)) p.push('calendar は {"date": 項目} か false で書きます');
    else {
      for (const [k, v] of [['date', s.calendar.date], ['end', s.calendar.end]] as const) {
        if (k === 'end' && v === undefined) continue;
        const f = field(String(v));
        if (!f || !['date', 'datetime'].includes(f.type)) p.push(`calendar.${k}（${String(v)}）は日付・日時の項目にしてください`);
      }
    }
  }
  if (s.board !== undefined && s.board !== false) {
    const f = isObj(s.board) ? field(String(s.board.field)) : undefined;
    if (!f || f.type !== 'choice' || f.multiple) p.push('board.field は 1 つを選ぶ選択肢の項目にしてください');
    else if ((f.choices?.length ?? 0) > DECLARATION_LIMITS.boardChoices) p.push(`board.field の選択肢は ${DECLARATION_LIMITS.boardChoices} までです（かんばんの列）`);
  }
  if (s.chart !== undefined && s.chart !== false) {
    const c = isObj(s.chart) ? s.chart : null;
    const g = c ? field(String(c.group)) : undefined;
    if (!c || !g || !CHART_GROUPS.includes(g.type) || (g.type === 'choice' && g.multiple)) p.push('chart.group は選択肢（1 つを選ぶ）・人・はい・いいえ・参照・日付・日時の項目にしてください');
    if (c?.sum !== undefined && field(String(c.sum))?.type !== 'number') p.push('chart.sum は数の項目にしてください');
    if (c?.by !== undefined && !['day', 'month'].includes(c.by)) p.push('chart.by は day か month です');
    if (c?.kind !== undefined && !['bar', 'line'].includes(c.kind)) p.push('chart.kind は bar か line です');
  }
  if (s.map !== undefined && s.map !== false) {
    const f = isObj(s.map) ? field(String(s.map.field)) : undefined;
    if (!f || f.type !== 'location') p.push('map.field は場所（location）の項目にしてください');
  }
  if (s.print !== undefined && s.print !== false) {
    if (!isObj(s.print)) p.push('print は {"title": 題名, "fields": [項目], "labels": {"fields": [項目]}} か false で書きます');
    else {
      const pr = s.print;
      if (pr.title !== undefined && (typeof pr.title !== 'string' || !pr.title.trim() || pr.title.length > DECLARATION_LIMITS.nameChars)) p.push(`print.title は ${DECLARATION_LIMITS.nameChars} 字までの文字で書きます`);
      unknown(pr.fields, 'print.fields');
      if (pr.labels !== undefined) {
        if (!isObj(pr.labels)) p.push('print.labels は {"fields": [項目]} で書きます');
        else {
          unknown(pr.labels.fields, 'print.labels.fields');
          if (Array.isArray(pr.labels.fields) && pr.labels.fields.length > DECLARATION_LIMITS.labelFields) p.push(`print.labels.fields は ${DECLARATION_LIMITS.labelFields} つまでです`);
          if (!t.fields.some((f) => f.type === 'barcode')) p.push('print.labels はバーコードの項目のある表だけに書けます');
        }
      }
    }
  }
  return p;
}

/** グラフでまとめられる項目の種類。 */
const CHART_GROUPS: readonly FieldType[] = ['choice', 'person', 'bool', 'ref', 'date', 'datetime'];

/** 画面の部品（第50.19.7節）。出さないものは `null`。 */
export interface ScreenViews {
  calendar: CalendarView | null;
  board: BoardView | null;
  chart: (ChartView & { by: 'day' | 'month'; kind: 'bar' | 'line' }) | null;
  map: MapView | null;
}

/**
 * 表の予定表・かんばん・グラフを決める。宣言が無ければ M2Office が決める（第50.19.7節）。
 */
export function viewsFor(t: TableDeclaration, declared?: ScreenDeclaration): ScreenViews {
  const dates = t.fields.filter((f) => f.type === 'date' || f.type === 'datetime');
  const autoDate = dates.find((f) => f.required) ?? dates[0];
  const calendar = declared?.calendar === false ? null : declared?.calendar ?? (autoDate ? { date: autoDate.key } : null);
  // 状態の項目は既定値（最初の状態）を持つことが多いので先に選ぶ。基準のデータから作る選択肢（種類の一覧など）は使わない
  const boardable = t.fields.filter((f) => f.type === 'choice' && !f.multiple && !f.choices_from && (f.choices?.length ?? 0) >= 2 && (f.choices?.length ?? 0) <= DECLARATION_LIMITS.boardChoices);
  const autoBoard = boardable.find((f) => f.default !== undefined && f.default !== null) ?? boardable[0];
  const board = declared?.board === false ? null : declared?.board ?? (autoBoard ? { field: autoBoard.key } : null);
  const autoChart: ChartView | null = board ? { group: board.field } : calendar ? { group: calendar.date } : null;
  const c = declared?.chart === false ? null : declared?.chart ?? autoChart;
  const g = c ? t.fields.find((f) => f.key === c.group) : undefined;
  const chart = c && g ? { ...c, by: c.by ?? 'month', kind: c.kind ?? (g.type === 'date' || g.type === 'datetime' ? 'line' : 'bar') } : null;
  // 地図は場所の項目があれば出す（必須のもの、無ければ最初のもの。第50.19.9節）
  const places = t.fields.filter((f) => f.type === 'location');
  const autoMap = places.find((f) => f.required) ?? places[0];
  const map = declared?.map === false ? null : declared?.map ?? (autoMap ? { field: autoMap.key } : null);
  return { calendar, board, chart, map };
}

/** 帳票の決まり（第50.19.9節）。出さなければ `null`。ラベルはバーコードの項目のある表だけ。 */
export interface PrintPlan {
  title: string;
  /** 記録の票に出す項目の鍵。 */
  fields: string[];
  /** ラベル。`fields` は見出しの下に足す項目。バーコードの項目が無ければ `null`。 */
  labels: { barcode: string; fields: string[] } | null;
}

/**
 * 表の帳票を決める。宣言が無ければ、題名は表の名前・記録の票は全部の項目・ラベルは見出しと QR だけにする（第50.19.9節）。
 *
 * @remarks ラベルの見出しは記録の見出しをいつも出すので、`labels.fields` は見出しの下に足す項目。既定で見出しの項目を入れると 2 度出る
 */
export function printFor(t: TableDeclaration, declared?: ScreenDeclaration): PrintPlan | null {
  if (declared?.print === false) return null;
  const d = declared?.print || {};
  const barcode = t.fields.find((f) => f.type === 'barcode');
  const labelFields = d.labels?.fields ?? [];
  return {
    title: d.title?.trim() || t.name,
    fields: d.fields ?? t.fields.map((f) => f.key),
    labels: barcode ? { barcode: barcode.key, fields: labelFields.slice(0, DECLARATION_LIMITS.labelFields) } : null,
  };
}

/** 宣言が無いときの絞り込みを選ぶ順。いちばん使う「状態」を、日付の並びで落とさない。 */
const AUTO_FILTER_TYPES: readonly FieldType[] = ['choice', 'person', 'date'];

/**
 * 画面の宣言が無い表に、M2Office が画面を作る（第50.5節「宣言が無いとき」）。
 *
 * @returns `title` は記録の見出しに使う項目の鍵。画面が、見出しと同じ値を 2 度出さないために使う
 * @remarks 並べる列は、探すときに使う項目と必須の項目から決める（6 列まで）。絞り込みは選択肢・人・日付の順に 4 つまで。数の項目は合計を出す
 */
export function screenFor(t: TableDeclaration, declared?: ScreenDeclaration): Required<Pick<ScreenDeclaration, 'table' | 'fields'>> & { title: string | null; list: Required<Pick<ListScreen, 'columns' | 'filters' | 'sums'>> & Pick<ListScreen, 'sort'> } {
  const titleKey = titleField(t)?.key;
  const picked = t.fields.filter((f) => f.key === titleKey || f.search || f.required).filter((f) => f.type !== 'longtext');
  const rest = t.fields.filter((f) => !picked.includes(f) && !['longtext', 'file'].includes(f.type));
  const auto = [...picked, ...rest].slice(0, 6).map((f) => f.key);
  const list = declared?.list ?? {};
  return {
    table: t.key,
    title: titleKey ?? null,
    fields: declared?.fields ?? t.fields.map((f) => f.key),
    list: {
      columns: list.columns ?? auto,
      filters: list.filters ?? AUTO_FILTER_TYPES.flatMap((type) => t.fields.filter((f) => f.type === type)).slice(0, 4).map((f) => f.key),
      sums: list.sums ?? t.fields.filter((f) => f.type === 'number').slice(0, 3).map((f) => f.key),
      ...(list.sort ? { sort: list.sort } : {}),
    },
  };
}

/** 記録の見出しに使う項目。 */
export function titleField(t: TableDeclaration): FieldDeclaration | undefined {
  return (t.title ? t.fields.find((f) => f.key === t.title) : undefined)
    ?? t.fields.find((f) => f.type === 'text' || f.type === 'barcode')
    ?? t.fields[0];
}

/**
 * 値の確かめの結果。
 *
 * @remarks `note` は、受けたが形をそろえて値が変わったときの一言（数を桁に丸めたなど。第50.19.11節）
 */
export type ValueCheck = { ok: true; value?: unknown; note?: string } | { ok: false; problem: string };

/**
 * 1 つの値を項目の宣言に合わせて確かめ、保存の形にそろえる。
 *
 * @remarks 人・ファイル・参照は、形（文字の ID）だけを確かめる。在るかどうかは置き場の側で確かめる
 */
export function checkValue(f: FieldDeclaration, v: unknown): ValueCheck {
  if (v === null || v === undefined || v === '') return { ok: true, value: null };
  switch (f.type) {
    case 'text':
    case 'barcode': {
      if (typeof v !== 'string' && typeof v !== 'number') return { ok: false, problem: '文字で入れてください' };
      const s = String(v).replace(/[\r\n]+/g, ' ').trim();
      if (s.length > DECLARATION_LIMITS.text) return { ok: false, problem: `${DECLARATION_LIMITS.text} 字までです` };
      return { ok: true, value: s };
    }
    case 'longtext': {
      if (typeof v !== 'string') return { ok: false, problem: '文字で入れてください' };
      if (v.length > DECLARATION_LIMITS.longtext) return { ok: false, problem: `${DECLARATION_LIMITS.longtext} 字までです` };
      return { ok: true, value: v.trim() };
    }
    case 'number': {
      const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[,，\s]/g, '').replace(/[０-９．－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))) : NaN;
      if (!Number.isFinite(n)) return { ok: false, problem: '数で入れてください' };
      const d = f.decimals ?? 0;
      const value = Math.round(n * 10 ** d) / 10 ** d;
      // 桁を超える値は断らず丸めるが、黙らない（第50.19.11節、Q-492）
      return value === n ? { ok: true, value } : { ok: true, value, note: `${n} を ${value} にしました（この項目は${d === 0 ? '整数' : `小数 ${d} 桁`}です）` };
    }
    case 'date': {
      const s = String(v).trim().replace(/\//g, '-');
      const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s.slice(0, 10));
      if (!m) return { ok: false, problem: '日付は YYYY-MM-DD で入れてください' };
      const iso = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
      if (!DATE.test(iso) || Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) || new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) return { ok: false, problem: '無い日付です' };
      return { ok: true, value: iso };
    }
    case 'datetime': {
      const t = Date.parse(String(v));
      if (Number.isNaN(t)) return { ok: false, problem: '日時は ISO 8601 で入れてください（例: 2026-12-10T10:00:00+09:00）' };
      return { ok: true, value: new Date(t).toISOString() };
    }
    case 'choice': {
      const choices = f.choices ?? [];
      if (f.multiple) {
        const arr = Array.isArray(v) ? v.map(String) : String(v).split(/[、,]/).map((x) => x.trim()).filter(Boolean);
        const bad = arr.filter((x) => !choices.includes(x));
        if (bad.length > 0) return { ok: false, problem: `選択肢に無い値です（${bad.join('・')}）。選べるのは ${choices.join('・')}` };
        return { ok: true, value: [...new Set(arr)] };
      }
      const s = String(Array.isArray(v) ? v[0] : v).trim();
      if (!choices.includes(s)) return { ok: false, problem: `選択肢に無い値です（${s}）。選べるのは ${choices.join('・')}` };
      return { ok: true, value: s };
    }
    case 'bool': {
      if (typeof v === 'boolean') return { ok: true, value: v };
      const s = String(v).trim().toLowerCase();
      if (['true', 'はい', 'あり', '1', 'yes', '○'].includes(s)) return { ok: true, value: true };
      if (['false', 'いいえ', 'なし', '0', 'no', '×'].includes(s)) return { ok: true, value: false };
      return { ok: false, problem: 'はい・いいえで入れてください' };
    }
    case 'person':
    case 'file':
    case 'ref': {
      if (typeof v !== 'string' || !v.trim() || v.length > 200) return { ok: false, problem: 'ID で入れてください' };
      return { ok: true, value: v.trim() };
    }
    case 'formula':
      return { ok: false, problem: '計算の項目には入れられません（式で計算します）' };
    case 'location':
      return checkLocationValue(v);
  }
}

/**
 * 記録の値の一式を、表の宣言に合わせて確かめる。
 *
 * @param input 項目の鍵か名前 → 値
 * @param mode `create` は必須と既定値を見る。`update` は渡した項目だけを見る
 * @param today 既定値の `today`（本人の時間帯の今日。YYYY-MM-DD）
 * @returns そろえた値（鍵 → 値）と、問題（あれば書かない）と、受けたが値を変えたことの知らせ（数の丸め。第50.19.11節）
 */
export function checkRecord(t: TableDeclaration, input: Record<string, unknown>, mode: 'create' | 'update', today: string): {
  values: Record<string, unknown>; problems: string[]; notes: string[];
} {
  const values: Record<string, unknown> = {};
  const problems: string[] = [];
  const notes: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    const f = fieldOf(t, k);
    if (!f) { problems.push(`項目「${k}」は表「${t.name}」にありません（項目: ${t.fields.map((x) => x.name).join('・')}）`); continue; }
    const r = checkValue(f, v);
    if (!r.ok) problems.push(`${f.name}: ${r.problem}`);
    else {
      values[f.key] = r.value ?? null;
      if (r.note) notes.push(`${f.name}: ${r.note}`);
    }
  }
  for (const f of t.fields) {
    if (mode === 'create' && (values[f.key] === undefined || values[f.key] === null) && f.default !== undefined && f.default !== null) {
      values[f.key] = f.type === 'date' && f.default === 'today' ? today : (checkValue(f, f.default) as { value?: unknown }).value ?? null;
    }
    const empty = values[f.key] === undefined || values[f.key] === null || (Array.isArray(values[f.key]) && (values[f.key] as unknown[]).length === 0);
    if (f.required && empty && (mode === 'create' || f.key in values)) problems.push(`${f.name} は必須です`);
  }
  return { values, problems, notes };
}

/** 鍵か名前（前の名前を含む）で項目を引く。推論が名前で渡しても受ける。 */
export function fieldOf(t: TableDeclaration, keyOrName: string): FieldDeclaration | undefined {
  const k = keyOrName.trim();
  return t.fields.find((f) => f.key === k) ?? t.fields.find((f) => f.name === k) ?? t.fields.find((f) => f.renamed_from === k);
}

/** 文字の値（それ以外は空）。 */
function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * 版を上げるときに、種類を変えてよい組み合わせ（第50.9節）。
 *
 * @remarks 値を失わずに読み替えられるものだけ。ほかは変えられない値の件数を示して止める
 */
export const TYPE_CHANGES: Partial<Record<FieldType, FieldType[]>> = {
  text: ['longtext', 'barcode', 'choice'],
  barcode: ['text', 'longtext'],
  longtext: ['text'],
  number: ['text', 'longtext'],
  date: ['datetime', 'text'],
  datetime: ['text'],
  choice: ['text', 'longtext'],
  bool: ['text', 'choice'],
};
