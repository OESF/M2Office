/**
 * @file 消費税の申告（仕様書 第58.19.1節）の単体テスト。国税庁の「申告書の書き方」（法人用。一般用と簡易課税用）の設例と、欄ごとに 1 円まで突き合わせる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_CT_REFUND, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, bkShiftMonth } from '@m2office/shared';
import { AccountingService, MemoryAccountingStore, PostgresAccountingStore, type AccountingStore, type Repository } from '../src/index.js';
import { TAX_OFFICES } from '../src/accounting/law/tax-offices.js';
import { consumptionFromBooks, returnDue, splitInterim } from '../src/accounting/returns/books.js';
import { ZERO, consumptionReturn, twentyPercent, type CtInput } from '../src/accounting/returns/consumption.js';
import { costRows, refundForm } from '../src/accounting/returns/refund.js';
import { waitEtax } from '../src/accounting/returns/service.js';
import { buildXtx } from '../src/accounting/returns/xtx.js';
import { dbTest } from './db.js';

const p = (a: number, b: number, y = 0) => ({ y, a, b });
const blank: CtInput = { rule: 'general', food: false, sales: ZERO, returns: ZERO, badDebts: ZERO, exportSales: 0, exemptSales: 0, purchases: ZERO, purchaseReturns: ZERO, transitional: [], kinds: [], interim: { national: 0, local: 0 }, baseSales: null };
/** 一般用の書き方の設例（12 月決算。2026 年の年度）。 */
const GENERAL: CtInput = {
  ...blank, sales: p(203_878_000, 135_400_000), returns: p(4_521_120, 4_400_005), badDebts: p(0, 1_230_000), exportSales: 11_000_000, exemptSales: 7_000_000,
  purchases: p(98_628_000, 72_730_000), purchaseReturns: p(6_410_000, 3_700_000),
  transitional: [{ percent: 80, amount: p(19_000_000, 21_000_000), returns: p(1_560_000, 3_200_000) }, { percent: 70, amount: p(2_000_000, 2_000_000), returns: ZERO }],
  interim: { national: 5_460_300, local: 1_540_000 }, baseSales: 350_000_000,
};
/** 簡易課税用の書き方の設例（小売業と飲食店）。 */
const SIMPLE: CtInput = {
  ...blank, rule: 'simple', sales: p(19_192_000, 11_516_000), returns: p(1_250_000, 756_000), badDebts: p(0, 560_000), exportSales: 1_100_000,
  kinds: [{ kind: 4, sales: p(0, 3_804_000), returns: p(0, 300_000) }, { kind: 2, sales: p(19_192_000, 7_712_000), returns: p(1_250_000, 456_000) }],
};

/** 付表の行を `[A, B, C]`（1 つの額の行は `C`）で取り出して比べる。 */
function check(input: CtInput, want: Record<string, [number, number, number] | number>) {
  const { boxes } = consumptionReturn(input);
  for (const [k, w] of Object.entries(want)) assert.deepEqual(typeof w === 'number' ? boxes[`${k}C`] : [boxes[`${k}A`], boxes[`${k}B`], boxes[`${k}C`]], w, k);
}

test('消費税（原則）: 国税庁の書き方の設例と、すべての欄が 1 円まで同じ', () => {
  check(GENERAL, {
    '1-3:1-1': [188_775_925, 123_090_909, 311_866_834], '1-3:1': [188_775_000, 123_090_000, 311_865_000], '1-3:2': [11_779_560, 9_601_020, 21_380_580],
    '2-3:1': [184_589_703, 119_090_905, 303_680_608], '2-3:4': 314_680_608, '2-3:7': 321_680_608, '2-3:9': [92_218_000, 69_030_000, 161_248_000], '2-3:10': [5_328_151, 4_894_855, 10_223_006],
    '2-3:11': [19_440_000, 19_800_000, 39_240_000], '2-3:12': [887_003, 1_109_016, 1_996_019], '2-3:17': [6_215_154, 6_003_871, 12_219_025], '2-3:26': [6_215_154, 6_003_871, 12_219_025],
    '1-3:5': [261_220, 312_000, 573_220], '1-3:6': [0, 87_218, 87_218], '1-3:7': [6_476_374, 6_403_089, 12_879_463], '1-3:9': 8_501_100, '1-3:11': 8_501_100, '1-3:13': 2_397_700,
    'h1:11': 3_040_800, 'h1:22': 857_700, 'h1:26': 3_898_500, 'h2:7': 311_866_834, 'h2:20': 8_501_100,
  });
  const r = consumptionReturn(GENERAL);
  assert.equal(r.sheets.find((s) => s.id === '2-3')!.rows.find((x) => x.no === '8')!.text, '97.82%');
  assert.deepEqual([r.year, r.total], [10_898_800, { national: 3_040_800, local: 857_700, sum: 3_898_500 }]);
});

test('消費税（簡易）: 国税庁の書き方の設例と、すべての欄が 1 円まで同じ。いちばん多い控除を選ぶ', () => {
  check(SIMPLE, {
    '4-3:1-1': [17_770_370, 10_469_090, 28_239_460], '4-3:1': [17_770_000, 10_469_000, 28_239_000], '4-3:2': [1_108_848, 816_582, 1_925_430], '4-3:5': [72_222, 53_607, 125_829],
    '5-3:4': [1_036_626, 762_975, 1_799_601], '5-3:6': [16_612_963, 9_781_818, 26_394_781], '5-3:8': [16_612_963, 6_596_364, 23_209_327], '5-3:10': [0, 3_185_454, 3_185_454],
    '5-3:13': [1_036_649, 762_982, 1_799_631], '5-3:15': [1_036_649, 514_516, 1_551_165], '5-3:17': [0, 248_466, 248_466], '5-3:20': [829_300, 560_685, 1_389_985],
    '5-3:21': [829_300, 610_380, 1_439_680], '5-3:28': [829_300, 560_685, 1_389_985], '5-3:37': [829_300, 610_380, 1_439_680],
    '4-3:6': [0, 39_709, 39_709], '4-3:7': [901_522, 703_696, 1_605_218], '4-3:9': 320_200, '4-3:13': 90_300, 'h1:15': 27_494_781,
  });
  const r = consumptionReturn(SIMPLE);
  assert.equal(r.sheets.find((s) => s.id === '5-3')!.rows.find((x) => x.no === '8')!.text, '87.9%');
});

test('消費税: 戻る申告・中間の納めすぎ・75% 以上の 2 つの事業でも、欄のつじつまが合う', () => {
  const back = consumptionReturn({ ...GENERAL, purchases: p(500_000_000, 72_730_000) });
  const at = (k: string) => back.boxes[`${k}C`]!;
  assert.equal(at('1-3:8'), at('1-3:7') - at('1-3:2'), '還付は、端数を切り捨てない');
  assert.equal(at('1-3:12'), Number((BigInt(at('1-3:8')) * 22n) / 78n));
  assert.equal(back.total.sum, -(at('1-3:8') + at('1-3:12') + 5_460_300 + 1_540_000));
  assert.equal(back.boxes['h2:20C'], -at('1-3:8'), '第二表の ⑳ は、戻るときマイナス');
  // 第一種 40%・第五種 45%・第六種 15% → どの 1 種も 75% に満たず、一と五だけが 2 種で 75% 以上
  const two = consumptionReturn({ ...blank, rule: 'simple', sales: p(0, 11_000_000), kinds: [{ kind: 1, sales: p(0, 4_400_000), returns: ZERO }, { kind: 5, sales: p(0, 4_950_000), returns: ZERO }, { kind: 6, sales: p(0, 1_650_000), returns: ZERO }] });
  assert.deepEqual(two.sheets.find((s) => s.id === '5-3')!.rows.map((r) => r.no).filter((n) => Number(n) >= 20), ['20', '25', '37']);
  // 原則: 312,000×90% + 351,000×50% + 117,000×40% = 503,100。特例: 312,000×90% + 残り 468,000×50% = 514,800
  assert.deepEqual([two.boxes['5-3:20C'], two.boxes['5-3:25C'], two.boxes['5-3:37C']], [503_100, 514_800, 514_800]);
  assert.equal(consumptionReturn({ ...blank, rule: 'simple', sales: p(0, 11_000_000), kinds: [{ kind: 5, sales: p(0, 11_000_000), returns: ZERO }] }).boxes['5-3:5C'], 390_000);
});

test('消費税（食料品 1% の様式・原則）: 0.78% の列を足して計算し、食料品が無ければ納める額は前の様式と同じ。第二表は番号がずれる', () => {
  // 食料品 10,100,000（税抜 1,000 万円）、8% の新聞 1,080,000、標準 5,500,000。仕入れは食料品 6,060,000 と、登録の無い相手の食料品 1,010,000（70%）、標準 3,300,000
  const input: CtInput = { ...blank, food: true, sales: p(1_080_000, 5_500_000, 10_100_000), returns: p(108_000, 0, 101_000), badDebts: p(0, 0, 20_200), purchases: p(0, 3_300_000, 6_060_000), transitional: [{ percent: 70, amount: p(0, 0, 1_010_000), returns: ZERO }] };
  const { boxes, sheets, total } = consumptionReturn(input);
  const row = (k: string) => ['Y', 'A', 'B', 'C'].map((c) => boxes[`${k}${c}`]);
  assert.deepEqual(row('1-3:1-1'), [10_000_000, 1_000_000, 5_000_000, 16_000_000]);
  assert.deepEqual(row('1-3:2'), [78_000, 62_400, 390_000, 530_400]);
  assert.deepEqual([row('2-3:1'), row('2-3:10'), row('2-3:12')], [[9_900_000, 900_000, 5_000_000, 15_800_000], [46_800, 0, 234_000, 280_800], [5_460, 0, 0, 5_460]]);
  assert.deepEqual([row('1-3:4'), row('1-3:5'), row('1-3:6')], [[52_260, 0, 234_000, 286_260], [780, 6_240, 0, 7_020], [156, 0, 0, 156]]);
  // 530,400 − 293,436 = 236,964 → 236,900。地方は × 22/78 = 66,817 → 66,800
  assert.deepEqual([boxes['1-3:9C'], total], [236_900, { national: 236_900, local: 66_800, sum: 303_700 }]);
  assert.deepEqual(['5', '6', '7', '8', '12', '16', '17', '18', '19', '20', '22', '25'].map((n) => boxes[`h2:${n}C`]), [10_000_000, 1_000_000, 5_000_000, 16_000_000, 530_400, 78_000, 62_400, 390_000, 7_020, 7_020, 236_900, 236_900]);
  const sheet = sheets.find((s) => s.id === '1-3')!;
  assert.deepEqual([sheet.cols, sheet.rows[2]!.cells], [['食料品 0.78%', '軽減 6.24%', '標準 7.8%', '合計'], [78_000, 62_400, 390_000, 530_400]]);
  assert.equal(sheets.find((s) => s.id === '2-3')!.rows.find((r) => r.no === '8')!.cells!.at(-1), '100.00%');
  for (const i of [GENERAL, SIMPLE]) {
    const [old, now] = [consumptionReturn(i), consumptionReturn({ ...i, food: true })];
    assert.deepEqual(now.total, old.total);
    assert.ok(!Object.keys(old.boxes).some((k) => k.endsWith('Y')) && old.sheets.every((s) => !s.cols), '前の様式に、0.78% の列は出ない');
  }
});

test('消費税（食料品 1% の様式・簡易）: 国税庁の Q&A の計算例。食料品は全額を控除し、75% の判定からも除く', () => {
  const kind = (k: number, b: number, y = 0) => ({ kind: k, sales: p(0, b, y), returns: ZERO });
  // 問 3-6: 食料品 2,000 万円・雑貨 300 万円（第二種）・店内の飲食 100 万円（第四種）。税額 60 万円、控除 20 ＋ 30 万円、納める額 10 万円（国と地方の合計）
  const six: CtInput = { ...blank, rule: 'simple', food: true, sales: p(0, 4_400_000, 20_200_000), kinds: [kind(2, 3_300_000, 20_200_000), kind(4, 1_100_000)] };
  const a = consumptionReturn(six);
  assert.deepEqual(['Y', 'A', 'B', 'C'].map((c) => a.boxes[`4-3:2${c}`]), [156_000, 0, 312_000, 468_000], '60 万円の 78%');
  assert.equal(a.boxes['4-3:4Y'], 156_000, '売上の税額と同じ額を控除する');
  assert.equal(a.boxes['5-3:20C'], 234_000, '原則の計算の控除は、30 万円の 78%');
  assert.equal((468_000 - 156_000 - 234_000) / 0.78, 100_000, 'Q&A の納める額');
  // Q&A の額は 75% の特例を使わない計算。雑貨が、食料品を除いてちょうど 75% なので、M2Office は有利な 80% を選ぶ
  assert.deepEqual([a.boxes['5-3:21C'], a.boxes['5-3:kind75'], a.total.sum], [249_600, 2, 80_000]);
  assert.deepEqual([a.boxes['5-3:6C'], a.boxes['h1:15C']], [4_000_000, 24_000_000], '付表5-3 には入れず、第一表の課税売上高には入れる');
  assert.equal(a.sheets.find((s) => s.id === '5-3')!.cols, undefined);
  // 問 3-7: 食料品 2,500 万円・雑貨 800 万円・店内の飲食 200 万円。800 ÷ 1,000 ＝ 80% なので、全部に 80%
  const b = consumptionReturn({ ...blank, rule: 'simple', food: true, sales: p(0, 11_000_000, 25_250_000), kinds: [kind(2, 8_800_000, 25_250_000), kind(4, 2_200_000)] });
  assert.equal(b.sheets.find((s) => s.id === '5-3')!.rows.find((r) => r.no === '8')!.text, '80.0%');
  assert.deepEqual([b.boxes['5-3:37C'], b.total.sum], [624_000, 200_000]);
  // 食料品だけの会社は、納める額が無い。返品があっても、控除が税額を超えない
  const only = consumptionReturn({ ...blank, rule: 'simple', food: true, sales: p(0, 0, 10_100_000), returns: p(0, 0, 101_000), kinds: [{ kind: 2, sales: p(0, 0, 10_100_000), returns: p(0, 0, 101_000) }] });
  assert.deepEqual([only.boxes['4-3:4Y'], only.boxes['4-3:7C'], only.boxes['5-3:kind'], only.total.sum], [77_220, 78_000, 2, 0]);
  // 2 割の特例でも、食料品の分は全額を控除する: 468,000 − 156,000 − 249,600 = 62,400 → 国 62,400 と地方 17,600
  assert.equal(twentyPercent(a, '4-3'), 80_000);
});

test('帳簿から集める: 1% は 2027 年 4 月 1 日からの日付だけ。変わった後の 8% は止めずに件数を示し、様式は期間の終わりで選ぶ', () => {
  const accounts = [{ id: 'sales', name: '売上高', section: 'sales', role: null, tax: 'food', variable: false, active: true, sort: 1 }, { id: 'purchase', name: '仕入高', section: 'cogs', role: null, tax: 'food', variable: true, active: true, sort: 2 }] as never;
  const line = (date: string, kind: 'sales' | 'purchase', rate: number, amount: number) => ({ date, party: '', lines: [{ side: kind === 'sales' ? 'credit' : 'debit', accountId: kind === 'sales' ? 'sales' : 'purchase', amount, tax: { kind, rate, deduct: kind === 'sales' ? 0 : 100, verified: true }, taxAmount: 0 }] }) as never;
  const at = (from: string, to: string, entries: never[], taxRule: 'general' | 'simple' = 'general') => consumptionFromBooks({ from, to, months: 12, entries, accounts, settings: { taxpayer: 'taxable', taxRule }, answers: { simpleRate: 80, simpleKinds: {}, interimConsumption: null }, baseSales: null });
  const entries = [line('2027-03-31', 'sales', 8, 1_080_000), line('2027-04-01', 'sales', 1, 1_010_000), line('2027-04-02', 'sales', 8, 108_000), line('2027-04-03', 'purchase', 1, 505_000), line('2027-04-04', 'purchase', 8, 5_400)];
  const b = at('2026-05', '2027-04', entries);
  assert.deepEqual([b.form, b.input.food, b.input.sales, b.input.purchases], ['', true, p(1_188_000, 0, 1_010_000), p(5_400, 0, 505_000)]);
  assert.match(b.notes.join(), /8% のままの売上 1 件（税込 108,000 円）と仕入れ 1 件（税込 5,400 円）/);
  assert.doesNotMatch(at('2026-05', '2027-04', entries, 'simple').notes.join(), /仕入れ/);
  const before = at('2026-04', '2027-03', [line('2027-03-31', 'sales', 1, 101_000)]);
  assert.deepEqual([before.input.food, /1%/.test(before.form)], [false, true], '4 月より前の 1% は、直すまで止める');
  assert.match(at('2028-05', '2029-04', []).form, /2029 年 4 月/);
  assert.equal(at('2028-04', '2029-03', []).form, '');
});

test('中間に納めた額は、国と地方に分ける。期限は休みの日なら次の日に延びる', () => {
  assert.deepEqual([splitInterim(0), splitInterim(641_000), splitInterim(641_000, 141_000), splitInterim(641_050), splitInterim(100, 200)], [{ national: 0, local: 0 }, { national: 500_000, local: 141_000 }, { national: 500_000, local: 141_000 }, null, null]);
  assert.deepEqual([returnDue('2026-03', false), returnDue('2025-12', false), returnDue('2026-10', false), returnDue('2026-03', true)], ['2026-06-01', '2026-03-02', '2027-01-04', '2026-06-30']);
});

const FILER = { taxOffice: '01101', etaxId: '1234 5678 9012 3456', corporateNumber: '1234567890123', name: '株式会社青葉商店', postalCode: '100-0001', address: '東京都千代田区 1-1 <A> & B', phone: '03-0000-0000', representative: '青葉　太郎' };
const TO = '2026-03';
const ok = <T extends object>(v: T | { error: string }): T => { assert.ok(!('error' in v), JSON.stringify(v)); return v as T; };

/** 2025 年 4 月からの 1 年の帳簿を持つ会社。 */
async function company(o: { settings?: object; store?: AccountingStore; tenant?: string; now?: string; /** 帳簿の年度を、この年数だけ後にずらす */ later?: number } = {}) {
  const on = (d: string) => `${Number(d.slice(0, 4)) + (o.later ?? 0)}${d.slice(4)}`;
  const to = on(TO);
  const store = o.store ?? new MemoryAccountingStore();
  const t = o.tenant ?? 't1';
  const settings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社青葉商店', fiscalYearStartMonth: 4, invoiceRegistrationNumber: 'T1234567890123' },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: ['acc'], viewerUserIds: ['ceo'], startMonth: on('2025-04'), taxpayer: 'taxable' as const, taxRule: 'general' as const, taxMethod: 'excluded' as const, ...o.settings },
  };
  const users = ['acc', 'ceo'].map((id) => ({ id, displayName: id, roles: ['member'], status: 'active' }));
  const sent: string[] = [];
  const audits: object[] = [];
  const clock = { now: o.now ?? '2026-05-04T01:00:00Z' };
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings, listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS,
    appendAudit: async (a: object) => { audits.push(a); }, createNotification: async (n: { title: string }) => { sent.push(n.title); }, listUserCompartments: async () => [], listCompartments: async () => [],
  } as unknown as Repository;
  const service = new AccountingService({
    store, repo, now: () => new Date(clock.now), files: {} as never, expenses: { listItems: async () => [] } as never, payroll: {} as never, employees: {} as never, sales: { listDocs: async () => [], listOrders: async () => [] },
    llmFor: async () => { throw new Error('申告に AI は使わない'); },
  });
  const me = { tenantId: t, userId: 'acc' };
  const add = async (date: string, accountId: string, amount: number, over: object = {}) => ok(await service.addEntry(me, { date: on(date), direction: 'out', accountId, amount, tax: 'standard', ...over })).entry;
  await add('2025-05-10', 'sales', 11_000_000, { direction: 'in' });
  await add('2025-06-10', 'sales', 2_160_000, { direction: 'in', tax: 'food' });
  await add('2025-07-10', 'sales', 300_000, { direction: 'in', tax: 'export' });
  await add('2025-08-10', 'interest-income', 1_000, { direction: 'in', tax: 'none' });
  await add('2025-09-10', 'purchase', 4_400_000, { qualified: true });
  await add('2025-10-10', 'supplies', 110_000, { qualified: false, party: '登録の無い店' });
  await add('2025-11-10', 'fee', 22_000);
  const finish = async () => {
    for (let m = on('2025-04'); m <= to; m = bkShiftMonth(m, 1)) assert.ok(await store.closeMonth(t, { month: m, status: 'closed', closedBy: 'acc', closedAt: '2026-05-01T00:00:00Z' }, await store.fingerprint(t, m)));
    for (const k of ['assets', 'inventory', 'accruals', 'prepaids', 'bad-debts', 'officer', 'entertainment'] as const) ok(await service.closing.act(me, to, k, 'none'));
    ok(await service.closing.act(me, to, 'consumption', 'post'));
  };
  return { service, store, me, add, finish, sent, audits, clock };
}

test('申告: 帳簿から集めた額で申告書を作り、残りを終えると e-Tax のファイルになる。見られるのは担当だけ', async () => {
  const c = await company();
  const r = c.service.returns;
  assert.ok('error' in await r.view({ tenantId: 't1', userId: 'ceo' }), '帳簿を見られる人でも、申告は見られない');
  let v = ok(await r.view(c.me)).return;
  // 国: 10,000,000×7.8% + 2,000,000×6.24% = 904,800。控除: 312,000 + 1,560 + 110,000×7.8/110×80% = 6,240 → 585,000。地方 165,000
  assert.deepEqual([v.to, v.due, v.total], [TO, '2026-06-01', { national: 585_000, local: 165_000, sum: 750_000 }]);
  assert.deepEqual(v.sources.map((s) => [s.label, s.accountId, s.rate, s.amount]), [
    ['課税売上', 'sales', 10, 11_000_000], ['課税売上', 'sales', 8, 2_160_000], ['輸出などの免税の売上', 'sales', 0, 300_000], ['非課税の売上', 'interest-income', 0, 1_000],
    ['控除できる仕入れ', 'purchase', 10, 4_400_000], ['控除できる仕入れ', 'fee', 10, 22_000], ['80% を控除できる仕入れ', 'supplies', 10, 110_000],
  ]);
  assert.match(v.notes.join(), /登録番号を確かめていない仕入れが 1 件/);
  assert.equal(v.filer.corporateNumber, '1234567890123', '登録番号から法人番号を出す');
  assert.ok(v.todo.length >= 4);
  assert.ok('error' in await r.download(c.me, TO, 'xtx'), '残りがあるうちは、出すためのファイルを作らない');

  ok(await r.saveFiler(c.me, { ...FILER, 知らない欄: 'x' }));
  ok(await r.answer(c.me, TO, { baseSales: 20_000_000, checked: true }));
  await c.finish();
  v = ok(await r.view(c.me)).return;
  assert.deepEqual([v.todo, v.filerGaps], [[], []]);
  const closing = ok(await c.service.closing.view(c.me)).closing;
  assert.equal(closing.consumption.due, v.total!.sum, '決算の計上と、申告書の額が同じになる');
  const file = ok(await r.download(c.me, TO, 'xtx'));
  const xml = new TextDecoder().decode(file.bytes);
  for (const x of ['<RSH0020 VR="26.0.0" id="RSH0020">', '<SHA010 VR="11.0" id="SHA010-1"', '<SHB017 VR="2.0"', '<SHB033 VR="2.0"', '<AAJ00100>585000</AAJ00100>', '<AAK00130>750000</AAK00130>', '<gen:zeimusho_CD>01101</gen:zeimusho_CD><gen:zeimusho_NM>麹町</gen:zeimusho_NM>',
    '<NOZEISHA_ID ID="NOZEISHA_ID">1234567890123456</NOZEISHA_ID>', '1-1 &lt;A&gt; &amp; B', '<AAM00030>20000</AAM00030>', '<DTD00000>99.99</DTD00000>', '<gen:era>5</gen:era><gen:yy>7</gen:yy><gen:mm>4</gen:mm>']) assert.ok(xml.includes(x), x);
  assert.ok(!xml.includes('Signature') && !xml.includes('<AAJ00090>'), '署名は付けない。当てはまらない欄は空ける');
  assert.equal(new TextDecoder().decode(ok(await r.download(c.me, TO, 'pdf')).bytes.slice(0, 5)), '%PDF-');

  assert.ok('error' in await r.file(c.me, TO, '2026-03-31'), '年度の終わる前の日は入れられない');
  assert.equal(ok(await r.file(c.me, TO, '2026-05-04')).return.changed, false);
  ok(await c.service.closing.act(c.me, TO, 'consumption', 'undo'));
  ok(await c.service.reopen(c.me, TO, '直し') as object);
  await c.add('2026-03-30', 'sales', 110_000, { direction: 'in' });
  assert.equal(ok(await r.view(c.me)).return.changed, true, '出した後に数字が変わったら知らせる');
  assert.ok(!JSON.stringify(c.audits).includes('1234567890123456'), '操作の記録に、会社の番号を残さない');
});

test('申告: 2027 年 4 月からの年度は、新しい様式で計算して控えを作る。e-Tax のファイルは、受付が始まるまで作らない', async () => {
  const c = await company({ later: 2, now: '2028-05-04T01:00:00Z' });
  const to = '2028-03';
  ok(await c.service.returns.saveFiler(c.me, FILER));
  ok(await c.service.returns.answer(c.me, to, { baseSales: 20_000_000, checked: true }));
  await c.finish();
  const v = ok(await c.service.returns.view(c.me)).return;
  // 国: 780,000 + 食料品 2,138,000×0.78% = 16,676。控除: 313,560 + 登録の無い 110,000×7.8/110×70% = 5,460 → 477,656。地方 134,707
  assert.deepEqual([v.to, v.stop, v.todo, v.total], [to, '', [], { national: 477_600, local: 134_700, sum: 612_300 }]);
  assert.equal(ok(await c.service.closing.view(c.me)).closing.consumption.due, 612_300, '決算の計上も同じ額');
  assert.match(v.noFile, /確定した仕様/, '受付が始まっても、確定した仕様と見比べるまでは渡さない');
  const no = await c.service.returns.download(c.me, to, 'xtx');
  assert.ok('error' in no && no.error === v.noFile);
  assert.equal(new TextDecoder().decode(ok(await c.service.returns.download(c.me, to, 'pdf')).bytes.slice(0, 5)), '%PDF-');
});

test('新しい様式の e-Tax のデータ: 0.78% の欄と新しい番号で書き、受付と仕様の確かめの両方がそろうまで渡さない', () => {
  assert.match(waitEtax('2027-05-23', '2027-05-20'), /5 月 24 日/);
  assert.match(waitEtax('2027-05-24', ''), /確定した仕様/);
  assert.equal(waitEtax('2027-05-24', '2027-05-20'), '');
  assert.match(waitEtax('2027-06-01'), /確定した仕様/, '下書きのままなら、日が来ても渡さない');
  const blank: CtInput = { rule: 'general', food: true, sales: ZERO, returns: ZERO, badDebts: ZERO, exportSales: 0, exemptSales: 0, purchases: ZERO, purchaseReturns: ZERO, transitional: [], kinds: [], interim: { national: 0, local: 0 }, baseSales: 20_000_000 };
  const filer = { ...FILER, refund: null, nameKana: '', representativeKana: '' } as never;
  const write = (i: CtInput, shop?: string) => buildXtx({ rule: i.rule, filer, officeName: '麹町', from: '2027-04-01', to: '2028-03-31', today: '2028-05-20', boxes: consumptionReturn(i).boxes, refund: false, food: i.food ?? false, ...(shop === undefined ? {} : { shop }) });
  const has = (xml: string, list: string[]) => { for (const x of list) assert.ok(xml.includes(x), x); };
  const g: CtInput = { ...blank, sales: p(0, 11_000_000, 20_200_000), purchases: p(0, 1_100_000, 5_050_000) };
  has(write(g), ['<RSH0020 VR="27.0.0"', '<SHA010 VR="12.0"', '<SHB017 VR="3.0"', '<SHB033 VR="3.0"', '<AAI00023 IDREF="NOZEISHA_ZIP"/><AAI00030 ', '<AAN00013 IDREF="NOZEISHA_ZIP"/><AAN00010 ',
    '<AAQ00035>20000000</AAQ00035><AAQ00040>0</AAQ00040><AAQ00050>10000000</AAQ00050><AAQ00060>30000000</AAQ00060>', '<AAS00000>936000</AAS00000>', '<AAT00035>156000</AAT00035>', '<DSB00005>20000000</DSB00005><DSB00010>0</DSB00010>', '<DTE00055>39000</DTE00055>']);
  // 個人も帳票の版は同じになる
  has(write(g, '架空商店'), ['<RSH0010 VR="27.0.0"', '<SHA010 VR="12.0"', '<AAI00070 IDREF="NOZEISHA_YAGO"/>']);
  const old = write({ ...g, food: false, sales: p(0, 11_000_000), purchases: p(0, 1_100_000) });
  assert.ok(!/AAQ00035|AAI00023|DSB00005|VR="27/.test(old), 'いまの様式には、新しい欄を書かない');
  // 簡易課税: 1 種類の事業だけなら、第一表の事業区分ごとの売上から食料品を除く（第58.30.4節）
  const s = (b: number, y: number): CtInput => ({ ...blank, rule: 'simple', sales: p(0, b, y), kinds: [{ kind: 2, sales: p(0, b, y), returns: ZERO }] });
  has(write(s(3_300_000, 10_100_000)), ['<SHA020 VR="11.0"', '<SHB047 VR="2.0"', '<SHB067 VR="2.0"', '<ABI00170>13000000</ABI00170>', '<ABL00070>3000</ABL00070><ABL00080>100.0</ABL00080>', '<ABP00035>10000000</ABP00035>', '<DUF00015>78000</DUF00015>']);
  assert.ok(!write(s(0, 10_100_000)).includes('ABL00070'), '食料品だけなら、事業区分の欄は空ける');
});

test('還付の明細書: 戻る申告に、帳簿から作った明細書を付ける。理由と足りない住所だけを会社が足せる', async () => {
  const c = await company();
  const r = c.service.returns;
  assert.equal(ok(await r.view(c.me)).return.refund, null, '納める申告には付けない');
  await c.add('2025-11-20', 'machinery', 33_000_000, { qualified: true, party: '架空機械', memo: 'オーブン' });
  await c.add('2025-11-25', 'purchase', 2_200_000, { qualified: true, party: '架空製粉' });
  await c.add('2025-12-25', 'purchase', 2_200_000, { qualified: true, party: '架空製粉' });
  await c.add('2025-12-01', 'sales', 3_300_000, { direction: 'in', party: '架空百貨店' });
  await c.add('2025-12-02', 'salary', 4_000_000, { tax: 'none', party: '従業員 一' });
  let v = ok(await r.view(c.me)).return;
  assert.ok(v.total!.sum < 0);
  assert.deepEqual(v.refund!.reasons, { export: false, invest: true, other: '' }, '設備投資で戻ることを、帳簿から決める');
  assert.deepEqual(v.refund!.parties.map((x) => [x.name, x.buys, x.needs]), [['架空百貨店', false, true], ['架空製粉', true, true], ['架空機械', true, true]]);
  assert.match(v.notes.join(), /住所の分からない相手が 3 件/);
  assert.doesNotMatch(v.notes.join(), /e-Tax のソフトで足して/);
  const sheet = (id: string) => v.sheets.find((s) => s.id === id)!;
  assert.deepEqual(sheet('R:sales').rows[0]!.cells, ['架空百貨店', '2025-12-01', '', 3_000], '法人は、税抜きの千円で書く');
  assert.deepEqual(sheet('R:stock').rows[0]!.cells, ['架空製粉', '継続', '', '', 4_000], '続けて買っている相手は、期間の分をまとめる');
  assert.deepEqual(sheet('R:assets').rows[0]!.cells, ['架空機械', '2025-11-20', '', '', 30_000]);
  const [goods, sga] = sheet('R:costs').rows;
  assert.deepEqual([goods!.cells, sga!.cells![1]], [[8_000, 0, 8_000], 4_000], '給与は「課税仕入れにならないもの」に入る');

  const [shop, mill, machine] = v.refund!.parties;
  ok(await r.answer(c.me, TO, { refund: { note: '工場を新しくしたため。', other: '長'.repeat(80), parties: { [shop!.id]: { address: '東京都架空区 1-1' }, [mill!.id]: { number: 'T1234567890123' }, [machine!.id]: { address: '東京都架空区 2-2', number: '12' } } } }));
  ok(await r.answer(c.me, TO, { refund: { export: true, 知らない欄: 1 } }));
  v = ok(await r.view(c.me)).return;
  assert.deepEqual([v.refund!.reasons.export, v.refund!.reasons.other.length, v.refund!.parties.filter((x) => x.needs).length], [true, 60, 0], '前の答えを残して重ねる。登録番号があれば、住所は要らない');
  assert.equal(v.refund!.parties[2]!.number, '', '13 桁でない番号は受けない');
  assert.ok(!JSON.stringify(c.audits).includes('架空区'), '操作の記録に、相手の住所を残さない');

  ok(await r.saveFiler(c.me, { ...FILER, refund: { kind: 'bank', bank: '架空', bankKind: 1, branch: '本店', branchKind: 1, deposit: 1, number: '1234567' } }));
  ok(await r.answer(c.me, TO, { baseSales: 20_000_000, checked: true }));
  await c.finish();
  const xml = new TextDecoder().decode(ok(await r.download(c.me, TO, 'xtx')).bytes);
  for (const x of ['<SHC015 VR="2.0" id="SHC015-1"', '<rdf:description about="#SHC015-1"/>', '<CIB00010><kubun_CD>1</kubun_CD></CIB00010>', '<CIC00020><kubun_CD>2</kubun_CD></CIC00020>', '<CID00480>継続</CID00480><CID00490>4000</CID00490><CID00495>1234567890123</CID00495>', '<CIE00000>工場を新しくしたため。</CIE00000>']) assert.ok(xml.includes(x), x);
  assert.equal(new TextDecoder().decode(ok(await r.download(c.me, TO, 'pdf')).bytes.slice(0, 5)), '%PDF-');
});

test('還付の明細書: 前の年度に入れた住所は次の年度でも使い、理由と特殊事情は持ち越さない', async () => {
  const c = await company();
  const last = { ...DEFAULT_CT_REFUND, export: true, note: '前の年度のわけ', parties: { 架空機械: { address: '東京都架空区 9-9' } } };
  await c.store.saveReturn('t1', '2025-03', 'consumption', { extended: true, refund: last }, 'acc');
  await c.add('2025-11-20', 'machinery', 33_000_000, { qualified: true, party: '架空機械' });
  const v = ok(await c.service.returns.view(c.me)).return;
  assert.deepEqual(v.refund!.parties.map((x) => [x.name, x.address, x.needs]), [['架空機械', '東京都架空区 9-9', false]]);
  assert.deepEqual([v.answers.extended, v.answers.refund!.note, v.refund!.reasons.export], [true, '', false]);
});

test('還付の明細書: 個人は円で上から 5 件。返品と貸倒れは分けて書き、相手の無い売上と輸出の税関は知らせる', () => {
  const accounts = [['sales', '売上高', 'sales'], ['back', '売上値引', 'sales'], ['bad-debt', '貸倒金', 'sga'], ['purchase', '仕入高', 'cogs'], ['cip', '建設仮勘定', 'fixed-asset'], ['building', '建物', 'fixed-asset'], ['land', '土地', 'fixed-asset'], ['deposit', '敷金', 'fixed-asset'], ['depreciation', '減価償却費', 'sga'], ['cash', '現金', 'current-asset']]
    .map(([id, name, section], i) => ({ id, name, section, role: null, tax: 'none', variable: false, active: true, sort: i })) as never[];
  let id = 0;
  const none = { kind: 'none', rate: 0, deduct: 0, verified: true };
  const row = (side: string, accountId: string, amount: number, tax: object = none) => ({ side, accountId, amount, tax, taxAmount: 0 });
  const tax = (kind: string, rate = 10) => ({ kind, rate, deduct: 100, verified: true });
  const entry = (date: string, party: string, lines: object[], source = 'manual') => ({ id: `e${id++}`, date, party, memo: '', source, lines });
  const entries = [
    ...[1, 2, 3, 4, 5, 6].map((n) => entry(`2026-0${n}-01`, `架空の客 ${n}`, [row('credit', 'sales', n * 1_100_000, tax('sales'))])),
    entry('2026-07-01', '', [row('credit', 'sales', 2_200_000, tax('sales'))]),
    entry('2026-07-02', '架空の客 1', [row('debit', 'back', 1_320_000, tax('sales'))]),
    entry('2026-07-03', '架空の客 2', [row('debit', 'bad-debt', 1_210_000, tax('sales'))]),
    entry('2026-07-04', '架空貿易', [row('credit', 'sales', 90_000_000, tax('sales-export', 0))]),
    entry('2026-08-01', '架空建設', [row('debit', 'cip', 77_000_000, tax('purchase'))]),
    entry('2026-09-01', '', [row('debit', 'building', 77_000_000), row('credit', 'cip', 77_000_000)]),
    entry('2026-09-02', '架空不動産', [row('debit', 'land', 10_000_000), row('debit', 'deposit', 500_000)]),
    entry('2026-12-31', '', [row('debit', 'depreciation', 1_000_000), row('credit', 'building', 1_000_000)], 'closing'),
    entry('2026-10-01', '従業員 一', [row('debit', 'purchase', 1_650_000, tax('purchase'))], 'expense'),
  ] as never[];
  const make = (boxes: Record<string, number>) => refundForm({ entries, accounts, settings: { taxpayer: 'taxable', taxMethod: 'included' }, boxes, sole: true, known: new Map([['架空建設', { number: 'T1234567890123' }]]) });
  assert.equal(make({ '1-3:8C': 0 }), null);
  const f = make({ '1-3:8C': 3_000_000, 'h:export': 90_000_000, '2-3:17C': 5_577_000 })!;
  assert.deepEqual(f.sales.map((x) => [x.what, x.amount]), [['売上高', 6_600_000], ['売上高', 5_500_000], ['売上高', 4_400_000], ['売上高', 3_300_000], ['売上高', 2_200_000]]);
  assert.deepEqual([f.excluded, f.reasons], [false, { export: true, invest: true, other: '' }]);
  assert.deepEqual(f.stock, [], '従業員の立て替えは、取引先として書かない');
  assert.deepEqual(f.assets.map((x) => [x.party, x.number, x.address, x.amount]), [['架空建設', '1234567890123', '', 77_000_000]]);
  // 土地は「課税仕入れにならないもの」。建物への振り替え・敷金・償却は、取得に数えない
  assert.deepEqual(costRows(f).map((x) => [x.no, x.book, x.off, x.taxed]), [['1', 1_650_000, 0, 1_650_000], ['2', 1_000_000, 1_000_000, 0], ['3', 87_000_000, 10_000_000, 77_000_000], ['4', 89_650_000, 11_000_000, 78_650_000]]);
  assert.match(f.notes.join(), /相手の名前の無い課税売上 2,200,000 円/);
  assert.match(f.notes.join(), /税関/);
  // 件数の上限に入れば、返品と貸倒れは売上と別の行になる
  const few = refundForm({ entries: entries.slice(7, 9), accounts, settings: { taxpayer: 'taxable', taxMethod: 'included' }, boxes: { '1-3:8C': 1 }, sole: true, known: new Map() })!;
  assert.deepEqual(few.sales.map((x) => [x.what, x.amount]), [['対価の返還', 1_320_000], ['貸倒れ', 1_210_000]]);
  assert.match(few.reasons.other, /仕入れと経費の消費税額/);
});

test('申告: 対応していない形では、額を出さずにわけを言う', async () => {
  const stop = async (settings: object, fn: (c: Awaited<ReturnType<typeof company>>) => Promise<unknown> = async () => undefined) => { const c = await company({ settings }); await fn(c); const v = ok(await c.service.returns.view(c.me)).return; assert.equal(v.stop !== '', v.total === null); return v; };
  assert.match((await stop({}, (c) => c.add('2025-12-01', 'sales', 1_000_000, { direction: 'in', tax: 'exempt' }))).stop, /5% を超える/);
  assert.match((await stop({}, (c) => c.add('2025-12-01', 'sales', 600_000_000, { direction: 'in' }))).stop, /5 億円/);
  assert.match((await stop({}, (c) => c.service.returns.answer(c.me, TO, { specials: ['import', '知らない'], checked: true }))).stop, /税関/);
  assert.match((await stop({ taxRule: 'simple' })).stop, /事業の種類/);
  assert.match((await stop({ taxRule: 'simple' }, async (c) => { await c.service.closing.answer(c.me, TO, { simpleRate: 80 }); await c.service.returns.answer(c.me, TO, { baseSales: 60_000_000 }); })).stop, /5,000 万円/);
  const exempt = await stop({ taxpayer: 'exempt', taxRule: null }).catch(() => null);
  assert.equal(exempt, null, '免税の会社は、止まるわけも額も無い');
  const simple = await company({ settings: { taxRule: 'simple' } });
  ok(await simple.service.closing.answer(simple.me, TO, { simpleRate: 80 }));
  const all = ok(await simple.service.returns.view(simple.me)).return;
  assert.deepEqual([all.stop, all.sheets.map((s) => s.id), all.kinds], ['', ['h1', 'h2', '4-3', '5-3'], [{ accountId: 'sales', kind: 2 }]]);
  // 免税の売上が無ければ、2 つ前の年度が 1,000 万円以下のとき、2 割の特例の額を並べる
  ok(await simple.service.closing.answer(simple.me, TO, { simpleRate: 50 }));
  ok(await simple.service.returns.answer(simple.me, TO, { baseSales: 5_000_000 }));
  assert.match(ok(await simple.service.returns.view(simple.me)).return.notes.join(), /2 割の特例/);
});

test('申告: 期限の 1 か月前と 2 週間前に 1 回ずつ知らせる。出した後は知らせない', async () => {
  const c = await company({ now: '2026-04-20T01:00:00Z' });
  const at = async (now: string) => { c.clock.now = now; const n = c.sent.length; await c.service.tick('t1').catch(() => undefined); return c.sent.slice(n).filter((x) => x.includes('消費税')); };
  assert.deepEqual(await at('2026-04-20T01:00:00Z'), []);
  assert.deepEqual(await at('2026-05-04T01:00:00Z'), ['法人税と消費税の申告の期限は 6 月 1 日です']);
  assert.deepEqual(await at('2026-05-05T01:00:00Z'), []);
  assert.equal((await at('2026-05-20T01:00:00Z')).length, 1);
  assert.deepEqual(await at('2026-05-21T01:00:00Z'), []);
});

test('税務署の一覧: 番号が重ならず、名前から 1 つに決まる', () => {
  assert.deepEqual([TAX_OFFICES.length, new Set(TAX_OFFICES.map((x) => x.code)).size, new Set(TAX_OFFICES.map((x) => x.name)).size], [524, 524, 524]);
  assert.ok(TAX_OFFICES.every((x) => /^\d{5}$/.test(x.code) && x.name));
});

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 会社の情報と申告の答えを残し、ほかの会社からは見えない。知らせは段ごとに 1 回', { url: OWNER, migration: 252, ready: (c) => c.query('select 1 from bk_returns limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [a, b] = [`t-bkr-${randomUUID().slice(0, 8)}`, `t-bkr-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP);
  try {
    for (const t of [a, b]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    const c = await company({ store, tenant: a });
    assert.deepEqual([await store.claimReturn(a, TO, 'consumption', 1), await store.claimReturn(a, TO, 'consumption', 1), await store.claimReturn(a, TO, 'consumption', 2), await store.getReturn(a, TO, 'consumption')], [true, false, true, null], '知らせただけでは、答えにならない');
    ok(await c.service.returns.saveFiler(c.me, FILER));
    const v = ok(await c.service.returns.answer(c.me, TO, { baseSales: 20_000_000, checked: true })).return;
    assert.deepEqual([v.total!.sum, v.answers.baseSales, v.filer.taxOffice], [750_000, 20_000_000, '01101'], '輸出の区分の行も残せる');
    assert.deepEqual([await store.claimOutlook(a, TO, 'three'), await store.claimOutlook(a, TO, 'three'), await store.claimOutlook(a, TO, 'last')], [true, false, true], '見込みの知らせは 1 度ずつ');
    await store.saveOutlook(a, TO, { plans: [], chosen: [{ id: 'fund', amount: 1, done: false }], facts: {} }, 'acc');
    assert.deepEqual([(await store.getOutlook(a, TO))?.notified, (await store.getOutlook(a, TO))?.answers.chosen?.[0]?.id, await store.getOutlook(b, TO)], [['three', 'last'], 'fund', null]);
    assert.deepEqual([await store.claimReturn(a, TO, 'consumption', 2), await store.getFiler(b), await store.getReturn(b, TO, 'consumption')], [false, null, null]);
  } finally {
    for (const t of [a, b]) await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
  }
});
