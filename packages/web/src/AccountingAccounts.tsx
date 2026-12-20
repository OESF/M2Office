/**
 * @file 会計の設定の「科目」（仕様書 第58.12節・第58.24節）。科目の一覧を直す・足すことと、ほかの会計ソフトの一覧の読み込み。
 *
 * 読み込みは、入れる前に「選んでほしいもの・名前を直すもの・足すもの・使わなくするもの」に分けて見せ、1 回でまとめて入れる。1 つずつの確かめは求めない。
 */

import { useEffect, useState } from 'react';
import {
  BK_ROLE_LABELS, BK_SECTIONS, BK_SECTION_LABELS, DEFAULT_BK_ACCOUNTS, bkCanBeKin, bkIsBalance, bkKinChoices, bkStandard,
  type BkAccount, type BkAccountFile, type BkAccountItem, type BkAccountPlan, type BkSection, type BkTaxDefault,
} from '@m2office/shared';
import { api, describeError, type AccountingOverview } from './api.js';
import { TAX_CHOICES } from './AccountingEntry.js';
import { ExpenseNoteText, type ExpenseNote } from './ExpenseForm.js';

const taxed = (section: BkSection) => !bkIsBalance(section) || section === 'fixed-asset';

/** 仲間の標準の科目を選ぶ。 */
function KinSelect({ section, value, onChange }: { section: BkSection | null; value: string | null; onChange: (id: string | null) => void }) {
  return (
    <select value={value ?? ''} aria-label="標準の科目" disabled={!section} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">この会社だけ</option>
      {section && bkKinChoices(section, DEFAULT_BK_ACCOUNTS).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  );
}

const TaxSelect = ({ value, onChange }: { value: BkTaxDefault | null; onChange: (t: BkTaxDefault) => void }) => (
  <select value={value ?? 'none'} aria-label="消費税" onChange={(e) => onChange(e.target.value as BkTaxDefault)}>{TAX_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
);

/** 科目の設定。 */
export function Accounts({ o, onSaved }: { o: AccountingOverview; onSaved: () => void }) {
  const [note, setNote] = useState<ExpenseNote>(null);
  const [add, setAdd] = useState({ name: '', section: 'sga' as BkSection });
  const save = async (input: Record<string, unknown>, text: string) => { try { await api.accounting.saveAccount(input); setNote({ kind: 'ok', text }); onSaved(); return true; } catch (e) { setNote({ kind: 'error', text: describeError(e, '保存できませんでした') }); return false; } };
  const cost = (a: BkAccount) => a.section === 'cogs' || a.section === 'sga';
  return (
    <section className="card exp-form">
      <h3>科目</h3>
      <AccountImport onSaved={onSaved} />
      <details className="exp-rules">
        <summary>科目の一覧</summary>
        <ExpenseNoteText note={note} />
        <div className="table-scroll"><table className="table exp-categories">
          <thead><tr><th>名前</th><th>区分</th><th>標準の科目</th><th>消費税</th><th>売上と一緒に動く</th><th>使う</th></tr></thead>
          <tbody>{[...o.accounts].sort((a, b) => BK_SECTIONS.indexOf(a.section) - BK_SECTIONS.indexOf(b.section) || a.sort - b.sort).map((a) => (
            <tr key={a.id}>
              <td><input key={a.name} defaultValue={a.name} maxLength={40} aria-label="科目の名前" onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== a.name && void save({ id: a.id, name: e.target.value }, '名前を直しました。')} />{a.role && BK_ROLE_LABELS[a.role] !== a.name && <span className="muted small">{BK_ROLE_LABELS[a.role]}</span>}</td>
              <td className="small bk-nowrap">{BK_SECTION_LABELS[a.section]}</td>
              <td className="small">{bkStandard(a.id) ? (bkStandard(a.id)!.name === a.name ? '' : bkStandard(a.id)!.name) : <KinSelect section={a.section} value={a.kin ?? null} onChange={(kin) => void save({ id: a.id, kin }, '直しました。')} />}</td>
              <td>{taxed(a.section) && <TaxSelect value={a.tax} onChange={(tax) => void save({ id: a.id, tax }, '直しました。')} />}</td>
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
    </section>
  );
}

/** 画面で直している科目。`skip` は入れないもの。初めの扱いで、表を分ける。 */
interface Draft extends Omit<BkAccountItem, 'do'> { do: BkAccountItem['do'] | 'skip'; first: BkAccountItem['do'] }

/** ほかの会計ソフトの一覧の読み込み。 */
function AccountImport({ onSaved }: { onSaved: () => void }) {
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const [undoAt, setUndoAt] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ p: BkAccountPlan; items: Draft[]; keep: string[]; remarks: string[] } | null>(null);
  const check = () => api.accounting.accountsUndoable().then((r) => setUndoAt(r.at)).catch(() => setUndoAt(null));
  useEffect(() => { void check(); }, []);
  const fail = (e: unknown, text: string) => setNote({ kind: 'error', text: describeError(e, text) });

  const read = async (files: File[]) => {
    setBusy(true); setNote(null); setPlan(null);
    try {
      const read: BkAccountFile[] = [];
      for (const f of files) read.push((await api.accounting.readAccounts(f)).file);
      const lists = read.filter((f) => f.kind === 'list');
      const trials = read.filter((f) => f.kind === 'trial');
      const uniq = new Map((lists.length > 0 ? lists : trials).flatMap((f) => f.rows).map((r) => [r.name, r]));
      const { plan: p } = await api.accounting.planAccounts([...uniq.values()], lists.length > 0 && trials.length > 0 ? trials.flatMap((f) => f.rows).map((r) => r.name) : null);
      const sum = (f: (x: BkAccountFile) => number) => read.reduce((n, x) => n + f(x), 0);
      const same = p.items.filter((x) => x.do === 'same').length;
      setPlan({
        p, keep: [], items: p.items.map((x) => ({ ...x, first: x.do, do: x.do === 'bank' ? 'skip' : x.do })),
        remarks: [
          ...(same > 0 ? [`同じ名前の科目が ${same} 件ありました。そのまま使います。`] : []),
          ...(p.unused > 0 ? [`使っていない科目 ${p.unused} 件は入れません。`] : []),
          ...(sum((x) => x.bad) > 0 ? [`読めなかった行が ${sum((x) => x.bad)} 行ありました。`] : []),
          ...(sum((x) => x.subs) > 0 ? [`補助科目 ${sum((x) => x.subs)} 件は入れません。口座は「口座/カード/現金」で、取引先は仕訳の相手の名前で分かれます。`] : []),
          ...(read.some((x) => x.manufacturing) ? ['製造原価の科目は「売上原価」に入れます。製造原価報告書は作りません。'] : []),
          ...(p.keptSection.length > 0 ? [`もう使っているため、区分を変えません: ${p.keptSection.join('、')}`] : []),
          ...(p.ai ? [] : ['AI が使えないため、標準の科目と合わせられないものがありました。表で選んでください。']),
        ],
      });
    } catch (e) { fail(e, '読み取れませんでした'); } finally { setBusy(false); }
  };
  const set = (n: number, patch: Partial<Draft>) => setPlan((v) => v && { ...v, items: v.items.map((x, i) => (i === n ? { ...x, ...patch } : x)) });
  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const r = await api.accounting.importAccounts(plan.items.filter((x) => x.do !== 'skip').map(({ first: _first, ...x }) => x as BkAccountItem), plan.p.off.filter((x) => !plan.keep.includes(x.id)).map((x) => x.id));
      setPlan(null); setNote({ kind: 'ok', text: r.added > 0 ? `科目の一覧を入れました（${r.added} 件を足しました）。` : '科目の一覧を入れました。' }); onSaved(); void check();
    } catch (e) { fail(e, '入れられませんでした'); } finally { setBusy(false); }
  };
  const undo = async () => {
    setBusy(true);
    try {
      const r = await api.accounting.undoAccounts();
      setNote({ kind: 'ok', text: r.kept.length > 0 ? `元に戻しました。もう使っている科目は残しました: ${r.kept.join('、')}` : '元に戻しました。' }); onSaved(); void check();
    } catch (e) { fail(e, '元に戻せませんでした'); } finally { setBusy(false); }
  };

  const rows = (first: BkAccountItem['do'][]) => (plan?.items ?? []).map((x, n) => ({ x, n })).filter(({ x }) => first.includes(x.first));
  const pickSection = (n: number, x: Draft, section: BkSection | null) => set(n, { section, do: section ? 'add' : 'ask', kin: section && x.kin && bkCanBeKin(section, x.kin) ? x.kin : null });
  const left = (plan?.items ?? []).filter((x) => x.do === 'ask').length;
  const table = (title: string, first: BkAccountItem['do'][]) => {
    const list = rows(first);
    return list.length > 0 && (
      <>
        <h4>{title}（{list.length} 件）</h4>
        <div className="table-scroll"><table className="table exp-categories">
          <thead><tr><th>名前</th><th>区分</th><th>標準の科目</th><th>消費税</th><th>入れる</th></tr></thead>
          <tbody>{list.map(({ x, n }) => (
            <tr key={`${x.name}-${n}`} className={x.do === 'skip' ? 'muted' : ''}>
              <td className="bk-nowrap">{x.name}</td>
              <td><select value={x.section ?? ''} aria-label={`${x.name}の区分`} onChange={(e) => pickSection(n, x, (e.target.value || null) as BkSection | null)}><option value="">選ぶ</option>{BK_SECTIONS.map((s) => <option key={s} value={s}>{BK_SECTION_LABELS[s]}</option>)}</select></td>
              <td><KinSelect section={x.section} value={x.kin} onChange={(kin) => set(n, { kin })} /></td>
              <td>{x.section && taxed(x.section) && <TaxSelect value={x.tax} onChange={(tax) => set(n, { tax })} />}</td>
              <td><input type="checkbox" checked={x.do !== 'skip'} aria-label={`${x.name}を入れる`} onChange={(e) => set(n, { do: e.target.checked ? (x.section ? 'add' : 'ask') : 'skip' })} /></td>
            </tr>
          ))}</tbody>
        </table></div>
      </>
    );
  };
  return (
    <>
      <ExpenseNoteText note={note} />
      {!plan && (
        <div className="row wrap exp-bar">
          <label className={`btn ghost small exp-pick${busy ? ' is-busy' : ''}`}>{busy ? '読み取っています…' : '会計ソフトの一覧を読み込む'}<input type="file" multiple aria-label="会計ソフトから書き出した科目の一覧" disabled={busy} accept=".csv,.txt,.xlsx,application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length > 0) void read(f); }} /></label>
          {undoAt && <button className="btn ghost small" disabled={busy} onClick={() => void undo()}>{new Date(undoAt).toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' })}の読み込みを元に戻す</button>}
        </div>
      )}
      {plan && (
        <div className="bk-import">
          {plan.remarks.length > 0 && <ul className="bk-checks small">{plan.remarks.map((r) => <li key={r}>{r}</li>)}</ul>}
          {table('区分を選んでください', ['ask'])}
          {rows(['rename']).length > 0 && (
            <>
              <h4>名前を直す科目（{rows(['rename']).length} 件）</h4>
              <div className="table-scroll"><table className="table exp-categories">
                <thead><tr><th>いまの名前</th><th>新しい名前</th><th>扱い</th></tr></thead>
                <tbody>{rows(['rename']).map(({ x, n }) => (
                  <tr key={x.name}><td>{x.from}</td><td className="bk-nowrap">{x.name}</td>
                    <td><select value={x.do} aria-label={`${x.name}の扱い`} onChange={(e) => set(n, { do: e.target.value as Draft['do'] })}><option value="rename">名前を直す</option><option value="add">別の科目として足す</option><option value="skip">入れない</option></select></td></tr>
                ))}</tbody>
              </table></div>
            </>
          )}
          {table('足す科目', ['add'])}
          {rows(['bank']).length > 0 && table('預金（「口座/カード/現金」で口座として登録すると、明細を読み込めます）', ['bank'])}
          {plan.p.off.length > 0 && (
            <details className="exp-rules">
              <summary>使わなくする標準の科目（{plan.p.off.length - plan.keep.length} 件）</summary>
              <ul className="bk-checks">{plan.p.off.map((x) => <li key={x.id}><label><input type="checkbox" checked={!plan.keep.includes(x.id)} onChange={(e) => setPlan({ ...plan, keep: e.target.checked ? plan.keep.filter((k) => k !== x.id) : [...plan.keep, x.id] })} /> {x.name}</label></li>)}</ul>
            </details>
          )}
          <div className="row wrap exp-bar">
            <button className="btn" disabled={busy || left > 0} onClick={() => void apply()}>入れる</button>
            <button className="btn ghost" disabled={busy} onClick={() => setPlan(null)}>キャンセル</button>
            {left > 0 && <span className="muted small">区分を選ぶ科目が {left} 件あります</span>}
          </div>
        </div>
      )}
    </>
  );
}
