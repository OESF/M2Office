/**
 * @file 「声を試す」のボタン（仕様書 第10.5.8節・第56.10節）。秘書と受付係の設定で使う。
 *
 * - 保存の前に試せる。試しても保存はしない
 * - 話した文字も出す。音が聞こえない環境でも、設定が届いたかを確かめられるように
 */

import { useState, type ReactNode } from 'react';
import { describeError } from './api.js';
import { playSample } from './voice.js';

/**
 * 声の設定の欄と「声を試す」を横に並べ、下に話した文字と断り書きを出す。
 *
 * @param run 画面に入っている設定で話させ、声（PCM を base64 にしたもの）と文字を受け取る処理
 * @param children ボタンの左に並べる欄
 */
export function VoiceTest({ run, disabled = false, children }: {
  run: () => Promise<{ text: string; audio: string; sampleRate: number; notes: string[] }>;
  disabled?: boolean;
  children: ReactNode;
}) {
  const [state, setState] = useState<'idle' | 'preparing' | 'speaking'>('idle');
  const [said, setSaid] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState('');

  const start = async () => {
    setState('preparing');
    setSaid('');
    setNotes([]);
    setError('');
    try {
      const r = await run();
      setSaid(r.text);
      setNotes(r.notes);
      setState('speaking');
      if (r.audio) await playSample(r.audio, r.sampleRate);
    } catch (err) {
      setError(describeError(err, '声を試せませんでした'));
    } finally {
      setState('idle');
    }
  };

  return (
    <>
      <div className="voice-test">
        {children}
        <button type="button" className="btn ghost" disabled={disabled || state !== 'idle'} onClick={() => void start()}>
          {state === 'preparing' ? '準備しています…' : state === 'speaking' ? '話しています…' : '声を試す'}
        </button>
      </div>
      {(said || notes.length > 0 || error) && (
        <div className="voice-test-result">
          {said && <span className="muted small">「{said}」</span>}
          {notes.map((n) => <span key={n} className="muted small">{n}</span>)}
          {error && <span className="error small">{error}</span>}
        </div>
      )}
    </>
  );
}
