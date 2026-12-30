/**
 * @file Excel・CSV の読み書き。Shift_JIS の CSV を読み、CSV は BOM 付き UTF-8 で書く。
 *
 * @see 仕様書 第9.4.1節 文書を扱う共通ツール
 * @see ADR-0004 文書形式を扱うライブラリの選定
 */

import ExcelJS from 'exceljs';

/** 表として読んだ結果。値はすべて文字列・数値・真偽値・空（null）のいずれか。 */
export interface SheetData {
  sheets: string[];
  sheet: string;
  rows: (string | number | boolean | null)[][];
  totalRows: number;
  /** CSV のときの文字コード。Excel のときは `null`。 */
  encoding: 'utf-8' | 'shift_jis' | null;
}

/**
 * Excel（xlsx）または CSV を表として読む。
 *
 * @param bytes ファイルの中身
 * @param kind 形式
 * @param opts 読むシート（省略時は先頭）と最大行数
 * @throws {Error} シートが見つからない場合
 *
 * @remarks
 * 国内の銀行や会計ソフトが出す CSV は Shift_JIS のことが多い。
 * UTF-8 として読めなければ Shift_JIS として読み直す（文字化けを推測で直さない）。
 */
export async function readSheet(
  bytes: Uint8Array,
  kind: 'xlsx' | 'csv',
  opts: { sheet?: string; maxRows?: number } = {},
): Promise<SheetData> {
  const maxRows = opts.maxRows ?? 500;
  if (kind === 'csv') {
    const { text, encoding } = decodeText(bytes);
    const rows = parseCsv(text).map((r) => r.map(plainCell));
    return { sheets: ['CSV'], sheet: 'CSV', rows: rows.slice(0, maxRows), totalRows: rows.length, encoding };
  }

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  const names = wb.worksheets.map((w) => w.name);
  const ws = opts.sheet ? wb.getWorksheet(opts.sheet) : wb.worksheets[0];
  if (!ws) throw new Error(`シートが見つかりません: ${opts.sheet ?? '(先頭)'}`);
  const rows: SheetData['rows'] = [];
  ws.eachRow({ includeEmpty: true }, (row) => {
    const values = (row.values as ExcelJS.CellValue[]).slice(1); // 1 始まりのため先頭を捨てる
    rows.push(values.map(excelCell));
  });
  return { sheets: names, sheet: ws.name, rows: rows.slice(0, maxRows), totalRows: rows.length, encoding: null };
}

/**
 * 表を Excel（xlsx）または CSV にする。
 *
 * @remarks
 * CSV は BOM 付きの UTF-8 で出す。BOM が無いと、Excel で開いたときに日本語が化けるため。
 */
export async function renderSheet(
  title: string,
  columns: string[],
  rows: (string | number | boolean | null)[][],
  format: 'xlsx' | 'csv',
): Promise<Uint8Array> {
  if (format === 'csv') {
    const lines = [columns, ...rows].map((r) => r.map(csvEscape).join(','));
    return new TextEncoder().encode('﻿' + lines.join('\r\n') + '\r\n');
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(title.slice(0, 31) || 'Sheet1'); // シート名は 31 文字まで
  ws.addRow(columns).font = { bold: true };
  for (const r of rows) ws.addRow(r);
  ws.columns.forEach((c) => { c.width = 16; });
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/** いくつかの表を、1 つの Excel にまとめる（1 つの表が 1 枚のシート）。 */
export async function renderWorkbook(sheets: { title: string; columns: string[]; rows: (string | number | boolean | null)[][] }[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.title.slice(0, 31));
    ws.addRow(s.columns).font = { bold: true };
    for (const r of s.rows) ws.addRow(r);
    ws.columns.forEach((c, i) => { c.width = 16; if (s.rows.some((r) => typeof r[i] === 'number')) c.numFmt = '#,##0'; });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  }
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/** UTF-8 として読めなければ Shift_JIS として読む。先頭の BOM は取り除く。 */
export function decodeText(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'shift_jis' } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text: text.replace(/^﻿/, ''), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('shift_jis').decode(bytes), encoding: 'shift_jis' };
  }
}

/**
 * CSV を行と列に分ける（RFC 4180。引用符の中の改行・カンマ・二重引用符に対応）。
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

export function csvEscape(v: string | number | boolean | null): string {
  const s = v === null ? '' : typeof v === 'string' ? csvText(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * CSV に書く文字の値（区切りと引用の前）。式として動く値は {@link csvSafeText} で止め、
 * Excel が数や式に読み替えて崩す値は、文字として読ませる形（`="…"`）にする（仕様書 第9.4.1節。第 0.367.0 版）。
 *
 * 文字として読ませるのは、数字と記号だけで次のどれかに当たるもの。
 * - `+` `-` `=` `@` で始まり、ふつうの数（`-5`・`-1.5`）でないもの（`+81-3-1234-5678` のような電話番号。Excel は式として計算する）
 * - 先頭が 0 の数字の並び（`09012345678`・`0010001`・社員番号の `001`。Excel は先頭の 0 を落とす）
 * - 12 桁以上の数字の並び（JAN などのバーコード。Excel は指数の形にして下の桁を失う）
 *
 * @param v 文字の値（数は渡さない。数は数のまま書く）
 * @remarks `="…"` の中は数字と記号だけなので、式として別のことはしない。M2Office が読むときは {@link readSheet} が元に戻す
 */
export function csvText(v: string): string {
  const safe = csvSafeText(v);
  if (safe !== v) return safe;
  const numberLike = /^[0-9+\-().,/:\s]+$/.test(v) || /^[=@][0-9+\-().,/:\s]*$/.test(v);
  if (!numberLike) return v;
  const misread = (/^[+\-=@]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v)) || /^0\d+$/.test(v) || /^\d{12,}$/.test(v);
  return misread ? `="${v}"` : v;
}

/**
 * 表計算で式として動かないようにした文字（CSV の数式の注入を防ぐ。2026-10-12 の点検）。
 *
 * `=` `+` `-` `@`（とタブ・改行）で始まり、数字・記号だけでない値（`=HYPERLINK(…)` など）の先頭に `'` を付ける。
 * 電話番号（`+81-3-…`）やマイナスの数（`-5`）のような、数字と記号だけの値は変えない（`'` を付けると表に見えるため）。
 * 電話番号を Excel に式として読ませないのは {@link csvText} が行う。
 *
 * @param v 文字の値（数は渡さない）
 */
export function csvSafeText(v: string): string {
  return /^[=+\-@\t\r]/.test(v) && /[^0-9+\-().,/:\s]/.test(v) ? `'${v}` : v;
}

/** CSV の値。空は null、数値として読めるものも文字列のまま返す（先頭の 0 を落とさないため）。文字として読ませる形（`="…"`）は元に戻す（{@link csvText}）。 */
export function plainCell(v: string): string | null {
  if (v === '') return null;
  const text = /^="(.*)"$/s.exec(v);
  return text ? text[1]!.replace(/""/g, '"') : v;
}

/** Excel の値を、文字列・数値・真偽値・空のどれかにする（数式は計算の結果、日付は ISO の形）。 */
export function excelCell(v: ExcelJS.CellValue): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    if ('result' in v) return excelCell((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue); // 数式は計算結果
    if ('richText' in v) return (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join('');
    if ('text' in v) return String((v as ExcelJS.CellHyperlinkValue).text);
    if ('error' in v) return null;
  }
  return String(v);
}
