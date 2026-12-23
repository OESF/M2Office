/**
 * @file 接続口の MCP 版（仕様書 第14.3.6.5節、ADR-0199）。AI が動かす Google の読み書きを、Google の MCP の道具で行う。
 *
 * メール（一覧・検索・本文・下書き・送信。添付つきも）・予定（一覧・作成・変更・取りやめ）・ドライブ・文書・表・スライドを持つ。
 * ToDo・Chat・社内の名簿・空き時間も持つ。会議の記録・フォーム・連絡先などは「使えない」と断る。**REST では代わりに行わない**（仕様書 第14.3.6.1節の 2）。
 */

import { GoogleMcpToolError, type GoogleMcpClient } from '../../google/agent/client.js';
import { noteGoogleGap } from '../../google/agent/scope.js';
import { ConnectorUnavailableError, type BusySlot, type CalendarEvent, type ConnectorPrincipal, type MailHead, type MailMessage, type MailSummary, type TaskItem, type WorkspaceConnector } from '../types.js';
import { googleDocs } from './drive.js';
import { mcpChat } from './mcp-chat.js';
import { mcpDrive, mcpFilesIo } from './mcp-files.js';
import { decodeEntities, htmlToText } from './mime.js';
import { googleSheets } from './sheets.js';
import { googleSlides } from './slides.js';

/** 受信トレイの「メイン」（REST 版と同じ範囲）。 */
const INBOX_MAIN = 'in:inbox category:primary';
/** 1 回の検索で受け取るスレッドの数の上限（Google の決まり）。 */
const THREADS_MAX = 50;
/** 一覧と未読で続きを読む頁の上限。1 頁で 10 回ぶんの量を使う。 */
const SEARCH_PAGES = 2;
/** 見回りで、前回からの分を探す頁の上限。 */
const SINCE_PAGES = 4;
/** 前回からの分を探すときに重ねる時間（取りこぼさないため）と、これより前なら探さずに直近を見直す日数。 */
const SINCE_OVERLAP_MS = 2 * 60_000;
const SINCE_MAX_MS = 7 * 86_400_000;
/** 添付の大きさの合計の上限（Google の決まり）。 */
const ATTACHMENTS_MAX_BYTES = 25 * 1024 * 1024;
/** 予定の続きを読む頁の上限（1 頁 250 件）。 */
const EVENT_PAGES = 4;
/** 一覧で返す ToDo の数の上限（REST 版と同じ）。 */
const TASKS_LIMIT = 100;
/** 空き時間を調べる細かさ（分）。これより短い空きは、埋まっているものとして扱う。 */
const FREE_MINUTES = 15;
/** 1 回に受け取る空きの数と、1 人について続きを調べる回数の上限。 */
const FREE_SLOTS = 100;
const FREE_ROUNDS = 10;
/** 空き時間を同時に調べる人数。 */
const FREE_PARALLEL = 4;

/** Google が検索の結果から省いたわけ。迷惑メールは、もともと見ない範囲なので知らせない。 */
const OMITTED_LABELS: Record<string, string> = {
  CONFIDENTIAL: '情報保護モード', ENCRYPTED: '暗号化', SUSPICIOUS_SENDER: '送信元が疑わしい', SUSPICIOUS_CONTENT: '中身が疑わしい',
  PROMPT_INJECTION_SUSPECTED: 'AI への指示が混ざっている疑い', DATA_PROTECTION_POLICY: '会社のデータの保護の決まり',
};

interface McpMessage {
  id?: string; threadId?: string; sender?: string; subject?: string; snippet?: string; date?: string; internalDate?: string;
  toRecipients?: string[]; ccRecipients?: string[]; attachments?: { filename?: string }[];
  labelIds?: string[]; plaintextBody?: string; htmlBody?: string; addressDisplayNames?: { emailAddress?: string; displayName?: string }[];
}
interface McpThread { id?: string; messages?: McpMessage[]; messageCount?: number }
interface McpWhen { date?: string; dateTime?: string }
interface McpTask { id?: string; title?: string; scheduledDate?: string; deadlineDate?: string; completed?: boolean; position?: number }
interface McpSlot { start?: McpWhen; end?: McpWhen; startTime?: string; endTime?: string }
interface McpEvent { id?: string; summary?: string; location?: string; status?: string; start?: McpWhen; end?: McpWhen; attendees?: { email?: string }[] }

/** まだ移していない操作。呼ばれたら断る。 */
function notYet<T extends object>(label: string, ready: Partial<T> = {}): T {
  return new Proxy(ready, {
    get: (target, op: string) => (target as Record<string, unknown>)[op] ?? (async () => {
      throw new ConnectorUnavailableError('not-implemented', `${label}のこの操作は、AI のための Google のつなぎでは、まだ使えません`);
    }),
  }) as T;
}

/** メールアドレスだけを取り出す（MCP の道具は、名前つきの書き方を受け付けない）。 */
function plainAddress(v: string): string {
  return (/<([^<>]+)>\s*$/.exec(v)?.[1] ?? v).trim();
}

/** 検索の日付（`YYYY/MM/DD`）。時差で漏れないよう 1 日前からにし、細かい時刻は受け取ってから絞る。 */
function searchDay(ms: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(ms - 86_400_000)).replaceAll('-', '/');
}

/** 時刻を、時差を付けない日本時間（`YYYY-MM-DDTHH:MM:SS`）にする。道具は時差の無い時刻と時間帯の名前を求める。 */
function jstLocal(v: string): string {
  // 時差の無い時刻は、日本時間として受け取っている（REST 版と同じ）
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) return v.length === 16 ? `${v}:00` : v;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw new Error(`日時を読めません: ${v}`);
  return new Date(t + 9 * 3_600_000).toISOString().slice(0, 19);
}

/** 日本時間の日（`YYYY-MM-DD`）。読めなければ `null`。 */
function jstDay(v: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(t)) : null;
}

function receivedMs(m: McpMessage): number {
  const n = Number(m.internalDate);
  return m.internalDate && Number.isFinite(n) ? n : Date.parse(m.date ?? '');
}

function toSummary(m: McpMessage, threadId: string | undefined): MailSummary {
  const labels = m.labelIds ?? [];
  const sender = m.sender ?? '';
  const name = m.addressDisplayNames?.find((a) => a.emailAddress === sender)?.displayName;
  const at = receivedMs(m);
  const thread = m.threadId ?? threadId;
  return {
    id: m.id ?? '', ...(thread ? { threadId: thread } : {}),
    from: name ? `${name} <${sender}>` : sender,
    subject: m.subject || '（件名なし）', snippet: decodeEntities(m.snippet ?? ''),
    receivedAt: Number.isFinite(at) ? new Date(at).toISOString() : '', unread: labels.includes('UNREAD'), labels,
  };
}

function toMessage(m: McpMessage, threadId: string | undefined): MailMessage {
  const names = (m.attachments ?? []).map((a) => a.filename ?? '').filter(Boolean);
  return { ...toSummary(m, threadId), body: m.plaintextBody || (m.htmlBody ? htmlToText(m.htmlBody) : ''), ...(names.length ? { attachmentNames: names } : {}) };
}

/** 見出しだけの形。配信のメールの印（`List-Unsubscribe` など）は道具が返さないので、プロモーションのラベルだけで見分ける。 */
function toHead(m: McpMessage, threadId: string): MailHead {
  const s = toSummary(m, threadId);
  const named = (v: string) => {
    const name = m.addressDisplayNames?.find((a) => a.emailAddress === v)?.displayName;
    return name ? `${name} <${v}>` : v;
  };
  return {
    id: s.id, threadId, from: s.from, to: (m.toRecipients ?? []).map(named), cc: (m.ccRecipients ?? []).map(named),
    subject: s.subject, snippet: s.snippet, receivedAt: s.receivedAt, labels: s.labels, bulk: s.labels.includes('CATEGORY_PROMOTIONS'),
  };
}

/**
 * 検索の `after:`・`before:` の秒の時刻を、日付に直す（道具の説明には日付しか無い）。広めに探し、`keep` で元の時刻に絞る。
 */
function secondsToDays(query: string): { query: string; keep: (m: MailSummary) => boolean } {
  let from = -Infinity;
  let to = Infinity;
  const out = query.replace(/\b(after|before):(\d{9,11})\b/g, (_all, op: string, sec: string) => {
    const ms = Number(sec) * 1000;
    if (op === 'after') { from = Math.max(from, ms); return `after:${searchDay(ms)}`; }
    to = Math.min(to, ms);
    return `before:${searchDay(ms + 3 * 86_400_000)}`;
  });
  return { query: out, keep: (m) => { const at = Date.parse(m.receivedAt); return !(at < from) && !(at >= to); } };
}

function toEvent(e: McpEvent): CalendarEvent {
  const at = (w: McpWhen | undefined) => w?.dateTime ?? (w?.date ? new Date(`${w.date}T00:00:00+09:00`).toISOString() : '');
  return {
    id: e.id ?? '', title: e.summary || '（件名なし）', start: at(e.start), end: at(e.end),
    attendees: (e.attendees ?? []).map((a) => a.email).filter((x): x is string => !!x), location: e.location ?? null,
    ...(!e.start?.dateTime && e.start?.date ? { allDay: true } : {}),
  };
}

/** ToDo 1 つ。Google の「日付」を期限として読む（REST 版と同じもの）。無ければ「期限」の日。 */
function toTask(t: McpTask): TaskItem {
  const date = t.scheduledDate || t.deadlineDate || '';
  return { id: t.id ?? '', title: t.title || '（無題）', due: /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T23:59:59+09:00` : null, completed: t.completed === true };
}

/** 時刻（ミリ秒）。時差が無ければ日本時間、日だけなら日本時間の 0 時。読めなければ `NaN`。 */
function instant(w: McpWhen | undefined, old: string | undefined): number {
  const v = w?.dateTime ?? old ?? (w?.date ? `${w.date}T00:00:00` : '');
  return Date.parse(/T.*(Z|[+-]\d{2}:?\d{2})$/.test(v) ? v : `${v}+09:00`);
}

/** 省かれたメールがあれば控える（黙って捨てると、すべて読めたように見える）。 */
function noteOmitted(res: Record<string, unknown>): void {
  const counts = ((res['omittedContent'] as { omittedReasonCounts?: { reason?: string; omittedCount?: number }[] } | undefined)?.omittedReasonCounts ?? [])
    .filter((c) => c.reason !== 'SPAM' && (c.omittedCount ?? 0) > 0);
  if (!counts.length) return;
  const why = counts.map((c) => `${OMITTED_LABELS[c.reason ?? ''] ?? '理由は分かりません'} ${c.omittedCount} 件`).join('・');
  noteGoogleGap(`Google が安全のために省いたメールがあります（${why}。ほかにもあるかもしれません）。AI からは読めないので、本人に Gmail で確かめてもらってください`);
}

const newestFirst = (a: MailSummary, b: MailSummary) => b.receivedAt.localeCompare(a.receivedAt);
const clamp = (limit: number | undefined, fallback: number) => Math.min(Math.max(Math.floor(limit ?? fallback) || fallback, 1), THREADS_MAX);

/**
 * AI のための Google の接続口。本人の AI のための許可で動く。
 *
 * @remarks
 * 送信と予定の変更は、M2Office の承認が済んだ道具からだけ呼ばれる（危険度 external-send・internal-write。REST 版と同じ）。
 * Google の確かめの問いは {@link GoogleMcpClient} が例外で伝え、ここでは扱わない。
 */
export class GoogleMcpConnector implements WorkspaceConnector {
  readonly drive: WorkspaceConnector['drive'];
  readonly docs: WorkspaceConnector['docs'];
  readonly sheets: WorkspaceConnector['sheets'];
  readonly slides: WorkspaceConnector['slides'];

  readonly chat: WorkspaceConnector['chat'];

  /** @param domainOf 会社の Google Workspace のドメイン（Chat のメンバーに社外の人がいるかを見る）。分からなければ `null` */
  constructor(private readonly client: GoogleMcpClient, domainOf: (tenantId: string) => Promise<string | null> = async () => null) {
    // 書式・見た目・組み立ては REST 版と同じもの。Google への届け方だけが違う
    const io = mcpFilesIo(client);
    this.drive = mcpDrive(client);
    this.docs = googleDocs(io);
    this.sheets = googleSheets(io);
    this.slides = googleSlides(io);
    this.chat = notYet<WorkspaceConnector['chat']>('Chat', mcpChat(client, domainOf));
  }

  sourceFor(): 'google' { return 'google'; }

  private async threads(p: ConnectorPrincipal, query: string, view: string, pages: number, pageSize = THREADS_MAX): Promise<{ threads: McpThread[]; more: boolean }> {
    const threads: McpThread[] = [];
    let pageToken = '';
    for (let i = 0; i < pages; i++) {
      const res = await this.client.call(p, 'gmail', 'search_threads', { query, pageSize, view, ...(pageToken ? { pageToken } : {}) });
      noteOmitted(res);
      threads.push(...((res['threads'] ?? []) as McpThread[]));
      pageToken = String(res['nextPageToken'] ?? '');
      if (!pageToken) break;
    }
    return { threads, more: !!pageToken };
  }

  /** 受信トレイの「メイン」のメール。スレッドで返るので、受け取ったメールだけに分ける。 */
  private async inbox(p: ConnectorPrincipal, extra: string, since: string | undefined): Promise<{ items: MailSummary[]; more: boolean }> {
    const from = since ? Date.parse(since) : NaN;
    const query = [INBOX_MAIN, extra, ...(Number.isFinite(from) ? [`after:${searchDay(from)}`] : [])].filter(Boolean).join(' ');
    const { threads, more } = await this.threads(p, query, 'THREAD_VIEW_MINIMAL', SEARCH_PAGES);
    const items = threads.flatMap((t) => (t.messages ?? []).map((m) => toSummary(m, t.id)))
      .filter((m) => m.labels.includes('INBOX') && (!Number.isFinite(from) || Date.parse(m.receivedAt) >= from))
      .sort(newestFirst);
    return { items, more };
  }

  /**
   * `since`（ミリ秒）から後に、「メイン」に届いたか、本人が送ったスレッド。ふつうは検索 1 回（10 回ぶん）で済む。
   *
   * @remarks 検索は 1 スレッドに 5 通までしか返さない。すべて返っていれば `heads` に入れ、足りなければ読む側に取り直させる
   */
  private async since(p: ConnectorPrincipal, since: number): Promise<{ threadIds: string[]; heads: Map<string, MailHead[]> }> {
    const query = `((${INBOX_MAIN}) OR in:sent) after:${searchDay(since)}`;
    const found: { id: string; heads: MailHead[]; whole: boolean; fresh: boolean }[] = [];
    let pageToken = '';
    for (let i = 0; i < SINCE_PAGES; i++) {
      const res = await this.client.call(p, 'gmail', 'search_threads', { query, pageSize: THREADS_MAX, view: 'THREAD_VIEW_MINIMAL', ...(pageToken ? { pageToken } : {}) });
      noteOmitted(res);
      const page = ((res['threads'] ?? []) as McpThread[]).filter((t) => t.id).map((t) => {
        const heads = (t.messages ?? []).map((m) => toHead(m, t.id!)).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
        return { id: t.id!, heads, whole: heads.length > 0 && (t.messageCount ?? heads.length) <= heads.length, fresh: heads.some((h) => Date.parse(h.receivedAt) >= since) };
      });
      found.push(...page);
      pageToken = String(res['nextPageToken'] ?? '');
      // 新しい順に返るので、前に見た分まで来ていれば、続きは要らない
      if (!pageToken || page.some((t) => t.whole && !t.fresh)) break;
    }
    // 5 通を超えるスレッドは、新しい 1 通が返っていないことがある。前に見た分より上に並んでいれば、変わったかもしれないので取り直させる
    const firstOld = found.findIndex((t) => t.whole && !t.fresh);
    const edge = Math.max(firstOld < 0 ? found.length : firstOld, found.findLastIndex((t) => t.fresh));
    const changed = found.filter((t, i) => t.fresh || (!t.whole && i < edge));
    return { threadIds: [...new Set(changed.map((t) => t.id))], heads: new Map(changed.filter((t) => t.whole).map((t) => [t.id, t.heads])) };
  }

  mail = notYet<WorkspaceConnector['mail']>('メール', {
    list: async (p, opts) => (await this.inbox(p, '', opts.since)).items.slice(0, clamp(opts.limit, 20)),
    unread: async (p, opts) => {
      const { items, more } = await this.inbox(p, 'is:unread', opts.since);
      const unread = items.filter((m) => m.unread);
      return { total: unread.length, more, items: unread.slice(0, clamp(opts.limit, 5)) };
    },
    get: async (p, id) => {
      const m = await this.orNull(this.client.call(p, 'gmail', 'get_message', { messageId: id, messageFormat: 'FULL_CONTENT' })) as McpMessage | null;
      return m?.id ? toMessage(m, m.threadId) : null;
    },
    // スレッドごとに、いちばん新しい 1 通を返す（どの 1 通が条件に合ったかは、道具からは分からない）
    search: async (p, q) => {
      const limit = clamp(q.limit, 20);
      const { query, keep } = secondsToDays(q.query);
      const { threads } = await this.threads(p, query, 'THREAD_VIEW_SUMMARY', 1, limit);
      return threads.flatMap((t) => (t.messages ?? []).slice(-1).map((m) => toSummary(m, t.id))).filter(keep).sort(newestFirst).slice(0, limit);
    },
    thread: async (p, threadId, opts) => {
      if (!/^[A-Za-z0-9_-]+$/.test(threadId)) return [];
      const t = await this.orNull(this.client.call(p, 'gmail', 'get_thread', { threadId, messageFormat: 'FULL_CONTENT' })) as McpThread | null;
      return (t?.messages ?? []).map((m) => ({ ...toMessage(m, threadId), ...(opts?.html && m.htmlBody ? { html: m.htmlBody } : {}) }));
    },
    // 履歴の道具が無いので、「前に見た時刻」を番号の代わりにする
    historyStart: async () => `t${Date.now()}`,
    historySince: async (p, start) => {
      const last = Number(/^t(\d+)$/.exec(start)?.[1] ?? NaN);
      const now = Date.now();
      if (!Number.isFinite(last) || now - last > SINCE_MAX_MS) return null;
      return { historyId: `t${now}`, ...await this.since(p, last - SINCE_OVERLAP_MS) };
    },
    threadIdsOf: async (p, query, limit) => {
      const { threads } = await this.threads(p, query, 'THREAD_VIEW_IDS_ONLY', Math.ceil(limit / THREADS_MAX), Math.min(limit, THREADS_MAX));
      return threads.map((t) => t.id ?? '').filter(Boolean).slice(0, limit);
    },
    threadHeads: async (p, threadId) => {
      if (!/^[A-Za-z0-9_-]+$/.test(threadId)) return [];
      const t = await this.orNull(this.client.call(p, 'gmail', 'get_thread', { threadId, messageFormat: 'MINIMAL' })) as McpThread | null;
      return (t?.messages ?? []).map((m) => toHead(m, threadId));
    },
    send: async (p, mail) => {
      if (mail.listUnsubscribe) throw new ConnectorUnavailableError('not-implemented', '配信の停止の印を付けたメールは、AI のための Google のつなぎでは送れません');
      const files = mail.attachments ?? [];
      if (files.reduce((n, a) => n + a.bytes.byteLength, 0) > ATTACHMENTS_MAX_BYTES) {
        throw new Error('添付が大きすぎるため、送れませんでした（合わせて 25 MB まで）。Google ドライブに置いて、リンクを送ってください');
      }
      const res = await this.client.call(p, 'gmail', 'send_message', {
        to: mail.to.map(plainAddress), cc: mail.cc.map(plainAddress), subject: mail.subject, body: mail.body,
        ...(mail.replyTo ? { replyToMessageId: mail.replyTo } : {}),
        ...(files.length ? { attachments: files.map((a) => ({ filename: a.name, mimeType: a.mime, content: Buffer.from(a.bytes).toString('base64') })) } : {}),
      });
      return { messageId: String(res['id'] ?? ''), ...(res['threadId'] ? { threadId: String(res['threadId']) } : {}) };
    },
    createDraft: async (p, draft) => {
      const res = await this.client.call(p, 'gmail', 'create_draft', {
        to: draft.to ? [plainAddress(draft.to)] : [], subject: draft.subject, body: draft.body, ...(draft.replyTo ? { replyToMessageId: draft.replyTo } : {}),
      });
      return { draftId: String(res['id'] ?? '') };
    },
  });

  calendar = notYet<WorkspaceConnector['calendar']>('カレンダー', {
    list: async (p, range) => {
      const out: McpEvent[] = [];
      let pageToken = '';
      for (let i = 0; i < EVENT_PAGES; i++) {
        const res = await this.client.call(p, 'calendar', 'list_events', {
          startTime: jstLocal(range.from), endTime: jstLocal(range.to), timeZone: 'Asia/Tokyo', orderBy: 'startTime', pageSize: 250, ...(pageToken ? { pageToken } : {}),
        });
        out.push(...((res['events'] ?? []) as McpEvent[]));
        pageToken = String(res['nextPageToken'] ?? '');
        if (!pageToken) break;
      }
      return out.filter((e) => e.status !== 'cancelled').map(toEvent);
    },
    freeBusy: async (p, q) => {
      const from = Date.parse(q.from);
      const to = Date.parse(q.to);
      if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error('空き時間を調べる期間を読めません');
      const busy: BusySlot[] = [];
      const unknown: string[] = [];
      for (let i = 0; i < q.emails.length; i += FREE_PARALLEL) {
        const part = q.emails.slice(i, i + FREE_PARALLEL);
        const got = await Promise.all(part.map((email) => this.busyOf(p, email, from, to)));
        got.forEach((slots, n) => (slots ? busy.push(...slots) : unknown.push(part[n]!)));
      }
      return { busy, unknown };
    },
    create: async (p, ev) => {
      const res = await this.client.call(p, 'calendar', 'create_event', {
        summary: ev.title, ...this.when(ev), timeZone: 'Asia/Tokyo', attendees: ev.attendees.map((email) => ({ email })), notificationLevel: 'ALL',
        ...(ev.location ? { location: ev.location } : {}), ...(ev.description ? { description: ev.description } : {}),
      });
      return { eventId: String(res['id'] ?? '') };
    },
    update: async (p, ev) => {
      let people: Record<string, unknown> = {};
      if (ev.attendees !== undefined) {
        // 道具は、足す人と外す人を別々に受け取る。今の参加者と見比べる
        const now = await this.orNull(this.client.call(p, 'calendar', 'get_event', { eventId: ev.eventId })) as McpEvent | null;
        if (!now) return null;
        const before = (now.attendees ?? []).map((a) => (a.email ?? '').toLowerCase()).filter(Boolean);
        const after = ev.attendees.map((a) => a.toLowerCase());
        const added = ev.attendees.filter((a) => !before.includes(a.toLowerCase()));
        const removed = before.filter((a) => !after.includes(a));
        people = { ...(added.length ? { addedAttendees: added.map((email) => ({ email })) } : {}), ...(removed.length ? { removedAttendeeEmails: removed } : {}) };
      }
      const res = await this.orNull(this.client.call(p, 'calendar', 'update_event', {
        eventId: ev.eventId, notificationLevel: 'ALL', ...people, ...this.when(ev), ...(ev.start !== undefined || ev.end !== undefined ? { timeZone: 'Asia/Tokyo' } : {}),
        ...(ev.title !== undefined ? { summary: ev.title } : {}), ...(ev.location !== undefined ? { location: ev.location } : {}),
        ...(ev.description !== undefined ? { description: ev.description } : {}),
      }));
      return res ? { eventId: String(res['id'] ?? ev.eventId) } : null;
    },
    cancel: async (p, ev) => {
      const res = await this.orNull(this.client.call(p, 'calendar', 'delete_event', { eventId: ev.eventId, notificationLevel: 'ALL' }));
      return res ? { eventId: ev.eventId } : null;
    },
  });

  tasks = notYet<WorkspaceConnector['tasks']>('ToDo', {
    // 本人の既定のリストだけを扱う（REST 版と同じ）
    list: async (p, opts) => {
      const res = await this.client.call(p, 'tasks', 'list_tasks', { filter: { taskListId: '~default', state: opts.includeCompleted ? 'ALL' : 'UNCOMPLETED' }, pageSize: TASKS_LIMIT });
      return ((res['tasks'] ?? []) as McpTask[]).sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || 0).map(toTask);
    },
    create: async (p, t) => {
      const due = t.due ? jstDay(t.due) : null;
      const res = await this.client.call(p, 'tasks', 'create_task', { title: t.title, taskListId: '~default', ...(due ? { scheduledDate: due, timeZone: 'Asia/Tokyo' } : {}) });
      return { taskId: String(res['id'] ?? '') };
    },
    complete: async (p, t) => ((await this.orNull(this.client.call(p, 'tasks', 'complete_task', { taskId: t.taskId }))) ? { taskId: t.taskId } : null),
  });

  directory = notYet<WorkspaceConnector['directory']>('社内の名簿', {
    // 道具が返すのは名前とメールだけ。部署と役職は「分からない」のままにする
    search: async (p, q) => {
      const res = await this.client.call(p, 'people', 'search_directory_people', { query: q.query, pageSize: Math.min(Math.max(q.limit ?? 20, 1), 100), sources: ['DOMAIN_PROFILE'] });
      return ((res['results'] ?? []) as { name?: string; email?: string }[]).filter((r) => r.email)
        .map((r) => ({ name: r.name || r.email!, email: r.email!, department: null, title: null }));
    },
  });

  meet = notYet<WorkspaceConnector['meet']>('会議の記録');
  forms = notYet<WorkspaceConnector['forms']>('フォーム');
  contacts = notYet<WorkspaceConnector['contacts']>('連絡先');

  /**
   * 1 人の埋まっている時間。Google の道具は**空いている枠**しか返さないので、それ以外を埋まっているものとする。
   *
   * @returns 予定を見られない人・調べ切れなかった人は `null`（空いているとみなさない。仕様書 第14.3.4節）
   * @remarks 一度に返る枠の数が限られていても取りこぼさないよう、最後の枠の後ろから続きを調べる
   */
  private async busyOf(p: ConnectorPrincipal, email: string, from: number, to: number): Promise<BusySlot[] | null> {
    const iso = (ms: number) => new Date(ms).toISOString();
    const free: [number, number][] = [];
    let at = from;
    let done = to - at < FREE_MINUTES * 60_000;
    for (let i = 0; !done && i < FREE_ROUNDS; i++) {
      let res: Record<string, unknown>;
      try {
        res = await this.client.call(p, 'calendar', 'suggest_time', {
          attendeeEmails: [email], startTime: jstLocal(iso(at)), endTime: jstLocal(iso(to)), timeZone: 'Asia/Tokyo', durationMinutes: FREE_MINUTES, preferences: { pageSize: FREE_SLOTS },
        });
      } catch (err) {
        if (err instanceof GoogleMcpToolError) return null;
        throw err;
      }
      if (((res['omittedAttendees'] ?? []) as unknown[]).length > 0) return null;
      const slots = ((res['timeSlots'] ?? []) as McpSlot[]).map((s) => [instant(s.start, s.startTime), instant(s.end, s.endTime)] as [number, number]);
      if (slots.some(([s, e]) => !Number.isFinite(s) || !Number.isFinite(e))) return null;
      const next = Math.max(at, ...slots.map(([, e]) => e));
      free.push(...slots);
      done = next === at || to - next < FREE_MINUTES * 60_000;
      at = next;
    }
    if (!done) return null;
    const busy: BusySlot[] = [];
    let edge = from;
    for (const [s, e] of [...free.sort((a, b) => a[0] - b[0]), [to, to] as const]) {
      const start = Math.min(s, to);
      if (start > edge) busy.push({ email, start: iso(edge), end: iso(start) });
      edge = Math.max(edge, e);
    }
    return busy;
  }

  /** 予定の始まりと終わり。終日なら日だけを渡す。 */
  private when(ev: { start?: string; end?: string; allDay?: boolean }): Record<string, unknown> {
    const at = (v: string) => (ev.allDay ? `${v.slice(0, 10)}T00:00:00` : jstLocal(v));
    return {
      ...(ev.start !== undefined ? { startTime: at(ev.start) } : {}), ...(ev.end !== undefined ? { endTime: at(ev.end) } : {}),
      ...(ev.allDay && (ev.start !== undefined || ev.end !== undefined) ? { allDay: true } : {}),
    };
  }

  /** 見つからないときだけ `null` にする。ほかの失敗はそのまま伝える。 */
  private async orNull(call: Promise<Record<string, unknown>>): Promise<Record<string, unknown> | null> {
    try {
      return await call;
    } catch (err) {
      if (err instanceof GoogleMcpToolError && err.notFound) return null;
      throw err;
    }
  }
}

