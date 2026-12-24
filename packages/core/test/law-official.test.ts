/**
 * @file 給与の表を公式のファイルから作って入れる作り（仕様書 第59.12.5節、ADR-0200）の確かめ。
 *
 * いちばん守りたいのは、間違った数の表を「合格」にしないこと。1 個の数の違い・行の抜け・設例との違い・前の年度の列の違いを
 * 1 つずつ作り、どれも入れられない案になることを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lawEntryReady } from '@m2office/shared';
import {
  bonusFromGrids, bonusFromText, bonusProblems, buildLawTables, changedLaw, compareValues, documentLinks, HttpPageFetcher, LAW_BOOK, lawStamp, lawTableSource, lawTableStates, lawUsed, lawValueHash, LawWatch, LiveLawBook, Law,
  MemoryLawTableStore, MemoryLawWatchStore, mergeLawBook, MockPageFetcher, PayrollService, monthlyFromGrids, monthlyFromText, monthlyProblems, nextId, readGrids,
  type BuiltLawTable, type EnteredLawTable, type LawBook, type LawMeta, type LawTableWanted, type MockSite, type MonthlyValue,
} from '../src/index.js';
import { bonusGrid, bonusText, employmentPage, employmentRows, employmentText, guideText, kenpoGrids, kenpoPage, monthlyGrid, monthlyText, ntaPage, premiumPage, xls, xlsx, type KenpoSample } from './law-files.js';

const bare = <T extends LawMeta>(t: T): Omit<T, keyof LawMeta> => { const { version: _v, source: _s, checkedOn: _c, review: _r, ...rest } = t; return rest; };
const [R8M, R9M] = [LAW_BOOK.withholding.find((t) => t.year === 2026)!, LAW_BOOK.withholding.find((t) => t.year === 2027)!];
const [R8B, R9B] = [LAW_BOOK.bonus.find((t) => t.year === 2026)!, LAW_BOOK.bonus.find((t) => t.year === 2027)!];
const OLD: LawBook = { ...LAW_BOOK, withholding: [R8M], bonus: [R8B] };
const NTA = 'https://www.nta.go.jp/publication/pamph/gensen/zeigakuhyo2027/';
const RATE = 'https://www.kyoukaikenpo.or.jp/about/business/insurance_rate/rate_prefectures/r09/';
const PREMIUM = 'https://www.kyoukaikenpo.or.jp/about/business/insurance_rate/premium_prefectures/r09/';
const WORK = 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/0000108634.html';
const H8 = LAW_BOOK.health.find((t) => t.effectiveFrom === '2026-03')!;
const E8 = LAW_BOOK.employment.find((t) => t.effectiveFrom === '2026-04-01')!;

/** 令和 9 年度の協会けんぽの見本（東京と大阪だけが動く）。 */
const KENPO: KenpoSample = {
  year: 2027, prefectures: { ...H8.prefectures, 東京都: 9.9, 大阪府: 10.6 }, previous: H8.prefectures, care: 1.7, child: 0.3, pension: LAW_BOOK.pension.at(-1)!.rate, grades: LAW_BOOK.grades.at(-1)!.health.map((g) => g.amount),
};
const E9 = { ...bare(E8), effectiveFrom: '2027-04-01', general: 0.0045, totalPerMille: { ...E8.totalPerMille, general: 12.5 } };

const enc = (s: string) => new TextEncoder().encode(s);
const dec = async (b: Uint8Array) => new TextDecoder().decode(b);
type Site = Record<string, string | Uint8Array | (() => Uint8Array)>;
/** 決まったページとファイルを返す口。PDF は文字のまま置く。 */
const reader = (site: Site) => {
  const asked: string[] = [];
  const at = (url: string) => { asked.push(url); const x = site[url]; if (x === undefined) throw new Error(`読めません（404）: ${url}`); return typeof x === 'function' ? x() : x; };
  return { asked, page: async (url: string) => ({ url, html: at(url) as string }), file: async (url: string) => { const x = at(url); return typeof x === 'string' ? enc(x) : x; } };
};
const nta = async (over: Site = {}): Promise<Site> => ({
  [`${NTA}01.htm`]: ntaPage(2027), [`${NTA}data/01-07.xlsx`]: await xlsx([monthlyGrid(bare(R9M))]), [`${NTA}data/01-07.pdf`]: monthlyText(bare(R9M)),
  [`${NTA}data/15-16.xls`]: xls(bonusGrid(bare(R9B))), [`${NTA}data/15-16.pdf`]: bonusText(bare(R9B)), [`${NTA}data/19-22.pdf`]: guideText(), ...over,
});
const TAX: LawTableWanted[] = [{ id: 'withholding', dueOn: '2027-01-01', url: `${NTA}01.htm` }, { id: 'bonus', dueOn: '2027-01-01', url: `${NTA}01.htm` }];
const KEN: LawTableWanted[] = [{ id: 'health', dueOn: '2027-03-01', url: RATE }, { id: 'care', dueOn: '2027-03-01', url: RATE }, { id: 'child', dueOn: '2027-04-01', url: RATE }];
const build = (w: LawTableWanted[], site: Site, book = OLD) => buildLawTables(w, book, reader(site), dec);
const failed = (b: BuiltLawTable) => b.checks.filter((c) => c.state === 'ng').map((c) => c.label);

test('Excel の読み取り: 古い形式（大きい中身・小さい中身）と新しい形式から、同じ値を読む。壊れたもの・パスワード付きは断る', async () => {
  const g = bonusGrid(bare(R9B));
  const cells = (rows: unknown[][]) => rows.map((r) => r.filter((c) => c !== null));
  assert.deepEqual(cells((await readGrids(xls(g)))[0]!.rows), cells(g.rows));
  assert.deepEqual(cells((await readGrids(await xlsx([g])))[0]!.rows), cells(g.rows));
  const small = { name: '小', rows: [['見出しの文', 1.5], [2, '後の文']] };
  assert.deepEqual((await readGrids(xls(small, { small: true })))[0], small);
  await assert.rejects(readGrids(xls(small, { password: true })), /パスワード/);
  const broken = xls(g);
  new DataView(broken.buffer, broken.byteOffset).setUint32(512 + 4 * 10, 10, true); // 自分に戻るつながり
  await assert.rejects(async () => readGrids(broken));
  await assert.rejects(async () => readGrids(broken.slice(0, 700)));
});

test('税額表と賞与の表: Excel と PDF のどちらからも、本体の表と全部の数が同じ値を読む', () => {
  for (const v of [monthlyFromGrids([monthlyGrid(bare(R9M))]), monthlyFromText(monthlyText(bare(R9M)))]) {
    const c = compareValues(v, bare(R9M));
    assert.deepEqual([c.differences, c.count], [[], 2_608]);
    assert.deepEqual(monthlyProblems(v), []);
  }
  for (const v of [bonusFromGrids([bonusGrid(bare(R9B))]), bonusFromText(bonusText(bare(R9B)))]) {
    assert.deepEqual(compareValues(v, bare(R9B)).differences, []);
    assert.deepEqual(bonusProblems(v), []);
  }
  // 本体の前の年の表も、並びの確かめを通る
  assert.deepEqual([monthlyProblems(bare(R8M)), bonusProblems(bare(R8B))], [[], []]);
});

test('案: 2 つのファイルがそろい、確かめがすべて通れば入れられる。前の年との違いは大きいものから並ぶ', async () => {
  const r = reader(await nta());
  const [m, b] = await buildLawTables(TAX, OLD, r, dec);
  assert.deepEqual([m!.error, b!.error, failed(m!), failed(b!)], ['', '', [], []]);
  assert.ok(lawEntryReady(m!) && lawEntryReady(b!));
  assert.deepEqual([m!.version, b!.version], [R9M.version, R9B.version], '本体の表と同じ名前');
  assert.equal(m!.valueHash, lawStamp(R9M));
  assert.deepEqual([m!.files.map((f) => f.name), m!.eyes], [['01-07.xlsx', '01-07.pdf', '19-22.pdf'], []]);
  assert.match(m!.files[0]!.sha256, /^[0-9a-f]{64}$/);
  assert.ok(m!.changed.count > 1_000 && m!.diff.length === 12);
  assert.deepEqual(b!.changed.count, 0, '令和 9 年分の賞与の率は、前の年と同じ');
  assert.equal(r.asked.filter((u) => u.endsWith('19-22.pdf')).length, 1, '同じファイルは 1 度だけ読む');
});

test('案: 1 個の数の違い・行の抜け・設例との違い・年の違いは、どれも入れられない', async () => {
  const swap = (f: (v: MonthlyValue) => void) => { const v = structuredClone(bare(R9M)) as MonthlyValue; f(v); return v; };
  const one = async (over: Site, dueOn = '2027-01-01') => (await build([{ ...TAX[0]!, dueOn }], await nta(over)))[0]!;
  const bent = swap((v) => { v.rows[100]!.ko[2]! += 10; });
  assert.deepEqual(failed(await one({ [`${NTA}data/01-07.pdf`]: monthlyText(bent) })), ['2 つの公式のファイルの突き合わせ']);
  const gap = swap((v) => { v.rows.splice(80, 1); });
  assert.deepEqual(failed(await one({ [`${NTA}data/01-07.pdf`]: monthlyText(gap), [`${NTA}data/01-07.xlsx`]: await xlsx([monthlyGrid(gap)]) })), ['行と額の並び']);
  assert.deepEqual(failed(await one({ [`${NTA}data/19-22.pdf`]: guideText(6_870) })), ['公式の計算例']);
  assert.deepEqual(failed(await one({ [`${NTA}data/19-22.pdf`]: '設例の書き方が変わった' })), ['公式の計算例']);
  assert.deepEqual(failed(await one({}, '2028-01-01')), ['効き始め']);
  // 片方しか読めなければ、数が多いので案にしない（人に 2,608 個を見比べさせない）
  const lone = await one({ [`${NTA}data/01-07.pdf`]: '読めない文字' });
  assert.match(lone.error, /PDF を読めませんでした/);
  assert.deepEqual([lone.value, lawEntryReady(lone)], [null, false]);
});

test('協会けんぽ: ページと保険料額表を突き合わせ、3 つの表を作る。前の年度の列が左右どちらでも、見出しの年で選ぶ', async () => {
  for (const flip of [false, true]) {
    const all = await build(KEN, { [RATE]: kenpoPage(KENPO, flip), [PREMIUM]: premiumPage, 'https://www.kyoukaikenpo.or.jp/assets/ippan.xlsx': await xlsx(kenpoGrids(KENPO)) });
    assert.deepEqual(all.map((b) => [b.error, failed(b), b.eyes.length, lawEntryReady(b)]), all.map(() => ['', [], 0, true]));
    assert.deepEqual(all.map((b) => b.value), [{ effectiveFrom: '2027-03', prefectures: KENPO.prefectures }, { effectiveFrom: '2027-03', rate: 1.7 }, { effectiveFrom: '2027-04', rate: 0.3 }]);
    assert.deepEqual([all[0]!.changed, all[0]!.diff.map((d) => d.label).sort()], [{ count: 2, of: 47 }, ['大阪府', '東京都']]);
  }
});

test('協会けんぽ: 額が率と合わない・ページと違う・前の年度の列が本体と違うときは入れられない。Excel が無ければ 47 個を見比べる', async () => {
  const book = 'https://www.kyoukaikenpo.or.jp/assets/ippan.xlsx';
  const site = (k: KenpoSample, excel?: Uint8Array): Site => ({ [RATE]: kenpoPage(k), [PREMIUM]: premiumPage, ...(excel ? { [book]: excel } : {}) });
  const health = async (s: Site) => (await build([KEN[0]!], s))[0]!;
  const alone = await health(site(KENPO));
  assert.deepEqual([alone.eyes.length, alone.eyes.find((e) => e.id === '東京都')!.value, lawEntryReady(alone)], [47, '9.9%', true]);
  assert.ok(alone.checks.some((c) => c.state === 'warn' && c.label === '公式のファイルが 1 つだけ'));
  const wrong = kenpoGrids(KENPO); wrong[12]!.rows[20]![4] = 1;
  assert.equal((await health(site(KENPO, await xlsx(wrong)))).eyes.length, 47, '額の合わない Excel は使わない');
  assert.deepEqual(failed(await health(site(KENPO, await xlsx(kenpoGrids({ ...KENPO, prefectures: { ...KENPO.prefectures, 東京都: 9.8 } }))))), ['2 つの公式のファイルの突き合わせ']);
  assert.deepEqual(failed(await health(site({ ...KENPO, previous: { ...KENPO.previous, 京都府: 1 } }))), ['前の年度の列']);
  const grade = await health(site(KENPO, await xlsx(kenpoGrids({ ...KENPO, grades: [...KENPO.grades, 1_500_000] }))));
  assert.ok(lawEntryReady(grade) && grade.checks.some((c) => c.state === 'warn' && c.label === '標準報酬月額の等級'), '等級表は本体で直すと知らせる');
  // 大きく変わったら、先頭に出して知らせる
  assert.ok((await health(site({ ...KENPO, prefectures: { ...KENPO.prefectures, 東京都: 11 } }))).checks.some((c) => c.label === '前の版との違い' && c.state === 'warn'));
});

test('雇用保険: ファイルが 1 つだけなので、15 個の数をすべて見比べる。前の年度の行と足し算が合わなければ入れられない', async () => {
  const want: LawTableWanted[] = [{ id: 'employment', dueOn: '2027-04-01', url: WORK }];
  const one = async (now: typeof E9, before = employmentRows(E8)) => (await build(want, { [WORK]: employmentPage(2027), 'https://www.mhlw.go.jp/content/9.pdf': employmentText(2027, employmentRows(now), before) }))[0]!;
  const ok = await one(E9);
  assert.deepEqual([ok.error, ok.value, ok.eyes.length, lawEntryReady(ok)], ['', E9, 15, true]);
  assert.deepEqual(failed(await one(E9, { ...employmentRows(E8), 一般の事業: [6, 6, 3.5] })), ['前の年度の行']);
  const text = employmentText(2027, employmentRows(E9), employmentRows(E8)).replace('12.5/1,000', '12.6/1,000');
  assert.match((await build(want, { [WORK]: employmentPage(2027), 'https://www.mhlw.go.jp/content/9.pdf': text }))[0]!.error, /足し算が合いません/);
  assert.match((await build(want, { [WORK]: employmentPage(2026) }))[0]!.error, /PDF が見つかりません/);
});

const entered = (over: Partial<EnteredLawTable> = {}): EnteredLawTable => ({ table: 'withholding', effectiveOn: '2027-01-01', version: R9M.version, value: bare(R9M), source: NTA, checkedOn: '2026-12-24', how: '確かめた', ...over });

test('計算に使う表: 入れると計算が新しい表になり、前の年は変わらない。本体に同じ版が入れば本体を使い、値の違いを知らせる', async () => {
  let rows: EnteredLawTable[] = [];
  let fail = false;
  const live = new LiveLawBook(async () => { if (fail) throw new Error('つながらない'); return rows; }, OLD);
  const law = new Law(live.book);
  const tax = (day: string) => law.withholding(356_600, 'ko', 2, day);
  const before = tax('2026-06-25')!.value.tax;
  await live.refresh();
  assert.notEqual(tax('2027-06-25')?.table.version, R9M.version);
  rows = [entered()];
  assert.equal(await live.refresh(), true);
  assert.deepEqual([tax('2027-06-25')!.value.tax, tax('2027-06-25')!.table.review.status, tax('2026-06-25')!.value.tax], [6_860, 'verified', before]);
  assert.equal(await live.refresh(), false, '変わっていなければ組み直さない');
  fail = true;
  await assert.rejects(live.refresh());
  assert.equal(tax('2027-06-25')!.value.tax, 6_860, '読めなくても、前の表のまま使う');
  fail = false; rows = [];
  await live.refresh();
  assert.notEqual(tax('2027-06-25')?.table.version, R9M.version);
  assert.deepEqual(LAW_BOOK.withholding.length, 2, '本体の並びを変えない');
  assert.deepEqual(mergeLawBook(LAW_BOOK, [entered()]).overlaps, [{ table: 'withholding', effectiveOn: '2027-01-01', same: true }]);
  const other = mergeLawBook(LAW_BOOK, [entered({ value: { ...bare(R9M), extraDependentDeduction: 1 } })]);
  assert.deepEqual([other.overlaps[0]!.same, other.book.withholding.find((t) => t.year === 2027)!.extraDependentDeduction], [false, R9M.extraDependentDeduction]);
});

test('計算したあとで表が変わったか: 取り下げと中身の直しを見つける。指紋の無い前の回は、版の名前だけで見る', () => {
  const used = (stamp?: string) => ({ [R9M.version]: { version: R9M.version, ...(stamp ? { stamp } : {}) } });
  assert.equal(changedLaw(LAW_BOOK, used(lawStamp(R9M)), '2027-01-25'), null);
  assert.equal(changedLaw(OLD, used(lawStamp(R9M)), '2027-01-25'), R9M.version);
  assert.equal(changedLaw(LAW_BOOK, used('違う指紋'), '2027-01-25'), R9M.version);
  assert.equal(changedLaw(LAW_BOOK, used(), '2027-01-25'), null);
  assert.equal(lawValueHash({ a: 1, b: [2] }), lawValueHash({ b: [2], a: 1 }));
});

test('給与の確定: 前の年度の表で計算したあとに新しい年度の表が入ったら、計算し直してもらう', () => {
  const E = LAW_BOOK.employment.at(-1)!;
  const E9 = { ...E, version: '雇用保険料率 令和9年度（見本）', effectiveFrom: '2027-04-01' };
  const next: LawBook = { ...LAW_BOOK, employment: [...LAW_BOOK.employment, E9] };
  const before = { [E.version]: lawUsed(LAW_BOOK, E) };
  assert.equal(before[E.version]!.next, '');
  assert.equal(changedLaw(LAW_BOOK, before, '2027-04-25'), null);
  assert.equal(changedLaw(next, before, '2027-04-25'), E.version, '4 月に払う回は止まる');
  assert.equal(changedLaw(next, before, '2027-03-25'), null, 'まだ効いていない表では止めない');
  assert.equal(changedLaw(next, { [E.version]: lawUsed(next, E) }, '2027-04-25'), null, '計算し直せば、また止まることはない');
});

test('給与の確定: 計算したあとで表が取り下げられていたら、確定せずに計算し直してもらう', async () => {
  const run = { id: 'r', kind: 'monthly', status: 'draft', checks: [], payDate: '2027-01-25', law: { [R9M.version]: { version: R9M.version, source: '', reviewed: true, stamp: lawStamp(R9M) } } };
  const store = { getRun: async () => run, listSlips: async () => { throw new Error('確定へ進んだ'); } };
  const confirm = (law: LawBook) => new PayrollService({ store, law } as unknown as ConstructorParameters<typeof PayrollService>[0]).confirm('t', 'u', 'r');
  const stopped = await confirm(OLD);
  assert.ok('error' in stopped && /計算したあとで変わりました。計算し直して/.test(stopped.error));
  await assert.rejects(confirm(LAW_BOOK), '同じ表なら、先へ進む');
});

test('書き出し: そのまま本体に置ける。中身は入れた表と同じで、出どころと確かめ方が付く', () => {
  const f = lawTableSource({ table: 'withholding', effectiveOn: '2027-01-01', version: R9M.version, source: NTA, files: [{ name: 'a', url: `${NTA}a`, sha256: 'f'.repeat(64), size: 1 }] }, bare(R9M), '公式の計算例', '2026-12-24');
  assert.equal(f.name, 'withholding-2027.ts');
  assert.match(f.text, /^\/\*\*\n \* @file /);
  const body = /export const WITHHOLDING_R9: WithholdingMonthly = (\{[^]*\});\n$/.exec(f.text)![1]!;
  const { review, version, source, checkedOn, ...value } = new Function(`return ${body}`)() as Record<string, unknown>;
  assert.deepEqual([value, version, source, checkedOn, review], [bare(R9M), R9M.version, NTA, '2026-12-24', { status: 'verified', on: '2026-12-24', how: '公式の計算例' }]);
});

test('見回り: 公開された表の案を置き、入れると計算に効いて「対応した」になる。取り下げた後は、もう一度案を作る', async () => {
  const pages: MockSite = {
    [RATE]: { body: kenpoPage(KENPO) }, [PREMIUM]: { body: premiumPage },
    'https://www.kyoukaikenpo.or.jp/assets/ippan.xlsx': { body: '', bytes: await xlsx(kenpoGrids(KENPO)), contentType: 'application/octet-stream' },
  };
  const [store, entries] = [new MemoryLawWatchStore(), new MemoryLawTableStore()];
  const live = new LiveLawBook(() => entries.active(), LAW_BOOK);
  const watch = new LawWatch({ store, entries, fetcher: new MockPageFetcher(pages), sources: [], now: () => new Date('2027-02-12T00:00:00Z'), ai: async () => ({ reason: '鍵が無い' }), book: live.book, tables: async (day) => lawTableStates(live.book, [], day) });
  await watch.run('manual', '');
  const drafts = await entries.entries();
  assert.deepEqual(drafts.map((e) => [e.table, e.state, e.error, lawEntryReady(e)]).sort(), [['care', 'draft', '', true], ['child', 'draft', '', true], ['health', 'draft', '', true]]);
  const health = drafts.find((e) => e.table === 'health')!;
  assert.ok(store.rows.some((c) => c.sourceId === nextId('health', '2027-03-01') && c.status === 'open'));
  assert.equal(await entries.enter(health.id, '古い案の指紋', { id: 'a', name: 'A' }, '', false), false);
  assert.equal(await entries.enter(health.id, health.valueHash, { id: 'a', name: 'A' }, '確かめた', false), true);
  await live.refresh(); await watch.settle();
  assert.equal(store.rows.find((c) => c.sourceId === nextId('health', '2027-03-01'))!.status, 'done');
  assert.equal(new Law(live.book).healthRate('東京都', '2027-03')!.value, 9.9);
  // 入れた表は、次の見回りで上書きしない
  await watch.run('manual', '');
  assert.equal((await entries.entry(health.id))!.state, 'active');
  assert.equal(await entries.withdraw(health.id, { id: 'a', name: 'A' }, '誤り'), true);
  await live.refresh(); await watch.run('manual', '');
  assert.deepEqual((await entries.entries()).filter((e) => e.table === 'health').map((e) => e.state).sort(), ['draft', 'withdrawn']);
});

test('見回り: 公式のサイトの外へのリンクは読まない。案を作れなくても、わけを残して見回りを終える', async () => {
  const pages: MockSite = { [RATE]: { body: kenpoPage(KENPO) }, [PREMIUM]: { body: '<ul><li><a href="https://files.example/x.xlsx">都道府県別</a></li></ul>' }, 'https://files.example/x.xlsx': { body: '', bytes: await xlsx(kenpoGrids(KENPO)) } };
  const [store, entries, fetcher] = [new MemoryLawWatchStore(), new MemoryLawTableStore(), new MockPageFetcher(pages)];
  await new LawWatch({ store, entries, fetcher, sources: [], now: () => new Date('2027-02-12T00:00:00Z'), ai: async () => ({ reason: '鍵が無い' }), book: LAW_BOOK }).run('manual', '');
  assert.ok(!fetcher.requested.some((u) => new URL(u).hostname === 'files.example'));
  assert.match((await entries.entries()).find((e) => e.table === 'health')!.checks.find((c) => c.state === 'warn')!.detail, /公式のサイトの外/);
  assert.ok((await store.lastRun())!.finishedAt);
});

test('2 人の確かめ: 入れた本人は確かめられない。1 人だけになったら本人でよい。案に戻せる', async () => {
  const s = new MemoryLawTableStore();
  const [b] = await build([KEN[1]!], { [RATE]: kenpoPage(KENPO) });
  await s.saveDraft(b!, new Date());
  const id = s.rows[0]!.id;
  await s.enter(id, b!.valueHash, { id: 'a', name: 'A' }, '', true);
  assert.deepEqual([(await s.active()).length, await s.saveDraft(b!, new Date())], [0, false], '確かめるまで計算に使わず、案で上書きしない');
  assert.equal(await s.confirm(id, { id: 'a', name: 'A' }, false), false);
  assert.equal(await s.sendBack(id), true);
  await s.enter(id, b!.valueHash, { id: 'a', name: 'A' }, '', true);
  assert.equal(await s.confirm(id, { id: 'b', name: 'B' }, false), true);
  assert.equal((await s.active()).length, 1);
});

test('資料のリンク: 行の文字と一緒に取り出し、中継の住所や http は拾わない', () => {
  const got = documentLinks('<table><tr><td>月額表</td><td><a href="a.pdf">PDF</a></td><td><a href="b.XLS?v=1">Excel</a></td></tr></table><p><a href="http://x.example/c.pdf">c</a><a href="d.html">d</a><a>e</a></p>', 'https://www.nta.go.jp/x/01.htm');
  assert.deepEqual(got, [{ url: 'https://www.nta.go.jp/x/a.pdf', kind: 'pdf', text: '月額表 PDF' }, { url: 'https://www.nta.go.jp/x/b.XLS?v=1', kind: 'sheet', text: '月額表 PDF Excel' }]);
  assert.ok(HttpPageFetcher);
});
