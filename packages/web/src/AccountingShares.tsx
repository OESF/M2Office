/**
 * @file 個人事業会計の「按分」の画面（仕様書 第61.7節）。事業と暮らしの両方に使う支払いの、事業に使う割合と根拠の一覧。
 *
 * 按分は秘書との会話で決めるのが基本で（根拠を聞いて割合を計算する）、ここは一覧と直し・やめるための場所。
 * 割合は、根拠の量（面積・距離・時間）を入れればサーバーが計算する。月の締めで、事業でない分が事業主貸に移る。
 * 経理の担当には、帳簿で確かめること（按分の要りそうな支払い・按分の確かめ直し・源泉所得税・専従者給与。第61.7〜61.9節）も出す。
 */

import { useCallback, useEffect, useState } from 'react';
import { type BkShare, type BkSoleChecks } from '@m2office/shared';
import { api, describeError, type AccountingOverview } from './api.js';
import { AccountSelect } from './AccountingEntry.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

type Row = BkShare & { accountName: string };
interface Draft { id?: string; accountId: string; party: string; label: string; business: string; total: string; businessPct: string; basis: string; fromYear: string }

const EXPENSE = new Set(['sga', 'cogs', 'other-expense']);

/** 按分の一覧と、足す・直す・やめる。 */
export function AccountingShares({ o, onChanged }: { o: AccountingOverview; onChanged: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const [d, setD] = useState<Draft | null>(null);
  const [checks, setChecks] = useState<BkSoleChecks | null>(null);
  const officer = o.roles.officer;
  const load = useCallback(() => {
    if (officer) void api.accounting.soleChecks(Number(checkYear(o.open))).then((r) => setChecks(r.checks)).catch(() => setChecks(null));
    return api.accounting.shares().then((r) => setRows(r.shares)).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') }));
  }, [officer, o.open]);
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
  const year = checkYear(o.open);
  const blank: Draft = { accountId: accounts[0]?.id ?? '', party: '', label: '', business: '', total: '', businessPct: '', basis: '', fromYear: year };
  const whole = (accountId: string, party: string, label: string) => run(async () => {
    await api.accounting.saveShare({ accountId, party, label, businessPct: 100, basis: '全額を事業に使う', fromYear: Number(year) });
    return `「${label}」は全額を事業にしました。`;
  });
  return (
    <div className="exp-board">
      <ExpenseNoteText note={note} />
      {officer && checks && <Checks c={checks} busy={busy} rows={rows ?? []}
        onShare={(h) => setD({ ...blank, accountId: h.accountId, party: h.party, label: h.party || h.accountName })}
        onWhole={(h) => void whole(h.accountId, h.party, h.party || h.accountName)}
        onEdit={(id) => { const r = rows?.find((x) => x.id === id); if (r) setD({ accountId: r.accountId, party: r.party, label: r.label, business: '', total: '', businessPct: String(r.businessPct), basis: r.basis, fromYear: year }); }} />}
      <section className="exp-month">
        <h3>按分</h3>
        {rows && rows.length === 0 && <p className="muted small">まだありません。</p>}
        <ul className="exp-list">
          {(rows ?? []).map((r) => (
            <li key={r.id} className="exp-item exp-outside"><div className="row wrap exp-bar">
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

/** 按分を決める年。まだ締めていない最初の月の年（1〜3 月に前の年の決算をしている間は前の年）。 */
function checkYear(open: string | null | undefined): string {
  const now = today().slice(0, 4);
  return open && open.slice(0, 4) < now ? open.slice(0, 4) : now;
}

type Hint = BkSoleChecks['hints'][number];

/** 帳簿で確かめること。何も無ければ出さない。 */
function Checks({ c, busy, rows, onShare, onWhole, onEdit }: { c: BkSoleChecks; busy: boolean; rows: Row[]; onShare: (h: Hint) => void; onWhole: (h: Hint) => void; onEdit: (shareId: string) => void }) {
  const any = c.hints.length + c.recheck.length + c.withholding.length + c.payer.length + c.family.length > 0 || c.familyUndeclared;
  if (!any) return null;
  return (
    <section className="exp-month">
      <h3>{c.year} 年の確かめること</h3>
      {c.hints.length > 0 && (
        <ul className="exp-list" aria-label="按分が要りそうな支払い">{c.hints.map((h) => (
          <li key={`${h.accountId}|${h.party}`} className="exp-item exp-outside">
            <div className="row wrap exp-bar">
              <span className="exp-name">{h.party || h.accountName}</span><span className="muted small">{h.accountName}</span><span className="grow" /><span className="exp-amount">{yen(h.amount)}</span>
              <button className="btn ghost small" disabled={busy} onClick={() => onShare(h)}>按分を決める</button>
              <button className="link small" disabled={busy} onClick={() => onWhole(h)}>全額が事業</button>
            </div>
            <p className="small">{h.question}</p>
          </li>
        ))}</ul>
      )}
      {c.recheck.length > 0 && <ul className="bk-checks">{c.recheck.map((r) => <li key={r.shareId} className="is-warn">「{r.label}」: {r.reason}{rows.some((x) => x.id === r.shareId) && <> <button className="link small" onClick={() => onEdit(r.shareId)}>{c.year} 年の按分を決める</button></>}</li>)}</ul>}
      {c.withholding.length > 0 && (
        <div className="table-scroll"><table className="table bk-table" aria-label="報酬から引かれた源泉所得税">
          <thead><tr><th>報酬を払った相手</th><th className="num">入金</th><th className="num">引かれた源泉所得税</th></tr></thead>
          <tbody>{c.withholding.map((w) => <tr key={w.party}><th scope="row">{w.party || '（相手なし）'}</th><td className="num">{yen(w.received)}</td><td className="num">{yen(w.withheld)}</td></tr>)}</tbody>
        </table><p className="muted small">支払調書が届いたら、額を見比べてください。</p></div>
      )}
      {c.payer.length > 0 && <ul className="bk-checks" aria-label="源泉徴収が要りそうな支払い">{c.payer.map((p) => <li key={p.entryId} className="is-warn">{p.date} {p.party} {yen(p.amount)}: 給与を払っている事業者は、この報酬から源泉所得税を引いて、翌月 10 日までに納めます</li>)}</ul>}
      {c.family.length > 0 && <ul className="bk-checks">{c.family.map((f) => <li key={f.month} className="is-warn">{f.month.replace('-', ' 年 ')} 月の専従者給与 {yen(f.paid)}は、届け出た {yen(f.declared)}を超えています。超えた {yen(f.over)}は事業主貸にしました</li>)}</ul>}
      {c.familyUndeclared && <p className="exp-warn small">家族の従業員に給与を払っています。税務署に届け出た額を「設定」に入れると、その額までを専従者給与にします。</p>}
    </section>
  );
}
