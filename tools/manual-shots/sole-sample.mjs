/**
 * @file ヘルプの図に使う、個人事業主の架空の店（見本文具店）の 2026 年の帳簿と確定申告の答え。
 *
 * 税金の額は本物の計算の部品が出す。置き場はメモリーの中だけで、データベースにも AI にも届かない。
 */

import { Hono } from 'hono';
import { accountingRoute } from '../../packages/api/src/routes/accounting.ts';
import { line } from '../../packages/core/src/accounting/posting.ts';
import { AccountingService, MemoryAccountingStore } from '../../packages/core/src/index.ts';
import { BK_SOLE_CLOSING_KINDS, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, bkDefaultAccounts } from '../../packages/shared/src/index.ts';

const ME = { id: 'tanaka', name: '田中 一郎' };
const T = 't-mihon';
const who = { tenantId: T, userId: ME.id };
/** 画面の中の今（2027 年 2 月 17 日の朝）。 */
export const NOW_FILING = '2027-02-17T01:00:00Z';
const ok = (r) => { if (r && typeof r === 'object' && 'error' in r) throw new Error(`見本の店を作れません: ${r.error}`); return r; };

/** 年の途中の今（2026 年 10 月 5 日の朝）。 */
export const NOW_MIDYEAR = '2026-10-05T01:00:00Z';
/** 国民健康保険の納付通知書から読んだもの（架空の市）。 */
const NOTICE = {
  year: 2026, total: 412_000, parts: { medical: { rate: 7.5, flat: 78_000, base: 2_400_000, cap: 670_000 }, support: { rate: 2.5, flat: 28_000, base: 2_400_000, cap: 260_000 }, care: { rate: 2, flat: 18_000, base: 2_400_000, cap: 170_000 } },
  dues: [['2026-06-30', 103_000], ['2026-09-30', 103_000], ['2026-12-25', 103_000], ['2027-02-26', 103_000]].map(([on, amount]) => ({ on, amount })),
};

/** 2 年目からの住宅ローンの答え（架空の家）。 */
export const MIHON_HOME = {
  movedIn: '2024-05-20', type: 'energy', deal: 'new', tax: null, contractedOn: null, young: true, delayed: false, owners: [],
  house: { price: 21_000_000, subsidy: 0, gift: 0, area: 92.5, living: 92.5, share: [1, 1] }, land: { price: 11_000_000, subsidy: 0, gift: 0, area: 110, living: 110, share: [1, 1] },
  loans: [{ scope: 'both', lender: '見本銀行 本店', address: '見本県見本市本町 2-1', original: 30_000_000, borrowedOn: '2024-05-15', from: '2024-06', to: '2059-05', balance: 28_060_000, certifiedOn: '2026-10-20', refinanced: null, direct: false }],
};

/** 貸している物件（架空のアパートと駐車場）。 */
const lease = (id, room, tenant, amount, use = 'home') => ({
  id, room, tenant, use, area: use === 'home' ? 24.5 : null, from: '2025-04', to: null, rents: [{ from: '2025-04', amount }], keyMoney: 0, deposit: use === 'home' ? amount * 2 : 0,
});
const RENTALS = [
  { kind: 'apartment', name: 'みどり荘', address: '東京都見本区見本町 4-5-6', count: 4, leases: [lease('l1', '101', '山田 太郎', 68_000), lease('l2', '102', '佐藤 花子', 66_000), lease('l3', '201', '鈴木 一郎', 70_000)] },
  { kind: 'parking', name: '北町駐車場', address: '東京都見本区北町 7-8', count: 3, leases: [lease('p1', '1', '高橋 直子', 11_000, 'other')] },
];
/** 見分けの見本の答え（AI は使わない）。「見本設備」だけは、どちらの分か分からないと答える。 */
const split = async (r) => {
  const rows = r.messages[0].content.split('\n').filter((l) => l.startsWith('{"n"')).map((l) => JSON.parse(l));
  return { tokensUsed: 1, text: JSON.stringify({ rows: rows.map((x) => ({ n: x.n, target: x.party === '見本設備' ? null : /みどり荘/.test(x.memo) ? 'R1' : 'business', why: '見本' })) }) };
};

/**
 * 見本の店を作り、画面からの要求に答える関数を返す。
 *
 * @param answers 確定申告の答えに足すもの
 * @param rental アパートと駐車場も貸している店にする
 * @param until 2026 年の何月まで締めたか。12 より小さければ、年の途中の店（確定申告と翌年の分は作らない）
 */
export async function soleShop(answers = {}, rental = false, until = 12) {
  const settings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, businessForm: 'sole', legalName: '見本文具店' },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: [ME.id], startMonth: '2026-01', taxpayer: 'exempt', taxRule: null, taxMethod: 'included', sole: { ...DEFAULT_TENANT_SETTINGS.accounting.sole, filing: 'blue' } },
  };
  const users = [{ id: ME.id, email: 'tanaka@mihon.example', displayName: ME.name, roles: ['admin'], status: 'active' }];
  const repo = {
    listUsers: async () => users, findUserById: async (_t, id) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings, saveTenantSettings: async () => undefined, listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS,
    createNotification: async () => undefined, appendAudit: async () => undefined, listUserCompartments: async () => [], listCompartments: async () => [], isCompartmentMember: async () => false,
  };
  const store = new MemoryAccountingStore();
  const service = new AccountingService({
    store, repo, now: () => new Date(until < 12 ? NOW_MIDYEAR : NOW_FILING), files: { put: async () => undefined, get: async () => null, remove: async () => undefined }, expenses: { listItems: async () => [] }, payroll: { listRuns: async () => [], listSlips: async () => [] },
    employees: { listEmployees: async () => [] }, sales: { listDocs: async () => [], listOrders: async () => [] }, llmFor: async () => ({ name: 'gemini', complete: rental ? split : async () => { throw new Error('AI は使わない'); } }),
  });
  await store.saveAccounts(T, bkDefaultAccounts('sole'));
  const add = (date, party, debit, credit, amount, memo = '') => store.addEntry(T, { date, party, memo, source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [...line('debit', debit, amount), ...line('credit', credit, amount)] }, ME.id);
  for (let m = 1; m <= until; m += 1) {
    const day = (d) => `2026-${String(m).padStart(2, '0')}-${d}`;
    await add(day('28'), '店の売上', 'cash', 'sales', 780_000 + ((m * 37) % 11) * 14_000);
    await add(day('20'), '見本文具卸', 'purchase', 'cash', 352_000 + ((m * 29) % 7) * 6_000);
    await add(day('25'), '見本不動産', 'rent', 'cash', 88_000);
    await add(day('26'), '見本電力', 'utilities', 'cash', 12_400 + ((m * 13) % 5) * 1_100);
    await add(day('27'), '見本通信', 'communication', 'cash', 7_800);
  }
  if (rental) {
    for (const r of RENTALS) ok(await service.rentals.save(who, r));
    const paid = [['山田 太郎', 68_000], ['佐藤 花子', 66_000], ['鈴木 一郎', 70_000], ['高橋 直子', 11_000]];
    for (let m = 1; m <= 12; m += 1) for (const [name, amount] of paid) if (!(name === '佐藤 花子' && m === 12)) await add(`2026-${String(m).padStart(2, '0')}-27`, name, 'cash', 'rental-income', amount);
    await add('2026-06-10', '見本区', 'taxes', 'cash', 184_000, 'みどり荘の固定資産税');
    await add('2026-08-03', '見本工務店', 'repair', 'cash', 132_000, 'みどり荘 201 のエアコンの交換');
    await add('2026-10-12', '見本損保', 'insurance', 'cash', 38_000, 'みどり荘の火災保険');
    await add('2026-09-08', '見本設備', 'repair', 'cash', 27_500, '水漏れの修理');
    await service.sync(T);
  }
  for (let m = 1; m <= until; m += 1) { const month = `2026-${String(m).padStart(2, '0')}`; await store.closeMonth(T, { month, status: 'closed', closedBy: ME.id, closedAt: '2027-01-10T00:00:00Z' }, await store.fingerprint(T, month)); }
  if (until === 12) for (const k of BK_SOLE_CLOSING_KINDS) ok(await service.closing.act(who, '2026-12', k, 'none'));
  ok(await service.income.setOwner(who, ME.id));
  ok(await service.income.saveFiler(who, { name: ME.name, nameKana: 'タナカ イチロウ', postalCode: '1000001', address: '東京都見本区見本町 1-2-3', phone: '03-0000-0000', taxOffice: '01101' }));
  ok(await service.income.answer(who, 2026, {
    birthDate: '1981-06-14', job: '文具店', shop: '見本文具店', checked: true,
    spouse: { name: '田中 恵子', relation: '妻', birthDate: '1983-09-02', pay: 960_000, pension: 0, other: 0, disability: 'none', cohabiting: true, address: '' },
    relatives: [{ name: '田中 陸', relation: '子', birthDate: '2009-04-21', pay: 0, pension: 0, other: 0, disability: 'none', cohabiting: true, address: '' }],
    social: [{ label: '国民健康保険', amount: 412_000 }, { label: '国民年金', amount: 214_000 }], small: [{ kind: 'mutual', amount: 240_000 }],
    life: [{ kind: 'newGeneral', company: '見本生命', amount: 84_000 }], gifts: [{ to: '見本県見本市', kind: 'furusato', amount: 30_000, on: '2026-11-08', address: '見本県見本市' }], ...answers,
  }));
  if (until < 12) ok(await service.ownerOutlook.save(who, 2026, { trade: 'first', notice: NOTICE, living: 180_000, chosen: [{ id: 'mutual', amount: 50_000 }], facts: { mutualMonthly: 20_000 } }));
  else {
    // 次の年の 1 月。按分をまだ決めていない支払いが 2 つある
    await add('2027-01-26', '見本電力', 'utilities', 'cash', 13_500);
    await add('2027-01-27', '見本通信', 'communication', 'cash', 7_800);
    await add('2027-01-29', '見本損保', 'insurance', 'cash', 5_600);
    if (rental) await service.sync(T);
    ok(await service.setShare(who, { accountId: 'utilities', party: '見本電力', label: '自宅の電気', basis: '家 60 平方メートルのうち、仕事部屋が 12 平方メートル', business: 12, total: 60, fromYear: 2027 }));
    ok(await service.setShare(who, { accountId: 'rent', party: '見本不動産', label: '店の家賃', basis: '全額を事業に使う', businessPct: 100, fromYear: 2026 }));
  }
  const app = new Hono();
  app.use('*', async (x, next) => { x.set('ctx', { tenant: { id: T }, user: { id: ME.id } }); await next(); });
  app.route('/v1/accounting', accountingRoute({ accounting: service, crm: { access: async () => null } }));
  return async ({ path, method, body }) => {
    if (path.startsWith('/v1/law-gaps')) return { status: 200, type: 'application/json', body: '{"rows":[]}' };
    if (!path.startsWith('/v1/accounting')) return { status: 404, type: 'application/json', body: '{}' };
    const r = await app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body && method !== 'GET' ? { body } : {}) }); return { status: r.status, type: 'application/json', body: Buffer.from(await r.arrayBuffer()) };
  };
}
