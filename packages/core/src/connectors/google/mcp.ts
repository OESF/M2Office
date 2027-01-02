/**
 * @file 接続口の MCP 版（仕様書 第14.3.6.5節、ADR-0199）。AI が動かす Google の読み書きを、Google の MCP の道具で行う。
 *
 * メール（一覧・検索・本文・下書き・送信。添付つきも）・予定（一覧・作成・変更・取りやめ）・ドライブ・文書・表・スライドを持つ。
 * ToDo・Chat・社内の名簿・空き時間・会議の記録も持つ。フォーム・連絡先などは「使えない」と断る。**REST では代わりに行わない**（仕様書 第14.3.6.1節の 2）。
 */

import { GoogleMcpToolError, type GoogleMcpClient } from '../../google/agent/client.js';
import { ConnectorUnavailableError, type BusySlot, type CalendarEvent, type ConnectorPrincipal, type MailHead, type MailMessage, type MailSummary, type TaskItem, type WorkspaceConnector } from '../types.js';
import { googleDocs } from './drive.js';
import { userLabels } from './labels.js';
import { mcpChat } from './mcp-chat.js';
import { mcpDrive, mcpFilesIo } from './mcp-files.js';
import { mcpMeet } from './mcp-meet.js';
import { CONVERSATION_MAIL, THREADS_MAX, noteOmitted, searchDay, threadsSince, toHead, toSummary, type McpMessage, type McpThread } from './mcp-threads.js';
import { instant, jstLocal, type McpWhen } from './mcp-time.js';
import { htmlToText } from './mime.js';
import { isRoomAddress, nextAttendees, roomAddresses, splitAttendees, type GoogleAttendee } from './rooms.js';
import { googleSheets } from './sheets.js';
import { googleSlides } from './slides.js';

/** 受信トレイの「メイン」（REST 版と同じ範囲）。 */
const INBOX_MAIN = 'in:inbox category:primary';
/** 一覧と未読で続きを読む頁の上限。1 頁で 10 回ぶんの量を使う。 */
const SEARCH_PAGES = 2;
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

interface McpTask { id?: string; title?: string; scheduledDate?: string; deadlineDate?: string; completed?: boolean; position?: number }
interface McpSlot { start?: McpWhen; end?: McpWhen; startTime?: string; endTime?: string }
interface McpEvent { id?: string; htmlLink?: string; summary?: string; location?: string; status?: string; start?: McpWhen; end?: McpWhen; attendees?: GoogleAttendee[] }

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

/** 日本時間の日（`YYYY-MM-DD`）。読めなければ `null`。 */
function jstDay(v: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(t)) : null;
}

function toMessage(m: McpMessage, threadId: string | undefined): MailMessage {
  const names = (m.attachments ?? []).map((a) => a.filename ?? '').filter(Boolean);
  return { ...toSummary(m, threadId), body: m.plaintextBody || (m.htmlBody ? htmlToText(m.htmlBody) : ''), ...(names.length ? { attachmentNames: names } : {}) };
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
    ...splitAttendees(e.attendees), location: e.location ?? null,
    ...(!e.start?.dateTime && e.start?.date ? { allDay: true } : {}),
    ...(e.htmlLink ? { url: e.htmlLink } : {}),
  };
}

/** ToDo 1 つ。Google の「日付」を期限として読む（REST 版と同じもの）。無ければ「期限」の日。 */
function toTask(t: McpTask): TaskItem {
  const date = t.scheduledDate || t.deadlineDate || '';
  return { id: t.id ?? '', title: t.title || '（無題）', due: /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T23:59:59+09:00` : null, completed: t.completed === true };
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
  readonly meet: WorkspaceConnector['meet'];

  /** @param domainOf 会社の Google Workspace のドメイン（Chat のメンバーに社外の人がいるかを見る）。分からなければ `null` */
  constructor(private readonly client: GoogleMcpClient, domainOf: (tenantId: string) => Promise<string | null> = async () => null) {
    // 書式・見た目・組み立ては REST 版と同じもの。Google への届け方だけが違う
    const io = mcpFilesIo(client);
    this.drive = mcpDrive(client);
    this.docs = googleDocs(io);
    this.sheets = googleSheets(io);
    this.slides = googleSlides(io);
    this.chat = notYet<WorkspaceConnector['chat']>('Chat', mcpChat(client, domainOf));
    this.meet = mcpMeet(client);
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
    labelNames: async (p) => {
      const res = await this.client.call(p, 'gmail', 'list_labels', {});
      return userLabels(((res['labels'] ?? []) as { labelId?: string; id?: string; name?: string; type?: string }[]).map((l) => ({ ...l, id: l.labelId ?? l.id })));
    },
    historySince: async (p, start) => {
      const last = Number(/^t(\d+)$/.exec(start)?.[1] ?? NaN);
      const now = Date.now();
      if (!Number.isFinite(last) || now - last > SINCE_MAX_MS) return null;
      return { historyId: `t${now}`, ...await threadsSince(this.client, p, `(${INBOX_MAIN}) OR in:sent`, last - SINCE_OVERLAP_MS) };
    },
    threadIdsOf: async (p, query, limit) => {
      const { threads } = await this.threads(p, query, 'THREAD_VIEW_IDS_ONLY', Math.ceil(limit / THREADS_MAX), Math.min(limit, THREADS_MAX));
      return threads.map((t) => t.id ?? '').filter(Boolean).slice(0, limit);
    },
    // やり取りを資料にする見回り（第44.18節）。検索の日付は日の単位なので、広めに探す。もう見たやり取りは、呼ぶ側が最後のメールで見分ける
    threadPage: async (p, q) => {
      const after = Number(q.after) * 1000;
      if (q.before === undefined && Number.isFinite(after)) return { ids: (await threadsSince(this.client, p, CONVERSATION_MAIL, after)).threadIds, next: null };
      const query = [
        CONVERSATION_MAIL, ...(Number.isFinite(after) ? [`after:${searchDay(after)}`] : []),
        ...(q.before !== undefined ? [`before:${searchDay(q.before * 1000 + 2 * 86_400_000)}`] : []),
      ].join(' ');
      const res = await this.client.call(p, 'gmail', 'search_threads', {
        query, pageSize: Math.min(clamp(q.limit, 25), THREADS_MAX), view: 'THREAD_VIEW_IDS_ONLY', ...(q.pageToken ? { pageToken: q.pageToken } : {}),
      });
      return { ids: ((res['threads'] ?? []) as McpThread[]).map((t) => t.id ?? '').filter(Boolean), next: res['nextPageToken'] ? String(res['nextPageToken']) : null };
    },
    threadHeads: async (p, threadId) => {
      if (!/^[A-Za-z0-9_-]+$/.test(threadId)) return [];
      const t = await this.orNull(this.client.call(p, 'gmail', 'get_thread', { threadId, messageFormat: 'MINIMAL' })) as McpThread | null;
      return (t?.messages ?? []).map((m) => toHead(m, threadId));
    },
    send: async (p, mail) => {
      // `listUnsubscribe` の見出しは、道具では付けられない。停止の URL は本文の末尾にも入っているので、そのまま送る（仕様書 第27.9.1節）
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
    get: async (p, q) => {
      const e = await this.orNull(this.client.call(p, 'calendar', 'get_event', { eventId: q.eventId })) as McpEvent | null;
      return e && e.status !== 'cancelled' ? toEvent(e) : null;
    },
    rooms: async (p) => {
      const res = await this.client.call(p, 'calendar', 'list_calendars', { pageSize: 250 });
      return ((res['calendars'] ?? []) as { id?: string; summary?: string }[]).filter((c) => isRoomAddress(c.id ?? '')).map((c) => ({ email: c.id!.toLowerCase(), name: c.summary ?? '' }));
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
        summary: ev.title, ...this.when(ev), timeZone: 'Asia/Tokyo', notificationLevel: 'ALL',
        attendees: [...ev.attendees.map((email) => ({ email })), ...roomAddresses(ev.rooms).map((email) => ({ email, resource: true }))],
        ...(ev.location ? { location: ev.location } : {}), ...(ev.description ? { description: ev.description } : {}),
      });
      return { eventId: String(res['id'] ?? '') };
    },
    update: async (p, ev) => {
      let people: Record<string, unknown> = {};
      if (ev.attendees !== undefined || ev.rooms) {
        // 道具は、足す人と外す人を別々に受け取る。今の参加者と見比べる（人だけを渡されたら、会議室は残す）
        const now = await this.orNull(this.client.call(p, 'calendar', 'get_event', { eventId: ev.eventId })) as McpEvent | null;
        if (!now) return null;
        const before = (now.attendees ?? []).map((a) => ({ ...a, email: (a.email ?? '').toLowerCase() })).filter((a) => a.email);
        const next = nextAttendees(before, ev.attendees, ev.rooms);
        // いる会議室に返事をもらい直すときは、外してから足せないので、そのままにする
        const added = next.filter((a) => !before.some((b) => b.email === a.email!.toLowerCase())).map((a) => ({ email: a.email!, ...(a.resource ? { resource: true } : {}) }));
        const removed = before.map((b) => b.email).filter((email) => !next.some((a) => a.email!.toLowerCase() === email));
        people = { ...(added.length ? { addedAttendees: added } : {}), ...(removed.length ? { removedAttendeeEmails: removed } : {}) };
      }
      const res = await this.orNull(this.client.call(p, 'calendar', 'update_event', {
        eventId: ev.eventId, notificationLevel: ev.quiet ? 'NONE' : 'ALL', ...people, ...this.when(ev), ...(ev.start !== undefined || ev.end !== undefined ? { timeZone: 'Asia/Tokyo' } : {}),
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

