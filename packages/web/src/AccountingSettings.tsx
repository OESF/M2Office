/**
 * @file 会計の設定の画面（仕様書 第58.12節・第58.13節）。付け始める月と消費税・始めの残高・科目・覚え・見られる人・給与をつなぐ。
 *
 * 経理の担当でない管理者には「経理の担当」だけ、人事の担当には「給与をつなぐ」だけを出す。
 */

import { useCallback, useEffect, useState } from 'react';
import { BK_ROLE_LABELS, BK_SECTIONS, BK_SECTION_LABELS, bkIsBalance, bkIsDebit, bkTaxRuleAt, type BkAccount, type BkRule, type BkSection, type BkTaxDefault, type AccountingSettings } from '@m2office/shared';
import { api, describeError, type AccountingOverview } from './api.js';
import { TAX_CHOICES, monthText } from './AccountingEntry.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

/** 設定の画面。 */
export function AccountingSettingsForm({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const { officer, admin, hr } = o.roles;
  return (
    <div className="exp-review">
      {officer && <Basics o={o} onSaved={onSaved} />}
      {officer && o.ready && <Opening o={o} onSaved={onSaved} />}
      {(officer || admin) && <People o={o} onSaved={onSaved} />}
      {hr && <Payroll o={o} onSaved={onSaved} />}
      {!hr && officer && <p className="muted small">給与: {o.settings.payroll.linked ? '会社の合計をつないでいます' : 'つないでいません（つなげるのは人事の担当だけです）'}</p>}
      {officer && o.ready && <Accounts o={o} onSaved={onSaved} />}
      {officer && o.ready && <Rules accounts={o.accounts} />}
    </div>
  );
}

/** 付け始める月と消費税。 */
function Basics({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const s = o.settings;
  const [v, setV] = useState({ startMonth: s.startMonth ?? '', taxpayer: s.taxpayer ?? '', taxRule: bkTaxRuleAt(s, today().slice(0, 7)) ?? '', taxMethod: s.taxMethod ?? '' });
  const [note, setNote] = useState<ExpenseNote>(null);
  const save = async () => {
    try {
      await api.accounting.saveSettings({ ...(v.startMonth ? { startMonth: v.startMonth } : {}), taxpayer: v.taxpayer || null, taxRule: v.taxRule || null, taxMethod: v.taxMethod || null });
      setNote({ kind: 'ok', text: '保存しました。' }); onSaved();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '保存できませんでした') }); }
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h3>始め方</h3>
      {!o.ready && <p className="small">中小の法人のための会計です。外貨・工事の原価・部門ごとの計算には、まだ対応していません。はじめの 3 か月は、いまの会計と並べて付けて、数字が合うことを確かめてください。</p>}
      <div className="exp-grid">
        <label>付け始める月<input type="month" value={v.startMonth} max={today().slice(0, 7)} disabled={o.periods.length > 0} onChange={set('startMonth')} /><span className="muted small">年度の始めの月（{o.fiscalStartMonth} 月）からがおすすめです</span></label>
        <label>消費税<select value={v.taxpayer} onChange={set('taxpayer')}><option value="">分からない</option><option value="taxable">納めている（課税事業者）</option><option value="exempt">納めていない（免税事業者）</option></select></label>
        {v.taxpayer !== 'exempt' && <label>計算のしかた<select value={v.taxRule} onChange={set('taxRule')}><option value="">分からない</option><option value="general">原則</option><option value="simple">簡易課税か、2 割などの特例</option></select>{s.taxRuleChanges.filter((x) => x.from > today().slice(0, 7)).map((x) => <span key={x.from} className="muted small">{monthText(x.from)}から{x.rule === 'simple' ? '簡易課税' : '原則'}（届け出たため）</span>)}</label>}
        {v.taxpayer !== 'exempt' && <label>帳簿の書き方<select value={v.taxMethod} onChange={set('taxMethod')}><option value="">分からない（税込で出します）</option><option value="included">税込</option><option value="excluded">税抜</option></select></label>}
      </div>
      <ExpenseNoteText note={note} />
      <div className="row"><button className="btn" disabled={!v.startMonth}>保存</button></div>
    </form>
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
      {!o.hasOpening && !rows && <p className="exp-warn small">まだ入れていません。前の年度の決算書か試算表の写真・PDF・Excel から読み取れます。</p>}
      <ExpenseNoteText note={note} />
      {!rows && !closed && (
        <div className="row wrap exp-bar">
          <label className={`btn ghost small exp-pick${busy ? ' is-busy' : ''}`}>{busy ? '読み取っています…' : '決算書か試算表から読み取る'}<input type="file" aria-label="決算書か試算表" disabled={busy} accept="image/jpeg,image/png,image/webp,application/pdf,.csv,.xlsx" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void read(f); }} /></label>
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
      {o.roles.officer && list('見るだけの人（月の推移・試算表・経営の相談）', 'viewerUserIds', 'いません')}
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
  return (
    <section className="card exp-form">
      <h3>給与をつなぐ</h3>
      <p className="small">{o.settings.payroll.linked ? '給与の会社の合計を、帳簿につないでいます。' : 'つないでいません。'}</p>
      {ask && <p className="exp-warn small">{ask}</p>}
      <ExpenseNoteText note={note} />
      <div className="row">
        {o.settings.payroll.linked ? <button className="btn ghost small" onClick={() => void run(false, false)}>外す</button>
          : ask ? <><button className="btn small" onClick={() => void run(true, true)}>確かめたのでつなぐ</button><button className="btn ghost small" onClick={() => setAsk('')}>キャンセル</button></> : <button className="btn ghost small" onClick={() => void run(true, false)}>会社の合計をつなぐ</button>}
      </div>
    </section>
  );
}

/** 科目の一覧。 */
function Accounts({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const [note, setNote] = useState<ExpenseNote>(null);
  const [add, setAdd] = useState({ name: '', section: 'sga' as BkSection });
  const save = async (input: Record<string, unknown>, text: string) => { try { await api.accounting.saveAccount(input); setNote({ kind: 'ok', text }); onSaved(); return true; } catch (e) { setNote({ kind: 'error', text: describeError(e, '保存できませんでした') }); return false; } };
  const cost = (a: BkAccount) => a.section === 'cogs' || a.section === 'sga';
  return (
    <details className="exp-rules">
      <summary>科目</summary>
      <ExpenseNoteText note={note} />
      <div className="table-scroll"><table className="table exp-categories">
        <thead><tr><th>名前</th><th>区分</th><th>消費税</th><th>売上と一緒に動く</th><th>使う</th></tr></thead>
        <tbody>{o.accounts.map((a) => (
          <tr key={a.id}>
            <td><input key={a.name} defaultValue={a.name} maxLength={40} aria-label="科目の名前" onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== a.name && void save({ id: a.id, name: e.target.value }, '名前を直しました。')} />{a.role && BK_ROLE_LABELS[a.role] !== a.name && <span className="muted small">{BK_ROLE_LABELS[a.role]}</span>}</td>
            <td className="small bk-nowrap">{BK_SECTION_LABELS[a.section]}</td>
            <td>{(!bkIsBalance(a.section) || a.section === 'fixed-asset') && <select value={a.tax} aria-label="消費税" onChange={(e) => void save({ id: a.id, tax: e.target.value }, '直しました。')}>{TAX_CHOICES.map(([k, l]) => <option key={k} value={k as BkTaxDefault}>{l}</option>)}</select>}</td>
            <td>{cost(a) && <input type="checkbox" checked={a.variable} aria-label="売上と一緒に動く" onChange={(e) => void save({ id: a.id, variable: e.target.checked }, '直しました。')} />}</td>
            <td><input type="checkbox" checked={a.active} disabled={!!a.role} aria-label="使う" onChange={(e) => void save({ id: a.id, active: e.target.checked }, '直しました。')} /></td>
          </tr>
        ))}</tbody>
      </table></div>
      <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void save(add, '科目を足しました。').then((ok) => ok && setAdd({ ...add, name: '' })); }}>
        <input type="text" value={add.name} maxLength={40} placeholder="足す科目の名前" aria-label="足す科目の名前" onChange={(e) => setAdd({ ...add, name: e.target.value })} />
        <select value={add.section} aria-label="足す科目の区分" onChange={(e) => setAdd({ ...add, section: e.target.value as BkSection })}>{BK_SECTIONS.map((s) => <option key={s} value={s}>{BK_SECTION_LABELS[s]}</option>)}</select>
        <button className="btn ghost small" disabled={!add.name.trim()}>足す</button>
      </form>
    </details>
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
