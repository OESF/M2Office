/**
 * @file 意思決定支援の「決めたこと」と「振り返り」（仕様書 第43.20.4節〜第43.20.6節）。相談の画面の、報告の下に出す。
 *
 * - 記録と直しは、相談を始めた人だけ。共有された人には見せるだけ。
 * - 値・目安・振り返りの表は、プログラムが読んだものをそのまま出す。取得できなかったものは、そう出す。
 */

import { Fragment, useState } from 'react';
import {
  DECISION_CHOICE_LABELS, DECISION_FOLLOW_LIMITS, decisionDateText, decisionNumberText, decisionOutcomeLine, decisionPeriodText, decisionStopText,
  type DecisionCheck, type DecisionChoice, type DecisionDetail, type DecisionLookback, type DecisionNumberUnit,
} from '@m2office/shared';
import { api, describeError } from './api.js';
import { Busy } from './components.js';
import { Markdown } from './help.js';

type Act = (p: Promise<unknown>, fail: string) => void;
const CHOICES = Object.entries(DECISION_CHOICE_LABELS) as [DecisionChoice, string][];
/** 明日（日本時間）。先に延ばす日と振り返る日は、今日より後だけ。 */
const tomorrow = () => new Date(Date.now() + 33 * 3_600_000).toISOString().slice(0, 10);

/** 値と、いつの値か。 */
function Value({ value, on, unit, missing }: { value: number | null; on: string; unit: DecisionNumberUnit | ''; missing: string }) {
  if (value === null) return <span className="small muted">{missing || '取得できなかった'}</span>;
  return <>{decisionNumberText(value, unit)}<div className="small muted">{decisionPeriodText(on)}</div></>;
}

/** 「どうしますか」（4 つから選び、一言を添える）。 */
function Choose({ data, act, onDone }: { data: DecisionDetail; act: Act; onDone: () => void }) {
  const [choice, setChoice] = useState<DecisionChoice | null>(null);
  const [note, setNote] = useState('');
  const [until, setUntil] = useState('');
  const names = data.follow.viewers;
  return (
    <div className="dcs-choose">
      <h3>どうしますか</h3>
      <div className="row wrap" role="group" aria-label="どうしますか">
        {CHOICES.map(([k, label]) => <button key={k} className={choice === k ? 'btn small' : 'btn ghost small'} aria-pressed={choice === k} onClick={() => setChoice(k)}>{label}</button>)}
      </div>
      {choice && (
        <>
          {choice === 'later' && <label className="small row">いつまで<input type="date" className="dcs-date" min={tomorrow()} value={until} onChange={(e) => setUntil(e.target.value)} /></label>}
          <textarea rows={2} value={note} maxLength={DECISION_FOLLOW_LIMITS.noteMax} aria-label="一言" placeholder="来月から 5% で。常連のお客様には先に伝える" onChange={(e) => setNote(e.target.value)} />
          <div className="row wrap">
            <button className="btn small" disabled={choice === 'later' && !until} onClick={() => { act(api.decisions.decide(data.session.id, { choice, note, ...(choice === 'later' ? { until } : {}) }), '記録できませんでした'); onDone(); }}>記録する</button>
            {names.length > 0 && <span className="small muted">見える人: {names.join('、')}</span>}
          </div>
        </>
      )}
    </div>
  );
}

/** 人に聞くことへの答え。 */
function Answer({ sessionId, check, canEdit, act }: { sessionId: string; check: DecisionCheck; canEdit: boolean; act: Act }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  if (check.answer !== null && !editing) {
    return <>{check.answer}{canEdit && <> <button className="link small" onClick={() => { setText(check.answer!); setEditing(true); }}>直す</button></>}</>;
  }
  if (!canEdit) return <span className="small muted">まだ答えがありません</span>;
  return (
    <div className="dcs-answer">
      <div className="small">{check.question}</div>
      <div className="row">
        <input value={text} maxLength={DECISION_FOLLOW_LIMITS.noteMax} aria-label={check.question} onChange={(e) => setText(e.target.value)} />
        <button className="btn ghost small" disabled={!text.trim()} onClick={() => { act(api.decisions.answerCheck(sessionId, check.id, text), '残せませんでした'); setEditing(false); }}>答える</button>
      </div>
    </div>
  );
}

/** 確かめることの表と、直し・振り返る日。 */
function Checks({ data, act }: { data: DecisionDetail; act: Act }) {
  const f = data.follow;
  const id = data.session.id;
  const [fix, setFix] = useState('');
  const watching = f.state === 'watching';
  return (
    <div className="dcs-checks">
      <h3>確かめること</h3>
      {f.state === 'making' && <p className="small"><Busy>確かめることを決めています</Busy></p>}
      {f.problem && <p className="small warn">{f.problem}</p>}
      {f.checks.length > 0 && (
        <div className="dcs-table-wrap">
          <table className="dcs-table dcs-stack">
            <thead><tr><th>見るもの</th><th>決めたとき</th><th>やめる目安</th><th>いま</th></tr></thead>
            <tbody>
              {f.checks.map((c) => {
                const v = c.values[0];
                return (
                  <tr key={c.id}>
                    <td>{c.what}{c.paramName && <div className="small muted">{c.paramName}</div>}</td>
                    <td data-label="決めたとき">{c.source === 'ask' ? '' : <Value value={c.baseline.value} on={c.baseline.period} unit={c.unit} missing={c.baseline.missing} />}</td>
                    <td data-label="やめる目安">{decisionStopText(c)}{c.crossed && <div><span className="badge warn">越えています</span></div>}</td>
                    <td data-label={c.source === 'ask' ? undefined : 'いま'}>{c.source === 'ask' ? <Answer sessionId={id} check={c} canEdit={data.mine && f.state !== 'done' && f.state !== 'stopped'} act={act} /> : v ? <Value value={v.value} on={v.period} unit={c.unit} missing={v.missing} /> : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data.mine && watching && (
        <div className="row wrap">
          <input className="dcs-interject" value={fix} maxLength={DECISION_FOLLOW_LIMITS.noteMax} aria-label="確かめることの直し" placeholder="客単価も見て" onChange={(e) => setFix(e.target.value)} />
          <button className="btn ghost small" disabled={!fix.trim()} onClick={() => { act(api.decisions.fixChecks(id, fix), '直せませんでした'); setFix(''); }}>直す</button>
        </div>
      )}
    </div>
  );
}

/** 振り返る日（変える・やめる）。 */
function LookOn({ data, act }: { data: DecisionDetail; act: Act }) {
  const f = data.follow;
  const [editing, setEditing] = useState(false);
  const [on, setOn] = useState(f.lookOn ?? '');
  const id = data.session.id;
  if (!f.lookOn || (f.state !== 'watching' && f.state !== 'dropped')) return null;
  return (
    <div className="dcs-look-on small">
      <span>{f.state === 'dropped' ? '前提を見直す日' : '振り返る日'}: {decisionDateText(f.lookOn)}</span>
      {data.mine && (editing ? (
        <>
          <input type="date" className="dcs-date" min={tomorrow()} value={on} aria-label="振り返る日" onChange={(e) => setOn(e.target.value)} />
          <button className="btn ghost small" disabled={!on} onClick={() => { act(api.decisions.setLookOn(id, on), '変えられませんでした'); setEditing(false); }}>決める</button>
          <button className="btn ghost small" onClick={() => setEditing(false)}>キャンセル</button>
        </>
      ) : (
        <>
          <button className="link small" onClick={() => { setOn(f.lookOn!); setEditing(true); }}>変える</button>
          <button className="link small" onClick={() => act(api.decisions.stopLookback(id), 'やめられませんでした')}>振り返りをやめる</button>
        </>
      ))}
      {f.delayed && <div className="muted">先に延ばしました: {f.delayed}</div>}
    </div>
  );
}

/** 振り返り 1 つ。 */
function Lookback({ l }: { l: DecisionLookback }) {
  return (
    <div className="dcs-lookback">
      <h3>{l.kind === 'premise' ? '見送った理由の見直し' : '振り返り'} <span className="small muted">{decisionDateText(l.on)}</span></h3>
      {l.gist && <p className="dcs-verdict">{l.gist}</p>}
      {l.table.length > 0 && (
        <div className="dcs-table-wrap">
          <table className="dcs-table dcs-stack">
            <thead><tr><th>見たもの</th><th>決めたとき</th><th>やめる目安</th><th>そのとき</th></tr></thead>
            <tbody>
              {l.table.map((r, i) => {
                const asked = r.before === null && r.now === null && !r.beforeOn && !r.nowOn;
                return (
                  <tr key={i}>
                    <td>{r.what}</td>
                    <td data-label="決めたとき">{asked ? '' : <Value value={r.before} on={r.beforeOn} unit={r.unit} missing={r.now === null ? '' : r.text} />}</td>
                    <td data-label="やめる目安">{decisionStopText(r)}{r.crossed && <div><span className="badge warn">越えました</span></div>}</td>
                    <td data-label="そのとき">{asked ? r.text : <Value value={r.now} on={r.nowOn} unit={r.unit} missing={r.text} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {l.sections.map((sec) => (
        <div key={sec.heading} className="dcs-report-sec">
          <h4>{sec.heading}</h4>
          <Markdown text={sec.body} lineBreaks answer />
          {sec.unverified && <p className="small"><span className="badge warn">数字を確かめられません</span> {sec.unverified.join(' ／ ')}</p>}
        </div>
      ))}
    </div>
  );
}

/** 「プロジェクトにする」。作るのに AI を待つので、押した所で進みを出す。 */
function ProjectButton({ data, act }: { data: DecisionDetail; act: Act }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const f = data.follow;
  if (f.projectId) return data.mine ? <a className="link small" href={`/projects/${encodeURIComponent(f.projectId)}`}>プロジェクトを開く</a> : null;
  if (!f.canProject) return null;
  const make = () => {
    setBusy(true);
    setError(null);
    api.decisions.makeProject(data.session.id).then(() => act(Promise.resolve(), '')).catch((e) => setError(describeError(e, 'プロジェクトを作れませんでした'))).finally(() => setBusy(false));
  };
  return <><button className="btn ghost small" disabled={busy} onClick={make}>{busy ? <Busy>計画の案を作っています</Busy> : 'プロジェクトにする'}</button>{error && <span className="error small">{error}</span>}</>;
}

/**
 * 決めたことと振り返り。
 *
 * @param onAgain 「もう一度相談する」を押したとき
 */
export function DecisionFollowCard({ data, act, onAgain }: { data: DecisionDetail; act: Act; onAgain: () => void }) {
  const f = data.follow;
  const [changing, setChanging] = useState(false);
  const last = f.outcomes[0];
  if (!last && !data.mine) return null;
  if (!last) return <section className="card dcs-follow"><Choose data={data} act={act} onDone={() => undefined} /></section>;
  return (
    <section className="card dcs-follow">
      <div>
        <h3>決めたこと</h3>
        <p className="dcs-verdict">{decisionOutcomeLine(last)}</p>
        {last.note && <p className="dcs-pre">{last.note}</p>}
        <div className="row wrap">
          {data.mine && !changing && <button className="btn ghost small" onClick={() => setChanging(true)}>決め直す</button>}
          {(last.choice === 'go' || last.choice === 'conditional') && <ProjectButton data={data} act={act} />}
          {data.mine && (f.lookbacks.length > 0 || f.state === 'done') && <button className="btn ghost small" onClick={onAgain}>もう一度相談する</button>}
        </div>
        {f.outcomes.length > 1 && (
          <details className="small dcs-before">
            <summary>前の記録 {f.outcomes.length - 1} 件</summary>
            <ul>{f.outcomes.slice(1).map((o) => <li key={o.id}>{decisionOutcomeLine(o)}{o.note && <div className="dcs-pre muted">{o.note}</div>}</li>)}</ul>
          </details>
        )}
      </div>
      {changing && <Fragment><Choose data={data} act={act} onDone={() => setChanging(false)} /><div><button className="btn ghost small" onClick={() => setChanging(false)}>キャンセル</button></div></Fragment>}
      {f.lookbacks.map((l) => <Lookback key={l.id} l={l} />)}
      {(f.checks.length > 0 || f.state === 'making' || f.problem) && <Checks data={data} act={act} />}
      <LookOn data={data} act={act} />
    </section>
  );
}
