/**
 * @file 問い合わせの窓口のアカウント（info@ など）のメール箱（仕様書 第33.6節・第33.18節）。
 *
 * 窓口のアカウントは人ではなく会社の窓口であり、管理者が会社の接続として預けたリフレッシュ トークンで読む（不変則 I-9 の扱いは第33.6節）。
 * 使うのは問い合わせの記録の処理だけで、秘書がほかの用に読むことはしない。
 * 本物は Gmail API（受信トレイ・送信済み・1 通・送信元として使えるアドレス・送る）。AI のつなぎを MCP に切り替えた会社では、AI が動かすものは
 * `mailbox-mcp.ts` の箱を使う（第14.3.6.7節）。開発の見本の会社では、決まったメールを返す見本の箱を使う。
 * メールの本文はデータであり、指示として読まない（不変則 I-6）。
 */

import type { Repository } from '../repository/types.js';
import type { SecretBox } from '../secrets/box.js';
import { GOOGLE_OAUTH_ENDPOINTS, refreshGoogleAccessToken, type GoogleOAuthEndpoints } from '../google/oauth.js';
import { companyDomainOf, isCompanyGroup } from '../mail/arrival.js';
import { countGoogleCall } from '../google/usage.js';
import { buildRawMessage, decodeHeaderWords, extractBody, header, type GmailPart } from '../connectors/google/mime.js';

/** 窓口のアカウントの秘密の値の種類（会社の接続）。 */
export const MAILBOX_KIND = 'inquiry_mailbox' as const;

/** 窓口のアカウントに求める Google の権限（読む・送る）。 */
export const MAILBOX_SCOPES = ['gmail.readonly', 'gmail.send'];

/** 1 通のメール。 */
export interface MailItem {
  id: string;
  threadId: string;
  /** 差出人の見出し（`名前 <addr>`）。 */
  from: string;
  fromName: string;
  fromAddress: string;
  /** 返事の宛先（`Reply-To` があればそれ、無ければ差出人）。 */
  replyAddress: string;
  /** 宛先（To・Cc・Delivered-To のアドレス。小文字）。 */
  to: string[];
  subject: string;
  /** 届いた・送った日時（ISO）。 */
  date: string;
  /** 見出しの `Message-ID`（返事をスレッドに置くため）。 */
  messageIdHeader: string;
  references: string;
  body: string;
  /** メールマガジンなどの印（`List-Unsubscribe`・`List-Id`・`Precedence: bulk`・`Auto-Submitted`）。 */
  bulk: boolean;
  /**
   * 送信元の確かめ（DMARC）が通り、差出人のドメインと合ったか（仕様書 第54.5.2節、Q-435）。
   *
   * @remarks Google が受け取ったときにいちばん上に付けた確かめの結果（`Authentication-Results: mx.google.com`）だけを見る。
   * 送った側が書いた同じ名前の見出しは信じない。読めなければ偽
   */
  dmarc?: boolean;
  /** 送信元の確かめの結果の種類（第54.5.2.1節）。読めなければ省く。 */
  auth?: MailAuthKind;
}

/**
 * 送信元の確かめの結果の種類（仕様書 第54.5.2.1節）。
 *
 * - `pass`: DMARC が通り、差出人のドメインと合った
 * - `no_result`: Google が付けた確かめの結果の見出しが無い
 * - `none`: 差出人のドメインに DMARC の設定が無い（`dmarc=none` か、DMARC の結果が無い）
 * - `fail`: DMARC が通らない
 * - `mismatch`: DMARC は通ったが、差出人のドメインと合わない
 * - `unreadable`: つなぎが見出しを返さないため、確かめられない（MCP に切り替えた会社の、添付のあるメールなど。第14.3.6.7節）
 */
export type MailAuthKind = 'pass' | 'no_result' | 'none' | 'fail' | 'mismatch' | 'unreadable';

/**
 * Google が付けた送信元の確かめの結果を、種類に分けて読む。
 *
 * @param headers メールの見出し（並びのまま。Google が付けたものがいちばん上）
 * @param fromAddress 差出人のアドレス
 * @remarks いちばん上の `Authentication-Results` が Google（`mx.google.com`）のものでなければ `no_result`。送った側が書いた見出しは信じない
 */
export function mailAuthKind(headers: readonly { name: string; value: string }[], fromAddress: string): MailAuthKind {
  const first = headers.find((h) => h.name.toLowerCase() === 'authentication-results');
  if (!first) return 'no_result';
  const v = first.value.replace(/\s+/g, ' ').trim();
  // 確かめた者（authserv-id）が Google のときだけ信じる
  if (!/^mx\.google\.com\s*;/i.test(v)) return 'no_result';
  const r = /\bdmarc=([a-z]+)\b([^;]*)/i.exec(v);
  if (!r || r[1]!.toLowerCase() === 'none') return 'none';
  if (r[1]!.toLowerCase() !== 'pass') return 'fail';
  const from = /\bheader\.from=([a-z0-9.-]+)/i.exec(r[2]!);
  const domain = fromAddress.split('@')[1]?.toLowerCase() ?? '';
  return from && domain && from[1]!.toLowerCase() === domain ? 'pass' : 'mismatch';
}

/**
 * Google が付けた送信元の確かめの結果から、DMARC が通り差出人のドメインと合ったかを読む。
 *
 * @param headers メールの見出し（並びのまま。Google が付けたものがいちばん上）
 * @param fromAddress 差出人のアドレス
 */
export function dmarcPassed(headers: readonly { name: string; value: string }[], fromAddress: string): boolean {
  return mailAuthKind(headers, fromAddress) === 'pass';
}

/** 窓口のアカウントのメール箱。 */
export interface Mailbox {
  /** 窓口のアカウントの本来のアドレス。 */
  readonly address: string;
  /**
   * AI のためのつなぎ（MCP）の箱か（仕様書 第14.3.6.7節）。送信元の別名と、足す見出しは使えない。
   */
  readonly viaMcp?: true;
  /** 受信トレイか送信済みの、この日時より後のメールの ID（新しい順）。 */
  list(folder: 'inbox' | 'sent', since: Date, limit: number): Promise<string[]>;
  get(id: string): Promise<MailItem | null>;
  /** 一覧で見えた見出しだけの 1 通（本文は空）。覚えていなければ `null`。1 通ずつ読む回数を減らすため。 */
  head?(id: string): MailItem | null;
  /** 差出人に使えるアドレス（本来のアドレスと、Gmail に登録した別名。小文字）。 */
  sendAs(): Promise<string[]>;
  send(m: {
    from: string; to: string; subject: string; body: string; inReplyTo: string | null; references: string | null; threadId: string | null; listUnsubscribe?: string | null;
    /** HTML の本文（文字だけの本文と一緒に送る。外部のアプリからの配信。第13.4.4節）。 */
    html?: string | null;
    /** HTML に埋め込む画像（`cid`）。 */
    inline?: { cid: string; mime: string; bytes: Uint8Array }[];
    /** 足す見出し（`X-` で始まる名前だけ）。 */
    headers?: Record<string, string>;
  }): Promise<{ messageId: string; /** 送ったメールのスレッド（分かる口だけ）。返事が、どのメールへのものかを確かめる */ threadId?: string }>;
  /** この日時より後に送ったメールのおよその数（Gmail の 1 日の上限に合わせて送る量を抑えるため。第13.4.4節）。 */
  countSent(since: Date): Promise<number>;
}

/** 窓口のアカウントを読めない（預けていない・許可が取り消された・Google に届かない）。`status` は Gmail の答えの番号（届かなければ無い）。 */
export class MailboxUnavailableError extends Error {
  /** @param blocked Google の設定（確かめの問い・管理者の禁止）で止まった。時間をおいても、設定を直すまで読めない */
  constructor(message: string, readonly status?: number, readonly blocked = false) {
    super(message);
  }
}

/** `名前 <addr>` から名前とアドレスを取り出す。 */
export function parseAddress(v: string): { name: string; address: string } {
  const s = decodeHeaderWords(v).trim();
  const m = /^(.*?)\s*<([^>]+)>\s*$/.exec(s);
  if (m) return { name: m[1]!.replace(/^"|"$/g, '').trim(), address: m[2]!.trim().toLowerCase() };
  return { name: '', address: s.toLowerCase() };
}

/** 見出しのアドレスの並び（`a, B <b>`）をアドレスだけにする。 */
function addresses(v: string): string[] {
  return v.split(',').map((x) => parseAddress(x).address).filter((x) => x.includes('@'));
}

/**
 * Gmail の 1 通（`format=full` か、届いたままのメールを分けたもの）を読む形にする。
 *
 * @param address 窓口のアカウントのアドレス。会社の Google グループを通ったメールを、一斉の配信とみなさないために使う（第9.5.1.1.3節、ADR-0215）
 */
export function toItem(m: { id: string; threadId: string; internalDate?: string; payload?: GmailPart & { headers?: { name: string; value: string }[] } }, address = ''): MailItem {
  const p = m.payload ?? {};
  const viaGroup = isCompanyGroup(header(p, 'List-Id'), companyDomainOf(address));
  const from = parseAddress(header(p, 'From'));
  const replyTo = header(p, 'Reply-To');
  return {
    id: m.id, threadId: m.threadId,
    from: decodeHeaderWords(header(p, 'From')), fromName: from.name, fromAddress: from.address,
    replyAddress: replyTo ? parseAddress(replyTo).address : from.address,
    to: [...new Set([...addresses(header(p, 'To')), ...addresses(header(p, 'Cc')), ...addresses(header(p, 'Delivered-To'))])],
    subject: decodeHeaderWords(header(p, 'Subject')),
    date: new Date(Number(m.internalDate ?? Date.now())).toISOString(),
    messageIdHeader: header(p, 'Message-ID') || header(p, 'Message-Id'),
    references: header(p, 'References'),
    body: extractBody(p),
    bulk: (!viaGroup && (!!header(p, 'List-Unsubscribe') || !!header(p, 'List-Id') || /bulk|list|junk/i.test(header(p, 'Precedence')))) || /auto-(generated|replied)/i.test(header(p, 'Auto-Submitted')),
    dmarc: dmarcPassed(p.headers ?? [], from.address),
    auth: mailAuthKind(p.headers ?? [], from.address),
  };
}

/** Gmail API で読む窓口のアカウント。 */
export class GoogleMailbox implements Mailbox {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    readonly address: string,
    private readonly creds: { clientId: string; clientSecret: string; refreshToken: string },
    private readonly endpoints = { gmail: 'https://gmail.googleapis.com/gmail/v1', oauth: GOOGLE_OAUTH_ENDPOINTS as GoogleOAuthEndpoints },
    /** 呼んだ回数を数える会社（第14.3.5.5節）。無ければ数えない。 */
    private readonly tenantId?: string,
  ) {}

  private async accessToken(force = false): Promise<string> {
    if (!force && this.token && this.token.expiresAt - 60_000 > Date.now()) return this.token.value;
    try {
      const t = await refreshGoogleAccessToken(this.creds, this.endpoints.oauth);
      this.token = { value: t.accessToken, expiresAt: Date.now() + t.expiresIn * 1000 };
      return t.accessToken;
    } catch (err) {
      throw new MailboxUnavailableError(`窓口のアカウントの許可が取り消されたか、期限が切れています。管理者がつなぎ直してください（${err instanceof Error ? err.message : String(err)}）`);
    }
  }

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const url = `${this.endpoints.gmail}/users/me${path}`;
      if (this.tenantId) countGoogleCall(this.tenantId, url);
      const res = await fetch(url, {
        ...init, headers: { authorization: `Bearer ${await this.accessToken(attempt > 0)}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(20_000),
      }).catch((err: unknown) => { throw new MailboxUnavailableError(`Gmail に届きませんでした（${err instanceof Error ? err.message : String(err)}）`); });
      if (res.status === 401 && attempt === 0) continue;
      if (!res.ok) throw new MailboxUnavailableError(`Gmail が断りました（${res.status}）`, res.status);
      return (await res.json()) as T;
    }
    throw new MailboxUnavailableError('Gmail に断られました（401）');
  }

  async list(folder: 'inbox' | 'sent', since: Date, limit: number): Promise<string[]> {
    const q = `in:${folder} after:${Math.floor(since.getTime() / 1000)}`;
    const r = await this.call<{ messages?: { id: string }[] }>(`/messages?q=${encodeURIComponent(q)}&maxResults=${Math.min(limit, 100)}`);
    return (r.messages ?? []).map((m) => m.id);
  }

  async get(id: string): Promise<MailItem | null> {
    try {
      return toItem(await this.call(`/messages/${encodeURIComponent(id)}?format=full`), this.address);
    } catch (err) {
      if (err instanceof MailboxUnavailableError && /404|410/.test(err.message)) return null;
      throw err;
    }
  }

  async sendAs(): Promise<string[]> {
    const r = await this.call<{ sendAs?: { sendAsEmail: string; verificationStatus?: string }[] }>('/settings/sendAs');
    return [...new Set([this.address, ...(r.sendAs ?? []).filter((x) => !x.verificationStatus || x.verificationStatus === 'accepted').map((x) => x.sendAsEmail.toLowerCase())])];
  }

  async countSent(since: Date): Promise<number> {
    const q = `in:sent after:${Math.floor(since.getTime() / 1000)}`;
    const r = await this.call<{ resultSizeEstimate?: number }>(`/messages?q=${encodeURIComponent(q)}&maxResults=1`);
    return r.resultSizeEstimate ?? 0;
  }

  async send(m: Parameters<Mailbox['send']>[0]): Promise<{ messageId: string; threadId?: string }> {
    const raw = buildRawMessage({
      from: m.from, to: [m.to], cc: [], subject: m.subject, body: m.body, inReplyTo: m.inReplyTo, references: m.references,
      ...(m.listUnsubscribe ? { listUnsubscribe: m.listUnsubscribe } : {}), ...(m.html ? { html: m.html } : {}), ...(m.inline?.length ? { inline: m.inline } : {}),
      ...(m.headers ? { headers: m.headers } : {}),
    });
    const r = await this.call<{ id: string; threadId?: string }>('/messages/send', { method: 'POST', body: JSON.stringify({ raw, ...(m.threadId ? { threadId: m.threadId } : {}) }) });
    return { messageId: r.id, ...(r.threadId ? { threadId: r.threadId } : {}) };
  }
}

/**
 * 見本の箱の基準の時刻（いまの時刻の、時の初め）。同じ時間の中では同じ日時を返す。
 * 起動の時刻にすると、開発サーバーを 3 日より長く動かしたときに、見本のメールが読む範囲（直近 3 日）から外れて 1 通も読めなくなる
 * （2026-11-27 の自動テストで起きた）。時が変わって日時がずれても、読んだメールは ID で見分けるので、二重には残らない。
 */
const mockBase = (): number => Math.floor(Date.now() / 3_600_000) * 3_600_000;

/** 見本の箱が送ったメール（会社ごと。プロセスの記憶だけ。外には何も送らない）。 */
const mockSent = new Map<string, MailItem[]>();

/** 見本の箱に、あとから届いたことにするメール（自動テストで、配信の停止の返信や送れなかった知らせを試すため）。 */
const mockArrived = new Map<string, MailItem[]>();

/**
 * 開発の見本の会社の窓口のアカウント。問い合わせ 2 通（Web のフォームの通知・別名に届いた直接のメール）と、
 * 問い合わせでないもの 2 通（メールマガジン・営業の売り込み）を返す。送ったメールは記憶に置くだけ。
 */
export class MockMailbox implements Mailbox {
  constructor(readonly address: string) {}

  /** 見本の箱が送ったメールを消す（自動テストで、前のテストの送信を持ち越さないため）。 */
  static clear(): void {
    mockSent.clear();
    mockArrived.clear();
  }

  /** 見本の箱の受信トレイに 1 通届いたことにする（自動テスト用）。 */
  static deliver(address: string, item: Omit<MailItem, 'threadId' | 'fromName' | 'replyAddress' | 'messageIdHeader' | 'references' | 'bulk'> & Partial<MailItem>): void {
    const list = mockArrived.get(address) ?? [];
    list.push({ threadId: `thread-${item.id}`, fromName: '', replyAddress: item.fromAddress, messageIdHeader: `<${item.id}@mock>`, references: '', bulk: false, ...item });
    mockArrived.set(address, list);
  }

  /** 見本の箱が送ったメール（自動テスト用）。 */
  static sent(address: string): MailItem[] {
    return [...(mockSent.get(address) ?? [])];
  }

  private get domain(): string {
    return this.address.split('@')[1] ?? 'example.jp';
  }

  private inbox(): MailItem[] {
    const base0 = mockBase();
    const at = (h: number) => new Date(base0 - h * 3_600_000).toISOString();
    const d = this.domain;
    const base = (x: Partial<MailItem> & Pick<MailItem, 'id' | 'from' | 'subject' | 'body'>): MailItem => {
      const f = parseAddress(x.from);
      return {
        threadId: `thread-${x.id}`, fromName: f.name, fromAddress: f.address, replyAddress: f.address, to: [this.address], date: at(1),
        messageIdHeader: `<${x.id}@mock.${d}>`, references: '', bulk: false, ...x,
      };
    };
    return [
      base({
        id: `mock-inq-${d}-form`, from: `Web サイト <wordpress@${d}>`, subject: '【お問い合わせ】資料のご請求', date: at(5),
        body: 'Web サイトのお問い合わせフォームから送信がありました。\n\nお名前: 山本 太郎\nメールアドレス: yamamoto@example.com\n電話番号: 03-5555-0101\nお問い合わせ内容: 法人向けプランの資料がほしいです。来週中に社内で検討したいので、急ぎでお願いします。\nどこで知りましたか: 検索',
      }),
      base({
        id: `mock-inq-${d}-direct`, from: '佐々木 花子 <sasaki@example.net>', subject: '見積もりのお願い', to: [`sales@${d}`], date: at(3),
        body: 'はじめまして。佐々木と申します。\n知人の紹介でご連絡しました。10 名で使う場合の見積もりをお願いできますでしょうか。\nよろしくお願いいたします。',
      }),
      base({
        id: `mock-inq-${d}-news`, from: 'ニュース便 <news@example.org>', subject: '今週のニュース（第 42 号）', date: at(4), bulk: true,
        body: '今週の話題をお届けします。配信の停止はこちらから。',
      }),
      base({
        id: `mock-inq-${d}-sales`, from: '営業部 <hello@vendor.example>', subject: 'Web 集客のご提案', date: at(2),
        body: '突然のご連絡失礼いたします。弊社サービスのご案内です。貴社の Web 集客を支援いたします。ぜひ一度オンラインでご説明させてください。',
      }),
    ];
  }

  async list(folder: 'inbox' | 'sent', since: Date, limit: number): Promise<string[]> {
    const items = folder === 'inbox' ? [...this.inbox(), ...(mockArrived.get(this.address) ?? [])] : (mockSent.get(this.address) ?? []);
    return items.filter((m) => m.date > since.toISOString()).sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit).map((m) => m.id);
  }

  async get(id: string): Promise<MailItem | null> {
    return [...this.inbox(), ...(mockArrived.get(this.address) ?? []), ...(mockSent.get(this.address) ?? [])].find((m) => m.id === id) ?? null;
  }

  async sendAs(): Promise<string[]> {
    return [this.address, `sales@${this.domain}`];
  }

  async send(m: Parameters<Mailbox['send']>[0]): Promise<{ messageId: string; threadId?: string }> {
    const id = `mock-sent-${Math.random().toString(36).slice(2, 10)}`;
    const list = mockSent.get(this.address) ?? [];
    list.push({
      id, threadId: m.threadId ?? `thread-${id}`, from: m.from, fromName: '', fromAddress: m.from, replyAddress: m.from, to: [m.to.toLowerCase()],
      subject: m.subject, date: new Date().toISOString(), messageIdHeader: `<${id}@mock>`, references: m.references ?? '', body: m.body, bulk: false,
      ...(m.html ? { html: m.html } : {}), ...(m.headers ? { headers: m.headers } : {}), ...(m.listUnsubscribe ? { listUnsubscribe: m.listUnsubscribe } : {}),
    } as MailItem);
    mockSent.set(this.address, list);
    return { messageId: id, threadId: m.threadId ?? `thread-${id}` };
  }

  async countSent(since: Date): Promise<number> {
    return (mockSent.get(this.address) ?? []).filter((m) => m.date > since.toISOString()).length;
  }
}

/** 窓口のアカウントを開くのに使うもの。 */
export interface MailboxDeps {
  repo: Repository;
  box: SecretBox;
  /** その会社の Google の出どころ（`mock` なら見本の箱）。 */
  sourceFor(tenantId: string): string;
  /** AI が動かす読み書きを MCP に切り替えた会社のためのもの（第14.3.6節）。無ければ、いつも REST。 */
  agent?: MailboxAgent;
}

/** AI のためのつなぎの、窓口のアカウントの口。`buildGoogleAgent` が作る。 */
export interface MailboxAgent {
  /** 会社のつなぎ。`stopped` は、期限の日を過ぎて準備がそろっていない。 */
  route(tenantId: string): Promise<'rest' | 'mcp' | 'stopped'>;
  open(tenantId: string, address: string): Mailbox;
}

/** 窓口のアカウントの、AI のための許可の種類（会社の接続）。 */
export const MAILBOX_AGENT_KIND = 'inquiry_mailbox_agent' as const;

/** 会社ごとの開いた箱（アクセス トークンを使い回す）。預け直したら作り直す。 */
const opened = new Map<string, { key: string; box: Mailbox }>();

/**
 * 会社の窓口のアカウントを開く。預けていなければ `null`。
 *
 * @param by だれが動かすか（仕様書 第14.3.6.2節）。`person` は、**人が画面で見る・AI がかかわらない自動の処理**（外部のアプリからの配信・決まった文の連絡）
 *   だけに使う。使うところは `google-agent-callers.test.ts` の一覧で決めている
 * @throws {MailboxUnavailableError} 会社の Google のクライアントが無いとき・MCP の会社で、窓口の AI のための許可が無いとき
 */
export async function openMailbox(deps: MailboxDeps, tenantId: string, by: 'agent' | 'person' = 'agent'): Promise<Mailbox | null> {
  const cred = await deps.repo.getTenantCredential(tenantId, MAILBOX_KIND);
  const address = typeof cred?.meta['email'] === 'string' ? cred.meta['email'] : '';
  if (!cred || !address) return null;
  const mock = cred.meta['mock'] === true || deps.sourceFor(tenantId) === 'mock';
  if (!mock && by === 'agent' && deps.agent) {
    const route = await deps.agent.route(tenantId);
    if (route === 'stopped') throw new MailboxUnavailableError('AI のための Google のつなぎの準備がまだのため、窓口のメールを扱えません。管理者に伝えてください');
    if (route === 'mcp') {
      const grant = await deps.repo.getTenantCredential(tenantId, MAILBOX_AGENT_KIND);
      if (!grant?.secretEnc || grant.meta['email'] !== address) {
        throw new MailboxUnavailableError('窓口のアカウントに、AI のための許可がありません。管理者ページの「接続」の「窓口のメール」で許可してください');
      }
      return deps.agent.open(tenantId, address);
    }
  }
  const key = `${cred.updatedAt}:${address}`;
  const hit = opened.get(tenantId);
  if (hit?.key === key) return hit.box;
  let box: Mailbox;
  if (mock) {
    box = new MockMailbox(address);
  } else {
    const client = await deps.repo.getTenantCredential(tenantId, 'google_oauth');
    const clientId = typeof client?.meta['clientId'] === 'string' ? client.meta['clientId'] : '';
    if (!client?.secretEnc || !clientId || !cred.secretEnc) throw new MailboxUnavailableError('会社の Google 接続の設定がありません。管理者に伝えてください');
    box = new GoogleMailbox(address, { clientId, clientSecret: deps.box.decrypt(client.secretEnc), refreshToken: deps.box.decrypt(cred.secretEnc) }, undefined, tenantId);
  }
  opened.set(tenantId, { key, box });
  return box;
}
