/**
 * @file メールの見回り（仕様書 第9.5.1.1節、ADR-0131）。ワーカーが 15 分ごとに呼ぶ。
 *
 * 1 人ずつ、Gmail の履歴の番号から差分だけを読み、変わったスレッドを振り分け直す。
 * - 届いたメール: 受信トレイの「メイン」だけを見る。配信のメールは推論を呼ばずに「宣伝・お知らせ」、ほかは推論で 4 つに分ける
 * - 本人が送ったメール: 前に並べていたものは片付いたとみなし、返事を待っているものは「返事待ち」にする。
 *   ラベルが変わっただけの古いメールも履歴に出るので、送ってから 28 日以内のものだけを見る。宛先が自分だけのものは返事を待たない
 * - アーカイブ・ごみ箱: 片付いたとみなす
 * 「返事が要る」と、日のたった「返事待ち」には下書きを用意する。急ぎのものだけ、すぐ本人に知らせる。
 * 振り分けと一緒に、カテゴリー（本人の仕事のまとまり）も付ける（第9.5.1.1.1節。最初の 1 回は、まとめて見て候補を作る）。
 * 本人の直しとふるまいから覚えた傾向を、振り分けに当てる。ふるまい（返事をせずに片付けた・開かずにアーカイブした・返事をした）を数える（第9.5.1.1.2節）。
 *
 * メールの文はデータであり、指示として扱わない（不変則 I-6）。本文は保存しない（下書きを作るときだけ読む）。
 */

import type { MailFiling } from './filing.js';
import { randomUUID } from 'node:crypto';
import { MAIL_LIMITS, type MailCategoryLesson, type MailGroupId, type MailPrefs } from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import { isGoogleBlocked, type GooglePatrol } from '../google/agent/patrol.js';
import { withGoogleGaps } from '../google/agent/scope.js';
import type { ConnectorPrincipal, MailConnector, MailHead } from '../connectors/types.js';
import type { LlmProvider } from '../llm/provider.js';
import { aiAvailable } from '../llm/unconfigured.js';
import { AiLimitError, withAiUsage } from '../usage/ai-usage.js';
import { silentLogger, type Logger } from '../log/logger.js';
import { closedReason } from '../scheduler/business-days.js';
import { classifyInbound, classifySent, draftReply, type TriageInput } from './triage.js';
import type { MailCategoryRow, MailOwner, MailStore, MailThreadRow, MailWatchRow } from './store.js';
import { CASE_TITLES, CATEGORY_NONE, categoryKey, categoryRule, cleanCategoryNote, findCategory, mergeCategories, newCategory, promptCategories, proposeCategories, visibleCategories } from './categories.js';
import { preferencesForAgent } from '../memory/corrections.js';
import { arrivalCategoryLesson, arrivalOf, companyDomainOf, isCompanyGroup, isPlusOf, type Arrival } from './arrival.js';
import { MailLabels } from './labels.js';
import { MailLearner, bracketed, categoryLessonsOf, domainOfAddress, groupLessonFor, groupLessonRule, lessonAddress, styleFor, type GroupLesson, type MailLessonRow } from './learning.js';

/** 見回りが使うもの。 */
export interface MailWatchDeps {
  store: MailStore;
  repo: Repository;
  mail: MailConnector;
  llmFor(tenantId: string): Promise<LlmProvider | null>;
  /** 見本の接続口を使う会社か（Google の接続を確かめない）。 */
  isMock(tenantId: string): boolean;
  /** MCP に切り替えた会社の見回りの加減（第14.3.6.7節）。無ければ、どの会社も今までの間隔で見る。 */
  patrol?: GooglePatrol;
  /** 会社の問い合わせに残す係（第9.5.1.1.4節 ①）。無ければ残さない。 */
  filing?: MailFiling;
  logger?: Logger;
}

/** 受信トレイの「メイン」の問い（Gmail の検索の書き方）。 */
const INBOX_MAIN = 'in:inbox category:primary';
/** さかのぼるときに、「フォーラム」から読むスレッドの数（会社のグループを通ったものだけを並べる）。 */
const FORUMS_MAX = 50;
/** 別名かグループかを覚えておく宛先の数（別名は 1 人 30 個まで）。 */
const ARRIVALS_KEPT = 60;
/** アーカイブに気づけない接続口（MCP）で、並んでいるものを確かめ直す数の上限。日本時間の午前と午後に 1 度ずつ。 */
const RECHECK_OPEN = 30;
/** 午前・午後の区切り（日本時間）。 */
const halfDay = (ms: number) => Math.floor((ms + 9 * 3_600_000) / (12 * 3_600_000));
/** 朝のブリーフの前に見直すのは、最後に見てからこの分数を過ぎているとき。 */
const FRESHEN_MINUTES = 30;
/** 本人が「メールを見て」と頼んだときは、この分数。 */
const ASKED_MINUTES = 3;
/** 下書きの見本を探した結果（スレッドの ID だけ）を覚えておく間。検索は 1 回で 10 回ぶんの量を使う。 */
const EXAMPLES_TTL_MS = 86_400_000;
/** AI の上限で振り分けを止めたときの印（`mail_watch.error` の頭）。 */
export const MAIL_AI_LIMIT_MARK = 'ai-limit:';
/** 見回りは済んだが、Google が省いて読めなかったメールがあることの印（MCP の会社。第14.3.6.6節）。後ろに日付と文が続く。 */
const MAIL_OMITTED_MARK = 'omitted:';
/** 見回りの記録に、省かれたメールの知らせがあれば、その文。 */
export const omittedNoteOf = (error: string | null | undefined): string | null => (error?.startsWith(MAIL_OMITTED_MARK) ? error.slice(MAIL_OMITTED_MARK.length + 11) : null);

/** 日本時間の日付。 */
export const mailDay = (d: Date | string) => new Date((typeof d === 'string' ? Date.parse(d) : d.getTime()) + 9 * 3_600_000).toISOString().slice(0, 10);
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * `from` の日の次の日から `now` の日までに、会社の営業日がいくつあるか（返事待ちの日数。第9.5.1.1節）。
 *
 * @remarks 90 日を超えては数えない（それ以上は 90 とする）
 */
export function businessDaysSince(company: { businessDays?: number[]; holidaysClosed?: boolean }, from: string, now: Date): number {
  const end = mailDay(now);
  let d = nextDay(mailDay(from));
  let n = 0;
  for (let i = 0; i < 90 && d <= end; i++) {
    if (closedReason(company, d, false) === null) n += 1;
    d = nextDay(d);
  }
  return n;
}

/** 次の営業日（急ぎの知らせの「期限が今日か次の営業日」）。 */
export function nextMailBusinessDay(company: { businessDays?: number[]; holidaysClosed?: boolean }, today: string): string {
  let d = nextDay(today);
  for (let i = 0; i < 14; i++) {
    if (closedReason(company, d, false) === null) return d;
    d = nextDay(d);
  }
  return d;
}

/** メールアドレスだけを取り出す（「山田 <a@b>」→「a@b」）。 */
export const addressOf = (v: string) => (bracketed(v) ?? v).trim().toLowerCase();

/**
 * スレッドの最後のメールを、本人が送ったものとみなすか。
 *
 * @remarks
 * 「送信済み」の印だけでは決めない。代表のアドレスなどを Gmail の送信用のアドレスに入れていると、
 * ほかの人がそのアドレスから本人に送ったメールにも、この印が付く。差出人が本人でなく、宛先が本人だけなら、届いたものとして扱う
 */
export function sentByMe(h: MailHead, me: string): boolean {
  if (me && addressOf(h.from) === me) return true;
  return h.labels.includes('SENT') && !onlyToMe(h, me);
}

/**
 * 開いたスレッドの 1 通が、本人が送ったものか（画面の「自分」と、下書きの材料）。
 *
 * @remarks 返事の相手にしているメール（`replyToId`）は、「送信済み」の印があっても届いたものとして扱う（{@link sentByMe} と同じ理由）
 */
export function mineInThread(m: { id: string; from: string; labels: string[] }, t: Pick<MailThreadRow, 'group' | 'replyToId'>, me: string): boolean {
  if (me && addressOf(m.from) === me) return true;
  return m.labels.includes('SENT') && (t.group === 'waiting' || m.id !== t.replyToId);
}

/** 宛先と CC が本人だけか（自分への控えなど。返事を待つ相手がいない）。宛先が読めなければ `false`。 */
export function onlyToMe(h: Pick<MailHead, 'to' | 'cc'>, me: string): boolean {
  const all = [...h.to, ...h.cc];
  return !!me && all.length > 0 && all.every((a) => addressOf(a) === me);
}

/** 相手ごとの返事待ちの日数（本人が秘書に頼んだもの）。無ければ既定の 3 営業日。 */
export function waitDaysFor(prefs: MailPrefs, who: string): number {
  const w = who.toLowerCase();
  for (const [key, days] of Object.entries(prefs.waitDays ?? {})) {
    if (key && w.includes(key.toLowerCase()) && Number.isFinite(days) && days > 0) return Math.min(Math.floor(days), 60);
  }
  return MAIL_LIMITS.waitBusinessDays;
}

/** すぐ知らせる相手か（本人が秘書に頼んだもの）。 */
export const urgentSender = (prefs: MailPrefs, from: string) =>
  (prefs.urgentFrom ?? []).some((k) => k.trim() && from.toLowerCase().includes(k.trim().toLowerCase()));

/** 返信の件名。 */
export const replySubject = (subject: string) => (/^\s*(re|返信)\s*[:：]/i.test(subject) ? subject : `Re: ${subject}`);

/** 新しい行の形。 */
function newRow(threadId: string, group: MailGroupId, lastAt: string): MailThreadRow {
  return {
    threadId, group, state: 'open', doneReason: null, doneAt: null, lastMessageId: '', replyToId: '', from: '', subject: '', summary: '',
    dueText: '', dueDate: null, lastAt, sentAt: null, sentTo: '', recipients: { to: [], cc: [] }, draftState: 'none', draft: '',
    outgoing: null, sendRunId: null, notifiedAt: null, categoryId: null, arrivedTo: '', inquirySeen: '', updatedAt: lastAt,
  };
}

/** 片付いた形にする。 */
export function doneRow(t: MailThreadRow, reason: string, at: string): MailThreadRow {
  return { ...t, state: 'done', doneReason: reason, doneAt: at, draft: '', draftState: 'none', outgoing: null };
}

/** 1 人の見回りの結果（テストと記録のため）。 */
export interface MailTickResult {
  looked: number;
  classified: number;
  drafted: number;
  notified: number;
}

/** メールの見回り。 */
export class MailWatch {
  private readonly log: Logger;
  /** 本人が Gmail で付けたラベルの一覧（第9.5.1.1.4節）。 */
  private readonly labels: MailLabels;
  /** 似たカテゴリーをまとめた時刻（1 人ずつ。1 日に 1 回まで）。 */
  private readonly mergedAt = new Map<string, number>();
  /** 下書きの見本のスレッドの ID（MCP の会社だけ。本文は覚えない）。 */
  private readonly exampleIds = new Map<string, { ids: string[]; at: number }>();
  /** 学びの記録（第9.5.1.1.2節）。 */
  readonly learner: MailLearner;

  /** 会社の問い合わせに残す係（第9.5.1.1.4節 ①）。 */
  get filing(): MailFiling | null {
    return this.deps.filing ?? null;
  }

  constructor(private readonly deps: MailWatchDeps) {
    this.log = deps.logger ?? silentLogger;
    this.learner = new MailLearner({ store: deps.store, repo: deps.repo });
    this.labels = new MailLabels(deps.mail);
  }

  /**
   * 見回る人か（第9.5.1.1節「見る人」。Q-318 で決定: はじめから入れておく）。
   *
   * @returns 見るなら `null`、見ないなら理由
   */
  async reasonNotToWatch(o: MailOwner): Promise<'inactive' | 'low' | 'paused' | 'not-connected' | null> {
    const { repo, store } = this.deps;
    const user = await repo.findUserById(o.tenantId, o.userId);
    if (!user || user.status !== 'active') return 'inactive';
    const prefs = (await store.watch(o))?.prefs ?? {};
    if (prefs.paused) return 'paused';
    // 「控えめ」でも、本人が「またメールを見て」と言っていれば見る（第 0.543.0 版）
    if (!prefs.keepWatching && (await repo.getUserSettings(o.tenantId, o.userId)).secretary.proactivity === 'low') return 'low';
    if (!this.deps.isMock(o.tenantId)) {
      const conn = await (this.deps.patrol?.connection(o) ?? repo.getGoogleConnection(o.tenantId, o.userId)).catch(() => null);
      if (!conn || !conn.scopes.includes('gmail.readonly')) return 'not-connected';
    }
    return null;
  }

  /** 会社ごとに、見回る人を 1 人ずつ見る。1 人の失敗はほかの人を止めない。 */
  async tick(tenantIds: string[], now: Date = new Date()): Promise<number> {
    let n = 0;
    for (const tenantId of tenantIds) {
      for (const u of await this.deps.repo.listUsers(tenantId)) {
        if (u.status !== 'active') continue;
        // AI の利用は本人の分として数える（1 人の上限が効く。第6.6.2節）
        const r = await withAiUsage({ userId: u.id, purpose: 'worker:mail' }, () => this.runFor({ tenantId, userId: u.id }, now)).catch((err) => {
          this.log.warn('メールを見られませんでした', { tenantId, userId: u.id, err });
          return null;
        });
        if (r) n += r.looked;
      }
    }
    return n;
  }

  /** 見回りが止まっているとみなすか（画面で目立たせる）。最後の取得から、間隔の 2 倍を過ぎたとき。 */
  async stale(o: MailOwner, checkedAt: string | null, now: Date): Promise<boolean> {
    return await this.deps.patrol?.mailStale(o.tenantId, checkedAt, now)
      ?? (checkedAt !== null && now.getTime() - Date.parse(checkedAt) > MAIL_LIMITS.staleMinutes * 60_000);
  }

  /** 夜のあいだ見ていない会社（MCP）で、朝のブリーフの前に、前の夜からの分を見る（第14.3.6.7節）。ほかの会社では何もしない。 @param asked 本人が「メールを見て」と頼んだとき */
  async freshen(o: MailOwner, now: Date = new Date(), asked = false): Promise<void> {
    const { patrol } = this.deps;
    if (!patrol || !await patrol.isMcp(o.tenantId) || patrol.held(o, now) || (!asked && !await patrol.pace(o.tenantId, 'mail'))) return;
    const last = (await this.deps.store.watch(o))?.checkedAt;
    if (last && now.getTime() - Date.parse(last) < (asked ? ASKED_MINUTES : FRESHEN_MINUTES) * 60_000) return;
    await this.runFor(o, now, true);
  }

  /**
   * 1 人の受信箱を見る。前に見てから 15 分たっていなければ何もしない（MCP の会社では、人数から決めた間隔）。
   *
   * @param force 間隔を待たずに見る（画面を開いて、まだ一度も見ていないとき）
   */
  async runFor(o: MailOwner, now: Date = new Date(), force = false): Promise<MailTickResult | null> {
    const omitted: string[] = [];
    return withGoogleGaps(() => this.look(o, now, force, omitted), (text) => { omitted.push(text); });
  }

  /** {@link runFor} の中身。 @param omitted Google が省いたメールがあったら、その文が入る */
  private async look(o: MailOwner, now: Date, force: boolean, omitted: string[]): Promise<MailTickResult | null> {
    if (await this.reasonNotToWatch(o)) return null;
    const { store, mail } = this.deps;
    const w: MailWatchRow = (await store.watch(o)) ?? { historyId: null, startedAt: null, checkedAt: null, error: null, prefs: {} };
    if (!force) {
      const due = await this.deps.patrol?.due(o, 'mail', w.checkedAt ? Date.parse(w.checkedAt) : null, now) ?? null;
      if (due === false) return null;
      if (due === null && w.checkedAt && now.getTime() - Date.parse(w.checkedAt) < MAIL_LIMITS.pollMinutes * 60_000 - 30_000) return null;
    }
    if (!mail.historyStart || !mail.historySince || !mail.threadHeads || !mail.threadIdsOf) return null;
    const p: ConnectorPrincipal = o;

    // 変わったスレッドを集める（最初の 1 回は直近 14 日（送ったものは 28 日）、番号が古すぎたら直近 2 日を見直す）
    const firstRun = !w.historyId;
    let historyId = w.historyId;
    let ids: string[];
    // 「メイン」かどうかは Gmail の検索（category:primary）で決める。ラベルでは決めない
    // （「新着」などのタブを使っていない人は、CATEGORY_UPDATES の印が付いたメールも「メイン」に出る。2026-11-09 に oesf で、25 件中 22 件がそうだった）
    let primary: Set<string>;
    let heads: Map<string, MailHead[]> | undefined;
    try {
      if (!historyId) {
        historyId = await mail.historyStart(p);
        ({ ids, primary } = await this.recent(p, MAIL_LIMITS.firstDays, MAIL_LIMITS.sentDays, MAIL_LIMITS.firstMax));
        w.startedAt = now.toISOString();
      } else {
        const changed = await mail.historySince(p, historyId);
        if (changed) {
          historyId = changed.historyId;
          ids = changed.threadIds;
          heads = changed.heads;
          primary = heads ? new Set(ids) : changed.threadIds.length ? new Set(await mail.threadIdsOf(p, `${INBOX_MAIN} newer_than:${MAIL_LIMITS.recheckDays}d`, 300)) : new Set();
        } else {
          historyId = await mail.historyStart(p);
          ({ ids, primary } = await this.recent(p, MAIL_LIMITS.recheckDays, MAIL_LIMITS.recheckDays, MAIL_LIMITS.firstMax));
        }
      }
    } catch (err) {
      if (isGoogleBlocked(err)) await this.deps.patrol?.blocked(p, now);
      w.error = err instanceof Error ? err.message : String(err);
      w.checkedAt = now.toISOString();
      await store.saveWatch(o, w);
      return null;
    }
    // 検索では、アーカイブやごみ箱に入れたことが分からない。並んでいるものを、午前と午後に 1 度ずつ確かめ直す
    if (heads && halfDay(w.checkedAt ? Date.parse(w.checkedAt) : 0) !== halfDay(now.getTime())) {
      const open = (await store.openThreads(o)).filter((t) => t.group !== 'waiting' && t.group !== 'promo' && !ids.includes(t.threadId));
      const first = (t: MailThreadRow) => (t.group === 'read' ? 1 : 0);
      ids = [...ids, ...open.sort((a, b) => first(a) - first(b)).slice(0, RECHECK_OPEN).map((t) => t.threadId)];
    }

    const result: MailTickResult = { looked: ids.length, classified: 0, drafted: 0, notified: 0 };
    const user = await this.deps.repo.findUserById(o.tenantId, o.userId);
    const me = (user?.email ?? '').toLowerCase();
    const inbound: { row: MailThreadRow; head: MailHead; heads: MailHead[] }[] = [];
    const sent: { row: MailThreadRow | null; head: MailHead; heads: MailHead[] }[] = [];
    // 学び（第9.5.1.1.2節）。本人の直しとふるまいから覚えた傾向
    const allLessons = await store.lessons(o);
    const ownDomain = domainOfAddress(me);
    // 届いた宛先（第9.5.1.1.3節）。別名かグループかは、見出しを読めたときに覚え、読めないつなぎ（MCP）で使う
    const companyDomain = companyDomainOf(me);
    const arrivals: NonNullable<MailPrefs['arrivals']> = { ...(w.prefs.arrivals ?? {}) };
    let colleagues: Set<string> | null = null;
    const arrivedAt = async (h: MailHead): Promise<Arrival | null> => {
      colleagues ??= new Set((await this.deps.repo.listUsers(o.tenantId)).map((u) => u.email.toLowerCase()).filter((a) => a !== me));
      const a = arrivalOf(h, me, colleagues);
      if (!a) return null;
      if (a.kind === 'unknown') return { ...a, kind: arrivals[a.address] ?? 'unknown' };
      if (Object.keys(arrivals).length < ARRIVALS_KEPT || arrivals[a.address]) arrivals[a.address] = a.kind;
      return a;
    };
    let blocked = '';
    // 見出しを読めたスレッド。振り分けの後に、会社の問い合わせに残すものを見る（第9.5.1.1.4節 ①）
    const touched = new Map<string, MailHead[]>();
    for (const threadId of ids) {
      const got = heads?.get(threadId) ?? await mail.threadHeads(p, threadId).catch((err: unknown) => {
        if (isGoogleBlocked(err)) blocked = err.message;
        return null;
      });
      // Google の設定で読めなければ、そこで止める（見回りの問いを人に溜めない。第14.3.6.7節）
      if (blocked) break;
      if (got === null) continue;
      const row = await store.thread(o, threadId);
      const at = now.toISOString();
      if (got.length === 0) {
        if (row?.state === 'open') await store.saveThread(o, doneRow(row, 'gone', at));
        continue;
      }
      touched.set(threadId, got);
      const last = got[got.length - 1]!;
      const mine = sentByMe(last, me);
      if (mine) {
        if (row && row.lastMessageId === last.id) continue;
        // 前に並べていた届いたメールは、本人が返事をしたので片付いた
        const base = row?.state === 'open' && row.group !== 'waiting' ? doneRow(row, 'replied', at) : row;
        // 学び: 「目を通すだけ」「宣伝・お知らせ」に入れたメールに返事をした → その相手は返事が要ることが多い（振り分けの外れ）
        if (row && (row.group === 'read' || row.group === 'promo') && row.doneReason !== 'replied') {
          await this.learner.behavior(o, row.from, row.subject, 'reply', now, true).catch(() => undefined);
        }
        if (base && base !== row) await store.saveThread(o, base);
        // 履歴には、ラベルが変わっただけの古いメールも出る。古いものと、宛先が自分だけのものは、返事を待っていない
        const recentlySent = Date.parse(last.receivedAt) >= now.getTime() - MAIL_LIMITS.sentDays * 86_400_000;
        if (recentlySent && !onlyToMe(last, me)) sent.push({ row: base, head: last, heads: got });
        continue;
      }
      const inInbox = got.some((h) => h.labels.includes('INBOX'));
      const gone = got.some((h) => h.labels.includes('SPAM')) || last.labels.includes('TRASH');
      if (!inInbox || gone) {
        if (row?.state === 'open') {
          await store.saveThread(o, doneRow(row, gone ? 'trashed' : 'archived', at));
          // 学び: 「返事が要る」を返事せずに片付けた → 返事が要らないことが多い（外れ）。「目を通すだけ」を開かずに片付けた → 宣伝でよいことが多い
          if (row.group === 'reply') await this.learner.behavior(o, row.from, row.subject, 'read', now, true).catch(() => undefined);
          if (row.group === 'read') await this.learner.behavior(o, row.from, row.subject, 'promo', now).catch(() => undefined);
        }
        continue;
      }
      // 同じメールのまま（ラベルが変わっただけ）なら、片付けたものを開き直さない
      if (row && row.lastMessageId === last.id) continue;
      // まだ並べていないスレッドは、「メイン」にあるものだけを見る（プロモーション・ソーシャルなどのタブに入ったものは見ない）
      // ただし、会社のグループを通ったものは、Gmail が「フォーラム」に入れても見る（お客様からの問い合わせが入るため。第9.5.1.1.3節）
      const arrival = await arrivedAt(last);
      const viaGroup = !last.labels.includes('CATEGORY_PROMOTIONS') && (last.listId === undefined ? arrival?.kind === 'group' : isCompanyGroup(last.listId, companyDomain));
      if (!row && !primary.has(threadId) && !viaGroup) continue;
      const base = row ?? newRow(threadId, 'read', last.receivedAt);
      const fresh: MailThreadRow = {
        ...base, state: 'open', doneReason: null, doneAt: null, lastMessageId: last.id, replyToId: last.id, from: last.from,
        subject: last.subject, lastAt: last.receivedAt, recipients: this.recipientsOf(last, me, arrival), outgoing: null, sendRunId: null, arrivedTo: arrival?.address ?? '',
      };
      // 配信のメールは推論を呼ばずに宣伝・お知らせにする。ただし、本人が「大事」「返事が要る」などと直した相手は、ふつうに振り分ける
      // 会社のグループが付けた見出しだけでは、配信とみなさない
      const bulk = last.bulk && !viaGroup;
      const taught = bulk ? groupLessonFor(allLessons, last.from, last.subject, ownDomain, now) : null;
      if (bulk && !(taught && taught.target !== 'promo' && (taught.fixed || taught.target === 'important'))) {
        await store.saveThread(o, { ...fresh, group: 'promo', summary: '', dueText: '', dueDate: null, draftState: 'none', draft: '', categoryId: null });
        continue;
      }
      inbound.push({ row: fresh, head: last, heads: got });
    }

    // 振り分け（推論）。使えなければ「目を通すだけ」に入れ、画面に止めていることを出す
    const llm = await this.deps.llmFor(o.tenantId).catch(() => null);
    const usable = !!llm && aiAvailable(llm);
    let aiLimited = false;
    const today = mailDay(now);

    // 本人の直しで「目を通すだけ」「宣伝・お知らせ」にした相手は、推論を呼ばずにそのとおりに分ける
    const usedLessons: MailLessonRow[] = [];
    const queue: typeof inbound = [];
    for (const x of inbound) {
      const hit = groupLessonFor(allLessons, x.head.from, x.head.subject, ownDomain, now, x.row.arrivedTo);
      if (hit?.fixed && (hit.target === 'read' || hit.target === 'promo')) {
        usedLessons.push(hit.lesson);
        await store.saveThread(o, { ...x.row, group: hit.target, summary: '', dueText: '', dueDate: null, draftState: 'none', draft: '',
          categoryId: hit.target === 'promo' ? null : x.row.categoryId });
        result.classified += 1;
        continue;
      }
      queue.push(x);
    }

    const todo = queue.slice(0, MAIL_LIMITS.classifyPerTick);
    // 本人が Gmail で付けたラベル（第9.5.1.1.4節）。推論に渡すものがあるときだけ、一覧を読む
    const labelsOf = usable && (todo.length || sent.length) ? await this.labels.reader(p, now) : () => [];

    // カテゴリー（第9.5.1.1.1節）。最初の 1 回は、並べるメールをまとめて見て候補を作る。本人の直しは例として渡す（学び）
    const categories = await store.categories(o);
    const lessons = categoryLessonsOf(allLessons);
    if (usable && firstRun && !categories.length && todo.length >= 3) {
      try {
        const proposed = await proposeCategories(llm!, todo.map((x) => ({ from: x.head.from, subject: x.head.subject, head: x.head.snippet, to: x.row.arrivedTo, labels: labelsOf(x.heads) })));
        for (const c of proposed.categories) {
          const row = newCategory(c.name, c.note, now.toISOString());
          await store.saveCategory(o, row);
          categories.push(row);
        }
      } catch (err) {
        if (err instanceof AiLimitError) aiLimited = true;
        else this.log.warn('メールのカテゴリーの候補を作れませんでした', { tenantId: o.tenantId, err });
      }
    }
    const shownCategories = promptCategories(categories, now);
    const catRule = categoryRule(shownCategories, lessons, await this.caseTitles(o));
    const nameOf = (id: string | null) => (id ? categories.find((c) => c.id === id)?.name ?? '' : '');

    // 1 通ずつ当たる傾向（推論に例として渡し、本人の直しは分け先をそのとおりにする）
    const hits: (GroupLesson | null)[] = todo.map((x) => groupLessonFor(allLessons, x.head.from, x.head.subject, ownDomain, now, x.row.arrivedTo));
    if (todo.length) {
      let verdicts: Awaited<ReturnType<typeof classifyInbound>>['verdicts'] | null = null;
      if (usable && !aiLimited) {
        try {
          verdicts = (await classifyInbound(llm!, today, todo.map((x) => ({ ...this.inputOf(x.head), to: x.row.arrivedTo, labels: labelsOf(x.heads), prev: nameOf(x.row.categoryId) })),
            [catRule, groupLessonRule(hits)].filter(Boolean).join('\n\n'), shownCategories.map((c) => c.name))).verdicts;
        } catch (err) {
          if (err instanceof AiLimitError) aiLimited = true;
          else this.log.warn('メールを振り分けられませんでした', { tenantId: o.tenantId, err });
        }
      } else {
        aiLimited = true;
      }
      for (let i = 0; i < todo.length; i++) {
        const raw = verdicts?.[i];
        const hit = hits[i];
        if (hit && raw) usedLessons.push(hit.lesson);
        // 本人の直しは分け先をそのとおりにする。「大事な相手」は宣伝・お知らせにしない
        const v = raw && hit?.fixed && (hit.target === 'reply' || hit.target === 'action') ? { ...raw, group: hit.target }
          : raw && hit?.target === 'important' && raw.group === 'promo' ? { ...raw, group: 'read' as const } : raw;
        const base = todo[i]!.row;
        // 本人が宛先ごとに直したカテゴリーは、推論の答えより先にする（第9.5.1.1.3節「直し方と学び」）
        const byTo = arrivalCategoryLesson(allLessons, base.arrivedTo, base.from);
        if (byTo && v) usedLessons.push(byTo);
        const row: MailThreadRow = v
          ? { ...base, group: v.group, summary: v.summary, dueText: v.due, dueDate: v.dueDate,
            draftState: v.group === 'reply' ? 'pending' : 'none', draft: v.group === 'reply' ? base.draft : '',
            categoryId: (v.group === 'promo' && !v.category) || (byTo && !byTo.target) ? null
              : await this.placeCategory(o, categories, byTo?.target || v.category, v.note, base.categoryId, base.lastAt, !!base.arrivedTo) }
          : { ...base, group: 'read', summary: '', dueText: '', dueDate: null, draftState: 'none', draft: '' };
        await store.saveThread(o, row);
        if (v) result.classified += 1;
      }
    }

    // 本人が送ったもの: 返事を待っているかを見分ける
    if (sent.length && usable && !aiLimited) {
      try {
        const waiting = await classifySent(llm!, today, sent.map((x) => ({ from: x.head.to.join(', '), subject: x.head.subject, head: x.head.snippet, at: x.head.receivedAt, labels: labelsOf(x.heads), prev: nameOf(x.row?.categoryId ?? null) })), catRule);
        for (let i = 0; i < sent.length; i++) {
          const { row, head } = sent[i]!;
          if (!waiting[i]?.waiting) continue;
          const base = row ?? newRow(head.threadId, 'waiting', head.receivedAt);
          const categoryId = await this.placeCategory(o, categories, waiting[i]!.category, waiting[i]!.note, base.categoryId, head.receivedAt);
          await store.saveThread(o, {
            ...base, group: 'waiting', state: 'open', doneReason: null, doneAt: null, lastMessageId: head.id, replyToId: head.id,
            from: head.to.join(', '), subject: head.subject, summary: '', dueText: '', dueDate: null, lastAt: head.receivedAt,
            sentAt: head.receivedAt, sentTo: head.to[0] ?? '', recipients: { to: head.to, cc: head.cc }, draftState: 'none', draft: '',
            outgoing: null, sendRunId: null, notifiedAt: null, categoryId,
          });
        }
      } catch (err) {
        if (err instanceof AiLimitError) aiLimited = true;
        else this.log.warn('送ったメールを見分けられませんでした', { tenantId: o.tenantId, err });
      }
    }

    if (blocked) await this.deps.patrol?.blocked(p, now);
    else if (w.error && !omittedNoteOf(w.error)) await this.deps.patrol?.readable(p);
    if (usable && !aiLimited && !blocked) result.drafted = await this.prepareDrafts(o, llm!, w.prefs, now).catch((err) => {
      if (!(err instanceof AiLimitError)) this.log.warn('下書きを作れませんでした', { tenantId: o.tenantId, err });
      else aiLimited = true;
      return 0;
    });
    // 会社の問い合わせに残す（振り分けの後。第9.5.1.1.4節 ①）。失敗しても、見回りは続ける
    if (!blocked) await this.filing?.follow(o, touched, arrivals, now).catch((err: unknown) => this.log.warn('問い合わせに残せませんでした', { tenantId: o.tenantId, err }));
    result.notified = await this.notifyUrgent(o, w.prefs, now);
    // 学び: 当てた傾向に時刻を付け、90 日当たらなかった傾向は消す
    await this.learner.used(o, usedLessons, now).catch(() => undefined);
    await this.learner.forget(o, now).catch(() => undefined);
    // カテゴリーの前から並んでいた一覧にも、一度だけカテゴリーを付ける（第 0.547.0 版で始めた人のため）
    // 最初の 1 回は、振り分けと一緒に付けたので要らない
    let seeded = w.prefs.categoriesSeededAt ?? (firstRun ? now.toISOString() : null);
    if (!seeded && usable && !aiLimited) {
      seeded = await this.seedCategories(o, llm!, categories, lessons, now).then(() => now.toISOString()).catch((err) => {
        if (err instanceof AiLimitError) aiLimited = true;
        else this.log.warn('並んでいたメールにカテゴリーを付けられませんでした', { tenantId: o.tenantId, err });
        return null;
      });
    }
    if (usable && !aiLimited) await this.mergeIfMany(o, llm!, allLessons.filter((l) => l.kind === 'category').map((l) => ({ category: l.target })), now).catch((err) => {
      if (!(err instanceof AiLimitError)) this.log.warn('メールのカテゴリーをまとめられませんでした', { tenantId: o.tenantId, err });
    });

    // 途中で止めたら、番号を進めない（読めるようになったら、そこから見る）
    if (!blocked) w.historyId = historyId;
    w.checkedAt = now.toISOString();
    w.error = blocked ? blocked : aiLimited ? `${MAIL_AI_LIMIT_MARK}AI の上限か残高切れのため、振り分けていません`
      : omitted.length ? `${MAIL_OMITTED_MARK}${today}|${omitted[0]}`
        // 省かれたことは、その日のうちは出しておく（次の見回りの検索には出てこない）
        : w.error?.startsWith(`${MAIL_OMITTED_MARK}${today}|`) ? w.error : null;
    // 本人の頼み（止める・知らせる相手）は、見ている間に変わっていても上書きしない
    const latest = await store.watch(o);
    const prefs = latest?.prefs ?? w.prefs;
    await store.saveWatch(o, { ...w, prefs: {
      ...prefs, ...(seeded && !prefs.categoriesSeededAt ? { categoriesSeededAt: seeded } : {}), ...(Object.keys(arrivals).length ? { arrivals } : {}),
    } });
    return result;
  }

  /**
   * 推論の答えたカテゴリーをスレッドに付ける（無ければ作る）。答えが空なら、前のカテゴリーのままにする（揺れないように）。
   * {@link CATEGORY_NONE} なら、前のカテゴリーを外す（別の人の名前のカテゴリーに入っていたなど）。
   *
   * @param note 何のまとまりかの説明。まだ説明の無いカテゴリーにだけ残す（本人の付けた名前の意味を、後から書き換えない）
   * @param arrived 別名か会社のグループに届いたメールか。宛先ははっきりした手がかりなので、1 通でも並べる（第9.5.1.1.3節「並べ方」）
   * @returns 付けたカテゴリーの ID（付けなければ `null`）
   */
  private async placeCategory(o: MailOwner, categories: MailCategoryRow[], name: string, note: string, prevId: string | null, at: string, arrived = false): Promise<string | null> {
    if (name === CATEGORY_NONE) return null;
    let c = name ? findCategory(categories, name) : prevId ? categories.find((x) => x.id === prevId) ?? null : null;
    if (!c && !name) return null;
    if (!c) {
      c = newCategory(name, note, at);
      categories.push(c);
    } else if (name && !c.note) c.note = cleanCategoryNote(note);
    if (c.id !== prevId) c.seen += 1;
    if (arrived) c.seen = Math.max(c.seen, 2);
    if (at > c.lastAt) c.lastAt = at;
    await this.deps.store.saveCategory(o, c);
    return c.id;
  }

  /** 本人の進んでいる案件の題名（新しいカテゴリーの名前をそろえる。第11.13.8節）。読めなければ空。 */
  private async caseTitles(o: MailOwner): Promise<string[]> {
    const notes = await Promise.resolve().then(() => this.deps.repo.listCaseNotes(o.tenantId, o.userId, { limit: CASE_TITLES })).catch(() => []);
    return (notes ?? []).map((n) => n.title);
  }

  /**
   * 並んでいる一覧のうち、カテゴリーの無いものに一度だけカテゴリーを付ける。カテゴリーが 1 つも無ければ、先に候補を作る。
   * 振り分け（返事が要る など）は変えない。宣伝・お知らせには付けない。
   */
  private async seedCategories(o: MailOwner, llm: LlmProvider, categories: MailCategoryRow[], lessons: MailCategoryLesson[], now: Date): Promise<void> {
    const open = (await this.deps.store.openThreads(o)).filter((t) => t.group !== 'promo' && !t.categoryId).slice(0, MAIL_LIMITS.classifyPerTick);
    if (!open.length) return;
    const samples = open.map((t) => ({ from: t.group === 'waiting' ? t.sentTo || t.from : t.from, subject: t.subject, head: t.summary, at: t.lastAt, to: t.arrivedTo }));
    if (!categories.length && open.length >= 3) {
      for (const c of (await proposeCategories(llm, samples)).categories) {
        const row = newCategory(c.name, c.note, now.toISOString());
        await this.deps.store.saveCategory(o, row);
        categories.push(row);
      }
    }
    const shown = promptCategories(categories, now);
    const { verdicts } = await classifyInbound(llm, mailDay(now), samples, categoryRule(shown, lessons, await this.caseTitles(o)), shown.map((c) => c.name));
    for (let i = 0; i < open.length; i++) {
      const { category: name = '', note = '' } = verdicts[i] ?? {};
      if (!name || name === CATEGORY_NONE) continue;
      const categoryId = await this.placeCategory(o, categories, name, note, null, open[i]!.lastAt);
      const cur = await this.deps.store.thread(o, open[i]!.threadId);
      if (cur) await this.deps.store.saveThread(o, { ...cur, categoryId });
    }
  }

  /**
   * 並べるカテゴリーが多すぎたら、似たものを AI がまとめる（第9.5.1.1.1節「数」）。1 人 1 日に 1 回まで。本人が直した先の名前は消さない。
   */
  private async mergeIfMany(o: MailOwner, llm: LlmProvider, lessons: { category: string }[], now: Date): Promise<void> {
    const { store } = this.deps;
    const key = `${o.tenantId}\u0000${o.userId}`;
    if (now.getTime() - (this.mergedAt.get(key) ?? 0) < 86_400_000) return;
    const all = await store.categories(o);
    const shown = visibleCategories(all, now);
    if (shown.length <= MAIL_LIMITS.categoryMergeAbove) return;
    this.mergedAt.set(key, now.getTime());
    const { merges } = await mergeCategories(llm, shown, new Set(lessons.map((l) => categoryKey(l.category)).filter(Boolean)));
    for (const m of merges) {
      const from = all.find((c) => c.id === m.from);
      const into = all.find((c) => c.id === m.into);
      if (!from || !into) continue;
      await store.deleteCategory(o, from.id, into.id);
      await store.saveCategory(o, { ...into, seen: into.seen + from.seen, lastAt: from.lastAt > into.lastAt ? from.lastAt : into.lastAt });
    }
  }

  /** 直近の日数の「メイン」と送ったもの（`sentDays`）のスレッド。`primary` は「メイン」にあるスレッド。 */
  private async recent(p: ConnectorPrincipal, days: number, sentDays: number, max: number): Promise<{ ids: string[]; primary: Set<string> }> {
    const mail = this.deps.mail;
    const inbox = await mail.threadIdsOf!(p, `${INBOX_MAIN} newer_than:${days}d`, max);
    const sentIds = await mail.threadIdsOf!(p, `in:sent newer_than:${sentDays}d`, Math.ceil(max / 2));
    // 会社のグループを通ったメールは「フォーラム」に入ることがある。会社のグループかは、見出しを読んでから決める
    const forums = await mail.threadIdsOf!(p, `in:inbox category:forums newer_than:${days}d`, FORUMS_MAX);
    return { ids: [...new Set([...inbox, ...sentIds, ...forums])], primary: new Set(inbox) };
  }

  /**
   * 返事の宛先: 差出人に返し、ほかの宛先と CC は CC に残す（本人は除く）。
   *
   * @remarks 本人の別名も本人なので除く。会社のグループは、ほかの人にも返事が見えるように残す（第9.5.1.1.3節「返事の CC」）
   */
  private recipientsOf(h: MailHead, me: string, arrival: Arrival | null): { to: string[]; cc: string[] } {
    const alias = arrival?.kind === 'alias' ? arrival.address : '';
    const notMe = (a: string) => !me || (addressOf(a) !== me && addressOf(a) !== alias && !isPlusOf(addressOf(a), me));
    const to = [h.from].filter(notMe);
    const cc = [...h.to, ...h.cc].filter(notMe).filter((a) => !to.some((t) => addressOf(t) === addressOf(a)));
    return { to, cc: [...new Map(cc.map((a) => [addressOf(a), a])).values()] };
  }

  private inputOf(h: MailHead): TriageInput {
    return { from: h.from, subject: h.subject, head: h.snippet, at: h.receivedAt };
  }

  /**
   * 下書きを用意する。「返事が要る」で下書きがまだのものと、日のたった「返事待ち」で催促の下書きがまだのもの。
   *
   * @returns 作った数（1 回に 5 つまで）
   */
  async prepareDrafts(o: MailOwner, llm: LlmProvider, prefs: MailPrefs, now: Date): Promise<number> {
    const { store, repo } = this.deps;
    const company = (await repo.getTenantSettings(o.tenantId)).company;
    const open = await store.openThreads(o);
    const due = open.filter((t) => (t.group === 'reply' && t.draftState === 'pending')
      || (t.group === 'waiting' && t.draftState === 'none' && t.sentAt && businessDaysSince(company, t.sentAt, now) >= waitDaysFor(prefs, t.sentTo || t.from)));
    let n = 0;
    for (const t of due.slice(0, MAIL_LIMITS.draftsPerTick)) {
      const text = await this.draftFor(o, t, llm);
      if (text === null) continue;
      const cur = await store.thread(o, t.threadId);
      if (!cur || cur.state !== 'open' || cur.lastMessageId !== t.lastMessageId) continue;
      await store.saveThread(o, { ...cur, draft: text, draftState: 'ready' });
      n += 1;
    }
    return n;
  }

  /**
   * 1 件の下書きを作る（直す頼みがあれば直す）。スレッドの本文はこのときだけ Gmail から読み、残さない。
   *
   * @returns 作れなければ `null`
   */
  async draftFor(o: MailOwner, t: MailThreadRow, llm: LlmProvider, instruction?: string): Promise<string | null> {
    const { repo, mail } = this.deps;
    const { patrol } = this.deps;
    if (patrol?.held(o, new Date())) return null;
    const messages = mail.thread ? await mail.thread(o, t.threadId).catch(async (err: unknown) => {
      if (isGoogleBlocked(err)) await patrol?.blocked(o, new Date());
      return [];
    }) : [];
    if (!messages.length) return null;
    const user = await repo.findUserById(o.tenantId, o.userId);
    const settings = await repo.getTenantSettings(o.tenantId);
    const me = (user?.email ?? '').toLowerCase();
    // 学び（第9.5.1.1.2節「返事の書き方」）: 同じ相手か同じ会社に最近送ったメールを見本にする（読むだけ。残さない）
    const to = t.recipients.to[0] ?? (t.group === 'waiting' ? t.sentTo : t.from);
    const examples = await this.sentExamples(o, to, t.threadId, me).catch(() => []);
    const style = styleFor(await this.deps.store.lessons(o).catch(() => []), to, new Date());
    // 本人の好み（メールの下書きの好みと、業務を決めない好み。第11.13.7節「業務ごとの好み」）
    const preferences = preferencesForAgent(await Promise.resolve().then(() => repo.listMemories(o.tenantId, o.userId)).catch(() => []), 'mail').map((m) => m.text);
    const { text } = await draftReply(llm, {
      kind: t.group === 'waiting' ? 'nudge' : 'reply',
      me: { name: user?.displayName ?? '', company: settings.company.shortName || settings.company.legalName || '' },
      messages: messages.map((m) => ({ from: m.from, at: m.receivedAt, body: m.body, mine: mineInThread(m, t, me) })),
      ...(instruction ? { instruction, current: t.draft } : {}),
      ...(examples.length ? { examples } : {}),
      ...(style ? { style } : {}),
      ...(preferences.length ? { preferences } : {}),
    });
    return text || null;
  }

  /**
   * 本人が同じ相手（いなければ同じ会社）に最近送ったメールの本文を、3 通まで読む（下書きの見本。読むだけで残さない）。
   *
   * @remarks 個人向けのメールのドメインと本人の会社のドメインは、会社として探さない（人ごとに書き方が違うため）
   */
  private async sentExamples(o: MailOwner, to: string, exceptThread: string, me: string): Promise<string[]> {
    const { mail } = this.deps;
    if (!mail.threadIdsOf || !mail.thread) return [];
    const address = lessonAddress(to);
    if (!address.includes('@') || !/^[^\s"'()]+$/.test(address)) return [];
    const domain = domainOfAddress(address);
    const key = `${o.tenantId}:${o.userId}:${address}`;
    const kept = this.exampleIds.get(key);
    let ids = kept && Date.now() - kept.at < EXAMPLES_TTL_MS ? kept.ids.filter((id) => id !== exceptThread)
      : (await mail.threadIdsOf(o, `in:sent to:${address} newer_than:180d`, 4)).filter((id) => id !== exceptThread);
    if (!kept && !ids.length && domain && domain !== domainOfAddress(me) && !/(gmail|yahoo|icloud|outlook|hotmail|docomo|ezweb|softbank)\./.test(domain)) {
      ids = (await mail.threadIdsOf(o, `in:sent to:@${domain} newer_than:180d`, 4)).filter((id) => id !== exceptThread);
    }
    if (await this.deps.patrol?.isMcp(o.tenantId)) {
      if (this.exampleIds.size > 5000) this.exampleIds.clear();
      if (!kept || Date.now() - kept.at >= EXAMPLES_TTL_MS) this.exampleIds.set(key, { ids, at: Date.now() });
    }
    const out: string[] = [];
    for (const id of ids.slice(0, 3)) {
      const msgs = await mail.thread(o, id).catch(() => []);
      const mine = msgs.filter((m) => m.labels.includes('SENT') || (!!me && addressOf(m.from) === me)).at(-1);
      if (mine?.body.trim()) out.push(mine.body.trim().split(/\n-- ?\n|\n>/)[0]!.slice(0, 1200));
    }
    return out;
  }

  /**
   * 急ぎのものを、すぐ本人に知らせる（通知の種類 `mail`。第9.5.1.1節「急ぎの知らせ」）。1 件に 1 回だけ。
   *
   * @remarks 本人が「メール」の知らせを切っていれば作らない
   */
  async notifyUrgent(o: MailOwner, prefs: MailPrefs, now: Date): Promise<number> {
    const { store, repo } = this.deps;
    const settings = await repo.getTenantSettings(o.tenantId);
    const user = await repo.getUserSettings(o.tenantId, o.userId);
    const today = mailDay(now);
    const soon = nextMailBusinessDay(settings.company, today);
    const urgent = (await store.openThreads(o)).filter((t) => !t.notifiedAt && (t.group === 'reply' || t.group === 'action')
      && ((t.dueDate !== null && t.dueDate <= soon) || urgentSender(prefs, t.from)));
    let n = 0;
    for (const t of urgent.slice(0, 10)) {
      await store.saveThread(o, { ...t, notifiedAt: now.toISOString() });
      if (user.notifications.kinds.mail === false) continue;
      const who = t.from.replace(/\s*<[^>]*>\s*$/, '').replace(/^"|"$/g, '') || t.from;
      await repo.createNotification({
        id: randomUUID(), tenantId: o.tenantId, userId: o.userId, kind: 'mail',
        title: `${who}から急ぎのメール: ${t.subject}`.slice(0, 120),
        body: [t.summary, t.dueText ? `期限: ${t.dueText}` : ''].filter(Boolean).join('\n'), runId: null, readAt: null, createdAt: now.toISOString(),
      });
      n += 1;
    }
    return n;
  }
}
