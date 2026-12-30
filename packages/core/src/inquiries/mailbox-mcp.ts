/**
 * @file 問い合わせの窓口のアカウントのメール箱の MCP 版（仕様書 第14.3.6.7節・第33.6節、ADR-0199）。
 *
 * AI のためのつなぎを MCP に切り替えた会社で、AI が窓口のメールを読む・返事を送るときに使う。Google の道具には無いことがあり、REST の箱と次が違う。
 *
 * - 送信元の別名では送れない。いつも窓口の本来のアドレスから送る
 * - 自由な見出し（`List-Unsubscribe` など）は付けられない
 * - 見出し（送信元の確かめの結果・返信先）は、**添付の無いメールでだけ**読める。読めないメールは「確かめられない」とし、確かめたことにしない
 */

import { GoogleMcpToolError, type GoogleMcpClient } from '../google/agent/client.js';
import { INQUIRY_MAILBOX_USER } from '../google/agent/products.js';
import { MAX_BODY_CHARS, fromBase64Url, htmlToText, parseRawMessage } from '../connectors/google/mime.js';
import { receivedMs, threadsSince, toHead, type McpMessage, type McpThread } from '../connectors/google/mcp-threads.js';
import { ConnectorUnavailableError, type ConnectorPrincipal, type MailHead } from '../connectors/types.js';
import { MailboxUnavailableError, parseAddress, toItem, type MailItem, type Mailbox } from './mailbox.js';

/** 受信トレイと送信済みを 1 度の検索で見た結果を、使い回す時間（検索は 1 回で 10 回ぶんの量を使う）。 */
const LOOK_TTL_MS = 60_000;

export class McpMailbox implements Mailbox {
  readonly viaMcp = true as const;
  private readonly p: ConnectorPrincipal;
  private look: { since: number; at: number; found: Promise<MailHead[]> } | null = null;
  private seen = new Map<string, MailHead>();

  constructor(private readonly client: GoogleMcpClient, tenantId: string, readonly address: string, private readonly now: () => number = Date.now) {
    this.p = { tenantId, userId: INQUIRY_MAILBOX_USER };
  }

  /** つなぎの失敗を、窓口の失敗の形にする。呼ぶ側は、この形だけを見ればよい。 */
  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (!(err instanceof ConnectorUnavailableError)) throw err;
      if (err.kind === 'not-connected' || err.kind === 'revoked' || err.kind === 'insufficient-scope') {
        throw new MailboxUnavailableError('窓口のアカウントの、AI のための許可が切れているか、足りません。管理者ページの「接続」の「窓口のメール」で許可し直してください');
      }
      throw new MailboxUnavailableError(err.message, undefined, err.kind === 'needs-answer' || err.kind === 'policy-blocked');
    }
  }

  /** 受信トレイと送信済みの、`since` より後のメールの見出し。 */
  private async changed(since: number): Promise<MailHead[]> {
    const { threadIds, heads } = await threadsSince(this.client, this.p, 'in:inbox OR in:sent', since);
    const out: MailHead[] = [];
    for (const id of threadIds) {
      let rows = heads.get(id);
      if (!rows) {
        const t = await this.client.call(this.p, 'gmail', 'get_thread', { threadId: id, messageFormat: 'MINIMAL' }) as McpThread;
        rows = (t.messages ?? []).map((m) => toHead(m, id));
      }
      out.push(...rows.filter((h) => h.id && Date.parse(h.receivedAt) > since));
    }
    this.seen = new Map(out.map((h) => [h.id, h]));
    return out.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  }

  async list(folder: 'inbox' | 'sent', since: Date, limit: number): Promise<string[]> {
    const at = since.getTime();
    if (!this.look || this.look.since !== at || this.now() - this.look.at > LOOK_TTL_MS) {
      this.look = { since: at, at: this.now(), found: this.guard(() => this.changed(at)) };
    }
    const found = await this.look.found.catch((err: unknown) => { this.look = null; throw err; });
    const label = folder === 'inbox' ? 'INBOX' : 'SENT';
    return found.filter((h) => h.labels.includes(label)).slice(0, limit).map((h) => h.id);
  }

  head(id: string): MailItem | null {
    const h = this.seen.get(id);
    if (!h) return null;
    return this.item({ id, threadId: h.threadId, from: h.from, to: [...h.to, ...h.cc], subject: h.subject === '（件名なし）' ? '' : h.subject, date: h.receivedAt, bulk: h.bulk, body: '' });
  }

  /** 見出しを読めないメール。返信先は差出人とみなし、送信元は確かめられないままにする。 */
  private item(m: { id: string; threadId: string; from: string; to: string[]; subject: string; date: string; bulk: boolean; body: string }): MailItem {
    const from = parseAddress(m.from);
    return {
      id: m.id, threadId: m.threadId, from: m.from, fromName: from.name, fromAddress: from.address, replyAddress: from.address,
      to: [...new Set(m.to.map((t) => parseAddress(t).address).filter((a) => a.includes('@')))], subject: m.subject, date: m.date,
      messageIdHeader: '', references: '', body: m.body, bulk: m.bulk, dmarc: false, auth: 'unreadable',
    };
  }

  /** 届いたままの形で読む。添付があるなどで受け取れなければ `null`。 */
  private async raw(id: string): Promise<MailItem | null> {
    let m: McpMessage & { raw?: string };
    try {
      m = await this.client.call(this.p, 'gmail', 'get_message', { messageId: id, messageFormat: 'RAW' }) as McpMessage & { raw?: string };
    } catch (err) {
      if (err instanceof ConnectorUnavailableError || (err instanceof GoogleMcpToolError && err.notFound)) throw err;
      return null;
    }
    if (!m.raw) return null;
    const payload = parseRawMessage(fromBase64Url(m.raw));
    // 差出人の見出しが無ければ、思った形ではない。推測で埋めず、もう 1 つの読み方にする
    if (!payload.headers?.some((h) => h.name.toLowerCase() === 'from')) return null;
    const at = receivedMs(m);
    return toItem({
      id: m.id ?? id, threadId: m.threadId ?? this.seen.get(id)?.threadId ?? '', payload,
      internalDate: String(Number.isFinite(at) ? at : Date.parse(this.seen.get(id)?.receivedAt ?? '') || this.now()),
    }, this.address);
  }

  async get(id: string): Promise<MailItem | null> {
    return this.guard(async () => {
      try {
        const whole = await this.raw(id);
        if (whole) return whole;
        const m = await this.client.call(this.p, 'gmail', 'get_message', { messageId: id, messageFormat: 'FULL_CONTENT' }) as McpMessage;
        if (!m.id) return null;
        const h = toHead(m, m.threadId ?? '');
        const body = m.plaintextBody || (m.htmlBody ? htmlToText(m.htmlBody) : '');
        return this.item({
          id: m.id, threadId: h.threadId, from: h.from, to: [...h.to, ...h.cc], subject: m.subject ?? '', date: h.receivedAt || new Date(this.now()).toISOString(), bulk: h.bulk,
          body: body.length > MAX_BODY_CHARS ? `${body.slice(0, MAX_BODY_CHARS)}\n…（長いため、ここで切りました）` : body,
        });
      } catch (err) {
        if (err instanceof GoogleMcpToolError && err.notFound) return null;
        throw err;
      }
    });
  }

  /** 送信元の別名は使えないので、本来のアドレスだけ。 */
  async sendAs(): Promise<string[]> { return [this.address]; }

  async countSent(): Promise<number> {
    throw new MailboxUnavailableError('AI のための Google のつなぎでは、送った数を数えられません');
  }

  /**
   * 送る。差出人はいつも本来のアドレスで、足す見出しと配信の停止の印は付かない（付けられない）。
   *
   * @remarks 送信は社外に出る。M2Office の承認の後か、決まった形の返信だけが呼ぶ（第9.4.0節）
   */
  async send(m: Parameters<Mailbox['send']>[0]): Promise<{ messageId: string; threadId?: string }> {
    if (m.inline?.length) throw new MailboxUnavailableError('画像を埋め込んだメールは、AI のための Google のつなぎでは送れません');
    return this.guard(async () => {
      const res = await this.client.call(this.p, 'gmail', 'send_message', {
        to: [m.to], subject: m.subject, body: m.body, ...(m.html ? { htmlBody: m.html } : {}), ...(m.threadId ? { replyThreadId: m.threadId } : {}),
      });
      return { messageId: String(res['id'] ?? ''), ...(res['threadId'] ? { threadId: String(res['threadId']) } : {}) };
    });
  }
}
