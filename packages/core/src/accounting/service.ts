/**
 * @file 会計の処理（仕様書 第58章）。記録と明細の取り込み・仕訳の直し・証憑・点検・月の締め・経営の相談・書き出し。
 *
 * 守ること:
 * - **締めるのは経理の担当だけ**で、人が画面で押す（お金の確定。第58.8節）。秘書と業務のツールは持たない
 * - 見られるのは経理の担当と、担当が許した人だけ。管理者でも、担当でなければ見られない（第58.13節）
 * - 給与から受け取るのは会社の合計だけで、つなぐのは人事の担当だけができる（第58.5節、第30.4節 H-3）
 * - 額と合計は決まったプログラムが作る。AI は科目の案と、相談の読み解きだけを行う（第58.2節）
 * - 締めた月は変えない。直しは、開いている月に足す（データベースの引き金でも止める）
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  BK_LIMITS, BK_NO_TAX, BK_SAMPLE_SOURCE, BK_SOLE_LIMITS, bkSampleNote, bkSoleOf, type BkSoleHistory, type BkSoleSettings, type BkFamilyDeclared, type BkSampleMark, bkDefaultAccounts, bkExtensionOf, bkFiscalStartOf, bkNameOf, type BkForm, EXPENSE_LIMITS, bkEntryNumber, bkFiscalYear, bkIsDebit, bkMonthEnd, bkShiftMonth, bkTaxRuleAt, canUseAgent, effectiveTaxTable, taxRateOn, bkActsAs, bkStandard,
  type BkAccount, type BkAdvice, type BkBankAccount, type BkBankRow, type BkCheck, type BkEntry, type BkExportFormat, type BkLine, type BkMonthResult, type BkNote, type BkPeriod, type BkRule, type BkSection, type BkShare, type BkSlipDraft, type BkStatements,
  BK_SECTION_LABELS, bkNamed, type BkSource, type BkTaxDefault, type BkTaxRecord, type BkTrial, type BkVoucher, type BkWhatIf, type BkWhatIfResult, type AccountingSettings, type TaxRateEntry, type User,
} from '@m2office/shared';
import { isDemoTenantId } from '../demo/rules.js';
import { stripPhotoInfo } from '../expenses/receipt.js';
import type { ExpenseStore } from '../expenses/store.js';
import { readSheet } from '../files/sheet.js';
import type { FileStore } from '../files/store.js';
import { LAW_BOOK } from '../hr/law/index.js';
import type { LawBook } from '../hr/law/types.js';
import type { PayrollStore } from '../hr/payroll-store.js';
import { hrAccess } from '../hr/service.js';
import type { HrStore } from '../hr/store.js';
import type { LlmProvider } from '../llm/provider.js';
import { aiAvailable } from '../llm/unconfigured.js';
import { silentLogger, type Logger } from '../log/logger.js';
import type { Repository } from '../repository/types.js';
import { SALES_LIST_MAX, type SalesDocStore, type StoredDoc } from '../sales-docs/store.js';
import { askAccounts, askLayout, ASK_ROWS, draftSlip, readOpening, readVoucher, type AccountGuess, type VoucherReading } from './ai.js';
import { askAdvice, askWhatIf, buildFacts, parseWhatIf, salesMaterial, shapeOf, whatIfAnswer, whatIfText } from './advice.js';
import { accountOf, costShape, monthRange, monthResults, monthsBetween, trialBalance, whatIf, type Books } from './calc.js';
import { AccountingSole } from './sole.js';
import { shareDrafts, sharePct, shareProblem, shareSourceId } from './shares.js';
import { buildStatements } from './statements.js';
import { checkMonth, recurringOut } from './checks.js';
import { bkByName, accountKey } from './account-import.js';
import { AccountingAccounts } from './account-service.js';
import { briefNumbersOf, type BriefNumbers } from './brief-numbers.js';
import { decisionBooks, partyWords } from './decision-material.js';
import type { DecisionBooksPort } from '../decisions/books.js';
import { AccountingDeadlines } from './deadline-service.js';
import { addDays, type DeadlineNotice } from './deadlines.js';
import { OwnerDeadlines } from './owner-deadline-service.js';
import { AccountingClosing, type ClosingBooks, type ClosingDeps } from './closing-service.js';
import { AccountingOutlook } from './outlook-service.js';
import { matchLoan, type CashInput } from './cash.js';
import { AccountingParties } from './parties-service.js';
import { AccountingCash, accountingLoanKey } from './cash-service.js';
import { OwnerOutlook } from './owner-outlook-service.js';
import { solePlans } from './sole-plans.js';
import { AccountingBank } from './bank-service.js';
import { AccountingBudget } from './budget-service.js';
import { AccountingMoves } from './moves.js';
import { AccountingRentals } from './rentals-service.js';
import { AccountingUnits } from './units-service.js';
import { AccountingTax, type TaxInput } from './tax-service.js';
import type { PageFetcher } from '../competitors/fetcher.js';
import type { ReturnDeps } from './returns/common.js';
import { CorporateReturns } from './returns/corporate-service.js';
import { IncomeReturns } from './returns/income-service.js';
import { PriorBooks } from './prior-books-service.js';
import { partyId } from './returns/corporate-details.js';
import { AccountingReturns } from './returns/service.js';
import { buildExport, type ExportInput } from './export.js';
import { ledgerRows } from './ledger.js';
import { accountLines, BK_FEE_BY_HAND, expenseDraft, feeLines, invoiceDrafts, isNear, line, matchBank, matchedLines, payrollDraft, payrollTotals, personRef, taxFor, taxedLine, type Draft, type Matched, type OpenItem, type RateShare } from './posting.js';
import { detectLayout, layoutWorks, partyKey, readStatement, sameParty } from './statement.js';
import { AccountingRefused, type AccountingStore, type EntryQuery } from './store.js';

/** 処理の部品。 */
export interface AccountingServiceDeps {
  store: AccountingStore;
  repo: Repository;
  files: FileStore;
  expenses: Pick<ExpenseStore, 'listItems'>;
  payroll: Pick<PayrollStore, 'listRuns' | 'listSlips'>;
  employees: Pick<HrStore, 'listEmployees'>;
  sales: Pick<SalesDocStore, 'listDocs' | 'listOrders'>;
  llmFor: (tenantId: string) => Promise<LlmProvider>;
  taxTable?: () => Promise<TaxRateEntry[]>;
  /** 給与の法令の表（法人にしたときの比べの、社会保険料の率。第61.22.8節）。無ければ、本体の表 */
  lawBook?: LawBook;
  /** 在庫管理から、その日の終わりの在庫の額を出す口（決算の棚卸の目安。`stockValueFrom`） */
  stockValue?: ClosingDeps['stockValue'];
  /** 顧客の台帳の、名前と読み（入金の名前を見分ける手がかりと、相手ごとの内訳のまとめ。第58.31.7節・第58.31.9節）。顧客管理を使っていなければ空 */
  customers?: (tenantId: string) => Promise<{ name: string; kana: string }[]>;
  /** 税の質問の根拠にする、国税庁のページを読む口（第58.22.4節）。外に読みに行かない会社では `null` */
  taxPagesFor?: (tenantId: string) => PageFetcher | null;
  logger?: Logger;
  now?: () => Date;
}

/** 使う人。 */
export interface BkUser { tenantId: string; userId: string }
type Fail = { error: string };

/** その人にできること。`officer` は経理の担当、`viewer` は試算表と経営の相談を見るだけ、`admin` は担当を決めるだけ、`hr` は給与をつなぐだけ。 */
export interface BkRoles {
  officer: boolean; viewer: boolean; admin: boolean; hr: boolean;
  /** 会社の事業の形態（会計か、個人事業会計か。第61.3節）。画面の場所と、出す部分を分ける */
  form: BkForm;
}

/** 帳簿の様子（1 回の処理の間に使う）。 */
interface Ctx {
  tenantId: string;
  settings: AccountingSettings;
  /** 事業の形態（第61.3節）。個人事業では年度が 1 月から */
  form: BkForm;
  fiscalStartMonth: number;
  companyName: string;
  /** 見本の帳簿の印（第58.29節）。本物の帳簿では `null` */
  sample: BkSampleMark | null;
  accounts: BkAccount[];
  periods: BkPeriod[];
  banks: BkBankAccount[];
  start: string;
  startDay: string;
  /** 次に締める月 */
  open: string;
  taxable: boolean;
  table: TaxRateEntry[];
}

const JST = 9 * 3_600_000;
const DAY = 86_400_000;
const UNAVAILABLE = '会計は使えません（会社で切っているか、利用範囲の外です）';
const OFFICER_ONLY = '経理の担当だけができます';
const VIEW_ONLY = '帳簿を見られるのは、経理の担当と、担当が許した人だけです';
/** 見本の帳簿の間、書き出しと PDF に出す会社名（第58.29節）。 */
const SAMPLE_COMPANY = '見本の帳簿（架空の会社）';
const NO_START = '先に「設定」で、帳簿を付け始める月を決めてください';
/** 個人事業会計で、まだ作っていない部分（第61.18節の段 3）。法人の計算を個人事業に当てない */
const SOLE_LATER = '個人事業会計では、税の見込みと税の質問はまだ使えません。これから作ります。所得税の確定申告は、画面の「確定申告」で作れます';
const NOT_FOUND = '仕訳が見つかりません';
/** 差し引かれた振込の手数料を入れる科目。 */
const feeAccount = (accounts: BkAccount[]): BkAccount => accounts.find((a) => a.id === 'fee') ?? accounts.find((a) => a.role === 'misc')!;
/** AI に尋ねられなかった行の印。次の取り込みで、もう一度尋ねる。 */
const AI_FAILED = 'AI に尋ねられませんでした';
/** 帳簿を付け始める前の請求書のうち、入金を自動でつなぐもの（支払期限が、始めの日のこの日数前より後）。 */
const EARLY_DAYS = 31;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;
const sumDebit = (lines: BkLine[]) => lines.filter((l) => l.side === 'debit').reduce((n, l) => n + l.amount, 0);
const signed = (l: BkLine) => (l.side === 'debit' ? l.amount : -l.amount);
const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
const TAXES: BkTaxDefault[] = ['none', 'standard', 'food', 'news', 'exempt', 'export'];

/** 付け始める前の年の、月ごとの売上と仕入（第61.22.4節）。形が違えば残さない。 */
function historyOf(v: unknown): BkSoleHistory | null {
  const p = obj(v);
  const twelve = (x: unknown) => (Array.isArray(x) && x.length === 12 && x.every((n) => Number.isSafeInteger(n) && Math.abs(n as number) <= BK_LIMITS.amountMax) ? x as number[] : null);
  const [year, sales, purchase, misc] = [Number(p['year']), twelve(p['sales']), twelve(p['purchase']), Number(p['misc'] ?? 0)];
  return Number.isInteger(year) && year > 2000 && year < 2100 && sales && purchase && Number.isSafeInteger(misc) ? { year, sales, purchase, misc } : null;
}

/** 個人事業の設定（青色か白色か・届け出た専従者給与）を、読める形だけ受け取る。渡さなかった項目は、いまの値のまま。 */
export function readSole(v: unknown, cur: BkSoleSettings): BkSoleSettings | Fail {
  const p = obj(v);
  const filing = p['filing'] === undefined ? cur.filing : p['filing'] === 'white' ? 'white' : p['filing'] === 'blue' ? 'blue' : null;
  if (!filing) return { error: '青色申告か白色申告かを選んでください' };
  const history = p['history'] === undefined ? cur.history ?? null : historyOf(p['history']);
  const kept = history ? { history } : {};
  if (p['family'] === undefined) return { filing, family: cur.family, ...kept };
  if (!Array.isArray(p['family']) || p['family'].length > BK_SOLE_LIMITS.familyMax) return { error: `家族の従業員は ${BK_SOLE_LIMITS.familyMax} 人までです` };
  const yenOf = (x: unknown) => { const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x.replace(/[,，円\s]/g, '')) : 0; return Number.isSafeInteger(n) && n >= 0 && n <= BK_LIMITS.amountMax ? n : null; };
  const family: BkFamilyDeclared[] = [];
  for (const x of p['family'].map(obj)) {
    const name = str(x['name'], BK_SOLE_LIMITS.nameChars);
    const [monthly, bonus] = [yenOf(x['monthly']), yenOf(x['bonus'])];
    if (!name) return { error: '家族の従業員の名前を入れてください' };
    if (monthly === null || bonus === null) return { error: `${name}さんの給与の額を、0 以上の円で入れてください` };
    family.push({ name, relation: str(x['relation'], BK_SOLE_LIMITS.relationChars), monthly, bonus });
  }
  return { filing, family, ...kept };
}
const VOUCHER_MIME: Record<BkVoucher['kind'], string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', pdf: 'application/pdf' };
/** 証憑のファイルの置き場の鍵。 */
export const accountingVoucherKey = (id: string) => `accounting-voucher-${id}`;

/** 消し込みの印ごとの、差し引きの額。 */
function refNets(lines: BkLine[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) if (l.ref) out.set(l.ref, (out.get(l.ref) ?? 0) + signed(l));
  return out;
}

const sameNets = (a: Map<string, number>, b: Map<string, number>): boolean => [...new Set([...a.keys(), ...b.keys()])].every((k) => (a.get(k) ?? 0) === (b.get(k) ?? 0));

/** 仕訳の行を、科目・消費税・印ごとにまとめた、`want` と `have` の差の行。 */
export function diffLines(want: BkLine[], have: BkLine[]): BkLine[] {
  const map = new Map<string, { line: BkLine; amount: number; tax: number }>();
  for (const [list, k] of [[want, 1], [have, -1]] as const) {
    for (const l of list) {
      const key = [l.accountId, l.ref, l.tax.kind, l.tax.rate, l.tax.deduct].join('|');
      const x = map.get(key) ?? { line: l, amount: 0, tax: 0 };
      x.amount += k * signed(l);
      x.tax += k * (l.side === 'debit' ? l.taxAmount : -l.taxAmount);
      map.set(key, x);
    }
  }
  return [...map.values()].flatMap((x) => line('debit', x.line.accountId, x.amount, { tax: x.line.tax, taxAmount: Math.min(Math.abs(x.tax), Math.abs(x.amount)), ref: x.line.ref }));
}

/**
 * 会計の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。明細・証憑の文はデータとして扱う（不変則 I-6）
 */
export class AccountingService {
  /** 決算（第58.18節）。 */
  readonly closing: AccountingClosing;
  /** 申告（第58.19節）。 */
  readonly returns: AccountingReturns;
  readonly corporate: CorporateReturns;
  /** 個人事業の決算書と確かめ（第61.7〜61.10節）。 */
  readonly sole: AccountingSole;
  /** 個人事業主の所得税の確定申告（第61.11節）。事業主本人の区画 */
  readonly income: IncomeReturns;
  /** 前の年の決算書を帳簿に入れる処理（第61.22.4節） */
  readonly prior: PriorBooks;
  /** 年度の見込みと、特例の比べ（第58.21節）。 */
  readonly outlook: AccountingOutlook;
  /** お金の予定と、借入の返済の予定表（第58.31節）。 */
  readonly cash: AccountingCash;
  /** 遅れている入金・毎月の仕訳・相手ごとの内訳（第58.31.7節〜第58.31.9節）。 */
  readonly parties: AccountingParties;
  /** 部門（第58.31.6節） */
  readonly units: AccountingUnits;
  readonly rentals: AccountingRentals;
  /** 予算（第58.31.5節） */
  readonly budget: AccountingBudget;
  /** 銀行に出す資料（第58.31.10節） */
  readonly bank: AccountingBank;
  /** 選んだ打ち手の振り返り（第58.31.10節） */
  readonly moves: AccountingMoves;
  /** 税の質問への答え（第58.22節）。 */
  readonly tax: AccountingTax;
  /** 届出と申告の期限（第58.23節）。 */
  readonly deadlines: AccountingDeadlines;
  /** 個人事業の、事業主の期限（第61.12節） */
  /** 個人事業の期限のうち、事業主のもの（区画を見られる人だけ） */
  readonly ownerDeadlines: OwnerDeadlines;
  /** 事業主の、税と保険料の見込み（第61.22.6節） */
  readonly ownerOutlook: OwnerOutlook;
  /** 科目の一覧の読み込み（第58.24節）。 */
  readonly accounts: AccountingAccounts;
  /** 意思決定支援へ会社の数字を渡す口（第58.25節） */
  readonly decisionBooks: DecisionBooksPort;
  private readonly log: Logger;
  private readonly now: () => Date;
  /** 同じ会社の取り込みを、1 つずつにする。 */
  private readonly running = new Map<string, Promise<{ added: number; message: string }>>();

  constructor(readonly deps: AccountingServiceDeps) {
    this.log = deps.logger ?? silentLogger;
    this.now = deps.now ?? (() => new Date());
    const officerOpen = async (who: BkUser): Promise<Ctx | Fail> => ((await this.isOfficer(who)) ? (await this.load(who.tenantId)) ?? { error: NO_START } : { error: OFFICER_ONLY });
    const viewerOpen = async (who: BkUser): Promise<Ctx | Fail> => ((await this.canView(who)) ? (await this.load(who.tenantId)) ?? { error: NO_START } : { error: VIEW_ONLY });
    // 法人税の申告・税の見込みと質問は、法人の決まりで計算する。個人事業では、作るまで止める（第61.18節）。
    // 決算・消費税の申告・期限は、個人事業の違い（項目・償却の方法・期限）を中で分ける
    const corporateOnly = (o: (who: BkUser) => Promise<Ctx | Fail>) => async (who: BkUser): Promise<Ctx | Fail> => {
      const c = await o(who);
      return 'error' in c || c.form !== 'sole' ? c : { error: SOLE_LATER };
    };
    const open: ClosingDeps['open'] = officerOpen;
    const record: ClosingDeps['record'] = async (who, action, detail) => { await this.event(who, action, '', detail); await this.audit(who, action, String(detail['year'] ?? detail['id'] ?? ''), detail); };
    this.closing = new AccountingClosing({
      store: deps.store, llmFor: deps.llmFor, stockValue: deps.stockValue, now: this.now, log: this.log, open, record,
      books: async (c, to) => ({ accounts: c.accounts, totals: await deps.store.monthTotals(c.tenantId, bkMonthEnd(to)), settings: { ...c.settings, fiscalStartMonth: c.fiscalStartMonth } }),
    });
    const returnDeps: ReturnDeps = {
      store: deps.store, closing: this.closing, now: this.now, open, record, cashAccounts: (c) => this.cashAccounts(c),
      company: async (tenantId) => {
        const c = (await deps.repo.getTenantSettings(tenantId)).company;
        // 個人事業では、会社の名前は店の名前のことがある。申告書に書くのは本人の名前なので、必ず聞く
        return { taxOffice: '', etaxId: '', corporateNumber: c.invoiceRegistrationNumber.replace(/\D/g, ''), name: c.businessForm === 'sole' ? '' : c.legalName || c.shortName, nameKana: '', postalCode: c.postalCode, address: c.address, phone: c.phone, representative: '', representativeKana: '', refund: null };
      },
      parties: (tenantId) => this.knownParties(tenantId), headcounts: (tenantId) => this.headcounts(tenantId),
      shop: async (tenantId) => { const c = (await deps.repo.getTenantSettings(tenantId)).company; return c.legalName || c.shortName; },
    };
    this.returns = new AccountingReturns(returnDeps);
    this.corporate = new CorporateReturns({ ...returnDeps, open: corporateOnly(officerOpen) });
    this.sole = new AccountingSole({
      store: deps.store, closing: this.closing, now: this.now, record,
      open: async (who) => { const c = await officerOpen(who); return 'error' in c || c.form === 'sole' ? c : { error: '個人事業会計で使います' }; },
    });
    this.rentals = new AccountingRentals({
      store: deps.store, sole: this.sole, llmFor: deps.llmFor, log: this.log, record, notes: async (c) => (await this.about(c as Ctx)).notes,
      open: async (who) => { const c = await officerOpen(who); return 'error' in c || c.form === 'sole' ? c : { error: '個人事業会計で使います' }; },
      noted: (who, action, entryId, detail) => this.event(who, action, entryId, detail),
    });
    this.prior = new PriorBooks({
      store: deps.store, company: returnDeps.company, closing: this.closing, llmFor: deps.llmFor, log: this.log, open: officerOpen, saveOpening: (who, rows) => this.saveOpening(who, rows),
      saveHistory: async (who, history) => { const r = await this.updateSettings(who, { sole: { history } }); return 'error' in r ? r : { ok: true }; },
    });
    this.income = new IncomeReturns({
      ...returnDeps, sole: this.sole, prior: this.prior, llmFor: deps.llmFor, log: this.log,
      books: async (tenantId) => { const c = await this.load(tenantId); return !c ? { error: NO_START } : c.form === 'sole' ? c : { error: '個人事業会計で使います' }; },
      person: async (who) => { const u = (await this.access(who.tenantId, who.userId)) ? await deps.repo.findUserById(who.tenantId, who.userId) : null; return u?.status === 'active' ? { admin: u.roles.includes('admin') } : null; },
      people: async (tenantId) => (await deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active').map((u) => ({ id: u.id, name: u.displayName || u.email })),
    });
    this.outlook = new AccountingOutlook({
      store: deps.store, closing: this.closing, now: this.now, llmFor: deps.llmFor, cashAccounts: (c) => this.cashAccounts(c),
      open: corporateOnly(viewerOpen), openSole: async (who) => ((await this.form(who.tenantId)) === 'sole' ? viewerOpen(who) : null),
    });
    this.ownerOutlook = new OwnerOutlook({ store: deps.store, closing: this.closing, income: this.income, cashAccounts: (c) => this.cashAccounts(c), llmFor: deps.llmFor, record, now: this.now, log: this.log, lawBook: deps.lawBook ?? LAW_BOOK, region: async (tenantId) => (await deps.store.getFiler(tenantId))?.address || (await deps.repo.getTenantSettings(tenantId)).company.address });
    this.ownerDeadlines = new OwnerDeadlines({
      store: deps.store, income: this.income, sole: this.sole, outlook: this.ownerOutlook, now: this.now, record,
      admins: async (tenantId) => (await deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active' && u.roles.includes('admin')).map((u) => u.id),
    });
    this.deadlines = new AccountingDeadlines({
      store: deps.store, closing: this.closing, outlook: this.outlook, returns: this.returns, corporate: this.corporate, now: this.now, log: this.log, record, isOfficer: (who) => this.isOfficer(who),
      open: viewerOpen, owner: this.ownerDeadlines, isSole: async (tenantId) => (await this.form(tenantId)) === 'sole',
      changeRule: async (who, from, rule) => {
        const cur = (await deps.repo.getTenantSettings(who.tenantId)).accounting;
        const taxRuleChanges = [...(cur.taxRuleChanges ?? []).filter((x) => x.from !== from), ...(rule ? [{ from, rule }] : [])];
        await deps.repo.saveTenantSettings(who.tenantId, 'accounting', { ...cur, taxRuleChanges }, who.userId);
      },
    });
    this.cash = new AccountingCash({
      store: deps.store, files: deps.files, outlook: this.outlook, deadlines: this.deadlines, owner: this.ownerOutlook, returns: this.returns, corporate: this.corporate, open: viewerOpen, officerOpen, record,
      cashAccounts: (c) => this.cashAccounts(c), sync: (tenantId) => this.sync(tenantId), llmFor: deps.llmFor, now: this.now, log: this.log, records: (c) => this.cashRecords(c as Ctx),
    });
    this.parties = new AccountingParties({
      store: deps.store, now: this.now, log: this.log, llmFor: deps.llmFor, record, officerOpen, books: (c, to) => this.books(c as Ctx, to),
      records: async (c) => { const r = await this.cashRecords(c as Ctx); return { open: await this.linkable(c as Ctx, r.open), invoices: r.invoices }; },
      customers: (c) => this.customers(c as Ctx), aliases: (c) => this.aliases(c as Ctx),
      addresses: async (tenantId) => (await this.docs(tenantId)).filter((d) => d.party.email.trim()).sort((x, y) => y.createdAt.localeCompare(x.createdAt)).map((d) => ({ party: d.party.name, person: d.party.person, email: d.party.email.trim() })),
    });
    this.units = new AccountingUnits({
      store: deps.store, officerOpen, viewerOpen, record, noted: (who, entryId, detail) => this.event(who, 'unit_mark', entryId, detail),
      people: async (tenantId) => (await deps.employees.listEmployees(tenantId)).map((e) => ({ id: e.id, userId: e.userId ?? null, department: e.department ?? '', category: e.category, active: e.status === 'active' })),
      sellers: async (c) => {
        const [docs, orders] = await Promise.all([this.docs(c.tenantId), deps.sales.listOrders(c.tenantId, { limit: SALES_LIST_MAX })]);
        const by = new Map(orders.map((o) => [o.id, o.createdBy]));
        return new Map(docs.filter((d) => d.kind === 'invoice').map((d) => [d.id, [d.orderId ? by.get(d.orderId) ?? '' : '', d.createdBy].filter(Boolean)]));
      },
      // 人事の担当が許した会社だけ。明細は、部門の合計を出す関数の中だけで使う（第58.31.6節）
      payroll: async (c) => (!c.settings.payroll.linked || !c.settings.payroll.units || ((c as Ctx).sample && !isDemoTenantId(c.tenantId)) ? null
        : (await deps.payroll.listRuns(c.tenantId)).filter((r) => r.status === 'confirmed' || r.status === 'paid').map((run) => ({ run, slips: () => deps.payroll.listSlips(c.tenantId, run.id) }))),
    });
    this.budget = new AccountingBudget({
      store: deps.store, units: this.units, open: viewerOpen, record, llmFor: deps.llmFor, now: this.now, books: (c, to) => this.books(c as Ctx, to),
      plans: async (c, yearTo) => (c.form === 'sole' ? solePlans(await deps.store.listCash(c.tenantId)) : this.outlook.plansOf(c.tenantId, yearTo)),
    });
    const resultsOf = (c: ClosingBooks, books: Books, from: string, to: string) => monthResults(books, monthsBetween(from, to), new Set(c.periods.map((p) => p.month)), this.cashAccounts(c as Ctx));
    this.moves = new AccountingMoves({
      store: deps.store, open: viewerOpen, record, now: this.now, books: (c, to) => this.books(c as Ctx, to), results: (c, books, month) => resultsOf(c, books, c.start, month), readMonth: (c) => this.readMonth(c as Ctx).month,
      llmFor: deps.llmFor, log: this.log,
    });
    this.bank = new AccountingBank({
      store: deps.store, cash: this.cash, open: viewerOpen, record, llmFor: deps.llmFor, now: this.now, log: this.log, books: (c, to) => this.books(c as Ctx, to), results: resultsOf,
      statements: (c, from, to) => this.statementsOf(c as Ctx, from, to),
      company: async (tenantId) => { const { legalName, shortName, address, phone } = (await deps.repo.getTenantSettings(tenantId)).company; return { name: legalName || shortName, address, phone }; },
      budget: async (who, yearTo) => {
        const r = await this.budget.show(who, yearTo);
        const last = 'error' in r ? undefined : r.budget.versions.reduce((n, v) => Math.max(n, v.version), 0);
        if ('error' in r || !last) return null;
        // 直している途中の下書きは、銀行に出さない
        const decided = r.budget.budget?.version === last ? r : await this.budget.show(who, yearTo, last);
        return 'error' in decided ? null : decided.budget;
      },
      material: async (c) => {
        const r = this.readMonth(c as Ctx);
        if (!r.closed) return null;
        const m = await this.material(c as Ctx, r.month);
        return { facts: m.facts, sales: m.input.material, shape: m.shape };
      },
      ownFacts: (c) => this.ownFacts(c as Ctx, this.readMonth(c as Ctx).month),
      about: async (tenantId) => (await deps.repo.searchKnowledge(tenantId, '会社の概要 事業の内容 商品 サービス お客様 強み 沿革', null, [], { touch: false })).hits.slice(0, 6).map((h) => `${h.citation}\n${h.body.slice(0, 1_500)}`),
    });
    this.decisionBooks = decisionBooks({
      canView: (who) => this.canView(who), llmFor: deps.llmFor, log: this.log,
      viewers: async (tenantId) => {
        const { viewerUserIds } = (await deps.repo.getTenantSettings(tenantId)).accounting;
        const ids = [...new Set([...(await this.officers(tenantId)).map((u) => u.id), ...viewerUserIds])];
        const ok = await Promise.all(ids.map((userId) => this.canView({ tenantId, userId })));
        return ids.filter((_, n) => ok[n]);
      },
      open: async (tenantId) => {
        const c = await this.load(tenantId);
        const r = c ? this.readMonth(c) : null;
        if (!c || !r?.closed) return null;
        const m = await this.material(c, r.month);
        // 税の見込みは法人の計算なので、個人事業では渡さない（第61.18節）
        const outlook = [...(c.form === 'sole' ? [] : await this.outlook.facts(c).catch(() => [])), ...await this.cash.facts(c).catch(() => []), ...await this.ownFacts(c, r.month)].map((f) => f.text);
        return { month: r.month, sample: !!c.sample, facts: m.facts, sales: m.input.material, results: m.input.results, shape: m.shape, cash: m.cash, outlook };
      },
      months: async (tenantId) => {
        const c = await this.load(tenantId);
        const r = c ? this.readMonth(c) : null;
        if (!c || !r?.closed) return [];
        const books = await this.books(c, r.month);
        return monthResults(books, monthsBetween(c.start, r.month), new Set(c.periods.map((p) => p.month)), this.cashAccounts(c)).filter((m) => m.closed)
          .map((m) => ({ month: m.month, sales: m.sales, gross: m.gross, operating: m.operating, cash: m.cash, fixed: costShape(books, m.month, m.month).fixed }));
      },
    });
    this.accounts = new AccountingAccounts({
      store: deps.store, llmFor: deps.llmFor, log: this.log,
      open: async (who) => ((await this.isOfficer(who)) ? this.accountsOf(who.tenantId) : { error: OFFICER_ONLY }),
      record: async (who, action, detail, counts) => { await this.event(who, action, '', detail); await this.audit(who, action, '', counts); },
    });
    this.tax = new AccountingTax({
      store: deps.store, outlook: this.outlook, deadlines: this.deadlines, now: this.now, log: this.log, llmFor: deps.llmFor, fetcherFor: deps.taxPagesFor ?? (() => null),
      open: viewerOpen, mine: (who) => this.ownerOutlook.facts(who), openMine: async (who) => (await this.load(who.tenantId)) ?? { error: NO_START },
    });
  }

  private today(): string { return new Date(this.now().getTime() + JST).toISOString().slice(0, 10); }

  // ---- 使えるか・だれが見られるか（第58.13節） -------------------------------------------------------

  /** その人が会計の利用範囲の中か（会社で入れていて）。使えれば会社の設定。 */
  async access(tenantId: string, userId: string): Promise<AccountingSettings | null> {
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    if (!settings.accounting.enabled) return null;
    const groups = await this.deps.repo.listUserGroupIds(tenantId, userId);
    // 利用範囲は、会社の事業の形態の会計（会計か個人事業会計）のものを見る（第61.3節）
    return canUseAgent(settings.access, bkExtensionOf(settings.company.businessForm), userId, groups) ? settings.accounting : null;
  }

  /** 会社の事業の形態（第61.3節）。 */
  async form(tenantId: string): Promise<BkForm> { return (await this.deps.repo.getTenantSettings(tenantId)).company.businessForm; }

  /**
   * もう一方の会計を有効にしてよいか（第61.3節）。だめなら、わけ。
   *
   * @remarks 1 つの会社で 2 つの会計を同時に使わない。帳簿が残っていれば、事業の形態を変えない（同じ帳簿を別の決まりで読まないため）。
   * 帳簿が空なら、科目の一覧をその形態の標準に入れ替える
   */
  async switchForm(tenantId: string, form: BkForm): Promise<string> {
    const { repo, store } = this.deps;
    const t = await repo.getTenantSettings(tenantId);
    if (t.company.businessForm === form) return '';
    const other = bkNameOf(t.company.businessForm);
    if (t.accounting.enabled) return `いまは「${other}」を使っています。1 つの会社で 2 つの会計は使えません。先に「${other}」を切ってください`;
    if ((await store.listEntries(tenantId, { limit: 1 })).length > 0) return `「${other}」の帳簿が残っています。帳簿を別の決まりで読まないよう、事業の形態は変えられません`;
    const old = await store.listAccounts(tenantId);
    if (old.length > 0) await store.removeAccounts(tenantId, old.map((a) => a.id));
    return '';
  }

  /** 経理の担当（決めていなければ会社の管理者）。止めた人は除く。 */
  async officers(tenantId: string): Promise<User[]> {
    const s = (await this.deps.repo.getTenantSettings(tenantId)).accounting;
    const users = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active');
    const chosen = users.filter((u) => s.officerUserIds.includes(u.id));
    return chosen.length > 0 ? chosen : users.filter((u) => u.roles.includes('admin'));
  }

  /** その人にできること。どれも無ければ `null`（画面も出さない）。 */
  async roles(who: BkUser): Promise<BkRoles | null> {
    const s = await this.access(who.tenantId, who.userId);
    const user = s ? await this.deps.repo.findUserById(who.tenantId, who.userId) : null;
    if (!s || !user || user.status !== 'active') return null;
    const r: BkRoles = {
      officer: (await this.officers(who.tenantId)).some((u) => u.id === who.userId), viewer: s.viewerUserIds.includes(who.userId),
      admin: user.roles.includes('admin'), hr: !!(await hrAccess(this.deps.repo)(who.tenantId, who.userId)),
      form: await this.form(who.tenantId),
    };
    if (r.officer || r.viewer || r.admin || r.hr) return r;
    // 事業主と、事業主が許した人は、帳簿の担当でなくても確定申告の画面を開ける（帳簿は見られない）
    return r.form === 'sole' && (await this.income.allowed(who)) ? r : null;
  }

  /** 帳簿と経営の相談を見られるか（担当と、担当が許した人）。 */
  async canView(who: BkUser): Promise<boolean> { const r = await this.roles(who); return !!r && (r.officer || r.viewer); }
  private async isOfficer(who: BkUser): Promise<boolean> { return !!(await this.roles(who))?.officer; }

  private async load(tenantId: string): Promise<Ctx | null> {
    const { store, repo } = this.deps;
    const t = await repo.getTenantSettings(tenantId);
    const s = t.accounting;
    if (!s.enabled || !s.startMonth) return null;
    const [{ sample }, accounts, periods, banks, table] = await Promise.all([store.getState(tenantId), this.accountsOf(tenantId), store.listPeriods(tenantId), store.listBankAccounts(tenantId), (this.deps.taxTable?.() ?? Promise.resolve(null)).catch(() => null)]);
    let open = s.startMonth;
    const closed = new Set(periods.map((p) => p.month));
    while (closed.has(open)) open = bkShiftMonth(open, 1);
    return {
      tenantId, settings: s, form: t.company.businessForm, fiscalStartMonth: bkFiscalStartOf(t.company.businessForm, t.company.fiscalYearStartMonth), sample,
      // 見本の数字が会社の紙に見えないよう、書き出しと PDF の会社名も替える
      companyName: sample ? SAMPLE_COMPANY : t.company.legalName || t.company.shortName, accounts, periods, banks, start: s.startMonth, startDay: `${s.startMonth}-01`,
      open, taxable: s.taxpayer !== 'exempt', table: effectiveTaxTable(table),
    };
  }

  /** 科目の一覧。まだ無ければ、事業の形態の標準の一覧（中小企業か個人事業。第61.5節）を入れる。 */
  private async accountsOf(tenantId: string): Promise<BkAccount[]> {
    const list = await this.deps.store.listAccounts(tenantId);
    if (list.length > 0) return list;
    await this.deps.store.saveAccounts(tenantId, bkDefaultAccounts(await this.form(tenantId)));
    return this.deps.store.listAccounts(tenantId);
  }

  private isOpen(c: Ctx, date: string): boolean { return date.slice(0, 7) >= c.open; }

  /** 締めた月の日付なら、次の開いている月に入れ、取引の日を摘要に残す。 */
  private place(c: Ctx, d: Draft): Draft {
    if (this.isOpen(c, d.date)) return d;
    return { ...d, date: `${c.open}-01`, memo: `${d.memo}（取引の日 ${d.date}）`.slice(0, BK_LIMITS.memoChars) };
  }

  private async event(who: BkUser, action: string, entryId = '', detail: Record<string, unknown> = {}): Promise<void> {
    await this.deps.store.addEvents(who.tenantId, [{ entryId, action, actorId: who.userId, detail, at: this.now().toISOString() }]);
  }

  private async audit(who: BkUser, action: string, targetId: string, detail: Record<string, unknown> = {}): Promise<void> {
    await this.deps.repo.appendAudit({ id: randomUUID(), tenantId: who.tenantId, actorType: 'user', actorId: who.userId, action: `accounting.${action}`, targetType: 'accounting', targetId, detail, occurredAt: this.now().toISOString() });
  }

  private async notify(tenantId: string, userIds: string[], title: string, body: string): Promise<void> {
    const { repo } = this.deps;
    // 個人事業の会社では、知らせのリンクを個人事業会計の画面にする（第61.3節）
    if ((await this.form(tenantId)) === 'sole') body = body.replaceAll('](/accounting', '](/sole-accounting');
    for (const userId of [...new Set(userIds)]) {
      const user = await repo.findUserById(tenantId, userId);
      if (!user || user.status !== 'active') continue;
      const prefs = await repo.getUserSettings(tenantId, userId).catch(() => null);
      if (prefs?.notifications.kinds.accounting === false) continue;
      await repo.createNotification({ id: randomUUID(), tenantId, userId, kind: 'accounting', title: title.slice(0, 120), body: body.slice(0, 4_000), runId: null, readAt: null, createdAt: this.now().toISOString() });
    }
  }

  /** データベースの断り（締めた月など）を、画面に返す言葉にする。 */
  private async guarded<T extends object>(fn: () => Promise<T | Fail>): Promise<T | Fail> {
    try { return await fn(); } catch (err) {
      if (err instanceof AccountingRefused) return { error: err.message };
      throw err;
    }
  }

  // ---- 記録の取り込み（第58.5節） ------------------------------------------------------------------

  /** M2Office の記録と、まだ仕訳にしていない明細を帳簿に入れる。ワーカーが 1 時間ごとに、画面からは押したときに呼ぶ。何度呼んでも二重に入らない。 */
  async sync(tenantId: string): Promise<{ added: number; message: string }> {
    const cur = this.running.get(tenantId);
    if (cur) return cur;
    const p = this.syncNow(tenantId).finally(() => this.running.delete(tenantId));
    this.running.set(tenantId, p);
    return p;
  }

  /** 画面からの取り込み（経理の担当だけ）。 */
  async refresh(who: BkUser): Promise<Fail | { added: number; message: string }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    return (await this.load(who.tenantId)) ? this.sync(who.tenantId) : { error: NO_START };
  }

  private async syncNow(tenantId: string): Promise<{ added: number; message: string }> {
    const c = await this.load(tenantId);
    if (!c) return { added: 0, message: '' };
    const errors: string[] = [];
    let added = 0;
    const step = async (what: string, fn: () => Promise<number>) => {
      try { added += await fn(); } catch (err) {
        this.log.warn('帳簿への取り込みがうまくいきませんでした', { tenantId, what, err });
        errors.push(`${what}を取り込めませんでした`);
      }
    };
    const early: OpenItem[] = [];
    // 見本の帳簿には、会社の本物の記録を入れない（見本と一緒に消えるため）。体験用の会社では、つながりを試せるように入れる（第58.29.4節）
    const records = !c.sample || isDemoTenantId(tenantId);
    if (records) await step('請求書', () => this.syncInvoices(c, early));
    if (records) await step('経費', () => this.syncExpenses(c));
    if (records && c.settings.payroll.linked) await step('給与', () => this.syncPayroll(c));
    await step('明細', () => this.postRows(c, early));
    await step('毎月の仕訳', () => this.parties.applyRepeats(c));
    // 部門は、仕訳がそろってから決める。仕訳の数には入れない
    // 家賃の入金を家賃の科目に直し、仕訳が貸している物件の分かを見分ける（第61.22.5節）
    await step('不動産', async () => { await this.rentals.apply(c); return 0; });
    await step('部門', async () => { await this.units.apply(c); return 0; });
    const error = errors.length > 0 ? `${errors.join('。')}。しばらくしてから、もう一度取り込みます` : '';
    await this.deps.store.setState(tenantId, { syncedAt: this.now().toISOString(), syncError: error });
    return { added, message: error };
  }

  /** 発行した書類（置き換えられたものを除く）。 */
  private async docs(tenantId: string): Promise<StoredDoc[]> {
    return (await this.deps.sales.listDocs(tenantId, { status: 'issued', limit: SALES_LIST_MAX })).filter((d) => !d.superseded);
  }

  /** お金の予定に使う会社の記録（第58.31.3節）。給与は回の日だけを渡し、額は帳簿の会社の合計を使う。 */
  private async cashRecords(c: Ctx): Promise<Pick<CashInput, 'open' | 'invoices' | 'orders' | 'runs' | 'special'>> {
    // 見本の帳簿では、会社の本物の記録を混ぜない（第58.29.4節）
    const real = !c.sample || isDemoTenantId(c.tenantId);
    const [open, docs, orders, runs, settings] = await Promise.all([
      this.openRefs(c), this.docs(c.tenantId), real ? this.deps.sales.listOrders(c.tenantId, { limit: SALES_LIST_MAX }) : [], real && c.settings.payroll.linked ? this.deps.payroll.listRuns(c.tenantId) : [], this.deps.repo.getTenantSettings(c.tenantId),
    ]);
    const billed = new Map<string, number>();
    for (const d of [...docs.filter((x) => x.kind === 'delivery' && x.invoiceId), ...docs.filter((x) => x.kind === 'invoice' && x.deliveryIds.length === 0)]) if (d.orderId) billed.set(d.orderId, (billed.get(d.orderId) ?? 0) + d.total);
    return {
      open, invoices: docs.filter((d) => d.kind === 'invoice').map((d) => ({ id: d.id, number: d.number ?? '', party: d.party.name, issuedOn: d.issuedOn, dueOn: d.dueOn })),
      orders: orders.filter((o) => !o.cancelled).map((o) => ({ party: o.party.name, dueOn: o.dueOn, amount: Math.max(0, o.total - (billed.get(o.id) ?? 0)) })),
      runs: runs.filter((r) => r.status === 'confirmed' || r.status === 'paid').map(({ id, kind, payMonth, payDate, periodEnd }) => ({ id, kind, payMonth, payDate, periodEnd })),
      special: { tax: settings.hr.duties.withholdingSpecial, resident: settings.hr.duties.residentSpecial },
    };
  }

  /** 相手の所在地（発行した書類の宛先）と、登録番号（受け取った書類）。新しいものを使う。 */
  private async knownParties(tenantId: string): Promise<Map<string, { address?: string; number?: string }>> {
    const map = new Map<string, { address?: string; number?: string }>();
    const put = (name: string, v: { address?: string; number?: string }) => { const k = partyId(name); if (k) map.set(k, { ...v, ...(map.get(k) ?? {}) }); };
    for (const d of (await this.docs(tenantId)).sort((x, y) => y.createdAt.localeCompare(x.createdAt))) if (d.party.address.trim()) put(d.party.name, { address: d.party.address.replace(/\s+/g, ' ').trim().slice(0, 100) });
    for (const v of (await this.deps.store.listVouchers(tenantId, null)).sort((x, y) => y.uploadedAt.localeCompare(x.uploadedAt))) if (/^T\d{13}$/.test(v.invoiceNumber)) put(v.party, { number: v.invoiceNumber });
    return map;
  }

  /** 仕訳の月ごとの、給与か賞与を払った人数。**人数だけ**を返し、だれに払ったかは出さない（第58.5節）。 */
  private async headcounts(tenantId: string): Promise<Map<string, number>> {
    if (!(await this.deps.repo.getTenantSettings(tenantId)).accounting.payroll.linked) return new Map();
    const months = new Map<string, Set<string>>();
    for (const r of (await this.deps.payroll.listRuns(tenantId)).filter((x) => x.kind !== 'trial' && x.kind !== 'yea' && (x.status === 'confirmed' || x.status === 'paid'))) {
      const month = (r.kind === 'monthly' || r.kind === 'correction' ? r.periodEnd : r.payDate).slice(0, 7);
      const people = months.get(month) ?? new Set<string>();
      for (const s of await this.deps.payroll.listSlips(tenantId, r.id)) people.add(s.employeeId);
      months.set(month, people);
    }
    return new Map([...months].map(([m, p]) => [m, p.size]));
  }

  private async syncInvoices(c: Ctx, early: OpenItem[]): Promise<number> {
    const docs = await this.docs(c.tenantId);
    const deliveries = new Map(docs.filter((d) => d.kind === 'delivery').map((d) => [d.id, d]));
    const drafts = docs.filter((d) => d.kind === 'invoice').flatMap((d) => invoiceDrafts(d, d.deliveryIds.flatMap((id) => deliveries.get(id) ?? []), c.accounts, c.taxable));
    // 付け始める前の売上は始めの残高に入っているので仕訳にせず、入金をつなぐ相手にだけする
    const receivable = accountOf(c.accounts, 'receivable');
    const dues = new Map(docs.map((d) => [d.id, d.dueOn ?? addDays(d.issuedOn, 30)]));
    for (const d of drafts.filter((x) => x.date < c.startDay)) {
      // ずっと前の請求書は、払われたかどうかを M2Office が知らない。自動ではつながず、担当が選べるようにだけしておく
      if ((dues.get(d.sourceId.split('#')[0]!) ?? d.date) < addDays(c.startDay, -EARLY_DAYS)) continue;
      const ref = `invoice:${d.sourceId.split('#')[0]}`;
      const n = refNets(d.lines).get(ref) ?? 0;
      const has = early.find((o) => o.ref === ref);
      if (has) has.amount += n; else early.push({ ref, accountId: receivable, amount: n, party: d.party, date: d.date });
    }
    return this.reconcile(c, 'invoice', drafts);
  }

  private async expenseItems(c: Ctx) {
    return this.deps.expenses.listItems(c.tenantId, { statuses: ['confirmed', 'paid'], from: c.startDay, limit: EXPENSE_LIMITS.exportMax * 100 });
  }

  private async syncExpenses(c: Ctx): Promise<number> {
    const { expenses } = await this.deps.repo.getTenantSettings(c.tenantId);
    return this.reconcile(c, 'expense', (await this.expenseItems(c)).flatMap((i) => expenseDraft(i, expenses, c.accounts, c.taxable) ?? []));
  }

  private async syncPayroll(c: Ctx): Promise<number> {
    // 法人は役員の報酬を、個人事業は家族の従業員（青色事業専従者）の給与を分ける（第61.9節）
    const apart = c.form === 'sole' ? 'family' : 'officer';
    const officers = new Set((await this.deps.employees.listEmployees(c.tenantId)).filter((e) => e.category === apart).map((e) => e.id));
    const runs = (await this.deps.payroll.listRuns(c.tenantId)).filter((r) => r.kind !== 'trial' && (r.status === 'confirmed' || r.status === 'paid'));
    const items = new Map((await this.expenseItems(c)).map((i) => [i.id, i]));
    const drafts: Draft[] = [];
    const sole = bkSoleOf(c.settings);
    const declared = (k: 'monthly' | 'bonus') => (sole.family.length === 0 ? null : sole.family.reduce((n, f) => n + f[k], 0));
    for (const r of runs) {
      if ((r.kind === 'monthly' || r.kind === 'correction' ? r.periodEnd : r.payDate) < c.startDay) continue;
      const slips = await this.deps.payroll.listSlips(c.tenantId, r.id);
      const people = new Map<string, number>();
      for (const id of slips.flatMap((s) => s.meta?.expenses?.ids ?? [])) { const i = items.get(id); if (i) people.set(personRef(i.person), (people.get(personRef(i.person)) ?? 0) + (i.amount ?? 0)); }
      // 年末調整は給与を払わないので、上限をかけない
      const family = c.form !== 'sole' ? null : { white: sole.filing === 'white', cap: r.kind === 'yea' ? null : declared(r.kind === 'bonus' ? 'bonus' : 'monthly') };
      const d = payrollDraft(payrollTotals(r, slips, officers), [...people].map(([ref, amount]) => ({ ref, amount })), c.accounts, c.taxable, family);
      if (d) drafts.push(d);
    }
    return this.reconcile(c, 'payroll', drafts);
  }

  /**
   * もとの記録と、帳簿の仕訳をそろえる。
   *
   * 開いている月の仕訳は直すか取り消す。締めた月のものは変えず、差の仕訳を次の開いている月に足す（第58.8節）。
   * 担当が科目を直した仕訳は、額が変わらないかぎりそのままにする。
   */
  private async reconcile(c: Ctx, source: BkSource, drafts: Draft[]): Promise<number> {
    const { store } = this.deps;
    // 古い年度までさかのぼらない（残す期間を過ぎて消えた記録を、取り消しと取り違えないため）
    const since = `${bkShiftMonth(c.open, -24)}-01`;
    const groups = new Map<string, BkEntry[]>();
    for (const e of await store.listEntries(c.tenantId, { source, from: since, asc: true })) { const k = e.sourceId.split('!')[0]!; groups.set(k, [...(groups.get(k) ?? []), e]); }
    const system = { tenantId: c.tenantId, userId: 'system' };
    let n = 0;
    const settle = async (key: string, d: Draft | null, cur: BkEntry[]) => {
      const have = cur.flatMap((e) => e.lines);
      const one = cur.length === 1 && this.isOpen(c, cur[0]!.date) ? cur[0]! : null;
      const want = d?.lines ?? [];
      const edited = one?.decided === 'user' || !one;
      if (edited ? sameNets(refNets(want), refNets(have)) : diffLines(want, have).length === 0) return;
      if (one && !d) { await store.voidEntry(c.tenantId, one.id, this.now().toISOString()); await this.event(system, 'void', one.id, { reason: 'もとの記録が取り消された' }); return; }
      if (one && d) {
        const p = this.place(c, d);
        await store.updateEntry(c.tenantId, { ...one, date: p.date, party: p.party, memo: p.memo, decided: 'record', reason: p.reason, lines: p.lines });
        await this.event(system, 'update', one.id, { reason: 'もとの記録が変わった', before: one.lines, after: p.lines });
        return;
      }
      const lines = diffLines(want, have);
      if (lines.length < 2) return;
      const base = cur[0]!;
      await store.addEntry(c.tenantId, { date: `${c.open}-01`, party: base.party, memo: `${d ? '直し' : '取り消し'}: ${base.memo}（もとの仕訳 ${bkEntryNumber(base.no)}）`.slice(0, BK_LIMITS.memoChars), source, sourceId: `${key}!${cur.length}`, decided: 'record', reason: '締めた月の仕訳の直し', lines }, 'system');
    };
    const wanted = new Set<string>();
    for (const d of drafts) {
      wanted.add(d.sourceId);
      const cur = groups.get(d.sourceId);
      if (cur) await settle(d.sourceId, d, cur);
      else if (d.date >= c.startDay && d.date >= since && (await store.addEntry(c.tenantId, this.place(c, d), 'system'))) n += 1;
    }
    // 見本の仕訳のもとの書類は、どこにも無い。「取り消された」とは扱わない
    for (const [key, cur] of groups) if (!wanted.has(key) && !(c.sample && key.startsWith(BK_SAMPLE_SOURCE))) await settle(key, null, cur);
    return n;
  }

  // ---- 明細の行を仕訳にする（第58.6節） --------------------------------------------------------------

  private async postRows(c: Ctx, early: OpenItem[]): Promise<number> {
    const { store } = this.deps;
    const fresh = await store.listBankRows(c.tenantId, { withoutEntry: true, from: c.startDay });
    // 前に分からなかったもの・AI が決めて人がまだ見ていないものも、後から届いた明細や記録や覚えで決められることがある（口座の明細は 1 つずつ入る）
    const unknown = (await store.listEntries(c.tenantId, { source: 'bank', from: `${c.open}-01` })).filter((e) => !e.reviewedAt && (e.decided === 'unknown' || (e.decided === 'ai' && !e.voucherId && e.lines.every((l) => !l.ref))));
    const byEntry = new Map(unknown.map((e) => [e.id, e]));
    const held = unknown.length > 0 ? await store.listBankRows(c.tenantId, { entryIds: [...byEntry.keys()] }) : [];
    type Work = { row: BkBankRow; bank: BkBankAccount; entry: BkEntry | null; done: boolean; candidates: Matched[]; why: string };
    const banks = new Map(c.banks.map((b) => [b.id, b]));
    const work: Work[] = [...fresh.map((row) => ({ row, entry: null })), ...held.map((row) => ({ row, entry: byEntry.get(row.entryId!)! }))]
      .flatMap(({ row, entry }) => { const bank = banks.get(row.bankAccountId); return bank ? [{ row, bank, entry, done: false, candidates: [] as Matched[], why: '' }] : []; })
      .sort((a, b) => a.row.date.localeCompare(b.row.date) || a.row.ord - b.row.ord);
    if (work.length === 0) return 0;

    const ledger = await store.openItems(c.tenantId);
    // 付け始める前の請求書は、まだ入金をつないでいないものだけを候補にする
    const open = [...ledger.filter((o) => !early.some((e) => e.ref === o.ref)), ...early.map((e) => ({ ...e, amount: e.amount + (ledger.find((o) => o.ref === e.ref)?.amount ?? 0) })).filter((e) => e.amount > 0)];
    let added = 0;
    const put = async (w: Work, d: Pick<Draft, 'party' | 'decided' | 'reason' | 'lines'>, other?: Work) => {
      const rows = [w, ...(other ? [other] : [])];
      const keep = rows.find((x) => x.entry);
      if (keep?.entry) {
        for (const x of rows) if (x.entry && x !== keep) await store.voidEntry(c.tenantId, x.entry.id, this.now().toISOString());
        await store.updateEntry(c.tenantId, { ...keep.entry, party: d.party || keep.entry.party, decided: d.decided, reason: d.reason, lines: d.lines });
        await store.linkRows(c.tenantId, rows.map((x) => x.row.id), keep.entry.id);
        await this.event({ tenantId: c.tenantId, userId: 'system' }, 'update', keep.entry.id, { reason: d.reason, before: keep.entry.lines, after: d.lines });
      } else {
        const r = await store.addEntry(c.tenantId, this.place(c, { date: w.row.date, memo: w.row.description, source: 'bank', sourceId: w.row.id, ...d }), 'system', rows.map((x) => x.row.id));
        if (r) added += 1;
      }
      for (const x of rows) x.done = true;
    };
    const [names, shares] = [await this.readings(c), await this.invoiceShares(c)];
    const take = async (w: Work, m: Matched, decided: 'record' | 'ai') => {
      const fee = feeLines(feeAccount(c.accounts).id, m.fee ?? 0, m.items.flatMap((i) => shares.get(i.ref) ?? []), c.taxable, taxRateOn('standard', w.row.date, c.table));
      // 額に差のあるものは、つないだうえで担当に見せる（第58.31.9節）
      await put(w, { party: m.items[0]?.party ?? '', decided: decided === 'record' && isNear(m) ? 'near' : decided, reason: m.reason, lines: matchedLines(w.row, w.bank.accountId, m, c.accounts, fee) });
      for (const i of m.items) open.splice(open.indexOf(i), 1, ...(m.part ? [{ ...i, amount: i.amount - w.row.amount }] : []));
    };

    // 1. M2Office の記録との対応
    for (const w of work) {
      const m = matchBank(w.row, open, { withholding: c.form === 'sole', names });
      if (m.kind === 'matched') await take(w, m, 'record');
      else if (m.kind === 'candidates') w.candidates = m.options;
      else w.why = m.why ?? '';
    }
    // 自分の会社の口座の間の動き（同じ額が反対の向きで、3 日のうちに 1 つずつだけある）
    const rest = () => work.filter((w) => !w.done);
    const pairOf = (w: Work) => rest().filter((x) => x.bank.id !== w.bank.id && x.bank.kind === 'bank' && x.row.amount === -w.row.amount && days(x.row.date, w.row.date) <= BK_LIMITS.transferDays);
    for (const w of rest()) {
      if (w.done || w.bank.kind !== 'bank' || w.row.amount >= 0) continue;
      const [other, ...more] = pairOf(w);
      if (!other || more.length > 0 || pairOf(other).length !== 1) continue;
      const reason = '自分の会社の口座の間の動き';
      if (other.row.date === w.row.date) await put(w, { party: '', decided: 'record', reason, lines: [...line('debit', other.bank.accountId, other.row.amount), ...line('credit', w.bank.accountId, other.row.amount)] }, other);
      else {
        const ref = `transfer:${w.row.id}`;
        for (const x of [w, other]) await put(x, { party: '', decided: 'record', reason, lines: [...line('debit', x.bank.accountId, x.row.amount), ...line('credit', accountOf(c.accounts, 'suspense-paid'), x.row.amount, { ref })] });
      }
    }
    // カードの引き落とし（明細の合計か、カードの名前）
    const cards = c.banks.filter((b) => b.kind === 'card');
    if (cards.length > 0) {
      const sums = new Map<string, { card: BkBankAccount; total: number }>();
      for (const card of cards) for (const r of await store.listBankRows(c.tenantId, { bankAccountId: card.id })) { const s = sums.get(r.fileId) ?? { card, total: 0 }; s.total += r.amount; sums.set(r.fileId, s); }
      for (const w of rest()) {
        if (w.bank.kind !== 'bank' || w.row.amount >= 0) continue;
        const bySum = [...new Set([...sums.values()].filter((s) => s.total === w.row.amount).map((s) => s.card))];
        const byName = cards.filter((x) => sameParty(x.name, w.row.description));
        const card = bySum.length === 1 ? bySum[0] : byName.length === 1 ? byName[0] : null;
        if (card) await put(w, { party: card.name, decided: 'record', reason: bySum.length === 1 ? 'カードの明細の合計と同じ額' : 'カードの引き落とし', lines: matchedLines(w.row, w.bank.accountId, { kind: 'matched', items: [{ ref: '', accountId: card.accountId, amount: w.row.amount, party: card.name, date: w.row.date }], welfare: 0, reason: '' }, c.accounts) });
      }
    }
    // 借入の返済（返済の予定表の、日と額）。元金と利息に分ける。額が違えば分けずに、担当に聞く
    const loans = await store.listLoans(c.tenantId);
    const interest = loans.length > 0 ? c.accounts.find((a) => bkNamed(a, /支払利息/)) : undefined;
    for (const w of interest ? rest() : []) {
      const m = w.bank.kind === 'bank' ? matchLoan(w.row, loans) : null;
      if (!m || !interest) continue;
      if (m.kind === 'matched') {
        await put(w, {
          party: m.loan.lender, decided: 'record', reason: '返済の予定表の日と額',
          lines: [...line('debit', m.loan.accountId, m.row.principal), ...line('debit', interest.id, m.row.interest, { tax: c.taxable ? taxFor(interest, interest.tax, w.row.date, c.table, null) : BK_NO_TAX }), ...line('credit', w.bank.accountId, -w.row.amount)],
        });
        continue;
      }
      const reason = `${m.loan.lender}の返済の予定表（${m.row.on}・${yen(m.row.principal + m.row.interest)}）と額が違うため、分けていません`;
      if (w.entry?.reason === reason) w.done = true;
      else await put(w, { party: m.loan.lender, decided: 'unknown', reason, lines: accountLines(w.row, w.bank.accountId, accountOf(c.accounts, 'suspense-paid'), BK_NO_TAX) });
    }
    // 2. 会社の覚え
    const rules = new Map((await store.listRules(c.tenantId)).map((r) => [`${r.key}|${r.direction}`, r]));
    const byId = new Map(c.accounts.map((a) => [a.id, a]));
    for (const w of rest()) {
      const r = rules.get(`${partyKey(w.row.description)}|${w.row.amount > 0 ? 'in' : 'out'}`);
      const a = r && byId.get(r.accountId);
      if (r && a) await put(w, { party: r.party, decided: 'rule', reason: '前に決めたものと同じ相手', lines: accountLines(w.row, w.bank.accountId, a.id, c.taxable ? taxFor(a, r.taxDefault, w.row.date, c.table, r.qualified) : BK_NO_TAX) });
    }
    // 名前は合うのに、合計の合わない入金・組み合わせがいくつもあるもの。額を見た AI に選ばせず、わけを添えて担当に聞く
    for (const w of rest()) {
      if (!w.why) continue;
      if (w.entry?.reason === w.why) w.done = true;
      else await put(w, { party: '', decided: 'unknown', reason: w.why, lines: accountLines(w.row, w.bank.accountId, accountOf(c.accounts, w.row.amount > 0 ? 'suspense-received' : 'suspense-paid'), BK_NO_TAX) });
    }
    // 3. AI の案、4. 分からないものは仮の科目へ
    const ask = rest().filter((w) => !w.entry || w.entry.reason === AI_FAILED);
    const llm = await this.deps.llmFor(c.tenantId).catch(() => null);
    const about = await this.about(c);
    const own = new Set(c.banks.map((b) => b.accountId));
    const live = (w: Work) => w.candidates.filter((m) => m.items.every((i) => open.includes(i)));
    for (let i = 0; i < ask.length; i += ASK_ROWS) {
      const part = ask.slice(i, i + ASK_ROWS);
      let got = new Map<string, AccountGuess>();
      let failed = '';
      if (llm && aiAvailable(llm)) {
        try {
          got = await askAccounts(llm, part.map((w) => ({ key: w.row.id, date: w.row.date, amount: w.row.amount, description: w.row.description, candidates: live(w).slice(0, 10).map((m) => m.items[0]!.party) })),
            c.accounts.filter((a) => !own.has(a.id)), about);
        } catch (err) { this.log.warn('明細の科目を AI に尋ねられませんでした', { tenantId: c.tenantId, err }); failed = AI_FAILED; }
      } else failed = AI_FAILED;
      for (const w of part) {
        const g = got.get(w.row.id);
        const hit = g?.match != null ? live(w)[g.match] : undefined;
        if (hit) {
          const { party } = hit.items[0]!;
          await take(w, { ...hit, reason: hit.items.length === 1 && !isNear(hit) ? `額が同じで、「${party}」と読みが同じとみた` : `「${party}」と読みが同じとみた。${hit.reason}` }, 'ai');
          continue;
        }
        const a = g?.accountId ? byId.get(g.accountId) : undefined;
        // 請求書のある取引先からの入金は、もう売上に入っている。まとめた振込などかもしれないので、担当に聞く
        const customer = w.row.amount > 0 && about.customers.some((n) => sameParty(n, w.row.description) || (!!g?.party && sameParty(n, g.party)));
        if (a && !(customer && a.role === 'sales')) {
          await put(w, { party: g!.party, decided: 'ai', reason: g!.why, lines: accountLines(w.row, w.bank.accountId, a.id, c.taxable ? taxFor(a, a.tax === 'none' ? 'none' : g!.tax, w.row.date, c.table, null) : BK_NO_TAX) });
          continue;
        }
        if (w.entry) { w.done = true; continue; }
        const reason = failed || (customer ? '請求書の入金かもしれません（額が合わないため、つないでいません）' : w.candidates.length > 0 ? '同じ額の請求書か書類がありますが、相手の名前が合いません' : '相手や用件が分かりません');
        await put(w, { party: g?.party ?? '', decided: 'unknown', reason, lines: accountLines(w.row, w.bank.accountId, accountOf(c.accounts, w.row.amount > 0 ? 'suspense-received' : 'suspense-paid'), BK_NO_TAX) });
      }
    }
    return added;
  }

  /** 相手の名前と、ほかの呼び方の組。前につないだ明細の名前（人が見ていない AI の案は使わない）と、顧客の台帳の読み（第58.31.9節）。 */
  private async aliases(c: Ctx): Promise<{ party: string; other: string }[]> {
    const linked = (await this.deps.store.listEntries(c.tenantId, { source: 'bank', from: `${bkShiftMonth(c.open, -13)}-01` }))
      .filter((e) => e.party && (e.decided !== 'ai' || e.reviewedAt) && e.lines.some((l) => l.ref.startsWith('invoice:') || l.ref.startsWith('voucher:')));
    return [...linked.map((e) => ({ party: e.party, other: e.memo })), ...(await this.customers(c)).map((x) => ({ party: x.name, other: x.kana }))];
  }

  /** 相手（鍵）ごとの、ほかの呼び方（鍵）。 */
  private async readings(c: Ctx): Promise<Map<string, Set<string>>> {
    const map = new Map<string, Set<string>>();
    for (const a of await this.aliases(c)) { const [k, o] = [partyKey(a.party), partyKey(a.other)]; if (k && o.length >= 3 && k !== o) map.set(k, (map.get(k) ?? new Set<string>()).add(o)); }
    return map;
  }

  /** 遅れを追う残り。帳簿を始めるずっと前の請求書は、払われたかを M2Office が知らないので除く。 */
  private async linkable(c: Ctx, open: OpenItem[]): Promise<OpenItem[]> {
    const dues = new Map((await this.docs(c.tenantId)).map((d) => [`invoice:${d.id}`, d]));
    return open.filter((o) => { const d = dues.get(o.ref); return !d || d.issuedOn >= c.startDay || (d.dueOn ?? addDays(d.issuedOn, 30)) >= addDays(c.startDay, -EARLY_DAYS); });
  }

  /** 顧客の台帳の名前と読み。見本の帳簿では使わない。読めなくても、帳簿は続ける。 */
  private async customers(c: Pick<Ctx, 'tenantId' | 'sample'>): Promise<{ name: string; kana: string }[]> {
    if (!this.deps.customers || (c.sample && !isDemoTenantId(c.tenantId))) return [];
    return this.deps.customers(c.tenantId).catch((err: unknown) => { this.log.warn('顧客の台帳の読みを使えませんでした', { tenantId: c.tenantId, err }); return []; });
  }

  /** 請求書ごとの、税率ごとの額（税込）。差し引かれた手数料を、もとの売上の税率で分けるのに使う。 */
  private async invoiceShares(c: Ctx): Promise<Map<string, RateShare>> {
    return new Map((await this.docs(c.tenantId)).filter((d) => d.kind === 'invoice').map((d) => [`invoice:${d.id}`, d.taxLines.map((t) => ({ rate: t.rate, amount: t.base + t.tax }))]));
  }

  /** AI に科目を尋ねるときに添えるもの。 */
  private async about(c: Ctx): Promise<{ notes: string[]; examples: string[]; linked: string[]; customers: string[] }> {
    const [notes, rules, docs] = await Promise.all([this.deps.store.listNotes(c.tenantId), this.deps.store.listRules(c.tenantId), this.docs(c.tenantId)]);
    const names = new Map(c.accounts.map((a) => [a.id, a.name]));
    const customers = [...new Set(docs.filter((d) => d.kind === 'invoice').map((d) => d.party.name))];
    return {
      notes: notes.map((n) => n.text), examples: rules.map((r) => `${r.party || r.key}（${r.direction === 'in' ? '入金' : '出金'}）=${names.get(r.accountId) ?? ''}`), customers,
      linked: [...(customers.length > 0 ? ['発行した請求書の売上'] : []), ...(c.settings.payroll.linked ? ['給与・賞与・役員報酬', '預かった社会保険料と税金', '会社が払う社会保険料'] : [])],
    };
  }

  // ---- 仕訳を見る・直す --------------------------------------------------------------------------

  /** 仕訳の一覧（経理の担当だけ。新しい順）。 */
  async entries(who: BkUser, q: EntryQuery): Promise<Fail | { entries: BkEntry[]; total: number }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store } = this.deps;
    const [entries, total] = await Promise.all([store.listEntries(who.tenantId, { ...q, limit: Math.min(q.limit ?? 100, 500) }), store.countEntries(who.tenantId, q)]);
    return { entries, total };
  }

  /** 仕訳 1 つと、その記録・明細の行・証憑・つなげる候補。 */
  async entry(who: BkUser, id: string): Promise<Fail | { entry: BkEntry; rows: BkBankRow[]; voucher: BkVoucher | null; events: { action: string; by: string; at: string; detail: Record<string, unknown> }[]; open: OpenItem[]; near: BkEntry[]; editable: boolean; units: Awaited<ReturnType<AccountingUnits['ofEntry']>>; rental: Awaited<ReturnType<AccountingRentals['ofEntry']>> }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store, repo } = this.deps;
    const c = await this.load(who.tenantId);
    const entry = c && await store.getEntry(who.tenantId, id);
    if (!c || !entry) return { error: NOT_FOUND };
    const [rows, voucher, events, users] = await Promise.all([
      store.listBankRows(who.tenantId, { entryIds: [id] }), entry.voucherId ? store.getVoucher(who.tenantId, entry.voucherId) : null, store.listEvents(who.tenantId, id), repo.listUsers(who.tenantId),
    ]);
    const names = new Map(users.map((u) => [u.id, u.displayName]));
    const row = rows[0];
    return {
      entry, rows, voucher, editable: !entry.voidedAt && this.isOpen(c, entry.date),
      events: events.map((e) => ({ action: e.action, at: e.at, detail: e.detail, by: e.actorId === 'system' ? 'M2Office' : names.get(e.actorId) ?? '' })),
      // 額の近いものから並べる
      open: entry.source === 'bank' && row ? (await this.openRefs(c)).filter((o) => Math.sign(o.amount) === Math.sign(row.amount)).sort((a, b) => Math.abs(Math.abs(a.amount) - Math.abs(row.amount)) - Math.abs(Math.abs(b.amount) - Math.abs(row.amount))).slice(0, 50) : [],
      near: await this.nearBank(c, entry), units: await this.units.ofEntry(who.tenantId, entry, c.accounts), rental: await this.rentals.ofEntry(c, entry),
    };
  }

  /** 書類の仕訳と、同じ支払いかもしれない明細の仕訳（同じ額で、書類の日から 60 日まで）。 */
  private async nearBank(c: Ctx, e: BkEntry): Promise<BkEntry[]> {
    if (e.source !== 'voucher' || e.voidedAt) return [];
    const n = sumDebit(e.lines);
    return (await this.deps.store.listEntries(c.tenantId, { source: 'bank', from: this.shift(e.date, -7), to: this.shift(e.date, BK_LIMITS.voucherDays) }))
      .filter((x) => !x.voucherId && this.isOpen(c, x.date) && (x.decided === 'ai' || x.decided === 'unknown') && sumDebit(x.lines) === n);
  }

  private shift(day: string, n: number): string { return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10); }

  /** 消し込みの残り（付け始める前の請求書は、まだ入金をつないでいないものだけを足す）。 */
  private async openRefs(c: Ctx): Promise<OpenItem[]> {
    const early: OpenItem[] = [];
    const docs = await this.docs(c.tenantId);
    const deliveries = new Map(docs.filter((d) => d.kind === 'delivery').map((d) => [d.id, d]));
    for (const d of docs.filter((x) => x.kind === 'invoice')) {
      for (const x of invoiceDrafts(d, d.deliveryIds.flatMap((id) => deliveries.get(id) ?? []), c.accounts, c.taxable)) {
        if (x.date < c.startDay) early.push({ ref: `invoice:${d.id}`, accountId: accountOf(c.accounts, 'receivable'), amount: refNets(x.lines).get(`invoice:${d.id}`) ?? 0, party: x.party, date: x.date });
      }
    }
    const ledger = await this.deps.store.openItems(c.tenantId);
    return [...ledger.filter((o) => !early.some((e) => e.ref === o.ref)), ...early.map((e) => ({ ...e, amount: e.amount + (ledger.find((o) => o.ref === e.ref)?.amount ?? 0) })).filter((e) => e.amount > 0)];
  }

  /** 売掛・買掛・未払の残り（もとの書類ごと。経理の担当だけ）。 */
  async openItems(who: BkUser): Promise<Fail | { items: (OpenItem & { number: string })[] }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    const docs = new Map((await this.docs(who.tenantId)).map((d) => [`invoice:${d.id}`, d.number ?? '']));
    return { items: (await this.openRefs(c)).map((o) => ({ ...o, number: docs.get(o.ref) ?? '' })) };
  }

  /** 画面の入力から、仕訳の行を作る。 */
  private parseLines(c: Ctx, input: unknown, date: string): BkLine[] | Fail {
    if (!Array.isArray(input) || input.length < 2 || input.length > BK_LIMITS.linesMax) return { error: `仕訳の行は 2〜${BK_LIMITS.linesMax} 行で入れてください` };
    const out: BkLine[] = [];
    for (const v of input.map(obj)) {
      const a = c.accounts.find((x) => x.id === v['accountId'] && x.active);
      const amount = Number(v['amount']);
      if (!a) return { error: '科目を選んでください' };
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > BK_LIMITS.amountMax) return { error: '額は 1 円以上の整数で入れてください' };
      const t = TAXES.find((x) => x === v['tax']) ?? 'none';
      out.push(...taxedLine(v['side'] === 'credit' ? 'credit' : 'debit', a.id, amount, c.taxable ? taxFor(a, t, date, c.table, typeof v['qualified'] === 'boolean' ? v['qualified'] : null) : BK_NO_TAX, str(v['ref'], 120)));
    }
    const gap = out.reduce((n, l) => n + signed(l), 0);
    return gap === 0 ? out : { error: `借方と貸方が ${yen(Math.abs(gap))} 合いません` };
  }

  /**
   * 手で仕訳を入れる（伝票・現金の出し入れ・決算の仕訳）。
   *
   * @param input `direction`・`amount`・`accountId`・`tax` だけなら現金の出し入れ。`lines` があれば、その行のとおり。
   * `adjusting` は決算の仕訳（日付は年度の終わり。締めた月にも、年度を閉じるまで入れられる）
   */
  async addEntry(who: BkUser, input: Record<string, unknown>): Promise<Fail | { entry: BkEntry }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    const adjusting = input['adjusting'] === true;
    let date = str(input['date'], 10);
    if (!isDay(date)) return { error: '日付を正しく入れてください' };
    if (adjusting) date = bkMonthEnd(bkFiscalYear(date.slice(0, 7), c.fiscalStartMonth).to);
    if (date < c.startDay) return { error: `帳簿を付け始めた ${monthText(c.start)}より前の日付は入れられません` };
    if (!adjusting && date > this.today()) return { error: '先の日付は入れられません' };
    let lines: BkLine[] | Fail;
    if (input['lines'] !== undefined) lines = this.parseLines(c, input['lines'], date);
    else {
      const other = { accountId: input['accountId'], amount: input['amount'], tax: input['tax'], qualified: input['qualified'] };
      const out = input['direction'] !== 'in';
      const money = { accountId: accountOf(c.accounts, 'cash'), amount: input['amount'] };
      lines = this.parseLines(c, out ? [{ ...other, side: 'debit' }, { ...money, side: 'credit' }] : [{ ...money, side: 'debit' }, { ...other, side: 'credit' }], date);
    }
    if ('error' in lines) return lines;
    return this.guarded(async () => {
      const entry = await this.deps.store.addEntry(who.tenantId, {
        date, party: str(input['party'], BK_LIMITS.partyChars), memo: str(input['memo'], BK_LIMITS.memoChars), source: adjusting ? 'closing' : 'manual', sourceId: '', decided: 'user', reason: '', adjusting, lines,
      }, who.userId);
      if (!entry) return { error: '入れられませんでした。もう一度試してください' };
      await this.event(who, 'create', entry.id, { lines });
      await this.putUnits(who, c, entry, input['units']);
      await this.rentals.apply(c).catch((err: unknown) => { this.log.warn('不動産の分を見分けられませんでした', { tenantId: who.tenantId, err }); });
      return { entry };
    });
  }

  /** 仕訳を入れるか直した後に、部門を付ける。`rows` は行ごとに選んだ部門。選んでいなければ、覚えから決める。 */
  private async putUnits(who: BkUser, c: Ctx, entry: BkEntry, rows: unknown): Promise<void> {
    try {
      if (Array.isArray(rows) && rows.length === entry.lines.length && !('error' in (await this.units.mark(who, entry.id, { rows })))) return;
      await this.units.apply(c);
    } catch (err) { this.log.warn('部門を付けられませんでした', { tenantId: who.tenantId, err }); }
  }

  /** 言葉から伝票の下書きを作る（経理の担当だけ）。帳簿には入れない。 */
  async draftSlip(who: BkUser, input: unknown): Promise<Fail | { draft: BkSlipDraft }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const words = str(input, 1000);
    if (!words) return { error: '入れたい取引を、言葉で書いてください' };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    try {
      const llm = await this.deps.llmFor(who.tenantId);
      if (!aiAvailable(llm)) return { error: 'AI につながっていないため、下書きを作れません' };
      const draft = await draftSlip(llm, words, c.accounts, this.today());
      return draft.lines.length > 0 ? { draft } : { error: draft.note || '伝票にできませんでした。額と用件を書いてください' };
    } catch (err) {
      this.log.warn('伝票の下書きを作れませんでした', { tenantId: who.tenantId, err });
      return { error: '下書きを作れませんでした。もう一度試してください' };
    }
  }

  /**
   * 仕訳を直す（開いている月だけ）。
   *
   * @param input `refs` なら明細の行を、その請求書や書類につなぐ（`fee` は、足りない分を振込の手数料とみなす）。`accountId` なら相手の科目を替え、次から同じ相手に使う
   * （`remember: false` なら覚えない）。`lines` なら行をすべて入れ替える
   */
  async update(who: BkUser, id: string, input: Record<string, unknown>): Promise<Fail | { entry: BkEntry }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store } = this.deps;
    const c = await this.load(who.tenantId);
    const cur = c && await store.getEntry(who.tenantId, id);
    if (!c || !cur || cur.voidedAt) return { error: NOT_FOUND };
    if (cur.source === 'opening') return { error: '始めの残高は「設定」で直してください' };
    const next: BkEntry = { ...cur, decided: 'user', reason: '' };
    if (input['party'] !== undefined) next.party = str(input['party'], BK_LIMITS.partyChars);
    if (input['memo'] !== undefined) next.memo = str(input['memo'], BK_LIMITS.memoChars);
    const record = ['bank', 'invoice', 'expense', 'payroll'].includes(cur.source);
    if (input['date'] !== undefined && input['date'] !== cur.date) {
      const d = str(input['date'], 10);
      if (record) return { error: 'もとの記録の日付は変えられません' };
      if (!isDay(d) || d < c.startDay || (d > this.today() && !cur.adjusting)) return { error: '日付を正しく入れてください' };
      next.date = d;
    }
    const row = cur.source === 'bank' ? (await store.listBankRows(who.tenantId, { entryIds: [id] }))[0] : undefined;
    const bank = row && c.banks.find((b) => b.id === row.bankAccountId);
    let learn: Omit<BkRule, 'id' | 'updatedAt'> | null = null;
    if (input['refs'] !== undefined) {
      if (!row || !bank) return { error: '明細の仕訳だけを、請求書や書類につなげます' };
      const refs = new Set((Array.isArray(input['refs']) ? input['refs'] : []).map(String));
      const items = (await this.openRefs(c)).filter((o) => refs.has(o.ref) && Math.sign(o.amount) === Math.sign(row.amount));
      if (items.length === 0 || items.length !== refs.size) return { error: 'つなぐ相手が見つかりません（ほかの入金で、もう消し込まれたかもしれません）' };
      const total = items.reduce((n, o) => n + o.amount, 0);
      const gap = total - row.amount;
      if (gap !== 0 && input['fee'] === true) {
        if (row.amount < 0 || gap < 0 || gap > BK_FEE_BY_HAND) return { error: `振込の手数料とみなせるのは、入金が請求の額より少なく、差が ${yen(BK_FEE_BY_HAND)}までのときです` };
        const shares = await this.invoiceShares(c);
        const fee = feeLines(feeAccount(c.accounts).id, gap, items.flatMap((i) => shares.get(i.ref) ?? []), c.taxable, taxRateOn('standard', row.date, c.table));
        next.lines = matchedLines(row, bank.accountId, { kind: 'matched', items, welfare: 0, reason: '' }, c.accounts, fee);
      } else if (gap !== 0 && items.length > 1) return { error: `選んだものの合計は ${yen(Math.abs(total))}で、明細の額と合いません` };
      // 1 つだけなら、一部の入金として残りを持ち越す
      else if (gap !== 0 && Math.abs(row.amount) > Math.abs(total)) return { error: `明細の額が、つなぐ相手の残り（${yen(Math.abs(total))}）より多くなっています` };
      else next.lines = matchedLines(row, bank.accountId, { kind: 'matched', items: gap === 0 ? items : [{ ...items[0]!, amount: row.amount }], welfare: 0, reason: '' }, c.accounts);
      next.party ||= items[0]!.party;
      if (!input['party']) next.party = items[0]!.party;
    } else if (input['accountId'] !== undefined) {
      const a = c.accounts.find((x) => x.id === input['accountId'] && x.active);
      if (!a) return { error: '科目を選んでください' };
      const t = TAXES.find((x) => x === input['tax']) ?? a.tax;
      const qualified = typeof input['qualified'] === 'boolean' ? input['qualified'] : null;
      const tax = (rate?: number) => { const x = c.taxable ? taxFor(a, t, cur.date, c.table, qualified) : BK_NO_TAX; return rate === undefined || x.kind === 'none' ? x : { ...x, rate }; };
      if (row && bank) {
        if (a.id === bank.accountId) return { error: 'この口座と違う科目を選んでください' };
        next.lines = accountLines(row, bank.accountId, a.id, tax());
        const key = partyKey(row.description);
        if (input['remember'] !== false && key.length >= 2) learn = { key, direction: row.amount > 0 ? 'in' : 'out', accountId: a.id, party: next.party, taxDefault: t, qualified };
      } else if (cur.source === 'payroll') return { error: '給与の仕訳の科目は変えられません' };
      else {
        // 消し込みの行と現金の行は残し、費用や売上の行だけを替える
        const cash = accountOf(c.accounts, 'cash');
        const fixed = (l: BkLine) => !!l.ref || (l.accountId === cash && cur.source !== 'invoice' && cur.source !== 'expense');
        const many = new Set(cur.lines.filter((l) => !fixed(l) && l.tax.rate > 0).map((l) => l.tax.rate)).size > 1;
        next.lines = cur.lines.flatMap((l) => (fixed(l) ? [l] : taxedLine(l.side, a.id, l.amount, tax(many || cur.source !== 'voucher' ? l.tax.rate : undefined))));
      }
    } else if (input['lines'] !== undefined) {
      const lines = this.parseLines(c, input['lines'], next.date);
      if ('error' in lines) return lines;
      if (bank && row && lines.filter((l) => l.accountId === bank.accountId).reduce((n, l) => n + signed(l), 0) !== row.amount) return { error: `${bank.name}の額は、明細の ${yen(Math.abs(row.amount))}から変えられません` };
      if (record && !bank && !sameNets(refNets(lines), refNets(cur.lines))) return { error: 'もとの記録の額は、ここでは変えられません。請求書・経費・給与の画面で直してください' };
      // 売上の対価の返還（差し引かれた手数料）の行は、画面では科目と税率しか選べない。同じ科目と税率のままなら、返還のまま残す
      const back = cur.lines.filter((l) => l.tax.kind === 'sales');
      next.lines = lines.map((l) => { const was = l.tax.kind === 'purchase' ? back.find((x) => x.side === l.side && x.accountId === l.accountId && x.tax.rate === l.tax.rate) : undefined; return was ? { ...l, tax: was.tax } : l; });
    }
    return this.guarded(async () => {
      await store.updateEntry(who.tenantId, next);
      await store.markReviewed(who.tenantId, [id], who.userId, this.now().toISOString());
      if (learn) await store.saveRule(who.tenantId, learn, who.userId);
      await this.event(who, 'update', id, { before: { date: cur.date, party: cur.party, memo: cur.memo, lines: cur.lines }, after: { date: next.date, party: next.party, memo: next.memo, lines: next.lines } });
      const entry = (await store.getEntry(who.tenantId, id))!;
      await this.putUnits(who, c, entry, input['units']);
      await this.rentals.apply(c).catch((err: unknown) => { this.log.warn('不動産の分を見分けられませんでした', { tenantId: who.tenantId, err }); });
      return { entry };
    });
  }

  /** 手で入れた仕訳・書類の仕訳を取り消す（開いている月だけ。記録は残る）。 */
  async voidEntry(who: BkUser, id: string, reason: unknown): Promise<Fail | { ok: true }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const cur = await this.deps.store.getEntry(who.tenantId, id);
    if (!cur || cur.voidedAt) return { error: NOT_FOUND };
    if (!['manual', 'voucher', 'closing', 'repeat'].includes(cur.source)) return { error: 'もとの記録のある仕訳は、ここでは取り消せません。科目を直すか、もとの記録を取り消してください' };
    return this.guarded(async () => {
      await this.deps.store.voidEntry(who.tenantId, id, this.now().toISOString());
      await this.event(who, 'void', id, { reason: str(reason, 200) });
      return { ok: true as const };
    });
  }

  /** 「確認待ち」を確かめた。AI が決めたものは覚え、次から同じ相手に使う。 */
  async review(who: BkUser, ids: string[]): Promise<Fail | { count: number }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store } = this.deps;
    const list = (await store.listEntries(who.tenantId, { ids: [...new Set(ids)].slice(0, 500) })).filter((e) => !e.reviewedAt);
    const rows = new Map((await store.listBankRows(who.tenantId, { entryIds: list.map((e) => e.id) })).map((r) => [r.entryId!, r]));
    const banks = new Set((await store.listBankAccounts(who.tenantId)).map((b) => b.accountId));
    const accounts = new Map((await store.listAccounts(who.tenantId)).map((a) => [a.id, a]));
    const table = effectiveTaxTable(await (this.deps.taxTable?.() ?? Promise.resolve(null)).catch(() => null));
    for (const e of list) {
      const row = rows.get(e.id);
      const other = e.lines.filter((l) => !banks.has(l.accountId));
      const a = accounts.get(other[0]?.accountId ?? '');
      const key = row ? partyKey(row.description) : '';
      if (e.decided !== 'ai' || !row || other.length !== 1 || other[0]!.ref || !a || key.length < 2) continue;
      const tax = TAXES.find((t) => { const x = taxFor(a, t, e.date, table, null); return x.kind === other[0]!.tax.kind && x.rate === other[0]!.tax.rate; }) ?? a.tax;
      await store.saveRule(who.tenantId, { key, direction: row.amount > 0 ? 'in' : 'out', accountId: a.id, party: e.party, taxDefault: tax, qualified: null }, who.userId);
    }
    await store.markReviewed(who.tenantId, list.map((e) => e.id), who.userId, this.now().toISOString());
    for (const e of list) await this.event(who, 'review', e.id);
    return { count: list.length };
  }

  // ---- 口座と明細（第58.5節） ----------------------------------------------------------------------

  /** 口座かカードを足す・名前を直す。 */
  async saveBank(who: BkUser, input: Record<string, unknown>): Promise<Fail | { bank: BkBankAccount }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store } = this.deps;
    const [accounts, banks] = [await this.accountsOf(who.tenantId), await store.listBankAccounts(who.tenantId)];
    const cur = banks.find((b) => b.id === input['id']);
    const name = str(input['name'], 30);
    const last4 = str(input['last4'], 4);
    if (!name) return { error: '口座の名前を入れてください' };
    if (last4 && !/^\d{4}$/.test(last4)) return { error: '番号は下 4 桁だけを入れてください' };
    if (!cur && banks.length >= BK_LIMITS.bankAccountsMax) return { error: `口座は ${BK_LIMITS.bankAccountsMax} までです` };
    if (cur) {
      const bank = { ...cur, name, last4 };
      await store.saveBankAccount(who.tenantId, bank);
      await this.event(who, 'bank', '', { name });
      return { bank };
    }
    const kind = input['kind'] === 'card' ? 'card' : 'bank';
    const id = randomUUID();
    const label = `${kind === 'card' ? '未払金' : '普通預金'}（${name}）`;
    if (accounts.some((a) => a.name === label)) return { error: '同じ名前の口座があります' };
    const accountId = `${kind}-${id.slice(0, 8)}`;
    const near = accounts.find((a) => a.role === (kind === 'card' ? 'accrued' : 'cash'))!;
    await store.saveAccounts(who.tenantId, [{ id: accountId, name: label, section: kind === 'card' ? 'current-liability' : 'current-asset', role: null, tax: 'none', variable: false, active: true, sort: near.sort + 1 + banks.filter((b) => b.kind === kind).length }]);
    const bank: BkBankAccount = { id, kind, name, last4, accountId, layout: null, createdAt: this.now().toISOString() };
    await store.saveBankAccount(who.tenantId, bank);
    await this.event(who, 'bank', '', { name });
    return { bank };
  }

  /**
   * 明細の CSV（か Excel）を入れ、仕訳にする。重なる期間を入れても、同じ行は 1 度しか入らない。
   *
   * @remarks 銀行のログインの情報は受け取らない。列の並びは、決まった規則で分からないときだけ AI に 1 度尋ねて覚える
   */
  async importStatement(who: BkUser, bankId: string, file: { bytes: Uint8Array; kind: 'csv' | 'xlsx'; name: string }): Promise<Fail | { added: number; same: number; from: string; to: string; posted: number; message: string }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store } = this.deps;
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    const bank = c.banks.find((b) => b.id === bankId);
    if (!bank) return { error: '口座が見つかりません' };
    if (file.bytes.length === 0 || file.bytes.length > BK_LIMITS.fileBytes) return { error: 'ファイルが大きすぎます（5 MB まで）' };
    const sheet = await readSheet(file.bytes, file.kind, { maxRows: BK_LIMITS.rowsPerFile + 50 }).catch(() => null);
    if (!sheet || sheet.rows.length === 0) return { error: 'ファイルを読めませんでした。銀行かカード会社の画面から落とした CSV を選んでください' };
    if (sheet.totalRows > BK_LIMITS.rowsPerFile) return { error: `1 つのファイルは ${BK_LIMITS.rowsPerFile.toLocaleString('ja-JP')} 行までです。期間を短くして落としてください` };
    let layout = bank.layout && layoutWorks(sheet.rows, bank.layout) ? bank.layout : detectLayout(sheet.rows);
    if (!layout) {
      try { layout = await askLayout(await this.deps.llmFor(who.tenantId), sheet.rows); } catch (err) { this.log.warn('明細の列の並びを AI に尋ねられませんでした', { tenantId: who.tenantId, err }); }
    }
    if (!layout) return { error: '明細の列の並びが分かりませんでした。日付・摘要・入金・出金の列があるファイルか確かめてください' };
    const { rows, bad } = readStatement(sheet.rows, layout, bank.kind === 'card');
    if (rows.length === 0) return { error: 'ファイルに、読める取引がありませんでした' };
    const [from, to] = [rows[0]!.date, rows.at(-1)!.date];
    const fileId = randomUUID();
    const stamp = this.now().getTime();
    const fresh = await store.addBankRows(who.tenantId,
      { id: fileId, bankAccountId: bank.id, name: str(file.name, 200), sha256: createHash('sha256').update(file.bytes).digest('hex'), firstOn: from, lastOn: to, rowCount: rows.length, importedBy: who.userId, importedAt: this.now().toISOString() },
      rows.map((r, i) => ({ id: randomUUID(), bankAccountId: bank.id, fileId, date: r.date, ord: stamp * 1000 + i, description: r.description, amount: r.amount, balance: r.balance, key: r.key })));
    if (JSON.stringify(layout) !== JSON.stringify(bank.layout)) await store.setLayout(who.tenantId, bank.id, layout);
    await this.event(who, 'import', '', { bank: bank.name, from, to, added: fresh.length });
    const r = await this.sync(who.tenantId);
    const before = rows.filter((x) => x.date < c.startDay).length;
    return {
      added: fresh.length, same: rows.length - fresh.length, from, to, posted: r.added,
      message: [bad > 0 ? `${bad} 行は額を読めなかったため入れていません` : '', before > 0 ? `付け始める前の ${before} 行は、仕訳にしていません` : '', r.message].filter(Boolean).join('。'),
    };
  }

  // ---- 受け取った請求書と領収書（第58.5節） -------------------------------------------------------------

  /** 受け取った請求書・領収書を保管し、読み取って帳簿に入れる。明細に同じ支払いがあれば、そこに付ける。 */
  async addVoucher(who: BkUser, file: { bytes: Uint8Array; kind: BkVoucher['kind']; name: string }): Promise<Fail | { voucher: BkVoucher; entry: BkEntry | null; message: string }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store } = this.deps;
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    if (file.bytes.length === 0 || file.bytes.length > BK_LIMITS.voucherBytes) return { error: 'ファイルが大きすぎます（10 MB まで）' };
    const bytes = file.kind === 'jpeg' ? stripPhotoInfo(file.bytes) : file.bytes;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const same = await store.voucherBySha(who.tenantId, sha256);
    if (same) {
      const entry = (await store.listEntries(who.tenantId, { limit: 5000 })).find((e) => e.voucherId === same.id) ?? null;
      return { voucher: same, entry, message: '同じファイルを、前に入れています' };
    }
    let read: VoucherReading;
    let note = '';
    try { read = await readVoucher(await this.deps.llmFor(who.tenantId), bytes, VOUCHER_MIME[file.kind], c.accounts, c.table); } catch (err) {
      this.log.warn('受け取った書類を読み取れませんでした', { tenantId: who.tenantId, err });
      read = { kind: 'unavailable', date: null, dueOn: null, party: '', amount: null, taxLines: [], invoiceNumber: '', cash: false, accountId: null, tax: 'standard', what: '' };
    }
    if (read.kind === 'unavailable') note = '書類を読み取れませんでした';
    else if (read.kind === 'none') note = '請求書か領収書と分かりませんでした';
    else if (!read.date || read.amount === null) note = `${[read.date ? '' : '日付', read.amount === null ? '額' : ''].filter(Boolean).join('と')}を読めませんでした`;
    const voucher: BkVoucher = {
      id: randomUUID(), kind: file.kind, bytes: bytes.length, sha256, name: str(file.name, 200), date: read.date, dueOn: read.dueOn, party: read.party, amount: read.amount, taxLines: read.taxLines, invoiceNumber: read.invoiceNumber, note, uploadedBy: who.userId, uploadedAt: this.now().toISOString(),
    };
    await this.deps.files.put(who.tenantId, accountingVoucherKey(voucher.id), bytes);
    await store.addVoucher(who.tenantId, voucher);
    if (note) return { voucher, entry: null, message: `${note}。書類は残したので、日付と額を入れてください` };
    return this.guarded(async () => {
      const r = await this.postVoucher(who, c, voucher, { accountId: read.accountId, tax: read.tax, cash: read.cash, what: read.what, byAi: true });
      return { voucher, ...r };
    });
  }

  private async postVoucher(who: BkUser, c: Ctx, v: BkVoucher, o: { accountId: string | null; tax: BkTaxDefault; cash: boolean; what: string; byAi: boolean }): Promise<{ entry: BkEntry | null; message: string }> {
    const { store } = this.deps;
    if (!v.date || v.amount === null) return { entry: null, message: '日付と額を入れてください' };
    const qualified = v.invoiceNumber ? true : null;
    const near = (await store.listEntries(c.tenantId, { source: 'bank', from: this.shift(v.date, -BK_LIMITS.transferDays), to: this.shift(v.date, BK_LIMITS.voucherDays) })).filter((e) => !e.voucherId && sumDebit(e.lines) === v.amount);
    const hit = near.filter((e) => sameParty(v.party, e.party) || sameParty(v.party, e.memo));
    if (!o.cash && hit.length === 1) return { entry: await this.attachTo(who, c, hit[0]!, v), message: `${hit[0]!.date} の明細（${hit[0]!.memo}）に付けました` };
    if (v.date < c.startDay) return { entry: null, message: `帳簿を付け始めた ${monthText(c.start)}より前の書類です。仕訳は作っていません` };
    const account = c.accounts.find((a) => a.id === o.accountId && a.active) ?? c.accounts.find((a) => a.role === 'suspense-paid')!;
    const known = !!o.accountId && account.id === o.accountId;
    const parts = v.taxLines.length > 0 ? v.taxLines.map((l) => ({ amount: l.amount, rate: l.rate as number | null })) : [{ amount: v.amount, rate: null }];
    const lines = [
      ...parts.flatMap((p) => {
        const t = !c.taxable || !known ? BK_NO_TAX : taxFor(account, account.tax === 'none' ? 'none' : o.tax, v.date!, c.table, qualified);
        return taxedLine('debit', account.id, p.amount, p.rate === null || t.kind !== 'purchase' ? t : p.rate === 0 ? BK_NO_TAX : { ...t, rate: p.rate });
      }),
      ...line('credit', accountOf(c.accounts, o.cash ? 'cash' : 'accrued'), v.amount, o.cash ? {} : { ref: `voucher:${v.id}` }),
    ];
    const twin = near[0] ? `同じ額の明細 ${bkEntryNumber(near[0].no)}（${near[0].memo}）があります。同じ支払いなら、つないでください` : '';
    const entry = await store.addEntry(c.tenantId, this.place(c, {
      date: v.date, party: v.party, memo: o.what, source: 'voucher', sourceId: v.id, voucherId: v.id, decided: o.byAi ? (known ? 'ai' : 'unknown') : 'user', reason: twin || (known ? '' : '科目を決められませんでした'), lines,
    }), who.userId);
    if (entry) await this.event(who, 'create', entry.id, { voucherId: v.id });
    return { entry, message: twin };
  }

  /** 証憑を仕訳に付け、登録番号と税率ごとの額が読めていれば、消費税の区分も直す（開いている月だけ）。 */
  private async attachTo(who: BkUser, c: Ctx, e: BkEntry, v: BkVoucher): Promise<BkEntry> {
    const { store } = this.deps;
    await store.setVoucher(c.tenantId, e.id, v.id);
    const own = new Set(c.banks.map((b) => b.accountId));
    const other = e.lines.filter((l) => !own.has(l.accountId));
    if (this.isOpen(c, e.date) && other.length === 1 && other[0]!.tax.kind === 'purchase') {
      const l = other[0]!;
      const t = { ...l.tax, deduct: v.invoiceNumber ? 100 : l.tax.deduct, verified: l.tax.verified || !!v.invoiceNumber };
      const split = v.taxLines.length > 0 && v.taxLines.reduce((n, x) => n + x.amount, 0) === l.amount ? v.taxLines.flatMap((x) => taxedLine(l.side, l.accountId, x.amount, x.rate === 0 ? BK_NO_TAX : { ...t, rate: x.rate })) : [{ ...l, tax: t }];
      const lines = e.lines.flatMap((x) => (x === l ? split : [x]));
      if (JSON.stringify(lines) !== JSON.stringify(e.lines)) await store.updateEntry(c.tenantId, { ...e, lines });
    }
    await this.event(who, 'attach', e.id, { voucherId: v.id });
    return (await store.getEntry(c.tenantId, e.id))!;
  }

  /** 書類を、明細の仕訳とつなぐ（書類から作った仕訳があれば取り消す）。 */
  async attach(who: BkUser, voucherId: string, entryId: string): Promise<Fail | { entry: BkEntry }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store } = this.deps;
    const c = await this.load(who.tenantId);
    const [v, e] = [await store.getVoucher(who.tenantId, voucherId), await store.getEntry(who.tenantId, entryId)];
    if (!c || !v || !e || e.voidedAt) return { error: NOT_FOUND };
    if (e.voucherId && e.voucherId !== v.id) return { error: 'この仕訳には、もう別の書類が付いています' };
    return this.guarded(async () => {
      const own = (await store.listEntries(who.tenantId, { source: 'voucher' })).find((x) => x.voucherId === v.id && x.id !== e.id);
      if (own) { await store.voidEntry(who.tenantId, own.id, this.now().toISOString()); await this.event(who, 'void', own.id, { reason: `明細の仕訳 ${bkEntryNumber(e.no)} とつないだ` }); }
      let entry = e;
      // 書類の科目のほうが確かなので、明細の仕訳が分からないままなら写す
      if (own && e.decided === 'unknown') {
        const keep = e.lines.filter((l) => c.banks.some((b) => b.accountId === l.accountId));
        entry = { ...e, party: own.party || e.party, decided: 'ai', reason: '付けた書類の科目', lines: [...own.lines.filter((l) => l.ref !== `voucher:${v.id}`), ...keep] };
        await store.updateEntry(who.tenantId, entry);
      }
      return { entry: await this.attachTo(who, c, entry, v) };
    });
  }

  /** まだ仕訳になっていない書類に、日付や額を入れて仕訳にする。 */
  async fillVoucher(who: BkUser, id: string, input: Record<string, unknown>): Promise<Fail | { entry: BkEntry | null; message: string }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const c = await this.load(who.tenantId);
    const v = await this.deps.store.getVoucher(who.tenantId, id);
    if (!c || !v) return { error: '書類が見つかりません' };
    if (!(await this.deps.store.looseVouchers(who.tenantId)).some((x) => x.id === id)) return { error: 'この書類は、もう仕訳に付いています' };
    const date = str(input['date'], 10);
    const amount = Number(input['amount']);
    if (!isDay(date) || date > this.today()) return { error: '日付を正しく入れてください' };
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > BK_LIMITS.amountMax) return { error: '額は 1 円以上の整数で入れてください' };
    const a = c.accounts.find((x) => x.id === input['accountId'] && x.active);
    if (!a) return { error: '科目を選んでください' };
    const due = input['dueOn'] === undefined ? v.dueOn : str(input['dueOn'], 10) || null;
    if (due !== null && (!isDay(due) || due < date)) return { error: '支払期限を正しく入れてください' };
    const next: BkVoucher = { ...v, date, dueOn: due, amount, party: str(input['party'], BK_LIMITS.partyChars), taxLines: amount === v.amount ? v.taxLines : [], note: '' };
    return this.guarded(async () => {
      await this.deps.store.updateVoucher(who.tenantId, next);
      return this.postVoucher(who, c, next, { accountId: a.id, tax: TAXES.find((t) => t === input['tax']) ?? a.tax, cash: input['cash'] === true, what: str(input['memo'], BK_LIMITS.memoChars), byAi: false });
    });
  }

  /** まだどの仕訳にも付いていない書類。 */
  async looseVouchers(who: BkUser): Promise<BkVoucher[]> { return (await this.isOfficer(who)) ? this.deps.store.looseVouchers(who.tenantId) : []; }

  /** 証憑の中身（経理の担当だけ）。 */
  async voucherFile(who: BkUser, id: string): Promise<{ bytes: Uint8Array; kind: BkVoucher['kind'] } | null> {
    const v = (await this.isOfficer(who)) ? await this.deps.store.getVoucher(who.tenantId, id) : null;
    const bytes = v && await this.deps.files.get(who.tenantId, accountingVoucherKey(id));
    return v && bytes ? { bytes, kind: v.kind } : null;
  }

  // ---- 使い始め（第58.12節）と設定 -------------------------------------------------------------------

  /** 始めの残高（科目の立つ側を正とする）。 */
  async opening(who: BkUser): Promise<Fail | { date: string; rows: { accountId: string; amount: number }[] }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    const e = (await this.deps.store.listEntries(who.tenantId, { source: 'opening' }))[0];
    const byId = new Map(c.accounts.map((a) => [a.id, a]));
    return { date: bkMonthEnd(bkShiftMonth(c.start, -1)), rows: (e?.lines ?? []).map((l) => ({ accountId: l.accountId, amount: signed(l) * (bkIsDebit(byId.get(l.accountId)?.section ?? 'equity') ? 1 : -1) })) };
  }

  /** 決算書か試算表から、始めの残高の案を読む。まだ入れない。 */
  async readOpening(who: BkUser, file: { bytes: Uint8Array; kind: 'csv' | 'xlsx' | BkVoucher['kind'] }): Promise<Fail | { rows: { accountId: string | null; name: string; section: BkSection; amount: number }[]; gap: number }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    let list;
    try {
      const llm = await this.deps.llmFor(who.tenantId);
      if (file.kind === 'csv' || file.kind === 'xlsx') {
        const s = await readSheet(file.bytes, file.kind, { maxRows: 500 });
        list = await readOpening(llm, { text: s.rows.map((r) => r.map((x) => String(x ?? '')).join('\t')).join('\n') });
      } else list = await readOpening(llm, { bytes: file.bytes, mimeType: VOUCHER_MIME[file.kind] });
    } catch (err) {
      this.log.warn('始めの残高を読み取れませんでした', { tenantId: who.tenantId, err });
      return { error: '資料を読み取れませんでした。残高を手で入れてください' };
    }
    if (list.length === 0) return { error: '資料から、科目と残高を読み取れませんでした。残高を手で入れてください' };
    const same = list.map((r) => c.accounts.find((a) => accountKey(a.name) === accountKey(r.name))?.id ?? null);
    // 「給与手当」のような別の呼び方は、標準の科目に合わせる（似た科目を 2 つ作らない。第58.24.1節）
    const rows = list.map((r, i) => {
      const std = same[i] ? undefined : bkByName(r.name);
      const id = same[i] ?? (std && std.section === r.section && c.accounts.some((a) => a.id === std.id) && !same.includes(std.id) ? std.id : null);
      if (id) same[i] = id;
      return { ...r, accountId: id };
    });
    return { rows, gap: rows.reduce((n, r) => n + (bkIsDebit(r.section) ? r.amount : -r.amount), 0) };
  }

  /** 始めの残高を入れる（入れ直す）。左右の合計が合わなければ入れない。どの月も締めていない間だけ。 */
  async saveOpening(who: BkUser, input: unknown): Promise<Fail | { ok: true }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store } = this.deps;
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    if (c.periods.length > 0) return { error: '締めた月があるため、始めの残高は変えられません' };
    if (!Array.isArray(input) || input.length > BK_LIMITS.accountsMax) return { error: '残高を入れてください' };
    const added: BkAccount[] = [];
    const sums = new Map<string, number>();
    for (const r of input.map(obj)) {
      const amount = Number(r['amount']);
      if (!Number.isSafeInteger(amount) || Math.abs(amount) > BK_LIMITS.amountMax) return { error: '残高は円の整数で入れてください' };
      if (amount === 0) continue;
      let a = c.accounts.find((x) => x.id === r['accountId']);
      if (!a) {
        const name = str(r['name'], 40);
        const section = Object.hasOwn(BK_SECTION_LABELS, String(r['section'])) ? r['section'] as BkSection : null;
        if (!name || !section) return { error: '科目を選んでください' };
        a = [...c.accounts, ...added].find((x) => x.name === name);
        if (!a) { a = this.newAccount([...c.accounts, ...added], name, section); added.push(a); }
      }
      sums.set(a.id, (sums.get(a.id) ?? 0) + (bkIsDebit(a.section) ? amount : -amount));
    }
    const gap = [...sums.values()].reduce((n, x) => n + x, 0);
    if (gap !== 0) return { error: `左（資産と費用）と右（負債・純資産と収益）の合計が ${yen(Math.abs(gap))} 合いません` };
    const lines = [...sums].flatMap(([id, n]) => line('debit', id, n));
    return this.guarded(async () => {
      if (added.length > 0) await store.saveAccounts(who.tenantId, added);
      for (const e of await store.listEntries(who.tenantId, { source: 'opening' })) await store.voidEntry(who.tenantId, e.id, this.now().toISOString());
      if (lines.length > 0) await store.addEntry(who.tenantId, { date: bkMonthEnd(bkShiftMonth(c.start, -1)), party: '', memo: '始めの残高', source: 'opening', sourceId: '', decided: 'user', reason: '', lines }, who.userId);
      await this.event(who, 'opening', '', { rows: lines.length });
      return { ok: true as const };
    });
  }

  private newAccount(all: BkAccount[], name: string, section: BkSection, tax: BkTaxDefault = 'none', variable = false): BkAccount {
    const sort = Math.max(0, ...all.filter((a) => a.section === section).map((a) => a.sort)) + 1;
    return { id: `a-${randomUUID().slice(0, 8)}`, name, section, role: null, tax, variable: variable && (section === 'cogs' || section === 'sga'), active: true, sort };
  }

  /** 科目を足す・名前などを直す。区分は足すときだけ決められ、M2Office が使う科目は止められない。 */
  async saveAccount(who: BkUser, input: Record<string, unknown>): Promise<Fail | { accounts: BkAccount[] }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const list = await this.accountsOf(who.tenantId);
    const cur = list.find((a) => a.id === input['id']);
    const name = input['name'] === undefined && cur ? cur.name : str(input['name'], 40);
    if (!name) return { error: '科目の名前を入れてください' };
    if (list.some((a) => a.name === name && a.id !== cur?.id)) return { error: `「${name}」は、もうあります` };
    const tax = TAXES.find((t) => t === input['tax']) ?? cur?.tax ?? 'none';
    let next: BkAccount;
    const kin = input['kin'] === undefined ? cur?.kin ?? null : AccountingAccounts.kinOf(cur?.section ?? input['section'] as BkSection, input['kin']);
    if (kin === undefined) return { error: '仲間の科目を選び直してください' };
    if (cur) {
      if (input['active'] === false && (cur.role || (await this.deps.store.listBankAccounts(who.tenantId)).some((b) => b.accountId === cur.id))) return { error: 'M2Office が使う科目なので、止められません（名前は変えられます）' };
      next = { ...cur, name, tax, active: input['active'] === undefined ? cur.active : input['active'] === true, variable: input['variable'] === undefined ? cur.variable : input['variable'] === true && (cur.section === 'cogs' || cur.section === 'sga') };
      if (!bkStandard(cur.id)) { if (kin) next.kin = kin; else delete next.kin; }
    } else {
      if (!Object.hasOwn(BK_SECTION_LABELS, String(input['section']))) return { error: '科目の区分を選んでください' };
      if (list.length >= BK_LIMITS.accountsMax) return { error: `科目は ${BK_LIMITS.accountsMax} までです` };
      next = this.newAccount(list, name, input['section'] as BkSection, tax, input['variable'] === true);
      if (kin) next.kin = kin;
    }
    await this.deps.store.saveAccounts(who.tenantId, [next]);
    await this.event(who, 'account', '', { name, before: cur ?? null });
    return { accounts: await this.accountsOf(who.tenantId) };
  }

  /** 会社の覚え（相手の言葉と科目）。 */
  async rules(who: BkUser): Promise<BkRule[]> { return (await this.isOfficer(who)) ? this.deps.store.listRules(who.tenantId) : []; }

  /** 覚えを削除する。前の仕訳は変わらない。 */
  async deleteRule(who: BkUser, id: string): Promise<Fail | { ok: boolean }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const ok = await this.deps.store.deleteRule(who.tenantId, id);
    if (ok) await this.event(who, 'rule', '', { deleted: id });
    return { ok };
  }

  /** 会社の設定を変える。経理の担当の人は管理者か担当、見るだけの人とほかは担当だけが変えられる。 */
  async updateSettings(who: BkUser, input: Record<string, unknown>): Promise<Fail | { settings: AccountingSettings }> {
    const roles = await this.roles(who);
    if (!roles) return { error: UNAVAILABLE };
    const { repo, store } = this.deps;
    const cur = (await repo.getTenantSettings(who.tenantId)).accounting;
    const next: AccountingSettings = { ...cur };
    const keys = ['startMonth', 'taxpayer', 'taxRule', 'taxMethod', 'viewerUserIds', 'sole'].filter((k) => input[k] !== undefined);
    if (keys.length > 0 && !roles.officer) return { error: OFFICER_ONLY };
    const active = new Set((await repo.listUsers(who.tenantId)).filter((u) => u.status === 'active').map((u) => u.id));
    const ids = (v: unknown) => (Array.isArray(v) ? v : []).map(String).filter((id) => active.has(id)).slice(0, 20);
    if (input['officerUserIds'] !== undefined) {
      if (!roles.officer && !roles.admin) return { error: OFFICER_ONLY };
      const before = await this.officers(who.tenantId);
      next.officerUserIds = ids(input['officerUserIds']);
      // 管理者が自分を担当に足すこともできるので、いまの担当に必ず知らせる
      const me = await repo.findUserById(who.tenantId, who.userId);
      if (JSON.stringify(next.officerUserIds) !== JSON.stringify(cur.officerUserIds)) await this.notify(who.tenantId, before.map((u) => u.id).filter((id) => id !== who.userId), '会計の経理の担当が変わりました', `${me?.displayName ?? ''}さんが変えました。[帳簿を開く](/accounting)`);
    }
    if (input['viewerUserIds'] !== undefined) next.viewerUserIds = ids(input['viewerUserIds']);
    const periods = await store.listPeriods(who.tenantId);
    if (input['startMonth'] !== undefined && input['startMonth'] !== cur.startMonth) {
      const m = str(input['startMonth'], 7);
      if (!isMonth(m)) return { error: '付け始める月を選んでください' };
      if (m > this.today().slice(0, 7)) return { error: '付け始める月は、今月までで選んでください' };
      if (periods.length > 0) return { error: '締めた月があるため、付け始める月は変えられません' };
      next.startMonth = m;
    }
    const pick = <T extends string>(v: unknown, list: readonly T[]): T | null => list.find((x) => x === v) ?? null;
    if (input['taxpayer'] !== undefined) next.taxpayer = pick(input['taxpayer'], ['taxable', 'exempt'] as const);
    if (input['taxRule'] !== undefined) {
      const rule = pick(input['taxRule'], ['general', 'simple'] as const);
      // 届け出て年度から変わった会社では、いま効いている年度の分を直す（前の年度の計算は変えない）
      const now = [...(cur.taxRuleChanges ?? [])].filter((x) => x.from <= this.today().slice(0, 7)).sort((a, b) => b.from.localeCompare(a.from))[0];
      if (now && rule) next.taxRuleChanges = cur.taxRuleChanges.map((x) => (x.from === now.from ? { ...x, rule } : x));
      else if (!now) next.taxRule = rule;
    }
    if (input['taxMethod'] !== undefined) next.taxMethod = pick(input['taxMethod'], ['included', 'excluded'] as const);
    if (input['sole'] !== undefined) {
      const sole = readSole(input['sole'], bkSoleOf(cur));
      if ('error' in sole) return sole;
      next.sole = sole;
    }
    const fy = periods.at(-1);
    if (fy && cur.taxpayer !== null && (next.taxpayer !== cur.taxpayer || (next.taxMethod !== cur.taxMethod && cur.taxMethod !== null)) && fy.status !== 'locked') {
      return { error: '締めた月のある年度の途中では、課税か免税かと、税込か税抜かを変えられません（前の月の損益が変わるため）。年度を閉じてから変えてください' };
    }
    await repo.saveTenantSettings(who.tenantId, 'accounting', next, who.userId);
    await this.event(who, 'settings', '', { keys: Object.keys(input).filter((k) => k in next) });
    await this.audit(who, 'settings', 'accounting', { keys: Object.keys(input).filter((k) => k in next) });
    if (next.startMonth && next.startMonth !== cur.startMonth) await this.moveStart(who, next.startMonth);
    return { settings: next };
  }

  /** 付け始める月を変えたとき、始めの残高の日付を合わせ、前になった仕訳を取り消す。 */
  private async moveStart(who: BkUser, month: string): Promise<void> {
    const { store } = this.deps;
    await this.accountsOf(who.tenantId);
    const day = bkMonthEnd(bkShiftMonth(month, -1));
    for (const e of await store.listEntries(who.tenantId, { source: 'opening' })) await store.updateEntry(who.tenantId, { ...e, date: day });
    for (const e of await store.listEntries(who.tenantId, { to: day })) if (e.source !== 'opening') await store.voidEntry(who.tenantId, e.id, this.now().toISOString());
  }

  /**
   * 給与の合計を帳簿につなぐ・外す。**人事の担当だけ**ができる（第58.5節、Q-545）。
   *
   * @param input.confirmed 1〜2 人の会社で、合計から個人の額が分かることを確かめたか
   */
  async setPayroll(who: BkUser, input: { linked?: unknown; units?: unknown; confirmed?: unknown }): Promise<Fail | { linked: boolean } | { confirm: string }> {
    if (!(await this.roles(who))?.hr) return { error: '給与をつなげるのは、人事の担当だけです' };
    const { repo } = this.deps;
    const cur = (await repo.getTenantSettings(who.tenantId)).accounting;
    if (input.units !== undefined) return this.setPayrollUnits(who, cur, input.units === true);
    const linked = input.linked === true;
    if (linked && input.confirmed !== true) {
      const people = (await this.deps.employees.listEmployees(who.tenantId)).filter((e) => e.status === 'active').length;
      const readers = [...new Set([...(await this.officers(who.tenantId)).map((u) => u.displayName)])].join('・');
      return { confirm: `帳簿に渡すのは、給与・賞与・預かった税金と保険料の会社の合計だけです。名前と 1 人ずつの額は渡しません。見られるのは経理の担当（${readers}）と、担当が許した人です。`
        + `${people <= 2 ? `**従業員が ${people} 人なので、合計から個人の額が分かります。**本人に伝えてから、つないでください。` : ''}` };
    }
    await repo.saveTenantSettings(who.tenantId, 'accounting', { ...cur, payroll: linked ? { linked: true, by: who.userId, at: this.now().toISOString() } : { linked: false, by: null, at: null } }, who.userId);
    await this.event(who, 'settings', '', { payroll: linked });
    await this.audit(who, linked ? 'payroll_on' : 'payroll_off', 'accounting');
    if (!linked) await this.units.dropPayroll(who.tenantId);
    if (linked) void this.sync(who.tenantId).catch((err: unknown) => this.log.warn('給与を帳簿に入れられませんでした', { tenantId: who.tenantId, err }));
    return { linked };
  }

  /** 部門ごとの給与の合計を受け取る・やめる（第58.31.6節）。やめると、届いていた部門の合計を消す。 */
  private async setPayrollUnits(who: BkUser, cur: AccountingSettings, on: boolean): Promise<Fail | { linked: boolean }> {
    if (!cur.payroll.linked) return { error: '先に、給与の合計を帳簿につないでください' };
    await this.deps.repo.saveTenantSettings(who.tenantId, 'accounting', { ...cur, payroll: { ...cur.payroll, units: on } }, who.userId);
    await this.event(who, 'settings', '', { payrollUnits: on });
    await this.audit(who, 'payroll_units', 'accounting', { on });
    if (!on) await this.units.dropPayroll(who.tenantId);
    else { const c = await this.load(who.tenantId); if (c) await this.units.apply(c); }
    return { linked: true };
  }

  // ---- 点検と締め（第58.7節・第58.8節） -----------------------------------------------------------------

  private async books(c: Ctx, to?: string): Promise<Books> {
    return { accounts: c.accounts, totals: await this.deps.store.monthTotals(c.tenantId, to ? bkMonthEnd(to) : undefined), settings: { ...c.settings, fiscalStartMonth: c.fiscalStartMonth } };
  }

  private async checksOf(c: Ctx, month: string): Promise<BkCheck[]> {
    const { store } = this.deps;
    const end = bkMonthEnd(month);
    const [entries, opening, unposted, state, docs, books] = await Promise.all([
      store.listEntries(c.tenantId, { from: `${bkShiftMonth(month, -3)}-01`, to: end, asc: true }), store.countEntries(c.tenantId, { source: 'opening' }), store.listBankRows(c.tenantId, { withoutEntry: true, from: c.startDay, to: end }),
      store.getState(c.tenantId), this.docs(c.tenantId), this.books(c, month),
    ]);
    const banks = await Promise.all(c.banks.map(async (bank) => ({
      bank, rows: await store.listBankRows(c.tenantId, { bankAccountId: bank.id, from: c.startDay, to: end }), entries: await store.listEntries(c.tenantId, { accountId: bank.accountId, to: end, asc: true }),
    })));
    const t = trialBalance(books, c.start, month);
    const left = (role: 'suspense-paid' | 'suspense-received') => t.rows.find((r) => r.accountId === accountOf(c.accounts, role))?.closing ?? 0;
    const unbilled = docs.filter((d) => d.kind === 'delivery' && !d.invoiceId && d.issuedOn.startsWith(month));
    const payrollUnlinked = !c.settings.payroll.linked && (await this.deps.payroll.listRuns(c.tenantId)).some((r) => (r.kind === 'monthly' || r.kind === 'bonus') && (r.status === 'confirmed' || r.status === 'paid') && (r.kind === 'monthly' ? r.periodEnd : r.payDate).startsWith(month));
    return checkMonth({
      month, settings: { ...c.settings, taxRule: bkTaxRuleAt(c.settings, month) }, accounts: c.accounts, entries, hasOpening: opening > 0, banks, unposted: unposted.length, suspense: { paid: left('suspense-paid'), received: left('suspense-received') },
      unbilled: { count: unbilled.length, amount: unbilled.reduce((n, d) => n + d.subtotal, 0) }, payrollUnlinked, syncError: state.syncError,
    });
  }

  /** 次に締める月の点検。 */
  async checks(who: BkUser, month?: string): Promise<Fail | { month: string; checks: BkCheck[]; canClose: boolean; why: string }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    const m = month && isMonth(month) && month >= c.start ? month : c.open;
    const checks = await this.checksOf(c, m);
    const why = m < c.open ? 'この月は締めてあります' : m > c.open ? `先に ${monthText(c.open)}を締めてください` : bkMonthEnd(m) >= this.today() ? 'まだ月の途中です。月が終わってから締めます' : checks.some((x) => x.level === 'stop') ? '残高が合うまで締められません' : '';
    return { month: m, checks, canClose: why === '', why };
  }

  /** 月を締める（お金の確定。人が画面で押したときだけ呼ぶ）。 */
  async close(who: BkUser, month: string): Promise<Fail | { month: string; next: string }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    await this.sync(who.tenantId);
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    // 個人事業は、締める前に、その月の按分の仕訳を作り直す（第61.7節）
    if (c.form === 'sole' && this.isOpen(c, `${month}-01`)) await this.applyShares(c, month);
    const print = await this.deps.store.fingerprint(who.tenantId, month);
    const r = await this.checks(who, month);
    if ('error' in r) return r;
    if (r.month !== month || !r.canClose) return { error: r.why || `${monthText(r.month)}を締めてください` };
    const ok = await this.deps.store.closeMonth(who.tenantId, { month, status: 'closed', closedBy: who.userId, closedAt: this.now().toISOString() }, print);
    if (!ok) return { error: '点検の間に仕訳が変わりました。もう一度確かめてから締めてください' };
    await this.event(who, 'close', '', { month, warnings: r.checks.map((x) => x.text) });
    await this.audit(who, 'close', month);
    return { month, next: bkShiftMonth(month, 1) };
  }

  // ---- 家事按分（個人事業。第61.7節） ---------------------------------------------------------------

  /** 按分の一覧（科目の名前を添える）。見られる人だけ。 */
  async shares(who: BkUser): Promise<Fail | { shares: (BkShare & { accountName: string })[] }> {
    if (!(await this.canView(who))) return { error: VIEW_ONLY };
    const accounts = await this.accountsOf(who.tenantId);
    const names = new Map(accounts.map((a) => [a.id, a.name]));
    return { shares: (await this.deps.store.listShares(who.tenantId)).map((x) => ({ ...x, accountName: names.get(x.accountId) ?? x.accountId })) };
  }

  /**
   * 按分を決める（経理の担当だけ）。割合は、根拠の量（事業に使う量と全体の量）を渡せば、ここで計算する。
   *
   * @remarks 危険度: write-internal（帳簿の決まりを変える。額は月の締めで按分の仕訳になる）。個人事業の会社だけ。
   * 同じ科目・相手・年の按分があれば置き換える。締めた月の按分の仕訳は変えない（開け直して締め直せば、作り直す）
   */
  async setShare(who: BkUser, input: { accountId?: unknown; party?: unknown; label?: unknown; businessPct?: unknown; business?: unknown; total?: unknown; basis?: unknown; fromYear?: unknown }): Promise<Fail | { share: BkShare }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    if ((await this.form(who.tenantId)) !== 'sole') return { error: '按分は、個人事業会計で使います' };
    const accounts = await this.accountsOf(who.tenantId);
    const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN);
    const pct = input.businessPct !== undefined && input.businessPct !== null && input.businessPct !== '' ? num(input.businessPct) : sharePct(num(input.business), num(input.total));
    if (pct === null || !Number.isFinite(pct)) return { error: '事業に使う割合か、事業に使う量と全体の量（面積・距離・時間など）を入れてください' };
    const accountId = str(input.accountId, 60);
    const party = str(input.party, 80);
    // 省けば、まだ締めていない最初の月の年（1〜3 月に前の年の決算をしている間は、前の年から使う）
    const open = (await this.load(who.tenantId))?.open ?? this.today().slice(0, 7);
    const year = input.fromYear === undefined || input.fromYear === null || input.fromYear === '' ? Math.min(Number(open.slice(0, 4)), Number(this.today().slice(0, 4))) : num(input.fromYear);
    const same = (await this.deps.store.listShares(who.tenantId)).find((x) => x.accountId === accountId && x.party === party && x.fromYear === year);
    const share: BkShare = { id: same?.id ?? randomUUID(), accountId, party, label: str(input.label, 80), businessPct: Math.floor(pct), basis: str(input.basis, 1000), fromYear: year, updatedBy: who.userId, updatedAt: this.now().toISOString() };
    const why = shareProblem(share, accounts);
    if (why) return { error: why };
    await this.deps.store.saveShare(who.tenantId, share);
    await this.event(who, 'share', '', { label: share.label, accountId, party, pct: share.businessPct, fromYear: year });
    await this.audit(who, 'share', share.id, { accountId, pct: share.businessPct, fromYear: year });
    return { share };
  }

  /** 按分をやめる（経理の担当だけ）。締めた月の按分の仕訳は残る。 */
  async removeShare(who: BkUser, id: string): Promise<Fail | { ok: true }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    if (!(await this.deps.store.deleteShare(who.tenantId, id))) return { error: '按分が見つかりません' };
    await this.event(who, 'share-remove', '', { id });
    await this.audit(who, 'share-remove', id);
    return { ok: true };
  }

  /** その月の按分の仕訳を、いまの按分に合わせる。同じなら何もしない。 */
  private async applyShares(c: Ctx, month: string): Promise<void> {
    const { store } = this.deps;
    const ownerDraw = c.accounts.find((a) => a.role === 'owner-draw');
    if (!ownerDraw) return;
    const { from, to } = monthRange(month);
    const [entries, shares] = await Promise.all([store.listEntries(c.tenantId, { from, to, asc: true }), store.listShares(c.tenantId)]);
    const live = entries.filter((e) => !e.voidedAt);
    const drafts = shareDrafts(month, live, shares, ownerDraw.id);
    const want = new Map(drafts.map((d) => [d.sourceId, d]));
    const sig = (lines: BkLine[]) => JSON.stringify(lines.map((l) => [l.side, l.accountId, l.amount, l.taxAmount, l.tax.kind, l.tax.rate, l.tax.deduct]));
    const at = this.now().toISOString();
    for (const e of live.filter((x) => x.source === 'share' && x.sourceId.startsWith(shareSourceId(month, '')))) {
      const d = want.get(e.sourceId);
      if (d && sig(d.lines) === sig(e.lines) && d.memo === e.memo) { want.delete(e.sourceId); continue; }
      await store.voidEntry(c.tenantId, e.id, at);
    }
    for (const d of want.values()) await store.addEntry(c.tenantId, d, 'system');
  }

  /** 最後に締めた月を、理由を書いて開け直す。閉じた年度は開けられない。 */
  async reopen(who: BkUser, month: string, reason: unknown): Promise<Fail | { month: string }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const why = str(reason, 200);
    if (!why) return { error: '開け直す理由を入れてください' };
    const last = (await this.deps.store.listPeriods(who.tenantId)).at(-1);
    if (!last || last.month !== month) return { error: '開け直せるのは、最後に締めた月だけです' };
    if (last.status === 'locked' || !(await this.deps.store.reopenMonth(who.tenantId, month))) return { error: '閉じた年度の月は、開け直せません' };
    await this.event(who, 'reopen', '', { month, reason: why });
    await this.audit(who, 'reopen', month, { reason: why });
    return { month };
  }

  /** 年度を閉じる。すべての月を締め、決算の仕訳を入れて、決算書を人が確かめてから呼ぶ。 */
  async lockYear(who: BkUser, month: string, matched: boolean): Promise<Fail | { from: string; to: string }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    if (!isMonth(month)) return { error: '年度を選んでください' };
    const fy = bkFiscalYear(month, c.fiscalStartMonth);
    const months = monthsBetween(fy.from < c.start ? c.start : fy.from, fy.to);
    if (fy.to >= c.open) return { error: `${monthText(fy.to)}まで締めてから、年度を閉じてください` };
    const left = await this.closing.left(c, fy.to);
    if (left.length > 0) return { error: `「決算」に、まだ終わっていない項目があります（${left.join('・')}）。当てはまるものが無ければ「該当なし」を押してください` };
    if (!matched) return { error: '決算書の数字を確かめてください' };
    await this.deps.store.lockMonths(who.tenantId, months, who.userId, this.now().toISOString());
    await this.event(who, 'lock', '', { from: fy.from, to: fy.to });
    await this.audit(who, 'lock', fy.to);
    return fy;
  }

  // ---- 帳簿を見る ------------------------------------------------------------------------------

  private cashAccounts(c: Pick<Ctx, 'accounts' | 'banks'>): Set<string> { return new Set([...c.accounts.filter((a) => bkActsAs(a, 'cash')).map((a) => a.id), ...c.banks.filter((b) => b.kind === 'bank').map((b) => b.accountId)]); }

  /** 年度の、月ごとの損益と月末の残り（見られる人だけ）。 */
  async results(who: BkUser, month?: string): Promise<Fail | { from: string; to: string; start: string; results: BkMonthResult[] }> {
    if (!(await this.canView(who))) return { error: VIEW_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    const now = this.today().slice(0, 7);
    const fy = bkFiscalYear(month && isMonth(month) ? month : now, c.fiscalStartMonth);
    const months = monthsBetween(fy.from < c.start ? c.start : fy.from, fy.to > now ? now : fy.to);
    return { ...fy, start: c.start, results: monthResults(await this.books(c, months.at(-1) ?? now), months, new Set(c.periods.map((p) => p.month)), this.cashAccounts(c)) };
  }

  /** 試算表（見られる人だけ）。 */
  async trial(who: BkUser, from: string, to: string, withAdjusting = true): Promise<Fail | { trial: BkTrial; closed: boolean }> {
    if (!(await this.canView(who))) return { error: VIEW_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    if (!isMonth(from) || !isMonth(to) || from > to) return { error: '期間を正しく選んでください' };
    return { trial: trialBalance(await this.books(c, to), from < c.start ? c.start : from, to, withAdjusting), closed: to < c.open };
  }

  /** 決算書（見られる人だけ）。1 つの年度の中の期間で作る。 */
  async statements(who: BkUser, from: string, to: string): Promise<Fail | { statements: BkStatements }> {
    if (!(await this.canView(who))) return { error: VIEW_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    if (!isMonth(from) || !isMonth(to) || from > to) return { error: '期間を正しく選んでください' };
    return { statements: await this.statementsOf(c, from, to) };
  }

  private async statementsOf(c: Ctx, from: string, to: string): Promise<BkStatements> {
    const year = bkFiscalYear(to, c.fiscalStartMonth).from;
    const first = [from, year, c.start].sort().at(-1)!;
    const s = buildStatements(await this.books(c, to), first > to ? to : first, to, this.cashAccounts(c));
    return { ...s, company: c.companyName, closed: to < c.open, locked: c.periods.some((p) => p.month === to && p.status === 'locked') };
  }

  /** 1 つの科目の元帳（経理の担当だけ）。税抜で記帳する会社では、消費税を分けた額で出す。 */
  async ledger(who: BkUser, accountId: string, from: string, to: string): Promise<Fail | { account: BkAccount; opening: number; rows: { id: string; no: number; date: string; party: string; memo: string; other: string; debit: number; credit: number; balance: number }[] }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const c = await this.load(who.tenantId);
    const account = c?.accounts.find((a) => a.id === accountId);
    if (!c || !account || !isMonth(from) || !isMonth(to) || from > to) return { error: '科目と期間を正しく選んでください' };
    const entries = await this.deps.store.listEntries(who.tenantId, { from: monthRange(from).from, to: monthRange(to).to, asc: true });
    return { account, ...ledgerRows(account, entries.filter((e) => e.source !== 'opening'), await this.books(c, to), from, to) };
  }

  /** 画面の初めに出す様子。 */
  async overview(who: BkUser): Promise<Fail | {
    roles: BkRoles; settings: AccountingSettings; form: BkForm; fiscalStartMonth: number; ready: boolean; units: { id: string; name: string }[]; hasOpening: boolean; open: string | null; periods: BkPeriod[]; accounts: BkAccount[];
    banks: (BkBankAccount & { from: string | null; to: string | null; balance: number | null })[]; toReview: number; loose: number; income: boolean; rentals: { count: number; loose: number } | null; sample: BkSampleMark | null; syncedAt: string | null; syncError: string; officers: { id: string; name: string }[]; users: { id: string; name: string }[]; aiReady: boolean;
  }> {
    const roles = await this.roles(who);
    if (!roles) return { error: UNAVAILABLE };
    const { repo, store } = this.deps;
    const tenant = await repo.getTenantSettings(who.tenantId);
    const c = await this.load(who.tenantId);
    const o = roles.officer;
    const users = o || roles.admin ? (await repo.listUsers(who.tenantId)).filter((u) => u.status === 'active').map((u) => ({ id: u.id, name: u.displayName })) : [];
    const [state, accounts, banks, opening, toReview, loose, llm] = await Promise.all([
      store.getState(who.tenantId), roles.officer || roles.viewer ? this.accountsOf(who.tenantId) : [], o ? store.listBankAccounts(who.tenantId) : [], store.countEntries(who.tenantId, { source: 'opening' }),
      o ? store.countEntries(who.tenantId, { toReview: { large: BK_LIMITS.large } }) : 0, o ? store.looseVouchers(who.tenantId).then((l) => l.length) : 0, this.deps.llmFor(who.tenantId).catch(() => null),
    ]);
    return {
      roles, settings: tenant.accounting, form: tenant.company.businessForm, fiscalStartMonth: bkFiscalStartOf(tenant.company.businessForm, tenant.company.fiscalYearStartMonth), ready: !!c, units: c ? (await this.units.active(who.tenantId)).map(({ id, name }) => ({ id, name })) : [], hasOpening: opening > 0, open: c?.open ?? null, periods: c?.periods ?? [], accounts, toReview, loose,
      banks: await Promise.all(banks.map(async (b) => { const rows = await store.listBankRows(who.tenantId, { bankAccountId: b.id }); return { ...b, from: rows[0]?.date ?? null, to: rows.at(-1)?.date ?? null, balance: rows.at(-1)?.balance ?? null }; })),
      income: tenant.company.businessForm === 'sole' && (await this.income.tab(who)), rentals: o && c?.form === 'sole' ? await this.rentals.count(who) : null, sample: state.sample, syncedAt: state.syncedAt, syncError: o ? state.syncError : '', officers: (await this.officers(who.tenantId)).map((u) => ({ id: u.id, name: u.displayName })), users, aiReady: !!llm && aiAvailable(llm),
    };
  }

  // ---- 経営の相談（第58.8.1節） ---------------------------------------------------------------------

  /** 相談で読む月（最後に締めた月。無ければ、いま開いている月）。 */
  private readMonth(c: Ctx): { month: string; closed: boolean } {
    const last = c.periods.at(-1)?.month;
    return last ? { month: last, closed: true } : { month: c.open, closed: false };
  }

  private async material(c: Ctx, month: string) {
    const { store } = this.deps;
    const books = await this.books(c, month);
    const results = monthResults(books, monthsBetween(c.start, month), new Set(c.periods.map((p) => p.month)), this.cashAccounts(c));
    const [docs, orders, open, recent, notes] = await Promise.all([
      this.docs(c.tenantId), this.deps.sales.listOrders(c.tenantId, { limit: SALES_LIST_MAX }), this.openRefs(c), store.listEntries(c.tenantId, { from: `${bkShiftMonth(month, -2)}-01`, to: bkMonthEnd(month) }), store.listNotes(c.tenantId),
    ]);
    const unpaid = new Map(open.filter((o) => o.ref.startsWith('invoice:')).map((o) => [o.ref.slice(8), o.amount]));
    const input = {
      month, books, results, material: docs.some((d) => d.kind === 'invoice') || orders.length > 0 ? salesMaterial(docs, orders, unpaid, this.today()) : null,
      recurring: recurringOut(recent, month, new Set(c.banks.filter((b) => b.kind === 'bank').map((b) => b.accountId))),
    };
    return { input, facts: buildFacts(input), shape: shapeOf(input), cash: results.at(-1)?.cash ?? 0, notes: notes.map((n) => n.text) };
  }

  /** 予算と部門の材料。どちらも使っていなければ空。 */
  private async ownFacts(c: Ctx, month: string): Promise<{ angle: string; text: string }[]> {
    const none = (err: unknown) => { this.log.warn('予算と部門の数字を作れませんでした', { tenantId: c.tenantId, err }); return []; };
    return [...await this.budget.facts(c, month).catch(none), ...await this.units.facts(c, month).catch(none)];
  }

  private async advise(c: Ctx, question: string): Promise<BkAdvice> {
    const { month, closed } = this.readMonth(c);
    const m = await this.material(c, month);
    if (m.facts.length === 0) throw new Error('材料がありません');
    const outlook = [...(c.form === 'sole' ? [] : await this.outlook.facts(c).catch(() => [])), ...await this.cash.facts(c).catch((err: unknown) => { this.log.warn('お金の予定を作れませんでした', { tenantId: c.tenantId, err }); return []; }), ...await this.ownFacts(c, month), ...await this.moves.facts(c).catch((err: unknown) => { this.log.warn('選んだ打ち手を比べられませんでした', { tenantId: c.tenantId, err }); return []; })];
    const facts = [...m.facts, ...outlook.map((f, n) => ({ id: `F${m.facts.length + n + 1}`, ...f }))];
    return askAdvice(await this.deps.llmFor(c.tenantId), { month, closed, facts, shape: m.shape, cash: m.cash, notes: m.notes, business: c.companyName, question, now: this.now() });
  }

  /** 今月の読み。まだ無ければ作る（`fresh` なら作り直す）。 */
  async reading(who: BkUser, fresh = false): Promise<Fail | { advice: BkAdvice }> {
    if (!(await this.canView(who))) return { error: VIEW_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    const saved = await this.deps.store.getAdvice(who.tenantId, this.readMonth(c).month);
    if (saved && !fresh && saved.closed === this.readMonth(c).closed) return { advice: saved };
    try {
      const advice = await this.advise(c, '');
      await this.deps.store.saveAdvice(who.tenantId, advice);
      return { advice };
    } catch (err) {
      this.log.warn('帳簿の数字を読めませんでした', { tenantId: who.tenantId, err });
      return { error: '数字を読めませんでした。AI の接続を確かめて、もう一度試してください' };
    }
  }

  /**
   * ブリーフに載せる、締めた月の数字（第9.5.5.1.6節）。見られる人だけに返す。
   *
   * @param since この日時より後に締めた月だけを返す（本人の前のブリーフの日時）
   * @returns 会計を使っていない・見られない・新しく締めた月が無い・見本の帳簿なら `null`
   * @remarks 年度を閉じると締めた日時が書き換わるので、閉じた月は新しく締めたものとみなさない
   */
  async briefNumbers(who: BkUser, since: string): Promise<BriefNumbers | null> {
    if (!(await this.canView(who))) return null;
    const c = await this.load(who.tenantId);
    const last = c?.periods.at(-1);
    if (!c || c.sample || last?.status !== 'closed' || last.closedAt <= since) return null;
    const { month } = last;
    const results = monthResults(await this.books(c, month), monthsBetween(c.start, month), new Set(c.periods.map((p) => p.month)), this.cashAccounts(c));
    const advice = await this.deps.store.getAdvice(who.tenantId, month);
    const words = advice?.closed ? partyWords((await this.docs(who.tenantId)).map((d) => d.party.name)) : [];
    // 取引先の名前の入った題名は載せない。次に大事なものを出す
    const change = advice?.closed ? advice.changes.find((x) => !words.some((w) => x.title.includes(w)))?.title ?? '' : '';
    return briefNumbersOf(results, month, c.form, change);
  }

  /**
   * 「相談する」の欄（第58.22.6節）。税の質問なら根拠を付けて答え、そうでなければ経営の相談に答える。どちらかは AI が見分ける。
   * 個人事業で、事業主個人の所得税の質問なら、確定申告の区画を見られる人にだけ答え、残さない（第61.22.7節）。
   */
  async question(who: BkUser, input: TaxInput): Promise<Fail | { advice: BkAdvice } | { tax: BkTaxRecord }> {
    const r = await this.tax.ask(who, input);
    return 'advice' in r ? this.consult(who, input.question) : r;
  }

  /** 経営の相談に答える。答えは残さない（聞いた事情は {@link addNote} で覚える）。 */
  async consult(who: BkUser, question: unknown): Promise<Fail | { advice: BkAdvice }> {
    if (!(await this.canView(who))) return { error: VIEW_ONLY };
    const q = str(question, 1000);
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    if (!q) return { error: '相談したいことを入れてください' };
    try { return { advice: await this.advise(c, q) }; } catch (err) {
      this.log.warn('経営の相談に答えられませんでした', { tenantId: who.tenantId, err });
      return { error: '答えられませんでした。AI の接続を確かめて、もう一度試してください' };
    }
  }

  /** 「もしも」を計算する。条件は言葉（AI が読み取る）か、欄の値で受け取る。 */
  async whatIf(who: BkUser, input: { question?: unknown; params?: unknown }): Promise<Fail | { params: BkWhatIf; conditions: string; result: BkWhatIfResult; text: string; month: string; closed: boolean }> {
    if (!(await this.canView(who))) return { error: VIEW_ONLY };
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    let w = input.params !== undefined ? parseWhatIf(input.params) : null;
    const q = str(input.question, 500);
    if (!w && q) {
      try { w = await askWhatIf(await this.deps.llmFor(who.tenantId), q); } catch (err) {
        this.log.warn('「もしも」の条件を読めませんでした', { tenantId: who.tenantId, err });
        return { error: '条件を読み取れませんでした。数字を欄に入れてください' };
      }
    }
    if (!w) return { error: '条件が分かりませんでした。「単価を 5% 上げて、客が 1 割減ったら」のように書いてください' };
    const r = this.readMonth(c);
    const m = await this.material(c, r.month);
    const result = whatIf(m.shape, m.cash, w);
    return { params: w, conditions: whatIfText(w), result, text: whatIfAnswer(w, result), ...r };
  }

  /** 会社の事情の覚え。 */
  async notes(who: BkUser): Promise<BkNote[]> { return (await this.canView(who)) ? this.deps.store.listNotes(who.tenantId) : []; }

  /** 会社の事情を覚える（次の読みと相談で使う）。 */
  async addNote(who: BkUser, text: unknown): Promise<Fail | { note: BkNote }> {
    if (!(await this.canView(who))) return { error: VIEW_ONLY };
    const t = str(text, BK_LIMITS.noteChars);
    if (!t) return { error: '覚えることを入れてください' };
    if ((await this.deps.store.listNotes(who.tenantId)).length >= BK_LIMITS.notesMax) return { error: `覚えられるのは ${BK_LIMITS.notesMax} 件までです。古いものを削除してください` };
    const note: BkNote = { id: randomUUID(), text: t, createdBy: who.userId, createdAt: this.now().toISOString() };
    await this.deps.store.addNote(who.tenantId, note);
    return { note };
  }

  async deleteNote(who: BkUser, id: string): Promise<Fail | { ok: boolean }> {
    return (await this.canView(who)) ? { ok: await this.deps.store.deleteNote(who.tenantId, id) } : { error: VIEW_ONLY };
  }

  // ---- 書き出し（第58.9節） ------------------------------------------------------------------------

  /** 持ち出しに入れる、固定資産の台帳と、付け始めてからの年度ごとの決算と申告の答え。 */
  private async closingRecords(c: Ctx, to: string): Promise<Pick<ExportInput, 'assets' | 'answers' | 'filer' | 'returns' | 'outlooks' | 'taxAnswers' | 'deadlines' | 'loans' | 'cash' | 'more'>> {
    const years: string[] = [];
    for (let y = bkFiscalYear(c.start, c.fiscalStartMonth).to; y <= bkFiscalYear(to, c.fiscalStartMonth).to; y = bkShiftMonth(y, 12)) years.push(y);
    const list = await Promise.all(years.map(async (y) => ({ to: y, answers: await this.deps.store.getClosing(c.tenantId, y) })));
    const returns = async <K extends 'consumption' | 'corporate'>(kind: K) => (await Promise.all(years.map(async (y) => ({ to: y, answers: await this.deps.store.getReturn(c.tenantId, y, kind) })))).flatMap((x) => (x.answers ? [{ to: x.to, answers: x.answers }] : []));
    const outlooks = (await Promise.all(years.map(async (y) => ({ to: y, answers: (await this.deps.store.getOutlook(c.tenantId, y))?.answers })))).flatMap((x) => (x.answers && Object.keys(x.answers).length > 0 ? [{ to: x.to, answers: x.answers }] : []));
    const loans = await Promise.all((await this.deps.store.listLoans(c.tenantId)).map(async (l) => ({ loan: l, file: await this.deps.files.get(c.tenantId, accountingLoanKey(l.id)) })));
    const cash = Object.fromEntries(await this.deps.store.listCash(c.tenantId));
    const { store } = this.deps;
    const [repeats, names, openingParts, units, unitMarks, unitRules, budgets, moves] = await Promise.all([
      store.listRepeats(c.tenantId), store.listPartyNames(c.tenantId), store.listOpeningParts(c.tenantId), store.listUnits(c.tenantId), store.listUnitMarks(c.tenantId), store.listUnitRules(c.tenantId), store.listBudgets(c.tenantId), store.listMoves(c.tenantId),
    ]);
    return { outlooks, loans, cash, more: { repeats, names, openingParts, units, unitMarks, unitRules, budgets, moves, ...(await this.rentals.forExport(c.tenantId)) }, deadlines: (await this.deps.store.listDeadlines(c.tenantId)).map(({ key, data }) => ({ key, ...data })), taxAnswers: (await this.deps.store.listTax(c.tenantId, 100_000)).reverse().map(({ work: _work, ...r }) => r), filer: await this.deps.store.getFiler(c.tenantId), returns: { consumption: await returns('consumption'), corporate: await returns('corporate') }, assets: await this.deps.store.listAssets(c.tenantId), answers: list.flatMap((x) => (x.answers ? [{ to: x.to, answers: x.answers }] : [])) };
  }

  /** 帳簿を書き出す（経理の担当だけ）。M2Office はどこにも送らない。 */
  async exportFile(who: BkUser, input: { format?: unknown; from?: unknown; to?: unknown }): Promise<Fail | { name: string; mime: string; bytes: Uint8Array; notes: string[] }> {
    if (!(await this.isOfficer(who))) return { error: OFFICER_ONLY };
    const { store, files, repo } = this.deps;
    const c = await this.load(who.tenantId);
    if (!c) return { error: NO_START };
    const format = String(input.format) as BkExportFormat;
    const archive = format === 'archive';
    const last = (await store.listEntries(who.tenantId, { limit: 1 }))[0]?.date.slice(0, 7) ?? c.open;
    const yearly = format === 'closing' || format === 'minutes';
    let [from, to] = archive ? [c.start, last > c.open ? last : c.open] : [str(input.from, 7), str(input.to, 7)];
    if (!isMonth(from) || !isMonth(to) || from > to) return { error: '期間を正しく選んでください' };
    // 決算の書類は、選んだ期間の終わりが入る年度の全体で作る
    if (yearly) ({ from, to } = bkFiscalYear(to, c.fiscalStartMonth));
    const closing = yearly ? await this.closing.view(who, to) : null;
    if (closing && ('error' in closing || closing.closing.to !== to)) return { error: 'この年度の決算の書類は、まだ作れません' };
    const first = from < c.start ? c.start : from;
    const entries = await store.listEntries(who.tenantId, { from: first === c.start || yearly ? undefined : `${first}-01`, to: bkMonthEnd(to), asc: true, withVoided: archive } as EntryQuery);
    if (entries.filter((e) => e.source !== 'opening' && !e.voidedAt).length === 0) return { error: 'この期間に、仕訳がありません' };
    const zip = archive || format === 'zip';
    const ids = new Set(entries.flatMap((e) => (e.voucherId ? [e.voucherId] : [])));
    const vouchers = zip ? await store.listVouchers(who.tenantId, archive ? null : [...ids]) : [];
    const months = zip ? monthsBetween(first, to) : [];
    const questions = [...(archive ? [] : (await Promise.all(months.slice(-12).map((m) => this.checksOf(c, m).then((l) => l.map((x) => ({ month: m, text: x.text })))))).flat())];
    const users = new Map((await repo.listUsers(who.tenantId)).map((u) => [u.id, u.displayName]));
    const job: ExportInput = {
      format, from: first, to, closed: to < c.open, company: c.companyName, books: await this.books(c, to), entries, banks: c.banks, bankRows: zip ? await store.listBankRows(who.tenantId, { from: `${first}-01`, to: bkMonthEnd(to) }) : [],
      results: monthResults(await this.books(c, to), monthsBetween(first, to), new Set(c.periods.map((p) => p.month)), this.cashAccounts(c)), statements: await this.statementsOf(c, first, to), vouchers,
      ...(['yayoi', 'moneyforward', 'xlsx', 'zip', 'archive'].includes(format) ? { parties: await this.parties.forExport(c, first, to), units: await this.units.forExport(c, first, to) } : {}),
      fileOf: (v) => files.get(who.tenantId, accountingVoucherKey(v.id)), questions, taxQuestions: (await store.getAdvice(who.tenantId, to))?.taxQuestions ?? [],
      events: archive ? (await store.listEvents(who.tenantId)).map((e) => ({ ...e, by: e.actorId === 'system' ? 'M2Office' : users.get(e.actorId) ?? e.actorId })) : [], periods: c.periods, rules: archive ? await store.listRules(who.tenantId) : [], now: this.now(),
      ...(archive ? await this.closingRecords(c, to) : {}),
      ...(closing && 'closing' in closing ? { closing: { view: closing.closing, cashIds: this.cashAccounts(c) } } : {}),
    };
    const out = await buildExport(job);
    if ('error' in out) return out;
    if (archive) await store.setState(who.tenantId, { archivedAt: this.now().toISOString() });
    await this.event(who, 'export', '', { format, from: first, to });
    await this.audit(who, 'export', format, { from: first, to });
    return out;
  }

  /** 見本の帳簿なら、その知らせの文。本物の帳簿なら空。 */
  async sampleNote(tenantId: string): Promise<string> { const { sample } = await this.deps.store.getState(tenantId); return sample ? bkSampleNote(sample) : ''; }

  /** 会計を切る前・やめる前に知らせること。持ち出していない仕訳が無ければ空。 */
  async leaveWarning(tenantId: string): Promise<string> {
    const { store } = this.deps;
    if (await this.sampleNote(tenantId)) return '';
    const last = (await store.listEntries(tenantId, { limit: 1 }))[0];
    if (!last) return '';
    const at = (await store.getState(tenantId)).archivedAt;
    const changed = at ? (await store.listEntries(tenantId, {})).some((e) => e.updatedAt > at) : true;
    return changed ? '帳簿と書類を、まだ持ち出していません（最後に持ち出してから変わっています）。会社の帳簿と書類は、法律で 7 年から 10 年残すことになっています。「書き出し」の「帳簿の持ち出し」で、先に保管してください' : '';
  }

  // ---- 定期の処理（ワーカー） ----------------------------------------------------------------------

  /** 1 時間ごとの処理。取り込み・締めの知らせ（月の 5 日から）・締めた月の読み。 */
  async tick(tenantId: string): Promise<{ added: number; notified: boolean; read: boolean }> {
    const c = await this.load(tenantId);
    if (!c) return { added: 0, notified: false, read: false };
    const { added } = await this.sync(tenantId);
    // 見本の帳簿では、知らせも、頼まれていない AI の読みもしない
    if (c.sample) return { added, notified: false, read: false };
    const jst = new Date(this.now().getTime() + JST);
    const last = bkShiftMonth(this.today().slice(0, 7), -1);
    let notified = false;
    if (jst.getUTCHours() >= 9 && jst.getUTCDate() >= 5 && c.open <= last && (await this.deps.store.claimReminder(tenantId, last))) {
      await this.notify(tenantId, (await this.officers(tenantId)).map((u) => u.id), `${monthText(c.open)}の帳簿を、まだ締めていません`, '明細を入れて、点検を見てください。[帳簿を開く](/accounting/close)');
      notified = true;
    }
    const sole = c.form === 'sole';
    // 同じ日に分かった期限は 1 通で知らせる。消費税と法人税の申告は期限が同じことが多いので、1 つの項目にまとめる
    const near: DeadlineNotice[] = [];
    const soon = new Map<string, { to: string; due: string; names: string[] }>();
    // 個人事業には、法人税の申告が無い
    for (const [name, r] of jst.getUTCHours() >= 9 ? [['法人税', sole ? null : await this.corporate.reminder(c)], ['消費税', await this.returns.reminder(c)]] as const : []) {
      if (r) soon.set(`${r.to} ${r.due}`, { ...r, names: [...(soon.get(`${r.to} ${r.due}`)?.names ?? []), name] });
    }
    for (const r of soon.values()) {
      const [, m, d] = r.due.split('-').map(Number);
      const name = `${r.names.join('と')}の申告`;
      near.push({ title: `${name}の期限は ${m} 月 ${d} 日です`, line: `**${name}**: ${m} 月 ${d} 日まで。${sole ? `${r.to.slice(0, 4)} 年の分` : `${monthText(r.to)}に終わった年度`}の申告書を、まだ出していません。納付も要ります`, managers: false });
    }
    if (jst.getUTCHours() >= 9) near.push(...await this.deadlines.notices(c).catch((err: unknown) => { this.log.warn('届出の期限を計算できませんでした', { tenantId, err }); return []; }));
    const own = sole && jst.getUTCHours() >= 9 ? await this.ownerDeadlines.notices(c).catch((err: unknown) => { this.log.warn('所得税の期限を計算できませんでした', { tenantId, err }); return { userIds: [], list: [] }; }) : { userIds: [], list: [] };
    if (near.length > 0 || own.list.length > 0) {
      const officers = (await this.officers(tenantId)).map((u) => u.id);
      const send = async (ids: string[], list: DeadlineNotice[], link: string) => {
        if (ids.length > 0 && list.length > 0) await this.notify(tenantId, ids, list.length === 1 ? list[0]!.title : `期限の近いものが ${list.length} つあります`, `${list.map((x) => x.line).join('\n\n')}\n\n${link}`);
      };
      // 帳簿の担当と事業主が同じ人なら、1 通にする
      const owners = [...new Set(own.list.length > 0 ? own.userIds : [])];
      await send(officers.filter((id) => !owners.includes(id)), near, '[期限を開く](/accounting/return)');
      await send(owners.filter((id) => officers.includes(id)), [...near, ...own.list], '[期限を開く](/accounting/income)');
      await send(owners.filter((id) => !officers.includes(id)), own.list, '[期限を開く](/accounting/income)');
      if (!sole) await send(c.settings.viewerUserIds.filter((id) => !officers.includes(id)), near.filter((x) => x.managers), '[年度の見込みを開く](/accounting/outlook)');
      notified = true;
    }
    // 年度の見込みは法人の計算なので、個人事業では知らせない（第61.18節）
    const forecast = !sole && jst.getUTCHours() >= 9 ? await this.outlook.reminder(c).catch((err: unknown) => { this.log.warn('年度の見込みを作れませんでした', { tenantId, err }); return null; }) : null;
    if (forecast) {
      await this.notify(tenantId, [...new Set([...(await this.officers(tenantId)).map((u) => u.id), ...c.settings.viewerUserIds])], forecast.title, forecast.body);
      notified = true;
    }
    // お金の予定（第58.31.4節）。支払いを止めるかどうかは会社が決めるので、知らせるだけ
    const short = jst.getUTCHours() >= 9 ? await this.cash.notice(c).catch((err: unknown) => { this.log.warn('お金の予定を作れませんでした', { tenantId, err }); return null; }) : null;
    if (short) {
      await this.notify(tenantId, [...(await this.officers(tenantId)).map((u) => u.id), ...c.settings.viewerUserIds], short.title, short.body);
      notified = true;
    }
    // 年度の始めの、予算の下書き（第58.31.5節）
    const plan = jst.getUTCHours() >= 9 ? await this.budget.yearly(c).catch((err: unknown) => { this.log.warn('予算の下書きを作れませんでした', { tenantId, err }); return null; }) : null;
    if (plan) {
      await this.notify(tenantId, [...new Set([...(await this.officers(tenantId)).map((u) => u.id), ...c.settings.viewerUserIds])], plan.title, plan.body);
      notified = true;
    }
    // 遅れている入金（第58.31.9節）と、見つけた毎月の仕訳（第58.31.8節）。相手の名前と額が出るので、経理の担当だけに知らせる
    for (const [what, find] of jst.getUTCHours() >= 9 ? [['遅れている入金', () => this.parties.lateNotice(c)], ['毎月の仕訳', () => this.parties.findNew(c)]] as const : []) {
      const n = await find().catch((err: unknown) => { this.log.warn(`${what}を確かめられませんでした`, { tenantId, err }); return null; });
      if (!n) continue;
      await this.notify(tenantId, (await this.officers(tenantId)).map((u) => u.id), n.title, n.body);
      notified = true;
    }
    const month = c.periods.at(-1)?.month;
    let read = false;
    if (month && !(await this.deps.store.getAdvice(tenantId, month))?.closed) {
      try {
        await this.deps.store.saveAdvice(tenantId, await this.advise(c, ''));
        read = true;
        const { viewerUserIds } = c.settings;
        const ready = await this.moves.ready(c, month).catch(() => 0);
        await this.notify(tenantId, [...(await this.officers(tenantId)).map((u) => u.id), ...viewerUserIds], `${monthText(month)}の数字を読みました`, `${ready > 0 ? '選んだ打ち手の、見込みと実際を比べられるようになりました。' : ''}変わったことと、打ち手の案をまとめました。[経営の相談を開く](/accounting/advice)`);
      } catch (err) { this.log.warn('締めた月の数字を読めませんでした', { tenantId, err }); }
    }
    return { added, notified, read };
  }
}
