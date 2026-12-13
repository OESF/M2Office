/**
 * @file 時間のかかる作業の状態を読む、共通の道具（`work.status`）の単体テスト（仕様書 第54.4.5節、Q-466）。
 *
 * - 業務の実行（承認を待つもの）・書いているコラム・作っているサイネージの組を、種類と ID で読み、返したものが定義に合うことを確かめる
 * - 頼んだ本人が始めた作業だけを読み、ほかの人の作業・知らない種類・業務を切った会社では「行えなかった」を返すことを確かめる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_TOOLS, checkToolReturns, type Repository, type Tool, type ToolContext } from '../src/index.js';

const tool = BUILTIN_TOOLS.find((t) => t.name === 'work.status') as Tool;

/** 道具を呼び、返したものが定義に合うことを確かめる。 */
async function call(args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, any>> {
  const out = await tool.invoke(args, ctx);
  assert.deepEqual(checkToolReturns(tool.returns!, out), [], '約束と違う形で返しました');
  return out as Record<string, any>;
}

/** 行えなかった結果か（理由つき）。 */
function assertUnavailable(out: Record<string, any>): void {
  assert.equal(out['available'], false);
  assert.equal(typeof out['reason'], 'string');
}

const T = 't1';
const runs: Record<string, { id: string; jobId: string; status: string; failureReason: string | null }> = {
  'run-1': { id: 'run-1', jobId: 'job-1', status: 'awaiting_approval', failureReason: null },
  'run-2': { id: 'run-2', jobId: 'job-2', status: 'failed', failureReason: 'サイトにつながりませんでした' },
};
const jobs: Record<string, { id: string; requestedBy: string }> = { 'job-1': { id: 'job-1', requestedBy: 'u1' }, 'job-2': { id: 'job-2', requestedBy: 'u1' } };
const repo = {
  getRun: async (_t: string, id: string) => runs[id] ?? null,
  getJob: async (_t: string, id: string) => jobs[id] ?? null,
} as unknown as Repository;

/** コラムの作業の見本（`u1` が始めたものだけを読める）。 */
const columns = {
  access: async () => ({}),
  service: {
    workStatus: async (who: { userId: string }, id: string) => (who.userId === 'u1' && id === 'col-1'
      ? { id, state: 'done', status: 'draft', title: '歯みがきのコツ', reviewCount: 0, reason: null } : null),
  },
  signage: {
    workStatus: async (who: { userId: string }, id: string) => (who.userId === 'u1' && id === 'set-1'
      ? { id, columnId: 'col-1', kind: 'slides', status: 'failed', state: 'failed', outputs: 0, reason: '画像を作れませんでした', note: null } : null),
  },
};

const ctx = (userId = 'u1', on = true) => ({
  tenantId: T, userId, runId: 'r0', compartment: null, repo,
  columns: { ...columns, access: async () => (on ? {} : null) },
}) as unknown as ToolContext;

test('work.status: 一覧にあり、読む道具で、返すものの各項目に説明がある', () => {
  assert.ok(tool, 'work.status が見つかりません');
  assert.equal(tool.risk, 'read');
  for (const [k, s] of Object.entries(tool.returns!.properties)) assert.ok(s.description, `${k} に説明がありません`);
});

test('work.status: 業務の実行の状態を読む（承認待ちと失敗）。ほかの人の実行は読めない', async () => {
  const waiting = await call({ kind: 'run', id: 'run-1' }, ctx());
  assert.equal(waiting['available'], true);
  assert.equal(waiting['state'], 'waiting');
  assert.equal(waiting['status'], '承認を待っている');
  const failed = await call({ kind: 'run', id: 'run-2' }, ctx());
  assert.equal(failed['state'], 'failed');
  assert.equal(failed['reason'], 'サイトにつながりませんでした');
  assertUnavailable(await call({ kind: 'run', id: 'run-1' }, ctx('u2')));
  assertUnavailable(await call({ kind: 'run', id: 'run-none' }, ctx()));
});

test('work.status: コラムとサイネージの組を読む（状態は業務の言葉で返す）', async () => {
  const col = await call({ kind: 'column', id: 'col-1' }, ctx());
  assert.equal(col['state'], 'done');
  assert.equal(col['title'], '歯みがきのコツ');
  assert.notEqual(col['status'], 'draft', '状態は業務の言葉で返す');
  const set = await call({ kind: 'signage', id: 'set-1' }, ctx());
  assert.equal(set['state'], 'failed');
  assert.equal(set['columnId'], 'col-1');
  assert.equal(set['reason'], '画像を作れませんでした');
  assertUnavailable(await call({ kind: 'column', id: 'col-1' }, ctx('u2')));
  assertUnavailable(await call({ kind: 'signage', id: 'set-1' }, ctx('u2')));
});

test('work.status: 知らない種類・ID が無い・業務を切った会社では行えなかったと返す', async () => {
  assertUnavailable(await call({ kind: 'job', id: 'x' }, ctx()));
  assertUnavailable(await call({ kind: 'run', id: '' }, ctx()));
  assertUnavailable(await call({ kind: 'column', id: 'col-1' }, ctx('u1', false)));
});
