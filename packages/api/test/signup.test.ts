/**
 * @file 申し込みの口（仕様書 第23.3.1節）の確かめ。signup. のホストだけで受けること、個人のアカウントを断ること、
 * 受付を閉じている間と、受け付ける会社の数の上限に達した後は作らないこと、1 ドメインに 1 社を見る。
 * 長く使われない会社の片付けの知らせ（第23.3節）も見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemoChallenge, IDLE_NOTICE, idleWatchTick, silentLogger, type SignupStore, type SignupStatus } from '@m2office/core';
import { createHash } from 'node:crypto';
import { companyUrl, isSignupHost, signupApp, type SignupConfig } from '../src/signup/app.js';

const SECRET = 'secret-for-test';
const HOST = 'signup.example.jp';

function fakeStore(over: Partial<SignupStatus> = {}) {
  const calls: Record<string, unknown[]> = { provision: [] };
  const taken = new Set(['taken']);
  const domains = new Map<string, string>();
  let refuse: string | null = null;
  const store = {
    status: async () => ({ open: true, full: false, termsVersion: 'v1', ...over }),
    subdomainFree: async (s: string) => !taken.has(s),
    domainTenant: async (d: string) => domains.get(d) ?? null,
    provision: async (v: unknown) => {
      if (refuse) throw new Error(refuse);
      calls['provision']!.push(v);
      return 't-new';
    },
  } as unknown as SignupStore;
  return { store, calls, domains, refuseWith: (code: string) => { refuse = code; } };
}

function make(s: ReturnType<typeof fakeStore>, config: Partial<SignupConfig> = {}) {
  return signupApp({ store: s.store, log: silentLogger, config: { login: null, devLogin: true, cookieSecure: false, secret: SECRET, ...config } });
}

const send = (path: string, body: unknown, cookie?: string, host = HOST) => new Request(`http://${host}${path}`, {
  method: 'POST', headers: { host, origin: `https://${host}`, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
});

async function login(app: ReturnType<typeof make>, email = 'kanri@acme.example'): Promise<string> {
  const res = await app.fetch(send('/v1/signup/auth/dev-login', { email }));
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

/** ロボットよけの問題を解く。 */
function solved() {
  const c = createDemoChallenge(SECRET, Date.now(), 50) as { challenge: string; salt: string };
  for (let n = 0; n <= 50; n++) {
    if (createHash('sha256').update(`${c.salt}${n}`).digest('hex') === c.challenge) return { ...c, number: n };
  }
  throw new Error('解けませんでした');
}

const form = (over: Record<string, unknown> = {}) => ({ subdomain: 'acme', name: 'アクメ', termsVersion: 'v1', challenge: solved(), ...over });

test('名前が signup. で始まる要求だけを受ける', async () => {
  const app = make(fakeStore());
  assert.equal(isSignupHost('signup.example.jp'), true);
  assert.equal(isSignupHost('acme.example.jp'), false);
  assert.equal((await app.fetch(new Request('http://acme.example.jp/v1/signup/status', { headers: { host: 'acme.example.jp' } }))).status, 404);
  assert.equal((await app.fetch(new Request(`http://${HOST}/v1/signup/status`, { headers: { host: HOST } }))).status, 200);
});

test('書き換える要求は同じ所のページからだけ受ける', async () => {
  const app = make(fakeStore());
  const res = await app.fetch(new Request(`http://${HOST}/v1/signup/auth/dev-login`, { method: 'POST', headers: { host: HOST, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"email":"a@acme.example"}' }));
  assert.equal(res.status, 403);
});

test('個人のアカウントは断り、ログインしていなければ作らない', async () => {
  const s = fakeStore();
  const app = make(s);
  assert.equal((await app.fetch(send('/v1/signup/auth/dev-login', { email: 'someone@gmail.com' }))).status, 400);
  assert.equal((await app.fetch(send('/v1/signup/provision', form()))).status, 401);
  assert.equal(s.calls['provision']!.length, 0);
});

test('入力とロボットよけを確かめて、会社を作る', async () => {
  const s = fakeStore();
  const app = make(s);
  const cookie = await login(app);
  assert.equal((await app.fetch(send('/v1/signup/provision', form({ challenge: { bad: 1 } }), cookie))).status, 400);
  assert.equal((await app.fetch(send('/v1/signup/provision', form({ subdomain: 'ops' }), cookie))).status, 400);
  assert.equal((await app.fetch(send('/v1/signup/provision', form({ termsVersion: 'v0' }), cookie))).status, 409);
  const res = await app.fetch(send('/v1/signup/provision', form(), cookie));
  assert.equal(res.status, 201);
  const body = await res.json() as { url: string };
  assert.match(body.url, /^https:\/\/acme\.example\.jp\/$/);
  assert.deepEqual(s.calls['provision'], [{ subdomain: 'acme', name: 'アクメ', domain: 'acme.example', admin: 'kanri@acme.example', termsVersion: 'v1' }]);
});

test('受付を閉じている間は作らない', async () => {
  const s = fakeStore({ open: false });
  const app = make(s);
  const cookie = await login(app);
  assert.equal((await app.fetch(send('/v1/signup/provision', form(), cookie))).status, 403);
  assert.equal(s.calls['provision']!.length, 0);
});

test('受け付ける会社の数の上限に達したら作らず、止めていることを示す', async () => {
  const s = fakeStore({ open: false, full: true });
  const app = make(s);
  const res = await app.fetch(send('/v1/signup/provision', form(), await login(app)));
  assert.equal(res.status, 403);
  assert.equal((await res.json() as { code: string }).code, 'signup_full');
  assert.equal(s.calls['provision']!.length, 0);
  // 画面を開いた後に、ほかの申し込みで上限に達したとき（データベースが断る）
  const s2 = fakeStore();
  s2.refuseWith('signup_full');
  const app2 = make(s2);
  const res2 = await app2.fetch(send('/v1/signup/provision', form(), await login(app2)));
  assert.equal(res2.status, 403);
  assert.equal((await res2.json() as { code: string }).code, 'signup_full');
});

test('1 つのドメインに 1 社。すでにあれば、その会社のアドレスを示す', async () => {
  const s = fakeStore();
  s.domains.set('acme.example', 'acme-old');
  const app = make(s);
  const res = await app.fetch(send('/v1/signup/provision', form(), await login(app)));
  assert.equal(res.status, 409);
  assert.match((await res.json() as { url: string }).url, /acme-old\.example\.jp/);
  assert.equal(s.calls['provision']!.length, 0);
});

test('同じ送り元から 1 時間に作れる数を抑える', async () => {
  const s = fakeStore();
  const app = make(s);
  const cookie = await login(app);
  for (let i = 0; i < 5; i++) assert.equal((await app.fetch(send('/v1/signup/provision', form(), cookie))).status, 201);
  assert.equal((await app.fetch(send('/v1/signup/provision', form(), cookie))).status, 429);
});

test('サブドメインの空きを確かめる', async () => {
  const app = make(fakeStore());
  const q = async (name: string) => (await app.fetch(new Request(`http://${HOST}/v1/signup/subdomain?name=${name}`, { headers: { host: HOST } }))).json() as Promise<{ available: boolean }>;
  assert.equal((await q('free-name')).available, true);
  assert.equal((await q('taken')).available, false);
  assert.equal((await q('ops')).available, false);
});

test('長く使われない会社: 180 日で管理者に知らせ、知らせに失敗してもほかの会社を続ける', async () => {
  const told: string[] = [];
  const warned: string[] = [];
  const done = await idleWatchTick({
    store: { idle: async () => [{ tenantId: 't-a', action: 'notice' }, { tenantId: 't-b', action: 'notice' }, { tenantId: 't-c', action: 'cancelled' }] },
    notifyAdmins: async (tenantId, title) => {
      if (tenantId === 't-a') throw new Error('届かない');
      told.push(`${tenantId}:${title}`);
    },
    log: { warn: (m) => { warned.push(m); } },
  });
  assert.equal(done.length, 3);
  assert.deepEqual(told, [`t-b:${IDLE_NOTICE.title}`]);
  assert.equal(warned.length, 1);
});

test('オリジンの作り方', () => {
  assert.equal(companyUrl('https://signup.example.jp', 'acme'), 'https://acme.example.jp/');
});
