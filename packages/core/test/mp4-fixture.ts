/**
 * @file 中身の無い、小さな MP4 の入れ物を作る（単体テスト用）。形・長さ・縦横を読むテストと、AI の動画を受け取るテストが使う。
 */

const box = (type: string, ...parts: Uint8Array[]) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};
/**
 * MP4 の入れ物を作る。
 *
 * @param moovLast 記録（moov）を、中身の後ろに置くか
 */
export const mp4 = (codec = 'avc1', w = 1280, h = 720, ms = 5000, moovLast = false) => {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(ms, 16);
  const soun = Buffer.alloc(24); soun.write('soun', 8, 'latin1');
  const vide = Buffer.alloc(24); vide.write('vide', 8, 'latin1');
  const entry = (w2: number, h2: number) => { const e = Buffer.alloc(78); e.writeUInt16BE(w2, 24); e.writeUInt16BE(h2, 26); return e; };
  const stsd = (c: string, w2: number, h2: number) => Buffer.concat([Buffer.alloc(4), Buffer.from([0, 0, 0, 1]), box(c, entry(w2, h2))]);
  // 音の箱（mp4a）を先に置き、映像の箱だけを見ることを確かめる
  const audio = box('trak', box('mdia', box('hdlr', soun), box('minf', box('stbl', box('stsd', stsd('mp4a', 0, 0))))));
  const video = box('trak', box('mdia', box('hdlr', vide), box('minf', box('stbl', box('stsd', stsd(codec, w, h))))));
  const moov = box('moov', box('mvhd', mvhd), audio, video);
  const ftyp = box('ftyp', Buffer.from('isom\0\0\0\0isomavc1', 'latin1'));
  const mdat = box('mdat', Buffer.alloc(256));
  return moovLast ? Buffer.concat([ftyp, mdat, moov]) : Buffer.concat([ftyp, moov, mdat]);
};
