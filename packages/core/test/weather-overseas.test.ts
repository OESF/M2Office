/**
 * @file 海外の出張先の天気の単体テスト（仕様書 第9.5.5.1.7節、ADR-0236）。
 *
 * 同じ名前の都市を取り違えないこと、現地の日付で区切ること（日本より進んだ所と遅れた所）、送るのが緯度と経度だけであること、
 * 相手の規約どおりに覚えたものを使うこと、国内と海外の片方が取れなくても、もう片方を伝えることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type Brief, type Job, type Run } from '@m2office/shared';
import {
  BUILTIN_TOOLS, MORNING_BRIEF, MemoryFileStore, MockWorkspaceConnector, OVERSEAS_CREDIT, OverseasWeather, RunEngine, ToolRegistry, cityOf, findCity,
  overseasDays, overseasTrips, weatherForecast, type JmaWeather, type LlmProvider, type Repository, type ToolContext,
} from '../src/index.js';
import { withWeatherCredit } from '../src/brief/credit.js';

const HOUR = 3_600_000;
/** 1 時間ごとの予報を 2 日半、続けて 6 時間ごとの予報を出す。気温は、その場所の時刻だけで決める。 */
function points(start: string, offset: number, o: { hours?: number; days?: number; symbol?: (localHour: number, day: number) => string; rain?: number } = {}) {
  const t0 = Date.parse(start);
  const [hourly, end] = [o.hours ?? 60, (o.days ?? 9) * 24];
  const local = (ms: number) => { const d = new Date(ms + offset * HOUR); return { hour: d.getUTCHours(), day: Math.floor((ms - t0) / (24 * HOUR)) }; };
  const temp = (ms: number) => (local(ms).hour >= 12 && local(ms).hour < 15 ? 30 : local(ms).hour < 6 ? 20 : 25);
  const out = [];
  for (let h = 0; h < end; h += h < hourly ? 1 : 6) {
    const ms = t0 + h * HOUR;
    const span = h < hourly ? 1 : 6;
    const l = local(ms);
    const part = { summary: { symbol_code: o.symbol?.(l.hour, l.day) ?? 'clearsky_day' }, details: { precipitation_amount: o.rain ?? 0, ...(span === 6 ? { air_temperature_max: 30, air_temperature_min: 20 } : {}) } };
    out.push({ time: new Date(ms).toISOString(), data: { instant: { details: { air_temperature: temp(ms) } }, ...(span === 1 ? { next_1_hours: part, next_6_hours: part } : { next_6_hours: part }) } });
  }
  return out;
}

test('都市の表: 州や国で見分け、同じ名前が並ぶときは決めない。大きさが離れていれば大きいほうにする', async () => {
  const label = async (c: string, n: string, r = '') => (await findCity(c, n, r))?.label ?? null;
  assert.equal(await label('SG', 'Singapore'), 'Singapore, SG');
  assert.equal(await label('US', 'Portland'), null, 'オレゴンとメインにある');
  assert.equal(await label('US', 'Portland', 'Oregon'), 'Portland, Oregon, US');
  assert.equal(await label('US', 'Portland', 'ME'), 'Portland, Maine, US');
  assert.equal(await label('US', 'Portland', 'Nowhere'), null, '州が合わず、同じ名前が並ぶなら決めない');
  assert.deepEqual([await label('GB', 'London'), await label('CA', 'London')], ['London, England, GB', 'London, Ontario, CA']);
  assert.equal(await label('US', 'New York'), 'New York City, New York, US');
  assert.equal(await label('TW', 'Taipei', 'Taiwan'), 'Taipei, Taiwan, TW');
  assert.equal(await label('HK', 'Hong Kong'), 'Hong Kong, HK', '別の呼び方で当たった九龍にしない');
  assert.equal(await label('VN', 'Ho Chi Minh City'), 'Ho Chi Minh City, Ho Chi Minh City (HCMC), VN');
  assert.equal(await label('DE', 'München'), 'Munich, Bavaria, DE');
  assert.deepEqual([await label('US', 'Atlantis'), await label('USA', 'New York'), await label('FR', ''), await label('JP', 'Tokyo')], [null, null, null, null]);
  assert.equal(cityOf('# 表\n>ZZ\t1\tA\tUTC\nTown\t1.00\t2.00\t20000\n>ZZ\t2\tB\tUTC\nTown\t3.00\t4.00\t30000\n', 'ZZ', 'Town', ''), null);
});

test('日ごとの予報は現地の日付で区切る。日本より進んだ所・遅れた所のどちらでも、日中の最高が同じ日に入る', () => {
  // 日本時間 1 月 5 日 7:00。シドニー（+11）は 1 月 5 日 9:00、ホノルル（−10）は 1 月 4 日 12:00
  const now = '2027-01-04T22:00:00Z';
  const sydney = overseasDays(points(now, 11), 'Australia/Sydney');
  assert.deepEqual(sydney[0], { date: '2027-01-05', text: '晴れ', max: 30, min: null, rain: null, amount: null }, '朝が過ぎた日の最低と量は決められない');
  assert.deepEqual(sydney[1], { date: '2027-01-06', text: '晴れ', max: 30, min: 20, rain: null, amount: 0 });
  const honolulu = overseasDays(points(now, -10), 'Pacific/Honolulu');
  assert.deepEqual([honolulu[0]!.date, honolulu[1]!.date], ['2027-01-04', '2027-01-05']);
  const evening = overseasDays(points('2027-01-05T07:00:00Z', -5), 'America/New_York');
  assert.equal(evening[0]!.date, '2027-01-05');
  const late = overseasDays(points('2027-01-04T21:00:00Z', -5), 'America/New_York');
  assert.deepEqual([late[0]!.date, late[0]!.max], ['2027-01-04', null], '16 時を過ぎた日の最高は決められない');
  assert.ok(sydney.every((d) => d.max === 30), '最後の、途中までの日は出さない');
});

test('天気の言葉: 日中の半分以上で降れば雨、一部なら一時。夜だけの雨は言葉にせず量に出す。重なる時間は二重に数えない', () => {
  const at = (symbol: (h: number) => string, rain = 0) => overseasDays(points('2027-01-04T15:00:00Z', 9, { symbol, rain }), 'Asia/Seoul')[1]!;
  assert.equal(at(() => 'heavyrain').text, '雨');
  assert.equal(at((h) => (h >= 15 && h < 18 ? 'lightrainshowersandthunder_day' : 'cloudy')).text, 'くもり、一時 雨（雷）');
  assert.equal(at((h) => (h < 6 ? 'rain' : 'partlycloudy_day')).text, '晴れ時々くもり');
  assert.equal(at(() => 'snowshowers_day').text, '雪');
  assert.equal(at((h) => (h < 12 ? '新しい記号' : 'fog')).text, '霧', '知らない記号は数えない');
  assert.equal(at(() => 'rain', 0.5).amount, 12, '1 時間ごとの 24 回分だけ');
  assert.deepEqual(overseasDays(points('2027-01-04T15:00:00Z', 9, { symbol: () => '?' }), 'Asia/Seoul'), []);
});

/** 偽物のノルウェー気象局。 */
function met(o: { status?: number; expires?: string } = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const clock = { now: '2027-01-04T22:00:00Z' };
  const reply = { status: o.status ?? 200 };
  const fetcher = (async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    const headers = { expires: o.expires ?? 'Mon, 04 Jan 2027 22:40:00 GMT', 'last-modified': 'Mon, 04 Jan 2027 21:50:00 GMT' };
    if (init.headers['if-modified-since']) return new Response(null, { status: 304, headers: { ...headers, expires: 'Mon, 04 Jan 2027 23:59:00 GMT' } });
    return new Response(JSON.stringify({ properties: { timeseries: points(clock.now, 8) } }), { status: reply.status, headers });
  }) as unknown as typeof fetch;
  return { calls, clock, reply, w: new OverseasWeather({ version: '9.9.9', fetcher, now: () => new Date(clock.now), wait: async () => undefined }) };
}
const SINGAPORE = { place: 'シンガポール', country: 'SG', city: 'Singapore', region: '', from: '2027-01-05', to: '2027-01-06' };

test('送るのは緯度と経度と名乗りだけ。期限までは覚えたものを使い、過ぎたら変わったかを尋ねる。断られたらしばらく尋ねない', async () => {
  const m = met();
  const city = (await findCity('SG', 'Singapore', ''))!;
  const [a, b] = await Promise.all([m.w.days(city), m.w.days(city)]);
  assert.ok(a && a === b);
  assert.deepEqual(m.calls.map((c) => c.url), ['https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=1.29&lon=103.85']);
  assert.deepEqual(m.calls[0]!.headers, { accept: 'application/json', 'user-agent': 'M2Office/9.9.9 (+https://github.com/OESF/M2Office)' });
  m.clock.now = '2027-01-04T22:39:00Z';
  await m.w.days(city);
  assert.equal(m.calls.length, 1);
  m.clock.now = '2027-01-04T22:41:00Z';
  assert.deepEqual(await m.w.days(city), a, '変わっていなければ、覚えたものを使う');
  assert.equal(m.calls[1]!.headers['if-modified-since'], 'Mon, 04 Jan 2027 21:50:00 GMT');
  await m.w.days(city);
  assert.equal(m.calls.length, 2, '新しい期限まで尋ねない');

  const refused = met({ status: 403 });
  assert.equal(await refused.w.days(city), null);
  assert.equal(await refused.w.days(city), null);
  assert.equal(refused.calls.length, 1);
  refused.reply.status = 200;
  refused.clock.now = '2027-01-04T22:11:00Z';
  assert.ok(await refused.w.days(city), '10 分たてば尋ね直す');
});

test('出張先: 前の日の朝から終わる日まで。決まらない都市は伝え、国内と終わったものは入れない', async () => {
  const m = met();
  const now = new Date(m.clock.now);
  const run = async (trips: object[], range: 'today' | 'week' = 'today', today = '2027-01-05') => overseasTrips(m.w, { range, today, trips: trips as never }, now);
  const r = await run([SINGAPORE, { ...SINGAPORE, from: '2027-01-06', to: '2027-01-07' }, { place: 'ポートランド', country: 'US', city: 'Portland', from: '2027-01-05', to: '2027-01-05' }, { place: '福岡県福岡市', from: '2027-01-05', to: '2027-01-05' }]);
  assert.deepEqual(r.places.map((p) => [p.name, p.area, ...p.days.map((d) => d.date)]), [['出張先（シンガポール）', 'Singapore, SG', '2027-01-05', '2027-01-06', '2027-01-07']]);
  assert.deepEqual(r.undecided, ['出張先（ポートランド）']);
  assert.deepEqual((await run([{ ...SINGAPORE, from: '2027-01-06' }])).places[0]!.days.map((d) => d.date), ['2027-01-06'], '前の日の朝に、行く日の分から');
  assert.deepEqual((await run([{ ...SINGAPORE, from: '2027-01-07', to: '2027-01-08' }])).places, [], '2 日先はまだ');
  assert.deepEqual((await run([{ ...SINGAPORE, from: '2027-01-10', to: '2027-01-20' }], 'week')).places[0]!.days.map((d) => d.date), ['2027-01-10', '2027-01-11'], '週次は 7 日のうち');
  assert.deepEqual(await run([{ ...SINGAPORE, from: '2027-01-02', to: '2027-01-03' }, { ...SINGAPORE, from: 'あした' }]), { places: [], undecided: [] });
  assert.ok(m.calls.every((c) => !/シンガポール|出張|Portland/.test(decodeURIComponent(c.url))));
});

test('ツール: 海外の予報を足して出どころを返す。気象庁かノルウェー気象局の片方が取れなくても、もう片方は伝える', async () => {
  const day = (n: number) => new Date(Date.now() + 9 * HOUR + n * 24 * HOUR).toISOString().slice(0, 10);
  const jma = (up: boolean) => ({ place: async () => (up ? { office: '1', class10: '1', city: '千代田区', area: '東京地方' } : null), days: async () => [{ date: day(0), text: '晴れ', max: 10, min: null, rain: 0 }] }) as unknown as JmaWeather;
  const abroad = (up: boolean) => ({ days: async () => (up ? [{ date: day(1), text: '雨', max: 31, min: 25, rain: null, amount: 12 }] : null) });
  const call = async (home: boolean, away: boolean | null, country = 'SG') => await weatherForecast.invoke({ range: 'today', trips: [{ ...SINGAPORE, country, from: day(1), to: day(1) }] }, {
    tenantId: 't', userId: 'u', weather: jma(home), ...(away === null ? {} : { overseasWeather: abroad(away) }),
    repo: { getUserSettings: async () => ({ profile: {}, brief: { topics: [], omit: [], weeklyOmit: [] } }), getTenantSettings: async () => ({ company: { address: '東京都千代田区' } }) },
  } as unknown as ToolContext) as { available: boolean; places: { name: string; days: object[] }[]; credit?: string; notRead?: string };
  const both = await call(true, true);
  assert.deepEqual(both.places.map((p) => [p.name, p.days.length]), [['会社（千代田区）', 1], ['出張先（シンガポール）', 1]]);
  assert.deepEqual([both.credit, both.notRead], [OVERSEAS_CREDIT, undefined]);
  const noJma = await call(false, true);
  assert.deepEqual([noJma.available, noJma.places.length], [true, 1]);
  assert.match(noJma.notRead!, /気象庁につながりませんでした/);
  const noMet = await call(true, false);
  assert.deepEqual([noMet.places[1]!.days, noMet.credit], [[], undefined], '取れなければ空で返し、出どころも書かない');
  assert.equal((await call(false, false)).available, true);
  assert.equal((await call(true, null)).places.length, 1);
});

test('出どころは、海外の予報を載せた天気の項目にだけ、プログラムが添える', () => {
  const found = [{ name: 'weather.forecast', result: { credit: OVERSEAS_CREDIT } }];
  const text = '要点\n\n## 天気\n\n- **出張先（シンガポール）**: 雨\n\n## ToDo\n\n- a';
  assert.equal(withWeatherCredit(text, found), `要点\n\n## 天気\n\n- **出張先（シンガポール）**: 雨\n\n${OVERSEAS_CREDIT}\n\n## ToDo\n\n- a`);
  assert.equal(withWeatherCredit(text, [{ name: 'weather.forecast', result: {} }]), text);
  assert.equal(withWeatherCredit('要点\n\n## ToDo\n\n- 出張先', found), '要点\n\n## ToDo\n\n- 出張先');
});

test('実行エンジン: 海外の予報を道具で読んだブリーフの本文に、推論が書かなくても出どころが入る', async () => {
  const now = new Date().toISOString();
  const day = new Date(Date.now() + 9 * HOUR).toISOString().slice(0, 10);
  const steps: Record<string, unknown>[] = [];
  const briefs: Brief[] = [];
  const job: Job = { id: 'j', tenantId: 't', agentId: 'morning-brief', agentVersion: 1, requestedBy: 'u', origin: 'schedule', input: {}, createdAt: now };
  let run: Run = { id: 'r', jobId: 'j', tenantId: 't', status: 'running', cursor: 0, startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  const repo = {
    getJob: async () => job, getRun: async () => run, updateRun: async (r: Run) => { run = r; },
    listRunSteps: async () => steps, appendRunStep: async (_t: string, x: Record<string, unknown>) => { steps.push(x); },
    updateRunStep: async (_t: string, x: Record<string, unknown>) => { steps[steps.findIndex((y) => y['id'] === x['id'])] = x; },
    appendAudit: async () => undefined, createNotification: async () => undefined, listNotifications: async () => [], listArtifacts: async () => [],
    findUserById: async () => ({ id: 'u', tenantId: 't', displayName: '見本', roles: ['member'] }),
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, getUserSettings: async () => DEFAULT_USER_SETTINGS,
    listUserCompartments: async () => [], listUserGroupIds: async () => [], saveBrief: async (_t: string, _u: string, b: Brief) => { briefs.push(b); },
  } as unknown as Repository;
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const call = { name: 'weather.forecast', args: { range: 'today', trips: [{ ...SINGAPORE, from: day, to: day }] } };
  const answers = [`\`\`\`tool\n${JSON.stringify(call)}\n\`\`\``, '天気を調べました', '今朝のこと\n\n## 天気\n\n- **出張先（シンガポール）**: 雨'];
  const llm = { name: 'fake', complete: async () => ({ text: answers.shift() ?? '', tokensUsed: 1 }) } as unknown as LlmProvider;
  const def = { ...MORNING_BRIEF, tools: ['weather.forecast'], steps: [
    { id: 'outside', type: 'agent' as const, instruction: '天気を調べる', tools: ['weather.forecast'], required: ['weather.forecast'] }, { id: 'write', type: 'agent' as const, instruction: 'まとめる', tools: [] },
  ] };
  const asked: object[] = [];
  const engine = new RunEngine({
    repo, llm, registry, connector: new MockWorkspaceConnector(), files: new MemoryFileStore(), resolveDefinition: () => def,
    weather: { place: async () => null, days: async () => null } as unknown as JmaWeather,
    overseasWeather: { days: async (c) => { asked.push(c); return [-1, 0, 1].map((n) => ({ date: new Date(Date.parse(`${day}T00:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10), text: '雨', max: 31, min: 25, rain: null, amount: 12 })); } },
  });
  for (let i = 0; i < 6 && run.status === 'running'; i++) await engine.advance(run);
  assert.equal(run.status, 'completed', run.failureReason ?? '');
  assert.equal(asked.length, 1);
  assert.ok(briefs[0]!.body.endsWith(OVERSEAS_CREDIT), briefs[0]!.body);
});
