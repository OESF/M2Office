/**
 * @file 個人事業会計の「法人にしたら」（仕様書 第61.22.8節、ADR-0240）。個人のままと法人にしたときの、税・社会保険料・手元のお金を並べ、分かれ目の利益を 1 本の図で出す。
 *
 * 開いたときに計算する。額はすべてサーバーが計算したものを出す。「するべき」とは書かない。討論に渡すのは、事業主が押したときだけ。
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { BK_COMPANY_FORMS, type BkCompanyPlan, type BkCompanyScene, type BkCompanyView, type BkOwnerOutlookView } from '@m2office/shared';
import { signed } from './AccountingOutlook.js';
import { Pick, Yen } from './AccountingReturnParts.js';
import { api, describeError } from './api.js';
import { shortYen } from './cash-figures.js';
import { companyLead, companyScale } from './company-figures.js';
import { ExpenseNoteText, yen, type ExpenseNote } from './ExpenseForm.js';

/** 税の見込みの下に出す、法人にしたときの比べ。 */
export function AccountingCompany({ v, busy, save, onDebate }: { v: BkOwnerOutlookView; busy: boolean; save: (p: { company: BkCompanyPlan }) => void; onDebate?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [r, setR] = useState<{ company: BkCompanyView; prefectures: string[] } | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [starting, setStarting] = useState(false);
  const load = useCallback(() => api.accounting.incomeCompany(v.year).then((x) => { if ('company' in x) { setR(x); setNote(null); } }).catch((e) => setNote({ kind: 'error', text: describeError(e, '比べられませんでした') })), [v]);
  useEffect(() => { if (open) void load(); }, [open, load]);
  const debate = async (topic: string) => {
    setStarting(true);
    try { onDebate!((await api.decisions.start({ topic })).id); } catch (e) { setNote({ kind: 'error', text: describeError(e, '始められませんでした') }); setStarting(false); }
  };
  const c = r?.company;
  return (
    <details className="exp-month bk-company" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>法人にしたら</summary>
      <ExpenseNoteText note={note} />
      {!c && !note && <p className="muted">計算しています…</p>}
      {c && <>
        {c.stop ? <p className="exp-warn small">{c.stop}</p> : <Compared c={c} />}
        <PlanForm key={JSON.stringify(c.plan)} c={c} prefectures={r!.prefectures} busy={busy} save={save} />
        {!c.stop && <>
          {c.lacks.length > 0 && <div className="small"><strong>計算に入っていないもの</strong><ul className="bk-checks exp-warn">{c.lacks.map((t) => <li key={t}>{t}</li>)}</ul></div>}
          <h4>額のほかに変わること</h4>
          <ul className="bk-checks small">{c.changes.map((t) => <li key={t}>{t}</li>)}</ul>
          {onDebate && <div className="row"><button className="btn ghost small" disabled={starting} onClick={() => void debate(c.topic)}>{starting ? '始めています…' : '討論にかける'}</button></div>}
          <details><summary className="small">どう計算したか</summary><ul className="bk-checks small">{c.notes.map((t) => <li key={t}>{t}</li>)}</ul></details>
        </>}
      </>}
    </details>
  );
}

/** 結論・内訳・幅・図。 */
function Compared({ c }: { c: BkCompanyView }) {
  const mid = c.scenes[1]!;
  const { sole: s, company: k } = mid;
  const rows: [string, number | null, number | null][] = [
    ['会社の税', null, k.companyTax], ['所得税', s.income, k.income], ['住民税', s.resident, k.resident], ['個人事業税', s.business, k.business],
    ['国民健康保険と国民年金', s.insurance + s.pension, null], ['社会保険料（会社の分）', null, k.companySocial], ['社会保険料（本人の分）', null, k.ownSocial],
    ['会社に残るお金', null, k.company], ['本人に残るお金', s.left, k.person],
  ];
  return (
    <>
      <p className="bk-cash-lead">{companyLead(c)}</p>
      <div className="table-scroll"><table className="table bk-table" aria-label="個人のままと、法人にしたときの 2 年目の 1 年">
        <thead><tr><th>2 年目の 1 年（利益 {yen(mid.profit)}）</th><th className="num">個人のまま</th><th className="num">法人にすると</th></tr></thead>
        <tbody>
          <tr><th scope="row">社長の給与（1 か月）</th><td className="num">—</td><td className="num">{yen(k.pay)}</td></tr>
          {rows.map(([label, a, b]) => <tr key={label}><th scope="row">{label}</th><td className="num">{a === null ? '—' : yen(a)}</td><td className={`num${b !== null && b < 0 ? ' is-minus' : ''}`}>{b === null ? '—' : yen(b)}</td></tr>)}
          <tr><th scope="row"><strong>手元に残るお金（生活費を引く前）</strong></th><td className="num"><strong>{yen(s.left)}</strong></td><td className="num"><strong>{yen(k.kept)}</strong></td></tr>
        </tbody>
      </table></div>
      <div className="table-scroll"><table className="table bk-table" aria-label="利益ごとの、手元のお金の差">
        <thead><tr><th>手元に残るお金の差（法人 − 個人）</th><th className="num">作った年</th><th className="num">3 年の合計</th></tr></thead>
        <tbody>{c.scenes.map((x, n) => <Row key={`${n}|${x.profit}`} label={['低め', 'ふつう', '高め'][n]!} x={x} />)}</tbody>
      </table></div>
      <CompanyChart c={c} />
    </>
  );
}

const Row = ({ label, x }: { label: string; x: BkCompanyScene }) => <tr><th scope="row">利益が{label} {yen(x.profit)}{x.short && <span className="muted small">（会社のお金が足りなくなります）</span>}</th><td className={`num${x.first < 0 ? ' is-minus' : ''}`}>{signed(x.first)}</td><td className={`num${x.three < 0 ? ' is-minus' : ''}`}>{signed(x.three)}</td></tr>;

/** 利益ごとの、1 年の手元のお金。分かれ目に縦の線を引く。なぞると、その利益の額を出す。 */
function CompanyChart({ c }: { c: BkCompanyView }) {
  const plot = useRef<HTMLDivElement>(null);
  const { line } = c;
  const last = line.length - 1;
  const near = (profit: number) => line.reduce((b, p, n) => (Math.abs(p.profit - profit) < Math.abs(line[b]!.profit - profit) ? n : b), 0);
  const [at, setAt] = useState(() => near(c.scenes[1]!.profit));
  const { min, max, ticks } = companyScale(line);
  const [from, to] = [line[0]!.profit, line[last]!.profit];
  const x = (profit: number) => ((profit - from) / (to - from)) * 100;
  const y = (n: number) => ((max - n) / (max - min)) * 100;
  const p = line[Math.min(at, last)]!;
  const pick = (e: PointerEvent) => { const r = plot.current!.getBoundingClientRect(); setAt(Math.max(0, Math.min(last, Math.round(((e.clientX - r.left) / r.width) * last)))); };
  const key = (e: KeyboardEvent) => {
    const d = ({ ArrowLeft: -1, ArrowRight: 1 } as Record<string, number>)[e.key];
    if (d) { e.preventDefault(); setAt((n) => Math.max(0, Math.min(last, n + d))); }
  };
  const company = line.filter((q) => q.company !== null);
  const text = `利益 ${yen(p.profit)}のとき、個人のまま ${yen(p.sole)}、法人 ${p.company === null ? '出せません' : yen(p.company)}`;
  return (
    <div className="bk-cash-figure">
      <div className="wr-legend"><span><i className="wr-line-key is-clicks" />個人のまま</span><span><i className="wr-line-key is-users" />法人にすると</span>{c.crossing !== null && c.crossing <= to && <span><i className="bk-cross-key" />分かれ目 {shortYen(c.crossing)}</span>}</div>
      <div ref={plot} className="wr-plot bk-cash-plot" role="slider" tabIndex={0} aria-label="利益ごとの、1 年に手元に残るお金" aria-valuemin={0} aria-valuemax={last} aria-valuenow={at} aria-valuetext={text} onPointerMove={pick} onPointerDown={pick} onKeyDown={key}>
        {ticks.map((t) => <span key={t} className={t === 0 ? 'wr-grid is-zero' : 'wr-grid'} style={{ top: `${y(t)}%` }}><small>{shortYen(t)}</small></span>)}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {c.crossing !== null && c.crossing >= from && c.crossing <= to && <line className="wr-event-line" x1={x(c.crossing)} x2={x(c.crossing)} y1={0} y2={100} />}
          <line className="wr-picked-line" x1={x(p.profit)} x2={x(p.profit)} y1={0} y2={100} />
          <polyline className="wr-line is-clicks" points={line.map((q) => `${x(q.profit)},${y(q.sole)}`).join(' ')} />
          <polyline className="wr-line is-users" points={company.map((q) => `${x(q.profit)},${y(q.company!)}`).join(' ')} />
        </svg>
        <span className="wr-dot is-clicks on" style={{ left: `${x(p.profit)}%`, top: `${y(p.sole)}%` }} />
        {p.company !== null && <span className="wr-dot is-users on" style={{ left: `${x(p.profit)}%`, top: `${y(p.company)}%` }} />}
      </div>
      <div className="bk-cash-months" aria-hidden="true">{[line[0]!, line[Math.round(last / 2)]!, line[last]!].map((q) => <small key={q.profit} className="bk-profit-tick" style={{ left: `${x(q.profit)}%` }}>{shortYen(q.profit)}</small>)}</div>
      <p className="wr-picked"><strong>利益 {yen(p.profit)}</strong><span><i className="wr-line-key is-clicks" />個人のまま {yen(p.sole)}</span><span><i className="wr-line-key is-users" />{p.company === null ? '法人では、生活費をまかなう給与を払い続けられません' : `法人にすると ${yen(p.company)}（3 年の平均）`}</span></p>
    </div>
  );
}

/** 比べの前提。 */
function PlanForm({ c, prefectures, busy, save }: { c: BkCompanyView; prefectures: string[]; busy: boolean; save: (p: { company: BkCompanyPlan }) => void }) {
  const [p, setP] = useState(c.plan);
  const set = (o: Partial<typeof p>) => setP((was) => ({ ...was, ...o }));
  return (
    <details open={!!c.stop}><summary className="small">比べの前提</summary>
      <div className="exp-grid">
        <Pick label="会社の形" value={p.form} options={{ ...BK_COMPANY_FORMS }} onChange={(form) => set({ form: form as BkCompanyPlan['form'] })} />
        <Yen label="資本金（円）" value={p.capital} onChange={(capital) => set({ capital })} />
        <Pick label="都道府県（健康保険の率）" value={p.prefecture} options={Object.fromEntries(prefectures.map((x) => [x, x]))} blank="選んでください" onChange={(prefecture) => set({ prefecture })} />
        <Yen label="毎年の手続きの費用（円）" empty="入っていません" value={p.yearlyCost ?? 0} onChange={(n) => set({ yearlyCost: n || null })} />
        <Yen label="社長の給与（1 か月・円）" empty="いちばん残る額" value={p.pay ?? 0} onChange={(n) => set({ pay: n || null })} />
        <Yen label="比べる 1 年の利益（円）" empty="帳簿の見込み" value={p.profit ?? 0} onChange={(n) => set({ profit: n || null })} />
      </div>
      <div className="row"><button className="btn small" disabled={busy || p.capital <= 0 || JSON.stringify(p) === JSON.stringify(c.plan)} onClick={() => save({ company: { ...p, prefecture: p.prefecture || null } })}>{busy ? '計算しています…' : 'この前提で計算'}</button></div>
    </details>
  );
}
