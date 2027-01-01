/**
 * @file 伝票入力の画面（仕様書 第58.6.2節）。入金伝票・出金伝票・振替伝票を、借方と貸方の表で続けて入れる。言葉から下書きも作れる。
 *
 * 下書きは欄に入るだけで、人が「入れる」を押すまで帳簿には入らない。借方と貸方が合わないと入れられない（サーバーでも確かめる）。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { BK_LIMITS, bkEntryNumber, bkFiscalYear, type BkEntry, type BkTaxDefault } from '@m2office/shared';
import { api, describeError, type AccountingOverview } from './api.js';
import { AccountSelect, EntryItem, monthText, TAX_CHOICES } from './AccountingEntry.js';
import { Repeats } from './AccountingParties.js';
import { UnitSelect } from './AccountingUnits.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

type Kind = 'in' | 'out' | 'transfer' | 'closing';
type Side = 'debit' | 'credit';
interface Cell { accountId: string; amount: string; tax: BkTaxDefault }
interface Row { debit: Cell; credit: Cell; /** 部門（どの行も空なら、覚えから決める） */ unit: string }

const KINDS: [Kind, string][] = [['out', '出金伝票'], ['in', '入金伝票'], ['transfer', '振替伝票'], ['closing', '決算の仕訳']];
const cell = (): Cell => ({ accountId: '', amount: '', tax: 'none' });
const row = (): Row => ({ debit: cell(), credit: cell(), unit: '' });
const blank = (): Row[] => [row(), row(), row()];
const amountOf = (s: string): number => { const t = s.normalize('NFKC').replace(/[,\s円]/g, ''); return /^\d+$/.test(t) ? Number(t) : 0; };
/** 額が読めない欄か（空は読める）。 */
const bad = (s: string): boolean => s.trim() !== '' && amountOf(s) === 0;

/** 伝票を続けて入れる画面。 */
export function AccountingSlip({ o, changeKey, start = '', onChanged }: { o: AccountingOverview; changeKey: string; /** 税の質問の答えから来た、下書きの言葉 */ start?: string; onChanged: () => void }) {
  const [kind, setKind] = useState<Kind>('transfer');
  const [head, setHead] = useState({ date: today(), party: '', memo: '' });
  const [rows, setRows] = useState<Row[]>(blank);
  const [words, setWords] = useState(start);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState<ExpenseNote>(null);
  const [recent, setRecent] = useState<BkEntry[]>([]);
  const first = useRef<HTMLInputElement>(null);
  const load = useCallback(() => Promise.all((['manual', 'closing'] as const).map((source) => api.accounting.entries({ source })))
    .then((l) => setRecent(l.flatMap((r) => r.entries).sort((a, b) => b.no - a.no).slice(0, 20))).catch(() => undefined), []);
  useEffect(() => { void load(); }, [load, changeKey]);

  const cash = o.accounts.find((a) => a.role === 'cash')?.id ?? 'cash';
  // 入金伝票は借方が、出金伝票は貸方が、いつも現金になる
  const fixed: Side | null = kind === 'in' ? 'debit' : kind === 'out' ? 'credit' : null;
  const sides: Side[] = fixed === 'debit' ? ['credit'] : fixed === 'credit' ? ['debit'] : ['debit', 'credit'];
  const sum = (s: Side) => rows.reduce((n, r) => n + amountOf(r[s].amount), 0);
  const total = { debit: fixed === 'debit' ? sum('credit') : sum('debit'), credit: fixed === 'credit' ? sum('debit') : sum('credit') };
  const gap = total.debit - total.credit;
  const filled = sides.every((s) => rows.some((r) => r[s].accountId && amountOf(r[s].amount) > 0));
  const broken = rows.some((r) => sides.some((s) => bad(r[s].amount) || (amountOf(r[s].amount) > 0) !== !!r[s].accountId));
  const set = (n: number, s: Side, p: Partial<Cell>) => setRows(rows.map((r, k) => (k === n ? { ...r, [s]: { ...r[s], ...p } } : r)));
  // 片方の科目を選んだとき、足りない額を入れておく（もう片方の合計と合わせる）
  const pick = (n: number, s: Side, accountId: string) => {
    const a = o.accounts.find((x) => x.id === accountId);
    const lack = s === 'debit' ? total.credit - total.debit : total.debit - total.credit;
    set(n, s, { accountId, tax: kind === 'closing' ? 'none' : a?.tax ?? 'none', ...(!fixed && !rows[n]![s].amount && lack > 0 ? { amount: String(lack) } : {}) });
  };
  const choose = (k: Kind) => { setKind(k); setRows(blank()); setNote(null); };
  const fill = (lines: { side: Side; accountId: string; amount: number; tax: BkTaxDefault }[]) => {
    const of = (s: Side) => lines.filter((l) => l.side === s).map((l) => ({ accountId: l.accountId, amount: String(l.amount), tax: l.tax }));
    const [d, c] = [of('debit'), of('credit')];
    setRows(Array.from({ length: Math.max(3, d.length, c.length) }, (_, n) => ({ debit: d[n] ?? cell(), credit: c[n] ?? cell(), unit: '' })));
  };
  const draft = async () => {
    setBusy('draft'); setNote(null);
    try {
      const { draft: d } = await api.accounting.draftSlip(words);
      setKind('transfer'); setHead((h) => ({ date: d.date ?? h.date, party: d.party, memo: d.memo })); fill(d.lines);
      setNote({ kind: d.note ? 'error' : 'ok', text: `下書きを欄に入れました。見て、よければ「入れる」を押してください。${d.note ? `${d.note}。` : ''}` });
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '下書きを作れませんでした') }); } finally { setBusy(''); }
  };
  const save = async () => {
    setBusy('save');
    try {
      const lines = rows.flatMap((r) => sides.filter((s) => r[s].accountId && amountOf(r[s].amount) > 0).map((s) => ({ side: s, accountId: r[s].accountId, amount: amountOf(r[s].amount), tax: r[s].tax })));
      // 部門は行と同じ並びで渡す。1 つも選んでいなければ渡さず、覚えから決めてもらう
      const units = rows.flatMap((r) => sides.filter((s) => r[s].accountId && amountOf(r[s].amount) > 0).map(() => r.unit));
      const money = fixed ? [{ side: fixed, accountId: cash, amount: total[fixed], tax: 'none' as BkTaxDefault }] : [];
      const { entry } = await api.accounting.addEntry({ ...head, adjusting: kind === 'closing', ...(units.some(Boolean) ? { units: fixed === 'debit' ? ['', ...units] : fixed ? [...units, ''] : units } : {}), lines: fixed === 'debit' ? [...money, ...lines] : [...lines, ...money] });
      setNote({ kind: 'ok', text: `伝票 ${bkEntryNumber(entry.no)}（${entry.date}・${yen(total.debit)}）を入れました。` });
      // 続けて入れられるよう、日付と種類は残す
      setRows(blank()); setHead((h) => ({ ...h, party: '', memo: '' })); setWords(''); first.current?.focus();
      void load(); onChanged();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '入れられませんでした') }); } finally { setBusy(''); }
  };
  const copy = (e: BkEntry) => {
    setKind(e.adjusting ? 'closing' : 'transfer'); setHead((h) => ({ ...h, party: e.party, memo: e.memo }));
    const taxOf = (l: BkEntry['lines'][number]): BkTaxDefault => (l.tax.kind === 'none' ? 'none' : l.tax.kind === 'sales-exempt' ? 'exempt' : l.tax.kind === 'sales-export' ? 'export' : l.tax.rate === 10 ? 'standard' : o.accounts.find((a) => a.id === l.accountId)?.tax === 'news' ? 'news' : 'food');
    fill(e.lines.map((l) => ({ side: l.side, accountId: l.accountId, amount: l.amount, tax: taxOf(l) })));
    setNote({ kind: 'ok', text: `伝票 ${bkEntryNumber(e.no)} をコピーしました。日付と額を確かめてください。` }); first.current?.focus();
  };
  const year = bkFiscalYear(head.date.slice(0, 7) || today().slice(0, 7), o.fiscalStartMonth);
  return (
    <div className="exp-review">
      {o.aiReady && (
        <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void draft(); }}>
          <input type="search" value={words} maxLength={1000} placeholder="昨日、切手を 1,680 円、現金で買った" aria-label="取引を言葉で書く" onChange={(e) => setWords(e.target.value)} />
          <button className="btn ghost" disabled={!!busy || !words.trim()}>{busy === 'draft' ? '作っています…' : '伝票にする'}</button>
        </form>
      )}
      <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="row wrap exp-bar">{KINDS.map(([k, l]) => <button key={k} type="button" className={kind === k ? 'btn small' : 'btn ghost small'} aria-pressed={kind === k} onClick={() => choose(k)}>{l}</button>)}</div>
        <div className="exp-grid">
          <label>日付<input ref={first} type="date" value={head.date} onChange={(e) => setHead({ ...head, date: e.target.value })} />{kind === 'closing' && <span className="muted small">{monthText(year.to)}の末日に入れます</span>}</label>
          <label>相手<input value={head.party} maxLength={BK_LIMITS.partyChars} onChange={(e) => setHead({ ...head, party: e.target.value })} /></label>
          <label>摘要<input value={head.memo} maxLength={BK_LIMITS.memoChars} onChange={(e) => setHead({ ...head, memo: e.target.value })} /></label>
        </div>
        <div className="table-scroll"><table className="table bk-table bk-slip">
          <thead><tr>{sides.map((s) => <th key={s} colSpan={3}>{fixed ? `${s === 'debit' ? '借方' : '貸方'}（もう片方は現金）` : s === 'debit' ? '借方' : '貸方'}</th>)}{o.units.length > 0 && <th>部門</th>}<th /></tr></thead>
          <tbody>
            {rows.map((r, n) => (
              <tr key={n}>
                {sides.map((s) => [
                  <td key={`${s}a`}><AccountSelect accounts={o.accounts} value={r[s].accountId} onChange={(id) => pick(n, s, id)} label={`${s === 'debit' ? '借方' : '貸方'}の科目 ${n + 1}`} /></td>,
                  <td key={`${s}n`}><input inputMode="numeric" className="num" value={r[s].amount} aria-label={`${s === 'debit' ? '借方' : '貸方'}の額 ${n + 1}`} aria-invalid={bad(r[s].amount)} onChange={(e) => set(n, s, { amount: e.target.value })} /></td>,
                  <td key={`${s}t`}><select value={r[s].tax} disabled={kind === 'closing'} aria-label={`${s === 'debit' ? '借方' : '貸方'}の消費税 ${n + 1}`} onChange={(e) => set(n, s, { tax: e.target.value as BkTaxDefault })}>{TAX_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>,
                ])}
                {o.units.length > 0 && <td><UnitSelect units={o.units} value={r.unit} none="—" label={`部門 ${n + 1}`} onChange={(unit) => setRows(rows.map((x, k) => (k === n ? { ...x, unit } : x)))} /></td>}
                <td>{rows.length > 1 && <button type="button" className="link small" aria-label={`${n + 1} 行目を削除`} onClick={() => setRows(rows.filter((_, k) => k !== n))}>削除</button>}</td>
              </tr>
            ))}
            <tr className="is-strong">{sides.map((s) => [<td key={`${s}a`}>合計</td>, <td key={`${s}n`} className="num">{total[s].toLocaleString('ja-JP')}</td>, <td key={`${s}t`} />])}{o.units.length > 0 && <td />}<td /></tr>
          </tbody>
        </table></div>
        {gap !== 0 && <p className="small exp-warn">{gap > 0 ? '借方' : '貸方'}が {yen(Math.abs(gap))} 多くなっています。</p>}
        <ExpenseNoteText note={note} />
        <div className="row"><button type="button" className="btn ghost small" disabled={rows.length >= BK_LIMITS.linesMax / 2} onClick={() => setRows([...rows, row()])}>行を足す</button><button className="btn" disabled={!!busy || !head.date || gap !== 0 || !filled || broken}>{busy === 'save' ? '入れています…' : '入れる'}</button></div>
      </form>
      <Repeats o={o} changeKey={changeKey} onChanged={() => { void load(); onChanged(); }} />
      {recent.length > 0 && (
        <section className="exp-month">
          <h3>入れた伝票</h3>
          <ul className="exp-list">{recent.map((e) => <EntryItem key={e.id} entry={e} accounts={o.accounts} onChanged={() => { void load(); onChanged(); }} actions={<button className="btn ghost small bk-ok" onClick={() => copy(e)}>コピー</button>} />)}</ul>
        </section>
      )}
    </div>
  );
}
