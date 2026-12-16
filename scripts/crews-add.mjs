/**
 * @file 運営の受け付けで受け取ったクルー（.m2ext）を、コミュニティのリポジトリに置く（仕様書 第54.7.3節「載せ方」、Q-498、ADR-0168）。
 *
 * マスター管理画面「出されたクルー」で「コミュニティに載せる」を選び、「ファイルで受け取る」で受け取ったファイルを渡す。
 * 形の確かめ（取り込みと同じ）・プログラムが無いこと・評価のケース・ID の重なりを確かめてから `crews/{名前}/` に置き、
 * インジェクションの印を出す。コミットと push は運営が自分で行う（サーバーには GitHub に書く鍵を置かない）。
 * 目録（catalog.json）は、push のあとに GitHub Actions が `npm run ext:catalog -- . --write` で作り直す。
 *
 * 使い方:
 *   npm run crews:add -- {受け取ったファイル.m2ext} --repo ../M2Office-crews [--name {フォルダの名前}] [--id {新しい ID}]
 *   npm run crews:add -- {受け取ったファイル.m2ext} --template [--name {名前}]   # 公式のひな形にする（このリポジトリの extensions/templates/ に置く）
 *
 * 問題があれば何も置かずに終了コード 1 で終わる。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  BUILTIN_TOOLS, OFFICIAL_AGENTS, ToolRegistry, TEMPLATE_ID_PREFIX, checkCrewSubmission, crewFlagLines, loadExtensionFiles, readExtensionDir, renameCrewId, unpackExtension,
} from '../packages/core/src/index.ts';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const input = args.find((a, i) => !a.startsWith('--') && !['--repo', '--name', '--id'].includes(args[i - 1]));
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
const fail = (why) => { console.log(`${red('✗')} ${why}`); process.exit(1); };

if (!input || !existsSync(input)) fail('受け取ったファイル（.m2ext）を渡してください。例: npm run crews:add -- ~/Downloads/visitor-log.m2ext --repo ../M2Office-crews');
const template = args.includes('--template');
const repo = resolve(template ? join(import.meta.dirname, '..') : (opt('--repo') ?? '.'));
const base = template ? join(repo, 'extensions', 'templates') : join(repo, 'crews');
if (!template && !existsSync(join(repo, '.git'))) fail(`${repo} は git のリポジトリではありません。--repo にコミュニティのリポジトリの写しを渡してください`);

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const { files: unpacked, problems: unpackProblems } = await unpackExtension(new Uint8Array(readFileSync(input)));
if (unpackProblems.length > 0) fail(`ファイルを開けません\n    ${unpackProblems.join('\n    ')}`);

// ID と置く名前を決める。公式のひな形は template.{名前}
const first = loadExtensionFiles(unpacked, registry, {}).pkg;
if (!first) fail('ファイルの中身がクルーとして読めません');
const name = (opt('--name') ?? first.manifest.id.split('.').pop() ?? basename(input, '.m2ext')).toLowerCase();
if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) fail(`名前（${name}）は英小文字・数字・ハイフンで書いてください。--name で決められます`);
const id = template ? `${TEMPLATE_ID_PREFIX}${name}` : (opt('--id') ?? first.manifest.id);
const files = renameCrewId(unpacked, first.manifest.id, id);

// すでに置いてあるクルーの ID と業務の ID（重なりを断る）
const takenAgents = new Set(OFFICIAL_AGENTS.map((a) => a.id));
const takenIds = new Map();
if (existsSync(base)) {
  for (const d of readdirSync(base)) {
    const dir = join(base, d);
    if (d.startsWith('.') || !statSync(dir).isDirectory()) continue;
    const pkg = loadExtensionFiles(readExtensionDir(dir), registry, {}).pkg;
    if (!pkg) continue;
    takenIds.set(pkg.manifest.id, d);
    for (const a of pkg.agents) takenAgents.add(a.id);
  }
}
const target = join(base, name);
if (existsSync(target)) fail(`${target} はもうあります。新しい版なら、そのフォルダを直して版を上げてください。別のクルーなら --name で別の名前にしてください`);
if (takenIds.has(id)) fail(`ID（${id}）は ${takenIds.get(id)} と重なっています。--id で別の ID にしてください`);

const r = checkCrewSubmission(files, registry, { takenAgents });
if (!r.pkg || r.problems.length > 0) fail(`確かめが通りません\n    ${r.problems.join('\n    ')}`);
for (const [path, bytes] of files) {
  const out = join(target, path);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, bytes);
}
console.log(`${green('✓')} ${r.pkg.manifest.name}（${id} ${r.pkg.manifest.version}）を ${target} に置きました`);
const flags = crewFlagLines(r.flags);
if (flags.length > 0) {
  console.log(yellow('インジェクションの印があります。中身を読んで確かめてから push してください:'));
  for (const f of flags) console.log(`    ${yellow('⚠')} ${f}`);
}
console.log(template
  ? `次に: 中身を読んで、git add extensions/templates/${name} && git commit -s（次の版で配ります）`
  : `次に: 中身を読んで、cd ${repo} && git add crews/${name} && git commit -s -m "クルー「${r.pkg.manifest.name}」を載せる" && git push（目録は Actions が作り直します）`);
