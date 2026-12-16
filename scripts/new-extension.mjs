/**
 * @file 拡張機能の書き始めのフォルダを作る（仕様書 第54.8.1節）。
 *
 * 使い方:
 *   npm run ext:new -- ../my-extensions/visitor-desk                      # 業務だけ（SKILL.md・HELP.md・評価のケース）
 *   npm run ext:new -- ../my-extensions/visitor-desk --kind ledger        # 表のある台帳（表も入れる）
 *   npm run ext:new -- ../my-extensions/visitor-desk --id jp.example.visitor-desk
 *
 * フォルダの名前が拡張機能の名前になる。すでにあるフォルダには書かない。作ったあと、そのまま確かめを通す。
 * 道は、npm を動かした場所から数える。
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { BUILTIN_TOOLS, OFFICIAL_AGENTS, SCAFFOLD_KINDS, ToolRegistry, loadExtension, scaffoldExtension } from '../packages/core/src/index.ts';

const argv = process.argv.slice(2);
const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const target = argv.find((a, i) => !a.startsWith('--') && !['--kind', '--id'].includes(argv[i - 1] ?? ''));
if (!target) {
  console.error(`使い方: npm run ext:new -- <作るフォルダ> [--kind ${SCAFFOLD_KINDS.join('|')}] [--id 拡張機能の ID]`);
  process.exit(2);
}
// npm run は動かした場所（INIT_CWD）から数える
const dir = resolve(process.env.INIT_CWD ?? process.cwd(), target);
if (existsSync(dir)) {
  console.error(`\x1b[31m✗\x1b[0m すでにあるので書きません: ${dir}`);
  process.exit(1);
}
const made = scaffoldExtension({ name: basename(dir), kind: opt('--kind'), id: opt('--id') });
if (!made.ok) {
  console.error(`\x1b[31m✗\x1b[0m ${made.reason}`);
  process.exit(1);
}
for (const [path, body] of made.files) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), body);
}

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const { pkg, problems } = loadExtension(dir, registry, { takenAgents: OFFICIAL_AGENTS.map((a) => a.id) });
if (!pkg || problems.length > 0) {
  console.error(`\x1b[31m✗\x1b[0m 作ったファイルが確かめを通りません（M2Office の不具合です）\n    ${problems.join('\n    ')}`);
  process.exit(1);
}
console.log(`\x1b[32m✓\x1b[0m ${dir}（${made.id}）`);
for (const path of made.files.keys()) console.log(`    ${path}`);
console.log('');
console.log('次にすること:');
console.log('  1. 「（…）」の所を書き換える（開発者マニュアル 第3章・第8章）');
console.log(`  2. npm run ext:validate ${target}`);
console.log(`  3. npm run ext:try -- ${target} --watch    # 開いたブラウザーで画面を見ながら直す`);
console.log(`  4. npm run ext:try -- ${target} --yes      # 評価のケースを流して確かめる`);
