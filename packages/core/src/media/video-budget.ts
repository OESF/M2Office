/**
 * @file 生成 AI の動画に使える、会社の今月の残りの秒数（仕様書 第64.10節）。コラムのサイネージ用の動画と、画像と動画の作成の動画を、同じ枠で数える。
 */

import type { Repository } from '../repository/types.js';

/** 作った動画の秒数を数えられる置き場。 */
export interface VideoSecondsSource {
  /** `since` から後に作った秒数（使わなかった回も、費用がかかるので数える）。 */
  videoSecondsSince(tenantId: string, since: string): Promise<number>;
}

/** 日本時間の月の初め。 */
export function jstMonthStart(now: Date = new Date()): string {
  const jst = new Date(now.getTime() + 9 * 3_600_000);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), 1) - 9 * 3_600_000).toISOString();
}

/**
 * 今月の動画の秒数と上限。
 *
 * @param sources 数える置き場。足し忘れると上限を超えて費用がかかるので、動画を作る機能の置き場はすべて渡す
 */
export async function videoBudget(repo: Pick<Repository, 'getTenantSettings'>, sources: readonly (VideoSecondsSource | null | undefined)[], tenantId: string, now?: Date): Promise<{ used: number; limit: number; left: number }> {
  const since = jstMonthStart(now);
  const [{ mediaStudio }, ...counts] = await Promise.all([repo.getTenantSettings(tenantId), ...sources.map((s) => s?.videoSecondsSince(tenantId, since) ?? 0)]);
  const used = counts.reduce((a, b) => a + b, 0);
  return { used, limit: mediaStudio.monthlyVideoSeconds, left: Math.max(0, mediaStudio.monthlyVideoSeconds - used) };
}
