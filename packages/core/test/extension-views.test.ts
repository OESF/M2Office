/**
 * @file 拡張機能の箱に入れた HTML の画面の単体テスト（仕様書 第54.6.1節、Q-449）。
 *
 * - 宣言と HTML の対・鍵・大きさ・読む表・操作を確かめる
 * - 外へ届く書き方（外の読み込み・通信・画面の移動・別の窓・eval）を見つけて断る。data: の画像とページの中のリンクは許す
 * - 囲いの文書: 外と通信できない見出し・受け渡しの部品を頭に足す・< を逃がす
 * - SKILL.md の拡張機能から読み込んで画面が残り、AI の下書きからファイルに書いて読み直せる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  draftFromPackage, draftToFiles, loadExtensionFiles, parseExtensionDraft, readDeclarations, readViews, VIEW_FRAME_CSP, VIEW_LIMITS, viewFrameHtml, viewHtmlProblems,
  type ExtensionDraft,
} from '../src/index.js';
import { DRAFT, registry } from './builder-fixtures.js';

const enc = (s: string) => new TextEncoder().encode(s);
const json = (v: unknown) => JSON.stringify(v);
const TABLES = [{ key: 'seats', name: '席' }, { key: 'guests', name: '来客' }];
const SEATS = { name: '席', scope: 'shared', fields: [{ key: 'name', name: '席の名前', type: 'text', required: true }, { key: 'x', name: '横', type: 'number' }, { key: 'y', name: '縦', type: 'number' }] };
const HTML = '<div id="map"></div><style>#map{color:var(--m2o-ink)}</style><script>m2o.onData(function (d) { var el = document.getElementById("map"); el.textContent = d.tables.seats.records.length + " 席"; });</script>';
const DECL = { name: '席の配置図', tables: ['seats'], actions: [{ key: 'move', name: '席を動かす', table: 'seats', op: 'update' }, { key: 'add', name: '席を足す', table: 'seats', op: 'create' }] };

const views = (entries: Record<string, unknown>) => readViews(new Map(Object.entries(entries).map(([k, v]) => [k, typeof v === 'string' ? v : json(v)])), TABLES);

test('宣言の確かめ: 対になるファイル・鍵・名前・読む表・操作・数と大きさ', () => {
  const ok = views({ 'views/floor.json': DECL, 'views/floor.html': HTML });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.views.length, 1);
  assert.deepEqual(ok.views[0]!.actions.map((a) => a.key), ['move', 'add']);
  assert.match(ok.views[0]!.hash, /^[0-9a-f]{16}$/);

  const bad = views({
    'views/a.json': DECL,
    'views/b.html': HTML,
    'views/Bad.json': DECL, 'views/Bad.html': HTML,
    'views/c.json': { name: '', tables: ['nothing'], actions: [{ key: 'x', name: 'x', table: 'guests', op: 'drop' }] }, 'views/c.html': HTML,
    'views/d.json': { ...DECL, actions: [{ key: 'y', name: 'y', table: 'seats', op: 'drop' }, { key: 'y', name: 'y2', table: 'seats', op: 'create' }] }, 'views/d.html': HTML,
    'views/e.json': DECL, 'views/e.html': 'x'.repeat(VIEW_LIMITS.htmlBytes + 1),
  });
  const all = bad.problems.join('\n');
  assert.match(all, /views\/a\.json: 画面（views\/a\.html）がありません/);
  assert.match(all, /views\/b\.html: 宣言（views\/b\.json）がありません/);
  assert.match(all, /views\/Bad: ファイルの名前/);
  assert.match(all, /name（画面の名前）/);
  assert.match(all, /tables の表「nothing」がありません/);
  assert.match(all, /table は tables に書いた表の鍵/);
  assert.match(all, /op は create/);
  assert.match(all, /200 KB まで/);
  assert.equal(bad.views.length, 0);
  const many = Object.fromEntries(Array.from({ length: VIEW_LIMITS.views + 1 }, (_, i) => [[`views/v${i}.json`, DECL], [`views/v${i}.html`, HTML]]).flat());
  assert.ok(views(many).problems.some((p) => p.includes(`${VIEW_LIMITS.views} まで`)));
});

test('外へ届く書き方を見つけて断る。data: の画像とページの中のリンクは許す', () => {
  const outside = [
    '<script src="https://cdn.example/x.js"></script>',
    '<link rel="stylesheet" href="x.css">',
    '<img src="https://img.example/a.png">',
    '<img src="//img.example/a.png">',
    '<a href="https://example.com/">外</a>',
    '<a href="javascript:alert(1)">x</a>',
    '<div style="background:url(https://img.example/a.png)"></div>',
    '<style>@import "x.css";</style>',
    '<script>fetch("/v1/me")</script>',
    '<script>new WebSocket("wss://x.example")</script>',
    '<script>navigator.sendBeacon("x", "y")</script>',
    '<script>new RTCPeerConnection()</script>',
    '<script>location.href = "x"</script>',
    '<script>window.open("x")</script>',
    '<script>window["fe" + "tch"]("x")</script>',
    '<script>eval("1")</script>',
    '<script>setTimeout("alert(1)", 1)</script>',
    '<form action="https://x.example"></form>',
    '<iframe src="about:blank"></iframe>',
    '<meta http-equiv="refresh" content="0;url=x">',
    '<base href="x">',
    '<a href="#a" target="_blank">x</a>',
    '<script>import("x")</script>',
  ];
  for (const h of outside) assert.ok(viewHtmlProblems(h).length > 0, h);
  assert.deepEqual(viewHtmlProblems('<img src="data:image/png;base64,AAAA" alt=""><a href="#top">上へ</a><style>.a{background:url(data:image/png;base64,AAAA)}</style>'), []);
  assert.deepEqual(viewHtmlProblems(HTML), []);
  // 宣言の確かめでも断る（どのファイルかが分かる）
  const r = views({ 'views/floor.json': DECL, 'views/floor.html': '<script>fetch("x")</script>' });
  assert.equal(r.views.length, 0);
  assert.match(r.problems[0]!, /views\/floor\.json: （views\/floor\.html）通信の書き方/);
});

test('囲いの文書: 外と通信できない見出し・受け渡しの部品を頭に足す・< を逃がす', () => {
  for (const d of ["connect-src 'none'", "form-action 'none'", "frame-src 'none'", "base-uri 'none'", 'sandbox allow-scripts', 'img-src data: blob:', "worker-src 'none'"]) assert.ok(VIEW_FRAME_CSP.includes(d), d);
  assert.doesNotMatch(VIEW_FRAME_CSP, /allow-same-origin|allow-popups|allow-forms|allow-top-navigation/);
  const v = views({ 'views/floor.json': { ...DECL, name: '席</script><b>' }, 'views/floor.html': HTML }).views[0]!;
  const bare = viewFrameHtml(v);
  assert.match(bare, /^<!doctype html><html><head><meta charset="utf-8">/);
  assert.ok(bare.indexOf('window.m2o') < bare.indexOf('m2o.onData'), '受け渡しの部品が画面より先');
  assert.ok(bare.includes(JSON.stringify(v.hash)));
  assert.ok(bare.includes('["move","add"]'), '宣言した操作だけを受け付ける');
  // 画面が文書の形なら <head> の頭に入れる
  const full = viewFrameHtml({ ...v, html: '<!doctype html><html lang="ja"><head><title>x</title></head><body><header>h</header></body></html>' });
  assert.match(full, /^<!doctype html><html lang="ja"><head><meta charset="utf-8">.*<\/script><title>x<\/title>/s);
  assert.equal((full.match(/<head>/g) ?? []).length, 1);
  const noHead = viewFrameHtml({ ...v, html: '<html><body>x</body></html>' });
  assert.match(noHead, /^<html><head><meta charset="utf-8">/);
  // 宣言の名前などに < があっても、受け渡しの部品の外に出ない
  assert.doesNotMatch(viewFrameHtml({ ...v, actions: [{ key: 'x', name: '</script><img src=x>', table: 'seats', op: 'create' }] }).split('m2o.onData')[0]!, /<\/script><img/);
});

test('読み込み: SKILL.md の拡張機能から画面が残り、表の無い拡張機能では画面を持てない', () => {
  const files = new Map<string, Uint8Array>([
    ['SKILL.md', enc('---\nname: floor-plan\ndescription: 席の配置を記録する\n---\n# 席\n\n席の配置を表に記録する。')],
    ['tables/seats.json', enc(json(SEATS))],
    ['views/floor.json', enc(json(DECL))],
    ['views/floor.html', enc(HTML)],
  ]);
  const { pkg, problems } = loadExtensionFiles(files, registry, {});
  assert.deepEqual(problems, []);
  assert.deepEqual(pkg?.views?.map((v) => v.key), ['floor']);
  assert.equal(pkg?.views?.[0]?.html, HTML);
  const noTable = readDeclarations(new Map([['views/floor.json', json(DECL)], ['views/floor.html', HTML]]), 'skill.x');
  assert.match(noTable.problems.join('\n'), /tables の表「seats」がありません/);
});

test('AI の下書き: 画面を読み、ファイルに書き、読み直して下書きに戻せる。書かなければ前の版のまま', () => {
  const text = JSON.stringify({ ...DRAFT, views: [{ key: 'board', name: '貸し出しの盤', tables: ['loans'], actions: [{ key: 'back', name: '返す', table: 'loans', op: 'update' }], html: HTML.replace('seats', 'loans') }] });
  const d = parseExtensionDraft(text) as ExtensionDraft;
  assert.equal(d.views?.length, 1);
  const files = draftToFiles(d, 'skill.equipment-lending', '1.0.0');
  assert.ok(files.has('views/board.json') && files.has('views/board.html'));
  const { pkg, problems } = loadExtensionFiles(files, registry, {});
  assert.deepEqual(problems, []);
  assert.deepEqual(pkg?.views?.map((v) => v.name), ['貸し出しの盤']);
  const back = draftFromPackage(pkg!, files);
  assert.equal(back.views?.[0]?.html, d.views![0]!.html);
  assert.equal((back.views?.[0] as { hash?: string }).hash, undefined, '指紋は下書きに入れない');
  assert.equal(parseExtensionDraft(JSON.stringify(DRAFT))?.views, undefined, '書かなければ undefined（前の版のまま）');
  assert.deepEqual(parseExtensionDraft(JSON.stringify({ ...DRAFT, views: [] }))?.views, [], '空の並びは画面を外す');
});
