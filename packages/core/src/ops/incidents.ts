/**
 * @file 障害・計画停止の知らせと、月ごとの稼働の報告（仕様書 第16.11.3節 G-9）。
 *
 * 運営者がマスター管理画面で起こした障害（`down`）・一部の不具合（`degraded`）・計画停止（`maintenance`）から、
 * 会社の管理者ページの「稼働の報告」を組み立てる。稼働率は、障害（止まった）の時間だけを数え、計画停止を除く（第17章）。
 */

import { jstMonth } from '../usage/ai-usage.js';
import { shiftMonth } from '../usage/months.js';

/** 影響の種類。 */
export type IncidentImpact = 'down' | 'degraded' | 'maintenance';

/** 影響の言い方。 */
export const INCIDENT_IMPACT_LABEL: Record<IncidentImpact, string> = { down: '障害（止まった）', degraded: '一部の不具合', maintenance: '計画停止' };

/** 障害・計画停止 1 つ（会社の側に渡す形。対象の会社の一覧は持たない）。 */
export interface ServiceIncident {
  id: string;
  title: string;
  impact: IncidentImpact;
  /** いまの状態の文。 */
  body: string;
  /** 経過（知らせた文）。 */
  updates: { at: string; body: string; ended: boolean }[];
  startedAt: string;
  /** 終わった時刻。続いていれば `null`。 */
  endedAt: string | null;
}

/** 月ごとの稼働の報告。 */
export interface ServiceReport {
  /** 月（`YYYY-MM`。日本時間）。 */
  month: string;
  /** 数えた時間（分。その月の始まりから、月の終わりかいまの早いほうまで）。 */
  minutes: number;
  /** 止まった時間（分。障害の重なりは 1 つに数える）。 */
  downMinutes: number;
  /** 稼働率（%。小数第 2 位まで）。数えた時間が無ければ `null`。 */
  uptime: number | null;
  /** 計画停止の時間（分。稼働率には数えない）。 */
  maintenanceMinutes: number;
  incidents: ServiceIncident[];
}

/** まとめて並べる月の数（画面と書き出し）。 */
export const SERVICE_REPORT_MONTHS = 12;

/** その月（日本時間）の始まりと終わり。 */
export function monthRange(month: string): { from: Date; to: Date } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return { from: new Date(Date.UTC(y, m - 1, 1) - 9 * 3_600_000), to: new Date(Date.UTC(y, m, 1) - 9 * 3_600_000) };
}

/** 区間の重なりを 1 つにまとめた長さ（ミリ秒）。 */
function unionMs(spans: [number, number][]): number {
  let total = 0;
  let cur: [number, number] | null = null;
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (!cur || s > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = [s, e]; } else cur[1] = Math.max(cur[1], e);
  }
  return total + (cur ? cur[1] - cur[0] : 0);
}

/**
 * 月ごとの稼働の報告を組み立てる。
 *
 * @param month 月（`YYYY-MM`。日本時間）
 * @param incidents その月に重なる障害・計画停止（会社に関わるもの）
 * @remarks 続いている障害は、いままでを数える。まだ来ていない月は、数えた時間を 0 とし稼働率を出さない
 */
export function serviceReport(month: string, incidents: ServiceIncident[], now: Date = new Date()): ServiceReport {
  const { from, to } = monthRange(month);
  const end = Math.min(to.getTime(), now.getTime());
  const clip = (i: ServiceIncident): [number, number] | null => {
    const s = Math.max(Date.parse(i.startedAt), from.getTime());
    const e = Math.min(i.endedAt ? Date.parse(i.endedAt) : now.getTime(), end);
    return e > s ? [s, e] : null;
  };
  const spans = (impact: IncidentImpact) => incidents.filter((i) => i.impact === impact).map(clip).filter((x): x is [number, number] => !!x);
  const total = Math.max(0, end - from.getTime());
  const down = unionMs(spans('down'));
  const min = (ms: number) => Math.round(ms / 60_000);
  return {
    month, minutes: min(total), downMinutes: min(down), maintenanceMinutes: min(unionMs(spans('maintenance'))),
    uptime: total > 0 ? Math.floor((1 - down / total) * 10_000) / 100 : null,
    incidents: [...incidents].sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
  };
}

/** 並べる期間の始まり（{@link SERVICE_REPORT_MONTHS} か月前か、会社を作った月の遅いほう）の月（`YYYY-MM`）。 */
export function serviceReportSince(now: Date, createdAt: Date | null): string {
  const oldest = shiftMonth(jstMonth(now).month, 1 - SERVICE_REPORT_MONTHS);
  const created = createdAt && jstMonth(createdAt).month;
  return created && created > oldest ? created : oldest;
}

/**
 * 今月までの稼働の報告を、新しい月から順に組み立てる。
 *
 * @param since いちばん古い月（{@link serviceReportSince}）。会社を作る前の月は、動いていた記録が無いので並べない
 * @param incidents その期間に重なる障害・計画停止（会社に関わるもの）
 */
export function serviceReports(since: string, incidents: ServiceIncident[], now: Date = new Date()): ServiceReport[] {
  const out: ServiceReport[] = [];
  for (let m = jstMonth(now).month; m >= since; m = shiftMonth(m, -1)) {
    const { from, to } = monthRange(m);
    const inMonth = incidents.filter((i) => Date.parse(i.startedAt) < to.getTime() && (!i.endedAt || Date.parse(i.endedAt) > from.getTime()));
    out.push(serviceReport(m, inMonth, now));
  }
  return out;
}

/** 何か月分かの報告に出てくる障害・計画停止（月をまたぐものは 1 つにする。新しい順）。 */
export function serviceIncidentsOf(reports: ServiceReport[]): ServiceIncident[] {
  return [...new Map(reports.flatMap((r) => r.incidents).map((i) => [i.id, i])).values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
