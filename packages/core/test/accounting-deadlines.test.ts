/**
 * @file 届出と申告の期限の単体テスト（仕様書 第58.23.9節）。決算の月 12 通りの日・休みの日・境目・1 年分の見回り・税の質問とのつながり・会社の境界。
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { bkFiscalYear, bkShiftMonth, bkTaxRuleAt, type BkDeadlineKind, type BkDeadlineSaved } from '@m2office/shared';
import pg from 'pg';
import { PostgresAccountingStore } from '../src/index.js';
import { ACCOUNTING_TOOLS } from '../src/accounting/tools.js';
import { NO_DEADLINE, bonusDue, buildDeadlines, consumptionInterims, corporateInterim, prevOpenDay, stageOf, type DeadlineFacts } from '../src/accounting/deadlines.js';
import { isPropertyTaxed } from '../src/accounting/deadline-service.js';
import { taxCalc, type TaxCompany } from '../src/accounting/tax-calc.js';
import { company, ok } from './accounting-company.js';

const row = (o: Partial<BkDeadlineSaved>): BkDeadlineSaved => ({ ...NO_DEADLINE, ...o });
const WATCH = row({ watch: { tax: null } });
const facts = (o: Partial<DeadlineFacts> = {}): DeadlineFacts => ({
  today: '2026-04-01', startMonth: 4, firstYear: false, settings: { taxpayer: 'taxable', taxRule: 'general' }, returns: [], prior: { to: '2026-03', months: 12, corporate: { value: 0, source: 'books' }, consumption: { value: 0, source: 'books' } },
  consumptionExtended: false, property: {}, propertyGap: false, officerPay: false, blue: true, better: null, measures: [], saved: new Map(), ...o,
});
const find = (f: DeadlineFacts, kind: BkDeadlineKind) => buildDeadlines(f).map((r) => r.item).filter((i) => i.kind === kind);

test('日: 年度の始まりの月 12 通りで、手で出した日と同じ', () => {
  // 2026 年の各月に始まる年度。中間申告（休みの日は次の平日）・届出の前日・役員の賞与の 4 か月・役員の報酬の 3 か月
  const EXPECTED: Record<number, [string, string, string, string]> = {
    1: ['2026-08-31', '2026-12-31', '2026-04-30', '2026-03-31'], 2: ['2026-09-30', '2027-01-31', '2026-05-31', '2026-04-30'], 3: ['2026-11-02', '2027-02-28', '2026-06-30', '2026-05-31'], 4: ['2026-11-30', '2027-03-31', '2026-07-31', '2026-06-30'],
    5: ['2027-01-04', '2027-04-30', '2026-08-31', '2026-07-31'], 6: ['2027-02-01', '2027-05-31', '2026-09-30', '2026-08-31'], 7: ['2027-03-01', '2027-06-30', '2026-10-31', '2026-09-30'], 8: ['2027-03-31', '2027-07-31', '2026-11-30', '2026-10-31'],
    9: ['2027-04-30', '2027-08-31', '2026-12-31', '2026-11-30'], 10: ['2027-05-31', '2027-09-30', '2027-01-31', '2026-12-31'], 11: ['2027-06-30', '2027-10-31', '2027-02-28', '2027-01-31'], 12: ['2027-08-02', '2027-11-30', '2027-03-31', '2027-02-28'],
  };
  for (const [m, [interim, eve, bonus, officer]] of Object.entries(EXPECTED)) {
    const first = `2026-${m.padStart(2, '0')}`;
    const { to } = bkFiscalYear(first, Number(m));
    const f = facts({
      today: `${first}-01`, startMonth: Number(m), officerPay: true, prior: { to: bkShiftMonth(to, -12), months: 12, corporate: { value: 1_000_000, source: 'filed' }, consumption: { value: 1_000_000, source: 'filed' } },
      saved: new Map(['simple', 'simple-off', 'blue', 'extend', 'bonus'].map((k) => [`${k}:${to}`, WATCH])),
    });
    const on = (k: BkDeadlineKind) => find(f, k).map((i) => i.date);
    assert.deepEqual([on('corporate-interim'), on('consumption-interim')], [[interim], [interim]], `${m} 月に始まる年度の中間申告`);
    for (const k of ['simple', 'simple-off', 'blue', 'extend'] as const) assert.deepEqual(on(k), [eve], `${m} 月: ${k}`);
    assert.deepEqual([on('bonus'), on('officer')], [[bonus], [officer]], `${m} 月: 役員`);
  }
  assert.deepEqual(find(facts({ today: '2026-12-20', property: { 2027: { count: 1, cost: 300_000, names: ['机'] } } }), 'property').map((i) => i.date), ['2027-02-01'], '1 月 31 日は日曜なので、2 月 1 日');
});

test('日: 年 3 回と年 11 回の中間申告、役員の賞与の早いほう、休みの日', () => {
  assert.deepEqual(consumptionInterims(1_000_000, 12, '2026-04').map((i) => i.on), ['2026-11-30']);
  assert.deepEqual(consumptionInterims(5_000_000, 12, '2026-04').map((i) => i.on), ['2026-08-31', '2026-11-30', '2027-02-28']);
  assert.deepEqual(consumptionInterims(60_000_000, 12, '2026-04').map((i) => i.on), ['2026-07-31', '2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'], '初めの 1 か月分だけ、1 か月遅い');
  assert.deepEqual(bonusDue('2027-03', '2026-05-25'), { on: '2026-06-25', month: '2026-06-25', four: '2026-07-31' });
  assert.equal(bonusDue('2027-03', '2026-07-15').on, '2026-07-31', '4 か月のほうが早い');
  assert.equal(bonusDue('2026-12', '2026-01-31').on, '2026-02-28', '同じ日が無い月は、月の終わり');
  assert.equal(prevOpenDay('2027-01-31'), '2027-01-29');
  assert.equal(prevOpenDay('2026-12-31'), '2026-12-28', '年末年始の前の平日');
  const i = find(facts({ startMonth: 2, today: '2026-12-01', saved: new Map([['simple:2027-01', WATCH]]) }), 'simple')[0]!;
  assert.deepEqual([i.date, i.by, i.left], ['2027-01-31', '2027-01-29', 59], '延びない届出は、前の平日までと示す');
});

test('境目: 法人税 10 万円、消費税 48 万円・400 万円・4,800 万円。前の年度が短ければ、ならした額で見る', () => {
  assert.equal(corporateInterim(200_000, 12, '2026-04'), null, '半分が 10 万円ちょうどなら要らない');
  assert.equal(corporateInterim(200_200, 12, '2026-04')!.amount, 100_100);
  assert.ok(corporateInterim(120_000, 6, '2026-04'), '6 か月で 12 万円なら、ならすと超える');
  const times = (n: number, months = 12) => consumptionInterims(n, months, '2026-04').length;
  assert.deepEqual([480_000, 480_100, 4_000_000, 4_000_100, 48_000_000, 48_000_100].map((n) => times(n)), [0, 1, 1, 3, 3, 11]);
  assert.equal(times(300_000, 6), 1);
  assert.equal(consumptionInterims(1_000_000, 12, '2026-04')[0]!.amount, 500_000 + 141_000, '国の分の半分と、地方の 22/78');
});

test('要るものだけ: 最初の年度・免税・税額が分からない会社・償却資産の対象', () => {
  const big = { to: '2026-03', months: 12, corporate: { value: 9_000_000, source: 'books' as const }, consumption: { value: 9_000_000, source: 'books' as const } };
  assert.equal(buildDeadlines(facts({ firstYear: true, prior: big })).length, 0, '最初の年度に、中間申告は要らない');
  assert.equal(find(facts({ prior: big, settings: { taxpayer: 'exempt', taxRule: null } }), 'consumption-interim').length, 0);
  const none = { to: '2026-03', months: 12, corporate: { value: null, source: '' as const }, consumption: { value: null, source: '' as const } };
  const unsure = buildDeadlines(facts({ prior: none })).map((r) => r.item);
  assert.deepEqual(unsure.map((i) => [i.kind, !!i.unsure, i.prior]), [['consumption-interim', true, 'consumption'], ['corporate-interim', true, 'corporate']], '要らないとは言わない');
  assert.match(find(facts({ propertyGap: true, today: '2026-12-20' }), 'property')[0]!.unsure, /台帳/);
  const asset = (o: object) => isPropertyTaxed({ kind: 'equipment', method: 'straight', acquiredOn: '2026-10-01', disposal: null, ...o } as never, 2027);
  assert.deepEqual([{}, { method: 'special' }, { method: 'lump3' }, { method: 'expense' }, { kind: 'software' }, { kind: 'vehicle' }, { kind: 'building' }, { kind: 'land', method: 'none' }, { acquiredOn: '2027-01-02' }, { disposal: { on: '2026-12-31' } }].map(asset), [true, true, false, false, false, false, false, false, false, false]);
});

test('知らせる段: 1 か月前・2 週間前・3 日前の平日。年 3 回の中間申告は 2 週間前だけ', () => {
  const days = (f: (today: string) => DeadlineFacts, kind: BkDeadlineKind, from: string, n: number) => {
    const got: string[] = []; let last = 0;
    for (let d = from, i = 0; i < n; i++, d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
      const r = buildDeadlines(f(d)).find((x) => x.item.kind === kind);
      const s = r ? stageOf(r, d) : null;
      if (s && s > last) { got.push(`${d} ${s}`); last = s; }
    }
    return got;
  };
  assert.deepEqual(days((today) => facts({ today, saved: new Map([['simple:2027-03', WATCH]]) }), 'simple', '2027-02-01', 60), ['2027-02-28 1', '2027-03-17 2', '2027-03-26 3'], '3 月 28 日は日曜なので、26 日');
  const three = { to: '2026-03', months: 12, corporate: { value: 0, source: 'books' as const }, consumption: { value: 5_000_000, source: 'books' as const } };
  assert.deepEqual(days((today) => facts({ today, prior: three }), 'consumption-interim', '2026-07-01', 61), ['2026-08-17 2']);
  assert.deepEqual(days((today) => facts({ today, officerPay: true }), 'officer', '2026-04-01', 90), ['2026-05-01 1'], '年度の始まりから 1 か月たった日に 1 度だけ');
  assert.deepEqual(days((today) => facts({ today, saved: new Map([['simple:2027-03', row({ watch: { tax: null }, status: 'done' })]]) }), 'simple', '2027-02-01', 60), [], '済んだものは知らせない');
});

/** 前の年度を締めた、10 月に始まる会社（消費税を納めている）。 */
async function ready(o: Parameters<typeof company>[0] = {}) {
  const c = await company(o);
  Object.assign(c.settings.accounting, { taxpayer: 'taxable', taxRule: 'general', taxMethod: 'included' });
  const items = async (who = c.me) => ok(await c.service.deadlines.view(who)).deadlines;
  const mark = async (p: object) => c.service.deadlines.mark(c.me, p as Record<string, unknown>);
  return { ...c, items, mark, ceo: { ...c.me, userId: 'ceo' } };
}

test('会社の期限: 帳簿の税額から中間申告が出る。額を入れると、そちらを使う。見るだけの人には、経営の判断が要るものだけ', async () => {
  const c = await ready();
  c.clock.now = '2026-12-20T01:00:00Z';
  const all = await c.items();
  const interim = all.items.find((i) => i.kind === 'corporate-interim')!;
  assert.equal(interim.date, '2027-05-31');
  assert.match(interim.why, /前の年度の法人税が [\d,]+ 円だったためです（帳簿からの計算）/);
  assert.ok(all.items.some((i) => i.kind === 'corporate-return' && i.key === 'corporate-return:2026-09' && i.state === 'late'), '11 月末の申告が、まだ');
  ok(await c.mark({ key: interim.key, action: 'done', on: '2026-12-19' }));
  c.clock.now = '2027-06-10T01:00:00Z';
  assert.deepEqual((await c.items()).items.filter((i) => i.key === interim.key).map((i) => [i.state, i.on]), [['done', '2026-12-19']], '期限を過ぎても、済んだものは取り消せるように残る');
  c.clock.now = '2026-12-20T01:00:00Z';
  ok(await c.mark({ key: interim.key, action: 'undo' }));
  ok(await c.mark({ key: 'corporate', action: 'prior', value: 100_000 }));
  assert.ok(!(await c.items()).items.some((i) => i.kind === 'corporate-interim'), '10 万円なら要らない');
  assert.deepEqual((await c.items()).prior!.taxes[0], { tax: 'corporate', value: 100_000, source: '入れた額', entered: 100_000 }, '行が消えても、入れた額は直せる');
  assert.deepEqual((await c.items(c.ceo)).items.filter((i) => !i.managers), []);
  assert.ok('error' in await c.service.deadlines.mark(c.ceo, { key: 'simple:2027-09', action: 'done' }));
  assert.ok('error' in await c.mark({ key: 'corporate-return:2026-09', action: 'done' }), '申告を出した日は、申告の画面で');
  assert.ok('error' in await c.mark({ key: 'prior:2026-09', action: 'done' }));
});

test('前の年度の税額: 帳簿の計算・入れた額・出した申告書の順に、確かなほうを使う', async () => {
  const c = await ready();
  c.clock.now = '2026-12-20T01:00:00Z';
  await c.add('2026-01-10', 'sales', 11_000_000, { direction: 'in', tax: 'standard' });
  const ct = async () => (await c.items()).items.filter((i) => i.kind === 'consumption-interim');
  const one = await ct();
  assert.deepEqual([one.length, one[0]!.date], [1, '2027-05-31']);
  assert.match(one[0]!.why, /前の年度の国の消費税が 780,000 円だったためです（帳簿からの計算）/);
  assert.match(one[0]!.notes[0]!, /500,000 円/, '半分の 39 万円と、地方の 11 万円');
  ok(await c.mark({ key: 'consumption', action: 'prior', value: 5_000_000 }));
  assert.deepEqual((await ct()).map((i) => i.date), ['2027-03-01', '2027-05-31', '2027-08-31'], '入れた額が 400 万円を超えれば、3 回');
  const saved = (await c.store.getReturn('t1', '2026-09', 'consumption')) ?? {};
  await c.store.saveReturn('t1', '2026-09', 'consumption', { ...saved, filed: { on: '2026-11-30', boxes: { 'h1:9C': 400_000 } } });
  assert.deepEqual(await ct(), [], '出した申告書が 48 万円以下なら要らない');
  await c.store.saveReturn('t1', '2026-09', 'corporate', { filed: { on: '2026-11-30', boxes: { '1:13': 300_000 }, carry: { unpaid: {}, refund: {}, incomeTaxRefund: 0, items: [] }, losses: [] } } as never);
  assert.match((await c.items()).items.find((i) => i.kind === 'corporate-interim')!.why, /300,000 円だったためです（出した申告書）/);
});

test('簡易課税の届出を「出した」にすると、次の年度からだけ計算が変わる。取り消せる', async () => {
  const c = await ready();
  c.clock.now = '2027-09-10T01:00:00Z';
  const saved: object[] = [];
  Object.assign(c.service.deps.repo, { saveTenantSettings: async (_t: string, _k: string, v: object) => { saved.push(v); Object.assign(c.settings.accounting, v); } });
  const told = await c.service.deadlines.tell(c.me, 'simple', 'done', '2027-09-09');
  assert.deepEqual(ok(told).date, '2027-09-30');
  assert.deepEqual([bkTaxRuleAt(c.settings.accounting, '2027-09'), bkTaxRuleAt(c.settings.accounting, '2027-10')], ['general', 'simple']);
  assert.equal((await c.items()).items.find((i) => i.kind === 'simple')!.state, 'done');
  c.clock.now = '2027-10-01T01:00:00Z';
  assert.equal(ok(await c.service.returns.view(c.me, '2027-09')).return.rule, 'general', '前の年度の申告は、前の計算のまま');
  assert.equal(ok(await c.service.returns.view(c.me, '2028-09')).return.rule, 'simple');
  const n = c.sent.length;
  await c.service.tick('t1');
  assert.ok(c.sent.length > n);
  ok(await c.service.updateSettings(c.me, { taxRule: 'general' }));
  assert.equal(bkTaxRuleAt(c.settings.accounting, '2027-10'), 'general', '設定で直すと、いまの年度が変わる');
  c.clock.now = '2027-09-10T01:00:00Z';
  ok(await c.mark({ key: 'simple:2027-09', action: 'undo' }));
  assert.deepEqual(c.settings.accounting.taxRuleChanges, []);
  assert.ok('error' in await c.mark({ key: 'simple:2027-09', action: 'done', on: '2027-09-11' }), '先の日は入れられない');
});

test('1 年分の見回り: 同じものを 2 度知らせない。同じ日のものは 1 通', async () => {
  const c = await ready();
  for (const k of ['simple', 'blue', 'bonus'] as const) ok(await c.service.deadlines.tell(c.me, k, 'watch', undefined));
  const bodies: { title: string; body: string; userId: string }[] = [];
  Object.assign(c.service.deps.repo, { createNotification: async (x: { title: string; body: string; userId: string }) => { bodies.push(x); } });
  for (let t = Date.parse('2026-12-01T01:00:00Z'); t < Date.parse('2027-12-01T01:00:00Z'); t += 86_400_000) {
    c.clock.now = new Date(t).toISOString();
    const n = bodies.length;
    await c.service.tick('t1'); await c.service.tick('t1');
    const mine = bodies.slice(n).filter((b) => b.userId === 'acc' && /期限/.test(b.title));
    assert.ok(mine.length <= 1, `${c.clock.now}: ${mine.map((m) => m.title).join('／')}`);
  }
  const mine = bodies.filter((b) => b.userId === 'acc' && /期限/.test(b.title)).flatMap((b) => b.body.split('\n\n').filter((l) => l.startsWith('**')));
  const count = (name: string) => mine.filter((l) => l.startsWith(`**${name}**`)).length;
  assert.deepEqual([count('簡易課税を選ぶ届出'), count('青色申告の申請'), count('役員の賞与の届出'), count('法人税の中間申告')], [3, 3, 3, 2], mine.join('\n'));
  assert.deepEqual(mine.filter((l) => !/過ぎると|確かめ|申告書を、まだ出していません/.test(l)), [], '過ぎるとどうなるかを書く');
  assert.ok(bodies.filter((b) => b.userId === 'ceo').every((b) => !/青色申告の申請/.test(b.body)), '経理だけのものは、経営者に送らない');
});

test('税の質問: 計算した期限が入り、答え直すと入れ替わる。「知らせない」で外れる', async () => {
  const c = await ready();
  c.clock.now = '2026-12-20T01:00:00Z';
  const ctx = { tenantId: 't1', fiscalStartMonth: 10 };
  const first = await c.service.deadlines.watch(c.me, ctx, 'bonus', null, 'q1');
  assert.deepEqual(first, { key: 'bonus:2027-09', title: '役員の賞与の届出', date: '2027-01-31' });
  assert.equal((await c.service.deadlines.watch(c.me, ctx, 'bonus', '2026-12-10', 'q1'))!.date, '2027-01-10', '総会の日を答えると、早くなる');
  const again = await c.service.deadlines.watch(c.me, ctx, 'simple', null, 'q1');
  assert.equal(again!.key, 'simple:2027-09');
  assert.ok(!(await c.items()).items.some((i) => i.kind === 'bonus'), '前の答えの期限は残らない');
  assert.deepEqual(ok(await c.service.deadlines.unwatch(c.me, 'simple:2027-09')), { left: false });
  assert.ok(!(await c.items()).items.some((i) => i.kind === 'simple'));
  assert.equal(await c.service.deadlines.watch(c.me, ctx, 'bonus', '2026-10-05', 'q2'), null, '過ぎた期限は入れない');

  const CO = { today: '2026-12-20', from: '2025-10', to: '2026-09', startMonth: 10 } as TaxCompany;
  assert.match(taxCalc('filing', { filing: 'simple' }, CO)!.conclusion, /2027 年 9 月 30 日まで/, '締めが遅れていても、今日のある年度で答える');
  assert.deepEqual(taxCalc('filing', { filing: 'bonus', decidedOn: '2026-12-10' }, CO)!.deadline, { kind: 'bonus', meeting: '2026-12-10' });
  assert.equal(taxCalc('filing', { filing: 'half' }, CO)!.deadline, undefined, '期限の無いものは入れない');
});

test('道具: 一覧・入れる・出した。ブリーフには経理の担当だけ', async () => {
  const c = await ready();
  c.clock.now = '2026-12-20T01:00:00Z';
  const call = (name: string, args: object, userId = 'acc') => ACCOUNTING_TOOLS.find((t) => t.name === name)!.invoke(args as Record<string, unknown>, { tenantId: 't1', userId, accounting: { service: c.service } } as never) as Promise<Record<string, unknown>>;
  assert.equal((await call('accounting.filed', { kind: 'blue', action: 'watch' }))['date'], '2027-09-30');
  const list = (await call('accounting.deadlines', { days: 366 }))['items'] as { kind: string; date: string }[];
  assert.ok(list.some((i) => i.kind === 'blue' && i.date === '2027-09-30'));
  assert.equal((await call('accounting.deadlines', { days: 7, brief: true }, 'ceo'))['available'], false);
  const brief = (await call('accounting.deadlines', { days: 366, brief: true })) as { items: { daysLeft: number; why?: string }[] };
  assert.ok(brief.items.length > 0 && brief.items.every((i) => i.why === undefined && i.daysLeft >= -7), 'ブリーフには額の入る理由を渡さず、過ぎたものは 1 週間だけ');
  assert.equal((await call('accounting.filed', { kind: 'blue', action: 'done' }, 'ceo'))['available'], false, '出したことにできるのは、経理の担当だけ');
  assert.equal((await call('accounting.filed', { kind: 'blue', action: 'done' }))['available'], true);
});

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
/** 飛ばすわけ。動かせるなら `false`（つながらなかったときは、そのわけを結果に残す）。 */
const dbSkip: string | false = await (async () => {
  const pool = new pg.Pool({ connectionString: OWNER, max: 1, connectionTimeoutMillis: 10_000 });
  try { return (await pool.query("select to_regclass('bk_deadlines') as t")).rows[0].t !== null ? false : '開発のデータベースに、移行 256 が入っていません'; } catch (e) { return `開発のデータベースにつながりません: ${(e as Error).message}`; } finally { await pool.end(); }
})();

test('置き場（PostgreSQL）: 残す・段ごとに 1 度。ほかの会社からは見えない', { skip: dbSkip }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [a, b] = [`t-bkd-${randomUUID().slice(0, 8)}`, `t-bkd-${randomUUID().slice(0, 8)}`];
  const store = new PostgresAccountingStore(APP);
  try {
    for (const t of [a, b]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    assert.equal(await store.claimDeadline(a, 'simple:2027-03', '2'), true);
    assert.deepEqual([await store.claimDeadline(a, 'simple:2027-03', '2'), await store.claimDeadline(a, 'simple:2027-03', '1'), await store.claimDeadline(a, 'simple:2027-03', '3')], [false, false, true], '前の段には戻らない');
    await store.saveDeadline(a, 'simple:2027-03', row({ status: 'done', on: '2027-03-01' }), 'u');
    const [x] = await store.listDeadlines(a);
    assert.deepEqual([x!.data.status, x!.notified], ['done', ['2', '3']], '残しても、知らせた段は消えない');
    assert.deepEqual(await store.listDeadlines(b), []);
  } finally {
    for (const t of [a, b]) await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
  }
});
