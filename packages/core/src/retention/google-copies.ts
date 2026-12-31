/**
 * @file 本人が Google を切断したときに消す、M2Office の中の写し（仕様書 第14.3.5.9節、Q-447・Q-677）。
 *
 * 消すのは、メールや予定の中身が入った秘書の答えと、Google の側のもの（スレッド・予定・連絡先）をたどるための番号だけ。
 * **Google にあるメール・予定・連絡先には触らない。** 会社の仕事の記録（お客様の問い合わせ・お客様の記録の出来事・名刺の値・作業の状態）は残す。
 */

import type pg from 'pg';
import { createPool } from '../repository/pool.js';

/** 写しを消す口。 */
export interface GoogleCopies {
  /**
   * 1 人ぶんを消す。
   *
   * @returns 消した秘書の答えの数と、消した番号の数
   */
  purgeUser(tenantId: string, userId: string): Promise<{ answers: number; ids: number }>;
}

/**
 * 番号を消す文。`$1` は会社、`$2` は本人。
 *
 * @remarks
 * - 連絡先と作業の期日は、対応が無くなると、つなぎ直したときに同じものをもう一度入れてしまう。自動で入れる設定も外し、本人に選び直してもらう
 * - 受付の来客の予定の番号は消さない。来客の受付に使い、受付の記録と一緒に消える
 * - 受注に控えたメールの番号（Message-ID）も消さない。同じ注文を二重に取り込まないためのもので、受注の記録の一部
 */
const CLEAR_IDS = [
  `delete from google_contact_links where tenant_id = $1 and user_id = $2`,
  `update google_contact_prefs set auto = false, auto_since = null, group_name = null where tenant_id = $1 and user_id = $2 and (auto or group_name is not null)`,
  `delete from project_calendar_events where tenant_id = $1 and user_id = $2`,
  `delete from project_calendar_prefs where tenant_id = $1 and user_id = $2`,
  // スレッドが分からなければ返事を読めないので、見張りも終える
  `update project_partner_mails set thread_id = null, closed = true where tenant_id = $1 and sender_id = $2 and thread_id is not null`,
  `update schedule_requests set thread_id = null where tenant_id = $1 and requested_by = $2 and thread_id is not null`,
  `update reservations set calendar_event_id = null where tenant_id = $1 and user_id = $2 and calendar_event_id is not null`,
  `update inquiry_tasks set event_id = null where tenant_id = $1 and assignee = $2 and event_id is not null`,
  `delete from sales_mail_seen where tenant_id = $1 and user_id = $2`,
  // 本人の受信トレイから会社の問い合わせに残した分（第9.5.1.1.4節 ①）。要約は残し、メールをたどる番号だけを消す。残す頼みも終わる
  `update inquiry_events set mail_message_id = null, mail_thread_id = null where tenant_id = $1 and mail_user_id = $2 and mail_message_id is not null`,
  `delete from inquiry_mail_messages where tenant_id = $1 and mail_user_id = $2`,
  `delete from inquiry_inboxes where tenant_id = $1 and user_id = $2`,
];

/** PostgreSQL の置き場から消す。1 つの取引で行い、途中で失敗したらどれも消さない。 */
export class PostgresGoogleCopies implements GoogleCopies {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'google-copies' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async purgeUser(tenantId: string, userId: string): Promise<{ answers: number; ids: number }> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenantId, userId]);
      // 印を付け始める前の答えは、話に出たもの・取り次いだ業務・言葉から、入っていそうなものを消す
      const answers = await c.query(
        `delete from conversations where tenant_id = $1 and user_id = $2 and (google or (google is null and (
           run_id is not null
           or jsonb_path_exists(mentions, '$[*] ? (@.kind == "mail" || @.kind == "drive")')
           or search_text ~* 'メール|予定|カレンダー|スケジュール|todo|gmail|ドライブ')))`, [tenantId, userId]);
      let ids = 0;
      for (const sql of CLEAR_IDS) ids += (await c.query(sql, [tenantId, userId])).rowCount ?? 0;
      await c.query('commit');
      return { answers: answers.rowCount ?? 0, ids };
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }
}
