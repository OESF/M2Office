/**
 * @file 社内ナレッジ Q&A のこれまでの質問と答えを整理する（仕様書 第9.5.4節・第19.3節、ADR-0219）。
 *
 * 会社の決まりは変わる。古い答えが残っていると、いまの決まりと取り違える。30 日を過ぎたものと、同じ人が同じ質問に新しい答えを得た前のものは、
 * 質問と答えを消し、実行の記録（いつ・誰が・何の業務を）だけを残す。
 */

import { randomUUID } from 'node:crypto';
import { questionKey } from '@m2office/shared';
import type { AskedRun, Repository } from '../repository/types.js';
import type { FileStore } from '../files/store.js';

/** 社内ナレッジ Q&A の業務の ID。 */
export const QA_AGENT_ID = 'knowledge-qa';
/** 質問と答えを残す長さ（ミリ秒。30 日）。 */
export const QA_KEEP_MS = 30 * 86_400_000;
/** 1 回の見回りで、1 つの会社から消す件数。残りは次の見回りで消す。 */
const PURGE_MAX = 1_000;
/** 終わった実行の状態。動いている実行の中身は消さない。 */
const ENDED = ['completed', 'failed', 'cancelled', 'expired'];

/**
 * 消す実行を選ぶ。
 *
 * @param runs 中身の残っている実行（順は問わない）
 * @returns 30 日を過ぎたものと、**同じ人の同じ質問に、後から答えが出た**もの。聞き直しに失敗したときは、前の答えを残す
 */
export function qaRunsToPurge(runs: readonly AskedRun[], now: Date): AskedRun[] {
  const before = now.getTime() - QA_KEEP_MS;
  const answered = new Set<string>();
  const out: AskedRun[] = [];
  const newest = [...runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || (a.runId < b.runId ? 1 : -1));
  for (const r of newest) {
    // 質問の文が無いものどうしは、同じ質問とみなさない
    const text = questionKey(r.question);
    const key = text ? JSON.stringify([r.requestedBy, text]) : null;
    if (ENDED.includes(r.status) && (Date.parse(r.startedAt) < before || (key !== null && answered.has(key)))) out.push(r);
    if (key !== null && r.status === 'completed') answered.add(key);
  }
  return out;
}

/** 整理に使う口。 */
export type QaHistoryRepo = Pick<Repository, 'listAskedRuns' | 'purgeRunContents' | 'appendAudit'>;

/**
 * 1 つの会社の、これまでの質問と答えを整理する。
 *
 * @param opts.userId 指定すれば、その人のものだけを見る（新しい答えが出た直後に呼ぶ）
 * @returns 消した件数
 * @remarks テナント境界: 渡された会社の実行だけを読み、消す（不変則 I-2）。監査ログ `knowledge.qa.purge` には件数だけを残し、質問の文は残さない
 */
export async function tidyQaHistory(repo: QaHistoryRepo, files: Pick<FileStore, 'remove'>, tenantId: string, opts: { userId?: string; now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const rows = qaRunsToPurge(await repo.listAskedRuns(tenantId, QA_AGENT_ID, opts.userId), now).slice(-PURGE_MAX);
  for (const r of rows) {
    const made = await repo.purgeRunContents(tenantId, r.runId, r.jobId, now.toISOString());
    for (const id of made) await files.remove(tenantId, id).catch(() => undefined);
  }
  if (rows.length > 0) {
    await repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'system', actorId: 'qa-history', action: 'knowledge.qa.purge', targetType: 'agent', targetId: QA_AGENT_ID,
      detail: { runs: rows.length }, occurredAt: now.toISOString(),
    });
  }
  return rows.length;
}
