/**
 * @file 公式のページを開いて文にする（仕様書 第59.4節・第59.12.7節）。見回りと、会社の「詳しく」への答えが使う。
 *
 * 読むのは {@link isOfficialUrl} の先だけ。PDF は文字にして読み、表計算などの資料は読まない。
 */

import { FetchError, type FetchedPage, type PageAccept, type PageFetcher } from '../competitors/fetcher.js';
import { pageLines, readHtml } from '../competitors/html.js';
import { RobotsCache } from '../competitors/robots.js';
import { extractPdfText } from '../files/pdf.js';
import { isOfficialUrl } from './sources.js';

/** 開いたページ。 */
export interface OfficialPage {
  title: string;
  url: string;
  text: string;
  /** 終わりまで読めたか（文字の無いページが PDF に混ざれば `false`）。 */
  whole: boolean;
}

/**
 * 公式のサイトだけを読む口を作る。robots.txt を守り、転送の先が公式の外なら読まない。
 *
 * @returns 読む口と、robots.txt の控え
 */
export function officialGetter(fetcher: PageFetcher) {
  const robots = new RobotsCache(fetcher, Date.now, { htmlMeansNone: true });
  const get = async (url: string, accept: PageAccept): Promise<FetchedPage> => {
    if (!(await robots.allows(url))) throw new FetchError('robots.txt で読むことが断られています');
    const res = await fetcher.get(url, accept);
    if (res.status !== 200) throw new FetchError(`読めませんでした（${res.status}）`);
    if (!isOfficialUrl(res.url)) throw new FetchError('公式のサイトの外へ転送されました');
    return res;
  };
  return { robots, get };
}

/** 公式のページを 1 つ読む口（会社の「詳しく」への答えが使う）。 */
export function officialPageReader(fetcher: PageFetcher): (url: string, title: string) => Promise<OfficialPage> {
  const { get } = officialGetter(fetcher);
  return (url, title) => readOfficialPage(url, title, get);
}

/**
 * 公式のページを読む。
 *
 * @param title 題名の無いページ（PDF など）の呼び方
 * @param get 読む口（{@link officialGetter}）
 * @throws {FetchError} 公式でない先・読めない資料・文の無いページ
 */
export async function readOfficialPage(url: string, title: string, get: (url: string, accept: PageAccept) => Promise<FetchedPage>): Promise<OfficialPage> {
  if (!isOfficialUrl(url)) throw new FetchError('公式のサイトの外のページです');
  const path = new URL(url).pathname;
  if (/\.(xlsx?|docx?|pptx?|zip|csv)$/i.test(path)) throw new FetchError('表計算などの資料です');
  if (/\.pdf$/i.test(path)) {
    const res = await get(url, 'pdf');
    const pdf = await extractPdfText(res.bytes ?? new Uint8Array());
    const text = pdf.pages.map((p) => p.text).join('\n');
    if (text.length < 40) throw new FetchError('文字の入っていない PDF です');
    return { title, url: res.url, text, whole: pdf.textlessPages.length === 0 && pdf.pageCount === pdf.pages.length };
  }
  const res = await get(url, 'html');
  const text = pageLines(res.text, res.url).map((l) => l.text).join('\n');
  if (text.length < 40) throw new FetchError('読める文がありません');
  return { title: readHtml(res.text, res.url).title || title, url: res.url, text, whole: true };
}
