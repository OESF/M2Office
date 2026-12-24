/**
 * @file 申告の処理（仕様書 第58.19節、ADR-0182）。帳簿から申告書を作り、会社が自分で出すためのファイルを渡す。
 *
 * - 見られる・行えるのは経理の担当だけ。秘書と業務のツールには出さない
 * - 申告書は保存せず、開くたびに帳簿から計算する。残すのは、会社の答え・会社の情報・出した日と出したときの欄の値だけ
 * - **M2Office は申告も納付もしない。** 署名の鍵と暗証番号は預からない。ファイルを e-Tax のソフトに読み込み、署名して送るのは会社の代表者
 */

import {
  BK_CT_SPECIALS, DEFAULT_CT_ANSWERS, DEFAULT_CT_REFUND, bkMonthEnd, bkShiftMonth, bkTaxRuleAt, type AccountingSettings, type BkCtAnswers, type BkCtSpecial, type BkFiler, type BkReturnView,
} from '@m2office/shared';
import type { ClosingBooks, ClosingBuilt } from '../closing-service.js';
import { TAX_OFFICES } from '../law/tax-offices.js';
import { CT_FOOD, consumptionFromBooks, consumptionResult, nextOpenDay, returnDue, splitInterim, taxableSales, type CtBooks } from './books.js';
import { twentyPercent, type CtResult } from './consumption.js';
import { compareRules, foodInterim, sellsFood, type FoodBooks, type FoodInterim } from './food.js';
import { returnPdf } from './pdf.js';
import { filerGaps, isDay, lastEndedYear, mergeFiler, obj, returnToday, savedFiler, soleFilerGaps, type Fail, type ReturnDeps, type Who } from './common.js';
import { mergeRefund, refundForm, refundSheets, type RefundForm } from './refund.js';
import { FOOD_ETAX, buildXtx } from './xtx.js';

/**
 * 新しい様式のファイルをまだ渡せないわけ（Q-680）。e-Tax の受付の開始と、確定した仕様との見比べの、両方を待つ。
 *
 * @param checkedOn 確定した仕様と見比べた日。まだなら空
 * @returns 渡せるなら空
 */
export const waitEtax = (today: string, checkedOn: string = FOOD_ETAX.checkedOn): string => (today < FOOD_ETAX.from ? 'e-Tax に読み込むファイルは、2027 年 5 月 24 日から作れる予定です。国税庁の e-Tax が、この日から新しい様式を受け付けます'
  : checkedOn ? '' : 'e-Tax に読み込むファイルは、国税庁の確定した仕様に合わせた M2Office の更新が入ると作れます');
const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;

/** 会社の答えを、読める形だけ受け取って重ねる。 */
export function mergeCt(cur: BkCtAnswers, p: Record<string, unknown>): BkCtAnswers {
  const next = structuredClone(cur);
  if (Object.hasOwn(p, 'baseSales')) { const n = Number(p['baseSales']); next.baseSales = p['baseSales'] !== null && p['baseSales'] !== '' && Number.isSafeInteger(n) && n >= 0 ? n : null; }
  for (const k of ['noBase', 'checked', 'extended'] as const) if (Object.hasOwn(p, k)) next[k] = p[k] === true;
  if (Object.hasOwn(p, 'foundedOn')) next.foundedOn = isDay(p['foundedOn']) ? p['foundedOn'] : null;
  if (Object.hasOwn(p, 'specials')) next.specials = (Array.isArray(p['specials']) ? p['specials'] : []).filter((x): x is BkCtSpecial => Object.hasOwn(BK_CT_SPECIALS, String(x)));
  if (Object.hasOwn(p, 'refund')) next.refund = mergeRefund(cur.refund, obj(p['refund']));
  if (next.specials.length > 0) next.checked = false;
  return next;
}

/**
 * 消費税の申告の期限。法人は年度の終わりから 2 か月（延ばす届出で 3 か月）、個人事業は翌年 3 月 31 日（No.6601）。
 * 期限が土日・祝日なら次の開いている日。
 */
export function consumptionDue(c: Pick<ClosingBooks, 'form'>, to: string, extended: boolean): string {
  return c.form === 'sole' ? nextOpenDay(`${Number(to.slice(0, 4)) + 1}-03-31`) : returnDue(to, extended);
}


/** 計算した中身（画面に出すものと、ファイルのもと）。 */
interface Made { view: BkReturnView; result: CtResult | null; material: FoodBooks; books: CtBooks; startDay: string; c: ClosingBooks; statement: RefundForm | null }

/**
 * 申告の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。権限は、どの口も初めに `open` で確かめる
 */
export class AccountingReturns {
  constructor(private readonly deps: ReturnDeps) {}

  private async answers(tenantId: string, to: string): Promise<BkCtAnswers> {
    const saved = await this.deps.store.getReturn(tenantId, to, 'consumption');
    if (saved) return { ...structuredClone(DEFAULT_CT_ANSWERS), ...saved };
    // 期限を延ばす届出は、取り下げるまで続く
    const last = await this.deps.store.getReturn(tenantId, bkShiftMonth(to, -12), 'consumption');
    // 還付の明細書の、相手の住所と登録番号は、次の年度でも使う。理由は年度ごとに決める
    return { ...structuredClone(DEFAULT_CT_ANSWERS), extended: last?.extended === true, ...(last?.refund ? { refund: { ...DEFAULT_CT_REFUND, parties: last.refund.parties } } : {}) };
  }

  /** 2 つ前の年度の課税売上高。その年度の初めから帳簿があるときだけ。 */
  private async baseFromBooks(c: ClosingBooks, to: string): Promise<number | null> {
    const last = bkShiftMonth(to, -24);
    const from = bkShiftMonth(last, -11);
    if (c.start > from) return null;
    const entries = (await this.deps.store.listEntries(c.tenantId, { from: `${from}-01`, to: bkMonthEnd(last), asc: true })).filter((e) => e.source !== 'opening');
    const { simpleRate, simpleKinds, interimConsumption } = { simpleRate: null, simpleKinds: {}, interimConsumption: null };
    return taxableSales(consumptionFromBooks({ from, to: last, months: 12, entries, accounts: c.accounts, settings: c.settings, answers: { simpleRate, simpleKinds, interimConsumption }, baseSales: null }));
  }

  private async make(c0: ClosingBooks, yearTo: unknown): Promise<Made> {
    const b: ClosingBuilt = await this.deps.closing.build(c0, yearTo);
    const { view: closing, books: c } = b;
    const { from, to } = closing;
    const s: AccountingSettings = c.settings;
    const [answers, filer, baseFromBooks] = await Promise.all([this.answers(c.tenantId, to), savedFiler(this.deps, c.tenantId), this.baseFromBooks(c, to)]);
    const founded = closing.partial && closing.answers.founded;
    const start = founded ? c.start : from;
    const baseSales = answers.noBase ? 0 : answers.baseSales ?? baseFromBooks;
    const interim = closing.answers.interimConsumption;
    const material: FoodBooks = { from: start, to, months: b.months, entries: b.entries, accounts: c.accounts, settings: s, answers: closing.answers, baseSales };
    const books = consumptionFromBooks(material);
    const exempt = s.taxpayer === 'exempt';
    const stop = exempt ? '' : s.taxpayer === null ? '「設定」で、消費税の課税か免税かを選んでください' : s.taxRule === null ? '「設定」で、消費税の計算（原則か簡易か）を選んでください'
      : closing.partial && !founded ? `${c.start.slice(0, 4)} 年 ${Number(c.start.slice(5))} 月から付け始めたため、年度の初めからの数字がそろっていません。この年度の申告書は、前の帳簿と合わせて作ってください`
        : answers.specials.length > 0 ? `「${BK_CT_SPECIALS[answers.specials[0]!]}」ときの計算には、まだ対応していません。この年度の申告書は、国税庁の「申告書の書き方」に沿って e-Tax のソフトで作ってください`
          : books.form || books.stop;
    const result = exempt || stop ? null : consumptionResult(books);
    const refund = !!result && result.total.sum < 0;
    const due = consumptionDue(c, to, answers.extended);
    // 個人事業には法人番号も代表者も無く、e-Tax のデータもまだ作らない（段 3）。呼び方も個人のものにする
    const sole = c.form === 'sole';
    const gaps = sole ? soleFilerGaps(filer, refund) : filerGaps(filer, refund);
    const term = sole ? '年' : '年度';
    const left = closing.steps.filter((x) => x.kind !== 'corporate' && (x.state === 'todo' || x.state === 'stale'));
    const startDay = founded ? answers.foundedOn ?? '' : `${from}-01`;
    const todo = !result ? [] : [
      ...(to >= returnToday(this.deps).slice(0, 7) ? [`この${term}は、まだ終わっていません`] : to >= c.open && !closing.locked ? [`${term}の終わりの月まで、締めてください`] : []),
      ...(left.length > 0 ? [`決算の残りの項目（${left.length} つ）を終えてください`] : []),
      ...(founded && !(startDay.slice(0, 7) === c.start) ? [sole ? '事業を始めた日を入れてください' : '設立の日を入れてください'] : []),
      ...(baseSales === null ? [sole ? '2 年前の課税売上高を入れてください' : '2 つ前の年度の課税売上高を入れてください'] : []),
      ...(interim && !splitInterim(interim.amount, interim.local) ? ['中間に納めた額のうち、地方消費税の額を入れてください'] : []),
      ...(!answers.checked ? ['当てはまるものが無いかを確かめてください'] : []),
      ...(gaps.length > 0 ? [`${sole ? '申告書に書く情報' : '会社の情報'}に足りないところがあります（${gaps.join('、')}）`] : []),
    ];
    const notes = result ? [...books.notes] : [];
    // 仕入れの税額が多くて戻る申告に付ける明細書。簡易課税の申告には要らない（国税庁 No.6615）
    const statement = result && s.taxRule === 'general' && result.boxes['1-3:8C']! > 0
      ? refundForm({ entries: b.entries, accounts: c.accounts, settings: s, boxes: result.boxes, sole, known: await this.deps.parties(c.tenantId), answers: answers.refund }) : null;
    if (statement) notes.push(...statement.notes);
    if (result && baseSales !== null && baseSales <= 10_000_000 && start <= '2026-09') {
      const special = twentyPercent(result, s.taxRule === 'simple' ? '4-3' : '1-3');
      if (special < result.year) notes.push(`免税だった会社が登録番号を取って課税になったときは、2 割の特例を選べることがあります。使うと、年の額は ${yen(special)}（いまの計算は ${yen(result.year)}）です。特例の申告書は、M2Office ではまだ作れません`);
    }
    const filed = answers.filed;
    const changed = !!filed && !!result && Object.entries(result.boxes).some(([k, v]) => /^h/.test(k) && k !== 'h:base' && filed.boxes[k] !== v);
    const view: BkReturnView = {
      from, to, years: closing.years, founded, exempt, rule: s.taxRule, stop, todo, noFile: result && to >= CT_FOOD.formTo ? waitEtax(returnToday(this.deps)) : '', notes, due, sheets: [...(result?.sheets ?? []), ...(statement ? refundSheets(statement) : [])], refund: statement && { reasons: statement.reasons, exports: statement.exports.length > 0, parties: statement.parties }, sources: exempt ? [] : books.sources, total: result?.total ?? null, baseFromBooks, interim: books.input.interim, kinds: books.kinds,
      changed, answers, filer, filerGaps: gaps, offices: TAX_OFFICES,
    };
    return { view, result, material, books, startDay, c, statement };
  }

  /** 申告の画面に出すもの（経理の担当だけ）。 */
  async view(who: Who, yearTo?: string): Promise<Fail | { return: BkReturnView }> {
    const c = await this.deps.open(who);
    return 'error' in c ? c : { return: (await this.make(c, yearTo)).view };
  }

  /** 会社の答えを残す。年度を閉じた後でも変えられる（帳簿は変わらない）。 */
  async answer(who: Who, yearTo: unknown, patch: unknown): Promise<Fail | { return: BkReturnView }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const m = await this.make(c, yearTo);
    if (yearTo !== m.view.to) return { error: '年度を選んでください' };
    await this.deps.store.saveReturn(who.tenantId, m.view.to, 'consumption', mergeCt(m.view.answers, obj(patch)), who.userId);
    // 相手の住所は記録に残さない
    const { refund, ...rest } = obj(patch);
    await this.deps.record(who, 'return', { year: m.view.to, ...rest, ...(refund === undefined ? {} : { refund: Object.keys(obj(refund)) }) });
    return { return: (await this.make(c, yearTo)).view };
  }

  /** 出した日を残す（`null` で取り消す）。出したときの欄の値を控え、後で数字が変わったら知らせる。 */
  async file(who: Who, yearTo: unknown, on: unknown): Promise<Fail | { return: BkReturnView }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const m = await this.make(c, yearTo);
    if (yearTo !== m.view.to) return { error: '年度を選んでください' };
    if (on !== null && (!isDay(on) || on > returnToday(this.deps) || on <= bkMonthEnd(m.view.to))) return { error: '出した日を、正しく入れてください' };
    if (on !== null && !m.result) return { error: m.view.stop || 'この年度の申告書は、まだ作れません' };
    const boxes = Object.fromEntries(Object.entries(m.result?.boxes ?? {}).filter(([k]) => /^h/.test(k) && k !== 'h:base'));
    await this.deps.store.saveReturn(who.tenantId, m.view.to, 'consumption', { ...m.view.answers, filed: on === null ? null : { on: String(on), boxes } }, who.userId);
    await this.deps.record(who, 'return', { year: m.view.to, filed: on });
    return { return: (await this.make(c, yearTo)).view };
  }

  /** 申告書に書く会社の情報を変える。操作の記録には、変えた項目の名前だけを残す。 */
  async saveFiler(who: Who, patch: unknown): Promise<Fail | { filer: BkFiler }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const filer = mergeFiler(await savedFiler(this.deps, who.tenantId), obj(patch));
    await this.deps.store.saveFiler(who.tenantId, filer, who.userId);
    await this.deps.record(who, 'filer', { fields: Object.keys(obj(patch)).slice(0, 20) });
    return { filer };
  }

  /** 申告のファイルを作る。M2Office はどこにも送らない。 */
  async download(who: Who, yearTo: unknown, format: unknown): Promise<Fail | { name: string; mime: string; bytes: Uint8Array; notes: string[] }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const m = await this.make(c, yearTo);
    const { view } = m;
    if (yearTo !== view.to) return { error: '年度を選んでください' };
    if (format !== 'xtx' && format !== 'pdf') return { error: 'ファイルの形を選んでください' };
    if (!m.result || !view.rule) return { error: view.exempt ? '免税の会社なので、消費税の申告は要りません' : view.stop };
    if (format === 'xtx' && view.noFile) return { error: view.noFile };
    if (format === 'xtx' && view.todo.length > 0) return { error: `${view.todo.join('。')}` };
    const base = `消費税の申告_${view.from}から${view.to}`;
    await this.deps.record(who, 'export', { format: `return-${format}`, from: view.from, to: view.to });
    if (format === 'pdf') return { name: `${base}_控え.pdf`, mime: 'application/pdf', bytes: await returnPdf(view, c.accounts, this.deps.now()), notes: [] };
    const xtx = buildXtx({
      rule: view.rule, filer: view.filer, officeName: TAX_OFFICES.find((x) => x.code === view.filer.taxOffice)!.name, from: m.startDay, to: bkMonthEnd(view.to), today: returnToday(this.deps), boxes: m.result.boxes, refund: m.result.total.sum < 0, food: view.to >= CT_FOOD.formTo, statement: m.statement, ...(c.form === 'sole' ? { shop: await this.deps.shop(who.tenantId) } : {}),
    });
    return { name: `${base}.xtx`, mime: 'application/xml', bytes: new TextEncoder().encode(xtx), notes: view.notes };
  }

  /** その年度の申告の期限と、出した日（第58.23節）。 */
  async dueOf(c: Pick<ClosingBooks, 'tenantId' | 'form'>, to: string): Promise<{ due: string; filed: string | null; extended: boolean }> {
    const a = await this.answers(c.tenantId, to);
    return { due: consumptionDue(c, to, a.extended), filed: a.filed?.on ?? null, extended: a.extended };
  }

  /** 食料品を売る会社の、その年度の今日までの帳簿を、原則と簡易の両方で計算した年の税額（第58.30.6節）。売っていないか、計算できなければ `null`。 */
  async foodRules(c: ClosingBooks, to: string): Promise<{ general: number; simple: number } | null> {
    const m = await this.make(c, to);
    return m.result && sellsFood(m.material) ? compareRules(m.material) : null;
  }

  /** その年度の食料品が 1% だったとして計算し直した、国の消費税額（第58.30.7節）。計算できなければ `null`。 */
  async foodInterim(c: ClosingBooks, to: string, kept: number | null): Promise<FoodInterim | null> {
    const m = await this.make(c, to);
    return m.result ? foodInterim(m.material, kept) : null;
  }

  /** その年度の国の消費税額（中間の額を引く前）。出した申告書の額を先に使い、無ければ帳簿から計算する。分からなければ `null`。 */
  async prior(c: ClosingBooks, to: string): Promise<{ value: number | null; filed: boolean }> {
    if (bkTaxRuleAt(c.settings, to) === null && c.settings.taxpayer !== 'exempt') return { value: null, filed: false };
    const m = await this.make(c, to);
    const filed = m.view.answers.filed?.boxes['h1:9C'];
    if (filed !== undefined) return { value: filed, filed: true };
    if (m.view.exempt) return { value: 0, filed: false };
    if (m.result) return { value: m.result.boxes['h1:9C'] ?? null, filed: false };
    // 様式がまだ無い年度は、決算の消費税の額（国と地方の合計）から、国の分（7.8 ÷ 10 と 6.24 ÷ 8 は、どちらも 78%）を出す
    const { view } = await this.deps.closing.build(c, to);
    const step = view.steps.find((s) => s.kind === 'consumption');
    return { value: step?.stop || (view.partial && !view.answers.founded) ? null : Math.max(0, Math.floor((view.consumption.due * 78) / 100)), filed: false };
  }

  /**
   * 期限が近い年度を探す（ワーカーから）。1 か月前と 2 週間前の、どちらかに入っていて、まだ知らせていないときだけ返す。
   *
   * @returns 知らせる年度（終わりの月）と期限。無ければ `null`
   */
  async reminder(c: ClosingBooks): Promise<{ to: string; due: string } | null> {
    if (c.settings.taxpayer !== 'taxable') return null;
    const today = returnToday(this.deps);
    for (let to = lastEndedYear(this.deps, c.fiscalStartMonth); to >= c.start && to >= bkShiftMonth(today.slice(0, 7), -5); to = bkShiftMonth(to, -12)) {
      const a = await this.answers(c.tenantId, to);
      const due = consumptionDue(c, to, a.extended);
      const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
      if (a.filed || days < 0 || days > 31) continue;
      if (await this.deps.store.claimReturn(c.tenantId, to, 'consumption', days > 14 ? 1 : 2)) return { to, due };
    }
    return null;
  }
}
