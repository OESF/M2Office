/**
 * @file Webの分析の移り変わりの図に付ける印（仕様書 第34.22節）。会社がサイトにしたこと（コラムの公開・お知らせ・ページの更新）を、日付と題名で集める。
 *
 * 外に出したものの題名だけを返す。頼んだ人・頼んだ言葉・下書き・取り消したものは入れない（Webの分析を見る人が、ほかの拡張を使えるとは限らないため）。
 * 「これで増えた」とは言わない。いつ何をしたかを並べるだけで、見る人が考える。
 */

import type { SiteEditPageResult, WebReviewEvent } from '@m2office/shared';
import type { ColumnStore } from '../columns/store.js';
import type { AnnouncementStore } from '../announcements/store.js';
import type { SiteEditStore, StoredSiteEdit } from '../site-updates/store.js';

/** 期間の中でサイトにしたことを引く口（古い順）。 */
export type WebReviewEvents = (tenantId: string, start: string, end: string) => Promise<WebReviewEvent[]>;

/** 日本時間の日付（`YYYY-MM-DD`）。 */
const jstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);

/** WordPress に入ったか（公開のページで確かめきれなかったものも、入ってはいる）。 */
const entered = (r: SiteEditPageResult) => r === 'applied' || r === 'unverified';

/** 直しの記録から、公開中のページで入ったものの題名（1 件の中で同じ題名は 1 つ）。 */
function updatedTitles(e: StoredSiteEdit): string[] {
  const pages = e.pages.filter((p) => entered(p.result) && p.wpStatus === 'publish').map((p) => p.title);
  const actions = e.actions.flatMap((a) => (a.op === 'create' && entered(a.result) && a.status === 'publish' ? [a.title] : []));
  return [...new Set([...pages, ...actions])].filter(Boolean);
}

/**
 * サイトにしたことの口を作る。どれかの置き場を読めなくても、ほかの分は返す。
 */
export function webReviewEventsFrom(deps: { columns: ColumnStore; announcements: AnnouncementStore; siteEdits: SiteEditStore }): WebReviewEvents {
  return async (tenantId, start, end) => {
    const [columns, announcements, edits] = await Promise.all([
      deps.columns.placed(tenantId).catch(() => []),
      deps.announcements.list(tenantId, 300).catch(() => []),
      deps.siteEdits.list(tenantId, 300).catch(() => []),
    ]);
    const out: WebReviewEvent[] = [
      ...columns.flatMap((c) => (c.webUrl && c.publishedAt ? [{ date: jstDay(c.publishedAt), kind: 'column' as const, title: c.title }] : [])),
      ...announcements.flatMap((a) => (a.publishedAt && a.channels.includes('web') && (a.status === 'published' || a.status === 'ended')
        ? [{ date: jstDay(a.publishedAt), kind: 'announcement' as const, title: a.title }] : [])),
      ...edits.flatMap((e) => (e.appliedAt && !e.revertOf && (e.status === 'applied' || e.status === 'partial')
        ? updatedTitles(e).map((title) => ({ date: jstDay(e.appliedAt!), kind: 'siteUpdate' as const, title })) : [])),
    ];
    return out.filter((x) => x.date >= start && x.date <= end).sort((a, b) => a.date.localeCompare(b.date));
  };
}
