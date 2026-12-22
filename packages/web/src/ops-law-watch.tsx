/**
 * @file マスター管理画面の「制度の見張り」（仕様書 第59章、ADR-0178）。「法令の表」の画面の上に出す。
 *
 * 見つけた変更を、元の文の抜き書きと公式のページの URL と並べて見せる。表に入れるのは、公式のページを開いて見比べた人だけ。
 * 読めなかった見る先・読み分けられなかった行・AI が関係ないとした行も隠さない（黙って見落とさないため）。
 */

import { useCallback, useEffect, useState } from 'react';
import { LAW_AREA_LABELS, LAW_KIND_LABELS, LAW_STAGE_LABELS, TAX_CATEGORY_LABELS } from '@m2office/shared';
import { opsApi, type LawWatchView } from './ops-api.js';
import { ResultNote } from './save.js';

type Change = LawWatchView['changes'][number];

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'まだ');
const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const Out = ({ url, children }: { url: string; children: React.ReactNode }) => <a href={url} target="_blank" rel="noreferrer">{children}</a>;

/**
 * 制度の見張りの枠。
 *
 * @param edit 動かす・処理することができるか（運営管理者）
 * @param onReflected 税率の表に入れたとき（下の表を読み直す）
 */
export function LawWatchCard({ edit, onReflected }: { edit: boolean; onReflected: () => void }) {
  const [v, setV] = useState<LawWatchView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const load = useCallback(() => opsApi.lawWatch().then(setV).catch((e) => setError(errText(e, '制度の見張りを読み込めませんでした'))), []);
  useEffect(() => { void load(); }, [load]);
  // 見回っている間は、終わりを待って読み直す
  const running = v?.running ?? false;
  useEffect(() => {
    if (!running) return undefined;
    const t = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(t);
  }, [running, load]);
  const act = async (fn: () => Promise<string | null>, fallback: string) => {
    setError(null); setNotice(null);
    try { setNotice(await fn()); await load(); } catch (e) { setError(errText(e, fallback)); }
  };
  if (!v) return error ? <div className="card"><h3>制度の見張り</h3><p className="error">{error}</p></div> : null;
  const open = v.changes.filter((c) => c.status === 'open');
  const done = v.changes.filter((c) => c.status !== 'open');
  const shown = all ? open : open.slice(0, 10);
  const broken = v.sources.filter((s) => s.fails > 0);
  const waiting = v.sources.filter((s) => s.pending.length > 0);
  const stale = v.tables.filter((t) => t.state !== 'ok');
  const fields = [...new Set(v.sources.map((s) => s.field))];
  return (
    <div className="card law-watch">
      <h3>制度の見張り</h3>
      <div className="row wrap">
        {edit && <button className="btn small" disabled={running} onClick={() => void act(async () => { await opsApi.runLawWatch(); return null; }, '始められませんでした')}>{running ? '見回っています…' : '今すぐ見る'}</button>}
        <span className="small muted">
          前の見回り: {when(v.lastRun?.startedAt ?? null)}
          {v.lastRun?.finishedAt && `（${v.lastRun.read} か所を読み、新しい変更 ${v.lastRun.found} 件）`}
          {!v.scheduled && '・定時の見回りは止めてあります'}
        </span>
      </div>
      {error && <p className="error">{error}</p>}
      <ResultNote note={notice} small />

      {stale.length > 0 && (
        <div>
          <strong>更新待ちの表</strong>
          <ul>{stale.map((t) => (
            <li key={t.label}>{t.label} <span className={`badge ${t.state === 'late' ? 'danger' : 'warn'}`}>{t.state === 'late' ? '時期を過ぎています' : `${t.dueOn} まで`}</span></li>
          ))}</ul>
        </div>
      )}
      {broken.length > 0 && (
        <div>
          <strong>読めなかった見る先</strong>
          <ul>{broken.map((s) => <li key={s.id}><Out url={s.url}>{s.label}</Out>（続けて {s.fails} 回）<span className="small muted"> {s.error}</span></li>)}</ul>
        </div>
      )}
      {waiting.map((s) => (
        <div key={s.id}>
          <strong>{s.label}: まだ読み分けていない行 {s.pending.length} 件</strong>
          <p className="small muted">{s.note}</p>
          <ul>{s.pending.slice(0, 20).map((p, i) => <li key={i}>{p.url ? <Out url={p.url}>{p.text}</Out> : p.text}</li>)}</ul>
        </div>
      ))}

      <strong>見つけた変更 {open.length} 件</strong>
      {open.length === 0 && <p className="small muted">{v.lastRun?.finishedAt ? '手を付けるものはありません。' : 'まだ見回っていません。'}</p>}
      {shown.map((c) => <ChangeCard key={c.id} c={c} edit={edit} act={act} onReflected={onReflected} />)}
      {!all && open.length > shown.length && <button className="btn ghost small" onClick={() => setAll(true)}>残り {open.length - shown.length} 件を表示</button>}

      {done.length > 0 && (
        <details>
          <summary>処理した変更 {done.length} 件</summary>
          <ul>{done.map((c) => (
            <li key={c.id}>
              <Out url={c.url}>{c.what || c.title}</Out> <span className="badge">{c.status === 'done' ? '対応した' : '関係なし'}</span>
              <span className="small muted"> {c.statusNote}（{c.handledBy}・{when(c.handledAt)}）</span>
              {edit && <> <button className="btn ghost small" onClick={() => void act(async () => { await opsApi.setLawChange(c.id, 'open'); return null; }, '戻せませんでした')}>戻す</button></>}
            </li>
          ))}</ul>
        </details>
      )}
      {(v.lastRun?.skipped.length ?? 0) > 0 && (
        <details>
          <summary>前の見回りで、関係がないとした行 {v.lastRun!.skipped.length} 件</summary>
          <ul>{v.lastRun!.skipped.map((s, i) => <li key={i}>{s.url ? <Out url={s.url}>{s.text}</Out> : s.text}</li>)}</ul>
        </details>
      )}
      <details>
        <summary>法令の表の様子 {v.tables.length} 件</summary>
        <ul>{v.tables.map((t) => <li key={t.label}>{t.source ? <Out url={t.source}>{t.label}</Out> : t.label}<span className="small muted"> {t.version}・{t.from} から・{t.checkedOn} に確認</span></li>)}</ul>
      </details>
      <details>
        <summary>見る先 {v.sources.length} か所</summary>
        {fields.map((f) => (
          <div key={f}>
            <strong className="small">{f}</strong>
            <ul>{v.sources.filter((s) => s.field === f).map((s) => <li key={s.id}><Out url={s.url}>{s.label}</Out><span className="small muted"> {when(s.lastOkAt)}</span></li>)}</ul>
          </div>
        ))}
      </details>
    </div>
  );
}

/** 見つけた変更 1 件。 */
function ChangeCard({ c, edit, act, onReflected }: { c: Change; edit: boolean; act: (fn: () => Promise<string | null>, fallback: string) => Promise<void>; onReflected: () => void }) {
  const [checked, setChecked] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const rows = c.taxCheck.filter((x) => x.state !== 'done');
  const planned = c.stage !== 'promulgated' && c.stage !== 'effective';
  // 法令の改正と読めなかったページは、AI の説明ではなく元の題名を見出しにする
  const titled = c.kind === 'law' || c.kind === 'unread';
  const period = c.from ? `${c.from} から${c.to ? ` ${c.to} まで` : ''}` : c.to ? `${c.to} まで` : '';
  return (
    <div className="law-change">
      <div className="law-meta small">
        <span className={`badge ${c.kind === 'build' || c.kind === 'unread' ? 'warn' : ''}`}>{LAW_KIND_LABELS[c.kind]}</span>
        {c.stage && <span className={`badge ${c.stage === 'plan' ? 'warn' : ''}`}>{LAW_STAGE_LABELS[c.stage]}</span>}
        {period && <span>{period}</span>}
        {c.areas.map((a) => <span key={a} className="badge">{LAW_AREA_LABELS[a]}</span>)}
        {c.publishedOn && <span className="muted">{c.publishedOn} の発表</span>}
      </div>
      <p><strong>{titled ? c.title : c.what || c.title}</strong></p>
      {titled && <p className="small">{c.what}</p>}
      {c.audience && <p className="small">関わるのは: {c.audience}</p>}
      {c.boundary && <p className="small">{c.kind === 'law' ? '施行日: ' : '境の扱い: '}{c.boundary}</p>}
      {c.quote && <blockquote className="small">{c.quote}</blockquote>}
      {c.unverified.length > 0 && <p className="small"><span className="badge warn">元の文で確かめられなかったところ</span> {c.unverified.join('・')}</p>}
      <p className="small"><Out url={c.url}>公式のページを開く{!titled && `（${c.title}）`}</Out></p>
      {c.also.length > 0 && (
        <details className="small"><summary>同じ変更のほかのページ {c.also.length} 件</summary><ul>{c.also.map((a, i) => <li key={i}><Out url={a.url}>{a.title}</Out></li>)}</ul></details>
      )}
      {c.ruleParts.length > 0 && (
        <details className="small"><summary>この法令を挙げている、会社の決まりの部品 {c.ruleParts.length} 個</summary><ul>{c.ruleParts.map((p) => <li key={p.id}>{p.label} <code>{p.id}</code></li>)}</ul></details>
      )}
      {c.taxCheck.length > 0 && (
        <div className="table-scroll"><table className="table law-table">
          <thead><tr><th>区分</th><th>いま</th><th>案</th><th>始まり</th><th>終わり</th><th>表に</th></tr></thead>
          <tbody>{c.taxCheck.map((x, i) => (
            <tr key={i}>
              <td>{TAX_CATEGORY_LABELS[x.row.category]}</td><td>{x.before === null ? '—' : `${x.before}%`}</td><td>{x.row.rate}%</td><td>{x.row.from}</td><td>{x.row.to ?? '—'}</td>
              <td>{x.state === 'done' ? '入っています' : x.state === 'planned' ? '予定で入っています' : 'まだありません'}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {edit && (
        <>
          {rows.length > 0 && (
            <div className="row wrap">
              <label className="check small"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> 公式のページを開いて、数と日付を見比べました</label>
              <button className="btn small" disabled={!checked} onClick={() => void act(async () => {
                const r = await opsApi.reflectLawChange(c.id);
                onReflected();
                return r.planned ? '税率の表に「予定」で入れました。決まったら下の表で確定してください。' : `税率の表に入れました${r.notified ? `（${r.notified} 人の管理者に知らせました）` : ''}`;
              }, '表に入れられませんでした')}>{planned ? '税率の表に予定で入れる' : '税率の表に入れる'}</button>
            </div>
          )}
          {why === null ? (
            <div className="row wrap">
              <button className="btn ghost small" onClick={() => void act(async () => { await opsApi.setLawChange(c.id, 'done'); return null; }, '変えられませんでした')}>対応した</button>
              <button className="btn ghost small" onClick={() => setWhy('')}>関係なし</button>
            </div>
          ) : (
            <div className="row wrap">
              <input value={why} placeholder="関係なしとしたわけ" aria-label="関係なしとしたわけ" onChange={(e) => setWhy(e.target.value)} />
              <button className="btn small" disabled={!why.trim()} onClick={() => void act(async () => { await opsApi.setLawChange(c.id, 'ignored', why); return null; }, '変えられませんでした')}>決める</button>
              <button className="btn ghost small" onClick={() => setWhy(null)}>キャンセル</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
