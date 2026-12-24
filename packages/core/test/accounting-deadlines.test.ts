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
import { NO_DEADLINE, bonusDue, buildDeadlines, consumptionInterims, corporateInterim, isFoodYear, prevOpenDay, stageOf, type DeadlineFacts } from '../src/accounting/deadlines.js';
import { isPropertyTaxed } from '../src/accounting/deadline-service.js';
import { taxCalc, type TaxCompany } from '../src/accounting/tax-calc.js';
import { company, ok } from './accounting-company.js';
import { dbTest } from './db.js';

const row = (o: Partial<BkDeadlineSaved>): BkDeadlineSaved => ({ ...NO_DEADLINE, ...o });
const WATCH = row({ watch: { tax: null } });
const facts = (o: Partial<DeadlineFacts> = {}): DeadlineFacts => ({
  today: '2026-04-01', startMonth: 4, firstYear: false, settings: { taxpayer: 'taxable', taxRule: 'general' }, returns: [], prior: { to: '2026-03', months: 12, corporate: { value: 0, source: 'books' }, consumption: { value: 0, source: 'books' } },
  consumptionExtended: false, property: {}, propertyGap: false, officerPay: false, blue: true, better: null, food: null, foodInterim: null, measures: [], saved: new Map(), ...o,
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

dbTest('置き場（PostgreSQL）: 残す・段ごとに 1 度。ほかの会社からは見えない', { url: OWNER, migration: 256, ready: (c) => c.query('select 1 from bk_deadlines limit 0') }, async () => {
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

/** 4 月に始まる年度の食料品店。前の年度は国税庁の Q&A 問 3-9 の例（食料品の税込の売上 1,080 万 972 円と、新聞 64,800 円を含む仕入れ）。 */
async function foodStore(rule: 'general' | 'simple') {
  const c = await company({ opening: { 'corporate-tax-payable': 0, retained: 4_000_000 }, sales: 1 });
  c.settings.company.fiscalYearStartMonth = 4;
  Object.assign(c.settings.accounting, { taxpayer: 'taxable', taxRule: rule, taxMethod: 'included' });
  Object.assign(c.service.deps.repo, { saveTenantSettings: async (_t: string, _k: string, v: object) => { Object.assign(c.settings.accounting, v); } });
  c.clock.now = '2027-10-20T01:00:00Z';
  await c.add('2026-05-10', 'sales', 10_800_972, { direction: 'in', tax: 'food' });
  await c.add('2026-05-11', 'sales', 11_000_330, { direction: 'in', tax: 'standard' });
  await c.add('2026-06-10', 'purchase', 6_987_877 - 64_800, { tax: 'food', qualified: true });
  await c.add('2026-06-11', 'books', 64_800, { tax: 'news', qualified: true });
  await c.add('2026-06-12', 'supplies', 4_488_226, { tax: 'standard', qualified: true });
  if (rule === 'simple') for (const to of ['2027-03', '2028-03']) ok(await c.service.closing.answer(c.me, to, { simpleRate: 80 }));
  const items = async () => ok(await c.service.deadlines.view(c.me)).deadlines.items;
  const mark = (x: Record<string, unknown>) => c.service.deadlines.mark(c.me, x);
  const interim = async () => (await items()).find((i) => i.kind === 'consumption-interim')!;
  return { ...c, items, mark, interim };
}

test('中間申告の特例: 国税庁の Q&A 問 3-9 の例と同じ額になる。新聞の分は、会社が直せる', async () => {
  const c = await foodStore('general');
  const i = await c.interim();
  assert.equal(i.date, '2027-11-30');
  assert.match(i.why, /国の消費税が 682,000 円だった.*納める額が 437,100 円から 311,500 円に減ります/);
  assert.ok(i.notes.some((n) => n.includes('一般用') && n.includes('⑪に 243,000 円、㉒に 68,500 円、㉖に 311,500 円')), i.notes.join());
  assert.deepEqual(i.kept, { value: null, found: 64_800 });
  const edited = ok(await c.mark({ key: i.key, action: 'kept', value: 0 })).deadlines.items.find((x) => x.key === i.key)!;
  assert.deepEqual(edited.kept, { value: 0, found: 64_800 });
  // 新聞の 3,744 円の 7/8（3,276 円）だけ、引ける税額が減る: 486,000 + 0 → 控除 722,000 − 353,276 = 368,724、858,000 − 368,724 = 489,276
  assert.match(edited.notes.join(), /⑪に 244,600 円/);
  assert.ok('error' in await c.mark({ key: i.key, action: 'kept', value: -1 }));
  ok(await c.mark({ key: 'consumption', action: 'prior', value: 700_000 }));
  assert.match((await c.interim()).notes.join(), /⑪に 253,600 円/, '入れた額からは、帳簿で減る分だけを引く');
});

test('中間申告の特例: 簡易課税では、食料品の売上の税額が無くなったとして計算する', async () => {
  const c = await foodStore('simple');
  // もとは (624,000 + 780,000) × 20% = 280,800 で、48 万円以下なので要らない。額を入れて要る会社にする
  assert.equal(await c.interim(), undefined);
  ok(await c.mark({ key: 'consumption', action: 'prior', value: 500_000 }));
  const i = await c.interim();
  // 減る分は 280,800 − 156,000 = 124,800。500,000 − 124,800 = 375,200 の半分
  assert.match(i.notes.join(), /簡易課税用.*⑪に 187,600 円/);
  assert.equal(i.kept, null);
});

test('中間申告の特例: 使えるのは、2027 年 4 月から後に始まる中間の期間だけ', () => {
  const at = (startMonth: number, today: string, to: string, value: number) => find(facts({ today, startMonth, prior: { to, months: 12, corporate: { value: 0, source: 'books' }, consumption: { value, source: 'books' } }, foodInterim: { books: value, special: 0, kept: 0, entered: null } }), 'consumption-interim').map((i) => /⑪に 0 円/.test(i.notes.join()));
  assert.deepEqual(at(1, '2027-01-10', '2026-12', 1_000_000), [false], '1 月〜6 月の期間は、4 月より前に始まる');
  assert.deepEqual(at(1, '2027-01-10', '2026-12', 5_000_000), [false, true, true], '4 月〜6 月と 7 月〜9 月');
  assert.deepEqual(at(1, '2028-01-10', '2027-12', 1_000_000), [true], '前の年度が 2027 年 3 月までに始まっていれば、次の年も使える');
  assert.deepEqual(at(4, '2028-04-10', '2028-03', 1_000_000), [false], '前の年度が、もう 1% で始まっている');
  assert.match(find(facts({ today: '2029-04-10', prior: { to: '2029-03', months: 12, corporate: { value: 0, source: 'books' }, consumption: { value: 1_000_000, source: 'books' } } }), 'consumption-interim')[0]!.notes.join(), /8% に戻る/);
});

test('簡易課税をやめる特例: 原則のほうが少ないときだけ知らせ、「出した」でこの年度の初めから変わる。取り消せる', async () => {
  const c = await foodStore('simple');
  await c.add('2027-05-10', 'sales', 20_200_000, { direction: 'in', tax: 'food' });
  await c.add('2027-05-11', 'supplies', 100_000, { tax: 'standard', qualified: true });
  await c.add('2027-05-12', 'purchase', 20_200_000, { tax: 'food', qualified: true });
  const quit = async () => (await c.items()).find((i) => i.kind === 'food-general');
  const i = (await quit())!;
  assert.deepEqual([i.key, i.date, i.managers], ['food-general:2028-03', '2028-03-31', true]);
  assert.match(i.why, /原則なら [\d,]+ 円戻る計算、簡易課税なら 0 円納める計算です/);
  assert.ok(i.notes.some((n) => n.includes('飲食料品特例') && n.includes('2027 年 4 月 1 日')));
  ok(await c.mark({ key: i.key, action: 'done' }));
  assert.deepEqual([bkTaxRuleAt(c.settings.accounting, '2027-03'), bkTaxRuleAt(c.settings.accounting, '2027-04')], ['simple', 'general'], '前の年度は変わらない');
  assert.equal((await quit())!.state, 'done');
  ok(await c.mark({ key: i.key, action: 'undo' }));
  assert.equal(bkTaxRuleAt(c.settings.accounting, '2027-04'), 'simple');
  // この年度から簡易課税にする届出を出していた会社でも、取り消すと簡易課税に戻る
  Object.assign(c.settings.accounting, { taxRule: 'general', taxRuleChanges: [{ from: '2027-04', rule: 'simple' }] });
  ok(await c.mark({ key: i.key, action: 'done' }));
  assert.equal(bkTaxRuleAt(c.settings.accounting, '2027-04'), 'general');
  ok(await c.mark({ key: i.key, action: 'undo' }));
  assert.equal(bkTaxRuleAt(c.settings.accounting, '2027-04'), 'simple');
  // 標準の売上が多ければ、簡易課税のほうが少ないので出さない
  await c.add('2027-06-10', 'sales', 11_000_000, { direction: 'in', tax: 'standard' });
  assert.equal(await quit(), undefined);
});

test('食料品の届出の特例: 2027 年 4 月を含む年度だけ。免税の会社には一覧に出すだけで、知らせない', () => {
  assert.deepEqual(['2027-03', '2027-04', '2028-03', '2028-04'].map(isFoodYear), [false, true, true, false]);
  const exempt = (today: string) => buildDeadlines(facts({ today, settings: { taxpayer: 'exempt', taxRule: null } })).filter((r) => r.item.kind === 'food-taxable');
  assert.deepEqual([exempt('2027-03-31').length, exempt('2028-04-01').length], [0, 0]);
  const [r] = exempt('2028-03-20');
  assert.deepEqual([r!.item.date, stageOf(r!, '2028-03-20')], ['2028-03-31', null]);
  const food = { general: -50_000, simple: 0 };
  const [q] = buildDeadlines(facts({ today: '2027-04-20', startMonth: 5, settings: { taxpayer: 'taxable', taxRule: 'simple' }, food })).filter((x) => x.item.kind === 'food-general');
  assert.deepEqual([q!.item.date, stageOf(q!, '2027-04-20')], ['2027-04-30', 2], '4 月に終わる年度は、4 月 30 日まで');
  assert.equal(find(facts({ today: '2027-04-20', startMonth: 5, food: { general: 10, simple: 0 }, settings: { taxpayer: 'taxable', taxRule: 'simple' } }), 'food-general').length, 0);
});

test('道具: 免税の会社の特例は、聞かれたら返し、朝のブリーフには入れない', async () => {
  const c = await foodStore('general');
  Object.assign(c.settings.accounting, { taxpayer: 'exempt', taxRule: null });
  c.clock.now = '2028-03-28T01:00:00Z';
  const tool = ACCOUNTING_TOOLS.find((t) => t.name === 'accounting.deadlines')!;
  const kinds = async (args: object) => ((await tool.invoke(args as Record<string, unknown>, { ...c.me, accounting: { service: c.service } } as never)) as { items?: { kind: string }[] }).items!.map((i) => i.kind);
  assert.ok((await kinds({})).includes('food-taxable'));
  assert.ok(!(await kinds({ brief: true })).includes('food-taxable'));
});
