/**
 * @file 会計の画面（仕様書 第58章）。口座/カード/現金・伝票入力・確認待ち・月の締め・決算・申告・帳簿・年度の見込み・経営の相談・書き出し・設定。
 *
 * 個人事業会計（第61章）も同じ画面で、法人だけの部分（法人税の申告）の代わりに「按分」「決算書」「確定申告」「税の見込み」を出す。申告は消費税だけ。
 * 月を締めるのは、経理の担当がこの画面で押したときだけ（お金の確定。第9.4.0節）。説明文は常に出さない（原則 u11）が、ベータ版であることだけはどのタブでも出す（第58.28節）。
 */

import { useCallback, useEffect, useState } from 'react';
import { ACCOUNTING_BETA_NOTE, BK_EXPORT_LABELS, BK_LIMITS, bkFiscalYear, bkSampleNote, bkShiftMonth, type BkAccount, type BkCheck, type BkEntry, type BkExportFormat, type BkTaxDefault, type BkVoucher } from '@m2office/shared';
import { api, describeError, type AccountingOverview } from './api.js';
import { AccountingAdvice, AccountingBooks } from './AccountingBooks.js';
import { AccountingClosing } from './AccountingClosing.js';
import { AccountingOutlook } from './AccountingOutlook.js';
import { AccountingForecast } from './AccountingForecast.js';
import { AccountingIncome } from './AccountingIncome.js';
import { AccountingRentals } from './AccountingRentals.js';
import { AccountingReturn } from './AccountingReturn.js';
import { FilePick as Pick } from './AccountingReturnParts.js';
import { AccountingShares } from './AccountingShares.js';
import { AccountingSoleStatement } from './AccountingSoleStatement.js';
import { AccountSelect, entryAmount, EntryItem, monthText, TAX_CHOICES } from './AccountingEntry.js';
import { AccountingSettingsForm } from './AccountingSettings.js';
import { AccountingSlip } from './AccountingSlip.js';
import type { TaxSeed } from './AccountingTax.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

/** 帳簿の画面のタブ。 */
export type AccountingTab = 'slip' | 'review' | 'close' | 'closing' | 'statement' | 'return' | 'books' | 'outlook' | 'advice' | 'export' | 'settings' | 'shares' | 'income' | 'forecast' | 'rentals';

/** 会計の画面。`sole` なら個人事業会計の場所から開いた。出す部分は会社の事業の形態で決める。 */
export function Accounting({ tab, onTab, changeKey, onDebate, onOpenRun, sole }: {
  tab: AccountingTab | null; onTab: (tab: AccountingTab | null) => void; changeKey: string; sole?: boolean;
  /** 意思決定支援を使えるときに、「討論にかける」で始めた相談を開く */
  onDebate?: (id: string) => void;
  /** 始めた業務を開く */
  onOpenRun: (runId: string) => void;
}) {
  const [o, setO] = useState<AccountingOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 仕訳から税の質問へ、税の答えから伝票へ渡すもの
  const [seed, setSeed] = useState<TaxSeed | null>(null);
  const [words, setWords] = useState('');
  const load = useCallback(() => api.accounting.overview().then((r) => { setO(r); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした'))), []);
  useEffect(() => { void load(); }, [load, changeKey]);
  if (error && !o) return <p className="error">{error}</p>;
  if (!o) return <p className="muted">読み込み中…</p>;
  const { officer, viewer } = o.roles;
  const see = o.ready && (officer || viewer);
  const work = o.ready && officer;
  const isSole = (o.form ?? (sole ? 'sole' : 'corporation')) === 'sole';
  const tabs: [AccountingTab | null, string][] = [
    ...(work ? [[null, '口座/カード/現金'], ['slip', '伝票入力'], ['review', `確認待ち${o.toReview + o.loose > 0 ? `（${o.toReview + o.loose}）` : ''}`], ['close', '月の締め'], ['closing', '決算'], ...(isSole ? [['statement', '決算書']] : [])] as [AccountingTab | null, string][] : []),
    ...(o.ready && o.income ? [['income', '確定申告'], ['forecast', '税の見込み']] as [AccountingTab, string][] : []),
    ...(work ? [['return', isSole ? '消費税の申告' : '申告']] as [AccountingTab, string][] : []),
    ...(see ? [['books', '帳簿'], ...(isSole && o.rentals && (o.rentals.count > 0 || tab === 'rentals') ? [['rentals', `不動産${o.rentals.loose > 0 ? `（${o.rentals.loose}）` : ''}`]] : []), ...(isSole ? [['shares', '按分']] : []), ['outlook', isSole ? '利益の見込み' : '年度の見込み'], ['advice', '経営の相談']] as [AccountingTab, string][] : []),
    ...(work ? [['export', '書き出し']] as [AccountingTab, string][] : []),
    ...(officer || o.roles.admin || o.roles.hr ? [['settings', '設定']] as [AccountingTab, string][] : []),
  ];
  if (tabs.length === 0) return <p className="muted">帳簿は、まだ始まっていません。経理の担当（{o.officers.map((u) => u.name).join('・')}）が、付け始める月を決めると見られます。</p>;
  const current = (tabs.some(([t]) => t === tab) ? tab : tabs[0]![0]);
  const key = `${changeKey}|${o.syncedAt ?? ''}`;
  return (
    <div className="exp bk">
      <p className="exp-warn small bk-beta">{ACCOUNTING_BETA_NOTE}{o.sample && <><br />{bkSampleNote(o.sample)}</>}</p>
      <div className="rcp-tabs" role="tablist">
        {tabs.map(([t, label]) => <button key={t ?? 'money'} role="tab" aria-selected={current === t} className={current === t ? 'on' : ''} onClick={() => { setSeed(null); setWords(''); onTab(t); }}>{label}</button>)}
      </div>
      {o.syncError && <p className="exp-warn small">{o.syncError}</p>}
      {officer && o.ready && !o.aiReady && <p className="exp-warn small">AI につながっていないため、科目を自動で決められません。分からないものは「確認待ち」に残ります。</p>}
      {current === null && <Money o={o} onChanged={load} />}
      {current === 'slip' && <AccountingSlip o={o} changeKey={key} start={words} onChanged={load} />}
      {current === 'review' && <Review o={o} changeKey={key} onChanged={load} onTax={(s) => { setSeed(s); onTab('advice'); }} />}
      {current === 'close' && <Close o={o} onChanged={load} onTab={onTab} sole={isSole} />}
      {current === 'rentals' && <AccountingRentals o={o} changeKey={key} onChanged={load} onTab={onTab} />}
      {current === 'shares' && <AccountingShares o={o} onChanged={load} />}
      {current === 'closing' && <AccountingClosing o={o} changeKey={key} onChanged={load} sole={isSole} onStatement={() => onTab('statement')} />}
      {current === 'statement' && <AccountingSoleStatement o={o} changeKey={key} onTab={onTab} />}
      {current === 'return' && <AccountingReturn o={o} changeKey={key} onTab={onTab} sole={isSole} />}
      {current === 'income' && <AccountingIncome changeKey={key} onTab={work ? onTab : undefined} />}
      {current === 'books' && <AccountingBooks o={o} changeKey={key} onChanged={load} />}
      {current === 'outlook' && <AccountingOutlook changeKey={key} onTab={onTab} sole={isSole} />}
      {current === 'forecast' && <AccountingForecast changeKey={key} onTab={onTab} {...(onDebate ? { onDebate } : {})} />}
      {current === 'advice' && <AccountingAdvice officer={work} key={seed?.entryId ?? ''} seed={seed} onSeedEnd={() => setSeed(null)} onSlip={work ? (w) => { setWords(w); onTab('slip'); } : undefined} onDebate={isSole ? undefined : onDebate} onOpenRun={onOpenRun} onReview={() => onTab('review')} />}
      {current === 'export' && <Export o={o} />}
      {current === 'settings' && <AccountingSettingsForm o={o} onSaved={load} onTab={onTab} />}
    </div>
  );
}

/** 明細・書類・現金を入れる画面。 */
function Money({ o, onChanged }: { o: AccountingOverview; onChanged: () => void }) {
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState('');
  const [bank, setBank] = useState<{ id?: string; kind: 'bank' | 'card'; name: string; last4: string } | null>(null);
  const run = async (what: string, fn: () => Promise<string>) => {
    setBusy(what);
    try { setNote({ kind: 'ok', text: await fn() }); } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); } finally { setBusy(''); onChanged(); }
  };
  const statement = (id: string, files: File[]) => run(id, async () => {
    const out: string[] = [];
    for (const f of files) { const r = await api.accounting.statement(id, f); out.push(`${r.from} から ${r.to} の ${r.added} 行を入れました${r.same > 0 ? `（${r.same} 行は、もう入っていました）` : ''}。${r.message ? `${r.message}。` : ''}`); }
    return out.join(' ');
  });
  const vouchers = (files: File[]) => run('voucher', async () => {
    const out: string[] = [];
    for (const f of files) {
      try { const r = await api.accounting.addVoucher(f); out.push(`${files.length > 1 ? `${f.name}: ` : ''}${r.entry ? `${r.entry.party || '相手なし'} ${yen(r.voucher.amount ?? 0)}を入れました。` : ''}${r.message ? `${r.message}。` : ''}`); } catch (e) { out.push(`${f.name}: ${describeError(e, '入れられませんでした')}。`); }
    }
    return out.join(' ');
  });
  return (
    <div className="exp-board">
      <ExpenseNoteText note={note} />
      <section className="exp-month">
        <h3>銀行とカード</h3>
        <ul className="exp-list">
          {o.banks.map((b) => (
            <li key={b.id} className="exp-item"><div className="row wrap exp-bar exp-outside">
              <span className="exp-name">{b.name}{b.last4 && <span className="muted small">（…{b.last4}）</span>}</span>
              <span className="muted small">{b.to ? `${b.from} から ${b.to} まで` : 'まだ明細がありません'}</span>
              <span className="grow" />
              {b.balance !== null && <span className="exp-amount">{yen(b.balance)}</span>}
              <Pick label={busy === b.id ? '入れています…' : '明細を入れる'} accept=".csv,.xlsx,.txt,text/csv" multiple busy={!!busy} onFiles={(f) => void statement(b.id, f)} />
              <button className="link small" onClick={() => setBank({ id: b.id, kind: b.kind, name: b.name, last4: b.last4 })}>名前を直す</button>
            </div></li>
          ))}
        </ul>
        {!bank && o.banks.length < BK_LIMITS.bankAccountsMax && <div className="row"><button className="btn ghost small" onClick={() => setBank({ kind: 'bank', name: '', last4: '' })}>口座かカードを足す</button></div>}
        {bank && (
          <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void run('bank', async () => { await api.accounting.saveBank(bank); setBank(null); return '保存しました。'; }); }}>
            <div className="exp-grid">
              <label>種類<select value={bank.kind} disabled={!!bank.id} onChange={(e) => setBank({ ...bank, kind: e.target.value === 'card' ? 'card' : 'bank' })}><option value="bank">銀行の口座</option><option value="card">クレジットカード</option></select></label>
              <label>名前<input autoFocus value={bank.name} maxLength={30} placeholder="○○銀行 本店" onChange={(e) => setBank({ ...bank, name: e.target.value })} /></label>
              <label>番号の下 4 桁<input inputMode="numeric" value={bank.last4} maxLength={4} onChange={(e) => setBank({ ...bank, last4: e.target.value })} /></label>
            </div>
            <div className="row"><button className="btn small" disabled={!!busy || !bank.name.trim()}>保存</button><button type="button" className="btn ghost small" onClick={() => setBank(null)}>キャンセル</button></div>
          </form>
        )}
      </section>
      <section className="exp-month">
        <h3>受け取った請求書と領収書</h3>
        <div className="row wrap exp-bar"><Pick label={busy === 'voucher' ? '読み取っています…' : '書類を入れる'} accept="image/jpeg,image/png,image/webp,application/pdf" multiple busy={!!busy} onFiles={(f) => void vouchers(f)} /></div>
      </section>
      <Cash accounts={o.accounts.filter((a) => a.active)} onSaved={(t) => { setNote({ kind: 'ok', text: t }); onChanged(); }} />
      <div className="row wrap exp-bar">
        <button className="btn ghost small" disabled={!!busy} onClick={() => void run('sync', async () => { const r = await api.accounting.sync(); return `${r.added} 件を取り込みました。${r.message}`; })}>{busy === 'sync' ? '取り込んでいます…' : '請求書・経費・給与を取り込む'}</button>
        {o.syncedAt && <span className="muted small">最後に取り込んだのは {new Date(o.syncedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' })}</span>}
      </div>
    </div>
  );
}

/** 現金の出し入れを入れる欄。 */
function Cash({ accounts, onSaved }: { accounts: BkAccount[]; onSaved: (text: string) => void }) {
  const blank = { date: today(), direction: 'out', accountId: '', tax: 'none' as BkTaxDefault, amount: '', party: '', memo: '' };
  const [v, setV] = useState<typeof blank | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const save = async () => {
    if (!v) return;
    try { await api.accounting.addEntry({ ...v, amount: Number(v.amount.replace(/[,，]/g, '')) }); setV(null); setNote(null); onSaved('現金の出し入れを入れました。'); } catch (e) { setNote({ kind: 'error', text: describeError(e, '入れられませんでした') }); }
  };
  return (
    <section className="exp-month">
      <h3>現金</h3>
      {!v && <div className="row"><button className="btn ghost small" onClick={() => setV(blank)}>現金の出し入れを入れる</button></div>}
      {v && (
        <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="exp-grid">
            <label>日付<input type="date" value={v.date} max={today()} onChange={(e) => setV({ ...v, date: e.target.value })} /></label>
            <label>向き<select value={v.direction} onChange={(e) => setV({ ...v, direction: e.target.value })}><option value="out">払った</option><option value="in">受け取った</option></select></label>
            <label>額（税込の円）<input inputMode="numeric" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></label>
            <label>科目<AccountSelect accounts={accounts} value={v.accountId} onChange={(id) => setV({ ...v, accountId: id, tax: accounts.find((a) => a.id === id)?.tax ?? 'none' })} /></label>
            <label>消費税<select value={v.tax} onChange={(e) => setV({ ...v, tax: e.target.value as BkTaxDefault })}>{TAX_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>相手<input value={v.party} maxLength={BK_LIMITS.partyChars} onChange={(e) => setV({ ...v, party: e.target.value })} /></label>
            <label className="exp-wide">用件<input value={v.memo} maxLength={BK_LIMITS.memoChars} onChange={(e) => setV({ ...v, memo: e.target.value })} /></label>
          </div>
          <ExpenseNoteText note={note} />
          <div className="row"><button className="btn small" disabled={!v.accountId || !v.amount}>入れる</button><button type="button" className="btn ghost small" onClick={() => { setV(null); setNote(null); }}>キャンセル</button></div>
        </form>
      )}
    </section>
  );
}

/** 確認待ち（AI が決めた・分からない・額が大きい・読めなかった書類）。 */
function Review({ o, changeKey, onChanged, onTax }: { o: AccountingOverview; changeKey: string; onChanged: () => void; onTax?: (seed: TaxSeed) => void }) {
  // 修理・報酬・食事代など、税の扱いに迷う大きさの費用の支払い
  const spending = new Set(o.accounts.filter((a) => ['sga', 'cogs', 'other-expense'].includes(a.section) || a.role === 'suspense-paid').map((a) => a.id));
  const taxable = (e: BkEntry) => entryAmount(e) >= 100_000 && e.lines.some((l) => l.side === 'debit' && spending.has(l.accountId));
  const [data, setData] = useState<{ entries: BkEntry[]; total: number } | null>(null);
  const [loose, setLoose] = useState<BkVoucher[]>([]);
  const [note, setNote] = useState<ExpenseNote>(null);
  const load = useCallback(async () => {
    try { const [e, v] = await Promise.all([api.accounting.entries({ review: '1' }), api.accounting.vouchers()]); setData(e); setLoose(v.vouchers); } catch (e) { setNote({ kind: 'error', text: describeError(e, '読めませんでした') }); }
  }, []);
  useEffect(() => { void load(); }, [load, changeKey]);
  const changed = () => { void load(); onChanged(); };
  const ok = async (ids: string[]) => {
    try { const r = await api.accounting.review(ids); setNote({ kind: 'ok', text: `${r.count} 件を確かめました。同じ相手には、次から同じ科目を使います。` }); changed(); } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); }
  };
  if (!data) return <><ExpenseNoteText note={note} />{!note && <p className="muted">読み込み中…</p>}</>;
  const sure = data.entries.filter((e) => e.decided !== 'unknown');
  return (
    <div className="exp-review">
      <ExpenseNoteText note={note} />
      {loose.map((v) => <LooseVoucher key={v.id} voucher={v} accounts={o.accounts.filter((a) => a.active)} onSaved={(t) => { setNote({ kind: 'ok', text: t }); changed(); }} />)}
      {data.total === 0 && loose.length === 0 && <p className="muted">確認待ちはありません。</p>}
      {sure.length > 1 && <div className="row wrap exp-bar"><span className="muted small">{data.total} 件</span><span className="grow" /><button className="btn ghost small" onClick={() => void ok(sure.map((e) => e.id))}>科目の決まっている {sure.length} 件は、これでよい</button></div>}
      <ul className="exp-list">{data.entries.map((e) => <EntryItem key={e.id} entry={e} accounts={o.accounts} onChanged={changed} onTax={onTax && taxable(e) ? () => onTax({ entryId: e.id, label: `${monthText(e.date.slice(0, 7))}の ${[e.party, e.memo].filter((x, n, l) => x && l.indexOf(x) === n).join(' ')}` }) : undefined} actions={e.decided !== 'unknown' && <button className="btn ghost small bk-ok" onClick={() => void ok([e.id])}>これでよい</button>} />)}</ul>
    </div>
  );
}

/** 読み取れなかった書類に、日付と額を入れる欄。 */
function LooseVoucher({ voucher: d, accounts, onSaved }: { voucher: BkVoucher; accounts: BkAccount[]; onSaved: (text: string) => void }) {
  const [v, setV] = useState({ date: d.date ?? '', amount: d.amount === null ? '' : String(d.amount), party: d.party, dueOn: d.dueOn ?? '', accountId: '', tax: 'standard' as BkTaxDefault, cash: false });
  const [note, setNote] = useState<ExpenseNote>(null);
  const save = async () => {
    try { const r = await api.accounting.fillVoucher(d.id, { ...v, amount: Number(v.amount.replace(/[,，]/g, '')) }); onSaved(r.message || '書類を帳簿に入れました。'); } catch (e) { setNote({ kind: 'error', text: describeError(e, '入れられませんでした') }); }
  };
  return (
    <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="small"><a href={`/v1/accounting/vouchers/${encodeURIComponent(d.id)}`} target="_blank" rel="noreferrer">{d.name || '書類を開く'}</a> <span className="exp-warn">{d.note || 'まだ帳簿に入っていません'}</span></p>
      <div className="exp-grid">
        <label>日付<input type="date" value={v.date} max={today()} onChange={(e) => setV({ ...v, date: e.target.value })} /></label>
        <label>支払期限<input type="date" value={v.dueOn} min={v.date || undefined} onChange={(e) => setV({ ...v, dueOn: e.target.value })} /></label>
        <label>額（税込の円）<input inputMode="numeric" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></label>
        <label>相手<input value={v.party} maxLength={BK_LIMITS.partyChars} onChange={(e) => setV({ ...v, party: e.target.value })} /></label>
        <label>科目<AccountSelect accounts={accounts} value={v.accountId} onChange={(id) => setV({ ...v, accountId: id, tax: accounts.find((a) => a.id === id)?.tax ?? 'none' })} /></label>
        <label>消費税<select value={v.tax} onChange={(e) => setV({ ...v, tax: e.target.value as BkTaxDefault })}>{TAX_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      </div>
      <label className="exp-check"><input type="checkbox" checked={v.cash} onChange={(e) => setV({ ...v, cash: e.target.checked })} />現金で払った</label>
      <ExpenseNoteText note={note} />
      <div className="row"><button className="btn small" disabled={!v.date || !v.amount || !v.accountId}>帳簿に入れる</button></div>
    </form>
  );
}

/** 点検して月を締める画面。 */
function Close({ o, onChanged, onTab, sole }: { o: AccountingOverview; onChanged: () => void; onTab: (t: AccountingTab) => void; sole: boolean }) {
  const [d, setD] = useState<{ month: string; checks: BkCheck[]; canClose: boolean; why: string } | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [matched, setMatched] = useState(false);
  const load = useCallback(() => api.accounting.checks().then(setD).catch((e) => setNote({ kind: 'error', text: describeError(e, '点検できませんでした') })), []);
  useEffect(() => { void load(); }, [load, o.syncedAt, o.open, o.toReview]);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { setNote({ kind: 'ok', text: await fn() }); setReason(null); setMatched(false); } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); } finally { setBusy(false); onChanged(); void load(); }
  };
  const last = o.periods.at(-1);
  // 最後に締めた月が年度の終わりなら、その年度を閉じられる
  const year = last && last.status === 'closed' ? bkFiscalYear(last.month, o.fiscalStartMonth) : null;
  return (
    <div className="exp-review">
      <ExpenseNoteText note={note} />
      {d && (
        <section className="card exp-form">
          <h3>{monthText(d.month)}</h3>
          {d.checks.length === 0 && <p className="exp-note is-ok">点検で気になるところはありません。</p>}
          <ul className="bk-checks">{d.checks.map((x, n) => <li key={n} className={`is-${x.level}`}>{x.text}</li>)}</ul>
          {d.checks.some((x) => x.kind === 'review' || x.kind === 'suspense') && <div className="row"><button className="btn ghost small" onClick={() => onTab('review')}>確認待ちを開く</button></div>}
          {d.why && <p className="muted small">{d.why}</p>}
          <div className="row"><button className="btn" disabled={busy || !d.canClose} onClick={() => void run(async () => { const r = await api.accounting.close(d.month); return `${monthText(r.month)}を締めました。数字の読みは、まもなく「経営の相談」に出ます。`; })}>{busy ? '確かめています…' : `${monthText(d.month)}を締める`}</button></div>
        </section>
      )}
      {last && (
        <section className="exp-month">
          <h3>締めた月</h3>
          <ul className="bk-checks">{[...o.periods].reverse().slice(0, 12).map((p) => <li key={p.month}>{monthText(p.month)} <span className="muted small">{p.status === 'locked' ? '年度を閉じました' : '締めました'}（{new Date(p.closedAt).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' })}）</span></li>)}</ul>
          {last.status === 'closed' && reason === null && <div className="row"><button className="btn ghost small" onClick={() => setReason('')}>{monthText(last.month)}を開け直す</button></div>}
          {reason !== null && (
            <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void run(async () => `${monthText((await api.accounting.reopen(last.month, reason)).month)}を開け直しました。`); }}>
              <input autoFocus value={reason} maxLength={200} placeholder="開け直す理由" aria-label="開け直す理由" className="grow" onChange={(e) => setReason(e.target.value)} />
              <button className="btn small" disabled={busy || !reason.trim()}>開け直す</button><button type="button" className="btn ghost small" onClick={() => setReason(null)}>キャンセル</button>
            </form>
          )}
          {year && year.to === last.month && (
            <div className="exp-scan">
              <p className="small">{sole ? `${year.to.slice(0, 4)} 年は、すべて締めました。「決算」の項目を終え、「決算書」を見て、よければ年を閉じます。閉じた年は開け直せません。` : `${monthText(year.from)} から ${monthText(year.to)} の年度は、すべて締めました。「決算」の項目を終え、「帳簿」の「決算書」を見て、よければ年度を閉じます。閉じた年度は開け直せません。`}</p>
              <div className="row"><button className="btn small" onClick={() => onTab('closing')}>決算を開く</button></div>
              <label className="exp-check"><input type="checkbox" checked={matched} onChange={(e) => setMatched(e.target.checked)} />決算書の数字を確かめた</label>
              <div className="row"><button className="btn ghost small" disabled={busy || !matched} onClick={() => void run(async () => { await api.accounting.lock(year.to, matched); return sole ? '年を閉じました。' : '年度を閉じました。'; })}>{sole ? '年を閉じる' : '年度を閉じる'}</button></div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** 帳簿の書き出しを作る画面。 */
function Export({ o }: { o: AccountingOverview }) {
  const last = o.periods.at(-1)?.month ?? o.open ?? today().slice(0, 7);
  const [v, setV] = useState({ format: 'statements' as BkExportFormat, from: bkFiscalYear(last, o.fiscalStartMonth).from < (o.settings.startMonth ?? last) ? o.settings.startMonth ?? last : bkFiscalYear(last, o.fiscalStartMonth).from, to: last });
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { const { name, notes } = await api.accounting.exportFile(v); setNote({ kind: 'ok', text: `「${name}」を書き出しました。${notes.map((n) => `${n}。`).join('')}` }); } catch (e) { setNote({ kind: 'error', text: describeError(e, '書き出せませんでした') }); } finally { setBusy(false); }
  };
  const now = today().slice(0, 7);
  return (
    <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <div className="exp-grid">
        <label className="exp-wide">形<select value={v.format} onChange={(e) => setV({ ...v, format: e.target.value as BkExportFormat })}>{(Object.entries(BK_EXPORT_LABELS) as [BkExportFormat, string][]).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        {v.format !== 'archive' && <><label>月（から）<input type="month" value={v.from} min={o.settings.startMonth ?? undefined} max={now} onChange={(e) => setV({ ...v, from: e.target.value })} /></label>
          <label>月（まで）<input type="month" value={v.to} min={v.from} max={bkShiftMonth(now, 0)} onChange={(e) => setV({ ...v, to: e.target.value })} /></label></>}
      </div>
      <ExpenseNoteText note={note} />
      <div className="row"><button className="btn" disabled={busy || !v.from || !v.to}>{busy ? '書き出しています…' : '書き出す'}</button></div>
    </form>
  );
}
