/**
 * @file 受付係の「その時の様子」と天気の確かめ（仕様書 第56.28節、ADR-0173）。
 *
 * 時間帯・季節・休み（会社の営業日）の決め方、住所から予報の区域を決めること、予報から今日の天気を読むこと、
 * 気象庁へ送るものが区域の番号だけであること、取れないときに推測で埋めないことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JmaWeather, jmaPlaceOf, receptionBand, receptionDays, receptionMoment, receptionMomentText, receptionSeason } from '../src/index.js';

const TABLE = {
  offices: { '130000': { name: '東京都' }, '140000': { name: '神奈川県' }, '016000': { name: '石狩・空知・後志地方' } },
  class10s: { '130010': { name: '東京地方', parent: '130000' }, '140010': { name: '東部', parent: '140000' }, '016030': { name: '後志地方', parent: '016000' } },
  class15s: { '130011': { name: '23区西部', parent: '130010' }, '140011': { name: '横浜・川崎', parent: '140010' }, '016031': { name: '後志北部', parent: '016030' } },
  class20s: {
    '1310100': { name: '千代田区', parent: '130011' }, '1410011': { name: '横浜市北部', parent: '140011' }, '0139500': { name: 'ニセコ町', parent: '016031' },
  },
};

const FORECAST = [{
  timeSeries: [
    { timeDefines: ['2026-12-18T17:00:00+09:00', '2026-12-19T00:00:00+09:00'], areas: [{ area: { name: '東京地方', code: '130010' }, weathers: ['晴れ　夜　くもり', 'くもり'] }] },
    { timeDefines: ['2026-12-18T18:00:00+09:00', '2026-12-19T00:00:00+09:00'], areas: [{ area: { name: '東京地方', code: '130010' }, pops: ['20', '50'] }] },
  ],
}];

const weekdays = { businessDays: [1, 2, 3, 4, 5], holidaysClosed: true };

test('その時の様子: 時間帯・季節・休み（会社の営業日で決める）', () => {
  assert.deepEqual([5, 8, 11, 13, 16, 18, 20, 23, 3].map(receptionBand), ['早朝', '朝', '昼前', '昼過ぎ', '夕方の前', '夕方', '夜', '深夜', '深夜']);
  assert.equal(receptionSeason(1, 3), '年始（新年のあいさつの時期）');
  assert.equal(receptionSeason(12, 28), '年の瀬');
  assert.equal(receptionSeason(6, 10), '梅雨');
  assert.equal(receptionSeason(8, 1), '夏');
  // 2026-12-18 は金曜（明日は休み）、2026-12-21 は月曜（休み明け）、2026-12-19 は土曜（休み）
  assert.equal(receptionDays(Date.parse('2026-12-18T01:00:00Z'), weekdays), '明日は休み');
  assert.equal(receptionDays(Date.parse('2026-12-21T01:00:00Z'), weekdays), '休み明け');
  assert.equal(receptionDays(Date.parse('2026-12-19T01:00:00Z'), weekdays), '今日は会社の休みの日');
  assert.equal(receptionDays(Date.parse('2026-12-18T01:00:00Z'), { businessDays: [0, 1, 2, 3, 4, 5, 6], holidaysClosed: false }), '', '年中無休の会社');
  // 2027-04-28（水）の次は昭和の日から始まる休み（29 木・祝）。30 日は平日
  assert.equal(receptionDays(Date.parse('2027-04-28T01:00:00Z'), weekdays), '明日は休み');
  // 2027-05-01（土）からの連休
  assert.equal(receptionDays(Date.parse('2027-04-30T01:00:00Z'), weekdays), '明日から 5 連休');
  const m = receptionMoment(new Date('2026-12-18T09:30:00Z'), null, weekdays);
  assert.deepEqual(m, { date: '12月18日（金）', season: '冬', band: '夕方', days: '明日は休み', weather: null });
  assert.match(receptionMomentText(m), /天気: 分からない（天気・日差し・雨・雪には触れない）/);
  assert.doesNotMatch(receptionMomentText(m, false), /時間帯/);
});

test('予報の区域: 住所の市区町村から決める。大きな市・郡も合わせ、無ければ都道府県', () => {
  assert.deepEqual(jmaPlaceOf(TABLE, '〒100-0001 東京都千代田区千代田1-1'), { office: '130000', class10: '130010', city: '千代田区', area: '東京地方' });
  assert.deepEqual(jmaPlaceOf(TABLE, '神奈川県横浜市港北区日吉'), { office: '140000', class10: '140010', city: '横浜市', area: '神奈川県東部' });
  assert.deepEqual(jmaPlaceOf(TABLE, '北海道虻田郡ニセコ町'), { office: '016000', class10: '016030', city: 'ニセコ町', area: '北海道後志地方' });
  assert.deepEqual(jmaPlaceOf(TABLE, '東京都八王子市'), { office: '130000', class10: '', city: '', area: '東京都' });
  assert.equal(jmaPlaceOf(TABLE, '住所の分からない文'), null);
});

test('天気: 区域の番号だけを送って今日の天気と雨の確率を読み、覚えておく。取れなければ null', async () => {
  const urls: string[] = [];
  const fetcher = (async (url: string) => {
    urls.push(url);
    const body = url.endsWith('area.json') ? TABLE : FORECAST;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  const w = new JmaWeather(fetcher, () => new Date('2026-12-18T09:00:00Z'));
  assert.deepEqual(await w.today('東京都千代田区千代田1-1'), { area: '東京地方', text: '晴れ 夜 くもり', rain: 20 });
  await w.today('東京都千代田区千代田1-1');
  assert.deepEqual(urls, ['https://www.jma.go.jp/bosai/common/const/area.json', 'https://www.jma.go.jp/bosai/forecast/data/forecast/130000.json'], '地域の表と予報は覚えておく');
  assert.ok(urls.every((u) => !u.includes('千代田')), '住所は送らない');
  assert.equal(await w.today(''), null);

  const down = new JmaWeather((async () => { throw new Error('つながらない'); }) as unknown as typeof fetch);
  assert.equal(await down.today('東京都千代田区'), null);
  // 予報に今日の分が無ければ（日付が変わった後の古い予報）、推測で埋めない
  const late = new JmaWeather(fetcher, () => new Date('2026-12-20T01:00:00Z'));
  assert.equal(await late.today('東京都千代田区'), null);
});
