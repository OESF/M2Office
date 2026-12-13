/**
 * @file 段 C1 で拡張機能に開く販促物の道具（print.create・print.choose・print.revise・print.remake・print.signage・print.announce）の
 * 返すものの定義（`returns`）と、物の指し方の単体テスト（仕様書 第54.4.2節・第54.4.5節、Q-465）。
 *
 * - 見本のデータ（メモリの店とサービス・推論の使えない会社）で、行えたときと行えなかったとき（業務を切っている・見つからない・1 つに決まらない）の両方を呼ぶ
 * - 返したものが定義に合う（`checkToolReturns` が空）ことと、記録が本当に作られた・書き換わったことを確かめる
 * - `designId` で指したときに正しい物が変わり、指さないときは頼んだ本人の物だけを選ぶ（ほかの人の物を暗に選ばない）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import {
  MemoryFileStore, MemoryPrintDesignStore, PRINT_DESIGN_TOOLS, PrintDesignService, checkToolReturns, printDesignsAccess,
  type AnnouncementSignage, type LlmProvider, type PrintAnnouncements, type Repository, type ToolContext,
} from '../src/index.js';

/** 道具を呼び、返したものが定義に合うことを確かめる。 */
async function call(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, any>> {
  const tool = PRINT_DESIGN_TOOLS.find((t) => t.name === name);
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

const T = 't1';
const NOW = new Date('2026-10-06T00:00:00Z');
const isPng = (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/** 推論が使えない会社（見本の会社と同じ）。 */
const stubLlm = { name: 'stub', complete: async () => ({ text: '', tokensUsed: 0 }) } as unknown as LlmProvider;

/** 画面が 2 つあるサイネージ。 */
function fakeSignage() {
  const screens = [{ id: 's1', name: '入口' }, { id: 's2', name: 'レジ' }];
  const assets = new Map<string, string[]>();
  let seq = 0;
  const sg: AnnouncementSignage & { assets: typeof assets } = {
    assets,
    enabled: async () => true,
    screens: async () => screens,
    addImage: async (_t, _u, png) => { assert.ok(isPng(png)); const id = `a${++seq}`; assets.set(id, []); return { assetId: id }; },
    addToFlows: async (_t, _u, assetId, ids) => { assets.set(assetId, ids); return ids.map((id) => screens.find((s) => s.id === id)!.name); },
    removeAsset: async (_t, _u, assetId) => { assets.delete(assetId); },
  };
  return sg;
}

function setup() {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS,
    company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '見本商店株式会社', shortName: '見本商店', address: '東京都千代田区1-1', phone: '03-1234-5678' },
    printDesigns: { enabled: true },
  };
  const users = ['u1', 'u2', 'u3'].map((id) => ({ id, email: `${id}@alpha.example.jp`, displayName: `店員${id}`, roles: ['member'], status: 'active' }));
  const repo = {
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    listTenantIds: async () => [T],
    listUserGroupIds: async () => [],
    appendAudit: async () => undefined,
    getUserSettings: async () => ({ notifications: { kinds: { print: true } } }),
    createNotification: async () => undefined,
    getFile: async () => null,
    listApprovalsForFileInput: async () => [],
  } as unknown as Repository;
  const drafts: string[] = [];
  const announcements: PrintAnnouncements = { access: async () => true, draft: async (_w, req) => { drafts.push(req); return { id: `ann-${drafts.length}` }; } };
  const signage = fakeSignage();
  const store = new MemoryPrintDesignStore();
  const service = new PrintDesignService({ store, repo, files: new MemoryFileStore(), llmFor: async () => stubLlm, now: () => NOW, signage, announcements });
  const access = printDesignsAccess(repo);
  const ctx = (userId: string) => ({ tenantId: T, userId, printDesigns: { service, access: () => access(T, userId) } }) as unknown as ToolContext;
  return { service, store, signage, drafts, ctx, off: () => { settings = { ...settings, printDesigns: { enabled: false } }; } };
}

test('print.create: 3 案を作り、販促物の ID と選べる案を返す。決まった値の題名と期間はそのまま入れる', async () => {
  const s = setup();
  const made = await call('print.create', { request: '秋のセールのチラシ。10/10（土）から', title: '秋の大売り出し', postFrom: '2026-10-10', postTo: '2026-10-20', place: '入口' }, s.ctx('u1'));
  assert.equal(made['available'], true);
  assert.equal(made['versionId'], null, '案を選ぶ前は版の ID が無い');
  assert.equal(made['choices'].length, 3);
  assert.deepEqual(made['choices'].map((c: { no: number }) => c.no), [1, 2, 3]);
  const saved = await s.store.get(T, made['designId']);
  assert.ok(saved, '物が本当に作られた');
  assert.equal(saved.title, '秋の大売り出し');
  assert.equal(saved.postFrom, '2026-10-10');
  assert.equal(saved.place, '入口');
  assert.equal(made['created'].title, '秋の大売り出し');

  // 日付の形が違えば、作らない
  const before = (await s.store.list(T)).length;
  assertUnavailable(await call('print.create', { request: 'チラシ', postFrom: '10/10' }, s.ctx('u1')), 'print.create');
  assert.equal((await s.store.list(T)).length, before);
  // 頼みが空なら作らない
  assertUnavailable(await call('print.create', { request: '' }, s.ctx('u1')), 'print.create');
});

test('print.choose: 案の番号か版の ID で 1 つを選ぶ。指さなければ選ばずに案を返す', async () => {
  const s = setup();
  const made = await call('print.create', { request: '秋のセールのチラシ' }, s.ctx('u1'));
  const id = made['designId'] as string;

  // 案を指さなければ、選ばずに案を返す
  const none = await call('print.choose', { designId: id }, s.ctx('u1'));
  assertUnavailable(none, 'print.choose');
  assert.equal(none['chosen'], false);
  assert.equal(none['choices'].length, 3);
  assert.equal((await s.store.get(T, id))!.currentVersionId, null);

  // 物を指さなければ、頼んだ本人の最新の物。番号で選ぶ
  const two = await call('print.choose', { no: 2 }, s.ctx('u1'));
  assert.equal(two['available'], true);
  assert.equal(two['chosen'], true);
  assert.equal(two['designId'], id);
  assert.equal(two['no'], 2);
  assert.equal(two['versionId'], made['choices'][1].versionId);
  assert.equal((await s.store.get(T, id))!.currentVersionId, made['choices'][1].versionId, '選んだ版が本当に変わった');
  assert.equal(two['design'].proposals, 0);

  // 版の ID で選び直す
  const one = await call('print.choose', { designId: id, versionId: made['choices'][0].versionId }, s.ctx('u1'));
  assert.equal(one['chosen'], true);
  assert.equal((await s.store.get(T, id))!.currentVersionId, made['choices'][0].versionId);

  // 無い案・無い物
  const bad = await call('print.choose', { designId: id, no: 9 }, s.ctx('u1'));
  assertUnavailable(bad, 'print.choose');
  assert.equal(bad['chosen'], false);
  assert.ok(bad['choices'].length > 0);
  const missing = await call('print.choose', { designId: 'prd-none', no: 1 }, s.ctx('u1'));
  assertUnavailable(missing, 'print.choose');
  assert.equal(missing['chosen'], false);
  // 何も作っていない人には、ほかの人の物を選ばない
  const other = await call('print.choose', { no: 3 }, s.ctx('u3'));
  assertUnavailable(other, 'print.choose');
  assert.equal((await s.store.get(T, id))!.currentVersionId, made['choices'][0].versionId);
});

test('print.revise: designId で指した物を直す。指さなければ本人の物だけ。言葉がいくつにも当たれば候補を返す', async () => {
  const s = setup();
  const a = await call('print.create', { request: '秋のセールのチラシ' }, s.ctx('u1'));
  const b = await call('print.create', { request: '秋祭りのポスター', kind: 'poster' }, s.ctx('u1'));
  const other = await call('print.create', { request: '冬のセールのチラシ' }, s.ctx('u2'));
  const versions = async (id: string) => (await s.store.versions(T, id)).length;
  const [va, vb, vo] = [await versions(a['designId']), await versions(b['designId']), await versions(other['designId'])];

  // ID で指した物だけが変わる（決まった値の文面はそのまま入れる）
  const r = await call('print.revise', { designId: a['designId'], headline: '秋の大売り出し', price: '全品 10% オフ', place: 'レジ横' }, s.ctx('u1'));
  assert.equal(r['available'], true);
  assert.equal(r['designId'], a['designId']);
  assert.ok(r['versionId']);
  assert.equal(await versions(a['designId']), va + 1);
  assert.equal(await versions(b['designId']), vb);
  const cur = await s.store.getVersion(T, r['versionId']);
  assert.equal(cur!.copy.headline, '秋の大売り出し');
  assert.equal(cur!.copy.price, '全品 10% オフ');
  assert.equal((await s.store.get(T, a['designId']))!.place, 'レジ横');

  // 指さなければ、頼んだ本人の最新の物（u2 の物を直さない）
  const mine = await call('print.revise', { instruction: '見出しをもっと大きく' }, s.ctx('u2'));
  assert.equal(mine['designId'], other['designId']);
  assert.equal(await versions(other['designId']), vo + 1);
  // 何も作っていない人は、ほかの人の物を暗に直さない
  const nobody = await call('print.revise', { instruction: '見出しをもっと大きく' }, s.ctx('u3'));
  assertUnavailable(nobody, 'print.revise');
  assert.equal(await versions(other['designId']), vo + 1);

  // 言葉がいくつにも当たれば、直さずに候補を返す
  const many = await call('print.revise', { query: '秋', instruction: '見出しをもっと大きく' }, s.ctx('u1'));
  assertUnavailable(many, 'print.revise');
  assert.deepEqual(new Set(many['candidates'].map((c: { id: string }) => c.id)), new Set([a['designId'], b['designId']]));
  assert.equal(await versions(b['designId']), vb);
  // 1 つに当たれば、それを直す
  const one = await call('print.revise', { query: 'ポスター', instruction: '見出しをもっと大きく' }, s.ctx('u1'));
  assert.equal(one['designId'], b['designId']);

  // 直すことが無い・見つからない・日付の形が違う
  assertUnavailable(await call('print.revise', { designId: a['designId'] }, s.ctx('u1')), 'print.revise');
  assertUnavailable(await call('print.revise', { designId: 'prd-none', instruction: '見出しをもっと大きく' }, s.ctx('u1')), 'print.revise');
  assertUnavailable(await call('print.revise', { designId: a['designId'], postTo: '来週' }, s.ctx('u1')), 'print.revise');
});

test('print.remake: designId で指した物から、新しい物を作る（元の物は残る）', async () => {
  const s = setup();
  const a = await call('print.create', { request: '夏祭りのチラシ' }, s.ctx('u1'));
  await call('print.create', { request: '夏のセールのチラシ' }, s.ctx('u1'));
  const r = await call('print.remake', { designId: a['designId'], instruction: '来年の日付で', postFrom: '2027-08-01', postTo: '2027-08-03' }, s.ctx('u1'));
  assert.equal(r['available'], true);
  assert.equal(r['fromDesignId'], a['designId']);
  assert.notEqual(r['designId'], a['designId']);
  const made = await s.store.get(T, r['designId']);
  assert.equal(made!.remadeFrom, a['designId'], '本当に元の物から作った');
  assert.equal(made!.postFrom, '2027-08-01');
  assert.equal(made!.currentVersionId, r['versionId']);
  assert.ok(await s.store.get(T, a['designId']), '元の物は残る');

  const many = await call('print.remake', { query: '夏' }, s.ctx('u1'));
  assertUnavailable(many, 'print.remake');
  assert.ok(many['candidates'].length >= 2);
  assertUnavailable(await call('print.remake', { query: '当たらない言葉' }, s.ctx('u1')), 'print.remake');
  assertUnavailable(await call('print.remake', {}, s.ctx('u3')), 'print.remake');
});

test('print.signage: designId で指した物を流す・止める。案を選ぶ前は流さない', async () => {
  const s = setup();
  const a = await call('print.create', { request: '冬のセールのチラシ' }, s.ctx('u1'));
  const b = await call('print.create', { request: '新年のポスター', kind: 'poster' }, s.ctx('u1'));
  const notYet = await call('print.signage', { designId: a['designId'] }, s.ctx('u1'));
  assertUnavailable(notYet, 'print.signage');
  assert.equal(s.signage.assets.size, 0);

  await call('print.choose', { designId: a['designId'], no: 1 }, s.ctx('u1'));
  const on = await call('print.signage', { designId: a['designId'], action: 'start' }, s.ctx('u1'));
  assert.equal(on['available'], true);
  assert.equal(on['designId'], a['designId']);
  assert.equal(on['signage'], 'on');
  assert.deepEqual(on['screens'], ['入口', 'レジ']);
  assert.equal(s.signage.assets.size, 1);
  assert.equal((await s.store.get(T, a['designId']))!.signage.state, 'on');
  assert.equal((await s.store.get(T, b['designId']))!.signage.state, 'none', 'ほかの物は流さない');

  const off = await call('print.signage', { designId: a['designId'], action: 'stop' }, s.ctx('u1'));
  assert.equal(off['signage'], 'off');
  assert.equal(s.signage.assets.size, 0);
  assertUnavailable(await call('print.signage', { designId: a['designId'], action: 'stop' }, s.ctx('u1')), 'print.signage');
  assertUnavailable(await call('print.signage', { designId: 'prd-none' }, s.ctx('u1')), 'print.signage');
  assertUnavailable(await call('print.signage', {}, s.ctx('u3')), 'print.signage');
});

test('print.announce: designId で指した物から下書きを作り、お知らせの ID を返す', async () => {
  const s = setup();
  const a = await call('print.create', { request: '秋のセールのチラシ。全品 10% オフ' }, s.ctx('u1'));
  await call('print.create', { request: '冬のセールのチラシ' }, s.ctx('u1'));
  const r = await call('print.announce', { designId: a['designId'] }, s.ctx('u1'));
  assert.equal(r['available'], true);
  assert.equal(r['designId'], a['designId']);
  assert.equal(r['announcementId'], 'ann-1');
  assert.equal(r['path'], '/announcements/ann-1');
  assert.equal(s.drafts.length, 1, '下書きが本当に作られた');
  assert.match(s.drafts[0]!, new RegExp(a['created'].title));

  const many = await call('print.announce', { query: 'セール' }, s.ctx('u1'));
  assertUnavailable(many, 'print.announce');
  assert.equal(many['candidates'].length, 2);
  assert.equal(s.drafts.length, 1, '1 つに決まらなければ作らない');
  assertUnavailable(await call('print.announce', {}, s.ctx('u3')), 'print.announce');
});

test('販促物の作成を切った会社では、6 つの道具はどれも行えなかったと返す（選ぶ道具は印も false）', async () => {
  const s = setup();
  const a = await call('print.create', { request: '秋のセールのチラシ' }, s.ctx('u1'));
  s.off();
  for (const [name, args] of [
    ['print.create', { request: 'チラシ' }], ['print.choose', { designId: a['designId'], no: 1 }], ['print.revise', { designId: a['designId'], instruction: '見出しを大きく' }],
    ['print.remake', { designId: a['designId'] }], ['print.signage', { designId: a['designId'] }], ['print.announce', { designId: a['designId'] }],
  ] as const) {
    const out = await call(name, args, s.ctx('u1'));
    assertUnavailable(out, name);
    if (name === 'print.choose') assert.equal(out['chosen'], false);
  }
  assert.equal((await s.store.versions(T, a['designId'])).length, 3, '何も変えていない');
});
