/**
 * @file 本物の PostgreSQL を使うテストの入口（開発規約 第8.2節）。
 *
 * データベースが動いているかを、そのテストの番が来てから確かめる。ファイルを読み込むときに確かめると、
 * 先に登録したテストが同時に走って処理をふさぎ、つながるはずの接続が時間切れになって、テストが黙って飛ばされる。
 */

import { test, type TestContext } from 'node:test';
import pg from 'pg';

/** つながるのを待つ長さ（ミリ秒）。無いデータベースはすぐ断られるので、長くしても遅くならない。 */
const CONNECT_TIMEOUT_MS = 30_000;

/** 動かす相手が無いときのエラー（ポートが閉じている・名前が引けない）。 */
const ABSENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH']);
/** 移行が足りないか、別のデータベースのときのエラー（表・列・関数・スキーマ・データベース・ロールが無い）。 */
const LACKING = new Set(['42P01', '42703', '42883', '3F000', '3D000', '28P01', '28000']);

/** テストに要るデータベース。 */
export interface DbNeed {
  /** 確かめに使う接続先。 */
  url: string;
  /** 要る移行の番号（例: `272`）。飛ばしたわけに出す。 */
  migration: number;
  /** その移行が入っているかを見る。表や列が無ければエラーになる問い合わせを書く。`false` を返しても「足りない」とみなす。 */
  ready: (c: pg.Client) => Promise<unknown>;
}

/**
 * テストを飛ばすわけを返す。動かせるなら `false`。
 *
 * 飛ばすのは、データベースが無いときと、移行が足りないときだけ。動いているのに答えない・接続の数が足りないなど、
 * それ以外のときは例外にする。黙って飛ばすと、会社の境目を確かめていないことに気づけない。
 *
 * @param timeoutMs つながるのを待つ長さ（この関数のテストが短くする）
 */
export async function dbSkipReason(need: DbNeed, timeoutMs = CONNECT_TIMEOUT_MS): Promise<string | false> {
  const c = new pg.Client({ connectionString: need.url, connectionTimeoutMillis: timeoutMs });
  // 確かめている間に切れても、テスト全体を落とさない（切れたことは、待っている問い合わせのエラーで分かる）
  c.on('error', () => undefined);
  try {
    await c.connect();
    return (await need.ready(c)) === false ? `開発のデータベースに、移行 ${need.migration} が入っていません` : false;
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    if (ABSENT.has(code)) return `開発のデータベースが動いていません（${code}）`;
    if (LACKING.has(code)) return `開発のデータベースに、移行 ${need.migration} が入っていません（${(e as Error).message}）`;
    throw new Error(`開発のデータベースを確かめられませんでした: ${(e as Error).message}`, { cause: e });
  } finally {
    await c.end().catch(() => undefined);
  }
}

/**
 * 本物の PostgreSQL を使うテストを登録する。データベースが無いか移行が足りなければ、わけを付けて飛ばす。
 *
 * @example
 * dbTest('置き場（PostgreSQL）: ほかの会社からは見えない', { url: APP, migration: 272, ready: (c) => c.query('select key from company_rule_reviews limit 0') }, async () => { … });
 */
export function dbTest(name: string, need: DbNeed, fn: (t: TestContext) => Promise<void>): void {
  void test(name, async (t) => {
    const why = await dbSkipReason(need);
    if (why) { t.skip(why); return; }
    await fn(t);
  });
}
