/**
 * @file 公式のページを開いて文にする（仕様書 第59.4節・第59.12.7節）。見回りと、会社の「詳しく」への答えが使う。
 *
 * 読むのは {@link isOfficialUrl} の先だけ。PDF は文字にして読み、表計算などの資料は読まない。
 * 通達のように、ページが表紙だけで変わる中身が PDF にあるものは、付いている PDF も続けて読む。
 */

import { FetchError, type FetchedPage, type PageAccept, type PageFetcher } from '../competitors/fetcher.js';
import { pageLines, readHtml, type PageLine } from '../competitors/html.js';
import { RobotsCache } from '../competitors/robots.js';
import { extractPdfText } from '../files/pdf.js';
import { isOfficialUrl } from './sources.js';

/** 付いている PDF を続けて読むページの長さの上限。これより長いページは、中身がページにあるか、資料の一覧とみなす。 */
const COVER_CHARS = 5_000;
/** 1 つのページで読む、付いている PDF の数。 */
const ATTACHED_MAX = 3;
/** 変わる中身の書かれた資料の呼び方。先に並ぶものほど先に読む（要点の書かれたもの → 新旧対照表 → ほか）。 */
const ATTACHED = [/主要改正項目|改正項目|概要|あらまし|ポイント/, /新旧対照表/, /別紙|別添|改正|通達|様式/];

/** 開いたページ。 */
export interface OfficialPage {
  title: string;
  url: string;
  text: string;
  /** 終わりまで読めたか（文字の無いページが PDF に混ざれば `false`）。 */
  whole: boolean;
  /** 付いている PDF のうち、読めなかったもの（次に開けば読めるかもしれない）。 */
  missed: string[];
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
    return { title, url: res.url, text, whole: pdf.textlessPages.length === 0 && pdf.pageCount === pdf.pages.length, missed: [] };
  }
  const res = await get(url, 'html');
  const lines = pageLines(res.text, res.url);
  const text = lines.map((l) => l.text).join('\n');
  if (text.length < 40) throw new FetchError('読める文がありません');
  const page: OfficialPage = { title: readHtml(res.text, res.url).title || title, url: res.url, text, whole: true, missed: [] };
  if (text.length > COVER_CHARS) return page;
  const files = attachedFiles(lines, res.url);
  if (files.length > ATTACHED_MAX) page.whole = false;
  for (const f of files.slice(0, ATTACHED_MAX)) {
    try {
      const got = await readOfficialPage(f.url, f.title, get);
      page.text += `\n\n【付いている資料: ${f.title}】\n${got.text}`;
      page.whole &&= got.whole;
    } catch (err) {
      page.whole = false;
      page.missed.push(`${f.title}（${err instanceof Error ? err.message : String(err)}）`);
    }
  }
  return page;
}

/** ページに付いている、変わる中身の書かれていそうな PDF（読む順）。 */
function attachedFiles(lines: PageLine[], base: string): { title: string; url: string }[] {
  const out = new Map<string, { title: string; url: string; rank: number }>();
  for (const l of lines) {
    if (!l.url || l.url === base || !/\.pdf$/i.test(new URL(l.url).pathname) || !isOfficialUrl(l.url) || out.has(l.url)) continue;
    const rank = ATTACHED.findIndex((re) => re.test(l.text));
    if (rank >= 0) out.set(l.url, { title: l.text.slice(0, 120), url: l.url, rank });
  }
  return [...out.values()].sort((a, b) => a.rank - b.rank);
}
