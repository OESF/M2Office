/**
 * @file 本番の組み立て（仕様書 第20.4.5節）の確かめ。まとめた形のまま、別のプロセスで動画を描けること。
 *
 * 開発とほかのテストはソースのまま動くので、組み立てに部品を入れ忘れても気づけない。ここだけは、まとめたものを動かす。
 */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ffmpegInfo } from '../src/media/compose.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { SERVER_ENTRIES, bundleServer } = await import(new URL('../../../scripts/release-server.mjs', import.meta.url).href) as {
  SERVER_ENTRIES: [string, string][]; bundleServer: (entry: string, outfile: string, external: Iterable<string>) => Promise<void>;
};

test('本番の組み立て: まとめた形のまま、別のプロセスで動画を描ける', { skip: !(await ffmpegInfo()) && 'ffmpeg がありません' }, async () => {
  const child = SERVER_ENTRIES.find(([name]) => name === 'child');
  assert.ok(child, '動画を描く部品が、組み立てに入っていない');
  // 外のパッケージを見つけられるよう、リポジトリの中に作る。相対の道がたまたまリポジトリの根に当たらない深さ（app/server）に置く
  await mkdir(join(root, '.data'), { recursive: true });
  const dir = await mkdtemp(join(root, '.data', 'release-test-'));
  try {
    const entry = join(dir, 'entry.ts');
    await writeFile(entry, `
      import { writeFileSync } from 'node:fs';
      import { EMPTY_MEDIA_SCENE } from ${JSON.stringify(join(root, 'packages/shared/src/index.ts'))};
      import { ffmpegInfo } from ${JSON.stringify(join(root, 'packages/core/src/media/compose.ts'))};
      import { renderMovie } from ${JSON.stringify(join(root, 'packages/core/src/media-studio/motion/job.ts'))};
      const script = { seconds: 15, energy: 'normal', beat: 'light', voice: null, track: null, transitions: ['bands'], scenes: [{ ...EMPTY_MEDIA_SCENE, kind: 'title', head: '見本' }] };
      const r = await renderMovie({ size: { w: 640, h: 360 }, script, timeline: { starts: [0], durations: [1], speech: [null], total: 1, beat: 0.5 }, primary: '#1f5f8b', accent: null, logo: null,
        pictures: [[]], speech: [null], music: null, clips: [null], films: [null], marks: [false] }, await ffmpegInfo());
      writeFileSync(process.argv[2], r.mp4);
    `);
    const deps = ['shared', 'core'].map(async (p) => Object.keys((JSON.parse(await readFile(join(root, `packages/${p}/package.json`), 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {}));
    const external = (await Promise.all(deps)).flat().filter((x) => !x.startsWith('@m2office/'));
    await bundleServer(entry, join(dir, 'app', 'server', 'worker.js'), external);
    await bundleServer(join(root, child[1]), join(dir, 'app', 'server', 'child.js'), external);
    const out = join(dir, 'out.mp4');
    await promisify(execFile)(process.execPath, [join(dir, 'app', 'server', 'worker.js'), out], { env: { PATH: process.env['PATH'], HOME: process.env['HOME'], ...(process.env['FFMPEG_PATH'] ? { FFMPEG_PATH: process.env['FFMPEG_PATH'] } : {}), M2O_APP_ROOT: root } });
    assert.equal((await readFile(out)).subarray(4, 8).toString('latin1'), 'ftyp');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
