/**
 * @file 秘書の受け手（指揮者）。業務と秘書のイベントを受け、依頼した本人の秘書としてその場で動く。
 *
 * 業務の実行の終了・承認待ちと秘書との会話の保存は、データベースがイベント（`agent_events`）として必ず書く。
 * ワーカーがこの受け手の {@link SecretaryConductor.tick} を繰り返し呼び、イベントを 1 件ずつ確保して処理する。
 * その場で学び（第11.5.2節）、段取りのイベントと段の業務の終了は分身（{@link PlanRunner}）に渡す（第10.14節）。
 *
 * @see 仕様書 第10.13節 秘書が指揮する
 * @see 仕様書 第10.14節 秘書が段取りをする
 * @see ADR-0039・ADR-0040
 */

import { ANSWER_GUARD } from '../llm/material.js';
import type { AgentDefinition } from '@m2office/shared';
import type { AgentEvent, Conversation, Repository } from '../repository/types.js';
import { OFFICIAL_AGENTS } from '../agents/index.js';
import { silentLogger, type Logger } from '../log/logger.js';
import type { MemoryLearning } from '../memory/learn.js';
import { learnableWork, readWorkAnswers } from '../memory/work.js';
import type { PlanRunner } from './plan.js';
import { QA_AGENT_ID } from '../retention/qa-history.js';

export interface ConductorDeps {
  repo: Repository;
  learning: Pick<MemoryLearning, 'learnNow'>;
  /**
   * その会社の業務の定義（公式と導入した拡張機能）。業務の名前と権限区画を引くのに使う。
   * 省略時は公式の業務だけ（拡張機能の業務は、区画が分からないため学ばない）。
   */
  agentsFor?(tenantId: string): Promise<AgentDefinition[]>;
  /** 秘書の分身（段取り役。第10.14節）。無ければ段取りのイベントは記録だけにする。 */
  plans?: Pick<PlanRunner, 'onRequested' | 'onResumed' | 'onStepRun'>;
  /** 社内ナレッジ Q&A が会社の知識に当たる箇所を見つけられなかった問いを残す（誰が聞いたかは渡さない。第11.13.6節） */
  knowledgeGap?(tenantId: string, question: string, source: 'knowledge-qa'): Promise<void>;
  /** 社内ナレッジ Q&A の新しい答えが出たとき、その人の前の同じ質問と答えを消す（第9.5.4節、ADR-0219） */
  tidyQa?(tenantId: string, userId: string): Promise<unknown>;
  logger?: Logger;
}

/** 1 件を処理した結果。 */
export type ConductorOutcome =
  | { event: AgentEvent; action: 'learned'; learned: number; promoted: number }
  | { event: AgentEvent; action: 'planned' }
  | { event: AgentEvent; action: 'skipped'; reason: string }
  | { event: null; action: 'failed'; eventId: string; error: string };

/**
 * 秘書の受け手。イベントの持ち主の秘書として動く。
 *
 * @remarks
 * テナント境界: 確保したイベントの会社の中だけを読む（不変則 I-2）。確保はデータベースの関数に閉じ込めている。
 * 個人境界: イベントの持ち主の記憶だけを書く（不変則 I-10）。
 * 失敗は処理済みにせず理由を残し、確保の期限（2 分）のあとにやり直す。5 回で諦める。
 */
export class SecretaryConductor {
  private readonly log: Logger;

  constructor(private readonly deps: ConductorDeps) {
    this.log = deps.logger ?? silentLogger;
  }

  /**
   * イベントを 1 件処理する。
   *
   * @returns 処理した結果。待っているイベントが無ければ `null`
   */
  async tick(now: Date = new Date()): Promise<ConductorOutcome | null> {
    const claimed = await this.deps.repo.claimAgentEvent();
    if (!claimed) return null;
    try {
      const outcome = await this.handle(claimed.tenantId, claimed.id, now);
      await this.deps.repo.finishAgentEvent(claimed.tenantId, claimed.id, null);
      return outcome;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await this.deps.repo.finishAgentEvent(claimed.tenantId, claimed.id, error).catch(() => undefined);
      this.log.error('秘書の受け手がイベントを処理できませんでした', { tenantId: claimed.tenantId, eventId: claimed.id, err });
      return { event: null, action: 'failed', eventId: claimed.id, error };
    }
  }

  /** イベントの種類ごとに振り分ける。 */
  private async handle(tenantId: string, id: string, now: Date): Promise<ConductorOutcome> {
    const event = await this.deps.repo.getAgentEvent(tenantId, id);
    if (!event) throw new Error('イベントが見つかりません');
    if (event.kind === 'conversation.turn') return this.onConversation(event, now);
    const { plans } = this.deps;
    // 段取り（第10.14節）: 分身が段取りを立てる・続きを進める
    if ((event.kind === 'plan.requested' || event.kind === 'plan.resumed') && event.planId) {
      if (!plans) return { event, action: 'skipped', reason: '分身がいません' };
      if (event.kind === 'plan.requested') await plans.onRequested(event.tenantId, event.planId, now);
      else await plans.onResumed(event.tenantId, event.planId, now);
      return { event, action: 'planned' };
    }
    // 段取りの段の業務なら、分身に渡す（結果は段取りの報告でまとめて届ける）
    if (plans && event.runId && (event.kind === 'run.finished' || event.kind === 'run.awaiting_approval')) {
      const run = await this.deps.repo.getRun(event.tenantId, event.runId);
      const job = run ? await this.deps.repo.getJob(event.tenantId, run.jobId) : null;
      if (run && job?.planStepId && await plans.onStepRun(event.tenantId, job, run, now)) return { event, action: 'planned' };
    }
    if (event.kind === 'run.finished' && event.status === 'completed') return this.onRunCompleted(event, now);
    // 失敗・中止・承認待ちは記録するだけ（第10.13節）。秘書が次の業務を起こす連携の材料にする
    return { event, action: 'skipped', reason: `記録のみ（${event.kind}・${event.status ?? ''}）` };
  }

  /** 秘書との会話を 1 往復残したとき。その往復から学ぶ。 */
  private async onConversation(event: AgentEvent, now: Date): Promise<ConductorOutcome> {
    const { repo, learning } = this.deps;
    if (!event.conversationId) return { event, action: 'skipped', reason: '会話がありません' };
    const conversation = await repo.getConversation(event.tenantId, event.conversationId);
    // 本人がすでに消していれば学ばない
    if (!conversation || conversation.userId !== event.userId) return { event, action: 'skipped', reason: '会話がありません' };
    // 学ばない業務（契約書チェックなど。第12.12.3節）の結果を伝えた会話と、頼んだときの会話からは学ばない。会話ログには残る（本人が続きを聞けるように）
    if (await this.aboutPrivateWork(event.tenantId, conversation)) return { event, action: 'skipped', reason: '学ばない業務の会話' };
    const r = await learning.learnNow(event.tenantId, event.userId, { conversations: [conversation] }, now);
    return { event, action: 'learned', learned: r.learned, promoted: r.promoted };
  }

  /**
   * 業務が完了したとき。本人が直接使った業務なら、依頼と答えから学ぶ（ADR-0038）。
   *
   * @remarks 秘書に頼まれた業務は、結果を本人に伝えて会話に残したとき（`conversation.turn`）に学ぶ（二重にしない）
   */
  private async onRunCompleted(event: AgentEvent, now: Date): Promise<ConductorOutcome> {
    const { repo, learning } = this.deps;
    if (!event.runId) return { event, action: 'skipped', reason: '実行がありません' };
    const run = await repo.getRun(event.tenantId, event.runId);
    const job = run ? await repo.getJob(event.tenantId, run.jobId) : null;
    if (!run || !job || job.requestedBy !== event.userId) return { event, action: 'skipped', reason: '実行がありません' };
    // 社内ナレッジ Q&A の検索が 0 件なら、答えられなかった問いとして残す（第11.13.6節）。学ぶかどうかとは別に行う
    if (job.agentId === 'knowledge-qa' && this.deps.knowledgeGap && typeof job.input['question'] === 'string') {
      await this.recordGap(event.tenantId, run.id, job.input['question']).catch((err: unknown) => this.log.warn('答えられなかった問いを残せませんでした', { err: String(err) }));
    }
    // 同じ質問の古い答えを残さない（第9.5.4節）。消せなくても学びは続ける（定期の見回りが後で消す）
    if (job.agentId === QA_AGENT_ID && this.deps.tidyQa) {
      await this.deps.tidyQa(event.tenantId, event.userId).catch((err: unknown) => this.log.warn('前の質問と答えを消せませんでした', { tenantId: event.tenantId, err: String(err) }));
    }
    const agents = await this.agents(event.tenantId);
    if (!learnableWork({ run, job }, agents)) return { event, action: 'skipped', reason: '学ぶ対象ではない業務' };
    const work = await readWorkAnswers(repo, event.tenantId, [{ run, job }], agents, ANSWER_GUARD);
    if (work.length === 0) return { event, action: 'skipped', reason: '答えがありません' };
    const r = await learning.learnNow(event.tenantId, event.userId, { work }, now);
    return { event, action: 'learned', learned: r.learned, promoted: r.promoted };
  }

  /** 社内ナレッジ Q&A の実行で、知識の検索がすべて 0 件だったら問いを残す。 */
  private async recordGap(tenantId: string, runId: string, question: string): Promise<void> {
    const steps = await this.deps.repo.listRunSteps(tenantId, runId);
    const searches = steps.flatMap((s) => ((s.output as { tools?: { name?: string; result?: { found?: number } }[] } | null)?.tools ?? []))
      .filter((t) => t.name === 'knowledge.search');
    if (searches.length > 0 && searches.every((t) => (t.result?.found ?? 0) === 0)) await this.deps.knowledgeGap!(tenantId, question, 'knowledge-qa');
  }

  /**
   * 学ばない業務の会話か（ADR-0207）。結果を伝えた会話のほか、頼んだときの会話（秘書が業務の名前か実行を控えている）と、段取りの報告も見る。
   *
   * @remarks 頼みの文そのものに、契約の中身や暮らしのこと（「医療費は 12 万円だった」）が入る
   */
  private async aboutPrivateWork(tenantId: string, c: Conversation): Promise<boolean> {
    if (c.agentId && (await this.agents(tenantId)).find((a) => a.id === c.agentId)?.private === true) return true;
    const plan = c.runId?.startsWith('plan:') ? c.runId.slice('plan:'.length) : null;
    const runs = [...(c.runId && !plan ? [c.runId] : []), ...(c.mentions ?? []).filter((m) => m.kind === 'run' && m.id).map((m) => m.id!)];
    for (const id of new Set(runs)) if (await this.fromPrivateWork(tenantId, id)) return true;
    if (!plan) return false;
    const agents = await this.agents(tenantId);
    return (await this.deps.repo.listPlanSteps(tenantId, plan)).some((s) => agents.find((a) => a.id === s.agentId)?.private === true);
  }

  private async agents(tenantId: string): Promise<AgentDefinition[]> {
    return this.deps.agentsFor ? this.deps.agentsFor(tenantId) : OFFICIAL_AGENTS;
  }

  /** その実行が、学ばない業務（第12.12.3節）のものか。業務が分からなければ学ぶ側に倒さない（学ばない）。 */
  private async fromPrivateWork(tenantId: string, runId: string): Promise<boolean> {
    const { repo } = this.deps;
    const run = await repo.getRun(tenantId, runId).catch(() => null);
    const job = run ? await repo.getJob(tenantId, run.jobId).catch(() => null) : null;
    if (!job) return false;
    const def = (await this.agents(tenantId)).find((a) => a.id === job.agentId);
    return def ? def.private === true : true;
  }
}
