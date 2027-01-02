/**
 * @file 繰り返しの予約の、回の日の計算（仕様書 第37.18節・第37.19.2節）。決まりから回の日を数えるのと、
 * 決まりを変えたときに、いまある回を新しいどの日へ動かし、どれを取り消し、どこに足すかを決める。
 *
 * 日の計算だけを行い、予約には触れない（重なりは、動かすときにデータベースが断る）。
 */

import type { ReservationSeries } from '@m2office/shared';

const DAY_MS = 86_400_000;
const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/** 日付（YYYY-MM-DD）に日数を足す。 */
export const addDaysTo = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
/** 曜日（日曜が 0）。 */
export const weekdayOf = (day: string): number => dateOf(day).getUTCDay();
/** その月の第 n 何曜か（1〜5）。 */
export const nthOf = (day: string): number => Math.ceil(dateOf(day).getUTCDate() / 7);

/** 回の日を決めるもの。 */
export type SeriesRule = Pick<ReservationSeries, 'rule' | 'weekday' | 'nth' | 'startsOn' | 'endsOn'>;

/**
 * 繰り返しの回の日を数える（`from` から `to` まで。どちらも含む）。
 *
 * @param s 繰り返しの決まり。隔週は、始めの日から数えた最初の回から 2 週ごと
 */
export function seriesDates(s: SeriesRule, from: string, to: string): string[] {
  const last = s.endsOn && s.endsOn < to ? s.endsOn : to;
  let first = s.startsOn;
  while (weekdayOf(first) !== s.weekday) first = addDaysTo(first, 1);
  const out: string[] = [];
  for (let d = first; d <= last && out.length < 400; d = addDaysTo(d, 7)) {
    if (d < from) continue;
    if (s.rule === 'biweekly' && Math.round((dayNumber(d) - dayNumber(first)) / 7) % 2 !== 0) continue;
    if (s.rule === 'monthly') {
      const isLast = dateOf(addDaysTo(d, 7)).getUTCMonth() !== dateOf(d).getUTCMonth();
      if ((s.nth ?? 1) === 5 ? !isLast : nthOf(d) !== (s.nth ?? 1)) continue;
    }
    out.push(d);
  }
  return out;
}

/** 変えるときに見る、いまある回。 */
export interface SeriesOccurrence {
  id: string;
  /** 決まりの上の日 */
  day: string;
  status: 'booked' | 'cancelled';
  /** その回だけを人が変えた・取り消した */
  byHand: boolean;
}

/** 決まりを変えたときに、回ごとに行うこと。 */
export interface SeriesChangePlan {
  /** 新しい決まり（`startsOn` は、変えた後の最初の回の日） */
  rule: SeriesRule;
  /** 新しい日へ動かす回 */
  move: { id: string; to: string }[];
  /** 新しい決まりに当たる日が無く、取り消す回 */
  cancel: string[];
  /** 1 回だけ直してあるので、そのままにする回 */
  keep: string[];
  /** 新しく取る日 */
  add: string[];
  /** ここまで回を作ったことになる日 */
  until: string;
}

/** その月の、決まりに当たる日。 */
function inMonthOf(day: string, r: Pick<SeriesRule, 'weekday' | 'nth'>): string {
  const first = `${day.slice(0, 8)}01`;
  return seriesDates({ rule: 'monthly', ...r, startsOn: first, endsOn: null }, first, addDaysTo(first, 30))[0]!;
}

/**
 * 決まりを変えたときに、どの回をどう動かすかを決める。
 *
 * 前の回と新しい回を、同じ週（毎月が絡めば同じ月）の中で近いものどうし組にし、組になった回を動かす。
 * 1 回だけ直した・取り消した回も組に入れるので、その回の代わりを新しく取ることはない。
 *
 * @param before 前の決まりの繰り返し方
 * @param rows 変える回から後の、いまある回（日の順。1 つ以上）
 * @param next 新しい決まり。`startsOn` を渡さなければ、最初の回と同じ週（月）から始める
 * @param horizon 回を作っておく終わりの日（90 日先）
 */
export function planSeriesChange(
  before: ReservationSeries['rule'], rows: readonly SeriesOccurrence[],
  next: Omit<SeriesRule, 'startsOn'> & { startsOn?: string }, horizon: string,
): SeriesChangePlan {
  const firstDay = rows[0]!.day;
  const monthly = before === 'monthly' || next.rule === 'monthly';
  const sameKind = (before === 'monthly') === (next.rule === 'monthly');
  const startsOn = next.startsOn ?? (!sameKind ? firstDay
    : monthly ? inMonthOf(firstDay, next)
      // 同じ週（月曜から日曜）の、新しい曜日
      : addDaysTo(firstDay, ((next.weekday + 6) % 7) - ((weekdayOf(firstDay) + 6) % 7)));
  const rule: SeriesRule = { rule: next.rule, weekday: next.weekday, nth: next.nth, startsOn, endsOn: next.endsOn };
  // 終わりの日のそばの回は、同じ週（月）の中で少し先へ動くことがある
  const days = seriesDates(rule, startsOn, sameKind ? addDaysTo(horizon, monthly ? 30 : 6) : horizon);
  const period = (day: string) => (monthly ? day.slice(0, 7) : String(Math.floor((dayNumber(day) + 3) / 7)));

  const pairs = rows.flatMap((r) => days.filter((d) => period(d) === period(r.day)).map((d) => ({ r, d, gap: Math.abs(dayNumber(d) - dayNumber(r.day)) })))
    .sort((a, b) => a.gap - b.gap);
  const target = new Map<string, string>();
  const used = new Set<string>();
  for (const { r, d } of pairs) {
    if (target.has(r.id) || used.has(d)) continue;
    target.set(r.id, d);
    used.add(d);
  }

  const plan: SeriesChangePlan = { rule, move: [], cancel: [], keep: [], add: [], until: horizon };
  for (const r of rows) {
    if (r.status === 'cancelled') continue;
    const to = target.get(r.id);
    // 終わりの日より後の回は、1 回だけ直したものも取り消す
    if (next.endsOn && r.day > next.endsOn) plan.cancel.push(r.id);
    else if (r.byHand) plan.keep.push(r.id);
    else if (!to) plan.cancel.push(r.id);
    else {
      plan.move.push({ id: r.id, to });
      if (to > plan.until) plan.until = to;
    }
  }
  plan.add = days.filter((d) => !used.has(d) && d <= plan.until);
  return plan;
}
