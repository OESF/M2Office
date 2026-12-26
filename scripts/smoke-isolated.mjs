/**
 * @file 通しの確認（`scripts/smoke.mjs`）を、使い捨てのデータベースとサーバーで流す。
 *
 * `npm run smoke` は動いている開発サーバーの会社に書き込み、会社 a の Gemini の鍵を消す。ここでは別のデータベース・別のポート・
 * 別のファイルの置き場で API とワーカーを立てるので、開発のデータと鍵に触れない。GitHub の自動のテストも同じ形で流す。
 *
 * 使い方: `npm run smoke:isolated`（Docker が要る）。GitHub のように空のデータベースがもうあるときは、`SMOKE_DB=postgres://持ち主:合言葉@ホスト:ポート/名前` を渡す。
 *
 * @remarks
 * `.env` は読まない。鍵や Google のつなぎを持ち込むと、本物の推論や本物の Google で動いてしまうため、渡す値をここで決める。
 *
 * @see 仕様書 第20.2.4節
 */

import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const API_PORT = process.env.SMOKE_API_PORT ?? '3111';
const DB_PORT = process.env.SMOKE_DB_PORT ?? '3115';
const CONTAINER = `m2office-smoke-${process.pid}`;
const given = process.env.SMOKE_DB;
const owner = new URL(given ?? `postgres://m2office:m2office@localhost:${DB_PORT}/m2office`);
/** 同じデータベースを、別のロールで開く URL。 */
const as = (role) => { const u = new URL(owner); u.username = role; u.password = role; return u.href; };

const work = mkdtempSync(join(tmpdir(), 'm2office-smoke-'));
const logs = process.env.SMOKE_LOG_DIR ?? work;
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, TZ: process.env.TZ ?? 'Asia/Tokyo',
  API_PORT, WORKER_PORT: '3112', WEB_PORT: '3100', BASE_DOMAIN: 'lvh.me', API_URL: `http://localhost:${API_PORT}`,
  MIGRATION_DATABASE_URL: owner.href, DATABASE_OWNER_URL: owner.href, DATABASE_URL: as('m2office_app'), OPS_DATABASE_URL: as('m2office_ops'), SIGNUP_DATABASE_URL: as('m2office_signup'),
  FILE_STORAGE_DIR: join(work, 'files'), LLM_PROVIDER: 'stub', CONNECTOR_MODE: 'mock',
  SMOKE_ISOLATED: '1', SCHEDULE_REPLY_INTERVAL_MS: '3000', AUTH_DEV_LOGIN: 'true', AUTH_DEV_HEADERS: 'true', COOKIE_SECURE: 'false', SCHEDULE_INTERVAL_MS: '15000',
  ...(process.env.SMOKE_EXTERNAL ? { SMOKE_EXTERNAL: process.env.SMOKE_EXTERNAL } : {}),
};

const children = [];
const run = (args, opts = {}) => execFileSync(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'], ...opts });
/** API かワーカーを立てる。出力は記録のファイルへ。 */
function start(name, file) {
  const child = spawn(process.execPath, ['--import', 'tsx', file], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = createWriteStream(join(logs, `${name}.log`));
  child.stdout.pipe(out); child.stderr.pipe(out);
  child.on('exit', (code) => { if (!stopping) console.error(`${name} が途中で止まりました（終了コード ${code}）`); });
  children.push(child);
}
let stopping = false;
/** 立てたものだけを片付ける。 */
function stop() {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  if (!given) { try { execFileSync('docker', ['rm', '-f', '-v', CONTAINER], { stdio: 'ignore' }); } catch { /* もう無い */ } }
  if (logs !== work) rmSync(work, { recursive: true, force: true });
}
process.on('SIGINT', () => { stop(); process.exit(130); });
process.on('SIGTERM', () => { stop(); process.exit(143); });

/** 返事があるまで待つ。 */
async function until(label, ready, limitMs = 90_000) {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    if (await ready()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label}が時間内に始まりませんでした`);
}

let failed = true;
try {
  if (!given) {
    execFileSync('docker', ['run', '-d', '--init', '--name', CONTAINER, '-p', `127.0.0.1:${DB_PORT}:5432`,
      '-e', 'POSTGRES_USER=m2office', '-e', 'POSTGRES_PASSWORD=m2office', '-e', 'POSTGRES_DB=m2office', 'pgvector/pgvector:pg17'], { stdio: 'ignore' });
  }
  const { default: pg } = await import('pg');
  await until('データベース', async () => {
    const db = new pg.Client({ connectionString: owner.href });
    try { await db.connect(); await db.query('select 1'); return true; } catch { return false; } finally { await db.end().catch(() => undefined); }
  });
  run(['scripts/migrate.mjs']);
  run(['scripts/seed.mjs']);
  start('api', 'packages/api/src/index.ts');
  start('worker', 'packages/worker/src/index.ts');
  await until('API', () => fetch(`${env.API_URL}/health`).then((r) => r.ok, () => false));
  console.log(`準備ができました（API ${API_PORT}・記録 ${logs}）`);
  const code = await new Promise((resolve) => {
    spawn(process.execPath, [process.env.SMOKE_SCRIPT ?? 'scripts/smoke.mjs'], { cwd: ROOT, env, stdio: 'inherit' }).on('exit', resolve);
  });
  failed = code !== 0;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
} finally {
  if (failed) {
    for (const name of ['api', 'worker']) {
      try { console.error(`--- ${name} の記録の終わり ---\n${readFileSync(join(logs, `${name}.log`), 'utf8').split('\n').slice(-40).join('\n')}`); } catch { /* 立てる前に止まった */ }
    }
  }
  stop();
}
process.exit(failed ? 1 : 0);
