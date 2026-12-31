/**
 * @file 受付係の見た目（仕様書 第56.10節・第56.24節・第56.26節・第56.31.2節）。3D の人物と、写真のような人物と、会社が用意した絵。
 *
 * - 用意した人物は、どれも実在しない。材料は `/receptionists/<id>/` に置く
 * - 3D の人物は、描く部品（three.js）を後から読み込み、口の形の重みをなめらかに寄せる（`receptionist-vrm.ts`）。描けない端末では写真の人物に切り替える
 * - 写真の人物は、13 枚の JPEG（`RECEPTIONIST_FRAMES`）を重ねて差し替える。絵は 0.07 秒で溶け合わせて替える
 * - 会社の絵は 1 枚で、口も瞬きも動かさない。話している間は枠に色の輪を出す
 * - 口の動きは、端末で受付係の声の大きさと帯ごとの強さから決める（`receptionist-voice.ts`）
 */

import { useEffect, useRef, useState } from 'react';
import { RECEPTIONIST_FALLBACK, RECEPTIONIST_FRAMES, receptionistOf, type ReceptionDrawingIssue, type ReceptionistMouth } from '@m2office/shared';
import { SAMPLE_MS, mouthShape, voiceReader } from './receptionist-voice.js';
import type { VrmReceptionist } from './receptionist-vrm.js';

/** 声が途切れてから、待つ間のほほえんだ口に戻すまで（ミリ秒）。それまでは話す間の閉じた口にする */
const PAUSE_MS = 300;
/** 3D を描けなかった後、もう一度試すまで（ミリ秒）。一時の不調から、開いたままの端末が自分で戻れるように。遅い端末は、試すと重くなるので間を空ける */
const RETRY_MS: Record<ReceptionDrawingIssue, number> = { webgl: 5 * 60_000, model: 5 * 60_000, slow: 60 * 60_000 };

/**
 * 受付係の声から口の形を決め続ける。
 *
 * @param analyser 受付係の声をつないだ分析の口（無ければ閉じたまま）
 * @returns いまの口の形
 *
 * @remarks 1 秒に 25 回見る。小さな音なら、話す間は閉じた口、0.3 秒途切れたらほほえんだ口にする。
 * 同じ形を 2 回続けて見てから変える（ちらつかせない）
 */
export function useLipSync(analyser: AnalyserNode | null): ReceptionistMouth {
  const [mouth, setMouth] = useState<ReceptionistMouth>('closed');
  useEffect(() => {
    if (!analyser) return;
    const read = voiceReader(analyser);
    let last: ReceptionistMouth = 'closed';
    let shown: ReceptionistMouth = 'closed';
    let voicedAt = 0;
    const timer = window.setInterval(() => {
      const z = read();
      const now = Date.now();
      let next: ReceptionistMouth;
      if (z) {
        voicedAt = now;
        next = mouthShape(z);
      } else {
        next = now - voicedAt < PAUSE_MS ? 'm' : 'closed';
      }
      if (next === last && next !== shown) { shown = next; setMouth(next); }
      last = next;
    }, SAMPLE_MS);
    return () => clearInterval(timer);
  }, [analyser]);
  return mouth;
}

/** 待つ間の瞬き（3〜6 秒ごとに 0.15 秒）。 */
function useBlink(): boolean {
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    let t: number | undefined;
    const next = () => {
      t = window.setTimeout(() => {
        setClosed(true);
        t = window.setTimeout(() => { setClosed(false); next(); }, 150);
      }, 3000 + Math.random() * 3000);
    };
    next();
    return () => clearTimeout(t);
  }, []);
  return closed;
}

/**
 * 写真の人物。すべての絵を先に読み込んで重ね、いまの絵だけを浮かせる。
 *
 * @remarks ふだんの絵はいつも下に見せておき、ほかの絵を短く溶け合わせて出し入れする。
 * どの絵も口元か目元のほかはふだんの絵と同じなので、溶け合わせる間に背景や顔が透けない
 */
function Photo({ id, analyser }: { id: string; analyser: AnalyserNode | null }) {
  const blink = useBlink();
  const mouth = useLipSync(analyser);
  const frame = mouth !== 'closed' ? mouth : blink ? 'blink' : 'base';
  return (
    <div className="rk-person-photo" role="img" aria-label="受付係">
      {RECEPTIONIST_FRAMES.map((f) => <img key={f} src={`/receptionists/${id}/${f}.jpg`} alt="" className={f === 'base' ? 'is-base' : f === frame ? 'on' : ''} />)}
    </div>
  );
}

/** 会社が用意した絵。口は動かさないので、話していることを枠の色の輪で伝える（第56.31.2節）。 */
function Still({ src, analyser, onBroken }: { src: string; analyser: AnalyserNode | null; onBroken: () => void }) {
  const talking = useLipSync(analyser) !== 'closed';
  return <div className={`rk-person is-still${talking ? ' is-talking' : ''}`}><img src={src} alt="受付係" onError={onBroken} /></div>;
}

/**
 * 3D の人物。モデルを読み終えるまでは、同じ構図の静止画を出しておく。
 *
 * @param active お客様に応じている間（始まったときにお辞儀をし、その間は少しほほえむ）
 * @param onIssue 描けないとき（写真の人物に切り替える）。描けたら `null`
 */
function Vrm({ id, analyser, active, onIssue }: { id: string; analyser: AnalyserNode | null; active: boolean; onIssue: (issue: ReceptionDrawingIssue | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [person, setPerson] = useState<VrmReceptionist | null>(null);
  const report = useRef(onIssue);
  report.current = onIssue;
  useEffect(() => {
    const stop = new AbortController();
    let made: VrmReceptionist | null = null;
    void (async () => {
      const { mountVrm, DrawingError } = await import('./receptionist-vrm.js');
      try {
        made = await mountVrm(host.current!, `/receptionists/${id}/model.vrm`, { signal: stop.signal, onIssue: (x) => report.current(x) });
        if (stop.signal.aborted) { made.dispose(); return; }
        setPerson(made);
        report.current(null);
      } catch (err) {
        if (!stop.signal.aborted) report.current(err instanceof DrawingError ? err.issue : 'model');
      }
    })().catch(() => { if (!stop.signal.aborted) report.current('model'); });
    return () => { stop.abort(); made?.dispose(); setPerson(null); };
  }, [id]);
  useEffect(() => { person?.listen(analyser); }, [person, analyser]);
  useEffect(() => { person?.attend(active); }, [person, active]);
  return (
    <div className="rk-person-3d" ref={host} role="img" aria-label="受付係">
      {!person && <img src={`/receptionists/${id}/poster.jpg`} alt="" />}
    </div>
  );
}

/**
 * 受付係（瞬き・口の形。3D の人物は呼吸とお辞儀も）。
 *
 * @param persona 人物（`RECEPTIONIST_PRESETS` か `RECEPTIONIST_IMAGE` の ID。知らない ID は既定の人物）
 * @param image 会社の絵の URL（会社の絵のときだけ）。読んでいる間は `undefined`、読めなければ `null`（写真の人物を出す）
 * @param analyser 受付係の声の分析の口（話していなければ null）
 * @param active お客様に応じている間
 * @param onIssue 3D を描けず、写真の人物に切り替えたとき。描けたら `null`
 */
export function Receptionist({ persona, image, analyser, active = false, onIssue }: { persona: string; image?: string | null | undefined; analyser: AnalyserNode | null; active?: boolean; onIssue?: (issue: ReceptionDrawingIssue | null) => void }) {
  const p = receptionistOf(persona);
  const [broken, setBroken] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; issue: ReceptionDrawingIssue } | null>(null);
  useEffect(() => {
    if (!failed) return;
    const timer = window.setTimeout(() => setFailed(null), RETRY_MS[failed.issue]);
    return () => clearTimeout(timer);
  }, [failed]);
  if (p.kind === 'vrm' && failed?.id !== p.id) {
    return <div className="rk-person is-3d"><Vrm id={p.id} analyser={analyser} active={active} onIssue={(x) => { if (x) setFailed({ id: p.id, issue: x }); onIssue?.(x); }} /></div>;
  }
  if (p.kind === 'still') {
    // 読み終えるまでは枠だけを出す（別の人物を一瞬見せない）
    if (image === undefined) return <div className="rk-person is-still" />;
    if (image && broken !== image) return <Still src={image} analyser={analyser} onBroken={() => setBroken(image)} />;
  }
  return <div className="rk-person"><Photo id={p.kind === 'photo' ? p.id : RECEPTIONIST_FALLBACK} analyser={analyser} /></div>;
}

/** 設定の画面の見本（口は閉じ、写真の人物は瞬きだけ。3D の人物は、重いモデルを読まずに静止画を出す）。会社の絵は `image` の URL を出す。 */
export function ReceptionistSample({ persona, image }: { persona: string; image?: string }) {
  const p = receptionistOf(persona);
  if (image) return <div className="rk-person is-small is-still"><img src={image} alt="" /></div>;
  return (
    <div className="rk-person is-small">
      {p.kind === 'vrm' ? <div className="rk-person-3d"><img src={`/receptionists/${p.id}/poster.jpg`} alt="" /></div> : <Photo id={p.id} analyser={null} />}
    </div>
  );
}
