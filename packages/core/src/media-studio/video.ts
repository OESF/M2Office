/**
 * @file 動画を作る処理（仕様書 第64.6節・第64.7.1節・第64.9節・第64.13節）。台本を決めて置き、ワーカーが後ろで絵と読み上げを作り、描いて、知らせる。
 *
 * 頼まれたときは台本だけを決めて返し、描くのは待たせない。作り直しでは、変わっていない絵と読み上げを使い回す。
 * 立体の文字の本格版は、作る人のパソコンで描いた映像を受け取り、その場面だけを差し替えて組み直す（ADR-0233）。
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  COLUMN_NARRATION_TTS_MODEL, COLUMN_NARRATION_VOICES, DEFAULT_MEDIA_LOOK, EMPTY_MEDIA_TEXT, MEDIA_BEATS, MEDIA_ENERGIES, MEDIA_FPS, MEDIA_LIMITS, MEDIA_SECONDS, MEDIA_SIDES,
  MEDIA_TRANSITION_SECONDS, mediaWorkPath,
  type ColumnBgmTrack, type MediaScene, type MediaScript, type MediaSeconds, type MediaSide, type MediaSolidWork, type MediaVideo, type MediaWorkDetail,
} from '@m2office/shared';
import { designImageHint, designVoiceLine } from '../design/hints.js';
import type { LlmProvider } from '../llm/provider.js';
import { usdJpy } from '../llm/models.js';
import { speechUsdPerSecond } from '../usage/ai-usage.js';
import { ffmpegInfo, type FfmpegInfo } from '../media/compose.js';
import { synthBeat } from '../media/beats.js';
import { samplesToWav, wavDurationMs } from '../media/wav.js';
import { shrinkPng } from '../print-designs/service.js';
import { readMp4 } from '../signage/mp4.js';
import { tonesOf } from './motion/frame.js';
import { Glyphs } from './motion/glyphs.js';
import { renderMovie, type MovieJob } from './motion/job.js';
import { paletteOf } from './motion/palette.js';
import { solidLines, solidSpec } from './motion/scenes.js';
import { spokenText, voiceStyle } from '../media/narrator.js';
import { effectCues } from './motion/sound.js';
import { mediaTimeline } from './motion/timeline.js';
import { mediaPrompt } from './plan.js';
import { fitScene, planScript, readScene } from './script.js';
import type { MediaStudioService, MediaViewer } from './service.js';
import { mediaId, type MediaFilm, type NewMediaVersion, type StoredMediaVersion, type StoredWork } from './store.js';

/** 会社の曲の置き場（コラムのナレーション付きスライドと同じ曲を使う）。 */
export interface MediaTracks {
  listBgm(tenantId: string): Promise<ColumnBgmTrack[]>;
  getBgm(tenantId: string, id: string): Promise<{ mime: string; data: Uint8Array } | null>;
}

/** 動画に要るもの。どれも、無ければ既定を使う。 */
export interface MediaVideoDeps {
  tracks?: MediaTracks;
  /** ffmpeg を探す（テストで差し替える） */
  ffmpeg?(): Promise<FfmpegInfo | null>;
  /** 描く（テストで差し替える） */
  render?: typeof renderMovie;
  /** 読み上げのモデル（既定は `gemini-3.8-flash-tts`。`MODEL_TTS` で変えられる） */
  ttsModel?: string;
}

/** 動きの強さごとの、読み上げの調子。 */
const VOICE_ENERGY: Record<MediaScript['energy'], string> = {
  calm: '落ち着いて、語りかけるように温かく',
  normal: '親しみをこめて、生き生きと',
  lively: '明るく元気に、テンポよく',
};

/** 受け持っている印を新しくする間隔と、止まったとみなすまでの時間。 */
const BEAT_MS = 30_000;
const STALE_MS = 5 * 60_000;
/** 同じ版を受け持つ回数の上限（作っている途中でワーカーが何度も止まる版を、作り続けない）。 */
const TRIES = 3;
/** 本格版の映像 1 つの大きさの上限。1 場面（長くて 10 秒ほど）を 1 秒 2 MB で描いても、数倍余る。 */
export const MEDIA_CLIP_BYTES = 80 * 1024 * 1024;
const NO_FFMPEG = 'このサーバーでは動画を作れません（ffmpeg が要ります）。画像は作れます';
const SOLID_KEYS = ['glow', 'bg', 'ink', 'strong', 'mark'] as const;

/** 本格版で描くコマの数。場面の切り替えの間も、前の場面の映像を使うので、そのぶんを足す。 */
const clipFrameCount = (seconds: number) => Math.ceil((seconds + MEDIA_TRANSITION_SECONDS) * MEDIA_FPS);

/**
 * 動画の処理。使えるか（入り切りと利用範囲）の確かめは呼ぶ側が行う。
 *
 * @remarks テナント境界: どの操作も会社を指定して、その範囲だけを扱う（不変則 I-2）
 */
export class MediaVideoService {
  private glyphs: Glyphs | null = null;

  constructor(private readonly base: MediaStudioService, private readonly deps: MediaVideoDeps) {}

  private get store() {
    return this.base.deps.store;
  }

  private ffmpeg(): Promise<FfmpegInfo | null> {
    return (this.deps.ffmpeg ?? (() => ffmpegInfo()))();
  }

  /** 動画を作れないときの理由。作れれば `null`。 */
  async unusable(): Promise<string | null> {
    return (await this.ffmpeg()) ? null : NO_FFMPEG;
  }

  /** 会社の曲の一覧。 */
  async tracks(tenantId: string): Promise<{ id: string; name: string }[]> {
    return (await this.deps.tracks?.listBgm(tenantId).catch(() => []) ?? []).map((t) => ({ id: t.id, name: t.name }));
  }

  // ---- 頼む・直す ----------------------------------------------------------------------------

  /**
   * 頼みから台本を決めて置く。描くのはワーカーが後ろで行う。
   *
   * @param input.photoFileIds 本人が上げた写真（6 枚まで）
   * @param input.seconds 長さ（無ければ、頼みの言葉から決める）
   */
  async create(who: MediaViewer, input: { request: string; photoFileIds: unknown[]; side: MediaSide | null; seconds: MediaSeconds | null }): Promise<MediaWorkDetail | { error: string }> {
    const why = await this.unusable();
    if (why) return { error: why };
    const { tenantId } = who;
    const photos: string[] = [];
    for (const id of input.photoFileIds.slice(0, MEDIA_LIMITS.photosMax)) {
      const p = await this.base.takePhoto(who, id);
      if (p && 'error' in p) return p;
      if (p) photos.push(p.part.id);
    }
    const llm = await this.base.deps.llmFor(tenantId);
    const settings = await this.base.deps.repo.getTenantSettings(tenantId);
    const design = await this.base.deps.design?.(tenantId).catch(() => null) ?? null;
    const plan = await planScript(llm, {
      request: input.request, today: this.base.today(), company: settings.company, photos: photos.length, seconds: input.seconds, health: this.base.healthCompany(settings),
      tone: designVoiceLine(design), canSpeak: !!llm.generateSpeech, canDraw: !!llm.generateImage,
    });
    const workId = mediaId('work');
    const v: NewMediaVersion = {
      id: mediaId('version'), workId, text: EMPTY_MEDIA_TEXT, look: DEFAULT_MEDIA_LOOK, color: await this.base.color(tenantId, settings, design, llm, plan.title), art: 'none', style: null,
      sides: [await this.side(tenantId, input.side ?? plan.sides[0] ?? null)], parts: {}, scene: '', instruction: '', costJpy: 0, createdBy: who.userId, notes: plan.notes,
      video: { state: 'waiting', progress: 0, error: null, script: plan.script, starts: [], durations: [], polished: false, sendTo: [] },
      film: { style: plan.style, health: plan.health, photos, clips: [] },
    };
    await this.store.create(tenantId, { id: workId, kind: 'video', title: plan.title, request: input.request, createdBy: who.userId }, v);
    await this.base.audit(who, 'media.create', workId, { kind: 'video', seconds: plan.script.seconds, scenes: plan.script.scenes.length });
    return (await this.base.get(who, workId))!;
  }

  /** 動画の向き。言われた向き → 会社に多いほうの画面 → 横。 */
  private async side(tenantId: string, asked: MediaSide | null): Promise<MediaSide> {
    if (asked) return asked;
    const screens = await this.base.deps.signage?.screens(tenantId).catch(() => []) ?? [];
    const tall = screens.filter((x) => x.orientation === 'portrait').length;
    return tall > screens.length - tall ? 'portrait' : 'landscape';
  }

  /** いまの版から次の版を足す（描くのを待つ形）。 */
  private async next(who: MediaViewer, v: StoredMediaVersion, script: MediaScript, film: MediaFilm, o: { instruction: string; polished: boolean }): Promise<MediaWorkDetail> {
    const { no: _n, createdAt: _c, ...rest } = v;
    const video: MediaVideo = { ...v.video!, state: 'waiting', progress: 0, error: null, script, polished: o.polished, sendTo: [], ...(o.polished ? {} : { starts: [], durations: [] }) };
    await this.base.addVersion(who.tenantId, { ...rest, id: mediaId('version'), video, film, notes: [], instruction: o.instruction, costJpy: 0, createdBy: who.userId }, MEDIA_LIMITS.videoVersionsMax);
    return (await this.base.get(who, v.workId))!;
  }

  /**
   * 台本をその場で直す（画面から。人が決めた字なので、そのまま使う）。新しい版にして、描き直しを待つ。
   *
   * @param patch.scenes 残す場面（`from` がいまの場面の番号。並べた順になる。書かなかった場面は消える）
   * @param patch.track 会社の曲の ID（`null` で、組み込みの曲に戻す）
   */
  async edit(who: MediaViewer, workId: string, patch: Record<string, unknown>): Promise<MediaWorkDetail | { error: string }> {
    const cur = await this.base.current(who.tenantId, workId);
    if (!cur?.v.video || !cur.v.film) return { error: '作ったものが見つかりません' };
    const why = await this.unusable();
    if (why) return { error: why };
    const { script } = cur.v.video;
    const film = cur.v.film;
    let scenes: { scene: MediaScene; from: number }[] = script.scenes.map((scene, from) => ({ scene, from }));
    if (Array.isArray(patch['scenes'])) {
      const seen = new Set<number>();
      scenes = [];
      for (const x of patch['scenes'] as Record<string, unknown>[]) {
        const from = Number(x?.['from']);
        const base = script.scenes[from];
        if (!base || seen.has(from)) return { error: '場面が見つかりません。読み直してから、もう一度直してください' };
        seen.add(from);
        // 画面から直せるのは、字と読み上げの文だけ。型と絵は、いまのまま使う
        const { head, lines, sub, number, unit, narration } = x;
        const asked = readScene(Object.fromEntries(Object.entries({ head, lines, sub, number, unit, narration }).filter(([, y]) => y !== undefined)), base);
        const pictures = film.photos.length || asked.pictures.length;
        const s = fitScene(asked, { health: film.health, pictures: base.kind === 'photos' || base.kind === 'photo' ? Math.max(base.kind === 'photos' ? 2 : 1, pictures) : 0 });
        if (s) scenes.push({ scene: s, from });
      }
      if (!scenes.length) return { error: '字のある場面を 1 つは残してください' };
    }
    const voice = patch['voice'] === undefined ? script.voice : COLUMN_NARRATION_VOICES.find((x) => x.id === patch['voice'])?.id ?? null;
    const beat = patch['beat'] === undefined ? script.beat : typeof patch['beat'] === 'string' && Object.hasOwn(MEDIA_BEATS, patch['beat']) ? patch['beat'] as MediaScript['beat'] : null;
    const track = patch['track'] === undefined ? script.track : (await this.tracks(who.tenantId)).find((t) => t.id === patch['track'])?.id ?? null;
    const energy = typeof patch['energy'] === 'string' && Object.hasOwn(MEDIA_ENERGIES, patch['energy']) ? patch['energy'] as MediaScript['energy'] : script.energy;
    const asked = Number(patch['seconds']);
    const seconds = Object.hasOwn(MEDIA_SECONDS, asked) ? asked as MediaSeconds : script.seconds;
    const next: MediaScript = { ...script, seconds, voice, beat, track, energy, scenes: scenes.map((x) => x.scene) };
    // 作れなかった版は、何も変えなくても作り直せる
    if (cur.v.video.state !== 'failed' && JSON.stringify(next) === JSON.stringify(script)) return (await this.base.get(who, workId))!;
    const detail = await this.next(who, cur.v, next, { ...film, clips: [] }, { instruction: '台本を直した', polished: false });
    await this.base.audit(who, 'media.revise', workId, { script: true });
    return detail;
  }

  // ---- 立体の文字の本格版 --------------------------------------------------------------------

  /** 本格版を描ける版か（できあがっていて、立体の場面がある）。 */
  private async solidVersion(tenantId: string, workId: string, versionId: string): Promise<StoredMediaVersion | null> {
    const v = (await this.store.versions(tenantId, workId)).find((x) => x.id === versionId);
    return v?.video?.state === 'ready' && v.video.script.scenes.some((s) => s.solid) ? v : null;
  }

  /** 本格版を描くのに要るもの（動き・色・字の輪郭）。無ければ `null`。 */
  async solids(who: MediaViewer, workId: string, versionId: string): Promise<MediaSolidWork | null> {
    const v = await this.solidVersion(who.tenantId, workId, versionId);
    if (!v?.video) return null;
    const { script, durations } = v.video;
    const { w: W, h: H } = MEDIA_SIDES[v.sides[0]!];
    const g = this.glyphs ??= new Glyphs();
    const palette = paletteOf(v.color, (await this.accent(who.tenantId)));
    const tones = tonesOf(script.scenes);
    const out: MediaSolidWork = { width: W, height: H, fps: MEDIA_FPS, scenes: [], glyphs: {} };
    script.scenes.forEach((s, index) => {
      if (!s.solid) return;
      const spec = solidSpec(s, { W, H }, script.energy, durations[index]!, solidLines(g, s, { W, H }));
      const c = palette[tones[index]!];
      out.scenes.push({ index, spec, finish: s.solid.finish, frames: clipFrameCount(durations[index]!), colors: Object.fromEntries(SOLID_KEYS.map((k) => [k, c[k]])) as MediaSolidWork['scenes'][number]['colors'] });
      for (const ch of spec.lines.flatMap((l) => [...l.text])) out.glyphs[ch] ??= { w: g.width(ch), outline: g.outline(ch, 8) };
    });
    return out;
  }

  /**
   * 作る人のパソコンで描いた、1 場面ぶんの映像を預かる。中身を信じず、形・大きさ・コマの数を確かめる（第64.7.1節）。
   *
   * @param index 台本の何番目の場面か
   * @returns 預かった部品の ID。{@link polish} に渡す
   */
  async takeClip(who: MediaViewer, workId: string, versionId: string, index: number, bytes: Uint8Array): Promise<{ partId: string } | { error: string }> {
    const v = await this.solidVersion(who.tenantId, workId, versionId);
    if (!v?.video?.script.scenes[index]?.solid) return { error: '立体の文字の場面が見つかりません' };
    if (bytes.length > MEDIA_CLIP_BYTES) return { error: '映像が大きすぎます' };
    const info = await readMp4(async (o, l) => bytes.subarray(o, o + l), bytes.length);
    if (!info.ok) return { error: info.reason };
    const { w, h } = MEDIA_SIDES[v.sides[0]!];
    const frames = clipFrameCount(v.video.durations[index]!);
    if (info.width !== w || info.height !== h) return { error: `映像の大きさが違います（${info.width}×${info.height}）` };
    if (info.frames !== frames || Math.abs(info.durationMs - (frames / MEDIA_FPS) * 1000) > 100) return { error: '映像の長さが、場面と合いません' };
    const part = { id: mediaId('part'), kind: 'clip' as const, promptKey: `${versionId}:${index}`, mime: 'video/mp4', ok: true };
    await this.base.putPart(who.tenantId, part, bytes);
    return { partId: part.id };
  }

  /**
   * 預かった映像で、立体の場面を差し替えた版を作る。元の簡略版は、前の版として残る。
   *
   * @param clips 場面の番号ごとの部品の ID（{@link takeClip} が返したもの）
   */
  async polish(who: MediaViewer, workId: string, versionId: string, clips: Record<string, unknown>): Promise<MediaWorkDetail | { error: string }> {
    const v = await this.solidVersion(who.tenantId, workId, versionId);
    if (!v?.video || !v.film) return { error: '立体の文字の場面が見つかりません' };
    const out = v.video.script.scenes.map(() => '');
    for (const [i, s] of v.video.script.scenes.entries()) {
      if (!s.solid) continue;
      const id = clips[String(i)];
      const part = typeof id === 'string' ? await this.store.getPart(who.tenantId, id) : null;
      // ほかの版のために描いた映像は、長さも字も違うので使わない
      if (part?.kind !== 'clip' || part.promptKey !== `${versionId}:${i}`) return { error: '描いた映像が足りません。もう一度仕上げてください' };
      out[i] = part.id;
    }
    const detail = await this.next(who, v, v.video.script, { ...v.film, clips: out }, { instruction: '本格的に仕上げた', polished: true });
    await this.base.audit(who, 'media.revise', workId, { polished: true });
    return detail;
  }

  // ---- 後ろで作る ----------------------------------------------------------------------------

  /** 差し色（会社の見た目が無ければ `null`）。 */
  private async accent(tenantId: string): Promise<string | null> {
    return (await this.base.deps.design?.(tenantId).catch(() => null))?.colors.accent ?? null;
  }

  /**
   * 待っている動画を作る（ワーカーから）。1 本ずつ作り、待ちが無くなるまで続ける。
   *
   * @returns 作り終えた数（作れなかったものを含む）
   */
  async run(): Promise<number> {
    let n = 0;
    for (const tenantId of await this.base.deps.repo.listTenantIds()) {
      for (;;) {
        const got = await this.store.claimVideo(tenantId, new Date(this.base.now().getTime() - STALE_MS).toISOString());
        if (!got) break;
        n++;
        const { version: v } = got;
        const alive = setInterval(() => { void this.store.setVideo(tenantId, v.id, {}).catch(() => undefined); }, BEAT_MS);
        try {
          if (got.tries > TRIES) throw new Error('作っている途中で、何度も止まりました');
          await this.build(tenantId, v);
        } catch (err) {
          const reason = (err instanceof Error ? err.message : '動画を作れませんでした').slice(0, 300);
          this.base.log.warn('動画を作れませんでした', { tenantId, versionId: v.id, error: reason });
          const work = await this.store.get(tenantId, v.workId);
          if (await this.store.setVideo(tenantId, v.id, { video: { state: 'failed', error: reason } }) && work) await this.tell(tenantId, v.createdBy, work, `「${work.title}」の動画を作れませんでした`, reason);
        } finally {
          clearInterval(alive);
        }
      }
    }
    return n;
  }

  /** 読み上げを作る。同じ声・同じ文なら、前に作ったものを使う。作れなければ `null`。 */
  private async speak(tenantId: string, llm: LlmProvider, voiceId: string, given: string, style: string): Promise<{ wav: Uint8Array; costJpy: number } | null> {
    const voice = COLUMN_NARRATION_VOICES.find((x) => x.id === voiceId)?.voice;
    const text = spokenText(given);
    if (!voice || !text) return null;
    const model = this.deps.ttsModel ?? COLUMN_NARRATION_TTS_MODEL;
    const promptKey = createHash('sha256').update(JSON.stringify([model, voice, style, text])).digest('hex').slice(0, 40);
    const same = await this.store.findPart(tenantId, promptKey, 'speech');
    const old = same ? await this.base.partBytes(tenantId, same.id) : null;
    if (old) return { wav: old.bytes, costJpy: 0 };
    const r = await llm.generateSpeech?.({ model, text, voice, style }).catch((err: unknown) => {
      this.base.log.warn('動画の読み上げを作れませんでした', { error: err instanceof Error ? err.message : String(err) });
      return null;
    });
    if (!r || r.durationMs <= 0) return null;
    await this.base.putPart(tenantId, { id: mediaId('part'), kind: 'speech', promptKey, mime: 'audio/wav', ok: true }, r.wav);
    return { wav: r.wav, costJpy: (r.durationMs / 1000) * speechUsdPerSecond(model) * usdJpy() };
  }

  /** 1 本作る。 */
  private async build(tenantId: string, v: StoredMediaVersion): Promise<void> {
    const work = await this.store.get(tenantId, v.workId);
    const film = v.film;
    if (!work || !v.video || !film) return;
    const ff = await this.ffmpeg();
    if (!ff) throw new Error(NO_FFMPEG);
    const side = v.sides[0]!;
    const { w, h } = MEDIA_SIDES[side];
    const llm = await this.base.deps.llmFor(tenantId);
    const settings = await this.base.deps.repo.getTenantSettings(tenantId);
    const design = await this.base.deps.design?.(tenantId).catch(() => null) ?? null;
    const notes = [...v.notes];
    let costJpy = 0;
    // 進み具合の割り振り: 読み上げと絵で 2 割、描くのに 8 割
    let shown = 0;
    let at = 0;
    const progress = (k: number) => {
      if (k <= shown || Date.now() - at < 1500) return;
      shown = k;
      at = Date.now();
      void this.store.setVideo(tenantId, v.id, { video: { progress: Math.min(0.99, Math.round(k * 100) / 100) } }).catch(() => undefined);
    };

    let script = v.video.script;
    const speech: (Uint8Array | null)[] = [];
    let silent = 0;
    for (const s of script.scenes) {
      const r = script.voice && s.narration ? await this.speak(tenantId, llm, script.voice, s.narration, voiceStyle('日本語のテレビ CM のプロのナレーター', VOICE_ENERGY[script.energy], s.delivery)) : null;
      if (script.voice && s.narration && !r) silent++;
      costJpy += r?.costJpy ?? 0;
      speech.push(r?.wav ?? null);
      progress((speech.length / script.scenes.length) * 0.1);
    }
    if (silent) notes.push(`読み上げを作れなかった場面が ${silent} つあります`);

    // 絵と写真。用意できなかった場面は、動く字だけの場面に替える
    const pictures: Uint8Array[][] = [];
    const photos = (await Promise.all(film.photos.map((id) => this.base.partBytes(tenantId, id)))).filter((x) => x !== null).map((x) => x.bytes);
    if (film.photos.length && photos.length < film.photos.length) notes.push(`元の写真は、${MEDIA_LIMITS.partDays} 日使わなかったため片付けました`);
    let used = 0;
    let drew = 0;
    let undrawn = '';
    for (const s of script.scenes) {
      const own: Uint8Array[] = [];
      if (s.kind === 'photo' || s.kind === 'photos') {
        if (film.photos.length) {
          for (let i = 0; i < (s.kind === 'photos' ? Math.min(4, photos.length) : 1) && photos.length; i++) own.push(photos[used++ % photos.length]!);
        } else {
          for (const scene of s.pictures) {
            const r = await this.base.draw(tenantId, llm, {
              prompt: mediaPrompt({ scene, style: film.style, shape: side, place: 'bottom', text: !!s.head, health: film.health, look: designImageHint(design) }),
              shape: side, health: film.health, limit: settings.mediaStudio.monthlyImages, fresh: false,
            });
            costJpy += r.costJpy;
            const got = r.part ? await this.base.partBytes(tenantId, r.part.id) : null;
            if (got) { own.push(got.bytes); drew++; } else undrawn = r.reason || '絵を描けなかった';
          }
        }
      }
      pictures.push(own);
      progress(0.1 + (pictures.length / script.scenes.length) * 0.1);
    }
    if (undrawn) notes.push(`${undrawn}ため、動く字だけの場面があります`);
    const fitted = script.scenes.map((s, i) => fitScene(s, { health: film.health, pictures: pictures[i]!.length }));

    // 場面の時間を決め、長さに入らない場面を外す
    const live = fitted.flatMap((s, i) => (s ? [i] : []));
    const { timeline, kept, dropped } = mediaTimeline({ seconds: script.seconds, beat: script.track ? null : script.beat, scenes: live.map((i) => fitted[i]!) }, live.map((i) => (speech[i] ? wavDurationMs(speech[i]) : 0)));
    const order = kept.map((k) => live[k]!);
    if (dropped.length) notes.push(`${script.seconds} 秒に入りきらなかった場面を ${dropped.length} つ外しました`);
    script = { ...script, scenes: order.map((i) => fitted[i]!) };
    // 本格版の映像は、描いたときと時間が同じ場面にだけ使う
    const clips = await Promise.all(order.map(async (i, k) => {
      const id = film.clips[i];
      if (!id || Math.abs((v.video!.durations[i] ?? 0) - timeline.durations[k]!) > 1 / MEDIA_FPS) return null;
      return (await this.base.partBytes(tenantId, id))?.bytes ?? null;
    }));
    const polished = v.video.polished && script.scenes.every((s, k) => !s.solid || clips[k]);
    if (v.video.polished && !polished) notes.push('場面の時間が変わったため、立体の文字の一部は簡略版のままです');

    const track = script.track ? await this.deps.tracks?.getBgm(tenantId, script.track).catch(() => null) ?? null : null;
    if (script.track && !track) notes.push('選んだ会社の曲が見つからないため、曲を付けていません');
    const cues = script.beat ? effectCues(script, timeline) : [];
    const music: MovieJob['music'] = track ? { data: track.data, format: track.mime === 'audio/wav' ? 'wav' : 'mp3', loop: true }
      : script.beat && !script.track ? { data: samplesToWav(synthBeat(script.beat, timeline.total, cues)), format: 'wav', loop: false } : null;
    const made = await (this.deps.render ?? renderMovie)({
      size: { w, h }, script, timeline, primary: v.color, accent: design?.colors.accent ?? null, logo: (await this.base.logo(tenantId, settings.company.logoFileId))?.bytes ?? null,
      pictures: order.map((i) => pictures[i]!), speech: order.map((i) => speech[i]!), music, clips, mark: drew > 0 && film.style === 'real',
    }, ff, (k) => progress(0.2 + k * 0.8));

    await this.base.putFile(tenantId, v.id, side, made.mp4, shrinkPng(made.poster, w > h ? 960 : 540));
    const there = await this.store.setVideo(tenantId, v.id, {
      video: { state: 'ready', progress: 1, error: null, script, starts: timeline.starts, durations: timeline.durations, polished },
      film: { ...film, clips: polished ? order.map((i) => film.clips[i] ?? '') : [] }, notes: [...new Set(notes)], costJpy, art: drew ? 'ai' : photos.length && used ? 'photo' : 'none',
    });
    // 作っている間に削除されたら、置いたファイルも残さない
    if (!there) { await this.base.removeFiles(tenantId, v.id); return; }
    await this.finish(tenantId, v, work);
  }

  /** できあがりを知らせる。サイネージに送るよう頼まれていれば、先に送る。 */
  private async finish(tenantId: string, v: StoredMediaVersion, work: StoredWork): Promise<void> {
    // 作っている間に「入口に流して」と頼まれていることがあるので、いまの版を読み直す
    const now = (await this.store.versionsById(tenantId, [v.id]))[0];
    const lines: string[] = [];
    if (now?.video?.sendTo.length) {
      const who = { tenantId, userId: v.createdBy };
      const r = (await this.store.get(tenantId, v.workId))?.currentVersionId === v.id ? await this.base.send(who, v.workId, { screenIds: now.video.sendTo, replace: true }) : { error: '新しい版ができたため、送りませんでした' };
      lines.push(...('error' in r ? [`サイネージに送れませんでした（${r.error}）`] : [r.screens.length ? `${r.screens.join('・')} に送りました` : '', ...r.problems]));
    }
    await this.tell(tenantId, v.createdBy, work, `「${work.title}」の動画ができました`, [...lines, ...now?.notes ?? []].filter(Boolean).join('。'));
  }

  private async tell(tenantId: string, userId: string, work: StoredWork, title: string, body: string): Promise<void> {
    const prefs = await this.base.deps.repo.getUserSettings(tenantId, userId).catch(() => null);
    if (prefs?.notifications.kinds.media === false) return;
    await this.base.deps.repo.createNotification({
      id: randomUUID(), tenantId, userId, kind: 'media', title: title.slice(0, 100), body: `${body ? `${body.slice(0, 400)} ` : ''}[開く](${mediaWorkPath(work.id)})`, runId: null, readAt: null, createdAt: new Date().toISOString(),
    }).catch(() => undefined);
  }
}
