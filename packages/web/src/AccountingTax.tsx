/**
 * @file 税の質問への答えの表示（仕様書 第58.22.6節、ADR-0186）。「経営の相談」の「相談する」欄から使う。
 *
 * 結論を 1 行目に出し、条件と根拠は開いて見る。額と文はサーバーが確かめたものを、そのまま出す。
 */

import { useState } from 'react';
import type { BkTaxAsk, BkTaxCase, BkTaxRecord, BkWatched } from '@m2office/shared';
import { api, describeError } from './api.js';
import { yen } from './ExpenseForm.js';

/** 仕訳から税の質問をするときに、相談の欄へ渡すもの。 */
export interface TaxSeed { entryId: string; label: string }

/**
 * 残していない質問（事業主個人の所得税）の続きに渡す、それまでの答えすべて。
 *
 * @param wrong 「違う」と言われた前提
 */
export const toldOf = (r: BkTaxRecord, answers: Record<string, string>, wrong?: string): { label: string; text: string }[] => [
  ...r.facts.map(({ label, text }) => ({ label, text })),
  ...r.answer.asks.flatMap((a) => (answers[a.key] ? [{ label: a.label, text: a.choices.find((c) => c.value === answers[a.key])?.label ?? answers[a.key]! }] : [])),
  ...(wrong ? [{ label: wrong, text: '違う' }] : []),
];

const HOLDS: Record<BkTaxCase['holds'], string> = { yes: '満たす', no: '満たさない', unknown: '分からない', assumed: '前提', todo: 'これからすること', rare: 'めったに無い例外' };
const signed = (n: number | null): string => (n === null ? '—' : n === 0 ? '変わらない' : `${n > 0 ? '+' : '−'}${yen(Math.abs(n))}`);
const day = (d: string): string => `${d.slice(0, 4)} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日`;

/** 税の質問への答え。`onAnswer` を渡すと、聞かれたことに答える欄が、`onWrong` を渡すと、違う前提を直すボタンが出る。 */
export function TaxAnswer({ r, busy, onAnswer, onWrong, onSlip }: { r: BkTaxRecord; busy: boolean; onAnswer?: (answers: Record<string, string>) => void; onWrong?: (premise: string) => void; onSlip?: (words: string) => void }) {
  const a = r.answer;
  const premises = a.state === 'answer' ? a.cases.filter((c) => c.holds === 'assumed') : [];
  const money = a.options.some((o) => o.tax !== null || o.expense !== null);
  // 個人事業の答えは、所得税の額を出さない（帳簿の担当も読むため）。無い列は出さない
  const taxes = a.options.some((o) => o.tax !== null);
  const cashes = a.options.some((o) => o.cash !== null);
  return (
    <div className="bk-advice bk-tax">
      <p className="bk-question">{r.question}</p>
      {a.conclusion && <p className="bk-conclusion">{a.conclusion}</p>}
      {r.facts.length > 0 && <p className="muted small">{r.facts.map((f) => `${f.label} → ${f.text}`).join('／')}</p>}
      {premises.length > 0 && (
        <section><h3>この答えの前提</h3>
          <ul className="bk-premises">{premises.map((c) => <li key={c.text}><span>{c.text}</span>{onWrong && <button className="btn ghost small" disabled={busy} aria-label={`「${c.text}」は違う`} onClick={() => onWrong(c.text)}>違う</button>}</li>)}</ul>
        </section>
      )}
      {a.asks.length > 0 && onAnswer && <AskForm key={a.asks.map((q) => q.key + q.label).join()} asks={a.asks} busy={busy} onAnswer={onAnswer} />}
      {a.options.length > 0 && (
        <div className="table-scroll"><table className="table bk-table bk-return">
          <thead><tr><th>{money ? '選べる処理' : '場合'}</th>{money && <th className="num">{taxes ? '今年の費用' : '今年の経費'}</th>}{taxes && <th className="num">今年の法人税など</th>}{cashes && <th className="num">手元のお金</th>}</tr></thead>
          <tbody>{a.options.map((o) => <tr key={o.label} className={o.open ? '' : 'muted'}><th scope="row">{o.label}{o.later && <span className="small muted">{o.later}</span>}</th>{money && <td className="num">{o.expense === null ? '—' : yen(o.expense)}</td>}{taxes && <td className="num">{signed(o.tax)}</td>}<td className="num">{signed(o.cash)}</td></tr>)}</tbody>
        </table></div>
      )}
      {a.figures.length > 0 && <dl className="bk-effect">{a.figures.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>}
      {a.todo.length > 0 && <section><h3>すること</h3><ul>{a.todo.map((t) => <li key={t}>{t}</li>)}</ul></section>}
      {a.deadline && <Watched key={a.deadline.key} d={a.deadline} />}
      {a.slip && onSlip && <div className="row"><button className="btn ghost small" onClick={() => onSlip(a.slip)}>伝票にする</button></div>}
      {a.planned.length > 0 && <ul className="small">{a.planned.map((t) => <li key={t}>{t}</li>)}</ul>}
      {(a.cases.length > 0 || a.notes.length > 0) && (
        <details className="exp-rules"><summary>条件と、計算のもと</summary><ul>{a.cases.map((c) => <li key={c.text}>{c.text} <span className="bk-tag">{HOLDS[c.holds]}</span></li>)}{a.notes.map((t) => <li key={t}>{t}</li>)}</ul></details>
      )}
      {a.sources.length > 0 && (
        <details className="exp-rules"><summary>根拠（国税庁のページ {a.sources.length}）</summary>
          {a.sources.map((s) => (
            <div key={s.url} className="bk-source">
              <p><a href={s.url} target="_blank" rel="noreferrer">{s.title}</a> <span className="small muted">{s.asOf ? `${day(s.asOf)}現在の法令${s.old ? '（古いかもしれません）' : ''}` : '法令の時点は、ページに書かれていません'}</span></p>
              {s.quotes.map((q) => <blockquote key={q}>{q}</blockquote>)}
            </div>
          ))}
          <p className="small muted">出典: 国税庁ホームページ。答えは M2Office がページをまとめ、会社の数字で計算したもので、国税庁の答えではありません。</p>
        </details>
      )}
      {a.help && (
        <section><h3>電話で確かめる</h3>
          <p><a href={`tel:${a.help.phone.replace(/-/g, '')}`}>{a.help.phone}</a>（{a.help.menu}）<span className="small muted">　{a.help.hours}</span></p>
          {a.help.script && <blockquote className="bk-script">{a.help.script}</blockquote>}
          <p className="small"><a href={a.help.written} target="_blank" rel="noreferrer">税務署への相談のしかた</a></p>
        </section>
      )}
      {a.dropped > 0 && <p className="muted small">根拠を確かめられなかった文を {a.dropped} つ、出していません。</p>}
    </div>
  );
}

/** 知らせに入れた届出の期限と、外すボタン（第58.23.3節）。 */
function Watched({ d }: { d: BkWatched }) {
  const [text, setText] = useState('');
  const off = async () => {
    try { setText((await api.accounting.unwatchDeadline(d.key)).left ? '会社の答えから要ると分かる届出なので、引き続き知らせます。要らなければ、「申告」の「期限」で「今年は出さない」を選んでください。' : '知らせません。'); } catch (e) { setText(describeError(e, '外せませんでした')); }
  };
  return text ? <p className="small" role="status">{text}</p> : <p className="small">{d.title}の期限（{day(d.date)}）を、1 か月前と 2 週間前に知らせます <button className="link small" onClick={() => void off()}>知らせない</button></p>;
}

/** 足りない事実を答える欄。 */
function AskForm({ asks, busy, onAnswer }: { asks: BkTaxAsk[]; busy: boolean; onAnswer: (answers: Record<string, string>) => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  const set = (key: string, value: string) => setV((x) => ({ ...x, [key]: value }));
  return (
    <form className="exp-form" onSubmit={(e) => { e.preventDefault(); onAnswer(v); }}>
      {asks.map((a) => (a.type === 'choice'
        ? <fieldset key={a.key} className="bk-options"><legend>{a.label}</legend>{a.choices.map((c) => <label key={c.value} className="exp-check"><input type="radio" name={a.key} checked={v[a.key] === c.value} onChange={() => set(a.key, c.value)} />{c.label}</label>)}</fieldset>
        : <label key={a.key}>{a.label}<input inputMode={a.type === 'text' ? 'text' : 'numeric'} maxLength={300} value={v[a.key] ?? ''} onChange={(e) => set(a.key, e.target.value)} /></label>))}
      <div className="row"><button className="btn small" disabled={busy || asks.some((a) => !v[a.key]?.trim())}>{busy ? '確かめています…' : '答える'}</button></div>
    </form>
  );
}
