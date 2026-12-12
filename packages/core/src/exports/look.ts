/**
 * @file 書き出す報告の見た目（仕様書 第52.3.1節）。会社の見た目（第46章）の主の色から、文書と表の配色を決め、
 * 文書は題名の帯・頭書き・AI の断りの囲み・末尾のリンクのついた HTML にする。
 *
 * 色は会社ごとに選ばせない（ADR-0028）。会社の見た目が無ければ、落ち着いた紺にする。
 * Google には触らない（HTML と体裁の値を作るだけ）。
 */

import type { CompanyDesignTokens } from '@m2office/shared';
import { markdownToDocHtml, type DocHtmlStyle } from '../connectors/google/doc-html.js';
import type { SheetReportLayout } from '../connectors/types.js';
import { mix, readableOn, toHex } from '../design/tokens.js';

/** 会社の見た目が無いときの主の色（落ち着いた紺）。 */
export const REPORT_DEFAULT_PRIMARY = '#1f3a5f';
/** 和文の書体（Google ドキュメントにあるもの）。 */
const REPORT_FONT = 'Noto Sans JP';

/** 報告の配色。色は `#rrggbb`。 */
export interface ReportPalette {
  /** 主の色（題名の帯・見出し・表の見出しの行）。 */
  primary: string;
  /** 主の色の上の文字。 */
  onPrimary: string;
  /** 主の色を薄めた色（文書の中の表の見出しの行）。 */
  soft: string;
  /** さらに薄めた色（1 行おきの塗り・囲み）。 */
  band: string;
  /** 枠線と区切り線。 */
  border: string;
  /** 本文。 */
  text: string;
  /** 薄い文字（頭書き・末尾のリンク）。 */
  muted: string;
}

/**
 * 会社の見た目の色から、報告の配色を決める。
 *
 * @param colors 会社の見た目の色。無ければ標準の紺
 * @returns 配色。文字の色は、背景との明るさの差が足りるように直す
 */
export function reportPalette(colors: Pick<CompanyDesignTokens['colors'], 'primary'> | null | undefined): ReportPalette {
  const base = toHex(colors?.primary) ?? REPORT_DEFAULT_PRIMARY;
  // 明るすぎる主の色（黄色など）は、白い紙の上の見出しと、帯の上の白い題名が読めるところまで暗くする
  const primary = readableOn(base, '#ffffff').color;
  const soft = mix(primary, '#ffffff', 0.82);
  return {
    primary,
    onPrimary: readableOn('#ffffff', primary).color,
    soft,
    band: mix(primary, '#ffffff', 0.94),
    border: mix(primary, '#ffffff', 0.7),
    text: '#1f2328',
    muted: '#5f6b7a',
  };
}

/** 文書の本文の見た目（Markdown を HTML にするときに使う）。 */
export function reportDocStyle(pal: ReportPalette): DocHtmlStyle {
  return {
    heading: pal.primary, text: pal.text, headFill: pal.soft, headText: readableOn(pal.text, pal.soft).color,
    band: pal.band, border: pal.border, font: REPORT_FONT,
  };
}

/** 表の体裁（見出しの行・1 行おきの塗り）と、2 枚目のシートの文。 */
export function reportSheetLayout(pal: ReportPalette, about: string[]): SheetReportLayout {
  return { header: pal.primary, headerText: pal.onPrimary, band: pal.band, about };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 文書の中身。 */
export interface ReportDocParts {
  title: string;
  /** 題名の下に添える 1 行（会社名・作った日・作った機能）。 */
  meta: string;
  /** AI の断り。無ければ `null`。 */
  notice: string | null;
  /** 本文（Markdown）。 */
  body: string;
  /** M2Office で開くリンク。無ければ `null`。 */
  link: string | null;
}

/**
 * 報告の文書を、題名の帯・頭書き・AI の断りの囲み・本文・末尾のリンクの HTML にする。
 *
 * @remarks 帯と囲みは 1 マスの表で作る（Google ドキュメントの取り込みで、段落の塗りより崩れにくいため）
 * @returns `<html>` で包んだ HTML。Google ドライブに `text/html` として取り込ませる
 */
export function reportDocHtml(parts: ReportDocParts, pal: ReportPalette): string {
  const st = reportDocStyle(pal);
  const font = `font-family:'${REPORT_FONT}',sans-serif`;
  const body = markdownToDocHtml(parts.body, st).replace(/^<html><body>|<\/body><\/html>$/g, '');
  const band = [
    '<table style="border-collapse:collapse;width:100%;margin:0 0 6pt 0">',
    `<tr><td style="background-color:${pal.primary};padding:12pt 14pt;border:1px solid ${pal.primary}">`,
    `<p style="${font};color:${pal.onPrimary};font-size:18pt;font-weight:bold;margin:0">${esc(parts.title)}</p>`,
    '</td></tr></table>',
  ].join('');
  const meta = `<p style="${font};color:${pal.muted};font-size:9pt;margin:0 0 10pt 0">${esc(parts.meta)}</p>`;
  const notice = parts.notice
    ? [
      '<table style="border-collapse:collapse;width:100%;margin:0 0 12pt 0">',
      `<tr><td style="background-color:${pal.band};padding:6pt 10pt;border:1px solid ${pal.border}">`,
      `<p style="${font};color:${pal.text};font-size:9pt;margin:0">${esc(parts.notice)}</p>`,
      '</td></tr></table>',
    ].join('')
    : '';
  const foot = parts.link
    ? `<hr style="border:none;border-top:1px solid ${pal.border}"><p style="${font};color:${pal.muted};font-size:8.5pt;margin:4pt 0 0 0">M2Office で開く: <a href="${esc(parts.link)}" style="color:${pal.primary}">${esc(parts.link)}</a></p>`
    : '';
  return `<html><body>${band}${meta}${notice}${body}${foot}</body></html>`;
}
