/**
 * @file 会社の行事と休業を在庫の見込みに入れる（仕様書 第29.25.4節、ADR-0241）の単体テスト。
 *
 * 前の行事の記録から出した倍率が手で計算した値と同じこと・行事を 2 回見込まないこと・行事と休業の日をふだんの速さから外すこと・
 * 早めの発注の案・行事の無い会社で何も変わらないこと・人が直したことが次の回にも残ること・お知らせの文の指示に従わないことを確かめる。
 * 置き場は、メモリと PostgreSQL の両方で同じ答えになることと、ほかの会社の行事が見えないことを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type InventoryItemView, type InventorySettings, type TenantSettings } from '@m2office/shared';
import {
  forecastDemand, forecastItem, InventoryEvents, InventoryService, InventoryWatch, MemoryAnnouncementStore, MemoryInventoryStore, normalWindow, pickEventItems, PostgresAnnouncementStore, PostgresInventoryStore,
  readEvent, skipDaysOf, specialOf, type AnnouncementStore, type EventRecord, type InventoryStore, type NewAnnouncement, type Repository,
} from '../src/index.js';
import type { LlmProvider } from '../src/llm/provider.js';
import { weekdayWeights } from '../src/inventory/forecast.js';
import { dbTest } from './db.js';

const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const SETTINGS: InventorySettings = { ...DEFAULT_TENANT_SETTINGS.inventory, enabled: true, lowDefault: 0, leadDaysDefault: 7, features: { ...DEFAULT_TENANT_SETTINGS.inventory.features, lots: true, units: true } };
const TODAY = '2027-01-10';
const NOW = new Date(`${TODAY}T09:00:00+09:00`);
const day = (n: number, from = TODAY) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 選んだ品目だけの答えを、全部の品目への答えにする（選ばなかった品目は「関わらない」）。 */
const everyItem = (rows: { no: number; name: string; past?: number }[], pick: (items: { no: number; name: string; past?: number }[]) => object) => {
  const chosen = (pick(rows) as { items?: { no: number; times: number }[] }).items ?? [];
  return { change: '', items: rows.map(({ no }) => { const c = chosen.find((x) => x.no === no); return { no, use: '', more: !!c, times: c?.times ?? 1 }; }) };
};

/** 問いの種類ごとに、決めた答えを返す推論。渡された文も残す。 */
function fakeLlm(read: (notice: { title: string; body: string }, prompt: string) => object, pick: (items: { no: number; name: string; past?: number }[]) => object) {
  const prompts: string[] = [];
  const llm = {
    name: 'fake',
    complete: async (r: { messages: { content: string }[] }) => {
      const text = r.messages[0]!.content;
      prompts.push(text);
      const line = (head: string) => JSON.parse(text.split('\n').find((l) => l.startsWith(head))!.slice(head.length));
      return { text: JSON.stringify(text.includes('お知らせを 1 つ読み') ? read(line('お知らせ: '), text) : everyItem(line('品目: '), pick)), tokensUsed: 1 };
    },
  } as unknown as LlmProvider;
  return { llm, prompts };
}
const EVENT = { kind: 'event', name: '', start: '', end: '', past: '', current: '' };

function setup(store: InventoryStore = new MemoryInventoryStore(), T = 't1', announcements: AnnouncementStore = new MemoryAnnouncementStore(), llm: LlmProvider | null = null) {
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, inventory: SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, businessDays: [0, 1, 2, 3, 4, 5, 6], closedOnHolidays: false } as TenantSettings['company'] };
  const audits: string[] = [];
  const repo = {
    getTenantSettings: async () => settings, listUserGroupIds: async () => [], listTenantIds: async () => [T], listUsers: async () => [],
    appendAudit: async (e: { action: string }) => { audits.push(e.action); },
  } as unknown as Repository;
  const service = new InventoryService({ store, repo });
  let now: LlmProvider | null = llm;
  const events = new InventoryEvents({ service, repo, announcements, llm: async () => now });
  const item = async (name: string, qty: number) => {
    const r = await service.saveItem(T, 'u1', { name, unit: '個', kind: 'sale' });
    assert.ok('item' in r, JSON.stringify(r));
    const m = await service.recordMove(T, 'u1', { kind: 'in', itemId: r.item.id, qty });
    assert.ok(m.ok);
    return r.item.id;
  };
  /** `from` から `to` まで、1 日に `per(日)` ずつ使ったことにする。 */
  const use = async (itemId: string, from: string, to: string, per: (d: string) => number) => {
    const at = (await service.detail(T, itemId))!.stock[0]!;
    const moves = [];
    for (let d = from; d <= to; d = day(1, d)) {
      const n = per(d);
      if (n > 0) moves.push({
        id: randomUUID(), kind: 'out' as const, itemId, lotId: at.lotId, fromLocationId: at.locationId, toLocationId: null, delta: -n, reason: '', purpose: 'sale' as const,
        source: 'manual' as const, sourceId: null, reversalOf: null, batchId: randomUUID(), createdBy: 'u1', createdAt: `${d}T03:00:00.000Z`,
      });
    }
    await store.applyMoves(T, moves);
  };
  const notice = async (a: Partial<NewAnnouncement> & { title: string }, status: 'draft' | 'awaiting' | 'scheduled' | 'published' | 'ended' | 'cancelled' = 'published') => {
    const id = await announcements.create(T, { body: '', startDate: null, endDate: null, publishAt: null, channels: [], texts: {}, mailContactIds: [], createdBy: 'u1', ...a } as NewAnnouncement);
    await announcements.update(T, id, { status });
    return id;
  };
  const row = async (id: string, today = TODAY) => (await service.forecast(T, today)).find((r) => r.itemId === id)!;
  const find = async (name: string) => (await events.list(T, NOW)).filter((e) => e.name === name);
  return { service, store, events, announcements, audits, repo, item, use, notice, row, find, setLlm: (l: LlmProvider | null) => { now = l; } };
}

const between = (d: string, a: string, b: string) => d >= a && d <= b;

/** 去年の行事 → 今年の行事、を通しで確かめる（メモリと PostgreSQL で同じ答えになること）。 */
async function walk(store: InventoryStore, T: string, announcements: AnnouncementStore) {
  const { llm, prompts } = fakeLlm(
    (n, prompt) => (n.title.includes('求人') ? { ...EVENT, kind: 'none' } : { ...EVENT, name: '創業祭', past: prompt.includes('"P1"') ? 'P1' : '' }),
    (items) => ({ items: items.filter((i) => i.name !== '石けん').map((i) => ({ no: i.no, times: 2 })) }),
  );
  const s = setup(store, T, announcements, llm);
  const [cake, wrap, soap] = [await s.item('焼き菓子', 10_000), await s.item('包装紙', 10_000), await s.item('石けん', 10_000)];
  // 焼き菓子は 1 日 10 個、去年の創業祭（1/12〜14）の 3 日だけ 1 日 31 個。包装紙は行事でも 1 日 4 枚のまま
  const [a, b] = ['2026-01-12', '2026-01-14'];
  await s.use(cake, '2025-10-01', day(-1), (d) => (between(d, a, b) ? 31 : 10));
  await s.use(wrap, '2025-10-01', day(-1), () => 4);
  await s.use(soap, '2025-10-01', day(-1), (d) => (between(d, a, b) ? 9 : 1));
  const plain = await s.row(cake);
  await s.notice({ title: '創業祭のお知らせ', body: '焼き菓子を多めに用意します', startDate: a, endDate: b }, 'ended');
  await s.notice({ title: '今年の創業祭', body: '今年も開きます', startDate: '2027-01-20', endDate: '2027-01-22' }, 'scheduled');
  await s.notice({ title: '求人のお知らせ', startDate: '2027-01-11', endDate: '2027-02-28' });
  await s.notice({ title: '下書きのセール', startDate: '2027-01-12', endDate: '2027-01-13' }, 'draft');
  await s.notice({ title: '承認待ちのセール', startDate: '2027-01-12', endDate: '2027-01-13' }, 'awaiting');
  assert.ok(await s.events.sweep(T, NOW) > 0);

  const list = await s.events.list(T, NOW);
  assert.deepEqual(list.map((e) => [e.name, e.startDate, e.endDate, e.kind]), [['創業祭', a, b, 'event'], ['創業祭', '2027-01-20', '2027-01-22', 'event']], '下書き・承認待ち・求人は入らない');
  const [last, next] = list as [EventRecord, EventRecord];
  const of = (e: EventRecord, id: string) => e.items.find((i) => i.itemId === id);
  // 手で計算した値: (31×3) ÷ (10×3) = 3.1。包装紙は (4×3) ÷ (4×3) = 1
  assert.deepEqual([of(last, cake)!.factor, of(last, cake)!.basis, of(last, cake)!.actual], [2, 'guess', 3.1]);
  assert.deepEqual([of(next, cake)!.factor, of(next, cake)!.basis, of(next, cake)!.actual], [3.1, 'past', null]);
  assert.equal(of(next, wrap)!.factor, 1);
  assert.equal(of(next, soap), undefined, '関わりを選ばれなかった品目は、前の行事で出ていても入れない');
  assert.equal(next.sameAs, last.id);
  assert.ok(prompts.some((p) => p.includes('"past":3.1')), '前の実際を手がかりに見せる');

  // ふだんの速さは変わらず、行事の 3 日だけ 3.1 倍。次の 4 週は 10×25 + 31×3 = 343
  const row = await s.row(cake);
  assert.equal(row.dailyUse, plain.dailyUse);
  assert.deepEqual(row.events!.map((e) => [e.text, e.need]), [['創業祭 1/20〜22 は 3.1 倍（去年の実績）', 93]]);
  const usage = (await s.service.usage(T, { today: TODAY })).find((u) => u.itemId === cake)!;
  assert.deepEqual([usage.daily, usage.factor, usage.next4w, usage.nextWeek], [10, 1, 343, 70], '行事は 4 週の倍率に入らず、1 回だけ見込む');
  assert.deepEqual(usage.events, ['創業祭 1/20〜22 は 3.1 倍（去年の実績）']);
  const before = (await s.service.usage(T, { today: TODAY })).find((u) => u.itemId === soap)!;
  assert.ok(!('events' in before) && !('nextWeek' in before));

  // 2 度見回っても増えない
  const n = (await s.events.list(T, NOW)).length;
  assert.equal(await s.events.sweep(T, NOW), 0);
  assert.equal((await s.events.list(T, NOW)).length, n);

  // 品目の詳細に、見立てと実際を出す。行事のあった週に印を付ける
  const detail = (await s.service.detail(T, cake, '2026-02-01'))!;
  assert.deepEqual(detail.events.map((e) => [e.startDate, e.factor, e.actual]), [['2027-01-20', 3.1, null], [a, 2, 3.1]]);
  assert.deepEqual(detail.weekly.filter((w) => w.events).map((w) => [w.week, w.events]), [[a, ['創業祭']]]);

  // 予約を取り消したら外れる。人が戻したら、お知らせに合わせ直さない
  const id = (await announcements.list(T, 50)).find((x) => x.title === '今年の創業祭')!.id;
  await announcements.update(T, id, { status: 'cancelled' });
  await s.events.sweep(T, NOW);
  assert.deepEqual((await s.row(cake)).events, undefined);
  const found = await s.events.find(T, '創業祭', NOW, (e) => e.status === 'cancelled');
  assert.ok('event' in found);
  await s.events.stop(T, 'u1', found.event, false);
  await s.events.sweep(T, NOW);
  assert.equal((await s.row(cake)).events!.length, 1);

  // 「関係ない」と言った品目は外れ、次の回でも入らない
  await s.events.setItem(T, 'u1', (await s.events.list(T, NOW)).at(-1)!, wrap, { related: false, times: null });
  await s.notice({ title: '来年の創業祭', startDate: '2028-01-20', endDate: '2028-01-22' }, 'scheduled');
  s.setLlm(fakeLlm(() => ({ ...EVENT, name: '創業祭', past: 'P2' }), (items) => ({ items: items.map((i) => ({ no: i.no, times: 9 })) })).llm);
  const later = new Date('2027-02-01T09:00:00+09:00');
  await s.events.sweep(T, later);
  const third = (await s.events.list(T, later)).at(-1)!;
  assert.equal(third.startDate, '2028-01-20');
  assert.equal(of(third, wrap), undefined);
  assert.ok(of(third, soap)!.factor! <= 3, '見立ては 3 倍まで');
  return { s, cake };
}

test('前の行事の記録から倍率を計算し、次の同じ行事に使う（メモリの置き場）', async () => { await walk(new MemoryInventoryStore(), 't1', new MemoryAnnouncementStore()); });

dbTest('前の行事の記録から倍率を計算し、次の同じ行事に使う。ほかの会社には見えない（PostgreSQL の置き場）', { url: OWNER, migration: 322, ready: (c) => c.query('select id from inventory_events limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [T, B] = [randomUUID().slice(0, 8), randomUUID().slice(0, 8)].map((x) => `t-iev-${x}`) as [string, string];
  const store = new PostgresInventoryStore(APP);
  const announcements = new PostgresAnnouncementStore(APP);
  try {
    for (const t of [T, B]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    const { s, cake } = await walk(store, T, announcements);
    const [e] = await s.events.list(T, NOW);
    assert.deepEqual(await store.listEvents(B, '2020-01-01'), []);
    assert.deepEqual(await announcements.withPeriod(B, '2020-01-01'), []);
    // ほかの会社として書こうとしても、行事も品目も変わらない
    await store.judgeEventItems(B, e!.id, []).catch(() => undefined);
    await store.setEventItem(B, e!.id, { itemId: cake, factor: 30, basis: 'told', excluded: false }).catch(() => undefined);
    const [after] = await s.events.list(T, NOW);
    assert.deepEqual(after!.items, e!.items);
    // 品目を行ごと消すと、行事の倍率も消える（行事は残る）
    await owner.query('delete from inventory_events where id = $1', [e!.id]);
    assert.equal((await owner.query('select count(*)::int n from inventory_event_items where event_id = $1', [e!.id])).rows[0].n, 0);
  } finally {
    await store.close();
    await (announcements as unknown as { close?: () => Promise<void> }).close?.();
    await owner.query('DELETE FROM tenants WHERE id = any($1)', [[T, B]]).catch(() => undefined);
    await owner.end();
  }
});

test('終わったばかりのセールと休業の日は、ふだんの速さから外す', async () => {
  const { llm } = fakeLlm((n) => (n.title.includes('休業') ? { ...EVENT, kind: 'closed', start: '2026-12-30', end: '2027-01-03' } : { ...EVENT, name: '歳末セール' }), (i) => ({ items: [{ no: i[0]!.no, times: 2 }] }));
  const s = setup(undefined, undefined, undefined, llm);
  const id = await s.item('焼き菓子', 20_000);
  await s.use(id, '2026-09-01', day(-1), (d) => (between(d, '2026-12-30', '2027-01-03') ? 0 : between(d, '2026-12-20', '2026-12-24') ? 40 : 10));
  // いままで: (28 − 5 − 5 日 × 10 + 5 日 × 40) ÷ 28 = 13.57
  assert.equal((await s.row(id)).dailyUse, 13.57);
  await s.notice({ title: '歳末セール', startDate: '2026-12-20', endDate: '2026-12-24' });
  await s.notice({ title: '年末年始の休業のお知らせ', body: '12/30〜1/3 はお休みです。1/4 から営業します', startDate: '2026-12-30', endDate: '2027-01-04' });
  await s.events.sweep('t1', NOW);
  assert.equal((await s.row(id)).dailyUse, 10);
  const u = (await s.service.usage('t1', { today: TODAY }))[0]!;
  assert.deepEqual([u.daily, u.changePct], [10, 0], '前の 4 週との比べでも外す');
  assert.deepEqual((await s.events.list('t1', NOW)).map((e) => [e.kind, e.startDate, e.endDate]), [['event', '2026-12-20', '2026-12-24'], ['closure', '2026-12-30', '2027-01-03']], '実際に休む日だけ');
  // 去年の伸びと曜日の重みも、行事と休業に引きずられない
  await forecastDemand({ store: s.store, llm: null, leadDaysOf: () => 7, openWeekdays: [0, 1, 2, 3, 4, 5, 6] }, 't1', SETTINGS, NOW);
  const f = (await s.store.getItem('t1', id))!.forecast!;
  assert.equal(f.low, 70);
  assert.deepEqual(f.weekdays, [1, 1, 1, 1, 1, 1, 1]);
});

test('先の休業の日は使う量を 0 と数え、その後ろへずらす', async () => {
  const s = setup();
  const id = await s.item('焼き菓子', 20_000);
  await s.use(id, '2026-09-01', day(-1), () => 10);
  const gone = (await s.service.detail('t1', id))!.item.available - 85;
  await s.store.applyMoves('t1', [{ id: randomUUID(), kind: 'out', itemId: id, lotId: null, fromLocationId: (await s.service.detail('t1', id))!.stock[0]!.locationId, toLocationId: null, delta: -gone, reason: '', purpose: 'disposal', source: 'manual', sourceId: null, reversalOf: null, batchId: randomUUID(), createdBy: 'u1', createdAt: NOW.toISOString() }]);
  assert.equal((await s.row(id)).daysLeft, 8);
  const added = await s.events.add('t1', 'u1', { name: '冬休み', startDate: day(3), endDate: day(6), about: '', closed: true }, NOW);
  assert.ok('event' in added && !added.existed);
  const row = await s.row(id);
  assert.deepEqual([row.daysLeft, row.events!.map((e) => [e.text, e.need, e.short])], [12, [['1/13〜16 は休業', 0, 0]]]);
  assert.equal((await s.service.usage('t1', { today: TODAY }))[0]!.next4w, 240);
  const again = await s.events.add('t1', 'u1', { name: '冬の休み', startDate: day(3), endDate: day(6), about: '', closed: true }, NOW);
  assert.ok('event' in again && again.existed, '同じ休みを 2 度入れない');
  assert.ok(s.audits.includes('inventory.event.add'));
});

const ITEM = { id: 'i1', name: '焼き菓子', unit: '個', packUnit: '', packSize: null, status: 'active', low: false, lowThreshold: null, leadDays: null, supplierId: null, reserved: 0, forecast: null } as unknown as InventoryItemView;
const event = (from: number, to: number, factor: number, over: Partial<EventRecord> = {}): EventRecord => ({
  id: `e${from}-${to}-${factor}`, name: '創業祭', detail: '', startDate: day(from), endDate: day(to), kind: 'event', status: 'active', statusBy: null, source: 'secretary', announcementId: null, sameAs: null,
  judgedAt: 'x', judgeTries: 0, triedAt: null, measuredAt: null, createdBy: 'u1', createdAt: 'x', items: [{ itemId: 'i1', factor, basis: 'told', excluded: false, actual: null }], ...over,
});
const cast = (available: number, events: EventRecord[], item: Partial<InventoryItemView> = {}) => forecastItem(
  { ...ITEM, available, onHand: available, ...item }, 280, [], null, SETTINGS, TODAY, undefined, specialOf({ events, today: TODAY, isOpen: () => true, normal: new Map() }, 'i1'),
);

test('行事の終わりまでに足りなくなるなら、始まりの「入荷日数＋7 日」前から発注の案を出す', () => {
  // 1 日 10 個・仕入れに 7 日。12〜14 日後の 3 日が 3 倍 → 終わりまでに 11×10 + 3×30 = 200 個
  const e = [event(12, 14, 3)];
  const row = cast(190, e);
  assert.deepEqual([row.runningOut, row.low, row.eventShort, row.events![0]!.short], [false, false, '創業祭（1/22〜24）', 10]);
  // 目標は、届いてから 2 週間（21 日）使う分と、行事で増える 60 個
  assert.equal(row.proposal!.qty, 210 + 60 - 190);
  assert.match(row.proposal!.reason, /創業祭の終わりまでに足りなくなる見込み。創業祭 1\/22〜24 は 3 倍（聞いた倍率）/);
  assert.equal(cast(200, e).eventShort, undefined, 'ちょうど足りる');
  assert.equal(cast(190, [event(15, 17, 3)]).eventShort, undefined, 'まだ早い');
  assert.equal(cast(190, [event(14, 16, 3)]).eventShort, '創業祭（1/24〜26）');
  assert.equal(cast(190, [event(12, 14, 3, { status: 'cancelled' })]).events, undefined, '中止の行事は数えない');
  // 終売の品目は、仕入れられないので案を出さない
  assert.equal(cast(190, e, { discontinued: { status: 'ended', date: null, successor: '', source: '' } as never }).proposal, null);
  // 重なる行事は大きいほう。かけ合わせない
  assert.equal(cast(1000, [event(12, 14, 3), event(13, 13, 2)]).events!.length, 2);
  assert.equal(cast(199, [event(12, 14, 3), event(13, 13, 2)]).events![0]!.short, 1);
});

test('初めての行事の見立ては、数を 1 つも変えずに、発注の案の理由に書く', () => {
  const guess = (e: EventRecord): EventRecord => ({ ...e, items: e.items.map((i) => ({ ...i, basis: 'guess' as const })) });
  for (const available of [0, 60, 75, 190, 1000]) {
    const plain = cast(available, []);
    const row = cast(available, [guess(event(3, 5, 3))]);
    assert.deepEqual({ ...row, proposal: row.proposal && { ...row.proposal, reason: '' } }, { ...plain, proposal: plain.proposal && { ...plain.proposal, reason: '' } }, `${available} 個`);
    if (row.proposal) assert.equal(row.proposal.reason, `${plain.proposal!.reason}。創業祭（1/13〜15）で多く出るかもしれない（初めての行事なので、この数には入れていない）`);
  }
  // 行事の途中は、増えた分をふだんの使用に含める。終わって実際の倍率を出したら外す
  const now = guess(event(-3, 3, 3));
  assert.deepEqual([skipDaysOf([now], day(-28), TODAY)('i1').size, skipDaysOf([{ ...now, measuredAt: 'x' }], day(-28), TODAY)('i1').size], [0, 4]);
});

test('「あと何日」は、先の日を 1 日ずつ数えた答えと同じ', () => {
  for (const [available, from, to, factor] of [[95, 3, 5, 2.5], [300, 1, 2, 3], [250, 20, 24, 1.7], [45, 2, 4, 0.5], [2000, 5, 9, 3]] as const) {
    let rest = available;
    let days = 0;
    for (; days < 400; days++) { rest -= between(day(days + 1), day(from), day(to)) ? 10 * factor : 10; if (rest < -1e-9) break; }
    assert.equal(cast(available, [event(from, to, factor)]).daysLeft, days, `${available} 個`);
  }
  // 行事が効かなければ、いままでの式と 1 つも変わらない
  for (const available of [0, 5, 70, 75, 1000]) assert.deepEqual(cast(available, [event(3, 4, 2, { items: [] })]), forecastItem({ ...ITEM, available, onHand: available }, 280, [], null, SETTINGS, TODAY));
});

test('ふだんの日は、外した分だけ前へさかのぼる。足りなければ分けて数えない', () => {
  const skip = (n: number) => new Set(Array.from({ length: n }, (_, k) => day(-1 - k)));
  assert.deepEqual([normalWindow(TODAY, new Set(), () => true)!.since, normalWindow(TODAY, new Set(), () => true)!.days], [day(-28), 28]);
  const w = normalWindow(TODAY, skip(3), () => true)!;
  assert.deepEqual([w.since, w.days, w.skipDays.length], [day(-31), 28, 3]);
  assert.equal(normalWindow(TODAY, skip(80), () => true), null);
  // 長い行事の途中では、過去 4 週のまま数える（同じ増え方を 2 回見込まない）
  assert.equal(specialOf({ events: [event(-90, 20, 3)], today: TODAY, isOpen: () => true, normal: new Map() }, 'i1'), undefined);
  // 除いた日のある曜日が、少なく見えないようにする
  const rows = Array.from({ length: 7 }, (_, dow) => ({ dow, qty: dow === 1 ? 60 : 120, days: dow === 1 ? 6 : 12, first: '2026-01-01' }));
  assert.deepEqual(weekdayWeights(rows, [0, 1, 2, 3, 4, 5, 6], TODAY, [12, 6, 12, 12, 12, 12, 12]), [1, 1, 1, 1, 1, 1, 1]);
});

test('読んだ答えは、渡したものと照らしてから使う', async () => {
  const text = { name: '冬の感謝祭のご案内', detail: '感謝祭を行います', startDate: '2027-01-20', endDate: '2027-01-25' };
  const past = [{ id: 'old', name: '感謝祭', startDate: '2026-01-20', endDate: '2026-01-22' }];
  const read = (o: object) => readEvent(fakeLlm(() => ({ ...EVENT, ...o }), () => ({})).llm, text, past, [], TODAY);
  assert.deepEqual(await read({ name: '感謝祭', start: '2027-01-21', end: '2027-01-22', past: 'P1' }), { kind: 'event', name: '感謝祭', startDate: '2027-01-21', endDate: '2027-01-22', sameAs: 'old', duplicateOf: null });
  // お知らせに無い名前・期間の外の日・無い ID は使わない
  assert.deepEqual(await read({ name: '大売り出し', start: '2026-01-21', end: '2027-01-22', past: 'P9', current: 'N1' }), { kind: 'event', name: '冬の感謝祭のご案内', startDate: '2027-01-20', endDate: '2027-01-25', sameAs: null, duplicateOf: null });
  assert.equal((await read({ start: '2027-13-99', end: 'x' }))!.startDate, '2027-01-20');
  assert.equal(await read({ kind: 'ignore' }), null, '決めた種類のほかは読めなかったとみなす');
});

test('品目は全部に答えさせ、答えの無い品目だけを聞き直す。そろわなければ、読めなかったとみなす', async () => {
  const items = ['半袖', '短パン', '電球'].map((name, i) => ({ id: 'abc'[i]!, name, category: '', kind: 'sale' as const }));
  const text = { name: '夏のセール', detail: '', startDate: '2027-07-01', endDate: '2027-07-03' };
  const run = async (list: typeof items, ...answers: object[]) => {
    const asked: number[][] = [];
    const llm = { name: 'fake', complete: async (r: { messages: { content: string }[] }) => {
      asked.push((JSON.parse(r.messages[0]!.content.split('\n').find((l) => l.startsWith('品目: '))!.slice(4)) as { no: number }[]).map((x) => x.no));
      return { text: JSON.stringify(answers[Math.min(asked.length, answers.length) - 1]), tokensUsed: 1 };
    } } as unknown as LlmProvider;
    const got = await pickEventItems(llm, text, list, new Map(), TODAY);
    return { got: got && [...got], asked };
  };
  const row = (no: number, more: boolean, times: unknown) => ({ no, use: '', more, times });
  assert.deepEqual(await run(items, { items: [row(1, true, 2), row(2, true, '9'), row(3, false, 3)] }), { got: [['a', 2], ['b', 3]], asked: [[1, 2, 3]] });
  assert.deepEqual(await run(items, { items: [row(2, false, 1), row(3, false, 1)] }, { items: [row(1, true, 2)] }), { got: [['a', 2]], asked: [[1, 2, 3], [1]] });
  assert.equal((await run(items, { items: [row(2, true, 2)] })).got, null);
  // 品目が多ければ、分けて聞いて合わせる
  const many = Array.from({ length: 150 }, (_, i) => ({ id: `m${i}`, name: `品 ${i}`, category: '', kind: 'sale' as const }));
  const all = await run(many, { items: Array.from({ length: 60 }, (_, i) => row(i + 1, i === 0, 2)) });
  assert.deepEqual([all.got!.map(([id]) => id).sort(), all.asked.map((x) => x.length).sort()], [['m0', 'm120', 'm60'], [30, 60, 60]]);
});

test('秘書に話した行事を入れて、直す。推論が使えなければ、あとで選ぶ', async () => {
  const s = setup();
  const id = await s.item('焼き菓子', 20_000);
  await s.use(id, '2026-09-01', day(-1), () => 10);
  const about = { name: '創業祭', startDate: day(10), endDate: day(12), about: '焼き菓子を安くする', closed: false };
  const first = await s.events.add('t1', 'u1', about, NOW);
  assert.ok('event' in first && !first.event.judgedAt && first.event.items.length === 0);
  assert.equal(await s.events.sweep('t1', NOW), 0, '推論の無い会社では何もしない');
  s.setLlm(fakeLlm(() => ({ ...EVENT, kind: 'none', name: '別の名前' }), (i) => ({ items: [{ no: i[0]!.no, times: 2.5 }] })).llm);
  await s.events.sweep('t1', NOW);
  const [e] = await s.find('創業祭');
  assert.deepEqual([e!.kind, e!.startDate, e!.items.map((i) => [i.factor, i.basis])], ['event', day(10), [[2.5, 'guess']]], '話したとおりの名前と日にちのまま');
  assert.ok('event' in await s.events.add('t1', 'u1', about, NOW) && (await s.find('創業祭')).length === 1);
  // 同じ回のお知らせを後から承認しても、2 回見込まない
  s.setLlm(fakeLlm((_, p) => ({ ...EVENT, name: '創業祭', current: p.includes('"N1"') ? 'N1' : '' }), (i) => ({ items: [{ no: i[0]!.no, times: 3 }] })).llm);
  await s.notice({ title: '創業祭のお知らせ', startDate: day(10), endDate: day(12) });
  await s.events.sweep('t1', NOW);
  assert.equal((await s.events.list('t1', NOW)).filter((x) => x.kind === 'event').length, 1);
  assert.equal((await s.row(id)).events, undefined, '初めての行事の見立ては、数に入れない');
  assert.ok('error' in await s.events.setItem('t1', 'u1', e!, id, { related: true, times: null }), '見立ての数は使わず、何倍くらいかを尋ねる');
  // 倍率・日にち・中止
  assert.deepEqual(await s.events.setItem('t1', 'u1', e!, id, { related: true, times: 4 }), { factor: 4 });
  assert.match((await s.row(id)).events![0]!.text, /創業祭 1\/20〜22 は 4 倍（聞いた倍率）/);
  const moved = await s.events.move('t1', 'u1', (await s.find('創業祭'))[0]!, { startDate: day(15), endDate: day(16) }, NOW);
  assert.ok('id' in moved);
  assert.equal((await s.row(id)).events![0]!.startDate, day(15));
  await s.events.stop('t1', 'u1', (await s.find('創業祭'))[0]!, true);
  assert.equal((await s.row(id)).events, undefined);
  for (const bad of [{ startDate: day(5), endDate: day(4) }, { startDate: 'x', endDate: day(4) }, { startDate: day(-5), endDate: day(-4) }, { startDate: day(1), endDate: day(900) }]) {
    assert.ok('error' in await s.events.add('t1', 'u1', { ...about, name: '別の催し', ...bad }, NOW));
  }
  const other = await s.item('石けん', 10);
  assert.ok('error' in await s.events.setItem('t1', 'u1', e!, other, { related: true, times: null }), '倍率の分からない品目は尋ねる');
});

test('人が延ばした日にちは、お知らせを読み直しても戻さない', async () => {
  const s = setup();
  s.setLlm(fakeLlm(() => ({ ...EVENT, name: '創業祭', start: day(10), end: day(12) }), (i) => ({ items: [{ no: i[0]!.no, times: 2 }] })).llm);
  const id = await s.item('焼き菓子', 20_000);
  await s.use(id, '2026-09-01', day(-1), () => 10);
  await s.notice({ title: '創業祭', startDate: day(10), endDate: day(12) });
  await s.events.sweep('t1', NOW);
  await s.events.move('t1', 'u1', (await s.find('創業祭'))[0]!, { startDate: day(10), endDate: day(14) }, NOW);
  // 別の行事が終わったとき、先の行事を見立て直す
  const { items: _i, ...e } = (await s.find('創業祭'))[0]!;
  await s.store.saveEvent('t1', { ...e, judgedAt: null, triedAt: null, judgeTries: 0 });
  await s.events.sweep('t1', NOW);
  const [after] = await s.find('創業祭');
  assert.deepEqual([after!.startDate, after!.endDate, after!.judgedAt !== null], [day(10), day(14), true]);
});

test('選べなかったら、間をあけて試す', async () => {
  let calls = 0;
  const s = setup(undefined, undefined, undefined, { name: 'fake', complete: async () => { calls++; throw new Error('使えません'); } } as unknown as LlmProvider);
  await s.item('焼き菓子', 10);
  await s.events.add('t1', 'u1', { name: '創業祭', startDate: day(10), endDate: day(12), about: '', closed: false }, NOW);
  assert.equal(calls, 1);
  const at = (min: number) => new Date(NOW.getTime() + min * 60_000);
  await s.events.sweep('t1', at(10));
  assert.equal(calls, 1);
  await s.events.sweep('t1', at(31));
  await s.events.sweep('t1', at(62));
  assert.equal(calls, 2, '2 回目の後は 1 時間あける');
  await s.events.sweep('t1', at(95));
  assert.equal(calls, 3);
});

test('見張りの知らせに、行事の分が足りないことを書く', async () => {
  const s = setup();
  const id = await s.item('焼き菓子', 1_500);
  await s.use(id, day(-130), day(-1), () => 10);
  assert.equal((await s.row(id)).available, 200);
  await s.events.add('t1', 'u1', { name: '創業祭', startDate: day(12), endDate: day(14), about: '', closed: false }, NOW);
  await s.events.setItem('t1', 'u1', (await s.find('創業祭'))[0]!, id, { related: true, times: 4 });
  const sent: { body: string; title: string }[] = [];
  const repo = { ...s.repo, listUsers: async () => [{ id: 'u1', tenantId: 't1', email: 'a@x.example', displayName: '担当', roles: ['admin'], status: 'active' }], getUserSettings: async () => structuredClone(DEFAULT_USER_SETTINGS), listNotifications: async () => sent, createNotification: async (n: { body: string; title: string }) => { sent.push(n); } } as unknown as Repository;
  await new InventoryWatch({ repo, service: s.service }).daily('t1', NOW);
  assert.match(sent[0]!.body, /創業祭（1\/22〜24）の終わりまでに足りなくなる見込み/);
});

test('初めての行事の品目は、14 日前・7 日前と、選んだ次の朝にだけ知らせる', async () => {
  const s = setup();
  const id = await s.item('焼き菓子', 5_000);
  await s.use(id, day(-130), day(-1), () => 10);
  const sent: { body: string; title: string }[] = [];
  const repo = { ...s.repo, listUsers: async () => [{ id: 'u1', tenantId: 't1', email: 'a@x.example', displayName: '担当', roles: ['admin'], status: 'active' }], getUserSettings: async () => structuredClone(DEFAULT_USER_SETTINGS), listNotifications: async () => sent, createNotification: async (n: { body: string; title: string }) => { sent.push(n); } } as unknown as Repository;
  const watch = new InventoryWatch({ repo, service: s.service });
  s.setLlm(fakeLlm(() => ({ ...EVENT, name: '創業祭' }), (i) => ({ items: [{ no: i[0]!.no, times: 3 }] })).llm);
  await s.events.add('t1', 'u1', { name: '創業祭', startDate: day(20), endDate: day(22), about: '', closed: false }, NOW);
  const told: number[] = [];
  for (let n = 0; n <= 21; n++) {
    const had = sent.length;
    await watch.daily('t1', new Date(NOW.getTime() + n * 86_400_000));
    if (sent.length > had) told.push(20 - n);
  }
  assert.deepEqual(told, [14, 7], '始まりまで 14 日と 7 日の朝だけ');
  assert.match(sent[0]!.body, /創業祭（1\/30〜2\/1）で多く出るかもしれないもの（初めての行事なので、発注の数には入れていません。「焼き菓子が 2 倍出る」のように秘書に話すと入ります）\*\*\n- \[焼き菓子\]\(.+\): 使える数 \d+ 個/);
  // 14 日を切ってから選んだ行事は、次の朝に 1 度だけ
  await s.events.add('t1', 'u1', { name: '朝市', startDate: day(5), endDate: day(5), about: '', closed: false }, NOW);
  sent.length = 0;
  for (const h of [2, 26]) await watch.daily('t1', new Date(NOW.getTime() + h * 3_600_000));
  assert.deepEqual(sent.map((x) => /朝市/.test(x.body)), [true]);
});
