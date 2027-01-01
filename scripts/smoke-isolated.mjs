/**
 * @file 通しの確認（`scripts/smoke.mjs`）を、使い捨てのデータベースとサーバーで流す。
 *
 * `npm run smoke` は動いている開発サーバーの会社に書き込み、会社 a の Gemini の鍵を消す。ここでは別のデータベース・別のポート・
 * 別のファイルの置き場で API とワーカーを立てるので、開発のデータと鍵に触れない。GitHub の自動のテストも同じ形で流す。
 *
 * 使い方: `npm run smoke:isolated`（Docker が要る）。GitHub のように空のデータベースがもうあるときは、`SMOKE_DB=postgres://持ち主:合言葉@ホスト:ポート/名前` を渡す。
 *
 * `SMOKE_FROM=<古い版のデータ（.sql.gz）>` を渡すと、空からではなく、そのデータを入れてから移行して流す（データの引き継ぎの確かめ。`npm run smoke:upgrade`）。
 * `SMOKE_DUMP=<ファイル>` を渡すと、終わったときのデータを `SMOKE_FROM` で読める形で書き出す（引き継ぎの元のデータを作り直すとき）。
 *
 * `SMOKE_BUILT=1` を渡すと、ソースではなく、本番の組み立て（`dist-release/`）の API とワーカーで流す（`npm run smoke:release`）。
 * 組み立てに入れ忘れた部品や、組み立てると変わる道は、ソースで流しても見つからないため（仕様書 第20.4.5節）。
 *
 * `SMOKE_ONLY=155,158` のように章の番号を渡すと、その章だけを流す（作っている途中に、直した所に関わる章だけを確かめるとき）。
 *
 * @remarks
 * `.env` は読まない。鍵や Google のつなぎを持ち込むと、本物の推論や本物の Google で動いてしまうため、渡す値をここで決める。
 *
 * @see 仕様書 第20.2.4節
 */

import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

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
/** 本番の組み立ての根。ソースで流すときは `null`。 */
const built = process.env.SMOKE_BUILT ? join(ROOT, 'dist-release') : null;
mkdirSync(logs, { recursive: true });
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, TZ: process.env.TZ ?? 'Asia/Tokyo',
  API_PORT, WORKER_PORT: '3112', WEB_PORT: '3100', BASE_DOMAIN: 'lvh.me', API_URL: `http://localhost:${API_PORT}`,
  MIGRATION_DATABASE_URL: owner.href, DATABASE_OWNER_URL: owner.href, DATABASE_URL: as('m2office_app'), OPS_DATABASE_URL: as('m2office_ops'), SIGNUP_DATABASE_URL: as('m2office_signup'),
  FILE_STORAGE_DIR: join(work, 'files'), LLM_PROVIDER: 'stub', CONNECTOR_MODE: 'mock',
  SMOKE_ISOLATED: '1', SCHEDULE_REPLY_INTERVAL_MS: '3000', CRM_SYNC_INTERVAL_MS: '3000', MEDIA_VIDEO_POLL_MS: '1000', LEFT_PEOPLE_INTERVAL_MS: '3000', INVENTORY_EVENTS_INTERVAL_MS: '3000', AUTH_DEV_LOGIN: 'true', AUTH_DEV_HEADERS: 'true', COOKIE_SECURE: 'false', SCHEDULE_INTERVAL_MS: '15000',
  // 動画は、本番の組み立てでは実際の大きさで、ソースで流すときは小さく描く（途中の確かめを早く終わらせるため）
  ...(built ? { M2O_APP_ROOT: built } : { MEDIA_VIDEO_TEST_ZOOM: '0.25' }),
  ...(process.env.SMOKE_EXTERNAL ? { SMOKE_EXTERNAL: process.env.SMOKE_EXTERNAL } : {}),
};

/**
 * 選んだ章だけの通しの確認を作り、その道を返す。始めの用意と終わりの判定は、全部を流すときと同じものを使う。
 *
 * @remarks 4・5・6・12 章は、3 章で始めた実行を続けて使うので、選べば要る章も流す
 */
function onlySections(list) {
  const text = readFileSync(join(ROOT, 'scripts/smoke.mjs'), 'utf8');
  const heads = [...text.matchAll(/^console\.log\('\\n■ (\d+)\./gm)];
  const tail = text.lastIndexOf("\nconsole.log('');\n");
  const want = new Set(list.split(',').map((n) => n.trim()).filter(Boolean));
  if (want.has('6')) want.add('4');
  if (['4', '5', '12'].some((n) => want.has(n))) want.add('3');
  const lost = [...want].filter((n) => !heads.some((h) => h[1] === n));
  if (!want.size || lost.length || tail < 0) throw new Error(`通しの確認に無い章です: ${lost.join('・') || list}`);
  const parts = heads.flatMap((h, i) => (want.has(h[1]) ? [text.slice(h.index, heads[i + 1]?.index ?? tail)] : []));
  const file = join(ROOT, 'scripts', `.smoke-only-${process.pid}.mjs`);
  writeFileSync(file, `${text.slice(0, heads[0].index)}\n${parts.join('\n')}\n${text.slice(tail)}`);
  return file;
}
let only = null;
if (process.env.SMOKE_ONLY) {
  try { only = onlySections(process.env.SMOKE_ONLY); } catch (err) { console.error(err.message); process.exit(2); }
}

const children = [];
const run = (args, opts = {}) => execFileSync(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'], ...opts });
/** API かワーカーを立てる。出力は記録のファイルへ。 */
function start(name) {
  const args = built ? [join(built, 'server', `${name}.js`)] : ['--import', 'tsx', `packages/${name}/src/index.ts`];
  const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = createWriteStream(join(logs, `${name}.log`));
  child.stdout.pipe(out); child.stderr.pipe(out);
  child.on('exit', (code) => { if (!stopping) console.error(`${name} が途中で止まりました（終了コード ${code}）`); });
  children.push(child);
}
let stopping = false;
/** 立てたものだけを片付ける。10 秒で終わらないものは強く止める（データベースが先に消えると、つなぎ直しを続けて残る）。 */
async function stop() {
  if (stopping) return;
  stopping = true;
  if (only) rmSync(only, { force: true });
  await Promise.all(children.filter((c) => c.exitCode === null && c.signalCode === null).map((c) => new Promise((done) => {
    const force = setTimeout(() => c.kill('SIGKILL'), 10_000);
    c.once('exit', () => { clearTimeout(force); done(); });
    c.kill('SIGTERM');
  })));
  if (!given) { try { execFileSync('docker', ['rm', '-f', '-v', CONTAINER], { stdio: 'ignore' }); } catch { /* もう無い */ } }
  if (logs !== work) rmSync(work, { recursive: true, force: true });
}
process.on('SIGINT', () => { void stop().then(() => process.exit(130)); });
process.on('SIGTERM', () => { void stop().then(() => process.exit(143)); });

/** 返事があるまで待つ。 */
async function until(label, ready, limitMs = 90_000) {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    if (await ready()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label}が時間内に始まりませんでした`);
}

/** 表ごとの行の数。 */
async function countRows(db) {
  const { rows } = await db.query("select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1");
  const out = new Map();
  for (const { relname } of rows) {
    out.set(relname, Number((await db.query(`select count(*) n from "${relname}"`)).rows[0].n));
  }
  return out;
}
/** 持ち主のロールでデータベースを開いて使う。 */
async function withOwner(pg, use) {
  const db = new pg.Client({ connectionString: owner.href });
  await db.connect();
  try { return await use(db); } finally { await db.end(); }
}
/** 古い版のデータを空のデータベースに入れ、いまの版へ移行し、行が減っていないことを確かめる。 */
async function upgradeFrom(pg, file) {
  const sql = gunzipSync(readFileSync(resolve(ROOT, file))).toString('utf8');
  const before = await withOwner(pg, async (db) => {
    for (const role of ['m2office_app', 'm2office_ops', 'm2office_signup']) {
      await db.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role} login nosuperuser nobypassrls password '${role}'; end if; end $$`);
    }
    await db.query(sql);
    await db.query('reset all');
    return countRows(db);
  });
  run(['scripts/migrate.mjs']);
  const after = await withOwner(pg, countRows);
  const lost = [...before].filter(([t, n]) => (after.get(t) ?? 0) < n).map(([t, n]) => `${t}: ${n} 行 → ${after.has(t) ? `${after.get(t)} 行` : '表が無い'}`);
  if (lost.length) throw new Error(`引き継いだデータが減りました\n  ${lost.join('\n  ')}`);
  console.log(`古い版のデータ（${before.size} 表・${[...before.values()].reduce((a, b) => a + b, 0)} 行）を、いまの版へ引き継ぎました`);
}
/** いまのデータを、`SMOKE_FROM` で読める形（psql の命令を含まない SQL）で書き出す。 */
function dumpTo(file) {
  const sql = execFileSync('docker', ['exec', CONTAINER, 'pg_dump', '-U', 'm2office', '--inserts', '--rows-per-insert=200', '--no-owner', 'm2office'], { maxBuffer: 1024 * 1024 * 1024 }).toString('utf8');
  // 流した機械の名前（人の名前が入ることがある）を残さない
  writeFileSync(resolve(ROOT, file), gzipSync(sql.replaceAll(hostname(), 'sample-host').replace(/^\\(un)?restrict .*$/gm, ''), { level: 9 }));
  console.log(`データを書き出しました: ${file}`);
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
  if (process.env.SMOKE_FROM) await upgradeFrom(pg, process.env.SMOKE_FROM);
  else { run(['scripts/migrate.mjs']); run(['scripts/seed.mjs']); }
  start('api');
  start('worker');
  await until('API', () => fetch(`${env.API_URL}/health`).then((r) => r.ok, () => false));
  console.log(`準備ができました（${built ? '本番の組み立て' : 'ソース'}・API ${API_PORT}・記録 ${logs}）`);
  const code = await new Promise((resolve) => {
    spawn(process.execPath, [only ?? process.env.SMOKE_SCRIPT ?? 'scripts/smoke.mjs'], { cwd: ROOT, env, stdio: 'inherit' }).on('exit', resolve);
  });
  failed = code !== 0;
  if (process.env.SMOKE_DUMP) dumpTo(process.env.SMOKE_DUMP);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
} finally {
  if (failed) {
    for (const name of ['api', 'worker']) {
      try { console.error(`--- ${name} の記録の終わり ---\n${readFileSync(join(logs, `${name}.log`), 'utf8').split('\n').slice(-40).join('\n')}`); } catch { /* 立てる前に止まった */ }
    }
  }
  await stop();
}
process.exit(failed ? 1 : 0);
