/**
 * @file 承認の却下の理由の単体テスト（仕様書 第6.2.4.1節）。
 *
 * 承認待ちの一覧に、頼んだ人の名前と、理由を書くと続く業務かを添えること、理由を整えてエンジンに渡すことを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { REJECT_REASON_MAX } from '@m2office/shared';
import type { AppEnv } from '../src/middleware/tenant.js';
import { approvalsRoute } from '../src/routes/approvals.js';

function setup() {
  const decided: unknown[][] = [];
  const pending = (id: string) => ({
    id, runStepId: `s-${id}`, approverRole: ['approver'], approverUserId: null, present: '送ります', decision: null, createdAt: new Date().toISOString(), compartment: '',
  });
  const deps = {
    repo: {
      listPendingApprovals: async () => [pending('mine'), pending('other')],
      getRunStepById: async (_t: string, id: string) => ({ id, runId: id.replace('s-', 'r-'), input: id === 's-mine' ? { conversation: true } : null }),
      getRun: async (_t: string, id: string) => ({ id, jobId: id.replace('r-', 'j-') }),
      getJob: async (_t: string, id: string) => ({ id, agentId: 'a', requestedBy: id === 'j-mine' ? 'u' : 'u-ken', origin: 'menu', startedBy: 'user' }),
      findUserById: async (_t: string, id: string) => (id === 'u-ken' ? { id, displayName: '高橋 健' } : null),
      listUserCompartments: async () => [],
    },
    tenantView: async () => ({ allAgents: [{ id: 'a', name: '日程調整' }] }),
    googleAgent: { store: { openQuestions: async () => [] } },
    engine: { decideApproval: async (...a: unknown[]) => { decided.push(a); return { runId: 'r-other' }; } },
  };
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('ctx', { tenant: { id: 't' }, user: { id: 'u', tenantId: 't', email: 'u@x.example', roles: ['approver'], status: 'active' } } as never);
    await next();
  });
  app.route('/', approvalsRoute(deps as never));
  const decide = (body: unknown) => app.request('/other', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { app, decide, decided };
}

test('承認待ちに、ほかの人の依頼なら名前を、理由で続く業務ならその印を添える', async () => {
  const { items } = await (await setup().app.request('/')).json() as { items: { id: string; requestedBy: string | null; resumable: boolean }[] };
  assert.deepEqual(items.map((i) => [i.id, i.requestedBy, i.resumable]), [['mine', null, true], ['other', '高橋 健', false]]);
});

test('却下の理由は、前後の空白を取って渡す。空白だけなら書かなかったものとし、長すぎれば断る', async () => {
  const s = setup();
  const comments = () => s.decided.map((a) => a[4]);
  for (const comment of [' 共有先が違います\n', '  \n', null, undefined, 5]) assert.equal((await s.decide({ decision: 'rejected', comment })).status, 200);
  assert.deepEqual(comments(), ['共有先が違います', null, null, null, null]);
  const long = await s.decide({ decision: 'rejected', comment: 'あ'.repeat(REJECT_REASON_MAX + 1) });
  assert.equal(long.status, 400);
  assert.match((await long.json() as { error: string }).error, /2000 文字まで/);
  assert.equal(s.decided.length, 5, '断ったものは、エンジンに渡さない');
});
