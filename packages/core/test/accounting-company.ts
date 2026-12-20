/**
 * @file 法人税の申告の単体テストで使う、見本の会社（10 月に始まる年度。前の年度の税金を持ち越し、商品を売る）。
 */

import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, bkShiftMonth, type BkCorpView } from '@m2office/shared';
import { AccountingService, MemoryAccountingStore, type LlmProvider, type PageFetcher, type Repository } from '../src/index.js';

export const FILER = { taxOffice: '01101', etaxId: '1234567890123456', corporateNumber: '1234567890123', name: '株式会社青葉商店', nameKana: 'アオバショウテン', postalCode: '100-0001', address: '東京都千代田区千代田1-1', phone: '03-0000-0000', representative: '青葉　太郎', refund: { kind: 'bank', bank: '青葉', bankKind: 1, branch: '本店', branchKind: 1, deposit: 1, number: '1234567', symbol: '' } };
export const TO = '2026-09';
export const ANSWERS = {
  blue: true, checked: true, business: '雑貨の小売', industry: '49', representativeAddress: '東京都千代田区千代田2-2', decidedOn: '2026-11-20', totalShares: 100, shareholders: [{ name: '青葉 太郎', address: '東京都千代田区千代田2-2', group: 1, relation: '01', shares: 100 }], overview: { checked: true },
};
export const ok = <T extends object>(v: T | { error: string }): T => { assert.ok(!('error' in v), JSON.stringify(v)); return v as T; };

/** 10 月に始まる年度の会社。前の年度の税金（未払 20 万円）を持ち越し、商品を売る。 */
export async function company(o: { opening?: Record<string, number>; sales?: number; payroll?: { runs: object[]; slips: Record<string, object[]> }; docs?: object[]; /** 税の質問のテストで使う AI と、国税庁のページ */ llm?: LlmProvider; pages?: PageFetcher } = {}) {
  const store = new MemoryAccountingStore();
  const settings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社青葉商店', fiscalYearStartMonth: 10 },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: ['acc'], viewerUserIds: ['ceo'], startMonth: '2025-10', taxpayer: 'exempt' as const, taxRule: null, payroll: { linked: !!o.payroll, by: null, at: null } },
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
    store, repo, now: () => new Date(clock.now), files: {} as never, expenses: { listItems: async () => [] } as never, payroll: { listRuns: async () => o.payroll?.runs ?? [], listSlips: async (_t: string, id: string) => o.payroll?.slips[id] ?? [] } as never, employees: { listEmployees: async () => [] } as never, sales: { listDocs: async () => (o.docs ?? []) as never, listOrders: async () => [] }, llmFor: async () => { if (o.llm) return o.llm; throw new Error('申告に AI は使わない'); }, taxPagesFor: () => o.pages ?? null,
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
  return { service, store, settings, me, add, finish, view, answer, settle, sent, audits, clock };
}

export const NONE = { corporate: 0, prefecture: 0, city: 0, business: 0 };
export const OPENING = { unpaid: { corporate: 120_000, prefecture: 10_000, city: 30_000, business: 40_000 }, refund: NONE, incomeTaxRefund: 0, items: [] };
