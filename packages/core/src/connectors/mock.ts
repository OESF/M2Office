/**
 * @file 開発用のダミー接続。メール・予定・タスク・チャットについて決まった値を返す。
 *
 * Google の OAuth クライアントが整う前に骨格を作るためのもので、本番では使わない。
 *
 * @see ADR-0003 外部接続の手前に接続口を設ける
 */

import { SlideThemeUnavailableError } from '../slides/theme.js';
import { randomUUID } from 'node:crypto';
import type { SlidePlan } from '../slides/plan.js';
import { renderDocx } from '../files/docx.js';
import { renderSheet } from '../files/sheet.js';
import { renderSvgPng } from '../columns/cover.js';
import { isRoomAddress, roomAddresses } from './google/rooms.js';
import {
  ConnectorUnavailableError, type BusySlot, type CalendarConnector, type CalendarEvent, type CalendarRoom, type ConnectorPrincipal, type EventRoom,
} from './types.js';
import type {
   DriveFile, DrivePermission, SheetReportLayout, MailAttachment, MailAttachmentList, MailAttachmentQuery, MailHead, MailMessage, TaskItem, WorkspaceConnector, EndedMeeting, PeoplePerson
} from './types.js';

/** 見本のスライドのページ（横長の PNG。ページの数だけ丸を並べる）。 */
function mockPage(n: number): Uint8Array {
  const dots = Array.from({ length: n }, (_, i) => `<circle cx="${(800 * (i + 1)) / (n + 1)}" cy="225" r="60" fill="#ffffff"/>`).join('');
  return renderSvgPng(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><rect width="800" height="450" fill="${['#1f4e79', '#2e7d5b', '#8a4b2a'][(n - 1) % 3]}"/>${dots}</svg>`, 1600);
}

/**
 * 開発用のダミー接続。
 *
 * Google の OAuth クライアント（B-2）が用意できる前に、
 * メール・予定・タスクを使うエージェントの骨格を作るためのもの。
 * 返す内容は、実行した日を基準にした決まった値である。
 *
 * @remarks
 * - **本番では使わない。** `CONNECTOR_MODE=mock` のときだけ選ばれる
 * - 書き込み（下書き・予定・タスク・投稿）はプロセスのメモリに残すだけで、外へは出ない。
 *   API とワーカーは別プロセスのため、互いの書き込みは見えない
 * - テナントと利用者ごとに記憶を分け、境界を越えて見えないようにする（不変則 I-2）
 */
/** 見本の Chat のスペース（仕様書 第16.7.12.1節）。名前で探すときは、これまでどおりどの名前でも見つかる。 */
const MOCK_SPACES = [
  { space: 'spaces/mock-sales', displayName: '営業部（見本）', external: false },
  { space: 'spaces/mock-tech-team', displayName: '技術チーム（見本）', external: false },
  { space: 'spaces/mock-all', displayName: '全社（見本）', external: false },
];

/** 見本の会議室（Google に登録したことにする。仕様書 第37.19.3節）。 */
const MOCK_ROOMS: CalendarRoom[] = [
  { email: 'mihon-large@resource.calendar.google.com', name: '本社-2-大会議室 (12)' },
  { email: 'mihon-small@resource.calendar.google.com', name: '本社-2-小会議室 (4)' },
];

/** 見本の写真（名前と色）。 */
const MOCK_PHOTOS = [{ name: '店内の写真（見本）.png', color: '#c9a27e' }, { name: '商品の写真（見本）.png', color: '#7ea8c9' }];
const mockPhotoCache = new Map<string, Uint8Array>();
/** 見本の写真の中身（色の地に丸を描いた PNG。一度だけ作る）。 */
function mockPhoto(color: string): Uint8Array {
  let png = mockPhotoCache.get(color);
  if (!png) {
    png = renderSvgPng(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="${color}"/><circle cx="200" cy="150" r="90" fill="#ffffff" opacity="0.55"/></svg>`, 400);
    mockPhotoCache.set(color, png);
  }
  return png;
}

/** 見本の HTML のメール（宣伝のメールによくある、表で組んだ形。画像は中身を入れた参照）。 */
const MOCK_NEWSLETTER_HTML = `<div style="background:#f3f5f7;padding:24px 0;font-family:sans-serif">
<div style="display:none">今月の新機能&zwnj;&nbsp;&zwnj;&nbsp;</div>
<table role="presentation" width="560" align="center" style="background:#ffffff;border-radius:8px">
<tr><td style="padding:24px"><img alt="SaaS" width="120" height="32" src="data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="32"><rect width="120" height="32" rx="6" fill="#1a73e8"/><text x="60" y="21" font-size="14" fill="#fff" text-anchor="middle" font-family="sans-serif">SaaS</text></svg>').toString('base64')}"></td></tr>
<tr><td style="padding:0 24px"><h1 style="font-size:20px;color:#202124">今月の新機能のお知らせ</h1><p style="color:#5f6368;line-height:1.7">今月リリースした新機能をご紹介します。</p></td></tr>
<tr><td style="padding:8px 24px 24px"><table><tr><td style="background:#e8f0fe;padding:12px;border-radius:6px">予定の共有</td><td style="background:#e6f4ea;padding:12px;border-radius:6px">&yen;0 でお試し</td></tr></table>
<p><a href="https://saas.example.com/news" style="display:inline-block;background:#1a73e8;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">詳しく見る</a></p></td></tr>
<tr><td style="padding:12px 24px;color:#9aa0a6;font-size:12px">&copy; 2026 SaaS Example</td></tr>
</table></div>`;

export class MockWorkspaceConnector implements WorkspaceConnector {
  /** 見本の接続口は、どの会社でも見本である。 */
  sourceFor(_tenantId: string): 'mock' {
    return 'mock';
  }
  private readonly createdTasks = new Map<string, TaskItem[]>();
  private readonly createdEvents = new Map<string, CalendarEvent[]>();

  /** 下書き・投稿の記録。動作確認で参照する。 */
  readonly outbox: {
    kind: 'draft' | 'chat' | 'slides' | 'mail' | 'event.update' | 'event.cancel' | 'drive.share' | 'drive.share_company' | 'drive.unshare';
    principal: ConnectorPrincipal; body: unknown;
  }[] = [];
  /** 完了にした ToDo（見本の ToDo にも効かせる）。 */
  private readonly completedTasks = new Set<string>();
  /** 会議室で直接取ってある時間（テストが足す。仕様書 第37.19.3節）。 */
  readonly roomBusy: BusySlot[] = [];
  /** 会議室の返事を決める（テスト用。決めなければ、空いていれば受け、重なれば断る）。 */
  readonly roomAnswers = new Map<string, EventRoom['answer']>();
  /** 取り消した予定。 */
  private readonly cancelledEvents = new Set<string>();
  /** 変更して、作った予定の側に置き換えた見本の予定。 */
  private readonly replacedEvents = new Set<string>();
  /** ファイルの共有（テストが `setDrivePermissions` で足す。書き出しの置き場の確かめ。第52.5節）。 */
  private readonly drivePermissions = new Map<string, DrivePermission[]>();
  /**
   * ファイルの共有を決める（テスト用。社外に届く置き場を作る）。
   *
   * @param perms 共有。`null` なら外す
   */
  setDrivePermissions(fileId: string, perms: DrivePermission[] | null): void {
    if (perms) this.drivePermissions.set(fileId, perms);
    else this.drivePermissions.delete(fileId);
  }

  /** M2Office が作ったドライブのファイル（文書は本文、表は値と 2 枚目のシート「この表について」の文を持つ）。 */
  private readonly driveFiles = new Map<string, { file: DriveFile; owner: string; text?: string; values?: string[][]; about?: string[]; bytes?: Uint8Array; mimeType?: string; viewedAt?: string }>();

  /**
   * 表の 2 枚目のシート「この表について」の文（テスト用。報告の体裁で作った表だけ。第52.3.1節）。
   *
   * @returns 文。無ければ `null`
   */
  sheetAbout(spreadsheetId: string): string[] | null {
    return this.driveFiles.get(spreadsheetId)?.about ?? null;
  }

  /** 本人がドライブでファイルを開いたことにする（見本と試験。ドライブの `viewedByMeTime` を模す）。 */
  markViewed(fileId: string, at: string): boolean {
    const f = this.driveFiles.get(fileId);
    if (!f) return false;
    f.viewedAt = at;
    return true;
  }

  constructor(private readonly now: () => Date = () => new Date()) {}

  mail = {
    list: async (p: ConnectorPrincipal, opts: { since?: string; limit?: number }) => {
      const since = opts.since ? Date.parse(opts.since) : 0;
      return this.mails(p)
        .filter((m) => Date.parse(m.receivedAt) >= since)
        .slice(0, opts.limit ?? 20)
        .map(({ body: _body, html: _html, ...summary }) => summary);
    },
    unread: async (p: ConnectorPrincipal, opts: { limit?: number; since?: string }) => {
      const since = opts.since ? Date.parse(opts.since) : 0;
      const unread = this.mails(p).filter((m) => m.unread && Date.parse(m.receivedAt) >= since)
        .map(({ body: _body, html: _html, ...summary }) => summary);
      return { total: unread.length, more: false, items: unread.slice(0, opts.limit ?? 5) };
    },
    get: async (p: ConnectorPrincipal, id: string) =>
      this.mails(p).find((m) => m.id === id) ?? null,
    // 見本のメールには添付が無い（受注の取り込みの確かめは、単体テストで偽の接続口を使う）
    attachments: async (_p: ConnectorPrincipal, id: string) => ({ messageId: `<${id}@mock.m2office>`, files: [] }),
    // 資料の取り込み（第44.4節）の見本。添付のあるメールは受信箱の見本と別に持ち、ほかの確かめに混ぜない
    attachmentPage: async (p: ConnectorPrincipal, q: MailAttachmentQuery) => {
      const hits = this.attachmentMails(p).filter((m) => this.inRange(m.list.receivedAt, q));
      const start = Number(q.pageToken ?? 0) || 0;
      const limit = Math.min(Math.max(q.limit ?? 25, 1), 100);
      return { ids: hits.slice(start, start + limit).map((m) => m.list.id), next: start + limit < hits.length ? String(start + limit) : null };
    },
    attachmentCount: async (p: ConnectorPrincipal, q: Pick<MailAttachmentQuery, 'after' | 'before'>) =>
      this.attachmentMails(p).filter((m) => this.inRange(m.list.receivedAt, q)).length,
    attachmentParts: async (p: ConnectorPrincipal, id: string): Promise<MailAttachmentList | null> =>
      this.attachmentMails(p).find((m) => m.list.id === id)?.list ?? null,
    attachmentBytes: async (p: ConnectorPrincipal, id: string, attachmentId: string) =>
      this.attachmentMails(p).find((m) => m.list.id === id)?.bytes[attachmentId] ?? null,
    // やり取りの資料（第44.18節）の見本。受信箱の見本のメールのうち、プロモーションでないもののスレッド
    threadPage: async (p: ConnectorPrincipal, q: MailAttachmentQuery) => {
      const ids = [...new Set(this.mails(p).filter((m) => !m.labels.includes('CATEGORY_PROMOTIONS') && this.inRange(m.receivedAt, q)).map((m) => m.threadId ?? m.id))];
      const start = Number(q.pageToken ?? 0) || 0;
      const limit = Math.min(Math.max(q.limit ?? 25, 1), 100);
      return { ids: ids.slice(start, start + limit), next: start + limit < ids.length ? String(start + limit) : null };
    },
    threadCount: async (p: ConnectorPrincipal, q: Pick<MailAttachmentQuery, 'after' | 'before'>) =>
      new Set(this.mails(p).filter((m) => !m.labels.includes('CATEGORY_PROMOTIONS') && this.inRange(m.receivedAt, q)).map((m) => m.threadId ?? m.id)).size,
    search: async (p: ConnectorPrincipal, q: { query: string; limit?: number }) => {
      // 見本では、件名・差出人・本文の部分一致で探す（Gmail の検索の書き方のうち、言葉と、from:・to: のアドレスだけを見る）
      const parts = q.query.split(/[\s(){}]+/).filter((w) => w && w !== 'OR');
      const people = parts.filter((w) => /^(from|to):.*@/.test(w)).map((w) => w.slice(w.indexOf(':') + 1).toLowerCase());
      const words = parts.filter((w) => !/^-?(from|to|subject|is|in|label|category|newer_than|older_than):/.test(w));
      return this.mails(p)
        .filter((m) => !people.length || people.some((a) => m.from.toLowerCase().includes(a)))
        .filter((m) => words.every((w) => `${m.from} ${m.subject} ${m.body}`.includes(w)))
        .slice(0, q.limit ?? 20)
        .map(({ body: _body, html: _html, ...summary }) => summary);
    },
    send: async (
      p: ConnectorPrincipal,
      mail: { to: string[]; cc: string[]; subject: string; body: string; replyTo: string | null; listUnsubscribe?: string; attachments?: MailAttachment[] },
    ) => {
      // 添えたファイルは中身を控えず、名前と大きさだけを残す
      const { attachments, ...rest } = mail;
      this.outbox.push({ kind: 'mail', principal: p, body: { ...rest, ...(attachments?.length ? { attachments: attachments.map((x) => ({ name: x.name, mime: x.mime, size: x.bytes.byteLength })) } : {}) } });
      const sentId = `mock-sent-${randomUUID().slice(0, 8)}`;
      // 見本の受信箱のメールへの返信は、そのスレッドに残す（第9.5.1.1節）
      const inbox = mail.replyTo ? this.mails(p).find((m) => m.id === mail.replyTo) : undefined;
      if (inbox) {
        const threadId = inbox.threadId ?? inbox.id;
        this.replies.set(threadId, { to: mail.to, body: mail.body, at: this.now().toISOString(), id: sentId });
        this.mailHistory.push({ n: ++this.mailHistoryNo, threadId });
        return { messageId: sentId, threadId };
      }
      const threadId = `mockthread${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      this.threads.set(threadId, { to: mail.to, subject: mail.subject, body: mail.body, at: this.now().toISOString() });
      return { messageId: sentId, threadId };
    },
    /**
     * 見本のスレッド。送ったメールに、宛先の 1 人目から決まった返事が付く（社外との日程調整の通しの確認のため。第9.5.3.1節）。
     * 宛先に `noreply` を含めば返事は付かない。`decline` を含めば、どの候補も合わないという返事。ほかは 1 つ目の候補を選ぶ返事
     */
    thread: async (p: ConnectorPrincipal, threadId: string, opts?: { html?: boolean }): Promise<MailMessage[]> => {
      const found = this.mails(p).find((x) => (x.threadId ?? x.id) === threadId);
      const own = found && !opts?.html ? (({ html: _, ...rest }) => rest)(found) : found;
      if (own) {
        const r = this.replies.get(threadId);
        return r ? [own, { id: r.id, threadId, from: '本人 <me@example.jp>', subject: `Re: ${own.subject}`, snippet: r.body.slice(0, 80), body: r.body, receivedAt: r.at, unread: false, labels: ['SENT'] }] : [own];
      }
      const sent = this.threads.get(threadId);
      if (!sent) return [];
      const me: MailMessage = { id: `${threadId}-1`, from: '本人 <me@example.jp>', subject: sent.subject, snippet: sent.body.slice(0, 60), body: sent.body, receivedAt: sent.at, unread: false, labels: ['SENT'] };
      const who = sent.to[0] ?? '';
      if (!who || who.includes('noreply')) return [me];
      const text = who.includes('decline') ? 'あいにくご提示の日時はどれも都合がつきません。再来週はいかがでしょうか。' : 'ご連絡ありがとうございます。1 つ目の日時でお願いいたします。';
      return [me, { id: `${threadId}-2`, from: `相手 <${who}>`, subject: `Re: ${sent.subject}`, snippet: text, body: text, receivedAt: new Date(Date.parse(sent.at) + 60_000).toISOString(), unread: true, labels: ['INBOX'] }];
    },
    historyStart: async (_p: ConnectorPrincipal) => String(this.mailHistoryNo),
    historySince: async (_p: ConnectorPrincipal, start: string) => {
      const from = Number(start);
      if (!Number.isFinite(from)) return null;
      return { historyId: String(this.mailHistoryNo), threadIds: [...new Set(this.mailHistory.filter((h) => h.n > from).map((h) => h.threadId))] };
    },
    threadIdsOf: async (p: ConnectorPrincipal, query: string, limit: number) => {
      // 見本では、受信箱（in:inbox）の問いなら見本のメールのスレッドを返す。送ったもの（in:sent）は返信したスレッド
      const ids = /in:sent/.test(query) ? [...this.replies.keys()] : this.mails(p).map((m) => m.threadId ?? m.id);
      return ids.slice(0, limit);
    },
    threadHeads: async (p: ConnectorPrincipal, threadId: string): Promise<MailHead[]> => {
      const m = this.mails(p).find((x) => (x.threadId ?? x.id) === threadId);
      if (!m) return [];
      const head: MailHead = {
        // 見本の受信箱は、宛先を持たない（本人の宛先を知らないため。返事の宛先は差出人だけになる）
        id: m.id, threadId, from: m.from, to: [], cc: [], subject: m.subject, snippet: m.snippet,
        receivedAt: m.receivedAt, labels: m.labels, bulk: m.labels.includes('CATEGORY_PROMOTIONS'),
      };
      const r = this.replies.get(threadId);
      return r ? [head, {
        id: r.id, threadId, from: '本人 <me@example.jp>', to: r.to, cc: [], subject: `Re: ${m.subject}`, snippet: r.body.slice(0, 80),
        receivedAt: r.at, labels: ['SENT'], bulk: false,
      }] : [head];
    },
    createDraft: async (
      p: ConnectorPrincipal,
      draft: { replyTo: string | null; to: string; subject: string; body: string },
    ) => {
      this.outbox.push({ kind: 'draft', principal: p, body: draft });
      return { draftId: `mock-draft-${randomUUID().slice(0, 8)}` };
    },
  };

  /** Google スライドは作らない。構成を記録し、リンクの無い ID を返す（仕様書 第9.4.2節「鍵・接続が無い環境」）。 */
  slides = {
    // 見本の接続口にはテンプレートのファイルが無い。読めないことを返し、標準のレイアウトで構成させる
    readTemplate: async () => null,
    createPresentation: async (
      p: ConnectorPrincipal,
      input: { title: string; plan: SlidePlan; template: { presentationId: string; name: string } | null },
    ) => {
      this.outbox.push({ kind: 'slides', principal: p, body: input });
      return { presentationId: `mock-deck-${randomUUID().slice(0, 8)}`, url: null, pptxUrl: null };
    },
    // ファイルが無いので、状態は読めない・共有とごみ箱は何もしない。テーマは名前だけ（見本のドライブのファイルの名前）
    fileState: async () => null,
    inspectTheme: async (p: ConnectorPrincipal, id: string) => {
      const f = (await this.drive.search(p, { query: '', limit: 100 })).find((x) => x.id === id);
      return f ? { name: f.name.replace(/\.[a-z0-9]+$/i, ''), layouts: 0, thumbnail: null } : null;
    },
    exportPptx: async () => null,
    // サイネージに流す見本（3 ページ。最後のページに動画があり、ほかに 1 枚を「スキップ」にしたことにする）
    readPages: async (p: ConnectorPrincipal, id: string) => {
      const f = (await this.drive.search(p, { query: '', limit: 100 })).find((x) => x.id === id);
      return f ? { name: f.name.replace(/\.[a-z0-9]+$/i, ''), pages: [1, 2, 3].map((n) => ({ id: `page-${n}`, video: n === 3 })), skipped: 1 } : null;
    },
    pageImage: async (_p: ConnectorPrincipal, _id: string, pageId: string) => mockPage(Number(pageId.split('-')[1]) || 1),
    share: async () => true,
    trash: async () => true,
  };

  calendar = {
    list: async (p: ConnectorPrincipal, range: { from: string; to: string }) => {
      const from = Date.parse(range.from);
      const to = Date.parse(range.to);
      return [...this.events(p).filter((e) => !this.replacedEvents.has(e.id)), ...(this.createdEvents.get(key(p)) ?? [])]
        .filter((e) => !this.cancelledEvents.has(e.id))
        .filter((e) => Date.parse(e.start) < to && Date.parse(e.end) > from)
        .sort((a, b) => a.start.localeCompare(b.start));
    },
    get: async (p: ConnectorPrincipal, q: { eventId: string }): Promise<CalendarEvent | null> => {
      if (this.cancelledEvents.has(q.eventId)) return null;
      const ev = (this.createdEvents.get(key(p)) ?? []).find((e) => e.id === q.eventId) ?? this.events(p).find((e) => e.id === q.eventId);
      // 別のプロセスか、起動し直す前に作った予定は分からない。「消された」とは答えない
      if (!ev) throw new ConnectorUnavailableError('unreachable', '見本のカレンダーでは、この予定を読めません');
      return ev;
    },
    rooms: async (_p: ConnectorPrincipal): Promise<CalendarRoom[]> => MOCK_ROOMS.map((r) => ({ ...r })),
    freeBusy: async (
      p: ConnectorPrincipal,
      q: { emails: string[]; from: string; to: string },
    ): Promise<{ busy: BusySlot[]; unknown: string[] }> => {
      // 参加者ごとに、平日の午前 10 時台と午後 3 時台を埋まっているものとする
      const slots: BusySlot[] = [];
      for (const day of businessDays(q.from, q.to)) {
        for (const email of q.emails.filter((e) => !isRoomAddress(e))) {
          slots.push({ email, start: jst(day, 10), end: jst(day, 11) });
          slots.push({ email, start: jst(day, 15), end: jst(day, 16) });
        }
      }
      for (const email of q.emails.filter(isRoomAddress)) {
        slots.push(...this.roomSlots(p, email).filter((s) => Date.parse(s.start) < Date.parse(q.to) && Date.parse(s.end) > Date.parse(q.from)).map(({ email: e, start, end }) => ({ email: e, start, end })));
      }
      // 見本では、全員の予定が見えるものとする
      return { busy: slots, unknown: [] };
    },
    create: async (
      p: ConnectorPrincipal,
      ev: { title: string; start: string; end: string; attendees: string[]; rooms?: string[]; location?: string; description?: string; allDay?: boolean },
    ) => {
      const id = `mock-event-${randomUUID().slice(0, 8)}`;
      const list = this.createdEvents.get(key(p)) ?? [];
      const rooms = roomAddresses(ev.rooms).map((email) => this.roomAnswer(p, email, { id, start: ev.start, end: ev.end }));
      list.push({ id, title: ev.title, start: ev.start, end: ev.end, attendees: ev.attendees, location: ev.location ?? null, ...(rooms.length ? { rooms } : {}) });
      this.createdEvents.set(key(p), list);
      return { eventId: id };
    },
    update: async (
      p: ConnectorPrincipal,
      ev: Parameters<CalendarConnector['update']>[1],
    ) => {
      const created = this.createdEvents.get(key(p)) ?? [];
      const target = created.find((e) => e.id === ev.eventId) ?? this.events(p).find((e) => e.id === ev.eventId);
      if (!target || this.cancelledEvents.has(ev.eventId)) return null;
      const next: CalendarEvent = {
        ...target,
        ...(ev.title !== undefined ? { title: ev.title } : {}),
        ...(ev.start !== undefined ? { start: ev.start } : {}),
        ...(ev.end !== undefined ? { end: ev.end } : {}),
        ...(ev.attendees !== undefined ? { attendees: ev.attendees } : {}),
        ...(ev.location !== undefined ? { location: ev.location } : {}),
      };
      const added = roomAddresses(ev.rooms?.add);
      const gone = roomAddresses(ev.rooms?.remove);
      const emails = [...new Set([...(target.rooms ?? []).map((r) => r.email), ...added])].filter((e) => !gone.includes(e));
      if (emails.length) next.rooms = emails.map((email) => this.roomAnswer(p, email, next));
      else delete next.rooms;
      this.createdEvents.set(key(p), [...created.filter((e) => e.id !== ev.eventId), next]);
      this.replacedEvents.add(ev.eventId);
      this.outbox.push({ kind: 'event.update', principal: p, body: ev });
      return { eventId: ev.eventId };
    },
    cancel: async (p: ConnectorPrincipal, ev: { eventId: string }) => {
      const exists = [...this.events(p), ...(this.createdEvents.get(key(p)) ?? [])].some((e) => e.id === ev.eventId);
      if (!exists || this.cancelledEvents.has(ev.eventId)) return null;
      this.cancelledEvents.add(ev.eventId);
      this.outbox.push({ kind: 'event.cancel', principal: p, body: ev });
      return { eventId: ev.eventId };
    },
  };

  /** 会議室の埋まり（同じ会社の、会議室が受けた予定と、直接取ってある時間）。 */
  private roomSlots(p: ConnectorPrincipal, email: string): (BusySlot & { id?: string })[] {
    const events = [...this.createdEvents].filter(([k]) => k.startsWith(key({ tenantId: p.tenantId, userId: '' }))).flatMap(([, list]) => list);
    return [
      ...this.roomBusy.filter((s) => s.email === email),
      ...events.filter((e) => !this.cancelledEvents.has(e.id) && e.rooms?.some((r) => r.email === email && r.answer === 'accepted')).map((e) => ({ email, start: e.start, end: e.end, id: e.id })),
    ];
  }

  private roomAnswer(p: ConnectorPrincipal, email: string, ev: { id: string; start: string; end: string }): EventRoom {
    const taken = this.roomSlots(p, email).some((s) => s.id !== ev.id && Date.parse(s.start) < Date.parse(ev.end) && Date.parse(s.end) > Date.parse(ev.start));
    return { email, name: MOCK_ROOMS.find((r) => r.email === email)?.name ?? '', answer: this.roomAnswers.get(email) ?? (taken ? 'declined' : 'accepted') };
  }

  tasks = {
    list: async (p: ConnectorPrincipal, opts: { includeCompleted?: boolean }) =>
      [...this.baseTasks(p), ...(this.createdTasks.get(key(p)) ?? [])]
        .map((t) => (this.completedTasks.has(t.id) ? { ...t, completed: true } : t))
        .filter((t) => opts.includeCompleted || !t.completed),
    create: async (p: ConnectorPrincipal, t: { title: string; due: string | null }) => {
      const id = `mock-task-${randomUUID().slice(0, 8)}`;
      const list = this.createdTasks.get(key(p)) ?? [];
      list.push({ id, title: t.title, due: t.due, completed: false });
      this.createdTasks.set(key(p), list);
      return { taskId: id };
    },
    complete: async (p: ConnectorPrincipal, t: { taskId: string }) => {
      const exists = [...this.baseTasks(p), ...(this.createdTasks.get(key(p)) ?? [])].some((x) => x.id === t.taskId);
      if (!exists) return null;
      this.completedTasks.add(t.taskId);
      return { taskId: t.taskId };
    },
  };

  /** ドライブ。見本のファイルと、この接続口で作ったファイルが見える（`drive.file` の範囲を模す）。 */
  drive = {
    search: async (p: ConnectorPrincipal, q: { query: string; limit?: number }) =>
      this.visibleFiles(p).filter((f) => q.query.trim() === '' || f.file.name.includes(q.query.trim()))
        .slice(0, q.limit ?? 20).map((f) => f.file),
    read: async (p: ConnectorPrincipal, fileId: string) => {
      const f = this.visibleFiles(p).find((x) => x.file.id === fileId);
      if (!f || f.file.kind === 'folder') return null;
      const text = f.values ? f.values.map((r) => r.join('\t')).join('\n') : f.text ?? '';
      return { file: f.file, text };
    },
    createFolder: async (p: ConnectorPrincipal, input: { name: string; parentId: string | null }) =>
      this.addFile(p, input.name, 'folder', {}),
    upload: async (p: ConnectorPrincipal, input: { name: string; mimeType: string; bytes: Uint8Array; parentId: string | null }) => {
      if (input.parentId && !this.visibleFiles(p).some((x) => x.file.id === input.parentId)) throw new Error('入れるフォルダが見つかりません');
      return this.addFile(p, input.name, input.mimeType === 'application/pdf' ? 'pdf' : 'other', { bytes: input.bytes.slice(), mimeType: input.mimeType });
    },
    download: async (p: ConnectorPrincipal, fileId: string) => {
      const f = this.visibleFiles(p).find((x) => x.file.id === fileId) as { file: DriveFile; bytes?: Uint8Array; mimeType?: string; text?: string } | undefined;
      if (!f || f.file.kind === 'folder') return null;
      return { file: f.file, mimeType: f.mimeType ?? 'text/plain', bytes: f.bytes ?? new TextEncoder().encode(f.text ?? '') };
    },
    get: async (p: ConnectorPrincipal, fileId: string) => this.visibleFiles(p).find((x) => x.file.id === fileId)?.file ?? null,
    viewedSince: async (p: ConnectorPrincipal, since: string | null, limit: number) => [...this.driveFiles.values()]
      .filter((f) => f.owner === key(p) && f.viewedAt && (!since || f.viewedAt > since))
      .slice(0, limit).map((f) => ({ id: f.file.id, viewedAt: f.viewedAt! })),
    trash: async (p: ConnectorPrincipal, fileId: string) => {
      if (!this.visibleFiles(p).some((x) => x.file.id === fileId)) return false;
      this.driveFiles.delete(fileId);
      return true;
    },
    shareWithDomain: async (p: ConnectorPrincipal, s: { fileId: string; domain: string }) => {
      const f = this.driveFiles.get(s.fileId);
      // 共有できるのは本人が M2Office で作ったファイルだけ（drive.file の範囲を模す）
      if (!f || f.owner !== key(p)) return null;
      this.outbox.push({ kind: 'drive.share_company', principal: p, body: s });
      return { fileId: s.fileId, domain: s.domain };
    },
    share: async (p: ConnectorPrincipal, s: { fileId: string; emails: string[]; role: 'reader' | 'commenter' | 'writer'; notify?: boolean }) => {
      const f = this.driveFiles.get(s.fileId);
      // 共有できるのは本人が M2Office で作ったファイルだけ（drive.file の範囲を模す）
      if (!f || f.owner !== key(p)) return null;
      this.outbox.push({ kind: 'drive.share', principal: p, body: s });
      return { fileId: s.fileId, sharedWith: s.emails };
    },
    // 共有（書き出しの置き場の確かめ。第52.5節）。見本では、テストが足した共有だけを返す
    permissions: async (p: ConnectorPrincipal, fileId: string) => {
      if (!this.visibleFiles(p).some((x) => x.file.id === fileId)) return null;
      return this.drivePermissions.get(fileId) ?? [];
    },
    unshare: async (p: ConnectorPrincipal, s: { fileId: string; emails: string[]; domain: string | null }) => {
      const f = this.driveFiles.get(s.fileId);
      if (!f || f.owner !== key(p)) return null;
      this.outbox.push({ kind: 'drive.unshare', principal: p, body: s });
      return s.emails.length + (s.domain ? 1 : 0);
    },
    replace: async (p: ConnectorPrincipal, fileId: string, input: { mimeType: string; bytes: Uint8Array }) => {
      const f = this.driveFiles.get(fileId);
      if (!f || f.owner !== key(p)) return null;
      f.bytes = input.bytes.slice();
      f.mimeType = input.mimeType;
      f.file = { ...f.file, modifiedAt: this.now().toISOString() };
      return f.file;
    },
  };

  /** 社内の人。見本の人はテナントのドメインではなく example.jp を使い、名前に（見本）を付ける。 */
  directory = {
    search: async (p: ConnectorPrincipal, q: { query: string; limit?: number }) => {
      const people = [
        { name: '山田 花子（見本）', email: `yamada@${p.tenantId}.example.jp`, department: '営業部', title: '課長' },
        { name: '鈴木 次郎（見本）', email: `suzuki@${p.tenantId}.example.jp`, department: '開発部', title: null },
        { name: '高橋 三郎（見本）', email: `takahashi@${p.tenantId}.example.jp`, department: '人事部', title: '部長' },
      ];
      const w = q.query.trim();
      return people.filter((x) => !w || `${x.name} ${x.email} ${x.department ?? ''}`.includes(w)).slice(0, q.limit ?? 20);
    },
  };

  /** フォームの回答。見本のフォームを 1 つ持つ（題名に（見本））。 */
  forms = {
    responses: async (p: ConnectorPrincipal, q: { formId: string; since: string | null; limit: number }) => {
      if (q.formId !== `mock-file-${p.tenantId}-3`) return null;
      const today = ymd(this.now());
      const all = [
        { id: 'r3', submittedAt: jst(today, 11), respondent: null, answers: { '満足度': '4', 'よかった点': '見本の回答: 説明が分かりやすかった', '改善してほしい点': '見本の回答: 資料を事前にほしい' } },
        { id: 'r2', submittedAt: jst(addDays(today, -1), 16), respondent: null, answers: { '満足度': '5', 'よかった点': '見本の回答: 質問に丁寧に答えてもらえた', '改善してほしい点': '' } },
        { id: 'r1', submittedAt: jst(addDays(today, -3), 10), respondent: null, answers: { '満足度': '3', 'よかった点': '見本の回答: 時間どおりに終わった', '改善してほしい点': '見本の回答: 会場が狭かった' } },
      ];
      const since = q.since ? Date.parse(q.since) : 0;
      return {
        form: { id: q.formId, title: '研修のアンケート（見本）', questions: ['満足度', 'よかった点', '改善してほしい点'] },
        responses: all.filter((r) => Date.parse(r.submittedAt) >= since).slice(0, q.limit),
      };
    },
  };

  /**
   * 見本の Google の連絡先（第27.15節）。利用者ごとにラベルと連絡先を持つ。
   * 自動のテストは、ここを書き換えて「人が Google で直した」ことにできる。
   */
  readonly people = new Map<string, { groups: Map<string, string>; people: Map<string, { person: PeoplePerson; etag: string; groups: string[] }> }>();

  /** 本人の見本の連絡先の帳面。 */
  private book(p: ConnectorPrincipal) {
    let b = this.people.get(key(p));
    if (!b) this.people.set(key(p), b = { groups: new Map(), people: new Map() });
    return b;
  }

  contacts = {
    ensureGroup: async (p: ConnectorPrincipal, name: string) => {
      const b = this.book(p);
      let g = b.groups.get(name);
      if (!g) b.groups.set(name, g = `contactGroups/mock-${randomUUID().slice(0, 8)}`);
      return g;
    },
    create: async (p: ConnectorPrincipal, person: PeoplePerson, group: string) => {
      const resourceName = `people/mock-${randomUUID().slice(0, 12)}`;
      this.book(p).people.set(resourceName, { person: structuredClone(person), etag: randomUUID(), groups: [group] });
      return { resourceName };
    },
    get: async (p: ConnectorPrincipal, resourceName: string) => {
      const x = this.book(p).people.get(resourceName);
      return x ? { person: structuredClone(x.person), etag: x.etag } : null;
    },
    update: async (p: ConnectorPrincipal, resourceName: string, etag: string, patch: Partial<PeoplePerson>) => {
      const x = this.book(p).people.get(resourceName);
      if (!x) throw new Error('連絡先が見つかりません');
      if (x.etag !== etag) throw new Error('連絡先がほかで直されました');
      x.person = { ...x.person, ...structuredClone(patch) };
      x.etag = randomUUID();
    },
    remove: async (p: ConnectorPrincipal, resourceName: string) => this.book(p).people.delete(resourceName),
  };

  /** 見本で送ったメールのスレッド（返事を決まった形で付ける。第9.5.3.1節）。 */
  private readonly threads = new Map<string, { to: string[]; subject: string; body: string; at: string }>();
  /** 見本の受信箱のメールへ返信した記録（メールの片付けで、返信したら一覧から外れることを確かめる。第9.5.1.1節）。 */
  private readonly replies = new Map<string, { to: string[]; body: string; at: string; id: string }>();
  /** 見本の受信箱の履歴の番号と、番号ごとに変わったスレッド。 */
  private mailHistory: { n: number; threadId: string }[] = [];
  private mailHistoryNo = 1;

  /** 見本の終わった会議（自動テストと通しの確認が足す。第9.5.2.1節）。 */
  readonly endedMeetings: (EndedMeeting & { owner: string })[] = [];

  /** Meet の文字起こし。見本の会議を 1 つ持つ（題名に（見本））。終わった会議は {@link endedMeetings} から返す。 */
  meet = {
    ended: async (p: ConnectorPrincipal, since: string, opts?: { skip?: ReadonlySet<string> }): Promise<EndedMeeting[]> =>
      this.endedMeetings.filter((m) => m.owner === key(p) && m.endedAt > since && !opts?.skip?.has(m.id)).map(({ owner: _owner, ...m }) => m),
    transcript: async (p: ConnectorPrincipal, q: { query: string; meetingId?: string }) => {
      // 自動の議事録が渡す会議の記録の ID（見本の終わった会議）
      const ended = q.meetingId ? this.endedMeetings.find((m) => m.owner === key(p) && m.id === q.meetingId) : undefined;
      if (q.meetingId && !ended) return null;
      if (ended) {
        return {
          conference: { id: ended.id, title: ended.title, startedAt: ended.startedAt, endedAt: ended.endedAt },
          entries: [{ speaker: '山田 花子（見本）', text: `${ended.title}の見本の文字起こしです。次回までに見積を用意することを決めました。`, at: ended.startedAt }],
        };
      }
      const today = ymd(this.now());
      const conference = {
        id: 'mock-conf-1', title: '営業定例（見本）', startedAt: jst(addDays(today, -1), 14), endedAt: jst(addDays(today, -1), 15),
      };
      const query = q.query.normalize('NFKC').replace(/[（(]\d{1,2}\/\d{1,2}[）)]\s*$/, '').trim();
      if (query && !conference.title.includes(query)) return null;
      return {
        conference,
        entries: [
          { speaker: '山田 花子（見本）', text: 'これは見本の文字起こしです。来月の重点顧客を確認します。', at: jst(addDays(today, -1), 14, 1) },
          { speaker: '鈴木 次郎（見本）', text: '佐藤様への提案は来週までに準備します。', at: jst(addDays(today, -1), 14, 5) },
        ],
      };
    },
  };

  docs = {
    create: async (p: ConnectorPrincipal, d: { title: string; body: string; folderId: string | null }) =>
      this.addFile(p, d.title, 'document', { text: d.body }),
    append: async (p: ConnectorPrincipal, d: { documentId: string; text: string }) => {
      const f = this.driveFiles.get(d.documentId);
      // 追記できるのは M2Office が作った文書だけ（見本のファイルには追記しない）
      if (!f || f.owner !== key(p) || f.file.kind !== 'document') return null;
      f.text = `${f.text ?? ''}\n${d.text}`;
      f.file = { ...f.file, modifiedAt: this.now().toISOString() };
      return { documentId: d.documentId };
    },
    // 作り直し（本文の入れ替え）。M2Office が作った文書だけ
    replace: async (p: ConnectorPrincipal, d: { documentId: string; title: string; body: string }) => {
      const f = this.driveFiles.get(d.documentId);
      if (!f || f.owner !== key(p) || f.file.kind !== 'document') return null;
      f.text = d.body;
      f.file = { ...f.file, name: d.title, modifiedAt: this.now().toISOString() };
      return f.file;
    },
    // 見本の接続口では、M2Office が作った文書だけを Word にする（Google の変換の代わり。PDF には変換できない）
    export: async (p: ConnectorPrincipal, id: string, format: 'docx' | 'pdf') => {
      const f = this.driveFiles.get(id);
      if (!f || f.owner !== key(p) || f.file.kind !== 'document' || format !== 'docx') return null;
      const blocks = (f.text ?? '').split('\n').filter((l) => l.trim())
        .map((l) => (/^#{1,3}\s/.test(l) ? { heading: l.replace(/^#+\s*/, ''), level: Math.min(3, l.indexOf(' ')) as 1 | 2 | 3 } : { text: l }));
      return renderDocx(f.file.name, blocks);
    },
    // テンプレート（見本のドライブのドキュメント）。複製の代わりに、M2Office が作った文書として足す
    inspectTemplate: async (p: ConnectorPrincipal, id: string) => {
      const f = this.visibleFiles(p).find((x) => x.file.id === id && x.file.kind === 'document');
      return f ? { name: f.file.name.replace(/\.[a-z0-9]+$/i, ''), thumbnail: null } : null;
    },
    createFromTemplate: async (p: ConnectorPrincipal, d: { templateId: string; templateName: string; title: string; body: string }) => {
      if (!this.visibleFiles(p).some((x) => x.file.id === d.templateId)) throw new SlideThemeUnavailableError(`テンプレート「${d.templateName}」のファイルが見つかりませんでした`);
      return this.addFile(p, d.title, 'document', { text: d.body });
    },
    rewrite: async (p: ConnectorPrincipal, d: { documentId: string; title: string; body: string }) => {
      const f = this.driveFiles.get(d.documentId);
      if (!f || f.owner !== key(p) || f.file.kind !== 'document') return null;
      f.text = d.body;
      f.file = { ...f.file, name: d.title, modifiedAt: this.now().toISOString() };
      return f.file;
    },
  };

  sheets = {
    create: async (p: ConnectorPrincipal, s: { title: string; columns: string[]; rows: string[][]; folderId: string | null; report?: SheetReportLayout }) =>
      this.addFile(p, s.title, 'spreadsheet', { values: [s.columns, ...s.rows], ...(s.report ? { about: s.report.about } : {}) }),
    read: async (p: ConnectorPrincipal, s: { spreadsheetId: string; maxRows: number }) => {
      const f = this.visibleFiles(p).find((x) => x.file.id === s.spreadsheetId && x.file.kind === 'spreadsheet');
      return f ? { file: f.file, values: (f.values ?? []).slice(0, s.maxRows + 1) } : null;
    },
    append: async (p: ConnectorPrincipal, s: { spreadsheetId: string; rows: string[][] }) => {
      const f = this.driveFiles.get(s.spreadsheetId);
      if (!f || f.owner !== key(p) || f.file.kind !== 'spreadsheet') return null;
      f.values = [...(f.values ?? []), ...s.rows];
      return { appended: s.rows.length };
    },
    // 見本の接続口では、M2Office が作った表だけを Excel にする（Google の変換の代わり。PDF には変換できない）
    export: async (p: ConnectorPrincipal, id: string, format: 'xlsx' | 'pdf') => {
      const f = this.driveFiles.get(id);
      if (!f || f.owner !== key(p) || f.file.kind !== 'spreadsheet' || format !== 'xlsx') return null;
      const [columns = [], ...rows] = f.values ?? [];
      return renderSheet(f.file.name, columns, rows, 'xlsx');
    },
    // テンプレート（見本のドライブの表）。複製の代わりに、M2Office が作った表として足す
    inspectTemplate: async (p: ConnectorPrincipal, id: string) => {
      const f = this.visibleFiles(p).find((x) => x.file.id === id && x.file.kind === 'spreadsheet');
      return f ? { name: f.file.name.replace(/\.[a-z0-9]+$/i, ''), thumbnail: null } : null;
    },
    createFromTemplate: async (p: ConnectorPrincipal, s: { templateId: string; templateName: string; title: string; columns: string[]; rows: string[][] }) => {
      if (!this.visibleFiles(p).some((x) => x.file.id === s.templateId)) throw new SlideThemeUnavailableError(`テンプレート「${s.templateName}」のファイルが見つかりませんでした`);
      return this.addFile(p, s.title, 'spreadsheet', { values: [s.columns, ...s.rows] });
    },
    rewrite: async (p: ConnectorPrincipal, s: { spreadsheetId: string; title: string; columns: string[]; rows: string[][]; report?: SheetReportLayout }) => {
      const f = this.driveFiles.get(s.spreadsheetId);
      if (!f || f.owner !== key(p) || f.file.kind !== 'spreadsheet') return null;
      f.values = [s.columns, ...s.rows];
      if (s.report) f.about = s.report.about;
      f.file = { ...f.file, name: s.title, modifiedAt: this.now().toISOString() };
      return f.file;
    },
  };

  private addFile(
    p: ConnectorPrincipal, name: string, kind: DriveFile['kind'], content: { text?: string; values?: string[][]; about?: string[]; bytes?: Uint8Array; mimeType?: string },
  ): DriveFile {
    const file: DriveFile = { id: `mock-file-${randomUUID().slice(0, 8)}`, name, kind, modifiedAt: this.now().toISOString(), url: null };
    this.driveFiles.set(file.id, { file, owner: key(p), ...content });
    return file;
  }

  /** 見えるファイル。見本のファイル（テナントごと）と、本人が作ったファイル。 */
  private visibleFiles(p: ConnectorPrincipal) {
    const today = ymd(this.now());
    const id = (n: number) => `mock-file-${p.tenantId}-${n}`;
    const samples: { file: DriveFile; text?: string; values?: string[][]; mimeType?: string; bytes?: Uint8Array }[] = [
      { file: { id: id(1), name: '営業会議メモ（見本）', kind: 'document' as const, modifiedAt: jst(today, 9), url: null },
        text: '見本の文書です。\n議題: 来月の重点顧客\n決定: 佐藤様への提案を来週までに準備する' },
      { file: { id: id(2), name: '顧客一覧（見本）', kind: 'spreadsheet' as const, modifiedAt: jst(addDays(today, -1), 17), url: null },
        values: [['会社名', '担当', '状況'], ['見本商事', '佐藤', '提案中'], ['見本工業', '田中', '契約済み']] },
      { file: { id: id(3), name: '研修のアンケート（見本）', kind: 'form' as const, modifiedAt: jst(addDays(today, -3), 9), url: null },
        text: '見本のフォームです。質問: 満足度、よかった点、改善してほしい点' },
      // 見本の写真（販促物の作成の「ドライブから」。第41.19.2節）
      ...MOCK_PHOTOS.map((m, i) => ({
        file: { id: id(4 + i), name: m.name, kind: 'other' as const, modifiedAt: jst(addDays(today, -7), 10), url: null } as DriveFile,
        mimeType: 'image/png', get bytes() { return mockPhoto(m.color); },
      })),
      // 見本のプレゼンテーション（スライドの「＋ Google スライドのテーマ」。第9.4.2節）
      { file: { id: id(4 + MOCK_PHOTOS.length), name: '会社紹介のテーマ（見本）', kind: 'presentation' as const, modifiedAt: jst(addDays(today, -10), 10), url: null } },
    ];
    return [...samples, ...[...this.driveFiles.values()].filter((f) => f.owner === key(p))];
  }

  chat = {
    /** 見本の個別メッセージの場所（本人ごとに決まった名前）。 */
    setupAppDm: async (p: ConnectorPrincipal) => `spaces/mockdm-${key(p).replace(/[^A-Za-z0-9_-]/g, '-')}`,
    /**
     * 見本では、指定があればどのスペースも見つかる。指定をそのまま投稿先とする
     * （見本の投稿はスペースを区別しないため。通しの確認が見る投稿先を変えない）。
     */
    findSpace: async (_p: ConnectorPrincipal, input: string) => {
      const name = input.trim();
      if (!name) return { reason: '投稿先のチャットのスペースが指定されていません' };
      // 見本のスペースは、社外の人が入れるか分からない。分からないものは社外とみなす（仕様書 第9.4.0節）
      return { space: name, displayName: /^spaces\//.test(name) ? null : name, external: null };
    },
    /** 見本のスペース（グループの名前で共有するときの候補。仕様書 第16.7.12.1節）。 */
    listSpaces: async (_p: ConnectorPrincipal) => MOCK_SPACES.map((s) => ({ ...s })),
    /**
     * 見本のメンバー。「技術チーム」には確かめた人が全員と、もう 1 人入っている。ほかのスペースには誰も入っていない。
     * 会社の外の人と Google のグループは入っていない。
     */
    members: async (_p: ConnectorPrincipal, space: string, emails: string[]) => {
      const list = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 50);
      if (!MOCK_SPACES.some((s) => s.space === space)) return null;
      const all = space === 'spaces/mock-tech-team';
      return { humans: all ? list.length + 1 : 3, googleGroups: 0, external: 0, present: all ? list : [], absent: all ? [] : list, unknown: [] };
    },
    post: async (p: ConnectorPrincipal, msg: { space: string; text: string }) => {
      this.outbox.push({ kind: 'chat', principal: p, body: msg });
      return { messageId: `mock-msg-${randomUUID().slice(0, 8)}` };
    },
  };

  /** 範囲（秒）の中で受け取ったメールか。 */
  private inRange(receivedAt: string, q: Pick<MailAttachmentQuery, 'after' | 'before'>): boolean {
    const t = Date.parse(receivedAt) / 1000;
    return (q.after === undefined || t > q.after) && (q.before === undefined || t < q.before);
  }

  /**
   * 添付のある見本のメール（資料の取り込み。第44.4節）。新しい順。
   * 取り込むもの（CSV・テキスト）、同じ中身の 2 通目、配信のメール、本文に埋め込まれた画像・予定の招待・小さい画像、1 年より前のものを混ぜる。
   */
  private attachmentMails(p: ConnectorPrincipal): { list: MailAttachmentList; bytes: Record<string, Uint8Array> }[] {
    const now = this.now().getTime();
    const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
    const id = (n: number) => `mock-att-${p.tenantId}-${n}`;
    const enc = (s: string) => new TextEncoder().encode(s);
    const estimate = enc('品目,数量,単価\nサーバー保守,1,120000\nバックアップ装置,2,45000\n');
    const png = (size: number) => { const b = new Uint8Array(size); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
    const part = (attachmentId: string, name: string, mime: string, bytes: Uint8Array, embedded = false) => ({ attachmentId, name, mime, size: bytes.length, embedded });
    const mail = (n: number, days: number, from: string, subject: string, bulk: boolean, parts: [string, string, string, Uint8Array, boolean?][]) => ({
      list: { id: id(n), from, subject, receivedAt: ago(days), bulk, parts: parts.map(([a, name, mime, bytes, embedded]) => part(a, name, mime, bytes, embedded)) },
      bytes: Object.fromEntries(parts.map(([a, , , bytes]) => [a, bytes])),
    });
    return [
      mail(1, 1, '佐藤 一郎 <sato@customer.example.jp>', 'お見積りの送付（サーバー保守）', false, [
        ['a1', '見積明細.csv', 'text/csv', estimate],
        ['a2', 'logo.png', 'image/png', png(4000), true],
      ]),
      mail(2, 3, 'ニュース配信 <news@media.example.jp>', '今週のお知らせ', true, [['a1', '特集.txt', 'text/plain', enc('配信のメールの添付です')]]),
      mail(3, 20, '田中 美咲 <tanaka@partner.example.jp>', '打ち合わせの議事録', false, [
        ['a1', '議事録_定例.txt', 'text/plain', enc('定例の打ち合わせの議事録\n出席: 田中、佐藤\n決定: 来月から保守の範囲を広げる')],
        ['a2', 'invite.ics', 'text/calendar', enc('BEGIN:VCALENDAR\nEND:VCALENDAR')],
        ['a3', 'icon.png', 'image/png', png(2000)],
      ]),
      mail(4, 200, '佐藤 一郎 <sato@customer.example.jp>', 'Re: お見積りの送付', false, [['a1', '見積明細(再送).csv', 'text/csv', estimate]]),
      mail(5, 500, '総務 <soumu@internal.example.jp>', '旧規程の写し', false, [['a1', '旧規程.txt', 'text/plain', enc('旧規程の写し（2 年前）')]]),
    ];
  }

  /** 受信箱の中身。今日を基準に、要返信・要対応・共有のみ・不要を混ぜる。 */
  private mails(p: ConnectorPrincipal): MailMessage[] {
    const today = ymd(this.now());
    const id = (n: number) => `mock-mail-${p.tenantId}-${n}`;
    return [
      {
        id: id(1), from: '佐藤 一郎 <sato@customer.example.jp>',
        subject: '【ご確認】来月分の発注数量について',
        snippet: '来月分の発注数量を 120 個に変更したく、納期への影響をご教示ください。',
        body: 'いつもお世話になっております。来月分の発注数量を 100 個から 120 個に変更したく、' +
          '納期への影響をご教示いただけますでしょうか。今週中にご回答いただけますと幸いです。',
        receivedAt: jst(today, 8, 42), unread: true, labels: ['INBOX'],
      },
      {
        id: id(2), from: '経理部 <keiri@internal.example.jp>',
        subject: '経費精算の締め切り（今月 25 日）',
        snippet: '今月分の経費精算は 25 日までに申請してください。',
        body: '今月分の経費精算は 25 日までに申請してください。領収書の原本は経理部へ提出してください。',
        receivedAt: jst(today, 8, 5), unread: true, labels: ['INBOX'],
      },
      {
        id: id(3), from: '田中 美咲 <tanaka@partner.example.jp>',
        subject: 'お打ち合わせの候補日について',
        snippet: '来週のお打ち合わせですが、火曜か水曜の午後はいかがでしょうか。',
        body: '来週のお打ち合わせですが、火曜か水曜の午後はいかがでしょうか。ご都合をお知らせください。',
        receivedAt: jst(addDays(today, -1), 17, 20), unread: true, labels: ['INBOX'],
      },
      {
        id: id(4), from: 'ニュースレター <news@saas.example.com>',
        subject: '今月の新機能のお知らせ',
        snippet: '今月リリースした新機能をご紹介します。',
        body: '今月リリースした新機能をご紹介します。',
        // HTML のメールの見本（メールの画面で、Gmail と同じ見た目で出す。第9.5.1.1節）
        html: MOCK_NEWSLETTER_HTML,
        receivedAt: jst(addDays(today, -1), 12, 0), unread: false, labels: ['INBOX', 'CATEGORY_PROMOTIONS'],
      },
    ];
  }

  private events(p: ConnectorPrincipal): CalendarEvent[] {
    const today = ymd(this.now());
    const id = (n: number) => `mock-event-${p.tenantId}-${n}`;
    return [
      { id: id(1), title: '朝会', start: jst(today, 9, 30), end: jst(today, 9, 45),
        attendees: [], location: 'Google Meet' },
      { id: id(2), title: '佐藤様 定例打ち合わせ', start: jst(today, 14), end: jst(today, 15),
        attendees: ['sato@customer.example.jp'], location: '先方オフィス' },
      { id: id(3), title: '月次の数字の確認', start: jst(addDays(today, 1), 10), end: jst(addDays(today, 1), 11),
        attendees: [], location: '会議室 A' },
      { id: id(4), title: '採用面接', start: jst(addDays(today, 2), 16), end: jst(addDays(today, 2), 17),
        attendees: [], location: '会議室 B' },
    ];
  }

  private baseTasks(p: ConnectorPrincipal): TaskItem[] {
    const today = ymd(this.now());
    const id = (n: number) => `mock-task-${p.tenantId}-${n}`;
    return [
      { id: id(1), title: '見積書の送付（佐藤様）', due: jst(today, 18), completed: false },
      { id: id(2), title: '経費精算の申請', due: jst(addDays(today, 3), 18), completed: false },
      { id: id(3), title: '先週の議事録の確認', due: jst(addDays(today, -2), 18), completed: false },
      { id: id(4), title: '請求書の発行', due: jst(addDays(today, -5), 18), completed: true },
    ];
  }
}

function key(p: ConnectorPrincipal): string {
  return `${p.tenantId}:${p.userId}`;
}

/** 日本時間での日付（YYYY-MM-DD）。 */
export function ymd(d: Date): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(d);
}

/** 日本時間の日時を ISO 形式で返す。 */
export function jst(day: string, hour: number, minute = 0): string {
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return new Date(`${day}T${hh}:${mm}:00+09:00`).toISOString();
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00+09:00`);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
}

/** 期間に含まれる平日（日本時間）を返す。祝日は考慮しない。 */
function businessDays(from: string, to: string): string[] {
  const days: string[] = [];
  let day = ymd(new Date(from));
  const last = ymd(new Date(to));
  while (day <= last && days.length < 31) {
    const dow = new Date(`${day}T12:00:00+09:00`).getUTCDay();
    if (dow !== 0 && dow !== 6) days.push(day);
    day = addDays(day, 1);
  }
  return days;
}
