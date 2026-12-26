/**
 * @file 管理者ページ「稼働の報告」（仕様書 第16.11.3節 G-9）。
 *
 * 月ごとの稼働率（計画停止を除く）を 1 年分まとめて並べ、その間の障害・計画停止の経過を下に出す。月を選ばせない（変化を見るため）。
 * 続いている障害があれば上に出す。
 * 運営が出した知らせから組み立てる（会社に関わるものだけ）。説明文は常に出さない（原則 u11）。
 */
import { useEffect, useState } from 'react';
import { api, describeError, type ServiceReportView } from './api.js';
import { PageTitle } from './help.js';
import { ExportButton } from './ExportButton.js';

const IMPACT_LABEL = { down: '障害（止まった）', degraded: '一部の不具合', maintenance: '計画停止' } as const;
/** 表の中の短い言い方。 */
const IMPACT_SHORT = { down: '障害', degraded: '一部の不具合', maintenance: '計画停止' } as const;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }) : '');
/** 分を「◯ 時間 ◯ 分」にする。 */
const duration = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} 時間${min % 60 ? ` ${min % 60} 分` : ''}` : `${min} 分`);

/** 稼働の報告。 */
export function ServiceReport() {
  const [data, setData] = useState<ServiceReportView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.admin.serviceReport().then(setData, (e) => setError(describeError(e))); }, []);
  const reports = data?.reports ?? [];
  // 月をまたぐものは 1 つにする
  const incidents = [...new Map(reports.flatMap((r) => r.incidents).map((i) => [i.id, i])).values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const count = (list: ServiceReportView['open']) => (['down', 'degraded', 'maintenance'] as const)
    .map((k) => [IMPACT_SHORT[k], list.filter((i) => i.impact === k).length] as const).filter(([, n]) => n > 0).map(([l, n]) => `${l} ${n} 件`).join('・');
  return (
    <>
      <PageTitle trail={['稼働の報告']} help={{ article: 'admin-service-report', text: '月ごとの稼働率と、障害・計画停止の経過です。稼働率は計画停止を除いて数えます。' }} />
      {error && <p className="error">{error}</p>}
      {data && data.open.length > 0 && (
        <div className="suspended-banner" role="alert">
          {data.open.map((i) => <div key={i.id}><strong>{IMPACT_LABEL[i.impact]}: {i.title}</strong>（{when(i.startedAt)} から）{i.body}</div>)}
        </div>
      )}
      {!data && !error && <p className="muted">読み込み中…</p>}
      {data && (
        <>
          {/* 稼働の報告の書き出し（第52章）。画面に並ぶ月をまとめて書き出す */}
          <div className="row"><ExportButton kind="service-report" id="recent" /></div>
          <div className="table-scroll"><table className="table service-months">
            <thead><tr><th>月</th><th className="num">稼働率</th><th className="num">止まった時間</th><th className="num">計画停止</th><th>障害・計画停止</th></tr></thead>
            <tbody>{reports.map((r, k) => (
              <tr key={r.month}>
                <td className="nowrap">{Number(r.month.slice(0, 4))} 年 {Number(r.month.slice(5))} 月{k === 0 && '（途中）'}</td>
                <td className="num"><strong className={r.downMinutes > 0 ? 'usage-up' : ''}>{r.uptime === null ? '—' : `${r.uptime}%`}</strong></td>
                <td className="num nowrap">{duration(r.downMinutes)}</td>
                <td className="num nowrap">{duration(r.maintenanceMinutes)}</td>
                <td>{count(r.incidents) || <span className="muted">なし</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
          {incidents.length > 0 && <h3>障害・計画停止の経過</h3>}
          {incidents.map((i) => (
            <div className="card" key={i.id}>
              <div className="row wrap">
                <span className={`badge nowrap ${i.endedAt ? 'ok' : 'warn'}`}>{i.endedAt ? '終わった' : '続いている'}</span>
                <strong>{IMPACT_LABEL[i.impact]}: {i.title}</strong>
                <span className="muted small">{when(i.startedAt)} 〜 {when(i.endedAt)}</span>
              </div>
              <ul className="small">{i.updates.map((u, k) => <li key={k}>{when(u.at)} {u.body}</li>)}</ul>
            </div>
          ))}
        </>
      )}
    </>
  );
}
