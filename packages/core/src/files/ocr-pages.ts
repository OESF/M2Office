/**
 * @file PDF の、文字の無いページを終わりまで読み取る（仕様書 第9.4.1節・第20.2.7節）。
 */

import { extractPages, OCR_MAX_PAGES } from './pdf-render.js';
import type { OcrFn } from './to-text.js';

/** 1 つの PDF で読み取るページの歯止め。 */
export const OCR_PAGES_GUARD = 300;

/** 同時に頼む数。 */
const AT_ONCE = 3;

/**
 * ページを 10 ページずつ（{@link OCR_MAX_PAGES}）に分けて読み取り、順につなぐ。
 *
 * @returns 読み取ったページと文。1 ページも抜き出せなければ `null`
 * @throws 読み取りの AI の失敗
 */
export async function ocrPages(bytes: Uint8Array, pages: number[], ocr: OcrFn): Promise<{ pages: number[]; text: string } | null> {
  const wanted = [...new Set(pages)].sort((a, b) => a - b).slice(0, OCR_PAGES_GUARD);
  const groups: number[][] = [];
  for (let i = 0; i < wanted.length; i += OCR_MAX_PAGES) groups.push(wanted.slice(i, i + OCR_MAX_PAGES));
  const texts: (string | null)[] = [];
  for (let i = 0; i < groups.length; i += AT_ONCE) {
    texts.push(...await Promise.all(groups.slice(i, i + AT_ONCE).map(async (g) => {
      const part = await extractPages(bytes, g);
      return part ? ocr({ bytes: part, mimeType: 'application/pdf' }) : null;
    })));
  }
  const read = texts.filter((t): t is string => t !== null);
  return read.length ? { pages: wanted, text: read.join('\n\n') } : null;
}
