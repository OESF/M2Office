/**
 * @file 会計の「部門」の画面の部品（仕様書 第58.31.6節）。部門ごとの損益・仕訳に付ける欄・設定。部門を決めていない会社では、設定の 1 行のほかは何も出さない。
 *
 * 額はサーバーが計算したものをそのまま出す。部門の決まっていない分は「共通」に見せ、割り振らない。
 */

import { Fragment, useCallback, useEffect, useState } from 'react';
import { BK_COMMON_NAME, BK_SECTION_LABELS, BK_UNIT_LIMITS, bkFiscalYear, bkIsBalance, type BkAccount, type BkEntry, type BkUnit, type BkUnitResult, type BkUnitRule } from '@m2office/shared';
import { api, describeError, type AccountingEntryDetail, type AccountingOverview } from './api.js';
import { EntryItem, monthText } from './AccountingEntry.js';
import { ExpenseNoteText, yen, type ExpenseNote } from './ExpenseForm.js';

const num = (n: number): string => (n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
/** 実行の様子と知らせ。 */
function useWork() {
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fail: string, fn: () => Promise<string | void>) => {
    setBusy(true); setNote(null);
    try { const t = await fn(); if (t) setNote({ kind: 'ok', text: t }); } catch (e) { setNote({ kind: 'error', text: describeError(e, fail) }); } finally { setBusy(false); }
  };
  return { note, setNote, busy, run };
}

/** 部門を選ぶ欄。空は「共通」。 */
export function UnitSelect({ units, value, onChange, label = '部門', none = BK_COMMON_NAME }: { units: Pick<BkUnit, 'id' | 'name'>[]; value: string; onChange: (id: string) => void; label?: string; /** 選んでいないときの言葉 */ none?: string }) {
  return <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}><option value="">{none}</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>;
}

/** 帳簿の「部門」。部門ごとの損益と、部門の決まっていない仕訳。 */
export function UnitBooks({ o, month, changeKey, onChanged }: { o: AccountingOverview; month: string; changeKey: string; onChanged: () => void }) {
  const [whole, setWhole] = useState(true);
  const [r, setR] = useState<BkUnitResult | null>(null);
  const [loose, setLoose] = useState<BkEntry[] | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const from = whole ? bkFiscalYear(month, o.fiscalStartMonth).from : month;
  const load = useCallback(async () => { setR((await api.accounting.unitResult(from, month)).result); setError(''); }, [from, month]);
  useEffect(() => { load().catch((e) => { setR(null); setError(describeError(e, '読めませんでした')); }); }, [load, changeKey]);
  useEffect(() => { if (open) api.accounting.unitLoose(from, month).then((x) => setLoose(x.entries)).catch((e) => setError(describeError(e, '読めませんでした'))); }, [open, from, month, changeKey]);
  if (error) return <p className="error">{error}</p>;
  if (!r) return <p className="muted">読み込み中…</p>;
  const line = (label: string, list: number[], total: number, strong = false) => <tr className={strong ? 'is-strong' : ''}><th scope="row">{label}</th>{list.map((n, k) => <td key={k} className="num">{num(n)}</td>)}<td className="num">{num(total)}</td></tr>;
  return (
    <>
      <div className="row wrap exp-bar">
        <span className="muted small">{monthText(r.from)}{r.from === r.to ? '' : ` から ${monthText(r.to)}`}{r.closed ? '' : '（締める前の月を含みます）'}。単位は円</span>
        <span className="grow" />
        <label className="exp-check small"><input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} />年度の始めから</label>
      </div>
      <div className="table-scroll"><table className="table bk-table" aria-label="部門ごとの損益">
        <thead><tr><th />{r.units.map((u) => <th key={u.id} className="num">{u.name}</th>)}<th className="num">会社</th></tr></thead>
        <tbody>
          {line('売上', r.sales, r.total.sales, true)}{line('費用', r.costs, r.total.costs)}{line('利益', r.profit, r.total.profit, true)}
          {r.rows.map((x, n) => (
            <Fragment key={x.accountId}>
              {(n === 0 || r.rows[n - 1]!.section !== x.section) && <tr className="is-section"><th colSpan={r.units.length + 2}>{BK_SECTION_LABELS[x.section]}</th></tr>}
              {line(x.name, x.amounts, x.total)}
            </Fragment>
          ))}
        </tbody>
      </table></div>
      {o.roles.officer && r.loose > 0 && (
        <details className="exp-rules" onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>部門の決まっていない仕訳（{r.loose}）</summary>
          <ul className="exp-list">{(loose ?? []).map((e) => <EntryItem key={e.id} entry={e} accounts={o.accounts} onChanged={onChanged} />)}</ul>
        </details>
      )}
    </>
  );
}

const SPLIT = 'split', ROWS = 'rows';

/** 仕訳の中身に出す、部門の欄。全体に 1 つ・割合で分ける・行ごとに選ぶ、のどれか。締めた月の仕訳でも付けられる。 */
export function EntryUnit({ d, accounts, onSaved }: { d: AccountingEntryDetail; accounts: BkAccount[]; onSaved: (text: string) => void }) {
  const u = d.units!;
  const { entry } = d;
  const known = new Set(u.units.map((x) => x.id));
  const one = u.mark && !u.mark.rows && u.mark.shares.length <= 1 ? u.mark.shares[0]?.unit ?? '' : '';
  const [way, setWay] = useState<string>(u.mark?.rows ? ROWS : (u.mark?.shares.length ?? 0) > 1 ? SPLIT : known.has(one) ? one : '');
  const [weights, setWeights] = useState<Record<string, string>>(() => Object.fromEntries((u.mark?.shares ?? []).map((s) => [s.unit, String(s.weight)])));
  const [rows, setRows] = useState<string[]>(u.mark?.rows ?? entry.lines.map(() => ''));
  const [remember, setRemember] = useState(true);
  const { note, busy, run } = useWork();
  const result = new Set(accounts.filter((a) => !bkIsBalance(a.section)).map((a) => a.id));
  const lines = entry.lines.map((l, n) => ({ l, n })).filter((x) => result.has(x.l.accountId));
  const all = [...u.units, { id: '', name: BK_COMMON_NAME }];
  const shares = all.flatMap((x) => { const w = Number((weights[x.id] ?? '').normalize('NFKC')); return w > 0 ? [{ unit: x.id, weight: w }] : []; });
  const save = () => run('部門を付けられませんでした', async () => {
    const r = await api.accounting.markUnit(entry.id, way === ROWS ? { rows } : { shares: way === SPLIT ? shares : way ? [{ unit: way, weight: 1 }] : [], remember: remember && u.rule });
    onSaved(`部門を「${r.text}」にしました。${r.more > 0 ? `ほかの ${r.more} 件にも付けました。` : ''}`);
  });
  return (
    <form className="exp-form bk-unit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="row wrap exp-bar">
        <label>部門
          <select value={way} onChange={(e) => setWay(e.target.value)}>
            <option value="">{BK_COMMON_NAME}</option>{u.units.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            <option value={SPLIT}>割合で分ける…</option>{lines.length > 1 && <option value={ROWS}>行ごとに選ぶ…</option>}
          </select>
        </label>
        <span className="muted small">いまは {u.text}{u.by && `（${u.by}）`}</span>
      </div>
      {way === SPLIT && <div className="exp-grid">{all.map((x) => <label key={x.id}>{x.name}<input inputMode="decimal" value={weights[x.id] ?? ''} placeholder="0" aria-label={`${x.name}の割合`} onChange={(e) => setWeights({ ...weights, [x.id]: e.target.value })} /></label>)}</div>}
      {way === ROWS && <ul className="bk-checks">{lines.map(({ l, n }) => <li key={n}>{accounts.find((a) => a.id === l.accountId)?.name} {yen(l.amount)} <UnitSelect units={u.units} value={rows[n] ?? ''} label={`${n + 1} 行目の部門`} onChange={(id) => setRows(rows.map((x, k) => (k === n ? id : x)))} /></li>)}</ul>}
      {way !== ROWS && u.rule && <label className="exp-check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />次から同じ相手に使う</label>}
      <ExpenseNoteText note={note} />
      <div className="row"><button className="btn ghost small" disabled={busy || (way === SPLIT && shares.length === 0)}>部門を付ける</button></div>
    </form>
  );
}

/** 設定の「部門」。部門を足すまでは、閉じた 1 行だけ。 */
export function UnitSettings({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const [v, setV] = useState<{ units: BkUnit[]; rules: (BkUnitRule & { text: string })[]; departments: string[] } | null>(null);
  const [name, setName] = useState('');
  const [asking, setAsking] = useState('');
  const { note, setNote, busy, run } = useWork();
  const load = useCallback(async () => setV(await api.accounting.units()), []);
  const has = o.units.length > 0;
  useEffect(() => { if (has) load().catch((e) => setNote({ kind: 'error', text: describeError(e, '部門を読めませんでした') })); }, [has, load, setNote]);
  const after = async (marked = 0) => { await load(); onSaved(); return marked > 0 ? `仕訳 ${marked} 件に部門を付けました。` : undefined; };
  const edit = (u: BkUnit, p: Partial<BkUnit>) => run('保存できませんでした', async () => after((await api.accounting.saveUnit({ id: u.id, ...p })).marked));
  const taken = new Set((v?.units ?? []).filter((u) => u.active).flatMap((u) => [u.name, ...u.departments]));
  const used = new Set((v?.units ?? []).filter((u) => u.active).flatMap((u) => u.bankIds));
  const chips = (u: BkUnit, label: string, list: { id: string; name: string }[], free: { id: string; name: string }[], put: (ids: string[]) => void) => (list.length > 0 || free.length > 0) && (
    <div className="rcp-hosts row wrap"><span className="muted small">{label}</span>
      {list.map((x) => <span key={x.id} className="chip">{x.name}<button type="button" className="link" disabled={busy} aria-label={`${x.name}を外す`} onClick={() => put(list.filter((y) => y.id !== x.id).map((y) => y.id))}>×</button></span>)}
      {free.length > 0 && <select value="" disabled={busy} aria-label={`${u.name}の${label}を足す`} onChange={(e) => e.target.value && put([...list.map((x) => x.id), e.target.value])}><option value="">足す…</option>{free.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
    </div>
  );
  const body = (
    <>
      {has && (
        <ul className="exp-list">{(v?.units ?? []).filter((u) => u.active).map((u) => (
          <li key={u.id} className="exp-item"><div className="exp-outside bk-unit-row">
            <div className="row wrap exp-bar"><span className="exp-name">{u.name}</span><span className="grow" />
              {asking === u.id
                ? <><button className="btn danger small" disabled={busy} onClick={() => void run('やめられませんでした', async () => { await api.accounting.stopUnit(u.id); setAsking(''); return after(); })}>やめる</button><button className="btn ghost small" onClick={() => setAsking('')}>キャンセル</button></>
                : <button className="link small" aria-label={`${u.name}をやめる`} onClick={() => setAsking(u.id)}>やめる</button>}
            </div>
            {chips(u, '所属', u.departments.map((d) => ({ id: d, name: d })), (v?.departments ?? []).filter((d) => !taken.has(d)).map((d) => ({ id: d, name: d })), (departments) => void edit(u, { departments }))}
            {chips(u, '口座', o.banks.filter((b) => u.bankIds.includes(b.id)), o.banks.filter((b) => !used.has(b.id)), (bankIds) => void edit(u, { bankIds }))}
          </div></li>
        ))}</ul>
      )}
      <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void run('足せませんでした', async () => { const r = await api.accounting.addUnit(name.trim()); setName(''); return after(r.marked); }); }}>
        <input value={name} maxLength={BK_UNIT_LIMITS.nameChars} placeholder="駅前店" aria-label="部門の名前" onChange={(e) => setName(e.target.value)} />
        <button className="btn ghost small" disabled={busy || !name.trim()}>足す</button>
      </form>
      <ExpenseNoteText note={note} />
      {has && (v?.rules.length ?? 0) > 0 && <details className="exp-rules"><summary>部門の分け方の覚え（{v!.rules.length}）</summary><ul className="bk-checks small">{v!.rules.map((r) => <li key={r.key}>{r.name} → {r.text} <button className="link small" disabled={busy} aria-label={`${r.name}の分け方を削除`} onClick={() => void run('削除できませんでした', async () => { await api.accounting.forgetUnit(r.key); return after(); })}>削除</button></li>)}</ul></details>}
    </>
  );
  return has ? <section className="card exp-form"><h3>部門</h3>{body}</section> : <details className="exp-rules"><summary>部門ごとに分ける</summary>{body}</details>;
}
