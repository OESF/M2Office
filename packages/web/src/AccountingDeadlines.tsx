/**
 * @file 会計の「期限」（仕様書 第58.23.6節、ADR-0189）。「申告」の上に、届出と申告の期限を近い順に出す。「年度の見込み」には、経営の判断が要るものだけを出す。
 *
 * 個人事業では「確定申告」と「消費税の申告」の上に同じ一覧を出す。所得税の期限は、確定申告を見られる人にだけサーバーが返す（第61.12節）。
 * 日はすべてサーバーが計算したものを出す。M2Office は届出を出さないので、ここでは「出した」を覚えるだけ。
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BK_DEADLINE_LIMITS, type BkDeadline, type BkDeadlineView } from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { YenInput } from './AccountingClosing.js';
import { monthText } from './AccountingEntry.js';
import { Day } from './AccountingReturnParts.js';
import { api, describeError } from './api.js';
import { ExpenseNoteText, today, yen, type ExpenseNote } from './ExpenseForm.js';

const dayText = (d: string) => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
/** 税額の呼び方と、申告書のどこにあるか。 */
const TAX = { corporate: ['法人税額', '（別表一の「差引所得に対する法人税額」）'], consumption: ['消費税額', '（申告書の「差引税額」）'] } as const;
type Mark = (action: Parameters<typeof api.accounting.markDeadline>[1], more?: { on?: string | null; value?: number | null }) => void;

/** 期限の一覧。`managers` を渡すと、経営の判断が要るものだけを出し、無ければ何も出さない。 */
export function AccountingDeadlines({ changeKey, onTab, managers = false }: { changeKey: string; onTab?: ((t: AccountingTab) => void) | undefined; managers?: boolean }) {
  const [v, setV] = useState<BkDeadlineView | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.accounting.deadlines().then((r) => setV(r.deadlines)).catch((e) => setNote({ kind: 'error', text: describeError(e, '期限を読めませんでした') })), []);
  useEffect(() => { void load(); }, [load, changeKey]);
  if (!v) return note ? <ExpenseNoteText note={note} /> : null;
  const mark = (key: string): Mark => (action, more) => {
    setBusy(true);
    void api.accounting.markDeadline(key, action, more).then((r) => { setV(r.deadlines); setNote(null); }).catch((e) => setNote({ kind: 'error', text: describeError(e, '保存できませんでした') })).finally(() => setBusy(false));
  };
  const items = managers ? v.items.filter((i) => i.managers) : v.items;
  if (managers && items.length === 0) return null;
  const [todo, ended] = [items.filter((i) => !isEnded(i)), items.filter(isEnded)];
  // 「年度の見込み」では数が少ないので、たたまない
  const near = todo.filter((i) => managers || i.left <= BK_DEADLINE_LIMITS.near);
  const far = todo.filter((i) => !near.includes(i));
  const prior = (only?: BkDeadline['prior']) => <div className="exp-grid">{v.prior?.taxes.filter((t) => !only || t.tax === only).map((t) => <YenInput key={t.tax} label={`${v.sole ? `${v.prior!.year.slice(0, 4)} 年` : `${monthText(v.prior!.year)}に終わった年度`}の、国の${TAX[t.tax].join('')}`} value={t.entered} onSave={(value) => mark(t.tax)('prior', { value })} />)}</div>;
  const list = (rows: BkDeadline[]) => <ul className="exp-list">{rows.map((i) => <Item key={i.key} i={i} can={i.owner || v.officer} busy={busy} mark={mark(i.key)} onTab={onTab} prior={i.prior ? prior(i.prior) : null} />)}</ul>;
  return (
    <section className="exp-month" aria-label="期限">
      <h3>期限</h3>
      <ExpenseNoteText note={note} />
      {near.length > 0 ? list(near) : !managers && <p className="muted small">{BK_DEADLINE_LIMITS.near} 日以内の期限はありません</p>}
      {far.length > 0 && <details className="exp-month"><summary className="small">その先の 1 年（{far.length}）</summary>{list(far)}</details>}
      {ended.length > 0 && <details className="exp-month"><summary className="small">済んだもの・出さないもの（{ended.length}）</summary>{list(ended)}</details>}
      {!managers && v.prior && v.prior.taxes.some((t) => t.value !== null) && (
        <details className="exp-month"><summary className="small">前の{v.sole ? '年' : '年度'}の税額（中間申告が要るかを決めます）</summary>
          <ul className="bk-checks small">{v.prior.taxes.map((t) => <li key={t.tax}>{TAX[t.tax][0]}: {t.value === null ? '分かりません' : `${yen(t.value)}（${t.source}）`}</li>)}</ul>
          {prior()}
        </details>
      )}
      {!managers && v.questions.length > 0 && <p className="small">次の答えがあると、期限を見張れます: {v.questions.join('、')}</p>}
    </section>
  );
}

/** 済ませたことの言い方。 */
const wordsOf = (i: BkDeadline) => (i.kind === 'officer' ? { done: '決めた', past: '決めました', skip: '今年は変えない' } : i.kind === 'prepay' ? { done: '納めた', past: '納めました', skip: '納めない' } : { done: '出した', past: '出しました', skip: '今年は出さない' });
const isEnded = (i: BkDeadline) => i.state === 'done' || i.state === 'skip';
const state = (i: BkDeadline): { text: string; tone: string } => (i.state === 'done' ? { text: `${i.on ? `${Number(i.on.slice(5, 7))}/${Number(i.on.slice(8))} に` : ''}${wordsOf(i).past}`, tone: 'is-confirmed' }
  : i.state === 'skip' ? { text: wordsOf(i).skip, tone: '' } : i.unsure ? { text: `要るか確かめてください${i.state === 'late' ? '（過ぎています）' : ''}`, tone: 'is-stale' } : i.state === 'late' ? { text: '過ぎています', tone: 'is-stale' } : { text: i.left === 0 ? '今日まで' : `あと ${i.left} 日`, tone: i.left <= BK_DEADLINE_LIMITS.second ? 'is-stale' : '' });

/** 期限の 1 つ。開くと、過ぎるとどうなるか・出す所・根拠と、会社が入れる欄が出る。 */
function Item({ i, can, busy, mark, onTab, prior }: { /** 前の年度の税額を入れる欄 */ prior: ReactNode; i: BkDeadline; /** 「出した」を入れられるか */ can: boolean; busy: boolean; mark: Mark; onTab?: ((t: AccountingTab) => void) | undefined }) {
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState(today());
  const s = state(i);
  const ended = isEnded(i);
  return (
    <li className={`exp-item bk-deadline${i.state === 'late' ? ' is-flagged' : ''}`}>
      <button className="bk-step" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span><strong>{dayText(i.by)}</strong>　{i.title}{!ended && <span className="small muted">{i.why}</span>}</span><span className={`bk-state ${s.tone}`}>{s.text}</span>
      </button>
      {open && (
        <div className="card exp-form">
          {i.by !== i.date && <p className="small">本当の期限は {dayText(i.date)}です。休みの日に当たりますが、延びません。</p>}
          {i.unsure && <p className="exp-warn small">{i.unsure}。</p>}
          {i.next && <p className="small">{i.next}。</p>}
          <dl className="bk-effect"><div><dt>過ぎると</dt><dd>{i.miss}</dd></div>{i.where && <div><dt>出す所</dt><dd>{i.where}</dd></div>}</dl>
          {i.notes.length > 0 && <ul className="bk-checks small">{i.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          {i.url && <p className="small"><a href={i.url} target="_blank" rel="noreferrer">国などの案内のページ</a></p>}
          {can && i.prior && prior}
          {can && i.kept && !ended && <div className="exp-grid"><YenInput label="前の年度の、8% のままの仕入れ（新聞の定期購読など。税込）" value={i.kept.value ?? i.kept.found} onSave={(value) => mark('kept', { value })} /></div>}
          {can && i.meeting && !ended && <div className="exp-grid"><Day label="賞与を決めた（決める）株主総会の日" value={i.meeting.value} onChange={(d) => mark('meeting', { on: d || null })} /></div>}
          {can && i.marks && (ended
            ? <div className="row"><button className="btn ghost small" disabled={busy} onClick={() => mark('undo')}>取り消す</button></div>
            : <div className="row wrap"><label className="bk-inline">{wordsOf(i).done}日<input type="date" value={on} max={today()} onChange={(e) => setOn(e.target.value)} /></label><button className="btn small" disabled={busy || !on} onClick={() => mark('done', { on })}>{wordsOf(i).done}</button><button className="btn ghost small" disabled={busy} onClick={() => mark('skip')}>{wordsOf(i).skip}</button></div>)}
          {i.kind === 'measure' && onTab && <div className="row"><button className="btn ghost small" onClick={() => onTab('outlook')}>年度の見込みを開く</button></div>}
        </div>
      )}
    </li>
  );
}
