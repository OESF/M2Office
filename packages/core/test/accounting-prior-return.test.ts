/**
 * @file 前の年の申告書の読み込みの単体テスト（仕様書 第61.22.4節）。e-Tax のデータの読み戻し（自分たちが作るデータと同じ様式）・AI が写したページの確かめ・
 * 空いている答えだけを埋めること・帳簿へ入れるもの・元に戻すこと・見られる人と担当の境目。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_INCOME_ANSWERS, DEFAULT_TENANT_SETTINGS, bkDefaultAccounts, type BkIncomeAnswers, type TenantSettings } from '@m2office/shared';
import { AccountingService, MemoryAccountingStore, type BkUser, type Repository } from '../src/index.js';
import { buildIncomeXtx } from '../src/accounting/returns/income-xtx.js';
import { readForms, looksXml, parseXml } from '../src/accounting/returns/etax-read.js';
import { applyPrior } from '../src/accounting/returns/prior-apply.js';
import { assetInputs, onlyKind, openingRows } from '../src/accounting/returns/prior-books.js';
import { readPriorXtx } from '../src/accounting/returns/prior-xtx.js';
import { scanPrior } from '../src/accounting/returns/prior-scan.js';
import type { PriorReturn } from '../src/accounting/returns/prior-return.js';
import { caseOf, GIFTS, HOUSING, LOSSES } from './income-xtx-fixture.js';

const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };
const refused = (r: object): string => String((r as { error?: string }).error ?? '');
const bytes = (s: string) => new TextEncoder().encode(s);
/** 2026 年分の様式で作ったデータを、2025 年分として読ませる。 */
const last = (x: string) => bytes(x.replace(/(<NENBUN[^>]*>.*?<gen:yy>)8(<)/s, '$17$2'));
const xmlOf = (...a: Parameters<typeof caseOf>): string => buildIncomeXtx(caseOf(...a));
const prior = (b: Uint8Array, only = false): PriorReturn & { year: number } => ok(readPriorXtx(b, only));

test('XML の読み取り: 形の崩れ・実体の定義・深すぎる入れ子は読まない。文字の置き換えと注釈は扱える', () => {
  const p = (s: string) => parseXml(bytes(s));
  assert.equal(p('<?xml version="1.0"?><a x="1&amp;2"><!-- メモ --><b>1 &lt; &#x32;<![CDATA[<c>]]></b><g:d/></a>')!.kids[0]!.text, '1 < 2<c>');
  assert.deepEqual(p('<a x="1&amp;2"><g:d ID="k"/></a>')!.kids.map((k) => [k.tag, k.attrs['ID']]), [['d', 'k']]);
  for (const bad of ['<a><b></a></b>', '<a>', '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>', '<a/><b/>', '', '<'.repeat(50), `${'<a>'.repeat(80)}${'</a>'.repeat(80)}`]) assert.equal(p(bad), null, bad.slice(0, 30));
  assert.ok(looksXml(bytes('\uFEFF<?xml version="1.0"?>')) && looksXml(bytes('<DATA id="x">')) && !looksXml(bytes('%PDF-1.7')));
  assert.match(refused(readPriorXtx(bytes('<DATA><RSH0010/></DATA>'))), /所得税の確定申告のデータではありません/);
  assert.match(refused(readPriorXtx(bytes('<x/>'))), /e-Tax のデータとして読めません/);
});

test('e-Tax のデータ: 本人・家族・保険・貸借対照表まで、作ったとおりに読み戻す。マイナンバーは残さない', () => {
  const src = xmlOf('blue', true, { gifts: GIFTS });
  const withNumber = src.replace(/<ABH00150[^>]*>[^<]*<\/ABH00150>|<ABH00150\/>/, '<ABH00150>123456789012</ABH00150>').replace('<NOZEISHA_NM ', '<NOZEISHA_BANGO><gen:kojinbango>123456789012</gen:kojinbango></NOZEISHA_BANGO><NOZEISHA_NM ');
  const r = prior(bytes(withNumber));
  assert.ok(!JSON.stringify(r).includes('123456789012'));
  const a = r.answers;
  assert.deepEqual([r.year, r.name, a.birthDate, a.job, a.disability, a.resident, a.otherOffice], [2026, '架空 太一', '1955-01-01', '小売業', 'general', 'salary', true]);
  assert.deepEqual([a.spouse!.name, a.spouse!.disability, a.spouse!.address, a.spouse!.pay], ['架空 春子', 'special', '大阪府架空市 9-9', null]);
  assert.deepEqual([a.relatives!.length, a.social!.length, a.life!.length, a.earthquake!.length, a.small!.map((s) => s.kind), a.payers!.length], [5, 8, 11, 6, ['mutual', 'ideco', 'disabled'], 4], '続きのページの行もまとめる');
  assert.ok([...a.social!, ...a.life!, ...a.small!].every((x) => x.amount === null), '額は引き継がない');
  assert.deepEqual([r.filer.taxOffice, r.filer.postalCode, r.filer.phone], ['01101', '100-0001', '03-1234-5678']);
  assert.deepEqual([r.statement.filing, r.statement.assets!.length, r.statement.assets![0]!.pct, r.statement.balance!.capital], ['blue', 9, 80, 22_966_955]);
  assert.ok(r.check.some((c) => c.includes('架空商会') && c.includes('源泉徴収票')) && r.check.some((c) => c.includes('寄附')));
  const white = prior(bytes(xmlOf('white', false)));
  assert.deepEqual([white.statement.filing, white.statement.balance, white.statement.assets!.length], ['white', null, 1]);
});

test('e-Tax のデータ: 赤字は次の年に引けるものだけ。住宅ローン控除は種類まで戻し、決まらない買い方は空けておく', () => {
  const none = { slips: [], spouse: null, relatives: [], payers: [] };
  assert.deepEqual(prior(bytes(xmlOf('blue', false, { ...none, losses: LOSSES }, -400_000))).answers.losses, [{ year: 2024, amount: 300_000 }, { year: 2025, amount: 200_000 }, { year: 2026, amount: 400_000 }]);
  const h = prior(bytes(xmlOf('blue', false, { housing: HOUSING }))).answers.housing!;
  assert.deepEqual([h.type, h.deal, h.movedIn, h.house.share, h.land!.gift, h.owners[0]!.name], ['energy', null, '2023-04-10', [3, 4], 1_000_000, '架空 春子']);
  assert.deepEqual(h.loans.map((l) => [l.lender, l.original, l.balance]), [['架空銀行 本店', 25_000_000, null]]);
});

test('e-Tax のデータ: 決算書だけを読むときは申告書に触れない。知らない版の様式は読まずに伝える。合計の合わない表は入れない', () => {
  const src = xmlOf('blue', true);
  const only = prior(bytes(src), true);
  assert.deepEqual([only.answers, only.filer, only.statement.assets!.length], [{}, {}, 9]);
  const newer = prior(bytes(src.replace(/<KOA210 ([^>]*)VR="12\.0"/, '<KOA210 $1VR="13.0"')));
  assert.ok(newer.statement.assets === null && newer.skipped.some((s) => s.includes('青色申告決算書: 様式の版が違う')));
  const broken = prior(bytes(src.replace('22686955', '22686950')));
  assert.ok(broken.statement.balance === null && broken.statement.assets && broken.skipped.some((s) => s.startsWith('貸借対照表: 資産を足した額')));
});

const page = (type: string, o: Record<string, unknown>) => ({ type, year: '令和7年分', name: '架空 太一', form: '青色申告決算書', ...o });
const PAGES = [
  page('first', { kana: 'カクウ タイチ', postal: '100-0001', address: '東京都架空区 1', phone: '03-1234-5678', office: '麹町税務署長', birth: '昭和55年5月10日', job: '小売業', shop: '架空商店', incomes: [{ row: '営業等', amount: '9,000,000' }, { row: '不動産', amount: '600,000' }], taxable: '3,570,000', base: '161,000', surtax: '3,381', total: '164,381', due: '154,100', blue: '650,000', life: '40,000', quake: 0, medical: 0, gift: 0, housing: 0 }),
  page('second', { incomes: [{ kind: '営業等', name: '架空出版', address: '東京都架空区 8' }, { kind: '給与', name: '架空商会', address: '' }], social: ['国民年金', '源泉徴収票のとおり', '小規模企業共済'], marks: ['寡婦', '離婚', '障害者'], spouse: null, relatives: [{ name: '架空 次郎', relation: '子', birth: '平成22年4月1日', marks: ['特障', '別居'] }], aparts: [{ name: '架空　次郎', address: '京都府架空市 1' }], workers: [], resident: '自分で納付', otherOffice: false, giftTo: '' }),
  page('insurance', { social: ['国民年金'], policies: [{ kind: 'newGeneral', company: '架空生命' }, { kind: 'x', company: '架空' }] }),
  page('months', { months: Array.from({ length: 12 }, () => ({ sales: '750,000', purchase: '100,000' })), home: 0, misc: '10,000', salesTotal: '9,010,000', purchaseTotal: '1,200,000' }),
  page('assets', { assets: [{ name: 'ノートパソコン', acquired: 'R6.4', cost: '300,000', method: '定額法', life: '4年', pct: '80%', left: '168,750', note: '' }], leftTotal: '168,750' }),
  page('balance', { assets: [{ name: '現金', amount: '500,000' }, { name: '売掛金', amount: '300,000' }], draw: '2,000,000', assetTotal: '2,800,000', debts: [{ name: '借入金', amount: '400,000' }], loan: '100,000', capital: '300,000', before: '2,000,000', debtTotal: '2,800,000' }),
];
const scan = (docs: Record<string, unknown>[], only = false) => scanPrior({ docs, myNumber: false }, 2025, only);

test('写真と PDF: 印から家族と本人のことを決め、合計を確かめて同じ形にする', () => {
  const r = scan(PAGES);
  const a = r.answers;
  assert.deepEqual([a.birthDate, a.widow, a.widowBy, a.disability, r.filer.taxOffice], ['1980-05-10', 'widow', 'divorce', 'general', '01101']);
  assert.deepEqual([a.relatives![0]!.disability, a.relatives![0]!.cohabiting, a.relatives![0]!.address, a.relatives![0]!.birthDate], ['special', false, '京都府架空市 1', '2010-04-01']);
  assert.deepEqual([a.social!.map((s) => s.label), a.small!.map((s) => s.kind), a.life!.map((l) => l.company), a.payers!.map((p) => p.party)], [['国民年金'], ['mutual'], ['架空生命'], ['架空出版']]);
  assert.deepEqual(a.prior, { year: 2025, boxes: { 31: 3_570_000, 44: 161_000, 50: 154_100, 59: 650_000 } });
  assert.deepEqual([r.statement.history!.misc, r.statement.assets![0]!.acquired, r.statement.assets![0]!.pct, r.statement.balance!.capital], [10_000, '2024-04', 80, 400_000]);
  assert.ok(r.check.some((c) => c.includes('不動産の収入')) && r.check.some((c) => c.includes('架空商会')) && !r.check.some((c) => c.includes('営業')));
  assert.deepEqual(r.skipped, []);
});

test('写真と PDF: 種類を題名で答えても、項目を記号の名前でまとめても、印を 1 つの文字で返しても、同じ答えになる', () => {
  const title: Record<string, string> = { first: '所得税及び復興特別所得税の確定申告書 第一表', second: '確定申告書　第二表', insurance: '社会保険料控除等・生命保険料控除の明細', months: '青色申告決算書（一般用） 2ページ ○月別売上（収入）金額及び仕入金額', assets: '青色申告決算書（一般用） 3ページ ○減価償却費の計算', balance: '貸借対照表（資産負債調）' };
  const join = (v: unknown) => (Array.isArray(v) ? v.join(' ') : v);
  const loose = PAGES.map((p): Record<string, unknown> => { const q: Record<string, unknown> = { ...p }; return p.type === 'second' ? { ...q, marks: join(q['marks']), relatives: (q['relatives'] as Record<string, unknown>[]).map((r) => ({ ...r, marks: join(r['marks']) })) } : q; });
  const want = scan(PAGES);
  assert.deepEqual(scan(loose.map((p) => ({ ...p, type: title[String(p['type'])] }))), want);
  assert.deepEqual(scan(loose.map((p) => { const { type, year, name, form, ...rest } = p; return { type: title[String(type)], year, name, form, [String(type)]: Array.isArray(rest[String(type)]) ? rest[String(type)] : rest, ...(Array.isArray(rest[String(type)]) ? rest : {}) }; })), want);
  assert.deepEqual(scan(loose.map((p) => ({ ...p, type: '3ページ' })).slice(3)).statement, scan(PAGES.slice(3)).statement);
  assert.deepEqual(scan(loose.map((p) => ({ ...p, type: title[String(p['type'])] })), true).answers, {}, '決算書だけのときは、題名で返っても申告書のページを捨てる');
  const fourth = scan([page('第四表（二）', { losses: [{ year: '令和5年', amount: 300_000 }, { year: '令和6年', amount: 0 }], ownLoss: '△420,000' }), page('第四表（一）', { losses: [], ownLoss: 0 })]);
  assert.deepEqual(fourth.answers.losses, [{ year: 2023, amount: 300_000 }, { year: 2025, amount: 420_000 }]);
  for (const [mark, want] of [['特障', 'special'], ['特別障害者', 'special'], ['同居特別障害者', 'special'], ['障', 'general'], ['障害者', 'general'], ['別居', 'none']] as const) assert.equal(scan([page('second', { relatives: [{ name: '架空 次郎', relation: '子', marks: [mark] }] })]).answers.relatives![0]!.disability, want, mark);
  const heading = scan([page('insurance', { social: ['社会保険料', '社会保険料', '小規模企業共済等掛金'], policies: [] })]);
  assert.deepEqual([heading.answers.social, heading.answers.small, heading.skipped.length], [[], [], 1], '区分の見出しからは、種類を決めない');
  const named = scan([page('insurance', { social: ['国民年金', '独立行政法人 中小企業基盤整備機構の共済契約の掛金（小規模企業共済）', '個人型年金加入者掛金'], policies: [] })]);
  assert.deepEqual([named.answers.social!.map((x) => x.label), named.answers.small!.map((x) => x.kind)], [['国民年金'], ['mutual', 'ideco']]);
});

test('写真と PDF: 違う年のページ・合わない合計・読めない額は入れない。担当が渡した申告書のページは捨てる', () => {
  assert.match(scan([{ ...PAGES[4]!, year: '令和6年分' }]).skipped.join(), /2024 年分のページです/);
  const bad = scan([{ ...PAGES[0]!, surtax: '9,999' }, { ...PAGES[3]!, salesTotal: '9,000,000' }, { ...PAGES[4]!, leftTotal: '1' }, { ...PAGES[5]!, debtTotal: null }]);
  assert.equal(bad.answers.prior, undefined);
  assert.deepEqual([bad.statement.history, bad.statement.assets, bad.statement.balance, bad.skipped.length], [null, null, null, 4]);
  const only = scan(PAGES, true);
  assert.deepEqual([only.answers, only.filer, only.statement.assets!.length], [{}, {}, 1]);
  assert.match(scan([{ type: 'other', title: '損益計算書' }]).skipped.join(), /見つかりませんでした/);
  // 続きのページごとの合計でも、1 枚目に全部の合計でも読める
  const two = { ...PAGES[4]!, assets: [{ name: '棚', acquired: 'R5.1', cost: 200_000, method: '定額法', life: 8, pct: 100, left: 125_000 }] };
  assert.equal(scan([PAGES[4]!, { ...two, leftTotal: 125_000 }]).statement.assets!.length, 2);
  assert.equal(scan([{ ...PAGES[4]!, leftTotal: 293_750 }, { ...two, leftTotal: null }]).statement.assets!.length, 2);
  const loss = scan([page('fourth', { losses: [{ year: '令和5年', amount: '△300,000' }, { year: '令和6年', amount: 0 }], ownLoss: '△400,000' })]);
  assert.deepEqual(loss.answers.losses, [{ year: 2023, amount: 300_000 }, { year: 2025, amount: 400_000 }]);
});

const CONTEXT = { year: 2026, books: { workers: [{ name: '架空 花子', relation: '妻' }], withheld: [{ party: '架空出版', received: 1, withheld: 1 }] }, filed: false };
const cur = (o: Partial<BkIncomeAnswers> = {}): BkIncomeAnswers => ({ ...structuredClone(DEFAULT_INCOME_ANSWERS), ...o });

test('答えに入れる: 空いているところだけを埋め、もう入っている値と、家族の従業員は変えない', () => {
  const p = scan(PAGES);
  const fresh = applyPrior(cur(), p, CONTEXT);
  assert.deepEqual([fresh.patch.job, fresh.patch.relatives!.length, fresh.patch.payers![0]!.address, fresh.patch.prior!.year], ['小売業', 1, '東京都架空区 8', 2025]);
  assert.deepEqual(Object.keys(fresh.before).sort(), Object.keys(fresh.patch).sort(), '変えた項目の、前の値をすべて返す');
  const kept = applyPrior(cur({ job: '飲食業', social: [{ label: '国民年金', amount: 204_000 }], relatives: [{ ...p.answers.relatives![0]!, name: '架空　次郎', pay: 0 }] }), p, CONTEXT);
  assert.ok(!('job' in kept.patch) && !('social' in kept.patch) && !('relatives' in kept.patch));
  assert.match(kept.read.skipped.join(), /職業: もう入っているので/);
  const wife = applyPrior(cur(), { ...p, answers: { spouse: { ...p.answers.relatives![0]!, name: '架空花子', relation: '配偶者' }, workers: [{ name: '架空花子', birthDate: '1985-01-01', months: 0, amount: null }] } }, CONTEXT);
  assert.deepEqual([wife.patch.spouse, wife.patch.workers], [undefined, [{ name: '架空 花子', birthDate: '1985-01-01', months: 0, amount: null }]]);
  const loss: PriorReturn = { ...p, answers: { losses: [{ year: 2022, amount: 1 }, { year: 2024, amount: 5 }], prior: p.answers.prior! } };
  assert.deepEqual(applyPrior(cur(), loss, CONTEXT).patch.losses, [{ year: 2024, amount: 5 }], '3 年を過ぎた赤字は入れない');
  assert.deepEqual(applyPrior(cur(), loss, { ...CONTEXT, filed: true }).patch, {}, '前の年の申告を残していれば、そちらを使う');
});

test('帳簿の形: 事業主貸と事業主借は元入金に入れ、左右が合う。引き継げない資産は、わけを添えて除く', () => {
  const accounts = bkDefaultAccounts('sole');
  const { rows, check } = openingRows(scan(PAGES).statement.balance!, accounts, []);
  const side = (asset: boolean) => rows.filter((r) => /asset/.test(r.section) === asset).reduce((n, r) => n + r.amount, 0);
  assert.equal(side(true), side(false));
  assert.deepEqual(rows.map((r) => [r.accountId, r.amount]), [['cash', 500_000], ['receivable', 300_000], ['long-loan', 400_000], ['owner-capital', 400_000]]);
  assert.ok(check.some((c) => c.includes('長期借入金')));
  const bank = (banks: string[]) => openingRows({ assets: [{ name: 'その他の預金', amount: 5 }], debts: [], capital: 5 }, [...accounts, { ...accounts.find((a) => a.id === 'cash')!, id: 'b1', name: '普通預金（架空）', role: null }], banks).rows[0]!;
  assert.deepEqual([bank(['b1']).accountId, bank([]).name, bank([]).accountId], ['b1', 'その他の預金', '']);
  const a = { name: 'x', acquired: '2024-04', cost: 300_000, method: '定額法', life: 4, pct: 100, left: 100_000, note: '' };
  const r = assetInputs([a, { ...a, left: 0 }, { ...a, acquired: '2007-03' }, { ...a, method: '旧定率' }, { ...a, method: '' }, { ...a, life: null }, { ...a, name: 'y', method: '', note: '一括償却', life: null }], '2026-01');
  assert.deepEqual(r.rows.map((x) => [x.input['name'], x.input['method'], x.input['businessPct']]), [['x', 'straight', null], ['y', 'lump3', null]]);
  assert.equal(r.skipped.length, 5);
  assert.deepEqual([onlyKind({ assets: [{ name: '現金', amount: 1 }, { name: '工具器具備品', amount: 1 }], debts: [], capital: 2 }), onlyKind({ assets: [{ name: '工具器具備品', amount: 1 }, { name: '車両運搬具', amount: 1 }], debts: [], capital: 2 }), onlyKind(null)], ['equipment', null, null]);
});

const [boss, acc, wife] = ['boss', 'acc', 'wife'].map((userId): BkUser => ({ tenantId: 't1', userId })) as [BkUser, BkUser, BkUser];
async function setup(o: { bossKeeps?: boolean; start?: string } = {}) {
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, businessForm: 'sole', legalName: '架空商店' },
    accounting: { ...DEFAULT_TENANT_SETTINGS.accounting, enabled: true, officerUserIds: o.bossKeeps === false ? ['acc'] : ['acc', 'boss'], startMonth: o.start ?? '2026-01', taxpayer: 'exempt', taxMethod: 'included', sole: { filing: 'blue', family: [] } },
  };
  const users = ['boss', 'acc', 'wife'].map((id) => ({ id, email: `${id}@shop.example`, displayName: id, roles: id === 'boss' ? ['admin'] : ['member'], status: 'active' }));
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, getTenantSettings: async () => settings, saveTenantSettings: async (_t: string, k: keyof TenantSettings, v: unknown) => { settings = { ...settings, [k]: v }; },
    listUserGroupIds: async () => [], createNotification: async () => undefined, appendAudit: async () => undefined, listEnabledExtensions: async () => [],
  } as unknown as Repository;
  const store = new MemoryAccountingStore();
  const ai = { text: '', kinds: '{"kinds":[]}' };
  const service = new AccountingService({
    store, repo, now: () => new Date('2027-02-20T01:00:00Z'), files: { put: async () => undefined, get: async () => null, remove: async () => undefined },
    expenses: { listItems: async () => [] } as never, payroll: { listRuns: async () => [], listSlips: async () => [] } as never, employees: { listEmployees: async () => [] } as never, sales: { listDocs: async () => [], listOrders: async () => [] },
    llmFor: async () => ({ name: 'gemini', complete: async () => ({ text: ai.kinds, tokensUsed: 0 }), extractFromImage: async () => ({ text: ai.text, tokensUsed: 0 }) }) as never,
  });
  await store.saveAccounts('t1', bkDefaultAccounts('sole'));
  ok(await service.income.setOwner(boss, 'boss'));
  return { service, store, ai, sole: () => settings.accounting.sole };
}
const xtx = (b: Uint8Array) => ({ bytes: b, mimeType: '' });

test('確定申告から読み込む: 答え・書く情報・台帳・始めの残高・月ごとの売上に入り、まとめて元に戻せる', async () => {
  const s = await setup();
  const before = ok(await s.service.income.view(boss, 2026));
  const r = ok(await s.service.income.readPrior(boss, 2026, xtx(last(xmlOf('blue', false)))));
  const u = r.read.undo!;
  assert.deepEqual([r.return.answers.job, r.return.answers.prior!.year, r.return.filer.name, u.assets.length, !!u.opening, u.history], ['小売業', 2025, '架空 太一', 1, true, 2025], JSON.stringify(r.read));
  const asset = (await s.store.listAssets('t1'))[0]!;
  assert.deepEqual([asset.openingMonth, asset.openingBook, asset.acquiredOn, asset.businessPct, asset.kind], ['2026-01', 450_000, '2024-04-01', 80, 'equipment']);
  assert.match(r.read.check.join(), /種類が分からず/);
  assert.equal((await s.service.opening(acc) as { rows: { accountId: string; amount: number }[] }).rows.find((x) => x.accountId === 'owner-capital')!.amount, 10_470_999);
  assert.deepEqual([s.sole().history!.sales[0], s.sole().filing], [8_999_000, 'blue']);

  // もう一度読み込んでも、二重に入らない
  const again = ok(await s.service.income.readPrior(boss, 2026, xtx(last(xmlOf('blue', false)))));
  assert.deepEqual([again.read.done, again.read.undo], [[], null]);
  assert.match(again.read.skipped.join(), /固定資産 1 件: もう台帳にある.*始めの残高: もう入っている/);

  const back = ok(await s.service.income.undoPrior(boss, 2026, u));
  assert.deepEqual([back.kept, (await s.store.listAssets('t1')).length, (await s.store.listEntries('t1', { source: 'opening' })).length, s.sole().history ?? null], [[], 0, 0, null]);
  assert.ok('return' in before);
  assert.deepEqual([back.return.answers, back.return.filer], [before.return.answers, before.return.filer]);
});

test('元に戻すとき、読み込んだ後に直した資産と残高は残す。ほかの資産は、この口では消せない', async () => {
  const s = await setup();
  const u = ok(await s.service.income.readPrior(boss, 2026, xtx(last(xmlOf('blue', false))))).read.undo!;
  const mine = ok(await s.service.closing.saveAsset(acc, { name: '自分の棚', kind: 'equipment', acquiredOn: '2026-02-01', cost: 200_000, method: 'straight', legalYears: 8 }));
  ok(await s.service.closing.saveAsset(acc, { id: u.assets[0], note: '店の奥' }));
  ok(await s.service.saveOpening(acc, [{ accountId: 'cash', amount: 100 }, { accountId: 'owner-capital', amount: 100 }]));
  const r = ok(await s.service.income.undoPrior(boss, 2026, { ...u, assets: [...u.assets, mine.asset.id] }));
  assert.equal(r.kept.length, 3);
  assert.equal((await s.store.listAssets('t1')).length, 2);
});

test('違う年・違う人・知らないファイルは入れない。経理の担当でない事業主の決算書は、帳簿に入れずに伝える', async () => {
  const s = await setup({ bossKeeps: false });
  const src = xmlOf('blue', false);
  const read = (who: BkUser, b: Uint8Array) => s.service.income.readPrior(who, 2026, xtx(b));
  assert.match(refused(await read(boss, bytes(src))), /2026 年分の申告です。2025 年分を/);
  assert.match(refused(await read(boss, bytes('こんにちは'))), /e-Tax のデータ（.xtx）か/);
  assert.match(refused(await read(acc, last(src))), /事業主本人と、本人が許した人だけ/);
  assert.match(refused(await s.service.income.undoPrior(wife, 2026, { answers: { job: 'x' } })), /事業主本人と、本人が許した人だけ/);
  const r = ok(await read(boss, last(src)));
  assert.match(r.read.skipped.join(), /経理の担当だけ/);
  assert.deepEqual([(await s.store.listAssets('t1')).length, r.return.answers.job], [0, '小売業']);
  ok(await s.service.income.saveFiler(boss, { name: '別野 花' }));
  assert.match(refused(await read(boss, last(src))), /名前と違うため/);
});

test('経理の担当: 決算書だけを読み、申告書の中身は結果にも出さない。担当でない人は使えない。途中から付けた帳簿の残高には入れない', async () => {
  const s = await setup();
  const { read } = ok(await s.service.prior.read(acc, xtx(last(xmlOf('blue', true)))));
  assert.deepEqual([read.undo!.year, read.undo!.answers, read.undo!.assets.length, !!read.undo!.opening], [null, {}, 9, true]);
  assert.ok(!/寄附|医療|年金|春子/.test(JSON.stringify(read)));
  for (const r of [await s.service.prior.read(wife, xtx(last(xmlOf('blue', true)))), await s.service.prior.undo(wife, read.undo)]) assert.match(refused(r), /担当/);
  assert.deepEqual(ok(await s.service.prior.undo(acc, read.undo)).kept, []);
  const mid = await setup({ start: '2026-07' });
  const m = ok(await mid.service.prior.read(acc, xtx(last(xmlOf('blue', false))))).read;
  assert.match(m.skipped.join(), /始めの残高: 帳簿を年の途中から/);
  assert.deepEqual([m.undo!.assets.length, m.undo!.opening], [1, null]);
  s.ai.text = JSON.stringify({ documents: PAGES, myNumber: true });
  s.ai.kinds = '{"kinds":[{"no":1,"kind":"equipment"}]}';
  const photo = ok(await s.service.prior.read(acc, { bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' })).read;
  assert.ok(photo.undo!.assets.length === 1 && photo.undo!.opening && !/種類が分からず/.test(photo.check.join()) && /マイナンバーが写っていました/.test(photo.check.join()));
});

test('様式の表に無い欄と、くり返しの入れ子を、書くときと同じ表で読む', () => {
  const x = parseXml(bytes('<C><K VR="2.0"><L><N>a</N><Z>9</Z></L><L><N>b</N></L></K><K VR="1.0"><L><N>c</N></L></K><K VR="0.9"/></C>'))!;
  const r = readForms('K*pages/2.0 ( L*.rows ( N=.name ) )', x, { K: 1 });
  assert.deepEqual([r.many['pages']!.map((p) => p.many['rows']!.map((i) => i.one['name']!.text)), r.refused], [[['a', 'b'], ['c']], ['K']]);
});
