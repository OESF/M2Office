/**
 * @file 見本の帳簿（架空の会社の帳簿）を、開発の環境の会社に入れる・様子を見る・消す（仕様書 第58.29節、ADR-0192）。
 *
 * **デバッグとサポートのためのもので、開発の環境だけで動く。** 本番（`NODE_ENV=production`）では、何もせずに終わる。
 * 本物の帳簿には入れない・消さない（確かめるのはデータベース。移行 259）。お客様や仲間に試してもらうときは、体験版を使う。
 *
 * 使い方:
 *   npm run sample:books -- add    --tenant a --user admin@alpha.example.jp [--scene mid|start|year-end|return] [--date 2026-12-20]
 *   npm run sample:books -- status --tenant a
 *   npm run sample:books -- remove --tenant a [--yes]
 *   npm run sample:books -- files  --out <フォルダ> [--date 2026-12-20]
 *
 * `--date` は、その日に入れたのと同じ見本を作る。不具合の報告にある「見本の版・場面・日付」を、そのまま再現するときに使う。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { BK_SAMPLE_SCENES, BK_SAMPLE_VERSION, bkSampleNote } from '../packages/shared/src/index.ts';
import { LocalFileStore, PostgresRepository, accountingLoanKey, accountingVoucherKey, buildSampleBooks, insertSampleBooks, removeSampleBooks, sampleFiles, sampleStatus } from '../packages/core/src/index.ts';

const stop = (message) => { console.error(message); process.exit(1); };
if (process.env.NODE_ENV === 'production') stop('見本の帳簿は、開発の環境だけで使えます。お客様や仲間に試してもらうときは、体験版を作成してください。');

const [command, ...rest] = process.argv.slice(2);
const opt = (name) => { const i = rest.indexOf(`--${name}`); const v = i >= 0 ? rest[i + 1] : undefined; return v && !v.startsWith('--') ? v : ''; };
const USAGE = '使い方: npm run sample:books -- add|status|remove|files --tenant <サブドメイン> [--user <メールアドレス>] [--scene mid|start|year-end|return] [--date YYYY-MM-DD] [--out <フォルダ>]';
if (!['add', 'status', 'remove', 'files'].includes(command)) stop(USAGE);
const today = opt('date') || new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const parsed = new Date(`${today}T00:00:00Z`);
if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== today) stop('日付は YYYY-MM-DD の形で入れてください');

if (command === 'files') {
  const out = resolve(opt('out') || stop(USAGE));
  mkdirSync(out, { recursive: true });
  for (const f of sampleFiles(today)) { writeFileSync(join(out, f.name), f.bytes); console.log(join(out, f.name)); }
  process.exit(0);
}

const sub = opt('tenant') || stop(USAGE);
const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL ?? 'postgres://m2office:m2office@localhost:3105/m2office' });
const repo = new PostgresRepository(process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
await owner.connect();

/** 会社の監査ログに残す（コマンドで行ったことも分かるようにする）。 */
const audit = (tenantId, userId, action, detail) => repo.appendAudit({
  id: randomUUID(), tenantId, actorType: 'user', actorId: userId, action: `accounting.sample_${action}`, targetType: 'accounting', targetId: 'sample', detail: { ...detail, by: 'command' }, occurredAt: new Date().toISOString(),
});

async function main() {
  const tenant = await repo.findTenantBySubdomain(sub);
  if (!tenant) return `「${sub}」という会社がありません`;
  const status = await sampleStatus(owner, tenant.id);

  if (command === 'status') {
    console.log(status ? `${bkSampleNote(status.mark)} 仕訳 ${status.entries} 件（入れた後に足したもの ${status.added} 件）・書類 ${status.voucherIds.length} 件` : '見本の帳簿は入っていません');
    return '';
  }

  if (command === 'add') {
    const scene = opt('scene') || 'mid';
    if (!Object.hasOwn(BK_SAMPLE_SCENES, scene)) return `場面は ${Object.entries(BK_SAMPLE_SCENES).map(([k, v]) => `${k}（${v}）`).join('・')} から選んでください`;
    if (status) return '見本の帳簿が、もう入っています。先に remove で消してください';
    const user = await repo.findUserByEmail(tenant.id, opt('user'));
    if (!user || user.status !== 'active') return '--user に、経理の担当にする人のメールアドレスを入れてください（その会社の、使える利用者）';
    const s = await repo.getTenantSettings(tenant.id);
    const made = await buildSampleBooks({ scene, today, userId: user.id });
    const mark = { version: BK_SAMPLE_VERSION, scene, date: today, by: user.id };
    await insertSampleBooks(owner, tenant.id, made.books, mark, { accounting: s.accounting, fiscalYearStartMonth: s.company.fiscalYearStartMonth });
    await repo.saveTenantSettings(tenant.id, 'company', { ...s.company, fiscalYearStartMonth: made.fiscalYearStartMonth }, user.id);
    await repo.saveTenantSettings(tenant.id, 'accounting', made.accounting, user.id);
    await audit(tenant.id, user.id, 'add', { version: mark.version, scene, date: today });
    console.log(`${bkSampleNote(mark)} ${tenant.name} に、仕訳 ${made.books.entries.length} 件を入れました`);
    for (const x of made.stopped) console.log(`会計が止めたもの: ${x}`);
    return '';
  }

  // remove
  if (!status) return '見本の帳簿は入っていません。本物の帳簿は、このコマンドでは消せません';
  console.log(`${bkSampleNote(status.mark)} ${tenant.name} の仕訳 ${status.entries} 件（入れた後に足したもの ${status.added} 件）と書類 ${status.voucherIds.length} 件を消します。元に戻せません`);
  if (!rest.includes('--yes')) {
    const io = createInterface({ input: process.stdin, output: process.stdout });
    const typed = (await io.question(`消すなら、サブドメイン（${sub}）を入れてください: `)).trim();
    io.close();
    if (typed !== sub) return '消しませんでした';
  }
  // 設定を先に戻す。途中で止まっても、もう一度流せば続きから終えられる
  const s = await repo.getTenantSettings(tenant.id);
  await repo.saveTenantSettings(tenant.id, 'company', { ...s.company, fiscalYearStartMonth: status.before.fiscalYearStartMonth }, status.mark.by);
  await repo.saveTenantSettings(tenant.id, 'accounting', status.before.accounting, status.mark.by);
  const n = await removeSampleBooks(owner, tenant.id);
  // ファイルの置き場は、API と同じ決まり（`FILE_STORAGE_DIR`。無ければ .data/files）
  const files = new LocalFileStore(process.env.FILE_STORAGE_DIR ?? join(import.meta.dirname, '..', '.data', 'files'));
  for (const id of status.voucherIds) await files.remove(tenant.id, accountingVoucherKey(id));
  for (const id of status.loanIds) await files.remove(tenant.id, accountingLoanKey(id));
  await audit(tenant.id, status.mark.by, 'remove', { version: status.mark.version, scene: status.mark.scene, date: status.mark.date, entries: n });
  console.log(`見本の帳簿（仕訳 ${n} 件）を消し、会計の設定を入れる前に戻しました`);
  return '';
}

let problem = '';
try { problem = await main(); } catch (err) { problem = err instanceof Error ? err.message : String(err); } finally { await owner.end(); await repo.close(); }
if (problem) stop(problem);
