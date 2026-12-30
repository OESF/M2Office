/**
 * @file 会社の解約・データの書き出し・削除（仕様書 第23.3.3節）の確かめ。
 *
 * データベースを使うものは、1 つの取引の中で会社を作り、最後に取り消す。
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { EXPORT_SHEETS, NOT_EXPORTED, PostgresClosingStore, isWithheldColumn, purgeClosedTenants, silentLogger, zipStream, type ZipEntry } from '../src/index.js';
import { TenantExport, extensionOf, safeName, withoutSecrets, type ExportScope } from '../src/closing/export.js';
import type { FileStore } from '../src/files/store.js';
import { dbTest } from './db.js';

const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const READY = { url: OWNER, migration: 296, ready: (c: pg.Client) => c.query(`select 'm2o_tenant_purge(text)'::regprocedure, (select max(by_kind) from crm_deal_steps)`) };

async function* list(...entries: [string, string][]): AsyncGenerator<ZipEntry> {
  for (const [path, text] of entries) yield { path, size: Buffer.byteLength(text), body: [Buffer.from(text)] };
}
async function collect(body: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const c of body) parts.push(c);
  return Buffer.concat(parts);
}

test('ZIP: 流しながら作った ZIP を、ふつうの展開のソフトが開ける。日本語の名前も戻る', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'm2o-zip-'));
  try {
    const zip = await collect(zipStream(list(['はじめに.txt', 'こんにちは'], ['会社/空.csv', ''], ['会社/表.csv', 'あ,い\r\n']), new Date('2026-12-27T03:04:05Z')));
    await writeFile(join(dir, 'a.zip'), zip);
    const out = execFileSync('python3', ['-I', '-c', 'import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename:z.read(i).decode() for i in z.infolist()}))', join(dir, 'a.zip')], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(out), { 'はじめに.txt': 'こんにちは', '会社/空.csv': '', '会社/表.csv': 'あ,い\r\n' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ZIP: 知らせた大きさと中身が違えば、壊れた ZIP を最後まで作らない', async () => {
  const bad = (async function* (): AsyncGenerator<ZipEntry> { yield { path: 'a', size: 3, body: [Buffer.from('ab')] }; })();
  await assert.rejects(collect(zipStream(bad, new Date())), /大きさが変わりました/);
});

test('書き出し: 鍵にあたる列と値は入れず、似た名前の要るものは残す', () => {
  for (const c of ['refresh_token_enc', 'token_hash', 'csrf_token', 'client_secret']) assert.ok(isWithheldColumn(c), c);
  for (const c of ['secretary_name', 'title', 'body', 'input_tokens']) assert.ok(!isWithheldColumn(c), c);
  assert.deepEqual(withoutSecrets({ a: 1, clientSecret: 'x', inner: [{ passwordHash: 'x', secretary: '秘書' }], token: 'x' }), { a: 1, inner: [{ secretary: '秘書' }] });
});

test('書き出し: ファイルの名前は、開けない字を替え、中身から拡張子を決める', () => {
  assert.equal(safeName('../a/b:c.pdf'), '＿a＿b＿c.pdf');
  assert.equal(safeName(''), '名前なし');
  assert.ok(safeName(`${'あ'.repeat(200)}.xlsx`).endsWith('.xlsx') && safeName(`${'あ'.repeat(200)}.xlsx`).length === 80);
  assert.equal(extensionOf(Buffer.from('%PDF-1.7')), '.pdf');
  assert.equal(extensionOf(Buffer.from('ただの文')), '');
});

test('削除の見回り: Google の許可だけを取り消し、1 社の失敗でほかの会社を止めない', async () => {
  const revoked: string[] = [];
  const purged: string[] = [];
  const n = await purgeClosedTenants({
    log: silentLogger,
    store: { due: async () => ['bad', 'ok'], sealedGrants: async () => ['x:1//g', 'x:AIzaKey', 'broken'], purge: async (t: string) => { purged.push(t); return true; } } as never,
    files: { removeTenant: async (t: string) => { if (t === 'bad') throw new Error('読めない'); } } as never,
    decrypt: (s) => { if (!s.startsWith('x:')) throw new Error('鍵が違う'); return s.slice(2); },
    revoke: async (t) => { revoked.push(t); return false; },
  });
  assert.equal(n, 1);
  assert.deepEqual(purged, ['ok'], 'ファイルを消せなかった会社は、次の日に回す');
  assert.deepEqual(revoked, ['1//g', '1//g'], 'ほかの鍵は Google に送らない');
});

test('置き場: 日時が文字列でも Date でも、同じ形で返す', async () => {
  for (const at of ['2027-03-27 09:00:00+09', new Date('2027-03-27T00:00:00Z')]) {
    const query = async (sql: string) => ({ rows: sql.includes('m2o_tenant_cancel') ? [{ at }] : [{ cancelled_at: at, purge_at: at, cancelled_by: null, reason: '' }] });
    const store = new PostgresClosingStore({ connect: async () => ({ query, release: () => undefined }) } as unknown as pg.Pool);
    assert.equal(await store.cancel('t', 'u', ''), '2027-03-27T00:00:00.000Z');
    assert.equal((await store.get('t'))?.purgeAt, '2027-03-27T00:00:00.000Z');
  }
});

dbTest('書き出しの表: 会社のデータを持つすべての表を、書き出すか、書き出さないわけを書く', READY, async () => {
  const db = new pg.Client({ connectionString: OWNER });
  await db.connect();
  try {
    const { rows } = await db.query<{ t: string }>(`select c.table_name as t from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
      where c.table_schema = 'public' and c.column_name = 'tenant_id' and t.table_type = 'BASE TABLE'
        and not exists (select 1 from pg_inherits i where i.inhrelid = to_regclass('public.' || quote_ident(c.table_name)))`);
    const real = rows.map((r) => r.t).sort();
    const known = new Set([...EXPORT_SHEETS.map((s) => s.table), ...Object.keys(NOT_EXPORTED)]);
    assert.deepEqual(real.filter((t) => !known.has(t)), [], '新しい表は packages/core/src/closing/manifest.ts に足す');
    assert.deepEqual([...known].filter((t) => !real.includes(t)), [], '無くなった表が残っている');
    assert.deepEqual(EXPORT_SHEETS.map((s) => s.table).filter((t) => t in NOT_EXPORTED), []);
  } finally {
    await db.end();
  }
});

/** 取引の中の 1 本の接続を、書き出しの置き場に見せる（始まりと終わりは、途中の印に替える）。 */
function asPool(db: pg.Client): pg.Pool {
  const query = (sql: string, params?: unknown[]) => {
    if (sql.startsWith('begin')) return db.query('savepoint part');
    if (sql === 'commit') return db.query('release savepoint part');
    if (sql === 'rollback') return db.query('rollback to savepoint part');
    return db.query(sql, params);
  };
  return { connect: async () => ({ query, release: () => undefined }), query } as unknown as pg.Pool;
}

dbTest('書き出し・解約・取りやめ・削除: 見える範囲だけを書き出し、90 日を過ぎるまで消さない', READY, async () => {
  const db = new pg.Client({ connectionString: OWNER });
  await db.connect();
  const sub = `zz${randomUUID().slice(0, 8)}`;
  const [a, b, admin, member] = [`t-${sub}`, `t-${sub}x`, `u1-${sub}`, `u2-${sub}`];
  try {
    await db.query('begin');
    await db.query(`insert into tenants (id, subdomain, name, status) values ($1, $2, '見本商事', 'active'), ($3, $4, '別の会社', 'active')`, [a, sub, b, `${sub}x`]);
    await db.query(`insert into users (id, tenant_id, email, display_name, roles) values ($1, $3, 'a@mihon.example', '管理 花子', '{admin}'), ($2, $3, 'b@mihon.example', '社員 太郎', '{member}')`, [admin, member, a]);
    await db.query(`insert into users (id, tenant_id, email, display_name, roles) values ($1, $2, 'c@betsu.example', '別会社 次郎', '{admin}')`, [`u3-${sub}`, b]);
    const files = { get: async () => null } as unknown as FileStore;
    const read = async (scope: Partial<ExportScope>) => {
      const got = new Map<string, string>();
      const x = new TenantExport({ pool: asPool(db), files, log: silentLogger });
      for await (const e of x.entries({ tenantId: a, userId: admin, parts: ['mine', 'company', 'hr', 'books', 'expenses'], compartments: ['hr'], sharedTables: ['x:y'], ...scope }, [], '説明')) {
        const bytes = await collect((async function* () { yield* e.body; })());
        assert.equal(bytes.length, e.size, e.path);
        got.set(e.path, bytes.toString('utf8'));
      }
      return got;
    };
    const all = await read({});
    const people = [...all].find(([p]) => p.startsWith('会社') && p.includes('利用者'));
    assert.ok(people, `利用者の表がある: ${[...all.keys()].join(', ')}`);
    assert.match(people[1], /管理 花子[\s\S]*社員 太郎|社員 太郎[\s\S]*管理 花子/);
    assert.ok(![...all.values()].some((v) => v.includes('別会社 次郎')), 'ほかの会社のものは入らない');
    const own = await read({ userId: member, parts: ['mine'], compartments: [], sharedTables: [] });
    assert.ok(![...own.values()].some((v) => v.includes('管理 花子')), '自分の分だけを書き出すときは、ほかの人の情報が入らない');

    // 見せる人を決めたお客様（第60.18.2節）: 見せる人に入っていない管理者の書き出しには、名前も中身も入らない。見せる人の書き出しには入る
    await db.query(`insert into crm_accounts (id, tenant_id, name, name_key, owner_id, audience) values ($1, $3, '内緒の会社', 'k1', $4, '{"groups": [], "users": []}'), ($2, $3, 'ふつうの会社', 'k2', $4, null)`, [`cra1-${sub}`, `cra2-${sub}`, a, member]);
    await db.query(`insert into crm_events (id, tenant_id, account_id, home_id, kind, at, summary, source, source_id) values ($1, $2, $3, $3, 'talk', now(), '内緒の話', 'talk', 'x')`, [`cre-${sub}`, a, `cra1-${sub}`]);
    await db.query(`insert into crm_deals (id, tenant_id, account_id, home_id, title, stage) values ($1, $2, $3, $3, '内緒の商談', 'quote')`, [`crd-${sub}`, a, `cra1-${sub}`]);
    await db.query(`insert into crm_deal_steps (id, tenant_id, deal_id, to_stage, by_kind, at) values ($1, $2, $3, 'quote', 'event', now())`, [`crs-${sub}`, a, `crd-${sub}`]);
    await db.query(`insert into crm_lessons (id, tenant_id, kind, a, note, by_kind) values ($1, $3, 'no_followup', $4, '内緒のわけ', 'person'), ($2, $3, 'no_followup', $5, 'ふつうのわけ', 'person')`, [`crl1-${sub}`, `crl2-${sub}`, a, `cra1-${sub}`, `cra2-${sub}`]);
    const has = (got: Map<string, string>, word: string) => [...got.values()].some((v) => v.includes(word));
    const byAdmin = await read({});
    assert.ok(has(byAdmin, 'ふつうの会社') && has(byAdmin, 'ふつうのわけ') && !has(byAdmin, '内緒の') && !has(byAdmin, `crs-${sub}`));
    const byOwner = await read({ userId: member, parts: ['mine'], compartments: [], sharedTables: [] });
    assert.ok(has(byOwner, '内緒の会社') && has(byOwner, '内緒の話') && has(byOwner, '内緒の商談') && !has(byOwner, 'ふつうの会社'));
    const inGroup = `ug-${sub}`;
    await db.query(`insert into user_groups (id, tenant_id, name) values ($1, $2, '役員')`, [inGroup, a]);
    await db.query(`insert into user_group_members (tenant_id, group_id, user_id) values ($1, $2, $3)`, [a, inGroup, admin]);
    await db.query(`update crm_accounts set audience = jsonb_build_object('groups', jsonb_build_array($2::text), 'users', '[]'::jsonb) where id = $1`, [`cra1-${sub}`, inGroup]);
    assert.ok(has(await read({}), '内緒の商談'), 'グループで見せる人に入れば、入る');

    const as = async (sql: string, params: unknown[]) => { await db.query(`select set_config('app.tenant_id', $1, true)`, [a]); return (await db.query(sql, params)).rows[0]; };
    const refused = async (sql: string, params: unknown[], why: RegExp) => { await db.query('savepoint r'); await assert.rejects(as(sql, params), why); await db.query('rollback to savepoint r'); };
    await refused('select m2o_tenant_cancel($1, $2)', [member, ''], /closing_admin/);
    await refused('select m2o_tenant_cancel($1, $2)', [`u3-${sub}`, ''], /closing_admin/);
    await as('select m2o_tenant_cancel($1, $2)', [admin, '別の仕組みに移る']);
    await refused('select m2o_tenant_cancel($1, $2)', [admin, ''], /closing_status/);
    assert.equal((await as('select m2o_tenant_purge($1) as ok', [a])).ok, false, '解約した日には消せない');
    assert.equal((await as('select m2o_tenant_uncancel($1) as s', [admin])).s, 'active');
    assert.equal((await db.query('select 1 from tenant_closings where tenant_id = $1', [a])).rowCount, 0);

    // 運営の停止から解約し、取りやめても、停止は解けない
    await db.query(`update tenants set status = 'suspended' where id = $1`, [a]);
    await as('select m2o_tenant_cancel($1, $2)', [admin, '']);
    assert.equal((await as('select m2o_tenant_uncancel($1) as s', [admin])).s, 'suspended');

    await as('select m2o_tenant_cancel($1, $2)', [admin, '']);
    // サイトに貼った部品の鍵からは、解約した会社を引けない
    await db.query(`insert into inventory_publications (id, name, tenant_id, public_key, status) values ('p', '公開', $1, $2, 'live'), ('p', '公開', $3, $4, 'live')`, [a, `pub_${sub}a`, b, `pub_${sub}b`]);
    assert.equal((await db.query('select 1 from m2o_inventory_publication($1)', [`pub_${sub}a`])).rowCount, 0);
    assert.equal((await db.query('select 1 from m2o_inventory_publication($1)', [`pub_${sub}b`])).rowCount, 1);
    await db.query(`update tenant_closings set cancelled_at = now() - interval '91 days' where tenant_id = $1`, [a]);
    await refused('select m2o_tenant_uncancel($1)', [admin], /closing_status/);
    assert.ok((await db.query('select tenant_id from m2o_closing_due()')).rows.some((r) => r.tenant_id === a));
    assert.equal((await as('select m2o_tenant_purge($1) as ok', [a])).ok, true);
    const { rows: tables } = await db.query<{ s: string; t: string }>(`select c.table_schema as s, c.table_name as t from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
      where c.column_name = 'tenant_id' and c.table_schema in ('public', 'ops') and t.table_type = 'BASE TABLE' and c.table_name <> 'closed_tenants'`);
    const left = (await db.query<{ t: string }>(tables.map((x) => `select '${x.s}.${x.t}' as t from ${x.s}.${x.t} where tenant_id = '${a}'`).join(' union all '))).rows;
    assert.deepEqual(left, [], '会社のデータがどの表にも残らない');
    assert.equal((await db.query('select 1 from users where tenant_id = $1', [b])).rowCount, 1, 'ほかの会社は残る');
    assert.equal((await db.query('select ops.signup_subdomain_free($1) as free', [sub])).rows[0].free, false);
    await db.query('savepoint r');
    await assert.rejects(db.query(`insert into tenants (id, subdomain, name, status) values ('t-other-${sub}', $1, 'x', 'trial')`, [sub]), /subdomain_taken/, '消した会社の名前を、別の会社に渡さない');
    await db.query('rollback to savepoint r');
  } finally {
    await db.query('rollback').catch(() => undefined);
    await db.end();
  }
});
