/**
 * @file 受付係が一声を添えるための「その時の様子」（日付・曜日・季節・休み・時間帯・天気。仕様書 第56.28節）。
 *
 * 従業員への一声を作る推論と、来訪者を迎える声の受付の両方に渡す。個人の情報は入れない。
 */

import { closedReason } from '../scheduler/business-days.js';

/** 会社の地域の今日の天気（気象庁の予報から）。 */
export interface ReceptionWeather {
  /** 予報の区域の名前（例: 東京地方） */
  area: string;
  /** 今日の天気の文（例: 晴れ 夜 くもり） */
  text: string;
  /** これからの雨の確率の最大（%）。分からなければ `null` */
  rain: number | null;
}

/** その時の様子。 */
export interface ReceptionMoment {
  /** 例: 12月18日（金） */
  date: string;
  /** 季節（例: 冬・年の瀬） */
  season: string;
  /** 時間帯（例: 夕方） */
  band: string;
  /** 休みのこと（例: 明日から 3 連休）。特に無ければ空 */
  days: string;
  /** 天気。取れなければ `null`（推測で埋めない） */
  weather: ReceptionWeather | null;
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const JST = 9 * 3_600_000;

/** 日本の時刻での日付（YYYY-MM-DD）。 */
function jstDay(ms: number): string {
  return new Date(ms + JST).toISOString().slice(0, 10);
}

/** 時間帯の名前（日本の時刻の時から）。 */
export function receptionBand(hour: number): string {
  if (hour >= 5 && hour < 7) return '早朝';
  if (hour >= 7 && hour < 10) return '朝';
  if (hour >= 10 && hour < 12) return '昼前';
  if (hour >= 12 && hour < 15) return '昼過ぎ';
  if (hour >= 15 && hour < 17) return '夕方の前';
  if (hour >= 17 && hour < 19) return '夕方';
  if (hour >= 19 && hour < 22) return '夜';
  return '深夜';
}

/** 季節（月日から。年末・年始・梅雨を含む）。 */
export function receptionSeason(month: number, day: number): string {
  if (month === 1 && day <= 7) return '年始（新年のあいさつの時期）';
  if (month === 12 && day >= 25) return '年の瀬';
  if (month === 12 || month <= 2) return '冬';
  if (month === 3) return '早春';
  if (month <= 5) return '春';
  if (month === 6) return '梅雨';
  if (month <= 8) return '夏';
  if (month === 9) return '初秋';
  return '秋';
}

/**
 * 休みのこと（会社の営業日で決める）。今日が休みか、明日から休み・連休か、休み明けか。
 *
 * @param company 会社情報の営業する曜日と祝日の扱い
 */
export function receptionDays(ms: number, company: { businessDays?: number[]; holidaysClosed?: boolean }): string {
  const off = (offset: number) => closedReason(company, jstDay(ms + offset * 86_400_000), false) !== null;
  if (off(0)) return '今日は会社の休みの日';
  if (off(1)) {
    let n = 1;
    while (n < 10 && off(n + 1)) n += 1;
    return n >= 3 ? `明日から ${n} 連休` : '明日は休み';
  }
  if (off(-1)) return '休み明け';
  return '';
}

/**
 * その時の様子を組み立てる。
 *
 * @param now いまの時刻
 * @param weather 天気（取れなければ `null`）
 * @param company 会社情報の営業する曜日と祝日の扱い
 */
export function receptionMoment(now: Date, weather: ReceptionWeather | null, company: { businessDays?: number[]; holidaysClosed?: boolean }): ReceptionMoment {
  const ms = now.getTime();
  const j = new Date(ms + JST);
  const month = j.getUTCMonth() + 1;
  const day = j.getUTCDate();
  return {
    date: `${month}月${day}日（${WEEKDAYS[j.getUTCDay()]}）`,
    season: receptionSeason(month, day),
    band: receptionBand(j.getUTCHours()),
    days: receptionDays(ms, company),
    weather,
  };
}

/**
 * 推論に渡す様子の文。
 *
 * @param withBand 時間帯を入れるか（1 日分の一声を作るときは入れない）
 */
export function receptionMomentText(m: ReceptionMoment, withBand = true): string {
  const w = m.weather
    ? `${m.weather.area}の今日の天気: ${m.weather.text}${m.weather.rain !== null ? `（これからの雨の確率 ${m.weather.rain}%）` : ''}`
    : '天気: 分からない（天気・日差し・雨・雪には触れない）';
  return [`日付: ${m.date}`, `季節: ${m.season}`, withBand ? `時間帯: ${m.band}` : '', m.days ? `休み: ${m.days}` : '', w].filter(Boolean).join('\n');
}
