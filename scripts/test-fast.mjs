/**
 * @file 単体テストを、少ない数のプロセスにまとめて速く流す（仕様書 第20.2.4.3節）。
 *
 * 1 ファイルずつ流すと、そのたびに M2Office の全部品を読み込み直し、時間の半分以上が読み込みで終わる。
 * ここでは十数ファイルを 1 つのプロセスで流し、読み込みを 1 回で済ませる。流すテストの中身と数は変わらない。
 *
 * 使い方:
 * - `npm run test:fast` … 全部。データベースは使い捨てのものを Docker で立て、終わったら消す
 * - `npm run test:fast -- --changed` … 直した所に関わるものだけ（作っている途中に使う）
 * - `npm run test:fast -- crm signage` … 名前にその言葉を含むファイルだけ
 * - `npm run test:fast -- --env-db` … 使い捨てを立てず、環境変数の指すデータベース（無ければ開発のもの）を使う
 *
 * @remarks
 * まとめて流すと、テストどうしが影響し合うことがある。GitHub では 1 ファイルずつ流し（`npm run test:unit`）、二重の備えにする。
 * `--changed` は、直したファイルが外に出している名前を、直接に使うテストを選ぶ。間に別の部品を挟むものは選ばれないので、push の前には全部を流す。
 */

import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const words = args.filter((a) => !a.startsWith('--'));
const unknown = args.filter((a) => a.startsWith('--') && !['--changed', '--env-db'].includes(a));
if (unknown.length) { console.error(`知らない指定です: ${unknown.join(' ')}`); process.exit(2); }

/** 1 つのプロセスで流すファイルの数。 */
const BATCH = 17;
/** 同時に動かすプロセスの数。CPU を少し残し、メモリ 2.5 GB につき 1 つまでにする（8 GB の Mac では、5 つより 3 つのほうが速かった）。`TEST_JOBS` で変えられる。 */
const JOBS = Number(process.env.TEST_JOBS) || Math.max(1, Math.min(5, availableParallelism() - 2, Math.floor(totalmem() / 2.5e9)));
/** データベースを使うものを同時に動かす数。 */
const DB_JOBS = Math.min(3, JOBS);
/** かかった時間を確かめるテスト。ほかと一緒に流すと遅くなって落ちるので、最後に 1 つずつ流す。 */
const TIMED = ['law-watch', 'long-input', 'expand', 'site-updates-redos', 'answer-tags'].map((n) => `/${n}.test.ts`);

const all = readdirSync(join(ROOT, 'packages')).flatMap((p) => {
  try { return readdirSync(join(ROOT, 'packages', p, 'test')).filter((f) => f.endsWith('.test.ts')).map((f) => `packages/${p}/test/${f}`); } catch { return []; }
}).sort();
const text = (f) => { try { return readFileSync(join(ROOT, f), 'utf8'); } catch { return ''; } };

/** まだコミットしていない変更と、まだ push していないコミットで、変わったファイル。 */
function changedFiles() {
  const git = (...a) => { try { return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { return []; } };
  return [...new Set([...git('diff', '--name-only', 'HEAD'), ...git('diff', '--name-only', '@{upstream}...HEAD'), ...git('ls-files', '--others', '--exclude-standard')])];
}

/** 直したファイルに関わるテスト。直したテスト・直した部品の道か名前を使うテストを選ぶ。 */
function related(changed) {
  const names = new Set();
  const paths = new Set();
  for (const f of changed) {
    const m = /^packages\/(\w+)\/(src\/.+)\.tsx?$/.exec(f);
    if (!m) { if (/^packages\/\w+\/test\//.test(f)) paths.add(f.split('/').pop().replace(/(\.test)?\.ts$/, '')); continue; }
    paths.add(m[2]);
    for (const e of text(f).matchAll(/^export (?:declare )?(?:abstract )?(?:async )?(?:function\*?|const|let|class|interface|type|enum) (\w+)/gm)) names.add(e[1]);
  }
  return all.filter((t) => {
    if (changed.includes(t)) return true;
    const body = text(t);
    return [...body.matchAll(/^import (?:type )?(?:\{([^}]*)\}|[^;'"]*?) from '([^']+)'/gm)].some(([, list, from]) =>
      [...paths].some((p) => from.replace(/\.js$/, '').endsWith(p)) || (list ?? '').split(',').some((x) => names.has(x.trim().replace(/^type /, '').split(' as ')[0].trim())));
  });
}

const files = args.includes('--changed') ? related(changedFiles()).filter((f) => !words.length || words.some((w) => f.includes(w))) : all.filter((f) => !words.length || words.some((w) => f.includes(w)));
if (!files.length) {
  // 選ぶ言葉の書き間違いを、「合格」に見せない
  console.log(args.includes('--changed') ? '直した所に関わる単体テストはありません' : `当てはまるテストがありません: ${words.join(' ')}`);
  process.exit(args.includes('--changed') ? 0 : 1);
}

const work = mkdtempSync(join(tmpdir(), 'm2office-test-'));
const started = Date.now();
const seconds = (t) => `${Math.round((Date.now() - t) / 1000)} 秒`;
const container = `m2office-test-${process.pid}`;
let hasDb = false;
const running = new Set();
function clean() {
  for (const c of running) c.kill('SIGKILL');
  if (hasDb) { try { execFileSync('docker', ['rm', '-f', '-v', container], { stdio: 'ignore' }); } catch { /* もう無い */ } hasDb = false; }
}
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { clean(); process.exit(130); });

/** 使い捨てのデータベースを立て、いまの版まで移行して、見本を入れる。戻り値はつなぎ先の環境変数。 */
async function database() {
  execFileSync('docker', ['run', '-d', '--init', '--name', container, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_USER=m2office', '-e', 'POSTGRES_PASSWORD=m2office', '-e', 'POSTGRES_DB=m2office', 'pgvector/pgvector:pg17'], { stdio: ['ignore', 'ignore', 'inherit'] });
  hasDb = true;
  const port = execFileSync('docker', ['port', container, '5432/tcp'], { encoding: 'utf8' }).trim().split(':').pop();
  const as = (role) => `postgres://${role}:${role}@localhost:${port}/m2office`;
  const env = { MIGRATION_DATABASE_URL: as('m2office'), DATABASE_OWNER_URL: as('m2office'), DATABASE_URL: as('m2office_app'), OPS_DATABASE_URL: as('m2office_ops'), SIGNUP_DATABASE_URL: as('m2office_signup') };
  const { default: pg } = await import('pg');
  for (const end = Date.now() + 60_000; ;) {
    const db = new pg.Client({ connectionString: as('m2office') });
    try { await db.connect(); await db.query('select 1'); break; } catch (err) { if (Date.now() > end) throw err; await new Promise((r) => setTimeout(r, 300)); } finally { await db.end().catch(() => undefined); }
  }
  for (const s of ['migrate', 'seed']) execFileSync(process.execPath, [`scripts/${s}.mjs`], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit'] });
  return env;
}

const usesDb = (f) => /DATABASE_URL|DATABASE_OWNER|from 'pg'/.test(text(f));
/** 重いファイルが 1 つの組に寄らないよう、順に配って組にする。 */
function batches(list, db) {
  const n = Math.ceil(list.length / BATCH);
  return Array.from({ length: n }, (_, i) => ({ db, files: list.filter((_, k) => k % n === i) }));
}
const timed = files.filter((f) => TIMED.some((t) => f.endsWith(t)));
const rest = files.filter((f) => !timed.includes(f));

const total = { tests: 0, pass: 0, fail: 0, skipped: 0 };
const problems = [];
let env = {};
/** 1 組を流し、結果を足す。途中でプロセスが終わって件数のまとめが出なかったときも、失敗として扱う（残りが流れないまま合格に見せない）。 */
async function runBatch(b, id) {
  const from = Date.now();
  const child = spawn(process.execPath, ['--import', 'tsx', '--test', '--test-isolation=none', '--test-reporter=spec', ...b.files], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  running.add(child);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const code = await new Promise((done) => { child.on('close', done); });
  running.delete(child);
  const sum = Object.fromEntries([...out.matchAll(/^ℹ (tests|pass|fail|skipped) (\d+)$/gm)].map((m) => [m[1], Number(m[2])]));
  for (const k of Object.keys(total)) total[k] += sum[k] ?? 0;
  if (process.env.TEST_TIMES) console.log(`  組 ${id}${b.db ? '（データベース）' : ''}: ${b.files.length} ファイル、${seconds(from)}`);
  if (code !== 0 || !sum.tests || sum.fail) {
    const log = join(work, `${id}.log`);
    writeFileSync(log, out);
    const at = out.indexOf('✖ failing tests:');
    problems.push([sum.tests ? '' : `途中で終わりました（終了コード ${code}）: ${b.files.join(' ')}`, at >= 0 ? out.slice(at) : out.split('\n').slice(-40).join('\n'), `全部の記録: ${log}`].filter(Boolean).join('\n'));
  }
}

try {
  if (!args.includes('--env-db') && files.some(usesDb)) env = await database();
  console.log(`${files.length} ファイルを流します（同時に ${JOBS} つ。準備 ${seconds(started)}）`);
  let id = 0;
  /** 組を、決めた数まで同時に流す。 */
  const drain = async (list, jobs) => { await Promise.all(Array.from({ length: jobs }, async () => { for (let b = list.shift(); b; b = list.shift()) await runBatch(b, id++); })); };
  // データベースを使うものと使わないものを一緒に流すと、メモリの取り合いで倍以上かかる（8 GB の Mac で計測）。分けて流す
  await drain(batches(rest.filter(usesDb), true), DB_JOBS);
  await drain(batches(rest.filter((f) => !usesDb(f)), false), JOBS);
  for (const f of timed) await runBatch({ files: [f] }, id++);
} catch (err) {
  problems.push(err instanceof Error ? err.message : String(err));
} finally {
  clean();
}
for (const p of problems) console.error(`\n${p}`);
console.log(`\n${problems.length ? '✘ 落ちたテストがあります' : '✔ すべて通りました'}: ${total.tests} 件（合格 ${total.pass}・失敗 ${total.fail}・飛ばした ${total.skipped}）、${files.length} ファイル、${seconds(started)}`);
if (!problems.length) rmSync(work, { recursive: true, force: true });
process.exit(problems.length ? 1 : 0);
