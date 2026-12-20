/**
 * @file 会計の「科目の一覧の読み込み」（仕様書 第58.24節）の単体テスト。形の違う一覧の読み取り、似た科目を 2 つ作らないこと、会社だけの名前でも決算と申告が変わらないこと、元に戻すことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { BK_SECTION_LABELS, DEFAULT_BK_ACCOUNTS, bkNamed, type BkAccount, type BkAccountItem, type BkListRow } from '@m2office/shared';
import { accountKey, applyPlan, bkByName, detectAccountLayout, planAccounts, readAccountList, sectionOf, taxOf, unknownRows, type KinGuess } from '../src/accounting/account-import.js';
import { parseCsv } from '../src/files/sheet.js';
import { PostgresAccountingStore, type LlmProvider } from '../src/index.js';
import { ANSWERS, FILER, TO, company, ok } from './accounting-company.js';

const utf8 = (s: string) => new TextEncoder().encode(s);
const row = (name: string, section: BkListRow['section'] = 'sga', over: Partial<BkListRow> = {}): BkListRow => ({ name, section, tax: null, active: true, ...over });
const std = (id: string) => DEFAULT_BK_ACCOUNTS.find((a) => a.id === id)!;
const NONE_USED = new Set<string>();

/** 列の名前を公式の案内で確かめた形（マネーフォワード クラウド会計）に似せたもの。 */
const MF = `帳票,分類,決算書科目,勘定科目,補助科目,税区分,検索キー,使用,並び順
貸借対照表,現金及び預金,現金及び預金,現金,,対象外,GENKIN,1,1
貸借対照表,現金及び預金,現金及び預金,普通預金,,対象外,FUTSU,1,2
貸借対照表,現金及び預金,現金及び預金,普通預金,青空銀行,対象外,,1,
貸借対照表,現金及び預金,現金及び預金,普通預金,若葉銀行,対象外,,1,
貸借対照表,売上債権,売掛金,売掛金,,対象外,,1,3
貸借対照表,有形固定資産,工具器具備品,"工具、器具及び備品",,課税仕入 10%,,1,4
貸借対照表,流動負債,未払法人税等,未払法人税等,,対象外,,1,5
損益計算書,売上高,売上高,売上高,,課税売上 10%,,1,6
損益計算書,販売費及び一般管理費,給与手当,給与手当,,対象外,,1,7
損益計算書,販売費及び一般管理費,旅費交通費,国内出張費,,課税仕入 10%,,1,8
損益計算書,販売費及び一般管理費,旅費交通費,海外出張費,,対象外,,1,9
損益計算書,販売費及び一般管理費,接待交際費,接待交際費,,課税仕入 10%,,1,10
損益計算書,販売費及び一般管理費,新聞図書費,新聞図書費,,課税仕入 (軽)8%,,0,11
損益計算書,特別損失,固定資産売却損,固定資産売却損,,対象外,,1,12
`;

test('一覧の読み取り: 見出しから列を見つけ、補助科目はまとめて数え、使わない印と消費税を読む', () => {
  const rows = parseCsv(MF);
  const l = detectAccountLayout(rows);
  assert.ok(l && l !== 'trial');
  const f = readAccountList(rows, l);
  assert.deepEqual([f.kind, f.bad, f.subs, f.rows.length], ['list', 0, 2, 12]);
  const by = new Map(f.rows.map((r) => [r.name, r]));
  assert.deepEqual(by.get('工具、器具及び備品'), { name: '工具、器具及び備品', section: 'fixed-asset', tax: 'standard', active: true });
  assert.deepEqual([by.get('未払法人税等')!.section, by.get('固定資産売却損')!.section, by.get('売掛金')!.section, by.get('普通預金')!.section], ['current-liability', 'special-loss', 'current-asset', 'current-asset'], '科目の名前の中の「法人税」「固定資産」に引きずられない');
  assert.deepEqual([by.get('新聞図書費')!.active, by.get('新聞図書費')!.tax, by.get('海外出張費')!.tax], [false, 'food', 'none']);
});

test('一覧の読み取り: 列の順・名前・区切りが違っても読め、区分の列が無ければ見出しの行で分ける', () => {
  const b = parseCsv('科目コード\t科目名称\t大分類\t中分類\t消費税区分\t非表示\n100\t現金\t資産\t流動資産\t対象外\t\n200\t買掛金\t負債\t流動負債\t対象外\t\n400\t売上高\t収益\t売上高\t課税売上10%\t\n500\t仕入高\t費用\t売上原価\t課対仕入10%\t\n600\t地代家賃\t費用\t販売費及び一般管理費\t課対仕入10%\t\n610\t駐車場代\t費用\t販売費及び一般管理費\t課対仕入10%\t1\n'.replace(/\t/g, ','));
  const lb = detectAccountLayout(b);
  assert.ok(lb && lb !== 'trial');
  assert.deepEqual(readAccountList(b, lb).rows.map((r) => [r.name, r.section, r.tax, r.active]), [['現金', 'current-asset', 'none', true], ['買掛金', 'current-liability', 'none', true], ['売上高', 'sales', 'standard', true], ['仕入高', 'cogs', 'standard', true], ['地代家賃', 'sga', 'standard', true], ['駐車場代', 'sga', 'standard', false]]);

  const c = parseCsv('勘定科目\n[流動資産]\n現金\n売掛金\n流動資産合計\n[固定資産]\n建物\n[売上高]\n売上高\n[製造原価]\n材料費\n[販売費及び一般管理費]\n外注費\n広告宣伝費\n営業利益\n');
  const lc = detectAccountLayout(c);
  assert.ok(lc && lc !== 'trial');
  const fc = readAccountList(c, lc);
  assert.deepEqual(fc.rows.map((r) => [r.name, r.section]), [['現金', 'current-asset'], ['売掛金', 'current-asset'], ['建物', 'fixed-asset'], ['売上高', 'sales'], ['材料費', 'cogs'], ['外注費', 'sga'], ['広告宣伝費', 'sga']]);
  assert.equal(fc.manufacturing, true);

  assert.equal(detectAccountLayout(parseCsv('勘定科目,前期繰越,借方,貸方,残高\n現金,1,2,3,4\n')), 'trial');
  assert.equal(detectAccountLayout(parseCsv('a,b\n1,2\n')), null);
  // 免税の会社の一覧は、どれも「対象外」。そのまま写さない
  const free = parseCsv('勘定科目,分類,税区分\n現金,流動資産,対象外\n売上高,売上高,対象外\n旅費交通費,販管費,対象外\n通信費,販管費,対象外\n雑費,販管費,対象外\n');
  assert.ok(readAccountList(free, detectAccountLayout(free) as never).rows.every((r) => r.tax === null));
});

test('区分と消費税の言葉', () => {
  assert.deepEqual(['資産の部', '他流動資産', '投資その他の資産', '仕入債務', '販管費', '当期商品仕入', '純資産', '営業外費用', '法人税等'].map((x) => sectionOf([x])), [null, 'current-asset', 'fixed-asset', 'current-liability', 'sga', 'cogs', 'equity', 'other-expense', 'corporate-tax']);
  assert.deepEqual([taxOf('非課税仕入', 'sga'), taxOf('非課税売上', 'sales'), taxOf('輸出売上 0%', 'sales'), taxOf('課税仕入 (軽)8%', 'sga'), taxOf('', 'sga')], ['none', 'exempt', 'export', 'food', null]);
});

test('合わせ方: 別の呼び方は標準の科目の名前を直し、2 つに分かれていれば仲間として足す', () => {
  const f = readAccountList(parseCsv(MF), detectAccountLayout(parseCsv(MF)) as never);
  const p = planAccounts(f.rows, DEFAULT_BK_ACCOUNTS, NONE_USED, null, new Map<string, KinGuess>([['国内出張費', { section: 'sga', kin: 'travel', same: false }], ['海外出張費', { section: 'sga', kin: 'travel', same: false }]]));
  const by = new Map(p.items.map((x) => [x.name, x]));
  const look = (n: string) => { const x = by.get(n)!; return [x.do, x.accountId, x.kin]; };
  assert.deepEqual(look('給与手当'), ['rename', 'salary', 'salary']);
  assert.deepEqual(look('接待交際費'), ['rename', 'entertainment', 'entertainment']);
  assert.deepEqual([look('国内出張費'), look('海外出張費')], [['add', null, 'travel'], ['add', null, 'travel']]);
  assert.deepEqual([look('普通預金'), look('現金')], [['bank', null, 'cash'], ['same', 'cash', null]]);
  assert.equal(p.unused, 1);
  const off = new Set(p.off.map((x) => x.id));
  assert.ok(off.has('books') && off.has('meeting') && !off.has('travel') && !off.has('depreciation') && !off.has('misc'), 'M2Office が仕訳を入れる科目は残す');
  assert.ok(!planAccounts(f.rows, DEFAULT_BK_ACCOUNTS, new Set(['meeting']), null, null).off.some((x) => x.id === 'meeting'), '使っている科目は残す');

  const r = applyPlan({ items: p.items, off: p.off.map((x) => x.id) }, DEFAULT_BK_ACCOUNTS, NONE_USED, () => `a-${randomUUID().slice(0, 8)}`);
  assert.ok(!('error' in r));
  const now = new Map([...DEFAULT_BK_ACCOUNTS, ...r.after].map((a) => [a.id, a]));
  assert.deepEqual([now.get('salary')!.name, now.get('salary')!.role, now.get('salary')!.kin, now.get('meeting')!.active], ['給与手当', 'salary', 'salary', false]);
  assert.equal(r.added.length, 2, '預金は足さない');
  // もう一度読んでも、何も増えない
  const again = planAccounts(f.rows, [...now.values()], NONE_USED, null, null);
  assert.deepEqual([...new Set(again.items.map((x) => x.do))].sort(), ['bank', 'same']);
  assert.deepEqual(again.off, []);
});

test('合わせ方: 標準の科目の別の呼び方は、どれも似た科目を 2 つ作らない。区分が分からなければ尋ねる', () => {
  for (const a of DEFAULT_BK_ACCOUNTS) assert.equal(bkByName(a.name)?.id, a.id, a.name);
  const names = ['給料', '賃借料', '車両', 'ソフトウエア', '器具備品', '敷金', '未収金', '前渡金', '仮払消費税', '繰越利益', '仕入', '売上', '期首棚卸高', '外注加工費', '交通費', '事務用品費', '寄付金', '支払報酬料', '法人税等', '預金利息', '未払消費税', '貸倒れ損失', '販売促進費'];
  for (const n of names) {
    const s = bkByName(n);
    assert.ok(s, n);
    const p = planAccounts([row(n, s.section)], DEFAULT_BK_ACCOUNTS, NONE_USED, null, null);
    assert.deepEqual([p.items[0]!.do, p.items[0]!.accountId], ['rename', s.id], n);
  }
  // 同じ標準の科目に当たるものが 2 つあるときは、1 つを直し、もう 1 つは仲間として足す
  const two = planAccounts([row('地代家賃'), row('賃借料')], DEFAULT_BK_ACCOUNTS, NONE_USED, null, null);
  assert.deepEqual(two.items.map((x) => [x.name, x.do, x.kin]), [['地代家賃', 'same', null], ['賃借料', 'add', 'rent']]);
  assert.deepEqual(planAccounts([row('謎の科目', null)], DEFAULT_BK_ACCOUNTS, NONE_USED, null, null).items[0]!.do, 'ask');
  const bad = applyPlan({ items: [{ name: '謎の科目', do: 'ask' }], off: [] }, DEFAULT_BK_ACCOUNTS, NONE_USED, () => 'x');
  assert.ok('error' in bad && bad.error.includes('区分'));
  // 費用の区分が違う: 使っていなければ一覧に合わせ、使っていれば変えない
  const free = planAccounts([row('外注費', 'sga')], DEFAULT_BK_ACCOUNTS, NONE_USED, null, null);
  const busy = planAccounts([row('外注費', 'sga')], DEFAULT_BK_ACCOUNTS, new Set(['outsourcing']), null, null);
  assert.deepEqual([free.items[0]!.section, free.keptSection, busy.items[0]!.section, busy.keptSection], ['sga', [], 'cogs', ['外注費']]);
  // 試算表も渡すと、動きの無い科目は足さない
  const moved = planAccounts([row('地代家賃'), row('研究費'), row('販売手数料')], DEFAULT_BK_ACCOUNTS, NONE_USED, ['地代家賃', '販売手数料'], null);
  assert.deepEqual([moved.items.map((x) => x.name), moved.unused], [['地代家賃', '販売手数料'], 1]);
  assert.deepEqual(unknownRows([row('地代家賃'), row('研究費'), row('販売手数料')], DEFAULT_BK_ACCOUNTS, ['販売手数料']).map((r) => r.name), ['販売手数料'], '足さない科目は AI に尋ねない');
});

test('人が直した案の確かめ: 足りない区分・合わない仲間・同じ名前・止められない科目', () => {
  const go = (items: Partial<BkAccountItem>[], off: string[] = [], used = NONE_USED) => applyPlan({ items, off }, DEFAULT_BK_ACCOUNTS, used, () => `a-${randomUUID().slice(0, 8)}`);
  const why = (r: ReturnType<typeof go>) => ('error' in r ? r.error : '');
  assert.match(why(go([{ do: 'add', name: '研究費', section: null }])), /区分/);
  assert.match(why(go([{ do: 'add', name: '研究費', section: 'sga', kin: 'sales' }])), /仲間/);
  assert.match(why(go([{ do: 'add', name: '研究費', section: 'equity', kin: 'retained' }])), /仲間/);
  assert.match(why(go([{ do: 'add', name: '旅費 交通費', section: 'sga' }])), /2 つ/);
  const r = go([{ do: 'same', name: '現金', accountId: 'cash', section: 'current-asset' }], ['cash', 'receivable', 'depreciation', 'meeting', 'books'], new Set(['books']));
  assert.ok(!('error' in r));
  assert.deepEqual(r.after.filter((a) => !a.active).map((a) => a.id), ['meeting']);
});

/** 会社だけの名前の科目で、同じ仕訳を付ける。 */
async function books(own: boolean) {
  const c = await company();
  let id = (x: string) => x;
  if (own) {
    const kins = { entertainment: '営業の食事代', rent: '店舗の借り賃', donation: '応援のお金', depreciation: '設備の費用配分', 'interest-income': '銀行からの利子', salary: 'スタッフ人件費' } as Record<string, string>;
    const items: BkAccountItem[] = Object.entries(kins).map(([kin, name]) => ({ name, do: 'add', accountId: null, from: null, section: std(kin).section, kin, tax: null }));
    ok(await c.service.accounts.apply(c.me, { items, off: [] }));
    const list = await c.store.listAccounts('t1');
    id = (x) => list.find((a) => a.kin === x && a.id !== x)?.id ?? x;
  }
  await c.add('2026-06-10', id('donation'), 100_000, { party: '日本赤十字社' });
  await c.add('2026-07-10', id('entertainment'), 300_000);
  for (let m = 1; m <= 9; m++) { await c.add(`2026-0${m}-25`, id('rent'), 200_000, { party: '青空不動産' }); await c.add(`2026-0${m}-25`, id('salary'), 250_000); }
  await c.add('2026-08-10', id('interest-income'), 1_000, { direction: 'in' });
  ok(await c.service.returns.saveFiler(c.me, FILER));
  await c.answer({ ...ANSWERS });
  return c;
}

test('会社だけの名前の科目でも、決算の所得と申告の内訳が、標準の名前の会社と 1 円も違わない', async () => {
  const [a, b] = [await books(false), await books(true)];
  const pick = async (c: Awaited<ReturnType<typeof books>>) => {
    const closing = ok(await c.service.closing.view(c.me, TO)).closing;
    const v = await c.view();
    return {
      dining: closing.tax, donations: v.answers.donations.map((x) => [x.to, x.amount]), total: v.total,
      rows: v.sheets.map((s) => [s.id, s.rows.map((r) => [r.no, r.cells])]),
      rents: JSON.stringify(v).includes('青空不動産'),
    };
  };
  const [x, y] = [await pick(a), await pick(b)];
  assert.deepEqual(y, x);
  assert.ok(x.rents && x.donations.length === 1);
});

const llm = (answer: object, seen: string[] = []) => ({ name: 'test', complete: async (r: { messages: { content: string }[] }) => { seen.push(r.messages[0]!.content); return { text: JSON.stringify(answer), tokensUsed: 1 }; } }) as unknown as LlmProvider;

test('サービス: 担当だけが読める。AI は名前と区分だけを見る。入れて、1 回だけ元に戻せる', async () => {
  const seen: string[] = [];
  const c = await company({ llm: llm({ answers: [{ n: 0, section: 'sga', kin: 'travel', same: false }, { n: 1, section: 'sga', kin: 'travel', same: false }] }, seen) });
  const { accounts } = c.service;
  assert.ok('error' in await accounts.read({ tenantId: 't1', userId: 'ceo' }, { bytes: utf8(MF), kind: 'csv' }));
  const { file } = ok(await accounts.read(c.me, { bytes: utf8(MF), kind: 'csv' }));
  assert.equal(seen.length, 0, '見出しで読める一覧では、AI に尋ねない');
  const tabs = MF.replace('"工具、器具及び備品"', '工具、器具及び備品').replace(/,/g, '\t');
  assert.deepEqual(ok(await accounts.read(c.me, { bytes: utf8(tabs), kind: 'csv' })).file, file, 'タブで区切っても同じ');
  const { plan } = ok(await accounts.plan(c.me, { rows: file.rows }));
  assert.ok(plan.ai && seen.length === 1 && seen[0]!.includes('国内出張費') && !seen[0]!.includes('青空銀行') && !seen[0]!.includes('給与手当'));

  const before = await c.store.listAccounts('t1');
  const totals = await c.store.monthTotals('t1');
  assert.deepEqual(ok(await accounts.undoable(c.me)), { at: null });
  const done = ok(await accounts.apply(c.me, { items: plan.items, off: plan.off.map((x) => x.id) }));
  assert.equal(done.added, 2);
  const now = await c.store.listAccounts('t1');
  assert.equal(now[0]!.name, '現金');
  assert.ok(now.some((a) => a.name === '給与手当' && a.role === 'salary'));
  assert.deepEqual(await c.store.monthTotals('t1'), totals, '仕訳と残高は変わらない');
  assert.ok(ok(await accounts.undoable(c.me)).at);
  assert.deepEqual(c.audits.at(-1) && Object.keys((c.audits.at(-1) as { detail: object }).detail), ['changed', 'added'], '監査の記録には数だけ');

  // 足した科目を 1 つ使い、名前を 1 つ人が直してから戻す
  const home = now.find((a) => a.name === '国内出張費')!;
  await c.add('2026-03-10', home.id, 10_000);
  ok(await c.service.saveAccount(c.me, { id: 'entertainment', name: 'おもてなし費' }));
  assert.deepEqual(ok(await accounts.undo(c.me)), { kept: ['国内出張費'] });
  const back = new Map((await c.store.listAccounts('t1')).map((a) => [a.id, a]));
  assert.equal(back.get('entertainment')!.name, 'おもてなし費', '読み込みの後に人が直した所は残す');
  back.delete(home.id);
  const want = new Map(before.map((a) => [a.id, a.id === 'entertainment' ? { ...a, name: 'おもてなし費' } : a]));
  assert.deepEqual([...back].sort(), [...want].sort());
  assert.ok('error' in await accounts.undo(c.me), '戻せるのは 1 回だけ');
});

test('サービス: 試算表は AI が名前だけを読み、資料に無い名前を捨てる。AI が使えなくても案は出る', async () => {
  const c = await company({ llm: llm({ kind: 'trial', accounts: [{ name: '旅費交通費', section: 'sga' }, { name: '作り話費', section: 'sga' }, { name: '展示会費', section: 'なにか' }] }) });
  const { file } = ok(await c.service.accounts.read(c.me, { bytes: utf8('勘定科目,借方,貸方,残高\n旅費交通費,100,0,100\n展示会費,5,0,5\n'), kind: 'csv' }));
  assert.deepEqual([file.kind, file.rows.map((r) => [r.name, r.section])], ['trial', [['旅費交通費', 'sga'], ['展示会費', null]]]);
  const d = await company();
  const { plan } = ok(await d.service.accounts.plan(d.me, { rows: [row('旅費交通費'), row('展示会費')] }));
  assert.deepEqual([plan.ai, plan.items.map((x) => x.do)], [false, ['same', 'add']]);
  assert.ok('error' in await d.service.accounts.plan(d.me, { rows: [] }));
});

test('始めの残高: 別の呼び方の科目は、標準の科目に合わせる', async () => {
  const c = await company({ llm: llm({ rows: [{ name: '給与手当', section: 'sga', amount: 1 }, { name: '未収金', section: 'current-asset', amount: 5 }, { name: '受取手形', section: 'current-asset', amount: 3 }] }) });
  const r = ok(await c.service.readOpening(c.me, { bytes: utf8('x,y\n1,2\n'), kind: 'csv' }));
  assert.deepEqual(r.rows.map((x) => x.accountId), ['salary', 'other-receivable', null]);
  assert.ok('error' in await c.service.saveAccount(c.me, { name: '研究費', section: 'sga', kin: 'sales' }));
  const { accounts } = ok(await c.service.saveAccount(c.me, { name: '駐車場代', section: 'sga', kin: 'rent' }));
  assert.ok(bkNamed(accounts.find((a: BkAccount) => a.name === '駐車場代')!, /地代/));
  assert.ok(Object.keys(BK_SECTION_LABELS).length === 13 && accountKey('旅費 交通費') === accountKey('旅費・交通費'));
});

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const dbSkip: string | false = await (async () => {
  const pool = new pg.Pool({ connectionString: OWNER, max: 1, connectionTimeoutMillis: 10_000 });
  try { return (await pool.query("select 1 from information_schema.columns where table_name = 'bk_accounts' and column_name = 'kin'")).rowCount ? false : '開発のデータベースに、移行 257 が入っていません'; } catch (e) { return `開発のデータベースにつながりません: ${(e as Error).message}`; } finally { await pool.end(); }
})();

test('置き場（PostgreSQL）: 仲間を残す・使っていない科目だけを消す・最後の記録を引く', { skip: dbSkip }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const t = `t-bka-${randomUUID().slice(0, 8)}`;
  const store = new PostgresAccountingStore(APP);
  try {
    await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    const own: BkAccount = { id: 'a-1', name: '営業会食費', section: 'sga', role: null, tax: 'standard', variable: false, active: true, sort: 1, kin: 'entertainment' };
    await store.saveAccounts(t, [std('cash'), own, { ...own, id: 'a-2', name: '店の家賃', kin: 'rent', sort: 2 }]);
    assert.equal((await store.listAccounts(t)).find((a) => a.id === 'a-1')!.kin, 'entertainment');
    const tax = { kind: 'none' as const, rate: 0, deduct: 100, verified: true };
    await store.addEntry(t, { date: '2026-11-01', party: '', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [{ side: 'debit', accountId: 'a-1', amount: 100, tax, taxAmount: 0, ref: '' }, { side: 'credit', accountId: 'cash', amount: 100, tax, taxAmount: 0, ref: '' }] } as never, 'u');
    assert.deepEqual([...await store.usedAccounts(t)].sort(), ['a-1', 'cash']);
    await assert.rejects(store.removeAccounts(t, ['a-1']));
    await store.removeAccounts(t, ['a-2']);
    assert.deepEqual((await store.listAccounts(t)).map((a) => a.id).sort(), ['a-1', 'cash']);
    await store.addEvents(t, [{ entryId: '', action: 'accounts-import', actorId: 'u', detail: { added: ['a-1'] }, at: '2026-11-01T00:00:00Z' }, { entryId: '', action: 'settings', actorId: 'u', detail: {}, at: '2026-11-02T00:00:00Z' }]);
    assert.deepEqual((await store.latestEvent(t, ['accounts-import', 'accounts-undo']))!.detail, { added: ['a-1'] });
    assert.equal(await store.latestEvent(t, ['export']), null);
  } finally {
    await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
  }
});
