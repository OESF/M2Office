/**
 * @file 受付の知らせを Slack に送る口（仕様書 第56.31.1節）の単体テスト。手元の偽の Slack に向けて呼ぶ。
 *
 * 鍵と権限の確かめ、来訪者の名乗りを Slack の呼び出しとして働かせないこと、Slack に居ない人、鍵が使えなくなったときの印と知らせ、
 * Google Chat と別々に送ること（片方の失敗で止めない・済んだ方に送り直さない）、本人が切っていれば送らないこと、
 * 会社の受付係の絵を見回りで消さないことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { DEFAULT_USER_SETTINGS, type Notification, type UserSettings } from '@m2office/shared';
import {
  MockNotificationSender, NotificationDelivery, PostgresRepository, SecretBox, SlackApiClient, SlackReceptionNotifier, SlackUnavailableError,
  applyNotifyPreference, notifyPreferenceRequest, slackNotificationText, type NotificationEnvelope, type Repository, type TenantCredential,
} from '../src/index.js';
import { dbTest } from './db.js';

/** 架空の鍵。本物の鍵の見張り（publish:check）に掛からないよう、頭を分けて書く */
const key = (head: string, rest: string) => `xox${head}-${rest}`;
const TOKEN = key('b', '000000000000-test');
const ALL = 'chat:write,im:write,users:read,users:read.email';
const NOW = new Date('2026-12-21T01:00:00Z');

/** 偽の Slack。`fail` に入れた口は、その答えを返す（`http` があれば HTTP の番号も）。 */
async function fakeSlack() {
  const state = { scopes: ALL as string | null, fail: {} as Record<string, { error: string; http?: number; needed?: string }>, calls: [] as string[], posts: [] as Record<string, string>[], urls: [] as string[] };
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const ch of req) raw += ch;
    const method = req.url!.slice(1);
    const args = Object.fromEntries(new URLSearchParams(raw));
    state.calls.push(method);
    state.urls.push(req.url!);
    const send = (v: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', ...(state.scopes === null ? {} : { 'x-oauth-scopes': state.scopes }) }); res.end(JSON.stringify(v)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send({ ok: false, error: 'invalid_auth' });
    const f = state.fail[method];
    if (f) return send({ ok: false, error: f.error, ...(f.needed ? { needed: f.needed } : {}) }, f.http ?? 200);
    if (method === 'auth.test') return send({ ok: true, team: '見本商事', user: 'm2office' });
    if (method === 'users.lookupByEmail') return args['email'] === 'u1@example.jp' ? send({ ok: true, user: { id: 'U0001' } }) : send({ ok: false, error: 'users_not_found' });
    if (method === 'conversations.open') return send({ ok: true, channel: { id: `D${args['users']!.slice(1)}` } });
    if (method === 'chat.postMessage') { state.posts.push(args); return send({ ok: true }); }
    send({ ok: false, error: 'unknown_method' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { state, base, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

/** 会社 1 つ分の置き場と、つなぎ。 */
function setup(base: string, mock = false) {
  const box = new SecretBox('テストの鍵');
  let cred: TenantCredential | null = null;
  const notes: Notification[] = [];
  const marks: { id: string; at: string | null; note: string }[] = [];
  const audits: { action: string; detail?: Record<string, unknown> }[] = [];
  const user: UserSettings = structuredClone(DEFAULT_USER_SETTINGS);
  const people = [
    { id: 'boss', email: 'boss@example.jp', roles: ['admin'], status: 'active' }, { id: 'u1', email: 'u1@example.jp', roles: ['member'], status: 'active' },
    { id: 'gone', email: 'gone@example.jp', roles: ['admin'], status: 'disabled' },
  ];
  const repo = {
    getTenantCredential: async (t: string, kind: string) => (t === 't1' && kind === 'slack' ? cred : null),
    saveTenantCredential: async (c: TenantCredential) => { cred = c; },
    deleteTenantCredential: async () => { const had = !!cred; cred = null; return had; },
    listUsers: async () => people, findUserById: async (_t: string, id: string) => people.find((p) => p.id === id) ?? null,
    createNotification: async (n: Notification) => { notes.push(n); },
    listTenantIds: async () => ['t1'], findTenantById: async () => ({ id: 't1', status: 'active' }),
    listUndeliveredNotifications: async () => notes.filter((n) => n.kind === 'reception' && !n.deliveredAt),
    getUserSettings: async () => user,
    markNotificationDelivered: async (_t: string, id: string, at: string | null, note: string) => { marks.push({ id, at, note }); notes.find((n) => n.id === id)!.deliveredAt = at; },
    appendAudit: async (e: { action: string }) => { audits.push(e); },
  } as unknown as Repository;
  const slack = new SlackReceptionNotifier({ repo, box, sourceFor: () => (mock ? 'mock' : 'google'), clientFor: (t) => new SlackApiClient(t, base) });
  const note = (id: string, title = '受付: 株式会社ベータ 山田様がお見えです（14:00 のお約束）'): void => {
    notes.push({ id, tenantId: 't1', userId: 'u1', kind: 'reception', title, body: '用件は載せない', runId: null, readAt: null, createdAt: NOW.toISOString(), deliveredAt: null, deliveryNote: null } as Notification);
  };
  return { repo, box, slack, notes, marks, audits, user, note, cred: () => cred };
}

const ENV: NotificationEnvelope = { tenantId: 't1', userId: 'u1', email: 'u1@example.jp', kindLabel: '受付', title: '受付: 山田様がお見えです', link: 'https://a.example/reception/checkins/c1' };
const who = { tenantId: 't1', userId: 'boss' };

test('つなぐ: 形の違う鍵は Slack に送らずに断り、権限が足りなければ名前を出し、使える鍵だけを暗号にして預かる', async () => {
  const s = await fakeSlack();
  try {
    const t = setup(s.base);
    for (const bad of ['', key('p', '000000000000-test'), `xoxe.${key('b', '1-000000000000')}`, `${TOKEN} x`]) assert.match(((await t.slack.connect(who, bad)) as { error: string }).error, /xoxb-/, bad);
    assert.equal(s.state.calls.length, 0);
    assert.match(((await t.slack.connect(who, key('b', '000000000000-other'))) as { error: string }).error, /認められません/);
    s.state.scopes = 'chat:write,users:read';
    assert.match(((await t.slack.connect(who, TOKEN)) as { error: string }).error, /im:write・users:read\.email/);
    assert.equal(t.cred(), null, '断った鍵は残さない');
    s.state.scopes = ALL;
    const r = await t.slack.connect(who, ` ${TOKEN}\n`);
    assert.ok('status' in r && r.status.connected && r.status.team === '見本商事' && r.status.problem === null);
    assert.ok(!JSON.stringify(t.cred()).includes(TOKEN), '鍵は暗号にして持つ');
    assert.ok(!JSON.stringify(await t.slack.status('t1')).includes('xoxb'), '様子に鍵を入れない');
    assert.equal((await t.slack.status('t2')).connected, false, 'ほかの会社には見えない');
    assert.equal(await t.slack.disconnect('t1'), true);
    assert.equal(await t.slack.send(ENV), 'off');
  } finally { await s.close(); }
});

test('送る文: 来訪者の名乗りの記号は、Slack の呼び出しやリンクとして働かせない', () => {
  const text = slackNotificationText({ kindLabel: '受付', title: '受付: <!channel> A&B <https://evil.example|押す>\n様', link: 'https://a.example/x?a=1&b=2' });
  assert.equal(text, '【受付】受付: &lt;!channel&gt; A&amp;B &lt;https://evil.example|押す&gt; 様\n<https://a.example/x?a=1&amp;b=2|画面で開く>');
});

test('送る: メールアドレスから本人を引いて個別メッセージに送り、2 度目からは場所を引き直さない。居ない人には送らない', async () => {
  const s = await fakeSlack();
  try {
    const t = setup(s.base);
    await t.slack.connect(who, TOKEN);
    s.state.calls.length = 0;
    assert.equal(await t.slack.send(ENV), 'sent');
    assert.equal(await t.slack.send(ENV), 'sent');
    assert.deepEqual(s.state.calls, ['users.lookupByEmail', 'conversations.open', 'chat.postMessage', 'chat.postMessage']);
    assert.deepEqual([s.state.posts[0]!['channel'], s.state.posts[0]!['unfurl_links'], s.state.posts[0]!['unfurl_media']], ['D0001', 'false', 'false']);
    assert.ok(s.state.urls.every((u) => !u.includes('@') && !u.includes('?')), 'アドレスや文を URL に入れない');
    assert.equal(await t.slack.send({ ...ENV, userId: 'u2', email: 'nobody@example.jp' }), 'nobody');
    // 覚えた場所に送れなくなったら、引き直す
    s.state.fail['chat.postMessage'] = { error: 'channel_not_found' };
    await assert.rejects(t.slack.send(ENV), (e: unknown) => e instanceof SlackUnavailableError && e.kind === 'person');
    assert.deepEqual(s.state.calls.slice(-4), ['chat.postMessage', 'users.lookupByEmail', 'conversations.open', 'chat.postMessage']);
  } finally { await s.close(); }
});

test('鍵が使えなくなったら、わけを残して働いている管理者に 1 度だけ知らせる。また送れたら消す', async () => {
  const s = await fakeSlack();
  try {
    const t = setup(s.base);
    await t.slack.connect(who, TOKEN);
    s.state.fail['users.lookupByEmail'] = { error: 'token_revoked' };
    for (let i = 0; i < 2; i++) await assert.rejects(t.slack.send(ENV), (e: unknown) => e instanceof SlackUnavailableError && e.kind === 'key');
    assert.deepEqual(t.notes.map((n) => [n.userId, n.kind]), [['boss', 'service']]);
    assert.match((await t.slack.status('t1')).problem!, /取り消されています/);
    s.state.fail = {};
    assert.equal(await t.slack.send(ENV), 'sent');
    assert.equal((await t.slack.status('t1')).problem, null);
    // 届かない・混んでいるときは、鍵のせいにしない
    s.state.fail['chat.postMessage'] = { error: 'ratelimited', http: 429 };
    await assert.rejects(t.slack.send(ENV), (e: unknown) => e instanceof SlackUnavailableError && e.kind === 'retry');
    assert.equal((await t.slack.status('t1')).problem, null);
  } finally { await s.close(); }
});

test('届ける見回り: Chat と Slack に別々に送り、片方の失敗で止めず、済んだ方には送り直さない', async () => {
  const s = await fakeSlack();
  try {
    const t = setup(s.base);
    await t.slack.connect(who, TOKEN);
    const chat = new MockNotificationSender();
    const delivery = new NotificationDelivery({ repo: t.repo, sender: chat, slack: t.slack, linkFor: () => 'https://a.example' });
    // 両方に届く（本人が Chat の受け取りを入れていなくても、夜でも）
    t.note('n1');
    assert.deepEqual(await delivery.sweep(new Date('2026-12-21T15:00:00Z')), { sent: 1, held: 0 });
    assert.deepEqual([chat.outbox.length, s.state.posts.length, t.marks.at(-1)!.note], [1, 1, 'chat・slack']);
    assert.deepEqual(t.audits.at(-1)!.detail!['channels'], ['chat', 'slack']);
    assert.ok(!s.state.posts[0]!['text']!.includes('用件'), '本文は載せない');
    // Slack が混んでいれば、Slack だけを試し直す
    s.state.fail['chat.postMessage'] = { error: 'internal_error' };
    t.note('n2');
    assert.deepEqual(await delivery.sweep(NOW), { sent: 0, held: 1 });
    s.state.fail = {};
    assert.deepEqual(await delivery.sweep(new Date(NOW.getTime() + 60_000)), { sent: 1, held: 0 });
    assert.deepEqual([chat.outbox.length, s.state.posts.length], [2, 2], 'Chat に 2 度送らない');
    // 10 分たっても届かなければあきらめ、届いた Chat の分は残す
    s.state.fail['chat.postMessage'] = { error: 'internal_error' };
    t.note('n3');
    await delivery.sweep(NOW);
    assert.deepEqual(await delivery.sweep(new Date(NOW.getTime() + 11 * 60_000)), { sent: 1, held: 0 });
    assert.match(t.marks.at(-1)!.note, /^chat。送れませんでした: Slack/);
    s.state.fail = {};
    // Chat が使えない会社でも、Slack には届く
    const broken = new NotificationDelivery({ repo: t.repo, sender: { source: 'google', chat: async () => { throw new Error('会社の Chat アプリの鍵が登録されていません'); } }, slack: t.slack, linkFor: () => 'https://a.example' });
    t.note('n4');
    assert.deepEqual(await broken.sweep(NOW), { sent: 1, held: 0 });
    assert.deepEqual([t.marks.at(-1)!.at !== null, t.audits.at(-1)!.detail!['channels']], [true, ['slack']]);
    // 本人が受付の知らせを切っていれば、どちらにも送らない
    t.user.notifications.chatOff = ['reception'];
    t.note('n5');
    const before = [chat.outbox.length, s.state.posts.length];
    await delivery.sweep(NOW);
    assert.deepEqual([chat.outbox.length, s.state.posts.length], before);
  } finally { await s.close(); }
});

test('つないでいない会社では、これまでどおり Chat だけ。見本の会社では外に送らない', async () => {
  const s = await fakeSlack();
  try {
    const t = setup(s.base);
    const chat = new MockNotificationSender();
    t.note('n1');
    await new NotificationDelivery({ repo: t.repo, sender: chat, slack: t.slack, linkFor: () => 'https://a.example' }).sweep(NOW);
    assert.equal(t.marks.at(-1)!.note, 'chat');
    const m = setup(s.base, true);
    assert.ok('status' in (await m.slack.connect(who, TOKEN)));
    assert.equal(await m.slack.send(ENV), 'sent');
    assert.equal(s.state.calls.length, 0);
  } finally { await s.close(); }
});

test('秘書への頼み: 「受付の知らせは Slack に送らないで」は Chat と同じ設定を変える。ほかの種類は読み取らない', () => {
  const off = notifyPreferenceRequest('受付の知らせは Slack に送らないで');
  assert.deepEqual(off, { kind: 'chatOff', kinds: ['reception'] });
  assert.deepEqual(notifyPreferenceRequest('受付の知らせもSlackに送って'), { kind: 'chatOn', kinds: ['reception'] });
  assert.equal(notifyPreferenceRequest('完了は Slack に送らないで'), null);
  const r = applyNotifyPreference(structuredClone(DEFAULT_USER_SETTINGS.notifications), off!);
  assert.deepEqual(r.next.chatOff, ['reception']);
  assert.match(r.text, /Slack にも送りません/);
});

const URL_APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const URL_OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('データベース: Slack の鍵を会社ごとに預かり、受付係に使っている絵は見回りで消さない', {
  url: URL_OWNER, migration: 307,
  ready: async (c) => (await c.query<{ d: string }>(`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'tenant_credentials_kind_check'`)).rows[0]?.d.includes('slack'),
}, async () => {
  const owner = new pg.Client({ connectionString: URL_OWNER });
  await owner.connect();
  const repo = new PostgresRepository(URL_APP);
  const id = `t-slk-${process.pid}`;
  try {
    await owner.query(`insert into tenants (id, subdomain, name) values ($1, $1, 'Slack の確かめ')`, [id]);
    await owner.query(`insert into users (id, tenant_id, email, display_name) values ($1, $1, $1 || '@example.jp', '確かめ')`, [id]);
    await repo.saveTenantCredential({ tenantId: id, kind: 'slack', secretEnc: 'x', meta: { team: '見本' }, updatedBy: id, updatedAt: NOW.toISOString() });
    assert.equal((await repo.getTenantCredential(id, 'slack'))?.meta['team'], '見本');
    for (const f of ['used', 'loose']) {
      await repo.createFile({ id: `${id}-${f}`, tenantId: id, ownerUserId: id, name: 'x.png', kind: 'png', mime: 'image/png', size: 1, sha256: 'x', origin: 'upload', runId: null, createdAt: '2026-01-01T00:00:00.000Z' });
    }
    const { reception } = await repo.getTenantSettings(id);
    assert.equal(reception.imageFileId, null, '前からある会社の既定は、絵なし');
    await repo.saveTenantSettings(id, 'reception', { ...reception, persona: 'image', imageFileId: `${id}-used` }, id);
    assert.deepEqual(await repo.deleteLooseUploadsBefore(id, NOW.toISOString()), [`${id}-loose`]);
  } finally {
    await owner.query('delete from tenants where id = $1', [id]).catch(() => undefined);
    await owner.end();
    await (repo as unknown as { close?: () => Promise<void> }).close?.();
  }
});
