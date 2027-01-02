/**
 * @file 長い文で遅くならないこと（仕様書 第10.9.9節）の確かめ。秘書への依頼の文の上限と、決まった言い回しで見分ける部分が
 * 文の頭だけを見ること、外から届く文や上げた書類を読む正規表現にかける長さを区切ったことを見る。
 *
 * 見分けの正規表現の中には、特定の文字が長く続くと時間が文の長さの 2 乗で伸びるものがある（CodeQL の js/polynomial-redos）。
 * 区切らなければ 8 万字で 1 つあたり 5〜12 秒かかったので、ここでは区切った後に 1 秒より十分短く終わることを確かめる。
 *
 * 時間を測るので、`npm test` はこのファイルだけを、ほかのテストが終わってから 1 つで流す（ほかのテストと並べて流すと、機械が忙しくて時間を超える）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import JSZip from 'jszip';
import { SECRETARY_COMMAND_CHARS, SECRETARY_MESSAGE_MAX, SECRETARY_MESSAGE_TOO_LONG } from '@m2office/shared';
import { MockWorkspaceConnector, OFFICIAL_AGENTS, Secretary, UnconfiguredLlmProvider, commandText, jsonPart, type Repository } from '../src/index.js';
import { signageRequest } from '../src/secretary/signage.js';
import { attendanceRequest } from '../src/secretary/attendance.js';
import { partyFromText } from '../src/inquiries/line.js';
import { noticeDaysOf, renewMonthsOf } from '../src/contracts/extract.js';
import { readOrderByRule } from '../src/sales-docs/extract.js';
import { parseTagRequest } from '../src/print-designs/service.js';
import { weekdayChecks } from '../src/print-designs/checks.js';
import { splitUnit } from '../src/inventory/service.js';
import { readHtml, stripHidden } from '../src/competitors/html.js';
import { externalRefs, visibleText } from '../src/signage/service.js';
import { readSiteSignals } from '../src/design/site-signals.js';
import { extractDocxText } from '../src/files/docx.js';
import { guessInquiry } from '../src/inquiries/extract.js';
import { afterLabel, parseHeader, parseSpeech, splitReport } from '../src/decisions/format.js';
import { libraryOkfTag } from '../src/library/okf.js';
import { extractHtml, htmlToText, sanitizeMailHtml } from '../src/connectors/google/mime.js';
import { mailCommand } from '../src/mail/secretary.js';
import { checkRules } from '../src/expenses/rules.js';
import { bannedReason, ruleAnswerText, yenIn } from '../src/company-rules/index.js';
import { saysNone } from '../src/company-rules/work-rules/hr.js';
import type { CompanyRuleQuestion, ExpenseRule } from '@m2office/shared';
import { parseInbound } from '../src/mail/triage.js';
import { parseCategoryActions } from '../src/mail/categories.js';
import { addressOf } from '../src/mail/watch.js';

/** かかった時間（ミリ秒）。 */
const ms = (fn: () => unknown) => { const t = performance.now(); fn(); return performance.now() - t; };

test('秘書への依頼の文は 20,000 字まで。超えたら AI を呼ばず、会話にも残さずに断る', async () => {
  const repo = { appendConversation: async () => assert.fail('会話ログに残さない') } as unknown as Repository;
  const s = new Secretary({ repo, llm: new UnconfiguredLlmProvider(), connector: new MockWorkspaceConnector(), agents: OFFICIAL_AGENTS });
  const r = await s.respond('t', 'u', 'あ'.repeat(SECRETARY_MESSAGE_MAX + 1));
  assert.equal(r.text, SECRETARY_MESSAGE_TOO_LONG);
  assert.match(SECRETARY_MESSAGE_TOO_LONG, /20,000 字まで/);
});

test('決まった言い回しで見分ける部分は文の頭だけを見るので、上限いっぱいのいじわるな文でもすぐ終わる', () => {
  assert.equal(commandText('今日の予定は？'), '今日の予定は？');
  assert.equal(commandText('a'.repeat(SECRETARY_COMMAND_CHARS + 10)).length, SECRETARY_COMMAND_CHARS);
  // 区切らなければ、1 つあたり数秒かかる形の文（CodeQL が挙げた繰り返し）
  const evil = ['「'.repeat(SECRETARY_MESSAGE_MAX), '\t'.repeat(SECRETARY_MESSAGE_MAX), '0'.repeat(SECRETARY_MESSAGE_MAX), '!'.repeat(SECRETARY_MESSAGE_MAX)];
  for (const m of evil) {
    const head = commandText(m);
    const took = ms(() => { signageRequest(head); attendanceRequest(head); });
    assert.ok(took < 500, `頭だけを見れば速い（${Math.round(took)} ms）`);
  }
});

test('外から届く文や上げた書類を読む正規表現は、読む長さを区切るので、長い文でもすぐ終わる', () => {
  const long = (c: string) => c.repeat(80_000);
  const cases: [string, () => unknown][] = [
    ['LINE の問い合わせ', () => partyFromText(long('%'))],
    ['契約書の申し出の決まり', () => noticeDaysOf(long('0'))],
    ['契約書の更新の文', () => renewMonthsOf(long('0'))],
    ['注文書の長い 1 行', () => readOrderByRule(`a${' '.repeat(80_000)}x`, '例の会社')],
    ['値札の頼み', () => parseTagRequest(long('+'))],
    ['販促物の曜日の点検', () => weekdayChecks(long(' '), '2026-11-04')],
    ['在庫の単位', () => splitUnit(`0${' '.repeat(80_000)}`)],
  ];
  for (const [name, fn] of cases) {
    const took = ms(fn);
    assert.ok(took < 500, `${name}（${Math.round(took)} ms）`);
  }
  // 区切っても、ふつうの文は読める
  assert.equal(partyFromText('山田と申します。taro@example.jp 03-1234-5678').email, 'taro@example.jp');
  assert.equal(noticeDaysOf('満了の 3 か月前までに申し出る'), 90);
});

test('上げたサイネージの HTML と外のサイトの HTML は、閉じの無い形が長く続いてもすぐ終わる。ふつうの HTML は前と同じに読む', () => {
  const mb = 2 * 1024 * 1024;
  const evil: [string, string][] = [
    ['url( の後の空白', `url(${' '.repeat(mb)}`],
    ['閉じの無い url(', 'url('.repeat(mb / 4)],
    ['閉じの無い <meta', '<meta'.repeat(mb / 5)],
    ['閉じの無いコメント', '<!--'.repeat(mb / 4)],
    ['閉じの無い <script', '<script'.repeat(mb / 7)],
  ];
  for (const [name, html] of evil) {
    const took = ms(() => { externalRefs(html); stripHidden(html); });
    assert.ok(took < 1_000, `${name}（2 MB。${Math.round(took)} ms）`);
  }
  // サイネージ: 外への参照を、CSS の url(…) と移動の印からも拾う
  const refs = externalRefs('<style>body{background:url( "https://cdn.example/a.png" )}</style><meta http-equiv="refresh" content="0; url=https://evil.example/x"><img src="/v1/files/x/view">');
  assert.deepEqual(refs.sort(), ['https://cdn.example/a.png', 'https://evil.example/x']);
  assert.deepEqual(externalRefs("<div style=\"background:url('img/local.png')\"></div>"), [], '中の参照は拾わない');
  // 競合のサイト: コメント・スクリプト・スタイルの中身は読まず、見出しは読む
  assert.equal(stripHidden('a<!-- x -->b<script>alert(1)</script >c<STYLE>p{}</STYLE>d'), 'a b c d');
  assert.equal(stripHidden('a<script>never closed'), 'a ');
  const page = readHtml('<title>見本</title><!-- <h1>隠れ</h1> --><h1>表の見出し</h1><script>var h="<h2>x</h2>"</script>', 'https://shop.example/');
  assert.deepEqual([page.title, page.headings], ['見本', ['表の見出し']]);
  // 題名・説明・見出し・リンク・本文を読む処理も、閉じの無い形が 2 MB 続いてもすぐ終わる
  for (const [name, html] of [['<title', '<title>'.repeat(mb / 7)], ['<a', '<a href="/x">'.repeat(mb / 13)], ['<h1', '<h1>'.repeat(mb / 4)], ['<', '<'.repeat(mb)], ['<meta', '<meta name="description" content="'.repeat(mb / 34)], ['<body', '<body>'.repeat(mb / 6)]] as const) {
    const took = ms(() => readHtml(html, 'https://shop.example/'));
    assert.ok(took < 2_000, `readHtml ${name}（2 MB。${Math.round(took)} ms）`);
  }
  const full = readHtml('<head><meta charset="utf-8"><meta content="料金と &amp; 予約" name="description"></head><body><h2>料金</h2><a href="/menu" title="メニュー"><img src="m.png"></a><a href="/menu">二度目</a><a href="/staff#top">スタッフ</a></body>', 'https://shop.example/');
  assert.equal(full.description, '料金と & 予約', 'content を先に書いた <meta> も読む');
  assert.deepEqual(full.links, [{ url: 'https://shop.example/menu', label: 'メニュー' }, { url: 'https://shop.example/staff', label: 'スタッフ' }]);
  assert.match(full.text, /料金/);
});

test('問い合わせのメールの本文は 5,000 字で区切って連絡先を探す（長い本文でもすぐ終わる）', () => {
  const today = { date: '2026-11-04', weekday: 3 } as unknown as Parameters<typeof guessInquiry>[1];
  const took = ms(() => guessInquiry('%'.repeat(80_000), today));
  assert.ok(took < 500, `${Math.round(took)} ms`);
  const d = guessInquiry('見本商事の山田です。taro@example.jp 03-1234-5678 まで', today);
  assert.equal(JSON.stringify(d).includes('taro@example.jp'), true);
});

test('意思決定支援の発言と報告の読み取りは、空白が長く続く行でもすぐ終わり、ふつうの行は前と同じに読む', () => {
  const spaces = ' '.repeat(100_000);
  // 見出しの題・要旨・欄の頭の言葉の後ろに、長い空白をはさんだ行
  const report = `## 見立て${spaces}x${spaces}y\n本文`;
  const speech = `【A1-1｜新しい論点｜論点 客離れ｜根拠 材料 4】\n本文\n要旨:\nA1-1:${spaces}a${spaces}b`;
  for (const [name, fn] of [
    ['報告の見出し', () => splitReport(report)],
    ['要旨の行', () => parseSpeech(speech, 'A1-', new Set())],
    ['欄の頭の言葉', () => afterLabel(`論点${spaces}：${spaces}x${spaces}y`, ['論点'])],
  ] as const) {
    const t = ms(fn);
    assert.ok(t < 300, `${name}（${Math.round(t)} ms）`);
  }
  // ふつうの行は前と同じに読む
  assert.deepEqual(splitReport('前置き\n## 見立て \n値上げは見送る\n### 分かれ目\n客数'), [
    { heading: '見立て', body: '値上げは見送る' }, { heading: '分かれ目', body: '客数' },
  ]);
  assert.deepEqual(parseHeader('【A3-1｜反論｜対象 B2-2への反論｜論点：客離れ｜根拠 材料 4・推測】'), {
    code: 'A3-1', kind: 'rebut', target: 'B2-2', issue: '客離れ', grounds: ['材料 4', '推測'],
  });
  const parsed = parseSpeech('【A1-1｜新しい論点｜論点 競合】\n本文です。\n要旨:\nA1-1： 競合が近くにある', 'A1-', new Set());
  assert.equal(parsed.claims[0]?.gist, '競合が近くにある');
  assert.equal(afterLabel('論点', ['論点']), null);
  assert.equal(afterLabel('対象 B1-1', ['対象'], false), 'B1-1');
});

test('ナレッジの整理の目録のタグの形は、空白が長く続く名前でもすぐ終わり、ふつうの名前は前と同じに整える（第44.16節）', () => {
  for (const name of [' '.repeat(100_000), `a${' '.repeat(100_000)}b`, `${' '.repeat(100_000)}あ`, `あ${' \t'.repeat(50_000)}`]) {
    assert.ok(ms(() => libraryOkfTag(name)) < 300, '10 万字の空白でもすぐ終わる');
  }
  assert.equal(libraryOkfTag('A 社'), 'A社');
  assert.equal(libraryOkfTag('Sales Report 2026'), 'Sales_Report_2026');
  assert.equal(libraryOkfTag(' A/B: 見積? '), 'A_B_見積');
  assert.equal(libraryOkfTag('本社ビル の改修'), '本社ビルの改修');
  assert.equal(libraryOkfTag(' ・ '), null);
  assert.equal(libraryOkfTag('2026'), '_2026');
});

test('メールの HTML を画面に出す・文字に直す処理は、閉じの無い形が長く続く 2 MB のメールでもすぐ終わる（第9.5.1.1節「1 件を開いたとき」）', () => {
  const mb = 2 * 1024 * 1024;
  const evil: [string, string][] = [
    ['<!--', '<!--'.repeat(mb / 4)], ['<script', '<script'.repeat(mb / 7)], ['<style', '<style>'.repeat(mb / 7)], ['<', '<'.repeat(mb)],
    ['<a', '<a'.repeat(mb / 2)], ['on="', '<a onx="'.repeat(mb / 8) + '>'], ['空白', `<a${' '.repeat(mb)}>`], ['&', '&amp'.repeat(mb / 4)],
    ['href', '<a href=javascript'.repeat(mb / 18)], ['cid', '<img src="cid:'.repeat(mb / 14)],
  ];
  for (const [name, html] of evil) {
    const took = ms(() => { sanitizeMailHtml(html); htmlToText(html); extractHtml({ mimeType: 'text/html', body: { data: Buffer.from(html).toString('base64url') } }); });
    assert.ok(took < 2_000, `${name}（2 MB。${Math.round(took)} ms）`);
  }
  // ふつうの HTML は前と同じに直す
  assert.equal(htmlToText('<p>a</p><script>x</script><p>b&amp;c</p>'), 'a\nb&c');
  assert.equal(sanitizeMailHtml('<p onclick="x()">a</p><a href="javascript:alert(1)">b</a>'), '<p  >a</p><a rel="noopener noreferrer" href="#blocked-:alert(1)">b</a>');
});

test('メールの画面への頼みの見分けは、上限いっぱいのいじわるな文でもすぐ終わる（第9.5.1.1.1節・第9.5.1.1.2節）', () => {
  // CodeQL の js/polynomial-redos で指摘された形（末尾の記号・「メールの学び」・「待って」・「からのメールは」・「と…は同じ」）も入れる
  for (const evil of ['の'.repeat(20_000), 'から'.repeat(10_000), `${'あ'.repeat(19_990)}は大事`, 'カテゴリー'.repeat(4_000), 'メール'.repeat(6_000),
    `${'!'.repeat(19_999)}a`, 'メールの学び'.repeat(3_000), `a${'00'.repeat(9_999)}`, 'aからメールはa'.repeat(2_500), `aと${'aとa'.repeat(6_000)}`]) {
    const took = ms(() => mailCommand(evil));
    assert.ok(took < 200, `${evil.slice(0, 6)}…（${Math.round(took)} ms）`);
  }
});

/** 日の欄を 2 つ持つ問いの欄（名前の「（」より後ろを省いて示す）。 */
const DAY_FIELDS = (label: string) => [{ id: 'a', label, type: 'day' }, { id: 'b', label: '支払日（毎月）', type: 'day' }];

/** 1 人あたりの上限の決まり（人数を相手の欄から読む）。 */
const PER_PERSON: ExpenseRule = { kind: 'max', per: 'person', amount: 5000, categoryIds: [], condition: '', quote: '', source: '' } as unknown as ExpenseRule;

test('推論の答えから JSON を取り出す処理と、差出人の <> を読む処理は、{ や < が長く続いてもすぐ終わる（CodeQL の js/polynomial-redos）', () => {
  const big = 2 * 1024 * 1024;
  for (const [name, f] of [
    ['振り分けの答え', () => parseInbound('{'.repeat(big), 1)], ['カテゴリーの頼みの答え', () => parseCategoryActions('{'.repeat(big), new Set())],
    ['AI の答えの JSON', () => jsonPart('{'.repeat(big))], ['AI の答えの JSON（並び）', () => jsonPart('['.repeat(big), '[')],
    ['差出人', () => addressOf('<='.repeat(big / 2))],
    ['経費の相手の人数', () => checkRules({ amount: 9, date: null, categoryId: 'meal', attendees: '9'.repeat(big), receipt: null }, [PER_PERSON], '2026-12-19')],
    ['会社の決まりの額', () => yenIn(','.repeat(big))], ['会社の決まりの額（空白）', () => yenIn(`1${' '.repeat(big)}`)], ['会社が足す文の点検', () => bannedReason(`弁償${'1'.repeat(big)}${' '.repeat(big)}`)],
    ['人事の設定の「無い」の読み取り', () => saysNone(`賞与${' '.repeat(big)}x`)],
    ['答えの欄の名前', () => ruleAnswerText({ choices: [], fields: DAY_FIELDS('（'.repeat(big)), allFields: DAY_FIELDS('（'.repeat(big)) } as unknown as CompanyRuleQuestion, { state: 'answered', picks: [], texts: {}, numbers: { a: 1, b: 2 } })],
    ['経費の相手の人数（空白）', () => checkRules({ amount: 9, date: null, categoryId: 'meal', attendees: `1${' '.repeat(big)}`, receipt: null }, [PER_PERSON], '2026-12-19')],
  ] as const) {
    const took = ms(f);
    assert.ok(took < 1_000, `${name}（${Math.round(took)} ms）`);
  }
  assert.equal(addressOf('山田 <Yamada@Example.jp>'), 'yamada@example.jp');
  assert.deepEqual(['なし', '賞与 は 無し。', '昇給：なし', '退職金は、ありません', '毎年 4 月', '賞与なしの年もある'].map(saysNone), [true, true, true, true, false, false]);
  assert.deepEqual(yenIn('1 泊１２，０００円まで、1 日 500 円。円は数えない'), [12000, 500]);
  assert.deepEqual(parseInbound('前置き {"items": [{"i": 0, "group": "reply", "summary": "回答"}]} 後ろ', 1)[0]?.group, 'reply');
});

test('外のページ・サイネージの HTML・Word の文書は、閉じの無い形が長く続いてもすぐ終わる', async () => {
  const at = performance.now();
  for (const part of ['<link', '<style>', '<style', '<', 'rgb(', '-', '--color', '--color-', '<link rel="']) {
    const page = part.repeat(Math.floor(600_000 / part.length));
    const server = createServer((_req, res) => { res.end(`<style>${page}</style>${page}`); });
    await new Promise<void>((go) => { server.listen(0, '127.0.0.1', go); });
    try { assert.ok(await readSiteSignals(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)); } finally { server.close(); }
  }
  for (const part of ['<script', '<style>', '<a', '<']) visibleText(part.repeat(200_000));
  for (const part of ['<', '<w:tab', '<w:br ']) {
    const zip = new JSZip();
    zip.file('word/document.xml', part.repeat(200_000));
    await extractDocxText(await zip.generateAsync({ type: 'uint8array' }));
  }
  assert.ok(performance.now() - at < 10_000, `${Math.round(performance.now() - at)} ミリ秒`);
});

test('見た目の手がかりと、HTML の見える文は、これまでどおり読める', async () => {
  const site: Record<string, string> = {
    '/': '<LINK REL="stylesheet" href="/wp-content/themes/sample/style.css?a=1&amp;b=2"><link rel="icon" href="/x.css"><style media="all">:root { --vk-color-primary: #0a7; --gap: 4px } a > b { color: rgb(1, 2, 3) }</style>',
    '/wp-content/themes/sample/style.css': 'body { font-family : "Noto Sans JP", sans-serif; color: #112233 }',
  };
  const server = createServer((req, res) => { const body = site[req.url!.split('?')[0]!]; res.statusCode = body ? 200 : 404; res.end(body); });
  await new Promise<void>((go) => { server.listen(0, '127.0.0.1', go); });
  try {
    const s = (await readSiteSignals(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`))!;
    assert.deepEqual(s.variables, [{ name: '--vk-color-primary', value: '#0a7' }]);
    assert.deepEqual(s.fonts, ['Noto Sans JP']);
    assert.deepEqual(s.colors.map((c) => c.hex.toLowerCase()).sort(), ['#00aa77', '#010203', '#112233']);
    assert.equal(s.theme, 'sample');
  } finally { server.close(); }
  assert.equal(visibleText('<style>p{}</style><p>本日&nbsp;休診</p><svg><text>10 時から</text></svg><script>x()</script >'), '本日 休診 10 時から');
});
