/**
 * @file 段 C1 で作り直す、お知らせの道具（`announcements.draft`・`revise`・`recipients`・`submit`・`publish`）の単体テスト
 * （仕様書 第54.4.2節・第54.4.5節、Q-465・Q-466）。
 *
 * - 見本のデータ（メモリの店とサービス）で、行えたときと行えなかったとき（業務が切られている・見つからない・下書きでない・
 *   本人の下書きが無い・決まった値が読めない など）の両方を呼び、返したものが定義に合う（`checkToolReturns` が空）ことを確かめる
 * - 作ったもの・始めた作業の ID（お知らせの ID・承認を待つ実行の ID）を返し、その ID で次の道具を指せることを確かめる
 * - ID を省いたときは頼んだ本人の下書きだけを選び、ほかの人の下書きは暗に選ばないことを確かめる
 * - 決まった値（題名・本文・期間・予約・出し先）は推論で変えずに下書きに入ることを確かめる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import {
  ANNOUNCEMENT_TOOLS, AnnouncementService, MemoryAnnouncementStore, MockLineClient, StubLlmProvider, announcementDigest, checkToolReturns,
  type AnnouncementMail, type Repository, type Tool, type ToolContext,
} from '../src/index.js';

/** 道具を呼び、返したものが定義に合うことを確かめる。 */
async function call(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, any>> {
  const tool: Tool | undefined = ANNOUNCEMENT_TOOLS.find((t) => t.name === name);
  assert.ok(tool, `${name} が見つかりません`);
  assert.ok(tool.returns, `${name} に返すものの定義がありません`);
  for (const [k, s] of Object.entries(tool.returns.properties)) assert.ok(s.description, `${name}.${k} に説明がありません`);
  const out = await tool.invoke(args, ctx);
  assert.deepEqual(checkToolReturns(tool.returns, out), [], `${name} が約束と違う形で返しました`);
  return out as Record<string, any>;
}

/** 行えなかった結果か（理由は reason）。 */
function assertFailed(out: Record<string, any>, name: string, reason?: RegExp): void {
  assert.equal(out['available'], false, `${name} は行えなかったはず`);
  assert.equal(typeof out['reason'], 'string', `${name} の理由が reason にありません`);
  if (reason) assert.match(out['reason'], reason);
}

const T = 't1';

/** 記憶だけのメールの口（`announcements.test.ts` と同じ作り）。 */
function fakeMail(people: { contactId: string; name: string }[]): AnnouncementMail {
  const one = (p: { contactId: string; name: string }) => ({ ...p, company: '株式会社ベータ', email: `${p.contactId}@example.com` });
  return {
    available: async () => true,
    suggest: async () => people.map(one),
    recipients: async (_t, _u, ids) => people.filter((p) => ids.includes(p.contactId)).map(one),
    pool: async () => people.map(one),
    sender: async () => '窓口のアカウント（info@example.com）',
    send: async (_t, _u, m) => ({ bulkMailId: 'bulk-1', queued: m.contactIds.length, excluded: 0 }),
  };
}

/** お知らせの見本の環境（`announcements.test.ts` と同じ作り）。LINE をつなぎ、サイネージはつながない。 */
function setup(opts: { mail?: boolean } = {}) {
  MockLineClient.clear();
  let enabled = true;
  const settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社アルファ商事', shortName: 'アルファ', phone: '03-0000-0000' },
    announcements: { enabled: true, webPublish: 'publish', webCategory: 'お知らせ', screens: null },
    inquiries: { ...DEFAULT_TENANT_SETTINGS.inquiries, line: { botName: '見本', basicId: '@mock', connectedBy: 'boss', connectedAt: '2026-10-01T00:00:00Z' } },
  };
  const repo = {
    getTenantSettings: async () => settings,
    saveTenantSettings: async () => undefined,
    getTenantCredential: async (_t: string, kind: string) => (kind === 'line'
      ? { tenantId: T, kind: 'line', secretEnc: `enc:${JSON.stringify({ secret: 's', token: '' })}`, meta: { mock: true }, updatedBy: 'boss', updatedAt: '' }
      : null),
    findTenantById: async () => ({ id: T, name: '株式会社アルファ商事' }),
    listUsers: async () => [
      { id: 'u1', displayName: '佐藤', roles: ['member'], status: 'active' },
      { id: 'u2', displayName: '田中', roles: ['member'], status: 'active' },
    ],
    listUserGroupIds: async () => [],
    listTenantIds: async () => [T],
    getUserSettings: async () => ({ notifications: { kinds: { announcement: true } } }),
    createNotification: async () => undefined,
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const box = { encrypt: (v: string) => `enc:${v}`, decrypt: (v: string) => v.slice(4) } as never;
  const store = new MemoryAnnouncementStore();
  const started: { userId: string; announcementId: string }[] = [];
  const service = new AnnouncementService({
    store, repo, box, llmFor: async () => new StubLlmProvider(), line: { repo, box, sourceFor: () => 'mock' },
    submitter: async (_t, userId, announcementId) => { started.push({ userId, announcementId }); return `run-${started.length}`; },
    runStatus: async () => 'waiting_approval',
    ...(opts.mail ? { mail: fakeMail([{ contactId: 'c1', name: '佐藤' }, { contactId: 'c2', name: '鈴木' }, { contactId: 'c3', name: '高橋' }]) } : {}),
  });
  const ctx = (userId = 'u1'): ToolContext => ({
    tenantId: T, userId, runId: 'run-0', compartment: null, repo, files: {} as ToolContext['files'], connector: {} as ToolContext['connector'],
    announcements: { service, access: async () => (enabled ? settings.announcements : null) },
  });
  return { service, store, ctx, started, off: () => { enabled = false; } };
}

test('announcements.draft: お知らせの ID と画面の場所を返し、下書きを本当に作る', async () => {
  const { store, ctx } = setup();
  const made = await call('announcements.draft', { request: '年末年始の休業のお知らせを出して。12/28〜1/5' }, ctx());
  assert.equal(made['available'], true);
  assert.equal(typeof made['announcementId'], 'string');
  assert.equal(made['path'], `/announcements/${made['announcementId']}`, '画面の場所は残す');
  const saved = await store.get(T, made['announcementId']);
  assert.ok(saved, '下書きが本当に作られた');
  assert.equal(saved.createdBy, 'u1');
  assert.equal(saved.title, made['title']);
  assert.equal(made['status'], '下書き');
});

test('announcements.draft: 決まった値（題名・本文・期間・予約・出し先）は推論で変えずに入れる', async () => {
  const { store, ctx } = setup();
  const publishAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const made = await call('announcements.draft', {
    request: '年末年始の休業のお知らせ 12/28〜1/5',
    title: '冬季休業のご案内', body: '12 月 29 日から 1 月 4 日まで休業します。', startDate: '2027-12-29', endDate: '2028-01-04', publishAt, channels: ['LINE'],
  }, ctx());
  assert.equal(made['available'], true);
  const a = (await store.get(T, made['announcementId']))!;
  assert.equal(a.title, '冬季休業のご案内', '頼みの文から読んだ題名でなく、渡した題名');
  assert.equal(a.body, '12 月 29 日から 1 月 4 日まで休業します。');
  assert.equal(a.startDate, '2027-12-29', '頼みの文の 12/28 でなく、渡した期間');
  assert.equal(a.endDate, '2028-01-04');
  assert.equal(a.publishAt, publishAt);
  assert.deepEqual(a.channels, ['line'], '出し先の名前（LINE）も受け取る');
  assert.equal(a.texts.web.title, '冬季休業のご案内', 'Web の記事の題名も渡した題名');
  assert.match(a.texts.line, /冬季休業のご案内/, 'LINE の文は渡した値から作る');
  assert.equal(made['channels'][0], 'LINE');

  // 頼みの文が無くても、題名か本文があれば作る
  const only = await call('announcements.draft', { title: '駐車場の工事のお知らせ', body: '来月から駐車場を工事します。' }, ctx());
  assert.equal(only['available'], true);
  assert.equal((await store.get(T, only['announcementId']))!.title, '駐車場の工事のお知らせ');
});

test('announcements.draft: 行えなかったとき（業務を切っている・頼みが無い・決まった値が読めない・つないでいない出し先）', async () => {
  const { store, ctx, off } = setup();
  assertFailed(await call('announcements.draft', {}, ctx()), 'announcements.draft', /どんなお知らせか/);
  assertFailed(await call('announcements.draft', { request: '休業 12/28〜1/5', startDate: '12月28日' }, ctx()), 'announcements.draft', /日付が読めません/);
  assertFailed(await call('announcements.draft', { request: '休業', startDate: '2027-12-29', endDate: '2027-12-01' }, ctx()), 'announcements.draft', /終わりが始めより前/);
  assertFailed(await call('announcements.draft', { request: '休業', publishAt: '2020-01-01T00:00:00Z' }, ctx()), 'announcements.draft', /過ぎています/);
  assertFailed(await call('announcements.draft', { request: '休業', title: 'あ'.repeat(81) }, ctx()), 'announcements.draft', /80 字/);
  assertFailed(await call('announcements.draft', { request: '休業', channels: ['fax'] }, ctx()), 'announcements.draft', /出し先が読めません/);
  assertFailed(await call('announcements.draft', { request: '休業', channels: ['signage'] }, ctx()), 'announcements.draft', /サイネージの画面は、いま出し先にできません/);
  assert.equal(await store.count(T), 0, '行えなかったときは下書きを作らない');
  off();
  assertFailed(await call('announcements.draft', { request: '休業のお知らせ' }, ctx()), 'announcements.draft', /使えません/);
});

test('announcements.revise: ID で指したお知らせを直し、ID を省けば本人の下書きだけを選ぶ', async () => {
  const { store, ctx } = setup();
  const mine = await call('announcements.draft', { request: '夏季休業のお知らせ 8/13〜8/16' }, ctx('u1'));
  const others = await call('announcements.draft', { request: '臨時休業のお知らせ 10/10' }, ctx('u2'));
  const at = new Date(Date.now() + 3 * 86_400_000).toISOString();

  // ID を省くと、u2 の下書きの方が新しくても、u1 の下書きを直す
  const implicit = await call('announcements.revise', { publishAt: at }, ctx('u1'));
  assert.equal(implicit['available'], true);
  assert.equal(implicit['announcementId'], mine['announcementId']);
  assert.equal((await store.get(T, mine['announcementId']))!.publishAt, at);
  assert.equal((await store.get(T, others['announcementId']))!.publishAt, null, 'ほかの人の下書きは暗に選ばない');

  // ID で指せば、ほかの人が作った下書きも直せる（画面と同じ決まり）
  const byId = await call('announcements.revise', { announcementId: others['announcementId'], publishAt: at }, ctx('u1'));
  assert.equal(byId['announcementId'], others['announcementId']);
  assert.equal((await store.get(T, others['announcementId']))!.publishAt, at);

  // 行えなかったとき
  assertFailed(await call('announcements.revise', { announcementId: 'nothing', instruction: '丁寧に' }, ctx()), 'announcements.revise', /見つかりません/);
  assertFailed(await call('announcements.revise', { instruction: '丁寧に' }, ctx('u3')), 'announcements.revise', /あなたが作った下書きがありません/);
  assertFailed(await call('announcements.revise', { announcementId: mine['announcementId'], publishAt: 'あした' }, ctx()), 'announcements.revise', /読めません/);
  await store.update(T, mine['announcementId'], { status: 'published' });
  assertFailed(await call('announcements.revise', { announcementId: mine['announcementId'], instruction: '丁寧に' }, ctx()), 'announcements.revise', /下書きのときだけ/);
});

test('announcements.recipients: ID で指した下書きの宛先を直し、ID を省けば本人の下書きだけを選ぶ', async () => {
  const { store, ctx } = setup({ mail: true });
  const mine = await call('announcements.draft', { request: '年末年始の休業のお知らせ 12/28〜1/5' }, ctx('u1'));
  const others = await call('announcements.draft', { request: '夏季休業のお知らせ 8/13〜8/16' }, ctx('u2'));
  assert.deepEqual((await store.get(T, mine['announcementId']))!.mailContactIds, ['c1', 'c2', 'c3']);

  const implicit = await call('announcements.recipients', { request: '高橋は外して' }, ctx('u1'));
  assert.equal(implicit['available'], true);
  assert.equal(implicit['announcementId'], mine['announcementId']);
  assert.equal(implicit['path'], `/announcements/${mine['announcementId']}`);
  assert.deepEqual((await store.get(T, mine['announcementId']))!.mailContactIds, ['c1', 'c2']);
  assert.deepEqual((await store.get(T, others['announcementId']))!.mailContactIds, ['c1', 'c2', 'c3'], 'ほかの人の下書きは暗に選ばない');

  const byId = await call('announcements.recipients', { announcementId: others['announcementId'], request: '鈴木は外して' }, ctx('u1'));
  assert.equal(byId['announcementId'], others['announcementId']);
  assert.deepEqual((await store.get(T, others['announcementId']))!.mailContactIds, ['c1', 'c3']);

  assertFailed(await call('announcements.recipients', { request: '高橋は外して' }, ctx('u3')), 'announcements.recipients', /あなたが作った下書きがありません/);
  assertFailed(await call('announcements.recipients', { announcementId: 'nothing', request: '高橋は外して' }, ctx()), 'announcements.recipients', /見つかりません/);
  assertFailed(await call('announcements.recipients', { announcementId: mine['announcementId'], request: 'よろしく' }, ctx()), 'announcements.recipients', /読み取れません/);
  const lineOnly = await call('announcements.draft', { request: '臨時休業のお知らせ 10/10', channels: ['line'] }, ctx('u1'));
  assertFailed(await call('announcements.recipients', { announcementId: lineOnly['announcementId'], request: '高橋は外して' }, ctx()), 'announcements.recipients', /メールを出し先にしていません/);
});

test('announcements.submit: 承認を待つ実行の ID と状態を返して待たない。ID を省けば本人の下書きだけを選ぶ', async () => {
  const { store, ctx, started } = setup();
  const mine = await call('announcements.draft', { request: '夏季休業のお知らせ 8/13〜8/16' }, ctx('u1'));
  const others = await call('announcements.draft', { request: '臨時休業のお知らせ 10/10' }, ctx('u2'));

  const sub = await call('announcements.submit', {}, ctx('u1'));
  assert.equal(sub['available'], true);
  assert.equal(sub['announcementId'], mine['announcementId'], 'ほかの人の新しい下書きでなく、本人の下書き');
  assert.equal(sub['runId'], 'run-1');
  assert.equal(sub['status'], '承認待ち');
  assert.deepEqual(started, [{ userId: 'u1', announcementId: mine['announcementId'] }]);
  const saved = (await store.get(T, mine['announcementId']))!;
  assert.equal(saved.status, 'awaiting');
  assert.equal(saved.runId, 'run-1', 'お知らせに実行を記録した');
  assert.equal((await store.get(T, others['announcementId']))!.status, 'draft', 'ほかの人の下書きは暗に選ばない');

  // もう一度頼んでも重ねて始めず、待っている実行を返す（失敗ではない）
  const again = await call('announcements.submit', { announcementId: mine['announcementId'] }, ctx('u1'));
  assert.equal(again['available'], true);
  assert.equal(again['runId'], 'run-1');
  assert.equal(started.length, 1);

  // ID で指せば、ほかの人の下書きも進められる
  const byId = await call('announcements.submit', { announcementId: others['announcementId'] }, ctx('u1'));
  assert.equal(byId['announcementId'], others['announcementId']);
  assert.equal(byId['runId'], 'run-2');

  // 行えなかったとき
  assertFailed(await call('announcements.submit', {}, ctx('u1')), 'announcements.submit', /あなたが作った下書きがありません/);
  assertFailed(await call('announcements.submit', { announcementId: 'nothing' }, ctx()), 'announcements.submit', /見つかりません/);
  const empty = await call('announcements.draft', { request: '新しいサービスのお知らせ' }, ctx('u1'));
  await store.update(T, empty['announcementId'], { channels: [] });
  const noChannel = await call('announcements.submit', { announcementId: empty['announcementId'] }, ctx('u1'));
  assertFailed(noChannel, 'announcements.submit', /出し先がありません/);
  assert.equal(noChannel['announcementId'], empty['announcementId'], '進められなかったお知らせを返す');
});

test('announcements.publish: 出したお知らせの ID と出し先ごとの結果を返す。行えなかったときは理由', async () => {
  const { store, ctx, off } = setup();
  const made = await call('announcements.draft', { request: '年末年始の休業のお知らせ 12/28〜1/5', channels: ['web', 'line'] }, ctx());
  const id = made['announcementId'] as string;
  const digest = announcementDigest((await store.get(T, id))!);

  assertFailed(await call('announcements.publish', { announcementId: id, digest: 'old' }, ctx()), 'announcements.publish', /承認した後に/);
  assertFailed(await call('announcements.publish', { announcementId: 'nothing', digest }, ctx()), 'announcements.publish', /見つかりません/);
  assertFailed(await call('announcements.publish', { digest }, ctx()), 'announcements.publish', /ID がありません/);

  const out = await call('announcements.publish', { announcementId: id, digest }, ctx());
  assert.equal(out['available'], true);
  assert.equal(out['announcementId'], id);
  assert.equal(out['status'], '出した');
  assert.deepEqual(out['outputs'].map((o: { channel: string; status: string }) => [o.channel, o.status]).sort(), [['LINE', 'done'], ['Web サイト', 'done']]);
  assert.equal((await store.get(T, id))!.status, 'published', '本当に出した');
  assertFailed(await call('announcements.publish', { announcementId: id, digest }, ctx()), 'announcements.publish', /もう出しています/);

  off();
  assertFailed(await call('announcements.publish', { announcementId: id, digest }, ctx()), 'announcements.publish', /使えません/);
  for (const name of ['announcements.revise', 'announcements.recipients', 'announcements.submit']) {
    assertFailed(await call(name, { request: '高橋は外して' }, ctx()), name, /使えません/);
  }
});
