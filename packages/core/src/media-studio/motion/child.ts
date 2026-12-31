/**
 * @file 動画を描く別のプロセスの本体（仕様書 第64.13節）。`job.ts` から動かし、引数に仕事のファイルを受け取る。
 *
 * 1 コマずつ SVG を組み、画素にして ffmpeg へそのまま流す。ffmpeg は、読み上げと曲を合わせて MP4 にする。
 */

import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEDIA_FPS } from '@m2office/shared';
import { Resvg } from '@resvg/resvg-js';
import { photoOrientation } from '../../expenses/receipt.js';
import { imageSize } from '../../signage/image-size.js';
import { orientMatrix } from '../compose.js';
import { movieFrame, tonesOf, type MotionMovie } from './frame.js';
import { Glyphs } from './glyphs.js';
import type { MovieOrder } from './job.js';
import { paletteOf } from './palette.js';
import type { MotionPicture } from './scenes.js';

const FPS = MEDIA_FPS;
const rasterize = (svg: string) => new Resvg(svg, { font: { loadSystemFonts: false } }).render();

/** ffmpeg を動かして、終わるまで待つ。 */
function ffmpeg(path: string, args: string[]): void {
  const r = spawnSync(path, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.status !== 0) throw new Error(r.stderr?.toString().slice(0, 300) || 'ffmpeg を動かせませんでした');
}

/** 絵を、向きを直して画面の大きさまで縮め、読み込みの速い形（JPEG）にする。読めなければ `null`。 */
function picture(o: MovieOrder, path: string, keepAlpha = false): MotionPicture | null {
  const bytes = readFileSync(path);
  const size = imageSize(bytes);
  if (!size) return null;
  const turn = photoOrientation(bytes);
  const [w, h] = turn >= 5 ? [size.height, size.width] : [size.width, size.height];
  // 動かして寄るぶん、画面より少し大きく残す
  const k = Math.min(1, Math.max((o.size.w * 1.18) / w, (o.size.h * 1.18) / h));
  const [W, H] = [Math.max(2, Math.round((w * k) / 2) * 2), Math.max(2, Math.round((h * k) / 2) * 2)];
  const png = rasterize(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${keepAlpha ? '' : `<rect width="${W}" height="${H}" fill="#fff"/>`}<g transform="scale(${W / w} ${H / h})${orientMatrix(turn, size.width, size.height)}"><image href="data:${size.mime};base64,${bytes.toString('base64')}" width="${size.width}" height="${size.height}"/></g></svg>`).asPng();
  if (keepAlpha) return { href: `data:image/png;base64,${png.toString('base64')}`, w: W, h: H };
  writeFileSync(`${path}.png`, png);
  ffmpeg(o.ffmpeg.path, ['-f', 'image2', '-i', `${path}.png`, '-q:v', '2', '-f', 'mjpeg', `${path}.jpg`]);
  return { href: `data:image/jpeg;base64,${readFileSync(`${path}.jpg`).toString('base64')}`, w: W, h: H };
}

/** 作る人のパソコンで描いた映像を、1 コマずつの絵に分ける。 */
function clipFrames(o: MovieOrder, path: string, i: number): (t: number) => string | null {
  const dir = join(o.dir, `clip-${i}`);
  mkdirSync(dir);
  // 映像（BT.709）と写真（BT.601）では、色の持ち方の決まりが違う。読み替えないと、赤が紫に寄る
  ffmpeg(o.ffmpeg.path, ['-f', 'mp4', '-i', path, '-an', '-vf', `fps=${FPS},scale=${o.size.w}:${o.size.h}:in_color_matrix=bt709:out_color_matrix=bt601:out_range=pc,format=yuvj420p`, '-q:v', '2', join(dir, '%05d.jpg')]);
  let last: string | null = null;
  return (t) => {
    const f = join(dir, `${String(Math.floor(t * FPS + 1e-6) + 1).padStart(5, '0')}.jpg`);
    // 場面の切り替えの間は、最後のコマを残す
    if (existsSync(f)) last = `data:image/jpeg;base64,${readFileSync(f).toString('base64')}`;
    return last;
  };
}

/** 音の入力と、混ぜ方。読み上げの間は、曲を小さくする。 */
export function audioArgs(o: Pick<MovieOrder, 'speech' | 'music' | 'timeline'>): { inputs: string[]; filter: string } {
  const inputs: string[] = [];
  const f: string[] = [];
  const total = o.timeline.total;
  let n = 1;
  const said: string[] = [];
  o.speech.forEach((p, i) => {
    const at = o.timeline.speech[i];
    if (!p || at === null || at === undefined) return;
    inputs.push('-f', 'wav', '-i', p);
    f.push(`[${n}:a]aresample=48000,aformat=channel_layouts=mono,adelay=${Math.round(at * 1000)}:all=1[a${n}]`);
    said.push(`[a${n}]`);
    n++;
  });
  if (said.length) f.push(`${said.join('')}amix=inputs=${said.length}:normalize=0:duration=longest,apad,atrim=0:${total}[narr]`);
  if (o.music) {
    inputs.push(...(o.music.loop ? ['-stream_loop', '-1'] : []), '-f', o.music.format, '-i', o.music.data);
    const fade = o.music.loop ? `,afade=t=in:d=0.5,afade=t=out:st=${Math.max(0, total - 1.5)}:d=1.5` : '';
    f.push(`[${n}:a]aresample=48000,aformat=channel_layouts=mono,volume=${said.length ? 0.42 : 0.8},apad,atrim=0:${total}${fade}[mus]`);
  }
  if (said.length && o.music) f.push('[narr]asplit=2[na][nb]', '[mus][nb]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=420[low]', '[na][low]amix=inputs=2:normalize=0:duration=first[mix]');
  else if (said.length) f.push('[narr]anull[mix]');
  else if (o.music) f.push('[mus]anull[mix]');
  // 店の画面で聞こえる大きさにそろえる（声の大きさは、作るたびに違うため）
  if (f.length) f.push('[mix]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]');
  return { inputs, filter: f.join(';') };
}

async function main(file: string): Promise<void> {
  const o = JSON.parse(readFileSync(file, 'utf8')) as MovieOrder;
  const { w: W, h: H } = o.size;
  const tones = tonesOf(o.script.scenes);
  const movie: MotionMovie = {
    W, H, g: new Glyphs(), palette: paletteOf(o.primary, o.accent), energy: o.script.energy, beat: o.timeline.beat, logo: o.logo ? picture(o, o.logo, true) : null, mark: o.mark,
    transitions: o.script.transitions, timeline: o.timeline,
    scenes: o.script.scenes.map((scene, i) => {
      const clip = o.clips[i];
      return { scene, tone: tones[i]!, pictures: (o.pictures[i] ?? []).map((p) => picture(o, p)).filter((p): p is MotionPicture => p !== null), ...(clip ? { backdrop: clipFrames(o, clip, i) } : {}) };
    }),
  };
  // 一覧に出す 1 コマは、最初の場面の字が出そろった所にする
  writeFileSync(o.poster, rasterize(movieFrame(movie, Math.min(2.2, o.timeline.durations[0]! * 0.8))).asPng());
  const audio = audioArgs(o);
  const enc = o.ffmpeg.encoder === 'libx264' ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'] : ['-c:v', o.ffmpeg.encoder, '-b:v', '8M'];
  const ff = spawn(o.ffmpeg.path, [
    '-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', 'pipe:0', ...audio.inputs,
    ...(audio.filter ? ['-filter_complex', audio.filter, '-map', '0:v', '-map', '[aout]', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000'] : ['-an']),
    ...enc, '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-movflags', '+faststart', '-t', String(o.timeline.total), o.out,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  ff.stderr.on('data', (d: Buffer) => { if (err.length < 10_000) err += d.toString(); });
  const closed = once(ff, 'close') as Promise<[number | null]>;
  // 途中で ffmpeg が止まったら、書き込みの失敗ではなく、ffmpeg の理由を伝える
  let broken = false;
  ff.stdin.on('error', () => { broken = true; });
  const frames = Math.round(o.timeline.total * FPS);
  for (let n = 0; n < frames && !broken; n++) {
    const px = rasterize(movieFrame(movie, n / FPS)).pixels;
    if (!ff.stdin.write(px)) await Promise.race([once(ff.stdin, 'drain'), closed]);
    if (n % FPS === 0) process.send?.(n / frames);
  }
  ff.stdin.end();
  const [code] = await closed;
  if (code !== 0) throw new Error(err.trim() || `ffmpeg ${code}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2]) {
  main(process.argv[2]).then(() => process.exit(0), (e: unknown) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });
}
