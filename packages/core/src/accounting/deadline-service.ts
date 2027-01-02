/**
 * @file 「期限」の窓口（仕様書 第58.23節、ADR-0189）。会社の事実を集めて一覧を作り、出した日などを覚え、時期が来たら知らせる。
 *
 * 見られるのは、経理の担当と、担当が許した人（経営の判断が要るものだけ）。「出した」を入れられるのは経理の担当。
 * 個人事業では、消費税と償却資産だけをここで扱い、所得税の期限は `owner-deadline-service.ts` から、見られる人にだけ足す（第61.12節）。
 * **M2Office は届出を出さない。** 出したことは、会社が入れる。日は残さず、毎回計算する。
 */

import {
  BK_DEADLINE_KINDS, BK_LIMITS, BK_OWNER_DEADLINES, BK_WATCH_KINDS, bkFiscalYear, bkShiftMonth, bkTaxRuleAt,
  type AccountingSettings, type BkAsset, type BkDeadline, type BkDeadlineSaved, type BkDeadlineView, type BkPriorTax, type BkWatchKind, type BkWatched,
} from '@m2office/shared';
import type { Logger } from '../log/logger.js';
import type { AccountingClosing, ClosingBooks } from './closing-service.js';
import { FOOD_CUT } from './law/deadlines.js';
import { NO_DEADLINE, PRIOR_SOURCES, bonusDue, buildDeadlines, consumptionInterims, corporateInterim, isFoodYear, markOf, noticeOf, soleWords, sortDeadlines, stageOf, type DeadlineFacts, type DeadlineNotice, type DeadlineRow, type PriorTax } from './deadlines.js';
import type { AccountingOutlook } from './outlook-service.js';
import type { OwnerDeadlines } from './owner-deadline-service.js';
import { nextOpenDay } from './returns/books.js';
import { isDay, obj } from './returns/common.js';
import type { CorporateReturns } from './returns/corporate-service.js';
import type { AccountingReturns } from './returns/service.js';
import type { AccountingStore } from './store.js';

type Fail = { error: string };
type Who = { tenantId: string; userId: string };

/** `AccountingService` から借りる処理。 */
export interface DeadlineDeps {
  store: AccountingStore;
  closing: AccountingClosing;
  outlook: AccountingOutlook;
  returns: AccountingReturns;
  corporate: CorporateReturns;
  /** 個人事業の、事業主の期限 */
  owner: OwnerDeadlines;
  /** 個人事業の会社か */
  isSole: (tenantId: string) => Promise<boolean>;
  /** 帳簿を見られる人なら帳簿の様子、そうでなければ断りの言葉 */
  open: (who: Who) => Promise<ClosingBooks | Fail>;
  isOfficer: (who: Who) => Promise<boolean>;
  /** `from` の月に始まる年度からの、消費税の計算のしかた。`rule` が `null` なら、入れたものを外す */
  changeRule: (who: Who, from: string, rule: 'general' | 'simple' | null) => Promise<void>;
  record: (who: Who, action: string, detail: Record<string, unknown>) => Promise<void>;
  now: () => Date;
  log: Logger;
}

const JST = 9 * 3_600_000;
const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;
const isWatchKind = (v: unknown): v is BkWatchKind => BK_WATCH_KINDS.includes(v as BkWatchKind);
const isOwnerKind = (v: unknown): boolean => (BK_OWNER_DEADLINES as readonly unknown[]).includes(v);
/** 期限の鍵の形（`prior:` は前の年度の税額で、鍵として受け取らない）。 */
// @wordlist 形を読む（第49.4節）
const KEY = /^[a-z-]{4,24}:\d{4}(-\d{2}(:\d{1,2})?)?$/;

/** 償却資産の申告に入る資産か（1 月 1 日に持っているもの）。 */
export function isPropertyTaxed(a: Pick<BkAsset, 'kind' | 'method' | 'acquiredOn' | 'disposal'>, year: number): boolean {
  const day = `${year}-01-01`;
  return !['building', 'land', 'vehicle', 'software'].includes(a.kind) && !['expense', 'lump3', 'none'].includes(a.method) && a.acquiredOn <= day && (!a.disposal || a.disposal.on >= day);
}

/**
 * 「期限」の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。権限は、どの口も初めに `open` と `isOfficer` で確かめる
 */
export class AccountingDeadlines {
  /** その日の見回りを終えた会社（同じ日に何度も計算しない。知らせた印はデータベースにある）。 */
  private readonly seen = new Map<string, string>();

  constructor(private readonly deps: DeadlineDeps) {}

  private today(): string { return new Date(this.deps.now().getTime() + JST).toISOString().slice(0, 10); }

  /** 会社の事実を集めて、一覧を作る。 */
  private async make(c: ClosingBooks): Promise<{ rows: DeadlineRow[]; facts: DeadlineFacts; questions: string[]; prior: BkDeadlineView['prior']; notified: Map<string, string[]> }> {
    const { store, closing } = this.deps;
    const sole = c.form === 'sole';
    const today = this.today();
    const year = bkFiscalYear(today.slice(0, 7), c.fiscalStartMonth);
    const firstTo = bkFiscalYear(c.start, c.fiscalStartMonth).to;
    const before = bkShiftMonth(year.to, -12);
    const [b, outlook, assets, list] = await Promise.all([closing.build(c, year.to), sole ? [] : this.deps.outlook.forDeadlines(c, year.to), store.listAssets(c.tenantId), store.listDeadlines(c.tenantId)]);
    const saved = new Map(list.map((x) => [x.key, { ...NO_DEADLINE, ...x.data }]));
    const settings = { taxpayer: c.settings.taxpayer, taxRule: bkTaxRuleAt(c.settings, year.from) };

    // 前の年度の税額。出した申告書、会社が入れた額、帳簿からの計算の順に使う
    const books = before >= firstTo ? await Promise.all([sole ? undefined : this.deps.corporate.prior(c, before), this.deps.returns.prior(c, before), closing.build(c, before)]) : null;
    const entered = saved.get(`prior:${before}`)?.prior ?? null;
    const prior = (r: { value: number | null; filed: boolean } | undefined, hand: number | null | undefined): PriorTax => (r?.filed ? { value: r.value, source: 'filed' } : hand !== null && hand !== undefined ? { value: hand, source: 'entered' } : r && r.value !== null ? { value: r.value, source: 'books' } : { value: null, source: '' });

    const returns: DeadlineFacts['returns'] = [];
    let consumptionExtended = false;
    for (const to of [bkShiftMonth(before, -12), before, year.to].filter((x) => x >= firstTo)) {
      if (!sole) returns.push({ kind: 'corporate-return', to, ...(await this.deps.corporate.dueOf(c.tenantId, to)) });
      const ct = await this.deps.returns.dueOf(c, to);
      if (settings.taxpayer === 'taxable') returns.push({ kind: 'consumption-return', to, due: ct.due, filed: ct.filed });
      if (to === year.to) consumptionExtended = ct.extended;
    }

    // 食料品が 1% になるときの特例（第58.30.6節・第58.30.7節）。使えることのある会社だけ計算する
    const taxable = settings.taxpayer === 'taxable';
    const keptBy = saved.get(`prior:${before}`)?.kept ?? null;
    const [food, foodInterim] = await Promise.all([
      taxable && isFoodYear(year.to) && settings.taxRule === 'simple' ? this.deps.returns.foodRules(c, year.to) : null,
      taxable && books && year.to >= FOOD_CUT.from && bkShiftMonth(before, -11) < FOOD_CUT.from ? this.deps.returns.foodInterim(c, before, keptBy) : null,
    ]);

    const measure = outlook.find((m) => m.id === 'consumption');
    const { blue } = b.answered.answers;
    const thisYear = Number(today.slice(0, 4));
    const facts: DeadlineFacts = {
      today, startMonth: c.fiscalStartMonth, sole, firstYear: b.view.partial && b.view.answers.founded, settings, returns, consumptionExtended,
      prior: { to: before, months: books?.[2].months ?? 12, corporate: prior(books?.[0], entered?.corporate), consumption: prior(books?.[1], entered?.consumption) },
      property: Object.fromEntries([thisYear, thisYear + 1].map((y) => { const own = assets.filter((a) => isPropertyTaxed(a, y)); return [y, { count: own.length, cost: own.reduce((n, a) => n + a.cost, 0), names: own.map((a) => `${a.name}（${yen(a.cost)}）`) }]; })),
      propertyGap: b.view.assetGaps.some((g) => g.books > g.register), officerPay: !sole && b.view.officer.months.some((m) => m.amount > 0), blue,
      better: measure && !measure.done && measure.state !== 'no' && (measure.state === 'ok' || measure.chosen) && measure.tax !== null && measure.tax < 0 ? { kind: settings.taxRule === 'simple' ? 'simple-off' : 'simple', tax: measure.tax } : null,
      food, foodInterim: foodInterim && { ...foodInterim, entered: keptBy },
      measures: outlook.filter((m) => m.id !== 'consumption' && m.id !== 'foodRule' && m.chosen && !m.done && m.state !== 'no').map((m) => ({ id: m.id, title: m.title, until: m.until, untilText: m.untilText, filing: m.filing })), saved,
    };
    const questions = [
      ...(settings.taxpayer === null ? [`消費税を納めている${sole ? '事業者' : '会社'}か（「設定」）`] : settings.taxpayer === 'taxable' && settings.taxRule === null ? ['消費税の計算のしかた（「設定」）'] : []),
      ...(blue === null && !sole ? ['青色申告の会社か（「申告」の「法人税」）'] : []),
      ...(measure && measure.asks.length > 0 && measure.tax === null ? ['簡易課税のみなし仕入率（「年度の見込み」）'] : []),
    ];
    const tax = (kind: keyof BkPriorTax) => ({ tax: kind, value: facts.prior[kind].value, source: PRIOR_SOURCES[facts.prior[kind].source], entered: entered?.[kind] ?? null });
    const used = facts.firstYear ? null : { year: before, taxes: [...(sole ? [] : [tax('corporate')]), ...(settings.taxpayer === 'taxable' ? [tax('consumption')] : [])] };
    return { rows: buildDeadlines(facts), facts, questions, prior: used, notified: new Map(list.map((x) => [x.key, x.notified])) };
  }

  /** いまの年度の、中間に納める税の日と額の目安（お金の予定に使う。第58.31.3節）。前の年度の税額が分からなければ空。 */
  async interims(c: ClosingBooks): Promise<{ label: string; on: string; amount: number; to: string; tax: 'corporate' | 'consumption' }[]> {
    const { facts: f } = await this.make(c);
    if (f.firstYear) return [];
    const year = bkFiscalYear(f.today.slice(0, 7), c.fiscalStartMonth);
    const { months, corporate, consumption } = f.prior;
    const one = !f.sole && corporate.value !== null ? corporateInterim(corporate.value, months, year.from) : null;
    return [
      ...(one ? [{ label: '法人税の中間の納税', on: nextOpenDay(one.on), amount: one.amount, to: year.to, tax: 'corporate' as const }] : []),
      ...(f.settings.taxpayer === 'taxable' && consumption.value !== null ? consumptionInterims(consumption.value, months, year.from, f.sole) : []).map((i) => ({ label: `消費税の中間の納税${i.label ? `（${i.label}）` : ''}`, on: nextOpenDay(i.on), amount: i.amount, to: year.to, tax: 'consumption' as const })),
    ];
  }

  /** 画面と秘書に出すもの。見るだけの人には、経営の判断が要るものだけ。 */
  async view(who: Who): Promise<Fail | { deadlines: BkDeadlineView }> {
    const c = await this.deps.open(who);
    const sole = await this.deps.isSole(who.tenantId);
    // 事業主の期限は、確定申告の区画を見られる人にだけ足す。帳簿を見られない事業主には、それだけを出す
    const own = sole ? await this.deps.owner.make(who) : null;
    if ('error' in c) return own ? { deadlines: { items: own.rows.map((r) => r.item), questions: own.questions, prior: null, officer: false, sole } } : c;
    const officer = await this.deps.isOfficer(who);
    const m = await this.make(c);
    const items = sortDeadlines([...m.rows.filter((r) => officer || r.item.managers), ...(own?.rows ?? [])]).map((r) => r.item);
    return { deadlines: { items, questions: [...(own?.questions ?? []), ...(officer ? m.questions : [])], prior: officer && (m.prior?.taxes.length ?? 0) > 0 ? m.prior : null, officer, sole } };
  }

  /**
   * 出した・今年は出さない・取り消し・総会の日・前の年度の税額を残す（経理の担当だけ）。
   *
   * @param input.action `done`（`on` は出した日）・`skip`・`undo`・`meeting`（`on` は総会の日。空で消す）・`prior`（`key` は税の種類、`value` は前の年度の国の税額。空で消す）・`kept`（中間申告の特例で除く、8% のままの仕入れ。空で消す）
   */
  async mark(who: Who, input: Record<string, unknown>): Promise<Fail | { deadlines: BkDeadlineView }> {
    const key = String(input['key'] ?? '');
    const { action } = input;
    if (isOwnerKind(key.split(':')[0]) && (await this.deps.isSole(who.tenantId))) {
      return (await this.deps.owner.mark(who, key, action, input['on'])) ?? this.view(who);
    }
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    if (!(await this.deps.isOfficer(who))) return { error: '経理の担当だけができます' };
    const m = await this.make(c);
    const item = m.rows.find((r) => r.item.key === key)?.item;
    const cur = m.facts.saved.get(key) ?? NO_DEADLINE;
    if (action === 'prior') {
      if (!m.prior || (key !== 'corporate' && key !== 'consumption') || (c.form === 'sole' && key === 'corporate')) return { error: '税の種類を選んでください' };
      const raw = input['value'];
      const n = raw === null || raw === '' || raw === undefined ? null : Number(raw);
      if (n !== null && (!Number.isSafeInteger(n) || n < 0 || n > BK_LIMITS.amountMax)) return { error: '税額は、0 以上の円で入れてください' };
      const row = m.facts.saved.get(`prior:${m.prior.year}`) ?? NO_DEADLINE;
      await this.deps.store.saveDeadline(c.tenantId, `prior:${m.prior.year}`, { ...row, prior: { corporate: row.prior?.corporate ?? null, consumption: row.prior?.consumption ?? null, [key]: n } }, who.userId);
    } else if (action === 'kept') {
      if (!m.prior || !item?.kept) return { error: 'この額は、消費税の中間申告の欄に入れてください' };
      const raw = input['value'];
      const n = raw === null || raw === '' || raw === undefined ? null : Number(raw);
      if (n !== null && (!Number.isSafeInteger(n) || n < 0 || n > BK_LIMITS.amountMax)) return { error: '0 以上の円で入れてください' };
      await this.deps.store.saveDeadline(c.tenantId, `prior:${m.prior.year}`, { ...(m.facts.saved.get(`prior:${m.prior.year}`) ?? NO_DEADLINE), kept: n }, who.userId);
    } else if (!KEY.test(key) || !item) {
      return { error: 'この期限は、いまの一覧にありません。画面を読み込み直してください' };
    } else if (action === 'meeting') {
      if (!item.meeting) return { error: '総会の日は、役員の賞与の届出の欄に入れてください' };
      const on = input['on'] || null;
      if (on !== null && (!isDay(on) || bkFiscalYear(on.slice(0, 7), c.fiscalStartMonth).to !== key.slice(-7))) return { error: 'この年度の中の日を入れてください' };
      await this.deps.store.saveDeadline(c.tenantId, key, { ...cur, meeting: on as string | null }, who.userId);
    } else {
      const r = await this.status(who, c, item, cur, action, input['on']);
      if (r) return r;
    }
    await this.deps.record(who, 'deadline', { id: key, action: String(action) });
    this.seen.delete(c.tenantId);
    // 消費税の計算のしかたが変わることがあるので、帳簿の様子から読み直す
    return this.view(who);
  }

  /** 出した・出さない・取り消しを残す。簡易課税の届出は、次の年度からの計算のしかたも変える。 */
  private async status(who: Who, c: ClosingBooks, item: Pick<BkDeadline, 'key' | 'kind' | 'date' | 'marks'>, cur: BkDeadlineSaved, action: unknown, day: unknown): Promise<Fail | null> {
    const r = markOf(item, action, day, this.today());
    if ('error' in r) return r;
    await this.deps.store.saveDeadline(c.tenantId, item.key, { ...cur, ...r }, who.userId);
    if (item.kind === 'food-general') {
      // この年度の初めから変わる。取り消したら、簡易課税に戻す（この年度から簡易課税にする届出を出していたときも）
      const from = bkShiftMonth(item.key.slice(-7), -11);
      const taxRuleChanges = (c.settings.taxRuleChanges ?? []).filter((x) => x.from !== from);
      if (action === 'done') await this.deps.changeRule(who, from, 'general');
      else if (cur.status === 'done') await this.deps.changeRule(who, from, bkTaxRuleAt({ ...c.settings, taxRuleChanges }, from) === 'simple' ? null : 'simple');
    }
    if (item.kind === 'simple' || item.kind === 'simple-off') await this.deps.changeRule(who, bkShiftMonth(item.key.slice(-7), 1), action === 'done' ? (item.kind === 'simple' ? 'simple' : 'general') : null);
    return null;
  }

  /**
   * 会社が選ぶ届出を、知らせに入れる（税の質問と秘書から。見られる人なら入れてよい）。
   *
   * @param meeting 役員の賞与を決めた総会の日
   * @param tax もとになった税の質問の答えの ID。同じ答えから入れた前のものは外す
   * @returns 期限がもう過ぎていれば `null`
   */
  async watch(who: Who, c: Pick<ClosingBooks, 'tenantId' | 'fiscalStartMonth'>, kind: BkWatchKind, meeting: string | null, tax: string | null): Promise<BkWatched | null> {
    const today = this.today();
    let { to } = bkFiscalYear((meeting ?? today).slice(0, 7), c.fiscalStartMonth);
    if (kind === 'bonus' && !meeting && bonusDue(to, null).on < today) to = bkShiftMonth(to, 12);
    const key = `${kind}:${to}`;
    const list = await this.deps.store.listDeadlines(c.tenantId);
    const cur = { ...NO_DEADLINE, ...list.find((x) => x.key === key)?.data };
    const date = kind === 'bonus' ? bonusDue(to, meeting ?? cur.meeting).on : buildDeadlines({ ...EMPTY, today, startMonth: c.fiscalStartMonth, saved: new Map([[key, { ...NO_DEADLINE, watch: { tax } }]]) })[0]?.item.date;
    if (tax) await this.forget(who, c.tenantId, tax, key);
    if (!date || date < today) return null;
    await this.deps.store.saveDeadline(c.tenantId, key, { ...cur, status: cur.status === 'skip' ? null : cur.status, watch: { tax }, meeting: meeting ?? cur.meeting }, who.userId);
    this.seen.delete(c.tenantId);
    return { key, title: BK_DEADLINE_KINDS[kind], date };
  }

  /** 前の答えから入れたものを外す（前提が違ったとき）。 */
  async forget(who: Who, tenantId: string, tax: string, keep = ''): Promise<void> {
    for (const x of await this.deps.store.listDeadlines(tenantId)) if (x.key !== keep && x.data.watch?.tax === tax) await this.deps.store.saveDeadline(tenantId, x.key, { ...NO_DEADLINE, ...x.data, watch: null }, who.userId);
  }

  /** 「知らせない」。頼まれて入れたものだけを外す。会社の事実から要ると分かる期限は、残る。 */
  async unwatch(who: Who, key: unknown): Promise<Fail | { left: boolean }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const cur = (await this.deps.store.listDeadlines(c.tenantId)).find((x) => x.key === key)?.data;
    if (cur?.watch) {
      await this.deps.store.saveDeadline(c.tenantId, String(key), { ...NO_DEADLINE, ...cur, watch: null }, who.userId);
      await this.deps.record(who, 'deadline', { id: String(key), action: 'unwatch' });
    }
    return { left: (await this.make(c)).rows.some((r) => r.item.key === key && r.item.state === 'open') };
  }

  /**
   * 秘書から: 届出を知らせに入れる・出したことにする・今年は出さない・取り消す。
   *
   * @param kind 期限の種類。同じ種類がいくつもあれば、いちばん近いもの
   */
  async tell(who: Who, kind: unknown, action: unknown, on: unknown): Promise<Fail | { title: string; date: string; done: string }> {
    const sole = await this.deps.isSole(who.tenantId);
    if (sole && isOwnerKind(kind)) return this.tellOwner(who, kind, action, on);
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    if (action === 'watch') {
      if (sole && kind !== 'simple' && kind !== 'simple-off') return { error: '個人事業では、この期限は見張りません' };
      if (!isWatchKind(kind)) return { error: 'この期限は、要る会社には自動で知らせます。入れる必要はありません' };
      const r = await this.watch(who, c, kind, kind === 'bonus' && isDay(on) ? on : null, null);
      return r ? { title: r.title, date: r.date, done: '1 か月前と 2 週間前に知らせます' } : { error: '期限が、もう過ぎています' };
    }
    if (!(await this.deps.isOfficer(who))) return { error: '経理の担当だけができます' };
    const find = async () => (await this.make(c)).rows.map((r) => r.item).filter((i) => i.kind === kind && (action === 'undo' ? i.state === 'done' || i.state === 'skip' : i.state === 'open' || i.state === 'late'))[0];
    let item = await find();
    // 見張っていなかった届出でも、出したと言われたら残す（次の年度からの計算が変わる）
    if (!item && action === 'done' && isWatchKind(kind)) { if (await this.watch(who, c, kind, null, null)) item = await find(); }
    if (!item) return { error: 'その期限は、いまの一覧にありません' };
    const r = await this.mark(who, { key: item.key, action, on });
    return 'error' in r ? r : { title: item.title, date: item.date, done: doneText(action) };
  }

  /** 秘書から、事業主の期限を出したことなどにする。予定納税は、実行の記録に残さないよう画面だけで扱う。 */
  private async tellOwner(who: Who, kind: unknown, action: unknown, on: unknown): Promise<Fail | { title: string; date: string; done: string }> {
    if (kind === 'prepay') return { error: '予定納税は、画面の「確定申告」の「期限」で入れてください' };
    if (action === 'watch') return { error: 'この期限は、要る人には自動で知らせます。入れる必要はありません' };
    const item = (await this.deps.owner.make(who))?.rows.map((r) => r.item).find((i) => i.kind === kind && (action === 'undo' ? i.state === 'done' || i.state === 'skip' : i.state === 'open' || i.state === 'late'));
    if (!item) return { error: 'その期限は、いまの一覧にないか、見られる人が決まっています' };
    const r = await this.mark(who, { key: item.key, action, on });
    return 'error' in r ? r : { title: item.title, date: item.date, done: doneText(action) };
  }

  /**
   * 知らせるものを返す（見回りから、9 時より後に呼ぶ。第58.23.4節）。同じ段は 1 度だけで、1 日に 1 度だけ計算する。
   */
  async notices(c: ClosingBooks): Promise<DeadlineNotice[]> {
    const today = this.today();
    if (this.seen.get(c.tenantId) === today) return [];
    const m = await this.make(c);
    const sole = c.form === 'sole';
    const out: DeadlineNotice[] = [];
    for (const r of m.rows) {
      const stage = stageOf(r, today);
      const { item: i } = r;
      if (stage === null || (m.notified.get(i.key) ?? []).some((x) => x >= String(stage)) || !(await this.deps.store.claimDeadline(c.tenantId, i.key, String(stage)))) continue;
      out.push(noticeOf(i));
    }
    // 届け出たことで、年度が替わった月から変わるもの
    const last = bkShiftMonth(today.slice(0, 7), -1);
    for (const [kind, text] of [['simple', '消費税の計算が、この年度から簡易課税になりました'], ['simple-off', '消費税の計算が、この年度から原則になりました'], ['blue', 'この年度から青色申告です']] as const) {
      const key = `${kind}:${last}`;
      if (sole && kind === 'blue') continue;
      if (m.facts.saved.get(key)?.status === 'done' && (await this.deps.store.claimDeadline(c.tenantId, key, '9'))) {
        const say = sole ? soleWords : (t: string) => t;
        out.push({ title: say(text), line: say(`**${text}**: 届け出たとおりに、計算を変えました。前の年度の決算と申告は、変わりません`), managers: kind !== 'blue' });
      }
    }
    this.seen.set(c.tenantId, today);
    return out;
  }
}

const doneText = (action: unknown): string => (action === 'done' ? '出したことにしました' : action === 'skip' ? '今年は出さないことにしました' : '取り消しました');

/** 届出の日だけを計算するときの、何も無い会社。 */
const EMPTY: Omit<DeadlineFacts, 'today' | 'startMonth' | 'saved'> = {
  firstYear: true, settings: { taxpayer: null, taxRule: null } as Pick<AccountingSettings, 'taxpayer' | 'taxRule'>, returns: [], prior: { to: '', months: 12, corporate: { value: null, source: '' }, consumption: { value: null, source: '' } }, consumptionExtended: false,
  property: {}, propertyGap: false, officerPay: false, blue: null, better: null, food: null, foodInterim: null, measures: [],
};
