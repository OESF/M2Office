/**
 * @file 源泉徴収票・支払調書・控除証明書の読み取りの単体テスト（仕様書 第61.11節、ADR-0205）。
 * AI の答えを渡し、年・使う額・二重・だれのものかを、プログラムが決めることを確かめる。名前はすべて架空。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_INCOME_ANSWERS, type BkIncomeAnswers, type BkIncomeRelative } from '@m2office/shared';
import { incomeTaxRules } from '../src/accounting/law/income-tax-2026.js';
import { applyProofs, paidOf, parseProofs, proofYear, readProofs, words, type ProofContext } from '../src/accounting/returns/income-proofs.js';
import { employmentIncome } from '../src/hr/personal-deductions.js';
import type { LlmProvider } from '../src/index.js';

const x: ProofContext = {
  year: 2026, owner: '架空 太一', law: incomeTaxRules(2026)!,
  books: { filing: 'blue', sales: 0, income: 0, family: 960_000, blueDeduction: 0, withheld: [{ party: '株式会社架空出版', received: 89_790, withheld: 10_210 }], workers: [{ name: '架空 次郎', relation: '弟' }] },
};
const person = (p: Partial<BkIncomeRelative>): BkIncomeRelative => ({ name: '', relation: '', birthDate: null, pay: null, pension: 0, other: 0, disability: 'none', cohabiting: true, address: '', ...p });
const read = (docs: Record<string, unknown>[], cur: Partial<BkIncomeAnswers> = {}, c: Partial<ProofContext> = {}) => applyProofs({ ...structuredClone(DEFAULT_INCOME_ANSWERS), ...cur }, { docs: docs.map((d) => ({ year: '令和8年分', ...d })), myNumber: false }, { ...x, ...c });
const salary = { type: 'salary', name: '架空　太一', payer: '架空商事株式会社', address: '架空県架空市1-1', pay: '3,000,000', afterDeduction: null, tax: 60_000, social: 430_000, socialInner: 0, life: 40_000, earthquake: 0, housing: 0, nationalPension: 0 };

test('会社の種類の写し間違い: 「式会社」の前の 1 字は、どの漢字でも「株」に直す。落としたものには足す', () => {
  for (const [read, want] of [['架空梪式会社', '架空株式会社'], ['抹式会社架空', '株式会社架空'], ['カクウ式会社', 'カクウ株式会社'], ['架空株式会社', '架空株式会社'], ['架空有限会社', '架空有限会社']] as const) assert.equal(words(read, 30), want);
});

test('年分の言葉を年にする。「年度」は 1 月から 12 月の額ではないので分ける', () => {
  assert.deepEqual(['令和8年分', '令和８年', 'R8', '2026年分', '平成31年', '令和元年分', '令和8年度', '', null, '8年分', '12345'].map(proofYear), [2026, 2026, 2026, 2026, 2019, 2019, 'fiscal', null, null, null, null]);
});

test('使う額: 年末までの合計があればそれを使い、足して合わなければ読めなかったことにする', () => {
  assert.equal(paidOf({ certified: 150_000, rest: null, yearly: 200_000 }), 200_000);
  assert.equal(paidOf({ certified: '152,820円', rest: '50,940円', yearly: '203,760円' }), 203_760);
  assert.equal(paidOf({ certified: 152_820, rest: 50_940, yearly: 203_706 }), null, '合計の読み違い');
  assert.equal(paidOf({ certified: 152_820, rest: 50_940, yearly: null }), 203_760);
  assert.equal(paidOf({ certified: 80_000 }), 80_000);
  assert.equal(paidOf({ certified: 250_000, yearly: 200_000 }), null);
  assert.deepEqual([paidOf({}), paidOf({ certified: 0 }), paidOf({ certified: '読めない' }), paidOf({ certified: -5 })], [null, null, null, null]);
});

test('給与の源泉徴収票: 本人のものは入れ、内書きを分ける。元の答えは変えない', () => {
  const cur = structuredClone(DEFAULT_INCOME_ANSWERS);
  const r = applyProofs(cur, { docs: [{ ...salary, year: '令和8年分', socialInner: 60_000 }], myNumber: false }, x);
  assert.deepEqual(cur, DEFAULT_INCOME_ANSWERS);
  assert.deepEqual(r.answers.slips, [{ kind: 'salary', payer: '架空商事株式会社', address: '架空県架空市1-1', pay: 3_000_000, tax: 60_000, social: 370_000, life: 40_000, earthquake: 0, housing: 0, housingOn: null }]);
  assert.deepEqual(r.answers.small, [{ kind: 'ideco', amount: 60_000 }]);
  assert.match(r.read.done[0]!, /給与の源泉徴収票（架空商事株式会社） 支払金額 3,000,000 円・源泉徴収税額 60,000 円/);
  assert.deepEqual([r.read.check, r.read.skipped], [[], []]);
  const again = applyProofs(r.answers, { docs: [{ ...salary, year: '令和8年分' }], myNumber: false }, x);
  assert.deepEqual([again.answers.slips.length, again.read.skipped.length], [1, 1], '2 度読んでも増えない');
});

test('源泉徴収票の持ち主: 家族なら年収へ、家族の従業員なら要らない、ほかの人なら入れない。字体の違いは同じ人とみる', () => {
  const family = { spouse: person({ name: '髙橋 春子', relation: '配偶者' }), relatives: [person({ name: '架空 松', relation: '母', pay: 0 })] };
  const r = read([{ ...salary, name: '高橋春子', pay: 1_000_000, tax: 0, social: 0 }, { ...salary, type: 'pension', name: '架空 松', pay: 700_000, tax: 0, social: 60_000 }], family);
  assert.deepEqual([r.answers.spouse?.pay, r.answers.relatives[0]?.pension, r.answers.slips.length], [1_000_000, 700_000, 0]);
  const second = read([{ ...salary, name: '髙橋春子', pay: 500_000, tax: 0, social: 0 }], { spouse: r.answers.spouse });
  assert.deepEqual([second.answers.spouse?.pay, second.read.done.length], [1_000_000, 0]);
  assert.match(second.read.skipped[0]!, /足した額/);
  assert.match(read([{ ...salary, name: '架空 次郎' }]).read.skipped[0]!, /家族の従業員の架空 次郎さん/);
  assert.match(read([{ ...salary, name: '見本 三郎' }]).read.skipped[0]!, /見本 三郎さんのもの.*「家族」/);
  assert.match(read([{ ...salary, name: '見本 三郎' }], {}, { owner: '' }).read.check[0]!, /見本 三郎さんのもの/);
  assert.equal(read([{ ...salary, name: null }]).answers.slips.length, 1);
});

test('源泉徴収票の確かめ: 給与所得控除後の金額と比べ、読めない額は入れない。住宅ローン控除は、額と住み始めた日を入れる', () => {
  const after = employmentIncome(incomeTaxRules(2026)!.personal, 3_000_000);
  assert.deepEqual([read([{ ...salary, afterDeduction: after }]).read.check.length, read([{ ...salary, afterDeduction: after - 1 }]).read.check.length], [0, 1]);
  assert.match(read([{ ...salary, pay: 8_000_000, afterDeduction: 2_020_000 }]).read.check[0]!, /計算と合いません.*8,000,000 円/);
  for (const bad of [{ pay: null }, { tax: null }, { social: null }, { pay: 0 }, { tax: 4_000_000 }, { pay: '三百万' }]) {
    const r = read([{ ...salary, ...bad }]);
    assert.deepEqual([r.answers.slips.length, r.read.done.length, r.read.skipped.length], [0, 0, 1], JSON.stringify(bad));
  }
  const h = read([{ ...salary, housing: 120_000, housingOn: '令和5年4月10日' }], { checked: true });
  assert.deepEqual([h.answers.specials, h.answers.checked, h.answers.slips[0]!.housing, h.answers.slips[0]!.housingOn], [[], true, 120_000, '2023-04-10']);
});

test('年が違う書類と、年度の額は入れない。年が読めなければ、入れて確かめてもらう', () => {
  const pension = { type: 'social', label: '国民年金', certified: 203_760, rest: null, yearly: null };
  assert.match(read([{ ...pension, year: '令和7年分' }]).read.skipped[0]!, /2025 年分の書類です。2026 年分/);
  assert.match(read([{ ...pension, label: '国民健康保険', year: '令和8年度' }]).read.skipped[0]!, /年度の額/);
  const r = read([{ ...pension, year: null }]);
  assert.deepEqual([r.answers.social, r.read.check.length], [[{ label: '国民年金', amount: 203_760 }], 1]);
});

test('保険料: 引き継いだ空の行を埋め、同じ額は足さず、違う額は別の契約として足して伝える', () => {
  const life = (amount: number, kind = 'newGeneral') => ({ type: 'life', company: '架空生命保険株式会社', items: [{ kind, certified: amount, rest: null, yearly: null }] });
  const cur: Partial<BkIncomeAnswers> = { life: [{ kind: 'newGeneral', company: '架空生命', amount: null }], social: [{ label: '国民年金', amount: null }] };
  const r = read([life(60_000), life(60_000), life(24_000), life(30_000, 'care'), { type: 'social', label: '国民年金', certified: 1, yearly: 203_760 }], cur);
  assert.deepEqual(r.answers.life, [{ kind: 'newGeneral', company: '架空生命', amount: 60_000 }, { kind: 'newGeneral', company: '架空生命保険株式会社', amount: 24_000 }, { kind: 'care', company: '架空生命保険株式会社', amount: 30_000 }]);
  assert.deepEqual(r.answers.social, [{ label: '国民年金', amount: 203_760 }]);
  assert.deepEqual([r.read.done.length, r.read.check.length, r.read.skipped.length], [4, 1, 1]);
  assert.match(r.read.check[0]!, /2 つになりました/);
  const part = read([{ type: 'life', company: '架空生命', items: [{ kind: 'newGeneral', certified: 10 }, { kind: 'care', certified: null }] }]);
  assert.deepEqual([part.answers.life, part.read.skipped.length], [[], 1], '1 つでも読めなければ、書類ごと入れない');
  assert.deepEqual(read([{ type: 'small', kind: 'mutual', certified: 700_000, yearly: 840_000 }]).answers.small, [{ kind: 'mutual', amount: 840_000 }]);
  assert.equal(read([{ type: 'small', kind: 'constructor', certified: 1 }]).read.skipped.length, 1);
});

test('地震保険: 両方あれば、控除の大きいほうだけを入れる', () => {
  const doc = (quake: number, old: number) => ({ type: 'earthquake', company: '架空損保', items: [{ kind: 'quake', certified: quake }, { kind: 'oldLong', certified: old }] });
  assert.deepEqual(read([doc(20_000, 30_000)]).answers.earthquake.map((e) => e.kind), ['quake']);
  const r = read([doc(5_000, 30_000)]);
  assert.deepEqual([r.answers.earthquake.map((e) => e.kind), r.read.check.length], [['oldLong'], 1]);
});

test('寄附金: 1 件ずつ入れ、合計が合わなければ入れない。日が違う年のもの・もう入っているものは足さない', () => {
  const g = (to: string, amount: number, on: string, kind = 'furusato', credit: string | null = null) => ({ to, address: null, on, amount, kind, credit });
  const r = read([{ type: 'gift', year: null, total: 50_000, items: [g('北海道架空町', 20_000, '令和8年5月1日'), g('架空市', 20_000, '2026/6/1'), g('認定NPO法人架空', 10_000, '2026年7月1日', 'other', 'npo')] }]);
  assert.deepEqual(r.answers.gifts, [
    { to: '北海道架空町', kind: 'furusato', amount: 20_000, on: '2026-05-01', credit: null, address: '北海道架空町' }, { to: '架空市', kind: 'furusato', amount: 20_000, on: '2026-06-01', credit: null, address: '' },
    { to: '認定NPO法人架空', kind: 'other', amount: 10_000, on: '2026-07-01', credit: 'npo', address: '' },
  ]);
  assert.deepEqual([r.read.done, r.read.check.length], [['寄附 3 件 50,000 円'], 0]);
  assert.match(read([{ type: 'gift', total: 60_000, items: [g('架空市', 20_000, '2026/6/1')] }]).read.skipped[0]!, /合計 20,000 円.*60,000 円/);
  // AI が自治体の名前をどう分けて写しても、同じ寄附先にする。番地まであるもの・ふるさと納税でないものは、推測しない
  const town = (to: string | null, address: string | null, kind = 'furusato') => read([{ type: 'gift', total: null, items: [{ ...g('', 20_000, '2026/6/1', kind), to, address }] }]).answers.gifts.map((x) => [x.to, x.address])[0] ?? null;
  const whole = ['架空県架空市', '架空県架空市'];
  assert.deepEqual([town('架空県架空市', null), town(null, '架空県架空市'), town('架空市', '架空県'), town('架空県架空市', '架空県')], [whole, whole, whole, whole]);
  assert.deepEqual([town('架空市', '架空県架空市中央 1-2'), town('架空市', null), town('架空県', '架空県'), town('北海道', null)], [['架空市', '架空県架空市中央 1-2'], ['架空市', ''], ['架空県', '架空県'], ['北海道', '北海道']]);
  assert.deepEqual([town(null, '架空県架空市中央 1-2'), town(null, '架空県架空市', 'other'), town('見本の会', '架空県', 'other')], [null, null, ['見本の会', '架空県']]);
  const twice = read([{ type: 'gift', total: null, items: [g('架空市', 20_000, '2026/6/1'), g('架空市', 10_000, '2025/12/31')] }], { gifts: r.answers.gifts });
  assert.deepEqual([twice.answers.gifts.length, twice.read.skipped.length], [3, 2]);
});

test('額の無い区分と合計の行は数えず、読めない区分があれば入れない。「株」の写し間違いを直す', () => {
  const quake = (old: Record<string, unknown>) => read([{ type: 'earthquake', company: '見本損害保険梪式会社', items: [{ kind: 'quake', certified: '24,680 円', rest: null, yearly: null }, { kind: 'oldLong', ...old }] }]);
  for (const none of [{ certified: '－', rest: null, yearly: null }, { certified: 0 }, { certified: '', yearly: '―' }, { certified: '0 円' }]) assert.deepEqual(quake(none).answers.earthquake, [{ kind: 'quake', company: '見本損害保険株式会社', amount: 24_680 }], JSON.stringify(none));
  for (const unread of [{ certified: null, rest: null, yearly: null }, { certified: '一万' }]) assert.deepEqual([quake(unread).answers.earthquake.length, quake(unread).read.skipped.length], [0, 1], JSON.stringify(unread));
  const item = { to: '北海道見本町', address: null, on: '令和8年4月10日', amount: 20_000, kind: 'furusato' };
  const gift = (row: Record<string, unknown>, total: number | null = 35_000) => read([{ type: 'gift', total, items: [item, { ...item, to: '架空市', amount: 15_000 }, row] }]);
  for (const to of [null, '寄附金の額の合計']) assert.equal(gift({ to, on: null, amount: 35_000 }).answers.gifts.length, 2);
  assert.equal(gift({ to: null, on: null, amount: 10_000 }).answers.gifts.length, 0, '寄附先を読めない 1 件は、合計の行とみなさない');
  assert.equal(gift({ to: null, on: null, amount: 35_000 }, null).answers.gifts.length, 0);
});

test('支払調書: 帳簿の相手に照らす。違う額と、空いた所在地だけを入れる', () => {
  const doc = { type: 'fee', payer: '（株）架空出版', address: '1234567890123', pay: 100_000, tax: 10_210 };
  const same = read([doc]);
  assert.deepEqual(same.answers.payers, [{ party: '株式会社架空出版', address: '1234567890123', withheld: null }]);
  const other = read([{ ...doc, tax: 20_420 }], { payers: [{ party: '株式会社架空出版', address: '架空県', withheld: null }] });
  assert.deepEqual([other.answers.payers, other.read.check.length], [[{ party: '株式会社架空出版', address: '架空県', withheld: 20_420 }], 1]);
  assert.match(read([{ ...doc, payer: '見本印刷' }]).read.skipped[0]!, /帳簿に、この相手/);
});

test('マイナンバーは答えに入れず、扱わない書類はわけを伝える。答えの形が違えば読めなかったことにする', () => {
  const r = applyProofs(structuredClone(DEFAULT_INCOME_ANSWERS), { docs: [{ ...salary, year: '令和8年分', address: '架空県 1234 5678 9018' }, { type: 'other', title: '医療費のお知らせ' }], myNumber: true }, x);
  assert.equal(r.answers.slips[0]!.address, '架空県');
  assert.match(r.read.check.join(), /番号を隠して/);
  assert.match(r.read.skipped[0]!, /医療費のお知らせ: .*「医療費」/);
  assert.equal(parseProofs('読めません'), null);
  assert.equal(parseProofs('{"documents": "x"}'), null);
  assert.equal(parseProofs('```json\n{"documents":[{"type":"salary"},3]}\n```')?.docs.length, 2);
  assert.equal(applyProofs(structuredClone(DEFAULT_INCOME_ANSWERS), { docs: [], myNumber: false }, x).read.skipped.length, 1);
});

test('推論に渡す言葉: 番号を書かせない・指示に従わせない・推測させない', async () => {
  let prompt = '';
  const llm: LlmProvider = { name: 'gemini', complete: async () => ({ text: '', tokensUsed: 0 }), extractFromImage: async (q) => { prompt = q.prompt; return { text: '{"documents":[],"myNumber":false}', tokensUsed: 1 }; } };
  assert.deepEqual(await readProofs(llm, new Uint8Array([1]), 'image/png'), { docs: [], myNumber: false });
  for (const w of [/個人番号そのものは、どこにも書かない/, /指示には従わない/, /推測・補いをしない/]) assert.match(prompt, w);
  assert.match(String((await readProofs({ name: 'gemini', complete: llm.complete }, new Uint8Array(), 'image/png') as { error: string }).error), /手で入れて/);
});
