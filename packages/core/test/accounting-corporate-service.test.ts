/**
 * @file 法人税の申告の処理（仕様書 第58.19.3節）の単体テスト。帳簿と決算から申告書を作り、決算の「法人税など」と申告書の所得と税額が 1 円も違わないこと、次の年度への引き継ぎ、決算書の CSV を確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CORP_ANSWERS, bkShiftMonth, type BkCorpView } from '@m2office/shared';
import { mergeCorp } from '../src/accounting/returns/corporate-service.js';
import { etaxName } from '../src/accounting/returns/statements-csv.js';
import { ANSWERS, FILER, NONE, OPENING, TO, company, ok } from './accounting-company.js';

test('法人税の申告: 帳簿と答えから申告書を作り、決算と同じ所得になる。出すと、次の年度に続きの額を引き継ぐ', async () => {
  const c = await company();
  const r = c.service.corporate;
  assert.ok('error' in await r.view({ tenantId: 't1', userId: 'ceo' }), '帳簿を見られる人でも、申告は見られない');
  await c.add('2025-11-28', 'corporate-tax-payable', 200_000);
  await c.add('2026-05-29', 'corporate-tax', 350_000, { party: '税務署' });
  await c.add('2026-06-10', 'donation', 100_000, { party: '日本赤十字社', memo: '災害の支援' });
  await c.add('2026-07-10', 'entertainment', 300_000);
  await c.add('2026-08-10', 'interest-income', 84_685, { direction: 'in' });
  await c.add('2026-08-10', 'corporate-tax', 15_315);
  let v = await c.view();
  assert.equal(v.due, '2026-11-30');
  assert.deepEqual(v.answers.donations.map((x) => [x.to, x.amount, x.kind]), [['日本赤十字社', 100_000, 'other']], '寄附は帳簿から入る');
  assert.equal(v.stop, '');
  assert.ok(v.todo.some((x) => x.includes('青色申告')) && v.total, '残りがあっても、いまの答えで計算した額は見せる');
  assert.ok('error' in await r.download(c.me, TO, 'xtx') && 'error' in await r.download(c.me, TO, 'csv'));

  ok(await c.service.returns.saveFiler(c.me, FILER));
  ok(await c.service.closing.answer(c.me, TO, { interimCorporate: { amount: 350_000, accountId: 'corporate-tax' } }));
  await c.answer({ ...ANSWERS, opening: OPENING, interim: { national: 150_000, local: 15_000, defense: 0, prefecture: 20_000, city: 45_000, business: 120_000 }, withheld: { income: 100_000, tax: 15_315 },
    donations: [{ on: '2026-06-10', to: '日本赤十字社', address: '東京都港区', purpose: '災害の支援', kind: 'public', amount: 100_000 }] });
  await c.finish();
  const { v: done, income } = await c.settle();
  // 30,000,000 − 12,000,000 − 100,000 − 300,000 ＋ 利息 100,000（手取りで記帳したので 84,685 ＋ 15,315）− 前の年度と中間の事業税 160,000。寄附は限度の中
  assert.equal(income, 17_540_000 - 15_315);
  assert.equal(done.total!.corporate, Math.floor((8_000_000 * 0.15 + 9_524_000 * 0.232 - 15_315) / 100) * 100 - 150_000);

  const file = ok(await r.download(c.me, TO, 'xtx'));
  assert.match(file.notes.join(), /内訳明細書/, 'ほかに要る書類を伝える');
  const xml = new TextDecoder().decode(file.bytes);
  for (const x of ['<RHO0012 VR="26.0.2" id="RHO0012">', '<HOA112 VR="7.0" id="HOA112-1"', '<HOA420 VR="25.0"', '<HOE099 VR="14.0"', '<JIGYO_NENDO_FROM ID="JIGYO_NENDO_FROM"><gen:era>5</gen:era><gen:yy>7</gen:yy><gen:mm>10</gen:mm>', '<SHINKOKU_KBN ID="SHINKOKU_KBN"><kubun_CD>30</kubun_CD>']) assert.ok(xml.includes(x), x);
  assert.ok(!xml.includes('Signature') && !xml.includes('<KZB'), '署名は付けない。2026 年 3 月までに始まった年度は、防衛特別法人税の欄を空ける');
  assert.equal(new TextDecoder().decode(ok(await r.download(c.me, TO, 'pdf')).bytes.slice(0, 5)), '%PDF-');

  assert.ok('error' in await r.file(c.me, TO, '2026-09-30'));
  v = ok(await r.file(c.me, TO, '2026-11-25')).return;
  assert.equal(v.changed, false);
  assert.ok(!JSON.stringify(c.audits).includes('千代田2-2'), '操作の記録に、株主の住所を残さない');
  const next = bkShiftMonth(TO, 12);
  c.clock.now = '2027-11-01T01:00:00Z';
  const after = await c.view(next);
  assert.equal(after.carried, true);
  assert.match(after.stop, /様式/, '次の年度の様式は、まだ無い');
  const payable = -(await c.store.monthTotals('t1', '2026-09-30')).filter((t) => t.accountId === 'corporate-tax-payable').reduce((n, t) => n + (t.side === 'debit' ? t.amount : -t.amount), 0);
  assert.equal(Object.values(after.answers.opening!.unpaid).reduce((n, x) => n + x, 0), payable, '引き継ぐ未納の税金が、未払法人税等の残りと同じ');
  assert.deepEqual([after.answers.shareholders.length, after.answers.industry, after.answers.checked], [1, '49', false], '変わりにくい答えは引き継ぎ、当てはまるものは毎年確かめる');
});

test('法人税の申告: 赤字で中間の税金が戻る年度と、前の年度の税金を費用にした会社', async () => {
  const c = await company({ sales: 10_000_000 });
  ok(await c.service.returns.saveFiler(c.me, FILER));
  await c.add('2025-11-28', 'corporate-tax-payable', 200_000);
  await c.add('2026-05-29', 'suspense-paid', 350_000);
  ok(await c.service.closing.answer(c.me, TO, { interimCorporate: { amount: 350_000, accountId: 'suspense-paid' } }));
  await c.answer({ ...ANSWERS, opening: OPENING, interim: { national: 150_000, local: 15_000, defense: 0, prefecture: 20_000, city: 45_000, business: 120_000 } });
  await c.finish();
  const { v, income } = await c.settle();
  assert.equal(income, -2_000_000 - 160_000);
  assert.deepEqual([v.total!.corporate, v.total!.local, v.total!.sum], [-150_000, -15_000, -165_000]);

  const d = await company({ opening: { 'corporate-tax-payable': 0, retained: 4_000_000 } });
  ok(await d.service.returns.saveFiler(d.me, FILER));
  await d.add('2025-11-28', 'corporate-tax', 200_000);
  await d.answer({ ...ANSWERS });
  await d.finish();
  assert.ok((await d.view()).todo.some((x) => x.includes('前の年度から続く')), '前の年度の税金に答えるまでは、出せない');
  await d.answer({ opening: OPENING });
  const s = await d.settle();
  assert.equal(s.income, 18_000_000 - 40_000, '事業税だけが損金になる');
});

test('法人税の申告: 欠損金・交際費・罰金・少額の資産がある会社でも、決算と申告書が同じになる', async () => {
  const c = await company({ opening: { 'corporate-tax-payable': 0, retained: 4_000_000 } });
  ok(await c.service.returns.saveFiler(c.me, FILER));
  await c.add('2026-03-10', 'entertainment', 9_500_000);
  await c.add('2026-04-10', 'taxes', 60_000, { party: '警察署', memo: '反則金' });
  ok(await c.service.closing.answer(c.me, TO, { fines: 60_000, smallDining: 200_000, carriedLoss: 3_000_000 }));
  await c.answer({ ...ANSWERS, opening: { ...OPENING, unpaid: NONE }, donations: [] });
  await c.finish();
  assert.ok((await c.view()).todo.some((x) => x.includes('年度ごとに')), '決算の答えだけでは、どの年度の欠損金か分からない');
  await c.answer({ losses: [{ from: '2023-10-01', to: '2024-09-30', amount: 2_000_000 }, { from: '2024-10-01', to: '2025-09-30', amount: 1_000_000 }] });
  const { v, income } = await c.settle();
  assert.equal(income, 18_000_000 - 9_500_000 - 60_000 + 60_000 + 1_300_000 - 3_000_000);
  assert.deepEqual(v.sheets.map((s) => s.id), ['1', '1-1', '1-2', '2', '4', '5-1', '5-2', '5-2b', '7-1', '15', 'T']);
});

test('法人税の申告: 対応していない形では、額を出さずにわけを言う', async () => {
  const stop = async (p: object, o: Parameters<typeof company>[0] = {}) => { const c = await company(o); const v = await c.answer(p); assert.deepEqual([v.total, v.sheets], [null, []]); assert.ok('error' in await c.service.corporate.download(c.me, TO, 'xtx')); return v.stop; };
  assert.match(await stop({ specials: ['group', '知らない'] }), /5 億円/);
  assert.match(await stop({ blue: false }), /青色申告/);
  assert.match(await stop({}, { opening: { capital: 200_000_000, cash: 204_000_000 } }), /1 億円/);
  assert.match(await stop({}, { opening: { capital: 0, retained: 8_800_000 } }), /資本金/);
});

test('法人税の申告: 期限を、消費税と 1 通にまとめて知らせる', async () => {
  const c = await company();
  const at = async (now: string) => { c.clock.now = now; const n = c.sent.length; await c.service.tick('t1').catch(() => undefined); return c.sent.slice(n).filter((x) => x.includes('申告')); };
  assert.deepEqual(await at('2026-11-02T01:00:00Z'), ['法人税の申告の期限は 11 月 30 日です'], '免税の会社には、法人税だけ');
  assert.deepEqual(await at('2026-11-03T01:00:00Z'), []);
  assert.equal((await at('2026-11-18T01:00:00Z')).length, 1);
});

test('決算書の CSV: 国税庁の形で、標準の科目と会社だけの科目を分けて出す', async () => {
  const c = await company();
  await c.add('2025-11-28', 'corporate-tax-payable', 200_000);
  await c.add('2026-03-10', 'fee', 22_000);
  await c.add('2026-03-11', 'donation', 5_000);
  await c.answer({ ...ANSWERS, opening: OPENING });
  await c.finish();
  ok(await c.service.closing.act(c.me, TO, 'corporate', 'post'));
  const file = ok(await c.service.corporate.download(c.me, TO, 'csv'));
  const rows = new TextDecoder('shift_jis').decode(file.bytes).replace(/"[^"]*"/g, '文').trim().split('\r\n').map((x) => x.split(','));
  assert.ok(rows.every((x) => x.length === 8 && /^[A-Za-z0-9_-]{1,20}$/.test(x[1]!)), '8 列。ID は半角 20 文字まで');
  assert.equal(new Set(rows.map((x) => x[1])).size, rows.length, 'ID は重ならない');
  assert.deepEqual(rows.slice(0, 4).map((x) => [x[0], x[1], x[4]]), [['A', 'BS', ''], ['B', 'BS-NAME', '株式会社青葉商店'], ['C1', 'BS-FROM', '2025-10-01'], ['C2', 'BS-TO', '2026-09-30']]);
  const seen = new Set<string>();
  for (const x of rows) { if (/^\d+$/.test(x[0]!) && x[0] !== '1') assert.ok(seen.has(x[3]!), `親が先にある: ${x[1]}`); seen.add(x[1]!); }
  const at = (name: string) => rows.filter((x) => x[2] === name).map((x) => Number(x[4]));
  assert.deepEqual([at('資産合計')[0], at('売上高')[0], at('当期商品仕入高')[0], at('支払手数料、販売費及び一般管理費')[0], at('寄付金、販売費及び一般管理費')[0]], [at('負債純資産合計')[0], 30_000_000, 12_000_000, 22_000, 5_000]);
  assert.deepEqual([at('当期純利益')[0], at('純資産合計')[0]], [at('当期純利益、繰越利益剰余金')[0], at('当期末残高、株主資本')[0]]);
  assert.ok(rows.filter((x) => x[5]).every((x) => x[6] === '1' && x[7]!.startsWith('http')) && rows.filter((x) => x[0] === 'A').map((x) => x[1]).join() === 'BS,PL,SS,NT');
  assert.deepEqual([etaxName('外注費', 'cogs'), etaxName('外注費', 'sga'), etaxName('ソフトウェア', 'intangible'), etaxName('車検の費用', 'sga')], ['外注費、売上原価', '外注費、販売費及び一般管理費', 'ソフトウェア', null]);
});

test('法人税の答えの受け取り: 読めない値を捨て、決まりの数までにする', () => {
  const a = mergeCorp(DEFAULT_CORP_ANSWERS, {
    blue: 'はい', industry: '00', totalShares: -5, shareholders: Array.from({ length: 30 }, () => ({ name: 'あ\n い', shares: 1.5, relation: '77' })), donations: [{ on: '2026-02-30', kind: 'x', amount: 1e20 }],
    losses: [{ from: '2025-10-01', to: '2025-09-30', amount: 5 }], adjustments: [{ label: 'a', amount: -5, sign: 'x', keep: 1 }], opening: { unpaid: { corporate: '100', 知らない: 5 }, items: [{ label: '差', amount: -300 }, { label: '', amount: 3 }] }, withheld: 'x',
  });
  assert.deepEqual([a.blue, a.industry, a.totalShares, a.shareholders.length, a.shareholders[0], a.donations[0], a.losses], [null, '', null, 13, { name: 'あ い', address: '', group: 1, relation: '90', shares: 0, company: false }, { on: '', to: '', address: '', purpose: '', kind: 'other', amount: 0 }, []]);
  assert.deepEqual([a.adjustments, a.opening, a.withheld], [[{ label: 'a', amount: 0, sign: 'add', keep: false }], { unpaid: { ...NONE, corporate: 100 }, refund: NONE, incomeTaxRefund: 0, items: [{ label: '差', amount: -300 }] }, { income: 0, tax: 0 }]);
});

test('法人税の申告: 賃上げの控除と共済を入れても、決算と申告書の所得と税額が同じになり、余りを次の年度に引き継ぐ', async () => {
  const c = await company({ opening: { 'corporate-tax-payable': 0, retained: 4_000_000 } });
  ok(await c.service.returns.saveFiler(c.me, FILER));
  await c.add('2026-03-10', 'salary', 10_000_000);
  await c.add('2026-03-11', 'officer-pay', 2_000_000);
  await c.add('2026-09-10', 'insurance', 2_400_000, { party: '共済' });
  await c.answer({ ...ANSWERS, opening: { ...OPENING, unpaid: NONE }, donations: [], wages: { use: true, now: { total: null, relatives: 1_000_000, filled: 0, kept: 0 } }, fund: { paid: 2_400_000 } });
  await c.finish();
  const before = await c.view();
  assert.deepEqual([before.books.wages, before.todo.filter((x) => /賃上げ|共済/.test(x)).length], [{ now: 10_000_000, before: 0, beforeMonths: 0 }, 3], '役員の報酬を除く。前の年度の額・条件・共済の確かめが残る');
  await c.answer({ wages: { before: { total: 5_000_000 }, checked: true }, fund: { checked: true } });
  const { v, closing } = await c.settle();
  assert.deepEqual([v.wages!.pay, v.wages!.limit, v.wages!.used], [9_000_000, 1_200_000, v.wages!.cap], '家族の分を除いた 900 万円。増えた 400 万円の 30% だが、法人税額の 20% まで');
  assert.equal(closing.tax.levies.corporate, v.total!.sum, '決算の国税と、申告書の納める額が同じ');
  assert.ok(['6-6', '6-24', '6-24f', '10-8'].every((id) => v.sheets.some((s) => s.id === id)));
  for (const format of ['xtx', 'pdf'] as const) ok(await c.service.corporate.download(c.me, TO, format));
  ok(await c.service.corporate.file(c.me, TO, '2026-11-25'));
  const next = await c.view('2027-09');
  assert.deepEqual([next.answers.wages.carried, next.answers.wages.before.relatives, next.answers.wages.use], [[{ from: '2025-10-01', to: '2026-09-30', amount: 1_200_000 - v.wages!.cap }], 1_000_000, false]);
});

test('赤字を前の年度に戻す: 条件がそろうまで止め、還付請求書を申告書と別に作り、次の年度に引き継ぐ', async () => {
  const c = await company({ sales: 10_000_000 });
  const r = c.service.corporate;
  await c.add('2025-11-28', 'corporate-tax-payable', 200_000);
  ok(await c.service.returns.saveFiler(c.me, FILER));
  await c.answer({ ...ANSWERS, opening: OPENING, donations: [], carryback: { use: true } });
  await c.finish();
  const wait = (v: BkCorpView) => v.todo.filter((x) => x.startsWith('赤字を前の年度に戻す'));
  let v = await c.view();
  assert.deepEqual([v.loss, wait(v).length, v.carryback], [2_040_000, 1, null], '売上 1,000 万円 − 仕入 1,200 万円 − 前の年度の事業税 4 万円。前の年度の額が、まだ無い');
  const before = { from: '2024-10-01', to: '2025-09-30', income: 4_000_000, tax: 590_000, withheld: 10_000, local: 61_700, defense: 0 };
  v = await c.answer({ carryback: { before: { ...before, from: '2024-09-30' } } });
  assert.equal(wait(v).length, 2, '1 年より前に始まった年度には戻せない。条件も確かめる');
  assert.ok('error' in await r.download(c.me, TO, 'refund'), '残りがあるうちは渡さない');
  await c.answer({ carryback: { before, checked: true } });
  const s = await c.settle();
  assert.deepEqual([s.v.carryback!.used, s.v.carryback!.refund, s.v.carryback!.local], [2_040_000, 306_000, 31_518]);
  assert.ok(s.v.notes.some((n) => n.includes('還付請求書')) && s.v.sheets.some((x) => x.id === 'R') && s.v.total!.sum === 0);
  const text = async (f: string) => new TextDecoder().decode(ok(await r.download(c.me, TO, f)).bytes);
  const [form, main] = [await text('refund'), await text('xtx')];
  for (const x of ['<PHO0092 VR="26.0.0" id="PHO0092">', '<HOZ092 VR="2.0" id="HOZ092-1"', '<JJB00080>2040000</JJB00080><JJB00090>2040000</JJB00090>', '<JJB00150>590000</JJB00150><JJB00170>10000</JJB00170><JJB00210>600000</JJB00210>', '<JJB00240>306000</JJB00240>', '<JJA00180 IDREF="KANPU_KINYUKIKAN"/>']) assert.ok(form.includes(x), x);
  for (const x of ['<BGB00350><BGB00360>306000</BGB00360></BGB00350>', '<BGC00270>31518</BGC00270>', '<MCB00350>2040000</MCB00350>']) assert.ok(main.includes(x), x);
  assert.ok(!form.includes('Signature') && !main.includes('HOZ092'));
  ok(await r.file(c.me, TO, '2026-11-25'));
  const next = await c.view('2027-09');
  assert.deepEqual([next.answers.losses, next.answers.opening!.incomeTaxRefund, next.answers.carryback.use], [[{ from: '2025-10-01', to: '2026-09-30', amount: 0, local: 2_040_000, back: 306_000 }], 337_518, false]);
});

test('赤字を前の年度に戻す: 黒字の年度では使えず、前の年度の申告の控えと、前の版の答えを引き継ぐ', async () => {
  const c = await company();
  await c.store.saveReturn('t1', '2025-09', 'corporate', { foundedOn: '2025-02-03', filed: { on: '2025-11-30', boxes: { '1:1': 3_000_000, '1:12': 5_000, '1:13': 445_000, '1:38': 46_300 }, carry: OPENING, losses: [] } } as never, 'acc');
  await c.store.saveReturn('t1', TO, 'corporate', { specials: ['carryback', 'dividend'] } as never, 'acc');
  const v = await c.view();
  assert.deepEqual([v.answers.specials, v.answers.carryback], [['dividend'], { use: true, amount: null, checked: false, before: { from: '2025-02-03', to: '2025-09-30', income: 3_000_000, tax: 445_000, withheld: 5_000, local: 46_300, defense: 0 } }]);
  const plain = await c.answer({ specials: [] });
  assert.ok(plain.todo.some((x) => x.includes('この年度は赤字ではありません')) && plain.carryback === null);
  assert.deepEqual(mergeCorp(DEFAULT_CORP_ANSWERS, { carryback: { use: 1, amount: -3, before: { from: 'x' } }, losses: [{ from: '2025-10-01', to: '2026-09-30', amount: 1, local: 5, back: 'x' }] }).carryback, { use: false, amount: null, before: null, checked: false });
});
