/**
 * @file 来訪の数の振り返りの画面（仕様書 第56.30.2節）の、数の書き方と並べ方。
 */

/** 分を「1 時間 20 分」の形にする。 */
export function minutesLabel(n: number): string {
  if (n < 1) return '1 分以内';
  if (n < 60) return `${n} 分`;
  return n % 60 ? `${Math.floor(n / 60)} 時間 ${n % 60} 分` : `${n / 60} 時間`;
}

/** 来訪のあった時間帯だけを、間を空けずに取り出す（来訪が無ければ空）。 */
export function busyHours(hours: number[]): { hour: number; count: number }[] {
  const first = hours.findIndex((n) => n > 0);
  if (first < 0) return [];
  const last = hours.findLastIndex((n) => n > 0);
  return hours.slice(first, last + 1).map((count, i) => ({ hour: first + i, count }));
}
