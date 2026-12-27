/**
 * @file データの書き出しと解約の画面。管理者ページの「書き出しと解約」と、解約した会社で出す画面。
 *
 * @see 仕様書 第23.3.3節
 */

import { useCallback, useEffect, useState } from 'react';
import { api, describeError, type ClosingView } from './api.js';

const day = (iso: string) => new Date(iso).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric' });

/** 書き出せるものと、ほかの人が書き出すもの。押すとブラウザが ZIP を保存する。 */
function ExportCard({ view }: { view: ClosingView }) {
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const run = async () => {
    setError(null);
    try {
      const now = await api.closing.get();
      if (now.busy) { setError(now.busy); return; }
      // 数 GB になることがあるので、画面に読み込まず、ブラウザの保存に任せる
      const a = document.createElement('a');
      a.href = '/v1/closing/export';
      a.download = '';
      a.click();
      setStarted(true);
    } catch (e) { setError(describeError(e)); }
  };
  return (
    <div className="card">
      <h3>データの書き出し</h3>
      <ul className="closing-parts">
        {view.parts.map((p) => (
          <li key={p.id} className={p.mine ? '' : 'muted'}>
            {p.label}{!p.mine && <span className="small">（{p.people.length ? `${p.people.join('、')} が書き出せます` : '書き出せる人がいません'}）</span>}
          </li>
        ))}
      </ul>
      <button className="btn" onClick={() => void run()}>書き出す（ZIP）</button>
      {started && !error && <p className="small muted">保存を始めました。終わるまで、この画面を閉じないでください。</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** 管理者ページの「書き出しと解約」。解約は、クラウドの形の会社にだけ出す。 */
export function ClosingSettings() {
  const [view, setView] = useState<ClosingView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState(false);
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.closing.get().then(setView).catch((e) => setError(describeError(e))); }, []);
  if (!view) return error ? <p className="error">{error}</p> : <p className="muted">読み込み中…</p>;
  const cancel = async () => {
    setBusy(true); setError(null);
    try {
      await api.closing.cancel(name, reason);
      location.href = '/';
    } catch (e) { setError(describeError(e)); setBusy(false); }
  };
  return (
    <>
      <ExportCard view={view} />
      {view.canCancel && (
        <div className="card">
          <h3>解約</h3>
          {!form ? <button className="btn ghost" onClick={() => setForm(true)}>解約の手続きへ</button> : (
            <form onSubmit={(e) => { e.preventDefault(); void cancel(); }}>
              <p>解約すると、全員がすぐに使えなくなります。{view.days} 日の間は、ログインしてデータを書き出せます。その後、データはすべて削除され、元に戻せません。帳簿・領収書・賃金台帳など、会社に保存の義務があるものは、必ず書き出して保存してください。</p>
              <div className="form-grid">
                <div className="field span-6"><label htmlFor="closing-name">会社の名前（{view.tenantName}）</label>
                  <input id="closing-name" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></div>
                <div className="field span-12"><label htmlFor="closing-reason">解約のわけ（任意）</label>
                  <textarea id="closing-reason" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
              </div>
              <div className="row">
                <button className="btn danger" type="submit" disabled={busy || !name.trim()}>解約する</button>
                <button className="btn ghost" type="button" onClick={() => { setForm(false); setError(null); }}>キャンセル</button>
              </div>
            </form>
          )}
          {error && <p className="error">{error}</p>}
        </div>
      )}
    </>
  );
}

/** 解約した会社の画面。書き出しと、管理者の解約の取りやめだけができる。 */
export function ClosedCompany({ onReopened, onLogout }: { onReopened: () => void; onLogout: () => void }) {
  const [view, setView] = useState<ClosingView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { api.closing.get().then(setView).catch((e) => setError(describeError(e))); }, []);
  useEffect(load, [load]);
  const reopen = async () => {
    setBusy(true); setError(null);
    try { await api.closing.uncancel(); onReopened(); } catch (e) { setError(describeError(e)); setBusy(false); }
  };
  if (!view) return error ? <p className="error center">{error}</p> : <p className="muted center">読み込み中…</p>;
  return (
    <div className="closed-company">
      <div className="card">
        <h1>{view.tenantName} は解約済みです</h1>
        {view.closing && (
          <p>{day(view.closing.cancelledAt)}に{view.closing.by ? ` ${view.closing.by} さんが解約しました` : '、長く使われなかったため解約の扱いになりました'}。<strong>{day(view.closing.purgeAt)}</strong>を過ぎると、データはすべて削除されます。</p>
        )}
        <div className="row">
          {view.canUncancel && <button className="btn ghost" disabled={busy} onClick={() => void reopen()}>解約を取りやめる</button>}
          <button className="btn ghost" onClick={onLogout}>ログアウト</button>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
      <ExportCard view={view} />
    </div>
  );
}
