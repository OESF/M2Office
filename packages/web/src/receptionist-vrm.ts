/**
 * @file 3D の受付係（VRM 1.0）を端末で描く（仕様書 第56.26節、ADR-0171）。3D の人物を選んだ端末だけが、後から読み込む。
 *
 * - 口は、声の手がかりから出した 5 つの形の重みに、1 コマごとになめらかに寄せる（`receptionist-voice.ts`）
 * - 待つ間は瞬き・呼吸・小さな揺れ。お客様に応じ始めたら、お辞儀をして少しほほえむ。端末が動きを減らす設定なら、瞬きと口だけ
 * - 待つ間は 1 秒に 30 回、話す間とお辞儀の間は 60 回まで描く。画面が隠れている間は、ブラウザが止める
 * - 描く速さが 1 秒に 20 回に届かない端末・描画が失われた端末は、呼ぶ側に知らせる（写真の人物に切り替える）
 * 正面を見るだけで、来訪者の顔は追わない（第56.12節）。
 */

import { AmbientLight, DirectionalLight, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import type { ReceptionDrawingIssue } from '@m2office/shared';
import { SAMPLE_MS, mouthWeights, voiceReader, type VrmVowel } from './receptionist-voice.js';

/** 描けないわけの付いた誤り。 */
export class DrawingError extends Error {
  constructor(readonly issue: ReceptionDrawingIssue) { super(issue); }
}

/** 動いている 3D の受付係。 */
export interface VrmReceptionist {
  /** 口を合わせる声を替える（話していなければ `null`） */
  listen(analyser: AnalyserNode | null): void;
  /** お客様に応じているか。始まったときにお辞儀をする */
  attend(active: boolean): void;
  dispose(): void;
}

/** 遅い端末とみなす、1 秒に描く回数と、続いた秒数。 */
const SLOW_FPS = 20;
const SLOW_SECONDS = 5;
/** これより長く描かれなければ、画面が隠れていたとみなす（ミリ秒）。遅い端末の数え直しに使う */
const HIDDEN_MS = 5000;
/** 待つ間に描く間隔（ミリ秒。1 秒に 30 回。画面の書き換えの揺れの分だけ短くする） */
const IDLE_FRAME_MS = 1000 / 30 - 4;
/** お辞儀の長さ（秒。下げる・止める・戻す） */
const BOW = { down: 0.8, hold: 0.3, up: 1.1 };

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const ease = (x: number) => { const c = clamp(x); return c * c * (3 - 2 * c); };

/**
 * モデルを読み、`host` の中に描き始める。
 *
 * @param host 描く場所（大きさに合わせる）
 * @param url モデルのアドレス
 * @param options `signal` は途中でやめる合図、`onIssue` は描き始めた後に描けなくなったときの知らせ（1 度だけ）
 * @throws {DrawingError} 3D の描画が使えない・モデルを読めない
 */
export async function mountVrm(host: HTMLElement, url: string, options: { signal: AbortSignal; onIssue: (issue: ReceptionDrawingIssue) => void }): Promise<VrmReceptionist> {
  let renderer: WebGLRenderer;
  try { renderer = new WebGLRenderer({ antialias: true, alpha: true }); } catch { throw new DrawingError('webgl'); }
  const free = () => { renderer.domElement.remove(); renderer.dispose(); renderer.forceContextLoss(); };

  let vrm: VRM;
  try {
    const res = await fetch(url, { signal: options.signal });
    if (!res.ok) throw new Error(String(res.status));
    const loader = new GLTFLoader();
    loader.register((p) => new VRMLoaderPlugin(p));
    vrm = (await loader.parseAsync(await res.arrayBuffer(), '')).userData['vrm'] as VRM;
    if (!vrm?.expressionManager) throw new Error('表情が無い');
  } catch {
    free();
    throw new DrawingError('model');
  }

  const scene = new Scene();
  const sun = new DirectionalLight(0xffffff, Math.PI * 0.85);
  sun.position.set(0.6, 1.2, 2);
  scene.add(sun, new AmbientLight(0xffffff, 0.5), vrm.scene);
  VRMUtils.removeUnnecessaryVertices(vrm.scene);
  VRMUtils.combineSkeletons(vrm.scene);
  vrm.scene.traverse((o) => { o.frustumCulled = false; });
  const body = vrm.humanoid;
  const face = vrm.expressionManager;
  const turn = (n: Parameters<typeof body.getNormalizedBoneNode>[0], x: number, y = 0, z = 0) => body.getNormalizedBoneNode(n)?.rotation.set(x, y, z);
  // 両手を横に広げた形から、腕を下ろす
  for (const [side, s] of [['left', 1], ['right', -1]] as const) { turn(`${side}UpperArm`, 0, 0, -1.28 * s); turn(`${side}LowerArm`, 0, 0, -0.08 * s); }
  body.update();
  vrm.scene.updateMatrixWorld(true);

  // 胸から上を正面から写す（写真の人物と顔の大きさをそろえる）
  const head = body.getNormalizedBoneNode('head')?.getWorldPosition(new Vector3()) ?? new Vector3(0, 1.4, 0);
  const camera = new PerspectiveCamera(22, 5 / 6, 0.1, 10);
  camera.position.set(0, head.y + 0.03, 1.18);
  camera.lookAt(0, head.y + 0.01, 0);
  if (vrm.lookAt) vrm.lookAt.target = camera;
  // 受付らしく、髪の揺れを落ち着かせる
  vrm.springBoneManager?.joints.forEach((j) => { j.settings.dragForce = Math.max(j.settings.dragForce, 0.75); j.settings.stiffness *= 1.4; });
  vrm.springBoneManager?.reset();

  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const watch = new ResizeObserver(resize);
  watch.observe(host);
  resize();

  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const now: Record<VrmVowel, number> = mouthWeights(null);
  let target = mouthWeights(null);
  let read: ReturnType<typeof voiceReader> | null = null;
  const sampler = window.setInterval(() => { target = mouthWeights(read?.() ?? null); }, SAMPLE_MS);

  let attending = false;
  let smile = 0;
  let bowAt = -Infinity;
  let last = performance.now();
  let blinkAt = last + 2500;
  let raf = 0;
  let ended = false;
  const slow = { since: last + 2000, frames: 0, seconds: 0 };

  const end = () => {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(raf);
    clearInterval(sampler);
    watch.disconnect();
    renderer.domElement.removeEventListener('webglcontextlost', lost);
    VRMUtils.deepDispose(vrm.scene);
    free();
  };
  const giveUp = (issue: ReceptionDrawingIssue) => { if (!ended) { end(); options.onIssue(issue); } };
  const lost = () => giveUp('webgl');
  renderer.domElement.addEventListener('webglcontextlost', lost);

  /** 体の向き（お辞儀・呼吸・揺れ・話す間の小さなうなずき）。 */
  const pose = (t: number, talking: number) => {
    const s = t / 1000;
    const q = (t - bowAt) / 1000;
    const bow = ease(q / BOW.down) * (1 - ease((q - BOW.down - BOW.hold) / BOW.up));
    const breath = Math.sin(s * 1.5) * 0.012;
    const sway = Math.sin(s * 0.55) * 0.02;
    const nod = talking * 0.03 * Math.sin(s * 3.1);
    turn('spine', bow * 0.16, 0, sway * 0.3);
    turn('chest', bow * 0.12 + breath);
    turn('neck', bow * 0.12 - breath + nod, sway * 0.6);
    turn('head', bow * 0.12 + nod, sway, sway * 0.5);
    turn('leftShoulder', 0, 0, breath * 0.8);
    turn('rightShoulder', 0, 0, breath * -0.8);
  };

  const frame = (t: number) => {
    raf = requestAnimationFrame(frame);
    // 遅い端末か: 画面の書き換えの回数を 1 秒ごとに数える（隠れていた間は数えない）
    if (t - last > HIDDEN_MS || document.hidden) Object.assign(slow, { since: t, frames: 0, seconds: 0 });
    if (t >= slow.since) {
      slow.frames++;
      if (t - slow.since >= 1000) {
        slow.seconds = (slow.frames * 1000) / (t - slow.since) < SLOW_FPS ? slow.seconds + 1 : 0;
        Object.assign(slow, { since: t, frames: 0 });
        if (slow.seconds >= SLOW_SECONDS) { giveUp('slow'); return; }
      }
    }
    const talking = clamp(now.aa + now.ih + now.ou + now.ee + now.oh);
    const busy = talking > 0.01 || Object.values(target).some((x) => x > 0) || t - bowAt < (BOW.down + BOW.hold + BOW.up) * 1000;
    if (!busy && t - last < IDLE_FRAME_MS) return;

    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    for (const k of Object.keys(now) as VrmVowel[]) {
      now[k] += (target[k] - now[k]) * (1 - Math.exp(-dt / (target[k] > now[k] ? 0.05 : 0.09)));
      face.setValue(k, now[k]);
    }
    smile += ((attending ? 0.35 : 0) - smile) * (1 - Math.exp(-dt / 0.3));
    face.setValue('relaxed', smile * (1 - talking * 0.6));
    if (t > blinkAt + 190) blinkAt = t + 3000 + Math.random() * 3000;
    const b = t - blinkAt;
    face.setValue('blink', (b < 0 ? 0 : b < 70 ? b / 70 : b < 100 ? 1 : clamp(1 - (b - 100) / 90)) * (1 - smile * 0.3));
    // 描く回数が少ない端末でも髪が跳ねないよう、姿勢と髪の揺れを 1/90 秒ずつに分けて進める
    const steps = Math.max(1, Math.ceil(dt * 90));
    for (let i = 1; i <= steps; i++) {
      if (!calm) pose(t - dt * 1000 * (1 - i / steps), talking);
      body.update();
      vrm.scene.updateMatrixWorld(true);
      vrm.springBoneManager?.update(dt / steps);
    }
    vrm.lookAt?.update(dt);
    face.update();
    renderer.render(scene, camera);
  };

  renderer.render(scene, camera);
  host.append(renderer.domElement);
  raf = requestAnimationFrame(frame);
  return {
    listen: (analyser) => { read = analyser ? voiceReader(analyser) : null; },
    attend: (active) => { if (active && !attending) bowAt = performance.now(); attending = active; },
    dispose: end,
  };
}
