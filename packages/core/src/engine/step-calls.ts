/**
 * @file プログラムが呼ぶ道具（仕様書 第9.2.9節、ADR-0243）の、どれを呼ぶかと、段を終えてよいかの判断。
 *
 * 呼ぶこと自体は実行エンジンが、推論が呼ぶときと同じ口で行う（権限・会社の境界・監査の記録を 1 か所に保つため）。
 */

import type { AgentStep, RunStep, Step, StepCall, StepCondition } from '@m2office/shared';

/** 同時に呼ぶ道具の数。データベースの接続と Google への頼みを、1 つの業務が使い切らないため。 */
const CALLS_AT_ONCE = 6;

/** エンジンが包んだ道具の結果。 */
type Recorded = { name?: string; error?: unknown; result?: unknown } | null;

/**
 * 入力の欄の値を引数に入れる（第9.2.9節）。欄が空なら、その引数を渡さない。
 *
 * @param required その道具に要る引数
 * @returns 要る引数が欠けるときは `null`（呼ばずに、推論に任せる）
 */
export function withInput(call: StepCall, input: Record<string, unknown>, required: readonly string[] = []): StepCall | null {
  if (!call.fromInput) return call;
  const args: Record<string, unknown> = { ...call.args };
  for (const [arg, field] of Object.entries(call.fromInput)) {
    const v = input[field];
    if (typeof v === 'string' && v.trim()) args[arg] = v;
  }
  return required.every((k) => args[k] !== undefined) ? { ...call, args } : null;
}

/**
 * 前の段が、業務の答えまで書いていれば、その文（第9.2.10節）。
 *
 * @param previous これまでの段の記録
 * @param before 1 つ前の段の定義
 */
export function writtenAnswer(previous: readonly Pick<RunStep, 'stepId' | 'status' | 'output'>[], before: Step | undefined): string | null {
  if (before?.type !== 'agent' || before.answer !== 'final') return null;
  const last = previous.findLast((s) => s.stepId === before.id);
  const out = last?.status === 'succeeded' ? last.output as { text?: unknown; final?: unknown } | null : null;
  return out?.final === true && typeof out.text === 'string' && out.text.trim() ? out.text : null;
}

/** 答えまで続けて書く段の指示（第9.2.10節）。道具の使い方のあとに、答えの書き方を添える。 */
export const withAnswerRules = (instruction: string, answering: string): string => [
  instruction, '',
  '## 答えの書き方',
  '要る道具を呼び終えたら、続けて利用者への答えを書く。**道具が要らなくなったときに書く文が、そのまま利用者に届く。** 途中の報告は書かない。次の決まりに従う。',
  answering,
].join('\n');

/** 道具が答えたか（失敗や、引数の誤りで呼ばなかったものは答えていない。「使っていない」は答え）。 */
const answered = (r: Recorded, tool: string): boolean => r?.name === tool && r.error === undefined && r.result !== undefined;

/**
 * 条件に合うか。
 *
 * @param results これまでの道具の結果。同じ道具が何度も答えていれば、いちばん後のものを見る
 */
export function conditionMet(c: StepCondition, results: readonly unknown[]): boolean {
  const last = [...(results as Recorded[])].reverse().find((r) => answered(r, c.tool));
  const value = (last?.result as Record<string, unknown> | null | undefined)?.[c.field];
  if (typeof c.is === 'boolean') return value === c.is;
  return Array.isArray(value) && (c.is === 'filled' ? value.length > 0 : value.length === 0);
}

/**
 * 段が必ず呼ぶ道具のうち、まだ答えていないもの。
 *
 * @param usable その段で使える道具（本人が外した項目の道具は入らない）
 */
export const unanswered = (step: Pick<AgentStep, 'required'>, usable: readonly string[], results: readonly unknown[]): string[] =>
  (step.required ?? []).filter((n) => usable.includes(n) && !(results as Recorded[]).some((r) => answered(r, n)));

/** 前の段までの道具の結果。 */
export const resultsOfSteps = (steps: readonly { output: unknown }[]): unknown[] =>
  steps.flatMap((s) => { const t = (s.output as { tools?: unknown } | null)?.tools; return Array.isArray(t) ? t : []; });

/**
 * 道具を同時に呼ぶ。条件の付いたものは、ほかの道具の答えがそろってから呼ぶ。
 *
 * @param calls 呼ぶ道具。並びは、結果の並びになる
 * @param before これまでの道具の結果（条件を確かめるため）
 * @param invoke 1 つを呼ぶ口。失敗は例外にせず、結果の `error` で返す
 */
export async function runCalls(calls: readonly StepCall[], before: readonly unknown[], invoke: (call: StepCall) => Promise<unknown>): Promise<{ call: StepCall; result: unknown }[]> {
  const first = await inBatches(calls.filter((c) => !c.when), invoke);
  const known = [...before, ...first.map((x) => x.result)];
  return [...first, ...await inBatches(calls.filter((c) => c.when && conditionMet(c.when, known)), invoke)];
}

/** 並びを保ったまま、決まった数ずつ同時に呼ぶ。 */
async function inBatches(calls: readonly StepCall[], invoke: (call: StepCall) => Promise<unknown>): Promise<{ call: StepCall; result: unknown }[]> {
  const out = new Array<{ call: StepCall; result: unknown }>(calls.length);
  let next = 0;
  const lane = async () => {
    for (let i = next++; i < calls.length; i = next++) out[i] = { call: calls[i]!, result: await invoke(calls[i]!) };
  };
  await Promise.all(Array.from({ length: Math.min(CALLS_AT_ONCE, calls.length) }, lane));
  return out;
}
