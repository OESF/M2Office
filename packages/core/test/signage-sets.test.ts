/**
 * @file サイネージの PDF と Google スライドのまとまりのテスト（仕様書 第31.19.3節）。
 *
 * まとめ方・差し替えで並びと秒数が残ること・ページが増えたときと減ったとき・行の上限・割り込みの設定の引き継ぎ・会社の境界を、
 * 実際の PostgreSQL で確かめる。Google スライドは、読み方（スキップ・動画・混み合い・開けない・途中の失敗）を偽の接続で確かめる。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { signageSetNotes } from '@m2office/shared';
import { dbTest } from './db.js';
import { answerSignage, ConnectorUnavailableError, PostgresSignageStore, signageRequest, SignageService, SignageSets, type SignageSetsDeps } from '../src/index.js';
import { renderSvgPng } from '../src/columns/cover.js';

const OWNER_URL = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP_URL = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const db = { url: OWNER_URL, migration: 325, ready: (c: pg.Client) => c.query('select google_file_id from signage_asset_sets limit 0') };

const svg = (w: number, h: number, color: string) => renderSvgPng(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${color}"/></svg>`, w);
const WIDE = svg(160, 90, '#1f4e79');
const TALL = svg(90, 160, '#8a4b2a');

/** 2 つの会社と、置き場・処理を用意する。 */
async function setup(slides: Partial<SignageSetsDeps['slides']> = {}) {
  const owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  const [a, b] = [`t-sig-${randomUUID().slice(0, 8)}`, `t-sig-${randomUUID().slice(0, 8)}`];
  await owner.query('insert into tenants (id, name, subdomain) values ($1, $1, $1), ($2, $2, $2)', [a, b]);
  const store = new PostgresSignageStore(APP_URL);
  const kept = new Map<string, Uint8Array>();
  const files = {
    put: async (t: string, k: string, v: Uint8Array) => { kept.set(`${t}/${k}`, v); }, get: async (t: string, k: string) => kept.get(`${t}/${k}`) ?? null,
    remove: async (t: string, k: string) => { kept.delete(`${t}/${k}`); },
  };
  const audits: string[] = [];
  const waits: number[] = [];
  const service = new SignageService({ store, files: files as never, repo: { appendAudit: async (e: { action: string }) => { audits.push(e.action); } } as never } as never);
  const changed: string[] = [];
  const watch = (screenId: string) => service.changes.on(`${a}:${screenId}`, () => { changed.push(screenId); });
  const sets = new SignageSets({ service, slides: { readPages: async () => null, pageImage: async () => null, ...slides }, sleep: async (ms) => { waits.push(ms); } });
  const dir = await mkdtemp(join(tmpdir(), 'm2o-sets-test-'));
  const add = async (tenant: string, png: Uint8Array, name: string, page = true) => {
    const path = join(dir, randomUUID());
    await writeFile(path, png);
    const r = await service.addAsset(tenant, 'u', { path, bytes: png.length, sha256: createHash('sha256').update(png).digest('hex'), mime: 'image/png', name, page });
    if ('error' in r) throw new Error(r.error);
    return r.asset.id;
  };
  const pages = async (tenant: string, n: number, png = WIDE) => { const ids: string[] = []; for (let i = 1; i <= n; i += 1) ids.push(await add(tenant, png, `案内 ${i}`)); return ids; };
  const screen = async (tenant: string) => { const id = randomUUID(); await owner.query("insert into signage_screens (id, tenant_id, name, orientation, flow_version, registered_by) values ($1, $2, $3, 'landscape', 1, 'u')", [id, tenant, id.slice(0, 8)]); watch(id); return id; };
  /** 流れの行を「ページの番号か、ふつうの素材の名前・秒数」で読む。 */
  const flow = async (tenant: string, screenId: string) => {
    const by = new Map((await store.listAssets(tenant)).map((x) => [x.id, x]));
    return (await store.listEntries(tenant, screenId)).map((e) => `${by.get(e.assetId)?.page ?? by.get(e.assetId)?.name}:${e.seconds}${e.paused ? ':停止' : ''}`);
  };
  const close = async () => {
    await rm(dir, { recursive: true, force: true });
    await owner.query('delete from tenants where id = any($1)', [[a, b]]);
    await owner.end();
    await store.close();
  };
  return { a, b, owner, store, service, sets, kept, audits, waits, changed, add, pages, screen, flow, close };
}
const ok = <T extends object>(r: T): Exclude<T, { error: string }> => { assert.ok(!('error' in r), JSON.stringify(r)); return r as Exclude<T, { error: string }>; };

dbTest('まとまり（PostgreSQL）: 渡した順のページになり、差し替えても並びと秒数が残る。増えたページは続きに入り、減ったページは外れる', db, async () => {
  const t = await setup();
  try {
    const first = await t.pages(t.a, 3);
    assert.equal(new Set(first).size, 3, '同じ中身のページも、1 枚ずつ入る');
    const { set } = ok(await t.sets.create(t.a, 'u', { name: '店内の案内', assetIds: first }));
    assert.deepEqual([set.kind, set.pages, 'googleFileId' in set], ['pdf', 3, false]);
    const photo = await t.add(t.a, TALL, '写真', false);
    const s = await t.screen(t.a);
    const entry = (assetId: string, seconds: number | null, paused = false) => ({ assetId, seconds, ...(paused ? { paused } : {}) });
    const saved = await t.store.replaceEntries(t.a, s, [entry(first[2]!, 20), entry(photo, 7), entry(first[0]!, 12), entry(first[1]!, null, true)], 1, 'u');
    assert.ok(saved);
    const more = await t.pages(t.a, 5);
    const r = ok(await t.sets.replace(t.a, 'u', set.id, more));
    assert.deepEqual([r.left, r.set.pages, t.changed.at(-1)], [0, 5, s]);
    assert.deepEqual(await t.flow(t.a, s), ['3:20', '4:20', '5:20', '写真:7', '1:12', '2:null:停止']);
    assert.ok(![...t.kept.keys()].some((k) => first.some((id) => k.includes(id))), '前の画像の中身は残さない');
    ok(await t.sets.replace(t.a, 'u', set.id, await t.pages(t.a, 1)));
    assert.deepEqual(await t.flow(t.a, s), ['写真:7', '1:12']);
    assert.deepEqual(t.audits.filter((x) => x.startsWith('signage.set')), ['signage.set.create', 'signage.set.update', 'signage.set.update']);
    assert.equal(t.audits.filter((x) => x === 'signage.asset.add').length, 1, 'ページ 1 枚ごとの記録は残さない');
    assert.equal(await t.sets.remove(t.a, 'u', set.id), true);
    assert.deepEqual([await t.flow(t.a, s), (await t.sets.list(t.a)).length, t.kept.size], [['写真:7'], 0, 1]);
  } finally { await t.close(); }
});

dbTest('まとまり（PostgreSQL）: 行の上限を超えた分は入れずに数を返し、割り込みの設定は向きが同じページにだけ引き継ぐ', db, async () => {
  const t = await setup();
  try {
    const first = await t.pages(t.a, 2);
    const { set } = ok(await t.sets.create(t.a, 'u', { name: '案内', assetIds: first }));
    const s = await t.screen(t.a);
    await t.store.replaceEntries(t.a, s, [...Array.from({ length: 98 }, () => ({ assetId: first[0]!, seconds: 5 })), { assetId: first[1]!, seconds: 9 }], 1, 'u');
    await t.store.setAssetInterrupt(t.a, first[0]!, { isInterrupt: true, jingle: 'bell', textPlace: 'left', isCallBack: true }, 'u');
    await t.store.setAssetInterrupt(t.a, first[1]!, { isInterrupt: true, textPlace: 'left' }, 'u');
    const next = [...await t.pages(t.a, 1), ...await t.pages(t.a, 4, TALL)];
    const r = ok(await t.sets.replace(t.a, 'u', set.id, next));
    assert.equal(r.left, 2, '98 行 + 2〜5 ページ目の 4 行のうち、100 行を超える 2 行');
    assert.equal((await t.flow(t.a, s)).length, 100);
    const [p1, p2, p3] = [(await t.store.getAsset(t.a, next[0]!))!, (await t.store.getAsset(t.a, next[1]!))!, (await t.store.getAsset(t.a, next[2]!))!];
    assert.deepEqual([p1.isInterrupt, p1.jingle, p1.textPlace, p1.isCallBack], [true, 'bell', 'left', true]);
    assert.deepEqual([p2.isInterrupt, p2.textPlace], [true, null], '横から縦に変わったので、字の置き場所は決め直す');
    assert.equal(p3.isInterrupt, false);
  } finally { await t.close(); }
});

dbTest('まとまり（PostgreSQL）: ほかの会社の画像とまとまりには触れず、ページ 1 枚だけは消せない', db, async () => {
  const t = await setup();
  try {
    const mine = await t.pages(t.a, 2);
    const theirs = await t.pages(t.b, 2);
    assert.ok('error' in await t.sets.create(t.a, 'u', { name: '混ぜる', assetIds: [mine[0], theirs[0]] }));
    const { set } = ok(await t.sets.create(t.b, 'u', { name: '他社', assetIds: theirs }));
    assert.deepEqual(await t.sets.replace(t.a, 'u', set.id, mine), { error: '素材が見つかりません', status: 404 });
    assert.deepEqual([await t.sets.remove(t.a, 'u', set.id), 'error' in await t.sets.rename(t.a, 'u', set.id, '別名'), (await t.sets.list(t.a)).length], [false, true, 0]);
    assert.deepEqual((await t.sets.list(t.b)).map((x) => [x.name, x.pages]), [['他社', 2]]);
    assert.ok('error' in await t.sets.create(t.a, 'u', { name: '同じ', assetIds: [mine[0], mine[0]] }), '同じ画像を 2 度は入れない');
    assert.match(JSON.stringify(await t.sets.create(t.a, 'u', { name: '多い', assetIds: Array.from({ length: 101 }, () => randomUUID()) })), /100 ページまで/);
    ok(await t.sets.create(t.a, 'u', { name: '案内', assetIds: mine }));
    assert.ok('error' in ((await t.service.deleteAsset(t.a, 'u', mine[0]!)) ?? {}), 'まとまりのページは 1 枚だけ消せない');
    assert.ok('error' in await t.sets.create(t.a, 'u', { name: '二重', assetIds: mine }), 'ほかのまとまりのページは入れられない');
  } finally { await t.close(); }
});

dbTest('Google スライド（PostgreSQL）: ページを入れ、混み合えば待って続け、読み直しても並びが残る。失敗すれば前のまま', db, async () => {
  let deck: { name: string; pages: { id: string; video: boolean }[]; skipped: number } | null = { name: '店内の案内', pages: [{ id: 'p1', video: false }, { id: 'p2', video: true }, { id: 'p3', video: false }], skipped: 1 };
  let busy = 1;
  let broken: string | null = null;
  const t = await setup({
    readPages: async () => deck,
    pageImage: async (_p, _id, pageId) => {
      if (pageId === 'p3' && busy > 0) { await new Promise((r) => { setTimeout(r, 300); }); busy -= 1; throw new ConnectorUnavailableError('unreachable', '混み合っています'); }
      return pageId === broken ? null : WIDE;
    },
  });
  const who = { tenantId: t.a, userId: 'u' };
  try {
    const r = ok(await t.sets.readSlides(who, { fileId: 'deck-1' }));
    assert.deepEqual([r.set.kind, r.set.name, r.set.pages, r.videos, r.skipped, t.waits.length], ['slides', '店内の案内', 3, [2], 1, 1]);
    assert.deepEqual(await Promise.all(r.assetIds.map(async (id) => (await t.store.getAsset(t.a, id))?.page)), [1, 2, 3]);
    const s = await t.screen(t.a);
    await t.store.replaceEntries(t.a, s, r.assetIds.map((assetId, i) => ({ assetId, seconds: 10 + i })), 1, 'u');
    deck = { ...deck, pages: [...deck.pages, { id: 'p4', video: false }] };
    const say = (m: string) => answerSignage({ service: t.service, sets: t.sets, access: async () => ({}) } as never, t.a, 'u', true, signageRequest(m)!);
    assert.match((await say('店内の案内のスライドを読み直して')) ?? '', /「店内の案内」を読み直しました（4 ページ）。2 ページ目の動画は/);
    assert.deepEqual(await t.flow(t.a, s), ['1:10', '2:11', '3:12', '4:12']);
    const before = t.kept.size;
    broken = 'p2';
    assert.match(JSON.stringify(await t.sets.readSlides(who, { setId: r.set.id })), /2 ページ目の画像/);
    assert.deepEqual([await t.flow(t.a, s), t.kept.size, (await t.store.listAssets(t.a)).length], [['1:10', '2:11', '3:12', '4:12'], before, 4], '入れかけの画像は残らない');
    deck = null;
    assert.match((await say('店内の案内のスライドを読み直して')) ?? '', /読み直せませんでした.*そのままです/);
    assert.equal(await say('来週の会議のスライドを更新して'), null, '合う素材が無ければ、ふつうの会話に回す');
  } finally { await t.close(); }
});

test('Google スライド: 流すページが無い・多すぎるときは、画像を受け取らずに断る。接続が無いときは、そのわけを返す', async () => {
  const run = async (readPages: SignageSetsDeps['slides']['readPages']) => {
    let asked = 0;
    const sets = new SignageSets({ service: { deps: { store: {}, files: {} } } as never, slides: { readPages, pageImage: async () => { asked += 1; return WIDE; } } });
    return [await sets.readSlides({ tenantId: 't', userId: 'u' }, { fileId: 'x' }), asked] as const;
  };
  const many = Array.from({ length: 101 }, (_, i) => ({ id: `p${i}`, video: false }));
  assert.deepEqual(await run(async () => ({ name: 'x', pages: many, skipped: 0 })), [{ error: '100 ページまでです（このファイルは 101 ページ）', status: 422 }, 0]);
  assert.match(JSON.stringify(await run(async () => ({ name: 'x', pages: [], skipped: 4 }))), /すべて「スキップ」/);
  assert.match(JSON.stringify(await run(async () => null)), /開けませんでした/);
  assert.deepEqual((await run(async () => { throw new ConnectorUnavailableError('not-connected', 'Google に接続していません'); }))[0], { error: 'Google に接続していません', status: 503 });
});

test('スライドの読み直しの頼みを見分け、伝えることを文にする', () => {
  assert.deepEqual(signageRequest('店内の案内のスライドを読み直して'), { kind: 'reread', hint: '店内の案内' });
  assert.deepEqual(signageRequest('サイネージの「メニュー」のGoogleスライドを最新にして'), { kind: 'reread', hint: '「メニュー」' });
  for (const m of ['スライドを作って', '店内の案内のスライドを見せて']) assert.notEqual(signageRequest(m)?.kind, 'reread', m);
  assert.deepEqual(signageSetNotes({ videos: [2, 5], left: 3 }), ['2・5 ページ目の動画は、絵だけが流れます', 'スケジュールの上限（100 行）のため、3 ページが入りませんでした']);
  assert.deepEqual(signageSetNotes({ left: 0 }), []);
});
