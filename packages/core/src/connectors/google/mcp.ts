/**
 * @file 接続口の MCP 版（仕様書 第14.3.6.5節、ADR-0199）。AI が動かす Google の読み書きを、Google の MCP の道具で行う。
 *
 * メール（一覧・検索・本文・下書き・送信。添付つきも）・予定（一覧・作成・変更・取りやめ）・ドライブ・文書・表・スライドを持つ。
 * ほかの操作は「まだ使えない」と断る。**REST では代わりに行わない**（仕様書 第14.3.6.1節の 2）。
 */

import { GoogleMcpToolError, type GoogleMcpClient } from '../../google/agent/client.js';
import { ConnectorUnavailableError, type CalendarEvent, type ConnectorPrincipal, type MailMessage, type MailSummary, type WorkspaceConnector } from '../types.js';
import { googleDocs } from './drive.js';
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
/** 添付の大きさの合計の上限（Google の決まり）。 */
const ATTACHMENTS_MAX_BYTES = 25 * 1024 * 1024;
/** 予定の続きを読む頁の上限（1 頁 250 件）。 */
const EVENT_PAGES = 4;

interface McpMessage {
  id?: string; threadId?: string; sender?: string; subject?: string; snippet?: string; date?: string; internalDate?: string;
  labelIds?: string[]; plaintextBody?: string; htmlBody?: string; addressDisplayNames?: { emailAddress?: string; displayName?: string }[];
}
interface McpThread { id?: string; messages?: McpMessage[] }
interface McpWhen { date?: string; dateTime?: string }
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
  return { ...toSummary(m, threadId), body: m.plaintextBody || (m.htmlBody ? htmlToText(m.htmlBody) : '') };
}

function toEvent(e: McpEvent): CalendarEvent {
  const at = (w: McpWhen | undefined) => w?.dateTime ?? (w?.date ? new Date(`${w.date}T00:00:00+09:00`).toISOString() : '');
  return {
    id: e.id ?? '', title: e.summary || '（件名なし）', start: at(e.start), end: at(e.end),
    attendees: (e.attendees ?? []).map((a) => a.email).filter((x): x is string => !!x), location: e.location ?? null,
    ...(!e.start?.dateTime && e.start?.date ? { allDay: true } : {}),
  };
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

  constructor(private readonly client: GoogleMcpClient) {
    // 書式・見た目・組み立ては REST 版と同じもの。Google への届け方だけが違う
    const io = mcpFilesIo(client);
    this.drive = mcpDrive(client);
    this.docs = googleDocs(io);
    this.sheets = googleSheets(io);
    this.slides = googleSlides(io);
  }

  sourceFor(): 'google' { return 'google'; }

  private async threads(p: ConnectorPrincipal, query: string, view: string, pages: number, pageSize = THREADS_MAX): Promise<{ threads: McpThread[]; more: boolean }> {
    const threads: McpThread[] = [];
    let pageToken = '';
    for (let i = 0; i < pages; i++) {
      const res = await this.client.call(p, 'gmail', 'search_threads', { query, pageSize, view, ...(pageToken ? { pageToken } : {}) });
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
      const { threads } = await this.threads(p, q.query, 'THREAD_VIEW_SUMMARY', 1, limit);
      return threads.flatMap((t) => (t.messages ?? []).slice(-1).map((m) => toSummary(m, t.id))).sort(newestFirst).slice(0, limit);
    },
    thread: async (p, threadId, opts) => {
      if (!/^[A-Za-z0-9_-]+$/.test(threadId)) return [];
      const t = await this.orNull(this.client.call(p, 'gmail', 'get_thread', { threadId, messageFormat: 'FULL_CONTENT' })) as McpThread | null;
      return (t?.messages ?? []).map((m) => ({ ...toMessage(m, threadId), ...(opts?.html && m.htmlBody ? { html: m.htmlBody } : {}) }));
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

  tasks = notYet<WorkspaceConnector['tasks']>('ToDo');
  chat = notYet<WorkspaceConnector['chat']>('Chat');
  directory = notYet<WorkspaceConnector['directory']>('社内の名簿');
  meet = notYet<WorkspaceConnector['meet']>('会議の記録');
  forms = notYet<WorkspaceConnector['forms']>('フォーム');
  contacts = notYet<WorkspaceConnector['contacts']>('連絡先');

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

