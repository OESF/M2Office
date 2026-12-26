/**
 * @file 会計のユーザーマニュアル（docs/manual/accounting/）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品を、架空の会社（{@link sampleCompany}）の帳簿につないで撮る。数字はどれも本物の会計の処理が計算したもので、
 * データベースにも AI にも届かない。画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:accounting-shots`（名前を付けると、その図だけを撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { mkdirSync } from 'node:fs';
import { sampleCompany } from './accounting-sample.mjs';
import { ACCOUNT_KIN, ADVICE, LATER_PARTS, ONLY_ANSWER, REPAIR, SLIP, ask, keep, openStep, part, pickList, rowOf, type, wait } from './accounting-steps.mjs';
import { BASE, js, mount, openShots } from './shots.mjs';

const OUT = new URL('../../docs/manual/accounting/images/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2);
const { shot, compose, close } = await openShots(OUT);
const office = (tab) => mount('法人会計（ベータ版・評価用）', '/src/Accounting.tsx', 'Accounting', tab);

/** タブの並びとベータ版の 1 行を隠し、題に画面の名前を添える（図を小さくするため。どちらも初めの図で見せ、ベータ版であることは題に残す）。 */
const bare = (name) => `document.querySelectorAll('.rcp-tabs, .bk-beta').forEach((x) => { x.style.display = 'none'; }); document.querySelector('[data-shot] h1').textContent = ${js(`法人会計（ベータ版・評価用） ＞ ${name}`)};`;
const ONLY_WHAT_IF = keep('.exp-review > *', "x.matches('form, .bk-whatif')");

/** 図を 1 つ撮る。`tab` を開き、`steps` の操作をしてから撮る。 */
async function take(name, company, tab, steps = [], { user, width = 900, maxHeight } = {}) {
  if (only.length > 0 && !only.includes(name)) return;
  const data = await shot({ url: `${BASE}/expense-entry`, width: width - 40, answer: company.answer(user), now: company.clock.now, steps: [office(tab), ...steps], maxHeight });
  await compose(name, [{ data }], width);
}

try {
  const fresh = await sampleCompany('fresh');
  await take('settings', fresh, 'settings');

  const start = await sampleCompany('start');
  start.ai.answers.push(ACCOUNT_KIN);
  await take('accounts', start, 'settings', [bare('設定'), pickList, wait(1500), part('科目')]);
  await take('opening', start, 'settings', [bare('設定')]);

  const december = await sampleCompany('december');
  december.ai.answers.push(['中小企業の経営者の相談相手です', ADVICE], ['会社の人の質問を分けて', { kind: 'tax', outside: null }], ['会社の人の税の質問から', REPAIR],
    SLIP);
  await take('money', december, null);
  await take('slip', december, 'slip', [bare('伝票入力'), type('.bk form input', '昨日、見本電器で蛍光灯を 2,200 円、現金で買った'), "click('伝票にする')", wait(800), "document.querySelectorAll('.exp-month').forEach((x) => x.remove())"]);
  await take('review', december, 'review', [bare('確認待ち'), "document.querySelectorAll('.exp-list > li').forEach((x, i) => { if (![0, 1, 2, 7, 8, 11, 12].includes(i)) x.remove(); })"]);
  await take('entry', december, 'review', [bare('確認待ち'), `${rowOf('タナカ')}.querySelector('.exp-row').click()`, wait(800), `{ const me = ${rowOf('タナカ')}; document.querySelectorAll('.exp-list > li').forEach((x) => { if (x !== me) x.remove(); }); }`]);
  await take('close', december, 'close', [bare('月の締め')]);
  await take('books', december, 'books', [bare('帳簿')]);
  await take('statements', december, 'books', [bare('帳簿'), "click('決算書')", wait(800)], { maxHeight: 1100 });
  await take('outlook', december, 'outlook', [bare('年度の見込み'), keep('.exp-item, .bk-measure', "/^(経営セーフティ共済|賃上げ)/.test(x.textContent)"), LATER_PARTS]);
  await take('advice', december, 'advice', [bare('経営の相談'), wait(1500)]);
  await take('what-if', december, 'advice', [bare('経営の相談'), "click('もしもの計算')", wait(400), "fill('増える人の給与', '250000')", "click('この数で計算する')", wait(800), ONLY_WHAT_IF]);
  await take('tax-ask', december, 'advice', [bare('経営の相談'), ...ask('店のエアコンを 45 万円で直した。経費になる？'), ONLY_ANSWER]);
  await take('tax-answer', december, 'advice', [bare('経営の相談'), ...ask('店のエアコンを 45 万円で直した。経費になる？'), "click('元に戻す修理')", wait(200), "click('答える', '.bk-tax button')", wait(1200), "click('条件と、計算のもと')", "click('根拠')", ONLY_ANSWER]);
  await take('viewer', december, 'books', [], { user: 'mihon' });
  await take('export', december, 'export', [bare('書き出し')]);

  const april = await sampleCompany('april');
  april.ai.answers.push(['固定資産の種類', (text) => ({ code: /([^、=\n]+)=[^、]*レジ/.exec(text)?.[1], name: 'レジの機械', note: '' })]);
  await take('closing', april, 'closing', [bare('決算')]);
  await take('asset', april, 'closing', [bare('決算'), `[...document.querySelectorAll('.exp-bar button')].find((x) => x.textContent === '台帳に入れる' && /レ/.test(x.parentElement.textContent)).click()`, wait(1500), keep('.exp-list > li', "x.textContent.includes('固定資産')")]);
  const may = await sampleCompany('may');
  await take('deadlines', may, 'return', [bare('申告'), part('期限'), openStep('法人税の申告'), "click('その先の 1 年')", "document.querySelectorAll('.segmented, .bk-closing > .row').forEach((x) => x.remove())"]);
  await take('return', may, 'return', [bare('申告'), part('国に納める税金', '確かめること')]);
  await take('details', may, 'return', [bare('申告'), part('勘定科目内訳明細書'), openStep('地代家賃'), wait(300)]);
  await take('overview', may, 'return', [bare('申告'), part('法人事業概況説明書')]);
  await take('return-form', may, 'return', [bare('申告'), part('申告書の欄'), openStep('別表十五'), wait(300), keep('.exp-item', "!/次葉|納税充当金|適用額明細書/.test(x.textContent)")]);
  await take('return-tax', may, 'return', [bare('申告'), "click('消費税')", wait(800), part('消費税', '確かめること')]);
  await take('closing-done', may, 'closing', [bare('決算')]);
} finally {
  await close();
}
