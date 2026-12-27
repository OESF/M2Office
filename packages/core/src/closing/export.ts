/**
 * @file 会社のデータの持ち出し。人が見られる範囲の表を CSV にし、もとのファイルと合わせて 1 つの ZIP に流す。
 *
 * 表は 1 つずつ一時ファイルへ書いてから流す。受け取る側の通信が遅くても、データベースの接続を持ち続けないため。
 *
 * @see 仕様書 第23.3.3節
 */

import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import type { FileStore } from '../files/store.js';
import { csvEscape } from '../files/sheet.js';
import type { Logger } from '../log/logger.js';
import { EXPORT_PART_LABELS, EXPORT_SHEETS, columnLabel, isWithheldColumn, type ExportPart, type ExportSheet } from './manifest.js';
import type { ZipEntry } from './zip.js';

/** 1 度に読む行の数。 */
const BATCH = 500;

/** だれの、どの範囲の持ち出しか。 */
export interface ExportScope {
  tenantId: string;
  userId: string;
  parts: readonly ExportPart[];
  /** 本人の入っている権限区画。 */
  compartments: readonly string[];
  /** 会社の全員で使うクルーの表（`拡張機能の ID:表`）。作った人だけに見せる表は入れない。 */
  sharedTables: readonly string[];
}

/** すでにある読みやすい書き出し（人事の帳簿・会計の電子帳簿など）。中身が無ければ `null`。 */
export interface ReadyMade {
  part: ExportPart;
  name: string;
  make: () => Promise<Uint8Array | null>;
}

/** 書き出しに使うもの。 */
export interface ExportDeps {
  pool: pg.Pool;
  files: FileStore;
  log: Logger;
  /** 一時ファイルを置く場所。省略時は OS の一時の場所。 */
  tmp?: string;
}

interface Column { name: string; type: string }

/** 値を CSV の 1 マスにする。JSON の中の鍵は外す。 */
function cell(v: unknown, type: string): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (type === 'jsonb' || type === 'json') return JSON.stringify(withoutSecrets(v));
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  return String(v);
}

/** JSON の中から、鍵と見られる名前の値を外す。 */
export function withoutSecrets(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutSecrets);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !/secret(?!ary)|password|(Enc|Hash|_enc|_hash)$|^(api_?key|token|refreshToken|accessToken)$/i.test(k)).map(([k, x]) => [k, withoutSecrets(x)]));
}

/** ファイルの名前に使えない字を替え、長すぎる名前を縮める。 */
export function safeName(name: string): string {
  const s = name.normalize('NFC').replace(/[\u0000-\u001f\\/:*?"<>|]/g, '＿').replace(/^\.+/, '').trim();
  if (s.length <= 80) return s || '名前なし';
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(s)?.[0] ?? '';
  return s.slice(0, 80 - ext.length) + ext;
}

/** 中身の先頭から拡張子を決める。分からなければ空。 */
export function extensionOf(head: Uint8Array): string {
  const b = Buffer.from(head.subarray(0, 16));
  const t = b.toString('latin1');
  if (t.startsWith('\x89PNG')) return '.png';
  if (b[0] === 0xff && b[1] === 0xd8) return '.jpg';
  if (t.startsWith('%PDF')) return '.pdf';
  if (t.startsWith('GIF8')) return '.gif';
  if (t.startsWith('RIFF')) return t.slice(8, 12) === 'WEBP' ? '.webp' : '.wav';
  if (t.slice(4, 8) === 'ftyp') return /^(heic|heix|mif1)/.test(t.slice(8, 12)) ? '.heic' : t.slice(8, 11) === 'M4A' ? '.m4a' : '.mp4';
  if (t.startsWith('ID3') || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return '.mp3';
  if (t.startsWith('PK\x03\x04')) return '.zip';
  return '';
}

/** 行を 1 つに決める列。 */
const pkOf = (sheet: ExportSheet): string => sheet.pk ?? 'id';

/** 会社と見える範囲で絞る条件。番号の 4 つすべてに型を付ける（条件が使わない番号があると、データベースが型を決められない）。 */
function narrow(scope: ExportScope, sheet: ExportSheet): { where: string; params: unknown[] } {
  return {
    where: `t.tenant_id = $1 and coalesce($2::text, '') is not null and coalesce($3::text[], '{}') is not null and coalesce($4::text[], '{}') is not null${sheet.where ? ` and (${sheet.where})` : ''}`,
    params: [scope.tenantId, scope.userId, scope.compartments, scope.sharedTables],
  };
}

const once = (bytes: Uint8Array): Iterable<Uint8Array> => [bytes];

/**
 * ZIP に入れるファイルを、1 つずつ作って返す。
 *
 * @remarks
 * テナント境界: すべての読み取りを、会社と本人を設定した取引（行レベルセキュリティ）と、`tenant_id` の条件の両方で絞る（不変則 I-2）。
 * 読めなかったファイルは飛ばし、最後の「読めなかったもの.txt」に名前を書く（だまって欠けさせない）
 */
export class TenantExport {
  constructor(private readonly deps: ExportDeps) {}

  /** @param readyMade 読みやすい書き出し。範囲に入っている部分のものだけを使う */
  async *entries(scope: ExportScope, readyMade: readonly ReadyMade[], readme: string): AsyncGenerator<ZipEntry> {
    const work = await mkdtemp(join(this.deps.tmp ?? tmpdir(), 'm2o-export-'));
    const missing: string[] = [];
    try {
      const top = Buffer.from(`\ufeff${readme}`, 'utf8');
      yield { path: 'はじめにお読みください.txt', size: top.length, body: once(top) };
      for (const m of readyMade.filter((x) => scope.parts.includes(x.part))) {
        const name = `${EXPORT_PART_LABELS[m.part]}/${m.name}`;
        const bytes = await m.make().catch((err: unknown) => {
          this.deps.log.warn('持ち出しの帳簿を作れませんでした', { tenantId: scope.tenantId, part: m.part, err });
          missing.push(name);
          return null;
        });
        if (bytes) yield { path: name, size: bytes.length, body: once(bytes) };
      }
      const placed = new Set<string>();
      for (const part of scope.parts) {
        let n = 0;
        for (const sheet of EXPORT_SHEETS.filter((s) => s.part === part)) {
          n++;
          yield* this.sheet(scope, sheet, `${EXPORT_PART_LABELS[part]}/${String(n).padStart(3, '0')}_${sheet.label}`, work, placed, missing);
        }
      }
      if (missing.length) {
        const text = Buffer.from(`\ufeff次のファイルは、読めなかったため入っていません。\n\n${missing.join('\n')}\n`, 'utf8');
        yield { path: '読めなかったもの.txt', size: text.length, body: once(text) };
      }
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** 1 つの表の CSV と、その行につながるファイル。行が無ければ何も入れない。 */
  private async *sheet(scope: ExportScope, sheet: ExportSheet, base: string, work: string, placed: Set<string>, missing: string[]): AsyncGenerator<ZipEntry> {
    const csv = join(work, 'rows.csv');
    const { rows, files, docs, blobs } = await this.dump(scope, sheet, csv);
    if (rows === 0) return;
    yield { path: `${base}.csv`, size: (await stat(csv)).size, body: createReadStream(csv) as AsyncIterable<Uint8Array> };
    const used = new Set<string>();
    const unique = (name: string, id: string) => {
      const dot = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? '';
      const free = !used.has(name.toLowerCase()) ? name : `${name.slice(0, name.length - dot.length)}_${safeName(id).slice(0, 40)}${dot}`;
      used.add(free.toLowerCase());
      return free;
    };
    for (let i = 0; i < docs.length; i++) {
      const d = await this.row<{ id: string; title: string | null; body: string | null }>(scope, sheet, docs[i]!, `t.${pkOf(sheet)} as id, t.${sheet.doc!.title} as title, t.${sheet.doc!.body} as body`);
      if (!d?.body) continue;
      const bytes = Buffer.from(`# ${d.title ?? ''}\n\n${d.body}\n`, 'utf8');
      yield { path: `${base}/${unique(`${safeName(d.title || '題名なし')}.md`, d.id)}`, size: bytes.length, body: once(bytes) };
    }
    for (const b of blobs) {
      const r = await this.row<{ bytes: Buffer | null }>(scope, sheet, b, `t.${sheet.bytes} as bytes`);
      if (!r?.bytes) continue;
      yield { path: `${base}/${unique(safeName(b) + extensionOf(r.bytes), b)}`, size: r.bytes.length, body: once(r.bytes) };
    }
    for (const f of files) {
      if (placed.has(f.key)) continue;
      const got = await this.open(scope.tenantId, f.key).catch(() => null);
      if (!got) { if (!f.optional) missing.push(`${base}/${f.name || f.key}`); continue; }
      placed.add(f.key);
      const name = safeName(f.name || f.key);
      yield { path: `${base}/${unique(/\.[A-Za-z0-9]{1,8}$/.test(name) ? name : name + extensionOf(got.head), f.key)}`, size: got.size, body: got.body };
    }
  }

  /** 表を CSV にして一時ファイルへ書き、つながるファイルの名前を集める。 */
  private async dump(scope: ExportScope, sheet: ExportSheet, path: string) {
    const files: { key: string; name: string; optional: boolean }[] = [];
    const docs: string[] = [];
    const blobs: string[] = [];
    let rows = 0;
    const out = await open(path, 'w');
    try {
      await this.inScope(scope, async (client) => {
        const { rows: all } = await client.query<Column>(
          "select column_name as name, udt_name as type from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position", [sheet.table]);
        const columns = all.filter((c) => c.type !== 'bytea' && c.type !== 'vector' && !isWithheldColumn(c.name));
        const has = (n: string) => all.some((c) => c.name === n);
        const pick = (c: Column) => c.type === 'timestamptz' ? `to_char(t.${c.name} at time zone 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI:SS') as "${c.name}"`
          : c.type === 'date' || c.type === 'int8' || c.type === 'numeric' ? `t.${c.name}::text as "${c.name}"`
          : c.type.startsWith('_') ? `array_to_string(t.${c.name}, '、') as "${c.name}"` : `t.${c.name} as "${c.name}"`;
        const { where, params } = narrow(scope, sheet);
        await client.query(
          `declare export_rows no scroll cursor for select ${columns.map(pick).join(', ')} from ${sheet.table} t where ${where} ${has('created_at') ? 'order by t.created_at' : ''}`, params);
        await out.write(`\ufeff${columns.map((c) => csvEscape(columnLabel(c.name))).join(',')}\r\n`);
        for (;;) {
          const { rows: got } = await client.query<Record<string, unknown>>(`fetch ${BATCH} from export_rows`);
          if (got.length === 0) break;
          rows += got.length;
          await out.write(got.map((r) => `${columns.map((c) => csvEscape(cell(r[c.name], c.type))).join(',')}\r\n`).join(''));
          for (const r of got) {
            if (sheet.doc) docs.push(String(r[pkOf(sheet)]));
            if (sheet.bytes) blobs.push(String(r[pkOf(sheet)]));
            for (const s of sheet.stored ?? []) {
              const v = r[s.from ?? 'id'];
              // 版によって無いことがあるもの（販促物の Canva の書き出しなど）は、無くても知らせない
              if (v) files.push({ key: s.key(String(v)), name: s.name ? String(r[s.name] ?? '') : '', optional: (sheet.stored?.length ?? 0) > 1 });
            }
          }
          const ids = got.flatMap((r) => (sheet.fileIds ?? []).flatMap((c) => (r[c] ? [String(r[c])] : [])));
          if (ids.length) {
            const { rows: names } = await client.query<{ id: string; name: string }>('select id, name from files where tenant_id = $1 and id = any($2)', [scope.tenantId, ids]);
            const by = new Map(names.map((x) => [x.id, x.name]));
            for (const f of new Set(ids)) files.push({ key: f, name: by.get(f) ?? '', optional: false });
          }
        }
        await client.query('close export_rows');
      });
    } finally {
      await out.close();
    }
    return { rows, files, docs, blobs };
  }

  /** 置き場のファイルを開く。無ければ `null`。 */
  private async open(tenantId: string, key: string): Promise<{ size: number; head: Uint8Array; body: AsyncIterable<Uint8Array> | Iterable<Uint8Array> } | null> {
    const { files } = this.deps;
    if (!files.openRead) {
      const bytes = await files.get(tenantId, key);
      return bytes ? { size: bytes.length, head: bytes, body: once(bytes) } : null;
    }
    const head = await files.openRead(tenantId, key, { start: 0, end: 15 });
    if (!head) return null;
    const parts: Uint8Array[] = [];
    if (head.size > 0) for await (const c of head.stream as unknown as AsyncIterable<Uint8Array>) parts.push(c);
    const store = files;
    return {
      size: head.size, head: Buffer.concat(parts),
      // 番が来てから開く（先に開くと、流している間ずっとファイルを持ち続ける）
      body: (async function* () {
        const r = head.size > 0 ? await store.openRead!(tenantId, key) : null;
        if (r) yield* r.stream as unknown as AsyncIterable<Uint8Array>;
      })(),
    };
  }

  /** 1 行だけを読み直す（本文と中身は大きいので、行を集めるときには持たない）。見える範囲の条件は、ここでも掛ける。 */
  private async row<T extends pg.QueryResultRow>(scope: ExportScope, sheet: ExportSheet, id: string, select: string): Promise<T | null> {
    const { where, params } = narrow(scope, sheet);
    return this.inScope(scope, async (client) => (await client.query<T>(`select ${select} from ${sheet.table} t where ${where} and t.${pkOf(sheet)} = $${params.length + 1}`, [...params, id])).rows[0] ?? null);
  }

  /** 会社と本人を設定した、読むだけの取引の中で行う。 */
  private async inScope<R>(scope: ExportScope, work: (client: pg.PoolClient) => Promise<R>): Promise<R> {
    const client = await this.deps.pool.connect();
    try {
      await client.query('begin isolation level repeatable read read only');
      await client.query("select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [scope.tenantId, scope.userId]);
      const r = await work(client);
      await client.query('commit');
      return r;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
