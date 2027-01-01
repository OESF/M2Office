/**
 * @file 会計の「お金の予定」（仕様書 第58.31.3節・第58.31.8節・第58.31.12節、ADR-0238）。初めに見えるのは、線といちばん少ない日だけ。月ごとの中身・借入は開いて見る。
 *
 * 額と日はすべてサーバーが計算したものを出す。帳簿は変えない。図のライブラリは使わず、SVG と CSS で描く。
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { BK_CASH_GROUPS, BK_CASH_LIMITS, BK_CASH_SURE, BK_PLAN_KINDS, bkCashLead, type BkCashMonth, type BkCashTried, type BkCashView } from '@m2office/shared';
import { monthText } from './AccountingEntry.js';
import { dayText } from './AccountingReturnParts.js';
import { api, describeError } from './api.js';
import { cashScale, monthStarts, shortYen } from './cash-figures.js';
import { ExpenseNoteText, yen, type ExpenseNote } from './ExpenseForm.js';

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${yen(Math.abs(n))}`;
const short = (d: string) => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;

/** 「経営の相談」の上に出す「お金の予定」。 */
export function AccountingCash({ officer }: { officer: boolean }) {
  const [v, setV] = useState<BkCashView | null>(null);
  const [months, setMonths] = useState<number>(BK_CASH_LIMITS.months);
  const [text, setText] = useState('');
  const [tried, setTried] = useState<BkCashTried | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState('');
  const load = useCallback(async (n: number) => { setV((await api.accounting.cash(n)).cash); }, []);
  const run = async (what: string, fail: string, fn: () => Promise<string | void>) => {
    setBusy(what); setNote(null);
    try { const t = await fn(); if (t) setNote({ kind: 'ok', text: t }); } catch (e) { setNote({ kind: 'error', text: describeError(e, fail) }); } finally { setBusy(''); }
  };
  useEffect(() => { load(months).catch((e) => setNote({ kind: 'error', text: describeError(e, 'お金の予定を計算できませんでした') })); }, [load, months]);
  if (!v) return <section className="card bk-cash"><h3>お金の予定</h3><ExpenseNoteText note={note} />{!note && <p className="muted">計算しています…</p>}</section>;
  const plans = tried?.tried.plans ?? [];
  const keep = () => run('keep', '予定に入れられませんでした', async () => {
    for (const p of plans) await api.accounting.addCashPlan(p);
    setTried(null); setText(''); await load(months);
  });
  return (
    <section className="card bk-cash">
      <div className="row wrap exp-bar"><h3>お金の予定</h3><span className="grow" />
        <select aria-label="何か月先まで" value={months} disabled={!!busy} onChange={(e) => { setTried(null); setMonths(Number(e.target.value)); }}>{[3, BK_CASH_LIMITS.months, BK_CASH_LIMITS.monthsMax].map((n) => <option key={n} value={n}>{n} か月先まで</option>)}</select>
      </div>
      <p className={v.alert ? 'bk-cash-lead is-alert' : 'bk-cash-lead'}>
        {v.alert?.kind === 'short' ? <>{bkCashLead(v)}<strong>{dayText(v.alert.on)}</strong>ごろに足りなくなります（いちばん多いときで {yen(v.alert.gap)}）</> : <>いちばん少ないのは <strong>{dayText(v.lowest.on)}の {yen(v.lowest.amount)}</strong></>}
      </p>
      <CashChart v={v} />
      {v.stale.length > 0 && <p className="exp-warn small">明細が新しくない口座: {v.stale.map((b) => `${b.name}（${b.last ? `${short(b.last)}まで` : 'まだ入っていません'}）`).join('、')}</p>}
      <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void run('try', '計算できませんでした', async () => { setTried((await api.accounting.tryCash({ text }, months)).result); }); }}>
        <input type="search" value={text} maxLength={500} placeholder="来月 200 万円の車を買ったら？／入金が 1 か月遅れたら？" aria-label="お金の予定のもしも" onChange={(e) => setText(e.target.value)} />
        <button className="btn small" disabled={!!busy || !text.trim()}>{busy === 'try' ? '計算しています…' : '試す'}</button>
      </form>
      <ExpenseNoteText note={note} />
      {tried && (
        <div className="bk-near" aria-live="polite">
          <p className="small">{[...plans.map((p) => `${p.label || BK_PLAN_KINDS[p.kind]}（${monthText(p.from)}${p.to === p.from ? '' : ` から ${monthText(p.to)}、毎月`}・${yen(p.amount)}）`), ...(tried.tried.late ?? []).map((l) => `${l.party}の入金が ${l.days} 日遅れる`)].join('、')}</p>
          <p className="bk-cash-lead">いちばん少ないのは <strong>{dayText(tried.after.lowest.on)}の {yen(tried.after.lowest.amount)}</strong>（いまの予定では {short(tried.before.lowest.on)}の {yen(tried.before.lowest.amount)}）</p>
          {tried.after.alert && <p className="exp-warn">{tried.after.alert.kind === 'short' ? `${bkCashLead(tried.after)}${dayText(tried.after.alert.on)}ごろに足りなくなります` : `${dayText(tried.after.alert.on)}に、知らせる境目を下回ります`}</p>}
          <div className="row">{plans.length > 0 && <button className="btn small" disabled={!!busy} onClick={() => void keep()}>予定に入れる</button>}<button className="btn ghost small" onClick={() => setTried(null)}>閉じる</button></div>
        </div>
      )}
      {v.plans.length > 0 && <ul className="bk-checks">{v.plans.map((p) => <li key={p.id}>{p.label || BK_PLAN_KINDS[p.kind]}　<span className="muted small">{monthText(p.from)}{p.to !== p.from && ` から ${monthText(p.to)}、毎月`}</span> {yen(p.amount)} <button className="link small" disabled={!!busy} aria-label={`${p.label}を削除`} onClick={() => void run('drop', '削除できませんでした', async () => { await api.accounting.deleteCashPlan(p.id); await load(months); })}>削除</button></li>)}</ul>}
      <details className="exp-rules"><summary>月ごとの中身</summary><Months v={v} /></details>
      <Loans v={v} officer={officer} busy={!!busy} run={run} reload={() => load(months)} />
      <details className="exp-rules"><summary>知らせる境目と、見積もり方</summary>
        <Line key={v.line?.amount ?? 0} v={v} busy={!!busy} save={(n) => run('line', '変えられませんでした', async () => { await api.accounting.setCashLine(n); await load(months); })} />
        <ul className="bk-checks small">{v.notes.map((t) => <li key={t}>{t}</li>)}</ul>
      </details>
    </section>
  );
}

/** 日ごとの手元のお金の線。低めから高めを帯で、知らせる境目を点線で重ねる。なぞると、その日の額を出す。 */
function CashChart({ v }: { v: BkCashView }) {
  const plot = useRef<HTMLDivElement>(null);
  const lowestAt = v.points.findIndex((p) => p.on === v.lowest.on);
  const [at, setAt] = useState<number | null>(null);
  const last = v.points.length - 1;
  const { min, max, ticks } = cashScale(v.points, v.line?.amount ?? null);
  const x = (n: number) => (last === 0 ? 0 : (n / last) * 100);
  const y = (n: number) => ((max - n) / (max - min)) * 100;
  const shown = Math.min(at ?? lowestAt, last);
  const p = v.points[shown]!;
  const pick = (e: PointerEvent) => { const r = plot.current!.getBoundingClientRect(); setAt(Math.max(0, Math.min(last, Math.round(((e.clientX - r.left) / r.width) * last)))); };
  const key = (e: KeyboardEvent) => {
    const d = ({ ArrowLeft: -1, ArrowRight: 1, PageUp: -30, PageDown: 30 } as Record<string, number>)[e.key];
    if (d) { e.preventDefault(); setAt(Math.max(0, Math.min(last, shown + d))); }
  };
  const starts = monthStarts(v.points);
  return (
    <div className="bk-cash-figure">
      <div className="wr-legend"><span><i className="wr-line-key is-users" />手元のお金</span><span><i className="bk-cash-band-key" />低め〜高め</span>{v.line && <span><i className="bk-cash-line-key" />知らせる境目 {yen(v.line.amount)}</span>}</div>
      <div ref={plot} className="wr-plot bk-cash-plot" role="slider" tabIndex={0} aria-label="日ごとの手元のお金" aria-valuemin={0} aria-valuemax={last} aria-valuenow={shown} aria-valuetext={`${dayText(p.on)} ${yen(p.mid)}`} onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAt(null)} onKeyDown={key}>
        {ticks.map((t) => <span key={t} className={t === 0 ? 'wr-grid is-zero' : 'wr-grid'} style={{ top: `${y(t)}%` }}><small>{shortYen(t)}</small></span>)}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon className="bk-cash-band" points={[...v.points.map((q, n) => `${x(n)},${y(q.high)}`), ...v.points.map((q, n) => `${x(n)},${y(q.low)}`).reverse()].join(' ')} />
          {v.line && <line className="bk-cash-line" x1={0} x2={100} y1={y(v.line.amount)} y2={y(v.line.amount)} />}
          <line className="wr-picked-line" x1={x(shown)} x2={x(shown)} y1={0} y2={100} />
          <polyline className="wr-line is-users" points={v.points.map((q, n) => `${x(n)},${y(q.mid)}`).join(' ')} />
        </svg>
        <span className="wr-dot is-users on" style={{ left: `${x(shown)}%`, top: `${y(p.mid)}%` }} />
      </div>
      <div className="bk-cash-months" aria-hidden="true">{starts.map((s, n) => (n === 0 && starts[1] && x(starts[1].at) < 7 ? null : <small key={s.month} style={{ left: `${x(s.at)}%` }}>{Number(s.month.slice(5))} 月</small>))}</div>
      <p className="wr-picked"><strong>{dayText(p.on)}</strong><span>{yen(p.mid)}</span>{p.low !== p.high && <span className="muted">低め {yen(p.low)}・高め {yen(p.high)}</span>}</p>
    </div>
  );
}

const GROUPS = Object.entries(BK_CASH_GROUPS) as [keyof typeof BK_CASH_GROUPS, string][];

/** 月ごとの表と、月の中身。 */
function Months({ v }: { v: BkCashView }) {
  const shown = GROUPS.filter(([k]) => k === 'in' || k === 'out' || v.months.some((m) => m[k] !== 0));
  const row = (label: string, f: (m: BkCashMonth) => string) => <tr key={label}><th scope="row">{label}</th>{v.months.map((m) => <td key={m.month} className="num">{f(m)}</td>)}</tr>;
  return (
    <>
      <div className="table-scroll"><table className="table bk-table" aria-label="月ごとの手元のお金">
        <thead><tr><th></th>{v.months.map((m) => <th key={m.month} className="num">{monthText(m.month)}</th>)}</tr></thead>
        <tbody>
          {row('始めの残り', (m) => yen(m.opening))}
          {shown.map(([k, label]) => row(label, (m) => signed(m[k])))}
          {row('終わりの残り', (m) => yen(m.closing))}
          {row('いちばん少ない日', (m) => `${Number(m.low.on.slice(8))} 日・${yen(m.low.amount)}`)}
        </tbody>
      </table></div>
      {v.months.map((m) => (
        <details key={m.month} className="bk-past"><summary>{monthText(m.month)}の入金と支払い</summary>
          <div className="table-scroll"><table className="table bk-table" aria-label={`${monthText(m.month)}の入金と支払い`}><tbody>
            {[...m.items].sort((a, b) => (a.on ?? '').localeCompare(b.on ?? '')).map((i) => <tr key={`${i.group}|${i.sure}|${i.label}`}><td className="bk-nowrap">{i.on ? short(i.on) : '月の中'}</td><td>{i.label}　<span className="muted small bk-nowrap">{BK_CASH_SURE[i.sure]}</span></td><td className="num">{signed(i.amount)}</td></tr>)}
          </tbody></table></div>
        </details>
      ))}
      {v.undated.length > 0 && <><h4>日が分からず、計算に入れていないもの</h4><ul className="bk-checks small">{v.undated.map((u, n) => <li key={n}>{u.label} {signed(u.amount)}　<span className="muted">{u.why}</span></li>)}</ul></>}
      {v.past.some((p) => p.planned !== null) && <><h4>過ぎた月</h4><ul className="bk-checks small">{v.past.filter((p) => p.planned !== null).map((p) => <li key={p.month}>{monthText(p.month)}の終わり {yen(p.closing)}　<span className="muted">月の初めの見込み {yen(p.planned!)}（差 {signed(p.closing - p.planned!)}）</span></li>)}</ul></>}
    </>
  );
}

/** 借入の残りと次の返済。返済の予定表を入れるのは経理の担当だけ。 */
function Loans({ v, officer, busy, run, reload }: { v: BkCashView; officer: boolean; busy: boolean; run: (what: string, fail: string, fn: () => Promise<string | void>) => Promise<void>; reload: () => Promise<void> }) {
  const [asking, setAsking] = useState('');
  if (v.loans.length === 0 && (!officer || v.needSchedule.length === 0)) return null;
  const add = (f: File) => run('loan', '返済の予定表を読み取れませんでした', async () => {
    const r = await api.accounting.addLoan(f);
    if (!r.loan) throw new Error(`入れていません。${r.reading.problem}。予定表を確かめてください`);
    await reload();
    return `${r.loan.lender}の返済 ${r.reading.rows.length} 回分を${r.replaced ? '差し替えました' : '入れました'}。`;
  });
  return (
    <details className="exp-rules"><summary>借入</summary>
      {v.loans.length > 0 && <ul className="exp-list">{v.loans.map((l) => (
        <li key={l.id} className="exp-item"><div className="row wrap exp-bar exp-outside">
          <span className="exp-name">{officer ? <a href={`/v1/accounting/loans/${encodeURIComponent(l.id)}`} target="_blank" rel="noreferrer">{l.lender}</a> : l.lender}</span>
          <span className="muted small">{l.next ? `次は ${short(l.next.on)}に ${yen(l.next.principal + l.next.interest)}・` : ''}{dayText(l.last)}まで{l.gap !== 0 && <span className="exp-warn">　帳簿の残りと {yen(Math.abs(l.gap))}違います</span>}</span><span className="grow" /><span className="exp-amount">残り {yen(l.left)}</span>
          {officer && (asking === l.id
            ? <><button className="btn danger small" disabled={busy} onClick={() => void run('loan', '削除できませんでした', async () => { await api.accounting.deleteLoan(l.id); setAsking(''); await reload(); })}>削除する</button><button className="btn ghost small" onClick={() => setAsking('')}>キャンセル</button></>
            : <button className="link small" disabled={busy} aria-label={`${l.lender}の借入を削除`} onClick={() => setAsking(l.id)}>削除</button>)}
        </div></li>
      ))}</ul>}
      {officer && v.needSchedule.length > 0 && <p className="small">{v.needSchedule.join('・')}の返済の予定表を入れると、元金と利息に分けて帳簿に入ります。</p>}
      {officer && <label className={busy ? 'btn ghost small is-disabled' : 'btn ghost small'}>返済の予定表を選ぶ<input type="file" hidden disabled={busy} accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void add(f); }} /></label>}
    </details>
  );
}

/** 知らせる境目。 */
function Line({ v, busy, save }: { v: BkCashView; busy: boolean; save: (n: number | null) => Promise<void> }) {
  const [n, setN] = useState(v.line?.own ? String(v.line.amount) : '');
  const value = Number(n.normalize('NFKC').replace(/[,，\s]/g, ''));
  return (
    <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void save(n.trim() ? value : null); }}>
      <label>これを下回りそうなら知らせる（円）<input inputMode="numeric" value={n} placeholder={v.line ? v.line.amount.toLocaleString('ja-JP') : ''} onChange={(e) => setN(e.target.value)} /></label>
      <button className="btn ghost small" disabled={busy || (!!n.trim() && !(Number.isSafeInteger(value) && value > 0))}>保存</button>
    </form>
  );
}
