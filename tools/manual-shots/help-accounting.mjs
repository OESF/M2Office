/**
 * @file ヘルプの記事「法人会計」「個人事業会計」（docs/help/start-accounting.md・start-sole-accounting.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品を、架空の会社（{@link sampleCompany}）と架空の店（{@link soleShop}）の帳簿につないで撮る。数字はどれも本物の会計の処理が計算したもので、
 * データベースにも AI にも届かない。画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この 2 本だけなら `node --import tsx tools/manual-shots/help-accounting.mjs`。図の名前を並べれば、その図だけ撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { bankCompany, lateCompany, sampleCompany, unitCompany } from './accounting-sample.mjs';
import { ACCOUNT_KIN, ADVICE, LATER_PARTS, ONLY_ANSWER, REPAIR, SLIP, ask, keep, openStep, part, pickList, type, wait } from './accounting-steps.mjs';
import { GUTTER, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';
import { MIHON_HOME, NOW_FILING, NOW_MIDYEAR, soleShop } from './sole-sample.mjs';

const WIDE = { width: 900, path: '/expense-entry' };
const office = (tab) => mount('法人会計（ベータ版・評価用）', '/src/Accounting.tsx', 'Accounting', tab);
const sole = (tab) => mount('個人事業会計（ベータ版・評価用）', '/src/Accounting.tsx', 'Accounting', tab, { sole: true });
/** タブの並びとベータ版の 1 行は、初めの図だけに出す。 */
const bare = "document.querySelectorAll('.rcp-tabs, .bk-beta').forEach((x) => { x.style.display = 'none'; });";
const names = process.argv.slice(2);

/** 1 つの場面の図を撮る。見本の帳簿は、撮る図があるときだけ作る。 */
async function scene(make, shots) {
  const list = shots.filter(([name]) => names.length === 0 || names.includes(name));
  if (list.length === 0) return;
  const { answer, now } = await make();
  await takeHelpShots(answer, list.map(([name, screen, ...steps]) => [name, screen, [GUTTER, ...steps], WIDE]), { now });
}
const company = (until, ...answers) => async () => { const c = await sampleCompany(until); c.ai.answers.push(...answers); return { answer: c.answer(), now: c.clock.now }; };

await scene(company('fresh'), [
  ['acc-settings', office('settings'), bare, marks([[1, '.bk form label, .bk-beta ~ * label, form label', '付け始める月'], [2, 'label', '消費税', 'top'], [3, 'button', '保存'], [4, 'h3', '見られる人']])],
]);
await scene(company('start', ACCOUNT_KIN), [
  ['acc-accounts', office('settings'), bare, pickList, wait(1500), part('科目'), marks([[1, 'h4, h3, strong', '足す科目'], [2, 'th', '標準の科目', 'top'], [3, 'button', '入れる']])],
]);
await scene(company('december', ['中小企業の経営者の相談相手です', ADVICE], ['会社の人の質問を分けて', { kind: 'tax', outside: null }], ['会社の人の税の質問から', REPAIR], SLIP), [
  ['acc-money', office(null), marks([[1, '.rcp-tabs'], [2, '.exp-item'], [3, 'label, button', '書類を入れる'], [4, 'button', '現金の出し入れを入れる'], [5, 'button', '請求書・経費']])],
  ['acc-slip', office('slip'), bare, type('.bk form input', '昨日、見本電器で蛍光灯を 2,200 円、現金で買った'), "click('伝票にする')", wait(800), "document.querySelectorAll('.exp-month').forEach((x) => x.remove())", marks([[1, '.bk form input'], [2, 'button', '出金伝票'], [3, 'tr', '合計'], [4, 'button', '入れる', 'after']])],
  ['acc-review', office('review'), bare, "document.querySelectorAll('.exp-list > li').forEach((x, i) => { if (![0, 1, 2, 7, 12].includes(i)) x.remove(); })", marks([[1, '.exp-list > li'], [2, '.exp-list > li button', 'これでよい', 'top'], [3, '.exp-list > li:last-child'], [4, 'button', '科目の決まっている', 'left']])],
  ['acc-close', office('close'), bare, "[...document.querySelectorAll('li')].filter((x) => /^2026 年 [4-7] 月/.test(x.textContent)).forEach((x) => x.remove())", marks([[1, '.bk-checks, ul', '何のお金か'], [2, 'button', '2026 年 11 月を締める'], [3, 'button', '2026 年 10 月を開け直す']])],
  ['acc-books', office('books'), bare, "click('決算書')", wait(800), "document.querySelectorAll('table').forEach((t) => [...t.rows].slice(9).forEach((x) => x.remove()))", marks([[1, 'button', '月の推移'], [2, 'input[type="month"]'], [3, 'label', '年度の始めから', 'left'], [4, 'table']])],
  ['acc-outlook', office('outlook'), bare, keep('.exp-item, .bk-measure', "/^経営セーフティ共済/.test(x.textContent)"), LATER_PARTS, marks([[1, 'table'], [2, 'input[placeholder*="パソコン"]'], [3, '.exp-item, .bk-measure', '経営セーフティ'], [4, '.exp-check', '使う']])],
  ['acc-advice', office('advice'), bare, wait(1500), "document.querySelectorAll('.bk-cash').forEach((x) => x.remove())", "[...document.querySelectorAll('.bk-action')].slice(1).forEach((x) => x.remove())", marks([[1, 'input[aria-label="相談したいこと"]'], [2, 'summary', 'もしもの計算'], [3, 'h3, h4, strong', '変わったこと'], [4, 'h3, h4, strong', '打ち手の案'], [5, 'summary', 'もとにした数字']])],
  ['acc-cash', office('advice'), bare, wait(1500), "document.querySelectorAll('.exp-review > :not(.bk-cash), .bk-budget').forEach((x) => x.remove())", marks([[1, '.bk-cash-lead'], [2, '.bk-cash-plot'], [3, 'input[aria-label=\"お金の予定のもしも\"]'], [4, 'summary', '月ごとの中身'], [5, 'summary', '借入']])],
  ['acc-tax', office('advice'), bare, ...ask('店のエアコンを 45 万円で直した。経費になる？'), "click('元に戻す修理')", wait(200), "click('答える', '.bk-tax button')", wait(1200), "click('根拠')", ONLY_ANSWER, marks([[1, '.bk-tax strong, .bk-tax h3, .bk-tax p', '全額を'], [2, '.bk-tax table'], [3, 'button', '伝票にする'], [4, 'summary', '根拠']])],
  ['acc-export', office('export'), bare, marks([[1, 'label', '形'], [2, 'label', '月（から）'], [3, 'button', '書き出す']])],
]);
await scene(async () => { const c = await lateCompany(); return { answer: c.answer(), now: c.clock.now }; }, [
  ['acc-repeat', office('slip'), bare, wait(800), "click('毎月の仕訳を足す')", wait(300), "document.querySelectorAll('[data-shot] section, [data-shot] form').forEach((x) => { if (!x.closest('#bk-repeats')) x.style.display = 'none'; })", marks([[1, '#bk-repeats label', '借方'], [2, '#bk-repeats label', '毎月の額', 'top'], [3, '#bk-repeats form button', '足す', 'left'], [4, '#bk-repeats li button', 'やめる', 'top']])],
  ['acc-parts', office('books'), bare, wait(500), "{ const el = document.querySelector('input[type=\"month\"]'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, '2026-11'); el.dispatchEvent(new Event('input', { bubbles: true })); }", wait(500), "click('内訳')", wait(900), marks([[1, 'button', '預金', 'top'], [2, 'select', '', 'top'], [3, 'tbody button'], [4, 'th', '合計', 'left']])],
  ['acc-late', office('advice'), bare, wait(1800), "document.querySelectorAll('.exp-review > *').forEach((x) => { if (!/^遅れている入金/.test(x.textContent)) x.remove(); })", "click('請求書 2 件')", marks([[1, '.bk-cash .exp-bar .muted'], [2, '.bk-cash-lead'], [3, '.bk-cash .exp-warn', '遅れています', 'after'], [4, 'summary', '請求書 2 件'], [5, 'button', 'メールを書く', 'top']])],
]);
const only = (title) => `document.querySelectorAll('.exp-review > *').forEach((x) => { if (!x.textContent.startsWith('${title}')) x.remove(); })`;
await scene(async () => { const c = await unitCompany(false); return { answer: c.answer(), now: c.clock.now }; }, [
  ['acc-budget', office('advice'), bare, wait(1800), only('予算'), marks([[1, '.bk-budget table'], [2, '.bk-budget li button', '取り消す', 'after'], [3, 'input[aria-label="予算の直し"]'], [4, 'button', 'これで決める', 'top'], [5, 'summary', '月と科目ごと']])],
  ['acc-unit-settings', office('settings'), bare, wait(800), only('部門'), marks([[1, '.exp-name', '本店'], [2, '.bk-unit-row select', '', 'after'], [3, 'input[aria-label="部門の名前"]'], [4, 'summary', '部門の分け方']])],
]);
await scene(async () => { const c = await unitCompany(true); return { answer: c.answer(), now: c.clock.now }; }, [
  ['acc-units', office('books'), bare, wait(500), "click('部門')", wait(900), "document.querySelectorAll('.bk-table tbody tr').forEach((x, i) => { if (i > 10) x.remove(); })", marks([[1, 'th', '共通', 'top'], [2, 'th', '利益', 'left'], [3, 'summary', '部門の決まっていない']])],
  ['acc-budget-compare', office('advice'), bare, wait(1800), only('予算'), marks([[1, '.bk-cash-lead'], [2, '.bk-budget table'], [3, 'th', '着地の見込み', 'top'], [4, 'h4', '2026 年 10 月に'], [5, 'summary', '部門ごと']])],
]);
await scene(async () => { const c = await bankCompany(); return { answer: c.answer(), now: c.clock.now }; }, [
  ['acc-bank', office('advice'), bare, wait(1500), "click('開く', '.bk-bank button')", wait(1200), only('銀行に出す資料'), marks([[1, 'input[aria-label="借りたいお金と使いみち"]'], [2, '.bk-bank textarea'], [3, 'th', '借りたときの月末の残り'], [4, 'h4', '入らないもの'], [5, 'button', 'PDF で取り出す', 'top']])],
  ['acc-moves', office('advice'), bare, wait(1500), only('選んだ打ち手'), marks([[1, 'th', '選んだとき', 'top'], [2, 'th', '見込み', 'top'], [3, 'th', '2026 年 8 月〜', 'top'], [4, 'button', '削除', 'after']])],
]);
await scene(company('april'), [
  ['acc-closing', office('closing'), bare, marks([[1, 'button', '台帳に入れる', 'top'], [2, 'button', '仕訳を入れる'], [3, 'button', '該当なし', 'after'], [4, '.bk-step', '棚卸'], [5, 'button', '決算の書類', 'left']])],
]);
await scene(company('may'), [
  ['acc-deadlines', office('return'), bare, part('期限'), openStep('法人税の申告'), "document.querySelectorAll('.segmented, .bk-closing > .row').forEach((x) => x.remove())", marks([[1, '.bk-step', '2027 年 5 月 31 日　消費税'], [2, '.bk-step', '2027 年 5 月 31 日　法人税'], [3, 'summary', 'その先の 1 年']])],
  ['acc-return', office('return'), bare, part('国に納める税金', '確かめること'), marks([[1, '.segmented, .seg'], [2, 'h3', '国に納める'], [3, 'button', 'e-Tax に読み込むファイル'], [4, 'button', '出したことを残す', 'after'], [5, 'h3', '確かめること']])],
]);
await scene(async () => ({ answer: await soleShop(), now: NOW_FILING }), [
  ['sole-money', sole(null), wait(500), marks([[1, '[role=tab]', '決算書', 'top'], [2, '[role=tab]', '確定申告', 'top'], [3, '[role=tab]', '税の見込み', 'bottom'], [4, '[role=tab]', '消費税の申告', 'bottom'], [5, '[role=tab]', '按分', 'bottom']])],
  ['sole-shares', sole('shares'), bare, wait(500), marks([[1, '.exp-item'], [2, 'button', '按分を決める', 'top'], [3, 'button', '全額が事業', 'top'], [4, '.exp-name', '自宅の電気']])],
  ['sole-statement', sole('statement'), bare, wait(800), "for (const r of document.querySelectorAll('tbody tr')) if (r.lastElementChild.textContent.trim() === '0') r.remove()", marks([[1, 'h3, strong, p', '所得金額'], [2, 'label', '確定申告を e-Tax'], [3, 'button', '1 ページ'], [4, 'button', '控え（PDF）', 'left']])],
  ['sole-income', sole('income'), bare, wait(1200), "{ const h = [...document.querySelectorAll('h3')].find((x) => x.textContent === '申告書の欄'); (h.closest('section') ?? h.parentElement).style.display = 'none'; }", marks([[1, 'h3', '期限'], [2, 'h3', '所得税の確定申告'], [3, 'button', 'e-Tax に読み込むファイル'], [4, 'h3', 'あなたのこと'], [5, 'button, label', '源泉徴収票・証明書', 'top']])],
  ['sole-sheet', sole('income'), bare, wait(1200), "click('第一表　税金の計算')", wait(500), part('申告書の欄'), "document.querySelectorAll('.bk-closing > .row, .row').forEach((x) => { if (!x.closest('section')) x.style.display = 'none'; })", marks([[1, '.bk-step', '第一表　税金'], [2, 'tbody tr:nth-child(2)']])],
]);
await scene(async () => ({ answer: await soleShop({}, true), now: NOW_FILING }), [
  ['sole-rentals', sole('rentals'), bare, wait(800), "{ const e = document.querySelector('.exp-bar select'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, '2026'); e.dispatchEvent(new Event('change', { bubbles: true })); }", wait(800), "document.querySelector('[data-shot] .exp-review > .exp-form:last-of-type')?.remove()", marks([[1, 'button, label', '契約書を読み込む', 'top'], [2, '.bk-checks li', 'みどり荘 佐藤 花子'], [3, 'h3', '不動産の分か'], [4, '.exp-name', 'みどり荘'], [5, 'p', '収入 2,382,000']])],
]);
await scene(async () => ({ answer: await soleShop({}, false, 9), now: NOW_MIDYEAR }), [
  ['sole-company', sole('forecast'), bare, wait(1500), "[...document.querySelectorAll('summary')].find((x) => x.textContent === '法人にしたら').click()", wait(900), "{ const d = document.querySelector('.bk-company'); for (const x of d.parentElement.children) if (x !== d) x.style.display = 'none'; }", wait(300),
    marks([[1, '.bk-cash-lead'], [2, 'th', '社長の給与（1 か月）'], [3, 'th', '手元に残るお金の差'], [4, '.bk-cash-figure'], [5, 'summary', '比べの前提'], [6, 'strong', '計算に入っていないもの']])],
  ['sole-forecast', sole('forecast'), bare, wait(1500), keep('.exp-item:has(.bk-measure)', "/^(経営セーフティ共済|ふるさと納税)/.test(x.textContent)"), marks([[1, 'table'], [2, 'summary', 'これから納める日と額'], [3, 'button, label', '国民健康保険の納付通知書'], [4, '.bk-measure'], [5, '.bk-measure label', '使う', 'after'], [6, 'input[placeholder*="医療費"]']])],
]);
await scene(async () => ({ answer: await soleShop({ housing: MIHON_HOME }), now: NOW_FILING }), [
  ['sole-housing', sole('income'), bare, wait(1200), openStep('住宅ローン'), wait(500), part('あなたのこと'), "document.querySelectorAll('.bk-step').forEach((x) => { if (!x.textContent.includes('住宅ローン')) (x.closest('li') ?? x.parentElement).style.display = 'none'; })", "document.querySelectorAll('.bk-closing > .row, .row').forEach((x) => { if (!x.closest('section')) x.style.display = 'none'; })", marks([[1, 'label', '住み始めた日'], [2, 'legend', '家'], [3, 'label', '2026 年の年末の残高', 'top']])],
]);
