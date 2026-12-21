/**
 * @file 個人事業の会計の「按分」の画面（仕様書 第61.7節）。事業と暮らしの両方に使う支払いの、事業に使う割合と根拠の一覧。
 *
 * 按分は秘書との会話で決めるのが基本で（根拠を聞いて割合を計算する）、ここは一覧と直し・やめるための場所。
 * 割合は、根拠の量（面積・距離・時間）を入れればサーバーが計算する。月の締めで、事業でない分が事業主貸に移る。
 */

import { useCallback, useEffect, useState } from 'react';
import { type BkShare } from '@m2office/shared';
import { api, describeError, type AccountingOverview } from './api.js';
import { AccountSelect } from './AccountingEntry.js';
import { ExpenseNoteText, today, type ExpenseNote } from './ExpenseForm.js';

type Row = BkShare & { accountName: string };
interface Draft { id?: string; accountId: string; party: string; label: string; business: string; total: string; businessPct: string; basis: string; fromYear: string }

const EXPENSE = new Set(['sga', 'cogs', 'other-expense']);

/** 按分の一覧と、足す・直す・やめる。 */
export function AccountingShares({ o, onChanged }: { o: AccountingOverview; onChanged: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const [d, setD] = useState<Draft | null>(null);
  const officer = o.roles.officer;
  const load = useCallback(() => api.accounting.shares().then((r) => setRows(r.shares)).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })), []);
  useEffect(() => { void load(); }, [load]);
  const accounts = o.accounts.filter((a) => a.active && EXPENSE.has(a.section));
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { setNote({ kind: 'ok', text: await fn() }); setD(null); } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); } finally { setBusy(false); void load(); onChanged(); }
  };
  const save = (x: Draft) => run(async () => {
    const r = await api.accounting.saveShare({
      ...(x.id ? { id: x.id } : {}), accountId: x.accountId, party: x.party, label: x.label, basis: x.basis, fromYear: x.fromYear ? Number(x.fromYear) : undefined,
      ...(x.business && x.total ? { business: Number(x.business), total: Number(x.total) } : { businessPct: x.businessPct === '' ? undefined : Number(x.businessPct) }),
    });
    return `「${r.share.label}」を事業 ${r.share.businessPct}% にしました。月の締めで、事業でない分を事業主貸に移します。`;
  });
  const year = today().slice(0, 4);
  const blank: Draft = { accountId: accounts[0]?.id ?? '', party: '', label: '', business: '', total: '', businessPct: '', basis: '', fromYear: year };
  return (
    <div className="exp-board">
      <ExpenseNoteText note={note} />
      <section className="exp-month">
        <h3>按分</h3>
        {rows && rows.length === 0 && <p className="muted small">まだありません。</p>}
        <ul className="exp-list">
          {(rows ?? []).map((r) => (
            <li key={r.id} className="exp-item"><div className="row wrap exp-bar">
              <span className="exp-name">{r.label}</span>
              <span className="muted small">{r.accountName}{r.party ? `（${r.party}）` : ''}・{r.fromYear} 年から</span>
              <span className="grow" />
              <span className="exp-amount">事業 {r.businessPct}%</span>
              {officer && <button className="link small" onClick={() => setD({ id: r.id, accountId: r.accountId, party: r.party, label: r.label, business: '', total: '', businessPct: String(r.businessPct), basis: r.basis, fromYear: String(r.fromYear) })}>直す</button>}
              {officer && <button className="link small" disabled={busy} onClick={() => void run(async () => { await api.accounting.deleteShare(r.id); return `「${r.label}」の按分をやめました。締めた月の按分は残ります。`; })}>やめる</button>}
            </div><p className="muted small">{r.basis}</p></li>
          ))}
        </ul>
        {officer && !d && <div className="row"><button className="btn ghost small" onClick={() => setD(blank)}>按分を足す</button></div>}
      </section>
      {officer && d && (
        <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void save(d); }}>
          <div className="exp-grid">
            <label>呼び方<input value={d.label} maxLength={80} placeholder="自宅の電気" onChange={(e) => setD({ ...d, label: e.target.value })} /></label>
            <label>科目<AccountSelect accounts={accounts} value={d.accountId} onChange={(id) => setD({ ...d, accountId: id })} /></label>
            <label>相手<input value={d.party} maxLength={80} onChange={(e) => setD({ ...d, party: e.target.value })} /></label>
            <label>事業に使う量<input inputMode="decimal" value={d.business} onChange={(e) => setD({ ...d, business: e.target.value })} /></label>
            <label>全体の量<input inputMode="decimal" value={d.total} onChange={(e) => setD({ ...d, total: e.target.value })} /></label>
            <label>事業の割合（%）<input inputMode="numeric" value={d.businessPct} disabled={!!(d.business && d.total)} onChange={(e) => setD({ ...d, businessPct: e.target.value })} /></label>
            <label>使い始める年<input inputMode="numeric" value={d.fromYear} maxLength={4} onChange={(e) => setD({ ...d, fromYear: e.target.value })} /></label>
            <label className="exp-wide">根拠<textarea value={d.basis} maxLength={1000} rows={2} placeholder="家 60 平方メートルのうち仕事部屋 12 平方メートル" onChange={(e) => setD({ ...d, basis: e.target.value })} /></label>
          </div>
          <div className="row">
            <button className="btn small" disabled={busy || !d.label.trim() || !d.basis.trim() || !d.accountId || (!(d.business && d.total) && d.businessPct === '')}>{busy ? '保存しています…' : '保存する'}</button>
            <button type="button" className="btn ghost small" onClick={() => setD(null)}>キャンセル</button>
          </div>
        </form>
      )}
    </div>
  );
}
