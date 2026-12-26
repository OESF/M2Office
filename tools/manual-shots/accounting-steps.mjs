/**
 * @file 会計の図を撮る 2 つの道具（`accounting.mjs` はマニュアル、`help-accounting.mjs` はヘルプ）で使う、画面の操作と見本の答え。
 */

import { js } from './shots.mjs';

/** 待つ。 */
export const wait = (ms) => `await new Promise((r) => setTimeout(r, ${ms}));`;
/** その言葉のある行（式）。 */
export const rowOf = (text) => `[...document.querySelectorAll('.exp-item')].find((x) => x.textContent.includes(${js(text)}))`;
/** いらない部分を外す（`items` は、残すものを選ぶ式。`x` が 1 つずつ入る）。 */
export const keep = (selector, test) => `document.querySelectorAll(${js(selector)}).forEach((x) => { if (!(${test})) x.remove(); });`;
/** 欄に文字を入れる。 */
export const type = (selector, value) => `{ const el = document.querySelector(${js(selector)}); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${js(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); }`;

/** 経営の相談の見本の答え（数字は、材料にあるものだけ。材料に無い数字のある文は、本物の処理が落とす）。 */
export const ADVICE = {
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
/** 修理の費用の質問の読み取りの見本。 */
export const REPAIR = { kind: 'tax', topic: 'repair', values: { amount: 450_000, label: 'エアコンの修理' }, pages: ['5402'], rest: '' };
/** 「経営の相談」で聞く。 */
export const ask = (q) => [type('input[aria-label="相談したいこと"]', q), "click('相談する')", wait(1200)];

/** 質問への答え・もしもの計算の欄・確かめることだけを残す（下に続くほかの部分は、別の図で見せる）。 */
export const ONLY_ANSWER = keep('.exp-review > *', "x.matches('form') || x.querySelector('.bk-tax')");
/** 見込みの「落とし忘れ」から下を外す。 */
export const LATER_PARTS = "document.querySelectorAll('.exp-month').forEach((x) => { if (/^(落とし忘れ|期限|近く変わる|どう見積もった)/.test(x.textContent)) x.remove(); })";
/** 申告の画面の、題で始まる部分だけを残す。 */
export const part = (...titles) => `{ const want = ${js(titles)}; document.querySelectorAll('[data-shot] h3').forEach((h) => { const box = h.closest('section, form.card'); if (box && !want.some((t) => h.textContent.startsWith(t))) box.remove(); }); }`;
/** 決算・申告の項目を開く。 */
export const openStep = (title) => `[...document.querySelectorAll('.bk-step')].find((x) => x.textContent.includes(${js(title)})).click()`;
/** 会計ソフトから書き出した科目の一覧の見本。 */
const ACCOUNT_LIST = [
  '勘定科目,分類,税区分', '現金,流動資産,対象外', '普通預金,流動資産,対象外', '売掛金,流動資産,対象外', '商品,流動資産,対象外', '車両運搬具,固定資産,対象外', '買掛金,流動負債,対象外', '未払金,流動負債,対象外', '資本金,純資産,対象外',
  '売上高,売上高,課税売上10%', '仕入高,売上原価,課税仕入10%', '役員報酬,販売管理費,対象外', '給料手当,販売管理費,対象外', '旅費交通費,販売管理費,課税仕入10%', '通信費,販売管理費,課税仕入10%', '消耗品費,販売管理費,課税仕入10%', '地代家賃,販売管理費,課税仕入10%',
  '展示会費,販売管理費,課税仕入10%', 'ネットショップ手数料,販売管理費,課税仕入10%', '配達の外注費,販売管理費,課税仕入10%', '雑費,販売管理費,課税仕入10%',
].join('\n');
/** 科目の一覧のファイルを選ぶ。 */
export const pickList = `{ const el = document.querySelector('input[aria-label="会計ソフトから書き出した科目の一覧"]'); const d = new DataTransfer(); d.items.add(new File([${js(ACCOUNT_LIST)}], '科目の一覧.csv', { type: 'text/csv' })); el.files = d.files; el.dispatchEvent(new Event('change', { bubbles: true })); }`;

/** 科目の一覧を読み込むときの、AI の答えの見本。 */
export const ACCOUNT_KIN = ['標準の科目と合わせます', (text) => ({ answers: [...text.matchAll(/^(\d+): ([^（\n]+)/gm)].map(([, n, name]) => ({ n: Number(n), section: 'sga', kin: { ネットショップ手数料: 'fee', 配達の外注費: 'shipping' }[name] ?? null, same: false })) })];
/** 言葉から作る伝票の、AI の答えの見本。 */
export const SLIP = ['複式簿記の伝票', { date: '2026-12-09', party: '見本電器', memo: '蛍光灯を買った', lines: [{ side: 'debit', account: 'supplies', amount: 2200, tax: 'standard' }, { side: 'credit', account: 'cash', amount: 2200, tax: 'none' }], note: '' }];
