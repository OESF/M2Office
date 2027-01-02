/**
 * @file PostgreSQL の接続の置き場（`pg.Pool`）を作る共通の関数。切れた接続でプロセスが落ちないようにする。
 *
 * node-postgres は、使っていない接続がデータベース側で切られると、置き場に `'error'` を出す。
 * 受け止める先が無いと Node.js はこれを捕まえられない例外として扱い、API とワーカーのプロセスごと落ちる
 * （データベースのコンテナを起動し直したときに起きた）。ここで受け止めて警告を残し、置き場はそのまま使い続ける。
 * 切れた接続は node-postgres が置き場から外すので、次の問い合わせで新しくつなぎ直す。
 *
 * ストアごとの置き場は 90 を超えるので、別々に接続を抱えると、合わせてデータベースの上限に届く。
 * 接続そのものは、つなぐ先ごとに 1 つの置き場にまとめ、プロセス全体の数を {@link SHARED_MAX} までに抑える（仕様書 第20.4.6節「資源の配分」）。
 *
 * @see 開発規約 第7章 ログ
 */

import { EventEmitter } from 'node:events';
import pg from 'pg';
import { silentLogger, type Logger } from '../log/logger.js';

/** 置き場を作るときの指定。 */
export interface PoolOptions {
  /** この置き場が、同時に使ってよい接続の数の上限。1 つの機能が、共有の接続を使い切らないため。 */
  max: number;
  /** ログに出す置き場の名前（例: `inquiries`）。どの置き場の接続が切れたかを見分けるため。 */
  name: string;
  /** 警告の書き先。省略すると {@link installPoolLogger} で置いたロガーを使う。 */
  logger?: Logger;
}

let defaultLogger: Logger = silentLogger;

/**
 * このプロセスの置き場が使うロガーを置く（外すときは `null`）。
 *
 * @remarks
 * API とワーカーの起動のときに、置き場を作る前に 1 度だけ呼ぶ。置き場は数が多く、
 * 作る場所ごとにロガーを渡すと受け渡しが広がるため、プロセスに 1 つ置く形にした。
 * 置いていないとき（自動テストや道具）は何も書かない。
 */
export function installPoolLogger(logger: Logger | null): void {
  defaultLogger = logger ?? silentLogger;
}

/** 1 つのプロセスが、つなぐ先 1 つに対して開く接続の上限。API とワーカーを足しても、PostgreSQL の既定の上限（100）に届かない数にする。 */
export const SHARED_MAX = 35;
/** 空きを待つ時間の上限（ミリ秒）。待ち合って動かなくなったときに、黙って止まらず、失敗として返すため。 */
const WAIT_MS = 30_000;

/** つなぐ先ごとの、本物の置き場。使っている {@link StorePool} が無くなったら閉じる。 */
const shared = new Map<string, { pool: pg.Pool; users: number }>();

/** このプロセスが、いま開いている接続の数（使っていないものも含む）。 */
export function openConnections(): number {
  return [...shared.values()].reduce((n, s) => n + s.pool.totalCount, 0);
}

/**
 * ストア 1 つぶんの置き場。自分では接続を持たず、共有の置き場から借りる。
 *
 * @remarks 使い方は `pg.Pool` の `query`・`connect`・`end` と同じ。同時に使う数だけを、ここで数えて抑える。
 * 接続はほかのストアと使い回すので、**接続に残る設定（`set_config(…, false)`・`set role`・一時の表）を使わない。** 会社の ID は、取引の中だけで効く形で入れる
 */
class StorePool extends EventEmitter {
  private busy = 0;
  private readonly waiting: (() => void)[] = [];
  private closed = false;

  constructor(private readonly key: string, private readonly max: number) {
    super();
    const s = shared.get(key) ?? { pool: newShared(key), users: 0 };
    s.users++;
    shared.set(key, s);
  }

  async connect(): Promise<pg.PoolClient> {
    if (this.closed) throw new Error('Cannot use a pool after calling end on the pool');
    const { pool } = shared.get(this.key)!;
    if (this.busy >= this.max) await new Promise<void>((go) => { this.waiting.push(go); });
    else this.busy++;
    let client: pg.PoolClient;
    try { client = await pool.connect(); } catch (err) { this.free(); throw err; }
    const give = client.release;
    client.release = (err) => { client.release = give; give.call(client, err); this.free(); };
    return client;
  }

  /** 使い終わった 1 つぶんを、待っている先頭に渡す。 */
  private free(): void {
    const next = this.waiting.shift();
    if (next) next(); else this.busy--;
  }

  async query(text: string | pg.QueryConfig, values?: unknown[]): Promise<pg.QueryResult> {
    const client = await this.connect();
    let failed: Error | undefined;
    try {
      return await client.query(text as string, values);
    } catch (err) {
      failed = err as Error;
      throw err;
    } finally {
      // 失敗した接続は使い回さない（node-postgres の置き場の query と同じ）
      client.release(failed);
    }
  }

  async end(): Promise<void> {
    if (this.closed) throw new Error('Called end on pool more than once');
    this.closed = true;
    const s = shared.get(this.key)!;
    if (--s.users > 0) return;
    shared.delete(this.key);
    await s.pool.end();
  }
}

function newShared(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString, max: SHARED_MAX, connectionTimeoutMillis: WAIT_MS });
  watchPool(pool, 'shared');
  return pool;
}

/**
 * 接続の置き場を作り、切れた接続の `'error'` を受け止める見張りを付ける。
 *
 * @param connectionString 接続文字列。ログには残さない
 * @param opts 同時に使う数の上限・置き場の名前・ロガー
 * @returns 見張りの付いた置き場。接続は、同じ先につなぐほかの置き場と共有する（{@link SHARED_MAX}）
 *
 * @remarks
 * `new pg.Pool(...)` を直接書かず、必ずこの関数を通す。見張りの無い置き場は、
 * データベースの起動し直しでプロセスを落とす。
 * 借りている間に、ほかの置き場を待たない（互いに待ち合うと、{@link WAIT_MS} で失敗する）。
 *
 * @example
 * ```ts
 * this.pool = createPool(connectionString, { max: 4, name: 'inquiries' });
 * ```
 */
export function createPool(connectionString: string, opts: PoolOptions): pg.Pool {
  const pool = new StorePool(connectionString, opts.max) as unknown as pg.Pool;
  watchPool(pool, opts.name, opts.logger);
  return pool;
}

/**
 * 既にある置き場に、切れた接続の見張りを付ける。
 *
 * @param pool 見張る置き場
 * @param name ログに出す置き場の名前
 * @param logger 警告の書き先。省略すると {@link installPoolLogger} で置いたロガー
 *
 * @remarks
 * 2 か所で受け止める。
 * - 置き場の `'error'`: 使っていない接続が切れたとき。node-postgres はその接続を置き場から外したうえで出すので、
 *   警告を残すだけでよい。
 * - 接続ごとの `'error'`: `pool.connect()` で借りている間（トランザクションの途中など）に切れたとき。
 *   借りている間は置き場の見張りが外れるため、接続にも受け止める先を付ける。実行中の問い合わせは失敗として
 *   呼び出し側に返り、返した接続は使えないものとして置き場から外れる。
 *
 * ログには置き場の名前・失敗の種類（`code`）・短い理由だけを残し、接続文字列や秘密の値は残さない。
 */
export function watchPool(pool: pg.Pool, name: string, logger?: Logger): void {
  const log = () => logger ?? defaultLogger;
  pool.on('error', (err) => {
    log().warn('データベースの接続が切れました。次の問い合わせでつなぎ直します', { pool: name, ...describePoolError(err) });
  });
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      // 借りている間でも使っていない間でも届く。使っていない接続なら置き場の 'error' でも警告を残すので、ここは詳しいログだけにする
      log().debug('接続が切れました', { pool: name, ...describePoolError(err) });
    });
  });
}

/**
 * データベースが一時的に止まった・つなぎ直しの途中に起きる例外か（仕様書 第8.6.7.1節「止まらないように」）。
 * こうした例外が受け止められずに残っても、API とワーカーは終わらずに動き続ける（次の問い合わせでつなぎ直す）。
 */
export function isTransientDbError(err: unknown): boolean {
  const code = err && typeof err === 'object' ? String((err as { code?: unknown }).code ?? '') : '';
  if (['57P01', '57P02', '57P03', '08000', '08003', '08006', '08001', '08004', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT'].includes(code)) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /Connection terminated|database system is (in recovery mode|starting up|shutting down)|server closed the connection|Client has encountered a connection error/i.test(msg);
}

/**
 * 想定外の例外で、プロセスごと終わらないようにする（API とワーカーの起動のときに 1 度だけ呼ぶ。第8.6.7.1節）。
 *
 * - 受け止められなかった約束の失敗（`unhandledRejection`）は、記録して動き続ける
 * - 投げられたまま受け止められなかった例外（`uncaughtException`）は、データベースが一時的に止まったものなら記録して動き続け、
 *   それ以外は記録してから終わる（壊れた状態で動き続けない）
 */
export function keepAliveOnTransientErrors(logger: Logger): void {
  process.on('unhandledRejection', (reason) => {
    logger.error('受け止められなかった例外がありました（処理は続けます）', { ...describePoolError(reason) });
  });
  process.on('uncaughtException', (err) => {
    if (isTransientDbError(err)) {
      logger.error('データベースが一時的に止まりました（処理は続けます）', { ...describePoolError(err) });
      return;
    }
    logger.error('想定外の例外で止まります', { err });
    process.exit(1);
  });
}

/**
 * 接続の失敗を、ログに残してよい形にする。
 *
 * @remarks 理由の文に接続文字列（`postgres://…`）が混ざっていても伏せる。呼び出し履歴は残さない（調査に要らないため）
 */
export function describePoolError(err: unknown): { code?: string; reason: string } {
  const code = err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined;
  const raw = err instanceof Error ? err.message : String(err);
  const reason = raw.replace(/postgres(?:ql)?:\/\/\S+/gi, '[接続文字列]').slice(0, 200);
  return code ? { code, reason } : { reason };
}

/**
 * 本番で、データベースの接続先が設定されているかを確かめる（無ければ起動を止める）。
 *
 * @remarks 接続先が無いと、各所が開発の既定（パスワードが公知のロール）につなぎに行く。本番でそれを許さない（2026-10-12 の点検）
 * @throws {Error} 本番（`NODE_ENV=production`）で `DATABASE_URL` が無いとき
 */
export function assertDatabaseConfigured(env: NodeJS.ProcessEnv = process.env): void {
  if (env['NODE_ENV'] === 'production' && !env['DATABASE_URL']) {
    throw new Error('本番環境で DATABASE_URL がありません。開発の既定の接続先にはつながず、起動を中止します。');
  }
}
