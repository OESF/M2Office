/**
 * @file 動画 1 本を描く仕事の中身と、別のプロセスでの実行（仕様書 第64.13節）。
 *
 * 1 コマずつ描く処理は CPU を使い続けるので、ワーカーとは別のプロセスで、1 度に 1 本だけ動かす（第20.4.6節の順番待ち）。
 * 渡すのは、M2Office が作った絵と音・形を確かめた写真と曲だけ。作業の置き場は、終わったら消す。
 */

import { fork } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MediaScript } from '@m2office/shared';
import type { FfmpegInfo } from '../../media/compose.js';
import { heavyTurn } from '../../media/turn.js';
import type { MediaTimeline } from './timeline.js';

/** 描く仕事。`B` は、絵と音の持ち方（渡すときは中身、別のプロセスではファイルの道）。 */
export interface MovieJob<B = Uint8Array> {
  size: { w: number; h: number };
  script: MediaScript;
  timeline: MediaTimeline;
  /** 会社の主の色と差し色 */
  primary: string;
  accent: string | null;
  logo: B | null;
  /** 場面ごとの絵と写真（PNG か JPEG） */
  pictures: B[][];
  /** 場面ごとの読み上げ（WAV）。読まない場面は `null` */
  speech: (B | null)[];
  /** 曲と効果音。`loop` は短い曲を繰り返すか（会社の曲） */
  music: { data: B; format: 'wav' | 'mp3'; loop: boolean } | null;
  /** 場面ごとの、作る人のパソコンで描いた映像（MP4）。無ければ簡略版で描く */
  clips: (B | null)[];
  /** 場面ごとの、AI の動画（MP4）。`movie` の場面だけ */
  films: (B | null)[];
  /** 場面ごとに、絵か動画の隅に「イメージ」と出すか */
  marks: boolean[];
}

/** 別のプロセスに渡す形。 */
export interface MovieOrder extends MovieJob<string> { ffmpeg: FfmpegInfo; dir: string; out: string; poster: string }

/** 描き終わるまでの上限。暴走を止めるためのもので、60 秒の動画でも余る大きさにする。 */
const TIMEOUT_MS = 30 * 60_000;

/**
 * 別のプロセスで動かす部品。開発とテストではソースのまま、本番ではまとめたもの（`server/worker.js` の隣の `server/child.js`）が動く。
 * 本番の組み立てに入れるのは `scripts/release-server.mjs`。
 */
const CHILD = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './child.ts' : './child.js', import.meta.url));

/**
 * 動画を 1 本描く。
 *
 * @param onProgress 進み具合（0〜1）
 * @returns MP4 と、一覧に出す 1 コマ（PNG）
 * @throws 描けなかったとき（理由を添える）
 */
export async function renderMovie(job: MovieJob, ffmpeg: FfmpegInfo, onProgress?: (k: number) => void): Promise<{ mp4: Uint8Array; poster: Uint8Array }> {
  return heavyTurn(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'm2o-movie-'));
    try {
      let seq = 0;
      const put = async (b: Uint8Array | null): Promise<string | null> => { if (!b) return null; const p = join(dir, `in-${seq++}`); await writeFile(p, b); return p; };
      const all = (list: (Uint8Array | null)[]) => Promise.all(list.map(put));
      const order: MovieOrder = {
        ...job, logo: await put(job.logo), pictures: await Promise.all(job.pictures.map(async (x) => (await all(x)) as string[])), speech: await all(job.speech), clips: await all(job.clips), films: await all(job.films),
        music: job.music ? { ...job.music, data: (await put(job.music.data))! } : null, ffmpeg, dir, out: join(dir, 'out.mp4'), poster: join(dir, 'poster.png'),
      };
      const file = join(dir, 'order.json');
      await writeFile(file, JSON.stringify(order));
      await new Promise<void>((resolve, reject) => {
        const p = fork(CHILD, [file], {
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: CHILD.endsWith('.ts') ? ['--import', 'tsx'] : [],
          // 鍵やデータベースの接続先を渡さない（描くだけなので要らない）。M2O_APP_ROOT は、本番で字のファイルを読む場所
          env: Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'NODE_ENV', 'M2O_APP_ROOT', 'MEDIA_VIDEO_TEST_ZOOM'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []))),
        });
        let err = '';
        p.stderr!.on('data', (d: Buffer) => { if (err.length < 20_000) err += d.toString(); });
        const timer = setTimeout(() => p.kill('SIGKILL'), TIMEOUT_MS);
        p.on('message', (m) => { if (typeof m === 'number') onProgress?.(m); });
        p.on('error', (e) => { clearTimeout(timer); reject(e); });
        p.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else {
            const lines = err.trim().split('\n');
            // 止まった理由の行。無ければ終わりの 3 行
            const why = (lines.find((x) => /^\w*Error\b/.test(x)) ?? lines.slice(-3).join(' ')).slice(0, 300);
            reject(new Error(`動画を描けませんでした（${code === null ? '時間がかかりすぎました' : why || `終了コード ${code}`}）`));
          }
        });
      });
      return { mp4: new Uint8Array(await readFile(order.out)), poster: new Uint8Array(await readFile(order.poster)) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
