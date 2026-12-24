/**
 * @file 宣言で作る拡張機能の画面の部品（予定表・かんばん・グラフ。仕様書 第50.19.7節）。
 *
 * 一覧と同じ検索と絞り込みを受けて、同じ表の記録を別の形で見せる。
 * 予定表は日付の項目の日に記録を並べ、かんばんは選択肢の列に並べてカードを動かせば項目を直し、グラフは件数か合計を出す。
 * 記録の中身は利用者が書いたデータとして、文字のまま出す（HTML として解釈しない）。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, describeError, type ExtApp, type ExtField, type ExtGroups, type ExtRecordView, type ExtTable, type ExtViews } from './api.js';
import { valueText } from './ExtensionApps.js';

type Filters = Record<string, unknown>;

/** 予定表の 1 か月に並べる件数の上限（第50.19.7節）。 */
const CALENDAR_MAX = 500;

/** かんばんの列ごとに並べる件数の上限（第50.19.7節）。 */
const BOARD_COLUMN_MAX = 50;

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

/** 日本時間の今日（YYYY-MM-DD）。 */
const todayJst = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());

/** 日付の文字に日数を足す。 */
function addDays(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** 日付・日時の値を日本時間の日付にする。 */
function dayOf(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(t));
}

/** 日時の値の日本時間の時刻（「10:00」）。日付だけなら空。 */
function timeOf(v: unknown): string {
  if (typeof v !== 'string' || /^\d{4}-\d{2}-\d{2}$/.test(v)) return '';
  const t = Date.parse(v);
  return Number.isNaN(t) ? '' : new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' }).format(new Date(t));
}

/** 予定表。月ごとの表に、日付の項目の日（終わりの日の項目があればその日まで）に記録を並べる。 */
export function CalendarPart({ app, table: t, view, q, filters, onOpen, changeKey }: {
  app: ExtApp; table: ExtTable; view: NonNullable<ExtViews['calendar']>; q: string; filters: Filters; onOpen: (id: string) => void; changeKey: string;
}) {
  const [month, setMonth] = useState(() => todayJst().slice(0, 7));
  const [records, setRecords] = useState<ExtRecordView[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = `${month}-01`;
  const last = addDays(`${new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 7)}-01`, -1);
  const dateField = t.fields.find((f) => f.key === view.date);

  const load = useCallback(() => {
    const base = { q: q.trim(), limit: CALENDAR_MAX };
    // その月に始まるもの。終わりの日の項目があれば、前の月から続いているものも
    const inMonth = api.extensionApps.records(app.id, t.key, { ...base, filters: { ...filters, [view.date]: { from: first, to: last } }, sort: view.date });
    const carried = view.end
      ? api.extensionApps.records(app.id, t.key, { ...base, filters: { ...filters, [view.date]: { to: addDays(first, -1) }, [view.end]: { from: first } } })
      : Promise.resolve(null);
    Promise.all([inMonth, carried]).then(([a, b]) => {
      const seen = new Set<string>();
      setRecords([...(b?.records ?? []), ...a.records].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))));
      setMore(a.total > a.records.length || (b ? b.total > b.records.length : false));
      setError(null);
    }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [app.id, t.key, q, filters, view.date, view.end, first, last]);
  useEffect(() => { const x = setTimeout(load, q ? 250 : 0); return () => clearTimeout(x); }, [load, q]);
  useEffect(() => { if (changeKey) load(); }, [changeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 日 → その日の記録
  const byDay = useMemo(() => {
    const m = new Map<string, ExtRecordView[]>();
    for (const r of records ?? []) {
      const start = dayOf(r.values[view.date]);
      if (!start) continue;
      const endDay = view.end ? dayOf(r.values[view.end]) : null;
      let d = start < first ? first : start;
      const stop = endDay && endDay > start ? (endDay > last ? last : endDay) : start;
      for (let i = 0; d <= stop && i < 62; i++, d = addDays(d, 1)) m.set(d, [...(m.get(d) ?? []), r]);
    }
    return m;
  }, [records, view.date, view.end, first, last]);

  const shift = (n: number) => {
    const y = Number(month.slice(0, 4));
    const mo = Number(month.slice(5, 7)) - 1 + n;
    setMonth(new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7));
  };
  const lead = new Date(`${first}T00:00:00Z`).getUTCDay();
  const days = Number(last.slice(8, 10));
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => addDays(first, i))];
  while (cells.length % 7 !== 0) cells.push(null);
  const today = todayJst();

  return (
    <div className="xa-cal">
      <div className="row wrap xa-cal-head">
        <button className="btn ghost small" onClick={() => shift(-1)} aria-label="前の月">‹</button>
        <strong>{Number(month.slice(0, 4))}年{Number(month.slice(5, 7))}月</strong>
        <button className="btn ghost small" onClick={() => shift(1)} aria-label="次の月">›</button>
        {month !== today.slice(0, 7) && <button className="btn ghost small" onClick={() => setMonth(today.slice(0, 7))}>今日</button>}
        <span className="small muted">{dateField?.name}</span>
      </div>
      {error && <p className="error">{error}</p>}
      {more && <p className="small muted">この月は {CALENDAR_MAX} 件までを並べています。絞り込むと全部が出ます。</p>}
      <div className="xa-cal-grid" role="grid" aria-label={`${Number(month.slice(5, 7))}月の予定表`}>
        {WEEKDAYS.map((w) => <div key={w} className="xa-cal-wd small muted" role="columnheader">{w}</div>)}
        {cells.map((d, i) => (
          <div key={d ?? `x${i}`} role="gridcell" className={`xa-cal-day${d === today ? ' today' : ''}${d ? '' : ' blank'}`}>
            {d && <span className="xa-cal-num small">{Number(d.slice(8, 10))}</span>}
            {d && (byDay.get(d) ?? []).map((r) => (
              <button key={r.id} className="xa-cal-item small" onClick={() => onOpen(r.id)} title={r.title}>
                {timeOf(r.values[view.date]) && <span className="muted">{timeOf(r.values[view.date])} </span>}{r.title || '（見出しなし）'}
              </button>
            ))}
          </div>
        ))}
      </div>
      {records === null && !error && <p className="muted">読み込み中…</p>}
    </div>
  );
}

/** かんばん。選択肢ごとの列に記録を並べ、カードを別の列へ動かせばその項目を直す。 */
export function BoardPart({ app, table: t, view, q, filters, onOpen, changeKey }: {
  app: ExtApp; table: ExtTable; view: NonNullable<ExtViews['board']>; q: string; filters: Filters; onOpen: (id: string) => void; changeKey: string;
}) {
  const field = t.fields.find((f) => f.key === view.field);
  const [records, setRecords] = useState<ExtRecordView[] | null>(null);
  const [counts, setCounts] = useState<ExtGroups | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const load = useCallback(() => {
    Promise.all([
      api.extensionApps.records(app.id, t.key, { q: q.trim(), filters, limit: CALENDAR_MAX }),
      api.extensionApps.groups(app.id, t.key, { group: view.field, q: q.trim(), filters }),
    ]).then(([r, g]) => { setRecords(r.records); setCounts(g); setError(null); })
      .catch((e) => setError(describeError(e, '読めませんでした')));
  }, [app.id, t.key, q, filters, view.field]);
  useEffect(() => { const x = setTimeout(load, q ? 250 : 0); return () => clearTimeout(x); }, [load, q]);
  useEffect(() => { if (changeKey) load(); }, [changeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!field) return null;
  const choices = field.choices ?? [];
  const countOf = (v: string | null) => counts?.groups.find((g) => g.value === v)?.count ?? 0;
  const columns: (string | null)[] = [...choices, ...(countOf(null) > 0 ? [null] : [])];
  // カードに添える項目（見出しとかんばんの項目のほかの、一覧の列から 2 つ）。見出しの項目が一覧の最初の列とは限らない
  const extra = t.screen.list.columns.map((k) => t.fields.find((f) => f.key === k)).filter((f): f is ExtField => !!f && f.key !== field.key && f.key !== t.screen.title).slice(0, 2);

  const move = async (id: string, to: string) => {
    const r = records?.find((x) => x.id === id);
    if (!r || r.values[field.key] === to) return;
    setRecords((cur) => cur?.map((x) => (x.id === id ? { ...x, values: { ...x.values, [field.key]: to } } : x)) ?? null);
    // 件数も動かしておく（読み直しが届くまで、列の件数と「ほか〇件」が合うように）
    const from = (r.values[field.key] ?? null) as string | null;
    setCounts((cur) => {
      if (!cur) return cur;
      const groups = cur.groups.map((g) => (g.value === from ? { ...g, count: g.count - 1 } : g.value === to ? { ...g, count: g.count + 1 } : g));
      return { ...cur, groups: groups.some((g) => g.value === to) ? groups : [...groups, { value: to, count: 1 }] };
    });
    try {
      await api.extensionApps.update(app.id, t.key, id, { [field.key]: to });
      load();
    } catch (e) {
      setError(describeError(e, '動かせませんでした'));
      load();
    }
  };

  return (
    <div className="xa-board" aria-label={`${field.name}のかんばん`}>
      {error && <p className="error">{error}</p>}
      {records === null && !error && <p className="muted">読み込み中…</p>}
      {records && (
        <div className="xa-board-cols">
          {columns.map((c) => {
            const cards = records.filter((r) => (c === null ? r.values[field.key] === null || r.values[field.key] === undefined : r.values[field.key] === c)).slice(0, BOARD_COLUMN_MAX);
            const key = c ?? '';
            return (
              <section key={key} className={`xa-board-col${over === key && dragging ? ' over' : ''}`}
                onDragOver={(e) => { if (c !== null && dragging) { e.preventDefault(); setOver(key); } }}
                onDragLeave={() => setOver((o) => (o === key ? null : o))}
                onDrop={(e) => { e.preventDefault(); setOver(null); const id = e.dataTransfer.getData('text/plain'); if (c !== null && id) void move(id, c); }}>
                <h4 className="small">{c ?? '（なし）'} <span className="muted">{countOf(c).toLocaleString('ja-JP')}</span></h4>
                {cards.map((r) => (
                  <button key={r.id} className="xa-card" draggable
                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', r.id); e.dataTransfer.effectAllowed = 'move'; setDragging(r.id); }}
                    onDragEnd={() => { setDragging(null); setOver(null); }}
                    onClick={() => onOpen(r.id)}>
                    <span>{r.title || '（見出しなし）'}</span>
                    {extra.map((f) => { const text = valueText(f, r.values[f.key], r.labels); return text ? <span key={f.key} className="small muted">{text}</span> : null; })}
                  </button>
                ))}
                {countOf(c) > cards.length && <span className="small muted">ほか {(countOf(c) - cards.length).toLocaleString('ja-JP')} 件（絞り込むと出ます）</span>}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** まとまりの値を見出しにする。 */
function groupLabel(f: ExtField | undefined, v: string | boolean | null, labels: Record<string, string>, by: 'day' | 'month'): string {
  if (v === null) return '（空）';
  if (typeof v === 'boolean') return v ? 'はい' : 'いいえ';
  if (f && (f.type === 'date' || f.type === 'datetime')) {
    return by === 'month' ? `${Number(v.slice(0, 4))}年${Number(v.slice(5, 7))}月` : `${Number(v.slice(5, 7))}/${Number(v.slice(8, 10))}`;
  }
  return labels[v] ?? v;
}

/** グラフ。項目ごとの件数（数の項目を宣言していれば合計）を、棒か線で出す。 */
export function ChartPart({ app, table: t, view, q, filters, changeKey }: {
  app: ExtApp; table: ExtTable; view: NonNullable<ExtViews['chart']>; q: string; filters: Filters; changeKey: string;
}) {
  const group = t.fields.find((f) => f.key === view.group);
  const sumField = view.sum ? t.fields.find((f) => f.key === view.sum) : undefined;
  const [data, setData] = useState<ExtGroups | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.extensionApps.groups(app.id, t.key, { group: view.group, by: view.by, ...(view.sum ? { sum: view.sum } : {}), q: q.trim(), filters })
      .then((g) => { setData(g); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [app.id, t.key, view.group, view.by, view.sum, q, filters]);
  useEffect(() => { const x = setTimeout(load, q ? 250 : 0); return () => clearTimeout(x); }, [load, q]);
  useEffect(() => { if (changeKey) load(); }, [changeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">読み込み中…</p>;
  const dated = group?.type === 'date' || group?.type === 'datetime';
  // 日付は古い順（空は除く）、ほかは多い順。選択肢は宣言の順
  const rows = dated
    ? data.groups.filter((g) => g.value !== null).sort((a, b) => String(a.value).localeCompare(String(b.value)))
    : group?.type === 'choice'
      ? [...data.groups].sort((a, b) => ((group.choices ?? []).indexOf(String(a.value)) + 1 || 999) - ((group.choices ?? []).indexOf(String(b.value)) + 1 || 999))
      : data.groups;
  const amount = (g: { count: number; sum?: number }) => (sumField ? g.sum ?? 0 : g.count);
  const text = (n: number) => (sumField ? valueText(sumField, n, {}) : `${n.toLocaleString('ja-JP')} 件`);
  const max = Math.max(1, ...rows.map(amount));
  const title = `${group?.name ?? ''}ごとの${sumField ? `${sumField.name}の合計` : '件数'}`;
  if (rows.length === 0) return <p className="muted">まだ記録がありません。</p>;
  return (
    <figure className="xa-chart" aria-label={title}>
      <figcaption className="small muted">{title}（全部で {data.total.toLocaleString('ja-JP')} 件）</figcaption>
      {view.kind === 'line' && rows.length > 1 ? <LineChart rows={rows.map((g) => ({ label: groupLabel(group, g.value, data.labels, view.by), value: amount(g) }))} max={max} text={text} /> : (
        <ul className="xa-bars">
          {rows.map((g) => (
            <li key={String(g.value)}>
              <span className="xa-bar-label small">{groupLabel(group, g.value, data.labels, view.by)}</span>
              <span className="xa-bar-track"><span className="xa-bar" style={{ width: `${(amount(g) / max) * 100}%` }} /></span>
              <span className="xa-bar-value small num">{text(amount(g))}</span>
            </li>
          ))}
          {data.rest && <li><span className="xa-bar-label small muted">そのほか</span><span className="xa-bar-track" /><span className="xa-bar-value small num muted">{text(amount(data.rest))}</span></li>}
        </ul>
      )}
    </figure>
  );
}

/** 線のグラフ（日付ごと）。値は点の上に、見出しは下に出す。 */
function LineChart({ rows, max, text }: { rows: { label: string; value: number }[]; max: number; text: (n: number) => string }) {
  const w = 640;
  const h = 200;
  const pad = 28;
  const step = (w - pad * 2) / Math.max(1, rows.length - 1);
  const pts = rows.map((r, i) => ({ ...r, x: pad + i * step, y: h - pad - (r.value / max) * (h - pad * 2) }));
  const every = Math.ceil(rows.length / 12);
  return (
    <div className="xa-line">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={rows.map((r) => `${r.label} ${text(r.value)}`).join('、')}>
        <line x1={pad} y1={h - pad} x2={w - pad} y2={h - pad} className="xa-axis" />
        <polyline points={pts.map((p) => `${p.x},${p.y}`).join(' ')} className="xa-polyline" />
        {pts.map((p, i) => (
          <g key={p.label}>
            <circle cx={p.x} cy={p.y} r={3.5} className="xa-dot"><title>{`${p.label} ${text(p.value)}`}</title></circle>
            {i % every === 0 && <text x={p.x} y={h - 8} textAnchor="middle" className="xa-tick">{p.label}</text>}
          </g>
        ))}
      </svg>
    </div>
  );
}
