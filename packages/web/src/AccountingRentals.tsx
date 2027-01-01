/**
 * @file 個人事業会計の「不動産」の画面（仕様書 第61.22.5節）。貸している物件と借りている人・物件ごとの収支・家賃の確かめ・仕訳がどちらの分か。
 *
 * 契約書の写真を渡せば、物件と借りている人が入る。仕訳の見分けは自動で、人に聞くのは、決まらなかったものだけ。額はサーバーが計算したものをそのまま出す。
 */

import { useCallback, useEffect, useState } from 'react';
import { BK_RENTAL_KINDS, BK_RENTAL_LIMITS, BK_RENTAL_USES, type BkLease, type BkRental, type BkRentalKind, type BkRentalUse, type BkSoleAnswers } from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { api, describeError, type AccountingEntryDetail, type AccountingOverview, type AccountingRentalsView } from './api.js';
import { FilePick } from './AccountingReturnParts.js';
import { ExpenseNoteText, shortDay, today, yen, type ExpenseNote } from './ExpenseForm.js';
import { SaveButton } from './save.js';

const signed = (n: number): string => (n < 0 ? `△${yen(-n)}` : yen(n));
const digits = (s: string): number => Number(s.normalize('NFKC').replace(/[^\d]/g, '') || 0);
const live = (l: BkLease, month: string): boolean => (!l.from || l.from <= month) && (!l.to || l.to >= month);
const rentOf = (l: BkLease, month: string): number => l.rents.filter((r) => r.from <= month).at(-1)?.amount ?? l.rents[0]?.amount ?? 0;
const newLease = (kind: BkRentalKind): BkLease => ({ id: crypto.randomUUID(), tenant: '', room: '', use: kind === 'shop' || kind === 'parking' ? 'other' : 'home', area: null, from: null, to: null, rents: [], keyMoney: 0, deposit: 0 });
type Draft = Omit<BkRental, 'id' | 'sort' | 'active'> & { id?: string };
const NEW: Draft = { name: '', kind: 'apartment', address: '', count: 1, leases: [], assetIds: [], loan: null };

/** 不動産の画面（経理の担当だけ）。 */
export function AccountingRentals({ o, changeKey, onChanged, onTab }: { o: AccountingOverview; changeKey: string; onChanged: () => void; onTab: (t: AccountingTab) => void }) {
  const [v, setV] = useState<AccountingRentalsView | null>(null);
  const [year, setYear] = useState<number | undefined>();
  const [edit, setEdit] = useState<Draft | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback((y?: number) => api.accounting.rentals(y).then((r) => setV(r.rentals)).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })), []);
  useEffect(() => { void load(year); }, [load, year, changeKey]);
  const run = async (fail: string, fn: () => Promise<string>) => {
    setBusy(true); setNote(null);
    try { const text = await fn(); setNote({ kind: 'ok', text }); await load(year); onChanged(); } catch (e) { setNote({ kind: 'error', text: describeError(e, fail) }); } finally { setBusy(false); }
  };
  const marked = (n: number) => (n > 0 ? `仕訳 ${n} 件を見分けました。` : '');
  const contract = (files: File[]) => run('契約書を読み取れませんでした', async () => {
    const out: string[] = [];
    for (const f of files) {
      const r = await api.accounting.readLease(f);
      out.push(`「${r.rental.name}」に${r.lease.tenant || '契約'}${r.lease.rents.length > 0 ? `（月 ${yen(r.lease.rents.at(-1)!.amount)}）` : ''}を${r.added ? '足しました' : '直しました'}。${marked(r.marked)}${r.asks.length > 0 ? `入れてください: ${r.asks.join('・')}。` : ''}`);
    }
    return out.join(' ');
  });
  if (!v) return <><ExpenseNoteText note={note} />{!note && <p className="muted">読み込み中…</p>}</>;
  const first = Number((o.settings.startMonth ?? today()).slice(0, 4));
  const years = Array.from({ length: Math.max(1, Number(today().slice(0, 4)) - first + 1) }, (_, k) => first + k).reverse();
  const month = v.year === Number(today().slice(0, 4)) ? today().slice(0, 7) : `${v.year}-12`;
  const result = new Map(v.results.map((r) => [r.id, r]));
  const rest = v.results.filter((r) => !v.rentals.some((x) => x.id === r.id));
  const answer = (p: Partial<BkSoleAnswers>) => run('保存できませんでした', async () => { await api.accounting.answerSole(v.year, p); return '保存しました。'; });
  return (
    <div className="exp-review">
      <div className="row wrap exp-bar">
        {v.rentals.length > 0 && <label>年<select value={v.year} onChange={(e) => setYear(Number(e.target.value))}>{years.map((y) => <option key={y} value={y}>{y} 年</option>)}</select></label>}
        {v.property && <span className="exp-name">所得 {signed(v.property.income)}</span>}
        <span className="grow" />
        <FilePick label={busy ? '読み取っています…' : '契約書を読み込む'} accept="image/jpeg,image/png,image/webp,application/pdf" multiple busy={busy} onFiles={(f) => void contract(f)} />
        <button className="btn ghost small" disabled={busy || !!edit} onClick={() => setEdit(NEW)}>物件を足す</button>
      </div>
      <ExpenseNoteText note={note} />
      {edit && !edit.id && <RentalForm start={edit} assets={v.assets} taken={v.rentals.flatMap((r) => r.assetIds)} onClose={() => setEdit(null)} onSaved={async (n) => { setEdit(null); await run('読めませんでした', async () => `物件を足しました。${marked(n)}`); }} />}
      {v.property && v.property.lacks.length > 0 && <ul className="bk-checks" aria-label="入れること">{v.property.lacks.map((x) => <li key={x} className="is-warn">{x}</li>)}</ul>}
      {v.gaps.length > 0 && <ul className="bk-checks" aria-label="契約の家賃より入金が少ない人">{v.gaps.map((g) => <li key={`${g.rentalId}${g.tenant}`} className="is-warn">{g.rental} {g.tenant}: 契約の家賃 {yen(g.expected)}、入金 {yen(g.received)}（足りない額 {yen(g.expected - g.received)}）</li>)}</ul>}
      {v.loose.length > 0 && (
        <section className="card exp-form">
          <h3>不動産の分か、事業の分か（{v.loose.length}）</h3>
          <ul className="exp-list">{v.loose.slice(0, 20).map((e) => <LooseRow key={e.id} e={e} rentals={v.rentals.filter((r) => r.active)} busy={busy} onPick={(target) => void run('決められませんでした', async () => { const r = await api.accounting.markRental(e.id, { target }); return `「${e.party || e.memo}」を「${r.text}」にしました。${r.more > 0 ? `ほかの ${r.more} 件も決まりました。` : ''}`; })} />)}</ul>
        </section>
      )}
      <ul className="exp-list">{v.rentals.map((r) => {
        const x = result.get(r.id);
        const now = r.leases.filter((l) => live(l, month));
        return (
          <li key={r.id} className="exp-item">
            {edit && edit.id === r.id
              ? <RentalForm start={edit} assets={v.assets} taken={v.rentals.filter((y) => y.id !== r.id).flatMap((y) => y.assetIds)} onClose={() => setEdit(null)} onSaved={async (n) => { setEdit(null); await run('読めませんでした', async () => `保存しました。${marked(n)}`); }}
                onDelete={async () => { const d = await api.accounting.deleteRental(r.id); setEdit(null); await run('読めませんでした', async () => (d.kept ? '帳簿に使っているので、「貸すのをやめた」にしました。' : '削除しました。')); }} />
              : (
                <div className="exp-outside bk-unit-row">
                  <div className="row wrap exp-bar">
                    <span className="exp-name">{r.name}</span><span className="muted small">{BK_RENTAL_KINDS[r.kind]}{r.address && r.address !== r.name ? `・${r.address}` : ''}{r.active ? '' : '・貸すのをやめた'}</span><span className="grow" />
                    {r.active && r.kind !== 'house' && <span className="small">契約中 {Math.min(now.length, r.count)} / {r.count}</span>}
                    <button className="link small" disabled={busy || !!edit} aria-label={`${r.name}を直す`} onClick={() => setEdit(r)}>直す</button>
                  </div>
                  {x && <p className="small">収入 {yen(x.revenue)}・経費 {yen(x.costs)}・差引 <strong>{signed(x.profit)}</strong></p>}
                  {now.length > 0 && <ul className="bk-checks small">{now.map((l) => <li key={l.id}>{[l.room, l.tenant].filter(Boolean).join(' ') || '名前なし'}　月 {yen(rentOf(l, month))}{l.deposit > 0 ? `・敷金 ${yen(l.deposit)}` : ''}{l.to ? `・${l.to.replace('-', ' 年 ').replace(/ 0/, ' ')} 月まで` : ''}</li>)}</ul>}
                </div>
              )}
          </li>
        );
      })}</ul>
      {rest.map((r) => <p key={r.id} className="small">{r.name}: 収入 {yen(r.revenue)}・経費 {yen(r.costs)}・差引 {signed(r.profit)}</p>)}
      {v.rentals.length > 0 && (
        <section className="card exp-form">
          <div className="exp-grid">
            <label>貸している規模<select value={v.answers.rentalScale} disabled={busy} onChange={(e) => void answer({ rentalScale: e.target.value as BkSoleAnswers['rentalScale'] })}><option value="auto">物件の数から決める</option><option value="business">事業としての規模</option><option value="small">事業としての規模ではない</option></select></label>
            <label>ほかの事業<select value={v.answers.rentalOnly} disabled={busy} onChange={(e) => void answer({ rentalOnly: e.target.value as BkSoleAnswers['rentalOnly'] })}><option value="auto">帳簿から決める</option><option value="only">不動産だけ</option><option value="both">事業もある</option></select></label>
          </div>
          {v.property && <p className="small muted">{v.property.scale.why}</p>}
          <div className="row"><button className="btn ghost small" onClick={() => onTab('statement')}>決算書を開く</button></div>
        </section>
      )}
      {v.rules.length > 0 && <details className="exp-rules"><summary>相手の覚え（{v.rules.length}）</summary><ul className="bk-checks small">{v.rules.map((r) => <li key={r.key}>{r.name} → {r.text} <button className="link small" disabled={busy} aria-label={`${r.name}の覚えを削除`} onClick={() => void run('削除できませんでした', async () => { await api.accounting.forgetRental(r.key); return '覚えを削除しました。'; })}>削除</button></li>)}</ul></details>}
    </div>
  );
}

/** 決まらなかった仕訳 1 つ。選ぶと、同じ相手にも付く。 */
function LooseRow({ e, rentals, busy, onPick }: { e: AccountingRentalsView['loose'][number]; rentals: BkRental[]; busy: boolean; onPick: (target: string) => void }) {
  return (
    <li className="exp-item"><div className="exp-outside bk-unit-row"><div className="row wrap exp-bar">
      <span className="exp-day">{shortDay(e.date)}</span><span>{[e.party, e.memo].filter((x, n, a) => x && a.indexOf(x) === n).join(' ') || e.account}</span><span className="muted small">{e.account} {yen(e.amount)}</span><span className="grow" />
      <select value="" disabled={busy} aria-label={`${e.party || e.memo || e.account}は、どちらの分か`} onChange={(x) => x.target.value && onPick(x.target.value === 'own' ? '' : x.target.value)}>
        <option value="">選ぶ…</option><option value="own">事業の分</option>{rentals.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}<option value="all">不動産の共通</option>
      </select>
    </div></div></li>
  );
}

const Yen = ({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) => <label>{label}<input inputMode="numeric" value={value === 0 ? '' : value.toLocaleString('ja-JP')} placeholder="0" onChange={(e) => onChange(digits(e.target.value))} /></label>;
const Month = ({ label, value, onChange }: { label: string; value: string | null; onChange: (m: string | null) => void }) => <label>{label}<input type="month" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} /></label>;

/** 物件 1 つを入れる欄。 */
function RentalForm({ start, assets, taken, onSaved, onClose, onDelete }: { start: Draft; assets: { id: string; name: string }[]; taken: string[]; onSaved: (marked: number) => Promise<void>; onClose: () => void; onDelete?: () => Promise<void> }) {
  const [d, setD] = useState<Draft>(start);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const set = (p: Partial<Draft>) => setD({ ...d, ...p });
  const lease = (id: string, p: Partial<BkLease>) => set({ leases: d.leases.map((l) => (l.id === id ? { ...l, ...p } : l)) });
  const free = assets.filter((a) => !taken.includes(a.id));
  const save = async () => { const r = await api.accounting.saveRental({ ...d, leases: d.leases.map((l) => ({ ...l, rents: l.rents.map((x, n) => (n === 0 && !x.from ? { ...x, from: l.from ?? '' } : x)).filter((x) => x.amount > 0) })) }); await onSaved(r.marked); };
  return (
    <form className="card exp-form" onSubmit={(e) => e.preventDefault()}>
      <div className="exp-grid">
        <label>種類<select value={d.kind} onChange={(e) => set({ kind: e.target.value as BkRentalKind })}>{Object.entries(BK_RENTAL_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label>物件の名前<input value={d.name} maxLength={BK_RENTAL_LIMITS.nameChars} placeholder="みどり荘" onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="exp-wide">所在地<input value={d.address} maxLength={BK_RENTAL_LIMITS.addressChars} onChange={(e) => set({ address: e.target.value })} /></label>
        <label>{d.kind === 'house' ? '棟の数' : d.kind === 'parking' ? '台数' : d.kind === 'land' ? '契約の数' : '部屋の数（空きも入れる）'}<input inputMode="numeric" value={d.count || ''} onChange={(e) => set({ count: digits(e.target.value) })} /></label>
      </div>
      {d.leases.map((l, n) => (
        <fieldset key={l.id} className="bk-options"><legend>{l.tenant || `借りている人 ${n + 1}`}</legend>
          <div className="exp-grid">
            <label>借りている人<input value={l.tenant} maxLength={BK_RENTAL_LIMITS.tenantChars} onChange={(e) => lease(l.id, { tenant: e.target.value })} /></label>
            {d.kind !== 'house' && <label>部屋か区画<input value={l.room} maxLength={BK_RENTAL_LIMITS.roomChars} onChange={(e) => lease(l.id, { room: e.target.value })} /></label>}
            <label>用途<select value={l.use} onChange={(e) => lease(l.id, { use: e.target.value as BkRentalUse })}>{Object.entries(BK_RENTAL_USES).map(([k, x]) => <option key={k} value={k}>{x}</option>)}</select></label>
            <label>広さ（㎡）<input inputMode="decimal" defaultValue={l.area ?? ''} onChange={(e) => { const x = Number(e.target.value.normalize('NFKC')); lease(l.id, { area: x > 0 ? x : null }); }} /></label>
            <Month label="契約の始まり" value={l.from} onChange={(from) => lease(l.id, { from })} /><Month label="契約の終わり" value={l.to} onChange={(to) => lease(l.id, { to })} />
            {(l.rents.length === 0 ? [{ from: '', amount: 0 }] : l.rents).map((r, k) => {
              const put = (p: Partial<typeof r>) => lease(l.id, { rents: l.rents.length === 0 ? [{ ...r, ...p }] : l.rents.map((x, m) => (m === k ? { ...x, ...p } : x)) });
              return k === 0 ? <Yen key={k} label="月の家賃（共益費も入れる）" value={r.amount} onChange={(amount) => put({ amount })} /> : [<Month key={`${k}m`} label="家賃が変わった月" value={r.from} onChange={(from) => put({ from: from ?? '' })} />, <Yen key={`${k}y`} label="変わった後の家賃" value={r.amount} onChange={(amount) => put({ amount })} />];
            })}
            <Yen label="受け取った礼金（返さない）" value={l.keyMoney} onChange={(keyMoney) => lease(l.id, { keyMoney })} /><Yen label="預かった敷金" value={l.deposit} onChange={(deposit) => lease(l.id, { deposit })} />
          </div>
          <div className="row">
            {l.rents.length > 0 && l.rents.length < BK_RENTAL_LIMITS.rents && <button type="button" className="link small" onClick={() => lease(l.id, { rents: [...l.rents, { from: today().slice(0, 7), amount: 0 }] })}>家賃が変わった</button>}
            <button type="button" className="link small" onClick={() => set({ leases: d.leases.filter((x) => x.id !== l.id) })}>この契約を削除</button>
          </div>
        </fieldset>
      ))}
      <div className="row"><button type="button" className="btn ghost small" disabled={d.leases.length >= BK_RENTAL_LIMITS.leases} onClick={() => set({ leases: [...d.leases, newLease(d.kind)] })}>借りている人を足す</button></div>
      {free.length > 0 && <fieldset className="bk-options"><legend>貸している建物や設備（固定資産の台帳）</legend>{free.map((a) => <label key={a.id} className="exp-check"><input type="checkbox" checked={d.assetIds.includes(a.id)} onChange={(e) => set({ assetIds: e.target.checked ? [...d.assetIds, a.id] : d.assetIds.filter((x) => x !== a.id) })} />{a.name}</label>)}</fieldset>}
      <label className="exp-check"><input type="checkbox" checked={!!d.loan} onChange={(e) => set({ loan: e.target.checked ? { total: 0, building: 0 } : null })} />ローンで買った</label>
      {d.loan && <div className="exp-grid"><Yen label="借りた額" value={d.loan.total} onChange={(total) => set({ loan: { ...d.loan!, total } })} /><Yen label="建物の代金（土地だけなら 0）" value={d.loan.building} onChange={(building) => set({ loan: { ...d.loan!, building } })} /></div>}
      {error && <p className="error small">{error}</p>}
      <div className="row wrap">
        <SaveButton value={d} run={save} disabled={!d.name.trim() && !d.address.trim()} /><button type="button" className="btn ghost small" onClick={onClose}>閉じる</button><span className="grow" />
        {onDelete && (asking
          ? <><button type="button" className="btn danger small" onClick={() => void onDelete().catch((e) => setError(describeError(e, '削除できませんでした')))}>削除</button><button type="button" className="btn ghost small" onClick={() => setAsking(false)}>キャンセル</button></>
          : <button type="button" className="link small" onClick={() => setAsking(true)}>物件を削除</button>)}
      </div>
    </form>
  );
}

/** 仕訳の中身に出す、不動産の分か事業の分かの欄。締めた月の仕訳でも決められる。 */
export function EntryRental({ d, onSaved }: { d: AccountingEntryDetail; onSaved: (text: string) => void }) {
  const r = d.rental!;
  const [target, setTarget] = useState(r.target ?? '?');
  const [leaseId, setLeaseId] = useState(r.leaseId);
  const [pct, setPct] = useState(String(r.pct));
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const leases = r.options.find((x) => x.id === target)?.leases ?? [];
  const save = async () => {
    setBusy(true); setError('');
    try {
      const x = await api.accounting.markRental(d.entry.id, { target, leaseId, pct: digits(pct), remember });
      onSaved(`「${x.text}」にしました。${x.more > 0 ? `ほかの ${x.more} 件も決まりました。` : ''}`);
    } catch (e) { setError(describeError(e, '決められませんでした')); } finally { setBusy(false); }
  };
  return (
    <form className="exp-form bk-unit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="row wrap exp-bar">
        <label>どちらの分か<select value={target} onChange={(e) => { setTarget(e.target.value); setLeaseId(''); }}>{r.target === null && <option value="?">選ぶ…</option>}{r.options.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        {leases.length > 0 && <label>契約<select value={leaseId} onChange={(e) => setLeaseId(e.target.value)}><option value="">—</option>{leases.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
        {target !== '' && target !== '?' && <label>不動産の分（%）<input inputMode="numeric" size={4} value={pct} onChange={(e) => setPct(e.target.value)} /></label>}
        <span className="muted small">いまは {r.text}{r.by && `（${r.by}）`}{r.why && `・${r.why}`}</span>
      </div>
      {d.entry.party && <label className="exp-check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />次から同じ相手に使う</label>}
      {error && <p className="error small">{error}</p>}
      <div className="row"><button className="btn ghost small" disabled={busy || target === '?'}>決める</button></div>
    </form>
  );
}
