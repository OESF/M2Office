/**
 * @file 個人事業会計の、決算書と確かめ（仕様書 第61.7〜61.10節）。
 *
 * - 決算書（青色申告決算書か収支内訳書）は保存せず、開くたびに帳簿から計算する。残すのは、年ごとの答え（e-Tax で送るか・特殊事情）だけ
 * - 確かめの一覧は、按分の要りそうな支払い・前の年の按分を確かめ直すきっかけ・報酬から引かれた源泉所得税・払う側の源泉徴収・専従者給与の上限
 * - 見られる・行えるのは経理の担当だけ（決算と同じ）。個人事業の会社だけ
 */

import {
  BK_CLOSING_LABELS, BK_SOLE_LIMITS, DEFAULT_SOLE_ANSWERS, bkShiftMonth, bkSoleOf,
  type BkAccount, type BkPropertyStatement, type BkRentalResult, type BkRentCheck, type BkAsset, type BkEntry, type BkShare, type BkShareHint, type BkSoleAnswers, type BkSoleChecks, type BkSoleSettings, type BkSoleStatementView,
} from '@m2office/shared';
import { accountOf, isExcluded, trialBalance } from './calc.js';
import type { AccountingClosing, ClosingBooks } from './closing-service.js';
import { withheldGap } from './posting.js';
import { shareFor } from './shares.js';
import { isRentalSales } from './rentals.js';
import { bothStatements, rentalResults, rentGaps, type PropertyInput, type PropertySplit } from './sole-property.js';
import { soleStatementCsv, type SoleStatementInput } from './sole-statement.js';
import { soleStatementPdf } from './returns/pdf.js';
import type { AccountingStore } from './store.js';

type Who = { tenantId: string; userId: string };
type Fail = { error: string };

/** `AccountingService` から借りる処理。 */
export interface SoleDeps {
  store: AccountingStore;
  closing: AccountingClosing;
  /** 経理の担当で、個人事業の会社なら帳簿の様子。そうでなければ断りの言葉 */
  open: (who: Who) => Promise<ClosingBooks | Fail>;
  record: (who: Who, action: string, detail: Record<string, unknown>) => Promise<void>;
  now: () => Date;
}

const JST = 9 * 3_600_000;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;

/** 按分が要りそうな支払いの見分け方（第61.7節）。科目の名前か、相手の名前で見る。 */
const TOPICS: { topic: BkShareHint['topic']; account?: RegExp; ids?: string[]; party?: RegExp; ask: (what: string) => string }[] = [
  { topic: 'home', ids: ['rent'], account: /地代|家賃/, ask: (w) => `${w}の家賃は、仕事だけに使う店や事務所の分ですか。自宅の一部を仕事に使っているなら、家の広さと、仕事に使う部屋の広さ（平方メートル）を教えてください` },
  { topic: 'utility', ids: ['utilities'], account: /水道|光熱|電気|ガス/, ask: (w) => `${w}の電気・ガス・水道は、店や事務所だけのものですか。自宅と一緒なら、仕事に使う部屋の広さか、仕事に使う時間の割合を教えてください` },
  { topic: 'phone', ids: ['communication'], account: /通信|電話/, ask: (w) => `${w}の携帯電話やインターネットは、仕事に使う時間がどれくらいの割合ですか` },
  { topic: 'insurance', ids: ['insurance'], account: /保険/, ask: (w) => `${w}の保険は、店や事務所の建物の火災保険・地震保険ですか。自宅の保険なら、家の広さと仕事に使う部屋の広さを教えてください（自宅の地震保険料は、経費でなく地震保険料控除にします）` },
  { topic: 'car', account: /車両|燃料|ガソリン|駐車|高速/, party: /ENEOS|エネオス|出光|コスモ石油|シェル|ガソリン|石油|パーキング|駐車|NEXCO|ネクスコ|ETC|高速道路/i, ask: (w) => `${w}の車の費用について、車は仕事だけに使っていますか。私用にも使うなら、1 週間に仕事で走る距離と、全体で走る距離を教えてください（自宅と店の行き来は、はじめは仕事に数えません）` },
  { topic: 'tax', party: /固定資産税|自動車税|軽自動車税/, ask: (w) => `${w}の税は、仕事だけに使う建物や車の分ですか。自宅や自家用車の分なら、仕事に使う広さや距離の割合を教えてください` },
];

/** 報酬から源泉徴収が要りそうな支払い（払う側。No.2792〜2798）。給与を払っている個人事業主だけが源泉徴収をする。 */
const PROFESSIONAL = /弁護士|法律事務所|税理士|会計事務所|司法書士|社会保険労務士|社労士|行政書士|弁理士|特許事務所|公認会計士|デザイン|原稿|講演|翻訳|通訳|イラスト|写真/;

/** 確かめの一覧を作るもと。 */
export interface SoleChecksInput {
  year: number;
  accounts: BkAccount[];
  /** その年と前の年の仕訳（取り消したものを除く） */
  entries: BkEntry[];
  shares: BkShare[];
  assets: BkAsset[];
  sole: BkSoleSettings;
  /** 貸している物件の分と決まった仕訳。自宅との按分を聞かない（第61.22.5節） */
  rented?: ReadonlySet<string>;
}

/** 確かめの一覧（第61.7〜61.9節）。決まった見分け方だけで作り、推論は使わない（聞くのは秘書）。 */
export function soleChecks(i: SoleChecksInput): BkSoleChecks {
  const byId = new Map(i.accounts.map((a) => [a.id, a]));
  const kin = (a: BkAccount | undefined) => a?.kin ?? a?.id ?? '';
  const role = (r: string) => new Set(i.accounts.filter((a) => a.role === r || kin(a) === r).map((a) => a.id));
  const [draw, receivable, held, family] = [role('owner-draw'), role('receivable'), role('withheld'), role('family-salary')];
  const isCost = (id: string) => ['sga', 'cogs', 'other-expense'].includes(byId.get(id)?.section ?? '');
  const ofYear = (y: number) => i.entries.filter((e) => e.date.startsWith(`${y}-`) && !e.voidedAt && e.source !== 'opening' && e.source !== 'closing');
  const now = ofYear(i.year);
  const before = ofYear(i.year - 1);

  // ---- 按分の要りそうな支払い ----
  const hints = new Map<string, BkShareHint>();
  for (const e of now) {
    if (e.source === 'share' || i.rented?.has(e.id)) continue;
    for (const l of e.lines) {
      if (l.side !== 'debit' || !isCost(l.accountId)) continue;
      const a = byId.get(l.accountId)!;
      const t = TOPICS.find((x) => x.ids?.includes(kin(a)) || x.account?.test(a.name) || (x.party?.test(e.party) ?? false));
      if (!t || shareFor(i.shares, l.accountId, e.party, i.year)) continue;
      // 相手で見分けたもの（車・税）は、相手ごとに聞く。科目で見分けたものは、相手ごとに聞く（店と自宅で相手が違うことが多い）
      const k = `${l.accountId}|${e.party}`;
      const h = hints.get(k) ?? { accountId: l.accountId, accountName: a.name, party: e.party, amount: 0, topic: t.topic, question: t.ask(e.party ? `「${e.party}」` : `「${a.name}」`) };
      h.amount += l.amount;
      hints.set(k, h);
    }
  }

  // ---- 前の年の按分を確かめ直すきっかけ ----
  const recheck: BkSoleChecks['recheck'] = [];
  const carBought = i.assets.some((a) => a.kind === 'vehicle' && a.acquiredOn.startsWith(`${i.year}-`));
  for (const s of i.shares.filter((x) => x.fromYear < i.year && shareFor(i.shares, x.accountId, x.party, i.year)?.id === x.id)) {
    const parties = (list: BkEntry[]) => new Set(list.filter((e) => e.lines.some((l) => l.accountId === s.accountId && l.side === 'debit')).map((e) => e.party).filter((p) => p && (!s.party || p.includes(s.party))));
    const [was, is] = [parties(before), parties(now)];
    const fresh = [...is].filter((p) => !was.has(p));
    if (was.size > 0 && fresh.length > 0) recheck.push({ shareId: s.id, label: s.label, reason: `今年から「${fresh[0]}」への支払いが始まりました（引っ越しや借り替えかもしれません）` });
    else if (carBought && /車|ガソリン|燃料|駐車|高速/.test(`${s.label}${byId.get(s.accountId)?.name ?? ''}`)) recheck.push({ shareId: s.id, label: s.label, reason: '今年、車を買いました。仕事に使う割合が変わっていないかを確かめてください' });
  }

  // ---- 報酬から引かれた源泉所得税（入金のつなぎで事業主貸にした分と、売上の伝票で源泉の額を事業主貸にした分） ----
  const wh = new Map<string, { party: string; received: number; withheld: number; count: number }>();
  for (const e of now) {
    if (['share', 'payroll'].includes(e.source)) continue;
    const w = e.lines.filter((l) => l.side === 'debit' && draw.has(l.accountId)).reduce((n, l) => n + l.amount, 0);
    const credits = e.lines.filter((l) => l.side === 'credit');
    const linked = e.source === 'bank' ? credits.filter((l) => receivable.has(l.accountId)).reduce((n, l) => n + l.amount, 0) : 0;
    // つないだ入金でなければ、私用に使った分と取り違えないよう、差が源泉の額に合うものだけを数える
    const slip = linked === 0 && credits.some((l) => receivable.has(l.accountId) || byId.get(l.accountId)?.section === 'sales') ? credits.reduce((n, l) => n + l.amount, 0) : 0;
    const billed = linked || (slip > w && withheldGap(slip, slip - w) === w ? slip : 0);
    if (w === 0 || billed === 0) continue;
    const x = wh.get(e.party) ?? { party: e.party, received: 0, withheld: 0, count: 0 };
    wh.set(e.party, { ...x, received: x.received + billed - w, withheld: x.withheld + w, count: x.count + 1 });
  }

  // ---- 払う側の源泉徴収（給与を払っている人だけ） ----
  const paysSalary = now.some((e) => e.source === 'payroll');
  const payer = !paysSalary ? [] : now.filter((e) => e.source !== 'payroll' && PROFESSIONAL.test(e.party) && e.lines.some((l) => l.side === 'debit' && isCost(l.accountId)) && !e.lines.some((l) => l.side === 'credit' && held.has(l.accountId)))
    .map((e) => ({ entryId: e.id, date: e.date, party: e.party, amount: e.lines.filter((l) => l.side === 'debit' && isCost(l.accountId)).reduce((n, l) => n + l.amount, 0) })).slice(0, 50);

  // ---- 専従者給与の上限（給与の取り込みで、超えた分を事業主貸にした月） ----
  const declaredMonthly = i.sole.family.reduce((n, f) => n + f.monthly, 0);
  const declaredBonus = i.sole.family.reduce((n, f) => n + f.bonus, 0);
  const famRows: BkSoleChecks['family'] = [];
  let familyPaid = 0;
  for (const e of now.filter((x) => x.source === 'payroll')) {
    const paid = e.lines.filter((l) => l.side === 'debit' && family.has(l.accountId)).reduce((n, l) => n + l.amount, 0);
    const over = e.lines.filter((l) => l.side === 'debit' && draw.has(l.accountId)).reduce((n, l) => n + l.amount, 0);
    familyPaid += paid;
    if (over > 0 && i.sole.filing === 'blue') famRows.push({ month: e.date.slice(0, 7), paid: paid + over, declared: /賞与/.test(e.memo) ? declaredBonus : declaredMonthly, over });
  }

  return {
    year: i.year,
    hints: [...hints.values()].filter((h) => h.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, 20),
    recheck, withholding: [...wh.values()].sort((a, b) => b.withheld - a.withheld), payer, family: famRows,
    familyUndeclared: i.sole.filing === 'blue' && i.sole.family.length === 0 && familyPaid > 0,
  };
}

/** 決算書への答えを、読める形だけ受け取って重ねる。 */
export function mergeSoleAnswers(cur: BkSoleAnswers, p: Record<string, unknown>): BkSoleAnswers {
  const next = { ...cur };
  for (const k of ['etax', 'goodBooks'] as const) if (Object.hasOwn(p, k)) next[k] = p[k] === true;
  if (['auto', 'business', 'small'].includes(p['rentalScale'] as string)) next.rentalScale = p['rentalScale'] as BkSoleAnswers['rentalScale'];
  if (['auto', 'only', 'both'].includes(p['rentalOnly'] as string)) next.rentalOnly = p['rentalOnly'] as BkSoleAnswers['rentalOnly'];
  if (Object.hasOwn(p, 'notes')) next.notes = typeof p['notes'] === 'string' ? p['notes'].replace(/\r\n/g, '\n').trim().slice(0, BK_SOLE_LIMITS.notesChars) : '';
  return next;
}

/**
 * 個人事業の決算書と確かめ。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。権限は、どの口も初めに `open` で確かめる
 */
export class AccountingSole {
  constructor(private readonly deps: SoleDeps) {}

  private today(): string { return new Date(this.deps.now().getTime() + JST).toISOString().slice(0, 10); }

  private async answers(tenantId: string, to: string): Promise<BkSoleAnswers> {
    return { ...DEFAULT_SOLE_ANSWERS, ...(await this.deps.store.getReturn(tenantId, to, 'sole')) };
  }

  private async make(c: ClosingBooks, year: unknown): Promise<BkSoleStatementView> { return (await this.build(c, year)).statement; }

  /**
   * 確定申告のもとになる、決算書と、報酬から引かれた源泉所得税の合計（第61.11節）。
   *
   * @remarks 権限を確かめない。呼ぶ側（確定申告の処理）が、事業主か許された人かを先に確かめる
   */
  async forIncome(c: ClosingBooks, year: number): Promise<{ statement: BkSoleStatementView; withheld: BkSoleChecks['withholding']; partial: boolean; founded: boolean; /** 家のうち仕事に使う割合（建物の資産と、ローンの利子の按分）。住宅ローン控除の答えと見比べる */ homeUse: { label: string; pct: number }[] }> {
    const [made, checks, shares, assets] = await Promise.all([this.build(c, year), this.check(c, year), this.deps.store.listShares(c.tenantId), this.deps.store.listAssets(c.tenantId)]);
    const interest = shareFor(shares, 'interest-expense', '', year);
    const homeUse = [...assets.filter((a) => a.kind === 'building' && a.businessPct !== null && a.businessPct < 100).map((a) => ({ label: a.name, pct: a.businessPct! })), ...(interest ? [{ label: interest.label, pct: interest.businessPct }] : [])];
    return { statement: made.statement, partial: made.partial, founded: made.founded, withheld: checks.withholding, homeUse };
  }

  /**
   * 期限を決めるのに要る帳簿の事実（第61.12節）: 家族の従業員の給与の届出と、今年か去年に開業したか。
   *
   * @remarks 権限を確かめない。呼ぶ側（事業主の期限）が先に確かめる
   */
  async forDeadlines(c: ClosingBooks): Promise<{ undeclared: boolean; over: boolean; founded: boolean }> {
    const year = Number(this.today().slice(0, 4));
    const [checks, ...closings] = await Promise.all([this.check(c, year), ...[year, year - 1].map((y) => this.deps.store.getClosing(c.tenantId, `${y}-12`))] as const);
    return { undeclared: checks.familyUndeclared, over: checks.family.length > 0, founded: closings.some((a) => a?.founded === true) };
  }

  /**
   * 不動産の、物件ごとの収支・家賃の足りない人・決まっていない仕訳（第61.22.5節）。
   *
   * @remarks 権限を確かめない。呼ぶ側（不動産の処理）が先に確かめる
   */
  async forRentals(c: ClosingBooks, year: number): Promise<{ year: number; results: BkRentalResult[]; gaps: BkRentCheck[]; loose: BkEntry[]; property: BkPropertyStatement | null; answers: BkSoleAnswers }> {
    const { statement, split, input } = await this.build(c, year);
    return { year: statement.year, results: rentalResults(input.rentals, split), gaps: rentGaps(input, split), loose: split.loose, property: statement.property, answers: statement.answers };
  }

  /** 不動産の分けるもとを集める。答えが指す仕訳のうち、この年の外にあるものも読む。 */
  private async propertyInput(c: ClosingBooks, b: Awaited<ReturnType<AccountingClosing['build']>>, base: SoleStatementInput): Promise<PropertyInput> {
    const { store } = this.deps;
    const to = b.view.to;
    const [rentals, marks, prior, loans] = await Promise.all([store.listRentals(c.tenantId), store.listRentalMarks(c.tenantId), store.getClosing(c.tenantId, bkShiftMonth(to, -12)), store.listLoans(c.tenantId)]);
    const closing = { accruals: b.view.answers.accruals, prepaids: b.view.answers.prepaids };
    const before = { accruals: prior?.accruals ?? [], prepaids: prior?.prepaids ?? [] };
    const have = new Set(base.entries.map((e) => e.id));
    const ids = rentals.length === 0 ? [] : [...new Set([...closing.accruals, ...closing.prepaids, ...before.accruals, ...before.prepaids].map((x) => x.entryId))].filter((id) => !have.has(id));
    const since = bkShiftMonth(b.began, -12);
    const shop = new Set(c.accounts.filter((x) => x.section === 'sales' && !isRentalSales(x)).map((x) => x.id));
    const soldBefore = b.ledger.totals.some((t) => t.month >= since && t.month < b.began && t.side === 'credit' && t.amount > 0 && shop.has(t.accountId));
    const outside = (await Promise.all(ids.map((id) => store.getEntry(c.tenantId, id)))).filter((e): e is BkEntry => !!e);
    const { accounts } = b.books;
    return { ...base, settings: b.books.settings, table: c.table, owner: { draw: accountOf(accounts, 'owner-draw'), loan: accountOf(accounts, 'owner-loan') }, openMonth: c.open, rentals, marks, closing, before, outside, soldBefore, loans, today: this.today().slice(0, 7) };
  }

  private async build(c: ClosingBooks, year: unknown): Promise<{ statement: BkSoleStatementView; partial: boolean; founded: boolean; split: PropertySplit; input: PropertyInput }> {
    const y = typeof year === 'number' || (typeof year === 'string' && /^\d{4}$/.test(year)) ? `${year}-12` : undefined;
    const b = await this.deps.closing.build(c, y);
    const { view } = b;
    const to = view.to;
    const [answers, shares] = await Promise.all([this.answers(c.tenantId, to), this.deps.store.listShares(c.tenantId)]);
    const s = bkSoleOf(c.settings);
    // 税抜で付けている会社は、月別の売上と仕入れも、消費税を除いた額で見せる（決算書の売上と合わせる）
    const ex = isExcluded(b.books.settings);
    const base: SoleStatementInput = {
      year: Number(to.slice(0, 4)), from: b.began, to, filing: s.filing, answers, accounts: b.books.accounts, trial: trialBalance(b.ledger, b.began, to, true), totals: b.ledger.totals.filter((t) => t.month >= b.began && t.month <= to).map((t) => (ex ? { ...t, amount: t.amount - t.taxPaid - t.taxReceived } : t)),
      entries: b.entries.filter((e) => !e.voidedAt), assets: view.assets, shares, family: s.family, banks: new Set(c.banks.map((x) => x.accountId)),
    };
    const input = await this.propertyInput(c, b, base);
    const { split, made } = bothStatements(input);
    const left = [
      ...(to >= this.today().slice(0, 7) ? ['この年は、まだ終わっていません'] : to >= c.open && !view.locked ? [`${monthText(c.open)}から 12 月までを締めてください`] : []),
      ...view.steps.filter((x) => x.state === 'todo' || x.state === 'stale').map((x) => `決算の「${BK_CLOSING_LABELS[x.kind]}」`),
    ];
    return { statement: { ...made, ready: left.length === 0, left }, partial: view.partial, founded: view.answers.founded, split, input };
  }

  /** 決算書（経理の担当だけ）。`year` を省けば、決算の画面と同じ年。 */
  async statement(who: Who, year?: unknown): Promise<Fail | { statement: BkSoleStatementView }> {
    const c = await this.deps.open(who);
    return 'error' in c ? c : { statement: await this.make(c, year) };
  }

  /** 年ごとの答えを残す（e-Tax で送るか・優良な電子帳簿・特殊事情）。 */
  async answer(who: Who, year: unknown, patch: unknown): Promise<Fail | { statement: BkSoleStatementView }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const v = await this.make(c, year);
    if (String(year) !== String(v.year)) return { error: '年を選んでください' };
    const p = obj(patch);
    await this.deps.store.saveReturn(who.tenantId, v.to, 'sole', mergeSoleAnswers(v.answers, p), who.userId);
    await this.deps.record(who, 'sole-statement', { year: v.year, keys: Object.keys(p).slice(0, 5) });
    return { statement: await this.make(c, year) };
  }

  /**
   * 決算書の欄の値を、CSV か控えの PDF にする（作成コーナーに写すときに使う）。M2Office はどこにも送らない。
   *
   * @param format `csv`（既定）か `pdf`
   */
  async file(who: Who, year: unknown, format: unknown = 'csv'): Promise<Fail | { name: string; mime: string; bytes: Uint8Array }> {
    if (format !== 'csv' && format !== 'pdf') return { error: 'ファイルの形を選んでください' };
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const v = await this.make(c, year);
    await this.deps.record(who, 'export', { format: `sole-statement-${format}`, year: v.year });
    const base = `${v.title.replace(/\s+/g, '')}${v.ready ? '' : '_下書き'}`;
    if (format === 'pdf') return { name: `${base}_控え.pdf`, mime: 'application/pdf', bytes: await soleStatementPdf(v, this.deps.now()) };
    return { name: `${base}.csv`, mime: 'text/csv; charset=utf-8', bytes: new TextEncoder().encode(soleStatementCsv(v)) };
  }

  /** 確かめの一覧（経理の担当だけ）。`year` を省けば今年。 */
  async checks(who: Who, year?: unknown): Promise<Fail | { checks: BkSoleChecks }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    return { checks: await this.check(c, typeof year === 'number' || (typeof year === 'string' && /^\d{4}$/.test(year)) ? Number(year) : Number(this.today().slice(0, 4))) };
  }

  private async check(c: ClosingBooks, y: number): Promise<BkSoleChecks> {
    const [entries, shares, assets, marks] = await Promise.all([
      this.deps.store.listEntries(c.tenantId, { from: `${y - 1}-01-01`, to: `${y}-12-31`, asc: true }), this.deps.store.listShares(c.tenantId), this.deps.store.listAssets(c.tenantId), this.deps.store.listRentalMarks(c.tenantId),
    ]);
    return soleChecks({ rented: new Set(marks.filter((m) => m.target && m.pct === 100).map((m) => m.entryId)), year: y, accounts: c.accounts, entries, shares, assets, sole: bkSoleOf(c.settings) });
  }
}
