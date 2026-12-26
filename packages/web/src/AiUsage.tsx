/**
 * @file 管理者ページ「利用状況」の、AI の利用と上限の欄（仕様書 第6.6.2節、ADR-0079）。
 *
 * 月ごとの棒を押すと、その月の用途ごと・人ごとの内訳と、前の月からの増減になる。会社の月の上限と 1 人の割合は、今月を見ているときに決める。
 * 図のライブラリは使わず、棒は押せるボタンで描く（キーボードでも選べ、読み上げでも額が分かる）。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, describeError, type AiUsageView } from './api.js';
import { diffOf, diffRate, diffText, monthName, prevName, topChanges, yen } from './ai-usage-changes.js';
import { SaveButton } from './save.js';

/** 増減の色。増えたら注意の色、減ったら主の色（符号も出るので、色だけには頼らない）。 */
const diffClass = (v: number) => (v > 0 ? 'usage-up' : v < 0 ? 'usage-down' : 'muted');

/** 増減の数。 */
function Diff({ value }: { value: number }) {
  return <span className={diffClass(value)}>{diffText(value)}</span>;
}

/** 月ごとの棒。今月は途中なので、増減の代わりに「途中」と出す（1 か月分の合計と比べない）。 */
function Months({ data, onPick }: { data: AiUsageView; onPick: (month: string) => void }) {
  const { months, current } = data;
  const max = Math.max(1, ...months.map((m) => m.costJpy));
  return (
    <div className={`aiu-months${months.length > 6 ? ' many' : ''}`} role="group" aria-label="月ごとの AI の利用">
      {months.map((m, i) => {
        const before = months[i - 1];
        const diff = before && m.month !== current ? diffOf(m.costJpy, before.costJpy) : null;
        const note = m.month === current ? '途中' : diff === null ? '' : diffText(diff);
        const name = monthName(m.month, current);
        return (
          <button key={m.month} className="aiu-month" aria-pressed={m.month === data.month} onClick={() => onPick(m.month)}
            title={`${name}: ${yen(m.costJpy)}（${m.calls.toLocaleString('ja-JP')} 回）${diff === null ? '' : ` 前の月から ${note}`}`}>
            <span className="aiu-amount">{Math.round(m.costJpy).toLocaleString('ja-JP')}</span>
            <span className="aiu-plot"><i className="aiu-bar" style={{ height: `${m.costJpy > 0 ? Math.max(2, (m.costJpy / max) * 100) : 0}%` }} /></span>
            <span>{Number(m.month.slice(5))}<span className="aiu-unit"> 月</span></span>
            <span className="aiu-diff">{note || '\u00a0'}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 増えた用途と減った用途の棒。 */
function Changes({ data }: { data: AiUsageView }) {
  const rows = topChanges(data.byPurpose);
  if (rows.length === 0) return null;
  const max = Math.max(...rows.map((r) => Math.abs(r.diff)));
  return (
    <>
      <h4>増えた用途・減った用途</h4>
      <div className="aiu-changes">
        {rows.map((r) => (
          <div className="aiu-change" key={r.purpose}>
            <span>{r.label}</span>
            <span className="aiu-track" aria-hidden="true"><i className={r.diff > 0 ? 'up' : 'down'} style={{ width: `${(Math.abs(r.diff) / max) * 50}%` }} /></span>
            <span className="num"><Diff value={r.diff} /></span>
          </div>
        ))}
      </div>
    </>
  );
}

/** 用途ごと・人ごとの表。前の月と比べられるときだけ、前の月（`compare` は比べた範囲の名前）と増減の列を出す。 */
function Breakdown({ head, rows, compare }: {
  head: string; compare: string | null; rows: { key: string; name: string; calls: number; costJpy: number; prevJpy: number | null; over?: boolean }[];
}) {
  return (
    <div className="table-scroll"><table className="table aiu-table">
      <thead><tr><th>{head}</th><th className="num">回数</th><th className="num">額</th>{compare && <><th className="num nowrap">{compare}</th><th className="num">増減</th></>}</tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.key}>
          <td>{r.name} {r.over && <span className="badge warn">上限</span>}</td>
          <td className="num">{r.calls.toLocaleString('ja-JP')}</td>
          <td className="num nowrap">{yen(r.costJpy)}</td>
          {compare && <><td className="num nowrap">{yen(r.prevJpy ?? 0)}</td><td className="num nowrap"><Diff value={diffOf(r.costJpy, r.prevJpy ?? 0)} /></td></>}
        </tr>
      ))}</tbody>
    </table></div>
  );
}

/** AI の利用と上限の欄。 */
export function AiUsage() {
  const [data, setData] = useState<AiUsageView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState('');
  const [share, setShare] = useState(4);
  // 続けて月を押したとき、先に頼んだ月の答えが後から届いても出さない
  const asked = useRef(0);
  const load = useCallback((month?: string) => {
    const n = ++asked.current;
    api.admin.aiUsage(month).then((d) => {
      if (n !== asked.current) return;
      setError(null);
      setData(d);
      setLimit(d.settings.monthlyJpy === null ? '' : String(d.settings.monthlyJpy));
      setShare(Math.round(d.settings.perUserShare * 10));
    }).catch((e) => { if (n === asked.current) setError(describeError(e, '読み込めませんでした')); });
  }, []);
  useEffect(() => load(), [load]);
  const save = () => api.admin.saveSettings('aiLimits', { monthlyJpy: limit.trim() === '' ? null : Number(limit), perUserShare: share / 10 })
    .then(() => { setError(null); load(); });
  if (!data) return error ? <p className="error">{error}</p> : null;
  const ratio = data.monthlyJpy ? Math.min(1, data.usedJpy / data.monthlyJpy) : 0;
  // 上限は今の設定しか無いので、前の月には出さない
  const now = data.month === data.current;
  const { prev } = data;
  const before = prev && prevName(prev, data.current);
  const rate = prev && diffRate(data.usedJpy, prev.costJpy);
  return (
    <div className="card">
      <h3>AI の利用</h3>
      {data.months.length > 1 && <Months data={data} onPick={load} />}
      <h4>{monthName(data.month, data.current)}{now && '（今月）'}</h4>
      <div className="stats">
        <div className="stat"><span>使った額</span><strong>{yen(data.usedJpy)}</strong></div>
        {prev && <div className="stat"><span>{before}</span><strong>{yen(prev.costJpy)}</strong></div>}
        {prev && <div className="stat"><span>増減{rate && `（${rate}）`}</span><strong className={diffClass(diffOf(data.usedJpy, prev.costJpy))}>{diffText(diffOf(data.usedJpy, prev.costJpy))}</strong></div>}
        {now && <div className="stat"><span>会社の上限</span><strong>{data.monthlyJpy === null ? '上限なし' : yen(data.monthlyJpy)}</strong></div>}
        {now && <div className="stat"><span>1 人の上限</span><strong>{data.userLimitJpy === null ? '—' : yen(data.userLimitJpy)}</strong></div>}
      </div>
      {now && data.monthlyJpy !== null && (
        <div className={`meter${ratio >= 1 ? ' over' : ratio >= 0.8 ? ' warn' : ''}`} role="progressbar" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${ratio * 100}%` }} />
        </div>
      )}
      {now && data.monthlyJpy !== null && data.usedJpy >= data.monthlyJpy && <p className="warn-msg small">上限に達したため、新しい業務と AI を使う秘書への依頼を止めています</p>}
      {now && (
        <div className="row wrap">
          <label className="field">月の上限（円）
            <input inputMode="numeric" value={limit} placeholder={data.platformCap !== null ? `${data.platformCap.toLocaleString('ja-JP')} まで` : '上限なし'}
              onChange={(e) => setLimit(e.target.value.replace(/[^0-9]/g, ''))} />
          </label>
          <label className="field">1 人の上限
            <select value={share} onChange={(e) => setShare(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>会社の上限の {n} 割</option>)}
            </select>
          </label>
          <SaveButton value={{ limit: limit.trim(), share }} run={save}
            saved={{ limit: data.settings.monthlyJpy === null ? '' : String(data.settings.monthlyJpy), share: Math.round(data.settings.perUserShare * 10) }} />
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <Changes data={data} />
      {data.byPurpose.length > 0 && (
        <div className="grid2">
          <Breakdown head="用途" compare={before} rows={data.byPurpose.map((p) => ({ ...p, key: p.purpose, name: p.label }))} />
          <Breakdown head="人" compare={before} rows={data.byUser.map((u) => ({ ...u, key: u.userId ?? 'system' }))} />
        </div>
      )}
    </div>
  );
}
