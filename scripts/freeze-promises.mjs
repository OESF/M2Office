/**
 * @file 1.x の間に壊さないと約束したものの、いまの形を写して残す（リリース規定 第3.2節、ADR-0224）。
 *
 * 写すもの（`docs/promises/v1/`）:
 *   - `m2office-apps.openapi.yaml` 外部のアプリの API の定義
 *   - `tools.json` クルーに開いている道具の引数と返すもの
 *   - `crews/*.m2ext` 見本のクルー（もうあるものは書き換えない）
 *
 * 使い方: `npm run promises:freeze`（2 桁目か 1 桁目が上がるリリースで流す。足したものも、出した版から約束に入る）
 *
 * @remarks
 * 前の写しと比べ、壊れているものがあれば書き換えずに止まる。1.0.0 を出す前だけは、`--force` で書き換えられる。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILTIN_TOOLS, packExtension, readExtensionDir } from '../packages/core/src/index.ts';
import { brokenApi, brokenTools, readYaml, toolShapes } from './promises-lib.mjs';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'docs/promises/v1');
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const force = process.argv.includes('--force');
if (force && !version.startsWith('0.')) {
  console.error('1.0.0 を出した後は --force を使えません。約束を壊すときは、リリース規定 第9章の手順で 1 桁目を上げます。');
  process.exit(2);
}

const api = readFileSync(join(ROOT, 'docs/api/m2office-apps.openapi.yaml'), 'utf8');
const tools = toolShapes(BUILTIN_TOOLS);
const at = (name) => join(OUT, name);
const problems = [
  ...(existsSync(at('m2office-apps.openapi.yaml')) ? brokenApi(readYaml(readFileSync(at('m2office-apps.openapi.yaml'), 'utf8')), readYaml(api)) : []),
  ...(existsSync(at('tools.json')) ? brokenTools(JSON.parse(readFileSync(at('tools.json'), 'utf8')), tools) : []),
];
if (problems.length && !force) {
  console.error(`約束したものが壊れているため、写しを書き換えません:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

mkdirSync(at('crews'), { recursive: true });
writeFileSync(at('m2office-apps.openapi.yaml'), api);
writeFileSync(at('tools.json'), `{\n${Object.entries(tools).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n}\n`);
const samples = join(ROOT, 'examples/extensions');
let added = 0;
for (const name of readdirSync(samples, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
  const { data } = await packExtension(readExtensionDir(join(samples, name)));
  try {
    writeFileSync(at(`crews/${name}.m2ext`), data, { flag: force ? 'w' : 'wx' });
    added++;
  } catch (error) {
    // もうある写しは、出した版の形のまま残す
    if (error.code !== 'EEXIST') throw error;
  }
}
console.log(`約束の写しを残しました（v${version}。道具 ${Object.keys(tools).length}・クルー ${added} 件を書き出し）`);
