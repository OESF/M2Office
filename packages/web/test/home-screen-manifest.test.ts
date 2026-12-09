/**
 * @file スマホのページをホーム画面に置いたときの起動先のテスト。ページごとの manifest があり、起動先がそのページであることと、
 * アイコンがページごとの印つきのものであることと、index.html がそのページを開いたときに差し替える対象と食い違わないこと。
 *
 * @see 仕様書 第6.1.1.3節 画面のアイコン（スマホのページを置いたとき）
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(webDir, 'index.html'), 'utf8');

/** index.html の差し替えの正規表現に並ぶページ（`/^\/m\/(a|b)\/?$/` の a・b）。 */
function pagesInHtml(): string[] {
  const m = /\/\^\\\/m\\\/\(([a-z|]+)\)/.exec(html);
  assert.ok(m, 'index.html に、スマホのページの manifest を差し替える処理がある');
  return m[1].split('|');
}

test('スマホのページは、在庫・会員・打刻・サイネージの 4 つ', () => {
  assert.deepEqual(pagesInHtml().sort(), ['inventory', 'members', 'memo', 'punch', 'signage']);
});

test('ページごとの manifest があり、起動先がそのページで、問い合わせの部分を含まない', () => {
  for (const page of pagesInHtml()) {
    const file = join(webDir, 'public', `manifest-${page}.webmanifest`);
    assert.ok(existsSync(file), `manifest-${page}.webmanifest がある`);
    const m = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    assert.equal(m.start_url, `/m/${page}`);
    assert.equal(m.id, `/m/${page}`);
    assert.equal(m.display, 'browser', 'ブラウザーの形のまま開く（第6.1.1.3節）');
    assert.ok(typeof m.short_name === 'string' && m.short_name.length > 0);
    // アイコンはページごとの印つきのもの（共通のアイコンのままだと、ホーム画面で見分けられない）
    const icons = m.icons as { src: string; purpose?: string }[];
    assert.ok(icons.length >= 3);
    for (const icon of icons) {
      assert.match(icon.src, new RegExp(`^/icon-${page}-`));
      assert.ok(existsSync(join(webDir, 'public', icon.src)), `${icon.src} がある`);
    }
    assert.ok(icons.some((icon) => icon.purpose === 'maskable'), 'マスク用がある');
    assert.ok(existsSync(join(webDir, 'public', `apple-touch-icon-${page}.png`)), `apple-touch-icon-${page}.png がある`);
  }
});

test('index.html は、iPhone のアイコンもページごとのものに差し替える', () => {
  assert.match(html, /link\[rel="apple-touch-icon"\]'\)\.setAttribute\('href', '\/apple-touch-icon-' \+ mp\[1\]/);
});

test('共通の manifest の起動先はトップのまま', () => {
  const m = JSON.parse(readFileSync(join(webDir, 'public', 'manifest.webmanifest'), 'utf8')) as Record<string, unknown>;
  assert.equal(m.start_url, '/');
});
