/**
 * @file 書き出す報告の見た目の単体テスト（仕様書 第52.3.1節）。会社の色からの配色・文書の題名の帯と書式・
 * 表の列の幅と折り返し・数と日付の右寄せ・2 枚目のシートの書式・飾りを付けない既定の変換。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPORT_DEFAULT_PRIMARY, contrast, reportDocHtml, reportPalette, reportSheetLayout } from '../src/index.js';
import { markdownToDocHtml } from '../src/connectors/google/doc-html.js';
import {
  COLUMN_MAX_PX, COLUMN_MIN_PX, aboutSheetRequests, numericColumns, reportColumnWidths, reportSheetRequests, textWidthPx,
} from '../src/connectors/google/sheet-look.js';

test('配色: 会社の見た目の主の色を使い、無ければ紺。文字は背景との差が足りるように直す', () => {
  assert.equal(reportPalette(null).primary, REPORT_DEFAULT_PRIMARY);
  assert.equal(reportPalette({ primary: '#0a7d4f' }).primary, '#0a7d4f');
  // 明るすぎる色（黄色）は見出しの文字として読めるところまで暗くする
  const yellow = reportPalette({ primary: '#ffe14d' });
  assert.ok(contrast(yellow.primary, '#ffffff') >= 4.5, '黄色のままでは白い紙の上で読めない');
  for (const pal of [reportPalette(null), yellow, reportPalette({ primary: '#0a7d4f' })]) {
    assert.ok(contrast(pal.onPrimary, pal.primary) >= 4.5, `${pal.primary} の上の文字が読めない`);
  }
  // 読めない値なら標準の紺
  assert.equal(reportPalette({ primary: 'なし' }).primary, REPORT_DEFAULT_PRIMARY);
});

test('文書: 題名を主の色の帯に、頭書き・AI の断りの囲み・色のついた見出しと表・末尾のリンクを入れる', () => {
  const pal = reportPalette({ primary: '#0a7d4f' });
  const html = reportDocHtml({
    title: '競合の分析 <2026 年 12 月>', meta: 'アルファ　2026 年 12 月 12 日 作成（M2Office の競合の分析）',
    notice: 'AI が作成した部分を含みます。', body: '## 見立て\n\n| 店 | 特徴 |\n|---|---|\n| A | 朝 |\n| B | 夜 |', link: 'https://alpha.example.test/competitors',
  }, pal);
  assert.match(html, /^<html><body><table[^>]*><tr><td style="background-color:#0a7d4f/);
  assert.ok(html.includes('競合の分析 &lt;2026 年 12 月&gt;'), '題名をエスケープしていない');
  assert.ok(html.includes(`color:${pal.onPrimary}`));
  assert.ok(html.includes('AI が作成した部分を含みます。'));
  assert.match(html, /<h2 style="[^"]*color:#0a7d4f/);
  assert.match(html, new RegExp(`<th style="[^"]*background-color:${pal.soft}`));
  // 本文の行は 1 行おきに塗る（2 行目の 2 マスだけ。囲みの 1 マスと合わせて 3）
  assert.equal((html.match(new RegExp(`<td style="[^"]*background-color:${pal.band}`, 'g')) ?? []).length, 3);
  assert.equal((html.match(new RegExp(`vertical-align:top;background-color:${pal.band}`, 'g')) ?? []).length, 2);
  assert.ok(html.includes('M2Office で開く: <a href="https://alpha.example.test/competitors"'));
  assert.ok(html.endsWith('</body></html>'));
  // 断りもリンクも無ければ入れない
  const plain = reportDocHtml({ title: 'T', meta: 'm', notice: null, body: '本文', link: null }, pal);
  assert.ok(!plain.includes('<hr'));
  assert.equal((plain.match(/<table/g) ?? []).length, 1);
});

test('見た目を渡さない変換は、いままでどおり飾りを付けない（業務が作る文書）', () => {
  const html = markdownToDocHtml('## 見出し\n\n本文\n\n| a | b |\n|---|---|\n| 1 | 2 |');
  assert.ok(html.includes('<h2>見出し</h2>'));
  assert.ok(html.includes('<p>本文</p>'));
  assert.ok(html.includes('<table border="1" style="border-collapse:collapse">'));
  assert.ok(!html.includes('font-family'));
});

test('表: 列の幅は中身から決め、下限と上限の間に収める。和文は広く測る', () => {
  assert.equal(textWidthPx('abc'), 21);
  assert.equal(textWidthPx('補助金'), 39);
  assert.equal(textWidthPx('短い\nとても長い行です'), 13 * 8);
  const widths = reportColumnWidths(['ID', '説明', '件数'], [['1', 'あ'.repeat(80), '3'], ['2', '短い', '12']]);
  assert.equal(widths[0], COLUMN_MIN_PX);
  assert.equal(widths[1], COLUMN_MAX_PX, '長い文の列が上限で止まっていない');
  assert.ok(widths[2]! >= COLUMN_MIN_PX && widths[2]! < 120);
});

test('表: 数・金額・日付だけの列を右に寄せる（「不明」と空欄は数えない）', () => {
  const cols = ['制度', '締め切り', '上限額', '件数', '見立て'];
  const rows = [
    ['ものづくり補助金', '2027-01-31', '1,250万円', '3', '高い'],
    ['IT 導入補助金', '不明', '450万円', '', '中くらい'],
    ['小規模事業者持続化補助金', '2027年3月15日', '不明', '12件', '低い'],
  ];
  assert.deepEqual(numericColumns(cols, rows), [1, 2, 3]);
  // すべて「不明」なら寄せない
  assert.deepEqual(numericColumns(['a'], [['不明'], ['']]), []);
});

test('表: 見出しの行を主の色で塗って固定し、本文は折り返して上に寄せ、1 行おきに塗る', () => {
  const pal = reportPalette({ primary: '#0a7d4f' });
  const reqs = reportSheetRequests(7, ['制度', '上限額'], [['A', '100万円'], ['B', '200万円']], reportSheetLayout(pal, ['題名'])) as Record<string, any>[];
  const header = reqs[0]!['repeatCell'];
  assert.deepEqual(header.range, { sheetId: 7, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 2 });
  assert.equal(header.cell.userEnteredFormat.textFormat.bold, true);
  assert.ok(Math.abs(header.cell.userEnteredFormat.backgroundColor.green - 0x7d / 255) < 1e-9);
  assert.equal(reqs[1]!['repeatCell'].cell.userEnteredFormat.wrapStrategy, 'WRAP');
  assert.equal(reqs[1]!['repeatCell'].cell.userEnteredFormat.verticalAlignment, 'TOP');
  assert.ok(reqs.some((r) => r['addBanding']));
  assert.ok(reqs.some((r) => r['repeatCell']?.cell.userEnteredFormat.horizontalAlignment === 'RIGHT' && r['repeatCell'].range.startColumnIndex === 1));
  assert.equal(reqs.filter((r) => r['updateDimensionProperties']?.range.dimension === 'COLUMNS').length, 2);
  assert.ok(reqs.some((r) => r['updateSheetProperties']?.properties.gridProperties.frozenRowCount === 1));
  // 自動の幅合わせ（頭書きの長い文で列が広がる）は使わない
  assert.ok(!reqs.some((r) => r['autoResizeDimensions']));
  // 2 枚目のシートは広い 1 列で折り返し、1 行目を太字に、枠線を隠す
  const about = aboutSheetRequests(9, 4) as Record<string, any>[];
  assert.equal(about[0]!['updateDimensionProperties'].properties.pixelSize, 640);
  assert.equal(about[2]!['repeatCell'].cell.userEnteredFormat.textFormat.bold, true);
  assert.equal(about[3]!['updateSheetProperties'].properties.gridProperties.hideGridlines, true);
});
