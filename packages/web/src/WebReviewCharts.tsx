/**
 * @file Webの分析の図（仕様書 第34.22節）。お客様の流れ・13 か月の移り変わり・どこから来たか・よく見られたページ・押された言葉・伸びた言葉。
 *
 * 1 つの図で 1 つの疑問に答える。数はプログラムが API の値から計算したもので、図も推論には描かせない。
 * 図のライブラリは使わず、SVG と CSS で描く。字は図の中に入れず HTML で置き、スマホの幅でも小さくならないようにする。
 */

import { useState, type ReactNode } from 'react';
import { WEB_REVIEW_EVENT_LABELS, type WebReviewEvent, type WebReviewNumber, type WebReviewReport, type WebReviewTrendPoint } from '@m2office/shared';
import { eventsByMonth, groupSources, lineSegments, shareText, trendTop } from './web-review-figures.js';

const n0 = (v: number) => v.toLocaleString('ja-JP');

/** 前の月と比べた一言。前が無い・来た人が少ない月は出さない。 */
function Change({ n, few }: { n: WebReviewNumber; few: boolean }) {
  if (few || n.value === null || n.previous === null || n.previous === 0) return null;
  const r = Math.round(((n.value - n.previous) / n.previous) * 100);
  return <span className="wr-change">{r === 0 ? '前の月と同じくらい' : `前の月より ${r > 0 ? '▲' : '▼'} ${Math.abs(r)}%`}</span>;
}

/** お客様の流れ: 検索で見かけた → サイトに来た → 問い合わせ。 */
export function CustomerFlow({ r }: { r: WebReviewReport }) {
  const { analytics: a, search: s, inquiryRecords: q, few, noRecord } = r.figures;
  if (!a && !s) return null;
  // つながっていて記録が無いだけのものは、取得の失敗と分けて書く
  const steps: { label: string; n: WebReviewNumber | null; unit: string; note?: string; empty?: boolean }[] = [
    { label: '検索で見かけた', n: s?.impressions ?? null, unit: '回', empty: !!noRecord?.search, ...(s && s.clicks.value !== null ? { note: `うち ${n0(s.clicks.value)} 回押された` } : {}) },
    { label: 'サイトに来た', n: a?.users ?? null, unit: '人', empty: !!noRecord?.analytics },
    { label: a?.inquiries.basis === 'keyEvents' ? '問い合わせた（キーイベント）' : '問い合わせのページを見た', n: a?.inquiries ?? null, unit: '回', empty: !!noRecord?.analytics },
    ...(q ? [{ label: '問い合わせが届いた', n: { value: q.value, previous: q.previous, lastYear: null }, unit: '件' }] : []),
  ];
  return (
    <section className="wr-section">
      <h3>お客様の流れ</h3>
      <ol className="wr-flow">
        {steps.map((x) => (
          <li key={x.label}>
            <span className="wr-flow-label">{x.label}</span>
            {x.n && x.n.value !== null ? <strong>{n0(x.n.value)}<small> {x.unit}</small></strong> : <span className="muted small">{x.empty ? 'まだ記録がありません' : '取得できませんでした'}</span>}
            {x.n && <Change n={x.n} few={few} />}
            {x.note && <span className="muted small">{x.note}</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

const SERIES = [
  { key: 'users', label: 'サイトに来た人', unit: '人' },
  { key: 'clicks', label: '検索で押された回数', unit: '回' },
] as const;

/**
 * 13 か月の移り変わり。月を押すと、その月の数と、サイトにしたことを下に出す。
 *
 * @remarks 印は「その月に何をしたか」だけを示す。数が動いたわけだとは書かない（同じ月に起きただけのこともあるため）
 */
export function TrendChart({ trend, events }: { trend: WebReviewTrendPoint[]; events: WebReviewEvent[] }) {
  const [picked, setPicked] = useState(trend.length - 1);
  const shown = SERIES.filter((s) => trend.some((p) => p[s.key] !== null));
  if (!shown.length) return null;
  const top = trendTop(Math.max(...trend.flatMap((p) => [p.users ?? 0, p.clicks ?? 0])));
  const count = trend.length;
  const x = (i: number) => ((i + 0.5) / count) * 100;
  const y = (v: number) => (1 - v / top) * 100;
  const byMonth = eventsByMonth(events);
  const at = Math.min(picked, count - 1);
  const point = trend[at]!;
  const done = byMonth.get(point.month) ?? [];
  const yearAgo = at === 12 ? trend[0]! : null;
  return (
    <section className="wr-section">
      <h3>13 か月の移り変わり</h3>
      <div className="wr-legend">
        {shown.map((s) => <span key={s.key}><i className={`wr-line-key is-${s.key}`} />{s.label}</span>)}
        {events.length > 0 && <span><i className="wr-mark" />サイトにしたこと</span>}
      </div>
      <div className="wr-plot" role="img" aria-label={`13 か月の${shown.map((s) => s.label).join('と')}の折れ線`}>
        {[top, top / 2, 0].map((v) => <span key={v} className="wr-grid" style={{ top: `${y(v)}%` }}><small>{n0(v)}</small></span>)}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {trend.map((p, i) => byMonth.has(p.month) && <line key={p.month} className="wr-event-line" x1={x(i)} x2={x(i)} y1={0} y2={100} />)}
          <line className="wr-picked-line" x1={x(at)} x2={x(at)} y1={0} y2={100} />
          {shown.map((s) => lineSegments(trend.map((p) => p[s.key])).map((seg) => (
            <polyline key={`${s.key}-${seg[0]!.i}`} className={`wr-line is-${s.key}`} points={seg.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} />
          )))}
        </svg>
        {shown.map((s) => trend.map((p, i) => p[s.key] !== null && (
          <span key={`${s.key}-${p.month}`} className={`wr-dot is-${s.key}${i === at ? ' on' : ''}`} style={{ left: `${x(i)}%`, top: `${y(p[s.key]!)}%` }} />
        )))}
        <div className="wr-hits" style={{ gridTemplateColumns: `repeat(${count}, 1fr)` }} aria-hidden="true">
          {trend.map((p, i) => <span key={p.month} onMouseEnter={() => setPicked(i)} onClick={() => setPicked(i)} />)}
        </div>
      </div>
      <div className="wr-months" style={{ gridTemplateColumns: `repeat(${count}, 1fr)` }}>
        {trend.map((p, i) => {
          const m = Number(p.month.slice(5, 7));
          const made = byMonth.get(p.month)?.length ?? 0;
          return (
            <button key={p.month} type="button" aria-pressed={i === at} onClick={() => setPicked(i)}
              aria-label={`${p.month.slice(0, 4)} 年 ${m} 月${made ? `（サイトにしたこと ${made} 件）` : ''}`}>
              {made > 0 && <i className="wr-mark" />}
              <span>{m}<em>月</em></span>
              {(i === 0 || m === 1) && <small>{p.month.slice(0, 4)}</small>}
            </button>
          );
        })}
      </div>
      <div className="wr-picked" aria-live="polite">
        <strong>{point.month.slice(0, 4)} 年 {Number(point.month.slice(5, 7))} 月</strong>
        {shown.map((s) => (
          <span key={s.key}><i className={`wr-line-key is-${s.key}`} />{s.label} {point[s.key] === null ? '数字がありません' : `${n0(point[s.key]!)} ${s.unit}`}
            {yearAgo && yearAgo[s.key] !== null && <span className="muted">（1 年前 {n0(yearAgo[s.key]!)} {s.unit}）</span>}</span>
        ))}
        {done.length > 0 && (
          <ul>
            {done.slice(0, 5).map((e, i) => <li key={`${e.date}-${i}`}>{Number(e.date.slice(5, 7))}/{Number(e.date.slice(8, 10))} {WEB_REVIEW_EVENT_LABELS[e.kind]}「{e.title}」</li>)}
            {done.length > 5 && <li className="muted">ほか {done.length - 5} 件</li>}
          </ul>
        )}
      </div>
    </section>
  );
}

/** どこから来たか（割合の帯）。 */
export function SourceBand({ sources }: { sources: { label: string; sessions: number }[] }) {
  const groups = groupSources(sources);
  if (!groups.length) return null;
  return (
    <section className="wr-section">
      <h3>どこから来たか</h3>
      <div className="wr-band" role="img" aria-label={groups.map((g) => `${g.label} ${shareText(g.share)}`).join('、')}>
        {groups.map((g) => <span key={g.id} className={`is-${g.id}`} style={{ flexGrow: g.share }} title={`${g.label} ${shareText(g.share)}（${n0(g.sessions)} 回）`} />)}
      </div>
      <ul className="wr-legend">
        {groups.map((g) => <li key={g.id}><i className={`wr-key is-${g.id}`} />{g.label} <strong>{shareText(g.share)}</strong> <span className="muted">{n0(g.sessions)} 回</span></li>)}
      </ul>
    </section>
  );
}

/** 横の棒の一覧（いちばん多いものを満杯にする）。 */
function BarList({ title, items, tone }: { title: string; items: { key: string; label: ReactNode; value: number }[]; tone: 'page' | 'search' }) {
  const max = Math.max(1, ...items.map((x) => x.value));
  if (!items.length) return null;
  return (
    <section className="wr-section">
      <h3>{title}</h3>
      <ul className="wr-bars">
        {items.map((x) => (
          <li key={x.key}>
            <span className="wr-bar-label">{x.label}</span><span className="wr-bar-value">{n0(x.value)} 回</span>
            <span className={`wr-bar is-${tone}`} aria-hidden="true"><span style={{ width: `${(x.value / max) * 100}%` }} /></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** よく見られたページ・押された検索の言葉・伸びた言葉。 */
export function PagesAndWords({ r }: { r: WebReviewReport }) {
  const pages = r.figures.analytics?.topPages ?? [];
  const words = r.figures.search?.topQueries.filter((q) => q.clicks > 0) ?? [];
  const rising = r.figures.search?.risingQueries ?? [];
  if (!pages.length && !words.length && !rising.length) return null;
  return (
    <div className="wr-columns">
      <BarList title="よく見られたページ" tone="page" items={pages.map((p) => ({ key: p.path, label: p.title || p.path, value: p.views }))} />
      <BarList title="押された検索の言葉" tone="search" items={words.map((q) => ({ key: q.query, label: q.query, value: q.clicks }))} />
      {rising.length > 0 && (
        <section className="wr-section">
          <h3>伸びた検索の言葉</h3>
          <ul className="wr-rising">
            {rising.map((q) => <li key={q.query}><span>{q.query}</span><span className="wr-bar-value"><span className="muted">{n0(q.previous)} 回 → </span>{n0(q.clicks)} 回 <strong>▲{n0(q.clicks - q.previous)}</strong></span></li>)}
          </ul>
        </section>
      )}
    </div>
  );
}
