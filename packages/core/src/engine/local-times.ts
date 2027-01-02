/**
 * @file 道具の答えの時刻を、推論に渡す前に日本時間の書き方にそろえる（仕様書 第9.3.2節「時刻の書き方」）。
 *
 * 道具は、世界標準時（`Z`）やほかの時差で時刻を返すことがある。推論に時差を計算させると、
 * 「05:00」のように世界標準時のまま答えることがあるため、計算はプログラムが済ませておく。
 */

// @wordlist 形を読む（第49.4節）
/** 値の全体が、時差つきの日時である文字列（JSON の中）。文章の中の日時と、項目の名前には当てない。 */
const STAMP = /"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))"(?!\s*:)/g;

/**
 * 時差つきの日時を、同じ時刻を指す日本時間（`2027-01-05T10:00:00+09:00`）に書き直す。
 *
 * @param value 道具の答えや、前の段の出力（JSON にできるもの）
 * @returns 書き直した写し。元の値は変えない（記録には、道具が返したとおりに残す）
 */
export function localTimes<T>(value: T): T {
  const json = JSON.stringify(value);
  if (json === undefined) return value;
  const local = json.replace(STAMP, (whole, stamp: string) => {
    const at = Date.parse(stamp);
    return Number.isFinite(at) ? `"${new Date(at + 9 * 3_600_000).toISOString().slice(0, 19)}+09:00"` : whole;
  });
  return local === json ? value : JSON.parse(local) as T;
}
