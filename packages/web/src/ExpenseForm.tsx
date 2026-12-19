/**
 * @file 経費を入れる部品（仕様書 第57.4〜57.6節）。領収書を撮る・交通費を入れる・手で入れる・一覧・まとめて出す。
 *
 * 利用者の画面（`Expenses.tsx`）と、アカウントの無い人のスマホのページ（`ExpenseEntry.tsx`）が同じ部品を使う。
 * 送り先の違いは {@link ExpenseClient} で受ける。額の計算と点検はサーバーが行い、画面は見込みの額を出すだけ。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  EXPENSE_FARE_SOURCE_LABELS, EXPENSE_FLAG_LABELS, EXPENSE_LIMITS, EXPENSE_STATUS_LABELS, expenseMapUrl, expenseRouteAmount,
  type ExpenseCategory, type ExpenseFareResult, type ExpenseItem, type ExpensePass, type ExpensePerson, type ExpenseStatus,
} from '@m2office/shared';
import { shrinkPhoto } from './photo.js';

/** 経費の送り先（利用者の API か、スマホのページの API）。 */
export interface ExpenseClient {
  list(offset: number): Promise<{ items: ExpenseItem[]; total: number }>;
  add(input: Record<string, unknown>): Promise<{ item: ExpenseItem }>;
  update(id: string, input: Record<string, unknown>): Promise<{ item: ExpenseItem }>;
  remove(id: string): Promise<{ removed: 'deleted' | 'withdrawn' }>;
  submit(ids: string[]): Promise<{ submitted: number; left: { id: string; reason: string }[] }>;
  receipt(file: Blob, opts: { itemId?: string; person?: ExpensePerson }): Promise<{ item: ExpenseItem; message: string }>;
  receiptUrl(id: string): string;
  savePasses(passes: ExpensePass[]): Promise<{ passes: ExpensePass[]; message: string }>;
  fare(q: { from: string; to: string; via: string; date: string; fresh?: boolean }): Promise<ExpenseFareResult>;
}

/** 費目（スマホのページには勘定科目を渡さない）。 */
export type ExpenseCategoryView = Omit<ExpenseCategory, 'account'>;

/** 画面の知らせ。 */
export type ExpenseNote = { kind: 'ok' | 'error'; text: string } | null;
/** 知らせの 1 行。 */
export function ExpenseNoteText({ note }: { note: ExpenseNote }) {
  return note ? <p className={`exp-note is-${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p> : null;
}

/** 円の書き方。 */
export const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
/** 日本時間の今日（YYYY-MM-DD）。 */
export const today = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
/** 日付の短い書き方（12/18）。 */
export const shortDay = (d: string | null) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '日付なし');
/** 区間か支払先の言葉。 */
export const whatOf = (i: ExpenseItem) => (i.route ? `${i.route.from || '？'} → ${i.route.to || '？'}${i.route.roundTrip ? '（往復）' : ''}` : i.payee || '支払先なし');
const editable = (s: ExpenseStatus) => s === 'draft' || s === 'returned';

/** 領収書を送れる大きさにする（向きを画素に直し、撮った場所の情報を除く。PDF はそのまま）。 */
async function prepare(file: File): Promise<Blob> {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name) ? file : shrinkPhoto(file, EXPENSE_LIMITS.receiptLongSide, 0.92);
}

/** 経費の一覧と入力。 */
export function ExpenseBoard({ client, categories, carRate, closing, passes, people = [], me, changeKey = '' }: {
  client: ExpenseClient;
  categories: ExpenseCategoryView[];
  carRate: number;
  /** 次の締め日（YYYY-MM-DD） */
  closing: string;
  /** 本人の定期の区間 */
  passes: ExpensePass[];
  /** 代わりに入れられる人。空なら本人だけ */
  people?: ExpensePerson[];
  /** 本人の利用者 ID（代わりに入れたものに名前を添えるため） */
  me?: string;
  /** 変わったら読み直す値 */
  changeKey?: string;
}) {
  const [items, setItems] = useState<ExpenseItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState<ExpenseItem | 'route' | 'plain' | null>(null);
  const [person, setPerson] = useState('');

  const load = useCallback(async () => {
    try { const r = await client.list(0); setItems(r.items); setTotal(r.total); } catch (e) { setItems((x) => x ?? []); setNote({ kind: 'error', text: errorText(e, '読めませんでした') }); }
  }, [client]);
  useEffect(() => { void load(); }, [load, changeKey]);
  const more = async () => {
    try { const r = await client.list(items?.length ?? 0); setItems([...(items ?? []), ...r.items]); setTotal(r.total); } catch (e) { setNote({ kind: 'error', text: errorText(e, '読めませんでした') }); }
  };

  const who = people.find((p) => `${p.kind}:${p.id}` === person);
  const sendReceipts = async (files: FileList | null) => {
    const list = files ? Array.from(files) : [];
    const messages: string[] = [];
    let done = 0;
    let last: ExpenseItem | null = null;
    for (const [n, f] of list.entries()) {
      setBusy(list.length > 1 ? `${list.length} 枚中 ${n + 1} 枚めを読み取っています…` : '読み取っています…');
      try {
        const r = await client.receipt(await prepare(f), who ? { person: who } : {});
        done += 1;
        last = r.item;
        if (r.message) messages.push(r.message);
      } catch (e) { messages.push(`${f.name}: ${errorText(e, '送れませんでした')}`); }
    }
    setBusy('');
    await load();
    if (list.length === 1 && last) setOpen(last);
    setNote({ kind: done === list.length ? 'ok' : 'error', text: [done > 0 ? `${done} 枚を保管しました。紙の原本は捨てないでください。` : '', ...new Set(messages)].filter(Boolean).join(' ') });
  };

  const waiting = (items ?? []).filter((i) => editable(i.status));
  const ready = waiting.filter((i) => i.date && i.amount !== null);
  const submit = async () => {
    setBusy('出しています…');
    try {
      const r = await client.submit(ready.map((i) => i.id));
      const names = new Map(ready.map((i) => [i.id, whatOf(i)]));
      setNote({ kind: r.left.length > 0 ? 'error' : 'ok', text: [`${r.submitted} 件を出しました。`, ...r.left.map((l) => `${names.get(l.id) ?? ''}: ${l.reason}`)].join(' ') });
      setOpen(null);
      await load();
    } catch (e) { setNote({ kind: 'error', text: errorText(e, '出せませんでした') }); } finally { setBusy(''); }
  };
  const remove = async (i: ExpenseItem) => {
    try {
      const r = await client.remove(i.id);
      setNote({ kind: 'ok', text: r.removed === 'deleted' ? '削除しました。' : '取り下げました。' });
      setOpen(null);
      await load();
    } catch (e) { setNote({ kind: 'error', text: errorText(e, '削除できませんでした') }); }
  };
  const saved = async (text: string) => { setOpen(null); setNote({ kind: 'ok', text }); await load(); };

  const months = useMemo(() => {
    const map = new Map<string, ExpenseItem[]>();
    for (const i of items ?? []) { const k = i.date?.slice(0, 7) ?? ''; map.set(k, [...(map.get(k) ?? []), i]); }
    return [...map.entries()];
  }, [items]);

  return (
    <div className="exp-board">
      <div className="row wrap exp-bar">
        <label className={`btn exp-pick${busy ? ' is-busy' : ''}`}>領収書を撮る・選ぶ
          <input type="file" accept="image/*,application/pdf" multiple disabled={!!busy} onChange={(e) => { void sendReceipts(e.target.files); e.target.value = ''; }} />
        </label>
        <button className="btn ghost" onClick={() => { setNote(null); setOpen('route'); }}>交通費を入れる</button>
        <button className="btn ghost" onClick={() => { setNote(null); setOpen('plain'); }}>手で入れる</button>
        {people.length > 0 && (
          <label className="exp-person">立て替えた人
            <select value={person} onChange={(e) => setPerson(e.target.value)}>
              <option value="">自分</option>
              {people.map((p) => <option key={`${p.kind}:${p.id}`} value={`${p.kind}:${p.id}`}>{p.name}</option>)}
            </select>
          </label>
        )}
      </div>
      {busy && <p className="muted" role="status">{busy}</p>}
      <ExpenseNoteText note={note} />
      {(open === 'route' || open === 'plain') && (
        <ExpenseEditor key={open} client={client} categories={categories} carRate={carRate} item={null} start={open} person={who ?? null} onCancel={() => setOpen(null)} onSaved={saved} />
      )}
      {ready.length > 0 && (
        <div className="exp-submit">
          <span>まだ出していない経費 <strong>{ready.length} 件・{yen(ready.reduce((n, i) => n + i.amount!, 0))}</strong>{waiting.length > ready.length && <span className="muted small">（ほかに、日付か額の無いもの {waiting.length - ready.length} 件）</span>} <span className="muted small">締め日 {shortDay(closing)}</span></span>
          <button className="btn" disabled={!!busy} onClick={() => void submit()}>まとめて出す</button>
        </div>
      )}
      {!items && <p className="muted">読み込み中…</p>}
      {items && items.length === 0 && !open && <p className="muted">経費はまだありません。</p>}
      {months.map(([m, list]) => (
        <section key={m} className="exp-month">
          <h3>{m ? `${Number(m.slice(0, 4))} 年 ${Number(m.slice(5))} 月` : '日付なし'} <span className="muted small">{yen(list.filter((i) => i.status !== 'withdrawn').reduce((n, i) => n + (i.amount ?? 0), 0))}</span></h3>
          <ul className="exp-list">
            {list.map((i) => (
              <li key={i.id} className={`exp-item is-${i.status}`}>
                <button className="exp-row" aria-expanded={open !== null && typeof open === 'object' && open.id === i.id} onClick={() => { setNote(null); setOpen(typeof open === 'object' && open?.id === i.id ? null : i); }}>
                  <span className="exp-day">{shortDay(i.date)}</span>
                  <span className="exp-what">
                    <span className="exp-name">{whatOf(i)}</span>
                    <span className="small muted">{[categories.find((c) => c.id === i.categoryId)?.label, me && !(i.person.kind === 'user' && i.person.id === me) ? `${i.person.name}さんの分` : '', i.note].filter(Boolean).join('・')}</span>
                  </span>
                  <span className="exp-amount">{i.amount === null ? '額なし' : yen(i.amount)}</span>
                  <span className={`badge exp-status is-${i.status}`}>{EXPENSE_STATUS_LABELS[i.status]}</span>
                </button>
                {i.status === 'returned' && i.returnReason && <p className="exp-reason">差し戻しの理由: {i.returnReason}</p>}
                {typeof open === 'object' && open?.id === i.id && (editable(i.status)
                  ? <ExpenseEditor client={client} categories={categories} carRate={carRate} item={i} start="plain" person={null} onCancel={() => setOpen(null)} onSaved={saved} onRemove={() => void remove(i)} onReceipt={(x) => { setItems((all) => (all ?? []).map((y) => (y.id === x.id ? x : y))); setOpen(x); }} />
                  : (
                    <div className="exp-detail">
                      <ExpenseFacts item={i} receiptUrl={client.receiptUrl} />
                      {i.status === 'submitted' && <button className="btn ghost small" onClick={() => void remove(i)}>取り下げる</button>}
                    </div>
                  ))}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {items && total > items.length && <button className="btn ghost" onClick={() => void more()}>さらに読む（あと {total - items.length} 件）</button>}
      <Passes client={client} initial={passes} />
    </div>
  );
}

type PassDraft = { from: string; to: string; via: string; until: string; stations: string };
const draftOf = (p: ExpensePass): PassDraft => ({ ...p, until: p.until ?? '', stations: p.stations.join('、') });

/** 本人の定期の区間。間の駅は空のまま保存すると AI が並べ、直せる（第57.6.4節）。 */
function Passes({ client, initial }: { client: ExpenseClient; initial: ExpensePass[] }) {
  const [saved, setSaved] = useState(initial);
  const [list, setList] = useState<PassDraft[]>(() => initial.map(draftOf));
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  // 区間を変えたら、前の区間の駅の並びは使わない
  const set = (n: number, p: Partial<PassDraft>) => setList((l) => l.map((x, k) => (k === n ? { ...x, ...('from' in p || 'to' in p || 'via' in p ? { stations: '' } : {}), ...p } : x)));
  const save = async (next: PassDraft[]) => {
    setBusy(true);
    try {
      const r = await client.savePasses(next.map((p) => ({ from: p.from, to: p.to, via: p.via, until: p.until || null, stations: p.stations.split(/[、,\s]+/).filter(Boolean) })));
      setSaved(r.passes);
      setList(r.passes.map(draftOf));
      setNote({ kind: 'ok', text: r.message || '保存しました。' });
    } catch (e) { setNote({ kind: 'error', text: errorText(e, '保存できませんでした') }); } finally { setBusy(false); }
  };
  return (
    <details className="exp-passes">
      <summary>定期の区間{saved.length > 0 && <span className="muted small"> {saved.map((p) => `${p.from}〜${p.to}`).join('・')}</span>}</summary>
      <form onSubmit={(e) => { e.preventDefault(); void save(list); }}>
        {list.map((p, n) => (
          <fieldset key={n} className="exp-grid" disabled={busy}>
            <label>起点<input value={p.from} maxLength={EXPENSE_LIMITS.placeChars} onChange={(e) => set(n, { from: e.target.value })} /></label>
            <label>終点<input value={p.to} maxLength={EXPENSE_LIMITS.placeChars} onChange={(e) => set(n, { to: e.target.value })} /></label>
            <label>経由（あれば）<input value={p.via} maxLength={EXPENSE_LIMITS.placeChars} onChange={(e) => set(n, { via: e.target.value })} /></label>
            <label>期限（あれば）<input type="date" value={p.until} onChange={(e) => set(n, { until: e.target.value })} /></label>
            <label className="exp-wide">間の駅<input value={p.stations} placeholder="空なら AI が並べます" onChange={(e) => set(n, { stations: e.target.value })} /></label>
            <div><button type="button" className="btn ghost small" onClick={() => void save(list.filter((_, k) => k !== n).filter((x) => x.from.trim() && x.to.trim()))}>削除</button></div>
          </fieldset>
        ))}
        <ExpenseNoteText note={note} />
        <div className="row wrap exp-bar">
          {list.length < EXPENSE_LIMITS.passes && <button type="button" className="btn ghost small" disabled={busy} onClick={() => setList([...list, { from: '', to: '', via: '', until: '', stations: '' }])}>定期を足す</button>}
          {list.length > 0 && <button className="btn small" disabled={busy}>{busy ? '保存しています…' : '保存'}</button>}
        </div>
      </form>
    </details>
  );
}

/** 経費 1 件の中身（読むだけ）。確かめる画面でも使う。 */
export function ExpenseFacts({ item: i, receiptUrl }: { item: ExpenseItem; receiptUrl: (id: string) => string }) {
  const rows: [string, string][] = [
    ['支払先', i.payee], ['区間', i.route ? `${whatOf(i)}${i.route.via ? `・${i.route.via}経由` : ''}${i.route.mode === 'car' ? `・車 ${i.route.distanceKm ?? '？'} km` : ''}` : ''],
    ['額の出どころ', `${EXPENSE_FARE_SOURCE_LABELS[i.amountSource]}${i.sourceNote ? `（${i.sourceNote}）` : ''}`], ['税率ごと', i.taxLines.map((l) => `${l.rate ? `${l.rate}%` : '対象外'} ${yen(l.amount)}`).join('・')],
    ['登録番号', i.invoiceNumber], ['相手と人数', i.attendees], ['摘要', i.note], ['入れた人', i.enteredBy.name && i.enteredBy.name !== i.person.name ? i.enteredBy.name : ''],
    ['返し方', i.payMonth ? `${Number(i.payMonth.slice(0, 4))} 年 ${Number(i.payMonth.slice(5))} 月の給与` : ''],
  ];
  return (
    <div className="exp-facts">
      <dl>{rows.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {i.route && i.route.from && i.route.to && <p><a className="link" href={expenseMapUrl(i.route)} target="_blank" rel="noreferrer">Google マップで開く</a></p>}
      <ExpenseFlags item={i} />
      {i.receipt && <ReceiptView item={i} url={receiptUrl(i.receipt.id)} />}
    </div>
  );
}

/** 点検の印。規程と定期の区間は、合わない所の言葉と根拠の文を出す。 */
export function ExpenseFlags({ item }: { item: ExpenseItem }) {
  if (item.flags.length === 0) return null;
  return (
    <ul className="exp-flags">
      {item.flags.filter((f) => f !== 'rule' && f !== 'pass').map((f) => <li key={f}>{EXPENSE_FLAG_LABELS[f]}</li>)}
      {item.checks.map((c, n) => <li key={n}>{c.text}{c.quote && <q className="small">{c.quote}</q>}{c.source && <cite className="small">{c.source}</cite>}</li>)}
    </ul>
  );
}

/** 領収書の画像（押すと大きく開く）。PDF はリンクにする。 */
function ReceiptView({ item, url }: { item: ExpenseItem; url: string }) {
  return (
    <a className="exp-receipt" href={url} target="_blank" rel="noreferrer">
      {item.receipt!.kind === 'pdf' ? '領収書の PDF を開く' : <img src={url} alt="領収書" loading="lazy" />}
    </a>
  );
}

/** 経費 1 件を入れる・直す欄。費目が交通費なら区間の欄を、飲食と接待なら相手の欄を出す。 */
function ExpenseEditor({ client, categories, carRate, item, start, person, onCancel, onSaved, onRemove, onReceipt }: {
  client: ExpenseClient;
  categories: ExpenseCategoryView[];
  carRate: number;
  item: ExpenseItem | null;
  start: 'route' | 'plain';
  person: ExpensePerson | null;
  onCancel: () => void;
  onSaved: (text: string) => void;
  onRemove?: () => void;
  onReceipt?: (item: ExpenseItem) => void;
}) {
  const transport = categories.find((c) => c.kind === 'transport')!;
  const plain = categories.find((c) => c.kind !== 'transport') ?? transport;
  const init = () => ({
    date: item ? item.date ?? '' : today(), categoryId: item?.categoryId ?? (start === 'route' ? transport.id : plain.id), amount: item?.amount === null || !item ? '' : String(item.amount),
    payee: item?.payee ?? '', note: item?.note ?? '', attendees: item?.attendees ?? '', invoiceNumber: item?.invoiceNumber ?? '',
    from: item?.route?.from ?? '', to: item?.route?.to ?? '', via: item?.route?.via ?? '', roundTrip: item?.route?.roundTrip ?? false, mode: item?.route?.mode ?? ('transit' as 'transit' | 'car'),
    oneWay: item?.route?.oneWay ?? null, distanceKm: item?.route?.distanceKm ? String(item.route.distanceKm) : '', source: item?.amountSource ?? 'manual', sourceNote: item?.sourceNote ?? '',
  });
  const [v, setV] = useState(init);
  const [fare, setFare] = useState<ExpenseFareResult | null>(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState<ExpenseNote>(null);
  // 領収書を付け直して読み取りの結果が変わったら、欄も入れ直す
  useEffect(() => { setV(init()); }, [item?.receipt?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const kind = categories.find((c) => c.id === v.categoryId)?.kind;
  const isRoute = kind === 'transport' && !(item && !item.route && item.receipt);
  const routeOf = (x: typeof v) => ({
    from: x.from.trim(), to: x.to.trim(), via: x.via.trim(), roundTrip: x.roundTrip, mode: x.mode, oneWay: x.mode === 'transit' ? x.oneWay : null,
    distanceKm: x.mode === 'car' && Number(x.distanceKm) > 0 ? Number(x.distanceKm) : null,
  });
  const set = (p: Partial<typeof v>) => setV((x) => ({ ...x, ...p }));
  /** 区間を変えたら、分かっている片道の運賃か距離から額を出し直す。 */
  const setRoute = (p: Partial<typeof v>) => setV((x) => {
    const moved = 'from' in p || 'to' in p || 'via' in p || 'mode' in p;
    const next = { ...x, ...p, ...(moved ? { oneWay: null, ...(x.mode === 'transit' && x.oneWay !== null ? { amount: '', source: 'manual' as const, sourceNote: '' } : {}) } : {}) };
    if (moved) setFare(null);
    const n = expenseRouteAmount(routeOf(next), carRate);
    return n === null ? next : { ...next, amount: String(n), ...(next.mode === 'car' ? { source: 'distance' as const, sourceNote: `1 km ${carRate} 円` } : {}) };
  });
  const lookup = async (fresh = false) => {
    setBusy('運賃を調べています…');
    setNote(null);
    try {
      const r = await client.fare({ from: v.from, to: v.to, via: v.via, date: v.date, fresh });
      setFare(r);
      if (r.oneWay !== null) setV((x) => ({ ...x, oneWay: r.oneWay, amount: String(r.oneWay! * (x.roundTrip ? 2 : 1)), source: r.source, sourceNote: r.note }));
      if (r.message) setNote({ kind: r.oneWay === null ? 'error' : 'ok', text: r.message });
    } catch (e) { setNote({ kind: 'error', text: errorText(e, '調べられませんでした') }); } finally { setBusy(''); }
  };
  const save = async () => {
    setBusy('保存しています…');
    const input = {
      date: v.date, categoryId: v.categoryId, note: v.note, attendees: kind === 'meal' ? v.attendees : '', invoiceNumber: isRoute ? '' : v.invoiceNumber, payee: isRoute ? '' : v.payee,
      route: isRoute ? routeOf(v) : null, amountSource: v.source, sourceNote: v.sourceNote, amount: v.amount.trim() ? Number(v.amount.normalize('NFKC').replace(/,/g, '')) : null,
    };
    try {
      if (item) await client.update(item.id, input); else await client.add({ ...input, ...(person ? { person } : {}) });
      onSaved(item ? '直しました。' : '下書きに入れました。');
    } catch (e) { setNote({ kind: 'error', text: errorText(e, '保存できませんでした') }); setBusy(''); }
  };
  const attach = async (file: File | undefined) => {
    if (!file || !item) return;
    setBusy('読み取っています…');
    try { const r = await client.receipt(await prepare(file), { itemId: item.id }); onReceipt?.(r.item); setNote({ kind: 'ok', text: r.message || '領収書を保管しました。紙の原本は捨てないでください。' }); } catch (e) { setNote({ kind: 'error', text: errorText(e, '送れませんでした') }); } finally { setBusy(''); }
  };
  return (
    <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {person && <p className="small">{person.name}さんの経費として入れます。</p>}
      {item && <ExpenseFlags item={item} />}
      <div className="exp-grid">
        <label>日付<input type="date" value={v.date} max={today()} onChange={(e) => set({ date: e.target.value })} /></label>
        <label>費目<select value={v.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>{categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
        {isRoute && <label>乗り物<select value={v.mode} onChange={(e) => setRoute({ mode: e.target.value === 'car' ? 'car' : 'transit' })}><option value="transit">電車・バス</option><option value="car">車</option></select></label>}
      </div>
      {isRoute && (
        <>
          <div className="exp-grid">
            <label>起点<input value={v.from} maxLength={EXPENSE_LIMITS.placeChars} placeholder={v.mode === 'car' ? '本社' : '新宿'} onChange={(e) => setRoute({ from: e.target.value })} /></label>
            <label>終点<input value={v.to} maxLength={EXPENSE_LIMITS.placeChars} placeholder={v.mode === 'car' ? '倉庫' : '横浜'} onChange={(e) => setRoute({ to: e.target.value })} /></label>
            {v.mode === 'transit' ? <label>経由（あれば）<input value={v.via} maxLength={EXPENSE_LIMITS.placeChars} onChange={(e) => setRoute({ via: e.target.value })} /></label>
              : <label>片道の距離（km）<input inputMode="decimal" value={v.distanceKm} onChange={(e) => setRoute({ distanceKm: e.target.value })} /></label>}
          </div>
          <div className="row wrap exp-bar">
            <label className="exp-check"><input type="checkbox" checked={v.roundTrip} onChange={(e) => setRoute({ roundTrip: e.target.checked })} />往復</label>
            {v.mode === 'transit' && <button type="button" className="btn ghost small" disabled={!!busy || !v.from.trim() || !v.to.trim()} onClick={() => void lookup()}>運賃を調べる</button>}
            {fare?.source === 'history' && <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => void lookup(true)}>調べ直す</button>}
            {v.from.trim() && v.to.trim() && <a className="link" href={expenseMapUrl(routeOf(v))} target="_blank" rel="noreferrer">Google マップで確かめる</a>}
          </div>
        </>
      )}
      <div className="exp-grid">
        {!isRoute && <label>支払先<input value={v.payee} maxLength={EXPENSE_LIMITS.payeeChars} onChange={(e) => set({ payee: e.target.value })} /></label>}
        <label>額（税込・円）<input inputMode="numeric" value={v.amount} onChange={(e) => set({ amount: e.target.value, source: 'manual', sourceNote: '' })} />
          {v.amount && v.source !== 'manual' && <span className={`small ${v.source === 'ai' ? 'exp-warn' : 'muted'}`}>{EXPENSE_FARE_SOURCE_LABELS[v.source]}{v.sourceNote ? `: ${v.sourceNote}` : ''}</span>}
        </label>
        {kind === 'meal' && <label>相手と人数<input value={v.attendees} maxLength={EXPENSE_LIMITS.attendeesChars} placeholder="〇〇社 2 名・当社 1 名" onChange={(e) => set({ attendees: e.target.value })} /></label>}
        {!isRoute && <label>登録番号（あれば）<input value={v.invoiceNumber} maxLength={20} placeholder="T1234567890123" onChange={(e) => set({ invoiceNumber: e.target.value })} /></label>}
        <label className="exp-wide">摘要{!item?.receipt && !isRoute ? '（領収書が無ければ理由）' : ''}<input value={v.note} maxLength={EXPENSE_LIMITS.noteChars} onChange={(e) => set({ note: e.target.value })} /></label>
      </div>
      {item?.receipt && <ReceiptView item={item} url={client.receiptUrl(item.receipt.id)} />}
      {busy && <p className="muted small" role="status">{busy}</p>}
      <ExpenseNoteText note={note} />
      <div className="row wrap exp-bar">
        <button type="submit" className="btn" disabled={!!busy}>{item ? '保存' : '下書きに入れる'}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>{item ? '閉じる' : 'キャンセル'}</button>
        {item && <label className={`btn ghost small exp-pick${busy ? ' is-busy' : ''}`}>{item.receipt ? '領収書を撮り直す' : '領収書を付ける'}<input type="file" accept="image/*,application/pdf" disabled={!!busy} onChange={(e) => { void attach(e.target.files?.[0]); e.target.value = ''; }} /></label>}
        {onRemove && <button type="button" className="btn ghost small" onClick={onRemove}>{item?.submittedAt ? '取り下げる' : '削除'}</button>}
      </div>
    </form>
  );
}
