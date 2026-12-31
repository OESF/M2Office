/**
 * @file 立体の文字の本格版を、作る人のパソコンで描く（仕様書 第64.7.1節、ADR-0233）。画面から後で読み込む。
 *
 * 字の置き方とカメラは、サーバーの簡略版と同じ計算（`solidFrame`）だけで決める。ここで足すのは、光・映り込み・影・ぶれだけにする。
 * 立体の場面だけを描いて MP4 にし、サーバーに渡す。字幕・ほかの場面・音は、サーバーが組む。
 */

import {
  BufferGeometry, CanvasTexture, CircleGeometry, Color, BoxGeometry, DirectionalLight, DoubleSide, ExtrudeGeometry, Group, HalfFloatType, HemisphereLight, Mesh, MeshBasicMaterial,
  MeshLambertMaterial, MeshPhysicalMaterial, MeshStandardMaterial, NeutralToneMapping, PCFSoftShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, SRGBColorSpace, Scene, ShapePath, SpotLight,
  Vector2, WebGLRenderTarget, WebGLRenderer, type Texture,
} from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { solidFrame, solidSettled, type MediaSolidFinish, type MediaSolidScene, type MediaSolidWork } from '@m2office/shared';
import { encoderConfig } from './media-solid-support.js';
import { writeMp4, type Mp4Sample } from './mp4-writer.js';

/** 1 コマを何回に分けて描いて、動きのぶれを作るか。字が動く間は細かく、そろった後は少なくする。 */
const BLUR = { fast: 9, slow: 2 };
/** シャッターが開いている割合。 */
const SHUTTER = 0.55;
/** 書き出しを待たせてよいコマの数。 */
const QUEUE = 6;

/** 細長い照明を並べた部屋。金属の表面に、筋の光として映る。 */
function room(gl: WebGLRenderer): Texture {
  const s = new Scene();
  s.background = new Color(0x101012);
  const panel = (x: number, y: number, z: number, w: number, h: number, power: number, color = 0xfff3e2) => {
    const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(color).multiplyScalar(power), side: DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  panel(0, 9, 3, 14, 3, 8);
  panel(-10, 3, 5, 2.2, 9, 7);
  panel(10, 2, 4, 2.2, 9, 6, 0xffdfb8);
  panel(-4.5, 2, 11, 0.8, 9, 3);
  panel(3.5, 3, 11, 0.5, 9, 2.4);
  panel(0, 1, 13, 26, 6, 0.75);
  panel(0, -8, 5, 16, 2, 1.4);
  panel(0, 2, -11, 18, 5, 1.5);
  const maker = new PMREMGenerator(gl);
  const map = maker.fromScene(s, 0.015).texture;
  maker.dispose();
  return map;
}

/** 質感ごとの、正面と側面の見え方。 */
function material(finish: MediaSolidFinish, color: Color, envMap: Texture): MeshPhysicalMaterial {
  const base = { color, envMap };
  if (finish === 'metal') return new MeshPhysicalMaterial({ ...base, metalness: 1, roughness: 0.2, clearcoat: 0.6, clearcoatRoughness: 0.1, envMapIntensity: 1.05 });
  if (finish === 'gloss') return new MeshPhysicalMaterial({ ...base, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 0.5 });
  return new MeshPhysicalMaterial({ ...base, roughness: 0.85, envMapIntensity: 0.35 });
}

/**
 * 仕上げの写し方（`NeutralToneMapping`）で暗くなる分を、先に足した色。
 *
 * この写し方は、いちばん暗い成分から少しだけ引く。そのままでは濃い地の色が沈み、サーバーの場面と色が合わない。
 */
function lifted(hex: string): Color {
  const c = new Color(hex);
  const low = Math.min(c.r, c.g, c.b);
  const more = low < 0.04 ? Math.sqrt(low / 6.25) - low : 0.04;
  return c.setRGB(c.r + more, c.g + more, c.b + more);
}

/** 地の色（サーバーの場面と同じ、真ん中が明るい円の濃淡）。 */
function ground(glow: string, bg: string, w: number, h: number): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = Math.round(w / 2);
  c.height = Math.round(h / 2);
  const x = c.getContext('2d')!;
  x.scale(c.width, c.height);
  const g = x.createRadialGradient(0.5, 0.46, 0, 0.5, 0.46, 0.72);
  g.addColorStop(0, lifted(glow).getStyle());
  g.addColorStop(1, lifted(bg).getStyle());
  x.fillStyle = g;
  x.fillRect(0, 0, 1, 1);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** 1 場面を描くもの。 */
class SolidStage {
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(40, 1, 0.1, 200);
  /** 近づいた字だけが強く光らないよう、距離で弱まらない光にする */
  private readonly key = new SpotLight(0xfffaf4, 3.3, 0, 0.95, 0.8, 0);
  private readonly world = new Group();
  private readonly mirror = new Group();
  private readonly floor: Mesh<CircleGeometry, MeshLambertMaterial>;
  private readonly shapes = new Map<string, BufferGeometry>();
  private readonly pool: Mesh[] = [];
  private readonly mirrored: Mesh[] = [];
  private readonly bits: Mesh<BoxGeometry, MeshStandardMaterial>[] = [];
  private readonly looks: { plain: MeshPhysicalMaterial[]; strong: MeshPhysicalMaterial[] };
  /** 床に映る字の色。光の向きが逆になるので、照らさずに色だけで描く */
  private readonly dim: { plain: MeshBasicMaterial[]; strong: MeshBasicMaterial[] };
  private readonly bitGeometry = new BoxGeometry(1, 0.62, 0.06);
  private readonly composer: EffectComposer;
  private readonly backdrop: CanvasTexture;

  constructor(private readonly gl: WebGLRenderer, private readonly env: Texture, private readonly work: MediaSolidWork, private readonly s: MediaSolidScene) {
    const { scene } = this;
    const { width: w, height: h } = work;
    const c = s.colors;
    this.backdrop = ground(c.glow, c.bg, w, h);
    scene.background = this.backdrop;
    this.key.position.set(-5, 9, 11);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.radius = 6;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.03;
    const rim = new DirectionalLight(0xffffff, 1.4);
    rim.position.set(6, 4, -7);
    scene.add(this.key, this.key.target, rim, new HemisphereLight(0xffffff, new Color(c.bg), 1.1), this.world, this.mirror);
    const pair = (hex: string) => {
      const face = new Color(hex);
      // 側面は、地の色に少し寄せて暗くする。正面の字の形が読みやすい
      return [material(s.finish, face, env), material(s.finish, face.clone().lerp(new Color(c.bg), 0.45).multiplyScalar(0.75), env)];
    };
    this.looks = { plain: pair(c.ink), strong: pair(c.strong) };
    const flat = (hex: string) => [0.55, 0.3].map((k) => new MeshBasicMaterial({ color: new Color(hex).lerp(new Color(c.bg), 1 - k) }));
    this.dim = { plain: flat(c.ink), strong: flat(c.strong) };
    this.floor = new Mesh(new CircleGeometry(26, 64), new MeshLambertMaterial({ color: lifted(c.bg), transparent: true, opacity: 0.86 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    scene.add(this.floor);
    const target = new WebGLRenderTarget(w, h, { type: HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(gl, target);
    this.composer.addPass(new RenderPass(scene, this.camera));
    this.composer.addPass(new UnrealBloomPass(new Vector2(w / 2, h / 2), 0.16, 0.5, 1.5));
    this.composer.addPass(new OutputPass());
  }

  private shape(ch: string, size: number, depth: number): BufferGeometry {
    const id = `${ch}|${size.toFixed(4)}|${depth.toFixed(4)}`;
    const known = this.shapes.get(id);
    if (known) return known;
    const path = new ShapePath();
    for (const contour of this.work.glyphs[ch]?.outline ?? []) contour.forEach(([x, y], i) => { if (i) path.lineTo(x * size, y * size); else path.moveTo(x * size, y * size); });
    const b = size * 0.02;
    const g = new ExtrudeGeometry(path.toShapes(), { depth: depth - b * 2, bevelEnabled: true, bevelThickness: b, bevelSize: b * 0.8, bevelOffset: -b * 0.5, bevelSegments: 4 });
    g.translate(0, 0, -depth / 2 + b);
    this.shapes.set(id, g);
    return g;
  }

  /** 時刻 `t`（場面の始まりからの秒）を描く。 */
  draw(t: number): void {
    const st = solidFrame(this.s.spec, t, (ch) => this.work.glyphs[ch]?.w ?? 1);
    for (const [group, list, shadow, looks] of [[this.world, this.pool, true, this.looks], [this.mirror, this.mirrored, false, this.dim]] as const) {
      st.glyphs.forEach((o, i) => {
        let m = list[i];
        if (!m) { m = new Mesh(); m.castShadow = shadow; m.receiveShadow = shadow; list.push(m); group.add(m); }
        m.visible = true;
        m.geometry = this.shape(o.ch, o.size, o.depth);
        m.material = o.strong ? looks.strong : looks.plain;
        m.position.fromArray(o.p);
        m.rotation.set(...o.r);
        m.scale.setScalar(o.s);
      });
      list.slice(st.glyphs.length).forEach((m) => { m.visible = false; });
    }
    this.floor.position.y = st.floor;
    this.mirror.scale.y = -1;
    this.mirror.position.y = 2 * st.floor;
    const tones = [this.s.colors.strong, this.s.colors.mark, this.s.colors.ink];
    st.bits.forEach((b, i) => {
      let m = this.bits[i];
      if (!m) { m = new Mesh(this.bitGeometry, new MeshStandardMaterial({ roughness: 0.4, metalness: 0.2 })); this.bits.push(m); this.scene.add(m); }
      m.visible = true;
      m.position.fromArray(b.p);
      m.rotation.set(...b.r);
      m.scale.setScalar(b.s * 1.6);
      m.material.color.set(tones[b.tone]!);
    });
    this.bits.slice(st.bits.length).forEach((m) => { m.visible = false; });
    // 映り込みを少しずつ回して、表面の光が流れるようにする
    for (const m of [...this.looks.plain, ...this.looks.strong]) m.envMapRotation.set(0, Math.sin(t * 0.8) * 0.55, 0);
    this.key.position.x = -6 + t * 2.2;
    const { camera } = this;
    camera.position.fromArray(st.camera.p);
    camera.fov = st.camera.fov;
    camera.aspect = this.work.width / this.work.height;
    camera.up.set(Math.sin(st.camera.roll), Math.cos(st.camera.roll), 0);
    camera.lookAt(...st.camera.look);
    camera.updateProjectionMatrix();
    this.composer.render();
  }

  dispose(): void {
    this.shapes.forEach((g) => g.dispose());
    [...this.looks.plain, ...this.looks.strong, ...this.dim.plain, ...this.dim.strong, this.floor.material].forEach((m) => m.dispose());
    this.bits.forEach((m) => m.material.dispose());
    this.bitGeometry.dispose();
    this.floor.geometry.dispose();
    this.backdrop.dispose();
    this.composer.dispose();
    this.key.dispose();
  }
}

/** ほかの処理に譲る。隠れたタブでも止まらないよう、時計ではなく知らせで続ける。 */
const rest = () => new Promise<void>((done) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); done(); }; c.port2.postMessage(0); });

/**
 * 立体の場面を順に描いて、MP4 にする。
 *
 * @param work 1 つの向きの分
 * @param onScene 1 場面できるたびに呼ぶ（順に待つ）
 * @param onProgress 進み具合（0〜1）
 * @throws 描けない・書き出せないとき。`signal` で止めたときは AbortError
 */
export async function renderSolids(work: MediaSolidWork, onScene: (index: number, mp4: Uint8Array) => Promise<void>, onProgress: (k: number) => void, signal: AbortSignal): Promise<void> {
  const config = await encoderConfig(work.width, work.height, work.fps);
  if (!config) throw new Error('このブラウザーでは映像を書き出せません');
  const canvas = document.createElement('canvas');
  const gl = new WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
  gl.setPixelRatio(1);
  gl.setSize(work.width, work.height, false);
  // 会社の色が変わらない写し方にする（映画の色に寄せる写し方では、黄色が緑がかる）
  gl.toneMapping = NeutralToneMapping;
  gl.shadowMap.enabled = true;
  gl.shadowMap.type = PCFSoftShadowMap;
  const env = room(gl);
  const sheet = document.createElement('canvas');
  sheet.width = work.width;
  sheet.height = work.height;
  const pen = sheet.getContext('2d', { alpha: false })!;
  const total = work.scenes.reduce((n, s) => n + s.frames, 0);
  let done = 0;
  try {
    for (const s of work.scenes) {
      const stage = new SolidStage(gl, env, work, s);
      const settled = solidSettled(s.spec);
      const samples: Mp4Sample[] = [];
      let description: Uint8Array | null = null;
      let failure: Error | null = null;
      let last = -1;
      const encoder = new VideoEncoder({
        output: (chunk, meta) => {
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          // 入れ物は、コマが時刻の順に来る前提で書く
          if (chunk.timestamp <= last) failure ??= new Error('映像のコマの順番が前後しました');
          last = chunk.timestamp;
          const d = meta?.decoderConfig?.description;
          if (d && !description) description = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer) : new Uint8Array((d as ArrayBuffer).slice(0));
          samples.push({ data, key: chunk.type === 'key' });
        },
        error: (e) => { failure = e; },
      });
      try {
        encoder.configure(config);
        for (let n = 0; n < s.frames; n++) {
          signal.throwIfAborted();
          if (failure) throw failure;
          if (gl.getContext().isContextLost()) throw new Error('描画が止まりました');
          const t = n / work.fps;
          const times = t < settled || (s.spec.move === 'fly' && t > s.spec.seconds - 0.7) ? BLUR.fast : BLUR.slow;
          for (let i = 0; i < times; i++) {
            stage.draw(t + ((i / times) * SHUTTER) / work.fps);
            pen.globalAlpha = 1 / (i + 1);
            pen.drawImage(canvas, 0, 0);
          }
          const frame = new VideoFrame(sheet, { timestamp: Math.round((n * 1e6) / work.fps), duration: Math.round(1e6 / work.fps) });
          encoder.encode(frame, { keyFrame: n % 60 === 0 });
          frame.close();
          do await rest(); while (encoder.encodeQueueSize > QUEUE && !failure);
          onProgress(++done / total);
        }
        await encoder.flush();
        if (failure) throw failure;
        if (!description) throw new Error('映像を書き出せませんでした');
      } finally {
        if (encoder.state !== 'closed') encoder.close();
        stage.dispose();
      }
      await onScene(s.index, writeMp4({ width: work.width, height: work.height, fps: work.fps, description, samples }));
    }
  } finally {
    env.dispose();
    gl.dispose();
    gl.forceContextLoss();
  }
}
