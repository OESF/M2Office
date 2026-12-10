/**
 * @file 宣言で作る拡張機能の計算の項目の式を読み、計算する（仕様書 第50.11.1節・第50.19.7節）。
 *
 * 式は M2Office が読んで計算する。JavaScript として動かさない（不変則 I-7）。
 * 書けるのは、数・文字・同じ表の項目の鍵・四則・比べる・and/or/not・括弧と、決まった関数だけ。
 * 空の値を含む計算の答えは空にする（`if`・`empty`・`concat` を除く）。どれもデータを触らない純粋な関数。
 */

/** 計算の値。日付は `YYYY-MM-DD` の文字で持つ。 */
export type FormulaValue = number | string | boolean | null;

/** 基準のデータ 1 つ（`data/{鍵}.csv` と `data/{鍵}.json`。第50.10節）。 */
export interface ReferenceData {
  key: string;
  name: string;
  /** 出どころ。 */
  source: string;
  /** 権利（ライセンス）。 */
  license: string;
  columns: string[];
  rows: string[][];
}

/** 式の木。 */
export type FormulaNode =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'bool'; v: boolean }
  | { k: 'field'; key: string }
  | { k: 'neg'; a: FormulaNode }
  | { k: 'not'; a: FormulaNode }
  | { k: 'bin'; op: string; a: FormulaNode; b: FormulaNode }
  | { k: 'call'; fn: string; args: FormulaNode[] };

/** 式の長さと入れ子の上限。 */
export const FORMULA_LIMITS = { chars: 500, depth: 20, examples: 10 };

/** 使える関数と、引数の数（最小・最大）。 */
export const FORMULA_FUNCTIONS: Record<string, [number, number]> = {
  if: [3, 3], round: [1, 2], floor: [1, 1], ceil: [1, 1], abs: [1, 1], min: [1, 20], max: [1, 20],
  today: [0, 0], days: [2, 2], add_days: [2, 2], concat: [1, 20], empty: [1, 1], lookup: [4, 4],
};

type Token = { t: 'num'; v: number } | { t: 'str'; v: string } | { t: 'id'; v: string } | { t: 'op'; v: string };

/** 式を字句に分ける。読めなければ理由を投げる。 */
function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+(\.\d+)?|\.\d+)/.exec(src.slice(i));
      if (!m) throw new Error(`数が読めません（${src.slice(i, i + 10)}）`);
      out.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === '"') {
      const end = src.indexOf('"', i + 1);
      if (end < 0) throw new Error('文字の「"」が閉じていません');
      out.push({ t: 'str', v: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (/[a-z_]/i.test(c)) {
      const m = /^[a-z_][a-z0-9_]*/i.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0].toLowerCase() });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['!=', '<=', '>=', '<>'].includes(two)) { out.push({ t: 'op', v: two === '<>' ? '!=' : two }); i += 2; continue; }
    if ('+-*/()=<>,'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    throw new Error(`使えない文字があります（${c}）`);
  }
  return out;
}

/** 式の読み取りの結果。 */
export type FormulaParse = { ok: true; node: FormulaNode } | { ok: false; problem: string };

/** 読んだ式の置き場（同じ式を何度も読まない）。 */
const parsed = new Map<string, FormulaParse>();

/**
 * 式を読む。
 *
 * @returns 式の木。読めなければ理由
 */
export function parseFormula(src: string): FormulaParse {
  const hit = parsed.get(src);
  if (hit) return hit;
  const r = parseUncached(src);
  if (parsed.size > 2000) parsed.clear();
  parsed.set(src, r);
  return r;
}

function parseUncached(src: string): FormulaParse {
  if (typeof src !== 'string' || !src.trim()) return { ok: false, problem: '式がありません' };
  if (src.length > FORMULA_LIMITS.chars) return { ok: false, problem: `式は ${FORMULA_LIMITS.chars} 字までです` };
  let tokens: Token[];
  try { tokens = tokenize(src); } catch (err) { return { ok: false, problem: (err as Error).message }; }
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (v: string) => { const t = peek(); return t?.t === 'op' && t.v === v; };
  const isWord = (v: string) => { const t = peek(); return t?.t === 'id' && t.v === v; };
  const expect = (v: string) => { if (!isOp(v)) throw new Error(`「${v}」が要ります`); pos++; };
  const deeper = (d: number) => { if (d > FORMULA_LIMITS.depth) throw new Error(`入れ子は ${FORMULA_LIMITS.depth} までです`); return d + 1; };
  const or = (d: number): FormulaNode => {
    let a = and(deeper(d));
    while (isWord('or')) { pos++; a = { k: 'bin', op: 'or', a, b: and(deeper(d)) }; }
    return a;
  };
  const and = (d: number): FormulaNode => {
    let a = not(deeper(d));
    while (isWord('and')) { pos++; a = { k: 'bin', op: 'and', a, b: not(deeper(d)) }; }
    return a;
  };
  const not = (d: number): FormulaNode => {
    if (isWord('not')) { pos++; return { k: 'not', a: not(deeper(d)) }; }
    return cmp(d);
  };
  const cmp = (d: number): FormulaNode => {
    const a = add(deeper(d));
    const t = peek();
    if (t?.t === 'op' && ['=', '!=', '<', '<=', '>', '>='].includes(t.v)) { pos++; return { k: 'bin', op: t.v, a, b: add(deeper(d)) }; }
    return a;
  };
  const add = (d: number): FormulaNode => {
    let a = mul(deeper(d));
    while (isOp('+') || isOp('-')) { const op = (tokens[pos++] as { v: string }).v; a = { k: 'bin', op, a, b: mul(deeper(d)) }; }
    return a;
  };
  const mul = (d: number): FormulaNode => {
    let a = unary(deeper(d));
    while (isOp('*') || isOp('/')) { const op = (tokens[pos++] as { v: string }).v; a = { k: 'bin', op, a, b: unary(deeper(d)) }; }
    return a;
  };
  const unary = (d: number): FormulaNode => {
    if (isOp('-')) { pos++; return { k: 'neg', a: unary(deeper(d)) }; }
    return primary(d);
  };
  const primary = (d: number): FormulaNode => {
    const t = peek();
    if (!t) throw new Error('式が途中で終わっています');
    pos++;
    if (t.t === 'num') return { k: 'num', v: t.v };
    if (t.t === 'str') return { k: 'str', v: t.v };
    if (t.t === 'op' && t.v === '(') { const e = or(deeper(d)); expect(')'); return e; }
    if (t.t === 'id') {
      if (t.v === 'true' || t.v === 'false') return { k: 'bool', v: t.v === 'true' };
      if (['and', 'or', 'not'].includes(t.v)) throw new Error(`「${t.v}」の前に値が要ります`);
      if (isOp('(')) {
        const arity = FORMULA_FUNCTIONS[t.v];
        if (!arity) throw new Error(`関数「${t.v}」は使えません（使えるのは ${Object.keys(FORMULA_FUNCTIONS).join('・')}）`);
        pos++;
        const args: FormulaNode[] = [];
        if (!isOp(')')) {
          args.push(or(deeper(d)));
          while (isOp(',')) { pos++; args.push(or(deeper(d))); }
        }
        expect(')');
        if (args.length < arity[0] || args.length > arity[1]) throw new Error(`関数「${t.v}」の引数は ${arity[0] === arity[1] ? arity[0] : `${arity[0]}〜${arity[1]}`} 個です`);
        return { k: 'call', fn: t.v, args };
      }
      return { k: 'field', key: t.v };
    }
    throw new Error(`「${t.v}」の位置がおかしいです`);
  };
  try {
    const node = or(0);
    if (pos < tokens.length) throw new Error(`「${(tokens[pos] as { v: unknown }).v}」から後が読めません`);
    return { ok: true, node };
  } catch (err) {
    return { ok: false, problem: (err as Error).message };
  }
}

/** 式が使う項目の鍵。 */
export function formulaFields(node: FormulaNode): string[] {
  const out = new Set<string>();
  const walk = (n: FormulaNode) => {
    if (n.k === 'field') out.add(n.key);
    if (n.k === 'neg' || n.k === 'not') walk(n.a);
    if (n.k === 'bin') { walk(n.a); walk(n.b); }
    if (n.k === 'call') n.args.forEach(walk);
  };
  walk(node);
  return [...out];
}

/** 式の `lookup` が引く基準のデータと列（文字で書いたものだけ）。 */
export function formulaLookups(node: FormulaNode): { data: FormulaNode; match: FormulaNode; result: FormulaNode }[] {
  const out: { data: FormulaNode; match: FormulaNode; result: FormulaNode }[] = [];
  const walk = (n: FormulaNode) => {
    if (n.k === 'neg' || n.k === 'not') walk(n.a);
    if (n.k === 'bin') { walk(n.a); walk(n.b); }
    if (n.k === 'call') {
      if (n.fn === 'lookup') out.push({ data: n.args[0]!, match: n.args[1]!, result: n.args[3]! });
      n.args.forEach(walk);
    }
  };
  walk(node);
  return out;
}

/** 計算するときに使うもの。 */
export interface FormulaContext {
  /** 項目の鍵 → 値（計算の項目は先に計算したもの）。 */
  values: Record<string, unknown>;
  /** 本人の時間帯の今日（YYYY-MM-DD）。 */
  today: string;
  data?: ReferenceData[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 値を計算の値にそろえる（複数の選択肢は「・」でつなぐ。日時は日本時間の日付にしない。そのまま文字）。 */
function asValue(v: unknown): FormulaValue {
  if (v === undefined || v === null || v === '') return null;
  if (Array.isArray(v)) return v.length === 0 ? null : v.map(String).join('・');
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean' || typeof v === 'string') return v;
  return null;
}

/** 日付か日時（日本時間の日付にする）を、1970-01-01 からの日数にする。 */
function dayNumber(v: FormulaValue): number | null {
  if (typeof v !== 'string') return null;
  let d = v;
  if (!DATE.test(v)) {
    const t = Date.parse(v);
    if (Number.isNaN(t)) return null;
    d = new Date(t + 9 * 3_600_000).toISOString().slice(0, 10);
  }
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isNaN(t) ? null : Math.round(t / 86_400_000);
}

/** 数の文字なら数にする（基準のデータの値）。 */
function cellValue(s: string | undefined): FormulaValue {
  if (s === undefined || s === '') return null;
  const n = Number(s);
  return /^-?\d+(\.\d+)?$/.test(s.trim()) && Number.isFinite(n) ? n : s;
}

/** 四捨五入（負の数も絶対値で丸める）。 */
function roundTo(x: number, digits: number): number {
  const m = 10 ** Math.max(0, Math.min(10, Math.floor(digits)));
  return (Math.sign(x) * Math.round(Math.abs(x) * m + Number.EPSILON)) / m;
}

/**
 * 式の木を計算する。
 *
 * @remarks 形の合わない計算・空の値を含む計算・0 で割る計算の答えは空（`null`）
 */
export function evaluateFormula(node: FormulaNode, ctx: FormulaContext): FormulaValue {
  const ev = (n: FormulaNode): FormulaValue => {
    switch (n.k) {
      case 'num': return n.v;
      case 'str': return n.v;
      case 'bool': return n.v;
      case 'field': return asValue(ctx.values[n.key]);
      case 'neg': { const a = ev(n.a); return typeof a === 'number' ? -a : null; }
      case 'not': { const a = ev(n.a); return typeof a === 'boolean' ? !a : null; }
      case 'bin': {
        const a = ev(n.a);
        const b = ev(n.b);
        if (n.op === 'and' || n.op === 'or') {
          if (typeof a !== 'boolean' || typeof b !== 'boolean') return null;
          return n.op === 'and' ? a && b : a || b;
        }
        if (a === null || b === null) return null;
        if (['+', '-', '*', '/'].includes(n.op)) {
          if (typeof a !== 'number' || typeof b !== 'number') return null;
          if (n.op === '/') return b === 0 ? null : a / b;
          return n.op === '+' ? a + b : n.op === '-' ? a - b : a * b;
        }
        if (n.op === '=' || n.op === '!=') {
          const same = typeof a === typeof b && a === b;
          return n.op === '=' ? same : !same;
        }
        if (typeof a !== typeof b || typeof a === 'boolean') return null;
        const c = typeof a === 'number' ? a - (b as number) : String(a).localeCompare(String(b));
        return n.op === '<' ? c < 0 : n.op === '<=' ? c <= 0 : n.op === '>' ? c > 0 : c >= 0;
      }
      case 'call': return call(n.fn, n.args);
    }
  };
  const nums = (args: FormulaNode[]): number[] | null => {
    const out: number[] = [];
    for (const a of args) { const v = ev(a); if (typeof v !== 'number') return null; out.push(v); }
    return out;
  };
  const call = (fn: string, args: FormulaNode[]): FormulaValue => {
    switch (fn) {
      case 'if': { const c = ev(args[0]!); return c === true ? ev(args[1]!) : ev(args[2]!); }
      case 'empty': { const v = ev(args[0]!); return v === null || v === ''; }
      case 'concat': return args.map((a) => ev(a)).filter((v) => v !== null).map((v) => (typeof v === 'boolean' ? (v ? 'はい' : 'いいえ') : String(v))).join('');
      case 'today': return ctx.today;
      case 'round': { const x = nums(args); return x ? roundTo(x[0]!, x[1] ?? 0) : null; }
      case 'floor': { const x = nums(args); return x ? Math.floor(x[0]!) : null; }
      case 'ceil': { const x = nums(args); return x ? Math.ceil(x[0]!) : null; }
      case 'abs': { const x = nums(args); return x ? Math.abs(x[0]!) : null; }
      case 'min': { const x = nums(args); return x ? Math.min(...x) : null; }
      case 'max': { const x = nums(args); return x ? Math.max(...x) : null; }
      case 'days': {
        const a = dayNumber(ev(args[0]!));
        const b = dayNumber(ev(args[1]!));
        return a === null || b === null ? null : b - a;
      }
      case 'add_days': {
        const a = dayNumber(ev(args[0]!));
        const n = ev(args[1]!);
        if (a === null || typeof n !== 'number') return null;
        return new Date((a + Math.trunc(n)) * 86_400_000).toISOString().slice(0, 10);
      }
      case 'lookup': {
        const [dk, mc, v, rc] = args.map((a) => ev(a));
        if (typeof dk !== 'string' || typeof mc !== 'string' || typeof rc !== 'string' || v === null) return null;
        const d = ctx.data?.find((x) => x.key === dk);
        if (!d) return null;
        const mi = d.columns.indexOf(mc);
        const ri = d.columns.indexOf(rc);
        if (mi < 0 || ri < 0) return null;
        const want = typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
        const row = d.rows.find((r) => {
          const cell = r[mi] ?? '';
          if (typeof v === 'number') { const n = Number(cell); return cell.trim() !== '' && Number.isFinite(n) && n === v; }
          return cell === want;
        });
        return row ? cellValue(row[ri]) : null;
      }
      default: return null;
    }
  };
  return ev(node);
}

/** 計算の項目の答えの形（第50.19.7節）。 */
export const FORMULA_RESULTS = ['number', 'text', 'date', 'bool'] as const;
export type FormulaResult = typeof FORMULA_RESULTS[number];

/**
 * 計算の答えを、宣言した形にそろえる。合わなければ空。
 *
 * @param decimals 数の小数の桁（省けば丸めない）
 */
export function shapeFormulaValue(v: FormulaValue, result: FormulaResult, decimals?: number): FormulaValue {
  if (v === null) return null;
  switch (result) {
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? (decimals === undefined ? v : roundTo(v, decimals)) : null;
    case 'text': return typeof v === 'boolean' ? (v ? 'はい' : 'いいえ') : String(v);
    case 'date': {
      if (typeof v !== 'string') return null;
      const d = dayNumber(v);
      return d === null ? null : new Date(d * 86_400_000).toISOString().slice(0, 10);
    }
    case 'bool': return typeof v === 'boolean' ? v : null;
  }
}

/** 計算の項目の見本（入れる値・今日・答え）。読み込むたびに通す（第50.19.7節）。 */
export interface FormulaExample {
  /** 項目の鍵 → 値。 */
  values: Record<string, unknown>;
  /** 見本の今日（YYYY-MM-DD）。`today` を使う式に書く。省けば 2026-01-01。 */
  today?: string;
  expect: FormulaValue;
}

/** 計算の項目として読むのに要る、項目の宣言の一部。 */
interface FormulaFieldLike {
  key: string;
  name: string;
  type: string;
  formula?: string;
  result?: FormulaResult;
  decimals?: number;
  examples?: FormulaExample[];
}

/**
 * 記録の計算の項目をすべて計算する（ほかの計算の項目を使うものは、その後に）。
 *
 * @param values 保存した値（項目の鍵 → 値）
 * @returns 計算の項目の鍵 → 答え。回り込むもの・読めない式は空
 */
export function computeFormulas(fields: FormulaFieldLike[], values: Record<string, unknown>, today: string, data?: ReferenceData[]): Record<string, FormulaValue> {
  const formulas = new Map(fields.filter((f) => f.type === 'formula').map((f) => [f.key, f]));
  if (formulas.size === 0) return {};
  const work: Record<string, unknown> = { ...values };
  const done = new Map<string, FormulaValue>();
  const visiting = new Set<string>();
  const solve = (key: string): FormulaValue => {
    if (done.has(key)) return done.get(key)!;
    const f = formulas.get(key)!;
    if (visiting.has(key)) return null;
    visiting.add(key);
    const p = parseFormula(f.formula ?? '');
    let v: FormulaValue = null;
    if (p.ok) {
      for (const k of formulaFields(p.node)) if (formulas.has(k)) work[k] = solve(k);
      v = shapeFormulaValue(evaluateFormula(p.node, { values: work, today, ...(data ? { data } : {}) }), f.result ?? 'number', f.decimals);
    }
    visiting.delete(key);
    done.set(key, v);
    work[key] = v;
    return v;
  };
  for (const k of formulas.keys()) solve(k);
  return Object.fromEntries(done);
}

/**
 * 表の計算の項目を確かめる（式が読める・使う項目がある・回り込まない・基準のデータと列がある・見本が合う）。
 *
 * @returns 問題（表の宣言のファイルの問題として出す）
 */
export function checkFormulas(fields: FormulaFieldLike[], data: ReferenceData[]): string[] {
  const p: string[] = [];
  const keys = new Set(fields.map((f) => f.key));
  const formulas = fields.filter((f) => f.type === 'formula');
  const uses = new Map<string, string[]>();
  for (const f of formulas) {
    const at = `計算の項目「${f.name}」`;
    const r = parseFormula(f.formula ?? '');
    if (!r.ok) { p.push(`${at}: 式が読めません（${r.problem}）`); continue; }
    const used = formulaFields(r.node);
    for (const k of used) if (!keys.has(k)) p.push(`${at}: 式の ${k} は表にありません（項目の鍵で書いてください）`);
    uses.set(f.key, used);
    for (const l of formulaLookups(r.node)) {
      if (l.data.k !== 'str' || l.match.k !== 'str' || l.result.k !== 'str') { p.push(`${at}: lookup のデータと列の名前は "…" で書いてください`); continue; }
      const d = data.find((x) => x.key === (l.data as { v: string }).v);
      if (!d) { p.push(`${at}: lookup の基準のデータ「${l.data.v}」がありません（data/${l.data.v}.csv）`); continue; }
      for (const c of [l.match, l.result] as { v: string }[]) if (!d.columns.includes(c.v)) p.push(`${at}: 基準のデータ「${d.name}」に列「${c.v}」がありません`);
    }
    if (f.result !== undefined && !FORMULA_RESULTS.includes(f.result)) p.push(`${at}: result は ${FORMULA_RESULTS.join('・')} のいずれかです`);
  }
  // 回り込み（計算の項目が、回り回って自分を使う）
  const cyclic = new Set<string>();
  const visit = (k: string, path: string[]) => {
    if (path.includes(k)) { path.slice(path.indexOf(k)).forEach((x) => cyclic.add(x)); return; }
    for (const u of uses.get(k) ?? []) if (uses.has(u)) visit(u, [...path, k]);
  };
  for (const k of uses.keys()) visit(k, []);
  for (const f of formulas) if (cyclic.has(f.key)) p.push(`計算の項目「${f.name}」: 式が回り込んでいます（自分を使う計算は書けません）`);
  if (p.length > 0) return p;
  // 見本を通す
  for (const f of formulas) {
    const ex = f.examples;
    if (ex === undefined) continue;
    if (!Array.isArray(ex) || ex.length > FORMULA_LIMITS.examples) { p.push(`計算の項目「${f.name}」: examples は ${FORMULA_LIMITS.examples} までの一覧で書きます`); continue; }
    for (const [i, e] of ex.entries()) {
      const at = `計算の項目「${f.name}」の見本 ${i + 1}`;
      if (!e || typeof e !== 'object' || !e.values || typeof e.values !== 'object' || !('expect' in e)) { p.push(`${at}: values と expect を書いてください`); continue; }
      if (e.today !== undefined && !DATE.test(String(e.today))) { p.push(`${at}: today は YYYY-MM-DD で書きます`); continue; }
      const got = computeFormulas(fields, e.values, e.today ?? '2026-01-01', data)[f.key] ?? null;
      const want = e.expect === undefined || e.expect === '' ? null : e.expect;
      const same = typeof got === 'number' && typeof want === 'number' ? Math.abs(got - want) <= 1e-9 * Math.max(1, Math.abs(want)) : got === want;
      if (!same) p.push(`${at}: 答えが合いません（式の答え ${JSON.stringify(got)}・見本 ${JSON.stringify(want)}）`);
    }
  }
  return p;
}
