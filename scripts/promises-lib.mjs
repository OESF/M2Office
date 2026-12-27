/**
 * @file 1.0.0 で約束したもの（外部のアプリの API・サイトに貼る部品・道具）の、写しといまの形を比べる（リリース規定 第3.2節、ADR-0224）。
 *
 * 足すことは許し、いま動いているものが動かなくなる変え方だけを見つける。比べる相手の写しは `docs/promises/v1/` に置く。
 *
 * @see docs/promises/README.md
 */

const indentOf = (line) => line.length - line.trimStart().length;

/** 引用符・かっこの外にある文字の位置。無ければ -1。 */
function outside(text, found) {
  let quote = '';
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if ((c === '"' || c === "'") && (i === 0 || /[\s[{,:]/.test(text[i - 1]))) { quote = c; continue; }
    if (depth === 0 && found(c, i)) return i;
    if (c === '{' || c === '[') depth++;
    if (c === '}' || c === ']') depth--;
  }
  return -1;
}

function scalar(raw) {
  const v = raw.trim();
  if (/^'.*'$/s.test(v)) return v.slice(1, -1).replace(/''/g, "'");
  if (/^".*"$/s.test(v)) return JSON.parse(v);
  if (v === '' || v === 'null' || v === '~') return null;
  if (v === 'true' || v === 'false') return v === 'true';
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

/** `{ a: 1, b: [x] }` の形。 */
function flow(text) {
  const v = text.trim();
  const open = v[0];
  if (open !== '{' && open !== '[') return scalar(v);
  if (v.at(-1) !== (open === '{' ? '}' : ']')) throw new Error(`読めない形です: ${v.slice(0, 80)}`);
  const parts = [];
  let rest = v.slice(1, -1);
  while (rest.trim()) {
    const at = outside(rest, (c) => c === ',');
    parts.push(at < 0 ? rest : rest.slice(0, at));
    rest = at < 0 ? '' : rest.slice(at + 1);
  }
  if (open === '[') return parts.map(flow);
  return Object.fromEntries(parts.map((p) => {
    const at = outside(p, (c, i) => c === ':' && /\s|^$/.test(p[i + 1] ?? ''));
    if (at < 0) throw new Error(`読めない形です: ${p.trim().slice(0, 80)}`);
    return [String(scalar(p.slice(0, at))), flow(p.slice(at + 1))];
  }));
}

/**
 * API の定義（YAML）を読む。この定義で使っている形だけを読み、知らない形なら止まる（依存のパッケージを増やさない。仕様書 第20.8節）。
 */
export function readYaml(source) {
  const lines = source.split('\n');
  let i = 0;
  const skip = () => { while (i < lines.length && (!lines[i].trim() || lines[i].trim().startsWith('#'))) i++; };
  const uncomment = (s) => { const at = outside(s, (c, n) => c === '#' && (n === 0 || /\s/.test(s[n - 1]))); return (at < 0 ? s : s.slice(0, at)).trim(); };
  /** キーの後ろの値。`min` より深い行が、その値の中身。 */
  const value = (raw, min) => {
    if (/^[|>][+-]?$/.test(raw)) {
      const out = [];
      while (i < lines.length && (!lines[i].trim() || indentOf(lines[i]) > min)) out.push(lines[i++].trim());
      return out.join('\n').trim();
    }
    const v = uncomment(raw);
    if (v) return flow(v);
    skip();
    if (i >= lines.length) return null;
    const deep = indentOf(lines[i]);
    // 一覧は、キーと同じ深さから始めてよい
    return deep > min || (deep === min && lines[i].trimStart().startsWith('- ')) ? node(deep) : null;
  };
  const keyAt = (text) => outside(text, (c, n) => c === ':' && /\s|^$/.test(text[n + 1] ?? ''));
  const node = (depth) => {
    skip();
    if (lines[i].trimStart().startsWith('- ')) {
      const list = [];
      for (skip(); i < lines.length && indentOf(lines[i]) === depth && lines[i].trimStart().startsWith('- '); skip()) {
        const rest = lines[i].slice(depth + 2);
        if (!/^[[{'"]/.test(rest) && keyAt(rest) >= 0) {
          lines[i] = ' '.repeat(depth + 2) + rest;
          list.push(node(depth + 2));
        } else { i++; list.push(value(rest, depth)); }
      }
      return list;
    }
    const map = {};
    for (skip(); i < lines.length && indentOf(lines[i]) === depth; skip()) {
      const line = lines[i].trimStart();
      const at = keyAt(line);
      if (at < 0) throw new Error(`${i + 1} 行目を読めません: ${line.slice(0, 80)}`);
      i++;
      map[String(scalar(line.slice(0, at)))] = value(line.slice(at + 1).trim(), depth);
    }
    skip();
    if (i < lines.length && indentOf(lines[i]) > depth) throw new Error(`${i + 1} 行目を読めません: ${lines[i].trim().slice(0, 80)}`);
    return map;
  };
  skip();
  const out = node(indentOf(lines[i]));
  skip();
  if (i < lines.length) throw new Error(`${i + 1} 行目を読めません: ${lines[i].trim().slice(0, 80)}`);
  return out;
}

/** 形の違いのうち、壊すものを `out` に足す。`dir` は、相手が送るもの（`in`）か、相手が受け取るもの（`out`）か。 */
function compareShape(was, now, at, dir, out, docs, seen = new Set()) {
  const open = (s, doc) => { let x = s; while (x?.$ref) x = x.$ref.slice(2).split('/').reduce((o, k) => o?.[k], doc); return x; };
  const pair = `${was?.$ref ?? ''}|${now?.$ref ?? ''}`;
  if (was?.$ref) { if (seen.has(pair)) return; seen = new Set(seen).add(pair); }
  const a = open(was, docs.was);
  const b = open(now, docs.now);
  if (!a) return;
  if (!b) { out.push(`${at}: 形の定義が無くなりました`); return; }
  const types = (s) => [s.type ?? []].flat();
  const from = types(a);
  const to = types(b);
  // 送るものは受け付ける型を減らさない。返すものは知らない型を足さない
  const wrong = dir === 'in' ? from.filter((t) => to.length && !to.includes(t)) : to.filter((t) => from.length && !from.includes(t));
  if (wrong.length || (dir === 'out' && from.length && !to.length)) out.push(`${at}: 型が変わりました（${from.join('・')} → ${to.join('・') || '決めない'}）`);
  if (dir === 'in' && a.enum && b.enum) for (const v of a.enum) if (!b.enum.includes(v)) out.push(`${at}: 値「${v}」を受け付けなくなりました`);
  if (dir === 'in' && !a.enum && b.enum) out.push(`${at}: 受け付ける値を絞りました`);
  if (dir === 'in') {
    for (const [k, less] of [['maxLength', -1], ['maxItems', -1], ['maximum', -1], ['minLength', 1], ['minItems', 1], ['minimum', 1]]) {
      const x = a[k]; const y = b[k];
      if (y !== undefined && (x === undefined ? !(less === 1 && y <= 0) : (y - x) * less > 0)) out.push(`${at}: 上限か下限を厳しくしました（${k}: ${x ?? 'なし'} → ${y}）`);
    }
    for (const k of b.required ?? []) if (!(a.required ?? []).includes(k)) out.push(`${at}.${k}: 必須の項目が増えました`);
  } else {
    for (const k of a.required ?? []) if (!(b.required ?? []).includes(k)) out.push(`${at}.${k}: 必ず返す項目ではなくなりました`);
  }
  for (const [k, v] of Object.entries(a.properties ?? {})) {
    const next = b.properties?.[k];
    if (!next) out.push(`${at}.${k}: 項目が無くなりました`);
    else compareShape(v, next, `${at}.${k}`, dir, out, docs, seen);
  }
  if (a.items) { if (b.items) compareShape(a.items, b.items, `${at}[]`, dir, out, docs, seen); else out.push(`${at}[]: 中身の形の定義が無くなりました`); }
  for (const k of ['oneOf', 'anyOf', 'allOf']) {
    (a[k] ?? []).forEach((s, n) => { if (b[k]?.[n]) compareShape(s, b[k][n], `${at}(${k} ${n + 1})`, dir, out, docs, seen); else out.push(`${at}: 選べる形（${k} ${n + 1}）が無くなりました`); });
  }
}

/** 外部のアプリの API の、壊れた約束（文の一覧）。 */
export function brokenApi(was, now) {
  const out = [];
  const docs = { was, now };
  const deref = (x, doc) => (x?.$ref ? x.$ref.slice(2).split('/').reduce((o, k) => o?.[k], doc) : x);
  for (const [path, item] of Object.entries(was.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (!/^(get|post|put|patch|delete)$/.test(method)) continue;
      const at = `${method.toUpperCase()} ${path}`;
      const next = now.paths?.[path]?.[method];
      if (!next) { out.push(`${at}: 口が無くなりました`); continue; }
      const params = (o, i, doc) => [...(i.parameters ?? []), ...(o.parameters ?? [])].map((p) => deref(p, doc));
      const before = params(op, item, was);
      const after = params(next, now.paths[path], now);
      const same = (p) => (q) => q.name === p.name && q.in === p.in;
      for (const p of before) {
        const q = after.find(same(p));
        if (!q) out.push(`${at} の ${p.name}: 指定が無くなりました`);
        else { if (q.required && !p.required) out.push(`${at} の ${p.name}: 必須になりました`); compareShape(p.schema, q.schema, `${at} の ${p.name}`, 'in', out, docs); }
      }
      for (const q of after) if (q.required && !before.some(same(q))) out.push(`${at} の ${q.name}: 必須の指定が増えました`);
      const body = deref(op.requestBody, was);
      const nextBody = deref(next.requestBody, now);
      if (nextBody?.required && !body?.required) out.push(`${at}: 本文が必須になりました`);
      for (const [mime, c] of Object.entries(body?.content ?? {})) {
        const n = nextBody?.content?.[mime];
        if (!n) out.push(`${at}: 本文の種類 ${mime} を受け付けなくなりました`); else compareShape(c.schema, n.schema, `${at} の本文`, 'in', out, docs);
      }
      for (const [code, r] of Object.entries(op.responses ?? {})) {
        const n = deref(next.responses?.[code], now);
        if (!n) { out.push(`${at}: 答え ${code} が無くなりました`); continue; }
        for (const [mime, c] of Object.entries(deref(r, was)?.content ?? {})) {
          if (!n.content?.[mime]) out.push(`${at}: 答え ${code} の種類 ${mime} が無くなりました`);
          else compareShape(c.schema, n.content[mime].schema, `${at} の答え ${code}`, 'out', out, docs);
        }
      }
    }
  }
  return out;
}

/** ベータ版の道具の頭。約束に入れない（ADR-0224 の決定 2）。ベータ版を外した版から、写しに入る。 */
const BETA_TOOLS = ['accounting.'];

/** クルーに開いている道具の形だけを取り出す（説明の文は約束に入れない）。 */
export function toolShapes(tools) {
  const strip = (s) => ({
    type: s.type, ...(s.enum ? { enum: s.enum } : {}), ...(s.optional ? { optional: true } : {}), ...(s.nullable ? { nullable: true } : {}),
    ...(s.items ? { items: strip(s.items) } : {}), ...(s.properties ? { properties: each(s.properties) } : {}),
  });
  const each = (p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, strip(v)]));
  return Object.fromEntries(tools.filter((t) => t.returns && !BETA_TOOLS.some((p) => t.name.startsWith(p))).sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((t) => [t.name, { args: each(t.args?.properties ?? {}), required: t.args?.required ?? [], returns: each(t.returns.properties) }]));
}

/** 道具の、壊れた約束（文の一覧）。 */
export function brokenTools(was, now) {
  const out = [];
  const docs = { was, now };
  // 道具の「無いことがある」「null のことがある」を、API と同じ形（required・型の一覧）に直して比べる
  const shape = (s) => ({
    ...s, type: s.nullable ? [s.type, 'null'] : s.type,
    ...(s.items ? { items: shape(s.items) } : {}),
    ...(s.properties ? { properties: Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, shape(v)])), required: Object.keys(s.properties).filter((k) => !s.properties[k].optional) } : {}),
  });
  for (const [name, t] of Object.entries(was)) {
    const n = now[name];
    if (!n) { out.push(`${name}: 道具が無くなりました`); continue; }
    compareShape({ ...shape({ type: 'object', properties: t.args }), required: t.required }, { ...shape({ type: 'object', properties: n.args }), required: n.required }, `${name} の引数`, 'in', out, docs);
    compareShape(shape({ type: 'object', properties: t.returns }), shape({ type: 'object', properties: n.returns }), `${name} の返すもの`, 'out', out, docs);
  }
  return out;
}
