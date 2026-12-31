/**
 * @file 海外の都市の予報を読む（仕様書 第9.5.5.1.7節、ADR-0236）。
 *
 * ノルウェー気象局（MET Norway）の `locationforecast`。鍵は要らない。送るのは都市の中心の緯度と経度と、M2Office の名乗りだけ。
 * 規約（https://api.met.no/doc/TermsOfService）に合わせ、答えの期限までは覚えたものを使い、変わったかを確かめてから取り直す。
 */

import type { City } from './cities.js';
import type { JmaDay } from './jma.js';

const URL_BASE = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
const HOUR = 3_600_000;
/** 覚えておく都市の数。 */
const CITIES_MAX = 200;
/** 取れなかった都市を、もう一度尋ねるまでの時間。 */
const RETRY_AFTER = 10 * 60_000;
/** 決まった時刻のブリーフから一度に尋ねないよう、ばらす幅。 */
const SPREAD_MS = 3_000;
/** 名乗りに書く、問い合わせ先。運営が自分の案内のページを設定していなければこれ */
const PROJECT_URL = 'https://github.com/OESF/M2Office';

/** ブリーフの最後に書く出どころ（CC BY 4.0 の表示。日ごとにまとめ直していることも書く）。 */
export const OVERSEAS_CREDIT = '海外: [ノルウェー気象局](https://api.met.no/)の予報をもとに作成（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）';

/** 日ごとの予報。雨の確率は出ない所が多いので、降る量を添える。 */
export interface OverseasDay extends JmaDay {
  /** 雨や雪の量の目安（mm）。日の一部しか予報が無ければ `null` */
  amount: number | null;
}

interface Period { summary?: { symbol_code?: string }; details?: { precipitation_amount?: number; air_temperature_max?: number; air_temperature_min?: number } }
interface Point { time: string; data: { instant?: { details?: { air_temperature?: number } }; next_1_hours?: Period; next_6_hours?: Period } }
interface Forecast { properties?: { timeseries?: Point[] } }

type Sky = '晴れ' | '晴れ時々くもり' | 'くもり' | '霧' | '雨' | 'みぞれ' | '雪';

/** 天気の記号（「lightrainshowers_day」）を言葉にする。知らない記号は `null`。 */
function skyOf(symbol: string): Sky | null {
  const s = symbol.replace(/_(day|night|polartwilight)$/, '');
  if (s === 'clearsky' || s === 'fair') return '晴れ';
  if (s === 'partlycloudy') return '晴れ時々くもり';
  if (s === 'cloudy') return 'くもり';
  if (s === 'fog') return '霧';
  if (s.includes('sleet')) return 'みぞれ';
  if (s.includes('snow')) return '雪';
  return s.includes('rain') ? '雨' : null;
}
const WET: ReadonlySet<Sky> = new Set(['雨', 'みぞれ', '雪']);

/** その時間帯での日付と時刻。 */
function clock(zone: string): (ms: number) => { date: string; hour: number } {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  return (ms) => {
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { date: `${p['year']}-${p['month']}-${p['day']}`, hour: Number(p['hour']) };
  };
}

/**
 * 予報を、現地の日付ごとにまとめる。
 *
 * @remarks
 * - 天気は日中（6 時〜21 時）で決める。半分以上で降るなら「雨」、一部なら「くもり、一時 雨」
 * - 朝の分が過ぎた日の最低気温、午後の分が過ぎた日の最高気温、日中の予報が足りない日の天気は、決められないので出さない
 */
export function overseasDays(points: readonly Point[], zone: string): OverseasDay[] {
  const at = clock(zone);
  interface Sum { from: number; to: number; max: number; min: number; amount: number; hours: Map<Sky, number>; thunder: boolean }
  const days = new Map<string, Sum>();
  const day = (d: string): Sum => days.get(d) ?? days.set(d, { from: 24, to: 0, max: -Infinity, min: Infinity, amount: 0, hours: new Map(), thunder: false }).get(d)!;
  const temp = (d: string, ...v: (number | undefined)[]) => {
    for (const x of v) if (typeof x === 'number') { const s = day(d); s.max = Math.max(s.max, x); s.min = Math.min(s.min, x); }
  };
  let covered = -Infinity;
  for (const p of points) {
    const t = Date.parse(p.time);
    if (!Number.isFinite(t)) continue;
    temp(at(t).date, p.data.instant?.details?.air_temperature);
    // 近い日は 1 時間ごと、先の日は 6 時間ごと。重なる分は数えない
    const [span, part] = p.data.next_1_hours ? [1, p.data.next_1_hours] as const : [6, p.data.next_6_hours] as const;
    if (!part || t < covered) continue;
    covered = t + span * HOUR;
    const middle = at(t + (span * HOUR) / 2);
    temp(middle.date, part.details?.air_temperature_max, part.details?.air_temperature_min);
    day(middle.date).amount += part.details?.precipitation_amount ?? 0;
    const symbol = part.summary?.symbol_code ?? '';
    const sky = skyOf(symbol);
    for (let i = 0; i < span; i++) {
      const { date, hour } = at(t + i * HOUR);
      const s = day(date);
      s.from = Math.min(s.from, hour);
      s.to = Math.max(s.to, hour + 1);
      if (!sky || hour < 6 || hour >= 21) continue;
      s.hours.set(sky, (s.hours.get(sky) ?? 0) + 1);
      s.thunder ||= symbol.includes('thunder');
    }
  }
  const out: OverseasDay[] = [];
  for (const [date, s] of [...days].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const total = [...s.hours.values()].reduce((n, h) => n + h, 0);
    // 日中の終わりまでの予報が無い日（予報の最後の日）は出さない。過ぎた分が無いだけの、今日は出す
    if (total === 0 || s.to < 18) continue;
    const top = (wet: boolean) => [...s.hours].filter(([k]) => WET.has(k) === wet).sort((a, b) => b[1] - a[1])[0]?.[0];
    const wet = [...s.hours].filter(([k]) => WET.has(k)).reduce((n, [, h]) => n + h, 0);
    const sky = wet * 2 >= total ? top(true)! : `${top(false)}${wet > 0 ? `、一時 ${top(true)}` : ''}`;
    out.push({
      date, text: `${sky}${s.thunder ? '（雷）' : ''}`,
      max: s.from <= 14 && Number.isFinite(s.max) ? Math.round(s.max) : null, min: s.from <= 6 && Number.isFinite(s.min) ? Math.round(s.min) : null,
      rain: null, amount: s.from <= 6 ? Math.round(s.amount * 10) / 10 : null,
    });
  }
  return out;
}

/** 都市の、今日からの日ごとの予報を読む口。 */
export class OverseasWeather {
  private readonly cache = new Map<string, { until: number; modified: string; days: OverseasDay[] | null }>();
  private readonly asking = new Map<string, Promise<OverseasDay[] | null>>();
  private readonly agent: string;

  /**
   * @param o.version M2Office の版（名乗りに書く）
   * @param o.contactUrl 運営の案内のページ。無ければプロジェクトのページ
   * @param o.fetcher 取りに行く口（試しでは偽物を渡す）
   * @param o.wait 尋ねる前に待つ口
   */
  constructor(private readonly o: { version: string; contactUrl?: string | undefined; fetcher?: typeof fetch; now?: () => Date; wait?: (ms: number) => Promise<void> }) {
    const contact = o.contactUrl && /^https?:\/\/\S+$/.test(o.contactUrl) ? o.contactUrl : PROJECT_URL;
    this.agent = `M2Office/${o.version} (+${contact})`;
  }

  private now(): number { return (this.o.now?.() ?? new Date()).getTime(); }

  /**
   * 現地の日付ごとの予報。
   *
   * @remarks 危険度: read（ノルウェー気象局へ、都市の中心の緯度と経度だけを送る。会社・人・予定の情報は送らない）
   * @returns 取れなければ `null`
   */
  async days(city: Pick<City, 'lat' | 'lon' | 'zone'>): Promise<OverseasDay[] | null> {
    const key = `lat=${city.lat.toFixed(2)}&lon=${city.lon.toFixed(2)}`;
    const kept = this.cache.get(key);
    if (kept && this.now() < kept.until) return kept.days;
    const running = this.asking.get(key);
    if (running) return running;
    const p = this.ask(key, city.zone).finally(() => this.asking.delete(key));
    this.asking.set(key, p);
    return p;
  }

  private async ask(key: string, zone: string): Promise<OverseasDay[] | null> {
    const kept = this.cache.get(key);
    const keep = (until: number, modified: string, days: OverseasDay[] | null) => {
      this.cache.delete(key);
      this.cache.set(key, { until, modified, days });
      if (this.cache.size > CITIES_MAX) this.cache.delete(this.cache.keys().next().value!);
      return days;
    };
    try {
      await (this.o.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(Math.random() * SPREAD_MS);
      const res = await (this.o.fetcher ?? fetch)(`${URL_BASE}?${key}`, {
        signal: AbortSignal.timeout(10_000), redirect: 'error',
        headers: { accept: 'application/json', 'user-agent': this.agent, ...(kept?.days && kept.modified ? { 'if-modified-since': kept.modified } : {}) },
      });
      const expires = Date.parse(res.headers.get('expires') ?? '');
      const until = Math.min(Math.max(Number.isFinite(expires) ? expires : 0, this.now() + RETRY_AFTER), this.now() + 24 * HOUR);
      if (res.status === 304 && kept?.days) return keep(until, kept.modified, kept.days);
      const points = res.ok ? ((await res.json()) as Forecast).properties?.timeseries : undefined;
      const days = Array.isArray(points) ? overseasDays(points, zone) : [];
      return days.length > 0 ? keep(until, res.headers.get('last-modified') ?? '', days) : keep(this.now() + RETRY_AFTER, '', null);
    } catch {
      // 古い予報は出さない。続けて尋ねて相手に負担をかけないよう、しばらく尋ねない
      return keep(this.now() + RETRY_AFTER, '', null);
    }
  }
}
