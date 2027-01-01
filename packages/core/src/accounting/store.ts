/**
 * @file 会計の置き場（仕様書 第58.14節）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * 借方と貸方が合うこと・締めた月を変えられないことは、データベースの引き金でも止める（移行 249）。仕訳は消さず、取り消しの印を付ける。
 * 見せる範囲は、この置き場ではなく処理（`service.ts`）で絞る。
 */

import type { TaxPage, TaxPageStore } from './tax-pages.js';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { BkRental, BkRentalMark, BkRentalRule, BkBudget, BkMove, BkUnit, BkUnitMark, BkUnitRule, BkLoan, BkOpeningPart, BkPartyName, BkRepeat, BkSampleMark, BkDeadlineSaved, BkAccount, BkAdvice, BkAsset, BkBankAccount, BkClosingAnswers, BkCorpAnswers, BkCtAnswers, BkIncomeAnswers, BkIncomeFiled, BkSoleAnswers, BkFiler, BkBankRow, BkCsvLayout, BkEntry, BkLine, BkNote, BkOwnerOutlookSaved, BkOutlookSaved, BkPeriod, BkRule, BkShare, BkSource, BkTax, BkTaxRecord, BkTaxWork, BkVoucher } from '@m2office/shared';
import { insertSampleBooks, type SampleBefore } from './sample-store.js';
import { createPool } from '../repository/pool.js';
import { incomeKeptUntil } from './returns/income-keep.js';
import { isBalanced, totalsOf, type MonthTotal } from './calc.js';
import type { Draft, OpenItem } from './posting.js';

/** 締めた月を変えようとした、などのデータベースの断り。 */
export class AccountingRefused extends Error {}

/** 期限の 1 つに残したもの。 */
export interface StoredDeadline { key: string; data: Partial<BkDeadlineSaved>; notified: string[] }

/** 操作の記録。 */
export interface BkEvent {
  entryId: string;
  action: string;
  actorId: string;
  detail: Record<string, unknown>;
  at: string;
}

/** 仕訳の探し方。 */
export interface EntryQuery {
  from?: string;
  to?: string;
  accountId?: string;
  source?: BkSource;
  /** 確認待ち（AI が決めた・分からない・額が大きい）で、まだ見ていないものだけ */
  toReview?: { large: number };
  q?: string;
  withVoided?: boolean;
  ids?: string[];
  limit?: number;
  offset?: number;
  /** 古い順（既定は新しい順） */
  asc?: boolean;
}

/** 会社ごとの様子。 */
export interface BkState {
  syncedAt: string | null;
  syncError: string;
  archivedAt: string | null;
  reminded: string;
  /** 見本の帳簿の印（第58.29節）。本物の帳簿では `null` */
  sample: BkSampleMark | null;
}

/** 入れた明細のファイル。 */
export interface BkBankFile {
  id: string;
  bankAccountId: string;
  name: string;
  sha256: string;
  firstOn: string;
  lastOn: string;
  rowCount: number;
  importedBy: string;
  importedAt: string;
}

/** 帳簿の置き場。 */
export interface AccountingStore extends TaxPageStore {
  listAccounts(tenantId: string): Promise<BkAccount[]>;
  saveAccounts(tenantId: string, accounts: BkAccount[]): Promise<void>;
  /** 仕訳（取り消したものも）・口座・覚え・固定資産のどれかで使われている科目。 */
  usedAccounts(tenantId: string): Promise<Set<string>>;
  /** 科目を消す（使われていれば消さずに例外）。読み込みを元に戻すときだけ使う。 */
  removeAccounts(tenantId: string, ids: string[]): Promise<void>;

  /** 仕訳を入れる（行の合計が合わなければ例外）。同じもとの記録の仕訳があれば、入れずに `null`。 */
  addEntry(tenantId: string, d: Draft, by: string, bankRowIds?: string[]): Promise<BkEntry | null>;
  getEntry(tenantId: string, id: string): Promise<BkEntry | null>;
  listEntries(tenantId: string, q: EntryQuery): Promise<BkEntry[]>;
  countEntries(tenantId: string, q: EntryQuery): Promise<number>;
  /** 中身を書き換える（締めた月なら {@link AccountingRefused}）。 */
  updateEntry(tenantId: string, e: BkEntry): Promise<void>;
  voidEntry(tenantId: string, id: string, at: string): Promise<void>;
  markReviewed(tenantId: string, ids: string[], by: string, at: string): Promise<void>;
  setVoucher(tenantId: string, entryId: string, voucherId: string): Promise<void>;
  monthTotals(tenantId: string, to?: string): Promise<MonthTotal[]>;
  openItems(tenantId: string): Promise<OpenItem[]>;

  listBankAccounts(tenantId: string): Promise<BkBankAccount[]>;
  saveBankAccount(tenantId: string, b: BkBankAccount): Promise<void>;
  setLayout(tenantId: string, id: string, layout: BkCsvLayout): Promise<void>;
  /** 明細を入れる。もうある行は入れない。新しく入った行を返す。 */
  addBankRows(tenantId: string, file: BkBankFile, rows: (Omit<BkBankRow, 'entryId'> & { key: string })[]): Promise<BkBankRow[]>;
  listBankFiles(tenantId: string): Promise<BkBankFile[]>;
  /** 明細の行（古い順）。 */
  listBankRows(tenantId: string, q: { bankAccountId?: string; from?: string; to?: string; withoutEntry?: boolean; entryIds?: string[] }): Promise<BkBankRow[]>;
  /** 明細の行を、別の仕訳につなぐ（取り消した仕訳から外すときは `null`）。 */
  linkRows(tenantId: string, rowIds: string[], entryId: string | null): Promise<void>;

  addVoucher(tenantId: string, v: BkVoucher): Promise<void>;
  getVoucher(tenantId: string, id: string): Promise<BkVoucher | null>;
  voucherBySha(tenantId: string, sha256: string): Promise<BkVoucher | null>;
  /** 証憑を引く。`null` ならすべて。 */
  listVouchers(tenantId: string, ids: string[] | null): Promise<BkVoucher[]>;
  /** まだどの仕訳にも付いていない証憑（読めなかったものなど）。 */
  looseVouchers(tenantId: string): Promise<BkVoucher[]>;
  updateVoucher(tenantId: string, v: BkVoucher): Promise<void>;

  listRules(tenantId: string): Promise<BkRule[]>;
  saveRule(tenantId: string, r: Omit<BkRule, 'id' | 'updatedAt'>, by: string): Promise<void>;
  deleteRule(tenantId: string, id: string): Promise<boolean>;

  listPeriods(tenantId: string): Promise<BkPeriod[]>;
  /** 点検のときから変わっていなければ締める。変わっていたら false。 */
  closeMonth(tenantId: string, p: BkPeriod, fingerprint: string): Promise<boolean>;
  reopenMonth(tenantId: string, month: string): Promise<boolean>;
  lockMonths(tenantId: string, months: string[], by: string, at: string): Promise<void>;
  /** その月の仕訳の印（件数・額・最後に変えた日時）。 */
  fingerprint(tenantId: string, month: string): Promise<string>;

  addEvents(tenantId: string, events: BkEvent[]): Promise<void>;
  listEvents(tenantId: string, entryId?: string): Promise<BkEvent[]>;
  /** その操作のうち、最後の記録。 */
  latestEvent(tenantId: string, actions: string[]): Promise<BkEvent | null>;

  getAdvice(tenantId: string, month: string): Promise<BkAdvice | null>;
  saveAdvice(tenantId: string, a: BkAdvice): Promise<void>;
  listNotes(tenantId: string): Promise<BkNote[]>;
  addNote(tenantId: string, n: BkNote): Promise<void>;
  deleteNote(tenantId: string, id: string): Promise<boolean>;

  getState(tenantId: string): Promise<BkState>;
  setState(tenantId: string, patch: Partial<BkState>): Promise<void>;
  /** その知らせを、まだなら自分が送ると決める（何度呼んでも、true は 1 回だけ）。 */
  claimReminder(tenantId: string, key: string): Promise<boolean>;

  /** 家事按分（第61.7節）。科目・相手・年の順。 */
  listShares(tenantId: string): Promise<BkShare[]>;
  /** 同じ科目・相手・年の按分があれば、置き換える。 */
  saveShare(tenantId: string, s: BkShare): Promise<void>;
  deleteShare(tenantId: string, id: string): Promise<boolean>;

  /** 固定資産の台帳（買った日の順）。 */
  listAssets(tenantId: string): Promise<BkAsset[]>;
  saveAsset(tenantId: string, a: BkAsset, by: string): Promise<void>;
  deleteAsset(tenantId: string, id: string): Promise<boolean>;
  /** 年度（終わりの月）の、決算の答え。まだ無ければ `null`。 */
  getClosing(tenantId: string, yearTo: string): Promise<Partial<BkClosingAnswers> | null>;
  saveClosing(tenantId: string, yearTo: string, answers: BkClosingAnswers, by: string): Promise<void>;

  /** 申告書に書く会社の情報。まだ無ければ `null`。 */
  getFiler(tenantId: string): Promise<Partial<BkFiler> | null>;
  saveFiler(tenantId: string, filer: BkFiler, by: string): Promise<void>;
  /** 年度（終わりの月）の、申告の答え。まだ無ければ `null`。 */
  getReturn<K extends ReturnKind>(tenantId: string, yearTo: string, kind: K): Promise<Partial<ReturnAnswers[K]> | null>;
  saveReturn<K extends ReturnKind>(tenantId: string, yearTo: string, kind: K, answers: Partial<ReturnAnswers[K]>, by: string): Promise<void>;
  /** 申告の期限の知らせを、まだなら自分が送ると決める（段ごとに、true は 1 回だけ）。 */
  claimReturn(tenantId: string, yearTo: string, kind: ReturnKind, stage: number): Promise<boolean>;
  /** 個人事業の事業主と、本人が区画を見せると決めた人（第61.13節）。まだ決まっていなければ `null`。 */
  getOwner(tenantId: string): Promise<BkOwner | null>;
  /**
   * 事業主を決める。
   *
   * @param expected いまの事業主（まだ無ければ `null`）。違っていれば何も変えずに `false`（2 人が同時に決めても、1 人だけになる）
   */
  setOwner(tenantId: string, o: BkOwner, expected: string | null, by: string): Promise<boolean>;
  /**
   * 確定申告の答え（第61.13節の区画）。
   *
   * @param viewer 見る人。事業主か、許された人でなければ、データベースが 1 行も返さない
   */
  getIncome(tenantId: string, viewer: string, ownerId: string, year: number): Promise<StoredIncome | null>;
  /** 確定申告の答えを残す。事業主か許された人でなければ、データベースが断る。 */
  saveIncome(tenantId: string, viewer: string, ownerId: string, year: number, d: StoredIncome): Promise<void>;
  /** 答えが残っている年と、出した日 */
  incomeYears(tenantId: string, viewer: string, ownerId: string): Promise<{ year: number; filedOn: string | null }[]>;
  /** 残す期間を過ぎた答えと期限の記録を、すべての事業主について消す（消した年を返す。第61.13節、ADR-0208） */
  purgeIncome(tenantId: string): Promise<number[]>;
  /**
   * 事業主の期限に残したことと、知らせた段（第61.12節。確定申告の答えと同じ区画）。
   *
   * @param viewer 読む人。事業主か許された人でなければ、データベースが 1 行も返さず、書くのも断る。見回りは事業主として読む
   */
  listIncomeDeadlines(tenantId: string, viewer: string, ownerId: string): Promise<StoredDeadline[]>;
  saveIncomeDeadline(tenantId: string, viewer: string, ownerId: string, key: string, data: BkDeadlineSaved): Promise<void>;
  /** その段を知らせたことにする。同じ段か、後の段をもう知らせていれば `false` */
  claimIncomeDeadline(tenantId: string, ownerId: string, key: string, stage: string): Promise<boolean>;
  /** 事業主の見込みへの答え（第61.22.6節。確定申告の答えと同じ区画）。まだ無ければ `null` */
  getOwnerOutlook(tenantId: string, viewer: string, ownerId: string, year: number): Promise<Partial<BkOwnerOutlookSaved> | null>;
  saveOwnerOutlook(tenantId: string, viewer: string, ownerId: string, year: number, answers: BkOwnerOutlookSaved): Promise<void>;
  /** 年度の見込みの、会社の答えと、知らせたもの（第58.21節） */
  getOutlook(tenantId: string, yearTo: string): Promise<{ answers: Partial<BkOutlookSaved>; notified: string[] } | null>;
  saveOutlook(tenantId: string, yearTo: string, answers: BkOutlookSaved, by: string): Promise<void>;
  /** 見込みの知らせを、同じ年度と種類に 1 度だけにする */
  claimOutlook(tenantId: string, yearTo: string, key: string): Promise<boolean>;
  /** 借入の契約と返済の予定表（第58.31.8節）。借りた日の順 */
  listLoans(tenantId: string): Promise<BkLoan[]>;
  addLoan(tenantId: string, l: BkLoan): Promise<void>;
  deleteLoan(tenantId: string, id: string): Promise<boolean>;
  /** お金の予定に残したこと（第58.31.12節）。鍵は移行 314 の説明のとおり */
  listCash(tenantId: string): Promise<Map<string, unknown>>;
  saveCash(tenantId: string, key: string, data: unknown, by: string): Promise<void>;
  deleteCash(tenantId: string, key: string): Promise<void>;
  /**
   * 前の中身が `before` のままのときだけ書き換える（同じ知らせを 2 度出さないため）。
   *
   * @param before まだ無ければ `null`
   * @returns 書き換えたか
   */
  swapCash(tenantId: string, key: string, before: unknown, after: unknown): Promise<boolean>;
  /** 毎月の仕訳（第58.31.8節）。やめたものも返す。作った順 */
  listRepeats(tenantId: string): Promise<BkRepeat[]>;
  addRepeat(tenantId: string, r: BkRepeat): Promise<void>;
  /** やめる。もうやめてあれば `false` */
  stopRepeat(tenantId: string, id: string, at: string): Promise<boolean>;
  /** 人が直した、相手の名前のまとめ（第58.31.7節） */
  listPartyNames(tenantId: string): Promise<BkPartyName[]>;
  savePartyName(tenantId: string, n: BkPartyName, by: string): Promise<void>;
  deletePartyName(tenantId: string, key: string): Promise<boolean>;
  /** 始めの残高の、相手ごとの内訳。保存は丸ごと入れ替える */
  listOpeningParts(tenantId: string): Promise<BkOpeningPart[]>;
  saveOpeningParts(tenantId: string, parts: BkOpeningPart[]): Promise<void>;
  /** 部門（第58.31.6節）。やめたものも返す。並び順 */
  listUnits(tenantId: string): Promise<BkUnit[]>;
  /** 足すか直す。同じ名前の部門がほかにあれば `false` */
  saveUnit(tenantId: string, u: BkUnit): Promise<boolean>;
  deleteUnit(tenantId: string, id: string): Promise<boolean>;
  /** 仕訳に付けた部門。`from`・`to` は仕訳の日付 */
  listUnitMarks(tenantId: string, q?: { from?: string; to?: string; entryId?: string }): Promise<BkUnitMark[]>;
  /** 部門を付ける。**自動で決めたもの（`by` が `user` でないもの）は、人が決めたものを上書きしない** */
  saveUnitMarks(tenantId: string, marks: Omit<BkUnitMark, 'updatedAt'>[]): Promise<void>;
  /** 自動で付けたものを外す（人が決めたものは残す）。`by` を渡せば、その決め方のものだけ */
  deleteUnitMarks(tenantId: string, q: { entryIds: string[] } | { by: BkUnitMark['by'] }): Promise<void>;
  listUnitRules(tenantId: string): Promise<BkUnitRule[]>;
  saveUnitRule(tenantId: string, r: BkUnitRule, by: string): Promise<void>;
  deleteUnitRule(tenantId: string, key: string): Promise<boolean>;
  /** 貸している物件（第61.22.5節）。やめたものも返す。並び順 */
  listRentals(tenantId: string): Promise<BkRental[]>;
  saveRental(tenantId: string, r: BkRental, by: string): Promise<void>;
  deleteRental(tenantId: string, id: string): Promise<boolean>;
  /** 仕訳に付けた不動産の印。`from`・`to` は仕訳の日付 */
  listRentalMarks(tenantId: string, q?: { from?: string; to?: string; entryId?: string }): Promise<BkRentalMark[]>;
  /** 印を付ける。**自動で決めたもの（`by` が `user` でないもの）は、人が決めたものを上書きしない** */
  saveRentalMarks(tenantId: string, marks: Omit<BkRentalMark, 'updatedAt'>[]): Promise<void>;
  /** 自動で付けた印を外す（人が決めたものは残す）。`undecided` は、分からなかったものだけ */
  deleteRentalMarks(tenantId: string, q: { entryIds: string[] } | { undecided: true }): Promise<void>;
  listRentalRules(tenantId: string): Promise<BkRentalRule[]>;
  saveRentalRule(tenantId: string, r: BkRentalRule, by: string): Promise<void>;
  deleteRentalRule(tenantId: string, key: string): Promise<boolean>;
  /** 予算（第58.31.5節）。年度・版の順 */
  listBudgets(tenantId: string, yearTo?: string): Promise<BkBudget[]>;
  /** 下書きを足す。その年度の下書きがもうあれば `false` */
  addBudget(tenantId: string, b: BkBudget): Promise<boolean>;
  /** 下書きを書き換える。読んだ後にほかの人が直していれば（`rev` が違えば）`false` */
  updateBudget(tenantId: string, b: BkBudget): Promise<boolean>;
  /** 下書きを、次の番号の予算として決める。`rev` が違えば `null` */
  decideBudget(tenantId: string, b: Pick<BkBudget, 'id' | 'yearTo' | 'rev'>, by: string, at: string): Promise<number | null>;
  /** 下書きを削除する。決めた予算は消せない */
  deleteBudget(tenantId: string, id: string): Promise<boolean>;
  /** 選んだ打ち手（第58.31.10節）。選んだ順 */
  listMoves(tenantId: string): Promise<BkMove[]>;
  addMove(tenantId: string, m: BkMove): Promise<void>;
  deleteMove(tenantId: string, id: string): Promise<boolean>;
  /** 期限に残したこと（第58.23.7節）と、知らせた段。日は残さない */
  listDeadlines(tenantId: string): Promise<StoredDeadline[]>;
  saveDeadline(tenantId: string, key: string, data: BkDeadlineSaved, by: string): Promise<void>;
  /** その段を知らせたことにする。同じ段か、後の段をもう知らせていれば `false` */
  claimDeadline(tenantId: string, key: string, stage: string): Promise<boolean>;
  /** 税の質問と答え（第58.22.7節）。新しい順 */
  listTax(tenantId: string, limit: number): Promise<StoredTax[]>;
  getTax(tenantId: string, id: string): Promise<StoredTax | null>;
  /** 残す。答え終わったものは変えない（`false`） */
  saveTax(tenantId: string, r: StoredTax): Promise<boolean>;
}

/** 残した質問と、続きを答えるために要る、読み取った値。 */
export type StoredTax = BkTaxRecord & { work: BkTaxWork };

/** 個人事業の事業主と、確定申告の区画を見せる人。 */
export interface BkOwner { userId: string; allowed: string[] }
/** 1 年分の確定申告の答えと、出した日。 */
export interface StoredIncome { answers: Partial<BkIncomeAnswers>; filed: BkIncomeFiled | null }

/** 申告書の種類と、その答え。 */
export interface ReturnAnswers { consumption: BkCtAnswers; corporate: BkCorpAnswers; sole: BkSoleAnswers }
export type ReturnKind = keyof ReturnAnswers;

const iso = (d: Date | string | null): string | null => (d === null || d === undefined ? null : new Date(d).toISOString());

interface EntryRow {
  id: string; no: number; entry_on: string; party: string; memo: string; source: BkSource; source_id: string; decided: BkEntry['decided']; reason: string; adjusting: boolean; voucher_id: string | null;
  reviewed_at: Date | null; voided_at: Date | null; created_by: string; created_at: Date; updated_at: Date;
  lines: { side: BkLine['side']; account: string; amount: number; kind: BkTax['kind']; rate: number; deduct: number; verified: boolean; tax: number; ref: string }[] | null;
}

const toEntry = (r: EntryRow): BkEntry => ({
  id: r.id, no: r.no, date: r.entry_on, party: r.party, memo: r.memo, source: r.source, sourceId: r.source_id, decided: r.decided, reason: r.reason, adjusting: r.adjusting, voucherId: r.voucher_id,
  reviewedAt: iso(r.reviewed_at), voidedAt: iso(r.voided_at), createdBy: r.created_by, createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!,
  lines: (r.lines ?? []).map((l) => ({ side: l.side, accountId: l.account, amount: Number(l.amount), tax: { kind: l.kind, rate: Number(l.rate), deduct: l.deduct, verified: l.verified }, taxAmount: Number(l.tax), ref: l.ref })),
});

const ENTRY_SELECT = `select e.id, e.no, to_char(e.entry_on, 'YYYY-MM-DD') as entry_on, e.party, e.memo, e.source, e.source_id, e.decided, e.reason, e.adjusting, e.voucher_id, e.reviewed_at, e.voided_at,
    e.created_by, e.created_at, e.updated_at,
    (select jsonb_agg(jsonb_build_object('side', l.side, 'account', l.account_id, 'amount', l.amount, 'kind', l.tax_kind, 'rate', l.tax_rate, 'deduct', l.tax_deduct, 'verified', l.tax_verified,
       'tax', l.tax_amount, 'ref', l.ref) order by l.seq) from bk_lines l where l.tenant_id = e.tenant_id and l.entry_id = e.id) as lines
  from bk_entries e`;

/** 確認待ち（第58.7節）: AI が決めた・分からない・手と始めの残高のほかで額の大きいもの。 */
export const needsReview = (e: Pick<BkEntry, 'decided' | 'source' | 'reviewedAt' | 'lines'>, large: number): boolean =>
  !e.reviewedAt && (e.decided === 'ai' || e.decided === 'near' || e.decided === 'unknown' || ((e.source === 'bank' || e.source === 'voucher') && e.decided !== 'user' && e.lines.some((l) => l.amount >= large)));

function where(q: EntryQuery, p: unknown[]): string {
  const c = ['e.tenant_id = $1'];
  const add = (sql: (n: string) => string, v: unknown) => { p.push(v); c.push(sql(`$${p.length}`)); };
  if (!q.withVoided) c.push('e.voided_at is null');
  if (q.from) add((n) => `e.entry_on >= ${n}`, q.from);
  if (q.to) add((n) => `e.entry_on <= ${n}`, q.to);
  if (q.source) add((n) => `e.source = ${n}`, q.source);
  if (q.ids) add((n) => `e.id = any(${n})`, q.ids);
  if (q.accountId) add((n) => `exists (select 1 from bk_lines l where l.tenant_id = e.tenant_id and l.entry_id = e.id and l.account_id = ${n})`, q.accountId);
  if (q.toReview) add((n) => `e.reviewed_at is null and (e.decided in ('ai', 'near', 'unknown') or (e.source in ('bank', 'voucher') and e.decided <> 'user'
    and exists (select 1 from bk_lines l where l.tenant_id = e.tenant_id and l.entry_id = e.id and l.amount >= ${n})))`, q.toReview.large);
  if (q.q) {
    const no = /^b?(\d{1,9})$/i.exec(q.q.trim());
    p.push(`%${q.q.trim().replace(/[\\%_]/g, '\\$&')}%`);
    const like = `$${p.length}`;
    let sql = `e.party ilike ${like} or e.memo ilike ${like}`;
    if (no) { p.push(Number(no[1])); sql += ` or e.no = $${p.length} or exists (select 1 from bk_lines l where l.tenant_id = e.tenant_id and l.entry_id = e.id and l.amount = $${p.length})`; }
    c.push(`(${sql})`);
  }
  return c.join(' and ');
}

type Q = <R extends pg.QueryResultRow>(text: string, params?: unknown[]) => Promise<R[]>;

interface VoucherRow {
  id: string; kind: BkVoucher['kind']; bytes: number; sha256: string; name: string; issued_on: string | null; due_on: string | null; party: string; amount: number | null; tax_lines: BkVoucher['taxLines']; invoice_number: string; note: string;
  uploaded_by: string; uploaded_at: Date;
}
const VOUCHER_SELECT = `select id, kind, bytes, sha256, name, to_char(issued_on, 'YYYY-MM-DD') as issued_on, to_char(due_on, 'YYYY-MM-DD') as due_on, party, amount::float8 as amount, tax_lines, invoice_number, note, uploaded_by, uploaded_at from bk_vouchers`;
const toVoucher = (r: VoucherRow): BkVoucher => ({
  id: r.id, kind: r.kind, bytes: r.bytes, sha256: r.sha256, name: r.name, date: r.issued_on, dueOn: r.due_on, party: r.party, amount: r.amount, taxLines: r.tax_lines ?? [], invoiceNumber: r.invoice_number, note: r.note,
  uploadedBy: r.uploaded_by, uploadedAt: iso(r.uploaded_at)!,
});

interface BankRowRow { id: string; bank_account_id: string; file_id: string; row_on: string; ord: number; description: string; amount: number; balance: number | null; entry_id: string | null }
const ROW_SELECT = `select id, bank_account_id, file_id, to_char(row_on, 'YYYY-MM-DD') as row_on, ord::float8 as ord, description, amount::float8 as amount, balance::float8 as balance, entry_id from bk_bank_rows`;
const toRow = (r: BankRowRow): BkBankRow => ({ id: r.id, bankAccountId: r.bank_account_id, fileId: r.file_id, date: r.row_on, ord: r.ord, description: r.description, amount: r.amount, balance: r.balance, entryId: r.entry_id });

/**
 * PostgreSQL の帳簿の置き場。
 *
 * @remarks テナント境界: 問い合わせのたびに会社を `app.tenant_id` に入れ、行単位の制限で絞る（不変則 I-2）
 */
export class PostgresAccountingStore implements AccountingStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 4, name: 'accounting' });
  }

  /** 接続を閉じる（テスト用）。 */
  async close(): Promise<void> { await this.pool.end(); }

  /**
   * 見本の帳簿を入れる（第58.29節）。
   *
   * @remarks アプリのロールでは、体験用の会社にしか入らない（それ以外は、データベースの引き金が断る）
   */
  async insertSample(tenantId: string, books: MemoryBooks, mark: BkSampleMark, before: SampleBefore): Promise<void> {
    const c = await this.pool.connect();
    try { await insertSampleBooks(c, tenantId, books, mark, before); } finally { c.release(); }
  }

  private async tx<T>(tenantId: string, fn: (q: Q) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const out = await fn(async <R extends pg.QueryResultRow>(text: string, params: unknown[] = []) => (await c.query<R>(text, params)).rows);
      await c.query('commit');
      return out;
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw refusal(err);
    } finally {
      c.release();
    }
  }

  private q<R extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<R[]> {
    return this.tx(tenantId, (q) => q<R>(text, params));
  }

  async listAccounts(tenantId: string): Promise<BkAccount[]> {
    return (await this.q<BkAccount & pg.QueryResultRow>(tenantId, 'select id, name, section, role, tax, variable, active, sort, kin from bk_accounts where tenant_id = $1 order by sort, id', [tenantId]))
      .map((a) => ({ id: a.id, name: a.name, section: a.section, role: a.role, tax: a.tax, variable: a.variable, active: a.active, sort: a.sort, ...(a.kin ? { kin: a.kin } : {}) }));
  }

  async saveAccounts(tenantId: string, accounts: BkAccount[]): Promise<void> {
    await this.tx(tenantId, async (q) => {
      for (const a of accounts) {
        await q(`insert into bk_accounts (tenant_id, id, name, section, role, tax, variable, active, sort, kin) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          on conflict (tenant_id, id) do update set name = $3, section = $4, tax = $6, variable = $7, active = $8, sort = $9, kin = $10`, [tenantId, a.id, a.name, a.section, a.role, a.tax, a.variable, a.active, a.sort, a.kin ?? null]);
      }
    });
  }

  async usedAccounts(tenantId: string): Promise<Set<string>> {
    return new Set((await this.q<{ id: string }>(tenantId, `select account_id as id from bk_lines where tenant_id = $1 union select account_id from bk_bank_accounts where tenant_id = $1
      union select account_id from bk_rules where tenant_id = $1 union select account_id from bk_assets where tenant_id = $1 union select account_id from bk_shares where tenant_id = $1`, [tenantId])).map((r) => r.id));
  }

  async removeAccounts(tenantId: string, ids: string[]): Promise<void> {
    if (ids.length > 0) await this.q(tenantId, 'delete from bk_accounts where tenant_id = $1 and id = any($2)', [tenantId, ids]);
  }

  private async putLines(q: Q, tenantId: string, entryId: string, lines: BkLine[]): Promise<void> {
    await q(`insert into bk_lines (tenant_id, entry_id, seq, side, account_id, amount, tax_kind, tax_rate, tax_deduct, tax_verified, tax_amount, ref)
      select $1, $2, (x.ord)::int, x.v->>'side', x.v->>'accountId', (x.v->>'amount')::bigint, x.v->'tax'->>'kind', (x.v->'tax'->>'rate')::numeric, (x.v->'tax'->>'deduct')::int,
        (x.v->'tax'->>'verified')::boolean, (x.v->>'taxAmount')::bigint, x.v->>'ref' from jsonb_array_elements($3::jsonb) with ordinality as x(v, ord)`, [tenantId, entryId, JSON.stringify(lines)]);
  }

  async addEntry(tenantId: string, d: Draft, by: string, bankRowIds: string[] = []): Promise<BkEntry | null> {
    if (!isBalanced(d.lines)) throw new AccountingRefused('借方と貸方の合計が合いません');
    const id = randomUUID();
    const done = await this.tx(tenantId, async (q) => {
      // 通し番号の行を先に取り、同じ会社の書き込みを 1 つずつにする（同じもとの記録を、2 か所から同時に入れないため）
      const [n] = await q<{ last_no: number }>(`insert into bk_state (tenant_id, last_no) values ($1, 1) on conflict (tenant_id) do update set last_no = bk_state.last_no + 1 returning last_no`, [tenantId]);
      if (d.sourceId && (await q(`select 1 from bk_entries where tenant_id = $1 and source = $2 and source_id = $3 and voided_at is null`, [tenantId, d.source, d.sourceId])).length > 0) return false;
      if (bankRowIds.length > 0 && (await q(`select 1 from bk_bank_rows where tenant_id = $1 and id = any($2) and entry_id is not null`, [tenantId, bankRowIds])).length > 0) return false;
      await q(`insert into bk_entries (tenant_id, id, no, entry_on, party, memo, source, source_id, decided, reason, adjusting, voucher_id, created_by)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [tenantId, id, n!.last_no, d.date, d.party, d.memo, d.source, d.sourceId, d.decided, d.reason.slice(0, 200), d.adjusting ?? false, d.voucherId ?? null, by]);
      await this.putLines(q, tenantId, id, d.lines);
      if (bankRowIds.length > 0) await q(`update bk_bank_rows set entry_id = $3 where tenant_id = $1 and id = any($2)`, [tenantId, bankRowIds, id]);
      return true;
    });
    return done ? this.getEntry(tenantId, id) : null;
  }

  async getEntry(tenantId: string, id: string): Promise<BkEntry | null> {
    const rows = await this.q<EntryRow>(tenantId, `${ENTRY_SELECT} where e.tenant_id = $1 and e.id = $2`, [tenantId, id]);
    return rows[0] ? toEntry(rows[0]) : null;
  }

  async listEntries(tenantId: string, q: EntryQuery): Promise<BkEntry[]> {
    const p: unknown[] = [tenantId];
    const w = where(q, p);
    p.push(q.limit ?? 1_000_000, q.offset ?? 0);
    const dir = q.asc ? 'asc' : 'desc';
    return (await this.q<EntryRow>(tenantId, `${ENTRY_SELECT} where ${w} order by e.entry_on ${dir}, e.no ${dir} limit $${p.length - 1} offset $${p.length}`, p)).map(toEntry);
  }

  async countEntries(tenantId: string, q: EntryQuery): Promise<number> {
    const p: unknown[] = [tenantId];
    return Number((await this.q<{ n: string }>(tenantId, `select count(*) as n from bk_entries e where ${where(q, p)}`, p))[0]?.n ?? 0);
  }

  async updateEntry(tenantId: string, e: BkEntry): Promise<void> {
    if (!isBalanced(e.lines)) throw new AccountingRefused('借方と貸方の合計が合いません');
    await this.tx(tenantId, async (q) => {
      const rows = await q(`update bk_entries set entry_on = $3, party = $4, memo = $5, decided = $6, reason = $7, updated_at = now() where tenant_id = $1 and id = $2 and voided_at is null returning id`,
        [tenantId, e.id, e.date, e.party, e.memo, e.decided, e.reason.slice(0, 200)]);
      if (rows.length === 0) throw new AccountingRefused('仕訳が見つかりません');
      await q('delete from bk_lines where tenant_id = $1 and entry_id = $2', [tenantId, e.id]);
      await this.putLines(q, tenantId, e.id, e.lines);
    });
  }

  async voidEntry(tenantId: string, id: string, at: string): Promise<void> {
    await this.tx(tenantId, async (q) => {
      await q('update bk_entries set voided_at = $3, updated_at = $3 where tenant_id = $1 and id = $2 and voided_at is null', [tenantId, id, at]);
      await q('update bk_bank_rows set entry_id = null where tenant_id = $1 and entry_id = $2', [tenantId, id]);
    });
  }

  async markReviewed(tenantId: string, ids: string[], by: string, at: string): Promise<void> {
    await this.q(tenantId, 'update bk_entries set reviewed_at = $4, reviewed_by = $3 where tenant_id = $1 and id = any($2) and reviewed_at is null', [tenantId, ids, by, at]);
  }

  async setVoucher(tenantId: string, entryId: string, voucherId: string): Promise<void> {
    await this.q(tenantId, 'update bk_entries set voucher_id = $3 where tenant_id = $1 and id = $2', [tenantId, entryId, voucherId]);
  }

  async monthTotals(tenantId: string, to?: string): Promise<MonthTotal[]> {
    const rows = await this.q<{ month: string; adjusting: boolean; account_id: string; side: 'debit' | 'credit'; amount: number; paid: number; received: number; paid8: number; paid1: number; received8: number; received1: number }>(tenantId,
      `select to_char(e.entry_on, 'YYYY-MM') as month, e.adjusting, l.account_id, l.side, sum(l.amount)::float8 as amount,
         sum(case when l.tax_kind = 'purchase' then l.tax_amount * l.tax_deduct / 100 else 0 end)::float8 as paid, sum(case when l.tax_kind = 'sales' then l.tax_amount else 0 end)::float8 as received,
         ${[8, 1].map((r) => `sum(case when l.tax_kind = 'purchase' and l.tax_rate = ${r} then l.tax_amount * l.tax_deduct / 100 else 0 end)::float8 as paid${r}, sum(case when l.tax_kind = 'sales' and l.tax_rate = ${r} then l.tax_amount else 0 end)::float8 as received${r}`).join(', ')}
       from bk_lines l join bk_entries e on e.tenant_id = l.tenant_id and e.id = l.entry_id
       where l.tenant_id = $1 and e.voided_at is null and ($2::date is null or e.entry_on <= $2::date) group by 1, 2, 3, 4`, [tenantId, to ?? null]);
    return rows.map((r) => ({ month: r.month, adjusting: r.adjusting, accountId: r.account_id, side: r.side, amount: r.amount, taxPaid: r.paid, taxReceived: r.received, low: { paid8: r.paid8, paid1: r.paid1, received8: r.received8, received1: r.received1 } }));
  }

  async openItems(tenantId: string): Promise<OpenItem[]> {
    return this.q<OpenItem & pg.QueryResultRow>(tenantId,
      `select l.ref, l.account_id as "accountId", sum(case l.side when 'debit' then l.amount else -l.amount end)::float8 as amount,
         (array_agg(e.party order by e.entry_on, e.no))[1] as party, to_char(min(e.entry_on), 'YYYY-MM-DD') as date
       from bk_lines l join bk_entries e on e.tenant_id = l.tenant_id and e.id = l.entry_id
       where l.tenant_id = $1 and l.ref <> '' and e.voided_at is null group by l.ref, l.account_id having sum(case l.side when 'debit' then l.amount else -l.amount end) <> 0 order by 5, 1`, [tenantId]);
  }

  async listBankAccounts(tenantId: string): Promise<BkBankAccount[]> {
    return (await this.q<{ id: string; kind: 'bank' | 'card'; name: string; last4: string; account_id: string; layout: BkCsvLayout | null; created_at: Date }>(tenantId,
      'select * from bk_bank_accounts where tenant_id = $1 order by created_at, id', [tenantId]))
      .map((r) => ({ id: r.id, kind: r.kind, name: r.name, last4: r.last4, accountId: r.account_id, layout: r.layout, createdAt: iso(r.created_at)! }));
  }

  async saveBankAccount(tenantId: string, b: BkBankAccount): Promise<void> {
    await this.q(tenantId, `insert into bk_bank_accounts (tenant_id, id, kind, name, last4, account_id, layout, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8)
      on conflict (tenant_id, id) do update set name = $4, last4 = $5`, [tenantId, b.id, b.kind, b.name, b.last4, b.accountId, b.layout ? JSON.stringify(b.layout) : null, b.createdAt]);
  }

  async setLayout(tenantId: string, id: string, layout: BkCsvLayout): Promise<void> {
    await this.q(tenantId, 'update bk_bank_accounts set layout = $3 where tenant_id = $1 and id = $2', [tenantId, id, JSON.stringify(layout)]);
  }

  async addBankRows(tenantId: string, f: BkBankFile, rows: (Omit<BkBankRow, 'entryId'> & { key: string })[]): Promise<BkBankRow[]> {
    return this.tx(tenantId, async (q) => {
      await q(`insert into bk_bank_files (tenant_id, id, bank_account_id, name, sha256, first_on, last_on, row_count, imported_by, imported_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [tenantId, f.id, f.bankAccountId, f.name, f.sha256, f.firstOn, f.lastOn, f.rowCount, f.importedBy, f.importedAt]);
      const ids = (await q<{ id: string }>(`insert into bk_bank_rows (tenant_id, id, bank_account_id, file_id, row_on, ord, description, amount, balance, row_key)
        select $1, x.id, $2, $3, x.date::date, x.ord, x.description, x.amount, x.balance, x.key
        from jsonb_to_recordset($4::jsonb) as x(id text, date text, ord bigint, description text, amount bigint, balance bigint, key text)
        on conflict (tenant_id, bank_account_id, row_key) do nothing returning id`, [tenantId, f.bankAccountId, f.id, JSON.stringify(rows)])).map((r) => r.id);
      return (await q<BankRowRow>(`${ROW_SELECT} where tenant_id = $1 and id = any($2) order by row_on, ord`, [tenantId, ids])).map(toRow);
    });
  }

  async listBankFiles(tenantId: string): Promise<BkBankFile[]> {
    return (await this.q<{ id: string; bank_account_id: string; name: string; sha256: string; first_on: string; last_on: string; row_count: number; imported_by: string; imported_at: Date }>(tenantId,
      `select id, bank_account_id, name, sha256, to_char(first_on, 'YYYY-MM-DD') as first_on, to_char(last_on, 'YYYY-MM-DD') as last_on, row_count, imported_by, imported_at from bk_bank_files where tenant_id = $1 order by imported_at desc`, [tenantId]))
      .map((r) => ({ id: r.id, bankAccountId: r.bank_account_id, name: r.name, sha256: r.sha256, firstOn: r.first_on, lastOn: r.last_on, rowCount: r.row_count, importedBy: r.imported_by, importedAt: iso(r.imported_at)! }));
  }

  async listBankRows(tenantId: string, q: { bankAccountId?: string; from?: string; to?: string; withoutEntry?: boolean; entryIds?: string[] }): Promise<BkBankRow[]> {
    return (await this.q<BankRowRow>(tenantId, `${ROW_SELECT} where tenant_id = $1 and ($2::text is null or bank_account_id = $2) and ($3::date is null or row_on >= $3::date) and ($4::date is null or row_on <= $4::date)
      and (not $5::boolean or entry_id is null) and ($6::text[] is null or entry_id = any($6)) order by row_on, ord`,
    [tenantId, q.bankAccountId ?? null, q.from ?? null, q.to ?? null, q.withoutEntry ?? false, q.entryIds ?? null])).map(toRow);
  }

  async linkRows(tenantId: string, rowIds: string[], entryId: string | null): Promise<void> {
    await this.q(tenantId, 'update bk_bank_rows set entry_id = $3 where tenant_id = $1 and id = any($2)', [tenantId, rowIds, entryId]);
  }

  async addVoucher(tenantId: string, v: BkVoucher): Promise<void> {
    await this.q(tenantId, `insert into bk_vouchers (tenant_id, id, kind, bytes, sha256, name, issued_on, party, amount, tax_lines, invoice_number, note, uploaded_by, uploaded_at, due_on)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [tenantId, v.id, v.kind, v.bytes, v.sha256, v.name, v.date, v.party, v.amount, JSON.stringify(v.taxLines), v.invoiceNumber, v.note, v.uploadedBy, v.uploadedAt, v.dueOn]);
  }

  async getVoucher(tenantId: string, id: string): Promise<BkVoucher | null> {
    const r = await this.q<VoucherRow>(tenantId, `${VOUCHER_SELECT} where tenant_id = $1 and id = $2`, [tenantId, id]);
    return r[0] ? toVoucher(r[0]) : null;
  }

  async voucherBySha(tenantId: string, sha256: string): Promise<BkVoucher | null> {
    const r = await this.q<VoucherRow>(tenantId, `${VOUCHER_SELECT} where tenant_id = $1 and sha256 = $2 order by uploaded_at limit 1`, [tenantId, sha256]);
    return r[0] ? toVoucher(r[0]) : null;
  }

  async listVouchers(tenantId: string, ids: string[] | null): Promise<BkVoucher[]> {
    return (await this.q<VoucherRow>(tenantId, `${VOUCHER_SELECT} where tenant_id = $1 and ($2::text[] is null or id = any($2)) order by uploaded_at`, [tenantId, ids])).map(toVoucher);
  }

  async looseVouchers(tenantId: string): Promise<BkVoucher[]> {
    return (await this.q<VoucherRow>(tenantId, `${VOUCHER_SELECT} v where tenant_id = $1
      and not exists (select 1 from bk_entries e where e.tenant_id = v.tenant_id and e.voucher_id = v.id and e.voided_at is null) order by uploaded_at desc`, [tenantId])).map(toVoucher);
  }

  async updateVoucher(tenantId: string, v: BkVoucher): Promise<void> {
    await this.q(tenantId, 'update bk_vouchers set issued_on = $3, party = $4, amount = $5, tax_lines = $6, invoice_number = $7, note = $8, due_on = $9 where tenant_id = $1 and id = $2',
      [tenantId, v.id, v.date, v.party, v.amount, JSON.stringify(v.taxLines), v.invoiceNumber, v.note, v.dueOn]);
  }

  async listRules(tenantId: string): Promise<BkRule[]> {
    return (await this.q<{ id: string; key: string; direction: 'in' | 'out'; account_id: string; party: string; tax_default: BkRule['taxDefault']; qualified: boolean | null; updated_at: Date }>(tenantId,
      'select * from bk_rules where tenant_id = $1 order by updated_at desc, id', [tenantId]))
      .map((r) => ({ id: r.id, key: r.key, direction: r.direction, accountId: r.account_id, party: r.party, taxDefault: r.tax_default, qualified: r.qualified, updatedAt: iso(r.updated_at)! }));
  }

  async saveRule(tenantId: string, r: Omit<BkRule, 'id' | 'updatedAt'>, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_rules (tenant_id, id, key, direction, account_id, party, tax_default, qualified, updated_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      on conflict (tenant_id, key, direction) do update set account_id = $5, party = $6, tax_default = $7, qualified = coalesce($8, bk_rules.qualified), updated_by = $9, updated_at = now()`,
    [tenantId, randomUUID(), r.key, r.direction, r.accountId, r.party, r.taxDefault, r.qualified, by]);
  }

  async deleteRule(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_rules where tenant_id = $1 and id = $2 returning id', [tenantId, id])).length > 0;
  }

  async listPeriods(tenantId: string): Promise<BkPeriod[]> {
    return (await this.q<{ month: string; status: BkPeriod['status']; closed_by: string; closed_at: Date }>(tenantId, 'select * from bk_periods where tenant_id = $1 order by month', [tenantId]))
      .map((r) => ({ month: r.month, status: r.status, closedBy: r.closed_by, closedAt: iso(r.closed_at)! }));
  }

  private async print(q: Q, tenantId: string, month: string): Promise<string> {
    const [r] = await q<{ n: string; s: string; u: string | null }>(`select count(distinct e.id) as n, coalesce(sum(l.amount), 0) as s, max(e.updated_at)::text as u
      from bk_entries e left join bk_lines l on l.tenant_id = e.tenant_id and l.entry_id = e.id and e.voided_at is null where e.tenant_id = $1 and to_char(e.entry_on, 'YYYY-MM') = $2`, [tenantId, month]);
    return `${r!.n}|${r!.s}|${r!.u ?? ''}`;
  }

  fingerprint(tenantId: string, month: string): Promise<string> { return this.tx(tenantId, (q) => this.print(q, tenantId, month)); }

  async closeMonth(tenantId: string, p: BkPeriod, fingerprint: string): Promise<boolean> {
    return this.tx(tenantId, async (q) => {
      // 仕訳の書き込みの印（m2o_bk_guard）と入れ違いにならないよう、その月を 1 人だけのものにする
      await q(`select pg_advisory_xact_lock(hashtextextended($1 || ':bk:' || $2, 0))`, [tenantId, p.month]);
      if ((await this.print(q, tenantId, p.month)) !== fingerprint) return false;
      return (await q(`insert into bk_periods (tenant_id, month, status, closed_by, closed_at) values ($1, $2, 'closed', $3, $4) on conflict do nothing returning month`, [tenantId, p.month, p.closedBy, p.closedAt])).length > 0;
    });
  }

  async reopenMonth(tenantId: string, month: string): Promise<boolean> {
    return (await this.q(tenantId, `delete from bk_periods where tenant_id = $1 and month = $2 and status = 'closed' returning month`, [tenantId, month])).length > 0;
  }

  async lockMonths(tenantId: string, months: string[], by: string, at: string): Promise<void> {
    await this.q(tenantId, `update bk_periods set status = 'locked', closed_by = $3, closed_at = $4 where tenant_id = $1 and month = any($2)`, [tenantId, months, by, at]);
  }

  async addEvents(tenantId: string, events: BkEvent[]): Promise<void> {
    if (events.length === 0) return;
    await this.q(tenantId, `insert into bk_events (tenant_id, entry_id, action, actor_id, detail, at) select $1, x."entryId", x.action, x."actorId", x.detail, x.at
      from jsonb_to_recordset($2::jsonb) as x("entryId" text, action text, "actorId" text, detail jsonb, at timestamptz)`, [tenantId, JSON.stringify(events)]);
  }

  async listEvents(tenantId: string, entryId?: string): Promise<BkEvent[]> {
    return (await this.q<{ entry_id: string; action: string; actor_id: string; detail: Record<string, unknown>; at: Date }>(tenantId,
      'select entry_id, action, actor_id, detail, at from bk_events where tenant_id = $1 and ($2::text is null or entry_id = $2) order by id', [tenantId, entryId ?? null]))
      .map((r) => ({ entryId: r.entry_id, action: r.action, actorId: r.actor_id, detail: r.detail, at: iso(r.at)! }));
  }

  async latestEvent(tenantId: string, actions: string[]): Promise<BkEvent | null> {
    const [r] = await this.q<{ entry_id: string; action: string; actor_id: string; detail: Record<string, unknown>; at: Date }>(tenantId,
      'select entry_id, action, actor_id, detail, at from bk_events where tenant_id = $1 and action = any($2) order by id desc limit 1', [tenantId, actions]);
    return r ? { entryId: r.entry_id, action: r.action, actorId: r.actor_id, detail: r.detail, at: iso(r.at)! } : null;
  }

  async getAdvice(tenantId: string, month: string): Promise<BkAdvice | null> {
    return (await this.q<{ data: BkAdvice }>(tenantId, 'select data from bk_advice where tenant_id = $1 and month = $2', [tenantId, month]))[0]?.data ?? null;
  }

  async saveAdvice(tenantId: string, a: BkAdvice): Promise<void> {
    await this.q(tenantId, `insert into bk_advice (tenant_id, month, data, made_at) values ($1, $2, $3, $4) on conflict (tenant_id, month) do update set data = $3, made_at = $4`, [tenantId, a.month, JSON.stringify(a), a.madeAt]);
  }

  async listNotes(tenantId: string): Promise<BkNote[]> {
    return (await this.q<{ id: string; text: string; created_by: string; created_at: Date }>(tenantId, 'select id, text, created_by, created_at from bk_notes where tenant_id = $1 order by created_at desc', [tenantId]))
      .map((r) => ({ id: r.id, text: r.text, createdBy: r.created_by, createdAt: iso(r.created_at)! }));
  }

  async addNote(tenantId: string, n: BkNote): Promise<void> {
    await this.q(tenantId, 'insert into bk_notes (tenant_id, id, text, created_by, created_at) values ($1, $2, $3, $4, $5)', [tenantId, n.id, n.text, n.createdBy, n.createdAt]);
  }

  async deleteNote(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_notes where tenant_id = $1 and id = $2 returning id', [tenantId, id])).length > 0;
  }

  async getState(tenantId: string): Promise<BkState> {
    const [r] = await this.q<{ synced_at: Date | null; sync_error: string; archived_at: Date | null; reminded: string; sample: BkSampleMark | null }>(tenantId, 'select synced_at, sync_error, archived_at, reminded, sample from bk_state where tenant_id = $1', [tenantId]);
    return { syncedAt: iso(r?.synced_at ?? null), syncError: r?.sync_error ?? '', archivedAt: iso(r?.archived_at ?? null), reminded: r?.reminded ?? '',
      sample: r?.sample ? { version: r.sample.version, scene: r.sample.scene, date: r.sample.date, by: r.sample.by } : null };
  }

  async setState(tenantId: string, p: Partial<BkState>): Promise<void> {
    await this.q(tenantId, `insert into bk_state (tenant_id, synced_at, sync_error, archived_at) values ($1, $2, coalesce($3, ''), $4)
      on conflict (tenant_id) do update set synced_at = coalesce($2, bk_state.synced_at), sync_error = coalesce($3, bk_state.sync_error), archived_at = coalesce($4, bk_state.archived_at)`,
    [tenantId, p.syncedAt ?? null, p.syncError ?? null, p.archivedAt ?? null]);
  }

  async claimReminder(tenantId: string, key: string): Promise<boolean> {
    return (await this.q(tenantId, `insert into bk_state (tenant_id, reminded) values ($1, $2) on conflict (tenant_id) do update set reminded = $2 where bk_state.reminded < $2 returning tenant_id`, [tenantId, key])).length > 0;
  }

  async listShares(tenantId: string): Promise<BkShare[]> {
    return (await this.q<{ id: string; account_id: string; party: string; label: string; business_pct: number; basis: string; from_year: number; updated_by: string; updated_at: Date | string }>(tenantId,
      'select * from bk_shares where tenant_id = $1 order by account_id, party, from_year', [tenantId]))
      .map((r) => ({ id: r.id, accountId: r.account_id, party: r.party, label: r.label, businessPct: r.business_pct, basis: r.basis, fromYear: r.from_year, updatedBy: r.updated_by, updatedAt: iso(r.updated_at)! }));
  }

  async saveShare(tenantId: string, x: BkShare): Promise<void> {
    await this.tx(tenantId, async (q) => {
      await q('delete from bk_shares where tenant_id = $1 and account_id = $2 and party = $3 and from_year = $4 and id <> $5', [tenantId, x.accountId, x.party, x.fromYear, x.id]);
      await q(`insert into bk_shares (tenant_id, id, account_id, party, label, business_pct, basis, from_year, updated_by, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        on conflict (tenant_id, id) do update set account_id = $3, party = $4, label = $5, business_pct = $6, basis = $7, from_year = $8, updated_by = $9, updated_at = $10`,
      [tenantId, x.id, x.accountId, x.party, x.label, x.businessPct, x.basis, x.fromYear, x.updatedBy, x.updatedAt]);
    });
  }

  async deleteShare(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_shares where tenant_id = $1 and id = $2 returning id', [tenantId, id])).length > 0;
  }

  async listAssets(tenantId: string): Promise<BkAsset[]> {
    return (await this.q<AssetRow>(tenantId, `select *, to_char(acquired_on, 'YYYY-MM-DD') as acquired, to_char(service_on, 'YYYY-MM-DD') as service, cost::float8 as cost_yen, opening_book::float8 as opening_yen
      from bk_assets where tenant_id = $1 order by acquired_on, created_at, id`, [tenantId])).map(toAsset);
  }

  async saveAsset(tenantId: string, a: BkAsset, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_assets (tenant_id, id, name, kind, account_id, entry_id, booked_account_id, acquired_on, service_on, cost, method, legal_years, life_years, life_code, used_months, opening_month, opening_book, manual, disposal, note, created_by, created_at, updated_at, business_pct, incentive)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
      on conflict (tenant_id, id) do update set name = $3, kind = $4, account_id = $5, entry_id = $6, booked_account_id = $7, acquired_on = $8, service_on = $9, cost = $10, method = $11, legal_years = $12, life_years = $13,
        life_code = $14, used_months = $15, opening_month = $16, opening_book = $17, manual = $18, disposal = $19, note = $20, updated_at = $23, business_pct = $24, incentive = $25`,
    [tenantId, a.id, a.name, a.kind, a.accountId, a.entryId, a.bookedAccountId, a.acquiredOn, a.serviceOn, a.cost, a.method, a.legalYears, a.lifeYears, a.lifeCode, a.usedMonths, a.openingMonth, a.openingBook, JSON.stringify(a.manual),
      a.disposal ? JSON.stringify(a.disposal) : null, a.note, by, a.createdAt, a.updatedAt, a.businessPct ?? null, a.incentive ? JSON.stringify(a.incentive) : null]);
  }

  async deleteAsset(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_assets where tenant_id = $1 and id = $2 returning id', [tenantId, id])).length > 0;
  }

  async getClosing(tenantId: string, yearTo: string): Promise<Partial<BkClosingAnswers> | null> {
    return (await this.q<{ answers: Partial<BkClosingAnswers> }>(tenantId, 'select answers from bk_closings where tenant_id = $1 and year_to = $2', [tenantId, yearTo]))[0]?.answers ?? null;
  }

  async saveClosing(tenantId: string, yearTo: string, answers: BkClosingAnswers, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_closings (tenant_id, year_to, answers, updated_by) values ($1, $2, $3, $4)
      on conflict (tenant_id, year_to) do update set answers = $3, updated_by = $4, updated_at = now()`, [tenantId, yearTo, JSON.stringify(answers), by]);
  }

  async getFiler(tenantId: string): Promise<Partial<BkFiler> | null> {
    return (await this.q<{ profile: Partial<BkFiler> }>(tenantId, 'select profile from bk_filers where tenant_id = $1', [tenantId]))[0]?.profile ?? null;
  }

  async saveFiler(tenantId: string, filer: BkFiler, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_filers (tenant_id, profile, updated_by) values ($1, $2, $3)
      on conflict (tenant_id) do update set profile = $2, updated_by = $3, updated_at = now()`, [tenantId, JSON.stringify(filer), by]);
  }

  async getReturn<K extends ReturnKind>(tenantId: string, yearTo: string, kind: K): Promise<Partial<ReturnAnswers[K]> | null> {
    const a = (await this.q<{ answers: Partial<ReturnAnswers[K]> }>(tenantId, 'select answers from bk_returns where tenant_id = $1 and year_to = $2 and kind = $3', [tenantId, yearTo, kind]))[0]?.answers;
    return a && Object.keys(a).length > 0 ? a : null;
  }

  async saveReturn<K extends ReturnKind>(tenantId: string, yearTo: string, kind: K, answers: Partial<ReturnAnswers[K]>, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_returns (tenant_id, year_to, kind, answers, updated_by) values ($1, $2, $5, $3, $4)
      on conflict (tenant_id, year_to, kind) do update set answers = $3, updated_by = $4, updated_at = now()`, [tenantId, yearTo, JSON.stringify(answers), by, kind]);
  }

  async getOwner(tenantId: string): Promise<BkOwner | null> {
    const r = (await this.q<{ owner_user_id: string; allowed: string[] }>(tenantId, 'select owner_user_id, allowed from bk_owners where tenant_id = $1', [tenantId]))[0];
    return r ? { userId: r.owner_user_id, allowed: r.allowed } : null;
  }

  async setOwner(tenantId: string, o: BkOwner, expected: string | null, by: string): Promise<boolean> {
    const rows = expected === null
      ? await this.q(tenantId, 'insert into bk_owners (tenant_id, owner_user_id, allowed, updated_by) values ($1, $2, $3, $4) on conflict (tenant_id) do nothing returning tenant_id', [tenantId, o.userId, o.allowed, by])
      : await this.q(tenantId, 'update bk_owners set owner_user_id = $2, allowed = $3, updated_by = $4, updated_at = now() where tenant_id = $1 and owner_user_id = $5 returning tenant_id', [tenantId, o.userId, o.allowed, by, expected]);
    return rows.length > 0;
  }

  async getIncome(tenantId: string, viewer: string, ownerId: string, year: number): Promise<StoredIncome | null> {
    return this.tx(tenantId, async (q) => {
      await q(`select set_config('app.user_id', $1, true)`, [viewer]);
      return (await q<StoredIncome & pg.QueryResultRow>('select answers, filed from bk_income_returns where tenant_id = $1 and owner_user_id = $2 and year = $3', [tenantId, ownerId, year]))[0] ?? null;
    });
  }

  async saveIncome(tenantId: string, viewer: string, ownerId: string, year: number, d: StoredIncome): Promise<void> {
    await this.tx(tenantId, async (q) => {
      await q(`select set_config('app.user_id', $1, true)`, [viewer]);
      await q(`insert into bk_income_returns (tenant_id, owner_user_id, year, answers, filed, updated_by) values ($1, $2, $3, $4, $5, $6)
        on conflict (tenant_id, owner_user_id, year) do update set answers = $4, filed = $5, updated_by = $6, updated_at = now()`, [tenantId, ownerId, year, JSON.stringify(d.answers), d.filed ? JSON.stringify(d.filed) : null, viewer]);
    });
  }

  async incomeYears(tenantId: string, viewer: string, ownerId: string): Promise<{ year: number; filedOn: string | null }[]> {
    return this.tx(tenantId, async (q) => {
      await q(`select set_config('app.user_id', $1, true)`, [viewer]);
      return q<{ year: number; filedOn: string | null }>(`select year, filed->>'on' as "filedOn" from bk_income_returns where tenant_id = $1 and owner_user_id = $2 order by year`, [tenantId, ownerId]);
    });
  }

  async purgeIncome(tenantId: string): Promise<number[]> {
    return (await this.q<{ year: number }>(tenantId, 'select m2o_purge_income() as year')).map((r) => r.year);
  }

  async getOwnerOutlook(tenantId: string, viewer: string, ownerId: string, year: number): Promise<Partial<BkOwnerOutlookSaved> | null> {
    return this.tx(tenantId, async (q) => {
      await q(`select set_config('app.user_id', $1, true)`, [viewer]);
      return (await q<{ answers: Partial<BkOwnerOutlookSaved> }>('select answers from bk_owner_outlooks where tenant_id = $1 and owner_user_id = $2 and year = $3', [tenantId, ownerId, year]))[0]?.answers ?? null;
    });
  }

  async saveOwnerOutlook(tenantId: string, viewer: string, ownerId: string, year: number, answers: BkOwnerOutlookSaved): Promise<void> {
    await this.tx(tenantId, async (q) => {
      await q(`select set_config('app.user_id', $1, true)`, [viewer]);
      await q(`insert into bk_owner_outlooks (tenant_id, owner_user_id, year, answers, updated_by) values ($1, $2, $3, $4, $5)
        on conflict (tenant_id, owner_user_id, year) do update set answers = $4, updated_by = $5, updated_at = now()`, [tenantId, ownerId, year, JSON.stringify(answers), viewer]);
    });
  }

  async listIncomeDeadlines(tenantId: string, viewer: string, ownerId: string): Promise<StoredDeadline[]> {
    return this.tx(tenantId, async (q) => {
      await q(`select set_config('app.user_id', $1, true)`, [viewer]);
      return q<StoredDeadline & pg.QueryResultRow>('select key, data, notified from bk_income_deadlines where tenant_id = $1 and owner_user_id = $2 order by key', [tenantId, ownerId]);
    });
  }

  async saveIncomeDeadline(tenantId: string, viewer: string, ownerId: string, key: string, data: BkDeadlineSaved): Promise<void> {
    await this.tx(tenantId, async (q) => {
      await q(`select set_config('app.user_id', $1, true)`, [viewer]);
      await q(`insert into bk_income_deadlines (tenant_id, owner_user_id, key, data, updated_by) values ($1, $2, $3, $4, $5)
        on conflict (tenant_id, owner_user_id, key) do update set data = $4, updated_by = $5, updated_at = now()`, [tenantId, ownerId, key, JSON.stringify(data), viewer]);
    });
  }

  async claimIncomeDeadline(tenantId: string, ownerId: string, key: string, stage: string): Promise<boolean> {
    return this.tx(tenantId, async (q) => {
      await q(`select set_config('app.user_id', $1, true)`, [ownerId]);
      return (await q(`insert into bk_income_deadlines (tenant_id, owner_user_id, key, notified, updated_by) values ($1, $2, $3, array[$4::text], 'system')
        on conflict (tenant_id, owner_user_id, key) do update set notified = bk_income_deadlines.notified || $4::text
        where not exists (select 1 from unnest(bk_income_deadlines.notified) x where x >= $4::text) returning key`, [tenantId, ownerId, key, stage])).length > 0;
    });
  }

  async getOutlook(tenantId: string, yearTo: string): Promise<{ answers: Partial<BkOutlookSaved>; notified: string[] } | null> {
    return (await this.q<{ answers: Partial<BkOutlookSaved>; notified: string[] }>(tenantId, 'select answers, notified from bk_outlooks where tenant_id = $1 and year_to = $2', [tenantId, yearTo]))[0] ?? null;
  }

  async saveOutlook(tenantId: string, yearTo: string, answers: BkOutlookSaved, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_outlooks (tenant_id, year_to, answers, updated_by) values ($1, $2, $3, $4)
      on conflict (tenant_id, year_to) do update set answers = $3, updated_by = $4, updated_at = now()`, [tenantId, yearTo, JSON.stringify(answers), by]);
  }

  async claimOutlook(tenantId: string, yearTo: string, key: string): Promise<boolean> {
    return (await this.q(tenantId, `insert into bk_outlooks (tenant_id, year_to, notified) values ($1, $2, array[$3::text])
      on conflict (tenant_id, year_to) do update set notified = bk_outlooks.notified || $3::text where not ($3::text = any(bk_outlooks.notified)) returning tenant_id`, [tenantId, yearTo, key])).length > 0;
  }

  async listLoans(tenantId: string): Promise<BkLoan[]> {
    return this.q<BkLoan & Record<string, unknown>>(tenantId, `select id, lender, amount::float8 as amount, to_char(borrowed_on, 'YYYY-MM-DD') as "borrowedOn", account_id as "accountId", rows, kind, name,
      created_by as "createdBy", to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt" from bk_loans where tenant_id = $1 order by borrowed_on nulls last, created_at, id`, [tenantId]);
  }

  async addLoan(tenantId: string, l: BkLoan): Promise<void> {
    await this.q(tenantId, 'insert into bk_loans (tenant_id, id, lender, amount, borrowed_on, account_id, rows, kind, name, created_by, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)',
      [tenantId, l.id, l.lender, l.amount, l.borrowedOn, l.accountId, JSON.stringify(l.rows), l.kind, l.name, l.createdBy, l.createdAt]);
  }

  async deleteLoan(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_loans where tenant_id = $1 and id = $2 returning id', [tenantId, id])).length > 0;
  }

  async listCash(tenantId: string): Promise<Map<string, unknown>> {
    return new Map((await this.q<{ key: string; data: unknown }>(tenantId, 'select key, data from bk_cash_plans where tenant_id = $1', [tenantId])).map((r) => [r.key, r.data]));
  }

  async saveCash(tenantId: string, key: string, data: unknown, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_cash_plans (tenant_id, key, data, updated_by) values ($1, $2, $3, $4)
      on conflict (tenant_id, key) do update set data = $3, updated_by = $4, updated_at = now()`, [tenantId, key, JSON.stringify(data), by]);
  }

  async deleteCash(tenantId: string, key: string): Promise<void> {
    await this.q(tenantId, 'delete from bk_cash_plans where tenant_id = $1 and key = $2', [tenantId, key]);
  }

  async swapCash(tenantId: string, key: string, before: unknown, after: unknown): Promise<boolean> {
    const rows = before === null
      ? await this.q(tenantId, 'insert into bk_cash_plans (tenant_id, key, data) values ($1, $2, $3) on conflict do nothing returning key', [tenantId, key, JSON.stringify(after)])
      : await this.q(tenantId, 'update bk_cash_plans set data = $4, updated_at = now() where tenant_id = $1 and key = $2 and data = $3::jsonb returning key', [tenantId, key, JSON.stringify(before), JSON.stringify(after)]);
    return rows.length > 0;
  }

  async listRepeats(tenantId: string): Promise<BkRepeat[]> {
    return (await this.q<Omit<BkRepeat, 'stoppedAt' | 'createdAt'> & { stopped: Date | null; created: Date }>(tenantId,
      `select id, party, memo, lines, day, from_month as "from", to_month as "to", total::float8 as total, found, stopped_at as stopped, created_by as "createdBy", created_at as created
       from bk_repeats where tenant_id = $1 order by created_at, id`, [tenantId])).map(({ stopped, created, ...r }) => ({ ...r, stoppedAt: iso(stopped), createdAt: iso(created)! }));
  }

  async addRepeat(tenantId: string, r: BkRepeat): Promise<void> {
    await this.q(tenantId, 'insert into bk_repeats (tenant_id, id, party, memo, lines, day, from_month, to_month, total, found, stopped_at, created_by, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)',
      [tenantId, r.id, r.party, r.memo, JSON.stringify(r.lines), r.day, r.from, r.to, r.total, r.found, r.stoppedAt, r.createdBy, r.createdAt]);
  }

  async stopRepeat(tenantId: string, id: string, at: string): Promise<boolean> {
    return (await this.q(tenantId, 'update bk_repeats set stopped_at = $3 where tenant_id = $1 and id = $2 and stopped_at is null returning id', [tenantId, id, at])).length > 0;
  }

  async listMoves(tenantId: string): Promise<BkMove[]> {
    return (await this.q<{ id: string; data: Omit<BkMove, 'id' | 'createdBy' | 'createdAt'>; by: string; at: Date }>(tenantId, 'select id, data, created_by as by, created_at as at from bk_moves where tenant_id = $1 order by created_at, id', [tenantId]))
      .map((r) => ({ ...r.data, id: r.id, createdBy: r.by, createdAt: iso(r.at)! }));
  }

  async addMove(tenantId: string, { id, createdBy, createdAt, ...data }: BkMove): Promise<void> {
    await this.q(tenantId, 'insert into bk_moves (tenant_id, id, data, created_by, created_at) values ($1, $2, $3, $4, $5)', [tenantId, id, JSON.stringify(data), createdBy, createdAt]);
  }

  async deleteMove(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_moves where tenant_id = $1 and id = $2 returning id', [tenantId, id])).length > 0;
  }

  async listPartyNames(tenantId: string): Promise<BkPartyName[]> {
    return this.q<BkPartyName & pg.QueryResultRow>(tenantId, 'select key, name_from as "from", name_to as "to" from bk_party_names where tenant_id = $1 order by key', [tenantId]);
  }

  async savePartyName(tenantId: string, n: BkPartyName, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_party_names (tenant_id, key, name_from, name_to, updated_by) values ($1, $2, $3, $4, $5)
      on conflict (tenant_id, key) do update set name_from = $3, name_to = $4, updated_by = $5, updated_at = now()`, [tenantId, n.key, n.from, n.to, by]);
  }

  async deletePartyName(tenantId: string, key: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_party_names where tenant_id = $1 and key = $2 returning key', [tenantId, key])).length > 0;
  }

  async listOpeningParts(tenantId: string): Promise<BkOpeningPart[]> {
    return this.q<BkOpeningPart & pg.QueryResultRow>(tenantId, 'select account_id as "accountId", name, amount::float8 as amount from bk_opening_parts where tenant_id = $1 order by account_id, name', [tenantId]);
  }

  async saveOpeningParts(tenantId: string, parts: BkOpeningPart[]): Promise<void> {
    await this.tx(tenantId, async (q) => {
      await q('delete from bk_opening_parts where tenant_id = $1', [tenantId]);
      await q(`insert into bk_opening_parts (tenant_id, account_id, name, amount) select $1, x."accountId", x.name, x.amount from jsonb_to_recordset($2::jsonb) as x("accountId" text, name text, amount bigint)`, [tenantId, JSON.stringify(parts)]);
    });
  }

  async listUnits(tenantId: string): Promise<BkUnit[]> {
    return this.q<BkUnit & pg.QueryResultRow>(tenantId, 'select id, name, departments, bank_ids as "bankIds", active, sort from bk_units where tenant_id = $1 order by sort, created_at, id', [tenantId]);
  }

  async saveUnit(tenantId: string, u: BkUnit): Promise<boolean> {
    return (await this.q(tenantId, `insert into bk_units (tenant_id, id, name, departments, bank_ids, active, sort)
      select $1, $2, $3, $4::jsonb, $5::jsonb, $6, $7 where not exists (select 1 from bk_units where tenant_id = $1 and name = $3 and id <> $2)
      on conflict (tenant_id, id) do update set name = $3, departments = $4::jsonb, bank_ids = $5::jsonb, active = $6, sort = $7 returning id`,
    [tenantId, u.id, u.name, JSON.stringify(u.departments), JSON.stringify(u.bankIds), u.active, u.sort])).length > 0;
  }

  async deleteUnit(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_units where tenant_id = $1 and id = $2 returning id', [tenantId, id])).length > 0;
  }

  async listUnitMarks(tenantId: string, q: { from?: string; to?: string; entryId?: string } = {}): Promise<BkUnitMark[]> {
    return (await this.q<{ entry_id: string; decided: BkUnitMark['by']; data: Pick<BkUnitMark, 'shares' | 'rows' | 'parts' | 'shape'>; updated_by: string; updated_at: Date }>(tenantId,
      `select m.entry_id, m.decided, m.data, m.updated_by, m.updated_at from bk_unit_marks m join bk_entries e on e.tenant_id = m.tenant_id and e.id = m.entry_id
       where m.tenant_id = $1 and ($2::date is null or e.entry_on >= $2::date) and ($3::date is null or e.entry_on <= $3::date) and ($4::text is null or m.entry_id = $4)`,
      [tenantId, q.from ?? null, q.to ?? null, q.entryId ?? null])).map((r) => ({ entryId: r.entry_id, by: r.decided, ...r.data, updatedBy: r.updated_by, updatedAt: iso(r.updated_at)! }));
  }

  async saveUnitMarks(tenantId: string, marks: Omit<BkUnitMark, 'updatedAt'>[]): Promise<void> {
    if (marks.length === 0) return;
    await this.q(tenantId, `insert into bk_unit_marks (tenant_id, entry_id, decided, data, updated_by)
      select $1, x.id, x.by, x.data, x.who from jsonb_to_recordset($2::jsonb) as x(id text, by text, data jsonb, who text)
      on conflict (tenant_id, entry_id) do update set decided = excluded.decided, data = excluded.data, updated_by = excluded.updated_by, updated_at = now()
      where bk_unit_marks.decided <> 'user' or excluded.decided = 'user'`,
    [tenantId, JSON.stringify(marks.map((m) => ({ id: m.entryId, by: m.by, data: { shares: m.shares, rows: m.rows, parts: m.parts, shape: m.shape }, who: m.updatedBy })))]);
  }

  async deleteUnitMarks(tenantId: string, q: { entryIds: string[] } | { by: BkUnitMark['by'] }): Promise<void> {
    if ('by' in q) await this.q(tenantId, 'delete from bk_unit_marks where tenant_id = $1 and decided = $2', [tenantId, q.by]);
    else await this.q(tenantId, `delete from bk_unit_marks where tenant_id = $1 and entry_id = any($2) and decided <> 'user'`, [tenantId, q.entryIds]);
  }

  async listUnitRules(tenantId: string): Promise<BkUnitRule[]> {
    return this.q<BkUnitRule & pg.QueryResultRow>(tenantId, 'select key, name, shares from bk_unit_rules where tenant_id = $1 order by name, key', [tenantId]);
  }

  async saveUnitRule(tenantId: string, r: BkUnitRule, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_unit_rules (tenant_id, key, name, shares, updated_by) values ($1, $2, $3, $4, $5)
      on conflict (tenant_id, key) do update set name = $3, shares = $4, updated_by = $5, updated_at = now()`, [tenantId, r.key, r.name, JSON.stringify(r.shares), by]);
  }

  async deleteUnitRule(tenantId: string, key: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_unit_rules where tenant_id = $1 and key = $2 returning key', [tenantId, key])).length > 0;
  }

  async listRentals(tenantId: string): Promise<BkRental[]> {
    return (await this.q<{ id: string; data: Omit<BkRental, 'id' | 'active' | 'sort'>; active: boolean; sort: number }>(tenantId, 'select id, data, active, sort from bk_rentals where tenant_id = $1 order by sort, id', [tenantId]))
      .map((r) => ({ ...r.data, id: r.id, active: r.active, sort: r.sort }));
  }

  async saveRental(tenantId: string, r: BkRental, by: string): Promise<void> {
    const { id, active, sort, ...data } = r;
    await this.q(tenantId, `insert into bk_rentals (tenant_id, id, data, active, sort, updated_by) values ($1, $2, $3::jsonb, $4, $5, $6)
      on conflict (tenant_id, id) do update set data = $3::jsonb, active = $4, sort = $5, updated_by = $6, updated_at = now()`, [tenantId, id, JSON.stringify(data), active, sort, by]);
  }

  async deleteRental(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_rentals where tenant_id = $1 and id = $2 returning id', [tenantId, id])).length > 0;
  }

  async listRentalMarks(tenantId: string, q: { from?: string; to?: string; entryId?: string } = {}): Promise<BkRentalMark[]> {
    return (await this.q<{ entry_id: string; decided: BkRentalMark['by']; target: string | null; lease_id: string; pct: number; why: string; updated_by: string; updated_at: Date }>(tenantId,
      `select m.entry_id, m.decided, m.target, m.lease_id, m.pct, m.why, m.updated_by, m.updated_at from bk_rental_marks m join bk_entries e on e.tenant_id = m.tenant_id and e.id = m.entry_id
       where m.tenant_id = $1 and ($2::date is null or e.entry_on >= $2::date) and ($3::date is null or e.entry_on <= $3::date) and ($4::text is null or m.entry_id = $4)`,
      [tenantId, q.from ?? null, q.to ?? null, q.entryId ?? null])).map((r) => ({ entryId: r.entry_id, by: r.decided, target: r.target, leaseId: r.lease_id, pct: r.pct, why: r.why, updatedBy: r.updated_by, updatedAt: iso(r.updated_at)! }));
  }

  async saveRentalMarks(tenantId: string, marks: Omit<BkRentalMark, 'updatedAt'>[]): Promise<void> {
    if (marks.length === 0) return;
    await this.q(tenantId, `insert into bk_rental_marks (tenant_id, entry_id, decided, target, lease_id, pct, why, updated_by)
      select $1, x."entryId", x.by, x.target, x."leaseId", x.pct, x.why, x."updatedBy" from jsonb_to_recordset($2::jsonb) as x("entryId" text, by text, target text, "leaseId" text, pct integer, why text, "updatedBy" text)
      on conflict (tenant_id, entry_id) do update set decided = excluded.decided, target = excluded.target, lease_id = excluded.lease_id, pct = excluded.pct, why = excluded.why, updated_by = excluded.updated_by, updated_at = now()
      where bk_rental_marks.decided <> 'user' or excluded.decided = 'user'`, [tenantId, JSON.stringify(marks)]);
  }

  async deleteRentalMarks(tenantId: string, q: { entryIds: string[] } | { undecided: true }): Promise<void> {
    if ('undecided' in q) await this.q(tenantId, `delete from bk_rental_marks where tenant_id = $1 and target is null and decided <> 'user'`, [tenantId]);
    else await this.q(tenantId, `delete from bk_rental_marks where tenant_id = $1 and entry_id = any($2) and decided <> 'user'`, [tenantId, q.entryIds]);
  }

  async listRentalRules(tenantId: string): Promise<BkRentalRule[]> {
    return this.q<BkRentalRule & pg.QueryResultRow>(tenantId, 'select key, name, target, lease_id as "leaseId", pct from bk_rental_rules where tenant_id = $1 order by name, key', [tenantId]);
  }

  async saveRentalRule(tenantId: string, r: BkRentalRule, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_rental_rules (tenant_id, key, name, target, pct, updated_by, lease_id) values ($1, $2, $3, $4, $5, $6, $7)
      on conflict (tenant_id, key) do update set name = $3, target = $4, pct = $5, updated_by = $6, lease_id = $7, updated_at = now()`, [tenantId, r.key, r.name, r.target, r.pct, by, r.leaseId]);
  }

  async deleteRentalRule(tenantId: string, key: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_rental_rules where tenant_id = $1 and key = $2 returning key', [tenantId, key])).length > 0;
  }

  async listBudgets(tenantId: string, yearTo?: string): Promise<BkBudget[]> {
    return (await this.q<{ id: string; year_to: string; version: number; data: Pick<BkBudget, 'base' | 'changes' | 'notes'>; rev: number; created_by: string; created_at: Date; decided_by: string | null; decided_at: Date | null }>(tenantId,
      'select * from bk_budgets where tenant_id = $1 and ($2::text is null or year_to = $2) order by year_to, version', [tenantId, yearTo ?? null]))
      .map((r) => ({ id: r.id, yearTo: r.year_to, version: r.version, ...r.data, rev: r.rev, createdBy: r.created_by, createdAt: iso(r.created_at)!, decidedBy: r.decided_by, decidedAt: iso(r.decided_at) }));
  }

  async addBudget(tenantId: string, b: BkBudget): Promise<boolean> {
    return (await this.q(tenantId, `insert into bk_budgets (tenant_id, id, year_to, version, data, created_by, created_at) values ($1, $2, $3, 0, $4, $5, $6) on conflict (tenant_id, year_to, version) do nothing returning id`,
      [tenantId, b.id, b.yearTo, JSON.stringify({ base: b.base, changes: b.changes, notes: b.notes }), b.createdBy, b.createdAt])).length > 0;
  }

  async updateBudget(tenantId: string, b: BkBudget): Promise<boolean> {
    return (await this.q(tenantId, 'update bk_budgets set data = $4, rev = rev + 1 where tenant_id = $1 and id = $2 and rev = $3 and version = 0 returning id',
      [tenantId, b.id, b.rev, JSON.stringify({ base: b.base, changes: b.changes, notes: b.notes })])).length > 0;
  }

  async decideBudget(tenantId: string, b: Pick<BkBudget, 'id' | 'yearTo' | 'rev'>, by: string, at: string): Promise<number | null> {
    return (await this.q<{ version: number }>(tenantId, `update bk_budgets set version = (select max(version) + 1 from bk_budgets where tenant_id = $1 and year_to = $4), rev = rev + 1, decided_by = $5, decided_at = $6
      where tenant_id = $1 and id = $2 and rev = $3 and version = 0 returning version`, [tenantId, b.id, b.rev, b.yearTo, by, at]))[0]?.version ?? null;
  }

  async deleteBudget(tenantId: string, id: string): Promise<boolean> {
    return (await this.q(tenantId, 'delete from bk_budgets where tenant_id = $1 and id = $2 and version = 0 returning id', [tenantId, id])).length > 0;
  }

  async listDeadlines(tenantId: string): Promise<StoredDeadline[]> {
    return this.q<StoredDeadline>(tenantId, 'select key, data, notified from bk_deadlines where tenant_id = $1 order by key', [tenantId]);
  }

  async saveDeadline(tenantId: string, key: string, data: BkDeadlineSaved, by: string): Promise<void> {
    await this.q(tenantId, `insert into bk_deadlines (tenant_id, key, data, updated_by) values ($1, $2, $3, $4)
      on conflict (tenant_id, key) do update set data = $3, updated_by = $4, updated_at = now()`, [tenantId, key, JSON.stringify(data), by]);
  }

  async claimDeadline(tenantId: string, key: string, stage: string): Promise<boolean> {
    return (await this.q(tenantId, `insert into bk_deadlines (tenant_id, key, notified) values ($1, $2, array[$3::text])
      on conflict (tenant_id, key) do update set notified = bk_deadlines.notified || $3::text where not exists (select 1 from unnest(bk_deadlines.notified) x where x >= $3::text) returning tenant_id`, [tenantId, key, stage])).length > 0;
  }

  async listTax(tenantId: string, limit: number): Promise<StoredTax[]> {
    return (await this.q<{ data: StoredTax }>(tenantId, 'select data from bk_tax_answers where tenant_id = $1 order by asked_at desc limit $2', [tenantId, limit])).map((r) => r.data);
  }

  async getTax(tenantId: string, id: string): Promise<StoredTax | null> {
    return (await this.q<{ data: StoredTax }>(tenantId, 'select data from bk_tax_answers where tenant_id = $1 and id = $2', [tenantId, id]))[0]?.data ?? null;
  }

  async saveTax(tenantId: string, r: StoredTax): Promise<boolean> {
    return (await this.q(tenantId, `insert into bk_tax_answers (tenant_id, id, question, data, entry_id, open, asked_by, asked_at) values ($1, $2, $3, $4, $5, $6, $7, $8)
      on conflict (tenant_id, id) do update set data = $4, open = $6, updated_at = now() where bk_tax_answers.open returning id`,
    [tenantId, r.id, r.question, JSON.stringify(r), r.entryId, r.answer.state === 'ask', r.askedBy, r.askedAt])).length > 0;
  }

  async getTaxPage(url: string): Promise<TaxPage | null> {
    return (await this.q<{ data: TaxPage }>('', 'select data from tax_pages where url = $1', [url]))[0]?.data ?? null;
  }

  async saveTaxPage(p: TaxPage): Promise<void> {
    await this.q('', 'insert into tax_pages (url, data, read_at) values ($1, $2, $3) on conflict (url) do update set data = $2, read_at = $3', [p.url, JSON.stringify(p), p.readAt]);
  }

  async claimReturn(tenantId: string, yearTo: string, kind: ReturnKind, stage: number): Promise<boolean> {
    return (await this.q(tenantId, `insert into bk_returns (tenant_id, year_to, kind, reminded) values ($1, $2, $4, $3)
      on conflict (tenant_id, year_to, kind) do update set reminded = $3 where bk_returns.reminded < $3 returning tenant_id`, [tenantId, yearTo, stage, kind])).length > 0;
  }
}

interface AssetRow {
  id: string; name: string; kind: BkAsset['kind']; account_id: string; entry_id: string | null; booked_account_id: string | null; acquired: string; service: string; cost_yen: number; method: BkAsset['method']; legal_years: number | null;
  life_years: number | null; life_code: string; used_months: number | null; opening_month: string | null; opening_yen: number | null; manual: Record<string, number>; disposal: BkAsset['disposal']; note: string; business_pct: number | null; incentive: BkAsset['incentive']; created_at: Date; updated_at: Date;
}
const toAsset = (r: AssetRow): BkAsset => ({
  id: r.id, name: r.name, kind: r.kind, accountId: r.account_id, entryId: r.entry_id, bookedAccountId: r.booked_account_id, acquiredOn: r.acquired, serviceOn: r.service, cost: r.cost_yen, method: r.method, legalYears: r.legal_years,
  lifeYears: r.life_years, lifeCode: r.life_code, usedMonths: r.used_months, openingMonth: r.opening_month, openingBook: r.opening_yen, manual: r.manual ?? {}, disposal: r.disposal, note: r.note, businessPct: r.business_pct ?? null, incentive: r.incentive ?? null, createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!,
});

/** データベースの断り（移行 249 の引き金）を、使う人に見せられる言葉にする。 */
function refusal(err: unknown): unknown {
  const m = err instanceof Error ? err.message : '';
  if (m.includes('m2o_bk_closed:opening')) return new AccountingRefused('締めた月があるため、始めの残高は変えられません');
  const closed = /m2o_bk_closed:(\d{4})-(\d{2})/.exec(m);
  if (closed) return new AccountingRefused(`${closed[1]} 年 ${Number(closed[2])} 月は締めてあるので変えられません。開いている月に、直しの仕訳を足してください`);
  return m.includes('m2o_bk_unbalanced') ? new AccountingRefused('借方と貸方の合計が合いません') : err;
}

/** メモリーの帳簿の中身。見本の帳簿（`sample.ts`）は、これをデータベースに写す。 */
export interface MemoryBooks {
  accounts: BkAccount[]; entries: BkEntry[]; banks: BkBankAccount[]; files: BkBankFile[]; rows: (BkBankRow & { key: string })[]; vouchers: BkVoucher[]; rules: BkRule[]; periods: BkPeriod[];
  events: BkEvent[]; advice: Map<string, BkAdvice>; notes: BkNote[]; state: BkState; lastNo: number;
  assets: BkAsset[]; shares?: BkShare[]; closings: Map<string, BkClosingAnswers>; filer: BkFiler | null; returns: Map<string, Partial<ReturnAnswers[ReturnKind]>>; returnReminded: Map<string, number>; outlooks: Map<string, { answers: Partial<BkOutlookSaved>; notified: string[] }>; tax: StoredTax[]; deadlines: Map<string, { data: Partial<BkDeadlineSaved>; notified: string[] }>;
  loans: BkLoan[]; cash: Map<string, unknown>; repeats: BkRepeat[]; partyNames: BkPartyName[]; openingParts: BkOpeningPart[];
  units: BkUnit[]; unitMarks: BkUnitMark[]; unitRules: BkUnitRule[]; budgets: BkBudget[]; moves: BkMove[]; rentals: BkRental[]; rentalMarks: BkRentalMark[]; rentalRules: BkRentalRule[];
}

/** テスト用の帳簿の置き場（メモリ）。締めた月を守る決まりも、データベースの引き金と同じに働く。 */
export class MemoryAccountingStore implements AccountingStore {
  private readonly all = new Map<string, MemoryBooks>();
  private readonly pages = new Map<string, TaxPage>();
  private readonly owners = new Map<string, BkOwner>();
  private readonly incomes = new Map<string, StoredIncome>();

  /** 帳簿の中身をまるごと写す。 */
  dump(t: string): MemoryBooks { return structuredClone(this.of(t)); }

  async getTaxPage(url: string) { return structuredClone(this.pages.get(url) ?? null); }
  async saveTaxPage(p: TaxPage) { this.pages.set(p.url, structuredClone(p)); }
  async listTax(t: string, limit: number) { return structuredClone([...this.of(t).tax].reverse().slice(0, limit)); }
  async getTax(t: string, id: string) { return structuredClone(this.of(t).tax.find((r) => r.id === id) ?? null); }
  async saveTax(t: string, r: StoredTax) {
    const list = this.of(t).tax;
    const at = list.findIndex((x) => x.id === r.id);
    if (at >= 0 && list[at]!.answer.state !== 'ask') return false;
    if (at >= 0) list[at] = structuredClone(r); else list.push(structuredClone(r));
    return true;
  }

  private of(t: string): MemoryBooks {
    const b = this.all.get(t) ?? {
      accounts: [], entries: [], banks: [], files: [], rows: [], vouchers: [], rules: [], periods: [], events: [], advice: new Map(), notes: [],
      state: { syncedAt: null, syncError: '', archivedAt: null, reminded: '', sample: null }, lastNo: 0, assets: [], closings: new Map(), filer: null, returns: new Map(), returnReminded: new Map(), outlooks: new Map(), tax: [], deadlines: new Map(), loans: [], cash: new Map(), repeats: [], partyNames: [], openingParts: [], units: [], unitMarks: [], unitRules: [], budgets: [], moves: [], rentals: [], rentalMarks: [], rentalRules: [],
    };
    this.all.set(t, b);
    return b;
  }

  private guard(t: string, e: Pick<BkEntry, 'date' | 'adjusting' | 'source'>): void {
    const { periods } = this.of(t);
    const st = periods.find((p) => p.month === e.date.slice(0, 7))?.status;
    if (st === 'locked' || (st === 'closed' && !e.adjusting)) throw refusal(new Error(`m2o_bk_closed:${e.date.slice(0, 7)}`));
    if (e.source === 'opening' && periods.length > 0) throw refusal(new Error('m2o_bk_closed:opening'));
  }

  private match(q: EntryQuery): (e: BkEntry) => boolean {
    return (e) => (q.withVoided || !e.voidedAt) && (!q.from || e.date >= q.from) && (!q.to || e.date <= q.to) && (!q.source || e.source === q.source) && (!q.ids || q.ids.includes(e.id))
      && (!q.accountId || e.lines.some((l) => l.accountId === q.accountId)) && (!q.toReview || needsReview(e, q.toReview.large)) && (!q.q || `${e.party} ${e.memo}`.includes(q.q));
  }

  async listAccounts(t: string) { return structuredClone(this.of(t).accounts).sort((a, b) => a.sort - b.sort); }
  async saveAccounts(t: string, list: BkAccount[]) { const b = this.of(t); for (const a of list) { const i = b.accounts.findIndex((x) => x.id === a.id); if (i >= 0) b.accounts[i] = { ...a, role: b.accounts[i]!.role }; else b.accounts.push({ ...a }); } }

  async addEntry(t: string, d: Draft, by: string, bankRowIds: string[] = []) {
    const b = this.of(t);
    if (!isBalanced(d.lines)) throw new AccountingRefused('借方と貸方の合計が合いません');
    this.guard(t, { ...d, adjusting: d.adjusting ?? false });
    if (d.sourceId && b.entries.some((e) => !e.voidedAt && e.source === d.source && e.sourceId === d.sourceId)) return null;
    if (b.rows.some((r) => bankRowIds.includes(r.id) && r.entryId)) return null;
    const at = new Date().toISOString();
    const e: BkEntry = {
      id: randomUUID(), no: (b.lastNo += 1), date: d.date, party: d.party, memo: d.memo, source: d.source, sourceId: d.sourceId, decided: d.decided, reason: d.reason, adjusting: d.adjusting ?? false,
      voucherId: d.voucherId ?? null, reviewedAt: null, lines: structuredClone(d.lines), voidedAt: null, createdBy: by, createdAt: at, updatedAt: at,
    };
    b.entries.push(e);
    for (const r of b.rows) if (bankRowIds.includes(r.id)) r.entryId = e.id;
    return structuredClone(e);
  }
  async getEntry(t: string, id: string) { return structuredClone(this.of(t).entries.find((e) => e.id === id) ?? null); }
  async listEntries(t: string, q: EntryQuery) {
    const s = q.asc ? 1 : -1;
    return structuredClone(this.of(t).entries.filter(this.match(q)).sort((a, b) => s * (a.date.localeCompare(b.date) || a.no - b.no)).slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 1_000_000)));
  }
  async countEntries(t: string, q: EntryQuery) { return this.of(t).entries.filter(this.match(q)).length; }
  async updateEntry(t: string, e: BkEntry) {
    const b = this.of(t);
    const i = b.entries.findIndex((x) => x.id === e.id && !x.voidedAt);
    if (i < 0) throw new AccountingRefused('仕訳が見つかりません');
    if (!isBalanced(e.lines)) throw new AccountingRefused('借方と貸方の合計が合いません');
    this.guard(t, b.entries[i]!);
    this.guard(t, e);
    b.entries[i] = { ...structuredClone(e), updatedAt: new Date().toISOString() };
  }
  async voidEntry(t: string, id: string, at: string) {
    const b = this.of(t);
    const e = b.entries.find((x) => x.id === id);
    if (!e || e.voidedAt) return;
    this.guard(t, e);
    e.voidedAt = at;
    for (const r of b.rows) if (r.entryId === id) r.entryId = null;
  }
  async markReviewed(t: string, ids: string[], _by: string, at: string) { for (const e of this.of(t).entries) if (ids.includes(e.id)) e.reviewedAt ??= at; }
  async setVoucher(t: string, entryId: string, voucherId: string) { const e = this.of(t).entries.find((x) => x.id === entryId); if (e) e.voucherId = voucherId; }
  async monthTotals(t: string, to?: string) { return totalsOf(this.of(t).entries.filter((e) => !to || e.date <= to)); }
  async openItems(t: string) {
    const map = new Map<string, OpenItem>();
    for (const e of [...this.of(t).entries].filter((x) => !x.voidedAt).sort((a, b) => a.date.localeCompare(b.date) || a.no - b.no)) {
      for (const l of e.lines.filter((x) => x.ref)) {
        const k = `${l.ref}|${l.accountId}`;
        const o = map.get(k) ?? { ref: l.ref, accountId: l.accountId, amount: 0, party: e.party, date: e.date };
        o.amount += l.side === 'debit' ? l.amount : -l.amount;
        map.set(k, o);
      }
    }
    return [...map.values()].filter((o) => o.amount !== 0);
  }

  async listBankAccounts(t: string) { return structuredClone(this.of(t).banks); }
  async saveBankAccount(t: string, x: BkBankAccount) { const b = this.of(t); const cur = b.banks.find((y) => y.id === x.id); if (cur) Object.assign(cur, { name: x.name, last4: x.last4 }); else b.banks.push({ ...x }); }
  async setLayout(t: string, id: string, layout: BkCsvLayout) { const x = this.of(t).banks.find((y) => y.id === id); if (x) x.layout = layout; }
  async addBankRows(t: string, f: BkBankFile, rows: (Omit<BkBankRow, 'entryId'> & { key: string })[]) {
    const b = this.of(t);
    b.files.unshift(f);
    const fresh = rows.filter((r) => !b.rows.some((x) => x.bankAccountId === f.bankAccountId && x.key === r.key)).map((r) => ({ ...r, entryId: null }));
    b.rows.push(...fresh);
    return fresh.map(({ key: _k, ...r }) => ({ ...r }));
  }
  async listBankFiles(t: string) { return structuredClone(this.of(t).files); }
  async listBankRows(t: string, q: { bankAccountId?: string; from?: string; to?: string; withoutEntry?: boolean; entryIds?: string[] }) {
    return this.of(t).rows.filter((r) => (!q.bankAccountId || r.bankAccountId === q.bankAccountId) && (!q.from || r.date >= q.from) && (!q.to || r.date <= q.to) && (!q.withoutEntry || !r.entryId) && (!q.entryIds || (!!r.entryId && q.entryIds.includes(r.entryId))))
      .sort((a, b) => a.date.localeCompare(b.date) || a.ord - b.ord).map(({ key: _k, ...r }) => ({ ...r }));
  }
  async linkRows(t: string, ids: string[], entryId: string | null) { for (const r of this.of(t).rows) if (ids.includes(r.id)) r.entryId = entryId; }

  async addVoucher(t: string, v: BkVoucher) { this.of(t).vouchers.push({ ...v }); }
  async getVoucher(t: string, id: string) { return structuredClone(this.of(t).vouchers.find((v) => v.id === id) ?? null); }
  async voucherBySha(t: string, sha: string) { return structuredClone(this.of(t).vouchers.find((v) => v.sha256 === sha) ?? null); }
  async listVouchers(t: string, ids: string[] | null) { return structuredClone(this.of(t).vouchers.filter((v) => !ids || ids.includes(v.id))); }
  async looseVouchers(t: string) { const b = this.of(t); return structuredClone(b.vouchers.filter((v) => !b.entries.some((e) => !e.voidedAt && e.voucherId === v.id))); }
  async updateVoucher(t: string, v: BkVoucher) { const x = this.of(t).vouchers.find((y) => y.id === v.id); if (x) Object.assign(x, v); }

  async listRules(t: string) { return structuredClone(this.of(t).rules); }
  async saveRule(t: string, r: Omit<BkRule, 'id' | 'updatedAt'>) {
    const b = this.of(t);
    const cur = b.rules.find((x) => x.key === r.key && x.direction === r.direction);
    const updatedAt = new Date().toISOString();
    if (cur) Object.assign(cur, r, { qualified: r.qualified ?? cur.qualified, updatedAt }); else b.rules.push({ ...r, id: randomUUID(), updatedAt });
  }
  async deleteRule(t: string, id: string) { const b = this.of(t); const n = b.rules.length; b.rules = b.rules.filter((r) => r.id !== id); return b.rules.length < n; }

  async listPeriods(t: string) { return structuredClone(this.of(t).periods).sort((a, b) => a.month.localeCompare(b.month)); }
  async fingerprint(t: string, month: string) { const l = this.of(t).entries.filter((e) => e.date.startsWith(month)); return JSON.stringify(l.map((e) => [e.id, e.updatedAt, e.voidedAt])); }
  async closeMonth(t: string, p: BkPeriod, print: string) {
    const b = this.of(t);
    if ((await this.fingerprint(t, p.month)) !== print || b.periods.some((x) => x.month === p.month)) return false;
    b.periods.push({ ...p });
    return true;
  }
  async reopenMonth(t: string, month: string) { const b = this.of(t); const n = b.periods.length; b.periods = b.periods.filter((p) => !(p.month === month && p.status === 'closed')); return b.periods.length < n; }
  async lockMonths(t: string, months: string[], by: string, at: string) { for (const p of this.of(t).periods) if (months.includes(p.month)) Object.assign(p, { status: 'locked', closedBy: by, closedAt: at }); }

  async usedAccounts(t: string) {
    const b = this.of(t);
    return new Set([...b.entries.flatMap((e) => e.lines.map((l) => l.accountId)), ...b.banks.map((x) => x.accountId), ...b.rules.map((x) => x.accountId), ...(await this.listAssets(t)).map((x) => x.accountId), ...(b.shares ?? []).map((x) => x.accountId)]);
  }
  async removeAccounts(t: string, ids: string[]) { const b = this.of(t); b.accounts = b.accounts.filter((a) => !ids.includes(a.id)); }
  async latestEvent(t: string, actions: string[]) { return structuredClone(this.of(t).events.filter((e) => actions.includes(e.action)).at(-1) ?? null); }
  async addEvents(t: string, e: BkEvent[]) { this.of(t).events.push(...structuredClone(e)); }
  async listEvents(t: string, entryId?: string) { return structuredClone(this.of(t).events.filter((e) => entryId === undefined || e.entryId === entryId)); }
  async getAdvice(t: string, month: string) { return structuredClone(this.of(t).advice.get(month) ?? null); }
  async saveAdvice(t: string, a: BkAdvice) { this.of(t).advice.set(a.month, structuredClone(a)); }
  async listNotes(t: string) { return structuredClone(this.of(t).notes); }
  async addNote(t: string, n: BkNote) { this.of(t).notes.unshift({ ...n }); }
  async deleteNote(t: string, id: string) { const b = this.of(t); const n = b.notes.length; b.notes = b.notes.filter((x) => x.id !== id); return b.notes.length < n; }
  async getState(t: string) { return { ...this.of(t).state }; }
  async setState(t: string, p: Partial<BkState>) { Object.assign(this.of(t).state, p); }
  async claimReminder(t: string, key: string) { const s = this.of(t).state; if (s.reminded >= key) return false; s.reminded = key; return true; }

  async listShares(t: string) { return structuredClone(this.of(t).shares ?? []).sort((a, b) => a.accountId.localeCompare(b.accountId) || a.party.localeCompare(b.party) || a.fromYear - b.fromYear); }
  async saveShare(t: string, x: BkShare) { const b = this.of(t); b.shares = [...(b.shares ?? []).filter((y) => y.id !== x.id && !(y.accountId === x.accountId && y.party === x.party && y.fromYear === x.fromYear)), structuredClone(x)]; }
  async deleteShare(t: string, id: string) { const b = this.of(t); const n = (b.shares ?? []).length; b.shares = (b.shares ?? []).filter((x) => x.id !== id); return b.shares.length < n; }
  async listAssets(t: string) { return structuredClone(this.of(t).assets).sort((a, b) => a.acquiredOn.localeCompare(b.acquiredOn) || a.createdAt.localeCompare(b.createdAt)); }
  async saveAsset(t: string, a: BkAsset) { const b = this.of(t); b.assets = [...b.assets.filter((x) => x.id !== a.id), structuredClone(a)]; }
  async deleteAsset(t: string, id: string) { const b = this.of(t); const n = b.assets.length; b.assets = b.assets.filter((x) => x.id !== id); return b.assets.length < n; }
  async getClosing(t: string, yearTo: string) { return structuredClone(this.of(t).closings.get(yearTo) ?? null); }
  async saveClosing(t: string, yearTo: string, a: BkClosingAnswers) { this.of(t).closings.set(yearTo, structuredClone(a)); }
  async getFiler(t: string) { return structuredClone(this.of(t).filer); }
  async saveFiler(t: string, f: BkFiler) { this.of(t).filer = structuredClone(f); }
  async getReturn<K extends ReturnKind>(t: string, yearTo: string, kind: K) { return structuredClone((this.of(t).returns.get(`${kind}:${yearTo}`) ?? null) as ReturnAnswers[K] | null); }
  async saveReturn<K extends ReturnKind>(t: string, yearTo: string, kind: K, a: Partial<ReturnAnswers[K]>) { this.of(t).returns.set(`${kind}:${yearTo}`, structuredClone(a)); }
  async getOwner(t: string) { return structuredClone(this.owners.get(t) ?? null); }
  async setOwner(t: string, o: BkOwner, expected: string | null) { if ((this.owners.get(t)?.userId ?? null) !== expected) return false; this.owners.set(t, structuredClone(o)); return true; }
  /** 見てよい人かを、データベースの行ごとの決まりと同じに確かめる。 */
  private mayIncome(t: string, viewer: string, ownerId: string): boolean { const o = this.owners.get(t); return viewer === ownerId || (o?.userId === ownerId && o.allowed.includes(viewer)); }
  async getIncome(t: string, viewer: string, ownerId: string, year: number) { return this.mayIncome(t, viewer, ownerId) ? structuredClone(this.incomes.get(`${t}|${ownerId}|${year}`) ?? null) : null; }
  async saveIncome(t: string, viewer: string, ownerId: string, year: number, d: StoredIncome) { if (!this.mayIncome(t, viewer, ownerId)) throw new Error('row-level security'); this.incomes.set(`${t}|${ownerId}|${year}`, structuredClone(d)); }
  async incomeYears(t: string, viewer: string, ownerId: string) {
    return this.mayIncome(t, viewer, ownerId) ? [...this.incomes].filter(([k]) => k.startsWith(`${t}|${ownerId}|`)).map(([k, d]) => ({ year: Number(k.split('|')[2]), filedOn: d.filed?.on ?? null })).sort((a, b) => a.year - b.year) : [];
  }
  async purgeIncome(t: string) {
    const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    const gone: number[] = [];
    for (const [k, d] of [...this.incomes]) { const year = Number(k.split('|')[2]); if (k.startsWith(`${t}|`) && incomeKeptUntil(year, d.filed?.on ?? null) < today) { this.incomes.delete(k); gone.push(year); } }
    for (const [o, m] of this.incomeDeadlines) for (const key of o.startsWith(`${t}|`) ? [...m.keys()] : []) { const year = Number(key.split(':')[1]?.slice(0, 4)); if (incomeKeptUntil(year, null) < today && !this.incomes.has(`${o}|${year}`)) m.delete(key); }
    for (const k of [...this.ownerOutlooks.keys()]) if (k.startsWith(`${t}|`) && incomeKeptUntil(Number(k.split('|')[2]), null) < today && !this.incomes.has(k)) this.ownerOutlooks.delete(k);
    return gone;
  }
  private readonly ownerOutlooks = new Map<string, BkOwnerOutlookSaved>();
  async getOwnerOutlook(t: string, viewer: string, ownerId: string, year: number) { return this.mayIncome(t, viewer, ownerId) ? structuredClone(this.ownerOutlooks.get(`${t}|${ownerId}|${year}`) ?? null) : null; }
  async saveOwnerOutlook(t: string, viewer: string, ownerId: string, year: number, a: BkOwnerOutlookSaved) { if (!this.mayIncome(t, viewer, ownerId)) throw new Error('row-level security'); this.ownerOutlooks.set(`${t}|${ownerId}|${year}`, structuredClone(a)); }
  private readonly incomeDeadlines = new Map<string, Map<string, { data: Partial<BkDeadlineSaved>; notified: string[] }>>();
  private ofOwner(t: string, ownerId: string) { const k = `${t}|${ownerId}`; const m = this.incomeDeadlines.get(k) ?? new Map<string, { data: Partial<BkDeadlineSaved>; notified: string[] }>(); this.incomeDeadlines.set(k, m); return m; }
  async listIncomeDeadlines(t: string, viewer: string, ownerId: string) { return this.mayIncome(t, viewer, ownerId) ? structuredClone([...this.ofOwner(t, ownerId)].map(([key, x]) => ({ key, ...x }))) : []; }
  async saveIncomeDeadline(t: string, viewer: string, ownerId: string, key: string, data: BkDeadlineSaved) { if (!this.mayIncome(t, viewer, ownerId)) throw new Error('row-level security'); const m = this.ofOwner(t, ownerId); m.set(key, { data: structuredClone(data), notified: m.get(key)?.notified ?? [] }); }
  async claimIncomeDeadline(t: string, ownerId: string, key: string, stage: string) { const m = this.ofOwner(t, ownerId); const cur = m.get(key) ?? { data: {}, notified: [] }; if (cur.notified.some((x) => x >= stage)) return false; m.set(key, { ...cur, notified: [...cur.notified, stage] }); return true; }
  async listLoans(t: string) { return structuredClone(this.of(t).loans).sort((a, b) => (a.borrowedOn ?? '9').localeCompare(b.borrowedOn ?? '9')); }
  async addLoan(t: string, l: BkLoan) { this.of(t).loans.push(structuredClone(l)); }
  async deleteLoan(t: string, id: string) { const b = this.of(t); const n = b.loans.length; b.loans = b.loans.filter((l) => l.id !== id); return b.loans.length < n; }
  async listCash(t: string) { return structuredClone(this.of(t).cash); }
  async saveCash(t: string, key: string, data: unknown) { this.of(t).cash.set(key, structuredClone(data)); }
  async deleteCash(t: string, key: string) { this.of(t).cash.delete(key); }
  async swapCash(t: string, key: string, before: unknown, after: unknown) {
    const m = this.of(t).cash;
    if (JSON.stringify(m.get(key) ?? null) !== JSON.stringify(before)) return false;
    m.set(key, structuredClone(after));
    return true;
  }
  async listMoves(t: string) { return structuredClone(this.of(t).moves); }
  async addMove(t: string, m: BkMove) { this.of(t).moves.push(structuredClone(m)); }
  async deleteMove(t: string, id: string) { const b = this.of(t); const n = b.moves.length; b.moves = b.moves.filter((m) => m.id !== id); return b.moves.length < n; }
  async listRepeats(t: string) { return structuredClone(this.of(t).repeats); }
  async addRepeat(t: string, r: BkRepeat) { this.of(t).repeats.push(structuredClone(r)); }
  async stopRepeat(t: string, id: string, at: string) { const r = this.of(t).repeats.find((x) => x.id === id && !x.stoppedAt); if (r) r.stoppedAt = at; return !!r; }
  async listPartyNames(t: string) { return structuredClone(this.of(t).partyNames).sort((a, b) => a.key.localeCompare(b.key)); }
  async savePartyName(t: string, n: BkPartyName) { const b = this.of(t); b.partyNames = [...b.partyNames.filter((x) => x.key !== n.key), structuredClone(n)]; }
  async deletePartyName(t: string, key: string) { const b = this.of(t); const n = b.partyNames.length; b.partyNames = b.partyNames.filter((x) => x.key !== key); return b.partyNames.length < n; }
  async listOpeningParts(t: string) { return structuredClone(this.of(t).openingParts); }
  async saveOpeningParts(t: string, parts: BkOpeningPart[]) { this.of(t).openingParts = structuredClone(parts); }
  async listUnits(t: string) { return structuredClone(this.of(t).units).sort((a, b) => a.sort - b.sort); }
  async saveUnit(t: string, u: BkUnit) {
    const b = this.of(t);
    if (b.units.some((x) => x.id !== u.id && x.name === u.name)) return false;
    const n = b.units.findIndex((x) => x.id === u.id);
    if (n < 0) b.units.push(structuredClone(u)); else b.units[n] = structuredClone(u);
    return true;
  }
  async deleteUnit(t: string, id: string) { const b = this.of(t); const n = b.units.length; b.units = b.units.filter((x) => x.id !== id); return b.units.length < n; }
  async listUnitMarks(t: string, q: { from?: string; to?: string; entryId?: string } = {}) {
    const b = this.of(t);
    const on = new Map(b.entries.map((e) => [e.id, e.date]));
    return structuredClone(b.unitMarks.filter((m) => (!q.entryId || m.entryId === q.entryId) && (!q.from || on.get(m.entryId)! >= q.from) && (!q.to || on.get(m.entryId)! <= q.to)));
  }
  async saveUnitMarks(t: string, marks: Omit<BkUnitMark, 'updatedAt'>[]) {
    const b = this.of(t);
    for (const m of marks) {
      const n = b.unitMarks.findIndex((x) => x.entryId === m.entryId);
      if (n >= 0 && b.unitMarks[n]!.by === 'user' && m.by !== 'user') continue;
      const next = { ...structuredClone(m), updatedAt: new Date().toISOString() };
      if (n < 0) b.unitMarks.push(next); else b.unitMarks[n] = next;
    }
  }
  async deleteUnitMarks(t: string, q: { entryIds: string[] } | { by: BkUnitMark['by'] }) {
    const b = this.of(t);
    b.unitMarks = b.unitMarks.filter((m) => ('by' in q ? m.by !== q.by : m.by === 'user' || !q.entryIds.includes(m.entryId)));
  }
  async listUnitRules(t: string) { return structuredClone(this.of(t).unitRules).sort((a, b) => a.name.localeCompare(b.name)); }
  async saveUnitRule(t: string, r: BkUnitRule) { const b = this.of(t); b.unitRules = [...b.unitRules.filter((x) => x.key !== r.key), structuredClone(r)]; }
  async deleteUnitRule(t: string, key: string) { const b = this.of(t); const n = b.unitRules.length; b.unitRules = b.unitRules.filter((x) => x.key !== key); return b.unitRules.length < n; }
  async listRentals(t: string) { return structuredClone(this.of(t).rentals).sort((a, b) => a.sort - b.sort || a.id.localeCompare(b.id)); }
  async saveRental(t: string, r: BkRental) {
    const b = this.of(t);
    const n = b.rentals.findIndex((x) => x.id === r.id);
    if (n < 0) b.rentals.push(structuredClone(r)); else b.rentals[n] = structuredClone(r);
  }
  async deleteRental(t: string, id: string) { const b = this.of(t); const n = b.rentals.length; b.rentals = b.rentals.filter((x) => x.id !== id); return b.rentals.length < n; }
  async listRentalMarks(t: string, q: { from?: string; to?: string; entryId?: string } = {}) {
    const b = this.of(t);
    const on = new Map(b.entries.map((e) => [e.id, e.date]));
    return structuredClone(b.rentalMarks.filter((m) => (!q.entryId || m.entryId === q.entryId) && (!q.from || on.get(m.entryId)! >= q.from) && (!q.to || on.get(m.entryId)! <= q.to)));
  }
  async saveRentalMarks(t: string, marks: Omit<BkRentalMark, 'updatedAt'>[]) {
    const b = this.of(t);
    for (const m of marks) {
      const n = b.rentalMarks.findIndex((x) => x.entryId === m.entryId);
      if (n >= 0 && b.rentalMarks[n]!.by === 'user' && m.by !== 'user') continue;
      const next = { ...structuredClone(m), updatedAt: new Date().toISOString() };
      if (n < 0) b.rentalMarks.push(next); else b.rentalMarks[n] = next;
    }
  }
  async deleteRentalMarks(t: string, q: { entryIds: string[] } | { undecided: true }) {
    const b = this.of(t);
    b.rentalMarks = b.rentalMarks.filter((m) => m.by === 'user' || ('undecided' in q ? m.target !== null : !q.entryIds.includes(m.entryId)));
  }
  async listRentalRules(t: string) { return structuredClone(this.of(t).rentalRules).sort((a, b) => a.name.localeCompare(b.name)); }
  async saveRentalRule(t: string, r: BkRentalRule) { const b = this.of(t); b.rentalRules = [...b.rentalRules.filter((x) => x.key !== r.key), structuredClone(r)]; }
  async deleteRentalRule(t: string, key: string) { const b = this.of(t); const n = b.rentalRules.length; b.rentalRules = b.rentalRules.filter((x) => x.key !== key); return b.rentalRules.length < n; }
  async listBudgets(t: string, yearTo?: string) { return structuredClone(this.of(t).budgets.filter((b) => !yearTo || b.yearTo === yearTo)).sort((a, b) => a.yearTo.localeCompare(b.yearTo) || a.version - b.version); }
  async addBudget(t: string, b: BkBudget) { const l = this.of(t).budgets; if (l.some((x) => x.yearTo === b.yearTo && x.version === 0)) return false; l.push(structuredClone({ ...b, version: 0, rev: 1 })); return true; }
  async updateBudget(t: string, b: BkBudget) {
    const cur = this.of(t).budgets.find((x) => x.id === b.id && x.rev === b.rev && x.version === 0);
    if (cur) Object.assign(cur, structuredClone({ base: b.base, changes: b.changes, notes: b.notes }), { rev: cur.rev + 1 });
    return !!cur;
  }
  async decideBudget(t: string, b: Pick<BkBudget, 'id' | 'yearTo' | 'rev'>, by: string, at: string) {
    const l = this.of(t).budgets;
    const cur = l.find((x) => x.id === b.id && x.rev === b.rev && x.version === 0);
    if (!cur) return null;
    return Object.assign(cur, { version: Math.max(...l.filter((x) => x.yearTo === b.yearTo).map((x) => x.version)) + 1, rev: cur.rev + 1, decidedBy: by, decidedAt: at }).version;
  }
  async deleteBudget(t: string, id: string) { const b = this.of(t); const n = b.budgets.length; b.budgets = b.budgets.filter((x) => x.id !== id || x.version !== 0); return b.budgets.length < n; }
  async getOutlook(t: string, yearTo: string) { return structuredClone(this.of(t).outlooks.get(yearTo) ?? null); }
  async saveOutlook(t: string, yearTo: string, answers: BkOutlookSaved) { const m = this.of(t).outlooks; m.set(yearTo, { answers: structuredClone(answers), notified: m.get(yearTo)?.notified ?? [] }); }
  async claimOutlook(t: string, yearTo: string, key: string) { const m = this.of(t).outlooks; const cur = m.get(yearTo) ?? { answers: {}, notified: [] }; if (cur.notified.includes(key)) return false; m.set(yearTo, { ...cur, notified: [...cur.notified, key] }); return true; }
  async listDeadlines(t: string) { return structuredClone([...this.of(t).deadlines].map(([key, x]) => ({ key, ...x })).sort((a, b) => a.key.localeCompare(b.key))); }
  async saveDeadline(t: string, key: string, data: BkDeadlineSaved) { const m = this.of(t).deadlines; m.set(key, { data: structuredClone(data), notified: m.get(key)?.notified ?? [] }); }
  async claimDeadline(t: string, key: string, stage: string) { const m = this.of(t).deadlines; const cur = m.get(key) ?? { data: {}, notified: [] }; if (cur.notified.some((x) => x >= stage)) return false; m.set(key, { ...cur, notified: [...cur.notified, stage] }); return true; }
  async claimReturn(t: string, yearTo: string, kind: ReturnKind, stage: number) { const m = this.of(t).returnReminded; const k = `${kind}:${yearTo}`; if ((m.get(k) ?? 0) >= stage) return false; m.set(k, stage); return true; }
}
