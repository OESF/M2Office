/**
 * @file ジョブを作り、実行を待ち行列へ入れる。画面・秘書・定時実行・API の共通の入口。
 *
 * @see 仕様書 第8.4節 同期・非同期の境界
 */

import { randomUUID } from 'node:crypto';
import type { AgentDefinition, Job, Run } from '@m2office/shared';
import type { Repository } from '../repository/types.js';

/** AI の利用の上限の確かめ（第6.6.2節）。止めるなら {@link AiLimitError} を投げる。起動のときに API とワーカーが決める。 */
let aiGuard: ((tenantId: string, userId: string) => Promise<void>) | null = null;

/**
 * 新しい業務の依頼の前に、AI の利用の上限を確かめるようにする（仕様書 第6.6.2節・第21.2.3節、ADR-0079）。
 *
 * @remarks 定時実行の依頼は確かめない（見回り全体を止めないため）。始める前の確かめ（実行のエンジン）で失敗にする
 */
export function setEnqueueAiGuard(fn: ((tenantId: string, userId: string) => Promise<void>) | null): void {
  aiGuard = fn;
}

/**
 * ジョブを作り、実行を待ち行列へ入れる。
 *
 * @param repo 永続化層
 * @param p 対象のテナント・依頼者・定義・入力・起動経路
 * @returns 作成したジョブと実行の ID
 *
 * @remarks
 * 画面・秘書・定時実行・API のどこから起動しても、この 1 か所を通す。
 * 実行はワーカーが担い、呼び出し側を待たせない（仕様書 第8.4節）。
 * 監査ログに起動経路を残す（不変則 I-4）。
 */
export async function enqueueJob(
  repo: Repository,
  p: {
    tenantId: string;
    requestedBy: string;
    def: AgentDefinition;
    input: Record<string, unknown>;
    origin: Job['origin'];
    /** 監査ログに残す起動者。定時実行では `scheduler`。 */
    actor: { type: 'user' | 'system'; id: string };
    /** 秘書の段取りの段として起こすなら、その段の ID（仕様書 第10.14節）。 */
    planStepId?: string;
    /**
     * 本人が操作して起こした流れの業務か（仕様書 第47.5節）。省略すると起動者（`actor.type`）で決める。
     * 段取りの段の業務は、起動者はシステムだが本人の頼みの流れなので `user` を渡す
     */
    startedBy?: 'user' | 'system';
  },
): Promise<{ jobId: string; runId: string }> {
  // AI の利用の上限に当たっていれば、新しい依頼を受け付けない（定時実行は始める前に失敗にする）
  if (aiGuard && p.origin !== 'schedule' && p.origin !== 'rule') await aiGuard(p.tenantId, p.requestedBy);
  const now = new Date().toISOString();
  const job: Job = {
    id: randomUUID(), tenantId: p.tenantId, agentId: p.def.id, agentVersion: p.def.version,
    requestedBy: p.requestedBy, origin: p.origin, input: p.input, createdAt: now, agentName: p.def.name,
    ...(p.planStepId ? { planStepId: p.planStepId } : {}),
    // 本人が操作して起こしたか（一連の流れの中の承認を見分ける。仕様書 第47.5節）
    startedBy: p.startedBy ?? p.actor.type,
  };
  const run: Run = {
    id: randomUUID(), jobId: job.id, tenantId: p.tenantId, status: 'queued', cursor: 0,
    startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null,
  };
  await repo.createJob(job);
  await repo.createRun(run);
  await repo.appendAudit({
    id: randomUUID(), tenantId: p.tenantId, actorType: p.actor.type, actorId: p.actor.id,
    action: 'job.create', targetType: 'job', targetId: job.id,
    detail: { agentId: p.def.id, runId: run.id, origin: job.origin, requestedBy: p.requestedBy, ...(p.planStepId ? { planStepId: p.planStepId } : {}) },
    occurredAt: now,
  });
  return { jobId: job.id, runId: run.id };
}
