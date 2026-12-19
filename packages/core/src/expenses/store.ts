/**
 * @file 経費の精算の置き場（仕様書 第57.11節）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * 経費 1 件・領収書の目録・操作の記録・アカウントの無い人のスマホの登録を、会社ごとに持つ。
 * 状態を進める口（{@link ExpenseStore.transition}）は、いまの状態を条件にして 1 回で書き換える（二重の確定を防ぐ）。
 * 見せる範囲は、この置き場ではなく処理（`service.ts`）で絞る。
 */

import pg from 'pg';
import type { ExpenseCheckNote, ExpenseFareSource, ExpenseFlagKind, ExpenseItem, ExpensePass, ExpenseReceipt, ExpenseRoute, ExpenseRule, ExpenseStatus, ExpenseTaxLine } from '@m2office/shared';
import { createPool } from '../repository/pool.js';

/** スマホの登録（第57.3.1節）。 */
export interface ExpensePhone {
  id: string;
  employeeId: string;
  inviteHash: string | null;
  inviteExpires: string | null;
  keyHash: string | null;
  issuedBy: string;
  issuedAt: string;
  registeredAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** 経費の探し方。 */
export interface ExpenseQuery {
  /** この人たちの経費か、この人が代わりに入れた経費 */
  mine?: { persons: { kind: 'user' | 'employee'; id: string }[]; enteredBy?: string };
  person?: { kind: 'user' | 'employee'; id: string };
  /** この日時より後に入ったものだけ（本人のスマホ・記録の持ち出し） */
  createdSince?: string;
  /** この日時より前に入ったものだけ（記録の持ち出し） */
  createdBefore?: string;
  statuses?: ExpenseStatus[];
  from?: string;
  to?: string;
  min?: number;
  max?: number;
  q?: string;
  /** 会計に渡していないものだけ */
  notExported?: boolean;
  limit?: number;
  offset?: number;
}

/** 操作の記録 1 つ。 */
export interface ExpenseEvent {
  itemId: string;
  action: string;
  actorKind: 'user' | 'self' | 'system';
  actorId: string;
  detail: Record<string, unknown>;
  at: string;
}

/** 状態を進めるときに書く値。 */
export interface ExpenseTransition {
  status: ExpenseStatus;
  at: string;
  by?: string;
  reason?: string;
}

/** 紙と見比べた結果（第57.9.1節）。 */
export interface ReceiptPaper {
  paper: 'discard' | 'keep';
  reason: string;
  /** いま見比べたなら、その日時と人。`null` なら前の記録のまま */
  matched: { at: string; by: string } | null;
}

/** 領収書の記録の行（撮り直しの前のものを含む。記録の持ち出しに使う）。 */
export interface ExpenseReceiptRecord extends ExpenseReceipt {
  itemId: string;
  uploadedBy: string;
  /** データベースの時計で記録した日時 */
  recordedAt: string;
  matchedBy: string | null;
  /** 撮り直しで替えた日時。今のものなら `null` */
  replacedAt: string | null;
}

/** 会社ごとの経費の控え（規程から読み取った決まり）。 */
export interface ExpenseRulesState {
  rules: ExpenseRule[];
  /** 読んだ規程の節のハッシュ。変わったら読み直す */
  hash: string | null;
  readAt: string | null;
  error: string;
}

/** 経費の置き場。 */
export interface ExpenseStore {
  createItem(tenantId: string, item: ExpenseItem, routeKey: string | null): Promise<void>;
  getItem(tenantId: string, id: string): Promise<ExpenseItem | null>;
  /** 中身を書き換える（下書きと差し戻しのときだけ）。書き換えたら true。 */
  updateItem(tenantId: string, item: ExpenseItem, routeKey: string | null): Promise<boolean>;
  /** 出していない下書きを消す。消したら true。 */
  deleteDraft(tenantId: string, id: string): Promise<boolean>;
  listItems(tenantId: string, q: ExpenseQuery): Promise<ExpenseItem[]>;
  countItems(tenantId: string, q: ExpenseQuery): Promise<number>;
  /** `from` の状態にあるものだけを進める。進めた ID を返す。 */
  transition(tenantId: string, ids: string[], from: ExpenseStatus[], t: ExpenseTransition): Promise<string[]>;
  setFlags(tenantId: string, id: string, flags: ExpenseFlagKind[], checks: ExpenseCheckNote[]): Promise<void>;
  markExported(tenantId: string, ids: string[], at: string): Promise<void>;
  /** 重なる経費の印（同じ領収書・同じ日付と支払先と額・同じ人の同じ日の同じ向きの区間）。 */
  duplicates(tenantId: string, item: ExpenseItem, routeKey: string | null): Promise<ExpenseFlagKind[]>;
  /** 同じ区間の、いちばん新しい確定した運賃（片道）。運賃のサービスが返した額は使わない（第57.6.3節）。 */
  lastFare(tenantId: string, routeKey: string): Promise<{ oneWay: number; date: string } | null>;
  /** 同じ区間の、いちばん新しい確定した車の距離（片道）。 */
  lastDistance(tenantId: string, routeKey: string): Promise<{ distanceKm: number; date: string } | null>;

  /** 領収書を足す。前の領収書は残し、今のものでなくする。 */
  addReceipt(tenantId: string, itemId: string, r: ExpenseReceipt, by: string): Promise<void>;
  getReceipt(tenantId: string, id: string): Promise<(ExpenseReceipt & { itemId: string }) | null>;
  /** 経費についた領収書の ID（撮り直しの前のものを含む）。 */
  receiptIds(tenantId: string, itemId: string): Promise<string[]>;
  /** 経費についた領収書の記録（入れた順。撮り直しの前のものを含む）。 */
  receiptRecords(tenantId: string, itemIds: string[]): Promise<ExpenseReceiptRecord[]>;
  /** 今の領収書に、紙と見比べた結果を書く。 */
  setPaper(tenantId: string, receiptId: string, p: ReceiptPaper): Promise<void>;

  addEvents(tenantId: string, events: ExpenseEvent[]): Promise<void>;
  listEvents(tenantId: string, itemId: string): Promise<ExpenseEvent[]>;
  /** いくつもの経費の操作の記録（古い順。記録の持ち出しに使う）。 */
  listEventsOf(tenantId: string, itemIds: string[]): Promise<ExpenseEvent[]>;

  createPhone(tenantId: string, p: ExpensePhone): Promise<void>;
  /** QR の印を 1 回だけ使って登録する。同じ人のほかの登録は切る。使えなければ `null`。 */
  registerPhone(tenantId: string, inviteHash: string, keyHash: string, at: string): Promise<ExpensePhone | null>;
  phoneByKey(tenantId: string, keyHash: string): Promise<ExpensePhone | null>;
  touchPhone(tenantId: string, id: string, at: string): Promise<void>;
  revokePhones(tenantId: string, employeeId: string, at: string): Promise<number>;
  /** 切れていない登録（新しい順）。 */
  listPhones(tenantId: string): Promise<ExpensePhone[]>;

  /** 人の定期の区間。 */
  getPasses(tenantId: string, person: { kind: 'user' | 'employee'; id: string }): Promise<ExpensePass[]>;
  savePasses(tenantId: string, person: { kind: 'user' | 'employee'; id: string }, passes: ExpensePass[]): Promise<void>;
  /** 働いている人（`keep` の「種類:ID」）のほかの定期の区間を消す。 */
  prunePasses(tenantId: string, keep: string[]): Promise<number>;
  /** 規程から読み取った決まり。 */
  getRules(tenantId: string): Promise<ExpenseRulesState>;
  saveRules(tenantId: string, s: ExpenseRulesState): Promise<void>;
  /** その締め日の知らせを、まだなら自分が送ると決める（何度呼んでも、true は 1 回だけ）。 */
  claimReminder(tenantId: string, closing: string): Promise<boolean>;

  /**
   * 残す期間を過ぎたものを引く（下書きは最後に触った日時、ほかは日付）。
   *
   * @param before.keepPhotos 画像の付いた下書きを、ほかと同じ期間残す（スキャナ保存を使う会社）
   */
  expired(tenantId: string, before: { draft: string; done: string; keepPhotos?: boolean }): Promise<string[]>;
  /** 期間を過ぎたものを消す。 */
  purge(tenantId: string, ids: string[]): Promise<number>;
  /** 使えなくなってから `before` を過ぎたスマホの登録（取り消した・使わずに切れた・登録されなかった QR）を消す。 */
  purgePhones(tenantId: string, before: string): Promise<number>;
}

/** 中身を書き換えられる状態。 */
export const EDITABLE: ExpenseStatus[] = ['draft', 'returned'];

interface ItemRow {
  id: string; person_kind: 'user' | 'employee'; person_id: string; person_name: string; entered_kind: 'user' | 'self'; entered_by: string; entered_name: string;
  spent_on: string | null; category_id: string; amount: number | null; payee: string; note: string; attendees: string; invoice_number: string;
  tax_lines: ExpenseTaxLine[]; route: ExpenseRoute | null; amount_source: ExpenseFareSource; source_note: string; status: ExpenseStatus; return_reason: string;
  flags: ExpenseFlagKind[]; checks: ExpenseCheckNote[]; pay_month: string | null; submitted_at: Date | string | null; confirmed_at: Date | string | null; confirmed_by: string | null; paid_at: Date | string | null;
  exported_at: Date | string | null; created_at: Date | string; updated_at: Date | string;
  r_id: string | null; r_kind: ExpenseReceipt['kind'] | null; r_bytes: number | null; r_sha: string | null; r_read: number | null; r_at: Date | string | null;
  r_width: number | null; r_height: number | null; r_color: boolean | null; r_matched: Date | string | null; r_paper: 'discard' | 'keep' | null; r_reason: string | null;
}

const iso = (d: Date | string | null): string | null => (d === null || d === undefined ? null : new Date(d).toISOString());

function toItem(r: ItemRow): ExpenseItem {
  return {
    id: r.id, person: { kind: r.person_kind, id: r.person_id, name: r.person_name }, enteredBy: { kind: r.entered_kind, id: r.entered_by, name: r.entered_name },
    date: r.spent_on, categoryId: r.category_id, amount: r.amount, payee: r.payee, note: r.note, attendees: r.attendees, invoiceNumber: r.invoice_number,
    taxLines: r.tax_lines ?? [], route: r.route, amountSource: r.amount_source, sourceNote: r.source_note, status: r.status, returnReason: r.return_reason,
    flags: r.flags, checks: r.checks ?? [], payMonth: r.pay_month, receipt: r.r_id ? {
      id: r.r_id, kind: r.r_kind!, bytes: r.r_bytes!, sha256: r.r_sha!, readAmount: r.r_read, uploadedAt: iso(r.r_at)!,
      width: r.r_width, height: r.r_height, color: r.r_color, matchedAt: iso(r.r_matched), paper: r.r_paper, paperReason: r.r_reason ?? '',
    } : null,
    submittedAt: iso(r.submitted_at), confirmedAt: iso(r.confirmed_at), confirmedBy: r.confirmed_by, paidAt: iso(r.paid_at), exportedAt: iso(r.exported_at),
    createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!,
  };
}

const SELECT = `select i.*, to_char(i.spent_on, 'YYYY-MM-DD') as spent_on,
    r.id as r_id, r.kind as r_kind, r.bytes as r_bytes, r.sha256 as r_sha, r.read_amount as r_read, r.uploaded_at as r_at,
    r.width as r_width, r.height as r_height, r.color as r_color, r.matched_at as r_matched, r.paper as r_paper, r.paper_reason as r_reason
  from exp_items i left join exp_receipts r on r.tenant_id = i.tenant_id and r.item_id = i.id and r.replaced_at is null`;

/** 探す言葉が経費の番号（{@link expenseNumber}）なら、ID の頭。違えば空。 */
const numberHead = (q: string) => /^e?([0-9a-f]{8})$/i.exec(q.trim())?.[1]?.toLowerCase() ?? '';

/** 探し方を、条件の文と値にする（`$1` は会社）。 */
function where(q: ExpenseQuery, params: unknown[]): string {
  const w = ['i.tenant_id = $1'];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (q.mine) {
    const or = q.mine.persons.map((x) => `(i.person_kind = ${p(x.kind)} and i.person_id = ${p(x.id)})`);
    if (q.mine.enteredBy) or.push(`(i.entered_kind = 'user' and i.entered_by = ${p(q.mine.enteredBy)})`);
    w.push(or.length ? `(${or.join(' or ')})` : 'false');
  }
  if (q.person) w.push(`i.person_kind = ${p(q.person.kind)} and i.person_id = ${p(q.person.id)}`);
  if (q.createdSince) w.push(`i.created_at >= ${p(q.createdSince)}`);
  if (q.createdBefore) w.push(`i.created_at < ${p(q.createdBefore)}`);
  if (q.statuses) w.push(`i.status = any(${p(q.statuses)})`);
  if (q.from) w.push(`i.spent_on >= ${p(q.from)}`);
  if (q.to) w.push(`i.spent_on <= ${p(q.to)}`);
  if (q.min !== undefined) w.push(`i.amount >= ${p(q.min)}`);
  if (q.max !== undefined) w.push(`i.amount <= ${p(q.max)}`);
  if (q.notExported) w.push('i.exported_at is null');
  if (q.q) {
    const like = p(`%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    w.push(`(i.payee ilike ${like} or i.note ilike ${like} or i.person_name ilike ${like} or i.invoice_number ilike ${like} or i.route->>'from' ilike ${like} or i.route->>'to' ilike ${like} or left(i.id, 8) = ${p(numberHead(q.q))})`);
  }
  return w.join(' and ');
}

interface ReceiptRow {
  id: string; item_id: string; kind: ExpenseReceipt['kind']; bytes: number; sha256: string; read_amount: number | null; uploaded_by: string; uploaded_at: Date | string; replaced_at: Date | string | null;
  width: number | null; height: number | null; color: boolean | null; recorded_at: Date | string; matched_at: Date | string | null; matched_by: string | null; paper: 'discard' | 'keep' | null; paper_reason: string;
}

const toReceipt = (r: ReceiptRow): ExpenseReceiptRecord => ({
  id: r.id, itemId: r.item_id, kind: r.kind, bytes: r.bytes, sha256: r.sha256, readAmount: r.read_amount, uploadedBy: r.uploaded_by, uploadedAt: iso(r.uploaded_at)!, recordedAt: iso(r.recorded_at)!,
  replacedAt: iso(r.replaced_at), width: r.width, height: r.height, color: r.color, matchedAt: iso(r.matched_at), matchedBy: r.matched_by, paper: r.paper, paperReason: r.paper_reason,
});

interface PhoneRow {
  id: string; employee_id: string; invite_hash: string | null; invite_expires: Date | string | null; key_hash: string | null; issued_by: string; issued_at: Date | string;
  registered_at: Date | string | null; last_used_at: Date | string | null; revoked_at: Date | string | null;
}

const toPhone = (r: PhoneRow): ExpensePhone => ({
  id: r.id, employeeId: r.employee_id, inviteHash: r.invite_hash, inviteExpires: iso(r.invite_expires), keyHash: r.key_hash, issuedBy: r.issued_by,
  issuedAt: iso(r.issued_at)!, registeredAt: iso(r.registered_at), lastUsedAt: iso(r.last_used_at), revokedAt: iso(r.revoked_at),
});

/**
 * PostgreSQL の経費の置き場。
 *
 * @remarks テナント境界: 問い合わせのたびに会社を `app.tenant_id` に入れ、行単位の制限で絞る（不変則 I-2）
 */
export class PostgresExpenseStore implements ExpenseStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 4, name: 'expenses' });
  }

  /** 接続を閉じる（テスト用）。 */
  async close(): Promise<void> { await this.pool.end(); }

  private async tx<T>(tenantId: string, fn: (q: <R extends pg.QueryResultRow>(text: string, params?: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const out = await fn(async <R extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await c.query<R>(text, params)).rows);
      await c.query('commit');
      return out;
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  private q<R extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<R[]> {
    return this.tx(tenantId, (q) => q<R>(text, params));
  }

  async createItem(tenantId: string, i: ExpenseItem, routeKey: string | null): Promise<void> {
    await this.q(tenantId,
      `insert into exp_items (id, tenant_id, person_kind, person_id, person_name, entered_kind, entered_by, entered_name, spent_on, category_id, amount, payee, note,
         attendees, invoice_number, tax_lines, route, route_key, amount_source, source_note, status, flags, created_at, updated_at, checks)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)`,
      [i.id, tenantId, i.person.kind, i.person.id, i.person.name, i.enteredBy.kind, i.enteredBy.id, i.enteredBy.name, i.date, i.categoryId, i.amount, i.payee, i.note,
        i.attendees, i.invoiceNumber, JSON.stringify(i.taxLines), i.route ? JSON.stringify(i.route) : null, routeKey, i.amountSource, i.sourceNote, i.status, i.flags,
        i.createdAt, i.updatedAt, JSON.stringify(i.checks)]);
  }

  async getItem(tenantId: string, id: string): Promise<ExpenseItem | null> {
    const rows = await this.q<ItemRow>(tenantId, `${SELECT} where i.tenant_id = $1 and i.id = $2`, [tenantId, id]);
    return rows[0] ? toItem(rows[0]) : null;
  }

  async updateItem(tenantId: string, i: ExpenseItem, routeKey: string | null): Promise<boolean> {
    const rows = await this.q(tenantId,
      `update exp_items set spent_on = $3, category_id = $4, amount = $5, payee = $6, note = $7, attendees = $8, invoice_number = $9, tax_lines = $10, route = $11,
         route_key = $12, amount_source = $13, source_note = $14, flags = $15, updated_at = $16, checks = $18
       where tenant_id = $1 and id = $2 and status = any($17) returning id`,
      [tenantId, i.id, i.date, i.categoryId, i.amount, i.payee, i.note, i.attendees, i.invoiceNumber, JSON.stringify(i.taxLines), i.route ? JSON.stringify(i.route) : null,
        routeKey, i.amountSource, i.sourceNote, i.flags, i.updatedAt, EDITABLE, JSON.stringify(i.checks)]);
    return rows.length > 0;
  }

  async deleteDraft(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, `delete from exp_items where tenant_id = $1 and id = $2 and status = 'draft' and submitted_at is null returning id`, [tenantId, id])).length > 0;
  }

  async listItems(tenantId: string, q: ExpenseQuery): Promise<ExpenseItem[]> {
    const params: unknown[] = [tenantId];
    const w = where(q, params);
    params.push(Math.max(1, Math.min(5001, q.limit ?? 200)), Math.max(0, q.offset ?? 0));
    const rows = await this.q<ItemRow>(tenantId,
      `${SELECT} where ${w} order by i.spent_on desc nulls first, i.created_at desc, i.id limit $${params.length - 1} offset $${params.length}`, params);
    return rows.map(toItem);
  }

  async countItems(tenantId: string, q: ExpenseQuery): Promise<number> {
    const params: unknown[] = [tenantId];
    const rows = await this.q<{ n: string }>(tenantId, `select count(*) as n from exp_items i where ${where(q, params)}`, params);
    return Number(rows[0]?.n ?? 0);
  }

  async transition(tenantId: string, ids: string[], from: ExpenseStatus[], t: ExpenseTransition): Promise<string[]> {
    const rows = await this.q<{ id: string }>(tenantId,
      `update exp_items set status = $4, updated_at = $5,
         submitted_at = case when $4 = 'submitted' and status <> 'confirmed' then $5 else submitted_at end,
         confirmed_at = case when $4 = 'confirmed' then $5 when $4 = 'submitted' then null else confirmed_at end,
         confirmed_by = case when $4 = 'confirmed' then $6 when $4 = 'submitted' then null else confirmed_by end,
         paid_at = case when $4 = 'paid' then $5 else paid_at end,
         return_reason = case when $4 = 'returned' then $7 when $4 = 'submitted' then '' else return_reason end
       where tenant_id = $1 and id = any($2) and status = any($3)
         and ($4 in ('draft', 'returned', 'withdrawn') or (spent_on is not null and amount is not null)) returning id`,
      [tenantId, ids, from, t.status, t.at, t.by ?? null, t.reason ?? '']);
    return rows.map((r) => r.id);
  }

  async setFlags(tenantId: string, id: string, flags: ExpenseFlagKind[], checks: ExpenseCheckNote[]): Promise<void> {
    await this.q(tenantId, `update exp_items set flags = $3, checks = $4 where tenant_id = $1 and id = $2`, [tenantId, id, flags, JSON.stringify(checks)]);
  }

  async markExported(tenantId: string, ids: string[], at: string): Promise<void> {
    await this.q(tenantId, `update exp_items set exported_at = $3 where tenant_id = $1 and id = any($2)`, [tenantId, ids, at]);
  }

  async duplicates(tenantId: string, i: ExpenseItem, routeKey: string | null): Promise<ExpenseFlagKind[]> {
    const rows = await this.q<{ receipt: boolean; same: boolean; route: boolean }>(tenantId,
      `select
         exists (select 1 from exp_receipts r join exp_items o on o.tenant_id = r.tenant_id and o.id = r.item_id
                 where r.tenant_id = $1 and r.item_id <> $2 and r.sha256 = $3 and o.status <> 'withdrawn') as receipt,
         exists (select 1 from exp_items where tenant_id = $1 and id <> $2 and status <> 'withdrawn' and $6 <> '' and payee = $6 and spent_on = $4::date and amount = $5::int) as same,
         exists (select 1 from exp_items where tenant_id = $1 and id <> $2 and status <> 'withdrawn' and route_key = $7 and spent_on = $4::date
                 and person_kind = $8 and person_id = $9 and route->>'from' = $10) as route`,
      [tenantId, i.id, i.receipt?.sha256 ?? '', i.date, i.amount, i.payee, routeKey, i.person.kind, i.person.id, i.route?.from ?? '']);
    const r = rows[0]!;
    return [...(r.receipt ? ['same-receipt' as const] : []), ...(r.same ? ['duplicate' as const] : []), ...(r.route ? ['same-route' as const] : [])];
  }

  async lastFare(tenantId: string, routeKey: string): Promise<{ oneWay: number; date: string } | null> {
    const rows = await this.q<{ fare: number; d: string }>(tenantId,
      `select (route->>'oneWay')::int as fare, to_char(spent_on, 'YYYY-MM-DD') as d from exp_items
       where tenant_id = $1 and route_key = $2 and status in ('confirmed', 'paid') and route->>'oneWay' is not null and amount > 0 and amount_source <> 'provider'
       order by spent_on desc, confirmed_at desc limit 1`, [tenantId, routeKey]);
    return rows[0] ? { oneWay: rows[0].fare, date: rows[0].d } : null;
  }

  async lastDistance(tenantId: string, routeKey: string): Promise<{ distanceKm: number; date: string } | null> {
    const rows = await this.q<{ km: number; d: string }>(tenantId,
      `select (route->>'distanceKm')::float8 as km, to_char(spent_on, 'YYYY-MM-DD') as d from exp_items
       where tenant_id = $1 and route_key = $2 and status in ('confirmed', 'paid') and route->>'distanceKm' is not null and amount > 0
       order by spent_on desc, confirmed_at desc limit 1`, [tenantId, routeKey]);
    return rows[0] ? { distanceKm: rows[0].km, date: rows[0].d } : null;
  }

  async addReceipt(tenantId: string, itemId: string, r: ExpenseReceipt, by: string): Promise<void> {
    await this.tx(tenantId, async (q) => {
      await q(`update exp_receipts set replaced_at = $3 where tenant_id = $1 and item_id = $2 and replaced_at is null`, [tenantId, itemId, r.uploadedAt]);
      await q(`insert into exp_receipts (id, tenant_id, item_id, kind, bytes, sha256, read_amount, uploaded_by, uploaded_at, width, height, color)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [r.id, tenantId, itemId, r.kind, r.bytes, r.sha256, r.readAmount, by, r.uploadedAt, r.width, r.height, r.color]);
    });
  }

  async getReceipt(tenantId: string, id: string): Promise<(ExpenseReceipt & { itemId: string }) | null> {
    const rows = await this.q<ReceiptRow>(tenantId, `select * from exp_receipts where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toReceipt(rows[0]) : null;
  }

  async receiptIds(tenantId: string, itemId: string): Promise<string[]> {
    return (await this.q<{ id: string }>(tenantId, `select id from exp_receipts where tenant_id = $1 and item_id = $2`, [tenantId, itemId])).map((r) => r.id);
  }

  async receiptRecords(tenantId: string, itemIds: string[]): Promise<ExpenseReceiptRecord[]> {
    return (await this.q<ReceiptRow>(tenantId, `select * from exp_receipts where tenant_id = $1 and item_id = any($2) order by uploaded_at, id`, [tenantId, itemIds])).map(toReceipt);
  }

  async setPaper(tenantId: string, receiptId: string, p: ReceiptPaper): Promise<void> {
    await this.q(tenantId, `update exp_receipts set paper = $3, paper_reason = $4, matched_at = coalesce($5, matched_at), matched_by = coalesce($6, matched_by) where tenant_id = $1 and id = $2 and replaced_at is null`,
      [tenantId, receiptId, p.paper, p.reason, p.matched?.at ?? null, p.matched?.by ?? null]);
  }

  async addEvents(tenantId: string, events: ExpenseEvent[]): Promise<void> {
    if (events.length === 0) return;
    await this.tx(tenantId, async (q) => {
      for (const e of events) {
        await q(`insert into exp_events (tenant_id, item_id, action, actor_kind, actor_id, detail, at) values ($1, $2, $3, $4, $5, $6, $7)`,
          [tenantId, e.itemId, e.action, e.actorKind, e.actorId, JSON.stringify(e.detail), e.at]);
      }
    });
  }

  async listEvents(tenantId: string, itemId: string): Promise<ExpenseEvent[]> { return this.listEventsOf(tenantId, [itemId]); }

  async listEventsOf(tenantId: string, itemIds: string[]): Promise<ExpenseEvent[]> {
    const rows = await this.q<{ item_id: string; action: string; actor_kind: ExpenseEvent['actorKind']; actor_id: string; detail: Record<string, unknown>; at: Date | string }>(
      tenantId, `select * from exp_events where tenant_id = $1 and item_id = any($2) order by id`, [tenantId, itemIds]);
    return rows.map((r) => ({ itemId: r.item_id, action: r.action, actorKind: r.actor_kind, actorId: r.actor_id, detail: r.detail, at: iso(r.at)! }));
  }

  async createPhone(tenantId: string, p: ExpensePhone): Promise<void> {
    await this.q(tenantId, `insert into exp_phones (id, tenant_id, employee_id, invite_hash, invite_expires, issued_by, issued_at) values ($1, $2, $3, $4, $5, $6, $7)`,
      [p.id, tenantId, p.employeeId, p.inviteHash, p.inviteExpires, p.issuedBy, p.issuedAt]);
  }

  async registerPhone(tenantId: string, inviteHash: string, keyHash: string, at: string): Promise<ExpensePhone | null> {
    return this.tx(tenantId, async (q) => {
      const rows = await q<PhoneRow>(
        `update exp_phones set key_hash = $3, registered_at = $4, last_used_at = $4, invite_hash = null
         where tenant_id = $1 and invite_hash = $2 and invite_expires > $4 and revoked_at is null and key_hash is null returning *`, [tenantId, inviteHash, keyHash, at]);
      const p = rows[0];
      if (!p) return null;
      await q(`update exp_phones set revoked_at = $4 where tenant_id = $1 and employee_id = $2 and id <> $3 and revoked_at is null`, [tenantId, p.employee_id, p.id, at]);
      return toPhone(p);
    });
  }

  async phoneByKey(tenantId: string, keyHash: string): Promise<ExpensePhone | null> {
    const rows = await this.q<PhoneRow>(tenantId, `select * from exp_phones where tenant_id = $1 and key_hash = $2 and revoked_at is null`, [tenantId, keyHash]);
    return rows[0] ? toPhone(rows[0]) : null;
  }

  async touchPhone(tenantId: string, id: string, at: string): Promise<void> {
    await this.q(tenantId, `update exp_phones set last_used_at = $3 where tenant_id = $1 and id = $2`, [tenantId, id, at]);
  }

  async revokePhones(tenantId: string, employeeId: string, at: string): Promise<number> {
    return (await this.q(tenantId, `update exp_phones set revoked_at = $3 where tenant_id = $1 and employee_id = $2 and revoked_at is null returning id`, [tenantId, employeeId, at])).length;
  }

  async listPhones(tenantId: string): Promise<ExpensePhone[]> {
    return (await this.q<PhoneRow>(tenantId, `select * from exp_phones where tenant_id = $1 and revoked_at is null order by issued_at desc`, [tenantId])).map(toPhone);
  }

  async getPasses(tenantId: string, p: { kind: 'user' | 'employee'; id: string }): Promise<ExpensePass[]> {
    return (await this.q<{ passes: ExpensePass[] }>(tenantId, `select passes from exp_passes where tenant_id = $1 and person_kind = $2 and person_id = $3`, [tenantId, p.kind, p.id]))[0]?.passes ?? [];
  }

  async savePasses(tenantId: string, p: { kind: 'user' | 'employee'; id: string }, passes: ExpensePass[]): Promise<void> {
    await this.q(tenantId, `insert into exp_passes (tenant_id, person_kind, person_id, passes) values ($1, $2, $3, $4)
      on conflict (tenant_id, person_kind, person_id) do update set passes = excluded.passes, updated_at = now()`, [tenantId, p.kind, p.id, JSON.stringify(passes)]);
  }

  async prunePasses(tenantId: string, keep: string[]): Promise<number> {
    return (await this.q(tenantId, `delete from exp_passes where tenant_id = $1 and not (person_kind || ':' || person_id = any($2)) returning person_id`, [tenantId, keep])).length;
  }

  async getRules(tenantId: string): Promise<ExpenseRulesState> {
    const r = (await this.q<{ rules: ExpenseRule[]; rules_hash: string | null; rules_read_at: Date | string | null; rules_error: string }>(tenantId, `select * from exp_state where tenant_id = $1`, [tenantId]))[0];
    return { rules: r?.rules ?? [], hash: r?.rules_hash ?? null, readAt: iso(r?.rules_read_at ?? null), error: r?.rules_error ?? '' };
  }

  async saveRules(tenantId: string, s: ExpenseRulesState): Promise<void> {
    await this.q(tenantId, `insert into exp_state (tenant_id, rules, rules_hash, rules_read_at, rules_error) values ($1, $2, $3, $4, $5)
      on conflict (tenant_id) do update set rules = excluded.rules, rules_hash = excluded.rules_hash, rules_read_at = excluded.rules_read_at, rules_error = excluded.rules_error`,
    [tenantId, JSON.stringify(s.rules), s.hash, s.readAt, s.error]);
  }

  async claimReminder(tenantId: string, closing: string): Promise<boolean> {
    return (await this.q(tenantId, `insert into exp_state (tenant_id, reminded_close) values ($1, $2::date)
      on conflict (tenant_id) do update set reminded_close = excluded.reminded_close where exp_state.reminded_close is distinct from excluded.reminded_close returning tenant_id`, [tenantId, closing])).length > 0;
  }

  async expired(tenantId: string, before: { draft: string; done: string; keepPhotos?: boolean }): Promise<string[]> {
    return (await this.q<{ id: string }>(tenantId,
      `select id from exp_items i where tenant_id = $1 and (updated_at < $3 or (status = 'draft' and submitted_at is null and updated_at < $2
         and not ($4 and exists (select 1 from exp_receipts r where r.tenant_id = i.tenant_id and r.item_id = i.id)))) limit 500`,
      [tenantId, before.draft, before.done, before.keepPhotos === true])).map((r) => r.id);
  }

  async purge(tenantId: string, ids: string[]): Promise<number> {
    return (await this.q(tenantId, `delete from exp_items where tenant_id = $1 and id = any($2) returning id`, [tenantId, ids])).length;
  }

  async purgePhones(tenantId: string, before: string): Promise<number> {
    return (await this.q(tenantId,
      `delete from exp_phones where tenant_id = $1 and (revoked_at < $2 or (key_hash is null and invite_expires < $2) or (key_hash is not null and coalesce(last_used_at, registered_at) < $2)) returning id`,
      [tenantId, before])).length;
  }
}

/** テスト用のメモリの置き場。 */
export class MemoryExpenseStore implements ExpenseStore {
  readonly items = new Map<string, ExpenseItem & { tenantId: string; routeKey: string | null }>();
  readonly receipts: (ExpenseReceiptRecord & { tenantId: string })[] = [];
  readonly events: (ExpenseEvent & { tenantId: string })[] = [];
  readonly phones: (ExpensePhone & { tenantId: string })[] = [];
  readonly passes = new Map<string, ExpensePass[]>();
  readonly rules = new Map<string, ExpenseRulesState>();
  readonly reminded = new Map<string, string>();

  private view(i: ExpenseItem & { tenantId: string; routeKey: string | null }): ExpenseItem {
    const { tenantId, routeKey: _r, ...rest } = structuredClone(i);
    const r = this.receipts.find((x) => x.tenantId === tenantId && x.itemId === i.id && !x.replacedAt);
    if (!r) return { ...rest, receipt: null };
    const { tenantId: _t, itemId: _i, uploadedBy: _u, recordedAt: _a, matchedBy: _m, replacedAt: _p, ...receipt } = r;
    return { ...rest, receipt };
  }
  private raw(tenantId: string, id: string) {
    const i = this.items.get(id);
    return i && i.tenantId === tenantId ? i : null;
  }
  async createItem(tenantId: string, item: ExpenseItem, routeKey: string | null) { this.items.set(item.id, { ...structuredClone(item), tenantId, routeKey }); }
  async getItem(tenantId: string, id: string) { const i = this.raw(tenantId, id); return i ? this.view(i) : null; }
  async updateItem(tenantId: string, item: ExpenseItem, routeKey: string | null) {
    const i = this.raw(tenantId, item.id);
    if (!i || !EDITABLE.includes(i.status)) return false;
    this.items.set(item.id, { ...structuredClone(item), tenantId, routeKey });
    return true;
  }
  async deleteDraft(tenantId: string, id: string) {
    const i = this.raw(tenantId, id);
    return !!i && i.status === 'draft' && !i.submittedAt && this.items.delete(id);
  }
  private match(tenantId: string, q: ExpenseQuery): ExpenseItem[] {
    return [...this.items.values()].filter((i) => i.tenantId === tenantId
      && (!q.mine || q.mine.persons.some((p) => p.kind === i.person.kind && p.id === i.person.id) || (!!q.mine.enteredBy && i.enteredBy.kind === 'user' && i.enteredBy.id === q.mine.enteredBy))
      && (!q.person || (q.person.kind === i.person.kind && q.person.id === i.person.id))
      && (!q.createdSince || i.createdAt >= q.createdSince) && (!q.createdBefore || i.createdAt < q.createdBefore) && (!q.statuses || q.statuses.includes(i.status))
      && (!q.from || (!!i.date && i.date >= q.from)) && (!q.to || (!!i.date && i.date <= q.to))
      && (q.min === undefined || (i.amount !== null && i.amount >= q.min)) && (q.max === undefined || (i.amount !== null && i.amount <= q.max))
      && (!q.notExported || !i.exportedAt)
      && (!q.q || [i.payee, i.note, i.person.name, i.invoiceNumber, i.route?.from, i.route?.to].some((s) => s?.includes(q.q!)) || i.id.slice(0, 8) === numberHead(q.q)))
      .sort((a, b) => (b.date ?? '9').localeCompare(a.date ?? '9') || b.createdAt.localeCompare(a.createdAt)).map((i) => this.view(i));
  }
  async listItems(tenantId: string, q: ExpenseQuery) { return this.match(tenantId, q).slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 200)); }
  async countItems(tenantId: string, q: ExpenseQuery) { return this.match(tenantId, q).length; }
  async transition(tenantId: string, ids: string[], from: ExpenseStatus[], t: ExpenseTransition) {
    const done: string[] = [];
    for (const id of ids) {
      const i = this.raw(tenantId, id);
      if (!i || !from.includes(i.status)) continue;
      if (!['draft', 'returned', 'withdrawn'].includes(t.status) && (!i.date || i.amount === null)) continue;
      if (t.status === 'submitted') {
        if (i.status !== 'confirmed') i.submittedAt = t.at;
        i.confirmedAt = null; i.confirmedBy = null; i.returnReason = '';
      }
      if (t.status === 'confirmed') { i.confirmedAt = t.at; i.confirmedBy = t.by ?? null; }
      if (t.status === 'paid') i.paidAt = t.at;
      if (t.status === 'returned') i.returnReason = t.reason ?? '';
      i.status = t.status; i.updatedAt = t.at;
      done.push(id);
    }
    return done;
  }
  async setFlags(tenantId: string, id: string, flags: ExpenseFlagKind[], checks: ExpenseCheckNote[]) { const i = this.raw(tenantId, id); if (i) Object.assign(i, { flags, checks }); }
  async markExported(tenantId: string, ids: string[], at: string) { for (const id of ids) { const i = this.raw(tenantId, id); if (i) i.exportedAt = at; } }
  async duplicates(tenantId: string, item: ExpenseItem, routeKey: string | null) {
    const others = [...this.items.values()].filter((o) => o.tenantId === tenantId && o.id !== item.id && o.status !== 'withdrawn');
    const out: ExpenseFlagKind[] = [];
    if (item.receipt && this.receipts.some((r) => r.tenantId === tenantId && r.sha256 === item.receipt!.sha256 && others.some((o) => o.id === r.itemId))) out.push('same-receipt');
    if (item.payee && others.some((o) => o.payee === item.payee && o.date === item.date && o.amount === item.amount)) out.push('duplicate');
    if (routeKey && others.some((o) => o.routeKey === routeKey && o.date === item.date && o.person.kind === item.person.kind && o.person.id === item.person.id && o.route?.from === item.route?.from)) out.push('same-route');
    return out;
  }
  async lastFare(tenantId: string, routeKey: string) {
    const hit = [...this.items.values()].filter((i) => i.tenantId === tenantId && i.routeKey === routeKey && ['confirmed', 'paid'].includes(i.status) && i.route?.oneWay != null && i.amount! > 0 && i.amountSource !== 'provider')
      .sort((a, b) => b.date!.localeCompare(a.date!))[0];
    return hit ? { oneWay: hit.route!.oneWay!, date: hit.date! } : null;
  }
  async lastDistance(tenantId: string, routeKey: string) {
    const hit = [...this.items.values()].filter((i) => i.tenantId === tenantId && i.routeKey === routeKey && ['confirmed', 'paid'].includes(i.status) && i.route?.distanceKm != null && i.amount! > 0)
      .sort((a, b) => b.date!.localeCompare(a.date!))[0];
    return hit ? { distanceKm: hit.route!.distanceKm!, date: hit.date! } : null;
  }
  async addReceipt(tenantId: string, itemId: string, r: ExpenseReceipt, by: string) {
    for (const x of this.receipts) if (x.tenantId === tenantId && x.itemId === itemId && !x.replacedAt) x.replacedAt = r.uploadedAt;
    this.receipts.push({ ...r, tenantId, itemId, uploadedBy: by, recordedAt: r.uploadedAt, matchedBy: null, replacedAt: null });
  }
  async getReceipt(tenantId: string, id: string) { return this.receipts.find((r) => r.tenantId === tenantId && r.id === id) ?? null; }
  async receiptIds(tenantId: string, itemId: string) { return this.receipts.filter((r) => r.tenantId === tenantId && r.itemId === itemId).map((r) => r.id); }
  async receiptRecords(tenantId: string, itemIds: string[]) { return this.receipts.filter((r) => r.tenantId === tenantId && itemIds.includes(r.itemId)); }
  async setPaper(tenantId: string, receiptId: string, p: ReceiptPaper) {
    const r = this.receipts.find((x) => x.tenantId === tenantId && x.id === receiptId && !x.replacedAt);
    if (r) Object.assign(r, { paper: p.paper, paperReason: p.reason, ...(p.matched ? { matchedAt: p.matched.at, matchedBy: p.matched.by } : {}) });
  }
  async addEvents(tenantId: string, events: ExpenseEvent[]) { this.events.push(...events.map((e) => ({ ...e, tenantId }))); }
  async listEvents(tenantId: string, itemId: string) { return this.events.filter((e) => e.tenantId === tenantId && e.itemId === itemId); }
  async listEventsOf(tenantId: string, itemIds: string[]) { return this.events.filter((e) => e.tenantId === tenantId && itemIds.includes(e.itemId)); }
  async createPhone(tenantId: string, p: ExpensePhone) { this.phones.push({ ...p, tenantId }); }
  async registerPhone(tenantId: string, inviteHash: string, keyHash: string, at: string) {
    const p = this.phones.find((x) => x.tenantId === tenantId && x.inviteHash === inviteHash && !x.revokedAt && !x.keyHash && x.inviteExpires! > at);
    if (!p) return null;
    Object.assign(p, { keyHash, registeredAt: at, lastUsedAt: at, inviteHash: null });
    for (const o of this.phones) if (o !== p && o.tenantId === tenantId && o.employeeId === p.employeeId && !o.revokedAt) o.revokedAt = at;
    return p;
  }
  async phoneByKey(tenantId: string, keyHash: string) { return this.phones.find((p) => p.tenantId === tenantId && p.keyHash === keyHash && !p.revokedAt) ?? null; }
  async touchPhone(tenantId: string, id: string, at: string) { const p = this.phones.find((x) => x.tenantId === tenantId && x.id === id); if (p) p.lastUsedAt = at; }
  async revokePhones(tenantId: string, employeeId: string, at: string) {
    const hit = this.phones.filter((p) => p.tenantId === tenantId && p.employeeId === employeeId && !p.revokedAt);
    for (const p of hit) p.revokedAt = at;
    return hit.length;
  }
  async listPhones(tenantId: string) { return this.phones.filter((p) => p.tenantId === tenantId && !p.revokedAt).sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)); }
  async getPasses(tenantId: string, p: { kind: string; id: string }) { return this.passes.get(`${tenantId}|${p.kind}:${p.id}`) ?? []; }
  async savePasses(tenantId: string, p: { kind: string; id: string }, passes: ExpensePass[]) { this.passes.set(`${tenantId}|${p.kind}:${p.id}`, passes); }
  async prunePasses(tenantId: string, keep: string[]) {
    const gone = [...this.passes.keys()].filter((k) => k.startsWith(`${tenantId}|`) && !keep.includes(k.slice(tenantId.length + 1)));
    for (const k of gone) this.passes.delete(k);
    return gone.length;
  }
  async getRules(tenantId: string) { return this.rules.get(tenantId) ?? { rules: [], hash: null, readAt: null, error: '' }; }
  async saveRules(tenantId: string, s: ExpenseRulesState) { this.rules.set(tenantId, s); }
  async claimReminder(tenantId: string, closing: string) {
    if (this.reminded.get(tenantId) === closing) return false;
    this.reminded.set(tenantId, closing);
    return true;
  }
  async expired(tenantId: string, before: { draft: string; done: string; keepPhotos?: boolean }) {
    return [...this.items.values()].filter((i) => i.tenantId === tenantId && (i.updatedAt < before.done
      || (i.status === 'draft' && !i.submittedAt && i.updatedAt < before.draft && !(before.keepPhotos && this.receipts.some((r) => r.itemId === i.id))))).map((i) => i.id);
  }
  async purge(tenantId: string, ids: string[]) { return ids.filter((id) => this.raw(tenantId, id) && this.items.delete(id)).length; }

  async purgePhones(tenantId: string, before: string) {
    const gone = this.phones.filter((p) => p.tenantId === tenantId && (p.revokedAt ? p.revokedAt < before : p.keyHash ? (p.lastUsedAt ?? p.registeredAt ?? '') < before : !!p.inviteExpires && p.inviteExpires < before));
    for (const p of gone) this.phones.splice(this.phones.indexOf(p), 1);
    return gone.length;
  }
}
