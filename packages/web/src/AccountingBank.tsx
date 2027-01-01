/**
 * @file 会計の「銀行に出す資料」と「選んだ打ち手」（仕様書 第58.31.10節）。初めは閉じておき、開いたときだけ計算する。
 *
 * 額はすべてサーバーが計算したものを出す。銀行へは送らず、ファイルを取り出すだけ。
 */

import { useCallback, useEffect, useState } from 'react';
import { BK_BANK_LIMITS, BK_STORY_PARTS, type BkBankView, type BkMoveSums, type BkMoveView, type BkStoryPart } from '@m2office/shared';
import { monthText } from './AccountingEntry.js';
import { api, describeError } from './api.js';
import { ExpenseNoteText, yen, type ExpenseNote } from './ExpenseForm.js';

const num = (n: number): string => (n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
const PARTS = Object.entries(BK_STORY_PARTS) as [BkStoryPart, string][];
const STATE = { closed: '', open: '締める前', now: '途中', plan: '予定' } as const;
type Texts = Record<BkStoryPart, string>;
const textsOf = (v: BkBankView): Texts => ({ business: v.story?.business ?? '', use: v.story?.use ?? '', repay: v.story?.repay ?? '' });

/** 「経営の相談」に出す「銀行に出す資料」。 */
export function BankDocs() {
  const [v, setV] = useState<BkBankView | null>(null);
  const [texts, setTexts] = useState<Texts>({ business: '', use: '', repay: '' });
  const [request, setRequest] = useState('');
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState('');
  const [asking, setAsking] = useState(false);
  const run = async (what: string, fail: string, fn: () => Promise<string | void>) => {
    setBusy(what); setNote(null); setAsking(false);
    try { const t = await fn(); if (t) setNote({ kind: 'ok', text: t }); } catch (e) { setNote({ kind: 'error', text: describeError(e, fail) }); } finally { setBusy(''); }
  };
  const show = (b: BkBankView) => { setV(b); setTexts(textsOf(b)); };
  const open = () => run('open', '資料をそろえられませんでした', async () => { const b = (await api.accounting.bankDocs()).bank; show(b); setRequest(b.story?.request ?? ''); });
  const changed = !!v && PARTS.some(([k]) => texts[k] !== textsOf(v)[k]);
  const written = !!v && PARTS.some(([k]) => textsOf(v)[k]);
  const draft = () => run('draft', '下書きを作れませんでした', async () => {
    const r = await api.accounting.draftBankDocs(request);
    show(r.bank);
    return r.dropped > 0 ? `下書きを作りました。数字の根拠を確かめられない文を ${r.dropped} つ除きました。` : '下書きを作りました。';
  });
  // 直した文は、取り出す前に必ず残す（画面と違う文の資料を渡さないため）
  const file = (format: 'pdf' | 'xlsx') => run(format, '書き出せませんでした', async () => {
    if (changed) show((await api.accounting.saveBankDocs(texts)).bank);
    await api.accounting.bankFile(format);
  });
  return (
    <section className="card bk-cash bk-bank">
      <div className="row wrap exp-bar"><h3>銀行に出す資料</h3><span className="grow" />
        {v ? <button className="btn ghost small" disabled={!!busy} onClick={() => { setV(null); setNote(null); setAsking(false); }}>閉じる</button> : <button className="btn ghost small" disabled={!!busy} onClick={() => void open()}>{busy === 'open' ? 'そろえています…' : '開く'}</button>}
      </div>
      {!v && <ExpenseNoteText note={note} />}
      {v && (
        <>
          <form className="row wrap exp-bar" onSubmit={(e) => { e.preventDefault(); if (v.story?.edited || changed) setAsking(true); else void draft(); }}>
            <input type="search" value={request} maxLength={BK_BANK_LIMITS.requestChars} placeholder="4 月に 500 万円を 5 年で借りて、店の改装に使いたい" aria-label="借りたいお金と使いみち" onChange={(e) => setRequest(e.target.value)} />
            <button className="btn small" disabled={!!busy}>{busy === 'draft' ? '書いています…' : written ? '下書きを作り直す' : '下書きを作る'}</button>
          </form>
          {asking && <p className="row wrap small">直した文は消えます。<button className="btn danger small" disabled={!!busy} onClick={() => void draft()}>作り直す</button><button className="btn ghost small" disabled={!!busy} onClick={() => setAsking(false)}>キャンセル</button></p>}
          {v.borrowText && <p className="small">{v.borrowText}</p>}
          {v.missing.length > 0 && <p className="exp-warn small">借りたときを並べるのに足りないこと: {v.missing.join('、')}</p>}
          {PARTS.map(([k, label]) => (
            <label key={k} className="field"><span>{label}</span>
              <textarea rows={Math.min(12, Math.max(2, texts[k].split('\n').reduce((n, l) => n + Math.ceil((l.length + 1) / 50), 0) + 1))} value={texts[k]} maxLength={BK_BANK_LIMITS.storyChars} onChange={(e) => setTexts((t) => ({ ...t, [k]: e.target.value }))} />
            </label>
          ))}
          {v.unmatched.length > 0 && !changed && <div className="exp-warn small">数字が資料と合うか確かめてください<ul>{v.unmatched.map((t) => <li key={t}>{t}</li>)}</ul></div>}
          <div className="table-scroll"><table className="table bk-table" aria-label="資金繰り表">
            <thead><tr><th />{v.months.map((m) => <th key={m.month} className="num">{Number(m.month.slice(5))} 月{STATE[m.state] && <span className="muted small"> {STATE[m.state]}</span>}</th>)}</tr></thead>
            <tbody>
              {([['月の初めの残り', 'opening'], ['本業の入金', 'in'], ['本業の出金', 'out'], ['設備', 'asset'], ['借入と返済', 'loan'], ['月末の残り', 'closing'], ...(v.withBorrow ? [['新しく借りるお金', 'borrowed'], ['新しい借入の返済', 'repaid'], ['借りたときの月末の残り', 'closingWith']] : [])] as [string, 'opening' | 'in' | 'out' | 'asset' | 'loan' | 'closing' | 'borrowed' | 'repaid' | 'closingWith'][]).map(([label, k]) => (
                <tr key={k} className={['opening', 'closing', 'closingWith'].includes(k) ? 'is-strong' : ''}><th scope="row">{label}</th>{v.months.map((m) => <td key={m.month} className="num">{num(m[k])}</td>)}</tr>
              ))}
            </tbody>
          </table></div>
          <div><h4>入るもの</h4><ul className="bk-checks">{v.parts.map((p) => <li key={`${p.name}${p.note}`}>{p.name}<span className="muted small">　{p.note}</span></li>)}</ul></div>
          {v.left.length > 0 && <div><h4>入らないもの</h4><ul className="bk-checks">{v.left.map((p) => <li key={p.name}>{p.name}<span className="muted small">　{p.why}</span></li>)}</ul></div>}
          <ExpenseNoteText note={note} />
          <div className="row wrap">
            {changed && <button className="btn small" disabled={!!busy} onClick={() => void run('save', '保存できませんでした', async () => { show((await api.accounting.saveBankDocs(texts)).bank); return '保存しました。'; })}>{busy === 'save' ? '保存しています…' : '保存'}</button>}
            <button className="btn small" disabled={!!busy} onClick={() => void file('pdf')}>{busy === 'pdf' ? '作っています…' : 'PDF で取り出す'}</button>
            <button className="btn ghost small" disabled={!!busy} onClick={() => void file('xlsx')}>{busy === 'xlsx' ? '作っています…' : 'Excel で取り出す'}</button>
          </div>
        </>
      )}
    </section>
  );
}

const MOVE_ROWS: [keyof BkMoveSums, string][] = [['sales', '売上'], ['variable', '売上と動く費用'], ['fixed', '固定の費用'], ['profit', '営業の利益']];
const span = (from: string, to: string): string => (from === to ? monthText(from) : `${monthText(from)}〜${Number(to.slice(5))} 月の平均`);

const changeText = (n: number): string => (n === 0 ? 'と同じです' : `より ${yen(Math.abs(n))}${n > 0 ? '多くなりました' : '少なくなりました'}`);

/** 選んだ打ち手と、それを読み直す口。読みの「この打ち手を選ぶ」と、一覧の両方が使う。 */
export function useMoves(): { moves: BkMoveView[]; choices: string[]; reload: () => Promise<void> } {
  const [v, setV] = useState<{ moves: BkMoveView[]; choices: string[] }>({ moves: [], choices: [] });
  const reload = useCallback(async () => setV(await api.accounting.moves()), []);
  useEffect(() => { reload().catch(() => undefined); }, [reload]);
  return { ...v, reload };
}

/** 「選んだ打ち手」。1 つも選んでいなければ、何も出さない。 */
export function ChosenMoves({ moves, reload }: { moves: BkMoveView[]; reload: () => Promise<void> }) {
  const [note, setNote] = useState<ExpenseNote>(null);
  const [asking, setAsking] = useState('');
  if (moves.length === 0) return null;
  const drop = async (id: string) => {
    setNote(null); setAsking('');
    try { await api.accounting.dropMove(id); await reload(); } catch (e) { setNote({ kind: 'error', text: describeError(e, '削除できませんでした') }); }
  };
  return (
    <section className="card bk-cash">
      <h3>選んだ打ち手</h3>
      <ExpenseNoteText note={note} />
      {moves.map((m) => (
        <div key={m.id} className="bk-action">
          <strong>{m.title}</strong><p className="small">{monthText(m.start)}から{m.next ? `。次に比べるのは、${monthText(m.next)}を締めたとき` : ''}</p>
          {(m.expected || m.checks.length > 0) && (
            <div className="table-scroll"><table className="table bk-table" aria-label={`${m.title}の見込みと実際`}>
              <thead><tr><th>月の平均</th><th className="num">選んだとき</th>{m.expected && <th className="num">見込み</th>}{m.checks.map((c) => <th key={c.to} className="num">{span(c.from, c.to)}</th>)}{m.checks.at(-1)?.lastYear && <th className="num">前の年の同じ月</th>}</tr></thead>
              <tbody>{MOVE_ROWS.map(([k, label]) => (
                <tr key={k} className={k === 'profit' ? 'is-strong' : ''}><th scope="row">{label}</th><td className="num">{num(m.before[k])}</td>{m.expected && <td className="num">{num(m.expected[k])}</td>}{m.checks.map((c) => <td key={c.to} className="num">{num(c.actual[k])}</td>)}{m.checks.at(-1)?.lastYear && <td className="num">{num(m.checks.at(-1)!.lastYear![k])}</td>}</tr>
              ))}</tbody>
            </table></div>
          )}
          {m.checks.length > 0 && <p className="small">営業の利益は、選んだときの月の平均{changeText(m.checks.at(-1)!.actual.profit - m.before.profit)}。ほかの理由でも動きます。</p>}
          {m.check && <p className="small">確かめ方: {m.check}</p>}
          {asking === m.id ? <p className="row wrap"><button className="btn danger small" onClick={() => void drop(m.id)}>削除する</button><button className="btn ghost small" onClick={() => setAsking('')}>キャンセル</button></p>
            : <p><button className="link small" aria-label={`${m.title}を削除`} onClick={() => setAsking(m.id)}>削除</button></p>}
        </div>
      ))}
    </section>
  );
}

/** 打ち手を選ぶ欄。始める月は来月にしておき、変えられる。 */
export function ChooseMove({ title, first, onChosen }: { title: string; first: string; onChosen: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(first);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const choose = async () => {
    setBusy(true); setNote(null);
    try { await api.accounting.chooseMove(title, start); await onChosen(); } catch (e) { setNote({ kind: 'error', text: describeError(e, '選べませんでした') }); } finally { setBusy(false); }
  };
  if (!open) return <div className="row"><button className="btn ghost small" aria-label={`この打ち手を選ぶ: ${title}`} onClick={() => setOpen(true)}>この打ち手を選ぶ</button></div>;
  return (
    <>
      <div className="row wrap"><label className="row">始める月<input type="month" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        <button className="btn small" disabled={busy || !start} onClick={() => void choose()}>選ぶ</button><button className="btn ghost small" disabled={busy} onClick={() => setOpen(false)}>キャンセル</button></div>
      <ExpenseNoteText note={note} />
    </>
  );
}
