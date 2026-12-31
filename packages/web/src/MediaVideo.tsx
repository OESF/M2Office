/**
 * @file 画像と動画の作成の、動画 1 本の表示（仕様書 第64.15節）。左に動画、右に台本（字と読み上げを直せる）。
 *
 * 作っている間は進み具合だけを出し、できたら動画に替わる。台本を直すと新しい版になり、変わらない絵と読み上げは使い回される。
 */

import { useEffect, useState } from 'react';
import {
  COLUMN_NARRATION_VOICES, MEDIA_BEATS, MEDIA_ENERGIES, MEDIA_SCENE_KINDS, MEDIA_SCRIPT_LIMITS, MEDIA_SECONDS,
  type MediaScene, type MediaScriptPatch, type MediaSide, type MediaVideo,
} from '@m2office/shared';

/** 動画か、作っている段。`seek` を替えると、その秒へ飛ぶ。 */
export function VideoBox({ video, url, poster, side, seek, onRetry, disabled }: {
  video: MediaVideo; url: string; poster: string; side: MediaSide; seek: { at: number } | null; onRetry: () => void; disabled: boolean;
}) {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  useEffect(() => { if (el && seek) { el.currentTime = seek.at; void el.play().catch(() => undefined); } }, [el, seek]);
  if (video.state === 'ready') return <div className={`mds-picture is-${side}`}><video ref={setEl} src={url} poster={poster} controls playsInline preload="metadata" /></div>;
  if (video.state === 'failed') {
    return (
      <div className={`mds-picture mds-wait is-${side}`}>
        <p className="error">{video.error || '動画を作れませんでした'}</p>
        <button className="btn small" disabled={disabled} onClick={onRetry}>もう一度作る</button>
      </div>
    );
  }
  return (
    <div className={`mds-picture mds-wait is-${side}`} role="status">
      <span>{video.state === 'waiting' ? '順番を待っています…' : `作っています… ${Math.round(video.progress * 100)}%`}</span>
      <progress max={1} value={video.state === 'waiting' ? 0 : video.progress} aria-label="進み具合" />
    </div>
  );
}

/** その型で使う欄。 */
const uses = (s: MediaScene) => ({
  head: s.kind !== 'barrage' || !!s.head, sub: s.kind === 'title' || s.kind === 'count' || s.kind === 'movie' || s.kind === 'end' || !!s.sub, number: s.kind === 'count',
});

type Row = { from: number; scene: MediaScene };

/** 台本。場面の字・読み上げ・順番と、曲・声・動きを直す。直すと、保存のボタンが出る。 */
export function ScriptEditor({ video, tracks, disabled, onSave, onSeek }: {
  video: MediaVideo; tracks: { id: string; name: string }[]; disabled: boolean; onSave: (patch: MediaScriptPatch) => void; onSeek: (at: number) => void;
}) {
  const { script } = video;
  const first = script.scenes.map((scene, from) => ({ from, scene }));
  const [rows, setRows] = useState<Row[]>(first);
  const [sound, setSound] = useState({ seconds: script.seconds, energy: script.energy, voice: script.voice, beat: script.beat, track: script.track });
  const same = JSON.stringify(rows) === JSON.stringify(first);
  const sameSound = sound.seconds === script.seconds && sound.energy === script.energy && sound.voice === script.voice && sound.beat === script.beat && sound.track === script.track;
  const edit = (i: number, x: Partial<MediaScene>) => setRows(rows.map((r, k) => (k === i ? { ...r, scene: { ...r.scene, ...x } } : r)));
  const move = (i: number, d: number) => { const next = [...rows]; const [r] = next.splice(i, 1); next.splice(i + d, 0, r!); setRows(next); };
  const save = () => onSave({
    ...(same ? {} : { scenes: rows.map(({ from, scene: s }) => ({ from, head: s.head, lines: s.lines, sub: s.sub, number: s.number, unit: s.unit, narration: s.narration })) }),
    ...(sameSound ? {} : sound),
  });
  const L = MEDIA_SCRIPT_LIMITS;
  return (
    <div className="mds-script">
      <div className="mds-sound">
        <label className="small">長さ
          <select value={sound.seconds} disabled={disabled} onChange={(e) => setSound({ ...sound, seconds: Number(e.target.value) as typeof sound.seconds })}>
            {Object.keys(MEDIA_SECONDS).map((s) => <option key={s} value={s}>{s} 秒</option>)}
          </select>
        </label>
        <label className="small">動き
          <select value={sound.energy} disabled={disabled} onChange={(e) => setSound({ ...sound, energy: e.target.value as typeof sound.energy })}>
            {Object.entries(MEDIA_ENERGIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="small">曲
          <select value={sound.track ? `t:${sound.track}` : sound.beat ?? ''} disabled={disabled} onChange={(e) => {
            const v = e.target.value;
            setSound(v.startsWith('t:') ? { ...sound, track: v.slice(2) } : { ...sound, track: null, beat: (v || null) as typeof sound.beat });
          }}>
            <option value="">なし</option>
            {Object.entries(MEDIA_BEATS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            {tracks.map((t) => <option key={t.id} value={`t:${t.id}`}>{t.name}</option>)}
          </select>
        </label>
        <label className="small">読み上げ
          <select value={sound.voice ?? ''} disabled={disabled} onChange={(e) => setSound({ ...sound, voice: e.target.value || null })}>
            <option value="">なし</option>
            {COLUMN_NARRATION_VOICES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
        </label>
      </div>
      <ol>
        {rows.map(({ from, scene: s }, i) => {
          const u = uses(s);
          const name = `${i + 1} 番目の場面の`;
          return (
            <li key={from}>
              <div className="row mds-scene-head">
                {video.state === 'ready' ? <button className="link small" onClick={() => onSeek(video.starts[from] ?? 0)}>{MEDIA_SCENE_KINDS[s.kind]}</button> : <span className="small">{MEDIA_SCENE_KINDS[s.kind]}</span>}
                <span className="mds-scene-tools">
                  <button className="btn ghost small" disabled={disabled || i === 0} aria-label={`${name}順番を上へ`} onClick={() => move(i, -1)}>↑</button>
                  <button className="btn ghost small" disabled={disabled || i === rows.length - 1} aria-label={`${name}順番を下へ`} onClick={() => move(i, 1)}>↓</button>
                  <button className="btn ghost small" disabled={disabled || rows.length < 2} aria-label={`${name}削除`} onClick={() => setRows(rows.filter((_, k) => k !== i))}>削除</button>
                </span>
              </div>
              {u.head && <input value={s.head} maxLength={L.headMax} disabled={disabled} aria-label={`${name}字`} onChange={(e) => edit(i, { head: e.target.value })} />}
              {u.number && (
                <span className="row">
                  <input value={s.number} maxLength={12} inputMode="decimal" disabled={disabled} aria-label={`${name}数`} onChange={(e) => edit(i, { number: e.target.value })} />
                  <input className="mds-unit" value={s.unit} maxLength={L.unitMax} disabled={disabled} aria-label={`${name}単位`} onChange={(e) => edit(i, { unit: e.target.value })} />
                </span>
              )}
              {s.lines.map((x, k) => <input key={k} value={x} maxLength={L.lineMax} disabled={disabled} aria-label={`${name}${k + 1} 行目`} onChange={(e) => edit(i, { lines: s.lines.map((y, j) => (j === k ? e.target.value : y)) })} />)}
              {u.sub && <input value={s.sub} maxLength={L.subMax} disabled={disabled} placeholder="ひとこと" aria-label={`${name}ひとこと`} onChange={(e) => edit(i, { sub: e.target.value })} />}
              {sound.voice && <textarea value={s.narration} rows={2} maxLength={L.narrationMax} disabled={disabled} placeholder="読み上げる文" aria-label={`${name}読み上げる文`} onChange={(e) => edit(i, { narration: e.target.value })} />}
            </li>
          );
        })}
      </ol>
      {!(same && sameSound) && (
        <div className="row wrap mds-save">
          <button className="btn small" disabled={disabled} onClick={save}>この台本で作り直す</button>
          <button className="btn ghost small" disabled={disabled} onClick={() => { setRows(first); setSound({ seconds: script.seconds, energy: script.energy, voice: script.voice, beat: script.beat, track: script.track }); }}>キャンセル</button>
        </div>
      )}
    </div>
  );
}
