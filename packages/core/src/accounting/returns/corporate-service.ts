/**
 * @file 法人税の申告の処理（仕様書 第58.19.3節、ADR-0183）。法人税・地方法人税・防衛特別法人税の申告書を帳簿から作り、会社が自分で出すためのファイルを渡す。
 *
 * 決まりは消費税の申告（`service.ts`）と同じ。見られる・行えるのは経理の担当だけ。**M2Office は申告も納付もせず、署名の鍵も預からない。**
 * 決算の「法人税など」と申告書の所得が 1 円でも食い違えば、申告書を作らない。
 */

import {
  BK_CORP_LIMITS, BK_CORP_SPECIALS, BK_DONATION_KINDS, BK_INDUSTRIES, BK_NO_LEVIES, BK_SHAREHOLDER_RELATIONS, bkMonthEnd, bkShiftMonth,
  type BkCorpAnswers, type BkCorpSpecial, type BkCorpView, type BkDonation, type BkLevies, type BkWageYear,
} from '@m2office/shared';
import type { ClosingBooks, ClosingBuilt } from '../closing-service.js';
import { TAX_OFFICES } from '../law/tax-offices.js';
import { returnDue } from './books.js';
import { carrybackTodo } from './carryback.js';
import { buildCarrybackXtx } from './carryback-xtx.js';
import { corporateFromBooks, type CorpBooks } from './corporate-books.js';
import { corporateDetails, mergeDetail, type DetailSource } from './corporate-details.js';
import { corporateOverview, mergeOverview, type OverviewResult } from './corporate-overview.js';
import { buildCorporateXtx } from './corporate-xtx.js';
import { corporateReturn, type CorpResult } from './corporate.js';
import { wageCredit } from '../wage-credit.js';
import { badLetters } from './etax.js';
import { corporatePdf } from './pdf.js';
import { filerGaps, isDay, lastEndedYear, obj, returnToday, savedFiler, str, type Fail, type ReturnDeps, type Who } from './common.js';
import { statementsCsv } from './statements-csv.js';

/** 申告に要るが、M2Office が作らない書類。 */
const ATTACH = 'e-Tax のソフトに読み込んだ後、決算書の CSV を足してください。勘定科目内訳明細書と法人事業概況説明書は、このファイルに入っています';
const LIMIT = 1_000_000_000_000;
/** 円の額。読めなければ 0。`minus` のときだけマイナスも受け取る。 */
const money = (v: unknown, minus = false): number => { const n = Number(v); return Number.isSafeInteger(n) && Math.abs(n) <= LIMIT && (minus || n >= 0) ? n : 0; };
const list = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, max).map(obj) : []);
const dayOr = (v: unknown): string => (isDay(v) ? v : '');
const pick = <K extends string>(keys: readonly K[], v: unknown): Record<K, number> => { const o = obj(v); return Object.fromEntries(keys.map((k) => [k, money(o[k])])) as Record<K, number>; };
const LEVY = Object.keys(BK_NO_LEVIES) as (keyof BkLevies)[];

/** 会社の答えを、読める形だけ受け取って重ねる。`detail` は内訳明細書の 1 つの表、`overview` は概況説明書。 */
export function mergeCorp(cur: BkCorpAnswers, p: Record<string, unknown>): BkCorpAnswers {
  const next = structuredClone(cur);
  const has = (k: keyof BkCorpAnswers) => Object.hasOwn(p, k);
  if (has('blue')) next.blue = typeof p['blue'] === 'boolean' ? p['blue'] : null;
  for (const k of ['checked', 'extended', 'tokyo'] as const) if (has(k)) next[k] = p[k] === true;
  if (has('business')) next.business = str(p['business'], 20);
  if (has('representativeAddress')) next.representativeAddress = str(p['representativeAddress'], 60);
  if (has('industry')) next.industry = Object.hasOwn(BK_INDUSTRIES, String(p['industry'])) ? String(p['industry']) : '';
  for (const k of ['decidedOn', 'foundedOn'] as const) if (has(k)) next[k] = dayOr(p[k]) || null;
  if (has('totalShares')) next.totalShares = money(p['totalShares']) || null;
  if (has('prefecture')) next.prefecture = p['prefecture'] === null || p['prefecture'] === '' ? null : money(p['prefecture']);
  if (has('dividend')) next.dividend = money(p['dividend']);
  if (Object.hasOwn(p, 'detail')) next.details = mergeDetail(next.details, p['detail']);
  if (has('overview')) next.overview = mergeOverview(next.overview, p['overview']);
  if (has('specials')) next.specials = (Array.isArray(p['specials']) ? p['specials'] : []).filter((x): x is BkCorpSpecial => Object.hasOwn(BK_CORP_SPECIALS, String(x)));
  if (next.specials.length > 0) next.checked = false;
  if (has('shareholders')) {
    next.shareholders = list(p['shareholders'], BK_CORP_LIMITS.shareholders).map((x) => ({
      name: str(x['name'], 30), address: str(x['address'], 60), group: Math.min(99, Math.max(1, money(x['group']))), relation: Object.hasOwn(BK_SHAREHOLDER_RELATIONS, String(x['relation'])) ? String(x['relation']) : '90', shares: money(x['shares']), company: x['company'] === true,
    }));
  }
  if (has('donations')) next.donations = list(p['donations'], BK_CORP_LIMITS.donations).map((x): BkDonation => ({ on: dayOr(x['on']), to: str(x['to'], 30), address: str(x['address'], 60), purpose: str(x['purpose'], 30), kind: Object.hasOwn(BK_DONATION_KINDS, String(x['kind'])) ? x['kind'] as BkDonation['kind'] : 'other', amount: money(x['amount']) }));
  if (has('withheld')) next.withheld = pick(['income', 'tax'], p['withheld']);
  if (has('late')) next.late = pick(['additional', 'overdue', 'localOverdue', 'stamp'], p['late']);
  if (has('losses')) {
    next.losses = list(p['losses'], BK_CORP_LIMITS.losses)
      .map((x) => ({ from: dayOr(x['from']), to: dayOr(x['to']), amount: money(x['amount']), ...Object.fromEntries((['local', 'back'] as const).filter((k) => typeof x[k] === 'number').map((k) => [k, money(x[k])])) })).filter((x) => x.from && x.to > x.from);
  }
  if (has('carryback')) {
    const c = { ...cur.carryback, ...obj(p['carryback']) };
    const y = obj(c.before);
    const n = pick(['income', 'tax', 'withheld', 'local', 'defense'], y);
    next.carryback = { use: c.use === true, checked: c.checked === true, amount: c.amount === null ? null : money(c.amount) || null, before: c.before && dayOr(y['from']) ? { from: dayOr(y['from']), to: dayOr(y['to']), ...n } : null };
  }
  if (has('opening')) {
    const o = obj(p['opening']);
    next.opening = p['opening'] === null ? null : {
      unpaid: pick(LEVY, o['unpaid']), refund: pick(LEVY, o['refund']), incomeTaxRefund: money(o['incomeTaxRefund']),
      items: list(o['items'], BK_CORP_LIMITS.items).map((x) => ({ label: str(x['label'], 20), amount: money(x['amount'], true) })).filter((x) => x.label && x.amount !== 0),
    };
  }
  if (has('interim')) next.interim = p['interim'] === null ? null : pick(['national', 'local', 'defense', 'prefecture', 'city', 'business'], p['interim']);
  if (has('equipment')) { const e = obj(p['equipment']); next.equipment = { invest: money(e['invest'] ?? cur.equipment.invest), strengthen: money(e['strengthen'] ?? cur.equipment.strengthen) }; }
  if (has('wages')) {
    const w = { ...cur.wages, ...obj(p['wages']) };
    const n = Number(w.beforeMonths);
    next.wages = {
      use: w.use === true, now: wageYear(w.now), before: wageYear(w.before), beforeMonths: w.beforeMonths !== null && Number.isInteger(n) && n >= 1 && n <= 12 ? n : null, certified: w.certified === true, checked: w.checked === true,
      carried: list(w.carried, BK_CORP_LIMITS.wageYears).map((x) => ({ from: dayOr(x['from']), to: dayOr(x['to']), amount: money(x['amount']) })).filter((x) => x.from && x.to > x.from),
    };
  }
  if (has('fund')) { const f = { ...cur.fund, ...obj(p['fund']) }; next.fund = { paid: money(f.paid), checked: f.checked === true }; }
  if (has('adjustments')) next.adjustments = list(p['adjustments'], BK_CORP_LIMITS.adjustments).map((x) => ({ label: str(x['label'], 20), amount: money(x['amount']), sign: x['sign'] === 'sub' ? 'sub' as const : 'add' as const, keep: x['keep'] === true }));
  return next;
}

/** 賃上げの控除の、1 年度分の答え。 */
const wageYear = (v: unknown): BkWageYear => { const o = obj(v); return { total: o['total'] === null || o['total'] === undefined || o['total'] === '' ? null : money(o['total']), ...pick(['relatives', 'filled', 'kept'], v) }; };

/** 計算した中身。`bookTodo` は、決算書のファイルに要るものだけ。 */
interface Made { view: BkCorpView; overview: OverviewResult; /** 従業員の給料と賞与・売上原価の賃金（会社の合計） */ people: { salaries: number; wages: number }; result: CorpResult | null; books: CorpBooks; built: ClosingBuilt; bookTodo: string[] }

/**
 * 法人税の申告の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。権限は、どの口も初めに `open` で確かめる
 */
export class CorporateReturns {
  constructor(private readonly deps: ReturnDeps) {}

  private async make(c0: ClosingBooks, yearTo: unknown): Promise<Made> {
    const b = await this.deps.closing.build(c0, yearTo);
    const { view: closing, books: c, answered } = b;
    const { from, to } = closing;
    const { answers } = answered;
    const filer = await savedFiler(this.deps, c.tenantId);
    const books = corporateFromBooks(b, answers);
    const result = books.input ? corporateReturn(books.input) : null;
    const due = returnDue(to, answers.extended);
    const [entries, known, staff] = await Promise.all([this.deps.store.listEntries(c.tenantId, { to: bkMonthEnd(to), asc: true }), this.deps.parties(c.tenantId), this.deps.headcounts(c.tenantId)]);
    const source: DetailSource = { b, entries, answers, filer, cash: this.deps.cashAccounts(c), known, staff };
    const details = corporateDetails(source);
    const overview = corporateOverview({ ...source, months: b.months, payrollLinked: c.settings.payroll.linked, dividendPaid: books.input?.dividend ?? 0 }, details.sheets);
    const gaps = filerGaps(filer, !!result && ((result.carryback?.refund ?? 0) > 0 || result.total.corporate < 0 || result.total.local < 0 || result.total.defense < 0));
    const odd = badLetters(JSON.stringify([answers.business, answers.representativeAddress, answers.shareholders, answers.donations, answers.adjustments, answers.opening?.items ?? [], closing.assets.map((x) => x.name), details.sheets.map((x) => x.rows.map((r) => r.cells)), overview.values]));
    const left = closing.steps.filter((x) => x.kind !== 'corporate' && (x.state === 'todo' || x.state === 'stale'));
    const bookTodo = [
      ...(to >= returnToday(this.deps).slice(0, 7) ? ['この年度は、まだ終わっていません'] : to >= c.open && !closing.locked ? ['年度の終わりの月まで、締めてください'] : []),
      ...(left.length > 0 ? [`決算の残りの項目（${left.length} つ）を終えてください`] : []),
    ];
    const todo = !result ? [] : [...bookTodo, ...books.todo, ...carrybackTodo(answers, result.loss, { from: books.input!.from, to: books.input!.to, founded: closing.partial && closing.answers.founded }), ...details.todo, ...(answers.overview.checked ? [] : ['法人事業概況説明書の中身を確かめてください']), ...(gaps.length > 0 ? [`会社の情報に足りないところがあります（${gaps.join('、')}）`] : []), ...(odd.length > 0 ? [`申告のデータに書けない字（${odd.join('')}）を、別の字に替えてください`] : [])];
    // 検算が合わないのは、たいてい答えがまだそろっていないため。そろってからも合わなければ、申告書を作らない
    const open = todo.length > 0;
    if (open && result?.problem) todo.push(result.problem);
    const stop = books.stop || (result && !open ? result.problem || differs(b, result) : '');
    const notes = [...books.notes, ...details.notes];
    const blank = details.sheets.reduce((n, x) => n + x.gaps, 0);
    if (blank > 0) notes.push(`勘定科目内訳明細書に、空いている欄が ${blank} か所あります。空いたままでも申告のファイルは作れますが、分かるところは入れてください`);
    if (overview.total.people > 0 && overview.view.months.some((m) => m.tax === null || m.staff === null) && Object.keys(answers.overview.months).length === 0) notes.push('概況説明書の「月ごとの源泉徴収税額と人数」が空いています。給与を払っていれば、入れてください');
    if (answers.extended) notes.push('申告の期限を延ばしていても、納める期限は年度の終わりから 2 か月です。過ぎた日の分の利子税がかかるので、先に見込みの額を納める会社が多くあります');
    if (answers.filed === null && answers.donations.length > 0 && answers.donations.every((x) => x.kind === 'other')) notes.push('寄附は、国・自治体・公益法人などへの分を選ぶと、損金にできる額が増えます');
    const back = result?.carryback;
    if (back && back.refund > 0) {
      if (answers.filed === null && returnToday(this.deps) > due) notes.push('赤字を前の年度に戻せるのは、期限までに申告したときだけです。やむを得ない事情で遅れたなら、その事情を書いた書類を付けて、税務署の判断を受けます');
      notes.push(`申告書と一緒に「還付請求書」も出してください。法人税 ${back.refund.toLocaleString('ja-JP')} 円が戻る見込みです${back.local + back.defense > 0 ? `（地方法人税${back.defense > 0 ? 'と防衛特別法人税' : ''} ${(back.local + back.defense).toLocaleString('ja-JP')} 円も一緒に戻ります）` : ''}。税務署の確かめが入るので、すぐには戻りません。受け取ったら「法人税、住民税及び事業税」のマイナスとして記帳します`);
    }
    const now = result && boxesOf(result);
    const view: BkCorpView = {
      from, to, years: closing.years, founded: closing.partial && closing.answers.founded, stop, todo: stop ? [] : todo, notes: stop ? [] : notes, due, sheets: stop ? [] : result!.sheets, details: stop ? [] : details.sheets, overview: overview.view, total: stop ? null : result!.total, levies: stop ? null : closing.tax.levies,
      books: { interim: closing.answers.interimCorporate?.amount ?? 0, fines: closing.answers.fines, capital: books.capital, reserve: b.corporate.reserve.open, interest: books.interest, carriedLoss: closing.answers.carriedLoss, donations: books.donations, wages: b.wages },
      carried: answered.carried, customLocal: books.customLocal, changed: !!answers.filed && !!now && Object.entries(answers.filed.boxes).some(([k, v]) => (now[k] ?? 0) !== v), answers, wages: stop || !books.input?.wages ? null : wageCredit(books.input.wages, result!.boxes['1:2'] ?? 0), equipment: stop ? null : result!.equipment, loss: stop ? 0 : result!.loss, carryback: stop ? null : result!.carryback, filer, filerGaps: gaps, offices: TAX_OFFICES,
    };
    return { view, overview, people: details.people, result: stop ? null : result, books, built: b, bookTodo: closing.steps.some((x) => x.kind === 'corporate' && x.entryIds.length === 0 && !closing.tax.stop) ? [...bookTodo, '決算の「法人税など」を入れてください'] : bookTodo };
  }

  /** 開いて、年度を確かめる。 */
  private async open(who: Who, yearTo: unknown): Promise<Fail | { c: ClosingBooks; m: Made }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const m = await this.make(c, yearTo);
    return yearTo === m.view.to ? { c, m } : { error: '年度を選んでください' };
  }

  /** 法人税の申告の画面に出すもの（経理の担当だけ）。 */
  async view(who: Who, yearTo?: string): Promise<Fail | { return: BkCorpView }> {
    const c = await this.deps.open(who);
    return 'error' in c ? c : { return: (await this.make(c, yearTo)).view };
  }

  /** 会社の答えを残す。操作の記録には、株主の名前や住所を残さない（変えた項目の名前だけ）。 */
  async answer(who: Who, yearTo: unknown, patch: unknown): Promise<Fail | { return: BkCorpView }> {
    const o = await this.open(who, yearTo);
    if ('error' in o) return o;
    const { to, answers } = o.m.view;
    const p = obj(patch);
    const next: Partial<BkCorpAnswers> = mergeCorp(answers, p);
    // まだ答えていない賃上げの控除・共済・赤字の繰戻しは残さない（前の年度からの引き継ぎと、「年度の見込み」で選んだものが、後から入るように）
    const cur = await this.deps.store.getReturn(who.tenantId, to, 'corporate');
    for (const k of ['wages', 'fund', 'carryback', 'equipment'] as const) if (!cur?.[k] && !Object.hasOwn(p, k) && !(k === 'carryback' && answers.carryback.use)) delete next[k];
    await this.deps.store.saveReturn(who.tenantId, to, 'corporate', next, who.userId);
    await this.deps.record(who, 'return', { year: to, tax: 'corporate', fields: Object.keys(obj(patch)).slice(0, 20) });
    return { return: (await this.make(o.c, yearTo)).view };
  }

  /** 出した日を残す（`null` で取り消す）。欄の値と、次の年度に続く額（未納の税金・欠損金・税務だけの差）も控える。 */
  async file(who: Who, yearTo: unknown, on: unknown): Promise<Fail | { return: BkCorpView }> {
    const o = await this.open(who, yearTo);
    if ('error' in o) return o;
    const { view, result } = o.m;
    if (on !== null && (!isDay(on) || on > returnToday(this.deps) || on <= bkMonthEnd(view.to))) return { error: '出した日を、正しく入れてください' };
    if (on !== null && !result) return { error: view.stop || 'この年度の申告書は、まだ作れません' };
    if (on !== null && view.todo.length > 0) return { error: view.todo.join('。') };
    const filed = on === null ? null : { on: String(on), boxes: boxesOf(result!), carry: result!.carry, losses: result!.losses, wages: result!.wage?.next ?? [], equipment: { invest: result!.equipment?.invest.next ?? 0, strengthen: result!.equipment?.strengthen.next ?? 0 } };
    await this.deps.store.saveReturn(who.tenantId, view.to, 'corporate', { ...view.answers, filed }, who.userId);
    await this.deps.record(who, 'return', { year: view.to, tax: 'corporate', filed: on });
    return { return: (await this.make(o.c, yearTo)).view };
  }

  /** 申告のファイルを作る。M2Office はどこにも送らない。 */
  async download(who: Who, yearTo: unknown, format: unknown): Promise<Fail | { name: string; mime: string; bytes: Uint8Array; notes: string[] }> {
    const o = await this.open(who, yearTo);
    if ('error' in o) return o;
    const { view, result, books, built, bookTodo, overview } = o.m;
    if (format !== 'xtx' && format !== 'csv' && format !== 'refund' && format !== 'pdf') return { error: 'ファイルの形を選んでください' };
    if (format === 'csv' && bookTodo.length > 0) return { error: bookTodo.join('。') };
    if (format !== 'csv' && !result) return { error: view.stop };
    if (format === 'refund' && !(view.carryback && view.carryback.refund > 0)) return { error: 'この年度は、還付請求書を出しません' };
    if ((format === 'xtx' || format === 'refund') && view.todo.length > 0) return { error: view.todo.join('。') };
    const base = `${view.from}から${view.to}`;
    await this.deps.record(who, 'export', { format: `corporate-${format}`, from: view.from, to: view.to });
    if (format === 'csv') return { name: `決算書_${base}.csv`, mime: 'text/csv', ...statementsCsv(built, view.filer.name, books.input?.from ?? `${view.from}-01`, this.deps.cashAccounts(built.books), view.answers.totalShares) };
    if (format === 'pdf') return { name: `法人税の申告_${base}_控え.pdf`, mime: 'application/pdf', bytes: await corporatePdf(view, overview, this.deps.now()), notes: [] };
    const [officeName, today] = [TAX_OFFICES.find((x) => x.code === view.filer.taxOffice)!.name, returnToday(this.deps)];
    if (format === 'refund') {
      const filedOn = view.answers.filed?.on ?? today;
      const xml = buildCarrybackXtx({ filer: view.filer, officeName, today, answers: view.answers, input: books.input!, back: view.carryback!, due: view.due, filedOn });
      return { name: `還付請求書_${base}.xtx`, mime: 'application/xml', bytes: new TextEncoder().encode(xml), notes: ['法人税の申告書と同じ日に、e-Tax のソフトで送ってください', `確定申告書を出した日は ${filedOn} と書きました。別の日に出すなら、e-Tax のソフトで直してください`] };
    }
    const xtx = buildCorporateXtx({ filer: view.filer, officeName, today, answers: view.answers, input: books.input!, result: result!, details: view.details, overview, people: o.m.people, tax: { taxable: built.books.settings.taxpayer === 'taxable', excluded: built.books.settings.taxMethod === 'excluded' } });
    return { name: `法人税の申告_${base}.xtx`, mime: 'application/xml', bytes: new TextEncoder().encode(xtx), notes: [ATTACH, ...view.notes] };
  }

  /** その年度の申告の期限と、出した日（第58.23節）。 */
  async dueOf(tenantId: string, to: string): Promise<{ due: string; filed: string | null }> {
    const a = await this.deps.store.getReturn(tenantId, to, 'corporate') ?? { extended: (await this.deps.store.getReturn(tenantId, bkShiftMonth(to, -12), 'corporate'))?.extended === true };
    return { due: returnDue(to, a.extended === true), filed: a.filed?.on ?? null };
  }

  /** その年度の法人税額（別表一の差引所得に対する法人税額。地方法人税などを入れない）。出した申告書の額を先に使い、無ければ帳簿から計算する。分からなければ `null`。 */
  async prior(c: ClosingBooks, to: string): Promise<{ value: number | null; filed: boolean }> {
    const m = await this.make(c, to);
    const filed = m.view.answers.filed?.boxes;
    if (filed) return { value: filed['1:13'] ?? 0, filed: true };
    if (m.result) return { value: m.result.boxes['1:13'] ?? null, filed: false };
    const { tax, partial, answers } = m.built.view;
    return { value: tax.stop || (partial && !answers.founded) ? null : tax.lines.filter((l) => l.label.startsWith('法人税（')).reduce((n, l) => n + l.amount, 0), filed: false };
  }

  /** 期限が近い年度を探す（ワーカーから）。決まりは消費税と同じ。赤字でも申告は要るので、どの会社も対象にする。 */
  async reminder(c: ClosingBooks): Promise<{ to: string; due: string } | null> {
    const today = returnToday(this.deps);
    for (let to = lastEndedYear(this.deps, c.fiscalStartMonth); to >= c.start && to >= bkShiftMonth(today.slice(0, 7), -5); to = bkShiftMonth(to, -12)) {
      const a = await this.deps.store.getReturn(c.tenantId, to, 'corporate') ?? { extended: (await this.deps.store.getReturn(c.tenantId, bkShiftMonth(to, -12), 'corporate'))?.extended === true };
      const due = returnDue(to, a.extended === true);
      const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
      if (a.filed || days < 0 || days > 31) continue;
      if (await this.deps.store.claimReturn(c.tenantId, to, 'corporate', days > 14 ? 1 : 2)) return { to, due };
    }
    return null;
  }
}

/** 出したときに控える欄（別表一・次葉一と、所得）。 */
const boxesOf = (r: CorpResult): Record<string, number> => Object.fromEntries(Object.entries(r.boxes).filter(([k]) => /^(1(-1)?|6-24):/.test(k) || k === '4:52.a'));

/** 決算の「法人税など」の計算と、申告書の計算が食い違っていれば、そのわけ。 */
function differs(b: ClosingBuilt, r: CorpResult): string {
  const income = Math.floor(Math.max(0, r.boxes['4:52.a'] ?? 0) / 1000) * 1000;
  const national = (r.boxes['1:13'] ?? 0) + (r.boxes['1:38'] ?? 0) + (r.boxes['1-1:57'] ?? 0);
  const { tax } = b.view;
  return tax.income === income && tax.levies.corporate === national ? '' : `決算の計算（所得 ${tax.income.toLocaleString('ja-JP')} 円・国の税 ${tax.levies.corporate.toLocaleString('ja-JP')} 円）と、申告書の計算（所得 ${income.toLocaleString('ja-JP')} 円・国の税 ${national.toLocaleString('ja-JP')} 円）が合いません。この年度の申告書は作れません`;
}
