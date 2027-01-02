/**
 * @file AI のための Google のつなぎ（MCP）の、クライアント・振り分け・回数・準備の確かめ（仕様書 第14.3.6節、ADR-0199）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConnectorUnavailableError, GoogleAgentRoutes, GoogleAgentRoutingConnector, GoogleAgentService, GoogleMcpConnector, GoogleMcpUsageMeter, GoogleQuestionError,
  GOOGLE_AGENT_SCOPES, GOOGLE_MCP_COMPLETE, GOOGLE_MCP_PRODUCTS, InMemoryGoogleAgentStore, MockWorkspaceConnector, SecretBox, byPerson, googleAgentPreview, pacificDayOf,
  parseRpc, watchGoogleUse, withGoogleInvocation, withGoogleRoute, type GoogleInvocation, type Repository, type WorkspaceConnector,
} from '../src/index.js';
import { fakeGoogle, ok, question } from './google-agent-fake.js';

const P = { tenantId: 't', userId: 'u' };
const MAIL = { to: ['山田 <c@out.example>'], cc: [], subject: '件名', body: '本文' };
const kind = (k: string) => (e: unknown) => e instanceof ConnectorUnavailableError && e.kind === k;

test('要求の形: 版・確かめを受けられる名乗り・日本語を付け、道具の一覧に無いものは呼ばない', async () => {
  const g = fakeGoogle(() => ok({ id: 'm1', threadId: 'th1' }));
  await new GoogleMcpConnector(g.client).mail.send(P, MAIL);
  const c = g.calls[0]!;
  assert.deepEqual([c.product, c.method, c.tool, c.args['to']], ['gmail', 'tools/call', 'send_message', ['c@out.example']]);
  assert.equal(c.headers['mcp-protocol-version'], '2026-07-28');
  assert.equal(c.headers['accept-language'], 'ja');
  assert.deepEqual(c.meta['io.modelcontextprotocol/clientCapabilities'], { elicitation: { form: {} } });
  await assert.rejects(g.client.call(P, 'gmail', 'forward', {}), /道具の一覧にありません/);
  assert.equal(g.calls.length, 1);
});

test('混み合い: 読む呼び出しは 1 度だけやり直し、書く呼び出しはやり直さずに「分からない」と伝える', async () => {
  const read = fakeGoogle((_c, n) => (n === 1 ? { status: 503 } : ok({ threads: [] })));
  await read.client.call(P, 'gmail', 'search_threads', { query: 'x' });
  assert.equal(read.calls.length, 2);
  const write = fakeGoogle(() => ({ status: 503 }));
  await assert.rejects(write.client.call(P, 'gmail', 'send_message', {}), /行われたかどうかが分からない/);
  assert.equal(write.calls.length, 1);
  const dropped = fakeGoogle(() => ({ drop: true }));
  await assert.rejects(dropped.client.call(P, 'gmail', 'send_message', {}), /行われたかどうかが分からない/);
  assert.equal(dropped.calls.length, 1);
  // 429 は受け付けられていないと分かっている
  const busy = fakeGoogle(() => ({ status: 429 }));
  await assert.rejects(busy.client.call(P, 'gmail', 'send_message', {}), (e: Error) => kind('unreachable')(e) && !/分からない/.test(e.message));
});

test('許可の期限切れ（401）は、取り直して 1 度だけやり直す。書いたあとの答えが読めなくても失敗とは伝えない', async () => {
  const g = fakeGoogle((_c, n) => (n === 1 ? { status: 401 } : ok({ id: 'm1' })));
  await g.client.call(P, 'gmail', 'send_message', {});
  assert.deepEqual([g.calls.length, g.forgot], [2, ['u']]);
  assert.notEqual(g.calls[0]!.headers['authorization'], g.calls[1]!.headers['authorization']);
  const odd = fakeGoogle(() => ({ result: { content: [{ type: 'text', text: '送りました' }] } }));
  assert.deepEqual(await odd.client.call(P, 'gmail', 'send_message', {}), {});
  await assert.rejects(odd.client.call(P, 'gmail', 'get_thread', {}), /読み取れない形/);
});

test('断られたわけを分ける: 管理者の設定・本人の拒否・サービスが無効・許可の不足', async () => {
  const denied = (reason: string) => fakeGoogle(() => ({ result: { isError: true, content: [], _meta: { 'google.com/error': { code: 403, details: [{ reason }] } } } }));
  await assert.rejects(denied('AdminPolicyBlock').client.call(P, 'gmail', 'send_message', {}), (e: Error) => kind('policy-blocked')(e) && /管理者が/.test(e.message));
  await assert.rejects(denied('UserDeniedAction').client.call(P, 'gmail', 'send_message', {}), (e: Error) => kind('policy-blocked')(e) && /許可しない/.test(e.message));
  const http = (message: string) => fakeGoogle(() => ({ status: 403, error: { code: 403, message } }));
  await assert.rejects(http('Gmail MCP API has not been used in project 1').client.call(P, 'gmail', 'get_thread', {}), kind('api-disabled'));
  await assert.rejects(http('Request had insufficient authentication scopes.').client.call(P, 'gmail', 'get_thread', {}), kind('insufficient-scope'));
});

test('SSE の応答からも結果を読む', () => {
  assert.deepEqual(parseRpc('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"a":1}}\n\n')?.result, { a: 1 });
  assert.equal(parseRpc('<html>'), null);
});

test('Google の問い: 文と答えをそのまま持ち、答えを付けて同じ引数で呼び直す。中身が違えば答えを使わない', async () => {
  const g = fakeGoogle((c) => (c.choice ? ok({ id: 'm1' }) : question()));
  const err = await g.client.call(P, 'gmail', 'send_message', { subject: 'a' }).then(() => null, (e: unknown) => e) as GoogleQuestionError;
  assert.ok(err instanceof GoogleQuestionError);
  assert.equal(err.question.title, 'メールの送信を許可しますか？');
  assert.deepEqual(err.question.choices.map((c) => c.label), ['今回だけ許可', 'この宛先はいつも許可', '許可しない']);
  assert.ok(!err.message.includes('c@out.example'), '例外の文に中身を入れない');
  const inv = (): GoogleInvocation => ({ done: [], answer: { hash: err.question.hash, requestState: err.question.requestState, choice: 'ALLOW_ONCE' } });
  await withGoogleInvocation(inv(), () => g.client.call(P, 'gmail', 'send_message', { subject: 'a' }));
  assert.deepEqual([g.calls.at(-1)!.requestState, g.calls.at(-1)!.choice, g.calls.at(-1)!.args], ['s-1', 'ALLOW_ONCE', { subject: 'a' }]);
  await assert.rejects(withGoogleInvocation(inv(), () => g.client.call(P, 'gmail', 'send_message', { subject: 'b' })), GoogleQuestionError);
  assert.equal(g.calls.at(-1)!.choice, undefined);
});

test('操作の続き: 済ませた書き込みはもう一度行わない。前と中身が違えば行わずに止める', async () => {
  const g = fakeGoogle((c) => ok({ id: String(c.args['subject']) }));
  const send = (s: string) => g.client.call(P, 'gmail', 'send_message', { subject: s });
  const inv: GoogleInvocation = { done: [] };
  await withGoogleInvocation(inv, async () => { await send('1'); await send('2'); });
  assert.equal(inv.done.length, 2);
  assert.deepEqual(await withGoogleInvocation({ done: inv.done.slice(0, 1) }, async () => [await send('1'), await send('2')]), [{ id: '1' }, { id: '2' }]);
  assert.deepEqual(g.calls.map((c) => c.args['subject']), ['1', '2', '2'], '1 通目は送り直さない');
  await assert.rejects(withGoogleInvocation({ done: inv.done.slice(0, 1) }, () => send('違う')), /前に済ませた操作と中身が違う/);
  assert.equal(g.calls.length, 3);
});

/** 呼ばれた操作を控える REST の代わり。 */
function restSpy() {
  const seen: string[] = [];
  const base = new MockWorkspaceConnector();
  const wrap = (service: string, ops: object) => new Proxy(ops, {
    get: (t, op: string) => {
      const f = (t as Record<string, unknown>)[op];
      return typeof f === 'function' ? (...a: unknown[]) => { seen.push(`${service}.${op}`); return (f as (...x: unknown[]) => unknown).apply(t, a); } : f;
    },
  });
  const rest = Object.fromEntries(['mail', 'calendar', 'tasks', 'chat', 'slides', 'drive', 'docs', 'sheets', 'directory', 'meet', 'forms', 'contacts']
    .map((s) => [s, wrap(s, (base as unknown as Record<string, object>)[s]!)]));
  return { seen, rest: { ...rest, sourceFor: () => 'google' } as unknown as WorkspaceConnector };
}

test('振り分け: rest の会社は REST だけ。mcp の会社の agent は REST に 1 回も届かず、person は REST のまま', async () => {
  const g = fakeGoogle(() => ok({ threads: [] }));
  const { seen, rest } = restSpy();
  const now = Date.parse('2027-01-20T00:00:00+09:00');
  const c = new GoogleAgentRoutingConnector(rest, new GoogleMcpConnector(g.client), new GoogleAgentRoutes({ store: g.store, deployment: 'cloud', now: () => now }));
  await c.mail.list(P, {});
  assert.deepEqual([seen, g.calls.length], [['mail.list'], 0]);

  await g.store.saveLink({ tenantId: 't', state: 'mcp', checks: {}, checkedAt: null, switchedBy: 'a', switchedAt: null });
  seen.length = 0;
  await c.mail.list(P, {});
  assert.ok(g.calls.length > 0);
  // まだ移していない操作も、REST で代わりに行わない
  for (const s of ['mail', 'calendar', 'tasks', 'chat', 'slides', 'drive', 'docs', 'sheets', 'directory', 'meet', 'forms', 'contacts'] as const) {
    const ops = c[s] as unknown as Record<string, ((...a: unknown[]) => Promise<unknown>) | undefined>;
    for (const op of ['list', 'search', 'create', 'get', 'post', 'share', 'download', 'freeBusy', 'complete', 'remove', 'attachment']) await ops[op]?.(P, {}, {}).catch(() => null);
  }
  assert.deepEqual(seen, [], 'agent は REST に届かない');
  await assert.rejects(c.contacts.remove(P, 'people/1'), kind('not-implemented'));
  await c.drive.search(byPerson(P), { query: '' });
  assert.deepEqual(seen, ['drive.search']);
});

test('つなぎの決め方: ローカルの形は常に REST。期限の日からは ready も MCP、準備の無い会社は止める。読めなければ REST に倒さない', async () => {
  const store = new InMemoryGoogleAgentStore();
  const at = (day: string, deployment: 'cloud' | 'onsite' = 'cloud') => new GoogleAgentRoutes({ store, deployment, now: () => Date.parse(`${day}T00:00:00+09:00`) });
  const link = (state: 'rest' | 'ready' | 'mcp') => store.saveLink({ tenantId: 't', state, checks: {}, checkedAt: null, switchedBy: null, switchedAt: null });
  assert.equal(await at('2027-01-31').of('t'), 'rest');
  assert.equal(await at('2027-02-01').of('t'), 'stopped');
  assert.equal(await at('2027-02-01', 'onsite').of('t'), 'rest');
  await link('ready');
  assert.deepEqual([await at('2027-01-31').of('t'), await at('2027-02-01').of('t')], ['rest', 'mcp']);
  await link('mcp');
  assert.deepEqual([await at('2027-01-01').of('t'), await at('2027-02-01').of('t')], ['mcp', 'mcp']);
  store.link = async () => { throw new Error('読めない'); };
  await assert.rejects(at('2027-01-01').of('t'), /読めない/);
});

test('実行の途中で切り替わっても、始めたときのつなぎのまま動く', async () => {
  const store = new InMemoryGoogleAgentStore();
  const routes = new GoogleAgentRoutes({ store, deployment: 'cloud', now: () => Date.parse('2027-01-20T00:00:00+09:00') });
  await withGoogleRoute(async () => {
    assert.equal(await routes.of('t'), 'rest');
    await store.saveLink({ tenantId: 't', state: 'mcp', checks: {}, checkedAt: null, switchedBy: null, switchedAt: null });
    assert.equal(await routes.of('t'), 'rest');
  });
  assert.equal(await routes.of('t'), 'mcp');
});

test('回数: 太平洋時間の日で、重みを掛けて数える。上限を超える呼び出しは、送らずに断る', async () => {
  let now = Date.parse('2027-01-20T16:59:00+09:00');
  const g = fakeGoogle(() => ok({ threads: [] }), { now: () => now });
  await g.client.call(P, 'gmail', 'search_threads', { query: 'x' });
  await g.client.call(P, 'gmail', 'get_thread', { threadId: 'a' });
  assert.deepEqual(await g.store.usage('t', '2027-01-01'), [{ day: '2027-01-19', product: 'gmail', units: 11 }]);
  await g.store.addUsage('t', { day: '2027-01-19', product: 'gmail', units: 4985 });
  now += 20_000;
  const n = g.calls.length;
  await assert.rejects(g.client.call(P, 'gmail', 'search_threads', { query: 'x' }), kind('daily-limit'));
  assert.equal(g.calls.length, n, 'Google に送らない');
  assert.equal(await g.meter.unitsToday('t', 'calendar'), 0, '製品ごとに数える');
  now = Date.parse('2027-01-20T17:00:00+09:00');
  await g.client.call(P, 'gmail', 'search_threads', { query: 'x' });
  assert.equal(pacificDayOf(now), '2027-01-20');
  // 上限は運営の設定から読む。Google が数を変えたら、設定だけで動く
  g.store.limitRow = { daily: 15, reserve: 5 };
  now += 61_000;
  await assert.rejects(g.client.call(P, 'gmail', 'search_threads', { query: 'x' }), kind('daily-limit'));
});

test('回数を読めない・書けないときも、呼び出しは止めない', async () => {
  const store = new InMemoryGoogleAgentStore();
  store.usage = async () => { throw new Error('x'); };
  store.addUsage = async () => { throw new Error('x'); };
  const m = new GoogleMcpUsageMeter(store);
  await m.check('t', 'gmail', 10);
  await m.count('t', 'gmail', 10);
});

test('メールの読み取り: スレッドを 1 通ずつに分け、前回より後の受信だけを新しい順に出す', async () => {
  const msg = (id: string, at: string, labels: string[]) => ({ id, sender: 'a@out.example', subject: id, snippet: 'A &amp; B', internalDate: String(Date.parse(at)), labelIds: labels });
  const g = fakeGoogle(() => ok({ threads: [
    { id: 'th1', messages: [msg('old', '2027-01-19T10:00:00+09:00', ['INBOX']), msg('new', '2027-01-20T10:00:00+09:00', ['INBOX', 'UNREAD']), msg('sent', '2027-01-20T11:00:00+09:00', ['SENT'])] },
    { id: 'th2', messages: [msg('newer', '2027-01-20T12:00:00+09:00', ['INBOX'])] },
  ] }));
  const got = await new GoogleMcpConnector(g.client).mail.list(P, { since: '2027-01-20T00:00:00+09:00' });
  assert.deepEqual(got.map((m) => [m.id, m.threadId, m.unread, m.snippet]), [['newer', 'th2', false, 'A & B'], ['new', 'th1', true, 'A & B']]);
  assert.match(String(g.calls[0]!.args['query']), /after:2027\/01\/19/);
});

test('予定: 時差の無い日本時間で渡し、参加者は足す人と外す人に分ける。見つからなければ null', async () => {
  const g = fakeGoogle((c) => (c.tool === 'get_event' ? ok({ id: 'e1', attendees: [{ email: 'a@x.example' }, { email: 'B@x.example' }] }) : ok({ id: 'e1' })));
  const cal = new GoogleMcpConnector(g.client).calendar;
  await cal.create(P, { title: '打ち合わせ', start: '2027-01-20T01:00:00Z', end: '2027-01-20T11:00', attendees: [] });
  assert.deepEqual([g.calls[0]!.args['startTime'], g.calls[0]!.args['endTime'], g.calls[0]!.args['timeZone']], ['2027-01-20T10:00:00', '2027-01-20T11:00:00', 'Asia/Tokyo']);
  await cal.update(P, { eventId: 'e1', attendees: ['b@x.example', 'c@x.example'] });
  const up = g.calls.at(-1)!;
  assert.deepEqual([up.tool, up.args['addedAttendees'], up.args['removedAttendeeEmails']], ['update_event', [{ email: 'c@x.example' }], ['a@x.example']]);
  // 会議室は参加者と分けて読み、足すときは会議室の印を付ける。人だけを変えても会議室は外さない
  const ROOM = 'mihon-r1@resource.calendar.google.com';
  const r = fakeGoogle((c) => (c.tool === 'list_calendars' ? ok({ calendars: [{ id: 'me@x.example', summary: 'me' }, { id: ROOM, summary: '大会議室 (8)' }] })
    : ok({ id: 'e1', attendees: [{ email: 'a@x.example' }, { email: ROOM, resource: true, displayName: '大会議室 (8)', responseStatus: 'accepted' }] })));
  const rc = new GoogleMcpConnector(r.client).calendar;
  assert.deepEqual(await rc.rooms(P), [{ email: ROOM, name: '大会議室 (8)' }]);
  const e = (await rc.get(P, { eventId: 'e1' }))!;
  assert.deepEqual([e.attendees, e.rooms], [['a@x.example'], [{ email: ROOM, name: '大会議室 (8)', answer: 'accepted' }]]);
  await rc.update(P, { eventId: 'e1', attendees: ['b@x.example'] });
  assert.deepEqual(r.calls.at(-1)!.args['removedAttendeeEmails'], ['a@x.example']);
  await rc.update(P, { eventId: 'e1', rooms: { add: ['mihon-r2@resource.calendar.google.com'], remove: [ROOM] }, quiet: true });
  const sw = r.calls.at(-1)!.args;
  assert.deepEqual([sw['addedAttendees'], sw['removedAttendeeEmails'], sw['notificationLevel']], [[{ email: 'mihon-r2@resource.calendar.google.com', resource: true }], [ROOM], 'NONE']);
  await assert.rejects(rc.create(P, { title: 'x', start: '2027-01-20T10:00', end: '2027-01-20T11:00', attendees: [], rooms: ['a@x.example'] }), /会議室のアドレスではありません/);
  const none = fakeGoogle(() => ({ result: { isError: true, content: [], _meta: { 'google.com/error': { code: 404 } } } }));
  assert.equal(await new GoogleMcpConnector(none.client).calendar.cancel(P, { eventId: 'x' }), null);
});

test('大きすぎる添付は、落とさずに断る。添付は base64 で送る。配信停止の印は付けられないので、本文の URL に任せる', async () => {
  const g = fakeGoogle(() => ok({}));
  const mail = new GoogleMcpConnector(g.client).mail;
  await assert.rejects(mail.send(P, { ...MAIL, attachments: [{ name: 'a.pdf', mime: 'application/pdf', bytes: new Uint8Array(26 * 1024 * 1024) }] }), /添付が大きすぎる/);
  assert.equal(g.calls.length, 0);
  await mail.send(P, { ...MAIL, attachments: [{ name: '見積.pdf', mime: 'application/pdf', bytes: new TextEncoder().encode('PDF') }] });
  assert.deepEqual(g.calls[0]!.args['attachments'], [{ filename: '見積.pdf', mimeType: 'application/pdf', content: 'UERG' }]);
  await mail.send(P, { ...MAIL, listUnsubscribe: 'https://m2o.example/u' } as never);
  assert.deepEqual(Object.keys(g.calls[1]!.args).sort(), ['body', 'cc', 'subject', 'to']);
});

/** 準備の役の一式。 */
function serviceWith(g: ReturnType<typeof fakeGoogle>, opts: { preview?: boolean; deployment?: 'cloud' | 'onsite'; day?: string; rest?: { day: string; product: 'gmail'; calls: number }[] } = {}) {
  const creds = new Map<string, any>([['google_oauth', { secretEnc: 'x', meta: { clientId: 'rest-client' } }]]);
  const notes: any[] = [];
  const audits: any[] = [];
  const revoked: string[] = [];
  const repo = {
    getTenantCredential: async (_t: string, k: string) => creds.get(k) ?? null, saveTenantCredential: async (c: any) => { creds.set(c.kind, c); },
    listGoogleConnections: async () => ['u', 'v', 'gone'].map((userId) => ({ tenantId: 't', userId })),
    listUsers: async () => [{ id: 'u', status: 'active', roles: ['admin'] }, { id: 'v', status: 'active', roles: ['member'] }, { id: 'gone', status: 'suspended', roles: ['admin'] }, { id: 'w', status: 'active', roles: ['member'] }],
    deleteTenantCredential: async (_t: string, k: string) => creds.delete(k), createNotification: async (n: any) => { notes.push(n); }, appendAudit: async (a: any) => { audits.push(a); },
  } as unknown as Repository;
  const box = new SecretBox('k');
  const now = () => Date.parse(`${opts.day ?? '2027-01-20'}T12:00:00+09:00`);
  const deployment = opts.deployment ?? 'cloud';
  const routes = new GoogleAgentRoutes({ store: g.store, deployment, now });
  const service = new GoogleAgentService({
    repo, box, store: g.store, routes, client: g.client, meter: g.meter, deployment, preview: opts.preview ?? true, now, revoke: async (t) => { revoked.push(t); },
    ...(opts.rest ? { restUsage: { list: async () => opts.rest!.map((r) => ({ tenantId: 't', ...r })) } } : {}),
  });
  return { service, creds, notes, audits, revoked, box };
}

/** すべての道具がある、準備のできた Google。 */
const ready = () => fakeGoogle((c) => (c.method === 'tools/list'
  ? { result: { tools: Object.keys(GOOGLE_MCP_PRODUCTS[c.product as 'gmail'].tools).map((name) => ({ name })) } }
  : c.tool === 'search_threads' ? ok({ threads: [{ id: 'th1' }] }) : ok({ id: 'th1' })));

test('準備と切り替え: そろうまで切り替えられず、そろえば切り替えて、期限の日までは戻せる', async () => {
  const g = ready();
  const s = serviceWith(g);
  await assert.rejects(s.service.check('t', 'u'), /クライアントを登録/);
  await assert.rejects(s.service.saveClient('t', 'u', 'rest-client', 'secret'), /今の接続と同じクライアント/);
  await s.service.saveClient('t', 'u', 'ai-client', 'secret');
  await assert.rejects(s.service.check('t', 'u'), /あなたの Google で/);
  await s.service.saveGrant({ tenantId: 't', userId: 'u', refreshToken: 'rt', googleEmail: 'u@x.example', scopes: [...GOOGLE_AGENT_SCOPES].filter((x) => x !== 'tasks') });
  const first = await s.service.check('t', 'u');
  assert.deepEqual([first.status.state, first.status.checks.filter((c) => !c.ok).map((c) => c.product)], ['rest', ['tasks']]);
  await assert.rejects(s.service.switchTo('t', 'u', 'mcp'), /準備がそろっていません/);
  await s.service.saveGrant({ tenantId: 't', userId: 'u', refreshToken: 'rt', googleEmail: 'u@x.example', scopes: [...GOOGLE_AGENT_SCOPES] });
  const r = await s.service.check('t', 'u');
  assert.deepEqual([r.status.state, r.externalMail], ['ready', true]);
  assert.ok(!JSON.stringify(r.status).includes('secret'), '秘密の値を返さない');
  assert.equal((await s.service.switchTo('t', 'u', 'mcp')).state, 'mcp');
  assert.equal((await s.service.switchTo('t', 'u', 'rest')).state, 'ready');
  await s.service.switchTo('t', 'u', 'mcp');
  await assert.rejects(serviceWith(g, { day: '2027-02-01' }).service.switchTo('t', 'u', 'rest'), /元のつなぎには戻せません/);
});

test('準備の確かめ: 社外の人からのメールで問いが返れば、読めないと伝える', async () => {
  const g = fakeGoogle((c) => (c.method === 'tools/list' ? { result: { tools: Object.keys(GOOGLE_MCP_PRODUCTS[c.product as 'gmail'].tools).map((name) => ({ name })) } }
    : c.tool === 'get_thread' ? question() : ok({ threads: [{ id: 'th1' }] })));
  const s = serviceWith(g);
  await s.service.saveClient('t', 'u', 'ai-client', 'secret');
  await s.service.saveGrant({ tenantId: 't', userId: 'u', refreshToken: 'rt', googleEmail: 'u@x.example', scopes: [...GOOGLE_AGENT_SCOPES] });
  assert.equal((await s.service.check('t', 'u')).externalMail, false);
});

test('作りかけの間は、試しの設定が無ければ切り替えられない。ローカルの形では、試しの設定があっても出さない', async () => {
  assert.equal(GOOGLE_MCP_COMPLETE, false);
  assert.deepEqual([googleAgentPreview({}), googleAgentPreview({ GOOGLE_AGENT_MCP: 'preview' }), googleAgentPreview({ GOOGLE_AGENT_MCP: '1' })], [false, true, false]);
  for (const o of [{ preview: false }, { deployment: 'onsite' as const }]) {
    const g = ready();
    await g.store.saveLink({ tenantId: 't', state: 'ready', checks: {}, checkedAt: null, switchedBy: null, switchedAt: null });
    const s = serviceWith(g, o);
    assert.equal((await s.service.status('t')).available, false);
    await assert.rejects(s.service.switchTo('t', 'u', 'mcp'), /まだ使えません/);
  }
});

test('取り消し: クライアントを替える・消すと、全員の許可を Google でも取り消して rest に戻す', async () => {
  const g = ready();
  const s = serviceWith(g);
  await s.service.saveClient('t', 'u', 'ai-client', 'secret');
  for (const u of ['u', 'v']) await s.service.saveGrant({ tenantId: 't', userId: u, refreshToken: `rt-${u}`, googleEmail: null, scopes: [] });
  await g.store.saveLink({ tenantId: 't', state: 'mcp', checks: {}, checkedAt: null, switchedBy: null, switchedAt: null });
  assert.equal(await s.service.saveClient('t', 'u', 'ai-client', 'new-secret'), 0, '同じ ID ならそのまま');
  assert.equal(await s.service.saveClient('t', 'u', 'ai-client-2', 'secret'), 2);
  assert.deepEqual([s.revoked.sort(), (await g.store.grants('t')).length, (await g.store.link('t'))!.state], [['rt-u', 'rt-v'], 0, 'rest']);
  assert.deepEqual(await s.service.removeClient('t'), { removed: true, users: 0 });
  assert.equal(await s.service.disconnect('t', 'u'), false);
});

test('Google の側で外された許可は、同じ許可のままのときだけ消し、1 度だけ知らせる', async () => {
  const g = ready();
  const s = serviceWith(g);
  await s.service.saveGrant({ tenantId: 't', userId: 'u', refreshToken: 'rt', googleEmail: null, scopes: [] });
  const enc = (await g.store.grant('t', 'u'))!.refreshTokenEnc;
  await s.service.lostGrant(P, 'ほかの許可');
  assert.equal(s.notes.length, 0);
  await s.service.lostGrant(P, enc);
  await s.service.lostGrant(P, enc);
  assert.deepEqual([s.notes.length, s.audits.length, await g.store.grant('t', 'u')], [1, 1, null]);
});

test('準備がそろったら、許可がまだの人にだけ頼む。続けては頼まない', async () => {
  const s = serviceWith(ready());
  await s.service.saveClient('t', 'u', 'ai-client', 'secret');
  await s.service.saveGrant({ tenantId: 't', userId: 'u', refreshToken: 'rt', googleEmail: 'u@x.example', scopes: [...GOOGLE_AGENT_SCOPES] });
  const r = await s.service.check('t', 'u');
  assert.deepEqual(s.notes.map((n) => n.userId), ['v'], '許可した人・止めた人・Google をつないでいない人には頼まない');
  assert.match(s.notes[0].body, /個人設定の「Google 連携」.*2027 年 2 月 1 日/);
  assert.deepEqual([r.status.externalMail, r.status.connected, r.status.granted.length], [true, 2, 1]);
  assert.equal((await s.service.status('t')).externalMail, true, '確かめた結果を持っておく');
  await s.service.check('t', 'u');
  assert.equal(s.notes.length, 1);
  await s.service.saveClient('t', 'u', 'ai-client-2', 'secret');
  assert.equal((await s.service.status('t')).externalMail, null, 'クライアントを替えたら、試し直す');
});

test('見積もり: 人数から決まる間隔と、今の回数の 1 日の平均を出す。途中のきょうは入れない', async () => {
  const s = serviceWith(ready(), { rest: [{ day: '2027-01-18', product: 'gmail', calls: 100 }, { day: '2027-01-19', product: 'gmail', calls: 300 }, { day: '2027-01-20', product: 'gmail', calls: 9 }] });
  const r = await s.service.status('t');
  assert.deepEqual([r.restAverage, r.mailPace, r.exception], [[{ label: 'Gmail', calls: 200 }], { minutes: 15, daytime: false }, null]);
});

test('期限の知らせ: 30・14・7・1 日前と期限の日に 1 度ずつ、準備のそろっていない会社の管理者へ', async () => {
  const g = ready();
  const on = async (day: string) => { const s = serviceWith(g, { day }); return [await s.service.noticeDeadline('t'), s.notes] as const; };
  assert.deepEqual(await on('2026-12-31'), [null, []]);
  const [stage, notes] = await on('2027-01-02');
  assert.deepEqual([stage, notes.map((n) => n.userId)], [30, ['u']]);
  assert.match(notes[0].body, /あと 30 日です。2027 年 2 月 1 日/);
  assert.equal((await on('2027-01-10'))[0], null, '同じ段は 1 度だけ');
  assert.equal((await on('2027-01-27'))[0], 7, '止まっていた間の段は飛ばし、いまの段だけを出す');
  assert.equal((await on('2027-01-31'))[0], 1);
  const last = await on('2027-02-01');
  assert.equal(last[0], 0);
  assert.match(last[1][0].title, /使えなくなりました/);
  assert.equal((await on('2027-02-05'))[0], null);
  assert.equal(await serviceWith(ready(), { day: '2027-01-27', preview: false }).service.noticeDeadline('t'), null, 'まだ使えない配備では知らせない');
});

test('期限の知らせ: 準備のそろった会社では、7 日前からまだの人に頼む', async () => {
  const g = ready();
  await g.store.saveLink({ tenantId: 't', state: 'ready', checks: {}, checkedAt: null, switchedBy: null, switchedAt: null });
  const early = serviceWith(g, { day: '2027-01-10' });
  assert.deepEqual([await early.service.noticeDeadline('t'), early.notes], [null, []]);
  const s = serviceWith(g, { day: '2027-01-27' });
  assert.equal(await s.service.noticeDeadline('t'), 7);
  assert.deepEqual(s.notes.map((n) => n.userId), ['u', 'v']);
  assert.equal(await serviceWith(g, { day: '2027-01-28' }).service.noticeDeadline('t'), null);
});

test('ローカルの形: 届け出の記録だけを持ち、記録が無ければ期限の前に知らせる', async () => {
  const g = ready();
  const s = serviceWith(g, { deployment: 'onsite', day: '2027-01-27' });
  assert.equal(await s.service.noticeDeadline('t'), 7);
  assert.match(s.notes[0].title, /届け出/);
  const filed = await s.service.fileException('t', 'u', true);
  assert.deepEqual([filed.available, filed.exception?.filedBy], [false, 'u']);
  assert.equal(await serviceWith(g, { deployment: 'onsite', day: '2027-01-31' }).service.noticeDeadline('t'), null, '届け出てあれば知らせない');
  assert.equal((await s.service.fileException('t', 'u', false)).exception?.filedAt, null);
  await assert.rejects(serviceWith(g).service.fileException('t', 'u', true), /社内で動かしている/);
});

test('読んだ印: Google のつなぎを呼ぶと、入れ子の外側にも付く。外の呼び出しには混ざらない', async () => {
  const g = ready();
  const c = new GoogleAgentRoutingConnector(new MockWorkspaceConnector(), new GoogleMcpConnector(g.client), new GoogleAgentRoutes({ store: g.store, deployment: 'cloud' }));
  const outer = await watchGoogleUse(async () => (await watchGoogleUse(() => c.calendar.list(P, { from: '2027-01-20T00:00:00+09:00', to: '2027-01-21T00:00:00+09:00' }))).used);
  assert.deepEqual([outer.value, outer.used], [true, true]);
  assert.equal((await watchGoogleUse(async () => 1)).used, false);
});
