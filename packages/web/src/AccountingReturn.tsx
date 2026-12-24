/**
 * @file 会計の「申告」（仕様書 第58.19節）。帳簿から作った申告書の欄と計算のわけを見て、会社の情報を入れ、e-Tax に読み込むファイルを作る画面。法人税は `AccountingCorporate.tsx`。
 *
 * M2Office は申告も納付もしない。署名して送るのは会社の代表者で、ここでは出した日だけを残す。
 */

import { useState } from 'react';
import { BK_CT_SPECIALS, BK_RETURN_FORMATS, BK_SIMPLE_KINDS, type BkAccount, type BkClosingAnswers, type BkCtAnswers, type BkCtRefund, type BkCtSpecial, type BkReturnFormat, type BkReturnView } from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { YenInput } from './AccountingClosing.js';
import { AccountingCorporate } from './AccountingCorporate.js';
import { AccountingDeadlines } from './AccountingDeadlines.js';
import { FileCard, FilerSection, MyNumberSave, SheetList, YearBar, readReturn, useReturn, type UnsavedReturn } from './AccountingReturnParts.js';
import { api, type AccountingOverview } from './api.js';
import { ExpenseNoteText, yen } from './ExpenseForm.js';

const num = (n: number) => n.toLocaleString('ja-JP');

/** 申告の画面（経理の担当だけ）。法人税と消費税を切り替える。個人事業会計では消費税だけ。 */
export function AccountingReturn({ o, changeKey, onTab, sole }: { o: AccountingOverview; changeKey: string; onTab: (t: AccountingTab) => void; sole?: boolean }) {
  const [tax, setTax] = useState<'corporate' | 'consumption'>('corporate');
  const key = `${changeKey}|${o.open}`;
  if (sole) return <div className="exp-review bk-closing"><Consumption o={o} changeKey={key} onTab={onTab} sole /></div>;
  return (
    <div className="exp-review bk-closing">
      <AccountingDeadlines changeKey={key} onTab={onTab} />
      <div className="segmented" role="group" aria-label="税の種類">{([['corporate', '法人税'], ['consumption', '消費税']] as const).map(([k, label]) => <button key={k} className={tax === k ? 'on' : ''} aria-pressed={tax === k} onClick={() => setTax(k)}>{label}</button>)}</div>
      {tax === 'corporate' ? <AccountingCorporate changeKey={key} onTab={onTab} /> : <Consumption o={o} changeKey={key} onTab={onTab} />}
    </div>
  );
}

/** 消費税の申告。 */
function Consumption({ o, changeKey, onTab, sole }: { o: AccountingOverview; changeKey: string; onTab: (t: AccountingTab) => void; sole?: boolean }) {
  const { v, setYear, note, busy, run } = useReturn(api.accounting.taxReturn, changeKey);
  /** 番号を打つ前の、個人の e-Tax のデータ。答えや年度を変えたら捨てる */
  const [file, setFile] = useState<UnsavedReturn | null>(null);
  if (!v) return <><ExpenseNoteText note={note} />{!note && <p className="muted">読み込み中…</p>}</>;
  const save = (patch: Partial<BkCtAnswers>) => { setFile(null); void run(() => api.accounting.answerReturn(v.to, patch)); };
  const saveClosing = (patch: Partial<BkClosingAnswers>) => { setFile(null); void run(async () => { await api.accounting.answerClosing(v.to, patch); }); };
  const write = (format: BkReturnFormat) => void run(async () => { if (sole && format === 'xtx') { setFile(await readReturn(api.accounting.returnData(v.to))); return; } setFile(null); const { name, notes } = await api.accounting.returnFile(v.to, format); return `「${name}」を作りました。${notes.map((n) => `${n}。`).join('')}`; });
  const t = v.total;
  return (
    <>
      {sole && <AccountingDeadlines changeKey={`${changeKey}|${v.answers.filed?.on ?? ''}`} onTab={onTab} />}
      <YearBar v={v} onYear={(y) => { setFile(null); setYear(y); }} due={!v.exempt} />
      <ExpenseNoteText note={note} />
      {v.exempt ? <p>{sole ? '免税の事業者' : '免税の会社'}なので、消費税の申告は要りません。</p> : (
        <>
          {v.changed && <p className="exp-warn small">出した後に、申告書の数字が変わっています。納める額が増えたなら修正申告、減ったなら更正の請求を、税務署に出します。</p>}
          {v.stop && <p className="exp-warn small">{v.stop}</p>}
          {t && (
            <FileCard<BkReturnFormat> v={v} title="消費税" sum={t.sum} formats={v.noFile ? { pdf: BK_RETURN_FORMATS.pdf } : BK_RETURN_FORMATS} first="xtx" blocked={(f) => f === 'xtx' && v.todo.length > 0} busy={busy} write={write} onFiled={(on) => void run(() => api.accounting.fileReturn(v.to, on))} onTab={onTab}>
              <p className="muted small">国の消費税 {yen(t.national)}　地方消費税 {yen(t.local)}</p>
              {v.noFile && <p className="small">{v.noFile}。</p>}
            </FileCard>
          )}
          {file && <MyNumberSave file={file} onCancel={() => setFile(null)} />}
          <Answers v={v} accounts={o.accounts} save={save} saveClosing={saveClosing} sole={sole} />
          {v.refund && <Refund key={v.to} v={v} busy={busy} save={(refund) => save({ refund: refund as BkCtAnswers['refund'] })} />}
          <FilerSection v={v} busy={busy} run={(fn) => { setFile(null); return run(fn); }} sole={sole} />
          {v.sheets.length > 0 && <SheetList sheets={v.sheets} strong="26" extra={{ title: '帳簿から集めた額', body: <Sources v={v} accounts={o.accounts} /> }} />}
        </>
      )}
    </>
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
function Answers({ v, accounts, save, saveClosing, sole }: { v: BkReturnView; accounts: BkAccount[]; save: (p: Partial<BkCtAnswers>) => void; saveClosing: (p: Partial<BkClosingAnswers>) => void; sole?: boolean }) {
  const a = v.answers;
  const flip = (k: BkCtSpecial, yes: boolean) => save({ specials: yes ? [...a.specials, k] : a.specials.filter((x) => x !== k) });
  return (
    <section className="card exp-form">
      <h3>確かめること</h3>
      <div className="exp-grid">
        {!a.noBase && <YenInput label={sole ? '2 年前の課税売上高（税抜きの円）' : '2 つ前の年度の課税売上高（税抜きの円）'} value={a.baseSales ?? v.baseFromBooks} onSave={(baseSales) => save({ baseSales })} />}
        {v.founded && <label>{sole ? '事業を始めた日' : '設立の日'}<input type="date" value={a.foundedOn ?? ''} min={`${v.from}-01`} onChange={(e) => save({ foundedOn: e.target.value || null })} /></label>}
        {v.interim.national + v.interim.local > 0 && <LocalInterim v={v} saveClosing={saveClosing} />}
      </div>
      <label className="exp-check"><input type="checkbox" checked={a.noBase} onChange={(e) => save({ noBase: e.target.checked })} />{sole ? '2 年前は、まだ事業をしていなかった' : '2 つ前の年度は、まだ会社が無かった'}</label>
      {/* 期限を延ばす届出は法人だけ（個人事業の期限は翌年 3 月 31 日） */}
      {!sole && <label className="exp-check"><input type="checkbox" checked={a.extended} onChange={(e) => save({ extended: e.target.checked })} />申告の期限を 1 か月延ばす届出を出してある</label>}
      {v.rule === 'simple' && v.kinds.length > 0 && (
        <div className="exp-grid">{v.kinds.map((k) => (
          <label key={k.accountId}>「{accounts.find((x) => x.id === k.accountId)?.name ?? k.accountId}」の事業の種類<select value={k.kind} onChange={(e) => saveClosing({ simpleKinds: { ...Object.fromEntries(v.kinds.map((x) => [x.accountId, x.kind])), [k.accountId]: Number(e.target.value) } })}>
            {k.kind === 0 && <option value={0}>選んでください</option>}{BK_SIMPLE_KINDS.map((x) => <option key={x.kind} value={x.kind}>{x.label}（{x.rate}%）</option>)}</select></label>
        ))}</div>
      )}
      <p className="small">{sole ? 'この年' : 'この年度'}に、次のことがありましたか。</p>
      {(Object.entries(BK_CT_SPECIALS) as [BkCtSpecial, string][]).map(([k, label]) => <label key={k} className="exp-check"><input type="checkbox" checked={a.specials.includes(k)} onChange={(e) => flip(k, e.target.checked)} />{label}</label>)}
      <label className="exp-check"><input type="checkbox" checked={a.checked} disabled={a.specials.length > 0} onChange={(e) => save({ checked: e.target.checked })} />どれも無い</label>
    </section>
  );
}

/** 「消費税の還付申告に関する明細書」の、帳簿だけでは分からないこと（第58.30.12節）。理由は帳簿から決めたものが初めから入っている。 */
function Refund({ v, busy, save }: { v: BkReturnView; busy: boolean; save: (p: Partial<BkCtRefund>) => void }) {
  const r = v.refund!;
  const a = v.answers.refund;
  const [all, setAll] = useState(false);
  // 入れ終えた相手も、開いている間は残す（打ち間違いをその場で直せるように）
  const [first] = useState(() => new Set(r.parties.filter((p) => p.needs).map((p) => p.id)));
  const rows = all ? r.parties : r.parties.filter((p) => p.needs || first.has(p.id));
  const text = (label: string, value: string, max: number, set: (x: string) => void, wide = false) => <label key={label} className={wide ? 'exp-wide' : ''}>{label}<input key={value} defaultValue={value} maxLength={max} onBlur={(e) => { if (e.target.value !== value) set(e.target.value); }} /></label>;
  return (
    <section className="card exp-form">
      <h3>還付の明細書</h3>
      <label className="exp-check"><input type="checkbox" checked={r.reasons.export} disabled={busy} onChange={(e) => save({ export: e.target.checked })} />輸出などの免税の売上が多い</label>
      <label className="exp-check"><input type="checkbox" checked={r.reasons.invest} disabled={busy} onChange={(e) => save({ invest: e.target.checked })} />設備投資をした</label>
      <div className="exp-grid">
        {text('その他の理由', r.reasons.other, 60, (other) => save({ other }), true)}
        {text('特殊事情（大きな増減とそのわけ。無ければ空ける）', a?.note ?? '', 200, (note) => save({ note }), true)}
        {r.exports && text('輸出で使った税関（支署）', a?.customs ?? '', 20, (customs) => save({ customs }))}
        {r.exports && text('通関業者の名前', a?.broker ?? '', 30, (broker) => save({ broker }))}
        {r.exports && text('通関業者の住所', a?.brokerAddress ?? '', 60, (brokerAddress) => save({ brokerAddress }), true)}
      </div>
      {rows.map((p) => (
        <div key={p.id} className="exp-grid" role="group" aria-label={p.name}>
          {p.buys && text(`${p.name}の登録番号`, p.number, 14, (number) => save({ parties: { [p.id]: { number } } }))}
          {text(`${p.name}の住所`, p.address, 100, (address) => save({ parties: { [p.id]: { address } } }), true)}
        </div>
      ))}
      {!all && rows.length < r.parties.length && <button type="button" className="btn ghost small" onClick={() => setAll(true)}>ほかの相手も見る</button>}
    </section>
  );
}

/** 中間に納めた額のうち、地方消費税の額。 */
function LocalInterim({ v, saveClosing }: { v: BkReturnView; saveClosing: (p: Partial<BkClosingAnswers>) => void }) {
  const total = v.interim.national + v.interim.local;
  return <YenInput label={`中間に納めた ${yen(total)}のうち、地方消費税（円）`} value={v.interim.local} onSave={(n) => void api.accounting.closing(v.to).then((r) => { const i = r.closing.answers.interimConsumption; if (i) saveClosing({ interimConsumption: { ...i, local: n ?? 0 } }); })} />;
}
