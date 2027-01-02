/**
 * @file 業務システムへの接続口（コネクタ）の型。メール・予定・タスク・チャット・ドライブ・ドキュメント・スプレッドシート・スライドの操作を定める。
 *
 * ツール層はこのインターフェースだけを見て、Google の API を直接呼ばない。
 * 実装は `mock`（ダミー）と `google`（仕様書 第14.3.4節。Gmail とカレンダーから）の 2 つ。
 * どちらも返す値に出どころ（`DataSource`）を含め、ダミーを本物と取り違えないようにする。
 *
 * @see 仕様書 第14.5節 Google 以外のグループウェアへの対応
 * @see 仕様書 第24.2節 第 6 項
 */

import type { SlideDesign } from '@m2office/shared';
import type { SlidePlan } from '../slides/plan.js';
import type { TemplateManifest } from '../slides/template.js';

/** 値の出どころ。画面と監査ログで区別して表示する。 */
export type DataSource = 'mock' | 'google';

/**
 * 接続口が呼べないときの理由（仕様書 第14.3.4節「断るときの言葉」）。
 *
 * - `not-connected`: 本人が Google と接続していない
 * - `revoked`: 許可が取り消されたか、期限が切れた
 * - `insufficient-scope`: その操作に要る許可が無い
 * - `api-disabled`: 会社の Google Cloud で、その API が有効になっていない
 * - `no-client` / `client-error`: 会社の OAuth クライアントが無い・誤っている
 * - `not-implemented`: その会社の接続口で、まだ本物につないでいないサービス（準備中）
 * - `unreachable`: Google に届かない・混み合っている
 *
 * 次の 4 つは、AI が動かすものを MCP に切り替えた会社だけで起きる（仕様書 第14.3.6節）。
 *
 * - `needs-answer`: 行う前に、Google が本人の確かめを求めている
 * - `policy-blocked`: 会社の Google の管理者が、AI からの操作を止めている（本人が「許可しない」を選んだときも）
 * - `daily-limit`: Google の 1 日の量の上限に達した
 * - `not-ready`: 期限の日を過ぎたが、管理者の準備がそろっていない
 */
export type ConnectorUnavailableKind =
  | 'not-connected' | 'revoked' | 'insufficient-scope' | 'api-disabled'
  | 'no-client' | 'client-error' | 'not-implemented' | 'unreachable'
  | 'needs-answer' | 'policy-blocked' | 'daily-limit' | 'not-ready';

/**
 * 接続口が呼べないことを伝える例外（ADR-0022）。
 *
 * @remarks
 * **文にはメールや予定の中身を入れない。** 実行の失敗の理由として、管理者の一覧にも出るためである。
 * エンジンは、読むだけのツール（危険度 `read`）でこれを受けたら実行を止めず、
 * 「取得できませんでした」と理由つきで推論に返す。書くツールならステップを失敗にする。
 */
export class ConnectorUnavailableError extends Error {
  constructor(readonly kind: ConnectorUnavailableKind, message: string) {
    super(message);
    this.name = 'ConnectorUnavailableError';
  }
}

/** メールに添えるファイル（見積書の PDF など。第9.5.8節）。 */
export interface MailAttachment {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

/** 誰の権限で接続するか。利用者本人の認可で動く（仕様書 第14.3節）。 */
export interface ConnectorPrincipal {
  tenantId: string;
  userId: string;
  /**
   * だれが動かしたか（仕様書 第14.3.6.2節）。`person` は、人が画面で押し、AI が動かさず、AI に中身を読ませないもの。
   * 渡さなければ `agent`（AI が動かすもの）とみなす。`person` を渡すところは {@link byPerson} だけにし、テストで一覧を固定する。
   */
  by?: 'agent' | 'person';
}

/**
 * 人が画面で動かした呼び出しとして印を付ける（仕様書 第14.3.6.2節の `person`）。
 *
 * @remarks 足すときは、仕様書の表に当てはまるかを確かめ、テスト（`google-agent-callers.test.ts`）の一覧に足す
 */
export function byPerson<T extends ConnectorPrincipal>(p: T): T & { by: 'person' } {
  return { ...p, by: 'person' };
}

export interface MailSummary {
  id: string;
  /** スレッドの ID（分かる接続口だけ）。 */
  threadId?: string;
  from: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  unread: boolean;
  labels: string[];
}

/**
 * スレッドの 1 通の見出し（メールの片付け。仕様書 第9.5.1.1節）。本文は持たない。
 *
 * @remarks 本人が送ったものは `labels` に `SENT` を持つ。受信トレイにあるものは `INBOX`
 */
export interface MailHead {
  id: string;
  threadId: string;
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  snippet: string;
  receivedAt: string;
  labels: string[];
  /** 配信のメールか（`List-Unsubscribe`・`List-Id`・`Precedence: bulk`、またはプロモーション。第44.4節と同じ決まり）。 */
  bulk: boolean;
  /** `List-Id` の値（会社の Google グループを通ったかを見る。第9.5.1.1.3節）。無ければ空。見出しを返さない接続口（MCP）では未定義。 */
  listId?: string;
}

export interface MailMessage extends MailSummary {
  body: string;
  /** `Reply-To` の値。Google グループは差出人をグループの名前に書き換えることがあり、そのときの本当の差出人はここにある。無ければ省く。返さない接続口（MCP）もある。 */
  replyTo?: string;
  /** HTML の本文（`thread` に `html: true` を渡し、HTML の部分があるときだけ。外から届いたままなので、画面に出す前に動くものを外す）。 */
  html?: string;
  /**
   * 差出人のドメインの認証が通ったか（Gmail が付けた認証の結果で、DMARC か、差出人のドメインに合う DKIM が通っている）。
   * 分からない接続口（見本）では未定義。未定義は通っていないものとして扱う（名刺の署名。第27.6.1節）。
   */
  senderAuthenticated?: boolean;
  /** 添付の名前。中身を読めない接続口（MCP）だけが返す（添付があることを、本人に伝えるため）。 */
  attachmentNames?: string[];
}

/** Google に登録した会議室（リソース）。自分のアドレスを持つカレンダーとして扱われる（仕様書 第37.19.3節）。 */
export interface CalendarRoom {
  email: string;
  name: string;
}

/** 予定に足した会議室と、その返事。 */
export interface EventRoom extends CalendarRoom {
  answer: 'accepted' | 'declined' | 'waiting';
}

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  /** 参加者（人だけ。会議室は `rooms`） */
  attendees: string[];
  /** 足してある会議室（あるときだけ） */
  rooms?: EventRoom[];
  location: string | null;
  /** 終日の予定。`start`・`end` はその日の 0 時と翌日の 0 時（日本時間。仕様書 第14.3.4節）。 */
  allDay?: boolean;
  /** カレンダーでその予定を開くリンク（Google が返したときだけ）。 */
  url?: string;
}

/** 参加者ごとの予定が埋まっている時間帯。 */
export interface BusySlot {
  email: string;
  start: string;
  end: string;
}

export interface TaskItem {
  id: string;
  title: string;
  due: string | null;
  completed: boolean;
  /** ToDo の画面でそれを開くリンク（Google が返したときだけ）。 */
  url?: string;
}

/** ドライブのファイル。M2Office が作ったか、利用者が選んだものだけが見える（`drive.file`。仕様書 第14.3.2節）。 */
export interface DriveFile {
  id: string;
  name: string;
  kind: 'document' | 'spreadsheet' | 'presentation' | 'pdf' | 'form' | 'folder' | 'other';
  modifiedAt: string;
  /** 開くリンク。見本の接続口では `null`。 */
  url: string | null;
}

/** メールの添付 1 つの様子（中身は持たない。資料の取り込み。仕様書 第44.4節）。 */
export interface MailAttachmentPart {
  /** 中身を読むときに渡す ID。 */
  attachmentId: string;
  name: string;
  mime: string;
  size: number;
  /** 本文の HTML から `cid:` で指されている（署名やロゴなど、本文に埋め込まれた画像）。 */
  embedded: boolean;
}

/** 1 通の添付の一覧（第44.4節）。 */
export interface MailAttachmentList {
  id: string;
  from: string;
  subject: string;
  receivedAt: string;
  /** 配信のメール（`List-Unsubscribe`・`List-Id`・`Precedence: bulk` を持つか、プロモーションに振り分けられたもの）。 */
  bulk: boolean;
  parts: MailAttachmentPart[];
}

/** 添付のあるメールを探す範囲（秒の UNIX 時刻。受け取ったメールだけ。ごみ箱・迷惑メール・送信済み・下書きは含めない）。 */
export interface MailAttachmentQuery {
  after?: number;
  before?: number;
  pageToken?: string;
  limit?: number;
}

export interface MailConnector {
  /**
   * 受信トレイの「メイン」のメールを新しい順に返す（仕様書 第14.3.4節「Gmail」）。
   *
   * @remarks プロモーション・ソーシャル・新着・フォーラムに振り分けられたものと、迷惑メールは含めない
   */
  list(p: ConnectorPrincipal, opts: { since?: string; limit?: number }): Promise<MailSummary[]>;
  /**
   * 受信トレイの「メイン」の未読を数え、新しいものを返す（仕様書 第10.9.2節・第14.3.4節）。
   *
   * @param opts.since この時刻以降の未読だけにする（任意）
   * @returns 未読の数（`more` が真なら、数えた上限より多い）と、新しい順の `limit` 通（上限 50）
   */
  unread(p: ConnectorPrincipal, opts: { limit?: number; since?: string }): Promise<{ total: number; more: boolean; items: MailSummary[] }>;
  /** 1 通を本文つきで返す。見つからなければ `null`。 */
  get(p: ConnectorPrincipal, id: string): Promise<MailMessage | null>;
  /**
   * 1 通の添付と Message-ID を返す（受け取った注文書を受注に入れる。仕様書 第42.13.1節）。読むだけ。
   *
   * @param opts.maxBytes 合わせてこの大きさまで読む（超えた添付は読まない）
   * @remarks 持たない接続口では未定義
   */
  attachments?(p: ConnectorPrincipal, id: string, opts?: { maxBytes?: number }): Promise<{ messageId: string; files: { name: string; mime: string; bytes: Uint8Array }[] }>;
  /**
   * 添付のあるメールの ID を新しい順に 1 ページ返す（資料の取り込み。仕様書 第44.4節）。読むだけ。
   *
   * @returns ID と次のページの印（無ければ `null`）
   * @remarks 持たない接続口では未定義
   */
  attachmentPage?(p: ConnectorPrincipal, q: MailAttachmentQuery): Promise<{ ids: string[]; next: string | null }>;
  /** 範囲の中の添付のあるメールのおおよその数（費用の目安のため。第44.11節）。分からなければ `null`。 */
  attachmentCount?(p: ConnectorPrincipal, q: Pick<MailAttachmentQuery, 'after' | 'before'>): Promise<number | null>;
  /** 1 通の添付の一覧。中身は読まない。見つからなければ `null`。 */
  attachmentParts?(p: ConnectorPrincipal, id: string): Promise<MailAttachmentList | null>;
  /** 添付 1 つの中身。見つからなければ `null`。 */
  attachmentBytes?(p: ConnectorPrincipal, id: string, attachmentId: string): Promise<Uint8Array | null>;
  /**
   * 仕事のやり取りになりうるスレッドの ID を、新しい順に 1 ページ返す（ナレッジの整理。第44.18節）。
   * ごみ箱・迷惑メール・下書き・チャット・プロモーション・ソーシャル・新着・フォーラムは含めない。
   */
  threadPage?(p: ConnectorPrincipal, q: MailAttachmentQuery): Promise<{ ids: string[]; next: string | null }>;
  /** 範囲の中の {@link MailConnector.threadPage} のスレッドのおおよその数（費用の目安。第44.18.5節）。分からなければ `null`。 */
  threadCount?(p: ConnectorPrincipal, q: Pick<MailAttachmentQuery, 'after' | 'before'>): Promise<number | null>;
  /** 検索の条件（Gmail の検索の書き方）で探す。本文は返さない。 */
  search(p: ConnectorPrincipal, q: { query: string; limit?: number }): Promise<MailSummary[]>;
  /**
   * メールを送る。承認ステップの直後か、承認したまとめてのメールの送信でしか呼ばれない（危険度 external-send。仕様書 第9.4節・第27.9.1節）。
   *
   * @param mail.listUnsubscribe 配信の停止の URL（宣伝のメール。見出しの `List-Unsubscribe` と、押すだけで止まる `List-Unsubscribe-Post` を付ける）
   */
  send(
    p: ConnectorPrincipal,
    mail: { to: string[]; cc: string[]; subject: string; body: string; replyTo: string | null; listUnsubscribe?: string; attachments?: MailAttachment[] },
  ): Promise<{ messageId: string; threadId?: string }>;
  /**
   * スレッドのメールを、本文つきで古い順に返す（社外との日程調整の返事を見る。仕様書 第9.5.3.1節）。見つからなければ空。
   *
   * @param opts.html HTML の本文も返す（メールの画面で、Gmail と同じ見た目で出す。埋め込みの画像も中身を入れる。第9.5.1.1節）
   * @remarks 持たない接続口では未定義
   */
  thread?(p: ConnectorPrincipal, threadId: string, opts?: { html?: boolean }): Promise<MailMessage[]>;
  /**
   * いまの受信箱の履歴の番号（メールの片付けの見回りの起点。仕様書 第9.5.1.1節）。
   *
   * @remarks 持たない接続口では未定義
   */
  historyStart?(p: ConnectorPrincipal): Promise<string>;
  /**
   * 本人が Gmail で作ったラベルの、ID と名前（カテゴリーの手がかり。第9.5.1.1.4節）。読むだけ。
   *
   * @returns Gmail がはじめから持つもの（受信トレイ・重要・プロモーションなど）は入れない
   * @remarks 持たない接続口では未定義
   */
  labelNames?(p: ConnectorPrincipal): Promise<Map<string, string>>;
  /**
   * 履歴の番号から後に、メールが届いた・送った・ラベルが変わったスレッドの ID を返す（第9.5.1.1節）。
   *
   * @returns 新しい履歴の番号と、変わったスレッドの ID。番号が古すぎて読めなければ `null`（直近を見直す）
   * @remarks 履歴を持たない接続口（MCP）は、届いた・送ったものだけを検索で返し、読めた見出しを `heads` に入れる。
   * このとき `threadIds` は「メイン」と送ったものだけで、**ラベルが変わったこと（アーカイブなど）は分からない**
   */
  historySince?(p: ConnectorPrincipal, startHistoryId: string): Promise<{ historyId: string; threadIds: string[]; heads?: Map<string, MailHead[]> } | null>;
  /** 検索の条件に合うメールのスレッドの ID を、新しい順に重ねずに `limit` 個まで返す（最初の見直し。第9.5.1.1節）。 */
  threadIdsOf?(p: ConnectorPrincipal, query: string, limit: number): Promise<string[]>;
  /** スレッドのメールの見出しを古い順に返す。本文は読まない。見つからなければ空（第9.5.1.1節）。 */
  threadHeads?(p: ConnectorPrincipal, threadId: string): Promise<MailHead[]>;
  /** 返信の下書きを作る。**送信はしない**（仕様書 第9.5.1節）。 */
  createDraft(
    p: ConnectorPrincipal,
    draft: { replyTo: string | null; to: string; subject: string; body: string },
  ): Promise<{ draftId: string }>;
}

export interface CalendarConnector {
  /** 期間内の予定を開始時刻の順に返す。 */
  list(p: ConnectorPrincipal, range: { from: string; to: string }): Promise<CalendarEvent[]>;
  /** 予定を 1 件読む。見つからない・消してあるなら `null`。 */
  get(p: ConnectorPrincipal, q: { eventId: string }): Promise<CalendarEvent | null>;
  /** 本人のカレンダーの一覧に出ている会議室（仕様書 第37.19.3節）。 */
  rooms(p: ConnectorPrincipal): Promise<CalendarRoom[]>;
  /**
   * 参加者の埋まっている時間帯を返す。
   *
   * @returns `busy` は埋まっている時間帯。`unknown` は予定を見られなかった人（社外・非公開など）。
   *   **見られなかった人を「空き」とみなさない**（仕様書 第14.3.4節）
   */
  freeBusy(
    p: ConnectorPrincipal,
    q: { emails: string[]; from: string; to: string },
  ): Promise<{ busy: BusySlot[]; unknown: string[] }>;
  /**
   * 予定を作成し、参加者を招待する。
   *
   * `location`・`description` は任意（会議室の予約で、予約したものの名前と場所を入れる。仕様書 第37.6節）。
   * `allDay` なら終日の予定にし、`start` は日（`YYYY-MM-DD`）、`end` はその次の日（プロジェクトの作業の期日。第62.18.6節）。
   * `rooms` は足す会議室のアドレス（会議室のアドレスでなければ例外にする）。
   */
  create(
    p: ConnectorPrincipal,
    ev: { title: string; start: string; end: string; attendees: string[]; rooms?: string[]; location?: string; description?: string; allDay?: boolean },
  ): Promise<{ eventId: string }>;
  /**
   * 予定を変える。参加者に変更の通知が届く（`quiet` なら送らない）。見つからなければ `null`。`allDay` は作るときと同じ。
   *
   * `attendees` は人だけで、足してある会議室は残る。会議室は `rooms` で足す・外す。
   */
  update(
    p: ConnectorPrincipal,
    ev: {
      eventId: string; title?: string; start?: string; end?: string; attendees?: string[]; rooms?: { add?: string[]; remove?: string[] };
      location?: string; description?: string; allDay?: boolean; quiet?: boolean;
    },
  ): Promise<{ eventId: string } | null>;
  /** 予定を取り消す。参加者に取り消しの通知が届く。見つからなければ `null`。 */
  cancel(p: ConnectorPrincipal, ev: { eventId: string }): Promise<{ eventId: string } | null>;
}

export interface TaskConnector {
  list(p: ConnectorPrincipal, opts: { includeCompleted?: boolean }): Promise<TaskItem[]>;
  create(p: ConnectorPrincipal, t: { title: string; due: string | null }): Promise<{ taskId: string }>;
  /** 完了にする。見つからなければ `null`。 */
  complete(p: ConnectorPrincipal, t: { taskId: string }): Promise<{ taskId: string } | null>;
}

/** ドライブ（`drive.file` の範囲。仕様書 第9.4.4節）。 */
export interface DriveConnector {
  /** 名前で探す。見えるのは M2Office が作ったか、利用者が選んだファイルだけ。 */
  search(p: ConnectorPrincipal, q: { query: string; limit?: number }): Promise<DriveFile[]>;
  /** 中身を文字で読む（ドキュメント・スプレッドシート・スライド・PDF）。見つからなければ `null`。 */
  read(p: ConnectorPrincipal, fileId: string): Promise<{ file: DriveFile; text: string } | null>;
  createFolder(p: ConnectorPrincipal, f: { name: string; parentId: string | null }): Promise<DriveFile>;
  /**
   * ファイルをそのままの形で置く（契約書の PDF など。仕様書 第38.7節）。`drive.file` の範囲で、M2Office が作ったファイルになる。
   * 親のフォルダが見えなければ例外。
   */
  upload(p: ConnectorPrincipal, f: { name: string; mimeType: string; bytes: Uint8Array; parentId: string | null }): Promise<DriveFile>;
  /**
   * 中身をそのままの形で読む（仕様書 第38.7節）。見えない・ごみ箱・フォルダなら `null`、上限（25 MB）を超えれば `tooLarge`。
   */
  download(p: ConnectorPrincipal, fileId: string): Promise<{ file: DriveFile; mimeType: string; bytes: Uint8Array } | { tooLarge: true } | null>;
  /**
   * M2Office が作ったファイルを、指定した人と共有する。リンクによる一般公開はしない（仕様書 第9.4.4節）。
   * M2Office が作ったファイルでなければ `null`。
   */
  share(
    p: ConnectorPrincipal, s: { fileId: string; emails: string[]; role: 'reader' | 'commenter' | 'writer'; notify?: boolean },
  ): Promise<{ fileId: string; sharedWith: string[] } | null>;
  /**
   * 共有で足した権限を外す（資料の「自分だけ」に戻す。仕様書 第44.8節）。持ち主の権限は外さない。
   *
   * @param s.emails 外す人。`domain` は外す会社のドメイン
   * @returns 外した数。見えないファイルなら `null`
   */
  unshare(p: ConnectorPrincipal, s: { fileId: string; emails: string[]; domain: string | null }): Promise<number | null>;
  /**
   * M2Office が作ったファイルの中身を書き換える（資料の OKF の書き出し。仕様書 第44.16節）。見えないファイルなら `null`。
   */
  replace(p: ConnectorPrincipal, fileId: string, f: { mimeType: string; bytes: Uint8Array }): Promise<DriveFile | null>;
  /** 1 つのファイルの情報。見えない・ごみ箱なら `null`（承認の画面に名前を出すのに使う）。 */
  get(p: ConnectorPrincipal, fileId: string): Promise<DriveFile | null>;
  /**
   * ファイルをごみ箱へ移す（元に戻せる。完全には消さない。仕様書 第44.5節）。
   *
   * @returns 見えないファイルなら `false`
   */
  trash(p: ConnectorPrincipal, fileId: string): Promise<boolean>;
  /**
   * M2Office が作ったファイルを、会社のドメインの全員が**閲覧だけ**できるようにする（仕様書 第14.3.4節、ADR-0025）。
   * 検索には出さず、リンクを知っている社内の人だけが開ける。見えないファイルなら `null`。
   *
   * @param s.domain 会社のドメイン（例: `oesf.jp`）。個人向けのドメインを渡さないことは呼ぶ側が守る
   */
  shareWithDomain(p: ConnectorPrincipal, s: { fileId: string; domain: string }): Promise<{ fileId: string; domain: string } | null>;
  /**
   * 本人が `since` より後に開いたファイルと、最後に開いた時刻（ドライブの `viewedByMeTime`。仕様書 第44.16.1節）。
   * 見えるのは M2Office が置いたファイルと本人が選んだファイルだけ（`drive.file` の範囲）。
   *
   * @param since これより後に開いたものだけ。`null` なら開いたことのあるものすべて
   * @param limit 返す数の上限
   */
  viewedSince(p: ConnectorPrincipal, since: string | null, limit: number): Promise<{ id: string; viewedAt: string }[]>;
  /**
   * ファイルかフォルダの共有を読む（書き出しの置き場が社外に届くかを確かめる。仕様書 第52.5節）。
   * 共有ドライブの中なら、共有ドライブのメンバーも含む。見えない・読めないなら `null`（呼ぶ側は社外とみなす）。
   */
  permissions(p: ConnectorPrincipal, fileId: string): Promise<DrivePermission[] | null>;
}

/** ドライブの共有 1 つ（仕様書 第52.5節）。 */
export interface DrivePermission {
  type: 'user' | 'group' | 'domain' | 'anyone';
  /** 人・グループのメールアドレス（無ければ `null`）。 */
  email: string | null;
  /** 共有したドメイン（種類 `domain` のとき）。 */
  domain: string | null;
  role: string;
}

/** 会社の中の人（Google Workspace のディレクトリ）。 */
export interface DirectoryPerson {
  name: string;
  email: string;
  department: string | null;
  title: string | null;
}

export interface DirectoryConnector {
  /** 名前・メール・部署で社内の人を探す。社外の連絡先は探さない。 */
  search(p: ConnectorPrincipal, q: { query: string; limit?: number }): Promise<DirectoryPerson[]>;
}

/**
 * Google の連絡先の 1 人（People API の Person のうち、M2Office が入れる項目だけ。仕様書 第27.15節）。
 *
 * @remarks 項目のまとまり（`names` など）ごとに、入れたときの値と Google の今の値を比べる（人が Google で直した項目を上書きしないため）
 */
export interface PeoplePerson {
  names: { unstructuredName: string; phoneticFullName: string }[];
  /** 英語の氏名（第27.5.1節）。 */
  nicknames: { value: string }[];
  /** 会社。英語の表記があれば 2 つ目に `type: 'English'` で入れる。 */
  organizations: { name: string; department: string; title: string; type: string }[];
  phoneNumbers: { value: string; type: string }[];
  emailAddresses: { value: string; type: string }[];
  addresses: { streetAddress: string; postalCode: string; type: string }[];
  urls: { value: string; type: string }[];
}

/** {@link PeoplePerson} の項目のまとまりの名前。 */
export type PeopleField = keyof PeoplePerson;

/** 入れる項目のまとまりの並び（People API の `personFields`）。 */
export const PEOPLE_FIELDS: readonly PeopleField[] = ['names', 'nicknames', 'organizations', 'phoneNumbers', 'emailAddresses', 'addresses', 'urls'];

/**
 * 本人の Google の連絡先（仕様書 第27.15節）。権限は `contacts`（使う人だけに、使うときに求める）。
 *
 * @remarks M2Office が入れた連絡先と、M2Office のラベルだけを扱う。ほかの連絡先は読まない・直さない・消さない
 */
export interface ContactsConnector {
  /** その名前のラベル（連絡先のグループ）を探し、無ければ作る。ラベルの番号（`contactGroups/…`）を返す。 */
  ensureGroup(p: ConnectorPrincipal, name: string): Promise<string>;
  /** 連絡先を作り、ラベルに入れる。 */
  create(p: ConnectorPrincipal, person: PeoplePerson, group: string): Promise<{ resourceName: string }>;
  /** 入れた連絡先の今の値。Google の側で消されていれば `null`。 */
  get(p: ConnectorPrincipal, resourceName: string): Promise<{ person: PeoplePerson; etag: string } | null>;
  /** 項目のまとまりのうち、渡したものだけを新しくする。 */
  update(p: ConnectorPrincipal, resourceName: string, etag: string, patch: Partial<PeoplePerson>): Promise<void>;
  /** 連絡先を消す。もう無ければ `false`。 */
  remove(p: ConnectorPrincipal, resourceName: string): Promise<boolean>;
}

/** Meet の会議の文字起こし。 */
export interface MeetTranscript {
  conference: { id: string; title: string; startedAt: string; endedAt: string };
  entries: { speaker: string; text: string; at: string }[];
}

/** Google フォームの回答。答えは質問の文をキーにする。 */
export interface FormResponses {
  form: { id: string; title: string; questions: string[] };
  responses: { id: string; submittedAt: string; respondent: string | null; answers: Record<string, string> }[];
}

export interface FormsConnector {
  /**
   * 利用者が選んだ（または M2Office が作った）フォームの回答を、新しい順に返す。見つからなければ `null`。
   *
   * @param since この時刻以降に送られた回答だけ（任意）
   */
  responses(p: ConnectorPrincipal, q: { formId: string; since: string | null; limit: number }): Promise<FormResponses | null>;
}

export interface MeetConnector {
  /**
   * 題名に言葉を含む、いちばん新しい会議の文字起こし。本人が主催者か参加者だった会議だけ。`meetingId`（会議の記録の ID）を渡せばその会議。
   * 題名の後ろの「（10/16）」は会議の日付（日本時間）として扱う。
   * 見つからなければ `null`（Google は会議の終了から 30 日で文字起こしを消す）。
   */
  transcript(p: ConnectorPrincipal, q: { query: string; meetingId?: string }): Promise<MeetTranscript | null>;
  /**
   * `since` より後に終わった、本人が主催者か参加者だった会議（会議が終わったら議事録を作り始める。仕様書 第9.5.2.1節）。
   *
   * @param opts.skip 呼び出し側が扱い終えた会議の記録の ID。返さず、予定・会議の場所・文字起こしも読まない（呼ぶ回数を減らす。第14.3.5.5節）
   * @remarks 持たない接続口では未定義にし、呼び出し側は見回らない
   */
  ended?(p: ConnectorPrincipal, since: string, opts?: { skip?: ReadonlySet<string> }): Promise<EndedMeeting[]>;
}

/** 終わった会議（第9.5.2.1節）。 */
export interface EndedMeeting {
  id: string;
  title: string;
  startedAt: string;
  endedAt: string;
  /** 本人が主催した会議か（参加者ごとに何本も作らないため、主催者の分だけ作る）。 */
  organizerSelf: boolean;
  /** 文字起こしができているか。 */
  hasTranscript: boolean;
}

/** Google ドキュメント。 */
export interface DocsConnector {
  /**
   * 文書を作る。本文は Markdown。`html` を渡すと、本文の代わりにその HTML を取り込ませる（報告の体裁。第52.3.1節）。
   * 見本の接続口は `html` を使わず本文を残す。
   */
  create(p: ConnectorPrincipal, d: { title: string; body: string; folderId: string | null; html?: string }): Promise<DriveFile>;
  /** 末尾に追記する。M2Office が作った文書だけ（見つからなければ `null`）。 */
  append(p: ConnectorPrincipal, d: { documentId: string; text: string }): Promise<{ documentId: string } | null>;
  /**
   * 本文を入れ替える（作り直し。URL と共有はそのまま。前の形は版の履歴に残る。第9.5.5.2節「文書の作成の扱い」）。M2Office が作った文書だけ。
   *
   * @returns 入れ替えたもの。見つからなければ `null`
   */
  replace(p: ConnectorPrincipal, d: { documentId: string; title: string; body: string; html?: string }): Promise<DriveFile | null>;
  /**
   * Word か PDF の形で受け取る（Drive の書き出し。M2Office が作った文書だけ）。
   *
   * @returns 中身。見つからなければ `null`、Google の書き出しの上限（10 MB）を超えれば `'too-large'`
   */
  export(p: ConnectorPrincipal, documentId: string, format: 'docx' | 'pdf'): Promise<Uint8Array | 'too-large' | null>;
  /**
   * テンプレートにするドキュメントを確かめる（本人が選んだもの）。名前と見本の縮小の絵（1 ページ目）を返す（第9.5.5.2節「文書のテンプレート」）。
   *
   * @returns 開けない・ドキュメントでない・見本の接続口で見つからないときは `null`
   */
  inspectTemplate(p: ConnectorPrincipal, documentId: string): Promise<{ name: string; thumbnail: { bytes: Uint8Array; mimeType: string } | null } | null>;
  /**
   * テンプレートを本人のドライブに複製し、本文の見本の文を消して、名前の付いたスタイルで本文を書き入れる（ADR-0110）。
   * ヘッダー・フッター・余白・スタイルはテンプレートのまま。開けなければ `SlideThemeUnavailableError`
   */
  createFromTemplate(p: ConnectorPrincipal, d: { templateId: string; templateName: string; title: string; body: string }): Promise<DriveFile>;
  /**
   * テンプレートで作った文書の本文を消して書き直す（作り直し。ヘッダー・フッターはそのまま）。M2Office が作った文書だけ。
   *
   * @returns 書き直したもの。見つからなければ `null`
   */
  rewrite(p: ConnectorPrincipal, d: { documentId: string; title: string; body: string }): Promise<DriveFile | null>;
}

/** 報告の表の体裁（仕様書 第52.3.1節）。色は `#rrggbb`。 */
export interface SheetReportLayout {
  /** 見出しの行の塗り。 */
  header: string;
  /** 見出しの行の文字。 */
  headerText: string;
  /** 本文の 1 行おきの塗り。 */
  band: string;
  /** 2 枚目のシート「この表について」に 1 行ずつ置く文（作った日・AI の断り・注・リンク）。 */
  about: string[];
}

/** Google スプレッドシート。 */
export interface SheetsConnector {
  /**
   * 表を作る。`report` を渡すと報告の体裁（第52.3.1節）にし、2 枚目のシート「この表について」を足す。
   * 渡さなければ標準の見た目（第9.5.5.2節）にする。
   */
  create(
    p: ConnectorPrincipal, s: { title: string; columns: string[]; rows: string[][]; folderId: string | null; report?: SheetReportLayout },
  ): Promise<DriveFile>;
  /** 値を読む。1 行目は見出し。見つからなければ `null`。 */
  read(p: ConnectorPrincipal, s: { spreadsheetId: string; maxRows: number }): Promise<{ file: DriveFile; values: string[][] } | null>;
  /** 末尾に行を足す。見つからなければ `null`。 */
  append(p: ConnectorPrincipal, s: { spreadsheetId: string; rows: string[][] }): Promise<{ appended: number } | null>;
  /**
   * Excel か PDF の形で受け取る（Drive の書き出し。M2Office が作った表だけ。第9.5.5.2節「表の作成の扱いとテンプレート」）。
   *
   * @param opts `report` なら、PDF を報告の印刷の体裁（横向きの A4・幅に合わせる・枠線なし・見出しの行をくり返す。第52.3.1節）にする
   * @returns 中身。見つからなければ `null`、Google の書き出しの上限（10 MB）を超えれば `'too-large'`
   */
  export(p: ConnectorPrincipal, spreadsheetId: string, format: 'xlsx' | 'pdf', opts?: { report?: boolean }): Promise<Uint8Array | 'too-large' | null>;
  /**
   * テンプレートにするスプレッドシートを確かめる（本人が選んだもの）。名前と見本の縮小の絵を返す。
   *
   * @returns 開けない・スプレッドシートでない・見本の接続口で見つからないときは `null`
   */
  inspectTemplate(p: ConnectorPrincipal, spreadsheetId: string): Promise<{ name: string; thumbnail: { bytes: Uint8Array; mimeType: string } | null } | null>;
  /**
   * テンプレートを本人のドライブに複製し、表を新しいシートに書いて、テンプレートの見本のシートを消す。
   * 見た目（テーマの字体と配色、見出しの行と本文の行の書式）はテンプレートから写す（ADR-0111）。開けなければ `SlideThemeUnavailableError`
   */
  createFromTemplate(p: ConnectorPrincipal, s: { templateId: string; templateName: string; title: string; columns: string[]; rows: string[][] }): Promise<DriveFile>;
  /**
   * 作った表を書き直す（作り直し。見た目は今の表から読んで付け直す）。M2Office が作った表だけ。
   *
   * @returns 書き直したもの。見つからなければ `null`
   */
  rewrite(p: ConnectorPrincipal, s: { spreadsheetId: string; title: string; columns: string[]; rows: string[][]; report?: SheetReportLayout }): Promise<DriveFile | null>;
}

export interface ChatConnector {
  /** スペースへ投稿する。 */
  post(p: ConnectorPrincipal, msg: { space: string; text: string }): Promise<{ messageId: string }>;
  /**
   * 投稿先を探す。**読むだけで、投稿はしない**（承認の前の確かめに使う。仕様書 第9.3.3節、ADR-0024）。
   *
   * @param input スペースの名前か、リンク・ID
   * @returns 見つかったスペース（`spaces/…` と、表示名。無ければ `null`）と、社外の人が入れるか
   *   （`external`。分からなければ `null`。仕様書 第9.4.0節）か、投稿できない理由（利用者に見せる文）
   * @throws {ConnectorUnavailableError} 接続・許可・会社の準備の問題、Google に届かないとき
   */
  findSpace(p: ConnectorPrincipal, input: string): Promise<{ space: string; displayName: string | null; external: boolean | null } | { reason: string }>;
  /**
   * 本人が入っている、名前のあるスペース（グループの名前で共有するときの候補。仕様書 第16.7.12.1節）。**読むだけ。**
   * `external` は {@link findSpace} と同じ（分からなければ `null`）。
   *
   * @throws {ConnectorUnavailableError} 接続・許可・会社の準備の問題、Google に届かないとき
   */
  listSpaces(p: ConnectorPrincipal): Promise<{ space: string; displayName: string; external: boolean | null }[]>;
  /**
   * スペースのメンバーを数え、指定した人が入っているかを確かめる（承認の画面に出す。仕様書 第16.7.12.1節）。**読むだけ。**
   *
   * @param emails 確かめる人の Google アカウント（50 人まで）
   * @returns 数と、入っている人・入っていない人・確かめられなかった人。本人が見られないスペースなら `null`
   * @remarks 権限 `chat.memberships.readonly`。会社の外の人は、本人と Workspace の番号（domainId）が違う人として数える
   */
  members(p: ConnectorPrincipal, space: string, emails: string[]): Promise<ChatSpaceMembers | null>;
  /**
   * 本人と会社の Chat アプリの個別メッセージの場所を、本人の許可で用意する（通知の控えの届け先。仕様書 第6.5.5.2.1節）。すでにあればそれを返す。
   *
   * @returns 場所（`spaces/…`）
   * @remarks 権限 `chat.spaces.create`（Chat の控えを使う人だけに、使うときに求める）。持たない接続口では未定義
   * @throws {ConnectorUnavailableError} 許可が足りない（`insufficient-scope`）・会社の準備の問題・Google に届かないとき
   */
  setupAppDm?(p: ConnectorPrincipal): Promise<string>;
}

/** スペースのメンバーの数と、確かめた人（仕様書 第16.7.12.1節）。 */
export interface ChatSpaceMembers {
  /** 人のメンバーの数（招待中・アプリを除く） */
  humans: number;
  /** メンバーに入っている Google のグループの数（中の人は数えられない）。入っているかを確かめられなければ `null` */
  googleGroups: number | null;
  /** 会社の外の人の数（本人と Workspace の番号が違う人）。本人の番号が分からなければ `null` */
  external: number | null;
  /** 確かめた人のうち、入っている人・入っていない人・確かめられなかった人 */
  present: string[];
  absent: string[];
  unknown: string[];
}

/** Google スライドへの接続口（仕様書 第9.4.2節）。 */
export interface SlidesConnector {
  /**
   * 会社が登録したテンプレートの、使える見本のスライドと差し込み口を読む（第9.4.2節「スライドのテンプレート」）。
   *
   * @returns 読み取ったもの。開けない・許可が足りないときは理由（`unavailable`）。見本の接続口では `null`（読めない）
   */
  readTemplate(p: ConnectorPrincipal, template: { presentationId: string; name: string }): Promise<TemplateManifest | { unavailable: string } | null>;

  /**
   * スライドの構成から、本人のドライブにプレゼンテーションを作る。**共有はしない。**
   *
   * @returns 作ったものの ID と、開くリンク・PowerPoint 形式の取り出しリンク（見本の接続口では `null`）。
   *   `templateApplied` が `false` なら、会社のテンプレートを使わず標準の見た目で作った。`pages` は出典のページを含むページ数。
   *   `warnings` は組み立てで切り詰めたことなど
   */
  createPresentation(
    p: ConnectorPrincipal,
    input: {
      title: string; plan: SlidePlan;
      /** 会社が登録したテンプレート（第9.4.2節）。`null` なら標準のテンプレート。 */
      template: { presentationId: string; name: string } | null;
      /** マスターの変数の既定の値（`会社名` など）。構成の `deck` が優先する。 */
      deckDefaults?: Record<string, string>;
      /** 組み込みのデザイン（第9.4.2節「組み込みのデザイン」）。会社のテンプレートを使わないときの色・字体・飾り。無ければ既定。 */
      design?: SlideDesign | null;
      /** 標準の見た目で、表紙と各ページの下の隅に出す会社名。 */
      footer?: string;
      /** 用意した画像（場所の名前 → 画像。`cover`・`m2slide<n>`・`m2slide<n>_pie`。第9.4.2節「段 2」）。標準の見た目のときだけ使う。 */
      images?: Record<string, { bytes: Uint8Array; mimeType: string }>;
      /** 画像を Google から読める使い捨ての URL で渡す手段（クラウドの形）。無ければ本人のドライブで一時的に共有して渡す。 */
      publishImage?: (bytes: Uint8Array, mimeType: string) => Promise<{ url: string; alternates?: string[]; done(): Promise<void> }>;
      /**
       * 作り直す先（第9.4.2節「作ったスライドの扱い」）。標準の見た目のときだけ、このプレゼンテーションの中身を入れ替える（URL と共有はそのまま）。
       * 会社のテンプレートでは使わない（見本を複製し直すため、呼ぶ側が新しいファイルに作る）。
       */
      rebuild?: string;
      /** 前の画像を使い回す（新しい場所の名前 → 前の場所の名前）。`rebuild` のときだけ効く。 */
      reuseImages?: Record<string, string>;
      /**
       * Google スライドのテーマ（第9.4.2節「Google スライドのテーマを使う」）。あれば、テーマのファイルを複製し（作り直しなら前のファイルのまま）、
       * テーマのレイアウトと配色と字体で組み立てる。開けなければ `SlideThemeUnavailableError`
       */
      theme?: { presentationId: string; name: string } | null;
    },
  ): Promise<{
    presentationId: string; url: string | null; pptxUrl: string | null;
    templateApplied?: boolean; pages?: number; warnings?: string[];
    /** 標準の見た目で作ったときの、使ったデザインの名前。 */
    design?: string;
  }>;

  /**
   * ファイルの状態（作り直す前に、人が手を入れたかを見る。第9.4.2節「作ったスライドの扱い」）。
   *
   * @returns 最後に変わった時刻とごみ箱にあるか。見つからない・見本の接続口では `null`
   */
  fileState(p: ConnectorPrincipal, presentationId: string): Promise<{ modifiedTime: string; trashed: boolean } | null>;

  /**
   * 会社の中での共有を切り替える。`domain` があれば、そのドメインの人が見られるようにし（閲覧だけ）、`null` なら外す。
   *
   * @remarks 社外に出す共有（誰でも・ほかのドメイン）はしない。ドメインが会社のものかは呼ぶ側が確かめる（境界 2）
   * @returns 見つからなければ `false`
   */
  share(p: ConnectorPrincipal, presentationId: string, domain: string | null): Promise<boolean>;

  /**
   * プレゼンテーションのページの並びを読む（サイネージに流す。第31.19.3節）。「スキップ」にしたスライドは入れず、数だけを返す。
   *
   * @returns 題名と、流すページ（動画を貼ったページは `video`）。開けなければ `null`
   * @remarks アニメーションの有無は、Google の口では分からない
   */
  readPages(p: ConnectorPrincipal, presentationId: string): Promise<{ name: string; pages: { id: string; video: boolean }[]; skipped: number } | null>;

  /**
   * ページ 1 枚の画像（PNG、幅 2,000 画素）。Google が出す絵の URL は画面に渡さず、ここで受け取る。
   *
   * @returns 中身。受け取れなければ `null`
   */
  pageImage(p: ConnectorPrincipal, presentationId: string, pageId: string): Promise<Uint8Array | null>;

  /**
   * テーマにするプレゼンテーションを確かめる（本人が選んだもの）。名前・レイアウトの数・見本の縮小の絵（1 枚目）を返す。
   *
   * @returns 開けない・見本の接続口では `null`
   */
  inspectTheme(p: ConnectorPrincipal, presentationId: string): Promise<{ name: string; layouts: number; thumbnail: { bytes: Uint8Array; mimeType: string } | null } | null>;

  /**
   * PowerPoint の形で受け取る（Drive の書き出し。M2Office が作ったファイルだけ）。
   *
   * @returns 中身。見つからなければ `null`、Google の書き出しの上限（10 MB）を超えれば `'too-large'`
   */
  exportPptx(p: ConnectorPrincipal, presentationId: string): Promise<Uint8Array | 'too-large' | null>;

  /**
   * ドライブのごみ箱に移す（消しはしない。30 日は戻せる）。
   *
   * @returns 見つからなければ `false`
   */
  trash(p: ConnectorPrincipal, presentationId: string): Promise<boolean>;
}

/**
 * 業務システムへの接続口の全体。
 *
 * @remarks
 * テナント境界: すべての操作は {@link ConnectorPrincipal} を受け取り、
 * そのテナントと利用者の範囲でのみ動く（不変則 I-2）。
 */
export interface WorkspaceConnector {
  /**
   * その会社の値の出どころ（ADR-0022）。開発では会社ごとに見本と本物を分けられるため、
   * 接続口全体ではなく会社ごとに引く。
   */
  sourceFor(tenantId: string): DataSource;
  /**
   * 本人の、AI のための Google の許可（仕様書 第14.3.6節）。許可していなければ `null`。
   * AI の読み書きが MCP で動く会社でなければ `undefined`（今の接続を見る）。{@link agentGoogleGrant} から使う。
   */
  agentGrant?(p: ConnectorPrincipal): Promise<{ scopes: string[] } | null | undefined>;
  mail: MailConnector;
  calendar: CalendarConnector;
  tasks: TaskConnector;
  chat: ChatConnector;
  slides: SlidesConnector;
  drive: DriveConnector;
  docs: DocsConnector;
  sheets: SheetsConnector;
  directory: DirectoryConnector;
  meet: MeetConnector;
  forms: FormsConnector;
  /** 本人の Google の連絡先（第27.15節）。 */
  contacts: ContactsConnector;
}

/**
 * AI が動かす読み書きに使う、本人の Google の許可。無ければ `null`。
 *
 * @remarks MCP に切り替えた会社では、今の接続（REST）があっても、AI のための許可が無ければ AI は動けない。
 * 業務を始める前に「つないでいるか」を見るところは、これを使う。人が画面で動かすものは、今の接続を見る（第14.3.6.2節）
 */
export async function agentGoogleGrant(
  connector: Pick<WorkspaceConnector, 'agentGrant'>,
  repo: { getGoogleConnection(tenantId: string, userId: string): Promise<{ scopes: string[] } | null> },
  p: ConnectorPrincipal,
): Promise<{ scopes: string[] } | null> {
  const grant = await connector.agentGrant?.(p);
  return grant === undefined ? repo.getGoogleConnection(p.tenantId, p.userId) : grant;
}
