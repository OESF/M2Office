/**
 * @file 業務を同時に進めるところ（仕様書 第9.3節「同時に動かす数」）の確かめ。
 * 全体の数を超えないこと、長い業務があってもほかが進むこと、1 件の失敗がほかを止めないこと、止めるときに待つことを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { silentLogger, type Run } from '@m2office/core';
import { laneCount, RunLanes } from '../src/run-lanes.js';

const run = (id: string): Run => ({ id, tenantId: 't-x' }) as Run;

/** 外から終わらせられる仕事。 */
function manual(): { work: (r: Run) => Promise<void>; finish: (id: string) => void; fail: (id: string) => void; started: string[] } {
  const waiting = new Map<string, { ok: () => void; ng: (e: Error) => void }>();
  const started: string[] = [];
  return {
    started,
    work: (r) => new Promise<void>((ok, ng) => { started.push(r.id); waiting.set(r.id, { ok, ng }); }),
    finish: (id) => waiting.get(id)!.ok(),
    fail: (id) => waiting.get(id)!.ng(new Error('壊れた')),
  };
}

const tick = () => new Promise((r) => setImmediate(r));

test('空きがあるだけ取り出し、上限で止まる。1 件が終われば次を取り出す', async () => {
  const queue = ['1', '2', '3', '4'].map(run);
  const m = manual();
  const lanes = new RunLanes({ max: 2, claim: async () => queue.shift() ?? null, work: m.work, log: silentLogger });
  assert.equal(await lanes.fill(), 2);
  assert.equal(await lanes.fill(), 0, '空きが無ければ取り出さない');
  assert.deepEqual([lanes.size, queue.length], [2, 2]);
  m.finish('2'); // 1 は長くかかっている
  await tick();
  assert.equal(await lanes.fill(), 1);
  assert.deepEqual(m.started, ['1', '2', '3']);
});

test('1 件の例外は記録してほかを止めない。取り出しの例外は呼んだ側に返る', async () => {
  const queue = ['1', '2'].map(run);
  const m = manual();
  const errors: unknown[] = [];
  const log = { ...silentLogger, error: (_: string, f?: Record<string, unknown>) => { errors.push(f?.['runId']); } };
  const lanes = new RunLanes({ max: 4, claim: async () => queue.shift() ?? null, work: m.work, log });
  await lanes.fill();
  m.fail('1');
  await tick();
  assert.deepEqual([errors, lanes.size], [['1'], 1]);
  const broken = new RunLanes({ max: 1, claim: async () => { throw new Error('切断'); }, work: m.work, log });
  await assert.rejects(broken.fill(), /切断/);
});

test('止めるときは、進めている実行が終わるのを待つ', async () => {
  const queue = [run('1')];
  const m = manual();
  const lanes = new RunLanes({ max: 1, claim: async () => queue.shift() ?? null, work: m.work, log: silentLogger });
  await lanes.fill();
  let drained = false;
  const waiting = lanes.drain().then(() => { drained = true; });
  await tick();
  assert.equal(drained, false);
  m.finish('1');
  await waiting;
  assert.equal(lanes.size, 0);
});

test('数の設定は、1 以上の整数だけを使う', () => {
  assert.deepEqual(['3', undefined, '0', 'x', '1.5'].map((v) => laneCount(v, 4)), [3, 4, 4, 4, 4]);
});
