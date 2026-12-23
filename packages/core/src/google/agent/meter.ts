/**
 * @file MCP の 1 日の量の見張り（仕様書 第14.3.6.8節）。
 *
 * 数えるのは会社・製品・太平洋時間の日ごとで、道具の重みを掛ける。上限の 94% で、急がない見回りだけを止め、
 * 上限に達したら、Google に断られる前に理由を伝えて止める。
 */

import { ConnectorUnavailableError } from '../../connectors/types.js';
import type { Logger } from '../../log/logger.js';
import type { GoogleMcpMeter } from './client.js';
import { GOOGLE_MCP_DAILY_LIMIT, GOOGLE_MCP_PRODUCTS, pacificDayOf, type GoogleMcpProduct } from './products.js';
import type { GoogleAgentStore } from './store.js';

/** 管理者に知らせる量（80%）。 */
export const GOOGLE_MCP_NOTICE_UNITS = GOOGLE_MCP_DAILY_LIMIT * 0.8;
/** 急がない見回りを止める量（94%）。 */
export const GOOGLE_MCP_PATROL_STOP_UNITS = GOOGLE_MCP_DAILY_LIMIT * 0.94;

/** ほかのプロセスが数えた分を読み直すまでの間。 */
const REFRESH_MS = 15_000;

/**
 * 数えて、上限を見張る。
 *
 * @remarks
 * 数えるのに失敗しても、呼び出しは止めない（警告だけを残す）。読めなかったときの量は、このプロセスが数えた分だけになる。
 */
export class GoogleMcpUsageMeter implements GoogleMcpMeter {
  private readonly cache = new Map<string, { units: number; at: number }>();

  constructor(private readonly store: GoogleAgentStore, private readonly opts: { logger?: Logger; now?: () => number } = {}) {}

  private now(): number { return this.opts.now?.() ?? Date.now(); }

  /** 今日（太平洋時間）の、その製品の量。 */
  async unitsToday(tenantId: string, product: GoogleMcpProduct): Promise<number> {
    const day = pacificDayOf(this.now());
    const key = `${tenantId}:${day}:${product}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < REFRESH_MS) return hit.units;
    try {
      const rows = await this.store.usage(tenantId, day);
      const units = rows.find((r) => r.day === day && r.product === product)?.units ?? 0;
      for (const k of this.cache.keys()) if (k.startsWith(`${tenantId}:`) && !k.startsWith(`${tenantId}:${day}:`)) this.cache.delete(k);
      this.cache.set(key, { units, at: this.now() });
      return units;
    } catch (err) {
      this.opts.logger?.warn('Google の MCP の回数を読めませんでした', { tenantId, err });
      return hit?.units ?? 0;
    }
  }

  async check(tenantId: string, product: GoogleMcpProduct, weight: number): Promise<void> {
    if (await this.unitsToday(tenantId, product) + weight > GOOGLE_MCP_DAILY_LIMIT) {
      throw new ConnectorUnavailableError('daily-limit',
        `${GOOGLE_MCP_PRODUCTS[product].label}を AI が 1 日に使える量の上限（Google の決まり）に達しました。日本時間の 17 時（夏は 16 時）を過ぎると、また使えます`);
    }
  }

  async count(tenantId: string, product: GoogleMcpProduct, weight: number): Promise<void> {
    const day = pacificDayOf(this.now());
    const hit = this.cache.get(`${tenantId}:${day}:${product}`);
    if (hit) hit.units += weight;
    try {
      await this.store.addUsage(tenantId, { day, product, units: weight });
    } catch (err) {
      this.opts.logger?.warn('Google の MCP の回数を数えられませんでした', { tenantId, err });
    }
  }

  /** 急がない見回りを、いま動かしてよいか。 */
  async patrolAllowed(tenantId: string, product: GoogleMcpProduct): Promise<boolean> {
    return await this.unitsToday(tenantId, product) < GOOGLE_MCP_PATROL_STOP_UNITS;
  }
}
