/**
 * @file 制度の見張りの見回り（仕様書 第59章、ADR-0178）。見る先を 1 つずつ読み、前と変わったところから制度の変更を見つけて並べる。
 *
 * 法律と政令は e-Gov の版の印で、AI を使わずに気づく。お知らせのページは、変わった行だけを AI が読み分ける。
 * AI が使えないときや読めなかったときは、見た印を進めず、次の回にもう一度読む（黙って見落とさないため）。
 * 法令の表は書き換えない。反映するのは、公式のページと見比べた運営者だけ。
 */

import { randomUUID } from 'node:crypto';
import { type LawRun, type LawSourceState, type LawTableState, type LawWatchChange } from '@m2office/shared';
import { FetchError, type PageFetcher } from '../competitors/fetcher.js';
import { pageLines, readHtml, type PageLine } from '../competitors/html.js';
import { RobotsCache } from '../competitors/robots.js';
import { costJpy } from '../llm/models.js';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import { feedLines, lineMark, publishedDay, readRevisions, type LawRevision } from './feeds.js';
import { pickLines, readChanges } from './read.js';
import { isOfficialUrl, LAW_SOURCES, type LawSource } from './sources.js';
import type { LawSourceRecord, LawWatchStore } from './store.js';

/** 初めて見るとき、何日前までの発表を新しいものとして扱うか（それより前は、もう見たことにする）。 */
export const LAW_FIRST_DAYS = 60;
/** 1 つの見る先で、1 回に中を読むページの上限。超えた分は次の回に読む。 */
export const LAW_PAGES_PER_SOURCE = 10;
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
  logger?: Pick<Logger, 'info' | 'warn'>;
  sources?: LawSource[];
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

/** 制度の見張り。 */
export class LawWatch {
  private readonly robots: RobotsCache;
  private readonly list: LawSource[];
  private running: Promise<unknown> | null = null;

  constructor(private readonly deps: LawWatchDeps) {
    this.robots = new RobotsCache(deps.fetcher, Date.now, { htmlMeansNone: true });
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
    const ctx: RunContext = { today: jstDay(this.now()), read: 0, failed: 0, found: 0, skipped: [], tokens: 0, costJpy: 0, done: new Set() };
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
    } finally {
      await this.deps.store.finishRun(runId, { read: ctx.read, failed: ctx.failed, found: ctx.found, skipped: ctx.skipped.slice(0, 200), tokens: ctx.tokens, costJpy: Math.round(ctx.costJpy * 10_000) / 10_000 });
    }
    this.deps.logger?.info('制度の見回りを終えました', { read: ctx.read, failed: ctx.failed, found: ctx.found, costJpy: ctx.costJpy });
    return { read: ctx.read, failed: ctx.failed, found: ctx.found, costJpy: ctx.costJpy };
  }

  /** 読んでよければ読む。読めなければ例外。 */
  private async get(url: string, accept: 'html' | 'data') {
    if (!(await this.robots.allows(url))) throw new FetchError('robots.txt で読むことが断られています');
    const res = await this.deps.fetcher.get(url, accept);
    if (res.status !== 200) throw new FetchError(`読めませんでした（${res.status}）`);
    if (!isOfficialUrl(res.url)) throw new FetchError('公式のサイトの外へ転送されました');
    return res;
  }

  /** 法令の版を見る。初めてのときは、最近公布されたものだけを新しいものとする。 */
  private async readLaw(source: LawSource, prev: LawSourceRecord | null, out: { source: LawSource; list: LawRevision[] }[], ctx: RunContext) {
    const all = readRevisions((await this.get(source.url, 'data')).text);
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
    const taken = new Set<string>();
    const fresh = lines.filter((l, i) => {
      const mark = marks[i]!;
      if (taken.has(mark) || l.text.length < 6) return false;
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
      let page: { title: string; url: string; headline: string; text: string };
      try {
        page = target ? await this.openPage(target, line) : { title: source.label, url: source.open ?? res.url, headline: group.map((l) => l.text).join(' ／ '), text: lines.map((l) => l.text).join('\n') };
      } catch (err) {
        ctx.done.add(key);
        await this.addUnread(source, line, target ?? res.url, message(err), ctx);
        continue;
      }
      try {
        await this.record(source, line, page, llm, ctx);
        ctx.done.add(key);
      } catch (err) {
        left.push(...group);
        note = `AI で読めなかったページがあります（${message(err)}）`;
      }
    }
    return keep(left, note);
  }

  private async openPage(url: string, line: PageLine) {
    if (!isOfficialUrl(url)) throw new FetchError('公式のサイトの外のページです');
    if (/\.(pdf|xlsx?|docx?|zip|csv)$/i.test(new URL(url).pathname)) throw new FetchError('PDF などの資料です');
    await this.pause();
    const res = await this.get(url, 'html');
    const text = pageLines(res.text, res.url).map((l) => l.text).join('\n');
    if (text.length < 40) throw new FetchError('読める文がありません');
    return { title: readHtml(res.text, res.url).title || line.text, url: res.url, headline: line.text, text };
  }

  /** 1 ページの変更を取り出して残す。 */
  private async record(source: LawSource, line: PageLine, page: { title: string; url: string; headline: string; text: string }, llm: LlmProvider, ctx: RunContext) {
    const known = (await this.deps.store.changes(60)).filter((c) => c.kind !== 'unread').map((c, i) => ({ key: `k${i + 1}`, id: c.id, what: `${c.what}${c.from ? `（${c.from} から）` : ''}` }));
    const changes = await readChanges(llm, page, known.map((k) => ({ id: k.key, what: k.what })));
    if (changes.length === 0) ctx.skipped.push({ text: line.text.slice(0, 200), url: page.url });
    for (const c of changes) {
      const same = c.sameAs ? known.find((k) => k.key === c.sameAs) : undefined;
      if (same) { await this.deps.store.addAlso(same.id, { title: page.title.slice(0, 200), url: page.url }); continue; }
      const r = await this.deps.store.addChange({
        id: randomUUID(), dedupeKey: `page:${page.url}:${lineMark(c.quote || c.what)}`, sourceId: source.id, kind: c.kind, title: page.title.slice(0, 300), what: c.what, quote: c.quote, url: page.url,
        publishedOn: publishedDay(line.text, ctx.today), stage: c.stage, from: c.from, to: c.to, boundary: c.boundary, audience: c.audience, areas: c.areas, taxRows: c.taxRows, unverified: c.unverified,
      });
      if (r.added) ctx.found += 1;
    }
  }

  /** 中を読めなかったページも、題名と URL を残す（人が開いて確かめる）。 */
  private async addUnread(source: LawSource, line: PageLine, url: string, why: string, ctx: RunContext) {
    const r = await this.deps.store.addChange({
      id: randomUUID(), dedupeKey: `unread:${url}:${lineMark(line.text)}`, sourceId: source.id, kind: 'unread', title: line.text.slice(0, 300), what: `中を読んでいません（${why}）。公式のページを開いて確かめてください。`,
      quote: '', url, publishedOn: publishedDay(line.text, ctx.today), stage: null, from: null, to: null, boundary: '', audience: '', areas: [], taxRows: [], unverified: [],
    });
    if (r.added) ctx.found += 1;
  }

  /** 見る先の様子（画面）。続けて読めないものを先に並べる。 */
  async sourceStates(): Promise<LawSourceState[]> {
    const records = new Map((await this.deps.store.sources()).map((r) => [r.id, r]));
    return this.list.map((s) => {
      const r = records.get(s.id);
      return { id: s.id, label: s.label, field: s.field, url: s.open ?? s.url, lastOkAt: r?.lastOkAt ?? null, fails: r?.fails ?? 0, error: r?.error ?? '', pending: r?.pending ?? [], note: r?.note ?? '' };
    }).sort((a, b) => b.fails - a.fails);
  }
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
}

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

/** 施行日の何日前から、手を付けていない変更を知らせるか（第59.7節）。 */
export const LAW_REMIND_DAYS = 30;

/**
 * 運営者への知らせの文を作る（第59.7節）。新しい変更・施行日の近い未処理・続けて読めない先・更新待ちの表。
 *
 * @param input.freshOnly 新しい変更だけを知らせる（毎日見回る月に、同じ催促を毎日送らないため）
 * @returns 知らせることが無ければ `null`
 */
export function lawWatchNotice(input: { fresh: LawWatchChange[]; open: LawWatchChange[]; sources: LawSourceState[]; tables: LawTableState[]; today: string; freshOnly?: boolean }): { title: string; body: string } | null {
  const limit = addDays(input.today, LAW_REMIND_DAYS);
  const freshIds = new Set(input.fresh.map((c) => c.id));
  const line = (c: LawWatchChange) => `・${(c.kind === 'law' || c.kind === 'unread' ? c.title : c.what || c.title).slice(0, 100)}${c.from ? `（${c.from} から）` : ''}`;
  const near = input.open.filter((c) => !freshIds.has(c.id) && !!c.from && c.from <= limit);
  const broken = input.sources.filter((s) => s.fails >= 2);
  const waiting = input.sources.filter((s) => s.pending.length > 0);
  const tables = input.tables.filter((t) => t.state !== 'ok');
  const part = (head: string, rows: string[]) => (rows.length ? [`${head}（${rows.length} 件）`, ...rows.slice(0, 10), ...(rows.length > 10 ? [`・ほか ${rows.length - 10} 件`] : [])] : []);
  const body = [
    ...part('新しく見つけた変更', input.fresh.map(line)),
    ...(input.freshOnly ? [] : [
      ...part(`施行日が近いか過ぎていて、まだ手を付けていない変更`, near.map(line)),
      ...part('更新待ちの法令の表', tables.map((t) => `・${t.label}（${t.dueOn} から）`)),
      ...part('続けて読めない見る先（人が見てください）', broken.map((s) => `・${s.label}: ${s.error}`)),
      ...part('読み分けられなかった見る先', waiting.map((s) => `・${s.label}: ${s.note}`)),
    ]),
  ];
  if (body.length === 0) return null;
  return { title: '制度の見張り: 確かめるものがあります', body: [...body, 'マスター管理画面の「法令の表」で確かめてください。'].join('\n') };
}
