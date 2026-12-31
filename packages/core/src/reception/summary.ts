/**
 * @file 来訪の数の振り返りと、来訪の記録の書き出し（仕様書 第56.30.1節・第56.30.2節）の計算。
 *
 * 数は決まったプログラムが数え、推論には数えさせない。「途中で終わった」受付（人が通っただけのことがある）は来訪に数えない。
 * 記録を残す日数を過ぎて消えた月は並べず、一部が消えている月は印を付け、前の月との比べに使わない。
 */

import {
  RECEPTION_OUTCOME_LABELS, RECEPTION_PURPOSE_LABELS, RECEPTION_RESPONSE_LABELS,
  type ReceptionCheckin, type ReceptionCheckinView, type ReceptionMonthCount, type ReceptionPurpose, type ReceptionSummary,
} from '@m2office/shared';

const JST = 9 * 3_600_000;
const MINUTE = 60_000;
/** 移り変わりに並べる月の数。 */
export const RECEPTION_SUMMARY_MONTHS = 13;
/** 多い順に並べる数。 */
const TOP = 5;

/** 日本時間の月（YYYY-MM）。 */
export function receptionMonthOf(d: Date): string {
  return new Date(d.getTime() + JST).toISOString().slice(0, 7);
}

/** `n` か月ずらした月。 */
export function receptionShiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** 日本時間のその月の始まりと、次の月の始まり（ISO）。 */
export function receptionMonthRange(month: string): { from: string; to: string } {
  const start = (m: string) => new Date(Date.parse(`${m}-01T00:00:00+09:00`)).toISOString();
  return { from: start(month), to: start(receptionShiftMonth(month, 1)) };
}

/** 真ん中の値（偶数なら真ん中の 2 つの平均）。無ければ null。 */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** 多い順に、上から 5 つ（同じ数なら名前の順）。 */
function top(counts: Map<string, number>): { name: string; count: number }[] {
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ja')).slice(0, TOP);
}

/**
 * 並べる月を決める。初めて記録のある月からいちばん新しい月まで（間の、来訪の無い月は 0）。
 *
 * @param rows 記録のある月の数
 * @param cutoff これより前の記録は消えている（記録を残す日数）
 */
export function receptionMonths(rows: { month: string; count: number; people: number }[], now: Date, cutoff: Date): ReceptionMonthCount[] {
  const current = receptionMonthOf(now);
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const out: ReceptionMonthCount[] = [];
  for (let i = RECEPTION_SUMMARY_MONTHS - 1; i >= 0; i--) {
    const month = receptionShiftMonth(current, -i);
    const range = receptionMonthRange(month);
    const row = byMonth.get(month);
    if (Date.parse(range.to) <= cutoff.getTime() || (out.length === 0 && !row && i > 0)) continue;
    out.push({ month, count: row?.count ?? 0, people: row?.people ?? 0, partial: Date.parse(range.from) < cutoff.getTime() });
  }
  return out;
}

/**
 * 1 つの月の来訪の数をまとめる。
 *
 * @param list その月の記録（「途中で終わった」ものは、ここで除く）
 * @param nameOf 相手（社内の人）の名前
 */
export function summarizeReception(month: string, months: ReceptionMonthCount[], list: ReceptionCheckin[], nameOf: (userId: string) => string): ReceptionSummary {
  const visits = list.filter((c) => c.outcome !== 'abandoned');
  const purposes = new Map<ReceptionPurpose, number>();
  const hosts = new Map<string, number>();
  const companies = new Map<string, number>();
  const weekdays = Array.from({ length: 7 }, () => 0);
  const hours = Array.from({ length: 24 }, () => 0);
  const replies: number[] = [];
  const stays: number[] = [];
  for (const c of visits) {
    const at = Date.parse(c.arrivedAt);
    const local = new Date(at + JST);
    weekdays[local.getUTCDay()]! += 1;
    hours[local.getUTCHours()]! += 1;
    purposes.set(c.purpose, (purposes.get(c.purpose) ?? 0) + 1);
    for (const h of c.hostUserIds) hosts.set(h, (hosts.get(h) ?? 0) + 1);
    if (c.visitorCompany) companies.set(c.visitorCompany, (companies.get(c.visitorCompany) ?? 0) + 1);
    if (c.response) replies.push(Math.max(0, Date.parse(c.response.firstAt ?? c.response.at) - at) / MINUTE);
    if (c.leftAt) stays.push(Math.max(0, Date.parse(c.leftAt) - at) / MINUTE);
  }
  const previous = months.find((m) => m.month === receptionShiftMonth(month, -1));
  const round = (n: number | null) => (n === null ? null : Math.round(n));
  return {
    month, months,
    count: visits.length, people: visits.reduce((n, c) => n + c.partySize, 0),
    previousCount: previous && !previous.partial ? previous.count : null,
    purposes: (Object.keys(RECEPTION_PURPOSE_LABELS) as ReceptionPurpose[]).flatMap((purpose) => (purposes.has(purpose) ? [{ purpose, count: purposes.get(purpose)! }] : [])),
    weekdays, hours,
    // 数えるのは人（ID）ごと。同じ名前の人を 1 人にまとめない
    hosts: [...hosts].map(([id, count]) => ({ name: nameOf(id), count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ja')).slice(0, TOP),
    companies: top(companies),
    replyMinutes: round(median(replies)), noResponse: visits.filter((c) => c.outcome === 'noResponse').length, stayMinutes: round(median(stays)),
  };
}

/** 書き出す表の列（第56.30.1節）。受付の会話・メールアドレス・受付の番号は入れない。 */
export const RECEPTION_EXPORT_COLUMNS = [
  '来た日時', '帰った日時', '会社', '名前', '人数', '相手', '約束の時刻', '用件の分け方', '用件', '結果', '返事', '返事をした人', '受けた所',
];

/** 表計算ソフトで日時として読める形（日本時間の「2026/12/20 14:00」）。 */
const cellTime = (iso: string | null) => (iso ? new Date(Date.parse(iso) + JST).toISOString().slice(0, 16).replace('T', ' ').replaceAll('-', '/') : '');

/** 記録 1 件を、書き出す表の 1 行にする。 */
export function receptionExportRow(c: ReceptionCheckinView): (string | number)[] {
  const r = c.response;
  const reply = r ? [`${RECEPTION_RESPONSE_LABELS[r.kind]}${r.minutes ? `（${r.minutes} 分）` : ''}`, r.note].filter(Boolean).join('。') : '';
  return [
    cellTime(c.arrivedAt), cellTime(c.leftAt), c.visitorCompany, c.visitorName, c.partySize, c.hostNames.join('・'), cellTime(c.visitStartAt),
    RECEPTION_PURPOSE_LABELS[c.purpose], c.summary, RECEPTION_OUTCOME_LABELS[c.outcome], reply, c.responderName ?? '', c.via === 'kiosk' ? '受付の端末' : '画面',
  ];
}
