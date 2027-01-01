/**
 * @file 設備の特例（仕様書 第58.31.19節）の単体テスト。特別償却と税額控除の計算、使えない資産の断り、決算の償却費・税額の見込み・申告書が同じ額になること。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BK_INCENTIVE_KINDS, type BkAsset, type BkAssetIncentive, type BkAssetKind } from '@m2office/shared';
import { assetOptions, assetProblem, assetYear } from '../src/accounting/assets.js';
import { creditRate, equipmentCredit, equipmentInput, incentiveGaps, incentiveProblem, incentiveStop, readIncentive } from '../src/accounting/equipment.js';
import { assetForms } from '../src/accounting/returns/corporate-assets.js';
import { creditCodes, specialCodes } from '../src/accounting/returns/corporate-equipment.js';
import { ANSWERS, FILER, OPENING, TO, company, ok } from './accounting-company.js';

const gift = (p: Partial<BkAssetIncentive> = {}): BkAssetIncentive => ({ law: 'invest', way: 'special', plan: null, use: '食料品製造用設備', certifiedOn: null, confirmedOn: null, number: '', checked: true, ...p });
const strong = (p: Partial<BkAssetIncentive> = {}): BkAssetIncentive => gift({ law: 'strengthen', plan: 'productivity', certifiedOn: '2026-04-10', ...p });
const asset = (p: Partial<BkAsset> = {}): BkAsset => ({
  id: 'm', name: '充てん機', kind: 'machinery', accountId: 'machinery', entryId: null, bookedAccountId: null, acquiredOn: '2026-04-20', serviceOn: '2026-05-01', cost: 3_000_000, method: 'declining', legalYears: 10, lifeYears: 10, lifeCode: '',
  usedMonths: null, openingMonth: null, openingBook: null, manual: {}, disposal: null, note: '', businessPct: null, incentive: gift(), createdAt: '', updatedAt: '', ...p,
});

test('特別償却: 使い始めた年度だけ、ふつうの償却に足す。次の年度は、残った価額から償却する', () => {
  const y = assetYear(asset(), '2027-03', 4);
  // 300 万円 × 0.2 × 11/12 か月 ＝ 55 万円。特別償却は 300 万円 × 30%
  assert.deepEqual([y.amount, y.special, y.closing], [1_450_000, 900_000, 1_550_000]);
  const next = assetYear(asset(), '2028-03', 4);
  assert.deepEqual([next.amount, next.special], [310_000, undefined], '155 万円 × 0.2');
  const all = assetYear(asset({ incentive: strong() }), '2027-03', 4);
  assert.deepEqual([all.amount, all.special, all.closing], [2_999_999, 2_449_999, 1], '全額の償却でも、形のある資産は 1 円を残す');
  const soft = assetYear(asset({ kind: 'software', method: 'straight', lifeYears: 5, cost: 1_000_000, incentive: strong() }), '2027-03', 4);
  assert.deepEqual([soft.amount, soft.closing], [1_000_000, 0]);
  assert.equal(assetYear(asset({ serviceOn: '2027-04-01' }), '2027-03', 4).amount, 0, '使い始める前の年度には、特例も無い');
  assert.deepEqual([assetYear(asset({ incentive: gift({ way: 'credit' }) }), '2027-03', 4).amount, assetYear(asset({ incentive: null }), '2027-03', 4).amount], [550_000, 550_000], '税額控除では、償却費は変わらない');
  const carried = assetYear(asset({ openingMonth: '2027-04', openingBook: 1_550_000 }), '2028-03', 4);
  assert.equal(carried.amount, 310_000, '引き継いだ資産でも、特別償却の後の価額から続く');
  assert.ok(assetOptions(asset(), '2027-03', 4, 3_000_000).every((o) => o.method === 'declining' || o.method === 'straight'));
});

test('使えない資産を断る: 種類・中古・期限・額の下限・資本金。足りない答えは、申告の前に聞く', () => {
  const no = (p: Partial<BkAsset>) => incentiveProblem(asset(p));
  assert.equal(no({}), '');
  assert.match(no({ kind: 'building' }), /この種類/);
  assert.match(no({ usedMonths: 12 }), /新品/);
  assert.match(no({ method: 'special' }), /減価償却をする資産/);
  assert.match(no({ serviceOn: '2027-04-01' }), /2027 年 3 月 31 日/);
  assert.match(assetProblem(asset({ usedMonths: 12 })), /新品/, '台帳に入れるときに断る');
  for (const law of ['invest', 'strengthen'] as const) for (const kind of ['building', 'building-fixture', 'structure', 'machinery', 'vehicle', 'equipment', 'software', 'land'] as BkAssetKind[]) assert.equal(no({ kind, incentive: gift({ law }) }) === '', BK_INCENTIVE_KINDS[law].includes(kind), `${law} ${kind}`);

  const tool = (cost: number, p: Partial<BkAsset> = {}) => asset({ kind: 'equipment', cost, ...p });
  assert.match(incentiveStop([asset({ cost: 1_500_000 })], 0), /160 万円/);
  assert.match(incentiveStop([tool(500_000), tool(600_000)], 0), /合計で 120 万円。いまの合計は 1,100,000 円/);
  assert.equal(incentiveStop([tool(500_000), tool(700_000)], 0), '', '工具は、40 万円以上のものの合計で届けばよい');
  assert.match(incentiveStop([tool(350_000), tool(1_000_000)], 0), /40 万円/);
  assert.match(incentiveStop([tool(390_000, { incentive: strong() })], 0), /40 万円/);
  assert.equal(incentiveStop([tool(390_000, { incentive: strong(), acquiredOn: '2026-03-20' })], 0), '', '2026 年 3 月までに買ったものは 30 万円から');
  assert.match(incentiveStop([asset({ incentive: gift({ way: 'credit' }) })], 50_000_000), /資本金が 3000 万円を超える会社/);
  assert.equal(incentiveStop([asset({ kind: 'vehicle', cost: 900_000 })], 0), '', '貨物車に額の下限は無い');

  const gaps = (i: BkAssetIncentive) => incentiveGaps({ ...asset(), incentive: i }, '2027-03-31');
  assert.deepEqual(gaps(gift({ use: '', checked: false })), ['何に使う設備か', '条件の確かめ']);
  assert.deepEqual(gaps(strong({ plan: 'profit', certifiedOn: '2027-04-10' })), ['この年度のうちの、計画の認定の日', '経済産業大臣の確認の日', '確認の番号']);
  assert.equal(readIncentive({ law: 'other', way: 'credit' }), null);
  assert.deepEqual(readIncentive({ law: 'invest', way: 'credit', plan: 'profit', certifiedOn: '2026-04-10', number: '12', use: ' 充てん ', checked: 1 }), gift({ way: 'credit', use: '充てん', checked: false }), '選んだ特例に要らない答えは残さない');
});

test('税額控除: 2 つの特例を合わせて法人税額の 20% まで。この年度の分を先に引き、余りは 1 年だけ繰り越す', () => {
  const a = asset({ incentive: gift({ way: 'credit' }) });
  const b = asset({ id: 'b', cost: 2_000_000, incentive: strong({ way: 'credit' }) });
  const input = equipmentInput([a, b], { invest: 30_000, strengthen: 50_000 }, 10_000_000, '2026-04-01', '2027-03-31')!;
  const big = equipmentCredit(input, 3_000_000);
  assert.deepEqual([big.cap, big.invest.used, big.strengthen.used, big.invest.carriedUsed, big.strengthen.carriedUsed, big.total], [600_000, 210_000, 200_000, 30_000, 50_000, 490_000]);
  const small = equipmentCredit(input, 1_200_000);
  assert.deepEqual([small.cap, small.invest.used, small.strengthen.used, small.strengthen.next, small.invest.carriedUsed, small.total], [240_000, 210_000, 30_000, 170_000, 0, 240_000], '前の年度の分は、引き切れなければ消える');
  assert.deepEqual([equipmentCredit(input, 0).total, equipmentCredit(input, 0).invest.next], [0, 210_000], '赤字の年度でも繰り越せる');
  assert.deepEqual([creditRate('strengthen', 30_000_000), creditRate('strengthen', 30_000_001)], [10, 7]);
  assert.equal(equipmentInput([asset()], { invest: 0, strengthen: 0 }, 0, '2026-04-01', '2027-03-31'), null, '特別償却だけなら、控除は無い');
  const c = asset({ id: 'c', cost: 1_000_000, incentive: strong({ way: 'credit', plan: 'merger' }) });
  const two = equipmentInput([b, c], { invest: 0, strengthen: 0 }, 0, '2026-04-01', '2027-03-31')!;
  assert.deepEqual(creditCodes(two, equipmentCredit(two, 500_000)), [{ code: '00720', amount: 66_666 }, { code: '00722', amount: 33_334 }], '設備の区分ごとに分けても、合計は引いた額と同じ');
});

test('別表十六と付表: 特別償却の限度額を足し、形のある資産の 1 円だけが不足に残る', () => {
  const f = assetForms([asset(), asset({ id: 'b', incentive: strong() }), asset({ id: 'c', incentive: null })], '2027-03', 4, 12);
  assert.equal(f.stop, '');
  assert.deepEqual(f.declining.map((x) => [x.limit, x.special?.limit ?? 0, x.amount, x.short]), [[550_000, 900_000, 1_450_000, 0], [550_000, 2_450_000, 2_999_999, 1], [550_000, 0, 550_000, 0]]);
  assert.deepEqual(specialCodes(f.specials).map((x) => [x.code, x.amount]), [['00031', 900_000], ['00712', 2_450_000]]);
});

test('決算・税額の見込み・申告書が同じ額になり、申告のデータに別表と付表が入る。余りは次の年度に引き継ぐ', async () => {
  const c = await company({ sales: 24_000_000 });
  await c.add('2025-11-28', 'corporate-tax-payable', 200_000);
  await c.add('2026-04-20', 'machinery', 6_000_000, { party: '機械の店' });
  await c.add('2026-04-21', 'machinery', 2_000_000, { party: '機械の店' });
  const buy = async (date: string, name: string, cost: number, incentive: BkAssetIncentive | null) => {
    const entry = (await c.store.listEntries('t1', {})).find((e) => e.date === date)!;
    return c.service.closing.saveAsset(c.me, { name, kind: 'machinery', cost, acquiredOn: date, serviceOn: '2026-05-01', method: 'declining', legalYears: 10, entryId: entry.id, bookedAccountId: 'machinery', incentive });
  };
  ok(await buy('2026-04-20', '充てん機', 6_000_000, gift({ way: 'credit' })));
  const { asset: second } = ok(await buy('2026-04-21', '包装機', 2_000_000, strong({ certifiedOn: null })));
  ok(await c.service.returns.saveFiler(c.me, FILER));
  await c.answer({ ...ANSWERS, opening: OPENING, donations: [], equipment: { invest: 40_000, strengthen: 0 } });
  for (let m = 10; m < 22; m += 1) { const month = `${m > 12 ? 2026 : 2025}-${String(m > 12 ? m - 12 : m).padStart(2, '0')}`; assert.ok(await c.store.closeMonth('t1', { month, status: 'closed', closedBy: 'acc', closedAt: '2026-11-01T00:00:00Z' }, await c.store.fingerprint('t1', month))); }
  ok(await c.service.closing.act(c.me, TO, 'assets', 'post'));
  for (const k of ['inventory', 'accruals', 'prepaids', 'bad-debts', 'officer', 'entertainment'] as const) ok(await c.service.closing.act(c.me, TO, k, 'none'));
  await c.service.closing.act(c.me, TO, 'consumption', 'none');
  const waiting = await c.view();
  assert.ok(waiting.todo.some((x) => x.includes('「包装機」に、計画の認定の日')), '認定の日を入れるまで、申告のファイルを作らない');
  ok(await c.service.closing.saveAsset(c.me, { id: second.id, incentive: strong() }));
  const { v, income } = await c.settle();
  // 売上 2,400 万円 − 仕入 1,200 万円 − 前の年度の事業税 4 万円 − ふつうの償却 50 万円 − 全額の償却 1,999,999 円
  assert.equal(income, 24_000_000 - 12_000_000 - 40_000 - 500_000 - 1_999_999);
  const gross = 8_000_000 * 0.15 + 1_460_000 * 0.232;
  const e = v.equipment!;
  assert.deepEqual([e.cap, e.invest.limit, e.invest.used, e.invest.carriedUsed, e.invest.next], [Math.floor(gross * 0.2), 420_000, Math.floor(gross * 0.2), 0, 420_000 - Math.floor(gross * 0.2)]);
  assert.equal(v.total!.corporate, Math.floor((gross - e.total) / 100) * 100);
  const closing = ok(await c.service.closing.view(c.me, TO)).closing;
  assert.ok(closing.tax.lines.some((x) => x.amount === -e.total), '決算の税額の見込みも、同じ控除を引く');
  const xml = new TextDecoder().decode(ok(await c.service.corporate.download(c.me, TO, 'xtx')).bytes);
  for (const x of ['<HOB211 VR="19.0"', '<HOL335 VR="4.0"', `<KXC00080>${e.invest.used}</KXC00080>`, '<KXC00110>40000</KXC00110>', '<MAB00070>00043</MAB00070>', '<MAB00070>00712</MAB00070>', '<UZE00620>42</UZE00620><UZE00630>12の4</UZE00630><UZE00640>1</UZE00640>', '<UOB00280>生産性向上設備</UOB00280>', `<ZTC00400>${e.invest.used}</ZTC00400>`]) assert.ok(xml.includes(x), x);
  assert.ok(!xml.includes('<HOB647') && !xml.includes('<HOB646'), '使わない別表は付けない');
  assert.equal(new TextDecoder().decode(ok(await c.service.corporate.download(c.me, TO, 'pdf')).bytes.slice(0, 5)), '%PDF-');
  ok(await c.service.corporate.file(c.me, TO, '2026-11-25'));
  assert.deepEqual((await c.view('2027-09')).answers.equipment, { invest: e.invest.next, strengthen: 0 });
});
