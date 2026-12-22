/**
 * @file 経費の精算の画面（仕様書 第57章）。自分の経費・確かめる（経費の担当）・アカウントの無い人・会計への書き出し・設定。
 *
 * 確定・差し戻し・精算済みは、この画面で人が押したときだけ行う（お金の確定。第9.4.0節）。
 * 説明文は常に出さない（原則 u11）。分からなければ秘書に聞けばよい。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  EXPENSE_ACTION_LABELS, EXPENSE_EXPORT_LABELS, EXPENSE_LIMITS, EXPENSE_STATUS_LABELS, type ExpenseCategory, type ExpenseExportFormat, type ExpenseItem, type ExpenseOutsidePerson, type ExpensePerson,
  type ExpensesSettings, type ExpenseStatus,
} from '@m2office/shared';
import { api, describeError } from './api.js';
import { ExpenseBoard, ExpenseFacts, ExpenseNoteText, shortDay, today, whatOf, yen, type ExpenseClient, type ExpenseNote } from './ExpenseForm.js';
import { HelpTip } from './help.js';
import { SaveButton } from './save.js';

/** 経費の画面のタブ。 */
export type ExpenseTab = 'review' | 'people' | 'export' | 'settings';
type Overview = Awaited<ReturnType<typeof api.expenses.overview>>;

const client: ExpenseClient = {
  list: (offset) => api.expenses.items(offset), add: (i) => api.expenses.add(i), update: (id, i) => api.expenses.update(id, i), remove: (id) => api.expenses.remove(id),
  submit: (ids, matched) => api.expenses.submit(ids, matched), receipt: (f, o) => api.expenses.receipt(f, o), receiptUrl: (id) => `/v1/expenses/receipts/${encodeURIComponent(id)}`, fare: (q) => api.expenses.fare(q),
  savePasses: (passes) => api.expenses.savePasses(passes),
};

/** 経費の精算の画面。 */
export function Expenses({ tab, onTab, changeKey }: { tab: ExpenseTab | null; onTab: (tab: ExpenseTab | null) => void; changeKey: string }) {
  const [o, setO] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api.expenses.overview().then((r) => { setO(r); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした'))); }, []);
  useEffect(load, [load]);
  if (error) return <p className="error">{error}</p>;
  if (!o) return <p className="muted">読み込み中…</p>;
  const tabs: [ExpenseTab | null, string][] = [
    [null, '自分の経費'], ...(o.officer ? [['review', '確かめる'] as [ExpenseTab, string]] : []), ['people', 'アカウントの無い人'],
    ...(o.officer ? [['export', '会計に渡す'] as [ExpenseTab, string]] : []), ...(o.officer || o.admin ? [['settings', '設定'] as [ExpenseTab, string]] : []),
  ];
  const current = tabs.some(([t]) => t === tab) ? tab : null;
  return (
    <div className="exp">
      <div className="rcp-tabs" role="tablist">
        {tabs.map(([t, label]) => <button key={label} role="tab" aria-selected={current === t} className={current === t ? 'on' : ''} onClick={() => onTab(t)}>{label}</button>)}
      </div>
      {current === null && <ExpenseBoard client={client} categories={o.categories} carRate={o.carRate} scan={o.scan} closing={o.closing} passes={o.passes} people={o.people ?? []} me={o.me} changeKey={changeKey} />}
      {current === 'review' && <Review categories={o.categories} />}
      {current === 'people' && <Outside changeKey={changeKey} />}
      {current === 'export' && <Export />}
      {current === 'settings' && o.settings && <Settings o={o} settings={o.settings} onSaved={load} />}
    </div>
  );
}

/** 状態ごとに、まとめてできること。 */
const ACTIONS: Partial<Record<ExpenseStatus, { label: string; run: (ids: string[]) => Promise<string> }[]>> = {
  submitted: [{ label: '確定する', run: async (ids) => { const r = await api.expenses.confirm(ids); return [`${r.confirmed} 件を確定しました。`, r.skipped].filter(Boolean).join(' '); } }],
  confirmed: [
    { label: '精算済みにする', run: async (ids) => `${(await api.expenses.paid(ids)).count} 件を精算済みにしました。` },
    { label: '確定を取り消す', run: async (ids) => `${(await api.expenses.unconfirm(ids)).count} 件を確認待ちに戻しました。` },
  ],
};
const SEARCH_ALL: ExpenseStatus[] = ['submitted', 'returned', 'confirmed', 'paid', 'withdrawn'];

/** 経費の担当が、人ごとに確かめて確定する画面。 */
function Review({ categories }: { categories: ExpenseCategory[] }) {
  const [status, setStatus] = useState<ExpenseStatus | ''>('submitted');
  const [f, setF] = useState({ q: '', from: '', to: '', min: '', max: '' });
  const [data, setData] = useState<Awaited<ReturnType<typeof api.expenses.review>> | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await api.expenses.review({ status: status || SEARCH_ALL.join(','), ...Object.fromEntries(Object.entries(f).filter(([, x]) => x.trim())) });
      setData(r);
      setPicked((p) => new Set([...p].filter((id) => r.items.some((i) => i.id === id))));
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '読めませんでした') }); }
  }, [status, f]);
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [load]);
  const groups = useMemo(() => {
    const map = new Map<string, { person: ExpensePerson; items: ExpenseItem[] }>();
    for (const i of data?.items ?? []) { const k = `${i.person.kind}:${i.person.id}`; const g = map.get(k) ?? { person: i.person, items: [] }; g.items.push(i); map.set(k, g); }
    return [...map.values()];
  }, [data]);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { setNote({ kind: 'ok', text: await fn() }); setPicked(new Set()); setReason(null); setOpen(null); await load(); } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); } finally { setBusy(false); }
  };
  const toggle = (ids: string[], on: boolean) => setPicked((p) => { const n = new Set(p); for (const id of ids) if (on) n.add(id); else n.delete(id); return n; });
  const ids = [...picked];
  const sum = (list: ExpenseItem[]) => list.reduce((n, i) => n + (i.amount ?? 0), 0);
  const actions = status ? ACTIONS[status] ?? [] : [];
  return (
    <div className="exp-review">
      <div className="row wrap exp-bar">
        <select value={status} aria-label="状態" onChange={(e) => { setStatus(e.target.value as ExpenseStatus | ''); setPicked(new Set()); }}>
          {SEARCH_ALL.map((s) => <option key={s} value={s}>{EXPENSE_STATUS_LABELS[s]}</option>)}
          <option value="">すべて</option>
        </select>
        <input type="search" value={f.q} placeholder="名前・支払先・摘要・番号で探す" aria-label="探す" onChange={(e) => setF({ ...f, q: e.target.value })} />
        <span className="exp-range"><input type="date" value={f.from} aria-label="日付（から）" onChange={(e) => setF({ ...f, from: e.target.value })} />〜<input type="date" value={f.to} aria-label="日付（まで）" onChange={(e) => setF({ ...f, to: e.target.value })} /></span>
        <span className="exp-range"><input inputMode="numeric" value={f.min} placeholder="円" aria-label="額（から）" onChange={(e) => setF({ ...f, min: e.target.value })} />〜<input inputMode="numeric" value={f.max} placeholder="円" aria-label="額（まで）" onChange={(e) => setF({ ...f, max: e.target.value })} /></span>
      </div>
      <ExpenseNoteText note={note} />
      {ids.length > 0 && (
        <div className="exp-submit">
          <span>選んだ経費 <strong>{ids.length} 件・{yen(sum((data?.items ?? []).filter((i) => picked.has(i.id))))}</strong></span>
          <span className="row wrap exp-bar">
            {actions.map((a, n) => <button key={a.label} className={n === 0 ? 'btn' : 'btn ghost'} disabled={busy} onClick={() => void run(() => a.run(ids))}>{a.label}</button>)}
            {status === 'submitted' && <button className="btn ghost" disabled={busy} onClick={() => setReason('')}>差し戻す</button>}
          </span>
          {reason !== null && (
            <form className="row wrap exp-bar exp-wide" onSubmit={(e) => { e.preventDefault(); void run(async () => `${(await api.expenses.giveBack(ids, reason)).count} 件を差し戻しました。`); }}>
              <input autoFocus value={reason} maxLength={EXPENSE_LIMITS.reasonChars} placeholder="差し戻す理由" aria-label="差し戻す理由" onChange={(e) => setReason(e.target.value)} />
              <button className="btn" disabled={busy || !reason.trim()}>差し戻す</button>
              <button type="button" className="btn ghost" onClick={() => setReason(null)}>キャンセル</button>
            </form>
          )}
        </div>
      )}
      {!data && <p className="muted">読み込み中…</p>}
      {data && data.items.length === 0 && <p className="muted">{status === 'submitted' ? '確かめる経費はありません。' : '当たる経費はありません。'}</p>}
      {data && data.total > data.items.length && <p className="exp-warn small">{data.total} 件のうち、新しい {data.items.length} 件を出しています。日付で絞ってください。</p>}
      {groups.map((g) => {
        const clean = g.items.filter((i) => i.flags.length === 0);
        return (
          <section key={`${g.person.kind}:${g.person.id}`} className="exp-month">
            <div className="row wrap exp-bar exp-group">
              <h3>{g.person.name} <span className="muted small">{g.items.length} 件・{yen(sum(g.items))}</span></h3>
              {status === 'confirmed' && data?.payroll && <span className="badge">{data.payroll.ids.includes(g.items[0]!.id) ? `${data.payroll.label}で返す` : '一覧で支払う'}</span>}
              {g.items.length > clean.length && <span className="badge exp-flagged">気になるところ {g.items.length - clean.length} 件</span>}
              <span className="grow" />
              {actions.length > 0 && clean.length > 0 && <button className="btn ghost small" onClick={() => toggle(clean.map((i) => i.id), true)}>{clean.length === g.items.length ? 'すべて選ぶ' : `気になるところの無い ${clean.length} 件を選ぶ`}</button>}
            </div>
            <ul className="exp-list">
              {g.items.map((i) => (
                <li key={i.id} className={`exp-item is-${i.status}${i.flags.length > 0 ? ' is-flagged' : ''}`}>
                  <div className="exp-pickrow">
                    {actions.length > 0 && <input type="checkbox" checked={picked.has(i.id)} aria-label={`${whatOf(i)}を選ぶ`} onChange={(e) => toggle([i.id], e.target.checked)} />}
                    <button className="exp-row" aria-expanded={open === i.id} onClick={() => setOpen(open === i.id ? null : i.id)}>
                      <span className="exp-day">{shortDay(i.date)}</span>
                      <span className="exp-what"><span className="exp-name">{whatOf(i)}</span><span className="small muted">{[categories.find((c) => c.id === i.categoryId)?.label, i.note].filter(Boolean).join('・')}</span></span>
                      <span className="exp-amount">{i.amount === null ? '額なし' : yen(i.amount)}</span>
                      <span className={`badge exp-status is-${i.status}`}>{i.flags.length > 0 ? `気になるところ ${i.flags.filter((f) => f !== 'rule' && f !== 'pass').length + i.checks.length}` : EXPENSE_STATUS_LABELS[i.status]}</span>
                    </button>
                  </div>
                  {open === i.id && <div className="exp-detail"><ExpenseFacts item={i} receiptUrl={client.receiptUrl} /><History id={i.id} /></div>}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** 経費 1 件の操作の記録。 */
function History({ id }: { id: string }) {
  const [list, setList] = useState<{ action: string; by: string; at: string }[] | null>(null);
  return (
    <details className="exp-history" onToggle={(e) => { if (e.currentTarget.open && !list) api.expenses.history(id).then((r) => setList(r.events)).catch(() => setList([])); }}>
      <summary>操作の記録</summary>
      {list ? <ul>{list.map((e, n) => <li key={n}>{new Date(e.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' })} {e.by} {EXPENSE_ACTION_LABELS[e.action] ?? e.action}</li>)}</ul> : <p className="muted small">読み込み中…</p>}
    </details>
  );
}

/** アカウントの無い人に、本人の入力を許す・取り消す画面。 */
function Outside({ changeKey }: { changeKey: string }) {
  const [people, setPeople] = useState<ExpenseOutsidePerson[] | null>(null);
  const [qr, setQr] = useState<{ id: string; name: string; src: string } | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const load = useCallback(() => { api.expenses.outside().then((r) => setPeople(r.people)).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })); }, []);
  useEffect(load, [load, changeKey]);
  const allow = async (p: ExpenseOutsidePerson) => {
    try {
      const r = await api.expenses.allow(p.employeeId);
      setQr({ id: p.employeeId, name: r.name, src: `data:image/svg+xml;utf8,${encodeURIComponent(r.qr)}` });
      setNote(null);
      load();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, 'QR を作れませんでした') }); }
  };
  const revoke = async (p: ExpenseOutsidePerson) => {
    try { await api.expenses.revoke(p.employeeId); setQr(null); setNote({ kind: 'ok', text: `${p.name}さんのスマホからの入力を取り消しました。` }); load(); } catch (e) { setNote({ kind: 'error', text: describeError(e, '取り消せませんでした') }); }
  };
  if (!people) return <><ExpenseNoteText note={note} /><p className="muted">読み込み中…</p></>;
  return (
    <div className="exp-people">
      <ExpenseNoteText note={note} />
      {people.length === 0 && <p className="muted">アカウントの無い人はいません（人事・給与の社員の台帳にいる人が、ここに並びます）。</p>}
      <ul className="exp-list">
        {people.map((p) => (
          <li key={p.employeeId} className="exp-item">
            <div className="row wrap exp-bar exp-outside">
              <span className="exp-name">{p.name}{p.code && <span className="muted small">（{p.code}）</span>}</span>
              <span className="muted small">{p.phone === 'registered' ? `本人のスマホで入れられます${p.lastUsedAt ? `（最後に開いた日 ${shortDay(new Date(Date.parse(p.lastUsedAt) + 9 * 3_600_000).toISOString())}）` : ''}` : p.phone === 'invited' ? 'QR を渡しました（まだ登録していません）' : ''}</span>
              <span className="grow" />
              <button className="btn ghost small" onClick={() => void allow(p)}>{p.phone === 'none' ? '本人に入れてもらう' : '新しい QR を出す'}</button>
              {p.phone !== 'none' && <button className="btn ghost small" onClick={() => void revoke(p)}>取り消す</button>}
            </div>
            {qr?.id === p.employeeId && (
              <div className="exp-qr">
                <img src={qr.src} alt={`${qr.name}さんの登録の QR`} width={200} height={200} />
                <div><p>{qr.name}さんのスマホのカメラで読んでください。</p><p className="muted small">1 回だけ使えます。{EXPENSE_LIMITS.inviteDays} 日で切れます。</p><button className="btn ghost small" onClick={() => { setQr(null); load(); }}>閉じる</button></div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 会計への書き出し。 */
function Export() {
  const [v, setV] = useState({ format: 'yayoi' as ExpenseExportFormat, from: `${today().slice(0, 8)}01`, to: today(), again: false });
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const accounting = v.format === 'yayoi' || v.format === 'moneyforward';
  const run = async () => {
    setBusy(true);
    try { const { name, notes } = await api.expenses.exportFile(v); setNote({ kind: 'ok', text: `「${name}」を書き出しました。${accounting ? '科目と税区分は、取り込む前に会計のシステムで確かめてください。' : ''}${notes.map((n) => `${n}。`).join('')}` }); } catch (e) { setNote({ kind: 'error', text: describeError(e, '書き出せませんでした') }); } finally { setBusy(false); }
  };
  return (
    <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <div className="exp-grid">
        <label className="exp-wide">形<select value={v.format} onChange={(e) => setV({ ...v, format: e.target.value as ExpenseExportFormat })}>{(Object.entries(EXPENSE_EXPORT_LABELS) as [ExpenseExportFormat, string][]).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label>{v.format === 'archive' ? '入れた日' : '経費の日付'}（から）<input type="date" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} /></label>
        <label>{v.format === 'archive' ? '入れた日' : '経費の日付'}（まで）<input type="date" value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} /></label>
      </div>
      {accounting && <label className="exp-check"><input type="checkbox" checked={v.again} onChange={(e) => setV({ ...v, again: e.target.checked })} />前に渡したものも含める</label>}
      <ExpenseNoteText note={note} />
      <div className="row"><button className="btn" disabled={busy || !v.from || !v.to}>{busy ? '書き出しています…' : '書き出す'}</button></div>
    </form>
  );
}

const KIND_LABELS: Record<ExpenseCategory['kind'], string> = { transport: '区間の欄を出す', meal: '相手と人数の欄を出す', lodging: '宿泊', goods: '物', other: 'その他' };

/** 会社の設定（経費の担当・費目と勘定科目・貸方・少額特例・車の額）。 */
function Settings({ o, settings, onSaved }: { o: Overview; settings: ExpensesSettings; onSaved: () => void }) {
  const [v, setV] = useState(() => ({ ...settings, carRate: String(settings.carRate) }));
  const [rules, setRules] = useState(o.rules ?? null);
  const [reading, setReading] = useState(false);
  const [note, setNote] = useState<ExpenseNote>(null);
  // この欄の「保存」で送る中身（スキャナ保存の設定は、下の別の操作で保存する）
  const draft = ({ scan: _scan, ...rest }: typeof v) => rest;
  const setCategory = (n: number, p: Partial<ExpenseCategory>) => setV({ ...v, categories: v.categories.map((c, k) => (k === n ? { ...c, ...p } : c)) });
  const save = async () => {
    await api.expenses.saveSettings({ categories: v.categories, creditAccount: v.creditAccount, smallAmountRule: v.smallAmountRule, carRate: Number(v.carRate) || 0, payout: v.payout, closingDay: v.closingDay, ...(o.admin ? { officerUserIds: v.officerUserIds } : {}) });
    onSaved();
  };
  const users = o.users ?? [];
  return (
    <form className="card exp-form" onSubmit={(e) => e.preventDefault()}>
      <div className="rcp-field"><span>経費の担当（確かめて確定する人）</span>
        <div className="rcp-hosts row wrap">
          {v.officerUserIds.map((id) => <span key={id} className="chip">{users.find((u) => u.id === id)?.name ?? id}{o.admin && <button type="button" className="link" aria-label="外す" onClick={() => setV({ ...v, officerUserIds: v.officerUserIds.filter((x) => x !== id) })}>×</button>}</span>)}
          {v.officerUserIds.length === 0 && <span className="muted small">会社の管理者（{(o.officers ?? []).map((u) => u.name).join('・')}）</span>}
          {o.admin && <select value="" aria-label="担当を足す" onChange={(e) => e.target.value && setV({ ...v, officerUserIds: [...v.officerUserIds, e.target.value] })}><option value="">足す…</option>{users.filter((u) => !v.officerUserIds.includes(u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
        </div>
      </div>
      <div className="table-scroll"><table className="table exp-categories">
        <thead><tr><th>費目</th><th>借方の勘定科目</th><th>入力の欄</th><th /></tr></thead>
        <tbody>
          {v.categories.map((c, n) => (
            <tr key={c.id || `new-${n}`}>
              <td><input value={c.label} maxLength={20} aria-label="費目" onChange={(e) => setCategory(n, { label: e.target.value })} /></td>
              <td><input value={c.account} maxLength={EXPENSE_LIMITS.accountChars} aria-label="勘定科目" onChange={(e) => setCategory(n, { account: e.target.value })} /></td>
              <td><select value={c.kind} aria-label="入力の欄" disabled={c.id === 'transport'} onChange={(e) => setCategory(n, { kind: e.target.value as ExpenseCategory['kind'] })}>{Object.entries(KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
              <td>{c.id !== 'transport' && <button type="button" className="btn ghost small" onClick={() => setV({ ...v, categories: v.categories.filter((_, k) => k !== n) })}>削除</button>}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {v.categories.length < EXPENSE_LIMITS.categoryMax && <div className="row"><button type="button" className="btn ghost small" onClick={() => setV({ ...v, categories: [...v.categories, { id: '', label: '', account: '', kind: 'other' }] })}>費目を足す</button></div>}
      <div className="exp-grid">
        <label>返し方<select value={v.payout} onChange={(e) => setV({ ...v, payout: e.target.value === 'list' ? 'list' : 'payroll' })}><option value="payroll">給与に足す</option><option value="list">一覧で支払う</option></select>
          {settings.payout === 'payroll' && <span className="muted small">{o.payroll ? `次は ${o.payroll}` : 'M2Office で月の給与を確定するまでは、一覧で支払います'}</span>}
        </label>
        <label>締め日<select value={v.closingDay ?? ''} onChange={(e) => setV({ ...v, closingDay: e.target.value ? Number(e.target.value) : null })}><option value="">給与の締め日（無ければ月末）</option>{Array.from({ length: 31 }, (_, n) => <option key={n} value={n + 1}>{n === 30 ? '月末' : `${n + 1} 日`}</option>)}</select></label>
        <label>貸方の勘定科目<input value={v.creditAccount} maxLength={EXPENSE_LIMITS.accountChars} onChange={(e) => setV({ ...v, creditAccount: e.target.value })} /></label>
        <label>車の 1 km あたりの額（円。0 なら計算しない）<input inputMode="decimal" value={v.carRate} onChange={(e) => setV({ ...v, carRate: e.target.value })} /></label>
      </div>
      <label className="exp-check"><input type="checkbox" checked={v.smallAmountRule} onChange={(e) => setV({ ...v, smallAmountRule: e.target.checked })} />1 万円未満の少額特例を使う（基準の期間の売上が 1 億円以下などの会社。2029 年 9 月 30 日まで）</label>
      {rules && (
        <details className="exp-rules">
          <summary>会社の決まりから読み取ったこと <span className="muted small">{rules.rules.length} 件</span></summary>
          {rules.error && <p className="exp-warn small">{rules.error}</p>}
          {rules.rules.length === 0 && !rules.error && <p className="muted small">{rules.readAt ? '「会社の決まり」に、経費の決まりは見つかりませんでした。' : 'まだ読んでいません。'}</p>}
          <ul>{rules.rules.map((r, n) => <li key={n}>{r.text}<q className="small">{r.quote}</q><cite className="small">{r.source}</cite></li>)}</ul>
          <button type="button" className="btn ghost small" disabled={reading} onClick={() => { setReading(true); api.expenses.refreshRules().then(setRules).catch((e) => setNote({ kind: 'error', text: describeError(e, '読み直せませんでした') })).finally(() => setReading(false)); }}>{reading ? '読んでいます…' : '読み直す'}</button>
        </details>
      )}
      <ExpenseNoteText note={note} />
      <div className="row"><SaveButton value={draft(v)} saved={draft({ ...settings, carRate: String(settings.carRate) })} run={save} /></div>
      {o.scanAvailable && <Scan scan={settings.scan} admin={o.admin} onSaved={onSaved} />}
    </form>
  );
}

const SCAN_MARKS = { rule: '規程のひな形を直して、会社の規程にした', readable: '試験の用紙を撮り、4 ポイントの字が読めた', advisor: '税務署に確かめた' } as const;

/** 紙の原本を捨てられるスキャナ保存を使い始める・やめる（管理者だけ。第57.9.1節）。 */
function Scan({ scan, admin, onSaved }: { scan: ExpensesSettings['scan']; admin: boolean; onSaved: () => void }) {
  const [marks, setMarks] = useState({ rule: false, readable: false, advisor: false });
  const [stopping, setStopping] = useState(false);
  const [note, setNote] = useState<ExpenseNote>(null);
  const save = async (enabled: boolean) => {
    try {
      await api.expenses.saveSettings({ scan: { enabled, ...(enabled ? { marks } : {}) } });
      setNote({ kind: 'ok', text: enabled ? '使い始めました。これから入れる領収書に使います。' : 'やめました。これから入れる領収書は、紙を残してください。' });
      setStopping(false);
      setMarks({ rule: false, readable: false, advisor: false });
      onSaved();
    } catch (e) { setNote({ kind: 'error', text: describeError(e, '変えられませんでした') }); }
  };
  return (
    <fieldset className="exp-scan">
      <legend>紙を捨てられるスキャナ保存 <HelpTip article="admin-expenses-scan">決まりを満たした領収書は、紙の原本を捨てられるようにします。法律の決まりを満たしているかは、会社が判断します。</HelpTip></legend>
      {scan.enabled ? (
        <>
          <p className="small">{scan.since ? new Date(scan.since).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' }) : ''} から使っています。</p>
          {admin && !stopping && <div className="row"><button type="button" className="btn ghost small" onClick={() => setStopping(true)}>やめる</button></div>}
          {stopping && (
            <div className="row wrap exp-bar">
              <span className="small">やめると、これから入れる領収書は紙を残すことになります。前に「紙は捨てられます」とした領収書は、画像で残し続けます。</span>
              <button type="button" className="btn small" onClick={() => void save(false)}>やめる</button>
              <button type="button" className="btn ghost small" onClick={() => setStopping(false)}>キャンセル</button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="row"><a className="link" href="/v1/expenses/scan/rules.docx">規程のひな形（Word）</a></div>
          {admin ? (
            <>
              {(Object.entries(SCAN_MARKS) as [keyof typeof marks, string][]).map(([k, l]) => <label key={k} className="exp-check"><input type="checkbox" checked={marks[k]} onChange={(e) => setMarks({ ...marks, [k]: e.target.checked })} />{l}</label>)}
              <div className="row"><button type="button" className="btn small" disabled={!Object.values(marks).every(Boolean)} onClick={() => void save(true)}>使い始める</button></div>
            </>
          ) : <p className="muted small">使い始められるのは、管理者だけです。</p>}
        </>
      )}
      <ExpenseNoteText note={note} />
    </fieldset>
  );
}
