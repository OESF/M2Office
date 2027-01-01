/**
 * @file 会計の「相手ごと」の画面の部品（仕様書 第58.31.7節〜第58.31.9節）。遅れている入金・科目の内訳・毎月の仕訳・始めの残高の内訳。経理の担当だけに出す。
 *
 * 額と日はサーバーが計算したものをそのまま出す。相手にメールを送るのは、宛先と文を承認した後（ここからは業務を始めるだけ）。
 */

import { useCallback, useEffect, useState } from 'react';
import { BK_LATE_STATES, BK_LIMITS, bkFiscalYear, type BkBreakdown, type BkLateParty, type BkLateView, type BkOpeningPart, type BkPartRow, type BkPartyName, type BkRepeatView } from '@m2office/shared';
import { AccountSelect, monthText } from './AccountingEntry.js';
import { dayText } from './AccountingReturnParts.js';
import { api, describeError, type AccountingOverview } from './api.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

const num = (n: number): string => (n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
const short = (d: string) => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
/** 入れた文字を額にする。読めなければ `null`。 */
const toAmount = (s: string): number | null => { const t = s.normalize('NFKC').replace(/[,\s円]/g, '').replace(/^[△▲]/, '-'); return /^-?\d{1,13}$/.test(t) ? Number(t) : null; };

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

/** 遅れの様子を 1 行で。 */
function lateText(p: BkLateParty): string {
  if (p.state === 'check') return `この相手からの入金 ${yen(p.unlinked.reduce((n, x) => n + x.amount, 0))}が、まだ請求書につながっていません`;
  if (p.days === null) return `期限は ${short(p.items[0]!.dueOn)}。明細がまだ入っていません`;
  return `期限を ${p.days} 日過ぎています${p.usual === null ? '' : p.usual === 0 ? '（いつもは期限までに入ります）' : `（いつもは ${p.usual} 日ほど遅れて入ります）`}`;
}

/** 「遅れている入金」。無ければ何も出さない。 */
export function LatePayments({ onOpenRun, onReview }: { onOpenRun: (runId: string) => void; onReview: () => void }) {
  const [v, setV] = useState<BkLateView | null>(null);
  const { note, setNote, busy, run } = useWork();
  useEffect(() => { api.accounting.late().then((r) => setV(r.late)).catch((e) => setNote({ kind: 'error', text: describeError(e, '遅れている入金を読めませんでした') })); }, [setNote]);
  if (!v) return note ? <section className="card bk-cash"><h3>遅れている入金</h3><ExpenseNoteText note={note} /></section> : null;
  if (v.parties.length === 0) return null;
  return (
    <section className="card bk-cash">
      <div className="row wrap exp-bar"><h3>遅れている入金</h3><span className="grow" /><span className="muted small">{v.asOf ? `${dayText(v.asOf)}までの明細` : '明細がまだ入っていません'}</span></div>
      {v.total > 0 && <p className="bk-cash-lead">合わせて <strong>{yen(v.total)}</strong></p>}
      <ExpenseNoteText note={note} />
      <ul className="exp-list">{v.parties.map((p) => (
        <li key={p.key} className="exp-item">
          <div className="row wrap exp-bar exp-outside">
            <span className="exp-name">{p.party}</span>
            <span className={p.state === 'late' || p.state === 'check' ? 'small exp-warn' : 'small muted'}>{BK_LATE_STATES[p.state]}</span>
            <span className="grow" /><b className="bk-nowrap">{yen(p.total)}</b>
            {p.state === 'check' ? <button className="btn ghost small" onClick={onReview}>確認待ちを開く</button>
              : p.days !== null && <button className="btn small" disabled={busy} aria-label={`${p.party}に入金をたずねるメールを書く`} onClick={() => void run('始められませんでした', async () => onOpenRun((await api.accounting.lateMail(p.key)).runId))}>メールを書く</button>}
          </div>
          <div className="exp-outside small">
            <span className="muted">{lateText(p)}{p.mails[0] ? `。${short(p.mails[0].on)}にメールを送りました` : ''}</span>
            <details className="bk-past"><summary>請求書 {p.items.length} 件</summary><ul className="bk-checks">{p.items.map((x) => <li key={x.ref}>{x.number || '番号なし'}　期限 {dayText(x.dueOn)}　{yen(x.amount)}</li>)}</ul></details>
          </div>
        </li>
      ))}</ul>
      {v.noDue > 0 && <p className="muted small">支払期限の無い請求書が {v.noDue} 件あります。</p>}
    </section>
  );
}

const BY = { party: '相手', bank: '口座', loan: '借入' } as const;

/** 科目の内訳。相手の名前をまとめる・分けるのもここで行う。 */
export function Breakdown({ o, month, changeKey }: { o: AccountingOverview; month: string; changeKey: string }) {
  const [id, setId] = useState(() => o.accounts.find((a) => a.role === 'receivable')?.id ?? 'banks');
  const [whole, setWhole] = useState(true);
  const [d, setD] = useState<BkBreakdown | null>(null);
  const [names, setNames] = useState<BkPartyName[]>([]);
  const [open, setOpen] = useState('');
  const [to, setTo] = useState('');
  const { note, setNote, busy, run } = useWork();
  const from = whole ? bkFiscalYear(month, o.fiscalStartMonth).from : month;
  const load = useCallback(async () => {
    const [b, n] = await Promise.all([api.accounting.breakdown(id, from, month), api.accounting.partyNames()]);
    setD(b.breakdown); setNames(n.names);
  }, [id, from, month]);
  useEffect(() => { setOpen(''); load().then(() => setNote(null)).catch((e) => { setD(null); setNote({ kind: 'error', text: describeError(e, '読めませんでした') }); }); }, [load, changeKey, setNote]);
  const merge = (r: BkPartRow) => run('まとめられませんでした', async () => {
    for (const n of new Set([r.name, ...r.aliases])) await api.accounting.mergeParty(n, to.trim());
    setOpen(''); setTo(''); await load();
  });
  const cells = (r: Omit<BkPartRow, 'key' | 'name' | 'aliases'>) => [r.opening, r.debit, r.credit, r.closing].map((n, k) => <td key={k} className="num">{num(n)}</td>);
  return (
    <>
      <div className="row wrap exp-bar">
        <button className={id === 'banks' ? 'btn small' : 'btn ghost small'} aria-pressed={id === 'banks'} onClick={() => setId('banks')}>預金</button>
        <AccountSelect accounts={o.accounts} value={id === 'banks' ? '' : id} onChange={(x) => x && setId(x)} />
        <span className="grow" />
        <label className="exp-check small"><input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} />年度の始めから</label>
      </div>
      <ExpenseNoteText note={note} />
      {d && (
        <div className="table-scroll"><table className="table bk-table" aria-label={`${d.name}の内訳`}>
          <thead><tr><th>{BY[d.by]}</th><th className="num">前からの残高</th><th className="num">借方</th><th className="num">貸方</th><th className="num">終わりの残高</th></tr></thead>
          <tbody>
            {d.rows.map((r) => (
              <tr key={r.key}>
                <td>
                  {d.by === 'party' ? <button className="link" aria-expanded={open === r.key} onClick={() => { setOpen(open === r.key ? '' : r.key); setTo(''); }}>{r.name}</button> : r.name}
                  {open === r.key && (
                    <div className="bk-merge">
                      {r.aliases.length > 0 && <ul className="bk-checks small">{r.aliases.map((a) => <li key={a}>{a} <button className="link small" disabled={busy} onClick={() => void run('分けられませんでした', async () => { await api.accounting.mergeParty(a, a); await load(); })}>分ける</button></li>)}</ul>}
                      <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void merge(r); }}>
                        <input list="bk-parties" value={to} maxLength={120} placeholder="まとめる先の相手" aria-label={`${r.name}をまとめる先`} onChange={(e) => setTo(e.target.value)} />
                        <button className="btn ghost small" disabled={busy || !to.trim() || to.trim() === r.name}>まとめる</button>
                      </form>
                    </div>
                  )}
                </td>{cells(r)}
              </tr>
            ))}
            {d.rest && <tr><td className="muted">{d.rest.name}</td>{cells(d.rest)}</tr>}
            <tr className="is-strong"><th scope="row">合計</th>{cells(d.total)}</tr>
          </tbody>
        </table></div>
      )}
      <datalist id="bk-parties">{d?.rows.map((r) => <option key={r.key} value={r.name} />)}</datalist>
      {names.length > 0 && <details className="exp-rules"><summary>まとめた名前（{names.length}）</summary><ul className="bk-checks small">{names.map((n) => <li key={n.key}>{n.from === n.to ? `${n.from}（分けてあります）` : `${n.from} → ${n.to}`} <button className="link small" disabled={busy} onClick={() => void run('戻せませんでした', async () => { await api.accounting.unmergeParty(n.key); await load(); })}>元に戻す</button></li>)}</ul></details>}
    </>
  );
}

const NEW = { debit: '', credit: '', amount: '', whole: false, from: '', to: '', day: '31', party: '', memo: '' };

/** 毎月の仕訳（伝票入力の中）。 */
export function Repeats({ o, changeKey, onChanged }: { o: AccountingOverview; changeKey: string; onChanged: () => void }) {
  const [list, setList] = useState<BkRepeatView[]>([]);
  const [v, setV] = useState<typeof NEW | null>(null);
  const { note, busy, run } = useWork();
  const load = useCallback(() => api.accounting.repeats().then((r) => setList(r.repeats)).catch(() => undefined), []);
  useEffect(() => { void load(); }, [load, changeKey]);
  const accounts = o.accounts.filter((a) => !o.banks.some((b) => b.accountId === a.id));
  const save = () => v && run('足せませんでした', async () => {
    const amount = toAmount(v.amount);
    await api.accounting.addRepeat({ debit: v.debit, credit: v.credit, ...(v.whole ? { total: amount } : { amount }), from: v.from, to: v.to || null, day: Number(v.day), party: v.party, memo: v.memo });
    setV(null); await load(); onChanged();
    return '毎月の仕訳を足しました。';
  });
  const set = (p: Partial<typeof NEW>) => setV((x) => (x ? { ...x, ...p } : x));
  return (
    <section className="exp-month" id="bk-repeats">
      <div className="row wrap exp-bar"><h3>毎月の仕訳</h3><span className="grow" />{!v && <button className="btn ghost small" onClick={() => setV({ ...NEW, from: o.open ?? today().slice(0, 7) })}>毎月の仕訳を足す</button>}</div>
      <ExpenseNoteText note={note} />
      {v && (
        <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="exp-grid">
            <label>借方<AccountSelect accounts={accounts} value={v.debit} onChange={(x) => set({ debit: x })} label="毎月の仕訳の借方" /></label>
            <label>貸方<AccountSelect accounts={accounts} value={v.credit} onChange={(x) => set({ credit: x })} label="毎月の仕訳の貸方" /></label>
            <label>{v.whole ? '全体の額（円）' : '毎月の額（円）'}<input inputMode="numeric" value={v.amount} onChange={(e) => set({ amount: e.target.value })} /></label>
            <label>始まりの月<input type="month" value={v.from} min={o.open ?? undefined} onChange={(e) => set({ from: e.target.value })} /></label>
            <label>終わりの月<input type="month" value={v.to} min={v.from || undefined} onChange={(e) => set({ to: e.target.value })} /></label>
            <label>日<select value={v.day} onChange={(e) => set({ day: e.target.value })}>{Array.from({ length: 30 }, (_, n) => <option key={n + 1} value={n + 1}>{n + 1} 日</option>)}<option value="31">月の終わり</option></select></label>
            <label>相手<input value={v.party} maxLength={BK_LIMITS.partyChars} onChange={(e) => set({ party: e.target.value })} /></label>
            <label>摘要<input value={v.memo} maxLength={BK_LIMITS.memoChars} onChange={(e) => set({ memo: e.target.value })} /></label>
          </div>
          <label className="exp-check"><input type="checkbox" checked={v.whole} onChange={(e) => set({ whole: e.target.checked })} />全体の額を、終わりの月までに分ける</label>
          <div className="row"><button className="btn small" disabled={busy || !v.debit || !v.credit || !v.from || !(toAmount(v.amount) ?? 0) || (v.whole && !v.to)}>足す</button><button type="button" className="btn ghost small" onClick={() => setV(null)}>キャンセル</button></div>
        </form>
      )}
      {list.length > 0 && <ul className="exp-list">{list.map((r) => (
        <li key={r.id} className="exp-item"><div className="row wrap exp-bar exp-outside">
          <span className="exp-name">{[r.party, r.memo].filter(Boolean).join(' ') || r.debit}</span>
          <span className="muted small">{r.debit} ／ {r.credit}・{r.day >= 31 ? '月の終わり' : `${r.day} 日`}・{monthText(r.from)}から{r.to ? `${monthText(r.to)}まで` : ''}{r.found ? '・自動で見つけました' : ''}</span>
          <span className="grow" /><b className="bk-nowrap">{yen(r.amount)}</b>
          <button className="btn ghost small" disabled={busy} aria-label={`${[r.party, r.memo].filter(Boolean).join(' ') || r.debit}の毎月の仕訳をやめる`} onClick={() => void run('やめられませんでした', async () => { await api.accounting.stopRepeat(r.id); await load(); return '毎月の仕訳をやめました。入っている仕訳は残っています。'; })}>やめる</button>
        </div></li>
      ))}</ul>}
    </section>
  );
}

type PartRow = { accountId: string; name: string; amount: string };

/** 始めの残高の、相手ごとの内訳（設定の中）。帳簿の残高は変えないので、いつでも直せる。 */
export function OpeningParts({ o }: { o: AccountingOverview }) {
  const [accounts, setAccounts] = useState<{ id: string; name: string; amount: number }[]>([]);
  const [count, setCount] = useState(0);
  const [rows, setRows] = useState<PartRow[] | null>(null);
  const { note, setNote, busy, run } = useWork();
  const load = useCallback(async () => { const r = await api.accounting.openingParts(); setAccounts(r.accounts); setCount(r.parts.length); return r.parts; }, []);
  // 始めの残高を保存し直したら（`o` が読み直される）、選べる科目と額も読み直す
  useEffect(() => { load().catch(() => undefined); }, [load, o]);
  const show = (parts: BkOpeningPart[]) => setRows(parts.map((p) => ({ ...p, amount: String(p.amount) })));
  if (accounts.length === 0) return null;
  const set = (n: number, p: Partial<PartRow>) => setRows((l) => l && l.map((x, k) => (k === n ? { ...x, ...p } : x)));
  const read = (f: File) => run('読み取れませんでした', async () => {
    const r = await api.accounting.readOpeningParts(f);
    show(r.parts);
    setNote({ kind: r.skipped.length > 0 ? 'error' : 'ok', text: `${r.parts.length} 件を読み取りました。確かめて「保存」を押してください。${r.skipped.length > 0 ? `読めなかったもの: ${r.skipped.slice(0, 10).join('、')}` : ''}` });
  });
  const save = () => run('保存できませんでした', async () => {
    const parts = rows!.filter((r) => r.name.trim() || r.amount.trim()).map((r) => ({ accountId: r.accountId, name: r.name.trim(), amount: toAmount(r.amount) }));
    if (parts.some((p) => p.amount === null)) throw new Error('額は円の整数で入れてください');
    await api.accounting.saveOpeningParts(parts as BkOpeningPart[]);
    setRows(null); await load();
    return '始めの残高の内訳を保存しました。';
  });
  const first = accounts[0]!.id;
  return (
    <section className="card exp-form">
      <h3>始めの残高の内訳</h3>
      <ExpenseNoteText note={note} />
      {!rows && (
        <div className="row wrap exp-bar">
          <label className={`btn ghost small exp-pick${busy ? ' is-busy' : ''}`}>{busy ? '読み取っています…' : '補助科目の残高を読み込む'}<input type="file" aria-label="補助科目の残高の表" disabled={busy} accept=".csv,.xlsx" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void read(f); }} /></label>
          <button className="btn ghost small" disabled={busy} onClick={() => void run('読めませんでした', async () => { const p = await load(); show(p.length > 0 ? p : [{ accountId: first, name: '', amount: 0 }]); })}>{count > 0 ? `見る・直す（${count} 件）` : '手で入れる'}</button>
        </div>
      )}
      {rows && (
        <>
          <div className="table-scroll"><table className="table bk-table" aria-label="始めの残高の内訳"><tbody>
            {rows.map((r, n) => (
              <tr key={n}>
                <td><select value={r.accountId} aria-label={`科目 ${n + 1}`} onChange={(e) => set(n, { accountId: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}（{yen(a.amount)}）</option>)}{!accounts.some((a) => a.id === r.accountId) && <option value={r.accountId}>始めの残高の無い科目</option>}</select></td>
                <td><input value={r.name} maxLength={120} aria-label={`相手 ${n + 1}`} placeholder="相手" onChange={(e) => set(n, { name: e.target.value })} /></td>
                <td className="num"><input className="num" inputMode="numeric" value={r.amount === '0' ? '' : r.amount} placeholder="0" aria-label={`額 ${n + 1}`} onChange={(e) => set(n, { amount: e.target.value })} /></td>
                <td><button type="button" className="link small" aria-label={`${n + 1} 行目を削除`} onClick={() => setRows(rows.filter((_, k) => k !== n))}>削除</button></td>
              </tr>
            ))}
          </tbody></table></div>
          <div className="row wrap"><button className="btn small" disabled={busy} onClick={() => void save()}>保存</button><button className="btn ghost small" onClick={() => setRows([...rows, { accountId: rows.at(-1)?.accountId ?? first, name: '', amount: '' }])}>行を足す</button><button className="btn ghost small" onClick={() => { setRows(null); setNote(null); }}>キャンセル</button></div>
        </>
      )}
    </section>
  );
}
