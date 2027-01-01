/**
 * @file 所得税の確定申告の処理の単体テスト（仕様書 第61.11節・第61.13節）。見られる人（事業主本人と許した人だけ）・答えの受け取り・足りない答え・
 * 作れないときの伝え方・控え・出した日・次の年への引き継ぎ・残す期間を過ぎた答えの削除と、データベースの行ごとの決まり。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_INCOME_ANSWERS, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, BK_SOLE_CLOSING_KINDS, bkDefaultAccounts, myNumberPeople, type AuditEvent, type BkIncomeAnswers, type TenantSettings } from '@m2office/shared';
import { AccountingService, MemoryAccountingStore, PostgresAccountingStore, type BkUser, type Repository } from '../src/index.js';
import { NO_DEADLINE } from '../src/accounting/deadlines.js';
import { line } from '../src/accounting/posting.js';
import { incomeBoxNo, incomeCsv } from '../src/accounting/returns/income-sheets.js';
import { incomeKeptUntil, purgeIncomeReturns } from '../src/accounting/returns/income-keep.js';
import { carryIncome, mergeIncome } from '../src/accounting/returns/income-service.js';
import { plain } from '../src/accounting/returns/pdf.js';
import { ACCOUNTING_TOOLS } from '../src/accounting/tools.js';
import { dbTest } from './db.js';
import { HOUSING } from './income-xtx-fixture.js';

const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };
const refused = (r: object): string => String((r as { error?: string }).error ?? '');
const T = 't1';
/** 事業主（帳簿の担当ではない）・会社の管理者（別の人）・経理の担当・家族・よその人。 */
const [boss, admin, acc, wife] = ['boss', 'admin', 'acc', 'wife'].map((userId): BkUser => ({ tenantId: T, userId })) as [BkUser, BkUser, BkUser, BkUser];

async function setup(form: 'sole' | 'corporation' = 'sole') {
  const settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, businessForm: form, legalName: '架空商店' },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: ['acc'], startMonth: '2026-01', taxpayer: 'exempt', taxRule: null, taxMethod: 'included', sole: { filing: 'blue', family: [{ name: '架空 花子', relation: '妻', monthly: 80_000, bonus: 0 }] } },
  };
  const user = (id: string, roles: string[]) => ({ id, email: `${id}@shop.example`, displayName: `架空 ${id}`, roles, status: 'active' });
  const users = [user('boss', ['member']), user('admin', ['admin']), user('acc', ['member']), user('wife', ['member'])];
  const audits: unknown[] = [];
  const sent: { userId: string; title: string; body: string }[] = [];
  const clock = { now: '2027-02-20T01:00:00Z' };
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings, saveTenantSettings: async () => undefined,
    listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS, createNotification: async (n: { userId: string; title: string; body: string }) => { sent.push(n); }, appendAudit: async (_t: string, a: unknown) => { audits.push(a); }, listUserCompartments: async () => [], listCompartments: async () => [], isCompartmentMember: async () => false,
  } as unknown as Repository;
  const store = new MemoryAccountingStore();
  /** 書類の読み取りで AI が返す文と、読んでいる間に起こること */
  const ai: { text: string; during?: () => Promise<unknown> } = { text: '' };
  const service = new AccountingService({
    store, repo, now: () => new Date(clock.now), files: { put: async () => undefined, get: async () => null, remove: async () => undefined },
    expenses: { listItems: async () => [] } as never, payroll: { listRuns: async () => [], listSlips: async () => [] } as never, employees: { listEmployees: async () => [] } as never,
    sales: { listDocs: async () => [], listOrders: async () => [] }, llmFor: async () => { if (!ai.text) throw new Error('AI は使わない'); return { name: 'gemini', complete: async () => ({ text: '', tokensUsed: 0 }), extractFromImage: async () => { await ai.during?.(); return { text: ai.text, tokensUsed: 1 }; } }; },
  });
  await store.saveAccounts(T, bkDefaultAccounts(form));
  const add = (date: string, party: string, lines: ReturnType<typeof line>) => store.addEntry(T, { date, party, memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines }, 'acc');
  await add('2026-03-10', '架空商事', [...line('debit', 'cash', 5_000_000), ...line('credit', 'sales', 5_000_000)]);
  await add('2026-04-10', '架空出版', [...line('debit', 'cash', 89_790), ...line('debit', 'owner-draw', 10_210), ...line('credit', 'sales', 100_000)]);
  return { service, store, users, audits, sent, clock, settings, ai, income: service.income };
}
const viewOf = async (s: Awaited<ReturnType<typeof setup>>, who: BkUser, year?: number) => { const r = ok(await s.income.view(who, year)); assert.ok('return' in r); return r.return; };
const save = async (s: Awaited<ReturnType<typeof setup>>, who: BkUser, answers: Partial<BkIncomeAnswers>, year = 2026) => ok(await s.income.answer(who, year, answers)).return;

test('見られる人: 事業主が決まるまでは管理者だけが決められ、決まった後は事業主本人と許した人だけ。管理者と経理の担当も見られない', async () => {
  const s = await setup();
  assert.equal(await s.service.roles(boss), null, '決まる前は、担当でない人に会計を出さない');
  const before = ok(await s.income.view(acc));
  assert.deepEqual('closed' in before && [before.closed.state, before.closed.canSet, before.closed.users], ['unset', false, []]);
  assert.match(refused(await s.income.setOwner(acc, 'acc')), /会社の管理者だけ/);
  assert.match(refused(await s.income.answer(admin, 2026, { prepaid: 1 })), /事業主本人/);
  ok(await s.income.setOwner(admin, 'boss'));

  // 決めた管理者も、中身は見られず、決め直せない
  for (const who of [admin, acc, wife]) {
    const r = await s.income.view(who);
    if (who === wife) assert.match(refused(r) || ('closed' in r ? r.closed.state : ''), /denied/);
    else assert.deepEqual('closed' in r && r.closed, { state: 'denied', canSet: false, me: who.userId, users: [] });
    for (const f of [s.income.answer(who, 2026, { prepaid: 1 }), s.income.download(who, 2026, 'pdf'), s.income.file(who, 2026, '2027-02-20'), s.income.saveFiler(who, { name: 'x' })]) assert.match(refused(await f), /事業主本人と、本人が許した人だけ/);
    assert.match(refused(await s.income.setOwner(who, who.userId)), /事業主本人だけ/);
    assert.match(refused(await s.income.allow(who, [who.userId])), /事業主本人だけ/);
  }
  assert.equal(ok(await s.service.overview(acc)).income, false, 'タブも出さない');

  // 事業主は帳簿の担当でなくても開ける。帳簿は見られない
  assert.deepEqual([(await s.service.roles(boss))?.officer, await s.service.canView(boss)], [false, false]);
  assert.equal(ok(await s.service.overview(boss)).income, true);
  assert.equal((await viewOf(s, boss)).year, 2026);

  // 許した人は、答えを見て入れられる。許す人は変えられない
  ok(await s.income.allow(boss, ['wife', 'boss', 'nobody']));
  assert.deepEqual((await viewOf(s, boss)).allowed, ['wife']);
  await save(s, wife, { prepaid: 30_000 });
  const seen = await viewOf(s, wife);
  assert.deepEqual([seen.answers.prepaid, seen.owner.mine, seen.allowed, seen.users], [30_000, false, [], []]);
  assert.match(refused(await s.income.allow(wife, ['wife', 'acc'])), /事業主本人だけ/);
});

test('事業主の交代: 前の事業主の答えは、新しい事業主に見えない。利用を止めた事業主のかわりは、管理者が決める', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  ok(await s.income.allow(boss, ['acc']));
  await save(s, boss, { medical: { ...DEFAULT_INCOME_ANSWERS.medical, kind: 'medical', notice: { listed: 500_000, paid: 500_000, covered: 0 } } });
  ok(await s.income.setOwner(boss, 'wife'));
  assert.equal((await viewOf(s, wife)).answers.medical.kind, 'none');
  for (const who of [boss, acc]) assert.equal('closed' in (await s.income.view(who)), true, who.userId);
  s.users.find((u) => u.id === 'wife')!.status = 'suspended';
  const r = ok(await s.income.view(admin));
  assert.deepEqual('closed' in r && [r.closed.state, r.closed.canSet, r.closed.users.map((u) => u.id)], ['unset', true, ['boss', 'admin', 'acc']]);
  ok(await s.income.setOwner(admin, 'boss'));
  assert.equal((await viewOf(s, boss)).answers.medical.notice.paid, 500_000, '戻れば、自分の答えはまた見える');
});

test('帳簿から作る: 収入・所得・源泉は帳簿から。足りない答えを暮らしの言葉で返し、そろえば控えと出した日を残せる', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  const first = await viewOf(s, boss);
  assert.deepEqual([first.books.sales, first.books.income, first.books.withheld], [5_100_000, 4_450_000, [{ party: '架空出版', received: 89_790, withheld: 10_210 }]]);
  assert.deepEqual([first.due, first.transferOn, first.stop], ['2027-03-15', '2027-04-23', '']);
  for (const word of [/生年月日/, /所在地を入れて.*架空出版/, /当てはまるもの/, /申告書に書く情報.*名前/, /決算書が、まだ下書き/]) assert.ok(first.todo.some((x) => word.test(x)), String(word));
  assert.ok(!first.todo.some((x) => /会社|法人番号/.test(x)), '個人の呼び方にする');
  assert.deepEqual([first.filer.name, first.answers.shop], ['', '架空商店'], '店の名前を本人の名前にせず、屋号のはじめの値にする');
  ok(await s.income.saveFiler(boss, { name: '架空 太一' }));

  const v = await save(s, boss, {
    birthDate: '1980-05-10', checked: true, payers: [{ party: '架空出版', address: '東京都架空区 1-1', withheld: null }], social: [{ label: '国民年金', amount: 210_000 }],
    relatives: [{ name: '架空 太郎', relation: '子', birthDate: '2009-04-01', pay: 0, pension: 0, other: 0, disability: 'none', cohabiting: true, address: '' }],
  });
  assert.equal(v.total!.withheld, 10_210);
  assert.equal(v.total!.sum, Math.floor((v.total!.tax - 10_210) / 100) * 100);
  assert.deepEqual(v.sheets[0]!.rows.map((r) => [r.label, r.cells![0]]), [['氏名', '架空 太一'], ['生年月日', '1980 年 5 月 10 日'], ['屋号・雅号', '架空商店']]);
  assert.ok(v.sheets.some((x) => x.id === '2-people' && x.rows[0]!.label === '架空 太郎'));
  assert.deepEqual(v.sheets.find((x) => x.id === '2-income')!.rows[0]!.cells, ['架空出版', '東京都架空区 1-1', 100_000, 10_210]);
  assert.match(refused(await s.income.file(boss, 2026, '2027-02-20')), /下書き/, '残りがあれば、出したことにしない');

  const pdf = ok(await s.income.download(boss, 2026, 'pdf'));
  assert.match(pdf.name, /^令和8年分.*確定申告書_下書き_控え\.pdf$/);
  assert.equal(new TextDecoder().decode(pdf.bytes.slice(0, 5)), '%PDF-');
  const csv = new TextDecoder().decode(ok(await s.income.download(boss, 2026, 'csv')).bytes);
  assert.match(csv, /㉕,基礎控除,/);
  assert.match(refused(await s.income.download(boss, 2026, 'xtx')), /下書き/, '答えがそろうまでは、e-Tax に読み込むファイルを作らない');
  assert.match(refused(await s.income.download(boss, 2026, 'constructor')), /ファイルの形/);

  // 帳簿の操作の記録と監査の記録に、中身と項目の名前を書かない
  const logs = JSON.stringify(s.audits);
  assert.ok(!/太郎|birthDate|relatives|social|架空出版/.test(logs), logs.slice(0, 300));
});

test('e-Tax に読み込むファイル: 帳簿を締めて答えがそろえば作れ、本人以外には渡さない。消費税のファイルは経理の担当が作る', async () => {
  const s = await setup();
  Object.assign(s.settings.accounting, { taxpayer: 'taxable', taxRule: 'general' });
  ok(await s.income.setOwner(admin, 'boss'));
  const person = { taxOffice: '01101', name: '架空 太一', nameKana: 'カクウ タイチ', postalCode: '100-0001', address: '東京都架空区架空町 1-2-3', phone: '03-1234-5678' };
  ok(await s.income.saveFiler(boss, person));
  for (let m = 1; m <= 12; m++) { const month = `2026-${String(m).padStart(2, '0')}`; assert.ok(await s.store.closeMonth(T, { month, status: 'closed', closedBy: 'acc', closedAt: '2027-01-10T00:00:00Z' }, await s.store.fingerprint(T, month))); }
  for (const k of BK_SOLE_CLOSING_KINDS) await s.service.closing.act(acc, '2026-12', k, 'none');
  const answers: Partial<BkIncomeAnswers> = {
    birthDate: '1980-05-10', job: '小売業', checked: true, payers: [{ party: '架空出版', address: '東京都架空区 1-1', withheld: null }], social: [{ label: '国民年金', amount: 210_000 }],
    life: [{ kind: 'newGeneral', company: '架空生命', amount: 60_000 }], gifts: [{ to: '架空市', kind: 'furusato', amount: 30_000, on: '2026-05-01', address: '架空県架空市 1' }], widow: 'widow', widowBy: 'death',
    medical: { kind: 'medical', notice: { listed: 200_000, paid: 200_000, covered: 0 }, bills: [{ person: '架空 太一', payee: '架空医院', kind: 'care', item: '', paid: 30_000, covered: 0 }], effort: null, effortBy: '' },
  };
  assert.deepEqual((await save(s, boss, answers)).todo, []);

  // 欠けると作れず、何が要るかを言う
  const gift = answers.gifts![0]!;
  const lacks: [Partial<BkIncomeAnswers>, RegExp][] = [
    [{ gifts: [{ ...gift, on: '2025-12-31' }] }, /寄附した日/], [{ gifts: [{ ...gift, address: '' }] }, /所在地/], [{ widowBy: null }, /寡婦になったわけ/], [{ life: [{ kind: 'care', company: '', amount: 1 }] }, /この年に払った額|会社の名前/], [{ small: [{ kind: 'ideco', amount: null }] }, /iDeCo.*この年に払った額/],
    [{ medical: { ...answers.medical!, bills: [{ ...answers.medical!.bills[0]!, payee: '' }] } }, /病院や薬局の名前/], [{ medical: { ...answers.medical!, kind: 'self' } }, /健康のための取組/], [{ job: '小売業😀' }, /書けない字/],
  ];
  for (const [lack, why] of lacks) {
    assert.ok((await save(s, boss, lack)).todo.some((x) => why.test(x)), String(why));
    assert.match(refused(await s.income.download(boss, 2026, 'xtx')), why);
    await save(s, boss, { small: [], ...answers });
  }

  for (const who of [admin, acc, wife]) assert.match(refused(await s.income.download(who, 2026, 'xtx')), /事業主本人と、本人が許した人だけ/);
  const file = ok(await s.income.download(boss, 2026, 'xtx'));
  assert.deepEqual([file.name.endsWith('確定申告書.xtx'), file.mime], [true, 'application/xml']);
  assert.match(file.notes.join('。'), /5 年間/);
  const xml = new TextDecoder().decode(file.bytes);
  for (const x of ['<RKO0010 ', '<KOA020 ', '<KOA210 ', '<KOB560 ', '<KOE040 ', '<KOE070 ', '架空 太一', '架空生命']) assert.ok(xml.includes(x), x);
  assert.ok(!/太一|架空生命|架空市/.test(JSON.stringify(s.audits)), '操作の記録に、中身を残さない');

  // 消費税は、帳簿の担当の画面から
  ok(await s.service.returns.answer(acc, '2026-12', { baseSales: 12_000_000, checked: true }));
  ok(await s.service.returns.saveFiler(acc, person));
  const ct = ok(await s.service.returns.view(acc, '2026-12')).return;
  assert.deepEqual(ct.todo, []);
  const tax = ok(await s.service.returns.download(acc, '2026-12', 'xtx'));
  const text = new TextDecoder().decode(tax.bytes);
  assert.ok(text.includes('<RSH0010 ') && text.includes('架空商店') && text.includes('架空 太一'));
  assert.deepEqual([myNumberPeople(xml), myNumberPeople(text)], [[{ name: '架空 太一', owner: true }], [{ name: '架空 太一', owner: true }]], '番号を書く場所は空で返す');
});

test('出した日: そろっていれば残せ、後で数字が変わったら知らせ、消せる', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  await save(s, boss, { birthDate: '1980-05-10' });
  // 決算と会社の情報はほかのテストで確かめる。ここは出したときの値を直接置く
  const boxes = { 12: 1 };
  await s.store.saveIncome(T, 'boss', 'boss', 2026, { answers: { birthDate: '1980-05-10' }, filed: { on: '2027-02-18', boxes } });
  const v = await viewOf(s, boss);
  assert.deepEqual([v.answers.filed, v.changed], [{ on: '2027-02-18' }, true]);
  await save(s, boss, { prepaid: 1_000 });
  assert.deepEqual((await viewOf(s, boss)).answers.filed, { on: '2027-02-18' }, '答えを直しても、出した日は残る');
  assert.match(refused(await s.income.file(boss, 2026, '2026-12-31')), /出した日/);
  assert.match(refused(await s.income.file(boss, 2026, '2027-02-21')), /出した日/, 'これからの日は受けない');
  assert.equal(ok(await s.income.file(boss, 2026, null)).return.answers.filed, null);
});

test('赤字と住宅ローン: 前の年の控えの残りを引き継ぎ、期限と繰戻しの目安を伝える。残高だけは毎年聞く。前に外した言葉は捨てて聞き直す', async () => {
  const s = await setup();
  s.clock.now = '2027-02-01T01:00:00Z';
  ok(await s.income.setOwner(admin, 'boss'));
  // 前の年に出した申告の控え（この会計を始める前の年は画面に出ないが、引き継ぎには使う）
  const old = { ...structuredClone(DEFAULT_INCOME_ANSWERS), birthDate: '1980-05-10', housing: HOUSING, specials: ['loss'], checked: true };
  await s.store.saveIncome(T, 'boss', 'boss', 2025, { answers: old as never, filed: { on: '2026-03-10', boxes: { next1: 300_000, next0: 1_000_000 } } });
  const v = await viewOf(s, boss);
  assert.deepEqual(v.losses, { list: [{ year: 2024, amount: 300_000 }, { year: 2025, amount: 1_000_000 }], filed: true });
  assert.match(v.notes.join('\n'), /前の年までの赤字から 1,300,000 円を、今年の所得から引きました/);
  assert.deepEqual([v.answers.housing!.house.price, v.answers.housing!.loans.map((l) => [l.original, l.balance, l.certifiedOn])], [24_000_000, [[25_000_000, null, null], [3_000_000, null, null]]]);
  assert.ok(v.todo.some((x) => /架空銀行 本店.*2026 年 12 月 31 日の残高/.test(x)));
  assert.deepEqual(v.answers.specials, [], '無くなった言葉は捨てる');
  // 手で入れた赤字より、控えが優先する
  assert.deepEqual((await save(s, boss, { losses: [{ year: 2025, amount: 9 }], housing: { ...HOUSING, loans: [{ ...HOUSING.loans[0]!, lender: '', balance: 1 }] } })).losses.list.map((l) => l.amount), [300_000, 1_000_000]);
  assert.ok((await viewOf(s, boss)).todo.some((x) => /銀行の名前/.test(x)));
  // 引いた額と、引ききれない分のことを伝える。ふるさと納税に、税額から引く種類は付かない
  const both = await save(s, boss, { housing: { ...HOUSING, loans: [{ ...HOUSING.loans[0]!, balance: 20_000_000 }] }, gifts: [{ to: '架空市', kind: 'furusato', amount: 10_000, on: '2026-05-01', address: '', credit: 'party' }] });
  assert.match(both.notes.join('\n'), /住宅ローン控除 105,000 円を、所得税から引きました/);
  assert.equal(both.answers.gifts[0]!.credit, null);
  await save(s, boss, { housing: null });

  // 今年も赤字になった。期限の知らせに、赤字が使えなくなることを書く
  await s.store.addEntry(T, { date: '2026-05-10', party: '架空建設', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [...line('debit', 'repair', 9_000_000), ...line('credit', 'cash', 9_000_000)] }, 'acc');
  const loss = await viewOf(s, boss);
  assert.match(loss.notes.join('\n'), /3 月 15 日までに申告すれば、次の 3 年の所得から引けます/);
  assert.ok(loss.sheets.some((x) => x.title === '第四表　損失額の計算'));
  const due = (await s.service.ownerDeadlines.make(boss))!.rows.map((r) => r.item).find((i) => i.kind === 'income-return')!;
  assert.match(due.miss, /赤字/);
});

test('作れないときは、早く伝えて申告書を出さない: 当てはまるもの・赤字・決まりの無い年・法人の会社', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  const v = await save(s, boss, { specials: ['property', 'nothing' as never], checked: true });
  assert.match(v.stop, /不動産所得.*まだ作れません.*作成コーナー/);
  assert.deepEqual([v.total, v.sheets, v.todo, v.answers.checked, v.answers.specials], [null, [], [], false, ['property']]);
  assert.match(refused(await s.income.download(boss, 2026, 'pdf')), /不動産所得/);
  await save(s, boss, { specials: [] });
  await s.store.addEntry(T, { date: '2026-05-10', party: '架空建設', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [...line('debit', 'repair', 9_000_000), ...line('credit', 'cash', 9_000_000)] }, 'acc');
  assert.equal((await viewOf(s, boss)).stop, '', '青色の赤字は、第四表で繰り越せる');
  s.settings.accounting.sole.filing = 'white';
  assert.match((await viewOf(s, boss)).stop, /赤字.*白色申告では.*繰り越せません/);
  s.settings.accounting.sole.filing = 'blue';
  assert.match((await viewOf(s, boss, 2027)).stop, /令和 9 年分の申告書の決まりは、まだ入っていません/);
  for (const year of [2025, 2028, 'x']) assert.match(refused(await s.income.view(boss, year)), /年を選んで/);
  assert.match(refused(await s.income.answer(boss, undefined, {})), /年を選んで/);
  const c = await setup('corporation');
  assert.match(refused(await c.income.view(admin)), /個人事業会計/);
  assert.equal(await c.service.roles(boss), null);
});

test('家族の従業員は、配偶者控除・扶養控除に入れられない。生年月日と月数を聞く', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  await s.store.addEntry(T, { date: '2026-06-25', party: '', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [...line('debit', 'family-salary', 960_000), ...line('credit', 'cash', 960_000)] }, 'acc');
  const spouse = { name: '架空花子', relation: '', birthDate: '1982-01-01', pay: 960_000, pension: 0, other: 0, disability: 'none' as const, cohabiting: true, address: '' };
  const v = await save(s, boss, { spouse });
  assert.ok(v.todo.some((x) => /配偶者控除・扶養控除は受けられません/.test(x)));
  assert.ok(v.todo.some((x) => /架空 花子さんの、生年月日・働いた月数を/.test(x)));
  const w = await save(s, boss, { spouse: null, workers: [{ name: '架空 花子', birthDate: '1982-01-01', months: 12, amount: null }] });
  assert.ok(!w.todo.some((x) => /花子/.test(x)));
  assert.deepEqual(w.sheets.find((x) => x.id === '2-workers')!.rows[0]!.cells, ['妻', '1982 年 1 月 1 日', '12 か月', 960_000]);
  assert.equal(w.sheets.flatMap((x) => x.rows).find((r) => r.no === '(58)')?.c, 960_000);
});

test('答えの受け取り: 読めない形は捨て、渡さなかった項目は変えない。次の年へは、人と名前だけを引き継ぎ、額は聞き直す', () => {
  const cur = mergeIncome(DEFAULT_INCOME_ANSWERS, {
    birthDate: '1980-05-10', social: [{ label: '国民年金', amount: '210,000' }, { label: 'x', amount: null }], prepaid: -5, disability: 'constructor', gifts: [{ to: '架空市', kind: 'toString', amount: 30_000 }],
    spouse: { name: '架空花子', birthDate: '1982-02-30', pay: 1_000_000, relation: '姉' }, slips: [{ kind: 'pension', pay: 1.5 }], medical: { kind: 'none', notice: { paid: 5 } }, small: [{ kind: 'toString', amount: 1 }], life: { newGeneral: 5 }, earthquake: [{ kind: 'x', company: 'あ'.repeat(99), amount: '9,000' }], widow: 'widow', widowBy: 'x', unknown: 1, workers: [{ name: '架空次郎', months: 99, amount: 1 }],
  });
  assert.deepEqual([cur.birthDate, cur.social[0]!.amount, cur.social[1]!.amount, cur.prepaid, cur.disability, cur.gifts[0]!.kind, cur.slips[0]!.pay, cur.medical.notice.paid, cur.workers[0]!.months], ['1980-05-10', 210_000, null, 0, 'none', 'other', 0, 0, 12]);
  assert.deepEqual([cur.small, cur.life, cur.earthquake[0]!.kind, cur.earthquake[0]!.company.length, cur.earthquake[0]!.amount, cur.widowBy], [[{ kind: 'mutual', amount: 1 }], [], 'quake', 30, 9_000, null]);
  assert.deepEqual([cur.spouse!.relation, cur.spouse!.birthDate, 'unknown' in cur], ['配偶者', null, false]);
  assert.equal(mergeIncome(cur, { job: '小売' }).birthDate, '1980-05-10');
  const next = carryIncome({ ...cur, checked: true });
  assert.deepEqual([next.birthDate, next.spouse!.name, next.spouse!.pay, next.social[0], next.small[0], next.earthquake[0]!.amount, next.gifts, next.slips, next.checked], ['1980-05-10', '架空花子', null, { label: '国民年金', amount: null }, { kind: 'mutual', amount: null }, null, [], [], false]);
});

test('欄の番号と CSV: 様式と同じ書き方にし、式として動く文字を無くす', () => {
  assert.deepEqual(['1', '20', '21', '35', '36', '50', '51', 'ア', 'サ'].map(incomeBoxNo), ['①', '⑳', '㉑', '㉟', '㊱', '㊿', '(51)', '㋐', '㋚']);
  assert.equal(plain('㋐ ㋚ ⑫ ㉑ ㉟ ㊱ ㊿ (51)'), '(ア) (サ) ⑫ (21) (35) (36) (50) (51)', '控えの字体に無い字を残さない');
  const csv = incomeCsv('題', [{ id: 'x', title: '表', split: false, cols: ['額'], rows: [{ no: '', label: '=HYPERLINK("a")', a: null, b: null, c: null, how: '', cells: [-5] }] }]);
  assert.match(csv, /"'=HYPERLINK\(""a""\)",-5/);
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

/** 秘書の道具を呼ぶ。渡されたファイルは `files` から読み、消したものを `gone` に残す。 */
function toolsOf(s: Awaited<ReturnType<typeof setup>>, who: BkUser, over: Record<string, unknown> = {}) {
  const gone: string[] = [];
  const meta = { id: 'f-1', tenantId: T, ownerUserId: who.userId, name: '証明書.jpg', kind: 'jpeg', mime: 'image/jpeg', size: 3, sha256: '', origin: 'upload', runId: null, createdAt: '' };
  const ctx = {
    tenantId: T, userId: who.userId, accounting: { service: s.service }, repo: { getFile: async (_t: string, id: string) => (id === 'f-1' && !gone.includes('row') ? meta : null), deleteFile: async () => { gone.push('row'); }, listApprovalsForFileInput: async () => [] },
    files: { get: async () => new Uint8Array([1, 2, 3]), remove: async () => { gone.push('bytes'); } }, ...over,
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => await ACCOUNTING_TOOLS.find((t) => t.name === name)!.invoke(args, ctx as never) as Record<string, any>;
  return { call, gone };
}

test('秘書の道具: 事業主と許した人だけが使える。管理者・経理の担当・拡張機能の業務には、中身があるかも返さない', async () => {
  const s = await setup();
  assert.match((await toolsOf(s, boss).call('accounting.income'))['reason'], /事業主が、まだ決まっていません。会社の管理者が/);
  ok(await s.income.setOwner(admin, 'boss'));
  await save(s, boss, { social: [{ label: '国民年金', amount: 210_000 }] });
  const all: [string, Record<string, unknown>][] = [['accounting.income', {}], ['accounting.income_answer', { item: 'social', name: '国民年金', amount: 1, action: 'replace' }], ['accounting.income_proof', { fileId: 'f-1' }]];
  for (const who of [admin, acc, wife]) for (const [name, args] of all) {
    const r = await toolsOf(s, who).call(name, args);
    assert.deepEqual([r['available'], Object.keys(r).sort()], [false, ['available', 'reason']], `${who.userId} ${name}`);
    assert.ok(!/国民年金|210/.test(JSON.stringify(r)));
  }
  for (const extensionOrigin of ['official', 'private']) for (const [name, args] of all) assert.equal((await toolsOf(s, boss, { extensionOrigin }).call(name, args))['available'], false, `${extensionOrigin} ${name}`);
  assert.equal((await toolsOf(s, boss, { extensionOrigin: 'builtin' }).call('accounting.income'))['available'], true);
  ok(await s.income.allow(boss, ['wife']));
  assert.equal((await toolsOf(s, wife).call('accounting.income'))['available'], true, '許した人は使える');
  assert.equal((await viewOf(s, boss)).answers.social[0]!.amount, 210_000);
});

test('秘書の道具: 会話で入れた答えが申告書に入る。足りなければ何も変えず、記録には中身を残さない。出した年は変えない', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  const t = toolsOf(s, boss);
  const first = await t.call('accounting.income');
  assert.deepEqual([first['year'], first['year_name'], first['path'], first['specials'].length, first['total'].draft], [2026, '令和 8 年分（2026 年）', '/sole-accounting/income', 10, true]);
  assert.ok(first['todo'].some((x: string) => /生年月日/.test(x)));
  assert.ok(first['deadlines'].some((d: { title: string; by: string }) => /確定申告/.test(d.title) && d.by === '2027-03-15'));

  assert.match((await t.call('accounting.income_answer', { item: 'medical_notice', paid: 120_000 }))['ask'], /戻った額/);
  assert.equal((await viewOf(s, boss)).answers.medical.kind, 'none', '聞いている間は、何も入れない');
  const before = first['total'];
  const r = await t.call('accounting.income_answer', { item: 'social', name: '国民年金', amount: 210_000 });
  assert.equal(r['done'], '国民年金 210,000 円を入れました');
  assert.ok(r['total'].amount !== before.amount, '額は、決まった計算をし直したもの');
  const v = await viewOf(s, boss);
  assert.deepEqual([v.answers.social, Math.abs(v.total!.sum)], [[{ label: '国民年金', amount: 210_000 }], r['total'].amount]);
  // 相手の所在地は帳簿の相手に付く
  await t.call('accounting.income_answer', { item: 'payer', name: '架空出版', address: '東京都架空区 1-1' });
  assert.equal((await viewOf(s, boss)).answers.payers[0]!.address, '東京都架空区 1-1');
  assert.ok(!/国民年金|social|210/.test(JSON.stringify(s.audits)));

  const special = await t.call('accounting.income_answer', { item: 'special', kind: 'housing' });
  assert.ok(special['stop'] && !special['total'], '作れないときは、途中の額も返さない');
  await t.call('accounting.income_answer', { item: 'special', kind: 'housing', action: 'remove' });

  // 出した日が入った年は、秘書からは変えない
  const cur = (await s.store.getIncome(T, 'boss', 'boss', 2026))!;
  await s.store.saveIncome(T, 'boss', 'boss', 2026, { ...cur, filed: { on: '2027-02-18', boxes: {} } });
  assert.match((await t.call('accounting.income_answer', { item: 'prepaid', amount: 1, year: 2026 }))['reason'], /2027-02-18 に出した/);
  assert.match((await t.call('accounting.income_proof', { fileId: 'f-1', year: 2026 }))['reason'], /出した/);
  assert.equal((await t.call('accounting.income'))['year'], 2027, '前の年を出し終えたら、今年の分にする');
});

test('秘書の道具: 年を言われなければ、4 月までは前の年、その後は今年の分にする', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  const t = toolsOf(s, boss);
  for (const [now, year] of [['2026-12-24T01:00:00Z', 2026], ['2027-04-30T01:00:00Z', 2026], ['2027-05-01T01:00:00Z', 2027]] as const) { s.clock.now = now; assert.equal((await t.call('accounting.income'))['year'], year, now); }
  assert.match((await t.call('accounting.income', { year: 2024 }))['reason'], /2026 年から/);
});

test('秘書の道具: 証明書は読めたら消し、読めなければ残して渡し直さずに済むようにする', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  const t = toolsOf(s, boss);
  assert.equal((await t.call('accounting.income_proof', { fileId: 'f-1' }))['available'], false);
  assert.deepEqual(t.gone, []);
  s.ai.text = JSON.stringify({ documents: [{ type: 'social', year: '令和8年分', name: '国民年金', issuer: '日本年金機構', certified: 210_000, rest: null, yearly: null }], myNumber: false });
  const r = await t.call('accounting.income_proof', { fileId: 'f-1' });
  assert.equal(r['available'], true, JSON.stringify(r));
  assert.deepEqual(t.gone, ['row', 'bytes'], '書類は残さない');
  assert.match((await t.call('accounting.income_proof', { fileId: 'f-1' }))['reason'], /見つかりません/);
});

test('残す期間: 申告の期限から 7 年が過ぎた 3 月の終わりまで。遅れて出した年は、出した日から 7 年', () => {
  assert.deepEqual([incomeKeptUntil(2026, null), incomeKeptUntil(2026, '2027-02-20'), incomeKeptUntil(2026, '2027-03-31')], ['2034-03-31', '2034-03-31', '2034-03-31']);
  assert.deepEqual([incomeKeptUntil(2026, '2031-12-20'), incomeKeptUntil(2026, '2028-02-29')], ['2038-12-20', '2035-02-28']);
});

test('残す期間を過ぎた年: 年の一覧から外れ、開くことも入れることもできない。30 日前に 1 度だけ、事業主と許した人に知らせる', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  ok(await s.income.allow(boss, ['wife']));
  await save(s, boss, { social: [{ label: '国民年金', amount: 210_000 }] });
  const notices = async (now: string) => { s.clock.now = now; const n = s.sent.length; await s.service.tick(T); return s.sent.slice(n).filter((m) => /消します/.test(m.body)); };
  assert.deepEqual(await notices('2034-03-01T01:00:00Z'), [], '31 日前には、まだ知らせない');
  const sent = await notices('2034-03-02T01:00:00Z');
  assert.deepEqual([...new Set(sent.map((m) => m.userId))].sort(), ['boss', 'wife']);
  assert.match(sent[0]!.body, /2026 年分の確定申告の答えは、4 月 1 日に消します。[\s\S]*控え（PDF）/);
  assert.ok(!/国民年金|210/.test(sent[0]!.body));
  assert.deepEqual(await notices('2034-03-03T01:00:00Z'), [], '同じ年は 1 度だけ');
  assert.deepEqual(await notices('2034-03-31T01:00:00Z'), []);
  assert.ok((await viewOf(s, boss, 2026)).years.includes('2026-12'), '最後の日までは開ける');

  // 期間を過ぎても、答えが残っている間（消す見回りの前）は開ける。消した後は、年の一覧に出さない
  s.clock.now = '2034-04-01T01:00:00Z';
  assert.ok((await viewOf(s, boss, 2026)).years.includes('2026-12'));
  (s.store as unknown as { incomes: Map<string, unknown> }).incomes.clear();
  const v = await viewOf(s, boss, 2033);
  assert.deepEqual([v.years.includes('2026-12'), v.years.at(-1)], [false, '2027-12']);
  assert.ok('error' in await s.income.answer(boss, 2026, { prepaid: 1 }), '消した年には入れられない');
  assert.match((await toolsOf(s, boss).call('accounting.income', { year: 2026 }))['reason'], /令和 8 年分の確定申告の答えは、残す期間（申告の期限から 7 年）が過ぎたので消しました/);
});

test('消す見回り: 会社ごとに消し、記録には年だけを残す。1 社で失敗しても、ほかの会社は続ける', async () => {
  const store = new MemoryAccountingStore();
  const a = { answers: { job: '小売業' }, filed: null };
  for (const [t, owner, year] of [['a', 'old', 2010], ['a', 'boss', 2010], ['a', 'boss', 2011], ['c', 'x', new Date().getUTCFullYear()]] as const) await store.saveIncome(t, owner, owner, year, a);
  await store.claimIncomeDeadline('a', 'boss', 'prepay:2011-07', '1');
  const audits: AuditEvent[] = [];
  const failed: string[] = [];
  const repo = { listTenantIds: async () => ['b', 'a', 'c'], appendAudit: async (e: AuditEvent) => { audits.push(e); } };
  const n = await purgeIncomeReturns(repo, { purgeIncome: async (t) => { if (t === 'b') throw new Error('x'); return store.purgeIncome(t); } }, (t) => failed.push(t));
  assert.deepEqual([n, failed], [3, ['b']]);
  assert.deepEqual(audits.map((e) => [e.tenantId, e.action, e.actorType, e.detail]), [['a', 'accounting.income.expire', 'system', { years: [2010, 2011] }]]);
  assert.deepEqual([await store.listIncomeDeadlines('a', 'boss', 'boss'), (await store.incomeYears('c', 'x', 'x')).length], [[], 1]);
});

dbTest('置き場（PostgreSQL）: 確定申告の行は、事業主本人と許した人の問い合わせにだけ返る。ほかの会社・ほかの人・許しを外した人には 1 行も返らず、書けない', { url: OWNER, migration: 281, ready: (c) => c.query('select filed from bk_income_returns limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const app = new pg.Client({ connectionString: APP });
  const [a, b] = [`t-bki-${randomUUID().slice(0, 8)}`, `t-bki-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP);
  try {
    await app.connect();
    for (const t of [a, b]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    assert.equal(await store.getOwner(a), null);
    assert.equal(await store.setOwner(a, { userId: 'boss', allowed: [] }, null, 'admin'), true);
    assert.equal(await store.setOwner(a, { userId: 'acc', allowed: [] }, null, 'acc'), false, '2 人目は決められない');
    assert.equal(await store.setOwner(a, { userId: 'boss', allowed: ['wife'] }, 'boss', 'boss'), true);
    const d = { answers: { prepaid: 5 }, filed: { on: '2027-02-20', boxes: { 12: 3 } } };
    await store.saveIncome(a, 'boss', 'boss', 2026, d);
    await store.saveIncome(a, 'wife', 'boss', 2026, d);
    assert.deepEqual(await store.getIncome(a, 'boss', 'boss', 2026), d);
    assert.deepEqual(await store.getIncome(a, 'wife', 'boss', 2026), d);
    assert.equal(await store.getIncome(a, 'admin', 'boss', 2026), null);
    assert.equal(await store.getIncome(b, 'boss', 'boss', 2026), null);
    await assert.rejects(store.saveIncome(a, 'admin', 'boss', 2027, d), /row-level security/);
    assert.equal(await store.setOwner(a, { userId: 'boss', allowed: [] }, 'boss', 'boss'), true);
    assert.equal(await store.getIncome(a, 'wife', 'boss', 2026), null, '許しを外すと、すぐ見えなくなる');
    // 見る人を決めない問い合わせ（作り間違い）にも返さない
    await app.query('begin');
    await app.query(`select set_config('app.tenant_id', $1, true)`, [a]);
    assert.equal((await app.query('select 1 from bk_income_returns')).rowCount, 0);
    await app.query('rollback');
  } finally {
    for (const t of [a, b]) await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await app.end();
    await owner.end();
  }
});

test('書類の読み取り: 見られる人だけが使え、読んだ値が答えに入る。読んでいる間に変わった答えは消さず、中身は記録に残さない', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  ok(await s.income.saveFiler(boss, { name: '架空 太一' }));
  const file = { bytes: new Uint8Array([1]), mimeType: 'image/png' };
  assert.match(refused(await s.income.readProof(boss, 2026, file)), /もう一度読み込んで/, 'AI が落ちても、わけを返す');
  s.ai.text = JSON.stringify({ documents: [{ type: 'social', year: '令和8年分', label: '国民年金', certified: 203_760, rest: null, yearly: null }, { type: 'fee', year: '令和8年分', payer: '架空出版', address: '架空県架空市', pay: 100_000, tax: 10_210 }], myNumber: false });
  for (const who of [admin, acc, wife]) assert.match(refused(await s.income.readProof(who, 2026, file)), /事業主本人/);
  assert.match(refused(await s.income.readProof(boss, 1999, file)), /年を選んで/);
  s.audits.length = 0;
  s.ai.during = () => save(s, boss, { job: '架空の職業' });
  const r = ok(await s.income.readProof(boss, 2026, file));
  assert.deepEqual([r.read.done.length, r.return.answers.social, r.return.answers.job, r.return.answers.payers[0]?.address], [2, [{ label: '国民年金', amount: 203_760 }], '架空の職業', '架空県架空市']);
  assert.ok(!r.return.todo.some((x) => x.includes('架空出版')));
  assert.ok(!/国民年金|203/.test(JSON.stringify(s.audits)), '記録に中身を残さない');
  delete s.ai.during;
  assert.equal(ok(await s.income.readProof(boss, 2026, file)).return.answers.social.length, 1, '2 度読んでも増えない');
});

test('期限: 所得税のものは事業主と許した人だけに見せて知らせ、帳簿の担当には中身も記録も渡さない', async () => {
  const s = await setup();
  const kinds = async (who: BkUser) => { const r = await s.service.deadlines.view(who); return 'error' in r ? 'refused' : [...new Set(r.deadlines.items.map((i) => i.kind))].sort(); };
  const tick = async (now: string) => { s.clock.now = now; const n = s.sent.length; await s.service.tick(T); await s.service.tick(T); return s.sent.slice(n).filter((m) => /期限/.test(m.title)); };

  // 事業主が決まるまでは、管理者に確定申告の期限だけ
  const first = await tick('2027-02-20T01:00:00Z');
  assert.deepEqual(first.map((m) => [m.userId, m.title]), [['admin', '所得税の確定申告の期限は 3 月 15 日です']]);
  assert.match(first[0]!.body, /事業主を決めて/);
  assert.match(first[0]!.body, /\/sole-accounting\/income/);
  assert.deepEqual(await kinds(acc), ['food-taxable'], '免税の事業に出る、消費税の特例だけ');
  ok(await s.income.setOwner(admin, 'boss'));
  ok(await s.income.allow(boss, ['wife']));

  // 出した申告書の額から、予定納税が要ると分かる
  await s.store.saveIncome(T, 'boss', 'boss', 2026, { answers: {}, filed: { on: '2027-02-20', boxes: { 50: 300_000 } } });
  assert.deepEqual(await kinds(boss), ['income-return', 'prepay']);
  assert.deepEqual(await kinds(wife), ['income-return', 'prepay']);
  assert.deepEqual([await kinds(acc), await kinds(admin)], [['food-taxable'], 'refused']);
  const july = await tick('2027-07-10T01:00:00Z');
  assert.deepEqual(july.map((m) => m.userId).sort(), ['boss', 'wife']);
  assert.match(july[0]!.title, /予定納税（第 1 期）の期限は 8 月 2 日/);
  assert.doesNotMatch(july[0]!.body, /円/, '知らせに額を書かない');
  assert.deepEqual(await tick('2027-07-11T01:00:00Z'), [], '同じ段は 1 度だけ');

  // 出したことにできるのは、見られる人だけ。操作の記録には、期限の名前を残さない
  for (const who of [acc, admin]) assert.match(refused(await s.service.deadlines.mark(who, { key: 'prepay:2027-07', action: 'done' })), /いまの一覧にありません/);
  const marked = ok(await s.service.deadlines.mark(wife, { key: 'prepay:2027-07', action: 'done', on: '2027-07-10' })).deadlines;
  assert.equal(marked.items.find((i) => i.key === 'prepay:2027-07')!.state, 'done');
  assert.doesNotMatch(JSON.stringify([await s.store.listEvents(T), s.audits, await s.store.listDeadlines(T)]), /prepay/);
  assert.deepEqual(await s.store.listIncomeDeadlines(T, 'acc', 'boss'), []);

  // 秘書の道具: 予定納税は、事業主にも返さない。帳簿の担当のブリーフには、事業主の期限を出さない
  const call = (name: string, args: object, userId: string) => ACCOUNTING_TOOLS.find((t) => t.name === name)!.invoke(args as Record<string, unknown>, { tenantId: T, userId, accounting: { service: s.service } } as never) as Promise<Record<string, unknown>>;
  s.clock.now = '2027-10-30T01:00:00Z';
  const mine = await call('accounting.deadlines', { days: 366 }, 'boss');
  assert.doesNotMatch(JSON.stringify(mine['items']), /予定納税|prepay/);
  assert.deepEqual([mine['path'], /予定納税/.test(String(mine['hidden']))], ['/sole-accounting/income', true]);
  assert.equal((await call('accounting.deadlines', { days: 7, brief: true }, 'boss'))['available'], true, '事業主のブリーフにも出る');
  assert.doesNotMatch(JSON.stringify(await call('accounting.deadlines', { days: 366 }, 'acc')), /確定申告/);
  assert.equal((await call('accounting.filed', { kind: 'prepay', action: 'done' }, 'boss'))['available'], false);
});

test('期限: 帳簿の担当が事業主なら、同じ日のものは 1 通。法人の会社では、法人税の期限のまま', async () => {
  const s = await setup();
  Object.assign(s.settings.accounting, { taxpayer: 'taxable', taxRule: 'general' });
  ok(await s.income.setOwner(admin, 'acc'));
  s.clock.now = '2027-03-01T01:00:00Z';
  await s.service.tick(T);
  const mine = s.sent.filter((m) => /期限/.test(m.title));
  assert.deepEqual(mine.map((m) => m.userId), ['acc']);
  assert.match(mine[0]!.body, /消費税の申告[\s\S]*所得税の確定申告[\s\S]*\/sole-accounting\/income/);
  assert.doesNotMatch(mine[0]!.body, /法人税/);
  const corp = await setup('corporation');
  const kinds = ok(await corp.service.deadlines.view(acc)).deadlines.items.map((i) => i.kind);
  assert.ok(kinds.includes('corporate-return') && !kinds.includes('income-return'));
});

dbTest('置き場（PostgreSQL）: 事業主の期限も、事業主本人と許した人の問い合わせにだけ返る。同じ段は 1 度だけ', { url: OWNER, migration: 282, ready: (c) => c.query('select key from bk_income_deadlines limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const t = `t-bkd-${randomUUID().slice(0, 8)}`;
  const store = new PostgresAccountingStore(APP);
  try {
    await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    assert.equal(await store.setOwner(t, { userId: 'boss', allowed: ['wife'] }, null, 'admin'), true);
    const data = { ...NO_DEADLINE, status: 'done' as const, on: '2027-02-20' };
    assert.deepEqual([await store.claimIncomeDeadline(t, 'boss', 'prepay:2027-07', '1'), await store.claimIncomeDeadline(t, 'boss', 'prepay:2027-07', '1'), await store.claimIncomeDeadline(t, 'boss', 'prepay:2027-07', '2'), await store.claimIncomeDeadline(t, 'boss', 'prepay:2027-07', '1')], [true, false, true, false]);
    await store.saveIncomeDeadline(t, 'wife', 'boss', 'prepay:2027-07', data);
    for (const who of ['boss', 'wife']) assert.deepEqual(await store.listIncomeDeadlines(t, who, 'boss'), [{ key: 'prepay:2027-07', data, notified: ['1', '2'] }]);
    assert.deepEqual(await store.listIncomeDeadlines(t, 'acc', 'boss'), []);
    await assert.rejects(store.saveIncomeDeadline(t, 'acc', 'boss', 'prepay:2027-11', data), /row-level security/);
    assert.deepEqual(await store.listDeadlines(t), [], '帳簿の期限の表には残らない');
  } finally {
    await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
  }
});

dbTest('置き場（PostgreSQL）: 残す期間を過ぎた答えだけを、前の事業主の分も消す。アプリからは直接消せない', { url: OWNER, migration: 283, ready: (c) => c.query("select m2o_income_kept_until(2026, null)") }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const app = new pg.Pool({ connectionString: APP, max: 1 });
  const [t, other] = [`t-bkk-${randomUUID().slice(0, 8)}`, `t-bkk-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP);
  const now = new Date().getUTCFullYear();
  try {
    // 決まりが、プログラムとデータベースで同じ日になる
    for (const [year, on] of [[2026, null], [2026, '2027-02-20'], [2026, '2031-12-20'], [2026, '2028-02-29'], [2015, '2016-04-01'], [2026, 'x']] as const) {
      const r = await owner.query<{ d: string }>('select m2o_income_kept_until($1, $2)::text as d', [year, on]);
      assert.equal(r.rows[0]!.d, incomeKeptUntil(year, on === 'x' ? null : on), `${year} ${on}`);
    }
    for (const x of [t, other]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [x]);
    await store.setOwner(t, { userId: 'boss', allowed: [] }, null, 'admin');
    const a = (on: string | null) => ({ answers: { job: '小売業' }, filed: on ? { on, boxes: { 50: 1 } } : null });
    await store.saveIncome(t, 'boss', 'boss', 2010, a('2011-03-01'));
    await store.saveIncome(t, 'boss', 'boss', 2011, a(`${now - 2}-06-01`));
    await store.saveIncome(t, 'boss', 'boss', now - 1, a(null));
    await store.saveIncome(t, 'former', 'former', 2012, a(null));
    await store.saveIncome(other, 'boss', 'boss', 2010, a(null));
    for (const key of ['prepay:2010-07', 'keep:2011-12', `prepay:${now}-07`]) await store.claimIncomeDeadline(t, 'boss', key, '1');
    await assert.rejects(app.query('delete from bk_income_returns'), /permission denied/);
    assert.deepEqual((await app.query('select m2o_purge_income() as year')).rows, [], '会社が決まっていなければ、何も消さない');

    assert.deepEqual((await store.purgeIncome(t)).sort(), [2010, 2012]);
    assert.deepEqual(await store.incomeYears(t, 'boss', 'boss'), [{ year: 2011, filedOn: `${now - 2}-06-01` }, { year: now - 1, filedOn: null }], '遅れて出した年は残す');
    assert.deepEqual((await store.listIncomeDeadlines(t, 'boss', 'boss')).map((x) => x.key), ['keep:2011-12', `prepay:${now}-07`]);
    assert.equal((await store.incomeYears(other, 'boss', 'boss')).length, 1, 'ほかの会社の行には触らない');
    assert.deepEqual(await store.incomeYears(t, 'acc', 'boss'), []);
    assert.deepEqual(await store.purgeIncome(t), []);
  } finally {
    await owner.query('DELETE FROM tenants WHERE id = any($1)', [[t, other]]);
    await Promise.all([owner.end(), app.end()]);
  }
});
