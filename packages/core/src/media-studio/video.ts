/**
 * @file 動画を作る処理（仕様書 第64.6節・第64.7.1節・第64.9節・第64.13節）。台本を決めて置き、ワーカーが後ろで絵と読み上げを作り、描いて、知らせる。
 *
 * 頼まれたときは台本だけを決めて返し、描くのは待たせない。作り直しでは、変わっていない絵と読み上げを使い回す。
 * 立体の文字の本格版は、作る人のパソコンで描いた映像を受け取り、その場面だけを差し替えて組み直す（ADR-0233）。
 * 縦と横の両方を作るときは、場面の時間・絵・AI の動画・読み上げを共通にして、組み方だけを変えて 2 回描く。
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  COLUMN_NARRATION_TTS_MODEL, COLUMN_NARRATION_VOICES, DEFAULT_MEDIA_LOOK, EMPTY_MEDIA_TEXT, MEDIA_BEATS, MEDIA_ENERGIES, MEDIA_FPS, MEDIA_LIMITS, MEDIA_MOVIE, MEDIA_SECONDS, MEDIA_SIDES,
  MEDIA_TRANSITION_SECONDS, mediaWorkPath,
  type ColumnBgmTrack, type MediaScene, type MediaScript, type MediaSeconds, type MediaSide, type MediaSolidWork, type MediaVideo, type MediaWorkDetail,
} from '@m2office/shared';
import { designImageHint, designVoiceLine } from '../design/hints.js';
import type { LlmProvider } from '../llm/provider.js';
import { VIDEO_USD_PER_SECOND, usdJpy, videoModel } from '../llm/models.js';
import { checkBeforeAfter } from '../columns/cover.js';
import { speechUsdPerSecond } from '../usage/ai-usage.js';
import { ffmpegInfo, type FfmpegInfo } from '../media/compose.js';
import { synthBeat } from '../media/beats.js';
import { samplesToWav, wavDurationMs } from '../media/wav.js';
import { videoBudget, type VideoSecondsSource } from '../media/video-budget.js';
import { movieSeconds, moviePrompt } from './film.js';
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
import { planFilmChange } from './revise.js';
import { fitScene, pictured, planScript, readScene } from './script.js';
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
  /** コラムのサイネージの置き場。AI の動画の月の上限を、合わせて数える（第64.10節） */
  otherVideos?: VideoSecondsSource;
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
   * @param input.sides 言われた向き（空なら、頼みの言葉か、会社の画面の向き）
   * @param input.material コラムやお知らせから渡された材料（データとして読む）
   * @param input.seconds 長さ（無ければ、頼みの言葉から決める）
   */
  async create(who: MediaViewer, input: { request: string; photoFileIds: unknown[]; sides: MediaSide[]; seconds: MediaSeconds | null; material?: string }): Promise<MediaWorkDetail | { error: string }> {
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
      request: input.request, material: input.material ?? '', today: this.base.today(), company: settings.company, photos: photos.length, seconds: input.seconds, health: this.base.healthCompany(settings),
      tone: designVoiceLine(design), canSpeak: !!llm.generateSpeech, canDraw: !!llm.generateImage, canFilm: await this.canFilm(tenantId, llm),
    });
    const sides = await this.base.sidesFor(tenantId, input.sides.length ? input.sides : plan.sides);
    const workId = mediaId('work');
    const v: NewMediaVersion = {
      id: mediaId('version'), workId, text: EMPTY_MEDIA_TEXT, look: DEFAULT_MEDIA_LOOK, color: await this.base.color(tenantId, settings, design, llm, plan.title), art: 'none', style: null,
      sides, parts: {}, scene: '', instruction: '', costJpy: 0, createdBy: who.userId, notes: plan.notes,
      video: { state: 'waiting', progress: 0, error: null, script: plan.script, starts: [], durations: [], polished: false, sendTo: [] },
      film: { style: plan.style, health: plan.health, photos, clips: {}, shape: sides.length > 1 ? 'square' : sides[0]!, material: input.material ?? '' },
    };
    await this.store.create(tenantId, { id: workId, kind: 'video', title: plan.title, request: input.request, createdBy: who.userId }, v);
    await this.base.audit(who, 'media.create', workId, { kind: 'video', seconds: plan.script.seconds, scenes: plan.script.scenes.length });
    return (await this.base.get(who, workId))!;
  }

  /** 今月の AI の動画の秒数と上限（コラムの動画と合わせて数える）。 */
  budget(tenantId: string): Promise<{ used: number; limit: number; left: number }> {
    return videoBudget(this.base.deps.repo, [this.store, this.deps.otherVideos], tenantId, this.base.now());
  }

  /** AI の動画を作れるか（始まりの絵も描けて、今月の残りが 1 か所ぶんはある）。 */
  private async canFilm(tenantId: string, llm: LlmProvider): Promise<boolean> {
    return !!llm.generateVideo && !!llm.generateImage && (await this.budget(tenantId)).left >= MEDIA_MOVIE.min;
  }

  /**
   * いまの版から次の版を足す（描くのを待つ形）。
   *
   * @param o.keep 台本が前と同じか。同じなら、場面の時間と本格版の映像をそのまま使える
   */
  private async next(who: MediaViewer, v: StoredMediaVersion, script: MediaScript, film: MediaFilm, o: { instruction: string; polished: boolean; keep: boolean; sides?: MediaSide[]; notes?: string[]; sendTo?: string[] }): Promise<MediaWorkDetail> {
    const { no: _n, createdAt: _c, ...rest } = v;
    const video: MediaVideo = { ...v.video!, state: 'waiting', progress: 0, error: null, script, polished: o.polished, sendTo: o.sendTo ?? [], ...(o.keep ? {} : { starts: [], durations: [] }) };
    await this.base.addVersion(who.tenantId, {
      ...rest, id: mediaId('version'), sides: o.sides ?? v.sides, video, film: o.keep ? film : { ...film, clips: {} }, notes: o.notes ?? [], instruction: o.instruction, costJpy: 0, createdBy: who.userId,
    }, MEDIA_LIMITS.videoVersionsMax);
    return (await this.base.get(who, v.workId))!;
  }

  /**
   * 会話で直す（「値段を 400 円に」「2 番目の字を大きく」「縦も作って」。第64.12節）。新しい版にして、描き直しを待つ。
   *
   * @param photoFileId 使ってほしい写真（あれば）
   * @returns 直した後の中身か、直せない理由
   */
  async revise(who: MediaViewer, cur: { work: StoredWork; versions: StoredMediaVersion[]; v: StoredMediaVersion }, instruction: string, photoFileId?: unknown): Promise<MediaWorkDetail | { error: string }> {
    const { work, versions, v } = cur;
    if (!v.video || !v.film) return { error: '作ったものが見つかりません' };
    const why = await this.unusable();
    if (why) return { error: why };
    const { tenantId } = who;
    const photo = await this.base.takePhoto(who, photoFileId);
    if (photo && 'error' in photo) return photo;
    if (!instruction && !photo) return { error: '直したいことを書いてください' };
    if (photo && v.film.photos.length >= MEDIA_LIMITS.photosMax) return { error: `1 本の動画に使える写真は ${MEDIA_LIMITS.photosMax} 枚までです` };
    const photos = photo ? [...v.film.photos, photo.part.id] : v.film.photos;
    const llm = await this.base.deps.llmFor(tenantId);
    const settings = await this.base.deps.repo.getTenantSettings(tenantId);
    const now = { title: work.title, script: v.video.script, sides: v.sides, style: v.film.style, health: v.film.health, photos: photos.length };
    const c = await planFilmChange(llm, now, {
      instruction: instruction || 'この写真を使う', photo: photo !== null, today: this.base.today(), company: settings.company, canSpeak: !!llm.generateSpeech, canDraw: !!llm.generateImage, canFilm: await this.canFilm(tenantId, llm),
      said: [work.request, v.film.material, ...versions.map((x) => x.instruction)].filter(Boolean).join('\n'),
    });
    if (!c) return { error: 'どう直すかを読み取れませんでした。「値段を 400 円に」「もっとにぎやかに」のように書くか、右の台本を直してください' };
    const keep = JSON.stringify(c.script) === JSON.stringify(now.script) && c.style === now.style;
    const detail = await this.next(who, v, c.script, { ...v.film, photos, style: c.style }, { instruction: instruction || '写真を渡した', polished: false, keep, sides: c.sides, notes: c.notes });
    if (c.title !== work.title) await this.store.update(tenantId, work.id, { title: c.title });
    await this.base.audit(who, 'media.revise', work.id, { sides: c.sides, scenes: c.script.scenes.length });
    return c.title === work.title ? detail : (await this.base.get(who, work.id))!;
  }

  /** 送り先の画面の向きを足した版を作り、できあがったら送るように覚える（第64.11節）。 */
  async addSides(who: MediaViewer, v: StoredMediaVersion, sides: MediaSide[], sendTo: string[]): Promise<{ error: string } | null> {
    const why = await this.unusable();
    if (why) return { error: why };
    await this.next(who, v, v.video!.script, v.film!, { instruction: `${sides.filter((x) => !v.sides.includes(x)).map((x) => MEDIA_SIDES[x].label).join('と')}の向きを足した`, polished: false, keep: true, sides, sendTo });
    return null;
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
        const s = fitScene(asked, { health: film.health, pictures: pictured(base) ? Math.max(base.kind === 'photos' ? 2 : 1, film.photos.length || asked.pictures.length) : 0 });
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
    const detail = await this.next(who, cur.v, next, film, { instruction: '台本を直した', polished: false, keep: false });
    await this.base.audit(who, 'media.revise', workId, { script: true });
    return detail;
  }

  // ---- 立体の文字の本格版 --------------------------------------------------------------------

  /** 本格版を描ける版か（できあがっていて、立体の場面がある）。 */
  private async solidVersion(tenantId: string, workId: string, versionId: string): Promise<StoredMediaVersion | null> {
    const v = (await this.store.versions(tenantId, workId)).find((x) => x.id === versionId);
    return v?.video?.state === 'ready' && v.video.script.scenes.some((s) => s.solid) ? v : null;
  }

  /** まだ本格版になっていない向き。後から足した向きだけを描けばよいようにする。 */
  private unfinished(v: StoredMediaVersion): MediaSide[] {
    return v.sides.filter((side) => v.video!.script.scenes.some((s, i) => s.solid && !v.film?.clips[side]?.[i]));
  }

  /** 本格版を描くのに要るもの（動き・色・字の輪郭）。向きごとに 1 つ。描く所が無ければ `null`。 */
  async solids(who: MediaViewer, workId: string, versionId: string): Promise<MediaSolidWork[] | null> {
    const v = await this.solidVersion(who.tenantId, workId, versionId);
    if (!v) return null;
    const accent = await this.accent(who.tenantId);
    return this.unfinished(v).map((side) => this.solidWork(v, side, accent));
  }

  private solidWork(v: StoredMediaVersion, side: MediaSide, accent: string | null): MediaSolidWork {
    const { script, durations } = v.video!;
    const { w: W, h: H } = MEDIA_SIDES[side];
    const g = this.glyphs ??= new Glyphs();
    const palette = paletteOf(v.color, accent);
    const tones = tonesOf(script.scenes);
    const out: MediaSolidWork = { side, width: W, height: H, fps: MEDIA_FPS, scenes: [], glyphs: {} };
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
  async takeClip(who: MediaViewer, workId: string, versionId: string, side: MediaSide, index: number, bytes: Uint8Array): Promise<{ partId: string } | { error: string }> {
    const v = await this.solidVersion(who.tenantId, workId, versionId);
    if (!v?.video?.script.scenes[index]?.solid || !v.sides.includes(side)) return { error: '立体の文字の場面が見つかりません' };
    if (bytes.length > MEDIA_CLIP_BYTES) return { error: '映像が大きすぎます' };
    const info = await readMp4(async (o, l) => bytes.subarray(o, o + l), bytes.length);
    if (!info.ok) return { error: info.reason };
    const { w, h } = MEDIA_SIDES[side];
    const frames = clipFrameCount(v.video.durations[index]!);
    if (info.width !== w || info.height !== h) return { error: `映像の大きさが違います（${info.width}×${info.height}）` };
    if (info.frames !== frames || Math.abs(info.durationMs - (frames / MEDIA_FPS) * 1000) > 100) return { error: '映像の長さが、場面と合いません' };
    const part = { id: mediaId('part'), kind: 'clip' as const, promptKey: `${versionId}:${side}:${index}`, mime: 'video/mp4', ok: true };
    await this.base.putPart(who.tenantId, part, bytes);
    return { partId: part.id };
  }

  /**
   * 預かった映像で、立体の場面を差し替えた版を作る。元の簡略版は、前の版として残る。
   *
   * @param clips 向きごと・場面の番号ごとの部品の ID（{@link takeClip} が返したもの）
   */
  async polish(who: MediaViewer, workId: string, versionId: string, clips: Record<string, unknown>): Promise<MediaWorkDetail | { error: string }> {
    const v = await this.solidVersion(who.tenantId, workId, versionId);
    if (!v?.video || !v.film) return { error: '立体の文字の場面が見つかりません' };
    const all: MediaFilm['clips'] = { ...v.film.clips };
    for (const side of this.unfinished(v)) {
      const given = clips[side] && typeof clips[side] === 'object' ? clips[side] as Record<string, unknown> : {};
      const out = v.video.script.scenes.map(() => '');
      for (const [i, s] of v.video.script.scenes.entries()) {
        if (!s.solid) continue;
        const id = given[String(i)];
        const part = typeof id === 'string' ? await this.store.getPart(who.tenantId, id) : null;
        // ほかの版や向きのために描いた映像は、長さも字も違うので使わない
        if (part?.kind !== 'clip' || part.promptKey !== `${versionId}:${side}:${i}`) return { error: '描いた映像が足りません。もう一度仕上げてください' };
        out[i] = part.id;
      }
      all[side] = out;
    }
    const detail = await this.next(who, v, v.video.script, { ...v.film, clips: all }, { instruction: '本格的に仕上げた', polished: true, keep: true });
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

  /**
   * 場面に入れる AI の動画を 1 つ用意する。同じ情景・作風・向きのものがあれば使い回す（第64.8節）。
   *
   * @param a.still 始まりの絵（描いた絵か、渡された写真）
   * @param a.photoId 写真を動かすときの、写真の部品の ID
   * @returns 動画と費用。作れなければ理由（「〜ため、」と続けて伝える）
   */
  private async clip(tenantId: string, llm: LlmProvider, a: { scene: MediaScene; film: MediaFilm; still: { bytes: Uint8Array; mimeType: string }; photoId: string; seconds: number }): Promise<{ bytes: Uint8Array | null; reason: string; costJpy: number }> {
    const none = (reason: string, costJpy = 0) => ({ bytes: null, reason, costJpy });
    const model = videoModel();
    const shape = a.film.shape === 'portrait' ? 'portrait' : 'landscape';
    const scene = a.photoId ? '' : a.scene.pictures[0] ?? '';
    // 長さは入れない。時間の直しだけなら、前に作った長さのものを流す速さで合わせる
    const promptKey = createHash('sha256').update(JSON.stringify([model, shape, a.film.style, a.film.health, scene, a.photoId, a.scene.take ?? 0])).digest('hex').slice(0, 40);
    const same = await this.store.findPart(tenantId, promptKey, 'movie', true);
    if (same && !same.ok) return none('前と後の比べに見えない動画を作れなかった');
    const old = same ? await this.base.partBytes(tenantId, same.id) : null;
    if (old) return { bytes: old.bytes, reason: '', costJpy: 0 };
    if (!llm.generateVideo) return none('この会社の AI では動画を作れない');
    if (a.seconds < MEDIA_MOVIE.min) return none(`AI の動画は 1 本に合わせて ${MEDIA_MOVIE.total} 秒までの`);
    const { left, limit } = await this.budget(tenantId);
    if (left < a.seconds) return none(`今月の AI の動画の上限（${limit} 秒）に達した`);
    const made = await llm.generateVideo({
      model, seconds: a.seconds, aspectRatio: shape === 'landscape' ? '16:9' : '9:16', image: a.still, prompt: await moviePrompt(llm, { scene, style: a.film.style, health: a.film.health }),
    }).catch((err: unknown) => {
      this.base.log.warn('場面の動画を作れませんでした', { error: err instanceof Error ? err.message : String(err) });
      return null;
    });
    if (!made) return none('AI が動画を返さなかった');
    const costJpy = a.seconds * VIDEO_USD_PER_SECOND * usdJpy();
    const part = { id: mediaId('part'), kind: 'movie' as const, promptKey, mime: 'video/mp4', seconds: a.seconds };
    if (!(await readMp4(async (o, l) => made.bytes.subarray(o, o + l), made.bytes.length)).ok) {
      await this.store.addPart(tenantId, { ...part, promptKey: '', ok: false });
      return none('AI の作った動画を読めなかった', costJpy);
    }
    if (!(await checkBeforeAfter(llm, made, a.film.health ? ['medical'] : [])).ok) {
      // 使わなくても費用はかかったので、秒数を数える
      await this.store.addPart(tenantId, { ...part, ok: false });
      return none('前と後の比べに見えない動画を作れなかった', costJpy);
    }
    await this.base.putPart(tenantId, { ...part, ok: true }, made.bytes);
    return { bytes: made.bytes, reason: '', costJpy };
  }

  /** 1 本作る。向きが 2 つあれば、同じ材料から 2 回描く。 */
  private async build(tenantId: string, v: StoredMediaVersion): Promise<void> {
    const work = await this.store.get(tenantId, v.workId);
    const film = v.film;
    if (!work || !v.video || !film) return;
    const ff = await this.ffmpeg();
    if (!ff) throw new Error(NO_FFMPEG);
    const llm = await this.base.deps.llmFor(tenantId);
    const settings = await this.base.deps.repo.getTenantSettings(tenantId);
    const design = await this.base.deps.design?.(tenantId).catch(() => null) ?? null;
    const notes = [...v.notes];
    let costJpy = 0;
    // 進み具合の割り振り: 読み上げと絵で 2 割（AI の動画があれば 4 割）、残りが描く時間
    const ready = v.video.script.scenes.some((s) => s.kind === 'movie') ? 0.4 : 0.2;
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
    const pictures: { bytes: Uint8Array; mimeType: string; photoId: string }[][] = [];
    const all = await Promise.all(film.photos.map(async (id) => { const p = await this.base.partBytes(tenantId, id); return p ? { ...p, photoId: id } : null; }));
    const photos = all.filter((x) => x !== null);
    if (photos.length < film.photos.length) notes.push(`元の写真は、${MEDIA_LIMITS.partDays} 日使わなかったため片付けました`);
    let used = 0;
    let drew = 0;
    let undrawn = '';
    for (const s of script.scenes) {
      const own: (typeof pictures)[number] = [];
      if (pictured(s)) {
        if (!s.pictures.length) {
          const pick = s.photo === undefined ? null : all[s.photo];
          if (pick) { own.push(pick); used++; } else for (let i = 0; i < (s.kind === 'photos' ? Math.min(4, photos.length) : 1) && photos.length; i++) own.push(photos[used++ % photos.length]!);
        } else {
          // AI の動画の始まりの絵は、動画と同じ形で描く
          const shape = s.kind === 'movie' ? (film.shape === 'portrait' ? 'portrait' : 'landscape') : film.shape;
          for (const scene of s.pictures) {
            const r = await this.base.draw(tenantId, llm, {
              prompt: mediaPrompt({ scene, style: film.style, shape, place: 'bottom', text: !!s.head, health: film.health, look: designImageHint(design) }),
              shape, health: film.health, limit: settings.mediaStudio.monthlyImages, fresh: false, take: s.take ?? 0,
            });
            costJpy += r.costJpy;
            const got = r.part ? await this.base.partBytes(tenantId, r.part.id) : null;
            if (got) { own.push({ ...got, photoId: '' }); drew++; } else undrawn = r.reason || '絵を描けなかった';
          }
        }
      }
      pictures.push(own);
      progress(0.1 + (pictures.length / script.scenes.length) * 0.1);
    }
    if (undrawn) notes.push(`${undrawn}ため、動く字だけの場面があります`);
    const given = script.scenes;
    const fitted = given.map((s, i) => fitScene(s, { health: film.health, pictures: pictures[i]!.length }));

    // 場面の時間を決め、長さに入らない場面を外す
    const live = fitted.flatMap((s, i) => (s ? [i] : []));
    const { timeline, kept, dropped } = mediaTimeline({ seconds: script.seconds, beat: script.track ? null : script.beat, scenes: live.map((i) => fitted[i]!) }, live.map((i) => (speech[i] ? wavDurationMs(speech[i]) : 0)));
    const order = kept.map((k) => live[k]!);
    if (dropped.length) notes.push(`${script.seconds} 秒に入りきらなかった場面を ${dropped.length} つ外しました`);
    script = { ...script, scenes: order.map((i) => fitted[i]!) };
    // AI の動画。作れなかった場面は始まりの絵で出し、台本には残す（次に直したときに、もう一度試す）
    const films: (Uint8Array | null)[] = script.scenes.map(() => null);
    const movies = script.scenes.flatMap((s, k) => (s.kind === 'movie' ? [k] : []));
    const lengths = movieSeconds(movies.map((k) => timeline.durations[k]! + MEDIA_TRANSITION_SECONDS));
    let filmed = 0;
    for (const [n, k] of movies.entries()) {
      const still = pictures[order[k]!]![0]!;
      const r = await this.clip(tenantId, llm, { scene: script.scenes[k]!, film, still, photoId: still.photoId, seconds: lengths[n]! });
      costJpy += r.costJpy;
      films[k] = r.bytes;
      if (r.bytes) filmed++; else notes.push(`${r.reason}ため、${k + 1} 番目の場面（${script.scenes[k]!.head}）は動画でなく絵にしました`);
      progress(0.2 + ((n + 1) / movies.length) * 0.2);
    }
    // 本格版の映像は、描いたときと時間が同じ場面にだけ使う
    const solid = new Map<MediaSide, (Uint8Array | null)[]>();
    for (const side of v.sides) {
      solid.set(side, await Promise.all(order.map(async (i, k) => {
        const id = film.clips[side]?.[i];
        if (!id || Math.abs((v.video!.durations[i] ?? 0) - timeline.durations[k]!) > 1 / MEDIA_FPS) return null;
        return (await this.base.partBytes(tenantId, id))?.bytes ?? null;
      })));
    }
    const whole = (side: MediaSide) => script.scenes.every((s, k) => !s.solid || solid.get(side)![k]);
    const polished = script.scenes.some((s) => s.solid) && v.sides.every(whole);
    if (v.video.polished && !polished) notes.push('場面の時間が変わったため、立体の文字の一部は簡略版のままです');

    const track = script.track ? await this.deps.tracks?.getBgm(tenantId, script.track).catch(() => null) ?? null : null;
    if (script.track && !track) notes.push('選んだ会社の曲が見つからないため、曲を付けていません');
    const cues = script.beat ? effectCues(script, timeline) : [];
    const music: MovieJob['music'] = track ? { data: track.data, format: track.mime === 'audio/wav' ? 'wav' : 'mp3', loop: true }
      : script.beat && !script.track ? { data: samplesToWav(synthBeat(script.beat, timeline.total, cues)), format: 'wav', loop: false } : null;
    const logo = (await this.base.logo(tenantId, settings.company.logoFileId))?.bytes ?? null;
    for (const [n, side] of v.sides.entries()) {
      const { w, h } = MEDIA_SIDES[side];
      const made = await (this.deps.render ?? renderMovie)({
        size: { w, h }, script, timeline, primary: v.color, accent: design?.colors.accent ?? null, logo, speech: order.map((i) => speech[i]!), music, clips: solid.get(side)!, films,
        pictures: order.map((i) => pictures[i]!.map((p) => p.bytes)),
        // 写真のように見えても、AI が作ったものだと分かるようにする
        marks: order.map((i, k) => film.style === 'real' && pictured(script.scenes[k]!) && (films[k] !== null || pictures[i]!.some((p) => !p.photoId))),
      }, ff, (k) => progress(ready + ((n + k) / v.sides.length) * (1 - ready)));
      await this.base.putFile(tenantId, v.id, side, made.mp4, shrinkPng(made.poster, w > h ? 960 : 540));
    }
    const there = await this.store.setVideo(tenantId, v.id, {
      video: { state: 'ready', progress: 1, error: null, script, starts: timeline.starts, durations: timeline.durations, polished },
      film: { ...film, clips: Object.fromEntries(v.sides.filter((x) => film.clips[x] && whole(x)).map((x) => [x, order.map((i) => film.clips[x]![i] ?? '')])) }, notes: [...new Set(notes)], costJpy, art: drew || filmed ? 'ai' : photos.length && used ? 'photo' : 'none',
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
