/**
 * @file 後ろへ回した調べものと、秘書が頼んだ業務（仕様書 第10.11節・第10.9.6節）の状態を引く。
 *
 * 画面（`GET /v1/secretary/lookups`）と、音声の中継の双方から使う。
 * 同じ形を 2 か所に書かないための共通の口である。
 *
 * @see 仕様書 第10.11.6節 処理中であることを見せる
 * @see 仕様書 第10.11.7節 終わったことを伝える
 */

import { BUILTIN_TOOLS, usesGoogleData, AG05_WEEKLY_BRIEF, LOOKUP_AGENT_ID, MORNING_BRIEF, OFFICIAL_AGENTS, PLAN_REPORT_AGENT_ID, PROACTIVE_TRIGGER, REQUEST_LABEL, mentionsOfRun, planProgress, supersededArtifactIds } from '@m2office/core';
import type { Repository } from '@m2office/core';
import type { RunStep } from '@m2office/shared';
import { randomUUID } from 'node:crypto';

/** 調べもの（または秘書が頼んだ業務）1 件の状態。 */
export interface LookupView {
  runId: string;
  request: string;
  /** 秘書が頼んだ業務の名前。調べものなら `null`（利用者から見れば秘書が自分で調べたもの。第10.11.7節）。 */
  agentName: string | null;
  /** 業務の ID。 */
  agentId: string;
  /** 本人に頼まれずに、秘書が先回りして起こしたもの（会議の直前の準備・前日の移動の知らせ。第10.12節）。 */
  proactive: boolean;
  status: string;
  /** 終わったか（完了・失敗・中止・期限切れ）。 */
  done: boolean;
  /** 何をしているか。終わっていれば `null`。**いつ終わるかの見込みは作らない**（第10.11.5節）。 */
  progress: string | null;
  /**
   * いまの動きを始めた時刻。画面が経過した時間を数える（第10.11.6節）。承認待ち・終わったもの・分からないときは `null`。
   */
  since: string | null;
  /** 答え。終わるまでは `null`。 */
  text: string | null;
  failureReason: string | null;
  /** 終わった時刻。まだ終わっていなければ `null`。 */
  endedAt: string | null;
  /** 結果を利用者に伝えたか（仕様書 第10.11.7節「持ち越し」）。 */
  told: boolean;
}

/** 一度に見る件数。画面にも中継にも、これだけあれば足りる。 */
const LIMIT = 20;

/**
 * 持ち越しの期限（日）。
 *
 * @remarks
 * これを過ぎたものは伝えない（仕様書 第10.11.7節）。
 * 日が経ってから急に答えを言い出すことを防ぐ。画面内のお知らせには残る。
 */
export const CARRY_OVER_DAYS = 7;

/**
 * その人の調べものの状態を、新しい順に返す。
 *
 * @remarks
 * テナント境界: その会社の、その人が依頼したものだけを返す（不変則 I-2・I-9）。
 */
export async function listLookups(
  repo: Repository, tenantId: string, userId: string, nameOf: (agentId: string) => string | undefined = officialName,
): Promise<LookupView[]> {
  // 秘書が起こしたもの（調べもの・頼んだ業務）と、本人がメニューから起こした調べもの
  const rows = (await repo.listRunsWithJobs(tenantId, { limit: LIMIT, requestedBy: userId }))
    // 朝のブリーフ・週次ブリーフは定時実行で起きるが、秘書の答えとしても届ける（第9.5.5.1節・第9.5.5節）
    .filter(({ job }) => job.origin === 'secretary' || job.agentId === LOOKUP_AGENT_ID || isBrief(job.agentId))
    // 段取りの段の業務は個別に届けない。段取りの報告でまとめて届ける（第10.14節）
    .filter(({ job }) => !job.planStepId);
  const told = new Set(await repo.listToldLookups(tenantId, rows.map(({ run }) => run.id)));
  const out: LookupView[] = [];
  for (const { run, job } of rows) {
    const done = DONE.has(run.status);
    // 段取りの報告も、秘書が自分でまとめたものとして伝える（第10.14節）
    const isLookup = job.agentId === LOOKUP_AGENT_ID || job.agentId === PLAN_REPORT_AGENT_ID;
    const name = isLookup ? null : (nameOf(job.agentId) ?? '業務');
    const steps = await repo.listRunSteps(tenantId, run.id);
    const firstText = Object.values(job.input).find((v): v is string => typeof v === 'string' && v.trim() !== '');
    // 人に見せる短い頼み（本文の HTML を含む長い頼みのとき、業務を起こした側が添える。第47.6節）
    const label = typeof job.input[REQUEST_LABEL] === 'string' && job.input[REQUEST_LABEL] ? job.input[REQUEST_LABEL] : null;
    // いま呼んでいるツールの言葉と、その動きを始めた時刻（第10.11.6節）
    const now = done || run.status === 'awaiting_approval' ? null : currentActivity(steps);
    out.push({
      runId: run.id,
      request: job.agentId === MORNING_BRIEF.id ? '今朝のブリーフ' : job.agentId === AG05_WEEKLY_BRIEF.id ? '今週のブリーフ' : String(label ?? job.input['request'] ?? firstText ?? name ?? ''),
      agentName: name,
      agentId: job.agentId,
      proactive: job.input['trigger'] === PROACTIVE_TRIGGER,
      status: run.status,
      done,
      progress: done ? null : run.status === 'awaiting_approval' ? '承認を待っています' : job.agentId === PLAN_REPORT_AGENT_ID ? 'まとめています'
        : isLookup ? progressOf(steps) : now?.activity ? `${name}：${now.activity}` : `「${name}」を進めています`,
      since: now?.since ?? null,
      text: run.status === 'completed' ? await resultOf(repo, tenantId, run.id, steps) : null,
      failureReason: done && run.status !== 'completed' ? (run.failureReason ?? (run.status === 'cancelled' ? '中止されました' : '期限が切れました')) : run.failureReason,
      endedAt: run.endedAt,
      told: told.has(run.id),
    });
  }
  // 動いている段取り（第10.14節）。秘書バーに進み具合を出す。報告は、終わったあとに報告の業務として届く
  const plans = await Promise.resolve().then(() => repo.listActivePlans(tenantId, userId)).catch(() => []);
  for (const plan of plans) {
    const steps = await repo.listPlanSteps(tenantId, plan.id);
    out.unshift({
      runId: `plan:${plan.id}`, request: plan.request, agentName: null, agentId: 'plan', proactive: false,
      status: plan.status, done: false, progress: planProgress(plan, steps), since: null, text: null, failureReason: null,
      endedAt: null, told: false,
    });
  }
  return out;
}

/** 日本時間の日付（`YYYY-MM-DD`）。 */
const jstDay = (iso: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(iso));

/** 終わった状態。 */
const DONE = new Set(['completed', 'failed', 'cancelled', 'expired']);

/** 公式の業務の名前（拡張機能の業務は呼び出し側が引く）。 */
const officialName = (agentId: string) => OFFICIAL_AGENTS.find((a) => a.id === agentId)?.name;

/**
 * 伝える結果。最後の段の文に、成果物（スライド・文書）の題名と開くリンクを添える（第10.9.6節）。
 *
 * @remarks 成果物の本文は添えない（長い。開けば見られる）
 */
async function resultOf(repo: Repository, tenantId: string, runId: string, steps: { kind?: RunStep['kind']; output: unknown }[]): Promise<string> {
  const text = answerOf(steps);
  // 成果物が読めなくても、答えは伝える
  const all = await Promise.resolve().then(() => repo.listArtifacts(tenantId, runId)).catch(() => []);
  // 直しで作り直した前の版は伝えない（第55.13.4節）
  const superseded = supersededArtifactIds(steps as { kind: RunStep['kind']; output: unknown }[]);
  const artifacts = all.filter((a) => !superseded.has(a.id));
  const lines = artifacts.map((a) => {
    const link = /^開く: (\S+)/m.exec(a.body)?.[1];
    return `- ${a.title}${link ? ` ${link}` : ''}`;
  });
  return [text, ...(lines.length ? ['', '作ったもの:', ...lines] : [])].join('\n').trim();
}

/**
 * まだ伝えていない調べものを取り出し、**伝えたことを先に記録する**（仕様書 第10.11.7節）。
 *
 * @param now 現在時刻。持ち越しの期限を測るのに使う
 * @returns 伝えるべきもの。記録できたものだけが入る
 *
 * @remarks
 * 画面と音声の双方から呼ばれる。記録を先に取り、取れた側だけが伝えるため、
 * 両方を開いていても、伝えるのは一方だけになる。
 *
 * 終わってから {@link CARRY_OVER_DAYS} 日を過ぎたものは伝えない。
 */
export async function claimUntold(
  repo: Repository, tenantId: string, userId: string, now: Date = new Date(),
  nameOf: (agentId: string) => string | undefined = officialName,
): Promise<LookupView[]> {
  const limit = now.getTime() - CARRY_OVER_DAYS * 86_400_000;
  const out: LookupView[] = [];
  for (const x of await listLookups(repo, tenantId, userId, nameOf)) {
    if (!x.done) continue;
    if (x.told) continue;
    // 日が経ちすぎたものは伝えない。ただし記録は取り、以降も蒸し返さない
    // ブリーフ（朝・週）は、その日のうちだけ伝える（前の日の予定や天気を言い出さない。第9.5.5.1節）
    const fresh = x.endedAt !== null && Date.parse(x.endedAt) >= limit
      && (!isBrief(x.agentId) || jstDay(x.endedAt) === jstDay(now.toISOString()));
    const claimed = await repo.claimLookupDelivery(tenantId, x.runId);
    if (claimed && fresh) {
      out.push(x);
      await rememberLookup(repo, tenantId, userId, x);
      // 秘書が伝えたブリーフは、同じ中身の通知を既読にする（第9.5.5.1節、ADR-0047）。二度読ませない
      if (isBrief(x.agentId)) await readBriefNotice(repo, tenantId, userId, x.runId);
    }
  }
  return out;
}

/** 秘書の答えとしても届けるブリーフ（朝・週）か。 */
const isBrief = (agentId: string) => agentId === MORNING_BRIEF.id || agentId === AG05_WEEKLY_BRIEF.id;

/** その実行のブリーフの通知を既読にする。できなくても伝えることは止めない。 */
async function readBriefNotice(repo: Repository, tenantId: string, userId: string, runId: string): Promise<void> {
  try {
    const recent = await repo.listNotifications(tenantId, userId, 50);
    for (const n of recent.filter((x) => x.runId === runId && x.kind === 'brief' && !x.readAt)) {
      await repo.markNotificationRead(tenantId, userId, n.id);
    }
  } catch {
    // 既読にできなくても、秘書は伝える
  }
}

/** Google のデータを扱う道具の名前。 */
const GOOGLE_TOOLS: ReadonlySet<string> = new Set(BUILTIN_TOOLS.filter((t) => t.google).map((t) => t.name));

/**
 * 伝えた結果を会話ログに残す（第10.11.7節）。「さっきの行程をカレンダーに入れて」のような続きの依頼に答えるため。
 *
 * @remarks 本人が「会話を残す」を切っていれば残さない。残せなくても伝えることは止めない
 */
export async function rememberLookup(repo: Repository, tenantId: string, userId: string, x: LookupView): Promise<void> {
  try {
    const prefs = await repo.getUserSettings(tenantId, userId);
    if (!prefs.memory.keepConversations) return;
    // 見つけたメール・資料・作ったものを、話に出たものとして残す（「さっきのメール」をたどるため。仕様書 第10.7.4.1節）
    const one = !x.runId.startsWith('plan:');
    const mentions = x.status === 'completed' && one ? await mentionsOfRun(repo, tenantId, x.runId) : [];
    // 複数の業務をまとめた結果は、どれが Google を読んだかをここでは調べず、入っているものとして扱う（第14.3.5.9節）
    const google = one ? usesGoogleData(await repo.listRunSteps(tenantId, x.runId), (name) => GOOGLE_TOOLS.has(name)) : true;
    await repo.appendConversation({
      id: randomUUID(), tenantId, userId,
      message: `（${x.agentName ? `「${x.agentName}」に頼んだ` : 'お調べした'}結果）${x.request}`,
      reply: x.status === 'completed' ? (x.text ?? '') : `できませんでした。${x.failureReason ?? ''}`,
      layer: 'full', agentId: null, runId: x.runId, createdAt: new Date().toISOString(), google,
      ...(mentions.length ? { mentions } : {}),
    });
  } catch {
    // 残せなくても伝える
  }
}

/** 何をしているか。段の ID から作る。見込みの時間は出さない。 */
/**
 * 動いている段の、いま呼んでいるツールの言葉と、その動きを始めた時刻（第6.2.2.2節・第10.11.6節）。
 *
 * @returns ツールを呼んでいなければ言葉は `null` で、時刻は段を始めた時刻。動いている段が無ければ `null`
 */
export function currentActivity(steps: { status: string; input: unknown; startedAt: string | Date }[]): { activity: string | null; since: string } | null {
  const running = [...steps].reverse().find((s) => s.status === 'running');
  if (!running) return null;
  const input = (running.input ?? {}) as { activity?: unknown; activityAt?: unknown };
  const activity = typeof input.activity === 'string' && input.activity ? input.activity : null;
  const since = activity && typeof input.activityAt === 'string' ? input.activityAt : new Date(running.startedAt).toISOString();
  return { activity, since };
}

function progressOf(steps: { stepId: string; status: string }[]): string {
  const current = [...steps].reverse().find((s) => s.status === 'running') ?? steps.at(-1);
  return current?.stepId === 'answer' ? 'まとめています' : 'お調べしています';
}

/**
 * 調べものの答え。
 *
 * @remarks
 * **最後の段の文**を使う。途中の段の文にはツールの呼び出しが混じることがあり、
 * それを利用者に見せない。
 */
function answerOf(steps: { output: unknown }[]): string {
  // 点検と直しの記録（第55.13.7節）は文を持たないので飛ばす
  for (let i = steps.length - 1; i >= 0; i--) {
    const text = (steps[i]?.output as { text?: unknown } | null)?.text;
    if (typeof text === 'string') return text;
  }
  return '';
}
