/**
 * @file AI のための Google のつなぎの口の単体テスト（仕様書 第14.3.6節、ADR-0199）。
 *
 * 管理者だけが準備と切り替えを行えること、答えられるのは本人だけであること、秘密の値を返さないことを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { ApprovalForbiddenError, GOOGLE_AGENT_SCOPES, GoogleAgentSwitchError, GoogleAnswerError } from '@m2office/core';
import type { AppEnv } from '../src/middleware/tenant.js';
import { MAILBOX_AGENT_SCOPES, googleAgentAdminRoute, myGoogleAgentRoute } from '../src/routes/google-agent.js';
import { OAuthStateStore } from '../src/auth/oauth-state.js';

function setup(roles: string[], opts: { available?: boolean; client?: boolean; answer?: () => Promise<unknown> } = {}) {
  const answered: unknown[][] = [];
  const audits: string[] = [];
  const service = {
    available: () => opts.available ?? true,
    status: async () => ({ available: true, state: 'rest' }),
    clientOf: async () => (opts.client === false ? null : { clientId: '1-ai.apps.googleusercontent.com', clientSecret: 'himitsu' }),
    grantOf: async () => ({ googleEmail: 'u@x.example', connectedAt: '2027-01-01', refreshTokenEnc: 'enc-himitsu', missing: ['tasks'] }),
    check: async () => { throw new GoogleAgentSwitchError('先に、あなたの Google で「AI のための許可」を行ってください'); },
    switchTo: async (_t: string, _u: string, to: string) => ({ state: to }),
    disconnect: async () => false,
    fileException: async (_t: string, u: string, filed: boolean) => ({ exception: { filedAt: filed ? 'x' : null, filedBy: u } }),
  };
  const deps = {
    googleAgent: { service }, repo: { appendAudit: async (e: { action: string }) => { audits.push(e.action); } },
    oauth: { redirectUri: 'https://a.example/cb', states: new OAuthStateStore() },
    engine: { answerGoogleQuestion: async (...a: unknown[]) => { answered.push(a); return opts.answer ? opts.answer() : { runId: 'r', denied: false }; } },
  };
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('ctx', { tenant: { id: 't' }, user: { id: 'u', tenantId: 't', email: 'u@x.example', roles, status: 'active' } } as never);
    await next();
  });
  app.route('/admin', googleAgentAdminRoute(deps as never));
  app.route('/me', myGoogleAgentRoute(deps as never));
  const send = (method: string, path: string, body: unknown = {}) => app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { app, send, answered, audits };
}

test('準備と切り替えは管理者だけ。そろっていないときは 409 でわけを返す', async () => {
  const member = setup(['member']);
  for (const [m, p] of [['PUT', '/admin/client'], ['DELETE', '/admin/client'], ['POST', '/admin/check'], ['POST', '/admin/switch'], ['PUT', '/admin/exception']] as const) assert.equal((await member.send(m, p)).status, 403, `${m} ${p}`);
  assert.equal((await member.app.request('/admin')).status, 403);
  const admin = setup(['admin']);
  const r = await admin.send('POST', '/admin/check');
  assert.equal(r.status, 409);
  assert.match((await r.json() as { error: string }).error, /AI のための許可/);
  assert.equal((await admin.send('POST', '/admin/switch', { to: 'other' })).status, 400);
  assert.equal((await admin.send('POST', '/admin/switch', { to: 'mcp' })).status, 200);
  assert.deepEqual(admin.audits, ['connection.google_agent.switch']);
  assert.equal((await admin.send('PUT', '/admin/client', { clientId: 'x', clientSecret: 'y' })).status, 400);
});

test('まだ使えない配備では、登録も許可も受け付けない', async () => {
  const s = setup(['admin'], { available: false });
  assert.equal((await s.send('PUT', '/admin/client', { clientId: '1-a.apps.googleusercontent.com', clientSecret: 'y' })).status, 409);
  assert.equal((await s.send('POST', '/me/connect')).status, 409);
  assert.equal((await (await s.app.request('/me')).json() as { available: boolean }).available, false);
});

test('本人の許可: AI のための範囲だけを求め、今の接続の許可を引き継がない。秘密の値は返さない', async () => {
  const s = setup(['member']);
  const { url } = await (await s.send('POST', '/me/connect')).json() as { url: string };
  const q = new URL(url).searchParams;
  assert.deepEqual(q.get('scope')!.split(' ').filter((x) => x.includes('/auth/')).map((x) => x.split('/auth/')[1]).filter((x) => !x!.startsWith('userinfo')).sort(), [...GOOGLE_AGENT_SCOPES].sort());
  assert.notEqual(q.get('include_granted_scopes'), 'true');
  assert.ok(!url.includes('himitsu'));
  assert.ok(!(await (await s.app.request('/me')).text()).includes('himitsu'));
  assert.equal((await setup(['member'], { client: false }).send('POST', '/me/connect')).status, 409);
});

test('Google の確かめ: ログインしている本人の名前で答える。本人でなければ 403、期限切れなどは 409', async () => {
  const s = setup(['member']);
  assert.equal((await s.send('POST', '/me/answer', { approvalId: 'a', choice: 'ALLOW_ONCE', userId: 'other' })).status, 200);
  assert.deepEqual(s.answered, [['t', 'a', 'u', 'ALLOW_ONCE']], '本文の利用者は使わない');
  assert.equal((await s.send('POST', '/me/answer', { approvalId: 'a' })).status, 400);
  assert.equal((await setup(['approver'], { answer: async () => { throw new ApprovalForbiddenError('a', { approverUserId: 'u-owner', approverRole: [] }); } }).send('POST', '/me/answer', { approvalId: 'a', choice: 'x' })).status, 403);
  assert.equal((await setup(['member'], { answer: async () => { throw new GoogleAnswerError('期限が切れています'); } }).send('POST', '/me/answer', { approvalId: 'a', choice: 'x' })).status, 409);
});

test('届け出の記録は、付けたか取り消したかを監査に残す', async () => {
  const s = setup(['admin']);
  assert.equal((await s.send('PUT', '/admin/exception', { filed: 'yes' })).status, 400);
  assert.equal((await s.send('PUT', '/admin/exception', { filed: true })).status, 200);
  assert.deepEqual(s.audits, ['connection.google_agent.exception']);
});

test('窓口のアカウントには、読むことと送ることの両方の許可を求める', () => {
  assert.deepEqual([...MAILBOX_AGENT_SCOPES].sort(), ['gmail.compose', 'gmail.readonly']);
});
