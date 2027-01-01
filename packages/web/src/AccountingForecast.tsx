/**
 * @file 個人事業会計の「税の見込み」（仕様書 第61.22.6節・第61.22.7節、ADR-0240）。今年の所得税・住民税・個人事業税・消費税・国民健康保険と、納めた後の手元のお金、税を減らす手の比べ、所得税の質問。
 *
 * 見られるのは事業主本人と、本人が許した人だけ。額はすべてサーバーが計算したものを出す。帳簿と確定申告の答えは変えない。質問と答えは残らない。
 */

import { useCallback, useEffect, useState } from 'react';
import { BK_MEASURE_KINDS, BK_TAX_LIMITS, BK_TRADES, type BkOwnerMeasure, type BkOwnerOutlookSaved, type BkOwnerOutlookView, type BkOwnerTotals, type BkTaxRecord } from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { AccountingCompany } from './AccountingCompany.js';
import { monthText } from './AccountingEntry.js';
import { Ask, MEASURE_STATE, signed, spanText } from './AccountingOutlook.js';
import { FilePick, Pick, Yen, dayText } from './AccountingReturnParts.js';
import { TaxAnswer, toldOf } from './AccountingTax.js';
import { api, describeError } from './api.js';
import { ExpenseNoteText, yen, type ExpenseNote } from './ExpenseForm.js';

const ROWS: [keyof BkOwnerTotals, string][] = [
  ['profit', '事業の利益'], ['income', '所得税'], ['resident', '住民税'], ['business', '個人事業税'], ['consumption', '消費税'], ['insurance', '国民健康保険'], ['cash', '納めて、生活費を引いた後の手元のお金'],
];
/** 額の欄の見出し。共済・iDeCo・ふるさと納税は、いま払っている分に足す額。 */
const amountLabel = (m: BkOwnerMeasure): string => (m.id === 'family' ? '1 か月の給与（円）' : m.id === 'mutual' || m.id === 'ideco' ? '1 か月に足す額（円）' : m.id === 'furusato' ? '足す寄附（円）' : '今年の合計（円）');
type Save = (p: Partial<BkOwnerOutlookSaved> | { facts: Record<string, unknown> }) => void;

/** 「税の見込み」の画面。 */
export function AccountingForecast({ changeKey, onTab, onDebate }: { changeKey: string; onTab: (t: AccountingTab) => void; /** 意思決定支援を使えるときに、始めた相談を開く */ onDebate?: (id: string) => void }) {
  const [v, setV] = useState<BkOwnerOutlookView | null>(null);
  const [closed, setClosed] = useState(false);
  const [year, setYear] = useState<number | undefined>();
  const [note, setNote] = useState<ExpenseNote>(null);
  const [check, setCheck] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback((y?: number) => api.accounting.incomeOutlook(y).then((r) => { if ('closed' in r) setClosed(true); else { setClosed(false); setV(r.outlook); } })
    .catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })), []);
  useEffect(() => { void load(year); }, [load, year, changeKey]);
  const run = async (fn: () => Promise<{ outlook: BkOwnerOutlookView; check?: string[] }>) => {
    setBusy(true);
    try { const r = await fn(); setV(r.outlook); setCheck(r.check ?? []); setNote(null); } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); } finally { setBusy(false); }
  };
  if (closed) return <><p className="muted">税の見込みを見られるのは、事業主本人と、本人が許した人だけです。</p><div className="row"><button className="btn ghost small" onClick={() => onTab('income')}>確定申告を開く</button></div></>;
  if (!v) return <><ExpenseNoteText note={note} />{!note && <p className="muted">計算しています…</p>}</>;
  const save: Save = (p) => void run(() => api.accounting.saveIncomeOutlook(v.year, p));
  const usable = v.measures.filter((m) => m.state !== 'no');
  const no = v.measures.filter((m) => m.state === 'no');
  return (
    <div className="exp-review bk-closing">
      <div className="row wrap exp-bar">
        <label>年<select value={v.year} disabled={busy} onChange={(e) => setYear(Number(e.target.value))}>{[...new Set([v.year, ...v.years])].map((y) => <option key={y} value={y}>{y} 年</option>)}</select></label>
        {v.closedTo && !v.stop && <span className="muted small">{v.left > 0 ? `${monthText(v.closedTo)}まで締めた帳簿と、残り ${v.left} か月の見積もり` : 'すべて締めた帳簿の額'}</span>}
      </div>
      <ExpenseNoteText note={note} />
      {v.stop && <p className="exp-warn small">{v.stop}</p>}
      {v.base && <Totals v={v} />}
      {v.lacks.length > 0 && <ul className="bk-checks exp-warn small">{v.lacks.map((t) => <li key={t}>{t}</li>)}</ul>}
      {check.length > 0 && <ul className="bk-checks exp-warn small">{check.map((t) => <li key={t}>{t}</li>)}</ul>}
      {v.dues.length > 0 && (
        <details className="exp-month"><summary className="small">これから納める日と額（{v.dues.length}）</summary>
          <div className="table-scroll"><table className="table bk-table" aria-label="これから納める日と額"><tbody>{v.dues.map((d) => <tr key={`${d.label}|${d.on}`}><td>{dayText(d.on)}</td><th scope="row">{d.label}</th><td className="num">{d.amount < 0 ? `${yen(-d.amount)}（戻る額）` : yen(d.amount)}</td></tr>)}</tbody></table></div>
        </details>
      )}
      <Basis key={`${v.year}|${v.saved.trade}|${v.living.amount}|${v.saved.insuranceYearly}|${v.saved.notice?.total}`} v={v} busy={busy} save={save} read={(f) => void run(() => api.accounting.readInsuranceNotice(v.year, f))} />
      {usable.length > 0 && <section className="exp-month"><h3>税を減らす方法</h3><ul className="exp-list">{usable.map((m) => <Measure key={`${v.year}|${m.id}|${m.amount}`} m={m} v={v} busy={busy} save={save} />)}</ul></section>}
      {no.length > 0 && <details className="exp-month"><summary className="small">いまは使えないもの（{no.length}）</summary><ul className="exp-list">{no.map((m) => <Measure key={m.id} m={m} v={v} busy={busy} save={save} />)}</ul></details>}
      {v.base && <AccountingCompany key={v.year} v={v} busy={busy} save={save} {...(onDebate ? { onDebate } : {})} />}
      <Question />
      {v.notes.length > 0 && <details className="exp-month"><summary className="small">どう見積もったか</summary><ul className="bk-checks small">{v.notes.map((t) => <li key={t}>{t}</li>)}</ul></details>}
    </div>
  );
}

/** 利益・税・保険料・手元のお金の表。出せないものは「—」（0 円と取り違えないように）。 */
function Totals({ v }: { v: BkOwnerOutlookView }) {
  const now = v.chosen ?? v.base!;
  return (
    <section className="card exp-form">
      <div className="table-scroll"><table className="table bk-table" aria-label="税の見込み">
        <thead><tr><th></th>{v.chosen && <th className="num">何もしない</th>}<th className="num">{v.chosen ? '選んだものを入れると' : '見込み'}</th>{v.left > 0 && <th className="num">低め 〜 高め</th>}</tr></thead>
        <tbody>{ROWS.map(([k, label]) => {
          const [r, was] = [now[k], v.base![k]];
          return <tr key={k}><th scope="row">{label}</th>{v.chosen && <td className="num muted">{was ? yen(was.mid) : '—'}</td>}<td className="num">{r ? <strong>{yen(r.mid)}</strong> : '—'}</td>{v.left > 0 && <td className="num small">{r ? spanText(r) : '—'}</td>}</tr>;
        })}</tbody>
      </table></div>
      {v.pension !== null && <p className="small">国民年金は 1 年で {yen(v.pension)}です（生活費に入れています）。</p>}
    </section>
  );
}

/** 帳簿と確定申告の答えだけでは分からないこと（業種・生活費・国民健康保険）。 */
function Basis({ v, busy, save, read }: { v: BkOwnerOutlookView; busy: boolean; save: Save; read: (f: File) => void }) {
  const [living, setLiving] = useState(v.living.amount);
  const [yearly, setYearly] = useState(v.saved.insuranceYearly ?? 0);
  const insured = v.saved.facts.insuredShare ?? 0;
  const [share, setShare] = useState(insured);
  const { notice } = v.saved;
  return (
    <section className="exp-month"><h3>計算のもと</h3>
      <div className="exp-grid">
        <Pick label="仕事の種類（個人事業税）" value={v.saved.trade ?? ''} options={Object.fromEntries(Object.entries(BK_TRADES).map(([k, t]) => [k, t.label]))} blank="選んでください" onChange={(trade) => { if (!busy) save({ trade: (trade || null) as BkOwnerOutlookSaved['trade'] }); }} />
        <div className="row exp-bar"><Yen label="1 か月の生活費（円）" value={living} onChange={setLiving} /><button className="btn ghost small" disabled={busy || living === v.living.amount} onClick={() => save({ living })}>保存</button>{v.living.own && <button className="link small" disabled={busy} onClick={() => save({ living: null })}>帳簿の平均に戻す</button>}</div>
        {v.saved.trade === 'medical' && <div className="row exp-bar"><Yen label="社会保険診療の割合（%）" value={share} onChange={(n) => setShare(Math.min(100, n))} /><button className="btn ghost small" disabled={busy || share === insured} onClick={() => save({ facts: { insuredShare: share } })}>保存</button></div>}
        <div className="row exp-bar"><Yen label="国保組合の 1 年の保険料（円）" value={yearly} onChange={setYearly} /><button className="btn ghost small" disabled={busy || yearly === (v.saved.insuranceYearly ?? 0)} onClick={() => save({ insuranceYearly: yearly || null })}>保存</button></div>
      </div>
      {(v.saved.tradeGuessed || !v.living.own) && <p className="muted small">{[v.saved.tradeGuessed ? '仕事の種類は、職業から選びました。' : '', v.living.own ? '' : '生活費は、帳簿の引き出しの平均です。'].join('')}</p>}
      <div className="row wrap exp-bar">
        <FilePick label={busy ? '計算しています…' : '国民健康保険の納付通知書を読み込む'} accept="application/pdf,image/jpeg,image/png,image/webp" busy={busy} onFiles={(f) => read(f[0]!)} />
        {notice && <span className="small">{notice.year} 年度の通知書: 1 年 {yen(notice.total)} <button className="link small" disabled={busy} onClick={() => save({ notice: null })}>外す</button></span>}
      </div>
    </section>
  );
}

/** 手の 1 つ。税・保険料・手元のお金を、必ず並べて出す。 */
function Measure({ m, v, busy, save }: { m: BkOwnerMeasure; v: BkOwnerOutlookView; busy: boolean; save: Save }) {
  const [amount, setAmount] = useState(m.amount ?? 0);
  const others = v.saved.chosen.filter((x) => x.id !== m.id);
  const choose = (use: boolean, done = false) => save({ chosen: use ? [...others, { id: m.id, amount: m.input ? m.amount : null, done }] : others });
  const open = m.state !== 'no';
  return (
    <li className="exp-item"><div className="bk-detail exp-outside bk-measure">
      <div className="row wrap exp-bar"><strong>{m.title}</strong><span className="bk-tag">{m.kind === 'next' ? '来年が変わる' : BK_MEASURE_KINDS[m.kind]}</span><span className={`bk-state${m.state === 'ok' ? ' is-posted' : ''}`}>{m.done ? '行いました' : MEASURE_STATE[m.state]}</span><span className="grow" />{open && m.untilText && <span className="muted small">{m.untilText}</span>}</div>
      {open && m.tax !== null && m.cash !== null && (
        <dl className="bk-effect">
          <div><dt>{m.kind === 'next' ? '来年の税' : '税'}</dt><dd>{signed(m.tax)}</dd></div>
          {m.insurance !== null && m.insurance !== 0 && <div><dt>国民健康保険</dt><dd>{signed(m.insurance)}</dd></div>}
          <div><dt>手元のお金</dt><dd className={m.cash < 0 ? 'is-minus' : ''}>{signed(m.cash)}</dd></div>
        </dl>
      )}
      {m.later && open && <p className="small">後の年: {m.later}</p>}
      {m.input && open && <div className="row wrap exp-bar"><Yen label={amountLabel(m)} value={amount} onChange={setAmount} /><button className="btn ghost small" disabled={busy || amount === (m.amount ?? 0)} onClick={() => save({ chosen: [...others, { id: m.id, amount: amount || null, done: false }] })}>この額で計算</button></div>}
      {m.asks.length > 0 && <div className="exp-grid">{m.asks.map((a) => <Ask key={a.key} a={a} facts={v.saved.facts} busy={busy} save={(value) => save({ facts: { [a.key]: value } })} />)}</div>}
      <details open={!open}><summary className="small">条件と、計算のもと</summary><ul className="bk-checks small">{[...m.how, ...(open && m.filing ? [m.filing] : [])].map((t) => <li key={t}>{t}</li>)}</ul></details>
      {open && m.state !== 'near' && (
        <div className="row wrap">
          <label className="exp-check"><input type="checkbox" checked={m.chosen || m.done} disabled={busy || (m.input && !m.amount)} onChange={(e) => choose(e.target.checked)} />使う</label>
          {(m.chosen || m.done) && m.kind !== 'cut' && <label className="exp-check"><input type="checkbox" checked={m.done} disabled={busy} onChange={(e) => choose(true, e.target.checked)} />もう行って、帳簿に入っている</label>}
        </div>
      )}
    </div></li>
  );
}

/** 所得税の質問。答えは画面を閉じると消える。 */
function Question() {
  const [q, setQ] = useState('');
  const [r, setR] = useState<BkTaxRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<ExpenseNote>(null);
  const ask = async (question: string, told: { label: string; text: string }[] = []) => {
    setBusy(true); setNote(null);
    try { setR((await api.accounting.incomeQuestion(question, told)).tax); } catch (e) { setNote({ kind: 'error', text: describeError(e, '答えられませんでした') }); } finally { setBusy(false); }
  };
  return (
    <section className="exp-month"><h3>所得税の質問</h3>
      <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
        <input type="search" value={q} maxLength={BK_TAX_LIMITS.questionChars} placeholder="医療費はいくらから引ける？" aria-label="所得税の質問" onChange={(e) => setQ(e.target.value)} />
        <button className="btn small" disabled={busy || !q.trim()}>{busy ? '調べています…' : '聞く'}</button>
      </form>
      <ExpenseNoteText note={note} />
      {r && <div className="card"><TaxAnswer r={r} busy={busy} onAnswer={(a) => void ask(r.question, toldOf(r, a))} onWrong={(p) => void ask(r.question, toldOf(r, {}, p))} /></div>}
    </section>
  );
}
