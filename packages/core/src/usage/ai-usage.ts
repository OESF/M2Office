/**
 * @file AI の利用の記録と上限（仕様書 第6.6.2節「AI の利用の記録と上限」、ADR-0079）。
 *
 * AI を呼ぶたびに、会社・利用者・用途・モデル・トークン・費用を 1 行残す（中身は残さない）。呼ぶ側に書き忘れが出ないよう、
 * 会社ごとの推論を渡すところ（`TenantAiResolver`）で包む（{@link meterLlm}）。誰の・何のための呼び出しかは、
 * 入口（API の要求・秘書・業務の実行・ワーカーの処理）が {@link withAiUsage} で決め、包みが読む。
 *
 * 上限は月（日本の時刻の 1 日 0 時から）の円で数える。会社の上限の 8 割と 10 割で管理者に、1 人の上限に当たった人には本人に知らせる。
 * 10 割を超えたら新しい AI の利用を止める（第21.2.3節）。**始まっている業務の実行は止めない**（途中で切ると中途半端な状態が残るため）。
 * ローカル AI は費用 0 円で残し、上限には数えない。
 *
 * 前払いの残高がなくなって断られたときも、ここで受ける（第20.2.8.6節）。上限と同じ {@link AiLimitError} に直すので、
 * 秘書・業務・声・裏の処理は、上限に当たったときと同じ道で、わけを伝えて止まる。
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createPool } from '../repository/pool.js';
import { DEFAULT_AI_PER_USER_SHARE, type AiLimitSettings, type Notification } from '@m2office/shared';
import { deploymentFromEnv } from '../llm/policy.js';
import { isBalanceError } from '../llm/gemini.js';
import type { LlmProvider, LlmResponse } from '../llm/provider.js';
import type { ResearchProvider } from '../research/provider.js';
import type { Repository } from '../repository/types.js';
import { fillMonths, monthStart, monthView, previousRange, shiftMonth, AI_USAGE_MONTHS, type AiUsageMonth, type AiUsageMonthView } from './months.js';
import { audioCostJpy, costJpy, imageUsd, modelPrice, responseCost, UNKNOWN_MODEL_PRICE, usdJpy, VIDEO_USD_PER_SECOND } from '../llm/models.js';

/** 誰の・何のための呼び出しか。 */
export interface AiUsageScope {
  /** 呼び出した人。ワーカーの処理なら無し。 */
  userId?: string | null;
  /** 用途（`secretary`・`voice`・`agent:<業務の ID>`・`api:<口>`・`worker:<処理>` など）。 */
  purpose: string;
  /** 業務の実行の中なら、その実行の ID。始まっている実行は上限で止めない。 */
  runId?: string | null;
}

const scopeStore = new AsyncLocalStorage<AiUsageScope>();

/**
 * 呼び出しの持ち主と用途を決めて、その中で `fn` を動かす。中で呼ぶ AI の記録と上限の確かめに使う。
 *
 * @remarks 入れ子にすれば内側が勝つ。決めていない呼び出しは用途 `other`・利用者なしで残る
 */
export function withAiUsage<T>(scope: AiUsageScope, fn: () => T): T {
  return scopeStore.run(scope, fn);
}

/** いまの呼び出しの持ち主と用途（決めていなければ `undefined`）。 */
export function currentAiUsage(): AiUsageScope | undefined {
  return scopeStore.getStore();
}

/** 上限に当たったか残高がなくなって、AI を使えないことを伝える。API は 429 にする。 */
export class AiLimitError extends Error {
  constructor(message: string, readonly scope: 'company' | 'user' | 'platform' | 'trial' | 'balance') {
    super(message);
    this.name = 'AiLimitError';
  }
}

/** 会社の上限に当たったときの文（第21.2.3節。原則 u4）。 */
export const AI_LIMIT_COMPANY_MESSAGE = '今月の AI の利用の上限に達しました。管理者にご確認ください';
/** 1 人の上限に当たったときの文。 */
export const AI_LIMIT_USER_MESSAGE = 'あなたの今月の AI の利用が、1 人の上限に達しました。管理者にご確認ください';
/** 運営の鍵の全体の上限に当たったときの文（第23.8.14節「マスター管理画面の設定を広げる」）。 */
export const AI_LIMIT_PLATFORM_MESSAGE = '運営の側の今月の AI の上限に達したため、AI を使えません。管理者から運営にご連絡ください';
/** 体験版の期間を通した上限に当たったときの文（第23.3.2節「AI」）。 */
export const AI_LIMIT_TRIAL_MESSAGE = '体験版の AI の利用の上限に達しました。AI を使わない機能は、期限まで使えます';
/** 会社の鍵の前払いの残高がなくなったときの文（第20.2.8.6節）。 */
export const AI_BALANCE_MESSAGE = 'AI の残高がなくなりました。管理者にご確認ください';
/** 運営の鍵の残高がなくなったときの文。 */
export const AI_BALANCE_PLATFORM_MESSAGE = '運営の側の AI の残高がなくなったため、AI を使えません。運営にご連絡ください';

/** 1 回の呼び出しの記録。 */
export interface AiUsageEntry {
  userId: string | null;
  purpose: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  /** 画像の枚数・動画の秒など、トークンで数えないもの。 */
  units: number;
  /** 検索した言葉の数（Web の調べもの）。Google は、この数で料金を数える。 */
  searches?: number;
  costJpy: number;
  local: boolean;
  runId: string | null;
  /** 運営の鍵で使ったか（全体の上限に数える）。記録するときに決める。 */
  platformKey?: boolean;
}

/** 利用の数え（月の合計と人ごと・用途ごと）。 */
export interface AiUsageTotals {
  costJpy: number;
  calls: number;
  byUser: { userId: string | null; costJpy: number; calls: number }[];
  byPurpose: { purpose: string; costJpy: number; calls: number }[];
}

/** 記録の置き場。 */
export interface AiUsageStore {
  insert(tenantId: string, e: AiUsageEntry): Promise<void>;
  /** `since` から（`until` があれば、その手前まで）の合計（人ごと・用途ごと）。 */
  totals(tenantId: string, since: Date, until?: Date): Promise<AiUsageTotals>;
  /** 日本の月ごとの合計と、その月のいちばん古い記録の時刻（古い順。記録の無い月は入らない）。`since` から。 */
  monthly(tenantId: string, since: Date): Promise<(AiUsageMonth & { firstAt: Date })[]>;
  /** 検索した言葉の数の合計。`since` から。 */
  searches(tenantId: string, since: Date): Promise<number>;
  /** 日ごとの費用（日本の日付 → 円）。`since` から。 */
  daily(tenantId: string, since: Date): Promise<{ day: string; costJpy: number }[]>;
  /** 知らせを送った印を付ける。初めてなら `true`（月に 1 度だけ送るため）。 */
  markAlert(tenantId: string, month: string, level: string, userId: string): Promise<boolean>;
  /** 古い記録を消す。消した行の数。 */
  prune(tenantId: string, before: Date): Promise<number>;
}

/** 記録の置き場（PostgreSQL）。 */
export class PostgresAiUsageStore implements AiUsageStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 3, name: 'usage/ai-usage' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, sql: string, params: unknown[]): Promise<T[]> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const r = await client.query<T>(sql, params);
      await client.query('commit');
      return r.rows;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async insert(tenantId: string, e: AiUsageEntry): Promise<void> {
    await this.q(tenantId, `insert into ai_usage (tenant_id, user_id, purpose, model, input_tokens, output_tokens, units, cost_jpy, local, run_id, platform_key, searches)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [tenantId, e.userId, e.purpose.slice(0, 80), e.model, Math.round(e.inputTokens), Math.round(e.outputTokens), e.units, e.costJpy, e.local, e.runId, !!e.platformKey, e.searches ?? 0]);
  }

  async searches(tenantId: string, since: Date): Promise<number> {
    const rows = await this.q<{ n: number }>(tenantId,
      'select coalesce(sum(searches), 0)::int as n from ai_usage where tenant_id = $1 and at >= $2 and not local', [tenantId, since.toISOString()]);
    return rows[0]?.n ?? 0;
  }

  async totals(tenantId: string, since: Date, until?: Date): Promise<AiUsageTotals> {
    const rows = await this.q<{ user_id: string | null; purpose: string; cost: number; calls: number }>(tenantId,
      `select user_id, purpose, coalesce(sum(cost_jpy), 0)::float8 as cost, count(*)::int as calls
         from ai_usage where tenant_id = $1 and at >= $2 and ($3::timestamptz is null or at < $3) group by user_id, purpose`,
      [tenantId, since.toISOString(), until?.toISOString() ?? null]);
    const byUser = new Map<string | null, { userId: string | null; costJpy: number; calls: number }>();
    const byPurpose = new Map<string, { purpose: string; costJpy: number; calls: number }>();
    let cost = 0;
    let calls = 0;
    for (const r of rows) {
      cost += r.cost;
      calls += r.calls;
      const u = byUser.get(r.user_id) ?? { userId: r.user_id, costJpy: 0, calls: 0 };
      u.costJpy += r.cost; u.calls += r.calls; byUser.set(r.user_id, u);
      const key = purposeGroup(r.purpose);
      const p = byPurpose.get(key) ?? { purpose: key, costJpy: 0, calls: 0 };
      p.costJpy += r.cost; p.calls += r.calls; byPurpose.set(key, p);
    }
    const sort = <X extends { costJpy: number }>(xs: X[]) => xs.sort((a, b) => b.costJpy - a.costJpy);
    return { costJpy: cost, calls, byUser: sort([...byUser.values()]), byPurpose: sort([...byPurpose.values()]) };
  }

  async daily(tenantId: string, since: Date): Promise<{ day: string; costJpy: number }[]> {
    const rows = await this.q<{ day: string; cost: number }>(tenantId,
      `select to_char(at at time zone 'Asia/Tokyo', 'YYYY-MM-DD') as day, coalesce(sum(cost_jpy), 0)::float8 as cost
         from ai_usage where tenant_id = $1 and at >= $2 group by 1 order by 1`, [tenantId, since.toISOString()]);
    return rows.map((r) => ({ day: r.day, costJpy: r.cost }));
  }

  async monthly(tenantId: string, since: Date): Promise<(AiUsageMonth & { firstAt: Date })[]> {
    const rows = await this.q<{ month: string; cost: number; calls: number; first_at: Date | string }>(tenantId,
      `select to_char(at at time zone 'Asia/Tokyo', 'YYYY-MM') as month, coalesce(sum(cost_jpy), 0)::float8 as cost, count(*)::int as calls, min(at) as first_at
         from ai_usage where tenant_id = $1 and at >= $2 group by 1 order by 1`, [tenantId, since.toISOString()]);
    return rows.map((r) => ({ month: r.month, costJpy: r.cost, calls: r.calls, firstAt: new Date(r.first_at) }));
  }

  async markAlert(tenantId: string, month: string, level: string, userId: string): Promise<boolean> {
    const rows = await this.q<{ month: string }>(tenantId,
      `insert into ai_usage_alerts (tenant_id, month, level, user_id) values ($1,$2,$3,$4) on conflict do nothing returning month`,
      [tenantId, month, level, userId]);
    return rows.length > 0;
  }

  async prune(tenantId: string, before: Date): Promise<number> {
    const rows = await this.q<{ id: string }>(tenantId, `delete from ai_usage where tenant_id = $1 and at < $2 returning id`, [tenantId, before.toISOString()]);
    return rows.length;
  }
}

/**
 * 用途を、利用状況に並べるまとまりにする（`agent:<ID>` は業務ごと、`api:columns/...` は口の最初の段まで、`eval:<問題集>` は 1 つに）。
 */
export function purposeGroup(purpose: string): string {
  if (purpose.startsWith('eval:')) return 'eval';
  const m = /^(api|worker):([^/:]+)/.exec(purpose);
  return m ? `${m[1]}:${m[2]}` : purpose;
}

/** 日本の時刻の月（`YYYY-MM`）と、その月の初め（UTC の時刻）。 */
export function jstMonth(now: Date): { month: string; start: Date } {
  const jst = new Date(now.getTime() + 9 * 3_600_000);
  const y = jst.getUTCFullYear();
  const m = jst.getUTCMonth();
  return { month: `${y}-${String(m + 1).padStart(2, '0')}`, start: new Date(Date.UTC(y, m, 1) - 9 * 3_600_000) };
}

/** 会社の上限の決め方に要るもの。 */
export interface AiLimitSource {
  /** 会社の設定の上限。 */
  limits(tenantId: string): Promise<AiLimitSettings>;
  /** 推論の鍵の出どころ（運営一括か、会社の鍵か）。 */
  source(tenantId: string): Promise<'platform' | 'tenant' | 'none'>;
}

/**
 * 実際に効く会社の月の上限（円）。
 *
 * @param platformCap 配備の既定（`AI_MONTHLY_LIMIT_JPY`）。運営一括の会社は、これを超えて上げられない
 * @returns 上限なしなら `null`
 */
export function effectiveMonthlyLimit(limits: AiLimitSettings, source: 'platform' | 'tenant' | 'none', platformCap: number | null): number | null {
  if (source === 'tenant') return limits.monthlyJpy;
  if (platformCap === null) return limits.monthlyJpy;
  return limits.monthlyJpy === null ? platformCap : Math.min(limits.monthlyJpy, platformCap);
}

/** 上限の確かめの結果。 */
export interface AiLimitCheck {
  /** 止めるなら理由。 */
  blocked: AiLimitError | null;
  monthlyJpy: number | null;
  usedJpy: number;
}

/** 運営の鍵の全体の上限（第23.8.14節「マスター管理画面の設定を広げる」）。 */
export interface PlatformAiCap {
  /** 全社の月の上限（円）。無ければ `null`。 */
  platformCapJpy(): number | null;
  /** 運営の鍵での全社の合計（円。`since` から）。 */
  platformTotal(since: Date): Promise<number>;
  /** 手元で使った分を、覚えている合計に足す。 */
  addPlatformUsage(costJpy: number): void;
  /** 運営の鍵での全社の、検索した言葉の数（`since` から）。 */
  platformSearches(since: Date): Promise<number>;
  /** 運営の鍵の残高がなくなった・戻ったことを残す（マスター管理画面に出る）。 */
  markBalance(empty: boolean): Promise<void>;
}

export interface AiUsageMeterDeps {
  store: AiUsageStore;
  limits: AiLimitSource;
  /**
   * 運営一括の会社の上限の既定（円）。無ければ `null`。マスター管理画面で変えられるときは、いまの値を返す関数を渡す
   */
  platformCap: number | null | (() => number | null);
  /** 運営の鍵の全体の上限。無ければ確かめない。 */
  platform?: PlatformAiCap;
  /** 会社の鍵が無いときに使う鍵が、会社とは別の運営のものか（クラウドの形）。残高切れの文と知らせ先を分ける。 */
  operatorKey?: boolean;
  /**
   * 体験版の期間を通した上限（第23.3.2節「AI」）。体験用の会社なら上限（円）と始めた日時を返し、ほかの会社は `null`。
   * 月の上限ではなく、月をまたいでも戻らない
   */
  trial?: (tenantId: string) => Promise<{ capJpy: number; since: Date } | null>;
  /** 知らせを残す（管理者・本人）。 */
  notify(n: Notification): Promise<void>;
  /** 会社の管理者の ID。 */
  admins(tenantId: string): Promise<string[]>;
  now?: () => Date;
  /** 記録に失敗したことを残す。記録の失敗で AI の呼び出しを止めない。 */
  onError?(err: unknown): void;
}

/** 合計を覚えておく時間（ミリ秒）。呼び出しのたびにデータベースを数えないため。 */
const CACHE_MS = 60_000;

/** 残高がなくなったあと、裏の処理を休む時間（ミリ秒。第20.2.8.6節）。過ぎたら 1 回だけ試す。 */
const BALANCE_PAUSE_MS = 3_600_000;

/** 運営の鍵を使う会社の、残高と検索の数を覚える名前（同じ鍵なので 1 つにまとめる）。 */
const PLATFORM = '*platform';

/**
 * AI の利用の記録と上限の確かめ。
 *
 * @remarks 合計はデータベースから 1 分ごとに読み直し、その間の呼び出しは手元で足す（複数のプロセスの差は 1 分で埋まる）
 */
export class AiUsageMeter {
  private readonly cache = new Map<string, { at: number; month: string; total: number; byUser: Map<string, number> }>();
  private readonly sources = new Map<string, { at: number; source: 'platform' | 'tenant' | 'none' }>();
  private readonly trials = new Map<string, { at: number; info: { capJpy: number; since: Date } | null; total: number }>();

  /** 残高がなくなった鍵と、裏の処理を休む期限。 */
  private readonly emptied = new Map<string, number>();
  /** 鍵ごとの、今月の検索した言葉の数（1 分覚え、その間は手元で足す）。 */
  private readonly searched = new Map<string, { at: number; month: string; count: number }>();

  constructor(private readonly deps: AiUsageMeterDeps) {}

  /** その会社の鍵の名前（運営の鍵は、どの会社でも同じ 1 つ）。 */
  private async keyOf(tenantId: string): Promise<string> {
    return (await this.sourceOf(tenantId)) === 'platform' ? PLATFORM : tenantId;
  }

  /** 残高切れの文。運営の鍵なら運営に、会社の鍵なら管理者に伝えてもらう。 */
  private balanceError(key: string): AiLimitError {
    return new AiLimitError(key === PLATFORM && this.deps.operatorKey ? AI_BALANCE_PLATFORM_MESSAGE : AI_BALANCE_MESSAGE, 'balance');
  }

  /**
   * 残高がなくなって断られたことを受け、裏の処理を 1 時間休ませ、管理者に 1 日に 1 度だけ知らせる（第20.2.8.6節）。
   *
   * @returns 呼んだ側に投げる誤り
   * @remarks 知らせに失敗しても、誤りは返す。運営の鍵なら、マスター管理画面に出す印も付ける
   */
  async balanceEmpty(tenantId: string): Promise<AiLimitError> {
    const key = await this.keyOf(tenantId);
    const error = this.balanceError(key);
    const now = this.now();
    this.emptied.set(key, now.getTime() + BALANCE_PAUSE_MS);
    try {
      if (key === PLATFORM) await this.deps.platform?.markBalance(true);
      const day = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
      if (await this.deps.store.markAlert(tenantId, day, 'balance', '')) {
        const what = key === PLATFORM && this.deps.operatorKey
          ? '運営の側の AI の残高がなくなりました。運営にご連絡ください。'
          : 'Gemini の鍵の、前払いの残高がなくなりました。Google AI Studio の請求の画面で、残高を足してください。';
        for (const admin of await this.deps.admins(tenantId)) {
          await this.deps.notify(this.notice(tenantId, admin, 'usage', 'AI の残高がなくなりました',
            `${what}\n\n秘書・声・業務・朝のブリーフ・メールの見回りなど、AI を使うものが止まっています。残高が戻れば、そのまま使えます。裏の処理は 1 時間ごとに試し、戻っていれば続けます。その間に失敗した業務は、もう一度実行してください。`));
        }
      }
    } catch (err) {
      this.deps.onError?.(err);
    }
    return error;
  }

  /**
   * 残高がなくなっていて、裏の処理を休む間か。
   *
   * @returns 休むなら投げる誤り。1 時間たっていれば 1 回だけ通す（`null`）。答えが返れば、休むのをやめる
   */
  async balancePaused(tenantId: string): Promise<AiLimitError | null> {
    if (this.emptied.size === 0) return null;
    const key = await this.keyOf(tenantId);
    const until = this.emptied.get(key);
    if (until === undefined) return null;
    const now = this.now().getTime();
    if (now < until) return this.balanceError(key);
    this.emptied.set(key, now + BALANCE_PAUSE_MS);
    return null;
  }

  /**
   * 今回の検索のうち、料金のかかる言葉の数（第20.2.8.5節）。鍵ごとに月 {@link FREE_SEARCHES} 個までは無料。
   *
   * @remarks 数えられなければ、すべて料金がかかるとみなす（少なく見せない）
   */
  async billableSearches(tenantId: string, searches: number): Promise<number> {
    if (searches <= 0) return 0;
    try {
      const key = await this.keyOf(tenantId);
      const now = this.now();
      const { month, start } = jstMonth(now);
      let hit = this.searched.get(key);
      if (!hit || hit.month !== month || now.getTime() - hit.at >= CACHE_MS) {
        const count = key === PLATFORM && this.deps.platform ? await this.deps.platform.platformSearches(start) : await this.deps.store.searches(tenantId, start);
        hit = { at: now.getTime(), month, count };
        this.searched.set(key, hit);
      }
      hit.count += searches;
      return Math.min(searches, Math.max(0, hit.count - FREE_SEARCHES));
    } catch (err) {
      this.deps.onError?.(err);
      return searches;
    }
  }

  /** 推論の鍵の出どころ（1 分覚える。記録のたびにデータベースを読まないため）。 */
  private async sourceOf(tenantId: string): Promise<'platform' | 'tenant' | 'none'> {
    const now = this.now().getTime();
    const hit = this.sources.get(tenantId);
    if (hit && now - hit.at < CACHE_MS) return hit.source;
    const source = await this.deps.limits.source(tenantId);
    this.sources.set(tenantId, { at: now, source });
    return source;
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /** 今月の合計（覚えていればそれ）。 */
  private async month(tenantId: string): Promise<{ month: string; total: number; byUser: Map<string, number> }> {
    const now = this.now();
    const { month, start } = jstMonth(now);
    const hit = this.cache.get(tenantId);
    if (hit && hit.month === month && now.getTime() - hit.at < CACHE_MS) return hit;
    const t = await this.deps.store.totals(tenantId, start);
    const next = { at: now.getTime(), month, total: t.costJpy, byUser: new Map(t.byUser.filter((u) => u.userId).map((u) => [u.userId!, u.costJpy])) };
    this.cache.set(tenantId, next);
    return next;
  }

  /** 会社の実際の上限（円）。上限なしなら `null`。 */
  async monthlyLimit(tenantId: string): Promise<number | null> {
    const [limits, source] = await Promise.all([this.deps.limits.limits(tenantId), this.deps.limits.source(tenantId)]);
    return effectiveMonthlyLimit(limits, source, this.platformCap());
  }

  /** 1 人の上限の割合。 */
  private async share(tenantId: string): Promise<number> {
    const s = (await this.deps.limits.limits(tenantId)).perUserShare;
    return Number.isFinite(s) && s > 0 && s <= 1 ? s : DEFAULT_AI_PER_USER_SHARE;
  }

  /**
   * 新しい AI の利用を始めてよいか。
   *
   * @param userId 使う人（ワーカーの処理なら無し）
   */
  async check(tenantId: string, userId?: string | null): Promise<AiLimitCheck> {
    // 運営の鍵の全体の上限（会社の上限より先に見る。会社の上限が無い会社も止める）
    const platformBlocked = await this.platformBlocked(tenantId);
    if (platformBlocked) return { blocked: platformBlocked, monthlyJpy: await this.monthlyLimit(tenantId), usedJpy: (await this.month(tenantId)).total };
    // 体験版の期間を通した上限（月の上限より先に見る）
    const trial = await this.trialOf(tenantId);
    if (trial?.info && trial.total >= trial.info.capJpy) {
      return { blocked: new AiLimitError(AI_LIMIT_TRIAL_MESSAGE, 'trial'), monthlyJpy: await this.monthlyLimit(tenantId), usedJpy: trial.total };
    }
    const limit = await this.monthlyLimit(tenantId);
    if (limit === null) return { blocked: null, monthlyJpy: null, usedJpy: 0 };
    const m = await this.month(tenantId);
    if (m.total >= limit) return { blocked: new AiLimitError(AI_LIMIT_COMPANY_MESSAGE, 'company'), monthlyJpy: limit, usedJpy: m.total };
    if (userId) {
      const mine = m.byUser.get(userId) ?? 0;
      if (mine >= limit * (await this.share(tenantId))) return { blocked: new AiLimitError(AI_LIMIT_USER_MESSAGE, 'user'), monthlyJpy: limit, usedJpy: m.total };
    }
    return { blocked: null, monthlyJpy: limit, usedJpy: m.total };
  }

  /**
   * 運営の鍵の全体の上限に当たっているか。当たっていれば、その会社の管理者に月に 1 度だけ知らせる。
   *
   * @returns 当たっていれば止める理由。運営の鍵を使わない会社・上限が無いときは `null`
   */
  private async platformBlocked(tenantId: string): Promise<AiLimitError | null> {
    const p = this.deps.platform;
    const cap = p?.platformCapJpy() ?? null;
    if (!p || cap === null || (await this.sourceOf(tenantId)) !== 'platform') return null;
    const { month, start } = jstMonth(this.now());
    if ((await p.platformTotal(start)) < cap) return null;
    if (await this.deps.store.markAlert(tenantId, month, 'platform', '').catch(() => false)) {
      for (const admin of await this.deps.admins(tenantId)) {
        await this.deps.notify(this.notice(tenantId, admin, 'usage', '運営の側の AI の上限に達しました',
          '運営の側の今月の AI の上限に達したため、新しい業務と、AI を使う秘書への依頼を止めています。\n\n運営にご連絡ください。翌月の 1 日に戻ります。')).catch(() => undefined);
      }
    }
    return new AiLimitError(AI_LIMIT_PLATFORM_MESSAGE, 'platform');
  }

  /** 体験版の上限と、始めてからの合計（1 分覚える）。体験用の会社でなければ `null`。 */
  private async trialOf(tenantId: string): Promise<{ info: { capJpy: number; since: Date } | null; total: number } | null> {
    if (!this.deps.trial) return null;
    const now = this.now().getTime();
    const hit = this.trials.get(tenantId);
    if (hit && now - hit.at < CACHE_MS) return hit;
    const info = await this.deps.trial(tenantId);
    const total = info ? (await this.deps.store.totals(tenantId, info.since)).costJpy : 0;
    const next = { at: now, info, total };
    this.trials.set(tenantId, next);
    return next;
  }

  /**
   * 体験版の 8 割・10 割の知らせ（体験の間に 1 度だけ。ゲストに送る）。
   */
  private async trialAlerts(tenantId: string): Promise<void> {
    const t = await this.trialOf(tenantId);
    if (!t?.info) return;
    const yen = (v: number) => `${Math.round(v).toLocaleString('ja-JP')} 円`;
    for (const [level, ratio, title] of [
      ['trial-100', 1, '体験版の AI の利用が上限に達しました'],
      ['trial-80', 0.8, '体験版の AI の利用が上限の 8 割を超えました'],
    ] as const) {
      if (t.total < t.info.capJpy * ratio) continue;
      if (!(await this.deps.store.markAlert(tenantId, 'trial', level, ''))) break;
      const body = `これまで ${yen(t.total)} / 上限 ${yen(t.info.capJpy)}\n\n${level === 'trial-100' ? 'AI を使う機能を止めています。AI を使わない機能は、期限まで使えます。' : '上限に達すると、AI を使う機能が止まります。'}`;
      for (const admin of await this.deps.admins(tenantId)) await this.deps.notify(this.notice(tenantId, admin, 'usage', title, body));
      break;
    }
  }

  /** 止めるべきなら投げる（{@link check} の短い形）。 */
  async assert(tenantId: string, userId?: string | null): Promise<void> {
    const r = await this.check(tenantId, userId);
    if (r.blocked) throw r.blocked;
  }

  /**
   * 1 回の呼び出しを残し、上限の知らせが要れば送る。
   *
   * @remarks 失敗しても投げない（記録の失敗で業務を止めない）
   */
  async record(tenantId: string, e: AiUsageEntry): Promise<void> {
    try {
      // 運営の鍵で使ったかを残す（全体の上限に数える）
      const platformKey = !e.local && (await this.sourceOf(tenantId)) === 'platform';
      await this.deps.store.insert(tenantId, { ...e, platformKey });
      if (platformKey) this.deps.platform?.addPlatformUsage(e.costJpy);
      // 答えが返ったので、残高は戻っている
      if (!e.local) {
        this.emptied.delete(platformKey ? PLATFORM : tenantId);
        if (platformKey) await this.deps.platform?.markBalance(false);
      }
      const hit = this.cache.get(tenantId);
      if (hit) {
        hit.total += e.costJpy;
        if (e.userId) hit.byUser.set(e.userId, (hit.byUser.get(e.userId) ?? 0) + e.costJpy);
      }
      const trial = this.trials.get(tenantId);
      if (trial?.info) trial.total += e.costJpy;
      if (e.costJpy > 0) await this.alerts(tenantId, e.userId);
      if (e.costJpy > 0) await this.trialAlerts(tenantId);
    } catch (err) {
      this.deps.onError?.(err);
    }
  }

  /** 8 割・10 割・1 人の上限の知らせ（月に 1 度だけ）。 */
  private async alerts(tenantId: string, userId: string | null): Promise<void> {
    const limit = await this.monthlyLimit(tenantId);
    if (limit === null || limit <= 0) return;
    const m = await this.month(tenantId);
    const yen = (v: number) => `${Math.round(v).toLocaleString('ja-JP')} 円`;
    for (const [level, ratio, title] of [
      ['100', 1, '今月の AI の利用が上限に達しました'],
      ['80', 0.8, '今月の AI の利用が上限の 8 割を超えました'],
    ] as const) {
      if (m.total < limit * ratio) continue;
      if (!(await this.deps.store.markAlert(tenantId, m.month, level, ''))) break;
      const body = `今月 ${yen(m.total)} / 上限 ${yen(limit)}\n\n${level === '100' ? '新しい業務と、AI を使う秘書への依頼を止めています。\n上限を上げればすぐに使えます。' : '上限に達すると、新しい AI の利用を止めます。'}`;
      for (const admin of await this.deps.admins(tenantId)) await this.deps.notify(this.notice(tenantId, admin, 'usage', title, body));
      break;
    }
    if (userId) {
      const mine = m.byUser.get(userId) ?? 0;
      const cap = limit * (await this.share(tenantId));
      if (mine >= cap && (await this.deps.store.markAlert(tenantId, m.month, 'user', userId))) {
        await this.deps.notify(this.notice(tenantId, userId, 'usageSelf', 'あなたの今月の AI の利用が、1 人の上限に達しました',
          `今月 ${yen(mine)} / 1 人の上限 ${yen(cap)}\n\n新しい AI の利用を止めています。\n必要なら管理者に相談してください。`));
      }
    }
  }

  /**
   * 暴走の見張り（前の 14 日の平均の 3 倍を超えた日を、止めずに管理者に知らせる）。ワーカーが 1 日 1 回呼ぶ。
   *
   * @returns 知らせたか
   */
  async watchSpike(tenantId: string): Promise<boolean> {
    const now = this.now();
    const days = await this.deps.store.daily(tenantId, new Date(now.getTime() - 16 * 86_400_000));
    const today = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
    const done = days.filter((d) => d.day < today);
    const last = done[done.length - 1];
    if (!last) return false;
    const before = done.slice(0, -1).slice(-14);
    if (before.length < 7) return false;
    const avg = before.reduce((a, d) => a + d.costJpy, 0) / before.length;
    // 小さな額の揺れでは知らせない（1 日 100 円まで）
    if (last.costJpy < 100 || last.costJpy < avg * 3) return false;
    if (!(await this.deps.store.markAlert(tenantId, last.day, 'spike', ''))) return false;
    const yen = (v: number) => `${Math.round(v).toLocaleString('ja-JP')} 円`;
    for (const admin of await this.deps.admins(tenantId)) {
      await this.deps.notify(this.notice(tenantId, admin, 'usage', `${last.day} の AI の利用がふだんより多くなっています`,
        `その日 ${yen(last.costJpy)}（前の 14 日の平均 ${yen(avg)}）\n\n止めてはいません。\n利用状況で用途と人を確かめてください。`));
    }
    return true;
  }

  /** 古い記録を消す。 */
  async prune(tenantId: string, before: Date): Promise<number> {
    return this.deps.store.prune(tenantId, before);
  }

  /** `since` からの合計（利用状況の画面）。 */
  async totals(tenantId: string, since: Date): Promise<AiUsageTotals> {
    return this.deps.store.totals(tenantId, since);
  }

  /**
   * 1 か月の内訳と、前の月からの増減（利用状況の画面。第6.6.2節「月ごとの比較」）。
   *
   * @param month 見る月（`YYYY-MM`）。省くと今月
   * @returns 選べる月（記録が始まった月から今月まで、12 か月まで）に無ければ `null`
   */
  async monthView(tenantId: string, month?: string): Promise<AiUsageMonthView | null> {
    const now = this.now();
    const current = jstMonth(now).month;
    const rows = await this.deps.store.monthly(tenantId, monthStart(shiftMonth(current, -AI_USAGE_MONTHS)));
    const months = fillMonths(rows, current);
    const target = month ?? current;
    if (!months.some((m) => m.month === target)) return null;
    const range = previousRange(target, now, rows[0]?.firstAt ?? null);
    const [totals, prevTotals] = await Promise.all([
      this.deps.store.totals(tenantId, monthStart(target), monthStart(shiftMonth(target, 1))),
      range ? this.deps.store.totals(tenantId, range.from, range.until) : null,
    ]);
    return monthView({ month: target, current, months, totals, range, prevTotals });
  }

  /** 1 人の上限（円）。会社に上限が無ければ `null`。 */
  async userLimit(tenantId: string): Promise<number | null> {
    const limit = await this.monthlyLimit(tenantId);
    return limit === null ? null : limit * (await this.share(tenantId));
  }

  /** 運営一括の会社の上限の既定（運営一括の会社が上げられる上限。マスター管理画面か配備の設定）。 */
  platformCap(): number | null {
    const c = this.deps.platformCap;
    return typeof c === 'function' ? c() : c;
  }

  /** 覚えている合計を捨てる（上限を変えたとき）。 */
  forget(tenantId: string): void {
    this.cache.delete(tenantId);
  }

  private notice(tenantId: string, userId: string, kind: 'usage' | 'usageSelf', title: string, body: string): Notification {
    return { id: randomUUID(), tenantId, userId, kind, title, body, runId: null, readAt: null, createdAt: this.now().toISOString() };
  }
}

/**
 * 読み上げ 1 秒の費用の目安（米ドル）。音の出力は 1 秒 25 トークンで、そのモデルのその日の出力の単価を当てる
 * （`gemini-3.8-flash-tts` は 2026 年中 9 ドル、2027-01-01 から 18 ドル。第20.2.2節）。表に無いモデルは高いほうで数える。
 */
export const speechUsdPerSecond = (model: string) => 25 * (modelPrice(model) ?? UNKNOWN_MODEL_PRICE).outputUsd / 1_000_000;
/** 検索した言葉 1 個の費用（米ドル。Google 検索のグラウンディング。2027-01-02 に Google の料金表で確認）。 */
const GROUNDING_USD = 0.014;
/** 鍵ごとに、月に無料で検索できるとみなす言葉の数。Google の枠は 5,000 個だが、返事に載る数より請求が多いことがあるため、手前で区切る。 */
export const FREE_SEARCHES = 4_000;

const yenOf = (usd: number) => Math.round(usd * usdJpy() * 10_000) / 10_000;

/** 裏の処理の呼び出しか（業務の実行は含まない。人が待っている呼び出しは、残高を足したらすぐ使えるよう、休ませない）。 */
const inBackground = (s: AiUsageScope) => !s.runId && /^worker(:|$)/.test(s.purpose);

/**
 * 会社の推論を包み、呼び出しの前に上限を確かめ、呼び出しの後に記録する。
 *
 * @param local ローカル AI か（費用 0 円で残し、上限で止めない）。自動テスト用のスタブ（`stub`）は推論しないので 0 円で残し、運営の鍵の費用に数えないが、
 *   上限では止める（上限の働きを自動テストで確かめられるように、クラウドの推論と同じ止め方にする）
 * @remarks 業務の実行の中の呼び出し（`runId` がある）は止めない。始まった実行を途中で切らないため（第21.2.3節）
 */
export function meterLlm(tenantId: string, inner: LlmProvider, meter: AiUsageMeter, local = false): LlmProvider {
  if (inner.name === 'unconfigured') return inner;
  const limited = !local;
  local = local || inner.name === 'stub';
  const scope = () => currentAiUsage() ?? { purpose: 'other' };
  const guard = async () => {
    const s = scope();
    if (!limited || s.runId) return;
    await meter.assert(tenantId, s.userId ?? null);
    await rest();
  };
  /** 残高がなくなっている間、裏の処理は呼ばずに止める（第20.2.8.6節）。 */
  const rest = async () => {
    const paused = limited && inBackground(scope()) ? await meter.balancePaused(tenantId) : null;
    if (paused) throw paused;
  };
  /** 1 回呼ぶ。残高がなくなって断られたら、わけの分かる誤りに直す。 */
  const ask = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (!local && isBalanceError(err)) throw await meter.balanceEmpty(tenantId);
      throw err;
    }
  };
  const logText = (res: LlmResponse) => {
    const c = responseCost(res);
    log({ model: res.model ?? null, inputTokens: c.input, outputTokens: c.output, units: 0, costJpy: local ? 0 : c.costJpy });
  };
  const log = (e: Omit<AiUsageEntry, 'userId' | 'purpose' | 'runId' | 'local'>) => {
    const s = scope();
    void meter.record(tenantId, { ...e, userId: s.userId ?? null, purpose: s.purpose, runId: s.runId ?? null, local });
  };
  const text = async (fn: () => Promise<LlmResponse>): Promise<LlmResponse> => {
    await guard();
    const res = await ask(fn);
    logText(res);
    return res;
  };
  const wrapped: LlmProvider = { name: inner.name, complete: (req) => text(() => inner.complete(req)) };
  if (inner.completeStream) wrapped.completeStream = (req, onText) => text(() => inner.completeStream!(req, onText));
  // 道具を使う会話（第48.6節）。費用は文と同じく数える
  if (inner.completeTools) {
    wrapped.completeTools = async (req) => {
      await guard();
      const res = await ask(() => inner.completeTools!(req));
      logText(res);
      return res;
    };
  }
  if (inner.readImage) wrapped.readImage = (req) => text(() => inner.readImage!(req));
  if (inner.extractFromImage) wrapped.extractFromImage = (req) => text(() => inner.extractFromImage!(req));
  // 録音の文字起こし（第9.4.5節）。音声の入力は文章より単価が高い
  if (inner.transcribeAudio) {
    wrapped.transcribeAudio = async (req) => {
      await guard();
      const out = await ask(() => inner.transcribeAudio!(req));
      log({ model: out.model, inputTokens: out.inputTokens, outputTokens: out.outputTokens, units: 0, costJpy: local ? 0 : audioCostJpy(out.model, out.inputTokens, out.outputTokens, new Date(), out) });
      return out;
    };
  }
  if (inner.generateImage) {
    wrapped.generateImage = async (req) => {
      await guard();
      const out = await ask(() => inner.generateImage!(req));
      log({ model: 'image', inputTokens: 0, outputTokens: 0, units: out ? 1 : 0, costJpy: local || !out ? 0 : yenOf(imageUsd(req.model, req.size)) });
      return out;
    };
  }
  if (inner.generateVideo) {
    wrapped.generateVideo = async (req) => {
      await guard();
      const out = await ask(() => inner.generateVideo!(req));
      // 費用は動画ができたときだけかかる（断られた依頼・できなかった依頼は 0）
      const seconds = out ? req.seconds : 0;
      log({ model: req.model, inputTokens: 0, outputTokens: 0, units: seconds, costJpy: local ? 0 : yenOf(seconds * VIDEO_USD_PER_SECOND) });
      return out;
    };
  }
  if (inner.generateSpeech) {
    wrapped.generateSpeech = async (req) => {
      await guard();
      const out = await ask(() => inner.generateSpeech!(req));
      const seconds = out ? out.durationMs / 1000 : 0;
      log({ model: req.model, inputTokens: 0, outputTokens: Math.round(seconds * 25), units: Math.round(seconds), costJpy: local ? 0 : yenOf(seconds * speechUsdPerSecond(req.model)) });
      return out;
    };
  }
  // 埋め込み（知識の意味の検索。第11.7.6.1節）。上限は確かめない（質問の埋め込みは答えを止めないため。ワーカーの埋め込みも同じ）
  if (inner.embed) {
    wrapped.embed = async (req) => {
      await rest();
      const out = await ask(() => inner.embed!(req));
      const model = out.model.replace(/^[a-z]+:/, '');
      log({ model, inputTokens: out.inputTokens, outputTokens: 0, units: 0, costJpy: local ? 0 : costJpy(model, out.inputTokens, 0) });
      return out;
    };
  }
  return wrapped;
}

/**
 * Web の調べものを包む（上限の確かめと記録）。
 *
 * @param model 調べものに使うモデル（費用の単価を引く）
 */
export function meterResearch(tenantId: string, inner: ResearchProvider, meter: AiUsageMeter, model: string): ResearchProvider {
  return {
    name: inner.name,
    research: async (topic, opts) => {
      const s = currentAiUsage() ?? { purpose: 'other' };
      if (!s.runId) await meter.assert(tenantId, s.userId ?? null);
      const paused = inBackground(s) ? await meter.balancePaused(tenantId) : null;
      if (paused) throw paused;
      let out;
      try {
        out = await inner.research(topic, opts);
      } catch (err) {
        if (isBalanceError(err)) throw await meter.balanceEmpty(tenantId);
        throw err;
      }
      const real = out.source === 'gemini';
      const res = { ...out, model: out.model ?? model };
      const c = responseCost(res);
      const searches = real ? out.queries.length : 0;
      void meter.billableSearches(tenantId, searches).then((billed) => meter.record(tenantId, {
        userId: s.userId ?? null, purpose: s.purpose, runId: s.runId ?? null, local: !real, model: res.model,
        inputTokens: c.input, outputTokens: c.output, units: 1, searches, costJpy: real ? c.costJpy + yenOf(billed * GROUNDING_USD) : 0,
      }));
      return out;
    },
  };
}

/** 音声の対話の使った量（Gemini Live の知らせ）を記録に直す。 */
export function voiceUsageEntry(scope: AiUsageScope, model: string, inputTokens: number, outputTokens: number): AiUsageEntry {
  return {
    userId: scope.userId ?? null, purpose: 'voice', runId: null, local: false, model,
    inputTokens, outputTokens, units: 0, costJpy: costJpy(model, inputTokens, outputTokens),
  };
}

/**
 * 配備の設定（環境変数）から、AI の利用の記録と上限を組み立てる（API とワーカーで同じものを使う）。
 *
 * @param env `AI_MONTHLY_LIMIT_JPY`（運営一括の会社の月の上限の既定と、上げられる上限。無ければ上限なし）
 */
export function aiUsageMeterFromEnv(opts: {
  repo: Pick<Repository, 'getTenantSettings' | 'getTenantCredential' | 'listUsers' | 'createNotification'>;
  connectionString: string;
  env: Record<string, string | undefined>;
  onError?: (err: unknown) => void;
  /**
   * マスター管理画面の運営の設定（第23.8.14節）。与えれば、会社ごとの上限の既定をここから読み、運営の鍵の全体の上限も確かめる
   */
  platform?: PlatformAiCap & { tenantCapJpy(): number | null };
  /** 体験版の期間を通した上限（第23.3.2節「AI」）。体験用の会社だけが返す。 */
  trial?: AiUsageMeterDeps['trial'];
}): AiUsageMeter {
  const raw = Number(opts.env['AI_MONTHLY_LIMIT_JPY'] ?? '');
  const { repo, platform } = opts;
  return new AiUsageMeter({
    store: new PostgresAiUsageStore(opts.connectionString),
    platformCap: platform ? () => platform.tenantCapJpy() : Number.isFinite(raw) && raw > 0 ? raw : null,
    ...(platform ? { platform } : {}),
    operatorKey: deploymentFromEnv(opts.env) === 'cloud',
    ...(opts.trial ? { trial: opts.trial } : {}),
    limits: {
      limits: async (tenantId) => (await repo.getTenantSettings(tenantId)).aiLimits,
      source: async (tenantId) => {
        const cred = await repo.getTenantCredential(tenantId, 'gemini');
        return (cred?.meta as { mode?: string } | undefined)?.mode === 'byok' && cred?.secretEnc ? 'tenant' : 'platform';
      },
    },
    notify: (n) => repo.createNotification(n),
    admins: async (tenantId) => (await repo.listUsers(tenantId)).filter((u) => u.status === 'active' && u.roles.includes('admin')).map((u) => u.id),
    ...(opts.onError ? { onError: opts.onError } : {}),
  });
}

/**
 * これ以降の呼び出しの持ち主と用途を決める（ワーカーの起動のときに 1 度だけ。内側で {@link withAiUsage} を使えばそちらが勝つ）。
 */
export function enterAiUsage(scope: AiUsageScope): void {
  scopeStore.enterWith(scope);
}
