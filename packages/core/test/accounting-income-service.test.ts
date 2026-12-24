/**
 * @file 所得税の確定申告の処理の単体テスト（仕様書 第61.11節・第61.13節）。見られる人（事業主本人と許した人だけ）・答えの受け取り・足りない答え・
 * 作れないときの伝え方・控え・出した日・次の年への引き継ぎと、データベースの行ごとの決まり。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_INCOME_ANSWERS, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, bkDefaultAccounts, type BkIncomeAnswers, type TenantSettings } from '@m2office/shared';
import { AccountingService, MemoryAccountingStore, PostgresAccountingStore, type BkUser, type Repository } from '../src/index.js';
import { line } from '../src/accounting/posting.js';
import { incomeBoxNo, incomeCsv } from '../src/accounting/returns/income-sheets.js';
import { carryIncome, mergeIncome } from '../src/accounting/returns/income-service.js';
import { plain } from '../src/accounting/returns/pdf.js';
import { dbTest } from './db.js';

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
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings, saveTenantSettings: async () => undefined,
    listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS, createNotification: async () => undefined, appendAudit: async (_t: string, a: unknown) => { audits.push(a); }, listUserCompartments: async () => [], listCompartments: async () => [], isCompartmentMember: async () => false,
  } as unknown as Repository;
  const store = new MemoryAccountingStore();
  const service = new AccountingService({
    store, repo, now: () => new Date('2027-02-20T01:00:00Z'), files: { put: async () => undefined, get: async () => null, remove: async () => undefined },
    expenses: { listItems: async () => [] } as never, payroll: { listRuns: async () => [], listSlips: async () => [] } as never, employees: { listEmployees: async () => [] } as never,
    sales: { listDocs: async () => [], listOrders: async () => [] }, llmFor: async () => { throw new Error('AI は使わない'); },
  });
  await store.saveAccounts(T, bkDefaultAccounts(form));
  const add = (date: string, party: string, lines: ReturnType<typeof line>) => store.addEntry(T, { date, party, memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines }, 'acc');
  await add('2026-03-10', '架空商事', [...line('debit', 'cash', 5_000_000), ...line('credit', 'sales', 5_000_000)]);
  await add('2026-04-10', '架空出版', [...line('debit', 'cash', 89_790), ...line('debit', 'owner-draw', 10_210), ...line('credit', 'sales', 100_000)]);
  return { service, store, users, audits, income: service.income };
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
  await save(s, boss, { medical: { kind: 'medical', paid: 500_000, covered: 0 } });
  ok(await s.income.setOwner(boss, 'wife'));
  assert.equal((await viewOf(s, wife)).answers.medical.kind, 'none');
  for (const who of [boss, acc]) assert.equal('closed' in (await s.income.view(who)), true, who.userId);
  s.users.find((u) => u.id === 'wife')!.status = 'suspended';
  const r = ok(await s.income.view(admin));
  assert.deepEqual('closed' in r && [r.closed.state, r.closed.canSet, r.closed.users.map((u) => u.id)], ['unset', true, ['boss', 'admin', 'acc']]);
  ok(await s.income.setOwner(admin, 'boss'));
  assert.equal((await viewOf(s, boss)).answers.medical.paid, 500_000, '戻れば、自分の答えはまた見える');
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
  assert.match(refused(await s.income.download(boss, 2026, 'xtx')), /ファイルの形/);

  // 帳簿の操作の記録と監査の記録に、中身と項目の名前を書かない
  const logs = JSON.stringify(s.audits);
  assert.ok(!/太郎|birthDate|relatives|social|架空出版/.test(logs), logs.slice(0, 300));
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

test('作れないときは、早く伝えて申告書を出さない: 当てはまるもの・赤字・決まりの無い年・法人の会社', async () => {
  const s = await setup();
  ok(await s.income.setOwner(admin, 'boss'));
  const v = await save(s, boss, { specials: ['property', 'nothing' as never], checked: true });
  assert.match(v.stop, /不動産所得.*まだ作れません.*作成コーナー/);
  assert.deepEqual([v.total, v.sheets, v.todo, v.answers.checked, v.answers.specials], [null, [], [], false, ['property']]);
  assert.match(refused(await s.income.download(boss, 2026, 'pdf')), /不動産所得/);
  await save(s, boss, { specials: [] });
  await s.store.addEntry(T, { date: '2026-05-10', party: '架空建設', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [...line('debit', 'repair', 9_000_000), ...line('credit', 'cash', 9_000_000)] }, 'acc');
  assert.match((await viewOf(s, boss)).stop, /赤字.*第四表/);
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
    spouse: { name: '架空花子', birthDate: '1982-02-30', pay: 1_000_000, relation: '姉' }, slips: [{ kind: 'pension', pay: 1.5 }], medical: { kind: 'none', paid: 5 }, unknown: 1, workers: [{ name: '架空次郎', months: 99, amount: 1 }],
  });
  assert.deepEqual([cur.birthDate, cur.social[0]!.amount, cur.social[1]!.amount, cur.prepaid, cur.disability, cur.gifts[0]!.kind, cur.slips[0]!.pay, cur.medical.paid, cur.workers[0]!.months], ['1980-05-10', 210_000, null, 0, 'none', 'other', 0, 0, 12]);
  assert.deepEqual([cur.spouse!.relation, cur.spouse!.birthDate, 'unknown' in cur], ['配偶者', null, false]);
  assert.equal(mergeIncome(cur, { job: '小売' }).birthDate, '1980-05-10');
  const next = carryIncome({ ...cur, checked: true });
  assert.deepEqual([next.birthDate, next.spouse!.name, next.spouse!.pay, next.social[0], next.gifts, next.slips, next.checked], ['1980-05-10', '架空花子', null, { label: '国民年金', amount: null }, [], [], false]);
});

test('欄の番号と CSV: 様式と同じ書き方にし、式として動く文字を無くす', () => {
  assert.deepEqual(['1', '20', '21', '35', '36', '50', '51', 'ア', 'サ'].map(incomeBoxNo), ['①', '⑳', '㉑', '㉟', '㊱', '㊿', '(51)', '㋐', '㋚']);
  assert.equal(plain('㋐ ㋚ ⑫ ㉑ ㉟ ㊱ ㊿ (51)'), '(ア) (サ) ⑫ (21) (35) (36) (50) (51)', '控えの字体に無い字を残さない');
  const csv = incomeCsv('題', [{ id: 'x', title: '表', split: false, cols: ['額'], rows: [{ no: '', label: '=HYPERLINK("a")', a: null, b: null, c: null, how: '', cells: [-5] }] }]);
  assert.match(csv, /"'=HYPERLINK\(""a""\)",-5/);
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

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
