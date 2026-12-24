/**
 * @file 古い形式の Excel（`.xls`。BIFF8）から、マスの値だけを読む（仕様書 第59.12.5節、ADR-0200）。
 *
 * 国税庁は、賞与の算出率の表などをいまも `.xls` で公開している。使っている部品（exceljs）は新しい形式しか読めないので、
 * 数と文字を取り出すところだけをここに持つ。式は計算せず、保存されている結果を読む。書式・図・マクロは読まない。
 *
 * @remarks 公式のサイトから取ったファイルだけに使う。壊れたファイルで止まらなくならないよう、つながりをたどる回数を区画の数までにする
 */

import type { Cell, Grid } from './grid.js';

const END = 0xfffffffe;
const FREE = 0xffffffff;

/** 複合ファイル（OLE2）から、名前の付いた中身を 1 つ取り出す。 */
function stream(b: Buffer, names: string[]): Buffer {
  if (b.length < 512 || b.readUInt32LE(0) !== 0xe011cfd0) throw new Error('古い形式の Excel ではありません');
  const size = 1 << b.readUInt16LE(30);
  const mini = 1 << b.readUInt16LE(32);
  if (size < 128 || size > 65_536 || mini < 16 || mini > size) throw new Error('Excel のファイルが壊れています');
  const max = Math.ceil(b.length / size);
  const sector = (n: number) => b.subarray((n + 1) * size, (n + 2) * size);
  // 区画のつながりの表（FAT）の置き場。先頭の 109 個と、その続き
  const fatAt: number[] = [];
  for (let i = 0; i < 109; i += 1) fatAt.push(b.readUInt32LE(76 + i * 4));
  for (let next = b.readUInt32LE(68), n = 0; next < max && n < max; n += 1) {
    const s = sector(next);
    for (let i = 0; i + 8 <= s.length; i += 4) fatAt.push(s.readUInt32LE(i));
    next = s.readUInt32LE(s.length - 4);
  }
  const fat: number[] = [];
  for (const at of fatAt) if (at < max) { const s = sector(at); for (let i = 0; i + 4 <= s.length; i += 4) fat.push(s.readUInt32LE(i)); }
  const chain = (start: number, table: number[], read: (n: number) => Buffer): Buffer => {
    const out: Buffer[] = [];
    for (let n = start, i = 0; n < table.length && n !== END && n !== FREE; n = table[n]!, i += 1) {
      if (i > table.length) throw new Error('Excel のファイルが壊れています');
      out.push(read(n));
    }
    return Buffer.concat(out);
  };
  const dir = chain(b.readUInt32LE(48), fat, sector);
  const entries: { name: string; start: number; size: number; type: number }[] = [];
  for (let i = 0; i + 128 <= dir.length; i += 128) {
    const len = Math.min(64, dir.readUInt16LE(i + 64));
    entries.push({ name: dir.subarray(i, i + Math.max(0, len - 2)).toString('utf16le'), type: dir[i + 66]!, start: dir.readUInt32LE(i + 116), size: dir.readUInt32LE(i + 120) });
  }
  const hit = names.map((n) => entries.find((e) => e.name === n && e.type === 2)).find(Boolean);
  if (!hit) throw new Error('Excel の中身が見つかりません');
  if (hit.size >= b.readUInt32LE(56)) return chain(hit.start, fat, sector).subarray(0, hit.size);
  // 小さい中身は、根の中身を細かく区切った置き場にある
  const root = entries.find((e) => e.type === 5);
  if (!root) throw new Error('Excel のファイルが壊れています');
  const small = chain(root.start, fat, sector);
  const miniFatRaw = chain(b.readUInt32LE(60), fat, sector);
  const miniFat: number[] = [];
  for (let i = 0; i + 4 <= miniFatRaw.length; i += 4) miniFat.push(miniFatRaw.readUInt32LE(i));
  return chain(hit.start, miniFat, (n) => small.subarray(n * mini, (n + 1) * mini)).subarray(0, hit.size);
}

/** 記録 1 つ（種類と中身）。 */
interface Rec { type: number; data: Buffer; at: number }

/** 記録を前から順に読む。 */
function* records(b: Buffer, from = 0): Generator<Rec> {
  for (let at = from; at + 4 <= b.length;) {
    const type = b.readUInt16LE(at);
    const len = b.readUInt16LE(at + 2);
    yield { type, data: b.subarray(at + 4, at + 4 + len), at };
    at += 4 + len;
  }
}

/** 共通の文字の表（SST）。長い表は続きの記録に分かれ、文字の途中で分かれたときは、続きの頭に文字の幅の印が付く。 */
function sharedStrings(parts: Buffer[]): string[] {
  let p = 0;
  let i = 8;
  const left = () => (parts[p]?.length ?? 0) - i;
  const next = () => { p += 1; i = 0; if (p >= parts.length) throw new Error('Excel の文字の表が途中で切れています'); };
  const need = (n: number) => { if (left() < n) next(); if (left() < n) throw new Error('Excel の文字の表が途中で切れています'); };
  const skip = (n: number) => { for (let rest = n; rest > 0;) { if (left() === 0) next(); const k = Math.min(rest, left()); i += k; rest -= k; } };
  const total = parts[0]!.length >= 8 ? parts[0]!.readUInt32LE(4) : 0;
  const out: string[] = [];
  for (let n = 0; n < total; n += 1) {
    need(3);
    const chars = parts[p]!.readUInt16LE(i);
    let flags = parts[p]![i + 2]!;
    i += 3;
    let runs = 0;
    let ext = 0;
    if (flags & 8) { need(2); runs = parts[p]!.readUInt16LE(i); i += 2; }
    if (flags & 4) { need(4); ext = parts[p]!.readUInt32LE(i); i += 4; }
    let text = '';
    for (let rest = chars; rest > 0;) {
      if (left() === 0) { next(); flags = (flags & ~1) | (parts[p]![0]! & 1); i = 1; }
      const wide = flags & 1;
      const k = Math.min(rest, wide ? Math.floor(left() / 2) : left());
      if (k === 0) throw new Error('Excel の文字の表が途中で切れています');
      const raw = parts[p]!.subarray(i, i + k * (wide ? 2 : 1));
      text += raw.toString(wide ? 'utf16le' : 'latin1');
      i += raw.length;
      rest -= k;
    }
    skip(runs * 4 + ext);
    out.push(text);
  }
  return out;
}

/** 詰めて書かれた数（RK）。 */
function rk(v: number): number {
  let n: number;
  if (v & 2) n = v >> 2;
  else { const f = Buffer.alloc(8); f.writeInt32LE(v & ~3, 4); n = f.readDoubleLE(0); }
  return v & 1 ? n / 100 : n;
}

/** 文字（長さは 2 バイト）。 */
const label = (d: Buffer, at: number): string => {
  const n = d.readUInt16LE(at);
  return d[at + 2]! & 1 ? d.subarray(at + 3, at + 3 + n * 2).toString('utf16le') : d.subarray(at + 3, at + 3 + n).toString('latin1');
};

/**
 * `.xls` のシートを、マスの値の並びにする。
 *
 * @throws 古い形式の Excel でない・パスワードが付いている・壊れているとき
 */
export function readXls(bytes: Uint8Array): Grid[] {
  const book = stream(Buffer.from(bytes), ['Workbook']);
  const sheets: { name: string; at: number }[] = [];
  let strings: string[] = [];
  const all = [...records(book)];
  for (const [n, r] of all.entries()) {
    if (r.type === 0x2f) throw new Error('パスワードの付いた Excel です');
    if (r.type === 0x85 && r.data[5] === 0) {
      const len = r.data[6]!;
      sheets.push({ at: r.data.readUInt32LE(0), name: r.data[7]! & 1 ? r.data.subarray(8, 8 + len * 2).toString('utf16le') : r.data.subarray(8, 8 + len).toString('latin1') });
    }
    if (r.type === 0xfc) {
      const parts = [r.data];
      for (let k = n + 1; all[k]?.type === 0x3c; k += 1) parts.push(all[k]!.data);
      strings = sharedStrings(parts);
    }
    if (r.type === 0x0a) break;
  }
  return sheets.map((s) => {
    const rows: Cell[][] = [];
    const put = (row: number, col: number, v: Cell) => {
      if (row >= 5_000 || col >= 256) return;
      while (rows.length <= row) rows.push([]);
      const list = rows[row]!;
      while (list.length <= col) list.push(null);
      list[col] = v;
    };
    let depth = 0;
    let formula: [number, number] | null = null;
    for (const { type, data: d } of records(book, s.at)) {
      // 図などが途中に入れ子で入る
      if (type === 0x809) { depth += 1; continue; }
      if (type === 0x0a) { depth -= 1; if (depth <= 0) break; continue; }
      if (depth !== 1) continue;
      if (type === 0x203) put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6));
      else if (type === 0x27e) put(d.readUInt16LE(0), d.readUInt16LE(2), rk(d.readInt32LE(6)));
      else if (type === 0xbd) for (let i = 4, c = d.readUInt16LE(2); i + 6 <= d.length - 2; i += 6, c += 1) put(d.readUInt16LE(0), c, rk(d.readInt32LE(i + 2)));
      else if (type === 0xfd) put(d.readUInt16LE(0), d.readUInt16LE(2), strings[d.readUInt32LE(6)] ?? null);
      else if (type === 0x204) put(d.readUInt16LE(0), d.readUInt16LE(2), label(d, 6));
      else if (type === 0x06) {
        if (d.readUInt16LE(12) !== 0xffff) put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6));
        else if (d[6] === 0) formula = [d.readUInt16LE(0), d.readUInt16LE(2)];
      } else if (type === 0x207 && formula) { put(...formula, label(d, 0)); formula = null; }
    }
    return { name: s.name, rows };
  });
}
