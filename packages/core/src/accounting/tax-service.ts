/**
 * @file 税の質問への答え（仕様書 第58.22節、ADR-0186）。質問を分け、ページを読み、当てはめ、計算し、確かめて、残す。
 *
 * 守ること:
 * - **AI の覚えている知識では答えない。** 根拠は、読んだ国税庁のページと法令の表だけ。確かめられなければ「確かめきれない」と言う
 * - 額は、決まった計算だけが作る。使った決まりの文が、いまのページに無ければ、額を出さない
 * - 答えただけでは帳簿は変わらない。見られるのは、帳簿を見られる人だけ
 */

import { randomUUID } from 'node:crypto';
import {
  BK_TAX_LIMITS, BK_TAX_PHONE, bkTaxRuleAt, plainText,
  type BkAccount, type BkAssetKind, type BkEntry, type BkMeasureId, type BkTaxAnswer, type BkTaxFact, type BkTaxHelp, type BkTaxRecord, type BkTaxSource, type BkTaxTopic, type TaxRateEntry,
} from '@m2office/shared';
import type { PageFetcher } from '../competitors/fetcher.js';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import { askAssetKind } from './ai.js';
import { isExcluded } from './calc.js';
import type { ClosingBooks } from './closing-service.js';
import { RULE_QUOTES, type RuleQuote } from './law/small-taxes.js';
import { USEFUL_LIVES } from './law/useful-life.js';
import type { AccountingDeadlines } from './deadline-service.js';
import type { AccountingOutlook } from './outlook-service.js';
import type { AccountingStore, StoredTax } from './store.js';
import { OUTSIDE, applyFacts, pickCases, readDenied, readFacts, readTax, routeTax, type TaxReading } from './tax-ai.js';
import { phoneMenu, taxCalc, type TaxCalc, type TaxCompany } from './tax-calc.js';
import { TaxPages, pageHas, taxCategory, type TaxCategory, type TaxPage } from './tax-pages.js';

type Fail = { error: string };
type Who = { tenantId: string; userId: string };

/** `AccountingService` から借りる処理。 */
export interface TaxDeps {
  store: AccountingStore;
  outlook: AccountingOutlook;
  /** 計算した届出の期限を、知らせに入れる（第58.23.3節） */
  deadlines: AccountingDeadlines;
  /** 帳簿を見られる人なら帳簿の様子、そうでなければ断りの言葉 */
  open: (who: Who) => Promise<ClosingBooks | Fail>;
  llmFor: (tenantId: string) => Promise<LlmProvider>;
  /** 国税庁のページを読む口。外に読みに行かない会社では `null` */
  fetcherFor: (tenantId: string) => PageFetcher | null;
  now: () => Date;
  log: Logger;
}

/** 質問か、続きの答え。 */
export interface TaxInput { question?: unknown; /** 続き: 前の質問の ID と、聞かれたことへの答え（鍵ごと） */ id?: unknown; answers?: unknown; /** 答えの前提のうち、違うもの（前提の文のまま） */ wrong?: unknown; /** もとにする仕訳 */ entryId?: unknown }

const JST = 9 * 3_600_000;
const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const empty = (topic: BkTaxTopic): BkTaxAnswer => ({ state: 'answer', topic, conclusion: '', cases: [], figures: [], options: [], todo: [], asks: [], sources: [], planned: [], notes: [], help: null, slip: '', dropped: 0 });

/** 国税庁の電話相談で、そのまま読める文（第58.22.5節）。会社と相手の名前は入れない。 */
function helpFor(topic: BkTaxTopic, question: string, facts: BkTaxFact[], company: string[]): BkTaxHelp {
  return {
    phone: BK_TAX_PHONE.number, hours: BK_TAX_PHONE.hours, written: BK_TAX_PHONE.written, menu: phoneMenu(topic, question),
    script: [`会社の税について、教えてください。${company.slice(0, 3).join('。')}。`, `聞きたいことは、「${question}」です。`, ...(facts.length > 0 ? [`分かっていることは、${facts.map((f) => `${f.label.replace(/[か？?]+$/, '')}→${f.text}`).join('、')}です。`] : []), '扱いと、そのもとになる決まり、残しておく書類を教えてください。'].join('\n'),
  };
}

/**
 * 税の質問への答え。
 *
 * @remarks テナント境界: 会社の答えは会社の ID で絞る（不変則 I-2）。ページの控えは公開のページだけで、会社の情報を入れない
 */
export class AccountingTax {
  private readonly readers = new Map<PageFetcher | null, TaxPages>();

  constructor(private readonly deps: TaxDeps) {}

  private today(): string { return new Date(this.deps.now().getTime() + JST).toISOString().slice(0, 10); }

  private pagesFor(tenantId: string): TaxPages {
    const fetcher = this.deps.fetcherFor(tenantId);
    const p = this.readers.get(fetcher) ?? new TaxPages({ fetcher, store: this.deps.store, now: this.deps.now, log: this.deps.log });
    this.readers.set(fetcher, p);
    return p;
  }

  /** 残した質問と答え（新しい順）。 */
  async list(who: Who): Promise<Fail | { answers: BkTaxRecord[] }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const [list, deadlines] = await Promise.all([this.deps.store.listTax(who.tenantId, BK_TAX_LIMITS.list), this.deps.store.listDeadlines(who.tenantId)]);
    // 「知らせない」にしたものや、答え直して外れたものは、知らせると書かない
    const watched = new Set(deadlines.map((d) => d.data.watch?.tax));
    return { answers: list.map(publicOf).map((r) => (r.answer.deadline && !watched.has(r.id) ? { ...r, answer: { ...r.answer, deadline: null } } : r)) };
  }

  /**
   * 質問に答える。続きの答えも、ここで受け取る。
   *
   * @returns 税の質問でなければ `{ advice: true }`（経営の相談へ）
   */
  async ask(who: Who, input: TaxInput): Promise<Fail | { tax: BkTaxRecord } | { advice: true }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    const before = input.id === undefined ? null : await this.deps.store.getTax(who.tenantId, str(input.id, 80));
    // 前提が違うと言われたら、前の答えは残し、新しい答えを作る（その答えで処理した記録を書き換えない）
    const denied = before?.answer.state === 'answer' ? readDenied(input.wrong, before.answer.cases, before.facts.length) : [];
    if (input.id !== undefined && (!before || (before.answer.state !== 'ask' && denied.length === 0))) return { error: 'この質問には、もう答えています。新しく聞いてください' };
    const entryId = before?.entryId ?? (str(input.entryId, 80) || null);
    const entry = entryId ? await this.deps.store.getEntry(who.tenantId, entryId) : null;
    if (entryId && !entry) return { error: '仕訳が見つかりません' };
    const question = before?.question ?? str(input.question, BK_TAX_LIMITS.questionChars);
    if (!question) return { error: '聞きたいことを入れてください' };
    const given = denied.length > 0 ? denied : before ? readFacts(input.answers, before.answer.asks) : [];
    if (before && given.length === 0) return { error: '答えを選ぶか、書いてください' };
    const facts = [...(before?.facts ?? []).filter((f) => !given.some((g) => g.key === f.key && g.label === f.label)), ...given];
    try {
      const llm = await this.deps.llmFor(who.tenantId);
      const pages = this.pagesFor(who.tenantId);
      const at = this.deps.now().toISOString();
      const same = denied.length > 0 ? null : before;
      const record = (work: StoredTax['work'], answer: BkTaxAnswer): StoredTax => ({ id: same?.id ?? randomUUID(), question, facts, answer, entryId, askedBy: same?.askedBy ?? who.userId, askedAt: same?.askedAt ?? at, updatedAt: at, work });
      let work = before?.work;
      if (!work) {
        const paid = entry ? entryText(entry, c.accounts) : null;
        const route = await routeTax(llm, paid ? `${question}（もとの支払い: ${paid}）` : question, this.today(), () => pages.index());
        if (route.kind === 'advice' && !entry) return { advice: true };
        if (route.kind === 'refuse' || route.kind === 'outside') {
          const r = record({ topic: 'rule', values: {}, pages: [], rest: '' }, {
            ...empty('rule'), state: route.kind === 'refuse' ? 'refused' : 'outside',
            conclusion: route.kind === 'refuse' ? '事実と違う帳簿にすることは、手伝えません。税務調査で見つかると、足りなかった税に、重い加算税と延滞税が足されます。事実のとおりで税を減らせる方法は、「年度の見込み」に並べてあります。' : OUTSIDE[route.why],
            help: route.kind === 'outside' && route.why === 'personal' ? { ...helpFor('rule', question, [], []), menu: '音声の案内で、聞きたい税の番号' } : null,
          });
          await this.deps.store.saveTax(who.tenantId, r);
          return { tax: publicOf(r) };
        }
        work = route.kind === 'tax' ? route.work : { topic: 'rule', values: {}, pages: [], rest: '' };
        if (entry) work.values = { amount: entryAmount(entry), date: entry.date, taxIncluded: true, ...(work.values['thing'] || !entry.memo ? {} : { thing: entry.memo.slice(0, 60) }), ...work.values };
      }
      const { watch, ...answer } = await this.compose(c, llm, pages, { question, facts, work, entry });
      const past = before ? null : await this.earlier(who.tenantId, question, facts, answer);
      if (past) answer.notes.push(past);
      const r = record(work, answer);
      // 計算した届出の期限を知らせに入れる。前の答えから入れたものは外す
      if (before) await this.deps.deadlines.forget(who, who.tenantId, before.id);
      if (watch) answer.deadline = await this.deps.deadlines.watch(who, c, watch.kind, watch.meeting, r.id);
      if (!(await this.deps.store.saveTax(who.tenantId, r))) return { error: 'この質問には、もう答えています。新しく聞いてください' };
      return { tax: publicOf(r) };
    } catch (err) {
      this.deps.log.warn('税の質問に答えられませんでした', { tenantId: who.tenantId, err });
      return { error: '答えられませんでした。AI の接続を確かめて、もう一度試してください' };
    }
  }

  /** 会社の事実と、計算の部品をそろえる。 */
  private async company(c: ClosingBooks, llm: LlmProvider, i: { work: StoredTax['work']; facts: BkTaxFact[]; entry: BkEntry | null }): Promise<{ values: ReturnType<typeof applyFacts>; company: TaxCompany; texts: string[] }> {
    const values = applyFacts(i.work.values, i.facts);
    const { topic } = i.work;
    const id = values['measure'];
    const { built, measures, taxStop, effect } = await this.deps.outlook.forTax(c, topic === 'measure' && typeof id === 'string' ? { id: id as BkMeasureId, amount: typeof values['amount'] === 'number' ? values['amount'] : null } : null);
    const { view } = built;
    const s = c.settings;
    const rule = bkTaxRuleAt(s, view.from);
    const thing = str(values['thing'], 60) || str(values['label'], 60);
    let asset: TaxCompany['asset'] = null;
    if ((topic === 'asset' || topic === 'repair') && thing) {
      const g = await askAssetKind(llm, thing, USEFUL_LIVES).catch(() => null);
      const life = USEFUL_LIVES.find((l) => l.code === g?.code);
      if (g) asset = { kind: g.kind as BkAssetKind, years: life?.years ?? null, label: life?.label ?? g.name };
    }
    const sections = new Map(c.accounts.map((a) => [a.id, a.section]));
    const booked = i.entry ? i.entry.lines.filter((l) => l.side === 'debit' && ['sga', 'cogs', 'other-expense'].includes(sections.get(l.accountId) ?? '')).reduce((n, l) => n + l.amount - (isExcluded(s) ? l.taxAmount : 0), 0) : 0;
    const { capital, employees } = view.answers;
    const { blue } = built.answered.answers;
    return {
      values,
      company: {
        today: this.today(), name: c.companyName, from: view.from, to: view.to, startMonth: c.fiscalStartMonth, excluded: isExcluded(s), taxable: s.taxpayer === 'taxable', general: rule === 'general', employees, specialLeft: view.specialLeft,
        entertainment: view.entertainment, effect, taxStop, measures, asset, booked,
      },
      texts: [
        `いまの年度は ${view.from} から ${view.to} まで`, ...(capital !== null ? [`資本金などの額は ${yen(capital)}`] : []), ...(employees !== null ? [`従業員は ${employees} 人`] : []),
        `消費税は${s.taxpayer === 'taxable' ? `納める会社で、${rule === 'simple' ? '簡易課税' : '本則課税'}。${isExcluded(s) ? '税抜' : '税込'}で記帳している` : s.taxpayer === 'exempt' ? '納めない会社（免税事業者）' : 'まだ決めていない'}`,
        ...(blue === null ? [] : [blue ? '青色申告をしている' : '青色申告をしていない']), `今年の交際費は、いままでに ${yen(view.entertainment.total)}`, ...(i.entry ? [`もとの支払いは ${entryText(i.entry, c.accounts)}`] : []),
      ],
    };
  }

  private async compose(c: ClosingBooks, llm: LlmProvider, pages: TaxPages, i: { question: string; facts: BkTaxFact[]; work: StoredTax['work']; entry: BkEntry | null }): Promise<BkTaxAnswer & { watch?: TaxCalc['deadline'] }> {
    const { topic } = i.work;
    const { values, company, texts } = await this.company(c, llm, i);
    const calc = taxCalc(topic, values, company);
    const out: BkTaxAnswer & { watch?: TaxCalc['deadline'] } = empty(topic);
    if (topic === 'filing' && !calc) out.notes.push('この届出の期限は、知らせに入りません。日を控えておいてください');
    const yearStart = `${company.from}-01`;
    const source = (p: TaxPage, quotes: string[]): BkTaxSource => ({ title: p.title, url: p.url, asOf: p.asOf, quotes, old: !!p.asOf && Date.parse(yearStart) - Date.parse(p.asOf) > 365 * 86_400_000 });
    if (calc) {
      const held = await this.hold(pages, calc.rules);
      out.sources = held.pages.map((x) => source(x.page, x.quotes));
      if (held.changed) {
        return { ...out, state: 'unsure', conclusion: '国税庁のページの書き方が、M2Office の持っている決まりと違っています。決まりが変わったかもしれないため、額は出しません。下のページで確かめてください。', help: helpFor(topic, i.question, i.facts, texts) };
      }
      Object.assign(out, pick(calc), calc.deadline ? { watch: calc.deadline } : {});
      if (held.missing.length > 0) out.notes.push(`根拠のページを、いま読めませんでした。2026 年 12 月 20 日に確かめた決まりで計算しています（${held.missing.join('、')}）`);
      if (calc.options.some((o) => o.tax === null && o.expense !== null) && company.taxStop) out.notes.push(`税額の増減は出せません。${company.taxStop}`);
      else if (calc.options.some((o) => o.tax !== null)) out.notes.push('税の増減は、年度の終わりまでの見込みの利益で計算した、今年の分です');
      if (calc.asks.length > 0) {
        // 聞く前に、同じことを扱った質疑応答事例があれば、それで答える（「蛍光灯を LED に替えた」など）
        const same = i.facts.length === 0 ? await this.near(llm, pages, i) : [];
        if (same.length > 0) {
          const r = await readTax(llm, { question: i.question, today: this.today(), company: texts, facts: [], given: '', needs: calc.asks.map((a) => a.label), pages: same, last: true }).catch(() => null);
          if (r?.sure) return this.finish(empty(topic), null, r, same, source, i, texts, c.table);
        }
        return { ...out, state: 'ask' };
      }
      if (!i.work.rest) return out;
    }
    // 計算の無い質問と、計算では答えられない残りの点は、ページから答える
    const urls = [...new Set([...i.work.pages, ...(calc?.rules ?? []).map((r) => RULE_QUOTES[r].url)])].slice(0, BK_TAX_LIMITS.pages);
    const [first, same] = await Promise.all([Promise.all(urls.map((u) => pages.page(u))), this.near(llm, pages, i)]);
    const read = [...first.filter((p): p is TaxPage => !!p), ...same.filter((p) => !urls.includes(p.url))];
    if (read.length === 0) {
      if (calc) { out.notes.push(`次の点は、根拠のページを読めず、確かめられませんでした: ${i.work.rest}`); return out; }
      return { ...out, state: 'unsure', conclusion: 'いまは確かめられません。根拠になる国税庁のページを読めませんでした。', help: helpFor(topic, i.question, i.facts, texts) };
    }
    const job = { question: i.question, today: this.today(), company: texts, facts: i.facts, given: calc?.conclusion ?? '', needs: [] };
    // 答えが空や途中で返ることがある。1 度だけ頼み直し、それでもだめなら、計算した答えは残す
    const ask = (last: boolean) => readTax(llm, { ...job, pages: read, last }).catch(() => readTax(llm, { ...job, pages: read, last }));
    let r: TaxReading;
    try { r = await ask(false); } catch (err) {
      if (!calc) throw err;
      out.notes.push(`次の点は、AI の答えを読めず、確かめられませんでした: ${i.work.rest}`);
      return out;
    }
    if (!r.found && r.more.length > 0) {
      // 答えのもとがページに無ければ、つながる先を 1 度だけ読み足す。会社の事実が足りないだけなら、読み足しても決まらない
      const extra = (await Promise.all(r.more.filter((u) => !read.some((p) => p.url === u)).map((u) => pages.page(u)))).filter((p): p is TaxPage => !!p);
      if (extra.length > 0) { read.push(...extra); r = await ask(true).catch(() => r); }
    }
    return this.finish(out, calc, r, read, source, i, texts, c.table);
  }

  /** 質問と同じことを扱った、国税庁の質疑応答事例（2 つまで）。無いか、読めなければ空。 */
  private async near(llm: LlmProvider, pages: TaxPages, i: { question: string; work: StoredTax['work'] }): Promise<TaxPage[]> {
    const { topic, area, pages: chosen } = i.work;
    const kind: TaxCategory = topic === 'stamp' ? 'inshi' : topic === 'withholding' ? 'gensen' : area ?? (chosen[0] ? taxCategory(chosen[0]) : null) ?? 'hojin';
    const titles = await pages.cases(kind);
    const urls = titles.length > 0 ? await pickCases(llm, i.question, titles).catch(() => []) : [];
    return (await Promise.all(urls.map((u) => pages.page(u)))).filter((p): p is TaxPage => !!p);
  }

  /** 読み取った答えを、答えの形にまとめる。 */
  private finish(out: BkTaxAnswer, calc: TaxCalc | null, r: TaxReading, read: TaxPage[], source: (p: TaxPage, quotes: string[]) => BkTaxSource, i: { question: string; facts: BkTaxFact[]; work: StoredTax['work'] }, texts: string[], table: TaxRateEntry[]): BkTaxAnswer {
    const { topic } = i.work;
    const add = read.flatMap((p) => { const quotes = r.quotes.filter((q) => q.url === p.url).map((q) => q.text); return quotes.length > 0 ? [source(p, quotes)] : []; });
    for (const s of add) { const same = out.sources.find((x) => x.url === s.url); if (same) same.quotes = [...new Set([...same.quotes, ...s.quotes])]; else out.sources.push(s); }
    const planned = /食品|食料品|軽減税率|弁当|惣菜|総菜/.test(i.question) ? table.filter((t) => t.category === 'food' && t.from > this.today()).map((t) => `食料品の消費税は、${t.from.replace(/-0?(\d+)-0?(\d+)/, ' 年 $1 月 $2 日')}から ${t.rate}% になる${t.planned ? '予定です（まだ法律ではありません）' : 'と決まっています'}`) : [];
    const base = { ...out, cases: [...out.cases, ...r.cases], todo: [...new Set([...out.todo, ...r.todo])], planned: [...out.planned, ...planned], dropped: r.dropped };
    if (calc) {
      if (r.sure) return { ...base, conclusion: `${out.conclusion}\n${r.conclusion}` };
      return { ...base, cases: out.cases, notes: [...out.notes, `次の点は、ページからは確かめきれませんでした: ${i.work.rest}`], help: helpFor(topic, i.question, i.facts, texts) };
    }
    if (r.sure) return base.conclusion ? base : { ...base, conclusion: r.conclusion };
    const rounds = i.facts.filter((f) => f.key.startsWith('free')).length;
    const asks = r.asks.filter((a) => !i.facts.some((f) => plainText(f.label) === plainText(a.label)));
    if (asks.length > 0 && rounds < BK_TAX_LIMITS.asks * 2) return { ...base, state: 'ask', conclusion: r.quotes.length > 0 ? r.conclusion : '', asks };
    return {
      ...base, state: 'unsure', sources: base.sources.length > 0 ? base.sources : read.map((p) => source(p, [])), help: helpFor(topic, i.question, i.facts, texts),
      conclusion: `国税庁のページだけでは、確かめきれませんでした。${r.quotes.length > 0 && r.conclusion ? `\n分かったところまで: ${r.conclusion}` : ''}`,
    };
  }

  /** 計算に使った決まりの文が、いまのページにあるかを確かめる。 */
  private async hold(pages: TaxPages, rules: RuleQuote[]): Promise<{ pages: { page: TaxPage; quotes: string[] }[]; missing: string[]; changed: boolean }> {
    const out: { page: TaxPage; quotes: string[] }[] = [];
    const missing = new Set<string>();
    let changed = false;
    for (const rule of [...new Set(rules)]) {
      const q = RULE_QUOTES[rule];
      const page = await pages.page(q.url);
      if (!page) { missing.add(q.url); continue; }
      const same = out.find((x) => x.page.url === q.url) ?? { page, quotes: [] };
      if (!out.includes(same)) out.push(same);
      if (pageHas(page, q.text)) same.quotes.push(q.text); else changed = true;
    }
    return { pages: out, missing: [...missing], changed };
  }

  /** 同じことを前に聞いていれば、その日と、変わったかどうかの言葉。 */
  private async earlier(tenantId: string, question: string, facts: BkTaxFact[], now: BkTaxAnswer): Promise<string> {
    const key = plainText(question);
    const old = (await this.deps.store.listTax(tenantId, 200)).find((r) => plainText(r.question) === key && r.answer.state === 'answer' && r.facts.length === facts.length);
    if (!old || now.state !== 'answer') return '';
    const day = new Date(Date.parse(old.askedAt) + JST).toISOString().slice(0, 10);
    const quotes = (a: BkTaxAnswer) => a.sources.map((s) => `${s.asOf}${s.quotes.map(plainText).sort().join('|')}`).sort().join('/');
    return quotes(old.answer) === quotes(now) ? `${day} にも、同じことを聞いています` : `${day} にも、同じことを聞いています。そのときと、根拠のページの文か、法令の時点が変わっています`;
  }
}

const pick = (c: TaxCalc): Partial<BkTaxAnswer> => ({ conclusion: c.conclusion, cases: c.cases, figures: c.figures, options: c.options, todo: c.todo, asks: c.asks.slice(0, BK_TAX_LIMITS.asks), planned: c.planned, notes: [...c.notes], slip: c.slip });
/** 画面に出す形（読み取った値を除く）。 */
function publicOf(r: StoredTax): BkTaxRecord { const { work: _work, ...rest } = r; return rest; }
const entryAmount = (e: BkEntry): number => e.lines.filter((l) => l.side === 'debit').reduce((n, l) => n + l.amount, 0);
/** 仕訳の言葉（日付・相手・摘要・額・科目）。 */
function entryText(e: BkEntry, accounts: BkAccount[]): string {
  const names = [...new Set(e.lines.filter((l) => l.side === 'debit').map((l) => accounts.find((a) => a.id === l.accountId)?.name ?? ''))].filter(Boolean);
  return `${e.date}、${[e.party, e.memo].filter(Boolean).join(' ')}、税込 ${yen(entryAmount(e))}、いまの科目は ${names.join('・')}`;
}
