/**
 * @file 公式のファイルを、数と文字の並びにそろえる（仕様書 第59.12.5節、ADR-0200）。
 *
 * Excel（新しい形式と古い形式）はマスの並びに、PDF は文字にする。結合したマスは、左上のマスだけに値を置く
 * （同じ数を 2 度読まないため）。ここでは意味を読まない。意味は表ごとの読み取り（withholding・bonus・kenpo・employment）が決める。
 */

import { plainText } from '@m2office/shared';
import ExcelJS from 'exceljs';
import { readXls } from './xls.js';

/** マス 1 つ。 */
export type Cell = string | number | null;

/** シート 1 枚。 */
export interface Grid { name: string; rows: Cell[][] }

/** 読むシートと行の歯止め。 */
const MAX_SHEETS = 100;
const MAX_ROWS = 5_000;

const cellOf = (v: ExcelJS.CellValue): Cell => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'object' && 'richText' in v) return v.richText.map((r) => r.text).join('');
  if (typeof v === 'object' && 'result' in v) return cellOf(v.result as ExcelJS.CellValue);
  return null;
};

/** Excel を読む（中身の頭の印で、新しい形式か古い形式かを決める）。 */
export async function readGrids(bytes: Uint8Array): Promise<Grid[]> {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return readXls(bytes);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  return wb.worksheets.slice(0, MAX_SHEETS).map((w) => {
    const rows: Cell[][] = [];
    w.eachRow({ includeEmpty: true }, (row, n) => {
      if (n > MAX_ROWS) return;
      const list: Cell[] = [];
      row.eachCell({ includeEmpty: true }, (c, i) => { list[i - 1] = c.master === c ? cellOf(c.value) : null; });
      rows[n - 1] = [...list].map((x) => x ?? null);
    });
    return { name: w.name, rows: [...rows].map((r) => r ?? []) };
  });
}

/** 数だけを取り出す。 */
export const numbersIn = (row: Cell[]): number[] => row.filter((c): c is number => typeof c === 'number');

/** 文字だけを列ごとに上からつなぐ（1 つの文が、同じ列の何行かに分かれているため）。空白は除き、全角の数字はそろえる。 */
export function columnTexts(g: Grid): string {
  const width = Math.max(0, ...g.rows.map((r) => r.length));
  return Array.from({ length: width }, (_, c) => plainText(g.rows.map((r) => (typeof r[c] === 'string' ? r[c] : '')).join(''))).join('\n');
}

/** PDF から取り出した文字の、目に見えない制御の文字を空白にする（字下げの印が数の前後に残ることがあるため）。改行は残す。 */
export const cleanText = (s: string): string => [...s].map((c) => (c !== '\n' && c < ' ' ? ' ' : c)).join('');

/** 「1,720,000」を数にする。 */
export const toNumber = (s: string): number => Number(s.replace(/,/g, ''));

/** 和暦の年（令和）を西暦にする。 */
export const reiwa = (n: string | number): number => 2018 + (n === '元' ? 1 : Number(n));

/** 率の端数（0.09849999…）を落とす。 */
export const tidyRate = (n: number): number => Math.round(n * 1e6) / 1e6;

/** 2 つの読み取りを突き合わせた結果。 */
export interface Comparison { count: number; differences: string[] }

/** 2 つのファイルから別々に読んだ値を、数 1 つずつ突き合わせる。形（行の数）が違うところも違いとする。 */
export function compareValues(a: unknown, b: unknown, path = ''): Comparison {
  if (typeof a === 'number' || typeof b === 'number' || a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    const same = Object.is(a, b);
    return { count: typeof a === 'number' ? 1 : 0, differences: same ? [] : [`${path}: ${String(a ?? '無し')} と ${String(b ?? '無し')}`] };
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const out: Comparison = { count: 0, differences: [] };
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    const r = compareValues(x[k], y[k], path ? `${path}.${k}` : k);
    out.count += r.count;
    out.differences.push(...r.differences);
  }
  return out;
}
