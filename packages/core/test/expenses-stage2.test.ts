/**
 * @file 経費の精算の段 2 の単体テスト（仕様書 第57.4節・第57.5.1節・第57.6.4節・第57.8.0節）。
 *
 * 給与で返す（税と保険の対象に入れない・二重に払わない・変わっていたら確定しない・訂正の回で差額を出さない）、返し方の分かれ方、
 * 締め日の知らせ、規程の読み取り（元の文に無い決まりを捨てる）と照らし合わせ、定期の区間の重なり、PostgreSQL での給与の確定との一体の処理。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  DEFAULT_HR_SETTINGS, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type ExpenseItem, type ExpensePass, type ExpenseRoute, type ExpenseRule, type HrEmployee, type HrSettings,
  type HrTerms, type Notification, type PayRun, type PaySlip, type TenantSettings,
} from '@m2office/shared';
import {
  ExpenseService, LAW_BOOK, MemoryExpenseStore, PayrollService, PostgresExpenseStore, PostgresPayrollStore, checkPasses, checkRules, expensePayrollFrom, expenseRuleText, numbersIn, settleExpensesInRun, verifiedRules,
  type ExpenseUser, type LedgerPerson, type Repository,
} from '../src/index.js';

/** 2026-12-21（月）10:00（日本時間） */
const NOW = new Date('2026-12-21T01:00:00Z');
const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };
const who = (userId: string): ExpenseUser => ({ tenantId: 't1', userId });
const person = (id: string, name: string, more: Partial<LedgerPerson> = {}): LedgerPerson => ({ id, name, callName: '', code: '', email: '', userId: null, leftOn: null, ...more });
const lunch = { date: '2026-12-18', categoryId: 'supplies', payee: '文具の店', amount: 1200, note: '領収書なし' };
const HR: HrSettings = { ...DEFAULT_HR_SETTINGS, enabled: true, health: { kind: 'kyokai', prefecture: '東京都' }, payroll: { ...DEFAULT_HR_SETTINGS.payroll, avgMonthlyHours: 170 } };
const run = (payMonth: string, more: Partial<PayRun> = {}): PayRun => ({
  id: `run-${payMonth}`, kind: 'monthly', payMonth, payDate: `${payMonth}-25`, periodStart: `${payMonth}-01`, periodEnd: `${payMonth}-28`, status: 'confirmed', law: {}, warnings: [], calculatedAt: '', checks: [], ...more,
});

function setup(opts: { ledger?: LedgerPerson[]; runs?: PayRun[]; hr?: boolean; rules?: { citation: string; body: string }[]; answer?: () => string } = {}) {
  let clock = NOW;
  let settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, hr: { ...HR, enabled: opts.hr ?? true }, expenses: { ...DEFAULT_TENANT_SETTINGS.expenses, enabled: true } };
  const users = [['boss', '社長 一郎', 'admin'], ['u1', '佐藤 花子', 'member'], ['u2', '鈴木 次郎', 'member']].map(([id, displayName, role]) => ({ id: id!, email: `${id}@alpha.example`, displayName, roles: [role], status: 'active' }));
  const notes: Notification[] = [];
  const asked: string[] = [];
  let sections = opts.rules ?? [];
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings,
    listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS, createNotification: async (n: Notification) => { notes.push(n); }, appendAudit: async () => undefined,
    saveTenantSettings: async (_t: string, k: keyof TenantSettings, v: unknown) => { settings = { ...settings, [k]: v }; },
    searchKnowledge: async (_t: string, _q: string, compartment: unknown, _s: unknown, o: { categories: string[] }) => {
      assert.deepEqual([compartment, o.categories], [null, ['rule']], '区画の中の規程は使わない');
      return { hits: sections.map((s, n) => ({ id: `k${n}`, ...s })), rewrites: [] };
    },
  } as unknown as Repository;
  const store = new MemoryExpenseStore();
  const runs = opts.runs ?? [run('2026-12')];
  const slips = new Map<string, PaySlip[]>();
  const service = new ExpenseService({
    store, repo, now: () => clock, people: { list: async () => opts.ledger ?? [] }, payroll: expensePayrollFrom({ listRuns: async () => runs }, repo, () => clock),
    files: { put: async () => undefined, get: async () => null, remove: async () => undefined } as never, researchFor: async () => null,
    llmFor: async () => ({ name: 'test', complete: async (r: { messages: { content: string }[] }) => { asked.push(r.messages[0]!.content); return { text: opts.answer?.() ?? '{}', tokensUsed: 1 }; } }) as never,
  });
  return {
    service, store, notes, asked, runs, slips, repo, setClock: (d: Date) => { clock = d; }, setRules: (r: typeof sections) => { sections = r; },
    set: (p: Partial<TenantSettings['expenses']>) => { settings = { ...settings, expenses: { ...settings.expenses, ...p } }; },
  };
}
type Setup = ReturnType<typeof setup>;

/** 経費を入れて、担当が確定するまで。 */
async function confirmed(s: Setup, by: string, input: object): Promise<string> {
  const { item } = ok(await s.service.add(who(by), { ...lunch, ...input }));
  assert.equal(ok(await s.service.submit(who(by), [item.id])).submitted, 1);
  assert.equal(ok(await s.service.confirm(who('boss'), [item.id])).confirmed, 1);
  return item.id;
}

const employee = (id: string, name: string): HrEmployee => ({
  id, code: '', name, kana: '', birthDate: '1990-05-01', gender: '', address: '', phone: '', email: '', hiredOn: '2020-04-01', leftOn: null, leaveReason: '', employment: 'regular', category: 'employee',
  department: '', title: '', userId: null, status: 'active', note: '', updatedAt: '',
});
const terms: HrTerms = {
  id: 't1', employeeId: 'e1', effectiveOn: '2020-04-01', contractStart: null, contractEnd: null, renewal: '', probationUntil: null, weeklyHours: 40, weeklyDays: 5, startTime: '09:00', endTime: '18:00', breakMinutes: 60,
  wageType: 'monthly', wageAmount: 300000, allowances: [], workplace: '', work: '', workplaceScope: '', workScope: '', socialInsurance: true, employmentInsurance: true, createdAt: '',
};
const totals = { workDays: 20, workMinutes: 9600, overtimeMinutes: 0, weeklyOvertimeMinutes: 0, extraMinutes: 0, nightMinutes: 0, holidayMinutes: 0, over60Minutes: 0, lateMinutes: 0, earlyMinutes: 0, leaveDays: 0, missingDays: 0 };

/** 経費の置き場とつないだ給与（置き場はメモリ。確定は、本物と同じく経費が変わっていれば何も変えない）。 */
function payrollOf(s: Setup, people: HrEmployee[]) {
  const nope = async () => [];
  return new PayrollService({
    repo: s.repo, law: LAW_BOOK, allowUnverified: true, expenses: (t) => s.service.duePayroll(t),
    hrStore: { listEmployees: async () => people, getEmployee: async (_t: string, id: string) => people.find((p) => p.id === id) ?? null, listTerms: async () => [terms] } as never,
    attendance: { days: async () => ({ days: [], totals }), isClosed: async () => true } as never,
    store: {
      listRuns: async () => s.runs, getRun: async (_t: string, id: string) => s.runs.find((r) => r.id === id) ?? null, listSlips: async (_t: string, id: string) => s.slips.get(id) ?? [],
      listProfiles: nope, listStandardPay: nope, listAdjustments: nope, listFamily: nope, previousConfirmed: nope,
      replaceDraft: async (_t: string, r: PayRun, sl: PaySlip[]) => { s.runs.push({ ...r }); s.slips.set(r.id, sl); },
      confirmRun: async (_t: string, id: string, _by: string, _u: boolean, due: { ids: string[]; amount: number }[] = []) => {
        for (const d of due) {
          const items = await Promise.all(d.ids.map((x) => s.store.getItem('t1', x)));
          if (items.some((i) => i?.status !== 'confirmed') || items.reduce((n, i) => n + i!.amount!, 0) !== d.amount) return 'expenses-changed';
        }
        for (const d of due) await s.store.transition('t1', d.ids, ['confirmed'], { status: 'paid', at: NOW.toISOString() });
        const r = s.runs.find((x) => x.id === id)!;
        r.status = 'confirmed';
        return r;
      },
    } as never,
  });
}

test('給与: 確定した経費が次の月の給与に入り、税と保険の額は変わらない。確定すると精算済みになり、次の月には入らない', async () => {
  // 法令の表がある月で計算する
  const s = setup({ runs: [run('2026-10')], ledger: [person('e1', '佐藤 花子', { userId: 'u1' }), person('e2', '田中 実')] });
  const ids = [await confirmed(s, 'u1', { amount: 1200 }), await confirmed(s, 'u1', { amount: 800, payee: '別の店' })];
  const proxy = await confirmed(s, 'u2', { amount: 500, person: { kind: 'employee', id: 'e2' } });
  const list = await confirmed(s, 'u2', { amount: 300, payee: '台帳に無い人の店' });
  const payroll = payrollOf(s, [employee('e1', '佐藤 花子'), employee('e2', '田中 実')]);
  s.set({ payout: 'list' });
  const bare = ok(await payroll.calculate('t1', 'boss', '2026-11'));
  assert.equal(bare.slips[0]!.lines.some((l) => l.label === '立替えの精算'), false, '一覧で支払う会社では足さない');
  s.set({ payout: 'payroll' });
  const r = ok(await payroll.calculate('t1', 'boss', '2026-11'));
  const [a, b] = [r.slips.find((x) => x.employeeId === 'e1')!, r.slips.find((x) => x.employeeId === 'e2')!];
  assert.deepEqual(a.lines.filter((l) => l.label === '立替えの精算').map((l) => [l.kind, l.amount, l.basis['理由'], l.basis['所得税'], l.basis['雇用保険']]), [['pay', 2000, '経費 2 件', '対象外', '入れない']]);
  assert.deepEqual([a.net - bare.slips[0]!.net, a.deductions - bare.slips[0]!.deductions, b.net - bare.slips[1]!.net], [2000, 0, 500], '手取りが経費の分だけ増え、控除は変わらない');
  assert.equal(a.meta!.taxablePay, bare.slips[0]!.meta!.taxablePay, '年末調整に使う課税の額に入れない');
  assert.deepEqual([...a.meta!.expenses!.ids].sort(), [...ids].sort());
  ok(await payroll.confirm('t1', 'boss', r.run.id));
  assert.deepEqual(await Promise.all([...ids, proxy, list].map(async (id) => (await s.store.getItem('t1', id))!.status)), ['paid', 'paid', 'paid', 'confirmed']);
  assert.deepEqual(await s.service.duePayroll('t1'), []);
  const other = setup({ runs: [run('2026-10')], ledger: [person('e1', '佐藤 花子', { userId: 'u1' })] });
  await confirmed(other, 'u1', {});
  assert.ok(ok(await payrollOf(other, [employee('e9', 'ほかの人')]).calculate('t1', 'boss', '2026-11')).run.checks.some((x) => x.code === 'expenses-left'), '給与に入らない人の経費を黙って残さない');
  const c = await payroll.createCorrection('t1', 'boss', r.run.id, '2026-12-10');
  assert.match((c as { error: string }).error, /差がありません/, '訂正の回で、返した経費の差額を出さない');
});

test('給与: 計算のあとで経費が変わったら確定せず、計算し直せば確定できる。マイナスの合計は控除の行にする', async () => {
  // 法令の表がある月で計算する
  const s = setup({ runs: [run('2026-10')], ledger: [person('e1', '佐藤 花子', { userId: 'u1' })] });
  const payroll = payrollOf(s, [employee('e1', '佐藤 花子')]);
  const id = await confirmed(s, 'u1', {});
  const r = ok(await payroll.calculate('t1', 'boss', '2026-11'));
  await s.service.markPaid(who('boss'), [id]);
  assert.match((await payroll.confirm('t1', 'boss', r.run.id) as { error: string }).error, /計算し直してください/, '先に一覧で払った');
  assert.equal(s.runs.find((x) => x.id === r.run.id)!.status, 'draft');
  await confirmed(s, 'u1', { amount: -300, note: '入れ間違いの直し' });
  const again = ok(await payroll.calculate('t1', 'boss', '2026-11'));
  assert.deepEqual(again.slips[0]!.lines.filter((l) => l.label === '立替えの精算').map((l) => [l.kind, l.amount]), [['deduct', 300]]);
  ok(await payroll.confirm('t1', 'boss', again.run.id));
});

test('返し方: 給与を最近確定していない会社・人事を使わない会社・次の給与より前に辞めた人は一覧で支払う', async () => {
  const ledger = [person('e1', '佐藤 花子', { email: 'U1@alpha.example' }), person('e2', '田中 実', { leftOn: '2026-11-30' }), person('e3', '木村 一', { leftOn: '2026-12-10' })];
  const s = setup({ ledger });
  await confirmed(s, 'u1', {});
  await confirmed(s, 'u2', { person: { kind: 'employee', id: 'e2' }, date: '2026-11-20' });
  await confirmed(s, 'u2', { person: { kind: 'employee', id: 'e3' }, date: '2026-12-09' });
  assert.deepEqual((await s.service.duePayroll('t1')).map((d) => d.employeeId).sort(), ['e1', 'e3'], '1 月支給の期間は 12 月分（12/1 から）');
  const items = (await s.service.search(who('boss'), { statuses: ['confirmed'] }))!.items;
  const pay = (await s.service.payoutOf('t1', items))!;
  assert.deepEqual([pay.label, pay.ids.length], ['1 月の給与（2027-01-25 払い）', 2]);
  assert.match(s.notes.find((n) => n.userId === 'u1')!.body, /1 月の給与（2027-01-25 払い）で返します/);
  const range = { format: 'totals', from: '2026-11-01', to: '2026-12-31' };
  assert.equal(ok(await s.service.exportFile(who('boss'), range)).count, 3);
  await s.service.markPaid(who('boss'), items.filter((i) => i.person.id === 'e2').map((i) => i.id));
  assert.match((await s.service.exportFile(who('boss'), range) as { error: string }).error, /2 件は1 月の給与/, '給与で返す人を、支払う一覧に入れない');
  for (const o of [{ runs: [] }, { runs: [run('2026-08')] }, { runs: [run('2026-12', { status: 'draft' })] }, { hr: false }]) {
    const x = setup({ ledger, ...o });
    await confirmed(x, 'u1', {});
    assert.deepEqual([await x.service.duePayroll('t1'), await x.service.payoutOf('t1', [])], [[], null], JSON.stringify(o));
  }
});

test('締め日: 3 日前の朝 9 時から、出していない経費がある人に 1 回だけ知らせる', async () => {
  const s = setup({ ledger: [person('e2', '田中 実')] });
  s.set({ closingDay: 24 });
  assert.equal(await s.service.closing('t1'), '2026-12-24');
  ok(await s.service.add(who('u1'), lunch));
  ok(await s.service.add(who('u1'), { payee: '額の分からない店' }));
  ok(await s.service.add(who('u2'), { ...lunch, person: { kind: 'employee', id: 'e2' } }));
  s.setClock(new Date('2026-12-20T03:00:00Z'));
  assert.equal(await s.service.remind('t1'), 0, '4 日前');
  s.setClock(new Date('2026-12-20T23:00:00Z'));
  assert.equal(await s.service.remind('t1'), 0, '朝 8 時');
  s.setClock(NOW);
  assert.equal(await s.service.remind('t1'), 2);
  assert.deepEqual(s.notes.map((n) => [n.userId, n.title]), [['u1', 'まだ出していない経費が 2 件あります（締め日は 12 月 24 日）'], ['u2', 'まだ出していない経費が 1 件あります（締め日は 12 月 24 日）']]);
  assert.equal(await s.service.remind('t1'), 0, '同じ締め日に 2 度は送らない');
  s.set({ closingDay: null });
  assert.equal(await s.service.closing('t1'), '2026-12-31', '人事を使う会社は給与の締め日');
});

const RULES = [{ citation: '旅費規程 › 第5条', body: '宿泊費は、1泊あたり 一万二千円を上限とする。ただし東京都の宿泊は 15,000 円とする。' }, { citation: '経費規程 › 第3条', body: '立替えた費用は、支払日から30日以内に精算する。3千円以上の支払いには領収書を要する。' }];
const ANSWER = JSON.stringify({ rules: [
  { kind: 'max', categories: ['lodging'], amount: 12000, per: 'night', condition: '', quote: '宿泊費は、1泊あたり 一万二千円を上限とする。' },
  { kind: 'max', categories: ['lodging'], amount: 15000, per: 'night', condition: '東京都の宿泊', quote: 'ただし東京都の宿泊は15,000円とする。' },
  { kind: 'max', categories: [], amount: 5000, per: 'person', condition: '', quote: '飲食は 1 人 5,000 円までとする。' },
  { kind: 'max', categories: [], amount: 99999, per: 'item', condition: '', quote: '宿泊費は、1泊あたり 一万二千円を上限とする。' },
  { kind: 'max', categories: ['unknown'], amount: 12000, per: 'item', condition: '', quote: '宿泊費は、1泊あたり 一万二千円を上限とする。' },
  { kind: 'deadline', categories: [], days: 30, quote: '支払日から30日以内に精算する' },
  { kind: 'receipt', categories: [], amount: 3000, quote: '3千円以上の支払いには領収書を要する。' },
] });

test('規程: 元の文が規程に無い決まり・文に無い数・会社に無い費目の決まりは捨てる', () => {
  assert.deepEqual(numbersIn('1 万 5 千円、一万二千円、12,000円、三十日、１０万円、万一のとき'), [15000, 12000, 12000, 30, 100000, 10001]);
  const rules = verifiedRules(JSON.parse(ANSWER), RULES, DEFAULT_TENANT_SETTINGS.expenses.categories);
  assert.deepEqual(rules.map((r) => expenseRuleText(r, DEFAULT_TENANT_SETTINGS.expenses.categories)), [
    '宿泊: 上限 1 泊あたり 12,000 円', '宿泊: 上限 1 泊あたり 15,000 円（東京都の宿泊）', 'すべての費目: 支払った日から 30 日以内に出す', 'すべての費目: 3,000 円以上は領収書が要る',
  ]);
  const ringi = [{ citation: '経費規程（抜粋）', body: '交通費は実費を精算する。1 件 1 万円を超える場合は事前に稟議を要する。' }];
  const got = verifiedRules({ rules: [{ kind: 'approval', categories: ['transport'], amount: 10000, section: '節 0', quote: ringi[0]!.body }] }, ringi, DEFAULT_TENANT_SETTINGS.expenses.categories);
  assert.equal(expenseRuleText(got[0]!, DEFAULT_TENANT_SETTINGS.expenses.categories), '交通費: 10,000 円を超えると事前の承認が要る');
  const trip = (amount: number) => checkRules({ amount, date: null, categoryId: 'transport', attendees: '', receipt: null }, got, '2026-12-18').length;
  assert.deepEqual([trip(10000), trip(10001)], [0, 1], 'ちょうどは含まない');
  for (const bad of [null, {}, { rules: 'x' }, { rules: [null, { kind: 'max', section: 9 }] }]) assert.deepEqual(verifiedRules(bad, RULES, []), []);
});

test('規程: 照らし合わせは決まったプログラムが行い、期限・人数・条件を確かめる', () => {
  const rule = (r: Partial<ExpenseRule>): ExpenseRule => ({ kind: 'max', categoryIds: [], amount: 5000, over: false, per: 'item', days: null, months: null, nextMonthDay: null, condition: '', quote: 'q', source: 's', ...r });
  const i = { amount: 12000, date: '2026-10-31', categoryId: 'meeting', attendees: '', receipt: null } as Parameters<typeof checkRules>[0];
  const texts = (r: Partial<ExpenseRule>, more: object = {}, day = '2026-12-01') => checkRules({ ...i, ...more }, [rule(r)], day).map((c) => c.text);
  assert.match(texts({})[0]!, /^上限（5,000 円）を超えています$/);
  assert.deepEqual(texts({ amount: 12000 }), [], 'ちょうどは超えていない');
  assert.deepEqual(texts({ categoryIds: ['lodging'] }), []);
  assert.match(texts({ per: 'person' })[0]!, /人数が分からない/);
  assert.deepEqual(texts({ per: 'person' }, { attendees: '〇〇社 2 名・当社１名' }), [], '3 人なら 15,000 円まで');
  assert.match(texts({ condition: '課長以上' })[0]!, /条件: 課長以上。当てはまるか確かめてください/);
  assert.deepEqual([texts({ kind: 'deadline', days: 31 }).length, texts({ kind: 'deadline', days: 30 }).length], [0, 1]);
  assert.deepEqual([texts({ kind: 'deadline', months: 1 }), texts({ kind: 'deadline', months: 1 }, {}, '2026-11-30').length], [['出す期限（2026-11-30）を過ぎています'], 0]);
  assert.deepEqual([texts({ kind: 'deadline', nextMonthDay: 5 }, {}, '2026-11-05').length, texts({ kind: 'deadline', nextMonthDay: 5 }, {}, '2026-11-06').length], [0, 1]);
  assert.deepEqual([texts({ kind: 'receipt', amount: 0 }).length, texts({ kind: 'receipt', amount: 0 }, { receipt: {} }).length, texts({ kind: 'approval', amount: 10000 }).length], [1, 0, 1]);
  assert.deepEqual(texts({}, { amount: -9000 }), []);
});

test('規程: 変わったときだけ読み直し、読めなければ前の決まりを残して示す。経費には元の文を添え、出すのは止めない', async () => {
  let answer = ANSWER;
  const s = setup({ rules: RULES, answer: () => answer });
  const { item } = ok(await s.service.add(who('u1'), { ...lunch, categoryId: 'lodging', amount: 13000, date: '2026-11-01' }));
  assert.deepEqual(item.checks, [], 'まだ読んでいない');
  assert.equal(ok(await s.service.submit(who('u1'), [item.id])).submitted, 1, '止めない');
  const got = (await s.store.getItem('t1', item.id))!;
  assert.deepEqual(got.checks.map((c) => [c.text, c.source]), [
    ['上限（1 泊あたり 12,000 円）を超えています。1 泊の額かを確かめてください', '旅費規程 › 第5条'], ['出す期限（2026-12-01）を過ぎています', '経費規程 › 第3条'], ['領収書が要る決まりです', '経費規程 › 第3条'],
  ]);
  assert.ok(got.flags.includes('rule') && got.checks[0]!.quote.includes('一万二千円'));
  assert.ok(!s.asked[0]!.includes('佐藤'), '名前は推論に渡さない');
  ok(await s.service.submit(who('u1'), []));
  assert.equal(s.asked.length, 1, '変わっていなければ推論を呼ばない');
  s.setRules([RULES[0]!]);
  answer = '読めません';
  await s.service.refreshRules('t1');
  assert.equal(await s.service.rules(who('u1')), null, '担当でなければ見せない');
  const v = (await s.service.rules(who('boss')))!;
  assert.deepEqual([v.rules.length, /読み取れませんでした/.test(v.error)], [4, true]);
  answer = '{"rules":[]}';
  await s.service.refreshRules('t1');
  assert.deepEqual(await s.service.rules(who('boss')), { rules: [], readAt: NOW.toISOString(), error: '' });
});

test('定期: 起点・経由・終点のうち 2 つ以上が定期の駅なら重なり。期限切れ・車・1 駅だけは示さない', () => {
  const pass: ExpensePass = { from: '横浜', to: '新宿駅', via: '', stations: ['横浜', '武蔵小杉', '渋谷', '新宿'], until: '2026-12-31' };
  const route = (from: string, to: string, via = '', mode: ExpenseRoute['mode'] = 'transit'): ExpenseRoute => ({ from, to, via, roundTrip: false, mode, oneWay: null, distanceKm: null });
  const t = (r: ExpenseRoute, date = '2026-12-18') => checkPasses(r, date, [pass]).map((c) => c.text);
  assert.deepEqual(t(route('渋谷駅', '武蔵小杉')), ['定期の区間（横浜〜新宿駅）と重なっています: 渋谷駅〜武蔵小杉']);
  assert.deepEqual(t(route('横浜', '大宮')), [], '途中まで重なっても、経由が無ければ分からない');
  assert.deepEqual(t(route('横浜', '大宮', '新宿')), ['定期の区間（横浜〜新宿駅）と重なっています: 横浜〜新宿']);
  assert.deepEqual([t(route('横浜', '新宿'), '2027-01-01'), t(route('横浜', '新宿', '', 'car')), t(route('新宿', '新宿駅'))], [[], [], []]);
});

test('定期: 保存すると間の駅を AI が並べ、分からなければ起点と終点だけで比べる。本人の経費にだけ印を付ける', async () => {
  const legs = (...l: string[][]) => JSON.stringify({ legs: l.map((stations) => ({ line: '線', stations })) });
  let answer = legs(['横浜', '渋谷'], ['渋谷駅', '新宿']);
  const s = setup({ answer: () => answer });
  const saved = ok(await s.service.savePasses(who('u1'), [{ from: '横浜', to: '新宿', via: '', until: '' }]));
  assert.deepEqual([saved.passes[0]!.stations, saved.message], [['横浜', '渋谷', '新宿'], '']);
  const trip = { date: '2026-12-18', categoryId: 'transport', route: { from: '渋谷', to: '横浜', oneWay: 310, mode: 'transit' } };
  assert.ok(ok(await s.service.add(who('u1'), trip)).item.flags.includes('pass'));
  assert.ok(!ok(await s.service.add(who('u2'), trip)).item.flags.includes('pass'));
  // ほかの路線の答え・つながらない答え・終点より先まで並べた答え・経由を通らない答え・同じ駅を 2 度通る答えは使わない
  for (const [a, via] of [[legs(['大宮', '赤羽'])], [legs(['横浜', '川崎'], ['渋谷', '新宿'])], [legs(['横浜', '渋谷', '新宿', '池袋'])], [legs(['横浜', '新宿']), '武蔵小杉'], [legs(['横浜', '戸部', '横浜', '新宿'])], ['{"legs":"x"}']] as [string, string?][]) {
    answer = a;
    const other = ok(await s.service.savePasses(who('u1'), [{ from: '横浜', to: '新宿', via: via ?? '' }]));
    assert.deepEqual([other.passes[0]!.stations, /間の駅が分かりません/.test(other.message)], [[], true], a);
  }
  for (const bad of ['x', [{ from: '横浜' }], [{ from: 'a', to: 'b', until: '2026-02-30' }], [1, 2, 3, 4].map(() => ({ from: 'a', to: 'b' }))]) assert.ok('error' in await s.service.savePasses(who('u1'), bad));
  await s.store.savePasses('t1', { kind: 'employee', id: '辞めた人' }, saved.passes);
  await s.service.purge('t1');
  assert.deepEqual([...s.store.passes.keys()], ['t1|user:u1']);
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const dbReady = await (async () => {
  const c = new pg.Client({ connectionString: APP, connectionTimeoutMillis: 1500 });
  try { await c.connect(); await c.query(`select set_config('app.tenant_id', 't-alpha', false)`); await c.query('select reminded_close from exp_state limit 1'); return true; } catch { return false; } finally { await c.end().catch(() => undefined); }
})();

test('置き場（PostgreSQL）: 給与の確定と経費の精算済みは一体で、変わっていればどちらも進まない。定期・決まり・知らせの控え', { skip: dbReady ? false : '開発のデータベース（移行 245 まで）が動いていません' }, async () => {
  const [expenses, payroll] = [new PostgresExpenseStore(APP), new PostgresPayrollStore(APP)];
  const c = new pg.Client({ connectionString: APP });
  await c.connect();
  await c.query(`select set_config('app.tenant_id', 't-alpha', false)`);
  const t = 't-alpha';
  const tag = `test-exp2-${randomUUID().slice(0, 8)}`;
  const who1 = { kind: 'employee' as const, id: `${tag}-e` };
  const base: ExpenseItem = {
    id: '', person: { ...who1, name: '田中 実' }, enteredBy: { kind: 'user', id: 'u', name: '' }, date: '2001-01-05', categoryId: 'other', amount: 700, payee: tag, note: '', attendees: '', invoiceNumber: '', taxLines: [], route: null,
    amountSource: 'manual', sourceNote: '', status: 'confirmed', returnReason: '', flags: ['rule'], checks: [{ kind: 'rule', text: 'x', quote: 'y', source: 'z' }], receipt: null, submittedAt: null, confirmedAt: null, confirmedBy: null,
    paidAt: null, payMonth: null, exportedAt: null, createdAt: '2001-01-05T00:00:00.000Z', updatedAt: '2001-01-05T00:00:00.000Z',
  };
  const ids = [`${tag}-1`, `${tag}-2`];
  // 昔の月の下書きを使う（開発のデータベースにある本物の回に触らない）
  const draft = (id: string, month: string) => c.query(`insert into pay_runs (id, tenant_id, pay_month, pay_date, period_start, period_end) values ($1, $2, $3, '2001-02-25', '2001-01-01', '2001-01-31')`, [id, t, month]);
  try {
    for (const id of ids) await expenses.createItem(t, { ...base, id }, null);
    assert.deepEqual((await expenses.getItem(t, ids[0]!))!.checks, base.checks);
    await draft(`${tag}-a`, '2001-02');
    await draft(`${tag}-b`, '2001-03');
    assert.equal(await payroll.confirmRun(t, `${tag}-a`, 'boss', true, [{ ids, amount: 1399 }]), 'expenses-changed', '額が違う');
    assert.deepEqual([(await payroll.getRun(t, `${tag}-a`))!.status, (await expenses.getItem(t, ids[0]!))!.status], ['draft', 'confirmed'], 'どちらも進めない');
    // 確定した回はデータベースが消させない。書き込む直前に中身を確かめて、書き込まずに戻す
    const pool = (payroll as unknown as { pool: pg.Pool }).pool;
    const connect = pool.connect.bind(pool) as () => Promise<pg.PoolClient>;
    let seen: unknown[] = [];
    pool.connect = (async () => {
      const real = await connect();
      return {
        release: () => real.release(),
        query: async (q: string, p?: unknown[]) => {
          if (q !== 'commit') return real.query(q, p);
          const items = (await real.query(`select status, pay_month, pay_run_id, paid_at is not null as at from exp_items where id = any($1) order by id`, [ids])).rows;
          const events = (await real.query(`select action, actor_id, detail from exp_events where item_id = $1`, [ids[0]])).rows;
          seen = [items, events, await settleExpensesInRun(real, t, { id: `${tag}-b`, payMonth: '2001-03' }, 'boss', [{ ids, amount: 1400 }])];
          return real.query('rollback');
        },
      };
    }) as never;
    const done = await payroll.confirmRun(t, `${tag}-a`, 'boss', true, [{ ids: [ids[0]!], amount: 700 }, { ids: [ids[1]!], amount: 700 }]);
    assert.equal(done !== null && done !== 'expenses-changed' && done.status, 'confirmed');
    const paid = { status: 'paid', pay_month: '2001-02', pay_run_id: `${tag}-a`, at: true };
    assert.deepEqual(seen, [[paid, paid], [{ action: 'payroll', actor_id: 'boss', detail: { payMonth: '2001-02' } }], false], '別の回で 2 度は払わない');

    const pass: ExpensePass = { from: 'A', to: 'B', via: '', stations: [], until: null };
    await expenses.savePasses(t, who1, [pass]);
    await expenses.savePasses(t, who1, [pass, pass]);
    assert.equal((await expenses.getPasses(t, who1)).length, 2);
    assert.deepEqual(await expenses.getPasses('t-beta', who1), []);
  } finally {
    await c.query('rollback').catch(() => undefined);
    await c.query(`delete from exp_passes where tenant_id = $1 and person_id = $2`, [t, who1.id]);
    await c.query(`delete from pay_runs where tenant_id = $1 and id = any($2)`, [t, [`${tag}-a`, `${tag}-b`]]);
    await expenses.purge(t, ids).catch(() => undefined);
    await c.end();
    await expenses.close();
    await payroll.close();
  }
});
