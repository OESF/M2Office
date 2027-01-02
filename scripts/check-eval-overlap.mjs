/**
 * @file 推論への指示の例文と、問題集の問いの重なりを見つける。`npm run test:docs` から呼ばれる（仕様書 第49.10節、ADR-0242）。
 *
 * 問いと同じ文が指示にあると、答えを見せてから試験をしていることになり、点がよくても、ほかの言い方で動くとは言えない。
 *
 * - 指示の側: `packages/core/src` のコードの「…」の中の文（注釈は推論に渡らないので除く）
 * - 問いの側: `docs/evals/<名前>/cases.json` の文字列と、問いをコードに持つ `scripts/eval-*.mjs` の文字列（何を見るかの説明・問題の名前・報告の見出しは除く）
 * - 重なり: 句読点と空白を除いて 7 字以上で、同じ文か、問いの 7 割以上を例文が占める（逆も）もの
 *
 * 重なったら、問いの言い回しを変える。指示の例文のほうを、問いに合わせて足してはならない（第49.8節）。
 */

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const MIN = 7;
const SHARE = 0.7;
/** 問いではない欄（何を見るか・正解のわけ・出どころ・問題の名前・報告の決まった見出し）。 */
const NOT_ASKED = new Set(['why', 'title', 'description', 'about', 'official', 'source', 'note', 'expect', 'expectKeys', 'want', 'never', 'must', 'tool', 'id', 'name', 'heading', 'kind', 'category']);

const plain = (s) => s.normalize('NFKC').replace(/\{[^}]*\}/g, '').replace(/[\s、。，．,.?？!！「」『』・:：…〜~()（）]/g, '');
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat(m.split('\n').length - 1)).replace(/(^|\s)\/\/.*$/gm, '');

/** 問題集の問い（番号と文）。 */
function asked(v, id, out) {
  if (typeof v === 'string') out.push({ id, text: v });
  else if (Array.isArray(v)) v.forEach((x) => asked(x, id, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!NOT_ASKED.has(k)) asked(x, typeof v.id === 'string' ? v.id : id, out);
  return out;
}

const sets = [];
const evals = join(root, 'docs/evals');
for (const d of readdirSync(evals)) {
  const f = join(evals, d, 'cases.json');
  if (existsSync(f)) sets.push({ name: d, asked: asked(JSON.parse(readFileSync(f, 'utf8')), '', []) });
}
for (const f of readdirSync(join(root, 'scripts')).filter((x) => /^eval-.*\.mjs$/.test(x))) {
  const text = noComments(readFileSync(join(root, 'scripts', f), 'utf8'));
  const list = [...text.matchAll(/\b(?:q|text|ask|say|body|name|message): '([^'\n]+)'/g)].map((m) => ({ id: /id: '([^']+)'/.exec(text.slice(text.lastIndexOf('\n', m.index), m.index))?.[1] ?? '', text: m[1] }));
  sets.push({ name: f, asked: list });
}

const examples = [];
for (const e of readdirSync(join(root, 'packages/core/src'), { recursive: true, withFileTypes: true })) {
  if (!e.isFile() || !e.name.endsWith('.ts')) continue;
  const path = join(e.parentPath, e.name);
  const text = noComments(readFileSync(path, 'utf8'));
  for (const m of text.matchAll(/「([^「」\n]{6,120})」/g)) {
    const key = plain(m[1]);
    if (key.length >= MIN) examples.push({ key, text: m[1], at: `${relative(root, path)}:${text.slice(0, m.index).split('\n').length}` });
  }
}

const problems = new Map();
for (const set of sets) {
  for (const q of set.asked) {
    const key = plain(q.text);
    if (key.length < MIN) continue;
    for (const x of examples) {
      const [short, long] = x.key.length < key.length ? [x.key, key] : [key, x.key];
      if (short.length / long.length < SHARE || !long.includes(short)) continue;
      const at = `${set.name} ${q.id}「${q.text}」`;
      problems.set(at, [...(problems.get(at) ?? []), `${x.at}「${x.text}」`]);
    }
  }
}
if (problems.size > 0) {
  console.error(`問題集の問いが、推論への指示の例文と重なっています（${problems.size} 問）。問いの言い回しを変えてください（仕様書 第49.10節）`);
  for (const [q, at] of problems) console.error(`- ${q}\n    ← ${[...new Set(at)].join('、')}`);
  process.exit(1);
}
console.log(`問題集の問い ${sets.reduce((n, s) => n + s.asked.length, 0)} と、指示の例文 ${examples.length} に、重なりはありません`);
