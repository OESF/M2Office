/**
 * @file マスター管理画面の URL（仕様書 第23.8.2節）。URL と画面の対応を 1 か所に置く。
 *
 * 会社の画面（`route.ts`。第6.1.6節）と同じ決まりで、画面の種類と、意味を持たない ID（会社・ヘルプの章）だけを載せる。
 * 見てよいかは運営の API が決める。URL は開く画面を選ぶだけである。
 */

import { id, segments } from './route.js';

/** 左のメニューの画面。名前がそのまま URL の 1 つ目の区切りになる（`/server` など）。 */
export const OPS_PAGES = ['tenants', 'signup', 'demos', 'requests', 'server', 'incidents', 'logs', 'operators', 'audit', 'law', 'learning', 'templates', 'tool-gaps', 'settings', 'help'] as const;
export type OpsPage = typeof OPS_PAGES[number];

/** 開いている画面。`item` は、会社一覧なら会社の ID、ヘルプなら章の ID（どちらも無ければ一覧・はじめの章）。 */
export interface OpsRoute {
  page: OpsPage;
  item: string | null;
}

/** URL を読む。知らない URL と `/` は、会社一覧にする。 */
export function parseOpsRoute(pathname: string): OpsRoute {
  const [head, item] = segments(pathname);
  const page = OPS_PAGES.find((p) => p === head) ?? 'tenants';
  return { page, item: page === head && (page === 'tenants' || page === 'help') ? id(item) : null };
}

/** 画面の URL。 */
export function opsPath({ page, item }: OpsRoute): string {
  return `/${page}${item ? `/${encodeURIComponent(item)}` : ''}`;
}
