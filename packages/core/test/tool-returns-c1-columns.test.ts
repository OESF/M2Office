/**
 * @file 段 C1 で拡張機能に開く、コラムの道具（`columns.draft`・`preview`・`submit`・`place`・`cover`・`themes`・`prepare`・`signage_make`）の
 * 返すものの定義（`returns`）と、作り直しの決まりの単体テスト（仕様書 第54.4.2節・第54.4.5節、Q-465〜Q-467）。
 *
 * - 見本のデータ（メモリの店とサービス、見本の推論と調べもの）で、行えたときと行えなかったとき（業務を切っている・見つからない・
 *   1 つに決まらない・書いている途中・拡張機能からのお金のかかる作り）の両方を呼び、返したものが定義に合う（`checkToolReturns` が空）ことを確かめる
 * - ID で指したときに正しいコラムが変わること、言葉が無いときは頼んだ本人のコラムだけを暗に選ぶこと、
 *   時間のかかる作業は待たずに ID と状態を返し、終わりと失敗を頼んだ人に知らせること、作業の状態を本人だけが読めることを確かめる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type Notification, type TenantSettings, type WebColumnStatus } from '@m2office/shared';
import {
  COLUMN_TOOLS, ColumnPlanner, ColumnService, ColumnSignageService, MemoryColumnSignageStore, MemoryColumnStore, MemoryFileStore, MockResearchProvider,
  PolicyBlockedResearchProvider, StubLlmProvider, checkToolReturns,
  type ColumnSignageOutlet, type LlmProvider, type Repository, type ResearchProvider, type Tool, type ToolContext,
} from '../src/index.js';

/** 道具を呼び、返したものが定義に合うことを確かめる。 */
async function call(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, any>> {
  const tool = COLUMN_TOOLS.find((t) => t.name === name) as Tool | undefined;
  assert.ok(tool, `${name} が見つかりません`);
  assert.ok(tool.returns, `${name} に返すものの定義がありません`);
  for (const [k, s] of Object.entries(tool.returns.properties)) assert.ok(s.description, `${name}.${k} に説明がありません`);
  const out = await tool.invoke(args, ctx);
  assert.deepEqual(checkToolReturns(tool.returns, out), [], `${name} が約束と違う形で返しました`);
  return out as Record<string, any>;
}

/** 行えなかった結果か（理由つき）。 */
function assertUnavailable(out: Record<string, any>, name: string): void {
  assert.equal(out['available'], false, `${name} は行えなかったはず`);
  assert.equal(typeof out['reason'], 'string', `${name} の理由が reason にありません`);
}

/** 1 つに決まらなかった結果か（共通の候補の形）。 */
function assertCandidates(out: Record<string, any>, name: string, min = 2): void {
  assertUnavailable(out, name);
  assert.ok(Array.isArray(out['candidates']) && out['candidates'].length >= min, `${name} は候補を返すはず`);
  for (const c of out['candidates']) {
    assert.equal(typeof c.id, 'string');
    assert.ok(c.label, `${name} の候補に名前がありません`);
  }
}

const T = 't1';

/** 見本のサイネージ（画面は横向き 1 つ）。 */
const outlet: ColumnSignageOutlet = {
  enabled: async () => true,
  screens: async () => [{ id: 's1', name: '入口', orientation: 'landscape' }],
  addImage: async () => ({ assetId: 'a1' }),
  addVideo: async () => ({ assetId: 'v1' }),
  removeAssets: async () => undefined,
};

/** コラムの作成の見本の環境（承認へ進める口は、始めた業務の入力を覚える）。 */
function setup(opts: { research?: ResearchProvider; llm?: LlmProvider } = {}) {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '見本株式会社' },
    webColumns: { ...DEFAULT_TENANT_SETTINGS.webColumns, enabled: true, topics: ['歯みがき'], plan: { perMonth: 4, weekday: 3 } },
  };
  const notes: Notification[] = [];
  const submitted: { userId: string; input: { columnId: string; coverFileId?: string } }[] = [];
  const users = [
    { id: 'boss', roles: ['admin'], status: 'active', displayName: '責任者' },
    { id: 'u1', roles: ['member'], status: 'active', displayName: '担当' },
    { id: 'u2', roles: ['member'], status: 'active', displayName: 'ほかの人' },
  ];
  const fileMetas = new Map<string, unknown>();
  const repo = {
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    createFile: async (f: { id: string }) => { fileMetas.set(f.id, f); },
    getFile: async (_t: string, id: string) => fileMetas.get(id) ?? null,
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    listUserGroupIds: async () => [],
    listUsers: async () => users,
    listTenantIds: async () => [T],
    findTenantById: async () => null,
    // 承認待ちの実行は、承認を待ったまま（下書きに戻さない）
    getRun: async () => ({ status: 'awaiting_approval' }),
    getTenantCredential: async () => null,
    getUserSettings: async () => ({ notifications: { kinds: { column: true } } }),
    createNotification: async (n: Notification) => { notes.push(n); },
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const store = new MemoryColumnStore();
  let runs = 0;
  const service = new ColumnService({
    store, repo, files: new MemoryFileStore(), box: { encrypt: (s: string) => s, decrypt: (s: string) => s } as never,
    llmFor: async () => opts.llm ?? new StubLlmProvider(), researchFor: async () => opts.research ?? new MockResearchProvider(),
    submitter: async (_t, userId, input) => { submitted.push({ userId, input }); runs += 1; return `run-${runs}`; },
  });
  const planner = new ColumnPlanner({ service, store, repo, llmFor: async () => null });
  const signageStore = new MemoryColumnSignageStore();
  const signage = new ColumnSignageService({ store: signageStore, columns: store, repo, files: new MemoryFileStore(), llmFor: async () => new StubLlmProvider(), signage: outlet });
  /** 道具に渡す文脈（`userId` の人が頼んだ。`origin` は拡張機能の出どころ）。 */
  const ctx = (userId = 'u1', o: { on?: boolean; origin?: ToolContext['extensionOrigin'] } = {}) => ({
    tenantId: T, userId,
    columns: { service, planner, signage, access: async () => (o.on === false ? null : settings.webColumns) },
    ...(o.origin ? { extensionOrigin: o.origin } : {}),
  }) as unknown as ToolContext;
  /** 書き上がった下書きを作る（`userId` の人が書いた）。`status` を渡すと、その状態にする。 */
  const column = async (userId: string, theme: string, status?: WebColumnStatus) => {
    const r = await service.create({ tenantId: T, userId }, { theme }, true);
    assert.ok('id' in r);
    if (status) await store.update(T, r.id, { status });
    return r.id;
  };
  return { service, planner, store, signage, signageStore, notes, submitted, ctx, column };
}

/** 書き上がるまで待つ（書き上げは裏で進む）。 */
async function settled(store: MemoryColumnStore, id: string) {
  for (let i = 0; i < 200; i++) {
    const c = await store.get(T, id);
    if (c && c.status !== 'writing') return c;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('書き上がらない');
}

test('columns.draft: 待たずに columnId と状態を返し、書き上がったら頼んだ人に知らせる。作業の状態は本人だけが読める', async () => {
  const { service, store, notes, ctx } = setup();
  const out = await call('columns.draft', { theme: '子どもの歯みがき' }, ctx());
  assert.equal(out['available'], true);
  assert.equal(typeof out['columnId'], 'string');
  assert.equal(out['path'], `/columns/${out['columnId']}`);
  assert.ok(['writing', 'draft'].includes(out['status']), '書いている途中（見本の推論ではすぐ書き上がることもある）');
  const c = await settled(store, out['columnId']);
  assert.equal(c.status, 'draft');
  assert.equal(c.createdBy, 'u1');
  assert.ok(notes.some((n) => n.userId === 'u1' && n.kind === 'column' && n.title.includes('書き上げました')), '書き上がりを頼んだ人に知らせる');

  const mine = await service.workStatus({ tenantId: T, userId: 'u1' }, out['columnId']);
  assert.deepEqual([mine?.state, mine?.status, mine?.reason], ['done', 'draft', null]);
  assert.equal(await service.workStatus({ tenantId: T, userId: 'u2' }, out['columnId']), null, 'ほかの人が始めた作業は読めない');
  assert.equal(await service.workStatus({ tenantId: T, userId: 'u1' }, 'col-none'), null);

  assertUnavailable(await call('columns.draft', { theme: '歯みがき' }, ctx('u1', { on: false })), 'columns.draft（切っている）');
  assertUnavailable(await call('columns.draft', { theme: '  ' }, ctx()), 'columns.draft（テーマが空）');
});

test('columns.draft: 書けなかったときも頼んだ人に知らせ、作業の状態は「書けなかった」と理由を返す', async () => {
  // 書く推論が答えを返さない（書けない）
  const { service, store, notes, ctx } = setup({ llm: { name: 'fake', complete: async () => ({ text: 'JSON ではない', tokensUsed: 1 }) }, research: new PolicyBlockedResearchProvider('ローカルだけ') });
  const out = await call('columns.draft', { theme: '歯みがき' }, ctx());
  assert.equal(out['available'], true, '書き始めることはできる');
  const c = await settled(store, out['columnId']);
  assert.equal(c.status, 'failed');
  assert.ok(notes.some((n) => n.userId === 'u1' && n.title.includes('書けませんでした')), '失敗も知らせる');
  const st = await service.workStatus({ tenantId: T, userId: 'u1' }, c.id);
  assert.equal(st?.state, 'failed');
  assert.equal(typeof st?.reason, 'string');
});

test('columns.preview・columns.submit・columns.place: 承認へ進めて実行の ID を返し、承認の後に入れる', async () => {
  const { store, submitted, ctx, column } = setup();
  const id = await column('u2', '冬の乾燥');
  const p = await call('columns.preview', { columnId: id }, ctx());
  assert.equal(p['available'], true);
  assert.deepEqual(p['problems'], []);
  assert.equal(p['columnId'], id);
  assertUnavailable(await call('columns.preview', { columnId: 'col-none' }, ctx()), 'columns.preview（見つからない）');

  const s = await call('columns.submit', { columnId: id }, ctx());
  assert.equal(s['available'], true);
  assert.equal(s['runId'], 'run-1');
  assert.equal(s['status'], 'awaiting');
  assert.equal((await store.get(T, id))!.status, 'awaiting', 'コラムは承認待ちになる');
  assert.equal((await store.get(T, id))!.runId, 'run-1');
  assert.equal(submitted[0]!.userId, 'u1', '頼んだ人が業務を始める');
  assert.equal(submitted[0]!.input.columnId, id);
  assert.equal(typeof submitted[0]!.input.coverFileId, 'string', '承認する人にカバーを見せる');
  assert.equal(COLUMN_TOOLS.find((t) => t.name === 'columns.submit')!.risk, 'write-internal');

  // 行えなかったとき: もう承認へ進めた・見つからない・指していない・書いている途中・業務を切っている
  assertUnavailable(await call('columns.submit', { columnId: id }, ctx()), 'columns.submit（もう進めた）');
  assertUnavailable(await call('columns.submit', { columnId: 'col-none' }, ctx()), 'columns.submit（見つからない）');
  assertUnavailable(await call('columns.submit', {}, ctx()), 'columns.submit（指していない）');
  const writing = await column('u1', '書いている途中', 'writing');
  assertUnavailable(await call('columns.submit', { columnId: writing }, ctx()), 'columns.submit（書いている途中）');
  assertUnavailable(await call('columns.submit', { columnId: id }, ctx('u1', { on: false })), 'columns.submit（切っている）');
  assert.equal(submitted.length, 1, '行えなかったときは業務を始めない');

  // 承認の後に入れる（WordPress につないでいないので承認済みにする）
  const place = COLUMN_TOOLS.find((t) => t.name === 'columns.place')!;
  const prepared = await place.prepare!({ columnId: id }, ctx());
  assert.ok(prepared.kind === 'ready');
  const ok = await call('columns.place', prepared.args, ctx());
  assert.deepEqual([ok['available'], ok['placed'], ok['status'], ok['columnId']], [true, false, 'approved', id]);
  const bad = await call('columns.place', { columnId: id, digest: 'other' }, ctx());
  assertUnavailable(bad, 'columns.place（指紋が違う）');
  assert.equal(bad['placed'], false, '印も false にする');
  const off = await call('columns.place', { columnId: id, digest: 'x' }, ctx('u1', { on: false }));
  assert.deepEqual([off['available'], off['placed']], [false, false]);
});

test('columns.cover: columnId で指したコラムだけが変わる。言葉が無ければ本人のコラムだけを暗に選び、いくつにも当たれば候補を返す', async () => {
  const { store, ctx, column } = setup();
  const mine = await column('u1', '歯みがきの基本');
  const others = await column('u2', '歯みがきの道具');
  const before = { mine: (await store.get(T, mine))!.currentVersion, others: (await store.get(T, others))!.currentVersion };

  // ID で指す（会社で共有するコラムなので、ほかの人のものも指せる）
  const byId = await call('columns.cover', { columnId: others, kind: 'template' }, ctx());
  assert.equal(byId['available'], true);
  assert.equal(byId['columnId'], others);
  assert.equal(byId['cover'], '型');
  assert.equal((await store.get(T, others))!.currentVersion, before.others + 1, '指したコラムに新しい版が足される');
  assert.equal((await store.get(T, mine))!.currentVersion, before.mine, 'ほかのコラムは変わらない');

  // 言葉も ID も無ければ、新しいほうがほかの人のものでも、本人のコラムを選ぶ
  const implicit = await call('columns.cover', { kind: 'template' }, ctx());
  assert.equal(implicit['columnId'], mine);
  assert.equal((await store.get(T, mine))!.currentVersion, before.mine + 1);
  // 本人のコラムが無ければ、ほかの人のコラムを暗に選ばない
  assertUnavailable(await call('columns.cover', { kind: 'template' }, ctx('boss')), 'columns.cover（本人のコラムが無い）');

  assertCandidates(await call('columns.cover', { column: '歯みがき', kind: 'template' }, ctx()), 'columns.cover（いくつにも当たる）');
  assertUnavailable(await call('columns.cover', { column: '存在しない言葉' }, ctx()), 'columns.cover（言葉が当たらない）');
  assertUnavailable(await call('columns.cover', { columnId: 'col-none' }, ctx()), 'columns.cover（見つからない）');
  const writing = await column('u1', '途中', 'writing');
  assertUnavailable(await call('columns.cover', { columnId: writing, kind: 'template' }, ctx()), 'columns.cover（書いている途中）');
  assertUnavailable(await call('columns.cover', { columnId: mine }, ctx('u1', { on: false })), 'columns.cover（切っている）');
});

test('columns.prepare・columns.themes: テーマ案の ID と、書き始めたコラムの ID・予定表のコラムの ID を返す', async () => {
  const { store, notes, ctx } = setup();
  const made = await call('columns.prepare', {}, ctx());
  assert.equal(made['available'], true);
  assert.ok(made['themes'].length >= 1 && made['themes'].every((t: { themeId: string }) => typeof t.themeId === 'string'), 'テーマ案の ID を返す');

  const listed = await call('columns.themes', {}, ctx());
  assert.ok(listed['themes'].length >= 1);
  assert.ok(listed['themes'].every((t: { themeId: string; columnId: string | null }) => typeof t.themeId === 'string' && t.columnId === null));
  assert.ok(listed['plan'].length >= 1);

  const prepared = await call('columns.prepare', { count: 1 }, ctx());
  assert.equal(prepared['available'], true);
  assert.equal(prepared['columns'].length, 1);
  const started = prepared['columns'][0] as { columnId: string; plannedFor: string | null; status: string };
  assert.ok(started.plannedFor, '予定表の空いている回に入れる');
  assert.equal((await store.get(T, started.columnId))!.createdBy, 'u1', '書き始めたコラムの ID');
  await settled(store, started.columnId);
  assert.ok(notes.some((n) => n.userId === 'u1' && n.title.includes('書き上げました')), '書き上がりを知らせる');

  const after = await call('columns.themes', {}, ctx());
  assert.ok(after['plan'].some((s: { columnId: string | null }) => s.columnId === started.columnId), '予定表の回にコラムの ID');

  assertUnavailable(await call('columns.themes', {}, ctx('u1', { on: false })), 'columns.themes（切っている）');
  assertUnavailable(await call('columns.prepare', { count: 1 }, ctx('u1', { on: false })), 'columns.prepare（切っている）');
});

test('columns.signage_make: 組の ID と状態を返し、待たない。拡張機能からはお金のかかる動画とナレーション付きスライドを作らない（Q-467）', async () => {
  const { signage, signageStore, notes, ctx, column } = setup();
  const mine = await column('u1', '歯みがきの基本', 'approved');
  const others = await column('u2', '歯みがきの道具', 'approved');

  // 拡張機能からは、お金のかかる作りを断る（組を作らない）
  for (const [origin, kind] of [['official', 'video'], ['private', 'narrated'], ['private', 'video']] as const) {
    const paid = await call('columns.signage_make', { columnId: mine, kind }, ctx('u1', { origin }));
    assertUnavailable(paid, `columns.signage_make（${origin} の ${kind}）`);
  }
  assert.equal(signageStore.rows.length, 0, 'お金のかかる組は作らない');

  // 拡張機能からでも、スライドは作れる。ID で指したコラムの組を作る
  const made = await call('columns.signage_make', { columnId: others, kind: 'slides' }, ctx('u1', { origin: 'official' }));
  assert.equal(made['available'], true);
  assert.deepEqual([made['status'], made['kind'], made['columnId']], ['making', 'slides', others]);
  const set = await signageStore.get(T, made['setId']);
  assert.equal(set?.columnId, others, '指したコラムの組');
  assert.equal(set?.createdBy, 'u1');

  // 作業の状態は、作り始めた本人だけが読める
  assert.equal((await signage.workStatus({ tenantId: T, userId: 'u1' }, made['setId']))?.state, 'running');
  assert.equal(await signage.workStatus({ tenantId: T, userId: 'u2' }, made['setId']), null);
  await signage.tick();
  const done = await signage.workStatus({ tenantId: T, userId: 'u1' }, made['setId']);
  assert.deepEqual([done?.state, done?.status], ['done', 'ready']);
  assert.ok((done?.outputs ?? 0) >= 1);
  assert.ok(notes.some((n) => n.userId === 'u1' && n.title === 'サイネージ用の画像ができました'));

  // 言葉も ID も無ければ、本人の承認済みのコラムを選ぶ
  const implicit = await call('columns.signage_make', {}, ctx());
  assert.equal(implicit['columnId'], mine);
  assertUnavailable(await call('columns.signage_make', {}, ctx('boss')), 'columns.signage_make（本人の承認済みのコラムが無い）');
  assertCandidates(await call('columns.signage_make', { column: '歯みがき' }, ctx()), 'columns.signage_make（いくつにも当たる）');
  const draft = await column('u1', '下書きのまま');
  assertUnavailable(await call('columns.signage_make', { columnId: draft }, ctx()), 'columns.signage_make（承認済みでない）');
  assertUnavailable(await call('columns.signage_make', { columnId: 'col-none' }, ctx()), 'columns.signage_make（見つからない）');
  assertUnavailable(await call('columns.signage_make', { columnId: mine }, ctx('u1', { on: false })), 'columns.signage_make（切っている）');
});

test('サイネージ用の組: 作る途中の思いがけない失敗も「作れませんでした」にして、頼んだ人に知らせる', async () => {
  const { store, signageStore, notes, column } = setup();
  const id = await column('u1', '歯みがき', 'approved');
  // 版を読むところで失敗する置き場（思いがけない失敗の代わり）
  const broken = Object.create(store) as MemoryColumnStore;
  broken.versions = async () => { throw new Error('読めない'); };
  const repo = {
    listTenantIds: async () => [T],
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, webColumns: { ...DEFAULT_TENANT_SETTINGS.webColumns, enabled: true } }),
    getUserSettings: async () => ({ notifications: { kinds: { column: true } } }),
    createNotification: async (n: Notification) => { notes.push(n); },
    appendAudit: async () => undefined,
  } as unknown as Repository;
  const signage = new ColumnSignageService({ store: signageStore, columns: broken, repo, files: new MemoryFileStore(), llmFor: async () => new StubLlmProvider(), signage: outlet });
  const r = await signage.make({ tenantId: T, userId: 'u1' }, id, 'slides');
  assert.ok('id' in r);
  await signage.tick();
  const st = await signage.workStatus({ tenantId: T, userId: 'u1' }, r.id);
  assert.deepEqual([st?.state, st?.status], ['failed', 'failed']);
  assert.equal(typeof st?.reason, 'string');
  assert.ok(notes.some((n) => n.userId === 'u1' && n.title === 'サイネージ用の画像を作れませんでした'), '失敗を知らせる');
});

test('拡張機能の許し: コラムの拡張機能の道具に columns.submit を載せる', async () => {
  const { WEB_COLUMNS_PACKAGE } = await import('../src/index.js');
  assert.ok(WEB_COLUMNS_PACKAGE.manifest.permissions.tools.includes('columns.submit'));
  for (const name of ['columns.draft', 'columns.preview', 'columns.submit', 'columns.place', 'columns.cover', 'columns.themes', 'columns.prepare', 'columns.signage_make']) {
    assert.ok(COLUMN_TOOLS.find((t) => t.name === name)?.returns, `${name} に返すものの定義`);
  }
});
