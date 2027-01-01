/**
 * @file 会計の「予算」（仕様書 第58.31.5節）。初めに見えるのは、年度の予算と実績の差だけ。直すのは言葉で頼み、科目と月の表は開いて見る。
 *
 * 額と差はすべてサーバーが計算したものを出す。帳簿は変えない。
 */

import { useCallback, useEffect, useState } from 'react';
import { BK_BUDGET_LIMITS, BK_BUDGET_LINES, type BkBudgetLine, type BkBudgetView } from '@m2office/shared';
import { monthText } from './AccountingEntry.js';
import { dayText } from './AccountingReturnParts.js';
import { api, describeError } from './api.js';
import { ExpenseNoteText, yen, type ExpenseNote } from './ExpenseForm.js';

const num = (n: number): string => (n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
const signed = (n: number): string => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('ja-JP')}`;
const LINES = Object.entries(BK_BUDGET_LINES) as [BkBudgetLine, string][];
const STRONG = new Set<BkBudgetLine>(['sales', 'gross', 'operating']);
const more = (n: number): string => (n === 0 ? '予算と同じです' : `予算より ${yen(Math.abs(n))}${n > 0 ? '多い' : '少ない'}です`);

/** 「経営の相談」に出す「予算」。締めた月が無く、予算もまだ無いときは、何も出さない。 */
export function AccountingBudget() {
  const [v, setV] = useState<BkBudgetView | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState('');
  const [asking, setAsking] = useState(false);
  const load = useCallback(async (year?: string, version?: number) => setV((await api.accounting.budget(year, version)).budget), []);
  useEffect(() => { load().catch((e) => setNote({ kind: 'error', text: describeError(e, '予算を読めませんでした') })); }, [load]);
  if (!v) return note ? <section className="card bk-cash"><h3>予算</h3><ExpenseNoteText note={note} /></section> : null;
  const b = v.budget;
  if (!b && v.stop) return null;
  const run = async (what: string, fail: string, fn: () => Promise<string | void>) => {
    setBusy(what); setNote(null); setAsking(false);
    try { const t = await fn(); if (t) setNote({ kind: 'ok', text: t }); } catch (e) { setNote({ kind: 'error', text: describeError(e, fail) }); } finally { setBusy(''); }
  };
  const draft = !!b && b.version === 0;
  const c = v.compare;
  const say = () => run('say', '直せませんでした', async () => {
    const r = await api.accounting.sayBudget(v.to, text);
    setV(r.view); setText('');
    return `${r.done.join('、')}。営業の利益は ${yen(r.before.operating)} から ${yen(r.after.operating)} になります。`;
  });
  return (
    <section className="card bk-cash bk-budget">
      <div className="row wrap exp-bar"><h3>予算{draft && <span className="badge">下書き</span>}</h3><span className="grow" />
        {(b && v.versions.length + (v.drafting ? 1 : 0) > 1) && (
          <select aria-label="予算の版" value={b.version} disabled={!!busy} onChange={(e) => void run('load', '読めませんでした', () => load(v.to, Number(e.target.value)))}>
            {v.drafting && <option value={0}>下書き</option>}{v.versions.map((x) => <option key={x.version} value={x.version}>{dayText(x.decidedAt.slice(0, 10))}に決めた予算</option>)}
          </select>
        )}
        <select aria-label="年度" value={v.to} disabled={!!busy} onChange={(e) => void run('load', '読めませんでした', () => load(e.target.value))}>{v.years.map((y) => <option key={y} value={y}>{monthText(y)}までの年度</option>)}</select>
      </div>
      {!b && <><ExpenseNoteText note={note} /><div className="row"><button className="btn small" disabled={!!busy} onClick={() => void run('draft', '下書きを作れませんでした', async () => setV((await api.accounting.draftBudget(v.to)).budget))}>{busy === 'draft' ? '作っています…' : '予算の下書きを作る'}</button></div></>}
      {b && (
        <>
          {c && <p className="bk-cash-lead">{monthText(c.month)}まで、営業の利益は <strong>{more(c.sofar.actual.operating - c.sofar.budget.operating)}</strong></p>}
          <div className="table-scroll"><table className="table bk-table" aria-label="予算と実績">
            <thead><tr><th />{c && <><th className="num">実績</th><th className="num">予算</th><th className="num">差</th></>}<th className="num">年度の予算</th>{v.landing && <th className="num">着地の見込み</th>}{!c && v.previous && <th className="num">前の年度</th>}</tr></thead>
            <tbody>{LINES.map(([k, label]) => (
              <tr key={k} className={STRONG.has(k) ? 'is-strong' : ''}><th scope="row">{label}</th>
                {c && <><td className="num">{num(c.sofar.actual[k])}</td><td className="num">{num(c.sofar.budget[k])}</td><td className="num">{signed(c.sofar.actual[k] - c.sofar.budget[k])}</td></>}
                <td className="num">{num(b.year[k])}</td>{v.landing && <td className="num">{num(v.landing[k])}</td>}{!c && v.previous && <td className="num">{num(v.previous[k])}</td>}
              </tr>
            ))}</tbody>
          </table></div>
          {c && c.gaps.length > 0 && <div><h4>{monthText(c.month)}に差の大きいもの</h4><ul className="bk-checks">{c.gaps.map((g) => <li key={g.accountId}>{g.name}　{yen(g.actual)}（{more(g.actual - g.budget).replace(/です$/, '')}）{g.why.length > 0 && <span className="muted small">　{g.why.join('、')}</span>}</li>)}</ul></div>}
          {draft && b.notes.length > 0 && <ul className="bk-checks small">{b.notes.map((t) => <li key={t}>{t}</li>)}</ul>}
          {draft && b.changes.length > 0 && <ul className="bk-checks">{b.changes.map((x) => <li key={x.id}>{x.text} <button className="link small" disabled={!!busy} aria-label={`${x.text}を取り消す`} onClick={() => void run('undo', '取り消せませんでした', async () => setV((await api.accounting.undoBudget(v.to, x.id)).budget))}>取り消す</button></li>)}</ul>}
          <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void say(); }}>
            <input type="search" value={text} maxLength={BK_BUDGET_LIMITS.textChars} placeholder="売上は 1 割増やしたい／2 月に月 25 万円で 1 人雇う" aria-label="予算の直し" onChange={(e) => setText(e.target.value)} />
            <button className="btn ghost small" disabled={!!busy || !text.trim()}>{busy === 'say' ? '直しています…' : '直す'}</button>
          </form>
          <ExpenseNoteText note={note} />
          {draft && (
            <div className="row wrap">
              <button className="btn small" disabled={!!busy} onClick={() => void run('decide', '決められませんでした', async () => { setV((await api.accounting.decideBudget(v.to)).budget); return 'この予算に決めました。'; })}>これで決める</button>
              {asking ? <><button className="btn danger small" disabled={!!busy} onClick={() => void run('drop', '削除できませんでした', async () => setV((await api.accounting.dropBudget(v.to)).budget))}>削除する</button><button className="btn ghost small" onClick={() => setAsking(false)}>キャンセル</button></>
                : <button className="btn ghost small" disabled={!!busy} onClick={() => setAsking(true)}>下書きを削除</button>}
            </div>
          )}
          {v.units.length > 0 && (
            <details className="exp-rules"><summary>部門ごと</summary>
              <div className="table-scroll"><table className="table bk-table" aria-label="部門ごとの予算と実績">
                <thead><tr><th /><th className="num">売上</th><th className="num">予算</th><th className="num">差</th><th className="num">利益</th><th className="num">予算</th><th className="num">差</th></tr></thead>
                <tbody>{v.units.map((u) => <tr key={u.id}><th scope="row">{u.name}</th>{(['sales', 'profit'] as const).flatMap((k) => [<td key={`${k}a`} className="num">{num(u.actual[k])}</td>, <td key={`${k}b`} className="num">{num(u.budget[k])}</td>, <td key={`${k}d`} className="num">{signed(u.actual[k] - u.budget[k])}</td>])}</tr>)}</tbody>
              </table></div>
            </details>
          )}
          {!draft && b.changes.length > 0 && <details className="exp-rules"><summary>もとの額からの直し（{b.changes.length}）</summary><ul className="bk-checks small">{b.changes.map((x) => <li key={x.id}>{x.text}</li>)}</ul></details>}
          <details className="exp-rules"><summary>月と科目ごとの予算</summary>
            <div className="table-scroll"><table className="table bk-table" aria-label="月と科目ごとの予算">
              <thead><tr><th />{v.months.map((m) => <th key={m} className="num">{Number(m.slice(5))} 月</th>)}<th className="num">合計</th></tr></thead>
              <tbody>
                {b.rows.map((r) => <tr key={`${r.accountId}|${r.unit}`}><th scope="row">{r.name}{r.unit && <span className="muted small">　{r.unit}</span>}</th>{r.months.map((n, k) => <td key={k} className="num">{num(n)}</td>)}<td className="num">{num(r.year)}</td></tr>)}
                <tr className="is-strong"><th scope="row">{BK_BUDGET_LINES.operating}</th>{b.monthly.map((m, k) => <td key={k} className="num">{num(m.operating)}</td>)}<td className="num">{num(b.year.operating)}</td></tr>
              </tbody>
            </table></div>
          </details>
        </>
      )}
    </section>
  );
}
