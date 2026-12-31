/**
 * @file ブリーフに載せる場所ごとの天気（仕様書 第9.5.5.1.3節・第9.5.5.1.7節、ADR-0176・ADR-0236）。
 *
 * 会社（勤務地）と自宅を別に扱い、予報の区域が同じときだけ 1 つにまとめる。予定から読み取った出張先を足す。
 * 場所の決め方・まとめ方・出す日は、ここの決まったプログラムが決める。推論は予定から地名と日付を読み取るだけ。
 */

import { findCity } from './cities.js';
import type { JmaDay, JmaPlace, JmaWeather } from './jma.js';
import type { OverseasDay, OverseasWeather } from './overseas.js';

/** 一度に伝える出張先の数。 */
const TRIPS_MAX = 5;
const DAY = 86_400_000;

/** 予定から読み取った出張先。 */
export interface BriefTrip {
  /** 都道府県と市区町村（「福岡県福岡市」）。海外なら、見出しに出す日本語の都市の名前（「シンガポール」） */
  place: string;
  /** 海外なら、国か地域の 2 文字の記号・英語の都市の名前・州の名前。国内なら無い */
  country?: string;
  city?: string;
  region?: string;
  /** 行く日（YYYY-MM-DD） */
  from: string;
  /** 終わる日（YYYY-MM-DD。その日を含む） */
  to: string;
}

/** 調べるもの。 */
export interface BriefWeatherInput {
  /** `today` は今日（出張先は前の日から終わる日まで）、`week` は今日から 7 日 */
  range: 'today' | 'week';
  /** 今日（YYYY-MM-DD。日本時間） */
  today: string;
  /** 会社か勤務地。`label` は「会社」か「勤務地」 */
  office: { label: string; address: string; reading: string };
  /** 自宅。登録が無ければ空 */
  home: { address: string; reading: string };
  trips: BriefTrip[];
}

/** 場所 1 つの天気。 */
export interface BriefWeatherPlace {
  /** 見出し（「会社（横浜市）」「会社・自宅（東京地方）」「出張先（福岡市）」） */
  name: string;
  /** 予報の区域（「東京地方」） */
  area: string;
  /** 予報が取れなければ空。海外は降る量を持つ */
  days: (JmaDay | OverseasDay)[];
}

/** 日本の外への出張か。 */
export const isOverseas = (t: Pick<BriefTrip, 'country'>): boolean => !['', 'JP'].includes((t.country ?? '').trim().toUpperCase());

/** ブリーフに載せる天気。 */
export interface BriefWeather {
  places: BriefWeatherPlace[];
  /** 地域が決まらなかった会社・自宅（「自宅」など）。出張先は入れない（はっきりしない地名は載せないため） */
  undecided: string[];
}

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/**
 * 会社・自宅・出張先の天気をまとめる。
 *
 * @returns 区域の表が取れなければ `null`（気象庁につながらない）
 * @remarks
 * - 登録された住所を先に使い、区域が決まらないとき（「日吉駅」など）だけ推論の読み取り（`reading`）を使う
 * - 会社か自宅と同じ区域の出張先は載せない（同じ予報になるため）
 * - 出張先は市区町村まで決まったものだけ。都道府県だけでは、どこの天気か分からない
 */
export async function briefWeather(jma: Pick<JmaWeather, 'place' | 'days'>, input: BriefWeatherInput): Promise<BriefWeather | null> {
  const last = addDays(input.today, 6);
  const undecided: string[] = [];
  const spots: { label: string; place: JmaPlace; from: string; to: string }[] = [];
  const baseTo = input.range === 'today' ? input.today : last;
  for (const b of [input.office, { label: '自宅', ...input.home }]) {
    if (!b.address.trim()) continue;
    let place = await jma.place(b.address);
    if (place === 'unknown' && b.reading.trim()) place = await jma.place(b.reading);
    if (place === null) return null;
    if (place === 'unknown') { undecided.push(b.label); continue; }
    const same = spots.find((s) => s.place.class10 === place.class10 && s.place.office === place.office);
    if (same) same.label += `・${b.label}`;
    else spots.push({ label: b.label, place, from: input.today, to: baseTo });
  }
  const bases = spots.length;
  // 朝のブリーフでは、前の日の朝から（荷物の準備に間に合うように）
  const until = input.range === 'today' ? addDays(input.today, 1) : last;
  const trips = input.trips
    .filter((t) => !isOverseas(t) && isDate(t.from) && isDate(t.to) && t.from <= t.to && t.to >= input.today && t.from <= until)
    .sort((a, b) => a.from.localeCompare(b.from));
  for (const t of trips) {
    const place = await jma.place(t.place);
    if (place === null) return null;
    if (place === 'unknown' || !place.city) continue;
    const from = t.from < input.today ? input.today : t.from;
    const i = spots.findIndex((s) => s.place.class10 === place.class10 && s.place.office === place.office);
    if (i >= 0 && i < bases) continue;
    if (i >= 0) { if (t.to > spots[i]!.to) spots[i]!.to = t.to; continue; }
    if (spots.length - bases < TRIPS_MAX) spots.push({ label: '出張先', place, from, to: t.to });
  }
  const places = await Promise.all(spots.map(async (s) => ({
    name: `${s.label}（${s.label.includes('・') || !s.place.city ? s.place.area : s.place.city}）`,
    area: s.place.area,
    days: ((await jma.days(s.place)) ?? []).filter((d) => d.date >= s.from && d.date <= s.to),
  })));
  return { places, undecided };
}

/** その場所の、いまの日付。 */
const dayIn = (zone: string, now: Date): string => new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(now);

/**
 * 海外の出張先の天気をまとめる（第9.5.5.1.7節）。出す日の決まりは国内と同じで、日付は現地の日付で区切る。
 *
 * @param find 都市の名前から位置を引く口（試しでは小さい表を渡す）
 * @returns `undecided` は、表に無いか 1 つに決まらなかった出張先（「出張先（ポートランド）」）
 */
export async function overseasTrips(
  weather: Pick<OverseasWeather, 'days'>, input: Pick<BriefWeatherInput, 'range' | 'today' | 'trips'>, now: Date = new Date(), find: typeof findCity = findCity,
): Promise<BriefWeather> {
  const until = addDays(input.today, input.range === 'today' ? 1 : 6);
  const undecided = new Set<string>();
  const spots = new Map<string, { name: string; city: NonNullable<Awaited<ReturnType<typeof findCity>>>; from: string; to: string }>();
  const trips = input.trips
    // 日本より遅れた所では、日本の昨日がまだ今日なので、終わりは 1 日余裕を見る
    .filter((t) => isOverseas(t) && isDate(t.from) && isDate(t.to) && t.from <= t.to && t.to >= addDays(input.today, -1) && t.from <= until)
    .sort((a, b) => a.from.localeCompare(b.from));
  for (const t of trips) {
    const name = `出張先（${(t.place || t.city || '').slice(0, 40)}）`;
    const city = await find(t.country ?? '', t.city ?? '', t.region ?? '');
    if (!city) { undecided.add(name); continue; }
    const same = spots.get(city.label);
    if (same) { if (t.to > same.to) same.to = t.to; continue; }
    if (spots.size < TRIPS_MAX) spots.set(city.label, { name, city, from: t.from, to: t.to });
  }
  const places: BriefWeatherPlace[] = [];
  for (const s of spots.values()) {
    const from = [s.from, dayIn(s.city.zone, now)].sort().at(-1)!;
    const to = input.range === 'week' && s.to > until ? until : s.to;
    if (from > to) continue;
    places.push({ name: s.name, area: s.city.label, days: ((await weather.days(s.city)) ?? []).filter((d) => d.date >= from && d.date <= to) });
  }
  return { places, undecided: [...undecided] };
}
