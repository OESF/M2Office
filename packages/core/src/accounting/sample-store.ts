/**
 * @file 見本の帳簿をデータベースに入れる・様子を見る・消す処理（仕様書 第58.29節、ADR-0192）。
 *
 * - **空の帳簿にだけ入れる。** 先に「見本」の印を付け、印が付かなければ（帳簿が空でなければ）何も入れない。確かめるのはデータベースの引き金（移行 259）
 * - **消せるのは、印のある帳簿だけ。** 消す関数はデータベースの所有者だけが呼べる。アプリのロールには許していないので、API からは消せない
 *
 * @remarks API から使うのは、体験用の会社に入れるときだけ。それ以外は開発の環境のコマンド（`scripts/sample-books.mjs`）が使う
 */

import type pg from 'pg';
import type { AccountingSettings, BkAccount, BkSampleMark } from '@m2office/shared';
import type { MemoryBooks } from './store.js';

/** 入れる前に戻すための控え。 */
export interface SampleBefore {
  accounting: AccountingSettings;
  fiscalYearStartMonth: number;
}

/** 見本の帳簿の様子。 */
export interface SampleStatus {
  mark: BkSampleMark;
  before: SampleBefore;
  entries: number;
  /** 見本を入れた後に人が足した仕訳 */
  added: number;
  voucherIds: string[];
  /** 借入の返済の予定表（ファイルも一緒に消す） */
  loanIds: string[];
}

/** 帳簿が空でないので、見本を入れられない。 */
export class SampleNotEmpty extends Error {
  constructor() { super('この会社の帳簿には、もう記録があります。見本は、空の帳簿にだけ入れられます'); }
}

type Client = Pick<pg.ClientBase, 'query'>;

/**
 * 見本の帳簿を、1 回の処理で入れる。途中で失敗したら何も残らない。
 *
 * @param c - つないだ口。処理の始まりと終わりはこの関数が行う
 * @throws SampleNotEmpty 帳簿が空でないとき
 * @remarks 危険度: write-internal（空の帳簿に入れる。本物の帳簿には触れない）
 */
export async function insertSampleBooks(c: Client, tenantId: string, b: MemoryBooks, mark: BkSampleMark, before: SampleBefore): Promise<void> {
  const all = (sql: string, rows: unknown[]) => c.query(sql, [tenantId, JSON.stringify(rows)]);
  await c.query('begin');
  try {
    await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
    // 同じ会社に同時に入れないよう、先に行を取る
    await c.query('insert into bk_state (tenant_id) values ($1) on conflict do nothing', [tenantId]);
    await c.query('select 1 from bk_state where tenant_id = $1 for update', [tenantId]);
    const accounts = (await c.query<BkAccount>('select id, name, section, role, tax, variable, active, sort, kin from bk_accounts where tenant_id = $1', [tenantId])).rows;
    const lastEvent = Number((await c.query<{ n: string | null }>('select max(id) as n from bk_events where tenant_id = $1', [tenantId])).rows[0]?.n ?? 0);
    await c.query('update bk_state set sample = $2, last_no = $3, synced_at = now(), sync_error = \'\' where tenant_id = $1', [tenantId, JSON.stringify({ ...mark, before: { ...before, accounts, lastEvent } }), b.lastNo]);

    await c.query('delete from bk_accounts where tenant_id = $1', [tenantId]);
    await all(`insert into bk_accounts (tenant_id, id, name, section, role, tax, variable, active, sort, kin)
      select $1, x.id, x.name, x.section, x.role, x.tax, x.variable, x.active, x.sort, x.kin
        from jsonb_to_recordset($2::jsonb) as x(id text, name text, section text, role text, tax text, variable boolean, active boolean, sort integer, kin text)`, b.accounts);
    await all(`insert into bk_entries (tenant_id, id, no, entry_on, party, memo, source, source_id, decided, reason, adjusting, voucher_id, reviewed_at, reviewed_by, voided_at, created_by, created_at, updated_at)
      select $1, x.id, x.no, x.date, x.party, x.memo, x.source, x."sourceId", x.decided, left(x.reason, 200), x.adjusting, x."voucherId", x."reviewedAt", case when x."reviewedAt" is null then null else x."createdBy" end, x."voidedAt", x."createdBy", now(), now()
        from jsonb_to_recordset($2::jsonb) as x(id text, no integer, date date, party text, memo text, source text, "sourceId" text, decided text, reason text, adjusting boolean, "voucherId" text, "reviewedAt" timestamptz, "voidedAt" timestamptz, "createdBy" text)`, b.entries);
    await all(`insert into bk_lines (tenant_id, entry_id, seq, side, account_id, amount, tax_kind, tax_rate, tax_deduct, tax_verified, tax_amount, ref)
      select $1, x.entry, x.seq, x.side, x.account, x.amount, x.kind, x.rate, x.deduct, x.verified, x.tax, x.ref
        from jsonb_to_recordset($2::jsonb) as x(entry text, seq integer, side text, account text, amount bigint, kind text, rate numeric, deduct integer, verified boolean, tax bigint, ref text)`,
    b.entries.flatMap((e) => e.lines.map((l, i) => ({ entry: e.id, seq: i + 1, side: l.side, account: l.accountId, amount: l.amount, kind: l.tax.kind, rate: l.tax.rate, deduct: l.tax.deduct, verified: l.tax.verified, tax: l.taxAmount, ref: l.ref }))));
    await all(`insert into bk_bank_accounts (tenant_id, id, kind, name, last4, account_id, layout, created_at)
      select $1, x.id, x.kind, x.name, x.last4, x."accountId", x.layout, x."createdAt" from jsonb_to_recordset($2::jsonb) as x(id text, kind text, name text, last4 text, "accountId" text, layout jsonb, "createdAt" timestamptz)`, b.banks);
    await all(`insert into bk_bank_files (tenant_id, id, bank_account_id, name, sha256, first_on, last_on, row_count, imported_by, imported_at)
      select $1, x.id, x."bankAccountId", x.name, x.sha256, x."firstOn", x."lastOn", x."rowCount", x."importedBy", x."importedAt"
        from jsonb_to_recordset($2::jsonb) as x(id text, "bankAccountId" text, name text, sha256 text, "firstOn" date, "lastOn" date, "rowCount" integer, "importedBy" text, "importedAt" timestamptz)`, b.files);
    await all(`insert into bk_bank_rows (tenant_id, id, bank_account_id, file_id, row_on, ord, description, amount, balance, row_key, entry_id)
      select $1, x.id, x."bankAccountId", x."fileId", x.date, x.ord, x.description, x.amount, x.balance, x.key, x."entryId"
        from jsonb_to_recordset($2::jsonb) as x(id text, "bankAccountId" text, "fileId" text, date date, ord bigint, description text, amount bigint, balance bigint, key text, "entryId" text)`, b.rows);
    await all(`insert into bk_rules (tenant_id, id, key, direction, account_id, party, tax_default, qualified, updated_by, updated_at)
      select $1, x.id, x.key, x.direction, x."accountId", x.party, x."taxDefault", x.qualified, x.by, x."updatedAt"
        from jsonb_to_recordset($2::jsonb) as x(id text, key text, direction text, "accountId" text, party text, "taxDefault" text, qualified boolean, by text, "updatedAt" timestamptz)`, b.rules.map((r) => ({ ...r, by: mark.by })));
    await all(`insert into bk_assets (tenant_id, id, name, kind, account_id, entry_id, booked_account_id, acquired_on, service_on, cost, method, legal_years, life_years, life_code, used_months, opening_month, opening_book, manual, disposal, note, created_by, created_at, updated_at)
      select $1, x.id, x.name, x.kind, x."accountId", x."entryId", x."bookedAccountId", x."acquiredOn", x."serviceOn", x.cost, x.method, x."legalYears", x."lifeYears", x."lifeCode", x."usedMonths", x."openingMonth", x."openingBook", x.manual, x.disposal, x.note, x.by, x."createdAt", x."updatedAt"
        from jsonb_to_recordset($2::jsonb) as x(id text, name text, kind text, "accountId" text, "entryId" text, "bookedAccountId" text, "acquiredOn" date, "serviceOn" date, cost bigint, method text, "legalYears" integer, "lifeYears" integer, "lifeCode" text, "usedMonths" integer, "openingMonth" text, "openingBook" bigint, manual jsonb, disposal jsonb, note text, by text, "createdAt" timestamptz, "updatedAt" timestamptz)`,
    b.assets.map((a) => ({ ...a, by: mark.by })));

    // 年度ごとの答えと期限。印だけの行（知らせた段）は、見本のものに替える
    const keyed = (sql: string, rows: { key: string; kind?: string; data: unknown }[]) => c.query(sql, [tenantId, JSON.stringify(rows), mark.by]);
    const X = 'jsonb_to_recordset($2::jsonb) as x(key text, kind text, data jsonb)';
    await keyed(`insert into bk_closings (tenant_id, year_to, answers, updated_by) select $1, x.key, x.data, $3 from ${X}`, [...b.closings].map(([key, data]) => ({ key, data })));
    if (b.filer) await c.query('insert into bk_filers (tenant_id, profile, updated_by) values ($1, $2, $3)', [tenantId, JSON.stringify(b.filer), mark.by]);
    await keyed(`insert into bk_returns (tenant_id, year_to, kind, answers, updated_by) select $1, x.key, x.kind, x.data, $3 from ${X} on conflict (tenant_id, year_to, kind) do update set answers = excluded.answers`,
      [...b.returns].map(([k, data]) => ({ kind: k.split(':')[0]!, key: k.split(':')[1]!, data })));
    await keyed(`insert into bk_outlooks (tenant_id, year_to, answers, updated_by) select $1, x.key, x.data, $3 from ${X} on conflict (tenant_id, year_to) do update set answers = excluded.answers`,
      [...b.outlooks].map(([key, v]) => ({ key, data: v.answers })));
    await keyed(`insert into bk_deadlines (tenant_id, key, data, updated_by) select $1, x.key, x.data, $3 from ${X} on conflict (tenant_id, key) do update set data = excluded.data`,
      [...b.deadlines].map(([key, v]) => ({ key, data: v.data })));
    await all(`insert into bk_events (tenant_id, entry_id, action, actor_id, detail, at) select $1, x."entryId", x.action, x."actorId", x.detail, x.at
      from jsonb_to_recordset($2::jsonb) as x("entryId" text, action text, "actorId" text, detail jsonb, at timestamptz)`, b.events);
    // 締めた月は最後に入れる（先に入れると、締めた月を守る引き金が仕訳を断る）
    await all(`insert into bk_periods (tenant_id, month, status, closed_by, closed_at) select $1, x.month, x.status, x."closedBy", x."closedAt"
      from jsonb_to_recordset($2::jsonb) as x(month text, status text, "closedBy" text, "closedAt" timestamptz)`, b.periods);
    await c.query('commit');
  } catch (err) {
    await c.query('rollback').catch(() => undefined);
    if (err instanceof Error && /m2o_bk_sample:(not_empty|fixed)/.test(err.message)) throw new SampleNotEmpty();
    throw err;
  }
}

/** 見本の帳簿の様子。見本でなければ `null`。 */
export async function sampleStatus(c: Client, tenantId: string): Promise<SampleStatus | null> {
  const s = (await c.query<{ sample: (BkSampleMark & { before: SampleBefore & { lastNo?: number } }) | null }>('select sample from bk_state where tenant_id = $1', [tenantId])).rows[0]?.sample;
  if (!s) return null;
  const [n] = (await c.query<{ entries: string; added: string }>(`select count(*) as entries, count(*) filter (where e.created_at > (select min(created_at) from bk_entries where tenant_id = $1)) as added from bk_entries e where e.tenant_id = $1`, [tenantId])).rows;
  const { before, ...mark } = s;
  return {
    mark: { version: mark.version, scene: mark.scene, date: mark.date, by: mark.by }, before: { accounting: before.accounting, fiscalYearStartMonth: before.fiscalYearStartMonth },
    entries: Number(n?.entries ?? 0), added: Number(n?.added ?? 0), voucherIds: (await c.query<{ id: string }>('select id from bk_vouchers where tenant_id = $1', [tenantId])).rows.map((r) => r.id),
    loanIds: (await c.query<{ id: string }>('select id from bk_loans where tenant_id = $1', [tenantId])).rows.map((r) => r.id),
  };
}

/**
 * 見本の帳簿を丸ごと消し、科目を入れる前に戻す。
 *
 * @param owner - **データベースの所有者のロール**でつないだ口（アプリのロールでは断られる）
 * @returns 消した仕訳の数
 * @remarks 危険度: 高（帳簿を消す）。印のない帳簿には、データベースの関数が断って何もしない
 */
export async function removeSampleBooks(owner: Client, tenantId: string): Promise<number> {
  return Number((await owner.query<{ n: number }>('select m2o_bk_sample_remove($1) as n', [tenantId])).rows[0]!.n);
}
