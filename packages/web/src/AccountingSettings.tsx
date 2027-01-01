/**
 * @file 会計の設定の画面（仕様書 第58.12節・第58.13節）。付け始める月と消費税・始めの残高・科目・覚え・見られる人・給与をつなぐ。
 *
 * 経理の担当でない管理者には「経理の担当」だけ、人事の担当には「給与をつなぐ」だけを出す。
 * 個人事業会計では、青色申告か白色申告かと、届け出た青色事業専従者給与も入れる（第61.9節）。
 */

import { useCallback, useEffect, useState } from 'react';
import { BK_ROLE_LABELS, BK_SECTIONS, BK_SECTION_LABELS, BK_SOLE_LIMITS, BK_UNIT_LIMITS, bkIsBalance, bkIsDebit, bkSoleOf, bkTaxRuleAt, type BkAccount, type BkFamilyDeclared, type BkFiling, type BkPriorUndo, type BkRule, type BkSection, type BkTaxDefault, type AccountingSettings } from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { api, describeError, type AccountingOverview } from './api.js';
import { Accounts } from './AccountingAccounts.js';
import { monthText } from './AccountingEntry.js';
import { OpeningParts } from './AccountingParties.js';
import { FilePick, PRIOR_FILES, ReadResult, readPriorFiles, type PriorResult } from './AccountingReturnParts.js';
import { UnitSettings } from './AccountingUnits.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';
import { SaveButton } from './save.js';

/** 設定の画面。 */
export function AccountingSettingsForm({ o, onSaved, onTab }: { o: AccountingOverview; onSaved: () => void; onTab: (t: AccountingTab) => void }) {
  const { officer, admin, hr } = o.roles;
  return (
    <div className="exp-review">
      {officer && <Basics o={o} onSaved={onSaved} />}
      {officer && o.form === 'sole' && <Sole o={o} onSaved={onSaved} />}
      {officer && o.ready && <Accounts o={o} onSaved={onSaved} />}
      {officer && o.ready && o.form === 'sole' && <PriorBooks onSaved={onSaved} />}
      {officer && o.ready && <Opening o={o} onSaved={onSaved} />}
      {officer && o.ready && o.hasOpening && <OpeningParts o={o} />}
      {o.rentals?.count === 0 && <div className="row"><button className="btn ghost small" onClick={() => onTab('rentals')}>貸している不動産を入れる</button></div>}
      {officer && o.ready && <UnitSettings o={o} onSaved={onSaved} />}
      {(officer || admin) && <People o={o} onSaved={onSaved} />}
      {hr && <Payroll o={o} onSaved={onSaved} />}
      {!hr && officer && <p className="muted small">給与: {o.settings.payroll.linked ? '会社の合計をつないでいます' : 'つないでいません（つなげるのは人事の担当だけです）'}</p>}
      {officer && o.ready && <Rules accounts={o.accounts} />}
    </div>
  );
}

/** 付け始める月と消費税。 */
function Basics({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const s = o.settings;
  const [v, setV] = useState({ startMonth: s.startMonth ?? '', taxpayer: s.taxpayer ?? '', taxRule: bkTaxRuleAt(s, today().slice(0, 7)) ?? '', taxMethod: s.taxMethod ?? '' });
  const save = async () => {
    await api.accounting.saveSettings({ ...(v.startMonth ? { startMonth: v.startMonth } : {}), taxpayer: v.taxpayer || null, taxRule: v.taxRule || null, taxMethod: v.taxMethod || null });
    onSaved();
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <form className="card exp-form" onSubmit={(e) => e.preventDefault()}>
      <h3>始め方</h3>
      {!o.ready && <p className="small">{o.form === 'sole'
        ? '個人事業主のための会計です。年は 1 月から 12 月です。はじめの 3 か月は、いまの帳簿と並べて付けて、数字が合うことを確かめてください。'
        : '中小の法人のための会計です。外貨・工事の原価の計算には、まだ対応していません。はじめの 3 か月は、いまの会計と並べて付けて、数字が合うことを確かめてください。'}</p>}
      <div className="exp-grid">
        <label>付け始める月<input type="month" value={v.startMonth} max={today().slice(0, 7)} disabled={o.periods.length > 0} onChange={set('startMonth')} /><span className="muted small">年度の始めの月（{o.fiscalStartMonth} 月）からがおすすめです</span></label>
        <label>消費税<select value={v.taxpayer} onChange={set('taxpayer')}><option value="">分からない</option><option value="taxable">納めている（課税事業者）</option><option value="exempt">納めていない（免税事業者）</option></select></label>
        {v.taxpayer !== 'exempt' && <label>計算のしかた<select value={v.taxRule} onChange={set('taxRule')}><option value="">分からない</option><option value="general">原則</option><option value="simple">簡易課税か、2 割などの特例</option></select>{s.taxRuleChanges.filter((x) => x.from > today().slice(0, 7)).map((x) => <span key={x.from} className="muted small">{monthText(x.from)}から{x.rule === 'simple' ? '簡易課税' : '原則'}（届け出たため）</span>)}</label>}
        {v.taxpayer !== 'exempt' && <label>帳簿の書き方<select value={v.taxMethod} onChange={set('taxMethod')}><option value="">分からない（税込で出します）</option><option value="included">税込</option><option value="excluded">税抜</option></select></label>}
      </div>
      <div className="row"><SaveButton value={v} run={save} disabled={!v.startMonth} /></div>
    </form>
  );
}

type Family = Omit<BkFamilyDeclared, 'monthly' | 'bonus'> & { monthly: string; bonus: string };

/** 青色申告か白色申告かと、届け出た青色事業専従者給与（個人事業だけ）。 */
function Sole({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const cur = bkSoleOf(o.settings);
  const [filing, setFiling] = useState<BkFiling>(cur.filing);
  const [family, setFamily] = useState<Family[]>(cur.family.map((f) => ({ ...f, monthly: String(f.monthly), bonus: String(f.bonus) })));
  const value = { filing, family };
  const save = async () => {
    await api.accounting.saveSettings({ sole: { filing, family: family.filter((f) => f.name.trim()).map((f) => ({ ...f, monthly: toNumber(f.monthly), bonus: toNumber(f.bonus) })) } });
    onSaved();
  };
  const set = (i: number, p: Partial<Family>) => setFamily(family.map((f, k) => (k === i ? { ...f, ...p } : f)));
  return (
    <form className="card exp-form" onSubmit={(e) => e.preventDefault()}>
      <h3>確定申告</h3>
      <div className="exp-grid">
        <label>申告のしかた<select value={filing} onChange={(e) => setFiling(e.target.value as BkFiling)}><option value="blue">青色申告</option><option value="white">白色申告</option></select></label>
      </div>
      <p className="small">{filing === 'blue' ? '家族の従業員の給与（届け出た額）' : '家族の従業員（専従者控除を受ける人）'}</p>
      {family.map((f, i) => (
        <div key={i} className="exp-grid">
          <label>名前<input value={f.name} maxLength={BK_SOLE_LIMITS.nameChars} onChange={(e) => set(i, { name: e.target.value })} /></label>
          <label>続柄<input value={f.relation} maxLength={BK_SOLE_LIMITS.relationChars} placeholder="妻" onChange={(e) => set(i, { relation: e.target.value })} /></label>
          {filing === 'blue' && <label>月の給与（円）<input inputMode="numeric" value={f.monthly} onChange={(e) => set(i, { monthly: e.target.value })} /></label>}
          {filing === 'blue' && <label>賞与 1 回（円）<input inputMode="numeric" value={f.bonus} onChange={(e) => set(i, { bonus: e.target.value })} /></label>}
          <div className="row"><button type="button" className="link small" onClick={() => setFamily(family.filter((_, k) => k !== i))}>外す</button></div>
        </div>
      ))}
      {family.length < BK_SOLE_LIMITS.familyMax && <div className="row"><button type="button" className="btn ghost small" onClick={() => setFamily([...family, { name: '', relation: '', monthly: '', bonus: '' }])}>家族の従業員を足す</button></div>}
      <div className="row"><SaveButton value={value} run={save} /></div>
    </form>
  );
}

/** 前の年の決算書から、固定資産・始めの残高・月ごとの売上を入れる（個人事業。第61.22.4節）。 */
function PriorBooks({ onSaved }: { onSaved: () => void }) {
  const [got, setGot] = useState<PriorResult | null>(null);
  const [at, setAt] = useState('');
  const [note, setNote] = useState<ExpenseNote>(null);
  const load = async (files: File[]) => {
    setNote(null); setGot(null);
    const r = await readPriorFiles(files, api.accounting.readPriorBooks, setAt);
    setAt(''); setGot(r);
    if (r.undo.length > 0) onSaved();
  };
  const undo = async (list: BkPriorUndo[]) => {
    setAt('元に戻しています…');
    try {
      const kept: string[] = [];
      for (const u of list) kept.push(...(await api.accounting.undoPriorBooks(u)).kept);
      setGot(kept.length > 0 ? { done: [], check: [], skipped: kept, undo: [] } : null);
      onSaved();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '元に戻せませんでした') }); } finally { setAt(''); }
  };
  return (
    <section className="card exp-form">
      <div className="row wrap exp-bar"><h3>前の年の決算書</h3><span className="grow" /><FilePick label={at || '決算書を読み込む'} accept={PRIOR_FILES} multiple busy={!!at} onFiles={(f) => void load(f)} /></div>
      <ExpenseNoteText note={note} />
      {got && <ReadResult got={got} busy={!!at} onUndo={got.undo.length > 0 ? () => void undo(got.undo) : undefined} onClose={() => setGot(null)} />}
    </section>
  );
}

type Row = { accountId: string; name: string; section: BkSection; amount: string };
const toNumber = (s: string) => { const t = s.normalize('NFKC').replace(/[,\s円]/g, '').replace(/^[△▲]/, '-'); return /^-?\d+$/.test(t) ? Number(t) : 0; };

/** 始めの残高（決算書か試算表から読むか、手で入れる）。 */
function Opening({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [date, setDate] = useState('');
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const closed = o.periods.length > 0;
  const base = useCallback((list: { accountId: string | null; name?: string; section?: BkSection; amount: number }[]): Row[] => {
    const by = new Map(list.filter((r) => r.accountId).map((r) => [r.accountId!, r.amount]));
    return [...o.accounts.filter((a) => a.active && (bkIsBalance(a.section) || by.has(a.id))).map((a) => ({ accountId: a.id, name: a.name, section: a.section, amount: by.get(a.id) ? String(by.get(a.id)) : '' })),
      ...list.filter((r) => !r.accountId).map((r) => ({ accountId: '', name: r.name ?? '', section: r.section ?? 'current-asset' as BkSection, amount: String(r.amount) }))];
  }, [o.accounts]);
  const open = async () => { try { const r = await api.accounting.opening(); setDate(r.date); setRows(base(r.rows)); } catch (e) { setNote({ kind: 'error', text: describeError(e, '読めませんでした') }); } };
  const read = async (f: File) => {
    setBusy(true); setNote(null);
    try {
      const [r, cur] = await Promise.all([api.accounting.readOpening(f), api.accounting.opening()]);
      setDate(cur.date); setRows(base(r.rows));
      setNote({ kind: r.gap === 0 ? 'ok' : 'error', text: r.gap === 0 ? '読み取りました。決算書と同じか、確かめてから保存してください。' : `読み取りましたが、左右の合計が ${yen(Math.abs(r.gap))} 合いません。決算書と見比べて直してください。` });
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '読み取れませんでした') }); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!rows) return;
    setBusy(true);
    try {
      await api.accounting.saveOpening(rows.map((r) => ({ accountId: r.accountId, name: r.name, section: r.section, amount: toNumber(r.amount) })));
      setNote({ kind: 'ok', text: '始めの残高を保存しました。' }); setRows(null); onSaved();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '保存できませんでした') }); } finally { setBusy(false); }
  };
  const sum = (debit: boolean) => (rows ?? []).filter((r) => bkIsDebit(r.section) === debit).reduce((n, r) => n + toNumber(r.amount), 0);
  return (
    <section className="card exp-form">
      <h3>始めの残高{date && rows && <span className="muted small">（{date}）</span>}</h3>
      {!o.hasOpening && !rows && !closed && <p className="exp-warn small">まだ入れていません。{o.form === 'sole' ? '前の年の決算書を読み込むと入ります。試算表からも読み取れます。' : '前の年度の決算書か試算表の写真・PDF・Excel から読み取れます。'}</p>}
      <ExpenseNoteText note={note} />
      {!rows && !closed && (
        <div className="row wrap exp-bar">
          <label className={`btn ghost small exp-pick${busy ? ' is-busy' : ''}`}>{busy ? '読み取っています…' : o.form === 'sole' ? '試算表から読み取る' : '決算書か試算表から読み取る'}<input type="file" aria-label="決算書か試算表" disabled={busy} accept="image/jpeg,image/png,image/webp,application/pdf,.csv,.xlsx" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void read(f); }} /></label>
          <button className="btn ghost small" onClick={() => void open()}>{o.hasOpening ? '見る・直す' : '手で入れる'}</button>
        </div>
      )}
      {closed && <p className="muted small">締めた月があるため、変えられません。</p>}
      {rows && (
        <>
          <div className="table-scroll"><table className="table bk-table">
            <tbody>
              {rows.map((r, n) => (
                <tr key={r.accountId || `new-${n}`}>
                  <td>{r.accountId ? r.name : <input value={r.name} maxLength={40} aria-label="科目の名前" onChange={(e) => setRows(rows.map((x, k) => (k === n ? { ...x, name: e.target.value } : x)))} />}</td>
                  <td>{r.accountId ? <span className="muted small">{BK_SECTION_LABELS[r.section]}</span> : <select value={r.section} aria-label="区分" onChange={(e) => setRows(rows.map((x, k) => (k === n ? { ...x, section: e.target.value as BkSection } : x)))}>{BK_SECTIONS.map((s) => <option key={s} value={s}>{BK_SECTION_LABELS[s]}</option>)}</select>}</td>
                  <td className="num"><input className="num" inputMode="text" value={r.amount} placeholder="0" aria-label={`${r.name}の残高`} onChange={(e) => setRows(rows.map((x, k) => (k === n ? { ...x, amount: e.target.value } : x)))} /></td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <p className={sum(true) === sum(false) ? 'small' : 'small exp-warn'}>左（資産と費用）{yen(sum(true))}／右（負債・純資産と収益）{yen(sum(false))}</p>
          <div className="row wrap"><button className="btn small" disabled={busy || sum(true) !== sum(false)} onClick={() => void save()}>保存</button><button className="btn ghost small" onClick={() => setRows([...rows, { accountId: '', name: '', section: 'current-asset', amount: '' }])}>科目を足す</button><button className="btn ghost small" onClick={() => { setRows(null); setNote(null); }}>キャンセル</button></div>
        </>
      )}
    </section>
  );
}

/** 経理の担当と、見るだけの人。 */
function People({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const [note, setNote] = useState<ExpenseNote>(null);
  const save = async (p: Partial<Pick<AccountingSettings, 'officerUserIds' | 'viewerUserIds'>>) => { try { await api.accounting.saveSettings(p); setNote(null); onSaved(); } catch (e) { setNote({ kind: 'error', text: describeError(e, '保存できませんでした') }); } };
  const list = (label: string, key: 'officerUserIds' | 'viewerUserIds', empty: string) => {
    const ids = o.settings[key];
    return (
      <div className="rcp-field"><span>{label}</span>
        <div className="rcp-hosts row wrap">
          {ids.map((id) => <span key={id} className="chip">{o.users.find((u) => u.id === id)?.name ?? id}<button type="button" className="link" aria-label="外す" onClick={() => void save({ [key]: ids.filter((x) => x !== id) })}>×</button></span>)}
          {ids.length === 0 && <span className="muted small">{empty}</span>}
          <select value="" aria-label={`${label}を足す`} onChange={(e) => e.target.value && void save({ [key]: [...ids, e.target.value] })}><option value="">足す…</option>{o.users.filter((u) => !ids.includes(u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
        </div>
      </div>
    );
  };
  return (
    <section className="card exp-form">
      <h3>見られる人</h3>
      {list('経理の担当（帳簿を付けて締める人）', 'officerUserIds', `会社の管理者（${o.officers.map((u) => u.name).join('・')}）`)}
      {o.roles.officer && list('見るだけの人（月の推移・決算書・試算表・年度の見込み・経営の相談）', 'viewerUserIds', 'いません')}
      <ExpenseNoteText note={note} />
    </section>
  );
}

/** 給与の合計をつなぐ（人事の担当だけ）。 */
function Payroll({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const [ask, setAsk] = useState('');
  const [note, setNote] = useState<ExpenseNote>(null);
  const run = async (linked: boolean, confirmed: boolean) => {
    try {
      const r = await api.accounting.setPayroll(linked, confirmed);
      if (r.confirm) { setAsk(r.confirm.replace(/\*\*/g, '')); return; }
      setAsk(''); setNote({ kind: 'ok', text: linked ? 'つなぎました。確定した給与の合計が、帳簿に入ります。' : '外しました。これからの給与は、帳簿に入りません。' }); onSaved();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '変えられませんでした') }); }
  };
  const units = async (on: boolean) => { try { await api.accounting.setPayrollUnits(on); setNote(null); onSaved(); } catch (e) { setNote({ kind: 'error', text: describeError(e, '変えられませんでした') }); } };
  return (
    <section className="card exp-form">
      <h3>給与をつなぐ</h3>
      <p className="small">{o.settings.payroll.linked ? '給与の会社の合計を、帳簿につないでいます。' : 'つないでいません。'}</p>
      {o.settings.payroll.linked && o.units.length > 0 && <label className="exp-check"><input type="checkbox" checked={o.settings.payroll.units === true} onChange={(e) => void units(e.target.checked)} />{BK_UNIT_LIMITS.people} 人以上の部門の給与は、部門の合計も渡す</label>}
      {ask && <p className="exp-warn small">{ask}</p>}
      <ExpenseNoteText note={note} />
      <div className="row">
        {o.settings.payroll.linked ? <button className="btn ghost small" onClick={() => void run(false, false)}>外す</button>
          : ask ? <><button className="btn small" onClick={() => void run(true, true)}>確かめたのでつなぐ</button><button className="btn ghost small" onClick={() => setAsk('')}>キャンセル</button></> : <button className="btn ghost small" onClick={() => void run(true, false)}>会社の合計をつなぐ</button>}
      </div>
    </section>
  );
}

/** 会社の覚え（相手と科目）。 */
function Rules({ accounts }: { accounts: BkAccount[] }) {
  const [list, setList] = useState<BkRule[] | null>(null);
  const load = () => api.accounting.rules().then((r) => setList(r.rules)).catch(() => setList([]));
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  useEffect(() => setList(null), [accounts]);
  return (
    <details className="exp-rules" onToggle={(e) => { if (e.currentTarget.open && !list) void load(); }}>
      <summary>覚え（相手ごとの科目）</summary>
      {list?.length === 0 && <p className="muted small">まだありません。科目を直すか「これでよい」を押すと、覚えます。</p>}
      <ul className="bk-checks">{(list ?? []).map((r) => <li key={r.id}>{r.party || r.key}（{r.direction === 'in' ? '入金' : '出金'}）→ {names.get(r.accountId) ?? ''} <button className="link small" onClick={() => void api.accounting.deleteRule(r.id).then(load)}>削除</button></li>)}</ul>
    </details>
  );
}
