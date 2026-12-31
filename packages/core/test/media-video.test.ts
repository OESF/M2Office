/**
 * @file 動画の作成の単体テスト（仕様書 第64.6節〜第64.9節）。台本（頼みに無い数字・型の直し・立体の数・点検・推論なし）・場面の時間・色の明るさの差・
 * 立体の動き・曲と効果音・頼んでからできるまで（知らせ・サイネージ・使い回し・作れないとき・止まったとき）・台本の直し・本格版の受け取り・本物の ffmpeg での書き出し。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TENANT_SETTINGS, EMPTY_MEDIA_SCENE, MEDIA_FPS, MEDIA_SOLID_MOVES, solidFrame, solidSettled,
  type MediaScene, type MediaScreen, type MediaScript, type MediaSolidMove, type Notification, type SolidSpec, type TenantSettings,
} from '@m2office/shared';
import {
  MemoryFileStore, MemoryMediaStudioStore, MediaStudioService, factCheck, fitScene, keepSceneFacts, planScript, readScene, renderCover, renderMovie, secondsIn,
  type LlmProvider, type MediaSignage, type MovieJob, type Repository, type ScriptAsk,
} from '../src/index.js';
import { ffmpegInfo, type FfmpegInfo } from '../src/media/compose.js';
import { synthBeat } from '../src/media/beats.js';
import { samplesToWav } from '../src/media/wav.js';
import { readMp4 } from '../src/signage/mp4.js';
import { Glyphs } from '../src/media-studio/motion/glyphs.js';
import { contrast, paletteOf } from '../src/media-studio/motion/palette.js';
import { effectCues } from '../src/media-studio/motion/sound.js';
import { mediaTimeline, readingTime } from '../src/media-studio/motion/timeline.js';

const NOW = new Date('2026-12-31T01:00:00Z');
const scene = (x: Partial<MediaScene>): MediaScene => ({ ...EMPTY_MEDIA_SCENE, ...x });
const ask = (x: Partial<ScriptAsk> = {}): ScriptAsk => ({
  request: '春のセールの動画。コーヒー豆 1200 円、3 割引', today: '2026-12-31', company: { legalName: '株式会社サンプル珈琲', shortName: 'サンプル珈琲', address: '東京都千代田区 1-1', phone: '03-0000-0000', website: 'https://www.sample.example/' },
  photos: 0, seconds: null, health: false, tone: '', canSpeak: true, canDraw: true, ...x,
});

/** 台本・点検・画像の案に、決まった答えを返す推論。 */
function fakeLlm(o: { script?: object; review?: object; speech?: boolean; draw?: boolean } = {}) {
  const calls = { script: 0, speech: [] as string[], styles: [] as string[], drawn: 0, systems: [] as string[] };
  const llm = {
    name: 'fake',
    complete: async (req: { messages: { content: unknown }[] }) => {
      const sys = String(req.messages[0]?.content ?? '');
      calls.systems.push(sys);
      if (sys.includes('台本を書きます')) { calls.script++; return { text: JSON.stringify(o.script ?? SCRIPT), tokensUsed: 1 }; }
      if (sys.includes('台本を点検します')) return { text: JSON.stringify(o.review ?? { items: [], notes: [] }), tokensUsed: 1 };
      return { text: '{"kind":"video"}', tokensUsed: 1 };
    },
    extractFromImage: async () => ({ text: '{"x":0.5,"y":0.5,"bright":1}', tokensUsed: 1 }),
    ...(o.speech === false ? {} : { generateSpeech: async ({ text, style }: { text: string; style?: string }) => { calls.speech.push(text); calls.styles.push(style ?? ''); return { wav: samplesToWav({ samples: new Int16Array(24_000 * 1.5), sampleRate: 24_000 }), durationMs: 1500 }; } }),
    ...(o.draw === false ? {} : { generateImage: async () => { calls.drawn++; return { bytes: renderCover({ title: '見本', background: { kind: 'template', pattern: 'dots', color: '#335577' } }), mimeType: 'image/png' }; } }),
  };
  return { llm: llm as unknown as LlmProvider, calls };
}

const SCRIPT = {
  title: '春のセール', seconds: 30, style: 'real', energy: 'lively', beat: 'upbeat', voice: 'bright', transitions: ['push'], sound: { narration: true, music: true }, sides: [], health: false,
  scenes: [
    { kind: 'title', head: '春のセール', sub: 'はじまりました', strong: ['春'], accents: ['underline', 'burst', 'pulse'], solid: { move: 'orbit', finish: 'metal' }, narration: '春のセールが始まりました。', delivery: 'わくわくした声で' },
    { kind: 'photo', head: '香り高い豆', pictures: ['朝の光の中のコーヒー豆'], narration: '香り高い豆をどうぞ。' },
    { kind: 'count', head: 'コーヒー豆', number: '1,200', unit: '円', solid: { move: 'drop', finish: 'gloss' }, narration: '' },
    { kind: 'impact', head: '全品 50% オフ', narration: '' },
  ],
  end: { sub: 'お待ちしています', narration: 'お待ちしています。', show: ['address', 'website'], solid: { move: 'spin', finish: 'gloss' } },
};

// ---- 台本 --------------------------------------------------------------------------------------

test('台本: 頼みに無い数字の場面を外し、締めは会社の情報だけで組む', async () => {
  const { llm } = fakeLlm();
  const p = await planScript(llm, ask());
  assert.deepEqual(p.script.scenes.map((s) => s.kind), ['title', 'photo', 'count', 'end']);
  assert.deepEqual(p.script.scenes[0]!.accents, ['underline', 'burst'], '強め方は 2 つまで');
  const end = p.script.scenes.at(-1)!;
  assert.equal(end.head, 'サンプル珈琲');
  assert.deepEqual(end.lines, ['東京都千代田区 1-1', 'sample.example']);
  assert.match(p.notes.join(''), /頼みに無い数字/);
  assert.equal(p.script.voice, 'bright');
  assert.deepEqual([p.script.seconds, p.script.beat, p.script.energy], [30, 'upbeat', 'lively']);
});

test('台本: 言っていない割引は、漢字で書いても読み上げでも通さない。項目の数は言ってよい', () => {
  const ok = factCheck('コーヒー豆 1200 円', '2026-12-31');
  const kept = (x: Partial<MediaScene>) => keepSceneFacts(scene(x), ok).scene;
  assert.equal(kept({ narration: 'いまだけ二割引です' }).narration, '');
  assert.equal(kept({ narration: '千二百円でお届けします' }).narration, '千二百円でお届けします');
  assert.equal(kept({ narration: 'いまだけ三百円引き' }).narration, '');
  assert.equal(kept({ narration: '一人ひとりに、心をこめて' }).narration, '一人ひとりに、心をこめて');
  assert.equal(kept({ kind: 'list', head: '3 つの理由', lines: ['香り', 'コク', 'あと味'] }).head, '3 つの理由');
  assert.equal(kept({ kind: 'list', head: '3 割引', lines: ['香り', 'コク', 'あと味'] }).head, '');
});

test('台本: 材料の足りない場面は組める型に替え、医療では二つを並べない', () => {
  const o = { health: false, pictures: 0 };
  assert.equal(fitScene(scene({ kind: 'count', head: '価格', number: '約 30' }), o)!.kind, 'impact');
  assert.equal(fitScene(scene({ kind: 'photo', head: '店内' }), o)!.kind, 'title');
  assert.equal(fitScene(scene({ kind: 'photos', head: '店内' }), { ...o, pictures: 1 })!.kind, 'photo');
  assert.equal(fitScene(scene({ kind: 'list', head: '特長', lines: ['一つだけ'] }), o)!.kind, 'impact');
  assert.equal(fitScene(scene({ kind: 'versus', head: '比べ', lines: ['前', '後'] }), { ...o, health: true })!.kind, 'list');
  assert.equal(fitScene(scene({ kind: 'impact' }), o), null);
  assert.equal(fitScene(scene({ kind: 'title', head: 'とても長くて立体にはできない見出しの言葉です', solid: { move: 'orbit', finish: 'metal' } }), o)!.solid, null);
  assert.deepEqual(fitScene(scene({ kind: 'title', head: '新茶', strong: ['新茶', '紅茶'] }), o)!.strong, ['新茶']);
  assert.deepEqual(readScene({ kind: 'なぞ', accents: ['pulse', 'なぞ'], solid: { move: 'なぞ', finish: 'matte' } }).solid, { move: 'orbit', finish: 'matte' });
});

test('台本: 立体は言われなければ 3 場面まで。長すぎれば 1 度だけ書き直させる', async () => {
  const solid = { move: 'drop', finish: 'metal' };
  const many = { ...SCRIPT, scenes: ['あさ', 'ひる', 'ゆう', 'よる'].map((head) => ({ kind: 'impact', head, solid })) };
  assert.equal((await planScript(fakeLlm({ script: many }).llm, ask())).script.scenes.filter((s) => s.solid).length, 3);
  assert.equal((await planScript(fakeLlm({ script: many }).llm, ask({ request: '立体の文字をたくさん使った動画' }))).script.scenes.filter((s) => s.solid).length, 5);
  const long = fakeLlm({ script: { ...SCRIPT, scenes: Array.from({ length: 5 }, () => ({ kind: 'list', head: 'とても長い見出しの場面です', lines: ['長い項目の一つ目です', '長い項目の二つ目です', '長い項目の三つ目です'], narration: 'あ'.repeat(120) })) } });
  await planScript(long.llm, ask({ seconds: 15 }));
  assert.equal(long.calls.script, 2);
});

test('台本: 別の推論の点検を当てる。頼みに無い数字と、会社の名前は書き換えさせない', async () => {
  const { llm } = fakeLlm({ review: { items: [
    { scene: 0, field: 'sub', text: '始まりました' }, { scene: 1, field: 'head', text: '90% オフの豆' }, { scene: 3, field: 'head', text: '別の会社' }, { scene: 9, field: 'head', text: '無い場面' },
  ], notes: ['「香り高い」の言い方を確かめてください'] } });
  const p = await planScript(llm, ask());
  assert.equal(p.script.scenes[0]!.sub, '始まりました');
  assert.equal(p.script.scenes[1]!.head, '香り高い豆');
  assert.equal(p.script.scenes[3]!.head, 'サンプル珈琲');
  assert.ok(p.notes.includes('点検で、1 か所の字を直しました'));
  assert.ok(p.notes.includes('「香り高い」の言い方を確かめてください'));
});

test('台本: 推論が使えないときも、頼みの言葉から短く組む。声と絵を使えない AI には書かせない', async () => {
  const stub = { name: 'stub', complete: async () => { throw new Error('使わない'); } } as unknown as LlmProvider;
  const p = await planScript(stub, ask({ request: '焼きたてメロンパンの動画を作って。1 個 380 円', photos: 2 }));
  assert.deepEqual(p.script.scenes.map((s) => s.kind), ['title', 'photos', 'count', 'end']);
  assert.deepEqual([p.script.scenes[2]!.number, p.script.scenes[2]!.unit, p.script.seconds, p.script.voice], ['380', '円', 15, null]);
  const none = fakeLlm();
  const q = await planScript(none.llm, ask({ canSpeak: false, canDraw: false }));
  assert.equal(q.script.voice, null);
  assert.ok(q.script.scenes.every((s) => !s.pictures.length));
  assert.match(none.calls.systems[0]!, /絵は使えないので/);
  assert.deepEqual(['30秒で', '１分の動画', '短い動画'].map(secondsIn), [30, 60, null]);
});

// ---- 時間・色・動き・音 ------------------------------------------------------------------------

test('場面の時間: 読める長さを守り、拍に合わせ、全体は台本の秒数ちょうど。入らなければ真ん中を外す', () => {
  const s = [scene({ head: '春のセール' }), scene({ kind: 'list', head: '特長', lines: ['香り', 'コク', 'あと味'] }), scene({ kind: 'end', head: 'サンプル珈琲' })];
  const { timeline: t, kept } = mediaTimeline({ seconds: 15, beat: 'upbeat', scenes: s }, [2000, 0, 0]);
  assert.deepEqual(kept, [0, 1, 2]);
  assert.ok(Math.abs(t.durations.reduce((a, b) => a + b, 0) - 15) < 1e-9);
  t.starts.forEach((x) => assert.ok(Math.abs(x / t.beat - Math.round(x / t.beat)) < 1e-6, '拍の上で切り替わる'));
  s.forEach((x, i) => assert.ok(t.durations[i]! >= readingTime(x) - t.beat * 0.2));
  const over = mediaTimeline({ seconds: 15, beat: null, scenes: [s[0]!, ...Array.from({ length: 6 }, () => s[1]!), s[2]!] }, [0, 0, 5000, 0, 0, 0, 0, 0]);
  assert.ok(over.dropped.includes(2), 'いちばん長い場面から外す');
  assert.ok(over.kept.includes(0) && over.kept.includes(7), '最初と最後は残す');
});

test('色: どの会社の色でも、字と地の明るさの差が大きい字の目安（3）を超える', () => {
  for (const color of ['#1f5f8b', '#d9322e', '#ffd000', '#2e8b57', '#111111', '#f7f7f7', '#8a2be2', '#ff7f0e']) {
    for (const [tone, c] of Object.entries(paletteOf(color))) {
      if (typeof c === 'string') continue;
      for (const on of [c.bg, c.glow]) for (const k of ['ink', 'strong'] as const) assert.ok(contrast(c[k], on) >= 2.95, `${color} ${tone} ${k} ${contrast(c[k], on).toFixed(2)}`);
    }
  }
});

test('立体の動き: どの動きも、決めた時刻には字がそろって正面を向き、画面に収まる', () => {
  const g = new Glyphs();
  for (const move of Object.keys(MEDIA_SOLID_MOVES) as MediaSolidMove[]) {
    const spec: SolidSpec = { lines: [{ text: '新生活', strong: [true, true, true] }, { text: 'フェア', strong: [] }], move, aspect: 16 / 9, lift: 0, room: 0.7, seconds: 5, energy: 1.3, confetti: 1.15 };
    const f = solidFrame(spec, solidSettled(spec), (ch) => g.width(ch));
    assert.equal(f.glyphs.length, 6, move);
    for (const o of f.glyphs) {
      const turn = Math.abs(((o.r[1] + Math.PI) % (Math.PI * 2)) - Math.PI);
      assert.ok(Math.abs(o.p[0]) < 6.3 && Math.abs(o.p[1]) < 3.5 && Math.abs(o.p[2]) < 0.6 && turn < 0.2, `${move} ${JSON.stringify(o)}`);
    }
    assert.deepEqual(solidFrame(spec, 1.234, () => 1), solidFrame(spec, 1.234, () => 1), '同じ時刻なら、いつも同じ');
  }
});

test('曲と効果音: 長さが合い、音が割れない。効果音は、にぎやかのときだけ', () => {
  const p = synthBeat('upbeat', 4, [{ at: 1, sound: 'hit' }, { at: -0.05, sound: 'whoosh' }]);
  assert.ok(Math.abs(p.samples.length / p.sampleRate / ((p as { channels?: number }).channels ?? 1) - 4) < 0.05);
  assert.ok(p.samples.some((x) => Math.abs(x) > 2000));
  const script = { energy: 'normal' as const, scenes: [scene({ head: '見出し' }), scene({ kind: 'count', number: '30', unit: '円' })] };
  const { timeline } = mediaTimeline({ seconds: 15, beat: 'light', scenes: script.scenes }, [0, 0]);
  assert.deepEqual(effectCues(script, timeline), []);
  const cues = effectCues({ ...script, energy: 'lively' }, timeline);
  assert.ok(cues.some((c) => c.sound === 'hit') && cues.every((c) => c.at < 15));
});

// ---- 頼んでからできるまで ----------------------------------------------------------------------

const FF: FfmpegInfo = { path: 'ffmpeg', encoder: 'libx264' } as unknown as FfmpegInfo;
const SCREENS: MediaScreen[] = [{ id: 's1', name: '入口', orientation: 'landscape' }, { id: 's2', name: '待合', orientation: 'portrait' }];

function setup(o: Parameters<typeof fakeLlm>[0] & { ffmpeg?: FfmpegInfo | null; render?: () => Promise<{ mp4: Uint8Array; poster: Uint8Array }> } = {}) {
  const files = new MemoryFileStore();
  const store = new MemoryMediaStudioStore();
  const notes: Notification[] = [];
  const jobs: MovieJob[] = [];
  const added: { name: string; aiMade: boolean; sound: boolean }[] = [];
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, shortName: 'サンプル珈琲' } };
  const { llm, calls } = fakeLlm(o);
  const signage: MediaSignage = {
    usable: async () => true, screens: async () => SCREENS, addImage: async () => ({ assetId: 'img' }), place: async () => null,
    addVideo: async (_t, _u, _b, name, _p, x) => { added.push({ name, ...x }); return { assetId: `a${added.length}` }; },
  };
  const service = new MediaStudioService({
    store, files, signage, now: () => NOW, llmFor: async () => llm,
    repo: {
      getTenantSettings: async () => settings, listTenantIds: async () => ['t1'], appendAudit: async () => undefined, listUserGroupIds: async () => [], findUserById: async () => null, getFile: async () => null, getUserSettings: async () => null,
      createNotification: async (n: Notification) => { notes.push(n); },
    } as unknown as Repository,
    video: {
      ffmpeg: async () => (o.ffmpeg === undefined ? FF : o.ffmpeg),
      render: async (job) => { jobs.push(job); return o.render ? o.render() : { mp4: new Uint8Array([1, 2, 3]), poster: renderCover({ title: '見本', background: { kind: 'template', pattern: 'dots', color: '#335577' } }) }; },
      tracks: { listBgm: async () => [{ id: 'b1', name: '開店の曲', mime: 'audio/mpeg', bytes: 1, durationMs: 1000, createdAt: '' }], getBgm: async (_t, id) => (id === 'b1' ? { mime: 'audio/mpeg', data: new Uint8Array([9]) } : null) },
    },
  });
  return { service, store, files, notes, jobs, added, calls };
}
const me = { tenantId: 't1', userId: 'u1' };
type Env = ReturnType<typeof setup>;
async function create(e: Env, x: Record<string, unknown> = {}) {
  const r = await e.service.create(me, { request: '春のセールの動画。コーヒー豆 1200 円、3 割引', kind: 'video', ...x });
  assert.ok(!('error' in r), JSON.stringify(r));
  return r;
}
const latest = async (e: Env, id: string) => { const r = (await e.service.get(me, id))!; return r.versions.find((v) => v.id === r.work.currentVersionId)!; };

test('作る: 台本をすぐ返し、後ろで描いて、本人に知らせる。ほかの会社の動画は受け持たない', async () => {
  const e = setup();
  const r = await create(e);
  assert.equal(r.work.kind, 'video');
  assert.equal(r.versions[0]!.video!.state, 'waiting');
  assert.equal('film' in r.versions[0]!, false, '部品の ID は画面に返さない');
  assert.equal(await e.service.file(me, r.work.id, r.versions[0]!.id, 'landscape', true), null, 'できるまで、絵は無い');
  assert.equal(await e.store.claimVideo('t2', NOW.toISOString()), null);
  assert.equal(await e.service.video.run(), 1);
  const v = await latest(e, r.work.id);
  assert.equal(v.video!.state, 'ready');
  assert.equal(v.video!.starts.length, v.video!.script.scenes.length);
  assert.equal(v.art, 'ai');
  assert.ok(v.costJpy > 7, '絵と読み上げの費用');
  assert.equal(e.calls.drawn, 1);
  assert.equal(e.calls.speech.length, 3);
  assert.match(e.calls.styles[0]!, /明るく元気に.*わくわくした声で$/, '動画の調子と、場面の読み方を渡す');
  assert.ok(e.calls.styles.every((x) => x.includes('抑揚をつけて')), '読み方の無い場面も、棒読みにしない');
  assert.equal(e.jobs[0]!.mark, true, '本物の写真のような絵には「イメージ」');
  assert.ok(await e.service.file(me, r.work.id, v.id, 'landscape', true));
  assert.deepEqual([e.notes.length, e.notes[0]!.kind, e.notes[0]!.userId], [1, 'media', 'u1']);
  assert.match(e.notes[0]!.body, new RegExp(`\\(/media/${r.work.id}\\)`));
  assert.equal(await e.service.video.run(), 0);
});

test('作る: 動画と言われれば動画、秒数を選べば動画。画像を選べば画像', async () => {
  const e = setup();
  const r = await e.service.create(me, { request: '春のセールの動画' });
  assert.ok(!('error' in r) && r.work.kind === 'video');
  const s = await e.service.create(me, { request: '春のセール', seconds: 15 });
  assert.ok(!('error' in s) && s.versions[0]!.video!.script.seconds === 15);
});

test('作る: ffmpeg の無いサーバーでは理由を返し、描けなければ理由を知らせて作り直せる', async () => {
  const none = await setup({ ffmpeg: null }).service.create(me, { request: '動画', kind: 'video' });
  assert.match((none as { error: string }).error, /ffmpeg/);
  let broken = true;
  const e = setup({ render: async () => { if (broken) throw new Error('動画を描けませんでした（見本）'); return { mp4: new Uint8Array([1]), poster: new Uint8Array() }; } });
  const r = await create(e);
  await e.service.video.run();
  assert.deepEqual([(await latest(e, r.work.id)).video!.state, (await latest(e, r.work.id)).video!.error], ['failed', '動画を描けませんでした（見本）']);
  assert.match(e.notes[0]!.title, /作れませんでした/);
  assert.match((await e.service.send(me, r.work.id, { screenIds: ['s1'] }) as { error: string }).error, /作れていません/);
  broken = false;
  assert.ok(!('error' in await e.service.video.edit(me, r.work.id, {})));
});

test('止まったままの動画は受け持ち直し、何度も止まれば作れなかったことにする', async () => {
  const e = setup();
  const r = await create(e);
  const later = new Date(Date.now() + 1000).toISOString();
  for (let i = 1; i <= 3; i++) assert.equal((await e.store.claimVideo('t1', later))!.tries, i);
  assert.equal(await e.store.claimVideo('t1', '2020-01-01T00:00:00Z'), null, '作っている途中のものは、横取りしない');
  assert.equal((await latest(e, r.work.id)).video!.state, 'making');
  // 5 分より長く止まったものを、4 回目に受け持ったときは作らない
  (e.store as unknown as { claims: Map<string, { at: string; tries: number }> }).claims.get(r.versions[0]!.id)!.at = '2020-01-01T00:00:00Z';
  await e.service.video.run();
  assert.match((await latest(e, r.work.id)).video!.error!, /何度も止まりました/);
  assert.equal(e.jobs.length, 0);
});

test('サイネージ: 作っている途中なら、できてから送る。向きの違う画面には送らず、音ありで足す', async () => {
  const e = setup();
  const r = await create(e, { sides: ['landscape'] });
  const s = await e.service.send(me, r.work.id, { screenIds: ['s1', 's2'], replace: true });
  assert.ok(!('error' in s) && s.later === true);
  assert.deepEqual((s as { screens: string[] }).screens, ['入口']);
  assert.match((s as { problems: string[] }).problems[0]!, /待合: 縦の画面なので/);
  assert.equal(e.added.length, 0);
  await e.service.video.run();
  assert.deepEqual(e.added, [{ name: '春のセール', aiMade: true, sound: true }]);
  assert.match(e.notes[0]!.body, /入口 に送りました/);
  assert.deepEqual((await e.service.get(me, r.work.id))!.work.sent.map((x) => x.screenName), ['入口']);
  assert.match((await e.service.send(me, r.work.id, { screenIds: ['s2'] }) as { error: string }).error, /縦の画面/);
});

test('台本を直す: 変えた読み上げだけを作り直し、絵は使い回す。順番と削除、会社の曲も選べる', async () => {
  const e = setup();
  const r = await create(e);
  await e.service.video.run();
  const before = (await latest(e, r.work.id)).video!.script;
  assert.equal((await e.service.video.edit(me, r.work.id, {}) as { versions: unknown[] }).versions.length, 1, '変わらなければ、版を足さない');
  const patch = { scenes: [{ from: 0, narration: '春がきました。' }, { from: 2 }, { from: 1 }], track: 'b1' };
  const next = await e.service.video.edit(me, r.work.id, patch);
  assert.ok(!('error' in next));
  await e.service.video.run();
  const v = await latest(e, r.work.id);
  assert.deepEqual(v.video!.script.scenes.map((s) => s.kind), [before.scenes[0]!.kind, before.scenes[2]!.kind, before.scenes[1]!.kind]);
  assert.equal(e.calls.drawn, 1, '同じ絵は描き直さない');
  assert.deepEqual(e.calls.speech.slice(3), ['春がきました。']);
  assert.deepEqual([e.jobs[1]!.music!.format, e.jobs[1]!.music!.loop], ['mp3', true]);
  assert.match((await e.service.video.edit(me, r.work.id, { scenes: [{ from: 9 }] }) as { error: string }).error, /場面が見つかりません/);
  assert.match((await e.service.video.edit(me, r.work.id, { scenes: [] }) as { error: string }).error, /1 つは残して/);
  assert.match((await e.service.revise(me, r.work.id, '字を大きく', undefined) as { error: string }).error, /台本/);
});

test('絵も声も作れないときは、動く字だけで作り、伝える', async () => {
  const e = setup({ draw: false, speech: false });
  const r = await create(e);
  await e.service.video.run();
  const v = await latest(e, r.work.id);
  assert.equal(v.video!.state, 'ready');
  assert.equal(v.art, 'none');
  assert.equal(e.jobs[0]!.mark, false);
  assert.ok(e.jobs[0]!.speech.every((x) => x === null));
});

test('本格版: 立体の場面だけの動きを渡し、大きさと長さの合わない映像・ほかの版の映像を受け取らない', async () => {
  const e = setup();
  const r = await create(e);
  assert.equal(await e.service.video.solids(me, r.work.id, r.versions[0]!.id), null, 'できるまでは描けない');
  await e.service.video.run();
  const v = await latest(e, r.work.id);
  const work = (await e.service.video.solids(me, r.work.id, v.id))!;
  assert.deepEqual(work.scenes.map((s) => s.index), v.video!.script.scenes.flatMap((s, i) => (s.solid ? [i] : [])));
  assert.equal(work.scenes[0]!.frames, Math.ceil((v.video!.durations[0]! + 0.42) * MEDIA_FPS));
  assert.ok([...'春のセール'].every((c) => work.glyphs[c]!.outline.length > 0));
  assert.ok('error' in await e.service.video.takeClip(me, r.work.id, v.id, 0, new Uint8Array(200)));
  assert.ok('error' in await e.service.video.takeClip(me, r.work.id, v.id, 1, new Uint8Array(200)), '立体でない場面');
  assert.match((await e.service.video.polish(me, r.work.id, v.id, { 0: 'media-part-x' }) as { error: string }).error, /足りません/);
  assert.equal(await e.service.video.solids({ tenantId: 't2', userId: 'u9' }, r.work.id, v.id), null, 'ほかの会社');
  // 確かめを通った形の部品をそろえると、差し替えた版になる
  const clips: Record<string, string> = {};
  for (const s of work.scenes) { clips[s.index] = `p${s.index}`; await e.service.putPart('t1', { id: `p${s.index}`, kind: 'clip', promptKey: `${v.id}:${s.index}`, mime: 'video/mp4', ok: true }, new Uint8Array([7])); }
  assert.ok(!('error' in await e.service.video.polish(me, r.work.id, v.id, clips)));
  await e.service.video.run();
  const done = await latest(e, r.work.id);
  assert.equal(done.video!.polished, true);
  assert.deepEqual(e.jobs[1]!.clips.map((c) => !!c), done.video!.script.scenes.map((s) => !!s.solid));
  assert.equal(e.calls.speech.length, 3, '読み上げは使い回す');
});

// ---- 本物の ffmpeg -----------------------------------------------------------------------------

test('本物の ffmpeg で、映像と音の入った MP4 を書き出す', { skip: !(await ffmpegInfo()) && 'ffmpeg がありません' }, async () => {
  const scenes = [scene({ kind: 'count', head: '価格', number: '380', unit: '円', solid: { move: 'drop', finish: 'metal' }, accents: ['burst'] }), scene({ kind: 'end', head: 'サンプル珈琲', lines: ['sample.example'] })];
  const script: MediaScript = { seconds: 15, energy: 'lively', beat: 'upbeat', voice: null, track: null, transitions: ['circle'], scenes };
  const steps: number[] = [];
  const r = await renderMovie({
    size: { w: 1920, h: 1080 }, script, timeline: { starts: [0, 1.5], durations: [1.5, 1.5], speech: [0.2, null], total: 3, beat: 0.5 }, primary: '#1f5f8b', accent: null, logo: null, pictures: [[], []],
    speech: [samplesToWav({ samples: new Int16Array(24_000), sampleRate: 24_000 }), null], music: { data: samplesToWav(synthBeat('upbeat', 3)), format: 'wav', loop: false }, clips: [null, null], mark: false,
  }, (await ffmpegInfo())!, (k) => steps.push(k));
  const info = await readMp4(async (o, l) => r.mp4.subarray(o, o + l), r.mp4.length);
  assert.ok(info.ok, JSON.stringify(info));
  assert.deepEqual([info.width, info.height, info.frames], [1920, 1080, 90]);
  assert.ok(Math.abs(info.durationMs - 3000) < 150);
  assert.ok(steps.length > 0 && r.poster.length > 1000);
});
