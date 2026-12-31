/**
 * @file コラムとお知らせから、動画の材料と頼みの文を作る（仕様書 第64.15.1節）。見てよいかは、呼ぶ側が確かめる。
 */

import { MEDIA_LIMITS, stripSourceMarks, type Announcement, type WebColumn, type WebColumnVersion } from '@m2office/shared';
import { SOURCE_STATUSES } from '../columns/signage.js';
import { periodText } from '../announcements/draft.js';

/** 動画を頼む文と、材料。 */
export interface MediaMaterial {
  request: string;
  material: string;
}

const join = (rows: [string, string | undefined][]) => rows.filter(([, v]) => v?.trim()).map(([k, v]) => `${k}: ${v!.trim()}`).join('\n').slice(0, MEDIA_LIMITS.materialMax);

/** コラムから。確かめていない中身を画面に出さないため、承認済みのものだけを使う。 */
export function columnMaterial(column: Pick<WebColumn, 'status' | 'currentVersion'>, versions: readonly Pick<WebColumnVersion, 'version' | 'title' | 'description' | 'body'>[]): MediaMaterial | { error: string } {
  if (!SOURCE_STATUSES.includes(column.status)) return { error: '承認済みのコラムからだけ作れます（確かめていない中身を店頭に出さないため）' };
  const v = versions.find((x) => x.version === column.currentVersion);
  if (!v) return { error: 'コラムが見つかりません' };
  return { request: `コラム「${v.title}」を紹介する動画`, material: join([['題名', v.title], ['説明', v.description], ['本文', stripSourceMarks(v.body)]]) };
}

/** お知らせから。取り消したものは使わない。 */
export function announcementMaterial(a: Pick<Announcement, 'status' | 'title' | 'body' | 'startDate' | 'endDate' | 'texts'>): MediaMaterial | { error: string } {
  if (a.status === 'cancelled') return { error: '取り消したお知らせからは作れません' };
  const s = a.texts.signage;
  return {
    request: `お知らせ「${a.title}」を伝える動画`,
    material: join([['題名', a.title], ['期間', periodText(a.startDate, a.endDate)], ['本文', a.body], ['画面に出す文', [s.headline, s.period, s.detail, s.note].filter(Boolean).join('／')]]),
  };
}
