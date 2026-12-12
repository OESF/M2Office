/**
 * @file Google Workspace の API を呼んだ回数を、会社ごと・製品ごと・日ごとに数える（仕様書 第14.3.5.5節、移行 222）。
 *
 * Google の量の上限（1 日・1 プロジェクト・1 製品あたり）は、HTTP の要求の 1 回ずつに数えられる。
 * そのため、呼び直し（401・429・5xx）も 1 回として数える。数えるのは**回数だけ**で、中身と誰の呼び出しかは持たない。
 * 受け口はプロセスに 1 つ置き（{@link installGoogleUsageSink}）、呼ぶ側は {@link countGoogleCall} を呼ぶだけにする。
 * 受け口が無ければ何もしない（自動テストと、記録を持たない道具）。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';

/** 数える製品（Google の量の上限の単位）。 */
export type GoogleUsageProduct =
  | 'gmail' | 'calendar' | 'tasks' | 'chat' | 'drive' | 'docs' | 'sheets' | 'slides' | 'people' | 'meet' | 'admin';

/** 製品の一覧（表示の並び順）。 */
export const GOOGLE_USAGE_PRODUCTS: readonly GoogleUsageProduct[] = [
  'gmail', 'calendar', 'tasks', 'chat', 'drive', 'docs', 'sheets', 'slides', 'people', 'meet', 'admin',
];

/** 回数を残す日数。量の見積もり（Q-444）に、季節の波を含めて使えるだけ残す。 */
export const GOOGLE_USAGE_KEEP_DAYS = 400;

/**
 * 呼んだ URL から製品を決める。
 *
 * @returns Workspace の製品でなければ `null`（OAuth・Pub/Sub・Analytics・Gemini などは数えない）
 */
export function googleUsageProductOf(url: string): GoogleUsageProduct | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname;
  if (host === 'www.googleapis.com') {
    if (/^\/(upload\/)?drive\//.test(u.pathname)) return 'drive';
    if (u.pathname.startsWith('/calendar/')) return 'calendar';
    return null;
  }
  // スプレッドシートの印刷用の書き出し（docs.google.com）は、Drive の書き出しとして数える
  if (host === 'docs.google.com') return 'drive';
  const m = /^([a-z]+)\.googleapis\.com$/.exec(host);
  if (!m) return null;
  const name = m[1]!;
  return (GOOGLE_USAGE_PRODUCTS as readonly string[]).includes(name) ? name as GoogleUsageProduct : null;
}

/** 日本時間の日付（`YYYY-MM-DD`）。Google の量の日の区切りは太平洋時間だが、見るのは日本の会社なので日本時間で区切る。 */
export function usageDayOf(ms: number): string {
  return new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
}

/** 1 日・1 製品ぶんの回数。 */
export interface GoogleUsageRow {
  tenantId: string;
  /** 日本時間の日付（`YYYY-MM-DD`）。 */
  day: string;
  product: GoogleUsageProduct;
  calls: number;
}

/**
 * 回数の置き場。
 *
 * @remarks どの操作も会社で絞る（不変則 I-2）
 */
export interface GoogleUsageStore {
  /** 回数を足し込む（同じ日・製品があれば足す）。 */
  add(row: GoogleUsageRow): Promise<void>;
  /** `sinceDay` 以降の回数。 */
  list(tenantId: string, sinceDay: string): Promise<GoogleUsageRow[]>;
  /** `beforeDay` より前の回数を消す。 */
  prune(tenantId: string, beforeDay: string): Promise<number>;
}

/**
 * PostgreSQL の置き場。
 *
 * @remarks 問い合わせごとにトランザクションを張り、`app.tenant_id` を設定する（行単位の制限）
 */
export class PostgresGoogleUsageStore implements GoogleUsageStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'google-usage' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<T[]> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const res = await client.query<T>(text, params as never[]);
      await client.query('commit');
      return res.rows;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async add(r: GoogleUsageRow): Promise<void> {
    await this.q(r.tenantId,
      `insert into google_api_usage (tenant_id, day, product, calls) values ($1, $2, $3, $4)
       on conflict (tenant_id, day, product) do update set calls = google_api_usage.calls + excluded.calls`,
      [r.tenantId, r.day, r.product, r.calls]);
  }

  async list(tenantId: string, sinceDay: string): Promise<GoogleUsageRow[]> {
    const rows = await this.q<{ day: string; product: string; calls: string }>(tenantId,
      `select to_char(day, 'YYYY-MM-DD') as day, product, calls::text as calls
         from google_api_usage where tenant_id = $1 and day >= $2 order by day, product`,
      [tenantId, sinceDay]);
    return rows.map((r) => ({ tenantId, day: r.day, product: r.product as GoogleUsageProduct, calls: Number(r.calls) }));
  }

  async prune(tenantId: string, beforeDay: string): Promise<number> {
    const rows = await this.q<{ day: string }>(tenantId,
      `delete from google_api_usage where tenant_id = $1 and day < $2 returning day`, [tenantId, beforeDay]);
    return rows.length;
  }
}

/**
 * 回数をメモリに足し込み、まとめて置き場へ流す受け口。
 *
 * @remarks 流すのに失敗した分は、次に流すときに足し戻す（回数を落とさない）
 */
export class BufferedGoogleUsageSink {
  private pending = new Map<string, GoogleUsageRow>();

  constructor(private readonly store: GoogleUsageStore) {}

  /** 1 回ぶん数える。 */
  count(tenantId: string, product: GoogleUsageProduct, atMs: number): void {
    const day = usageDayOf(atMs);
    const key = `${tenantId}\u0000${day}\u0000${product}`;
    const hit = this.pending.get(key);
    if (hit) hit.calls++;
    else this.pending.set(key, { tenantId, day, product, calls: 1 });
  }

  /** 溜まった回数を置き場へ流す。 */
  async flush(): Promise<void> {
    if (this.pending.size === 0) return;
    const rows = [...this.pending.values()];
    this.pending = new Map();
    for (const r of rows) {
      try {
        await this.store.add(r);
      } catch {
        const key = `${r.tenantId}\u0000${r.day}\u0000${r.product}`;
        const back = this.pending.get(key);
        if (back) back.calls += r.calls;
        else this.pending.set(key, { ...r });
      }
    }
  }
}

let sink: BufferedGoogleUsageSink | null = null;

/**
 * このプロセスの受け口を置く（外すときは `null`）。
 *
 * @remarks API とワーカーの起動のときに 1 度だけ呼ぶ
 */
export function installGoogleUsageSink(next: BufferedGoogleUsageSink | null): void {
  sink = next;
}

/**
 * Google を 1 回呼んだことを数える。Workspace の製品でない URL は数えない。
 *
 * @remarks 数えるのに失敗しても呼び出し側には伝えない（本来の仕事を止めない）
 */
export function countGoogleCall(tenantId: string, url: string, atMs: number = Date.now()): void {
  if (!sink) return;
  try {
    const product = googleUsageProductOf(url);
    if (product) sink.count(tenantId, product, atMs);
  } catch {
    // 数えられなくても本来の仕事は続ける
  }
}

/**
 * 呼ぶたびに数える `fetch`。自分で `fetch` を持つ口（窓口のアカウント・ログインの記録）に渡す。
 *
 * @param base もとの `fetch`（テストで差し替える）
 */
export function countingFetch(tenantId: string, base: typeof fetch = fetch): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    countGoogleCall(tenantId, url);
    return base(input, init);
  }) as typeof fetch;
}
