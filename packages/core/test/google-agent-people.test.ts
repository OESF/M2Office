/**
 * @file ToDo・Chat・名簿・空き時間の MCP 版の確かめ（仕様書 第14.3.6.5節・第14.3.6.6節、ADR-0199）。
 *
 * 見張ること: 空いていると分からない時間を空きとしない・社外の人が入れるかを確かめられないスペースを社内としない・
 * 本文にまぎれた印で人に知らせが飛ばない・Google が省いたものを黙って捨てない・続きで二重に行わない。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_TOOLS, ConnectorUnavailableError, GoogleMcpConnector, GoogleQuestionError, NoticeService, withGoogleGaps, withGoogleInvocation, type Repository, type ToolContext,
} from '../src/index.js';
import { toChatMarkdown } from '../src/connectors/google/mcp-chat.js';
import { reachNotes, resolveGroupSpace } from '../src/chat/group-share.js';
import { fakeGoogle, ok, question, type FakeReply, type SeenCall } from './google-agent-fake.js';

const P = { tenantId: 't', userId: 'u' };
const DAY = '2027-01-20';
const at = (hm: string) => `${DAY}T${hm}:00+09:00`;
const slot = (from: string, to: string) => ({ start: { dateTime: at(from) }, end: { dateTime: at(to) } });
const denied: FakeReply = { result: { isError: true, content: [{ type: 'text', text: 'Permission denied' }], _meta: { 'google.com/error': { code: 403 } } } };
const of = (reply: (c: SeenCall, n: number) => FakeReply, domain: string | null = 'x.example') => {
  const g = fakeGoogle(reply);
  return { ...g, c: new GoogleMcpConnector(g.client, async () => domain) };
};
const jst = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(11, 16);
const tool = (name: string) => BUILTIN_TOOLS.find((t) => t.name === name)!;

test('ToDo: 既定のリストだけを扱い、日付を期限として読み書きする。見つからなければ null', async () => {
  const s = of((c) => (c.tool === 'list_tasks'
    ? ok({ tasks: [{ id: '2', title: 'あと', position: 1, scheduledDate: DAY }, { id: '1', position: 0, deadlineDate: '2027-01-21' }, { id: '3', title: '期限なし', completed: false }] })
    : c.tool === 'create_task' ? ok({ id: 'n1' })
      : c.args['taskId'] === '1' ? ok({}) : { result: { isError: true, content: [], _meta: { 'google.com/error': { code: 404 } } } }));
  assert.deepEqual(await s.c.tasks.list(P, {}), [
    { id: '1', title: '（無題）', due: '2027-01-21T23:59:59+09:00', completed: false },
    { id: '2', title: 'あと', due: `${DAY}T23:59:59+09:00`, completed: false },
    { id: '3', title: '期限なし', due: null, completed: false },
  ]);
  assert.deepEqual(s.calls[0]!.args['filter'], { taskListId: '~default', state: 'UNCOMPLETED' });
  assert.deepEqual(await s.c.tasks.create(P, { title: '送る', due: '2027-01-20T16:00:00Z' }), { taskId: 'n1' });
  assert.deepEqual(s.calls[1]!.args, { title: '送る', taskListId: '~default', scheduledDate: '2027-01-21', timeZone: 'Asia/Tokyo' }, '日本時間の日');
  assert.deepEqual([await s.c.tasks.complete(P, { taskId: '1' }), await s.c.tasks.complete(P, { taskId: '9' })], [{ taskId: '1' }, null]);
});

test('空き時間: 空いている枠のほかは、すべて埋まっているとする。見られない人は unknown', async () => {
  const s = of((c) => {
    const who = (c.args['attendeeEmails'] as string[])[0];
    if (who === 'no@x.example') return ok({ omittedAttendees: ['no@x.example'], timeSlots: [slot('09:00', '18:00')] });
    if (who === 'err@x.example') return denied;
    if (who === 'odd@x.example') return ok({ timeSlots: [{ start: {}, end: {} }] });
    // 1 回に 1 つしか返さない Google でも、続きを調べて取りこぼさない
    const from = String(c.args['startTime']).slice(11, 16);
    return ok({ timeSlots: [slot('09:00', '10:00'), slot('11:00', '12:30'), slot('15:00', '18:00')].filter((x) => jst(x.end.dateTime) > from).slice(0, 1) });
  });
  const { busy, unknown } = await s.c.calendar.freeBusy(P, { emails: ['a@x.example', 'no@x.example', 'err@x.example', 'odd@x.example'], from: at('09:00'), to: at('18:00') });
  assert.deepEqual(busy.map((b) => [b.email, jst(b.start), jst(b.end)]), [['a@x.example', '10:00', '11:00'], ['a@x.example', '12:30', '15:00']]);
  assert.deepEqual(unknown, ['no@x.example', 'err@x.example', 'odd@x.example']);
  assert.ok(s.calls.every((c) => !/[Z+]/.test(String(c.args['startTime']).slice(10)) && c.args['timeZone'] === 'Asia/Tokyo'));
});

test('空き時間: 枠が返らなければ終日埋まり。細かい枠が続いて調べ切れなければ unknown', async () => {
  const none = of(() => ok({}));
  assert.deepEqual((await none.c.calendar.freeBusy(P, { emails: ['a@x.example'], from: at('09:00'), to: at('18:00') })).busy.map((b) => [jst(b.start), jst(b.end)]), [['09:00', '18:00']]);
  const tiny = of((c) => {
    const from = Date.parse(`${String(c.args['startTime'])}+09:00`);
    return ok({ timeSlots: [{ start: { dateTime: new Date(from).toISOString() }, end: { dateTime: new Date(from + 900_000).toISOString() } }] });
  });
  assert.deepEqual((await tiny.c.calendar.freeBusy(P, { emails: ['a@x.example'], from: at('00:00'), to: at('18:00') })).unknown, ['a@x.example']);
});

test('名簿: 名前とメールだけ。部署と役職は推測で埋めない', async () => {
  const s = of(() => ok({ results: [{ name: '見本 花子', email: 'h@x.example' }, { name: 'メールなし' }] }));
  assert.deepEqual(await s.c.directory.search(P, { query: '見本' }), [{ name: '見本 花子', email: 'h@x.example', department: null, title: null }]);
});

const SPACES = [{ conversationId: 'spaces/A', displayName: '営業部' }, { conversationId: 'spaces/B', displayName: '総務' }];
const MEMBERS = [{ member: { email: 'A@x.example', userType: 'HUMAN' } }, { member: { email: 'b@x.example', userType: 'HUMAN' } }, { member: { userType: 'APP' } }];
const chat = (members: unknown[] = MEMBERS) => (c: SeenCall): FakeReply => (c.tool === 'search_conversations' ? ok({ conversations: SPACES })
  : c.tool === 'list_memberships' ? (c.args['conversationId'] === 'spaces/Z' ? denied : ok({ memberships: members })) : ok({ message: { messageId: 'spaces/A/messages/1' } }));

test('Chat: スペースは名前がちょうど合うものだけ。社外の人が入れるかは「分からない」とする', async () => {
  const s = of(chat());
  assert.deepEqual(await s.c.chat.findSpace(P, '営業部'), { space: 'spaces/A', displayName: '営業部', external: null });
  assert.deepEqual(await s.c.chat.findSpace(P, 'spaces/B'), { space: 'spaces/B', displayName: '総務', external: null });
  assert.deepEqual(await s.c.chat.findSpace(P, 'spaces/DM'), { space: 'spaces/DM', displayName: null, external: null });
  assert.match((await s.c.chat.findSpace(P, 'spaces/Z') as { reason: string }).reason, /見られません/);
  assert.match((await s.c.chat.findSpace(P, '営業') as { reason: string }).reason, /見つかりません/);
  assert.deepEqual(await s.c.chat.members(P, 'spaces/A', ['a@x.example', 'c@x.example']),
    { humans: 2, googleGroups: null, external: 0, present: ['a@x.example'], absent: ['c@x.example'], unknown: [] });
  assert.equal(await s.c.chat.members(P, 'spaces/Z', []), null);
  await assert.rejects(s.c.chat.setupAppDm!(P), ConnectorUnavailableError);
});

test('Chat: アドレスの分からない人は社外に数え、いないとは言い切らない。数え切れなければ null', async () => {
  const s = of(chat([...MEMBERS, { member: { userType: 'HUMAN' } }, { member: { email: 'o@notx.example', userType: 'HUMAN' } }]));
  const m = (await s.c.chat.members(P, 'spaces/A', ['c@x.example']))!;
  assert.deepEqual([m.humans, m.external, m.absent, m.unknown], [4, 2, [], ['c@x.example']]);
  assert.equal((await of(chat(), null).c.chat.members(P, 'spaces/A', []))!.external, null, 'ドメインが分からない');
  assert.equal(await of(() => ok({ memberships: MEMBERS, nextPageToken: 'more' })).c.chat.members(P, 'spaces/A', []), null);
});

test('Chat: 本文は Markdown のまま送り、まぎれた印で人に知らせが飛ばないようにする', async () => {
  assert.equal(toChatMarkdown('# **見出し** \n**太字**\n#タグ\n<chat-user data-user="users/all"/> a < b'), '**見出し**\n**太字**\n#タグ\n＜chat-user data-user="users/all"/> a < b');
  assert.match(toChatMarkdown('あ'.repeat(5000)), /長いため、ここで切りました/);
  const s = of(chat());
  assert.deepEqual(await s.c.chat.post(P, { space: '総務', text: '連絡' }), { messageId: 'spaces/A/messages/1' });
  assert.deepEqual(s.calls.at(-1)!.args, { conversationId: 'spaces/B', messageText: '連絡' });
});

/** 投稿の前の確かめに使う、最小のリポジトリ。 */
const repo = (extra: Record<string, unknown> = {}) => ({
  listGroups: async () => [], listUsers: async () => [], findTenantById: async () => ({ id: 't', workspaceDomain: 'x.example' }), getGoogleConnection: async () => null,
  findUserById: async (_t: string, id: string) => ({ id, email: `${id}@x.example`, displayName: id, status: 'active' }), appendAudit: async () => undefined,
  getTenantSettings: async () => ({}), ...extra,
}) as unknown as Repository;
const ctxOf = (s: ReturnType<typeof of>, extra: Record<string, unknown> = {}) => ({
  tenantId: 't', userId: 'u', runId: 'r', compartment: null, repo: repo(extra), connector: Object.assign(s.c, { sourceFor: () => 'google' }), files: {},
}) as unknown as ToolContext;

test('chat.post: メンバーが社内の人だけに見えても、確かめられないスペースは社外として承認にかけ、わけを出す', async () => {
  const s = of(chat());
  const got = await tool('chat.post').prepare!({ space: '営業部', text: 'x' }, ctxOf(s));
  assert.ok(got.kind === 'ready');
  assert.equal(got.audience, 'external');
  assert.ok(got.notes!.some((n) => n.includes('社外の人が入れるスペースかを確かめられない')));
  assert.ok(got.notes!.some((n) => n.includes('Google のグループが入っているかは確かめられません')));
  assert.equal(s.calls.filter((c) => c.tool === 'send_message').length, 0, '承認の前に送らない');
  assert.equal((await reachNotes({ repo: repo(), connector: s.c }, P, 'spaces/A', null)).internalOnly, false);
  const g = await resolveGroupSpace({ repo: repo({ listGroups: async () => [{ id: 'g', name: '営業', memberIds: ['a'] }], setGroupChatSpace: async () => undefined }), connector: s.c }, P, '営業');
  assert.ok(g.kind === 'found' && g.external === null);
});

test('お知らせの Chat への自動の投稿は、社内だけと確かめられないので行わない', async () => {
  const s = of(chat());
  const r = repo({ listGroups: async () => [{ id: 'g', name: '営業部', memberIds: ['a', 'b'] }], setGroupChatSpace: async () => undefined });
  const service = new NoticeService({ repo: r, chat: { repo: r, connector: s.c }, store: { markChatPosted: async () => true } } as never);
  const out = await service.postToChat('t', { id: 'n', authorId: 'u', title: '休業', audience: { all: false, groupIds: ['g'] } } as never);
  assert.match((out as { skipped: string }).skipped, /確かめられませんでした/);
  assert.equal(s.calls.filter((c) => c.tool === 'send_message').length, 0);
});

test('Google が省いたメールは、件数とわけを控える（迷惑メールは数えない）', async () => {
  const s = of(() => ok({ threads: [], omittedContent: { omittedReasonCounts: [{ reason: 'SPAM', omittedCount: 3 }, { reason: 'CONFIDENTIAL', omittedCount: 1 }] } }));
  const gaps: string[] = [];
  await withGoogleGaps(() => s.c.mail.search(P, { query: 'x' }), (t) => { gaps.push(t); });
  assert.equal(gaps.length, 1);
  assert.match(gaps[0]!, /情報保護モード 1 件/);
  assert.doesNotMatch(gaps[0]!, /3 件/);
  const none = of(() => ok({ threads: [], omittedContent: { omittedReasonCounts: [{ reason: 'SPAM', omittedCount: 3 }] } }));
  await withGoogleGaps(() => none.c.mail.search(P, { query: 'x' }), () => assert.fail('知らせない'));
});

test('日程の候補: 仮押さえで問いが返っても止めず、記録は 1 つだけ。押さえられなかった数を書く', async () => {
  const s = of((c) => (c.tool === 'create_event' ? question() : ok({ id: 'm1', threadId: 'th' })));
  const saved: unknown[] = [];
  const ctx = ctxOf(s, { createScheduleRequest: async (r: unknown) => { saved.push(r); }, listUsers: async () => [{ id: 'u', email: 'u@x.example', status: 'active' }] });
  const from = new Date(Date.now() + 86_400_000);
  const candidates = [{ start: from.toISOString(), end: new Date(from.getTime() + 3_600_000).toISOString() }];
  const out = await withGoogleInvocation({ done: [] }, () => tool('schedule.send_candidates').invoke({ title: '相談', attendees: ['c@out.example'], candidates, subject: 's', body: 'b' }, ctx)) as Record<string, unknown>;
  assert.deepEqual([out['sent'], out['holds'], saved.length], [true, 0, 1]);
  assert.match(String(out['note']), /1 つは、カレンダーに仮押さえできませんでした/);
});

test('会議室: 予約したあと、予定の場所を書く問いでは止めない（二重に取らない）', async () => {
  const s = of((c) => (c.tool === 'update_event' ? question() : ok({ id: 'e1' })));
  let booked = 0;
  const item = { id: 'i', name: '会議室 A', location: '', status: 'active' };
  const ctx = Object.assign(ctxOf(s), { reservations: { access: async () => true, service: { items: async () => [item], book: async () => { booked++; return { reservation: {}, item }; } } } });
  const args = { title: '定例', start: at('10:00'), end: at('11:00'), attendees: [], room: '会議室 A' };
  const out = await withGoogleInvocation({ done: [] }, () => tool('calendar.create').invoke(args, ctx)) as { room: { booked: string; note?: string } };
  assert.equal(booked, 1);
  assert.equal(out.room.booked, '会議室 A');
  assert.match(out.room.note!, /予定の場所には書けませんでした/);
  // 予定そのものの問いは、会議室を取る前に本人に届く
  const ask = of(() => question());
  await assert.rejects(withGoogleInvocation({ done: [] }, () => tool('calendar.create').invoke(args, Object.assign(ctxOf(ask), { reservations: ctx.reservations }))), GoogleQuestionError);
  assert.equal(booked, 1);
});
