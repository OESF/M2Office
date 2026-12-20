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
import { BASE, mount, openShots } from './shots.mjs';

const OUT = new URL('../../docs/manual/accounting/images/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2);
const { shot, compose, close } = await openShots(OUT);
const office = (tab) => mount('会計', '/src/Accounting.tsx', 'Accounting', tab);

/** 画面の中の操作。名前の付いた小さな道具は shots.mjs の HELPERS にある。 */
const wait = (ms) => `await new Promise((r) => setTimeout(r, ${ms}));`;
/** タブの並びを隠し、題に画面の名前を添える（図を小さくするため。タブの並びは、初めの図で見せる）。 */
const bare = (name) => `document.querySelector('.rcp-tabs').style.display = 'none'; document.querySelector('[data-shot] h1').textContent = ${JSON.stringify(`会計 ＞ ${name}`)};`;
const rowOf = (text) => `[...document.querySelectorAll('.exp-item')].find((x) => x.textContent.includes(${JSON.stringify(text)}))`;
/** いらない部分を外す（`items` は、残すものを選ぶ式。`x` が 1 つずつ入る）。 */
const keep = (selector, test) => `document.querySelectorAll(${JSON.stringify(selector)}).forEach((x) => { if (!(${test})) x.remove(); });`;
const type = (selector, value) => `{ const el = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); }`;

/** 図を 1 つ撮る。`tab` を開き、`steps` の操作をしてから撮る。 */
async function take(name, company, tab, steps = [], { user, width = 900, maxHeight } = {}) {
  if (only.length > 0 && !only.includes(name)) return;
  const data = await shot({ url: `${BASE}/expense-entry`, width: width - 40, answer: company.answer(user), now: company.clock.now, steps: [office(tab), ...steps], maxHeight });
  await compose(name, [{ data }], width);
}

/** 経営の相談の見本の答え（数字は、材料にあるものだけ。材料に無い数字のある文は、本物の処理が落とす）。 */
const ADVICE = {
  changes: [
    { title: '売上も営業の利益も増えました', body: '売上は 3,000,000 円で、前の月より 200,000 円（7.1%）多くなりました。営業の利益も 613,435 円に増えています。前の月にあった広告宣伝費が、この月は無かったことも理由のひとつです。' },
    { title: '仕入高が、売上より大きく伸びています', body: '仕入高は、前の 3 か月の平均（1,021,819 円）より 111,818 円（10.9%）多くなりました。売れた分の仕入れか、在庫が増えただけかは、棚を見ると分かります。' },
  ],
  actions: [
    { title: '値段を少し見直す', body: 'よく売れる商品だけ、値段を 3% 上げて様子を見ます。', good: '売る数が変わらなければ、上げた分がそのまま利益になります。', risk: '値段に敏感なお客さまが離れるかもしれません。', check: '上げた商品の売れた数を、前の月と比べる。', whatIf: { pricePct: 3 } },
    { title: '人を増やす', body: '年末の忙しさに備えて、月給 250,000 円の人を雇います。', good: '社長が店に立つ時間が減り、取引先を回れます。', risk: '固定の費用が増え、売上が落ちた月に赤字に近づきます。', check: '増えた売上が、増えた費用を超えているかを毎月見る。', whatIf: { hireYen: 250000 } },
  ],
  questions: ['年末に向けて、仕入れを増やす予定はありますか。'], taxQuestions: [],
};
const REPAIR = { kind: 'tax', topic: 'repair', values: { amount: 450_000, label: 'エアコンの修理' }, pages: ['5402'], rest: '' };
const ask = (q) => [type('input[aria-label="相談したいこと"]', q), "click('相談する')", wait(1200)];

/** 質問への答え・もしもの計算の欄・確かめることだけを残す（下に続くほかの部分は、別の図で見せる）。 */
const ONLY_ANSWER = keep('.exp-review > *', "x.matches('form') || x.querySelector('.bk-tax')");
const ONLY_WHAT_IF = keep('.exp-review > *', "x.matches('form, .bk-whatif')");
/** 見込みの「落とし忘れ」から下を外す。 */
const LATER_PARTS = "document.querySelectorAll('.exp-month').forEach((x) => { if (/^(落とし忘れ|期限|近く変わる|どう見積もった)/.test(x.textContent)) x.remove(); })";
/** 申告の画面の、題で始まる部分だけを残す。 */
const part = (...titles) => `{ const want = ${JSON.stringify(titles)}; document.querySelectorAll('[data-shot] h3').forEach((h) => { const box = h.closest('section, form.card'); if (box && !want.some((t) => h.textContent.startsWith(t))) box.remove(); }); }`;
const openStep = (title) => `[...document.querySelectorAll('.bk-step')].find((x) => x.textContent.includes(${JSON.stringify(title)})).click()`;
/** 会計ソフトから書き出した科目の一覧の見本。 */
const ACCOUNT_LIST = [
  '勘定科目,分類,税区分', '現金,流動資産,対象外', '普通預金,流動資産,対象外', '売掛金,流動資産,対象外', '商品,流動資産,対象外', '車両運搬具,固定資産,対象外', '買掛金,流動負債,対象外', '未払金,流動負債,対象外', '資本金,純資産,対象外',
  '売上高,売上高,課税売上10%', '仕入高,売上原価,課税仕入10%', '役員報酬,販売管理費,対象外', '給料手当,販売管理費,対象外', '旅費交通費,販売管理費,課税仕入10%', '通信費,販売管理費,課税仕入10%', '消耗品費,販売管理費,課税仕入10%', '地代家賃,販売管理費,課税仕入10%',
  '展示会費,販売管理費,課税仕入10%', 'ネットショップ手数料,販売管理費,課税仕入10%', '配達の外注費,販売管理費,課税仕入10%', '雑費,販売管理費,課税仕入10%',
].join('\n');
const pickList = `{ const el = document.querySelector('input[aria-label="会計ソフトから書き出した科目の一覧"]'); const d = new DataTransfer(); d.items.add(new File([${JSON.stringify(ACCOUNT_LIST)}], '科目の一覧.csv', { type: 'text/csv' })); el.files = d.files; el.dispatchEvent(new Event('change', { bubbles: true })); }`;

try {
  const fresh = await sampleCompany('fresh');
  await take('settings', fresh, 'settings');

  const start = await sampleCompany('start');
  start.ai.answers.push(['標準の科目と合わせます', (text) => ({ answers: [...text.matchAll(/^(\d+): ([^（\n]+)/gm)].map(([, n, name]) => ({ n: Number(n), section: 'sga', kin: { ネットショップ手数料: 'fee', 配達の外注費: 'shipping' }[name] ?? null, same: false })) })]);
  await take('accounts', start, 'settings', [bare('設定'), pickList, wait(1500), part('科目')]);
  await take('opening', start, 'settings', [bare('設定')]);

  const december = await sampleCompany('december');
  december.ai.answers.push(['中小企業の経営者の相談相手です', ADVICE], ['会社の人の質問を分けて', { kind: 'tax', outside: null }], ['会社の人の税の質問から', REPAIR],
    ['複式簿記の伝票', { date: '2026-12-09', party: '見本電器', memo: '蛍光灯を買った', lines: [{ side: 'debit', account: 'supplies', amount: 2200, tax: 'standard' }, { side: 'credit', account: 'cash', amount: 2200, tax: 'none' }], note: '' }]);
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
