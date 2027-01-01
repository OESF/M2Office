/**
 * @file 帳簿と経営の相談の画面（仕様書 第58.8.1節・第58.9節・第58.22.6節）。月の推移・決算書・試算表・仕訳帳・元帳と、今月の読み・相談・「もしも」の計算。
 *
 * 数字はサーバーの決まったプログラムが計算したものを、そのまま出す。画面では足し引きしない。
 */

import { Fragment, useCallback, useEffect, useState } from 'react';
import { BK_LIMITS, BK_SECTION_LABELS, BK_WHAT_IF_NONE, bkEntryNumber, bkFiscalYear, bkShiftMonth, type BkAdvice, type BkEntry, type BkMonthResult, type BkNote, type BkStatementLine, type BkStatements, type BkTaxRecord, type BkTrial, type BkWhatIf } from '@m2office/shared';
import { BankDocs, ChooseMove, ChosenMoves, useMoves } from './AccountingBank.js';
import { AccountingBudget } from './AccountingBudget.js';
import { AccountingCash } from './AccountingCash.js';
import { Breakdown, LatePayments } from './AccountingParties.js';
import { api, describeError, type AccountingOverview } from './api.js';
import { AccountSelect, EntryItem, monthText } from './AccountingEntry.js';
import { TaxAnswer, toldOf, type TaxSeed } from './AccountingTax.js';
import { UnitBooks } from './AccountingUnits.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

const num = (n: number): string => (n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
type View = 'months' | 'statements' | 'trial' | 'units' | 'parts' | 'journal' | 'ledger';
const LINES: [keyof BkMonthResult, string, boolean][] = [['sales', '売上高', true], ['cogs', '売上原価', false], ['gross', '粗利', true], ['sga', '販売費と管理費', false], ['operating', '営業の利益', true], ['ordinary', '経常の利益', false], ['profit', '利益（決算の前）', true],
  ['cash', '月末の現金と預金', false], ['receivable', '月末の売掛', false], ['payable', '月末の買掛と未払', false]];

/** 帳簿を見る画面。見るだけの人には、月の推移・決算書・試算表だけを出す。 */
export function AccountingBooks({ o, changeKey, onChanged }: { o: AccountingOverview; changeKey: string; onChanged: () => void }) {
  const [view, setView] = useState<View>('months');
  const [month, setMonth] = useState(() => (o.periods.at(-1)?.month ?? o.open ?? today().slice(0, 7)));
  const views: [View, string][] = [['months', '月の推移'], ['statements', '決算書'], ['trial', '試算表'], ...(o.units.length > 0 ? [['units', '部門']] as [View, string][] : []), ...(o.roles.officer ? [['parts', '内訳'], ['journal', '仕訳帳'], ['ledger', '元帳']] as [View, string][] : [])];
  return (
    <div className="exp-review">
      <div className="row wrap exp-bar">
        {views.map(([k, l]) => <button key={k} className={view === k ? 'btn small' : 'btn ghost small'} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>)}
        <span className="grow" />
        <input type="month" aria-label="月" value={month} min={o.settings.startMonth ?? undefined} max={today().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      </div>
      {view === 'months' && <Months month={month} changeKey={changeKey} />}
      {view === 'statements' && <Statements o={o} month={month} changeKey={changeKey} />}
      {view === 'trial' && <Trial o={o} month={month} changeKey={changeKey} />}
      {view === 'units' && <UnitBooks o={o} month={month} changeKey={changeKey} onChanged={onChanged} />}
      {view === 'parts' && <Breakdown o={o} month={month} changeKey={changeKey} />}
      {view === 'journal' && <Journal o={o} month={month} changeKey={changeKey} onChanged={onChanged} />}
      {view === 'ledger' && <Ledger o={o} month={month} changeKey={changeKey} />}
    </div>
  );
}

function Months({ month, changeKey }: { month: string; changeKey: string }) {
  const [d, setD] = useState<{ from: string; to: string; results: BkMonthResult[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.accounting.results(month).then((r) => { setD(r); setError(''); }).catch((e) => setError(describeError(e, '読めませんでした'))); }, [month, changeKey]);
  if (error) return <p className="error">{error}</p>;
  if (!d) return <p className="muted">読み込み中…</p>;
  if (d.results.length === 0) return <p className="muted">この年度の数字は、まだありません。</p>;
  return (
    <>
      <p className="muted small">{monthText(d.from)} から {monthText(d.to)} の年度。単位は円。決算の前の数字です。</p>
      <div className="table-scroll"><table className="table bk-table">
        <thead><tr><th />{d.results.map((r) => <th key={r.month} className="num">{Number(r.month.slice(5))} 月{!r.closed && <span className="muted small">（締め前）</span>}</th>)}</tr></thead>
        <tbody>{LINES.map(([k, label, strong]) => <tr key={k} className={strong ? 'is-strong' : ''}><th scope="row">{label}</th>{d.results.map((r) => <td key={r.month} className="num">{num(r[k] as number)}</td>)}</tr>)}</tbody>
      </table></div>
    </>
  );
}

function Trial({ o, month, changeKey }: { o: AccountingOverview; month: string; changeKey: string }) {
  const [whole, setWhole] = useState(true);
  const [d, setD] = useState<{ trial: BkTrial; closed: boolean } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.accounting.trial(whole ? bkFiscalYear(month, o.fiscalStartMonth).from : month, month).then((r) => { setD(r); setError(''); }).catch((e) => setError(describeError(e, '読めませんでした'))); }, [month, whole, changeKey, o.fiscalStartMonth]);
  if (error) return <p className="error">{error}</p>;
  if (!d) return <p className="muted">読み込み中…</p>;
  const t = d.trial;
  return (
    <>
      <div className="row wrap exp-bar">
        <span className="muted small">{monthText(t.from)}{t.from === t.to ? '' : ` から ${monthText(t.to)}`}{d.closed ? '' : '（締める前の月を含みます）'}</span>
        <span className="grow" />
        <label className="exp-check small"><input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} />年度の始めから</label>
      </div>
      <div className="table-scroll"><table className="table bk-table">
        <thead><tr><th>科目</th><th className="num">前からの残高</th><th className="num">借方</th><th className="num">貸方</th><th className="num">終わりの残高</th></tr></thead>
        <tbody>
          {t.rows.map((r, n) => (
            <Fragment key={r.accountId}>
              {(n === 0 || t.rows[n - 1]!.section !== r.section) && <tr className="is-section"><th colSpan={5}>{BK_SECTION_LABELS[r.section]}</th></tr>}
              <tr><td>{r.name}</td><td className="num">{num(r.opening)}</td><td className="num">{num(r.debit)}</td><td className="num">{num(r.credit)}</td><td className="num">{num(r.closing)}</td></tr>
            </Fragment>
          ))}
          <tr className="is-strong"><th scope="row">合計</th><td /><td className="num">{num(t.debit)}</td><td className="num">{num(t.credit)}</td><td /></tr>
          <tr className="is-strong"><th scope="row">利益（決算の前）</th><td /><td /><td /><td className="num">{num(t.profit)}</td></tr>
        </tbody>
      </table></div>
    </>
  );
}

function Journal({ o, month, changeKey, onChanged }: { o: AccountingOverview; month: string; changeKey: string; onChanged: () => void }) {
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [d, setD] = useState<{ entries: BkEntry[]; total: number } | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const load = useCallback(() => api.accounting.entries({ ...(all ? {} : { month }), ...(q.trim() ? { q } : {}) }).then(setD).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })), [month, q, all]);
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [load, changeKey]);
  const changed = () => { void load(); onChanged(); };
  const more = async () => {
    if (!d) return;
    const r = await api.accounting.entries({ ...(all ? {} : { month }), ...(q.trim() ? { q } : {}), offset: String(d.entries.length) });
    setD({ total: r.total, entries: [...d.entries, ...r.entries] });
  };
  return (
    <>
      <div className="row wrap exp-bar">
        <input type="search" value={q} placeholder="相手・摘要で探す" aria-label="探す" onChange={(e) => setQ(e.target.value)} />
        <label className="exp-check small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />すべての月</label>
      </div>
      <ExpenseNoteText note={note} />
      {d && d.total === 0 && <p className="muted">仕訳はありません。</p>}
      <ul className="exp-list">{(d?.entries ?? []).map((e) => <EntryItem key={e.id} entry={e} accounts={o.accounts} onChanged={changed} />)}</ul>
      {d && d.total > d.entries.length && <div className="row"><button className="btn ghost small" onClick={() => void more()}>続きを読む（あと {d.total - d.entries.length} 件）</button></div>}
    </>
  );
}

/** 決算書の 1 枚。 */
function Sheet({ title, lines }: { title: string; lines: BkStatementLine[] }) {
  return (
    <section>
      <h3>{title}</h3>
      <div className="table-scroll"><table className="table bk-table bk-sheet"><tbody>
        {lines.map((l, n) => <tr key={n} className={l.amount === null ? 'is-section' : l.strong ? 'is-strong' : ''}><th scope="row" className={`bk-l${l.level}`} colSpan={l.amount === null ? 2 : 1}>{l.label}</th>{l.amount !== null && <td className="num">{num(l.amount)}</td>}</tr>)}
      </tbody></table></div>
    </section>
  );
}

/** 決算書（貸借対照表・損益計算書・株主資本等変動計算書・キャッシュフロー計算書）。月でも年度でも出せる。 */
function Statements({ o, month, changeKey }: { o: AccountingOverview; month: string; changeKey: string }) {
  const [whole, setWhole] = useState(true);
  const [s, setS] = useState<BkStatements | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.accounting.statements(whole ? bkFiscalYear(month, o.fiscalStartMonth).from : month, month).then((r) => { setS(r.statements); setError(''); }).catch((e) => setError(describeError(e, '読めませんでした'))); }, [month, whole, changeKey, o.fiscalStartMonth]);
  if (error) return <p className="error">{error}</p>;
  if (!s) return <p className="muted">読み込み中…</p>;
  return (
    <>
      <div className="row wrap exp-bar">
        <span className="muted small">{monthText(s.from)}{s.from === s.to ? '' : ` から ${monthText(s.to)}`}{s.locked ? '' : s.closed ? '（決算の前）' : '（締める前の月を含みます）'}。単位は円</span>
        <span className="grow" />
        <label className="exp-check small"><input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} />年度の始めから</label>
      </div>
      {s.problems.map((p) => <p key={p} className="error">{p}。</p>)}
      <div className="bk-sheets"><Sheet title="貸借対照表" lines={s.balance.assets} /><Sheet title="負債と純資産" lines={s.balance.liabilities} /><Sheet title="損益計算書" lines={s.income} /><Sheet title="キャッシュフロー計算書" lines={s.cashflow} /></div>
      <section>
        <h3>株主資本等変動計算書</h3>
        <div className="table-scroll"><table className="table bk-table">
          <thead><tr><th /><th className="num">始めの残高</th><th className="num">当期純利益</th><th className="num">そのほかの動き</th><th className="num">終わりの残高</th></tr></thead>
          <tbody>{s.equity.map((e) => <tr key={e.name}><th scope="row">{e.name}</th>{[e.opening, e.profit, e.other, e.closing].map((n, k) => <td key={k} className="num">{num(n)}</td>)}</tr>)}</tbody>
        </table></div>
      </section>
      {s.notes.map((n) => <p key={n} className="muted small">{n}。</p>)}
    </>
  );
}

function Ledger({ o, month, changeKey }: { o: AccountingOverview; month: string; changeKey: string }) {
  const [id, setId] = useState(o.banks[0]?.accountId ?? o.accounts[0]?.id ?? '');
  const [from, setFrom] = useState(month);
  const [d, setD] = useState<Awaited<ReturnType<typeof api.accounting.ledger>> | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { if (from > month) setFrom(month); else if (id) api.accounting.ledger(id, from, month).then((r) => { setD(r); setError(''); }).catch((e) => setError(describeError(e, '読めませんでした'))); }, [id, from, month, changeKey]);
  return (
    <>
      <div className="row wrap exp-bar"><AccountSelect accounts={o.accounts} value={id} onChange={setId} /><button className="btn ghost small" onClick={() => setFrom(bkShiftMonth(from, -1))}>前の月も出す</button></div>
      {error && <p className="error">{error}</p>}
      {d && !error && (
        <div className="table-scroll"><table className="table bk-table">
          <thead><tr><th>日付</th><th>相手・摘要</th><th>相手の科目</th><th className="num">借方</th><th className="num">貸方</th><th className="num">残高</th></tr></thead>
          <tbody>
            <tr><td>{from}</td><td>前からの残高</td><td /><td /><td /><td className="num">{num(d.opening)}</td></tr>
            {d.rows.map((r, n) => <tr key={n}><td>{r.date}</td><td>{[r.party, r.memo].filter(Boolean).join(' ')} <span className="muted small">{bkEntryNumber(r.no)}</span></td><td>{r.other}</td><td className="num">{r.debit ? num(r.debit) : ''}</td><td className="num">{r.credit ? num(r.credit) : ''}</td><td className="num">{num(r.balance)}</td></tr>)}
          </tbody>
        </table></div>
      )}
    </>
  );
}

/** 読みか相談の答え。 */
function AdviceView({ a, onAnswer, onAsk, choices = [], onChosen }: { a: BkAdvice; onAnswer: (question: string) => void; onAsk: (question: string) => void; choices?: string[]; onChosen?: () => Promise<void> }) {
  return (
    <div className="bk-advice">
      {a.question && <p className="bk-question">{a.question}</p>}
      {a.changes.length > 0 && <section><h3>{a.question ? '数字から言えること' : '変わったこと'}</h3>{a.changes.map((c, n) => <div key={n} className="bk-point"><strong>{c.title}</strong><p>{c.body}</p></div>)}</section>}
      {a.actions.length > 0 && (
        <section><h3>打ち手の案</h3>
          {a.actions.map((x, n) => (
            <div key={n} className="bk-action">
              <strong>{x.title}</strong><p>{x.body}</p>
              <dl>
                {x.effect && <div><dt>試算</dt><dd>{x.effect}</dd></div>}
                {x.good && <div><dt>よいところ</dt><dd>{x.good}</dd></div>}
                {x.risk && <div><dt>気をつけること</dt><dd>{x.risk}</dd></div>}
                {x.check && <div><dt>確かめ方</dt><dd>{x.check}</dd></div>}
              </dl>
              {onChosen && choices.includes(x.title) && <ChooseMove title={x.title} first={bkShiftMonth(today().slice(0, 7), 1)} onChosen={onChosen} />}
            </div>
          ))}
        </section>
      )}
      {a.questions.length > 0 && <section><h3>教えてください</h3><ul className="bk-asks">{a.questions.map((q, n) => <li key={n}>{q} <button className="btn ghost small" onClick={() => onAnswer(q)}>答える</button></li>)}</ul></section>}
      {a.taxQuestions.length > 0 && <section><h3>税金のことで確かめること</h3><ul>{a.taxQuestions.map((q, n) => <li key={n}>{q} <button className="btn ghost small" onClick={() => onAsk(q)}>聞く</button></li>)}</ul></section>}
      <details className="exp-rules"><summary>もとにした数字</summary><ul>{a.facts.map((f) => <li key={f.id}>{f.text}</li>)}</ul></details>
      <p className="muted small">{monthText(a.month)}までの帳簿から{a.closed ? '' : '（まだ締めていない月です。数字は変わることがあります）'}。選ぶのは経営者です。{a.dropped > 0 ? `数字の根拠を確かめられなかった文を ${a.dropped} つ、出していません。` : ''}</p>
    </div>
  );
}

/** 経営の相談（今月の読み・相談・税の質問・もしも・会社の事情）。 */
export function AccountingAdvice({ officer, seed, onSeedEnd, onSlip, onDebate, onOpenRun, onReview }: {
  /** 経理の担当か（借入の書類は担当だけが扱う） */
  officer: boolean;
  seed: TaxSeed | null; onSeedEnd: () => void; onSlip?: (words: string) => void;
  /** 意思決定支援を使えるときに、始めた相談を開く（第58.25.4節） */
  onDebate?: (id: string) => void;
  /** 始めた業務（入金をたずねるメール）を開く */
  onOpenRun: (runId: string) => void;
  /** 「確認待ち」を開く */
  onReview: () => void;
}) {
  const [reading, setReading] = useState<BkAdvice | null>(null);
  const [answer, setAnswer] = useState<{ advice: BkAdvice } | { tax: BkTaxRecord } | null>(null);
  const [past, setPast] = useState<BkTaxRecord[]>([]);
  const [notes, setNotes] = useState<BkNote[]>([]);
  const [q, setQ] = useState(seed ? 'この支払いは、どう処理すればいい？' : '');
  const [memo, setMemo] = useState('');
  const [busy, setBusy] = useState('reading');
  const [note, setNote] = useState<ExpenseNote>(null);
  const moves = useMoves();
  const { reload } = moves;
  const run = useCallback(async (what: string, fn: () => Promise<void>) => {
    setBusy(what); setNote(null);
    try { await fn(); } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); } finally { setBusy(''); }
  }, []);
  useEffect(() => {
    api.accounting.notes().then((r) => setNotes(r.notes)).catch(() => undefined);
    api.accounting.taxAnswers().then((r) => setPast(r.answers)).catch(() => undefined);
    void run('reading', async () => { setReading((await api.accounting.advice()).advice); await reload(); });
  }, [run, reload]);
  const ask = (input: Parameters<typeof api.accounting.consult>[0]) => run('ask', async () => {
    const r = await api.accounting.consult(input);
    setAnswer(r);
    // 事業主個人の所得税の答えは残らないので、一覧に並べない
    if ('tax' in r && r.tax.id) setPast((l) => [r.tax, ...l.filter((x) => x.id !== r.tax.id)]);
  });
  /** 残していない答えの続き（事業主個人の所得税。第61.22.7節）。 */
  const more = (r: BkTaxRecord, answers: Record<string, string>, wrong?: string) => run('ask', async () => { setAnswer(await api.accounting.incomeQuestion(r.question, toldOf(r, answers, wrong))); });
  const question = (text: string) => { setQ(text); window.scrollTo({ top: 0, behavior: 'smooth' }); void ask({ question: text }); };
  const earlier = past.filter((x) => !(answer && 'tax' in answer && answer.tax.id === x.id));
  const remember = (text: string) => run('note', async () => { const r = await api.accounting.addNote(text); setNotes((l) => [r.note, ...l]); setMemo(''); });
  return (
    <div className="exp-review">
      <AccountingCash officer={officer} />
      <AccountingBudget />
      {officer && <LatePayments onOpenRun={onOpenRun} onReview={onReview} />}
      <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void ask({ question: q, ...(seed ? { entryId: seed.entryId } : {}) }); }}>
        <input type="search" value={q} maxLength={1000} placeholder="人を 1 人増やしてだいじょうぶ？／この修理代は経費になる？" aria-label="相談したいこと" onChange={(e) => setQ(e.target.value)} />
        <button className="btn" disabled={!!busy || !q.trim()}>{busy === 'ask' ? '考えています…' : '相談する'}</button>
      </form>
      {seed && <p className="small">{seed.label} について聞きます <button className="link small" onClick={onSeedEnd}>キャンセル</button></p>}
      <ExpenseNoteText note={note} />
      {answer && 'advice' in answer && <div className="card"><AdviceView a={answer.advice} onAnswer={(x) => setMemo(`${x} → `)} onAsk={question} />{onDebate && <button className="btn ghost small" disabled={!!busy} onClick={() => void run('debate', async () => onDebate((await api.decisions.start({ topic: answer.advice.question })).id))}>{busy === 'debate' ? '始めています…' : '討論にかける'}</button>}</div>}
      {answer && 'tax' in answer && <div className="card"><TaxAnswer r={answer.tax} busy={!!busy} onAnswer={(answers) => void (answer.tax.personal ? more(answer.tax, answers) : ask({ id: answer.tax.id, answers }))} onWrong={(premise) => void (answer.tax.personal ? more(answer.tax, {}, premise) : ask({ id: answer.tax.id, wrong: [premise] }))} onSlip={onSlip} /></div>}
      {earlier.length > 0 && (
        <details className="exp-rules"><summary>これまでの税の質問（{earlier.length}）</summary>
          {earlier.map((x) => <details key={x.id} className="bk-past"><summary>{x.question} <span className="small muted">{new Date(x.askedAt).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' })}</span></summary><TaxAnswer r={x} busy={!!busy} onAnswer={(answers) => void ask({ id: x.id, answers })} onWrong={(premise) => void ask({ id: x.id, wrong: [premise] })} onSlip={onSlip} /></details>)}
        </details>
      )}
      <WhatIf />
      <ChosenMoves moves={moves.moves} reload={moves.reload} />
      <section className="card">
        <div className="row wrap exp-bar"><h3>{reading ? `${monthText(reading.month)}の読み` : '今月の読み'}</h3><span className="grow" /><button className="btn ghost small" disabled={!!busy} onClick={() => void run('reading', async () => { setReading((await api.accounting.advice(true)).advice); await reload(); })}>読み直す</button></div>
        {busy === 'reading' && <p className="muted">数字を読んでいます…</p>}
        {reading && busy !== 'reading' && <AdviceView a={reading} onAnswer={(x) => setMemo(`${x} → `)} onAsk={question} choices={moves.choices} onChosen={moves.reload} />}
      </section>
      <BankDocs />
      <section className="exp-month">
        <h3>会社の事情</h3>
        <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void remember(memo); }}>
          <input type="text" className="grow bk-memo" value={memo} maxLength={BK_LIMITS.noteChars} placeholder="6 月は毎年、展示会の費用がかかる" aria-label="覚えること" onChange={(e) => setMemo(e.target.value)} />
          <button className="btn ghost small" disabled={!!busy || !memo.trim()}>覚える</button>
        </form>
        <ul className="bk-checks">{notes.map((n) => <li key={n.id}>{n.text} <button className="link small" onClick={() => void run('note', async () => { await api.accounting.deleteNote(n.id); setNotes((l) => l.filter((x) => x.id !== n.id)); })}>削除</button></li>)}</ul>
      </section>
    </div>
  );
}

const FIELDS: [keyof BkWhatIf, string, string][] = [['pricePct', '値段', '%'], ['volumePct', '売る数', '%'], ['variablePct', '売上と動く費用', '%'], ['hireYen', '増える人の給与', '円/月'], ['fixedYen', '増える固定の費用', '円/月'], ['onceYen', '一度だけの支払い', '円']];

/** 「もしも」の計算。言葉で聞くか、欄に数を入れる。 */
function WhatIf() {
  const [q, setQ] = useState('');
  const [w, setW] = useState<Record<keyof BkWhatIf, string>>(() => Object.fromEntries(FIELDS.map(([k]) => [k, ''])) as Record<keyof BkWhatIf, string>);
  const [r, setR] = useState<Awaited<ReturnType<typeof api.accounting.whatIf>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<ExpenseNote>(null);
  const run = async (input: { question?: string; params?: BkWhatIf }) => {
    setBusy(true); setNote(null);
    try { const x = await api.accounting.whatIf(input); setR(x); setW(Object.fromEntries(FIELDS.map(([k]) => [k, x.params[k] ? String(x.params[k]) : ''])) as Record<keyof BkWhatIf, string>); } catch (e) { setR(null); setNote({ kind: 'error', text: describeError(e, '計算できませんでした') }); } finally { setBusy(false); }
  };
  const numeric = () => ({ ...BK_WHAT_IF_NONE, ...Object.fromEntries(FIELDS.map(([k]) => [k, Number(w[k].normalize('NFKC').replace(/,/g, '')) || 0])) }) as BkWhatIf;
  return (
    <details className="exp-rules bk-whatif">
      <summary>もしもの計算</summary>
      <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); void run({ question: q }); }}>
        <input type="search" value={q} maxLength={500} placeholder="単価を 5% 上げて、客が 1 割減ったら？" aria-label="もしもの条件" onChange={(e) => setQ(e.target.value)} />
        <button className="btn small" disabled={busy || !q.trim()}>計算する</button>
      </form>
      <form className="exp-form" onSubmit={(e) => { e.preventDefault(); void run({ params: numeric() }); }}>
        <div className="exp-grid">{FIELDS.map(([k, l, u]) => <label key={k}>{l}（{u}）<input inputMode="decimal" value={w[k]} placeholder="0" onChange={(e) => setW({ ...w, [k]: e.target.value })} /></label>)}</div>
        <div className="row"><button className="btn ghost small" disabled={busy}>この数で計算する</button></div>
      </form>
      <ExpenseNoteText note={note} />
      {r && (
        <div className="bk-result">
          <p className="small muted">{r.conditions}</p>
          <p>{r.text}</p>
          <div className="table-scroll"><table className="table bk-table">
            <thead><tr><th>月の平均</th><th className="num">いま</th><th className="num">もしも</th></tr></thead>
            <tbody>{([['sales', '売上'], ['variable', '売上と動く費用'], ['fixed', '固定の費用'], ['profit', '利益']] as const).map(([k, l]) => <tr key={k} className={k === 'profit' ? 'is-strong' : ''}><th scope="row">{l}</th><td className="num">{yen(r.result.before[k])}</td><td className="num">{yen(r.result.after[k])}</td></tr>)}</tbody>
          </table></div>
        </div>
      )}
    </details>
  );
}
