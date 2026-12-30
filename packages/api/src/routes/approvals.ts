/**
 * @file 承認トレイの API。本人が判断できる承認待ちの一覧、承認・却下の受付、本人が判断したものの履歴。
 *
 * @see 仕様書 第9.2.3節 承認者の指定
 * @see 仕様書 第9.3節 実行ライフサイクル
 * @see 仕様書 第6.2.5節 判断したもの（承認の履歴）
 */

import { Hono } from 'hono';
import { REJECT_REASON_MAX, agentDisplayName, canDecide } from '@m2office/shared';
import { ApprovalForbiddenError, CRM_SURVEY, GoogleAnswerError, RunNotResumableError, describeContext, executedCalls, isInFlowApproval, withCompartments } from '@m2office/core';
import type { AppDeps } from '../context.js';
import { passCorrection } from '../corrections.js';
import type { AppEnv } from '../middleware/tenant.js';
import { PAGE, offsetOf } from '../paging.js';

/**
 * 承認トレイ。承認待ちの一覧と、承認・却下の受付。
 *
 * @remarks
 * 承認の API 化は慎重に扱う（仕様書 第13.3節）。
 * 外部アプリからの承認は既定で禁止とし、ここでは画面からの操作だけを受ける。
 * `external-send` と `financial` は恒久的に API 承認を禁止する。
 */

export function approvalsRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  /** 本人が判断できる承認待ちだけを返す（ロール、または依頼者本人。仕様書 第9.2.3節）。 */
  app.get('/', async (c) => {
    const ctx = c.get('ctx');
    const all = await deps.repo.listPendingApprovals(ctx.tenant.id);
    // 権限区画に属する業務の承認は、区画に入っている人だけ（第9.2.3節）
    const decider = await withCompartments(deps.repo, ctx.tenant.id, all, ctx.user);
    const pending = all.filter((a) => canDecide(a, decider));
    /*
      どの業務の承認かを添える（仕様書 第6.2.4節）。
      **開く前に、何を判断するのかが分かること。** 「承認の依頼」が並ぶだけでは選べない。
      定義が見つからない（業務を削除した）ときは、依頼のときに残した名前を出す。ID をそのまま出さない。**推測で名前を作らない。**
    */
    const view = await deps.tenantView(ctx.tenant.id);
    // Google の確かめ（第14.3.6.6節）は、問いの文と選べる答えを添える。本人のものだけを引く
    const asked = new Map((await deps.googleAgent.store.openQuestions(ctx.tenant.id, ctx.user.id)).map((q) => [q.approvalId, q]));
    // 却下の理由がだれに伝わるかを画面に出すため、ほかの人の依頼なら名前を添える（第6.2.4.1節）
    const names = new Map<string, string>();
    const nameOf = async (userId: string) => {
      if (!names.has(userId)) names.set(userId, (await deps.repo.findUserById(ctx.tenant.id, userId))?.displayName ?? '');
      return names.get(userId)!;
    };
    const items = [];
    for (const a of pending) {
      const step = await deps.repo.getRunStepById(ctx.tenant.id, a.runStepId);
      const run = step ? await deps.repo.getRun(ctx.tenant.id, step.runId) : null;
      const job = run ? await deps.repo.getJob(ctx.tenant.id, run.jobId) : null;
      const agentName = job
        ? agentDisplayName(view.allAgents.find((x) => x.id === job.agentId)?.name, job.agentId, job.agentName)
        : null;
      /*
        一連の流れの中の承認（仕様書 第47.5節）: 本人が操作して起こした業務（秘書に頼んだ・画面で承認へ進めた）の承認で、12 時間の内のもの。
        秘書のキャンバスの中で判断し、承認トレイには出さない（2026-11-15 に三浦さんが、流れの中でそのたびに承認トレイへ移るのは使いにくいと決めた）。
        ほかの人の依頼・システムが起こした業務（定時実行・自動の議事録・相手からの返事など）・時間がたったものは、承認トレイに出す
      */
      const inFlow = isInFlowApproval(a, job, ctx.user.id);
      const q = asked.get(a.id);
      items.push({
        ...a, agentName, runId: run?.id ?? null, inFlow,
        requestedBy: job && job.requestedBy !== ctx.user.id ? await nameOf(job.requestedBy) : null,
        // 1 本の会話の業務は、却下の理由を書くと、それに沿って直して続ける（第48.4節）
        resumable: !!(step?.input as { conversation?: boolean } | null)?.conversation,
        // 満足度を聞くメールは、送る相手を 1 人ずつ外せる（第60.19.5節）
        ...(run && job?.agentId === CRM_SURVEY.id ? { surveyBatchId: await deps.crm.surveys?.waitingOf({ tenantId: ctx.tenant.id, userId: ctx.user.id }, run.id) ?? null } : {}),
        ...(q ? { googleQuestion: { title: q.title, message: q.message, choices: q.choices, expiresAt: q.expiresAt } } : {}),
      });
    }
    return c.json({ items });
  });

  /**
   * 本人が判断したもの（仕様書 第6.2.5節）。何を承認したか（判断したときの承認の画面）と、どのように承認したか、
   * 承認のあとに実際に行ったことと結果を返す。新しい順に 50 件ずつのページ（`offset`。`total` はすべての数。第6.8節 原則 u14）。
   *
   * @remarks 自動で通過した承認・期限切れ・取り消しは含まない（人が判断していない）。本人の判断だけを返す
   */
  app.get('/decided', async (c) => {
    const ctx = c.get('ctx');
    const view = await deps.tenantView(ctx.tenant.id);
    const [decided, total] = await Promise.all([
      deps.repo.listDecidedApprovals(ctx.tenant.id, ctx.user.id, PAGE, offsetOf(c.req.query('offset'))),
      deps.repo.countDecidedApprovals(ctx.tenant.id, ctx.user.id),
    ]);
    // 権限区画に属する業務は、いま区画に入っている間だけ見せる（区画を出たら前に判断したものも見せない。第6.2.3節）
    const { compartments } = await withCompartments(deps.repo, ctx.tenant.id, decided, ctx.user);
    const rows = decided.filter((a) => a.approverUserId || !a.compartment || compartments.includes(a.compartment));
    const names = new Map<string, string>();
    const nameOf = async (userId: string) => {
      if (!names.has(userId)) names.set(userId, (await deps.repo.findUserById(ctx.tenant.id, userId))?.displayName ?? '');
      return names.get(userId)!;
    };
    const items = [];
    for (const a of rows) {
      const [step, artifacts] = await Promise.all([
        deps.repo.getRunStepById(ctx.tenant.id, a.runStepId),
        deps.repo.listArtifacts(ctx.tenant.id, a.runId),
      ]);
      items.push({
        id: a.id, runId: a.runId,
        // 定義が見つからなければ、依頼のときに残した名前を出す。推測で名前を作らない
        agentName: agentDisplayName(view.resolve(a.agentId, a.agentVersion)?.name ?? view.allAgents.find((x) => x.id === a.agentId)?.name, a.agentId, a.agentName),
        decision: a.decision, decidedAt: a.decidedAt, comment: a.comment, present: a.present,
        // 自分が依頼したものでなければ、依頼した人を出す
        requestedBy: a.requestedBy === ctx.user.id ? null : await nameOf(a.requestedBy),
        done: a.decision === 'approved' ? executedCalls(step, describeContext(view.registry, artifacts)) : [],
      });
    }
    return c.json({ items, total });
  });

  app.post('/:id', async (c) => {
    const ctx = c.get('ctx');
    const id = c.req.param('id');
    const body = await c.req.json<{ decision: 'approved' | 'rejected'; comment?: string | null }>();

    if (body.decision !== 'approved' && body.decision !== 'rejected') {
      return c.json({ error: 'decision は approved か rejected を指定してください' }, 400);
    }
    // 空白だけの理由は、書かなかったものとして扱う（1 本の会話の業務は、理由の有無で続けるか終えるかが変わる）
    const comment = typeof body.comment === 'string' ? body.comment.trim() || null : null;
    if (comment && comment.length > REJECT_REASON_MAX) {
      return c.json({ error: `理由は ${REJECT_REASON_MAX} 文字までにしてください` }, 400);
    }

    try {
      const result = await deps.engine.decideApproval(
        ctx.tenant.id, id, body.decision, { id: ctx.user.id, roles: ctx.user.roles },
        comment,
      );
      // 本人が自分の業務を理由を添えて差し戻したら、直しとして学ぶ（第11.13.7節 ③）。ほかの人の業務の差し戻しは、その人の好みにしない
      if (body.decision === 'rejected' && comment) {
        const run = await deps.repo.getRun(ctx.tenant.id, result.runId).catch(() => null);
        const job = run ? await deps.repo.getJob(ctx.tenant.id, run.jobId).catch(() => null) : null;
        if (job && job.requestedBy === ctx.user.id) {
          passCorrection(deps, {
            tenantId: ctx.tenant.id, userId: ctx.user.id, kind: 'reject', agentId: job.agentId, agentName: job.agentName ?? job.agentId,
            correction: comment, context: '',
          });
        }
      }
      return c.json({ runId: result.runId, decision: body.decision });
    } catch (err) {
      if (err instanceof ApprovalForbiddenError) {
        return c.json({ error: err.message }, 403);
      }
      if (err instanceof RunNotResumableError || err instanceof GoogleAnswerError) {
        return c.json({ error: err.message }, 409);
      }
      throw err;
    }
  });

  return app;
}
