/**
 * @file 個人事業会計の「決算書」（仕様書 第61.10節）。帳簿から作った青色申告決算書か収支内訳書の欄を、様式の番号と一緒に見る画面。
 *
 * 決算書は保存せず、開くたびに帳簿から計算する。ここで残すのは、e-Tax で送るか・優良な電子帳簿か・特殊事情だけ。
 * 欄の値は CSV に書き出し、確定申告書等作成コーナーや会計の書類に写す。M2Office はどこにも送らない。
 */

import { useCallback, useEffect, useState } from 'react';
import { BK_RETURN_FORMATS, BK_SOLE_LIMITS, type BkSoleAnswers, type BkSolePage, type BkSoleStatementView, type BkSoleTable } from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { api, describeError, type AccountingOverview } from './api.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

const num = (n: number) => n.toLocaleString('ja-JP');

/** 決算書の画面（経理の担当だけ）。 */
export function AccountingSoleStatement({ o, changeKey, onTab }: { o: AccountingOverview; changeKey: string; onTab: (t: AccountingTab) => void }) {
  const [v, setV] = useState<BkSoleStatementView | null>(null);
  const [year, setYear] = useState<number | undefined>();
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState('');
  const load = useCallback((y?: number) => api.accounting.soleStatement(y).then((r) => { setV(r.statement); setYear(r.statement.year); }).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })), []);
  useEffect(() => { void load(year); }, [load, year, changeKey, o.open]);
  if (!v) return <><ExpenseNoteText note={note} />{!note && <p className="muted">読み込み中…</p>}</>;
  const save = async (patch: Partial<BkSoleAnswers>) => {
    setBusy(true);
    try { setV((await api.accounting.answerSole(v.year, patch)).statement); setNote(null); } catch (e) { setNote({ kind: 'error', text: describeError(e, '保存できませんでした') }); } finally { setBusy(false); }
  };
  const write = async (format: 'csv' | 'pdf') => {
    setBusy(true);
    try { const { name } = await api.accounting.soleFile(v.year, format); setNote({ kind: 'ok', text: `「${name}」を作りました。` }); } catch (e) { setNote({ kind: 'error', text: describeError(e, '作れませんでした') }); } finally { setBusy(false); }
  };
  const first = Number((o.settings.startMonth ?? today()).slice(0, 4));
  const years = Array.from({ length: Math.max(1, Number(today().slice(0, 4)) - first + 1) }, (_, k) => first + k).reverse();
  const rent = v.property;
  // 事業と不動産の両方がある人は、事業の次に不動産用のページを続ける
  const pages = [...v.pages.map((p) => ({ key: `b${p.no}`, label: rent ? `事業 ${p.no}` : `${p.no} ページ`, p })), ...(rent?.pages ?? []).map((p) => ({ key: `r${p.no}`, label: `不動産 ${p.no}`, p }))];
  const shown = pages.find((x) => x.key === page) ?? pages[0];
  const notes = [...v.notes, ...(rent?.notes ?? [])];
  const blue = v.filing === 'blue';
  return (
    <div className="exp-review bk-closing">
      <div className="row wrap exp-bar">
        <label>年<select value={v.year} onChange={(e) => { setPage(''); setYear(Number(e.target.value)); }}>{years.map((y) => <option key={y} value={y}>{y} 年</option>)}</select></label>
        <span className="exp-name">{v.title}</span>
        <span className="muted small">{v.ready ? '' : '下書き'}</span>
        <span className="grow" />
        <button className="btn ghost small" disabled={busy} onClick={() => void write('pdf')}>{BK_RETURN_FORMATS.pdf}</button>
        <button className="btn ghost small" disabled={busy} onClick={() => void write('csv')}>CSV に書き出す</button>
      </div>
      <ExpenseNoteText note={note} />
      {v.left.length > 0 && (
        <section className="card exp-form">
          <ul className="bk-checks" aria-label="残っていること">{v.left.map((x) => <li key={x} className="is-warn">{x}</li>)}</ul>
          <div className="row wrap">
            {v.left.some((x) => x.startsWith('決算')) && <button className="btn ghost small" onClick={() => onTab('closing')}>決算を開く</button>}
            {v.left.some((x) => x.includes('締めて')) && <button className="btn ghost small" onClick={() => onTab('close')}>月の締めを開く</button>}
          </div>
        </section>
      )}
      <section className="card exp-form">
        {v.business && <h3>{rent ? '事業の' : ''}所得金額 {yen(v.income)}</h3>}
        {rent && <h3>不動産の所得金額 {yen(rent.income)}{rent.declared !== rent.income && <span className="muted small">（申告書に書く額 {yen(rent.declared)}）</span>}</h3>}
        {rent && <p className="small muted">{rent.scale.why}</p>}
        {blue && <p className="small">青色申告特別控除 {yen(v.deduction.amount + (rent?.deduction ?? 0))}　<span className="muted">{v.deduction.why}</span></p>}
        {blue && (
          <>
            <label className="exp-check"><input type="checkbox" checked={v.answers.etax} disabled={busy} onChange={(e) => void save({ etax: e.target.checked })} />確定申告を e-Tax で送る</label>
            <label className="exp-check"><input type="checkbox" checked={v.answers.goodBooks} disabled={busy} onChange={(e) => void save({ goodBooks: e.target.checked })} />{v.year >= 2027 ? '優良な電子帳簿か、デジタルシームレス保存の届出を出してある' : '優良な電子帳簿の届出を出してある'}</label>
          </>
        )}
        <Notes value={v.answers.notes} busy={busy} onSave={(notes) => void save({ notes })} />
      </section>
      {rent && rent.lacks.length > 0 && <ul className="bk-checks" aria-label="不動産で入れること">{rent.lacks.map((n) => <li key={n} className="is-warn">{n}</li>)}</ul>}
      {notes.length > 0 && <ul className="bk-checks" aria-label="確かめること">{notes.map((n) => <li key={n} className="is-warn">{n}</li>)}</ul>}
      <div className="segmented" role="group" aria-label="ページ">{pages.map((x) => <button key={x.key} className={shown?.key === x.key ? 'on' : ''} aria-pressed={shown?.key === x.key} onClick={() => setPage(x.key)}>{x.label}</button>)}</div>
      {shown && <Page p={shown.p} />}
    </div>
  );
}

/** 本年中における特殊事情。欄を離れたときに残す。 */
function Notes({ value, busy, onSave }: { value: string; busy: boolean; onSave: (s: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <label className="exp-wide bk-notes">本年中における特殊事情<textarea rows={2} maxLength={BK_SOLE_LIMITS.notesChars} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} onBlur={() => { if (text !== value) onSave(text); }} /></label>;
}

/** 1 ページ分の欄と表。 */
function Page({ p }: { p: BkSolePage }) {
  return (
    <section className="exp-month">
      <h3>{p.title}</h3>
      {p.fields.length > 0 && (
        <div className="table-scroll"><table className="table bk-table" aria-label={p.title}>
          <thead><tr><th>欄</th><th>項目</th><th className="num">金額</th></tr></thead>
          <tbody>{p.fields.map((f) => <tr key={f.no} title={f.from.join('・')}><td>{f.no}</td><th scope="row">{f.label}</th><td className="num">{num(f.amount)}</td></tr>)}</tbody>
        </table></div>
      )}
      {p.tables.map((t) => <Table key={t.id} t={t} />)}
    </section>
  );
}

/** 決算書の表 1 つ。 */
function Table({ t }: { t: BkSoleTable }) {
  const cell = (row: Record<string, string | number | null>, k: string, money?: boolean) => { const x = row[k]; return x === null || x === undefined ? '' : money && typeof x === 'number' ? num(x) : String(x); };
  return (
    <div className="table-scroll"><table className="table bk-table" aria-label={t.title}>
      <caption className="small">{t.title}</caption>
      <thead><tr>{t.columns.map((c) => <th key={c.key} className={c.money ? 'num' : ''}>{c.label}</th>)}</tr></thead>
      <tbody>
        {t.rows.length === 0 && <tr><td colSpan={t.columns.length} className="muted small">ありません</td></tr>}
        {t.rows.map((r, n) => <tr key={n}>{t.columns.map((c) => <td key={c.key} className={c.money ? 'num' : String(r[c.key] ?? '').length <= 8 ? 'bk-nowrap' : ''}>{cell(r, c.key, c.money)}</td>)}</tr>)}
        {t.total && <tr className="bk-total">{t.columns.map((c, n) => <td key={c.key} className={c.money ? 'num' : ''}>{n === 0 && !t.total![c.key] ? '計' : cell(t.total!, c.key, c.money)}</td>)}</tr>}
      </tbody>
    </table></div>
  );
}
