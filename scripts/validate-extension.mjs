/**
 * @file 拡張機能を検証する。API が読み込み・取り込みの時点で行うのと同じ検証を、導入の前に手元で行う。
 *
 * 使い方:
 *   npm run ext:validate                                  # extensions/ の下をすべて（ひな形の extensions/templates/ の下も）
 *   npm run ext:validate extensions/hello-world           # 指定したディレクトリだけ
 *   npm run ext:validate dist/extensions/foo-1.0.0.m2ext  # 作ったファイル
 *
 * 問題があれば一覧を出して終了コード 1 で終わる。
 *
 * @see 仕様書 第12.9.2節 読み込み時の検証
 * @see 仕様書 第12.10.2節 ファイルの形式
 * @see 開発者マニュアル docs/developer/06-validate-and-install.md
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  BUILTIN_TOOLS, OFFICIAL_AGENTS, ToolRegistry, loadExtension, loadExtensionFiles, unpackExtension,
} from '../packages/core/src/index.ts';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

const root = join(import.meta.dirname, '..', 'extensions');
/** ディレクトリの下のフォルダ（`.` で始まるものを除く）。 */
const dirsIn = (d) => readdirSync(d).filter((n) => !n.startsWith('.')).map((n) => join(d, n)).filter((x) => statSync(x).isDirectory());
// 公式のひな形（extensions/templates/。仕様書 第50.19.10節）は、その下の 1 つずつを拡張機能として確かめる
const targets = process.argv.slice(2).length > 0
  ? process.argv.slice(2).map((d) => resolve(process.env.INIT_CWD ?? process.cwd(), d))
  : dirsIn(root).flatMap((d) => (d === join(root, 'templates') ? dirsIn(d) : [d]));

const takenAgents = new Set(OFFICIAL_AGENTS.map((a) => a.id));
const takenConnectors = new Set();
let failed = 0;
for (const target of targets) {
  let result;
  if (statSync(target).isDirectory()) {
    result = loadExtension(target, registry, { takenAgents, takenConnectors });
  } else {
    const unpacked = await unpackExtension(new Uint8Array(readFileSync(target)));
    result = unpacked.problems.length > 0
      ? { pkg: null, problems: unpacked.problems }
      : loadExtensionFiles(unpacked.files, registry, { takenAgents, takenConnectors });
  }
  const { pkg, problems } = result;
  if (!pkg || problems.length > 0) {
    failed += 1;
    console.log(`\x1b[31m✗\x1b[0m ${target}`);
    for (const p of problems) console.log(`    ${p}`);
    continue;
  }
  console.log(`\x1b[32m✓\x1b[0m ${pkg.manifest.name}（${pkg.manifest.id} ${pkg.manifest.version}）`);
  // スキルの形式で除いたファイル（プログラムなど。仕様書 第12.12.4節）
  for (const n of result.notices ?? []) console.log(`    \x1b[33m注意\x1b[0m: ${n}`);
  for (const c of pkg.connectors) {
    console.log(`    コネクタ ${c.id}: ${c.url}（認証 ${c.auth.type}）`);
    for (const t of c.tools) console.log(`      ツール ${c.id}.${t.name}=${t.risk}`);
  }
  // 表の道具（x.{拡張機能}.{表}.{操作}）は、読み込んだときに作るので、ここでは「表の道具」と出す（第50.4節）
  const risk = (name) => registry.get(name)?.risk
    ?? pkg.connectors.flatMap((c) => c.tools.map((t) => [`${c.id}.${t.name}`, t.risk])).find(([n]) => n === name)?.[1]
    ?? (name.startsWith('x.') ? '表の道具' : '不明');
  for (const a of pkg.agents) {
    const withStub = (a.evals ?? []).filter((e) => e.stub).length;
    console.log(`    業務エージェント ${a.id}: ${a.steps.length} ステップ、ツール ${a.tools.map((t) => `${t}=${risk(t)}`).join(', ')}`);
    console.log(`    評価のケース ${(a.evals ?? []).length} 件${withStub > 0 ? `（うち自動テスト用の見本の応答つき ${withStub} 件）` : ''}`);
    // 評価のケースは手元では求めないが、注意を出す（コミュニティに出すときは必須。仕様書 第54.8.1節）
    if ((a.evals ?? []).length === 0) console.log('    \x1b[33m注意\x1b[0m: 評価のケース（evals/*.json）がありません。npm run ext:try で試すときと、コミュニティに出すときに要ります');
  }
  for (const a of pkg.agents) takenAgents.add(a.id);
  for (const c of pkg.connectors) takenConnectors.add(c.id);
}
process.exit(failed > 0 ? 1 : 0);
