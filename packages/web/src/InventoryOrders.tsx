/**
 * @file 在庫管理のパソコンの画面の、発注の案・仕入先・納品書から入庫・取り置きの欄（仕様書 第29.14節・第29.4.1節・第29.9節・第29.13節）。
 *
 * 発注の案は見張りの結果（無くなる見込みの早い順）を仕入先ごとにまとめ、数を直して発注を始められるようにする。
 * メールの仕入先は「発注の下書き」の業務がメールを作り、**本人が承認トレイで確かめたあとに送る**。
 * Web・電話の仕入先は、発注の画面か電話番号と、伝える内容を出す。説明文を常に出さない（原則 u11）。
 */

import { useCallback, useEffect, useState } from 'react';
import { inventoryOrderStatusLabel, type InventoryBooking, type InventoryItemView, type InventoryOrder, type InventorySupplier } from '@m2office/shared';
import { api, describeError, type InventoryForecastRow, type InventoryOrderResult, type InventorySlipResult } from './api.js';
import { Pager, usePaged } from './Pager.js';
import { TransferPlan } from './InventoryTransfers.js';

const METHOD_LABELS: Record<InventorySupplier['method'], string> = { mail: 'メール', web: 'Web', phone: '電話' };
const round = (n: number) => Math.round(n * 100) / 100;

/** 数の出し方（仕入れの単位があれば添える）。 */
function amount(r: { unit: string; packUnit: string; packSize: number | null }, qty: number): string {
  return r.packUnit && r.packSize ? `${qty} ${r.unit}（${round(qty / r.packSize)} ${r.packUnit}）` : `${qty} ${r.unit}`;
}

/** 品目 1 つの状況（あと何日・残りわずか）。 */
function status(r: InventoryForecastRow): string {
  if (r.runningOut && r.daysLeft !== null) return `あと ${r.daysLeft} 日で無くなる見込み（仕入れに ${r.leadDays} 日）`;
  if (r.low) return '残りわずか';
  if (r.eventShort) return `${r.eventShort}の終わりまでに足りなくなる見込み`;
  return '';
}

/**
 * 発注の案。仕入先ごとにまとめ、数を直して発注を始める。
 *
 * @param onOpenItem 品目の詳細を開く（仕入先を選ぶため）
 * @param onMoved 移動の案を記録したとき（在庫の一覧を読み直す）
 * @remarks いちばん上に、拠点の間の移動の案を出す（先に移し、会社の全体で足りない分を発注する。第29.25.3節）
 */
export function OrderPanel({ onOpenItem, onMoved }: { onOpenItem: (id: string) => void; onMoved?: () => void }) {
  const [rows, setRows] = useState<InventoryForecastRow[] | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [result, setResult] = useState<Record<string, InventoryOrderResult | string>>({});
  const [error, setError] = useState<string | null>(null);
  // 閉じていない発注は 50 件ずつのページで送る（第6.8節 原則 u14）
  // 発注待ちは、ページに関係なくすべて（出し直しの判定に使う）
  const [pending, setPending] = useState<{ id: string; number: string; supplierId: string | null }[]>([]);
  const paged = usePaged((offset) => api.inventory.orders(true, offset).then((r) => { setPending(r.pending); return { items: r.orders, total: r.total }; }));
  const orders: InventoryOrder[] = paged.items ?? [];
  const reloadOrders = paged.reload;

  const reload = useCallback(() => {
    api.inventory.forecast().then((r) => setRows(r.rows)).catch((e) => setError(describeError(e, '読み込めませんでした')));
    void reloadOrders();
  }, [reloadOrders]);
  useEffect(() => {
    api.inventory.forecast().then((r) => setRows(r.rows)).catch((e) => setError(describeError(e, '読み込めませんでした')));
  }, []);
  if (!rows) return <div className="card inventory-new">{error ?? '読み込んでいます…'}</div>;

  const short = rows.filter((r) => r.runningOut || r.low || r.eventShort);
  const expiring = rows.filter((r) => r.expiring.length > 0);
  const groups = new Map<string, InventoryForecastRow[]>();
  for (const r of short) {
    const key = r.proposal?.supplierId ?? '';
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  /** その仕入先の発注待ち（まだ発注していない・承認待ち）。 */
  const waitingFor = (supplierId: string) => pending.find((o) => o.supplierId === supplierId);
  const start = async (supplierId: string, list: InventoryForecastRow[]) => {
    const lines = list.map((r) => ({ itemId: r.itemId, qty: Number(qty[r.itemId] ?? r.proposal?.qty ?? 0) })).filter((l) => l.qty > 0);
    try {
      const r = await api.inventory.order(supplierId, lines);
      setResult((m) => ({ ...m, [supplierId]: r }));
      void reloadOrders();
    } catch (e) {
      setResult((m) => ({ ...m, [supplierId]: describeError(e, '発注を始められませんでした') }));
    }
  };

  return (
    <div className="card inventory-new order-panel">
      <TransferPlan onOpenItem={onOpenItem} {...(onMoved ? { onMoved } : {})} />
      {short.length === 0 && expiring.length === 0 && <p className="muted small">足りなくなりそうなもの・期限の近いものはありません</p>}
      {[...groups].map(([supplierId, list]) => {
        const p = list[0]?.proposal;
        const res = result[supplierId];
        return (
          <div key={supplierId || 'none'} className="order-group">
            <div className="order-head">
              <strong>{p?.supplierName ?? '仕入先が決まっていない品目'}</strong>
              {p?.method && <span className="muted small"> {METHOD_LABELS[p.method]}{p.contact ? `・${p.contact}` : ''}</span>}
            </div>
            <table className="table">
              <tbody>
                {list.map((r) => (
                  <tr key={r.itemId}>
                    <td><button className="link" onClick={() => onOpenItem(r.itemId)}>{r.name}</button>
                      <div className="small muted">使える数 {amount(r, r.available)}{r.onOrder ? `・入荷待ち ${amount(r, r.onOrder)}${r.onOrderDue ? `（${r.onOrderDue.slice(5).replace('-', '/')} 予定）` : ''}` : ''}</div>
                      {/* 案の理由（無くなる見込みの日数か、目安）。案が無ければ状況だけ */}
                      <div className="small muted">{r.proposal ? r.proposal.reason : status(r)}</div>
                    </td>
                    <td className="num order-qty">
                      {r.proposal && (
                        <><input type="number" min={0} className="num-input" value={qty[r.itemId] ?? String(r.proposal.qty)}
                          onChange={(e) => setQty((m) => ({ ...m, [r.itemId]: e.target.value }))} aria-label={`${r.name}の発注の数`} /> {r.unit}
                          {r.packUnit && r.packSize ? <div className="small muted">{round(Number(qty[r.itemId] ?? r.proposal.qty) / r.packSize)} {r.packUnit}</div> : null}</>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {supplierId && waitingFor(supplierId) && (
              <p className="small muted">発注待ち {waitingFor(supplierId)!.number} があります{p?.method === 'mail' ? '（秘書のキャンバスで確かめてください）' : '。押すと、その発注を出し直します'}</p>
            )}
            {supplierId
              ? <button className="btn small" disabled={p?.method === 'mail' && !!waitingFor(supplierId)} onClick={() => void start(supplierId, list)}>
                {p?.method === 'mail' ? '発注のメールを作る' : waitingFor(supplierId) ? '発注の内容を出し直す' : '発注の内容を出す'}
              </button>
              : <p className="small muted">品目を開いて仕入先を選ぶと、発注の案を出せます</p>}
            {typeof res === 'string' && <p className="error small">{res}</p>}
            {res && typeof res !== 'string' && res.note && <p className="small">{res.note}</p>}
            {res && typeof res !== 'string' && res.method === 'mail' && (
              <p className="small">
                {res.number} の発注のメールと発注書を作っています。送る前に、右の秘書のキャンバスで宛先と本文を確かめて承認してください。
                {res.fileId && <> <a href={api.inventory.orderSheetUrl(res.orderId)} target="_blank" rel="noreferrer">発注書を開く</a></>}
              </p>
            )}
            {res && typeof res !== 'string' && res.method !== 'mail' && (
              <div className="small order-contact">
                {res.method === 'web'
                  ? <a href={res.contact} target="_blank" rel="noreferrer noopener">{res.supplier} の発注の画面を開く</a>
                  : <a href={`tel:${res.contact}`}>{res.supplier} に電話する（{res.contact}）</a>}
                {res.fileId && <> ・<a href={api.inventory.orderSheetUrl(res.orderId)} target="_blank" rel="noreferrer">発注書（{res.number}）</a></>}
                {res.revised && <span className="muted"> ・{res.number} を出し直しました</span>}
                <pre>{res.text}</pre>
                <p className="muted">発注したら、下の「発注待ち」で「発注完了」を押してください</p>
              </div>
            )}
          </div>
        );
      })}
      {/* まだ発注していないもの（発注待ち・承認待ち）と、発注して届くのを待つもの（入荷待ち）を分ける。ページはこの 2 つにまたがって送る */}
      {orders.length > 0 && <Pager page={paged.page} total={paged.total} onPage={paged.setPage} />}
      {orders.some((o) => o.status === 'pending') && <OpenOrders title="発注待ち" orders={orders.filter((o) => o.status === 'pending')} onChanged={reload} onOpenItem={onOpenItem} />}
      {orders.some((o) => o.status !== 'pending') && <OpenOrders title="入荷待ち" orders={orders.filter((o) => o.status !== 'pending')} onChanged={reload} onOpenItem={onOpenItem} />}
      {orders.length > 10 && <Pager page={paged.page} total={paged.total} onPage={paged.setPage} />}
      {expiring.length > 0 && (
        <div className="order-group">
          <div className="order-head"><strong>使用期限の近いもの</strong></div>
          <ul className="plain">
            {expiring.flatMap((r) => r.expiring.map((e) => (
              <li key={`${r.itemId}:${e.lot ?? ''}`} className={e.days < 0 ? 'danger' : ''}>
                {r.name}{e.lot ? `（${e.lot}）` : ''}: {amount(r, e.qty)}・{e.days < 0 ? `${-e.days} 日前に期限切れ` : e.days === 0 ? '今日が期限' : `あと ${e.days} 日（${e.expiresOn}）`}{e.newerFirst ? '・後から入った分を先に使っています' : ''}
              </li>
            )))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * 発注待ち・入荷待ちの段（第29.14.4節）。閉じていない発注ごとに、状態・届く予定の日（遅れは赤）・品目と届いた数・発注書を出す。
 * Web・電話の「発注前」は「発注完了」で入荷待ちにする。届いた分は「残りを入庫する」で入庫し、発注を消し込む。
 * 操作は右にそろえて間を空けて並べる（2026-10-19 に三浦さんが、詰まって見えると求めた）。
 */
function OpenOrders({ title, orders, onChanged, onOpenItem }: { title: string; orders: InventoryOrder[]; onChanged: () => void; onOpenItem: (id: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (id: string, fn: () => Promise<unknown>, failed: string) => {
    setBusy(id);
    setError(null);
    try { await fn(); onChanged(); } catch (e) { setError(describeError(e, failed)); } finally { setBusy(null); }
  };
  /** 届いていない数をそのまま入庫する（入庫で発注を消し込む）。 */
  const receiveRest = (o: InventoryOrder) => act(o.id, async () => {
    for (const l of o.lines) {
      const rest = Math.round((l.qty - l.received) * 1000) / 1000;
      if (rest > 0) await api.inventory.move({ kind: 'in', itemId: l.itemId, qty: rest, unit: 'unit', reason: `発注 ${o.number}` });
    }
  }, '入庫できませんでした');
  return (
    <div className="order-group">
      <div className="order-head"><strong>{title}</strong></div>
      {error && <p className="error small">{error}</p>}
      <table className="table">
        <tbody>
          {orders.map((o) => (
            <tr key={o.id}>
              <td className="nowrap">
                <div>{o.number}</div>
                <div className="small muted">{o.supplierName}</div>
              </td>
              <td>
                {o.lines.map((l) => (
                  <div key={l.id} className="small">
                    <button className="link" onClick={() => onOpenItem(l.itemId)}>{l.itemName}</button> {l.received > 0 ? `${l.received} / ` : ''}{l.qty} {l.unit}
                  </div>
                ))}
              </td>
              <td className="small nowrap">
                <span className={`badge${o.overdueDays ? ' danger' : o.status === 'pending' ? '' : ' ok'}`}>{inventoryOrderStatusLabel(o.status, o.method)}</span>
                {o.dueOn && <div className={o.overdueDays ? 'danger' : 'muted'}>{o.dueOn.slice(5).replace('-', '/')} 予定{o.overdueDays ? `（${o.overdueDays} 日遅れ）` : ''}</div>}
              </td>
              <td className="small order-actions"><div className="order-actions-row">
                {o.fileId && <a className="btn ghost small" href={api.inventory.orderSheetUrl(o.id)} target="_blank" rel="noreferrer">発注書</a>}
                {o.status === 'pending' && o.method !== 'mail' && (
                  <button className="btn small" disabled={busy === o.id} onClick={() => void act(o.id, () => api.inventory.markOrdered(o.id), '記録できませんでした')}>発注完了</button>
                )}
                {(o.status === 'ordered' || o.status === 'partial') && (
                  <button className="btn ghost small" disabled={busy === o.id} onClick={() => void receiveRest(o)}>残りを入庫する</button>
                )}
                {!(o.status === 'pending' && o.method === 'mail') && (
                  <button className="btn ghost small danger" disabled={busy === o.id} onClick={() => void act(o.id, () => api.inventory.cancelOrder(o.id), 'キャンセルできませんでした')}>キャンセル</button>
                )}
              </div></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 仕入先（発注の方法・連絡先・入荷日数）の一覧と、足す・直す。 */
export function SuppliersPanel() {
  const [list, setList] = useState<InventorySupplier[] | null>(null);
  const [draft, setDraft] = useState<Partial<InventorySupplier>>({ method: 'mail' });
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.inventory.suppliers().then((r) => setList(r.suppliers)).catch((e) => setError(describeError(e, '読み込めませんでした')));
  }, []);
  useEffect(load, [load]);
  const save = async () => {
    try {
      await api.inventory.saveSupplier(draft);
      setDraft({ method: 'mail' });
      setError(null);
      load();
    } catch (e) {
      setError(describeError(e, '保存できませんでした'));
    }
  };
  const placeholder = draft.method === 'web' ? '発注の画面の URL（https://…）' : draft.method === 'phone' ? '電話番号' : 'メールアドレス';
  return (
    <div className="card inventory-places">
      <ul className="plain">
        {(list ?? []).map((s) => (
          <li key={s.id} className="row">
            <span className="grow">{s.name}<span className="muted small"> {METHOD_LABELS[s.method]}{s.contact ? `・${s.contact}` : ''}{s.leadDays !== null ? `・${s.leadDays} 日` : ''}</span></span>
            <button className="link small" onClick={() => setDraft(s)}>直す</button>
          </li>
        ))}
      </ul>
      <div className="row wrap">
        <input className="short" placeholder="仕入先の名前" value={draft.name ?? ''} onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-label="仕入先の名前" />
        <select value={draft.method ?? 'mail'} onChange={(e) => setDraft({ ...draft, method: e.target.value as InventorySupplier['method'] })} aria-label="発注の方法">
          <option value="mail">メール</option><option value="web">Web</option><option value="phone">電話</option>
        </select>
        <input className="grow" placeholder={placeholder} value={draft.contact ?? ''} onChange={(e) => setDraft({ ...draft, contact: e.target.value })} aria-label="連絡先" />
        <input className="num-input" type="number" min={0} placeholder="日数" value={draft.leadDays ?? ''} aria-label="入荷日数"
          onChange={(e) => setDraft({ ...draft, leadDays: e.target.value === '' ? null : Number(e.target.value) })} />
        <button className="btn small" disabled={!draft.name?.trim()} onClick={() => void save()}>{draft.id ? '保存' : '追加'}</button>
        {draft.id && <button className="btn ghost small" onClick={() => setDraft({ method: 'mail' })}>キャンセル</button>}
      </div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/**
 * 納品書から入庫した結果。入庫にした行と、照らせなかった行（候補を選んで入庫にできる）。
 *
 * @param onRecorded 入庫にしたあと（一覧を読み直す）
 */
export function SlipResultPanel({ result, items, onRecorded, onClose }: {
  result: InventorySlipResult; items: InventoryItemView[]; onRecorded: () => void; onClose: () => void;
}) {
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [done, setDone] = useState<Record<number, string>>({});
  if (!result.read.ok) {
    return <div className="card inventory-new"><p className="error small">{result.read.reason}</p><button className="btn ghost small" onClick={onClose}>閉じる</button></div>;
  }
  const record = async (i: number) => {
    const u = result.unmatched[i]!;
    const itemId = picked[i] ?? u.candidates[0]?.id;
    if (!itemId || u.line.qty === null) return;
    try {
      const r = await api.inventory.move({ kind: 'in', itemId, qty: u.line.qty, reason: '納品書', ...(u.line.lot ? { lot: u.line.lot } : {}), ...(u.line.expiresOn ? { expiresOn: u.line.expiresOn } : {}) });
      setDone((m) => ({ ...m, [i]: `${r.item.name} に入庫しました` }));
      onRecorded();
    } catch (e) {
      setDone((m) => ({ ...m, [i]: describeError(e, '入庫できませんでした') }));
    }
  };
  return (
    <div className="card inventory-new slip-result">
      <div className="order-head"><strong>納品書{result.read.supplier ? `（${result.read.supplier}${result.read.date ? `・${result.read.date}` : ''}）` : ''}</strong></div>
      {result.recorded.length > 0 && <ul className="plain">{result.recorded.map((r, i) => (
        <li key={i}>入庫: {r.text}{r.purchasePrice !== undefined && <span className="muted small">（仕入価格を {r.purchasePrice.toLocaleString('ja-JP')} 円（{r.purchaseTaxIncluded ? '税込' : '税抜'}）にしました）</span>}</li>
      ))}</ul>}
      {result.unmatched.map((u, i) => (
        <div key={i} className="row wrap">
          <span className="grow small">{u.line.name || u.line.sku || u.line.code}{u.line.qty !== null ? `・${u.line.qty} ${u.line.unit}` : ''}<span className="muted">（{u.reason}）</span></span>
          {done[i] ? <span className="small">{done[i]}</span> : u.line.qty !== null && (
            <>
              <select value={picked[i] ?? u.candidates[0]?.id ?? ''} onChange={(e) => setPicked((m) => ({ ...m, [i]: e.target.value }))} aria-label="入庫する品目">
                <option value="">品目を選ぶ</option>
                {(u.candidates.length ? u.candidates : items.map((x) => ({ id: x.id, name: x.name }))).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <button className="btn small" disabled={!(picked[i] ?? u.candidates[0]?.id)} onClick={() => void record(i)}>入庫</button>
            </>
          )}
        </div>
      ))}
      <button className="btn ghost small" onClick={onClose}>閉じる</button>
    </div>
  );
}

/** 予約の日時の出し方（日本時間）。今年でなければ年も出す。 */
function when(iso: string | null): string {
  if (!iso) return '日時なし';
  const d = new Date(iso);
  const year = (x: Date) => x.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric' });
  return d.toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo', ...(year(d) === year(new Date()) ? {} : { year: 'numeric' }), month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit',
  });
}

/**
 * 取り置き（予約との引き当て。仕様書 第29.13節）。今日から先の予約と、日を過ぎた取り置き・品目の分からないメニュー。
 * 画面で取り置き、予約の人が来たら「使った」、来なかったら「取り消し」を押す。
 *
 * @param onChanged 取り置き・使用のあと（一覧の使える数を読み直す）
 */
export function BookingsPanel({ items, onChanged }: { items: InventoryItemView[]; onChanged: () => void }) {
  const [data, setData] = useState<{ bookings: InventoryBooking[]; overdue: InventoryBooking[]; unmapped: InventoryBooking[] } | null>(null);
  const [draft, setDraft] = useState({ itemId: '', qty: '1', startsAt: '', externalId: '' });
  const [teach, setTeach] = useState<Record<string, { itemId: string; qty: string }>>({});
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.inventory.bookings().then(setData).catch((e) => setError(describeError(e, '読み込めませんでした')));
  }, []);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<unknown>, fail: string) => {
    try {
      await fn();
      setError(null);
      load();
      onChanged();
    } catch (e) {
      setError(describeError(e, fail));
    }
  };
  if (!data) return <div className="card inventory-new">{error ?? '読み込んでいます…'}</div>;
  const menus = [...new Set(data.unmapped.map((b) => b.menu))];
  // 済んだ予約（使った・取り消し）は出さない
  const upcoming = data.bookings.filter((b) => b.status === 'booked');
  /** 予約の表の 1 行（日時・予約・取り置き・操作）。 */
  const row = (b: InventoryBooking, past = false) => {
    const held = b.lines.filter((l) => l.status === 'held');
    const booking = <><div>{b.externalId}{b.menu ? `・${b.menu}` : ''}</div>{b.sourceName && <div className="muted">{b.sourceName}</div>}</>;
    const lines = held.length
      ? held.map((l, i) => <div key={i}>{l.itemName ?? ''} {l.qty} {l.unit ?? ''}</div>)
      : <span className="muted">{b.mapped ? '在庫を使わない' : '品目が分かりません'}</span>;
    return (
      <tr key={b.id} className={past ? 'danger' : ''}>
        <td className="bookings-when">
          <strong>{when(b.startsAt)}</strong>
          {/* 欄が狭いときは、予約と取り置きを日時の下にまとめる */}
          <div className="bookings-compact small">{booking}{lines}</div>
        </td>
        <td className="small bookings-wide">{booking}</td>
        <td className="small bookings-wide">{lines}</td>
        <td className="bookings-actions">
          {held.length > 0 && <button className="btn small" onClick={() => void act(() => api.inventory.useBooking(b.id), '記録できませんでした')}>使った</button>}
          {held.length > 0 && <button className="btn ghost small" onClick={() => void act(() => api.inventory.cancelBooking(b.id), '取り消せませんでした')}>取り消し</button>}
        </td>
      </tr>
    );
  };
  const table = (rows: InventoryBooking[], past = false) => (
    <table className="table bookings-table">
      <thead><tr><th>日時</th><th className="bookings-wide">予約</th><th className="bookings-wide">取り置き</th><th className="bookings-actions" aria-label="操作" /></tr></thead>
      <tbody>{rows.map((b) => row(b, past))}</tbody>
    </table>
  );
  return (
    <div className="card inventory-new bookings-panel">
      {data.overdue.length > 0 && (
        <>
          <div className="order-head"><strong>予約の日を過ぎた取り置き</strong></div>
          {table(data.overdue, true)}
        </>
      )}
      {menus.length > 0 && (
        <>
          <div className="order-head"><strong>使う品目の分からないメニュー</strong></div>
          {menus.map((m) => {
            const t = teach[m] ?? { itemId: '', qty: '1' };
            return (
              <div key={m} className="row wrap">
                <span className="grow small">{m}</span>
                <select value={t.itemId} onChange={(e) => setTeach((x) => ({ ...x, [m]: { ...t, itemId: e.target.value } }))} aria-label={`${m}で使う品目`}>
                  <option value="">在庫を使わない</option>
                  {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
                {t.itemId && <input className="num-input" type="number" min={1} value={t.qty} onChange={(e) => setTeach((x) => ({ ...x, [m]: { ...t, qty: e.target.value } }))} aria-label="数" />}
                <button className="btn small" onClick={() => void act(() => api.inventory.teachMenu(m, t.itemId ? [{ itemId: t.itemId, qty: Number(t.qty) || 1 }] : []), '覚えられませんでした')}>覚える</button>
              </div>
            );
          })}
        </>
      )}
      <div className="order-head"><strong>これからの予約</strong></div>
      {upcoming.length === 0 ? <p className="muted small">取り置きはありません</p> : table(upcoming)}
      <div className="row wrap">
        <input type="datetime-local" value={draft.startsAt} onChange={(e) => setDraft({ ...draft, startsAt: e.target.value })} aria-label="予約の日時" />
        <select value={draft.itemId} onChange={(e) => setDraft({ ...draft, itemId: e.target.value })} aria-label="取り置く品目">
          <option value="">品目を選ぶ</option>
          {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </select>
        <input className="num-input" type="number" min={1} value={draft.qty} onChange={(e) => setDraft({ ...draft, qty: e.target.value })} aria-label="数" />
        <input className="short" placeholder="予約番号" value={draft.externalId} onChange={(e) => setDraft({ ...draft, externalId: e.target.value })} aria-label="予約番号" />
        <button className="btn small" disabled={!draft.itemId || !draft.startsAt}
          onClick={() => void act(async () => {
            await api.inventory.hold({ itemId: draft.itemId, qty: Number(draft.qty) || 1, startsAt: draft.startsAt, ...(draft.externalId ? { externalId: draft.externalId } : {}) });
            setDraft({ itemId: '', qty: '1', startsAt: '', externalId: '' });
          }, '取り置けませんでした')}>取り置く</button>
      </div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}
