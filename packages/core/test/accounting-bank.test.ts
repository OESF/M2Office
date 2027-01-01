/**
 * @file 会計の「銀行に出す資料」と「打ち手の振り返り」の単体テスト（仕様書 第58.31.10節・第58.31.18節、ADR-0238）。
 *
 * 見本の会社の帳簿で、資金繰り表が帳簿と 1 円まで合うこと・作り話の数字が残らないこと・見込みと実際の比べを確かめる。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
import { BK_WHAT_IF_NONE, DEFAULT_BK_ACCOUNTS, bkMonthEnd, bkShiftMonth, type BkAdvice, type BkBankView, type BkEntry, type BkLine } from '@m2office/shared';
import { borrowRows, borrowText, cashMoves } from '../src/accounting/bank-docs.js';
import { readBorrow, saidNumbers } from '../src/accounting/bank-service.js';
import { buildSampleCompany, type SampleCompany } from '../src/accounting/sample.js';
import { accountingBankDocs, accountingChooseMove, accountingDropMove, accountingMoves } from '../src/accounting/tools.js';
import { validateToolArgs, type Tool } from '../src/tools/registry.js';
import { ok } from './accounting-setup.js';

const total = (l: number[]) => l.reduce((n, x) => n + x, 0);
const mid = () => buildSampleCompany({ scene: 'mid', today: '2026-12-05', startMonth: '2026-04' });
const view = async (c: SampleCompany): Promise<BkBankView> => ok(await c.service.bank.view(c.me)).bank;
const REQUEST = '2027年4月に500万円を5年で借りて、検査の機械を入れたい。利率は年1.2%';
const BORROW = { borrowing: true, amount: 5_000_000, month: '2027-04', years: 5, rate: 1.2 };
const story = (v: object) => ['会社の説明を下書き', { business: '', use: '', repay: '', ...v }] as [string, unknown];
const call = (t: Tool, c: SampleCompany, args: Record<string, unknown> = {}) => t.invoke(args, { tenantId: c.me.tenantId, userId: c.me.userId, accounting: { service: c.service } } as never) as Promise<Record<string, unknown>>;

const line = (side: 'debit' | 'credit', accountId: string, amount: number) => ({ side, accountId, amount, tax: { kind: 'none', rate: 0, deduct: 100, verified: true }, taxAmount: 0, ref: '' }) as unknown as BkLine;
const entry = (date: string, ...lines: BkLine[]) => ({ id: date, date, source: 'manual', voidedAt: null, lines }) as unknown as BkEntry;

test('お金の動き: 相手の科目で分け、利息は返済に入れる。口座の間の移動と、取り消した仕訳は数えない', () => {
  const m = cashMoves([
    entry('2026-11-10', line('debit', 'bank', 110_000), line('credit', 'receivable', 110_000)),
    entry('2026-11-20', line('debit', 'salary', 300_000), line('credit', 'deposits', 40_000), line('credit', 'bank', 260_000)),
    entry('2026-11-25', line('debit', 'long-loan', 50_000), line('debit', 'interest-expense', 3_000), line('credit', 'bank', 53_000)),
    entry('2026-11-26', line('debit', 'equipment', 200_000), line('credit', 'bank', 200_000)),
    entry('2026-11-27', line('debit', 'cash', 30_000), line('credit', 'bank', 30_000)),
    entry('2026-11-28', line('debit', 'rent', 99_000), line('credit', 'payable', 99_000)),
    { ...entry('2026-11-29', line('debit', 'rent', 1), line('credit', 'bank', 1)), voidedAt: 'x' } as BkEntry,
  ], DEFAULT_BK_ACCOUNTS, new Set(['bank', 'cash']));
  assert.deepEqual([...m], [['2026-11', { in: 110_000, out: -260_000, asset: -200_000, loan: -53_000 }]]);
});

test('新しい借入の返済: 元金の合計が借りた額と同じ。利率が無ければ利息を入れず、そう書く。足りなければ計算しない', () => {
  const rows = borrowRows({ amount: 5_000_000, month: '2027-04', years: 7, rate: 1.2 }, bkShiftMonth)!;
  assert.deepEqual([rows.length, rows[0]!.month, rows[0]!.principal, rows[0]!.interest, total(rows.map((r) => r.principal))], [84, '2027-05', 59_523, 5_000, 5_000_000]);
  const b = { amount: 5_000_000, month: '2027-04', years: 5, rate: null };
  assert.match(borrowText(b, borrowRows(b, bkShiftMonth)), /60 回で返すと、毎月返す元金は 83,333 円.*利息は入っていません/);
  assert.equal(borrowRows({ ...b, years: null }, bkShiftMonth), null);
});

test('借りたいお金の読み取り: 言われていない額・年数・利率は使わない', () => {
  assert.deepEqual(readBorrow(BORROW, REQUEST, '2026-12'), { amount: 5_000_000, month: '2027-04', years: 5, rate: 1.2 });
  assert.deepEqual(readBorrow({ ...BORROW, amount: 3_000_000, years: 7, rate: 2 }, '4月に500万円借りたい', '2026-12'), { amount: null, month: '2027-04', years: null, rate: null });
  assert.equal(readBorrow({ ...BORROW, years: 5 }, '500万円を借りて60回で返す', '2026-12')!.years, 5);
  for (const [said, want] of [['1 千万円を 10 年', [10_000_000, 10]], ['五百万円を五年で', [5_000_000, 5]], ['500万を5年', [5_000_000, 5]], ['1,200 万円を 7 年、年 1.8%', [12_000_000, 7, 1.8]], ['1 億 2,000 万円', [120_000_000]], ['２００万円 ３年', [2_000_000, 3]], ['千五百万と二十年', [15_000_000, 20]]] as [string, number[]][]) assert.deepEqual(saidNumbers(said), want, said);
  assert.equal(readBorrow({ ...BORROW, month: '2026-01' }, REQUEST, '2026-12')!.month, null, '過ぎた月');
  assert.equal(readBorrow({ borrowing: false, amount: null, month: null, years: null, rate: null }, '決算の報告に行く', '2026-12'), null);
});

test('資金繰り表: 過ぎた月の動きと残りが、帳簿と 1 円まで合う。先の月は「お金の予定」と同じ。月がつながる', async () => {
  const c = await mid();
  const v = await view(c);
  assert.deepEqual([v.months.length, v.months[0]!.month, v.months.at(-1)!.month], [13, '2026-06', '2027-06']);
  const trial = (m: string) => c.service.decisionBooks.months(c.me).then((l) => l.find((x) => x.month === m)?.cash);
  for (const [k, m] of v.months.entries()) {
    assert.equal(m.opening + m.in + m.out + m.asset + m.loan, m.closing, m.month);
    if (k > 0) assert.equal(m.opening, v.months[k - 1]!.closing, `${m.month} の初めの残り`);
    assert.ok(m.out <= 0 && m.in >= 0, m.month);
    if (m.state === 'closed') assert.equal(m.closing, await trial(m.month));
  }
  assert.ok(v.months.some((m) => m.state === 'closed') && v.months.some((m) => m.state === 'open'), '締めた月と、締める前の月');
  const plan = ok(await c.service.cash.view(c.me)).cash.months;
  assert.deepEqual(v.months.slice(-7).map((m) => m.closing), plan.map((m) => m.closing));
  assert.deepEqual(v.months.slice(-6).map((m) => [m.in, m.out, m.loan]), plan.slice(1).map((m) => [m.in, m.out, m.loan]));
  assert.ok(v.left.some((x) => x.name === '決算書' && /手元の決算書/.test(x.why)));
});

test('下書き: 借りたときを並べ、作り話の数字と利用者の言っていない数字のある文を除く。だれでも読める知識だけを使う', async () => {
  const c = await mid();
  const repo = c.service.deps.repo as unknown as Record<string, unknown>;
  repo['searchKnowledge'] = async (_t: string, _q: string, compartment: unknown, _s: unknown, o: { groups?: unknown }) => { assert.deepEqual([compartment, o.groups], [null, undefined], 'だれでも読める知識だけ'); return { hits: [{ citation: '会社案内', body: '2011年に創業した、精密部品の会社です。' }], rewrites: [] }; };
  c.ai.answers.push(['新しく借りたいお金', BORROW], story({ business: '2011年に創業した会社です。従業員は38人です。', use: '検査の機械に5,000,000円を使います。', repay: '毎月の元金は83,333円です。必ず年8,765,432円の利益が出ます。' }));
  const r = ok(await c.service.bank.draft(c.me, { request: REQUEST }));
  assert.equal(r.dropped, 2);
  assert.deepEqual([r.bank.story!.business, r.bank.story!.use, r.bank.story!.repay], ['2011年に創業した会社です。', '検査の機械に5,000,000円を使います。', '毎月の元金は83,333円です。']);
  const apr = r.bank.months.find((m) => m.month === '2027-04')!;
  const jun = r.bank.months.at(-1)!;
  assert.deepEqual([r.bank.withBorrow, apr.borrowed, apr.closingWith - apr.closing, jun.closingWith - jun.closing], [true, 5_000_000, 5_000_000, 5_000_000 - (83_333 + 5_000) - (83_333 + 4_916)]);
  assert.equal(r.bank.months[0]!.closingWith, r.bank.months[0]!.closing, '過ぎた月は変わらない');
  assert.deepEqual([r.bank.missing, r.bank.unmatched], [[], []]);
});

test('経営者の直した文: 消さず、資料に無い数字の文を伝える。秘書は書き直さない', async () => {
  const c = await mid();
  c.ai.answers.push(['新しく借りたいお金', BORROW], story({ business: '部品を作っています。' }));
  ok(await c.service.bank.draft(c.me, { request: REQUEST }));
  const s = ok(await c.service.bank.save(c.me, { business: '部品を作っています。来年は売上が98,765,432円になります。' })).bank;
  assert.equal(s.story!.business, '部品を作っています。来年は売上が98,765,432円になります。');
  assert.deepEqual(s.unmatched, ['来年は売上が98,765,432円になります。']);
  assert.equal(s.story!.request, REQUEST, '頼みは残る');
  const again = await call(accountingBankDocs, c, { request: REQUEST });
  assert.deepEqual([again['available'], /人が直した文/.test(String(again['reason']))], [false, true]);
  assert.equal((await view(c)).story!.business, s.story!.business);
  ok(await c.service.bank.draft(c.me, { request: '' }));
  assert.equal((await view(c)).story!.edited, false, '画面から作り直せる');
});

test('何の会社かが分からないとき: 書き足すことを伝え、人が直したら消える', async () => {
  const c = await mid();
  const asks = async () => (await view(c)).left.some((x) => x.name === '何の会社か');
  c.ai.answers.push(['新しく借りたいお金', BORROW], story({ known: true, business: '売上は前の月より増えています。' }));
  ok(await c.service.bank.draft(c.me, { request: REQUEST }));
  assert.equal(await asks(), true, '会社の知識が無ければ、AI が分かると答えても伝える');
  ok(await c.service.bank.save(c.me, { business: '部品を作っています。' }));
  assert.equal(await asks(), false);
});

test('打ち手の名前が文字で合わないとき: 意味で 1 つに決まれば進み、決まらなければ候補を返す', async () => {
  const c = await mid();
  const month = (await c.store.listPeriods(c.me.tenantId)).at(-1)!.month;
  await read(c, month);
  const pick = (no: unknown) => c.ai.answers.unshift(['候補の打ち手のどれ', { no }]);
  pick(0);
  const r = await call(accountingChooseMove, c, { title: '値段の見直し', start: '来月' });
  assert.deepEqual([r['available'], r['choices']], [false, ['値上げする', '家賃を下げる']]);
  for (const wrong of [9, -1, 1.5, '1']) { pick(wrong); assert.equal((await call(accountingChooseMove, c, { title: '値段の見直し', start: '来月' }))['available'], false, `候補に無い番号: ${wrong}`); }
  pick(1);
  assert.equal((await call(accountingChooseMove, c, { title: '値段の見直し', start: '来月' }))['available'], true);
  assert.equal((await c.store.listMoves(c.me.tenantId))[0]!.title, '値上げする');
  pick(0);
  const d = await call(accountingDropMove, c, { title: '人を減らす話' });
  assert.deepEqual([d['available'], d['choices']], [false, ['値上げする']]);
  assert.equal((await c.store.listMoves(c.me.tenantId)).length, 1, '決まるまで消さない');
  pick(1);
  assert.equal((await call(accountingDropMove, c, { title: '値段の見直し' }))['available'], true);
});

test('PDF と Excel: 1 つのファイルにまとまり、額が画面と同じ。年度を閉じていれば決算書が入る', async () => {
  const c = await buildSampleCompany({ scene: 'return', today: '2026-12-05' });
  const year = (await c.store.listPeriods(c.me.tenantId)).at(-1)!.month;
  await c.store.lockMonths(c.me.tenantId, [year], c.me.userId, '2026-12-05T00:00:00Z');
  const v = await view(c);
  assert.ok(v.parts.some((p) => p.name === '決算書'), JSON.stringify(v.parts));
  const pdf = ok(await c.service.bank.file(c.me, 'pdf'));
  assert.ok((await PDFDocument.load(pdf.bytes)).getPageCount() >= 5);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(ok(await c.service.bank.file(c.me, 'xlsx')).bytes as never);
  const sheet = wb.getWorksheet('資金繰り表')!;
  const row = (sheet.getSheetValues() as unknown[][]).find((r) => r?.[1] === '月末の残り')!;
  assert.deepEqual(row.slice(2), v.months.map((m) => m.closing));
  assert.ok(wb.worksheets.some((w) => w.name.startsWith('貸借対照表')));
  assert.deepEqual(await c.service.bank.file(c.me, 'html'), { error: '書き出しの形を選んでください' });
});

/** 今月の読みを、決まった打ち手で置く。 */
async function read(c: SampleCompany, month: string, titles = ['値上げする', '家賃を下げる']): Promise<void> {
  const advice: BkAdvice = {
    month, closed: true, question: '', changes: [], questions: [], taxQuestions: [], facts: [], dropped: 0, createdAt: '2026-12-01T00:00:00Z',
    actions: titles.map((title, n) => ({ title, body: '中身', good: '', risk: '', effect: n === 0 ? '試算' : '', check: '売上を見る', params: n === 0 ? { ...BK_WHAT_IF_NONE, pricePct: 5 } : null })),
  } as unknown as BkAdvice;
  await c.store.saveAdvice(c.me.tenantId, advice);
}

test('打ち手: 見込みを残し、始めた月と 3 か月の平均を、締めてから比べる。数字は試算表と同じ', async () => {
  const c = await mid();
  const closed = (await c.store.listPeriods(c.me.tenantId)).at(-1)!.month;
  await read(c, closed);
  assert.deepEqual(ok(await c.service.moves.list(c.me)).choices, ['値上げする', '家賃を下げる']);
  const first = bkShiftMonth(closed, 1);
  const m = ok(await c.service.moves.choose(c.me, { title: '値上げする', start: first })).move;
  assert.ok(m.expected!.sales > m.before.sales && m.expected!.profit - m.before.profit === m.expected!.sales - m.before.sales, '値段だけを上げると、上がった分が利益になる');
  assert.deepEqual([m.checks, m.next], [[], first]);
  const bare = ok(await c.service.moves.choose(c.me, { title: '家賃' })).move;
  assert.deepEqual([bare.title, bare.expected, bare.start], ['家賃を下げる', null, '2027-01'], '言葉の一部でも 1 つに決まる。省けば来月から');
  assert.match('error' in (await c.service.moves.choose(c.me, { title: '値上げする', start: first })) ? 'はい' : '', /はい/, '2 度は選べない');

  // 始めた月を過去に動かして、締めた月の数字で比べる
  const old = (await c.store.listMoves(c.me.tenantId))[0]!;
  await c.store.deleteMove(c.me.tenantId, old.id);
  const start = bkShiftMonth(closed, -2);
  await c.store.addMove(c.me.tenantId, { ...old, start });
  const v = ok(await c.service.moves.list(c.me)).moves.find((x) => x.title === '値上げする')!;
  const months = (await c.service.decisionBooks.months(c.me)).filter((x) => x.month >= start && x.month <= closed);
  assert.deepEqual([v.checks.length, v.checks[0]!.to, v.checks[1]!.to, v.next, v.checks[0]!.lastYear], [2, start, closed, '', null]);
  assert.equal(v.checks[0]!.actual.sales, months[0]!.sales);
  assert.ok(Math.abs(v.checks[1]!.actual.sales - total(months.map((x) => x.sales)) / 3) <= 1);
});

test('秘書の道具: 要る欄は必須。決まらない名前は候補を返し、選んだものだけを比べ、削除できる', async () => {
  const c = await mid();
  assert.equal((await call(accountingChooseMove, c, { title: '値上げ', start: '来月' }))['available'], false, '読みがまだ無い');
  await read(c, (await c.store.listPeriods(c.me.tenantId)).at(-1)!.month, ['値上げする', '値上げと値下げを分ける']);
  for (const [t, key] of [[accountingBankDocs, 'request'], [accountingChooseMove, 'start'], [accountingDropMove, 'title']] as [Tool, string][]) assert.ok(validateToolArgs(t.args!, {}).some((p) => p.startsWith(key)), t.name);
  const two = await call(accountingChooseMove, c, { title: '値上げ', start: '来月' });
  assert.deepEqual([two['available'], two['choices']], [false, ['値上げする', '値上げと値下げを分ける']]);
  const one = await call(accountingChooseMove, c, { title: '値上げする', start: '来月' });
  assert.equal(one['available'], true, String(one['reason']));
  const list = await call(accountingMoves, c);
  assert.match(JSON.stringify(list['moves']), /まだ比べる月を締めていない/);
  assert.equal((await call(accountingDropMove, c, { title: '値上げする' }))['available'], true);
  assert.deepEqual((await call(accountingMoves, c))['moves'], []);
});

test('帳簿を見られない人は、資料も打ち手も、見ることも変えることもできない', async () => {
  const c = await mid();
  const other = { tenantId: c.me.tenantId, userId: 'other' };
  const b = c.service.bank;
  const m = c.service.moves;
  for (const r of await Promise.all([b.view(other), b.draft(other, { request: 'x' }), b.save(other, { business: 'x' }), b.file(other, 'pdf'), m.list(other), m.choose(other, { title: 'x' }), m.drop(other, { title: 'x' })])) assert.ok('error' in r);
  assert.equal((await c.store.listCash(c.me.tenantId)).has('bank'), false);
  assert.equal(bkMonthEnd('2027-02'), '2027-02-28');
});
