/**
 * @file Chat の窓口の入口の単体テスト（仕様書 第54.5.4節）。
 *
 * - 入口の宣言（`"kind": "chat"`）を読み、同じ名前の窓口を重ねない
 * - 結びつけは管理者だけで、頼んだ人が直近に言及したスペースを結びつける（名前で探さない）。1 つのスペースに 1 つの窓口
 * - 結びつけたスペースの言及は、送った人の権限で窓口の業務を始める（起点は Chat）。結びつけていなければ秘書に回す
 * - 拡張機能が使えなければ始めずに理由を返す。外した拡張機能の結びつけは消す
 * - 結びつけていない窓口を、管理者に一度だけ知らせる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type Job, type Run, type User } from '@m2office/shared';
import {
  BUILTIN_TOOLS, CHAT_BIND_WINDOW_MINUTES, ChatEntrance, MemoryChatEntranceStore, ToolRegistry, chatWindowsOf, loadExtensionFiles, readTriggers,
  type ExtensionEntry, type ExtensionPackage,
} from '../src/index.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const enc = (s: string) => new TextEncoder().encode(s);
const SPACE_A = 'spaces/AAAA';
const SPACE_B = 'spaces/BBBB';

/** Chat の窓口を 1 つ持つ拡張機能。 */
function chatPkg(id: string, name: string): ExtensionPackage {
  const skill = `---\nname: ${id}\ndescription: 経費を記録する\nallowed-tools: tasks.list\nmetadata:\n  m2office-id: skill.${id}\n---\n# 経費\n頼まれた経費を記録する。\n`;
  const res = loadExtensionFiles(new Map([['SKILL.md', enc(skill)], ['triggers/space.json', enc(JSON.stringify({ kind: 'chat', name }))]]), registry);
  assert.deepEqual(res.problems, []);
  return res.pkg!;
}

const entryOf = (pkg: ExtensionPackage, active = true): ExtensionEntry => ({
  pkg, origin: 'private', needsReconsent: false, unmet: [], active,
  installed: { tenantId: 't', extensionId: pkg.manifest.id, version: pkg.manifest.version, consentedPermissions: { tools: [], max_risk_level: 'read' }, installedBy: 'u-admin', installedAt: '2026-12-01T00:00:00.000Z', enabled: active },
});

/** 窓口の入口と、記憶の置き場。 */
function setup(opts: { active?: boolean } = {}) {
  const pkg = chatPkg('expense', '経費');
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
  const store = new MemoryChatEntranceStore();
  const entrance = new ChatEntrance({
    store, repo: repo as never, entries: async () => entries,
    checks: { repo: repo as never, resolveDefinition: (id) => (id === def.id ? def : undefined), isAvailable: async () => opts.active ?? true },
  });
  return { entrance, store, jobs, audits, notifications, def, removeExtension: () => { entries = []; } };
}

const admin = { userId: 'u-admin', admin: true };
const now = new Date('2026-12-14T03:00:00.000Z');

test('入口の宣言（kind chat）を読み、同じ名前の窓口を重ねない', () => {
  const files = (o: Record<string, object>) => new Map(Object.entries(o).map(([k, v]) => [k, JSON.stringify(v)]));
  const ok = readTriggers(files({ 'triggers/space.json': { kind: 'chat', name: '経費' } }), 'skill.x', ['x']);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.triggers, [{ key: 'space', name: '経費', kind: 'chat', agent: 'skill.x:x' }]);
  const bad = readTriggers(files({ 'triggers/a.json': { kind: 'chat', name: '経費' }, 'triggers/b.json': { kind: 'chat', name: '経費' }, 'triggers/c.json': { kind: 'slack', name: 'c' } }), 'skill.x', ['x']);
  assert.ok(bad.problems.some((p) => p.includes('ほかの Chat の窓口')));
  assert.ok(bad.problems.some((p) => p.includes('chat（Chat の窓口）')));
  assert.deepEqual(bad.triggers.map((t) => t.key), ['a']);
  assert.equal(chatWindowsOf([entryOf(chatPkg('expense', '経費'))])[0]!.name, '経費');
});

test('結びつけは管理者だけで、頼んだ人が直近に言及したスペースを結びつける。1 つのスペースに 1 つの窓口', async () => {
  const s = setup();
  assert.equal((await s.entrance.bind('t', { userId: 'u-tanaka', admin: false }, '経費', now)).ok, false, '管理者でなければ断る');
  const noMention = await s.entrance.bind('t', admin, '経費', now);
  assert.equal(noMention.ok, false);
  assert.match((noMention as { reason: string }).reason, /スペースで、Chat アプリに言及して/, '画面からは結びつけない');
  await s.entrance.noteMention('t', 'u-admin', SPACE_A, new Date(now.getTime() - (CHAT_BIND_WINDOW_MINUTES + 1) * 60_000));
  assert.equal((await s.entrance.bind('t', admin, '経費', now)).ok, false, '古い言及の場所は使わない');
  await s.entrance.noteMention('t', 'u-admin', SPACE_A, new Date(now.getTime() - 60_000));
  assert.deepEqual(await s.entrance.bind('t', admin, '経費', now), { ok: true, window: '経費', space: SPACE_A, already: false });
  assert.deepEqual(await s.entrance.bind('t', admin, '経費', now), { ok: true, window: '経費', space: SPACE_A, already: true });
  assert.equal((await s.entrance.bind('t', admin, '交通費', now)).ok, false, '無い窓口は断る');
  // 別のスペースにも結びつけられる
  await s.entrance.noteMention('t', 'u-admin', SPACE_B, now);
  assert.equal((await s.entrance.bind('t', admin, '経費', now)).ok, true);
  assert.deepEqual((await s.entrance.windows('t'))[0]!.spaces.sort(), [SPACE_A, SPACE_B]);
  assert.ok(s.audits.some((a) => a.action === 'chat_entrance.bind'));
  // 外すと、その窓口のすべてのスペースから外れる
  assert.deepEqual(await s.entrance.unbind('t', admin, '経費', now), { ok: true, window: '経費', removed: 2 });
  assert.deepEqual((await s.entrance.windows('t'))[0]!.spaces, []);
  assert.equal((await s.entrance.unbind('t', { userId: 'u-tanaka', admin: false }, '経費', now)).ok, false);
});

test('結びつけたスペースの言及は、送った人の権限で窓口の業務を始める。結びつけていなければ秘書に回す', async () => {
  const s = setup();
  assert.equal(await s.entrance.take('t', { space: SPACE_A, text: 'タクシー代 2,300 円', messageName: `${SPACE_A}/messages/1` }, { id: 'u-tanaka' }, now), null);
  await s.entrance.noteMention('t', 'u-admin', SPACE_A, now);
  await s.entrance.bind('t', admin, '経費', now);
  const r = await s.entrance.take('t', { space: SPACE_A, text: 'タクシー代 2,300 円', messageName: `${SPACE_A}/messages/2` }, { id: 'u-tanaka' }, now);
  assert.ok(r?.runId);
  assert.match(r!.text, /「経費」で受け付けました/);
  assert.equal(s.jobs.length, 1);
  assert.equal(s.jobs[0]!.origin, 'chat');
  assert.equal(s.jobs[0]!.requestedBy, 'u-tanaka', '送った人の権限で動く');
  assert.deepEqual(s.jobs[0]!.input, { request: 'タクシー代 2,300 円' });
  assert.ok(s.audits.some((a) => a.action === 'chat_entrance.start' && a.detail['space'] === SPACE_A));
  // 文が空なら始めない
  const empty = await s.entrance.take('t', { space: SPACE_A, text: '  ', messageName: `${SPACE_A}/messages/3` }, { id: 'u-tanaka' }, now);
  assert.equal(empty?.runId, null);
  assert.equal(s.jobs.length, 1);
});

test('拡張機能が使えなければ始めずに理由を返し、外した拡張機能の結びつけは消して秘書に戻す', async () => {
  const off = setup({ active: false });
  await off.entrance.noteMention('t', 'u-admin', SPACE_A, now);
  await off.entrance.bind('t', admin, '経費', now);
  const r = await off.entrance.take('t', { space: SPACE_A, text: '交通費', messageName: `${SPACE_A}/messages/1` }, { id: 'u-tanaka' }, now);
  assert.equal(r?.runId, null);
  assert.match(r!.text, /いま使えません/);
  assert.equal(off.jobs.length, 0);
  const gone = setup();
  await gone.entrance.noteMention('t', 'u-admin', SPACE_A, now);
  await gone.entrance.bind('t', admin, '経費', now);
  gone.removeExtension();
  assert.equal(await gone.entrance.take('t', { space: SPACE_A, text: '交通費', messageName: `${SPACE_A}/messages/2` }, { id: 'u-tanaka' }, now), null);
  assert.deepEqual(await gone.store.bindings('t'), [], '結びつけも消す');
});

test('結びつけていない窓口を、管理者に一度だけ知らせる', async () => {
  const s = setup();
  await s.entrance.review('t', now);
  await s.entrance.review('t', now);
  const told = s.notifications.filter((n) => n.title.includes('Chat の窓口「経費」'));
  assert.deepEqual(told.map((n) => n.userId), ['u-admin']);
  // 結びつけた後は知らせない
  const t2 = setup();
  await t2.entrance.noteMention('t', 'u-admin', SPACE_A, now);
  await t2.entrance.bind('t', admin, '経費', now);
  await t2.entrance.review('t', now);
  assert.equal(t2.notifications.length, 0);
});
