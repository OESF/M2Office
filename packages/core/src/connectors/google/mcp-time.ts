/**
 * @file Google の MCP の道具とやり取りする時刻の形（仕様書 第14.3.6.5節）。道具は、時差の無い時刻と時間帯の名前を求める。
 */

/** 道具が返す時刻。終日の予定は `date` だけ。 */
export interface McpWhen { date?: string; dateTime?: string }

/** 時刻を、時差を付けない日本時間（`YYYY-MM-DDTHH:MM:SS`）にする。 */
export function jstLocal(v: string): string {
  // 時差の無い時刻は、日本時間として受け取っている（REST 版と同じ）
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) return v.length === 16 ? `${v}:00` : v;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw new Error(`日時を読めません: ${v}`);
  return new Date(t + 9 * 3_600_000).toISOString().slice(0, 19);
}

/** 時刻（ミリ秒）。時差が無ければ日本時間、日だけなら日本時間の 0 時。読めなければ `NaN`。 */
export function instant(w: McpWhen | undefined, old?: string): number {
  const v = w?.dateTime ?? old ?? (w?.date ? `${w.date}T00:00:00` : '');
  return Date.parse(/T.*(Z|[+-]\d{2}:?\d{2})$/.test(v) ? v : `${v}+09:00`);
}
