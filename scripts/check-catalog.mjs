/**
 * @file コミュニティの配布元の目録（catalog.json）と、載せたクルーのフォルダを確かめる。`--write` で目録を作り直す（仕様書 第54.7.2節・第54.7.3節）。
 *
 * コミュニティのリポジトリの自動の確かめ（GitHub Actions）で、M2Office を手元に置いて動かす。確かめるもの:
 * 目録の形・フォルダがある・M2Office の取り込みと同じ確かめが通る・目録の ID と版が中身と合う・プログラムが無い・
 * ライセンスがある・業務ごとに評価のケースが 1 件以上ある（第54.8.1節）。あわせて、インジェクションの印（見えない文字・外の URL など）を
 * 「読んで確かめるもの」として出す（印では失敗にしない。載せるかは運営が読んで決める）。
 *
 * `crews/` があれば、その下のフォルダをすべて確かめる（目録にまだ無いもの＝Pull Request で足したものも）。
 *
 * 使い方:
 *   npm run ext:catalog -- ../M2Office-crews            # 確かめるだけ（Pull Request のとき）
 *   npm run ext:catalog -- ../M2Office-crews --write    # crews/ から目録を作り直す（push のあと。コミットの ID とアイコンを入れる）
 *
 * 問題があれば一覧を出して終了コード 1 で終わる。`--write` は、問題のあるフォルダを目録に入れない。
 * 下げたもの（withdrawn）は、いまの目録のものを引き継ぐ（運営が手で書く）。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  BUILTIN_TOOLS, OFFICIAL_AGENTS, ToolRegistry, checkCrewSubmission, crewFlagLines, parseCatalog, readExtensionDir, CATALOG_LIMITS,
} from '../packages/core/src/index.ts';
import { isCrewIcon } from '../packages/shared/src/index.ts';

const args = process.argv.slice(2);
const write = args.includes('--write');
const root = resolve(args.find((a) => !a.startsWith('--')) ?? '.');
const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;

const file = join(root, 'catalog.json');
const crewsDir = join(root, 'crews');
// 目録は 1 度だけ読む（確かめてから読むと、その間に変わりうるため）
let catalogText = null;
try {
  catalogText = readFileSync(file, 'utf8');
} catch (err) {
  if (err?.code !== 'ENOENT') throw err;
}
if (catalogText === null && !existsSync(crewsDir)) {
  console.log(`${red('✗')} ${root} に catalog.json も crews/ もありません`);
  process.exit(1);
}
const { catalog, problems } = catalogText !== null ? parseCatalog(catalogText) : { catalog: { entries: [], withdrawn: [] }, problems: [] };
let failed = problems.length;
for (const p of problems) console.log(`${red('✗')} ${p}`);

const takenAgents = new Set(OFFICIAL_AGENTS.map((a) => a.id));
const takenIds = new Set();

/** 1 つのフォルダを確かめる。通れば目録の 1 件の材料を返す。 */
function check(path, entry = null) {
  const dir = join(root, path);
  const label = entry?.id ?? path;
  const bad = (why) => { failed += 1; console.log(`${red('✗')} ${label}: ${why}`); return null; };
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return bad(`フォルダ ${path} がありません`);
  const files = readExtensionDir(dir);
  const r = checkCrewSubmission(files, registry, { takenAgents });
  if (!r.pkg || r.problems.length > 0) return bad(`確かめが通りません\n    ${r.problems.join('\n    ')}`);
  const pkg = r.pkg;
  const license = r.license;
  if (entry && pkg.manifest.id !== entry.id) return bad(`目録の id（${entry.id}）と中身の ID（${pkg.manifest.id}）が違います`);
  if (entry && pkg.manifest.version !== entry.version) return bad(`目録の version（${entry.version}）と中身の版（${pkg.manifest.version}）が違います`);
  if (takenIds.has(pkg.manifest.id)) return bad(`ID（${pkg.manifest.id}）がほかのフォルダと重なっています`);
  takenIds.add(pkg.manifest.id);
  for (const a of pkg.agents) takenAgents.add(a.id);
  console.log(`${green('✓')} ${pkg.manifest.name}（${pkg.manifest.id} ${pkg.manifest.version}・${license}）`);
  for (const f of crewFlagLines(r.flags)) console.log(`    ${yellow('⚠')} ${f}`);
  return { pkg, license: r.license };
}

const built = [];
if (existsSync(crewsDir)) {
  for (const name of readdirSync(crewsDir).sort()) {
    if (name.startsWith('.') || !statSync(join(crewsDir, name)).isDirectory()) continue;
    const path = `crews/${name}`;
    // crews/ の目録は push のあとに作り直すので、Pull Request の中身と目録の版は比べない
    const got = check(path);
    if (got) built.push({ path, ...got });
  }
  for (const e of catalog.entries.filter((x) => x.path.startsWith('crews/') && !existsSync(join(root, x.path)))) {
    console.log(`${yellow('⚠')} 目録の ${e.id} のフォルダ ${e.path} がありません（目録を作り直すと消えます）`);
  }
}
// crews/ の外に置いた目録の行（前の形）も確かめる
for (const e of catalog.entries.filter((x) => !x.path.startsWith('crews/'))) check(e.path, e);

if (write) {
  const commitOf = (path) => execFileSync('git', ['-C', root, 'log', '-1', '--format=%H', '--', path], { encoding: 'utf8' }).trim();
  const entries = built.map(({ path, pkg, license }) => {
    const commit = commitOf(path);
    if (!/^[0-9a-f]{40}$/.test(commit)) { failed += 1; console.log(`${red('✗')} ${path}: コミットされていません（目録に入れるのはコミットしたものだけ）`); return null; }
    return {
      id: pkg.manifest.id, name: pkg.manifest.name.slice(0, CATALOG_LIMITS.nameChars),
      description: (pkg.manifest.description ?? '').slice(0, CATALOG_LIMITS.descriptionChars),
      author: pkg.manifest.publisher.name, license, version: pkg.manifest.version, path, commit,
      ...(isCrewIcon(pkg.manifest.icon_name) ? { icon: pkg.manifest.icon_name } : {}),
    };
  }).filter(Boolean);
  const out = { extensions: entries, withdrawn: catalog.withdrawn };
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.log(green(`目録を作り直しました（${entries.length} 件・下げたもの ${catalog.withdrawn.length} 件）`));
}
console.log(failed > 0 ? red(`${failed} 件の問題があります`) : green(`${built.length || catalog.entries.length} 件を確かめました`));
process.exit(failed > 0 ? 1 : 0);
