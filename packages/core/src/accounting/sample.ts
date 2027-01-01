/**
 * @file 見本の帳簿（架空の会社の帳簿）を作る（仕様書 第58.29節、ADR-0192）。
 *
 * 帳簿の数字・点検・決算・申告・見込みは、どれも**本物の会計の処理**（`AccountingService`）が計算する。置き場はメモリーの中だけで、
 * AI も呼ばない（AI の答えの代わりは、この中に決めて書いてある）。できた帳簿は `sample-store.ts` がデータベースに写す。
 *
 * 使う所は 3 つ: 体験版の会社（最初のログインのとき）・開発の環境のコマンド（`npm run sample:books`）・マニュアルの図。
 * **利用者の画面からは入れられない・消せない。** デバッグとサポートのためだけのもの。
 */

import {
  BK_SAMPLE_SOURCE, BK_SAMPLE_VERSION, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, HR_COMPARTMENT, bkMonthEnd, bkShiftMonth,
  type AccountingSettings, type BkBankAccount, type BkClosingView, type BkEntry, type BkSampleScene, type TenantSettings,
} from '@m2office/shared';
import type { PageFetcher } from '../competitors/fetcher.js';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import type { Repository } from '../repository/types.js';
import { AccountingService, type BkUser } from './service.js';
import { MemoryAccountingStore, type MemoryBooks } from './store.js';

/** 見本の会社の言葉。金額と日付は、どの会社でも同じ。 */
export interface SampleProfile {
  company: string;
  kana: string;
  business: string;
  industry: string;
  /** 請求書を出す相手 */
  customer: { party: string; memo: string; match: RegExp; item: string };
  /** 売上の入金がある相手 */
  sales: { party: string; memo: string; match: RegExp; why: string };
  supplier: { party: string; memo: string; match: RegExp; why: string };
  /** 固定資産にする買い物 */
  machine: { party: string; memo: string; name: string };
}

/** 体験版と、コマンドで使う会社。会社情報・名刺・見積の見本（`demo/sample.ts`）と合わせる。 */
export const SAMPLE_PARTS: SampleProfile = {
  company: '見本精工株式会社', kana: 'ミホンセイコウ', business: '精密部品の製造と販売', industry: '21',
  customer: { party: '株式会社見本商事', memo: 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝｼﾖｳｼﾞ', match: /ミホンシヨウジ/, item: '精密ベアリング A-100' },
  sales: { party: '見本テック合同会社', memo: 'ﾌﾘｺﾐ ﾐﾎﾝﾃﾂｸ(ﾄﾞ', match: /ミホンテツク/, why: '部品を納めている相手の入金' },
  supplier: { party: '見本金属株式会社', memo: 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝｷﾝｿﾞｸ', match: /ミホンキンゾク/, why: '材料の仕入れ先' },
  machine: { party: '見本システム', memo: 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝｼｽﾃﾑ', name: '検査用のパソコン' },
};

/** マニュアルの図で使う会社（文具と雑貨の店）。 */
export const SAMPLE_SHOP: SampleProfile = {
  company: '見本商事株式会社', kana: 'ミホンショウジ', business: '文具と雑貨の小売', industry: '49',
  customer: { party: '見本家具株式会社', memo: 'ﾌﾘｺﾐ ﾐﾎﾝｶｸﾞ(ｶ', match: /ミホンカグ/, item: '事務用品のまとめ買い' },
  sales: { party: '見本ペイ', memo: 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝﾍﾟｲ', match: /ミホンペイ/, why: '店のキャッシュレス決済の売上' },
  supplier: { party: '見本文具卸', memo: 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝﾌﾞﾝｸﾞｵﾛｼ', match: /ブングオロシ/, why: '文具の仕入れ先' },
  machine: { party: '見本レジシステム', memo: 'ﾌﾘｺﾐ ｶ)ﾐﾎﾝﾚｼﾞｼｽﾃﾑ', name: 'レジの機械' },
};

/** 明細の 1 行（日・摘要・出金・入金）。 */
type Row = [day: number, text: string, pay: number | '', got: number | ''];

/** 明細の摘要から、AI の代わりに付ける科目。どれにも当てはまらなければ「分からない」（半角のカナは、会計が全角に直してから渡す）。 */
const guessesOf = (p: SampleProfile): [RegExp, Record<string, unknown>][] => [
  [/見本文具/, { account: 'supplies', tax: 'standard', party: '見本文具 駅前店', why: '文具の店での買い物' }],
  [/見本交通/, { account: 'travel', tax: 'standard', party: '見本交通', why: '電車とバスの回数券' }],
  [p.customer.match, { account: 'sales', tax: 'standard', party: p.customer.party, match: 0, why: '請求した相手の入金' }],
  [p.sales.match, { account: 'sales', tax: 'standard', party: p.sales.party, why: p.sales.why }],
  [p.supplier.match, { account: 'purchase', tax: 'standard', party: p.supplier.party, why: p.supplier.why }],
  [/フドウサン/, { account: 'rent', tax: 'standard', party: '見本不動産', why: '毎月同じ額の、店の家賃' }],
  [/デンキ/, { account: 'utilities', tax: 'standard', party: '見本電気', why: '電気代' }],
  [/ツウシン/, { account: 'communication', tax: 'standard', party: '見本通信', why: '電話とインターネット' }],
  [/ヤクイン/, { account: 'officer-pay', tax: 'none', party: '', why: '役員の報酬の振込' }],
  [/キユウヨ/, { account: 'salary', tax: 'none', party: '', why: '従業員の給与の振込' }],
  [/ネンキン/, { account: 'welfare', tax: 'none', party: '年金事務所', why: '社会保険料' }],
  [/ウンユ/, { account: 'shipping', tax: 'standard', party: '見本運輸', why: '荷物を送った代金' }],
  [/テスウリヨウ/, { account: 'fee', tax: 'standard', party: '', why: '振込の手数料' }],
  [/コウコク/, { account: 'advertising', tax: 'standard', party: '見本広告', why: 'ちらしと広告の代金' }],
  [/ホケン/, { account: 'insurance', tax: 'none', party: '見本損保', why: '店の火災保険' }],
];

/** 売上の入金の、月（1 月から 12 月）ごとの額。仕入れはこの 42%。 */
const SALES = [2_530_000, 2_640_000, 3_410_000, 2_640_000, 2_750_000, 2_530_000, 2_860_000, 2_420_000, 2_750_000, 2_970_000, 3_190_000, 3_850_000];
const LOAN: Row = [27, 'ﾕｳｼﾍﾝｻｲ', 53_000, ''];

/** 1 か月分の銀行の明細。 */
function bankRows(p: SampleProfile, month: string, extra: Row[] = []): Row[] {
  const m = Number(month.slice(5));
  const sales = SALES[m - 1]!;
  const first = Math.round(sales * 0.55);
  const rows: Row[] = [
    [5, p.customer.memo, '', 330_000], [10, p.sales.memo, '', first], [10, p.supplier.memo, Math.round((sales * 0.42) / 1000) * 1000, ''],
    [15, 'ｺｳｻﾞﾌﾘｶｴ ﾐﾎﾝﾃﾞﾝｷ', 21_000 + m * 350, ''], [20, 'ｺｳｻﾞﾌﾘｶｴ ﾐﾎﾝﾂｳｼﾝ', 16_500, ''], [25, p.sales.memo, '', sales - first],
    [25, 'ﾔｸｲﾝﾎｳｼﾕｳ', 400_000, ''], [25, 'ｷﾕｳﾖﾌﾘｺﾐ', 480_000, ''], [26, 'ﾐﾎﾝｳﾝﾕ(ｶ', 38_500, ''], [27, 'ﾌﾘｺﾐ ﾐﾎﾝﾌﾄﾞｳｻﾝ(ｶ', 165_000, ''], [28, 'ﾌﾘｺﾐﾃｽｳﾘﾖｳ', 1_320, ''], [28, 'ﾈﾝｷﾝｼﾞﾑｼﾖ', 134_000, ''],
    ...extra,
  ];
  return rows.sort((a, b) => a[0] - b[0]);
}

const dayIn = (month: string, day: number): string => `${month}-${String(Math.min(day, Number(bkMonthEnd(month).slice(8)))).padStart(2, '0')}`;
const slash = (month: string, day: number): string => dayIn(month, day).replaceAll('-', '/');
const csv = (rows: (string | number)[][]): Uint8Array => new TextEncoder().encode(rows.map((r) => r.join(',')).join('\r\n'));
const BANK_HEAD = ['日付', '摘要', 'お支払金額', 'お預り金額', '差引残高'];
const CARD_HEAD = ['利用日', '利用店名', '利用金額'];
const CARD_ROWS: [number, string, number][] = [[8, '見本文具 駅前店', 4_180], [21, '見本交通 回数券', 12_800], [30, '見本文具 駅前店', 2_640]];
const OPENING_BANK = 4_850_000;
/** 始めの残高（口座の科目は、口座を作ってから決まるので別に入れる）。 */
const OPENING: [string, number][] = [
  ['cash', 120_000], ['receivable', 330_000], ['inventory', 1_450_000], ['vehicle', 860_000], ['deposit', 600_000], ['corporate-tax-payable', 310_000],
  ['consumption-tax-payable', 420_000], ['long-loan', 1_800_000], ['capital', 3_000_000], ['retained', 2_680_000],
];

/** 場面ごとの、年度の始まりが今月の何か月前か。 */
const YEAR_START = { start: 1, mid: 8, 'year-end': 12, return: 13 } as const satisfies Record<BkSampleScene, number>;

/** 見本を作る条件。 */
export interface SampleOptions {
  /** `fresh` は付け始める前（マニュアルの図だけで使う） */
  scene: BkSampleScene | 'fresh';
  /** この日に入れたことにする（`YYYY-MM-DD`）。同じ日なら、いつ作っても同じ帳簿になる */
  today: string;
  userId?: string;
  profile?: SampleProfile;
  /** 年度の始まりの月を、場面の決まりと変えるとき */
  startMonth?: string;
  /** 会計の担当と帳簿を見られる人（マニュアルの図で使う。既定は `userId` の 1 人） */
  users?: { id: string; displayName: string; email: string; roles: string[]; status: string }[];
  viewerUserIds?: string[];
  pages?: PageFetcher;
}

/** 作った見本。 */
export interface SampleCompany {
  service: AccountingService;
  store: MemoryAccountingStore;
  clock: { now: string };
  /** AI の答えの代わり（`answers` は、頼みの文の一部 → 答え）。 */
  ai: { image: unknown; answers: [string, unknown][] };
  me: BkUser;
  bank: BkBankAccount | null;
  settings: () => TenantSettings;
  /** 出した請求書。場面に足すときは、ここに入れてから取り込み直す */
  docs: object[];
  books: () => MemoryBooks;
  /** 決算か申告の答えのうち、会計が止めたもの（様式がまだ無い年度など） */
  stopped: string[];
}

const TENANT = 'sample';
const ok = <T extends object>(r: T | { error: string }): T => { if ('error' in r) throw new Error(`見本の帳簿を作れませんでした: ${String(r.error)}`); return r; };

/** 固定資産の候補から、台帳に入れる中身を作る。 */
function sampleAsset(view: BkClosingView, name: string): Record<string, unknown> | null {
  const c = view.candidates.find((x) => x.accountId === 'equipment');
  const life = view.lives.find((l) => l.kind === 'equipment' && /電子計算機|パソコン/.test(l.label)) ?? view.lives.find((l) => l.kind === 'equipment');
  return c && life ? { entryId: c.entryId, bookedAccountId: c.accountId, accountId: 'equipment', name, kind: 'equipment', acquiredOn: c.date, serviceOn: c.date, cost: c.cost, lifeCode: life.code } : null;
}

/** 見本の会社の設定。 */
function sampleAccounting(o: SampleOptions, userId: string, startMonth: string): AccountingSettings {
  return {
    ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: [userId], viewerUserIds: o.viewerUserIds ?? [], startMonth: o.scene === 'fresh' ? null : startMonth,
    taxpayer: 'taxable', taxRule: 'general', taxMethod: 'excluded',
  };
}

/**
 * 見本の会社の帳簿を、メモリーの中に作る。
 *
 * @remarks 危険度: read（データベースにも外にも触れない）。1 回 0.1 秒ほど
 */
export async function buildSampleCompany(o: SampleOptions): Promise<SampleCompany> {
  const p = o.profile ?? SAMPLE_PARTS;
  const userId = o.userId ?? 'sample-user';
  const me: BkUser = { tenantId: TENANT, userId };
  const scene = o.scene === 'fresh' ? 'start' : o.scene;
  const start = o.startMonth ?? bkShiftMonth(o.today.slice(0, 7), -YEAR_START[scene]);
  /** 年度の始まりから n 番目の月（0 が始めの月）。 */
  const at = (n: number): string => bkShiftMonth(start, n);
  const YEAR = at(11);
  const now = `${o.today}T01:00:00Z`;
  const today = Number(o.today.slice(8));
  const clock = { now: scene === 'start' ? now : `${start}-01T01:00:00Z` };
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: p.company, shortName: p.company.replace('株式会社', ''), fiscalYearStartMonth: Number(start.slice(5)) },
    accounting: sampleAccounting(o, userId, start),
  };
  const users = o.users ?? [{ id: userId, displayName: '見本 太郎', email: 'mihon@customer.example', roles: ['admin'], status: 'active' }];
  const docs: object[] = [];
  const files = new Map<string, Uint8Array>();
  const ai: SampleCompany['ai'] = { image: {}, answers: [] };
  const stopped: string[] = [];
  const guesses = guessesOf(p);

  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings, saveTenantSettings: async (_t: string, k: keyof TenantSettings, v: never) => { settings = { ...settings, [k]: v }; },
    listUserGroupIds: async () => [], searchKnowledge: async () => ({ hits: [], rewrites: [] }), getUserSettings: async () => DEFAULT_USER_SETTINGS, createNotification: async () => undefined, appendAudit: async () => undefined,
    listUserCompartments: async (_t: string, id: string) => (id === userId ? [HR_COMPARTMENT] : []), listCompartments: async () => [], isCompartmentMember: async (_t: string, _c: string, id: string) => id === userId,
  } as unknown as Repository;
  const complete = async ({ messages }: { messages: { content: string }[] }) => {
    const text = messages[0]!.content;
    if (text.includes('経理の担当です')) {
      const rows = text.split('\n').filter((l) => l.startsWith('{"n"')).map((l) => JSON.parse(l) as { n: number; text: string });
      return { text: JSON.stringify({ rows: rows.map((r) => ({ n: r.n, ...(guesses.find(([re]) => re.test(r.text))?.[1] ?? { account: null, why: '' }) })) }), tokensUsed: 1 };
    }
    const hit = ai.answers.find(([part]) => text.includes(part));
    if (!hit) throw new Error(`見本の AI の答えがありません: ${text.slice(0, 120)}`);
    return { text: JSON.stringify(typeof hit[1] === 'function' ? (hit[1] as (t: string) => unknown)(text) : hit[1]), tokensUsed: 1 };
  };
  const llm = { name: 'sample', complete, extractFromImage: async () => ({ text: JSON.stringify(ai.image), tokensUsed: 1 }) } as unknown as LlmProvider;
  // 見本を作る間の注意は、見本の誤りなので隠さない
  const logger = { info() {}, debug() {}, warn: (m: string, d?: { err?: unknown }) => console.warn(m, d?.err ?? ''), error: (m: string, d?: { err?: unknown }) => console.error(m, d?.err ?? ''), child() { return this; } } as unknown as Logger;
  const store = new MemoryAccountingStore();
  const service = new AccountingService({
    store, repo, now: () => new Date(clock.now), logger,
    files: { put: async (t: string, k: string, b: Uint8Array) => { files.set(`${t}/${k}`, b); }, get: async (t: string, k: string) => files.get(`${t}/${k}`) ?? null, remove: async () => undefined } as never,
    expenses: { listItems: async () => [] }, payroll: { listRuns: async () => [], listSlips: async () => [] },
    employees: { listEmployees: async () => [{ id: 'e0', category: 'officer', status: 'active' }, ...['e1', 'e2', 'e3'].map((id) => ({ id, category: 'regular', status: 'active' }))] as never },
    sales: { listDocs: async () => docs as never, listOrders: async () => [] }, llmFor: async () => llm, taxPagesFor: () => o.pages ?? null,
  });
  const out: SampleCompany = { service, store, clock, ai, me, bank: null, settings: () => settings, docs, books: () => store.dump(TENANT), stopped };
  if (o.scene === 'fresh') return out;

  // ---- 始めの残高と口座 ---------------------------------------------------------------------------
  const bank = ok(await service.saveBank(me, { kind: 'bank', name: '見本銀行 駅前支店', last4: '1234' })).bank;
  const card = ok(await service.saveBank(me, { kind: 'card', name: '見本カード', last4: '5678' })).bank;
  out.bank = bank;
  let balance = OPENING_BANK;
  ok(await service.saveOpening(me, [[bank.accountId, balance] as const, ...OPENING].map(([accountId, amount]) => ({ accountId, amount }))));
  let n = 0;
  const invoice = (issuedOn: string, dueOn: string) => {
    const base = 300_000;
    const at0 = `${issuedOn}T00:00:00Z`;
    docs.push({
      id: `${BK_SAMPLE_SOURCE}invoice-${n}`, kind: 'invoice', status: 'issued', number: `S-${start.slice(0, 4)}-${String(n).padStart(3, '0')}`, version: 1, superseded: false, issuedOn, dueOn, subject: '',
      party: { name: p.customer.party, department: '', person: '', address: '東京都中央区見本 1-2-3', phone: '', email: '' }, items: [{ name: p.customer.item, quantity: 1, unit: '式', unitPrice: base, taxRate: 10 }],
      taxLines: [{ rate: 10, base, tax: base / 10 }], subtotal: base, total: base * 1.1, deliveryIds: [], invoiceId: null, orderId: null, stockMoves: [], createdAt: at0, updatedAt: at0,
    });
    n += 1;
  };
  invoice(bkMonthEnd(at(-1)), dayIn(start, 5));
  ok(await service.closing.answer(me, YEAR, { capital: 3_000_000, employees: 3 }));
  const car = `${at(-24)}-10`;
  ok(await service.closing.saveAsset(me, { name: '配達の車', kind: 'vehicle', accountId: 'vehicle', acquiredOn: car, serviceOn: car, cost: 1_290_000, method: 'straight', legalYears: 6, lifeYears: 6, openingMonth: start, openingBook: 860_000 }));
  if (scene === 'start') return out;

  // ---- 月ごとの明細・請求書・締め -------------------------------------------------------------------
  const bankFile = async (m: string, rows: Row[], name: string) => {
    if (rows.length === 0) return;
    const list = rows.map(([d, text, pay, got]) => { balance += (got || 0) - (pay || 0); return [slash(m, d), text, pay, got, balance]; });
    ok(await service.importStatement(me, bank.id, { bytes: csv([BANK_HEAD, ...list]), kind: 'csv', name: `見本銀行_${name}.csv` }));
  };
  /** 1 か月分の請求書・明細・カードの明細を入れる。 */
  const month = async (m: string, { upTo = 31, extra = [], cards = [] }: { upTo?: number; extra?: Row[]; cards?: typeof CARD_ROWS } = {}) => {
    if (upTo >= 25) invoice(`${m}-25`, dayIn(bkShiftMonth(m, 1), 5));
    await bankFile(m, bankRows(p, m, extra).filter(([d]) => d <= upTo), m);
    if (cards.length > 0) ok(await service.importStatement(me, card.id, { bytes: csv([CARD_HEAD, ...cards.map(([d, text, pay]) => [slash(m, d), text, pay])]), kind: 'csv', name: `見本カード_${m}.csv` }));
  };
  /** 分からなかった行の、人が決める科目。 */
  const pick = (e: BkEntry): Record<string, unknown> => (/システム/.test(e.memo) ? { accountId: 'equipment', party: p.machine.party, qualified: true }
    : /ホウジンゼイ/.test(e.memo) ? { accountId: 'corporate-tax-payable', tax: 'none' } : /シヨウヒゼイ/.test(e.memo) ? { accountId: 'consumption-tax-payable', tax: 'none' }
      : /ヘンサイ/.test(e.memo) ? { lines: [{ side: 'debit', accountId: 'long-loan', amount: 50_000 }, { side: 'debit', accountId: 'interest-expense', amount: 3_000, tax: 'exempt' }, { side: 'credit', accountId: bank.accountId, amount: 53_000 }] }
        : { accountId: 'benefits', party: '田中 健一', qualified: true });
  /** 残った確認待ちを片付けて、その月を締める。 */
  const settle = async (m: string) => {
    const list = (await store.listEntries(TENANT, { to: bkMonthEnd(m), asc: true })).filter((e) => !e.reviewedAt && e.source !== 'opening');
    for (const e of list) {
      if (e.decided === 'unknown') ok(await service.update(me, e.id, pick(e)));
      // 初めの月に、仕入れと費用の相手の登録番号を確かめておく（次の月から同じ相手に使う）
      const buy = e.decided === 'ai' && e.lines.find((l) => l.tax.kind === 'purchase');
      if (buy) ok(await service.update(me, e.id, { accountId: buy.accountId, party: e.party, tax: 'standard', qualified: true }));
    }
    ok(await service.review(me, list.map((e) => e.id)));
  };
  const dinner = async (m: string) => {
    ok(await service.addEntry(me, { date: `${m}-18`, accountId: 'entertainment', amount: 12_000 + Number(m.slice(5)) * 500, tax: 'standard', party: '居酒屋 みほん', memo: '取引先との食事', qualified: true }));
  };
  const close = async (m: string) => { ok(await service.close(me, m)); };
  for (let i = 0; i <= 6; i++) {
    clock.now = `${at(i + 1)}-06T01:00:00Z`;
    const extra: Row[] = [LOAN, ...(i === 1 ? [[29, 'ｺｸｾﾞｲ ﾎｳｼﾞﾝｾﾞｲ', 310_000, ''], [29, 'ｺｸｾﾞｲ ｼﾖｳﾋｾﾞｲ', 420_000, '']] as Row[] : []), ...(i === 5 ? [[12, 'ﾌﾘｺﾐ ﾐﾎﾝｺｳｺｸ(ｶ', 165_000, '']] as Row[] : [])];
    await month(at(i), { extra });
    await dinner(at(i));
    await settle(at(i));
    await close(at(i));
  }
  // 8 番目の月は、確認待ちを残しておく。文具の買い物は、AI が科目を決められたものにする
  const partial = scene === 'mid' ? today - 1 : 9;
  clock.now = scene === 'mid' ? now : `${at(8)}-10T01:00:00Z`;
  await month(at(7), { extra: [LOAN, [9, p.machine.memo, 385_000, ''], [17, 'ﾌﾘｺﾐ ﾀﾅｶ ｹﾝｲﾁ', 33_000, ''], [19, 'ﾌﾘｺﾐ ﾐﾎﾝｺｳｺｸ(ｶ', 66_000, '']], cards: CARD_ROWS });
  await month(at(8), { upTo: partial });
  ok(await service.deadlines.mark(me, { key: 'corporate', action: 'prior', value: 180_000 }));
  ok(await service.deadlines.mark(me, { key: 'consumption', action: 'prior', value: 327_600 }));
  if (scene === 'mid') return out;

  await settle(at(7));
  for (let i = 7; i <= 11; i++) {
    clock.now = `${at(i + 1)}-12T01:00:00Z`;
    if (i > 8) await month(at(i), { extra: [LOAN, ...(i === 10 ? [[12, 'ﾌﾘｺﾐ ﾐﾎﾝｿﾝﾎﾟ ﾎｹﾝﾘﾖｳ', 132_000, '']] as Row[] : [])] });
    if (i === 8) {
      invoice(`${at(8)}-25`, `${at(9)}-05`);
      await bankFile(at(8), bankRows(p, at(8), [LOAN]).filter(([d]) => d > partial), `${at(8)}_2`);
    }
    await dinner(at(i));
    await settle(at(i));
    await close(at(i));
  }
  // 年度の後に払った最後の月の電気代が、「まだ払っていない費用」の候補になる
  clock.now = scene === 'year-end' ? now : `${at(12)}-20T01:00:00Z`;
  await month(at(12), { upTo: scene === 'year-end' ? Math.min(15, today - 1) : 15 });
  if (scene === 'year-end') return out;

  // ---- 決算と申告の答え ----------------------------------------------------------------------------
  const { closing, corporate, returns } = service;
  const act = async (kind: Parameters<typeof closing.act>[2], action: Parameters<typeof closing.act>[3] = 'post') => { ok(await closing.act(me, YEAR, kind, action)); };
  const first = ok(await closing.view(me, YEAR)).closing;
  const asset = sampleAsset(first, p.machine.name);
  if (asset) ok(await closing.saveAsset(me, { ...asset, method: 'special' }));
  ok(await closing.answer(me, YEAR, { notAssets: first.candidates.filter((x) => x.accountId === 'advertising').map((x) => x.entryId) }));
  await act('assets');
  ok(await closing.answer(me, YEAR, { inventory: 1_620_000 }));
  await act('inventory');
  const power = first.accrualRows.filter((r) => r.accountId === 'utilities').slice(0, 1);
  const cover = first.prepaidRows.filter((r) => r.accountId === 'insurance').slice(0, 1);
  ok(await closing.answer(me, YEAR, {
    accruals: power.map((r) => ({ entryId: r.entryId, accountId: r.accountId, amount: r.amount })), prepaids: cover.map((r) => ({ entryId: r.entryId, accountId: r.accountId, from: at(10), to: at(21) })), businessTaxPaid: 40_000,
  }));
  await act('accruals'); await act('prepaids'); await act('bad-debts', 'none'); await act('officer', 'confirm'); await act('entertainment', 'confirm'); await act('consumption');
  clock.now = now;
  const home = '東京都千代田区見本 4-5-6';
  // 申告書の様式がまだ無い年度では、会計がふだんと同じように止める。止まったわけを残し、帳簿はそのまま使う
  const soft = async (fn: () => Promise<object>) => { const r = await fn(); if ('error' in r) stopped.push(String(r.error)); };
  await soft(() => returns.saveFiler(me, {
    taxOffice: '01101', etaxId: '1234567890123456', corporateNumber: '1234567890123', name: p.company, nameKana: p.kana, postalCode: '100-0001', address: '東京都千代田区見本 1-2-3', phone: '03-0000-0000', representative: '見本　太郎',
    refund: { kind: 'bank', bank: '見本', bankKind: 1, branch: '駅前', branchKind: 2, deposit: 1, number: '1234567', symbol: '' },
  }));
  await soft(() => corporate.answer(me, YEAR, {
    blue: true, checked: true, business: p.business, industry: p.industry, representativeAddress: home, decidedOn: `${at(13)}-20`, totalShares: 60, shareholders: [{ name: '見本 太郎', address: home, group: 1, relation: '01', shares: 60 }],
    opening: { unpaid: { corporate: 180_000, prefecture: 30_000, city: 60_000, business: 40_000 }, refund: { corporate: 0, prefecture: 0, city: 0, business: 0 }, incomeTaxRefund: 0, items: [] }, overview: { checked: true },
  }));
  await soft(() => closing.act(me, YEAR, 'corporate', 'post'));
  await soft(() => returns.answer(me, YEAR, { baseSales: 31_500_000, checked: true }));
  return out;
}

/**
 * 「始めたところ」の会社で読み込む、見本の明細のファイル（前の月の銀行とカードの明細）。
 *
 * @returns ファイルの名前と中身（UTF-8 の CSV）
 */
export function sampleFiles(today: string, p: SampleProfile = SAMPLE_PARTS): { name: string; bytes: Uint8Array }[] {
  const m = bkShiftMonth(today.slice(0, 7), -YEAR_START.start);
  let balance = OPENING_BANK;
  const rows = bankRows(p, m, [LOAN]).map(([d, text, pay, got]) => { balance += (got || 0) - (pay || 0); return [slash(m, d), text, pay, got, balance]; });
  return [
    { name: `見本銀行_${m}.csv`, bytes: csv([BANK_HEAD, ...rows]) },
    { name: `見本カード_${m}.csv`, bytes: csv([CARD_HEAD, ...CARD_ROWS.map(([d, text, pay]) => [slash(m, d), text, pay])]) },
  ];
}

/** 見本を入れる条件（体験版と、開発の環境のコマンドで使う）。 */
export interface SampleBooksPlan { scene: BkSampleScene; today: string; userId: string }

/**
 * データベースに写す見本を作る。
 *
 * @returns 帳簿と、会社の設定に入れる値（会計の設定・年度の始まりの月）
 */
export async function buildSampleBooks(plan: SampleBooksPlan): Promise<{ version: number; books: MemoryBooks; accounting: AccountingSettings; fiscalYearStartMonth: number; stopped: string[] }> {
  const c = await buildSampleCompany(plan);
  const s = c.settings();
  return { version: BK_SAMPLE_VERSION, books: c.books(), accounting: s.accounting, fiscalYearStartMonth: s.company.fiscalYearStartMonth, stopped: c.stopped };
}
