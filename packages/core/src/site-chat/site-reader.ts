/**
 * @file サイトのチャットの案内の文を下書きするときに、会社のサイトを読む口を組み立てる（仕様書 第51.13.1節）。
 *
 * API（管理の画面の「サイトから下書きする」）とワーカー（承認の後に動く秘書の道具）の両方が、同じ組み立てを使う。
 * どちらかだけに渡すと、片方の道から頼んだときだけ「サイトを読めません」になるため、ここに 1 つにまとめる。
 */

import { HttpPageFetcher, MockPageFetcher, type PageFetcher } from '../competitors/fetcher.js';
import { MOCK_SITES } from '../competitors/mock-sites.js';
import { RobotsCache } from '../competitors/robots.js';

/** サイトを読む口（`SiteChatService` の依存 `siteReader` が返すもの）。 */
export interface SiteChatSiteReader {
  fetcher: PageFetcher;
  robots: RobotsCache;
}

/**
 * 会社ごとに、サイトを読む口を返す関数を作る。
 *
 * @param opts.userAgent 外のサイトに名乗る名前（競合の分析と同じ `crawlerUserAgent` の値）
 * @param opts.isMock 外を読まない会社か（見本の会社）。真なら、外には出ず見本のサイトを読む
 * @returns `SiteChatService` の `siteReader` にそのまま渡す関数
 *
 * @remarks
 * 本物の会社は、1 つの HTTP の口と robots.txt の控えを共有する（同じサイトの robots.txt を読み直さない）。
 * 見本の会社は、呼ぶたびに見本の口を作る（外に何も読みに行かない）。
 *
 * @example
 * ```ts
 * new SiteChatService({ ..., siteReader: siteChatReaderFrom({ userAgent, isMock: (t) => connector.sourceFor(t) === 'mock' }) });
 * ```
 */
export function siteChatReaderFrom(opts: { userAgent: string; isMock: (tenantId: string) => boolean }): (tenantId: string) => SiteChatSiteReader {
  const http = new HttpPageFetcher(opts.userAgent, 1_000);
  const robots = new RobotsCache(http);
  return (tenantId) => {
    if (!opts.isMock(tenantId)) return { fetcher: http, robots };
    const fetcher = new MockPageFetcher(MOCK_SITES);
    return { fetcher, robots: new RobotsCache(fetcher) };
  };
}
