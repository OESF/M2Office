/**
 * @file ZIP を、全体を記憶に載せずに流しながら作る。4 GB を超えるファイルや全体にも対応する（ZIP64）。
 *
 * 会社の持ち出しは、録音や動画を含めて数 GB になりうる。JSZip は全体を記憶の上で組み立てるため、小さなサーバーでは使えない。
 *
 * @see 仕様書 第23.3.3節
 */

import { crc32 } from 'node:zlib';

/** ZIP に入れる 1 つのファイル。 */
export interface ZipEntry {
  /** ZIP の中の道筋（`/` で区切る）。 */
  path: string;
  /** 中身の大きさ（バイト）。流した中身と違えば例外にする。 */
  size: number;
  body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
}

const U32 = 0xffffffff;
const U16 = 0xffff;
/** 名前が UTF-8 であること（bit 11）と、中身の確かめの値を後ろに書くこと（bit 3）。 */
const FLAGS = 0x0808;
/** 開くのに要る版。ふつうは 2.0、4 GB を超えるときだけ ZIP64 の 4.5（古い展開のソフトが ZIP64 を開けないことがあるため、要るときだけ使う）。 */
const version = (big: boolean) => (big ? 45 : 20);

interface Done { name: Buffer; crc: number; size: number; offset: number }

/** DOS の形の日時（日本時間）。 */
function dosTime(at: Date): { time: number; date: number } {
  const d = new Date(at.getTime() + 9 * 3_600_000);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: (Math.max(0, d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

/**
 * ZIP を少しずつ作って返す。中身は縮めない（画像・動画・PDF がほとんどを占め、縮めても小さくならないため）。
 *
 * @param entries 入れるファイル。前のファイルを流し終えてから次を取り出す
 * @param now ファイルの日時
 */
export async function* zipStream(entries: AsyncIterable<ZipEntry>, now: Date): AsyncGenerator<Uint8Array> {
  const { time, date } = dosTime(now);
  const done: Done[] = [];
  let at = 0;
  for await (const e of entries) {
    const name = Buffer.from(e.path, 'utf8');
    const offset = at;
    const big = e.size >= U32;
    const extra = Buffer.alloc(big ? 20 : 0);
    if (big) {
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(16, 2);
    }
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(version(big), 4);
    head.writeUInt16LE(FLAGS, 6);
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt32LE(big ? U32 : 0, 18);
    head.writeUInt32LE(big ? U32 : 0, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(extra.length, 28);
    yield Buffer.concat([head, name, extra]);
    let crc = 0;
    let size = 0;
    for await (const chunk of e.body) {
      if (chunk.length === 0) continue;
      crc = crc32(chunk, crc);
      size += chunk.length;
      yield chunk;
    }
    if (size !== e.size) throw new Error(`書き出すファイルの大きさが変わりました（${e.size} → ${size} バイト）`);
    const tail = Buffer.alloc(big ? 24 : 16);
    tail.writeUInt32LE(0x08074b50, 0);
    tail.writeUInt32LE(crc, 4);
    if (big) {
      tail.writeBigUInt64LE(BigInt(size), 8);
      tail.writeBigUInt64LE(BigInt(size), 16);
    } else {
      tail.writeUInt32LE(size, 8);
      tail.writeUInt32LE(size, 12);
    }
    yield tail;
    done.push({ name, crc, size, offset });
    at = offset + head.length + name.length + extra.length + size + tail.length;
  }
  const start = at;
  for (const d of done) {
    const wide = [...(d.size >= U32 ? [d.size, d.size] : []), ...(d.offset >= U32 ? [d.offset] : [])];
    const extra = Buffer.alloc(wide.length ? 4 + wide.length * 8 : 0);
    if (wide.length) {
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(wide.length * 8, 2);
      wide.forEach((n, i) => extra.writeBigUInt64LE(BigInt(n), 4 + i * 8));
    }
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(version(wide.length > 0), 4);
    c.writeUInt16LE(version(wide.length > 0), 6);
    c.writeUInt16LE(FLAGS, 8);
    c.writeUInt16LE(time, 12);
    c.writeUInt16LE(date, 14);
    c.writeUInt32LE(d.crc, 16);
    c.writeUInt32LE(Math.min(d.size, U32), 20);
    c.writeUInt32LE(Math.min(d.size, U32), 24);
    c.writeUInt16LE(d.name.length, 28);
    c.writeUInt16LE(extra.length, 30);
    c.writeUInt32LE(Math.min(d.offset, U32), 42);
    yield Buffer.concat([c, d.name, extra]);
    at += c.length + d.name.length + extra.length;
  }
  if (done.length >= U16 || at >= U32) {
    const z = Buffer.alloc(56 + 20);
    z.writeUInt32LE(0x06064b50, 0);
    z.writeBigUInt64LE(44n, 4);
    z.writeUInt16LE(version(true), 12);
    z.writeUInt16LE(version(true), 14);
    z.writeBigUInt64LE(BigInt(done.length), 24);
    z.writeBigUInt64LE(BigInt(done.length), 32);
    z.writeBigUInt64LE(BigInt(at - start), 40);
    z.writeBigUInt64LE(BigInt(start), 48);
    z.writeUInt32LE(0x07064b50, 56);
    z.writeBigUInt64LE(BigInt(at), 64);
    z.writeUInt32LE(1, 72);
    yield z;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(done.length, U16), 8);
  end.writeUInt16LE(Math.min(done.length, U16), 10);
  end.writeUInt32LE(Math.min(at - start, U32), 12);
  end.writeUInt32LE(Math.min(start, U32), 16);
  yield end;
}
