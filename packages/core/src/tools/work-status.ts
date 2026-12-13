/**
 * @file 時間のかかる作業の状態を読む、共通の道具（`work.status`。仕様書 第54.4.5節、Q-466）。
 *
 * 道具が始めた作業（承認を待つ業務の実行・書いているコラム・作っているサイネージの組・競合の見回り）は、作業の ID と状態を返して待たない。
 * 拡張機能の業務は、後でこの道具に種類と ID を渡して、いまの状態と結果を読む。終わりと失敗は、頼んだ人への知らせでも伝わる。
 * 読めるのは、頼んだ本人が始めた作業だけ。
 */

import { COLUMN_SIGNAGE_STATUS_LABELS, WEB_COLUMN_STATUS_LABELS } from '@m2office/shared';
import type { Tool, ToolContext } from './registry.js';
import { opt, rStr } from './returns.js';

/** 読める作業の種類。 */
const WORK_KINDS = ['run', 'column', 'signage', 'competitor'] as const;
type WorkKind = (typeof WORK_KINDS)[number];

/** 業務の実行の状態を、作業の状態にまとめる。 */
const RUN_STATE: Record<string, { state: 'running' | 'waiting' | 'done' | 'failed'; label: string }> = {
  queued: { state: 'running', label: '始める前' },
  running: { state: 'running', label: '動いている' },
  awaiting_approval: { state: 'waiting', label: '承認を待っている' },
  completed: { state: 'done', label: '終わった' },
  failed: { state: 'failed', label: '失敗した' },
  cancelled: { state: 'failed', label: '取りやめた（却下を含む）' },
  expired: { state: 'failed', label: '期限を過ぎた' },
};

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim().slice(0, 200) : '';
}

/** 行えなかったときの形（第54.4.2節）。 */
function failed(reason: string): Record<string, unknown> {
  return { available: false, reason };
}

/** 業務の実行の状態。頼んだ本人が始めた実行だけ。 */
async function runStatus(id: string, ctx: ToolContext): Promise<Record<string, unknown>> {
  const run = await ctx.repo.getRun(ctx.tenantId, id);
  const job = run ? await ctx.repo.getJob(ctx.tenantId, run.jobId) : null;
  if (!run || !job || job.requestedBy !== ctx.userId) return failed('その作業が見つかりません（あなたが始めた作業だけを読めます）');
  const s = RUN_STATE[run.status] ?? { state: 'running' as const, label: run.status };
  return {
    available: true, kind: 'run', id: run.id, state: s.state, status: s.label,
    ...(run.failureReason ? { reason: run.failureReason } : {}),
  };
}

/** 競合の見回りの作業の状態を、作業の状態にまとめる。 */
const COMPETITOR_STATE: Record<string, { state: 'running' | 'done' | 'failed'; label: string }> = {
  queued: { state: 'running', label: '始める前' },
  running: { state: 'running', label: '動いている' },
  done: { state: 'done', label: '終わった' },
  failed: { state: 'failed', label: '失敗した' },
};

/** 競合の見回りの作業の状態。頼んだ本人が始めた作業だけ。 */
async function competitorStatus(id: string, ctx: ToolContext): Promise<Record<string, unknown>> {
  const service = ctx.competitors && (await ctx.competitors.access()) ? ctx.competitors.service : null;
  if (!service) return failed('競合の分析は使えません（会社で切っているか、利用範囲の外です）');
  const job = await service.workStatus({ tenantId: ctx.tenantId, userId: ctx.userId }, id);
  if (!job) return failed('その作業が見つかりません（あなたが始めた作業だけを読めます）');
  const s = COMPETITOR_STATE[job.status] ?? { state: 'running' as const, label: job.status };
  return {
    available: true, kind: 'competitor', id: job.id, state: s.state, status: s.label,
    ...(job.status === 'failed' && job.message ? { reason: job.message } : {}),
    ...(job.status !== 'failed' && job.message ? { note: job.message } : {}),
  };
}

/**
 * 作業の状態を読む。
 *
 * @remarks
 * 危険度: read。頼んだ本人が始めた作業だけを読む（会社の境界とあわせて確かめる）。
 * コラム・サイネージ・競合は、その業務を使えない会社・人には「行えなかった」を返す。
 */
export const workStatus: Tool = {
  name: 'work.status',
  risk: 'read',
  activityLabel: '作業の進み具合を確かめています',
  helpText: '始めた作業（承認を待っている業務・書いているコラム・作っているサイネージの画像・競合の見回り）が、いまどうなっているかを確かめます',
  description: [
    '時間のかかる作業の状態を読む。kind と id を渡す。',
    'kind=run は業務の実行（announcements.submit・columns.submit の runId、columns.place の runId）、',
    'kind=column は書いているコラム（columns.draft・columns.prepare の columnId）、',
    'kind=signage はサイネージの組（columns.signage_make の setId）、',
    'kind=competitor は競合の見回り（competitors.check の jobId）。',
    'state は running（動いている）・waiting（承認を待っている）・done（終わった）・failed（失敗した・取りやめた）。終わりと失敗は、頼んだ人に知らせでも届く',
  ].join(''),
  args: {
    properties: {
      kind: { type: 'string', description: '作業の種類', enum: [...WORK_KINDS] },
      id: { type: 'string', description: '作業の ID（作業を始めた道具が返した runId・columnId・setId・jobId）' },
    },
    required: ['kind', 'id'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      kind: rStr('作業の種類（run・column・signage・competitor）'),
      id: rStr('作業の ID'),
      state: rStr('作業の状態', { enum: ['running', 'waiting', 'done', 'failed'] }),
      status: rStr('いまの状態の言い方（利用者に見せてよい業務の言葉）'),
      reason: opt(rStr('失敗した理由（失敗したときだけ）')),
      title: opt(rStr('コラムの題名（書き上がっていれば）', { label: true })),
      columnId: opt(rStr('サイネージの組のもとになったコラムの ID')),
      outputs: opt({ type: 'number', description: 'サイネージの組で、できた画像・動画の数' }),
      note: opt(rStr('添える知らせ')),
    },
  },
  async invoke(args, ctx) {
    const kind = str(args['kind']) as WorkKind;
    const id = str(args['id']);
    if (!WORK_KINDS.includes(kind)) return failed('作業の種類は run・column・signage・competitor のどれかです');
    if (!id) return failed('作業の ID が指されていません');
    if (kind === 'run') return runStatus(id, ctx);
    if (kind === 'competitor') return competitorStatus(id, ctx);
    const columns = ctx.columns && (await ctx.columns.access()) ? ctx.columns : null;
    if (!columns) return failed('コラムの作成は使えません（会社で切っているか、利用範囲の外です）');
    const who = { tenantId: ctx.tenantId, userId: ctx.userId };
    if (kind === 'column') {
      const w = await columns.service.workStatus(who, id);
      if (!w) return failed('そのコラムが見つかりません（あなたが書き始めたコラムだけを読めます）');
      return {
        available: true, kind, id: w.id, state: w.state, status: WEB_COLUMN_STATUS_LABELS[w.status] ?? w.status,
        ...(w.title ? { title: w.title } : {}), ...(w.reason ? { reason: w.reason } : {}),
      };
    }
    if (!columns.signage) return failed('サイネージの画像は、いま作れません');
    const w = await columns.signage.workStatus(who, id);
    if (!w) return failed('その組が見つかりません（あなたが作り始めた組だけを読めます）');
    return {
      available: true, kind, id: w.id, state: w.state, status: COLUMN_SIGNAGE_STATUS_LABELS[w.status] ?? w.status, columnId: w.columnId, outputs: w.outputs,
      ...(w.reason ? { reason: w.reason } : {}), ...(w.note ? { note: w.note } : {}),
    };
  },
};
