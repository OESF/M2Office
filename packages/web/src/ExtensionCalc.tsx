/**
 * @file 宣言で作る拡張機能の閉じた箱の計算の画面（仕様書 第50.19.8節）。入れる値を入れて答えと前提（note）を出す。
 *
 * 計算は外と通信できない囲いの中だけで動く（calc-runner.ts）。使う前に見本を囲いの中で通し、合わなければ使わせない。
 * 見本の無い計算は「確かめられていない計算」と添えて使わせる。説明の文は常に出さない（原則 u11）。
 * 計算の答えはお金の確定には使わない（パソコンの画面だけ。スマホのページには出さない）。
 */

import { useEffect, useMemo, useState } from 'react';
import type { ExtApp, ExtCalc, ExtCalcFailure } from './api.js';
import { CalcSandbox, normalizeInput, outputText, verifyCalc, type Verdict } from './calc-runner.js';

/** 閉じた箱の計算 1 つの画面。 */
export function CalcScreen({ app, calc }: { app: ExtApp; calc: ExtCalc }) {
  const verdict = useVerdict(app, calc);
  const box = useMemo(() => new CalcSandbox(app.id, calc), [app.id, calc.key, calc.hash]);
  useEffect(() => () => box.dispose(), [box]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [output, setOutput] = useState<Record<string, number | string | null> | null>(null);
  const run = async () => {
    setProblems([]);
    setOutput(null);
    const input = normalizeInput(calc, values);
    if (!input.ok) { setProblems(input.problems); return; }
    setBusy(true);
    try {
      const r = await box.run(input.values);
      if (r.ok) setOutput(r.output);
      else setProblems([r.error]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card xa-calc">
      <div className="row wrap">
        <h2 className="xa-calc-name" {...(calc.description ? { title: calc.description } : {})}>{calc.name}</h2>
        {verdict?.usable && verdict.unverified && <span className="badge warn">確かめられていない計算</span>}
      </div>
      {!verdict && <p className="muted" role="status">確かめ中…</p>}
      {verdict && !verdict.usable && <Unusable reason={verdict.reason} failures={verdict.failures} calc={calc} />}
      {verdict?.usable && (
        <form className="xa-calc-form" onSubmit={(e) => { e.preventDefault(); void run(); }}>
          {calc.inputs.map((x) => (
            <label key={x.key} className="xa-input">
              <span className="small">{x.name}{x.required && <span className="xa-required" aria-label="必須">*</span>}{x.unit ? <span className="muted">（{x.unit}）</span> : null}</span>
              {x.type === 'choice'
                ? (
                  <select value={values[x.key] ?? ''} onChange={(e) => setValues((cur) => ({ ...cur, [x.key]: e.target.value }))}>
                    <option value="">—</option>
                    {(x.choices ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                )
                : (
                  <input type={x.type === 'number' ? 'number' : 'text'} value={values[x.key] ?? ''}
                    {...(x.type === 'number' ? { step: x.decimals ? String(10 ** -x.decimals) : 'any', ...(x.min !== undefined ? { min: x.min } : {}), ...(x.max !== undefined ? { max: x.max } : {}) } : {})}
                    onChange={(e) => setValues((cur) => ({ ...cur, [x.key]: e.target.value }))} />
                )}
            </label>
          ))}
          {problems.length > 0 && <ul className="error small" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <div className="row"><button className="btn small" type="submit" disabled={busy}>{busy ? '計算中…' : '計算する'}</button></div>
        </form>
      )}
      {output && (
        <dl className="xa-calc-output" aria-live="polite">
          {calc.outputs.map((o) => (
            <div key={o.key} className="xa-calc-row"><dt className="small muted">{o.name}</dt><dd>{outputText(o, output[o.key])}</dd></div>
          ))}
        </dl>
      )}
      {output && calc.note && <p className="small muted">{calc.note}</p>}
    </div>
  );
}

/** 見本を通した結果（通すまでは `null`）。 */
export function useVerdict(app: ExtApp, calc: ExtCalc | undefined): Verdict | null {
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  useEffect(() => {
    if (!calc) return;
    let live = true;
    setVerdict(null);
    void verifyCalc(app, calc).then((v) => { if (live) setVerdict(v); });
    return () => { live = false; };
  }, [app.id, calc?.key, calc?.hash, calc?.state]);
  return verdict;
}

/** 使えない理由と、合わなかった見本。 */
function Unusable({ reason, failures, calc }: { reason: string; failures: ExtCalcFailure[]; calc: ExtCalc }) {
  const name = (k: string) => calc.outputs.find((o) => o.key === k)?.name ?? k;
  const text = (v: Record<string, unknown> | null | undefined) => (v ? Object.entries(v).map(([k, x]) => `${name(k)} ${typeof x === 'number' ? x : JSON.stringify(x)}`).join('・') : '—');
  return (
    <div role="alert">
      <p className="error">{reason}</p>
      {failures.length > 0 && (
        <ul className="small">
          {failures.slice(0, 10).map((f) => (
            <li key={f.example}>見本 {f.example}: 答え {text(f.expect)} → {f.error ? f.error : `計算 ${text(f.got)}`}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
