/**
 * @file 本番の組み立てで、サーバーのプログラムを 1 つずつの JavaScript にまとめる部品（仕様書 第20.4.5節）。
 *
 * `scripts/build-release.mjs` と、組み立てた形のまま動くかを確かめるテスト（packages/core/test/release-server.test.ts）が使う。
 */

import { build } from 'esbuild';
import { join } from 'node:path';

/**
 * まとめるもの。名前（`server/<名前>.js`）と、入口のソース。
 *
 * `child` は、ワーカーが動画を描くときに別のプロセスで起動する。`worker.js` の隣に無いと、動画を 1 本も描けない
 * （packages/core/src/media-studio/motion/job.ts の `CHILD`）。別のプロセスで動かす部品を足したら、ここにも足す。
 */
export const SERVER_ENTRIES = [
  ['api', 'packages/api/src/index.ts'],
  ['worker', 'packages/worker/src/index.ts'],
  ['child', 'packages/core/src/media-studio/motion/child.ts'],
  ['ops', 'packages/api/src/ops/index.ts'],
  ['signup', 'packages/api/src/signup/index.ts'],
];

/**
 * 1 つの入口を、1 つの JavaScript にまとめる。社内のパッケージ（`@m2office/*`）は中に入れ、外のパッケージは入れない。
 *
 * @param {string} entry 入口のソース（絶対の道）
 * @param {string} outfile 書き出す先
 * @param {Iterable<string>} external 中に入れない外のパッケージの名前
 */
export async function bundleServer(entry, outfile, external) {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: true,
    external: [...external].flatMap((n) => [n, `${n}/*`]),
    // まとめた ESM の中で require を使う外のパッケージのため
    banner: { js: "import { createRequire as __m2oRequire } from 'node:module'; const require = __m2oRequire(import.meta.url);" },
    logLevel: 'warning',
  });
}

/** 組み立てる先 `out` の `server/` に、すべてをまとめる。 */
export async function bundleServers(root, out, external) {
  const names = [...external];
  for (const [name, entry] of SERVER_ENTRIES) await bundleServer(join(root, entry), join(out, 'server', `${name}.js`), names);
}
