/**
 * @file 個人事業主の「年度の見込み」の単体テスト（仕様書 第61.22.6節・第61.22.10節）。住民税・個人事業税・国民健康保険・国民年金の計算、納付通知書の読み取り、
 * 確定申告の税額と 1 円まで合うこと、手の比べ、見られる人の境界、お金の予定と知らせ、データベースの行ごとの決まり。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_INCOME_ANSWERS, DEFAULT_OWNER_OUTLOOK, bkShiftMonth, type BkIncomeAnswers, type BkInsuranceNotice, type BkOwnerMeasure } from '@m2office/shared';
import { PostgresAccountingStore } from '../src/index.js';
import { outlookTaxRules } from '../src/accounting/law/owner-taxes.js';
import { INCOME_TAX_R8 as R8 } from '../src/accounting/law/income-tax-2026.js';
import { parseInsurance, readRate } from '../src/accounting/owner-insurance.js';
import { isOwnerTax, mergeOwnerOutlook } from '../src/accounting/owner-outlook-service.js';
import { businessTax, giftLimit, insuranceOf, pensionMonths, pensionYearly, residentTax } from '../src/accounting/owner-taxes.js';
import { calcIncomeTax } from '../src/accounting/returns/income-tax.js';
import { dbTest } from './db.js';
import { ok, setup, who, type S } from './accounting-setup.js';

const refused = (r: object): string => String((r as { error?: string }).error ?? '');
const answers = (o: Partial<BkIncomeAnswers> = {}): BkIncomeAnswers => ({ ...structuredClone(DEFAULT_INCOME_ANSWERS), birthDate: '1980-05-10', ...o });
const resident = (o: Partial<BkIncomeAnswers>, income = 4_000_000) => {
  const a = answers(o);
  return residentTax(R8, a, calcIncomeTax({ law: R8, answers: a, business: { sales: 9_000_000, income, family: 0, blueDeduction: 650_000 }, withheld: 0 }));
};

test('住民税: 控除は住民税の額で引き、10% の所得割から調整控除を引いて均等割を足す。かからない所得の線と、ふるさと納税', () => {
  // 400 万 − 21 万 − 基礎控除 43 万 = 336 万。10% − 調整控除 2,500 円 ＋ 均等割 5,000 円
  const r = resident({ social: [{ label: '国民年金', amount: 210_000 }] });
  assert.deepEqual([r.taxable, r.levy, r.total], [3_360_000, 333_500, 338_500]);
  // 特例分の率は 90% − 10% × 1.021 = 79.79%。333,500 × 20% ÷ 79.79% ＋ 2,000 = 85,594
  assert.equal(giftLimit(2026, r), 85_000);
  const gift = resident({ social: [{ label: '国民年金', amount: 210_000 }], gifts: [{ to: '架空市', kind: 'furusato', amount: 50_000, on: '2026-05-01', address: '', credit: null }] });
  // 住民税から (50,000 − 2,000) × (10% ＋ 79.79%) = 43,099
  assert.ok(Math.abs(r.total - gift.total - 43_100) <= 100, String(r.total - gift.total));
  assert.equal(resident({}, 450_000).levy, 0, '所得 45 万円以下は、所得割がかからない');
  assert.ok(resident({}, 460_000).levy <= 10_000, '線をわずかに超えたときは、超えた分まで');
});

test('個人事業税: 青色申告特別控除の前の所得から年 290 万円を引き、業種の率を掛ける。業種が決まらないときは推測しない', () => {
  const base = { business: 4_650_000, property: 0, trade: 'expert' as const, insuredShare: 0, losses: 0, months: 12 };
  assert.equal(businessTax(base), 87_500);
  assert.equal(businessTax({ ...base, trade: 'therapy' }), 52_500);
  assert.equal(businessTax({ ...base, trade: 'none' }), 0);
  assert.equal(businessTax({ ...base, months: 6 }), 160_000);
  assert.equal(businessTax({ ...base, losses: 1_000_000 }), 37_500);
  assert.deepEqual([businessTax({ ...base, trade: null }), businessTax({ ...base, trade: null, business: 2_900_000 })], [null, 0]);
  assert.equal(businessTax({ ...base, trade: 'medical', business: 10_000_000, insuredShare: 80 }), 0, '社会保険診療の分にはかからない');
});

test('国民年金: 4 月に額が変わる。60 歳になる月の前の月まで', () => {
  assert.equal(pensionYearly(2027, '1980-05-10'), 17_920 * 3 + 18_290 * 9);
  assert.equal(pensionYearly(2027, '1960-01-01'), null);
  assert.deepEqual(pensionMonths(2027, '1967-06-01').at(-1), '2027-04', '1 日生まれは、前の月の末日に年を取る');
});

const PARTS = [
  { kind: 'medical', rate: '8.69%', base: '3,570,000', each: [{ amount: '47,300', people: '1人' }], household: null, cut: null, cap: '670,000', amount: '357,533' },
  { kind: 'support', rate: '0.0280', base: 3_570_000, each: [{ amount: 16_800, people: 1 }], cap: null, amount: 116_760 },
];
const RAW = { isNotice: true, year: '令和8年度', total: '474,200', parts: PARTS, dues: [{ due: '6月30日', amount: '118,700' }, { due: '9/30', amount: 118_500 }, { due: '12月末日', amount: 118_500 }, { due: '令和9年2月28日', amount: 118_500 }] };

test('納付通知書: 率の書き方・年度・納める日の揺れを、決まったプログラムでそろえる。合わなければ推測で直さず、そう伝える', () => {
  assert.deepEqual(['8.69%', '0.0869', '8.69/100', '８．６９％', 8.69, '0.27%', '0.0027', '93', ''].map(readRate), [8.69, 8.69, 8.69, 8.69, 8.69, 0.27, 0.27, null, null]);
  const r = parseInsurance(RAW);
  assert.ok('notice' in r);
  assert.deepEqual(r.check, []);
  assert.deepEqual([r.notice.year, r.notice.total, r.notice.parts.medical, r.notice.parts.support], [2026, 474_200, { rate: 8.69, flat: 47_300, base: 3_570_000, cap: 670_000 }, { rate: 2.8, flat: 16_800, base: 3_570_000, cap: 260_000 }]);
  // 12 月 29 日から 1 月 3 日までは役所が休み、2027-02-28 は日曜なので、次の開いている日
  assert.deepEqual(r.notice.dues.map((d) => d.on), ['2026-06-30', '2026-09-30', '2027-01-04', '2027-03-01']);
  const same = insuranceOf(r.notice, (_, p) => p.base);
  assert.deepEqual([same.matches, same.total], [true, 474_200]);
  assert.equal(insuranceOf(r.notice, () => 100_000_000).total, 930_000, '区分ごとの上限を超えない');
  const broken = parseInsurance({ ...RAW, parts: [{ ...PARTS[0], rate: null }, PARTS[1]] });
  assert.ok('notice' in broken);
  assert.deepEqual([broken.notice.parts, /率かもとの所得/.test(broken.check.join())], [{}, true]);
  assert.match(refused(parseInsurance({ ...RAW, isNotice: false })), /国民健康保険/);
  assert.match(refused(parseInsurance({ ...RAW, year: null })), /年度/);
});

test('残す答え: 知らない手・業種・マイナスの額を通さず、渡さなかった欄はそのまま', () => {
  const a = mergeOwnerOutlook(DEFAULT_OWNER_OUTLOOK, { trade: 'expert', living: '200,000', chosen: [{ id: 'mutual', amount: 50_000 }, { id: 'x' }, { id: 'ideco', amount: -5 }], facts: { mutualMonthly: 10_000, familyHelper: true, x: 1 } });
  assert.deepEqual([a.trade, a.living, a.chosen, a.facts], ['expert', 200_000, [{ id: 'mutual', amount: 50_000, done: false }, { id: 'ideco', amount: null, done: false }], { mutualMonthly: 10_000, familyHelper: true }]);
  const b = mergeOwnerOutlook(a, { trade: 'zzz', facts: { familyHelper: null } });
  assert.deepEqual([b.trade, b.living, b.facts], [null, 200_000, { mutualMonthly: 10_000 }]);
});

// ---- 窓口 ----

const [acc, boss, owner] = [who('acc'), who('boss'), who('staff')];
/** 2026 年 1 月から帳簿を付ける個人事業（免税）。毎月 60 万円の売上と 15 万円の家賃、月 20 万円の生活費。 */
async function shop(o: { closeTo: string; now: string; settings?: object; ownerSet?: boolean }): Promise<S> {
  const s = setup({ form: 'sole', start: '2026-01', settings: { taxpayer: 'exempt', taxRule: null, ...o.settings } });
  s.setClock(o.now);
  ok(await s.service.overview(acc));
  for (let m = '2026-01'; m <= o.closeTo; m = bkShiftMonth(m, 1)) await month(s, m);
  if (o.ownerSet !== false) ok(await s.service.income.setOwner(boss, 'staff'));
  return s;
}
async function month(s: S, m: string) {
  const line = (side: 'debit' | 'credit', accountId: string, amount: number) => ({ side, accountId, amount, tax: 'none' as const, taxAmount: 0, invoice: null });
  const add = (day: string, party: string, debit: string, credit: string, amount: number, memo = '') => s.store.addEntry('t1', { date: `${m}-${day}`, party, memo, source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [line('debit', debit, amount), line('credit', credit, amount)] } as never, 'acc');
  await add('10', '架空商事', 'cash', 'sales', 600_000);
  await add('20', '架空不動産', 'rent', 'cash', 150_000);
  await add('25', '', 'owner-draw', 'cash', 200_000);
  assert.ok(await s.store.closeMonth('t1', { month: m, status: 'closed', closedBy: 'acc', closedAt: `${m}-28T00:00:00Z` } as never, await s.store.fingerprint('t1', m)));
}
const outlookOf = async (s: S, year?: number, user = owner) => { const r = ok(await s.service.ownerOutlook.view(user, year)); assert.ok('outlook' in r, JSON.stringify(r)); return r.outlook; };
const SOCIAL = { birthDate: '1980-05-10', job: 'デザイナー', social: [{ label: '国民年金', amount: 215_000 }] };
const measure = (l: BkOwnerMeasure[], id: string) => l.find((m) => m.id === id)!;

test('1 年をすべて締めると、見込みの所得税は、確定申告の税額と 1 円まで同じ。途中の見込みに、残りの月の実際の数字を入れても同じになる', async () => {
  const s = await shop({ closeTo: '2026-08', now: '2026-09-15T01:00:00Z' });
  ok(await s.service.income.answer(owner, 2026, SOCIAL));
  const half = await outlookOf(s);
  assert.deepEqual([half.year, half.closedTo, half.left, half.stop], [2026, '2026-08', 4, '']);
  for (let m = '2026-09'; m <= '2026-12'; m = bkShiftMonth(m, 1)) await month(s, m);
  s.setClock('2027-01-20T01:00:00Z');
  const full = await outlookOf(s, 2026);
  const r = ok(await s.service.income.view(owner, 2026));
  assert.ok('return' in r);
  assert.equal(full.left, 0);
  assert.equal(full.base!.profit.mid, 5_400_000);
  const tax = r.return.total!.tax;
  assert.ok(tax > 0, r.return.stop);
  assert.equal(full.base!.income.mid, tax);
  assert.deepEqual([full.base!.income.low, full.base!.income.high], [tax, tax]);
  assert.equal(half.base!.income.mid, tax, '毎月同じ額なら、途中の見込みも同じ');
});

test('見られる人: 事業主と許された人だけ。帳簿の担当・管理者には、画面・お金の予定・年度の見込みのどこにも所得税と保険料が出ない', async () => {
  const s = await shop({ closeTo: '2026-08', now: '2026-09-15T01:00:00Z' });
  ok(await s.service.income.answer(owner, 2026, SOCIAL));
  ok(await s.service.ownerOutlook.save(owner, 2026, { trade: 'expert', insuranceYearly: 480_000 }));
  for (const u of [acc, boss]) {
    for (const r of [s.service.ownerOutlook.view(u), s.service.ownerOutlook.save(u, 2026, { living: 1 }), s.service.ownerOutlook.tryOut(u, 'mutual', 10_000), s.service.ownerOutlook.readNotice(u, 2026, { bytes: new Uint8Array([1]), mimeType: 'image/png' })]) {
      const x = await r;
      assert.ok('error' in x || 'closed' in x, JSON.stringify(x).slice(0, 80));
    }
    assert.equal(await s.service.ownerOutlook.cashTaxes(u, '2027-12-31'), null);
  }
  const HIDDEN = /所得税|住民税|事業税|国民健康保険|国保|年金/;
  const plan = ok(await s.service.outlook.view(acc)).outlook;
  assert.deepEqual([plan.base!.pretax.mid, plan.base!.tax, plan.base!.cash, plan.measures, plan.chosen], [5_400_000, null, null, [], null]);
  assert.doesNotMatch(JSON.stringify(plan), HIDDEN);
  // 帳簿の担当が「税も入れる」を頼んでも入らない
  const cash = ok(await s.service.cash.view(acc, 12, true)).cash;
  assert.equal(cash.owner, false);
  assert.doesNotMatch(JSON.stringify(cash.months), HIDDEN);
  // 事業主が帳簿の担当も兼ねていれば、画面では入り、秘書に渡す形には入らない
  ok(await s.service.income.allow(owner, ['acc']));
  const mine = ok(await s.service.cash.view(acc, 12, true)).cash;
  assert.equal(mine.owner, true);
  assert.match(JSON.stringify(mine.months), /住民税（第 1 期）/);
  assert.equal(ok(await s.service.cash.view(acc, 12)).cash.owner, false);
  assert.doesNotMatch(JSON.stringify(ok(await s.service.cash.view(acc, 12)).cash.months), HIDDEN);
  assert.equal(s.audits.some((a) => /480|expert/.test(JSON.stringify(a))), false);
});

test('手の比べ: 共済は税が減っても手元のお金は減る。選ぶと見込みが変わり、額の上限を超えない。条件の分からないものは聞く', async () => {
  const s = await shop({ closeTo: '2026-08', now: '2026-09-15T01:00:00Z' });
  ok(await s.service.income.answer(owner, 2026, SOCIAL));
  const v = ok(await s.service.ownerOutlook.save(owner, 2026, { trade: 'expert', insuranceYearly: 480_000 }));
  assert.ok('outlook' in v);
  const { measures, base } = v.outlook;
  assert.deepEqual([...measures.map((m) => m.id)].sort(), ['blue', 'family', 'fund', 'furusato', 'ideco', 'mutual', 'pension', 'small'].filter((id) => measures.some((m) => m.id === id)).sort());
  const mutual = measure(measures, 'mutual');
  assert.deepEqual([mutual.unit, mutual.state, mutual.asks.map((a) => a.key)], ['month', 'maybe', ['mutualMonthly']]);
  assert.ok(mutual.tax! < 0 && mutual.cash! < 0, `${mutual.tax} ${mutual.cash}`);
  assert.equal(mutual.cash, -mutual.amount! * 4 - mutual.tax!, '手元のお金の増減 = 払った額 ＋ 減る税');
  const gift = measure(measures, 'furusato');
  assert.ok(Math.abs(gift.cash! + 2_000) <= 300, `自己負担は 2,000 円ほど: ${gift.cash}`);
  const r = ok(await s.service.ownerOutlook.save(owner, 2026, { facts: { mutualMonthly: 20_000 }, chosen: [{ id: 'mutual', amount: 70_000 }] }));
  assert.ok('outlook' in r);
  assert.deepEqual([measure(r.outlook.measures, 'mutual').amount, measure(r.outlook.measures, 'mutual').state], [50_000, 'ok']);
  assert.ok(r.outlook.chosen!.income.mid < base!.income.mid && r.outlook.chosen!.cash!.mid < base!.cash!.mid);
  // 残さずに試す
  const t = ok(await s.service.ownerOutlook.tryOut(owner, 'ideco', 10_000));
  assert.ok('outlook' in t && measure(t.outlook.measures, 'ideco').chosen);
  assert.equal((await outlookOf(s)).measures.find((m) => m.id === 'ideco')!.chosen, false);
});

test('足りないものは 0 円にせず、そう伝える。締めた帳簿が足りない・年の途中から付け始めたときは、見込みを出さない', async () => {
  const s = await shop({ closeTo: '2026-08', now: '2026-09-15T01:00:00Z' });
  const v = await outlookOf(s);
  assert.deepEqual([v.base!.insurance, v.base!.business, v.base!.cash], [null, null, null]);
  assert.match(v.lacks.join('／'), /国民健康保険は入っていません.*業種が決まっていない.*確定申告の答えにありません/);
  const short = await shop({ closeTo: '2026-01', now: '2026-02-15T01:00:00Z' });
  const halt = await outlookOf(short);
  assert.ok(halt.base === null && halt.stop.length > 0, halt.stop);
});

test('年の初め: 締めた月がまだ無い年は、わけだけを出す。前の年の分の納める日と額は出す', async () => {
  const s = await shop({ closeTo: '2026-12', now: '2027-01-20T01:00:00Z' });
  ok(await s.service.income.answer(owner, 2026, SOCIAL));
  const now = await outlookOf(s, 2027);
  assert.deepEqual([now.base, now.chosen, now.measures.length], [null, null, 0]);
  assert.match(now.stop, /締めた月がありません/);
  const due = now.dues.find((d) => d.label.includes('所得税') && d.on === '2027-03-15');
  assert.ok(due && due.amount > 0, JSON.stringify(now.dues));
  assert.equal((await outlookOf(s)).year, 2026, 'ふつうに開くと、締めた年を出す');
});

test('知らせ: 10 月と 12 月に 1 度だけ、事業主と許された人だけに出す', async () => {
  const s = await shop({ closeTo: '2026-08', now: '2026-09-28T01:00:00Z' });
  ok(await s.service.income.answer(owner, 2026, SOCIAL));
  assert.equal(await s.service.ownerOutlook.notice('t1', 'staff'), null, '9 月には出さない');
  s.setClock('2026-10-01T01:00:00Z');
  const all = await s.service.ownerDeadlines.notices({ tenantId: 't1' });
  const n = all.list.find((x) => x.title.includes('税金と保険料の見込み'));
  assert.ok(n);
  assert.deepEqual([all.userIds, n.managers], [['staff'], false]);
  assert.match(n.line, /万円〜|円〜/);
  assert.equal(await s.service.ownerOutlook.notice('t1', 'staff'), null, '同じ月に 2 度は出さない');
  s.setClock('2026-12-01T01:00:00Z');
  assert.ok(await s.service.ownerOutlook.notice('t1', 'staff'));
});

test('生活費の平均から、事業主の税と国民健康保険の支払いを除く。年の違う表は使わない', () => {
  const e = (party: string, memo = '') => ({ party, memo }) as never;
  assert.deepEqual([isOwnerTax(e('税務署'), false), isOwnerTax(e('架空市', '国民健康保険'), true), isOwnerTax(e('架空市', '国民健康保険'), false), isOwnerTax(e('ジユウミンゼイ'), true), isOwnerTax(e('架空スーパー'), true)], [true, true, false, true, false]);
  assert.equal(outlookTaxRules(2027)!.personal.singleParent, 380_000);
  assert.equal(outlookTaxRules(2029), null);
});

const [OWNER, APP] = [process.env['DATABASE_OWNER_URL'], process.env['DATABASE_URL']];
dbTest('置き場（PostgreSQL）: 見込みへの答えは、事業主本人と許した人の問い合わせにだけ返る。ほかの会社には返らない', { url: OWNER, migration: 320, ready: (c) => c.query('select year from bk_owner_outlooks limit 0') }, async () => {
  const pool = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [a, b] = [`t-bko-${randomUUID().slice(0, 8)}`, `t-bko-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP!);
  try {
    for (const t of [a, b]) await pool.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    assert.equal(await store.setOwner(a, { userId: 'boss', allowed: ['wife'] }, null, 'admin'), true);
    const notice: BkInsuranceNotice = { year: 2026, total: 474_200, parts: {}, dues: [] };
    await store.saveOwnerOutlook(a, 'boss', 'boss', 2026, { ...DEFAULT_OWNER_OUTLOOK, notice, living: 1 });
    await store.saveOwnerOutlook(a, 'wife', 'boss', 2026, { ...DEFAULT_OWNER_OUTLOOK, notice, living: 2 });
    assert.deepEqual([(await store.getOwnerOutlook(a, 'boss', 'boss', 2026))?.living, (await store.getOwnerOutlook(a, 'wife', 'boss', 2026))?.living], [2, 2]);
    assert.equal(await store.getOwnerOutlook(a, 'acc', 'boss', 2026), null);
    assert.equal(await store.getOwnerOutlook(b, 'boss', 'boss', 2026), null);
    await assert.rejects(store.saveOwnerOutlook(a, 'acc', 'boss', 2026, DEFAULT_OWNER_OUTLOOK), /row-level security/);
  } finally {
    for (const t of [a, b]) await pool.query('DELETE FROM tenants WHERE id = $1', [t]).catch(() => undefined);
    await store.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
});
