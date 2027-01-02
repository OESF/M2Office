/**
 * @file 利用を止めた人の後始末（仕様書 第11.14.1節、ADR-0237）。
 *
 * - 止めたときにすぐ消すもの: Google から得たデータ・AI のための Google の許可・資料の目録・WordPress の接続。管理者が止めても、
 *   退職日の翌日に自動で止まっても、同じ {@link suspendUser} を通る
 * - 止めてから 30 日で消すもの: 記憶・本人の像・案件ノート・会話・メモなど、本人のために覚えたもの。30 日の間に利用を戻せば消さない
 * - 会社の知識にしたもの・業務の結果・監査ログ・人事の台帳は残す
 */

import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { User } from '@m2office/shared';
import type { Logger } from '../log/logger.js';
import { createPool } from '../repository/pool.js';
import type { Repository } from '../repository/types.js';

/** 利用を止めてから、本人の記憶などを消すまでの日数（自分だけの名刺と同じ。第27.7節）。 */
export const PERSONAL_DATA_KEEP_DAYS = 30;

/** 止めたときに片付けるもの。API とワーカーが、それぞれの部品を渡す。 */
export interface SuspendDeps {
  repo: Repository;
  /** その人の Google を使う、動いている途中の業務を止める（第6.5.2.1節）。 */
  stopRuns(tenantId: string, userId: string, now: Date): Promise<string[]>;
  /** Google から得たデータを消す（第14.3.2節）。 */
  purgeGoogle(tenantId: string, userId: string, now: Date): Promise<unknown>;
  /** AI のための Google の許可を取り消す（第14.3.6.9節）。 */
  disconnectAgent(tenantId: string, userId: string): Promise<unknown>;
  /** 資料の目録を消す（第44.9節）。ドライブのファイルは残る。 */
  purgeLibrary(tenantId: string, userId: string): Promise<unknown>;
  /** 本人の WordPress の接続を消す（第45.16節、Q-338）。 */
  removeWordPress(tenantId: string, userId: string): Promise<unknown>;
}

/** 利用中の管理者が 1 人もいなくなるため、止められない（第16.1節）。 */
export class LastAdminError extends Error {
  constructor() {
    super('利用中の管理者が 1 人もいなくなるため、変更できません');
  }
}

/**
 * 利用を止めた人の、すぐ消すものを片付ける。
 *
 * @returns 止めた業務の数
 * @remarks 何度呼んでも同じ結果になる（途中で失敗したら、もう一度呼べばよい）
 */
export async function cleanUpSuspended(deps: SuspendDeps, tenantId: string, userId: string, now: Date): Promise<{ stoppedRuns: number }> {
  const stopped = await deps.stopRuns(tenantId, userId, now);
  await deps.purgeGoogle(tenantId, userId, now);
  await deps.disconnectAgent(tenantId, userId);
  await deps.purgeLibrary(tenantId, userId);
  await deps.removeWordPress(tenantId, userId);
  return { stoppedRuns: stopped.length };
}

/**
 * 利用を止め、すぐ消すものを片付ける。
 *
 * @returns いま止めたか（すでに止まっていれば `false`。片付けはどちらでも行う）
 * @throws {@link LastAdminError} 利用中の管理者がいなくなるとき。何も変えない
 */
export async function suspendUser(deps: SuspendDeps, user: User, now: Date): Promise<{ changed: boolean; stoppedRuns: number }> {
  const changed = await disable(deps, user);
  return { changed, ...(await cleanUpSuspended(deps, user.tenantId, user.id, now)) };
}

/** 利用を止める（片付けはしない）。 @returns いま止めたか */
async function disable(deps: SuspendDeps, user: User): Promise<boolean> {
  if (user.status === 'disabled') return false;
  const rest = (await deps.repo.listUsers(user.tenantId)).filter((u) => u.id !== user.id && u.status === 'active' && u.roles.includes('admin'));
  if (rest.length === 0) throw new LastAdminError();
  await deps.repo.updateUser({ ...user, status: 'disabled' });
  return true;
}

/** 本人の記憶などを消す置き場。 */
export interface PersonalDataStore {
  /** 止めてから `before` より前で、まだ消していない人。 */
  due(tenantId: string, before: Date): Promise<string[]>;
  /**
   * 1 人ぶんを消し、消した印を付ける。
   *
   * @returns 消した件数。その間に利用が戻っていたら `null`（何も消さない）
   */
  purge(tenantId: string, userId: string, before: Date): Promise<number | null>;
}

/**
 * 消す文。`$1` は会社、`$2` は本人。
 *
 * @remarks 会社の知識にした昇華の記録は残す（だれから来た知識かを数えるため）。選ばなかったものには本人の記憶の写しが入っているので消す
 */
const PURGE = [
  `delete from promotions where tenant_id = $1 and user_id = $2 and knowledge_id is null`,
  `delete from memories where tenant_id = $1 and user_id = $2`,
  `delete from memory_candidates where tenant_id = $1 and user_id = $2`,
  `delete from user_profiles where tenant_id = $1 and user_id = $2`,
  `delete from case_notes where tenant_id = $1 and user_id = $2`,
  `delete from case_note_runs where tenant_id = $1 and user_id = $2`,
  `delete from conversations where tenant_id = $1 and user_id = $2`,
  `delete from conversation_digests where tenant_id = $1 and user_id = $2`,
  `delete from secretary_memos where tenant_id = $1 and user_id = $2`,
  `delete from secretary_reroutes where tenant_id = $1 and user_id = $2`,
  `delete from learning_weeks where tenant_id = $1 and user_id = $2`,
  `delete from mail_lessons where tenant_id = $1 and user_id = $2`,
  `delete from mail_learning_weeks where tenant_id = $1 and user_id = $2`,
];

/** PostgreSQL の置き場。1 人ぶんを 1 つの取引で消し、途中で失敗したらどれも消さない。 */
export class PostgresPersonalDataStore implements PersonalDataStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'left-people' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async tx<T>(tenantId: string, userId: string, work: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenantId, userId]);
      const out = await work(c);
      await c.query('commit');
      return out;
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  async due(tenantId: string, before: Date): Promise<string[]> {
    return this.tx(tenantId, '', async (c) => (await c.query<{ id: string }>(
      `select id from users where tenant_id = $1 and status = 'disabled' and disabled_at < $2 and personal_purged_at is null`,
      [tenantId, before])).rows.map((r) => r.id));
  }

  async purge(tenantId: string, userId: string, before: Date): Promise<number | null> {
    return this.tx(tenantId, userId, async (c) => {
      // 消すまでの間に管理者が利用を戻していないかを、行を押さえて確かめる
      const still = await c.query(
        `select 1 from users where tenant_id = $1 and id = $2 and status = 'disabled' and disabled_at < $3 and personal_purged_at is null for update`,
        [tenantId, userId, before]);
      if (still.rowCount !== 1) return null;
      let n = 0;
      for (const sql of PURGE) n += (await c.query(sql, [tenantId, userId])).rowCount ?? 0;
      await c.query(`update users set personal_purged_at = now() where tenant_id = $1 and id = $2`, [tenantId, userId]);
      return n;
    });
  }
}

/** 退職日の翌日が来て、利用を止める手続き。 */
export interface DueStopLogin {
  taskId: string;
  employeeId: string;
  userId: string;
}

/** 人事の台帳のうち、利用を止めるのに要るところだけ（`HrService` が満たす）。 */
export interface StopLoginSource {
  /** 退職日の翌日が来た、済んでいない手続き。人事・給与を切っている会社では空。 */
  dueStopLogins(tenantId: string, now: Date): Promise<DueStopLogin[]>;
  /** 止めたので、手続きを済んだにする。 */
  markLoginStopped(tenantId: string, taskId: string): Promise<void>;
  /** 最後の管理者のため止められないことを、人事の担当者に知らせる（同じ手続きでは 1 度だけ）。 */
  noticeCannotStop(tenantId: string, due: DueStopLogin, name: string): Promise<void>;
}

export interface LeftPeopleDeps extends SuspendDeps {
  hr: StopLoginSource;
  store: PersonalDataStore;
  logger: Logger;
}

/**
 * 退職した人の利用を止め、30 日後に本人の記憶を消す見回り。ワーカーが 1 時間ごとに呼ぶ。
 *
 * @remarks
 * テナント境界: 会社ごとに、その会社の人だけを扱う（不変則 I-2）。1 社・1 人の失敗で、ほかを止めない。
 */
export class LeftPeople {
  constructor(private readonly deps: LeftPeopleDeps) {}

  /** 全社を見回る。 @returns 止めた人の数と、記憶を消した人の数 */
  async sweep(now: Date): Promise<{ stopped: number; purged: number }> {
    const out = { stopped: 0, purged: 0 };
    for (const tenantId of await this.deps.repo.listTenantIds()) {
      try {
        out.stopped += await this.stop(tenantId, now);
        out.purged += await this.purge(tenantId, now);
      } catch (err) {
        this.deps.logger.error('退職した人の後始末の見回りで例外が発生しました', { tenantId, err });
      }
    }
    return out;
  }

  /** 退職日の翌日が来た人の利用を止める。 */
  async stop(tenantId: string, now: Date): Promise<number> {
    let n = 0;
    for (const due of await this.deps.hr.dueStopLogins(tenantId, now)) {
      const user = await this.deps.repo.findUserById(tenantId, due.userId);
      if (!user) continue;
      try {
        const changed = await disable(this.deps, user);
        // 片付けに失敗しても、止めたことは先に残して知らせる（やり直す回では、もう止まっているので知らせない）
        const cleaned = await cleanUpSuspended(this.deps, tenantId, user.id, now).then((r) => ({ ...r, err: null }), (err: unknown) => ({ stoppedRuns: null, err }));
        if (changed) {
          n++;
          await this.audit(tenantId, 'user.auto-disable', user.id, cleaned.stoppedRuns === null ? {} : { stoppedRuns: cleaned.stoppedRuns }, now);
          await this.tellAdmins(tenantId, user, now);
        }
        if (cleaned.err !== null) throw cleaned.err;
        await this.deps.hr.markLoginStopped(tenantId, due.taskId);
      } catch (err) {
        if (err instanceof LastAdminError) await this.deps.hr.noticeCannotStop(tenantId, due, user.displayName);
        // 手続きは済んだにしないので、次の回でやり直す
        else this.deps.logger.error('退職した人の利用を止められませんでした', { tenantId, userId: due.userId, err });
      }
    }
    return n;
  }

  /** 止めてから 30 日を過ぎた人の、記憶や会話を消す。監査ログには件数だけを残す。 */
  async purge(tenantId: string, now: Date): Promise<number> {
    const before = new Date(now.getTime() - PERSONAL_DATA_KEEP_DAYS * 86_400_000);
    let n = 0;
    for (const userId of await this.deps.store.due(tenantId, before)) {
      const removed = await this.deps.store.purge(tenantId, userId, before);
      if (removed === null) continue;
      n++;
      await this.audit(tenantId, 'user.personal-purge', userId, { removed }, now);
    }
    return n;
  }

  /** 止めた後に、管理者へ知らせる（退職の前には知らせない。退職の予定は人事の区画の情報のため）。 */
  private async tellAdmins(tenantId: string, user: User, now: Date): Promise<void> {
    for (const u of await this.deps.repo.listUsers(tenantId)) {
      if (u.id === user.id || u.status !== 'active' || !u.roles.includes('admin')) continue;
      await this.deps.repo.createNotification({
        id: randomUUID(), tenantId, userId: u.id, kind: 'security', title: `${user.displayName}さんの利用を止めました`,
        body: `人事の台帳に退職日が入っているためです。本人の記憶と会話は ${PERSONAL_DATA_KEEP_DAYS} 日後に削除します。使い続ける人なら、管理者ページの「ユーザーと権限」で再開してください。`,
        runId: null, readAt: null, createdAt: now.toISOString(),
      });
    }
  }

  private async audit(tenantId: string, action: string, userId: string, detail: Record<string, number>, now: Date): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'system', actorId: 'left-people', action, targetType: 'user', targetId: userId, detail, occurredAt: now.toISOString(),
    });
  }
}
