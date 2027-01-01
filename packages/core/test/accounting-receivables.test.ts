/**
 * @file 入金のつなぎ方の単体テスト（仕様書 第58.31.9節）。まとめた振込・差し引かれた手数料・一部の入金・いくつも当てはまるもの・カナの名前の覚え・消費税の扱い。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BK_ACCOUNTS } from '@m2office/shared';
import { feeLines, matchBank, type OpenItem } from '../src/accounting/posting.js';
import { bankOf, brief, invoice, live, ok, put, setup, who } from './accounting-setup.js';

const open = (ref: string, amount: number, party = '株式会社アルファ'): OpenItem => ({ ref, accountId: amount > 0 ? 'receivable' : 'payable', amount, party, date: '2026-11-01' });
const from = (amount: number, description = 'カ)アルフア') => ({ amount, description });
const refs = (m: ReturnType<typeof matchBank>) => (m.kind === 'matched' ? m.items.map((i) => i.ref).sort() : m.kind);

test('まとめた振込: 同じ相手の請求書の合計と合い、組み合わせが 1 つだけならつなぐ。いくつもあれば、つながずにわけを返す', () => {
  const list = [open('invoice:a', 110_000), open('invoice:b', 55_000), open('invoice:c', 33_000), open('invoice:x', 88_000, '株式会社ベータ')];
  assert.deepEqual(refs(matchBank(from(165_000), list)), ['invoice:a', 'invoice:b']);
  assert.deepEqual(refs(matchBank(from(198_000), list)), ['invoice:a', 'invoice:b', 'invoice:c']);
  // 110,000 + 88,000 は、ほかの相手の請求書なので数えない
  const many = matchBank(from(100_000), [open('invoice:a', 30_000), open('invoice:b', 70_000), open('invoice:c', 40_000), open('invoice:d', 60_000)]);
  assert.ok(many.kind === 'none' && many.why?.includes('いくつもある'), JSON.stringify(many));
  // 毎月同じ額の請求書は、どれを選んでも合計が同じなので、古いものから消し込む
  const same = [{ ...open('invoice:a', 50_000), date: '2026-11-01' }, { ...open('invoice:b', 50_000), date: '2026-09-01' }, { ...open('invoice:c', 50_000), date: '2026-10-01' }];
  assert.deepEqual(refs(matchBank(from(100_000), same)), ['invoice:b', 'invoice:c']);
  assert.deepEqual(refs(matchBank(from(50_000), same)), ['invoice:b']);
  assert.deepEqual(refs(matchBank(from(99_560), same)), ['invoice:b', 'invoice:c'], '手数料を引かれても同じ');
  // 受け取った請求書も、まとめて払ったものを結ぶ
  assert.deepEqual(refs(matchBank(from(-77_000), [open('voucher:1', -44_000), open('voucher:2', -33_000), open('voucher:3', -5_000)])), ['voucher:1', 'voucher:2']);
});

test('差し引かれた手数料: 1,000 円までの差で、当てはまるものが 1 つだけのときに当てる。それより大きい差は一部の入金として残りを追う', () => {
  const one = matchBank(from(109_340), [open('invoice:a', 110_000), open('invoice:b', 55_000)]);
  assert.ok(one.kind === 'matched' && one.fee === 660 && one.items.length === 1);
  const both = matchBank(from(164_340), [open('invoice:a', 110_000), open('invoice:b', 55_000)]);
  assert.ok(both.kind === 'matched' && both.fee === 660 && both.items.length === 2, 'まとめた振込からも引かれる');
  const two = matchBank(from(109_340), [open('invoice:a', 110_000), open('invoice:b', 109_900)]);
  assert.ok(two.kind === 'none' && !!two.why, '2 つとも当てはまれば、つながない');
  const part = matchBank(from(50_000), [open('invoice:a', 110_000)]);
  assert.ok(part.kind === 'matched' && part.part && /残り 60,000 円/.test(part.reason));
  assert.equal(matchBank(from(50_000), [open('invoice:a', 110_000), open('invoice:b', 55_000)]).kind, 'none', 'どちらの一部か分からない');
  assert.equal(matchBank(from(120_000), [open('invoice:a', 110_000)]).kind, 'none', '多い入金は、つながない');
  // 請求書が多くても、決まった回数で終わる
  const start = Date.now();
  const lots = Array.from({ length: 60 }, (_, i) => open(`invoice:${i}`, 10_000 + i * 7));
  assert.equal(matchBank(from(333_333), lots).kind, 'none');
  assert.ok(Date.now() - start < 3_000, `${Date.now() - start} ミリ秒`);
});

test('名前の合う相手がいなければ、合計や手数料の合うものも AI に読みで選ばせる。前につないだカナの名前は覚えている', () => {
  const list = [open('invoice:a', 110_000, '見本商事株式会社'), open('invoice:b', 55_000, '見本商事株式会社')];
  const kana = { amount: 165_000, description: 'カ)ミホンシヨウジ' };
  const ask = matchBank(kana, list);
  assert.ok(ask.kind === 'candidates' && ask.options.length === 1 && ask.options[0]!.items.length === 2);
  assert.deepEqual(refs(matchBank(kana, list, { names: new Map([['見本商事', new Set(['ミホンシヨウジ'])]]) })), ['invoice:a', 'invoice:b']);
  // 一部の入金は、名前の合わない相手には当てない
  assert.equal(matchBank({ amount: 20_000, description: 'カ)ミホンシヨウジ' }, list).kind, 'none');
});

test('手数料の行は支払手数料で、消費税はもとの売上の税率の「対価の返還」にする', () => {
  const both = feeLines('fee', 660, [{ rate: 10, amount: 110_000 }, { rate: 8, amount: 55_000 }], true, 10);
  assert.deepEqual(both.map((l) => [l.side, l.accountId, l.amount, l.tax.kind, l.tax.rate, l.taxAmount]), [['debit', 'fee', 440, 'sales', 10, 40], ['debit', 'fee', 220, 'sales', 8, 16]]);
  assert.deepEqual(feeLines('fee', 440, [], true, 10).map((l) => [l.tax.kind, l.tax.rate]), [['sales', 10]]);
  assert.deepEqual(feeLines('fee', 440, [{ rate: 0, amount: 50_000 }], true, 10).map((l) => l.tax.kind), ['none'], '消費税のかからない売上なら、返還にも付けない');
  assert.deepEqual(feeLines('fee', 440, [{ rate: 10, amount: 1 }], false, 10).map((l) => l.tax.kind), ['none'], '免税の会社');
  assert.equal(feeLines('fee', 441, [{ rate: 10, amount: 1 }, { rate: 8, amount: 1 }, { rate: 0, amount: 1 }], true, 10).reduce((n, l) => n + l.amount, 0), 441);
});

test('消費税の集計では、差し引かれた手数料を返還の欄に入れ、仕入れには数えない', async () => {
  const { consumptionFromBooks } = await import('../src/accounting/returns/books.js');
  const entry = (lines: object[]) => ({ id: 'e', no: 1, date: '2026-11-20', party: 'アルファ', memo: '', source: 'bank', lines }) as never;
  const sales = { side: 'credit', accountId: 'sales', amount: 1_100_000, tax: { kind: 'sales', rate: 10, deduct: 0, verified: true }, taxAmount: 100_000, ref: '' };
  const books = consumptionFromBooks({
    settings: { taxpayer: 'taxable', taxRule: 'general' }, months: 12, baseSales: null, accounts: DEFAULT_BK_ACCOUNTS,
    entries: [entry([sales]), entry(feeLines('fee', 660, [{ rate: 10, amount: 1 }], true, 10))], from: '2026-04', to: '2027-03', answers: { simpleRate: 80, simpleKinds: {}, interimConsumption: null },
  });
  assert.deepEqual([books.input.sales.b, books.input.returns.b, books.input.purchases.b], [1_100_000, 660, 0]);
});

test('帳簿: まとめた振込・手数料・一部の入金をつなぎ、差のあるものは確認待ちに出す。残りは次の入金で消し込む', async () => {
  const s = setup({ guess: () => ({ account: null }) });
  const tax = (base: number) => ({ taxLines: [{ rate: 10, base, tax: base / 10 }], subtotal: base, total: base * 1.1 });
  s.docs.push(invoice('a'), invoice('b', { number: 'I-b', ...tax(50_000) } as never), invoice('c', { party: { ...invoice('c').party, name: '株式会社ベータ' } }));
  const bank = await bankOf(s);
  await put(s, bank.id, [['2026/11/20', 'カ)アルフア', '', '164340', '164340'], ['2026/11/21', 'カ)ベータ', '', '40000', '204340']]);
  const at = async (day: string) => (await live(s)).find((e) => e.date === day)!;
  assert.match(brief(await at('2026-11-20')), /near \+bank:164340 -receivable:(110000|55000) -receivable:(55000|110000) \+fee:660$/);
  assert.equal(brief(await at('2026-11-21')), '2026-11-21 near +bank:40000 -receivable:40000');
  const waiting = ok(await s.service.entries(who('acc'), { toReview: { large: 300_000 } })).entries;
  assert.deepEqual(waiting.map((e) => e.date).sort(), ['2026-11-20', '2026-11-21']);
  assert.deepEqual(ok(await s.service.openItems(who('acc'))).items.map((i) => [i.ref, i.amount]), [['invoice:c', 70_000]]);
  // 行をそのまま直しても、手数料の行は「対価の返還」のまま
  const e = await at('2026-11-20');
  const r = ok(await s.service.update(who('acc'), e.id, { lines: e.lines.map((l) => ({ side: l.side, accountId: l.accountId, amount: l.amount, ref: l.ref, tax: l.tax.kind === 'none' ? 'none' : 'standard' })) })).entry;
  assert.equal(r.lines.find((l) => l.accountId === 'fee')!.tax.kind, 'sales');
  await put(s, bank.id, [['2026/11/28', 'カ)ベータ', '', '70000', '274340']]);
  assert.equal(brief(await at('2026-11-28')), '2026-11-28 record +bank:70000 -receivable:70000');
  assert.equal(ok(await s.service.openItems(who('acc'))).items.length, 0);
});

test('帳簿: 担当がつないだカナの名前を覚え、次の月は AI に聞かずにつなぐ', async () => {
  const s = setup({ guess: () => ({ account: null }) });
  const party = { ...invoice('x').party, name: '見本商事株式会社' };
  s.docs.push(invoice('a', { party }), invoice('b', { party, issuedOn: '2026-11-25', taxLines: [{ rate: 10, base: 200_000, tax: 20_000 }], subtotal: 200_000, total: 220_000 } as never));
  const bank = await bankOf(s);
  await put(s, bank.id, [['2026/11/20', 'カ)ミホンシヨウジ', '', '110000', '110000']]);
  const e = (await live(s)).find((x) => x.date === '2026-11-20')!;
  assert.equal(e.decided, 'unknown');
  ok(await s.service.update(who('acc'), e.id, { refs: ['invoice:a'] }));
  await put(s, bank.id, [['2026/11/30', 'カ)ミホンシヨウジ', '', '220000', '330000']]);
  assert.equal(brief((await live(s)).find((x) => x.date === '2026-11-30')!), '2026-11-30 record +bank:220000 -receivable:220000');
});
