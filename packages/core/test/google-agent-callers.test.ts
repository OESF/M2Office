/**
 * @file 「人が動かすもの」（`byPerson`）として Google を呼ぶところの一覧（仕様書 第14.3.6.2節）。
 *
 * ここに無い場所で `byPerson` を使うと落ちる。足すときは、仕様書の表に当てはまるか——人が画面で押し、AI が動かさず、
 * AI に中身を読ませないか——を確かめてから、この一覧と仕様書の両方に足す。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const ROOT = new URL('../../', import.meta.url);

/** ファイルごとの、`byPerson(` の数と、していること。 */
const ALLOWED: Record<string, [number, string]> = {
  'api/src/print-drive.ts': [1, '販促物に載せる写真を、人が選んで受け取る'],
  'api/src/routes/access.ts': [1, 'グループに合う Chat のスペースを、管理者が画面で確かめる'],
  'api/src/routes/cards.ts': [2, '名刺を Google の連絡先に入れる・外す（画面のボタン）'],
  'api/src/routes/reservations.ts': [1, '画面からの予約を、予約した人のカレンダーに写す'],
  'api/src/routes/slide-decks.ts': [1, '作ったスライド・文書・表の共有・取り出し・削除（画面のボタン）'],
  'core/src/cards/google-contacts.ts': [1, '名刺の直しを、入れると決めた人の連絡先に写す'],
  'core/src/cards/bulk.ts': [1, '人が画面で書いた、まとめてのメールを送る'],
  'core/src/exports/service.ts': [1, '報告の書き出し（画面から頼んだとき）'],
  'core/src/notices/service.ts': [1, '人が書いたお知らせを Chat に出す'],
  'core/src/notify/google-chat.ts': [1, '通知を届ける個別メッセージの場所を用意する'],
  'core/src/projects/service.ts': [1, '作業の期日を、入れると答えた人のカレンダーに写す'],
};

/**
 * 窓口のアカウントを、今の接続（`person`）で開くところ。`openMailbox`・`openBox`・メールの窓口の返信に渡す `'person'` の数。
 */
const MAILBOX_ALLOWED: Record<string, [number, string]> = {
  'api/src/context.ts': [2, '外部のアプリからの配信（AI はかかわらない）と、その送信元のアドレスの一覧'],
  'core/src/extensions/mail-entrance.ts': [6, '受け取り・断り・承認待ち・終わりの連絡（プログラムの決まった文だけ）'],
  'core/src/inquiries/service.ts': [2, '人が画面でメールを開く・窓口のアドレスの一覧'],
  'worker/src/index.ts': [1, '外部のアプリからの配信（AI はかかわらない）'],
};

function sources(dir: string): string[] {
  return readdirSync(new URL(dir, ROOT), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(`${dir}${e.name}/`) : e.name.endsWith('.ts') ? [`${dir}${e.name}`] : []));
}

test('byPerson を使うところは、決めた一覧のとおり', () => {
  const found: Record<string, number> = {};
  for (const f of ['api/src/', 'core/src/', 'worker/src/'].flatMap(sources)) {
    if (f === 'core/src/connectors/types.ts') continue;
    const text = readFileSync(new URL(f, ROOT), 'utf8');
    const n = text.match(/\bbyPerson\(/g)?.length ?? 0;
    if (n > 0) found[f] = n;
    // 印を直に書かない（一覧から漏れるため）
    assert.ok(!/userId[^\n]*\bby: 'person'/.test(text), `${f}: by: 'person' を直に書かず、byPerson を使う`);
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(ALLOWED).map(([f, [n]]) => [f, n])));
});

test('窓口のアカウントを人の接続で開くところは、決めた一覧のとおり', () => {
  const found: Record<string, number> = {};
  for (const f of ['api/src/', 'core/src/', 'worker/src/'].flatMap(sources)) {
    const text = readFileSync(new URL(f, ROOT), 'utf8');
    const n = /open(Mailbox|Box)/.test(text) ? text.match(/, 'person'\)/g)?.length ?? 0 : 0;
    if (n > 0) found[f] = n;
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(MAILBOX_ALLOWED).map(([f, [n]]) => [f, n])));
});
