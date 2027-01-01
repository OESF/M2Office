/**
 * @file 個人事業主の所得税の確定申告の処理（仕様書 第61.11節・第61.13節、ADR-0202・ADR-0203）。決算書の数字と本人の答えから、第一表と第二表・明細書・e-Tax に読み込むデータを作る。
 *
 * - **中身を見られるのは、事業主本人と、本人が許した人だけ。** 会社の管理者と経理の担当も、許されていなければ見られない。データベースの行ごとの決まりでも同じに守る（移行 281）
 * - 申告書は保存せず、開くたびに計算する。残すのは答えと、出した日と、出したときの欄の値
 * - 帳簿の操作の記録と監査の記録には、変えたことと年だけを残し、中身と変えた項目の名前は書かない（医療費や家族のことが、帳簿の担当に伝わらないように）
 * - 秘書は、付属の業務「確定申告の準備」から `current` と `tell` で扱う（第61.14節、ADR-0207）。頼みと答えの中身は 7 日で消す
 * - **M2Office は申告も納付もしない**
 */

import {
  BK_HOUSING_DEALS, BK_HOUSING_SCOPES, BK_HOUSING_TAXES, BK_HOUSING_TYPES, BK_INCOME_BILLS, BK_INCOME_CREDITS, BK_INCOME_DISABILITY, BK_INCOME_EFFORTS, BK_INCOME_GIFTS, BK_INCOME_GIFT_WAYS, BK_INCOME_LIFE, BK_INCOME_LIMITS, BK_INCOME_QUAKE, BK_INCOME_SMALL, BK_INCOME_SPECIALS, BK_INCOME_WIDOW, BK_LIMITS, DEFAULT_INCOME_ANSWERS, bkSoleOf,
  type BkFiler, type BkHousingPart, type BkIncomeAnswers, type BkIncomeBooks, type BkIncomeClosed, type BkIncomeCredit, type BkIncomeFiled, type BkIncomeHousing, type BkIncomeLine, type BkIncomeLoss, type BkIncomePolicy, type BkIncomeRead, type BkPriorRead, type BkIncomeRelative, type BkIncomeSpecial, type BkIncomeView, type BkSoleStatementView,
} from '@m2office/shared';
import type { LlmProvider } from '../../llm/provider.js';
import type { ClosingBooks } from '../closing-service.js';
import { incomeTaxRules } from '../law/income-tax-2026.js';
import { TAX_OFFICES } from '../law/tax-offices.js';
import type { AccountingSole } from '../sole.js';
import type { BkOwner } from '../store.js';
import { badLetters } from './etax.js';
import { isDay, mergeFiler, obj, returnToday, savedFiler, soleFilerGaps, str, type Fail, type ReturnDeps, type Who } from './common.js';
import { detailSheets, incomeCsv, firstSheet, headSheet, payersOf, secondSheet, workersOf } from './income-sheets.js';
import { applyProofs, readProofs } from './income-proofs.js';
import { applyPrior, priorFiler } from './prior-apply.js';
import { hasUndo, noUndo, type PriorBooks, type PriorFile } from '../prior-books-service.js';
import { housingTodo, livingPercent } from './income-housing.js';
import { LOSS_YEARS, backText, carryBack, lossesAfter } from './income-loss.js';
import { calcIncomeTax, type IncomeTaxResult } from './income-tax.js';
import { buildIncomeXtx } from './income-xtx.js';
import { changeIncome } from './income-talk.js';
import { incomeKeptUntil } from './income-keep.js';
import { INCOME_KEEP, SOLE_DEADLINES } from '../law/deadlines.js';
import { incomePdf } from './pdf.js';

/** `AccountingService` から借りる処理。 */
export interface IncomeDeps extends Pick<ReturnDeps, 'store' | 'company' | 'parties' | 'record' | 'now' | 'shop'> {
  sole: AccountingSole;
  /** 前の年の申告書を読む処理（決算書を帳簿に入れるのは、経理の担当だけ） */
  prior: PriorBooks;
  /** 個人事業の会社の帳簿の様子。経理の担当かは確かめない（区画の権限は、この処理が確かめる） */
  books: (tenantId: string) => Promise<ClosingBooks | Fail>;
  llmFor: (tenantId: string) => Promise<LlmProvider>;
  log: { warn: (message: string, extra?: Record<string, unknown>) => void };
  /** 会計を使える人で、止められていなければ、会社の管理者か */
  person: (who: Who) => Promise<{ admin: boolean } | null>;
  /** 会社の、いま使えている人 */
  people: (tenantId: string) => Promise<{ id: string; name: string }[]>;
}

const CORNER = '決算書の数字を使って、国税庁の確定申告書等作成コーナーで作ってください';
const DENIED = '確定申告の中身を見られるのは、事業主本人と、本人が許した人だけです';
const OWNER_ONLY = '事業主本人だけができます';
const era = (year: number) => `令和 ${year - 2018} 年分`;
const yenOf = (v: unknown): number => { const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.normalize('NFKC').replace(/[,円\s]/g, '')) : 0; return Number.isSafeInteger(n) && n >= 0 && n <= BK_LIMITS.amountMax ? n : 0; };
const orNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : yenOf(v));
const list = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, max).map(obj) : []);
const dayOf = (v: unknown): string | null => (isDay(v) ? v : null);
/** 決まった選択肢の名前だけを受け取る。 */
const oneOf = <T extends object, D>(options: T, v: unknown, other: D): keyof T | D => (Object.hasOwn(options, String(v)) ? v as keyof T : other);
const disabilityOf = (v: unknown) => oneOf(BK_INCOME_DISABILITY, v, 'none' as const);

function relativeOf(r: Record<string, unknown>, spouse: boolean): BkIncomeRelative {
  const cohabiting = r['cohabiting'] !== false;
  return {
    name: str(r['name'], 30), relation: spouse ? '配偶者' : str(r['relation'], 10), birthDate: dayOf(r['birthDate']), pay: orNull(r['pay']), pension: yenOf(r['pension']), other: yenOf(r['other']),
    disability: disabilityOf(r['disability']), cohabiting, address: cohabiting ? '' : str(r['address'], 60),
  };
}

/** 広さ。小数第 2 位まで。 */
const areaOf = (v: unknown): number => { const n = Number(typeof v === 'string' ? v.normalize('NFKC').replace(/[,㎡\s]/g, '') : v ?? 0); return Number.isFinite(n) && n > 0 && n < 1_000_000 ? Math.round(n * 100) / 100 : 0; };
const monthOf = (v: unknown): string => (typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : '');

function partOf(v: unknown): BkHousingPart {
  const p = obj(v);
  const [n, d] = (Array.isArray(p['share']) ? p['share'] : []).map(yenOf) as [number?, number?];
  return { price: yenOf(p['price']), subsidy: yenOf(p['subsidy']), gift: yenOf(p['gift']), area: areaOf(p['area']), living: areaOf(p['living']), share: n && d && n <= d && d <= 99_999_999 ? [n, d] : [1, 1] };
}

/** 住宅ローン控除の答え。 */
function housingOf(v: unknown): BkIncomeHousing {
  const h = obj(v);
  const L = BK_INCOME_LIMITS;
  return {
    movedIn: dayOf(h['movedIn']), type: oneOf(BK_HOUSING_TYPES, h['type'], null), deal: oneOf(BK_HOUSING_DEALS, h['deal'], null), tax: oneOf(BK_HOUSING_TAXES, h['tax'], null), contractedOn: dayOf(h['contractedOn']), young: h['young'] === true, delayed: h['delayed'] === true,
    house: partOf(h['house']), land: h['land'] ? partOf(h['land']) : null, owners: list(h['owners'], L.owners).map((o) => ({ name: str(o['name'], 30), kana: str(o['kana'], 30) })),
    loans: list(h['loans'], L.loans).map((l) => ({
      scope: oneOf(BK_HOUSING_SCOPES, l['scope'], 'both' as const), lender: str(l['lender'], 30), address: str(l['address'], 60), original: yenOf(l['original']), borrowedOn: dayOf(l['borrowedOn']), from: monthOf(l['from']), to: monthOf(l['to']),
      balance: orNull(l['balance']), certifiedOn: dayOf(l['certifiedOn']), refinanced: orNull(l['refinanced']), direct: l['direct'] === true,
    })),
  };
}

/** 答えを、読める形だけ受け取って重ねる。渡さなかった項目は変えない。 */
export function mergeIncome(cur: BkIncomeAnswers, p: Record<string, unknown>): BkIncomeAnswers {
  const next = structuredClone(cur);
  const has = (k: keyof BkIncomeAnswers) => Object.hasOwn(p, k);
  const L = BK_INCOME_LIMITS;
  for (const [k, max] of [['job', 20], ['shop', 30]] as const) if (has(k)) next[k] = str(p[k], max);
  for (const k of ['birthDate', 'openedOn', 'closedOn'] as const) if (has(k)) next[k] = dayOf(p[k]);
  for (const k of ['student', 'otherOffice', 'checked'] as const) if (has(k)) next[k] = p[k] === true;
  if (has('disability')) next.disability = disabilityOf(p['disability']);
  if (has('widow')) next.widow = p['widow'] === 'widow' || p['widow'] === 'single-parent' ? p['widow'] : 'none';
  if (has('widowBy')) next.widowBy = oneOf(BK_INCOME_WIDOW, p['widowBy'], null);
  if (has('resident')) next.resident = p['resident'] === 'salary' ? 'salary' : 'self';
  if (has('spouse')) next.spouse = p['spouse'] === null ? null : relativeOf(obj(p['spouse']), true);
  if (has('relatives')) next.relatives = list(p['relatives'], L.family).map((r) => relativeOf(r, false));
  if (has('slips')) next.slips = list(p['slips'], L.slips).map((s) => ({ kind: s['kind'] === 'pension' ? 'pension' : 'salary', payer: str(s['payer'], 30), address: str(s['address'], 60), pay: yenOf(s['pay']), tax: yenOf(s['tax']), social: yenOf(s['social']), life: yenOf(s['life']), earthquake: yenOf(s['earthquake']), housing: s['kind'] === 'pension' ? 0 : yenOf(s['housing']), housingOn: dayOf(s['housingOn']) }));
  if (has('payers')) next.payers = list(p['payers'], 200).map((s) => ({ party: str(s['party'], 80), address: str(s['address'], 60), withheld: orNull(s['withheld']) }));
  if (has('workers')) next.workers = list(p['workers'], L.workers).map((s) => ({ name: str(s['name'], 40), birthDate: dayOf(s['birthDate']), months: Math.min(12, yenOf(s['months'])), amount: orNull(s['amount']) }));
  const lines = (v: unknown): BkIncomeLine[] => list(v, L.lines).map((s) => ({ label: str(s['label'], 20), amount: orNull(s['amount']) }));
  if (has('social')) next.social = lines(p['social']);
  if (has('small')) next.small = list(p['small'], L.lines).map((s) => ({ kind: oneOf(BK_INCOME_SMALL, s['kind'], 'mutual' as const), amount: orNull(s['amount']) }));
  const policies = <T extends object>(kinds: T, v: unknown, first: keyof T & string): BkIncomePolicy<keyof T & string>[] => list(v, L.policies).map((s) => ({ kind: oneOf(kinds, s['kind'], first) as keyof T & string, company: str(s['company'], 30), amount: orNull(s['amount']) }));
  if (has('life')) next.life = policies(BK_INCOME_LIFE, p['life'], 'newGeneral');
  if (has('earthquake')) next.earthquake = policies(BK_INCOME_QUAKE, p['earthquake'], 'quake');
  if (has('medical')) {
    const v = obj(p['medical']);
    const n = obj(v['notice']);
    const kind = v['kind'] === 'medical' || v['kind'] === 'self' ? v['kind'] : 'none';
    next.medical = kind === 'none' ? structuredClone(DEFAULT_INCOME_ANSWERS.medical) : {
      kind, notice: kind === 'medical' ? { listed: yenOf(n['listed']), paid: yenOf(n['paid']), covered: yenOf(n['covered']) } : { listed: 0, paid: 0, covered: 0 },
      bills: list(v['bills'], L.bills).map((b) => ({ person: kind === 'medical' ? str(b['person'], 30) : '', payee: str(b['payee'], 40), kind: kind === 'medical' ? oneOf(BK_INCOME_BILLS, b['kind'], 'care' as const) : 'drug', item: kind === 'self' ? str(b['item'], 100) : '', paid: yenOf(b['paid']), covered: yenOf(b['covered']) })),
      effort: kind === 'self' ? oneOf(BK_INCOME_EFFORTS, v['effort'], null) : null, effortBy: kind === 'self' ? str(v['effortBy'], 30) : '',
    };
  }
  if (has('gifts')) next.gifts = list(p['gifts'], L.gifts).map((s) => ({ to: str(s['to'], 40), kind: oneOf(BK_INCOME_GIFTS, s['kind'], 'other' as const), amount: yenOf(s['amount']), on: dayOf(s['on']), address: str(s['address'], 60), credit: s['kind'] === 'furusato' ? null : oneOf(BK_INCOME_CREDITS, s['credit'], null) }));
  if (has('giftWays')) { const w = obj(p['giftWays']); next.giftWays = Object.fromEntries((Object.keys(BK_INCOME_CREDITS) as BkIncomeCredit[]).map((k) => [k, oneOf(BK_INCOME_GIFT_WAYS, w[k], 'auto' as const)])) as BkIncomeAnswers['giftWays']; }
  if (has('housing')) next.housing = p['housing'] ? housingOf(p['housing']) : null;
  if (has('losses')) next.losses = list(p['losses'], L.losses).map((l) => ({ year: yenOf(l['year']), amount: yenOf(l['amount']) })).filter((l) => l.year > 2000);
  if (has('prepaid')) next.prepaid = yenOf(p['prepaid']);
  if (has('prior')) {
    const v = obj(p['prior']);
    const b = obj(v['boxes']);
    const year = Number(v['year']);
    // 申告納税額（50）だけは、還付のときマイナスになる
    next.prior = p['prior'] && Number.isInteger(year) && year > 2000 ? { year, boxes: { 31: yenOf(b['31']), 44: yenOf(b['44']), 50: Number.isSafeInteger(b['50']) ? b['50'] as number : 0, 59: yenOf(b['59']) } } : null;
  }
  if (has('specials')) next.specials = (Array.isArray(p['specials']) ? p['specials'] : []).filter((x): x is BkIncomeSpecial => Object.hasOwn(BK_INCOME_SPECIALS, String(x)));
  if (next.specials.length > 0) next.checked = false;
  return next;
}

/** 前の年の答えから、次の年も同じと考えられるものだけを引き継ぐ。額は引き継がず、聞き直す。 */
export function carryIncome(p: BkIncomeAnswers): BkIncomeAnswers {
  const again = (r: BkIncomeRelative): BkIncomeRelative => ({ ...r, pay: null, pension: 0, other: 0 });
  const lines = <T extends BkIncomeLine | BkIncomeAnswers['small'][number] | BkIncomeAnswers['life'][number] | BkIncomeAnswers['earthquake'][number]>(l: T[]): T[] => l.map((x) => ({ ...x, amount: null }));
  return {
    ...structuredClone(DEFAULT_INCOME_ANSWERS), birthDate: p.birthDate, job: p.job, shop: p.shop, disability: p.disability, widow: p.widow, widowBy: p.widowBy, spouse: p.spouse ? again(p.spouse) : null, relatives: p.relatives.map(again),
    payers: p.payers.map((x) => ({ ...x, withheld: null })), workers: p.workers.map((x) => ({ ...x, amount: null })), social: lines(p.social), small: lines(p.small), life: lines(p.life), earthquake: lines(p.earthquake), resident: p.resident, otherOffice: p.otherOffice, giftWays: p.giftWays,
    housing: p.housing ? { ...p.housing, loans: p.housing.loans.map((l) => ({ ...l, balance: null, certifiedOn: null })) } : null,
  };
}

/** 事業主の見込みのもと。 */
export interface OutlookGround {
  c: ClosingBooks; owner: BkOwner; answers: BkIncomeAnswers;
  /** 前の年の額で補ったものの名前 */
  filled: string[];
  filed: BkIncomeFiled | null; last: BkIncomeFiled | null; statement: BkSoleStatementView; withheld: number; losses: BkIncomeLoss[];
  /** 前の年の申告納税額（予定納税のもと） */
  priorTax: number | null;
  /** 年の途中から付け始めた帳簿か（開業した年を除く） */
  partial: boolean; years: number[];
}

/** 今年まだ聞いていない額を、前の年の答えで補う（見込みだけに使う。医療費と寄附は、年ごとに違うので補わない）。 */
export function fillIncome(a: BkIncomeAnswers, prev: BkIncomeAnswers | null): { answers: BkIncomeAnswers; filled: string[] } {
  if (!prev) return { answers: a, filled: [] };
  const filled = new Set<string>();
  const from = <T extends { amount: number | null }>(now: T[], was: T[], same: (x: T, y: T) => boolean, name: (x: T) => string): T[] => now.map((x, i) => {
    const y = x.amount === null ? was.find((w, j) => j === i && same(x, w)) ?? was.find((w) => same(x, w)) : null;
    if (!y?.amount) return x;
    filled.add(name(x));
    return { ...x, amount: y.amount };
  });
  const kin = (x: BkIncomeRelative, y: BkIncomeRelative | null | undefined): BkIncomeRelative => {
    if (x.pay !== null || !y || y.pay === null) return x;
    filled.add(`${x.name || 'ご家族'}の収入`);
    return { ...x, pay: y.pay, pension: y.pension, other: y.other };
  };
  const answers: BkIncomeAnswers = {
    ...a, social: from(a.social, prev.social, (x, y) => x.label === y.label, (x) => x.label), small: from(a.small, prev.small, (x, y) => x.kind === y.kind, (x) => BK_INCOME_SMALL[x.kind]),
    life: from(a.life, prev.life, (x, y) => x.company === y.company && x.kind === y.kind, () => '生命保険料'), earthquake: from(a.earthquake, prev.earthquake, (x, y) => x.company === y.company && x.kind === y.kind, () => '地震保険料'),
    spouse: a.spouse ? kin(a.spouse, prev.spouse) : null, relatives: a.relatives.map((x) => kin(x, prev.relatives.find((y) => y.name === x.name && y.birthDate === x.birthDate))),
  };
  const was = prev.housing;
  if (answers.housing && was && answers.housing.loans.some((l) => l.balance === null)) {
    answers.housing = { ...answers.housing, loans: answers.housing.loans.map((l, i) => { const y = was.loans[i]; if (l.balance !== null || !y?.balance) return l; filled.add('住宅ローンの残高'); return { ...l, balance: y.balance }; }) };
  }
  return { answers, filled: [...filled] };
}

/** 決算書から、申告書のもとになる額を取る。専従者給与と青色申告特別控除は、事業と不動産の計。 */
export function incomeBooks(s: BkSoleStatementView): Omit<BkIncomeBooks, 'withheld' | 'workers'> {
  const blue = s.filing === 'blue';
  const field = (no: string) => s.pages[0]?.fields.find((x) => x.no === no)?.amount ?? 0;
  const p = s.property;
  return {
    filing: s.filing, sales: field(blue ? '①' : '④'), income: s.income, family: field(blue ? '㊳' : '⑳') + (!p ? 0 : blue ? p.pages[0]!.fields.find((x) => x.no === '⑳')!.amount : p.family), blueDeduction: s.deduction.amount + (p?.deduction ?? 0),
    ...(p ? { property: { sales: p.revenue, income: p.declared, deduction: p.deduction, special: p.declared === p.income ? 0 : p.income, only: p.only } } : {}),
  };
}

/** 書く前に、足りない答え。 */
export function incomeTodo(a: BkIncomeAnswers, b: BkIncomeBooks, year: number): string[] {
  const out: string[] = [];
  if (!a.birthDate) out.push('あなたの生年月日を入れてください');
  const family = [...(a.spouse ? [a.spouse] : []), ...a.relatives];
  for (const p of family) {
    const who = p.name ? `${p.name}さん` : 'ご家族';
    const lack = [...(p.name ? [] : ['名前']), ...(p.relation ? [] : ['続柄']), ...(p.birthDate ? [] : ['生年月日']), ...(p.pay === null ? ['給与の年収（無ければ 0）'] : []), ...(p.cohabiting || p.address ? [] : ['住所'])];
    if (lack.length > 0) out.push(`${who}の${lack.join('・')}を入れてください`);
    if (p.name && b.family > 0 && b.workers.some((w) => w.name.replace(/\s/g, '') === p.name.replace(/\s/g, ''))) out.push(`${who}は家族の従業員なので、配偶者控除・扶養控除は受けられません。「家族」から外してください`);
  }
  for (const s of a.slips) if (!s.payer || s.pay === 0) out.push('源泉徴収票の支払者と支払金額を入れてください');
  if (a.widow === 'widow' && !a.widowBy) out.push('寡婦になったわけ（死別・離婚など）を選んでください');
  const paid = [...a.social.map((l) => ({ name: l.label, amount: l.amount })), ...a.small.map((l) => ({ name: BK_INCOME_SMALL[l.kind], amount: l.amount })), ...[...a.life, ...a.earthquake].map((p) => ({ name: p.company, amount: p.amount }))];
  for (const l of paid) if (!l.name || l.amount === null) out.push(`${l.name || '保険料の名前か会社の名前'}${l.name ? 'の、この年に払った額' : 'と額'}を入れてください`);
  if (a.gifts.some((g) => !g.to || !g.address || g.amount === 0 || !g.on?.startsWith(String(year)))) out.push('寄附した日（この年の中の日）・寄附先とその所在地・額を入れてください');
  const m = a.medical;
  if (m.kind === 'medical' && m.notice.paid === 0 && m.bills.length === 0) out.push('医療費のお知らせの額か、医療費の明細を入れてください');
  if (m.kind === 'medical' && m.bills.some((x) => !x.person || !x.payee || x.paid === 0)) out.push('医療費の明細の、受けた人・病院や薬局の名前・払った額を入れてください');
  if (m.kind === 'self' && (!m.effort || !m.effortBy)) out.push('健康のための取組と、その書類を出したところ（病院・市区町村・勤務先など）を入れてください');
  if (m.kind === 'self' && (m.bills.length === 0 || m.bills.some((x) => !x.payee || !x.item || x.paid === 0))) out.push('買った医薬品の、店・医薬品の名前・払った額を入れてください');
  const noAddress = payersOf(a, b).filter((p) => p.tax > 0 && !p.address);
  if (noAddress.length > 0) out.push(`報酬から税金を引いた相手の所在地を入れてください（${noAddress.map((p) => p.party || '名前なし').slice(0, 3).join('、')}${noAddress.length > 3 ? 'ほか' : ''}）`);
  const workers = workersOf(a, b);
  for (const w of workers) if (!w.birthDate || w.months === 0 || w.amount === null) out.push(`家族の従業員の${w.name}さんの、生年月日・働いた月数${w.amount === null ? '・給与の額' : ''}を入れてください`);
  if (workers.length > 1 && workers.every((w) => w.amount !== null) && workers.reduce((n, w) => n + w.amount!, 0) !== b.family) out.push(`家族の従業員の給与の合計が、決算書の額（${b.family.toLocaleString('ja-JP')} 円）と合いません`);
  if (b.family > 0 && b.workers.length === 0) out.push('会計の「設定」で、届け出た家族の従業員の名前を入れてください');
  if (a.housing) out.push(...housingTodo(a.housing, year));
  if (a.housing && a.slips.some((s) => s.housing > 0)) out.push('住宅ローン控除は、年末調整で引かれています。「住宅ローン」の答えを外してください');
  for (const s of a.slips) if (s.housing > 0 && !s.housingOn) out.push('源泉徴収票の住宅ローン控除の、住み始めた日を入れてください');
  for (const l of a.losses) if (l.year >= year || l.year < year - LOSS_YEARS || l.amount === 0) out.push(`繰り越した赤字の年と額を確かめてください。引けるのは、前の ${LOSS_YEARS} 年の赤字だけです`);
  if (new Set(a.losses.map((l) => l.year)).size < a.losses.length) out.push('繰り越した赤字に、同じ年が 2 つあります。1 つにまとめてください');
  const home = a.housing ? [...a.housing.owners.flatMap((o) => [o.name, o.kana]), ...a.housing.loans.flatMap((l) => [l.lender, l.address])] : [];
  const odd = badLetters([a.job, a.shop, m.effortBy, ...family.flatMap((p) => [p.name, p.relation, p.address]), ...a.slips.flatMap((s) => [s.payer, s.address]), ...paid.map((l) => l.name), ...a.gifts.flatMap((g) => [g.to, g.address]), ...m.bills.flatMap((x) => [x.person, x.payee, x.item]), ...home].join(''));
  if (odd.length > 0) out.push(`申告のデータに書けない字（${odd.join('')}）を、ほかの字に置き換えてください`);
  if (!a.checked) out.push('「当てはまるもの」が無いかを確かめてください');
  return [...new Set(out)];
}

const yenText = (n: number) => `${n.toLocaleString('ja-JP')} 円`;

/** 申告書に添えて伝えること: 赤字・寄附の引き方・住宅ローン控除と家事按分の食い違い。 */
function notesOf(x: { year: number; due: string; answers: BkIncomeAnswers; result: IncomeTaxResult; last: BkIncomeFiled | null; homeUse: { label: string; pct: number }[] }): string[] {
  const { result: r, answers: a, year } = x;
  const day = `${Number(x.due.slice(5, 7))} 月 ${Number(x.due.slice(8))} 日`;
  const out: string[] = [];
  const now = r.boxes['next0'] ?? 0;
  const before = x.last?.boxes ?? (a.prior?.year === year - 1 ? a.prior.boxes : null);
  const part = before && before['50']! >= SOLE_DEADLINES.prepayLine ? Math.floor(before['50']! / 300) * 100 : 0;
  if (part > 0 && a.prepaid === 0) out.push(`前の年の税額から、${year} 年は予定納税（1 回 ${yenText(part)}ほどを 7 月と 11 月に）の通知が届いたはずです。払っていれば、その額を「予定納税」に入れてください`);
  if (now > 0) {
    out.push(`今年の赤字 ${yenText(now)}は、${day}までに申告すれば、次の ${LOSS_YEARS} 年の所得から引けます。納める税金が無くても、必ず出してください`);
    const back = before && incomeTaxRules(year - 1) ? carryBack(incomeTaxRules(year - 1)!, before, now) : 0;
    if (back > 0) out.push(backText(back, day));
  }
  const rest = r.loss.next.filter((l) => l.year < year);
  if (r.loss.used > 0) out.push(`前の年までの赤字から ${yenText(r.loss.used)}を、今年の所得から引きました${rest.length > 0 ? `。残りの ${yenText(rest.reduce((n, l) => n + l.amount, 0))}は、次の年に繰り越します` : ''}`);
  const lost = (r.boxes['loss3'] ?? 0) - (r.boxes['used3'] ?? 0);
  if (lost > 0) out.push(`${year - 3} 年の赤字の残り ${yenText(lost)}は、繰り越せる年数が終わります`);
  if (r.loss.next.length > 0) out.push('赤字を引き継ぐには、所得の少ない年も、続けて申告してください');
  for (const [k, n] of Object.entries(r.better) as [BkIncomeCredit, number][]) {
    if (a.giftWays[k] === 'auto' && n > 0) out.push(`${BK_INCOME_CREDITS[k].replace(/（.*）/, '')}への寄附は、${r.ways[k] === 'credit' ? '税額' : '所得'}から引く方が、税金が ${yenText(n)}少ないので、そうしました`);
    if (a.giftWays[k] !== 'auto' && n < 0) out.push(`${BK_INCOME_CREDITS[k].replace(/（.*）/, '')}への寄附は、${r.ways[k] === 'credit' ? '所得' : '税額'}から引く方が、税金が ${yenText(-n)}少なくなります`);
  }
  const loan = r.boxes['35'] ?? 0;
  if (loan > 0) {
    const used = Math.min(loan, Math.max(0, (r.boxes['32'] ?? 0) - (r.boxes['33'] ?? 0) - (r.boxes['34'] ?? 0)));
    out.push(`住宅ローン控除 ${yenText(loan)}${used < loan ? `のうち、所得税から引けたのは ${yenText(used)}です。引ききれない分は、次の年の住民税から引かれることがあります（市区町村が計算します）` : 'を、所得税から引きました'}`);
  }
  if (a.housing && a.housing.house.area > 0) {
    const work = Math.round(100 - (a.housing.house.living * 100) / a.housing.house.area);
    for (const u of x.homeUse) if (Math.abs(u.pct - work) > 10) out.push(`帳簿では「${u.label}」の ${u.pct}% を仕事の分にしていますが、住宅ローン控除の答えでは、家の ${work}% が仕事の分です。どちらが正しいかを確かめてください`);
    if (livingPercent(a.housing.house) < 100) out.push(`住まいに使う割合が ${livingPercent(a.housing.house)}% なので、ローンの残高のその分だけを控除の対象にしました`);
  }
  return out;
}

/** 読み込んだ前の年の申告書の、申告納税額。違う年のものなら `null`。 */
const priorBoxes = (a: unknown, year: number): number | null => { const { prior } = mergeIncome(DEFAULT_INCOME_ANSWERS, { prior: obj(a)['prior'] }); return prior?.year === year ? prior.boxes['50'] ?? null : null; };

/** 区画を開いた結果。 */
interface Gate { c: ClosingBooks; owner: BkOwner; /** 答えが残っている年と、出した日 */ kept: { year: number; filedOn: string | null }[]; people: { id: string; name: string }[] }
interface Made { view: BkIncomeView; result: IncomeTaxResult; statement: BkSoleStatementView; parties: Map<string, { address?: string; number?: string }> }

/**
 * 所得税の確定申告の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。どの口も、初めに `gate` で事業主か許された人かを確かめる
 */
export class IncomeReturns {
  constructor(private readonly deps: IncomeDeps) {}

  /** その人が、確定申告の区画を見られるか（事業主本人か、許された人）。 */
  async allowed(who: Who): Promise<boolean> {
    const o = await this.deps.store.getOwner(who.tenantId);
    return !!o && (o.userId === who.userId || o.allowed.includes(who.userId));
  }

  /** 確定申告のタブを出すか（区画を見られる人か、事業主がまだ決まっていないとき）。 */
  async tab(who: Who): Promise<boolean> {
    const o = await this.deps.store.getOwner(who.tenantId);
    if (o && (o.userId === who.userId || o.allowed.includes(who.userId))) return true;
    return !o || !(await this.deps.people(who.tenantId)).some((p) => p.id === o.userId);
  }

  private async gate(who: Who): Promise<Fail | { closed: BkIncomeClosed } | Gate> {
    const me = await this.deps.person(who);
    if (!me) return { error: DENIED };
    const c = await this.deps.books(who.tenantId);
    if ('error' in c) return c;
    const [owner, people] = await Promise.all([this.deps.store.getOwner(who.tenantId), this.deps.people(who.tenantId)]);
    // 事業主の利用を止めた後は、会社の管理者が決め直せる（前の事業主の答えは、新しい事業主には見えない）
    const live = owner && people.some((p) => p.id === owner.userId) ? owner : null;
    if (!live) return { closed: { state: 'unset', canSet: me.admin, me: who.userId, users: me.admin ? people : [] } };
    if (live.userId !== who.userId && !live.allowed.includes(who.userId)) return { closed: { state: 'denied', canSet: false, me: who.userId, users: [] } };
    return { c, owner: live, people, kept: await this.deps.store.incomeYears(who.tenantId, who.userId, live.userId) };
  }

  /** 選べる年。帳簿を始めた年から今年まで（残す期間を過ぎて、答えを消した年は除く。第61.13節）。ふつうは前の年（無ければ今年）を開く。 */
  private yearOf({ c, kept }: Pick<Gate, 'c' | 'kept'>, year: unknown): { year: number; years: number[] } | null {
    const today = returnToday(this.deps);
    const [first, now] = [Number(c.start.slice(0, 4)), Number(today.slice(0, 4))];
    const years = Array.from({ length: Math.max(1, now - first + 1) }, (_, k) => first + k).filter((y) => today <= incomeKeptUntil(y, null) || kept.some((k) => k.year === y)).reverse();
    if (year === undefined || year === null || year === '') return { year: Math.max(first, now - 1), years };
    const y = Number(year);
    return years.includes(y) ? { year: y, years } : null;
  }

  private async answers(who: Who, owner: string, year: number): Promise<{ answers: BkIncomeAnswers; filed: BkIncomeFiled | null; /** 前の年に出した申告書の、欄の値 */ last: BkIncomeFiled | null }> {
    const { store } = this.deps;
    const [cur, prev] = await Promise.all([year, year - 1].map((y) => store.getIncome(who.tenantId, who.userId, owner, y)));
    const last = prev?.filed ?? null;
    // 残してある答えも、いまの形で読み直す（前の版の形のまま計算に渡さない）
    if (cur) return { answers: mergeIncome(DEFAULT_INCOME_ANSWERS, obj(cur.answers)), filed: cur.filed, last };
    return { answers: prev ? carryIncome(mergeIncome(DEFAULT_INCOME_ANSWERS, obj(prev.answers))) : { ...structuredClone(DEFAULT_INCOME_ANSWERS), shop: (await this.deps.shop(who.tenantId)).slice(0, 30) }, filed: null, last };
  }

  private async make(who: Who, g: Gate, year: number, years: number[]): Promise<Made> {
    const { c, owner, people } = g;
    const [saved, book, filer, parties] = await Promise.all([this.answers(who, owner.userId, year), this.deps.sole.forIncome(c, year), savedFiler(this.deps, c.tenantId), this.deps.parties(c.tenantId)]);
    const { statement } = book;
    const blue = statement.filing === 'blue';
    const books: BkIncomeBooks = {
      ...incomeBooks(statement), withheld: book.withheld.map(({ party, received, withheld }) => ({ party, received, withheld })), workers: bkSoleOf(c.settings).family.map(({ name, relation }) => ({ name, relation })),
    };
    // 相手の所在地は、請求書の宛先と受け取った書類から分かっていれば聞かない
    const answers: BkIncomeAnswers = { ...saved.answers, payers: books.withheld.map((w) => { const p = saved.answers.payers.find((x) => x.party === w.party); const known = parties.get(w.party); return { party: w.party, address: p?.address || known?.number?.replace(/^T/, '') || known?.address || '', withheld: p?.withheld ?? null }; }) };
    const law = incomeTaxRules(year);
    // 前の年の申告を残していれば、その控えの残りを引き継ぐ（手で入れた額と食い違わせない）
    const losses = saved.last ? lossesAfter(saved.last, year - 1) : saved.answers.losses;
    const result = calcIncomeTax({ law: law ?? incomeTaxRules(2026)!, answers, business: books, withheld: payersOf(answers, books).reduce((n, p) => n + p.tax, 0), losses, blue });
    const b = result.boxes;
    const stop = !law ? `${era(year)}の申告書の決まりは、まだ入っていません。国税庁の手引きが出てから作れるようにします`
      : answers.specials.length > 0 ? `「${BK_INCOME_SPECIALS[answers.specials[0]!]}」ときの申告書は、まだ作れません。${CORNER}`
        : book.partial && !book.founded ? `${c.start.slice(0, 4)} 年 ${Number(c.start.slice(5))} 月から付け始めたため、1 月からの数字がそろっていません。前の帳簿と合わせて、国税庁の確定申告書等作成コーナーで作ってください`
          : result.total < 0 && !blue ? `所得の合計が赤字（${(-result.total).toLocaleString('ja-JP')} 円）です。白色申告では、赤字を次の年に繰り越せません。申告が要るか（税金を引かれていれば戻ります）を確かめて、${CORNER}`
            : result.total > law.incomeLimit ? `所得が大きいときの別の計算に、まだ対応していません。${CORNER}` : '';
    const sum = b['52'] ?? -(b['53'] ?? 0);
    const gaps = soleFilerGaps(filer, sum < 0);
    const todo = stop ? [] : [
      ...(statement.left.length > 0 ? [`決算書が、まだ下書きです（残り ${statement.left.length} つ）`] : []), ...(statement.property?.lacks ?? []), ...incomeTodo({ ...answers, losses }, books, year),
      ...(book.founded && !answers.openedOn ? ['事業を始めた日を入れてください'] : []), ...(gaps.length > 0 ? [`申告書に書く情報に足りないところがあります（${gaps.join('、')}）`] : []),
    ];
    const due = law?.dueOn ?? `${year + 1}-03-15`;
    const notes = stop ? [] : [...result.warnings, ...notesOf({ year, due, answers, result, last: saved.last, homeUse: book.homeUse })];
    const { filed } = saved;
    const mine = owner.userId === who.userId;
    const view: BkIncomeView = {
      year, to: `${year}-12`, years: years.map((y) => `${y}-12`), due, transferOn: law?.transferOn ?? '', losses: { list: losses, filed: !!saved.last }, answers: { ...answers, filed: filed ? { on: filed.on } : null }, books, stop, todo, notes,
      total: stop ? null : { tax: b['46']!, withheld: b['49']!, prepaid: answers.prepaid, sum }, sheets: stop ? [] : [headSheet(answers, filer, sum < 0), ...firstSheet(result), ...secondSheet(answers, books, result, year), ...detailSheets(answers, result, year)],
      changed: !!filed && !stop && [...new Set([...Object.keys(filed.boxes), ...Object.keys(b)])].some((k) => (filed.boxes[k] ?? 0) !== (b[k] ?? 0)),
      filer, filerGaps: gaps, offices: TAX_OFFICES, owner: { id: owner.userId, name: people.find((p) => p.id === owner.userId)?.name ?? '', mine }, allowed: mine ? owner.allowed : [], users: mine ? people.filter((p) => p.id !== owner.userId) : [],
    };
    return { view, result, statement, parties };
  }

  /**
   * 事業主の期限を決めるのに要る、区画の中の事実（第61.12節）。
   *
   * @returns 見られない人には `null`。事業主がまだ決まっていなければ、決められる人（会社の管理者）にだけ、`owner` を `null` にして返す
   */
  async forDeadlines(who: Who): Promise<{ c: ClosingBooks; owner: BkOwner | null; returns: { year: number; due: string; transferOn: string; filed: string | null; loss: boolean }[]; priorTax: number | null; openedOn: string | null } | null> {
    const g = await this.gate(who);
    if ('error' in g || ('closed' in g && (g.closed.state !== 'unset' || !g.closed.canSet))) return null;
    const c = 'closed' in g ? await this.deps.books(who.tenantId) : g.c;
    if ('error' in c) return null;
    const owner = 'closed' in g ? null : g.owner;
    const now = Number(returnToday(this.deps).slice(0, 4));
    const saved = await Promise.all([now - 1, now].map(async (year) => ({ year, row: owner ? await this.deps.store.getIncome(who.tenantId, who.userId, owner.userId, year) : null })));
    const [last, current] = saved.map((s) => s.row);
    // 申告の時期だけ、前の年が赤字か、引き継ぐ赤字があるかを見る。期限に遅れると、赤字が消えることがあるため
    const season = !('closed' in g) && !last?.filed && returnToday(this.deps).slice(5) <= '03-31' && !!incomeTaxRules(now - 1) && now - 1 >= Number(c.start.slice(0, 4));
    const loss = season && bkSoleOf(c.settings).filing === 'blue' && (await this.make(who, g, now - 1, [now - 1])).result.loss.next.length > 0;
    return {
      c, owner, priorTax: last?.filed?.boxes['50'] ?? (current ? priorBoxes(current.answers, now - 1) : null), openedOn: dayOf(current?.answers.openedOn) ?? dayOf(last?.answers.openedOn),
      returns: saved.filter((s) => s.year >= Number(c.start.slice(0, 4))).map((s) => { const law = incomeTaxRules(s.year); return { year: s.year, due: law?.dueOn ?? `${s.year + 1}-03-15`, transferOn: law?.transferOn ?? '', filed: s.row?.filed?.on ?? null, loss: s.year === now - 1 && loss }; }),
    };
  }

  /**
   * 事業主の見込みのもと（第61.22.6節）。今年まだ聞いていない額は、前の年の答えで補う。
   *
   * @returns 区画を見られなければ `closed`。その年の帳簿が無ければ `null`
   */
  async forOutlook(who: Who, year: number): Promise<Fail | { closed: BkIncomeClosed } | OutlookGround | null> {
    const g = await this.gate(who);
    if ('error' in g || 'closed' in g) return g;
    if (year < Number(g.c.start.slice(0, 4))) return null;
    const [cur, prev, book] = await Promise.all([this.answers(who, g.owner.userId, year), this.deps.store.getIncome(who.tenantId, who.userId, g.owner.userId, year - 1), this.deps.sole.forIncome(g.c, year)]);
    const { answers, filled } = fillIncome(cur.answers, prev ? mergeIncome(DEFAULT_INCOME_ANSWERS, obj(prev.answers)) : null);
    return {
      c: g.c, owner: g.owner, answers, filled, filed: cur.filed, last: cur.last, statement: book.statement, withheld: book.withheld.map((w) => answers.payers.find((p) => p.party === w.party)?.withheld ?? w.withheld).reduce((n, x) => n + x, 0),
      losses: cur.last ? lossesAfter(cur.last, year - 1) : answers.losses, priorTax: cur.last?.boxes['50'] ?? priorBoxes(answers, year - 1), partial: book.partial && !book.founded, years: this.yearOf(g, year)?.years ?? [],
    };
  }

  /** 区画を開いて、その年の申告書を作る。 */
  private async open(who: Who, year: unknown): Promise<Fail | (Gate & Made)> {
    const g = await this.gate(who);
    if ('error' in g) return g;
    if ('closed' in g) return { error: DENIED };
    const y = this.yearOf(g, year);
    if (!y) return { error: '年を選んでください' };
    return { ...g, ...(await this.make(who, g, y.year, y.years)) };
  }

  /** 確定申告の画面に出すもの。事業主が決まっていないか、許されていなければ、そのことだけを返す。 */
  async view(who: Who, year?: unknown): Promise<Fail | { closed: BkIncomeClosed } | { return: BkIncomeView }> {
    const g = await this.gate(who);
    if ('error' in g || 'closed' in g) return g;
    const y = this.yearOf(g, year);
    return y ? { return: (await this.make(who, g, y.year, y.years)).view } : { error: '年を選んでください' };
  }

  /** 答えを残す。 */
  async answer(who: Who, year: unknown, patch: unknown): Promise<Fail | { return: BkIncomeView }> {
    const g = await this.gate(who);
    if ('error' in g) return g;
    if ('closed' in g) return { error: DENIED };
    const y = year === undefined ? null : this.yearOf(g, year);
    if (!y) return { error: '年を選んでください' };
    const cur = await this.answers(who, g.owner.userId, y.year);
    await this.deps.store.saveIncome(who.tenantId, who.userId, g.owner.userId, y.year, { answers: mergeIncome(cur.answers, obj(patch)), filed: cur.filed });
    await this.deps.record(who, 'income', { year: y.year });
    return { return: (await this.make(who, g, y.year, y.years)).view };
  }

  /**
   * 源泉徴収票・支払調書・控除証明書の写真か PDF を読み、確かめを通ったものを答えに入れる（ADR-0205）。書類は残さない。
   *
   * @returns 入れた後の申告書と、入れたもの・確かめてほしいこと・入れなかったものとわけ
   */
  async readProof(who: Who, year: unknown, file: { bytes: Uint8Array; mimeType: string }): Promise<Fail | { return: BkIncomeView; read: BkIncomeRead }> {
    const g = await this.gate(who);
    if ('error' in g) return g;
    if ('closed' in g) return { error: DENIED };
    const y = year === undefined ? null : this.yearOf(g, year);
    if (!y) return { error: '年を選んでください' };
    const law = incomeTaxRules(y.year);
    if (!law) return { error: `${era(y.year)}の申告書の決まりは、まだ入っていません` };
    let docs: Awaited<ReturnType<typeof readProofs>>;
    try { docs = await readProofs(await this.deps.llmFor(who.tenantId), file.bytes, file.mimeType); } catch (err) {
      this.deps.log.warn('確定申告の書類を読めませんでした', { tenantId: who.tenantId, err });
      return { error: '書類を読めませんでした。少し待ってから、もう一度読み込んでください' };
    }
    if ('error' in docs) return docs;
    // 読んでいる間に変わった答えを消さないよう、読み終えてから答えを開き直す
    const { view } = await this.make(who, g, y.year, y.years);
    const { filed: _, ...before } = view.answers;
    const { answers, read } = applyProofs(before, docs, { year: y.year, owner: view.filer.name, books: view.books, law });
    if (read.done.length === 0) return { return: view, read };
    const cur = await this.answers(who, g.owner.userId, y.year);
    await this.deps.store.saveIncome(who.tenantId, who.userId, g.owner.userId, y.year, { answers: mergeIncome(answers, {}), filed: cur.filed });
    await this.deps.record(who, 'income', { year: y.year });
    return { return: (await this.make(who, g, y.year, y.years)).view, read };
  }

  /**
   * 前の年の申告書と決算書を読み、空いている答えと帳簿に入れる（第61.22.4節）。書類は残さない。
   *
   * @returns 入れた後の申告書と、入れたもの・確かめてほしいこと・入れなかったもの・元に戻すための控え
   */
  async readPrior(who: Who, year: unknown, file: PriorFile): Promise<Fail | { return: BkIncomeView; read: BkPriorRead }> {
    const g = await this.gate(who);
    if ('error' in g) return g;
    if ('closed' in g) return { error: DENIED };
    const y = year === undefined ? null : this.yearOf(g, year);
    if (!y) return { error: '年を選んでください' };
    const got = await this.deps.prior.readFile(who, file, y.year - 1, false);
    if ('error' in got) return got;
    const { prior } = got;
    const undo = noUndo();
    const { view } = await this.make(who, g, y.year, y.years);
    const cur = await this.answers(who, g.owner.userId, y.year);
    const { patch, before, read } = applyPrior({ ...cur.answers, losses: view.losses.list }, prior, { year: y.year, books: view.books, filed: !!cur.last });
    if (Object.keys(patch).length > 0) {
      await this.deps.store.saveIncome(who.tenantId, who.userId, g.owner.userId, y.year, { answers: mergeIncome(cur.answers, patch), filed: cur.filed });
      await this.deps.record(who, 'income', { year: y.year });
      Object.assign(undo, { year: y.year, answers: before });
    }
    const filer = priorFiler(view.filer, prior);
    if (filer.keys.length > 0) {
      const saved = await this.saveFiler(who, filer.patch);
      if (!('error' in saved)) { undo.filer = filer.keys; read.done.push(`申告書に書く情報（${filer.labels.join('・')}）`); read.check.push('住所や税務署が、前の年から変わっていないかを確かめてください'); }
    }
    const books = await this.deps.prior.apply(who, prior, y.year - 1);
    const all = { ...undo, assets: books.undo.assets, opening: books.undo.opening, history: books.undo.history };
    return {
      return: (await this.make(who, g, y.year, y.years)).view,
      read: { done: [...read.done, ...books.read.done], check: [...prior.check, ...read.check, ...books.read.check], skipped: [...prior.skipped, ...read.skipped, ...books.read.skipped], undo: hasUndo(all) ? all : null },
    };
  }

  /** 前の年の申告書から入れたものを、まとめて元に戻す。帳簿の分は、読み込んだ後に直していないものだけ。 */
  async undoPrior(who: Who, year: unknown, input: unknown): Promise<Fail | { return: BkIncomeView; kept: string[] }> {
    const g = await this.gate(who);
    if ('error' in g) return g;
    if ('closed' in g) return { error: DENIED };
    const y = year === undefined ? null : this.yearOf(g, year);
    if (!y) return { error: '年を選んでください' };
    const p = obj(input);
    const books = await this.deps.prior.undo(who, p);
    if ('error' in books) return books;
    const answers = obj(p['answers']);
    if (Object.keys(answers).length > 0) {
      const cur = await this.answers(who, g.owner.userId, y.year);
      await this.deps.store.saveIncome(who.tenantId, who.userId, g.owner.userId, y.year, { answers: mergeIncome(cur.answers, answers), filed: cur.filed });
      await this.deps.record(who, 'income', { year: y.year });
    }
    const keys = (Array.isArray(p['filer']) ? p['filer'] : []).filter((k): k is string => ['name', 'nameKana', 'postalCode', 'address', 'phone', 'taxOffice'].includes(String(k)));
    if (keys.length > 0) await this.saveFiler(who, Object.fromEntries(keys.map((k) => [k, ''])));
    return { return: (await this.make(who, g, y.year, y.years)).view, kept: books.kept };
  }

  /**
   * 秘書から見るときの申告書。年を言われなければ、1 月から 4 月は前の年（出した日が入っていなければ）、ほかは今年にする。
   *
   * @remarks 画面の既定（前の年）と違うのは、年の途中に「医療費は 12 万円だった」と言えば、ふつうは今年のことだから
   */
  async current(who: Who, year?: unknown): Promise<Fail | { return: BkIncomeView }> {
    const g = await this.gate(who);
    if ('error' in g) return g;
    if ('closed' in g) return { error: g.closed.state === 'unset' ? `申告をする事業主が、まだ決まっていません。${g.closed.canSet ? '画面の「確定申告」で決めてください' : '会社の管理者が、画面の「確定申告」で決めます'}` : DENIED };
    let want = year;
    if (want === undefined || want === null || want === '') {
      const [y, month] = returnToday(this.deps).split('-').map(Number) as [number, number];
      const last = this.yearOf(g, y - 1);
      const open = month <= 4 && last && incomeTaxRules(y - 1) && !(await this.answers(who, g.owner.userId, y - 1)).filed;
      want = open ? y - 1 : y;
    }
    const y = this.yearOf(g, want);
    if (y) return { return: (await this.make(who, g, y.year, y.years)).view };
    const [asked, first] = [Number(want), Number(g.c.start.slice(0, 4))];
    return { error: asked >= first && returnToday(this.deps) > incomeKeptUntil(asked, null) ? `${era(asked)}の確定申告の答えは、残す期間（申告の期限から ${INCOME_KEEP.years} 年）が過ぎたので消しました` : `その年の帳簿がありません（${first} 年から）` };
  }

  /**
   * 秘書に言われた答えを 1 つ入れる・直す・外す（第61.14節、ADR-0207）。
   *
   * @returns `ask` なら何も変えていない。聞いて、答えをもらってから呼び直す
   */
  async tell(who: Who, year: unknown, args: Record<string, unknown>): Promise<Fail | { ask: string } | { same: string } | { return: BkIncomeView; done: string; before: string; assumed: string[] }> {
    const now = await this.current(who, year);
    if ('error' in now) return now;
    const { filed, ...cur } = now.return.answers;
    const y = now.return.year;
    if (filed) return { error: `${era(y)}は、${filed.on} に出したことになっています。直すなら、画面の「確定申告」で出した日を取り消してください` };
    const r = changeIncome(cur, args, { year: y, books: now.return.books, lossFiled: now.return.losses.filed });
    if (!('answers' in r)) return r;
    const saved = await this.answer(who, y, r.answers);
    return 'error' in saved ? saved : { ...saved, done: r.done, before: r.before, assumed: r.assumed };
  }

  /** 出した日を残す（`null` で取り消す）。出したときの欄の値を控え、後で数字が変わったら知らせる。 */
  async file(who: Who, year: unknown, on: unknown): Promise<Fail | { return: BkIncomeView }> {
    const m = await this.open(who, year ?? 'none');
    if ('error' in m) return m;
    const { view } = m;
    if (on !== null && (!isDay(on) || on > returnToday(this.deps) || on <= `${view.year}-12-31`)) return { error: '出した日を、正しく入れてください' };
    if (on !== null && (view.stop || view.todo.length > 0)) return { error: view.stop || view.todo.join('。') };
    const cur = await this.answers(who, m.owner.userId, view.year);
    await this.deps.store.saveIncome(who.tenantId, who.userId, m.owner.userId, view.year, { answers: cur.answers, filed: on === null ? null : { on: String(on), boxes: m.result.boxes } });
    await this.deps.record(who, 'income', { year: view.year });
    return this.answeredView(who, view.year);
  }

  private async answeredView(who: Who, year: number): Promise<Fail | { return: BkIncomeView }> {
    const m = await this.open(who, year);
    return 'error' in m ? m : { return: m.view };
  }

  /**
   * e-Tax に読み込むデータ・控えの PDF・欄の値の CSV のどれかを作る。M2Office はどこにも送らない。
   *
   * @param format `xtx`（答えがそろってから）・`pdf`・`csv`
   */
  async download(who: Who, year: unknown, format: unknown): Promise<Fail | { name: string; mime: string; bytes: Uint8Array; notes: string[] }> {
    if (format !== 'xtx' && format !== 'pdf' && format !== 'csv') return { error: 'ファイルの形を選んでください' };
    const m = await this.open(who, year ?? 'none');
    if ('error' in m) return m;
    const { view } = m;
    if (view.stop) return { error: view.stop };
    if (format === 'xtx' && view.todo.length > 0) return { error: view.todo.join('。') };
    await this.deps.record(who, 'export', { format: `income-${format}`, year: view.year });
    const title = `${era(view.year)} 所得税及び復興特別所得税の確定申告書`;
    const base = `${title.replace(/\s+/g, '')}${view.todo.length > 0 ? '_下書き' : ''}`;
    if (format === 'xtx') {
      const officeName = TAX_OFFICES.find((x) => x.code === view.filer.taxOffice)!.name;
      const { address: place } = await this.deps.company(who.tenantId);
      const xtx = buildIncomeXtx({ year: view.year, today: returnToday(this.deps), filer: view.filer, officeName, place, answers: view.answers, books: view.books, result: m.result, statement: m.statement, parties: m.parties });
      const a = view.answers;
      const proofs = a.social.length + a.small.length + a.life.length + a.earthquake.length + a.gifts.length + a.medical.bills.length > 0 || a.medical.notice.paid > 0;
      return {
        name: `${base}.xtx`, mime: 'application/xml', bytes: new TextEncoder().encode(xtx), notes: [
          ...(a.gifts.some((g) => g.credit && m.result.ways[g.credit] === 'credit' && m.result.credits[g.credit]) ? ['税額から引く寄附の証明書（政党は「寄附金（税額）控除のための書類」）は、税務署に送るか、e-Tax に画像を付けて出してください'] : []),
          ...(m.result.housing ? ['住宅ローンの残高の証明書は、中身をデータに入れたので、送らずに 5 年間しまっておいてください'] : []),
          ...(proofs ? ['保険料と寄附金の証明書・医療費の領収書は、送らずに 5 年間しまっておいてください'] : []),
          ...([...m.statement.pages, ...(m.statement.property?.pages ?? [])].some((p) => p.tables.some((t) => t.id === 'wages' && t.rows.length > 0)) ? ['決算書の「給料賃金の内訳」は、従業員の名前を入れず、合計だけを書いています'] : []),
        ],
      };
    }
    if (format === 'pdf') return { name: `${base}_控え.pdf`, mime: 'application/pdf', bytes: await incomePdf(title, view, this.deps.now()), notes: [] };
    return { name: `${base}.csv`, mime: 'text/csv; charset=utf-8', bytes: new TextEncoder().encode(incomeCsv(title, view.sheets)), notes: [] };
  }

  /** 申告書に書く情報（消費税の申告と同じもの）を変える。事業主は、経理の担当でなくても変えられる。 */
  async saveFiler(who: Who, patch: unknown): Promise<Fail | { filer: BkFiler }> {
    const g = await this.gate(who);
    if ('error' in g) return g;
    if ('closed' in g) return { error: DENIED };
    const filer = mergeFiler(await savedFiler(this.deps, who.tenantId), obj(patch));
    await this.deps.store.saveFiler(who.tenantId, filer, who.userId);
    await this.deps.record(who, 'filer', { fields: Object.keys(obj(patch)).slice(0, 20) });
    return { filer };
  }

  /**
   * 事業主を決める。まだ決まっていないとき（事業主の利用を止めた後を含む）は会社の管理者が、決まった後は事業主本人だけが変えられる。
   *
   * @remarks 事業主を替えると、許した人の一覧は空に戻る。前の事業主の答えは、新しい事業主には見えない
   */
  async setOwner(who: Who, userId: unknown): Promise<Fail | { ok: true }> {
    const g = await this.gate(who);
    if ('error' in g) return g;
    if ('closed' in g ? !g.closed.canSet : g.owner.userId !== who.userId) return { error: 'closed' in g && g.closed.state === 'unset' ? '事業主を決めるのは、会社の管理者だけができます' : OWNER_ONLY };
    const people = await this.deps.people(who.tenantId);
    if (typeof userId !== 'string' || !people.some((p) => p.id === userId)) return { error: '事業主を選んでください' };
    const before = (await this.deps.store.getOwner(who.tenantId))?.userId ?? null;
    if (!(await this.deps.store.setOwner(who.tenantId, { userId, allowed: [] }, before, who.userId))) return { error: '事業主が、ほかの人の操作で変わりました。画面を開き直してください' };
    await this.deps.record(who, 'income-owner', { id: userId });
    return { ok: true };
  }

  /** 区画を見せる人を決める（事業主本人だけ）。許された人は、答えを入れることもできる。 */
  async allow(who: Who, userIds: unknown): Promise<Fail | { ok: true }> {
    const g = await this.gate(who);
    if ('error' in g) return g;
    if ('closed' in g || g.owner.userId !== who.userId) return { error: OWNER_ONLY };
    const ids = [...new Set((Array.isArray(userIds) ? userIds : []).map(String))].filter((id) => id !== who.userId && g.people.some((p) => p.id === id)).slice(0, BK_INCOME_LIMITS.allowed);
    if (!(await this.deps.store.setOwner(who.tenantId, { userId: who.userId, allowed: ids }, who.userId, who.userId))) return { error: '事業主が、ほかの人の操作で変わりました。画面を開き直してください' };
    await this.deps.record(who, 'income-owner', { id: who.userId, allowed: ids.length });
    return { ok: true };
  }
}
