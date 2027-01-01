/**
 * @file 会計の「相手ごと」の単体テスト（仕様書 第58.31.7節〜第58.31.9節）。遅れている入金・毎月の仕訳・相手ごとの内訳・名前のまとめ・始めの残高の内訳・会計ソフトの補助科目。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { bkShiftMonth, type BkBreakdown, type BkLoan, type BkOpeningPart } from '@m2office/shared';
import { BUILTIN_TOOLS, PostgresAccountingStore, type ToolContext } from '../src/index.js';
import { detectParts, readParts } from '../src/accounting/opening-parts.js';
import { partyNamer } from '../src/accounting/parties.js';
import { isMailAddress } from '../src/accounting/parties-service.js';
import { partyKey } from '../src/accounting/statement.js';
import { dbTest } from './db.js';
import { bankOf, invoice, live, ok, put, setup, who, type S } from './accounting-setup.js';

const acc = who('acc');
const party = (name: string, email = '', person = '') => ({ name, department: '', person, address: '', phone: '', email });
const bill = (id: string, name: string, total: number, issuedOn: string, dueOn: string | null, email = '') => invoice(id, { party: party(name, email, email ? '山本' : ''), issuedOn, dueOn, subtotal: total, total, taxLines: [{ rate: 0, base: total, tax: 0 }] } as never);
const same = (b: BkBreakdown) => {
  const rows = [...b.rows, ...(b.rest ? [b.rest] : [])];
  for (const k of ['opening', 'debit', 'credit', 'closing'] as const) assert.equal(rows.reduce((n, r) => n + r[k], 0), b.total[k], `${b.name} の ${k}`);
  return Object.fromEntries(rows.map((r) => [r.name, [r.opening, r.debit, r.credit, r.closing]]));
};
const breakdown = async (s: S, id: string, from = '2026-11', to = '2026-12') => ok(await s.service.parties.breakdown(acc, id, from, to)).breakdown;
const manual = (s: S, date: string, amount: number, over: Record<string, unknown> = {}) => s.service.addEntry(acc, { date, party: '見本不動産', memo: '倉庫の賃料', lines: [{ side: 'debit', accountId: 'rent', amount, tax: 'standard' }, { side: 'credit', accountId: 'accrued', amount }], ...over });

test('遅れの一覧: 明細の入っている日までのことだけを言い、いつもの遅れの中かを分け、つないでいない入金があれば確かめてもらう', async () => {
  const s = setup();
  const b = await bankOf(s);
  s.docs.push(bill('a', '株式会社アルファ', 100_000, '2026-11-01', '2026-11-16'), bill('b', 'ベータ商事', 70_000, '2026-11-02', '2026-11-27'), bill('c', '株式会社ガンマ', 50_000, '2026-11-02', '2026-12-25'), bill('d', 'デルタ', 30_000, '2026-11-02', null));
  await s.service.sync('t1');
  // 明細が無ければ、遅れと言わない
  const none = ok(await s.service.parties.lateView(acc)).late;
  assert.deepEqual([none.asOf, none.parties.map((p) => p.state), none.total, none.noDue], [null, ['unseen', 'unseen'], 0, 1]);
  await put(s, b.id, [['2026/11/26', '電気', '1000', '', '99000']]);
  const v = ok(await s.service.parties.lateView(acc)).late;
  assert.deepEqual(v.parties.map((p) => [p.party, p.state, p.days, p.total]), [['株式会社アルファ', 'late', 10, 100_000], ['ベータ商事', 'unseen', null, 70_000]], '期限の来ていないガンマは出ない');
  assert.equal(v.total, 100_000);
  // 期限が土曜なら、月曜までは遅れに数えない（2026-11-28 は土曜）
  s.docs[1]!.dueOn = '2026-11-28';
  await put(s, b.id, [['2026/11/30', '電気', '1000', '', '98000']]);
  assert.equal(ok(await s.service.parties.lateView(acc)).late.parties.find((p) => p.party === 'ベータ商事')!.state, 'unseen');
  // 額の合わない、その相手からの入金
  await put(s, b.id, [['2026/12/01', 'カ)アルフア', '', '130000', '228000']]);
  const c = ok(await s.service.parties.lateView(acc)).late.parties.find((p) => p.party === '株式会社アルファ')!;
  assert.deepEqual([c.state, c.unlinked.map((x) => x.amount)], ['check', [130_000]]);
  // 担当だけ
  for (const u of ['ceo', 'staff', 'boss']) assert.ok('error' in await s.service.parties.lateView(who(u)), u);
});

test('遅れの知らせは、いつもの遅れを過ぎたとき（分からなければ期限の 7 日後）に請求書ごとに 1 回だけで、担当にだけ届く', async () => {
  const s = setup({ start: '2026-08' });
  const b = await bankOf(s);
  // アルファは、いつも期限の 10 日後に払う
  for (const [n, m] of ['08', '09', '10'].entries()) s.docs.push(bill(`p${n}`, '株式会社アルファ', 100_000 + n, `2026-${m}-01`, `2026-${m}-14`));
  s.docs.push(bill('a', '株式会社アルファ', 200_000, '2026-11-01', '2026-11-20'), bill('b', 'ベータ商事', 70_000, '2026-11-01', '2026-11-20'));
  await put(s, b.id, [['2026/08/24', 'カ)アルフア', '', '100000', '100000'], ['2026/09/24', 'カ)アルフア', '', '100001', '200001'], ['2026/10/24', 'カ)アルフア', '', '100002', '300003'], ['2026/11/26', '電気', '1000', '', '299003']]);
  const v = ok(await s.service.parties.lateView(acc)).late;
  assert.deepEqual(v.parties.map((p) => [p.party, p.state, p.usual, p.days]), [['ベータ商事', 'late', null, 6], ['株式会社アルファ', 'usual', 10, 6]]);
  const told = () => s.notes.filter((n) => /遅れています/.test(n.title));
  await s.service.tick('t1');
  assert.equal(told().length, 0, '6 日では知らせない');
  s.setClock('2026-12-04T01:00:00Z');
  await put(s, b.id, [['2026/11/27', '電気', '1000', '', '298003']]);
  await s.service.tick('t1');
  assert.deepEqual(told().map((n) => [n.userId, n.title]), [['acc', 'ベータ商事からの入金 70,000 円が遅れています']]);
  assert.match(told()[0]!.body, /11 月 27 日までの明細で確かめました/);
  s.setClock('2026-12-05T01:00:00Z');
  await put(s, b.id, [['2026/12/03', '電気', '1000', '', '297003']]);
  await s.service.tick('t1');
  await s.service.tick('t1');
  assert.deepEqual(told().map((n) => n.title), ['ベータ商事からの入金 70,000 円が遅れています', '株式会社アルファからの入金 200,000 円が遅れています'], '同じ請求書は 2 度知らせない');
  assert.match(told()[1]!.body, /いつもは 10 日ほど遅れて入ります/);
});

test('請求書に宛先が無い相手には、頼んだ人がアドレスを言ったときだけ書く。相手が言われていなければ、遅れている相手を並べて聞く', async () => {
  const s = setup();
  const b = await bankOf(s);
  s.docs.push(bill('a', '見本印刷', 100_000, '2026-11-01', '2026-11-13'));
  await put(s, b.id, [['2026/11/27', '電気', '1000', '', '99000']]);
  const call = async (party: string, to?: string[], userId = 'acc') => await BUILTIN_TOOLS.find((t) => t.name === 'accounting.late_mail_context')!.invoke({ party, ...(to ? { to } : {}) } as never, { tenantId: 't1', userId, accounting: { service: s.service } } as unknown as ToolContext) as Record<string, unknown>;
  const none = await call('見本印刷');
  assert.equal(none['available'], false);
  assert.match(String(none['reason']), /アドレスを添えて/);
  assert.equal((await call('見本印刷', ['だれか']))['available'], false, 'アドレスの形でないものは宛先にしない');
  assert.equal((await call('見本印刷', ['keiri@print.example']))['available'], true);
  const who2 = await call('');
  assert.deepEqual([who2['available'], JSON.stringify(who2['others'])?.includes('見本印刷')], [false, true]);
  assert.equal((await call('見本印刷', ['keiri@print.example'], 'ceo'))['available'], false, '見るだけの人は使えない');
});

test('秘書から毎月の仕訳を足すとき、額は言われたまま渡し、毎月の額か全体の額かを言葉で選ぶ', async () => {
  const s = setup();
  const call = async (args: Record<string, unknown>) => await BUILTIN_TOOLS.find((t) => t.name === 'accounting.add_repeat')!.invoke({ credit: '未払金', from: '2026-12', ...args } as never, { tenantId: 't1', userId: 'acc', accounting: { service: s.service } } as unknown as ToolContext) as Record<string, unknown>;
  const rent = await call({ debit: '地代家賃', amount: 80_000, amount_kind: 'monthly' });
  assert.deepEqual([rent['available'], (rent['repeat'] as { amount: number }).amount, rent['total']], [true, 80_000, undefined]);
  const whole = await call({ debit: '保険料', amount: 120_000, amount_kind: 'whole', to: '2027-11' });
  assert.deepEqual([whole['available'], (whole['repeat'] as { amount: number }).amount, whole['total']], [true, 10_000, 120_000]);
  assert.match(String((await call({ debit: '保険料', amount: 120_000, amount_kind: 'whole' }))['reason']), /終わりの月/);
  assert.match(String((await call({ debit: '保険料', credit: '普通預金', amount: 120_000, amount_kind: 'whole', to: '2027-11' }))['reason']), /前払費用/, '口座の科目を選んだら、代わりに使う科目を伝える');
  const dated = await call({ debit: '支払手数料', amount: 36_000, amount_kind: 'whole', from: '2026-12-01', to: '2027-11-01' });
  assert.deepEqual([(dated['repeat'] as { from: string }).from, (dated['repeat'] as { to: string }).to], ['2026-12', '2027-11'], '月に日が付いていても、月として入る');
  assert.equal((await call({ debit: '通信費', amount: 5_000 }))['available'], false, 'どちらの額か分からなければ入れない');
});

test('たずねるメールの材料は、遅れが確かめられた相手だけ。宛先は請求書から取り、送ったことを残す', async () => {
  const s = setup();
  const b = await bankOf(s);
  s.docs.push(bill('a', '株式会社アルファ', 100_000, '2026-11-01', '2026-11-13', 'yamamoto@alpha.example'), bill('b', 'ベータ商事', 70_000, '2026-11-01', '2026-12-01'));
  await put(s, b.id, [['2026/11/27', '電気', '1000', '', '99000']]);
  const m = await s.service.parties.mailContext(acc, 'アルファ');
  assert.ok('mail' in m);
  assert.deepEqual([m.mail.party, m.mail.total, m.mail.items.length, m.mail.recipients], ['株式会社アルファ', 100_000, 1, [{ name: '山本', email: 'yamamoto@alpha.example' }]]);
  const notYet = await s.service.parties.mailContext(acc, 'ベータ商事');
  assert.ok('error' in notYet && /まだ確かめられません/.test(notYet.error));
  const nobody = await s.service.parties.mailContext(acc, '無い会社');
  assert.ok('candidates' in nobody && nobody.candidates.length === 2);
  assert.ok('error' in await s.service.parties.mailContext(who('ceo'), 'アルファ'));
  ok(await s.service.parties.mailSent(acc, '株式会社アルファ', '11 月分のお支払いについて'));
  assert.deepEqual(ok(await s.service.parties.lateView(acc)).late.parties[0]!.mails, [{ on: '2026-12-03', subject: '11 月分のお支払いについて' }]);
  assert.ok(s.audits.includes('accounting.late_mail'));
  for (const [v, good] of [['a@b.example', true], ['a b@c.example', false], ['a@b', false], ['a@@b.example', false], ['', false]] as const) assert.equal(isMailAddress(v), good, v);
});

test('毎月の仕訳: 3 か月続けて手で入った同じ仕訳を見つけ、次の月から 1 回だけ入れる。取り消したもの・手で入れたものは足さない', async () => {
  const s = setup({ start: '2026-09' });
  s.setClock('2026-12-03T01:00:00Z');
  for (const d of ['2026-09-30', '2026-10-31', '2026-11-30']) ok(await manual(s, d, 55_000));
  // 額の変わるものと、口座を使うものは、毎月の仕訳にしない
  const b = await bankOf(s);
  for (const [n, d] of ['2026-09-30', '2026-10-31', '2026-11-30'].entries()) {
    ok(await manual(s, d, 20_000 + n * 3_000, { party: '見本水道', memo: '水道代' }));
    ok(await s.service.addEntry(acc, { date: d, party: '口座の手数料', memo: '', lines: [{ side: 'debit', accountId: 'fee', amount: 300, tax: 'standard' }, { side: 'credit', accountId: b.accountId, amount: 300 }] }));
  }
  await s.service.tick('t1');
  const note = s.notes.filter((n) => /毎月同じ仕訳/.test(n.title));
  assert.equal(note.length, 1);
  assert.match(note[0]!.body, /見本不動産 倉庫の賃料: 地代家賃 ／ 未払金 55,000 円/);
  const [r, ...more] = ok(await s.service.parties.repeats(acc)).repeats;
  assert.deepEqual([r!.from, r!.day, r!.amount, r!.found, more.length], ['2026-12', 31, 55_000, true, 0]);
  const made = async () => (await live(s)).filter((e) => e.source === 'repeat');
  await s.service.sync('t1');
  assert.equal((await made()).length, 0, '日が来るまでは入れない');
  s.setClock('2027-01-04T01:00:00Z');
  await s.service.sync('t1'); await s.service.sync('t1');
  const list = await made();
  assert.deepEqual(list.map((e) => [e.date, e.decided, e.lines[0]!.amount, e.lines[0]!.tax.rate]), [['2026-12-31', 'rule', 55_000, 10]]);
  // 取り消したら、入れ直さない
  ok(await s.service.voidEntry(acc, list[0]!.id, '今月は無い'));
  await s.service.sync('t1');
  assert.equal((await made()).length, 0);
  // 手で入れた月には足さない
  s.setClock('2027-01-31T10:00:00Z');
  ok(await manual(s, '2027-01-31', 55_000));
  await s.service.sync('t1');
  assert.equal((await made()).length, 0);
  // やめたら、また見つけない
  ok(await s.service.parties.stopRepeat(acc, r!.id));
  s.setClock('2027-04-02T01:00:00Z');
  for (const d of ['2027-02-28', '2027-03-31']) ok(await manual(s, d, 55_000));
  await s.service.tick('t1');
  assert.deepEqual(ok(await s.service.parties.repeats(acc)).repeats, []);
  // 額の変わるものは、点検で「ありません」と示す
  const c = setup({ start: '2026-08' });
  for (const [n, d] of ['2026-08-31', '2026-09-30', '2026-10-31'].entries()) ok(await manual(c, d, 20_000 + n * 3_000, { party: '見本水道' }));
  assert.ok(ok(await c.service.checks(acc, '2026-11')).checks.some((x) => x.kind === 'missing' && x.text.includes('見本水道')));
});

test('会話から始める毎月の仕訳: 全体の額を割り、割り切れない分は終わりの月に入れ、終わったら止まる', async () => {
  const s = setup();
  const r = ok(await s.service.parties.addRepeat(acc, { debit: 'insurance', credit: 'prepaid', total: 100_000, from: '2026-11', to: '2027-01', memo: '火災保険' })).repeat;
  assert.deepEqual([r.amount, r.to], [33_333, '2027-01']);
  s.setClock('2027-03-02T01:00:00Z');
  await s.service.sync('t1');
  const list = (await live(s)).filter((e) => e.source === 'repeat');
  assert.deepEqual(list.map((e) => [e.date, e.lines[0]!.amount, e.lines[1]!.amount, e.lines[0]!.tax.kind]), [['2026-11-30', 33_333, 33_333, 'none'], ['2026-12-31', 33_333, 33_333, 'none'], ['2027-01-31', 33_334, 33_334, 'none']], '前払いを費用にするときは、消費税を付けない');
  assert.deepEqual(ok(await s.service.parties.repeats(acc)).repeats, [], '終わったものは出ない');
  const no = async (x: Record<string, unknown>, re: RegExp) => { const e = await s.service.parties.addRepeat(acc, { debit: 'rent', credit: 'accrued', amount: 10_000, from: '2027-03', ...x }); assert.ok('error' in e && re.test(e.error), JSON.stringify(e)); };
  await no({ amount: undefined }, /額/);
  await no({ amount: 10_000, total: 200_000, to: '2027-08' }, /確かめて/);
  await no({ total: 60_000, amount: undefined }, /終わりの月/);
  await no({ credit: (await bankOf(s)).accountId }, /明細から/);
  await no({ debit: 'accrued' }, /別の科目/);
  ok(await s.service.parties.addRepeat(acc, { debit: 'rent', credit: 'accrued', amount: 110_000, from: '2027-03', day: 31 }));
  await no({ amount: 110_000, day: 31 }, /もうあります/);
  assert.ok('error' in await s.service.parties.addRepeat(who('ceo'), { debit: 'rent', credit: 'accrued', amount: 1, from: '2027-03' }));
});

test('相手ごとの内訳: 合計は試算表のその科目と同じで、名前のゆれはまとまり、人が直せ、分からない分は「相手なし」に出る', async () => {
  const s = setup();
  const b = await bankOf(s);
  s.docs.push(bill('a', '株式会社アルファ', 100_000, '2026-11-01', '2026-11-20'), bill('b', '㈱アルファ', 40_000, '2026-11-05', '2026-11-25'), bill('c', 'ベータ商事', 70_000, '2026-12-01', '2026-12-31'));
  await put(s, b.id, [['2026/11/20', 'カ)アルフア', '', '140000', '140000']]);
  ok(await s.service.saveOpening(acc, [{ accountId: 'receivable', amount: 500_000 }, { accountId: 'capital', amount: 500_000 }]));
  const first = same(await breakdown(s, 'receivable'));
  assert.deepEqual(first, { 相手なし: [500_000, 0, 0, 500_000], ベータ商事: [0, 70_000, 0, 70_000], 株式会社アルファ: [0, 140_000, 140_000, 0] });
  // 始めの残高の内訳
  const save = (parts: Partial<BkOpeningPart>[]) => s.service.parties.saveOpeningParts(acc, parts);
  ok(await save([{ accountId: 'receivable', name: 'ベータ商事', amount: 300_000 }, { accountId: 'receivable', name: 'ガンマ', amount: 150_000 }]));
  assert.deepEqual(same(await breakdown(s, 'receivable', '2026-12'))['ベータ商事'], [300_000, 70_000, 0, 370_000]);
  assert.deepEqual(same(await breakdown(s, 'receivable'))['相手なし'], [50_000, 0, 0, 50_000]);
  const over = await save([{ accountId: 'receivable', name: 'ガンマ', amount: 600_000 }]);
  assert.ok('error' in over && /多くなって/.test(over.error));
  // 名前を直すと 1 つになり、取り消すと戻る
  ok(await s.service.parties.mergeName(acc, { from: 'ガンマ', to: 'ベータ商事' }));
  assert.deepEqual(same(await breakdown(s, 'receivable'))['ベータ商事'], [450_000, 70_000, 0, 520_000]);
  ok(await s.service.parties.unmergeName(acc, ok(await s.service.parties.names(acc)).names[0]!.key));
  assert.ok('ガンマ' in same(await breakdown(s, 'receivable')));
  // 預金は口座ごと
  const cash = await breakdown(s, 'banks');
  assert.deepEqual([cash.by, same(cash)], ['bank', { みらい銀行: [0, 140_000, 0, 140_000] }]);
  // 費用は年度の始めから。相手の無いものは「相手なし」
  ok(await manual(s, '2026-11-30', 55_000)); ok(await manual(s, '2026-12-01', 11_000, { party: '', memo: '' }));
  const trial = ok(await s.service.trial(acc, '2026-12', '2026-12')).trial.rows.find((r) => r.accountId === 'rent')!;
  const rent = await breakdown(s, 'rent', '2026-12');
  assert.deepEqual(rent.total, { opening: trial.opening, debit: trial.debit, credit: trial.credit, closing: trial.closing });
  assert.deepEqual(same(rent), { 見本不動産: [55_000, 0, 0, 55_000], 相手なし: [0, 11_000, 0, 11_000] });
  for (const id of ['capital', 'cash', 'nothing']) assert.ok('error' in await s.service.parties.breakdown(acc, id, '2026-11', '2026-12'), id);
  assert.ok('error' in await s.service.parties.breakdown(who('ceo'), 'receivable', '2026-11', '2026-12'));
});

test('税抜で記帳していても、どの科目の内訳も試算表と 1 円まで同じ。借入は契約ごとに分かれる', async () => {
  const s = setup({ settings: { taxMethod: 'excluded' } });
  const b = await bankOf(s);
  s.docs.push(invoice('a'), invoice('b', { party: party('ベータ商事') as never, taxLines: [{ rate: 10, base: 33_333, tax: 3_333 }, { rate: 8, base: 1_111, tax: 88 }], subtotal: 34_444, total: 37_865 } as never));
  const loan = (id: string, borrowedOn: string, principal: number): BkLoan => ({ id, lender: '見本信用金庫', amount: principal * 3, borrowedOn, accountId: 'long-loan', rows: [0, 1, 2].map((n) => ({ on: `${bkShiftMonth('2026-11', n)}-10`, principal, interest: 100 + n, balance: principal * (2 - n) })), kind: 'pdf', name: 'x.pdf', createdBy: 'acc', createdAt: '2026-11-01T00:00:00Z' });
  await s.store.addLoan('t1', loan('l1', '2026-05-01', 50_000));
  await s.store.addLoan('t1', loan('l2', '2026-07-01', 80_000));
  await put(s, b.id, [['2026/11/10', 'ヘンサイ', '50100', '', '-50100'], ['2026/11/10', 'ヘンサイ', '80100', '', '-130200'], ['2026/11/28', 'カ)アルフア', '', '109340', '-20860']]);
  ok(await s.service.saveOpening(acc, [{ accountId: 'cash', amount: 400_000 }, { accountId: 'long-loan', amount: 400_000 }]));
  ok(await manual(s, '2026-11-30', 55_555));
  const loans = same(await breakdown(s, 'long-loan'));
  assert.deepEqual(loans, { '見本信用金庫（2026-07 借入）': [240_000, 0, 0, 240_000].map((n, i) => (i === 1 ? 80_000 : i === 3 ? n - 80_000 : n)), '見本信用金庫（2026-05 借入）': [150_000, 50_000, 0, 100_000], 相手なし: [10_000, 0, 0, 10_000] }, '帳簿の残高と予定表の差は「相手なし」に出る');
  const trial = ok(await s.service.trial(acc, '2026-11', '2026-12')).trial.rows;
  let seen = 0;
  for (const r of trial) { const x = await s.service.parties.breakdown(acc, r.accountId, '2026-11', '2026-12'); if ('error' in x) continue; seen += 1; same(x.breakdown); assert.equal(x.breakdown.total.closing, r.closing, r.name); }
  assert.ok(seen >= 5, `${seen} 科目`);
});

test('名前のまとめ: 人が直したものが先で、台帳と明細の名前が次。1 つの呼び方に相手が 2 つあれば、まとめない', () => {
  const n = partyNamer({ manual: [{ key: partyKey('シータ'), from: 'シータ', to: 'アルファ' }], customers: [{ name: '株式会社アルファ' }], aliases: [{ party: '見本商事', other: 'ミホンシヨウジ' }, { party: '東店', other: 'カブ)オヤガイシヤ' }, { party: '西店', other: 'カブ)オヤガイシヤ' }] });
  assert.equal(n('(株)アルファ')!.name, '株式会社アルファ');
  assert.equal(n('ﾌﾘｺﾐ ｶ)ﾐﾎﾝｼﾖｳｼﾞ')!.name, '見本商事');
  assert.equal(n('シータ')!.key, n('株式会社アルファ')!.key);
  assert.notEqual(n('カブ)オヤガイシヤ')!.name, '東店');
  assert.equal(n(''), null);
});

test('ほかの会計ソフトの補助科目の残高: 科目の列がある表も、科目ごとの表も読み、合計の行と口座の科目を除く', async () => {
  const s = setup();
  const accounts = ok(await s.service.overview(acc)).accounts;
  const table = [['補助残高一覧表', '', '', ''], ['勘定科目', '補助科目', '前期繰越', '期末残高'], ['売掛金', 'アルファ', '10', '1,000'], ['', 'ベータ', '20', '2,000'], ['', '合計', '30', '3,000'], ['買掛金', 'ガンマ', '0', '△500'], ['知らない科目', 'デルタ', '1', '1'], ['売掛金', 'ゼロ', '5', '0']];
  const l = detectParts(table)!;
  const r = readParts(table, l, accounts, new Set());
  assert.deepEqual([r.parts.map((p) => [p.accountId, p.name, p.amount]), r.skipped], [[['receivable', 'アルファ', 1_000], ['receivable', 'ベータ', 2_000], ['payable', 'ガンマ', -500]], ['知らない科目']]);
  const one = [['勘定科目：売掛金'], ['補助科目', '繰越残高', '借方', '貸方', '残高'], ['アルファ', '100', '0', '0', '100']];
  assert.deepEqual(readParts(one, detectParts(one)!, accounts, new Set()).parts.map((p) => [p.accountId, p.amount]), [['receivable', 100]]);
  assert.equal(detectParts([['日付', '摘要', '残高']]), null);
  const bad = await s.service.parties.readOpeningParts(acc, { bytes: new TextEncoder().encode('a,b\r\n1,2'), kind: 'csv' });
  assert.ok('error' in bad);
});

test('書き出し: 会計ソフトの補助科目に、相手と口座の名前が入り、Excel に内訳の表が付く', async () => {
  const s = setup();
  const b = await bankOf(s);
  s.docs.push(invoice('a', { dueOn: '2026-11-25' } as never));
  await put(s, b.id, [['2026/11/25', 'カ)アルフア', '', '110000', '110000']]);
  const rows = async (format: string) => { const f = ok(await s.service.exportFile(acc, { format, from: '2026-11', to: '2026-11' })); return { f, rows: new TextDecoder('shift_jis').decode(f.bytes).trimEnd().split('\r\n').map((r) => r.split(',')) }; };
  const y = await rows('yayoi');
  const paid = y.rows.find((r) => r[4] === '普通預金')!;
  assert.deepEqual([paid[5], paid[10], paid[11]], ['みらい銀行', '売掛金', '株式会社アルファ']);
  assert.ok(y.f.notes.some((n) => /補助科目/.test(n)));
  const m = (await rows('moneyforward')).rows.find((r) => r[2] === '普通預金')!;
  assert.deepEqual([m[3], m[5], m[11]], ['みらい銀行', '', '株式会社アルファ'], '取引先の欄は空けておく');
  ok(await s.service.exportFile(acc, { format: 'xlsx', from: '2026-11', to: '2026-11' }));
});

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
dbTest('相手ごとの保存（PostgreSQL）: 毎月の仕訳・名前・始めの内訳・遅れの印が残り、ほかの会社からは見えない', { url: OWNER, migration: 315, ready: (c) => c.query('select 1 from bk_repeats limit 0') }, async () => {
  const owner = new pg.Client({ connectionString: OWNER });
  await owner.connect();
  const store = new PostgresAccountingStore(process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office');
  const [t, u] = [`t-bkp-${randomUUID().slice(0, 8)}`, `t-bkq-${randomUUID().slice(0, 8)}`];
  try {
    await owner.query('insert into tenants (id, name, subdomain) values ($1, $1, $1), ($2, $2, $2)', [t, u]);
    const tax = { kind: 'none' as const, rate: 0, deduct: 100, verified: true };
    const lines = [{ side: 'debit' as const, accountId: 'rent', amount: 10, tax, taxAmount: 0, ref: '' }, { side: 'credit' as const, accountId: 'accrued', amount: 10, tax, taxAmount: 0, ref: '' }];
    const r = { id: 'r1', party: '大家', memo: '賃料', lines, day: 31, from: '2026-11', to: '2027-01', total: 31, found: false, stoppedAt: null, createdBy: 'u', createdAt: '2026-11-01T00:00:00.000Z' };
    await store.addRepeat(t, r);
    assert.deepEqual(await store.listRepeats(t), [r]);
    assert.deepEqual([await store.stopRepeat(u, 'r1', '2026-12-01T00:00:00Z'), await store.stopRepeat(t, 'r1', '2026-12-01T00:00:00Z'), await store.stopRepeat(t, 'r1', '2026-12-01T00:00:00Z')], [false, true, false]);
    await store.savePartyName(t, { key: 'ア', from: 'ア', to: 'イ' }, 'u'); await store.savePartyName(t, { key: 'ア', from: 'ア', to: 'ウ' }, 'u');
    assert.deepEqual(await store.listPartyNames(t), [{ key: 'ア', from: 'ア', to: 'ウ' }]);
    await store.saveOpeningParts(t, [{ accountId: 'receivable', name: 'ア', amount: 5 }]); await store.saveOpeningParts(t, [{ accountId: 'receivable', name: 'イ', amount: -7 }]);
    assert.deepEqual(await store.listOpeningParts(t), [{ accountId: 'receivable', name: 'イ', amount: -7 }]);
    assert.ok(await store.swapCash(t, 'late', null, { told: ['x'], mails: {} }));
    for (const list of [await store.listRepeats(u), await store.listPartyNames(u), await store.listOpeningParts(u)]) assert.deepEqual(list, []);
    assert.equal(await store.deletePartyName(t, 'ア'), true);
    // 新しいもとと決め方の仕訳が入る
    await store.saveAccounts(t, [{ id: 'rent', name: '地代家賃', section: 'sga', role: null, tax: 'none', variable: false, active: true, sort: 1 }, { id: 'accrued', name: '未払金', section: 'current-liability', role: null, tax: 'none', variable: false, active: true, sort: 2 }]);
    assert.ok(await store.addEntry(t, { date: '2026-11-30', party: '', memo: '', source: 'repeat', sourceId: 'r1:2026-11', decided: 'rule', reason: '', lines }, 'system'));
    assert.equal(await store.addEntry(t, { date: '2026-11-30', party: '', memo: '', source: 'repeat', sourceId: 'r1:2026-11', decided: 'rule', reason: '', lines }, 'system'), null);
    assert.ok(await store.addEntry(t, { date: '2026-11-30', party: '', memo: '', source: 'bank', sourceId: 'b1', decided: 'near', reason: '', lines }, 'system'));
  } finally {
    await owner.query('delete from tenants where id = any($1)', [[t, u]]);
    await owner.end(); await store.close();
  }
});
