/**
 * @file 来訪の数の振り返りの画面（仕様書 第56.30.2節）。13 か月の来訪の数と、選んだ月の用件・曜日・時間帯・相手・会社・返事までの時間。
 *
 * 数はサーバーのプログラムが数えたものをそのまま出す。グラフの部品は使わず、CSS の棒で描く。数は棒の上に書く（読み上げと、色の見分けに頼らないため）。
 */

import { useEffect, useState } from 'react';
import { RECEPTION_PURPOSE_LABELS, type ReceptionSummary } from '@m2office/shared';
import { api, describeError } from './api.js';
import { busyHours, minutesLabel } from './reception-figures.js';

const n0 = (n: number) => n.toLocaleString('ja-JP');
const monthLabel = (m: string) => `${Number(m.slice(0, 4))} 年 ${Number(m.slice(5))} 月`;

interface Column { key: string; label: string; value: number; title: string }

/** 縦の棒の並び（いちばん多いものを満杯にする）。`onPick` があれば押して選べる。 */
function Columns({ title, items, picked, onPick }: { title: string; items: Column[]; picked?: string; onPick?: (key: string) => void }) {
  const max = Math.max(1, ...items.map((x) => x.value));
  if (!items.length) return null;
  return (
    <section>
      <h3>{title}</h3>
      <div className="rcs-cols">
        {items.map((x) => {
          const inner = (
            <>
              <span className="rcs-col-value">{x.value > 0 ? n0(x.value) : ''}</span>
              <span className="rcs-col-bar" aria-hidden="true"><span style={{ height: `${(x.value / max) * 100}%` }} /></span>
              <span>{x.label}</span>
            </>
          );
          return onPick
            ? <button key={x.key} type="button" className="rcs-col" aria-pressed={x.key === picked} aria-label={x.title} title={x.title} onClick={() => onPick(x.key)}>{inner}</button>
            : <div key={x.key} className="rcs-col" role="img" aria-label={x.title} title={x.title}>{inner}</div>;
        })}
      </div>
    </section>
  );
}

/** 横の棒の一覧（Web の分析と同じ見た目）。 */
function Bars({ title, items }: { title: string; items: { name: string; count: number }[] }) {
  const max = Math.max(1, ...items.map((x) => x.count));
  if (!items.length) return null;
  return (
    <section>
      <h3>{title}</h3>
      <ul className="wr-bars">
        {items.map((x, i) => (
          <li key={`${i}-${x.name}`}>
            <span className="wr-bar-label">{x.name}</span><span className="wr-bar-value">{n0(x.count)} 組</span>
            <span className="wr-bar" aria-hidden="true"><span style={{ width: `${(x.count / max) * 100}%` }} /></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 来訪の数の振り返り。 */
export function ReceptionSummaryView() {
  const [s, setS] = useState<ReceptionSummary | null>(null);
  const [month, setMonth] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    api.reception.summary(month).then((r) => { if (!stale) { setS(r.summary); setError(null); } }).catch((e) => { if (!stale) setError(describeError(e, '読めませんでした')); });
    return () => { stale = true; };
  }, [month]);
  if (error) return <p className="error">{error}</p>;
  if (!s) return <p className="muted">読み込み中…</p>;
  if (s.months.every((m) => m.count === 0)) return <p className="muted">まだ来訪の記録がありません。</p>;
  const partial = s.months.find((m) => m.month === s.month)?.partial;
  const diff = s.previousCount === null ? null : s.count - s.previousCount;
  return (
    <div className="rcs">
      <Columns title="月ごとの来訪（組）" picked={s.month} onPick={setMonth} items={s.months.map((m, i) => ({
        key: m.month, value: m.count, title: `${monthLabel(m.month)} ${n0(m.count)} 組`,
        // 年の変わり目と初めだけ年を添える
        label: i === 0 || m.month.endsWith('-01') ? `${m.month.slice(2, 4)}/${Number(m.month.slice(5))}` : `${Number(m.month.slice(5))}`,
      }))} />
      <section aria-live="polite">
        <h3>{monthLabel(s.month)}</h3>
        <div className="rcs-figures">
          <div><strong>{n0(s.count)}<small> 組（{n0(s.people)} 人）</small></strong>{diff !== null && <span className="small muted">{diff === 0 ? '前の月と同じ' : `前の月より ${diff > 0 ? '▲' : '▼'} ${n0(Math.abs(diff))} 組`}</span>}</div>
          {s.replyMinutes !== null && <div><strong>{minutesLabel(s.replyMinutes)}</strong><span className="small muted">返事まで（真ん中の値）</span></div>}
          {s.noResponse > 0 && <div><strong>{n0(s.noResponse)}<small> 組</small></strong><span className="small muted">応答なし</span></div>}
          {s.stayMinutes !== null && <div><strong>{minutesLabel(s.stayMinutes)}</strong><span className="small muted">社内にいた時間（真ん中の値）</span></div>}
        </div>
        {partial && <p className="small muted">一部の記録は、残す日数を過ぎて消えています。</p>}
      </section>
      {s.count > 0 && (
        <>
          <div className="wr-columns">
            <Columns title="曜日" items={[1, 2, 3, 4, 5, 6, 0].map((d) => ({ key: String(d), label: '日月火水木金土'[d]!, value: s.weekdays[d]!, title: `${'日月火水木金土'[d]}曜日 ${n0(s.weekdays[d]!)} 組` }))} />
            <Columns title="時間帯（時）" items={busyHours(s.hours).map((h) => ({ key: String(h.hour), label: String(h.hour), value: h.count, title: `${h.hour} 時台 ${n0(h.count)} 組` }))} />
          </div>
          <div className="wr-columns">
            <Bars title="用件" items={s.purposes.map((p) => ({ name: RECEPTION_PURPOSE_LABELS[p.purpose], count: p.count }))} />
            <Bars title="相手" items={s.hosts} />
            <Bars title="会社" items={s.companies} />
          </div>
        </>
      )}
    </div>
  );
}
