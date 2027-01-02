/**
 * @file 制度の見張りの運営の API（仕様書 第59.4節〜第59.7節）の確かめ。
 *
 * 処理できるのは運営管理者だけ、公式のページと見比べた印が無ければ表に入れない、案の段階は「予定」で入れる、
 * 開発に回す・まとめて片付ける・知らせ（急ぐものと月のまとめ）、給与の表の案を入れる・もう 1 人が確かめる・取り下げる、会社に知らせる文を直して知らせる・取り下げる、を見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedLaw, createLogger, LAW_BOOK, lawTableStates, lawValueHash, LawWatch, LiveLawBook, MemoryLawBulletinStore, MemoryLawTableStore, MemoryLawWatchStore, MockPageFetcher, type BuiltLawTable, type NewLawChange, type Operator, type OpsStore } from '@m2office/core';
import type { TaxRateEntry } from '@m2office/shared';
import { opsApp } from '../src/ops/app.js';
import { lawWatchScheduled, notifyLawWatch, opsLawWatch } from '../src/ops/law-watch.js';

const log = createLogger({ service: 'test', level: 'error', format: 'json', write: () => undefined });
const config = { login: null, googleDomains: [] as string[], devLogin: true, cookieSecure: false, sessionTtlHours: 12 };
const OPS = { host: 'ops.lvh.me:3100', 'content-type': 'application/json' };
const change = (id: string, over: Partial<NewLawChange> = {}): NewLawChange => ({
  id, dedupeKey: id, sourceId: 'nta', kind: 'numbers', title: '引下げ', what: '税率が 1% になる', quote: 'x', url: 'https://www.nta.go.jp/x.htm', publishedOn: '2026-12-18', stage: 'promulgated',
  from: '2031-04-01', to: '2033-03-31', boundary: '', audience: '', areas: ['sales'], taxRows: [{ category: 'food', rate: 2, from: '2031-04-01', to: '2033-03-31' }], unverified: [], ...over,
});

async function setup() {
  const ops = [
    { id: 'op-admin', email: 'admin@ops.example', displayName: '管理', role: 'admin', status: 'active', createdAt: '', lastLoginAt: null },
    { id: 'op-two', email: 'two@ops.example', displayName: '副', role: 'admin', status: 'disabled', createdAt: '', lastLoginAt: null },
    { id: 'op-mon', email: 'mon@ops.example', displayName: '監視', role: 'monitor', status: 'active', createdAt: '', lastLoginAt: null },
  ] as Operator[];
  let rows: (TaxRateEntry & { sourceUrl: string; checkedOn: string | null })[] = [];
  const audits: string[] = [];
  const store = {
    findOperatorByEmail: async (e: string) => ops.find((o) => o.email === e) ?? null,
    createSession: async (operatorId: string) => ({ token: operatorId, session: { id: operatorId, operatorId, csrfToken: 'c', expiresAt: '', verified: true } }),
    findSession: async (t: string) => ({ session: { id: t, operatorId: t, csrfToken: 'c', expiresAt: '', verified: true }, operator: ops.find((o) => o.id === t)! }),
    audit: async (_o: string, a: string) => { audits.push(a); },
    listTaxRates: async () => rows, saveTaxRates: async (r: typeof rows) => { rows = r; }, salesDraftCount: async () => 0, taxRateNotice: async () => 2,
    activeAdminCount: async () => ops.filter((o) => o.role === 'admin' && o.status === 'active').length,
  } as unknown as OpsStore;
  const lawStore = new MemoryLawWatchStore();
  const entries = new MemoryLawTableStore();
  const live = new LiveLawBook(() => entries.active());
  const bulletins = new MemoryLawBulletinStore();
  const watch = new LawWatch({ store: lawStore, bulletins, fetcher: new MockPageFetcher({}), sources: [], ai: async () => ({ reason: 'x' }), book: live.book, tables: async (day) => lawTableStates(live.book, [], day) });
  const app = opsApp({ store, config, log, lawWatch: { watch, store: lawStore, hand: { entries, live }, bulletins, scheduled: false } });
  const as = (who: string) => async (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const res = await app.request(`/v1/ops/law-watch${path}`, { method, headers: { ...OPS, cookie: `m2o_ops_session=${who}`, 'x-csrf-token': 'c' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() as Record<string, never> & { error?: string; planned?: boolean; changes: { id: string; taxCheck: { before: number; state: string }[] }[]; tables: unknown[] } };
  };
  return { app, store, lawStore, entries, live, bulletins, watch, audits, second: () => { ops[1]!.status = 'active'; }, admin: as('op-admin'), two: as('op-two'), mon: as('op-mon'), rows: () => rows };
}

test('制度の見張り: 見るのは監視のロールもできる。動かす・処理する・表に入れるのは運営管理者だけ', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1'));
  const got = await s.mon('');
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.changes[0]!.taxCheck.map((x) => x.state), ['new']);
  assert.ok(got.body.tables.length >= 8);
  for (const p of ['/run', '/sweep', '/changes/c1/status', '/changes/c1/reflect']) assert.equal((await s.mon(p, { status: 'done', checked: true })).status, 403);
  assert.equal((await s.admin('/run', {})).status, 202);
  await s.watch.settled();
  assert.ok(s.audits.includes('law.watch_run'));
});

test('表に入れる: 見比べた印が要る。公布されたものは確定で入り、出典と確認した日が付き、変更は対応済みになる', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1'));
  assert.equal((await s.admin('/changes/c1/reflect', {})).status, 400);
  assert.equal(s.rows().length, 0);
  const r = await s.admin('/changes/c1/reflect', { checked: true });
  assert.deepEqual([r.status, r.body.planned], [200, false]);
  const added = s.rows().find((x) => x.rate === 2)!;
  assert.deepEqual([added.from, added.to, added.planned ?? false, added.sourceUrl], ['2031-04-01', '2033-03-31', false, 'https://www.nta.go.jp/x.htm']);
  assert.match(added.checkedOn!, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(s.rows().length > 1, '同梱の行を残す');
  assert.equal((await s.lawStore.change('c1'))!.status, 'done');
  assert.equal((await s.admin('/changes/c1/reflect', { checked: true })).status, 400);
  assert.equal((await s.admin('/changes/none/reflect', { checked: true })).status, 404);
});

test('表に入れる: 案の段階は「予定」で入れ、未処理のまま残す。決まったら同じ行を確定にする', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('p', { stage: 'plan' }));
  assert.equal((await s.admin('/changes/p/reflect', { checked: true })).body.planned, true);
  assert.equal(s.rows().find((x) => x.rate === 2)!.planned, true);
  assert.equal((await s.lawStore.change('p'))!.status, 'open');
  await s.lawStore.addChange(change('q'));
  await s.admin('/changes/q/reflect', { checked: true });
  const two = s.rows().filter((x) => x.rate === 2);
  assert.deepEqual([two.length, two[0]!.planned ?? false], [1, false]);
});

test('関係なしにはわけが要る。戻せる', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1'));
  assert.equal((await s.admin('/changes/c1/status', { status: 'ignored', note: ' ' })).status, 400);
  assert.equal((await s.admin('/changes/c1/status', { status: 'x' })).status, 400);
  assert.equal((await s.admin('/changes/c1/status', { status: 'ignored', note: '酒類だけの話' })).status, 200);
  assert.deepEqual([(await s.lawStore.change('c1'))!.status, (await s.lawStore.change('c1'))!.handledBy], ['ignored', '管理']);
  await s.admin('/changes/c1/status', { status: 'open' });
  assert.equal((await s.lawStore.change('c1'))!.handledBy, '');
});

test('開発に回す: 指示文が付き、「対応待ち」に残る。直す前に「対応した」にするときは、わけが要る', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1')); await s.lawStore.addChange(change('n1', { kind: 'notice', taxRows: [] }));
  const view = async () => (await s.admin('')).body.changes as unknown as { id: string; code: string; status: string; dev: { text: string; issueUrl: string | null } | null }[];
  const c1 = (await view()).find((c) => c.id === 'c1')!;
  assert.ok(c1.dev!.text.includes(c1.code) && c1.dev!.text.includes('第15.1.1節'));
  assert.match(c1.dev!.issueUrl!, /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/new\?/);
  assert.equal((await s.admin('/changes/c1/status', { status: 'done' })).status, 400, '数の変更');
  assert.equal((await s.admin('/changes/n1/status', { status: 'done' })).status, 200, '知らせるだけは、読んだだけでよい');
  assert.equal((await view()).find((c) => c.id === 'n1')!.dev, null);
  assert.equal((await s.admin('/changes/c1/status', { status: 'dev' })).status, 200);
  assert.equal((await view()).find((c) => c.id === 'c1')!.status, 'dev');
  assert.equal((await s.admin('/changes/c1/status', { status: 'done', note: ' ' })).status, 400);
  assert.equal((await s.admin('/changes/c1/status', { status: 'done', note: '計算に影響しない' })).status, 200);
  assert.equal((await s.admin('/changes/none/status', { status: 'dev' })).status, 404);
});

test('まとめて片付ける: 画面に出ていて、片付けてよいと決まったものだけ。ほかは残す', async () => {
  const s = await setup();
  const t = { verdict: 'unrelated' as const, why: '港の名前だけ', quote: 'x', areas: [], readAll: true, articles: [], clear: true, hold: '' };
  for (const id of ['a', 'b', 'c', 'd']) await s.lawStore.addChange(change(id, { kind: 'law', taxRows: [] }));
  await s.lawStore.saveTriage('a', t); await s.lawStore.saveTriage('b', { ...t, clear: false, hold: '全部は読めませんでした' }); await s.lawStore.saveTriage('d', t);
  const r = await s.admin('/sweep', { ids: ['a', 'b', 'c'] });
  assert.equal((r.body as unknown as { count: number }).count, 1);
  assert.deepEqual(await Promise.all(['a', 'b', 'c', 'd'].map(async (id) => (await s.lawStore.change(id))!.status)), ['auto', 'open', 'open', 'open']);
  assert.equal((await s.lawStore.change('a'))!.statusNote, '港の名前だけ');
  assert.ok(s.audits.includes('law.watch_sweep'));
  assert.equal(((await s.admin('/sweep', {})).body as unknown as { count: number }).count, 0);
});

test('知らせ: 月のまとめは月に 1 度。急ぐものは見つけた回と毎週月曜。送れなければ次に送り直す', async () => {
  const s = await setup();
  const sent: { title: string; body: string }[] = [];
  const send = async (t: { title: string; body: string }) => { sent.push(t); };
  const at = (day: string) => notifyLawWatch(s.watch, s.lawStore, s.store, send, new Date(`${day}T00:00:00Z`));
  await assert.rejects(notifyLawWatch(s.watch, s.lawStore, s.store, async () => { throw new Error('届かない'); }, new Date('2026-12-18T00:00:00Z')));
  assert.equal(await at('2026-12-18'), true);
  assert.match(sent[0]!.title, /2026 年 12 月のまとめ/);
  assert.equal(await at('2026-12-18'), false);
  // 急がないものは、見つけた回には知らせない
  await s.lawStore.addChange(change('far'));
  assert.equal(await at('2026-12-22'), false);
  await s.lawStore.addChange(change('near', { what: '控除の額が変わる', from: '2027-01-01' }));
  assert.equal(await at('2026-12-22'), true);
  assert.match(sent[1]!.body, /確かめるもの（1 件）\n・控除の額が変わる/);
  assert.equal(await at('2026-12-23'), false, '同じものを毎日知らせない');
  assert.equal(await at('2026-12-28'), true, '月曜');
  // 表を足すたびに直さずに済むよう、どの表も古くなっている遠い先の月曜（1 月 9 日。2 日にまとめを送った後）で確かめる
  await at('2040-01-02');
  assert.equal(await at('2040-01-09'), true);
  assert.match(sent.at(-1)!.body, /更新待ちの法令の表[^]*源泉徴収税額表/);
});

test('運営の AI: 鍵が無い・上限に達した・復号できないときは、わけを残して使わない', async () => {
  const lawStore = new MemoryLawWatchStore();
  const make = (env: Record<string, string>, over: object = {}) => {
    const store = { platformAiKeyEnc: async () => null, platformAiSettings: async () => ({ platformCapJpy: 100 }), platformAiTotal: async () => 100, ...over } as unknown as OpsStore;
    const w = opsLawWatch({ store, lawStore, box: { decrypt: () => { throw new Error('x'); } }, env, log }) as unknown as { deps: { ai: () => Promise<{ reason?: string }> } };
    return w.deps.ai();
  };
  assert.match((await make({})).reason!, /運営の鍵が無い/);
  assert.match((await make({ GEMINI_API_KEY: 'k' })).reason!, /上限に達した/);
  assert.match((await make({}, { platformAiKeyEnc: async () => 'enc' })).reason!, /復号できない/);
  assert.equal((await make({ GEMINI_API_KEY: 'k' }, { platformAiTotal: async () => 0 })).reason, undefined);
});

test('運営の AI: 残高がなくなったら運営に知らせる印を付け、答えが返れば外す', async () => {
  const marks: boolean[] = [];
  const store = { platformAiKeyEnc: async () => null, platformAiSettings: async () => ({ platformCapJpy: null }), platformAiTotal: async () => 0, markPlatformBalance: async (e: boolean) => { marks.push(e); } } as unknown as OpsStore;
  const w = opsLawWatch({ store, lawStore: new MemoryLawWatchStore(), box: { decrypt: (v: string) => v }, env: { GEMINI_API_KEY: 'k' }, log }) as unknown as
    { deps: { ai: () => Promise<{ llm: { complete: (r: object) => Promise<{ text: string }> } }> } };
  const { llm } = await w.deps.ai();
  const original = globalThis.fetch;
  const ask = () => llm.complete({ tier: 'fast', messages: [{ role: 'user', content: 'x' }] });
  try {
    globalThis.fetch = (async () => new Response('{}', { status: 402 })) as typeof fetch;
    await assert.rejects(ask());
    await assert.rejects(ask());
    globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: 'はい' }, finish_reason: 'stop' }] }), { status: 200 })) as typeof fetch;
    assert.equal((await ask()).text, 'はい');
  } finally { globalThis.fetch = original; }
  assert.deepEqual(marks, [true, false]);
});

test('定時の見回りは本番だけ。開発では M2O_LAW_WATCH=on のときだけ、本番でも off で止められる', () => {
  assert.deepEqual([{}, { NODE_ENV: 'production' }, { M2O_LAW_WATCH: 'on' }, { NODE_ENV: 'production', M2O_LAW_WATCH: 'off' }].map((e) => lawWatchScheduled(e as Record<string, string>)), [false, true, true, false]);
});

/** 介護保険料率の案（公式のファイルが 1 つだけで、1 個の数を見比べる形）。 */
const draft = (over: Partial<BuiltLawTable> = {}): BuiltLawTable => {
  const value = { effectiveFrom: '2031-03', rate: 1.9 };
  return {
    table: 'care', effectiveOn: '2031-03-01', version: '協会けんぽ 介護保険料率 令和13年度', value, valueHash: lawValueHash(value), source: 'https://www.kyoukaikenpo.or.jp/r13/', files: [],
    checks: [{ state: 'ok', label: '効き始め', detail: '2031-03-01 から' }], changed: { count: 1, of: 1 }, diff: [], eyes: [{ id: '介護保険料率', label: '介護保険料率', value: '1.9%' }], error: '', ...over,
  };
};
type Entry = { id: string; state: string; ready: boolean; confirmable: boolean; valueHash: string; changeSource: string };
async function withDraft(over: Partial<BuiltLawTable> = {}) {
  const s = await setup();
  await s.entries.saveDraft(draft(over), new Date());
  await s.lawStore.addChange(change('care', { dedupeKey: 'table:care:2031-03-01', sourceId: 'next:care:2031-03-01', taxRows: [], what: '次の版が公開されました' }));
  const e = s.entries.rows[0]!;
  const entry = async (who = s.admin) => ((await who('')).body as unknown as { entries: Entry[] }).entries.find((x) => x.id === e.id)!;
  const care = () => s.live.book.care.find((t) => t.effectiveFrom === '2031-03')?.rate;
  return { ...s, e, entry, care, seen: { checked: true, hash: e.valueHash, eyes: ['介護保険料率'] }, at: `/tables/${e.id}` };
}

test('給与の表を入れる: 見比べた印と、1 つずつの数の印が要る。入れると計算に効き、変更は「対応した」になる', async () => {
  const s = await withDraft();
  assert.deepEqual([(await s.entry()).ready, (await s.entry()).changeSource], [true, 'next:care:2031-03-01']);
  for (const p of ['/enter', '/confirm', '/send-back', '/withdraw', '/usage', '/export']) assert.equal((await s.mon(`${s.at}${p}`, p === '/usage' || p === '/export' ? undefined : s.seen)).status, 403, p);
  assert.equal((await s.admin(`${s.at}/enter`, { ...s.seen, checked: false })).status, 400);
  assert.match((await s.admin(`${s.at}/enter`, { ...s.seen, eyes: [] })).body.error!, /見比べていない数が 1 個/);
  assert.equal((await s.admin(`${s.at}/enter`, { ...s.seen, hash: '見比べたあとで作り直された' })).status, 409);
  assert.equal(s.care(), undefined);
  const r = await s.admin(`${s.at}/enter`, s.seen);
  assert.deepEqual([r.status, (r.body as unknown as { waiting: boolean }).waiting, s.care()], [200, false, 1.9]);
  assert.deepEqual([(await s.lawStore.change('care'))!.status, (await s.lawStore.change('care'))!.handledBy], ['done', 'M2Office']);
  assert.ok(s.audits.includes('law.table_enter'));
  assert.equal((await s.admin(`${s.at}/enter`, s.seen)).status, 409, '2 度は入れない');
  assert.match((await s.entries.active())[0]!.how, /効き始めを確かめ/);
  const out = await s.admin(`${s.at}/export`);
  assert.match((out.body as unknown as { text: string }).text, /export const CARE_R13: RateTable/);
});

test('給与の表を入れる: 確かめが通らない案・読めなかった案は入れられず、わけが指示文に付く', async () => {
  for (const over of [{ checks: [{ state: 'ng' as const, label: '前の年度の列', detail: '東京都が違う' }] }, { value: null, valueHash: '', checks: [], error: '見出しが変わっています' }]) {
    const s = await withDraft(over);
    assert.equal((await s.admin(`${s.at}/enter`, { ...s.seen, hash: s.e.valueHash })).status, 400);
    const text = ((await s.admin('')).body.changes as unknown as { dev: { text: string } }[])[0]!.dev.text;
    assert.match(text, /画面から表を入れられなかったわけ: (前の年度の列（東京都が違う）|見出しが変わっています)/);
  }
});

test('運営管理者が 2 人以上: もう 1 人が同じように見比べるまで計算に使わない。入れた本人は確かめられない', async () => {
  const s = await withDraft();
  s.second();
  assert.equal(((await s.admin(`${s.at}/enter`, s.seen)).body as unknown as { waiting: boolean }).waiting, true);
  assert.deepEqual([s.care(), (await s.lawStore.change('care'))!.status], [undefined, 'open']);
  assert.deepEqual([(await s.entry()).confirmable, (await s.entry(s.two)).confirmable], [false, true]);
  assert.equal((await s.admin(`${s.at}/confirm`, s.seen)).status, 409);
  assert.equal((await s.two(`${s.at}/confirm`, { checked: true })).status, 400);
  assert.equal((await s.two(`${s.at}/confirm`, s.seen)).status, 200);
  assert.deepEqual([s.care(), (await s.lawStore.change('care'))!.status], [1.9, 'done']);
});

test('取り下げ: わけが要る。計算から外れ、変更は「確かめるもの」に戻る。確定した給与のある会社にだけ知らせる', async () => {
  const s = await withDraft();
  await s.admin(`${s.at}/enter`, s.seen);
  const used = { [s.e.version]: { version: s.e.version } };
  assert.equal(changedLaw(s.live.book, used), null);
  assert.equal((await s.admin(`${s.at}/withdraw`, { note: ' ' })).status, 400);
  s.entries.used.set(s.e.version, 3);
  assert.equal(((await s.admin(`${s.at}/usage`)).body as unknown as { companies: number }).companies, 3);
  const r = await s.admin(`${s.at}/withdraw`, { note: '数の誤り' });
  assert.deepEqual([r.status, (r.body as unknown as { companies: number }).companies, s.entries.notices.length], [200, 3, 1]);
  assert.match(s.entries.notices[0]!.body, /確定した給与はそのまま/);
  assert.deepEqual([s.care(), (await s.lawStore.change('care'))!.status, changedLaw(s.live.book, used)], [undefined, 'open', s.e.version]);
  assert.equal((await s.admin(`${s.at}/withdraw`, { note: 'x' })).status, 409);
});

test('本体に同じ値の表が入った後の取り下げは、計算が変わらないので知らせず、変更も戻さない', async () => {
  const own = LAW_BOOK.care.at(-1)!;
  const value = { effectiveFrom: own.effectiveFrom, rate: own.rate };
  const s = await setup();
  await s.entries.saveDraft(draft({ effectiveOn: `${own.effectiveFrom}-01`, version: own.version, value, valueHash: lawValueHash(value), eyes: [] }), new Date());
  const e = s.entries.rows[0]!;
  await s.entries.enter(e.id, e.valueHash, { id: 'op-admin', name: '管理' }, '', false);
  s.entries.used.set(own.version, 5);
  await s.admin(`/tables/${e.id}/withdraw`, { note: '本体に入った' });
  assert.equal(s.entries.notices.length, 0);
});

test('知らせ: 入れられる案は「見比べれば入れられるもの」に、確かめ待ちと本体との違いも載る', async () => {
  const s = await withDraft();
  const sent: string[] = [];
  await notifyLawWatch(s.watch, s.lawStore, s.store, async (t) => { sent.push(t.body); }, new Date('2026-12-18T00:00:00Z'), { entries: s.entries, live: s.live });
  assert.match(sent[0]!, /見比べれば入れられるもの（1 件）\n・次の版が公開されました/);
  await s.entries.enter(s.e.id, s.e.valueHash, { id: 'x', name: '管理' }, '', true);
  s.live.overlaps = [{ table: 'care', effectiveOn: '2026-03-01', same: false }];
  await notifyLawWatch(s.watch, s.lawStore, s.store, async (t) => { sent.push(t.body); }, new Date('2027-01-11T00:00:00Z'), { entries: s.entries, live: s.live });
  assert.match(sent[1]!, /もう 1 人の確かめを待っている表（1 件）[^]*本体の表と値が違う、画面から入れた表（1 件）\n・介護保険料率（2026-03-01 から）/);
});

test('会社に知らせる文: 直すと突き合わせ直す。見比べた印と、見ていた文のままであることが要る。操作履歴に残す', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1'));
  const id = (await s.bulletins.add({ changeId: 'c1', title: '題', what: '1% になります', todo: '', from: '2031-04-01', to: null, boundaryOn: null, areas: ['sales'], facts: [], source: { title: 'x', url: 'https://www.nta.go.jp/x.htm', quote: '', checkedOn: '2026-12-24' }, material: '令和13年4月1日から1%', unverified: [] }))!;
  type Row = { id: string; state: string; updatedAt: string; unverified: string[]; ours: string };
  const row = async () => { const b = (await s.mon('')).body as unknown as { bulletins: Row[]; changes: { tellable: boolean }[] }; return { ...b.bulletins[0]!, tellable: b.changes[0]!.tellable }; };
  const first = await row();
  assert.match(first.ours, /まだ対応していません/);
  assert.equal(first.tellable, false, 'もう案がある');
  assert.equal('material' in first, false, '元の文は画面に渡さない');
  const text = { title: '題', what: '3% になります', todo: '', from: '2031-04-01', areas: ['sales'], facts: [], updatedAt: first.updatedAt };
  for (const [p, m] of [[`/bulletins/${id}`, 'PUT'], [`/bulletins/${id}/send`, 'POST'], [`/bulletins/${id}/dismiss`, 'POST'], [`/bulletins/${id}/withdraw`, 'POST'], ['/changes/c1/bulletin', 'POST'], ['/bulletins/export', 'GET']] as const) {
    assert.equal((await s.mon(p, m === 'GET' ? undefined : { ...text, checked: true, note: 'x' }, m)).status, 403, p);
  }
  assert.equal((await s.admin(`/bulletins/${id}`, { ...text, areas: [] }, 'PUT')).status, 400);
  assert.equal((await s.admin(`/bulletins/${id}`, text, 'PUT')).status, 200);
  const next = await row();
  assert.deepEqual(next.unverified, ['数（3%）']);
  assert.equal((await s.admin(`/bulletins/${id}/send`, { updatedAt: next.updatedAt })).status, 400);
  assert.equal((await s.admin(`/bulletins/${id}/send`, { checked: true, updatedAt: first.updatedAt })).status, 409);
  assert.equal((await s.admin(`/bulletins/${id}/send`, { checked: true })).status, 409);
  assert.equal((await s.admin(`/bulletins/${id}/send`, { checked: true, updatedAt: next.updatedAt })).status, 200);
  assert.deepEqual([(await row()).state, (await s.bulletins.posts())[0]!.ours.includes('まだ対応していません')], ['sent', true]);
  assert.match((await s.admin('/bulletins/export')).body['text'] as string, /"3% になります"/);
  assert.equal((await s.admin(`/bulletins/${id}/withdraw`, {})).status, 400);
  assert.equal((await s.admin(`/bulletins/${id}/withdraw`, { note: '誤り' })).status, 200);
  assert.deepEqual([(await row()).state, (await row()).tellable], ['withdrawn', true]);
  assert.deepEqual(s.audits.slice(-3), ['law.bulletin_edit', 'law.bulletin_send', 'law.bulletin_withdraw']);
});

test('対応待ちの変更: 会社の画面に出ているか、いつから出るか、出ないわけを返す。書き出すファイルには、出るものだけを入れる', async () => {
  const s = await setup();
  for (const [id, over] of [['now', { from: '2020-04-01', to: null }], ['later', {}], ['ended', { from: '2020-04-01', to: '2020-05-01' }], ['plan', { stage: 'plan' }], ['open', { from: '2020-04-01' }]] as const) await s.lawStore.addChange(change(id, { kind: 'build', title: `題 ${id}`, ...over }));
  for (const id of ['now', 'later', 'ended', 'plan']) assert.equal((await s.admin(`/changes/${id}/status`, { status: 'dev' })).status, 200);
  const rows = (await s.mon('')).body.changes as unknown as { id: string; gap: { state: string; from: string; areas: string[]; why: string } | null }[];
  const of = (id: string) => rows.find((r) => r.id === id)!.gap;
  assert.deepEqual(['now', 'later', 'ended', 'plan', 'open'].map((id) => of(id)?.state ?? null), ['shown', 'later', 'ended', 'hidden', null]);
  assert.deepEqual([of('now')!.areas, of('later')!.from], [['sales'], '2031-04-01']);
  assert.match(of('plan')!.why, /公布された/);
  const text = (await s.admin('/bulletins/export')).body['text'] as string;
  assert.match(text, /BUNDLED_LAW_GAPS[\s\S]*題 now[\s\S]*題 later/);
  assert.doesNotMatch(text, /題 plan|題 open/);
  assert.equal((await s.admin('/changes/now/status', { status: 'open' })).status, 200);
  assert.equal(((await s.mon('')).body.changes as unknown as typeof rows).find((r) => r.id === 'now')!.gap, null, '戻すと消える');
});

test('会社に知らせる文: 決まっていない変更は知らせられない。できた案は、運営者への知らせに載る', async () => {
  const s = await setup();
  await s.lawStore.addChange(change('c1', { stage: 'passed' }));
  const text = { title: '題', what: '中身', todo: '', from: '2027-01-10', to: null, boundaryOn: null, areas: ['sales' as const], facts: [], source: { title: 'x', url: 'https://www.nta.go.jp/x.htm', quote: '', checkedOn: '2026-12-24' }, material: '', unverified: [] };
  const id = (await s.bulletins.add({ changeId: 'c1', ...text }))!;
  const r = await s.admin(`/bulletins/${id}/send`, { checked: true, updatedAt: (await s.bulletins.get(id))!.updatedAt });
  assert.deepEqual([r.status, /まだ決まっていない/.test(r.body.error!)], [400, true]);
  assert.match((await s.admin('/changes/c1/bulletin', {})).body.error!, /まだ決まっていない/);
  const sent: string[] = [];
  await notifyLawWatch(s.watch, s.lawStore, s.store, async (t) => { sent.push(t.body); }, new Date('2026-12-18T00:00:00Z'), undefined, s.bulletins);
  assert.match(sent[0]!, /会社に知らせる文の案[^\n]*（1 件）\n・題（2027-01-10 から）/);
});
