/**
 * @file ブリーフの天気の単体テスト（仕様書 第9.5.5.1.3節、ADR-0176）。
 *
 * 会社と自宅を別に伝えること、予報の区域が同じならまとめること、出張先を前の日から伝えること、
 * 気象庁へ送るのが区域の番号だけであること、分からないものを推測で埋めないことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type AgentDefinition, type Job, type Run } from '@m2office/shared';
import {
  BUILTIN_TOOLS, JmaWeather, MemoryFileStore, MockWorkspaceConnector, RunEngine, ToolRegistry, briefWeather, jmaPlaceOf, weatherForecast,
  type LlmProvider, type Repository, type ToolContext,
} from '../src/index.js';

const node = (name: string, parent = '') => ({ name, parent });
const TABLE = {
  offices: { '014100': node('釧路・根室地方'), '014030': node('十勝地方'), '130000': node('東京都'), '140000': node('神奈川県'), '200000': node('長野県'), '340000': node('広島県'), '400000': node('福岡県') },
  class10s: {
    '014030': node('十勝地方', '014030'), '130010': node('東京地方', '130000'), '140010': node('東部', '140000'),
    '200010': node('北部', '200000'), '200020': node('中部', '200000'), '340010': node('南部', '340000'), '400010': node('福岡地方', '400000'),
  },
  class15s: {
    a1: node('十勝中部', '014030'), b1: node('23区西部', '130010'), b2: node('多摩南部', '130010'), c1: node('横浜・川崎', '140010'),
    d1: node('長野地域', '200010'), d2: node('松本地域', '200020'), e1: node('福山・尾三', '340010'), f1: node('福岡地方', '400010'),
  },
  class20s: {
    '0120700': node('帯広市', 'a1'), '1310100': node('千代田区', 'b1'), '1320100': node('八王子市', 'b2'), '1320600': node('府中市', 'b2'),
    '1410011': node('横浜市北部', 'c1'), '1410012': node('横浜市南部', 'c1'), '2020111': node('長野市長野', 'd1'),
    '2020201': node('松本市松本', 'd2'), '2020202': node('松本市乗鞍上高地', 'd2'), '3420800': node('府中市', 'e1'), '4013000': node('福岡市', 'f1'),
  },
};
const AREAS = { '130000': [{ class10: '130010', amedas: ['44132'] }], '140000': [{ class10: '140010', amedas: ['46106'] }], '400000': [{ class10: '400010', amedas: ['82182'] }], '014030': [{ class10: '014030', amedas: ['20432'] }] };
const WEEKS = { '130010': ['130010'], '140010': ['140000'], '400010': ['400000'], '014030': ['014000'] };

/** 2026-12-18（金）5 時に出た予報の形。 */
const forecast = (class10: string, station: string, week: string) => [
  { timeSeries: [
    { timeDefines: ['2026-12-18T05:00:00+09:00', '2026-12-19T00:00:00+09:00', '2026-12-20T00:00:00+09:00'], areas: [{ area: { name: 'x', code: class10 }, weathers: ['晴れ　夜　くもり', 'くもり', '雨'] }] },
    { timeDefines: ['2026-12-18T00:00:00+09:00', '2026-12-18T06:00:00+09:00', '2026-12-18T12:00:00+09:00', '2026-12-19T00:00:00+09:00'], areas: [{ area: { name: 'x', code: class10 }, pops: ['90', '10', '20', '40'] }] },
    { timeDefines: ['2026-12-18T09:00:00+09:00', '2026-12-18T00:00:00+09:00', '2026-12-19T00:00:00+09:00', '2026-12-19T09:00:00+09:00'], areas: [{ area: { name: 'x', code: station }, temps: ['16', '16', '5', '12'] }] },
  ] },
  { timeSeries: [
    { timeDefines: ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'].map((d) => `${d}T00:00:00+09:00`),
      areas: [{ area: { name: '別の区域', code: '999999' }, weatherCodes: Array(7).fill('400'), pops: Array(7).fill('99') }, { area: { name: 'y', code: week }, weatherCodes: ['200', '300', '101', '201', '100', '999', '200'], pops: ['', '80', '20', '30', '0', '10', '20'] }] },
    { timeDefines: ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'].map((d) => `${d}T00:00:00+09:00`),
      areas: [{ area: { name: 'z', code: '1' }, tempsMin: Array(7).fill('-9'), tempsMax: Array(7).fill('-1') }, { area: { name: 'w', code: station }, tempsMin: ['', '6', '4', '3', '2', '1', '0'], tempsMax: ['', '9', '13', '12', '11', '10', '9'] }] },
  ] },
];

function jma(now = '2026-12-17T22:30:00Z') {
  const urls: string[] = [];
  const bodies: Record<string, unknown> = {
    'common/const/area.json': TABLE, 'forecast/const/forecast_area.json': AREAS, 'forecast/const/week_area05.json': WEEKS,
    'forecast/data/forecast/130000.json': forecast('130010', '44132', '130010'), 'forecast/data/forecast/140000.json': forecast('140010', '46106', '140000'),
    'forecast/data/forecast/400000.json': forecast('400010', '82182', '400000'), 'forecast/data/forecast/014100.json': forecast('014030', '20432', '014000'),
  };
  const fetcher = (async (url: string) => {
    urls.push(url);
    const body = bodies[url.replace('https://www.jma.go.jp/bosai/', '')];
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 });
  }) as unknown as typeof fetch;
  return { w: new JmaWeather(fetcher, () => new Date(now)), urls };
}

const TODAY = '2026-12-18';
const office = { label: '会社', address: '東京都千代田区千代田1-1', reading: '' };
const none = { address: '', reading: '' };

test('予報の区域: 分けてある市町村は中心の所、都道府県の無い名前は 1 つに決まるときだけ', () => {
  assert.equal(jmaPlaceOf(TABLE, '長野県松本市中央1-2')?.class10, '200020', '県の先頭の区域（北部）にしない');
  assert.deepEqual(jmaPlaceOf(TABLE, '横浜市港北区・日吉駅'), { office: '140000', class10: '140010', city: '横浜市', area: '神奈川県東部' });
  assert.equal(jmaPlaceOf(TABLE, '府中市'), null, '東京と広島にあるので決めない');
  assert.equal(jmaPlaceOf(TABLE, '広島県府中市')?.class10, '340010');
  assert.equal(jmaPlaceOf(TABLE, '日吉駅'), null);
});

test('日ごとの予報: 短い予報と週間の予報を合わせる。今日の最低と、分からない番号の日は埋めない', async () => {
  const { w } = jma();
  const place = await w.place('福岡県福岡市');
  assert.ok(place && place !== 'unknown');
  const days = await w.days(place);
  assert.deepEqual(days?.[0], { date: '2026-12-18', text: '晴れ 夜 くもり', max: 16, min: null, rain: 20 }, '過ぎた時間の雨の確率は使わない');
  assert.deepEqual(days?.[1], { date: '2026-12-19', text: 'くもり', max: 12, min: 5, rain: 40 });
  assert.deepEqual(days?.[2], { date: '2026-12-20', text: '雨', max: 9, min: 6, rain: 80 }, '短い予報の言葉に、週間の気温と確率を足す');
  assert.deepEqual(days?.[3], { date: '2026-12-21', text: '晴時々曇', max: 13, min: 4, rain: 20 });
  assert.ok(!days?.some((d) => d.date === '2026-12-24'), '知らない天気の番号の日は返さない');
});

test('十勝の予報は、釧路・根室のファイルから読む', async () => {
  const { w, urls } = jma();
  assert.equal((await w.today('北海道帯広市西5条'))?.text, '晴れ 夜 くもり');
  assert.ok(urls.some((u) => u.endsWith('/014100.json')));
});

test('会社と自宅を別に伝える。区域が同じなら 1 つにまとめる', async () => {
  const { w, urls } = jma();
  const r = await briefWeather(w, { range: 'today', today: TODAY, office, home: { address: '横浜市港北区・日吉駅', reading: '' }, trips: [] });
  assert.deepEqual(r?.places.map((p) => p.name), ['会社（千代田区）', '自宅（横浜市）']);
  assert.ok(r?.places.every((p) => p.days.length === 1 && p.days[0]!.date === TODAY), '朝は今日だけ');
  const same = await briefWeather(w, { range: 'today', today: TODAY, office, home: { address: '東京都八王子市', reading: '' }, trips: [] });
  assert.deepEqual(same?.places.map((p) => p.name), ['会社・自宅（東京地方）']);
  const noHome = await briefWeather(w, { range: 'week', today: TODAY, office, home: none, trips: [] });
  assert.deepEqual(noHome?.places.map((p) => [p.name, p.days.length]), [['会社（千代田区）', 6]]);
  assert.ok(urls.every((u) => !decodeURIComponent(u).match(/千代田|横浜|八王子|日吉/)), '送るのは区域の番号だけ');
});

test('駅の名前だけの自宅は、推論の読み取りで決める。読み取れなければ決まらなかったと返す', async () => {
  const { w } = jma();
  const read = await briefWeather(w, { range: 'today', today: TODAY, office, home: { address: '日吉駅', reading: '神奈川県横浜市' }, trips: [] });
  assert.equal(read?.places[1]?.name, '自宅（横浜市）');
  const not = await briefWeather(w, { range: 'today', today: TODAY, office, home: { address: '日吉駅', reading: '' }, trips: [] });
  assert.deepEqual([not?.places.length, not?.undecided], [1, ['自宅']]);
  // 登録された住所で決まるなら、推論の読み取りで上書きしない
  const own = await briefWeather(w, { range: 'today', today: TODAY, office: { ...office, reading: '福岡県福岡市' }, home: none, trips: [] });
  assert.equal(own?.places[0]?.name, '会社（千代田区）');
});

test('出張先: 前の日の朝から終わる日まで。会社か自宅と同じ区域・決まらない所・終わったものは載せない', async () => {
  const { w } = jma();
  const trips = (t: { place: string; from: string; to: string }[], today = TODAY, range: 'today' | 'week' = 'today') =>
    briefWeather(w, { range, today, office, home: none, trips: t }).then((r) => r!.places.slice(1).map((p) => [p.name, ...p.days.map((d) => d.date)]));
  const fukuoka = { place: '福岡県福岡市', from: '2026-12-19', to: '2026-12-20' };
  assert.deepEqual(await trips([fukuoka]), [['出張先（福岡市）', '2026-12-19', '2026-12-20']], '前の日の朝に、行く日の分から');
  assert.deepEqual(await trips([{ ...fukuoka, from: '2026-12-16', to: '2026-12-18' }]), [['出張先（福岡市）', '2026-12-18']], '途中なら今日から');
  assert.deepEqual(await trips([{ ...fukuoka, from: '2026-12-20', to: '2026-12-21' }]), [], '2 日先はまだ');
  assert.deepEqual(await trips([{ ...fukuoka, from: '2026-12-20', to: '2026-12-21' }], TODAY, 'week'), [['出張先（福岡市）', '2026-12-20', '2026-12-21']], '週次なら伝える');
  assert.deepEqual(await trips([
    { place: '東京都八王子市', from: '2026-12-18', to: '2026-12-18' }, { place: 'ソウル', from: '2026-12-18', to: '2026-12-18' },
    { place: '福岡県', from: '2026-12-18', to: '2026-12-18' }, { ...fukuoka, from: '2026-12-10', to: '2026-12-11' }, { ...fukuoka, from: 'あした' },
  ]), []);
  assert.deepEqual(await trips([{ ...fukuoka, to: '2026-12-19' }, { ...fukuoka, from: '2026-12-19', to: '2026-12-20' }]), [['出張先（福岡市）', '2026-12-19', '2026-12-20']], '同じ行き先は 1 つに');
});

test('ツール: 会社と自宅は本人の登録から読む。外した人には調べず、つながらなければそう返す', async () => {
  const { w, urls } = jma(new Date().toISOString());
  const ctx = (o: { omit?: string[]; workplace?: string; weather?: unknown } = {}) => ({
    tenantId: 't', userId: 'u', weather: 'weather' in o ? o.weather : w,
    repo: {
      getUserSettings: async () => ({ profile: { home: '横浜市港北区', workplace: o.workplace ?? '' }, brief: { topics: [], omit: o.omit ?? [], weeklyOmit: [] } }),
      getTenantSettings: async () => ({ company: { address: '東京都千代田区千代田1-1' } }),
    },
  }) as unknown as ToolContext;
  const names = async (c: ToolContext) => (await weatherForecast.invoke({ range: 'today' }, c) as { places: { name: string }[] }).places.map((p) => p.name);
  assert.deepEqual(await names(ctx()), ['会社（千代田区）', '自宅（横浜市）']);
  assert.deepEqual(await names(ctx({ workplace: '福岡県福岡市博多区' })), ['勤務地（福岡市）', '自宅（横浜市）'], '本人の勤務地を会社の住所より先に');
  const before = urls.length;
  const off = await weatherForecast.invoke({ range: 'today' }, ctx({ omit: ['weather'] })) as Record<string, unknown>;
  assert.deepEqual([off['available'], urls.length], [false, before]);
  const down = new JmaWeather((async () => { throw new Error('つながらない'); }) as unknown as typeof fetch);
  const r = await weatherForecast.invoke({ range: 'week' }, ctx({ weather: down })) as Record<string, unknown>;
  assert.deepEqual([r['available'], r['reason'], r['places']], [false, '気象庁につながりませんでした', []]);
});

test('実行エンジンが、天気の口をツールに渡す', async () => {
  const { w } = jma(new Date().toISOString());
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const now = new Date().toISOString();
  const job: Job = { id: 'j1', tenantId: 't', agentId: 'weather-test', agentVersion: 1, requestedBy: 'u', origin: 'schedule', input: {}, createdAt: now };
  let run: Run = { id: 'r1', jobId: 'j1', tenantId: 't', status: 'running', cursor: 0, startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  const steps: Record<string, unknown>[] = [];
  const prefs = structuredClone(DEFAULT_USER_SETTINGS);
  prefs.profile.home = '横浜市港北区';
  const tenant = structuredClone(DEFAULT_TENANT_SETTINGS);
  tenant.company.address = '東京都千代田区千代田1-1';
  const repo = {
    getJob: async () => job, getRun: async () => run, updateRun: async (r: Run) => { run = r; },
    listRunSteps: async () => steps, appendRunStep: async (_t: string, x: Record<string, unknown>) => { steps.push(x); },
    updateRunStep: async (_t: string, x: Record<string, unknown>) => { steps[steps.findIndex((y) => y['id'] === x['id'])] = x; },
    appendAudit: async () => undefined, createNotification: async () => undefined, listNotifications: async () => [], listArtifacts: async () => [],
    findUserById: async () => ({ id: 'u', tenantId: 't', displayName: '見本', roles: ['member'] }),
    getTenantSettings: async () => tenant, getUserSettings: async () => prefs,
    listUserCompartments: async () => [], listUserGroupIds: async () => [], saveBrief: async () => undefined,
  };
  let round = 0;
  const llm: LlmProvider = {
    name: 'fake',
    complete: async () => ({ text: round++ === 0 ? '```tool\n{"name": "weather.forecast", "args": {"range": "today"}}\n```' : '天気を調べました', tokensUsed: 1 }),
  };
  const def: AgentDefinition = {
    schemaVersion: 1, id: 'weather-test', version: 1, name: '天気', category: 'briefing', description: 'テスト', locale: 'ja-JP', compartment: null,
    inputs: {}, tools: ['weather.forecast'], steps: [{ id: 'outside', type: 'agent', instruction: '天気を調べる', tools: ['weather.forecast'], required: ['weather.forecast'] }],
    constraints: [], limits: { maxSteps: 3, maxTokens: 10_000, timeoutSec: 60 },
  };
  const engine = new RunEngine({
    repo: repo as unknown as Repository, llm, registry, connector: new MockWorkspaceConnector(), files: new MemoryFileStore(), resolveDefinition: () => def, weather: w,
  });
  assert.equal((await engine.advance(run)).outcome, 'completed');
  const kept = JSON.stringify(steps);
  assert.match(kept, /会社（千代田区）/);
  assert.match(kept, /自宅（横浜市）/);
});
