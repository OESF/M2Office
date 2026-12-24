/**
 * @file 宣言で作る拡張機能の画面（仕様書 第50.5節）。表の宣言から、一覧（検索・絞り込み・並べ替え・ページ送り・合計）・
 * 詳細（全部の項目・変えた記録・参照している記録と参照されている記録）・入力を作る。表が 2 つ以上なら上で切り替える。
 * 一覧のほかに、予定表・かんばん・グラフに切り替えられる（同じ検索と絞り込みが効く。第50.19.7節。中身は ExtensionViews.tsx）。
 * 計算の項目は式で計算した値を出すだけで、入力には出さない。
 * 閉じた箱の計算は、表と並べて切り替える（`/x/{拡張機能}/calc/{計算}`。中身は ExtensionCalc.tsx）。
 * 箱に入れた HTML の画面も、表と並べて切り替える（`/x/{拡張機能}/view/{画面}`。囲いの中で描く。中身は ExtensionHtmlView.tsx。第54.6.1節）。結び付けた項目には、入力に「計算して入れる」を出す（第50.19.8節）。
 * 場所の項目のある表は地図にも切り替えられ、詳細には小さな地図を出す（中身は ExtensionMap.tsx。使うときだけ読む）。
 * 一覧と詳細から、決まった体裁の帳票（一覧・ラベル・記録の票の PDF）を出せる（第50.19.9節）。
 *
 * 見た目は M2Office の部品のまま。宣言で色や大きさは変えない。説明の文は常に出さない（原則 u11。説明は HELP.md）。
 * 記録の中身は利用者が書いたデータとして、文字のまま出す（HTML として解釈しない）。
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { api, describeError, type ExtApp, type ExtField, type ExtRecordView, type ExtTable } from './api.js';
import { BackButton } from './back-button.js';
import { CalcSandbox, normalizeInput, verifyCalc } from './calc-runner.js';
import { CalcScreen } from './ExtensionCalc.js';
import { HtmlViewScreen } from './ExtensionHtmlView.js';
import { BoardPart, CalendarPart, ChartPart } from './ExtensionViews.js';
import { PAGE_SIZE, Pager } from './Pager.js';
import { ExportButton } from './ExportButton.js';

// 地図の部品は大きいので、地図を使う画面を開いたときだけ読む
const MapPart = lazy(() => import('./ExtensionMap.js').then((m) => ({ default: m.MapPart })));
const LocationPanel = lazy(() => import('./ExtensionMap.js').then((m) => ({ default: m.LocationPanel })));

/** 帳票で書体に無い字を置き換えたときの知らせ。 */
const replacedNote = (chars: string) => (chars ? `書体に無い字を「〓」にしました: ${chars}` : null);

const dateText = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${Number(v.slice(0, 4))}/${Number(v.slice(5, 7))}/${Number(v.slice(8, 10))}` : v);
const dateTimeText = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(t));
};
const numberText = (f: ExtField, n: number) => `${n.toLocaleString('ja-JP', { maximumFractionDigits: f.decimals ?? 0 })}${f.unit ? ` ${f.unit}` : ''}`;

/** 値を文字にする（人・参照・ファイルは名前に）。 */
export function valueText(f: ExtField, v: unknown, labels: Record<string, string>): string {
  if (v === null || v === undefined || v === '') return '';
  if (Array.isArray(v)) return v.map((x) => valueText(f, x, labels)).filter(Boolean).join('・');
  switch (f.type) {
    case 'bool': return v ? 'はい' : 'いいえ';
    case 'number': return typeof v === 'number' ? numberText(f, v) : String(v);
    case 'date': return dateText(String(v));
    case 'datetime': return dateTimeText(String(v));
    case 'person': case 'ref': case 'file': return labels[String(v)] ?? '（見つかりません）';
    case 'location': {
      const o = v as { address?: string | null; lat?: number | null; lng?: number | null };
      if (typeof v !== 'object') return String(v);
      return o.address || (typeof o.lat === 'number' && typeof o.lng === 'number' ? `${o.lat}, ${o.lng}` : '');
    }
    case 'formula': {
      const result = f.result ?? 'number';
      if (result === 'number' && typeof v === 'number') return numberText(f, v);
      if (result === 'date') return dateText(String(v));
      if (result === 'bool') return v ? 'はい' : 'いいえ';
      return String(v);
    }
    default: return String(v);
  }
}

/** 拡張機能 1 つの画面。 */
export function ExtensionApp({ app, table, recordId, onOpen, changeKey }: {
  app: ExtApp;
  /** 開いている表の鍵。`null` なら最初の表。`calc` なら閉じた箱の計算（`recordId` が計算の鍵）、`view` なら箱に入れた画面（`recordId` が画面の鍵）。 */
  table: string | null;
  recordId: string | null;
  onOpen: (table: string | null, recordId: string | null) => void;
  /** 秘書が記録を変え終えるたびに変わる値。変わったら読み直す。 */
  changeKey: string;
}) {
  // 閉じた箱の計算（表が無ければ最初の計算）
  const calc = table === 'calc' ? app.calcs.find((x) => x.key === recordId) : app.tables.length === 0 && !table ? app.calcs[0] : undefined;
  const htmlViews = app.views ?? [];
  const htmlView = table === 'view' ? htmlViews.find((x) => x.key === recordId) : undefined;
  const t = calc || htmlView ? undefined : app.tables.find((x) => x.key === table) ?? app.tables[0];
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => () => { if (qr) URL.revokeObjectURL(qr); }, [qr]);
  if (!t && !calc && !htmlView) return <p className="muted">{table === 'calc' ? 'この計算は見つかりません。' : table === 'view' ? 'この画面は見つかりません。' : '表がありません。'}</p>;
  // スマホのページ（バーコードの項目のある表。第50.5.1節）があれば、開く QR を出せるようにする
  const mobile = app.tables.some((x) => x.mobile);
  const tabs = app.tables.length + app.calcs.length + htmlViews.length > 1;
  return (
    <div className="xa">
      {(tabs || mobile) && (calc || htmlView || !recordId) && (
        <div className="row wrap xa-tabs">
          {tabs && (
            <div className="row wrap" role="tablist">
              {app.tables.map((x) => (
                <button key={x.key} role="tab" aria-selected={x.key === t?.key} className={x.key === t?.key ? 'btn small' : 'btn ghost small'} onClick={() => onOpen(x.key, null)}>{x.name}</button>
              ))}
              {htmlViews.map((x) => (
                <button key={`view:${x.key}`} role="tab" aria-selected={x.key === htmlView?.key} className={x.key === htmlView?.key ? 'btn small' : 'btn ghost small'} onClick={() => onOpen('view', x.key)}>{x.name}</button>
              ))}
              {app.calcs.map((x) => (
                <button key={`calc:${x.key}`} role="tab" aria-selected={x.key === calc?.key} className={x.key === calc?.key ? 'btn small' : 'btn ghost small'} onClick={() => onOpen('calc', x.key)}>{x.name}</button>
              ))}
            </div>
          )}
          {mobile && <span className="grow" />}
          {mobile && <button className="btn ghost small" onClick={() => {
            if (qr) { setQr(null); return; }
            void api.extensionApps.mobileQrUrl(app.id).then(setQr);
          }}>スマホで開く</button>}
        </div>
      )}
      {qr && (
        <div className="tour-backdrop" role="dialog" aria-modal="true" aria-label="スマホで開く" onClick={() => setQr(null)}>
          <div className="tour signage-qr-popup" onClick={(e) => e.stopPropagation()}>
            <h2>スマホで開く</h2>
            <img className="signage-mobile-qr" src={qr} alt={`${app.name}のスマホのページの QR コード`} />
            <div className="row"><span className="spacer" /><button className="btn ghost small" autoFocus onClick={() => setQr(null)}>閉じる</button></div>
          </div>
        </div>
      )}
      {htmlView
        ? <HtmlViewScreen key={`view:${htmlView.key}:${htmlView.hash}`} app={app} view={htmlView} changeKey={changeKey} />
        : calc
        ? <CalcScreen key={`calc:${calc.key}:${calc.hash}`} app={app} calc={calc} />
        : t && (recordId
          ? <RecordDetail key={`${t.key}:${recordId}`} app={app} table={t} id={recordId} onOpen={onOpen} changeKey={changeKey} />
          : <RecordList key={t.key} app={app} table={t} onOpen={(id) => onOpen(t.key, id)} changeKey={changeKey} />)}
    </div>
  );
}

type Filters = Record<string, unknown>;

/** 一覧と、予定表・かんばん・グラフ（第50.19.7節）。 */
type ListView = 'list' | 'calendar' | 'board' | 'chart' | 'map';
const VIEW_LABELS: Record<ListView, string> = { list: '一覧', calendar: '予定表', board: 'かんばん', chart: 'グラフ', map: '地図' };

/** 表ごとに最後に見た形（記録を開いて戻っても同じ形にする）。 */
function rememberedView(appId: string, table: string): ListView {
  try {
    const v = sessionStorage.getItem(`m2o.xa.view.${appId}.${table}`);
    return v === 'calendar' || v === 'board' || v === 'chart' || v === 'map' ? v : 'list';
  } catch {
    return 'list';
  }
}

/** 一覧。 */
function RecordList({ app, table: t, onOpen, changeKey }: { app: ExtApp; table: ExtTable; onOpen: (id: string) => void; changeKey: string }) {
  const screen = t.screen;
  const columns = screen.list.columns.map((k) => t.fields.find((f) => f.key === k)).filter((f): f is ExtField => !!f);
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState<Filters>({});
  const [sort, setSort] = useState<{ field: string; dir: 'asc' | 'desc' } | null>(screen.list.sort ? { field: screen.list.sort.field, dir: screen.list.sort.dir ?? 'asc' } : null);
  const [page, setPage] = useState(0);
  const [deleted, setDeleted] = useState(false);
  const [data, setData] = useState<Awaited<ReturnType<typeof api.extensionApps.records>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const views = screen.views;
  const available = (['list', 'calendar', 'board', 'chart', 'map'] as const).filter((v) => v === 'list' || views?.[v]);
  const [view, setViewState] = useState<ListView>(() => {
    const v = rememberedView(app.id, t.key);
    return available.includes(v) ? v : 'list';
  });
  const setView = (v: ListView) => {
    setViewState(v);
    try { sessionStorage.setItem(`m2o.xa.view.${app.id}.${t.key}`, v); } catch { /* 覚えられなくても切り替える */ }
  };

  const load = useCallback(() => {
    api.extensionApps.records(app.id, t.key, {
      q: q.trim(), filters, ...(sort ? { sort: sort.field, dir: sort.dir } : {}), offset: page * PAGE_SIZE, limit: PAGE_SIZE, sums: screen.list.sums, deleted,
    }).then((r) => { setData(r); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [app.id, t.key, q, filters, sort, page, deleted, screen.list.sums]);
  useEffect(() => { if (view !== 'list') return; const x = setTimeout(load, q ? 250 : 0); return () => clearTimeout(x); }, [load, q, view]);
  useEffect(() => { if (changeKey && view === 'list') load(); }, [changeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const setFilter = (key: string, v: unknown) => {
    setPage(0);
    setFilters((cur) => {
      const next = { ...cur };
      if (v === '' || v === null || v === undefined || (typeof v === 'object' && !Object.values(v as object).some(Boolean))) delete next[key];
      else next[key] = v;
      return next;
    });
  };
  const toggleSort = (key: string) => {
    setPage(0);
    setSort((s) => (s?.field === key ? (s.dir === 'asc' ? { field: key, dir: 'desc' } : null) : { field: key, dir: 'asc' }));
  };

  return (
    <div className="xa-list">
      <div className="row wrap">
        <button className={adding ? 'btn small' : 'btn ghost small'} onClick={() => setAdding(!adding)} disabled={deleted}>足す</button>
        <ImportButton app={app} table={t} onDone={(text) => { setNote(text); load(); }} />
        <button className="btn ghost small" onClick={() => void api.extensionApps.exportFile(app.id, t.key, 'xlsx').catch((e) => setNote(describeError(e, '書き出せませんでした')))}>Excel に書き出す</button>
        <button className="btn ghost small" onClick={() => void api.extensionApps.exportFile(app.id, t.key, 'csv').catch((e) => setNote(describeError(e, '書き出せませんでした')))}>CSV</button>
        {/* Google スプレッドシートへの書き出し（第52章） */}
        <ExportButton kind="extension-table" id={`${app.id}/${t.key}`} label="スプレッドシートに書き出す" />
        {t.print && !deleted && (['list', ...(t.print.labels ? ['labels'] as const : [])] as const).map((kind) => (
          <button key={kind} className="btn ghost small" onClick={() => {
            setNote(null);
            void api.extensionApps.printFile(app.id, t.key, { kind, q: q.trim(), filters, ...(sort ? { sort: sort.field, dir: sort.dir } : {}) })
              .then((chars) => setNote(replacedNote(chars))).catch((e) => setNote(describeError(e, '帳票を作れませんでした')));
          }}>{kind === 'list' ? 'PDF' : 'ラベル'}</button>
        ))}
        {view === 'list' && <label className="small muted xa-check"><input type="checkbox" checked={deleted} onChange={(e) => { setDeleted(e.target.checked); setPage(0); }} /> 削除したもの</label>}
        <input className="xa-search" type="search" value={q} placeholder="探す" aria-label="探す" onChange={(e) => { setQ(e.target.value); setPage(0); }} />
      </div>
      {screen.list.filters.length > 0 && (
        <div className="row wrap xa-filters">
          {screen.list.filters.map((k) => {
            const f = t.fields.find((x) => x.key === k);
            return f ? <FilterControl key={k} app={app} field={f} value={filters[k]} onChange={(v) => setFilter(k, v)} /> : null;
          })}
        </div>
      )}
      {available.length > 1 && (
        <div className="row wrap xa-views" role="tablist" aria-label="見せ方">
          {available.map((v) => (
            <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'btn small' : 'btn ghost small'} onClick={() => setView(v)}>{VIEW_LABELS[v]}</button>
          ))}
        </div>
      )}
      {note && <p className="small" role="status">{note}</p>}
      {adding && (
        <RecordForm app={app} table={t} initial={null} onCancel={() => setAdding(false)}
          onSaved={(r) => { setAdding(false); onOpen(r.id); }} />
      )}
      {view === 'calendar' && views?.calendar && <CalendarPart app={app} table={t} view={views.calendar} q={q} filters={filters} onOpen={onOpen} changeKey={changeKey} />}
      {view === 'board' && views?.board && <BoardPart app={app} table={t} view={views.board} q={q} filters={filters} onOpen={onOpen} changeKey={changeKey} />}
      {view === 'chart' && views?.chart && <ChartPart app={app} table={t} view={views.chart} q={q} filters={filters} changeKey={changeKey} />}
      {view === 'map' && views?.map && (
        <Suspense fallback={<p className="muted">読み込み中…</p>}>
          <MapPart app={app} table={t} view={views.map} q={q} filters={filters} onOpen={onOpen} changeKey={changeKey} />
        </Suspense>
      )}
      {view !== 'list' ? null : error ? <p className="error">{error}</p> : !data ? <p className="muted">読み込み中…</p> : (
        <>
          {data.problems.length > 0 && <p className="small error">{data.problems.join('／')}</p>}
          <div className="row wrap small muted xa-summary">
            <span>{data.total.toLocaleString('ja-JP')} 件</span>
            {screen.list.sums.map((k) => {
              const f = t.fields.find((x) => x.key === k);
              return f && data.sums[k] !== undefined ? <span key={k}>{f.name}の合計 {numberText(f, data.sums[k]!)}</span> : null;
            })}
          </div>
          {data.records.length === 0
            ? <p className="muted">{q || Object.keys(filters).length > 0 ? '当たる記録はありません。' : deleted ? '削除したものはありません。' : 'まだ記録がありません。'}</p>
            : (
              <div className="table-scroll"><table className="table">
                <thead><tr>{columns.map((f) => (
                  <th key={f.key}>
                    {/* 計算の項目は読むたびに計算するので並べ替えない（仕様書 第50.19.7節）。場所も並べ替えない */}
                    {f.type === 'formula' || f.type === 'location' ? f.name : (
                      <button className="link xa-sort" onClick={() => toggleSort(f.key)} aria-label={`${f.name}で並べ替え`}>
                        {f.name}{sort?.field === f.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                      </button>
                    )}
                  </th>
                ))}</tr></thead>
                <tbody>
                  {data.records.map((r) => (
                    <tr key={r.id}>
                      {columns.map((f, i) => {
                        const text = valueText(f, r.values[f.key], r.labels);
                        return <td key={f.key} className={f.type === 'number' ? 'num' : undefined}>
                          {i === 0 ? <button className="link" onClick={() => onOpen(r.id)}>{text || r.title || '（見出しなし）'}</button> : text}
                        </td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          <Pager page={page} total={data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
}

/** 絞り込みの 1 つ（選択肢・人・はい・いいえ・参照は選ぶ。日付・日時は範囲で、使うまで「すべて」とたたんでおく）。 */
function FilterControl({ app, field: f, value, onChange }: { app: ExtApp; field: ExtField; value: unknown; onChange: (v: unknown) => void }) {
  const people = usePeople(f.type === 'person');
  const refs = useRefOptions(app, f.type === 'ref' ? f.table ?? null : null);
  const [open, setOpen] = useState(false);
  if (f.type === 'date' || f.type === 'datetime') {
    const range = (value ?? {}) as { from?: string; to?: string };
    if (!open && !range.from && !range.to) return <button type="button" className="xa-range-open" aria-expanded={false} onClick={() => setOpen(true)}>{f.name}: すべて</button>;
    return (
      <span className="row xa-range" aria-label={f.name}>
        <span className="small muted">{f.name}</span>
        <input type="date" autoFocus={open} value={range.from ?? ''} aria-label={`${f.name}（から）`} onChange={(e) => onChange({ ...range, from: e.target.value || undefined })} />
        <span className="small muted">〜</span>
        <input type="date" value={range.to ?? ''} aria-label={`${f.name}（まで）`} onChange={(e) => onChange({ ...range, to: e.target.value || undefined })} />
        <button type="button" className="btn ghost small" aria-label={`${f.name}をすべてに戻す`} onClick={() => { setOpen(false); onChange(''); }}>すべて</button>
      </span>
    );
  }
  const options: { value: string; label: string }[] = f.type === 'choice' ? (f.choices ?? []).map((c) => ({ value: c, label: c }))
    : f.type === 'bool' ? [{ value: 'true', label: 'はい' }, { value: 'false', label: 'いいえ' }]
    : f.type === 'person' ? people.map((p) => ({ value: p.id, label: p.name }))
    : f.type === 'ref' ? refs.map((r) => ({ value: r.id, label: r.title }))
    : [];
  const current = value === undefined ? '' : String(value);
  return (
    <select value={current} aria-label={f.name} onChange={(e) => onChange(e.target.value === '' ? '' : f.type === 'bool' ? e.target.value === 'true' : e.target.value)}>
      <option value="">{f.name}: すべて</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

/** 表計算のファイルから取り込む。 */
function ImportButton({ app, table, onDone }: { app: ExtApp; table: ExtTable; onDone: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await api.extensionApps.importFile(app.id, table.key, file);
      const skipped = r.skippedCount > 0
        ? `。${r.skippedCount} 行は足せませんでした（${r.skipped.slice(0, 3).map((s) => `${s.row} 行目: ${s.problems.join('・')}`).join('／')}${r.skippedCount > 3 ? ' ほか' : ''}）`
        : '';
      const unmatched = r.columns.filter((c) => !c.field).map((c) => c.header);
      onDone(`${r.created} 件を取り込みました${skipped}${unmatched.length > 0 ? `。使わなかった列: ${unmatched.join('・')}` : ''}`);
    } catch (e) {
      onDone(describeError(e, '取り込めませんでした'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className={`btn ghost small${busy ? ' is-busy' : ''}`}>
      {busy ? '取り込んでいます…' : '取り込む'}
      <input type="file" accept=".csv,.xlsx" hidden disabled={busy} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
  );
}

/** 詳細。 */
/**
 * 保存したときに値を変えたことの知らせ（数を桁に丸めたなど。第50.19.11節）を、記録の ID ごとに 1 度だけ渡す置き場。
 * フォームは保存すると閉じて詳細を開くので、詳細の側で読み出して出す。
 */
const savedNotes = new Map<string, string[]>();

function RecordDetail({ app, table: t, id, onOpen, changeKey }: {
  app: ExtApp; table: ExtTable; id: string; onOpen: (table: string | null, recordId: string | null) => void; changeKey: string;
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.extensionApps.get>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(() => {
    api.extensionApps.get(app.id, t.key, id).then((r) => {
      setData(r);
      setError(null);
      const n = savedNotes.get(id);
      if (n) { savedNotes.delete(id); setNote(n.join('／')); }
    }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [app.id, t.key, id]);
  useEffect(load, [load]);
  useEffect(() => { if (changeKey) load(); }, [changeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const fields = ordered(t);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); load(); } catch (e) { setError(describeError(e, 'できませんでした')); } finally { setBusy(false); }
  };
  return (
    <div className="xa-detail">
      <BackButton label={t.name} onClick={() => onOpen(t.key, null)} />
      {error && <p className="error">{error}</p>}
      {!data ? (!error && <p className="muted">読み込み中…</p>) : editing ? (
        <RecordForm app={app} table={t} initial={data.record} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); load(); }} />
      ) : (
        <>
          <div className="row wrap">
            <h3 className="xa-title">{data.record.title || '（見出しなし）'}</h3>
            {data.record.deletedAt && <span className="badge">削除済み</span>}
            <span className="row xa-actions">
              {data.record.deletedAt
                ? <button className="btn small" disabled={busy} onClick={() => void act(() => api.extensionApps.restore(app.id, t.key, id))}>戻す</button>
                : <>
                  <button className="btn small" onClick={() => setEditing(true)}>直す</button>
                  {t.print && <button className="btn ghost small" onClick={() => {
                    setNote(null);
                    void api.extensionApps.printFile(app.id, t.key, { id }).then((chars) => setNote(replacedNote(chars))).catch((e) => setNote(describeError(e, '帳票を作れませんでした')));
                  }}>PDF</button>}
                  <button className="btn ghost small" disabled={busy} onClick={() => void act(() => api.extensionApps.remove(app.id, t.key, id))}>削除</button>
                </>}
            </span>
          </div>
          {note && <p className="small" role="status">{note}</p>}
          <dl className="xa-fields">
            {fields.map((f) => {
              const v = data.record.values[f.key];
              return (
                <div key={f.key} className="xa-field">
                  <dt>{f.name}</dt>
                  <dd>{f.type === 'location' && v
                    ? (
                      <Suspense fallback={<span>{valueText(f, v, data.record.labels)}</span>}>
                        <LocationPanel app={app} table={t} recordId={id} field={f} value={v} editable={!data.record.deletedAt} onSaved={load} />
                      </Suspense>
                    )
                    : f.type === 'ref' && typeof v === 'string' && f.table
                    ? <button className="link" onClick={() => onOpen(f.table!, v)}>{valueText(f, v, data.record.labels)}</button>
                    : f.type === 'file' && typeof v === 'string'
                      ? <button className="link" onClick={() => void api.download(v, data.record.labels[v] ?? 'file')}>{valueText(f, v, data.record.labels)}</button>
                      : <span className={f.type === 'longtext' ? 'xa-longtext' : undefined}>{valueText(f, v, data.record.labels) || '—'}</span>}
                  </dd>
                </div>
              );
            })}
          </dl>
          {data.referencedBy.map((g) => {
            const other = app.tables.find((x) => x.key === g.table);
            return (
              <section key={g.table} className="xa-refs">
                <h4>{other?.name ?? g.table}（{g.records.length} 件）</h4>
                <ul>{g.records.map((r) => <li key={r.id}><button className="link" onClick={() => onOpen(g.table, r.id)}>{r.title || '（見出しなし）'}</button></li>)}</ul>
              </section>
            );
          })}
          <p className="small muted">作成 {dateTimeText(data.record.createdAt)}／更新 {dateTimeText(data.record.updatedAt)}
            {' '}<button className="link" onClick={() => setHistoryOpen(!historyOpen)}>{historyOpen ? '変えた記録を閉じる' : '変えた記録'}</button></p>
          {historyOpen && <History app={app} table={t} id={id} labels={data.record.labels} />}
        </>
      )}
    </div>
  );
}

const ACTION_LABELS = { create: '作成', update: '変更', delete: '削除', restore: '戻す' } as const;

/** 変えた記録（誰がいつ何をどう変えたか）。 */
function History({ app, table: t, id, labels }: { app: ExtApp; table: ExtTable; id: string; labels: Record<string, string> }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.extensionApps.history>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.extensionApps.history(app.id, t.key, id).then(setData).catch((e) => setError(describeError(e, '読めませんでした'))); }, [app.id, t.key, id]);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">読み込み中…</p>;
  return (
    <ul className="xa-history">
      {data.changes.map((c, i) => {
        const diffs = c.action === 'update' ? t.fields.filter((f) => JSON.stringify(c.before?.[f.key] ?? null) !== JSON.stringify(c.after?.[f.key] ?? null)) : [];
        return (
          <li key={i}>
            <span className="small muted">{dateTimeText(c.at)} {c.byName}</span> {ACTION_LABELS[c.action]}
            {diffs.length > 0 && <ul>{diffs.map((f) => (
              <li key={f.key} className="small">{f.name}: {valueText(f, c.before?.[f.key], labels) || '（空）'} → {valueText(f, c.after?.[f.key], labels) || '（空）'}</li>
            ))}</ul>}
          </li>
        );
      })}
    </ul>
  );
}

/** 入力（足す・直す）。値は API が確かめ、合わなければ理由を出す。 */
/**
 * 記録の入力（足す・直す）。スマホのページ（第50.5.1節）も使う。
 *
 * @param preset 足すときに先に入れておく値（読んだバーコード・読んだ記録への参照）。入れた項目は尋ねない
 * @param onlyRequired 足すとき、決めていない必須の項目だけを尋ねる（スマホのページ）
 */
export function RecordForm({ app, table: t, initial, onCancel, onSaved, preset, onlyRequired, mobile }: {
  app: ExtApp; table: ExtTable; initial: ExtRecordView | null; onCancel: () => void; onSaved: (r: ExtRecordView, notes?: string[]) => void;
  preset?: Record<string, unknown>; onlyRequired?: boolean;
  /** スマホのページで使う（閉じた箱の計算の「計算して入れる」を出さない。第50.19.8節）。 */
  mobile?: boolean;
}) {
  // 計算の項目は式で計算するので入れない（第50.19.7節）
  const all = ordered(t).filter((f) => f.type !== 'formula');
  const fields = initial || !onlyRequired
    ? all.filter((f) => initial || !preset || !(f.key in preset))
    : all.filter((f) => f.required && (f.default === undefined || f.default === null) && !(preset && f.key in preset));
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    if (initial) return { ...initial.values };
    const v: Record<string, unknown> = { ...preset };
    for (const f of all) {
      if (f.default === undefined || f.default === null || f.key in v) continue;
      v[f.key] = f.type === 'date' && f.default === 'today' ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date()) : f.default;
    }
    return v;
  });
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const missing = fields.some((f) => f.required && isEmpty(values[f.key]) && (f.default === undefined || f.default === null));
  const [calcing, setCalcing] = useState<string | null>(null);
  /** 閉じた箱の計算で、同じ記録の項目から値を出して入れる（保存は人が押す。値は保存のときに普通の値と同じに確かめる）。 */
  const fillByCalc = async (f: ExtField) => {
    const b = f.calc;
    const calc = b ? app.calcs.find((x) => x.key === b.name) : undefined;
    if (!b || !calc) return;
    setProblems([]);
    setCalcing(f.key);
    try {
      const verdict = await verifyCalc(app, calc);
      if (!verdict.usable) { setProblems([`計算「${calc.name}」: ${verdict.reason}`]); return; }
      const input = normalizeInput(calc, Object.fromEntries(Object.entries(b.inputs).map(([ik, fk]) => [ik, values[fk]])));
      if (!input.ok) { setProblems(input.problems.map((p) => `計算「${calc.name}」: ${p}`)); return; }
      const box = new CalcSandbox(app.id, calc);
      try {
        const r = await box.run(input.values);
        if (!r.ok) { setProblems([`計算「${calc.name}」: ${r.error}`]); return; }
        let v = r.output[b.output] ?? null;
        if (typeof v === 'number' && f.decimals !== undefined) v = Number(v.toFixed(f.decimals));
        setValues((cur) => ({ ...cur, [f.key]: v }));
      } finally {
        box.dispose();
      }
    } finally {
      setCalcing(null);
    }
  };
  const save = async () => {
    setBusy(true);
    setProblems([]);
    try {
      const input = Object.fromEntries(Object.entries(values).filter(([k]) => t.fields.find((f) => f.key === k)?.type !== 'formula'));
      const r = initial ? await api.extensionApps.update(app.id, t.key, initial.id, input) : await api.extensionApps.create(app.id, t.key, input);
      if (r.notes?.length && !mobile) savedNotes.set(r.record.id, r.notes);
      onSaved(r.record, r.notes);
    } catch (e) {
      const p = (e as { problems?: string[] }).problems;
      setProblems(p && p.length > 0 ? p : [describeError(e, '保存できませんでした')]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card xa-form">
      {fields.map((f) => (
        <label key={f.key} className="xa-input">
          <span className="small">{f.name}{f.required && <span className="xa-required" aria-label="必須">*</span>}{f.unit ? <span className="muted">（{f.unit}）</span> : null}</span>
          <FieldInput app={app} field={f} value={values[f.key]} labels={initial?.labels ?? {}} mobile={mobile} onChange={(v) => setValues((cur) => ({ ...cur, [f.key]: v }))} />
          {!mobile && f.calc && app.calcs.some((x) => x.key === f.calc!.name) && (
            <button type="button" className="btn ghost small xa-calc-fill" disabled={calcing !== null} onClick={() => void fillByCalc(f)}>{calcing === f.key ? '計算中…' : '計算して入れる'}</button>
          )}
        </label>
      ))}
      {problems.length > 0 && <ul className="error small" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="row">
        <button className="btn small" disabled={busy || missing} onClick={() => void save()}>{initial ? '保存' : '足す'}</button>
        <button className="btn ghost small" onClick={onCancel}>キャンセル</button>
      </div>
    </div>
  );
}

/** 項目の種類ごとの入力の部品（スマホのページのボタンで尋ねる項目にも使う）。 */
export function FieldInput({ app, field: f, value, labels, onChange, mobile }: {
  app: ExtApp; field: ExtField; value: unknown; labels: Record<string, string>; onChange: (v: unknown) => void;
  /** スマホのページで使う（場所の項目に「いまの場所」を出す。第50.19.9節）。 */
  mobile?: boolean;
}) {
  const people = usePeople(f.type === 'person');
  const refs = useRefOptions(app, f.type === 'ref' ? f.table ?? null : null);
  const [uploading, setUploading] = useState(false);
  const [fileName, setFileName] = useState<string | null>(typeof value === 'string' ? labels[value] ?? null : null);
  const [locating, setLocating] = useState<string | null>(null);
  const str = value === null || value === undefined ? '' : String(value);
  switch (f.type) {
    case 'location': {
      const loc = value && typeof value === 'object' ? value as { address?: string | null; lat?: number | null; lng?: number | null; precision?: string | null } : null;
      const address = loc ? loc.address ?? '' : str;
      const here = loc?.precision === 'here' && typeof loc.lat === 'number';
      // 住所を書き換えたら位置は捨てる（保存のときに M2Office が住所から引き直す）
      return (
        <span className="xa-location-input">
          <input value={address} maxLength={200} placeholder="住所" onChange={(e) => onChange(e.target.value ? { address: e.target.value, lat: null, lng: null, precision: null } : null)} />
          {mobile && (
            <button type="button" className="btn ghost small" disabled={locating === '…'} onClick={(e) => {
              e.preventDefault();
              if (!navigator.geolocation) { setLocating('この端末では場所を取れません'); return; }
              setLocating('…');
              navigator.geolocation.getCurrentPosition(
                (p) => { setLocating(null); onChange({ address: address || null, lat: p.coords.latitude, lng: p.coords.longitude, precision: 'here' }); },
                () => setLocating('場所を取れませんでした（ブラウザーの位置の許しを確かめてください）'),
                { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
              );
            }}>{locating === '…' ? '場所を取っています…' : 'いまの場所'}</button>
          )}
          {here && <span className="small muted">いまの場所（{loc!.lat!.toFixed(5)}, {loc!.lng!.toFixed(5)}）</span>}
          {locating && locating !== '…' && <span className="small error">{locating}</span>}
        </span>
      );
    }
    case 'longtext':
      return <textarea rows={4} value={str} maxLength={5000} onChange={(e) => onChange(e.target.value)} />;
    case 'number':
      return <input inputMode="decimal" value={str} onChange={(e) => onChange(e.target.value)} />;
    case 'date':
      return <input type="date" value={str} onChange={(e) => onChange(e.target.value)} />;
    case 'datetime': {
      const local = str ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(str)).replace(' ', 'T') : '';
      return <input type="datetime-local" value={local} onChange={(e) => onChange(e.target.value ? `${e.target.value}:00+09:00` : null)} />;
    }
    case 'bool':
      return <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
    case 'choice': {
      const choices = f.choices ?? [];
      if (f.multiple) {
        const set = new Set(Array.isArray(value) ? value.map(String) : str ? [str] : []);
        return (
          <span className="row wrap">
            {choices.map((c) => (
              <label key={c} className="small xa-check">
                <input type="checkbox" checked={set.has(c)} onChange={(e) => onChange(e.target.checked ? [...set, c] : [...set].filter((x) => x !== c))} /> {c}
              </label>
            ))}
          </span>
        );
      }
      return (
        <select value={str} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">—</option>
          {choices.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      );
    }
    case 'person':
      return (
        <select value={str} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">—</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          {str && !people.some((p) => p.id === str) && <option value={str}>{labels[str] ?? '（見つかりません）'}</option>}
        </select>
      );
    case 'ref':
      return (
        <select value={str} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">—</option>
          {refs.map((r) => <option key={r.id} value={r.id}>{r.title || '（見出しなし）'}</option>)}
          {str && !refs.some((r) => r.id === str) && <option value={str}>{labels[str] ?? '（見つかりません）'}</option>}
        </select>
      );
    case 'file':
      return (
        <span className="row">
          {fileName && <span className="small">{fileName}</span>}
          <label className="btn ghost small">
            {uploading ? '上げています…' : fileName ? '替える' : 'ファイルを選ぶ'}
            <input type="file" hidden disabled={uploading} onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setUploading(true);
              void api.uploadFile(file).then((r) => { setFileName(r.name); onChange(r.id); }).catch(() => setFileName(null)).finally(() => setUploading(false));
            }} />
          </label>
          {fileName && <button className="link small" onClick={(e) => { e.preventDefault(); setFileName(null); onChange(null); }}>外す</button>}
        </span>
      );
    default:
      return <input value={str} maxLength={200} onChange={(e) => onChange(e.target.value)} />;
  }
}

/** 詳細と入力に並べる項目（画面の宣言の順。無ければ表の順）。 */
function ordered(t: ExtTable): ExtField[] {
  const order = t.screen.fields.length > 0 ? t.screen.fields : t.fields.map((f) => f.key);
  const out = order.map((k) => t.fields.find((f) => f.key === k)).filter((f): f is ExtField => !!f);
  return [...out, ...t.fields.filter((f) => !out.includes(f))];
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** 人の項目で選べる利用者（必要なときだけ読む）。 */
let peopleCache: Promise<{ id: string; name: string }[]> | null = null;
function usePeople(enabled: boolean) {
  const [items, setItems] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (!enabled) return;
    peopleCache ??= api.extensionApps.people().then((r) => r.items).catch(() => { peopleCache = null; return []; });
    void peopleCache.then(setItems);
  }, [enabled]);
  return items;
}

/** 参照の項目で選べる記録（参照先の表の、見える記録の最初の 200 件）。 */
function useRefOptions(app: ExtApp, table: string | null) {
  const [items, setItems] = useState<{ id: string; title: string }[]>([]);
  useEffect(() => {
    if (!table) return;
    api.extensionApps.records(app.id, table, { limit: 200 }).then((r) => setItems(r.records.map((x) => ({ id: x.id, title: x.title })))).catch(() => setItems([]));
  }, [app.id, table]);
  return useMemo(() => [...items].sort((a, b) => a.title.localeCompare(b.title, 'ja')), [items]);
}
