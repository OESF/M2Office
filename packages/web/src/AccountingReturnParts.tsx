/**
 * @file 会計の「申告」（仕様書 第58.19節）の、消費税と法人税で同じ部品。年度の選択・ファイルを作って出した日を残す欄・会社の情報・申告書の欄。
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { bkBoxNo, bkShiftMonth, fillMyNumbers, isMyNumber, myNumberDigits, myNumberPeople, type BkFiler, type BkIncomeRead, type BkPriorRead, type BkPriorUndo, type BkRefundAccount, type BkReturnSheet } from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { toYen } from './AccountingClosing.js';
import { monthText } from './AccountingEntry.js';
import { api, describeError, saveBlob } from './api.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

const num = (n: number | string | null | undefined) => (n === null || n === undefined ? '' : typeof n === 'string' ? n : n.toLocaleString('ja-JP'));
/** 日付の文字。 */
export const dayText = (d: string) => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;

/** 2 つの申告の、同じ形のところ。 */
interface Filed { to: string; years: string[]; due: string; todo: string[]; notes: string[]; stop: string; changed: boolean; answers: { filed: { on: string } | null }; filer: BkFiler; filerGaps: string[]; offices: { code: string; name: string }[] }

/** 申告の読み込みと、残した後の読み直し。 */
export function useReturn<V extends Filed>(fetch: (year?: string) => Promise<{ return: V }>, changeKey: string) {
  const [v, setV] = useState<V | null>(null);
  const [year, setYear] = useState<string | undefined>();
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback((y?: string) => fetch(y).then((r) => { setV(r.return); setYear(r.return.to); }).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })), [fetch]);
  useEffect(() => { void load(year); }, [load, year, changeKey]);
  /** 直して読み直す。文を返せば、その文を出す。 */
  const run = async (fn: () => Promise<{ return: V } | string | void>): Promise<boolean> => {
    setBusy(true);
    try { const r = await fn(); if (r && typeof r === 'object') setV(r.return); else await load(year); setNote(typeof r === 'string' ? { kind: 'ok', text: r } : null); return true; } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); return false; } finally { setBusy(false); }
  };
  return { v, setYear, note, busy, run };
}

/** 年度の選択と期限。 */
export function YearBar({ v, onYear, due }: { v: Filed; onYear: (y: string) => void; due: boolean }) {
  const late = due && !v.stop && !v.answers.filed && today() > v.due;
  return (
    <div className="row wrap exp-bar">
      <label>年度<select value={v.to} onChange={(e) => onYear(e.target.value)}>{v.years.map((y) => <option key={y} value={y}>{monthText(bkShiftMonth(y, -11))} から {monthText(y)}</option>)}</select></label>
      {due && <span className={late ? 'exp-warn small' : 'muted small'}>{v.answers.filed ? `${dayText(v.answers.filed.on)}に出しました` : `期限は ${dayText(v.due)}${late ? ' でした。早めに出してください' : ''}`}</span>}
    </div>
  );
}

/** 納める額と、残っていることと、ファイル。 */
export function FileCard<F extends string>({ v, title, sum, children, formats, first, blocked, busy, write, onFiled, onTab, filedLabel = 'e-Tax で出した日' }: {
  v: Filed; title: string; sum: number; children: ReactNode; formats: Partial<Record<F, string>>; first: F; blocked: (f: F) => boolean; busy: boolean; write: (f: F) => void; onFiled: (on: string | null) => void; onTab?: ((t: AccountingTab) => void) | undefined; filedLabel?: string;
}) {
  const [on, setOn] = useState(today());
  return (
    <section className="card exp-form">
      <h3>{title}　{sum >= 0 ? `納める額 ${yen(sum)}` : `戻る額 ${yen(-sum)}`}</h3>
      {children}
      {v.todo.length > 0 && <ul className="bk-checks" aria-label="残っていること">{v.todo.map((x) => <li key={x} className="is-warn">{x}</li>)}</ul>}
      {v.notes.map((n) => <p key={n} className="small">{n}</p>)}
      <div className="row wrap">
        {(Object.entries(formats) as [F, string][]).map(([f, label]) => <button key={f} className={f === first ? 'btn small' : 'btn ghost small'} disabled={busy || blocked(f)} onClick={() => write(f)}>{label}</button>)}
        {onTab && v.todo.some((x) => x.startsWith('決算')) && <button className="btn ghost small" onClick={() => onTab('closing')}>決算を開く</button>}
      </div>
      {v.todo.length === 0 && (v.answers.filed
        ? <div className="row"><button className="link small" disabled={busy} onClick={() => onFiled(null)}>出した日を消す</button></div>
        : <div className="row wrap exp-bar"><label>{filedLabel}<input type="date" value={on} max={today()} onChange={(e) => setOn(e.target.value)} /></label><button className="btn ghost small" disabled={busy || !on} onClick={() => onFiled(on)}>出したことを残す</button></div>)}
    </section>
  );
}

/** ファイルを選ぶボタン。 */
export function FilePick({ label, accept, multiple, busy, onFiles }: { label: string; accept: string; multiple?: boolean; busy: boolean; onFiles: (files: File[]) => void }) {
  return <label className={`btn ghost small exp-pick${busy ? ' is-busy' : ''}`}>{label}<input type="file" accept={accept} multiple={multiple} disabled={busy} aria-label={label} onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length > 0) onFiles(f); }} /></label>;
}

/** 前の年の申告書として選べるファイル。 */
export const PRIOR_FILES = '.xtx,application/pdf,image/jpeg,image/png,image/webp';
/** 前の年の申告書を、いくつか読み込んだ結果。`undo` は、後に入れたものから戻すので新しい順。 */
export interface PriorResult extends BkIncomeRead { undo: BkPriorUndo[] }

/** 前の年の申告書を 1 つずつ読み、結果をまとめる（同じ答えに書き足すので、順に読む）。 */
export async function readPriorFiles(files: File[], send: (f: File) => Promise<{ read: BkPriorRead }>, onAt: (at: string) => void): Promise<PriorResult> {
  const all: PriorResult = { done: [], check: [], skipped: [], undo: [] };
  for (const [i, f] of files.entries()) {
    onAt(files.length > 1 ? `${i + 1} / ${files.length} を読み取っています…` : '読み取っています…');
    try {
      const { read } = await send(f);
      for (const k of ['done', 'check', 'skipped'] as const) all[k].push(...read[k].filter((x) => !all[k].includes(x)));
      if (read.undo) all.undo.unshift(read.undo);
    } catch (e) { all.skipped.push(`${f.name}: ${describeError(e, '読めませんでした')}`); }
  }
  return all;
}

/** 書類を読み取った結果。入れた後に答えを直したら、元に戻すボタンは出さない（直した分まで消えるため）。 */
export function ReadResult({ got, busy, onUndo, onClose }: { got: BkIncomeRead; busy: boolean; onUndo?: (() => void) | undefined; onClose: () => void }) {
  const part = (title: string, list: string[], tone: string) => list.length > 0 && <><h4>{title}</h4><ul className="bk-checks">{list.map((x, i) => <li key={i} className={tone}>{x}</li>)}</ul></>;
  return (
    <div className="card exp-form bk-read" role="status">
      {part('入れました', got.done, '')}
      {part('確かめてください', got.check, 'is-warn')}
      {part('入れていません', got.skipped, 'is-warn')}
      <div className="row"><button className="btn ghost small" onClick={onClose}>閉じる</button>{onUndo && <button className="btn ghost small" disabled={busy} onClick={onUndo}>元に戻す</button>}</div>
    </div>
  );
}

/** 保存する前の、個人の申告のデータ。 */
export interface UnsavedReturn { name: string; notes: string[]; xml: string }

/** 個人の申告のデータを、番号を書き込む前の形で受け取る。 */
export const readReturn = async (r: Promise<{ name: string; notes: string[]; blob: Blob }>): Promise<UnsavedReturn> => { const { name, notes, blob } = await r; return { name, notes, xml: await blob.text() }; };

/**
 * マイナンバーを打って、個人の申告のデータを保存する欄（第61.11節、ADR-0204）。
 *
 * 番号はこの部品の状態にだけあり、閉じると消える。サーバーにも、ブラウザーの保存領域にも渡さない。
 */
export function MyNumberSave({ file, onCancel }: { file: UnsavedReturn; onCancel: () => void }) {
  const people = useMemo(() => myNumberPeople(file.xml), [file]);
  const [typed, setTyped] = useState<string[]>(() => people.map(() => ''));
  /** 保存した後の知らせ。打った欄のあった場所に出す（画面の上に出すと、見えないところに行く） */
  const [done, setDone] = useState('');
  useEffect(() => { setDone(''); setTyped(people.map(() => '')); }, [people]);
  const numbers = typed.map(myNumberDigits);
  const wrong = numbers.map((n) => n.length >= 12 && !isMyNumber(n));
  const ready = numbers.some((n) => n !== '') && numbers.every((n) => n === '' || isMyNumber(n));
  const save = (list: string[]) => {
    saveBlob(new Blob([fillMyNumbers(file.xml, list)], { type: 'application/xml' }), file.name);
    const empty = people.filter((_, i) => !list[i]).map((p) => p.name);
    setTyped(people.map(() => ''));
    setDone([`「${file.name}」を作りました`, ...(empty.length > 0 ? [`${empty.join('・')}さんのマイナンバーの欄は空けてあります`] : []), ...(empty.length < people.length ? ['マイナンバーが入っているので、送り終えたらファイルを消してください'] : []), ...file.notes].map((x) => `${x}。`).join(''));
  };
  if (done) return <ExpenseNoteText note={{ kind: 'ok', text: done }} />;
  return (
    <form className="card exp-form" autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (ready) save(numbers); }}>
      <h3>マイナンバー</h3>
      <p className="small">この端末の中で、ファイルにだけ書き込みます。M2Office には送りません。</p>
      <div className="exp-grid">
        {people.map((p, i) => (
          <label key={i}>{p.name}{p.owner && '（本人）'}
            <input autoFocus={i === 0} inputMode="numeric" autoComplete="off" maxLength={20} value={typed[i]} aria-invalid={wrong[i]} onChange={(e) => setTyped(typed.map((x, k) => (k === i ? e.target.value : x)))} />
            {wrong[i] && <span className="exp-warn small">番号が違うようです。12 桁を確かめてください</span>}
          </label>
        ))}
      </div>
      <div className="row wrap">
        <button className="btn small" disabled={!ready}>番号を入れて保存</button>
        <button type="button" className="btn ghost small" onClick={() => save(people.map(() => ''))}>番号を入れずに保存</button>
        <button type="button" className="btn ghost small" onClick={onCancel}>キャンセル</button>
      </div>
    </form>
  );
}

/** 申告書に書く会社の情報（消費税と法人税で同じもの）。個人事業では、法人番号・代表者・e-Tax の利用者識別番号を聞かない。 */
export function FilerSection({ v, busy, run, sole = false, save = api.accounting.saveFiler }: { v: Filed; busy: boolean; run: (fn: () => Promise<string>) => Promise<boolean>; sole?: boolean; save?: (f: Partial<BkFiler>) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="exp-month">
      <div className="row wrap exp-bar"><h3>{sole ? '申告書に書く情報' : '申告書に書く会社の情報'}</h3><span className="grow" />{!open && <button className="btn ghost small" onClick={() => setOpen(true)}>{v.filerGaps.length > 0 ? '入れる' : '直す'}</button>}</div>
      {open ? <FilerForm v={v} busy={busy} sole={sole} onSave={(f) => void run(async () => { await save(f); setOpen(false); return '保存しました。'; })} onCancel={() => setOpen(false)} />
        : <p className="small">{v.filer.name || '（名前なし）'}　{v.offices.find((x) => x.code === v.filer.taxOffice)?.name ?? '税務署は未定'}{v.filer.taxOffice && '税務署'}　{sole ? '' : v.filer.representative}</p>}
    </section>
  );
}

/** 額の欄（入れている間の字を持ち、離れたら整える）。 */
export function Yen({ label, value, onChange, minus, empty = '0' }: { label: string; value: number; onChange: (n: number) => void; minus?: boolean; /** 空のときに薄く出す文 */ empty?: string }) {
  const shown = value === 0 ? '' : value.toLocaleString('ja-JP');
  const [text, setText] = useState(shown);
  useEffect(() => setText((cur) => ((toYen(cur) ?? 0) === value ? cur : shown)), [value, shown]);
  return <label>{label}<input inputMode={minus ? 'text' : 'numeric'} value={text} placeholder={empty} onChange={(e) => { setText(e.target.value); onChange(toYen(e.target.value) ?? 0); }} onBlur={() => setText(shown)} /></label>;
}

/** 1 行の文字の欄。 */
export const Text = ({ label, value, max, wide, onChange }: { label: string; value: string; max: number; wide?: boolean; onChange: (s: string) => void }) => <label className={wide ? 'exp-wide' : ''}>{label}<input value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} /></label>;
/** 日付の欄。 */
export const Day = ({ label, value, onChange }: { label: string; value: string | null; onChange: (s: string) => void }) => <label>{label}<input type="date" value={value ?? ''} onChange={(e) => onChange(e.target.value)} /></label>;
/** 当てはまるかの欄。 */
export const Check = ({ label, value, onChange }: { label: string; value: boolean; onChange: (b: boolean) => void }) => <label className="exp-check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
/** 1 つを選ぶ欄。`asIs` なら、選ぶものを書いた順に並べる（ふつうは番号の順）。 */
export const Pick = ({ label, value, options, blank, asIs, onChange }: { label: string; value: string; options: Record<string, string>; blank?: string; asIs?: boolean; onChange: (s: string) => void }) => (
  <label>{label}<select value={value} onChange={(e) => onChange(e.target.value)}>{blank !== undefined && <option value="">{blank}</option>}{(asIs ? Object.entries(options) : Object.entries(options).sort(([a], [b]) => a.localeCompare(b))).map(([k, x]) => <option key={k} value={k}>{x}</option>)}</select></label>
);

/** 行を足したり外したりする一覧。 */
export function Rows<T>({ name, rows, max, blank, onChange, children }: { name: string; rows: T[]; max: number; blank: () => T; onChange: (rows: T[]) => void; children: (row: T, set: (p: Partial<T>) => void) => ReactNode }) {
  return (
    <>
      {rows.map((r, i) => (
        <fieldset key={i} className="bk-options"><legend>{name} {i + 1}</legend>
          <div className="exp-grid">{children(r, (p) => onChange(rows.map((x, k) => (k === i ? { ...x, ...p } : x))))}</div>
          <div className="row"><button type="button" className="link small" aria-label={`${name} ${i + 1} を外す`} onClick={() => onChange(rows.filter((_, k) => k !== i))}>外す</button></div>
        </fieldset>
      ))}
      {rows.length < max && <div className="row"><button type="button" className="btn ghost small" onClick={() => onChange([...rows, blank()])}>{name}を足す</button></div>}
    </>
  );
}

/** 申告書の 1 つの様式の表。 */
export function SheetTable({ s, strong }: { s: BkReturnSheet; strong?: string }) {
  const heads = s.cols ?? (s.split ? ['軽減 6.24%', '標準 7.8%', '合計'] : ['額']);
  // 還付の明細書には、相手や所在地など、字の列がある
  const side = (k: number) => (s.id.startsWith('R:') && s.rows.some((r) => typeof r.cells?.[k] === 'string') ? '' : 'num');
  return (
    <div className="table-scroll"><table className="table bk-table bk-return" aria-label={s.title}>
      <thead><tr><th>欄</th>{heads.map((h, k) => <th key={k} className={side(k)}>{h}</th>)}</tr></thead>
      <tbody>{s.rows.map((r, i) => (
        <tr key={`${r.no}-${i}`} className={strong && r.no === strong && !s.split ? 'is-strong' : ''}>
          <th scope="row">{strong ? bkBoxNo(r.no) : r.no} {r.label}<span className="muted small">{r.how}</span></th>
          {heads.map((_, k) => <td key={k} className={side(k)}>{r.cells ? num(r.cells[k]) : s.split && k < 2 ? num(k === 0 ? r.a : r.b) : k < heads.length - 1 ? '' : r.text && r.c === 0 ? r.text : num(r.c)}</td>)}
        </tr>
      ))}</tbody>
    </table></div>
  );
}

/** 申告書の欄と、計算のわけ。 */
export function SheetList({ sheets, strong, extra }: { sheets: BkReturnSheet[]; strong?: string; extra?: { title: string; body: ReactNode } }) {
  const [open, setOpen] = useState<string | null>(null);
  const item = (id: string, title: string, body: () => ReactNode) => (
    <li key={id} className="exp-item">
      <button className="bk-step" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}><span className="exp-name">{title}</span></button>
      {open === id && <div className="bk-detail exp-outside">{body()}</div>}
    </li>
  );
  return (
    <section className="exp-month">
      <h3>申告書の欄</h3>
      <ul className="exp-list">
        {sheets.map((s) => item(s.id, s.title, () => <SheetTable s={s} {...(strong ? { strong } : {})} />))}
        {extra && item('extra', extra.title, () => extra.body)}
      </ul>
    </section>
  );
}

const BLANK: BkRefundAccount = { kind: 'bank', bank: '', bankKind: 1, branch: '', branchKind: 2, deposit: 1, number: '', symbol: '' };

/** 申告書に書く会社の情報を入れる欄。暗証番号は聞かない。 */
function FilerForm({ v, busy, onSave, onCancel, sole }: { v: Filed; busy: boolean; onSave: (f: Partial<BkFiler>) => void; onCancel: () => void; sole: boolean }) {
  const [f, setF] = useState(v.filer);
  const [office, setOffice] = useState(v.offices.find((x) => x.code === v.filer.taxOffice)?.name ?? '');
  const text = (k: 'name' | 'nameKana' | 'postalCode' | 'address' | 'phone' | 'representative' | 'representativeKana' | 'corporateNumber' | 'etaxId', label: string, max: number, o: { wide?: boolean; digits?: boolean } = {}) => (
    <label className={o.wide ? 'exp-wide' : ''}>{label}<input value={f[k]} maxLength={max} inputMode={o.digits ? 'numeric' : undefined} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
  );
  const r = f.refund;
  const setR = (p: Partial<BkRefundAccount>) => setF({ ...f, refund: { ...(r ?? BLANK), ...p } });
  const found = v.offices.filter((x) => x.name === office.trim().replace(/税務署$/, ''));
  return (
    <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); onSave({ ...f, taxOffice: found[0]?.code ?? '' }); }}>
      <div className="exp-grid">
        <label>税務署<input list="bk-offices" value={office} placeholder="麹町" onChange={(e) => setOffice(e.target.value)} aria-invalid={!!office && found.length === 0} /><datalist id="bk-offices">{v.offices.map((x) => <option key={x.code} value={x.name} />)}</datalist>{office && found.length === 0 && <span className="exp-warn small">一覧にある名前を選んでください</span>}</label>
        {!sole && text('etaxId', 'e-Tax の利用者識別番号（16 桁）', 19, { digits: true })}
        {!sole && text('corporateNumber', '法人番号（13 桁）', 13, { digits: true })}
        {text('name', sole ? '名前' : '会社の名前', 30)}
        {text('nameKana', sole ? '名前のフリガナ' : '会社の名前のフリガナ', 60)}
        {text('postalCode', '郵便番号', 8)}
        {text('address', sole ? '納税地（住所か事業所）' : '会社の所在地', 100, { wide: true })}
        {text('phone', '電話番号', 20)}
        {!sole && text('representative', '代表者の名前', 30)}
        {!sole && text('representativeKana', '代表者のフリガナ', 60)}
      </div>
      <label className="exp-check"><input type="checkbox" checked={!!r} onChange={(e) => setF({ ...f, refund: e.target.checked ? BLANK : null })} />税金が戻るときに受け取る口座を入れる</label>
      {r && (
        <div className="exp-grid">
          <label>受け取り方<select value={r.kind} onChange={(e) => setR({ kind: e.target.value === 'post' ? 'post' : 'bank', number: '', symbol: '' })}><option value="bank">銀行など</option><option value="post">ゆうちょ銀行</option></select></label>
          {r.kind === 'post' ? <><label>記号（5 桁）<input inputMode="numeric" value={r.symbol} maxLength={5} onChange={(e) => setR({ symbol: e.target.value })} /></label><label>番号（8 桁まで）<input inputMode="numeric" value={r.number} maxLength={8} onChange={(e) => setR({ number: e.target.value })} /></label></> : (
            <>
              <label>金融機関の名前<input value={r.bank} maxLength={30} onChange={(e) => setR({ bank: e.target.value })} /></label>
              <label>その種類<select value={r.bankKind} onChange={(e) => setR({ bankKind: Number(e.target.value) as BkRefundAccount['bankKind'] })}>{['銀行', '金庫', '組合', '農協', '漁協'].map((x, n) => <option key={x} value={n + 1}>{x}</option>)}</select></label>
              <label>店の名前<input value={r.branch} maxLength={30} onChange={(e) => setR({ branch: e.target.value })} /></label>
              <label>店の種類<select value={r.branchKind} onChange={(e) => setR({ branchKind: Number(e.target.value) as BkRefundAccount['branchKind'] })}>{['本店', '支店', '本所', '支所', '出張所'].map((x, n) => <option key={x} value={n + 1}>{x}</option>)}</select></label>
              <label>預金の種類<select value={r.deposit} onChange={(e) => setR({ deposit: Number(e.target.value) as 1 | 2 })}><option value={1}>普通</option><option value={2}>当座</option></select></label>
              <label>口座の番号<input inputMode="numeric" value={r.number} maxLength={7} onChange={(e) => setR({ number: e.target.value })} /></label>
            </>
          )}
        </div>
      )}
      <div className="row"><button className="btn small" disabled={busy || (!!office && found.length === 0)}>保存</button><button type="button" className="btn ghost small" onClick={onCancel}>キャンセル</button></div>
    </form>
  );
}
