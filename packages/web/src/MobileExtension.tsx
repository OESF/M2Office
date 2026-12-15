/**
 * @file 宣言で作る拡張機能のスマホのページ（仕様書 第50.5.1節）。棚や機材の前で、バーコードを読んで記録を引き、
 * ボタン 1 つで直す・足す。済んだらカメラに戻って次を読む。
 *
 * 道は `/m/x/{拡張機能}`（スマホのページが 2 つ以上あれば `/m/x/{拡張機能}/{表}`）。ワークスペースの枠を出さない。
 * カメラは開いている間だけ使い、映像を送らず残さない（読む部品は在庫と同じ）。記録の中身は文字のまま出す。
 */

import { useEffect, useMemo, useState } from 'react';
import { api, describeError, type ExtApp, type ExtRecordView, type ExtScanHit, type ExtTable, type Me } from './api.js';
import { FieldInput, RecordForm, valueText } from './ExtensionApps.js';
import { setHomeScreenName } from './home-screen.js';
import { Scanner } from './Scanner.js';

/** 道から拡張機能と表を読む。 */
function routeOf(pathname: string): { ext: string; table: string | null } | null {
  const m = /^\/m\/x\/([^/]+)(?:\/([^/]+))?\/?$/.exec(pathname);
  if (!m) return null;
  try {
    return { ext: decodeURIComponent(m[1]!), table: m[2] ? decodeURIComponent(m[2]) : null };
  } catch {
    return null;
  }
}

/** 画面の段。 */
type Step =
  | { kind: 'scan' }
  | { kind: 'choose'; code: string; hits: ExtScanHit[] }
  | { kind: 'hit'; hit: ExtScanHit }
  | { kind: 'ask'; hit: ExtScanHit; action: ExtScanHit['actions'][number] }
  | { kind: 'edit'; hit: ExtScanHit }
  | { kind: 'add'; table: ExtTable; preset: Record<string, unknown>; title: string };

/** 拡張機能のスマホのページ。 */
export function MobileExtension({ me }: { me: Me }) {
  const route = routeOf(location.pathname);
  const [app, setApp] = useState<ExtApp | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!route) return;
    void api.extensionApps.list()
      .then((r) => {
        const a = r.apps.find((x) => x.id === route.ext) ?? null;
        setApp(a);
        if (!a) setError('このクルーは見つかりません（使える範囲の外か、まだ迎えていません）。');
      })
      .catch((e) => setError(describeError(e, '読み込めませんでした')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route?.ext]);
  useEffect(() => {
    if (app) setHomeScreenName(app.name);
    return () => setHomeScreenName(null);
  }, [app]);

  const mobileTables = useMemo(() => (app?.tables ?? []).filter((t) => t.mobile), [app]);
  if (!route) return <div className="m-inv"><p className="error">ページの道が正しくありません。</p></div>;
  if (error) return <div className="m-inv"><p className="error">{error}</p></div>;
  if (!app) return <p className="muted center">読み込み中…</p>;
  const table = route.table ? mobileTables.find((t) => t.key === route.table) : mobileTables.length === 1 ? mobileTables[0] : undefined;

  if (!table) {
    return (
      <div className="m-inv">
        <header className="m-head"><span className="m-title">{app.name}</span><span className="m-tenant">{me.tenant.name}</span></header>
        {mobileTables.length === 0
          ? <p className="muted">このクルーには、スマホで読む表（バーコードの項目のある表）がありません。</p>
          : (
            <div className="m-hits">
              {mobileTables.map((t) => (
                <a key={t.key} className="m-hit" href={`/m/x/${encodeURIComponent(app.id)}/${encodeURIComponent(t.key)}`}>{t.name}</a>
              ))}
            </div>
          )}
      </div>
    );
  }
  return <ScanPage me={me} app={app} table={table} />;
}

/** 1 つの表のスマホのページ。 */
function ScanPage({ me, app, table: t }: { me: Me; app: ExtApp; table: ExtTable }) {
  const mobile = t.mobile!;
  const [step, setStep] = useState<Step>({ kind: 'scan' });
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const tableOf = (key: string) => app.tables.find((x) => x.key === key);

  /** 済んだら、知らせを出してカメラに戻る（在庫と同じ）。 */
  const done = (text: string) => { setMessage({ text }); setStep({ kind: 'scan' }); };

  const read = async (code: string) => {
    setBusy(true);
    try {
      const { hits } = await api.extensionApps.scan(app.id, t.key, code);
      setMessage(null);
      if (hits.length === 1) setStep({ kind: 'hit', hit: hits[0]! });
      else if (hits.length > 1) setStep({ kind: 'choose', code, hits });
      else {
        // 見つからないときは、読んだ値を入れて足す（決めていない必須の項目だけを尋ねる）
        setStep({ kind: 'add', table: t, preset: { [mobile.barcode[0]!]: code }, title: `「${code}」は見つかりません。${t.name}に足す` });
      }
    } catch (e) {
      setMessage({ text: describeError(e, '読めませんでした'), error: true });
    } finally {
      setBusy(false);
    }
  };

  const press = async (hit: ExtScanHit, action: ExtScanHit['actions'][number], values: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api.extensionApps.act(app.id, t.key, hit.record.id, action.index, values);
      done(`${hit.record.title}: 「${action.name}」が済みました`);
    } catch (e) {
      setMessage({ text: describeError(e, 'できませんでした'), error: true });
    } finally {
      setBusy(false);
    }
  };

  const back = () => { setMessage(null); setStep({ kind: 'scan' }); };
  return (
    <div className="m-inv m-ext">
      <header className="m-head">
        {step.kind !== 'scan'
          ? <button className="m-back" onClick={back} aria-label="戻る">←</button>
          : <span className="m-title">{app.name}</span>}
        <span className="m-tenant">{t.name}・{me.tenant.name}</span>
      </header>
      {message && <p className={`m-note${message.error ? ' error' : ''}`} role="status">{message.text}</p>}

      {step.kind === 'scan' && <Scanner onCode={(c) => void read(c)} busy={busy} noCamera="カメラを使えません。バーコードの数字を入れてください" />}

      {step.kind === 'choose' && (
        <div className="m-hits">
          <p className="m-sub">「{step.code}」は {step.hits.length} 件あります</p>
          {step.hits.map((h) => <button key={h.record.id} className="m-hit" onClick={() => setStep({ kind: 'hit', hit: h })}>{h.record.title}</button>)}
        </div>
      )}

      {step.kind === 'hit' && (
        <HitCard app={app} table={t} hit={step.hit} fields={mobile.fields}>
          {step.hit.actions.map((a) => (
            <button key={a.index} className="m-big wide" disabled={busy}
              onClick={() => (a.needs.length > 0 ? setStep({ kind: 'ask', hit: step.hit, action: a }) : void press(step.hit, a, {}))}>{a.name}</button>
          ))}
          {mobile.actions.length === 0 && (
            <>
              <button className="m-big wide" onClick={() => setStep({ kind: 'edit', hit: step.hit })}>直す</button>
              {mobile.related.map((r) => {
                const rt = tableOf(r.table);
                return rt && (
                  <button key={`${r.table}:${r.field}`} className="m-big wide"
                    onClick={() => setStep({ kind: 'add', table: rt, preset: { [r.field]: step.hit.record.id }, title: `${step.hit.record.title}: ${rt.name}を足す` })}>{rt.name}を足す</button>
                );
              })}
            </>
          )}
        </HitCard>
      )}

      {step.kind === 'ask' && (
        <AskForm app={app} table={tableOf(mobile.actions[step.action.index]?.table ?? t.key) ?? t} action={step.action} busy={busy}
          onSubmit={(v) => void press(step.hit, step.action, v)} onCancel={back} />
      )}

      {step.kind === 'edit' && (
        <RecordForm app={app} table={t} initial={step.hit.record} mobile onCancel={back} onSaved={(r, notes) => done(`${r.title}: 保存しました${notes?.length ? `（${notes.join('／')}）` : ''}`)} />
      )}

      {step.kind === 'add' && (
        <>
          <p className="m-flow-title">{step.title}</p>
          <RecordForm app={app} table={step.table} initial={null} preset={step.preset} onlyRequired mobile onCancel={back}
            onSaved={(r, notes) => done(`${r.title}: 足しました${notes?.length ? `（${notes.join('／')}）` : ''}`)} />
        </>
      )}
    </div>
  );
}

/** 読んだ記録の主な項目と、参照している新しい記録。 */
function HitCard({ app, table: t, hit, fields, children }: { app: ExtApp; table: ExtTable; hit: ExtScanHit; fields: string[]; children: React.ReactNode }) {
  const r: ExtRecordView = hit.record;
  return (
    <div className="m-card m-ext-card">
      <p className="m-name">{r.title}</p>
      <dl className="m-ext-fields">
        {fields.map((k) => t.fields.find((f) => f.key === k)).filter((f) => !!f).map((f) => {
          const text = valueText(f!, r.values[f!.key], r.labels);
          return text ? <div key={f!.key}><dt>{f!.name}</dt><dd>{text}</dd></div> : null;
        })}
      </dl>
      {hit.related.filter((x) => x.records.length > 0).map((x) => {
        const rt = app.tables.find((y) => y.key === x.table);
        // 読んだ記録を指す参照の項目は出さない（見出しが読んだ記録の名前になるため、一覧の列のほかの項目を並べる）
        const cols = (rt?.screen.list.columns ?? []).map((k) => rt!.fields.find((f) => f.key === k)).filter((f) => !!f && !(f.type === 'ref' && f.table === t.key));
        const line = (rec: ExtRecordView) => cols.map((f) => valueText(f!, rec.values[f!.key], rec.labels)).filter(Boolean).join('・') || rec.title;
        return (
          <div key={x.table} className="m-ext-related">
            <p className="m-sub">{rt?.name ?? x.table}</p>
            <ul>{x.records.map((rec) => <li key={rec.id}>{line(rec)}</li>)}</ul>
          </div>
        );
      })}
      <div className="m-ext-actions">{children}</div>
    </div>
  );
}

/** ボタンで、決めていない必須の項目だけを尋ねる。 */
function AskForm({ app, table: t, action, busy, onSubmit, onCancel }: {
  app: ExtApp; table: ExtTable; action: ExtScanHit['actions'][number]; busy: boolean; onSubmit: (v: Record<string, unknown>) => void; onCancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const fields = action.needs.map((k) => t.fields.find((f) => f.key === k)).filter((f) => !!f);
  const missing = fields.some((f) => values[f!.key] === undefined || values[f!.key] === null || values[f!.key] === '');
  return (
    <div className="card xa-form">
      <p className="m-flow-title">{action.name}</p>
      {fields.map((f) => (
        <label key={f!.key} className="xa-input">
          <span className="small">{f!.name}{f!.unit ? <span className="muted">（{f!.unit}）</span> : null}</span>
          <FieldInput app={app} field={f!} value={values[f!.key]} labels={{}} mobile onChange={(v) => setValues((cur) => ({ ...cur, [f!.key]: v }))} />
        </label>
      ))}
      <div className="row">
        <button className="btn" disabled={busy || missing} onClick={() => onSubmit(values)}>{action.name}</button>
        <button className="btn ghost" onClick={onCancel}>キャンセル</button>
      </div>
    </div>
  );
}
