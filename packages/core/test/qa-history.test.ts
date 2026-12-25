/**
 * @file 社内ナレッジ Q&A のこれまでの質問と答えの整理の単体テスト。
 *
 * @see 仕様書 第9.5.4節 これまでの質問と答え、ADR-0219
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { questionKey, type AuditEvent } from '@m2office/shared';
import { QA_KEEP_MS, qaRunsToPurge, tidyQaHistory, type Repository } from '../src/index.js';

const NOW = new Date('2026-12-25T00:00:00Z');
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const run = (runId: string, question: string, daysAgo: number, o: { by?: string; status?: string } = {}) =>
  ({ runId, jobId: `j-${runId}`, requestedBy: o.by ?? 'u1', question, status: o.status ?? 'completed', startedAt: day(daysAgo) });
const ids = (rows: { runId: string }[]) => rows.map((r) => r.runId).sort();

test('同じ質問は、空白・全角と半角・終わりの記号の違いだけを同じとみなす', () => {
  const k = questionKey('交通費の精算のルールは');
  for (const q of ['交通費の精算のルールは？', ' 交通費の 精算のルールは? ', '交通費の精算のルールは。']) assert.equal(questionKey(q), k, q);
  assert.equal(questionKey('ＶＰＮの使い方'), questionKey('vpnの使い方'));
  for (const q of ['交通費の精算のルールを教えて', '出張の交通費の精算のルールは']) assert.notEqual(questionKey(q), k, q);
});

test('30 日を過ぎたものと、同じ人の同じ質問の古い答えを選ぶ', () => {
  const rows = [
    run('new', '交通費の精算のルールは', 1), run('old', '交通費の精算のルールは？', 5), run('older', '交通費の精算のルールは', 20),
    run('other', '夏季休暇は何日', 29), run('expired', '慶弔休暇は何日', 31),
    run('someone', '交通費の精算のルールは', 6, { by: 'u2' }), // ほかの人の答えは消さない
  ];
  assert.deepEqual(ids(qaRunsToPurge(rows, NOW)), ['expired', 'old', 'older']);
  assert.equal(QA_KEEP_MS, 30 * 86_400_000);
});

test('聞き直しの途中と失敗では、前の答えを残す。動いている実行と、質問の文が無いものは巻き込まない', () => {
  for (const status of ['queued', 'running', 'failed', 'cancelled']) {
    assert.deepEqual(qaRunsToPurge([run('again', '休暇', 0, { status }), run('before', '休暇', 3)], NOW), [], status);
  }
  assert.deepEqual(qaRunsToPurge([run('a', '休暇', 0), run('b', '休暇', 1, { status: 'running' })], NOW), []);
  assert.deepEqual(qaRunsToPurge([run('a', '', 0), run('b', '？', 1)], NOW), []);
  // 失敗した聞き直しも、後で答えが出れば消す
  assert.deepEqual(ids(qaRunsToPurge([run('ok', '休暇', 0), run('ng', '休暇', 1, { status: 'failed' }), run('before', '休暇', 3)], NOW)), ['before', 'ng']);
});

test('その会社の、その人の分だけを読んで消し、監査ログには件数だけを残す', async () => {
  const asked: unknown[] = []; const purged: string[] = []; const removed: string[] = []; const audits: AuditEvent[] = [];
  const repo = {
    listAskedRuns: async (...a: unknown[]) => { asked.push(a); return [run('new', '休暇', 0), run('old', '休暇', 2)]; },
    purgeRunContents: async (t: string, id: string, job: string) => { purged.push(`${t}/${id}/${job}`); return ['f-1']; },
    appendAudit: async (e: AuditEvent) => { audits.push(e); },
  } as unknown as Repository;
  assert.equal(await tidyQaHistory(repo, { remove: async (_t, id) => { removed.push(id); } }, 't1', { userId: 'u1', now: NOW }), 1);
  assert.deepEqual(asked, [['t1', 'knowledge-qa', 'u1']]);
  assert.deepEqual(purged, ['t1/old/j-old']);
  assert.deepEqual(removed, ['f-1']);
  assert.deepEqual(audits.map((a) => [a.action, a.detail]), [['knowledge.qa.purge', { runs: 1 }]]);
  assert.ok(!JSON.stringify(audits).includes('休暇'), '質問の文を監査ログに残さない');
});
