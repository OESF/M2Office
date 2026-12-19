/**
 * @file 経費の精算の処理（仕様書 第57章）。経費を入れる・直す・出す、領収書の保管と読み取り、運賃の調べ、確かめと確定、書き出し、
 * アカウントの無い人のスマホの登録、給与で返す額（第57.8.0節）、締め日の知らせ、規程との照らし合わせ、定期の区間。
 *
 * 守ること:
 * - **確定できるのは経費の担当だけ**で、自分の分は確定できない（会社に担当が 1 人しかいないときを除く。第57.7節）。AI は確定しない
 * - アカウントの無い人に見えるのは、スマホを登録してから自分の名前で入った経費だけ（第57.3.1節）
 * - 人事の台帳から読むのは、在籍している人の名前・呼び名・社員番号・アカウントとの結び付け・退職日だけ（第30.4節 H-3 の例外。{@link ExpensePeoplePort}）
 * - 額は推測で埋めない。合計は決まった計算で出す
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import {
  DEFAULT_EXPENSE_CATEGORIES, EXPENSES_EXTENSION_ID, EXPENSE_FARE_SOURCE_LABELS, EXPENSE_LIMITS, EXPENSE_STATUS_LABELS, canUseAgent, expenseMapUrl, expenseRouteAmount,
  type ExpenseCategory, type ExpenseCheckNote, type ExpenseExportFormat, type ExpenseFareResult, type ExpenseFareSource, type ExpenseFlagKind, type ExpenseItem, type ExpenseOutsidePerson, type ExpensePass, type ExpensePerson,
  effectiveTaxTable, expenseNumber, type ExpenseReceipt, type ExpenseRoute, type ExpenseRulesView, type ExpenseStatus, type ExpensesSettings, type TaxRateEntry, type User,
} from '@m2office/shared';
import type { FileStore } from '../files/store.js';
import { renderSheet } from '../files/sheet.js';
import { periodContaining } from '../hr/attendance.js';
import type { HrStore } from '../hr/store.js';
import type { LlmProvider } from '../llm/provider.js';
import { silentLogger, type Logger } from '../log/logger.js';
import type { Repository } from '../repository/types.js';
import type { ResearchProvider } from '../research/provider.js';
import { accountingGap, hasTaxLines, EVENT_COLUMNS, EXPENSE_LIST_COLUMNS, RECEIPT_RECORD_COLUMNS, encodeShiftJis, eventRow, listRows, moneyForwardCsv, receiptFileName, receiptRecordRow, totalsByPerson, yayoiCsv } from './export.js';
import { lookupFare, routeKeyOf, type FareProvider } from './fare.js';
import { invoiceNumberOf, readReceipt, stripPhotoInfo, type ReceiptReading } from './receipt.js';
import { checkPasses, passStations } from './passes.js';
import type { ExpenseDue, ExpensePayrollPort, NextPayroll } from './payroll.js';
import { EXPENSE_RULE_QUERIES, checkRules, expenseRuleText, readExpenseRules, type RuleSection } from './rules.js';
import { enoughPixels, paperVerdict, receiptPixels, scanMarksMissing, scanSince } from './scan.js';
import { EDITABLE, type ExpenseEvent, type ExpenseQuery, type ExpenseStore } from './store.js';

/** 台帳から渡してもらう人（これより多くは受け取らない）。 */
export interface LedgerPerson {
  id: string;
  name: string;
  callName: string;
  code: string;
  email: string;
  userId: string | null;
  leftOn: string | null;
}

/** 人事の台帳から、名前だけを引く口（第57.10節）。 */
export interface ExpensePeoplePort {
  /** 在籍している人と、辞めて間もない人。人事・給与を使わない会社では空。 */
  list(tenantId: string): Promise<LedgerPerson[]>;
}

/** 人事の台帳から {@link ExpensePeoplePort} を作る。事業主は除く。名前と結び付け・退職日のほかは渡さない。 */
export function expensePeopleFrom(hrStore: Pick<HrStore, 'listEmployees'>, repo: Pick<Repository, 'getTenantSettings'>): ExpensePeoplePort {
  return {
    async list(tenantId) {
      if (!(await repo.getTenantSettings(tenantId)).hr.enabled) return [];
      return (await hrStore.listEmployees(tenantId)).filter((e) => e.category !== 'owner' && (e.status === 'active' || e.leftOn))
        .map((e) => ({ id: e.id, name: e.name, callName: e.callName ?? '', code: e.code, email: e.email, userId: e.userId, leftOn: e.leftOn }));
    },
  };
}

/** 処理の部品。 */
export interface ExpenseServiceDeps {
  store: ExpenseStore;
  repo: Repository;
  files: FileStore;
  people: ExpensePeoplePort;
  llmFor: (tenantId: string) => Promise<LlmProvider>;
  researchFor: (tenantId: string) => Promise<ResearchProvider | null>;
  /** 会社が契約した運賃のサービス（第57.6.3節）。段 1 では、つないだサービスはまだ無い */
  fareProviderFor?: (tenantId: string) => Promise<FareProvider | null>;
  /** 消費税の税率の表（法令の表。第15.1.1.1節）。渡さなければ同梱の表 */
  taxTable?: () => Promise<TaxRateEntry[]>;
  /** 給与の予定（第57.8.0節）。渡さなければ、すべて一覧で支払う */
  payroll?: ExpensePayrollPort;
  /** スキャナ保存を使える配備か（クラウド版だけ。第57.9.1節）。渡さなければ使えない */
  scanAvailable?: boolean;
  /** その日が会社の営業日か（スキャナ保存の期限に使う）。渡さなければ、スキャナ保存の期限に営業日を足さない */
  isBusinessDay?: (tenantId: string, day: string) => Promise<boolean>;
  logger?: Logger;
  now?: () => Date;
}

/** アカウントを持つ人。 */
export interface ExpenseUser { tenantId: string; userId: string }
/** 登録したスマホで入れる本人（アカウントなし）。 */
export interface ExpensePhoneActor { tenantId: string; phoneId: string; employeeId: string; name: string; callName: string; since: string; leftOn: string | null }
/** 経費を入れる人。 */
export type ExpenseActor = ExpenseUser | ExpensePhoneActor;

type Fail = { error: string };
const isPhone = (a: ExpenseActor): a is ExpensePhoneActor => 'phoneId' in a;

const JST = 9 * 3_600_000;
const DAY = 86_400_000;
const UNAVAILABLE = '経費の精算は使えません（会社で切っているか、利用範囲の外です）';
const NOT_FOUND = '経費が見つかりません';
const OFFICER_ONLY = '経費の担当だけができます';
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const sha = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
/** 領収書のファイルの置き場の鍵。 */
export const expenseReceiptKey = (id: string) => `expense-receipt-${id}`;
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** QR の印とスマホの鍵の形（24 バイトの乱数を base64url にした 32 字）。 */
export const EXPENSE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;

/**
 * 経費の精算の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。領収書の文はデータとして扱う（不変則 I-6）
 */
export class ExpenseService {
  private readonly log: Logger;
  private readonly now: () => Date;
  /** 調べて返した運賃（会社・区間・片道・出どころごと）。画面が名乗る出どころを確かめるために、手元に覚える。 */
  private readonly found = new Map<string, { source: ExpenseFareSource; note: string }>();

  constructor(readonly deps: ExpenseServiceDeps) {
    this.log = deps.logger ?? silentLogger;
    this.now = deps.now ?? (() => new Date());
  }

  private today(): string { return new Date(this.now().getTime() + JST).toISOString().slice(0, 10); }

  // ---- 使えるか・経費の担当 ---------------------------------------------------------------------

  /** その人が経費の精算を使えるか（会社で入れていて、利用範囲の中）。使えれば会社の設定。 */
  async access(tenantId: string, userId: string): Promise<ExpensesSettings | null> {
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    if (!settings.expenses.enabled) return null;
    const groups = await this.deps.repo.listUserGroupIds(tenantId, userId);
    return canUseAgent(settings.access, EXPENSES_EXTENSION_ID, userId, groups) ? settings.expenses : null;
  }

  /** 経費の担当（決めていなければ会社の管理者）。止めた人は除く。 */
  async officers(tenantId: string): Promise<User[]> {
    const s = (await this.deps.repo.getTenantSettings(tenantId)).expenses;
    const users = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active');
    const chosen = users.filter((u) => s.officerUserIds.includes(u.id));
    return chosen.length > 0 ? chosen : users.filter((u) => u.roles.includes('admin'));
  }

  /** その人が経費の担当か（利用範囲の中に限る）。 */
  async isOfficer(who: ExpenseUser): Promise<boolean> {
    return !!(await this.access(who.tenantId, who.userId)) && (await this.officers(who.tenantId)).some((u) => u.id === who.userId);
  }

  private async settings(a: ExpenseActor): Promise<ExpensesSettings | null> {
    if (!isPhone(a)) return this.access(a.tenantId, a.userId);
    const s = (await this.deps.repo.getTenantSettings(a.tenantId)).expenses;
    return s.enabled ? s : null;
  }

  // ---- 人（第57.3節） --------------------------------------------------------------------------

  /** いま経費を入れられる台帳の人（在籍か、退職から 30 日まで）。 */
  private async ledger(tenantId: string): Promise<LedgerPerson[]> {
    const today = this.today();
    return (await this.deps.people.list(tenantId)).filter((p) => !p.leftOn || addDays(p.leftOn, EXPENSE_LIMITS.afterLeavingDays) >= today);
  }

  /** アカウントを持つ人の ID の集まり（アカウントと、結び付いた台帳の人。同じメールアドレスも同じ人とみなす）。 */
  private async selves(tenantId: string, userId: string): Promise<ExpensePerson[]> {
    const user = await this.deps.repo.findUserById(tenantId, userId);
    if (!user) return [];
    const email = user.email.trim().toLowerCase();
    const linked = (await this.deps.people.list(tenantId)).filter((p) => p.userId === userId || (!p.userId && !!email && p.email.trim().toLowerCase() === email));
    return [{ kind: 'user', id: user.id, name: user.displayName }, ...linked.map((p) => ({ kind: 'employee' as const, id: p.id, name: p.name }))];
  }

  /** アカウントの無い人（台帳の人のうち、使える利用者と結び付かない人）。 */
  private async outside(tenantId: string): Promise<LedgerPerson[]> {
    const users = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active');
    const ids = new Set(users.map((u) => u.id));
    const emails = new Set(users.map((u) => u.email.trim().toLowerCase()));
    return (await this.ledger(tenantId)).filter((p) => !(p.userId && ids.has(p.userId)) && !(p.email && emails.has(p.email.trim().toLowerCase())));
  }

  /**
   * 代わりに入れられる人（ほかの利用者と、アカウントの無い人）。名前だけを返す。
   *
   * @returns 使えない人には `null`
   */
  async people(who: ExpenseUser): Promise<ExpensePerson[] | null> {
    if (!(await this.access(who.tenantId, who.userId))) return null;
    const users = (await this.deps.repo.listUsers(who.tenantId)).filter((u) => u.status === 'active' && u.id !== who.userId);
    const out = await this.outside(who.tenantId);
    return [...users.map((u) => ({ kind: 'user' as const, id: u.id, name: u.displayName })),
      ...out.map((p) => ({ kind: 'employee' as const, id: p.id, name: labelOf(p, out) }))];
  }

  /** 立て替えた人を決める。省けば本人。 */
  private async personOf(a: ExpenseActor, input: unknown): Promise<ExpensePerson | Fail> {
    if (isPhone(a)) return { kind: 'employee', id: a.employeeId, name: a.name };
    const o = input && typeof input === 'object' ? (input as Record<string, unknown>) : null;
    if (!o || (o['kind'] === 'user' && o['id'] === a.userId)) {
      const me = await this.deps.repo.findUserById(a.tenantId, a.userId);
      return me ? { kind: 'user', id: me.id, name: me.displayName } : { error: UNAVAILABLE };
    }
    if (o['kind'] === 'user') {
      const u = await this.deps.repo.findUserById(a.tenantId, String(o['id']));
      return u && u.status === 'active' ? { kind: 'user', id: u.id, name: u.displayName } : { error: '立て替えた人が見つかりません' };
    }
    const p = (await this.outside(a.tenantId)).find((x) => x.id === o['id']);
    return p ? { kind: 'employee', id: p.id, name: p.name } : { error: '立て替えた人が見つかりません（在籍していないか、アカウントを持っています）' };
  }

  // ---- 経費を入れる・直す（第57.4節） -------------------------------------------------------------

  /** その人が触れる経費か。 */
  private async mine(a: ExpenseActor, i: ExpenseItem): Promise<boolean> {
    if (isPhone(a)) return i.person.kind === 'employee' && i.person.id === a.employeeId && i.createdAt >= a.since;
    if (i.enteredBy.kind === 'user' && i.enteredBy.id === a.userId) return true;
    return (await this.selves(a.tenantId, a.userId)).some((p) => p.kind === i.person.kind && p.id === i.person.id);
  }

  private async own(a: ExpenseActor, id: string): Promise<ExpenseItem | null> {
    if (!(await this.settings(a))) return null;
    const i = await this.deps.store.getItem(a.tenantId, id);
    return i && (await this.mine(a, i)) ? i : null;
  }

  /** 自分の経費（代わりに入れたものを含む。新しい順）。 */
  async myItems(a: ExpenseActor, q: { statuses?: ExpenseStatus[]; limit?: number; offset?: number } = {}): Promise<{ items: ExpenseItem[]; total: number } | null> {
    if (!(await this.settings(a))) return null;
    const query: ExpenseQuery = {
      ...q,
      ...(isPhone(a) ? { person: { kind: 'employee', id: a.employeeId }, createdSince: a.since }
        : { mine: { persons: (await this.selves(a.tenantId, a.userId)).map(({ kind, id }) => ({ kind, id })), enteredBy: a.userId } }),
    };
    const [items, total] = await Promise.all([this.deps.store.listItems(a.tenantId, query), this.deps.store.countItems(a.tenantId, query)]);
    return { items, total };
  }

  /** 入れた値を確かめて、経費の項目にする。渡さなかった項目は今のまま。 */
  private apply(base: ExpenseItem, input: Record<string, unknown>, s: ExpensesSettings, a: ExpenseActor): ExpenseItem | Fail {
    const i: ExpenseItem = { ...base };
    if (input['date'] !== undefined) {
      const d = str(input['date'], 10);
      if (d && !isDay(d)) return { error: '日付を正しく入れてください' };
      if (d && d > this.today()) return { error: '先の日付は入れられません' };
      if (d && isPhone(a) && a.leftOn && d > a.leftOn) return { error: '退職日より後の日付は入れられません' };
      i.date = d || null;
    }
    if (input['categoryId'] !== undefined) {
      const c = s.categories.find((x) => x.id === input['categoryId']);
      if (!c) return { error: '費目を選んでください' };
      i.categoryId = c.id;
    }
    if (input['payee'] !== undefined) i.payee = str(input['payee'], EXPENSE_LIMITS.payeeChars);
    if (input['note'] !== undefined) i.note = str(input['note'], EXPENSE_LIMITS.noteChars);
    if (input['attendees'] !== undefined) i.attendees = str(input['attendees'], EXPENSE_LIMITS.attendeesChars);
    if (input['invoiceNumber'] !== undefined) {
      const raw = str(input['invoiceNumber'], 40);
      const n = invoiceNumberOf(raw);
      if (raw && !n) return { error: '登録番号は T と 13 桁の数字で入れてください' };
      i.invoiceNumber = n;
    }
    if (input['route'] !== undefined) {
      const r = input['route'];
      if (r === null) i.route = null;
      else {
        const o = (typeof r === 'object' ? r : {}) as Record<string, unknown>;
        const n = (v: unknown, max: number) => { const x = v === null || v === undefined || v === '' ? null : Number(v); return x !== null && Number.isFinite(x) && x > 0 && x <= max ? x : null; };
        const fare = n(o['oneWay'], 200_000);
        const km = n(o['distanceKm'], 3000);
        const mode = o['mode'] === 'car' ? 'car' : 'transit';
        i.route = {
          from: str(o['from'], EXPENSE_LIMITS.placeChars), to: str(o['to'], EXPENSE_LIMITS.placeChars), via: str(o['via'], EXPENSE_LIMITS.placeChars),
          roundTrip: o['roundTrip'] === true, mode, oneWay: mode === 'transit' && fare !== null ? Math.round(fare) : null,
          distanceKm: mode === 'car' && km !== null ? Math.round(km * 10) / 10 : null,
        };
      }
    }
    if (input['amountSource'] !== undefined) Object.assign(i, this.sourceOf(a.tenantId, base, i, input['amountSource'], s));
    if (input['amount'] !== undefined) {
      if (input['amount'] === null || input['amount'] === '') i.amount = null;
      else {
        const n = Number(input['amount']);
        if (!Number.isInteger(n) || n === 0 || Math.abs(n) > EXPENSE_LIMITS.amountMax) return { error: `額は 1 円から ${EXPENSE_LIMITS.amountMax.toLocaleString('ja-JP')} 円までの整数で入れてください` };
        i.amount = n;
      }
      // 手で直した額が、出どころの額と違えば、出どころを本人の入力に改める
      const expected = i.route ? expenseRouteAmount(i.route, s.carRate) : null;
      if (['provider', 'history', 'ai', 'distance'].includes(i.amountSource) && i.amount !== expected) { i.amountSource = 'manual'; i.sourceNote = ''; }
    } else if (input['route'] !== undefined && i.route) {
      const n = expenseRouteAmount(i.route, s.carRate);
      if (n !== null) i.amount = n;
    }
    if (i.amount !== null && i.amount < 0 && !i.note) return { error: 'マイナスの額には、理由を摘要に書いてください' };
    if (i.amount !== base.amount && i.taxLines.reduce((n, l) => n + l.amount, 0) !== i.amount) i.taxLines = [];
    return i;
  }

  /**
   * 額の出どころを確かめる。担当は出どころを頼りに確かめるので、画面が名乗ったものを信じず、こちらが調べて返した運賃のときだけ認める。
   * 確かめられなければ本人の入力とする。
   */
  private sourceOf(tenantId: string, base: ExpenseItem, i: ExpenseItem, claimed: unknown, s: ExpensesSettings): Pick<ExpenseItem, 'amountSource' | 'sourceNote'> {
    if (claimed === base.amountSource && this.key(base) === this.key(i) && base.route?.oneWay === i.route?.oneWay && base.route?.distanceKm === i.route?.distanceKm) return { amountSource: base.amountSource, sourceNote: base.sourceNote };
    const found = i.route?.oneWay != null ? this.found.get(`${tenantId}|${this.key(i)}|${i.route.oneWay}|${String(claimed)}`) : undefined;
    if (found) return { amountSource: found.source, sourceNote: found.note };
    if (claimed === 'distance' && i.route?.mode === 'car' && i.route.distanceKm !== null && s.carRate > 0) {
      const past = this.found.get(`${tenantId}|${this.key(i)}|${i.route.distanceKm} km|distance`);
      return { amountSource: 'distance', sourceNote: `1 km ${s.carRate} 円${past ? `・${past.note}` : ''}` };
    }
    return { amountSource: 'manual', sourceNote: '' };
  }

  /** 点検の印と、規程・定期の区間と合わない所（第57.5節・第57.5.1節・第57.6.4節）。決まった規則だけで決め、推論は呼ばない。 */
  private async inspect(tenantId: string, i: ExpenseItem, s: ExpensesSettings): Promise<{ flags: ExpenseFlagKind[]; checks: ExpenseCheckNote[] }> {
    const flags = await this.deps.store.duplicates(tenantId, i, this.key(i));
    const transport = s.categories.find((c) => c.id === i.categoryId)?.kind === 'transport';
    if (!i.receipt && !(transport && i.route)) flags.push('no-receipt');
    if (i.receipt?.readAmount != null && i.amount !== null && i.receipt.readAmount !== i.amount) flags.push('amount-differs');
    if (i.amountSource === 'ai') flags.push('estimate');
    if (i.date && addDays(i.date, EXPENSE_LIMITS.oldDays) < this.today()) flags.push('old');
    if (i.amount !== null && i.amount < 0) flags.push('negative');
    const checks = [
      ...checkRules(i, (await this.deps.store.getRules(tenantId)).rules, this.today()),
      ...(i.route ? checkPasses(i.route, i.date, await this.deps.store.getPasses(tenantId, i.person)) : []),
    ].slice(0, 10);
    for (const kind of ['rule', 'pass'] as const) if (checks.some((c) => c.kind === kind)) flags.push(kind);
    return { flags, checks };
  }

  private key(i: ExpenseItem): string | null { return i.route ? routeKeyOf(i.route.from, i.route.to, i.route.mode) : null; }

  private async blank(a: ExpenseActor, person: ExpensePerson, s: ExpensesSettings): Promise<ExpenseItem> {
    const at = this.now().toISOString();
    const by = isPhone(a) ? { kind: 'self' as const, id: a.phoneId, name: a.name }
      : { kind: 'user' as const, id: a.userId, name: (await this.deps.repo.findUserById(a.tenantId, a.userId))?.displayName ?? '' };
    return {
      id: randomUUID(), person, enteredBy: by, date: null, categoryId: s.categories[0]!.id, amount: null, payee: '', note: '', attendees: '', invoiceNumber: '',
      taxLines: [], route: null, amountSource: 'manual', sourceNote: '', status: 'draft', returnReason: '', flags: [], checks: [], receipt: null,
      submittedAt: null, confirmedAt: null, confirmedBy: null, paidAt: null, payMonth: null, exportedAt: null, createdAt: at, updatedAt: at,
    };
  }

  /** アカウントの無い人の 1 日の件数を確かめる。 */
  private async overDaily(a: ExpenseActor): Promise<boolean> {
    if (!isPhone(a)) return false;
    const since = new Date(Date.parse(`${this.today()}T00:00:00+09:00`)).toISOString();
    return (await this.deps.store.countItems(a.tenantId, { person: { kind: 'employee', id: a.employeeId }, createdSince: since })) >= EXPENSE_LIMITS.perPersonDaily;
  }

  private event(a: ExpenseActor, itemId: string, action: string, detail: Record<string, unknown> = {}): ExpenseEvent {
    return { itemId, action, actorKind: isPhone(a) ? 'self' : 'user', actorId: isPhone(a) ? a.phoneId : a.userId, detail, at: this.now().toISOString() };
  }

  /** 経費を 1 件、下書きで入れる。 */
  async add(a: ExpenseActor, input: Record<string, unknown>): Promise<Fail | { item: ExpenseItem }> {
    const s = await this.settings(a);
    if (!s) return { error: UNAVAILABLE };
    if (await this.overDaily(a)) return { error: `1 日に入れられるのは ${EXPENSE_LIMITS.perPersonDaily} 件までです` };
    const person = await this.personOf(a, input['person']);
    if ('error' in person) return person;
    const i = this.apply(await this.blank(a, person, s), input, s, a);
    if ('error' in i) return i;
    Object.assign(i, await this.inspect(a.tenantId, i, s));
    await this.deps.store.createItem(a.tenantId, i, this.key(i));
    await this.deps.store.addEvents(a.tenantId, [this.event(a, i.id, 'create')]);
    return { item: i };
  }

  /** 下書きか差し戻しの経費を直す。 */
  async update(a: ExpenseActor, id: string, input: Record<string, unknown>): Promise<Fail | { item: ExpenseItem }> {
    const s = await this.settings(a);
    const cur = await this.own(a, id);
    if (!s || !cur) return { error: NOT_FOUND };
    if (!EDITABLE.includes(cur.status)) return { error: `${EXPENSE_STATUS_LABELS[cur.status]}の経費は直せません` };
    const i = this.apply(cur, input, s, a);
    if ('error' in i) return i;
    i.updatedAt = this.now().toISOString();
    Object.assign(i, await this.inspect(a.tenantId, i, s));
    if (!(await this.deps.store.updateItem(a.tenantId, i, this.key(i)))) return { error: 'ほかの操作で状態が変わりました。読み直してください' };
    const changed = (['date', 'categoryId', 'amount', 'payee', 'note', 'attendees', 'invoiceNumber', 'route', 'amountSource'] as const)
      .filter((k) => JSON.stringify(cur[k]) !== JSON.stringify(i[k]));
    if (changed.length > 0) {
      await this.deps.store.addEvents(a.tenantId, [this.event(a, id, 'update', { before: Object.fromEntries(changed.map((k) => [k, cur[k]])), after: Object.fromEntries(changed.map((k) => [k, i[k]])) })]);
    }
    return { item: i };
  }

  /** スキャナ保存がいま働いているか（第57.9.1節）。画面が、紙の言葉と見比べの印を出すかに使う。 */
  scanning(s: ExpensesSettings): boolean { return scanSince(s, this.deps.scanAvailable === true) !== null; }

  /** スキャナ保存を使える配備か。 */
  get scanAvailable(): boolean { return this.deps.scanAvailable === true; }

  /** 出していない下書きは削除し、一度出したものは取り下げにする（記録を残すため。第57.4節）。スキャナ保存を使う会社では、画像の付いた下書きも取り下げにして残す。 */
  async remove(a: ExpenseActor, id: string): Promise<Fail | { removed: 'deleted' | 'withdrawn' }> {
    const cur = await this.own(a, id);
    if (!cur) return { error: NOT_FOUND };
    const { store, files } = this.deps;
    const receipts = cur.status === 'draft' && !cur.submittedAt ? await store.receiptIds(a.tenantId, id) : [];
    const keep = receipts.length > 0 && this.scanning((await this.deps.repo.getTenantSettings(a.tenantId)).expenses);
    if (cur.status === 'draft' && !cur.submittedAt && !keep) {
      if (!(await store.deleteDraft(a.tenantId, id))) return { error: 'ほかの操作で状態が変わりました。読み直してください' };
      for (const r of receipts) await files.remove(a.tenantId, expenseReceiptKey(r));
      return { removed: 'deleted' };
    }
    const done = await store.transition(a.tenantId, [id], ['submitted', 'returned', ...(keep ? ['draft' as const] : [])], { status: 'withdrawn', at: this.now().toISOString() });
    if (done.length === 0) return { error: `${EXPENSE_STATUS_LABELS[cur.status]}の経費は取り下げられません` };
    await store.addEvents(a.tenantId, [this.event(a, id, 'withdraw')]);
    return { removed: 'withdrawn' };
  }

  /**
   * 下書きと差し戻しの経費を出す。日付か額の無いものは残す。経費の担当に知らせる。
   *
   * @param opts.matched 紙を持っている人が「紙と同じに写っています」と確かめたか（スキャナ保存を使う会社。第57.9.1節）。確かめなくても出せて、紙を残すことになる
   * @returns `paper` は、スキャナ保存を使う会社だけ。出した領収書ごとに、紙を捨ててよいか
   */
  async submit(a: ExpenseActor, ids: string[], opts: { matched?: boolean } = {}): Promise<Fail | { submitted: number; left: { id: string; reason: string }[]; paper?: { id: string; discard: boolean; reason: string }[] }> {
    const s = await this.settings(a);
    if (!s) return { error: UNAVAILABLE };
    await this.refreshRules(a.tenantId);
    const ready: ExpenseItem[] = [];
    const left: { id: string; reason: string }[] = [];
    for (const id of [...new Set(ids)].slice(0, 500)) {
      const i = await this.own(a, id);
      if (!i || !EDITABLE.includes(i.status)) continue;
      const { flags, checks } = await this.inspect(a.tenantId, i, s);
      const reason = !i.date ? '日付がありません' : i.amount === null ? '額がありません' : flags.includes('no-receipt') && !i.note ? '領収書が無いので、理由を摘要に書いてください' : '';
      if (reason) { left.push({ id, reason }); continue; }
      await this.deps.store.setFlags(a.tenantId, id, flags, checks);
      ready.push(i);
    }
    const done = await this.deps.store.transition(a.tenantId, ready.map((i) => i.id), EDITABLE, { status: 'submitted', at: this.now().toISOString() });
    await this.deps.store.addEvents(a.tenantId, done.map((id) => this.event(a, id, 'submit')));
    if (done.length > 0) {
      const total = ready.filter((i) => done.includes(i.id)).reduce((n, i) => n + (i.amount ?? 0), 0);
      const names = [...new Set(ready.map((i) => i.person.name))];
      await this.notify(a.tenantId, (await this.officers(a.tenantId)).map((u) => u.id).filter((id) => isPhone(a) || id !== a.userId),
        `${names.slice(0, 2).join('さん、')}さん${names.length > 2 ? 'ほか' : ''}の経費 ${done.length} 件が出ました`, `合計 ${total.toLocaleString('ja-JP')} 円。[確かめる](/expenses/review)`);
    }
    const paper = await this.judgePaper(a, s, ready.filter((i) => done.includes(i.id)), opts.matched === true);
    return { submitted: done.length, left, ...(paper ? { paper } : {}) };
  }

  /** 出した領収書の、紙の原本を捨ててよいかを決めて記録する。スキャナ保存を使わない会社では `null`。 */
  private async judgePaper(a: ExpenseActor, s: ExpensesSettings, items: ExpenseItem[], matched: boolean): Promise<{ id: string; discard: boolean; reason: string }[] | null> {
    const since = scanSince(s, this.deps.scanAvailable === true);
    if (!since) return null;
    const out: { id: string; discard: boolean; reason: string }[] = [];
    const days = new Map<string, Promise<boolean>>();
    const isBusinessDay = (day: string) => {
      const hit = days.get(day) ?? (this.deps.isBusinessDay?.(a.tenantId, day) ?? Promise.resolve(false));
      days.set(day, hit);
      return hit;
    };
    for (const i of items) {
      const r = i.receipt;
      if (!r) continue;
      const v = await paperVerdict(r, { date: i.date, matched: matched || r.matchedAt !== null, since, isBusinessDay });
      await this.deps.store.setPaper(a.tenantId, r.id, { paper: v.paper, reason: v.reason, matched: matched && r.matchedAt === null ? { at: this.now().toISOString(), by: isPhone(a) ? a.phoneId : a.userId } : null });
      await this.deps.store.addEvents(a.tenantId, [this.event(a, i.id, 'paper', { receiptId: r.id, sha256: r.sha256, matched: matched || r.matchedAt !== null, paper: v.paper, reason: v.reason })]);
      out.push({ id: i.id, discard: v.paper === 'discard', reason: v.reason });
    }
    return out;
  }

  // ---- 領収書（第57.5節・第57.9節） -----------------------------------------------------------------

  /**
   * 領収書を保管し、読み取って経費にする。画像は、読めなくても必ず残す。
   *
   * @param itemId 付ける経費（撮り直し・後から付けるとき）。省けば 1 枚を 1 件の下書きにする
   */
  async addReceipt(a: ExpenseActor, file: { bytes: Uint8Array; kind: ExpenseReceipt['kind'] }, opts: { itemId?: string; person?: unknown } = {}): Promise<Fail | { item: ExpenseItem; message: string }> {
    const s = await this.settings(a);
    if (!s) return { error: UNAVAILABLE };
    if (file.bytes.length === 0 || file.bytes.length > EXPENSE_LIMITS.receiptBytes) return { error: 'ファイルが大きすぎます（10 MB まで）' };
    let item: ExpenseItem;
    const fresh = !opts.itemId;
    if (opts.itemId) {
      const cur = await this.own(a, opts.itemId);
      if (!cur) return { error: NOT_FOUND };
      if (!EDITABLE.includes(cur.status)) return { error: `${EXPENSE_STATUS_LABELS[cur.status]}の経費の領収書は替えられません` };
      item = cur;
    } else {
      if (await this.overDaily(a)) return { error: `1 日に入れられるのは ${EXPENSE_LIMITS.perPersonDaily} 件までです` };
      const person = await this.personOf(a, opts.person);
      if ('error' in person) return person;
      item = { ...(await this.blank(a, person, s)), categoryId: (s.categories.find((c) => c.kind === 'other') ?? s.categories[0]!).id, amountSource: 'receipt' };
    }
    const bytes = file.kind === 'jpeg' ? stripPhotoInfo(file.bytes) : file.bytes;
    const receipt: ExpenseReceipt = { id: randomUUID(), kind: file.kind, bytes: bytes.length, sha256: sha(bytes), readAmount: null, uploadedAt: this.now().toISOString(), ...receiptPixels(bytes), matchedAt: null, paper: null, paperReason: '' };
    await this.deps.files.put(a.tenantId, expenseReceiptKey(receipt.id), bytes);

    let read: ReceiptReading;
    try {
      const table = await (this.deps.taxTable?.() ?? Promise.resolve(null)).catch(() => null);
      read = await readReceipt(await this.deps.llmFor(a.tenantId), bytes, MIME[file.kind], s.categories, effectiveTaxTable(table));
    } catch (err) {
      this.log.warn('領収書を読み取れませんでした', { tenantId: a.tenantId, err });
      read = { kind: 'unavailable', reason: '領収書を読み取れませんでした。画像は残したので、手で入れてください' };
    }
    const next = this.fill(item, read, s);
    receipt.readAmount = read.kind === 'receipt' ? read.amount : read.kind === 'route' ? read.fare : null;
    next.receipt = receipt;
    next.updatedAt = receipt.uploadedAt;
    Object.assign(next, await this.inspect(a.tenantId, next, s));
    const { store } = this.deps;
    if (fresh) await store.createItem(a.tenantId, next, this.key(next));
    else if (!(await store.updateItem(a.tenantId, next, this.key(next)))) {
      await this.deps.files.remove(a.tenantId, expenseReceiptKey(receipt.id));
      return { error: 'ほかの操作で状態が変わりました。読み直してください' };
    }
    await store.addReceipt(a.tenantId, next.id, receipt, isPhone(a) ? a.phoneId : a.userId);
    await store.addEvents(a.tenantId, [...(fresh ? [this.event(a, next.id, 'create')] : []), this.event(a, next.id, 'receipt', { receiptId: receipt.id, sha256: receipt.sha256, read: read.kind })]);
    const missing = [next.date ? '' : '日付', next.amount === null ? '額' : ''].filter(Boolean);
    const message = read.kind === 'unavailable' ? read.reason : read.kind === 'none' ? '領収書と分かりませんでした。画像は残したので、手で入れてください'
      : missing.length > 0 ? `${missing.join('と')}を読めませんでした。入れてください` : '';
    // 細かさが足りないものは、その場で撮り直せるように伝える
    const small = this.scanning(s) && receipt.kind !== 'pdf' && !enoughPixels(receipt) ? '画像が小さいので、このままだと紙も残すことになります。近づいて撮り直せます' : '';
    return { item: next, message: [message, small].filter(Boolean).join('。') };
  }

  /** 読み取った値を、空いている欄に入れる（本人が入れた値は書き換えない）。 */
  private fill(item: ExpenseItem, read: ReceiptReading, s: ExpensesSettings): ExpenseItem {
    const i = { ...item };
    const day = (d: string | null) => (d && d <= this.today() ? d : null);
    if (read.kind === 'receipt') {
      i.date ??= day(read.date);
      if (i.amount === null && read.amount !== null) { i.amount = read.amount; i.amountSource = 'receipt'; }
      if (i.amount === read.amount) i.taxLines = read.taxLines;
      i.payee ||= read.payee;
      i.invoiceNumber ||= read.invoiceNumber;
      if (read.categoryId && !item.receipt && item.createdAt === item.updatedAt) i.categoryId = read.categoryId;
    } else if (read.kind === 'route') {
      const transport = s.categories.find((c) => c.kind === 'transport');
      if (transport && !i.route) {
        i.categoryId = transport.id;
        i.date ??= day(read.date);
        i.route = { from: read.from, to: read.to, via: read.via, roundTrip: false, mode: 'transit', oneWay: read.fare, distanceKm: null };
        if (i.amount === null && read.fare !== null) { i.amount = read.fare; i.amountSource = 'receipt'; i.sourceNote = '乗換案内の画面'; }
      }
    }
    return i;
  }

  /** 領収書の中身（本人・代わりに入れた人・経費の担当だけ）。 */
  async receiptFile(a: ExpenseActor, receiptId: string): Promise<{ bytes: Uint8Array; kind: ExpenseReceipt['kind'] } | null> {
    if (!(await this.settings(a))) return null;
    const r = await this.deps.store.getReceipt(a.tenantId, receiptId);
    const i = r ? await this.deps.store.getItem(a.tenantId, r.itemId) : null;
    if (!r || !i || !((await this.mine(a, i)) || (!isPhone(a) && (await this.isOfficer(a))))) return null;
    const bytes = await this.deps.files.get(a.tenantId, expenseReceiptKey(r.id));
    return bytes ? { bytes, kind: r.kind } : null;
  }

  // ---- 運賃（第57.6節） ---------------------------------------------------------------------------

  /** 区間の片道の運賃を調べる。分からなければ額は `null`。車（`mode: 'car'`）なら、会社で前に確定した同じ区間の距離を返す（推論は呼ばない。第57.6.2節）。 */
  async fare(a: ExpenseActor, input: { mode?: unknown; from?: unknown; to?: unknown; via?: unknown; date?: unknown; fresh?: unknown }): Promise<Fail | ExpenseFareResult> {
    if (!(await this.settings(a))) return { error: UNAVAILABLE };
    const clean = (v: unknown) => str(v, EXPENSE_LIMITS.placeChars).replace(/[「」]/g, '');
    const [from, to, via] = [clean(input.from), clean(input.to), clean(input.via)];
    if (!from || !to) return { error: '起点と終点を入れてください' };
    if (input.mode === 'car') {
      const key = routeKeyOf(from, to, 'car');
      const past = key ? await this.deps.store.lastDistance(a.tenantId, key) : null;
      const note = past ? `距離は ${past.date} の経費と同じ` : '';
      if (past) this.remember(`${a.tenantId}|${key}|${past.distanceKm} km|distance`, { source: 'distance', note });
      return { oneWay: null, distanceKm: past?.distanceKm ?? null, source: past ? 'history' : 'manual', note, mapUrl: expenseMapUrl({ from, to, mode: 'car' }), message: past ? '' : '前に使った同じ区間が無いので、Google マップで距離を見て入れてください' };
    }
    const provider = await this.deps.fareProviderFor?.(a.tenantId).catch(() => null);
    const research = await this.deps.researchFor(a.tenantId).catch(() => null);
    const r = await lookupFare({ provider: provider ?? null, history: (k) => this.deps.store.lastFare(a.tenantId, k), research },
      { from, to, via, date: str(input.date, 10) }, { fresh: input.fresh === true });
    if (r.oneWay !== null) this.remember(`${a.tenantId}|${routeKeyOf(from, to)}|${r.oneWay}|${r.source}`, { source: r.source, note: r.note });
    return r;
  }

  private remember(key: string, v: { source: ExpenseFareSource; note: string }): void {
    if (this.found.size >= 5000) this.found.delete(this.found.keys().next().value!);
    this.found.set(key, v);
  }

  // ---- 確かめと確定（第57.7節） ---------------------------------------------------------------------

  /** 経費の担当が、会社の経費を探す。担当でなければ `null`。 */
  async search(who: ExpenseUser, q: Omit<ExpenseQuery, 'mine'>): Promise<{ items: ExpenseItem[]; total: number } | null> {
    if (!(await this.isOfficer(who))) return null;
    // 出していない下書きは、本人のものなので担当にも見せない
    const query = { ...q, statuses: (q.statuses ?? (['submitted', 'returned', 'confirmed', 'paid', 'withdrawn'] as ExpenseStatus[])).filter((x) => x !== 'draft') };
    const [items, total] = await Promise.all([this.deps.store.listItems(who.tenantId, query), this.deps.store.countItems(who.tenantId, query)]);
    return { items, total };
  }

  /** 経費 1 件の操作の記録（本人・代わりに入れた人・経費の担当）。 */
  async history(who: ExpenseUser, id: string): Promise<{ action: string; by: string; at: string; detail: Record<string, unknown> }[] | null> {
    const i = await this.deps.store.getItem(who.tenantId, id);
    if (!i || !(await this.access(who.tenantId, who.userId)) || !((await this.mine(who, i)) || (await this.isOfficer(who)))) return null;
    const users = new Map((await this.deps.repo.listUsers(who.tenantId)).map((u) => [u.id, u.displayName]));
    return (await this.deps.store.listEvents(who.tenantId, id))
      .map((e) => ({ action: e.action, at: e.at, detail: e.detail, by: e.actorKind === 'self' ? `${i.person.name}（本人のスマホ）` : users.get(e.actorId) ?? '' }));
  }

  /** 確かめ待ちの経費を確定する（お金の確定。人が押したときだけ呼ぶ）。自分の分は飛ばす。 */
  async confirm(who: ExpenseUser, ids: string[]): Promise<Fail | { confirmed: number; skipped: string }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const selves = await this.selves(who.tenantId, who.userId);
    const admins = (await this.deps.repo.listUsers(who.tenantId)).filter((u) => u.status === 'active' && u.roles.includes('admin'));
    const others = [...(await this.officers(who.tenantId)), ...admins].some((u) => u.id !== who.userId);
    const items = (await Promise.all([...new Set(ids)].slice(0, 1000).map((id) => this.deps.store.getItem(who.tenantId, id)))).filter((i): i is ExpenseItem => !!i);
    const own = items.filter((i) => selves.some((p) => p.kind === i.person.kind && p.id === i.person.id));
    const ok = others ? items.filter((i) => !own.includes(i)) : items;
    const done = await this.move(who, ok.map((i) => i.id), ['submitted'], 'confirmed', 'confirm', !others && own.length > 0 ? { selfConfirmed: true } : {});
    const confirmed = items.filter((i) => done.includes(i.id));
    const pay = await this.payoutPlan(who.tenantId);
    await this.tellPeople(who, confirmed, '経費が確定しました', (list) => (pay && list.some((i) => pay.employeeOf(i.person)) ? `${payText(pay.next)}で返します` : ''));
    return { confirmed: done.length, skipped: others && own.length > 0 ? `あなたの経費 ${own.length} 件は、自分では確定できません。ほかの担当に頼んでください。担当が 1 人なら、管理者が「設定」で担当を足せます` : '' };
  }

  /** 確定を取り消して、確かめ待ちに戻す（精算済みの前だけ）。 */
  async unconfirm(who: ExpenseUser, ids: string[]): Promise<Fail | { count: number }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    return { count: (await this.move(who, ids, ['confirmed'], 'submitted', 'unconfirm')).length };
  }

  /** 理由を添えて差し戻す。 */
  async giveBack(who: ExpenseUser, ids: string[], reason: unknown): Promise<Fail | { count: number }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const why = str(reason, EXPENSE_LIMITS.reasonChars);
    if (!why) return { error: '差し戻す理由を入れてください' };
    const done = await this.move(who, ids, ['submitted'], 'returned', 'return', { reason: why }, why);
    const items = (await Promise.all(done.map((id) => this.deps.store.getItem(who.tenantId, id)))).filter((i): i is ExpenseItem => !!i);
    await this.tellPeople(who, items, '経費が差し戻されました', () => `理由: ${why}`);
    return { count: done.length };
  }

  /** 払い終えた経費を精算済みにする（M2Office は払わない。払ったことの記録）。 */
  async markPaid(who: ExpenseUser, ids: string[]): Promise<Fail | { count: number }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    return { count: (await this.move(who, ids, ['confirmed'], 'paid', 'paid')).length };
  }

  private async move(who: ExpenseUser, ids: string[], from: ExpenseStatus[], status: ExpenseStatus, action: string, detail: Record<string, unknown> = {}, reason?: string): Promise<string[]> {
    const done = await this.deps.store.transition(who.tenantId, [...new Set(ids)].slice(0, 1000), from, { status, at: this.now().toISOString(), by: who.userId, ...(reason ? { reason } : {}) });
    await this.deps.store.addEvents(who.tenantId, done.map((id) => this.event(who, id, action, detail)));
    if (done.length > 0) await this.audit(who, `expenses.${action}`, done.length === 1 ? done[0]! : 'bulk', { count: done.length });
    return done;
  }

  // ---- 知らせと記録 ------------------------------------------------------------------------------

  private async notify(tenantId: string, userIds: string[], title: string, body: string): Promise<void> {
    const { repo } = this.deps;
    for (const userId of [...new Set(userIds)]) {
      const user = await repo.findUserById(tenantId, userId);
      if (!user || user.status !== 'active') continue;
      const prefs = await repo.getUserSettings(tenantId, userId).catch(() => null);
      if (prefs?.notifications.kinds.expense === false) continue;
      await repo.createNotification({ id: randomUUID(), tenantId, userId, kind: 'expense', title: title.slice(0, 120), body: body.slice(0, 400), runId: null, readAt: null, createdAt: this.now().toISOString() });
    }
  }

  /** 立て替えた人（アカウントが無ければ、代わりに入れた人）に、まとめて 1 通で知らせる。 */
  private async tellPeople(who: ExpenseUser, items: ExpenseItem[], title: string, extra: (list: ExpenseItem[]) => string): Promise<void> {
    const ledger = new Map((await this.deps.people.list(who.tenantId)).map((p) => [p.id, p.userId]));
    const groups = new Map<string, ExpenseItem[]>();
    for (const i of items) {
      const to = (i.person.kind === 'user' ? i.person.id : ledger.get(i.person.id)) ?? (i.enteredBy.kind === 'user' ? i.enteredBy.id : null);
      if (to && to !== who.userId) groups.set(to, [...(groups.get(to) ?? []), i]);
    }
    for (const [userId, list] of groups) {
      const total = list.reduce((n, i) => n + (i.amount ?? 0), 0);
      await this.notify(who.tenantId, [userId], `${title}（${list.length} 件）`, [`合計 ${total.toLocaleString('ja-JP')} 円。[経費を開く](/expenses)`, extra(list)].filter(Boolean).join('\n'));
    }
  }

  private async audit(who: ExpenseUser, action: string, targetId: string, detail: Record<string, unknown>): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId: who.tenantId, actorType: 'user', actorId: who.userId, action, targetType: 'expense', targetId, detail, occurredAt: this.now().toISOString(),
    });
  }

  // ---- 給与で返す（第57.8.0節） --------------------------------------------------------------------

  /** 次の給与と、その給与で返す相手かを引く口。給与で返さない会社では `null`。 */
  private async payoutPlan(tenantId: string): Promise<{ next: NextPayroll; employeeOf: (p: ExpensePerson) => string | null } | null> {
    const settings = (await this.deps.repo.getTenantSettings(tenantId)).expenses;
    const next = settings.enabled && settings.payout === 'payroll' ? (await this.deps.payroll?.next(tenantId)) ?? null : null;
    if (!next) return null;
    const ledger = (await this.deps.people.list(tenantId)).filter((p) => !p.leftOn || p.leftOn >= next.start);
    const emails = new Map((await this.deps.repo.listUsers(tenantId)).map((u) => [u.id, u.email.trim().toLowerCase()]));
    return {
      next,
      employeeOf: (p) => {
        if (p.kind === 'employee') return ledger.some((e) => e.id === p.id) ? p.id : null;
        const email = emails.get(p.id);
        const hits = ledger.filter((e) => e.userId === p.id || (!e.userId && !!email && e.email.trim().toLowerCase() === email));
        // 2 人に当たるときは、どちらの給与か決められないので一覧で支払う
        return hits.length === 1 ? hits[0]!.id : null;
      },
    };
  }

  /** 給与で返す、確定した経費を人ごとに合計する。給与の計算のたびに呼ばれる。渡すのは人・額・経費の番号だけ。 */
  async duePayroll(tenantId: string): Promise<ExpenseDue[]> {
    const pay = await this.payoutPlan(tenantId);
    if (!pay) return [];
    const out = new Map<string, ExpenseDue>();
    for (const i of await this.deps.store.listItems(tenantId, { statuses: ['confirmed'], limit: EXPENSE_LIMITS.exportMax })) {
      const employeeId = pay.employeeOf(i.person);
      if (!employeeId || i.amount === null) continue;
      const d = out.get(employeeId) ?? { employeeId, amount: 0, ids: [] };
      d.amount += i.amount;
      d.ids.push(i.id);
      out.set(employeeId, d);
    }
    return [...out.values()];
  }

  /** 確かめる画面に出す返し方。給与で返す経費の ID と、その給与の言葉。給与で返さない会社では `null`。 */
  async payoutOf(tenantId: string, items: ExpenseItem[]): Promise<{ label: string; ids: string[] } | null> {
    const pay = await this.payoutPlan(tenantId);
    return pay ? { label: payText(pay.next), ids: items.filter((i) => pay.employeeOf(i.person)).map((i) => i.id) } : null;
  }

  // ---- 締め日（第57.4節） ------------------------------------------------------------------------

  /** 次の締め日。 */
  async closing(tenantId: string): Promise<string> {
    const { expenses, hr } = await this.deps.repo.getTenantSettings(tenantId);
    return periodContaining(this.today(), expenses.closingDay ?? (hr.enabled ? hr.pay.closingDay : 31)).end;
  }

  /** 締め日が近づいたら、出していない経費がある人に 1 回だけ知らせる。ワーカーが 1 時間ごとに呼び、朝 9 時から送る。 */
  async remind(tenantId: string): Promise<number> {
    if (!(await this.deps.repo.getTenantSettings(tenantId)).expenses.enabled) return 0;
    const closing = await this.closing(tenantId);
    if (new Date(this.now().getTime() + JST).getUTCHours() < 9 || this.today() < addDays(closing, -EXPENSE_LIMITS.remindDays)) return 0;
    if (!(await this.deps.store.claimReminder(tenantId, closing))) return 0;
    const ledger = new Map((await this.deps.people.list(tenantId)).map((p) => [p.id, p.userId]));
    const byUser = new Map<string, ExpenseItem[]>();
    for (const i of await this.deps.store.listItems(tenantId, { statuses: EDITABLE, limit: EXPENSE_LIMITS.exportMax })) {
      const to = i.enteredBy.kind === 'user' ? i.enteredBy.id : ledger.get(i.person.id);
      if (to) byUser.set(to, [...(byUser.get(to) ?? []), i]);
    }
    let sent = 0;
    for (const [userId, list] of byUser) {
      if (!(await this.access(tenantId, userId))) continue;
      await this.notify(tenantId, [userId], `まだ出していない経費が ${list.length} 件あります（締め日は ${Number(closing.slice(5, 7))} 月 ${Number(closing.slice(8))} 日）`, '[経費を開く](/expenses)');
      sent++;
    }
    return sent;
  }

  // ---- 規程（第57.5.1節） ------------------------------------------------------------------------

  /** 経費に関わる社内規程の節（区画の無いものだけ）。 */
  private async ruleSections(tenantId: string): Promise<RuleSection[]> {
    const out = new Map<string, RuleSection>();
    for (const q of EXPENSE_RULE_QUERIES) {
      const { hits } = await this.deps.repo.searchKnowledge(tenantId, q, null, [], { categories: ['rule'], touch: false });
      for (const h of hits) if (!h.oldVersion) out.set(`${h.id}|${h.citation}`, { citation: h.citation, body: h.body.slice(0, 2500) });
    }
    return [...out.values()].sort((a, b) => a.citation.localeCompare(b.citation)).slice(0, 12);
  }

  /**
   * 規程が前に読んだときから変わっていれば、決まりを読み直す。変わっていなければ推論は呼ばない。
   *
   * @param force 変わっていなくても読み直す
   * @remarks 読めなくても経費は出せる。前の決まりを残し、うまくいかなかったことを控える
   */
  async refreshRules(tenantId: string, force = false): Promise<void> {
    const { store, repo } = this.deps;
    try {
      const { categories } = (await repo.getTenantSettings(tenantId)).expenses;
      const sections = await this.ruleSections(tenantId);
      const hash = sha(JSON.stringify([sections, categories.map((c) => [c.id, c.label])]));
      const cur = await store.getRules(tenantId);
      if (!force && cur.hash === hash) return;
      const at = this.now().toISOString();
      try {
        await store.saveRules(tenantId, { rules: await readExpenseRules(await this.deps.llmFor(tenantId), sections, categories), hash, readAt: at, error: '' });
      } catch (err) {
        this.log.warn('経費の規程を読み取れませんでした', { tenantId, err });
        // ハッシュは書かない（次に経費を出すときに、もう一度読む）
        await store.saveRules(tenantId, { ...cur, error: '規程を読み取れませんでした。前に読めた決まりで照らし合わせています' });
      }
    } catch (err) {
      this.log.warn('経費の規程を探せませんでした', { tenantId, err });
    }
  }

  /** 規程から読み取った決まり（経費の担当と管理者だけ）。 */
  async rules(who: ExpenseUser): Promise<ExpenseRulesView | null> {
    if (!(await this.isOfficer(who)) && !(await this.isAdmin(who))) return null;
    const { categories } = (await this.deps.repo.getTenantSettings(who.tenantId)).expenses;
    const s = await this.deps.store.getRules(who.tenantId);
    return { rules: s.rules.map((r) => ({ text: expenseRuleText(r, categories), quote: r.quote, source: r.source })), readAt: s.readAt, error: s.error };
  }

  // ---- 定期の区間（第57.6.4節） -------------------------------------------------------------------

  private self(a: ExpenseActor): { kind: 'user' | 'employee'; id: string } {
    return isPhone(a) ? { kind: 'employee', id: a.employeeId } : { kind: 'user', id: a.userId };
  }

  /** 本人の定期の区間。 */
  async passes(a: ExpenseActor): Promise<ExpensePass[] | null> {
    return (await this.settings(a)) ? this.deps.store.getPasses(a.tenantId, this.self(a)) : null;
  }

  /** 本人の定期の区間を入れ替える。区間が変わって駅の並びが無いものは、推論に並べてもらう。 */
  async savePasses(a: ExpenseActor, input: unknown): Promise<Fail | { passes: ExpensePass[]; message: string }> {
    if (!(await this.settings(a))) return { error: UNAVAILABLE };
    if (!Array.isArray(input) || input.length > EXPENSE_LIMITS.passes) return { error: `定期は ${EXPENSE_LIMITS.passes} つまで入れられます` };
    const passes: ExpensePass[] = [];
    let message = '';
    for (const v of input) {
      const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
      const [from, to, via, until] = [str(o['from'], EXPENSE_LIMITS.placeChars), str(o['to'], EXPENSE_LIMITS.placeChars), str(o['via'], EXPENSE_LIMITS.placeChars), str(o['until'], 10)];
      if (!from || !to) return { error: '定期の起点と終点を入れてください' };
      if (until && !isDay(until)) return { error: '定期の期限を正しく入れてください' };
      const p: ExpensePass = {
        from, to, via, until: until || null,
        stations: (Array.isArray(o['stations']) ? o['stations'] : []).map((x) => str(x, EXPENSE_LIMITS.placeChars)).filter(Boolean).slice(0, EXPENSE_LIMITS.passStations),
      };
      if (p.stations.length === 0) {
        p.stations = await this.deps.llmFor(a.tenantId).then((llm) => passStations(llm, p)).catch((err: unknown) => { this.log.warn('定期の駅を並べられませんでした', { tenantId: a.tenantId, err }); return []; });
        if (p.stations.length === 0) message = '間の駅が分かりませんでした。間の駅を入れると、途中の駅との重なりも示せます';
      }
      passes.push(p);
    }
    await this.deps.store.savePasses(a.tenantId, this.self(a), passes);
    return { passes, message };
  }

  // ---- 会計への書き出し（第57.8.1節） -----------------------------------------------------------------

  /**
   * 確定した経費（精算済みを含む）を、会計に渡す形で書き出す。会計の形のときは、渡した印を付ける。
   *
   * @param input.again 渡したものも含める
   * @returns `notes` は、渡す前に確かめてほしいこと（会計の形で書けない税率の経費は入れず、渡した印も付けない。税率を読めず 10% とみなしたものは数を示す）
   */
  async exportFile(who: ExpenseUser, input: { format?: unknown; from?: unknown; to?: unknown; again?: unknown }): Promise<Fail | { name: string; mime: string; bytes: Uint8Array; count: number; notes?: string[] }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { expenses: s, bookkeeping } = await this.deps.repo.getTenantSettings(who.tenantId);
    const format = String(input.format) as ExpenseExportFormat;
    const [from, to] = [str(input.from, 10), str(input.to, 10)];
    if (!isDay(from) || !isDay(to) || from > to) return { error: '期間を正しく入れてください' };
    if (format === 'archive') return this.archive(who, s, from, to);
    const accounting = format === 'yayoi' || format === 'moneyforward';
    const found = (await this.deps.store.listItems(who.tenantId, {
      statuses: ['confirmed', 'paid'], from, to, limit: EXPENSE_LIMITS.exportMax + 1, ...(accounting && input.again !== true ? { notExported: true } : {}),
    })).reverse();
    if (found.length === 0) return { error: accounting && input.again !== true ? 'この期間に、まだ渡していない確定した経費がありません' : 'この期間に、確定した経費がありません' };
    if (found.length > EXPENSE_LIMITS.exportMax) return { error: `一度に書き出せるのは ${EXPENSE_LIMITS.exportMax.toLocaleString('ja-JP')} 件までです。期間を短くしてください` };
    // 会計の形で書けない税率（食料品の 1%。各社が名前を示すまで）の経費は入れず、渡した印も付けない
    const held = format === 'yayoi' || format === 'moneyforward' ? found.filter((i) => accountingGap(i, format)) : [];
    const items = held.length > 0 ? found.filter((i) => !held.includes(i)) : found;
    const gapRates = [...new Set(held.flatMap((i) => i.taxLines.map((l) => l.rate)).filter((r) => r !== 10 && r !== 8 && r !== 0))].map((r) => `${r}%`).join('・');
    const heldText = `${gapRates} の税率を含む ${held.length} 件は、会計ソフトの税区分の名前がまだ発表されていないため入れていません（${held.slice(0, 5).map((i) => expenseNumber(i.id)).join('・')}${held.length > 5 ? ' ほか' : ''}）。会計ソフトに手で入れるか、M2Office の更新を待ってください`;
    if (items.length === 0) return { error: heldText };
    const guessed = accounting ? items.filter((i) => i.receipt && !hasTaxLines(i)).length : 0;
    // 帳簿づけを使っている会社では、同じ経費が帳簿のファイルにも入る（第58.10節。二重に取り込まないため）
    const inBooks = accounting && bookkeeping.enabled && bookkeeping.startMonth !== null && to.slice(0, 7) >= bookkeeping.startMonth;
    const notes = [...(inBooks ? ['この期間の経費は、帳簿にも入っています。会計ソフトには、帳簿から書き出したファイルとどちらか 1 つだけを取り込んでください'] : []), ...(held.length > 0 ? [heldText] : []), ...(guessed > 0 ? [`領収書から税率を読めなかった ${guessed} 件は、全額を 10% として入れました。食べ物などが混ざっていれば、会計ソフトで直してください`] : [])];
    const period = `${from.replace(/-/g, '')}-${to.replace(/-/g, '')}`;
    const rows = listRows(items, s, { status: (i) => EXPENSE_STATUS_LABELS[i.status], source: (i) => EXPENSE_FARE_SOURCE_LABELS[i.amountSource] });
    let out: { name: string; mime: string; bytes: Uint8Array };
    if (format === 'yayoi') out = { name: `経費_弥生_${period}.csv`, mime: 'text/csv; charset=Shift_JIS', bytes: encodeShiftJis(yayoiCsv(items, s)) };
    else if (format === 'moneyforward') out = { name: `経費_マネーフォワード_${period}.csv`, mime: 'text/csv; charset=Shift_JIS', bytes: encodeShiftJis(moneyForwardCsv(items, s)) };
    else if (format === 'csv') out = { name: `経費_${period}.csv`, mime: 'text/csv; charset=utf-8', bytes: await renderSheet('経費', EXPENSE_LIST_COLUMNS, rows, 'csv') };
    else if (format === 'xlsx') out = { name: `経費_${period}.xlsx`, mime: XLSX, bytes: await renderSheet('経費', EXPENSE_LIST_COLUMNS, rows, 'xlsx') };
    else if (format === 'totals') {
      // 給与で返す人は入れない（一覧で払うと二重になる）
      const pay = await this.payoutPlan(who.tenantId);
      const open = items.filter((i) => i.status === 'confirmed');
      const totals = totalsByPerson(open.filter((i) => !pay?.employeeOf(i.person)));
      if (totals.length === 0) return { error: open.length > 0 && pay ? `この期間に、一覧で支払う経費がありません（${open.length} 件は${payText(pay.next)}で返します）` : 'この期間に、これから払う経費がありません（すべて精算済みです）' };
      out = { name: `経費_人ごとの合計_${period}.xlsx`, mime: XLSX, bytes: await renderSheet('人ごとの合計', ['名前', '件数', '合計'], [...totals.map((t) => [t.name, t.count, t.total]), ['合計', totals.reduce((n, t) => n + t.count, 0), totals.reduce((n, t) => n + t.total, 0)]], 'xlsx') };
    } else if (format === 'zip') {
      if (items.reduce((n, i) => n + (i.receipt?.bytes ?? 0), 0) > EXPENSE_LIMITS.zipBytes) return { error: '領収書が多すぎます。期間を短くしてください' };
      const zip = new JSZip();
      zip.file(`経費_${period}.csv`, await renderSheet('経費', EXPENSE_LIST_COLUMNS, rows, 'csv'));
      const lost: string[] = [];
      for (const i of items) {
        if (!i.receipt) continue;
        const bytes = await this.deps.files.get(who.tenantId, expenseReceiptKey(i.receipt.id));
        if (bytes) zip.file(`領収書/${receiptFileName(i)}`, bytes); else lost.push(receiptFileName(i));
      }
      // 見つからない領収書は、黙って抜かずに書く
      if (lost.length > 0) zip.file('見つからなかった領収書.txt', lost.join('\r\n'));
      out = { name: `経費と領収書_${period}.zip`, mime: 'application/zip', bytes: await zip.generateAsync({ type: 'uint8array' }) };
    } else return { error: '書き出しの形を選んでください' };
    if (accounting) {
      const at = this.now().toISOString();
      await this.deps.store.markExported(who.tenantId, items.map((i) => i.id), at);
      await this.deps.store.addEvents(who.tenantId, items.map((i) => this.event(who, i.id, 'export', { format })));
    }
    await this.audit(who, 'expenses.export', format, { from, to, count: items.length });
    return { ...out, count: items.length, notes };
  }

  /**
   * 領収書の画像と、入れた日時・ハッシュ・直しの記録・見比べた記録を、まとめて 1 つの ZIP にする（会社が M2Office をやめるとき。第57.9.1節）。
   *
   * @remarks 期間は経費を**入れた日**で数える（日付の無い、取り下げたものも漏らさないため）。出していない下書きは本人のものなので入れない
   */
  private async archive(who: ExpenseUser, s: ExpensesSettings, from: string, to: string): Promise<Fail | { name: string; mime: string; bytes: Uint8Array; count: number }> {
    const { store, files, repo } = this.deps;
    const midnight = (d: string) => new Date(`${d}T00:00:00+09:00`).toISOString();
    const items = (await store.listItems(who.tenantId, {
      statuses: ['submitted', 'returned', 'confirmed', 'paid', 'withdrawn'], createdSince: midnight(from), createdBefore: midnight(addDays(to, 1)), limit: EXPENSE_LIMITS.exportMax + 1,
    })).reverse();
    if (items.length === 0) return { error: 'この期間に入れた経費がありません' };
    if (items.length > EXPENSE_LIMITS.exportMax) return { error: `一度に書き出せるのは ${EXPENSE_LIMITS.exportMax.toLocaleString('ja-JP')} 件までです。期間を短くしてください` };
    const ids = items.map((i) => i.id);
    const [records, events, users] = await Promise.all([store.receiptRecords(who.tenantId, ids), store.listEventsOf(who.tenantId, ids), repo.listUsers(who.tenantId)]);
    if (records.reduce((n, r) => n + r.bytes, 0) > EXPENSE_LIMITS.zipBytes) return { error: '領収書が多すぎます。期間を短くしてください' };
    const names = new Map(users.map((u) => [u.id, u.displayName]));
    const byId = new Map(items.map((i) => [i.id, i]));
    // 名簿に無い番号は、アカウントの無い本人のスマホの登録
    const nameOf = (itemId: string) => (id: string) => names.get(id) ?? `${byId.get(itemId)!.person.name}（本人のスマホ）`;
    const zip = new JSZip();
    const lost: string[] = [];
    const rows: (string | number)[][] = [];
    const seen = new Map<string, number>();
    for (const r of records) {
      const n = (seen.get(r.itemId) ?? 0) + 1;
      seen.set(r.itemId, n);
      const name = receiptFileName(byId.get(r.itemId)!, r).replace(/(\.[a-z]+)$/, n > 1 ? `_${n}$1` : '$1');
      const bytes = await files.get(who.tenantId, expenseReceiptKey(r.id));
      if (bytes) zip.file(`領収書/${name}`, bytes); else lost.push(name);
      rows.push(receiptRecordRow(r, name, nameOf(r.itemId)));
    }
    const list = listRows(items, s, { status: (i) => EXPENSE_STATUS_LABELS[i.status], source: (i) => EXPENSE_FARE_SOURCE_LABELS[i.amountSource] });
    // 一覧の最後の列（領収書のファイル）は、撮り直しがあれば最後のものの名前にする
    for (const [n, i] of items.entries()) { const k = seen.get(i.id) ?? 0; if (k > 1) list[n]!.splice(-1, 1, receiptFileName(i).replace(/(\.[a-z]+)$/, `_${k}$1`)); }
    zip.file('経費.csv', await renderSheet('経費', EXPENSE_LIST_COLUMNS, list, 'csv'));
    zip.file('領収書の記録.csv', await renderSheet('領収書の記録', RECEIPT_RECORD_COLUMNS, rows, 'csv'));
    zip.file('操作の記録.csv', await renderSheet('操作の記録', EVENT_COLUMNS, events.map((e) => eventRow(e, e.actorKind === 'system' ? 'M2Office' : nameOf(e.itemId)(e.actorId))), 'csv'));
    if (lost.length > 0) zip.file('見つからなかった領収書.txt', lost.join('\r\n'));
    await this.audit(who, 'expenses.export', 'archive', { from, to, count: items.length, receipts: records.length });
    return { name: `経費の記録_${from.replace(/-/g, '')}-${to.replace(/-/g, '')}.zip`, mime: 'application/zip', bytes: await zip.generateAsync({ type: 'uint8array' }), count: items.length };
  }

  // ---- アカウントの無い人のスマホ（第57.3.1節） ---------------------------------------------------------

  /** アカウントの無い人と、登録の様子。 */
  async outsidePeople(who: ExpenseUser): Promise<ExpenseOutsidePerson[] | null> {
    if (!(await this.access(who.tenantId, who.userId))) return null;
    const people = await this.outside(who.tenantId);
    const phones = await this.deps.store.listPhones(who.tenantId);
    return people.map((p) => {
      const mine = phones.filter((x) => x.employeeId === p.id);
      const live = mine.find((x) => x.registeredAt && !this.idle(x.lastUsedAt));
      const invited = mine.some((x) => !x.registeredAt && x.inviteExpires && x.inviteExpires > this.now().toISOString());
      return { employeeId: p.id, name: p.name, code: people.filter((x) => x.name === p.name).length > 1 ? p.code : '', phone: live ? 'registered' : invited ? 'invited' : 'none', registeredAt: live?.registeredAt ?? null, lastUsedAt: live?.lastUsedAt ?? null };
    });
  }

  private idle(lastUsedAt: string | null): boolean { return !lastUsedAt || Date.parse(lastUsedAt) + EXPENSE_LIMITS.phoneIdleDays * DAY < this.now().getTime(); }

  /** 本人の入力を許し、登録の QR の印を作る（経費を使える社員なら誰でも。Q-529）。経費の担当に知らせる。 */
  async allowPhone(who: ExpenseUser, employeeId: string): Promise<Fail | { token: string; name: string }> {
    if (!(await this.access(who.tenantId, who.userId))) return { error: UNAVAILABLE };
    const p = (await this.outside(who.tenantId)).find((x) => x.id === employeeId);
    if (!p) return { error: '在籍している人が見つかりません（アカウントを持つ人は、自分のアカウントで入れます）' };
    const token = randomBytes(24).toString('base64url');
    const at = this.now();
    await this.deps.store.createPhone(who.tenantId, {
      id: randomUUID(), employeeId, inviteHash: sha(token), inviteExpires: new Date(at.getTime() + EXPENSE_LIMITS.inviteDays * DAY).toISOString(), keyHash: null,
      issuedBy: who.userId, issuedAt: at.toISOString(), registeredAt: null, lastUsedAt: null, revokedAt: null,
    });
    await this.audit(who, 'expenses.allow_phone', employeeId, {});
    const me = await this.deps.repo.findUserById(who.tenantId, who.userId);
    await this.notify(who.tenantId, (await this.officers(who.tenantId)).map((u) => u.id).filter((id) => id !== who.userId),
      `${me?.displayName ?? ''}さんが、${p.name}さんの経費の入力を許しました`, '本人のスマホから、自分の経費だけを入れられます。[一覧を開く](/expenses/people)');
    return { token, name: p.name };
  }

  /** 登録と、まだ使っていない QR を取り消す（その場で効く）。 */
  async revokePhone(who: ExpenseUser, employeeId: string): Promise<Fail | { count: number }> {
    if (!(await this.access(who.tenantId, who.userId))) return { error: UNAVAILABLE };
    const count = await this.deps.store.revokePhones(who.tenantId, employeeId, this.now().toISOString());
    if (count > 0) await this.audit(who, 'expenses.revoke_phone', employeeId, { count });
    return { count };
  }

  /** QR の印でスマホを登録する（1 回だけ）。返す鍵は、呼ぶ側がスクリプトから読めないクッキーに置く。使えなければ `null`。 */
  async registerPhone(tenantId: string, token: string): Promise<{ key: string } | null> {
    if (!EXPENSE_TOKEN_PATTERN.test(token) || !(await this.deps.repo.getTenantSettings(tenantId)).expenses.enabled) return null;
    const key = randomBytes(24).toString('base64url');
    const p = await this.deps.store.registerPhone(tenantId, sha(token), sha(key), this.now().toISOString());
    return p && (await this.phoneActor(tenantId, key)) ? { key } : null;
  }

  /** 鍵から、スマホの本人を引く。取り消した・90 日使わない・辞めて 30 日を過ぎた・アカウントができた人は `null`。 */
  async phoneActor(tenantId: string, key: string): Promise<ExpensePhoneActor | null> {
    if (!EXPENSE_TOKEN_PATTERN.test(key) || !(await this.deps.repo.getTenantSettings(tenantId)).expenses.enabled) return null;
    const p = await this.deps.store.phoneByKey(tenantId, sha(key));
    if (!p?.registeredAt || this.idle(p.lastUsedAt)) return null;
    const e = (await this.outside(tenantId)).find((x) => x.id === p.employeeId);
    if (!e) return null;
    const now = this.now();
    if (now.getTime() - Date.parse(p.lastUsedAt!) > 3_600_000) await this.deps.store.touchPhone(tenantId, p.id, now.toISOString());
    return { tenantId, phoneId: p.id, employeeId: e.id, name: e.name, callName: e.callName, since: p.registeredAt, leftOn: e.leftOn };
  }

  /** スマホのページの初めに出すもの（名前・費目・1 km の額）。会社の設定のほかの値は渡さない。 */
  async phoneHome(a: ExpensePhoneActor): Promise<{ scan: boolean; closing: string; passes: ExpensePass[]; name: string; companyName: string; categories: Omit<ExpenseCategory, 'account'>[]; carRate: number } | null> {
    const settings = await this.deps.repo.getTenantSettings(a.tenantId);
    if (!settings.expenses.enabled) return null;
    return {
      scan: this.scanning(settings.expenses), closing: await this.closing(a.tenantId), passes: await this.deps.store.getPasses(a.tenantId, this.self(a)),
      name: a.name, companyName: settings.company.shortName || settings.company.legalName, carRate: settings.expenses.carRate,
      categories: settings.expenses.categories.map(({ id, label, kind }) => ({ id, label, kind })),
    };
  }

  // ---- 設定と片付け --------------------------------------------------------------------------------

  /** 会社の設定を変える（経費の担当だけ。担当の人は管理者だけが変えられる）。 */
  async updateSettings(who: ExpenseUser, input: Record<string, unknown>): Promise<Fail | { settings: ExpensesSettings }> {
    const { repo } = this.deps;
    if (!(await this.isOfficer(who)) && !(await this.isAdmin(who))) return { error: OFFICER_ONLY };
    const next: ExpensesSettings = { ...(await repo.getTenantSettings(who.tenantId)).expenses };
    if (input['officerUserIds'] !== undefined) {
      if (!(await this.isAdmin(who))) return { error: '経費の担当を変えられるのは、管理者だけです' };
      const active = new Set((await repo.listUsers(who.tenantId)).filter((u) => u.status === 'active').map((u) => u.id));
      next.officerUserIds = (Array.isArray(input['officerUserIds']) ? input['officerUserIds'] : []).map(String).filter((id) => active.has(id)).slice(0, 20);
    }
    if (input['categories'] !== undefined) {
      const list = (Array.isArray(input['categories']) ? input['categories'] : []).slice(0, EXPENSE_LIMITS.categoryMax).flatMap((c) => {
        const o = (c ?? {}) as Record<string, unknown>;
        const label = str(o['label'], 20);
        const account = str(o['account'], EXPENSE_LIMITS.accountChars);
        const id = /^[a-z0-9-]{1,40}$/.test(String(o['id'])) ? String(o['id']) : randomUUID().slice(0, 8);
        const kind = (['transport', 'lodging', 'meal', 'goods', 'other'] as const).find((k) => k === o['kind']) ?? 'other';
        return label && account ? [{ id, label, account, kind }] : [];
      });
      if (new Set(list.map((c) => c.id)).size !== list.length || !list.some((c) => c.kind === 'transport')) return { error: '費目の名前と勘定科目を入れてください（交通費は外せません）' };
      next.categories = list;
    }
    if (input['creditAccount'] !== undefined) {
      const v = str(input['creditAccount'], EXPENSE_LIMITS.accountChars);
      if (!v) return { error: '貸方の科目を入れてください' };
      next.creditAccount = v;
    }
    if (input['smallAmountRule'] !== undefined) next.smallAmountRule = input['smallAmountRule'] === true;
    if (input['carRate'] !== undefined) {
      const n = Number(input['carRate']);
      if (!Number.isFinite(n) || n < 0 || n > 500) return { error: '1 km あたりの額は 0〜500 円で入れてください' };
      next.carRate = Math.round(n * 10) / 10;
    }
    if (input['payout'] !== undefined) next.payout = input['payout'] === 'list' ? 'list' : 'payroll';
    if (input['closingDay'] !== undefined) {
      const n = input['closingDay'] === null ? null : Number(input['closingDay']);
      if (n !== null && (!Number.isInteger(n) || n < 1 || n > 31)) return { error: '締め日は 1〜31 日で入れてください' };
      next.closingDay = n;
    }
    if (input['scan'] !== undefined) {
      const o = (input['scan'] && typeof input['scan'] === 'object' ? input['scan'] : {}) as Record<string, unknown>;
      if (!(await this.isAdmin(who))) return { error: 'スキャナ保存を使うかを決められるのは、管理者だけです' };
      if (o['enabled'] === true && !this.scanAvailable) return { error: 'スキャナ保存は、クラウド版だけで使えます。紙の原本を残してください' };
      const missing = o['enabled'] === true && !next.scan.enabled ? scanMarksMissing(o['marks']) : '';
      if (missing) return { error: missing };
      // 使っている間に同じものが届いても、使い始めた日時は動かさない
      if ((o['enabled'] === true) !== next.scan.enabled) {
        next.scan = o['enabled'] === true ? { enabled: true, since: this.now().toISOString(), by: who.userId } : { enabled: false, since: null, by: null };
        await this.audit(who, next.scan.enabled ? 'expenses.scan_on' : 'expenses.scan_off', 'expenses', next.scan.enabled ? { marks: ['rule', 'readable', 'advisor'] } : {});
      }
    }
    await repo.saveTenantSettings(who.tenantId, 'expenses', next, who.userId);
    await this.audit(who, 'expenses.settings', 'expenses', { keys: Object.keys(input).filter((k) => k in next) });
    return { settings: next };
  }

  /** その人が会社の管理者か。 */
  async isAdmin(who: ExpenseUser): Promise<boolean> {
    const u = await this.deps.repo.findUserById(who.tenantId, who.userId);
    return !!u && u.status === 'active' && u.roles.includes('admin');
  }

  /** 残す期間を過ぎた経費と領収書を消す（確定などは 10 年、出していない下書きは 1 年。第57.9節）。ワーカーが 1 日に 1 回呼ぶ。 */
  async purge(tenantId: string): Promise<number> {
    const { store, files } = this.deps;
    const now = this.now();
    const done = new Date(now);
    done.setUTCFullYear(done.getUTCFullYear() - EXPENSE_LIMITS.keepYears);
    const before = { draft: new Date(now.getTime() - EXPENSE_LIMITS.draftKeepDays * DAY).toISOString(), done: done.toISOString(), keepPhotos: this.scanning((await this.deps.repo.getTenantSettings(tenantId)).expenses) };
    // 使えなくなった登録は、どの入力にも要らない。使わないで切れる日数の 2 倍を過ぎたら消す
    await store.purgePhones(tenantId, new Date(now.getTime() - 2 * EXPENSE_LIMITS.phoneIdleDays * DAY).toISOString());
    // 働いていない人の定期の区間も要らない
    await store.prunePasses(tenantId, [
      ...(await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active').map((u) => `user:${u.id}`), ...(await this.ledger(tenantId)).map((p) => `employee:${p.id}`),
    ]);
    let total = 0;
    for (;;) {
      const ids = await store.expired(tenantId, before);
      const receipts = (await Promise.all(ids.map((id) => store.receiptIds(tenantId, id)))).flat();
      const n = ids.length > 0 ? await store.purge(tenantId, ids) : 0;
      for (const r of receipts) await files.remove(tenantId, expenseReceiptKey(r));
      total += n;
      if (n === 0) return total;
    }
  }

  /** Google マップで区間を開くリンク（第57.6.2節）。 */
  mapUrl(route: Pick<ExpenseRoute, 'from' | 'to' | 'mode'>): string { return expenseMapUrl(route); }
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MIME: Record<ExpenseReceipt['kind'], string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', pdf: 'application/pdf' };

/** 「1 月の給与（2027-01-25 払い）」。 */
const payText = (n: NextPayroll) => `${Number(n.payMonth.slice(5))} 月の給与（${n.payDate} 払い）`;

/** 同じ名前の人がいるときだけ、社員番号を添える。 */
function labelOf(p: LedgerPerson, all: LedgerPerson[]): string {
  return all.filter((x) => x.name === p.name).length > 1 && p.code ? `${p.name}（${p.code}）` : p.name;
}

/** 既定の費目（画面の「既定に戻す」で使う）。 */
export const EXPENSE_DEFAULT_CATEGORIES = DEFAULT_EXPENSE_CATEGORIES;
