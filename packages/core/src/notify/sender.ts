/**
 * @file 通知の控えを Chat へ送る送信口と、その見本の実装。
 *
 * 画面内のお知らせが正であり、ここで送るのはその控えである（仕様書 第6.5.5.2節、ADR-0011）。
 * 送るのは種類・題名・画面へのリンクだけで、本文は載せない。
 *
 * 本物の送信口は `google-chat.ts`（会社の Chat アプリ。第6.5.5.2.1節、ADR-0102）。メールは送らない（Q-86）。
 * 見本の送信口は、見本の接続口を使う会社（開発）と自動のテストで使う。
 */

import type { DataSource } from '../connectors/types.js';
import type { Logger } from '../log/logger.js';
import { silentLogger } from '../log/logger.js';

/** 届ける先の種類。`slack` は受付の知らせだけ（第56.31.1節）。 */
export type NotificationChannel = 'chat' | 'slack';

/** 控えとして送る中身。本文は持たない（仕様書 第6.5.5.2節）。 */
export interface NotificationEnvelope {
  tenantId: string;
  /** 届ける相手。会社のメールアドレスで指す（Chat も同じ人を指す）。 */
  email: string;
  userId: string;
  /** 種類の表示名（例: 承認依頼）。 */
  kindLabel: string;
  title: string;
  /** M2Office の画面へのリンク。 */
  link: string;
  /** たまった分を 1 通にまとめたとき、並べる題名（第10.16.5節「明けたとき」）。本文は持たない。 */
  items?: { kindLabel: string; title: string }[];
  /** まとめたうち、並べなかった数。 */
  more?: number;
}

/**
 * 通知の控えの送信口。
 *
 * @remarks
 * 実装は `mock`（見本）と `google`（会社の Chat アプリ。`google-chat.ts`）。
 * どちらも出どころ（`source`）を持ち、見本を本物と取り違えないようにする。
 */
export interface NotificationSender {
  source: DataSource;
  /** 会社ごとに出どころが違う送信口（見本と本物の振り分け）では、その会社の出どころ。 */
  sourceFor?(tenantId: string): DataSource;
  /** 会社の Chat アプリから、本人への個別メッセージとして送る。 */
  chat(envelope: NotificationEnvelope): Promise<void>;
}

/** 見本の送信口が記録する 1 通。 */
export interface SentNotification extends NotificationEnvelope {
  channel: NotificationChannel;
  sentAt: string;
}

/**
 * 見本の送信口。実際には送らず、送った内容を控える。
 *
 * @remarks 本番では使わない。`CONNECTOR_MODE=mock` の間の送信口である。
 */
export class MockNotificationSender implements NotificationSender {
  readonly source: DataSource = 'mock';
  /** 送ったことにした控え。動作確認とテストで見る。 */
  readonly outbox: SentNotification[] = [];

  constructor(private readonly log: Logger = silentLogger) {}

  async chat(envelope: NotificationEnvelope): Promise<void> {
    this.record('chat', envelope);
  }

  private record(channel: NotificationChannel, envelope: NotificationEnvelope): void {
    this.outbox.push({ ...envelope, channel, sentAt: new Date().toISOString() });
    this.log.info('通知の転送を送ったことにしました（見本の送信口）', {
      tenantId: envelope.tenantId, channel, to: envelope.email, title: envelope.title,
    });
  }
}
