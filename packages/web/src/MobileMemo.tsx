/**
 * @file スマホのメモのページ（`/m/memo`。仕様書 第10.17.7節、ADR-0155）。ホーム画面に置き、開けばすぐ声で残せる。
 *
 * 大きな録る押し釦（押せば録り始め、もう一度押せば止まり、文字にしてメモにする）と、打つ欄。
 * その下に、期限を過ぎたやること・今日・近いうちのメモを並べ、「済み」「あとで」を押せる。
 * 録音を文字にできない会社では録る押し釦を出さず、打つ欄だけにする。ワークスペースの枠（左のメニュー・秘書の欄）を出さない。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { MEMO_RECORD_MAX_SEC } from '@m2office/shared';
import { api, describeError, type MemoListView, type MemoView } from './api.js';
import { MemoRecorder } from './memo-recorder.js';
import { ResultNote } from './save.js';

/** 残したことを一言で言う（「メモしました: 13:00 に資料の確認」）。 */
function addedText(m: MemoView): string {
  return `メモしました: ${m.remindText ? `${m.remindText} に` : ''}${m.text}${m.dueText ? `（期限 ${m.dueText}）` : ''}`;
}

/** 秒を「0:42」にする。 */
const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/** メモ 1 件の行。 */
function MemoRow({ m, busy, onAct }: { m: MemoView; busy: boolean; onAct: (m: MemoView, action: 'done' | 'snooze' | 'reopen') => void }) {
  return (
    <li className={`m-memo-row${m.overdue ? ' overdue' : ''}${m.state !== 'open' ? ' closed' : ''}`}>
      <div className="m-memo-text">
        {m.remindText && <span className="m-memo-time">{m.remindText}</span>}
        <span>{m.text}</span>
        {m.dueText && <span className="m-memo-due">期限 {m.dueText}</span>}
      </div>
      {m.state === 'open' ? (
        <div className="m-memo-actions">
          <button className="btn small" disabled={busy} onClick={() => onAct(m, 'done')}>済み</button>
          {(m.remindAt || m.dueAt) && <button className="btn ghost small" disabled={busy} onClick={() => onAct(m, 'snooze')}>あとで</button>}
        </div>
      ) : (
        <div className="m-memo-actions">
          <button className="btn ghost small" disabled={busy} onClick={() => onAct(m, 'reopen')}>戻す</button>
        </div>
      )}
    </li>
  );
}

/** スマホのメモのページ。 */
export function MobileMemo() {
  const [data, setData] = useState<MemoListView | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MemoRecorder | null>(null);

  const load = useCallback(() => {
    api.memos.list().then(setData).catch((e) => setMessage({ ok: false, text: describeError(e, 'メモを読めませんでした') }));
  }, []);
  useEffect(() => { load(); }, [load]);
  // ページを離れたら、録っている途中の音を捨てる
  useEffect(() => () => recorder.current?.cancel(), []);

  const stopAndSend = async () => {
    const r = recorder.current;
    if (!r) return;
    recorder.current = null;
    setRecording(false);
    const pcm = r.stop();
    setBusy(true);
    setMessage({ ok: true, text: '文字にしています…' });
    try {
      const res = await api.memos.addAudio(pcm);
      setMessage({ ok: true, text: addedText(res.memo) });
      load();
    } catch (e) {
      setMessage({ ok: false, text: describeError(e, '声のメモを残せませんでした') });
    } finally {
      setBusy(false);
    }
  };

  const toggle = async () => {
    if (recording) { await stopAndSend(); return; }
    setMessage(null);
    const r = new MemoRecorder((sec) => setSeconds(sec), () => { void stopAndSend(); });
    try {
      await r.start();
      recorder.current = r;
      setSeconds(0);
      setRecording(true);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'マイクを使えませんでした' });
    }
  };

  const addText = async () => {
    const v = text.trim();
    if (!v) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.memos.add(v);
      setText('');
      setMessage({ ok: true, text: addedText(res.memo) });
      load();
    } catch (e) {
      setMessage({ ok: false, text: describeError(e, 'メモを残せませんでした') });
    } finally {
      setBusy(false);
    }
  };

  const act = async (m: MemoView, action: 'done' | 'snooze' | 'reopen') => {
    setBusy(true);
    try {
      const res = await api.memos.act(m.id, action);
      setMessage({ ok: true, text: action === 'done' ? `「${res.memo.text}」を済みにしました` : action === 'snooze' ? `${res.memo.remindText ?? ''}にもう一度お知らせします` : `「${res.memo.text}」を戻しました` });
      load();
    } catch (e) {
      setMessage({ ok: false, text: describeError(e, 'メモを直せませんでした') });
    } finally {
      setBusy(false);
    }
  };

  const section = (title: string, list: MemoView[]) => (list.length > 0 && (
    <section className="m-memo-section">
      <h3>{title}</h3>
      <ul className="m-memo-list">{list.map((m) => <MemoRow key={m.id} m={m} busy={busy} onAct={(x, a) => void act(x, a)} />)}</ul>
    </section>
  ));

  return (
    <div className="m-inv m-memo">
      {data?.canRecord !== false && (
        <button className={`m-memo-record${recording ? ' on' : ''}`} disabled={busy && !recording} onClick={() => void toggle()} aria-label={recording ? '止める' : '録る'}>
          <span className="m-memo-mic" aria-hidden="true">{recording ? '■' : '●'}</span>
          <span>{recording ? `${clock(seconds)} / ${clock(MEMO_RECORD_MAX_SEC)}` : '録る'}</span>
        </button>
      )}
      <div className="m-memo-input">
        <input value={text} maxLength={500} placeholder="メモ" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void addText(); }} />
        <button className="btn" disabled={busy || !text.trim()} onClick={() => void addText()}>残す</button>
      </div>
      <ResultNote note={message} />
      {data && (
        <>
          {section('期限を過ぎたもの', data.overdue)}
          {section('今日', data.today)}
          {section('近いうち', data.upcoming)}
          {section('時刻の無いもの', data.untimed)}
          {section('過ぎたもの', data.past)}
          {section('済んだもの', data.closed)}
        </>
      )}
    </div>
  );
}
