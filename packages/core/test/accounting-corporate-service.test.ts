/**
 * @file 法人税の申告の処理（仕様書 第58.19.3節）の単体テスト。帳簿と決算から申告書を作り、決算の「法人税など」と申告書の所得と税額が 1 円も違わないこと、次の年度への引き継ぎ、決算書の CSV を確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, bkShiftMonth, type BkCorpView } from '@m2office/shared';
import { AccountingService, MemoryAccountingStore, type Repository } from '../src/index.js';
import { mergeCorp } from '../src/accounting/returns/corporate-service.js';
import { etaxName } from '../src/accounting/returns/statements-csv.js';
import { DEFAULT_CORP_ANSWERS } from '@m2office/shared';

const FILER = { taxOffice: '01101', etaxId: '1234567890123456', corporateNumber: '1234567890123', name: '株式会社青葉商店', nameKana: 'アオバショウテン', postalCode: '100-0001', address: '東京都千代田区千代田1-1', phone: '03-0000-0000', representative: '青葉　太郎', refund: { kind: 'bank', bank: '青葉', bankKind: 1, branch: '本店', branchKind: 1, deposit: 1, number: '1234567', symbol: '' } };
const TO = '2026-09';
const ANSWERS = {
  blue: true, checked: true, business: '雑貨の小売', industry: '49', representativeAddress: '東京都千代田区千代田2-2', decidedOn: '2026-11-20', totalShares: 100, shareholders: [{ name: '青葉 太郎', address: '東京都千代田区千代田2-2', group: 1, relation: '01', shares: 100 }],
};
const ok = <T extends object>(v: T | { error: string }): T => { assert.ok(!('error' in v), JSON.stringify(v)); return v as T; };

/** 10 月に始まる年度の会社。前の年度の税金（未払 20 万円）を持ち越し、商品を売る。 */
async function company(o: { opening?: Record<string, number>; months?: string; sales?: number } = {}) {
  const store = new MemoryAccountingStore();
  const settings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社青葉商店', fiscalYearStartMonth: 10 },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: ['acc'], viewerUserIds: ['ceo'], startMonth: '2025-10', taxpayer: 'exempt' as const, taxRule: null },
  };
  const users = ['acc', 'ceo'].map((id) => ({ id, displayName: id, roles: ['member'], status: 'active' }));
  const sent: string[] = [];
  const audits: object[] = [];
  const clock = { now: '2026-11-25T01:00:00Z' };
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings, listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS,
    appendAudit: async (a: object) => { audits.push(a); }, createNotification: async (n: { title: string }) => { sent.push(n.title); }, listUserCompartments: async () => [], listCompartments: async () => [],
  } as unknown as Repository;
  const service = new AccountingService({
    store, repo, now: () => new Date(clock.now), files: {} as never, expenses: { listItems: async () => [] } as never, payroll: {} as never, employees: {} as never, sales: { listDocs: async () => [], listOrders: async () => [] }, llmFor: async () => { throw new Error('申告に AI は使わない'); },
  });
  const me = { tenantId: 't1', userId: 'acc' };
  const add = async (date: string, accountId: string, amount: number, over: object = {}) => ok(await service.addEntry(me, { date, direction: 'out', accountId, amount, tax: 'none', ...over })).entry;
  const rows = { cash: 9_000_000, capital: 5_000_000, 'corporate-tax-payable': 200_000, retained: 3_800_000, ...o.opening };
  ok(await service.saveOpening(me, Object.entries(rows).map(([accountId, amount]) => ({ accountId, amount }))) as object);
  if (!o.opening?.['capital'] && o.opening?.['capital'] !== 0) ok(await service.closing.answer(me, TO, { capital: 5_000_000, employees: 3 }));
  await add('2025-11-10', 'sales', o.sales ?? 30_000_000, { direction: 'in' });
  await add('2025-12-10', 'purchase', 12_000_000);
  const finish = async (to = TO) => {
    for (let m = bkShiftMonth(to, -11); m <= to; m = bkShiftMonth(m, 1)) assert.ok(await store.closeMonth('t1', { month: m, status: 'closed', closedBy: 'acc', closedAt: '2026-11-01T00:00:00Z' }, await store.fingerprint('t1', m)));
    for (const k of ['assets', 'inventory', 'accruals', 'prepaids', 'bad-debts', 'officer', 'entertainment', 'consumption'] as const) { const r = await service.closing.act(me, to, k, 'none'); if (k !== 'consumption') ok(r); }
  };
  const view = async (to = TO): Promise<BkCorpView> => ok(await service.corporate.view(me, to)).return;
  const answer = async (p: object, to = TO): Promise<BkCorpView> => ok(await service.corporate.answer(me, to, p)).return;
  /** 決算の「法人税など」を入れ、申告書とそろっているかを確かめる。 */
  const settle = async (to = TO) => {
    ok(await service.closing.act(me, to, 'corporate', 'post'));
    const v = await view(to);
    assert.deepEqual([v.stop, v.todo, v.filerGaps], ['', [], []], JSON.stringify(v.notes));
    const closing = ok(await service.closing.view(me, to)).closing;
    const box = Object.fromEntries(v.sheets.flatMap((s) => s.rows.map((r) => [`${s.id}:${r.no}`, r])));
    const income = box['4:52']!.cells![0] as number;
    assert.equal(closing.tax.income, Math.floor(Math.max(0, income) / 1000) * 1000, '決算と申告書の所得が同じ');
    assert.ok(!v.notes.some((n) => n.includes('違います')), v.notes.join());
    return { v, closing, income };
  };
  return { service, store, me, add, finish, view, answer, settle, sent, audits, clock };
}

const NONE = { corporate: 0, prefecture: 0, city: 0, business: 0 };
const OPENING = { unpaid: { corporate: 120_000, prefecture: 10_000, city: 30_000, business: 40_000 }, refund: NONE, incomeTaxRefund: 0, items: [] };

test('法人税の申告: 帳簿と答えから申告書を作り、決算と同じ所得になる。出すと、次の年度に続きの額を引き継ぐ', async () => {
  const c = await company();
  const r = c.service.corporate;
  assert.ok('error' in await r.view({ tenantId: 't1', userId: 'ceo' }), '帳簿を見られる人でも、申告は見られない');
  await c.add('2025-11-28', 'corporate-tax-payable', 200_000);
  await c.add('2026-05-29', 'corporate-tax', 350_000, { party: '税務署' });
  await c.add('2026-06-10', 'donation', 100_000, { party: '日本赤十字社', memo: '災害の支援' });
  await c.add('2026-07-10', 'entertainment', 300_000);
  await c.add('2026-08-10', 'interest-income', 84_685, { direction: 'in' });
  await c.add('2026-08-10', 'corporate-tax', 15_315);
  let v = await c.view();
  assert.equal(v.due, '2026-11-30');
  assert.deepEqual(v.answers.donations.map((x) => [x.to, x.amount, x.kind]), [['日本赤十字社', 100_000, 'other']], '寄附は帳簿から入る');
  assert.equal(v.stop, '');
  assert.ok(v.todo.some((x) => x.includes('青色申告')) && v.total, '残りがあっても、いまの答えで計算した額は見せる');
  assert.ok('error' in await r.download(c.me, TO, 'xtx') && 'error' in await r.download(c.me, TO, 'csv'));

  ok(await c.service.returns.saveFiler(c.me, FILER));
  ok(await c.service.closing.answer(c.me, TO, { interimCorporate: { amount: 350_000, accountId: 'corporate-tax' } }));
  await c.answer({ ...ANSWERS, opening: OPENING, interim: { national: 150_000, local: 15_000, defense: 0, prefecture: 20_000, city: 45_000, business: 120_000 }, withheld: { income: 100_000, tax: 15_315 },
    donations: [{ on: '2026-06-10', to: '日本赤十字社', address: '東京都港区', purpose: '災害の支援', kind: 'public', amount: 100_000 }] });
  await c.finish();
  const { v: done, income } = await c.settle();
  // 30,000,000 − 12,000,000 − 100,000 − 300,000 ＋ 利息 100,000（手取りで記帳したので 84,685 ＋ 15,315）− 前の年度と中間の事業税 160,000。寄附は限度の中
  assert.equal(income, 17_540_000 - 15_315);
  assert.equal(done.total!.corporate, Math.floor((8_000_000 * 0.15 + 9_524_000 * 0.232 - 15_315) / 100) * 100 - 150_000);

  const file = ok(await r.download(c.me, TO, 'xtx'));
  assert.match(file.notes.join(), /内訳明細書/, 'ほかに要る書類を伝える');
  const xml = new TextDecoder().decode(file.bytes);
  for (const x of ['<RHO0012 VR="26.0.2" id="RHO0012">', '<HOA112 VR="7.0" id="HOA112-1"', '<HOA420 VR="25.0"', '<HOE099 VR="14.0"', '<JIGYO_NENDO_FROM ID="JIGYO_NENDO_FROM"><gen:era>5</gen:era><gen:yy>7</gen:yy><gen:mm>10</gen:mm>', '<SHINKOKU_KBN ID="SHINKOKU_KBN"><kubun_CD>30</kubun_CD>']) assert.ok(xml.includes(x), x);
  assert.ok(!xml.includes('Signature') && !xml.includes('<KZB'), '署名は付けない。2026 年 3 月までに始まった年度は、防衛特別法人税の欄を空ける');
  assert.equal(new TextDecoder().decode(ok(await r.download(c.me, TO, 'pdf')).bytes.slice(0, 5)), '%PDF-');

  assert.ok('error' in await r.file(c.me, TO, '2026-09-30'));
  v = ok(await r.file(c.me, TO, '2026-11-25')).return;
  assert.equal(v.changed, false);
  assert.ok(!JSON.stringify(c.audits).includes('千代田2-2'), '操作の記録に、株主の住所を残さない');
  const next = bkShiftMonth(TO, 12);
  c.clock.now = '2027-11-01T01:00:00Z';
  const after = await c.view(next);
  assert.equal(after.carried, true);
  assert.match(after.stop, /様式/, '次の年度の様式は、まだ無い');
  const payable = -(await c.store.monthTotals('t1', '2026-09-30')).filter((t) => t.accountId === 'corporate-tax-payable').reduce((n, t) => n + (t.side === 'debit' ? t.amount : -t.amount), 0);
  assert.equal(Object.values(after.answers.opening!.unpaid).reduce((n, x) => n + x, 0), payable, '引き継ぐ未納の税金が、未払法人税等の残りと同じ');
  assert.deepEqual([after.answers.shareholders.length, after.answers.industry, after.answers.checked], [1, '49', false], '変わりにくい答えは引き継ぎ、当てはまるものは毎年確かめる');
});

test('法人税の申告: 赤字で中間の税金が戻る年度と、前の年度の税金を費用にした会社', async () => {
  const c = await company({ sales: 10_000_000 });
  ok(await c.service.returns.saveFiler(c.me, FILER));
  await c.add('2025-11-28', 'corporate-tax-payable', 200_000);
  await c.add('2026-05-29', 'suspense-paid', 350_000);
  ok(await c.service.closing.answer(c.me, TO, { interimCorporate: { amount: 350_000, accountId: 'suspense-paid' } }));
  await c.answer({ ...ANSWERS, opening: OPENING, interim: { national: 150_000, local: 15_000, defense: 0, prefecture: 20_000, city: 45_000, business: 120_000 } });
  await c.finish();
  const { v, income } = await c.settle();
  assert.equal(income, -2_000_000 - 160_000);
  assert.deepEqual([v.total!.corporate, v.total!.local, v.total!.sum], [-150_000, -15_000, -165_000]);

  const d = await company({ opening: { 'corporate-tax-payable': 0, retained: 4_000_000 } });
  ok(await d.service.returns.saveFiler(d.me, FILER));
  await d.add('2025-11-28', 'corporate-tax', 200_000);
  await d.answer({ ...ANSWERS });
  await d.finish();
  assert.ok((await d.view()).todo.some((x) => x.includes('前の年度から続く')), '前の年度の税金に答えるまでは、出せない');
  await d.answer({ opening: OPENING });
  const s = await d.settle();
  assert.equal(s.income, 18_000_000 - 40_000, '事業税だけが損金になる');
});

test('法人税の申告: 欠損金・交際費・罰金・少額の資産がある会社でも、決算と申告書が同じになる', async () => {
  const c = await company({ opening: { 'corporate-tax-payable': 0, retained: 4_000_000 } });
  ok(await c.service.returns.saveFiler(c.me, FILER));
  await c.add('2026-03-10', 'entertainment', 9_500_000);
  await c.add('2026-04-10', 'taxes', 60_000, { party: '警察署', memo: '反則金' });
  ok(await c.service.closing.answer(c.me, TO, { fines: 60_000, smallDining: 200_000, carriedLoss: 3_000_000 }));
  await c.answer({ ...ANSWERS, opening: { ...OPENING, unpaid: NONE }, donations: [] });
  await c.finish();
  assert.ok((await c.view()).todo.some((x) => x.includes('年度ごとに')), '決算の答えだけでは、どの年度の欠損金か分からない');
  await c.answer({ losses: [{ from: '2023-10-01', to: '2024-09-30', amount: 2_000_000 }, { from: '2024-10-01', to: '2025-09-30', amount: 1_000_000 }] });
  const { v, income } = await c.settle();
  assert.equal(income, 18_000_000 - 9_500_000 - 60_000 + 60_000 + 1_300_000 - 3_000_000);
  assert.deepEqual(v.sheets.map((s) => s.id), ['1', '1-1', '1-2', '2', '4', '5-1', '5-2', '5-2b', '7-1', '15', 'T']);
});

test('法人税の申告: 対応していない形では、額を出さずにわけを言う', async () => {
  const stop = async (p: object, o: Parameters<typeof company>[0] = {}) => { const c = await company(o); const v = await c.answer(p); assert.deepEqual([v.total, v.sheets], [null, []]); assert.ok('error' in await c.service.corporate.download(c.me, TO, 'xtx')); return v.stop; };
  assert.match(await stop({ specials: ['group', '知らない'] }), /5 億円/);
  assert.match(await stop({ blue: false }), /青色申告/);
  assert.match(await stop({}, { opening: { capital: 200_000_000, cash: 204_000_000 } }), /1 億円/);
  assert.match(await stop({}, { opening: { capital: 0, retained: 8_800_000 } }), /資本金/);
});

test('法人税の申告: 期限を、消費税と 1 通にまとめて知らせる', async () => {
  const c = await company();
  const at = async (now: string) => { c.clock.now = now; const n = c.sent.length; await c.service.tick('t1').catch(() => undefined); return c.sent.slice(n).filter((x) => x.includes('申告')); };
  assert.deepEqual(await at('2026-11-02T01:00:00Z'), ['法人税の申告の期限は 11 月 30 日です'], '免税の会社には、法人税だけ');
  assert.deepEqual(await at('2026-11-03T01:00:00Z'), []);
  assert.equal((await at('2026-11-18T01:00:00Z')).length, 1);
});

test('決算書の CSV: 国税庁の形で、標準の科目と会社だけの科目を分けて出す', async () => {
  const c = await company();
  await c.add('2025-11-28', 'corporate-tax-payable', 200_000);
  await c.add('2026-03-10', 'fee', 22_000);
  await c.add('2026-03-11', 'donation', 5_000);
  await c.answer({ ...ANSWERS, opening: OPENING });
  await c.finish();
  ok(await c.service.closing.act(c.me, TO, 'corporate', 'post'));
  const file = ok(await c.service.corporate.download(c.me, TO, 'csv'));
  const rows = new TextDecoder('shift_jis').decode(file.bytes).replace(/"[^"]*"/g, '文').trim().split('\r\n').map((x) => x.split(','));
  assert.ok(rows.every((x) => x.length === 8 && /^[A-Za-z0-9_-]{1,20}$/.test(x[1]!)), '8 列。ID は半角 20 文字まで');
  assert.equal(new Set(rows.map((x) => x[1])).size, rows.length, 'ID は重ならない');
  assert.deepEqual(rows.slice(0, 4).map((x) => [x[0], x[1], x[4]]), [['A', 'BS', ''], ['B', 'BS-NAME', '株式会社青葉商店'], ['C1', 'BS-FROM', '2025-10-01'], ['C2', 'BS-TO', '2026-09-30']]);
  const seen = new Set<string>();
  for (const x of rows) { if (/^\d+$/.test(x[0]!) && x[0] !== '1') assert.ok(seen.has(x[3]!), `親が先にある: ${x[1]}`); seen.add(x[1]!); }
  const at = (name: string) => rows.filter((x) => x[2] === name).map((x) => Number(x[4]));
  assert.deepEqual([at('資産合計')[0], at('売上高')[0], at('当期商品仕入高')[0], at('支払手数料、販売費及び一般管理費')[0], at('寄付金、販売費及び一般管理費')[0]], [at('負債純資産合計')[0], 30_000_000, 12_000_000, 22_000, 5_000]);
  assert.deepEqual([at('当期純利益')[0], at('純資産合計')[0]], [at('当期純利益、繰越利益剰余金')[0], at('当期末残高、株主資本')[0]]);
  assert.ok(rows.filter((x) => x[5]).every((x) => x[6] === '1' && x[7]!.startsWith('http')) && rows.filter((x) => x[0] === 'A').map((x) => x[1]).join() === 'BS,PL,SS,NT');
  assert.deepEqual([etaxName('外注費', 'cogs'), etaxName('外注費', 'sga'), etaxName('ソフトウェア', 'intangible'), etaxName('車検の費用', 'sga')], ['外注費、売上原価', '外注費、販売費及び一般管理費', 'ソフトウェア', null]);
});

test('法人税の答えの受け取り: 読めない値を捨て、決まりの数までにする', () => {
  const a = mergeCorp(DEFAULT_CORP_ANSWERS, {
    blue: 'はい', industry: '00', totalShares: -5, shareholders: Array.from({ length: 30 }, () => ({ name: 'あ\n い', shares: 1.5, relation: '77' })), donations: [{ on: '2026-02-30', kind: 'x', amount: 1e20 }],
    losses: [{ from: '2025-10-01', to: '2025-09-30', amount: 5 }], adjustments: [{ label: 'a', amount: -5, sign: 'x', keep: 1 }], opening: { unpaid: { corporate: '100', 知らない: 5 }, items: [{ label: '差', amount: -300 }, { label: '', amount: 3 }] }, withheld: 'x',
  });
  assert.deepEqual([a.blue, a.industry, a.totalShares, a.shareholders.length, a.shareholders[0], a.donations[0], a.losses], [null, '', null, 13, { name: 'あ い', address: '', group: 1, relation: '90', shares: 0, company: false }, { on: '', to: '', address: '', purpose: '', kind: 'other', amount: 0 }, []]);
  assert.deepEqual([a.adjustments, a.opening, a.withheld], [[{ label: 'a', amount: 0, sign: 'add', keep: false }], { unpaid: { ...NONE, corporate: 100 }, refund: NONE, incomeTaxRefund: 0, items: [{ label: '差', amount: -300 }] }, { income: 0, tax: 0 }]);
});
