/**
 * @file 会計の段 1 の単体テスト（仕様書 第58章）。見られる人・明細の取り込みと重なり・仕訳の決め方の順・記録との二重計上を防ぐ・
 * 締めた月を変えない・点検・経営の相談の数字の裏付け・会計ソフトの形・秘書のツール・PostgreSQL の置き場。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import JSZip from 'jszip';
import { HR_COMPARTMENT, DEFAULT_BK_ACCOUNTS, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, bkFiscalYear, bkMonthEnd, type BkEntry, type BkLine, type Notification, type TenantSettings } from '@m2office/shared';
import { ACCOUNTING_PACKAGE, SOLE_ACCOUNTING_PACKAGE, BUILTIN_TOOLS, AccountingService, MemoryAccountingStore, PostgresAccountingStore, diffLines, type BkUser, type AccountingStore, type Repository, type StoredDoc, type ToolContext } from '../src/index.js';
import { parseWhatIf } from '../src/accounting/advice.js';
import { keepGrounded, numbersIn } from '../src/llm/grounding.js';
import { taxIncluded, trialBalance, totalsOf, whatIf } from '../src/accounting/calc.js';
import { pairLines, voucherFileName, yayoiJournal, moneyForwardJournal, exportGap } from '../src/accounting/export.js';
import { buildStatements } from '../src/accounting/statements.js';
import { parseSlip } from '../src/accounting/ai.js';
import { matchBank, line, payrollDraft, payrollTotals, purchaseTax, taxedLine, type OpenItem } from '../src/accounting/posting.js';
import { detectLayout, parseAmount, parseDate, partyKey, readStatement, sameParty } from '../src/accounting/statement.js';
import { dbTest } from './db.js';

/** 2026-12-03（木）10:00（日本時間） */
const NOW = new Date('2026-12-03T01:00:00Z');
const csv = (rows: string[][]) => new TextEncoder().encode(rows.map((r) => r.join(',')).join('\r\n'));
const HEAD = ['日付', '摘要', 'お支払金額', 'お預り金額', '差引残高'];
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const who = (userId: string, tenantId = 't1'): BkUser => ({ tenantId, userId });
const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };

type Guess = { account: string | null; tax?: string; party?: string; match?: number | null; why?: string };
const invoice = (id: string, over: Partial<StoredDoc> = {}): StoredDoc => ({
  id, kind: 'invoice', status: 'issued', number: `I-${id}`, version: 1, superseded: false, issuedOn: '2026-11-10', subject: '設計', party: { name: '株式会社アルファ', department: '', person: '', address: '', phone: '', email: '' },
  items: [], taxLines: [{ rate: 10, base: 100_000, tax: 10_000 }], subtotal: 100_000, total: 110_000, deliveryIds: [], invoiceId: null, createdAt: '2026-11-10T00:00:00Z', updatedAt: '2026-11-10T00:00:00Z', ...over,
} as unknown as StoredDoc);

function setup(o: { guess?: (text: string) => Guess; start?: string | null; settings?: Partial<TenantSettings['accounting']>; ai?: boolean; store?: AccountingStore; tenant?: string; hr?: boolean } = {}) {
  let clock = NOW;
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, hr: { ...DEFAULT_TENANT_SETTINGS.hr, enabled: o.hr === true }, company: { ...DEFAULT_TENANT_SETTINGS.company, fiscalYearStartMonth: 4 },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: ['acc'], viewerUserIds: ['ceo'], startMonth: o.start === undefined ? '2026-11' : o.start, taxpayer: 'taxable', taxRule: 'general', taxMethod: 'included', ...o.settings },
  };
  const users = ['acc', 'ceo', 'boss', 'staff', 'hr'].map((id) => ({ id, email: `${id}@alpha.example.jp`, displayName: id, roles: id === 'boss' ? ['admin'] : ['member'], status: 'active' }));
  const notes: Notification[] = [];
  const audits: string[] = [];
  const files = new Map<string, Uint8Array>();
  const docs: StoredDoc[] = [];
  const data = { runs: [] as unknown[], slips: [] as unknown[], expenses: [] as unknown[], read: {} as object, answer: {} as object };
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
    if (text.includes('経理の担当です')) {
      const rows = text.split('\n').filter((l) => l.startsWith('{"n"')).map((l) => JSON.parse(l) as { n: number; text: string });
      return { text: JSON.stringify({ rows: rows.map((x) => ({ n: x.n, ...(o.guess?.(x.text) ?? { account: null }) })) }), tokensUsed: 1 };
    }
    return { text: JSON.stringify(data.answer), tokensUsed: 1 };
  };
  const llm = o.ai === false ? { name: 'unconfigured' } : { name: 'test', complete, extractFromImage: async () => ({ text: JSON.stringify(data.read), tokensUsed: 1 }) };
  const service = new AccountingService({
    store, repo, now: () => clock, files: { put: async (t: string, k: string, b: Uint8Array) => { files.set(`${t}/${k}`, b); }, get: async (t: string, k: string) => files.get(`${t}/${k}`) ?? null, remove: async () => undefined },
    expenses: { listItems: async () => data.expenses } as never, payroll: { listRuns: async () => data.runs, listSlips: async () => data.slips } as never, employees: { listEmployees: async () => [{ id: 'e0', category: 'officer', status: 'active' }, { id: 'e1', category: 'regular', status: 'active' }] } as never,
    sales: { listDocs: async () => docs, listOrders: async () => [] }, llmFor: async () => llm as never,
  });
  return { service, store, notes, audits, docs, data, prompts, files, setClock: (s: string) => { clock = new Date(s); }, settings: () => settings };
}
type S = ReturnType<typeof setup>;

async function bankOf(s: S, name = 'みらい銀行', kind = 'bank') { return ok(await s.service.saveBank(who('acc'), { kind, name })).bank; }
const put = async (s: S, id: string, rows: string[][], head = HEAD) => ok(await s.service.importStatement(who('acc'), id, { bytes: csv([head, ...rows]), kind: 'csv', name: 'm.csv' }));
const live = async (s: S) => (await s.store.listEntries('t1', { asc: true }));
const brief = (e: BkEntry) => `${e.date} ${e.decided} ${e.lines.map((l) => `${l.side === 'debit' ? '+' : '-'}${l.accountId.replace(/-[0-9a-f]{8}$/, '')}:${l.amount}`).join(' ')}`;

test('額と日付の読み取り: 全角・△・和暦・Excel の日付の数、読めないものは読めないと返す', () => {
  assert.deepEqual([parseAmount('１，２３４円'), parseAmount('△500'), parseAmount('(500)'), parseAmount('-'), parseAmount('abc')].map((v) => (v === undefined ? 'undefined' : v)), [1234, -500, -500, null, 'undefined']);
  assert.deepEqual([parseDate('2026/11/5'), parseDate('R8.11.5'), parseDate('20261105'), parseDate('2026-02-30')], ['2026-11-05', '2026-11-05', '2026-11-05', null]);
  assert.equal(partyKey('振込 カ）アルフア'), partyKey('ｶ)ｱﾙﾌｱ'));
  assert.equal(sameParty('株式会社アルファ', 'ｶ)ｱﾙﾌｱ'), true);
  assert.equal(sameParty('', ''), false);
});

test('明細の列の並びは、見出しから決まった規則で見つける。カードの利用はマイナスにする', () => {
  const rows = [['口座番号', '1234'], HEAD, ['2026/11/02', 'デンキ', '5000', '', '95000'], ['2026/11/01', 'ﾌﾘｺﾐ', '', '100000', '100000']];
  const l = detectLayout(rows)!;
  assert.deepEqual(readStatement(rows, l, false).rows.map((r) => [r.date, r.amount, r.balance]), [['2026-11-01', 100000, 100000], ['2026-11-02', -5000, 95000]], '新しい順の明細は、古い順に直す');
  const card = [['利用日', '利用店名', '利用金額'], ['2026/11/03', '文具の店', '3300']];
  assert.equal(readStatement(card, detectLayout(card)!, true).rows[0]!.amount, -3300);
});

test('帳簿を見られるのは担当と許した人だけ。管理者でも担当でなければ見られず、担当を変えると、いまの担当に知らせる', async () => {
  const s = setup();
  assert.equal(await s.service.roles(who('staff')), null);
  assert.deepEqual([await s.service.canView(who('acc')), await s.service.canView(who('ceo')), await s.service.canView(who('boss'))], [true, true, false]);
  for (const id of ['ceo', 'boss', 'staff']) {
    assert.ok('error' in await s.service.entries(who(id), {}), `${id} は仕訳を見られない`);
    assert.ok('error' in await s.service.close(who(id), '2026-11'));
    assert.ok('error' in await s.service.exportFile(who(id), { format: 'zip', from: '2026-11', to: '2026-11' }));
  }
  assert.ok('error' in await s.service.results(who('boss')));
  assert.ok('error' in await s.service.updateSettings(who('boss'), { viewerUserIds: ['boss'] }));
  ok(await s.service.updateSettings(who('boss'), { officerUserIds: ['acc', 'boss'] }));
  assert.deepEqual(s.notes.map((n) => [n.userId, n.kind]), [['acc', 'accounting']]);
  assert.ok('error' in await s.service.setPayroll(who('acc'), { linked: true, confirmed: true }), '給与をつなげるのは人事の担当だけ');
});

test('明細を入れると、記録との対応 → 会社の覚え → AI の案 → 仮の科目の順に決める。同じ期間をもう一度入れても増えない', async () => {
  const s = setup({ guess: (t) => (t.includes('ﾃﾞﾝｷ') || t.includes('デンキ') ? { account: 'utilities', tax: 'standard', party: 'でんき', why: '電気代' } : { account: null }) });
  s.docs.push(invoice('a'));
  const bank = await bankOf(s);
  const rows = [['2026/11/20', 'フリコミ カ)アルフア', '', '110000', '110000'], ['2026/11/25', 'デンキ', '11000', '', '99000'], ['2026/11/26', 'ナゾノシハライ', '3000', '', '96000']];
  const r = await put(s, bank.id, rows);
  assert.deepEqual([r.added, r.same, r.from, r.to], [3, 0, '2026-11-20', '2026-11-26']);
  assert.deepEqual((await live(s)).map(brief), [
    '2026-11-10 record +receivable:110000 -sales:110000',
    '2026-11-20 record +bank:110000 -receivable:110000',
    '2026-11-25 ai -bank:11000 +utilities:11000',
    '2026-11-26 unknown -bank:3000 +suspense-paid:3000',
  ]);
  assert.deepEqual([(await put(s, bank.id, rows)).added, (await live(s)).length], [0, 4]);
  assert.equal(ok(await s.service.openItems(who('acc'))).items.length, 0, '入金した請求書は残らない');
  // 担当が決めたものは覚え、次は尋ねずに使う
  const unknown = (await live(s)).find((e) => e.decided === 'unknown')!;
  ok(await s.service.update(who('acc'), unknown.id, { accountId: 'fee', party: 'なぞの会社' }));
  const asked = s.prompts.length;
  await put(s, bank.id, [['2026/11/28', 'ナゾノシハライ', '4000', '', '92000']]);
  const next = (await live(s)).at(-1)!;
  assert.equal(brief(next), '2026-11-28 rule -bank:4000 +fee:4000');
  assert.equal(next.party, 'なぞの会社');
  assert.equal(s.prompts.length, asked, '覚えのある相手は AI に尋ねない');
  assert.ok(!s.prompts.join('').includes(bank.id), '口座の番号や ID は AI に渡さない');
});

test('請求書のある取引先からの、額の合わない入金は、AI が売上と言っても売上にしない（二重に数えない）', async () => {
  const s = setup({ guess: () => ({ account: 'sales', tax: 'standard', party: '株式会社アルファ', why: '売上' }) });
  s.docs.push(invoice('a'));
  const bank = await bankOf(s);
  await put(s, bank.id, [['2026/11/20', 'カ)アルフア', '', '109560', '109560']]);
  const e = (await live(s)).at(-1)!;
  assert.deepEqual([e.decided, e.lines[1]!.accountId], ['unknown', 'suspense-received']);
  // 差し引かれた振込の手数料とみなしてつなぐ
  ok(await s.service.update(who('acc'), e.id, { refs: ['invoice:a'], fee: true }));
  assert.equal(brief((await live(s)).at(-1)!), '2026-11-20 user +bank:109560 -receivable:110000 +fee:440');
  assert.equal(ok(await s.service.openItems(who('acc'))).items.length, 0);
});

test('自分の会社の口座の間の動きは 1 つの仕訳にし、カードの引き落としは費用にしない', async () => {
  const s = setup({ guess: () => ({ account: 'supplies', tax: 'standard', why: '買い物' }) });
  const [a, b, card] = [await bankOf(s, 'みらい銀行'), await bankOf(s, 'あおぞら信金'), await bankOf(s, 'みらいカード', 'card')];
  await put(s, card.id, [['2026/11/05', '文具の店', '3300'], ['2026/11/06', '本の店', '2200']], ['利用日', '利用店名', '利用金額']);
  await put(s, a.id, [['2026/11/10', 'フリカエ', '50000', '', '950000'], ['2026/11/27', 'カードヒキオトシ', '5500', '', '944500']]);
  await put(s, b.id, [['2026/11/10', 'フリカエ', '', '50000', '50000']]);
  const list = await live(s);
  const moves = list.filter((e) => e.lines.some((l) => l.accountId === b.accountId));
  assert.equal(moves.length, 1);
  assert.equal(moves[0]!.lines.find((l) => l.side === 'credit')!.accountId, a.accountId);
  const paid = list.find((e) => e.memo === 'カードヒキオトシ')!;
  assert.equal(paid.lines.find((l) => l.side === 'debit')!.accountId, card.accountId);
  const t = ok(await s.service.trial(who('ceo'), '2026-11', '2026-11')).trial;
  assert.equal(t.rows.find((r) => r.accountId === 'supplies')!.closing, 5500, '費用はカードの明細の分だけ');
  assert.equal(t.debit, t.credit);
});

test('AI につながらなければ、止めずに「分からない」で残し、つながったら尋ね直す', async () => {
  const s = setup({ ai: false });
  const bank = await bankOf(s);
  await put(s, bank.id, [['2026/11/25', 'デンキ', '11000', '', '99000']]);
  assert.equal((await live(s))[0]!.decided, 'unknown');
  (s.service.deps as { llmFor: unknown }).llmFor = async () => ({ name: 'test', complete: async () => ({ text: '{"rows":[{"n":0,"account":"utilities","tax":"standard","party":"","match":null,"why":"電気代"}]}', tokensUsed: 1 }) });
  ok(await s.service.refresh(who('acc')));
  const list = await live(s);
  assert.deepEqual(list.map(brief), ['2026-11-25 ai -bank:11000 +utilities:11000']);
  assert.equal(list[0]!.no, 1, '番号はそのまま');
});

test('残高が合わないと締められない。合えば締められ、締めた月は変えられず、もとの記録の変更は次の月に直しとして入る', async () => {
  const s = setup();
  s.docs.push(invoice('a'));
  const bank = await bankOf(s);
  await put(s, bank.id, [['2026/11/20', 'カ)アルフア', '', '110000', '610000']]);
  const stop = ok(await s.service.checks(who('acc')));
  assert.equal(stop.canClose, false);
  assert.ok(stop.checks.some((x) => x.level === 'stop'), '始めの残高が無いので、明細の残高と合わない');
  assert.ok('error' in await s.service.saveOpening(who('acc'), [{ accountId: bank.accountId, amount: 500000 }]), '左右が合わなければ入れない');
  ok(await s.service.saveOpening(who('acc'), [{ accountId: bank.accountId, amount: 500000 }, { accountId: 'capital', amount: 400000 }, { name: '会社が足した科目', section: 'equity', amount: 100000 }]));
  const c = ok(await s.service.checks(who('acc')));
  assert.deepEqual(c.checks.filter((x) => x.level === 'stop'), []);
  assert.ok('error' in await s.service.close(who('acc'), '2026-12'), '順番に締める');
  assert.deepEqual(ok(await s.service.close(who('acc'), '2026-11')), { month: '2026-11', next: '2026-12' });
  assert.ok(s.audits.includes('accounting.close'));
  const sale = (await live(s)).find((e) => e.source === 'invoice')!;
  assert.ok('error' in await s.service.update(who('acc'), sale.id, { accountId: 'misc-income' }));
  assert.ok('error' in await s.service.addEntry(who('acc'), { date: '2026-11-30', direction: 'out', accountId: 'supplies', amount: 100 }));
  assert.ok('error' in await s.service.saveOpening(who('acc'), []));
  assert.ok('error' in await s.service.updateSettings(who('acc'), { startMonth: '2026-10' }));
  assert.ok('error' in await s.service.updateSettings(who('acc'), { taxMethod: 'excluded' }), '年度の途中で税込と税抜を変えない');
  // 請求書を取り消すと、締めた月はそのままで、次の月に取り消しの仕訳が入る
  s.docs.length = 0;
  ok(await s.service.refresh(who('acc')));
  ok(await s.service.refresh(who('acc')));
  const fix = (await live(s)).filter((e) => e.source === 'invoice');
  assert.deepEqual(fix.map(brief), ['2026-11-10 record +receivable:110000 -sales:110000', '2026-12-01 record -receivable:110000 +sales:110000']);
  assert.match(fix[1]!.memo, /取り消し.*B0000/);
  // 開け直すには理由が要り、記録に残る
  assert.ok('error' in await s.service.reopen(who('acc'), '2026-11', ' '));
  ok(await s.service.reopen(who('acc'), '2026-11', '領収書が出てきた'));
  assert.ok(s.audits.includes('accounting.reopen'));
});

test('開いている月の請求書を直すと、仕訳もそのまま直る。付け始める前の請求書は売上にせず、入金だけをつなぐ', async () => {
  const s = setup();
  s.docs.push(invoice('a'), invoice('old', { issuedOn: '2026-10-05', total: 55_000, taxLines: [{ rate: 10, base: 50_000, tax: 5000 }], party: { name: '有限会社ベータ', department: '', person: '', address: '', phone: '', email: '' } }));
  ok(await s.service.refresh(who('acc')));
  const id = (await live(s))[0]!.id;
  s.docs[0] = invoice('a', { version: 2, taxLines: [{ rate: 10, base: 120_000, tax: 12_000 }] });
  ok(await s.service.refresh(who('acc')));
  const list = await live(s);
  assert.deepEqual([list.length, list[0]!.id, list[0]!.lines[0]!.amount], [1, id, 132_000]);
  const bank = await bankOf(s);
  await put(s, bank.id, [['2026/11/20', 'ユ)ベータ', '', '55000', '55000']]);
  const paid = (await live(s)).at(-1)!;
  assert.deepEqual([paid.decided, paid.lines[1]!.ref], ['record', 'invoice:old']);
  ok(await s.service.refresh(who('acc')));
  assert.deepEqual(ok(await s.service.openItems(who('acc'))).items.map((i) => i.ref), ['invoice:a'], '入金をつないだものは候補に戻らない');
});

test('受け取った請求書: 明細があればそこに付け、無ければ未払で入れる。後から明細が来たらつなぐ。同じファイルは 1 度だけ', async () => {
  const s = setup({ guess: () => ({ account: null }) });
  const bank = await bankOf(s);
  s.data.read = { kind: 'invoice', date: '2026-11-15', payee: '株式会社ガンマ', total: 22000, tax10: 22000, invoiceNumber: 'T1234567890123', account: 'advertising', tax: 'standard', what: 'チラシ' };
  const r = ok(await s.service.addVoucher(who('acc'), { bytes: PNG, kind: 'png', name: 'a.png' }));
  assert.equal(brief(r.entry!), '2026-11-15 ai +advertising:22000 -accrued:22000');
  assert.deepEqual(r.entry!.lines[0]!.tax, { kind: 'purchase', rate: 10, deduct: 100, verified: true });
  assert.equal(ok(await s.service.addVoucher(who('acc'), { bytes: PNG, kind: 'png', name: 'a.png' })).voucher.id, r.voucher.id);
  await put(s, bank.id, [['2026/11/30', 'カ)ガンマ', '22000', '', '78000']]);
  const list = await live(s);
  assert.equal(brief(list.at(-1)!), '2026-11-30 record -bank:22000 +accrued:22000');
  assert.equal(list.length, 2);
  // 読めなければ書類だけ残し、人が日付と額を入れる
  s.data.read = { kind: 'receipt', date: null, total: 500 };
  const x = ok(await s.service.addVoucher(who('acc'), { bytes: Uint8Array.from([...PNG, 9]), kind: 'png', name: 'b.png' }));
  assert.equal(x.entry, null);
  assert.equal((await s.service.looseVouchers(who('acc'))).length, 1);
  ok(await s.service.fillVoucher(who('acc'), x.voucher.id, { date: '2026-11-20', amount: 500, accountId: 'supplies', tax: 'standard', cash: true, party: '店' }));
  assert.equal((await s.service.looseVouchers(who('acc'))).length, 0);
  assert.equal(await s.service.voucherFile(who('ceo'), x.voucher.id), null, '見るだけの人は書類を開けない');
});

test('給与は会社の合計だけを入れる。名前と 1 人ずつの額は、仕訳のどこにも残らない', async () => {
  const slip = (id: string, base: number, net: number) => ({ id: `s-${id}`, runId: 'r1', employeeId: id, employeeName: `従業員 ${id}`, gross: base, deductions: base - net, net, lines: [{ kind: 'pay', code: 'base', label: '基本給', amount: base }, { kind: 'deduct', code: 'health', label: '健康保険', amount: 10_000 }, { kind: 'deduct', code: 'income-tax', label: '所得税', amount: base - net - 10_000 }], warnings: [] });
  const run = { id: 'r1', kind: 'monthly', payMonth: '2026-12', payDate: '2026-12-25', periodStart: '2026-11-01', periodEnd: '2026-11-30', status: 'confirmed' };
  const t = payrollTotals(run as never, [slip('e0', 600_000, 570_000), slip('e1', 300_000, 283_000)] as never, new Set(['e0']));
  const d = payrollDraft(t, [], DEFAULT_BK_ACCOUNTS, true)!;
  assert.equal(d.date, '2026-11-30');
  assert.deepEqual(d.lines.map((l) => [l.side, l.accountId, l.amount]), [['debit', 'salary', 300_000], ['debit', 'officer-pay', 600_000], ['credit', 'withheld', 20_000], ['credit', 'withheld', 27_000], ['credit', 'salary-payable', 853_000]]);
  assert.ok(!/e0|e1|従業員 e|570000|283000/.test(JSON.stringify(d)));
  const s = setup({ settings: { payroll: { linked: true, by: 'hr', at: null } } });
  s.data.runs = [run]; s.data.slips = [slip('e0', 600_000, 570_000), slip('e1', 300_000, 283_000)];
  ok(await s.service.refresh(who('acc')));
  assert.equal((await live(s)).length, 1);
  // 社会保険料の納付は、預かった分を超えた額を会社の負担にする
  const open: OpenItem[] = [{ ref: 'withheld:social:2026-12', accountId: 'withheld', amount: -20_000, party: '', date: '2026-11-30' }];
  const m = matchBank({ amount: -41_000, description: 'シヤカイホケンリヨウ' }, open);
  assert.deepEqual([m.kind, m.kind === 'matched' && m.welfare], ['matched', 21_000]);
});

test('月の数字はプログラムが計算し、税抜の会社では消費税を分ける。「もしも」も同じ計算を使う', () => {
  const accounts = DEFAULT_BK_ACCOUNTS;
  const e = (date: string, lines: BkLine[]) => ({ id: randomUUID(), no: 1, date, source: 'manual', adjusting: false, voidedAt: null, lines } as unknown as BkEntry);
  const entries = [e('2026-11-05', [...line('debit', 'cash', 110_000), ...taxedLine('credit', 'sales', 110_000, { kind: 'sales', rate: 10, deduct: 0, verified: true })]),
    e('2026-11-06', [...taxedLine('debit', 'purchase', 33_000, purchaseTax('2026-11-06', 10, false)), ...line('credit', 'cash', 33_000)])];
  const settings = { taxpayer: 'taxable' as const, taxMethod: 'excluded' as const, fiscalStartMonth: 4 };
  const t = trialBalance({ accounts, totals: totalsOf(entries), settings }, '2026-11', '2026-11');
  const at = (id: string) => t.rows.find((r) => r.accountId === id)?.closing;
  assert.equal(taxIncluded(110_000, 10), 10_000);
  assert.equal(at('sales'), 100_000);
  assert.equal(at('purchase'), 33_000 - at('tax-paid')!, '控除できない分は仕入れに残す');
  assert.equal(t.debit, t.credit);
  assert.deepEqual([bkFiscalYear('2027-03', 4), bkMonthEnd('2028-02')], [{ from: '2026-04', to: '2027-03' }, '2028-02-29']);
  const r = whatIf({ months: 1, sales: 1_000_000, variable: 400_000, fixed: 500_000, profit: 100_000, welfareRate: null }, 1_000_000, { pricePct: 10 });
  assert.equal(r.diff, 100_000, '値段を上げた分は、そのまま利益になる');
  assert.equal(parseWhatIf({ nothing: 1 }), null);
});

test('経営の相談の文は、材料に無い数字を含む文を落とす', () => {
  const allowed = numbersIn('売上は 1,200,000 円で、前の月より 12% 減りました');
  const k = keepGrounded('売上は 120 万円でした。来月は 999 万円になります。', allowed);
  assert.match(k.text, /120 万円/);
  assert.doesNotMatch(k.text, /999/);
  assert.equal(k.dropped, 1);
  assert.equal(keepGrounded('3 か月後に売上を見ます。', allowed).dropped, 0, '先の予定は、会社の数字ではない');
  assert.equal(keepGrounded('あと 3 か月もちます。', allowed).dropped, 1);
});

test('経営の相談: 締めた月を読み、見られる人だけに返す。税理士に頼むことは勧めない', async () => {
  const s = setup();
  s.docs.push(invoice('a'));
  ok(await s.service.refresh(who('acc')));
  s.data.answer = { changes: [{ title: '売上', body: '売上が立ちました。' }], actions: [], questions: ['新しい客は増えていますか'], taxQuestions: [] };
  const a = ok(await s.service.consult(who('ceo'), '利益はどう？')).advice;
  assert.equal(a.closed, false);
  assert.ok(a.facts.length > 0);
  assert.match(s.prompts.at(-1)!, /税理士や会計士に頼むこと・聞くことは勧めない/);
  assert.ok('error' in await s.service.consult(who('boss'), '利益はどう？'));
  ok(await s.service.addNote(who('ceo'), '6 月は展示会がある'));
  assert.equal((await s.service.notes(who('acc'))).length, 1);
  assert.equal((await s.service.notes(who('staff'))).length, 0);
});

test('会計ソフトの形: 弥生は 25 項目・マネーフォワードは 27 項目。複合の仕訳は合計が同じままに分け、名前の無い税率は入れない', () => {
  const tax = purchaseTax('2026-11-15', 10, true);
  const e = { id: 'e', no: 7, date: '2026-11-15', party: 'ガンマ', memo: 'チラシ,"赤"', source: 'voucher', lines: [...taxedLine('debit', 'advertising', 22_000, tax), ...line('debit', 'fee', 440), ...line('credit', 'accrued', 22_440)], voidedAt: null } as unknown as BkEntry;
  const pairs = pairLines(e.lines);
  assert.deepEqual(pairs.map((p) => [p.debit.accountId, p.credit.accountId, p.amount, p.debitTax]), [['advertising', 'accrued', 22_000, 2000], ['fee', 'accrued', 440, 0]]);
  const books = (taxMethod: 'included' | 'excluded') => ({ accounts: DEFAULT_BK_ACCOUNTS, totals: [], settings: { taxpayer: 'taxable' as const, taxMethod, fiscalStartMonth: 4 } });
  const y = yayoiJournal([e], books('excluded')).trimEnd().split('\r\n').map((r) => r.split(','));
  assert.deepEqual([y.length, y[0]!.length, y[0]![0], y[0]![3], y[0]![4], y[0]![7], y[0]![8], y[0]![9]], [2, 25, '2000', '2026/11/15', '広告宣伝費', '課対仕入内10%適格', '22000', '2000']);
  assert.match(yayoiJournal([e], books('included')), /課対仕入込10%適格/);
  const m = moneyForwardJournal([e], books('included')).trimEnd().split('\r\n').map((r) => r.split(','));
  assert.deepEqual([m.length, new Set(m.map((r) => r.length)).size, m[0]!.length, m[1]![0], m[2]![0]], [3, 1, 27, '1', '1']);
  const one = { ...e, lines: [...taxedLine('debit', 'purchase', 1010, purchaseTax('2027-05-01', 1, true)), ...line('credit', 'cash', 1010)] };
  assert.deepEqual([exportGap(one, 'yayoi', false), exportGap(one, 'moneyforward', false), exportGap(one, 'yayoi', true)], [true, true, false]);
  assert.equal(voucherFileName({ id: 'abcdef12', kind: 'jpeg', date: '2026-11-15', party: 'カ/ガンマ', amount: 22000 } as never, e), 'B00007_2026-11-15_カ_ガンマ_22000円_abcdef.jpg');
  assert.deepEqual(diffLines(e.lines, e.lines), []);
});

test('書き出しのまとめ: 決算書・仕訳・帳簿・書類・見直しておくことが入り、書類の名前に仕訳の番号が付く。始めの残高は仕訳の CSV に入れない', async () => {
  const s = setup();
  s.data.read = { kind: 'receipt', date: '2026-11-15', payee: 'ガンマ', total: 220000, tax10: 220000, account: 'supplies', tax: 'standard', what: '机', paidBy: 'cash' };
  ok(await s.service.saveOpening(who('acc'), [{ accountId: 'cash', amount: 300000 }, { accountId: 'capital', amount: 300000 }]));
  ok(await s.service.addVoucher(who('acc'), { bytes: PNG, kind: 'png', name: 'a.png' }));
  const r = ok(await s.service.exportFile(who('acc'), { format: 'zip', from: '2026-11', to: '2026-11' }));
  const zip = await JSZip.loadAsync(r.bytes);
  const names = Object.keys(zip.files);
  assert.ok(names.some((n) => /^書類\/B0000\d_2026-11-15_ガンマ_220000円_/.test(n)), names.join());
  const ask = await zip.file('見直しておくこと.txt')!.async('string');
  assert.match(ask, /100,000 円以上の買い物/);
  const journal = new TextDecoder('shift_jis').decode(await zip.file(names.find((n) => n.includes('弥生'))!)!.async('uint8array'));
  assert.equal(journal.trimEnd().split('\r\n').length, 1);
  assert.doesNotMatch(journal, /資本金/);
  assert.ok(names.some((n) => n.endsWith('.pdf')) && names.some((n) => n.endsWith('.xlsx')));
  assert.match(await s.service.leaveWarning('t1'), /持ち出していません/);
  s.setClock(new Date(Date.now() + 60_000).toISOString());
  const all = ok(await s.service.exportFile(who('acc'), { format: 'archive' }));
  assert.ok(Object.keys((await JSZip.loadAsync(all.bytes)).files).includes('操作の記録.csv'));
  assert.equal(await s.service.leaveWarning('t1'), '', '持ち出したあとは知らせない');
});

test('5 日を過ぎても前の月を締めていなければ、月に 1 回だけ担当に知らせる。締めたら読みを作り、見られる人に知らせる', async () => {
  const s = setup();
  ok(await s.service.addEntry(who('acc'), { date: '2026-11-10', direction: 'in', accountId: 'sales', amount: 11000, tax: 'standard' }));
  assert.equal((await s.service.tick('t1')).notified, false);
  s.setClock('2026-12-05T01:00:00Z');
  assert.equal((await s.service.tick('t1')).notified, true);
  assert.equal((await s.service.tick('t1')).notified, false);
  assert.deepEqual(s.notes.map((n) => [n.userId, n.body.includes('(/accounting/close)')]), [['acc', true]]);
  ok(await s.service.close(who('acc'), '2026-11'));
  s.data.answer = { changes: [], actions: [], questions: [], taxQuestions: [] };
  assert.equal((await s.service.tick('t1')).read, true);
  assert.deepEqual(s.notes.slice(1).map((n) => n.userId).sort(), ['acc', 'ceo']);
  assert.equal((await s.service.tick('t1')).read, false);
});

test('ブリーフの会社の数字: 見られる人にだけ、前のブリーフより後に締めた月を 1 度だけ返す。取引先の名前の入った題名は載せない', async () => {
  const s = setup();
  s.docs.push(invoice('a'));
  ok(await s.service.addEntry(who('acc'), { date: '2026-11-10', direction: 'in', accountId: 'sales', amount: 11000, tax: 'standard' }));
  ok(await s.service.refresh(who('acc')));
  s.setClock('2026-12-05T01:00:00Z');
  const before = '2026-12-04T22:30:00.000Z';
  assert.equal(await s.service.briefNumbers(who('ceo'), before), null, '締めていない月は返さない');
  ok(await s.service.close(who('acc'), '2026-11'));
  const party = s.docs[0]!.party.name;
  s.data.answer = { changes: [{ title: `${party}への売上が増えた`, body: '売上が立ちました。' }, { title: '売上が立った', body: '売上が立ちました。' }], actions: [], questions: [], taxQuestions: [] };
  assert.equal((await s.service.tick('t1')).read, true);
  const n = (await s.service.briefNumbers(who('ceo'), before))!;
  assert.equal(n.month, '2026-11');
  assert.match(n.body, /\*\*売上\*\* [\d,]+ 円/);
  assert.match(n.body, /大事な変化\*\* 売上が立った/);
  assert.ok(!n.body.includes(party));
  assert.ok(await s.service.briefNumbers(who('acc'), before));
  for (const id of ['boss', 'staff']) assert.equal(await s.service.briefNumbers(who(id), before), null, `${id} には返さない`);
  assert.equal(await s.service.briefNumbers(who('ceo'), '2026-12-05T01:00:01.000Z'), null, '次のブリーフには載せない');
});

test('秘書のツールは、締める・書き出すものを持たず、見られない人には数字を返さない', async () => {
  const s = setup();
  const tools = BUILTIN_TOOLS.filter((t) => t.name.startsWith('accounting.'));
  // 按分（accounting.share）は個人事業会計だけの道具（第61.7節）
  assert.deepEqual(tools.map((t) => t.name).sort(), [...new Set([...ACCOUNTING_PACKAGE.manifest.permissions.tools!, ...SOLE_ACCOUNTING_PACKAGE.manifest.permissions.tools!])].sort());
  assert.ok(!tools.some((t) => /close|lock|export|reopen/.test(t.name)));
  const call = async (name: string, userId: string, args: object) => await tools.find((t) => t.name === name)!.invoke(args as never, { tenantId: 't1', userId, accounting: { service: s.service } } as unknown as ToolContext) as Record<string, unknown>;
  assert.equal((await call('accounting.add_cash', 'ceo', { date: '2026-11-02', direction: 'out', account: '消耗品費', amount: 550 }))['available'], false);
  const r = await call('accounting.add_cash', 'acc', { date: '2026-11-02', direction: 'out', account: '消耗品費', amount: 550 });
  assert.equal(r['available'], true, JSON.stringify(r));
  const n = await call('accounting.numbers', 'ceo', { month: '2026-11', account: '消耗品' });
  assert.equal((n['accounts'] as { amount: number }[])[0]!.amount, 550);
  assert.equal((await call('accounting.numbers', 'boss', {}))['available'], false);
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env['MIGRATION_DATABASE_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 入れる・直す・締める・締めた月の引き金・合計・消し込み。ほかの会社からは見えない', { url: OWNER, migration: 249, ready: (c) => c.query('select 1 from bk_entries limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [a, b] = [`t-bk-${randomUUID().slice(0, 8)}`, `t-bk-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP);
  try {
    for (const t of [a, b]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    await store.saveAccounts(a, DEFAULT_BK_ACCOUNTS);
    assert.equal((await store.listAccounts(a)).length, DEFAULT_BK_ACCOUNTS.length);
    assert.equal((await store.listAccounts(b)).length, 0);
    const base = { party: 'アルファ', memo: '売上', source: 'invoice' as const, decided: 'record' as const, reason: '', lines: [...line('debit', 'receivable', 11_000, { ref: 'invoice:x' }), ...taxedLine('credit', 'sales', 11_000, { kind: 'sales', rate: 10, deduct: 0, verified: true })] };
    const e = (await store.addEntry(a, { ...base, date: '2026-11-10', sourceId: 'x#2026-11' }, 'system'))!;
    assert.equal(e.no, 1);
    assert.equal(await store.addEntry(a, { ...base, date: '2026-11-10', sourceId: 'x#2026-11' }, 'system'), null, '同じもとは 1 度だけ');
    assert.deepEqual((await store.openItems(a)).map((o) => [o.ref, o.amount]), [['invoice:x', 11_000]]);
    await store.updateEntry(a, { ...e, memo: '直した' });
    assert.equal((await store.getEntry(a, e.id))!.memo, '直した');
    assert.equal(await store.getEntry(b, e.id), null);
    assert.equal((await store.monthTotals(a)).length, 2);
    // 税率ごとの消費税の合計が、メモリの置き場（同じ決まりの足し算）と同じになる
    const food = (kind: 'sales' | 'purchase', rate: number, deduct: number) => ({ kind, rate, deduct, verified: true });
    const mixed = [...taxedLine('credit', 'sales', 10_100, food('sales', 1, 0)), ...taxedLine('credit', 'sales', 10_800, food('sales', 8, 0)), ...taxedLine('debit', 'purchase', 5_050, food('purchase', 1, 70)), ...taxedLine('debit', 'purchase', 5_400, food('purchase', 8, 100)), ...line('debit', 'cash', 10_450)];
    assert.ok(await store.addEntry(a, { ...base, date: '2027-04-10', source: 'manual', sourceId: '', lines: mixed }, 'acc'));
    const sorted = (l: { month: string; accountId: string; side: string }[]) => [...l].sort((x, y) => `${x.month}${x.accountId}${x.side}`.localeCompare(`${y.month}${y.accountId}${y.side}`));
    const totals = await store.monthTotals(a);
    assert.deepEqual(sorted(totals), sorted(totalsOf(await store.listEntries(a, { from: '2026-01-01', to: '2027-12-31' }))));
    assert.deepEqual(totals.filter((t) => t.month === '2027-04' && t.accountId !== 'cash').map((t) => t.low).sort((x, y) => x.received8 - y.received8), [{ paid8: 400, paid1: 35, received8: 0, received1: 0 }, { paid8: 0, paid1: 0, received8: 800, received1: 100 }]);
    const period = { month: '2026-11', status: 'closed' as const, closedBy: 'acc', closedAt: new Date().toISOString() };
    assert.equal(await store.closeMonth(a, period, 'ちがう印'), false, '点検の間に変わっていたら締めない');
    assert.equal(await store.closeMonth(a, period, await store.fingerprint(a, '2026-11')), true);
    await assert.rejects(store.updateEntry(a, { ...e, memo: '締めた後' }));
    await assert.rejects(store.voidEntry(a, e.id, new Date().toISOString()));
    await assert.rejects(store.addEntry(a, { ...base, date: '2026-11-20', sourceId: 'y' }, 'system'));
    assert.equal(await store.claimReminder(a, '2026-11'), true);
    assert.equal(await store.claimReminder(a, '2026-11'), false);
    assert.equal(await store.reopenMonth(a, '2026-11'), true);
    // 本物の置き場で、明細から締めまでを通す
    const s = setup({ store, guess: () => ({ account: 'utilities', tax: 'standard', why: '電気代' }) });
    const me = who('acc', b);
    s.docs.push(invoice('a'));
    const bank = ok(await s.service.saveBank(me, { kind: 'bank', name: 'みらい銀行' })).bank;
    const file = { bytes: csv([HEAD, ['2026/11/20', 'カ)アルフア', '', '110000', '610000'], ['2026/11/25', 'デンキ', '11000', '', '599000']]), kind: 'csv' as const, name: 'm.csv' };
    assert.equal(ok(await s.service.importStatement(me, bank.id, file)).added, 2);
    assert.equal(ok(await s.service.importStatement(me, bank.id, file)).added, 0);
    ok(await s.service.saveOpening(me, [{ accountId: bank.accountId, amount: 500000 }, { accountId: 'capital', amount: 500000 }]));
    const power = (await store.listEntries(b, { source: 'bank' })).find((x) => x.decided === 'ai')!;
    assert.equal(ok(await s.service.review(me, [power.id])).count, 1);
    assert.equal((await store.listRules(b)).length, 1);
    assert.deepEqual(ok(await s.service.checks(me)).checks.filter((x) => x.level === 'stop'), []);
    ok(await s.service.close(me, '2026-11'));
    const r = ok(await s.service.results(who('ceo', b), '2026-11')).results.find((x) => x.month === '2026-11')!;
    assert.deepEqual([r.sales, r.sga, r.profit, r.cash, r.receivable, r.closed], [110_000, 11_000, 99_000, 599_000, 0, true]);
    assert.ok('error' in await s.service.voidEntry(me, power.id));
    ok(await s.service.exportFile(me, { format: 'archive' }));
  } finally {
    for (const t of [a, b]) await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
  }
});

test('給与をつなげるのは人事の担当だけ。人数が少ない会社では、合計から個人の額が分かることを先に示す', async () => {
  const s = setup({ hr: true });
  assert.deepEqual(await s.service.roles(who('hr')), { officer: false, viewer: false, admin: false, hr: true, form: 'corporation' });
  for (const id of ['acc', 'ceo', 'boss', 'staff']) assert.ok('error' in await s.service.setPayroll(who(id), { linked: true, confirmed: true }), id);
  const asked = ok(await s.service.setPayroll(who('hr'), { linked: true })) as { confirm: string };
  assert.match(asked.confirm, /合計だけ/);
  assert.match(asked.confirm, /従業員が 2 人/);
  assert.equal(s.settings().accounting.payroll.linked, false, '確かめる前は変わらない');
  assert.deepEqual(await s.service.setPayroll(who('hr'), { linked: true, confirmed: true }), { linked: true });
  assert.equal(s.settings().accounting.payroll.by, 'hr');
  assert.deepEqual(await s.service.setPayroll(who('hr'), { linked: false }), { linked: false });
  assert.equal((await setup({ hr: false }).service.roles(who('hr')))?.hr ?? false, false, '人事・給与を使わない会社では、人事の担当はいない');
});

const entryOf = (date: string, lines: BkEntry['lines'], over: Partial<BkEntry> = {}): BkEntry => ({ id: date, no: 1, date, party: '', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', adjusting: false, voucherId: null, reviewedAt: null, lines, voidedAt: null, createdBy: 'a', createdAt: '', updatedAt: '', ...over });
const pair = (d: string, c: string, n: number) => [...line('debit', d, n), ...line('credit', c, n)];

test('決算書: 貸借対照表の左右・損益・お金の増減が、年度をまたいでも帳簿と合う', () => {
  const entries = [
    entryOf('2026-03-31', [...line('debit', 'cash', 1_000_000), ...line('debit', 'equipment', 300_000), ...line('credit', 'capital', 500_000), ...line('credit', 'retained', 800_000)], { source: 'opening' }),
    entryOf('2026-05-10', pair('receivable', 'sales', 400_000)), entryOf('2026-06-30', pair('cash', 'receivable', 150_000)), entryOf('2026-07-01', pair('purchase', 'payable', 120_000)),
    entryOf('2026-07-15', pair('equipment', 'cash', 200_000)), entryOf('2026-08-01', pair('cash', 'long-loan', 300_000)), entryOf('2027-03-31', pair('depreciation', 'equipment', 90_000), { adjusting: true }),
    entryOf('2027-03-31', pair('corporate-tax', 'corporate-tax-payable', 50_000), { adjusting: true }), entryOf('2027-05-31', pair('corporate-tax-payable', 'cash', 50_000)), entryOf('2027-06-01', pair('retained', 'cash', 30_000)),
  ];
  const books = { accounts: DEFAULT_BK_ACCOUNTS, totals: totalsOf(entries), settings: { taxpayer: 'exempt' as const, taxMethod: null, fiscalStartMonth: 4 } };
  const at = (l: { label: string; amount: number | null }[], name: string) => l.find((x) => x.label === name)?.amount;
  const y = buildStatements(books, '2026-04', '2027-03', new Set(['cash']));
  assert.deepEqual(y.problems, []);
  assert.deepEqual([y.net, at(y.balance.assets, '資産 合計'), at(y.balance.liabilities, '負債と純資産 合計'), at(y.balance.liabilities, '繰越利益剰余金')], [140_000, 1_910_000, 1_910_000, 940_000]);
  assert.deepEqual(['営業活動によるキャッシュフロー', '投資活動によるキャッシュフロー', '財務活動によるキャッシュフロー', '現金及び預金の増減', '終わりの残高'].map((n) => at(y.cashflow, n)), [150_000, -200_000, 300_000, 250_000, 1_250_000]);
  const next = buildStatements(books, '2027-04', '2027-06', new Set(['cash']));
  assert.deepEqual(next.problems, []);
  assert.deepEqual([next.net, at(next.cashflow, '法人税等の支払'), at(next.cashflow, '配当など'), next.equity.at(-1)!.opening, next.equity.at(-1)!.closing], [0, -50_000, -30_000, 940_000, 910_000]);
  for (const m of ['2026-05', '2026-07', '2026-08', '2027-03']) assert.deepEqual(buildStatements(books, m, m, new Set(['cash'])).problems, [], m);
});

test('伝票: 下書きは一覧の科目と読める額だけを使い、帳簿には入らない。決算の仕訳は年度の末日に入る。見るだけの人は入れられない', async () => {
  const s = setup();
  s.data.answer = { date: '2026-11-04', party: '郵便局', memo: '切手', lines: [{ side: 'debit', account: 'communication', amount: '1,680', tax: 'standard' }, { side: 'credit', account: 'cash', amount: 1680, tax: 'none' }, { side: 'credit', account: 'nothing', amount: 5 }], note: '' };
  const { draft } = ok(await s.service.draftSlip(who('acc'), '切手を 1,680 円、現金で買った'));
  assert.deepEqual([draft.date, draft.lines.map((l) => [l.side, l.accountId, l.amount, l.tax])], ['2026-11-04', [['debit', 'communication', 1680, 'standard'], ['credit', 'cash', 1680, 'none']]]);
  assert.match(draft.note, /入れていません/);
  assert.equal((await live(s)).length, 0);
  assert.ok('error' in await s.service.draftSlip(who('ceo'), '切手'));
  assert.match(parseSlip({ lines: [{ side: 'debit', account: 'cash', amount: 100 }] }, DEFAULT_BK_ACCOUNTS).note, /合っていません/);
  ok(await s.service.addEntry(who('acc'), { date: '2026-11-04', party: '郵便局', memo: '切手', lines: draft.lines }));
  const c = ok(await s.service.addEntry(who('acc'), { date: '2026-11-04', adjusting: true, lines: [{ side: 'debit', accountId: 'depreciation', amount: 1000 }, { side: 'credit', accountId: 'equipment', amount: 1000 }] })).entry;
  assert.deepEqual([c.date, c.source, c.adjusting], ['2027-03-31', 'closing', true]);
  assert.ok('error' in await s.service.addEntry(who('acc'), { date: '2026-11-04', lines: [{ side: 'debit', accountId: 'cash', amount: 10 }, { side: 'credit', accountId: 'sales', amount: 11 }] }));
  const st = ok(await s.service.statements(who('ceo'), '2026-04', '2026-11')).statements;
  assert.deepEqual([st.from, st.closed, st.locked, st.net, st.problems], ['2026-11', false, false, -1680, []]);
  assert.ok('error' in await s.service.statements(who('boss'), '2026-11', '2026-11'));
  const pdf = ok(await s.service.exportFile(who('acc'), { format: 'statements', from: '2026-11', to: '2026-11' }));
  assert.equal(new TextDecoder().decode(pdf.bytes.slice(0, 5)), '%PDF-');
});
