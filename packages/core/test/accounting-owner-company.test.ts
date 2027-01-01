/**
 * @file 個人事業を法人にしたときの比べの単体テスト（仕様書 第61.22.8節・第61.22.10節）。社会保険料は給与計算と、会社の税は法人会計と、個人の側は税の見込みと、
 * 1 円まで合うこと。社長の給与の下限、分かれ目、比べられないとき、見られる人の境界。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CLOSING_ANSWERS, DEFAULT_HR_SETTINGS, DEFAULT_INCOME_ANSWERS, DEFAULT_OWNER_OUTLOOK, bkShiftMonth, type AttTotals, type BkCompanyView, type BkIncomeAnswers } from '@m2office/shared';
import { ACCOUNTING_TOOLS, LAW_BOOK, Law, calcSlip } from '../src/index.js';
import { setupCost } from '../src/accounting/law/company-setup.js';
import { INCOME_TAX_R8 as R8 } from '../src/accounting/law/income-tax-2026.js';
import { canDepend, officerPremiums } from '../src/accounting/owner-company.js';
import { mergeOwnerOutlook } from '../src/accounting/owner-outlook-service.js';
import { residentTax } from '../src/accounting/owner-taxes.js';
import { calcIncomeTax } from '../src/accounting/returns/income-tax.js';
import { estimateTax } from '../src/accounting/tax-estimate.js';
import { ok, setup, who, type S } from './accounting-setup.js';

const law = new Law(LAW_BOOK);
const [acc, boss, owner] = [who('acc'), who('boss'), who('staff')];
const MONTH = '2027-01';

/** 給与計算が引く、本人の 1 か月の社会保険料（健康・介護・支援金・厚生年金）。 */
function payroll(pay: number, birthDate: string): number {
  const zero: AttTotals = { workDays: 20, workMinutes: 9600, overtimeMinutes: 0, weeklyOvertimeMinutes: 0, extraMinutes: 0, nightMinutes: 0, holidayMinutes: 0, over60Minutes: 0, lateMinutes: 0, earlyMinutes: 0, leaveDays: 0, missingDays: 0 };
  const r = calcSlip({
    employee: { id: 'e1', code: '', name: '見本', kana: '', birthDate, gender: '', address: '', phone: '', email: '', hiredOn: '2020-04-01', leftOn: null, leaveReason: '', employment: 'regular', category: 'officer', department: '', title: '', userId: null, status: 'active', note: '', updatedAt: '' },
    terms: {
      id: 't1', employeeId: 'e1', effectiveOn: '2020-04-01', contractStart: null, contractEnd: null, renewal: '', probationUntil: null, weeklyHours: 40, weeklyDays: 5, startTime: '09:00', endTime: '18:00', breakMinutes: 60,
      wageType: 'monthly', wageAmount: pay, allowances: [], workplace: '', work: '', workplaceScope: '', workScope: '', socialInsurance: true, employmentInsurance: false, createdAt: '',
    },
    profile: null, standardPay: null, totals: zero, days: [], settings: { ...DEFAULT_HR_SETTINGS, enabled: true, health: { kind: 'kyokai', prefecture: '東京都' } },
    // 保険料は翌月に引く。1 月分の保険料は、2 月の給与
    payMonth: '2027-02', payDate: '2027-02-25', periodEnd: '2027-01-31', law,
  });
  return r.lines.filter((l) => ['health', 'child', 'pension'].includes(l.code)).reduce((n, l) => n + l.amount, 0);
}

test('社会保険料: 本人の分は、給与計算が引く額と 1 円まで同じ。会社の分は、全体から本人の分を引いた残りと拠出金', () => {
  for (const birthDate of ['1980-05-10', '1995-05-10', '1961-06-01', '1956-06-01', '1951-06-01']) {
    for (const pay of [60_000, 150_000, 263_000, 410_000, 665_000, 1_500_000]) {
      const p = officerPremiums(law, '東京都', MONTH, birthDate, pay)!;
      assert.equal(p.own, payroll(pay, birthDate), `${birthDate} ${pay}`);
      assert.ok(p.company >= p.own - 3, `${birthDate} ${pay}: ${p.company} ${p.own}`);
    }
  }
  // 標準報酬 30 万円・40 歳から 64 歳: 拠出金は 300,000 × 0.36% = 1,080 円
  const p = officerPremiums(law, '東京都', MONTH, '1980-05-10', 300_000)!;
  assert.ok(Math.abs(p.company - p.own - 1_080) <= 3, `${p.company - p.own}`);
  assert.equal(officerPremiums(law, '架空県', MONTH, '1980-05-10', 300_000), null, '率が無ければ、推測しない');
});

test('会社を作るお金: 登録免許税の下限と、資本金で変わる定款の認証の手数料。合同会社は認証が要らない', () => {
  assert.deepEqual([500_000, 999_999, 1_000_000, 3_000_000, 30_000_000].map((c) => setupCost('kk', c)), [165_000, 165_000, 190_000, 200_000, 260_000]);
  assert.deepEqual([1_000_000, 10_000_000].map((c) => setupCost('gk', c)), [60_000, 70_000]);
});

test('前提の答え: 知らない形・マイナスの額を通さず、0 円の給与と利益は「決めていない」に戻す', () => {
  const a = mergeOwnerOutlook(DEFAULT_OWNER_OUTLOOK, { company: { form: 'gk', capital: '3,000,000', prefecture: '大阪府', yearlyCost: 0, pay: 500_000, profit: 9_000_000 } });
  assert.deepEqual(a.company, { form: 'gk', capital: 3_000_000, prefecture: '大阪府', yearlyCost: 0, pay: 500_000, profit: 9_000_000 });
  const b = mergeOwnerOutlook(a, { company: { form: 'zz', capital: -1, pay: 0, profit: null } });
  assert.deepEqual(b.company, { ...a.company, pay: null, profit: null });
  assert.deepEqual([canDepend({ pay: 1_299_999, pension: 0, other: 0 } as never), canDepend({ pay: 1_000_000, pension: 300_000, other: 0 } as never)], [true, false]);
});

/** 2026 年の 12 か月を締めた個人事業（免税）。毎月 15 万円の家賃と、月の生活費。 */
async function shop(sales: number, living: number, answers: Partial<BkIncomeAnswers> = {}): Promise<S> {
  const s = setup({ form: 'sole', start: '2026-01', settings: { taxpayer: 'exempt', taxRule: null } });
  s.setClock('2027-01-20T01:00:00Z');
  ok(await s.service.overview(acc));
  const line = (side: 'debit' | 'credit', accountId: string, amount: number) => ({ side, accountId, amount, tax: 'none' as const, taxAmount: 0, invoice: null });
  for (let m = '2026-01'; m <= '2026-12'; m = bkShiftMonth(m, 1)) {
    for (const [day, party, debit, credit, amount] of [['10', '架空商事', 'cash', 'sales', sales], ['20', '架空不動産', 'rent', 'cash', 150_000], ['25', '', 'owner-draw', 'cash', living]] as const) {
      await s.store.addEntry('t1', { date: `${m}-${day}`, party, memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', createdBy: 'acc', lines: [line('debit', debit, amount), line('credit', credit, amount)] } as never);
    }
    await s.store.closeMonth('t1', { month: m, status: 'closed', closedBy: 'acc', closedAt: `${m}-28T00:00:00Z` } as never, await s.store.fingerprint('t1', m));
  }
  ok(await s.service.income.setOwner(boss, 'staff'));
  ok(await s.service.income.answer(owner, 2026, { ...SELF, ...answers }));
  return s;
}
const SELF = { birthDate: '1980-05-10', job: 'デザイナー', social: [{ label: '国民年金', amount: 215_000 }, { label: '国民健康保険', amount: 480_000 }] };
const PLAN = { trade: 'expert', insuranceYearly: 480_000, company: { prefecture: '東京都' } };
const of = async (s: S, edit?: Record<string, unknown>): Promise<BkCompanyView> => { const r = ok(await s.service.ownerOutlook.company(owner, 2026, edit)); assert.ok('company' in r, JSON.stringify(r)); return r.company; };
const total = (l: { kept: number }[]) => l.reduce((n, x) => n + x.kept, 0);

test('比べ: 会社の税は法人会計の計算と、本人の税は確定申告と住民税の計算と、1 円まで同じ。手元のお金は、利益から税と保険料を引いた残り', async () => {
  const s = await shop(1_200_000, 300_000);
  ok(await s.service.ownerOutlook.save(owner, 2026, PLAN));
  const v = await of(s);
  assert.equal(v.stop, '');
  const mid = v.scenes[1]!;
  const { company: c, sole } = mid;
  assert.equal(mid.profit, 12_600_000);

  // ---- 会社: 作るお金は 1 年目だけ。前の年の事業税は、次の年の損金 ----
  const closing = { ...DEFAULT_CLOSING_ANSWERS, capital: 1_000_000, employees: 1 };
  const base = mid.profit - c.pay * 12 - c.companySocial;
  let paid = 0;
  const years = [base - v.setup, base, base].map((pretax) => {
    const t = estimateTax({ startDay: '2027-01-01', months: 12, pretax, officerExcess: 0, entertainmentOver: 0, answers: { ...closing, businessTaxPaid: paid } });
    paid = t.levies.business;
    return { tax: t.total, kept: pretax - t.total + c.person };
  });
  assert.deepEqual([c.companyTax, c.company, c.kept], [years[1]!.tax, base - years[1]!.tax, years[1]!.kept]);
  assert.deepEqual([mid.first, mid.three], [years[0]!.kept - sole.left, total(years) - sole.left * 3]);

  // ---- 本人: 給与だけの人の確定申告・住民税と同じ。国民年金と国民健康保険の控除は、会社の社会保険料に替わる ----
  const a: BkIncomeAnswers = { ...structuredClone(DEFAULT_INCOME_ANSWERS), birthDate: SELF.birthDate, slips: [{ kind: 'salary', payer: '', address: '', pay: c.pay * 12, tax: 0, social: c.ownSocial, life: 0, earthquake: 0, housing: 0, housingOn: null }] };
  const tax = calcIncomeTax({ law: R8, answers: a, business: { sales: 0, income: 0, family: 0, blueDeduction: 0 }, withheld: 0 });
  assert.deepEqual([c.income, c.resident, c.business], [tax.boxes['46'] ?? 0, residentTax(R8, a, tax).total, 0]);
  assert.equal(c.ownSocial, officerPremiums(law, '東京都', MONTH, SELF.birthDate, c.pay)!.own * 12);
  assert.equal(c.person, c.pay * 12 - c.income - c.resident - c.ownSocial);

  // ---- 個人のまま: 「税の見込み」の額と同じ ----
  const now = ok(await s.service.ownerOutlook.view(owner, 2026));
  assert.ok('outlook' in now && now.outlook.base);
  assert.deepEqual([sole.business, sole.insurance], [now.outlook.base.business!.mid, 480_000]);
  assert.ok(Math.abs(sole.income - now.outlook.base.income.mid) <= 2_000, `国民年金の額のずれの分だけ: ${sole.income} ${now.outlook.base.income.mid}`);
  assert.equal(sole.left, mid.profit - sole.income - sole.resident - sole.business - sole.insurance - sole.pension);
});

test('社長の給与: 生活費をまかなえる額より低くしない。その中で、3 年の手元がいちばん多い額を選ぶ', async () => {
  const s = await shop(1_200_000, 300_000);
  ok(await s.service.ownerOutlook.save(owner, 2026, PLAN));
  const v = await of(s);
  assert.ok(v.scenes[1]!.company.person >= 300_000 * 12, `${v.scenes[1]!.company.person}`);
  const less = await of(s, { pay: v.floor - 10_000 });
  assert.equal(less.scenes[1]!.company.pay, v.floor, '生活費に足りない額を入れても、下限で計算する');
  assert.match(less.notes.join(), /生活費に足りないので、下限で計算しました/);
  for (const more of [10_000, 50_000, 200_000, 400_000]) {
    const x = await of(s, { pay: v.scenes[1]!.company.pay + more });
    assert.ok(x.scenes[1]!.three <= v.scenes[1]!.three, `+${more}`);
  }
  assert.equal(ok(await s.service.ownerOutlook.view(owner, 2026) as { outlook: { saved: { company: { pay: number | null } } } }).outlook.saved.company.pay, null, '試した額は残らない');
});

test('分かれ目: それより多い利益では法人が、少ない利益では個人が多い。毎年の費用を足すと、分かれ目は上がる', async () => {
  const s = await shop(600_000, 200_000);
  ok(await s.service.ownerOutlook.save(owner, 2026, PLAN));
  const v = await of(s);
  const line = v.crossing!;
  assert.ok(line > 3_000_000 && line < 20_000_000, String(line));
  for (const p of v.line) { if (p.company === null) continue; assert.equal(p.company >= p.sole, p.profit >= line - 100_000, `${p.profit} ${line}`); }
  assert.ok(v.line.every((p, n) => n === 0 || p.sole > v.line[n - 1]!.sole), '利益が多いほど、手元も多い');
  const cost = await of(s, { yearlyCost: 400_000 });
  assert.ok(cost.crossing! > line, `${cost.crossing} ${line}`);
  assert.deepEqual([v.lacks.some((t) => t.includes('毎年の手続き')), cost.lacks.some((t) => t.includes('毎年の手続き'))], [true, false]);
  assert.ok(v.scenes[1]!.three < 0 && v.scenes[1]!.profit < line);
});

test('赤字の続く会社は、均等割だけを納め、お金が足りなくなると伝える', async () => {
  const s = await shop(600_000, 400_000);
  ok(await s.service.ownerOutlook.save(owner, 2026, PLAN));
  const mid = (await of(s)).scenes[1]!;
  assert.deepEqual([mid.short, mid.company.companyTax, mid.company.company < 0], [true, 70_000, true]);
});

test('配偶者: 扶養に入る人の国民年金は、個人の側だけで払う。130 万円以上の家族は、入っていないものとして伝える', async () => {
  const spouse = { name: '架空花子', relation: '妻', birthDate: '1982-03-03', pay: 0, pension: 0, other: 0, disability: 'none' as const, cohabiting: true, address: '' };
  const [none, home, work] = await Promise.all([{}, { spouse }, { spouse: { ...spouse, pay: 1_800_000 } }].map(async (o) => { const s = await shop(1_200_000, 300_000, o); ok(await s.service.ownerOutlook.save(owner, 2026, PLAN)); return of(s); }));
  assert.equal(home!.scenes[1]!.sole.pension, none!.scenes[1]!.sole.pension * 2);
  assert.equal(work!.scenes[1]!.sole.pension, none!.scenes[1]!.sole.pension);
  assert.match(work!.lacks.join(), /130 万円以上の家族（1 人）/);
  for (const v of [home!, work!]) assert.doesNotMatch(v.topic, /架空花子|妻|配偶者/, '討論に、家族の名前と事情を渡さない');
  assert.match(home!.topic, /社長の給与は月/);
  assert.ok(home!.topic.length <= 2_000);
});

test('足りないものがあれば、0 円にせず、要るものを伝える。見られない人には、何も返さない', async () => {
  const s = await shop(600_000, 200_000);
  const stop = async (p: object) => { ok(await s.service.ownerOutlook.save(owner, 2026, p)); return (await of(s)).stop; };
  assert.match(await stop({}), /国民健康保険の納付通知書/);
  assert.match(await stop({ insuranceYearly: 480_000, trade: null }), /仕事の種類/);
  assert.match(await stop({ trade: 'expert' }), /都道府県/);
  assert.equal(await stop({ company: { prefecture: '東京都' } }), '');
  for (const u of [acc, boss]) { const r = await s.service.ownerOutlook.company(u, 2026); assert.ok('closed' in r || 'error' in r, JSON.stringify(r).slice(0, 80)); }

  // ---- 秘書の道具 ----
  const tool = ACCOUNTING_TOOLS.find((t) => t.name === 'accounting.income_company')!;
  const call = async (userId: string, args: object) => await tool.invoke(args as never, { tenantId: 't1', userId, accounting: { service: s.service } } as never) as Record<string, never>;
  assert.deepEqual([(await call('acc', {}))['available'], tool.risk], [false, 'read']);
  const v = await of(s, { profit: 10_000_000, pay: 500_000 });
  const r = await call('staff', { profit: 10_000_000, pay: 500_000, year: 2026 }) as unknown as { available: boolean; pay: number; company: { left: number }; sole: { left: number }; crossing: number };
  assert.deepEqual([r.available, r.pay, r.company.left, r.sole.left], [true, 500_000, v.scenes[1]!.company.kept, v.scenes[1]!.sole.left]);
});
