/**
 * @file 業務の実行を依頼する API と、本人の実行履歴を返す API。
 *
 * 依頼は待ち行列へ入れるだけで、実行はワーカーが担う。
 *
 * @see 仕様書 第8.4節 同期・非同期の境界
 */

import { Hono } from 'hono';
import type { Job } from '@m2office/shared';
import { AI_NOT_CONFIGURED_MESSAGE, aiAvailable, countRequest, enqueueJob } from '@m2office/core';
import { passCorrection } from '../corrections.js';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { offsetOf } from '../paging.js';

/** 利用者が指定できる起動経路。`schedule` はワーカーだけが使う。 */
const USER_ORIGINS: Job['origin'][] = ['menu', 'secretary', 'api'];

/**
 * ジョブの作成と参照。
 *
 * @remarks
 * 作成は待ち行列へ入れるだけで、実行はワーカーが担う。
 * 呼び出し側を待たせない（仕様書 第8.4節）。
 * 一覧は**本人が依頼したものだけ**を返す。全体の状態は管理者ページで見る。
 */
export function jobsRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  app.post('/', async (c) => {
    const ctx = c.get('ctx');
    const body = await c.req.json<{
      agentId: string;
      agentVersion?: number;
      input?: Record<string, unknown>;
      origin?: Job['origin'];
    }>();

    const view = await deps.tenantView(ctx.tenant.id);
    const def = view.resolve(body.agentId, body.agentVersion ?? 1);
    // 導入していない・無効にした拡張機能の業務と、利用範囲の外の業務は、存在を示さない（第12.10.4節・第16.7.4節）
    if (!def || !(await deps.canUse(ctx.tenant.id, ctx.user.id, def.id))) {
      return c.json({ error: `エージェントが見つかりません: ${body.agentId}` }, 404);
    }
    const { agents } = await deps.repo.getTenantSettings(ctx.tenant.id);
    if (agents.disabled.includes(def.id)) {
      return c.json({ error: 'この業務は管理者によって無効にされています' }, 403);
    }
    // 推論が使えない会社では、業務を始めない（仕様書 第20.2.4節、ADR-0030）
    if (!aiAvailable(await deps.ai.llmFor(ctx.tenant.id))) {
      return c.json({ error: AI_NOT_CONFIGURED_MESSAGE }, 409);
    }
    const origin = body.origin && USER_ORIGINS.includes(body.origin) ? body.origin : 'menu';

    const { jobId, runId } = await enqueueJob(deps.repo, {
      tenantId: ctx.tenant.id, requestedBy: ctx.user.id, def, input: body.input ?? {},
      origin, actor: { type: 'user', id: ctx.user.id },
    });
    // 頼んだ数を数える（秘書からの依頼は秘書の側で数える。第11.13.7節「数える」）
    if (origin !== 'secretary') void countRequest(deps.repo, ctx.tenant.id, ctx.user.id).catch(() => undefined);
    // 前の結果を直して作り直す頼み（スライド・文書の「直してほしいこと」）は、直しとして学ぶ（第11.13.7節 ②）
    const input = body.input ?? {};
    if (typeof input['deckId'] === 'string' && typeof input['request'] === 'string' && input['request'].trim()) {
      passCorrection(deps, {
        tenantId: ctx.tenant.id, userId: ctx.user.id, kind: 'remake', agentId: def.id, agentName: def.name, correction: input['request'], context: '',
      });
    }
    // 秘書から始めた実行は、直前の会話に結び付ける。評価（承認されたか）を引くため（仕様書 第11.9.5節 第 4 項）
    if (origin === 'secretary') {
      const since = new Date(Date.now() - 10 * 60_000).toISOString();
      await deps.repo.linkConversationRun(ctx.tenant.id, ctx.user.id, runId, since);
    }
    return c.json({ jobId, runId, status: 'queued' }, 201);
  });

  /**
   * 本人の実行の一覧（新しい順）。`agentId` で業務を、`before`（時刻）で続きを、`limit`（1〜50）で件数を絞れる
   * （社内ナレッジ Q&A のこれまでの質問。仕様書 第9.5.4節）。`kept=1` なら、中身を消したものを除く。
   */
  app.get('/', async (c) => {
    const ctx = c.get('ctx');
    const agentId = c.req.query('agentId');
    const before = c.req.query('before');
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 50);
    if (agentId !== undefined && !/^[a-z0-9-]{1,80}$/.test(agentId)) return c.json({ error: '業務の ID が違います' }, 400);
    if (before !== undefined && Number.isNaN(Date.parse(before))) return c.json({ error: '時刻が違います' }, 400);
    // 実行履歴の画面は `offset` でページを送る（第6.8節 原則 u14）。`total` は依頼した人・業務で絞ったすべての数
    const offset = offsetOf(c.req.query('offset'));
    const [items, total] = await Promise.all([
      deps.repo.listRunsWithJobs(ctx.tenant.id, {
        limit, requestedBy: ctx.user.id, ...(agentId ? { agentId } : {}), ...(before ? { before } : {}), ...(offset ? { offset } : {}), ...(c.req.query('kept') === '1' ? { kept: true } : {}),
      }),
      deps.repo.countRuns(ctx.tenant.id, { requestedBy: ctx.user.id, ...(agentId ? { agentId } : {}) }),
    ]);
    return c.json({ items, total });
  });

  return app;
}
