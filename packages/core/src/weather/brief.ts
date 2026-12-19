/**
 * @file ブリーフに載せる場所ごとの天気（仕様書 第9.5.5.1.3節、ADR-0176）。
 *
 * 会社（勤務地）と自宅を別に扱い、予報の区域が同じときだけ 1 つにまとめる。予定から読み取った出張先を足す。
 * 場所の決め方・まとめ方・出す日は、ここの決まったプログラムが決める。推論は予定から地名と日付を読み取るだけ。
 */

import type { JmaDay, JmaPlace, JmaWeather } from './jma.js';

/** 一度に伝える出張先の数。 */
const TRIPS_MAX = 5;
const DAY = 86_400_000;

/** 予定から読み取った出張先。 */
export interface BriefTrip {
  /** 都道府県と市区町村（「福岡県福岡市」） */
  place: string;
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
  /** 予報が取れなければ空 */
  days: JmaDay[];
}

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
    .filter((t) => isDate(t.from) && isDate(t.to) && t.from <= t.to && t.to >= input.today && t.from <= until)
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
