/**
 * @file 拡張機能の箱に入れた HTML の画面を、外と通信できない囲いの中で出す（仕様書 第54.6.1節、Q-449）。
 *
 * 画面は `<iframe sandbox="allow-scripts">`（同じ出どころにしない・画面の移動・別の窓・送信・ダイアログを許さない）の中で描く。
 * 囲いの文書は API が外と通信できない見出し（CSP）を付けて返す。受け渡しは postMessage だけ。
 * M2Office は宣言した表の、その人が見てよい記録と、色と字体の変数を渡す。画面からは宣言した操作の鍵と値だけを受け取り、
 * API の表の操作（足す・直す・削除）に直す。削除は M2Office の画面で確かめてから行う。操作は 1 つずつ。
 * 囲いが別のページへ移ったら（2 回目の読み込み）、すぐ囲いを捨てる（見出しでは止められない移動のため）。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, describeError, type ExtApp, type ExtHtmlView } from './api.js';

/** 囲いに渡す色と字体（M2Office の画面の変数 → 囲いの変数）。 */
const THEME_VARS: [string, string][] = [
  ['--bg', '--m2o-bg'], ['--panel', '--m2o-panel'], ['--line', '--m2o-line'], ['--ink', '--m2o-ink'], ['--muted', '--m2o-muted'],
  ['--accent', '--m2o-accent'], ['--accent-soft', '--m2o-accent-soft'], ['--on-accent', '--m2o-on-accent'],
  ['--danger', '--m2o-danger'], ['--warn', '--m2o-warn'], ['--ok', '--m2o-ok'], ['--row-alt', '--m2o-row-alt'], ['--input-bg', '--m2o-input-bg'],
];

/** 囲いの高さの上限（それより高い中身は囲いの中で送る）。 */
const HEIGHT_MAX = 4000;

function theme(): Record<string, string> {
  const css = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const [from, to] of THEME_VARS) {
    const v = css.getPropertyValue(from).trim();
    if (v) out[to] = v;
  }
  out['--m2o-font'] = getComputedStyle(document.body).fontFamily;
  return out;
}

/** 箱に入れた画面 1 つ。 */
export function HtmlViewScreen({ app, view, changeKey }: { app: ExtApp; view: ExtHtmlView; changeKey: string }) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const loads = useRef(0);
  const ready = useRef(false);
  const busy = useRef(false);
  const [height, setHeight] = useState(240);
  const [closed, setClosed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ name: string; ok: () => void; cancel: () => void } | null>(null);

  const send = useCallback((m: Record<string, unknown>) => {
    frame.current?.contentWindow?.postMessage({ m2oView: true, ...m }, '*');
  }, []);

  const pushData = useCallback(async () => {
    try {
      const d = await api.extensionApps.viewData(app.id, view.key);
      if (d.hash !== view.hash) { setError('画面が新しくなりました。開き直してください'); return; }
      setError(null);
      send({ type: 'data', tables: d.tables, theme: theme() });
    } catch (err) {
      setError(describeError(err));
    }
  }, [app.id, view.key, view.hash, send]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = e.data as { m2oView?: boolean; type?: string; hash?: string; h?: number; id?: number; action?: string; values?: unknown; recordId?: unknown } | null;
      if (!m || m.m2oView !== true) return;
      if (m.type === 'ready') {
        if (m.hash !== view.hash) { setError('画面が新しくなりました。開き直してください'); return; }
        ready.current = true;
        void pushData();
        return;
      }
      if (m.type === 'height' && typeof m.h === 'number' && Number.isFinite(m.h)) {
        setHeight(Math.max(120, Math.min(HEIGHT_MAX, Math.ceil(m.h))));
        return;
      }
      if (m.type !== 'act' || typeof m.id !== 'number' || !ready.current) return;
      const id = m.id;
      const reply = (r: { ok: boolean; error?: string; recordId?: string }) => send({ type: 'result', id, ...r });
      const action = view.actions.find((a) => a.key === m.action);
      if (!action) { reply({ ok: false, error: '宣言に無い操作です' }); return; }
      if (busy.current) { reply({ ok: false, error: 'ほかの操作の途中です' }); return; }
      const values = m.values && typeof m.values === 'object' && !Array.isArray(m.values) ? m.values as Record<string, unknown> : {};
      const recordId = typeof m.recordId === 'string' && m.recordId ? m.recordId.slice(0, 100) : null;
      busy.current = true;
      const run = async () => {
        try {
          const r = await api.extensionApps.viewAction(app.id, view.key, action.key, { values, recordId });
          reply({ ok: true, recordId: r.recordId });
          await pushData();
        } catch (err) {
          reply({ ok: false, error: describeError(err) });
        } finally {
          busy.current = false;
        }
      };
      if (action.op === 'delete') {
        // 囲いの中の画面が勝手に消せないように、M2Office の画面で確かめる
        setAsking({
          name: action.name,
          ok: () => { setAsking(null); void run(); },
          cancel: () => { setAsking(null); busy.current = false; reply({ ok: false, error: 'キャンセルしました' }); },
        });
        return;
      }
      void run();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [app.id, view, pushData, send]);

  // 秘書などが記録を変えたら、渡し直す
  useEffect(() => { if (ready.current) void pushData(); }, [changeKey, pushData]);

  if (closed) return <p className="error" role="alert">{closed}</p>;
  return (
    <div className="xa-html-view">
      {error && <p className="error" role="alert">{error}</p>}
      <iframe
        ref={frame}
        className="xa-html-frame"
        title={view.name}
        // allow-same-origin を付けない（M2Office の画面・Cookie・API に触れさせない）
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        src={api.extensionApps.viewFrameUrl(app.id, view.key)}
        style={{ height }}
        onLoad={() => {
          loads.current += 1;
          // 2 回目の読み込みは、囲いが自分で別のページへ移ったもの。すぐ捨てる
          if (loads.current > 1) {
            ready.current = false;
            setClosed('画面が別のページへ移ろうとしたので閉じました。拡張機能を作った人に知らせてください');
          }
        }}
      />
      {asking && (
        <div className="tour-backdrop" role="dialog" aria-modal="true" aria-label="削除の確かめ" onClick={asking.cancel}>
          <div className="tour" onClick={(e) => e.stopPropagation()}>
            <h2>{asking.name}</h2>
            <p>この記録を削除しますか？（30 日のうちは戻せます）</p>
            <div className="row"><span className="spacer" />
              <button className="btn ghost small" autoFocus onClick={asking.cancel}>キャンセル</button>
              <button className="btn danger small" onClick={asking.ok}>削除</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
