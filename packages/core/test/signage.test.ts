/**
 * @file サイネージの単体テスト（仕様書 第31.6.1節・第31.5.1節）。
 *
 * MP4 の入れ物の記録の読み方（H.264 か・長さ・縦横。moov が後ろにある動画も）、画像の種類と縦横、
 * ふだん動いている時間帯の決め方、生きている知らせの整え方を確かめる。
 * 段 2: 割り込みの文の整え方・よく出す案内の形・受け口の骨組み（値を渡さない）・音の形式・HTML の外への参照・秘書への依頼の見分け方（第31.7節〜第31.9節）。
 */

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { dbTest } from './db.js';
import { mp4 } from './mp4-fixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeSignageBand, signageBandLabel, signagePhrases, signageTextBox, signageTextPlaces, type SignageTextPlace, signageBandsOverlap, signageDaysLabel, signageMinutes } from '@m2office/shared';
import {
  readMp4, imageSize, usualSlot, jstSlot, cleanReport, normalizeText, fillTemplate, leadingNumber, phraseTemplate,
  soundMime, externalRefs, signageRequest, signageFileRequest, stockChanges, stockCardText, applyStockChanges, sweepStockNotices,
  isPlaceholderAssetName, cleanAiAssetName, signageConfirmText, SIGNAGE_YES, SIGNAGE_NO,
  PostgresSignageStore, readTextPlace, answerSignage, SignageInterrupts, type SignageService,
} from '../src/index.js';

const reader = (b: Buffer) => async (o: number, l: number) => new Uint8Array(b.subarray(o, Math.min(b.length, o + l)));

test('MP4: 映像の箱の H.264・長さ・縦横を読む（moov が後ろにあっても）', async () => {
  const a = mp4();
  assert.deepEqual(await readMp4(reader(a), a.length), { ok: true, codec: 'avc1', durationMs: 5000, width: 1280, height: 720, frames: 0 });
  const b = mp4('avc3', 1080, 1920, 12_345, true);
  const r = await readMp4(reader(b), b.length);
  assert.ok(r.ok && r.codec === 'avc3' && r.durationMs === 12_345 && r.width === 1080 && r.height === 1920, '後ろの moov・縦の動画');
});

test('MP4: H.264 でない・MP4 でない・映像の無いものは断る', async () => {
  const hevc = mp4('hvc1');
  const r = await readMp4(reader(hevc), hevc.length);
  assert.ok(!r.ok && /H\.264/.test(r.reason));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
  assert.equal((await readMp4(reader(png), png.length)).ok, false);
});

test('画像: PNG と JPEG の縦横を中身の先頭から読み、ほかは null', () => {
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  png.writeUInt32BE(1920, 16);
  png.writeUInt32BE(1080, 20);
  assert.deepEqual(imageSize(png), { mime: 'image/png', width: 1920, height: 1080 });
  // JPEG: SOI・APP0（長さ 16）・SOF0（高さ 600・幅 800）
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0), 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03]);
  assert.deepEqual(imageSize(jpg), { mime: 'image/jpeg', width: 800, height: 600 });
  assert.equal(imageSize(Buffer.from('GIF89a')), null);
});

test('ふだん動いている時間帯: 記録が 3 日未満は 7〜22 時、以後は知らせのあった日が半分以上の時間帯', () => {
  assert.equal(usualSlot([], 14), true, '7:00');
  assert.equal(usualSlot([], 13), false, '6:30');
  assert.equal(usualSlot([], 44), false, '22:00');
  const on = (slots: number[]) => ({ slots: slots.reduce((a, s) => a | (1n << BigInt(s)), 0n) });
  const days = [on([20, 21]), on([20]), on([20, 40]), on([])];
  assert.equal(usualSlot(days, 20), true, '4 日のうち 3 日');
  assert.equal(usualSlot(days, 21), false, '4 日のうち 1 日');
  assert.deepEqual(jstSlot(new Date('2026-09-30T15:40:00Z')), { day: '2026-10-01', slot: 1 }, '日本時間の 0:40');
});

test('生きている知らせ: 知らない項目と形の違う値を捨てる（割り込みの文を受けない）', () => {
  const r = cleanReport({ current: 'a-1', flowVersion: 3, cached: 2, uncached: ['x', 'bad id!'], failed: [], pageVersion: '0.11.0', viewport: { width: 1920, height: 1080 }, storageFree: 1e9, text: '12番の方' });
  assert.deepEqual(r, { current: 'a-1', flowVersion: 3, cached: 2, uncached: ['x'], failed: [], skipped: [], pageVersion: '0.11.0', viewport: { width: 1920, height: 1080 }, storageFree: 1e9, audio: null, interrupting: false });
  assert.equal(cleanReport('x'), null);
});

test('割り込みの文: 全角の英数字を半角に、改行と見えない文字を除き、先頭の番号を拾う', () => {
  assert.equal(normalizeText('１２番の方、\nＸ線室へ\u200b  どうぞ'), '12番の方、 X線室へ どうぞ');
  assert.equal(normalizeText('  \t '), '');
  assert.equal(fillTemplate('{番号}番の方、{場所}へお越しください', '12', '2番診察室'), '12番の方、2番診察室へお越しください');
  assert.equal(leadingNumber('105番の方'), '105');
  assert.equal(leadingNumber('本日は105番まで'), null, '先頭にないものは大きくしない');
  assert.equal(leadingNumber('12345番'), null, '5 桁は番号とみなさない');
});

test('よく出す案内: 先頭の番号だけを空けた形で数える', () => {
  assert.deepEqual(phraseTemplate('12番の方、受付へ'), { template: '{番号}番の方、受付へ', hasNumber: true });
  assert.deepEqual(phraseTemplate('焼き上がりました'), { template: '焼き上がりました', hasNumber: false });
});

test('会社の音: 中身の先頭で MP3・WAV を見分け、ほかは断る', () => {
  assert.equal(soundMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])), 'audio/wav');
  assert.equal(soundMime(new Uint8Array([0x49, 0x44, 0x33, 4])), 'audio/mpeg');
  assert.equal(soundMime(new Uint8Array([0xff, 0xfb, 0x90])), 'audio/mpeg');
  assert.equal(soundMime(new Uint8Array([0x4f, 0x67, 0x67, 0x53])), null, 'Ogg は受けない');
});

test('HTML: 外への参照（画像・スクリプト・CSS・移動）を拾い、中に入れたものと相対の参照は拾わない', () => {
  const html = `<img src="https://a.example/x.png"><script src='//cdn.example/y.js'></script>
    <style>@import "https://f.example/z.css"; .a{background:url(http://b.example/bg.png)}</style>
    <meta http-equiv="refresh" content="0; url=https://c.example/">
    <img srcset="data:image/png;base64,AA 1x, https://d.example/2x.png 2x"><img src="img/local.png"><a href="#top">上へ</a>`;
  assert.deepEqual(externalRefs(html).sort(), ['//cdn.example/y.js', 'http://b.example/bg.png', 'https://a.example/x.png', 'https://c.example/', 'https://d.example/2x.png', 'https://f.example/z.css']);
  assert.deepEqual(externalRefs('<img src="data:image/png;base64,AA"><link rel="stylesheet" href="a.css">'), []);
});

test('秘書への依頼: 番号の呼び出し・かぎかっこの文・画面の指定・消す・状態を見分け、やり方の質問は会話に回す', () => {
  assert.deepEqual(signageRequest('14番の方を呼んで'), { kind: 'show', number: '14', screens: [], seconds: undefined, chime: undefined });
  assert.deepEqual(signageRequest('12番、レントゲン室'), { kind: 'show', number: '12', place: 'レントゲン室', screens: [], seconds: undefined, chime: undefined });
  // 呼び出しの文そのものは、その文をそのまま出す（第31.11.1節。全角の数字も読む）
  assert.deepEqual(signageRequest('12番の方、第２診療室へお入りください。'), { kind: 'show', text: '12番の方、第2診療室へお入りください', screens: [], seconds: undefined, chime: undefined });
  assert.deepEqual(signageRequest('３番の患者様 受付までお越しください'), { kind: 'show', text: '3番の患者様 受付までお越しください', screens: [], seconds: undefined, chime: undefined });
  assert.equal(signageRequest('12番の資料を送ってください'), null, '呼び出しの文でなければ出さない');
  // 切り替え方と画像の動き（第31.6.2節）
  assert.deepEqual(signageRequest('入口の画面の切り替えをスライドにして'), { kind: 'look', screens: ['入口'], transition: 'slide' });
  assert.deepEqual(signageRequest('切り替えをワイプに変えて'), { kind: 'look', screens: [], transition: 'wipe' });
  assert.deepEqual(signageRequest('画像をゆっくり動かして'), { kind: 'look', screens: [], kenBurns: true });
  assert.deepEqual(signageRequest('画像の動きを止めて'), { kind: 'look', screens: [], kenBurns: false });
  const q = signageRequest('待合だけに「本日は17時まで」を出して、30秒、音なしで');
  assert.deepEqual(q, { kind: 'show', text: '本日は17時まで', screens: ['待合'], seconds: 30, chime: false });
  assert.deepEqual(signageRequest('入口と待合に「雨の日セール」を出して'), { kind: 'show', text: '雨の日セール', screens: ['入口', '待合'], seconds: undefined, chime: undefined });
  assert.deepEqual(signageRequest('呼び出しを全部消して'), { kind: 'clear', all: true, screens: [] });
  assert.deepEqual(signageRequest('サイネージはつながってる?'), { kind: 'status' });
  assert.deepEqual(signageRequest('入口の画面を切断して'), { kind: 'remove', screen: '入口' });
  assert.deepEqual(signageRequest('入口の画面を外して'), { kind: 'remove', screen: '入口' });
  assert.deepEqual(signageRequest('呼び出しの言い回しを「〇番の方、〇へどうぞ」にして'), { kind: 'template', template: '{番号}番の方、{場所}へどうぞ' });
  assert.equal(signageRequest('サイネージに文字を出す方法は?'), null);
  assert.equal(signageRequest('明日の予定を教えて'), null);
});

test('時間帯の流れ: 時刻と曜日で当たる時間帯を選び、夜中をまたぐ時間帯は始めた日で見る。重なりを見分ける（第31.6.6節）', () => {
  // 2026-10-05 は月曜日。日本時間の値を getUTC* で読める形にする
  const at = (iso: string) => new Date(`${iso}Z`);
  const lunch = { id: 'l', start: '11:00', end: '14:00', days: 31 };
  const night = { id: 'n', start: '22:00', end: '02:00', days: 32 };
  assert.equal(activeSignageBand([lunch, night], at('2026-10-05T11:00:00'))?.id, 'l', '始めの時刻から当たる');
  assert.equal(activeSignageBand([lunch, night], at('2026-10-05T14:00:00')), null, '終わりの時刻で外れる');
  assert.equal(activeSignageBand([lunch, night], at('2026-10-10T12:00:00')), null, '土曜は平日の時間帯に当たらない');
  assert.equal(activeSignageBand([lunch, night], at('2026-10-10T23:30:00'))?.id, 'n', '土曜の夜');
  assert.equal(activeSignageBand([lunch, night], at('2026-10-11T01:00:00'))?.id, 'n', '日曜の朝 1 時は、土曜に始めた時間帯');
  assert.equal(activeSignageBand([lunch, night], at('2026-10-12T01:00:00')), null, '月曜の朝 1 時は、日曜に始めていないので外れる');
  assert.equal(signageBandLabel(lunch), '11:00〜14:00 平日');
  assert.equal(signageDaysLabel(96), '土日');
  assert.equal(signageDaysLabel(1 | 4 | 16), '月・水・金');
  assert.equal(signageBandsOverlap(lunch, { start: '13:00', end: '15:00', days: 1 }), true);
  assert.equal(signageBandsOverlap(lunch, { start: '13:00', end: '15:00', days: 32 }), false, '曜日が違えば重ならない');
  assert.equal(signageBandsOverlap(lunch, { start: '14:00', end: '17:00', days: 31 }), false, '終わりと始めが同じなら重ならない');
  assert.equal(signageBandsOverlap(night, { start: '01:00', end: '03:00', days: 64 }), true, '土曜の夜から日曜の朝にまたぐ');
  assert.equal(signageMinutes('7:05'), 425);
  assert.equal(signageMinutes('24:00'), null);
});

test('秘書の頼み: 流れに足す・時間帯を作る・消す・設定を見分け、ほかの頼みと取り違えない（第31.11.2節）', () => {
  assert.deepEqual(signageFileRequest('入口の画面の流れに足して'), { kind: 'add-file', screens: ['入口'] });
  assert.deepEqual(signageFileRequest('この画像を17時からの流れに入れて'), { kind: 'add-file', screens: [], bandStart: '17:00' });
  assert.equal(signageFileRequest('この表の品目を挙げて'), null, 'サイネージの話でなければ、ほかの業務に回す');
  assert.deepEqual(signageRequest('入口の画面に17時から22時の時間帯を作って'), { kind: 'band-add', screens: ['入口'], start: '17:00', end: '22:00', days: 127 });
  assert.deepEqual(signageRequest('平日の11:00〜14:00の時間帯を作って'), { kind: 'band-add', screens: [], start: '11:00', end: '14:00', days: 31 });
  assert.deepEqual(signageRequest('土日の10時半から12時の時間帯を足して'), { kind: 'band-add', screens: [], start: '10:30', end: '12:00', days: 96 });
  assert.deepEqual(signageRequest('入口の17時からの時間帯を消して'), { kind: 'band-remove', screens: ['入口'], start: '17:00' });
  assert.deepEqual(signageRequest('この画像をサイネージの流れに足して'), { kind: 'add-file', screens: [] }, '画像が無ければ、渡すよう答える');
  assert.deepEqual(signageRequest('サイネージの画像の秒数を8秒にして'), { kind: 'settings', patch: { imageSeconds: 8 } });
  assert.deepEqual(signageRequest('割り込みは20秒にして'), { kind: 'settings', patch: { interruptSeconds: 20 } });
  assert.deepEqual(signageRequest('店の色を緑にして'), { kind: 'settings', patch: { color: '#2e6e4f' } });
  assert.deepEqual(signageRequest('店の色を#AA3300に変えて'), { kind: 'settings', patch: { color: '#aa3300' } });
  assert.deepEqual(signageRequest('背景色を緑にして'), { kind: 'settings', patch: { color: '#2e6e4f' } }, '画面の言葉（背景色）でも頼める');
  assert.deepEqual(signageRequest('画像表示時間を12秒にして'), { kind: 'settings', patch: { imageSeconds: 12 } });
  assert.deepEqual(signageRequest('割り込み表示時間を30秒にして'), { kind: 'settings', patch: { interruptSeconds: 30 } });
  assert.deepEqual(signageRequest('呼び出しの音をベルにして'), { kind: 'settings', patch: { jingle: 'bell', chime: true } });
  assert.deepEqual(signageRequest('ジングルをベルにして'), { kind: 'settings', patch: { jingle: 'bell', chime: true } }, '画面の言葉（ジングル）でも頼める');
  assert.deepEqual(signageRequest('ジングルを鳴らさないで'), { kind: 'settings', patch: { chime: false } });
  assert.deepEqual(signageRequest('呼び出しの音を止めて'), { kind: 'settings', patch: { chime: false } }, '割り込みを消す頼みと取り違えない');
  assert.deepEqual(signageRequest('呼び出しを消して'), { kind: 'clear', all: false, screens: [] });
  assert.equal(signageRequest('明日17時から22時に会議を入れて'), null, '予定の頼みは取らない');
});

test('在庫の案内: 品切れ・入荷を見分け、案内を足して入荷で品切れを外す。入荷は 3 日で外し、切っている会社では何もしない（第31.6.7節）', async () => {
  const S = (o: Record<string, 'in' | 'low' | 'out'>) => new Map(Object.entries(o));
  assert.deepEqual(stockChanges(S({ A: 'in', B: 'out', C: 'low' }), S({ A: 'out', B: 'in', C: 'low', D: 'out' })), [{ name: 'A', kind: 'out' }, { name: 'B', kind: 'back' }],
    '新しく公開した品目（D）は変化にしない');
  assert.deepEqual(stockChanges(S({ A: 'low' }), S({ A: 'in' })), [], '残りわずかから在庫ありは案内しない');
  assert.equal(stockCardText('見本の品', 'back').period, '入荷しました');
  let on = true;
  const notices = new Map<string, { itemName: string; kind: 'back' | 'out'; assetId: string; expiresAt: string | null }>();
  const deleted: string[] = [];
  const prepended: string[] = [];
  let n = 0;
  const service = {
    settings: async () => ({ enabled: true, stockNotices: on, color: null }),
    bandColor: async (_t: string, c: string | null) => c ?? '#1f3a5f',
    overview: async () => ({ screens: [{ id: 's1' }, { id: 's2' }] }),
    addAsset: async () => ({ asset: { id: `a${++n}` }, existing: false }),
    deleteAsset: async (_t: string, _u: string, id: string) => { deleted.push(id); return { screens: [] }; },
    prependToFlows: async (_t: string, _u: string, screen: string, head: { assetId: string }[]) => { prepended.push(`${screen}:${head[0]!.assetId}`); return true; },
    deps: { store: {
      listStockNotices: async () => [...notices.values()],
      saveStockNotice: async (_t: string, x: { itemName: string; kind: 'back' | 'out'; assetId: string; expiresAt: string | null }) => { notices.set(x.itemName, x); },
      deleteStockNotice: async (_t: string, name: string) => { notices.delete(name); },
    } },
  } as unknown as SignageService;
  const now = new Date('2026-10-05T00:00:00Z');
  assert.deepEqual(await applyStockChanges(service, 't1', [{ name: '見本の品', kind: 'out' }], new Set(['見本の品']), now), { added: 1, removed: 0 });
  assert.deepEqual(prepended, ['s1:a1', 's2:a1'], 'すべての画面の流れの先頭に足す');
  assert.equal(notices.get('見本の品')?.expiresAt, null, '品切れは入荷するまで');
  await applyStockChanges(service, 't1', [{ name: '見本の品', kind: 'back' }], new Set(['見本の品']), now);
  assert.deepEqual(deleted, ['a1'], '入荷したら品切れの案内を外す');
  assert.equal(notices.get('見本の品')?.kind, 'back');
  assert.equal(await sweepStockNotices(service, 't1', new Date(now.getTime() + 2 * 86_400_000)), 0, '3 日までは残す');
  assert.equal(await sweepStockNotices(service, 't1', new Date(now.getTime() + 3 * 86_400_000 + 1)), 1, '3 日で外す');
  await applyStockChanges(service, 't1', Array.from({ length: 8 }, (_, i) => ({ name: `品${i}`, kind: 'out' as const })), new Set(Array.from({ length: 8 }, (_, i) => `品${i}`)), now);
  assert.equal(notices.size, 5, '1 回に 5 品目まで');
  await applyStockChanges(service, 't1', [], new Set(['品0']), now);
  assert.equal(notices.size, 1, '公開から外れた品目の案内は外す');
  on = false;
  assert.deepEqual(await applyStockChanges(service, 't1', [{ name: 'x', kind: 'out' }], new Set(['x']), now), { added: 0, removed: 0 }, '切っていれば何もしない');
  assert.equal(await sweepStockNotices(service, 't1', now), 1, '切ったら流している案内を外す');
});

test('止まる HTML: 生きている知らせで、飛ばしている素材の ID だけを受ける', () => {
  const r = cleanReport({ current: null, flowVersion: 1, cached: 0, uncached: [], failed: ['h-1'], skipped: ['h-1', '<script>'], pageVersion: '', viewport: {}, storageFree: null });
  assert.deepEqual(r?.skipped, ['h-1']);
});

test('割り込みの素材の名前: カメラやスクリーンショットの名前・番号だけなら AI が付け直す。中身の分かる名前は残す', () => {
  for (const n of ['IMG_1234.jpg', 'DSC01234.JPG', 'スクリーンショット 2026-10-07 12.00.00.png', 'image.png', '名称未設定.html', '20261007', 'a1b2c3d4-e5f6', '素材', 'index.html', '']) {
    assert.equal(isPlaceholderAssetName(n), true, n);
  }
  for (const n of ['メロンパン焼き上がり.png', 'レントゲン室のご案内', 'imagine_sale.png', '本日のおすすめ']) assert.equal(isPlaceholderAssetName(n), false, n);
  assert.equal(cleanAiAssetName('{"name": "メロンパン焼き上がり"}'), 'メロンパン焼き上がり');
  assert.equal(cleanAiAssetName('```json\n{"name":"「本日のおすすめ」"}\n```'), '本日のおすすめ');
  assert.equal(cleanAiAssetName('{"name": "https://evil.example"}'), null);
  assert.equal(cleanAiAssetName('{"name": "あいうえおかきくけこさしすせそたちつてとなにぬ"}'), null);
});

test('秘書の割り込みの確かめ: 出す・消すだけ確かめ、はい・いいえを見分ける', () => {
  assert.equal(signageConfirmText({ kind: 'show', number: '12', place: '診察室', screens: ['待合'] }), '待合の画面に12番の呼び出し（診察室）を表示します。よろしいですか？（はい／いいえ）');
  assert.equal(signageConfirmText({ kind: 'show', text: '焼き上がりました', screens: [] }), 'すべての画面に「焼き上がりました」を表示します。よろしいですか？（はい／いいえ）');
  assert.equal(signageConfirmText({ kind: 'clear', all: false, screens: [] }), 'いま表示しているメッセージを消します。よろしいですか？（はい／いいえ）');
  assert.equal(signageConfirmText({ kind: 'status' }), null);
  for (const y of ['はい', 'お願いします', '出して', 'OK。']) assert.ok(SIGNAGE_YES.test(y), y);
  for (const n of ['いいえ', 'やめて', 'キャンセル']) assert.ok(SIGNAGE_NO.test(n), n);
  assert.equal(SIGNAGE_YES.test('はい、でも別の画面に'), false);
});


test('割り込みの素材にすると、中身の分からない名前の画像と HTML に AI が名前を付ける。名前のあるもの・AI が無いときは付けない', async () => {
  const { SignageService } = await import('../src/index.js');
  const assets = new Map<string, Record<string, unknown>>([
    ['i1', { id: 'i1', kind: 'image', name: 'IMG_1234.jpg', mime: 'image/png', isInterrupt: false }],
    ['h1', { id: 'h1', kind: 'html', name: 'index', mime: 'text/html', isInterrupt: false }],
    ['n1', { id: 'n1', kind: 'image', name: 'メロンパン', mime: 'image/png', isInterrupt: false }],
  ]);
  const audits: string[] = [];
  const seen: string[] = [];
  const make = (withAi: boolean) => new SignageService({
    store: {
      getAsset: async (_t: string, id: string) => assets.get(id) ?? null,
      listAssets: async () => [...assets.values()],
      setAssetInterrupt: async (_t: string, id: string, p: { isInterrupt?: boolean }) => Object.assign(assets.get(id)!, p),
      renameAsset: async (_t: string, id: string, name: string) => Object.assign(assets.get(id)!, { name }),
      listSounds: async () => [],
    } as never,
    repo: { appendAudit: async (e: { action: string }) => { audits.push(e.action); } } as never,
    files: { get: async (_t: string, key: string) => (key.endsWith('h1') ? new TextEncoder().encode('<html><body><script>x</script><h1>本日のおすすめ</h1></body></html>') : new Uint8Array([1])) } as never,
    ...(withAi ? { llmFor: async () => ({
      name: 'fake',
      complete: async (req: { messages: { content: string }[] }) => { seen.push(req.messages[1]!.content); return { text: '{"name":"本日のおすすめ"}', tokensUsed: 1 }; },
      extractFromImage: async () => ({ text: '{"name":"メロンパン焼き上がり"}', tokensUsed: 1 }),
    }) } : {}),
  } as never);
  const svc = make(true);
  assert.equal(((await svc.setInterruptAsset('t1', 'u1', 'i1', { isInterrupt: true })) as { asset: { name: string } }).asset.name, 'メロンパン焼き上がり');
  assert.equal(((await svc.setInterruptAsset('t1', 'u1', 'h1', { isInterrupt: true })) as { asset: { name: string } }).asset.name, '本日のおすすめ');
  assert.deepEqual(seen, ['本日のおすすめ'], 'HTML は見える文だけを渡す（スクリプトは渡さない）');
  assert.equal(((await svc.setInterruptAsset('t1', 'u1', 'n1', { isInterrupt: true })) as { asset: { name: string } }).asset.name, 'メロンパン');
  assert.equal(audits.filter((a) => a === 'signage.asset.ai_name').length, 2);
  assets.get('i1')!.name = 'IMG_9.jpg';
  assets.get('i1')!.isInterrupt = false;
  assert.equal(((await make(false).setInterruptAsset('t1', 'u1', 'i1', { isInterrupt: true })) as { asset: { name: string } }).asset.name, 'IMG_9.jpg');
});

test('流れの止めた行: 流れには残し、画面の再生には渡さない。時間帯の流れが全部止まっていれば空にする（第31.9.4節）', async () => {
  const assets = [
    { id: 'a1', kind: 'image', mime: 'image/png', sha256: 'x', bytes: 1, width: 1, height: 1, durationMs: null, caption: null, isInterrupt: false },
    { id: 'a2', kind: 'image', mime: 'image/png', sha256: 'y', bytes: 1, width: 1, height: 1, durationMs: null, caption: null, isInterrupt: false },
  ];
  const { SignageService: Service } = await import('../src/index.js');
  const svc = new Service({
    store: {
      listAllEntries: async () => [
        { assetId: 'a1', seconds: null, bandId: null }, { assetId: 'a2', seconds: 5, bandId: null, paused: true },
        { assetId: 'a1', seconds: null, bandId: 'b1', paused: true },
      ],
      listBands: async () => [{ id: 'b1', start: 540, end: 600, days: [1, 2, 3, 4, 5] }],
      listAssets: async () => assets,
      listSounds: async () => [],
    } as never,
    repo: {
      getTenantSettings: async () => ({ signage: { jingle: 'chime', imageSeconds: 10, color: null }, company: { legalName: '会社' } }),
      findTenantById: async () => ({ name: '会社' }),
    } as never,
    files: {} as never,
  } as never);
  const s = await svc.playState('t1', { id: 's1', name: '受付', orientation: 'landscape', rotation: 0, volume: 70, flowVersion: 3 } as never);
  assert.deepEqual(s.entries, [{ assetId: 'a1', seconds: null }], '止めた行は渡さない');
  assert.deepEqual(s.bands[0]!.entries, [], '時間帯の流れが全部止まっていれば空（端末はいつもの流れを流す）');
  assert.deepEqual(s.assets.map((a) => a.id), ['a1'], '止めた行だけの素材は取り置かせない');
});

test('画像の上の字: 置き場所の側の空いた所に収め、画面からはみ出さない。画像と画面の向きが違えば、画像の外の余白に出す（第31.19.2節）', () => {
  const wide = { width: 1920, height: 1080 };
  const tall = { width: 1080, height: 1920 };
  for (const [image, stage] of [[wide, wide], [tall, tall], [wide, tall], [tall, wide]] as const) {
    for (const p of ['top', 'bottom', 'left', 'right', 'center', null] as (SignageTextPlace | null)[]) {
      const b = signageTextBox(p, image, stage);
      assert.ok(b.left >= 0 && b.top >= 0 && b.left + b.width <= stage.width + 0.01 && b.top + b.height <= stage.height + 0.01, `${p} がはみ出さない`);
      assert.ok(b.width >= stage.width * 0.2 && b.height >= stage.height * 0.15, `${p} が狭すぎない`);
    }
  }
  assert.equal(signageTextBox(null, wide, wide).place, 'bottom', '決めていなければ下');
  assert.equal(signageTextBox('left', tall, tall).place, 'bottom', '縦の画像の左は、下にする');
  // 横の画像を縦の画面に出すと、画像は縦の中央の 607 画素。字はその下に出る
  assert.ok(signageTextBox('top', wide, tall).top >= (1920 + 1080 * 9 / 16) / 2, '画像に重ならない');
  assert.ok(signageTextBox('top', tall, wide).left >= (1920 + 1080 * 9 / 16) / 2, '画像に重ならない');
  assert.deepEqual(signageTextPlaces(1080, 1920), ['top', 'bottom', 'center']);
});

test('字の置き場所: AI に渡すのは画像だけ。選べない所や読めない答えなら決めない', async () => {
  const seen: string[] = [];
  const llm = (text: string) => ({ extractFromImage: async (i: { prompt: string }) => { seen.push(i.prompt); return { text, tokensUsed: 1 }; } }) as never;
  const wide = { bytes: new Uint8Array([1]), mimeType: 'image/png', width: 1920, height: 1080 };
  assert.equal(await readTextPlace(llm('{"subject":"右のパン","place":"left"}'), wide), 'left');
  assert.equal(await readTextPlace(llm('{"subject":"右のパン","place":"left"}'), { ...wide, width: 1080, height: 1920 }), null, '縦の画像では左を選べない');
  assert.ok(!/left/.test(seen[1]!), '選べない所は、選ぶ中に入れない');
  assert.equal(await readTextPlace(llm('下がよいです'), wide), null);
  assert.equal(await readTextPlace({} as never, wide), null, '画像を見られない AI');
});

test('秘書の頼み: 呼び出しの背景・字の置き場所・画像にのせる文を見分け、ほかの頼みと取り違えない（第31.19.2節）', () => {
  assert.deepEqual(signageFileRequest('この画像を呼び出しの背景にして'), { kind: 'call-back' });
  assert.deepEqual(signageRequest('店内の写真を呼び出しの背景にして'), { kind: 'call-back', assetHint: '店内の写真' });
  assert.equal(signageRequest('この画像を呼び出しの背景にして'), null, '何を指すかは会話から読む');
  for (const m of ['呼び出しの背景をやめて', '呼び出しの背景を消して', '呼び出しの背景の画像を外して']) assert.deepEqual(signageRequest(m), { kind: 'call-back', off: true }, m);
  assert.deepEqual(signageRequest('呼び出しの字を左に出して'), { kind: 'text-place', place: 'left' });
  assert.deepEqual(signageRequest('焼き上がりの案内の字を真ん中にして'), { kind: 'text-place', assetHint: '焼き上がり', place: 'center' });
  assert.equal(signageRequest('字を左に出して'), null, '作っている画像の直しかもしれないので、会話に回す');
  const on = { kind: 'show', assetHint: '焼き上がり', text: '食パン 10 時', screens: [], seconds: undefined, chime: undefined };
  assert.deepEqual(signageRequest('焼き上がりの画像に、食パン 10 時と出して'), on);
  assert.deepEqual(signageRequest('焼き上がりの画像に「食パン 10 時」を出して'), on);
  assert.equal(signageConfirmText(on as never), 'すべての画面に「焼き上がり」の画像に「食パン 10 時」を表示します。よろしいですか？（はい／いいえ）');
  assert.deepEqual(signageRequest('待合の画面に「本日休診」を出して'), { kind: 'show', text: '本日休診', screens: ['待合'], seconds: undefined, chime: undefined });
  assert.deepEqual(signageRequest('焼き上がりの案内を出して'), { kind: 'show', assetHint: '焼き上がり', screens: [], seconds: undefined, chime: undefined });
  assert.deepEqual(signageRequest('呼び出しを消して'), { kind: 'clear', all: false, screens: [] });
});

/** 割り込みの処理を、置き場の代わりに記録を持つ形で動かす。 */
function interruptsWith(assets: Record<string, unknown>[], admin = true) {
  const made: Record<string, unknown>[] = [];
  const phrases: string[] = [];
  const store = {
    settleTargets: async () => [], listScreens: async () => [{ id: 's1', name: '入口', status: 'active' }],
    getAsset: async (_t: string, id: string) => assets.find((a) => a['id'] === id) ?? null, listAssets: async () => assets, listSounds: async () => [],
    activeTargets: async () => made.map((m) => ({ ...m, state: 'showing' })), createInterrupt: async (_t: string, i: Record<string, unknown>) => { made.push(i); },
    bumpPhrase: async (_t: string, p: { template: string }) => { phrases.push(p.template); },
    listInterrupts: async () => made,
    setAssetInterrupt: async (_t: string, id: string, p: Record<string, unknown>) => Object.assign(assets.find((a) => a['id'] === id)!, p),
  };
  const repo = {
    getTenantSettings: async () => ({ signage: { interruptSeconds: 15, chime: true, jingle: 'pinpon', callTemplate: '{番号}番の方、{場所}へ', callTemplateNoPlace: '{番号}番の方' } }),
    appendAudit: async () => undefined, findUserById: async () => ({ roles: admin ? ['admin'] : ['member'] }),
  };
  const service = { deps: { store, repo }, changes: { emit: () => true }, settings: async () => ({}), setInterruptAsset: async (_t: string, _u: string, id: string, p: Record<string, unknown>) => ({ asset: await store.setAssetInterrupt('', id, p) }) };
  return { made, phrases, service, interrupts: new SignageInterrupts({ service: service as never, repo: repo as never }) };
}
const BREAD = { id: 'a1', kind: 'image', name: '焼き上がり', isInterrupt: true, isCallBack: false, jingle: 'bell', width: 1920, height: 1080, textPlace: 'left' };
const PAGE = { id: 'h1', kind: 'html', name: '本日のおすすめ', isInterrupt: true, isCallBack: false, jingle: null, width: 1920, height: 1080, textPlace: null };

test('割り込み: 画像と文を一緒に送ると、文の割り込みに画像が付く。片方だけ・HTML の扱いは変わらない', async () => {
  const x = interruptsWith([BREAD, PAGE]);
  await x.interrupts.create('t1', 'u1', { assetId: 'a1', text: '食パン 10 時' }, 'staff');
  assert.deepEqual([x.made[0]!['kind'], x.made[0]!['text'], x.made[0]!['assetId'], x.made[0]!['jingle']], ['text', '食パン 10 時', 'a1', 'bell'], '前の版の画面でも、文は出る');
  assert.deepEqual(x.phrases, [], '画像にのせた文は、よく出す案内に数えない');
  assert.deepEqual(await x.interrupts.create('t1', 'u1', { assetId: 'a1', text: '食パン 10 時' }, 'staff').then((r) => 'merged' in r && r.merged), ['s1'], '同じ中身はまとめる');
  await x.interrupts.create('t1', 'u1', { text: '食パン 10 時' }, 'staff');
  await x.interrupts.create('t1', 'u1', { assetId: 'a1' }, 'staff');
  assert.deepEqual(x.made.slice(1).map((m) => [m['kind'], m['text'], m['assetId']]), [['text', '食パン 10 時', null], ['asset', null, 'a1']], '同じ文でも画像が違えば別のもの');
  assert.deepEqual(x.phrases, ['食パン 10 時']);
  assert.match((await x.interrupts.create('t1', 'u1', { assetId: 'h1', text: 'あ' }, 'staff') as { error: string }).error, /画像だけ/);
});

test('外部のアプリ: 文と画像を一緒に送ると画像の上に出す。使えない画像なら、文だけを出す（呼び出しを落とさない）', async () => {
  const x = interruptsWith([BREAD, PAGE]);
  const send = (p: Record<string, unknown>) => x.interrupts.fromApp('t1', 'app1', p, null);
  await send({ number: '12', image: '焼き上がり' });
  await send({ text: '無い画像', image: '無い' });
  await send({ text: 'HTML', image: '本日のおすすめ' });
  assert.deepEqual(x.made.map((m) => [m['text'], m['assetId'], m['number']]), [['12番の方', 'a1', '12'], ['無い画像', null, null], ['HTML', null, null]]);
  assert.match((await send({ image: '無い' }) as { error: string }).error, /見つかりません/, '画像だけなら、これまでどおり断る');
});

test('秘書: 呼び出しの背景は管理者だけが変えられる。合う画像が無ければ会話に回す', async () => {
  const run = (x: ReturnType<typeof interruptsWith>, admin: boolean, req: Parameters<typeof answerSignage>[4]) =>
    answerSignage({ service: x.service as never, interrupts: x.interrupts, access: async () => true }, 't1', 'u1', admin, req);
  const x = interruptsWith([{ ...BREAD, name: '店内' }, { ...PAGE }]);
  assert.match((await run(x, false, { kind: 'call-back', assetHint: '店内' }))!, /管理者/);
  assert.equal(await run(x, true, { kind: 'call-back', assetHint: '本日のおすすめ' }), null, 'HTML は背景にできない');
  assert.equal(await run(x, true, { kind: 'call-back', assetHint: '店内の写真' }), '「店内」を、横の画面の呼び出しの背景にしました。字は左に出します。');
  assert.equal(await run(x, true, { kind: 'text-place', place: 'top' }), '「店内」の字を、上に出すようにしました。');
  assert.match((await run(x, true, { kind: 'show', assetHint: '店内', text: '12時から', screens: [] }))!, /入口に「店内」の画像に『12時から』を表示しました/);
  assert.match((await run(x, true, { kind: 'call-back', off: true }))!, /やめました/);
  assert.match((await run(x, true, { kind: 'text-place', place: 'top' }))!, /まだ決まっていません/);
});

test('割り込みの文の改行: 句読点・助詞・空白の後ろだけで切り、つなげると元に戻る（第31.7.1節）', () => {
  assert.deepEqual(signagePhrases('の方、第2診療室へお越しください'), ['の方、', '第2診療室へ', 'お越しください']);
  assert.deepEqual(signagePhrases('食パン 10 時'), ['食パン ', '10 ', '時']);
  for (const t of ['本日は院内研修のため、午後の受付は15時までとさせていただきます。ご不便をおかけしますが、よろしくお願いいたします。', 'Open 10:00!', 'の', '']) {
    assert.equal(signagePhrases(t).join(''), t);
    assert.ok(signagePhrases(t).slice(1).every((p) => !/^[、。！!]/.test(p)), '句読点を行の頭に置かない');
  }
});

const OWNER_URL = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP_URL = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('呼び出しの背景の置き場（PostgreSQL）: 横と縦に 1 枚ずつで、後から選んだものに替わる。ほかの会社の素材には触れない', { url: OWNER_URL, migration: 324, ready: (c) => c.query('select text_place, is_call_back from signage_assets limit 0') }, async () => {
  const owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  const [a, b] = [`t-sig-${randomUUID().slice(0, 8)}`, `t-sig-${randomUUID().slice(0, 8)}`];
  const store = new PostgresSignageStore(APP_URL);
  const add = async (tenant: string, width: number, height: number) => {
    const id = randomUUID();
    await owner.query("insert into signage_assets (id, tenant_id, kind, name, mime, bytes, sha256, width, height, created_by) values ($1, $2, 'image', '見本', 'image/png', 1, $1, $3, $4, 'u')", [id, tenant, width, height]);
    return id;
  };
  const backs = async (tenant: string) => (await store.listAssets(tenant)).filter((x) => x.isCallBack).map((x) => x.id).sort();
  try {
    await owner.query('insert into tenants (id, name, subdomain) values ($1, $1, $1), ($2, $2, $2)', [a, b]);
    const [wide1, wide2, tall, other] = [await add(a, 1920, 1080), await add(a, 1600, 900), await add(a, 1080, 1920), await add(b, 1920, 1080)];
    assert.deepEqual([(await store.getAsset(a, wide1))?.isCallBack, (await store.getAsset(a, wide1))?.textPlace], [false, null]);
    await store.setAssetInterrupt(b, other, { isCallBack: true }, 'u');
    await store.setAssetInterrupt(a, wide1, { isCallBack: true, textPlace: 'left' }, 'u');
    await store.setAssetInterrupt(a, tall, { isCallBack: true }, 'u');
    assert.deepEqual(await backs(a), [wide1, tall].sort());
    const next = await store.setAssetInterrupt(a, wide2, { isCallBack: true }, 'u');
    assert.equal(next?.isCallBack, true);
    assert.deepEqual(await backs(a), [wide2, tall].sort(), '同じ向きの前の画像は外れる');
    assert.equal((await store.getAsset(a, wide1))?.textPlace, 'left', '置き場所は残る');
    assert.equal(await store.setAssetInterrupt(a, other, { isCallBack: false }, 'u'), null, 'ほかの会社の素材は変えられない');
    assert.deepEqual(await backs(b), [other]);
  } finally {
    await owner.query('delete from tenants where id = any($1)', [[a, b]]);
    await owner.end();
    await store.close();
  }
});
