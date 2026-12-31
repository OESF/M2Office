/**
 * @file 画像と動画の作成の単体テスト（仕様書 第64章）。頼みに無い数字を外す・推論が使えないときの組み方・絵の大きさと字の組み方・
 * 作る（AI の絵・写真・月の上限・描けないとき・両方の向き・医療の会社）・直す（字だけなら描き直さない・別の案・写真が片付いた後）・版を戻す・
 * サイネージに送る（向きを足す・入れ替える・一部だけ送れたとき）・削除は作った人と管理者だけ・部品の片付け・ツール。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MEDIA_LOOK, DEFAULT_TENANT_SETTINGS, EMPTY_MEDIA_TEXT, type MediaScreen, type MediaText, type TenantSettings } from '@m2office/shared';
import { wrapAt } from '../src/columns/cover.js';
import { imageUsd } from '../src/llm/models.js';
import {
  MEDIA_STUDIO_TOOLS, MediaStudioService, MemoryFileStore, MemoryMediaStudioStore, composeMedia, fitPng, imageSize, keepFacts, mediaPrompt, mediaStudioAccess, mediaSvg,
  plainChange, plainPlan, renderCover, sidesIn, signageForMedia,
  type LlmProvider, type MediaSignage, type Repository, type SignageService, type ToolContext,
} from '../src/index.js';

/** 2026-12-31（木）10:00（日本時間） */
const NOW = new Date('2026-12-31T01:00:00Z');
const samplePng = () => renderCover({ title: '見本', background: { kind: 'template', pattern: 'dots', color: '#335577' } });
const text = (t: Partial<MediaText>): MediaText => ({ ...EMPTY_MEDIA_TEXT, ...t });

test('頼みに無い数字の入った欄を外す', () => {
  const today = '2026-12-31';
  assert.deepEqual(keepFacts(text({ headline: 'メロンパン', price: '380円' }), 'メロンパンの画像。３８０円', today).dropped, []);
  assert.deepEqual(keepFacts(text({ price: '1,200円' }), '1200円で', today).dropped, []);
  const made = keepFacts(text({ headline: '焼きたて', sub: '3 つの味', price: '全品 20% オフ' }), 'パンの画像', today);
  assert.deepEqual(made.dropped, ['sub', 'price']);
  assert.equal(made.text.headline, '焼きたて');
  assert.equal(made.text.price, '');
});

test('「明日」を日付に直したものは、暦と合うときだけ残す', () => {
  assert.deepEqual(keepFacts(text({ period: '1/1（金）から' }), '明日からのセール', '2026-12-31').dropped, []);
  assert.deepEqual(keepFacts(text({ period: '1月1日から' }), '明日からのセール', '2026-12-31').dropped, []);
  assert.deepEqual(keepFacts(text({ period: '1/3から' }), '明日からのセール', '2026-12-31').dropped, ['period']);
  assert.deepEqual(keepFacts(text({ period: '1/2〜1/3' }), '今週末のセール', '2026-12-31').dropped, []);
  assert.deepEqual(keepFacts(text({ period: '1/2〜1/3' }), 'セールの画像', '2026-12-31').dropped, ['period']);
});

test('漢字の数を算用数字に直した字は外さない', () => {
  assert.deepEqual(keepFacts(text({ price: '300円' }), 'コーヒー三百円', '2026-12-31').dropped, []);
});

test('推論が使えないときは、頼みの言葉から組む', () => {
  const p = plainPlan('焼きたてメロンパンの画像を作って。1 個 380 円');
  assert.equal(p.text.headline, '焼きたてメロンパン');
  assert.equal(p.text.price, '380 円');
  assert.equal(p.text.period, '');
  assert.equal(p.scene, '');
  assert.deepEqual(sidesIn('縦と横で作って'), ['landscape', 'portrait']);
  assert.deepEqual(sidesIn('縦長で'), ['portrait']);
  assert.deepEqual(sidesIn('縦縞の服の画像'), []);
});

test('決まった言い方の直しは、推論が無くても読む', () => {
  const now = { title: 'パン', request: 'パン', text: text({ headline: 'パン' }), look: DEFAULT_MEDIA_LOOK, art: 'none' as const, style: null, scene: '' };
  assert.equal(plainChange(now, '字をもっと大きく')!.scale, 1.2);
  assert.ok(plainChange(now, 'もっと明るく')!.bright > 1);
  assert.deepEqual(plainChange(now, '縦も作って')!.sides, ['portrait']);
  assert.equal(plainChange(now, 'いい感じに'), null);
});

test('画像は画面の大きさで組み、字の無いときは絵だけにする', () => {
  const image = { bytes: samplePng(), mimeType: 'image/png' };
  for (const [side, w, h] of [['landscape', 1920, 1080], ['portrait', 1080, 1920]] as const) {
    const r = composeMedia({ side, text: text({ headline: '年末年始の営業のお知らせと休業日のご案内', price: '全品 20% オフ', period: '1/5（火）〜1/31（日）' }), look: { ...DEFAULT_MEDIA_LOOK, scale: 1.5 }, color: '#1f5f8b', image, mark: true });
    assert.deepEqual([imageSize(r.full).width, imageSize(r.full).height], [w, h]);
    assert.ok(r.small.length < r.full.length);
  }
  const svg = mediaSvg({ side: 'landscape', text: EMPTY_MEDIA_TEXT, look: DEFAULT_MEDIA_LOOK, color: '#1f5f8b', image, mark: true });
  assert.match(svg, /イメージ/);
  assert.doesNotMatch(svg, /id="veil"/);
  const escaped = mediaSvg({ side: 'landscape', text: text({ headline: '<b>&' }), look: DEFAULT_MEDIA_LOOK, color: '#1f5f8b', image: null, mark: false });
  assert.match(escaped, /&lt;b&gt;&amp;/);
  const png = samplePng();
  assert.equal(fitPng(png, png.length), png);
  assert.equal(imageSize(fitPng(png, 10)).width, Math.round(imageSize(png).width * 0.55));
});

test('言葉の終わりを行の頭に置かない', () => {
  assert.deepEqual(wrapAt('2027 年の手帳がそろいました', 12), ['2027 年の手帳が', 'そろいました']);
  assert.deepEqual(wrapAt('お正月も休まず営業しております', 12), ['お正月も休まず', '営業しております']);
  assert.deepEqual(wrapAt('本日のおすすめをご用意しています', 12), ['本日のおすすめを', 'ご用意しています']);
});

test('絵の指示には頼みの文を入れず、字を描かせない。医療なら前と後の比べを禁じる', () => {
  const p = mediaPrompt({ scene: '朝の光の中のパン', style: 'real', shape: 'square', place: 'bottom', text: true, health: true, look: '' });
  assert.match(p, /朝の光の中のパン/);
  assert.match(p, /字・数字・記号・看板・ロゴを描かない/);
  assert.match(p, /中央に寄せる/);
  assert.match(p, /前/);
  assert.equal(imageUsd('gemini-nano-banana-2.1', '2K'), 0.0504);
  assert.equal(imageUsd('gemini-nano-banana-2.1'), 0.0336);
});

/** 案・直し・点検に決まった答えを返し、絵を描く推論。 */
function fakeLlm(o: { plan?: object; change?: object; ok?: boolean; fail?: boolean } = {}) {
  const llm = {
    name: 'fake', drawn: 0, prompts: [] as string[], sizes: [] as string[],
    complete: async (req: { messages: { content: unknown }[] }) => {
      const sys = String(req.messages[0]?.content ?? '');
      if (sys.includes('画像を 1 枚作ります')) {
        return { text: JSON.stringify({ title: '焼きたてメロンパン', style: 'real', scene: '焼きたてのメロンパン', text: { headline: '焼きたてメロンパン', sub: '', price: '1 個 380 円', period: '' }, place: 'bottom', sides: [], health: false, ...o.plan }), tokensUsed: 1 };
      }
      if (sys.includes('頼みのとおりに直します')) return { text: JSON.stringify(o.change ?? {}), tokensUsed: 1 };
      return { text: '{"items":[]}', tokensUsed: 1 };
    },
    extractFromImage: async () => ({ text: JSON.stringify({ x: 0.7, y: 0.4, bright: 1.2, place: 'left', beforeAfter: o.ok === false }), tokensUsed: 1 }),
    generateImage: async (req: { prompt: string; size?: string; aspectRatio: string }) => {
      llm.drawn += 1;
      llm.prompts.push(req.prompt);
      llm.sizes.push(`${req.aspectRatio} ${req.size}`);
      return o.fail ? null : { bytes: samplePng(), mimeType: 'image/png' };
    },
  };
  return llm;
}

function setup(o: { llm?: unknown; settings?: Partial<TenantSettings>; screens?: MediaScreen[]; placeError?: string; usable?: boolean } = {}) {
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, mediaStudio: { enabled: true, monthlyImages: 300, monthlyVideoSeconds: 300 }, ...o.settings };
  const users = [{ id: 'boss', displayName: '店長', roles: ['admin'] }, { id: 'u1', displayName: '店員', roles: ['member'] }, { id: 'u2', displayName: '別の店員', roles: ['member'] }];
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  const metas = new Map<string, unknown>();
  const repo = {
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings, listTenantIds: async () => ['t1'],
    listUserGroupIds: async () => [], appendAudit: async (e: never) => { audits.push(e); }, getFile: async (_t: string, id: string) => metas.get(id) ?? null, listApprovalsForFileInput: async () => [],
  } as unknown as Repository;
  const files = new MemoryFileStore();
  const store = new MemoryMediaStudioStore();
  store.now = () => NOW;
  const added: { name: string; aiMade: boolean }[] = [];
  const placed: string[][] = [];
  const signage: MediaSignage = {
    usable: async () => o.usable !== false, screens: async () => o.screens ?? [],
    addImage: async (_t, _u, _b, name, aiMade) => { added.push({ name, aiMade }); return { assetId: `a${added.length}` }; },
    place: async (_t, _u, screenId, assetId, replace) => { placed.push([screenId, assetId, replace ?? '']); return o.placeError === screenId ? { error: '満杯です' } : null; },
  };
  const llm = (o.llm ?? { name: 'stub', complete: async () => ({ text: '', tokensUsed: 0 }) }) as LlmProvider;
  const service = new MediaStudioService({ store, repo, files, llmFor: async () => llm, signage, now: () => NOW });
  const upload = async (owner: string) => {
    metas.set('f1', { id: 'f1', ownerUserId: owner, kind: 'png', mime: 'image/png', runId: null });
    await files.put('t1', 'f1', samplePng());
    return 'f1';
  };
  return { service, store, files, audits, added, placed, repo, upload, setSettings: (s: Partial<TenantSettings>) => { settings = { ...settings, ...s }; } };
}
const u1 = { tenantId: 't1', userId: 'u1' };
const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), JSON.stringify(r)); return r as T; };

test('作る: AI の絵に字を重ね、作った版・費用・監査ログを残す', async () => {
  const llm = fakeLlm();
  const x = setup({ llm });
  const r = ok(await x.service.create(u1, { request: '焼きたてメロンパンの画像。1 個 380 円' }));
  const v = r.versions[0]!;
  assert.equal(r.work.createdByName, '店員');
  assert.deepEqual([v.art, v.style, v.sides, v.text.price], ['ai', 'real', ['landscape'], '1 個 380 円']);
  assert.ok(v.costJpy > 5);
  assert.deepEqual(llm.sizes, ['16:9 2K']);
  assert.ok(v.notes.includes('期間は入れていません'));
  assert.ok(!('scene' in v) && !('parts' in v));
  const f = await x.service.file(u1, r.work.id, v.id, 'landscape', false);
  assert.equal(imageSize(f!.bytes).width, 1920);
  assert.equal(await x.service.file(u1, r.work.id, v.id, 'portrait', false), null);
  assert.equal(await x.service.file({ tenantId: 't2', userId: 'u1' }, r.work.id, v.id, 'landscape', false), null);
  assert.equal(x.audits[0]!.action, 'media.create');
  assert.doesNotMatch(JSON.stringify(x.audits), /メロンパン/);
  // 同じ頼みなら、描いた絵を使い回す
  assert.equal(ok(await x.service.create(u1, { request: '焼きたてメロンパンの画像。1 個 380 円' })).versions[0]!.costJpy, 0);
  assert.equal(llm.drawn, 1);
  assert.equal((await x.service.page(u1, { limit: 50, offset: 0 })).total, 2);
});

test('作る: 推論が足した値段は外し、伝える', async () => {
  const r = ok(await setup({ llm: fakeLlm() }).service.create(u1, { request: '焼きたてメロンパンの画像' }));
  assert.equal(r.versions[0]!.text.price, '');
  assert.match(r.versions[0]!.notes.join(), /頼みに無い数字があったため、値段を外しました|頼みに無い数字があったため/);
});

test('作る: 画面が縦と横なら両方の向き。絵は正方形で 1 枚だけ描く', async () => {
  const llm = fakeLlm();
  const screens: MediaScreen[] = [{ id: 's1', name: '入口', orientation: 'landscape' }, { id: 's2', name: '待合', orientation: 'portrait' }];
  const r = ok(await setup({ llm, screens }).service.create(u1, { request: '380 円のパン' }));
  assert.deepEqual(r.versions[0]!.sides, ['landscape', 'portrait']);
  assert.deepEqual(llm.sizes, ['1:1 2K']);
});

test('作る: 上限・描けない AI・描けなかったときも止めず、会社の色の地にして伝える', async () => {
  const limited = setup({ llm: fakeLlm(), settings: { mediaStudio: { enabled: true, monthlyImages: 0, monthlyVideoSeconds: 300 } } });
  const a = ok(await limited.service.create(u1, { request: '380 円のパン' })).versions[0]!;
  assert.equal(a.art, 'none');
  assert.match(a.notes.join(), /今月の絵の上限（0 枚）に達したため、会社の色の地にしました/);
  const failed = fakeLlm({ fail: true });
  assert.match(ok(await setup({ llm: failed }).service.create(u1, { request: '380 円のパン' })).versions[0]!.notes.join(), /絵を描けなかったため、会社の色の地にしました/);
  assert.equal(failed.drawn, 2);
  const stub = ok(await setup().service.create(u1, { request: '本日のおすすめの画像を作って' })).versions[0]!;
  assert.deepEqual([stub.art, stub.text.headline, stub.look.place], ['none', '本日のおすすめ', 'center']);
});

test('作る: 前と後の比べに見える絵は使わない（医療の会社）。使わなかった絵も数える', async () => {
  const llm = fakeLlm({ ok: false });
  const x = setup({ llm, settings: { webColumns: { ...DEFAULT_TENANT_SETTINGS.webColumns, rules: ['medical'] } } });
  const v = ok(await x.service.create(u1, { request: '380 円のパン' })).versions[0]!;
  assert.match(llm.prompts[0]!, /前/);
  if (v.art === 'none') assert.equal((await x.service.usage('t1')).used, 2);
  else assert.fail('前と後の比べに見える絵を使った');
});

test('写真は切り抜きと明るさだけを変え、ほかの人のファイルは使わせない', async () => {
  const llm = fakeLlm();
  const x = setup({ llm });
  const v = ok(await x.service.create(u1, { request: '380 円のパン', photoFileId: await x.upload('u1') })).versions[0]!;
  assert.deepEqual([v.art, llm.drawn, v.look.focus.x, v.look.bright, v.look.place], ['photo', 0, 0.7, 1.2, 'left']);
  await x.upload('u2');
  assert.ok('error' in await x.service.create(u1, { request: 'パン', photoFileId: 'f1' }));
});

test('直す: 字の直しでは描き直さず、別の案なら描き直す。版に戻せる', async () => {
  const same = { title: '焼きたてメロンパン', text: { headline: '焼きたてメロンパン', price: '400 円' }, scale: 1.2, bright: 1, redraw: false };
  const llm = fakeLlm({ change: same });
  const x = setup({ llm });
  const made = ok(await x.service.create(u1, { request: 'メロンパン 1 個 380 円' }));
  const r = ok(await x.service.revise(u1, made.work.id, '値段を 400 円に。字も大きく'));
  assert.equal(llm.drawn, 1);
  assert.deepEqual([r.versions.length, r.versions[0]!.no, r.versions[0]!.text.price, r.versions[0]!.look.scale, r.versions[0]!.costJpy], [2, 2, '400 円', 1.2, 0]);
  Object.assign(same, { redraw: true, scene: '夕方のパン屋' });
  assert.ok(ok(await x.service.revise(u1, made.work.id, '別の案にして')).versions[0]!.costJpy > 0);
  assert.equal(llm.drawn, 2);
  const edited = ok(await x.service.editText(u1, made.work.id, { headline: '本日限り 50 円引き' }));
  assert.equal(edited.versions[0]!.text.headline, '本日限り 50 円引き');
  const back = ok(await x.service.restore(u1, made.work.id, made.versions[0]!.id));
  assert.equal(back.work.currentVersionId, made.versions[0]!.id);
  assert.ok('error' in await x.service.restore(u1, made.work.id, 'ない版'));
});

test('直す: 描き直せなければ、前の絵のままにする', async () => {
  const llm = fakeLlm({ change: { redraw: true, scene: '夜のパン屋' } });
  const x = setup({ llm });
  const made = ok(await x.service.create(u1, { request: '380 円のパン' }));
  x.setSettings({ mediaStudio: { enabled: true, monthlyImages: 1, monthlyVideoSeconds: 300 } });
  const v = ok(await x.service.revise(u1, made.work.id, '別の案に')).versions[0]!;
  assert.equal(v.art, 'ai');
  assert.match(v.notes.join(), /上限（1 枚）に達したため、前の絵のままにしました/);
});

test('部品を片付けた後: 写真は渡し直してもらい、できあがりは残る', async () => {
  const x = setup({ llm: fakeLlm({ change: { scale: 1.2 } }) });
  const made = ok(await x.service.create(u1, { request: '380 円のパン', photoFileId: await x.upload('u1') }));
  assert.equal(await x.service.tick(new Date(NOW.getTime() + 89 * 86_400_000)), 0);
  assert.equal(await x.service.tick(new Date(NOW.getTime() + 91 * 86_400_000)), 1);
  assert.match(JSON.stringify(await x.service.revise(u1, made.work.id, '字を大きく')), /写真を渡し直してください/);
  assert.match(JSON.stringify(await x.service.editText(u1, made.work.id, { headline: '新しい字' })), /写真を渡し直してください/);
  assert.ok(await x.service.file(u1, made.work.id, made.versions[0]!.id, 'landscape', false));
});

test('サイネージに送る: 足りない向きを足し、前のものと入れ替え、送れなかった画面を伝える', async () => {
  const llm = fakeLlm({ change: { scale: 1.2 } });
  const screens: MediaScreen[] = [{ id: 's1', name: '入口', orientation: 'landscape' }, { id: 's2', name: '待合', orientation: 'portrait' }];
  const x = setup({ llm, screens, placeError: 's9' });
  const made = ok(await x.service.create(u1, { request: '380 円のパン', sides: ['landscape'] }));
  assert.deepEqual(ok(await x.service.send(u1, made.work.id, { screenIds: ['s1', 's2'] })), { screens: ['入口', '待合'], problems: [] });
  assert.deepEqual(llm.sizes, ['16:9 2K', '9:16 2K']);
  assert.deepEqual(x.added.map((a) => a.aiMade), [true, true]);
  const after = (await x.service.get(u1, made.work.id))!;
  assert.equal(after.versions.length, 1);
  assert.deepEqual(after.versions[0]!.sides, ['landscape', 'portrait']);
  assert.equal(after.work.sent.length, 2);
  await x.service.revise(u1, made.work.id, '字を大きく');
  ok(await x.service.send(u1, made.work.id, { screenIds: ['s1'], replace: true }));
  assert.deepEqual(x.placed.at(-1), ['s1', 'a3', 'a1']);
  assert.deepEqual(ok(await x.service.send(u1, made.work.id, { screenIds: [] })).screens, []);
  assert.ok('error' in await x.service.send(u1, made.work.id, { screenIds: ['知らない画面'] }));
  assert.match(JSON.stringify(await setup({ usable: false }).service.send(u1, 'x', {})), /サイネージは使えません/);
});

test('削除できるのは、作った人と管理者だけ', async () => {
  const x = setup();
  const a = ok(await x.service.create(u1, { request: 'お知らせ' }));
  assert.match((await x.service.remove({ tenantId: 't1', userId: 'u2' }, a.work.id))!, /作った人と管理者だけ/);
  assert.equal(await x.service.remove({ tenantId: 't1', userId: 'boss' }, a.work.id), null);
  assert.equal(await x.service.get(u1, a.work.id), null);
  assert.equal(await x.files.get('t1', `media-${a.versions[0]!.id}-landscape`), null);
});

test('サイネージの流れ: すべての時間帯の最後に足し、入れ替えは同じ場所で行う', async () => {
  const calls: unknown[] = [];
  const svc = {
    overview: async () => ({ screens: [{ id: 's1', name: '入口', orientation: 'landscape', extra: 1 }] }),
    addAsset: async (_t: string, _u: string, up: { mime: string; aiMade: boolean; thumbnail: unknown }) => { calls.push([up.mime, up.aiMade, !!up.thumbnail]); return { asset: { id: 'a1' } }; },
    putInFlows: async (...a: unknown[]) => { calls.push(a.slice(2)); return null; },
  } as unknown as SignageService;
  const m = signageForMedia(svc, async () => ({}));
  assert.deepEqual(await m.screens('t1'), [{ id: 's1', name: '入口', orientation: 'landscape' }]);
  assert.deepEqual(await m.addImage('t1', 'u1', composeMedia({ side: 'landscape', text: text({ headline: 'お知らせ' }), look: DEFAULT_MEDIA_LOOK, color: '#1f5f8b', image: null, mark: false }).full, 'お知らせ', true), { assetId: 'a1' });
  assert.deepEqual(calls[0], ['image/png', true, true]);
  await m.place('t1', 'u1', 's1', 'a1', 'a0');
  assert.deepEqual(calls[1], ['s1', 'a1', 'a0']);
});

test('ツール: 使えない人には使えないと返し、拡張機能からは画面に出させない', async () => {
  const tool = (n: string) => MEDIA_STUDIO_TOOLS.find((t) => t.name === n)!;
  const screens: MediaScreen[] = [{ id: 's1', name: '入口の画面', orientation: 'landscape' }, { id: 's2', name: '待合', orientation: 'landscape' }];
  const x = setup({ llm: fakeLlm({ change: { scale: 1.2 } }), screens });
  const ctx = { ...u1, mediaStudio: { service: x.service, access: () => mediaStudioAccess(x.repo)('t1', 'u1') } } as unknown as ToolContext;
  assert.equal((await tool('media.find').invoke({}, u1 as never) as { available: boolean }).available, false);
  const made = await tool('media.create').invoke({ request: 'メロンパン 380 円' }, ctx) as { workId: string; created: { art: string; path: string } };
  assert.deepEqual([made.created.art, made.created.path], ['AI の絵', `/media/${made.workId}`]);
  await tool('media.create').invoke({ request: 'メロンパン 380 円の朝' }, ctx);
  assert.equal((await tool('media.revise').invoke({ query: 'メロンパン', instruction: '大きく' }, ctx) as { candidates: unknown[] }).candidates.length, 2);
  assert.deepEqual((await tool('media.signage').invoke({ workId: made.workId, screen: '入口' }, ctx) as { sent: string[] }).sent, ['入口の画面']);
  assert.deepEqual((await tool('media.signage').invoke({ workId: made.workId, screen: '厨房' }, ctx) as { screens: string[] }).screens, ['入口の画面', '待合']);
  assert.equal((await tool('media.signage').invoke({ workId: made.workId }, { ...ctx, extensionOrigin: 'private' }) as { available: boolean }).available, false);
  assert.deepEqual((await tool('media.revise').invoke({ workId: made.workId, instruction: '大きく' }, ctx) as { onSignage: string[] }).onSignage, ['入口の画面']);
  assert.equal((await tool('media.find').invoke({ query: '朝' }, ctx) as { count: number }).count, 1);
  x.setSettings({ mediaStudio: { enabled: false, monthlyImages: 300, monthlyVideoSeconds: 300 } });
  assert.equal((await tool('media.create').invoke({ request: 'パン' }, ctx) as { available: boolean }).available, false);
});
