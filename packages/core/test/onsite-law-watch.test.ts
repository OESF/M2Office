/**
 * @file ローカルの形での制度の見回り（仕様書 第59.13節、ADR-0210、移行 285）の確かめ。
 *
 * 入れた会社だけで動く・確かめられたものだけ中身を届ける・言い切れないものは届けず画面に並べる・人が確かめていないことを添える・
 * 更新で届いた知らせに置き換える・読めないことを 1 度だけ知らせる・データベースの許しはローカルの形だけ。
 */

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, TAX_RATE_TABLE, type LawBulletin, type LawBulletinPost, type LawTriage, type TenantSettings } from '@m2office/shared';
import {
  bulletinBody, bulletinOurs, LawBulletinService, LawWatch, MockPageFetcher, lawNotices, MemoryLawBulletinStore, MemoryLawNoticeStore, MemoryLawWatchStore, onsiteLawAi, onsiteLawView, onsiteText, PostgresLawBulletinStore, PostgresLawWatchStore,
  readOnsiteLawSwitch, runOnsiteLawWatch, sendOnsiteBulletins, writeOnsiteLawSwitch, type LlmProvider, type NewLawBulletin, type NewLawChange,
} from '../src/index.js';
import { dbTest } from './db.js';

const URL_NTA = 'https://www.nta.go.jp/x.htm';
const MATERIAL = '令和９年４月１日から、控除の上限が 40 万円になります。対象になるのは、この日より後に支払ったものです。くわしくは、税務署にお尋ねください。';
const change = (id: string, over: Partial<NewLawChange> = {}): NewLawChange => ({
  id, dedupeKey: id, sourceId: 'nta', kind: 'build', title: '控除の見直し', what: '上限が変わる', quote: '', url: URL_NTA, publishedOn: null, stage: 'promulgated', from: '2027-04-01', to: null,
  boundary: '', audience: '', areas: ['accounting'], taxRows: [], unverified: [], ...over,
});
const draft = (changeId: string, over: Partial<NewLawBulletin> = {}): NewLawBulletin => ({
  changeId, title: '控除の上限が上がります', what: '40 万円になります。', todo: '対象はありますか。', from: '2027-04-01', to: null, boundaryOn: null, areas: ['accounting'], facts: ['employees'],
  source: { title: '公式の題名', url: URL_NTA, quote: '', checkedOn: '2026-12-24' }, material: MATERIAL, unverified: [], ...over,
});
const triage = (verdict: LawTriage['verdict']): LawTriage => ({ verdict, why: 'わけ', quote: '', areas: ['accounting'], articles: [], readAll: true, clear: false, hold: '' });
const TODAY = '2026-12-24';

async function tempDir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'm2o-law-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('文: 確かめられたものはそのまま。確かめられなければ、公式の題名だけにし、確かでない日付も付けない', () => {
  const b = { ...draft('a'), id: 'b' } as unknown as LawBulletin;
  assert.equal(onsiteText({ unverified: [] }, b, MATERIAL).what, '40 万円になります。');
  const plain = onsiteText({ unverified: [] }, { ...b, unverified: ['数（50 万）'] }, MATERIAL);
  assert.deepEqual([plain.title, plain.todo, plain.from, plain.facts, /40/.test(plain.what)], ['公式の題名', '', '2027-04-01', [], false]);
  assert.equal(onsiteText({ unverified: ['率'] }, b, MATERIAL).title, '公式の題名');
  assert.equal(onsiteText({ unverified: ['日付'] }, b, MATERIAL).from, null);
  assert.equal(onsiteText({ unverified: ['率'] }, { ...b, from: '2027-05-01' }, MATERIAL).from, null, '元の文に無い日付');
});

test('届ける: 関わるとしたものだけ。対応していないとは言い切らない。更新で届いたものと同じなら出さない', async () => {
  const [store, bulletins] = [new MemoryLawWatchStore(), new MemoryLawBulletinStore()];
  for (const c of [change('build'), change('sure', { kind: 'notice' }), change('unsure', { kind: 'notice' }), change('dup')]) await store.addChange(c);
  for (const id of ['build', 'sure', 'dup']) await store.saveTriage(id, triage('relevant'));
  await store.addChange(change('guess', { kind: 'build' }));
  await bulletins.add(draft('guess'));
  await store.saveTriage('unsure', triage('unsure'));
  for (const id of ['build', 'sure', 'unsure']) await bulletins.add(draft(id));
  await bulletins.add(draft('dup', { from: '2027-10-01' }));
  const confirmed = { from: '2027-10-01', source: { url: URL_NTA } } as LawBulletinPost;
  assert.equal(await sendOnsiteBulletins(store, bulletins, TAX_RATE_TABLE, TODAY, [confirmed]), 2);
  assert.deepEqual((await bulletins.list()).map((b) => [b.changeId, b.state]).sort(), [['build', 'sent'], ['dup', 'dismissed'], ['guess', 'draft'], ['sure', 'sent'], ['unsure', 'draft']]);
  assert.equal((await bulletins.posts()).find((p) => p.from === '2027-04-01')!.ours, '');
  assert.equal(bulletinOurs({ ...change('x'), status: 'dev' } as never, TAX_RATE_TABLE, TODAY, false), '対応は、M2Office の更新で届きます。');
  assert.equal(await sendOnsiteBulletins(store, bulletins, TAX_RATE_TABLE, TODAY, [confirmed]), 0, '2 度は出さない');
  assert.match(bulletinOurs({ ...change('x'), status: 'dev' } as never, TAX_RATE_TABLE, TODAY), /まだ対応していません/, 'クラウドの形は変わらない');
});

test('通し: 見回りが変更を下書きし、そのまま会社に届く形になる。同じ時刻には 2 度見回らない', async (t) => {
  const dir = await tempDir(t);
  await writeOnsiteLawSwitch(dir, { on: true, by: 'u', at: '' });
  const [store, bulletins] = [new MemoryLawWatchStore(), new MemoryLawBulletinStore()];
  await store.addChange(change('a'));
  const llm = { name: 'local', complete: async () => ({ text: JSON.stringify({ verdict: 'relevant', why: 'x', quote: '', basis: '令和９年４月１日から、控除の上限が 40 万円になります。', title: '控除の上限が上がります', what: '上限が 40 万円になります。', todo: '', areas: ['accounting'], facts: [] }), tokensUsed: 1 }) } as unknown as LlmProvider;
  const now = () => new Date('2026-12-24T00:00:00Z');
  const watch = new LawWatch({ store, bulletins, sources: [], now, ai: () => onsiteLawAi(async () => llm), fetcher: new MockPageFetcher({ [URL_NTA]: { body: `<html><head><title>公式</title></head><body><main><p>${MATERIAL}</p></main></body></html>` } }) });
  const tick = () => runOnsiteLawWatch({ dir, watch, store, bulletins, now, taxRates: async () => TAX_RATE_TABLE, bundled: [], notify: async () => undefined });
  assert.equal(await tick(), true);
  assert.deepEqual((await bulletins.posts()).map((p) => [p.title, p.from, p.source.url]), [['控除の上限が上がります', '2027-04-01', URL_NTA]]);
  assert.equal(await tick(), false);
});

test('入り切り: 入れるまで見回らない。1 つも読めなければ、読めるまでに 1 度だけ知らせる', async (t) => {
  const dir = await tempDir(t);
  const [store, bulletins, notes] = [new MemoryLawWatchStore(), new MemoryLawBulletinStore(), [] as string[]];
  let result = { read: 0, failed: 5 };
  let runs = 0;
  const watch = { runIfDue: async () => { runs += 1; const id = (await store.startRun('schedule', '', new Date(Date.now() + runs * 1_000)))!; await store.finishRun(id, { ...result, found: 0, skipped: [], tokens: 0, costJpy: 0 }); return true; } };
  const tick = () => runOnsiteLawWatch({ dir, watch, store, bulletins, taxRates: async () => TAX_RATE_TABLE, bundled: [], notify: async (title) => { notes.push(title); } });
  assert.equal(await tick(), false);
  assert.equal(runs, 0, '初めは切');
  await writeOnsiteLawSwitch(dir, { on: true, by: 'u', at: '' });
  assert.equal(await tick(), true);
  await tick();
  assert.equal(notes.length, 1);
  result = { read: 5, failed: 0 };
  await tick();
  assert.equal((await readOnsiteLawSwitch(dir)).unreachable, false);
  result = { read: 0, failed: 5 };
  await tick();
  assert.equal(notes.length, 2, '読めるようになった後に、また読めなくなった');
  await writeOnsiteLawSwitch(dir, { on: false, by: 'u', at: '' });
  assert.equal(await tick(), false);
});

test('入り切り: 見回りの間に切られたら、切ったままにする', async (t) => {
  const dir = await tempDir(t);
  const store = new MemoryLawWatchStore();
  await writeOnsiteLawSwitch(dir, { on: true, by: 'u', at: '' });
  const watch = { runIfDue: async () => {
    const id = (await store.startRun('schedule', '', new Date()))!;
    await store.finishRun(id, { read: 0, failed: 3, found: 0, skipped: [], tokens: 0, costJpy: 0 });
    await writeOnsiteLawSwitch(dir, { on: false, by: 'u', at: '' });
    return true;
  } };
  const notes: string[] = [];
  await runOnsiteLawWatch({ dir, watch, store, bulletins: new MemoryLawBulletinStore(), taxRates: async () => [], bundled: [], notify: async (x) => { notes.push(x); } });
  assert.deepEqual([(await readOnsiteLawSwitch(dir)).on, notes.length], [false, 0]);
});

test('画面: 届けなかったものと、わけを並べる。届けたものと、関わらないものは並べない', async (t) => {
  const dir = await tempDir(t);
  const [store, bulletins] = [new MemoryLawWatchStore(), new MemoryLawBulletinStore()];
  for (const c of [change('sent'), change('plan', { stage: 'plan' }), change('law', { kind: 'law' }), change('unread', { kind: 'unread', stage: null, unverified: ['日付'] }), change('unsure', { kind: 'notice' }),
    change('next', { kind: 'numbers', stage: null, sourceId: 'next:care:2027-03-01' }), change('off', { kind: 'notice' }), change('stuck'), change('old', { from: '2026-04-01' }), change('unjudged', { kind: 'notice' }), change('hollow')]) await store.addChange({ ...c, title: c.id });
  await store.saveTriage('unsure', triage('unsure'));
  await store.saveTriage('off', triage('unrelated'));
  for (const id of ['sent', 'stuck', 'old', 'hollow']) await store.saveTriage(id, triage('relevant'));
  await store.saveTellNote('hollow', 'わけ');
  await bulletins.add(draft('sent'));
  await sendOnsiteBulletins(store, bulletins, TAX_RATE_TABLE, TODAY, []);
  await store.saveSource({ id: 'nta-news', lastRunAt: null, lastOkAt: null, fails: 2, error: '読めません', seen: [], pending: [], note: '' });
  const at = new Date(Date.parse(store.rows[0]!.createdAt) + 1_000);
  assert.deepEqual((await onsiteLawView(dir, store, bulletins, at)).trouble, [], '切っているあいだは、前の様子を出さない');
  await writeOnsiteLawSwitch(dir, { on: true, by: 'u', at: '' });
  const v = await onsiteLawView(dir, store, bulletins, at);
  assert.deepEqual(v.left.map((x) => x.title).sort(), ['hollow', 'law', 'next', 'old', 'plan', 'stuck', 'unjudged', 'unread', 'unsure']);
  const why = (title: string) => v.left.find((x) => x.title === title)!.why;
  assert.match(why('stuck'), /次の見回りで作ります/, '文を作れなかったものを、黙って落とさない');
  assert.match(why('hollow'), /読み取れませんでした/);
  assert.match(why('old'), /日がたっています/);
  assert.match(why('unjudged'), /まだ読み分けていません/);
  assert.equal(v.left.find((x) => x.title === 'unread')!.from, null);
  assert.match(v.left.find((x) => x.title === 'next')!.why, /更新で入ります/);
  assert.deepEqual(v.trouble, [{ label: '国税庁 新着情報', url: 'https://www.nta.go.jp/information/news/news.htm', why: '読めません' }]);
});

const post = (id: string, over: Partial<LawBulletinPost> = {}): LawBulletinPost => ({
  id, title: `題 ${id}`, what: '変わります。', todo: '', from: '2027-02-01', to: null, boundaryOn: null, areas: ['accounting'], facts: [], ours: '',
  source: { title: '公式', url: URL_NTA, quote: '', checkedOn: TODAY }, sentAt: '2027-01-02T00:00:00.000Z', withdrawn: null, ...over,
});

test('会社に届く文: 人が確かめていないことを添える。更新で同じ知らせが届いたら文を替え、2 度は知らせない。取り下げは届く', async () => {
  const settings = structuredClone(DEFAULT_TENANT_SETTINGS) as TenantSettings;
  settings.accounting.enabled = true;
  const notes: { title: string; body: string }[] = [];
  const bundled: LawBulletinPost[] = [];
  const now = { at: new Date('2027-01-05T03:00:00Z') };
  const service = new LawBulletinService({
    repo: {
      listTenantIds: async () => ['t'], findTenantById: async () => ({ id: 't', status: 'active' }), getTenantSettings: async () => settings, listUserCompartments: async () => [], getUserSettings: async () => null,
      listUsers: async () => [{ id: 'adm', status: 'active', roles: ['admin'] }], createNotification: async (n: { title: string; body: string }) => { notes.push(n); },
    } as never,
    store: new MemoryLawNoticeStore(), posts: async () => [post('mine')], selfMade: true, bundled, facts: async () => null, now: () => now.at,
  });
  await service.tick();
  assert.match(notes[0]!.body, /人は確かめていません/);
  const tool = await lawNotices.invoke({}, { tenantId: 't', userId: 'adm', lawBulletins: { service } } as never) as { items: { byAi?: boolean }[] };
  assert.equal(tool.items[0]!.byAi, true);
  bundled.push(post('official', { title: '人が確かめた題' }), post('other', { from: '2027-02-02', title: '別の知らせ' }));
  assert.deepEqual((await service.all()).map((p) => [p.id, p.title, p.byAi ?? false]).sort(), [['mine', '人が確かめた題', false], ['other', '別の知らせ', false]]);
  await service.tick();
  assert.deepEqual(notes.slice(1).map((n) => n.title), ['別の知らせ']);
  bundled[0]!.withdrawn = '誤り';
  await service.tick();
  assert.match(notes.at(-1)!.title, /^取り消し/);
  assert.doesNotMatch(bulletinBody(post('x'), []), /人は確かめていません/, 'クラウドの形には付けない');
});

test('AI: 設定が無いか使えなければ、わけを返す', async () => {
  const llm = (name: string) => ({ name }) as LlmProvider;
  assert.ok('llm' in await onsiteLawAi(async () => llm('local')));
  assert.match(((await onsiteLawAi(async () => llm('unconfigured'))) as { reason: string }).reason, /設定されていない/);
  assert.match(((await onsiteLawAi(async () => { throw new Error('会社が見つかりません'); })) as { reason: string }).reason, /会社が見つかりません/);
});

const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('データベースの許し: ローカルの形のときだけ、会社の側のロールが見回りの記録を書ける', { url: APP, migration: 286, ready: async (c) => (await c.query("select 1 from pg_proc where proname = 'onsite_law_access'")).rowCount === 1 }, async () => {
  const owner = new pg.Client({ connectionString: OWNER });
  await owner.connect();
  // 許しを替えるのも書くのも 1 つの取引の中だけで行い、最後に戻す（ほかのテストと、動いている開発の環境に影響させない）
  try {
    await owner.query('begin');
    await owner.query('select ops.onsite_law_access(true)');
    await owner.query('set local role m2office_app');
    const [store, bulletins] = [new PostgresLawWatchStore(owner as never), new PostgresLawBulletinStore(owner as never)];
    const [id, key] = [randomUUID(), `onsite-${randomUUID()}`];
    await store.addChange(change(id, { dedupeKey: key }));
    await store.rewriteChange(id, change(id));
    await store.saveTriage(id, triage('relevant'));
    await store.saveSource({ id: key, lastRunAt: null, lastOkAt: null, fails: 1, error: 'x', seen: [], pending: [], note: '' });
    const run = await store.startRun('schedule', '', new Date('1999-01-01T00:00:00Z'));
    if (run) await store.finishRun(run, { read: 1, failed: 0, found: 1, skipped: [], tokens: 0, costJpy: 0 });
    await bulletins.add(draft(id));
    assert.ok(await sendOnsiteBulletins(store, bulletins, TAX_RATE_TABLE, TODAY, []) >= 1);
    assert.equal((await bulletins.posts()).filter((p) => p.title === '控除の上限が上がります').length, 1);
    await store.setStatus(id, 'done', '', 'M2Office');
    await owner.query('savepoint a');
    await assert.rejects(owner.query('select 1 from ops.operators limit 1'), /permission denied/, 'ほかの運営の表は読めない');
    await owner.query('rollback to savepoint a');
    await owner.query('reset role');
    await owner.query('select ops.onsite_law_access(false)');
    await owner.query('set local role m2office_app');
    await assert.rejects(owner.query('select 1 from ops.law_changes limit 1'), /permission denied/);
  } finally {
    await owner.query('rollback').catch(() => undefined);
    await owner.end();
  }
});
