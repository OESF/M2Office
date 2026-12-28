/**
 * @file 制度の見張りの見回り（仕様書 第59章、ADR-0178）。見る先を 1 つずつ読み、前と変わったところから制度の変更を見つけて並べる。
 *
 * 法律と政令は e-Gov の版の印で、AI を使わずに気づく。お知らせのページは、変わった行だけを AI が読み分ける。
 * AI が使えないときや読めなかったときは、見た印を進めず、次の回にもう一度読む（黙って見落とさないため）。
 * 法令の表は書き換えない。反映するのは、公式のページと見比べた運営者だけ。
 *
 * 見回りの終わりに、毎年変わる表の次の版を見に行き、直した版が入ったものを「対応した」にし、見つけた変更を仕分け、
 * 会社に知らせる文を下書きする（第59.12節）。
 */

import { randomUUID } from 'node:crypto';
import { LAW_ENTRY_TABLES, type LawArticleChange, type LawEntryTableId, type LawNextTable, type LawRun, type LawSourceState, type LawTableState, type LawWatchChange } from '@m2office/shared';
import { partsCiting, partsCitingArticles } from '../company-rules/citing.js';
import { BROKEN_CHAR, FetchError, type PageAccept, type PageFetcher } from '../competitors/fetcher.js';
import { pageLines, readHtml, type PageLine } from '../competitors/html.js';
import type { LawBook } from '../hr/law/types.js';
import { materialChars } from '../llm/material.js';
import { costJpy } from '../llm/models.js';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import { bulletinBlocked, draftBulletin, LAW_BULLETINS_PER_RUN, NoContentError, recordMaterial, wantsBulletin } from './bulletin.js';
import type { LawBulletinStore } from './bulletin-store.js';
import { feedLines, lineMark, publishedDay, readRevisions, type LawRevision } from './feeds.js';
import { handledBy, tableKey, type HandledLawChange } from './handled.js';
import { nextDues } from './next-tables.js';
import { buildLawTables, type LawTableWanted } from './official/build.js';
import type { LawTableStore } from './official/store.js';
import { officialGetter, readOfficialPage, type OfficialPage } from './page.js';
import { hollowText, pickLines, readChanges, type ReadChange } from './read.js';
import { amendmentDiff } from './revision-diff.js';
import { isOfficialUrl, LAW_SOURCES, type LawSource } from './sources.js';
import type { LawSourceRecord, LawWatchStore } from './store.js';
import { judgeLawText, LAW_TRIAGE_AUTO, triageOf, type LawVerdict } from './triage.js';

/** 初めて見るとき、何日前までの発表を新しいものとして扱うか（それより前は、もう見たことにする）。 */
export const LAW_FIRST_DAYS = 60;
/** 1 つの見る先で、1 回に中を読むページの上限。超えた分は次の回に読む。 */
export const LAW_PAGES_PER_SOURCE = 10;
/** 1 回の見回りで仕分ける件数の上限。残りは次の回に仕分ける。 */
export const LAW_TRIAGE_PER_RUN = 60;
/** 1 回の見回りで読み直す件数の上限。 */
const REREAD_PER_RUN = 20;
/** 見回りが下書きをやめたときの名前。人が「知らせない」としたものと分け、読み直した後に作り直せるようにする。 */
export const LAW_DROPPED_BY = 'M2Office（見直し）';
/** 覚えておく行の印の上限。 */
const SEEN_MAX = 8_000;

const dayMs = 86_400_000;
const jstDay = (now: Date) => new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);

/**
 * いちばん近い過去の、見回りの時刻（第59.3節「間隔」）。毎週月曜の 5 時（日本時間）。12 月と 3 月は平日の毎日。
 */
export function lastLawSlot(now: Date): Date {
  for (let i = 0; i < 8; i += 1) {
    const jst = new Date(now.getTime() + 9 * 3_600_000 - i * dayMs);
    const wd = jst.getUTCDay();
    const busy = jst.getUTCMonth() === 11 || jst.getUTCMonth() === 2;
    if (!(busy ? wd >= 1 && wd <= 5 : wd === 1)) continue;
    const slot = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate(), 5) - 9 * 3_600_000);
    if (slot <= now) return slot;
  }
  /* c8 ignore next */
  throw new Error('見回りの時刻を決められませんでした');
}

/** 見回りに使うもの。 */
export interface LawWatchDeps {
  store: LawWatchStore;
  fetcher: PageFetcher;
  /**
   * 運営の AI。使えなければ、わけを返す（鍵が無い・全体の上限に達した）。見る先ごとに呼ぶ
   */
  ai: () => Promise<{ llm: LlmProvider } | { reason: string }>;
  /** 本体の法令の表（次の版を見に行き、直した版が入ったかを見る）。無ければ、どちらもしない。 */
  book?: LawBook;
  /** 本体の法令の表の様子。 */
  tables?: (today: string) => Promise<LawTableState[]>;
  /** 画面から入れる給与の表の置き場（第59.12.5節）。無ければ、案を作らない。 */
  entries?: LawTableStore;
  /** 会社に知らせる文の置き場（第59.12.7節）。無ければ、下書きを作らない。 */
  bulletins?: LawBulletinStore;
  /** 「関わらない」と言い切れたものを、人が押さなくても片付けるか（既定は {@link LAW_TRIAGE_AUTO}）。 */
  autoClear?: boolean;
  /** 本体で直し終えた変更（自動テスト）。 */
  handled?: HandledLawChange[];
  logger?: Pick<Logger, 'info' | 'warn'>;
  sources?: LawSource[];
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

/** 制度の見張り。 */
export class LawWatch {
  private readonly official: ReturnType<typeof officialGetter>;
  private readonly list: LawSource[];
  private running: Promise<unknown> | null = null;

  constructor(private readonly deps: LawWatchDeps) {
    this.official = officialGetter(deps.fetcher);
    this.list = deps.sources ?? LAW_SOURCES;
  }

  private now() { return this.deps.now?.() ?? new Date(); }
  private async pause() {
    if (this.deps.fetcher.delayMs > 0) await (this.deps.sleep ?? ((ms) => new Promise<void>((r) => { setTimeout(r, ms); })))(this.deps.fetcher.delayMs);
  }

  /** 決まった時刻を過ぎていて、まだ見ていなければ見回る。 @returns 見回ったか */
  async runIfDue(): Promise<boolean> {
    const last = await this.deps.store.lastRun('schedule');
    if (last && Date.parse(last.startedAt) >= lastLawSlot(this.now()).getTime()) return false;
    return (await this.run('schedule', '')) !== null;
  }

  /**
   * 見回りを始め、終わりを待たない（画面の「今すぐ見る」）。
   *
   * @returns 始められたか（ほかの見回りが動いていれば `false`）
   */
  async start(by: string): Promise<boolean> {
    const id = await this.deps.store.startRun('manual', by, this.now());
    if (!id) return false;
    this.running = this.runWith(id).catch((err) => this.deps.logger?.warn('制度の見回りで例外が発生しました', { err }));
    return true;
  }

  /** 始めた見回りの終わりを待つ（自動テスト）。 */
  async settled(): Promise<void> { await this.running; }

  /** 見回る。 @returns 結果。ほかの見回りが動いていれば `null` */
  async run(trigger: LawRun['trigger'], by: string): Promise<{ read: number; failed: number; found: number; costJpy: number } | null> {
    const id = await this.deps.store.startRun(trigger, by, this.now());
    return id ? this.runWith(id) : null;
  }

  private async runWith(runId: string) {
    const ctx = newContext(jstDay(this.now()));
    try {
      const records = new Map((await this.deps.store.sources()).map((r) => [r.id, r]));
      const revisions: { source: LawSource; list: LawRevision[] }[] = [];
      for (const source of this.list) {
        const prev = records.get(source.id) ?? null;
        const at = this.now().toISOString();
        try {
          const next = source.mode === 'egov' ? await this.readLaw(source, prev, revisions, ctx) : await this.readPage(source, prev, ctx);
          ctx.read += 1;
          await this.deps.store.saveSource({ id: source.id, lastRunAt: at, lastOkAt: at, fails: 0, error: '', ...next });
        } catch (err) {
          ctx.failed += 1;
          const error = (err instanceof Error ? err.message : String(err)).slice(0, 200);
          this.deps.logger?.warn('制度の見る先を読めませんでした', { source: source.id, error });
          // 見た印は進めない（次の回にもう一度読む）
          await this.deps.store.saveSource({ ...(prev ?? { id: source.id, lastOkAt: null, seen: [], pending: [], note: '', fails: 0 }), lastRunAt: at, fails: (prev?.fails ?? 0) + 1, error });
        }
        await this.pause();
      }
      await this.recordLaws(revisions, ctx);
      await this.checkNextTables(ctx);
      await this.buildEntries(ctx);
      await this.settle();
      await this.reread(ctx);
      await this.triage(ctx);
      await this.draftBulletins(ctx);
    } finally {
      await this.deps.store.finishRun(runId, { read: ctx.read, failed: ctx.failed, found: ctx.found, skipped: ctx.skipped.slice(0, 200), tokens: ctx.tokens, costJpy: Math.round(ctx.costJpy * 10_000) / 10_000 });
    }
    this.deps.logger?.info('制度の見回りを終えました', { read: ctx.read, failed: ctx.failed, found: ctx.found, costJpy: ctx.costJpy });
    return { read: ctx.read, failed: ctx.failed, found: ctx.found, costJpy: ctx.costJpy };
  }

  /** 読んでよければ読む。読めなければ例外。 */
  private async get(url: string, accept: PageAccept) {
    return this.official.get(url, accept);
  }

  /** 法令の版を見る。初めてのときは、最近公布されたものだけを新しいものとする。 */
  private async readLaw(source: LawSource, prev: LawSourceRecord | null, out: { source: LawSource; list: LawRevision[] }[], ctx: RunContext) {
    const all = readRevisions((await this.get(source.url, 'data')).text);
    ctx.laws.push({ source, all });
    const seen = new Set(prev?.seen ?? []);
    const floor = addDays(ctx.today, -LAW_FIRST_DAYS);
    const fresh = all.filter((r) => (seen.size > 0 ? !seen.has(r.id) : !!r.promulgatedOn && r.promulgatedOn >= floor));
    if (fresh.length) out.push({ source, list: fresh });
    return { seen: all.map((r) => r.id), pending: [], note: '' };
  }

  /** 見つけた法令の版を、改正する法律ごとに 1 件にまとめて残す。 */
  private async recordLaws(found: { source: LawSource; list: LawRevision[] }[], ctx: RunContext) {
    const groups = new Map<string, { source: LawSource; rev: LawRevision }[]>();
    for (const f of found) for (const rev of f.list) groups.set(rev.amendId || rev.id, [...(groups.get(rev.amendId || rev.id) ?? []), { source: f.source, rev }]);
    for (const [amend, list] of groups) {
      const first = list[0]!;
      const laws = [...new Set(list.map((x) => x.source.label))];
      // 施行日ごとに、変わる法令をまとめる
      const byDay = new Map<string, Set<string>>();
      for (const x of list) byDay.set(x.rev.enforcedOn ?? '', (byDay.get(x.rev.enforcedOn ?? '') ?? new Set()).add(x.source.label));
      const days = [...byDay].sort(([a], [b]) => (a || '9').localeCompare(b || '9'));
      const boundary = days.map(([d, names]) => `${d || '施行日は未定'}: ${[...names].join('・')}`).join(' ／ ');
      const from = days.map(([d]) => d).find(Boolean) ?? null;
      const r = await this.deps.store.addChange({
        id: randomUUID(), dedupeKey: `egov:${amend}`, sourceId: first.source.id, kind: 'law',
        title: [first.rev.amendNum, first.rev.amendTitle].filter(Boolean).join(' ') || first.source.label,
        what: `${laws.join('・')}が改正されました`, quote: '', url: first.source.open ?? first.source.url, publishedOn: first.rev.promulgatedOn,
        stage: from && from <= ctx.today ? 'effective' : 'promulgated', from, to: null, boundary: boundary.slice(0, 1_000), audience: '', areas: [], taxRows: [], unverified: [],
      });
      if (r.added) ctx.found += 1;
      // 前に見つけた法律の、別の法令や施行日の分
      else for (const x of list) await this.deps.store.addAlso(r.id, { title: `${x.source.label}（施行 ${x.rev.enforcedOn ?? '未定'}）`, url: x.source.open ?? x.source.url });
    }
  }

  /** お知らせのページか新着を見て、変わった行を読み分ける。 */
  private async readPage(source: LawSource, prev: LawSourceRecord | null, ctx: RunContext) {
    const res = await this.get(source.url, source.mode === 'feed' ? 'data' : 'html');
    const lines = source.mode === 'feed' ? feedLines(res.text) : pageLines(res.text, res.url);
    if (lines.length < 3) throw new FetchError('読める行がありません（ページの作りが変わったおそれがあります）');
    const marks = lines.map((l) => lineMark(l.text));
    const seen = new Set(prev?.seen ?? []);
    const floor = addDays(ctx.today, -LAW_FIRST_DAYS);
    const mended = await this.mend(source, lines, res.url, ctx);
    const taken = new Set<string>();
    const fresh = lines.filter((l, i) => {
      const mark = marks[i]!;
      if (taken.has(mark) || l.text.length < 6 || mended.has(l.url ?? '')) return false;
      taken.add(mark);
      if (seen.size > 0) return !seen.has(mark);
      // 初めてのときは、最近の日付の付いた行だけ
      const d = publishedDay(l.text, ctx.today);
      return !!d && d >= floor;
    }).filter((l) => !source.words || source.words.test(l.text));
    const keep = (left: PageLine[], note: string) => {
      const later = new Set(left.map((l) => lineMark(l.text)));
      const all = [...new Set([...marks, ...seen])].filter((m) => !later.has(m)).slice(0, SEEN_MAX);
      return { seen: all, pending: left.slice(0, 50).map((l) => ({ text: l.text.slice(0, 300), url: l.url })), note };
    };
    if (fresh.length === 0) return keep([], '');
    const ai = await this.deps.ai();
    if ('reason' in ai) return keep(fresh, ai.reason);
    const llm = metered(ai.llm, ctx);
    let picked: number[];
    try {
      picked = await pickLines(llm, source.label, fresh);
    } catch (err) {
      return keep(fresh, `AI で読み分けられませんでした（${message(err)}）`);
    }
    for (const [i, l] of fresh.entries()) if (!picked.includes(i)) ctx.skipped.push({ text: l.text.slice(0, 200), url: l.url });
    const left: PageLine[] = [];
    let note = '';
    let pages = 0;
    // リンクの無い行は、この見る先のページの中の変わったところなので、まとめて 1 回で読む
    const targetOf = (l: PageLine) => (l.url && l.url !== res.url ? l.url : null);
    const own = picked.map((i) => fresh[i]!).filter((l) => !targetOf(l));
    const jobs = [...picked.map((i) => fresh[i]!).filter(targetOf).map((l) => [l]), ...(own.length ? [own] : [])];
    for (const group of jobs) {
      const line = group[0]!;
      // 同じページを 1 回の見回りで 2 度読まない（新着とトップの両方に出るため）
      const target = targetOf(line);
      const key = target ?? `${source.id}#own`;
      if (ctx.done.has(key)) continue;
      if (pages >= LAW_PAGES_PER_SOURCE) { left.push(...group); note = `1 回に読むページの上限（${LAW_PAGES_PER_SOURCE}）を超えたので、残りは次の回に読みます`; continue; }
      pages += 1;
      let page: OpenedPage;
      try {
        page = target ? await this.openPage(target, line) : { title: source.label, url: source.open ?? res.url, headline: group.map((l) => l.text).join(' ／ '), text: lines.map((l) => l.text).join('\n'), whole: true, missed: [] };
      } catch (err) {
        ctx.done.add(key);
        await this.addUnread(source, line, target ?? res.url, message(err), ctx);
        continue;
      }
      try {
        ctx.texts.set(page.url, page);
        await this.record(source.id, line, page, llm, ctx);
        // 読めた所だけで「関係がない」とせず、残りを人に見せる
        if (!page.whole) await this.addUnread(source, line, page.url, page.missed.length ? `付いている資料を読めませんでした: ${page.missed.join('・')}`.slice(0, 200) : '読めていないページか資料があります', ctx);
        ctx.done.add(key);
      } catch (err) {
        left.push(...group);
        note = `AI で読めなかったページがあります（${message(err)}）`;
      }
    }
    return keep(left, note);
  }

  /**
   * 文字化けしたまま残った記録を、正しく読めた行で直す（第59.7節）。
   *
   * 化けたのは一覧のページの文だけなので、リンクの先を読んだ中身は正しい。題名だけを直し、同じ先を読み直さない。
   * 一覧のページの文そのものから取り出した変更は当てにならないので片付け、正しい行から読み直す。
   *
   * @returns この回に題名を直した先
   */
  private async mend(source: LawSource, lines: PageLine[], here: string, ctx: RunContext): Promise<Set<string>> {
    const broken = (s: string | undefined) => !!s?.includes(BROKEN_CHAR);
    const { store, bulletins } = this.deps;
    const rows = await store.changes(1_000);
    const own = new Set([here, source.url, source.open]);
    for (const c of rows) {
      if (c.status !== 'open' || c.sourceId !== source.id || !own.has(c.url) || c.kind === 'unread' || ![c.what, c.quote, c.triage?.quote].some(broken)) continue;
      await store.setStatus(c.id, 'auto', '文字化けした文から読み取ったものでした。正しく読めた文で読み直します', 'M2Office');
      await this.dropDraft(c.id);
    }
    const urls = new Set([
      ...rows.flatMap((c) => [c, ...c.also]).filter((x) => broken(x.title)).map((x) => x.url),
      ...((await bulletins?.list()) ?? []).filter((b) => broken(b.source.title)).map((b) => b.source.url),
    ]);
    for (const l of lines) {
      if (!l.url || !urls.has(l.url) || ctx.mended.has(l.url) || broken(l.text)) continue;
      await store.retitle(l.url, l.text.slice(0, 300));
      await bulletins?.retitle(l.url, l.text.slice(0, 200));
      ctx.mended.add(l.url);
    }
    return ctx.mended;
  }

  /** 公式のページを開く。PDF は文字にして読む（会社のファイルを読むのと同じ部品）。 */
  private async openPage(url: string, line: PageLine): Promise<OpenedPage> {
    await this.pause();
    return { ...(await readOfficialPage(url, line.text, (u, accept) => this.get(u, accept))), headline: line.text };
  }

  /** 前に見つけた変更（同じものを 2 度並べないために、AI に見せる）。 */
  private async known(except = '') {
    return (await this.deps.store.changes(60)).filter((c) => c.kind !== 'unread' && c.id !== except && !(c.quote && hollowText(c.quote))).map((c, i) => ({ key: `k${i + 1}`, id: c.id, what: `${c.what}${c.from ? `（${c.from} から）` : ''}` }));
  }

  /** 変更のページを開く。同じ見回りの中では 1 度だけ読む。 */
  private async pageOf(c: Pick<LawWatchChange, 'url' | 'title'>, ctx: RunContext): Promise<OpenedPage> {
    const page = ctx.texts.get(c.url) ?? await this.openPage(c.url, { text: c.title, url: c.url });
    ctx.texts.set(c.url, page);
    return page;
  }

  /** 1 ページの変更を取り出して残す。 @returns 取り出した変更の数（前に見つけたものを含む） */
  private async record(sourceId: string, line: PageLine, page: OpenedPage, llm: LlmProvider, ctx: RunContext): Promise<number> {
    const known = await this.known();
    const changes = await readChanges(llm, page, known.map((k) => ({ id: k.key, what: k.what })), ctx.today);
    if (changes.length === 0) ctx.skipped.push({ text: line.text.slice(0, 200), url: page.url });
    for (const c of changes) {
      const same = c.sameAs ? known.find((k) => k.key === c.sameAs) : undefined;
      if (same) { await this.deps.store.addAlso(same.id, { title: page.title.slice(0, 200), url: page.url }); continue; }
      await this.addRead(sourceId, publishedDay(line.text, ctx.today), page, c, ctx);
    }
    return changes.length;
  }

  /** 中を読めなかったページも、題名と URL を残す（人が開いて確かめる）。 */
  private async addUnread(source: LawSource, line: PageLine, url: string, why: string, ctx: RunContext) {
    const r = await this.deps.store.addChange({
      id: randomUUID(), dedupeKey: `unread:${url}:${lineMark(line.text)}`, sourceId: source.id, kind: 'unread', title: line.text.slice(0, 300), what: `中を読んでいません（${why}）。公式のページを開いて確かめてください。`,
      quote: '', url, publishedOn: publishedDay(line.text, ctx.today), stage: null, from: null, to: null, boundary: '', audience: '', areas: [], taxRows: [], unverified: [],
    });
    if (r.added) ctx.found += 1;
  }

  /** 毎年変わる表の、次の版が公開されたかを見に行く（第59.12.4節）。見つけたら、変更として 1 度だけ並べる。 */
  private async checkNextTables(ctx: RunContext) {
    if (!this.deps.book) return;
    const records = new Map((await this.deps.store.sources()).map((r) => [r.id, r]));
    const pages = new Map<string, { text: string | null; error: string }>();
    for (const t of nextDues(this.deps.book, ctx.today)) {
      const id = nextId(t.id, t.dueOn);
      const prev = records.get(id);
      if (prev?.note === 'found') continue;
      let page = pages.get(t.url);
      if (!page) {
        await this.pause();
        page = await this.readNext(t.url);
        pages.set(t.url, page);
      }
      const at = this.now().toISOString();
      const hit = page.text === null ? null : t.match(page.text);
      await this.deps.store.saveSource({
        id, lastRunAt: at, lastOkAt: page.error ? prev?.lastOkAt ?? null : at, fails: page.error ? (prev?.fails ?? 0) + 1 : 0, error: page.error, seen: [], pending: [], note: page.error ? '' : hit ? 'found' : 'missing',
      });
      if (!hit) continue;
      const r = await this.deps.store.addChange({
        id: randomUUID(), dedupeKey: tableKey(t.id, t.dueOn), sourceId: id, kind: 'numbers', title: `${t.label}の次の版`, what: `${t.label}の次の版（${t.dueOn} から）が公開されています`, quote: hit, url: t.url,
        publishedOn: null, stage: null, from: t.dueOn, to: null, boundary: '', audience: '', areas: t.areas, taxRows: [], unverified: [],
      });
      if (r.added) ctx.found += 1;
    }
  }

  /**
   * 公開された給与の表の案を作る（第59.12.5節）。入れるまでは毎回作り直す（公式のファイルが直されることがあるため）。
   *
   * @remarks 案を作れなくても、見回りのほかの仕事は続ける。わけは案に残り、画面に出る
   */
  private async buildEntries(ctx: RunContext) {
    const { book, entries } = this.deps;
    if (!book || !entries) return;
    try {
      const found = new Set((await this.deps.store.sources()).filter((r) => r.note === 'found').map((r) => r.id));
      const dues = nextDues(book, ctx.today).filter((t) => t.id in LAW_ENTRY_TABLES);
      await entries.pruneDrafts(dues.map((t) => `${t.id}:${t.dueOn}`));
      const entered = new Set((await entries.entries()).filter((e) => e.state === 'waiting' || e.state === 'active').map((e) => nextId(e.table, e.effectiveOn)));
      const wanted = dues.filter((t) => found.has(nextId(t.id, t.dueOn)) && !entered.has(nextId(t.id, t.dueOn)));
      if (wanted.length === 0) return;
      const built = await buildLawTables(wanted.map((t): LawTableWanted => ({ id: t.id as LawEntryTableId, dueOn: t.dueOn, url: t.url })), book, {
        page: async (url) => { await this.pause(); const res = await this.get(url, 'html'); return { url: res.url, html: res.text }; },
        file: async (url, kind) => {
          if (!isOfficialUrl(url)) throw new FetchError('公式のサイトの外のファイルです');
          await this.pause();
          const { bytes } = await this.get(url, kind);
          if (!bytes?.length) throw new FetchError('ファイルの中身がありません');
          return bytes;
        },
      });
      for (const b of built) await entries.saveDraft(b, this.now());
    } catch (err) {
      this.deps.logger?.warn('給与の表の案を作れませんでした（次の回にもう一度作ります）', { error: message(err) });
    }
  }

  /** 次の版の置き場を読む。無いページ（404 と、案内のページへの転送）は、読めたが見つからないものとする。 */
  private async readNext(url: string): Promise<{ text: string | null; error: string }> {
    try {
      if (!(await this.official.robots.allows(url))) return { text: null, error: 'robots.txt で読むことが断られています' };
      const res = await this.deps.fetcher.get(url, 'html');
      if (res.status === 404 || res.status === 410) return { text: null, error: '' };
      if (res.status !== 200) return { text: null, error: `読めませんでした（${res.status}）` };
      if (!isOfficialUrl(res.url)) return { text: null, error: '公式のサイトの外へ転送されました' };
      return { text: `${readHtml(res.text, res.url).title}\n${pageLines(res.text, res.url).map((l) => l.text).join('\n')}`, error: '' };
    } catch (err) {
      return { text: null, error: message(err) };
    }
  }

  /** 次の版の様子（画面と知らせ）。 */
  async nextTables(): Promise<LawNextTable[]> {
    if (!this.deps.book) return [];
    const records = new Map((await this.deps.store.sources()).map((r) => [r.id, r]));
    return nextDues(this.deps.book, jstDay(this.now())).map((t) => {
      const r = records.get(nextId(t.id, t.dueOn));
      return { id: t.id, label: t.label, dueOn: t.dueOn, state: !r ? 'unchecked' : r.error ? 'unreadable' : r.note === 'found' ? 'found' : 'missing', url: t.url, checkedAt: r?.lastRunAt ?? null, error: r?.error ?? '' };
    });
  }

  /**
   * 直した版がもう入っている変更を「対応した」にする（第59.12.3節）。見回りの終わりと、サーバーが動き始めたときに呼ぶ。
   *
   * @returns 替えた数
   */
  async settle(): Promise<number> {
    const tables = (await this.deps.tables?.(jstDay(this.now()))) ?? [];
    let n = 0;
    for (const c of await this.deps.store.waiting()) {
      const note = handledBy(c, tables, this.deps.handled);
      if (note && (await this.deps.store.setStatus(c.id, 'done', note, 'M2Office'))) n += 1;
    }
    return n;
  }

  /**
   * 通達の表紙だけを読んで見つけた変更を、付いている資料まで読み直す（第59.4節）。人が確かめる前のものだけ。
   *
   * 中身を読み取れなければ、わけを残し、もう読み直さない。どちらでも、人が直していない下書きはやめる（作れるものは、この回の終わりに作り直す）。
   */
  private async reread(ctx: RunContext) {
    const { store } = this.deps;
    const rows = (await store.waiting()).filter((c) => c.status === 'open' && !c.sourceId.startsWith('next:') && (c.kind === 'notice' || c.kind === 'numbers' || c.kind === 'build') && !c.tellNote && c.quote && hollowText(c.quote));
    for (const c of rows.slice(0, REREAD_PER_RUN)) {
      const ai = await this.deps.ai();
      if ('reason' in ai) return;
      try {
        const page = await this.pageOf(c, ctx);
        if (page.missed.length) throw new FetchError(`付いている資料を読めませんでした: ${page.missed.join('・')}`);
        const known = await this.known(c.id);
        const found = await readChanges(metered(ai.llm, ctx), page, known.map((k) => ({ id: k.key, what: k.what })), ctx.today);
        const same = found.flatMap((x) => known.find((k) => k.key === x.sameAs) ?? []);
        for (const k of same) await store.addAlso(k.id, { title: page.title.slice(0, 200), url: page.url });
        const [first, ...rest] = found.filter((x) => !x.sameAs);
        if (!first && same.length) await store.setStatus(c.id, 'auto', `読み直したところ、もう並んでいる変更と同じでした（${same[0]!.what}）`.slice(0, 300), 'AI');
        else if (first) {
          await store.rewriteChange(c.id, first);
          for (const x of rest) await this.addRead(c.sourceId, c.publishedOn, page, x, ctx);
        } else await store.saveTellNote(c.id, new NoContentError().message);
        await this.dropDraft(c.id);
      } catch (err) {
        this.deps.logger?.warn('制度の変更を読み直せませんでした（次の回にもう一度読みます）', { id: c.id, error: message(err) });
      }
    }
  }

  /** 人が直していない下書きをやめる。 */
  private async dropDraft(changeId: string) {
    const b = (await this.deps.bulletins?.list())?.find((x) => x.changeId === changeId && x.state === 'draft' && x.updatedAt === x.draftedAt);
    if (b) await this.deps.bulletins!.dismiss(b.id, LAW_DROPPED_BY);
  }

  /** 読み取った変更 1 つを残す。 */
  private async addRead(sourceId: string, publishedOn: string | null, page: OpenedPage, c: ReadChange, ctx: RunContext) {
    const r = await this.deps.store.addChange({
      id: randomUUID(), dedupeKey: `page:${page.url}:${lineMark(c.quote || c.what)}`, sourceId, kind: c.kind, title: page.title.slice(0, 300), what: c.what, quote: c.quote, url: page.url,
      publishedOn, stage: c.stage, from: c.from, to: c.to, boundary: c.boundary, audience: c.audience, areas: c.areas, taxRows: c.taxRows, unverified: c.unverified,
    });
    if (r.added) ctx.found += 1;
  }

  /** まだ見立てていない変更を、本文を読んで仕分ける（第59.12.2節）。読めなければ見立てを残さず、次の回にもう一度読む。 */
  private async triage(ctx: RunContext) {
    const rows = (await this.deps.store.waiting()).filter((c) => c.status === 'open' && !c.triage && !c.sourceId.startsWith('next:'));
    for (const c of rows.slice(0, LAW_TRIAGE_PER_RUN)) {
      const ai = await this.deps.ai();
      if ('reason' in ai) return;
      const llm = metered(ai.llm, ctx);
      try {
        let articles: LawArticleChange[] = [];
        let verdict: LawVerdict;
        let cited = 0;
        if (c.kind === 'law') {
          const law = await amendmentDiff(ctx.laws.map((l) => ({ law: l.source.label, all: l.all })), c.dedupeKey.replace(/^egov:/, ''), async (url) => { await this.pause(); return (await this.get(url, 'law')).text; });
          if (!law) continue;
          if (law.articles.length === 0) {
            // 目次や様式の画像だけの改正など。比べ直しても変わらないので、見立ては付けずに人へ残す
            await this.deps.store.saveTriage(c.id, { verdict: 'unsure', why: '改正の前と後の本文を比べましたが、変わった条を見つけられませんでした', quote: '', areas: [], articles: [], readAll: false, clear: false, hold: '' });
            continue;
          }
          articles = law.articles;
          cited = law.whole ? partsCitingArticles(articles).length : partsCiting(c).length;
          verdict = await judgeLawText(llm, c, law.text, law.whole);
        } else if (c.kind !== 'unread') {
          const page = await this.pageOf(c, ctx);
          if (page.missed.length) throw new FetchError(`付いている資料を読めませんでした: ${page.missed.join('・')}`);
          verdict = await judgeLawText(llm, c, page.text, page.whole);
        } else {
          // 前に中を読めなかったもの。PDF は読めるようになったので、読んで変更に分ける
          const page = await this.openPage(c.url, { text: c.title, url: c.url });
          const n = await this.record(c.sourceId, { text: c.title, url: c.url }, page, llm, ctx);
          if (n > 0 && page.whole) { await this.deps.store.setStatus(c.id, 'auto', `中を読み、変更 ${n} 件に分けました`, 'AI'); continue; }
          verdict = await judgeLawText(llm, c, page.text, page.whole && page.text.length <= materialChars(llm));
        }
        const t = triageOf(c, verdict, articles, cited);
        await this.deps.store.saveTriage(c.id, t);
        if (t.verdict === 'unrelated') await this.dropDraft(c.id);
        if (t.clear && (this.deps.autoClear ?? LAW_TRIAGE_AUTO)) await this.deps.store.setStatus(c.id, 'auto', t.why, 'AI');
      } catch (err) {
        this.deps.logger?.warn('制度の変更を仕分けられませんでした（次の回にもう一度読みます）', { id: c.id, error: message(err) });
      }
    }
  }

  /** 決まった変更のうち、まだ文の無いものを下書きする（第59.12.7節）。作れなければ、次の回にもう一度作る。 */
  private async draftBulletins(ctx: RunContext) {
    const { bulletins, store } = this.deps;
    if (!bulletins) return;
    // 知らせないことにしたものと、取り下げたものも、見回りは作り直さない
    const had = new Set((await bulletins.list()).filter((b) => b.closedBy !== LAW_DROPPED_BY).map((b) => b.changeId));
    const rows = (await store.changes(1_000)).filter((c) => !had.has(c.id) && wantsBulletin(c, ctx.today));
    for (const c of rows.slice(0, LAW_BULLETINS_PER_RUN)) {
      const ai = await this.deps.ai();
      if ('reason' in ai) return;
      try {
        await this.draftOne(c, metered(ai.llm, ctx), bulletins, ctx);
      } catch (err) {
        if (err instanceof NoContentError) { await store.saveTellNote(c.id, err.message); continue; }
        this.deps.logger?.warn('会社に知らせる文を下書きできませんでした（次の回にもう一度作ります）', { id: c.id, error: message(err) });
      }
    }
  }

  private async draftOne(c: LawWatchChange, llm: LlmProvider, bulletins: LawBulletinStore, ctx: RunContext): Promise<string | null> {
    const entry = c.sourceId.startsWith('next:') ? (await this.deps.entries?.entries() ?? []).find((e) => e.state === 'active' && nextId(e.table, e.effectiveOn) === c.sourceId) ?? null : null;
    // 法令の本文は長く、画面で作るページなので、前に比べた結果を使う。入れた表は、前の版との違いを使う
    const page = c.kind === 'law' || entry ? null : await this.pageOf(c, ctx);
    const m = { title: page?.title || c.title, url: page?.url ?? c.url, text: page?.text ?? recordMaterial(c, entry), official: !!page, others: page ? (await this.deps.store.changes(1_000)).filter((x) => x.id !== c.id && x.url === c.url && wantsBulletin(x, ctx.today)).map((x) => x.what) : [] };
    const { unverified, basis, ...text } = await draftBulletin(llm, c, m, ctx.today).catch((err: unknown) => {
      // 付いている資料を読めなかっただけなら、わけを残さず、次の回にもう一度読む
      throw err instanceof NoContentError && page?.missed.length ? new FetchError(`付いている資料を読めませんでした: ${page.missed.join('・')}`) : err;
    });
    if (c.tellNote) await this.deps.store.saveTellNote(c.id, '');
    return bulletins.add({ ...text, unverified, changeId: c.id, material: m.text, source: { title: m.title.slice(0, 200), url: m.url, quote: (basis || c.quote || c.triage?.quote || '').slice(0, 400), checkedOn: ctx.today } });
  }

  /**
   * 運営者が押したときに、1 件を下書きする（「法令の改正」など、見回りが作らないものも作れる）。
   *
   * @returns 下書きの番号。作れなければ、そのわけ
   */
  async draftFor(changeId: string): Promise<{ id: string } | { error: string }> {
    const { bulletins, store } = this.deps;
    const c = await store.change(changeId);
    if (!bulletins || !c) return { error: '見つかりません' };
    const blocked = bulletinBlocked(c);
    if (blocked) return { error: blocked };
    const ai = await this.deps.ai();
    if ('reason' in ai) return { error: ai.reason.replace(/、?読み分けられません/, '、文を作れません') };
    const ctx = newContext(jstDay(this.now()));
    try {
      const id = await this.draftOne(c, metered(ai.llm, ctx), bulletins, ctx);
      return id ? { id } : { error: 'この変更の文は、もうあります' };
    } catch (err) {
      return { error: `文を作れませんでした（${message(err)}）` };
    } finally {
      if (ctx.tokens) await store.addCost(ctx.tokens, ctx.costJpy);
    }
  }

  /** 見る先の様子（画面）。続けて読めないものを先に並べる。 */
  async sourceStates(): Promise<LawSourceState[]> {
    return lawSourceStates(await this.deps.store.sources(), this.list);
  }
}

/** 見る先ごとの様子。続けて読めないものを先に並べる。 */
export function lawSourceStates(rows: LawSourceRecord[], list: LawSource[] = LAW_SOURCES): LawSourceState[] {
  const records = new Map(rows.map((r) => [r.id, r]));
  return list.map((s) => {
    const r = records.get(s.id);
    return { id: s.id, label: s.label, field: s.field, url: s.open ?? s.url, lastOkAt: r?.lastOkAt ?? null, fails: r?.fails ?? 0, error: r?.error ?? '', pending: r?.pending ?? [], note: r?.note ?? '' };
  }).sort((a, b) => b.fails - a.fails);
}

/** 1 回の見回りの間に数えるもの。 */
interface RunContext {
  today: string;
  read: number;
  failed: number;
  found: number;
  skipped: { text: string; url: string | null }[];
  tokens: number;
  costJpy: number;
  /** この回にもう読んだページ。 */
  done: Set<string>;
  /** この回に、化けた題名を直した先（中身は前に読めているので、読み直さない）。 */
  mended: Set<string>;
  /** この回に見た、法令の版の一覧（新しい順）。改正の前と後を比べるため。 */
  laws: { source: LawSource; all: LawRevision[] }[];
  /** この回に開いたページの文（仕分けで読み直さないため）。 */
  texts: Map<string, OpenedPage>;
}

/** 開いたページ。 */
interface OpenedPage extends OfficialPage {
  /** 見つけた所の見出し。 */
  headline: string;
}

const newContext = (today: string): RunContext => ({ today, read: 0, failed: 0, found: 0, skipped: [], tokens: 0, costJpy: 0, done: new Set(), mended: new Set(), laws: [], texts: new Map() });

/** 次の版の様子を残す行の番号（見る先の記録と同じ表に置く）。見つけた変更の `sourceId` にもなる。 */
export const nextId = (id: string, dueOn: string) => `next:${id}:${dueOn}`;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 120);

/** 使った量を数えながら答えさせる。 */
function metered(llm: LlmProvider, ctx: RunContext): LlmProvider {
  return {
    name: llm.name,
    complete: async (req) => {
      const res = await llm.complete(req);
      ctx.tokens += res.tokensUsed;
      ctx.costJpy += costJpy(res.model ?? '', res.inputTokens ?? res.tokensUsed, res.outputTokens ?? 0);
      return res;
    },
  };
}
