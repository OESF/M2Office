/**
 * @file ブラウザーで描いた映像を、MP4 の入れ物に入れる（仕様書 第64.7.1節）。映像だけ・H.264・決まった速さのものに限る。
 *
 * ブラウザーの書き出しの部品（WebCodecs）は、圧縮したコマだけを返し、入れ物には入れない。要るのはこの形だけなので、外の部品を足さずに自分で書く。
 */

/** 圧縮したコマ 1 つ。 */
export interface Mp4Sample {
  data: Uint8Array;
  /** このコマだけで絵になるか */
  key: boolean;
}

/** 1 コマの長さの刻み。1 秒を `fps × TICK` に分ける。 */
const TICK = 1000;

const u16 = (...v: number[]) => v.flatMap((x) => [(x >>> 8) & 255, x & 255]);
const u32 = (...v: number[]) => v.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]);
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** いくつかの中身をつなぐ。 */
function join(parts: (Uint8Array | number[])[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const box = (type: string, ...parts: (Uint8Array | number[])[]) => { const body = join(parts); return join([u32(body.length + 8), text(type), body]); };
/** 回転も拡大もしない置き方。 */
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/**
 * MP4 にする。
 *
 * @param o.description WebCodecs が最初のコマに付ける、読み方の情報（avcC の中身）
 * @param o.samples 時刻の順に並んだコマ。どれも同じ長さとする
 */
export function writeMp4(o: { width: number; height: number; fps: number; description: Uint8Array; samples: Mp4Sample[] }): Uint8Array {
  const { width: w, height: h, samples } = o;
  const scale = o.fps * TICK;
  const length = samples.length * TICK;
  const ftyp = box('ftyp', text('isom'), u32(0x200), text('isomiso2avc1mp41'));
  const media = join(samples.map((s) => s.data));
  const keys = samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  // コマは 1 つのまとまりにして、入れ物の終わりに置く。始まりの位置は、前に置くものの大きさで決まる
  const moov = (offset: number) => box('moov',
    box('mvhd', u32(0, 0, 0, scale, length, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, u32(0, 0, 0, 0, 0, 0, 2)),
    box('trak',
      box('tkhd', u32(3, 0, 0, 1, 0, length, 0, 0), u16(0, 0, 0, 0), MATRIX, u32(w * 0x10000, h * 0x10000)),
      box('mdia',
        box('mdhd', u32(0, 0, 0, scale, length), u16(0x55c4, 0)),
        box('hdlr', u32(0, 0), text('vide'), u32(0, 0, 0), text('M2Office'), [0]),
        box('minf',
          box('vmhd', u32(1), u16(0, 0, 0, 0)),
          box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
          box('stbl',
            box('stsd', u32(0, 1), box('avc1', u32(0), u16(0, 1), u32(0, 0, 0, 0), u16(w, h), u32(0x480000, 0x480000, 0), u16(1), new Uint8Array(32), u16(0x18, 0xffff), box('avcC', o.description))),
            box('stts', u32(0, 1, samples.length, TICK)),
            box('stss', u32(0, keys.length, ...keys)),
            box('stsc', u32(0, 1, 1, samples.length, 1)),
            box('stsz', u32(0, 0, samples.length), u32(...samples.map((s) => s.data.length))),
            box('stco', u32(0, 1, offset)))))));
  const size = moov(0).length;
  return join([ftyp, moov(ftyp.length + size + 8), u32(media.length + 8), text('mdat'), media]);
}
