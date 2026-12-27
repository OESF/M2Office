/**
 * @file ヘルプの記事と、画面からの記事の参照を確かめる。`npm test` から呼ばれる。
 *
 * 1. `docs/help/` の記事が必須の属性（id・title・audience・category）を持ち、ID が重複しない
 * 2. 記事の `related` が実在する記事を指す
 * 3. 画面の `<HelpTip article="…">` と `openHelp('…')`、題名の説明（`article: '…'`）が実在する記事を指す
 * 4. 「？」を段落の中に置いていない（仕様書 第6.10.4.4節）。見出しの無い「？」と、文の途中の「？」を見つける
 * 5. 業務のマニュアル（`docs/manual/<名前>/`）が `manual.json`（title・extension）を持ち、章が `#` の見出しで始まる。記事の `business` がマニュアルの名前か、要点の記事だけの業務を指す（仕様書 第6.10.7.3節）
 * 6. 開発者向けの記事の `api` が、`docs/api/<名前>.openapi.yaml` を指す（仕様書 第6.10.7.4節）
 * 7. マスター管理画面の「？」（`chapter: '…'`）が、運営者マニュアル（`docs/ops-manual/`）の実在する章を指す（仕様書 第23.8.16節）
 * 8. 運営者マニュアルの本文が指す図が、`images/` の中に実在する SVG で、説明（代わりの文字）がある（仕様書 第23.8.16節「図」）
 * 9. 公式の記事の図が、1 行に 1 枚で `docs/help/images/` の中の実在する PNG を指し、説明（代わりの文字）がある。どの記事も使っていない図が残っていない（仕様書 第6.10.9.1節）
 * 10. 記事の本文の中の、ほかの記事へのリンク（`[文字](記事の ID)`）が実在する記事を指す（仕様書 第6.10.9節）
 * 11. 運営者マニュアルの「第 N 章」が、実在する章を指す（仕様書 第23.8.16節）
 *
 * 業務の記事（`agent-<ID>`）は定義から自動で作るため、公式エージェントの ID と照合する。
 *
 * @see 仕様書 第6.10.9節 ヘルプの内容の管理
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const helpDir = join(root, 'docs', 'help');
const problems = [];

const articles = new Map();
const usedImages = new Set();
for (const f of readdirSync(helpDir).filter((f) => f.endsWith('.md') && f !== 'README.md')) {
  const text = readFileSync(join(helpDir, f), 'utf8');
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!m) { problems.push(`${f}: 先頭に属性（---）がありません`); continue; }
  const attrs = Object.fromEntries(
    m[1].split('\n').map((l) => /^(\w+):\s*(.*)$/.exec(l.trim())).filter(Boolean).map((x) => [x[1], x[2]]),
  );
  for (const k of ['id', 'title', 'audience', 'category']) {
    if (!attrs[k]) problems.push(`${f}: 属性 ${k} がありません`);
  }
  if (attrs.audience && !['all', 'approver', 'admin'].includes(attrs.audience)) problems.push(`${f}: audience が不正です`);
  if (articles.has(attrs.id)) problems.push(`${f}: ID ${attrs.id} が重複しています`);
  const related = (attrs.related ?? '').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  // 開発者向けの記事の API の定義（第6.10.7.4節）
  if (attrs.api && (!/^[a-z0-9-]+$/.test(attrs.api) || !existsSync(join(root, 'docs/api', `${attrs.api}.openapi.yaml`)))) {
    problems.push(`${f}: api の定義 docs/api/${attrs.api}.openapi.yaml が見つかりません`);
  }
  // 記事の図（第6.10.9.1節）
  for (const m of text.matchAll(/^(.*)!\[([^\]]*)\]\(([^)]+)\)(.*)$/gm)) {
    if (m[1] || m[4] || !/^images\/[a-z0-9][a-z0-9-]{0,63}\.png$/.test(m[3])) problems.push(`${f}: 図は 1 行に 1 枚だけ、images/ の中の PNG（小文字・数字・ハイフンの名前）を指します: ${m[3]}`);
    else if (!existsSync(join(helpDir, m[3]))) problems.push(`${f}: 図 ${m[3]} が見つかりません`);
    if (!m[2].trim()) problems.push(`${f}: 図の説明（代わりの文字）がありません: ${m[3]}`);
    usedImages.add(m[3]);
  }
  articles.set(attrs.id, { file: f, related, agent: attrs.agent, group: attrs.category === 'start' ? attrs.group : undefined, links: [...text.matchAll(/(?<!!)\[[^\]]+\]\(([a-z][a-z0-9-]*)\)/g)].map((m) => m[1]) });
}

for (const n of existsSync(join(helpDir, 'images')) ? readdirSync(join(helpDir, 'images')) : []) {
  if (!usedImages.has(`images/${n}`)) problems.push(`docs/help/images/${n}: どの記事も使っていない図です`);
}

// 公式エージェントの ID（業務の記事 agent-<ID> の照合用）
const agentIds = new Set();
for (const f of readdirSync(join(root, 'packages/core/src'), { recursive: true }).filter((f) => /^agents\/[^/]+\.ts$|^[^/]+\/agents\.ts$/.test(f))) {
  for (const m of readFileSync(join(root, 'packages/core/src', f), 'utf8').matchAll(/^ {2}id: '([^']+)',/gm)) agentIds.add(m[1]);
}
// 公式の配布元のクルーの業務（`<クルーの ID>:<業務の名前>`）
for (const d of readdirSync(join(root, 'extensions'), { withFileTypes: true }).filter((d) => d.isDirectory())) {
  const role = join(root, 'extensions', d.name, 'ROLE.md');
  if (!existsSync(role)) continue;
  const text = readFileSync(role, 'utf8');
  const [crew, name] = [/^\s*m2office-id:\s*(\S+)/m.exec(text)?.[1], /^name:\s*(\S+)/m.exec(text)?.[1]];
  if (crew && name) agentIds.add(`${crew}:${name}`);
}
// 業務の分野の名前（使い方の記事の group。第6.10.7節）
const fields = [.../AGENT_GROUP_LABELS[^{]*\{([^}]*)\}/.exec(readFileSync(join(root, 'packages/shared/src/types/agent.ts'), 'utf8'))[1].matchAll(/: '([^']+)'/g)].map((m) => m[1]);
const exists = (id) => articles.has(id) || (id.startsWith('agent-') && agentIds.has(id.slice(6)));

for (const [id, a] of articles) {
  if (a.group && !fields.includes(a.group)) problems.push(`${a.file}: group の「${a.group}」は業務の分野にありません（${fields.join('・')}）`);
  if (a.agent && !agentIds.has(a.agent)) problems.push(`${a.file}: agent の ${a.agent} が見つかりません`);
  if (a.agent && !a.related.includes(`agent-${a.agent}`)) problems.push(`${a.file}: agent を書いた記事は、related に agent-${a.agent} も書いてください`);
  for (const r of a.related) if (!exists(r)) problems.push(`${a.file}: related の ${r} が見つかりません（${id}）`);
  for (const r of a.links) if (!exists(r)) problems.push(`${a.file}: 本文のリンクの記事 ${r} が見つかりません`);
}

// 画面からの参照
const webDir = join(root, 'packages/web/src');
for (const f of readdirSync(webDir).filter((f) => /\.tsx?$/.test(f))) {
  const text = readFileSync(join(webDir, f), 'utf8');
  for (const m of text.matchAll(/<HelpTip article="([^"]+)"/g)) {
    if (!exists(m[1])) problems.push(`packages/web/src/${f}: HelpTip の記事 ${m[1]} が見つかりません`);
  }
  for (const m of text.matchAll(/openHelp\('([^']+)'\)/g)) {
    if (!exists(m[1])) problems.push(`packages/web/src/${f}: openHelp の記事 ${m[1]} が見つかりません`);
  }
  // 題名の「？」の説明（PageTitle に渡す { article, text }）
  for (const m of text.matchAll(/\barticle: '([^']+)'/g)) {
    if (!exists(m[1])) problems.push(`packages/web/src/${f}: 題名の説明の記事 ${m[1]} が見つかりません`);
  }
  // 「？」は題名か見出しの横にだけ置く。段落（<p>）の中に置くと、囲みの中で離れた「？」や、文の途中の「？」になる
  for (const m of text.matchAll(/<p\b[^>]*>[^<]*<HelpTip\b/g)) {
    const line = text.slice(0, m.index).split('\n').length;
    problems.push(`packages/web/src/${f}:${line}: 「？」を段落の中に置いています。題名の説明（PageTitle）へまとめてください（仕様書 第6.10.4.4節）`);
  }
}
// 運営の画面の「？」が指す運営者マニュアルの章（仕様書 第23.8.16節。docs/help ではなく docs/ops-manual）
const opsChapters = new Set(readdirSync(join(root, 'docs', 'ops-manual')).filter((f) => /^\d{2}-.+\.md$/.test(f)).map((f) => f.replace(/\.md$/, '')));
for (const f of ['Ops.tsx', 'ops-help.tsx']) {
  const text = readFileSync(join(webDir, f), 'utf8');
  for (const m of text.matchAll(/\bchapter: '([^']+)'/g)) {
    if (!opsChapters.has(m[1])) problems.push(`packages/web/src/${f}: 運営者マニュアルの章 ${m[1]} が見つかりません`);
  }
}
// 運営者マニュアルの本文が指す図（仕様書 第23.8.16節「図」）。図が実在し、説明（代わりの文字）があること
for (const f of readdirSync(join(root, 'docs', 'ops-manual')).filter((f) => f === 'README.md' || /^\d{2}-.+\.md$/.test(f))) {
  let inCode = false;
  for (const [i, line] of readFileSync(join(root, 'docs', 'ops-manual', f), 'utf8').split('\n').entries()) {
    if (line.startsWith('```')) { inCode = !inCode; continue; }
    const m = inCode ? null : /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line.trim());
    if (!m) continue;
    const at = `docs/ops-manual/${f}:${i + 1}`;
    if (!/^images\/[a-z0-9][a-z0-9-]{0,63}\.svg$/.test(m[2])) problems.push(`${at}: 図は images/ の中の SVG（小文字・数字・ハイフンの名前）だけを指せます: ${m[2]}`);
    else if (!existsSync(join(root, 'docs', 'ops-manual', m[2]))) problems.push(`${at}: 図 ${m[2]} が見つかりません`);
    if (!m[1].trim()) problems.push(`${at}: 図の説明（代わりの文字）がありません`);
  }
}
// 運営者マニュアルと、印刷するサーバー管理者マニュアルのはじめにの「第 N 章」が、実在する章を指すこと（無い章へ案内しない。第23.8.16節）
const opsNumbers = new Set([...opsChapters].map((id) => Number(id.slice(0, 2))));
for (const f of readdirSync(join(root, 'docs', 'ops-manual')).filter((f) => f.endsWith('.md'))) {
  for (const m of readFileSync(join(root, 'docs', 'ops-manual', f), 'utf8').matchAll(/第 (\d+) 章/g)) {
    if (!opsNumbers.has(Number(m[1]))) problems.push(`docs/ops-manual/${f}: ${m[0]} が見つかりません`);
  }
}
// API のチェックリストが指す記事
const onboarding = readFileSync(join(root, 'packages/api/src/routes/onboarding.ts'), 'utf8');
for (const m of onboarding.matchAll(/help: '([^']+)'/g)) {
  if (!exists(m[1])) problems.push(`packages/api/src/routes/onboarding.ts: 記事 ${m[1]} が見つかりません`);
}

// 業務のマニュアル（ヘルプで章ごとに読む。第6.10.7.3節）
const manualDir = join(root, 'docs', 'manual');
let chapters = 0;
for (const d of readdirSync(manualDir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
  let meta = null;
  try { meta = JSON.parse(readFileSync(join(manualDir, d.name, 'manual.json'), 'utf8')); } catch { problems.push(`docs/manual/${d.name}: manual.json が無いか読めません`); continue; }
  if (!meta.title || !meta.extension) problems.push(`docs/manual/${d.name}/manual.json: title と extension が要ります`);
  if (meta.under && !existsSync(join(manualDir, meta.under, 'manual.json'))) problems.push(`docs/manual/${d.name}/manual.json: under の ${meta.under} が見つかりません`);
  if (meta.pdf && !existsSync(join(root, 'docs', 'pdf', meta.pdf))) problems.push(`docs/manual/${d.name}/manual.json: docs/pdf/${meta.pdf} がありません（npm run docs:help-pdf で作ります）`);
  for (const f of readdirSync(join(manualDir, d.name)).filter((f) => /^\d{2}-.+\.md$/.test(f))) {
    chapters++;
    const text = readFileSync(join(manualDir, d.name, f), 'utf8');
    if (!/^# \S/m.test(text)) problems.push(`docs/manual/${d.name}/${f}: 章の題（# の見出し）がありません`);
    // 画面の見本の図（PDF とサイトに出す。ヘルプには出さない）。1 行に 1 枚だけ書き、実在し、説明があること
    for (const m of text.matchAll(/^(.*)!\[([^\]]*)\]\(([^)]+)\)(.*)$/gm)) {
      const at = `docs/manual/${d.name}/${f}`;
      if (m[1] || m[4] || !/^images\/[a-z0-9][a-z0-9-]{0,63}\.(png|svg)$/.test(m[3])) problems.push(`${at}: 図は 1 行に 1 枚だけ、images/ の中の PNG か SVG を指します: ${m[3]}`);
      else if (!existsSync(join(manualDir, d.name, m[3]))) problems.push(`${at}: 図 ${m[3]} が見つかりません`);
      if (!m[2].trim()) problems.push(`${at}: 図の説明（代わりの文字）がありません`);
    }
  }
}

if (problems.length > 0) {
  console.error('ヘルプの記事に問題があります:');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`ヘルプ: 記事 ${articles.size} 件・図 ${usedImages.size} 枚・マニュアルの章 ${chapters} 件と、画面からの参照がすべて有効です。`);
