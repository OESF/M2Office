/**
 * @file 会社の地域の今日の天気（気象庁の公開の予報。仕様書 第56.28節）。
 *
 * 会社の住所から予報の区域を決め、気象庁の予報の JSON を読む。鍵は要らない。渡すのは区域の番号だけ。
 * 地域の表は 1 日、予報は 1 時間、サーバーの中で覚える。取れなければ `null`（推測で埋めない）。
 */

import { prefectureOf } from '../subsidies/jgrants.js';
import type { ReceptionWeather } from './moment.js';

/** 都道府県（JIS の番号の順）。 */
const PREFECTURES = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
];

/** 市区町村が分からないときの、都道府県の代わりの予報の区域（北海道は札幌、鹿児島は本土、沖縄は本島）。 */
const PREFECTURE_OFFICE: Record<string, string> = { '01': '016000', '46': '460100', '47': '471000' };

const BASE = 'https://www.jma.go.jp/bosai';
const AREA_TTL = 24 * 3_600_000;
const FORECAST_TTL = 3_600_000;
const JST = 9 * 3_600_000;

interface AreaNode { name: string; parent?: string }
interface AreaTable { offices: Record<string, AreaNode>; class10s: Record<string, AreaNode>; class15s: Record<string, AreaNode>; class20s: Record<string, AreaNode> }
interface ForecastArea { area: { name: string; code: string }; weathers?: string[]; pops?: string[] }
interface ForecastSeries { timeDefines: string[]; areas: ForecastArea[] }
type Forecast = { timeSeries: ForecastSeries[] }[];

/** 予報の区域（府県予報区と一次細分区域）。 */
export interface JmaPlace {
  office: string;
  class10: string;
}

/**
 * 住所から予報の区域を決める。市区町村の名前が住所に入っていればその区域、無ければ都道府県の区域。
 *
 * @returns 決まらなければ `null`
 */
export function jmaPlaceOf(table: AreaTable, address: string): JmaPlace | null {
  const pref = prefectureOf(address);
  const index = PREFECTURES.indexOf(pref);
  if (index < 0) return null;
  const code = String(index + 1).padStart(2, '0');
  const full = address.normalize('NFKC');
  const rest = full.slice(full.indexOf(pref) + pref.length);
  // 郡の名前は予報の区域の表に無い（「虻田郡ニセコ町」→「ニセコ町」）
  const town = rest.replace(/^.{1,6}?郡/, '');
  let best: string | null = null;
  let bestLength = 0;
  for (const [c, n] of Object.entries(table.class20s)) {
    // 大きな市は「横浜市北部」のように分けてある。市の名前で合わせる
    const name = n.name.replace(/[北南東西]部$/, '');
    if (!c.startsWith(code) || !(rest.startsWith(name) || town.startsWith(name))) continue;
    if (name.length > bestLength) { best = c; bestLength = name.length; }
  }
  if (best) {
    const c15 = table.class20s[best]!.parent ?? '';
    const c10 = table.class15s[c15]?.parent ?? '';
    const office = table.class10s[c10]?.parent ?? '';
    if (table.offices[office]) return { office, class10: c10 };
  }
  const office = PREFECTURE_OFFICE[code] ?? Object.keys(table.offices).find((o) => o.startsWith(code));
  return office && table.offices[office] ? { office, class10: '' } : null;
}

/**
 * 予報の JSON から今日の天気を読む。
 *
 * @param now いまの時刻（今日の日付と、これからの雨の確率に使う）
 */
export function jmaToday(forecast: Forecast, place: JmaPlace, now: Date): ReceptionWeather | null {
  const series = forecast[0]?.timeSeries ?? [];
  const today = new Date(now.getTime() + JST).toISOString().slice(0, 10);
  const pick = (s: ForecastSeries | undefined) => s?.areas.find((a) => a.area.code === place.class10) ?? s?.areas[0];
  const w = pick(series[0]);
  const i = series[0]?.timeDefines.findIndex((t) => t.slice(0, 10) === today) ?? -1;
  const text = i >= 0 ? w?.weathers?.[i]?.replace(/[\s\u3000]+/g, ' ').trim() : '';
  if (!w || !text) return null;
  const p = pick(series[1]);
  const pops = (series[1]?.timeDefines ?? [])
    .map((t, k) => ({ start: Date.parse(t), pop: Number(p?.pops?.[k] ?? NaN) }))
    .filter((x) => new Date(x.start + JST).toISOString().slice(0, 10) === today && x.start + 6 * 3_600_000 > now.getTime() && Number.isFinite(x.pop));
  return { area: w.area.name, text, rain: pops.length ? Math.max(...pops.map((x) => x.pop)) : null };
}

/** 気象庁の予報を読む口。 */
export class JmaWeather {
  private table: { at: number; data: AreaTable } | null = null;
  private readonly forecasts = new Map<string, { at: number; data: Forecast }>();

  /**
   * @param fetcher 取りに行く口（試しでは偽物を渡す）
   * @param now いまの時刻
   */
  constructor(private readonly fetcher: typeof fetch = fetch, private readonly now: () => Date = () => new Date()) {}

  private async json<T>(url: string): Promise<T | null> {
    try {
      const res = await this.fetcher(url, { signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
      return res.ok ? ((await res.json()) as T) : null;
    } catch {
      return null;
    }
  }

  /**
   * 会社の住所の地域の今日の天気。
   *
   * @remarks 危険度: read（気象庁へ区域の番号だけを送る。会社や人の情報は送らない）
   * @returns 取れなければ `null`
   */
  async today(address: string): Promise<ReceptionWeather | null> {
    if (!address.trim()) return null;
    const t = this.now().getTime();
    if (!this.table || t - this.table.at > AREA_TTL) {
      const data = await this.json<AreaTable>(`${BASE}/common/const/area.json`);
      if (data?.class20s) this.table = { at: t, data };
    }
    if (!this.table) return null;
    const place = jmaPlaceOf(this.table.data, address);
    if (!place) return null;
    let f = this.forecasts.get(place.office);
    if (!f || t - f.at > FORECAST_TTL) {
      const data = await this.json<Forecast>(`${BASE}/forecast/data/forecast/${place.office}.json`);
      if (Array.isArray(data)) this.forecasts.set(place.office, f = { at: t, data });
    }
    return f ? jmaToday(f.data, place, this.now()) : null;
  }
}
