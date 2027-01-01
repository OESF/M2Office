/**
 * @file 個人事業の、これからの予定（仕様書 第58.31.3節・第61.22.6節）。「お金の予定」と「年度の見込み」が、同じものを使う。
 */

import { BK_OUTLOOK_LIMITS, type BkPlan } from '@m2office/shared';

/** 個人事業の予定（法人は年度の見込みの予定を使う）。 */
export const solePlans = (cash: Map<string, unknown>): BkPlan[] => { const v = cash.get('plans'); return (Array.isArray(v) ? v.slice(0, BK_OUTLOOK_LIMITS.plans) : []) as BkPlan[]; };
