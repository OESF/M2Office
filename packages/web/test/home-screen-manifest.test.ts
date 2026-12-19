/**
 * @file スマホのページをホーム画面に置いたときの起動先のテスト。ページごとの manifest があり、起動先がそのページであることと、
 * アイコンがページごとの印つきのものであることと、開いているページに合わせて差し替え、
 * 画面の中で URL を書き換えたとき（ログインの後に元のページへ戻すとき）にも合わせ直すこと。
 *
 * @see 仕様書 第6.1.1.3節 画面のアイコン（スマホのページを置いたとき）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME_SCREEN_PAGES, applyHomeScreen, extensionPageOf, homeScreenPageOf, installHomeScreen, setHomeScreenName } from '../src/home-screen.js';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(webDir, 'index.html'), 'utf8');

/** ホーム画面に置けるページ。 */
const pages = (): string[] => Object.keys(HOME_SCREEN_PAGES);

/** 差し替えを確かめるための、head の link と meta だけを持つ小さな文書。 */
function fakeDocument() {
  const nodes: { tag: string; rel?: string; name?: string; content?: string; attrs: Record<string, string>; remove: () => void }[] = [];
  const make = (tag: string) => {
    const n = {
      tag, attrs: {} as Record<string, string>, content: '',
      get rel() { return this.attrs.rel; }, set rel(v: string) { this.attrs.rel = v; },
      get name() { return this.attrs.name; }, set name(v: string) { this.attrs.name = v; },
      getAttribute(k: string) { return this.attrs[k] ?? null; },
      setAttribute(k: string, v: string) { this.attrs[k] = v; },
      removeAttribute(k: string) { delete this.attrs[k]; },
      remove() { nodes.splice(nodes.indexOf(n as never), 1); },
    };
    return n;
  };
  const doc = {
    head: { appendChild: (n: never) => { nodes.push(n); } },
    createElement: make,
    querySelector: (sel: string) => {
      const m = /^(link|meta)\[(rel|name)="([^"]+)"\]$/.exec(sel);
      return (m && nodes.find((n) => n.tag === m[1] && n.attrs[m[2]!] === m[3])) ?? null;
    },
  };
  for (const [rel, href] of [['manifest', '/manifest.webmanifest?v=1'], ['apple-touch-icon', '/apple-touch-icon.png?v=1']]) {
    const l = make('link'); l.rel = rel!; l.setAttribute('href', href!); nodes.push(l as never);
  }
  const href = (rel: string) => (doc.querySelector(`link[rel="${rel}"]`) as { getAttribute(k: string): string } | null)?.getAttribute('href');
  const title = () => (doc.querySelector('meta[name="apple-mobile-web-app-title"]') as { content: string } | null)?.content ?? null;
  return { doc, href, title };
}

test('スマホのページは、在庫・会員・打刻・サイネージ・メモ・経費の入力の 6 つ。ページの下の道は含めない', () => {
  assert.deepEqual(pages().sort(), ['expense', 'inventory', 'members', 'memo', 'punch', 'signage']);
  assert.equal(homeScreenPageOf('/m/inventory'), 'inventory');
  assert.equal(homeScreenPageOf('/m/memo/'), 'memo');
  assert.equal(homeScreenPageOf('/m/signage/pair'), null, '組み合わせは 1 回きりの操作なので置かない');
  assert.equal(homeScreenPageOf('/m/unknown'), null);
  assert.equal(homeScreenPageOf('/expense-entry'), 'expense', 'アカウントの無い人が置いても、会社のログインの画面を開かない');
  assert.equal(homeScreenPageOf('/m/expense'), null, 'この道のページは無い');
  assert.equal(homeScreenPageOf('/'), null);
});

test('開いているページに合わせて、manifest・iPhone のアイコン・名前を差し替え、ほかのページでは共通のものに戻す', () => {
  const f = fakeDocument();
  (globalThis as { document?: unknown }).document = f.doc;
  try {
    applyHomeScreen('/m/inventory');
    assert.deepEqual([f.href('manifest'), f.href('apple-touch-icon'), f.title()], ['/manifest-inventory.webmanifest?v=2', '/apple-touch-icon-inventory.png?v=2', '在庫']);
    applyHomeScreen('/');
    assert.deepEqual([f.href('manifest'), f.href('apple-touch-icon'), f.title()], ['/manifest.webmanifest?v=1', '/apple-touch-icon.png?v=1', null]);
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
});

test('拡張機能のスマホのページ: manifest は API が作るものを Cookie つきで読み、アイコンは共通の印、名前は拡張機能の名前（第50.5.1節）', () => {
  assert.equal(extensionPageOf('/m/x/skill.equipment-lending'), 'skill.equipment-lending');
  assert.equal(extensionPageOf('/m/x/skill.equipment-lending/equipment'), 'skill.equipment-lending');
  assert.equal(extensionPageOf('/m/x/'), null);
  assert.equal(extensionPageOf('/x/skill.equipment-lending'), null, 'パソコンの画面は置かない');
  const f = fakeDocument();
  (globalThis as { document?: unknown }).document = f.doc;
  try {
    setHomeScreenName('機材の貸し出し台帳（会社で共有）');
    applyHomeScreen('/m/x/skill.equipment-lending');
    assert.deepEqual([f.href('manifest'), f.href('apple-touch-icon'), f.title()],
      ['/v1/extension-apps/skill.equipment-lending/manifest.webmanifest', '/apple-touch-icon-ext.png?v=2', '機材の貸し出し台帳（会社'], '12 字まで');
    const link = f.doc.querySelector('link[rel="manifest"]') as unknown as { getAttribute(k: string): string | null };
    assert.equal(link.getAttribute('crossorigin'), 'use-credentials', 'ログインの Cookie を付けて読む');
    applyHomeScreen('/');
    assert.equal(link.getAttribute('crossorigin'), null, 'ほかのページでは外す');
    assert.equal(f.href('manifest'), '/manifest.webmanifest?v=1');
  } finally {
    setHomeScreenName(null);
    delete (globalThis as { document?: unknown }).document;
  }
  for (const icon of ['icon-ext-192.png', 'icon-ext-512.png', 'icon-ext-maskable-512.png', 'apple-touch-icon-ext.png']) {
    assert.ok(existsSync(join(webDir, 'public', icon)), `${icon} がある`);
  }
});

test('ログインの後に画面の中で元のページへ書き換えても、そのページのものに合わせ直す（第 0.617.1 版で直した）', () => {
  const f = fakeDocument();
  let path = '/';
  const listeners: (() => void)[] = [];
  const g = globalThis as Record<string, unknown>;
  g.document = f.doc;
  g.location = { get pathname() { return path; } };
  g.history = { pushState: (_s: unknown, _t: string, url: string) => { path = url; }, replaceState: (_s: unknown, _t: string, url: string) => { path = url; } };
  g.window = { addEventListener: (_e: string, fn: () => void) => { listeners.push(fn); } };
  try {
    installHomeScreen();
    assert.equal(f.href('manifest'), '/manifest.webmanifest?v=1', 'トップでは共通のもの');
    (g.history as History).replaceState(null, '', '/m/inventory');
    assert.deepEqual([f.href('manifest'), f.title()], ['/manifest-inventory.webmanifest?v=2', '在庫']);
    (g.history as History).pushState(null, '', '/m/memo');
    assert.equal(f.href('apple-touch-icon'), '/apple-touch-icon-memo.png?v=2');
    path = '/';
    for (const fn of listeners) fn();
    assert.equal(f.href('manifest'), '/manifest.webmanifest?v=1', '戻ると共通のものに戻す');
  } finally {
    for (const k of ['document', 'location', 'history', 'window']) delete g[k];
  }
});

test('index.html には共通の manifest とアイコンを置き、差し替えは画面の入口で行う', () => {
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest\?v=1" \/>/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png\?v=1" \/>/);
  const main = readFileSync(join(webDir, 'src', 'main.tsx'), 'utf8');
  assert.match(main, /^installHomeScreen\(\);$/m);
});

test('ページごとの manifest があり、起動先がそのページで、問い合わせの部分を含まない', () => {
  for (const page of pages()) {
    const file = join(webDir, 'public', `manifest-${page}.webmanifest`);
    assert.ok(existsSync(file), `manifest-${page}.webmanifest がある`);
    const m = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const path = page === 'expense' ? '/expense-entry' : `/m/${page}`;
    assert.equal(m.start_url, path);
    assert.equal(m.id, path);
    assert.equal(m.display, 'browser', 'ブラウザーの形のまま開く（第6.1.1.3節）');
    assert.ok(typeof m.short_name === 'string' && m.short_name.length > 0);
    // アイコンはページごとの印つきのもの（共通のアイコンのままだと、ホーム画面で見分けられない）
    const icons = m.icons as { src: string; purpose?: string }[];
    assert.ok(icons.length >= 3);
    for (const icon of icons) {
      assert.match(icon.src, new RegExp(`^/icon-${page}-[a-z0-9-]+\\.png\\?v=2$`), 'アイコンを作り直したら ?v= を上げる（home-screen.ts の PAGE_ICON_VERSION とそろえる）');
      assert.ok(existsSync(join(webDir, 'public', icon.src.replace(/\?.*$/, ''))), `${icon.src} がある`);
    }
    assert.ok(icons.some((icon) => icon.purpose === 'maskable'), 'マスク用がある');
    assert.ok(existsSync(join(webDir, 'public', `apple-touch-icon-${page}.png`)), `apple-touch-icon-${page}.png がある`);
  }
});

test('共通の manifest の起動先はトップのまま', () => {
  const m = JSON.parse(readFileSync(join(webDir, 'public', 'manifest.webmanifest'), 'utf8')) as Record<string, unknown>;
  assert.equal(m.start_url, '/');
});
