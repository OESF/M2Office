/**
 * @file 推論の答えに混じった HTML のタグを、書式に読み替えることの単体テスト。
 *
 * @see 仕様書 第6.2.2.1節 推論が返した文の書き方の扱い
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerTagsToMarkdown as md, briefParts } from '@m2office/shared';
import { parseMarkdown } from '../src/markdown.js';

test('見出しをタグで書いた答えを、見出しとして読む（社内ナレッジ Q&A で出た形）', () => {
  const answer = [
    '主なルールは以下の通りです。', '', '<h3>算出基準・支給基準</h3>', '', '* **経路・方法**: 実費を支給します（出張旅費規程 › 第8条）。', '',
    '<h3>支払方法</h3>', '* 毎月の振込日に支給します。',
  ].join('\n');
  assert.deepEqual(parseMarkdown(md(answer), { lineBreaks: true }), [
    { kind: 'p', text: '主なルールは以下の通りです。' },
    { kind: 'h3', text: '算出基準・支給基準' },
    { kind: 'ul', items: ['**経路・方法**: 実費を支給します（出張旅費規程 › 第8条）。'] },
    { kind: 'h3', text: '支払方法' },
    { kind: 'ul', items: ['毎月の振込日に支給します。'] },
  ]);
});

test('段落・改行・太字・入れ子の一覧・リンクを読み替える', () => {
  const answer = '<h3>関心の分野</h3><p>今日は<strong>2 件</strong>です。<br>順に書きます。</p>\n<ul>\n  <li>会計\n    <ul>\n      <li><a href="https://example.jp/a?x=1&amp;y=2">記事</a></li>\n    </ul>\n  </li>\n  <li>天気</li>\n</ul>\n終わり';
  assert.deepEqual(parseMarkdown(md(answer), { lineBreaks: true }), [
    { kind: 'h3', text: '関心の分野' },
    { kind: 'p', text: '今日は**2 件**です。\n順に書きます。' },
    { kind: 'ul', items: ['会計', '天気'], sub: [{ kind: 'ul', items: ['[記事](https://example.jp/a?x=1&y=2)'] }] },
    { kind: 'p', text: '終わり' },
  ]);
  assert.deepEqual(parseMarkdown(md('<ol><li>押す</li><li>確かめる</li></ol>')), [{ kind: 'ol', items: ['押す', '確かめる'] }]);
});

test('表を読み替え、マスの中の | と改行で崩れない', () => {
  const answer = '予定です。\n<table>\n<thead><tr><th>日付</th><th>天気</th></tr></thead>\n<tbody>\n<tr><td>12/25</td><td>晴れ|<br>くもり</td></tr>\n<tr><td>12/26</td></tr>\n</tbody>\n</table>\n以上です。';
  assert.deepEqual(parseMarkdown(md(answer)), [
    { kind: 'p', text: '予定です。' },
    { kind: 'table', header: ['日付', '天気'], rows: [['12/25', '晴れ| くもり'], ['12/26', '']] },
    { kind: 'p', text: '以上です。' },
  ]);
});

test('書式ではないものは、文字のまま残す', () => {
  for (const s of [
    '見出しは `<h3>題名</h3>` と書きます', // 行の中のコード
    '```html\n<h3>題名</h3>\n```', // コードの囲み
    '> <h3>送る本文</h3>', // 引用（送る本文を見せるところ）
    '片方だけの <h3> と </b>', // 組にならない
    '<h3>離れた所の\n\n片方どうし</h3>',
    '山田 <b@example.jp> と <keiri@example.jp>', // 宛名
    'a < b で c > d',
    '<h3 class="title">題名</h3>', // 飾りの付いた、ページの HTML
    '<!doctype html>\n<html><body><h3>題名</h3></body></html>', // HTML の文書そのもの
    '<script>alert(1)</script><b>太字</b>',
  ]) assert.equal(md(s), s);
});

test('押せるリンクにするのは http(s) と画面の中の場所だけで、ほかの行き先は文字だけにする（不変則 I-6）', () => {
  assert.equal(md('<a href="javascript:alert(1)">開く</a>'), '開く');
  assert.equal(md('<a href="//evil.example/x">開く</a>'), '開く');
  assert.equal(md('<a href="/runs/r-1">開く</a>'), '[開く](/runs/r-1)');
});

test('ブリーフは、見出しをタグで書いても項目に分ける', () => {
  assert.deepEqual(briefParts('おはようございます。\n<h2>天気</h2>\n晴れ\n<h2>今日の予定</h2>\n- 会議').parts.map((p) => [p.title, p.body]),
    [['天気', '晴れ'], ['今日の予定', '- 会議']]);
});

test('長い文や、閉じの無いタグが続く文でも、時間がかからない', () => {
  const started = performance.now();
  for (const s of ['<b>', '<ul><li>', '<a href="', '`', '</h3>', '<h3>x</h3>', '<table><tr><td>', '<p>\n']) md(s.repeat(50_000) + '<b>y</b>');
  assert.ok(performance.now() - started < 5_000, `${Math.round(performance.now() - started)} ミリ秒`);
});
