/**
 * @file 売上の見込みの図と、月に 1 度の営業の振り返りの画面（仕様書 第60.18.3節・第60.18.4節）。「商談」の上に見込みを、`/crm/review` に振り返りを出す。
 *
 * 棒は「まとまった額」と「動いている商談の見込み」（額 × 確度）を積み、動いている商談が「すべてまとまったとき」の高さを線で重ねる。目盛りは 1 本だけにする。
 * 月を押すと、その月の商談を下に出す。額はサーバーのプログラムが計算したもので、画面ではまとまった額と足すだけにする。
 * 額か時期の分からない商談は合計に入れず、件数で出す。見られない商談があるときは「見られる商談だけの合計」と添える。
 */

import { useEffect, useState } from 'react';
import type { CrmForecastMonth, CrmForecastSum, CrmForecastView } from '@m2office/shared';
import { api, describeError } from './api.js';
import { BackButton } from './back-button.js';
import { ExportButton } from './ExportButton.js';
import { Markdown } from './help.js';

const yen = (n: number) => `${Math.round(n).toLocaleString('ja-JP')} 円`;
const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
/** 目盛りの字（1 億・250 万・8,000）。 */
const short = (n: number) => (n >= 1e8 ? `${+(n / 1e8).toFixed(1)} 億円` : n >= 1e4 ? `${Math.round(n / 1e4).toLocaleString('ja-JP')} 万円` : `${n.toLocaleString('ja-JP')} 円`);

/** 目盛りの上（見やすい区切りに丸める）。 */
export function axisTop(max: number): number {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 1.5, 2, 3, 5, 7.5, 10].map((m) => m * p).find((v) => v >= max) ?? max;
}

/** まとまった額と、動いている商談の見込みの合計。 */
const total = (s: CrmForecastSum) => s.won + s.forecast;
/** 動いている商談がすべてまとまったときの額（まとまった額を含む）。 */
const best = (s: CrmForecastSum) => s.won + s.all;

/** 合計 1 つ（3 か月・年度）。 */
function Sum({ label, sum }: { label: string; sum: CrmForecastSum }) {
  return (
    <div className="crm-sum">
      <span className="small muted">{label}</span>
      <strong>{yen(total(sum))}</strong>
      <span className="small">まとまった額 {yen(sum.won)}</span>
      <span className="small">動いている商談の見込み {yen(sum.forecast)}{sum.estimated > 0 ? `（うち推定 ${yen(sum.estimated)}）` : ''}</span>
      <span className="small muted">すべてまとまると {yen(best(sum))}</span>
    </div>
  );
}

/** 月ごとの棒の図。 */
function Bars({ months, now, picked, onPick }: { months: CrmForecastMonth[]; now: string; picked: string | null; onPick: (m: string | null) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const top = axisTop(Math.max(0, ...months.map(best)));
  const pct = (n: number) => `${Math.min(100, (n / top) * 100)}%`;
  const shown = months.find((m) => m.month === (hover ?? picked));
  return (
    <div className="crm-chart">
      <div className="row small crm-legend">
        <span><i className="won" />まとまった額</span><span><i className="open" />動いている商談の見込み</span><span><i className="all" />すべてまとまったとき</span>
      </div>
      <p className="small crm-readout" aria-live="polite">{shown ? `${monthText(shown.month)}　${yen(total(shown))}（まとまった額 ${yen(shown.won)}・動いている商談の見込み ${yen(shown.forecast)}）・すべてまとまると ${yen(best(shown))}` : ' '}</p>
      <div className="crm-plot" role="group" aria-label="月ごとの売上の見込み" onMouseLeave={() => setHover(null)}>
        <span className="crm-axis small muted">{short(top)}</span>
        {months.map((m) => (
          <button key={m.month} type="button" className={`crm-month${picked === m.month ? ' on' : ''}${m.month === now ? ' now' : ''}`} aria-pressed={picked === m.month}
            aria-label={`${monthText(m.month)}。${yen(total(m))}。まとまった額 ${yen(m.won)}、動いている商談の見込み ${yen(m.forecast)}、すべてまとまると ${yen(best(m))}`}
            onMouseEnter={() => setHover(m.month)} onFocus={() => setHover(m.month)} onBlur={() => setHover(null)} onClick={() => onPick(picked === m.month ? null : m.month)}>
            <span className="crm-col">
              {m.forecast > 0 && <span className={`crm-bar open${m.won > 0 ? ' stacked' : ''}`} style={{ height: pct(m.forecast) }} />}
              {m.won > 0 && <span className={`crm-bar won${m.forecast > 0 ? '' : ' top'}`} style={{ height: pct(m.won) }} />}
              {m.all > m.forecast && <span className="crm-all" style={{ bottom: pct(best(m)) }} />}
            </span>
            <span className="crm-tick small">{Number(m.month.slice(5))}<span className="crm-tick-unit">月</span></span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * 「商談」の上に出す、売上の見込み。商談の額が 1 つも無ければ、件数の断りだけを出す。
 *
 * @param changeKey 商談が変わるたびに変わる値。変わったら読み直す
 */
export function Forecast({ changeKey, onOpen, onReview }: { changeKey: string; onOpen: (accountId: string) => void; onReview: () => void }) {
  const [v, setV] = useState<CrmForecastView | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.crm.forecast().then((r) => { setV(r); setError(null); }).catch((e) => setError(describeError(e, '見込みを読めませんでした'))); }, [changeKey]);
  if (error) return <p className="error">{error}</p>;
  if (!v) return null;
  const { forecast: f } = v;
  const any = f.months.some((m) => best(m) > 0);
  const deals = v.deals.filter((d) => d.month === picked);
  const left = ([[f.left.noDate, '時期が分からない'], [f.left.noAmount, '額が分からない'], [f.left.past, '時期を過ぎた'], [f.left.later, 'もっと先'], [f.wonNoAmount, 'まとまったが額が分からない']] as const).filter(([n]) => n > 0);
  return (
    <section className="card crm-forecast" aria-label="売上の見込み">
      <div className="row crm-forecast-head">
        <h4>売上の見込み</h4><span className="small muted">税込</span>
        {v.partial && <span className="small muted">見られる商談だけの合計</span>}
        <span className="grow" /><button className="btn ghost small" onClick={onReview}>振り返り</button>
      </div>
      {any && <div className="crm-sums"><Sum label="今月から 3 か月" sum={f.quarter} />{f.year && <Sum label={`今の年度（${Number(f.year.from.slice(5))} 月から ${Number(f.year.to.slice(5))} 月）`} sum={f.year} />}</div>}
      {any && <Bars months={f.months} now={f.asOf.slice(0, 7)} picked={picked} onPick={setPicked} />}
      {picked && (
        <div className="crm-month-deals">
          <h5>{monthText(picked)}の商談</h5>
          {deals.length === 0 && <p className="muted small">この月の商談はありません。</p>}
          <ul>{deals.map((d) => (
            <li key={d.id}>
              <button className="link" onClick={() => onOpen(d.accountId)}>{d.accountName}</button><span>{d.title}</span>
              <span className="small">{d.amount === null ? '額は不明' : `${yen(d.amount)}${d.estimated ? '（推定）' : ''}`}</span>
              <span className="small" title={d.won ? undefined : d.basis}>{d.won ? 'まとまった' : `確度 ${d.probability}%・${d.basis}`}</span>
            </li>
          ))}</ul>
        </div>
      )}
      {left.length > 0 && <p className="small muted">合計に入れていない商談: {left.map(([n, t]) => `${t} ${n} 件`).join('・')}</p>}
      {any && (
        <details><summary className="small">表で見る</summary>
          <div className="table-scroll"><table className="table crm-forecast-table">
            <thead><tr><th>月</th><th className="num">合わせて</th><th className="num">まとまった額</th><th className="num">動いている商談の見込み</th><th className="num">すべてまとまったとき</th></tr></thead>
            <tbody>{f.months.map((m) => <tr key={m.month}><td>{monthText(m.month)}</td><td className="num">{yen(total(m))}</td><td className="num">{yen(m.won)}</td><td className="num">{yen(m.forecast)}</td><td className="num">{yen(best(m))}</td></tr>)}</tbody>
          </table></div>
        </details>
      )}
    </section>
  );
}

/**
 * 月に 1 度の営業の振り返り。
 *
 * @param month 見る月（`null` はいちばん新しい月）
 */
export function Review({ month, onMonth, onBack }: { month: string | null; onMonth: (m: string) => void; onBack: () => void }) {
  const [months, setMonths] = useState<string[] | null>(null);
  const [shown, setShown] = useState<{ month: string; title: string; body: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const target = month ?? months?.[0] ?? null;
  useEffect(() => { api.crm.reviews().then((r) => setMonths(r.months)).catch((e) => setError(describeError(e, '読めませんでした'))); }, []);
  useEffect(() => {
    if (!target) return;
    let live = true;
    setError(null);
    api.crm.review(target).then((r) => { if (live) setShown({ month: r.review.month, title: r.title, body: r.body }); })
      .catch((e) => { if (live) { setShown(null); setError(describeError(e, 'その月の振り返りを読めませんでした')); } });
    return () => { live = false; };
  }, [target]);
  return (
    <div className="crm-stack">
      <div className="row"><BackButton label="商談" onClick={onBack} /></div>
      {error && <p className="error">{error}</p>}
      {months?.length === 0 && <p className="muted">営業の振り返りはまだありません。月の初めの営業日に、先月の分を作ります。</p>}
      {shown && shown.month === target && (
        <article className="card crm-review">
          <div className="row crm-forecast-head">
            <h3>{shown.title}</h3><span className="grow" />
            {months && months.length > 1 && <select value={shown.month} aria-label="見る月" onChange={(e) => onMonth(e.target.value)}>{months.map((m) => <option key={m} value={m}>{monthText(m)}</option>)}</select>}
            <ExportButton kind="crm-review" id={shown.month} />
          </div>
          <Markdown text={shown.body} />
        </article>
      )}
    </div>
  );
}
