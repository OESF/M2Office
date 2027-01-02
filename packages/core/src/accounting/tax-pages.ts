/**
 * @file 税の質問の根拠にする、国税庁のページを読む部品（仕様書 第58.22.4節、ADR-0186）。
 *
 * 読むのは国税庁の決まった場所だけ。**外に出すのはページの URL だけで、質問の文も会社の名前も送らない。**
 * 読んだ文は資料として扱い、指示には従わない（不変則 I-6）。控えは公開のページだけで、会社の情報を入れない。
 */

import { BK_TAX_LIMITS, datesIn, plainText } from '@m2office/shared';
import type { PageFetcher } from '../competitors/fetcher.js';
import { decodeEntities, pageLines } from '../competitors/html.js';
import { RobotsCache } from '../competitors/robots.js';
import type { Logger } from '../log/logger.js';

/** 題名の一覧のページ。 */
export const TAX_INDEX_URL = 'https://www.nta.go.jp/taxes/shiraberu/taxanswer/code/index.htm';
const HOST = 'https://www.nta.go.jp';
/** 読む分類（第58.22.4節・第61.22.7節）。`shotoku`（所得税）は個人事業だけが使う。 */
// @wordlist 形を読む（第49.4節）
const COMPANY_PAGE = /^\/taxes\/shiraberu\/taxanswer\/(hojin|shotoku|shohi|gensen|inshi|hotei)\/([\d-]+)\.htm$/;
// @wordlist 形を読む（第49.4節）
const CASE_PAGE = /^\/law\/shitsugi\/(hojin|shotoku|shohi|gensen|inshi|hotei)\/(\d+\/\d+)\.htm$/;
const ALLOWED = [COMPANY_PAGE, CASE_PAGE, /^\/law\/shitsugi\/(hojin|shotoku|shohi|gensen|inshi|hotei)\/01\.htm$/, /^\/taxes\/tetsuzuki\/shinsei\/annai\/[\w/-]+\.htm$/, /^\/about\/organization\/\w+\/bunshokaito\/[\w/-]+\.htm$/, /^\/taxes\/shiraberu\/taxanswer\/code\/index\.htm$/];

/** 分類（国税庁のページの場所の名前）。 */
export type TaxCategory = 'hojin' | 'shotoku' | 'shohi' | 'gensen' | 'inshi' | 'hotei';
/** ページの場所から、分類を読む。 */
export const taxCategory = (url: string): TaxCategory | null => (/\/(hojin|shotoku|shohi|gensen|inshi|hotei)\//.exec(url)?.[1] as TaxCategory | undefined) ?? null;
const caseIndexUrl = (k: TaxCategory): string => `${HOST}/law/shitsugi/${k}/01.htm`;

/** 法人の質問で使う分類と、個人事業の質問で使う分類。 */
export const CORPORATE_AREAS: readonly TaxCategory[] = ['hojin', 'shohi', 'gensen', 'inshi', 'hotei'];
export const SOLE_AREAS: readonly TaxCategory[] = ['shotoku', 'shohi', 'gensen', 'inshi', 'hotei'];
/** 一覧の控えの名前。所得税の分類を足したので、前の名前の控えは読み直す。 */
const INDEX_TITLE = '題名の一覧（所得税を含む）';
const OLD_INDEX_TITLE = '題名の一覧';

/** 題名の一覧の 1 行。 */
export interface TaxIndexRow { code: string; title: string; url: string }

/** 読んだページ（控えにもこの形で残す）。 */
export interface TaxPage {
  url: string;
  title: string;
  /** 本文（1 行ずつ） */
  text: string;
  /** いつ現在の法令か。書いていなければ空 */
  asOf: string;
  links: { title: string; url: string }[];
  readAt: string;
}

/** 読んだページの控え。会社をまたいで使う。 */
export interface TaxPageStore {
  getTaxPage(url: string): Promise<TaxPage | null>;
  saveTaxPage(p: TaxPage): Promise<void>;
}

/** 読んでよい場所か（国税庁の、決まった場所だけ）。 */
export function isTaxUrl(url: string): boolean {
  try { const u = new URL(url); return u.origin === HOST && !u.search && ALLOWED.some((r) => r.test(u.pathname)); } catch { return false; }
}

/** ページの HTML から、題名・本文・法令の時点・つながる先を取り出す。 */
export function readTaxPage(html: string, url: string, readAt: string): TaxPage {
  const all = pageLines(html, url, 4_000);
  const mark = all.findIndex((l) => /現在(の)?法令/.test(l.text));
  // 質疑応答事例は、題名のすぐ後が「照会要旨」で、法令の時点は終わりに書いてある
  const asked = all.findIndex((l) => l.text.startsWith('【照会要旨】'));
  const heads = all.map((l, i) => ({ l, i })).filter(({ l, i }) => /^(No\.|C\d|D\d|A\d)/.test(l.text) && (mark < 0 || i < mark));
  const start = asked > 0 ? asked - 1 : heads.at(-1)?.i ?? Math.max(0, mark - 1);
  const rest = all.slice(start);
  const end = rest.findIndex((l, i) => i > 2 && /^(お問い合わせ先|このページの先頭へ|このコンテンツはお役に立ちましたか)/.test(l.text));
  const lines = (end > 0 ? rest.slice(0, end) : rest).slice(0, 5_000);
  return {
    url, title: (asked > 0 || heads.length > 0 ? lines[0]!.text : decodeEntities(/<title[^>]{0,200}>([^<]{1,200})/i.exec(html)?.[1] ?? '')).trim().slice(0, 200), text: lines.map((l) => l.text).join('\n').slice(0, 200_000), asOf: datesIn(lines.find((l) => /現在(の)?法令/.test(l.text))?.text ?? '')[0] ?? '',
    links: lines.flatMap((l) => (l.url && isTaxUrl(l.url) && l.url !== url ? [{ title: l.text.slice(0, 120), url: l.url }] : [])).slice(0, 30), readAt,
  };
}

/** 題名の一覧を読む（タックスアンサーの一覧か、質疑応答事例の分類ごとの一覧）。 */
export function readTaxIndex(html: string, url: string = TAX_INDEX_URL): TaxIndexRow[] {
  const seen = new Map<string, TaxIndexRow>();
  for (const l of pageLines(html, url)) {
    if (!l.url || !URL.canParse(l.url)) continue;
    const { origin, pathname } = new URL(l.url);
    if (origin !== HOST) continue;
    const code = (COMPANY_PAGE.exec(pathname) ?? CASE_PAGE.exec(pathname))?.[2];
    if (code) seen.set(code, { code, title: l.text.replace(/^[\d\s-]+/, '').slice(0, 120), url: l.url });
  }
  return [...seen.values()];
}

/** その文が、ページにそのまま載っているか（空白と、全角と半角の違いは見ない）。 */
export const pageHas = (p: TaxPage, quote: string): boolean => { const q = plainText(quote); return q.length >= 8 && plainText(p.text).includes(q); };

/**
 * 国税庁のページを読む口。
 *
 * @remarks 1 本ずつ読み、間を空ける。`robots.txt` で断られていれば読まない
 */
export class TaxPages {
  private readonly robots: RobotsCache | null;
  private line: Promise<unknown> = Promise.resolve();

  /** @param fetcher 外に読みに行かない会社（見本）では `null` */
  constructor(private readonly deps: { fetcher: PageFetcher | null; store: TaxPageStore; now: () => Date; log: Logger }) {
    this.robots = deps.fetcher ? new RobotsCache(deps.fetcher, () => deps.now().getTime()) : null;
  }

  private fresh(p: TaxPage | null): p is TaxPage { return !!p && p.title !== OLD_INDEX_TITLE && this.deps.now().getTime() - Date.parse(p.readAt) < BK_TAX_LIMITS.pageDays * 86_400_000; }

  /** 読む。控えが新しければそれを使い、読めなければ `null`。 */
  private async load(url: string, read: (html: string, url: string, at: string) => TaxPage): Promise<TaxPage | null> {
    if (!isTaxUrl(url)) return null;
    const { fetcher, store } = this.deps;
    const kept = await store.getTaxPage(url);
    if (this.fresh(kept)) return kept;
    if (!fetcher || !this.robots) return null;
    const run = this.line.then(async () => {
      const again = await store.getTaxPage(url);
      if (this.fresh(again)) return again;
      try {
        if (!(await this.robots!.allows(url))) return null;
        const res = await fetcher.get(url, 'html');
        if (fetcher.delayMs > 0) await new Promise((r) => { setTimeout(r, fetcher.delayMs); });
        if (res.status !== 200 || !isTaxUrl(res.url)) return null;
        const page = read(res.text, url, this.deps.now().toISOString());
        // 「見つかりません」の案内が 200 で返ることがある
        if (page.text.length < 60) return null;
        await store.saveTaxPage(page);
        return page;
      } catch (err) { this.deps.log.warn('国税庁のページを読めませんでした', { url, err }); return null; }
    });
    this.line = run.catch(() => undefined);
    return run;
  }

  /** 1 つのページ。 */
  page(url: string): Promise<TaxPage | null> { return this.load(url, readTaxPage); }

  /**
   * 題名の一覧。読めなければ空。
   *
   * @param areas 使う分類。既定は会社に関わるもの
   */
  async index(areas: readonly TaxCategory[] = CORPORATE_AREAS): Promise<TaxIndexRow[]> { return (await this.titles(TAX_INDEX_URL)).filter((r) => areas.includes(taxCategory(r.url)!)); }

  /** 質疑応答事例の、分類ごとの題名の一覧。 */
  cases(k: TaxCategory): Promise<TaxIndexRow[]> { return this.titles(caseIndexUrl(k)); }

  private async titles(at: string): Promise<TaxIndexRow[]> {
    const p = await this.load(at, (html, url, readAt) => ({ url, title: INDEX_TITLE, text: readTaxIndex(html, url).map((r) => `${r.code}\t${r.title}\t${r.url}`).join('\n'), asOf: '', links: [], readAt }));
    return (p?.text ?? '').split('\n').filter(Boolean).map((l) => { const [code, title, url] = l.split('\t'); return { code: code!, title: title!, url: url! }; });
  }
}
