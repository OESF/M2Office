/**
 * @file 宣言で作る拡張機能の閉じた箱の計算（`calc/{鍵}.json` と `calc/{鍵}.js`）を読んで確かめ、囲いの文書を作る（仕様書 第50.19.8節）。
 *
 * 計算は使う人のブラウザーの、外と通信できない囲いの中だけで動く。M2Office のサーバー・ワーカー・秘書では動かさない（不変則 I-7、Q-397）。
 * ここでは計算を動かさない。宣言を確かめ、中身の指紋を取り、囲いの文書（HTML）を組み立てるだけ。
 * 見本は画面が使うたびに囲いの中で通し、作ったときに通した結果をサーバーに残す（Q-396）。
 */

import { createHash } from 'node:crypto';
import type { ReferenceData } from './formula.js';

/** 閉じた箱の計算の上限（第50.19.8節）。 */
export const CALC_LIMITS = {
  calcs: 10, codeBytes: 200 * 1024, inputs: 20, outputs: 20, examples: 20, choices: 50,
  nameChars: 40, descriptionChars: 200, noteChars: 500, sourceChars: 200, textChars: 1000, timeoutMs: 2000,
};

/** 入れる値の種類。 */
export const CALC_INPUT_TYPES = ['number', 'text', 'choice'] as const;
export type CalcInputType = typeof CALC_INPUT_TYPES[number];

/** 出す値の種類。 */
export const CALC_OUTPUT_TYPES = ['number', 'text'] as const;
export type CalcOutputType = typeof CALC_OUTPUT_TYPES[number];

/** 入れる値の宣言。 */
export interface CalcInput {
  key: string;
  name: string;
  type: CalcInputType;
  required?: boolean;
  /** 数の範囲（`number` だけ）。 */
  min?: number;
  max?: number;
  /** 小数の桁（`number` だけ。0〜6）。 */
  decimals?: number;
  /** 単位（`number` だけ）。 */
  unit?: string;
  /** 選択肢（`choice` だけ）。 */
  choices?: string[];
}

/** 出す値の宣言。 */
export interface CalcOutput {
  key: string;
  name: string;
  type: CalcOutputType;
  /** 小数の桁（`number` だけ。0〜6）。画面に出すときに丸める。 */
  decimals?: number;
  unit?: string;
}

/** 見本（答えの分かっている入れる値と答え）。 */
export interface CalcExample {
  input: Record<string, unknown>;
  expect: Record<string, unknown>;
  /** 数の答えのずれてよい幅（出す値の鍵 → 幅）。省けば 0。 */
  tolerance?: Record<string, number>;
  /** 答えの出どころ（基準のデータの行・頼んだ人の値・公の資料）。AI が作る見本には必ず書く。 */
  source?: string;
}

/** 読み込んだ閉じた箱の計算。 */
export interface CalcDeclaration {
  key: string;
  name: string;
  description?: string;
  inputs: CalcInput[];
  outputs: CalcOutput[];
  /** 使う基準のデータの鍵。囲いにはこれだけを渡す。 */
  data?: string[];
  /** 答えに添える前提（近い値しか出せない計算は必ず書く）。 */
  note?: string;
  examples?: CalcExample[];
  /** 計算（`calc/{鍵}.js`）。`calculate(input, data)` を 1 つ書く。 */
  code: string;
  /** 計算・宣言・使う基準のデータの指紋（SHA-256）。見本を通した結果を、この中身に結び付ける。 */
  hash: string;
}

/** 表の項目に書く、閉じた箱の計算の結び付け（入力の画面の「計算して入れる」。第50.19.8節、Q-411）。 */
export interface FieldCalc {
  /** 計算の鍵。 */
  name: string;
  /** 計算の入れる値の鍵 → 同じ記録の項目の鍵。 */
  inputs: Record<string, string>;
  /** この項目に入れる、計算の出す値の鍵。 */
  output: string;
}

/** 閉じた箱の計算のファイル。 */
export const CALC_FILE = /^calc\/[^/]+\.(json|js)$/;

const KEY = /^[a-z][a-z0-9_]{0,31}$/;

/**
 * 閉じた箱の計算のファイルを読み、確かめる。
 *
 * @param files パス → 中身（文字）。`calc/` の下だけを見る
 * @param data 同じ拡張機能の基準のデータ（`data` に書いた鍵があるかを確かめる）
 * @returns 読めた計算と、見つかった問題（問題があれば使ってはならない）
 * @remarks 計算は動かさない（不変則 I-7）。見本は形だけを確かめ、答えが合うかは画面が囲いの中で確かめる
 */
export function readCalcs(files: Map<string, string>, data: ReferenceData[]): { calcs: CalcDeclaration[]; problems: string[] } {
  const problems: string[] = [];
  const calcs: CalcDeclaration[] = [];
  const keys = new Set([...files.keys()].filter((p) => CALC_FILE.test(p)).map((p) => p.slice('calc/'.length).replace(/\.(json|js)$/, '')));
  if (keys.size > CALC_LIMITS.calcs) problems.push(`閉じた箱の計算は ${CALC_LIMITS.calcs} までです`);
  for (const key of [...keys].sort()) {
    const at = `calc/${key}`;
    const json = files.get(`${at}.json`);
    const code = files.get(`${at}.js`);
    if (!KEY.test(key)) { problems.push(`${at}: ファイルの名前（計算の鍵）は英小文字・数字・下線で書いてください（32 字まで）`); continue; }
    if (json === undefined) { problems.push(`${at}.js: 宣言（${at}.json）がありません`); continue; }
    if (code === undefined) { problems.push(`${at}.json: 計算（${at}.js）がありません`); continue; }
    if (Buffer.byteLength(code) > CALC_LIMITS.codeBytes) { problems.push(`${at}.js: 計算は ${CALC_LIMITS.codeBytes / 1024} KB までです`); continue; }
    if (!/\bcalculate\b/.test(code)) problems.push(`${at}.js: calculate(input, data) を書いてください`);
    let raw: Record<string, unknown>;
    try {
      const v = JSON.parse(json) as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) { problems.push(`${at}.json: JSON のオブジェクトで書いてください`); continue; }
      raw = v as Record<string, unknown>;
    } catch (err) {
      problems.push(`${at}.json: JSON として読めません: ${(err as Error).message}`);
      continue;
    }
    const p: string[] = [];
    const calc: CalcDeclaration = {
      key, name: typeof raw['name'] === 'string' ? raw['name'].trim() : '',
      inputs: Array.isArray(raw['inputs']) ? raw['inputs'] as CalcInput[] : [],
      outputs: Array.isArray(raw['outputs']) ? raw['outputs'] as CalcOutput[] : [],
      ...(typeof raw['description'] === 'string' ? { description: raw['description'] } : {}),
      ...(raw['data'] !== undefined ? { data: raw['data'] as string[] } : {}),
      ...(typeof raw['note'] === 'string' && raw['note'].trim() ? { note: raw['note'].trim() } : {}),
      ...(raw['examples'] !== undefined ? { examples: raw['examples'] as CalcExample[] } : {}),
      code, hash: '',
    };
    if (!calc.name || calc.name.length > CALC_LIMITS.nameChars) p.push(`name（計算の名前）を ${CALC_LIMITS.nameChars} 字までで書いてください`);
    if ((calc.description ?? '').length > CALC_LIMITS.descriptionChars) p.push(`description は ${CALC_LIMITS.descriptionChars} 字までです`);
    if ((calc.note ?? '').length > CALC_LIMITS.noteChars) p.push(`note（前提）は ${CALC_LIMITS.noteChars} 字までです`);
    p.push(...checkInputs(calc.inputs), ...checkOutputs(calc.outputs));
    if (calc.data !== undefined) {
      if (!Array.isArray(calc.data) || calc.data.some((d) => typeof d !== 'string')) p.push('data は基準のデータの鍵の並びで書いてください');
      else for (const d of calc.data) if (!data.some((x) => x.key === d)) p.push(`data の基準のデータ「${d}」がありません（data/${d}.csv）`);
    }
    if (calc.examples !== undefined) {
      if (!Array.isArray(calc.examples)) p.push('examples（見本）は並びで書いてください');
      else if (calc.examples.length > CALC_LIMITS.examples) p.push(`見本は ${CALC_LIMITS.examples} までです`);
      else if (p.length === 0) calc.examples.forEach((ex, i) => p.push(...checkExample(calc, ex).map((x) => `見本 ${i + 1}: ${x}`)));
    }
    if (p.length > 0) { problems.push(...p.map((x) => `${at}.json: ${x}`)); continue; }
    const used = (calc.data ?? []).map((d) => data.find((x) => x.key === d)!);
    calc.hash = calcHash(json, code, used);
    calcs.push(calc);
  }
  return { calcs, problems };
}

/** 計算・宣言・使う基準のデータの指紋。どれかが変われば、見本を通し直す。 */
export function calcHash(json: string, code: string, data: ReferenceData[]): string {
  const h = createHash('sha256');
  h.update(json); h.update('\u0000'); h.update(code);
  for (const d of data) { h.update('\u0000'); h.update(JSON.stringify([d.key, d.columns, d.rows])); }
  return h.digest('hex');
}

function checkInputs(inputs: CalcInput[]): string[] {
  const p: string[] = [];
  if (inputs.length === 0 || inputs.length > CALC_LIMITS.inputs) return [`inputs（入れる値）を 1〜${CALC_LIMITS.inputs} 個書いてください`];
  const keys = new Set<string>();
  for (const [i, x] of inputs.entries()) {
    const at = `入れる値 ${i + 1}`;
    if (!x || typeof x !== 'object') { p.push(`${at}: オブジェクトで書いてください`); continue; }
    if (typeof x.key !== 'string' || !KEY.test(x.key) || keys.has(x.key)) p.push(`${at}: key は英小文字・数字・下線で、重ならないように書いてください`);
    else keys.add(x.key);
    if (typeof x.name !== 'string' || !x.name.trim() || x.name.length > CALC_LIMITS.nameChars) p.push(`${at}: name を ${CALC_LIMITS.nameChars} 字までで書いてください`);
    if (!CALC_INPUT_TYPES.includes(x.type)) { p.push(`${at}: type は ${CALC_INPUT_TYPES.join('・')} のいずれかです`); continue; }
    if (x.type === 'choice') {
      const c = Array.isArray(x.choices) ? x.choices : [];
      if (c.length === 0 || c.length > CALC_LIMITS.choices || c.some((v) => typeof v !== 'string' || !v.trim()) || new Set(c).size !== c.length) p.push(`${at}: choices（選択肢）を 1〜${CALC_LIMITS.choices} 個、重ならないように書いてください`);
    } else if (x.choices !== undefined) p.push(`${at}: choices は選択肢（choice）だけに書けます`);
    const numeric = x.type === 'number';
    for (const k of ['min', 'max'] as const) if (x[k] !== undefined && (!numeric || typeof x[k] !== 'number' || !Number.isFinite(x[k]))) p.push(`${at}: ${k} は数（number）に数で書きます`);
    if (numeric && x.min !== undefined && x.max !== undefined && x.min > x.max) p.push(`${at}: min が max より大きくなっています`);
    if (x.decimals !== undefined && (!numeric || !Number.isInteger(x.decimals) || x.decimals < 0 || x.decimals > 6)) p.push(`${at}: decimals は数（number）に 0〜6 で書きます`);
    if (x.unit !== undefined && (!numeric || typeof x.unit !== 'string' || x.unit.length > 10)) p.push(`${at}: unit は数（number）に 10 字までで書きます`);
    if (x.required !== undefined && typeof x.required !== 'boolean') p.push(`${at}: required は true か false です`);
  }
  return p;
}

function checkOutputs(outputs: CalcOutput[]): string[] {
  const p: string[] = [];
  if (outputs.length === 0 || outputs.length > CALC_LIMITS.outputs) return [`outputs（出す値）を 1〜${CALC_LIMITS.outputs} 個書いてください`];
  const keys = new Set<string>();
  for (const [i, x] of outputs.entries()) {
    const at = `出す値 ${i + 1}`;
    if (!x || typeof x !== 'object') { p.push(`${at}: オブジェクトで書いてください`); continue; }
    if (typeof x.key !== 'string' || !KEY.test(x.key) || keys.has(x.key)) p.push(`${at}: key は英小文字・数字・下線で、重ならないように書いてください`);
    else keys.add(x.key);
    if (typeof x.name !== 'string' || !x.name.trim() || x.name.length > CALC_LIMITS.nameChars) p.push(`${at}: name を ${CALC_LIMITS.nameChars} 字までで書いてください`);
    if (!CALC_OUTPUT_TYPES.includes(x.type)) { p.push(`${at}: type は ${CALC_OUTPUT_TYPES.join('・')} のいずれかです`); continue; }
    const numeric = x.type === 'number';
    if (x.decimals !== undefined && (!numeric || !Number.isInteger(x.decimals) || x.decimals < 0 || x.decimals > 6)) p.push(`${at}: decimals は数（number）に 0〜6 で書きます`);
    if (x.unit !== undefined && (!numeric || typeof x.unit !== 'string' || x.unit.length > 10)) p.push(`${at}: unit は数（number）に 10 字までで書きます`);
  }
  return p;
}

/**
 * 入れる値を宣言に合わせて確かめ、整える（見本の入れる値と、画面で入れた値）。
 *
 * @returns 整えた値か、問題
 * @remarks 画面も同じ決まりで確かめる（packages/web の calc-runner）
 */
export function normalizeCalcInput(calc: Pick<CalcDeclaration, 'inputs'>, input: Record<string, unknown>): { ok: true; values: Record<string, number | string | null> } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const values: Record<string, number | string | null> = {};
  for (const k of Object.keys(input)) if (!calc.inputs.some((x) => x.key === k)) problems.push(`入れる値「${k}」は宣言にありません`);
  for (const x of calc.inputs) {
    const v = input[x.key];
    if (v === undefined || v === null || v === '') {
      if (x.required) problems.push(`「${x.name}」を入れてください`);
      values[x.key] = null;
      continue;
    }
    if (x.type === 'number') {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
      if (!Number.isFinite(n)) { problems.push(`「${x.name}」は数で入れてください`); continue; }
      if (x.min !== undefined && n < x.min) problems.push(`「${x.name}」は ${x.min} 以上です`);
      if (x.max !== undefined && n > x.max) problems.push(`「${x.name}」は ${x.max} 以下です`);
      values[x.key] = n;
    } else {
      const s = String(v);
      if (s.length > CALC_LIMITS.textChars) { problems.push(`「${x.name}」は ${CALC_LIMITS.textChars} 字までです`); continue; }
      if (x.type === 'choice' && !(x.choices ?? []).includes(s)) { problems.push(`「${x.name}」は選択肢から選んでください`); continue; }
      values[x.key] = s;
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, values };
}

function checkExample(calc: CalcDeclaration, ex: CalcExample): string[] {
  if (!ex || typeof ex !== 'object' || !ex.input || typeof ex.input !== 'object' || !ex.expect || typeof ex.expect !== 'object') return ['input（入れる値）と expect（答え）をオブジェクトで書いてください'];
  const p: string[] = [];
  const input = normalizeCalcInput(calc, ex.input);
  if (!input.ok) p.push(...input.problems);
  const keys = Object.keys(ex.expect);
  if (keys.length === 0) p.push('expect に答えを 1 つ以上書いてください');
  for (const k of keys) {
    const o = calc.outputs.find((x) => x.key === k);
    if (!o) { p.push(`答え「${k}」は出す値にありません`); continue; }
    const v = ex.expect[k];
    if (o.type === 'number' ? typeof v !== 'number' || !Number.isFinite(v) : typeof v !== 'string') p.push(`答え「${o.name}」の形が出す値（${o.type === 'number' ? '数' : '文字'}）と合いません`);
  }
  if (ex.tolerance !== undefined) {
    if (!ex.tolerance || typeof ex.tolerance !== 'object') p.push('tolerance は出す値の鍵 → 幅で書いてください');
    else for (const [k, v] of Object.entries(ex.tolerance)) {
      const o = calc.outputs.find((x) => x.key === k);
      if (!o || o.type !== 'number') p.push(`tolerance「${k}」は数の出す値だけに書けます`);
      else if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) p.push(`tolerance「${k}」は 0 以上の数です`);
    }
  }
  if (ex.source !== undefined && (typeof ex.source !== 'string' || ex.source.length > CALC_LIMITS.sourceChars)) p.push(`source（出どころ）は ${CALC_LIMITS.sourceChars} 字までの文字です`);
  return p;
}

/**
 * AI が作った計算の見本の足りないところ（第50.19.8節「見本の答えの出どころ」）。
 *
 * @param prev 前の版の計算。計算・見本が前の版と同じもの（人が書いたものを含む）は見ない
 * @returns 推論に直させる問題。空なら足りている
 * @remarks AI が自分の計算で出した答えを見本にしないよう、出どころ（source）を必ず書かせる。
 *          基準のデータを使う計算には、データの行から取った見本を 1 つ以上付けさせる
 */
export function calcExampleProblems(calcs: CalcDeclaration[], prev: Pick<CalcDeclaration, 'key' | 'code' | 'examples'>[] = []): string[] {
  const p: string[] = [];
  for (const c of calcs) {
    const before = prev.find((x) => x.key === c.key);
    if (before && before.code === c.code && JSON.stringify(before.examples ?? []) === JSON.stringify(c.examples ?? [])) continue;
    const at = `calc/${c.key}.json`;
    const examples = c.examples ?? [];
    if (examples.length === 0) { p.push(`${at}: 見本（examples）を 1 つ以上付けてください。答えは公の資料・頼んだ人が示した値・基準のデータの行から取り、自分の計算で出した値を使わないでください`); continue; }
    if (examples.some((ex) => typeof ex.source !== 'string' || !ex.source.trim())) p.push(`${at}: どの見本にも、答えの出どころ（source。公の資料の名前・頼んだ人の値・基準のデータの行）を書いてください`);
    const uses = c.data ?? [];
    if (uses.length > 0 && !examples.some((ex) => uses.some((d) => (ex.source ?? '').includes(d)))) {
      p.push(`${at}: 基準のデータ（${uses.join('・')}）を使う計算には、データの行から取った見本を 1 つ以上付け、source にデータの鍵と行を書いてください`);
    }
  }
  return p;
}

/**
 * 表の項目の閉じた箱の計算の結び付け（`calc`）を確かめる（第50.19.8節、Q-411）。
 *
 * @param fields 表の項目（`calc` を持つもの）
 * @param calcs 同じ拡張機能の計算
 */
export function checkFieldCalcs(fields: { key: string; name: string; type: string; calc?: FieldCalc }[], calcs: CalcDeclaration[]): string[] {
  const p: string[] = [];
  for (const f of fields) {
    if (f.calc === undefined) continue;
    const at = `項目「${f.name}」`;
    const b = f.calc;
    if (!b || typeof b !== 'object' || typeof b.name !== 'string' || !b.inputs || typeof b.inputs !== 'object' || typeof b.output !== 'string') {
      p.push(`${at}: calc は {"name": 計算の鍵, "inputs": {入れる値の鍵: 項目の鍵}, "output": 出す値の鍵} で書いてください`); continue;
    }
    const c = calcs.find((x) => x.key === b.name);
    if (!c) { p.push(`${at}: 計算「${b.name}」がこの拡張機能にありません（calc/${b.name}.js）`); continue; }
    const o = c.outputs.find((x) => x.key === b.output);
    if (!o) p.push(`${at}: 計算「${c.name}」に出す値「${b.output}」がありません`);
    else if (o.type === 'number' ? f.type !== 'number' : !['text', 'longtext'].includes(f.type)) p.push(`${at}: 出す値「${o.name}」（${o.type === 'number' ? '数' : '文字'}）はこの項目の種類に入れられません`);
    for (const [ik, fk] of Object.entries(b.inputs)) {
      if (!c.inputs.some((x) => x.key === ik)) p.push(`${at}: 計算「${c.name}」に入れる値「${ik}」がありません`);
      const src = fields.find((x) => x.key === fk);
      if (!src || src.type === 'formula') p.push(`${at}: 入れる値「${ik}」の元の項目「${String(fk)}」がありません（計算の項目は使えません）`);
    }
    for (const x of c.inputs) if (x.required && !(x.key in b.inputs)) p.push(`${at}: 計算「${c.name}」の必須の入れる値「${x.name}」を、どの項目から取るか書いてください`);
  }
  return p;
}

/**
 * 囲いの文書に付ける見出し（外と通信できない。第31.6.3節の HTML の素材と同じ考え）。
 *
 * @remarks 計算は文書から作る別の作業の筋（`blob:` の Worker）で動くので、`worker-src blob:` だけを開ける。
 *          Worker は作った文書の見出しを受け継ぐので、外へは送れない
 */
export const CALC_FRAME_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'none'; img-src 'none'; style-src 'none'; font-src 'none'; media-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'";

/** `<script>` の中に安全に置ける JSON。 */
function inlineJson(v: unknown): string {
  // 行の区切りの 2 文字（U+2028・U+2029）も逃がす（古い JavaScript では文字列の中に置けない）
  return JSON.stringify(v).replace(/</g, '\\u003c').split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029');
}

/**
 * 囲いの文書（HTML）を作る。
 *
 * @param calc 計算
 * @param data 同じ拡張機能の基準のデータ（計算が宣言したものだけを渡す）
 * @remarks
 * 受け渡しは `postMessage` だけ。画面から `{id, input}` を受け、1 回ごとに新しい Worker で計算し、
 * `{m2oCalc: true, id, ok, output | error}` を返す。2 秒を超えたら Worker を止める。
 * 画面の側も時間を見て、返事が無ければ囲いごと捨てる。答えの形は画面の側で宣言と照らす
 */
export function calcFrameHtml(calc: CalcDeclaration, data: ReferenceData[]): string {
  const used = Object.fromEntries((calc.data ?? []).map((k) => data.find((d) => d.key === k)).filter((d): d is ReferenceData => !!d)
    .map((d) => [d.key, { columns: d.columns, rows: d.rows }]));
  // 計算は関数の中に閉じ込め、calculate だけを取り出す（名前がぶつからないように）
  const worker = [
    `const __m2oData = ${inlineJson(used)};`,
    'const __m2oCalc = (function () {',
    calc.code,
    '\n;return typeof calculate === "function" ? calculate : null; })();',
    'self.onmessage = function (e) {',
    '  if (!__m2oCalc) { postMessage({ ok: false, error: "calculate が書かれていません" }); return; }',
    '  var out;',
    '  try { out = __m2oCalc(e.data, __m2oData); } catch (err) { postMessage({ ok: false, error: String((err && err.message) || err).slice(0, 300) }); return; }',
    '  try { postMessage({ ok: true, output: JSON.parse(JSON.stringify(out === undefined ? null : out)) }); } catch (err) { postMessage({ ok: false, error: "答えを受け取れませんでした" }); }',
    '};',
  ].join('\n');
  const frame = `(function () {
  var SRC = ${inlineJson(worker)};
  var HASH = ${inlineJson(calc.hash)};
  var LIMIT = ${CALC_LIMITS.timeoutMs};
  var url = URL.createObjectURL(new Blob([SRC], { type: 'text/javascript' }));
  addEventListener('message', function (e) {
    if (e.source !== parent) return;
    var m = e.data;
    if (!m || typeof m.id !== 'number') return;
    var done = false, w = null, t = null;
    function reply(r) {
      if (done) return;
      done = true;
      clearTimeout(t);
      try { if (w) w.terminate(); } catch (err) {}
      r.m2oCalc = true; r.id = m.id;
      parent.postMessage(r, '*');
    }
    t = setTimeout(function () { reply({ ok: false, timeout: true, error: '時間がかかりすぎて止めました' }); }, LIMIT);
    try { w = new Worker(url); } catch (err) { reply({ ok: false, error: '計算を始められませんでした' }); return; }
    w.onmessage = function (ev) { reply(ev.data && typeof ev.data === 'object' ? { ok: !!ev.data.ok, output: ev.data.output, error: ev.data.error } : { ok: false, error: '答えの形が違います' }); };
    w.onerror = function (ev) { if (ev.preventDefault) ev.preventDefault(); reply({ ok: false, error: String(ev.message || '計算が止まりました').slice(0, 300) }); };
    w.postMessage(m.input);
  });
  parent.postMessage({ m2oCalc: true, ready: true, hash: HASH }, '*');
})();`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>calc</title></head><body><script>${frame}</script></body></html>`;
}
