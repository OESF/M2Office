/**
 * @file 会計の「申告」（仕様書 第58.19節）。帳簿から作った消費税の申告書の欄と計算のわけを見て、会社の情報を入れ、e-Tax に読み込むファイルを作る画面。
 *
 * M2Office は申告も納付もしない。署名して送るのは会社の代表者で、ここでは出した日だけを残す。
 */

import { useCallback, useEffect, useState } from 'react';
import {
  BK_CT_SPECIALS, BK_RETURN_FORMATS, BK_SIMPLE_KINDS, bkBoxNo, bkShiftMonth, type BkAccount, type BkClosingAnswers, type BkCtAnswers, type BkCtSpecial, type BkFiler, type BkRefundAccount, type BkReturnFormat, type BkReturnView,
} from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { YenInput } from './AccountingClosing.js';
import { monthText } from './AccountingEntry.js';
import { api, describeError, type AccountingOverview } from './api.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

const num = (n: number | null) => (n === null ? '' : n.toLocaleString('ja-JP'));
const dayText = (d: string) => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;

/** 申告の画面（経理の担当だけ）。 */
export function AccountingReturn({ o, changeKey, onTab }: { o: AccountingOverview; changeKey: string; onTab: (t: AccountingTab) => void }) {
  const [v, setV] = useState<BkReturnView | null>(null);
  const [year, setYear] = useState<string | undefined>();
  const [open, setOpen] = useState<string | null>(null);
  const [filer, setFiler] = useState(false);
  const [on, setOn] = useState(today());
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback((y?: string) => api.accounting.taxReturn(y).then((r) => { setV(r.return); setYear(r.return.to); }).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })), []);
  useEffect(() => { void load(year); }, [load, year, changeKey, o.open]);
  const run = async (fn: () => Promise<{ return: BkReturnView } | string | void>) => {
    setBusy(true);
    try { const r = await fn(); if (r && typeof r === 'object') setV(r.return); else await load(year); setNote(typeof r === 'string' ? { kind: 'ok', text: r } : null); } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); } finally { setBusy(false); }
  };
  if (!v) return <><ExpenseNoteText note={note} />{!note && <p className="muted">読み込み中…</p>}</>;
  const save = (patch: Partial<BkCtAnswers>) => void run(() => api.accounting.answerReturn(v.to, patch));
  const saveClosing = (patch: Partial<BkClosingAnswers>) => void run(async () => { await api.accounting.answerClosing(v.to, patch); });
  const write = (format: BkReturnFormat) => run(async () => { const { name, notes } = await api.accounting.returnFile(v.to, format); return `「${name}」を作りました。${notes.map((n) => `${n}。`).join('')}`; });
  const t = v.total;
  const late = !v.answers.filed && !!t && today() > v.due;
  const toggle = (id: string) => setOpen(open === id ? null : id);
  return (
    <div className="exp-review bk-closing">
      <div className="row wrap exp-bar">
        <label>年度<select value={v.to} onChange={(e) => setYear(e.target.value)}>{v.years.map((y) => <option key={y} value={y}>{monthText(bkShiftMonth(y, -11))} から {monthText(y)}</option>)}</select></label>
        {!v.exempt && <span className={late ? 'exp-warn small' : 'muted small'}>{v.answers.filed ? `${dayText(v.answers.filed.on)}に出しました` : `期限は ${dayText(v.due)}${late ? ' でした。早めに出してください' : ''}`}</span>}
      </div>
      <ExpenseNoteText note={note} />
      {v.exempt ? <p>免税の会社なので、消費税の申告は要りません。</p> : (
        <>
          {v.changed && <p className="exp-warn small">出した後に、申告書の数字が変わっています。納める額が増えたなら修正申告、減ったなら更正の請求を、税務署に出します。</p>}
          {v.stop && <p className="exp-warn small">{v.stop}</p>}
          {t && (
            <section className="card exp-form">
              <h3>消費税　{t.sum >= 0 ? `納める額 ${yen(t.sum)}` : `戻る額 ${yen(-t.sum)}`}</h3>
              <p className="muted small">国の消費税 {yen(t.national)}　地方消費税 {yen(t.local)}</p>
              {v.todo.length > 0 && <ul className="bk-checks" aria-label="残っていること">{v.todo.map((x) => <li key={x} className="is-warn">{x}</li>)}</ul>}
              {v.notes.map((n) => <p key={n} className="small">{n}</p>)}
              <div className="row wrap">
                {(Object.entries(BK_RETURN_FORMATS) as [BkReturnFormat, string][]).map(([f, label]) => <button key={f} className={f === 'xtx' ? 'btn small' : 'btn ghost small'} disabled={busy || (f === 'xtx' && v.todo.length > 0)} onClick={() => void write(f)}>{label}</button>)}
                {v.todo.some((x) => x.startsWith('決算')) && <button className="btn ghost small" onClick={() => onTab('closing')}>決算を開く</button>}
              </div>
              {v.todo.length === 0 && (v.answers.filed
                ? <div className="row"><button className="link small" disabled={busy} onClick={() => void run(() => api.accounting.fileReturn(v.to, null))}>出した日を消す</button></div>
                : <div className="row wrap exp-bar"><label>e-Tax で出した日<input type="date" value={on} max={today()} onChange={(e) => setOn(e.target.value)} /></label><button className="btn ghost small" disabled={busy || !on} onClick={() => void run(() => api.accounting.fileReturn(v.to, on))}>出したことを残す</button></div>)}
            </section>
          )}
          <Answers v={v} accounts={o.accounts} save={save} saveClosing={saveClosing} />
          <section className="exp-month">
            <div className="row wrap exp-bar"><h3>申告書に書く会社の情報</h3><span className="grow" />{!filer && <button className="btn ghost small" onClick={() => setFiler(true)}>{v.filerGaps.length > 0 ? '入れる' : '直す'}</button>}</div>
            {filer ? <FilerForm v={v} busy={busy} onSave={(f) => void run(async () => { await api.accounting.saveFiler(f); setFiler(false); return '保存しました。'; })} onCancel={() => setFiler(false)} />
              : <p className="small">{v.filer.name || '（名前なし）'}　{v.offices.find((x) => x.code === v.filer.taxOffice)?.name ?? '税務署は未定'}{v.filer.taxOffice && '税務署'}　{v.filer.representative}</p>}
          </section>
          {v.sheets.length > 0 && (
            <section className="exp-month">
              <h3>申告書の欄</h3>
              <ul className="exp-list">
                {v.sheets.map((s) => (
                  <li key={s.id} className="exp-item">
                    <button className="bk-step" aria-expanded={open === s.id} onClick={() => toggle(s.id)}><span className="exp-name">{s.title}</span></button>
                    {open === s.id && (
                      <div className="bk-detail exp-outside"><div className="table-scroll"><table className="table bk-table bk-return" aria-label={s.title}>
                        <thead><tr><th>欄</th>{s.split && <><th className="num">軽減 6.24%</th><th className="num">標準 7.8%</th></>}<th className="num">{s.split ? '合計' : '額'}</th></tr></thead>
                        <tbody>{s.rows.map((r) => (
                          <tr key={r.no} className={r.no === '26' && !s.split ? 'is-strong' : ''}>
                            <th scope="row">{bkBoxNo(r.no)} {r.label}<span className="muted small">{r.how}</span></th>
                            {s.split && <><td className="num">{num(r.a)}</td><td className="num">{num(r.b)}</td></>}
                            <td className="num">{r.text && r.c === 0 ? r.text : num(r.c)}</td>
                          </tr>
                        ))}</tbody>
                      </table></div></div>
                    )}
                  </li>
                ))}
                <li className="exp-item">
                  <button className="bk-step" aria-expanded={open === 'sources'} onClick={() => toggle('sources')}><span className="exp-name">帳簿から集めた額</span></button>
                  {open === 'sources' && <div className="bk-detail exp-outside"><Sources v={v} accounts={o.accounts} /></div>}
                </li>
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** 帳簿の、どの科目のどの税率から来たか。 */
function Sources({ v, accounts }: { v: BkReturnView; accounts: BkAccount[] }) {
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? id;
  return (
    <div className="table-scroll"><table className="table bk-table" aria-label="帳簿から集めた額">
      <thead><tr><th>科目</th><th>区分</th><th className="num">税率</th><th className="num">税込の額</th><th className="num">行</th></tr></thead>
      <tbody>{v.sources.map((s) => <tr key={`${s.label}${s.accountId}${s.rate}`}><th scope="row">{name(s.accountId)}</th><td>{s.label}</td><td className="num">{s.rate ? `${s.rate}%` : ''}</td><td className="num">{num(s.amount)}</td><td className="num">{num(s.count)}</td></tr>)}</tbody>
    </table></div>
  );
}

/** 帳簿だけでは分からないことの答え。 */
function Answers({ v, accounts, save, saveClosing }: { v: BkReturnView; accounts: BkAccount[]; save: (p: Partial<BkCtAnswers>) => void; saveClosing: (p: Partial<BkClosingAnswers>) => void }) {
  const a = v.answers;
  const flip = (k: BkCtSpecial, yes: boolean) => save({ specials: yes ? [...a.specials, k] : a.specials.filter((x) => x !== k) });
  return (
    <section className="card exp-form">
      <h3>確かめること</h3>
      <div className="exp-grid">
        {!a.noBase && <YenInput label="2 つ前の年度の課税売上高（税抜きの円）" value={a.baseSales ?? v.baseFromBooks} onSave={(baseSales) => save({ baseSales })} />}
        {v.founded && <label>設立の日<input type="date" value={a.foundedOn ?? ''} min={`${v.from}-01`} onChange={(e) => save({ foundedOn: e.target.value || null })} /></label>}
        {v.interim.national + v.interim.local > 0 && <LocalInterim v={v} saveClosing={saveClosing} />}
      </div>
      <label className="exp-check"><input type="checkbox" checked={a.noBase} onChange={(e) => save({ noBase: e.target.checked })} />2 つ前の年度は、まだ会社が無かった</label>
      <label className="exp-check"><input type="checkbox" checked={a.extended} onChange={(e) => save({ extended: e.target.checked })} />申告の期限を 1 か月延ばす届出を出してある</label>
      {v.rule === 'simple' && v.kinds.length > 0 && (
        <div className="exp-grid">{v.kinds.map((k) => (
          <label key={k.accountId}>「{accounts.find((x) => x.id === k.accountId)?.name ?? k.accountId}」の事業の種類<select value={k.kind} onChange={(e) => saveClosing({ simpleKinds: { ...Object.fromEntries(v.kinds.map((x) => [x.accountId, x.kind])), [k.accountId]: Number(e.target.value) } })}>
            {k.kind === 0 && <option value={0}>選んでください</option>}{BK_SIMPLE_KINDS.map((x) => <option key={x.kind} value={x.kind}>{x.label}（{x.rate}%）</option>)}</select></label>
        ))}</div>
      )}
      <p className="small">この年度に、次のことがありましたか。</p>
      {(Object.entries(BK_CT_SPECIALS) as [BkCtSpecial, string][]).map(([k, label]) => <label key={k} className="exp-check"><input type="checkbox" checked={a.specials.includes(k)} onChange={(e) => flip(k, e.target.checked)} />{label}</label>)}
      <label className="exp-check"><input type="checkbox" checked={a.checked} disabled={a.specials.length > 0} onChange={(e) => save({ checked: e.target.checked })} />どれも無い</label>
    </section>
  );
}

/** 中間に納めた額のうち、地方消費税の額。 */
function LocalInterim({ v, saveClosing }: { v: BkReturnView; saveClosing: (p: Partial<BkClosingAnswers>) => void }) {
  const total = v.interim.national + v.interim.local;
  return <YenInput label={`中間に納めた ${yen(total)}のうち、地方消費税（円）`} value={v.interim.local} onSave={(n) => void api.accounting.closing(v.to).then((r) => { const i = r.closing.answers.interimConsumption; if (i) saveClosing({ interimConsumption: { ...i, local: n ?? 0 } }); })} />;
}

const BLANK: BkRefundAccount = { kind: 'bank', bank: '', bankKind: 1, branch: '', branchKind: 2, deposit: 1, number: '', symbol: '' };

/** 申告書に書く会社の情報を入れる欄。暗証番号は聞かない。 */
function FilerForm({ v, busy, onSave, onCancel }: { v: BkReturnView; busy: boolean; onSave: (f: Partial<BkFiler>) => void; onCancel: () => void }) {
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
        {text('etaxId', 'e-Tax の利用者識別番号（16 桁）', 19, { digits: true })}
        {text('corporateNumber', '法人番号（13 桁）', 13, { digits: true })}
        {text('name', '会社の名前', 30)}
        {text('nameKana', '会社の名前のフリガナ', 60)}
        {text('postalCode', '郵便番号', 8)}
        {text('address', '会社の所在地', 100, { wide: true })}
        {text('phone', '電話番号', 20)}
        {text('representative', '代表者の名前', 30)}
        {text('representativeKana', '代表者のフリガナ', 60)}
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
