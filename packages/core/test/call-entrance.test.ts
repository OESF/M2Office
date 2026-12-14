/**
 * @file 外からの呼び出しの入口の単体テスト（仕様書 第54.5.6節）。
 *
 * - 入口の宣言（`"kind": "call"`）を読み、同じ名前を重ねない
 * - URL は管理者だけが作る・作り直す・消す。外した拡張機能の URL は消す
 * - 呼び出しは、入れた人の権限で業務を始め（起点は外からの呼び出し）、受付の番号だけを返す
 * - 二重の呼び出し（Idempotency-Key・eventId）は始めない。上限は 429、使えないときは 503 で、管理者に一度知らせる
 * - 中身は JSON・フォームの形・文で渡し、大きすぎるものは切る
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type Job, type Run, type User } from '@m2office/shared';
import {
  BUILTIN_TOOLS, CALL_DAILY_LIMIT, CALL_MATERIAL_MAX, CALL_PER_MINUTE, CallEntrance, MemoryCallEntranceStore, ToolRegistry,
  callBodyOf, callWindowsOf, loadExtensionFiles, readTriggers,
  type ExtensionEntry, type ExtensionPackage,
} from '../src/index.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const enc = (s: string) => new TextEncoder().encode(s);

function callPkg(extra: Record<string, unknown> = {}): ExtensionPackage {
  const skill = `---\nname: orders\ndescription: ネットショップの注文を記録する\nallowed-tools: tasks.list\nmetadata:\n  m2office-id: skill.orders\n---\n# 注文\n届いた注文を記録する。\n`;
  const res = loadExtensionFiles(new Map([['SKILL.md', enc(skill)], ['triggers/order.json', enc(JSON.stringify({ kind: 'call', name: 'ネットショップの注文', ...extra }))]]), registry);
  assert.deepEqual(res.problems, []);
  return res.pkg!;
}

const entryOf = (pkg: ExtensionPackage, active = true): ExtensionEntry => ({
  pkg, origin: 'private', needsReconsent: false, unmet: [], active,
  installed: { tenantId: 't', extensionId: pkg.manifest.id, version: pkg.manifest.version, consentedPermissions: { tools: [], max_risk_level: 'read' }, installedBy: 'u-admin', installedAt: '2026-12-01T00:00:00.000Z', enabled: active },
});

function setup(opts: { active?: boolean; pkg?: ExtensionPackage } = {}) {
  const pkg = opts.pkg ?? callPkg();
  const def = pkg.agents[0]!;
  let entries: ExtensionEntry[] = [entryOf(pkg, opts.active ?? true)];
  const users: User[] = [
    { id: 'u-tanaka', tenantId: 't', email: 'tanaka@corp.example', displayName: '田中', roles: ['member'], status: 'active' } as User,
    { id: 'u-admin', tenantId: 't', email: 'admin@corp.example', displayName: '管理者', roles: ['admin'], status: 'active' } as User,
  ];
  const jobs: Job[] = [];
  const runs: Run[] = [];
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  const notifications: { userId: string; title: string }[] = [];
  const settings = structuredClone(DEFAULT_TENANT_SETTINGS);
  const repo = {
    findTenantById: async () => ({ id: 't', name: '見本の店', status: 'active' }),
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    listUserGroupIds: async () => [],
    listUserCompartments: async () => [],
    createJob: async (j: Job) => { jobs.push(j); },
    createRun: async (r: Run) => { runs.push(r); },
    appendAudit: async (a: { action: string; detail: Record<string, unknown> }) => { audits.push(a); },
    listNotifications: async (_t: string, userId: string) => notifications.filter((n) => n.userId === userId),
    createNotification: async (n: { userId: string; title: string }) => { notifications.push(n); },
  };
  const store = new MemoryCallEntranceStore();
  const entrance = new CallEntrance({
    store, repo: repo as never, entries: async () => entries,
    checks: { repo: repo as never, resolveDefinition: (id) => (id === def.id ? def : undefined), isAvailable: async () => opts.active ?? true },
    appUrl: async () => 'https://t.example.test',
  });
  return { entrance, store, jobs, audits, notifications, removeExtension: () => { entries = []; } };
}

const admin = { userId: 'u-admin', admin: true };
const t0 = new Date('2026-12-14T03:00:00.000Z');
const at = (s: number) => new Date(t0.getTime() + s * 1000);
const json = (o: unknown, idempotencyKey?: string) => ({ contentType: 'application/json', body: JSON.stringify(o), ...(idempotencyKey ? { idempotencyKey } : {}) });

async function withUrl(s: ReturnType<typeof setup>): Promise<string> {
  const r = await s.entrance.createUrl('t', admin, 'ネットショップの注文', t0);
  assert.equal(r.ok, true);
  return (r as { url: string }).url.split('/').at(-1)!;
}

test('入口の宣言（kind call）を読み、同じ名前を重ねない', () => {
  const files = (o: Record<string, object>) => new Map(Object.entries(o).map(([k, v]) => [k, JSON.stringify(v)]));
  const ok = readTriggers(files({ 'triggers/o.json': { kind: 'call', name: '注文', request: '届いた注文を台帳に足す' } }), 'skill.x', ['x']);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.triggers, [{ key: 'o', name: '注文', kind: 'call', agent: 'skill.x:x', request: '届いた注文を台帳に足す' }]);
  const bad = readTriggers(files({ 'triggers/a.json': { kind: 'call', name: '注文' }, 'triggers/b.json': { kind: 'call', name: '注文' }, 'triggers/c.json': { kind: 'call', name: 'c', request: 'x'.repeat(501) } }), 'skill.x', ['x']);
  assert.ok(bad.problems.some((p) => p.includes('ほかの外からの呼び出し')));
  assert.ok(bad.problems.some((p) => p.includes('500 字まで')));
  assert.deepEqual(bad.triggers.map((t) => t.key), ['a']);
  assert.equal(callWindowsOf([entryOf(callPkg())])[0]!.name, 'ネットショップの注文');
});

test('URL は管理者だけが作る・作り直す・消す。外した拡張機能の URL は消す', async () => {
  const s = setup();
  assert.equal((await s.entrance.createUrl('t', { userId: 'u-tanaka', admin: false }, '注文', t0)).ok, false);
  const r = await s.entrance.createUrl('t', admin, '注文', t0) as { ok: true; url: string; already: boolean };
  assert.match(r.url, /^https:\/\/t\.example\.test\/v1\/hooks\/calls\/[A-Za-z0-9_-]{32}$/);
  assert.equal(r.already, false);
  assert.deepEqual(await s.entrance.createUrl('t', admin, '注文', t0), { ok: true, name: 'ネットショップの注文', url: r.url, already: true }, 'もうあればいまの URL');
  const renewed = await s.entrance.renewUrl('t', admin, '注文', t0) as { url: string };
  assert.notEqual(renewed.url, r.url);
  assert.equal((await s.entrance.take(r.url.split('/').at(-1)!, json({}), at(1))).status, 404, '前の URL は使えない');
  assert.ok(['call_entrance.create', 'call_entrance.renew'].every((a) => s.audits.some((x) => x.action === a)));
  assert.equal((await s.entrance.stopUrl('t', admin, '注文')).ok, true);
  assert.equal((await s.entrance.take(renewed.url.split('/').at(-1)!, json({}), at(1))).status, 404);
  // 外した拡張機能の URL は消す
  const key = await withUrl(s);
  s.removeExtension();
  assert.equal((await s.entrance.take(key, json({}), at(1))).status, 404);
  assert.deepEqual(await s.store.urls('t'), []);
});

test('呼び出しは入れた人の権限で業務を始め、受付の番号だけを返す', async () => {
  const s = setup({ pkg: callPkg({ request: '届いた注文を台帳に足す' }) });
  const key = await withUrl(s);
  const r = await s.entrance.take(key, json({ order: 'A-100', items: [{ sku: 'X', qty: 2 }] }), at(1));
  assert.equal(r.status, 202);
  assert.equal(r.body['accepted'], true);
  assert.equal(typeof r.body['id'], 'string');
  assert.deepEqual(Object.keys(r.body).sort(), ['accepted', 'id'], '業務の結果は返さない');
  assert.equal(s.jobs.length, 1);
  const job = s.jobs[0]!;
  assert.equal(job.origin, 'call');
  assert.equal(job.requestedBy, 'u-admin');
  assert.equal(job.input['request'], '届いた注文を台帳に足す');
  const call = job.input['call'] as { kind: string; body: { order: string }; truncated: boolean };
  assert.equal(call.kind, 'json');
  assert.equal(call.body.order, 'A-100');
  assert.ok(s.audits.some((a) => a.action === 'call_entrance.start'));
  assert.equal((await s.entrance.take(key, { contentType: 'application/json', body: '{broken' }, at(2))).status, 400);
});

test('二重の呼び出しは始めず、前と同じ受付の番号を返す', async () => {
  const s = setup();
  const key = await withUrl(s);
  const first = await s.entrance.take(key, json({ eventId: 'ev-1' }), at(1));
  const again = await s.entrance.take(key, json({ eventId: 'ev-1' }), at(60));
  assert.equal(again.status, 202);
  assert.equal(again.body['id'], first.body['id']);
  assert.equal(again.body['duplicate'], true);
  const byHeader = await s.entrance.take(key, json({ a: 1 }, 'idem-9'), at(2));
  assert.equal((await s.entrance.take(key, json({ a: 2 }, 'idem-9'), at(3))).body['id'], byHeader.body['id']);
  assert.equal(s.jobs.length, 2);
  // 7 日を過ぎたら別の呼び出しとして受ける
  await s.entrance.take(key, json({ eventId: 'ev-1' }), at(8 * 86_400));
  assert.equal(s.jobs.length, 3);
});

test('上限は 429、使えないときは 503 で、管理者に一度知らせる', async () => {
  const s = setup();
  const key = await withUrl(s);
  for (let i = 0; i < CALL_PER_MINUTE; i++) assert.equal((await s.entrance.take(key, json({ i }), at(1))).status, 202);
  const over = await s.entrance.take(key, json({ i: 99 }), at(2));
  assert.equal(over.status, 429);
  assert.equal(over.retryAfter, 60);
  await s.entrance.take(key, json({ i: 100 }), at(3));
  assert.equal(s.notifications.filter((n) => n.title.startsWith('外からの呼び出し「ネットショップの注文」を止めています')).length, 1);
  // 1 日の上限
  const d = setup();
  const dkey = await withUrl(d);
  for (let i = 0; i < CALL_DAILY_LIMIT; i++) {
    await d.store.addLog({ id: `x${i}`, tenantId: 't', extensionId: 'skill.orders', key: 'order', outcome: 'started', reason: '', runId: null, dedupe: null, createdAt: at(-3600).toISOString() });
  }
  const daily = await d.entrance.take(dkey, json({}), at(1));
  assert.equal(daily.status, 429);
  assert.ok((daily.retryAfter ?? 0) > 3600, '次の日まで待ってもらう');
  // 拡張機能を切った
  const off = setup({ active: false });
  await off.store.saveUrl({ tenantId: 't', extensionId: 'skill.orders', key: 'order', callKey: 'k'.repeat(32), createdBy: 'u-admin', createdAt: t0.toISOString() });
  const r = await off.entrance.take('k'.repeat(32), json({}), at(1));
  assert.equal(r.status, 503);
  assert.equal(off.jobs.length, 0);
  assert.ok(off.notifications.some((n) => n.title.startsWith('外からの呼び出し「ネットショップの注文」で業務を始められません')));
  assert.equal((await off.entrance.take('short', json({}), at(1))).status, 404);
});

test('中身は JSON・フォームの形・文で渡し、大きすぎるものは切る。URL の無い入口を一度知らせる', async () => {
  assert.deepEqual(callBodyOf({ contentType: 'application/x-www-form-urlencoded', body: 'a=1&b=2&a=3' }), { kind: 'form', value: { a: '1, 3', b: '2' }, truncated: false });
  assert.deepEqual(callBodyOf({ contentType: 'text/plain', body: 'hello' }), { kind: 'text', value: 'hello', truncated: false });
  const big = callBodyOf({ contentType: 'application/json', body: JSON.stringify({ x: 'y'.repeat(CALL_MATERIAL_MAX) }) })!;
  assert.equal(big.truncated, true);
  assert.equal((big.value as string).length, CALL_MATERIAL_MAX);
  const s = setup();
  await s.entrance.review('t', t0);
  await s.entrance.review('t', t0);
  assert.equal(s.notifications.filter((n) => n.title === '外からの呼び出し「ネットショップの注文」の URL を作ってください').length, 1);
  const log = await s.entrance.recentLog('t', admin, t0);
  assert.deepEqual(log?.counts, { started: 0, duplicate: 0, refused: 0, limit: 0 });
  assert.equal(await s.entrance.recentLog('t', { userId: 'u-tanaka', admin: false }, t0), null);
});
