/**
 * @file MCP の 1 日の量の見張り（仕様書 第14.3.6.8節）。
 *
 * 数えるのは会社・製品・太平洋時間の日ごとで、道具の重みを掛ける。上限に達したら、Google に断られる前に理由を伝えて止める。
 * 上限は運営の設定から読む。見回りの間隔は `patrol.ts` が、ここの数を見て決める。
 */

import { ConnectorUnavailableError } from '../../connectors/types.js';
import type { Logger } from '../../log/logger.js';
import type { GoogleMcpMeter } from './client.js';
import { GOOGLE_MCP_DAILY_LIMIT, GOOGLE_MCP_PRODUCTS, GOOGLE_MCP_RESERVE, pacificDayOf, type GoogleMcpProduct } from './products.js';
import type { GoogleAgentStore, GoogleMcpLimits } from './store.js';

/** ほかのプロセスが数えた分を読み直すまでの間。 */
const REFRESH_MS = 15_000;
/** 上限の設定を読み直すまでの間。 */
const LIMITS_TTL_MS = 60_000;

/**
 * 数えて、上限を見張る。
 *
 * @remarks
 * 数えるのに失敗しても、呼び出しは止めない（警告だけを残す）。読めなかったときの量は、このプロセスが数えた分だけになる。
 */
export class GoogleMcpUsageMeter implements GoogleMcpMeter {
  private readonly cache = new Map<string, { units: number; at: number }>();

  constructor(private readonly store: GoogleAgentStore, private readonly opts: { logger?: Logger; now?: () => number } = {}) {}

  private limitsCache: { value: GoogleMcpLimits; at: number } | null = null;

  private now(): number { return this.opts.now?.() ?? Date.now(); }

  /** 1 日の上限と、人の頼みごとに残す分。読めなければ、前に読んだ値か、はじめの値。 */
  async limits(): Promise<GoogleMcpLimits> {
    if (this.limitsCache && this.now() - this.limitsCache.at < LIMITS_TTL_MS) return this.limitsCache.value;
    let value = this.limitsCache?.value ?? { daily: GOOGLE_MCP_DAILY_LIMIT, reserve: GOOGLE_MCP_RESERVE };
    try {
      value = await this.store.limits();
    } catch (err) {
      this.opts.logger?.warn('Google の MCP の上限の設定を読めませんでした', { err });
    }
    this.limitsCache = { value, at: this.now() };
    return value;
  }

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
    if (await this.unitsToday(tenantId, product) + weight > (await this.limits()).daily) {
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
}
