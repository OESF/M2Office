/**
 * @file 会計の「年度の見込み」（仕様書 第58.21.5節、ADR-0185）。上に利益・税・手元のお金、下に特例の比べ。「使う」を選ぶと、その場で上の数字が変わる。
 *
 * 額はすべてサーバーが計算したものを出す。帳簿は変えない。
 */

import { useCallback, useEffect, useState } from 'react';
import { BK_MEASURE_KINDS, BK_OUTLOOK_LIMITS, BK_PLAN_KINDS, bkShiftMonth, type BkMeasure, type BkMeasureAsk, type BkOutlookSaved, type BkOutlookTotals, type BkOutlookDeals, type BkOutlookView, type BkPlanDraft, type BkPlanKind, type BkRange } from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { monthText } from './AccountingEntry.js';
import { AccountingDeadlines } from './AccountingDeadlines.js';
import { Day, Pick, Yen } from './AccountingReturnParts.js';
import { api, describeError } from './api.js';
import { yen, ExpenseNoteText, type ExpenseNote } from './ExpenseForm.js';

const dayText = (d: string) => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
/** 符号を付けた額。 */
export const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${yen(Math.abs(n))}`;
/** 低めと高めの幅。同じなら「—」。 */
export const spanText = (r: BkRange) => (r.low === r.high ? '—' : `${yen(Math.min(r.low, r.high))} 〜 ${yen(Math.max(r.low, r.high))}`);
const ROWS: [keyof BkOutlookTotals, string][] = [['sales', '売上'], ['pretax', '税引前の利益'], ['tax', '法人税・住民税・事業税'], ['consumption', '消費税'], ['cash', '納めた後の手元のお金']];
type Save = (p: Partial<BkOutlookSaved> | { facts: Record<string, unknown> }) => void;

/** 「年度の見込み」の画面。 */
export function AccountingOutlook({ changeKey, onTab, sole = false }: { changeKey: string; onTab: (t: AccountingTab) => void; /** 個人事業会計か（事業の利益と消費税だけを出す。第61.22.6節） */ sole?: boolean }) {
  const [v, setV] = useState<BkOutlookView | null>(null);
  const [deals, setDeals] = useState<BkOutlookDeals | null>(null);
  const [year, setYear] = useState<string | undefined>();
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback((y?: string) => api.accounting.outlook(y).then((r) => { setV(r.outlook); setDeals(r.deals ?? null); }).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })), []);
  useEffect(() => { void load(year); }, [load, year, changeKey]);
  if (!v) return <><ExpenseNoteText note={note} />{!note && <p className="muted">計算しています…</p>}</>;
  const save = async (p: object): Promise<boolean> => {
    setBusy(true);
    try { setV((await api.accounting.saveOutlook(v.to, p)).outlook); setNote(null); return true; } catch (e) { setNote({ kind: 'error', text: describeError(e, '保存できませんでした') }); return false; } finally { setBusy(false); }
  };
  const usable = v.measures.filter((m) => m.state !== 'no');
  const no = v.measures.filter((m) => m.state === 'no');
  // どの特例にも要る質問は、上に 1 度だけ出す
  const common = usable.flatMap((m) => m.asks).find((a) => a.key === 'independent');
  return (
    <div className="exp-review bk-closing">
      <div className="row wrap exp-bar">
        <label>{sole ? '年' : '年度'}<select value={v.to} disabled={busy} onChange={(e) => setYear(e.target.value)}>{[...new Set([v.to, ...v.years])].map((y) => <option key={y} value={y}>{sole ? `${y.slice(0, 4)} 年` : `${monthText(bkShiftMonth(y, -11))} から ${monthText(y)}`}</option>)}</select></label>
        {v.closedTo && !v.stop && <span className="muted small">{v.left > 0 ? `${monthText(v.closedTo)}まで締めた帳簿と、残り ${v.left} か月の見積もり` : 'すべて締めた帳簿の額'}</span>}
      </div>
      <ExpenseNoteText note={note} />
      {v.stop && <p className="exp-warn small">{v.stop}</p>}
      {v.base && <Totals v={v} sole={sole} />}
      {v.taxStop && <p className="exp-warn small">{v.taxStop}</p>}
      {v.taxStop && <div className="row"><button className="btn ghost small" onClick={() => onTab('closing')}>決算を開く</button></div>}
      {v.base && <Plans v={v} busy={busy} save={save} onError={(text) => setNote({ kind: 'error', text })} />}
      {usable.length > 0 && (
        <section className="exp-month"><h3>税を減らす方法</h3>
          {common && <div className="exp-grid"><Ask a={common} facts={v.saved.facts} busy={busy} save={(value) => void save({ facts: { [common.key]: value } })} /></div>}
          <ul className="exp-list">{usable.map((m) => <Measure key={`${m.id}|${m.amount}`} m={m} v={v} busy={busy} save={(p) => void save(p)} />)}</ul>
        </section>
      )}
      {no.length > 0 && (
        <details className="exp-month"><summary className="small">いまは使えないもの（{no.length}）</summary>
          <ul className="exp-list">{no.map((m) => <Measure key={m.id} m={m} v={v} busy={busy} save={(p) => void save(p)} />)}</ul>
        </details>
      )}
      {deals && (
        <section className="exp-month"><h3>商談の見込み<span className="small muted">　税込・計算には入れていません{deals.partial ? '・見られる商談だけの合計' : ''}</span></h3>
          <div className="table-scroll"><table className="table bk-table" aria-label="商談の見込み">
            <thead><tr><th>月</th><th className="num">見込み</th><th className="num">すべてまとまったとき</th></tr></thead>
            <tbody>{deals.months.map((m) => <tr key={m.month}><th scope="row">{monthText(m.month)}</th><td className="num">{yen(m.forecast)}</td><td className="num">{yen(m.all)}</td></tr>)}</tbody>
          </table></div>
        </section>
      )}
      {v.leftovers.length > 0 && (
        <section className="exp-month"><h3>落とし忘れ</h3>
          <ul className="bk-checks">{v.leftovers.map((l) => <li key={l.title}><strong>{l.title}</strong>　{l.body}</li>)}</ul>
          <div className="row"><button className="btn ghost small" onClick={() => onTab('closing')}>決算を開く</button></div>
        </section>
      )}
      {!sole && <AccountingDeadlines changeKey={changeKey} onTab={onTab} managers />}
      {v.planned.length > 0 && (
        <details className="exp-month"><summary className="small">近く変わる予定（まだ法律ではありません。計算には入れていません）</summary><ul className="bk-checks small">{v.planned.map((t) => <li key={t}>予定: {t}</li>)}</ul></details>
      )}
      {v.notes.length > 0 && <details className="exp-month"><summary className="small">どう見積もったか</summary><ul className="bk-checks small">{v.notes.map((t) => <li key={t}>{t}</li>)}</ul></details>}
    </div>
  );
}

/** 利益・税・手元のお金の表と、納める日。 */
function Totals({ v, sole }: { v: BkOutlookView; sole: boolean }) {
  const now = v.chosen ?? v.base!;
  const wide = v.left > 0;
  const before = (k: keyof BkOutlookTotals): number | null => (v.previous && k !== 'cash' ? v.previous[k] : null);
  return (
    <section className="card exp-form">
      <div className="table-scroll"><table className="table bk-table" aria-label={sole ? '今年の見込み' : '年度の見込み'}>
        <thead><tr><th></th>{v.chosen && <th className="num">何もしない</th>}<th className="num">{v.chosen ? '選んだものを入れると' : '見込み'}</th>{wide && <th className="num">低め 〜 高め</th>}{v.previous && <th className="num">{sole ? '前の年との差' : '前の年度との差'}</th>}</tr></thead>
        <tbody>{ROWS.map(([k, label]) => {
          const r = now[k];
          if (!r) return null;
          const p = before(k);
          return <tr key={k}><th scope="row">{sole && k === 'pretax' ? '事業の利益' : label}</th>{v.chosen && <td className="num muted">{yen(v.base![k]!.mid)}</td>}<td className="num"><strong>{yen(r.mid)}</strong></td>{wide && <td className="num small">{spanText(r)}</td>}{v.previous && <td className="num small">{p === null ? '—' : signed(r.mid - p)}</td>}</tr>;
        })}</tbody>
      </table></div>
      {v.dues.map((d) => <p key={d.label} className="small">{d.label}: {dayText(d.on)}までに {d.amount >= 0 ? `${yen(d.amount)}を納めます` : `${yen(-d.amount)}が戻る申告をします`}</p>)}
    </section>
  );
}

/** 会社が足す予定。言葉で書くと、AI が月と額に直し、会社が確かめてから入れる。 */
function Plans({ v, busy, save, onError }: { v: BkOutlookView; busy: boolean; save: (p: object) => Promise<boolean>; onError: (t: string) => void }) {
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState<BkPlanDraft[]>([]);
  const [reading, setReading] = useState(false);
  const { plans } = v.saved;
  const months = Array.from({ length: v.left }, (_, i) => bkShiftMonth(v.to, i + 1 - v.left));
  if (v.left === 0) return null;
  const read = async () => {
    setReading(true);
    try { setDrafts((await api.accounting.draftPlans(text)).plans); setText(''); } catch (e) { onError(describeError(e, '予定を読み取れませんでした')); } finally { setReading(false); }
  };
  const set = (i: number, p: Partial<BkPlanDraft>) => setDrafts(drafts.map((d, k) => (k === i ? { ...d, ...p } : d)));
  const pick = (value: string, label: string, on: (m: string) => void) => <label>{label}<select value={value} onChange={(e) => on(e.target.value)}>{[...new Set([...months, value])].sort().map((m) => <option key={m} value={m}>{monthText(m)}</option>)}</select></label>;
  return (
    <section className="exp-month"><h3>これからの予定</h3>
      {plans.length > 0 && <ul className="exp-list">{plans.map((p) => (
        <li key={p.id} className="exp-item"><div className="row wrap exp-bar exp-outside">
          <span className="exp-name">{p.label}</span><span className="muted small">{BK_PLAN_KINDS[p.kind]}　{monthText(p.from)}{p.to !== p.from && ` から ${monthText(p.to)}、毎月`}</span><span className="grow" /><span className="exp-amount">{yen(p.amount)}</span>
          <button className="link small" disabled={busy} aria-label={`${p.label}を削除`} onClick={() => void save({ plans: plans.filter((x) => x.id !== p.id) })}>削除</button>
        </div></li>
      ))}</ul>}
      {drafts.length === 0 && plans.length < BK_OUTLOOK_LIMITS.plans && (
        <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void read(); }}>
          <input className="grow" value={text} maxLength={BK_OUTLOOK_LIMITS.textChars} aria-label="これからの予定" placeholder="3 月に 35 万円のパソコンを 2 台買う" onChange={(e) => setText(e.target.value)} />
          <button className="btn small" disabled={busy || reading || !text.trim()}>{reading ? '読み取っています…' : '見込みに入れる'}</button>
          <button type="button" className="link small" onClick={() => setDrafts([{ kind: 'cost', label: '', from: months[0]!, to: months[0]!, amount: 0 }])}>欄で入れる</button>
        </form>
      )}
      {drafts.length > 0 && (
        <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void save({ plans: [...plans, ...drafts] }).then((ok) => { if (ok) setDrafts([]); }); }}>
          {drafts.map((d, i) => (
            <div key={i} className="exp-grid">
              <Pick label="種類" value={d.kind} options={BK_PLAN_KINDS} onChange={(k) => set(i, { kind: k as BkPlanKind })} />
              <label>名前<input value={d.label} maxLength={60} onChange={(e) => set(i, { label: e.target.value })} /></label>
              {pick(d.from, '始まり', (from) => set(i, { from, ...(d.to < from ? { to: from } : {}) }))}{pick(d.to, '終わり', (to) => set(i, { to, ...(to < d.from ? { from: to } : {}) }))}
              <Yen label={d.from === d.to ? '額（円）' : '毎月の額（円）'} value={d.amount} minus onChange={(amount) => set(i, { amount })} />
            </div>
          ))}
          <div className="row"><button className="btn small" disabled={busy || drafts.some((d) => d.amount === 0)}>この内容で入れる</button><button type="button" className="btn ghost small" onClick={() => setDrafts([])}>キャンセル</button></div>
        </form>
      )}
    </section>
  );
}

/** 使えるかの言葉。 */
export const MEASURE_STATE: Record<BkMeasure['state'], string> = { ok: '使えます', maybe: '使えるかもしれません', near: 'あと少しで届きます', no: '使えません' };

/** 特例の 1 つ。税と手元のお金を、必ず並べて出す。 */
function Measure({ m, v, busy, save }: { m: BkMeasure; v: BkOutlookView; busy: boolean; save: Save }) {
  const [amount, setAmount] = useState(m.amount ?? 0);
  const facts = v.saved.facts;
  const others = v.saved.chosen.filter((x) => x.id !== m.id);
  const choose = (p: { use: boolean; done?: boolean; amount?: number | null }) => save({ chosen: p.use ? [...others, { id: m.id, amount: p.amount ?? (m.input ? m.amount : null), done: p.done === true }] : others });
  const own = m.asks.filter((a) => a.key !== 'independent');
  const dirty = m.input && amount !== (m.amount ?? 0);
  const inReturn = m.id === 'wages' && m.done && !v.saved.chosen.some((x) => x.id === 'wages');
  return (
    <li className="exp-item"><div className="bk-detail exp-outside bk-measure">
      <div className="row wrap exp-bar"><strong>{m.title}</strong><span className="bk-tag">{BK_MEASURE_KINDS[m.kind]}</span><span className={`bk-state${m.state === 'ok' ? ' is-posted' : ''}`}>{m.done ? '行いました' : MEASURE_STATE[m.state]}</span><span className="grow" />{m.state !== 'no' && m.untilText && <span className="muted small">{m.untilText}</span>}</div>
      {m.state !== 'no' && m.tax !== null && m.cash !== null && (
        <dl className="bk-effect">
          <div><dt>{m.kind === 'next' ? '来年度の消費税' : '今年の税'}</dt><dd>{signed(m.tax)}</dd></div>
          <div><dt>{m.kind === 'next' ? '来年度の手元のお金' : '今年の手元のお金'}</dt><dd className={m.cash < 0 ? 'is-minus' : ''}>{signed(m.cash)}</dd></div>
        </dl>
      )}
      {m.gap && <p className="small">{m.gap}</p>}
      {m.later && m.state !== 'no' && <p className="small">後の年度: {m.later}</p>}
      {m.input && m.state !== 'no' && <div className="row wrap exp-bar"><Yen label="使う額（円）" value={amount} onChange={setAmount} /><button className="btn ghost small" disabled={busy || !dirty} onClick={() => save({ chosen: [...others, { id: m.id, amount: amount || null, done: false }] })}>この額で計算</button></div>}
      {own.length > 0 && <div className="exp-grid">{own.map((a) => <Ask key={a.key} a={a} facts={facts} busy={busy} save={(value) => save({ facts: { [a.key]: value } })} />)}</div>}
      <details open={m.state === 'no'}><summary className="small">条件と、計算のもと</summary><ul className="bk-checks small">{[...m.how, ...(m.state !== 'no' && m.filing ? [m.filing] : [])].map((t) => <li key={t}>{t}</li>)}</ul></details>
      {m.state !== 'no' && m.state !== 'near' && !inReturn && (
        <div className="row wrap">
          <label className="exp-check"><input type="checkbox" checked={m.chosen || m.done} disabled={busy || (m.input && !m.amount)} onChange={(e) => choose({ use: e.target.checked })} />使う</label>
          {(m.chosen || m.done) && m.kind !== 'cut' && <label className="exp-check"><input type="checkbox" checked={m.done} disabled={busy} onChange={(e) => choose({ use: true, done: e.target.checked })} />もう行って、帳簿に入っている</label>}
        </div>
      )}
    </div></li>
  );
}

/** 条件の質問の 1 つ。 */
export function Ask<K extends string>({ a, facts, busy, save }: { a: Omit<BkMeasureAsk, 'key'> & { key: K }; facts: { [P in K]?: unknown }; busy: boolean; save: (v: unknown) => void }) {
  const cur = facts[a.key];
  const [n, setN] = useState(typeof cur === 'number' ? cur : 0);
  if (a.type === 'yesno') return <Pick label={a.label} value={cur === undefined ? '' : String(cur)} options={{ true: a.words?.[0] ?? 'はい', false: a.words?.[1] ?? 'いいえ' }} blank="選んでください" onChange={(s) => { if (!busy) save(s === '' ? null : s === 'true'); }} />;
  if (a.type === 'rate') return <Pick label={a.label} value={cur === undefined ? '' : String(cur)} options={{ 90: '90%', 80: '80%', 70: '70%', 60: '60%', 50: '50%', 40: '40%' }} blank="選んでください" onChange={(s) => { if (!busy) save(s === '' ? null : Number(s)); }} />;
  if (a.type === 'day') return <Day label={a.label} value={typeof cur === 'string' ? cur : null} onChange={(s) => save(s || null)} />;
  return <div className="row exp-bar"><Yen label={`${a.label}（円）`} value={n} onChange={setN} /><button className="btn ghost small" disabled={busy || n === cur} onClick={() => save(n)}>保存</button></div>;
}
