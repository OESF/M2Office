/**
 * @file 会計の単体テストで使う、見本の会社（2026 年 11 月から帳簿を付ける課税の会社）。明細・請求書・AI の答えを差し替えて使う。
 */

import assert from 'node:assert/strict';
import { HR_COMPARTMENT, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type BkEntry, type Notification, type TenantSettings } from '@m2office/shared';
import { AccountingService, MemoryAccountingStore, type AccountingStore, type BkUser, type LlmProvider, type PageFetcher, type Repository, type StoredDoc } from '../src/index.js';

/** 2026-12-03（木）10:00（日本時間） */
export const NOW = new Date('2026-12-03T01:00:00Z');
export const csv = (rows: string[][]) => new TextEncoder().encode(rows.map((r) => r.join(',')).join('\r\n'));
export const HEAD = ['日付', '摘要', 'お支払金額', 'お預り金額', '差引残高'];
export const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
export const who = (userId: string, tenantId = 't1'): BkUser => ({ tenantId, userId });
export const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };

export type Guess = { account: string | null; tax?: string; party?: string; match?: number | null; why?: string };
export const invoice = (id: string, over: Partial<StoredDoc> = {}): StoredDoc => ({
  id, kind: 'invoice', status: 'issued', number: `I-${id}`, version: 1, superseded: false, issuedOn: '2026-11-10', subject: '設計', party: { name: '株式会社アルファ', department: '', person: '', address: '', phone: '', email: '' },
  items: [], taxLines: [{ rate: 10, base: 100_000, tax: 10_000 }], subtotal: 100_000, total: 110_000, deliveryIds: [], invoiceId: null, createdAt: '2026-11-10T00:00:00Z', updatedAt: '2026-11-10T00:00:00Z', ...over,
} as unknown as StoredDoc);

export function setup(o: { guess?: (text: string) => Guess; start?: string | null; settings?: Partial<TenantSettings['accounting']>; ai?: boolean; store?: AccountingStore; tenant?: string; hr?: boolean; form?: TenantSettings['company']['businessForm']; /** どの物件の分か（`business`・`R1`・`common`、借りている人なら `T1`。相手の名前から） */ rental?: (party: string) => string | null; /** 税の質問のテストで使う AI と、国税庁のページ */ llm?: LlmProvider; pages?: PageFetcher } = {}) {
  let clock = NOW;
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, hr: { ...DEFAULT_TENANT_SETTINGS.hr, enabled: o.hr === true }, company: { ...DEFAULT_TENANT_SETTINGS.company, fiscalYearStartMonth: 4, ...(o.form ? { businessForm: o.form } : {}) },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: ['acc'], viewerUserIds: ['ceo'], startMonth: o.start === undefined ? '2026-11' : o.start, taxpayer: 'taxable', taxRule: 'general', taxMethod: 'included', ...o.settings },
  };
  const users = ['acc', 'ceo', 'boss', 'staff', 'hr'].map((id) => ({ id, email: `${id}@alpha.example.jp`, displayName: id, roles: id === 'boss' ? ['admin'] : ['member'], status: 'active' }));
  const notes: Notification[] = [];
  const audits: string[] = [];
  const files = new Map<string, Uint8Array>();
  const docs: StoredDoc[] = [];
  const data = {
    runs: [] as unknown[], slips: [] as unknown[], expenses: [] as unknown[], orders: [] as unknown[], read: {} as object, answer: {} as object,
    people: [{ id: 'e0', category: 'officer', status: 'active' }, { id: 'e1', category: 'regular', status: 'active' }] as unknown[],
  };
  const prompts: string[] = [];
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, s: keyof TenantSettings, v: unknown) => { settings = { ...settings, [s]: v }; }, listUserGroupIds: async () => [], getUserSettings: async () => DEFAULT_USER_SETTINGS,
    createNotification: async (n: Notification) => { notes.push(n); }, appendAudit: async (e: { action: string }) => { audits.push(e.action); }, listUserCompartments: async (_t: string, id: string) => (id === 'hr' ? [HR_COMPARTMENT] : []), listCompartments: async () => [], isCompartmentMember: async (_t: string, _c: string, id: string) => id === 'hr',
  } as unknown as Repository;
  const store = o.store ?? new MemoryAccountingStore();
  const complete = async (r: unknown) => {
    const text = (r as { messages: { content: string }[] }).messages[0]!.content;
    prompts.push(text);
    if (text.includes('貸している物件: ')) {
      const rows = text.split('\n').filter((l) => l.startsWith('{"n"')).map((l) => JSON.parse(l) as { n: number; party: string });
      return { text: JSON.stringify({ rows: rows.map((x) => { const said = o.rental?.(x.party) ?? null; const t = said?.startsWith('T') && !text.includes('借りている人: ') ? 'business' : said; return { n: x.n, ...(t?.startsWith('T') ? { target: null, tenant: t } : { target: t }), why: '見本' }; }) }), tokensUsed: 1 };
    }
    if (text.includes('経理の担当です')) {
      const rows = text.split('\n').filter((l) => l.startsWith('{"n"')).map((l) => JSON.parse(l) as { n: number; text: string });
      return { text: JSON.stringify({ rows: rows.map((x) => ({ n: x.n, ...(o.guess?.(x.text) ?? { account: null }) })) }), tokensUsed: 1 };
    }
    return { text: JSON.stringify(data.answer), tokensUsed: 1 };
  };
  const llm = o.ai === false ? { name: 'unconfigured' } : { name: 'test', complete, extractFromImage: async () => ({ text: JSON.stringify(data.read), tokensUsed: 1 }) };
  const service = new AccountingService({
    store, repo, now: () => clock, files: { put: async (t: string, k: string, b: Uint8Array) => { files.set(`${t}/${k}`, b); }, get: async (t: string, k: string) => files.get(`${t}/${k}`) ?? null, remove: async () => undefined },
    expenses: { listItems: async () => data.expenses } as never, payroll: { listRuns: async () => data.runs, listSlips: async (_t: string, id: string) => (data.slips as { runId?: string }[]).filter((x) => !x.runId || !data.runs.some((r) => (r as { id: string }).id === x.runId) || x.runId === id) } as never, employees: { listEmployees: async () => data.people } as never,
    sales: { listDocs: async () => docs, listOrders: async () => data.orders as never }, llmFor: async () => (o.llm ?? llm) as never, ...(o.pages ? { taxPagesFor: () => o.pages! } : {}),
  });
  return { service, store, notes, audits, docs, data, prompts, files, setClock: (s: string) => { clock = new Date(s); }, saveAccounting: (p: object) => { settings = { ...settings, accounting: { ...settings.accounting, ...p } }; }, settings: () => settings };
}
export type S = ReturnType<typeof setup>;

export async function bankOf(s: S, name = 'みらい銀行', kind = 'bank') { return ok(await s.service.saveBank(who('acc'), { kind, name })).bank; }
export const put = async (s: S, id: string, rows: string[][], head = HEAD) => ok(await s.service.importStatement(who('acc'), id, { bytes: csv([head, ...rows]), kind: 'csv', name: 'm.csv' }));
export const live = async (s: S) => (await s.store.listEntries('t1', { asc: true }));
export const brief = (e: BkEntry) => `${e.date} ${e.decided} ${e.lines.map((l) => `${l.side === 'debit' ? '+' : '-'}${l.accountId.replace(/-[0-9a-f]{8}$/, '')}:${l.amount}`).join(' ')}`;
