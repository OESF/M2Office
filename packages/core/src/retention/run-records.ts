/**
 * @file 1 年を過ぎた実行の記録を片付ける（仕様書 第19.3節、ADR-0222）。
 *
 * 管理者が実行の一覧を見るのは、動いているか・なぜ失敗したかを確かめるときで、1 年より前の記録は使わない。
 * 段の途中の記録（AI への指示・呼んだ道具とその答え・会話）を消し、本人の結果（最後の答え・成果物・ブリーフ）と、承認・点検の記録は残す。
 */

import { randomUUID } from 'node:crypto';
import type { RunStep } from '@m2office/shared';
import type { Repository } from '../repository/types.js';

/** 実行の記録を残す日数。管理者の「実行の一覧」に出すのも、この日数まで。 */
export const RUN_RECORD_KEEP_DAYS = 365;
/** 本人が実行履歴から削除した実行の、依頼の入力を残す日数。同じ会議の議事録や同じ日の知らせを、削除の直後にもう 1 度作らないため。 */
export const REMOVED_INPUT_KEEP_DAYS = 7;
/** 1 回の見回りで、1 つの会社から片付ける件数。残りは次の見回りで片付ける。 */
const TIDY_MAX = 1_000;

const DAY_MS = 86_400_000;

/** 実行の記録を残す期間の始まり。これより前に始まった実行は、管理者の一覧に出さない。 */
export const runRecordsSince = (now: Date = new Date()): string => new Date(now.getTime() - RUN_RECORD_KEEP_DAYS * DAY_MS).toISOString();

/** 画面が答えとして出す文（道具の呼び出しの囲みは答えに数えない）。 */
const answerText = (output: Record<string, unknown>): string => (typeof output['text'] === 'string' ? output['text'].replace(/```tool[\s\S]*?```/g, '').trim() : '');

/**
 * 1 つの実行の段から、残すものと消すものを決める。
 *
 * @param gates 承認が付いている段の ID（承認の履歴がたどるので、段は消さない）
 * @returns 残す段（途中の記録を落としたもの）と、消す段の ID
 * @remarks 残すのは、最後の答えの文・承認の段・点検と直しの記録・「中身は削除済み」の印だけ
 */
export function compactSteps(steps: readonly RunStep[], gates: ReadonlySet<string>): { kept: RunStep[]; removed: string[] } {
  const outputOf = (s: RunStep) => (s.output && typeof s.output === 'object' && !Array.isArray(s.output) ? s.output as Record<string, unknown> : {});
  const answer = [...steps].reverse().find((s) => answerText(outputOf(s)))?.id;
  const kept: RunStep[] = [];
  const removed: string[] = [];
  for (const s of steps) {
    const o = outputOf(s);
    // 点検と直しの記録は、答えを信じてよいかの材料なので、そのまま残す（第55.13.5節）
    if (s.kind === 'review' || s.kind === 'revise') { kept.push({ ...s, input: null }); continue; }
    const marks = ['redacted', 'redactedAt', 'removed', ...(o['redacted'] === true ? ['reason'] : [])];
    const keys = [...marks, ...(s.id === answer ? ['text'] : []), ...(s.kind === 'approval' ? ['decision', 'decidedBy', 'comment', 'reason', 'automatic', 'executed'] : [])];
    const output = Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));
    if (s.kind === 'approval' || gates.has(s.id) || Object.keys(output).length > 0) kept.push({ ...s, input: null, output });
    else removed.push(s.id);
  }
  return { kept, removed };
}

/** 片付けに使う口。 */
export type RunRecordsRepo = Pick<Repository, 'listRunsToCompact' | 'listRunSteps' | 'listRunApprovals' | 'compactRun' | 'clearRemovedInputs' | 'appendAudit'>;

/**
 * 1 つの会社の、1 年を過ぎた実行の記録を片付ける（ワーカーが呼ぶ）。
 *
 * @returns 片付けた実行の数
 * @remarks テナント境界: 渡された会社の実行だけを読み、消す（不変則 I-2）。監査ログ `run.records.purge` には件数だけを残す
 */
export async function tidyRunRecords(repo: RunRecordsRepo, tenantId: string, now: Date = new Date()): Promise<number> {
  await repo.clearRemovedInputs(tenantId, new Date(now.getTime() - REMOVED_INPUT_KEEP_DAYS * DAY_MS).toISOString());
  const ids = await repo.listRunsToCompact(tenantId, runRecordsSince(now), TIDY_MAX);
  for (const id of ids) {
    const [steps, approvals] = [await repo.listRunSteps(tenantId, id), await repo.listRunApprovals(tenantId, id)];
    const { kept, removed } = compactSteps(steps, new Set(approvals.map((a) => a.runStepId)));
    await repo.compactRun(tenantId, id, kept, removed, now.toISOString());
  }
  if (ids.length > 0) {
    await repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'system', actorId: 'run-records', action: 'run.records.purge', targetType: 'tenant', targetId: tenantId,
      detail: { runs: ids.length }, occurredAt: now.toISOString(),
    });
  }
  return ids.length;
}
