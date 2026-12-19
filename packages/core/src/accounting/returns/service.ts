/**
 * @file 申告の処理（仕様書 第58.19節、ADR-0182）。帳簿から申告書を作り、会社が自分で出すためのファイルを渡す。
 *
 * - 見られる・行えるのは経理の担当だけ。秘書と業務のツールには出さない
 * - 申告書は保存せず、開くたびに帳簿から計算する。残すのは、会社の答え・会社の情報・出した日と出したときの欄の値だけ
 * - **M2Office は申告も納付もしない。** 署名の鍵と暗証番号は預からない。ファイルを e-Tax のソフトに読み込み、署名して送るのは会社の代表者
 */

import {
  BK_CT_SPECIALS, DEFAULT_CT_ANSWERS, bkMonthEnd, bkShiftMonth, type AccountingSettings, type BkCtAnswers, type BkCtSpecial, type BkFiler, type BkRefundAccount, type BkReturnView,
} from '@m2office/shared';
import type { AccountingClosing, ClosingBooks, ClosingBuilt } from '../closing-service.js';
import { TAX_OFFICES } from '../law/tax-offices.js';
import type { AccountingStore } from '../store.js';
import { consumptionFromBooks, consumptionResult, returnDue, splitInterim, taxableSales, type CtBooks } from './books.js';
import { twentyPercent, type CtResult } from './consumption.js';
import { returnPdf } from './pdf.js';
import { badLetters, buildXtx, splitPhone } from './xtx.js';

type Who = { tenantId: string; userId: string };
type Fail = { error: string };

/** `AccountingService` から借りる処理。 */
export interface ReturnDeps {
  store: AccountingStore;
  closing: AccountingClosing;
  open: (who: Who) => Promise<ClosingBooks | Fail>;
  /** 会社の情報から作った、申告書に書く会社の情報の初めの値 */
  company: (tenantId: string) => Promise<BkFiler>;
  record: (who: Who, action: string, detail: Record<string, unknown>) => Promise<void>;
  now: () => Date;
}

const JST = 9 * 3_600_000;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const digits = (v: unknown, max: number): string => str(v, 60).normalize('NFKC').replace(/\D/g, '').slice(0, max);
const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;

/** 会社の情報を、読める形だけ受け取って重ねる。 */
export function mergeFiler(cur: BkFiler, p: Record<string, unknown>): BkFiler {
  const next = { ...cur };
  for (const [k, max] of [['name', 30], ['nameKana', 60], ['address', 100], ['phone', 20], ['representative', 30], ['representativeKana', 60], ['postalCode', 8]] as const) if (Object.hasOwn(p, k)) next[k] = str(p[k], max);
  if (Object.hasOwn(p, 'taxOffice')) next.taxOffice = TAX_OFFICES.find((x) => x.code === p['taxOffice'])?.code ?? '';
  if (Object.hasOwn(p, 'etaxId')) next.etaxId = digits(p['etaxId'], 16);
  if (Object.hasOwn(p, 'corporateNumber')) next.corporateNumber = digits(p['corporateNumber'], 13);
  if (Object.hasOwn(p, 'refund')) {
    const r = obj(p['refund']);
    const one = <T extends number>(v: unknown, max: T): number => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= max ? n : 1; };
    next.refund = p['refund'] === null ? null : {
      kind: r['kind'] === 'post' ? 'post' : 'bank', bank: str(r['bank'], 30), bankKind: one(r['bankKind'], 5) as BkRefundAccount['bankKind'], branch: str(r['branch'], 30), branchKind: one(r['branchKind'], 5) as BkRefundAccount['branchKind'],
      deposit: one(r['deposit'], 2) as BkRefundAccount['deposit'], number: digits(r['number'], r['kind'] === 'post' ? 8 : 7), symbol: digits(r['symbol'], 5),
    };
  }
  return next;
}

/** 申告書に書くのに、足りない会社の情報。 */
export function filerGaps(f: BkFiler, refund: boolean): string[] {
  const out: string[] = [];
  if (!f.taxOffice) out.push('税務署');
  if (f.etaxId.length !== 16) out.push('利用者識別番号（16 桁）');
  if (f.corporateNumber.length !== 13) out.push('法人番号（13 桁）');
  if (!f.name) out.push('会社の名前');
  if (f.postalCode.replace(/\D/g, '').length !== 7) out.push('郵便番号');
  if (!f.address) out.push('会社の所在地');
  if (!splitPhone(f.phone)) out.push('電話番号');
  if (!f.representative) out.push('代表者の名前');
  const r = f.refund;
  if (refund && !(r && r.number && (r.kind === 'post' ? r.symbol.length === 5 : r.bank && r.branch))) out.push('還付を受ける口座');
  const odd = badLetters([f.name, f.nameKana, f.address, f.representative, f.representativeKana, r?.bank ?? '', r?.branch ?? ''].join(''));
  if (odd.length > 0) out.push(`申告のデータに書けない字（${odd.join('')}）の置き換え`);
  return out;
}

/** 会社の答えを、読める形だけ受け取って重ねる。 */
export function mergeCt(cur: BkCtAnswers, p: Record<string, unknown>): BkCtAnswers {
  const next = structuredClone(cur);
  if (Object.hasOwn(p, 'baseSales')) { const n = Number(p['baseSales']); next.baseSales = p['baseSales'] !== null && p['baseSales'] !== '' && Number.isSafeInteger(n) && n >= 0 ? n : null; }
  for (const k of ['noBase', 'checked', 'extended'] as const) if (Object.hasOwn(p, k)) next[k] = p[k] === true;
  if (Object.hasOwn(p, 'foundedOn')) next.foundedOn = isDay(p['foundedOn']) ? p['foundedOn'] : null;
  if (Object.hasOwn(p, 'specials')) next.specials = (Array.isArray(p['specials']) ? p['specials'] : []).filter((x): x is BkCtSpecial => Object.hasOwn(BK_CT_SPECIALS, String(x)));
  if (next.specials.length > 0) next.checked = false;
  return next;
}

/** 計算した中身（画面に出すものと、ファイルのもと）。 */
interface Made { view: BkReturnView; result: CtResult | null; books: CtBooks; startDay: string; c: ClosingBooks }

/**
 * 申告の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。権限は、どの口も初めに `open` で確かめる
 */
export class AccountingReturns {
  constructor(private readonly deps: ReturnDeps) {}

  private today(): string { return new Date(this.deps.now().getTime() + JST).toISOString().slice(0, 10); }

  private async filer(tenantId: string): Promise<BkFiler> {
    return { ...(await this.deps.company(tenantId)), ...((await this.deps.store.getFiler(tenantId)) ?? {}) };
  }

  private async answers(tenantId: string, to: string): Promise<BkCtAnswers> {
    const saved = await this.deps.store.getReturn(tenantId, to);
    if (saved) return { ...structuredClone(DEFAULT_CT_ANSWERS), ...saved };
    // 期限を延ばす届出は、取り下げるまで続く
    return { ...structuredClone(DEFAULT_CT_ANSWERS), extended: (await this.deps.store.getReturn(tenantId, bkShiftMonth(to, -12)))?.extended === true };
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
    const [answers, filer, baseFromBooks] = await Promise.all([this.answers(c.tenantId, to), this.filer(c.tenantId), this.baseFromBooks(c, to)]);
    const founded = closing.partial && closing.answers.founded;
    const start = founded ? c.start : from;
    const baseSales = answers.noBase ? 0 : answers.baseSales ?? baseFromBooks;
    const interim = closing.answers.interimConsumption;
    const books = consumptionFromBooks({ from: start, to, months: b.months, entries: b.entries, accounts: c.accounts, settings: s, answers: closing.answers, baseSales });
    const exempt = s.taxpayer === 'exempt';
    const stop = exempt ? '' : s.taxpayer === null ? '「設定」で、消費税の課税か免税かを選んでください' : s.taxRule === null ? '「設定」で、消費税の計算（原則か簡易か）を選んでください'
      : closing.partial && !founded ? `${c.start.slice(0, 4)} 年 ${Number(c.start.slice(5))} 月から付け始めたため、年度の初めからの数字がそろっていません。この年度の申告書は、前の帳簿と合わせて作ってください`
        : answers.specials.length > 0 ? `「${BK_CT_SPECIALS[answers.specials[0]!]}」ときの計算には、まだ対応していません。この年度の申告書は、国税庁の「申告書の書き方」に沿って e-Tax のソフトで作ってください`
          : books.form || books.stop;
    const result = exempt || stop ? null : consumptionResult(books);
    const refund = !!result && result.total.sum < 0;
    const due = returnDue(to, answers.extended);
    const gaps = filerGaps(filer, refund);
    const left = closing.steps.filter((x) => x.kind !== 'corporate' && (x.state === 'todo' || x.state === 'stale'));
    const startDay = founded ? answers.foundedOn ?? '' : `${from}-01`;
    const todo = !result ? [] : [
      ...(to >= this.today().slice(0, 7) ? ['この年度は、まだ終わっていません'] : to >= c.open && !closing.locked ? ['年度の終わりの月まで、締めてください'] : []),
      ...(left.length > 0 ? [`決算の残りの項目（${left.length} つ）を終えてください`] : []),
      ...(founded && !(startDay.slice(0, 7) === c.start) ? ['設立の日を入れてください'] : []),
      ...(baseSales === null ? ['2 つ前の年度の課税売上高を入れてください'] : []),
      ...(interim && !splitInterim(interim.amount, interim.local) ? ['中間に納めた額のうち、地方消費税の額を入れてください'] : []),
      ...(!answers.checked ? ['当てはまるものが無いかを確かめてください'] : []),
      ...(gaps.length > 0 ? [`会社の情報に足りないところがあります（${gaps.join('、')}）`] : []),
    ];
    const notes = result ? [...books.notes] : [];
    if (result && result.boxes[s.taxRule === 'simple' ? '4-3:8C' : '1-3:8C']! > 0) notes.push('仕入れの税額が多くて戻る申告には、「消費税の還付申告に関する明細書」も要ります。読み込んだ後に、e-Tax のソフトで足してください');
    if (result && baseSales !== null && baseSales <= 10_000_000 && start <= '2026-09') {
      const special = twentyPercent(result, s.taxRule === 'simple' ? '4-3' : '1-3');
      if (special < result.year) notes.push(`免税だった会社が登録番号を取って課税になったときは、2 割の特例を選べることがあります。使うと、年の額は ${yen(special)}（いまの計算は ${yen(result.year)}）です。特例の申告書は、M2Office ではまだ作れません`);
    }
    const filed = answers.filed;
    const changed = !!filed && !!result && Object.entries(result.boxes).some(([k, v]) => /^h/.test(k) && k !== 'h:base' && filed.boxes[k] !== v);
    const view: BkReturnView = {
      from, to, years: closing.years, founded, exempt, rule: s.taxRule, stop, todo, notes, due, sheets: result?.sheets ?? [], sources: exempt ? [] : books.sources, total: result?.total ?? null, baseFromBooks, interim: books.input.interim, kinds: books.kinds,
      changed, answers, filer, filerGaps: gaps, offices: TAX_OFFICES,
    };
    return { view, result, books, startDay, c };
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
    await this.deps.store.saveReturn(who.tenantId, m.view.to, mergeCt(m.view.answers, obj(patch)), who.userId);
    await this.deps.record(who, 'return', { year: m.view.to, ...obj(patch) });
    return { return: (await this.make(c, yearTo)).view };
  }

  /** 出した日を残す（`null` で取り消す）。出したときの欄の値を控え、後で数字が変わったら知らせる。 */
  async file(who: Who, yearTo: unknown, on: unknown): Promise<Fail | { return: BkReturnView }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const m = await this.make(c, yearTo);
    if (yearTo !== m.view.to) return { error: '年度を選んでください' };
    if (on !== null && (!isDay(on) || on > this.today() || on <= bkMonthEnd(m.view.to))) return { error: '出した日を、正しく入れてください' };
    if (on !== null && !m.result) return { error: m.view.stop || 'この年度の申告書は、まだ作れません' };
    const boxes = Object.fromEntries(Object.entries(m.result?.boxes ?? {}).filter(([k]) => /^h/.test(k) && k !== 'h:base'));
    await this.deps.store.saveReturn(who.tenantId, m.view.to, { ...m.view.answers, filed: on === null ? null : { on: String(on), boxes } }, who.userId);
    await this.deps.record(who, 'return', { year: m.view.to, filed: on });
    return { return: (await this.make(c, yearTo)).view };
  }

  /** 申告書に書く会社の情報を変える。操作の記録には、変えた項目の名前だけを残す。 */
  async saveFiler(who: Who, patch: unknown): Promise<Fail | { filer: BkFiler }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const filer = mergeFiler(await this.filer(who.tenantId), obj(patch));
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
    if (format === 'xtx' && view.todo.length > 0) return { error: `${view.todo.join('。')}` };
    const base = `消費税の申告_${view.from}から${view.to}`;
    await this.deps.record(who, 'export', { format: `return-${format}`, from: view.from, to: view.to });
    if (format === 'pdf') return { name: `${base}_控え.pdf`, mime: 'application/pdf', bytes: await returnPdf(view, c.accounts, this.deps.now()), notes: [] };
    const xtx = buildXtx({
      rule: view.rule, filer: view.filer, officeName: TAX_OFFICES.find((x) => x.code === view.filer.taxOffice)!.name, from: m.startDay, to: bkMonthEnd(view.to), today: this.today(), boxes: m.result.boxes, refund: m.result.total.sum < 0,
    });
    return { name: `${base}.xtx`, mime: 'application/xml', bytes: new TextEncoder().encode(xtx), notes: view.notes };
  }

  /**
   * 期限が近い年度を探す（ワーカーから）。1 か月前と 2 週間前の、どちらかに入っていて、まだ知らせていないときだけ返す。
   *
   * @returns 知らせる年度（終わりの月）と期限。無ければ `null`
   */
  async reminder(c: ClosingBooks): Promise<{ to: string; due: string } | null> {
    if (c.settings.taxpayer !== 'taxable') return null;
    const today = this.today();
    for (let to = this.lastYear(c); to >= c.start && to >= bkShiftMonth(today.slice(0, 7), -5); to = bkShiftMonth(to, -12)) {
      const a = await this.answers(c.tenantId, to);
      const due = returnDue(to, a.extended);
      const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
      if (a.filed || days < 0 || days > 31) continue;
      if (await this.deps.store.claimReturn(c.tenantId, to, days > 14 ? 1 : 2)) return { to, due };
    }
    return null;
  }

  /** もう終わった、いちばん新しい年度の終わりの月。 */
  private lastYear(c: ClosingBooks): string {
    const now = this.today().slice(0, 7);
    let to = bkShiftMonth(`${now.slice(0, 4)}-${String(c.fiscalStartMonth).padStart(2, '0')}`, -1);
    while (to >= now) to = bkShiftMonth(to, -12);
    return to;
  }
}
