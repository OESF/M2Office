/**
 * @file MCP に切り替えた会社の、問い合わせの窓口・会議の記録・まとめてのメール・資料とお客様の記録の見回りの確かめ
 * （仕様書 第14.3.6.7節・第33.18節、ADR-0199）。
 *
 * 見張ること: 確かめられない差出人を確かめたことにしない・読めなかったメールを読んだことにしない・許可が無いのに REST で読まない・
 * 送信元の別名を使えるように見せない・社外への送信を 1 通ずつ試して量を使い切らない。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type Notification, type TenantSettings } from '@m2office/shared';
import {
  BulkMailService, GoogleAgentRoutes, GoogleAgentRoutingConnector, GoogleAgentService, GoogleMcpConnector, GooglePatrol, INQUIRY_MAILBOX_USER, InquiryService, LibraryMailWatch, MailboxUnavailableError,
  McpMailbox, MemoryInquiryStore, MemoryLibraryStore, StubLlmProvider, agentGoogleGrant, calendarPace, inboxPace, minutesPace, openMailbox, silentLogger, withGoogleGaps,
  type BulkMail, type BulkMailStore, type BulkRecipient, type MailboxDeps, type Repository, type TenantCredential, type WorkspaceConnector,
} from '../src/index.js';
import { parseTranscriptDoc } from '../src/connectors/google/mcp-meet.js';
import { extractBody, header, parseRawMessage } from '../src/connectors/google/mime.js';
import { fakeGoogle, ok, question, type FakeReply, type SeenCall } from './google-agent-fake.js';

const BOX = 'info@corp.example';
const crlf = (...lines: string[]) => lines.join('\r\n');
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const RAW = crlf(
  'Authentication-Results: mx.google.com; dkim=pass; dmarc=pass (p=NONE)', '  header.from=client.example', `From: =?UTF-8?B?${b64('山田 花子')}?= <hanako@client.example>`,
  `To: ${BOX}`, 'Reply-To: desk@client.example', `Subject: =?UTF-8?B?${b64('見積もりのお願い')}?=`, 'Message-ID: <m1@client.example>',
  'Content-Type: multipart/alternative; boundary="b=1.x"', '', '前書き', '--b=1.x', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
  b64('制作の見積もりをお願いします。\n急ぎです。'), '--b=1.x', 'Content-Type: text/html; charset=UTF-8', '', '<p>制作</p>', '--b=1.x--', '',
);
const rawOf = (id: string, raw = RAW) => ok({ id, threadId: `t-${id}`, date: new Date().toISOString(), raw: Buffer.from(raw, 'utf8').toString('base64url') });
const invalid: FakeReply = { result: { isError: true, content: [{ type: 'text', text: 'INVALID_ARGUMENT: RAW is not supported for messages with attachments' }] } };

test('届いたままのメールを、見出しと本文に分ける。折り返し・入れ子・文字コード・添付の名前', () => {
  const m = parseRawMessage(Buffer.from(RAW));
  assert.match(header(m, 'Authentication-Results'), /dmarc=pass \(p=NONE\)\s+header\.from=client\.example/);
  assert.equal(m.parts?.length, 2);
  assert.equal(extractBody(m).trim(), '制作の見積もりをお願いします。\n急ぎです。');
  const qp = parseRawMessage(Buffer.from(crlf('From: a@x.example', 'Content-Type: text/plain; charset="utf-8"', 'Content-Transfer-Encoding: quoted-printable', '', '=E3=81=82=', '=E3=81=84 =3D 1')));
  assert.equal(extractBody(qp).trim(), 'あい = 1');
  const jis = Buffer.concat([Buffer.from('From: a@x.example\nContent-Type: text/plain; charset=ISO-2022-JP\n\n'), Buffer.from([0x1b, 0x24, 0x42, 0x24, 0x22, 0x1b, 0x28, 0x42])]);
  assert.equal(extractBody(parseRawMessage(jis)).trim(), 'あ');
  const file = parseRawMessage(Buffer.from(crlf('Content-Type: multipart/mixed; boundary=z', '', '--z', 'Content-Type: text/plain', '', '本文', '--z', 'Content-Type: application/pdf; name="a.pdf"', 'Content-Disposition: attachment; filename="a.pdf"', '', 'x', '--z--')));
  assert.equal(file.parts?.[1]?.filename, 'a.pdf');
  assert.equal(extractBody(file).trim(), '本文', '添付の中身を本文に混ぜない');
  assert.doesNotThrow(() => parseRawMessage(Buffer.from('Content-Type: multipart/mixed; boundary=z\n\n--z\nContent-Type: multipart/mixed; boundary=z\n\n--z\n')));
});

const thread = (id: string, labels: string[], over: Record<string, unknown> = {}) => ({
  id: `t-${id}`, messageCount: 1, messages: [{ id, threadId: `t-${id}`, subject: '件名', sender: 'hanako@client.example', toRecipients: [BOX], date: new Date().toISOString(), labelIds: labels, ...over }],
});

test('窓口の箱: 受信と送信済みを 1 度の検索で見分ける。見出しは届いたままの形から読む', async () => {
  const g = fakeGoogle((c) => (c.tool === 'search_threads' ? ok({ threads: [thread('in1', ['INBOX']), thread('out1', ['SENT'], { sender: BOX })] }) : rawOf(String(c.args['messageId']))));
  const box = new McpMailbox(g.client, 't', BOX);
  const since = new Date(Date.now() - 3_600_000);
  assert.deepEqual([await box.list('inbox', since, 10), await box.list('sent', since, 10)], [['in1'], ['out1']]);
  assert.equal(g.calls.length, 1, '検索は 10 回ぶんかかるので、2 度しない');
  assert.equal(box.head('out1')?.fromAddress, BOX);
  assert.equal(box.head('x'), null);
  const m = await box.get('in1');
  assert.deepEqual([m?.fromName, m?.fromAddress, m?.replyAddress, m?.subject, m?.dmarc, m?.auth], ['山田 花子', 'hanako@client.example', 'desk@client.example', '見積もりのお願い', true, 'pass']);
  assert.equal(g.calls.at(-1)!.args['messageFormat'], 'RAW');
  assert.match(g.calls[0]!.headers['authorization']!, new RegExp(INQUIRY_MAILBOX_USER), '窓口の許可で読む');
});

test('添付のあるメールは、読めるだけ読み、送信元は確かめられないままにする', async () => {
  const g = fakeGoogle((c) => (c.args['messageFormat'] === 'RAW' ? invalid : ok({ id: 'a', threadId: 't-a', sender: 'hanako@client.example', subject: '図面', plaintextBody: '図面を送ります', date: '2027-01-20T00:00:00Z', toRecipients: [BOX] })));
  const m = await new McpMailbox(g.client, 't', BOX).get('a');
  assert.deepEqual([m?.body, m?.dmarc, m?.auth, m?.replyAddress], ['図面を送ります', false, 'unreadable', 'hanako@client.example']);
});

test('窓口の箱: 送るのは本来のアドレスから。Google の設定で止まったことが分かる', async () => {
  let ask = false;
  const g = fakeGoogle(() => (ask ? question() : ok({ id: 'sent-1' })));
  const box = new McpMailbox(g.client, 't', BOX);
  assert.deepEqual(await box.sendAs(), [BOX]);
  const mail = { from: 'sales@corp.example', to: 'c@client.example', subject: 'ご返信', body: '本文', inReplyTo: null, references: null, threadId: 't-1' };
  assert.deepEqual(await box.send(mail), { messageId: 'sent-1' });
  assert.deepEqual(g.calls[0]!.args, { to: ['c@client.example'], subject: 'ご返信', body: '本文', replyThreadId: 't-1' });
  ask = true;
  await assert.rejects(box.send({ ...mail, subject: '次' }), (e) => e instanceof MailboxUnavailableError && e.blocked);
  await assert.rejects(box.countSent());
});

/** 窓口をつないだ、MCP の会社。 */
function company(reply: (c: SeenCall, n: number) => FakeReply, opts: { grant?: string | null; route?: 'rest' | 'mcp' | 'stopped' } = {}) {
  const g = fakeGoogle(reply);
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, inquiries: { enabled: true, mailbox: { email: BOX, connectedBy: 'boss', connectedAt: '2027-01-01T00:00:00Z' } } };
  const at = '2027-01-01T00:00:00Z';
  const creds = new Map<string, TenantCredential>([
    ['google_oauth', { tenantId: 't', kind: 'google_oauth', secretEnc: 'e:s', meta: { clientId: 'c' }, updatedBy: 'boss', updatedAt: at }],
    ['inquiry_mailbox', { tenantId: 't', kind: 'inquiry_mailbox', secretEnc: 'e:rest', meta: { email: BOX }, updatedBy: 'boss', updatedAt: at }],
  ]);
  const email = opts.grant === undefined ? BOX : opts.grant;
  if (email) creds.set('inquiry_mailbox_agent', { tenantId: 't', kind: 'inquiry_mailbox_agent', secretEnc: 'e:agent', meta: { email }, updatedBy: 'boss', updatedAt: at });
  const notes: Notification[] = [];
  const audits: string[] = [];
  const users = [{ id: 'boss', email: 'boss@corp.example', displayName: '責任者', roles: ['admin'], status: 'active' }, { id: 'u', email: 'u@corp.example', displayName: '人', roles: ['member'], status: 'active' }];
  const repo = {
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, k: keyof TenantSettings, v: unknown) => { settings = { ...settings, [k]: v }; },
    getTenantCredential: async (_t: string, k: string) => creds.get(k) ?? null,
    saveTenantCredential: async (c: TenantCredential) => { creds.set(c.kind, c); },
    deleteTenantCredential: async (_t: string, k: string) => creds.delete(k),
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((x) => x.id === id) ?? null, listUserGroupIds: async () => [], listTenantIds: async () => ['t'],
    getUserSettings: async () => ({ profile: { timezone: 'Asia/Tokyo' }, notifications: { kinds: {} } }), listKnowledge: async () => [],
    createNotification: async (n: Notification) => { notes.push(n); }, appendAudit: async (a: { action: string }) => { audits.push(a.action); }, getRun: async () => null,
  } as unknown as Repository;
  const box = { encrypt: (s: string) => `e:${s}`, decrypt: (s: string) => s.slice(2) } as never;
  const deps: MailboxDeps = { repo, box, sourceFor: () => 'google', agent: { route: async () => opts.route ?? 'mcp', open: (t, a) => new McpMailbox(g.client, t, a) } };
  const store = new MemoryInquiryStore();
  const held: Date[] = [];
  const turns: string[] = [];
  const service = new InquiryService({
    store, repo, llmFor: async () => new StubLlmProvider(), mailbox: deps,
    patrol: { turn: async (_p, kind) => { turns.push(kind); return true; }, hold: (_p, now) => { held.push(now); } },
  });
  return { ...g, deps, repo, creds, notes, audits, store, service, held, turns, users, box, settings: () => settings };
}

test('窓口を開く: MCP の会社で許可が無ければ、REST で読まずに断る。人が見るだけなら、今の接続で開く', async () => {
  const none = company(() => ok({}), { grant: null });
  await assert.rejects(openMailbox(none.deps, 't'), /AI のための許可がありません/);
  await assert.rejects(openMailbox(company(() => ok({}), { grant: 'old@corp.example' }).deps, 't'), /AI のための許可がありません/, '前の窓口の許可は使わない');
  await assert.rejects(openMailbox(company(() => ok({}), { route: 'stopped' }).deps, 't'), /準備がまだ/);
  const s = company(() => ok({}));
  assert.equal((await openMailbox(s.deps, 't'))?.viaMcp, true);
  assert.equal((await openMailbox(s.deps, 't', 'person'))?.viaMcp, undefined);
  assert.equal((await openMailbox(company(() => ok({}), { route: 'rest' }).deps, 't'))?.viaMcp, undefined);
});

test('窓口のメールを読む: 問い合わせになり、やり取りの無い送信は 1 通ずつ読まない。別名の知らせは出さない', async () => {
  const s = company((c) => (c.tool === 'search_threads' ? ok({ threads: [thread('in1', ['INBOX']), thread('out1', ['SENT'], { sender: BOX })] }) : rawOf(String(c.args['messageId']))));
  const r = await s.service.ingest('t');
  assert.equal(r.created, 1);
  assert.deepEqual(s.calls.map((c) => c.tool), ['search_threads', 'get_message']);
  assert.deepEqual(s.turns, ['inbox']);
  assert.ok(!s.notes.some((n) => /送る設定/.test(n.title)));
  assert.ok(await s.store.mailCursor('t'));
  await s.service.ingest('t', new Date(), { asked: true });
  assert.equal(s.turns.length, 1, '人が頼んだときは、間隔を待たない');
});

test('Google の設定で読めなければ、読んだことにしない。管理者に 1 度だけ知らせ、読めたら元に戻す', async () => {
  let blocked = true;
  const threads = Array.from({ length: 9 }, (_, i) => thread(`in${i}`, ['INBOX']));
  const s = company((c) => (c.tool === 'search_threads' ? ok({ threads }) : blocked ? question() : rawOf(String(c.args['messageId']))));
  assert.equal((await s.service.ingest('t')).created, 0);
  assert.equal(s.calls.filter((c) => c.tool === 'get_message').length, 5, '同じわけで読めないものを、すべては試さない');
  assert.equal(await s.store.mailCursor('t'), null, '読んだ所を進めない');
  assert.equal(s.held.length, 1);
  await s.service.ingest('t');
  const told = s.notes.filter((n) => /AI が読めていません/.test(n.title));
  assert.deepEqual(told.map((n) => n.userId), ['boss']);
  blocked = false;
  assert.ok((await s.service.ingest('t')).created > 0);
  assert.equal(s.settings().inquiries.mailBlockedNotifiedAt, null);
});

test('Google が省いたメールがあれば、管理者に 7 日に 1 度まで知らせる', async () => {
  const s = company(() => ok({ threads: [], omittedContent: { omittedReasonCounts: [{ reason: 'CONFIDENTIAL', omittedCount: 1 }] } }));
  const at = (d: number) => new Date(Date.now() + d * 86_400_000);
  for (const d of [0, 1, 8]) await s.service.ingest('t', at(d));
  assert.equal(s.notes.filter((n) => /AI が読めないメール/.test(n.title)).length, 2);
});

test('切り替える前の下書きに別名が入っていても、承認の画面には、実際に出るアドレスを見せる', async () => {
  const s = company((c) => (c.tool === 'search_threads' ? ok({ threads: [thread('in1', ['INBOX'])] }) : c.tool === 'send_message' ? ok({ id: 'sent-1' }) : rawOf('in1', RAW.replace(`To: ${BOX}`, 'To: sales@corp.example'))));
  await s.service.ingest('t');
  const inquiry = (await s.service.list({ tenantId: 't', userId: 'u' }, { status: 'open' }))[0]!;
  const d = await s.service.draftReply({ tenantId: 't', userId: 'u' }, inquiry.id);
  assert.ok('reply' in d);
  assert.equal(d.reply.from, BOX, '新しい下書きは、初めから本来のアドレス');
  await s.store.updateReply('t', d.reply.id, { from: 'sales@corp.example' } as never);
  const p = await s.service.previewReply({ tenantId: 't', userId: 'u' }, d.reply.id);
  assert.equal(p?.reply.from, BOX);
  const before = s.calls.length;
  assert.ok('sent' in await s.service.sendReply({ tenantId: 't', userId: 'u' }, d.reply.id, p!.digest));
  assert.deepEqual(s.calls.slice(before).map((c) => c.tool), ['send_message'], '送る前に、元のメールを読み直さない');
});

test('窓口の許可は、窓口か AI 用のクライアントを外すと一緒に消える。Google の側で外されたら、管理者に知らせる', async () => {
  const s = company(() => ok({}));
  const revoked: string[] = [];
  const service = new GoogleAgentService({
    repo: s.repo, box: s.box, store: s.store as never, routes: {} as never, client: s.client, meter: s.meter, deployment: 'cloud', preview: true, revoke: async (t) => { revoked.push(t); },
  });
  assert.equal((await service.mailboxGrant('t'))?.email, BOX);
  await service.lostGrant({ tenantId: 't', userId: INQUIRY_MAILBOX_USER }, 'e:older');
  assert.ok(s.creds.has('inquiry_mailbox_agent'), '許可し直した後に、古い失敗で消さない');
  await service.lostGrant({ tenantId: 't', userId: INQUIRY_MAILBOX_USER }, 'e:agent');
  assert.equal(s.creds.has('inquiry_mailbox_agent'), false);
  assert.deepEqual(s.notes.map((n) => n.userId), ['boss']);
  await service.saveMailboxGrant('t', 'boss', BOX.toUpperCase(), 'new');
  assert.equal(await service.disconnectMailbox('t'), true);
  assert.deepEqual(revoked, ['new']);
  assert.equal(await service.disconnectMailbox('t'), false);
});

/** まとめてのメール 1 つと、宛先 3 人。 */
function bulk(over: Partial<BulkMail>) {
  const mail = { id: 'b', tenantId: 't', ownerUserId: 'u', subject: '件名', body: '本文', advertising: false, status: 'sending', fromMailbox: false, byPerson: false, ...over } as BulkMail;
  const rows = ['a', 'b', 'c'].map((x, i) => ({ id: x, contactId: x, seq: i, email: `${x}@client.example`, name: x, company: '', status: 'pending', reason: null, sentAt: null }) as BulkRecipient);
  const store = {
    claim: async () => { const r = rows.find((x) => x.status === 'pending'); if (r) r.status = 'sending'; return r ? { tenantId: 't', ownerUserId: 'u', bulkMailId: 'b', recipientId: r.id } : null; },
    getMail: async () => mail, listRecipients: async () => rows, optedOut: async () => new Set<string>(), updateMail: async (_w: unknown, _i: string, p: Partial<BulkMail>) => { Object.assign(mail, p); },
    setRecipient: async (_w: unknown, id: string, status: BulkRecipient['status'], reason: string | null) => { Object.assign(rows.find((x) => x.id === id)!, { status, reason }); },
  } as unknown as BulkMailStore;
  return { mail, rows, store };
}

test('まとめてのメール: 人が書いたものは今の接続で送る。AI が書いたものが止められたら、残りの人を試さない', async () => {
  const s = company(() => question());
  const by: (string | undefined)[] = [];
  const rest = { sourceFor: () => 'google', mail: { send: async (p: { by?: string }) => { by.push(p.by); return { messageId: 'x' }; } } } as unknown as WorkspaceConnector;
  const connector = new GoogleAgentRoutingConnector(rest, new GoogleMcpConnector(s.client), { of: async () => 'mcp' });
  const person = bulk({ byPerson: true });
  await new BulkMailService({ store: person.store, repo: s.repo, box: s.box, llmFor: async () => new StubLlmProvider() }).processNext(connector, async () => 'https://t.example');
  assert.deepEqual([by, s.calls.length, person.rows[0]!.status], [['person'], 0, 'sent']);
  const ai = bulk({});
  const service = new BulkMailService({ store: ai.store, repo: s.repo, box: s.box, llmFor: async () => new StubLlmProvider() });
  await service.processNext(connector, async () => 'https://t.example');
  assert.equal(s.calls.length, 1);
  assert.deepEqual(ai.rows.map((r) => r.status), ['failed', 'failed', 'failed']);
  assert.match(ai.rows[2]!.reason!, /1 通ずつ本人の確かめ/);
  assert.equal(ai.mail.status, 'done');
  assert.equal(by.length, 1, 'REST では送らない');
});

test('つないでいるかの確かめ: MCP の会社では AI のための許可を見る。ほかの会社では今の接続を見る', async () => {
  const repo = { getGoogleConnection: async () => ({ scopes: ['rest'] }) };
  const p = { tenantId: 't', userId: 'u' };
  const of = (route: 'rest' | 'mcp' | 'stopped', grant: { scopes: string[] } | null) =>
    agentGoogleGrant(new GoogleAgentRoutingConnector({} as never, {} as never, { of: async () => route }, { grant: async () => grant as never }), repo, p);
  assert.equal(await of('mcp', null), null);
  assert.deepEqual([await of('mcp', { scopes: ['ai'] }), await of('rest', null), await agentGoogleGrant({}, repo, p)].map((x) => x?.scopes[0]), ['ai', 'rest', 'rest']);
});

test('見回りの間隔: 会議の記録と窓口の分を足しても、人の頼みごとに残す分には手を付けない', () => {
  const limits = { daily: 5000, reserve: 1000 };
  for (const n of [1, 10, 20, 50]) {
    const units = n * (1440 / calendarPace(n, limits).minutes) * 2 + n * (720 / minutesPace(n, limits).minutes);
    // 会議の準備は 30 分より空けないので、人数がとても多い会社だけは超える（80% で空ける仕組みに任せる）
    if (calendarPace(n, limits).minutes < 30) assert.ok(units <= 4000, `${n} 人: ${units}`);
  }
  assert.equal(inboxPace(false, Date.parse('2027-01-20T10:00:00+09:00')).minutes, 15);
  assert.equal(inboxPace(false, Date.parse('2027-01-20T22:00:00+09:00')).minutes, 60);
});

test('文字起こしの文書を、話した人と発言に分ける。分けられなければ、捨てずに 1 つの発言にする', () => {
  const start = Date.parse('2027-01-20T01:00:00Z');
  const e = parseTranscriptDoc('営業定例 – 文字起こし\n参加者: 田中, 佐藤\n00:00:00\n\n田中: おはようございます。10:30 に出ます\n続きです\n00:05:00\n佐藤：はい', start);
  assert.deepEqual(e, [
    { speaker: '田中', text: 'おはようございます。10:30 に出ます\n続きです', at: '2027-01-20T01:00:00.000Z' }, { speaker: '佐藤', text: 'はい', at: '2027-01-20T01:05:00.000Z' },
  ]);
  assert.deepEqual(parseTranscriptDoc('ただの文', start).map((x) => x.text), ['ただの文']);
  assert.deepEqual(parseTranscriptDoc('  ', start), []);
});

test('会議の記録: 予定に添えられた文字起こしだけを読む。Gemini のメモは使わず、見つからなければそのことを伝える', async () => {
  const at = (min: number) => ({ dateTime: new Date(Date.now() - min * 60_000).toISOString() });
  const doc = (title: string, id: string) => ({ title, fileUrl: `https://docs.google.com/document/d/${id}/edit?usp=x` });
  const events = [
    { id: 'e1', summary: '営業定例', start: at(90), end: at(30), organizer: { self: true }, conferenceUrl: 'https://meet.google.com/x', attachments: [doc('Gemini によるメモ', 'memo-memo-memo'), doc('営業定例 - Transcript', 'doc-doc-doc-1')] },
    { id: 'e2', summary: '歯医者', start: at(80), end: at(20) },
    { id: 'e3', summary: '続いている会議', start: at(30), end: at(-30), conferenceUrl: 'https://meet.google.com/y' },
  ];
  const g = fakeGoogle((c) => (c.tool === 'read_doc' ? { result: { content: [{ type: 'text', text: '田中: 決めました' }] } } : ok({ events })));
  const { meet } = new GoogleMcpConnector(g.client);
  const p = { tenantId: 't', userId: 'u' };
  const ended = await meet.ended!(p, new Date(Date.now() - 3_600_000).toISOString());
  assert.deepEqual(ended.map((m) => [m.id, m.organizerSelf, m.hasTranscript]), [['e1', true, true]]);
  const t = await meet.transcript(p, { query: '営業定例' });
  assert.equal(t?.entries[0]?.text, '決めました');
  assert.equal(g.calls.at(-1)!.args['documentId'], 'doc-doc-doc-1');
  const gaps: string[] = [];
  assert.equal(await withGoogleGaps(() => meet.transcript(p, { query: '役員会' }), (x) => gaps.push(x)), null);
  assert.match(gaps[0]!, /予定の無い会議/);
});

test('資料: MCP の会社では添付を集めず、メールのやり取りだけを、間隔を空けて見る', async () => {
  const g = fakeGoogle(() => ok({ threads: [] }));
  const store = new MemoryLibraryStore();
  const who = { tenantId: 't', userId: 'u' };
  let due = false;
  const watch = new LibraryMailWatch({
    service: { canRead: async () => true } as never, store, mail: new GoogleMcpConnector(g.client).mail, repo: { appendAudit: async () => undefined }, access: async () => true, logger: silentLogger,
    patrol: { isMcp: async () => true, turn: async () => due },
  });
  await watch.setEnabled(who, true);
  await watch.runFor(who);
  assert.equal(g.calls.length, 0);
  due = true;
  await watch.runFor(who);
  assert.ok(g.calls.length > 0 && g.calls.every((c) => c.tool === 'search_threads' && !/has:attachment/.test(String(c.args['query']))));
  assert.match((await watch.state(who)).error, /添付は自動では入りません/);
});

test('見回りの役: 窓口の許可がある会社では、メールの整理の間隔を先に空ける', async () => {
  const s = company(() => ok({}));
  const link = { tenantId: 't', state: 'mcp' as const, checks: {}, checkedAt: null, switchedBy: null, switchedAt: null };
  const agent = fakeGoogle(() => ok({}));
  await agent.store.saveLink(link);
  s.users.splice(0, s.users.length, ...Array.from({ length: 14 }, (_, i) => ({ id: `u${i}`, email: `u${i}@corp.example`, displayName: '人', roles: ['member'], status: 'active' })));
  for (const u of s.users) await agent.store.saveGrant({ tenantId: 't', userId: u.id, refreshTokenEnc: 'e', googleEmail: u.email, scopes: [], connectedAt: '', checkedAt: '' });
  const patrol = new GooglePatrol({ routes: new GoogleAgentRoutes({ store: agent.store, deployment: 'cloud' }), store: agent.store, meter: agent.meter, repo: s.repo });
  assert.equal((await patrol.pace('t', 'mail'))?.minutes, 60);
  s.creds.delete('inquiry_mailbox_agent');
  assert.equal((await patrol.pace('t', 'mail'))?.minutes, 30);
});
