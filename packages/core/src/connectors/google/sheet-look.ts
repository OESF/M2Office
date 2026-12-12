/**
 * @file 表の見た目（見出しの行・本文の行の書式と、1 行おきの塗り）を決め、Sheets API の命令にする
 * （仕様書 第9.5.5.2節「表の作成の扱いとテンプレート」、Q-268、ADR-0111）。
 *
 * テンプレート（Google スプレッドシートのテンプレート ギャラリーから作ったもの）からは、最初の表の見出しの行と本文の行の書式を読む。
 * 中身の形（決まった枠・式・グラフ）は使わない。テンプレートを使わないとき（標準）は、スプレッドシートのテーマの色で書式を付ける。
 * Google には触らない（読んだ JSON から決め、命令を作るだけ）。
 */

import type { SheetReportLayout } from '../types.js';

type Request = Record<string, unknown>;
type Json = Record<string, any>;

/** 色（0〜1 の RGB）。 */
export interface SheetRgb { red: number; green: number; blue: number }

/** 表の見た目。 */
export interface SheetLook {
  header: { background: SheetRgb; foreground: SheetRgb; bold: boolean; font?: string; size?: number };
  body: { foreground?: SheetRgb; font?: string; size?: number };
  /** 1 行おきに塗る色（本文の 2 行目ごと）。 */
  band: SheetRgb;
  /** 本文の 1 行目ごとの色（たいていは白）。 */
  base: SheetRgb;
}

const rgb = (c: Json | undefined): SheetRgb | null =>
  (c && (c['red'] !== undefined || c['green'] !== undefined || c['blue'] !== undefined)
    ? { red: Number(c['red'] ?? 0), green: Number(c['green'] ?? 0), blue: Number(c['blue'] ?? 0) } : null);
const mix = (a: SheetRgb, b: SheetRgb, t: number): SheetRgb => ({
  red: a.red + (b.red - a.red) * t, green: a.green + (b.green - a.green) * t, blue: a.blue + (b.blue - a.blue) * t,
});
const WHITE: SheetRgb = { red: 1, green: 1, blue: 1 };
const isWhite = (c: SheetRgb) => c.red > 0.97 && c.green > 0.97 && c.blue > 0.97;

/**
 * シートの書式（`includeGridData` で読んだ `rowData`）から、見出しの行と本文の行の書式を読む。
 * 見出しの行は、上から見て値が 2 つ以上ある最初の行。本文の行はその次の値のある行。見つからなければ `null`（標準にする）。
 */
export function readLook(rowData: Json[] | undefined): SheetLook | null {
  const rows = (rowData ?? []).map((r) => ((r['values'] as Json[] | undefined) ?? []));
  const filled = (row: Json[]) => row.filter((c) => typeof c['formattedValue'] === 'string' && c['formattedValue'].trim() !== '');
  const h = rows.findIndex((r) => filled(r).length >= 2);
  if (h === -1) return null;
  const hf = (filled(rows[h]!)[0]?.['effectiveFormat'] ?? {}) as Json;
  const bodyRow = rows.slice(h + 1).find((r) => filled(r).length >= 1);
  const bf = ((bodyRow ? filled(bodyRow)[0] : undefined)?.['effectiveFormat'] ?? {}) as Json;
  const background = rgb(hf['backgroundColor']) ?? WHITE;
  const tf = (hf['textFormat'] ?? {}) as Json;
  const btf = (bf['textFormat'] ?? {}) as Json;
  const base = rgb(bf['backgroundColor']) ?? WHITE;
  // 見出しが塗られていなければ、見出しの文字の色を薄めた色で 1 行おきに塗る
  const accent = isWhite(background) ? (rgb(tf['foregroundColor']) ?? { red: 0.4, green: 0.4, blue: 0.4 }) : background;
  return {
    header: {
      background, foreground: rgb(tf['foregroundColor']) ?? { red: 0, green: 0, blue: 0 }, bold: tf['bold'] !== false,
      ...(typeof tf['fontFamily'] === 'string' ? { font: tf['fontFamily'] } : {}), ...(typeof tf['fontSize'] === 'number' ? { size: tf['fontSize'] } : {}),
    },
    body: {
      ...(rgb(btf['foregroundColor']) ? { foreground: rgb(btf['foregroundColor'])! } : {}),
      ...(typeof btf['fontFamily'] === 'string' ? { font: btf['fontFamily'] } : {}), ...(typeof btf['fontSize'] === 'number' ? { size: btf['fontSize'] } : {}),
    },
    band: mix(accent, base, 0.88), base,
  };
}

/**
 * 表の見た目を付ける命令（見出しの行の書式・本文の書式・1 行おきの塗り・見出しの固定・列の幅）。
 *
 * @param look テンプレートから読んだ見た目。`null` なら標準（スプレッドシートのテーマの色で塗る）
 * @param size 列の数と、見出しを含む行の数
 */
export function lookRequests(sheetId: number, size: { columns: number; rows: number }, look: SheetLook | null): Request[] {
  const cols = Math.max(1, size.columns);
  const range = (r0: number, r1: number) => ({ sheetId, startRowIndex: r0, endRowIndex: r1, startColumnIndex: 0, endColumnIndex: cols });
  const requests: Request[] = [];
  const header = look
    ? {
      backgroundColor: look.header.background,
      textFormat: { bold: look.header.bold, foregroundColor: look.header.foreground, ...(look.header.font ? { fontFamily: look.header.font } : {}), ...(look.header.size ? { fontSize: look.header.size } : {}) },
      verticalAlignment: 'MIDDLE',
    }
    : {
      backgroundColorStyle: { themeColor: 'ACCENT1' },
      textFormat: { bold: true, foregroundColorStyle: { themeColor: 'BACKGROUND' } },
      verticalAlignment: 'MIDDLE',
    };
  requests.push({ repeatCell: { range: range(0, 1), cell: { userEnteredFormat: header }, fields: 'userEnteredFormat(backgroundColor,backgroundColorStyle,textFormat,verticalAlignment)' } });
  if (look && (look.body.font || look.body.size || look.body.foreground) && size.rows > 1) {
    requests.push({
      repeatCell: {
        range: range(1, size.rows),
        cell: { userEnteredFormat: { textFormat: { ...(look.body.font ? { fontFamily: look.body.font } : {}), ...(look.body.size ? { fontSize: look.body.size } : {}), ...(look.body.foreground ? { foregroundColor: look.body.foreground } : {}) } } },
        fields: 'userEnteredFormat.textFormat',
      },
    });
  }
  if (size.rows > 1) {
    requests.push({
      addBanding: {
        bandedRange: {
          range: range(1, size.rows),
          rowProperties: look
            ? { firstBandColor: look.base, secondBandColor: look.band }
            : { firstBandColorStyle: { themeColor: 'BACKGROUND' }, secondBandColor: { red: 0.95, green: 0.96, blue: 0.97 } },
        },
      },
    });
  }
  requests.push({ updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } });
  requests.push({ autoResizeDimensions: { dimensions: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: cols } } });
  return requests;
}

/** 2 枚目のシートの名前。 */
export const ABOUT_SHEET = 'この表について';
/** 列の幅の下限（ピクセル）。 */
export const COLUMN_MIN_PX = 64;
/** 列の幅の上限（ピクセル）。上限を超える文は折り返す。 */
export const COLUMN_MAX_PX = 360;
/** 幅を見積もる行の数（それより下は見ない）。 */
const WIDTH_SAMPLE_ROWS = 300;

const hexRgb = (hex: string): SheetRgb => {
  const h = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1] ?? '1f3a5f';
  return { red: parseInt(h.slice(0, 2), 16) / 255, green: parseInt(h.slice(2, 4), 16) / 255, blue: parseInt(h.slice(4, 6), 16) / 255 };
};

/** 文の幅の見積もり（10 ポイントの字で、和文と全角は 13 ピクセル、ほかは 7 ピクセル）。改行があれば長い行で測る。 */
export function textWidthPx(text: string): number {
  let widest = 0;
  for (const line of text.split('\n')) {
    let w = 0;
    for (const ch of line) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 13 : 7;
    widest = Math.max(widest, w);
  }
  return widest;
}

/**
 * 列の幅を、中身の長さから決める（見出しは太字のぶん広めに測る）。
 *
 * @returns 列ごとの幅（ピクセル。下限と上限の間）
 */
export function reportColumnWidths(columns: string[], rows: string[][]): number[] {
  return columns.map((c, j) => {
    let w = Math.ceil(textWidthPx(c) * 1.1);
    for (const r of rows.slice(0, WIDTH_SAMPLE_ROWS)) w = Math.max(w, textWidthPx(r[j] ?? ''));
    return Math.min(COLUMN_MAX_PX, Math.max(COLUMN_MIN_PX, w + 18));
  });
}

/** 数・金額・割合・日付だけの値（右に寄せる）。 */
const NUMERIC_CELL = /^(-?[¥￥$]?[\d,]+(\.\d+)?\s*(%|円|万円|件|人|日|時間|m|km)?|\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?(\s*\d{1,2}:\d{2})?)$/;
/** 取れなかった値（どちらの列にも出る）。 */
const BLANK_CELL = /^(|不明|-|－|—)$/;

/**
 * 右に寄せる列（数・金額・日付だけの列）を見つける。
 *
 * @returns 列の番号（0 から）
 */
export function numericColumns(columns: string[], rows: string[][]): number[] {
  const out: number[] = [];
  columns.forEach((_c, j) => {
    let seen = 0;
    for (const r of rows.slice(0, WIDTH_SAMPLE_ROWS)) {
      const v = (r[j] ?? '').trim();
      if (BLANK_CELL.test(v)) continue;
      if (!NUMERIC_CELL.test(v)) return;
      seen++;
    }
    if (seen > 0) out.push(j);
  });
  return out;
}

/**
 * 報告の表の体裁を Sheets API の命令にする（見出しの行の塗り・固定、本文の折り返しと上寄せ、1 行おきの塗り、列の幅、数と日付の右寄せ）。
 *
 * @param sheetId 1 枚目のシートの ID
 * @returns `batchUpdate` の命令
 */
export function reportSheetRequests(sheetId: number, columns: string[], rows: string[][], layout: SheetReportLayout): Request[] {
  const cols = Math.max(1, columns.length);
  const total = rows.length + 1;
  const range = (r0: number, r1: number, c0 = 0, c1 = cols) => ({ sheetId, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
  const requests: Request[] = [
    {
      repeatCell: {
        range: range(0, 1),
        cell: {
          userEnteredFormat: {
            backgroundColor: hexRgb(layout.header),
            textFormat: { bold: true, fontSize: 10, foregroundColor: hexRgb(layout.headerText) },
            verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP', padding: { top: 4, bottom: 4, left: 6, right: 6 },
          },
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy,padding)',
      },
    },
  ];
  if (total > 1) {
    requests.push(
      {
        repeatCell: {
          range: range(1, total),
          cell: { userEnteredFormat: { textFormat: { fontSize: 10 }, verticalAlignment: 'TOP', wrapStrategy: 'WRAP', padding: { top: 3, bottom: 3, left: 6, right: 6 } } },
          fields: 'userEnteredFormat(textFormat,verticalAlignment,wrapStrategy,padding)',
        },
      },
      { addBanding: { bandedRange: { range: range(1, total), rowProperties: { firstBandColor: hexRgb('#ffffff'), secondBandColor: hexRgb(layout.band) } } } },
    );
  }
  for (const j of numericColumns(columns, rows)) {
    requests.push({ repeatCell: { range: range(0, total, j, j + 1), cell: { userEnteredFormat: { horizontalAlignment: 'RIGHT' } }, fields: 'userEnteredFormat.horizontalAlignment' } });
  }
  reportColumnWidths(columns, rows).forEach((px, j) => {
    requests.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: j, endIndex: j + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
  });
  requests.push(
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 30 }, fields: 'pixelSize' } },
    { updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } },
  );
  return requests;
}

/**
 * 2 枚目のシート「この表について」の書式（1 行目を太字に、文は折り返して広い 1 列に）。
 *
 * @param sheetId 2 枚目のシートの ID
 * @returns `batchUpdate` の命令
 */
export function aboutSheetRequests(sheetId: number, lines: number): Request[] {
  return [
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 640 }, fields: 'pixelSize' } },
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: Math.max(1, lines), startColumnIndex: 0, endColumnIndex: 1 },
        cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'TOP', textFormat: { fontSize: 10 } } },
        fields: 'userEnteredFormat(wrapStrategy,verticalAlignment,textFormat)',
      },
    },
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true, fontSize: 11 } } },
        fields: 'userEnteredFormat.textFormat',
      },
    },
    { updateSheetProperties: { properties: { sheetId, gridProperties: { hideGridlines: true } }, fields: 'gridProperties.hideGridlines' } },
  ];
}
