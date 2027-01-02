/**
 * @file 接続口の `google` 実装（仕様書 第14.3.4節、ADR-0022）。
 *
 * Gmail・カレンダー・ToDo・Chat・ドライブ・ドキュメント・スプレッドシート・スライド・Meet を本物にする。
 * 残りのサービスは「準備中」と断る。見本のデータで代わりに動かさない。
 * どの呼び出しも、依頼した本人の Google の許可で行う（不変則 I-9）。
 */

import type { Repository } from '../../repository/types.js';
import type { SecretBox } from '../../secrets/box.js';
import {
  ConnectorUnavailableError, type BusySlot, type CalendarConnector, type CalendarEvent, type CalendarRoom, type ConnectorPrincipal, type MailAttachment, type MailAttachmentList, type MailAttachmentQuery, type MailHead, type MailMessage,
  type MailSummary, type TaskItem, type WorkspaceConnector,
} from '../types.js';
import { isRoomAddress, nextAttendees, roomAddresses, splitAttendees, type GoogleAttendee } from './rooms.js';
import { GOOGLE_API_ENDPOINTS, GoogleTokenSource, callGoogle, type GoogleApiEndpoints } from './http.js';
import { buildRawMessage, decodeEntities, decodeHeaderWords, extractBody, extractHtml, fromBase64Url, inlineCidImages, header, isBulkMail, mailAttachmentListOf, senderAuthenticated, type GmailPart } from './mime.js';
import { externalOf, pickSpace, spaceIdOf, toChatText } from './chat.js';
import { userLabels } from './labels.js';
import { googleDocs, googleDrive } from './drive.js';
import { CONVERSATION_MAIL } from './mcp-threads.js';
import { googleSheets } from './sheets.js';
import { restFilesIo } from './files-io.js';
import { googleSlides } from './slides.js';
import { googleContacts } from './people.js';
import { googleMeet } from './meet.js';

/** スペースの一覧を読む上限（ページの数）。1 ページ 1,000 件。 */
const CHAT_SPACE_PAGES = 5;

/** 一覧で一度に返すメールの上限（仕様書 第14.3.4節）。 */
const MAIL_LIMIT_MAX = 50;

/**
 * 秘書と業務が見るメールの範囲。受信トレイの「メイン」だけ（仕様書 第14.3.4節「Gmail」）。
 *
 * @remarks
 * 受信トレイ全体（`INBOX`）には、プロモーション・ソーシャル・新着・フォーラムに振り分けられたものまで入る。
 * 2026-09-26 に oesf で、受信トレイ全体の未読が 5000 通を超え、「メイン」の未読は 13 通だった（三浦さんが画面で見ている数と合う）
 */
const INBOX_MAIN = 'in:inbox category:primary';

/** 未読を数えるときに読む頁の上限（1 頁 500 通）。 */
const UNREAD_COUNT_PAGES = 2;

/** 資料に集める添付のあるメール（受け取ったものだけ。ごみ箱と迷惑メールは一覧の API が初めから含めない。仕様書 第44.4節）。 */
const ATTACHMENT_MAIL = 'has:attachment -in:sent -in:drafts -in:chats';

/** 添付のあるメールを探す条件。 */
const attachmentQuery = (q: Pick<MailAttachmentQuery, 'after' | 'before'>) => [
  ATTACHMENT_MAIL,
  ...(q.after !== undefined && Number.isFinite(q.after) ? [`after:${Math.floor(q.after)}`] : []),
  ...(q.before !== undefined && Number.isFinite(q.before) ? [`before:${Math.floor(q.before)}`] : []),
].join(' ');

/** やり取りのスレッドを探す条件。 */
const conversationQuery = (q: Pick<MailAttachmentQuery, 'after' | 'before'>) => [
  CONVERSATION_MAIL,
  ...(q.after !== undefined && Number.isFinite(q.after) ? [`after:${Math.floor(q.after)}`] : []),
  ...(q.before !== undefined && Number.isFinite(q.before) ? [`before:${Math.floor(q.before)}`] : []),
].join(' ');

/** メールの見出しを同時に取りに行く数。多すぎると Google に断られる。 */
const MAIL_FETCH_CONCURRENCY = 8;

/** 日本時間の日付（`YYYY-MM-DD`）の 0 時を ISO にする。終日の予定に使う。 */
const midnightJst = (date: string) => `${date}T00:00:00+09:00`;

/** 日本時間の日付（`YYYY-MM-DD`）の終わりを ISO にする。ToDo の期限に使う（仕様書 第14.3.4節「ToDo」）。 */
const endOfDayJst = (date: string) => `${date}T23:59:59+09:00`;

/** ToDo の件数の上限（1 回の一覧）。 */
const TASKS_LIMIT = 100;

/** Gmail のメッセージ（必要なところだけ）。 */
interface GmailMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

/** Google の ToDo（必要なところだけ）。 */
interface GTask {
  id: string;
  title?: string;
  status?: 'needsAction' | 'completed';
  due?: string;
  /** ToDo の画面でそれを開くリンク（Google が付ける）。 */
  webViewLink?: string;
}

/** 空き時間を 1 回に調べられるカレンダーの数（Google の決まり）。 */
const FREE_BUSY_MAX = 50;

/** カレンダーの予定（必要なところだけ）。 */
interface GcalEvent {
  id: string;
  /** カレンダーでその予定を開くリンク（Google が付ける）。 */
  htmlLink?: string;
  summary?: string;
  location?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: GoogleAttendee[];
  /** `cancelled` は消した予定（ID で読むと返ることがある） */
  status?: string;
}

/** 並べて処理する。`limit` 個ずつ同時に走らせ、順番は保つ。 */
async function mapLimited<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** 準備中のサービスを呼んだときの断り。 */
function notYet(service: string): never {
  // 英字で終わる名前（ToDo・Chat・Meet）の後ろには空白を入れる
  const sep = /[A-Za-z]$/.test(service) ? ' ' : '';
  throw new ConnectorUnavailableError('not-implemented', `${service}${sep}はまだ Google につないでいません（準備中）`);
}

/**
 * 準備中のサービスを、すべての操作で断るものとして作る。
 *
 * @remarks 型の上ではそのサービスの接続口として振る舞い、どの操作を呼んでも {@link notYet} で断る。
 */
function pending<T extends object>(service: string): T {
  return new Proxy({}, { get: () => async () => notYet(service) }) as T;
}

/**
 * 接続口の `google` 実装。
 *
 * @remarks
 * 社内の名簿・フォームは、まだ `pending` が「準備中」と断る（ADR-0022）。
 * アクセス トークンは {@link GoogleTokenSource} がプロセスのメモリにだけ持つ。
 */
export class GoogleWorkspaceConnector implements WorkspaceConnector {
  private readonly tokens: GoogleTokenSource;

  constructor(
    private readonly repo: Repository, box: SecretBox,
    private readonly endpoints: GoogleApiEndpoints = GOOGLE_API_ENDPOINTS,
    now: () => number = () => Date.now(),
    /** Google の側で許可が外されたと分かったときの後始末（仕様書 第6.5.2.1節 経路 2・3）。 */
    onRevoked?: (p: ConnectorPrincipal, refreshTokenEnc: string) => Promise<void>,
  ) {
    this.tokens = new GoogleTokenSource(repo, box, endpoints.oauth, now, onRevoked);
  }

  sourceFor(_tenantId: string): 'google' {
    return 'google';
  }

  // ─── Gmail ──────────────────────────────────────────────────────────

  private gmail(p: ConnectorPrincipal, path: string, init?: { method?: string; body?: unknown }) {
    return callGoogle(this.tokens, p, 'Gmail', `${this.endpoints.gmail}/users/me${path}`, init);
  }

  /** メッセージの ID の一覧から、見出しと抜粋を取りに行く。消えていたものは飛ばす。 */
  private async summaries(p: ConnectorPrincipal, ids: string[]): Promise<MailSummary[]> {
    const q = ['From', 'Subject', 'Date'].map((h) => `metadataHeaders=${h}`).join('&');
    const got = await mapLimited(ids, MAIL_FETCH_CONCURRENCY,
      (id) => this.gmail(p, `/messages/${encodeURIComponent(id)}?format=metadata&${q}`) as Promise<GmailMessage | null>);
    return got.filter((m): m is GmailMessage => m !== null).map((m) => toSummary(m));
  }

  private async listIds(p: ConnectorPrincipal, query: URLSearchParams): Promise<string[]> {
    const res = await this.gmail(p, `/messages?${query}`);
    return ((res?.['messages'] ?? []) as { id: string }[]).map((m) => m.id);
  }

  mail = {
    list: async (p: ConnectorPrincipal, opts: { since?: string; limit?: number }) => {
      const since = opts.since ? Date.parse(opts.since) : NaN;
      const q = new URLSearchParams({
        q: [INBOX_MAIN, ...(Number.isFinite(since) ? [`after:${Math.floor(since / 1000)}`] : [])].join(' '),
        maxResults: String(clampLimit(opts.limit)),
      });
      return this.summaries(p, await this.listIds(p, q));
    },
    unread: async (p: ConnectorPrincipal, opts: { limit?: number; since?: string }) => {
      const since = opts.since ? Date.parse(opts.since) : NaN;
      const query = [INBOX_MAIN, 'is:unread', ...(Number.isFinite(since) ? [`after:${Math.floor(since / 1000)}`] : [])].join(' ');
      // ID だけを数える（中身は読まない）。多すぎるときは上限で打ち切り、「以上」と伝える
      let total = 0;
      let token = '';
      const first: string[] = [];
      for (let page = 0; page < UNREAD_COUNT_PAGES; page++) {
        const q = new URLSearchParams({ q: query, maxResults: '500', ...(token ? { pageToken: token } : {}) });
        const res = await this.gmail(p, `/messages?${q}`);
        const ids = ((res?.['messages'] ?? []) as { id: string }[]).map((m) => m.id);
        if (page === 0) first.push(...ids.slice(0, clampLimit(opts.limit ?? 5)));
        total += ids.length;
        token = String(res?.['nextPageToken'] ?? '');
        if (!token) break;
      }
      return { total, more: !!token, items: await this.summaries(p, first) };
    },
    get: async (p: ConnectorPrincipal, id: string): Promise<MailMessage | null> => {
      const m = await this.gmail(p, `/messages/${encodeURIComponent(id)}?format=full`) as GmailMessage | null;
      if (!m) return null;
      const summary = toSummary(m);
      // 差出人のドメインの認証の結果（名刺の署名で、なりすましを使わないため。第27.6.1節）
      const address = /<([^>]+)>/.exec(summary.from)?.[1] ?? summary.from;
      return { ...summary, body: m.payload ? extractBody(m.payload) : '', senderAuthenticated: senderAuthenticated(m.payload?.headers, address.trim()) };
    },
    search: async (p: ConnectorPrincipal, q: { query: string; limit?: number }) => {
      const params = new URLSearchParams({ q: q.query, maxResults: String(clampLimit(q.limit)) });
      return this.summaries(p, await this.listIds(p, params));
    },
    attachments: async (p: ConnectorPrincipal, id: string, opts: { maxBytes?: number } = {}) => {
      const m = await this.gmail(p, `/messages/${encodeURIComponent(id)}?format=full`) as GmailMessage | null;
      if (!m?.payload) return { messageId: '', files: [] };
      const max = opts.maxBytes ?? 10 * 1024 * 1024;
      const parts: GmailPart[] = [];
      const walk = (part: GmailPart) => { if (part.filename && part.body?.attachmentId) parts.push(part); for (const c of part.parts ?? []) walk(c); };
      walk(m.payload);
      const files: { name: string; mime: string; bytes: Uint8Array }[] = [];
      let total = 0;
      for (const part of parts.slice(0, 10)) {
        if ((part.body?.size ?? 0) + total > max) continue;
        const a = await this.gmail(p, `/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(part.body!.attachmentId!)}`) as { data?: string } | null;
        if (!a?.data) continue;
        const bytes = fromBase64Url(a.data);
        total += bytes.byteLength;
        files.push({ name: decodeHeaderWords(part.filename!), mime: part.mimeType ?? 'application/octet-stream', bytes });
      }
      return { messageId: header(m.payload, 'Message-ID'), files };
    },
    attachmentPage: async (p: ConnectorPrincipal, q: MailAttachmentQuery) => {
      const params = new URLSearchParams({ q: attachmentQuery(q), maxResults: String(Math.min(Math.max(q.limit ?? 25, 1), 100)), ...(q.pageToken ? { pageToken: q.pageToken } : {}) });
      const res = await this.gmail(p, `/messages?${params}`);
      return { ids: ((res?.['messages'] ?? []) as { id: string }[]).map((m) => m.id), next: res?.['nextPageToken'] ? String(res['nextPageToken']) : null };
    },
    attachmentCount: async (p: ConnectorPrincipal, q: Pick<MailAttachmentQuery, 'after' | 'before'>) => {
      const res = await this.gmail(p, `/messages?${new URLSearchParams({ q: attachmentQuery(q), maxResults: '1' })}`);
      const n = Number(res?.['resultSizeEstimate']);
      return Number.isFinite(n) ? n : null;
    },
    attachmentParts: async (p: ConnectorPrincipal, id: string): Promise<MailAttachmentList | null> => {
      const m = await this.gmail(p, `/messages/${encodeURIComponent(id)}?format=full`) as GmailMessage | null;
      return m ? mailAttachmentListOf(m) : null;
    },
    attachmentBytes: async (p: ConnectorPrincipal, id: string, attachmentId: string) => {
      const a = await this.gmail(p, `/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`) as { data?: string } | null;
      return a?.data ? fromBase64Url(a.data) : null;
    },
    /** やり取りのスレッドの 1 ページ（第44.18節）。ごみ箱と迷惑メールは一覧の API が初めから含めない。 */
    threadPage: async (p: ConnectorPrincipal, q: MailAttachmentQuery) => {
      const params = new URLSearchParams({ q: conversationQuery(q), maxResults: String(Math.min(Math.max(q.limit ?? 25, 1), 100)), ...(q.pageToken ? { pageToken: q.pageToken } : {}) });
      const res = await this.gmail(p, `/threads?${params}`);
      return { ids: ((res?.['threads'] ?? []) as { id: string }[]).map((t) => t.id), next: res?.['nextPageToken'] ? String(res['nextPageToken']) : null };
    },
    threadCount: async (p: ConnectorPrincipal, q: Pick<MailAttachmentQuery, 'after' | 'before'>) => {
      const res = await this.gmail(p, `/threads?${new URLSearchParams({ q: conversationQuery(q), maxResults: '1' })}`);
      const n = Number(res?.['resultSizeEstimate']);
      return Number.isFinite(n) ? n : null;
    },
    send: async (p: ConnectorPrincipal, mail: { to: string[]; cc: string[]; subject: string; body: string; replyTo: string | null; listUnsubscribe?: string; attachments?: MailAttachment[] }) => {
      const thread = mail.replyTo ? await this.threadOf(p, mail.replyTo) : null;
      const raw = buildRawMessage({ ...mail, inReplyTo: thread?.messageId, references: thread?.references });
      const res = await this.gmail(p, '/messages/send', { method: 'POST', body: { raw, ...(thread ? { threadId: thread.threadId } : {}) } });
      return { messageId: String(res?.['id'] ?? ''), ...(res?.['threadId'] ? { threadId: String(res['threadId']) } : {}) };
    },
    /** スレッドのメールを本文つきで古い順に返す（社外との日程調整の返事を見る。仕様書 第9.5.3.1節）。 */
    thread: async (p: ConnectorPrincipal, threadId: string, opts?: { html?: boolean }): Promise<MailMessage[]> => {
      if (!/^[A-Za-z0-9_-]+$/.test(threadId)) return [];
      const t = await this.gmail(p, `/threads/${threadId}?format=full`) as { messages?: GmailMessage[] } | null;
      return Promise.all((t?.messages ?? []).map(async (m) => {
        const replyTo = decodeHeaderWords(header(m.payload ?? {}, 'Reply-To'));
        const base: MailMessage = { ...toSummary(m), body: m.payload ? extractBody(m.payload) : '', ...(replyTo ? { replyTo } : {}) };
        if (!opts?.html || !m.payload) return base;
        const html = await this.htmlOf(p, m.id, m.payload);
        return html ? { ...base, html } : base;
      }));
    },
    /** いまの受信箱の履歴の番号（第9.5.1.1節）。 */
    historyStart: async (p: ConnectorPrincipal): Promise<string> => {
      const res = await this.gmail(p, '/profile');
      const id = String(res?.['historyId'] ?? '');
      if (!id) throw new Error('Gmail の履歴の番号を読めませんでした');
      return id;
    },
    /**
     * 履歴の番号から後に変わったスレッド（第9.5.1.1節）。届いた・送った・ラベルが変わった（アーカイブ・ごみ箱・既読）ものを見る。
     *
     * @returns 番号が古すぎて Google が 404 を返したら `null`
     */
    historySince: async (p: ConnectorPrincipal, startHistoryId: string): Promise<{ historyId: string; threadIds: string[] } | null> => {
      if (!/^\d+$/.test(startHistoryId)) return null;
      const threads = new Set<string>();
      let token = '';
      let latest = startHistoryId;
      for (let page = 0; page < HISTORY_PAGES; page++) {
        const q = new URLSearchParams({ startHistoryId, maxResults: '500', ...(token ? { pageToken: token } : {}) });
        for (const t of ['messageAdded', 'labelAdded', 'labelRemoved', 'messageDeleted']) q.append('historyTypes', t);
        const res = await this.gmail(p, `/history?${q}`);
        if (!res) return null;
        for (const h of (res['history'] ?? []) as { messages?: GmailMessage[] }[]) {
          for (const m of h.messages ?? []) if (m.threadId) threads.add(m.threadId);
        }
        latest = String(res['historyId'] ?? latest);
        token = String(res['nextPageToken'] ?? '');
        if (!token) break;
      }
      return { historyId: latest, threadIds: [...threads] };
    },
    labelNames: async (p: ConnectorPrincipal): Promise<Map<string, string>> => {
      const res = await this.gmail(p, '/labels');
      return userLabels((res?.['labels'] ?? []) as { id?: string; name?: string; type?: string }[]);
    },
    /** 検索に合うメールのスレッドの ID を、新しい順に重ねずに返す（第9.5.1.1節の最初の見直し）。 */
    threadIdsOf: async (p: ConnectorPrincipal, query: string, limit: number): Promise<string[]> => {
      const out: string[] = [];
      let token = '';
      while (out.length < limit) {
        const q = new URLSearchParams({ q: query, maxResults: '100', ...(token ? { pageToken: token } : {}) });
        const res = await this.gmail(p, `/messages?${q}`);
        for (const m of (res?.['messages'] ?? []) as { threadId?: string }[]) {
          if (m.threadId && !out.includes(m.threadId)) out.push(m.threadId);
          if (out.length >= limit) break;
        }
        token = String(res?.['nextPageToken'] ?? '');
        if (!token) break;
      }
      return out;
    },
    /** スレッドのメールの見出しを古い順に返す。本文は読まない（第9.5.1.1節）。 */
    threadHeads: async (p: ConnectorPrincipal, threadId: string): Promise<MailHead[]> => {
      if (!/^[A-Za-z0-9_-]+$/.test(threadId)) return [];
      const q = ['From', 'To', 'Cc', 'Subject', 'Date', 'List-Unsubscribe', 'List-Id', 'Precedence'].map((h) => `metadataHeaders=${h}`).join('&');
      const t = await this.gmail(p, `/threads/${threadId}?format=metadata&${q}`) as { messages?: GmailMessage[] } | null;
      return (t?.messages ?? []).map((m) => {
        const summary = toSummary(m);
        const payload = m.payload ?? {};
        return {
          id: m.id, threadId: m.threadId ?? threadId, from: summary.from,
          to: splitAddresses(decodeHeaderWords(header(payload, 'To'))), cc: splitAddresses(decodeHeaderWords(header(payload, 'Cc'))),
          subject: summary.subject, snippet: summary.snippet, receivedAt: summary.receivedAt, labels: summary.labels,
          bulk: isBulkMail(payload, m.labelIds ?? []), listId: header(payload, 'List-Id'),
        };
      });
    },
    createDraft: async (p: ConnectorPrincipal, draft: { replyTo: string | null; to: string; subject: string; body: string }) => {
      const thread = draft.replyTo ? await this.threadOf(p, draft.replyTo) : null;
      const raw = buildRawMessage({
        to: draft.to ? [draft.to] : [], cc: [], subject: draft.subject, body: draft.body,
        inReplyTo: thread?.messageId, references: thread?.references,
      });
      const res = await this.gmail(p, '/drafts', { method: 'POST', body: { message: { raw, ...(thread ? { threadId: thread.threadId } : {}) } } });
      return { draftId: String(res?.['id'] ?? '') };
    },
  };

  /**
   * 1 通の HTML の本文を取り出し、埋め込みの画像に中身を入れる（動くものは、メールの画面の処理が外す。仕様書 第9.5.1.1節「1 件を開いたとき」）。
   *
   * @returns HTML の部分が無ければ `null`
   * @remarks 埋め込みの画像は、1 通あたり 30 枚・合わせて 8 MB まで取りに行く。取れなかった画像は、参照のまま残す（画面では出ない）
   */
  private async htmlOf(p: ConnectorPrincipal, messageId: string, payload: GmailPart): Promise<string | null> {
    const { html, inline } = extractHtml(payload);
    if (!html) return null;
    const images = new Map<string, { mimeType: string; data: string }>();
    let bytes = 0;
    for (const part of inline.slice(0, 30)) {
      if (!html.toLowerCase().includes(`cid:${part.contentId}`)) continue;
      if (bytes + part.size > 8 * 1024 * 1024) break;
      let data = part.data;
      if (!data && part.attachmentId) {
        const a = await this.gmail(p, `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(part.attachmentId)}`).catch(() => null) as { data?: string } | null;
        data = a?.data;
      }
      if (!data) continue;
      bytes += part.size;
      images.set(part.contentId, { mimeType: part.mimeType, data });
    }
    return inlineCidImages(html, images);
  }

  /**
   * 返信の相手のメールから、スレッドをつなぐための値を引く。見つからなければ `null`（新しいスレッドとして送る）。
   */
  private async threadOf(p: ConnectorPrincipal, id: string): Promise<{ threadId: string; messageId: string; references: string } | null> {
    const q = ['Message-ID', 'References'].map((h) => `metadataHeaders=${h}`).join('&');
    const m = await this.gmail(p, `/messages/${encodeURIComponent(id)}?format=metadata&${q}`) as GmailMessage | null;
    if (!m?.threadId) return null;
    const messageId = header(m.payload ?? {}, 'Message-ID');
    const references = [header(m.payload ?? {}, 'References'), messageId].filter(Boolean).join(' ');
    return { threadId: m.threadId, messageId, references };
  }

  // ─── カレンダー ─────────────────────────────────────────────────────

  private cal(p: ConnectorPrincipal, path: string, init?: { method?: string; body?: unknown }) {
    return callGoogle(this.tokens, p, 'カレンダー', `${this.endpoints.calendar}${path}`, init);
  }

  calendar = {
    list: async (p: ConnectorPrincipal, range: { from: string; to: string }): Promise<CalendarEvent[]> => {
      const q = new URLSearchParams({
        timeMin: new Date(range.from).toISOString(), timeMax: new Date(range.to).toISOString(),
        singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
      });
      const res = await this.cal(p, `/calendars/primary/events?${q}`);
      return ((res?.['items'] ?? []) as GcalEvent[]).map(toEvent);
    },
    get: async (p: ConnectorPrincipal, q: { eventId: string }): Promise<CalendarEvent | null> => {
      const res = await this.cal(p, `/calendars/primary/events/${encodeURIComponent(q.eventId)}`) as GcalEvent | null;
      return res && res.status !== 'cancelled' ? toEvent(res) : null;
    },
    rooms: async (p: ConnectorPrincipal): Promise<CalendarRoom[]> => {
      const res = await this.cal(p, '/users/me/calendarList?maxResults=250&showHidden=true');
      return ((res?.['items'] ?? []) as { id?: string; summary?: string }[]).filter((c) => isRoomAddress(c.id ?? '')).map((c) => ({ email: c.id!.toLowerCase(), name: c.summary ?? '' }));
    },
    freeBusy: async (p: ConnectorPrincipal, q: { emails: string[]; from: string; to: string }) => {
      const cals: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }> = {};
      for (let i = 0; i < q.emails.length; i += FREE_BUSY_MAX) {
        const res = await this.cal(p, '/freeBusy', {
          method: 'POST',
          body: {
            timeMin: new Date(q.from).toISOString(), timeMax: new Date(q.to).toISOString(), timeZone: 'Asia/Tokyo',
            items: q.emails.slice(i, i + FREE_BUSY_MAX).map((id) => ({ id })),
          },
        });
        Object.assign(cals, res?.['calendars'] ?? {});
      }
      const busy: BusySlot[] = [];
      const unknown: string[] = [];
      for (const email of q.emails) {
        const c = cals[email];
        // 見られなかった人（社外・非公開・存在しない）を「空き」とみなさない（仕様書 第14.3.4節）
        if (!c || (c.errors?.length ?? 0) > 0) { unknown.push(email); continue; }
        for (const b of c.busy ?? []) busy.push({ email, start: b.start, end: b.end });
      }
      return { busy, unknown };
    },
    create: async (p: ConnectorPrincipal, ev: { title: string; start: string; end: string; attendees: string[]; rooms?: string[]; location?: string; description?: string; allDay?: boolean }) => {
      const when = (v: string) => (ev.allDay ? { date: v.slice(0, 10) } : { dateTime: v, timeZone: 'Asia/Tokyo' });
      const res = await this.cal(p, '/calendars/primary/events?sendUpdates=all', {
        method: 'POST',
        body: {
          summary: ev.title, start: when(ev.start), end: when(ev.end),
          attendees: [...ev.attendees.map((email) => ({ email })), ...roomAddresses(ev.rooms).map((email) => ({ email, resource: true }))],
          ...(ev.location ? { location: ev.location } : {}), ...(ev.description ? { description: ev.description } : {}),
        },
      });
      return { eventId: String(res?.['id'] ?? '') };
    },
    update: async (p: ConnectorPrincipal, ev: Parameters<CalendarConnector['update']>[1]) => {
      const path = `/calendars/primary/events/${encodeURIComponent(ev.eventId)}`;
      const when = (v: string) => (ev.allDay ? { date: v.slice(0, 10) } : { dateTime: v, timeZone: 'Asia/Tokyo' });
      const body: Record<string, unknown> = {};
      if (ev.title !== undefined) body['summary'] = ev.title;
      if (ev.location !== undefined) body['location'] = ev.location;
      if (ev.description !== undefined) body['description'] = ev.description;
      if (ev.start !== undefined) body['start'] = when(ev.start);
      if (ev.end !== undefined) body['end'] = when(ev.end);
      if (ev.attendees !== undefined || ev.rooms) {
        // 参加者は一覧ごと置き換わる。足してある会議室と、いる人の返事を消さないよう、いまの一覧から作る
        const now = await this.cal(p, path) as GcalEvent | null;
        if (!now || now.status === 'cancelled') return null;
        body['attendees'] = nextAttendees(now.attendees ?? [], ev.attendees, ev.rooms);
      }
      const res = await this.cal(p, `${path}?sendUpdates=${ev.quiet ? 'none' : 'all'}`, { method: 'PATCH', body });
      return res ? { eventId: String(res['id'] ?? ev.eventId) } : null;
    },
    cancel: async (p: ConnectorPrincipal, ev: { eventId: string }) => {
      const res = await this.cal(p, `/calendars/primary/events/${encodeURIComponent(ev.eventId)}?sendUpdates=all`, { method: 'DELETE' });
      return res ? { eventId: ev.eventId } : null;
    },
  };

  // ─── ToDo（仕様書 第14.3.4節「ToDo」） ───────────────────────────────

  private todo(p: ConnectorPrincipal, path: string, init?: { method?: string; body?: unknown; missingOn400?: boolean }) {
    // 本人の既定のリストだけを扱う
    return callGoogle(this.tokens, p, 'ToDo', `${this.endpoints.tasks}/lists/@default${path}`, init);
  }

  tasks = {
    list: async (p: ConnectorPrincipal, opts: { includeCompleted?: boolean }): Promise<TaskItem[]> => {
      const all = opts.includeCompleted ? 'true' : 'false';
      const q = new URLSearchParams({ maxResults: String(TASKS_LIMIT), showCompleted: all, showHidden: all });
      const res = await this.todo(p, `/tasks?${q}`);
      return ((res?.['items'] ?? []) as GTask[]).map(toTask);
    },
    create: async (p: ConnectorPrincipal, t: { title: string; due: string | null }) => {
      const date = t.due ? jstDate(t.due) : null;
      const res = await this.todo(p, '/tasks', {
        method: 'POST',
        // 期限は日付だけが残る。時刻は Google が捨てるので、その日の 0 時（UTC）で渡す
        body: { title: t.title, ...(date ? { due: `${date}T00:00:00.000Z` } : {}) },
      });
      return { taskId: String(res?.['id'] ?? '') };
    },
    complete: async (p: ConnectorPrincipal, t: { taskId: string }) => {
      // 送る中身は決まっている。400 になるのは ID の形が違うときだけで、それは「見つからない」（2026-09-25 に本物で確認）
      const res = await this.todo(p, `/tasks/${encodeURIComponent(t.taskId)}`, { method: 'PATCH', body: { status: 'completed' }, missingOn400: true });
      return res ? { taskId: t.taskId } : null;
    },
  };

  // ─── Chat（仕様書 第14.3.4節「Chat」） ──────────────────────────────

  private chatApi(p: ConnectorPrincipal, path: string, init?: { method?: string; body?: unknown; explain?: boolean }) {
    return callGoogle(this.tokens, p, 'Chat', `${this.endpoints.chat}${path}`, init);
  }

  /**
   * 投稿先を `spaces/…` にする。リンク・ID ならそのまま、名前なら本人が入っているスペースから探す。
   *
   * @throws {Error} 見つからない・複数ある（利用者に見せる理由の文）
   */
  private async resolveSpace(p: ConnectorPrincipal, input: string): Promise<string> {
    const direct = spaceIdOf(input);
    if (direct) return direct;
    if (!input.trim()) throw new Error('投稿先のチャットのスペースが指定されていません');
    const picked = pickSpace(input, await this.namedSpaces(p));
    if ('reason' in picked) throw new Error(picked.reason);
    return picked.space;
  }

  /** 本人が入っている、名前のあるスペース。1 対 1 とグループの会話は名前で探さないため含めない。 */
  private async namedSpaces(p: ConnectorPrincipal): Promise<{ name: string; displayName?: string; externalUserAllowed?: boolean }[]> {
    const spaces: { name: string; displayName?: string; externalUserAllowed?: boolean }[] = [];
    let pageToken = '';
    for (let page = 0; page < CHAT_SPACE_PAGES; page++) {
      const q = new URLSearchParams({ pageSize: '1000', filter: 'spaceType = "SPACE"', ...(pageToken ? { pageToken } : {}) });
      const res = await this.chatApi(p, `/spaces?${q}`);
      spaces.push(...((res?.['spaces'] ?? []) as { name: string; displayName?: string; externalUserAllowed?: boolean }[]));
      pageToken = String(res?.['nextPageToken'] ?? '');
      if (!pageToken) break;
    }
    return spaces;
  }

  chat = {
    /** 本人と会社の Chat アプリの個別メッセージの場所を、本人の許可で用意する（仕様書 第6.5.5.2.1節。`spaces.setup`）。 */
    setupAppDm: async (p: ConnectorPrincipal) => {
      const res = await this.chatApi(p, '/spaces:setup', { method: 'POST', body: { space: { spaceType: 'DIRECT_MESSAGE', singleUserBotDm: true } }, explain: true });
      const name = String(res?.['name'] ?? '');
      if (!/^spaces\/[A-Za-z0-9_-]+$/.test(name)) throw new ConnectorUnavailableError('unreachable', 'Chat の個別メッセージの場所を用意できませんでした');
      return name;
    },
    /**
     * 投稿先を探す（承認の前の確かめ。ADR-0024）。名前なら本人が入っているスペースから探し、
     * リンク・ID なら本人がそのスペースを見られるかを確かめる。
     */
    findSpace: async (p: ConnectorPrincipal, input: string) => {
      const direct = spaceIdOf(input);
      if (!direct) {
        if (!input.trim()) return { reason: '投稿先のチャットのスペースが指定されていません' };
        return pickSpace(input, await this.namedSpaces(p));
      }
      try {
        const res = await this.chatApi(p, `/${direct}`);
        if (!res) return { reason: 'リンクのチャットのスペースが見つかりません。リンクを確かめてください' };
        const name = String(res['displayName'] ?? '').trim();
        return { space: direct, displayName: name || null, external: externalOf(res as { externalUserAllowed?: boolean }) };
      } catch (err) {
        if (err instanceof ConnectorUnavailableError) throw err;
        // 入っていないスペースは 403 が返る。存在しない ID には、形が正しくても 400 が返る（2026-09-25 に本物で確認）。
        // どちらも投稿できない
        const msg = err instanceof Error ? err.message : '';
        if (/HTTP 403/.test(msg)) return { reason: 'リンクのチャットのスペースを見られません。あなたがそのスペースに入っているかを確かめてください' };
        if (/HTTP 400/.test(msg)) return { reason: 'リンクのチャットのスペースが見つかりません。リンクを確かめてください' };
        throw err;
      }
    },
    listSpaces: async (p: ConnectorPrincipal) =>
      (await this.namedSpaces(p)).filter((s) => s.displayName).map((s) => ({ space: s.name, displayName: s.displayName!, external: externalOf(s) })),
    members: async (p: ConnectorPrincipal, space: string, emails: string[]) => {
      // 人と Google のグループのメンバーを数える（招待中は数えない）
      const humans: { domainId: string | null }[] = [];
      let groups = 0;
      let pageToken = '';
      for (let page = 0; page < CHAT_SPACE_PAGES; page++) {
        const q = new URLSearchParams({ pageSize: '1000', showGroups: 'true', ...(pageToken ? { pageToken } : {}) });
        let res: Record<string, unknown> | null;
        try {
          res = await this.chatApi(p, `/${space}/members?${q}`);
        } catch (err) {
          if (err instanceof ConnectorUnavailableError) throw err;
          return null;
        }
        if (!res) return null;
        for (const m of (res['memberships'] ?? []) as { member?: { type?: string; domainId?: string }; groupMember?: unknown }[]) {
          if (m.groupMember) groups += 1;
          else if (m.member?.type === 'HUMAN') humans.push({ domainId: m.member.domainId ?? null });
        }
        pageToken = String(res['nextPageToken'] ?? '');
        if (!pageToken) break;
      }
      // 1 人ずつ、メールアドレスで確かめる（spaces/…/members/<メール>。2026-10-07 に API の説明で確認）
      const present: string[] = [];
      const absent: string[] = [];
      const unknown: string[] = [];
      for (const email of [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 50)) {
        try {
          const r = await this.chatApi(p, `/${space}/members/${encodeURIComponent(email)}`);
          (r ? present : absent).push(email);
        } catch (err) {
          if (err instanceof ConnectorUnavailableError) throw err;
          if (/HTTP 404/.test(err instanceof Error ? err.message : '')) absent.push(email);
          else unknown.push(email);
        }
      }
      // 会社の外の人: 本人の Workspace の番号と違う人
      const conn = await this.repo.getGoogleConnection(p.tenantId, p.userId).catch(() => null);
      let mine: string | null = null;
      if (conn?.googleEmail) {
        const me = await this.chatApi(p, `/${space}/members/${encodeURIComponent(conn.googleEmail)}`).catch(() => null);
        mine = (me?.['member'] as { domainId?: string } | undefined)?.domainId ?? null;
      }
      // 会社の番号が分からない人は、会社の外の人として数える（確かめられなければ社外。第9.4.0節）
      return { humans: humans.length, googleGroups: groups, external: mine ? humans.filter((h) => !h.domainId || h.domainId !== mine).length : null, present, absent, unknown };
    },
    post: async (p: ConnectorPrincipal, msg: { space: string; text: string }) => {
      const space = await this.resolveSpace(p, msg.space);
      const res = await this.chatApi(p, `/${space}/messages`, { method: 'POST', body: { text: toChatText(msg.text) } });
      if (!res) throw new Error('投稿先のチャットのスペースが見つかりません。リンクを確かめるか、そのスペースに入っているかを確かめてください');
      return { messageId: String(res['name'] ?? '') };
    },
  };

  // ─── ドライブ・ドキュメント（仕様書 第14.3.4節「ドライブ」「ドキュメント」） ─────
  // トークンは組み立てのあとに決まるため、呼ぶたびに引く
  private readonly files = restFilesIo(() => ({ tokens: this.tokens, endpoints: this.endpoints }));
  drive = googleDrive(() => ({ tokens: this.tokens, endpoints: this.endpoints }));
  docs = googleDocs(this.files);
  // スプレッドシート（仕様書 第14.3.4節「スプレッドシート」）。値は式として読ませない
  sheets = googleSheets(this.files);
  // スライド（仕様書 第9.4.2節「標準の見た目」）。テンプレートのファイルを使わずに組み立てる
  slides = googleSlides(this.files);
  // 本人の Google の連絡先（仕様書 第27.15節）。M2Office が入れたものだけを扱う
  contacts = googleContacts(() => ({ tokens: this.tokens, endpoints: this.endpoints }));
  // Meet（仕様書 第14.3.4節「Meet」・第9.5.2.1節）。会議の記録・文字起こし・終わった会議。題名はカレンダーの予定から引く
  meet = googleMeet(() => ({ tokens: this.tokens, endpoints: this.endpoints }));

  // ─── 準備中（ADR-0022） ──────────────────────────────────────────────


  directory = pending<WorkspaceConnector['directory']>('社内の名簿（ディレクトリ）');
  forms = pending<WorkspaceConnector['forms']>('フォーム');
}

/** 履歴を読む頁の上限（1 頁 500 件。15 分ごとに読むので、ふつうは 1 頁で足りる）。 */
const HISTORY_PAGES = 4;

/**
 * 宛先の見出し（`To`・`Cc`）を、1 人ずつに分ける。表示名の中のカンマ（`"山田, 太郎" <a@b>`）では分けない。
 */
export function splitAddresses(value: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  let angle = false;
  for (const ch of value) {
    if (ch === '"') quoted = !quoted;
    else if (ch === '<') angle = true;
    else if (ch === '>') angle = false;
    if (ch === ',' && !quoted && !angle) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** 一覧の件数を 1〜50 に収める。 */
function clampLimit(limit: number | undefined): number {
  const n = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : 20;
  return Math.min(Math.max(n, 1), MAIL_LIMIT_MAX);
}

/** Gmail のメッセージを、接続口のメールの形にする。 */
function toSummary(m: GmailMessage): MailSummary {
  const payload = m.payload ?? {};
  const labels = m.labelIds ?? [];
  const received = m.internalDate ? new Date(Number(m.internalDate)) : new Date(header(payload, 'Date'));
  return {
    id: m.id,
    ...(m.threadId ? { threadId: m.threadId } : {}),
    from: decodeHeaderWords(header(payload, 'From')),
    subject: decodeHeaderWords(header(payload, 'Subject')) || '（件名なし）',
    snippet: decodeEntities(m.snippet ?? ''),
    receivedAt: Number.isFinite(received.getTime()) ? received.toISOString() : '',
    unread: labels.includes('UNREAD'),
    labels,
  };
}

/**
 * 期限の値を、日本時間の日付（`YYYY-MM-DD`）にする。
 *
 * @returns 日付だけならそのまま。時刻つきなら日本時間の日付。読めなければ `null`（期限なしで登録する）
 */
function jstDate(v: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return null;
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(t));
}

/** Google の ToDo を、接続口の ToDo の形にする。期限は日付の終わり（日本時間）で表す。 */
function toTask(t: GTask): TaskItem {
  const date = t.due ? t.due.slice(0, 10) : null;
  return {
    id: t.id,
    title: t.title || '（無題）',
    due: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? endOfDayJst(date) : null,
    completed: t.status === 'completed',
    ...(t.webViewLink ? { url: t.webViewLink } : {}),
  };
}

/** カレンダーの予定を、接続口の予定の形にする。終日の予定は日本時間の 0 時で表す。 */
function toEvent(e: GcalEvent): CalendarEvent {
  const allDay = !e.start?.dateTime && !!e.start?.date;
  return {
    id: e.id,
    title: e.summary || '（件名なし）',
    start: e.start?.dateTime ?? (e.start?.date ? midnightJst(e.start.date) : ''),
    end: e.end?.dateTime ?? (e.end?.date ? midnightJst(e.end.date) : ''),
    ...splitAttendees(e.attendees),
    location: e.location ?? null,
    ...(allDay ? { allDay: true } : {}),
    ...(e.htmlLink ? { url: e.htmlLink } : {}),
  };
}
