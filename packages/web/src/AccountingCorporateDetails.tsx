/**
 * @file 会計の「申告」の、勘定科目内訳明細書と法人事業概況説明書（仕様書 第58.19.3.1節）。額は帳簿から出し、ここでは所在地や用途など、帳簿に無いことだけを足す。
 *
 * 欄は、共通の表（`BK_DETAIL_TABLES`・`BK_OVERVIEW_FIELDS`）から作る。
 */

import { useState, type ReactNode } from 'react';
import {
  BK_OVERVIEW_FIELDS, BK_OVERVIEW_GROUPS, bkDetailTable, bkOverviewField,
  type BkCorpView, type BkDetailCells, type BkDetailColumn, type BkDetailId, type BkDetailRow, type BkDetailSheet, type BkOverviewGroup, type BkOverviewId,
} from '@m2office/shared';
import { monthText } from './AccountingEntry.js';
import { Check, Day, Pick, SheetTable, Text, Yen } from './AccountingReturnParts.js';
import { yen } from './ExpenseForm.js';

type Save = (p: Record<string, unknown>) => Promise<boolean>;
const IDS = Object.keys(BK_OVERVIEW_FIELDS) as BkOverviewId[];

/** 開いたり閉じたりする 1 つの行。 */
function Step({ title, state, open, onToggle, children }: { title: string; state: string; open: boolean; onToggle: () => void; children: () => ReactNode }) {
  return (
    <li className="exp-item">
      <button className="bk-step" aria-expanded={open} onClick={onToggle}><span className="exp-name">{title}</span><span className="bk-state">{state}</span></button>
      {open && children()}
    </li>
  );
}

/** 内訳明細書の一覧。 */
export function CorporateDetails({ v, busy, save }: { v: BkCorpView; busy: boolean; save: Save }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="exp-month">
      <h3>勘定科目内訳明細書</h3>
      <ul className="exp-list">
        {v.details.map((s) => (
          <Step key={s.id} title={bkDetailTable(s.id).label} state={s.rows.length === 0 ? '無い' : s.gaps > 0 ? `${s.rows.length} 件・空き ${s.gaps}` : `${s.rows.length} 件`} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)}>
            {() => <DetailForm s={s} busy={busy} onSave={async (p) => { if (await save(p)) setOpen(null); }} />}
          </Step>
        ))}
      </ul>
    </section>
  );
}

const shown = (c: BkDetailColumn, v: string | number): string => (c.kind === 'yen' ? yen(Number(v)) : c.kind === 'month' ? monthText(String(v)) : c.kind === 'pick' ? c.options?.[String(v)] ?? String(v) : String(v));
/** 会社が直せる欄か。相手の名前は、帳簿に無いときだけ。 */
const editable = (c: BkDetailColumn, r: Pick<BkDetailRow, 'party' | 'added'>): boolean => r.added || !c.book || (c.id === 'name' && !r.party);

/** 1 つの欄。 */
function Cell({ id, c, value, onChange, accounts }: { id: BkDetailId; c: BkDetailColumn; value: string | number | undefined; onChange: (v: string | number) => void; accounts: string[] }) {
  if (c.kind === 'yen') return <Yen label={`${c.label}（円）`} value={Number(value ?? 0)} onChange={onChange} />;
  if (c.kind === 'day') return <Day label={c.label} value={value ? String(value) : null} onChange={onChange} />;
  if (c.kind === 'pick') return <Pick label={c.label} value={String(value ?? '')} options={c.options ?? {}} blank="選んでください" onChange={onChange} />;
  if (c.kind === 'month') return <label>{c.label}<input type="month" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} /></label>;
  if (c.kind === 'number') return <label>{c.label}<input type="number" min={0} step={c.decimals ? 1 / 10 ** c.decimals : 1} value={value ?? ''} onChange={(e) => onChange(e.target.value)} /></label>;
  if (c.id === 'account' && accounts.length > 1) return <Pick label={c.label} value={String(value ?? '')} options={Object.fromEntries(accounts.map((a) => [a, a]))} blank="選んでください" onChange={onChange} />;
  return <Text label={c.label} value={String(value ?? '')} max={c.max ?? 30} wide={(c.max ?? 0) >= 50 && !(id === 'securities')} onChange={onChange} />;
}

/** 1 つの表の下書きと保存。直した欄だけを送る。 */
function DetailForm({ s, busy, onSave }: { s: BkDetailSheet; busy: boolean; onSave: (p: Record<string, unknown>) => Promise<void> }) {
  const t = bkDetailTable(s.id);
  const [edits, setEdits] = useState<Record<string, BkDetailCells>>({});
  const [added, setAdded] = useState<BkDetailCells[]>(() => s.rows.filter((r) => r.added).map((r) => r.cells));
  const book = s.rows.filter((r) => !r.added);
  const accounts = [...new Set(s.rows.map((r) => String(r.cells['account'] ?? '')).filter(Boolean))];
  const can = book.some((r) => !r.rest) || !!t.add;
  const inputs = (r: Pick<BkDetailRow, 'party' | 'added'>, cells: BkDetailCells, set: (id: string, v: string | number) => void) => (
    <div className="exp-grid">{t.columns.filter((c) => editable(c, r)).map((c) => <Cell key={c.id} id={s.id} c={c} value={cells[c.id]} onChange={(x) => set(c.id, x)} accounts={accounts} />)}</div>
  );
  const fact = (r: BkDetailRow) => t.columns.filter((c) => !editable(c, r) && c.id !== 'name' && r.cells[c.id] !== undefined).map((c) => `${c.label} ${shown(c, r.cells[c.id]!)}`).join('　');
  return (
    <form className="bk-detail exp-outside" onSubmit={(e) => { e.preventDefault(); void onSave({ table: s.id, rows: book.filter((r) => edits[r.key]).map((r) => ({ key: r.key, party: r.party, cells: edits[r.key] })), ...(t.add ? { added } : {}) }); }}>
      {book.map((r) => {
        const title = r.party || String(r.cells['name'] ?? r.cells['item'] ?? r.cells['bank'] ?? r.cells['kind'] ?? r.cells['account'] ?? '') || '名前の分からない相手';
        if (r.rest) return <p key={r.key} className="small">{title}　{fact(r)}{r.cells['memo'] ? `　${r.cells['memo']}` : ''}</p>;
        return (
          <fieldset key={r.key} className="bk-options"><legend>{title}</legend>
            {fact(r) && <p className="small">{fact(r)}</p>}
            {inputs(r, { ...r.cells, ...edits[r.key] }, (id, x) => setEdits((cur) => ({ ...cur, [r.key]: { ...cur[r.key], [id]: x } })))}
          </fieldset>
        );
      })}
      {added.map((cells, i) => (
        <fieldset key={`+${i}`} className="bk-options"><legend>{t.add} {i + 1}</legend>
          {inputs({ party: '', added: true }, cells, (id, x) => setAdded(added.map((y, k) => (k === i ? { ...y, [id]: x } : y))))}
          <div className="row"><button type="button" className="link small" aria-label={`${t.add} ${i + 1} を外す`} onClick={() => setAdded(added.filter((_, k) => k !== i))}>外す</button></div>
        </fieldset>
      ))}
      {t.add && <div className="row"><button type="button" className="btn ghost small" onClick={() => setAdded([...added, {}])}>{t.add}を足す</button></div>}
      {can && <div className="row"><button className="btn small" disabled={busy}>保存</button></div>}
    </form>
  );
}

/** 概況説明書の一覧。終わりに、会社が中身を確かめる。 */
export function CorporateOverview({ v, busy, save }: { v: BkCorpView; busy: boolean; save: Save }) {
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (id: string) => setOpen(open === id ? null : id);
  const { values, checked } = v.answers.overview;
  const { autos, sheets, months } = v.overview;
  const done = async (p: Record<string, unknown>) => { if (await save(p)) setOpen(null); };
  const missing = months.filter((m) => m.tax === null || m.staff === null);
  return (
    <section className="exp-month">
      <h3>法人事業概況説明書</h3>
      <ul className="exp-list">
        {sheets.map((s) => <Step key={s.id} title={s.title.replace(/^法人事業概況説明書 /, '')} state="帳簿から" open={open === s.id} onToggle={() => toggle(s.id)}>{() => <div className="bk-detail exp-outside"><SheetTable s={s} /></div>}</Step>)}
        {missing.length > 0 && <Step title="月ごとの源泉徴収税額と人数" state={Object.keys(v.answers.overview.months).length > 0 ? '入れました' : '給与を払っていれば'} open={open === 'months'} onToggle={() => toggle('months')}>{() => <MonthForm v={v} missing={missing} busy={busy} onSave={(m) => done({ months: m })} />}</Step>}
        {(Object.entries(BK_OVERVIEW_GROUPS) as [BkOverviewGroup, string][]).map(([g, title]) => {
          const told = IDS.filter((id) => bkOverviewField(id).group === g && (values[id] ?? autos[id] ?? '2') !== '2').length;
          return <Step key={g} title={title} state={told > 0 ? `${told} つ` : '無い'} open={open === g} onToggle={() => toggle(g)}>{() => <OverviewForm g={g} v={v} busy={busy} onSave={(x) => done({ values: x })} />}</Step>;
        })}
      </ul>
      <div className="row wrap">{checked ? <span className="small">この年度の中身を確かめました</span> : <button className="btn small" disabled={busy} onClick={() => void save({ checked: true })}>この内容で合っている</button>}</div>
    </section>
  );
}

/** 1 つのまとまりの欄。帳簿から分かった値のままなら、答えとしては残さない（帳簿が変わればついてくる）。 */
function OverviewForm({ g, v, busy, onSave }: { g: BkOverviewGroup; v: BkCorpView; busy: boolean; onSave: (p: Record<string, string>) => Promise<void> }) {
  const { autos } = v.overview;
  const ids = IDS.filter((id) => bkOverviewField(id).group === g);
  const [d, setD] = useState<Record<string, string>>(() => Object.fromEntries(ids.map((id) => [id, v.answers.overview.values[id] ?? autos[id] ?? ''])));
  const put = (id: string, x: string) => setD((cur) => ({ ...cur, [id]: x }));
  const isYes = (id: BkOverviewId) => bkOverviewField(id).kind === 'yes';
  const send = () => onSave(Object.fromEntries(ids.map((id) => { const x = isYes(id) ? (d[id] === '1' ? '1' : '2') : d[id]!; return [id, x === (autos[id] ?? (isYes(id) ? '2' : '')) ? '' : x]; })));
  return (
    <form className="bk-detail exp-outside" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <div className="exp-grid">
        {ids.filter((id) => !isYes(id)).map((id) => {
          const f = bkOverviewField(id);
          const value = d[id]!;
          if (f.kind === 'long') return <label key={id} className="exp-wide">{f.label}<textarea rows={3} maxLength={f.max} value={value} onChange={(e) => put(id, e.target.value)} /></label>;
          if (f.kind === 'pick') return <Pick key={id} label={f.label} value={value} options={f.options ?? {}} blank="選んでください" onChange={(x) => put(id, x)} />;
          if (f.kind === 'yen') return <Yen key={id} label={f.label} value={Number(value || 0)} onChange={(n) => put(id, n ? String(n) : '')} />;
          if (f.kind === 'time') return <label key={id}>{f.label}<input type="time" value={value} onChange={(e) => put(id, e.target.value)} /></label>;
          if (f.kind === 'text') return <Text key={id} label={f.label} value={value} max={f.max ?? 20} onChange={(x) => put(id, x)} />;
          return <label key={id}>{f.label}<input type="number" min={0} {...(f.kind === 'percent' ? { max: 100, step: 0.1 } : { max: 10 ** (f.max ?? 6) - 1 })} value={value} onChange={(e) => put(id, e.target.value)} /></label>;
        })}
      </div>
      {ids.filter(isYes).map((id) => <Check key={id} label={bkOverviewField(id).label} value={d[id] === '1'} onChange={(yes) => put(id, yes ? '1' : '2')} />)}
      <div className="row"><button className="btn small" disabled={busy}>保存</button></div>
    </form>
  );
}

/** 給与をつないでいない会社の、月ごとの源泉徴収税額と人数。 */
function MonthForm({ v, missing, busy, onSave }: { v: BkCorpView; missing: BkCorpView['overview']['months']; busy: boolean; onSave: (m: Record<string, { tax: string; staff: string }>) => Promise<void> }) {
  const told = v.answers.overview.months;
  const [d, setD] = useState(() => Object.fromEntries(missing.map((m) => [m.month, { tax: String(told[m.month]?.tax ?? ''), staff: String(told[m.month]?.staff ?? '') }])));
  const put = (m: string, p: Partial<{ tax: string; staff: string }>) => setD((cur) => ({ ...cur, [m]: { ...cur[m]!, ...p } }));
  return (
    <form className="bk-detail exp-outside" onSubmit={(e) => { e.preventDefault(); void onSave(d); }}>
      <div className="table-scroll"><table className="table bk-table" aria-label="月ごとの源泉徴収税額と人数">
        <thead><tr><th>月</th><th>源泉徴収税額（円）</th><th>給与を払った人数</th></tr></thead>
        <tbody>{missing.map((m) => (
          <tr key={m.month}><th scope="row">{monthText(m.month)}</th>
            <td>{m.tax === null ? <input type="number" min={0} aria-label={`${monthText(m.month)}の源泉徴収税額`} value={d[m.month]!.tax} onChange={(e) => put(m.month, { tax: e.target.value })} /> : yen(m.tax)}</td>
            <td>{m.staff === null ? <input type="number" min={0} aria-label={`${monthText(m.month)}の人数`} value={d[m.month]!.staff} onChange={(e) => put(m.month, { staff: e.target.value })} /> : m.staff}</td></tr>
        ))}</tbody>
      </table></div>
      <div className="row"><button className="btn small" disabled={busy}>保存</button></div>
    </form>
  );
}
