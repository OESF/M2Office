/**
 * @file 帳簿の仕訳 1 つの画面（仕様書 第58.6節）。中身・もとの明細と書類・操作の記録を見て、科目を直し、請求書や書類につなぐ。
 */

import { useEffect, useState } from 'react';
import { BK_DECIDED_LABELS, BK_LIMITS, BK_SECTIONS, BK_SECTION_LABELS, BK_SOURCE_LABELS, bkEntryNumber, type BkAccount, type BkEntry, type BkLine, type BkTaxDefault } from '@m2office/shared';
import { api, describeError, type AccountingEntryDetail } from './api.js';
import { EntryRental } from './AccountingRentals.js';
import { EntryUnit } from './AccountingUnits.js';
import { ExpenseNoteText, shortDay, yen, type ExpenseNote } from './ExpenseForm.js';

/** 月の書き方。 */
export const monthText = (m: string): string => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;

/** 仕訳の額（借方の合計）。 */
export const entryAmount = (e: BkEntry): number => e.lines.filter((l) => l.side === 'debit').reduce((n, l) => n + l.amount, 0);

/** 消費税の選び方。 */
export const TAX_CHOICES: [BkTaxDefault, string][] = [['standard', '標準の税率'], ['food', '食べ物・飲み物'], ['news', '新聞・8% のまま'], ['exempt', '非課税'], ['export', '輸出（免税）'], ['none', 'かからない']];

/** 科目を区分ごとに並べた選び口。 */
export function AccountSelect({ accounts, value, onChange, label = '科目' }: { accounts: BkAccount[]; value: string; onChange: (id: string) => void; label?: string }) {
  return (
    <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      <option value="">科目を選ぶ…</option>
      {BK_SECTIONS.map((s) => {
        const list = accounts.filter((a) => a.section === s && (a.active || a.id === value));
        return list.length > 0 && <optgroup key={s} label={BK_SECTION_LABELS[s]}>{list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</optgroup>;
      })}
    </select>
  );
}

const taxText = (l: BkLine): string => (l.tax.kind === 'none' ? '' : l.tax.kind === 'sales-exempt' ? '非課税' : l.tax.kind === 'sales-export' ? '輸出（免税）' : `${l.tax.rate}%（うち消費税 ${yen(l.taxAmount)}）${l.tax.kind === 'purchase' && l.tax.deduct < 100 ? `・控除 ${l.tax.deduct}%` : ''}${l.tax.kind === 'purchase' && !l.tax.verified ? '・登録番号は未確認' : ''}`);

/** 仕訳の一覧の 1 行。押すと中身が開く。 */
export function EntryItem({ entry, accounts, onChanged, actions, onTax }: { entry: BkEntry; accounts: BkAccount[]; onChanged: () => void; actions?: React.ReactNode; /** この支払いの税の扱いを聞く */ onTax?: () => void }) {
  const [open, setOpen] = useState(false);
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const side = (s: BkLine['side']) => [...new Set(entry.lines.filter((l) => l.side === s).map((l) => names.get(l.accountId) ?? ''))].join('・');
  return (
    <li className={`exp-item${!entry.reviewedAt && (entry.decided === 'ai' || entry.decided === 'near' || entry.decided === 'unknown') ? ' is-flagged' : ''}`}>
      <div className="exp-pickrow">
        <button className="exp-row" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="exp-day">{shortDay(entry.date)}</span>
          <span className="exp-what">
            <span className="exp-name">{[entry.party, entry.memo].filter((v, i, a) => v && a.indexOf(v) === i).join(' ') || BK_SOURCE_LABELS[entry.source]}</span>
            <span className="small muted">{side('debit')} ／ {side('credit')}{entry.reason && !entry.reviewedAt ? `・${entry.reason}` : ''}</span>
          </span>
          <span className="exp-amount">{yen(entryAmount(entry))}</span>
          <span className={`badge exp-status${entry.decided === 'unknown' ? ' exp-flagged' : ''}`}>{BK_DECIDED_LABELS[entry.decided]}</span>
        </button>
        {actions}
      </div>
      {open && onTax && <div className="row exp-detail"><button className="btn ghost small" onClick={onTax}>税の扱いを聞く</button></div>}
      {open && <EntryDetail id={entry.id} accounts={accounts} onChanged={onChanged} />}
    </li>
  );
}

/** 仕訳の中身と、直す欄。 */
export function EntryDetail({ id, accounts, onChanged }: { id: string; accounts: BkAccount[]; onChanged: () => void }) {
  const [d, setD] = useState<AccountingEntryDetail | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const [v, setV] = useState({ accountId: '', tax: '' as BkTaxDefault | '', qualified: '' as '' | 'yes' | 'no', party: '', remember: true });
  const [refs, setRefs] = useState<string[]>([]);
  const [fee, setFee] = useState(false);
  const load = () => api.accounting.entry(id).then((r) => { setD(r); setV((x) => ({ ...x, party: r.entry.party })); }).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') }));
  useEffect(() => { void load(); }, [id]);
  if (!d) return <div className="exp-detail"><ExpenseNoteText note={note} />{!note && <p className="muted">読み込み中…</p>}</div>;
  const { entry, rows } = d;
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const run = async (fn: () => Promise<unknown>, text: string) => {
    setBusy(true);
    try { await fn(); setNote({ kind: 'ok', text }); setRefs([]); await load(); onChanged(); } catch (e) { setNote({ kind: 'error', text: describeError(e, '直せませんでした') }); } finally { setBusy(false); }
  };
  const pick = (accountId: string) => setV({ ...v, accountId, tax: accounts.find((a) => a.id === accountId)?.tax ?? 'none' });
  const picked = d.open.filter((o) => refs.includes(o.ref)).reduce((n, o) => n + o.amount, 0);
  const gap = picked - (rows[0]?.amount ?? 0);
  const manual = ['manual', 'voucher', 'closing', 'repeat'].includes(entry.source);
  // 分からない入金は、請求書につなぐのがいちばん多い。先に開いて出す
  const unsure = entry.decided === 'unknown';
  const link = d.editable && d.open.length > 0 && (
      <details className="exp-rules" open={unsure}>
        <summary>請求書や書類につなぐ</summary>
        <ul className="bk-open">
          {d.open.map((o) => <li key={o.ref}><label className="exp-check"><input type="checkbox" checked={refs.includes(o.ref)} onChange={(e) => setRefs(e.target.checked ? [...refs, o.ref] : refs.filter((r) => r !== o.ref))} />{o.date} {o.party} <strong>{yen(Math.abs(o.amount))}</strong></label></li>)}
        </ul>
        {refs.length > 0 && gap !== 0 && <p className="small exp-warn">明細の額と {yen(Math.abs(gap))} 違います。</p>}
        {refs.length > 0 && gap > 0 && gap <= 2000 && rows[0]!.amount > 0 && <label className="exp-check"><input type="checkbox" checked={fee} onChange={(e) => setFee(e.target.checked)} />足りない {yen(gap)} は、引かれた振込の手数料</label>}
        <div className="row"><button className="btn small" disabled={busy || refs.length === 0} onClick={() => void run(() => api.accounting.updateEntry(id, { refs, fee }), 'つなぎました。')}>つなぐ</button></div>
      </details>
    );
  return (
    <div className="exp-detail bk-detail">
      <div className="table-scroll"><table className="table bk-lines">
        <thead><tr><th>借方</th><th>貸方</th><th className="num">額</th><th>消費税</th></tr></thead>
        <tbody>{entry.lines.map((l, n) => <tr key={n}><td>{l.side === 'debit' ? names.get(l.accountId) : ''}</td><td>{l.side === 'credit' ? names.get(l.accountId) : ''}</td><td className="num">{yen(l.amount)}</td><td className="small">{taxText(l)}</td></tr>)}</tbody>
      </table></div>
      <p className="small muted">{bkEntryNumber(entry.no)}・{BK_SOURCE_LABELS[entry.source]}{entry.reason ? `・${entry.reason}` : ''}</p>
      {rows.map((r) => <p key={r.id} className="small">明細: {r.date} {r.description} {r.amount > 0 ? '入金' : '出金'} {yen(Math.abs(r.amount))}</p>)}
      {d.voucher && <p className="small"><a href={`/v1/accounting/vouchers/${encodeURIComponent(d.voucher.id)}`} target="_blank" rel="noreferrer">書類を開く</a>{d.voucher.invoiceNumber ? `（登録番号 ${d.voucher.invoiceNumber}）` : ''}</p>}
      <ExpenseNoteText note={note} />
      {d.near.length > 0 && (
        <div className="bk-near">
          <p className="small">同じ額の明細があります。同じ支払いなら、つないでください。</p>
          {d.near.map((n) => <div key={n.id} className="row wrap exp-bar"><span className="small">{n.date} {n.memo}</span><button className="btn ghost small" disabled={busy} onClick={() => void run(() => api.accounting.attach(entry.voucherId!, n.id), 'つなぎました。')}>この明細とつなぐ</button></div>)}
        </div>
      )}
      {unsure && link}
      {d.editable && entry.source !== 'opening' && entry.source !== 'payroll' && (
        <form className="exp-form bk-edit" onSubmit={(e) => { e.preventDefault(); void run(() => api.accounting.updateEntry(id, { accountId: v.accountId, tax: v.tax || 'none', party: v.party, remember: v.remember, ...(v.qualified ? { qualified: v.qualified === 'yes' } : {}) }), '直しました。'); }}>
          <div className="exp-grid">
            <label>科目を替える<AccountSelect accounts={accounts} value={v.accountId} onChange={pick} /></label>
            <label>消費税<select value={v.tax} onChange={(e) => setV({ ...v, tax: e.target.value as BkTaxDefault })}><option value="">—</option>{TAX_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>相手の登録番号<select value={v.qualified} onChange={(e) => setV({ ...v, qualified: e.target.value as '' | 'yes' | 'no' })}><option value="">分からない</option><option value="yes">ある</option><option value="no">無い</option></select></label>
            <label>相手<input value={v.party} maxLength={BK_LIMITS.partyChars} onChange={(e) => setV({ ...v, party: e.target.value })} /></label>
          </div>
          {entry.source === 'bank' && <label className="exp-check"><input type="checkbox" checked={v.remember} onChange={(e) => setV({ ...v, remember: e.target.checked })} />次から同じ相手に使う</label>}
          <div className="row"><button className="btn small" disabled={busy || !v.accountId}>直す</button>{manual && <button type="button" className="btn ghost small" disabled={busy} onClick={() => void run(() => api.accounting.voidEntry(id), '取り消しました。')}>仕訳を取り消す</button>}</div>
        </form>
      )}
      {!unsure && link}
      {d.rental && <EntryRental key={`${d.rental.text}|${d.rental.by}`} d={d} onSaved={(text) => { setNote({ kind: 'ok', text }); void load(); onChanged(); }} />}
      {d.units && <EntryUnit key={`${d.units.text}|${d.units.by}`} d={d} accounts={accounts} onSaved={(text) => { setNote({ kind: 'ok', text }); void load(); onChanged(); }} />}
      <details className="exp-history"><summary>操作の記録</summary><ul>{d.events.map((e, n) => <li key={n}>{new Date(e.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' })} {e.by} {e.label}</li>)}</ul></details>
    </div>
  );
}
