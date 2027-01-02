/**
 * @file 画像と動画の作成の処理（仕様書 第64章）。頼みから画像を作る・会話で直す・字をその場で直す・版を戻す・サイネージに送る・書き出す・削除する・
 * 使わなくなった部品を片付ける（ワーカーの {@link MediaStudioService.tick}）。
 *
 * **字は M2Office が組み、生成 AI には字の無い絵だけを描かせる**（第64.3節）。頼みに無い値段・期間・数は入れない。渡された写真は、切り抜きと明るさだけを変える。
 * 絵を描き直すのは、絵を変えると言われたときだけにして、字や置く所の直しには費用をかけない。
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  EMPTY_PRINT_COPY, MEDIA_LIMITS, MEDIA_SECONDS, MEDIA_SIDES, MEDIA_STUDIO_EXTENSION_ID, MEDIA_TEXT_LABELS, canUseAgent,
  type CompanyDesignTokens, type MediaArt, type MediaScreen, type MediaSeconds, type MediaSent, type MediaSide, type MediaStudioSettings, type MediaText, type MediaVersion, type MediaWork,
  type MediaWorkDetail, type TenantSettings,
} from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import type { FileStore } from '../files/store.js';
import { loadFile } from '../files/service.js';
import { designImageHint, designVoiceLine } from '../design/hints.js';
import type { LlmProvider } from '../llm/provider.js';
import { VIDEO_USD_PER_SECOND, imageModel, imageUsd, usdJpy } from '../llm/models.js';
import { silentLogger, type Logger } from '../log/logger.js';
import { jstMonthStart } from '../media/video-budget.js';
import { canInfer } from '../competitors/analyze.js';
import { brandColor, checkBeforeAfter, fallbackColor, readableColor } from '../columns/cover.js';
import { stripPhotoInfo } from '../expenses/receipt.js';
import { aiChecks, weekdayChecks } from '../print-designs/checks.js';
import { composeMedia } from './compose.js';
import { keepFacts, mediaPrompt, planChange, planMedia, readPhoto, type MediaPlan } from './plan.js';
import { mediaId, type MediaPart, type MediaStudioStore, type NewMediaVersion, type StoredMediaVersion, type StoredWork } from './store.js';
import type { MediaSignage } from './signage.js';
import { MediaVideoService, type MediaVideoDeps } from './video.js';

/** 操作する人。 */
export interface MediaViewer {
  tenantId: string;
  userId: string;
}

/** 処理に要るもの。 */
export interface MediaStudioServiceDeps {
  store: MediaStudioStore;
  repo: Repository;
  files: FileStore;
  llmFor(tenantId: string): Promise<LlmProvider>;
  /** 会社の見た目（第46.5節）。色と、絵と文の雰囲気に使う */
  design?(tenantId: string): Promise<CompanyDesignTokens | null>;
  /** サイネージ（無ければ、書き出すだけ） */
  signage?: MediaSignage;
  /** 動画に要るもの（会社の曲など） */
  video?: MediaVideoDeps;
  logger?: Logger;
  now?(): Date;
}

/** 確かめを通らなかったときに、描き直す回数（最初の 1 回を含む）。 */
const DRAW_TRIES = 2;
const NOT_FOUND = '作ったものが見つかりません';
const SIDES = Object.keys(MEDIA_SIDES) as MediaSide[];
const fileKey = (versionId: string, side: MediaSide, small = false) => `media-${versionId}-${side}${small ? '-s' : ''}`;
const partKey = (partId: string) => `media-part-${partId}`;
const s = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const jstDay = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

/** 画像 1 枚を描く費用の目安（円）。 */
export const mediaImageJpy = () => imageUsd(imageModel(), '2K') * usdJpy();

/**
 * 会社が画像と動画の作成を使っていて、利用者が利用範囲の中なら、会社の設定を返す。
 *
 * @returns 使えなければ `null`
 */
export function mediaStudioAccess(repo: Repository) {
  return async (tenantId: string, userId: string): Promise<MediaStudioSettings | null> => {
    const settings = await repo.getTenantSettings(tenantId);
    if (!settings.mediaStudio.enabled) return null;
    const groups = await repo.listUserGroupIds(tenantId, userId);
    return canUseAgent(settings.access, MEDIA_STUDIO_EXTENSION_ID, userId, groups) ? settings.mediaStudio : null;
  };
}

/** 画面に返す版（使った部品と情景は返さない）。 */
function viewOf(v: StoredMediaVersion): MediaVersion {
  const { parts: _p, scene: _s, film: _f, ...rest } = v;
  return rest;
}

/** 絵を用意した結果。 */
interface Art {
  art: MediaArt;
  parts: StoredMediaVersion['parts'];
  /** 絵を描けなかった理由（「〜ため、」と続けて伝える）。描けたか、要らなければ空 */
  reason: string;
  costJpy: number;
}

/**
 * 画像と動画の作成の処理。
 *
 * @remarks テナント境界: どの操作も会社を指定して、その範囲だけを扱う（不変則 I-2）。使えるか（入り切りと利用範囲）の確かめは呼ぶ側が {@link mediaStudioAccess} で行う
 */
export class MediaStudioService {
  readonly log: Logger;
  /** 動画（第64.6節） */
  readonly video: MediaVideoService;
  /** ロゴから読んだ色（会社とロゴのファイルごと） */
  private readonly colors = new Map<string, string | null>();

  constructor(readonly deps: MediaStudioServiceDeps) {
    this.log = deps.logger ?? silentLogger;
    this.video = new MediaVideoService(this, deps.video ?? {});
  }

  now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /** 今日（日本時間。YYYY-MM-DD）。 */
  today(): string {
    return jstDay(this.now());
  }

  /** 監査ログに残す。頼みの文と台本は入れない。 */
  async audit(who: MediaViewer, action: string, targetId: string, detail: Record<string, unknown>): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId: who.tenantId, actorType: 'user', actorId: who.userId, action, targetType: 'media-work', targetId, detail, occurredAt: new Date().toISOString(),
    });
  }

  /** 作った人の名前を添える。 */
  private async views(tenantId: string, list: StoredWork[]): Promise<MediaWork[]> {
    const names = new Map<string, string>();
    for (const id of new Set(list.map((w) => w.createdBy))) {
      const u = await this.deps.repo.findUserById(tenantId, id).catch(() => null);
      names.set(id, u?.displayName || u?.email || '');
    }
    return list.map((w) => ({ ...w, createdByName: names.get(w.createdBy)! }));
  }

  // ---- 会社のこと ----------------------------------------------------------------------------

  /** 主の色: サイネージの帯の色 → 会社の見た目の主の色 → ロゴの色（推論が読む）→ 題名から決める色。どれも、白い字が読める濃さにする。 */
  async color(tenantId: string, settings: TenantSettings, look: CompanyDesignTokens | null, llm: LlmProvider, title: string): Promise<string> {
    const own = settings.signage.color || look?.colors.primary;
    if (own) return readableColor(own) ?? fallbackColor(title);
    const logoId = settings.company.logoFileId;
    if (logoId) {
      const key = `${tenantId}:${logoId}`;
      if (!this.colors.has(key)) {
        const logo = await this.logo(tenantId, logoId);
        this.colors.set(key, logo ? await brandColor(llm, logo).catch(() => null) : null);
      }
      const got = this.colors.get(key);
      if (got) return got;
    }
    return fallbackColor(title);
  }

  /** 医療・健康の会社か（コラムの作成で決めた表現の決まり）。 */
  healthCompany(settings: TenantSettings): boolean {
    return settings.webColumns.rules.some((r) => r === 'medical' || r === 'health-products');
  }

  /** 作る向き。言われた向き → 会社の画面の向き → 横。 */
  async sidesFor(tenantId: string, asked: MediaSide[]): Promise<MediaSide[]> {
    if (asked.length) return SIDES.filter((x) => asked.includes(x));
    const screens = await this.deps.signage?.screens(tenantId).catch(() => []) ?? [];
    const have = SIDES.filter((x) => screens.some((sc) => sc.orientation === x));
    return have.length ? have : ['landscape'];
  }

  // ---- 絵と写真 ------------------------------------------------------------------------------

  /** 渡された写真を部品として預かる（本人が上げたものだけ。撮った場所の記録は消す）。 */
  async takePhoto(who: MediaViewer, fileId: unknown): Promise<{ part: MediaPart; bytes: Uint8Array } | { error: string } | null> {
    if (typeof fileId !== 'string' || !fileId) return null;
    const f = await loadFile(this.deps.repo, this.deps.files, who.tenantId, fileId, { id: who.userId, roles: [] });
    if (!f || (f.meta.kind !== 'png' && f.meta.kind !== 'jpeg')) return { error: '写真は PNG か JPEG を渡してください' };
    const bytes = stripPhotoInfo(f.bytes);
    const part: MediaPart = { id: mediaId('part'), kind: 'photo', promptKey: '', mime: f.meta.mime, ok: true };
    await this.putPart(who.tenantId, part, bytes);
    return { part, bytes };
  }

  /** 部品を預かる。 */
  async putPart(tenantId: string, part: MediaPart, bytes: Uint8Array): Promise<void> {
    await this.deps.files.put(tenantId, partKey(part.id), bytes);
    await this.deps.store.addPart(tenantId, part);
  }

  /** できた動画と、一覧に出す 1 コマを置く。 */
  async putFile(tenantId: string, versionId: string, side: MediaSide, mp4: Uint8Array, poster: Uint8Array): Promise<void> {
    await this.deps.files.put(tenantId, fileKey(versionId, side), mp4);
    await this.deps.files.put(tenantId, fileKey(versionId, side, true), poster);
  }

  /** 会社のロゴ。無いか、画像で読めなければ `null`。 */
  async logo(tenantId: string, fileId: string | null): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    const meta = fileId ? await this.deps.repo.getFile(tenantId, fileId).catch(() => null) : null;
    const bytes = fileId && meta && (meta.kind === 'png' || meta.kind === 'jpeg') ? await this.deps.files.get(tenantId, fileId) : null;
    return meta && bytes ? { bytes, mimeType: meta.mime } : null;
  }

  /**
   * 絵を 1 枚描く。月の上限・描けない AI・確かめに通らないときは、理由を返して絵なしで進める（止めない。第64.10節）。
   *
   * @param fresh 前と同じ頼みでも描き直すか（「別の案」）
   * @param take 描き直した回数（動画の場面で使う）。同じ回数なら、前に描いた絵を使い回す
   */
  async draw(tenantId: string, llm: LlmProvider, a: { prompt: string; shape: MediaSide | 'square'; health: boolean; limit: number; fresh: boolean; take?: number }): Promise<{ part: MediaPart | null; reason: string; costJpy: number }> {
    if (!llm.generateImage || !canInfer(llm)) return { part: null, reason: 'この会社の AI では絵を描けない', costJpy: 0 };
    const model = imageModel();
    const promptKey = createHash('sha256').update(JSON.stringify([model, a.shape, a.prompt, ...(a.take ? [a.take] : [])])).digest('hex').slice(0, 40);
    if (!a.fresh) {
      const same = await this.deps.store.findPart(tenantId, promptKey);
      if (same) {
        await this.deps.store.touchPart(tenantId, same.id);
        return { part: same, reason: '', costJpy: 0 };
      }
    }
    let costJpy = 0;
    let reason = '絵を描けなかった';
    for (let i = 0; i < DRAW_TRIES; i++) {
      if (await this.deps.store.drawnSince(tenantId, jstMonthStart(this.now())) >= a.limit) {
        return { part: null, reason: `今月の絵の上限（${a.limit} 枚）に達した`, costJpy };
      }
      const img = await llm.generateImage({ model, size: '2K', aspectRatio: a.shape === 'landscape' ? '16:9' : a.shape === 'portrait' ? '9:16' : '1:1', prompt: a.prompt }).catch((err: unknown) => {
        this.log.warn('画面用の絵を描けませんでした', { error: err instanceof Error ? err.message : String(err) });
        return null;
      });
      if (!img) continue;
      costJpy += mediaImageJpy();
      const ok = await checkBeforeAfter(llm, img, a.health ? ['medical'] : []);
      const part: MediaPart = { id: mediaId('part'), kind: 'image', promptKey, mime: img.mimeType, ok: ok.ok };
      if (ok.ok) await this.deps.files.put(tenantId, partKey(part.id), img.bytes);
      await this.deps.store.addPart(tenantId, part);
      if (ok.ok) return { part, reason: '', costJpy };
      reason = '前と後の比べに見えない絵を描けなかった';
    }
    return { part: null, reason, costJpy };
  }

  /** 向きに合わせて絵をそろえる。両方の向きなら、正方形で 1 枚だけ描いて切り抜く（同じ絵にして、費用も 1 枚分にするため）。 */
  private async artFor(tenantId: string, llm: LlmProvider, plan: MediaPlan, a: { sides: MediaSide[]; health: boolean; limit: number; fresh: boolean; look: string }): Promise<Art> {
    if (!plan.scene) return { art: 'none', parts: {}, reason: '', costJpy: 0 };
    const shape = a.sides.length > 1 ? 'square' : a.sides[0]!;
    const text = Object.values(plan.text).some(Boolean);
    const r = await this.draw(tenantId, llm, {
      prompt: mediaPrompt({ scene: plan.scene, style: plan.style, shape, place: plan.place, text, health: a.health, look: a.look }), shape, health: a.health, limit: a.limit, fresh: a.fresh,
    });
    return {
      art: r.part ? 'ai' : 'none', parts: r.part ? Object.fromEntries(a.sides.map((x) => [x, r.part!.id])) : {}, reason: r.reason, costJpy: r.costJpy,
    };
  }

  /** 部品の中身。片付けた後なら `null`。 */
  async partBytes(tenantId: string, partId: string | undefined): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    const p = partId ? await this.deps.store.getPart(tenantId, partId) : null;
    const bytes = p ? await this.deps.files.get(tenantId, partKey(p.id)) : null;
    if (!p || !bytes) return null;
    await this.deps.store.touchPart(tenantId, p.id);
    return { bytes, mimeType: p.mime };
  }

  /** 版の画像を、向きの分だけ組んで置く。 */
  private async render(tenantId: string, v: Pick<NewMediaVersion, 'id' | 'text' | 'look' | 'color' | 'art' | 'style' | 'parts'>, sides: MediaSide[]): Promise<void> {
    for (const side of sides) {
      const image = await this.partBytes(tenantId, v.parts[side]);
      const r = composeMedia({ side, text: v.text, look: v.look, color: v.color, image, mark: v.art === 'ai' && v.style === 'real' });
      await this.deps.files.put(tenantId, fileKey(v.id, side), r.full);
      await this.deps.files.put(tenantId, fileKey(v.id, side, true), r.small);
    }
  }

  async removeFiles(tenantId: string, versionId: string): Promise<void> {
    for (const side of SIDES) for (const small of [false, true]) await this.deps.files.remove(tenantId, fileKey(versionId, side, small)).catch(() => undefined);
  }

  /** 字の点検（曜日・誤字・表示の決まり）。断定しない。 */
  private async textNotes(llm: LlmProvider, text: MediaText): Promise<string[]> {
    const all = Object.values(text).filter(Boolean);
    if (!all.length) return [];
    const copy = { ...EMPTY_PRINT_COPY, headline: text.headline, sub: text.sub, price: text.price, period: text.period };
    return [...weekdayChecks(all.join('\n'), jstDay(this.now())), ...await aiChecks(llm, copy, '画面用の画像')].map((c) => c.message);
  }

  /** 外した欄と、値段があるのに期間が無いことを伝える文。 */
  private static factNotes(text: MediaText, dropped: (keyof MediaText)[]): string[] {
    return [
      dropped.length ? `頼みに無い数字があったため、${dropped.map((k) => MEDIA_TEXT_LABELS[k]).join('と')}を外しました` : '',
      text.price && !text.period && !dropped.includes('period') ? '期間は入れていません' : '',
    ].filter(Boolean);
  }

  // ---- 作る・直す ----------------------------------------------------------------------------

  /**
   * 頼みから画像を作る（第64.5節）。1 回に 1 つ作る。
   *
   * @param input.request 頼みの文
   * @param input.photoFileId 本人が上げた写真
   * @param input.photoFileIds 動画に使う写真（6 枚まで。画像では 1 枚目だけを使う）
   * @param input.sides 向き（無ければ、頼みの言葉か、会社の画面の向き）
   * @param input.kind 画像か動画か（無ければ、頼みの言葉から決める）
   * @param input.seconds 動画の長さ（無ければ、頼みの言葉から決める）
   * @param material コラムやお知らせから渡された材料（動画だけ。見てよいかは、呼ぶ側が確かめる）
   * @returns 作ったものか、作れない理由
   */
  async create(who: MediaViewer, input: { request?: unknown; photoFileId?: unknown; photoFileIds?: unknown; sides?: unknown; kind?: unknown; seconds?: unknown }, material = ''): Promise<MediaWorkDetail | { error: string }> {
    const request = s(input.request, MEDIA_LIMITS.requestMax);
    if (!request) return { error: 'どんな画像か動画にするかを書いてください（例: 「焼きたてメロンパンの画像。1 個 380 円」）' };
    const photoIds = [input.photoFileId, ...(Array.isArray(input.photoFileIds) ? input.photoFileIds : [])].filter((x) => typeof x === 'string' && x);
    const asked = Array.isArray(input.sides) ? SIDES.filter((x) => (input.sides as unknown[]).includes(x)) : [];
    const seconds = Object.hasOwn(MEDIA_SECONDS, Number(input.seconds)) ? Number(input.seconds) as MediaSeconds : null;
    const movie = () => this.video.create(who, { request, photoFileIds: photoIds, sides: asked, seconds, material });
    if (input.kind === 'video' || (input.kind !== 'image' && seconds)) return movie();
    const { tenantId } = who;
    const llm = await this.deps.llmFor(tenantId);
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    const design = await this.deps.design?.(tenantId).catch(() => null) ?? null;
    const today = jstDay(this.now());
    const plan = await planMedia(llm, { request, today, photo: photoIds.length > 0, voice: designVoiceLine(design) });
    // 画像か動画かを選んでいなければ、頼みの言葉から推論が決める
    if (input.kind !== 'image' && plan.video) return movie();
    const photo = await this.takePhoto(who, photoIds[0]);
    if (photo && 'error' in photo) return photo;
    const facts = keepFacts(plan.text, request, today);
    plan.text = facts.text;
    const sides = await this.sidesFor(tenantId, asked.length ? asked : plan.sides);
    const health = plan.health || this.healthCompany(settings);
    const seen = photo ? await readPhoto(llm, { bytes: photo.bytes, mimeType: photo.part.mime }) : null;
    const art: Art = photo
      ? { art: 'photo', parts: Object.fromEntries(sides.map((x) => [x, photo.part.id])), reason: '', costJpy: 0 }
      : await this.artFor(tenantId, llm, plan, { sides, health, limit: settings.mediaStudio.monthlyImages, fresh: false, look: designImageHint(design) });
    // 絵も字も無い画面にはしない
    if (art.art === 'none' && !Object.values(plan.text).some(Boolean)) plan.text = { ...plan.text, headline: plan.title };
    const workId = mediaId('work');
    const v: NewMediaVersion = {
      id: mediaId('version'), workId, text: plan.text, color: await this.color(tenantId, settings, design, llm, plan.title), art: art.art, style: art.art === 'ai' ? plan.style : null,
      look: { place: art.art === 'none' ? 'center' : seen?.place ?? plan.place, scale: 1, bright: seen?.bright ?? 1, focus: seen?.focus ?? { x: 0.5, y: 0.5 } },
      sides, parts: art.parts, scene: plan.scene, video: null, film: null, instruction: '', costJpy: art.costJpy, createdBy: who.userId,
      notes: [...(art.reason ? [`${art.reason}ため、会社の色の地にしました`] : []), ...MediaStudioService.factNotes(plan.text, facts.dropped), ...await this.textNotes(llm, plan.text)],
    };
    await this.render(tenantId, v, sides);
    await this.deps.store.create(tenantId, { id: workId, kind: 'image', title: plan.title, request, createdBy: who.userId }, v);
    await this.audit(who, 'media.create', workId, { kind: 'image', art: art.art, sides });
    return (await this.get(who, workId))!;
  }

  /** いまの版。 */
  async current(tenantId: string, workId: string): Promise<{ work: StoredWork; versions: StoredMediaVersion[]; v: StoredMediaVersion } | null> {
    const work = await this.deps.store.get(tenantId, workId);
    if (!work) return null;
    const versions = await this.deps.store.versions(tenantId, workId);
    const v = versions.find((x) => x.id === work.currentVersionId) ?? versions[0];
    return v ? { work, versions, v } : null;
  }

  /** 新しい版を組んで足す。古い版が上限を超えたら、いまの版でないものから消す。 */
  private async add(who: MediaViewer, v: NewMediaVersion): Promise<void> {
    await this.render(who.tenantId, v, v.sides);
    await this.addVersion(who.tenantId, v, MEDIA_LIMITS.versionsMax);
  }

  /** 版を足す。`max` を超えた古い版は、ファイルと一緒に消す。 */
  async addVersion(tenantId: string, v: NewMediaVersion, max: number): Promise<void> {
    await this.deps.store.addVersion(tenantId, v);
    for (const old of (await this.deps.store.versions(tenantId, v.workId)).slice(max)) {
      await this.deps.store.deleteVersion(tenantId, old.id);
      await this.removeFiles(tenantId, old.id);
    }
  }

  /**
   * 会話で直す（「字をもっと大きく」「値段を 380 円に」「別の案」「縦も作って」。第64.12節）。新しい版にする。
   *
   * @param photoFileId 差し替える写真（あれば）
   */
  async revise(who: MediaViewer, workId: string, instruction: unknown, photoFileId?: unknown): Promise<MediaWorkDetail | { error: string }> {
    const { tenantId } = who;
    const cur = await this.current(tenantId, workId);
    if (!cur) return { error: NOT_FOUND };
    const { work, versions, v } = cur;
    const text = s(instruction, MEDIA_LIMITS.requestMax);
    if (v.video) return this.video.revise(who, cur, text, photoFileId);
    const photo = await this.takePhoto(who, photoFileId);
    if (photo && 'error' in photo) return photo;
    if (!text && !photo) return { error: '直したいことを書いてください' };
    const llm = await this.deps.llmFor(tenantId);
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    const design = await this.deps.design?.(tenantId).catch(() => null) ?? null;
    const today = jstDay(this.now());
    const c = await planChange(llm, { title: work.title, request: work.request, text: v.text, look: v.look, art: v.art, style: v.style, scene: v.scene }, { instruction: text || '写真を差し替える', today });
    if (!c && !photo) return { error: 'どう直すかを読み取れませんでした。「字をもっと大きく」「もっと明るく」のように書いてください' };
    // いまの字（人が直したものを含む）と、これまでの頼みにある数字は、そのまま使ってよい
    const said = [work.request, ...versions.map((x) => x.instruction), ...Object.values(v.text), text].join('\n');
    const facts = keepFacts(c?.text ?? v.text, said, today);
    const plan: MediaPlan = {
      video: false, title: c?.title ?? work.title, style: c?.style ?? v.style ?? 'illustration', scene: c?.scene ?? v.scene, text: facts.text, place: c?.place ?? v.look.place, sides: [], health: c?.health ?? false,
    };
    const sides = SIDES.filter((x) => v.sides.includes(x) || c?.sides.includes(x));
    const added = sides.filter((x) => !v.sides.includes(x));
    const health = plan.health || this.healthCompany(settings);
    const opts = { health, limit: settings.mediaStudio.monthlyImages, look: designImageHint(design) };
    const seen = photo ? await readPhoto(llm, { bytes: photo.bytes, mimeType: photo.part.mime }) : null;
    const lost = v.art !== 'none' && !(await this.partBytes(tenantId, v.parts[v.sides[0]!]));
    const notes: string[] = [];
    let art: Art = { art: v.art, parts: v.parts, reason: '', costJpy: 0 };
    if (photo) {
      art = { art: 'photo', parts: Object.fromEntries(sides.map((x) => [x, photo.part.id])), reason: '', costJpy: 0 };
    } else if (lost && v.art === 'photo' && !c?.redraw) {
      return { error: `元の写真は、${MEDIA_LIMITS.partDays} 日使わなかったため片付けました。写真を渡し直してください` };
    } else if ((c?.redraw && plan.scene) || (lost && v.art === 'ai')) {
      art = await this.artFor(tenantId, llm, plan, { ...opts, sides, fresh: true });
      // 描けなかったときは、いまの絵を残す（絵が消えると、直す前より悪くなるため）
      if (art.art === 'none' && !lost && v.art !== 'none') art = { ...art, art: v.art, parts: v.parts };
      if (art.reason) notes.push(`${art.reason}ため、${art.art === 'none' ? '会社の色の地にしました' : '前の絵のままにしました'}`);
    }
    if (added.length && art.parts === v.parts) {
      const more = await this.fillSides(tenantId, llm, { ...v, ...plan }, added, opts);
      art = { ...art, parts: more.parts, costJpy: art.costJpy + more.costJpy };
      notes.push(...more.notes);
    }
    const next: NewMediaVersion = {
      id: mediaId('version'), workId, text: plan.text, color: v.color, art: art.art, style: art.art === 'ai' ? (art.parts === v.parts ? v.style : plan.style) : null,
      look: { place: seen?.place ?? plan.place, scale: c?.scale ?? v.look.scale, bright: seen?.bright ?? c?.bright ?? v.look.bright, focus: seen?.focus ?? (art.parts === v.parts || art.art === 'photo' ? v.look.focus : { x: 0.5, y: 0.5 }) },
      sides, parts: art.parts, scene: plan.scene, video: null, film: null, instruction: text || '写真を差し替え', costJpy: art.costJpy, createdBy: who.userId,
      notes: [...notes, ...MediaStudioService.factNotes(plan.text, facts.dropped), ...(JSON.stringify(plan.text) !== JSON.stringify(v.text) ? await this.textNotes(llm, plan.text) : [])],
    };
    if (next.art === 'none' && !Object.values(next.text).some(Boolean)) next.text = { ...next.text, headline: work.title };
    await this.add(who, next);
    if (plan.title !== work.title) await this.deps.store.update(tenantId, workId, { title: plan.title });
    await this.audit(who, 'media.revise', workId, { art: next.art, drawn: art.costJpy > 0, sides });
    return (await this.get(who, workId))!;
  }

  /** 足りない向きの絵をそろえる。写真は同じ写真を切り抜き、AI の絵は、その向きで同じ情景を描く。 */
  private async fillSides(tenantId: string, llm: LlmProvider, v: Pick<StoredMediaVersion, 'art' | 'parts' | 'scene' | 'style' | 'text' | 'sides'> & { place?: MediaPlan['place'] }, add: MediaSide[], a: { health: boolean; limit: number; look: string }): Promise<{ parts: Art['parts']; notes: string[]; costJpy: number }> {
    if (v.art === 'none') return { parts: v.parts, notes: [], costJpy: 0 };
    if (v.art === 'photo') return { parts: { ...v.parts, ...Object.fromEntries(add.map((x) => [x, Object.values(v.parts)[0]!])) }, notes: [], costJpy: 0 };
    const parts = { ...v.parts };
    const notes: string[] = [];
    let costJpy = 0;
    for (const side of add) {
      const r = await this.artFor(tenantId, llm, { video: false, title: '', style: v.style ?? 'illustration', scene: v.scene, text: v.text, place: v.place ?? 'bottom', sides: [], health: a.health }, { ...a, sides: [side], fresh: false });
      // 描けなければ、ある向きの絵を切り抜いて使う
      parts[side] = r.parts[side] ?? Object.values(v.parts)[0]!;
      if (!r.parts[side]) notes.push(`${MEDIA_SIDES[side].label}の絵は描けなかったため、同じ絵を切り抜きました`);
      costJpy += r.costJpy;
    }
    return { parts, notes, costJpy };
  }

  /** 字をその場で直す（画面の欄から。人が決めた字なので、そのまま使う）。新しい版にする。 */
  async editText(who: MediaViewer, workId: string, patch: Record<string, unknown>): Promise<MediaWorkDetail | { error: string }> {
    const cur = await this.current(who.tenantId, workId);
    if (!cur) return { error: NOT_FOUND };
    const { v } = cur;
    if (v.video) return { error: '動画は、台本を直してください' };
    const pick = (k: keyof MediaText, max: number) => (typeof patch[k] === 'string' ? s(patch[k], max) : v.text[k]);
    const text: MediaText = {
      headline: pick('headline', MEDIA_LIMITS.headlineMax), sub: pick('sub', MEDIA_LIMITS.subMax), price: pick('price', MEDIA_LIMITS.priceMax), period: pick('period', MEDIA_LIMITS.periodMax),
    };
    if (JSON.stringify(text) === JSON.stringify(v.text)) return (await this.get(who, workId))!;
    if (v.art === 'none' && !Object.values(text).some(Boolean)) return { error: '絵が無いので、字を 1 つは残してください' };
    if (v.art !== 'none' && !(await this.partBytes(who.tenantId, v.parts[v.sides[0]!]))) {
      return { error: `元の絵は、${MEDIA_LIMITS.partDays} 日使わなかったため片付けました。${v.art === 'photo' ? '写真を渡し直してください' : '「絵を描き直して」と頼んでください'}` };
    }
    await this.add(who, {
      ...v, id: mediaId('version'), text, instruction: '字を直した', costJpy: 0, createdBy: who.userId, notes: weekdayChecks(Object.values(text).join('\n'), jstDay(this.now())).map((x) => x.message),
    });
    await this.audit(who, 'media.revise', workId, { text: true });
    return (await this.get(who, workId))!;
  }

  /** 前の版に戻す。 */
  async restore(who: MediaViewer, workId: string, versionId: string): Promise<MediaWorkDetail | { error: string }> {
    const cur = await this.current(who.tenantId, workId);
    if (!cur?.versions.some((x) => x.id === versionId)) return { error: NOT_FOUND };
    await this.deps.store.update(who.tenantId, workId, { currentVersionId: versionId });
    await this.audit(who, 'media.revise', workId, { restored: true });
    return (await this.get(who, workId))!;
  }

  /** 題名を直す。 */
  async rename(who: MediaViewer, workId: string, title: unknown): Promise<string | null> {
    const t = s(title, MEDIA_LIMITS.titleMax);
    if (!t) return '題名を書いてください';
    if (!(await this.deps.store.get(who.tenantId, workId))) return NOT_FOUND;
    await this.deps.store.update(who.tenantId, workId, { title: t });
    return null;
  }

  // ---- サイネージに送る ----------------------------------------------------------------------

  /** その人が送れる画面。サイネージを使えなければ `null`。 */
  async screens(who: MediaViewer): Promise<MediaScreen[] | null> {
    const sg = this.deps.signage;
    return sg && await sg.usable(who.tenantId, who.userId) ? sg.screens(who.tenantId) : null;
  }

  /**
   * サイネージに送る（第64.11節）。素材に登録し、選んだ画面のスケジュールの最後に足す。画面を選ばなければ、登録だけする。
   *
   * @param input.screenIds 送る画面
   * @param input.replace 前に送ったものと入れ替えるか（その画面のスケジュールに前のものが残っていれば、同じ場所で替える）
   * @remarks 社外には出さないので、承認は挟まない（ADR-0051）
   */
  async send(who: MediaViewer, workId: string, input: { screenIds?: unknown; replace?: unknown; callBack?: boolean }): Promise<{ screens: string[]; problems: string[]; later?: boolean } | { error: string }> {
    const { tenantId, userId } = who;
    const all = await this.screens(who);
    const sg = this.deps.signage;
    if (!all || !sg) return { error: 'サイネージは使えません（会社で切っているか、利用範囲の外です）' };
    const cur = await this.current(tenantId, workId);
    if (!cur) return { error: NOT_FOUND };
    const ids = Array.isArray(input.screenIds) ? input.screenIds.filter((x): x is string => typeof x === 'string') : [];
    const targets = all.filter((x) => ids.includes(x.id));
    if (targets.length < new Set(ids).size) return { error: '画面が見つかりません。読み直してから、もう一度送ってください' };
    if (cur.v.video && input.callBack) return { error: '呼び出しの背景にできるのは画像だけです' };
    if (cur.v.video) return this.sendVideo(who, cur.work, cur.v, targets, input.replace === true, sg);
    let v = cur.v;
    const need = SIDES.filter((x) => targets.some((t) => t.orientation === x) && !v.sides.includes(x));
    if (need.length) v = await this.addSides(tenantId, v, need);
    const assets = new Map<MediaSide, string>();
    for (const side of targets.length ? SIDES.filter((x) => targets.some((t) => t.orientation === x)) : v.sides) {
      const png = await this.deps.files.get(tenantId, fileKey(v.id, side));
      if (!png) return { error: '画像を読めませんでした' };
      const name = `${cur.work.title}${v.sides.length > 1 ? `（${MEDIA_SIDES[side].label}）` : ''}`;
      const r = await sg.addImage(tenantId, userId, png, name, v.art === 'ai');
      if ('error' in r) return { error: `サイネージに足せませんでした（${r.error}）` };
      assets.set(side, r.assetId);
    }
    if (input.callBack) {
      for (const id of assets.values()) {
        const e = await sg.callBack(tenantId, userId, id);
        if (e) return e;
      }
    }
    return this.place(who, cur.work, v.id, assets, targets, input.replace === true, sg);
  }

  /** 動画を送る。画面の向きのものを選ぶ。作っている途中か、その向きがまだ無ければ、できあがったら送るように覚える。 */
  private async sendVideo(who: MediaViewer, work: StoredWork, v: StoredMediaVersion, targets: MediaScreen[], replace: boolean, sg: MediaSignage): Promise<{ screens: string[]; problems: string[]; later?: boolean } | { error: string }> {
    const { tenantId, userId } = who;
    const video = v.video!;
    if (video.state === 'failed') return { error: `動画を作れていません（${video.error ?? '理由は分かりません'}）` };
    const need = SIDES.filter((x) => targets.some((t) => t.orientation === x) && !v.sides.includes(x));
    const ids = targets.map((t) => t.id);
    if (need.length) {
      // 無い向きは、足した版を描いてから、すべての画面に同じ版を送る
      const e = await this.video.addSides(who, v, SIDES.filter((x) => v.sides.includes(x) || need.includes(x)), [...new Set([...video.sendTo, ...ids])]);
      return e ?? { screens: targets.map((t) => t.name), problems: [], later: true };
    }
    if (video.state !== 'ready') {
      if (!targets.length) return { error: 'まだ作っています。できあがってから登録してください' };
      await this.deps.store.setVideo(tenantId, v.id, { video: { sendTo: [...new Set([...video.sendTo, ...ids])] } });
      return { screens: targets.map((t) => t.name), problems: [], later: true };
    }
    const { voice, beat, track } = video.script;
    const assets = new Map<MediaSide, string>();
    for (const side of targets.length ? SIDES.filter((x) => targets.some((t) => t.orientation === x)) : v.sides) {
      const mp4 = await this.deps.files.get(tenantId, fileKey(v.id, side));
      if (!mp4) return { error: '動画を読めませんでした' };
      const name = `${work.title}${v.sides.length > 1 ? `（${MEDIA_SIDES[side].label}）` : ''}`;
      const r = await sg.addVideo(tenantId, userId, mp4, name, await this.deps.files.get(tenantId, fileKey(v.id, side, true)), { aiMade: v.art === 'ai', sound: !!(voice || beat || track) });
      if ('error' in r) return { error: `サイネージに足せませんでした（${r.error}）` };
      assets.set(side, r.assetId);
    }
    return this.place(who, work, v.id, assets, targets, replace, sg);
  }

  /** 登録した素材を、選んだ画面のスケジュールに足し、送ったことを残す。 */
  private async place(who: MediaViewer, work: StoredWork, versionId: string, assets: Map<MediaSide, string>, targets: MediaScreen[], replace: boolean, sg: MediaSignage): Promise<{ screens: string[]; problems: string[] } | { error: string }> {
    const { tenantId, userId } = who;
    const sent = new Map<string, MediaSent>(work.sent.map((x) => [x.screenId, x]));
    const done: string[] = [];
    const problems: string[] = [];
    for (const t of targets) {
      const assetId = assets.get(t.orientation)!;
      const e = await sg.place(tenantId, userId, t.id, assetId, replace ? sent.get(t.id)?.assetId ?? null : null);
      if (e) { problems.push(`${t.name}: ${e.error}`); continue; }
      done.push(t.name);
      sent.set(t.id, { screenId: t.id, screenName: t.name, assetId, versionId, at: this.now().toISOString() });
    }
    if (targets.length && !done.length) return { error: problems.join('。') };
    if (done.length) await this.deps.store.update(tenantId, work.id, { sent: [...sent.values()] });
    await this.audit(who, 'media.signage', work.id, { screens: done.length, assets: assets.size });
    return { screens: done, problems };
  }

  /** いまの版に、送り先の画面の向きを足す（版は増やさない）。 */
  private async addSides(tenantId: string, v: StoredMediaVersion, add: MediaSide[]): Promise<StoredMediaVersion> {
    const llm = await this.deps.llmFor(tenantId);
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    const design = await this.deps.design?.(tenantId).catch(() => null) ?? null;
    const more = await this.fillSides(tenantId, llm, { ...v, place: v.look.place }, add, {
      health: this.healthCompany(settings), limit: settings.mediaStudio.monthlyImages, look: designImageHint(design),
    });
    const next = { ...v, parts: more.parts, sides: SIDES.filter((x) => v.sides.includes(x) || add.includes(x)), costJpy: v.costJpy + more.costJpy, notes: [...v.notes, ...more.notes] };
    await this.render(tenantId, next, add);
    await this.deps.store.setSides(tenantId, v.id, next);
    return next;
  }

  // ---- 読む・消す ----------------------------------------------------------------------------

  /** 一覧の 1 ページ（新しく直した順）。それぞれに、いまの版を添える。 */
  async page(who: MediaViewer, q: { limit: number; offset: number }): Promise<{ items: (MediaWork & { version: MediaVersion | null })[]; total: number }> {
    const r = await this.deps.store.page(who.tenantId, q.limit, Math.max(0, Math.floor(q.offset)));
    const versions = new Map((await this.deps.store.versionsById(who.tenantId, r.items.map((w) => w.currentVersionId))).map((v) => [v.id, viewOf(v)]));
    return { items: (await this.views(who.tenantId, r.items)).map((w) => ({ ...w, version: versions.get(w.currentVersionId) ?? null })), total: r.total };
  }

  /** 1 つと、その版（新しい順）。 */
  async get(who: MediaViewer, workId: string): Promise<MediaWorkDetail | null> {
    const w = await this.deps.store.get(who.tenantId, workId);
    return w ? { work: (await this.views(who.tenantId, [w]))[0]!, versions: (await this.deps.store.versions(who.tenantId, workId)).map(viewOf) } : null;
  }

  /** 今月描いた絵の数と上限、1 枚の費用の目安（円）、今月の AI の動画の秒数と上限と、1 秒の費用の目安（円）。 */
  async usage(tenantId: string): Promise<{ used: number; limit: number; imageJpy: number; videoUsed: number; videoLimit: number; videoJpy: number }> {
    const [{ mediaStudio }, video] = await Promise.all([this.deps.repo.getTenantSettings(tenantId), this.video.budget(tenantId)]);
    return { used: await this.deps.store.drawnSince(tenantId, jstMonthStart(this.now())), limit: mediaStudio.monthlyImages, imageJpy: Math.ceil(mediaImageJpy()), videoUsed: video.used, videoLimit: video.limit, videoJpy: VIDEO_USD_PER_SECOND * usdJpy() };
  }

  /**
   * 画像を返す（PNG）。`small` は一覧に出す小さなもの。
   *
   * @returns 中身と、保存するときの名前。無ければ `null`
   */
  async file(who: MediaViewer, workId: string, versionId: string, side: MediaSide, small: boolean): Promise<{ bytes: Uint8Array; name: string } | null> {
    const f = await this.fileKey(who, workId, versionId, side, small);
    const bytes = f && (small || !f.video) ? await this.deps.files.get(who.tenantId, f.key) : null;
    return f && bytes ? { bytes, name: f.name } : null;
  }

  /** ファイルの置き場のキーと、保存するときの名前。動画は大きいので、中身を読まずに置き場から少しずつ返す。 */
  async fileKey(who: MediaViewer, workId: string, versionId: string, side: MediaSide, small: boolean): Promise<{ key: string; name: string; video: boolean } | null> {
    const w = await this.deps.store.get(who.tenantId, workId);
    const v = w ? (await this.deps.store.versions(who.tenantId, workId)).find((x) => x.id === versionId) : null;
    if (!w || !v?.sides.includes(side) || (v.video && v.video.state !== 'ready')) return null;
    return { key: fileKey(v.id, side, small), video: !!v.video, name: `${w.title.replace(/[\\/:*?"<>|\s]+/g, '_')}_${MEDIA_SIDES[side].label}` };
  }

  /** 削除する（作った人と管理者だけ）。サイネージに登録した素材は残る。 */
  async remove(who: MediaViewer, workId: string): Promise<string | null> {
    const w = await this.deps.store.get(who.tenantId, workId);
    if (!w) return NOT_FOUND;
    const me = await this.deps.repo.findUserById(who.tenantId, who.userId);
    if (w.createdBy !== who.userId && !me?.roles.includes('admin')) return '削除できるのは、作った人と管理者だけです';
    for (const v of await this.deps.store.versions(who.tenantId, workId)) await this.removeFiles(who.tenantId, v.id);
    await this.deps.store.delete(who.tenantId, workId);
    await this.audit(who, 'media.delete', workId, { kind: w.kind });
    return null;
  }

  /**
   * 使わなくなった部品（描いた絵・AI の動画・読み上げ・渡された写真）を片付ける（ワーカーから。第64.16節）。できあがった画像は残る。
   *
   * @returns 片付けた数
   */
  async tick(now: Date = this.now()): Promise<number> {
    const before = new Date(now.getTime() - MEDIA_LIMITS.partDays * 86_400_000).toISOString();
    let n = 0;
    for (const tenantId of await this.deps.repo.listTenantIds()) {
      try {
        for (const id of await this.deps.store.purgeParts(tenantId, before)) {
          await this.deps.files.remove(tenantId, partKey(id));
          n += 1;
        }
      } catch (err) {
        this.log.warn('画像の部品を片付けられませんでした', { tenantId, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return n;
  }
}
