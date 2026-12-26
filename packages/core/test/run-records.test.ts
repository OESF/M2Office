/**
 * @file 1 年を過ぎた実行の記録の片付けの単体テスト。
 *
 * @see 仕様書 第19.3節 データ保持と削除、ADR-0222
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AuditEvent, RunStep } from '@m2office/shared';
import { compactSteps, runRecordsSince, tidyRunRecords, type RunRecordsRepo } from '../src/index.js';

const NOW = new Date('2027-12-26T00:00:00.000Z');
const step = (id: string, output: unknown, kind = 'agent'): RunStep => ({
  id, runId: 'r1', seq: Number(id.slice(1)), stepId: id, kind, status: 'succeeded', input: { prompt: '指示の文' }, output, startedAt: '2026-09-01T00:00:00.000Z', endedAt: null,
} as unknown as RunStep);

test('最後の答え・承認・点検の記録を残し、途中の記録と、道具の呼び出しと、指示を消す', () => {
  const review = { ok: true, findings: [{ index: 1, reason: '期日が違う' }] };
  const { kept, removed } = compactSteps([
    step('s0', { text: '集めました', tools: [{ name: 'knowledge.search', result: { hits: ['規程'] } }] }),
    step('s1', { text: '答えです', tools: [{ name: 'x' }], conversation: ['長い会話'], selectedTools: ['x'], record: [{ label: 'x' }] }),
    step('s2', review, 'review'),
    step('s3', { decision: 'approved', comment: 'よい', automatic: false, tools: [{ name: 'gmail.send' }] }, 'approval'),
    step('s4', { text: '```tool\n{"name":"x"}\n```', planned: true }),
  ], new Set());
  assert.deepEqual(removed, ['s0', 's4']);
  assert.deepEqual(kept.map((s) => [s.id, s.input, s.output]), [
    ['s1', null, { text: '答えです' }], ['s2', null, review], ['s3', null, { decision: 'approved', comment: 'よい', automatic: false }],
  ]);
});

test('承認が付いた段は、中身が空でも消さない。中身を消した印は残す', () => {
  const { kept, removed } = compactSteps([
    step('s0', { planned: true, tools: [{ name: 'gmail.send' }] }),
    step('s1', { redacted: true, redactedAt: 'x', reason: 'retention', tools: [{ name: 'gmail.list', ids: ['m1'] }] }),
    step('s2', { removed: '保持期間を過ぎたため消しました' }), step('s3', null),
  ], new Set(['s0']));
  assert.deepEqual(kept.map((s) => [s.id, s.output]), [['s0', {}], ['s1', { redacted: true, redactedAt: 'x', reason: 'retention' }], ['s2', { removed: '保持期間を過ぎたため消しました' }]]);
  assert.deepEqual(removed, ['s3']);
});

test('会社ごとに、1 年より前の実行だけを片付け、監査ログには件数だけを残す', async () => {
  const audits: AuditEvent[] = [];
  const asked: unknown[] = [];
  const compacted: unknown[] = [];
  const repo = {
    clearRemovedInputs: async (t: string, before: string) => { asked.push([t, before]); return 0; },
    listRunsToCompact: async (t: string, before: string) => { asked.push([t, before]); return ['r1']; },
    listRunSteps: async () => [step('s0', { text: '答え', tools: [] })],
    listRunApprovals: async () => [],
    compactRun: async (t: string, id: string, kept: RunStep[], removed: string[]) => { compacted.push([t, id, kept.length, removed]); },
    appendAudit: async (e: AuditEvent) => { audits.push(e); },
  } as unknown as RunRecordsRepo;
  assert.equal(await tidyRunRecords(repo, 't1', NOW), 1);
  assert.deepEqual(asked, [['t1', '2027-12-19T00:00:00.000Z'], ['t1', '2026-12-26T00:00:00.000Z']]);
  assert.equal(runRecordsSince(NOW), '2026-12-26T00:00:00.000Z');
  assert.deepEqual(compacted, [['t1', 'r1', 1, []]]);
  assert.deepEqual(audits.map((a) => [a.tenantId, a.action, a.detail]), [['t1', 'run.records.purge', { runs: 1 }]]);
});
