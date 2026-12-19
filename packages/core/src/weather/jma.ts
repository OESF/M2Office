/**
 * @file 気象庁の公開の予報を読む（受付係の今日の天気とブリーフの予報。仕様書 第56.28節・第9.5.5.1.3節）。
 *
 * 住所や市区町村の名前から予報の区域を決め、気象庁の予報の JSON を読む。鍵は要らない。渡すのは区域の番号だけ。
 * 地域の表は 1 日、予報は 1 時間、サーバーの中で覚える。取れなければ `null`（推測で埋めない）。
 */

import { prefectureOf } from '../subsidies/jgrants.js';
import type { ReceptionWeather } from '../reception/moment.js';
import { JMA_WEATHER_WORDS } from './words.js';

/** 都道府県（JIS の番号の順）。 */
const PREFECTURES = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
];

/** 市区町村が分からないときの、都道府県の代わりの予報の区域（北海道は札幌、鹿児島は本土、沖縄は本島）。 */
const PREFECTURE_OFFICE: Record<string, string> = { '01': '016000', '46': '460100', '47': '471000' };

/** 予報のファイルが、隣の区域のものにまとめられている区域（十勝は釧路・根室、奄美は鹿児島。自分の番号では取れない）。 */
const OFFICE_FILE: Record<string, string> = { '014030': '014100', '460040': '460100' };

const BASE = 'https://www.jma.go.jp/bosai';
const AREA_TTL = 24 * 3_600_000;
const FORECAST_TTL = 3_600_000;
const JST = 9 * 3_600_000;

interface AreaNode { name: string; parent?: string }
interface AreaTable { offices: Record<string, AreaNode>; class10s: Record<string, AreaNode>; class15s: Record<string, AreaNode>; class20s: Record<string, AreaNode> }
interface ForecastArea {
  area: { name: string; code: string };
  weathers?: string[]; weatherCodes?: string[]; pops?: string[]; temps?: string[]; tempsMin?: string[]; tempsMax?: string[];
}
interface ForecastSeries { timeDefines: string[]; areas: ForecastArea[] }
type Forecast = { timeSeries: ForecastSeries[] }[];

/** 予報の区域（府県予報区と一次細分区域）。 */
export interface JmaPlace {
  office: string;
  class10: string;
  /** 市区町村の名前（「横浜市」）。都道府県までしか分からなければ空 */
  city: string;
  /** 区域の名前（「東京地方」「神奈川県東部」）。 */
  area: string;
}

/** 1 日分の予報。届いていない項目は `null`（推測で埋めない）。 */
export interface JmaDay {
  /** YYYY-MM-DD（日本時間） */
  date: string;
  text: string;
  max: number | null;
  /** 最低気温。今日の分は気象庁が出さないので、いつも `null` */
  min: number | null;
  /** 雨か雪の降る確率（%）。今日は、これからの時間のいちばん高いもの */
  rain: number | null;
}

/**
 * 市区町村の一覧（名前と、代わりの区域の番号）。
 *
 * @remarks 区域の表は、広い市町村を「横浜市北部」「松本市乗鞍上高地」「佐世保市（宇久地域）」のように分けてある。番号の先頭 5 桁が市町村で、
 * 分けたうちのいちばん小さい番号が中心の所なので、それを代わりにする（2026-12-19 に全国の表で確かめた）
 */
function cities(table: AreaTable): { code: string; name: string }[] {
  const out = new Map<string, { code: string; name: string }>();
  for (const code of Object.keys(table.class20s).sort()) {
    if (out.has(code.slice(0, 5))) continue;
    out.set(code.slice(0, 5), { code, name: cityName(code, table.class20s[code]!.name) });
  }
  return [...out.values()];
}

/** 分けてある市町村（番号の下 2 桁が 00 でない）の名前を、市町村の名前にそろえる。 */
const cityName = (code: string, name: string) => (code.endsWith('00') ? name : /^.+?[市町村]/.exec(name)?.[0] ?? name);

/** 区域の番号から、予報の区域と名前を組み立てる。 */
function placeAt(table: AreaTable, class20: string): JmaPlace | null {
  const class10 = table.class15s[table.class20s[class20]?.parent ?? '']?.parent ?? '';
  const office = table.class10s[class10]?.parent ?? '';
  if (!table.offices[office]) return null;
  const pref = PREFECTURES[Number(class20.slice(0, 2)) - 1] ?? '';
  const name = table.class10s[class10]!.name;
  // 「東部」だけではどこか分からないので、都道府県の名前を添える
  return { office, class10, city: cityName(class20, table.class20s[class20]!.name), area: name.startsWith(pref.slice(0, 2)) ? name : `${pref}${name}` };
}

/**
 * 都道府県の無い書き方（「横浜市港北区・日吉駅」）から区域を決める。
 *
 * @returns 同じ名前の市がほかの区域にもあれば `null`（府中市は東京と広島にある。推測しない）
 */
function placeWithoutPrefecture(table: AreaTable, text: string): JmaPlace | null {
  for (const part of text.split(/[・、,/\s]+/)) {
    const places = cities(table).filter((c) => /[市町村]$/.test(c.name) && part.startsWith(c.name)).map((c) => placeAt(table, c.code)).filter((p): p is JmaPlace => !!p);
    if (new Set(places.map((p) => p.class10)).size === 1) return places[0]!;
  }
  return null;
}

/**
 * 住所から予報の区域を決める。市区町村の名前が住所に入っていればその区域、無ければ都道府県の区域。
 *
 * @returns 決まらなければ `null`
 */
export function jmaPlaceOf(table: AreaTable, address: string): JmaPlace | null {
  const full = address.normalize('NFKC').trim();
  const pref = prefectureOf(full);
  const index = PREFECTURES.indexOf(pref);
  if (index < 0) return placeWithoutPrefecture(table, full);
  const code = String(index + 1).padStart(2, '0');
  const rest = full.slice(full.indexOf(pref) + pref.length);
  // 郡の名前は予報の区域の表に無い（「虻田郡ニセコ町」→「ニセコ町」）
  const town = rest.replace(/^.{1,6}?郡/, '');
  const best = cities(table)
    .filter((c) => c.code.startsWith(code) && (rest.startsWith(c.name) || town.startsWith(c.name)))
    .sort((x, y) => y.name.length - x.name.length)[0]?.code;
  const found = best ? placeAt(table, best) : null;
  if (found) return found;
  const office = PREFECTURE_OFFICE[code] ?? Object.keys(table.offices).find((o) => o.startsWith(code));
  return office && table.offices[office] ? { office, class10: '', city: '', area: pref } : null;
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

/**
 * 予報の JSON から、日ごとの天気・気温・雨の確率を読む（今日から 7 日ほど）。
 *
 * @param station 区域の代わりの気温の地点の番号（分からなければ空。気温は `null` になる）
 * @param weeks 週間の予報での区域の番号の候補（週間は、いくつかの区域をまとめていることがある）
 * @remarks 3 日先までは短い予報、その先は週間の予報を使う。届いていない日は返さない
 */
export function jmaDays(forecast: Forecast, place: JmaPlace, station: string, weeks: string[], now: Date): JmaDay[] {
  const days = new Map<string, JmaDay>();
  const at = (date: string): JmaDay => {
    const d = days.get(date) ?? { date, text: '', max: null, min: null, rain: null };
    days.set(date, d);
    return d;
  };
  const num = (v: string | undefined) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const [weekly, weeklyTemps] = forecast[1]?.timeSeries ?? [];
  if (weekly) {
    const codes = [...weeks, place.class10, place.office];
    const k = weekly.areas.length === 1 ? 0 : weekly.areas.findIndex((a) => codes.includes(a.area.code));
    weekly.timeDefines.forEach((t, i) => {
      const w = weekly.areas[k];
      const text = JMA_WEATHER_WORDS[w?.weatherCodes?.[i] ?? ''];
      if (!text) return;
      const temps = weeklyTemps?.areas[k];
      Object.assign(at(t.slice(0, 10)), { text, rain: num(w?.pops?.[i]), max: num(temps?.tempsMax?.[i]), min: num(temps?.tempsMin?.[i]) });
    });
  }
  const [weathers, pops, temps] = forecast[0]?.timeSeries ?? [];
  const pick = (s: ForecastSeries | undefined) => s?.areas.find((a) => a.area.code === place.class10) ?? (place.class10 ? undefined : s?.areas[0]);
  const today = new Date(now.getTime() + JST).toISOString().slice(0, 10);
  weathers?.timeDefines.forEach((t, i) => {
    const text = pick(weathers)?.weathers?.[i]?.replace(/[\s　]+/g, ' ').trim();
    if (text) at(t.slice(0, 10)).text = text;
  });
  const rain = new Map<string, number>();
  pops?.timeDefines.forEach((t, i) => {
    const v = num(pick(pops)?.pops?.[i]);
    if (v === null || Date.parse(t) + 6 * 3_600_000 <= now.getTime()) return;
    rain.set(t.slice(0, 10), Math.max(v, rain.get(t.slice(0, 10)) ?? 0));
  });
  for (const [date, v] of rain) at(date).rain = v;
  const spot = temps?.areas.find((a) => a.area.code === station);
  temps?.timeDefines.forEach((t, i) => {
    const v = num(spot?.temps?.[i]);
    if (v === null) return;
    // 9 時の値が日中の最高、0 時の値が朝の最低。今日の 0 時の値は埋め草（最高と同じ数など）なので使わない
    if (t.slice(11, 13) === '09') at(t.slice(0, 10)).max = v;
    else if (t.slice(0, 10) > today) at(t.slice(0, 10)).min = v;
  });
  return [...days.values()].filter((d) => d.text && d.date >= today).sort((a, b) => a.date.localeCompare(b.date));
}

/** 気象庁の予報を読む口。 */
export class JmaWeather {
  private readonly cache = new Map<string, { at: number; data: unknown }>();

  /**
   * @param fetcher 取りに行く口（試しでは偽物を渡す）
   * @param now いまの時刻
   */
  constructor(private readonly fetcher: typeof fetch = fetch, private readonly now: () => Date = () => new Date()) {}

  /** 覚えていればそれを、無ければ読みに行く。取れなければ `null`（失敗は覚えない）。 */
  private async read<T>(path: string, ttl: number, valid: (d: T) => boolean): Promise<T | null> {
    const t = this.now().getTime();
    const kept = this.cache.get(path);
    if (kept && t - kept.at <= ttl) return kept.data as T;
    try {
      const res = await this.fetcher(`${BASE}/${path}`, { signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
      const data = res.ok ? ((await res.json()) as T) : null;
      if (data === null || !valid(data)) return null;
      this.cache.set(path, { at: t, data });
      return data;
    } catch {
      return null;
    }
  }

  private load(place: JmaPlace): Promise<Forecast | null> {
    return this.read<Forecast>(`forecast/data/forecast/${OFFICE_FILE[place.office] ?? place.office}.json`, FORECAST_TTL, Array.isArray);
  }

  /**
   * 住所か市区町村の名前から、予報の区域を決める。
   *
   * @returns `unknown` は日本の中の場所として決まらない、`null` は区域の表が取れない
   */
  async place(address: string): Promise<JmaPlace | 'unknown' | null> {
    const table = await this.read<AreaTable>('common/const/area.json', AREA_TTL, (d) => !!d?.class20s);
    return table ? jmaPlaceOf(table, address) ?? 'unknown' : null;
  }

  /**
   * 会社の住所の地域の今日の天気。
   *
   * @remarks 危険度: read（気象庁へ区域の番号だけを送る。会社や人の情報は送らない）
   * @returns 取れなければ `null`
   */
  async today(address: string): Promise<ReceptionWeather | null> {
    if (!address.trim()) return null;
    const place = await this.place(address);
    if (!place || place === 'unknown') return null;
    const f = await this.load(place);
    return f ? jmaToday(f, place, this.now()) : null;
  }

  /**
   * 区域の、今日から 7 日ほどの日ごとの予報。
   *
   * @remarks 危険度: read（気象庁へ区域の番号だけを送る）
   * @returns 取れなければ `null`
   */
  async days(place: JmaPlace): Promise<JmaDay[] | null> {
    const [f, stations, weeks] = await Promise.all([
      this.load(place),
      this.read<Record<string, { class10: string; amedas: string[] }[]>>('forecast/const/forecast_area.json', AREA_TTL, (d) => typeof d === 'object'),
      this.read<Record<string, string[]>>('forecast/const/week_area05.json', AREA_TTL, (d) => typeof d === 'object'),
    ]);
    if (!f) return null;
    const list = stations?.[place.office] ?? [];
    const station = (place.class10 ? list.find((x) => x.class10 === place.class10) : list[0])?.amedas[0] ?? '';
    const days = jmaDays(f, place, station, weeks?.[place.class10] ?? [], this.now());
    return days.length ? days : null;
  }
}
