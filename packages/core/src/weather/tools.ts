/**
 * @file ブリーフの天気を読むツール（`weather.forecast`。仕様書 第9.5.5.1.3節・第9.5.5.1.7節、ADR-0176・ADR-0236）。
 */

import { opt, rArr, rNum, rObj, rStr, common } from '../tools/returns.js';
import type { Tool } from '../tools/registry.js';
import { briefWeather, isOverseas, overseasTrips, type BriefTrip } from './brief.js';
import { OVERSEAS_CREDIT } from './overseas.js';

const text = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 100) : '');
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/**
 * 会社（勤務地）・自宅・出張先の天気を返す。
 *
 * @remarks
 * 危険度: `read`。気象庁へ送るのは予報の区域の番号だけ、ノルウェー気象局へ送るのは都市の中心の緯度と経度だけで、予定の中身・住所・人の情報は送らない。
 * 会社と自宅の場所は、推論に渡させずに本人の登録から読む。本人がブリーフから天気を外していれば調べない。
 */
export const weatherForecast: Tool = {
  name: 'weather.forecast',
  risk: 'read',
  activityLabel: '天気を調べています',
  helpText: '会社（勤務地）・自宅・出張先の天気予報を調べます。国内は気象庁の予報で、送るのは予報の区域の番号だけです。海外の出張先はノルウェー気象局の予報で、送るのは都市の緯度と経度だけです',
  description: '依頼した本人の会社（勤務地）・自宅と、予定にある出張先の天気予報（国内は気象庁、海外はノルウェー気象局）を返す。会社と自宅の場所は登録から読むので、渡すのは出張先と、登録の読み取りだけ。'
    + 'places は場所ごとの天気（name が見出し。会社と自宅の区域が同じなら 1 つにまとめてある）。days の max・min は気温（度）、rain は雨か雪の確率（%）で、無いものは null。今日の最低気温は気象庁が出さない。'
    + '海外は日付が現地の日付で、rain は無く、amount（雨や雪の量の目安。mm）がある。undecided は地域が決まらなかった会社・自宅・海外の出張先。notRead は取れなかったもの',
  args: {
    properties: {
      range: { type: 'string', enum: ['today', 'week'], description: '朝のブリーフは today、週次ブリーフは week' },
      trips: {
        type: 'array', description: '予定の題名と場所から読み取った出張先。無ければ空',
        items: { type: 'object', description: '{ place: 都道府県と市区町村（例: 福岡県福岡市）, from: 行く日, to: 終わる日 }。日付は YYYY-MM-DD で、終わる日を含む。海外なら place は日本語の都市の名前（例: シンガポール）にし、country（国か地域の 2 文字の記号。例: SG・US・TW）・city（英語の都市の名前。例: Singapore）・region（州や省の英語の名前。例: Oregon。無ければ空）を足す' },
      },
      home: { type: 'string', description: 'profile.read の home を「都道府県と市区町村」に読み替えたもの（例: 日吉駅 → 神奈川県横浜市）。登録が無ければ空' },
      office: { type: 'string', description: 'profile.read の workplace を「都道府県と市区町村」に読み替えたもの。登録が無ければ空' },
    },
    required: ['range'],
  },
  returns: {
    properties: {
      ...common('source', 'available', 'reason'),
      url: rStr('出どころのページ（気象庁の天気予報）'),
      places: rArr(rObj({
        name: rStr('見出し（「会社（横浜市）」など）'),
        area: rStr('予報の区域'),
        days: rArr(rObj({
          date: rStr('日付（YYYY-MM-DD）'), weekday: rStr('曜日'), text: rStr('天気'),
          max: rNum('最高気温（度）', { nullable: true }), min: rNum('最低気温（度）', { nullable: true }), rain: rNum('雨か雪の確率（%）', { nullable: true }), amount: opt(rNum('雨や雪の量の目安（mm。海外だけ）', { nullable: true })),
        }, '1 日分'), '日ごとの予報。空なら取れなかった'),
      }, '場所 1 つ'), '場所ごとの天気'),
      undecided: rArr(rStr('「会社」「勤務地」「自宅」「出張先（…）」'), '地域が決まらなかったもの'),
      notRead: opt(rStr('取れなかったもの')), credit: opt(rStr('海外の予報の出どころ。M2Office が本文に添えるので、書かなくてよい')),
    },
  },
  async invoke(args, ctx) {
    const range = args['range'] === 'week' ? 'week' as const : 'today' as const;
    const none = (reason: string) => ({ available: false, reason, source: 'external', url: JMA_URL, places: [], undecided: [] });
    const [prefs, settings] = await Promise.all([ctx.repo.getUserSettings(ctx.tenantId, ctx.userId), ctx.repo.getTenantSettings(ctx.tenantId)]);
    const omitted = range === 'week' ? (prefs.brief.weeklyOmit ?? []).includes('weather') : prefs.brief.omit.includes('weather');
    if (omitted) return none('本人がブリーフから天気を外しています。見出しごと書かない');
    if (!ctx.weather) return none('天気を調べる準備がありません');
    const trips = (Array.isArray(args['trips']) ? args['trips'] : []).slice(0, 20).map((x): BriefTrip => {
      const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
      const from = text(o['from']);
      return { place: text(o['place']), country: text(o['country']), city: text(o['city']), region: text(o['region']), from, to: text(o['to']) || from };
    }).filter((t) => t.place || t.city);
    const own = prefs.profile.workplace?.trim() ?? '';
    const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    const abroad = ctx.overseasWeather && trips.some(isOverseas) ? await overseasTrips(ctx.overseasWeather, { range, today, trips }) : { places: [], undecided: [] };
    const r = await briefWeather(ctx.weather, {
      range, trips, today,
      office: { label: own ? '勤務地' : '会社', address: own || (settings.company.address ?? ''), reading: text(args['office']) },
      home: { address: prefs.profile.home ?? '', reading: text(args['home']) },
    });
    // 片方が取れなくても、取れたほうは伝える
    if (!r && abroad.places.length === 0) return none('気象庁につながりませんでした');
    return {
      available: true, source: 'external', url: JMA_URL, undecided: [...(r?.undecided ?? []), ...abroad.undecided],
      ...(r ? {} : { notRead: '会社・自宅・国内の出張先の天気（気象庁につながりませんでした）' }),
      ...(abroad.places.some((p) => p.days.length > 0) ? { credit: OVERSEAS_CREDIT } : {}),
      places: [...(r?.places ?? []), ...abroad.places].map((p) => ({ ...p, days: p.days.map((d) => ({ ...d, weekday: WEEKDAYS[new Date(`${d.date}T00:00:00Z`).getUTCDay()]! })) })),
    };
  },
};

const JMA_URL = 'https://www.jma.go.jp/bosai/forecast/';

export const WEATHER_TOOLS: Tool[] = [weatherForecast];
