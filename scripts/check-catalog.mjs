/**
 * @file コミュニティの配布元の目録（catalog.json）と、載せた拡張機能のフォルダを確かめる（仕様書 第54.7.2節）。
 *
 * コミュニティのリポジトリの自動の確かめ（GitHub Actions）で、M2Office を手元に置いて動かす。運営は中身を読まないので、
 * ここで形だけを確かめる: 目録の形・フォルダがある・M2Office の取り込みと同じ確かめが通る・目録の ID と版が中身と合う・
 * プログラムが無い（除くファイルが無い）・ライセンスがある・業務ごとに評価のケースが 1 件以上ある（第54.8.1節）。
 *
 * 使い方:
 *   npm run ext:catalog -- ../community-repo        # リポジトリの直下（catalog.json のある所）
 *
 * 問題があれば一覧を出して終了コード 1 で終わる。目録のコミットの ID は、Pull Request を取り込んだあとに決まるので、
 * ここでは形だけを見る（フォルダは手元の中身で確かめる）。
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BUILTIN_TOOLS, OFFICIAL_AGENTS, ToolRegistry, agentsWithoutEvals, loadExtension, parseCatalog } from '../packages/core/src/index.ts';

const root = resolve(process.argv[2] ?? '.');
const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

const file = join(root, 'catalog.json');
if (!existsSync(file)) {
  console.log(`\x1b[31m✗\x1b[0m ${file} がありません`);
  process.exit(1);
}
const { catalog, problems } = parseCatalog(readFileSync(file, 'utf8'));
let failed = problems.length;
for (const p of problems) console.log(`\x1b[31m✗\x1b[0m ${p}`);

const takenAgents = new Set(OFFICIAL_AGENTS.map((a) => a.id));
for (const e of catalog.entries) {
  const dir = join(root, e.path);
  const bad = (why) => { failed += 1; console.log(`\x1b[31m✗\x1b[0m ${e.id}: ${why}`); };
  if (!existsSync(dir) || !statSync(dir).isDirectory()) { bad(`フォルダ ${e.path} がありません`); continue; }
  const { pkg, problems: ps, notices = [] } = loadExtension(dir, registry, { takenAgents });
  if (!pkg || ps.length > 0) { bad(`確かめが通りません\n    ${ps.join('\n    ')}`); continue; }
  if (pkg.manifest.id !== e.id) { bad(`目録の id（${e.id}）と中身の ID（${pkg.manifest.id}）が違います`); continue; }
  if (pkg.manifest.version !== e.version) { bad(`目録の version（${e.version}）と中身の版（${pkg.manifest.version}）が違います`); continue; }
  // プログラムなど、取り込むときに除くファイルがあれば載せない
  const dropped = notices.filter((n) => n.includes('取り込みませんでした') || n.includes('実行しません'));
  if (dropped.length > 0) { bad(dropped.join(' / ')); continue; }
  // 評価のケースはコミュニティでは必須（業務ごとに 1 件以上。第54.8.1節）
  const noEvals = agentsWithoutEvals(pkg);
  if (noEvals.length > 0) { bad(`評価のケース（evals/*.json）がない業務があります: ${noEvals.join('・')}`); continue; }
  for (const a of pkg.agents) takenAgents.add(a.id);
  console.log(`\x1b[32m✓\x1b[0m ${e.name}（${e.id} ${e.version}・${e.license}）`);
}
console.log(failed > 0 ? `\x1b[31m${failed} 件の問題があります\x1b[0m` : `\x1b[32m${catalog.entries.length} 件を確かめました\x1b[0m`);
process.exit(failed > 0 ? 1 : 0);
